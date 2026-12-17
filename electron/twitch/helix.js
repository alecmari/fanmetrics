// Twitch Helix API client (MAIN process).
//
// Reads credentials from settings (twitchClientId / twitchClientSecret),
// manages an app access token via the client-credentials grant, and exposes
// thin read helpers for users, streams, videos (VODs) and clips.
//
// Design notes:
// - Never throws to callers. Every public function resolves to either the
//   requested data or a `{ error }` shape so the IPC layer can pass it through.
// - When the client secret is unset the client is "not configured" and every
//   call returns `{ error: 'twitch_not_configured' }`.
// - Uses global fetch (Node 18+/Electron) with an AbortController timeout.
// - Token cache is module-level/process-global via the shared token-cache module
//   (TRACK-B §1.1 S1/S3). The cache key hashes the FULL credential tuple so
//   rotating clientSecret without changing clientId invalidates the cache on the
//   next call. `invalidate()` drops the live cache immediately on disconnect
//   (TRACK-B §1.1 / connections:disconnect contract).

const { loadSettings } = require('../store/settings-store');
const { getOrMint, makeKey, invalidatePlatform } = require('../connectors/token-cache');
const { isTransient } = require('../connectors/fetch');

const DEFAULT_CLIENT_ID = ''; // bring your own: dev.twitch.tv/console
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const HELIX_BASE = 'https://api.twitch.tv/helix';
const REQUEST_TIMEOUT_MS = 15_000;
// Refresh the app token this many ms before its real expiry.
const TOKEN_REFRESH_SKEW_MS = 60_000;

/**
 * Resolve the configured Twitch credentials.
 * @returns {{ clientId: string, clientSecret: string }}
 */
function _readCredentials() {
  let settings = {};
  try {
    settings = loadSettings() || {};
  } catch {
    settings = {};
  }
  const clientId =
    typeof settings.twitchClientId === 'string' && settings.twitchClientId.trim()
      ? settings.twitchClientId.trim()
      : DEFAULT_CLIENT_ID;
  const clientSecret =
    typeof settings.twitchClientSecret === 'string' ? settings.twitchClientSecret.trim() : '';
  return { clientId, clientSecret };
}

/**
 * True when a client ID and secret are both present (client can authenticate).
 * @returns {boolean}
 */
function isConfigured() {
  const { clientId, clientSecret } = _readCredentials();
  return Boolean(clientId && clientSecret);
}

/**
 * fetch() wrapper with an AbortController timeout. Never throws; resolves to
 * `{ ok, status, json }` or `{ ok:false, error }`.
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
    return { ok: false, error: aborted ? 'twitch_timeout' : 'twitch_network_error' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Obtain an app access token via client-credentials grant. Cached in memory
 * via the shared token-cache module (TRACK-B §1.1 S1/S3) — keyed on
 * hash(clientId + clientSecret) so rotating either credential forces a fresh
 * mint. Concurrent callers for the same key coalesce onto a single in-flight
 * mint. Never throws.
 *
 * @returns {Promise<{ accessToken: string, clientId: string } | { error: string }>}
 */
async function getAppToken() {
  const { clientId, clientSecret } = _readCredentials();
  if (!clientSecret) {
    return { error: 'twitch_not_configured' };
  }

  const cacheKey = makeKey('twitch', [clientId, clientSecret]);

  const result = await getOrMint(
    cacheKey,
    async () => {
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'client_credentials',
      });

      const res = await _fetchWithTimeout(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });

      if (res.error) {
        // Network / timeout errors from _fetchWithTimeout are transient.
        return { error: 'twitch_token_temporarily_unavailable', transient: true };
      }
      if (!res.ok) {
        // 429 / 5xx on the token endpoint = transient; do NOT evict cache or
        // surface a reconnect task (TRACK-B §8 SHARED-10 / §2.4 M6).
        if (isTransient(res.status)) {
          return { error: 'twitch_token_temporarily_unavailable', transient: true };
        }
        // Any other non-ok (400, 401, 403 invalid creds) = authoritative failure.
        return { error: 'twitch_auth_failed' };
      }
      if (!res.json || !res.json.access_token) {
        return { error: 'twitch_auth_failed' };
      }

      const expiresInSec = typeof res.json.expires_in === 'number' ? res.json.expires_in : 3600;
      const expiresAt = Date.now() + expiresInSec * 1000;
      return { accessToken: res.json.access_token, expiresAt };
    },
    TOKEN_REFRESH_SKEW_MS
  );

  if (result.error) {
    // Propagate the transient flag so callers can distinguish transient vs
    // authoritative failures (TRACK-B §8 SHARED-10 / §2.4 M6).
    const out = { error: result.error };
    if (result.transient) out.transient = true;
    return out;
  }
  return { accessToken: result.accessToken, clientId };
}

/**
 * Invalidate the cached app token for Twitch (called by connections:disconnect).
 * Drops ALL Twitch entries from the shared process-global cache immediately,
 * regardless of which credential tuple is currently active.
 * @returns {number} count of invalidated entries
 */
function invalidate() {
  return invalidatePlatform('twitch');
}

/**
 * Authenticated Helix GET. Resolves to the parsed `data` array on success,
 * or `{ error }` on failure. Never throws.
 *
 * @param {string} path - Helix path beginning with '/', e.g. '/users'.
 * @param {Record<string, string|number|Array>} [params]
 * @returns {Promise<any[] | { error: string }>}
 */
async function helixGet(path, params = {}) {
  const token = await getAppToken();
  if (token.error) {
    return { error: token.error };
  }

  const url = new URL(HELIX_BASE + path);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) url.searchParams.append(key, String(v));
    } else {
      url.searchParams.append(key, String(value));
    }
  }

  const res = await _fetchWithTimeout(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      'Client-Id': token.clientId,
    },
  });

  if (res.error) {
    // Network / timeout from _fetchWithTimeout — already a transient typed code
    // (twitch_timeout | twitch_network_error). Pass it through unchanged; both
    // are transient, cache is kept, no reconnect task (TRACK-B §8 SHARED-10 / §2.4 M6).
    return { error: res.error, transient: true };
  }
  if (res.status === 401) {
    // Token may be stale/revoked; drop cache so the next call re-auths.
    invalidatePlatform('twitch');
    return { error: 'twitch_auth_failed' };
  }
  if (!res.ok) {
    // 429 / 5xx = transient backoff, cache kept, no reconnect task
    // (TRACK-B §8 SHARED-10 / §2.4 M6).
    if (isTransient(res.status)) {
      return { error: 'twitch_transient_error', transient: true };
    }
    return { error: 'twitch_request_failed' };
  }
  return res.json && Array.isArray(res.json.data) ? res.json.data : [];
}

/**
 * Authenticated Helix GET returning the full response body (not just .data).
 * Used for endpoints where the response structure differs from the standard
 * array envelope (e.g., /channels/followers which returns { total, data[], pagination }).
 * Never throws.
 *
 * @param {string} path - Helix path beginning with '/', e.g. '/channels/followers'.
 * @param {Record<string, string|number|Array>} [params]
 * @returns {Promise<any | { error: string }>}
 */
async function helixGetRaw(path, params = {}) {
  const token = await getAppToken();
  if (token.error) {
    return { error: token.error };
  }

  const url = new URL(HELIX_BASE + path);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const v of value) url.searchParams.append(key, String(v));
    } else {
      url.searchParams.append(key, String(value));
    }
  }

  const res = await _fetchWithTimeout(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      'Client-Id': token.clientId,
    },
  });

  if (res.error) {
    // Network / timeout from _fetchWithTimeout — already a transient typed code
    // (twitch_timeout | twitch_network_error). Pass it through unchanged; both
    // are transient, cache is kept, no reconnect task (TRACK-B §8 SHARED-10 / §2.4 M6).
    return { error: res.error, transient: true };
  }
  if (res.status === 401) {
    // Token may be stale/revoked; drop cache so the next call re-auths.
    invalidatePlatform('twitch');
    return { error: 'twitch_auth_failed' };
  }
  if (!res.ok) {
    // 429 / 5xx = transient backoff, cache kept, no reconnect task
    // (TRACK-B §8 SHARED-10 / §2.4 M6).
    if (isTransient(res.status)) {
      return { error: 'twitch_transient_error', transient: true };
    }
    return { error: 'twitch_request_failed' };
  }
  return res.json || {};
}

/**
 * Look up a user by login name.
 *
 * The returned `login` is Twitch's OWN canonical login for the resolved user,
 * passed through verbatim as Helix spells it. It is deliberately NOT the
 * operator-typed handle this function was called with (that one is trimmed and
 * lowercased on the way in, and is not authoritative). Returning it gives
 * callers a free rename-detection signal at zero extra request cost. It is
 * never an identity key: a Twitch login can be released and re-registered by a
 * different person, so only the numeric `id` is identity-grade.
 *
 * @param {string} login
 * @returns {Promise<{ id, login, display_name, profile_image_url, description } | null | { error: string }>}
 */
async function getUserByLogin(login) {
  if (!login || typeof login !== 'string') {
    return { error: 'twitch_invalid_login' };
  }
  const data = await helixGet('/users', { login: login.trim().toLowerCase() });
  if (!Array.isArray(data)) return data; // { error }
  const u = data[0];
  if (!u) return null;
  return {
    id: u.id,
    login: u.login,
    display_name: u.display_name,
    profile_image_url: u.profile_image_url,
    description: u.description,
  };
}

/**
 * Current live status for a user.
 * @param {string} userId
 * @returns {Promise<{ isLive, viewerCount, gameName, title, startedAt, thumbnailUrl } | { error: string }>}
 */
async function getStreams(userId) {
  if (!userId) {
    return { error: 'twitch_invalid_user' };
  }
  const data = await helixGet('/streams', { user_id: userId });
  if (!Array.isArray(data)) return data; // { error }
  const s = data[0];
  if (!s) {
    return {
      isLive: false,
      viewerCount: 0,
      gameName: '',
      title: '',
      startedAt: null,
      thumbnailUrl: '',
    };
  }
  return {
    isLive: true,
    viewerCount: typeof s.viewer_count === 'number' ? s.viewer_count : 0,
    gameName: s.game_name || '',
    title: s.title || '',
    startedAt: s.started_at || null,
    thumbnailUrl: s.thumbnail_url || '',
  };
}

/**
 * Parse a Twitch duration string (e.g. "1h2m3s", "15m4s", "59s") to seconds.
 * @param {string} dur
 * @returns {number}
 */
function _parseDurationSec(dur) {
  if (!dur || typeof dur !== 'string') return 0;
  let total = 0;
  const re = /(\d+)([hms])/g;
  let m;
  while ((m = re.exec(dur)) !== null) {
    const n = Number(m[1]);
    if (m[2] === 'h') total += n * 3600;
    else if (m[2] === 'm') total += n * 60;
    else total += n;
  }
  return total;
}

/**
 * VODs / videos for a user.
 * @param {string} userId
 * @param {string} [type='archive'] - archive | highlight | upload | all
 * @returns {Promise<Array<{ id, title, url, durationSec, viewCount, createdAt, thumbnailUrl }> | { error: string }>}
 */
async function getVideos(userId, type = 'archive') {
  if (!userId) {
    return { error: 'twitch_invalid_user' };
  }
  const data = await helixGet('/videos', { user_id: userId, type, first: 20 });
  if (!Array.isArray(data)) return data; // { error }
  return data.map((v) => ({
    id: v.id,
    title: v.title || '',
    url: v.url || '',
    durationSec: _parseDurationSec(v.duration),
    viewCount: typeof v.view_count === 'number' ? v.view_count : 0,
    createdAt: v.created_at || null,
    thumbnailUrl: v.thumbnail_url || '',
  }));
}

/**
 * Top clips for a user (most-viewed first).
 * @param {string} userId
 * @returns {Promise<Array<{ id, title, url, viewCount, createdAt, thumbnailUrl }> | { error: string }>}
 */
async function getClips(userId) {
  if (!userId) {
    return { error: 'twitch_invalid_user' };
  }
  const data = await helixGet('/clips', { broadcaster_id: userId, first: 20 });
  if (!Array.isArray(data)) return data; // { error }
  return data.map((c) => ({
    id: c.id,
    title: c.title || '',
    url: c.url || '',
    viewCount: typeof c.view_count === 'number' ? c.view_count : 0,
    createdAt: c.created_at || null,
    thumbnailUrl: c.thumbnail_url || '',
  }));
}

/**
 * Read the total follower count for a broadcaster via Helix /channels/followers.
 * The app access token authorizes reading only the .total field (no paginated list);
 * the moderator:read:followers scope is required only for the full follower list.
 *
 * Never throws. Returns an integer follower count, or null on any error
 * (invalid userId, non-OK status, malformed JSON, network failure).
 *
 * @param {string} userId - Twitch broadcaster user ID.
 * @returns {Promise<number | null>}
 */
async function getChannelFollowers(userId) {
  if (!userId || typeof userId !== 'string') return null;
  const trimmed = userId.trim();
  if (!trimmed) return null;

  const res = await helixGetRaw('/channels/followers', { broadcaster_id: trimmed, first: 1 });
  if (res.error) {
    return null;
  }

  const total = res.total;
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 0) {
    return null;
  }
  return Math.trunc(total);
}

module.exports = {
  isConfigured,
  getAppToken,
  invalidate,
  helixGet,
  helixGetRaw,
  getUserByLogin,
  getStreams,
  getVideos,
  getClips,
  getChannelFollowers,
  // Exposed for no-leak testing only — the local copy is a pre-shared-helper
  // remnant that is proven non-logging by tests/twitch-fetch-no-leak.test.js.
  _fetchWithTimeout,
};
