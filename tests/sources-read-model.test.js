'use strict';

// WU-B6 read-model provenance tests.
// Covers:
//   IG-EMPTY-2 — <100-follower suppression: demographics absent; read-model
//                returns available:false, not fabricated zeroes.
//   S4A-EMPTY-1 — CSV-only Spotify artist: no passive run → demographics
//                 read-model shows unavailable, not 0.
//   AM-EMPTY-1 — Apple sub-threshold age: age['<18'] suppressed (null pct);
//                read-model shows pct:null, not pct:0.
//
// All tests are fully offline (no live network, no real platform).
// References: PARITY-CRITERIA.md rows IG-EMPTY-2, S4A-EMPTY-1, AM-EMPTY-1;
//             TRACK-B-OAUTH.md §5.3; _read-models-provenance.md §7.3.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── Electron stub (must precede any require that touches electron) ─────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-rm-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// ── Modules under test ────────────────────────────────────────────────────────
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');
const { loadAudienceDemographics, loadAudienceGeo } = require('../electron/v2/read-models/audience-read-model');

// ── DB lifecycle helpers ──────────────────────────────────────────────────────
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-EMPTY-2: <100-follower suppression
// Meta suppresses demographics for accounts with fewer than 100 followers.
// When no demographics rows exist for an Instagram account, the read-model
// must return available:false (not fabricated dimensions with pct=0).
// The follower count is still present in the scraper envelope — that is the
// responsibility of the snapshot write path, not the demographics read-model.
// ─────────────────────────────────────────────────────────────────────────────

test('IG-EMPTY-2: no demographics rows → available:false, not fabricated zeroes', () => {
  freshDb();
  upsertAccount({ id: 'acc-ig-empty', name: 'Small IG Account' });

  // Deliberately insert NO audience_demographics rows (simulate Meta suppression
  // for a <100-follower account).

  const vm = loadAudienceDemographics('acc-ig-empty');

  assert.strictEqual(vm.available, false,
    'available must be false when no demographics rows exist');
  assert.ok(Array.isArray(vm.platforms),
    'platforms must be an array');
  assert.strictEqual(vm.platforms.length, 0,
    'platforms must be empty, not padded with zero-pct buckets');
});

test('IG-EMPTY-2: follower-present account with demographics returns available:true', () => {
  freshDb();
  upsertAccount({ id: 'acc-ig-demo', name: 'IG With Demographics' });

  upsertAudienceDemographic({
    accountId: 'acc-ig-demo',
    platformKey: 'instagram',
    capturedAt: '2026-06-10T12:00:00Z',
    dimension: 'age',
    bucket: '25-34',
    pct: 42.5,
    source: 'api',
  });

  const vm = loadAudienceDemographics('acc-ig-demo');
  assert.strictEqual(vm.available, true, 'available must be true when rows exist');
  assert.strictEqual(vm.platforms.length, 1, 'one platform returned');
  assert.strictEqual(vm.platforms[0].platformKey, 'instagram');
  assert.strictEqual(vm.platforms[0].source, 'api', 'provenance source is api');

  const ageGroup = vm.platforms[0].dimensions.find((d) => d.dimension === 'age');
  assert.ok(ageGroup, 'age dimension returned');
  const bucket = ageGroup.buckets.find((b) => b.bucket === '25-34');
  assert.ok(bucket, '25-34 bucket returned');
  assert.strictEqual(bucket.pct, 42.5, 'pct preserved');
});

// ─────────────────────────────────────────────────────────────────────────────
// S4A-EMPTY-1: CSV-only Spotify artist
// A Spotify artist whose data arrives only via CSV import has no passive-capture
// demographics rows. The demographics read-model must return available:false,
// not a platform entry with zeroed buckets.
// ─────────────────────────────────────────────────────────────────────────────

test('S4A-EMPTY-1: CSV-only Spotify artist → demographics unavailable', () => {
  freshDb();
  upsertAccount({ id: 'acc-sp-csv', name: 'Spotify CSV-Only Artist' });

  // Simulate a CSV-only import: release_metric_points exist, but NO
  // audience_demographics rows for 'spotify'. (We skip writing any rows here.)

  const vm = loadAudienceDemographics('acc-sp-csv');

  assert.strictEqual(vm.available, false,
    'demographics unavailable when no passive-capture run has occurred');
  assert.strictEqual(vm.platforms.length, 0,
    'no platform entries for CSV-only artist');
});

test('S4A-EMPTY-1: unknown accountId returns empty demographics', () => {
  freshDb();
  // No upsertAccount call — account does not exist.

  const vm = loadAudienceDemographics('acc-does-not-exist');
  assert.strictEqual(vm.available, false, 'available:false for unknown account');
  assert.strictEqual(vm.platforms.length, 0, 'no platforms for unknown account');
});

test('S4A-EMPTY-1: missing accountId returns empty demographics', () => {
  freshDb();

  const vm = loadAudienceDemographics(null);
  assert.strictEqual(vm.available, false, 'available:false for null accountId');
  assert.strictEqual(vm.platforms.length, 0);

  const vm2 = loadAudienceDemographics(undefined);
  assert.strictEqual(vm2.available, false, 'available:false for undefined accountId');
});

// ─────────────────────────────────────────────────────────────────────────────
// AM-EMPTY-1: Apple Music sub-threshold age bucket suppression
// Apple Music suppresses the <18 age bucket for accounts where it falls below
// the minimum threshold. The read-model must preserve pct:null for suppressed
// buckets rather than coercing to 0.
// ─────────────────────────────────────────────────────────────────────────────

test('AM-EMPTY-1: suppressed <18 bucket has pct:null, not pct:0', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple-age', name: 'Apple Age Test Artist' });

  const capturedAt = '2026-06-10T09:00:00Z';

  // Insert age buckets: <18 is suppressed (pct=null), others have values.
  const ageBuckets = [
    { bucket: '<18',   pct: null },   // platform-suppressed: too few listeners
    { bucket: '18-24', pct: 22.1 },
    { bucket: '25-34', pct: 38.4 },
    { bucket: '35-44', pct: 25.3 },
    { bucket: '45+',   pct: 14.2 },
  ];

  for (const { bucket, pct } of ageBuckets) {
    upsertAudienceDemographic({
      accountId: 'acc-apple-age',
      platformKey: 'apple',
      capturedAt,
      dimension: 'age',
      bucket,
      pct,           // null for the suppressed bucket
      source: 'passive',
    });
  }

  const vm = loadAudienceDemographics('acc-apple-age');

  assert.strictEqual(vm.available, true, 'available:true when rows exist');
  assert.strictEqual(vm.platforms.length, 1);

  const platform = vm.platforms[0];
  assert.strictEqual(platform.platformKey, 'apple');
  assert.strictEqual(platform.source, 'passive', 'provenance is passive');

  const ageGroup = platform.dimensions.find((d) => d.dimension === 'age');
  assert.ok(ageGroup, 'age dimension present');
  assert.strictEqual(ageGroup.buckets.length, 5, 'all 5 age buckets returned');

  const suppressed = ageGroup.buckets.find((b) => b.bucket === '<18');
  assert.ok(suppressed, '<18 bucket must be returned (not omitted)');
  assert.strictEqual(suppressed.pct, null,
    '<18 pct must be null (suppressed), NOT coerced to 0');

  const bucket1824 = ageGroup.buckets.find((b) => b.bucket === '18-24');
  assert.strictEqual(bucket1824.pct, 22.1, '18-24 pct preserved correctly');
});

test('AM-EMPTY-1: suppressed bucket is returned as null, zero-pct bucket is returned as 0', () => {
  freshDb();
  upsertAccount({ id: 'acc-apple-null-vs-zero', name: 'Apple Null vs Zero' });

  const capturedAt = '2026-06-10T10:00:00Z';

  // Insert one null-pct bucket (suppressed) and one zero-pct bucket (genuinely 0).
  // Fixture note (Fix 2): this used to seed apple/gender/nonBinary as the
  // suppressed example, but that exact pair is now a STRUCTURAL-never bucket
  // the read model filters out entirely (Apple's GENDER_MAP has no non-binary
  // code). Spotify DOES support nonBinary, so spotify/nonBinary is a genuine
  // TRANSIENT suppression — the case this test is actually about.
  upsertAudienceDemographic({
    accountId: 'acc-apple-null-vs-zero',
    platformKey: 'spotify',
    capturedAt,
    dimension: 'gender',
    bucket: 'nonBinary',
    pct: null,  // suppressed (transient — Spotify supports this bucket)
    source: 'passive',
  });
  upsertAudienceDemographic({
    accountId: 'acc-apple-null-vs-zero',
    platformKey: 'spotify',
    capturedAt,
    dimension: 'gender',
    bucket: 'male',
    pct: 0,     // genuinely zero (edge case; must stay 0, not become null)
    source: 'passive',
  });

  const vm = loadAudienceDemographics('acc-apple-null-vs-zero');
  assert.strictEqual(vm.available, true);

  const genderGroup = vm.platforms[0].dimensions.find((d) => d.dimension === 'gender');
  assert.ok(genderGroup, 'gender dimension present');

  const nonBinary = genderGroup.buckets.find((b) => b.bucket === 'nonBinary');
  assert.strictEqual(nonBinary.pct, null, 'suppressed bucket returns null');

  const male = genderGroup.buckets.find((b) => b.bucket === 'male');
  assert.strictEqual(male.pct, 0, 'genuine zero-pct bucket stays 0');
});

// ─────────────────────────────────────────────────────────────────────────────
// loadAudienceGeo empty-state tests (mirrors the demographic empty-state above).
// ─────────────────────────────────────────────────────────────────────────────

test('loadAudienceGeo: no rows → available:false', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-empty', name: 'No Geo Artist' });

  const vm = loadAudienceGeo('acc-geo-empty');
  assert.strictEqual(vm.available, false, 'available:false when no geo rows');
  assert.strictEqual(vm.platforms.length, 0);
});

test('loadAudienceGeo: returns rows with source provenance', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-data', name: 'Geo Data Artist' });

  upsertAudienceGeo({
    accountId: 'acc-geo-data',
    platformKey: 'instagram',
    capturedAt: '2026-06-10T12:00:00Z',
    scope: 'country',
    code: 'US',
    name: 'United States',
    listeners: 5000,
    source: 'api',
  });

  const vm = loadAudienceGeo('acc-geo-data');
  assert.strictEqual(vm.available, true, 'available:true when rows exist');
  assert.strictEqual(vm.platforms.length, 1);
  assert.strictEqual(vm.platforms[0].platformKey, 'instagram');
  assert.strictEqual(vm.platforms[0].source, 'api', 'provenance source returned');

  const countryScope = vm.platforms[0].scopes.find((s) => s.scope === 'country');
  assert.ok(countryScope, 'country scope present');
  const us = countryScope.entries.find((e) => e.code === 'US');
  assert.ok(us, 'US entry present');
  assert.strictEqual(us.listeners, 5000, 'listener count preserved');
});

test('loadAudienceGeo: null code stored as null in VM (not empty string)', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-null-code', name: 'No-Code Geo' });

  // Spotify countries have no ISO code — the write-model normalizes null→'' for
  // uniqueness, but the read-model must expose code:null (not code:'').
  upsertAudienceGeo({
    accountId: 'acc-geo-null-code',
    platformKey: 'spotify',
    capturedAt: '2026-06-10T12:00:00Z',
    scope: 'country',
    code: null,   // Spotify: no ISO code for country rows
    name: 'United States',
    listeners: 3000,
    source: 'passive',
  });

  const vm = loadAudienceGeo('acc-geo-null-code');
  assert.strictEqual(vm.available, true);
  const countryScope = vm.platforms[0].scopes.find((s) => s.scope === 'country');
  assert.ok(countryScope);
  const entry = countryScope.entries[0];
  assert.strictEqual(entry.code, null,
    'null/empty code must be returned as null, not empty string');
});

test('PERF-154-6 finding 6: loadAudienceGeo batches (platform_key, scope) windows, no cross-pair leakage on a shared captured_at', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-batch', name: 'Batch Geo Artist' });

  const sharedAt = '2026-06-01T00:00:00Z';
  // apple/country and instagram/country BOTH have a window at the SAME shared
  // captured_at — a naive (platform_key IN (...) AND captured_at IN (...))
  // batch (without pairing platform+captured_at together) would blend them.
  upsertAudienceGeo({ accountId: 'acc-geo-batch', platformKey: 'apple', capturedAt: sharedAt, scope: 'country', code: 'US', name: 'United States', listeners: 100, source: 'api' });
  upsertAudienceGeo({ accountId: 'acc-geo-batch', platformKey: 'instagram', capturedAt: sharedAt, scope: 'country', code: 'BR', name: 'Brazil', listeners: 200, source: 'api' });
  // apple/city has its OWN later window (S7-FIX-2: per-scope latest, independent of country's).
  upsertAudienceGeo({ accountId: 'acc-geo-batch', platformKey: 'apple', capturedAt: '2026-06-10T00:00:00Z', scope: 'city', code: null, name: 'Berlin', listeners: 30, source: 'api' });

  const vm = loadAudienceGeo('acc-geo-batch');
  const apple = vm.platforms.find((p) => p.platformKey === 'apple');
  const ig = vm.platforms.find((p) => p.platformKey === 'instagram');

  const appleCountry = apple.scopes.find((s) => s.scope === 'country');
  assert.strictEqual(appleCountry.entries.length, 1);
  assert.strictEqual(appleCountry.entries[0].name, 'United States', 'apple/country keeps its own entry, not instagram\'s');

  const igCountry = ig.scopes.find((s) => s.scope === 'country');
  assert.strictEqual(igCountry.entries.length, 1);
  assert.strictEqual(igCountry.entries[0].name, 'Brazil', 'instagram/country keeps its own entry, not apple\'s');

  const appleCity = apple.scopes.find((s) => s.scope === 'city');
  assert.ok(appleCity, 'apple/city scope present (its own independent latest window)');
  assert.strictEqual(appleCity.entries[0].name, 'Berlin');
});

// ─────────────────────────────────────────────────────────────────────────────
// Multi-platform: ensure each platform gets its own entry in the result.
// ─────────────────────────────────────────────────────────────────────────────

test('loadAudienceDemographics: multi-platform returns separate entries', () => {
  freshDb();
  upsertAccount({ id: 'acc-multi', name: 'Multi Platform' });

  for (const platformKey of ['instagram', 'spotify']) {
    upsertAudienceDemographic({
      accountId: 'acc-multi',
      platformKey,
      capturedAt: '2026-06-10T12:00:00Z',
      dimension: 'gender',
      bucket: 'female',
      pct: 55.0,
      source: platformKey === 'instagram' ? 'api' : 'passive',
    });
  }

  const vm = loadAudienceDemographics('acc-multi');
  assert.strictEqual(vm.available, true);
  assert.strictEqual(vm.platforms.length, 2, 'two platform entries');

  const igPlat = vm.platforms.find((p) => p.platformKey === 'instagram');
  const spPlat = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(igPlat, 'instagram entry present');
  assert.ok(spPlat, 'spotify entry present');
  assert.strictEqual(igPlat.source, 'api', 'instagram source is api');
  assert.strictEqual(spPlat.source, 'passive', 'spotify source is passive');
});

// ─────────────────────────────────────────────────────────────────────────────
// latest-wins: only the most recent captured_at window is returned per platform.
// ─────────────────────────────────────────────────────────────────────────────

test('PERF-154-6 finding 6: loadAudienceDemographics batches N platforms\' latest windows, no cross-platform leakage on a shared captured_at', () => {
  freshDb();
  upsertAccount({ id: 'acc-demo-batch', name: 'Batch Demographics Artist' });

  const sharedAt = '2026-06-01T00:00:00Z';
  // instagram's latest window is the SHARED captured_at.
  upsertAudienceDemographic({ accountId: 'acc-demo-batch', platformKey: 'instagram', capturedAt: sharedAt, dimension: 'gender', bucket: 'female', pct: 55, source: 'api' });
  // spotify ALSO has a window at the same shared captured_at, but it is
  // spotify's OLDER window — its own latest is later, with different buckets.
  upsertAudienceDemographic({ accountId: 'acc-demo-batch', platformKey: 'spotify', capturedAt: sharedAt, dimension: 'gender', bucket: 'male', pct: 10, source: 'passive' });
  upsertAudienceDemographic({ accountId: 'acc-demo-batch', platformKey: 'spotify', capturedAt: '2026-06-15T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 70, source: 'passive' });
  upsertAudienceDemographic({ accountId: 'acc-demo-batch', platformKey: 'apple', capturedAt: '2026-06-10T00:00:00Z', dimension: 'age', bucket: '25-34', pct: 40, source: 'api' });

  const vm = loadAudienceDemographics('acc-demo-batch');
  assert.strictEqual(vm.platforms.length, 3);

  const ig = vm.platforms.find((p) => p.platformKey === 'instagram');
  const igGender = ig.dimensions.find((d) => d.dimension === 'gender');
  assert.deepEqual(igGender.buckets.map((b) => b.bucket), ['female'], 'instagram sees only its own shared-captured_at rows');

  const sp = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(sp.capturedAt, '2026-06-15T00:00:00Z', 'spotify resolves its OWN latest window, not the shared older one');
  const spGender = sp.dimensions.find((d) => d.dimension === 'gender');
  assert.deepEqual(spGender.buckets.map((b) => b.bucket), ['female'], 'spotify\'s latest window has only its own bucket, not instagram\'s or its own stale male row');
  assert.strictEqual(spGender.buckets[0].pct, 70);

  const apple = vm.platforms.find((p) => p.platformKey === 'apple');
  assert.strictEqual(apple.dimensions.find((d) => d.dimension === 'age').buckets[0].pct, 40);
});

test('loadAudienceDemographics: latest captured_at window wins', () => {
  freshDb();
  upsertAccount({ id: 'acc-latest', name: 'Latest Wins' });

  // Older window.
  upsertAudienceDemographic({
    accountId: 'acc-latest',
    platformKey: 'instagram',
    capturedAt: '2026-06-01T12:00:00Z',
    dimension: 'age',
    bucket: '25-34',
    pct: 30.0,
    source: 'api',
  });

  // Newer window — same dimension/bucket, different pct.
  upsertAudienceDemographic({
    accountId: 'acc-latest',
    platformKey: 'instagram',
    capturedAt: '2026-06-10T12:00:00Z',
    dimension: 'age',
    bucket: '25-34',
    pct: 45.0,
    source: 'api',
  });

  const vm = loadAudienceDemographics('acc-latest');
  assert.strictEqual(vm.platforms.length, 1, 'one platform');
  assert.strictEqual(vm.platforms[0].capturedAt, '2026-06-10T12:00:00Z',
    'latest captured_at returned');

  const ageGroup = vm.platforms[0].dimensions.find((d) => d.dimension === 'age');
  const bucket = ageGroup.buckets.find((b) => b.bucket === '25-34');
  assert.strictEqual(bucket.pct, 45.0, 'latest pct (45.0) returned, not stale 30.0');
});

// ─────────────────────────────────────────────────────────────────────────────
// WU-B6: loadSources — source_origin (migration 009) per-platform provenance.
// audience_sources.source_origin: NULL = 'extension', 'api', 'imported', 'passive'.
// ─────────────────────────────────────────────────────────────────────────────

const { upsertAudienceSource } = require('../electron/v2/write-models/audience');
const { loadSources } = require('../electron/v2/read-models/sources-read-model');

test('loadSources: NULL source_origin reads as extension (legacy sentinel)', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-legacy', name: 'Legacy Sources' });

  // Simulate a pre-migration 009 row: source_origin column exists but is NULL
  // (which is what all rows written before migration 009 will have).
  upsertAudienceSource({
    accountId: 'acc-src-legacy',
    platformKey: 'spotify',
    capturedAt: '2026-06-01T00:00:00Z',
    source: 'Library',
    percentage: 60,
    sourceOrigin: null,   // NULL = legacy extension row
  });

  const vm = loadSources('acc-src-legacy');
  assert.strictEqual(vm.platforms.length, 1, 'one platform');
  assert.strictEqual(vm.platforms[0].platformKey, 'spotify');
  assert.strictEqual(vm.platforms[0].sourceOrigin, 'extension',
    'NULL source_origin must read as extension (migration 009 standing law)');
  assert.strictEqual(vm.platforms[0].segments[0].source, 'Library');
  assert.strictEqual(vm.platforms[0].segments[0].pct, 60);
});

test('loadSources: explicit api source_origin is returned as-is', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-api', name: 'API Sources' });

  upsertAudienceSource({
    accountId: 'acc-src-api',
    platformKey: 'spotify',
    capturedAt: '2026-06-10T00:00:00Z',
    source: 'Playlist',
    percentage: 45,
    sourceOrigin: 'api',
  });
  upsertAudienceSource({
    accountId: 'acc-src-api',
    platformKey: 'spotify',
    capturedAt: '2026-06-10T00:00:00Z',
    source: 'Browse',
    percentage: 35,
    sourceOrigin: 'api',
  });

  const vm = loadSources('acc-src-api');
  assert.strictEqual(vm.platforms.length, 1);
  assert.strictEqual(vm.platforms[0].sourceOrigin, 'api',
    'api source_origin returned verbatim');
  assert.strictEqual(vm.platforms[0].segments.length, 2, 'two segments');
});

test('loadSources: passive source_origin is returned as-is', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-passive', name: 'Passive Sources' });

  upsertAudienceSource({
    accountId: 'acc-src-passive',
    platformKey: 'amazon',
    capturedAt: '2026-06-10T00:00:00Z',
    source: 'Station',
    percentage: 25,
    sourceOrigin: 'passive',
  });

  const vm = loadSources('acc-src-passive');
  assert.strictEqual(vm.platforms[0].sourceOrigin, 'passive',
    'passive source_origin returned verbatim');
});

test('loadSources: empty account returns empty platforms (no sourceOrigin needed)', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-empty', name: 'Empty' });

  const vm = loadSources('acc-src-empty');
  assert.strictEqual(vm.platforms.length, 0, 'empty platforms when no rows');
});

test('loadSources: null accountId returns empty platforms', () => {
  freshDb();
  const vm = loadSources(null);
  assert.strictEqual(vm.platforms.length, 0, 'null accountId → empty platforms');
});

// ─────────────────────────────────────────────────────────────────────────────
// PERF-154-6 (unit A3, DB quick wins) — finding 6: loadSources' per-platform
// "latest window" loop used to issue one stmt.all() per platform_key; it now
// batches every platform's window into ONE query matched by exact
// (platform_key, captured_at) pairs, mirroring the already-batched `windows[]`
// (CC-7) path. This proves the batched path is equivalent on a fixture with
// SEVERAL platforms whose latest captured_at instants genuinely differ (so a
// naive shared-captured_at batching bug — matching platform A's segments to
// platform B's window — would be caught), including a platform whose OLDER
// window shares the same captured_at as another platform's LATEST window.
// ─────────────────────────────────────────────────────────────────────────────

test('PERF-154-6 finding 6: loadSources batches N platforms\' latest windows without cross-platform leakage', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-batch', name: 'Batch Sources Artist' });

  // spotify: older window at T1, latest at T3.
  upsertAudienceSource({ accountId: 'acc-src-batch', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', source: 'Library', percentage: 90, sourceOrigin: 'api' });
  upsertAudienceSource({ accountId: 'acc-src-batch', platformKey: 'spotify', capturedAt: '2026-06-10T00:00:00Z', source: 'Playlist', percentage: 60, sourceOrigin: 'api' });
  upsertAudienceSource({ accountId: 'acc-src-batch', platformKey: 'spotify', capturedAt: '2026-06-10T00:00:00Z', source: 'Search', percentage: 40, sourceOrigin: 'api' });
  // apple: its ONLY window shares spotify's OLDER captured_at (T1) — this is
  // the exact case a naive "captured_at IN (...)" batch (without pairing on
  // platform_key too) would mismatch.
  upsertAudienceSource({ accountId: 'acc-src-batch', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', source: 'ForYou', percentage: 100, sourceOrigin: 'passive' });
  // pandora: latest window is its own distinct captured_at.
  upsertAudienceSource({ accountId: 'acc-src-batch', platformKey: 'pandora', capturedAt: '2026-06-05T00:00:00Z', source: 'Station', percentage: 100, sourceOrigin: 'extension' });

  const vm = loadSources('acc-src-batch');
  assert.strictEqual(vm.platforms.length, 3, 'spotify, apple, pandora all present');

  const spotify = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.strictEqual(spotify.segments.length, 2, 'spotify latest window (T3) has 2 segments, not the older T1 window');
  assert.deepEqual(spotify.segments.map((s) => s.source).sort(), ['Playlist', 'Search']);

  const apple = vm.platforms.find((p) => p.platformKey === 'apple');
  assert.strictEqual(apple.segments.length, 1);
  assert.strictEqual(apple.segments[0].source, 'ForYou', 'apple keeps its own segment, never spotify\'s from the shared captured_at');

  const pandora = vm.platforms.find((p) => p.platformKey === 'pandora');
  assert.strictEqual(pandora.segments[0].source, 'Station');
});
