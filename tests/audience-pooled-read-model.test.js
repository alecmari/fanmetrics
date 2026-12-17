'use strict';

// S7 D1/D5 — electron/v2/read-models/audience-read-model.js's loadPooled.
//
// Covers:
//  - pooled math edge cases: single-platform, zero-listener platform, missing
//    dimension (brief item "pooled math (weighted merge edge cases)")
//  - three-state capability map: fetch-failed(not-captured-yet) vs
//    never-provides(not-provided-by-platform) vs available (D5 / wave
//    verification item 2)
//  - empty-DB honesty (no accountId, unknown accountId, no rows at all)
//
// Byte-equivalence against the client-side twins lives in
// tests/audience-pooled-equivalence.test.js — this file is the read model's
// own unit coverage (no renderer import needed).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pooled-rm-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceDemographic, upsertAudienceGeo, upsertAudienceSource } = require('../electron/v2/write-models/audience');
const { loadPooled, loadAudienceGeo } = require('../electron/v2/read-models/audience-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

function seedSnapshot(db, accountId, platformKey) {
  db.prepare(`
    INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, platformKey.replace(/_\d+$/, ''), '2026-06-01', '2026-06-01T00:00:00Z', 1000);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Empty-DB honesty
// ─────────────────────────────────────────────────────────────────────────────

test('loadPooled: null accountId returns honest-empty (available:false, all null)', () => {
  freshDb();
  const vm = loadPooled(null);
  assert.equal(vm.available, false);
  assert.equal(vm.demographics, null);
  assert.equal(vm.geo, null);
  assert.equal(vm.discovery, null);
  assert.deepEqual(vm.capability.platforms, []);
});

test('loadPooled: undefined accountId returns honest-empty', () => {
  freshDb();
  const vm = loadPooled(undefined);
  assert.equal(vm.available, false);
});

test('loadPooled: unknown accountId (no rows anywhere) returns honest-empty', () => {
  freshDb();
  const vm = loadPooled('acc-does-not-exist');
  assert.equal(vm.available, false);
  assert.equal(vm.demographics, null);
  assert.equal(vm.geo, null);
  assert.equal(vm.discovery, null);
  assert.deepEqual(vm.capability.platforms, [], 'no connected platforms → empty capability list, not fabricated entries');
});

test('loadPooled: account exists but has zero rows anywhere → honest-empty, not fabricated zeroes', () => {
  freshDb();
  upsertAccount({ id: 'acc-blank', name: 'Blank Artist' });
  const vm = loadPooled('acc-blank');
  assert.equal(vm.available, false);
  assert.equal(vm.demographics, null);
  assert.equal(vm.geo, null);
  assert.equal(vm.discovery, null);
});

test('loadPooled: returned object is a fresh copy, not a shared frozen reference, when EMPTY', () => {
  freshDb();
  const vm1 = loadPooled(null);
  const vm2 = loadPooled(null);
  assert.notEqual(vm1, vm2, 'two independent objects returned');
  vm1.available = true; // mutate — must not affect vm2 or subsequent calls
  const vm3 = loadPooled(null);
  assert.equal(vm3.available, false, 'mutating one EMPTY result must not poison later calls');
});

// ─────────────────────────────────────────────────────────────────────────────
// Pooled math edge cases
// ─────────────────────────────────────────────────────────────────────────────

test('loadPooled: single-platform demographics pools trivially (merge of one = that platform, unchanged)', () => {
  freshDb();
  upsertAccount({ id: 'acc-single', name: 'Single Platform Artist' });
  upsertAudienceDemographic({ accountId: 'acc-single', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 55, listeners: 5500 });
  upsertAudienceDemographic({ accountId: 'acc-single', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 45, listeners: 4500 });

  const vm = loadPooled('acc-single');
  assert.equal(vm.available, true);
  assert.deepEqual(vm.demographics.contributingPlatforms, ['spotify']);
  const female = vm.demographics.gender.find((b) => b.bucket === 'female');
  assert.equal(female.pct, 55, 'single platform pools to itself unchanged');
  assert.equal(female.listeners, 5500);
});

test('loadPooled: zero-listener platform (listeners:0 explicitly, not null) does not contribute weight but its pct still averages in unweighted mode', () => {
  freshDb();
  upsertAccount({ id: 'acc-zero-listen', name: 'Zero Listener Artist' });
  // spotify: listeners:0 is falsy-but-not-null → weight total is 0 → treated as
  // "no positive weight" (the merge's `total > 0 ? total : null` guard), so
  // allHaveWeight becomes false and the WHOLE dimension falls back to
  // unweighted (equal-weight) average across platforms.
  upsertAudienceDemographic({ accountId: 'acc-zero-listen', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 10, listeners: 0 });
  upsertAudienceDemographic({ accountId: 'acc-zero-listen', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 90, listeners: 0 });
  upsertAudienceDemographic({ accountId: 'acc-zero-listen', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 50, listeners: 500 });
  upsertAudienceDemographic({ accountId: 'acc-zero-listen', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 50, listeners: 500 });

  const vm = loadPooled('acc-zero-listen');
  const female = vm.demographics.gender.find((b) => b.bucket === 'female');
  // Unweighted average: (10 + 50) / 2 = 30.
  assert.equal(female.pct, 30, 'zero-listener platform triggers unweighted fallback, not divide-by-zero or NaN');
});

test('loadPooled: missing dimension on one platform is simply absent from the merge, not fabricated as zero', () => {
  freshDb();
  upsertAccount({ id: 'acc-missing-dim', name: 'Missing Dimension Artist' });
  // spotify has gender AND age; apple has ONLY gender (no age rows at all).
  upsertAudienceDemographic({ accountId: 'acc-missing-dim', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 50, listeners: 500 });
  upsertAudienceDemographic({ accountId: 'acc-missing-dim', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 100, listeners: 500 });
  upsertAudienceDemographic({ accountId: 'acc-missing-dim', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 40, listeners: 400 });

  const vm = loadPooled('acc-missing-dim');
  // age dimension pools ONLY from spotify (apple contributes nothing to age,
  // since it has no age rows) — result must be spotify's own value, not an
  // average including a fabricated 0 for apple.
  const age = vm.demographics.age.find((b) => b.bucket === '18-24');
  assert.equal(age.pct, 100, 'age pools only from the platform that actually reported it — no fabricated zero from apple');
});

test('loadPooled: platform with NO demographics rows at all is excluded from the pool cleanly (not a crash, not a null-bucket entry)', () => {
  freshDb();
  upsertAccount({ id: 'acc-no-demo-plat', name: 'No Demo Platform Artist' });
  upsertAudienceDemographic({ accountId: 'acc-no-demo-plat', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 60, listeners: 600 });
  upsertAudienceDemographic({ accountId: 'acc-no-demo-plat', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 40, listeners: 400 });
  // apple has ONLY geo rows, no demographics rows at all.
  upsertAudienceGeo({ accountId: 'acc-no-demo-plat', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'DE', name: 'Germany', listeners: 200 });

  const vm = loadPooled('acc-no-demo-plat');
  assert.deepEqual(vm.demographics.contributingPlatforms, ['spotify'], 'apple absent from demographics.contributingPlatforms (no rows)');
  assert.deepEqual(vm.geo.countrySources, ['apple'], 'apple present in geo.countrySources (has geo rows)');
});

test('loadPooled: segments (Spotify listener-type) dimension pools with the same weighted rule as gender/age', () => {
  freshDb();
  upsertAccount({ id: 'acc-segments', name: 'Segments Artist' });
  upsertAudienceDemographic({ accountId: 'acc-segments', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'segments', bucket: 'Casual', pct: 70, listeners: 7000 });
  upsertAudienceDemographic({ accountId: 'acc-segments', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'segments', bucket: 'Super', pct: 30, listeners: 3000 });

  const vm = loadPooled('acc-segments');
  const casual = vm.demographics.segments.find((b) => b.bucket === 'Casual');
  assert.equal(casual.pct, 70);
});

test('loadPooled: geo pooling with a single platform passes through unchanged', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-single', name: 'Geo Single Artist' });
  upsertAudienceGeo({ accountId: 'acc-geo-single', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 1000 });

  const vm = loadPooled('acc-geo-single');
  assert.equal(vm.geo.countries.length, 1);
  assert.equal(vm.geo.countries[0].listeners, 1000);
});

// S7-FIX-2 bug 1 regression — live-verified against a real production DB
// clone (MC3/Apple): a platform's `country` and `city` geo scopes can be
// captured on genuinely different dates (Apple's country scope landed
// 2026-06-10 and was never re-captured; its city scope kept refreshing
// weekly through 2026-07-04). The old query found ONE global MAX(captured_at)
// per platform_key and only fetched rows at that single date — so a scope
// whose own latest capture predated another scope's latest capture was
// silently dropped entirely, even though no newer capture of that scope
// exists to supersede it. This undercounted the pooled country total by the
// dropped platform's full contribution (live case: Apple's 1200 United
// States listeners vanished from the pooled total, understating "United
// States" by ~44%) and made the D5 capability map misreport a genuinely
// available (just older) scope as 'not-captured-yet'.
test('loadPooled: a platform whose country scope is OLDER than its city scope still contributes both (per-scope latest window, not one global latest per platform)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-geo-skew', name: 'Geo Skew Artist' });
  seedSnapshot(db, 'acc-geo-skew', 'apple');
  seedSnapshot(db, 'acc-geo-skew', 'spotify');
  // Apple's country scope: older capture, never superseded.
  upsertAudienceGeo({ accountId: 'acc-geo-skew', platformKey: 'apple', capturedAt: '2026-06-10T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 1200 });
  // Apple's city scope: much newer capture (same platform, different scope).
  upsertAudienceGeo({ accountId: 'acc-geo-skew', platformKey: 'apple', capturedAt: '2026-07-04T00:00:00Z', scope: 'city', code: null, name: 'Tokyo', region: 'Tokyo', listeners: 178 });
  // A second platform also contributing to "United States" — the pooled bug
  // manifested as UNDERCOUNTING, so this proves the merge still adds both.
  upsertAudienceGeo({ accountId: 'acc-geo-skew', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 300 });

  const geoVM = loadAudienceGeo('acc-geo-skew');
  const apple = geoVM.platforms.find((p) => p.platformKey === 'apple');
  assert.ok(apple, 'apple appears in the geo VM');
  const appleCountry = apple.scopes.find((s) => s.scope === 'country');
  const appleCity = apple.scopes.find((s) => s.scope === 'city');
  assert.ok(appleCountry, 'apple keeps its OLDER country scope, not dropped by the newer city capture');
  assert.equal(appleCountry.entries[0].listeners, 1200);
  assert.ok(appleCity, 'apple also keeps its newer city scope');
  assert.equal(appleCity.entries[0].listeners, 178);
  // Top-level capturedAt reads as the MOST RECENT of the platform's scopes.
  assert.equal(apple.capturedAt, '2026-07-04T00:00:00Z');

  const vm = loadPooled('acc-geo-skew');
  const us = vm.geo.countries.find((c) => c.code === 'US');
  assert.ok(us, 'United States appears in the pooled countries');
  assert.equal(us.listeners, 1500, 'pooled US total = apple(1200) + spotify(300), not just spotify alone');

  // D5 capability map: apple's geoCountry must read 'available' (it WAS
  // captured, just not on the platform's most-recent run) — never
  // 'not-captured-yet', which would misreport a real, standing capture as a
  // transient fetch failure.
  const appleCap = vm.capability.platforms.find((p) => p.platformKey === 'apple');
  assert.equal(appleCap.geoCountry, 'available');
  assert.equal(appleCap.geoCity, 'available');
});

test('loadPooled: discovery (sources) pools by equal-weight pct average across platforms', () => {
  freshDb();
  upsertAccount({ id: 'acc-discovery', name: 'Discovery Artist' });
  upsertAudienceSource({ accountId: 'acc-discovery', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', source: 'Playlist', percentage: 40 });
  upsertAudienceSource({ accountId: 'acc-discovery', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', source: 'Playlist', percentage: 20 });

  const vm = loadPooled('acc-discovery');
  const playlist = vm.discovery.segments.find((s) => s.source === 'Playlist');
  assert.equal(playlist.pct, 30, 'discovery pools as equal-weight pct average (40+20)/2');
  assert.deepEqual(vm.discovery.contributingPlatforms, ['apple', 'spotify']);
});

test('loadPooled: discovery honest-empty when no audience_sources rows exist', () => {
  freshDb();
  upsertAccount({ id: 'acc-no-sources', name: 'No Sources Artist' });
  upsertAudienceDemographic({ accountId: 'acc-no-sources', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 50, listeners: 500 });

  const vm = loadPooled('acc-no-sources');
  assert.equal(vm.discovery, null, 'no sources rows → discovery null, not fabricated');
  assert.ok(vm.demographics, 'demographics still present independently');
});

// ─────────────────────────────────────────────────────────────────────────────
// PERIOD SCOPING (post-052).
//
// Before migration 052, `period` was not part of either audience table's UNIQUE
// key, so two analytics windows captured on the same day overwrote each other
// and every latest-window read held exactly ONE period per (platform, scope /
// dimension) — as an accident of the constraint, not by design. Both pooling
// functions were written against that accident and were period-BLIND:
//
//   * _poolDemographics picked its dimension with `dims.find(d => d.dimension
//     === 'age')`, which returns whichever period the reader emitted FIRST.
//   * _poolGeo iterated every scope entry and pushed all of them into one
//     accumulator, so two windows of the same country were SUMMED — 7-day
//     listeners added to 28-day listeners, a total describing no window at all.
//
// 052 made the two windows coexist as real rows, which turned both defects live.
// The rule now: ONE period per (platform, scope/dimension), chosen by the
// documented order (28-day family first — the only span every platform reports —
// then shortest span, then the unspecified '', then bytewise), never mixed,
// never summed, and always disclosed on `periods[]` including the windows that
// LOST the selection.
// ─────────────────────────────────────────────────────────────────────────────

test('loadPooled: two geo periods in ONE capture are never SUMMED — one is pooled, the other is disclosed', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo-2period', name: 'Two Period Geo Artist' });
  // The exact post-052 shape: Amazon reports the same country under both of its
  // windows in a single capture. Pre-fix these two rows were both pushed into
  // the country accumulator and summed to 534 + 1200 = 1734 "listeners" — a
  // number for a window that does not exist.
  upsertAudienceGeo({ accountId: 'acc-geo-2period', platformKey: 'amazon', capturedAt: '2026-08-17T00:00:00Z', period: 'last_7_days', scope: 'country', code: 'US', name: 'United States', listeners: 534 });
  upsertAudienceGeo({ accountId: 'acc-geo-2period', platformKey: 'amazon', capturedAt: '2026-08-17T00:00:00Z', period: 'last_28_days', scope: 'country', code: 'US', name: 'United States', listeners: 1200 });

  const vm = loadPooled('acc-geo-2period');
  const us = vm.geo.countries.find((c) => c.code === 'US');
  assert.ok(us, 'United States is pooled');
  assert.equal(us.listeners, 1200,
    'pooled US = the 28-day window ALONE (1200). 1734 would be 7-day + 28-day summed, '
    + 'which is the defect; 534 would be the 7-day window silently winning.');
  assert.equal(vm.geo.countries.length, 1, 'one country row, not one per window');

  assert.deepEqual(vm.geo.periods, [
    { platformKey: 'amazon', scope: 'country', period: 'last_28_days', alternatePeriods: ['last_7_days'] },
  ], 'the pooled window is named AND the declined window is named — neither is silent');
});

test('loadPooled: two demographics periods in ONE capture — 28-day is pooled, 12month is DISCLOSED, not silently lost', () => {
  freshDb();
  upsertAccount({ id: 'acc-demo-2period', name: 'Two Period Demo Artist' });
  // Spotify's own two windows, the case migration 052's header calls out by
  // name ("Spotify demographics under `28day` and then `12month`").
  upsertAudienceDemographic({ accountId: 'acc-demo-2period', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '28day', dimension: 'age', bucket: '18-24', pct: 60, listeners: 6000 });
  upsertAudienceDemographic({ accountId: 'acc-demo-2period', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '28day', dimension: 'age', bucket: '25-34', pct: 40, listeners: 4000 });
  upsertAudienceDemographic({ accountId: 'acc-demo-2period', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '12month', dimension: 'age', bucket: '18-24', pct: 10, listeners: 1000 });
  upsertAudienceDemographic({ accountId: 'acc-demo-2period', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '12month', dimension: 'age', bucket: '25-34', pct: 90, listeners: 9000 });

  const vm = loadPooled('acc-demo-2period');
  const young = vm.demographics.age.find((b) => b.bucket === '18-24');
  const older = vm.demographics.age.find((b) => b.bucket === '25-34');
  assert.equal(young.pct, 60, 'the 28-day window alone — never an average of two windows');
  assert.equal(older.pct, 40);
  assert.equal(young.listeners, 6000, 'listeners come from ONE window, never 6000 + 1000');
  assert.equal(vm.demographics.age.length, 2, 'two buckets, not four');

  // 12month is REFUSED, and says so. This is the "must not be silently lost"
  // half of the requirement: the output states which window it answered with
  // and which window it declined.
  assert.deepEqual(vm.demographics.periods, [
    { platformKey: 'spotify', dimension: 'age', period: '28day', alternatePeriods: ['12month'] },
  ]);
});

test('loadPooled: period selection is deterministic under reversed insertion order', () => {
  // The defect was order-dependence (`.find()` over SQL row order). Seeding the
  // SAME two windows in the opposite order must produce the SAME answer.
  freshDb();
  upsertAccount({ id: 'acc-order-a', name: 'Order A' });
  upsertAudienceDemographic({ accountId: 'acc-order-a', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '12month', dimension: 'gender', bucket: 'female', pct: 10, listeners: 100 });
  upsertAudienceDemographic({ accountId: 'acc-order-a', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '28day', dimension: 'gender', bucket: 'female', pct: 70, listeners: 700 });
  const a = loadPooled('acc-order-a');

  freshDb();
  upsertAccount({ id: 'acc-order-b', name: 'Order B' });
  upsertAudienceDemographic({ accountId: 'acc-order-b', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '28day', dimension: 'gender', bucket: 'female', pct: 70, listeners: 700 });
  upsertAudienceDemographic({ accountId: 'acc-order-b', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: '12month', dimension: 'gender', bucket: 'female', pct: 10, listeners: 100 });
  const b = loadPooled('acc-order-b');

  assert.deepEqual(a.demographics.gender, b.demographics.gender);
  assert.deepEqual(a.demographics.periods, b.demographics.periods);
  assert.equal(a.demographics.gender[0].pct, 70);
});

test('loadPooled: a platform with no 28-day window pools its SHORTEST span, and still says so', () => {
  freshDb();
  upsertAccount({ id: 'acc-no-28', name: 'No 28-day Artist' });
  // Pandora's real vocabulary on the owner's DB: 'l28' and 'lifetime'. Drop the
  // 28-day one and 'lifetime' must win over nothing — but when the choice is
  // between a 7-day and a lifetime window, nearest-to-now wins.
  upsertAudienceGeo({ accountId: 'acc-no-28', platformKey: 'pandora', capturedAt: '2026-08-17T00:00:00Z', period: 'lifetime', scope: 'country', code: 'US', name: 'United States', listeners: 9000 });
  upsertAudienceGeo({ accountId: 'acc-no-28', platformKey: 'pandora', capturedAt: '2026-08-17T00:00:00Z', period: 'l7', scope: 'country', code: 'US', name: 'United States', listeners: 12 });

  const vm = loadPooled('acc-no-28');
  assert.equal(vm.geo.countries[0].listeners, 12, 'shortest span wins when no 28-day window exists');
  assert.deepEqual(vm.geo.periods, [
    { platformKey: 'pandora', scope: 'country', period: 'l7', alternatePeriods: ['lifetime'] },
  ]);
});

test('loadPooled: single-period data is unchanged by period scoping, and discloses the one window', () => {
  // Today's live data has exactly one period per (platform, scope). The fix must
  // be a no-op on it — the numbers below are the pre-fix numbers.
  freshDb();
  upsertAccount({ id: 'acc-one-period', name: 'One Period Artist' });
  upsertAudienceGeo({ accountId: 'acc-one-period', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', period: 'last_28_days', scope: 'country', code: 'US', name: 'United States', listeners: 1000 });
  upsertAudienceGeo({ accountId: 'acc-one-period', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', period: 'l28', scope: 'country', code: 'USA', name: 'United States', listeners: 500 });

  const vm = loadPooled('acc-one-period');
  const us = vm.geo.countries.find((c) => c.code === 'US');
  assert.equal(us.listeners, 1500, 'cross-platform pooling of one window each is untouched');
  assert.deepEqual(vm.geo.periods, [
    { platformKey: 'apple', scope: 'country', period: 'l28', alternatePeriods: [] },
    { platformKey: 'spotify', scope: 'country', period: 'last_28_days', alternatePeriods: [] },
  ], 'one window, no alternates — and the window is still named');
});

// ─────────────────────────────────────────────────────────────────────────────
// Three-state capability map (D5) — available / not-provided-by-platform /
// not-captured-yet. Never conflate transient-empty with structural absence.
// ─────────────────────────────────────────────────────────────────────────────

test('capability map: platform never connected (no daily_snapshots row) is OMITTED, not listed as any state', () => {
  freshDb();
  upsertAccount({ id: 'acc-cap-none', name: 'Cap None Artist' });
  const vm = loadPooled('acc-cap-none');
  assert.deepEqual(vm.capability.platforms, [], 'no connected platform → empty list, nothing fabricated');
});

test('capability map: connected + has rows → available (not fetch-failed, not not-provided)', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-avail', name: 'Cap Available Artist' });
  seedSnapshot(db, 'acc-cap-avail', 'spotify');
  upsertAudienceDemographic({ accountId: 'acc-cap-avail', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 50, listeners: 500 });
  upsertAudienceGeo({ accountId: 'acc-cap-avail', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 500 });

  const vm = loadPooled('acc-cap-avail');
  const spotify = vm.capability.platforms.find((p) => p.platformKey === 'spotify');
  assert.equal(spotify.demographics, 'available');
  assert.equal(spotify.geoCountry, 'available');
});

test('capability map: connected but no rows captured yet (transient/fetch-failed) → not-captured-yet, NEVER not-provided-by-platform', () => {
  // This is the DATA-INVENTORY §live-db streaming-gap reality named in wave
  // verification item 2 (Delia/apple 1/30, MC3/amazon 2/30): a platform that
  // structurally CAN provide the dimension (CAPABILITY says true) but simply
  // has not had a successful capture yet must read as "not captured yet",
  // never be misreported as "not provided" (which would falsely claim the
  // platform structurally can't do it).
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-pending', name: 'Cap Pending Artist' });
  seedSnapshot(db, 'acc-cap-pending', 'apple'); // connected — daily_snapshots row exists
  // Deliberately NO audience_demographics / audience_geo rows for apple.

  const vm = loadPooled('acc-cap-pending');
  const apple = vm.capability.platforms.find((p) => p.platformKey === 'apple');
  assert.ok(apple, 'apple appears in the capability map (connected)');
  assert.equal(apple.demographics, 'not-captured-yet', 'apple CAN provide demographics but has none captured — not-captured-yet, not not-provided-by-platform');
  assert.notEqual(apple.demographics, 'not-provided-by-platform', 'must never conflate transient-empty with structural absence');
});

test('capability map: Amazon (structurally cannot provide demographics) → not-provided-by-platform even when connected', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-amazon', name: 'Cap Amazon Artist' });
  seedSnapshot(db, 'acc-cap-amazon', 'amazon');

  const vm = loadPooled('acc-cap-amazon');
  const amazon = vm.capability.platforms.find((p) => p.platformKey === 'amazon');
  assert.equal(amazon.demographics, 'not-provided-by-platform', 'Amazon structurally never reports demographics');
  // geoCountry IS provided by Amazon (per CAPABILITY), just not yet captured.
  assert.equal(amazon.geoCountry, 'not-captured-yet');
  assert.equal(amazon.geoCityPartial, true, 'Amazon geoCity is partial coverage per CAPABILITY');
});

test('capability map: Pandora us-only geo marked partial (not missing) once captured', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-pandora', name: 'Cap Pandora Artist' });
  seedSnapshot(db, 'acc-cap-pandora', 'pandora');
  upsertAudienceGeo({ accountId: 'acc-cap-pandora', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 300 });

  const vm = loadPooled('acc-cap-pandora');
  const pandora = vm.capability.platforms.find((p) => p.platformKey === 'pandora');
  assert.equal(pandora.geoCountry, 'available', 'pandora captured its (partial/us-only) geo — state is available once rows exist');
  assert.equal(pandora.geoCountryPartial, true, 'us-only coverage is flagged as partial for the renderer caveat');
});

test('capability map: applemusic/youtubemusic platform_key aliases fold to apple/youtube for capability lookup', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-alias', name: 'Cap Alias Artist' });
  seedSnapshot(db, 'acc-cap-alias', 'applemusic');
  upsertAudienceDemographic({ accountId: 'acc-cap-alias', platformKey: 'applemusic', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 50, listeners: 500 });

  const vm = loadPooled('acc-cap-alias');
  const apple = vm.capability.platforms.find((p) => p.platformKey === 'apple');
  assert.ok(apple, 'applemusic folds to the apple capability entry');
  assert.equal(apple.demographics, 'available');
});

test('capability map: compound platform key (spotify_2) folds to base spotify for capability lookup', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-compound', name: 'Cap Compound Artist' });
  seedSnapshot(db, 'acc-cap-compound', 'spotify_2');

  const vm = loadPooled('acc-cap-compound');
  const spotify = vm.capability.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(spotify, 'spotify_2 folds to base spotify entry');
  assert.equal(spotify.demographics, 'not-captured-yet', 'connected via compound key, no rows yet');
});

test('capability map: multiple connected platforms each get independent per-dimension states', () => {
  freshDb();
  const db = getDb();
  upsertAccount({ id: 'acc-cap-multi', name: 'Cap Multi Artist' });
  seedSnapshot(db, 'acc-cap-multi', 'spotify');
  seedSnapshot(db, 'acc-cap-multi', 'amazon');
  seedSnapshot(db, 'acc-cap-multi', 'youtube');
  upsertAudienceDemographic({ accountId: 'acc-cap-multi', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 50, listeners: 500 });
  upsertAudienceGeo({ accountId: 'acc-cap-multi', platformKey: 'youtube', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 200 });

  const vm = loadPooled('acc-cap-multi');
  assert.equal(vm.capability.platforms.length, 3);

  const spotify = vm.capability.platforms.find((p) => p.platformKey === 'spotify');
  const amazon = vm.capability.platforms.find((p) => p.platformKey === 'amazon');
  const youtube = vm.capability.platforms.find((p) => p.platformKey === 'youtube');

  assert.equal(spotify.demographics, 'available');
  assert.equal(spotify.geoCountry, 'not-captured-yet');

  assert.equal(amazon.demographics, 'not-provided-by-platform');
  assert.equal(amazon.geoCountry, 'not-captured-yet');

  assert.equal(youtube.geoCountry, 'available');
  assert.equal(youtube.geoCity, 'not-provided-by-platform', 'youtube geoCity is structurally false');
  assert.equal(youtube.demographics, 'not-captured-yet');
});
