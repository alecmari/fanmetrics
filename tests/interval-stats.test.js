'use strict';

// Tests for electron/v2/read-models/_interval-stats.js — the interval-censoring
// toolkit the 2026-08-27 engine audit's fixes are built on.
//
// The one thing every test here is really checking: that an observation which
// spans twelve days is never treated as if it spanned one. Capture in this app
// is manual and irregular (Delia Marsh's Spotify listener series averages a
// 12.7-day gap, only 5% one-day intervals), and every day-level claim built on
// it was a fabrication.

const test = require('node:test');
const assert = require('node:assert/strict');

const IS = require('../electron/v2/read-models/_interval-stats');

const DAY = 24 * 60 * 60 * 1000;
const ms = (d) => Date.parse(`${d}T00:00:00Z`);

// ---------------------------------------------------------------------------
// observationIntervals — the temporal-type contract
// ---------------------------------------------------------------------------

test('level: adjacent captures become CENSORED intervals carrying their real gap', () => {
  const series = [
    { date: '2026-01-01', value: 1000 },
    { date: '2026-01-13', value: 1240 }, // 12-day gap — the real Delia cadence
    { date: '2026-01-14', value: 1250 },
  ];
  const ivs = IS.observationIntervals(series, 'level');
  assert.equal(ivs.length, 2, 'the first capture has nothing to difference against and is dropped');

  assert.equal(ivs[0].startDate, '2026-01-01');
  assert.equal(ivs[0].endDate, '2026-01-13');
  assert.equal(ivs[0].days, 12);
  assert.equal(ivs[0].value, 240);
  assert.equal(ivs[0].rate, 20, '240 over 12 days is 20/day — NOT a 240-in-one-day movement');
  assert.equal(ivs[0].exact, false, 'the change happened somewhere inside the gap');

  assert.equal(ivs[1].days, 1);
  assert.equal(ivs[1].rate, 10);
});

// ---------------------------------------------------------------------------
// B1b · PLATFORM ENTRY IS NOT MOVEMENT (2026-08-28 cold audit #2.2)
//
// A combined LEVEL series carries a `cohort` naming what its value is a sum OF.
// The day a platform first appears, the total gains that platform's WHOLE level
// in one step. Differencing across that step reads it as growth — on the owner's
// own database, a +347,096 'rise' the drivers engine then handed a ranked list
// of "causes" for. An interval whose two ends were sums over different sets is
// not a movement observation and is never emitted.
// ---------------------------------------------------------------------------

test('level: a platform ENTERING the cohort is censored, and the series resumes after it', () => {
  // The audit's minimal repro: a 100-follower series that a 1000-follower
  // platform joins. 100 -> 1100 must NOT read as +1000 of growth.
  const series = [
    { date: '2026-01-01', value: 100, cohort: 'a' },
    { date: '2026-01-02', value: 100, cohort: 'a' },
    { date: '2026-01-03', value: 1100, cohort: 'a|b' }, // b arrives with 1000
    { date: '2026-01-04', value: 1105, cohort: 'a|b' },
  ];
  const ivs = IS.observationIntervals(series, 'level');

  assert.deepEqual(
    ivs.map((iv) => [iv.startDate, iv.endDate, iv.value]),
    [['2026-01-01', '2026-01-02', 0], ['2026-01-03', '2026-01-04', 5]],
    'the entry interval is absent; the intervals on EITHER side of it are untouched',
  );
  assert.ok(
    !ivs.some((iv) => iv.value === 1000),
    "1100 - 100 is never emitted: the total changed what it is a total OF, it did not grow",
  );

  // The refusal is TYPED, not silent — a caller can say how much it could not read.
  assert.equal(ivs.censored.length, 1);
  assert.deepEqual(
    { ...ivs.censored[0], startMs: undefined, endMs: undefined },
    {
      startMs: undefined,
      endMs: undefined,
      startDate: '2026-01-02',
      endDate: '2026-01-03',
      days: 1,
      reason: 'platform-cohort-changed',
      cohortBefore: 'a',
      cohortAfter: 'a|b',
    },
  );
});

test('level: a SWAP of contributors censors too — the count is not the cohort', () => {
  // One platform leaves as another arrives. The member count never changes, but
  // the quantity does, completely.
  const series = [
    { date: '2026-01-01', value: 100, cohort: 'a' },
    { date: '2026-01-02', value: 900, cohort: 'b' },
    { date: '2026-01-03', value: 910, cohort: 'b' },
  ];
  const ivs = IS.observationIntervals(series, 'level');
  assert.deepEqual(ivs.map((iv) => iv.value), [10]);
  assert.equal(ivs.censored.length, 1);
  assert.equal(ivs.censored[0].cohortAfter, 'b');
});

test('level: a series with NO cohort field behaves exactly as it always did', () => {
  const series = [
    { date: '2026-01-01', value: 100 },
    { date: '2026-01-02', value: 1100 },
  ];
  const ivs = IS.observationIntervals(series, 'level');
  assert.deepEqual(ivs.map((iv) => iv.value), [1000], 'no cohort = nothing to censor');
  assert.deepEqual(ivs.censored, []);
});

test('flows are never cohort-censored — a contributor joining is a real new flow', () => {
  const series = [
    { date: '2026-01-01', value: 10, cohort: 'a' },
    { date: '2026-01-02', value: 900, cohort: 'a|b' },
  ];
  assert.deepEqual(
    IS.observationIntervals(series, 'flow-censored').map((iv) => iv.value),
    [900],
    'a flow point is already an interval observation; b contributing 890 of real flow is not a level appearing',
  );
  assert.deepEqual(
    IS.observationIntervals(series, 'flow-exact').map((iv) => iv.value),
    [10, 900],
  );
});

test('the censored list is NON-ENUMERABLE, so an interval array still deep-equals a plain one', () => {
  const ivs = IS.observationIntervals(
    [{ date: '2026-01-01', value: 1, cohort: 'a' }, { date: '2026-01-02', value: 5, cohort: 'a|b' }],
    'level',
  );
  assert.deepEqual(ivs, [], 'the array itself reads as empty — the census rides alongside, not inside');
  assert.equal(JSON.stringify(ivs), '[]');
  assert.equal(ivs.censored.length, 1);
});

test('flow-exact: a publish-date cohort is an EXACT one-day observation and is never differenced', () => {
  const series = [
    { date: '2026-01-01', value: 500 },
    { date: '2026-01-05', value: 900 },
  ];
  const ivs = IS.observationIntervals(series, 'flow-exact');
  assert.equal(ivs.length, 2, 'no point is dropped — each day stands on its own');
  assert.equal(ivs[0].value, 500);
  assert.equal(ivs[0].rate, 500, 'the value IS the day rate; differencing it would invent a movement');
  assert.equal(ivs[0].days, 1);
  assert.equal(ivs[0].exact, true);
  assert.equal(ivs[1].value, 900, 'NOT 400 — two cohorts are not a change');
});

test('flow-censored: an already-differenced series is not differenced a second time', () => {
  // trends-hub `_streamDeltas` output: each point ALREADY accrued since the
  // previous point.
  const series = [
    { date: '2026-01-01', value: 100 },
    { date: '2026-01-08', value: 700 },
  ];
  const ivs = IS.observationIntervals(series, 'flow-censored');
  assert.equal(ivs.length, 1, 'the first point has no known accrual window and is dropped');
  assert.equal(ivs[0].value, 700, 'the value is carried, NOT differenced to 600');
  assert.equal(ivs[0].days, 7);
  assert.equal(ivs[0].rate, 100);
});

test('unparseable dates and non-finite values are dropped, never coerced to 0', () => {
  const ivs = IS.observationIntervals([
    { date: '2026-01-01', value: 10 },
    { date: 'not-a-date', value: 20 },
    { date: '2026-01-02', value: null },
    { date: '2026-01-03', value: 30 },
  ], 'level');
  assert.equal(ivs.length, 1);
  assert.equal(ivs[0].startDate, '2026-01-01');
  assert.equal(ivs[0].endDate, '2026-01-03');
  assert.equal(ivs[0].value, 20);
});

// ---------------------------------------------------------------------------
// resampleRate — coverage and the uniform-within-interval assumption
// ---------------------------------------------------------------------------

test('resampleRate: a censored interval split by the window is apportioned, and SAYS SO', () => {
  const ivs = IS.observationIntervals([
    { date: '2026-01-01', value: 0 },
    { date: '2026-01-11', value: 100 },
  ], 'level'); // 10 days, 100 total, 10/day

  const half = IS.resampleRate(ivs, ms('2026-01-01'), ms('2026-01-06'));
  assert.equal(half.coveredDays, 5);
  assert.equal(half.total, 50, 'half the interval carries half its value');
  assert.equal(half.rate, 10);
  assert.equal(half.split, true);
  assert.equal(half.assumption, 'uniform-within-interval',
    'apportioning assumes a uniform rate inside the interval and must disclose it');

  const whole = IS.resampleRate(ivs, ms('2026-01-01'), ms('2026-01-11'));
  assert.equal(whole.split, false);
  assert.equal(whole.assumption, null, 'an unsplit interval assumes nothing');
});

test('resampleRate: an unobserved stretch is NOT a zero — coverage reports the shortfall', () => {
  const ivs = IS.observationIntervals([
    { date: '2026-01-01', value: 0 },
    { date: '2026-01-03', value: 20 },
  ], 'level');
  const r = IS.resampleRate(ivs, ms('2026-01-01'), ms('2026-01-11'));
  assert.equal(r.windowDays, 10);
  assert.equal(r.coveredDays, 2);
  assert.equal(r.coverage, 0.2);
  assert.equal(r.rate, 10, 'the rate is over what was OBSERVED, not diluted across silent days');
});

test('resampleRate: zeroFillSpan counts silent days for an EXACT flow only', () => {
  // Post history is a complete enumeration over its own span: a day inside it
  // with no post really is zero publishing activity.
  const ivs = IS.observationIntervals([
    { date: '2026-01-01', value: 10 },
    { date: '2026-01-05', value: 10 },
  ], 'flow-exact');
  const span = { startMs: ivs[0].startMs, endMs: ivs[ivs.length - 1].endMs };
  const r = IS.resampleRate(ivs, ms('2025-12-31'), ms('2026-01-05'), { zeroFillSpan: span });
  assert.equal(r.total, 20);
  assert.equal(r.coveredDays, 5, 'the three silent days inside the span count as observed zeros');
  assert.equal(r.coverage, 1);
});

// ---------------------------------------------------------------------------
// robustScore — the "never infinite significance" law
// ---------------------------------------------------------------------------

test('robustScore THRESHOLD: a zero-spread sample is typed unavailable, NEVER Infinity', () => {
  const flat = [5, 5, 5, 5, 5, 5];
  const r = IS.robustScore(500, flat);
  assert.equal(r.scale, 0);
  assert.equal(r.score, null);
  assert.equal(r.unavailable, 'baseline-variation-unavailable');
  assert.notEqual(r.score, Infinity);
  assert.notEqual(r.score, Number.POSITIVE_INFINITY);
});

test('robustScore: an empty sample is typed, and a real sample scores in MAD units', () => {
  assert.equal(IS.robustScore(1, []).unavailable, 'no-baseline-sample');

  const sample = [10, 12, 14, 16, 18];
  const r = IS.robustScore(24, sample);
  assert.equal(r.center, 14);
  assert.equal(r.unavailable, null);
  // MAD of |v-14| = [4,2,0,2,4] → median 2 → scaled 2 × 1.4826 = 2.9652
  assert.equal(r.scale, 2 * IS.MAD_CONSISTENCY_CONSTANT);
  assert.equal(r.score, Math.round(((24 - 14) / r.scale) * 100) / 100);
});

test('robustScore is signed: a fall scores negative, not "less unusual"', () => {
  const sample = [10, 12, 14, 16, 18];
  assert.ok(IS.robustScore(4, sample).score < 0);
});

// ---------------------------------------------------------------------------
// medianIntervalDays — a series' honest resolution
// ---------------------------------------------------------------------------

test('medianIntervalDays is the resolution floor for any lag claim', () => {
  const ivs = IS.observationIntervals([
    { date: '2026-01-01', value: 1 },
    { date: '2026-01-13', value: 2 },
    { date: '2026-01-25', value: 3 },
    { date: '2026-02-06', value: 4 },
  ], 'level');
  assert.equal(IS.medianIntervalDays(ivs), 12,
    'a 12-day-cadence series cannot resolve a 3-day lag and must not be offered one');
  assert.equal(IS.medianIntervalDays([]), null);
});

// ---------------------------------------------------------------------------
// Determinism — a gate that passes in a test must pass in production
// ---------------------------------------------------------------------------

test('makeRng is deterministic for a given seed, and different across seeds', () => {
  const a = IS.makeRng('delia|listeners');
  const b = IS.makeRng('delia|listeners');
  const c = IS.makeRng('max|listeners');
  const seqA = [a(), a(), a(), a()];
  const seqB = [b(), b(), b(), b()];
  const seqC = [c(), c(), c(), c()];
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const v of seqA) assert.ok(v >= 0 && v < 1);
});

test('circularShiftOffsets: an exclusion zone keeps a shift from merely RELOCATING the lag', () => {
  const rng = IS.makeRng('t');
  // n=60, minOffset=21 → offsets 21..39 inclusive.
  const offs = IS.circularShiftOffsets(60, 21, 199, rng);
  assert.equal(offs[0], 21);
  assert.equal(offs[offs.length - 1], 39);
  assert.equal(offs.length, 19, 'every admissible offset is used — the test is exact, not sampled');
  for (const o of offs) {
    assert.ok(o >= 21 && o <= 39,
      'a shift inside the lag window would move the real relationship to another tested lag, '
      + 'where the max-over-lags would find it again and the null would look as extreme as the data');
  }
});

test('circularShiftOffsets returns nothing when the ring is too small to admit any shift', () => {
  assert.deepEqual(IS.circularShiftOffsets(10, 21, 199, IS.makeRng('t')), []);
});

test('movingBlockIndices resamples CONTIGUOUS blocks, preserving short-range dependence', () => {
  const idx = IS.movingBlockIndices(16, IS.makeRng('b'));
  assert.equal(idx.length, 16);
  const blockLen = Math.max(2, Math.ceil(Math.sqrt(16))); // 4
  // Within each drawn block the indices must advance by exactly 1 (mod n).
  for (let i = 0; i < idx.length; i++) {
    if (i % blockLen === 0) continue;
    assert.equal(idx[i], (idx[i - 1] + 1) % 16,
      'an i.i.d. bootstrap would destroy serial structure and make an unstable argmax look stable');
  }
});

// ---------------------------------------------------------------------------
// pearson
// ---------------------------------------------------------------------------

test('pearson: perfect ±1, zero-variance null, n<2 null', () => {
  assert.equal(IS.pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  assert.equal(IS.pearson([1, 2, 3, 4], [8, 6, 4, 2]), -1);
  assert.equal(IS.pearson([1, 1, 1, 1], [1, 2, 3, 4]), null,
    'a flat series has no correlation to report — not a fabricated 0');
  assert.equal(IS.pearson([1], [2]), null);
});

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

test('dayDiff / isoOfMs round-trip in UTC', () => {
  assert.equal(IS.dayDiff(ms('2026-01-01'), ms('2026-01-13')), 12);
  assert.equal(IS.isoOfMs(ms('2026-03-08') + 5 * DAY), '2026-03-13',
    'UTC arithmetic does not skip a day across a daylight-saving boundary');
  assert.equal(IS.isoOfMs(NaN), null);
  assert.ok(Number.isNaN(IS.dateMs(null)));
});

// ---------------------------------------------------------------------------
// W4 · the exclusion zone must be measured in DAYS, per offset
// ---------------------------------------------------------------------------

// A MIXED-CADENCE ring: ten consecutive daily captures, then thirty at a
// 12-day cadence. This is the shape this app actually produces (a burst of
// daily capture inside a sparse year), and it is precisely where a MEDIAN
// spacing stops describing any particular offset.
function mixedCadenceTimestamps() {
  const DAY = 24 * 60 * 60 * 1000;
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  const ts = [];
  for (let i = 0; i < 10; i++) ts.push(t0 + i * DAY);          // daily run
  let cur = ts[ts.length - 1];
  for (let i = 0; i < 30; i++) { cur += 12 * DAY; ts.push(cur); } // sparse tail
  return ts;
}

const minRealizedShiftDays = (ts, d) => {
  const DAY = 24 * 60 * 60 * 1000;
  let min = Infinity;
  for (let i = 0; i < ts.length; i++) {
    const s = Math.abs(ts[(i + d) % ts.length] - ts[i]) / DAY;
    if (s < min) min = s;
  }
  return min;
};

test('W4: the POSITIONAL exclusion zone admits shifts that do not clear the lag window', () => {
  // Demonstrates the defect the day-aware helper exists to fix. With a median
  // spacing of 12 days and maxLagDays 14, the old formula asked for only
  // ceil(28/12)+1 = 4 positions — and inside the daily run a 4-position shift
  // moves the series by FOUR DAYS, far short of the 28 the exclusion zone was
  // supposed to guarantee. Such a shift leaves the relationship inside the
  // tested lag grid, so the "null" still carries the association.
  const ts = mixedCadenceTimestamps();
  const positional = IS.circularShiftOffsets(ts.length, 4, 199, IS.makeRng('w4'));
  assert.ok(positional.length > 0, 'the positional helper admits offsets here');
  const violating = positional.filter((d) => minRealizedShiftDays(ts, d) < 28);
  assert.ok(
    violating.length > 0,
    'at least one positionally-admitted offset realizes less than 2 x maxLagDays',
  );
});

test('W4: circularShiftOffsetsByDays admits ONLY offsets clearing 2 x maxLagDays in real days', () => {
  const ts = mixedCadenceTimestamps();
  const maxLagDays = 14;
  const { offsets, admissible } = IS.circularShiftOffsetsByDays(
    ts, 2 * maxLagDays, 3, 199, IS.makeRng('w4'),
  );
  for (const d of offsets) {
    assert.ok(
      minRealizedShiftDays(ts, d) >= 2 * maxLagDays,
      `offset ${d} realizes ${minRealizedShiftDays(ts, d)}d, below the 28d zone`,
    );
  }
  assert.equal(admissible, offsets.length, 'every admissible offset was used → the test is EXACT');
  // And the offsets the positional helper wrongly allowed are gone.
  const stillViolating = offsets.filter((d) => minRealizedShiftDays(ts, d) < 28);
  assert.equal(stillViolating.length, 0);
});

test('W4: when no offset can clear the zone the result is empty, never a contaminated null', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  // A short, purely daily ring: no circular shift of it can ever displace the
  // series by 60 days, so there is no admissible offset at all. The honest
  // answer is "this series is too short to test a lag window this wide" —
  // which the caller reports as a typed unavailable rather than running the
  // test on shifts that do not destroy the association.
  const ts = Array.from({ length: 20 }, (_, i) => t0 + i * DAY);
  const { offsets, admissible } = IS.circularShiftOffsetsByDays(ts, 60, 3, 199, IS.makeRng('w4'));
  assert.deepEqual(offsets, []);
  assert.equal(admissible, 0);
});

test('W4: `exact` bookkeeping — a sampled run reports fewer offsets than are admissible', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const t0 = Date.parse('2020-01-01T00:00:00Z');
  // A long daily ring: many offsets clear a small day requirement, more than
  // the sampling cap, so the test is SAMPLED and `exact` must be false.
  const ts = Array.from({ length: 400 }, (_, i) => t0 + i * DAY);
  const { offsets, admissible } = IS.circularShiftOffsetsByDays(ts, 4, 3, 50, IS.makeRng('w4'));
  assert.equal(offsets.length, 50);
  assert.ok(admissible > 50, 'more offsets were admissible than were drawn');
  assert.notEqual(offsets.length, admissible, 'so the caller must NOT claim an exact test');
});
