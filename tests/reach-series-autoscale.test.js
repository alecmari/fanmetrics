'use strict';

// Dashboard "Total reach over time" AUTO-SCALING (opt-in).
//
// A high-but-near-flat series (e.g. total reach hovering ~1.38M with a few-k
// daily swing) is invisible on a 0-based 0→1.5M axis. niceAxisRange auto-fits a
// NON-zero domain padded around the data so the line fills the plot and the
// movement shows — while the axis LABELS carry the real values (honest: the
// non-zero floor is shown, not hidden). The default path stays classic 0-based so
// the export report is byte-for-byte unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function loadCharts() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}
function loadReach() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'reach-series.js'));
}

// ── niceAxisRange — the auto-fit domain ──────────────────────────────────────

test('niceAxisRange: a near-flat high series gets a NON-zero floor that frames the data', async () => {
  const { niceAxisRange } = await loadCharts();
  const a = niceAxisRange(1375000, 1385000, 4);
  assert.ok(a.yMin > 0, 'floor is non-zero (zoomed in)');
  assert.ok(a.yMin <= 1375000, 'floor sits at/below the data min');
  assert.ok(a.yMax >= 1385000, 'ceiling sits at/above the data max');
  // The data must occupy a meaningful fraction of the plot, not be pinned to an edge.
  const frac = (1375000 - a.yMin) / (a.yMax - a.yMin);
  assert.ok(frac > 0.1 && frac < 0.9, 'the data min lands inside the plot, not at the very bottom/top');
  assert.ok(a.yTicks.length >= 3, 'ticks present');
});

test('niceAxisRange: a perfectly flat series is centered inside a synthesized band', async () => {
  const { niceAxisRange } = await loadCharts();
  const a = niceAxisRange(1381652, 1381652, 4);
  assert.ok(a.yMin < 1381652 && a.yMax > 1381652, 'the value sits strictly inside the band');
});

test('niceAxisRange: a non-negative series spanning from ~0 clamps the floor to 0', async () => {
  const { niceAxisRange } = await loadCharts();
  const a = niceAxisRange(0, 1500000, 4);
  assert.equal(a.yMin, 0, 'reach can never be negative — floor never dips below 0');
});

test('niceAxisRange: bad input falls back to a 0-based axis (no throw)', async () => {
  const { niceAxisRange } = await loadCharts();
  const a = niceAxisRange(NaN, 1000, 4);
  assert.equal(a.yMin, 0);
  assert.ok(a.yMax >= 1000);
});

// ── buildReachSeries autoScale wiring ────────────────────────────────────────

function nearFlatVM() {
  const dates = ['2026-06-16', '2026-06-17', '2026-06-18', '2026-06-19', '2026-06-20', '2026-06-21', '2026-06-22', '2026-06-23'];
  const vals = [1375000, 1377000, 1379000, 1381652, 1382000, 1383000, 1384000, 1385000];
  return { platforms: [{ points: dates.map((d, i) => ({ date: d, value: vals[i] })) }] };
}


