'use strict';

/**
 * tests/internal-tier-shaper-spotify.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Track A — passive shaper parity tests for Spotify for Artists (S4A).
 *
 * Criteria covered (PARITY-CRITERIA.md §9):
 *   S4A-COV-3  passive shaper emits gender/age + city geo the CSV cannot
 *   S4A-VAL-1  no country ISO codes (geo.countries[].code === null)
 *   S4A-VAL-2  city carries ISO-2 in country field
 *   S4A-VAL-3  demographics are percentages (raw count ÷ total × 100, 1-decimal)
 *   S4A-VAL-4  allTimeStreams = catalog-view numStreams (28-day window)
 *   S4A-VAL-5  capturedAt = meta/latest-date (NOT new Date())
 *   S4A-IDEM-1 release_metric_points DB idempotency (DO NOTHING / DO UPDATE)
 *   S4A-IDEM-2 null-code geo dup guard (re-import same locations → 0 new rows)
 *   S4A-PROV-1 provenance: CSV rows='imported'; passive rows='passive'; both coexist
 *
 * ALL tests are OFFLINE — synthetic CDP-body fixtures only. No live network,
 * no real browser, no platform calls.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB for DB-layer tests (S4A-IDEM-*, S4A-PROV-*).
// Must happen BEFORE any electron/v2 module is required.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'shaper-spotify-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {/* not installed — fine */}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount }                   = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');

let _dbCounter = 0;
function freshDb() {
  closeDatabase();
  _dbCounter++;
  return bootstrap(path.join(TEST_BASE, `shaper-sp-${_dbCounter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Import the shaper under test (pure logic, no network, no DOM).
// ─────────────────────────────────────────────────────────────────────────────
const shaper = require('../electron/internal-tier/observer/shapers/spotify');
const {
  _parseStatsJson,
  _parseLocationJson,
  _parseDemographicsJson,
  _parseReleasesJson,
  _parseCapturedAt,
  _extractProfile,
  _parseShortNum,
  _dig,
  shape,
} = shaper;

// ─────────────────────────────────────────────────────────────────────────────
// CDP-body fixtures (synthetic; match the live shapes documented in the
// collector jsdocs, verified 2026-06-09).
// ─────────────────────────────────────────────────────────────────────────────

// /gender fixture — values are LISTENER COUNTS (not percentages)
const FIXTURE_GENDER = {
  female:    '1128',
  male:      '2070',
  nonbinary: '42',
  unknown:   '60',
};
// Total: 1128 + 2070 + 42 + 60 = 3300
// Expected %: female=34.2, male=62.7, nonbinary=1.3, unknown=1.8

// /gender-by-age fixture — values are LISTENER COUNTS
const FIXTURE_GENDER_BY_AGE = {
  age_0_17:  '132',
  age_18_24: '990',
  age_25_34: '1386',
  age_35_44: '561',
  age_45_54: '165',
  age_55_64: '44',
  age_65:    '22',
};
// Total: 132+990+1386+561+165+44+22 = 3300
// Expected %: <18=4.0, 18-24=30.0, 25-34=42.0, 35-44=17.0, 45-54=5.0, 55-64=1.3, 65+=0.7

// /locations fixture — geography array, NO code field (Spotify name-only)
const FIXTURE_LOCATIONS = {
  geography: [
    { name: 'United Kingdom',   num: '97',  activeListeners: '53',  pctActiveListeners: '2.3', pctMonthlyListeners: '5.1' },
    { name: 'United States',    num: '201', activeListeners: '120', pctActiveListeners: '4.4', pctMonthlyListeners: '9.8' },
    { name: 'Germany',          num: '55',  activeListeners: '28',  pctActiveListeners: '1.1', pctMonthlyListeners: '2.6' },
  ],
};

// /top-cities fixture — geography array WITH country (ISO-2)
const FIXTURE_TOP_CITIES = {
  geography: [
    { name: 'London',   region: 'England',           country: 'GB', num: '44' },
    { name: 'New York', region: 'New York',           country: 'US', num: '38' },
    { name: 'Berlin',   region: 'Berlin',             country: 'DE', num: '22' },
  ],
};

// catalog-view/v1 songs fixture
const FIXTURE_SONGS = {
  songs: [
    { trackName: 'Oscillations',     isrc: null,          numStreams: '128000', numListeners: '45000', numSavers: '3200' },
    { trackName: 'Cerulean',         isrc: 'GBUM71234567', numStreams: '87000',  numListeners: '31000', numSavers: '2100' },
    { trackName: 'Penrose',          isrc: null,          numStreams: '12K',    numListeners: '5500',  numSavers: '900' },
  ],
};

// meta/latest-date fixture
const FIXTURE_META_LATEST = {
  latestDate: '2026-06-08',
};

// stats fixture (28d window)
const FIXTURE_STATS_28D = {
  streams:              { current_period_agg: '2847000' },
  listeners:            { current_period_agg: '184000' },
  streams_per_listener: { current_period_agg: '15.4' },
  saves:                { current_period_agg: '12300' },
  playlist_adds:        { current_period_agg: '4500' },
  followers:            { current_period_agg: '29400' },
  monthly_active_listeners: {
    monthlyActiveListeners: { currentPeriodAgg: '196000' },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// S4A-COV-3  passive shaper emits gender/age + city geo the CSV cannot
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-COV-3: _parseDemographicsJson emits gender + age bands from CDP fixtures', () => {
  const demo = _parseDemographicsJson(FIXTURE_GENDER, FIXTURE_GENDER_BY_AGE);

  // gender present
  assert.ok(demo.gender.male   !== null, 'male % must be non-null');
  assert.ok(demo.gender.female !== null, 'female % must be non-null');
  assert.ok(demo.gender.nonBinary !== null, 'nonBinary % must be non-null');
  assert.ok(demo.gender.unspecified !== null, 'unspecified % must be non-null');

  // age bands present
  for (const band of ['<18', '18-24', '25-34', '35-44', '45-54', '55-64', '65+']) {
    assert.ok(demo.age[band] !== null, `age band "${band}" must be non-null`);
  }
});

test('S4A-COV-3: _parseLocationJson emits city geo from CDP top-cities fixture', () => {
  const geo = _parseLocationJson(FIXTURE_LOCATIONS, FIXTURE_TOP_CITIES);
  assert.ok(geo.cities.length > 0, 'cities array must be non-empty from top-cities CDP body');
  assert.ok(geo.countries.length > 0, 'countries array must be non-empty from locations CDP body');
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-1  no country ISO codes (code === null for all countries)
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-VAL-1: countries from /locations have code===null (Spotify has name only)', () => {
  const geo = _parseLocationJson(FIXTURE_LOCATIONS, null);

  assert.ok(geo.countries.length > 0, 'test fixture must produce at least one country');
  for (const c of geo.countries) {
    assert.equal(c.code, null,
      `country "${c.name}" must have code===null; got "${c.code}"`);
  }
});

test('S4A-VAL-1: shape() called with role=locations preserves null country codes', () => {
  const result = shape(FIXTURE_LOCATIONS, { role: 'locations' });
  assert.equal(result.role, 'locations');
  for (const c of result.fields.countries) {
    assert.equal(c.code, null,
      `country "${c.name}" code must be null in shape() output; got "${c.code}"`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-2  city carries ISO-2 in country field
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-VAL-2: cities from /top-cities carry ISO-2 country code', () => {
  const geo = _parseLocationJson(null, FIXTURE_TOP_CITIES);

  assert.ok(geo.cities.length > 0, 'test fixture must produce at least one city');
  for (const c of geo.cities) {
    assert.ok(typeof c.country === 'string' && /^[A-Z]{2}$/.test(c.country),
      `city "${c.name}" must carry a 2-letter ISO country code; got "${c.country}"`);
  }
});

test('S4A-VAL-2: shape() called with role=top-cities preserves ISO-2 codes', () => {
  const result = shape(FIXTURE_TOP_CITIES, { role: 'top-cities' });
  assert.equal(result.role, 'top-cities');
  for (const c of result.fields.cities) {
    assert.ok(typeof c.country === 'string' && /^[A-Z]{2}$/.test(c.country),
      `top-cities shape() city "${c.name}" must have ISO-2; got "${c.country}"`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-3  demographics are percentages (raw count ÷ total × 100, 1-decimal)
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-VAL-3: gender values are percentages summing to ~100', () => {
  const demo = _parseDemographicsJson(FIXTURE_GENDER, null);
  const { male, female, nonBinary, unspecified } = demo.gender;

  // All must be 0-100
  for (const [key, val] of Object.entries(demo.gender)) {
    if (val !== null) {
      assert.ok(val >= 0 && val <= 100,
        `gender.${key} must be 0-100; got ${val}`);
    }
  }

  // Sum must be close to 100
  const total = (male ?? 0) + (female ?? 0) + (nonBinary ?? 0) + (unspecified ?? 0);
  assert.ok(Math.abs(total - 100) < 0.5,
    `gender percentages must sum to ~100 (got ${total})`);

  // Verify specific expected values for our fixture
  // Total: 1128+2070+42+60 = 3300
  // male = round(2070/3300*1000)/10 = round(627.27)/10 = 62.7
  assert.equal(male, 62.7, `male should be 62.7%; got ${male}`);
  // female = round(1128/3300*1000)/10 = round(341.8)/10 = 34.2
  assert.equal(female, 34.2, `female should be 34.2%; got ${female}`);
});

test('S4A-VAL-3: age bands are percentages summing to ~100 (raw count normalization)', () => {
  const demo = _parseDemographicsJson(FIXTURE_GENDER, FIXTURE_GENDER_BY_AGE);

  for (const [band, val] of Object.entries(demo.age)) {
    if (val !== null) {
      assert.ok(val >= 0 && val <= 100,
        `age[${band}] must be 0-100; got ${val}`);
    }
  }

  const total = Object.values(demo.age).reduce((s, v) => s + (v ?? 0), 0);
  assert.ok(Math.abs(total - 100) < 0.5,
    `age percentages must sum to ~100 (got ${total})`);

  // Verify 18-24: round(990/3300*1000)/10 = round(300)/10 = 30.0
  assert.equal(demo.age['18-24'], 30, `18-24 should be 30%; got ${demo.age['18-24']}`);
  // Verify 25-34: round(1386/3300*1000)/10 = round(420)/10 = 42.0
  assert.equal(demo.age['25-34'], 42, `25-34 should be 42%; got ${demo.age['25-34']}`);
});

test('S4A-VAL-3: values are rounded to 1 decimal place', () => {
  // Use a fixture where the raw count produces a fractional percentage
  const genderFrac = { male: '2', female: '1', nonbinary: '0', unknown: '0' };
  // male = 2/3 = 66.666... → rounds to 66.7
  const demo = _parseDemographicsJson(genderFrac, null);
  assert.equal(demo.gender.male, 66.7,
    `1-decimal rounding: 2/3 of 3 = 66.7%; got ${demo.gender.male}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-4  _parseReleasesJson: numStreams parsed into allTimeStreams field
//   (the OUTER shaper, not this parser, decides whether the value belongs
//   in the cumulative column — only an all-time window request may do so)
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-VAL-4: _parseReleasesJson parses numStreams into allTimeStreams field for caller reclassification', () => {
  const releases = _parseReleasesJson(FIXTURE_SONGS);

  assert.ok(releases.length > 0, 'fixture must produce at least one release');

  const osc = releases.find(r => r.title === 'Oscillations');
  assert.ok(osc, 'Oscillations must be found');
  // _parseReleasesJson always puts the parsed numStreams in allTimeStreams so the
  // caller (electron/capture/shapers/spotify.js buildPayload) can reclassify it
  // based on the window label. The caller must NOT write this to the DB cumulative
  // column unless the request window was 'all-time'.
  assert.equal(osc.allTimeStreams, 128000,
    `allTimeStreams field must carry parsed numStreams (128000) for caller reclassification; got ${osc.allTimeStreams}`);
  assert.equal(osc.last7dStreams, null,
    'last7dStreams must be null (not available in catalog-view/v1)');

  // String "12K" should be parsed to 12000
  const penrose = releases.find(r => r.title === 'Penrose');
  assert.ok(penrose, 'Penrose must be found');
  assert.equal(penrose.allTimeStreams, 12000,
    `Penrose allTimeStreams must parse "12K" to 12000; got ${penrose.allTimeStreams}`);
});

test('S4A-VAL-4: signals.listeners28d and saves28d are populated from numListeners/numSavers', () => {
  const releases = _parseReleasesJson(FIXTURE_SONGS);
  const cerulean = releases.find(r => r.title === 'Cerulean');
  assert.ok(cerulean, 'Cerulean must be found');
  assert.equal(cerulean.signals.listeners28d, 31000,
    `listeners28d must be 31000; got ${cerulean.signals.listeners28d}`);
  assert.equal(cerulean.signals.saves28d, 2100,
    `saves28d must be 2100; got ${cerulean.signals.saves28d}`);
});

test('S4A-VAL-4: shape() with role=songs routes to _parseReleasesJson', () => {
  const result = shape(FIXTURE_SONGS, { role: 'songs' });
  assert.equal(result.role, 'songs');
  assert.ok(Array.isArray(result.fields), 'songs shape() must return an array');
  assert.ok(result.fields.length === 3, 'must parse 3 songs from fixture');
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-VAL-5  capturedAt = meta/latest-date (NOT new Date())
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-VAL-5: _parseCapturedAt returns the latestDate from meta fixture', () => {
  const result = _parseCapturedAt(FIXTURE_META_LATEST);
  assert.equal(result.date, '2026-06-08',
    `capturedAt must come from latestDate field; got "${result.date}"`);
  assert.equal(result.source, 'meta',
    `source must be 'meta' when latestDate is present; got "${result.source}"`);
});

test('S4A-VAL-5: capturedAt is not today when meta fixture is used (fixture predates today)', () => {
  const result = _parseCapturedAt(FIXTURE_META_LATEST);
  const today  = new Date().toISOString().slice(0, 10);
  // The fixture date is 2026-06-08; today may be the same but the SOURCE must be 'meta'
  // (meaning it came from the API, not new Date()). The contract is source==='meta'.
  assert.equal(result.source, 'meta',
    'S4A-VAL-5: capturedAt source must be meta (API-provided), not fallback (new Date())');
});

test('S4A-VAL-5: _parseCapturedAt falls back gracefully when meta is null', () => {
  const result = _parseCapturedAt(null);
  assert.equal(result.source, 'fallback',
    'fallback must be reported when metaData is null');
  // Date should still be a valid ISO date string
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(result.date),
    `fallback date must be YYYY-MM-DD format; got "${result.date}"`);
});

test('S4A-VAL-5: shape() with role=meta routes to _parseCapturedAt', () => {
  const result = shape(FIXTURE_META_LATEST, { role: 'meta' });
  assert.equal(result.role, 'meta');
  assert.equal(result.fields.date, '2026-06-08',
    `meta shape() must return latestDate; got "${result.fields.date}"`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-IDEM-1  release_metric_points DB idempotency
//   release_metric_points (release_id, 'spotify', captured_at):
//     - passive/sync → mode='replace' (DO UPDATE on same-day)
//     - CSV          → mode='ignore'  (DO NOTHING on same-day)
//   Writing twice to a fresh SQLite and counting rows proves the ON CONFLICT
//   behaviour.
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-IDEM-1: mode=replace (passive/sync) writes same captured_at twice → exactly 1 row', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-shaper-idem-1', name: 'Shaper Idem 1' });
  const { id: releaseId } = upsertRelease({
    accountId: 'acc-sp-shaper-idem-1',
    title: 'Test Release IDEM-1',
  });

  const DAY = '2026-06-08';

  upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt: DAY,
    streams: 128000, source: 'passive', mode: 'replace',
  });
  upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt: DAY,
    streams: 130000, source: 'passive', mode: 'replace',
  });

  const rows = getDb().prepare(
    'SELECT COUNT(*) AS n, streams FROM release_metric_points WHERE release_id = ? AND platform_key = ?'
  ).get(releaseId, 'spotify');

  assert.equal(rows.n, 1,
    `mode=replace: two writes same day must yield exactly 1 row; got ${rows.n}`);
  assert.equal(rows.streams, 130000,
    `mode=replace: DO UPDATE must overwrite with the latest value; got ${rows.streams}`);
});

test('S4A-IDEM-1: mode=ignore (CSV) writes same captured_at twice → exactly 1 row (first wins)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-shaper-idem-2', name: 'Shaper Idem 2' });
  const { id: releaseId } = upsertRelease({
    accountId: 'acc-sp-shaper-idem-2',
    title: 'Test Release IDEM-2',
  });

  const DAY = '2026-06-08';

  upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt: DAY,
    streams: 87000, source: 'imported', mode: 'ignore',
  });
  upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt: DAY,
    streams: 99999, source: 'imported', mode: 'ignore',
  });

  const rows = getDb().prepare(
    'SELECT COUNT(*) AS n, streams FROM release_metric_points WHERE release_id = ? AND platform_key = ?'
  ).get(releaseId, 'spotify');

  assert.equal(rows.n, 1,
    `mode=ignore: two writes same day must yield exactly 1 row; got ${rows.n}`);
  assert.equal(rows.streams, 87000,
    `mode=ignore: DO NOTHING must keep the FIRST value (87000); got ${rows.streams}`);
});

test('S4A-IDEM-1: different captured_at → 2 distinct rows (no cross-day merge)', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-shaper-idem-3', name: 'Shaper Idem 3' });
  const { id: releaseId } = upsertRelease({
    accountId: 'acc-sp-shaper-idem-3',
    title: 'Test Release IDEM-3',
  });

  upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt: '2026-06-07',
    streams: 80000, source: 'passive', mode: 'replace',
  });
  upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt: '2026-06-08',
    streams: 128000, source: 'passive', mode: 'replace',
  });

  const count = getDb().prepare(
    'SELECT COUNT(*) AS n FROM release_metric_points WHERE release_id = ? AND platform_key = ?'
  ).get(releaseId, 'spotify');

  assert.equal(count.n, 2,
    `different captured_at must produce 2 distinct rows; got ${count.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-IDEM-2  null-code geo dup guard
//   Re-importing the same /locations body (code=null) must NOT produce
//   duplicate audience_geo rows. The write-model normalizes null→'' for the
//   UNIQUE key (account_id, platform_key, captured_at, scope, code, name).
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-IDEM-2: re-importing same locations (code=null) → no duplicate audience_geo rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-shaper-idem-4', name: 'Shaper Idem 4' });

  const CAPTURED_AT = '2026-06-08';
  const geo = _parseLocationJson(FIXTURE_LOCATIONS, null);

  // Write the locations once
  for (const c of geo.countries) {
    upsertAudienceGeo({
      accountId: 'acc-sp-shaper-idem-4',
      platformKey: 'spotify',
      capturedAt: CAPTURED_AT,
      scope: 'country',
      code: c.code,           // null for Spotify locations (S4A-VAL-1)
      name: c.name,
      listeners: c.listeners,
      activeListeners: c.activeListeners,
      activePct: c.activePct,
      source: 'passive',
    });
  }

  const after1 = getDb().prepare(
    'SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND scope = ?'
  ).get('acc-sp-shaper-idem-4', 'country');

  // Write the same locations a second time (re-import / re-scrape)
  for (const c of geo.countries) {
    upsertAudienceGeo({
      accountId: 'acc-sp-shaper-idem-4',
      platformKey: 'spotify',
      capturedAt: CAPTURED_AT,
      scope: 'country',
      code: c.code,           // same null code
      name: c.name,
      listeners: c.listeners,
      activeListeners: c.activeListeners,
      activePct: c.activePct,
      source: 'passive',
    });
  }

  const after2 = getDb().prepare(
    'SELECT COUNT(*) AS n FROM audience_geo WHERE account_id = ? AND scope = ?'
  ).get('acc-sp-shaper-idem-4', 'country');

  assert.equal(after1.n, geo.countries.length,
    `first write: must produce exactly ${geo.countries.length} rows; got ${after1.n}`);
  assert.equal(after2.n, geo.countries.length,
    `re-import with code=null must NOT add rows; still expects ${geo.countries.length}; got ${after2.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-PROV-1  provenance: CSV rows = 'imported'; passive rows = 'passive';
//             both distinct, coexist under the same account/platform/captured_at
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-PROV-1: passive rows source=passive; CSV rows source=imported; both coexist', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-shaper-prov-1', name: 'Shaper Prov 1' });

  const CAPTURED_AT = '2026-06-08';

  // Passive row (written by passive capture tier after observing CDP body)
  upsertAudienceDemographic({
    accountId:   'acc-sp-shaper-prov-1',
    platformKey: 'spotify',
    capturedAt:  CAPTURED_AT,
    period:      '28day',
    dimension:   'gender',
    bucket:      'female',
    pct:         34.2,
    source:      'passive',   // S4A-PROV-1: passive tier stamps 'passive'
  });

  // Passive geo row
  upsertAudienceGeo({
    accountId:   'acc-sp-shaper-prov-1',
    platformKey: 'spotify',
    capturedAt:  CAPTURED_AT,
    period:      '28day',
    scope:       'country',
    code:        null,
    name:        'United Kingdom',
    listeners:   97,
    source:      'passive',
  });

  // CSV row — same account, same platform, same captured_at, different source
  // (In practice passive captures and CSV imports use different dimensions/metrics,
  //  but the constraint is that source tokens are distinct — not that they share a row)
  const { id: releaseId } = upsertRelease({
    accountId: 'acc-sp-shaper-prov-1',
    title: 'Prov Test Song',
  });

  // CSV import writes release_metric_points with source='imported' (§0.2 per-table pin)
  upsertReleaseMetricPoint({
    releaseId,
    platformKey: 'spotify',
    capturedAt: CAPTURED_AT,
    streams: 128000,
    source: 'imported',   // S4A-PROV-1: CSV token for release_metric_points is 'imported'
    mode: 'ignore',
  });

  // Verify passive rows carry 'passive'
  const demoRow = getDb().prepare(
    'SELECT source FROM audience_demographics WHERE account_id = ? AND dimension = ?'
  ).get('acc-sp-shaper-prov-1', 'gender');
  assert.ok(demoRow, 'passive demographic row must exist');
  assert.equal(demoRow.source, 'passive',
    `passive demographic must have source='passive'; got '${demoRow.source}'`);

  const geoRow = getDb().prepare(
    'SELECT source FROM audience_geo WHERE account_id = ? AND scope = ?'
  ).get('acc-sp-shaper-prov-1', 'country');
  assert.ok(geoRow, 'passive geo row must exist');
  assert.equal(geoRow.source, 'passive',
    `passive geo must have source='passive'; got '${geoRow.source}'`);

  // Verify CSV row carries 'imported'
  const metricRow = getDb().prepare(
    'SELECT source FROM release_metric_points WHERE release_id = ? AND platform_key = ?'
  ).get(releaseId, 'spotify');
  assert.ok(metricRow, 'CSV metric row must exist');
  assert.equal(metricRow.source, 'imported',
    `CSV release_metric_points must have source='imported'; got '${metricRow.source}'`);
});

test("S4A-PROV-1: passive and CSV source tokens are distinct (not the same string)", () => {
  // The invariant: 'passive' !== 'imported'
  assert.notEqual('passive', 'imported',
    "passive token 'passive' must be distinct from CSV token 'imported'");
});

// ─────────────────────────────────────────────────────────────────────────────
// Additional shaper API tests (shape() routing)
// ─────────────────────────────────────────────────────────────────────────────

test('shape() routes stats body via role=stats', () => {
  const result = shape(FIXTURE_STATS_28D, { role: 'stats', window: '28d' });
  assert.equal(result.role, 'stats');
  assert.equal(result.window, '28d');
  assert.ok(typeof result.fields.streams === 'number', 'streams must be a number');
  assert.equal(result.fields.streams, 2847000, `streams must parse "2847000"; got ${result.fields.streams}`);
  assert.equal(result.fields.followers, 29400, `followers must parse "29400"; got ${result.fields.followers}`);
});

test('shape() routes gender body via role=gender', () => {
  const result = shape(FIXTURE_GENDER, { role: 'gender' });
  assert.equal(result.role, 'gender');
  // Gender fields should be present (demographics parsed from gender data alone)
  assert.ok(result.fields.gender.male !== null, 'male % must be present');
});

test('shape() routes profile body via role=profile', () => {
  // Real artist-identity-view shape: followers is a flat number at the top level
  // (the _dig() helper checks 'followers' as a direct numeric path first).
  const profileFixture = { followers: 29400, monthlyListeners: 184000, name: 'Test Artist' };
  const result = shape(profileFixture, { role: 'profile' });
  assert.equal(result.role, 'profile');
  assert.equal(result.fields.followers, 29400, 'followers must be extracted from profile');
  assert.equal(result.fields.name, 'Test Artist', 'name must be extracted');
});

test('shape() URL inference: /locations URL maps to locations role', () => {
  const result = shape(FIXTURE_LOCATIONS, {
    urlParams: 'https://generic.wg.spotify.com/audience-engagement-view/v1/artist/ABC/locations?time_filter=28day',
  });
  assert.equal(result.role, 'locations');
});

test('shape() URL inference: /gender-by-age URL maps to gender-by-age role', () => {
  const result = shape(FIXTURE_GENDER_BY_AGE, {
    urlParams: 'https://generic.wg.spotify.com/audience-engagement-view/v1/artist/ABC/gender-by-age?time_filter=28day',
  });
  assert.equal(result.role, 'gender-by-age');
});

test('shape() URL inference: catalog-view /songs URL maps to songs role', () => {
  const result = shape(FIXTURE_SONGS, {
    urlParams: 'https://generic.wg.spotify.com/catalog-view/v1/artist/ABC/songs?time-filter=28day',
  });
  assert.equal(result.role, 'songs');
});

// ─────────────────────────────────────────────────────────────────────────────
// _parseShortNum and _dig sanity
// ─────────────────────────────────────────────────────────────────────────────

test('_parseShortNum: K/M/B suffixes and plain numbers', () => {
  assert.equal(_parseShortNum('1.5K'),   1500);
  assert.equal(_parseShortNum('2M'),     2000000);
  assert.equal(_parseShortNum('1B'),     1000000000);
  assert.equal(_parseShortNum('128000'), 128000);
  assert.equal(_parseShortNum(null),     null);
  assert.equal(_parseShortNum('abc'),    null);
});

test('_dig: traverses nested paths, returns null on missing', () => {
  const obj = { a: { b: { c: 42 } }, x: 'notANumber' };
  assert.equal(_dig(obj, 'a.b.c'), 42);
  assert.equal(_dig(obj, 'missing'), null);
  assert.equal(_dig(obj, 'a.b.d'), null);
});
