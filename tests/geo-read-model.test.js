'use strict';

// Tests for _buildGeo changes in discography-read-model.js:
//   1. Pandora ZIP3 rows (name starts 'ZIP3-') are filtered from countries.
//   2. All countries are returned (no 8-row cap).
//   3. All cities are returned (no 6-row cap).
//   4. City rows carry no country-code linkage (code is null in schema).
//
// NOTE (Fix 10): geo is no longer computed on the single-release path.
// Tests access geo via a group release (loadReleaseDetail on a group parent id
// routes to _loadGroupReleaseDetail which still calls _buildGeo).

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-read-model-'));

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
const { loadReleaseDetail }                = require('../electron/v2/read-models/discography-read-model');
const { upsertAudienceGeo }                = require('../electron/v2/write-models/audience');
const { upsertReleaseMetricPoint }         = require('../electron/v2/write-models/releases');
const { createReleaseGroup }               = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `geo-rm-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1  = 'aaaaaaaa-0000-0000-0000-000000000gg1';
const R1  = 'rrrrrrrr-0000-0000-0000-000000000gg1';
const R2  = 'rrrrrrrr-0000-0000-0000-000000000gg2'; // second member (groups need ≥2)

function seedAccount(db) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'GeoArtist', null, NOW, NOW);
}

function seedRelease(db) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(R1, A1, 'Geo Test Single', 'single', '2026-01-01', 'title:R1', NOW, NOW);
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(R2, A1, 'Geo Test Single 2', 'single', '2026-01-02', 'title:R2', NOW, NOW);
}

// Create a group release wrapping R1+R2 so we route through _loadGroupReleaseDetail
// (which still calls _buildGeo — Fix 10 only dropped geo from single-release path).
// Groups require ≥2 distinct members.
function seedGroup() {
  const result = createReleaseGroup({
    accountId: A1,
    title: 'Geo Test Album',
    releaseType: 'album',
    memberReleaseIds: [R1, R2],
  });
  if (!result || result.ok === false) throw new Error('createReleaseGroup failed: ' + JSON.stringify(result));
  return result.id;
}

function seedGeoCountry(name, listeners, platform = 'spotify') {
  upsertAudienceGeo({
    accountId:   A1,
    platformKey: platform,
    capturedAt:  NOW,
    scope:       'country',
    name,
    listeners,
  });
}

function seedGeoCity(name, region, listeners) {
  upsertAudienceGeo({
    accountId:   A1,
    platformKey: 'spotify',
    capturedAt:  NOW,
    scope:       'city',
    name,
    region:      region || null,
    listeners,
  });
}

// ── Test 1: Pandora ZIP3 rows are filtered ────────────────────────────────────
test('_buildGeo: Pandora ZIP3-* country rows are excluded from the countries list', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db);
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: NOW, streams: 100 });
  const groupId = seedGroup();

  // Real Pandora ZIP3 row (name matches /^ZIP3-/).
  seedGeoCountry('ZIP3-660', 10,  'pandora');
  seedGeoCountry('ZIP3-701', 5,   'pandora');
  // A real Pandora country row (should not be filtered — Pandora reports 'United States').
  // Note: real Pandora only reports US-level. This is a hypothetical but the filter
  // should pass it through (only ZIP3-* is excluded).
  seedGeoCountry('United States', 200, 'pandora');
  // Spotify country (control — should always appear).
  seedGeoCountry('Germany', 50, 'spotify');

  const detail = loadReleaseDetail(A1, groupId);
  assert.ok(detail.geo, 'geo should be present via group release path');
  const geoCountries = detail.geo.countries;

  const names = geoCountries.map((c) => c.name);
  assert.ok(!names.some((n) => /^ZIP3-/.test(n)), 'no ZIP3-* names should appear in countries');
  assert.ok(names.includes('United States'), '"United States" should pass through');
  assert.ok(names.includes('Germany'), '"Germany" should pass through');
});

// ── Test 2: All countries returned (no 8-row cap) ────────────────────────────
test('_buildGeo: all countries are returned, not capped at 8', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db);
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: NOW, streams: 100 });
  const groupId = seedGroup();

  // Seed 15 countries.
  const countryNames = [
    'United States', 'United Kingdom', 'Canada', 'Australia', 'Germany',
    'France', 'Brazil', 'Mexico', 'Spain', 'Italy',
    'Netherlands', 'Sweden', 'Norway', 'Poland', 'Japan',
  ];
  for (let i = 0; i < countryNames.length; i++) {
    seedGeoCountry(countryNames[i], 100 - i);
  }

  const detail = loadReleaseDetail(A1, groupId);
  assert.ok(detail.geo, 'geo should be present');
  assert.equal(detail.geo.countries.length, countryNames.length,
    `all ${countryNames.length} countries should be returned (no 8-row cap)`);
});

// ── Test 3: All cities returned (no 6-row cap) ────────────────────────────────
test('_buildGeo: all cities are returned, not capped at 6', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db);
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: NOW, streams: 100 });
  const groupId = seedGroup();

  // Seed a country too (geo only returns non-null when there are rows).
  seedGeoCountry('United States', 1000);

  // Seed 12 cities.
  const cityNames = [
    'New York', 'London', 'Tokyo', 'Paris', 'Sydney',
    'Toronto', 'Seoul', 'Berlin', 'Chicago', 'Singapore',
    'Melbourne', 'Amsterdam',
  ];
  for (let i = 0; i < cityNames.length; i++) {
    seedGeoCity(cityNames[i], 'XX', 100 - i);
  }

  const detail = loadReleaseDetail(A1, groupId);
  assert.ok(detail.geo, 'geo should be present');
  assert.equal(detail.geo.cities.length, cityNames.length,
    `all ${cityNames.length} cities should be returned (no 6-row cap)`);
});

// ── Test 4: ZIP3 filter doesn't affect country count for other platforms ───────
test('_buildGeo: ZIP3 filtering is platform-agnostic (only name pattern matters)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db);
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: NOW, streams: 100 });
  const groupId = seedGroup();

  // A hypothetical non-pandora row with a ZIP3 name (edge case: filter by name only).
  // This should also be excluded — the filter is on the name pattern, not the platform.
  upsertAudienceGeo({
    accountId:   A1,
    platformKey: 'amazon',
    capturedAt:  NOW,
    scope:       'country',
    name:        'ZIP3-999',
    listeners:   5,
  });
  // Normal rows.
  seedGeoCountry('United States', 100, 'spotify');
  seedGeoCountry('Germany',       50,  'spotify');

  const detail = loadReleaseDetail(A1, groupId);
  const names = detail.geo.countries.map((c) => c.name);
  assert.ok(!names.includes('ZIP3-999'), 'ZIP3-999 should be filtered regardless of platform');
  assert.equal(names.length, 2, 'only US and Germany should appear');
});

// ── Test 5: Backward compatibility — geo null when no rows ─────────────────────
test('_buildGeo: returns null geo when no audience_geo rows exist', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db);
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: NOW, streams: 100 });
  const groupId = seedGroup();

  const detail = loadReleaseDetail(A1, groupId);
  assert.equal(detail.geo, null, 'geo should be null with no audience_geo rows');
});

// ── Test 6: Countries sorted by listeners descending ──────────────────────────
test('_buildGeo: countries sorted by listeners descending', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db);
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: NOW, streams: 100 });
  const groupId = seedGroup();

  seedGeoCountry('Germany',       50);
  seedGeoCountry('United States', 1000);
  seedGeoCountry('France',        200);

  const detail = loadReleaseDetail(A1, groupId);
  const names = detail.geo.countries.map((c) => c.name);
  assert.equal(names[0], 'United States', 'US (1000) should be first');
  assert.equal(names[1], 'France',        'France (200) should be second');
  assert.equal(names[2], 'Germany',       'Germany (50) should be third');
});
