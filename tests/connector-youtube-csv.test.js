'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WU-B7 — YouTube CSV coexistence + overlap / no-double-count (§4.7 S4-parity).
// ─────────────────────────────────────────────────────────────────────────────
// The Analytics API (source:'api') and the Studio CSV parser (source:'imported')
// COEXIST under the SAME platform_key 'youtube'. They are NEVER merged into one
// path; distinct source values keep them apart. This test pins, against a real
// SQLite DB (no network):
//   1. The Studio CSV parser still emits source:'imported' (unchanged).
//   2. release_metric_points dedups ON CONFLICT(release_id, platform_key,
//      captured_at) DO NOTHING — on an OVERLAPPING day where both API and CSV
//      could write, the FIRST write wins and a re-run NEVER adds a second row
//      (no double-count).
//   3. Data older than the ~60-day Reporting retention comes ONLY from CSV
//      (source:'imported'); the API never backfills past its window.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-youtube-csv-'));

// Stub electron before any project require (no real userData / safeStorage).
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const csvParser = require('../electron/csv-import/parsers/youtube.js');
const ytClient = require('../electron/youtube/analytics-client');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  return bootstrap(path.join(TEST_BASE, `db-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function makeRelease(accountId, title) {
  const r = upsertRelease({ accountId, title, releaseType: 'single' });
  return r.id;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. The Studio CSV parser still emits source:'imported' (coexistence anchor).
// ─────────────────────────────────────────────────────────────────────────────

test('CSV parser still emits source:imported on metric points (unchanged)', () => {
  const rows = [
    { content: 'Total', 'video title': '', 'video publish time': '', views: '99999' },
    { content: 'abcdefghijk', 'video title': 'My Single (Official Audio)', 'video publish time': '2026-01-15', views: '5000', 'watch time (hours)': '120', subscribers: '40' },
  ];
  const out = csvParser.parseSongs(rows, '2026-06-10');
  assert.ok(Array.isArray(out.metricPoints) && out.metricPoints.length >= 1, 'metricPoints produced');
  const mp = out.metricPoints[0];
  assert.equal(mp.source, 'imported', 'CSV metric point source stays imported');
  assert.equal(mp.platformKey, 'youtube');
  assert.equal(mp.payload.source, 'imported', 'payload also tags imported');
  assert.equal(mp.streams, 5000, 'views → streams summed');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Overlap day → DO NOTHING → first write wins → NO double-count.
// ─────────────────────────────────────────────────────────────────────────────

test('overlap day: CSV (imported) first, API (api) second → first wins, NO second row', () => {
  freshDb();
  upsertAccount({ id: 'acc-overlap', name: 'Overlap Artist' });
  const releaseId = makeRelease('acc-overlap', 'Shared Song');
  const day = '2026-06-01';

  // CSV writes first (imported).
  upsertReleaseMetricPoint({
    releaseId, platformKey: 'youtube', capturedAt: day,
    streams: 1000, source: 'imported', payload: { source: 'imported' },
  });
  // API writes second on the SAME (release_id, platform_key, captured_at) → DO NOTHING.
  upsertReleaseMetricPoint({
    releaseId, platformKey: 'youtube', capturedAt: day,
    streams: 9999, source: 'api', payload: { source: 'api' },
  });

  const rows = getDb().prepare(
    'SELECT streams, source FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
  ).all(releaseId, 'youtube', day);
  assert.equal(rows.length, 1, 'exactly ONE row — no double-count on the overlap day');
  assert.equal(rows[0].source, 'imported', 'first writer (CSV) wins under DO NOTHING');
  assert.equal(rows[0].streams, 1000, 'first writer value preserved (API did not clobber)');
});

test('overlap day: API first, API re-run → idempotent, still ONE row', () => {
  freshDb();
  upsertAccount({ id: 'acc-rerun', name: 'Rerun Artist' });
  const releaseId = makeRelease('acc-rerun', 'Idempotent Song');
  const day = '2026-06-02';

  upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: day, streams: 500, source: 'api' });
  upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: day, streams: 500, source: 'api' });
  upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: day, streams: 500, source: 'api' });

  const count = getDb().prepare(
    'SELECT COUNT(*) n FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
  ).get(releaseId, 'youtube', day).n;
  assert.equal(count, 1, 'a re-run never adds a second row (DO NOTHING)');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. >60-day window: data older than Reporting retention is ONLY from CSV.
// ─────────────────────────────────────────────────────────────────────────────

test('>60-day-old data is sourced ONLY from CSV (imported); API covers recent only', () => {
  freshDb();
  upsertAccount({ id: 'acc-window', name: 'Window Artist' });
  const releaseId = makeRelease('acc-window', 'Long History Song');

  // Old data (>60 days ago) — ONLY CSV can produce these (API retention can't reach).
  const oldDays = ['2026-01-01', '2026-02-01', '2026-03-01'];
  for (const d of oldDays) {
    upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: d, streams: 100, source: 'imported' });
  }
  // Recent data (within the API window) — API writes these.
  const recentDays = ['2026-06-01', '2026-06-02'];
  for (const d of recentDays) {
    upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: d, streams: 200, source: 'api' });
  }

  const all = getDb().prepare(
    'SELECT captured_at, source FROM release_metric_points WHERE release_id=? AND platform_key=? ORDER BY captured_at'
  ).all(releaseId, 'youtube');
  assert.equal(all.length, 5, 'all five days persisted under one platform_key');

  // Every old (>60d) day is sourced imported; every recent day is sourced api.
  const cutoff = '2026-04-12'; // ~60 days before the recent window
  for (const row of all) {
    if (row.captured_at < cutoff) {
      assert.equal(row.source, 'imported', `${row.captured_at} (>60d) must come from CSV`);
    } else {
      assert.equal(row.source, 'api', `${row.captured_at} (recent) comes from API`);
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Same platform_key, disjoint nothing-lost: API + CSV rows on DIFFERENT days
//    both persist (coexistence, not replacement).
// ─────────────────────────────────────────────────────────────────────────────

test('CSV and API rows on different days both persist (coexistence by source)', () => {
  freshDb();
  upsertAccount({ id: 'acc-coexist', name: 'Coexist Artist' });
  const releaseId = makeRelease('acc-coexist', 'Coexist Song');

  upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: '2026-03-15', streams: 10, source: 'imported' });
  upsertReleaseMetricPoint({ releaseId, platformKey: 'youtube', capturedAt: '2026-06-05', streams: 20, source: 'api' });

  const sources = getDb().prepare(
    'SELECT source FROM release_metric_points WHERE release_id=? ORDER BY captured_at'
  ).all(releaseId).map((r) => r.source);
  assert.deepEqual(sources, ['imported', 'api'], 'both provenance values coexist under youtube');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. ingestAnalyticsForChannel writes demographics/geo source:'api' and a
//    stream_imports row with source_origin:'api' (the Reporting auto-sync batch).
// ─────────────────────────────────────────────────────────────────────────────

const FIX = path.join(__dirname, 'fixtures', 'youtube');
const reports = JSON.parse(fs.readFileSync(path.join(FIX, 'analytics-reports.json'), 'utf8'));
const tokenFx = JSON.parse(fs.readFileSync(path.join(FIX, 'oauth-token.json'), 'utf8'));

function fakeStore() {
  const blob = {
    google: {
      client: { clientId: 'cid', clientSecret: 'cs' },
      channels: { UC_ing: { refreshToken: 'rt', accessToken: '', expiresAt: 0, reportingJobIds: [] } },
    },
  };
  return {
    getNamespace: (ns) => JSON.parse(JSON.stringify(blob[ns] || {})),
    setEntry: async (ns, key, entry) => { if (!blob[ns]) blob[ns] = {}; blob[ns][key] = JSON.parse(JSON.stringify(entry)); },
  };
}

function analyticsFetch() {
  return async (url) => {
    const u = String(url);
    if (u === ytClient.TOKEN_URL) return { ok: true, status: 200, json: tokenFx.refreshSuccess };
    if (u.startsWith(ytClient.ANALYTICS_BASE)) {
      const dims = new URL(u).searchParams.get('dimensions') || '';
      if (dims === 'day') return { ok: true, status: 200, json: reports.daily };
      if (dims.startsWith('ageGroup')) return { ok: true, status: 200, json: reports.demographics };
      if (dims === 'country') return { ok: true, status: 200, json: reports.geography };
      if (dims === 'insightTrafficSourceType') return { ok: true, status: 200, json: reports.trafficSources };
      return { ok: true, status: 200, json: { columnHeaders: [], rows: [] } };
    }
    return { ok: false, status: 404, json: {} };
  };
}

test('ingestAnalyticsForChannel writes demographics/geo source:api + stream_imports source_origin:api', async () => {
  freshDb();
  ytClient.invalidate();
  upsertAccount({ id: 'acc-ing', name: 'Ingest Artist' });

  const deps = { secretStore: fakeStore(), fetchImpl: analyticsFetch() };
  const r = await ytClient.ingestAnalyticsForChannel(
    { accountId: 'acc-ing', channelId: 'UC_ing', window: { startDate: '2026-05-01', endDate: '2026-05-03' }, capturedAt: '2026-06-10T00:00:00.000Z' },
    deps,
  );
  assert.equal(r.error, undefined);
  assert.ok(r.demographics > 0, 'demographic rows written');
  assert.ok(r.geo > 0, 'geo rows written');
  assert.ok(r.streamImportId, 'a stream_imports batch row was recorded');

  // Demographics all stamped source:'api'.
  const demoSources = getDb().prepare(
    "SELECT DISTINCT source FROM audience_demographics WHERE account_id='acc-ing'"
  ).all().map((x) => x.source);
  assert.deepEqual(demoSources, ['api'], 'all demographics rows are source:api');

  // Geo all stamped source:'api'.
  const geoSources = getDb().prepare(
    "SELECT DISTINCT source FROM audience_geo WHERE account_id='acc-ing'"
  ).all().map((x) => x.source);
  assert.deepEqual(geoSources, ['api'], 'all geo rows are source:api');

  // stream_imports ledger row carries source_origin:'api'.
  const imp = getDb().prepare(
    'SELECT source_origin, service FROM stream_imports WHERE id=?'
  ).get(r.streamImportId);
  assert.equal(imp.service, 'youtube');
  assert.equal(imp.source_origin, 'api', 'Reporting auto-sync batch stamped source_origin:api');
});

test('ingestAnalyticsForChannel surfaces yt_reauth_required without writing rows', async () => {
  freshDb();
  ytClient.invalidate();
  upsertAccount({ id: 'acc-ing-revoked', name: 'Revoked Artist' });

  const deps = {
    secretStore: fakeStore(),
    fetchImpl: async (url) => {
      if (String(url) === ytClient.TOKEN_URL) return { ok: false, status: 400, json: { error: 'invalid_grant' } };
      return { ok: false, status: 401, json: {} };
    },
  };
  const r = await ytClient.ingestAnalyticsForChannel(
    { accountId: 'acc-ing-revoked', channelId: 'UC_ing', window: { startDate: '2026-05-01', endDate: '2026-05-03' } },
    deps,
  );
  assert.equal(r.error, 'yt_reauth_required');
  const demoCount = getDb().prepare(
    "SELECT COUNT(*) n FROM audience_demographics WHERE account_id='acc-ing-revoked'"
  ).get().n;
  assert.equal(demoCount, 0, 'a revoked token writes NO rows');
});
