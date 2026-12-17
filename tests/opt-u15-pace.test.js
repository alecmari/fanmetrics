'use strict';
// U15 (2026-09-24 optimize-16) — goal pace line: the arithmetic and the chart option.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const COMP = path.resolve(__dirname, '..', 'renderer', 'social', 'components');
const imp = (f) => import('file://' + path.join(COMP, f));
const T = { value: 1000, byDate: '2026-01-31', fromDate: '2026-01-01', fromValue: 0 };

test('paceStatus: on pace, ahead, behind — against the straight line from start to goal', async () => {
  const { paceStatus } = await imp('chart-events.js');
  const mid = paceStatus(T, 500, '2026-01-16'); // expected = 500
  assert.equal(mid.expected, 500);
  assert.equal(mid.onPace, true);
  assert.equal(mid.label, 'On pace');
  const ahead = paceStatus(T, 620, '2026-01-16');
  assert.equal(ahead.label, 'On pace · 120 ahead');
  const behind = paceStatus(T, 380, '2026-01-16');
  assert.equal(behind.onPace, false);
  assert.equal(behind.label, 'Behind by 120');
  assert.equal(behind.daysLeft, 15);
});

test('paceStatus: after the target day it is reached or missed', async () => {
  const { paceStatus } = await imp('chart-events.js');
  assert.equal(paceStatus(T, 1200, '2026-02-03').label, 'Reached target');
  assert.equal(paceStatus(T, 900, '2026-01-31').label, 'Missed by 100');
});

test('paceStatus: a falling goal counts "ahead" downward', async () => {
  const { paceStatus } = await imp('chart-events.js');
  const t = { value: 0, byDate: '2026-01-11', fromDate: '2026-01-01', fromValue: 100 };
  assert.equal(paceStatus(t, 40, '2026-01-06').label, 'On pace · 10 ahead'); // expected 50
  assert.equal(paceStatus(t, 60, '2026-01-06').label, 'Behind by 10');
});

test('paceStatus: missing inputs are no pace at all (never a zero)', async () => {
  const { paceStatus } = await imp('chart-events.js');
  assert.equal(paceStatus(T, null, '2026-01-10'), null);
  assert.equal(paceStatus(T, 10, null), null);
  assert.equal(paceStatus({ ...T, byDate: '2025-12-01' }, 10, '2026-01-10'), null, 'goal before start');
  assert.equal(paceStatus(null, 10, '2026-01-10'), null);
});

test('resolveTarget: start defaults to the first reading', async () => {
  const { resolveTarget } = await imp('chart-events.js');
  assert.deepEqual(resolveTarget({ value: 10, byDate: '2026-02-01' }, { iso: '2026-01-01', value: 2 }),
    { value: 10, byDate: '2026-02-01', fromDate: '2026-01-01', fromValue: 2, label: null });
  assert.equal(resolveTarget({ value: 10 }, null), null);
});

test('lineChart target: a clipped dashed pace line + its verdict; no date axis → nothing', async () => {
  const { lineChart } = await imp('chart-lines.js');
  const opts = {
    series: [{ name: 'Followers', points: [100, 180, 240] }],
    dates: ['2026-01-01', '2026-01-11', '2026-01-21'],
    yMax: 400, yTicks: [0, 200, 400],
    target: { value: 400, byDate: '2026-01-31' },
    tipFmt: (v) => String(Math.round(v)),
  };
  const svg = lineChart(opts);
  assert.match(svg, /class="chart-pace-line"/);
  assert.match(svg, /clip-path="url\(#pace-clip-\d+\)"/);
  // Expected on Jan 21 = 100 + 300 * (20/30) = 300 → actual 240 is behind by 60.
  assert.match(svg, />Behind by 60</);
  assert.match(svg, /chart-pace is-behind/);
  const noAxis = lineChart({ ...opts, dates: null });
  assert.ok(!noAxis.includes('chart-pace'));
});
