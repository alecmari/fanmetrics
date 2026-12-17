'use strict';

// IG-PROV-1 (demographics/geo ingest half) — DB-level assertion.
//
// PARITY CRITERION: IG-PROV-1 — "demographics/geo rows source:'api'"
//   The criterion requires an INGEST ASSERTION: DB rows with source='api'
//   written through the actual write model, proving the ingest path exists
//   and is idempotent (writing the same envelope twice produces the same row
//   count — no duplicates).
//
// This file covers:
//   1. ingestInstagramDemographics writes audience_demographics rows with
//      source='api' for every age/gender bucket in the envelope.
//   2. ingestInstagramDemographics writes audience_geo rows with source='api'
//      for every country and city in the envelope.
//   3. Idempotency: calling ingestInstagramDemographics twice with identical
//      input produces the same row count (ON CONFLICT DO UPDATE — latest-wins,
//      no duplicates).
//   4. Suppressed envelope (demographics_source absent) → skipped; no DB rows
//      written, no throw.
//   5. _expandDemographics / _expandGeo unit coverage (pure helpers).
//
// All tests are OFFLINE: no live network, no Electron runtime.
// The DB is bootstrapped in-process with a temp SQLite file — same pattern
// as connector-instagram.test.js (IG-IDEM-1/IG-IDEM-2).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ── DB bootstrap ──────────────────────────────────────────────────────────────
const _DB_TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-prov1-'));
const { bootstrap: _dbBootstrap, getDb: _getDb, closeDatabase: _closeDatabase } =
  require('../electron/v2/db/index');
const { upsertAccount: _upsertAccount } = require('../electron/v2/write-models/accounts');

let _dbCounter = 0;
function _freshDb() {
  _closeDatabase();
  _dbCounter++;
  return _dbBootstrap(path.join(_DB_TEST_BASE, `ig-prov1-${_dbCounter}.sqlite`));
}

process.on('exit', () => {
  try { _closeDatabase(); } catch (_) {}
  try { fs.rmSync(_DB_TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Module under test ─────────────────────────────────────────────────────────
const {
  ingestInstagramDemographics,
  _expandDemographics,
  _expandGeo,
} = require('../electron/v2/ingest/instagram-demographics');

// ── Fixtures ──────────────────────────────────────────────────────────────────
// Canonical demographics envelope produced by the scraper when Meta returns data
// (matches the shape verified in connector-instagram-demographics.test.js).
// age total = 1000, gender total = 1000
const DEMO_ENVELOPE = {
  demographics_source: 'api',
  demographics: {
    age: { '18-24': 24, '25-34': 41, '35-44': 18, '45-54': 9, '55-64': 6, '65+': 2 },
    gender: { F: 52, M: 46, U: 2 },
  },
  geo: {
    countries: [
      { code: 'US', name: 'US', listeners: 410 },
      { code: 'GB', name: 'GB', listeners: 190 },
      { code: 'DE', name: 'DE', listeners: 120 },
      { code: 'CA', name: 'CA', listeners: 80 },
    ],
    cities: [
      { code: null, name: 'London, England', region: null, listeners: 95 },
      { code: null, name: 'New York, New York', region: null, listeners: 88 },
      { code: null, name: 'Berlin, Berlin', region: null, listeners: 60 },
    ],
  },
};

// Expected row counts derived from the fixture above.
// age buckets: 6, gender buckets: 3 → total demographics rows = 9
// countries: 4, cities: 3 → total geo rows = 7
const EXPECTED_DEMO_ROWS = 9; // 6 age + 3 gender
const EXPECTED_GEO_ROWS = 7;  // 4 countries + 3 cities

// ─────────────────────────────────────────────────────────────────────────────
// Pure helper unit tests (_expandDemographics, _expandGeo)
// ─────────────────────────────────────────────────────────────────────────────

test('_expandDemographics: maps { age:{…}, gender:{…} } to flat rows', () => {
  const rows = _expandDemographics(DEMO_ENVELOPE.demographics);
  assert.equal(rows.length, EXPECTED_DEMO_ROWS, `expected ${EXPECTED_DEMO_ROWS} rows`);

  const ageRows = rows.filter(r => r.dimension === 'age');
  assert.equal(ageRows.length, 6, '6 age buckets');
  const r1824 = ageRows.find(r => r.bucket === '18-24');
  assert.ok(r1824, '18-24 bucket present');
  assert.equal(r1824.pct, 24);

  const genderRows = rows.filter(r => r.dimension === 'gender');
  assert.equal(genderRows.length, 3, '3 gender buckets');
  const rF = genderRows.find(r => r.bucket === 'F');
  assert.ok(rF, 'F bucket present');
  assert.equal(rF.pct, 52);
});

test('_expandDemographics: null/empty → empty rows', () => {
  assert.deepEqual(_expandDemographics(null), []);
  assert.deepEqual(_expandDemographics({}), []);
  assert.deepEqual(_expandDemographics(undefined), []);
});

test('_expandGeo: maps { countries:[…], cities:[…] } to flat rows', () => {
  const rows = _expandGeo(DEMO_ENVELOPE.geo);
  assert.equal(rows.length, EXPECTED_GEO_ROWS, `expected ${EXPECTED_GEO_ROWS} rows`);

  const countries = rows.filter(r => r.scope === 'country');
  assert.equal(countries.length, 4, '4 country rows');
  const us = countries.find(r => r.code === 'US');
  assert.ok(us, 'US country present');
  assert.equal(us.listeners, 410);
  assert.equal(us.scope, 'country');

  const cities = rows.filter(r => r.scope === 'city');
  assert.equal(cities.length, 3, '3 city rows');
  const london = cities.find(r => r.name === 'London, England');
  assert.ok(london, 'London present');
  assert.equal(london.listeners, 95);
  assert.equal(london.code, null);
});

test('_expandGeo: null/empty → empty rows', () => {
  assert.deepEqual(_expandGeo(null), []);
  assert.deepEqual(_expandGeo({}), []);
  assert.deepEqual(_expandGeo({ countries: null, cities: undefined }), []);
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-PROV-1: demographics rows land in DB with source='api'
// ─────────────────────────────────────────────────────────────────────────────
test('IG-PROV-1: ingestInstagramDemographics writes audience_demographics rows with source="api"', () => {
  _freshDb();
  _upsertAccount({ id: 'ig-prov1-acc', name: 'IG PROV-1 Test' });

  const capturedAt = '2026-06-11T12:00:00.000Z';
  const result = ingestInstagramDemographics('ig-prov1-acc', {
    ...DEMO_ENVELOPE,
    scraped_at: capturedAt,
  });

  assert.ok(result && result.ok, `ingest must succeed; got: ${JSON.stringify(result)}`);
  assert.equal(result.demographics, EXPECTED_DEMO_ROWS, `expected ${EXPECTED_DEMO_ROWS} demographic rows written`);

  // Verify DB: all rows have source='api'
  const rows = _getDb().prepare(
    "SELECT dimension, bucket, pct, source FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).all('ig-prov1-acc');

  assert.equal(rows.length, EXPECTED_DEMO_ROWS,
    `audience_demographics must have ${EXPECTED_DEMO_ROWS} rows; got ${rows.length}`);

  for (const row of rows) {
    assert.equal(row.source, 'api',
      `every demographic row must have source='api'; got '${row.source}' for ${row.dimension}/${row.bucket}`);
  }

  // Spot-check a specific bucket
  const r1824 = rows.find(r => r.dimension === 'age' && r.bucket === '18-24');
  assert.ok(r1824, 'age/18-24 row must be present in audience_demographics');
  assert.equal(r1824.pct, 24, 'age/18-24 pct must match the fixture');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-PROV-1: geo rows land in DB with source='api'
// ─────────────────────────────────────────────────────────────────────────────
test('IG-PROV-1: ingestInstagramDemographics writes audience_geo rows with source="api"', () => {
  _freshDb();
  _upsertAccount({ id: 'ig-prov1-geo-acc', name: 'IG PROV-1 Geo Test' });

  const capturedAt = '2026-06-11T12:00:00.000Z';
  const result = ingestInstagramDemographics('ig-prov1-geo-acc', {
    ...DEMO_ENVELOPE,
    scraped_at: capturedAt,
  });

  assert.ok(result && result.ok);
  assert.equal(result.geo, EXPECTED_GEO_ROWS, `expected ${EXPECTED_GEO_ROWS} geo rows written`);

  // Verify DB
  const geoRows = _getDb().prepare(
    "SELECT scope, code, name, listeners, source FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).all('ig-prov1-geo-acc');

  assert.equal(geoRows.length, EXPECTED_GEO_ROWS,
    `audience_geo must have ${EXPECTED_GEO_ROWS} rows; got ${geoRows.length}`);

  for (const row of geoRows) {
    assert.equal(row.source, 'api',
      `every geo row must have source='api'; got '${row.source}' for ${row.scope}/${row.name}`);
  }

  // Spot-check country row
  const us = geoRows.find(r => r.scope === 'country' && r.code === 'US');
  assert.ok(us, 'US country row must be present in audience_geo');
  assert.equal(us.listeners, 410, 'US listeners must match the fixture');

  // Spot-check city row
  const london = geoRows.find(r => r.scope === 'city' && r.name === 'London, England');
  assert.ok(london, 'London city row must be present in audience_geo');
  assert.equal(london.listeners, 95);
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-PROV-1 (idempotency): two calls → same row count (ON CONFLICT DO UPDATE)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-PROV-1 idempotency: calling ingest twice with same envelope produces same row counts', () => {
  _freshDb();
  _upsertAccount({ id: 'ig-prov1-idem-acc', name: 'IG PROV-1 Idempotency Test' });

  const capturedAt = '2026-06-11T12:00:00.000Z';
  const envelope = { ...DEMO_ENVELOPE, scraped_at: capturedAt };

  // Round 1
  const r1 = ingestInstagramDemographics('ig-prov1-idem-acc', envelope);
  assert.ok(r1 && r1.ok, 'round 1 must succeed');

  const demoCountAfterR1 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-prov1-idem-acc').n;
  const geoCountAfterR1 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-prov1-idem-acc').n;

  assert.equal(demoCountAfterR1, EXPECTED_DEMO_ROWS,
    `audience_demographics must have ${EXPECTED_DEMO_ROWS} rows after round 1`);
  assert.equal(geoCountAfterR1, EXPECTED_GEO_ROWS,
    `audience_geo must have ${EXPECTED_GEO_ROWS} rows after round 1`);

  // Round 2 — same capturedAt: ON CONFLICT DO UPDATE → no new rows
  const r2 = ingestInstagramDemographics('ig-prov1-idem-acc', envelope);
  assert.ok(r2 && r2.ok, 'round 2 must succeed');

  const demoCountAfterR2 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-prov1-idem-acc').n;
  const geoCountAfterR2 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-prov1-idem-acc').n;

  assert.equal(demoCountAfterR2, EXPECTED_DEMO_ROWS,
    `audience_demographics must still have ${EXPECTED_DEMO_ROWS} rows after round 2 (DO UPDATE — no duplicates)`);
  assert.equal(geoCountAfterR2, EXPECTED_GEO_ROWS,
    `audience_geo must still have ${EXPECTED_GEO_ROWS} rows after round 2 (DO UPDATE — no duplicates)`);
});

// ─────────────────────────────────────────────────────────────────────────────
// Suppressed / absent demographics_source → skipped, no DB rows, no throw
// ─────────────────────────────────────────────────────────────────────────────
test('IG-EMPTY-2 (ingest): suppressed envelope (no demographics_source) → skipped, no DB rows', () => {
  _freshDb();
  _upsertAccount({ id: 'ig-prov1-skip-acc', name: 'IG Suppressed Test' });

  // No demographics_source field — matches the suppressed (<100 followers) envelope
  const suppressedEnvelope = {
    platform: 'Instagram',
    followers: 45,
    followers_source: 'graph',
    // NO demographics_source, NO demographics, NO geo
  };

  const result = ingestInstagramDemographics('ig-prov1-skip-acc', suppressedEnvelope);
  assert.ok(!result || !result.ok || result.skipped,
    'suppressed envelope must return { ok: false, skipped: true }');

  const demoCount = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_demographics WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-prov1-skip-acc').n;
  const geoCount = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-prov1-skip-acc').n;

  assert.equal(demoCount, 0, 'no audience_demographics rows for suppressed envelope');
  assert.equal(geoCount, 0, 'no audience_geo rows for suppressed envelope');
});

test('ingestInstagramDemographics: null accountId → skipped, no throw', () => {
  const result = ingestInstagramDemographics(null, DEMO_ENVELOPE);
  assert.ok(!result || !result.ok || result.skipped, 'null accountId must be skipped');
});

test('ingestInstagramDemographics: null rawResult → skipped, no throw', () => {
  const result = ingestInstagramDemographics('any-account', null);
  assert.ok(!result || !result.ok || result.skipped, 'null rawResult must be skipped');
});
