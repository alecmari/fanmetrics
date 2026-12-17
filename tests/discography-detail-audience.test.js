'use strict';

// discography-read-model loadReleaseDetail CONTRACT 1 additions:
// demographics, geo, signals, availability.
// All existing keys (id,title,summary,chart,table,total,history) must still be present.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'disco-detail-audience-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');
const { upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `disco-detail-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-000000000dd1';
const R1 = 'rrrrrrrr-0000-0000-0000-000000000dd1';

function seedAccount(db, id, name, opts = {}) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, opts.archivedAt || null, NOW, NOW);
}

function seedRelease(db, id, accountId, title, releaseType, releaseDate) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(id, accountId, title, releaseType, releaseDate, `title:${id}`, NOW, NOW);
}

// ---------------------------------------------------------------------------
// Existing keys preserved (additive extension check)
// ---------------------------------------------------------------------------

test('release-detail: all pre-existing keys are present alongside new Contract 1 keys', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Big Single', 'single', '2026-04-01');
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 5000 });

  const detail = loadReleaseDetail(A1, R1);

  // Pre-existing keys
  assert.ok('id'          in detail, 'id key present');
  assert.ok('title'       in detail, 'title key present');
  assert.ok('releaseType' in detail, 'releaseType key present');
  assert.ok('releaseDate' in detail, 'releaseDate key present');
  assert.ok('artworkUrl'  in detail, 'artworkUrl key present');
  assert.ok('summary'     in detail, 'summary key present');
  assert.ok('chart'       in detail, 'chart key present');
  assert.ok('table'       in detail, 'table key present');
  assert.ok('total'       in detail, 'total key present');
  assert.ok('history'     in detail, 'history key present');
  // Contract 1 additions (Fix 10: demographics/geo are null on single-release path)
  assert.ok('demographics'  in detail, 'demographics key present');
  assert.ok('geo'           in detail, 'geo key present');
  assert.equal(detail.demographics, null, 'Fix 10: demographics null on single-release path');
  assert.equal(detail.geo, null,          'Fix 10: geo null on single-release path');
  assert.ok('signals'       in detail, 'signals key present');
  assert.ok('availability'  in detail, 'availability key present');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// demographics: null when no audience rows; non-null with correct shape when present
// ---------------------------------------------------------------------------

// Fix 10: demographics and geo are null on the single-release path.
// The functions _buildDemographics and _buildGeo still exist and are exercised
// via the group-release path (loadDiscography summary group) and the geo-read-model
// tests (tests/geo-read-model.test.js). Here we verify the single-release path
// correctly returns null for both.

test('release-detail: demographics is null on single-release path (Fix 10)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'No Audience', 'single', '2026-04-01');
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 1000 });

  const detail = loadReleaseDetail(A1, R1);
  assert.equal(detail.demographics, null, 'Fix 10: demographics null on single-release path');
  closeDatabase();
});

test('release-detail: geo is null on single-release path even when audience_geo rows exist (Fix 10)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'With Geo', 'single', '2026-04-01');
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 5000 });

  upsertAudienceGeo({ accountId: A1, platformKey: 'spotify', capturedAt: '2026-05-01', scope: 'country', code: 'US', name: 'United States', listeners: 5000, activeListeners: 2000 });

  const detail = loadReleaseDetail(A1, R1);
  assert.equal(detail.geo, null, 'Fix 10: geo null on single-release path');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// signals: from release_metric_points columns + payload.signals
// ---------------------------------------------------------------------------

test('release-detail: signals is [] when no metric points', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'No Points', 'single', '2026-04-01');

  const detail = loadReleaseDetail(A1, R1);
  assert.deepEqual(detail.signals, [], 'no metric points → signals empty array');
  closeDatabase();
});

test('release-detail: signals built from payload.signals (spotify superListeners, apple shazams)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Signal Test', 'single', '2026-04-01');
  upsertReleaseMetricPoint({
    releaseId: R1,
    platformKey: 'spotify',
    capturedAt: '2026-04-10T00:00:00.000Z',
    streams: 5000,
    payload: { signals: { superListeners: 65, sourceActivePct: 90 } },
  });
  upsertReleaseMetricPoint({
    releaseId: R1,
    platformKey: 'apple',
    capturedAt: '2026-04-10T00:00:00.000Z',
    streams: 3000,
    payload: { signals: { shazams: 412, radioSpins: 38 } },
  });

  const detail = loadReleaseDetail(A1, R1);
  assert.ok(Array.isArray(detail.signals), 'signals is an array');
  assert.ok(detail.signals.length >= 1, 'at least one platform in signals');

  const spotifySignal = detail.signals.find(s => s.platformKey === 'spotify');
  assert.ok(spotifySignal, 'spotify signal entry present');
  const superListeners = spotifySignal.metrics.find(m => m.key === 'superListeners');
  assert.ok(superListeners, 'superListeners metric present on spotify');
  assert.equal(superListeners.label, 'Super listeners');
  assert.equal(superListeners.value, 65);

  const appleSignal = detail.signals.find(s => s.platformKey === 'apple');
  assert.ok(appleSignal, 'apple signal entry present');
  const shazams = appleSignal.metrics.find(m => m.key === 'shazams');
  assert.ok(shazams, 'shazams metric present on apple');
  assert.equal(shazams.label, 'Shazams');
  assert.equal(shazams.value, 412);
  closeDatabase();
});

test('release-detail: signals ordered spotify before apple (canonical platform order)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Signal Order', 'single', '2026-04-01');
  // Insert apple before spotify to prove ordering is not insertion order
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'apple',   capturedAt: '2026-04-10T00:00:00.000Z', streams: 3000, payload: { signals: { radioSpins: 10 } } });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 5000, saves: 200 });

  const detail = loadReleaseDetail(A1, R1);
  const platformOrder = detail.signals.map(s => s.platformKey);
  const spotifyIdx = platformOrder.indexOf('spotify');
  const appleIdx   = platformOrder.indexOf('apple');
  assert.ok(spotifyIdx !== -1, 'spotify in signals');
  assert.ok(appleIdx   !== -1, 'apple in signals');
  assert.ok(spotifyIdx < appleIdx, 'spotify appears before apple in signals');
  closeDatabase();
});

test('release-detail: column-backed signal (saves) dedupes payload key of same name', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Dedupe Test', 'single', '2026-04-01');
  upsertReleaseMetricPoint({
    releaseId: R1,
    platformKey: 'spotify',
    capturedAt: '2026-04-10T00:00:00.000Z',
    streams: 5000,
    saves: 300, // column-backed
    payload: { signals: { saves: 999 } }, // same key in payload — must be deduped
  });

  const detail = loadReleaseDetail(A1, R1);
  const spotify = detail.signals.find(s => s.platformKey === 'spotify');
  const saveMetrics = spotify.metrics.filter(m => m.key === 'saves');
  assert.equal(saveMetrics.length, 1, 'saves appears exactly once (column beats payload)');
  assert.equal(saveMetrics[0].value, 300, 'column-backed value wins over payload value');
  closeDatabase();
});

test('release-detail: platform with no non-null metrics is excluded from signals', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Empty Metric', 'single', '2026-04-01');
  // streams only, no saves/shazams/etc and no payload signals → metrics array empty → excluded
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'amazon', capturedAt: '2026-04-10T00:00:00.000Z', streams: 500 });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 5000, saves: 200 });

  const detail = loadReleaseDetail(A1, R1);
  const amazon = detail.signals.find(s => s.platformKey === 'amazon');
  const spotify = detail.signals.find(s => s.platformKey === 'spotify');
  assert.ok(!amazon, 'amazon excluded from signals (empty metrics array)');
  assert.ok(spotify, 'spotify included (has saves metric)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// availability: maps catalog base platforms against capability matrix
// ---------------------------------------------------------------------------

test('release-detail: availability.demographics.missing includes amazon when it has a metric point', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Avail Test', 'single', '2026-04-01');
  // amazon in catalog → capability.demographics=false → should appear in missing
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'amazon',  capturedAt: '2026-04-10T00:00:00.000Z', streams: 500 });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 5000, saves: 200 });

  // Add spotify demographics so it can appear in "provided"
  upsertAudienceDemographic({ accountId: A1, platformKey: 'spotify', capturedAt: '2026-05-01', dimension: 'gender', bucket: 'male', pct: 55, listeners: 5500 });
  upsertAudienceDemographic({ accountId: A1, platformKey: 'spotify', capturedAt: '2026-05-01', dimension: 'gender', bucket: 'female', pct: 45, listeners: 4500 });

  const detail = loadReleaseDetail(A1, R1);
  const avail = detail.availability;
  assert.ok(avail, 'availability present');
  assert.ok(avail.demographics.missing.includes('amazon'),
    'amazon in demographics.missing (capability.demographics=false)');
  assert.ok(!avail.demographics.missing.includes('spotify'),
    'spotify NOT in demographics.missing (capability.demographics=true)');
  closeDatabase();
});

test('release-detail: availability.geoCity.missing includes youtube (capability geoCity=false)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'GeoCity Test', 'single', '2026-04-01');
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'youtube', capturedAt: '2026-04-10T00:00:00.000Z', streams: 10000 });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-10T00:00:00.000Z', streams: 5000, saves: 100 });

  const detail = loadReleaseDetail(A1, R1);
  assert.ok(detail.availability.geoCity.missing.includes('youtube'),
    'youtube in geoCity.missing (capability geoCity=false)');
  assert.ok(!detail.availability.geoCity.missing.includes('spotify'),
    'spotify NOT in geoCity.missing (capability geoCity=true)');
  closeDatabase();
});

test('release-detail: availability.geoCountry.partial includes pandora (us-only)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Pandora Test', 'single', '2026-04-01');
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'pandora', capturedAt: '2026-04-10T00:00:00.000Z', streams: 3000 });

  const detail = loadReleaseDetail(A1, R1);
  assert.ok(detail.availability.geoCountry.partial.includes('pandora'),
    'pandora in geoCountry.partial (us-only)');
  assert.ok(!detail.availability.geoCountry.missing.includes('pandora'),
    'pandora NOT in geoCountry.missing');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// No metric points but has audience data (artist-level demographics/geo still surfaces)
// ---------------------------------------------------------------------------

test('release-detail: no metric points → demographics/geo null, signals [] (Fix 10)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Artist-Level Only', 'single', '2026-04-01');
  // NO metric points for this release
  // Even with audience rows, Fix 10 means demographics/geo are null on single-release path
  upsertAudienceDemographic({ accountId: A1, platformKey: 'spotify', capturedAt: '2026-05-01', dimension: 'gender', bucket: 'male',   pct: 45, listeners: 4500 });
  upsertAudienceDemographic({ accountId: A1, platformKey: 'spotify', capturedAt: '2026-05-01', dimension: 'gender', bucket: 'female', pct: 55, listeners: 5500 });
  upsertAudienceGeo({ accountId: A1, platformKey: 'spotify', capturedAt: '2026-05-01', scope: 'country', code: 'US', name: 'United States', listeners: 8000 });

  const detail = loadReleaseDetail(A1, R1);
  assert.equal(detail.demographics, null, 'Fix 10: demographics null on single-release path');
  assert.equal(detail.geo, null,          'Fix 10: geo null on single-release path');
  assert.deepEqual(detail.signals, [],    'signals is empty when no metric points');
  // Still has the release metadata
  assert.equal(detail.id,    R1);
  assert.equal(detail.title, 'Artist-Level Only');
  // Table and history are empty (no metric points)
  assert.deepEqual(detail.table, []);
  assert.deepEqual(detail.history, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// EMPTY return: frozen-EMPTY for missing account or release
// ---------------------------------------------------------------------------

test('release-detail: missing account returns EMPTY with demographics/geo/signals/availability', () => {
  freshDb();
  const detail = loadReleaseDetail('aaaaaaaa-0000-0000-0000-00000000ffff', R1);
  assert.equal(detail.id, null);
  assert.equal(detail.demographics, null);
  assert.equal(detail.geo, null);
  assert.deepEqual(detail.signals, []);
  assert.ok(detail.availability && Array.isArray(detail.availability.demographics.missing));
  closeDatabase();
});

test('release-detail: missing release returns EMPTY with all keys', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  const detail = loadReleaseDetail(A1, 'rrrrrrrr-0000-0000-0000-00000000ffff');
  assert.equal(detail.id, null);
  assert.equal(detail.demographics, null);
  assert.equal(detail.geo, null);
  assert.deepEqual(detail.signals, []);
  closeDatabase();
});
