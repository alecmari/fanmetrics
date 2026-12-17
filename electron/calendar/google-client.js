'use strict';

// Google Calendar read client (MAIN process). PLAN-1.7 §4.3. 1.7 phase 2,
// 2026-10-01. Read-only: calendarList.list and events.list, nothing else. It
// never writes to Google and is only called when the sync engine is asked to
// read (no polling, no timers of its own).
//
// HOUSE PATTERN (as electron/youtube/analytics-client.js): every public
// function NEVER THROWS; it resolves to data or { error: '<typed code>' }.
// Tokens only ever live in an Authorization header or a token-request body
// built inside the shared fetch helper, which never logs. This module logs
// nothing.
//
// SIGN-IN reuses the shared loopback helper (connectors/loopback-oauth.js) with
// the read-only scope CALENDAR_SCOPE. Token custody (where the refresh token
// is kept) belongs to the caller: makeRefreshTokenProvider takes a getter.
//
// FAILURES
//   401 on a read          -> one forced token refresh, then one retry; a second
//                             401 is gcal_reauth_required.
//   invalid_grant (token)  -> gcal_reauth_required ("Google Calendar needs you
//                             to sign in again"); never retried.
//   410 Gone               -> gcal_sync_token_expired (the engine drops the
//                             token and reads everything again).
//   429, 403 rate limit    -> capped exponential backoff with EQUAL jitter
//                             (never less than half the step, so a retry is
//                             never immediate), up to RATE_LIMIT_RETRIES, then
//                             gcal_rate_limited. A Retry-After header (when the
//                             fetch helper passes headers on) is honoured up to
//                             the cap.
//   403 daily quota        -> gcal_rate_limited at once (quotaExceeded /
//                             dailyLimitExceeded cannot succeed today).
//   5xx / timeout / network -> SERVER_RETRIES retries, then gcal_unavailable.
//   any other non-2xx      -> gcal_request_failed (with the status).
//
// API
//   CALENDAR_SCOPE, FULL_READ_DAYS_BACK (90), FULL_READ_DAYS_AHEAD (365)
//   createGoogleCalendarClient({ tokenProvider, fetchImpl?, sleep?, rng?, now? })
//     .listCalendars()  -> { ok, items: [{ id, summary, timeZone, primary, accessRole }] } | { error }
//     .listEvents({ calendarId, syncToken?, pageToken?, timeMin?, timeMax? })
//                       -> { ok, items, nextPageToken, nextSyncToken } | { error, status }
//     .fullReadWindow() -> { timeMin, timeMax } (ISO)
//   makeRefreshTokenProvider({ clientId, clientSecret?, getRefreshToken, fetchImpl?, now? })
//     -> { getAccessToken({ forceRefresh }) -> { accessToken, expiresAt } | { error }, invalidate() }
//   authorize({ clientId, clientSecret?, openBrowser, timeoutMs?, abortSignal?, fetchImpl? })
//     -> { refreshToken, accessToken, expiresIn, scope } | { error }
//     A grant without CALENDAR_SCOPE, or with any Calendar WRITE scope, is
//     refused (gcal_scope_mismatch) and its tokens are not handed back.

const { _fetchWithTimeout } = require('../connectors/fetch');
const { runLoopbackFlow } = require('../connectors/loopback-oauth');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const API_BASE = 'https://www.googleapis.com/calendar/v3';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

const FULL_READ_DAYS_BACK = 90;
const FULL_READ_DAYS_AHEAD = 365;
const PAGE_SIZE = 250;
const MAX_PAGES = 200; // a runaway nextPageToken loop stops here (50,000 rows)
const RATE_LIMIT_RETRIES = 5;
const SERVER_RETRIES = 3;
const BACKOFF = Object.freeze({ baseMs: 500, capMs: 16_000 });
const TOKEN_REFRESH_SKEW_MS = 60_000;
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded']);
// Every Calendar scope that can write. A grant carrying one is refused.
const CALENDAR_WRITE_SCOPES = new Set([
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.events.owned',
  'https://www.googleapis.com/auth/calendar.app.created',
  'https://www.googleapis.com/auth/calendar.calendarlist',
  'https://www.googleapis.com/auth/calendar.calendars',
  'https://www.googleapis.com/auth/calendar.acls',
  'https://www.googleapis.com/auth/calendar.settings',
]);

const DAY_MS = 86_400_000;

function _defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function _reasons(json) {
  const errs = json && json.error && Array.isArray(json.error.errors) ? json.error.errors : [];
  return errs.map((e) => (e && typeof e.reason === 'string' ? e.reason : '')).filter(Boolean);
}

/** 'rate' | 'quota' | 'server' | 'gone' | 'unauthorized' | 'other' for a non-2xx / failed result. */
function classify(res) {
  if (!res || res.error) return 'server'; // timeout / network: retried like a 5xx
  const s = res.status;
  if (s === 401) return 'unauthorized';
  if (s === 410) return 'gone';
  if (s === 429) return 'rate';
  if (s === 403 && _reasons(res.json).some((r) => QUOTA_REASONS.has(r))) return 'quota';
  if (s === 403 && _reasons(res.json).some((r) => RATE_LIMIT_REASONS.has(r))) return 'rate';
  if (s >= 500 && s <= 599) return 'server';
  return 'other';
}

/**
 * Equal jitter: uniform in [step/2, step], step = min(cap, base * 2^attempt).
 * A Retry-After (seconds) raises the wait, still capped.
 */
function retryDelay(attempt, { baseMs = BACKOFF.baseMs, capMs = BACKOFF.capMs, rng = Math.random, retryAfterMs = 0 } = {}) {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const step = Math.min(capMs, baseMs * Math.pow(2, n));
  const jittered = Math.floor(step / 2 + rng() * (step / 2));
  const ra = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? Math.min(capMs, retryAfterMs) : 0;
  return Math.max(jittered, ra);
}

// Retry-After in ms from a fetch result that carries headers (a plain object,
// as connectors/fetch.js passes it on, or a Headers); 0 when absent or
// unreadable. Both forms: delay-seconds ('7') and an HTTP-date (measured
// against now()). The caller caps it (retryDelay).
function _retryAfterMs(res, now = Date.now) {
  const h = res && res.headers;
  if (!h) return 0;
  const v = typeof h.get === 'function' ? h.get('retry-after') : (h['retry-after'] ?? h['Retry-After']);
  if (v == null) return 0;
  const raw = String(v).trim();
  if (!raw) return 0;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n * 1000 : 0;
  }
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return 0;
  const ms = at - now();
  return ms > 0 ? ms : 0;
}

/** The granted scope string -> null when acceptable, else the error code. */
function checkGrantedScope(scope) {
  // Google always echoes `scope`; a missing one cannot be checked, so it is refused.
  if (typeof scope !== 'string' || !scope.trim()) return 'gcal_scope_mismatch';
  const granted = scope.trim().split(/\s+/);
  if (!granted.includes(CALENDAR_SCOPE)) return 'gcal_scope_mismatch';
  if (granted.some((g) => CALENDAR_WRITE_SCOPES.has(g))) return 'gcal_scope_mismatch';
  return null;
}

/** Google's token endpoint answer -> 'revoked' (sign in again) or 'transient'. */
function classifyTokenFailure(res) {
  if (!res || res.error) return 'transient';
  const s = res.status;
  if (s === 429 || (s >= 500 && s <= 599)) return 'transient';
  const code = res.json && typeof res.json.error === 'string' ? res.json.error : '';
  if (code === 'invalid_grant' || code === 'invalid_client' || code === 'invalid_token' || code === 'unauthorized_client') return 'revoked';
  if (s === 400 || s === 401 || s === 403) return 'revoked';
  return 'transient';
}

/**
 * Access tokens from a stored refresh token. getRefreshToken() is the
 * caller's custody (secret store); it may return a promise. The access token
 * is kept in memory only.
 */
function makeRefreshTokenProvider({ clientId, clientSecret = null, getRefreshToken, fetchImpl = _fetchWithTimeout, now = Date.now } = {}) {
  let cached = null;
  return {
    async getAccessToken({ forceRefresh = false } = {}) {
      if (!forceRefresh && cached && cached.expiresAt - TOKEN_REFRESH_SKEW_MS > now()) return { ...cached };
      let refreshToken = null;
      try { refreshToken = await getRefreshToken(); } catch (_) { refreshToken = null; }
      if (!clientId || typeof refreshToken !== 'string' || !refreshToken) return { error: 'gcal_reauth_required' };
      const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
      if (clientSecret) body.set('client_secret', clientSecret);
      const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!res || res.error || !res.ok || !res.json || typeof res.json.access_token !== 'string') {
        if (classifyTokenFailure(res) === 'revoked') { cached = null; return { error: 'gcal_reauth_required' }; }
        return { error: 'gcal_token_temporarily_unavailable' };
      }
      const expiresIn = typeof res.json.expires_in === 'number' ? res.json.expires_in : 3600;
      cached = { accessToken: res.json.access_token, expiresAt: now() + expiresIn * 1000 };
      return { ...cached };
    },
    invalidate() { cached = null; },
  };
}

/**
 * The read-only Google sign-in in the browser (loopback + PKCE + state).
 * Resolves the tokens for the caller to keep; this module keeps nothing.
 */
async function authorize({ clientId, clientSecret, openBrowser, timeoutMs, abortSignal, fetchImpl } = {}) {
  if (!clientId) return { error: 'gcal_not_configured' };
  const flow = await runLoopbackFlow({
    errorPrefix: 'gcal',
    authorizeUrl: AUTHORIZE_URL,
    tokenUrl: TOKEN_URL,
    clientId,
    clientSecret,
    scope: CALENDAR_SCOPE,
    // Google returns a refresh token only with offline access on first consent.
    extraAuthParams: { access_type: 'offline', prompt: 'consent' },
    timeoutMs,
    openBrowser,
    abortSignal,
    fetchImpl,
  });
  if (flow.error) return { error: flow.error };
  const t = flow.tokens || {};
  const scopeErr = checkGrantedScope(t.scope);
  if (scopeErr) return { error: scopeErr };
  if (!t.refresh_token) return { error: 'gcal_no_refresh_token' };
  return { refreshToken: t.refresh_token, accessToken: t.access_token || null, expiresIn: typeof t.expires_in === 'number' ? t.expires_in : 3600, scope: t.scope };
}

function createGoogleCalendarClient({ tokenProvider, fetchImpl = _fetchWithTimeout, sleep = _defaultSleep, rng = Math.random, now = Date.now } = {}) {
  if (!tokenProvider || typeof tokenProvider.getAccessToken !== 'function') {
    throw new Error('A token provider is required.');
  }

  // One authenticated GET with the retry policy above. -> { ok, json } | { error, status }
  async function _get(url) {
    let tok = await tokenProvider.getAccessToken({ forceRefresh: false });
    if (tok.error) return { error: tok.error, status: 0 };
    let refreshed = false;
    let rateTries = 0;
    let serverTries = 0;
    for (;;) {
      const res = await fetchImpl(url, { method: 'GET', headers: { Authorization: `Bearer ${tok.accessToken}`, Accept: 'application/json' } });
      if (res && !res.error && res.ok) return { ok: true, json: res.json || {} };
      const kind = classify(res);
      const status = (res && res.status) || 0;
      if (kind === 'unauthorized') {
        if (refreshed) return { error: 'gcal_reauth_required', status };
        refreshed = true;
        tok = await tokenProvider.getAccessToken({ forceRefresh: true });
        if (tok.error) return { error: tok.error, status: 0 };
        continue;
      }
      if (kind === 'gone') return { error: 'gcal_sync_token_expired', status };
      if (kind === 'quota') return { error: 'gcal_rate_limited', status };
      if (kind === 'rate') {
        if (rateTries >= RATE_LIMIT_RETRIES) return { error: 'gcal_rate_limited', status };
        await sleep(retryDelay(rateTries, { ...BACKOFF, rng, retryAfterMs: _retryAfterMs(res, now) }));
        rateTries += 1;
        continue;
      }
      if (kind === 'server') {
        if (serverTries >= SERVER_RETRIES) return { error: 'gcal_unavailable', status };
        await sleep(retryDelay(serverTries, { ...BACKOFF, rng, retryAfterMs: _retryAfterMs(res, now) }));
        serverTries += 1;
        continue;
      }
      return { error: 'gcal_request_failed', status };
    }
  }

  async function listCalendars() {
    const items = [];
    let pageToken = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const u = new URL(`${API_BASE}/users/me/calendarList`);
      u.searchParams.set('maxResults', '250');
      u.searchParams.set('showHidden', 'true');
      if (pageToken) u.searchParams.set('pageToken', pageToken);
      const r = await _get(u.toString());
      if (r.error) return r;
      for (const c of Array.isArray(r.json.items) ? r.json.items : []) {
        if (!c || typeof c.id !== 'string' || !c.id) continue;
        items.push({
          id: c.id,
          summary: typeof c.summaryOverride === 'string' && c.summaryOverride ? c.summaryOverride : (typeof c.summary === 'string' ? c.summary : null),
          timeZone: typeof c.timeZone === 'string' ? c.timeZone : null,
          primary: c.primary === true,
          accessRole: typeof c.accessRole === 'string' ? c.accessRole : null,
        });
      }
      pageToken = typeof r.json.nextPageToken === 'string' && r.json.nextPageToken ? r.json.nextPageToken : null;
      if (!pageToken) return { ok: true, items };
    }
    return { error: 'gcal_too_many_pages', status: 0 };
  }

  /** The first full read: 90 days back to 365 days ahead. */
  function fullReadWindow() {
    const t = now();
    return { timeMin: new Date(t - FULL_READ_DAYS_BACK * DAY_MS).toISOString(), timeMax: new Date(t + FULL_READ_DAYS_AHEAD * DAY_MS).toISOString() };
  }

  /**
   * ONE page of events.list. singleEvents=true (each recurring instance is a
   * row), showDeleted=true (cancellations arrive). With a syncToken Google
   * forbids timeMin / timeMax, so they are only sent on a full read.
   */
  async function listEvents({ calendarId, syncToken = null, pageToken = null, timeMin = null, timeMax = null } = {}) {
    if (typeof calendarId !== 'string' || !calendarId) return { error: 'gcal_bad_request', status: 0 };
    const u = new URL(`${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`);
    u.searchParams.set('singleEvents', 'true');
    u.searchParams.set('showDeleted', 'true');
    u.searchParams.set('maxResults', String(PAGE_SIZE));
    if (syncToken) {
      u.searchParams.set('syncToken', syncToken);
    } else {
      if (timeMin) u.searchParams.set('timeMin', timeMin);
      if (timeMax) u.searchParams.set('timeMax', timeMax);
    }
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const r = await _get(u.toString());
    if (r.error) return r;
    return {
      ok: true,
      items: Array.isArray(r.json.items) ? r.json.items : [],
      timeZone: typeof r.json.timeZone === 'string' ? r.json.timeZone : null,
      nextPageToken: typeof r.json.nextPageToken === 'string' && r.json.nextPageToken ? r.json.nextPageToken : null,
      nextSyncToken: typeof r.json.nextSyncToken === 'string' && r.json.nextSyncToken ? r.json.nextSyncToken : null,
    };
  }

  return { listCalendars, listEvents, fullReadWindow };
}

module.exports = {
  CALENDAR_SCOPE, FULL_READ_DAYS_BACK, FULL_READ_DAYS_AHEAD, PAGE_SIZE, MAX_PAGES, RATE_LIMIT_RETRIES, SERVER_RETRIES,
  TOKEN_URL, AUTHORIZE_URL, API_BASE,
  createGoogleCalendarClient, makeRefreshTokenProvider, authorize, classify, classifyTokenFailure,
  retryDelay, checkGrantedScope, retryAfterMs: _retryAfterMs,
};
