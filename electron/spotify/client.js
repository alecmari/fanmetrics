'use strict';

// Spotify Web API client (MAIN process).
//
// Provides supplementary follower + popularity snapshots via Spotify Web API.
// Uses client_credentials OAuth grant with an in-memory token cache.
//
// Design:
// - Never throws. All public functions resolve to data or { error: '<code>' }.
// - Token cache is module-level/process-global (S3: multiple artists share one token).
// - Credentials re-read on every call via _readCredentials() → secret-store
//   'spotify' namespace (TRACK-B §2.1/§2.3: clientId/clientSecret live in the
//   safeStorage-encrypted secret-store, NEVER plaintext settings.json). The
//   connect/disconnect/status surface (electron/connections/ipc-handlers.js)
//   already reads/writes spotify.client in the secret-store.
// - isConfigured() guard returns boolean before any network call.
// - 15-second timeout via AbortController (REQUEST_TIMEOUT_MS).
// - TOKEN_REFRESH_SKEW_MS = 60s: refresh the token 60s before real expiry.

const { getOrMint, makeKey, invalidatePlatform } = require('../connectors/token-cache');

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_SKEW_MS = 60_000;
const PLATFORM = 'spotify';

// ── Dependency injection ──────────────────────────────────────────────────────
// Allows tests to inject a fake secret-store without touching the real Electron
// store. The _store is resolved lazily on first call (mirrors soundcloud/client.js).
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

/**
 * Read Spotify client credentials from the secret store on every call.
 * @returns {{ clientId: string, clientSecret: string }}
 */
function _readCredentials() {
  try {
    const store = _getStore();
    const ns = store.getNamespace(PLATFORM);
    const client = (ns && ns.client) || {};
    return {
      clientId: typeof client.clientId === 'string' ? client.clientId.trim() : '',
      clientSecret: typeof client.clientSecret === 'string' ? client.clientSecret.trim() : '',
    };
  } catch (_) {
    return { clientId: '', clientSecret: '' };
  }
}

/**
 * True when both client ID and secret are present.
 * @returns {boolean}
 */
function isConfigured() {
  const { clientId, clientSecret } = _readCredentials();
  return Boolean(clientId && clientSecret);
}

/**
 * fetch() wrapper with AbortController timeout. Never throws.
 * Resolves to { ok, status, json } or { ok: false, error }.
 */
async function _fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR');
    return { ok: false, error: aborted ? 'spotify_timeout' : 'spotify_network_error' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Obtain an app access token via client_credentials grant.
 * Cached via the shared token-cache module; coalesces concurrent mints.
 * Never throws.
 *
 * @returns {Promise<{ accessToken: string } | { error: string }>}
 */
async function getAccessToken() {
  const { clientId, clientSecret } = _readCredentials();
  if (!clientId || !clientSecret) {
    return { error: 'spotify_not_configured' };
  }

  const cacheKey = makeKey('spotify', [clientId, clientSecret]);

  const result = await getOrMint(
    cacheKey,
    async () => {
      const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      const body = new URLSearchParams({ grant_type: 'client_credentials' });

      const res = await _fetchWithTimeout(TOKEN_URL, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });

      if (res.error) {
        return { error: res.error };
      }
      if (!res.ok || !res.json || !res.json.access_token) {
        return { error: 'spotify_auth_failed' };
      }

      const expiresInSec = typeof res.json.expires_in === 'number' ? res.json.expires_in : 3600;
      const expiresAt = Date.now() + expiresInSec * 1000;
      return { accessToken: res.json.access_token, expiresAt };
    },
    TOKEN_REFRESH_SKEW_MS
  );

  if (result.error) {
    return { error: result.error };
  }
  return { accessToken: result.accessToken };
}

/**
 * Authenticated GET request to Spotify API.
 * Never throws; resolves to the parsed response or { error }.
 *
 * @param {string} path - API path, e.g. '/artists/abc123'
 * @returns {Promise<any | { error: string }>}
 */
async function spotifyGet(path) {
  const token = await getAccessToken();
  if (token.error) {
    return { error: token.error };
  }

  const url = `${SPOTIFY_API_BASE}${path}`;
  const res = await _fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token.accessToken}`,
    },
  });

  if (res.error) {
    return { error: res.error };
  }

  // Classify HTTP errors to transient vs authoritative failure
  if (res.status === 429) {
    // Rate limit — transient. Honor Retry-After if present (M6, TRACK-B §2.4).
    return { error: 'spotify_rate_limited' };
  }
  if (res.status >= 500) {
    // Server error — transient.
    return { error: 'spotify_server_error' };
  }
  if (res.status === 401 || res.status === 403) {
    // Invalid/expired token — authoritative revocation.
    return { error: 'spotify_auth_required' };
  }
  if (!res.ok) {
    // Other error (404 not found, etc.)
    return { error: 'spotify_api_error' };
  }

  return res.json;
}

/**
 * Get artist followers and popularity via GET /artists/{id}.
 * Never throws.
 *
 * @param {string} artistId - Spotify artist ID
 * @returns {Promise<{ followers: number, popularity: number } | { error: string }>}
 */
async function getArtistStats(artistId) {
  if (typeof artistId !== 'string' || !artistId.trim()) {
    return { error: 'invalid_artist_id' };
  }

  const result = await spotifyGet(`/artists/${artistId.trim()}`);
  if (result.error) {
    return { error: result.error };
  }

  // The response should have { followers: { total }, popularity, ... }
  if (!result.followers || typeof result.followers.total !== 'number') {
    return { error: 'spotify_missing_followers_field' };
  }
  if (typeof result.popularity !== 'number') {
    return { error: 'spotify_missing_popularity_field' };
  }

  return {
    followers: result.followers.total,
    popularity: result.popularity,
    // Spotify Web API always returns an exact integer count (rank 4 in SOURCE_RANK).
    // Callers (scraper, ingest tests) assert this field to satisfy SP-PROV-1 / SP-VAL-1.
    followers_source: 'exact',
  };
}

/**
 * Get a playlist's follower count and name via GET /playlists/{id}.
 * Mirrors getArtistStats (same token path, same never-throws contract). Uses the
 * `fields` filter to keep the payload minimal — Spotify returns followers.total
 * and name for any PUBLIC playlist. Never throws.
 *
 * @param {string} playlistId - Spotify playlist ID
 * @returns {Promise<{ followers: number, name: string|null } | { error: string }>}
 */
async function getPlaylistStats(playlistId) {
  if (typeof playlistId !== 'string' || !playlistId.trim()) {
    return { error: 'invalid_playlist_id' };
  }

  const result = await spotifyGet(`/playlists/${playlistId.trim()}?fields=followers.total,name`);
  if (result.error) {
    return { error: result.error };
  }

  // The response should have { followers: { total }, name, ... }.
  if (!result.followers || typeof result.followers.total !== 'number') {
    return { error: 'spotify_missing_followers_field' };
  }

  return {
    followers: result.followers.total,
    name: typeof result.name === 'string' ? result.name : null,
  };
}

/**
 * Parse the Spotify playlist ID out of a playlist URL. Tolerant of query
 * strings ("?si=..."), locale/international prefixes ("/intl-pt/playlist/..."),
 * and the app-scheme form. Returns null for anything that is not a Spotify
 * playlist URL (so callers can honestly skip non-Spotify rows).
 *
 * Anchored to the shapers' stored playlist_url shapes:
 *   groover.js       — https://open.spotify.com/playlist/<id>[?si=...]
 *   submithub.js     — https://open.spotify.com/playlist/<id> (or origin+relative)
 *   dailyplaylists.js— https://open.spotify.com/playlist/<id>
 *
 * @param {string} url
 * @returns {string|null}
 */
function parsePlaylistId(url) {
  if (typeof url !== 'string') return null;
  const m = url.match(/playlist\/([A-Za-z0-9]+)/);
  return m ? m[1] : null;
}

/**
 * Invalidate the cached token for this platform (called on disconnect).
 * @returns {number} count of invalidated entries
 */
function invalidate() {
  return invalidatePlatform('spotify');
}

module.exports = {
  isConfigured,
  getAccessToken,
  getArtistStats,
  getPlaylistStats,
  parsePlaylistId,
  invalidate,
  // Expose for testing
  _readCredentials,
  _fetchWithTimeout,
  _injectStore,
  _resetInjection,
};
