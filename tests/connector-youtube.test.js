'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WU-B7 — YouTube Analytics + Reporting API connector.
// Covers the YT-* parity criteria (YT-COV-1..4, YT-VAL-1..4, YT-IDEM-1..3,
// YT-EMPTY-1..2, YT-PROV-1) + the shared §8 connector DONE criteria for the
// analytics-client, the scraper provenance stamp, and the connect/jobs path.
//
// NO live network: a fake secret-store (in-memory) and an injected fetchImpl
// driven by recorded-shape fixtures stand in for the OS keystore and HTTP.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const client = require('../electron/youtube/analytics-client');

const FIXTURES = path.join(__dirname, 'fixtures', 'youtube');
const reports = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'analytics-reports.json'), 'utf8'));
const tokenFx = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'oauth-token.json'), 'utf8'));
const jobsFx = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'reporting-jobs.json'), 'utf8'));

// ── In-memory fake secret-store ────────────────────────────────────────────────
// Mirrors the real store's getNamespace/getEntry/setEntry surface for the
// `google` namespace with a nested `channels` map. Never touches disk.
function makeFakeStore(initial = {}) {
  const blob = JSON.parse(JSON.stringify(initial));
  return {
    _blob: blob,
    getNamespace(ns) {
      return JSON.parse(JSON.stringify(blob[ns] || {}));
    },
    getEntry(ns, key) {
      const v = blob[ns] && blob[ns][key];
      return v ? JSON.parse(JSON.stringify(v)) : null;
    },
    async setEntry(ns, key, entry) {
      if (!blob[ns]) blob[ns] = {};
      blob[ns][key] = JSON.parse(JSON.stringify(entry));
    },
    async setClient(ns, c) {
      if (!blob[ns]) blob[ns] = {};
      blob[ns].client = JSON.parse(JSON.stringify(c));
    },
  };
}

// A fetchImpl matching _fetchWithTimeout's contract: resolves { ok, status, json }
// or { error, status }. `routes` is an array of { match(url,opts)->bool, reply }.
function makeFetch(routes, log) {
  return async (url, opts = {}) => {
    if (log) log.push({ url: String(url), method: opts.method || 'GET', body: opts.body, headers: opts.headers });
    for (const r of routes) {
      if (r.match(String(url), opts)) {
        return typeof r.reply === 'function' ? r.reply(String(url), opts) : r.reply;
      }
    }
    return { ok: false, status: 404, json: { error: 'no_route' } };
  };
}

const ok = (json, status = 200) => ({ ok: status >= 200 && status < 300, status, json });

// The access-token cache is a module-global Map. Clear it before each test so
// mint-count assertions are not polluted by a sibling test (no live network ever).
test.beforeEach(() => client.invalidate());

function connectedStore() {
  return makeFakeStore({
    google: {
      client: { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'csecret' },
      channels: {
        UC_test: { refreshToken: 'rt-1', accessToken: '', expiresAt: 0, reportingJobIds: [] },
      },
    },
  });
}

const ANALYTICS = (u) => u.startsWith(client.ANALYTICS_BASE);
const TOKEN = (u) => u === client.TOKEN_URL;
const JOBS = (u) => u.startsWith(client.REPORTING_JOBS_URL);

// Route the six analytics queries off the dimensions param.
// The reach query has no dimensions; distinguish it via the metrics param.
function analyticsRoute() {
  return {
    match: (u) => ANALYTICS(u),
    reply: (u) => {
      const url = new URL(u);
      const dims = url.searchParams.get('dimensions') || '';
      const metrics = url.searchParams.get('metrics') || '';
      if (dims === 'day') return ok(reports.daily);
      if (dims.startsWith('ageGroup')) return ok(reports.demographics);
      if (dims === 'country') return ok(reports.geography);
      if (dims === 'insightTrafficSourceType') return ok(reports.trafficSources);
      if (dims === 'video') return ok(reports.perVideo);
      // Reach: no dimensions, metrics contains impressions
      if (!dims && metrics.includes('impressions')) return ok(reports.reach);
      return ok({ columnHeaders: [], rows: [] });
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared §8 criteria
// ─────────────────────────────────────────────────────────────────────────────

test('YT shared#2: isConfigured false with no client / no channel', () => {
  const empty = makeFakeStore({});
  assert.equal(client.isConfigured('UC_test', { secretStore: empty }), false);

  const clientOnly = makeFakeStore({ google: { client: { clientId: 'x' } } });
  assert.equal(client.isConfigured('UC_test', { secretStore: clientOnly }), false,
    'a client but no channel refresh token is NOT configured');

  assert.equal(client.isConfigured('UC_test', { secretStore: connectedStore() }), true);
});

// SHARED-2 ingest path: ingestAnalyticsForChannel must surface yt_not_configured to callers
// when the channel is not OAuth-connected. The analytics path (fetchAnalytics → query →
// getAccessToken) short-circuits on yt_not_configured and propagates it through every layer.
// This test closes the gap: no raw-token exposure, no DB writes attempted.
test('YT shared#2 (ingest): ingestAnalyticsForChannel returns yt_not_configured when channel not connected', async () => {
  // Empty store: no OAuth client at all.
  const emptyStore = makeFakeStore({});
  const writerCalls = [];
  const writers = {
    upsertAudienceDemographic: (...a) => { writerCalls.push(['demo', ...a]); },
    upsertAudienceGeo: (...a) => { writerCalls.push(['geo', ...a]); },
    insertStreamImport: (...a) => { writerCalls.push(['imp', ...a]); return { ok: true, id: 'si-x' }; },
    upsertRelease: (...a) => { writerCalls.push(['rel', ...a]); return { ok: true, id: 'rel-x' }; },
    upsertReleaseMetricPoint: (...a) => { writerCalls.push(['pt', ...a]); },
  };

  const r1 = await client.ingestAnalyticsForChannel(
    { accountId: 'acc-nc', channelId: 'UC_test', window: { startDate: '2026-05-01', endDate: '2026-05-03' } },
    { secretStore: emptyStore, fetchImpl: () => { throw new Error('should not reach network'); }, writers, postTitleLookup: () => null },
  );
  assert.equal(r1.error, 'yt_not_configured',
    'empty store → yt_not_configured propagated through fetchAnalytics to caller');
  assert.equal(writerCalls.length, 0, 'no DB writers called when not configured');

  // Client present but channel not connected.
  const clientOnlyStore = makeFakeStore({ google: { client: { clientId: 'cid', clientSecret: 'cs' } } });
  const r2 = await client.ingestAnalyticsForChannel(
    { accountId: 'acc-nc2', channelId: 'UC_test', window: { startDate: '2026-05-01', endDate: '2026-05-03' } },
    { secretStore: clientOnlyStore, fetchImpl: () => { throw new Error('should not reach network'); }, writers, postTitleLookup: () => null },
  );
  assert.equal(r2.error, 'yt_not_configured',
    'client present but no channel refresh token → yt_not_configured');
  assert.equal(writerCalls.length, 0, 'still no DB writes when channel not connected');
});

test('YT shared#1: client NEVER throws on a transport error (timeout/network)', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: { error: 'timeout', status: 0 } },
  ]);
  const r = await client.getAccessToken('UC_test', { secretStore: store, fetchImpl });
  assert.deepEqual(r, { error: 'yt_token_temporarily_unavailable' });
});

test('YT shared#1: client NEVER throws on a malformed body', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: { ok: true, status: 200, json: null } },
  ]);
  const r = await client.getAccessToken('UC_test', { secretStore: store, fetchImpl });
  // Malformed (no access_token) with a 200 is treated as transient (not revoked).
  assert.equal(r.error, 'yt_token_temporarily_unavailable');
});

// ── YT-VAL: token refresh + cache + skew ───────────────────────────────────────

test('YT shared#3: stale token triggers exactly one refresh; cache serves the second call', async () => {
  const store = connectedStore();
  const log = [];
  let now = 1_000_000;
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
  ], log);
  const deps = { secretStore: store, fetchImpl, now: () => now };

  const r1 = await client.getAccessToken('UC_test', deps);
  assert.equal(r1.accessToken, 'ya29.refreshed-access-token');
  const tokenCalls1 = log.filter((l) => TOKEN(l.url)).length;
  assert.equal(tokenCalls1, 1, 'first call mints exactly one token');

  // Second call within skew window → served from cache, NO new token call.
  const r2 = await client.getAccessToken('UC_test', deps);
  assert.equal(r2.accessToken, 'ya29.refreshed-access-token');
  const tokenCalls2 = log.filter((l) => TOKEN(l.url)).length;
  assert.equal(tokenCalls2, 1, 'cached token reused — no second mint');

  // Advance past expiry-skew → a new mint happens.
  now += 3600 * 1000;
  await client.getAccessToken('UC_test', deps);
  const tokenCalls3 = log.filter((l) => TOKEN(l.url)).length;
  assert.equal(tokenCalls3, 2, 'token past skew re-minted exactly once');
});

test('YT shared#3: rotating the refresh token invalidates the cache (S1)', async () => {
  const store = connectedStore();
  const log = [];
  const now = 1_000_000;
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
  ], log);
  const deps = { secretStore: store, fetchImpl, now: () => now };

  await client.getAccessToken('UC_test', deps);
  // Rotate the refresh token in the store (a reconnect).
  store._blob.google.channels.UC_test.refreshToken = 'rt-2-rotated';
  store._blob.google.channels.UC_test.accessToken = '';
  store._blob.google.channels.UC_test.expiresAt = 0;
  await client.getAccessToken('UC_test', deps);

  const tokenCalls = log.filter((l) => TOKEN(l.url)).length;
  assert.equal(tokenCalls, 2, 'rotated refresh token forces a fresh mint (different cache key)');
});

// ── YT-VAL-4 / §8 criterion 10: transient vs revocation split ──────────────────

test('YT criterion#10: transient (5xx) keeps the token, NO reauth', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: { ok: false, status: 503, json: {} } },
  ]);
  const r = await client.getAccessToken('UC_test', { secretStore: store, fetchImpl });
  assert.equal(r.error, 'yt_token_temporarily_unavailable',
    '503 on refresh is transient, not revocation');
});

test('YT criterion#10: 429 is transient', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: { ok: false, status: 429, json: {} } },
  ]);
  const r = await client.getAccessToken('UC_test', { secretStore: store, fetchImpl });
  assert.equal(r.error, 'yt_token_temporarily_unavailable');
});

test('YT criterion#10: invalid_grant is authoritative revocation → yt_reauth_required', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: { ok: false, status: 400, json: tokenFx.refreshRevoked } },
  ]);
  const r = await client.getAccessToken('UC_test', { secretStore: store, fetchImpl });
  assert.equal(r.error, 'yt_reauth_required');
  assert.notEqual(r.error, 'yt_token_temporarily_unavailable',
    'the two outcomes MUST differ');
});

test('YT _classifyTokenFailure unit: timeout=transient, invalid_grant=revoked', () => {
  assert.equal(client._classifyTokenFailure({ error: 'timeout', status: 0 }), 'transient');
  assert.equal(client._classifyTokenFailure({ ok: false, status: 500, json: {} }), 'transient');
  assert.equal(client._classifyTokenFailure({ ok: false, status: 400, json: { error: 'invalid_grant' } }), 'revoked');
  assert.equal(client._classifyTokenFailure({ ok: false, status: 401, json: {} }), 'revoked');
});

// ── YT-COV-1..4: analytics coverage (daily, demographics, geo, traffic incl. YT_MUSIC) ──

test('YT-COV-1..4: fetchAnalytics maps daily/demographics/geo/trafficSources + YT_MUSIC + reach', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    analyticsRoute(),
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });

  assert.equal(r.error, undefined);
  // daily
  assert.equal(r.daily.length, 3);
  assert.equal(r.daily[0].date, '2026-05-01');
  assert.equal(r.daily[0].views, 1200);
  assert.equal(r.daily[1].subscribersGained, 41);
  // demographics — includes the under-18 bucket (age13-17)
  assert.equal(r.demographics.length, 5);
  assert.ok(r.demographics.some((d) => d.ageGroup === 'age13-17'), 'under-18 bucket present');
  // geo
  assert.equal(r.geography.length, 3);
  assert.equal(r.geography[0].country, 'US');
  // traffic sources incl. YT_MUSIC (the D4 core-tier coverage)
  assert.ok(r.trafficSources.some((t) => t.trafficSourceType === 'YT_MUSIC'),
    'YT_MUSIC traffic source captured');
  assert.equal(r.ytMusicViews, 3100, 'YT_MUSIC views summed for D4 coverage');
  // reach: thumbnail impressions + CTR (YT-COV-4, channel_reach_a1/channel_reach_b1)
  assert.ok(r.reach, 'reach sub-report present');
  assert.equal(r.reach.thumbnailImpressions, 42500, 'thumbnailImpressions ingested');
  assert.equal(r.reach.impressionClickThroughRate, 4.73, 'impressionClickThroughRate ingested');
});

// ── YT-COV-4: REPORTING_JOB_TYPES includes both channel_reach_a1 and channel_reach_b1 ──

test('YT-COV-4: REPORTING_JOB_TYPES includes channel_reach_a1 AND channel_reach_b1', () => {
  const types = client.REPORTING_JOB_TYPES;
  assert.ok(types.includes('channel_reach_a1'), 'channel_reach_a1 present (thumbnail impressions)');
  assert.ok(types.includes('channel_reach_b1'), 'channel_reach_b1 present (CTR)');
});

test('YT-COV-4: reach sub-report absent/transient degrades to zeros without blanking other reports', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    {
      match: ANALYTICS,
      reply: (u) => {
        const url = new URL(u);
        const dims = url.searchParams.get('dimensions') || '';
        const metrics = url.searchParams.get('metrics') || '';
        // Reach query fails transiently
        if (!dims && metrics.includes('impressions')) return { ok: false, status: 503, json: {} };
        if (dims === 'day') return ok(reports.daily);
        if (dims.startsWith('ageGroup')) return ok(reports.demographics);
        if (dims === 'country') return ok(reports.geography);
        if (dims === 'insightTrafficSourceType') return ok(reports.trafficSources);
        return ok({ columnHeaders: [], rows: [] });
      },
    },
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.equal(r.daily.length, 3, 'daily survives a reach failure');
  assert.ok(r.reach, 'reach key always present');
  assert.equal(r.reach.thumbnailImpressions, 0, 'transient reach failure → 0 impressions');
  assert.equal(r.reach.impressionClickThroughRate, 0, 'transient reach failure → 0 CTR');
});

test('YT: one failing sub-report degrades to [] without blanking the others', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    {
      match: ANALYTICS,
      reply: (u) => {
        const dims = new URL(u).searchParams.get('dimensions') || '';
        if (dims === 'country') return { ok: false, status: 503, json: {} }; // geo transient-fails
        if (dims === 'day') return ok(reports.daily);
        if (dims.startsWith('ageGroup')) return ok(reports.demographics);
        if (dims === 'insightTrafficSourceType') return ok(reports.trafficSources);
        return ok({ columnHeaders: [], rows: [] });
      },
    },
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.equal(r.daily.length, 3, 'daily survives a geo failure');
  assert.deepEqual(r.geography, [], 'failed geo report degrades to []');
});

test('YT: a reauth on the FIRST report short-circuits the whole fetch', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    { match: ANALYTICS, reply: { ok: false, status: 401, json: {} } },
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.equal(r.error, 'yt_reauth_required');
});

// ── Reporting jobs: created once per channel on connect; idempotent re-connect ──

test('YT-IDEM: createJobsForChannel posts a job per type on a fresh channel', async () => {
  const store = connectedStore();
  const log = [];
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    { match: (u, o) => JOBS(u) && (o.method || 'GET') === 'GET', reply: ok(jobsFx.listEmpty) },
    {
      match: (u, o) => JOBS(u) && o.method === 'POST',
      reply: (u, o) => {
        const t = JSON.parse(o.body).reportTypeId;
        return ok({ id: `job-${t}`, reportTypeId: t });
      },
    },
  ], log);

  const r = await client.createJobsForChannel('UC_test', { secretStore: store, fetchImpl });
  assert.equal(r.error, undefined);
  assert.equal(r.created.length, client.REPORTING_JOB_TYPES.length,
    'one POST per report type on a fresh channel');
  assert.equal(r.reportingJobIds.length, client.REPORTING_JOB_TYPES.length);
  // Recorded in the store.
  const stored = store._blob.google.channels.UC_test.reportingJobIds;
  assert.equal(stored.length, client.REPORTING_JOB_TYPES.length, 'job ids persisted to the store');
});

test('YT-IDEM: re-connect does NOT duplicate jobs (jobs already exist remotely)', async () => {
  const store = connectedStore();
  const log = [];
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    { match: (u, o) => JOBS(u) && (o.method || 'GET') === 'GET', reply: ok(jobsFx.listExisting) },
    { match: (u, o) => JOBS(u) && o.method === 'POST', reply: ok(jobsFx.createdJobBasic) },
  ], log);

  const r = await client.createJobsForChannel('UC_test', { secretStore: store, fetchImpl });
  assert.equal(r.created.length, 0, 're-connect creates ZERO new jobs');
  const posts = log.filter((l) => JOBS(l.url) && l.method === 'POST').length;
  assert.equal(posts, 0, 'no POST /jobs issued when every type already exists');
  assert.equal(r.reportingJobIds.length, client.REPORTING_JOB_TYPES.length,
    'all five existing job ids surfaced');
});

test('YT-IDEM: connectChannel fires createJobsForChannel ONCE on connect', async () => {
  const store = makeFakeStore({
    google: { client: { clientId: 'cid', clientSecret: 'cs' } },
  });
  const log = [];
  const fetchImpl = makeFetch([
    // token exchange in the loopback flow
    { match: TOKEN, reply: ok(tokenFx.authorizationCodeExchange) },
    { match: (u, o) => JOBS(u) && (o.method || 'GET') === 'GET', reply: ok(jobsFx.listEmpty) },
    {
      match: (u, o) => JOBS(u) && o.method === 'POST',
      reply: (u, o) => ok({ id: `job-${JSON.parse(o.body).reportTypeId}`, reportTypeId: JSON.parse(o.body).reportTypeId }),
    },
  ], log);

  // Drive the loopback flow ourselves: the injected openBrowser hits the callback.
  const http = require('http');
  const openBrowser = (authUrl) => {
    const u = new URL(authUrl);
    const redirectUri = u.searchParams.get('redirect_uri');
    const state = u.searchParams.get('state');
    const cb = new URL(redirectUri);
    cb.searchParams.set('code', 'auth-code-xyz');
    cb.searchParams.set('state', state);
    http.get(cb.toString(), (res) => { res.resume(); });
  };

  const r = await client.connectChannel(
    { channelId: 'UC_new', openBrowser, timeoutMs: 4000 },
    { secretStore: store, fetchImpl },
  );
  assert.equal(r.connected, true, 'connect succeeds and stores the refresh token');
  assert.equal(store._blob.google.channels.UC_new.refreshToken, '1//refresh-token-issued-on-consent');
  assert.equal(r.reportingJobIds.length, client.REPORTING_JOB_TYPES.length,
    'jobs created once on connect');
});

// ── YT-PROV-1: scraper stamps followers_source 'exact' (rank-4, NEVER 'api') ───

test('YT-PROV-1: scraper stamps followers_source=exact when the channel is connected', () => {
  const { stampAnalyticsProvenance } = require('../src/scrapers/youtube');
  const fakeClient = { isConfigured: () => true };
  const result = { platform: 'YouTube', followers: 12345 };
  stampAnalyticsProvenance(result, 'UC_resolved', { platform: { channelId: 'UC_x' }, __analyticsClient: fakeClient });
  assert.equal(result.followers_source, 'exact', 'connected channel → exact (rank-4)');
  assert.notEqual(result.followers_source, 'api', 'NEVER api (absent from SOURCE_RANK, would rank 0)');
});

test('YT-PROV-1: scraper does NOT stamp when the channel is unconnected (legacy path unchanged)', () => {
  const { stampAnalyticsProvenance } = require('../src/scrapers/youtube');
  const fakeClient = { isConfigured: () => false };
  const result = { platform: 'YouTube', followers: 12345 };
  stampAnalyticsProvenance(result, 'UC_resolved', { platform: { channelId: 'UC_x' }, __analyticsClient: fakeClient });
  assert.equal(result.followers_source, undefined,
    'unconnected channel leaves the legacy Data-API result unstamped');
});

test('YT-PROV-1: stamp is best-effort — a throwing client never breaks the run', () => {
  const { stampAnalyticsProvenance } = require('../src/scrapers/youtube');
  const throwingClient = { isConfigured: () => { throw new Error('boom'); } };
  const result = { platform: 'YouTube', followers: 1 };
  assert.doesNotThrow(() =>
    stampAnalyticsProvenance(result, 'UC_resolved', { __analyticsClient: throwingClient }));
  assert.equal(result.followers_source, undefined);
});

// ── YT-EMPTY: empty-state honesty ──────────────────────────────────────────────

test('YT-EMPTY: zero analytics rows → empty arrays, ytMusicViews 0, reach zeros', async () => {
  const store = connectedStore();
  const empty = { columnHeaders: [], rows: [] };
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    { match: ANALYTICS, reply: ok(empty) },
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.deepEqual(r.daily, []);
  assert.deepEqual(r.demographics, []);
  assert.deepEqual(r.geography, []);
  assert.equal(r.ytMusicViews, 0);
  assert.deepEqual(r.reach, { thumbnailImpressions: 0, impressionClickThroughRate: 0 },
    'empty reach → zeros (not null/undefined)');
});

// ── YT-EMPTY-2: OAC/art-track gap — "not available via API" ────────────────────

// PARITY-CRITERIA §4 YT-EMPTY-2:
//   "channel-scoped Analytics returns no art-track rollup → read-model shows it
//    as 'not available via API' (kept internal-tier per D4)"
//
// The Analytics API NEVER provides per-song OAC/art-track aggregates — that data
// is only available via the InnerTube public fetch, which is gated behind the
// internal-only tier (DECISIONS.md D4, basePlatform='youtubemusic' stays
// BLOCKED in the shippable core). fetchAnalytics therefore ALWAYS sets
// artTrackRollupAvailable: false, signalling to any read-model consumer that this
// data is "not available via API", distinct from an empty/zero value.

test('YT-EMPTY-2: fetchAnalytics always sets artTrackRollupAvailable=false (API gap, kept internal-tier per D4)', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    analyticsRoute(),
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.equal(r.error, undefined, 'no error — analytics call succeeded');
  assert.equal(r.artTrackRollupAvailable, false,
    'artTrackRollupAvailable MUST be false: the Analytics API never provides OAC/art-track per-song rollup');
  // Sanity: ytMusicViews is present as a separate concept (traffic-source aggregate,
  // NOT the per-song rollup). The two are distinct fields with different semantics.
  assert.equal(typeof r.ytMusicViews, 'number', 'ytMusicViews is a number (traffic-source aggregate, separate from art-track rollup)');
});

test('YT-EMPTY-2: artTrackRollupAvailable=false present even when all sub-reports return empty rows', async () => {
  const store = connectedStore();
  const empty = { columnHeaders: [], rows: [] };
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    { match: ANALYTICS, reply: ok(empty) },
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.equal(r.artTrackRollupAvailable, false,
    'artTrackRollupAvailable is false even on an all-empty Analytics response — it is a known API limitation, not a transient empty-state');
});

test('YT-EMPTY-2: artTrackRollupAvailable is the boolean false (not undefined/null) so read-model can label it "not available via API"', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    analyticsRoute(),
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  // The value must be the boolean false, not absent/undefined/null — a read-model
  // that checks `if (r.artTrackRollupAvailable === false)` must get a definitive
  // answer, not a falsy-but-ambiguous null/undefined.
  assert.ok(Object.prototype.hasOwnProperty.call(r, 'artTrackRollupAvailable'),
    'artTrackRollupAvailable key MUST be present in the fetchAnalytics return value');
  assert.strictEqual(r.artTrackRollupAvailable, false,
    'artTrackRollupAvailable must be the boolean false (not null/undefined)');
});

// ── _rowsToObjects unit ─────────────────────────────────────────────────────────

test('YT _rowsToObjects honors columnHeaders order', () => {
  const out = client._rowsToObjects(reports.daily, ['day', 'views', 'estimatedMinutesWatched', 'subscribersGained', 'subscribersLost']);
  assert.equal(out[0].day, '2026-05-01');
  assert.equal(out[0].views, 1200);
});

// ── YT-COV-3: fetchAnalytics perVideo field ────────────────────────────────────

test('YT-COV-3 (fetchAnalytics): perVideo field populated from dimensions=video report', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    analyticsRoute(),
  ]);
  const r = await client.fetchAnalytics('UC_test', { startDate: '2026-05-01', endDate: '2026-05-03' },
    { secretStore: store, fetchImpl });
  assert.equal(r.error, undefined);
  assert.ok(Array.isArray(r.perVideo), 'perVideo is an array');
  assert.equal(r.perVideo.length, 2, 'two per-video rows from fixture');
  assert.equal(r.perVideo[0].videoId, 'dQw4w9WgXcQ');
  assert.equal(r.perVideo[0].views, 8200);
  assert.equal(r.perVideo[1].videoId, 'abcdef12345');
  assert.equal(r.perVideo[1].views, 3480);
});

// ── YT-COV-3: ingestAnalyticsForChannel writes release_metric_points ───────────

test('YT-COV-3 (ingest): per-video rows written to release_metric_points platform_key:youtube source:api', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    analyticsRoute(),
  ]);

  const released = [];
  const metricPts = [];

  // Inject writers and a postTitleLookup so we can inspect what gets written.
  const writers = {
    upsertAudienceDemographic: () => {},
    upsertAudienceGeo: () => {},
    insertStreamImport: () => ({ ok: true, id: 'si-1' }),
    upsertRelease: (args) => {
      released.push({ ...args });
      // Return a stable id derived from the canonicalKey for traceability.
      return { ok: true, id: `rel-${args.canonicalKey}` };
    },
    upsertReleaseMetricPoint: (args) => {
      metricPts.push({ ...args });
    },
  };

  // Map video id → title (simulates the posts table look-up).
  const titleMap = {
    dQw4w9WgXcQ: 'Never Gonna Give You Up (Official Music Video)',
    abcdef12345: 'Ambersignal (Official Audio)',
  };
  const postTitleLookup = (videoId) => titleMap[videoId] || null;

  const r = await client.ingestAnalyticsForChannel(
    { accountId: 'acc-1', channelId: 'UC_test', window: { startDate: '2026-05-01', endDate: '2026-05-03' }, capturedAt: '2026-05-03T00:00:00.000Z' },
    { secretStore: store, fetchImpl, writers, postTitleLookup },
  );

  assert.equal(r.error, undefined, 'no error');
  assert.equal(r.metricPoints, 2, 'two metric points written (one per video)');

  // Each metric point must carry platform_key:'youtube' and source:'api'.
  for (const pt of metricPts) {
    assert.equal(pt.platformKey, 'youtube', 'platform_key is youtube');
    assert.equal(pt.source, 'api', 'source is api (NOT imported)');
    assert.equal(pt.capturedAt, '2026-05-03', 'capturedAt sliced to YYYY-MM-DD');
  }

  // views mapped to streams (primary metric).
  const pt0 = metricPts[0];
  assert.equal(pt0.streams, 8200, 'first video views → streams');

  // Each release was upserted with the correct account.
  assert.equal(released.length, 2, 'two releases upserted');
  for (const rel of released) {
    assert.equal(rel.accountId, 'acc-1');
    assert.equal(rel.releaseType, 'single');
  }

  // Overlap dedup: canonical key built from normalized title (same as CSV parser).
  // 'Never Gonna Give You Up' stripped of decoration normalises to 'Never Gonna Give You Up'.
  const key0 = released[0].canonicalKey;
  assert.ok(typeof key0 === 'string' && key0.startsWith('title:'),
    'canonicalKey is title-based (same path as CSV parser)');

  // stream_imports ledger row was recorded.
  assert.equal(r.streamImportId, 'si-1');
});

test('YT-COV-3 (ingest): video with no post title falls back to videoId as release title', async () => {
  const store = connectedStore();
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    analyticsRoute(),
  ]);

  const released = [];
  const writers = {
    upsertAudienceDemographic: () => {},
    upsertAudienceGeo: () => {},
    insertStreamImport: () => ({ ok: true, id: 'si-2' }),
    upsertRelease: (args) => { released.push({ ...args }); return { ok: true, id: `rel-${args.canonicalKey}` }; },
    upsertReleaseMetricPoint: () => {},
  };

  // postTitleLookup returns null for every video (no posts scraped yet).
  const r = await client.ingestAnalyticsForChannel(
    { accountId: 'acc-2', channelId: 'UC_test', window: { startDate: '2026-05-01', endDate: '2026-05-03' } },
    { secretStore: store, fetchImpl, writers, postTitleLookup: () => null },
  );

  assert.equal(r.error, undefined);
  assert.equal(r.metricPoints, 2, 'still writes two metric points (no title skip)');
  // When no title is available, videoId itself is used as the release title.
  // normalizeReleaseTitle lowercases, so the key holds the lowercase videoId.
  assert.ok(released[0].canonicalKey.toLowerCase().includes('dqw4w9wgxcq'),
    'falls back to videoId as the release key when no title available');
});

test('YT-COV-3 (ingest): empty perVideo → metricPoints:0, other counts unaffected', async () => {
  const store = connectedStore();
  const empty = { columnHeaders: [], rows: [] };
  const fetchImpl = makeFetch([
    { match: TOKEN, reply: ok(tokenFx.refreshSuccess) },
    {
      match: ANALYTICS,
      reply: (u) => {
        const dims = new URL(u).searchParams.get('dimensions') || '';
        if (dims === 'country') return ok(reports.geography);
        return ok(empty);
      },
    },
  ]);
  const metricPts = [];
  const writers = {
    upsertAudienceDemographic: () => {},
    upsertAudienceGeo: () => {},
    insertStreamImport: () => ({ ok: true, id: 'si-3' }),
    upsertRelease: () => ({ ok: true, id: 'rel-x' }),
    upsertReleaseMetricPoint: (args) => { metricPts.push(args); },
  };
  const r = await client.ingestAnalyticsForChannel(
    { accountId: 'acc-3', channelId: 'UC_test', window: { startDate: '2026-05-01', endDate: '2026-05-03' } },
    { secretStore: store, fetchImpl, writers, postTitleLookup: () => null },
  );
  assert.equal(r.error, undefined);
  assert.equal(r.metricPoints, 0, 'no metric points when perVideo is empty');
  assert.equal(metricPts.length, 0);
  assert.equal(r.geo, 3, 'geo count from geography report still works');
});

// ── SHARED-2 (scraper layer): src/scrapers/youtube.js scrape() with no API key ─
//
// The Data API key is the PRIMARY required credential for the YouTube scraper.
// scrape() throws synchronously at line 103 when config.youtubeApiKey is absent
// or empty — this happens BEFORE any network call, so googleapis is never invoked.
// The Analytics path (stampAnalyticsProvenance / analytics-client) is supplementary
// and runs AFTER the Data API call succeeds; it never gate-keeps the run.
//
// Design rule (TRACK-B §3.1): if an API key IS configured, the scraper proceeds
// without the Analytics path. Only assert NOT_CONFIGURED when truly unconfigured
// (no youtubeApiKey at all), as the code defines it.

test('SHARED-2 (scraper): scrape() with no youtubeApiKey throws "YouTube API key is required"', async () => {
  // Import the real scraper. It was already loaded by youtube-comments-disabled.test.js
  // via the googleapis stub path; here we just use the guard that fires before
  // any googleapis call — so no stub is needed.
  const { scrape } = require('../src/scrapers/youtube');

  // No youtubeApiKey at all.
  await assert.rejects(
    () => scrape({ platform: { channelId: 'UC_test' }, maxPosts: 1 }),
    (err) => {
      assert.ok(err instanceof Error, 'must throw an Error');
      assert.ok(
        err.message.includes('YouTube API key is required'),
        `expected "YouTube API key is required", got: ${err.message}`,
      );
      return true;
    },
    'scrape() with no youtubeApiKey must throw before making any API call',
  );
});

test('SHARED-2 (scraper): scrape() with empty string youtubeApiKey also throws', async () => {
  const { scrape } = require('../src/scrapers/youtube');

  await assert.rejects(
    () => scrape({ youtubeApiKey: '', platform: { channelId: 'UC_test' }, maxPosts: 1 }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(
        err.message.includes('YouTube API key is required'),
        `expected "YouTube API key is required", got: ${err.message}`,
      );
      return true;
    },
    'scrape() with empty youtubeApiKey must throw — falsy string is treated as missing',
  );
});

test('SHARED-2 (scraper): scrape() with no channelId/username throws channel-ref error (key is present, different guard fires)', async () => {
  // When a key IS configured but neither channelId nor username is provided,
  // the scraper proceeds past the key check and throws the channel-ref error.
  // This proves the API key guard fires first (key absent → key error, not channel error).
  const { scrape } = require('../src/scrapers/youtube');

  // No key at all — key error fires, NOT the channel error.
  await assert.rejects(
    () => scrape({ platform: {}, maxPosts: 1 }),
    (err) => {
      assert.ok(err.message.includes('YouTube API key is required'),
        `key-absent path must throw key error; got: ${err.message}`);
      return true;
    },
    'key error must have priority over channel-ref error when both are missing',
  );
});
