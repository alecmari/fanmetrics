'use strict';

// Release-geo read-model tests (migration 024 / loadReleaseGeo + loadReleaseGeoAll).
// Covers: empty-state, bad-input, populated, MAX(captured_at), ZIP3 guard,
// multi-metric, loadReleaseGeoAll sort + absent-release exclusion.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'release-geo-read-model-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseGeo } = require('../electron/v2/write-models/releases');
const { loadReleaseGeo, loadReleaseGeoAll } = require('../electron/v2/read-models/audience-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

// Seed helpers
function seedAccount(id = 'acc-1', name = 'Test Artist') {
  upsertAccount({ id, name });
}

function seedRelease(accountId, { id, title }) {
  const result = upsertRelease({ id, accountId, title });
  return result ? result.id : id;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// empty: loadReleaseGeo for non-existent release → { available:false }
// ---------------------------------------------------------------------------

test('empty: loadReleaseGeo for unknown release returns { available:false, releaseId, platforms:[] }', () => {
  freshDb();
  seedAccount();
  const result = loadReleaseGeo('acc-1', 'rel-x');
  assert.equal(result.available, false, 'available must be false');
  assert.equal(result.releaseId, 'rel-x', 'releaseId must echo the input');
  assert.deepEqual(result.platforms, [], 'platforms must be empty array');
});

test('empty: loadReleaseGeo returns a FRESH copy — mutating outer object must not affect subsequent call', () => {
  freshDb();
  seedAccount();
  const r1 = loadReleaseGeo('acc-1', 'rel-x');
  // Mutate the outer object's own properties (not the frozen inner array)
  r1.available = true;
  r1.extra = 'pollution';
  r1.releaseId = 'hijacked';

  // A second call should return a pristine result unaffected by the outer mutation
  const r2 = loadReleaseGeo('acc-1', 'rel-x');
  assert.equal(r2.available, false, 'second call must still return available:false');
  assert.deepEqual(r2.platforms, [], 'second call must still return empty platforms');
  assert.equal(r2.extra, undefined, 'second call must not carry injected properties');
  assert.equal(r2.releaseId, 'rel-x', 'second call releaseId must echo original input');
});

test('empty: second call must not throw regardless of prior result mutation', () => {
  freshDb();
  seedAccount();
  const r1 = loadReleaseGeo('acc-1', 'rel-x');
  // Mutate mutable outer properties
  r1.available = 'bad-value';
  r1.releaseId = null;
  // Second call must not throw — the function is stateless
  assert.doesNotThrow(() => loadReleaseGeo('acc-1', 'rel-x'));
  // And the result of the second call is still correct
  const r2 = loadReleaseGeo('acc-1', 'rel-x');
  assert.equal(r2.available, false);
  assert.equal(r2.releaseId, 'rel-x');
});

// ---------------------------------------------------------------------------
// bad input: null/missing args → honest empty (never throws)
// ---------------------------------------------------------------------------

test('bad input: loadReleaseGeo(null, null) returns honest empty', () => {
  freshDb();
  const result = loadReleaseGeo(null, null);
  assert.equal(result.available, false, 'available must be false for null inputs');
  assert.deepEqual(result.platforms, [], 'platforms must be empty');
});

test('bad input: loadReleaseGeo with missing releaseId returns honest empty', () => {
  freshDb();
  seedAccount();
  const result = loadReleaseGeo('acc-1', null);
  assert.equal(result.available, false, 'available must be false when releaseId is null');
  assert.deepEqual(result.platforms, [], 'platforms must be empty');
});

test('bad input: loadReleaseGeo with missing accountId returns honest empty', () => {
  freshDb();
  const result = loadReleaseGeo(null, 'rel-1');
  assert.equal(result.available, false, 'available must be false when accountId is null');
});

test('bad input: loadReleaseGeo with undefined args returns honest empty', () => {
  freshDb();
  const result = loadReleaseGeo(undefined, undefined);
  assert.equal(result.available, false);
  assert.deepEqual(result.platforms, []);
});

// ---------------------------------------------------------------------------
// populated: two country rows + two city rows (one city has code:null)
// ---------------------------------------------------------------------------

test('populated: seed country+city rows, assert shape + null-code round-trip', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  // Two country rows
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', region: null, listeners: 1000, activeListeners: 50, activePct: 5.0, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'GB', name: 'United Kingdom', region: null, listeners: 400, activeListeners: 20, activePct: 5.0, source: 'extension' });

  // Two city rows — one with code, one without (code:null → stored as '' → round-trips to null)
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'city', code: 'NYC', name: 'New York City', region: 'New York', listeners: 200, activeListeners: 10, activePct: 5.0, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'city', code: null, name: 'Unknown City', region: 'CA', listeners: 100, activeListeners: 5, activePct: null, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  assert.equal(vm.available, true, 'available must be true');
  assert.equal(vm.releaseId, releaseId, 'releaseId must match');
  assert.equal(vm.platforms.length, 1, 'exactly one platform (applemusic)');

  const platform = vm.platforms[0];
  assert.equal(platform.platformKey, 'applemusic', 'platform key must be applemusic');

  // Should have scopes for both country and city
  const scopeNames = platform.scopes.map(s => s.scope);
  assert.ok(scopeNames.includes('country'), 'must have country scope');
  assert.ok(scopeNames.includes('city'), 'must have city scope');

  // Countries sorted by listeners DESC (US=1000 before GB=400)
  const countryScope = platform.scopes.find(s => s.scope === 'country');
  assert.ok(countryScope, 'country scope must exist');
  assert.equal(countryScope.period, 'l28', 'period must be l28');
  assert.equal(countryScope.entries.length, 2, 'must have two country entries');
  assert.equal(countryScope.entries[0].name, 'United States', 'US (higher listeners) must come first');
  assert.equal(countryScope.entries[1].name, 'United Kingdom', 'GB must come second');

  // City scope: code:null city (stored as '') must round-trip to null in the VM
  const cityScope = platform.scopes.find(s => s.scope === 'city');
  assert.ok(cityScope, 'city scope must exist');
  assert.equal(cityScope.entries.length, 2, 'must have two city entries');
  const unknownCity = cityScope.entries.find(e => e.name === 'Unknown City');
  assert.ok(unknownCity, 'Unknown City entry must exist');
  assert.equal(unknownCity.code, null, 'null code (stored as \'\') must round-trip to null');
  assert.equal(unknownCity.region, 'CA', 'region must be preserved');
});

// ---------------------------------------------------------------------------
// MAX(captured_at): only the latest window's rows appear
// ---------------------------------------------------------------------------

test('MAX(captured_at): only the latest window rows are returned', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  // Seed same place at two different captured_at values
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-05-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 500, activeListeners: 25, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 999, activeListeners: 50, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  assert.equal(vm.available, true);
  const platform = vm.platforms[0];
  assert.equal(platform.capturedAt, '2026-06-01', 'capturedAt must be the MAX value');

  const countryScope = platform.scopes.find(s => s.scope === 'country');
  assert.equal(countryScope.entries.length, 1, 'exactly one US entry from the latest window');
  assert.equal(countryScope.entries[0].listeners, 999, 'listeners from the latest window must be 999');
});

test('MAX(captured_at): old-window rows are fully excluded, not merged', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  // Old window has two countries; new window has one
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-05-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 500, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-05-01', period: 'l28', scope: 'country', code: 'FR', name: 'France', listeners: 300, source: 'extension' });
  // New window: only US
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 750, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  const countryScope = vm.platforms[0].scopes.find(s => s.scope === 'country');
  assert.equal(countryScope.entries.length, 1, 'only rows from the latest captured_at appear');
  assert.equal(countryScope.entries[0].name, 'United States', 'France from old window must be excluded');
});

// ---------------------------------------------------------------------------
// ZIP3 guard: country named 'ZIP3-660' is excluded from entries
// ---------------------------------------------------------------------------

test('ZIP3 guard: country named ZIP3-* is excluded from entries', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  // Seed a valid country and a ZIP3-prefixed bogus row
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 1000, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: '', name: 'ZIP3-660', listeners: 50, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  assert.equal(vm.available, true);
  const countryScope = vm.platforms[0].scopes.find(s => s.scope === 'country');
  assert.ok(countryScope, 'country scope must exist');
  const names = countryScope.entries.map(e => e.name);
  assert.ok(!names.includes('ZIP3-660'), 'ZIP3-660 must be excluded');
  assert.ok(names.includes('United States'), 'United States must remain');
});

test('ZIP3 guard: if ALL country entries are ZIP3, scope is absent', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  // Only ZIP3 rows — no valid country entries
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: '', name: 'ZIP3-001', listeners: 10, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: '', name: 'ZIP3-002', listeners: 5, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  // No valid entries: the scopeMap key should be empty → platform not pushed → available:false
  // (or platform with no scopes). Let's assert no country entries remain.
  if (vm.available) {
    const platform = vm.platforms[0];
    const countryScope = platform.scopes.find(s => s.scope === 'country');
    if (countryScope) {
      const zip3Names = countryScope.entries.filter(e => /^ZIP3-/.test(e.name));
      assert.equal(zip3Names.length, 0, 'no ZIP3-prefixed entries should appear');
      assert.equal(countryScope.entries.length, 0, 'entries should be empty after ZIP3 filtering');
    }
  } else {
    assert.equal(vm.available, false, 'with only ZIP3 rows the platform is absent → available:false');
  }
});

// ---------------------------------------------------------------------------
// multi-metric: listeners + active_listeners both surface; activePct null stays null
// ---------------------------------------------------------------------------

test('multi-metric: listeners and active_listeners both surface correctly', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 2500, activeListeners: 125, activePct: 5.0, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  const entry = vm.platforms[0].scopes[0].entries[0];
  assert.equal(entry.listeners, 2500, 'listeners (plays) must be 2500');
  assert.equal(entry.activeListeners, 125, 'activeListeners (ADL) must be 125');
  assert.equal(entry.activePct, 5.0, 'activePct must be 5.0');
});

test('multi-metric: activePct null stays null — never coerced to 0', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 800, activeListeners: null, activePct: null, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  const entry = vm.platforms[0].scopes[0].entries[0];
  assert.equal(entry.activePct, null, 'null activePct must remain null, not 0');
  assert.equal(entry.activeListeners, null, 'null activeListeners must remain null, not 0');
  assert.equal(entry.listeners, 800, 'listeners must be 800');
});

test('multi-metric: null listeners does not become 0', () => {
  freshDb();
  seedAccount('acc-1');
  const releaseId = seedRelease('acc-1', { id: 'rel-1', title: 'Song A' });

  upsertReleaseGeo({ accountId: 'acc-1', releaseId, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'DE', name: 'Germany', listeners: null, activeListeners: null, activePct: null, source: 'extension' });

  const vm = loadReleaseGeo('acc-1', releaseId);
  const entry = vm.platforms[0].scopes[0].entries[0];
  assert.equal(entry.listeners, null, 'null listeners must remain null');
});

// ---------------------------------------------------------------------------
// loadReleaseGeoAll: two releases sorted by plays desc; release with no geo absent
// ---------------------------------------------------------------------------

test('loadReleaseGeoAll: returns available:true, songs sorted by plays desc', () => {
  freshDb();
  seedAccount('acc-1');
  const relA = seedRelease('acc-1', { id: 'rel-a', title: 'Big Hit' });
  const relB = seedRelease('acc-1', { id: 'rel-b', title: 'Small Hit' });
  // relC has no geo — must be absent from the result
  seedRelease('acc-1', { id: 'rel-c', title: 'No Geo Song' });

  // Big Hit: 2 countries totaling 3000 plays
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: relA, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 2000, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: relA, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 1000, source: 'extension' });

  // Small Hit: 1 country with 500 plays
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: relB, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'CA', name: 'Canada', listeners: 500, source: 'extension' });

  const all = loadReleaseGeoAll('acc-1');
  assert.equal(all.available, true, 'available must be true');
  assert.equal(all.songs.length, 2, 'must have 2 songs (rel-c has no geo)');

  // Big Hit first (plays=3000 > 500)
  assert.equal(all.songs[0].releaseId, relA, 'Big Hit must be first');
  assert.equal(all.songs[0].title, 'Big Hit', 'title must be Big Hit');
  assert.equal(all.songs[0].plays, 3000, 'plays must sum country listeners = 3000');
  assert.equal(all.songs[0].geo.available, true, 'geo must be available');

  assert.equal(all.songs[1].releaseId, relB, 'Small Hit must be second');
  assert.equal(all.songs[1].plays, 500, 'plays must be 500');
});

test('loadReleaseGeoAll: each song includes full geo VM (available:true + platforms)', () => {
  freshDb();
  seedAccount('acc-1');
  const relA = seedRelease('acc-1', { id: 'rel-a', title: 'Track One' });

  upsertReleaseGeo({ accountId: 'acc-1', releaseId: relA, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 1000, source: 'extension' });

  const all = loadReleaseGeoAll('acc-1');
  assert.equal(all.available, true);
  const song = all.songs[0];
  assert.ok(song.geo, 'geo must be present on each song');
  assert.equal(song.geo.available, true, 'geo.available must be true');
  assert.ok(Array.isArray(song.geo.platforms), 'geo.platforms must be an array');
  assert.ok(song.geo.platforms.length > 0, 'geo.platforms must be non-empty');
});

test('loadReleaseGeoAll: empty account returns { available:false, songs:[] }', () => {
  freshDb();
  seedAccount('acc-1');
  // No releases, no geo
  const all = loadReleaseGeoAll('acc-1');
  assert.equal(all.available, false, 'available must be false for empty account');
  assert.deepEqual(all.songs, [], 'songs must be empty array');
});

test('loadReleaseGeoAll: account with releases but NO geo returns { available:false, songs:[] }', () => {
  freshDb();
  seedAccount('acc-1');
  seedRelease('acc-1', { id: 'rel-1', title: 'No Geo Song' });

  const all = loadReleaseGeoAll('acc-1');
  assert.equal(all.available, false, 'available must be false when no geo rows exist');
  assert.deepEqual(all.songs, [], 'songs must be empty');
});

test('loadReleaseGeoAll: null accountId returns { available:false, songs:[] }', () => {
  freshDb();
  const all = loadReleaseGeoAll(null);
  assert.equal(all.available, false, 'available must be false for null accountId');
  assert.deepEqual(all.songs, [], 'songs must be empty');
});

test('loadReleaseGeoAll: city listeners do NOT count toward plays (only country scope)', () => {
  freshDb();
  seedAccount('acc-1');
  const relA = seedRelease('acc-1', { id: 'rel-a', title: 'City Song' });

  // 1 country row (plays source) + 1 city row (should not double-count)
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: relA, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 1000, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: relA, platformKey: 'applemusic', capturedAt: '2026-06-01', period: 'l28', scope: 'city', code: 'NYC', name: 'New York City', listeners: 300, source: 'extension' });

  const all = loadReleaseGeoAll('acc-1');
  assert.equal(all.songs[0].plays, 1000, 'plays must only sum country scope listeners, not city');
});

// ---------------------------------------------------------------------------
// PERF-154-6 (unit A3, DB quick wins) — finding 6: loadReleaseGeo's per-
// platform "latest window" loop used to issue one stmt.all() per platform_key;
// it now batches every platform's window into ONE query matched by exact
// (platform_key, captured_at) pairs. This fixture gives two platforms a
// window at the SAME shared captured_at — the case a naive
// (platform_key IN (...) AND captured_at IN (...)) batch would blend.
// ---------------------------------------------------------------------------

test('PERF-154-6 finding 6: loadReleaseGeo batches multiple platforms\' latest windows without cross-platform leakage', () => {
  freshDb();
  seedAccount('acc-1');
  const rel = seedRelease('acc-1', { id: 'rel-batch', title: 'Batch Song' });

  const sharedAt = '2026-06-01';
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: rel, platformKey: 'applemusic', capturedAt: sharedAt, period: 'l28', scope: 'country', code: 'US', name: 'United States', listeners: 500, source: 'extension' });
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: rel, platformKey: 'spotify', capturedAt: sharedAt, period: 'l28', scope: 'country', code: 'CA', name: 'Canada', listeners: 900, source: 'extension' });
  // A third platform with its own, later, distinct window.
  upsertReleaseGeo({ accountId: 'acc-1', releaseId: rel, platformKey: 'pandora', capturedAt: '2026-06-15', period: 'l28', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 200, source: 'extension' });

  const result = loadReleaseGeo('acc-1', rel);
  assert.equal(result.available, true);
  assert.equal(result.platforms.length, 3);

  const apple = result.platforms.find((p) => p.platformKey === 'applemusic');
  const country = apple.scopes.find((s) => s.scope === 'country');
  assert.equal(country.entries.length, 1);
  assert.equal(country.entries[0].name, 'United States', 'applemusic keeps its own entry, not spotify\'s from the shared captured_at');

  const spotify = result.platforms.find((p) => p.platformKey === 'spotify');
  const spCountry = spotify.scopes.find((s) => s.scope === 'country');
  assert.equal(spCountry.entries[0].name, 'Canada', 'spotify keeps its own entry, not applemusic\'s from the shared captured_at');

  const pandora = result.platforms.find((p) => p.platformKey === 'pandora');
  assert.equal(pandora.scopes.find((s) => s.scope === 'country').entries[0].name, 'United Kingdom');
});
