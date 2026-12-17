'use strict';

// perf 1.5.2 · unit 3.5b — durability test for _prepareIntervalScoring.
//
// loadDrivers now computes the profile-INDEPENDENT half of rise detection
// (_prepareIntervalScoring) exactly ONCE per (series, temporalType) and hands
// the result to detectRises for all three sensitivity profiles via
// opts.prepared. detectRises still computes the same thing itself when no
// prepared block is supplied — that is the whole point: a direct caller (or a
// future refactor that forgets to pass `prepared`) must see IDENTICAL output
// either way.
//
// This file pins that equivalence directly, over one shared prepared block,
// for all three profiles — the exact scenario loadDrivers relies on.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detectRises,
  PROFILES,
  PROFILE_IDS,
  MIN_COMPARABLE_INTERVALS,
  _prepareIntervalScoring,
} = require('../electron/v2/read-models/drivers-read-model');

const DAY = 86400000;
const plus = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY)
  .toISOString().slice(0, 10);

// A synthetic 'level' series with enough intervals to actually score (mirrors
// tests/drivers-read-model.test.js's seedSpikeSeries: a varied, deterministic
// baseline — a non-zero MAD is required or every interval's gap bucket is
// unscorable — followed by a clean upward spike at the end).
function buildSeries({ baselineIntervals = 24, spike = 4000, endDate = '2026-05-20' } = {}) {
  const values = [];
  let level = 10000;
  for (let i = 0; i <= baselineIntervals; i++) {
    level += 40 + ((i * 17) % 25); // deterministic, varied (non-zero MAD)
    values.push(level);
  }
  values.push(level + spike);
  const start = plus(endDate, -(values.length - 1));
  return values.map((v, i) => ({ date: plus(start, i), value: v }));
}

test('_prepareIntervalScoring is exported for direct construction of a shared prepared block', () => {
  assert.equal(typeof _prepareIntervalScoring, 'function');
});

test('detectRises(series, type, profile) === detectRises(series, type, profile, {prepared}) for every profile, over ONE shared prepared block', () => {
  const series = buildSeries({ baselineIntervals: MIN_COMPARABLE_INTERVALS + 16 });
  const temporalType = 'level';

  // Computed exactly once, exactly as loadDrivers does via `ctx.prepared`.
  const prepared = _prepareIntervalScoring(series, temporalType);
  assert.equal(prepared.insufficient, false, 'the fixture must be scorable at all');
  assert.ok(prepared.scoredIntervals > 0, 'the fixture must produce at least one scored interval');

  for (const id of PROFILE_IDS) {
    const profile = PROFILES[id];
    const withoutPrepared = detectRises(series, temporalType, profile);
    const withSharedPrepared = detectRises(series, temporalType, profile, { prepared });
    assert.deepEqual(
      withSharedPrepared, withoutPrepared,
      `profile "${id}" diverged when reusing a shared prepared block`,
    );
    // Not a vacuous fixture: at least the loosest settings should be exercising
    // real candidate paths (rises present) for this to be a meaningful pin.
  }

  // At least one profile actually found the spike, so the equality above is not
  // trivially comparing two empty results.
  const anyRises = PROFILE_IDS.some((id) => {
    const r = detectRises(series, temporalType, PROFILES[id], { prepared });
    return r.rises && r.rises.length > 0;
  });
  assert.ok(anyRises, 'the fixture must actually produce a rise under at least one profile');
});

test('reusing the SAME prepared block across profiles never lets one profile\'s rise leak state into another\'s', () => {
  const series = buildSeries({ baselineIntervals: MIN_COMPARABLE_INTERVALS + 16 });
  const temporalType = 'level';
  const prepared = _prepareIntervalScoring(series, temporalType);

  const results = PROFILE_IDS.map(
    (id) => detectRises(series, temporalType, PROFILES[id], { prepared }),
  );

  // Mutate one profile's returned rise baseline object and confirm the shared
  // `prepared` block (and therefore every OTHER profile's already-computed
  // result) is untouched — this is exactly what the `{ ...baseline }` copy at
  // the rise-construction site exists to guarantee.
  for (const r of results) {
    for (const rise of r.rises) {
      rise.baseline.median = -999999;
      rise.baseline.gapBucket = 'tampered';
    }
  }
  for (const entry of prepared.perInterval) {
    assert.notEqual(entry.baseline.median, -999999);
    assert.notEqual(entry.baseline.gapBucket, 'tampered');
  }
});
