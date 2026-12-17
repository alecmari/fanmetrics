'use strict';

// S4A-VAL-4 — Spotify catalog-view numStreams → allTimeStreams DB assertion
//
// PARITY-CRITERIA.md §S4A-VAL-4:
//   "releases[].allTimeStreams = catalog-view numStreams (28-day, stored as allTimeStreams)"
//   fixture: catalog-view fixture
//   test file: tests/internal-tier/shaper-spotify.test.js
//   (NOTE: that path is invalid for the npm test glob; this file IS the test.)
//
// The Spotify extension collector parses the catalog-view/v1 API shape:
//   { songs: [{ trackName, numStreams: string, numListeners: string, numSavers: string }] }
//   (See extension/collectors/spotify.js _parseReleasesJson, line 1140–1155)
//
// It stores numStreams (28-day windowed) as allTimeStreams for compatibility with the
// existing release_metric_points.streams column. The NOTE in the collector source reads:
//   "numStreams is windowed (28-day) — store as allTimeStreams for compatibility;
//    it represents the period window streams, not truly all-time"
//
// This test asserts end-to-end at the DB layer:
//   1. A catalog-view fixture payload (allTimeStreams = catalog numStreams)
//      is committed via buildSyncPreview + commitSyncImport.
//   2. release_metric_points.streams === the numStreams value from the catalog-view API.
//   3. DB-level idempotency: writing TWICE with the same (release_id, platform_key,
//      captured_at) produces exactly 1 row (ON CONFLICT DO NOTHING for sync-import
//      with mode='replace' the second call hits the ledger hash guard instead).
//
// ALL tests are OFFLINE — synthetic data only; NO live network/platform calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB before any v2 module is loaded.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-catalog-view-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `sp-cv-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixture: Spotify streaming payload produced by the collector after parsing
// catalog-view/v1/artist/<id>/songs response.
//
// The real catalog-view API shape (extension/collectors/spotify.js lines 1122–1126):
//   { songs: [{ id, trackName, trackUri, releaseDate, imageUrl,
//               numStreams: string, numListeners: string, numSavers: string, ... }] }
//
// After _parseReleasesJson transforms the catalog-view songs array:
//   allTimeStreams = _parseShortNum(song.numStreams)   ← the 28-day windowed count
//
// This fixture mimics the POST-transform payload shape (what the collector returns
// as payload.releases[]) after the catalog-view JSON has been parsed.
// Numbers below are plain integers — _parseShortNum("1234567") returns 1234567.
// ─────────────────────────────────────────────────────────────────────────────
function makeCatalogViewPayload(capturedAt, options) {
  const { numStreams = 1_234_567, title = 'Shimmer', isrc = null } = options || {};
  return {
    kind: 'streaming',
    platform: 'spotify',
    capturedAt,
    period: { label: 'last_28_days' },
    // releases[] is what _parseReleasesJson produces from catalog-view songs:
    //   allTimeStreams = numStreams (28-day windowed, stored as allTimeStreams)
    //   last7dStreams  = null (not available in catalog-view endpoint)
    //   signals        = { listeners28d, saves28d }
    releases: [
      {
        title,
        isrc,
        allTimeStreams: numStreams,  // catalog-view numStreams mapped here
        last7dStreams:  null,
        signals: {
          listeners28d: 45_000,
          saves28d:     3_200,
        },
      },
    ],
    geo: {
      countries: [],
      cities: [],
    },
    sources: { playlists: [], streamSources: [] },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-4 (core): catalog-view numStreams → allTimeStreams → DB streams
//
// Assert that a release with allTimeStreams=1_234_567 (from catalog-view
// numStreams, 28-day window) lands in release_metric_points.streams=1_234_567.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-4: catalog-view numStreams → allTimeStreams → release_metric_points.streams (value correct)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-cv-1', name: 'Catalog View Test Artist' });

  const NUM_STREAMS = 1_234_567;   // value that catalog-view numStreams was parsed to
  const CAPTURED_AT = '2026-06-11T12:00:00.000Z';
  const payload = makeCatalogViewPayload(CAPTURED_AT, { numStreams: NUM_STREAMS, title: 'Shimmer' });

  const prev = buildSyncPreview('acc-sp-cv-1', payload);
  assert.ok(prev.ok, `buildSyncPreview must succeed: ${prev.error}`);
  assert.ok(prev.token, 'token must be issued for a non-empty payload');

  const res = commitSyncImport('acc-sp-cv-1', prev.token);
  assert.ok(res.ok, `commitSyncImport must succeed: ${JSON.stringify(res.errors)}`);

  // Assert the DB value equals the catalog-view numStreams (stored as allTimeStreams).
  const db = getDb();
  const rows = db.prepare(`
    SELECT rmp.streams, rmp.captured_at, r.title
    FROM release_metric_points rmp
    JOIN releases r ON r.id = rmp.release_id
    WHERE rmp.platform_key = 'spotify' AND r.account_id = 'acc-sp-cv-1'
  `).all();

  assert.equal(rows.length, 1,
    `expected exactly 1 release_metric_point row; got ${rows.length}`);

  assert.strictEqual(rows[0].streams, NUM_STREAMS,
    `S4A-VAL-4: release_metric_points.streams must equal the catalog-view numStreams ` +
    `(28-day windowed, stored as allTimeStreams). ` +
    `Expected ${NUM_STREAMS}, got ${rows[0].streams}. ` +
    `(extension/collectors/spotify.js _parseReleasesJson maps song.numStreams → allTimeStreams; ` +
    `sync-import maps allTimeStreams → release_metric_points.streams)`);

  assert.strictEqual(rows[0].title, 'Shimmer',
    `release title must round-trip; expected "Shimmer", got "${rows[0].title}"`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-4 (short-form): catalog-view numStreams with suffix notation
//
// The catalog-view API returns numStreams as a string that may include suffix
// notation (e.g. "1.2M" → 1_200_000). _parseShortNum handles this.
// This test verifies the suffix form is stored correctly too.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-4: catalog-view numStreams suffix "1.2M" → allTimeStreams=1200000 → DB streams=1200000', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-cv-2', name: 'Suffix Form Test Artist' });

  // Simulate _parseShortNum("1.2M") = 1_200_000 having already been called by
  // the collector's _parseReleasesJson before building allTimeStreams.
  const NUM_STREAMS = 1_200_000;  // result of _parseShortNum("1.2M")
  const CAPTURED_AT = '2026-06-11T13:00:00.000Z';
  const payload = makeCatalogViewPayload(CAPTURED_AT, { numStreams: NUM_STREAMS, title: 'Resonance' });

  const prev = buildSyncPreview('acc-sp-cv-2', payload);
  assert.ok(prev.ok, `buildSyncPreview must succeed: ${prev.error}`);
  assert.ok(prev.token, 'token must be issued');

  const res = commitSyncImport('acc-sp-cv-2', prev.token);
  assert.ok(res.ok, `commitSyncImport must succeed: ${JSON.stringify(res.errors)}`);

  const db = getDb();
  const row = db.prepare(`
    SELECT rmp.streams
    FROM release_metric_points rmp
    JOIN releases r ON r.id = rmp.release_id
    WHERE rmp.platform_key = 'spotify' AND r.account_id = 'acc-sp-cv-2'
  `).get();

  assert.ok(row, 'release_metric_points row must exist');
  assert.strictEqual(row.streams, NUM_STREAMS,
    `S4A-VAL-4: suffix-parsed numStreams must persist as-is; expected ${NUM_STREAMS}, got ${row.streams}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-4 (null guard): catalog-view numStreams absent → allTimeStreams=null
//   → release_metric_points.streams IS NULL (not coerced to 0)
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-4: catalog-view numStreams absent → allTimeStreams=null → DB streams IS NULL (no zero coercion)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-cv-3', name: 'Null Streams Test Artist' });

  const CAPTURED_AT = '2026-06-11T14:00:00.000Z';
  const payload = makeCatalogViewPayload(CAPTURED_AT, { numStreams: null, title: 'Phantom' });

  const prev = buildSyncPreview('acc-sp-cv-3', payload);
  assert.ok(prev.ok, `buildSyncPreview must succeed: ${prev.error}`);
  assert.ok(prev.token, 'token must be issued (geo is empty but releases exist)');

  const res = commitSyncImport('acc-sp-cv-3', prev.token);
  assert.ok(res.ok, `commitSyncImport must succeed: ${JSON.stringify(res.errors)}`);

  const db = getDb();
  const row = db.prepare(`
    SELECT rmp.streams
    FROM release_metric_points rmp
    JOIN releases r ON r.id = rmp.release_id
    WHERE rmp.platform_key = 'spotify' AND r.account_id = 'acc-sp-cv-3'
  `).get();

  assert.ok(row, 'release_metric_points row must exist even when streams is null');
  assert.strictEqual(row.streams, null,
    `S4A-VAL-4 (null guard): absent catalog-view numStreams must produce NULL streams; ` +
    `must NOT be coerced to 0; got ${row.streams}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-4 (DB idempotency): write twice with SAME capturedAt
//   → exactly 1 release_metric_points row (ON CONFLICT / ledger hash guard)
//
// PARITY-CRITERIA.md instructs: "DB-level idempotency means actually writing
// twice to SQLite and counting rows."  This is that assertion.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-4 (DB idem): same catalog-view capturedAt written twice → exactly 1 release_metric_points row', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-cv-4', name: 'Idem Test Artist' });

  const NUM_STREAMS = 987_654;
  const CAPTURED_AT = '2026-06-11T15:00:00.000Z';
  const payload = makeCatalogViewPayload(CAPTURED_AT, { numStreams: NUM_STREAMS, title: 'Echo' });

  // First write.
  const prev1 = buildSyncPreview('acc-sp-cv-4', payload);
  assert.ok(prev1.ok && prev1.token, `first preview must succeed with token: ${prev1.error}`);
  const res1 = commitSyncImport('acc-sp-cv-4', prev1.token);
  assert.ok(res1.ok, `first commit must succeed: ${JSON.stringify(res1.errors)}`);

  const db = getDb();
  const afterFirst = db.prepare(`
    SELECT COUNT(*) AS n, streams
    FROM release_metric_points rmp
    JOIN releases r ON r.id = rmp.release_id
    WHERE rmp.platform_key = 'spotify' AND r.account_id = 'acc-sp-cv-4'
  `).get();
  assert.strictEqual(afterFirst.n, 1,
    `after first import: expected 1 release_metric_points row; got ${afterFirst.n}`);
  assert.strictEqual(afterFirst.streams, NUM_STREAMS,
    `after first import: streams must equal numStreams=${NUM_STREAMS}; got ${afterFirst.streams}`);

  // Second write — IDENTICAL payload (same content hash).
  // buildSyncPreview hits the ledger hash guard → token:null → commitSyncImport is a no-op.
  const prev2 = buildSyncPreview('acc-sp-cv-4', payload);
  assert.ok(prev2.ok, `second preview must succeed (hash hit): ${prev2.error}`);
  // Either path:
  //   (a) ledger hash hit → token:null → no DB writes
  //   (b) token issued → release_metric_points ON CONFLICT DO NOTHING → no duplicate
  if (prev2.token) {
    const res2 = commitSyncImport('acc-sp-cv-4', prev2.token);
    assert.ok(res2.ok, `second commit must succeed: ${JSON.stringify(res2.errors)}`);
  }

  const afterSecond = db.prepare(`
    SELECT COUNT(*) AS n, streams
    FROM release_metric_points rmp
    JOIN releases r ON r.id = rmp.release_id
    WHERE rmp.platform_key = 'spotify' AND r.account_id = 'acc-sp-cv-4'
  `).get();

  assert.strictEqual(afterSecond.n, 1,
    `S4A-VAL-4 (DB idem): writing same catalog-view payload twice must yield ` +
    `exactly 1 release_metric_points row; got ${afterSecond.n}. ` +
    `(UNIQUE(release_id, platform_key, captured_at) ON CONFLICT DO NOTHING / ` +
    `stream_imports ledger hash guard must prevent duplicate rows.)`);
  assert.strictEqual(afterSecond.streams, NUM_STREAMS,
    `S4A-VAL-4 (DB idem): streams value must survive idempotent re-import; ` +
    `expected ${NUM_STREAMS}, got ${afterSecond.streams}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-4 (multi-track): multiple catalog-view songs in one payload
//   → each track lands as a distinct release_metric_points row with correct streams
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-VAL-4 (multi-track): multiple catalog-view songs → each gets correct streams in DB', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-cv-5', name: 'Multi Track Test Artist' });

  const CAPTURED_AT = '2026-06-11T16:00:00.000Z';
  const tracks = [
    { title: 'Track Alpha', isrc: 'USABC2600001', numStreams: 2_500_000 },
    { title: 'Track Beta',  isrc: 'USABC2600002', numStreams: 1_800_000 },
    { title: 'Track Gamma', isrc: 'USABC2600003', numStreams:   350_000 },
  ];

  // Build a multi-track payload (what _parseReleasesJson produces for a songs[]
  // array with multiple entries from catalog-view/v1/artist/<id>/songs).
  const payload = {
    kind: 'streaming',
    platform: 'spotify',
    capturedAt: CAPTURED_AT,
    period: { label: 'last_28_days' },
    releases: tracks.map((t) => ({
      title: t.title,
      isrc: t.isrc,
      allTimeStreams: t.numStreams,   // mapped from catalog-view numStreams
      last7dStreams:  null,
      signals: { listeners28d: 10_000, saves28d: 800 },
    })),
    geo: { countries: [], cities: [] },
    sources: { playlists: [], streamSources: [] },
  };

  const prev = buildSyncPreview('acc-sp-cv-5', payload);
  assert.ok(prev.ok, `buildSyncPreview must succeed: ${prev.error}`);
  assert.ok(prev.token, 'token must be issued');

  const res = commitSyncImport('acc-sp-cv-5', prev.token);
  assert.ok(res.ok, `commitSyncImport must succeed: ${JSON.stringify(res.errors)}`);

  const db = getDb();
  const rows = db.prepare(`
    SELECT r.title, rmp.streams
    FROM release_metric_points rmp
    JOIN releases r ON r.id = rmp.release_id
    WHERE rmp.platform_key = 'spotify' AND r.account_id = 'acc-sp-cv-5'
    ORDER BY r.title
  `).all();

  assert.strictEqual(rows.length, tracks.length,
    `S4A-VAL-4 (multi-track): expected ${tracks.length} release_metric_points rows; got ${rows.length}`);

  const byTitle = Object.fromEntries(rows.map((r) => [r.title, r.streams]));

  for (const t of tracks) {
    assert.strictEqual(byTitle[t.title], t.numStreams,
      `S4A-VAL-4 (multi-track): "${t.title}" streams must equal catalog-view numStreams=${t.numStreams}; ` +
      `got ${byTitle[t.title]}`);
  }
});
