'use strict';

// charts-linechart.test.js — Builder-A ownership.
// Tests: lineChart (B-07/B-08/E-06 fixes + area fill), niceAxis.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// ── CONTRACT + basic shape ───────────────────────────────────────────────────

test('lineChart — returns SVG for valid series', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)', name: 'Views' }], yMax: 3, yTicks: [0, 3] });
  assert.ok(out.startsWith('<svg class="linechart"'), 'Should start with <svg class="linechart"');
});

test('lineChart — preserveAspectRatio="xMidYMid meet" + width="100%"', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2] }], yMax: 2, yTicks: [2] });
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'));
  assert.ok(out.includes('width="100%"'));
});

test('lineChart — CONTRACT: empty series → chart-empty', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [], yMax: 100, yTicks: [100] });
  assert.ok(out.includes('class="chart-empty"'));
  assert.ok(!out.includes('<svg'), 'Should not emit an SVG for empty series');
});

test('lineChart — CONTRACT: custom emptyLabel in empty output', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [], yMax: 100, yTicks: [100], emptyLabel: 'No data available' });
  assert.ok(out.includes('No data available'));
});

test('lineChart — B-07/B-08: yMax=0 → chart-empty (all-zero data)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [0, 0, 0], color: 'red' }], yMax: 0, yTicks: [] });
  assert.ok(out.includes('class="chart-empty"'), 'yMax=0 should yield empty state');
});

test('lineChart — B-08: yMax=0 is finite but ≤0 → empty (not a collapsed chart)', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3] }], yMax: 0, yTicks: [] });
  assert.ok(out.includes('chart-empty'), 'Finite yMax=0 should yield empty state per B-08');
});

test('lineChart — B-11: emptyReason → richer empty state', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [], yMax: 0, yTicks: [], emptyReason: 'no-history' });
  assert.ok(out.includes('chart-empty'), 'Should still have chart-empty class');
  assert.ok(out.includes('Not enough history yet'), 'Should have reason-specific copy');
});

// ── E-06: aria-label ─────────────────────────────────────────────────────────

test('lineChart — E-06: has role=img + aria-label', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)', name: 'Views' }], yMax: 3, yTicks: [3] });
  assert.ok(out.includes('role="img"'), 'Must have role="img"');
  assert.ok(out.includes('aria-label='), 'Must have aria-label');
  // aria-label must be non-empty
  const match = out.match(/aria-label="([^"]+)"/);
  assert.ok(match && match[1].length > 0, 'aria-label must be non-empty');
});

test('lineChart — E-06: explicit ariaLabel used when provided', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2], color: 'red', name: 'Reach' }], yMax: 2, yTicks: [2], ariaLabel: 'Monthly reach over time' });
  assert.ok(out.includes('aria-label="Monthly reach over time"'));
});

test('lineChart — E-06: derives aria-label from series name when not provided', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'red', name: 'Total reach' }], yMax: 3, yTicks: [3] });
  assert.ok(out.includes('Total reach over time'), 'Should derive "Series name over time"');
});

test('lineChart — E-06: never bare role=img without aria-label', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3] }], yMax: 3, yTicks: [3] });
  // If role=img is present, aria-label must also be present
  if (out.includes('role="img"')) {
    assert.ok(out.includes('aria-label='), 'role=img must always have aria-label');
  }
});

// ── grid, axes, markers ───────────────────────────────────────────────────────

test('lineChart — gridlines use cgrid class and correct stroke attrs', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [10, 20, 30], color: 'var(--accent)' }], yMax: 30, yTicks: [0, 15, 30] });
  assert.ok(out.includes('class="cgrid"'), 'Gridlines must have class="cgrid"');
  // §7: stroke is handled by CSS via var(--sig-line) — no inline stroke attr on cgrid.
  assert.ok(!out.includes('stroke="var(--grid)"'), 'cgrid has no inline stroke (CSS handles it)');
  assert.ok(!out.includes('stroke-dasharray="3 4"'), 'cgrid has no dasharray (solid via CSS)');
});

test('lineChart — yTick text uses chart-ax class', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [10, 20], color: 'red' }], yMax: 20, yTicks: [0, 10, 20], yFmt: v => `${v}k` });
  assert.ok(out.includes('class="chart-ax"'), 'Axis text must have chart-ax class');
  assert.ok(out.includes('10k'), 'yFmt applied to tick text');
  assert.ok(out.includes('20k'), 'yFmt applied to yMax tick');
});

test('lineChart — milestone emits chart-milestone class + label', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3, 4, 5] }], yMax: 5, yTicks: [5], milestones: [{ frac: 0.5, label: 'Release' }] });
  assert.ok(out.includes('class="chart-milestone"'), 'Milestone line must have chart-milestone class');
  assert.ok(out.includes('chart-milestone-label'), 'Milestone text must have chart-milestone-label class');
  assert.ok(out.includes('Release'), 'Milestone label text present');
});

// W-FIXWAVE (f) RECONCILIATION — CLOSED, unit 10 banned-audit B3 (2026-07-25).
//
// The fix wave planned to delete the dual-axis capability in two halves:
// core_kit removes the `right` option from components/chart-lines.js, content
// removes the only call site (screens/content/post/view.js). Only the CALL-SITE
// half landed at the time, so the kit primitive stayed live and the old test
// here ("lineChart — dual-axis: right ticks present") was left alone on the
// grounds that deleting a test of a shipping capability removes coverage
// without removing the capability. Per Q-FW-9 the OTHER half has now landed:
// `right`, the `Yr` mapper, the right-hand tick column and the
// `sr.axis === 'right'` branch are all gone from chart-lines.js.
//
// So the old test is replaced rather than merely deleted — a plain deletion
// would leave nothing standing guard over the hole it left. This asserts the
// ABSENCE: passing the old dual-axis call shape must produce a chart with no
// second scale. (Its sibling, C-08 in tests/charts-contract.test.js, got the
// same treatment.) GROUND-TRUTH-DIGEST §Charts bans dual axes with no
// carve-out; v5-design-gate check 12 now has nothing left to flag here.
test('lineChart — dual axis is DELETED: the `right` option and axis:"right" are inert', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [10, 20], color: 'var(--good)', name: 'Views' }, { points: [1, 2], color: 'var(--warn)', axis: 'right', name: 'Likes' }],
    yMax: 20, yTicks: [0, 20], right: { max: 2, ticks: [0, 1, 2], fmt: v => `${v}k` },
  });
  assert.ok(out.includes('<svg'), 'still renders — an unknown option is ignored, not fatal');
  assert.ok(!out.includes('1k'), 'no right-axis tick is drawn');
  assert.ok(!out.includes('2k'), 'no right-axis tick is drawn');
  // Both series are plotted, both against the SAME (left) scale: 20 → top of
  // the plot, 2 → near the floor. If a second scale existed, the two series
  // would share a y-range and their paths would overlap.
  const paths = out.match(/class="ln-path"/g) || [];
  assert.equal(paths.length, 2, 'both series still draw');
});

// ── strokes, dots, hits ───────────────────────────────────────────────────────

test('lineChart — stroke path uses ln-path class', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)' }], yMax: 3, yTicks: [3] });
  assert.ok(out.includes('class="ln-path"'), 'Stroke path must have ln-path class');
});

test('lineChart — dashed series uses stroke-dasharray', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'red', dashed: true }], yMax: 3, yTicks: [3] });
  assert.ok(out.includes('stroke-dasharray="5 4"'), 'Dashed series must have 5 4 dasharray');
});

test('lineChart — dots have ln-dot class when dots=true and n<=24', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)' }], yMax: 3, yTicks: [3], dots: true });
  assert.ok(out.includes('class="ln-dot"'), 'Dots must have ln-dot class');
});

test('lineChart — dots suppressed when dots=false', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'red' }], yMax: 3, yTicks: [3], dots: false });
  assert.ok(!out.includes('class="ln-dot"'), 'No ln-dot when dots=false');
});

test('lineChart — dots suppressed when series has >24 points', async () => {
  const { lineChart } = await loadCharts();
  const pts = Array.from({ length: 30 }, (_, i) => i + 1);
  const out = lineChart({ series: [{ points: pts, color: 'red' }], yMax: 30, yTicks: [30], dots: true });
  assert.ok(!out.includes('class="ln-dot"'), 'No dots for n>24');
});

test('lineChart — hit-targets have chart-hit class and data-cv', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [10, 20, 30], color: 'var(--accent)', name: 'Views' }], yMax: 30, yTicks: [30] });
  assert.ok(out.includes('class="chart-hit"'), 'Hit-targets must have chart-hit class');
  assert.ok(out.includes('data-cv='), 'Hit-targets must have data-cv');
});

test('lineChart — hit-targets use r=9', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'red', name: 'S' }], yMax: 3, yTicks: [3] });
  const hitCircles = out.match(/<circle class="chart-hit"[^>]*>/g) || [];
  assert.ok(hitCircles.length > 0, 'Should have hit-target circles');
  for (const c of hitCircles) {
    assert.ok(c.includes('r="9"'), `Hit circle should have r="9": ${c}`);
  }
});

// ── area fill ─────────────────────────────────────────────────────────────────

test('lineChart — per-series fill=true emits ln-area path and gradient', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)', fill: true }], yMax: 3, yTicks: [3] });
  assert.ok(out.includes('class="ln-area"'), 'Area path must have ln-area class');
  assert.ok(out.includes('<linearGradient'), 'Area fill must use linearGradient');
  // §7: auto area fill uses 14% alpha (subtle gradient for ≤4 series).
  assert.ok(out.includes('14%'), 'Area gradient must use 14% alpha stop');
});

test('lineChart — area gradient id unique per series', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [
      { points: [1, 2, 3], color: 'var(--accent)', fill: true, name: 'S1' },
      { points: [4, 5, 6], color: 'var(--warn)', fill: true, name: 'S2' },
    ],
    yMax: 6, yTicks: [6],
  });
  const gradIds = out.match(/id="area-grad-(\d+)"/g) || [];
  assert.strictEqual(gradIds.length, 2, 'Should have 2 gradient defs');
  assert.notStrictEqual(gradIds[0], gradIds[1], 'Gradient ids must be distinct');
});

// ── geometry ─────────────────────────────────────────────────────────────────

test('lineChart — geometry: coordinates are finite (no NaN)', async () => {
  const { lineChart } = await loadCharts();
  const pts = [10, 20, 30, 40, 50];
  const out = lineChart({ series: [{ points: pts, color: 'var(--accent)' }], yMax: 50, yTicks: [0, 50] });
  assert.ok(!out.includes('NaN'), 'No NaN coordinates');
});

test('lineChart — xFracs: points placed by fraction, not index', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [10, 20], color: 'red', xFracs: [0, 1] }],
    yMax: 20, yTicks: [20],
    width: 100, padL: 0, padR: 0, padT: 0, padB: 0,
  });
  // With xFracs [0,1] and width 100, x coords should be 0 and 100
  assert.ok(out.includes('M0.0'), 'First point at x=0 with xFrac=0');
  assert.ok(out.includes('100.0'), 'Last point at x=100 with xFrac=1');
});

// ── escaping ─────────────────────────────────────────────────────────────────

test('lineChart — escaping: series name and color escaped', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2, 3], color: 'red"/><script>evil</script>', name: '<b>Name</b>' }],
    yMax: 3, yTicks: [3],
  });
  assert.ok(!out.includes('<script>evil'), 'Color XSS escaped');
  assert.ok(!out.includes('<b>Name</b>'), 'Name XSS escaped');
});

test('lineChart — escaping: xLabel and yFmt output escaped', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2], color: 'red' }],
    yMax: 2, yTicks: [1, 2],
    xLabels: ['<Jan>'],
    yFmt: () => '<bad>',
  });
  assert.ok(!out.includes('<Jan>'), 'xLabel must be escaped');
  assert.ok(!out.includes('<bad>'), 'yFmt output must be escaped');
});

// ── §3 disambiguateSeries (same-hue collision) ───────────────────────────────

test('disambiguateSeries — single series returned UNCHANGED (same ref)', async () => {
  const { disambiguateSeries } = await loadCharts();
  const series = [{ points: [1, 2, 3], color: '#FF0000', name: 'YouTube' }];
  assert.strictEqual(disambiguateSeries(series), series, 'single series is the same array ref');
});

test('disambiguateSeries — distinct hues returned UNCHANGED (same ref, no added fields)', async () => {
  const { disambiguateSeries } = await loadCharts();
  // Spotify green (#1DB954-ish ~ hue 145) + Twitch purple (#9146FF ~ hue 265) —
  // far apart on the wheel, so no disambiguation should occur.
  const series = [
    { points: [1, 2, 3], color: '#1DB954', name: 'Spotify' },
    { points: [4, 5, 6], color: '#9146FF', name: 'Twitch' },
  ];
  const out = disambiguateSeries(series);
  assert.strictEqual(out, series, 'distinct-hue series array is the same ref (byte-identical output)');
  assert.ok(!('_dash' in out[0]) && !('_dash' in out[1]), 'no _dash flag added');
});

test('disambiguateSeries — var() colors never cluster (unparseable hue)', async () => {
  const { disambiguateSeries } = await loadCharts();
  // Mirrors the C-03 contract chart: two CSS-var-colored series. Hue is not
  // derivable from var(), so they must NOT be treated as a collision.
  const series = [
    { points: [1, 2, 3], color: 'var(--accent)', name: 'A' },
    { points: [4, 5, 6], color: 'var(--good)', name: 'B' },
  ];
  assert.strictEqual(disambiguateSeries(series), series, 'var-colored series untouched (same ref)');
});

test('disambiguateSeries — the red pileup gets dash then lift', async () => {
  const { disambiguateSeries } = await loadCharts();
  // Apple #FC3C44 (~hue 357), YouTube #FF0000 (hue 0), SoundCloud #FF5500 (~hue 20)
  // — all within ~20° but Apple/YouTube are within 14°. Build a tight cluster of
  // three near-identical reds to exercise dash (2nd) + lift (3rd).
  const series = [
    { points: [1, 2, 3], color: '#FF0000', name: 'YouTube' },
    { points: [2, 3, 4], color: '#FC3C44', name: 'Apple' },
    { points: [3, 4, 5], color: '#FF0A0A', name: 'YT Music' },
  ];
  const out = disambiguateSeries(series);
  assert.notStrictEqual(out, series, 'a real collision returns a new array');
  assert.ok(!out[0]._dash, '1st (anchor) is undashed');
  assert.equal(out[1]._dash, true, '2nd in the cluster is dashed');
  assert.ok(!out[2]._dash, '3rd is lifted, not dashed');
  assert.match(String(out[2].color), /color-mix\(in oklch/, '3rd gets a lightness lift via color-mix');
});

test('lineChart — same-hue cluster emits a "6 3" disambiguation dash on the 2nd line', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [
      { points: [1, 2, 3], color: '#FF0000', name: 'YouTube' },
      { points: [2, 3, 4], color: '#FC3C44', name: 'Apple' },
    ],
    yMax: 4, yTicks: [0, 4],
  });
  assert.ok(out.includes('stroke-dasharray="6 3"'), '2nd same-hue line dashed with "6 3"');
});

test('lineChart — explicit caller dashed keeps "5 4" (author intent wins over disambiguation)', async () => {
  const { lineChart } = await loadCharts();
  // Two var-colored series, the 2nd explicitly dashed (the C-03 shape). The
  // explicit dash must stay "5 4" and disambiguation must not interfere.
  const out = lineChart({
    series: [
      { points: [1, 2, 3], color: 'var(--accent)', name: 'A' },
      { points: [2, 3, 4], color: 'var(--good)', name: 'B', dashed: true },
    ],
    yMax: 4, yTicks: [0, 4],
  });
  assert.ok(out.includes('stroke-dasharray="5 4"'), 'explicit dashed series keeps "5 4"');
  assert.ok(!out.includes('stroke-dasharray="6 3"'), 'no disambiguation dash applied to var-colored series');
});

test('disambiguateSeries — non-array / empty input is returned as-is', async () => {
  const { disambiguateSeries } = await loadCharts();
  assert.deepEqual(disambiguateSeries([]), []);
  assert.equal(disambiguateSeries(null), null);
  assert.equal(disambiguateSeries(undefined), undefined);
});

// ── visible data-point markers (ln-marker) ────────────────────────────────────

test('_markerIndices — n≤cap: all indices present', async () => {
  const { _markerIndices, MARKER_DENSE_CAP } = await loadCharts();
  // Small series: every index should be in the set
  for (const n of [2, 5, 10, MARKER_DENSE_CAP]) {
    const set = _markerIndices(n);
    assert.strictEqual(set.size, n, `n=${n}: all ${n} indices expected`);
    for (let i = 0; i < n; i++) assert.ok(set.has(i), `index ${i} must be present for n=${n}`);
  }
});

test('_markerIndices — n>cap: first and last always included', async () => {
  const { _markerIndices, MARKER_DENSE_CAP } = await loadCharts();
  const n = MARKER_DENSE_CAP * 3; // well above cap
  const set = _markerIndices(n);
  assert.ok(set.has(0), 'first index (0) always present for dense series');
  assert.ok(set.has(n - 1), 'last index always present for dense series');
  // Size is less than n (sparse)
  assert.ok(set.size < n, 'dense series produces a sparse marker set');
});

test('_markerIndices — n=0 → empty set', async () => {
  const { _markerIndices } = await loadCharts();
  assert.strictEqual(_markerIndices(0).size, 0);
});

test('lineChart — ln-marker emitted when dots=false (sparse case)', async () => {
  const { lineChart } = await loadCharts();
  // dots defaults to true but still applies here; test explicit dots=false
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)' }], yMax: 3, yTicks: [3], dots: false });
  assert.ok(out.includes('class="ln-marker"'), 'ln-marker circles must be present when dots=false');
});

test('lineChart — ln-marker emitted for dense series (>24 points, dots=true)', async () => {
  const { lineChart } = await loadCharts();
  // n=30 > 24, so ln-dot is suppressed; ln-marker should appear instead
  const pts = Array.from({ length: 30 }, (_, i) => i + 1);
  const out = lineChart({ series: [{ points: pts, color: 'red' }], yMax: 30, yTicks: [30], dots: true });
  assert.ok(!out.includes('class="ln-dot"'), 'No ln-dot for n>24');
  assert.ok(out.includes('class="ln-marker"'), 'ln-marker must be present for n>24');
});

test('lineChart — ln-marker NOT emitted when dots=true and n<=24 (ln-dot covers it)', async () => {
  const { lineChart } = await loadCharts();
  // dots=true, n=3 (≤24): ln-dot is drawn; ln-marker should be skipped to avoid double dots
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'red' }], yMax: 3, yTicks: [3], dots: true });
  assert.ok(out.includes('class="ln-dot"'), 'ln-dot present when dots=true and n<=24');
  assert.ok(!out.includes('class="ln-marker"'), 'ln-marker skipped when ln-dot already covers all points');
});

test('lineChart — ln-marker uses r=2.5 and surface stroke ring', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({ series: [{ points: [1, 2, 3], color: 'var(--accent)' }], yMax: 3, yTicks: [3], dots: false });
  const markers = out.match(/<circle class="ln-marker"[^>]*>/g) || [];
  assert.ok(markers.length > 0, 'Should have ln-marker circles');
  for (const m of markers) {
    assert.ok(m.includes('r="2.5"'), `ln-marker should have r="2.5": ${m}`);
    assert.ok(m.includes('stroke="var(--sf-raised)"'), `ln-marker should have surface stroke ring: ${m}`);
    assert.ok(m.includes('stroke-width="1.5"'), `ln-marker should have stroke-width="1.5": ${m}`);
  }
});

test('lineChart — ln-marker escaping: color attribute escaped', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2, 3], color: 'red"/><script>evil</script>', name: 'S' }],
    yMax: 3, yTicks: [3], dots: false,
  });
  assert.ok(!out.includes('<script>evil'), 'ln-marker color must be XSS-escaped');
});

test('lineChart — ln-marker cap: dense series (n>MARKER_DENSE_CAP) does not draw all points', async () => {
  const { lineChart, MARKER_DENSE_CAP } = await loadCharts();
  const n = MARKER_DENSE_CAP * 3;
  const pts = Array.from({ length: n }, (_, i) => i + 1);
  const out = lineChart({ series: [{ points: pts, color: 'red' }], yMax: n, yTicks: [n], dots: false });
  const markerCount = (out.match(/class="ln-marker"/g) || []).length;
  assert.ok(markerCount < n, `Dense series must have fewer markers than points: got ${markerCount} for n=${n}`);
  assert.ok(markerCount >= 2, 'At least first and last must be present');
});

// ── nearest-point snap (chart-tooltip.js source checks) ──────────────────────

test('chart-tooltip.js source contains nearest-point snap logic', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-tooltip.js'),
    'utf8',
  );
  assert.ok(src.includes('_nearestHit'), 'Must have _nearestHit function for snap logic');
  assert.ok(src.includes('_lineChartSvg'), 'Must have _lineChartSvg helper to detect linechart container');
  assert.ok(src.includes('linechart'), 'Must check for linechart class');
  assert.ok(src.includes('chart-snap-guide'), 'Must reference chart-snap-guide class for guideline');
  assert.ok(src.includes('chart-snap-ring'), 'Must reference chart-snap-ring class for highlight ring');
});

test('chart-tooltip.js snap overlay functions are clean of inline on* handlers', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-tooltip.js'),
    'utf8',
  );
  // No inline event handlers
  assert.ok(!/\bon\w+\s*=/.test(src), 'No inline on* handlers in chart-tooltip.js');
});

test('chart-tooltip.js _removeOverlay cleans up both guide and ring', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-tooltip.js'),
    'utf8',
  );
  // _removeOverlay must null both references
  assert.ok(src.includes('_snapGuide = null'), '_snapGuide must be nulled in _removeOverlay');
  assert.ok(src.includes('_snapRing  = null') || src.includes('_snapRing = null'), '_snapRing must be nulled in _removeOverlay');
});

test('chart-tooltip.js pointerleave calls _removeOverlay (cleanup on window exit)', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-tooltip.js'),
    'utf8',
  );
  assert.ok(src.includes('_removeOverlay()'), 'pointerleave / cleanup paths must call _removeOverlay');
});
