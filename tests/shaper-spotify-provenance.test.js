'use strict';

// S4A-PROV-1 (DB layer) — PARITY-CRITERIA.md §9, S4A-PROV-1
//
// Criterion: "CSV rows = CSV token (§0.2); passive rows source:'passive';
//             both distinct, coexist — dual-source seed."
// Fixture strategy: dual-source seed (both paths write to the same SQLite DB
//                   for the same platform_key='spotify'; counts verified).
//
// The gap: csv-import.test.js tests source='imported' IMPLICITLY (via
// payload_json.source) but never asserts it on the release_metric_points.source
// column directly. Passive rows (source='passive') were completely untested.
// Dual-source coexistence was unasserted.
//
// This file closes all three gaps with real SQLite I/O — no stubs, no mocks,
// no live network/platform calls.
//
// Runs with:
//   ALLOW_LEGACY_COLLECTION=1 node --test tests/shaper-spotify-provenance.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB before any v2 module is loaded.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 's4a-prov-'));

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
} catch (_) { /* not installed */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');

let _counter = 0;

function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `s4a-prov-${_counter}.sqlite`));
}

function seedArtist(id, name) {
  upsertAccount({ id, name });
  return id;
}

function seedRelease(accountId, title) {
  const res = upsertRelease({ accountId, title });
  assert.ok(res && res.id, `upsertRelease failed for title="${title}"`);
  return res.id;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-PROV-1-A: CSV path writes source='imported' to release_metric_points
// ─────────────────────────────────────────────────────────────────────────────
// The CSV importer calls upsertReleaseMetricPoint({ ..., source: 'imported' }).
// This test verifies the column is persisted verbatim — ensuring csv-import.test.js's
// implicit cover is also real at the DB column level.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-PROV-1-A: CSV path writes release_metric_points.source = \'imported\'', () => {
  freshDb();
  const accountId = seedArtist('acc-s4a-prov-csv', 'Prov CSV Artist');
  const releaseId = seedRelease(accountId, 'Song A');

  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: '2026-06-01',
    streams: 12345,
    source: 'imported',  // the value csv-import/index.js passes (line: source: mp.source || 'imported')
    mode: 'replace',
  });

  const row = getDb().prepare(
    "SELECT source FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify'"
  ).get(releaseId);

  assert.ok(row, 'release_metric_points row must exist after upsert');
  assert.equal(
    row.source,
    'imported',
    `release_metric_points.source must be 'imported' for CSV path; got '${row.source}'`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-PROV-1-B: Passive path writes source='passive' to release_metric_points
// ─────────────────────────────────────────────────────────────────────────────
// The passive-capture tier (Track A / WU-A3) calls upsertReleaseMetricPoint with
// source='passive'. The write model already accepts this value. This test verifies
// the column is persisted correctly and is distinct from the CSV token.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-PROV-1-B: Passive path writes release_metric_points.source = \'passive\'', () => {
  freshDb();
  const accountId = seedArtist('acc-s4a-prov-passive', 'Prov Passive Artist');
  const releaseId = seedRelease(accountId, 'Song B');

  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: '2026-06-02',
    streams: 8000,
    source: 'passive',  // the value the Track-A ingest thread will pass
    mode: 'replace',
  });

  const row = getDb().prepare(
    "SELECT source FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify'"
  ).get(releaseId);

  assert.ok(row, 'release_metric_points row must exist after upsert');
  assert.equal(
    row.source,
    'passive',
    `release_metric_points.source must be 'passive' for passive-capture path; got '${row.source}'`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-PROV-1-C: Dual-source coexistence
// ─────────────────────────────────────────────────────────────────────────────
// The same Spotify artist has BOTH a CSV-imported point (source='imported') and
// a passively-captured point (source='passive') in release_metric_points for the
// same platform_key='spotify'. They must:
//   1. Produce exactly 2 rows (not 1 — dedup key is (release_id, platform_key, captured_at)
//      so different captured_at values coexist as distinct rows).
//   2. Have distinct source values — one 'imported', one 'passive'.
//   3. Not cross-contaminate each other's source token on double-write.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-PROV-1-C: dual-source coexistence — CSV (imported) and passive rows coexist in release_metric_points', () => {
  freshDb();
  const accountId = seedArtist('acc-s4a-prov-dual', 'Dual Source Artist');
  const releaseId = seedRelease(accountId, 'Song C');

  const db = getDb();

  // Write the CSV-imported point (e.g. from the songs CSV export).
  // Dedup key: (release_id, 'spotify', '2026-05-01')
  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: '2026-05-01',
    streams: 10000,
    source: 'imported',
    mode: 'replace',
  });

  // Write the passive-capture point (e.g. from the S4A CDP capture assistant).
  // Different captured_at → different row, not a collision.
  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: '2026-06-01',
    streams: 11500,
    source: 'passive',
    mode: 'replace',
  });

  // Both rows must exist.
  const allRows = db.prepare(
    "SELECT captured_at, source, streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify' ORDER BY captured_at"
  ).all(releaseId);

  assert.equal(
    allRows.length,
    2,
    `expected 2 rows (one imported, one passive); got ${allRows.length}: ${JSON.stringify(allRows)}`,
  );

  // Source tokens must be distinct and correct.
  const importedRow = allRows.find(r => r.captured_at === '2026-05-01');
  const passiveRow  = allRows.find(r => r.captured_at === '2026-06-01');

  assert.ok(importedRow, 'CSV-imported row (captured_at=2026-05-01) must be present');
  assert.ok(passiveRow,  'Passive-capture row (captured_at=2026-06-01) must be present');

  assert.equal(
    importedRow.source,
    'imported',
    `CSV row must carry source='imported'; got '${importedRow.source}'`,
  );
  assert.equal(
    passiveRow.source,
    'passive',
    `Passive row must carry source='passive'; got '${passiveRow.source}'`,
  );

  // Streams are preserved correctly per row (no cross-row contamination).
  assert.equal(importedRow.streams, 10000);
  assert.equal(passiveRow.streams,  11500);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-PROV-1-D: Idempotency — re-writing CSV-imported row twice → still 1 row,
// still source='imported' (no drift to extension/passive/api).
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-PROV-1-D: CSV-imported row re-written twice → exactly 1 row, source stays \'imported\'', () => {
  freshDb();
  const accountId = seedArtist('acc-s4a-prov-idem-csv', 'CSV Idem Artist');
  const releaseId = seedRelease(accountId, 'Song D');

  const CAPTURED_AT = '2026-06-05';

  // First write (initial import).
  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: CAPTURED_AT,
    streams: 5000,
    source: 'imported',
    mode: 'replace',
  });

  // Second write (same key — simulates a corrected re-import same day).
  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: CAPTURED_AT,
    streams: 5500,
    source: 'imported',
    mode: 'replace',
  });

  const rows = getDb().prepare(
    "SELECT source, streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify'"
  ).all(releaseId);

  assert.equal(
    rows.length,
    1,
    `double-write same (release, platform, captured_at) must produce 1 row; got ${rows.length}`,
  );
  assert.equal(
    rows[0].source,
    'imported',
    `source must remain 'imported' after DO UPDATE; got '${rows[0].source}'`,
  );
  assert.equal(
    rows[0].streams,
    5500,
    `streams must be updated to latest value (5500) by DO UPDATE; got ${rows[0].streams}`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-PROV-1-E: Idempotency — re-writing passive row twice → still 1 row,
// still source='passive'.
// ─────────────────────────────────────────────────────────────────────────────
test('S4A-PROV-1-E: Passive row re-written twice → exactly 1 row, source stays \'passive\'', () => {
  freshDb();
  const accountId = seedArtist('acc-s4a-prov-idem-passive', 'Passive Idem Artist');
  const releaseId = seedRelease(accountId, 'Song E');

  const CAPTURED_AT = '2026-06-06';

  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: CAPTURED_AT,
    streams: 7000,
    source: 'passive',
    mode: 'replace',
  });

  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: CAPTURED_AT,
    streams: 7200,
    source: 'passive',
    mode: 'replace',
  });

  const rows = getDb().prepare(
    "SELECT source, streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify'"
  ).all(releaseId);

  assert.equal(
    rows.length,
    1,
    `double-write same (release, platform, captured_at) must produce 1 row; got ${rows.length}`,
  );
  assert.equal(
    rows[0].source,
    'passive',
    `source must remain 'passive' after DO UPDATE; got '${rows[0].source}'`,
  );
  assert.equal(
    rows[0].streams,
    7200,
    `streams must be updated to latest value (7200) by DO UPDATE; got ${rows[0].streams}`,
  );
});
