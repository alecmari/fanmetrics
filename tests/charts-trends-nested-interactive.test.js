'use strict';

// A11y (ACCESSIBILITY-AUDIT.md / axe nested-interactive + aria-hidden-focus):
// lineChart()'s root <svg> was always role="img" even when it contains
// focusable role="button" tabindex="0" descendants (W-INT-6 `inspectable`
// roving-tabindex hit targets) — a focusable widget nested inside a
// presentational-role container. The fix: when inspectable is true, the svg
// root uses role="group" (same aria-label) instead of role="img";
// static/non-interactive charts are unaffected.
//
// (The old markersClickable/trends-event-zoom option this file originally
// covered was dead code — no caller ever set it and no handler existed —
// and has been removed; inspectable is the surviving interactive branch.)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

function seriesWithRelease() {
  return {
    series: [{ points: [1, 2, 3], color: 'var(--accent)', name: 'Streams' }],
    yMax: 3,
    yTicks: [0, 3],
    releases: [{ frac: 0.5, label: 'New single', date: '2026-05-01' }],
  };
}

test('lineChart: static (non-interactive) chart keeps role="img"', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)', name: 'Streams' }], yMax: 3, yTicks: [0, 3] });
  assert.match(out, /<svg[^>]*\brole="img"/, 'non-interactive chart root is role="img"');
});

test('lineChart: inspectable=true chart uses role="group", not role="img"', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ ...seriesWithRelease(), inspectable: true });
  assert.match(out, /<svg[^>]*\brole="group"/, 'interactive chart root is role="group"');
  assert.doesNotMatch(out, /<svg[^>]*\brole="img"/, 'interactive chart root must not be role="img"');
});

test('lineChart: inspectable=true keeps the same accessible name (aria-label) on the group root', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ ...seriesWithRelease(), inspectable: true, ariaLabel: 'Streams over time with release markers' });
  assert.match(out, /role="group" aria-label="Streams over time with release markers"/, 'aria-label is preserved verbatim on the role="group" root');
});

test('lineChart: dead marker-zoom affordance is never emitted (no trends-event-zoom, no clickable marker circles)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ ...seriesWithRelease(), inspectable: true });
  assert.doesNotMatch(out, /trends-event-zoom/, 'the removed trends-event-zoom action must never render');
  assert.doesNotMatch(out, /chart-marker-hit/, 'the removed chart-marker-hit circles must never render');
});

test('lineChart: default (non-inspectable) never emits nested role="button" circles, and stays role="img"', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart(seriesWithRelease());
  assert.match(out, /<svg[^>]*\brole="img"/);
  assert.doesNotMatch(out, /role="button" tabindex="0"/, 'no focusable descendants are emitted on a static chart');
});
