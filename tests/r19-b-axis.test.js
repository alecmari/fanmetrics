'use strict';

// r19-b-axis.test.js — Plan B task 22: one rule for chart value axes.
// The characterisation literals below were recorded from the code as it stood
// BEFORE the private helpers went (HEAD bdfa0c99), fed as described per helper.
// Two inputs moved on purpose; they are listed in MOVED and asserted at their
// new values.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { grepRepo } = require('./helpers/grep-repo');

const R = (...p) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', ...p);
const IN = [0, 1, 7, 99, 100, 101, 12480, 1.2e6];

// bars: barChart({ data: [{ label: 'a', value: v }] }) y-tick labels.
const BARS = [
  [], ['0', '0.2', '0.4', '0.6', '0.8', '1'], ['0', '2', '4', '6', '8'],
  ['0', '20', '40', '60', '80', '100'], ['0', '20', '40', '60', '80', '100'],
  ['0', '50', '100', '150'], // MOVED for 101: was 0, 40, 80, 120 (see MOVED)
  ['0', '5,000', '10,000', '15,000'], ['0', '500,000', '1,000,000', '1,500,000'],
];
// kernel: yDomain([0, v], { mode: 'bar' }) -> ticks (null when no series).
const KBAR = [
  [0, 0.25, 0.5, 0.75, 1], [0, 0.25, 0.5, 0.75, 1], [0, 2, 4, 6, 8], [0, 25, 50, 75, 100],
  [0, 25, 50, 75, 100], [0, 50, 100, 150], [0, 5000, 10000, 15000], [0, 500000, 1000000, 1500000],
];
// kernel: yDomain([v / 2, v], { mode: 'line' }) -> ticks.
const KLINE = [
  [0, 5, 10, 15], [0, 5, 10, 15], [0, 5, 10, 15, 20], [20, 40, 60, 80, 100, 120],
  [20, 40, 60, 80, 100, 120], [20, 40, 60, 80, 100, 120],
  [2500, 5000, 7500, 10000, 12500, 15000], [250000, 500000, 750000, 1000000, 1250000],
];
// playlists ladder strip: ladderAxis(max) -> { top, ticks } (round 1: the strip is
// scaled 0..top and ticks are the rule's whole-number ticks). Round 0 recorded
// ladderTicks(max) (old _niceTicks) for IN: [0], [0,1,1], [0,3,5] (7), [0,50],
// [0,50,100], [0,50,100], [0,5000,10000], [0,500000,1000000]; round 1 first
// version dropped ticks past max, which left the longest bar past the top tick.
const LADDER_IN = [0, 1, 2, 7, 99, 100, 101, 12480, 1.2e6];
const LADDER = [
  { top: 0, ticks: [0] }, { top: 1, ticks: [0, 1] }, { top: 2, ticks: [0, 1, 2] },
  { top: 8, ticks: [0, 2, 4, 6, 8] }, { top: 100, ticks: [0, 50, 100] }, { top: 100, ticks: [0, 50, 100] },
  { top: 150, ticks: [0, 50, 100, 150] }, { top: 15000, ticks: [0, 5000, 10000, 15000] },
  { top: 1500000, ticks: [0, 500000, 1000000, 1500000] },
];
// Today metric chart linear branch: axisTicks({ lo: 0, hi: v }) and ({ lo: v / 2, hi: v }).
const METRIC_FROM_ZERO = [[0], [0, 1], [0, 2, 4, 6], [0, 50], [0, 50, 100], [0, 50, 100], [0, 5000, 10000], [0, 500000, 1000000]];
const METRIC_HALF = [
  [0], [0.5, 0.75, 1], [4, 5, 6, 7], [60, 80], [60, 80, 100], [60, 80, 100],
  [8000, 10000, 12000], [600000, 800000, 1000000, 1200000],
];
// filters threshold rounding: _roundThresholdUp(v) (was _niceUp).
const THRESHOLD_UP = [1, 1, 10, 100, 100, 200, 20000, 2000000];
// release-detail month labels: 40 weekly dates from 2025-11-03.
const MONTH_LABELS = ['Nov ’25', '', '', '', '', '', '', '', '', 'Jan ’26', '', '', '', '', '', '', '', 'Mar ’26', '', '', '', '', '', '', '', '', 'May ’26', '', '', '', '', '', '', '', '', 'Jul ’26', '', '', '', ''];

test('bar chart ticks, recorded inputs', async () => {
  const { barChart } = await import(R('components', 'chart-bars.js'));
  IN.forEach((v, i) => {
    const svg = barChart({ data: [{ label: 'a', value: v }] });
    const got = [...svg.matchAll(/dominant-baseline="middle" class="chart-ax">([^<]*)</g)].map((m) => m[1]);
    assert.deepEqual(got, BARS[i], `bars ${v}`);
  });
});

test('kernel yDomain ticks, recorded inputs (no kernel axis moved)', async () => {
  const { yDomain } = await import(R('components', 'chart-kernel.js'));
  IN.forEach((v, i) => {
    assert.deepEqual(yDomain([0, v], { mode: 'bar' }).ticks, KBAR[i], `bar ${v}`);
    assert.deepEqual(yDomain([v * 0.5, v], { mode: 'line' }).ticks, KLINE[i], `line ${v}`);
  });
});

test('playlists ladder axis, recorded inputs: whole ticks, no repeats, top covers the longest bar', async () => {
  const { ladderAxis } = await import(R('adapters', 'playlists-adapter.js'));
  LADDER_IN.forEach((v, i) => {
    const a = ladderAxis(v);
    assert.deepEqual(a, LADDER[i], `ladder ${v}`);
    assert.ok(a.ticks.every(Number.isInteger), `whole ticks ${v}`);
    assert.equal(new Set(a.ticks).size, a.ticks.length, `no repeat ${v}`);
    assert.ok(a.ticks[a.ticks.length - 1] >= v, `top tick covers ${v}`);
    assert.equal(a.top, a.ticks[a.ticks.length - 1], `strip scale is the top tick ${v}`);
  });
  for (const bad of [null, undefined, NaN, -5, 'x']) assert.deepEqual(ladderAxis(bad), { top: 0, ticks: [0] });
});

test('Today metric chart linear ticks, recorded inputs (unchanged)', async () => {
  const { axisTicks } = await import(R('screens', 'today', 'widgets', 'metric-chart.js'));
  IN.forEach((v, i) => {
    assert.deepEqual(axisTicks({ lo: 0, hi: v, useLog: false, bars: false }), METRIC_FROM_ZERO[i], `from zero ${v}`);
    assert.deepEqual(axisTicks({ lo: v / 2, hi: v, useLog: false, bars: false }), METRIC_HALF[i], `half ${v}`);
  });
});

test('renamed non-axis helpers keep their output', async () => {
  const { _roundThresholdUp } = await import(R('screens', 'content', 'filters.js'));
  IN.forEach((v, i) => assert.equal(_roundThresholdUp(v), THRESHOLD_UP[i], `threshold ${v}`));
  const { _weeklyMonthLabels } = await import(R('screens', 'music', 'release-detail.js'));
  const weeks = [];
  for (let i = 0; i < 40; i += 1) weeks.push(new Date(Date.UTC(2025, 10, 3) + i * 7 * 864e5).toISOString().slice(0, 10));
  assert.deepEqual(_weeklyMonthLabels(weeks), MONTH_LABELS);
});

test('the kernel keeps its own ladder; niceAxis and niceAxisRange share niceStep', async () => {
  const { niceStep, NICE_LADDER } = await import(R('components', 'chart-core.js'));
  assert.equal(niceStep(2.2), 2);          // shared ladder: no 2.5
  assert.equal(niceStep(1.5), 2);          // exclusive limit: 1.5 falls to the next rung
  assert.equal(niceStep(-3), 1);
  assert.equal(niceStep(2.2, { inclusive: true, rows: [[1, 1], [2, 2], [2.5, 2.5], [Infinity, 10]] }), 2.5);
  assert.equal(NICE_LADDER.rows.length, 4);
});

test('no private axis helper is left', () => {
  assert.deepEqual(grepRepo(/function\s+_(niceAxisLocal|niceStep|niceUp|niceTicks|weeklyAxisTicks)\b/, ['renderer/social'], ['.js']), []);
});

test('an amount axis starts at zero; a level axis does not have to', async () => {
  const { axisFor } = await import(R('components', 'chart-core.js'));
  assert.equal(axisFor('amount', 9000, 12480).yMin, 0);
  assert.ok(axisFor('level', 9000, 12480).yMin > 0);
});

test('an empty or all-missing series gives no ticks, never a 0 to 1 axis', async () => {
  const { axisFor } = await import(R('components', 'chart-core.js'));
  assert.deepEqual(axisFor('amount', null, null).yTicks, []);
  assert.deepEqual(axisFor('level', null, null), { yMin: null, yMax: null, yTicks: [] });
  assert.deepEqual(axisFor('amount', undefined, NaN), { yMin: null, yMax: null, yTicks: [] });
  assert.deepEqual(axisFor('level', 5, null).yTicks, []);
  for (const bad of [true, '', '12']) assert.deepEqual(axisFor('amount', 0, bad), { yMin: null, yMax: null, yTicks: [] }, `not a number: ${JSON.stringify(bad)}`);
});

test('axisFor: amount matches niceAxis, level matches niceAxisRange, negative min fits, unknown kind throws', async () => {
  const { axisFor, niceAxis, niceAxisRange } = await import(R('components', 'chart-core.js'));
  const a = niceAxis(12480, 4);
  assert.deepEqual(axisFor('amount', 0, 12480, 4), { yMin: 0, yMax: a.yMax, yTicks: a.yTicks });
  assert.deepEqual(axisFor('level', 9000, 12480, 4), niceAxisRange(9000, 12480, 4));
  const neg = axisFor('level', -40, 60);
  assert.ok(neg.yMin < -40 && neg.yMax > 60, 'a level axis with a negative min spans below zero');
  assert.throws(() => axisFor('bars', 0, 10), /unknown kind/);
});

test('the top tick is never under the tallest bar', async () => {
  const { axisFor } = await import(R('components', 'chart-core.js'));
  for (const v of IN.filter((x) => x > 0)) {
    const t = axisFor('amount', 0, v, 4).yTicks;
    assert.ok(t[t.length - 1] >= v, `top tick covers ${v}`);
  }
});
