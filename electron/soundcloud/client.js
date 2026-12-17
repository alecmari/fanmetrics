'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// SoundCloud official OAuth 2.1 client_credentials connector — WU-B5
// TRACK-B §4.5 + docs/oauth-migration/parity/soundcloud.md
// ─────────────────────────────────────────────────────────────────────────────
//
// Auth model: client_credentials — a process-global app token, ~1h TTL,
// minted via the process-global token-cache (electron/connectors/token-cache.js)
// so N concurrent artist polls trigger AT MOST ONE mint (S3 / 50-mints/12h cap).
//
// Credential source: secret-store 'soundcloud' namespace → client.clientId +
// client.clientSecret. _readCredentials() re-reads on EVERY call (no restart
// needed after a reconnect).
//
// Public API (NEVER THROWS — every fn resolves to data or { error: '<code>' }):
//   isConfigured()           → boolean — guard before any network call
//   getUser(id)              → { followers_count, followings_count, track_count, … }
//   getUserTracks(id)        → Post[] (mapped to scraper shape)
//   invalidate()             → drop the cached token immediately
//
// Error split (TRACK-B §2.4 M6):
//   Transient  (429/5xx/timeout/network) → { error: 'sc_token_temporarily_unavailable' }
//              cached token KEPT, no reconnect task
//   Revocation (401 invalid_client / invalid_token / grant_denied) →
//              { error: 'sc_auth_required' }
//              signals the scraper to throw SOUNDCLOUD_AUTH_REQUIRED
// ─────────────────────────────────────────────────────────────────────────────

const { _fetchWithTimeout, isTransient } = require('../connectors/fetch');
const { makeKey, getOrMint, invalidatePlatform } = require('../connectors/token-cache');
const { createSecretStore } = require('../store/secret-store');

const SC_TOKEN_URL = 'https://api.soundcloud.com/oauth2/token';
const SC_API_BASE  = 'https://api.soundcloud.com';
const PLATFORM     = 'soundcloud';

// TOKEN_REFRESH_SKEW_MS: refresh the token this many ms before real expiry.
const TOKEN_REFRESH_SKEW_MS = 60_000;

// Elias tracks to fetch per artist (matches the legacy HARD_TRACK_CAP).
const TRACK_PAGE_SIZE = 200; // official API supports up to 200/page

// ── Dependency injection ──────────────────────────────────────────────────────
// Allows tests to inject a fake secret-store without touching the real Electron
// store. The _store is resolved lazily on first call.
let _injectedStore = null;

function _getStore() {
  if (_injectedStore) return _injectedStore;
  // Default: use the real singleton from secret-store.js.
  return require('../store/secret-store');
}

// For tests: replace the secret-store with a fake.
function _injectStore(store) {
  _injectedStore = store;
}

// For tests: reset injection.
function _resetInjection() {
  _injectedStore = null;
}

// ── Credentials ───────────────────────────────────────────────────────────────
/**
 * Read the SoundCloud app credentials from the secret store on every call.
 * Returns { clientId, clientSecret } (strings, possibly empty).
 */
function _readCredentials() {
  try {
    const store = _getStore();
    const ns = store.getNamespace(PLATFORM);
    const client = (ns && ns.client) || {};
    return {
      clientId:     typeof client.clientId     === 'string' ? client.clientId.trim()     : '',
      clientSecret: typeof client.clientSecret === 'string' ? client.clientSecret.trim() : '',
    };
  } catch (_) {
    return { clientId: '', clientSecret: '' };
  }
}

/**
 * True when both client_id and client_secret are present.
 * @returns {boolean}
 */
function isConfigured() {
  const { clientId, clientSecret } = _readCredentials();
  return Boolean(clientId && clientSecret);
}

// ── Token management ──────────────────────────────────────────────────────────
/**
 * Obtain a valid app access token (client_credentials grant). Uses the
 * process-global token-cache: N concurrent callers → AT MOST ONE mint.
 * Never throws. Returns { accessToken, expiresAt } or { error: '<code>' }.
 */
async function _getToken() {
  const { clientId, clientSecret } = _readCredentials();
  if (!clientId || !clientSecret) {
    return { error: 'sc_not_configured' };
  }

  const cacheKey = makeKey(PLATFORM, [clientId, clientSecret]);

  return getOrMint(
    cacheKey,
    async () => {
      const body = new URLSearchParams({
        grant_type:    'client_credentials',
        client_id:     clientId,
        client_secret: clientSecret,
      });

      const res = await _fetchWithTimeout(SC_TOKEN_URL, {
        method:  'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body:    body.toString(),
      });

      if (res.error) {
        // Timeout or network failure — transient.
        return { error: 'sc_token_temporarily_unavailable' };
      }

      if (res.status === 401 || res.status === 403) {
        // Invalid client credentials — authoritative revocation.
        return { error: 'sc_auth_required' };
      }

      if (isTransient(res)) {
        // 429 or 5xx — transient (rate-limited or server error).
        return { error: 'sc_token_temporarily_unavailable' };
      }

      if (!res.ok || !res.json || !res.json.access_token) {
        // Unexpected non-2xx that is not transient and not 401/403
        // (e.g. malformed body) — treat as transient so we don't spam reconnects.
        return { error: 'sc_token_temporarily_unavailable' };
      }

      const expiresInSec = typeof res.json.expires_in === 'number' ? res.json.expires_in : 3600;
      return {
        accessToken: res.json.access_token,
        expiresAt:   Date.now() + expiresInSec * 1000,
      };
    },
    TOKEN_REFRESH_SKEW_MS
  );
}

// ── Authenticated GET ──────────────────────────────────────────────────────────
/**
 * Perform an authorized GET against the SoundCloud API.
 * Returns { ok, status, json } or { error: '<code>' }. Never throws.
 */
async function _apiGet(path, params = {}) {
  const tokenResult = await _getToken();
  if (tokenResult.error) {
    return { error: tokenResult.error };
  }

  const url = new URL(SC_API_BASE + path);
  url.searchParams.set('client_id', _readCredentials().clientId);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }

  const res = await _fetchWithTimeout(url.toString(), {
    method:  'GET',
    headers: {
      Authorization: `OAuth ${tokenResult.accessToken}`,
      Accept:        'application/json; charset=utf-8',
    },
  });

  if (res.error) {
    return { error: 'sc_token_temporarily_unavailable' };
  }

  if (res.status === 401 || res.status === 403) {
    // Token revoked or invalid — authoritative.
    invalidatePlatform(PLATFORM);
    return { error: 'sc_auth_required' };
  }

  if (isTransient(res)) {
    return { error: 'sc_token_temporarily_unavailable' };
  }

  if (!res.ok) {
    return { error: 'sc_request_failed' };
  }

  return res;
}

// ── Public data methods ────────────────────────────────────────────────────────

/**
 * Fetch a user's profile: followers_count, followings_count, track_count.
 * GET /users/{id}
 * Never throws. Returns the user object or { error: '<code>' }.
 *
 * @param {string|number} userId  - numeric SoundCloud user id
 */
async function getUser(userId) {
  if (!userId && userId !== 0) return { error: 'sc_invalid_user' };
  const result = await _apiGet(`/users/${encodeURIComponent(String(userId))}`);
  if (result.error) return result;

  const d = result.json || {};
  const intOrNull = (v) => (Number.isFinite(v) ? v : null);

  return {
    id:               d.id,
    username:         d.username || d.permalink || '',
    permalink:        d.permalink || '',
    permalink_url:    d.permalink_url || '',
    followers_count:  intOrNull(d.followers_count),
    followings_count: intOrNull(d.followings_count),
    track_count:      intOrNull(d.track_count),
    avatar_url:       typeof d.avatar_url === 'string' ? d.avatar_url : '',
  };
}

/**
 * Map a single official-API track object onto the scraper's post shape.
 * Identical to the legacy mapTrackToPost for byte-level parity (SC-VAL-1).
 */
function _mapTrackToPost(t) {
  if (!t || t.id == null) return null;
  const intOrNull = (v) => (Number.isFinite(v) ? v : null);
  const plays = intOrNull(t.playback_count);
  return {
    id:          String(t.id),
    caption:     String(t.title || '').substring(0, 200),
    title:       String(t.title || '').substring(0, 200),
    date:        t.created_at || '',
    likes:       intOrNull(t.likes_count),
    comments:    intOrNull(t.comment_count),
    views:       plays,
    shares:      intOrNull(t.reposts_count),
    saves:       null, // HARD-009/HARD-018: SoundCloud has no saves concept — null, not a fabricated 0
    url:         t.permalink_url || '',
    top_comments: [],
    // Extra fields consumed by ingestSoundcloudDiscography (stripped by
    // normalizeResult before the snapshot write — parity with legacy shape).
    plays,
    created_at:  t.created_at || '',
  };
}

/**
 * Fetch all tracks for a user (up to HARD_TRACK_CAP) and return them as
 * scraper-shape posts. GET /users/{id}/tracks
 * Never throws. Returns Post[] or { error: '<code>' }.
 *
 * @param {string|number} userId
 * @param {number}        [cap=100]
 */
async function getUserTracks(userId, cap = 100) {
  if (!userId && userId !== 0) return { error: 'sc_invalid_user' };

  const posts = [];
  // Official API: limit up to 200/page; use linked_partitioning for cursor paging.
  const pageSize = Math.min(TRACK_PAGE_SIZE, cap);

  const result = await _apiGet(`/users/${encodeURIComponent(String(userId))}/tracks`, {
    limit:               pageSize,
    linked_partitioning: 1,
  });

  if (result.error) return result;

  const collection = Array.isArray(result.json && result.json.collection)
    ? result.json.collection
    : [];

  for (const t of collection) {
    const post = _mapTrackToPost(t);
    if (post) posts.push(post);
    if (posts.length >= cap) break;
  }

  // Paginate if needed (next_href present and we haven't hit the cap).
  let nextHref = result.json && result.json.next_href ? result.json.next_href : null;
  while (nextHref && posts.length < cap) {
    const pageRes = await _fetchWithTimeout(nextHref, {
      method:  'GET',
      headers: { Authorization: `OAuth ${(await _getToken()).accessToken}`, Accept: 'application/json; charset=utf-8' },
    });
    if (pageRes.error || !pageRes.ok) break;
    const pageCollection = Array.isArray(pageRes.json && pageRes.json.collection)
      ? pageRes.json.collection
      : [];
    for (const t of pageCollection) {
      const post = _mapTrackToPost(t);
      if (post) posts.push(post);
      if (posts.length >= cap) break;
    }
    nextHref = pageRes.json && pageRes.json.next_href ? pageRes.json.next_href : null;
  }

  return posts.slice(0, cap);
}

/**
 * Drop the cached app token immediately. Called by connections:disconnect.
 */
function invalidate() {
  invalidatePlatform(PLATFORM);
}

module.exports = {
  isConfigured,
  getUser,
  getUserTracks,
  invalidate,
  // Test helpers only — not part of the public production API.
  _readCredentials,
  _getToken,
  _mapTrackToPost,
  _injectStore,
  _resetInjection,
};
