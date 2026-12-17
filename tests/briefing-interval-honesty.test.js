'use strict';

// briefing-interval-honesty.test.js — the two briefing defects from the
// 2026-08-27 engine audit (finding A8's second half).
//
//   1. _computeZScore accepted 1-POINT "full windows". With this app's real
//      cadence (Delia Marsh's Spotify series averages a 12.7-day gap) a "7-day
//      prior window" routinely holds ONE capture, and the engine compared a
//      fully-observed current window against a distribution of near-empty ones,
//      then published the result as a z-score.
//
//   2. _peakDeltaDay picked the largest change between consecutive CAPTURES and
//      called it a day. Two captures twelve days apart carry a fortnight of
//      accumulated movement, which outranked a genuinely explosive single day —
//      and the nearest-event lookup then anchored on the wrong date.
//
// These are pure-function tests against the read model's own exported helpers,
// so a fixture at each threshold pins the behaviour without a full DB seed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'briefing-interval-'));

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

const {
  _computeZScore,
  _peakDeltaDay,
  _peakDeltaInterval,
  MIN_ZSCORE_WINDOWS,
  MIN_WINDOW_OBSERVATIONS,
} = require('../electron/v2/read-models/briefing-read-model');

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const DAY = 86400000;
const plus = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// A LEVEL series with one capture every `step` days.
function levelSeries(start, count, step, startValue, perStep) {
  const out = [];
  let v = startValue;
  for (let i = 0; i < count; i++) {
    out.push({ date: plus(start, i * step), value: v });
    v += typeof perStep === 'function' ? perStep(i) : perStep;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1 · Z-SCORE WINDOW COVERAGE
// ---------------------------------------------------------------------------

test('THRESHOLD: prior windows holding ONE capture are not full windows and are refused', () => {
  // A 7-day window over a 12-day-cadence series: the current window happens to
  // hold two captures, every prior window holds one or zero. The OLD code
  // accepted every one of those as a comparison window.
  const series = levelSeries('2026-01-01', 30, 12, 5000, (i) => 100 + (i % 5) * 30);
  // Give the current window two captures by adding one inside it.
  const windowEnd = '2026-06-01';
  const windowStart = plus(windowEnd, -6);
  series.push({ date: windowStart, value: 9000 });
  series.push({ date: windowEnd, value: 9600 });
  series.sort((a, b) => (a.date < b.date ? -1 : 1));

  const z = _computeZScore(series, windowStart, windowEnd, 7, true);
  assert.equal(z, null,
    'a 7-day window on a 12-day-cadence series has no comparably-observed prior windows, '
    + 'and the honest answer is no z-score at all');
});

test('THRESHOLD: a densely captured series still produces a z-score', () => {
  // Daily captures — every 7-day window holds 7 points, so all of them qualify.
  // The step must be APERIODIC: a period-7 increment read through 7-day windows
  // gives every window an identical delta, i.e. σ = 0, which is a DIFFERENT and
  // also-correct refusal (a perfectly regular history cannot say what is unusual).
  let lcg = 20260827;
  const series = levelSeries('2026-01-01', 120, 1, 5000, () => {
    lcg = (lcg * 1103515245 + 12345) % 2147483648;
    return 20 + (lcg % 37);
  });
  const windowEnd = series[series.length - 1].date;
  const windowStart = plus(windowEnd, -6);
  const z = _computeZScore(series, windowStart, windowEnd, 7, true);
  assert.ok(z != null && Number.isFinite(z),
    'coverage is a gate on comparability, not a blanket refusal');
});

test('THRESHOLD MIN_WINDOW_OBSERVATIONS: a single-capture CURRENT window cannot be scored', () => {
  assert.equal(MIN_WINDOW_OBSERVATIONS, 2);
  const series = levelSeries('2026-01-01', 200, 1, 1000, 10);
  // Force the current window to hold exactly one point by making it one day
  // wide at a date the series covers.
  const windowEnd = '2026-05-01';
  const z1 = _computeZScore(series, windowEnd, windowEnd, 1, true);
  assert.equal(z1, null, 'one capture cannot establish a window movement to be scored against others');
});

test('a thin prior window is SKIPPED, never zero-filled', () => {
  // Dense recent history, then a long unobserved stretch further back. The
  // sparse era must not contribute "0 change" windows that would shrink the
  // spread and inflate the current window's z-score.
  const dense = levelSeries('2026-03-01', 92, 1, 8000, (i) => 30 + (i % 9) * 6);
  const sparse = levelSeries('2025-06-01', 8, 30, 3000, 400);
  const series = sparse.concat(dense).sort((a, b) => (a.date < b.date ? -1 : 1));

  const windowEnd = dense[dense.length - 1].date;
  const windowStart = plus(windowEnd, -6);
  const z = _computeZScore(series, windowStart, windowEnd, 7, true);
  // The 13 dense prior windows are plenty; the sparse era contributes nothing.
  assert.ok(z != null);
  assert.ok(Math.abs(z) < 50, 'a plausible z-score, not one inflated by fabricated flat windows');
  assert.ok(MIN_ZSCORE_WINDOWS >= 4);
});

// ---------------------------------------------------------------------------
// 2 · PEAK-DELTA TIME NORMALIZATION
// ---------------------------------------------------------------------------

test('THE DEFECT: a 12-day accumulation must not outrank a genuinely explosive day', () => {
  // Two movements inside one window:
  //   · Jan 02 → Jan 14 : +1200 over 12 days  (100/day — ordinary)
  //   · Jan 15 → Jan 16 : +600  over 1 day    (600/day — the real event)
  // The old code compared 1200 against 600 and anchored on Jan 14.
  const series = [
    { date: '2026-01-02', value: 1000 },
    { date: '2026-01-14', value: 2200 },
    { date: '2026-01-15', value: 2250 },
    { date: '2026-01-16', value: 2850 },
  ];
  const iv = _peakDeltaInterval(series, '2026-01-01', '2026-01-31');
  assert.equal(iv.date, '2026-01-16', 'the fastest movement wins, not the largest accumulation');
  assert.equal(iv.fromDate, '2026-01-15');
  assert.equal(iv.gapDays, 1);
  assert.equal(iv.delta, 600);
  assert.equal(iv.ratePerDay, 600);
  assert.equal(_peakDeltaDay(series, '2026-01-01', '2026-01-31'), '2026-01-16');
});

test('the peak interval carries the gap so a surface can state it instead of implying a day', () => {
  // Here the long interval IS the fastest one, and it must say how long it took.
  const series = [
    { date: '2026-01-02', value: 1000 },
    { date: '2026-01-14', value: 9000 },   // +8000 over 12 days = 667/day
    { date: '2026-01-15', value: 9100 },   // +100 over 1 day
  ];
  const iv = _peakDeltaInterval(series, '2026-01-01', '2026-01-31');
  assert.equal(iv.date, '2026-01-14');
  assert.equal(iv.fromDate, '2026-01-02');
  assert.equal(iv.gapDays, 12,
    'the movement is real but it is a fortnight of it — the anchor is ±12 days uncertain '
    + 'and the interval says so');
  assert.ok(Math.abs(iv.ratePerDay - 8000 / 12) < 1e-9);
});

test('a single-capture window yields a date with a NULL gap, not a fabricated one-day interval', () => {
  const iv = _peakDeltaInterval([{ date: '2026-01-10', value: 5 }], '2026-01-01', '2026-01-31');
  assert.equal(iv.date, '2026-01-10');
  assert.equal(iv.gapDays, null);
  assert.equal(iv.delta, null);
  assert.equal(iv.ratePerDay, null);
});

test('an empty window yields null, never a guessed anchor', () => {
  assert.equal(_peakDeltaInterval([], '2026-01-01', '2026-01-31'), null);
  assert.equal(_peakDeltaDay([], '2026-01-01', '2026-01-31'), null);
  assert.equal(
    _peakDeltaInterval([{ date: '2025-01-01', value: 1 }], '2026-01-01', '2026-01-31'),
    null,
    'a point outside the window is not in the window',
  );
});

test('a fall is ranked by the magnitude of its rate, direction preserved on the delta', () => {
  const series = [
    { date: '2026-01-02', value: 5000 },
    { date: '2026-01-03', value: 1000 }, // −4000 in one day
    { date: '2026-01-15', value: 1600 }, // +600 over 12 days
  ];
  const iv = _peakDeltaInterval(series, '2026-01-01', '2026-01-31');
  assert.equal(iv.date, '2026-01-03');
  assert.equal(iv.delta, -4000, 'the direction is kept on the delta');
  assert.equal(iv.ratePerDay, 4000, 'the ranking uses magnitude per day');
});

// ---------------------------------------------------------------------------
// 3 · COHORT CENSORING (2026-08-28 cold audit #2.2's briefing follow-up) —
// a contributor's first-ever capture joining the combined LEVEL total must
// never be crowned the peak movement, however large its raw per-day rate.
// Mirrors correlation-read-model.js's / _interval-stats.js's already-fixed
// cohort-censoring mechanism (a platform-entry step is the total changing
// what it is a total OF, not a movement — the class that fabricated a
// +347,096 "rise" on the owner's own database).
// ---------------------------------------------------------------------------

test('COHORT CENSORING: a platform-entry pair is skipped, never crowned the peak however large its rate', () => {
  const series = [
    { date: '2026-01-02', value: 1000, cohort: 'instagram' },
    { date: '2026-01-05', value: 1010, cohort: 'instagram' },        // +10 / 3d = 3.3/day — real movement
    { date: '2026-01-08', value: 6010, cohort: 'instagram|tiktok' }, // +5000 / 3d = 1666/day — tiktok's FIRST point, not movement
    { date: '2026-01-11', value: 6015, cohort: 'instagram|tiktok' }, // +5 / 3d = 1.7/day
  ];
  const iv = _peakDeltaInterval(series, '2026-01-01', '2026-01-31');
  assert.ok(iv, 'a peak should still be found among the non-crossing pairs');
  assert.notEqual(iv.date, '2026-01-08', 'the cohort-crossing pair must never be crowned the peak');
  assert.equal(iv.date, '2026-01-05', 'the fastest REAL movement wins');
  assert.equal(iv.delta, 10);
  assert.equal(iv.fromDate, '2026-01-02');
});

test('COHORT CENSORING: a window whose only pair crosses a cohort change yields null, never a fabricated peak', () => {
  const series = [
    { date: '2026-01-02', value: 1000, cohort: 'instagram' },
    { date: '2026-01-05', value: 6000, cohort: 'instagram|tiktok' },
  ];
  const iv = _peakDeltaInterval(series, '2026-01-01', '2026-01-31');
  assert.equal(iv, null, 'the only candidate pair crosses a cohort change and must not be crowned the peak');
});

test('a series with no cohort field anywhere is never censored (back-compat with plain series)', () => {
  const series = [
    { date: '2026-01-02', value: 1000 },
    { date: '2026-01-05', value: 6000 }, // no cohort field at all — behaves exactly as before
  ];
  const iv = _peakDeltaInterval(series, '2026-01-01', '2026-01-31');
  assert.equal(iv.date, '2026-01-05');
  assert.equal(iv.delta, 5000);
});
