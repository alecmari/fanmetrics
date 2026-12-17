/**
 * tests/shaper-spotify.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * WU-A5 / PARITY-CRITERIA §9 (Spotify S4A) — shaper-layer parity tests.
 *
 * Covers:
 *   S4A-VAL-3: demographics are percentages (0–100, 1-decimal precision).
 *     Raw listener counts from the audience-engagement-view/v1 /gender +
 *     /gender-by-age CDP bodies are divided by their totals and rounded to
 *     1 decimal place.  Values MUST be 0–100, never raw counts.
 *
 *   DB-level idempotency (S4A-IDEM-2 analogue for demographics):
 *     Writing the same demographics capture twice to audience_demographics
 *     (via upsertAudienceDemographic) produces exactly 1 row per bucket,
 *     not duplicates.  ON CONFLICT(account_id, platform_key, captured_at,
 *     dimension, bucket) DO UPDATE semantics verified against a live SQLite.
 * ─────────────────────────────────────────────────────────────────────────────
 * No live platform / network / browser calls.  Fixture data only.
 * Runs with: ALLOW_LEGACY_COLLECTION=1 node --test tests/shaper-spotify.test.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// ---------------------------------------------------------------------------
// Minimal browser-API stubs required by spotify.js (runs in a browser context)
// The module installs a fetch/XHR interceptor at import time; we stub the
// globals before importing so the interceptor has something to patch.
// ---------------------------------------------------------------------------

function installBrowserStubs() {
  // XMLHttpRequest stub — must be on window (the module references window.XMLHttpRequest)
  function MockXHR() {
    this._listeners = {};
    this._headers   = {};
  }
  MockXHR.prototype.open             = function() {};
  MockXHR.prototype.setRequestHeader = function() {};
  MockXHR.prototype.send             = function() {};
  MockXHR.prototype.addEventListener = function(ev, fn) {
    this._listeners[ev] = fn;
  };

  // Stub fetch — the interceptor wraps window.fetch (must be on the window object)
  const stubFetch = async () => ({ ok: false, status: 0, json: async () => null });

  // Build the window stub including XMLHttpRequest and fetch (the interceptor
  // patches both window.fetch and window.XMLHttpRequest at module-load time).
  globalThis.window = {
    location: {
      pathname: '/c/artist/test-artist-id',
      hostname: 'artists.spotify.com',
      href:     'https://artists.spotify.com/c/artist/test-artist-id',
    },
    addEventListener:    () => {},
    removeEventListener: () => {},
    postMessage:         () => {},
    fetch:               stubFetch,
    XMLHttpRequest:      MockXHR,
  };

  // Also expose at globalThis level for any code that reads the global directly.
  globalThis.XMLHttpRequest = MockXHR;
  globalThis.fetch          = stubFetch;
  globalThis.document = { querySelectorAll: () => [] };
}

installBrowserStubs();

// Import the relocated pure-parser module (CJS, no browser deps required).
// _parseDemographicsJson was extracted from extension/collectors/spotify.js
// into electron/capture/shapers/spotify-parsers.js when the extension was
// decommissioned.
const PARSERS_URL = new URL(
  '../electron/capture/shapers/spotify-parsers.js',
  import.meta.url,
).href;

// eslint-disable-next-line prefer-const
let _parseDemographicsJson;

before(async () => {
  const mod = await import(PARSERS_URL);
  _parseDemographicsJson = mod._parseDemographicsJson;
});

// ---------------------------------------------------------------------------
// S4A-VAL-2 — geo.cities[].country is ISO-2 in audience_geo.code
//
// The Spotify top-cities endpoint (audience-engagement-view/v1/artist/<id>/top-cities)
// returns geography[]{name, region, country: 'GB'}.  _parseLocationJson maps
// c.country into city.country.  The CityGeo contract (contract.js §CityGeo) uses
// `country` (NOT `code`) for the ISO-2.  sync-import geoRows() must map
// city.country → row.code so it lands in audience_geo.code.
// ---------------------------------------------------------------------------

describe('S4A-VAL-2: geo.cities[].country (ISO-2) preserved in audience_geo.code', () => {
  const _require2 = createRequire(import.meta.url);
  const TEST_BASE_V2 = fs.mkdtempSync(path.join(os.tmpdir(), 'shaper-s4a-val2-'));

  // Top-cities geo fixture: city objects use `country` field (ISO-2), NOT `code`.
  // This mirrors exactly what _parseLocationJson emits from the top-cities CDP body.
  const GEO_FIXTURE = {
    countries: [
      // Spotify locations endpoint has no ISO code at country level (S4A-VAL-1)
      { code: null, name: 'United Kingdom', listeners: 168, activeListeners: 113, activePct: 67.3 },
      { code: null, name: 'United States',  listeners: 1252, activeListeners: 784, activePct: 62.6 },
      { code: null, name: 'Germany',        listeners: 89,  activeListeners: 61,  activePct: 68.5 },
    ],
    cities: [
      { name: 'London',   region: 'ENG', country: 'GB', listeners: 54 },
      { name: 'New York', region: 'NY',  country: 'US', listeners: 48 },
      { name: 'Berlin',   region: null,  country: 'DE', listeners: 31 },
    ],
  };

  function makePayload(capturedAt) {
    return {
      kind:        'streaming',
      platform:    'spotify',
      artistRef:   { id: 'test-s4a-val2', name: 'Test S4A Val2 Artist' },
      capturedAt,
      period:      { label: 'last_28_days' },
      account:     { followers: 5000, monthlyListeners: 8000, saves: 200, playlistAdds: 100 },
      demographics: {
        gender: { male: 60, female: 35, nonBinary: 3, unspecified: 2 },
        age:    { '<18': 5, '18-24': 25, '25-34': 40, '35-44': 15, '45-54': 10, '55-64': 4, '65+': 1 },
      },
      geo:      GEO_FIXTURE,
      releases: [{ title: 'Test Track', isrc: null, allTimeStreams: 1000, last7dStreams: 200, signals: {} }],
      sources:  { playlists: [], streamSources: [] },
    };
  }

  before(() => {
    const { bootstrap, closeDatabase } = _require2('../electron/v2/db/index');
    closeDatabase();
    bootstrap(path.join(TEST_BASE_V2, 'val2.sqlite'));
    const { upsertAccount } = _require2('../electron/v2/write-models/accounts');
    upsertAccount({ id: 'acc-val2-rt',   name: 'Test S4A Val2 Artist' }); // attribution guard: match payload artistRef
    upsertAccount({ id: 'acc-val2-idem', name: 'Test S4A Val2 Artist' }); // attribution guard
    upsertAccount({ id: 'acc-val1-comp', name: 'S4A Val1 Companion Artist' });
  });

  after(() => {
    const { closeDatabase } = _require2('../electron/v2/db/index');
    closeDatabase();
    try { fs.rmSync(TEST_BASE_V2, { recursive: true, force: true }); } catch (_) {}
  });

  it('geoRows unit: city.country (ISO-2) mapped to row.code', () => {
    const { __test } = _require2('../electron/sync-import');
    const { geoRows } = __test;

    const rows = geoRows(GEO_FIXTURE);
    const cityRows = rows.filter(r => r.scope === 'city');
    assert.strictEqual(cityRows.length, 3, 'expected 3 city rows from geo fixture');

    const london = cityRows.find(r => r.name === 'London');
    assert.ok(london, 'London city row present');
    assert.strictEqual(london.code, 'GB',
      `London city row must carry ISO-2 'GB' in .code; got ${JSON.stringify(london.code)}`);

    const nyc = cityRows.find(r => r.name === 'New York');
    assert.ok(nyc, 'New York city row present');
    assert.strictEqual(nyc.code, 'US',
      `New York city row must carry ISO-2 'US' in .code; got ${JSON.stringify(nyc.code)}`);

    const berlin = cityRows.find(r => r.name === 'Berlin');
    assert.ok(berlin, 'Berlin city row present');
    assert.strictEqual(berlin.code, 'DE',
      `Berlin city row must carry ISO-2 'DE' in .code; got ${JSON.stringify(berlin.code)}`);
  });

  it('DB round-trip: audience_geo.code = ISO-2 for scope=city rows after commitSyncImport', () => {
    const { buildSyncPreview, commitSyncImport } = _require2('../electron/sync-import');
    const { getDb } = _require2('../electron/v2/db/index');

    const payload = makePayload('2026-06-11');
    const prev = buildSyncPreview('acc-val2-rt', payload);
    assert.ok(prev.ok, `buildSyncPreview must succeed: ${prev.error}`);
    assert.ok(prev.token, 'token issued');

    const res = commitSyncImport('acc-val2-rt', prev.token);
    assert.ok(res.ok, `commitSyncImport must succeed: ${JSON.stringify(res.errors)}`);

    const cityGeoRows = getDb()
      .prepare(`
        SELECT name, code, region, scope
        FROM   audience_geo
        WHERE  account_id = ? AND scope = 'city'
        ORDER BY name
      `)
      .all('acc-val2-rt');

    assert.strictEqual(cityGeoRows.length, 3,
      `expected 3 city rows in audience_geo; got ${cityGeoRows.length}`);

    const london = cityGeoRows.find(r => r.name === 'London');
    assert.ok(london, 'London row present in audience_geo');
    assert.strictEqual(london.code, 'GB',
      `audience_geo.code for London must be ISO-2 'GB'; got ${JSON.stringify(london.code)}`);
    assert.strictEqual(london.region, 'ENG', 'London region preserved');

    const nyc = cityGeoRows.find(r => r.name === 'New York');
    assert.ok(nyc, 'New York row present');
    assert.strictEqual(nyc.code, 'US',
      `audience_geo.code for New York must be ISO-2 'US'; got ${JSON.stringify(nyc.code)}`);

    const berlin = cityGeoRows.find(r => r.name === 'Berlin');
    assert.ok(berlin, 'Berlin row present');
    assert.strictEqual(berlin.code, 'DE',
      `audience_geo.code for Berlin must be ISO-2 'DE'; got ${JSON.stringify(berlin.code)}`);
  });

  it('DB idempotency: upsertAudienceGeo twice same key → exactly 1 city row (DO UPDATE, ISO-2 preserved)', () => {
    // Test the ON CONFLICT DO UPDATE constraint directly — the canonical way to verify
    // DB-level idempotency without triggering the file-hash guard in buildSyncPreview.
    const { upsertAudienceGeo } = _require2('../electron/v2/write-models/audience');
    const { getDb } = _require2('../electron/v2/db/index');

    const CAPTURED_AT = '2026-06-11T00:00:00.000Z';

    const GEO_CITIES = [
      { name: 'London',   region: 'ENG', country: 'GB', listeners: 54 },
      { name: 'New York', region: 'NY',  country: 'US', listeners: 48 },
      { name: 'Berlin',   region: null,  country: 'DE', listeners: 31 },
    ];

    // First write — each city row uses country field as code (S4A-VAL-2 mapping).
    for (const c of GEO_CITIES) {
      upsertAudienceGeo({
        accountId:   'acc-val2-idem',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        scope:       'city',
        code:        c.country,   // city.country → code (the S4A-VAL-2 mapping)
        name:        c.name,
        region:      c.region,
        listeners:   c.listeners,
        source:      'passive',
      });
    }

    const after1 = getDb()
      .prepare("SELECT COUNT(*) AS n FROM audience_geo WHERE account_id=? AND scope='city'")
      .get('acc-val2-idem');
    assert.strictEqual(after1.n, 3,
      `after first write: expected 3 city rows; got ${after1.n}`);

    // Second write — identical key (account_id, platform_key, captured_at, scope, code, name).
    // ON CONFLICT DO UPDATE must fire, not INSERT a second row.
    for (const c of GEO_CITIES) {
      upsertAudienceGeo({
        accountId:   'acc-val2-idem',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        scope:       'city',
        code:        c.country,
        name:        c.name,
        region:      c.region,
        listeners:   c.listeners,
        source:      'passive',
      });
    }

    const after2 = getDb()
      .prepare("SELECT COUNT(*) AS n FROM audience_geo WHERE account_id=? AND scope='city'")
      .get('acc-val2-idem');
    assert.strictEqual(after2.n, 3,
      `after second upsert same key: must still have exactly 3 city rows (DO UPDATE); got ${after2.n}`);

    // ISO-2 code must survive the DO UPDATE round-trip.
    const londonRow = getDb()
      .prepare("SELECT code FROM audience_geo WHERE account_id=? AND name='London' AND scope='city'")
      .get('acc-val2-idem');
    assert.ok(londonRow, 'London row still present after idempotent second write');
    assert.strictEqual(londonRow.code, 'GB',
      `London code must still be 'GB' after idempotent re-write; got ${JSON.stringify(londonRow.code)}`);
  });

  it('S4A-VAL-1 companion: country rows have null/empty code; null-code dup guard prevents duplicates', () => {
    // S4A-VAL-1: Spotify locations endpoint gives country name only, no ISO code.
    // upsertAudienceGeo normalizes null → '' so the UNIQUE key engages.
    // Writing the same country rows twice must not produce duplicates.
    const { upsertAudienceGeo } = _require2('../electron/v2/write-models/audience');
    const { getDb } = _require2('../electron/v2/db/index');

    const CAPTURED_AT = '2026-06-11T00:00:00.000Z';
    const COUNTRIES = [
      { name: 'United Kingdom', listeners: 168 },
      { name: 'United States',  listeners: 1252 },
      { name: 'Germany',        listeners: 89 },
    ];

    // First write — code is null (no ISO code from Spotify locations).
    for (const c of COUNTRIES) {
      upsertAudienceGeo({
        accountId:   'acc-val1-comp',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        scope:       'country',
        code:        null,        // S4A-VAL-1: no ISO code
        name:        c.name,
        listeners:   c.listeners,
        source:      'passive',
      });
    }

    const countryRows = getDb()
      .prepare("SELECT name, code FROM audience_geo WHERE account_id=? AND scope='country' ORDER BY name")
      .all('acc-val1-comp');
    assert.strictEqual(countryRows.length, 3, 'expected 3 country rows after first write');
    for (const r of countryRows) {
      const absent = r.code === null || r.code === '';
      assert.ok(absent,
        `country '${r.name}' must have no ISO code (null or ''); got ${JSON.stringify(r.code)}`);
    }

    // Second write — same window, same rows: dup guard must keep 3 rows (not 6).
    for (const c of COUNTRIES) {
      upsertAudienceGeo({
        accountId:   'acc-val1-comp',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        scope:       'country',
        code:        null,
        name:        c.name,
        listeners:   c.listeners,
        source:      'passive',
      });
    }

    const after2 = getDb()
      .prepare("SELECT COUNT(*) AS n FROM audience_geo WHERE account_id=? AND scope='country'")
      .get('acc-val1-comp');
    assert.strictEqual(after2.n, 3,
      `null-code dup guard: second write must not add country rows; got ${after2.n}`);
  });
});

// ---------------------------------------------------------------------------
// S4A-VAL-3 — demographics values are PERCENTAGES (0–100, 1-decimal)
// ---------------------------------------------------------------------------

describe('S4A-VAL-3: demographics are percentages (0–100, 1-decimal)', () => {

  it('gender raw counts → values 0–100 rounded to 1 decimal', () => {
    // Fixture: audience-engagement-view/v1 /gender shape.
    // Raw listener counts (NOT percentages) — this is what the CDP body returns.
    // male=500, female=400, nonbinary=50, unknown=50 → total=1000
    const genderFixture = {
      male:      '500',
      female:    '400',
      nonbinary: '50',
      unknown:   '50',
    };

    const result = _parseDemographicsJson(genderFixture, null);
    const g = result.gender;

    // All values must be in range [0, 100]
    assert.ok(g.male      >= 0 && g.male      <= 100, `male must be 0–100, got ${g.male}`);
    assert.ok(g.female    >= 0 && g.female    <= 100, `female must be 0–100, got ${g.female}`);
    assert.ok(g.nonBinary >= 0 && g.nonBinary <= 100, `nonBinary must be 0–100, got ${g.nonBinary}`);
    assert.ok(g.unspecified >= 0 && g.unspecified <= 100, `unspecified must be 0–100, got ${g.unspecified}`);

    // Expected: 500/1000*100 = 50.0, 400/1000*100 = 40.0, 50/1000*100 = 5.0
    assert.strictEqual(g.male,        50.0, `male: expected 50.0, got ${g.male}`);
    assert.strictEqual(g.female,      40.0, `female: expected 40.0, got ${g.female}`);
    assert.strictEqual(g.nonBinary,    5.0, `nonBinary: expected 5.0, got ${g.nonBinary}`);
    assert.strictEqual(g.unspecified,  5.0, `unspecified: expected 5.0, got ${g.unspecified}`);
  });

  it('gender percentages are 1-decimal precision (no more than 1 decimal place)', () => {
    // Fixture: uneven split → fractional percentages; each must have ≤1 decimal digit
    // 337 + 600 + 45 + 18 = 1000 total
    const genderFixture = {
      male:      '337',
      female:    '600',
      nonbinary: '45',
      unknown:   '18',
    };

    const result = _parseDemographicsJson(genderFixture, null);
    const g = result.gender;

    for (const [key, val] of Object.entries(g)) {
      if (val === null) continue;
      // Verify ≤1 decimal place: multiply by 10 and check it's an integer
      const decimalPlaces = val.toString().includes('.')
        ? val.toString().split('.')[1].length
        : 0;
      assert.ok(
        decimalPlaces <= 1,
        `gender.${key} has ${decimalPlaces} decimal places (expected ≤1), value=${val}`,
      );
    }
  });

  it('gender values sum to ~100 (float rounding tolerance ±0.5)', () => {
    const genderFixture = {
      male:      '600',
      female:    '300',
      nonbinary: '70',
      unknown:   '30',
    };

    const result = _parseDemographicsJson(genderFixture, null);
    const g = result.gender;
    const sum = (g.male ?? 0) + (g.female ?? 0) + (g.nonBinary ?? 0) + (g.unspecified ?? 0);
    assert.ok(
      Math.abs(sum - 100) <= 0.5,
      `gender percentages should sum to ~100 (got ${sum})`,
    );
  });

  it('age band raw counts → percentages (0–100, 1-decimal)', () => {
    // Fixture: audience-engagement-view/v1 /gender-by-age shape.
    // Raw listener counts per age band.
    // 100+300+250+150+100+60+40 = 1000 total
    const genderByAgeFixture = {
      age_0_17:  '100',
      age_18_24: '300',
      age_25_34: '250',
      age_35_44: '150',
      age_45_54: '100',
      age_55_64: '60',
      age_65:    '40',
    };

    const result = _parseDemographicsJson(null, genderByAgeFixture);
    const a = result.age;

    // All values must be in range [0, 100]
    for (const [band, val] of Object.entries(a)) {
      if (val === null) continue;
      assert.ok(
        val >= 0 && val <= 100,
        `age[${band}] must be 0–100, got ${val}`,
      );
    }

    // Expected percentages (1000 total)
    assert.strictEqual(a['<18'],   10.0, `age['<18']: expected 10.0, got ${a['<18']}`);
    assert.strictEqual(a['18-24'], 30.0, `age['18-24']: expected 30.0, got ${a['18-24']}`);
    assert.strictEqual(a['25-34'], 25.0, `age['25-34']: expected 25.0, got ${a['25-34']}`);
    assert.strictEqual(a['35-44'], 15.0, `age['35-44']: expected 15.0, got ${a['35-44']}`);
    assert.strictEqual(a['45-54'], 10.0, `age['45-54']: expected 10.0, got ${a['45-54']}`);
    assert.strictEqual(a['55-64'],  6.0, `age['55-64']: expected 6.0, got ${a['55-64']}`);
    assert.strictEqual(a['65+'],    4.0, `age['65+']: expected 4.0, got ${a['65+']}`);
  });

  it('age percentages are 1-decimal precision', () => {
    // Uneven counts to produce fractional percentages
    // 33+97+200+150+300+170+50 = 1000 total
    const genderByAgeFixture = {
      age_0_17:  '33',
      age_18_24: '97',
      age_25_34: '200',
      age_35_44: '150',
      age_45_54: '300',
      age_55_64: '170',
      age_65:    '50',
    };

    const result = _parseDemographicsJson(null, genderByAgeFixture);
    const a = result.age;

    for (const [band, val] of Object.entries(a)) {
      if (val === null) continue;
      const decimalPlaces = val.toString().includes('.')
        ? val.toString().split('.')[1].length
        : 0;
      assert.ok(
        decimalPlaces <= 1,
        `age[${band}] has ${decimalPlaces} decimal places (expected ≤1), value=${val}`,
      );
    }
  });

  it('all-zero total → all null (no division by zero)', () => {
    const genderFixture = {
      male:      '0',
      female:    '0',
      nonbinary: '0',
      unknown:   '0',
    };

    // Should not throw; all values remain null because gTotal === 0
    const result = _parseDemographicsJson(genderFixture, null);
    const g = result.gender;

    // When total is 0, all values remain null (no fabrication)
    assert.strictEqual(g.male,        null, 'male should be null when total is 0');
    assert.strictEqual(g.female,      null, 'female should be null when total is 0');
    assert.strictEqual(g.nonBinary,   null, 'nonBinary should be null when total is 0');
    assert.strictEqual(g.unspecified, null, 'unspecified should be null when total is 0');
  });

  it('null genderData returns null gender object with null fields', () => {
    const result = _parseDemographicsJson(null, null);
    assert.strictEqual(result.gender.male,        null);
    assert.strictEqual(result.gender.female,      null);
    assert.strictEqual(result.gender.nonBinary,   null);
    assert.strictEqual(result.gender.unspecified, null);
  });

  it('real-world-like values: 1128 male, 892 female, 12 nonbinary, 8 unknown = 2040 total', () => {
    // Live-capture style fixture.  1128+892+12+8 = 2040.
    const genderFixture = {
      male:      '1128',
      female:    '892',
      nonbinary: '12',
      unknown:   '8',
    };

    const result = _parseDemographicsJson(genderFixture, null);
    const g = result.gender;

    // Must be percentages, not raw counts
    assert.ok(g.male   < 100, `male must be < 100 (percentage), not raw count (1128), got ${g.male}`);
    assert.ok(g.female < 100, `female must be < 100 (percentage), not raw count (892), got ${g.female}`);

    // Expected: 1128/2040*100 ≈ 55.3%, 892/2040*100 ≈ 43.7%, 12/2040*100 ≈ 0.6%, 8/2040*100 ≈ 0.4%
    assert.strictEqual(g.male,        Math.round((1128 / 2040) * 1000) / 10);
    assert.strictEqual(g.female,      Math.round((892  / 2040) * 1000) / 10);
    assert.strictEqual(g.nonBinary,   Math.round((12   / 2040) * 1000) / 10);
    assert.strictEqual(g.unspecified, Math.round((8    / 2040) * 1000) / 10);
  });
});

// ---------------------------------------------------------------------------
// DB-level idempotency — writing the same demographics twice produces 1 row
// per bucket (ON CONFLICT DO UPDATE semantics, no duplicates).
// ---------------------------------------------------------------------------

describe('S4A-IDEM (demographics): double-write to audience_demographics → 1 row per bucket', () => {
  const _require = createRequire(import.meta.url);
  const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'shaper-spotify-'));

  before(() => {
    // Bootstrap a fresh SQLite database for the idempotency tests.
    const { bootstrap } = _require('../electron/v2/db/index');
    const { closeDatabase } = _require('../electron/v2/db/index');
    closeDatabase();
    const dbPath = path.join(TEST_BASE, `shaper-spotify-idem-${Date.now()}.sqlite`);
    bootstrap(dbPath);

    // Seed an account row (FK required by audience_demographics).
    const { upsertAccount } = _require('../electron/v2/write-models/accounts');
    upsertAccount({ id: 'acc-s4a-demo', name: 'Test Spotify S4A Artist' });
  });

  after(() => {
    const { closeDatabase } = _require('../electron/v2/db/index');
    closeDatabase();
  });

  it('writing demographics for same (account, platform, capturedAt, dimension, bucket) twice → 1 row', () => {
    const { upsertAudienceDemographic } = _require('../electron/v2/write-models/audience');
    const { getDb } = _require('../electron/v2/db/index');

    const CAPTURED_AT = '2026-06-11T00:00:00.000Z';

    // First write
    upsertAudienceDemographic({
      accountId:   'acc-s4a-demo',
      platformKey: 'spotify',
      capturedAt:  CAPTURED_AT,
      dimension:   'gender',
      bucket:      'male',
      pct:         55.3,
      source:      'passive',
    });

    const db = getDb();
    const afterFirst = db.prepare(`
      SELECT COUNT(*) as cnt
        FROM audience_demographics
       WHERE account_id = ? AND platform_key = ? AND captured_at = ?
         AND dimension = 'gender' AND bucket = 'male'
    `).get('acc-s4a-demo', 'spotify', CAPTURED_AT);

    assert.strictEqual(afterFirst.cnt, 1, 'first write must produce exactly 1 row');

    // Second write — same identity key, updated pct (simulate a re-capture)
    upsertAudienceDemographic({
      accountId:   'acc-s4a-demo',
      platformKey: 'spotify',
      capturedAt:  CAPTURED_AT,
      dimension:   'gender',
      bucket:      'male',
      pct:         56.1,   // updated value
      source:      'passive',
    });

    const afterSecond = db.prepare(`
      SELECT COUNT(*) as cnt, pct
        FROM audience_demographics
       WHERE account_id = ? AND platform_key = ? AND captured_at = ?
         AND dimension = 'gender' AND bucket = 'male'
    `).get('acc-s4a-demo', 'spotify', CAPTURED_AT);

    // Still exactly 1 row (DO UPDATE, not a new INSERT)
    assert.strictEqual(
      afterSecond.cnt, 1,
      'double-write must NOT create a duplicate row (ON CONFLICT DO UPDATE)',
    );
    // Value was updated to the latest write
    assert.strictEqual(
      afterSecond.pct, 56.1,
      'DO UPDATE must overwrite pct with the latest value (56.1)',
    );
  });

  it('four gender buckets written twice each → exactly 4 rows total', () => {
    const { upsertAudienceDemographic } = _require('../electron/v2/write-models/audience');
    const { getDb } = _require('../electron/v2/db/index');

    const CAPTURED_AT = '2026-06-11T01:00:00.000Z';

    // Gender fixture: raw counts → percentages (S4A-VAL-3)
    const genderFixture = { male: '500', female: '400', nonbinary: '50', unknown: '50' };
    const total = Object.values(genderFixture).reduce((s, v) => s + parseFloat(v), 0);
    const buckets = [
      { bucket: 'male',        pct: Math.round((500 / total) * 1000) / 10 },
      { bucket: 'female',      pct: Math.round((400 / total) * 1000) / 10 },
      { bucket: 'non_binary',  pct: Math.round((50  / total) * 1000) / 10 },
      { bucket: 'unspecified', pct: Math.round((50  / total) * 1000) / 10 },
    ];

    // Write FIRST time
    for (const { bucket, pct } of buckets) {
      upsertAudienceDemographic({
        accountId:   'acc-s4a-demo',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        dimension:   'gender',
        bucket,
        pct,
        source:      'passive',
      });
    }

    // Write SECOND time (idempotent re-capture)
    for (const { bucket, pct } of buckets) {
      upsertAudienceDemographic({
        accountId:   'acc-s4a-demo',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        dimension:   'gender',
        bucket,
        pct,
        source:      'passive',
      });
    }

    const db = getDb();
    const { cnt } = db.prepare(`
      SELECT COUNT(*) as cnt
        FROM audience_demographics
       WHERE account_id = ? AND platform_key = ? AND captured_at = ?
         AND dimension = 'gender'
    `).get('acc-s4a-demo', 'spotify', CAPTURED_AT);

    assert.strictEqual(
      cnt,
      buckets.length,
      `expected ${buckets.length} rows for 4 gender buckets after double-write, got ${cnt}`,
    );
  });

  it('pct values stored in DB are in 0–100 range (not raw counts)', () => {
    const { upsertAudienceDemographic } = _require('../electron/v2/write-models/audience');
    const { getDb } = _require('../electron/v2/db/index');

    const CAPTURED_AT = '2026-06-11T02:00:00.000Z';

    // S4A-VAL-3: percentages derived from raw counts, stored in DB.
    // raw: male=1128, female=892, nonbinary=12, unknown=8 → total=2040
    const rawCounts = { male: 1128, female: 892, nonbinary: 12, unknown: 8 };
    const total = Object.values(rawCounts).reduce((s, v) => s + v, 0);

    for (const [bucket, count] of Object.entries(rawCounts)) {
      const pct = Math.round((count / total) * 1000) / 10;
      upsertAudienceDemographic({
        accountId:   'acc-s4a-demo',
        platformKey: 'spotify',
        capturedAt:  CAPTURED_AT,
        dimension:   'gender',
        bucket,
        pct,
        source:      'passive',
      });
    }

    const db = getDb();
    const rows = db.prepare(`
      SELECT bucket, pct
        FROM audience_demographics
       WHERE account_id = ? AND platform_key = ? AND captured_at = ?
         AND dimension = 'gender'
       ORDER BY bucket
    `).all('acc-s4a-demo', 'spotify', CAPTURED_AT);

    for (const row of rows) {
      assert.ok(
        row.pct >= 0 && row.pct <= 100,
        `DB row pct for bucket '${row.bucket}' must be 0–100 (percentage), got ${row.pct}`,
      );
      // Sanity: must NOT be a raw listener count (all raw counts > 100)
      assert.ok(
        row.pct <= 100,
        `DB pct must not be a raw count (${rawCounts[row.bucket] ?? '?'}), got ${row.pct}`,
      );
    }
  });
});
