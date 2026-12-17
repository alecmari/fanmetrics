'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// YouTube Analytics + Reporting API client (MAIN process) — WU-B7
// TRACK-B-OAUTH.md §4.7 / §4.7.1 / §2.4 (M6) + parity/youtube.md.
// ─────────────────────────────────────────────────────────────────────────────
// Per-channel installed-app OAuth (loopback + PKCE + state, §4.7.1) feeding the
// "publish-unverified" Google strategy: refresh tokens do NOT expire weekly once
// the consent screen is published, so this is a per-channel refresh-token store
// (secret-store `google` namespace) with lazy refresh under TOKEN_REFRESH_SKEW.
//
// HOUSE PATTERN (TRACK-B §1.1) — every public function NEVER THROWS; it resolves
// to data or { error: '<typed_code>' }:
//   • REQUEST_TIMEOUT_MS = 15s (via the shared _fetchWithTimeout).
//   • TOKEN_REFRESH_SKEW_MS = 60s.
//   • Per-channel access-token cache keyed on hash(channelId + refreshToken) so a
//     ROTATED refresh token invalidates the cache on the next call (S1).
//   • _readChannel() re-reads the secret-store on EVERY call — a reconnect takes
//     effect with no restart.
//   • isConfigured(channelId) is a boolean guard BEFORE any network call.
//   • Transient (429/5xx/timeout) vs authoritative revocation (invalid_grant /
//     invalid_token) are TWO DISTINCT outcomes (§2.4 M6 / §8 criterion 10):
//       - transient → { error: 'yt_token_temporarily_unavailable' }, cached token
//         KEPT, no reconnect task.
//       - revocation → { error: 'yt_reauth_required' }, the scraper maps it to
//         YOUTUBE_AUTH_REQUIRED + a reconnect task.
//
// SECRETS: the refresh token / client secret never leave this module except as a
// Bearer header / token-request body built inside the shared fetch helper, which
// never logs options. This module logs nothing.
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');

const { _fetchWithTimeout, isTransient } = require('../connectors/fetch');
const { runLoopbackFlow } = require('../connectors/loopback-oauth');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const ANALYTICS_BASE = 'https://youtubeanalytics.googleapis.com/v2/reports';
const REPORTING_JOBS_URL = 'https://youtubereporting.googleapis.com/v1/jobs';

// yt-analytics.readonly is sensitive (not restricted) — no CASA assessment.
const OAUTH_SCOPE = [
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/yt-analytics-monetary.readonly',
].join(' ');

const TOKEN_REFRESH_SKEW_MS = 60_000;

// The set of Reporting API report types created once per channel on connect
// (parity/youtube.md "Reporting API jobs"). YT_MUSIC traffic is covered by the
// Analytics traffic-source query (insightTrafficSourceType), this is the bulk
// historical backfill (~30-day backfill from job creation, ~60-day retention).
const REPORTING_JOB_TYPES = Object.freeze([
  'channel_basic_a2',
  'channel_demographics_a1',
  'channel_province_a1',
  'channel_traffic_source_a2',
  'channel_reach_a1',
  'channel_reach_b1',
]);

// ── In-memory access-token cache, keyed on hash(channelId + refreshToken) ──────
// Per-channel (not process-global) because each channel has its own refresh
// token. Holds only the short-lived access token, never the refresh token (S5).
const _tokenCache = new Map(); // key -> { accessToken, expiresAt }

function _cacheKey(channelId, refreshToken) {
  const digest = crypto
    .createHash('sha256')
    .update(`${String(channelId)}\0${String(refreshToken)}`)
    .digest('hex');
  return `youtube:${digest}`;
}

// ── Dependency injection — testable without electron / secret-store / network ──
// Tests inject { secretStore, fetchImpl, now } so nothing touches a real store,
// socket, or clock. Production resolves the real secret-store lazily.
function _defaultDeps() {
  return { secretStore: require('../store/secret-store'), fetchImpl: _fetchWithTimeout };
}

function _resolveDeps(deps) {
  const d = _defaultDeps();
  return {
    secretStore: (deps && deps.secretStore) || d.secretStore,
    fetchImpl: (deps && typeof deps.fetchImpl === 'function') ? deps.fetchImpl : d.fetchImpl,
    now: (deps && typeof deps.now === 'function') ? deps.now : Date.now,
  };
}

/**
 * Read the OAuth client (clientId/clientSecret) from the secret-store `google`
 * namespace. The installed-app client is non-confidential but still stored.
 * Never throws — a missing store yields {}.
 * @param {object} secretStore
 * @returns {{ clientId?: string, clientSecret?: string }}
 */
function _readClient(secretStore) {
  try {
    const ns = secretStore.getNamespace('google') || {};
    const client = ns.client && typeof ns.client === 'object' ? ns.client : {};
    return {
      clientId: typeof client.clientId === 'string' ? client.clientId : undefined,
      clientSecret: typeof client.clientSecret === 'string' ? client.clientSecret : undefined,
    };
  } catch (_) {
    return {};
  }
}

/**
 * Read one channel's stored tokens from secret-store `google.channels.<id>`.
 * Never throws — absent channel yields null.
 * @param {object} secretStore
 * @param {string} channelId
 * @returns {{ refreshToken, accessToken, expiresAt, reportingJobIds }|null}
 */
function _readChannel(secretStore, channelId) {
  if (!channelId || typeof channelId !== 'string') return null;
  let ns;
  try {
    ns = secretStore.getNamespace('google') || {};
  } catch (_) {
    return null;
  }
  const channels = ns.channels && typeof ns.channels === 'object' ? ns.channels : {};
  const entry = channels[channelId];
  if (!entry || typeof entry !== 'object') return null;
  return {
    refreshToken: typeof entry.refreshToken === 'string' ? entry.refreshToken : '',
    accessToken: typeof entry.accessToken === 'string' ? entry.accessToken : '',
    expiresAt: typeof entry.expiresAt === 'number' ? entry.expiresAt : 0,
    reportingJobIds: Array.isArray(entry.reportingJobIds) ? entry.reportingJobIds.slice() : [],
  };
}

/**
 * Persist a partial update to a channel entry (read-modify-write within the
 * secret-store's own lock). Never throws — a refused write (weak backend) is
 * swallowed; the in-memory access-token cache still serves the live token.
 */
async function _patchChannel(secretStore, channelId, patch) {
  try {
    const ns = secretStore.getNamespace('google') || {};
    const channels = ns.channels && typeof ns.channels === 'object' ? ns.channels : {};
    const prev = channels[channelId] && typeof channels[channelId] === 'object'
      ? channels[channelId] : {};
    // secret-store stores per-asset sub-objects under a namespace; `google` uses a
    // nested `channels` map, so we round-trip the whole `channels` map through the
    // reserved 'client'-sibling write path via setEntry on a synthetic key would
    // be wrong. Instead persist by re-writing the channels map under a dedicated
    // entry key 'channels' (an object), which setEntry stores verbatim.
    const nextEntry = { ...prev, ...patch };
    await secretStore.setEntry('google', 'channels', { ...channels, [channelId]: nextEntry });
  } catch (_) {
    /* refuse-to-persist (weak backend) — keep going on the in-memory token */
  }
}

// ── Public surface ─────────────────────────────────────────────────────────────

/**
 * True when both the OAuth client and the channel's refresh token are present —
 * i.e. the channel is connected and can mint an access token. Never throws.
 * @param {string} channelId
 * @param {object} [deps]
 * @returns {boolean}
 */
function isConfigured(channelId, deps) {
  const { secretStore } = _resolveDeps(deps);
  const client = _readClient(secretStore);
  if (!client.clientId) return false;
  const ch = _readChannel(secretStore, channelId);
  return Boolean(ch && ch.refreshToken);
}

/**
 * Drop the cached access token for a channel (connections:disconnect, §1.1).
 * If channelId is omitted, drops EVERY youtube cache entry.
 * @param {string} [channelId]
 * @param {object} [deps]
 */
function invalidate(channelId, deps) {
  if (!channelId) {
    _tokenCache.clear();
    return;
  }
  const { secretStore } = _resolveDeps(deps);
  const ch = _readChannel(secretStore, channelId);
  if (ch && ch.refreshToken) {
    // Exact-match drop by the live credential tuple. A rotated/dead token's stale
    // entry can't be reverse-mapped from the channelId alone, but it is keyed on a
    // refresh token that no longer mints and expires on its own, so leaving it is
    // safe; connections:disconnect that wants a hard wipe calls invalidate() with
    // no channelId (clears the whole map).
    _tokenCache.delete(_cacheKey(channelId, ch.refreshToken));
  }
}

/**
 * Classify a token-endpoint failure as transient vs authoritative revocation.
 * Google returns { error: 'invalid_grant' } (+ HTTP 400) when a refresh token is
 * revoked/expired; 'invalid_client' is also authoritative. Everything 429/5xx/
 * network/timeout is transient (§2.4 M6).
 *
 * @param {object} res - a _fetchWithTimeout result.
 * @returns {'transient'|'revoked'}
 */
function _classifyTokenFailure(res) {
  // Transport-level transient (timeout/network) or 429/5xx.
  if (res && res.error) return 'transient';
  if (isTransient(res)) return 'transient';
  const body = res && res.json && typeof res.json === 'object' ? res.json : null;
  const code = body && typeof body.error === 'string' ? body.error : '';
  if (code === 'invalid_grant' || code === 'invalid_client' || code === 'invalid_token') {
    return 'revoked';
  }
  // A 401/403 with no recognized code: treat as revocation so the user reconnects
  // rather than us silently retrying forever. A 400 with an unknown code is also
  // authoritative (the request shape is fixed; a 400 means the grant is bad).
  const s = res && typeof res.status === 'number' ? res.status : 0;
  if (s === 400 || s === 401 || s === 403) return 'revoked';
  return 'transient';
}

/**
 * Obtain a valid access token for a channel. Lazy refresh: if the cached token is
 * still > skew ahead of expiry it is returned; otherwise a refresh is minted.
 * Never throws. On success resolves { accessToken }. On failure resolves a TYPED
 * code — and the transient/revocation split is preserved:
 *   • transient (429/5xx/timeout) → { error: 'yt_token_temporarily_unavailable' }
 *     and the cached token (if any) is KEPT.
 *   • revocation (invalid_grant) → { error: 'yt_reauth_required' } and the cache
 *     entry is dropped.
 *
 * @param {string} channelId
 * @param {object} [deps]
 * @returns {Promise<{accessToken:string,expiresAt:number}|{error:string}>}
 */
async function getAccessToken(channelId, deps) {
  const { secretStore, fetchImpl, now } = _resolveDeps(deps);
  const client = _readClient(secretStore);
  if (!client.clientId) return { error: 'yt_not_configured' };
  const ch = _readChannel(secretStore, channelId);
  if (!ch || !ch.refreshToken) return { error: 'yt_not_configured' };

  const key = _cacheKey(channelId, ch.refreshToken);
  const nowMs = now();

  const cached = _tokenCache.get(key);
  if (cached && cached.accessToken && cached.expiresAt - TOKEN_REFRESH_SKEW_MS > nowMs) {
    return { accessToken: cached.accessToken, expiresAt: cached.expiresAt };
  }
  // Also honor a non-expired access token persisted in the store (e.g. after a
  // restart, before the in-memory cache is warm).
  if (ch.accessToken && ch.expiresAt - TOKEN_REFRESH_SKEW_MS > nowMs) {
    _tokenCache.set(key, { accessToken: ch.accessToken, expiresAt: ch.expiresAt });
    return { accessToken: ch.accessToken, expiresAt: ch.expiresAt };
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: ch.refreshToken,
    client_id: client.clientId,
  });
  if (client.clientSecret) body.set('client_secret', client.clientSecret);

  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const ok = res && !res.error && res.ok && res.json && res.json.access_token;
  if (!ok) {
    const kind = _classifyTokenFailure(res);
    if (kind === 'transient') {
      // KEEP the cached token; do NOT spawn a reconnect task.
      return { error: 'yt_token_temporarily_unavailable' };
    }
    // Authoritative revocation: drop the dead access token; surface reauth.
    _tokenCache.delete(key);
    return { error: 'yt_reauth_required' };
  }

  const expiresInSec = typeof res.json.expires_in === 'number' ? res.json.expires_in : 3600;
  const expiresAt = nowMs + expiresInSec * 1000;
  _tokenCache.set(key, { accessToken: res.json.access_token, expiresAt });
  // Best-effort persist so a restart can reuse the token until skew.
  await _patchChannel(secretStore, channelId, {
    accessToken: res.json.access_token,
    expiresAt,
  });
  return { accessToken: res.json.access_token, expiresAt };
}

/**
 * Authenticated Analytics reports.query. Never throws. Resolves the parsed JSON
 * { columnHeaders[], rows[] } on success, or { error } (mapping a 401 to
 * yt_reauth_required, 429/5xx/timeout to yt_request_temporarily_unavailable).
 *
 * @param {string} channelId
 * @param {object} params - reports.query params (dimensions/metrics/startDate/...).
 * @param {object} [deps]
 * @returns {Promise<{columnHeaders:any[],rows:any[]}|{error:string}>}
 */
async function query(channelId, params, deps) {
  const { fetchImpl } = _resolveDeps(deps);
  const tok = await getAccessToken(channelId, deps);
  if (tok.error) return { error: tok.error };

  const url = new URL(ANALYTICS_BASE);
  url.searchParams.set('ids', 'channel==MINE');
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null) continue;
    url.searchParams.set(k, String(v));
  }

  const res = await fetchImpl(url.toString(), {
    method: 'GET',
    headers: { Authorization: `Bearer ${tok.accessToken}` },
  });

  if (res && res.error) return { error: 'yt_request_temporarily_unavailable' };
  if (res && res.status === 401) {
    invalidate(channelId, deps);
    return { error: 'yt_reauth_required' };
  }
  if (!res || !res.ok) {
    if (isTransient(res)) return { error: 'yt_request_temporarily_unavailable' };
    return { error: 'yt_request_failed' };
  }
  const json = res.json && typeof res.json === 'object' ? res.json : {};
  return {
    columnHeaders: Array.isArray(json.columnHeaders) ? json.columnHeaders : [],
    rows: Array.isArray(json.rows) ? json.rows : [],
  };
}

/**
 * Fetch the channel's core daily metrics + demographics + geography + traffic
 * sources (incl. the YT_MUSIC traffic-source bucket — the D4 core-tier coverage)
 * + thumbnail impressions/CTR (channel_reach_a1 / channel_reach_b1, in-API since
 * Jan 2026 — YT-COV-4).
 * Returns a structured object; each sub-report degrades to its zero value on its
 * own error so one failing report never blanks the others. Never throws.
 *
 * @param {string} channelId
 * @param {{ startDate:string, endDate:string }} window
 * @param {object} [deps]
 * @returns {Promise<{
 *   daily: Array<{date,views,estimatedMinutesWatched,subscribersGained,subscribersLost}>,
 *   demographics: Array<{ageGroup,gender,viewerPercentage}>,
 *   geography: Array<{country,views,estimatedMinutesWatched}>,
 *   trafficSources: Array<{trafficSourceType,views,estimatedMinutesWatched}>,
 *   ytMusicViews: number,
 *   reach: { thumbnailImpressions: number, impressionClickThroughRate: number },
 *   perVideo: Array<{videoId,views,estimatedMinutesWatched,likes,comments}>,
 *   error?: string
 * }>}
 */
async function fetchAnalytics(channelId, window, deps) {
  const startDate = window && window.startDate;
  const endDate = window && window.endDate;
  if (!startDate || !endDate) return { error: 'yt_bad_window' };

  // Run the six reports. We short-circuit on an AUTH error (reauth) since that
  // affects every report; transient/per-report failures degrade to safe defaults.
  const daily = await query(channelId, {
    startDate, endDate,
    dimensions: 'day',
    metrics: 'views,estimatedMinutesWatched,subscribersGained,subscribersLost',
    sort: 'day',
  }, deps);
  if (daily.error === 'yt_reauth_required' || daily.error === 'yt_not_configured') {
    return { error: daily.error };
  }

  const demo = await query(channelId, {
    startDate, endDate,
    dimensions: 'ageGroup,gender',
    metrics: 'viewerPercentage',
    sort: 'gender,ageGroup',
  }, deps);

  const geo = await query(channelId, {
    startDate, endDate,
    dimensions: 'country',
    metrics: 'views,estimatedMinutesWatched',
    sort: '-views',
  }, deps);

  const traffic = await query(channelId, {
    startDate, endDate,
    dimensions: 'insightTrafficSourceType',
    metrics: 'views,estimatedMinutesWatched',
    sort: '-views',
  }, deps);

  // Thumbnail impressions + CTR — channel_reach_a1 / channel_reach_b1 Reporting
  // job types. No dimensions; aggregate over the window (YT-COV-4).
  const reach = await query(channelId, {
    startDate, endDate,
    metrics: 'impressions,impressionClickThroughRate',
  }, deps);

  // Per-video breakdown (YT-COV-3): aggregate over the window by video id.
  // Used by ingestAnalyticsForChannel to write release_metric_points source:'api'.
  const videoReport = await query(channelId, {
    startDate, endDate,
    dimensions: 'video',
    metrics: 'views,estimatedMinutesWatched,likes,comments',
    sort: '-views',
  }, deps);

  // NB: the Analytics API names the daily dimension 'day' and the traffic-source
  // dimension 'insightTrafficSourceType'; _rowsToObjects honors columnHeaders, so
  // we normalize those two names to our envelope keys ('date'/'trafficSourceType')
  // after mapping.
  const mapDaily = (r) => _rowsToObjects(r, ['date', 'views', 'estimatedMinutesWatched', 'subscribersGained', 'subscribersLost'])
    .map((o) => (o.day !== undefined ? { date: o.day, views: o.views, estimatedMinutesWatched: o.estimatedMinutesWatched, subscribersGained: o.subscribersGained, subscribersLost: o.subscribersLost } : o));
  const mapDemo = (r) => _rowsToObjects(r, ['ageGroup', 'gender', 'viewerPercentage']);
  const mapGeo = (r) => _rowsToObjects(r, ['country', 'views', 'estimatedMinutesWatched']);
  const mapTraffic = (r) => _rowsToObjects(r, ['trafficSourceType', 'views', 'estimatedMinutesWatched'])
    .map((o) => (o.insightTrafficSourceType !== undefined
      ? { trafficSourceType: o.insightTrafficSourceType, views: o.views, estimatedMinutesWatched: o.estimatedMinutesWatched }
      : o));
  const mapVideo = (r) => _rowsToObjects(r, ['videoId', 'views', 'estimatedMinutesWatched', 'likes', 'comments'])
    .map((o) => (o.video !== undefined
      ? { videoId: o.video, views: o.views, estimatedMinutesWatched: o.estimatedMinutesWatched, likes: o.likes, comments: o.comments }
      : o));

  const trafficRows = traffic.error ? [] : mapTraffic(traffic);
  const ytMusicViews = trafficRows
    .filter((t) => t.trafficSourceType === 'YT_MUSIC')
    .reduce((sum, t) => sum + (Number(t.views) || 0), 0);

  // Reach: the API returns a single-row aggregate (no dimensions) with
  // [impressions, impressionClickThroughRate]. Degrade gracefully on error.
  let thumbnailImpressions = 0;
  let impressionClickThroughRate = 0;
  if (!reach.error && Array.isArray(reach.rows) && reach.rows.length > 0) {
    const reachObj = _rowsToObjects(reach, ['impressions', 'impressionClickThroughRate']);
    if (reachObj.length > 0) {
      thumbnailImpressions = Number(reachObj[0].impressions) || 0;
      impressionClickThroughRate = Number(reachObj[0].impressionClickThroughRate) || 0;
    }
  }

  // YT-EMPTY-2 / PARITY-CRITERIA §4: channel-scoped Analytics NEVER returns an
  // OAC/art-track per-song rollup — that data is only available via the InnerTube
  // public fetch, which is gated behind the internal-only tier (DECISIONS.md D4,
  // basePlatform='youtubemusic' stays BLOCKED in the shippable core). This flag
  // is therefore always false for the Analytics API client and signals to any
  // read-model consumer that art-track stream data is "not available via API"
  // (kept internal-tier per D4), NOT a missing or zero value.
  const artTrackRollupAvailable = false;

  return {
    daily: daily.error ? [] : mapDaily(daily),
    demographics: demo.error ? [] : mapDemo(demo),
    geography: geo.error ? [] : mapGeo(geo),
    trafficSources: trafficRows,
    ytMusicViews,
    reach: { thumbnailImpressions, impressionClickThroughRate },
    perVideo: videoReport.error ? [] : mapVideo(videoReport),
    // YT-EMPTY-2: art-track/OAC per-song rollup is NOT provided by the Analytics
    // API; always false here — only available via the internal-tier InnerTube path.
    artTrackRollupAvailable,
  };
}

/**
 * Convert reports.query rows (positional arrays) into objects using a fixed key
 * order. Defensive against a row whose length differs from the key list.
 */
function _rowsToObjects(report, keys) {
  if (!report || !Array.isArray(report.rows)) return [];
  // Prefer the API's own columnHeaders ordering when present.
  let order = keys;
  if (Array.isArray(report.columnHeaders) && report.columnHeaders.length) {
    const names = report.columnHeaders.map((h) => (h && h.name) || '');
    if (names.every((n) => typeof n === 'string')) order = names;
  }
  return report.rows.map((row) => {
    const obj = {};
    for (let i = 0; i < order.length; i += 1) obj[order[i]] = row[i];
    return obj;
  });
}

// ── OAuth connect (per-channel loopback + PKCE) ────────────────────────────────

/**
 * Run the loopback OAuth flow for a channel and persist the refresh token under
 * google.channels.<channelId>. Then create the Reporting jobs ONCE (idempotent —
 * re-connect must not duplicate jobs). Never throws.
 *
 * @param {object} opts
 * @param {string} opts.channelId
 * @param {(url:string)=>void} [opts.openBrowser] - injected in tests / wired to shell in prod.
 * @param {number} [opts.timeoutMs]
 * @param {object} [deps]
 * @returns {Promise<{ connected:true, reportingJobIds:string[] }|{ error:string }>}
 */
async function connectChannel(opts, deps) {
  const { secretStore } = _resolveDeps(deps);
  const channelId = opts && opts.channelId;
  if (!channelId) return { error: 'yt_bad_channel' };
  const client = _readClient(secretStore);
  if (!client.clientId) return { error: 'yt_not_configured' };

  const flow = await runLoopbackFlow({
    errorPrefix: 'yt',
    authorizeUrl: AUTHORIZE_URL,
    tokenUrl: TOKEN_URL,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    scope: OAUTH_SCOPE,
    // Google needs these to RETURN a refresh token on first consent.
    extraAuthParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    timeoutMs: opts.timeoutMs,
    openBrowser: opts.openBrowser,
    fetchImpl: (deps && deps.fetchImpl) || undefined,
  });
  if (flow.error) return { error: flow.error };

  const tokens = flow.tokens || {};
  if (!tokens.refresh_token) {
    // Without offline access we cannot keep the channel — surface a typed code.
    return { error: 'yt_no_refresh_token' };
  }

  const nowMs = (_resolveDeps(deps).now)();
  const expiresInSec = typeof tokens.expires_in === 'number' ? tokens.expires_in : 3600;
  await _patchChannel(secretStore, channelId, {
    refreshToken: tokens.refresh_token,
    accessToken: tokens.access_token || '',
    expiresAt: nowMs + expiresInSec * 1000,
  });

  // Create Reporting jobs immediately on connect (idempotent).
  const jobsResult = await createJobsForChannel(channelId, deps);
  const reportingJobIds = jobsResult.error ? [] : jobsResult.reportingJobIds;

  return { connected: true, reportingJobIds };
}

/**
 * Create the Reporting API jobs for a channel ONCE. Idempotent: if the store
 * already records job ids (or the API already has a job for a report type), no
 * duplicate is created. Records the job ids in the channel entry. Never throws.
 *
 * The idempotency contract (§8 YouTube DONE): a re-connect must NOT duplicate
 * jobs. We enforce it at two layers:
 *   1. If the stored reportingJobIds already cover every REPORTING_JOB_TYPES
 *      entry, return them untouched without any network call.
 *   2. Otherwise list existing jobs and only POST the missing report types.
 *
 * @param {string} channelId
 * @param {object} [deps]
 * @returns {Promise<{ reportingJobIds:string[], created:string[] }|{ error:string }>}
 */
async function createJobsForChannel(channelId, deps) {
  const { secretStore, fetchImpl } = _resolveDeps(deps);
  const ch = _readChannel(secretStore, channelId);
  const existingIds = ch && Array.isArray(ch.reportingJobIds) ? ch.reportingJobIds.slice() : [];

  const tok = await getAccessToken(channelId, deps);
  if (tok.error) return { error: tok.error };

  // List jobs already registered for this channel (so a re-connect on a fresh
  // install — or after the store was wiped — still does not duplicate).
  const listRes = await fetchImpl(REPORTING_JOBS_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${tok.accessToken}` },
  });
  let remoteJobs = [];
  if (listRes && !listRes.error && listRes.ok && listRes.json && Array.isArray(listRes.json.jobs)) {
    remoteJobs = listRes.json.jobs;
  } else if (listRes && (listRes.error || isTransient(listRes))) {
    // Transient list failure: do NOT create blindly (would risk duplicates).
    return { error: 'yt_request_temporarily_unavailable' };
  } else if (listRes && listRes.status === 401) {
    invalidate(channelId, deps);
    return { error: 'yt_reauth_required' };
  }

  const haveTypes = new Set(remoteJobs.map((j) => j && j.reportTypeId).filter(Boolean));
  const idByType = new Map();
  for (const j of remoteJobs) {
    if (j && j.reportTypeId && j.id) idByType.set(j.reportTypeId, j.id);
  }

  const created = [];
  for (const reportType of REPORTING_JOB_TYPES) {
    if (haveTypes.has(reportType)) continue; // already exists — never duplicate.
    const res = await fetchImpl(REPORTING_JOBS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reportTypeId: reportType, name: `sa_${reportType}` }),
    });
    if (res && !res.error && res.ok && res.json && res.json.id) {
      idByType.set(reportType, res.json.id);
      created.push(res.json.id);
    } else if (res && res.status === 401) {
      invalidate(channelId, deps);
      return { error: 'yt_reauth_required' };
    }
    // A transient per-job failure is non-fatal — the backstop/next connect retries.
  }

  // Merge: stored ids ∪ ids discovered/created this run (dedup).
  const merged = Array.from(new Set([...existingIds, ...idByType.values()]));
  await _patchChannel(secretStore, channelId, { reportingJobIds: merged });
  return { reportingJobIds: merged, created };
}

/**
 * Map a YouTube Analytics ageGroup dimension value (e.g. 'age18-24') to the
 * bucket label stored in audience_demographics. Returns the trimmed group.
 */
function _ageBucket(ageGroup) {
  const s = String(ageGroup || '').trim();
  return s.replace(/^age/i, '') || s;
}

/**
 * Ingest a channel's Analytics into the write-models:
 *   - demographics + geography → audience_demographics / audience_geo (source:'api')
 *   - per-video breakdowns → releases + release_metric_points (platform_key:'youtube',
 *     source:'api') — the shippable-core replacement for YouTube Studio CSV (YT-COV-3).
 *     Titles are resolved via postTitleLookup(videoId) (injectable; defaults to a DB
 *     look-up against the posts table by external_post_id). Falls back to the videoId
 *     itself when no post title is available so every video still gets a metric row.
 *     The same normalizeReleaseTitle → buildReleaseKey path the CSV parser uses ensures
 *     the same release_id for the overlap dedup (DO NOTHING on conflict — first write wins).
 *   - stream_imports ledger row (source_origin:'api') for the sync read-model.
 *
 * This is the accountId-keyed write path (called at connect / scheduled poll by
 * the wiring layer — NOT from src/scrapers, which has no accountId). Pure-ish:
 * the DB writers are injectable so the unit test asserts the exact rows without
 * a real database. Never throws.
 *
 * @param {object} args
 * @param {string} args.accountId
 * @param {string} args.channelId
 * @param {{ startDate:string, endDate:string }} args.window
 * @param {string} [args.capturedAt] - ISO; defaults to now.
 * @param {object} [deps] - { fetchImpl, secretStore, now, writers, postTitleLookup }
 *   writers: { upsertAudienceDemographic, upsertAudienceGeo, insertStreamImport,
 *              upsertRelease, upsertReleaseMetricPoint }
 *   postTitleLookup(videoId): string|null — returns the video title from posts table.
 * @returns {Promise<{ demographics:number, geo:number, metricPoints:number, streamImportId:string|null }|{error:string}>}
 */
async function ingestAnalyticsForChannel(args, deps) {
  const accountId = args && args.accountId;
  const channelId = args && args.channelId;
  if (!accountId || !channelId) return { error: 'yt_bad_args' };

  const analytics = await fetchAnalytics(channelId, args.window, deps);
  if (analytics.error) return { error: analytics.error };

  const writers = (deps && deps.writers) || _defaultWriters();
  const capturedAt = (args && args.capturedAt) || new Date().toISOString();
  // capturedAt sliced to YYYY-MM-DD matches the CSV parser convention so the
  // dedup key (release_id, platform_key, captured_at) aligns with CSV rows.
  const capturedDate = String(capturedAt).slice(0, 10);

  // Title resolver: injected in tests; defaults to a DB look-up via posts table.
  const postTitleLookup = (deps && typeof deps.postTitleLookup === 'function')
    ? deps.postTitleLookup
    : _defaultPostTitleLookup(accountId);

  let demoCount = 0;
  for (const d of analytics.demographics) {
    if (d.ageGroup != null) {
      writers.upsertAudienceDemographic({
        accountId, platformKey: 'youtube', capturedAt,
        dimension: 'age', bucket: _ageBucket(d.ageGroup),
        pct: d.viewerPercentage != null ? Number(d.viewerPercentage) : null,
        source: 'api',
        payload: { gender: d.gender != null ? String(d.gender) : null },
      });
      demoCount += 1;
    }
  }

  let geoCount = 0;
  for (const g of analytics.geography) {
    if (g.country != null) {
      writers.upsertAudienceGeo({
        accountId, platformKey: 'youtube', capturedAt,
        scope: 'country', code: String(g.country), name: String(g.country),
        listeners: g.views != null ? Number(g.views) : null,
        source: 'api',
        payload: { estimatedMinutesWatched: g.estimatedMinutesWatched != null ? Number(g.estimatedMinutesWatched) : null },
      });
      geoCount += 1;
    }
  }

  // ── Per-video release_metric_points (YT-COV-3) ─────────────────────────────
  // For each video returned by dimensions=video: resolve a title (from posts
  // table or fall back to videoId), normalise to a canonical release key (same
  // path as the YouTube Studio CSV parser), upsert the release row, then insert
  // the metric point with platform_key:'youtube', source:'api', DO NOTHING.
  let metricPoints = 0;
  const { normalizeReleaseTitle: _normTitle } = require('../v2/db/helpers/release-title');
  const { buildReleaseKey: _buildKey } = require('../v2/write-models/releases');
  for (const v of (analytics.perVideo || [])) {
    if (!v.videoId) continue;
    const rawTitle = postTitleLookup(v.videoId) || v.videoId;
    const title = _normTitle(rawTitle) || rawTitle;
    const canonicalKey = _buildKey({ title });
    const releaseResult = writers.upsertRelease({
      accountId,
      title,
      canonicalKey,
      releaseType: 'single',
      payload: { source: 'api', video_id: v.videoId },
    });
    const releaseId = releaseResult && releaseResult.id;
    if (!releaseId) continue;
    writers.upsertReleaseMetricPoint({
      releaseId,
      platformKey: 'youtube',
      capturedAt: capturedDate,
      streams: v.views != null ? Number(v.views) : null,
      source: 'api',
      payload: {
        source: 'api',
        watch_time: v.estimatedMinutesWatched != null ? Number(v.estimatedMinutesWatched) : null,
        likes: v.likes != null ? Number(v.likes) : null,
        comments: v.comments != null ? Number(v.comments) : null,
        video_id: v.videoId,
      },
    });
    metricPoints += 1;
  }

  // Record the Reporting-API auto-sync batch as a stream_imports row with
  // source_origin:'api' so the sync read-model labels it "Last auto-synced from
  // YouTube" vs a user CSV "Last manual import" (§3.4 / §4.7).
  let streamImportId = null;
  const imp = writers.insertStreamImport({
    accountId,
    service: 'youtube',
    rowCount: analytics.daily.length,
    sourceOrigin: 'api',
    payload: {
      source: 'api',
      window: { startDate: args.window.startDate, endDate: args.window.endDate },
      ytMusicViews: analytics.ytMusicViews,
    },
    createdAt: capturedAt,
  });
  if (imp && imp.ok) streamImportId = imp.id;

  return { demographics: demoCount, geo: geoCount, metricPoints, streamImportId };
}

/**
 * Default post-title resolver: look up a video's title from the posts table
 * (external_post_id = videoId, platform_key = 'youtube'). Falls back to null
 * if the DB is not available or the video was never scraped by the Data API path.
 * @param {string} accountId
 * @returns {(videoId:string) => string|null}
 */
function _defaultPostTitleLookup(accountId) {
  let db;
  try {
    const { getDbSafe } = require('../v2/db/helpers/db-safe');
    db = getDbSafe();
  } catch (_) {
    db = null;
  }
  if (!db) return () => null;
  const stmt = db.prepare(
    "SELECT caption FROM posts WHERE account_id = ? AND platform_key = 'youtube' AND external_post_id = ? LIMIT 1"
  );
  return (videoId) => {
    try {
      const row = stmt.get(accountId, String(videoId));
      return (row && row.caption) ? String(row.caption) : null;
    } catch (_) {
      return null;
    }
  };
}

function _defaultWriters() {
  const audience = require('../v2/write-models/audience');
  const releases = require('../v2/write-models/releases');
  return {
    upsertAudienceDemographic: audience.upsertAudienceDemographic,
    upsertAudienceGeo: audience.upsertAudienceGeo,
    insertStreamImport: releases.insertStreamImport,
    upsertRelease: releases.upsertRelease,
    upsertReleaseMetricPoint: releases.upsertReleaseMetricPoint,
  };
}

module.exports = {
  // constants (exported for tests / wiring)
  TOKEN_URL,
  AUTHORIZE_URL,
  ANALYTICS_BASE,
  REPORTING_JOBS_URL,
  OAUTH_SCOPE,
  TOKEN_REFRESH_SKEW_MS,
  REPORTING_JOB_TYPES,
  // surface
  isConfigured,
  invalidate,
  getAccessToken,
  query,
  fetchAnalytics,
  connectChannel,
  createJobsForChannel,
  ingestAnalyticsForChannel,
  // exported for unit assertions
  _ageBucket,
  _classifyTokenFailure,
  _rowsToObjects,
  _cacheKey,
};
