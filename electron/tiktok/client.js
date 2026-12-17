'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// TikTok Display API client (MAIN process) — WU-B3 / TRACK-B §4.3
//
// Auth: TikTok Login Kit, per-artist authorization-code + PKCE flow (loopback).
// Tokens stored in the secret-store `tiktok` namespace keyed by open_id.
// Token lifetimes: access ~24h, refresh ~365d.
//
// Hardening law:
//   • NEVER throws to callers — every public fn resolves data or { error: '<code>' }
//   • TOKEN_REFRESH_SKEW_MS = 60 000 (60s ahead of real expiry)
//   • _readCredentials() re-reads the secret store on EVERY call (no restart needed)
//   • isConfigured(openId) boolean guard before any network call
//   • Transient (429/5xx/timeout) vs authoritative revocation (invalid_grant/
//     expired_refresh) MUST be two distinct outcomes (TRACK-B §2.4 M6)
//   • Cache keyed on hash(openId + refreshToken) so rotating the refresh token
//     invalidates the cached access token on next call (TRACK-B §1.1 S1)
//   • Cover image URLs carry ~6h CDN TTL — a dead cover MUST NOT null the post
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');
const { _fetchWithTimeout, isTransient } = require('../connectors/fetch');
const { _safeInt } = require('../../src/shared/_safe-int'); // DEEP-045: single shared _safeInt

// ── TikTok Display API endpoint constants ────────────────────────────────────
const TT_API_BASE = 'https://open.tiktokapis.com';
const TT_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const TT_REVOKE_URL = 'https://open.tiktokapis.com/v2/oauth/revoke/';
const TT_USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/';
const TT_VIDEO_LIST_URL = 'https://open.tiktokapis.com/v2/video/list/';

const TOKEN_REFRESH_SKEW_MS = 60_000;

// Ceiling on a caller-supplied `minRemainingMs`. TikTok access tokens live ~24h,
// so a minimum at or above that is unsatisfiable by construction and turns every
// call into a refresh. 12h leaves room for the 4h scheduler cadence and any
// plausible successor while staying safely under the token's life.
const MAX_MIN_REMAINING_MS = 12 * 60 * 60 * 1000;
const VIDEO_PAGE_SIZE = 20;

// Per-client dependency injection seam so tests can swap the secret store and
// fetch without requiring real Electron.
let _secretStore = null;
function _getSecretStore() {
  if (_secretStore) return _secretStore;
  // Lazy require so tests that inject fakes can load this module before electron.
  return require('../store/secret-store');
}

// ── Per-artist in-memory token cache ─────────────────────────────────────────
// Map<cacheKey, { accessToken, expiresAt }>
// Key = hash(openId + ':' + refreshToken) so rotating the refresh token forces
// a new cache entry — the stale one is simply never read again.
const _tokenCache = new Map();

function _makeTokenCacheKey(openId, refreshToken) {
  const material = `${String(openId)}:${String(refreshToken)}`;
  return `tiktok:${crypto.createHash('sha256').update(material).digest('hex')}`;
}

/**
 * Read the TikTok credential entry for an artist (by open_id).
 * Re-reads the store on EVERY call (no stale cache).
 * @param {string} openId  TikTok open_id (per-artist key in the tiktok namespace)
 * @returns {{ clientId?:string, clientSecret?:string, accessToken?:string,
 *             refreshToken?:string, accessExpiresAt?:number, refreshExpiresAt?:number } | null}
 */
function _readCredentials(openId, secretStoreDep) {
  try {
    const store = secretStoreDep || _getSecretStore();
    const ns = store.getNamespace('tiktok');
    const client = (ns.client && typeof ns.client === 'object') ? ns.client : {};
    const entry = (ns[openId] && typeof ns[openId] === 'object') ? ns[openId] : null;
    if (!entry) return null;
    return {
      clientId: String(client.clientId || ''),
      clientSecret: String(client.clientSecret || ''),
      accessToken: String(entry.accessToken || ''),
      refreshToken: String(entry.refreshToken || ''),
      accessExpiresAt: typeof entry.accessExpiresAt === 'number' ? entry.accessExpiresAt : 0,
      refreshExpiresAt: typeof entry.refreshExpiresAt === 'number' ? entry.refreshExpiresAt : 0,
    };
  } catch (_) {
    return null;
  }
}

/**
 * True when the artist has a valid refresh token stored (isConfigured check).
 * @param {string} openId
 * @param {object} [deps] test injection
 * @returns {boolean}
 */
function isConfigured(openId, deps) {
  const secretStoreDep = deps && deps.secretStore;
  const cred = _readCredentials(openId, secretStoreDep);
  return !!(cred && cred.refreshToken);
}

/**
 * Obtain a valid access token for the artist. Refreshes lazily when near expiry.
 * @param {string} openId
 * @param {object} [deps] test injection { secretStore, fetchImpl }
 * @returns {Promise<{accessToken:string}|{error:string}>}
 */
async function getAccessToken(openId, deps) {
  const secretStoreDep = deps && deps.secretStore;
  const fetchImpl = (deps && typeof deps.fetchImpl === 'function') ? deps.fetchImpl : _fetchWithTimeout;

  const cred = _readCredentials(openId, secretStoreDep);
  if (!cred || !cred.refreshToken) {
    return { error: 'tt_not_configured' };
  }

  const cacheKey = _makeTokenCacheKey(openId, cred.refreshToken);
  const now = Date.now();

  // How much life a token must have left to be handed back without refreshing.
  //
  // The 60s default serves ad-hoc callers, who only need a token that will
  // survive the request they are about to make. A caller may require MORE, and
  // the scheduled refresh job does: it asks for a token with its own skew of
  // life left so that a proactive renewal actually happens on its cadence. Take
  // the larger of the two — a caller may raise this bar, never lower it.
  // The requested minimum must be FEASIBLE. A value at or above the token's own
  // lifetime can never be satisfied — even a just-issued token fails the check —
  // so every call would refresh, and each refresh would immediately be
  // considered stale again: a refresh storm, and one that repeatedly exercises
  // the lost-response window this whole path is meant to avoid. Infinity and
  // NaN do the same thing. Anything infeasible is ignored and the 60s floor
  // applies, which degrades to the previous behaviour rather than to a loop.
  const requested = deps && deps.minRemainingMs;
  const requestedMin = (
    typeof requested === 'number' &&
    Number.isFinite(requested) &&
    requested > 0 &&
    requested <= MAX_MIN_REMAINING_MS
  ) ? requested : 0;
  const minRemainingMs = Math.max(TOKEN_REFRESH_SKEW_MS, requestedMin);

  // Cache hit: reuse if still fresh (ahead of skew window).
  const cached = _tokenCache.get(cacheKey);
  if (
    cached &&
    typeof cached.accessToken === 'string' &&
    cached.accessToken &&
    cached.expiresAt - minRemainingMs > now
  ) {
    return { accessToken: cached.accessToken };
  }

  // Check if the access token we stored is still fresh (from secret store).
  if (
    cred.accessToken &&
    cred.accessExpiresAt - minRemainingMs > now
  ) {
    // Also cache it.
    _tokenCache.set(cacheKey, { accessToken: cred.accessToken, expiresAt: cred.accessExpiresAt });
    return { accessToken: cred.accessToken };
  }

  // Check refresh token expiry (365d TTL).
  if (cred.refreshExpiresAt && cred.refreshExpiresAt <= now) {
    // Refresh token itself is expired → authoritative revocation.
    return { error: 'tt_auth_required' };
  }

  // Need to refresh.
  if (!cred.clientId || !cred.clientSecret) {
    return { error: 'tt_not_configured' };
  }

  const body = new URLSearchParams({
    client_key: cred.clientId,
    client_secret: cred.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: cred.refreshToken,
  });

  const result = await fetchImpl(TT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (result.error) {
    // Transport failure — transient.
    return { error: 'tt_token_temporarily_unavailable' };
  }

  if (!result.ok) {
    const errorData = (result.json && result.json.error) ? result.json.error : '';
    // Authoritative revocation: invalid_grant, expired/revoked token.
    if (
      result.status === 400 ||
      result.status === 401 ||
      errorData === 'invalid_grant' ||
      errorData === 'invalid_token' ||
      errorData === 'refresh_token_expired' ||
      errorData === 'access_denied'
    ) {
      return { error: 'tt_auth_required' };
    }
    // Transient: 429, 5xx.
    if (isTransient(result)) {
      return { error: 'tt_token_temporarily_unavailable' };
    }
    return { error: 'tt_auth_required' };
  }

  const json = result.json;
  // LIVE-PROBE finding (2026-07-05): TikTok's token endpoint signals errors
  // IN-BAND — HTTP 200 with { error: 'invalid_client'|'invalid_grant'|...,
  // error_description } and NO access_token. Without this branch a revoked
  // refresh token (invalid_grant) or wrong app creds (invalid_client) were
  // misclassified as the generic 'tt_token_exchange_failed', so the refresh-job
  // never marked them 'revoked' and the UI never asked for a reconnect.
  if (json && typeof json.error === 'string' && json.error) {
    if (json.error === 'invalid_client') {
      // App-level client key/secret is wrong — a configuration problem, not a
      // per-artist revocation.
      return { error: 'tt_not_configured' };
    }
    if (
      json.error === 'invalid_grant' ||
      json.error === 'invalid_token' ||
      json.error === 'refresh_token_expired' ||
      json.error === 'access_denied'
    ) {
      return { error: 'tt_auth_required' };
    }
    return { error: 'tt_token_exchange_failed' };
  }
  if (!json || !json.access_token) {
    return { error: 'tt_token_exchange_failed' };
  }

  const newAccessToken = json.access_token;
  // TikTok returns expires_in in SECONDS; convert to absolute epoch ms.
  const accessExpiresAt = now + (typeof json.expires_in === 'number' ? json.expires_in * 1000 : 24 * 3600 * 1000);
  const newRefreshToken = json.refresh_token || cred.refreshToken;
  const refreshExpiresIn = typeof json.refresh_expires_in === 'number' ? json.refresh_expires_in * 1000 : 365 * 24 * 3600 * 1000;
  const refreshExpiresAt = now + refreshExpiresIn;

  // Persist new tokens.
  try {
    const store = secretStoreDep || _getSecretStore();
    const ns = store.getNamespace('tiktok');
    const existing = (ns[openId] && typeof ns[openId] === 'object') ? ns[openId] : {};
    await store.setEntry('tiktok', openId, {
      ...existing,
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      accessExpiresAt,
      refreshExpiresAt,
      // Stamped INSIDE the try, after the write is prepared and only on the
      // success path: refresh-job.js:_isDue treats a missing lastRefreshedAt as
      // "due", so advancing it on a failed refresh would mark the entry fresh
      // when nothing was actually refreshed, and the job would stop retrying.
      // Nothing wrote this field before, so staleness scheduling never ran.
      lastRefreshedAt: now,
    });
  } catch (_) {
    // Persist failure is non-fatal — we still return the new token. Crucially
    // lastRefreshedAt is NOT advanced, so the next tick sees this entry as due.
  }

  // Update in-memory cache keyed on new refresh token.
  const newCacheKey = _makeTokenCacheKey(openId, newRefreshToken);
  _tokenCache.set(newCacheKey, { accessToken: newAccessToken, expiresAt: accessExpiresAt });

  return { accessToken: newAccessToken };
}

/**
 * GET /v2/user/info/ — follower_count, following_count, video_count.
 * @param {string} openId  TikTok open_id
 * @param {object} [deps]  test injection { secretStore, fetchImpl }
 * @returns {Promise<{follower_count:number, following_count:number, video_count:number}|{error:string}>}
 */
async function getUserStats(openId, deps) {
  const fetchImpl = (deps && typeof deps.fetchImpl === 'function') ? deps.fetchImpl : _fetchWithTimeout;

  const tokenResult = await getAccessToken(openId, deps);
  if (tokenResult.error) return { error: tokenResult.error };

  const url = `${TT_USER_INFO_URL}?fields=follower_count,following_count,video_count`;
  const result = await fetchImpl(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
  });

  if (result.error) {
    return { error: 'tt_token_temporarily_unavailable' };
  }

  if (!result.ok) {
    if (_isScopeError(result)) return { error: 'tt_scope_required' };
    if (_isRevocationStatus(result)) return { error: 'tt_auth_required' };
    if (isTransient(result)) return { error: 'tt_token_temporarily_unavailable' };
    return { error: 'tt_api_error' };
  }

  const json = result.json;
  // LIVE finding (2026-09-01, first real sandbox call): TikTok returns the
  // stats FLAT under `data.user` — `data.user.follower_count` — exactly as
  // its Get User Info reference documents. This code (and its fixtures)
  // expected a `data.user.stats` sub-object that the API has never sent, so
  // every real reply was classified `tt_api_malformed`. The nested form is
  // still tolerated so no fixture or future shape change can wedge the path.
  const user = json && json.data && json.data.user;
  if (!user || typeof user !== 'object') {
    return { error: 'tt_api_malformed' };
  }
  const stats = (user.stats && typeof user.stats === 'object') ? user.stats : user;
  if (!('follower_count' in stats) && !('following_count' in stats) && !('video_count' in stats)) {
    // A user object with none of the requested fields is the scope-denied
    // silhouette (fields stripped, no error code) — say so, not "malformed".
    return { error: 'tt_scope_required' };
  }
  return {
    follower_count: _safeInt(stats.follower_count),
    following_count: _safeInt(stats.following_count),
    video_count: _safeInt(stats.video_count),
  };
}

/**
 * GET /v2/video/list/ — cursor-assembled full video list.
 * Assembles ALL pages (20 per page) into a single ordered array.
 * @param {string} openId
 * @param {number} [maxVideos=100]  soft cap; fetches until cursor exhausted or cap reached
 * @param {object} [deps]  test injection { secretStore, fetchImpl }
 * @returns {Promise<{videos: Array}|{error:string}>}
 */
async function getVideoList(openId, maxVideos, deps) {
  const max = (typeof maxVideos === 'number' && maxVideos > 0) ? maxVideos : 100;
  const fetchImpl = (deps && typeof deps.fetchImpl === 'function') ? deps.fetchImpl : _fetchWithTimeout;

  const tokenResult = await getAccessToken(openId, deps);
  if (tokenResult.error) return { error: tokenResult.error };

  const fields = [
    'id',
    'video_description',
    'create_time',
    'like_count',
    'comment_count',
    'view_count',
    'share_count',
    'cover_image_url',
  ].join(',');

  const videos = [];
  let cursor = null;
  let hasMore = true;

  // Per TikTok's Video List reference the field set is a QUERY parameter
  // (`POST /v2/video/list/?fields=…`); the JSON body carries only max_count and
  // the optional cursor. (2026-09-01 — was sent in the body.)
  const listUrl = `${TT_VIDEO_LIST_URL}?fields=${encodeURIComponent(fields)}`;

  while (hasMore && videos.length < max) {
    const body = {
      max_count: VIDEO_PAGE_SIZE,
    };
    if (cursor !== null) body.cursor = cursor;

    const result = await fetchImpl(listUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenResult.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (result.error) {
      return { error: 'tt_token_temporarily_unavailable' };
    }

    if (!result.ok) {
      if (_isScopeError(result)) return { error: 'tt_scope_required' };
      if (_isRevocationStatus(result)) return { error: 'tt_auth_required' };
      if (isTransient(result)) return { error: 'tt_token_temporarily_unavailable' };
      return { error: 'tt_api_error' };
    }

    const json = result.json;
    if (!json || !json.data) {
      return { error: 'tt_api_malformed' };
    }

    const pageVideos = Array.isArray(json.data.videos) ? json.data.videos : [];
    for (const v of pageVideos) {
      videos.push(v);
      if (videos.length >= max) break;
    }

    hasMore = !!(json.data.has_more);
    cursor = (json.data.cursor !== undefined && json.data.cursor !== null)
      ? json.data.cursor
      : null;

    // If no new videos came back, break to avoid infinite loops.
    if (pageVideos.length === 0) break;
  }

  return { videos };
}

/**
 * Drop the in-memory token cache for all entries (used by connections:disconnect).
 * @param {string} [openId]  if provided, only invalidate that artist's cache entries.
 *   If omitted, invalidates ALL TikTok cache entries.
 */
function invalidate(openId) {
  if (openId) {
    // Drop all entries that COULD belong to this openId (we can't reconstruct
    // the exact key without the refreshToken, so scan the Map for tiktok: prefix).
    for (const k of Array.from(_tokenCache.keys())) {
      if (k.startsWith('tiktok:')) _tokenCache.delete(k);
    }
  } else {
    for (const k of Array.from(_tokenCache.keys())) {
      if (k.startsWith('tiktok:')) _tokenCache.delete(k);
    }
  }
}

/**
 * Inject a test secret store (unit-test helper). In production, the module
 * uses the real electron/store/secret-store. Call with null to reset.
 * @param {object|null} store
 */
function _injectSecretStore(store) {
  _secretStore = store;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * True when the response status indicates authoritative token revocation.
 * (401 + 403 for invalid/revoked token, not 429/5xx which are transient.)
 */
// TikTok answers "the token is valid, but this app was never granted that
// permission" with a 401/403 whose error code names the SCOPE rather than the
// token. The remedy is different from a revoked credential — the user has to
// re-authorize to GRANT a permission, not to replace one — so it needs its own
// classification. Before this existed, a scope denial fell through to the
// generic `tt_api_error`, which reads as "TikTok is broken" and gives the user
// nothing to act on. Note the ordering constraint: _isRevocationStatus() treats
// a 401/403 with no error code as revocation, so the scope check must run
// FIRST or it can never be reached.
const TT_SCOPE_ERROR_CODES = new Set([
  'scope_not_authorized',
  'scope_permission_missing',
  'insufficient_scope',
]);

function _errorCodeOf(result) {
  const rawError = result && result.json && (result.json.error || result.json.error_code);
  const code = (rawError && typeof rawError === 'object')
    ? (rawError.code || rawError.error_code || '')
    : rawError;
  return String(code || '').toLowerCase();
}

function _isScopeError(result) {
  const s = result && result.status;
  if (s !== 401 && s !== 403) return false;
  const code = _errorCodeOf(result);
  if (!code) return false; // no code at all is a token problem, not a scope one
  if (TT_SCOPE_ERROR_CODES.has(code)) return true;
  // Forward-compatible: any code that names a scope is a scope problem. Guard
  // against a token code that merely happens to contain the substring.
  return code.includes('scope') && !code.includes('token');
}

function _isRevocationStatus(result) {
  const s = result && result.status;
  if (s === 401 || s === 403) {
    // LIVE-PROBE finding (2026-07-05): the Display API nests the code —
    // { data: {}, error: { code: 'access_token_invalid', message, log_id } }.
    // The old read (json.error) stringified to '[object Object]' so a real
    // revoked/invalid token fell through to the generic 'tt_api_error' instead
    // of 'tt_auth_required'. Prefer error.code when error is an object.
    const rawError = result.json && (result.json.error || result.json.error_code);
    const errorCode = (rawError && typeof rawError === 'object')
      ? (rawError.code || rawError.error_code || '')
      : rawError;
    // Treat as revocation if the error body suggests a token problem.
    if (
      !errorCode ||
      String(errorCode).includes('invalid') ||
      String(errorCode).includes('expired') ||
      String(errorCode).includes('revoked') ||
      String(errorCode).includes('unauthorized')
    ) {
      return true;
    }
  }
  return false;
}

// _safeInt moved to ../../src/shared/_safe-int (DEEP-045): one shared,
// Math.trunc, null-preserving. Previously this copy passed floats through
// (Number(v)) and coerced absent stats to 0.

module.exports = {
  TOKEN_REFRESH_SKEW_MS,
  VIDEO_PAGE_SIZE,
  isConfigured,
  getAccessToken,
  getUserStats,
  getVideoList,
  invalidate,
  _injectSecretStore,
  _isScopeError,
  _isRevocationStatus,
  _makeTokenCacheKey,
  _tokenCache,
  // Exported constants for tests.
  TT_TOKEN_URL,
  TT_USER_INFO_URL,
  TT_VIDEO_LIST_URL,
};
