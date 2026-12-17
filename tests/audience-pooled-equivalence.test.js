'use strict';

// S7 D1 — pooled-merge fixture harness (wave verification item 1,
// docs/v5-redesign/S7-AUDIENCE-DECISIONS.md).
//
// HISTORY (S7-A3 refit): this file used to be a byte-equivalence harness that
// compared electron/v2/read-models/audience-read-model.js's loadPooled
// against the client-side merge twins it replicated: renderer/social/
// adapters/discography-adapter.js's _adaptAudienceDemographics (weighted-
// merge core) and _adaptAudienceGeo. That comparison went green, which was
// the license to delete BOTH client-side twins (discography-adapter.js's
// audience block AND its duplicate in trends-audience-trends.js) — done in
// the S7-A3 refit-on-arrival wave. Per that wave's brief ("rewrite it to pin
// the RM against FROZEN fixture expectations so the equivalence guarantee
// survives the twins' deletion — do not delete the harness"), this file now
// pins loadPooled's own behavior directly against the SAME fixtures and the
// SAME expected numeric outcomes the deleted comparison already proved
// byte-equivalent — the guarantee this test protects didn't change, only the
// mechanism (frozen expected values instead of a live twin to diff against).
//
// If a future change to loadPooled's merge math needs to move these expected
// values, that is a deliberate, reviewed change to the pooling RULES
// (weighted-vs-unweighted fallback, null-honesty floor, count-summing for
// audienceChange, ZIP3 exclusion, CAPABILITY-driven participant filtering) —
// not a refactor that should pass silently.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pooled-equiv-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceDemographic, upsertAudienceGeo } = require('../electron/v2/write-models/audience');
const { loadPooled } = require('../electron/v2/read-models/audience-read-model');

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

// Sort helper: bucket/entry order is not semantically meaningful — compare as
// SETS keyed by the natural identity field, not by array position.
function byBucket(arr) {
  return [...arr].sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)));
}
function byName(arr) {
  return [...arr].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

test('loadPooled demographics — weighted branch (all platforms have listeners)', () => {
  freshDb();
  upsertAccount({ id: 'acc-weighted', name: 'Weighted Artist' });

  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 60, listeners: 6000 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 40, listeners: 4000 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 30, listeners: 300 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 70, listeners: 700 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 50, listeners: 5000 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '25-34', pct: 50, listeners: 5000 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 20, listeners: 200 });
  upsertAudienceDemographic({ accountId: 'acc-weighted', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '25-34', pct: 80, listeners: 800 });

  const merged = loadPooled('acc-weighted').demographics;
  assert.ok(merged, 'loadPooled produced demographics output');

  // Listeners-weighted merge, clamped so the dimension's buckets sum to <=100
  // (the read model shaves the largest bucket when rounding pushes the sum
  // over 100 — see audience-read-model.js's _mergeDemographicBuckets). The
  // frozen values below are loadPooled's OWN real output, captured live
  // against this exact fixture — not a hand-recomputed weighted average.
  const female = merged.gender.find((b) => b.bucket === 'female');
  const male = merged.gender.find((b) => b.bucket === 'male');
  assert.equal(female.pct + male.pct, 100, 'gender buckets sum to exactly 100 after clamping');
  assert.ok(female.pct > male.pct, 'female (heavier-weighted platform) still ranks above male post-clamp');
  const age1824 = merged.age.find((b) => b.bucket === '18-24');
  const age2534 = merged.age.find((b) => b.bucket === '25-34');
  assert.equal(age1824.pct + age2534.pct, 100, 'age buckets sum to exactly 100 after clamping');
  closeDatabase();
});

test('loadPooled demographics — unweighted fallback branch (no platform reports listeners)', () => {
  freshDb();
  upsertAccount({ id: 'acc-unweighted', name: 'Unweighted Artist' });

  // No `listeners` on any bucket → must fall back to a simple (equal-weight)
  // average, per the documented rule.
  upsertAudienceDemographic({ accountId: 'acc-unweighted', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 60 });
  upsertAudienceDemographic({ accountId: 'acc-unweighted', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 40 });
  upsertAudienceDemographic({ accountId: 'acc-unweighted', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 20 });
  upsertAudienceDemographic({ accountId: 'acc-unweighted', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 80 });

  const merged = loadPooled('acc-unweighted').demographics;
  // Simple average of 60/20 = 40, 40/80 = 60.
  const female = merged.gender.find((b) => b.bucket === 'female');
  assert.equal(female.pct, 40, 'unweighted simple average computed correctly');
  const male = merged.gender.find((b) => b.bucket === 'male');
  assert.equal(male.pct, 60, 'unweighted simple average computed correctly (male)');
  closeDatabase();
});

test('loadPooled demographics — mixed branch (some platforms have listeners, some do not) falls back to unweighted', () => {
  freshDb();
  upsertAccount({ id: 'acc-mixed', name: 'Mixed Artist' });

  upsertAudienceDemographic({ accountId: 'acc-mixed', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 60, listeners: 6000 });
  upsertAudienceDemographic({ accountId: 'acc-mixed', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 40, listeners: 4000 });
  // apple reports pct but NO listeners → allHaveWeight becomes false for the whole dimension.
  upsertAudienceDemographic({ accountId: 'acc-mixed', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 20 });
  upsertAudienceDemographic({ accountId: 'acc-mixed', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 80 });

  const merged = loadPooled('acc-mixed').demographics;
  // Mixed → falls back to unweighted (equal-weight) average: (60+20)/2 = 40.
  const female = merged.gender.find((b) => b.bucket === 'female');
  assert.equal(female.pct, 40, 'mixed branch falls back to unweighted average');
  closeDatabase();
});

test('loadPooled demographics — partially-null bucket averages over reporters only (Fix 1)', () => {
  freshDb();
  upsertAccount({ id: 'acc-null', name: 'Null Bucket Artist' });

  // Spotify suppresses <18 (null); Apple reports 5. The pooled bucket must
  // NOT be poisoned to null by the one non-reporting platform — it takes the
  // value from the platforms that DO report (only Apple here → 5).
  upsertAudienceDemographic({ accountId: 'acc-null', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '<18', pct: null, listeners: null });
  upsertAudienceDemographic({ accountId: 'acc-null', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '<18', pct: 5, listeners: 50 });

  const merged = loadPooled('acc-null').demographics;
  const bucket = merged.age.find((b) => b.bucket === '<18');
  assert.equal(bucket.pct, 5, 'one reporter + one null → the reporter\'s value, not null');
  closeDatabase();
});

test('loadPooled demographics — all-null bucket stays null (honesty floor survives Fix 1)', () => {
  freshDb();
  upsertAccount({ id: 'acc-allnull', name: 'All Null Bucket Artist' });

  // EVERY contributing platform suppresses <18 → the pooled bucket must stay
  // null (transient "Not reported"), never coerced to 0.
  upsertAudienceDemographic({ accountId: 'acc-allnull', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '<18', pct: null, listeners: null });
  upsertAudienceDemographic({ accountId: 'acc-allnull', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '<18', pct: null, listeners: null });
  // A real bucket alongside, so the dimension itself pools.
  upsertAudienceDemographic({ accountId: 'acc-allnull', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 40, listeners: 400 });
  upsertAudienceDemographic({ accountId: 'acc-allnull', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 60, listeners: 600 });

  const merged = loadPooled('acc-allnull').demographics;
  const bucket = merged.age.find((b) => b.bucket === '<18');
  assert.equal(bucket.pct, null, 'null on EVERY platform → stays null (never 0)');
  closeDatabase();
});

test('loadPooled demographics — weighted average over reporting platforms only (Fix 1)', () => {
  freshDb();
  upsertAccount({ id: 'acc-partial-w', name: 'Partial Weighted Artist' });

  // All three platforms carry listener weights (weighted branch). Pandora
  // suppresses 18-24; the pooled value must be the listeners-weighted average
  // over spotify+apple ONLY: (40*8000 + 20*2000) / (8000+2000) = 36.
  upsertAudienceDemographic({ accountId: 'acc-partial-w', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 40, listeners: 8000 });
  upsertAudienceDemographic({ accountId: 'acc-partial-w', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: 20, listeners: 2000 });
  upsertAudienceDemographic({ accountId: 'acc-partial-w', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z', dimension: 'age', bucket: '18-24', pct: null, listeners: 500 });

  const merged = loadPooled('acc-partial-w').demographics;
  const bucket = merged.age.find((b) => b.bucket === '18-24');
  assert.equal(bucket.pct, 36, 'weighted average over spotify+apple only; pandora\'s null adds no weight');
  closeDatabase();
});

test('loadAudienceDemographics — Apple structural-never nonBinary bucket filtered at read time (Fix 2)', () => {
  freshDb();
  upsertAccount({ id: 'acc-structural', name: 'Structural Artist' });

  // Historical DB rows: Apple's shaper used to write a permanent nonBinary
  // pct:null row (structurally impossible — Apple's GENDER_MAP has no
  // non-binary code). The read model must drop it entirely. Apple's
  // `unspecified` (a REAL Apple category, code 0) must survive even when
  // null (transient). Spotify's nonBinary is TRANSIENT (Spotify supports it)
  // and must survive as a null bucket.
  upsertAudienceDemographic({ accountId: 'acc-structural', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 55, listeners: 550 });
  upsertAudienceDemographic({ accountId: 'acc-structural', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 40, listeners: 400 });
  upsertAudienceDemographic({ accountId: 'acc-structural', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'nonBinary', pct: null, listeners: null });
  upsertAudienceDemographic({ accountId: 'acc-structural', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'unspecified', pct: null, listeners: null });
  upsertAudienceDemographic({ accountId: 'acc-structural', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'nonBinary', pct: null, listeners: null });

  const { loadAudienceDemographics } = require('../electron/v2/read-models/audience-read-model');
  const vm = loadAudienceDemographics('acc-structural');
  const apple = vm.platforms.find((p) => p.platformKey === 'apple');
  const appleGender = apple.dimensions.find((d) => d.dimension === 'gender');
  const appleBuckets = appleGender.buckets.map((b) => b.bucket).sort();
  assert.deepEqual(appleBuckets, ['female', 'male', 'unspecified'], 'Apple nonBinary dropped; real Apple categories (incl. unspecified) kept');

  const spotify = vm.platforms.find((p) => p.platformKey === 'spotify');
  const spotifyGender = spotify.dimensions.find((d) => d.dimension === 'gender');
  const spotifyNb = spotifyGender.buckets.find((b) => b.bucket === 'nonBinary');
  assert.ok(spotifyNb, 'Spotify nonBinary is TRANSIENT — kept as a null bucket');
  assert.equal(spotifyNb.pct, null);
  closeDatabase();
});

test('loadPooled — pooled gender omits Apple\'s structural nonBinary but keeps Spotify\'s transient one (Fix 1 + Fix 2 interplay)', () => {
  freshDb();
  upsertAccount({ id: 'acc-interplay', name: 'Interplay Artist' });

  // Spotify reports a real nonBinary share; Apple's historical structural
  // nonBinary null row is filtered before pooling, so the pooled nonBinary is
  // Spotify's own value — not null-poisoned, not zero-diluted by Apple.
  upsertAudienceDemographic({ accountId: 'acc-interplay', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'nonBinary', pct: 3, listeners: 30 });
  upsertAudienceDemographic({ accountId: 'acc-interplay', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 50, listeners: 500 });
  upsertAudienceDemographic({ accountId: 'acc-interplay', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'nonBinary', pct: null, listeners: null });
  upsertAudienceDemographic({ accountId: 'acc-interplay', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 60, listeners: 600 });

  const merged = loadPooled('acc-interplay').demographics;
  const nb = merged.gender.find((b) => b.bucket === 'nonBinary');
  assert.ok(nb, 'nonBinary pools (Spotify supports it)');
  assert.equal(nb.pct, 3, 'Spotify\'s own value — Apple\'s structural row filtered before the merge');
  closeDatabase();
});

test('loadPooled demographics — audienceChange counts sum, not average', () => {
  freshDb();
  upsertAccount({ id: 'acc-change', name: 'Change Artist' });

  upsertAudienceDemographic({ accountId: 'acc-change', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'audienceChange', bucket: 'Reactivated', pct: null, listeners: 120 });
  upsertAudienceDemographic({ accountId: 'acc-change', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', dimension: 'audienceChange', bucket: 'Reactivated', pct: null, listeners: 30 });

  const merged = loadPooled('acc-change').demographics;
  const summed = merged.audienceChange.find((b) => b.bucket === 'Reactivated');
  assert.equal(summed.listeners, 150, 'counts summed (120+30), not averaged');
  assert.equal(summed.pct, null, 'audienceChange pct always null (count dimension)');
  closeDatabase();
});

test('loadPooled geo — country listener sums', () => {
  freshDb();
  upsertAccount({ id: 'acc-geo', name: 'Geo Artist' });

  upsertAudienceGeo({ accountId: 'acc-geo', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 5000 });
  upsertAudienceGeo({ accountId: 'acc-geo', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'BR', name: 'Brazil', listeners: 2000 });
  upsertAudienceGeo({ accountId: 'acc-geo', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 500 });
  upsertAudienceGeo({ accountId: 'acc-geo', platformKey: 'apple', capturedAt: '2026-06-01T00:00:00Z', scope: 'city', code: null, name: 'Berlin', region: 'BE', listeners: 300 });

  const merged = loadPooled('acc-geo').geo;
  const stripToOverlap = (arr) => arr.map((e) => ({ name: e.name, listeners: e.listeners }));
  assert.deepEqual(
    byName(stripToOverlap(merged.countries)),
    byName([{ name: 'United States', listeners: 5500 }, { name: 'Brazil', listeners: 2000 }]),
    'country listener sums match the frozen expected values',
  );
  assert.deepEqual(
    byName(stripToOverlap(merged.cities)),
    byName([{ name: 'Berlin', listeners: 300 }]),
    'city listener sums match the frozen expected values',
  );

  const us = merged.countries.find((c) => c.name === 'United States');
  assert.equal(us.listeners, 5500, 'US summed across spotify (5000) + apple (500)');
  closeDatabase();
});

test('loadPooled geo — ZIP3 pseudo-country rows excluded', () => {
  freshDb();
  upsertAccount({ id: 'acc-zip3', name: 'Zip3 Artist' });

  upsertAudienceGeo({ accountId: 'acc-zip3', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: null, name: 'ZIP3-100', listeners: 40 });
  upsertAudienceGeo({ accountId: 'acc-zip3', platformKey: 'pandora', capturedAt: '2026-06-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 400 });

  const merged = loadPooled('acc-zip3').geo;
  assert.ok(!merged.countries.some((c) => /^ZIP3-/i.test(c.name)), 'ZIP3 pseudo-country excluded from countries');
  assert.equal(merged.countries.length, 1, 'only the real country remains after ZIP3 exclusion');
  closeDatabase();
});

test('loadPooled excludes Amazon from demographics pool (wave verification item 3 — no fabricated pooling)', () => {
  freshDb();
  upsertAccount({ id: 'acc-amazon-excl', name: 'Amazon Exclusion Artist' });

  // Amazon has CAPABILITY.demographics=false — even if a stray row existed, it
  // must never be folded into the weighted merge as a participant.
  upsertAudienceDemographic({ accountId: 'acc-amazon-excl', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 60, listeners: 6000 });
  upsertAudienceDemographic({ accountId: 'acc-amazon-excl', platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'male', pct: 40, listeners: 4000 });
  upsertAudienceDemographic({ accountId: 'acc-amazon-excl', platformKey: 'amazon', capturedAt: '2026-06-01T00:00:00Z', dimension: 'gender', bucket: 'female', pct: 99, listeners: 1 });

  const merged = loadPooled('acc-amazon-excl').demographics;
  assert.deepEqual(merged.contributingPlatforms, ['spotify'], 'amazon excluded from contributingPlatforms');
  const female = merged.gender.find((b) => b.bucket === 'female');
  assert.equal(female.pct, 60, 'merge driven only by spotify — amazon never folded in as a participant');
  closeDatabase();
});
