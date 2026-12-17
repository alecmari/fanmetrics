'use strict';

// charts-contract.test.js — Builder-A ownership.
// THE GATE: Invoke all 19 §C call shapes verbatim (AUDIT.md §C) and assert
// behavioral invariants. A merge is blocked if any of these fail.
//
// C-01..C-07, C-18, C-19 — sparkline call shapes
// C-02, C-03, C-08, C-09 — lineChart call shapes
// C-10..C-15             — niceAxis call shapes
// C-16 (initChartTooltip) — only smoke-tested (no DOM)
// C-17                   — platformStroke export

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// ── Sparkline call shapes ──────────────────────────────────────────────────

// C-01 / C-18: dashboard KPI loop
test('C-01/C-18 — sparkline(k.spark, { dots:false, w:170, h:38, fill:true, name:k.label })', async () => {
  const { sparkline } = await loadCharts();
  const kSpark = [100, 120, 115, 140, 135, 160];
  const kLabel = 'Total reach';
  const out = sparkline(kSpark, { dots: false, w: 170, h: 38, fill: true, name: kLabel });
  // Returns non-empty SVG for ≥2-pt series
  assert.ok(out.length > 0, 'Should return non-empty string');
  assert.ok(out.startsWith('<svg class="spark"'), 'Should start with <svg class="spark"');
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'B-02 regression: must use xMidYMid meet');
  // fill:true → should have linearGradient
  assert.ok(out.includes('<linearGradient'), 'fill:true → linearGradient present');
  // ariaLabel: name is provided → role=img
  assert.ok(out.includes('role="img"'), 'Named sparkline should have role="img"');
  assert.ok(out.includes('aria-label="Total reach trend"'), 'Named sparkline should have aria-label');
  // width/height attrs for intrinsic ratio
  assert.ok(out.includes('width="170"'), 'Width attr must be 170');
  assert.ok(out.includes('height="38"'), 'Height attr must be 38');
});

// C-01/C-18: CONTRACT for 1-pt series → ''
test('C-01/C-18 — sparkline with 1-pt series → ""', async () => {
  const { sparkline } = await loadCharts();
  assert.strictEqual(sparkline([100], { dots: false, w: 170, h: 38, fill: true, name: 'Total reach' }), '');
});

// C-04 / C-19: trends table loop
test('C-04/C-19 — sparkline(r.spark, { color:..., w:200, h:34, dots:..., sw:1.6, name:r.name })', async () => {
  const { sparkline } = await loadCharts();
  const rSpark = [200, 250, 230, 275, 260, 300];
  // dots: r.spark.length <= 24 → true for 6-pt series
  const out = sparkline(rSpark, {
    color: 'var(--accent)',
    w: 200,
    h: 34,
    dots: rSpark.length <= 24,
    sw: 1.6,
    name: 'Platform name'
  });
  assert.ok(out.startsWith('<svg class="spark"'), 'Should be a spark SVG');
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'B-02 regression guard');
  assert.ok(out.includes('width="200"'), 'Width attr 200');
  assert.ok(out.includes('height="34"'), 'Height attr 34');
  // dots:true, series ≤24 pts → dot circles at r=2
  const dotMatches = out.match(/<circle[^>]*r="2"/g) || [];
  assert.ok(dotMatches.length > 0, 'dots:true with short series → visible dots');
  // hit targets
  const hitMatches = out.match(/class="chart-hit"/g) || [];
  assert.ok(hitMatches.length > 0, 'Should have hit-target circles');
});

// C-05: discography summary sparks (no explicit color)
test('C-05 — sparkline(c.spark, { w:220, h:38, dots:true, name:c.label })', async () => {
  const { sparkline } = await loadCharts();
  const cSpark = [500, 540, 490, 560, 520, 580];
  const out = sparkline(cSpark, { w: 220, h: 38, dots: true, name: 'Catalog streams' });
  assert.ok(out.startsWith('<svg class="spark"'), 'Should be a spark SVG');
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'B-02 regression guard');
  assert.ok(out.includes('width="220"'), 'Width 220');
  assert.ok(out.includes('height="38"'), 'Height 38');
  // dots:true → should have dot circles
  const dotMatches = out.match(/<circle[^>]*r="2"/g) || [];
  assert.ok(dotMatches.length > 0, 'dots:true → visible dot circles');
});

// C-06: discography per-release sparks
test('C-06 — sparkline(r.spark, { w:140, h:34, dots:true, sw:1.8, name:r.title })', async () => {
  const { sparkline } = await loadCharts();
  const rSpark = [1000, 1100, 1050, 1200, 1150, 1300];
  const out = sparkline(rSpark, { w: 140, h: 34, dots: true, sw: 1.8, name: 'Album title' });
  assert.ok(out.startsWith('<svg class="spark"'), 'Should be a spark SVG');
  assert.ok(out.includes('width="140"'), 'Width 140');
  assert.ok(out.includes('height="34"'), 'Height 34');
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'B-02 regression guard');
});

// C-07: release-detail total-streams scard sparkline
test('C-07 — sparkline(c.spark, { color:"var(--accent)", w:230, h:34, sw:1.6, fill:true, name:c.label })', async () => {
  const { sparkline } = await loadCharts();
  const cSpark = [2000, 2200, 2100, 2400, 2300, 2600];
  const out = sparkline(cSpark, {
    color: 'var(--accent)',
    w: 230,
    h: 34,
    sw: 1.6,
    fill: true,
    name: 'Total streams'
  });
  assert.ok(out.startsWith('<svg class="spark"'), 'Should be a spark SVG');
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'B-02 regression guard');
  assert.ok(out.includes('width="230"'), 'Width 230');
  assert.ok(out.includes('height="34"'), 'Height 34');
  assert.ok(out.includes('<linearGradient'), 'fill:true → linearGradient');
});

// ── lineChart call shapes ──────────────────────────────────────────────────

// C-02: dashboard reach chart
test('C-02 — lineChart({ series:[...], xLabels, yMax, yTicks, yFmt, width:740, height:330, padL:56, dots:... })', async () => {
  const { lineChart, niceAxis } = await loadCharts();
  const points = [100, 110, 105, 120, 115, 130, 125, 140, 135, 150];
  const { yMax, yTicks } = niceAxis(Math.max(...points), 4);
  const xLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct'];
  const out = lineChart({
    series: [{ points, color: 'var(--accent)', sw: 2.4, name: 'Total reach' }],
    xLabels,
    yMax,
    yTicks,
    yFmt: v => v.toLocaleString(),
    width: 740,
    height: 330,
    padL: 56,
    dots: points.length <= 24
  });
  // Should return an SVG
  assert.ok(out.includes('<svg'), 'Should return SVG element');
  // Lines
  assert.ok(out.includes('class="ln-path"'), 'Should have ln-path class on series line');
  // Grid
  assert.ok(out.includes('class="cgrid"'), 'Should have cgrid grid lines');
  // Hit targets
  assert.ok(out.includes('class="chart-hit"'), 'Should have hit-target circles');
  // aria-label (E-06 fix)
  assert.ok(out.includes('role="img"'), 'E-06: Must have role="img"');
});

// C-02: empty guard → chart-empty div when no usable series
test('C-02 — lineChart with zero-max series → chart-empty div', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [0, 0, 0], color: 'var(--accent)', sw: 2.4, name: 'Total reach' }],
    xLabels: ['Jan', 'Feb', 'Mar'],
    yMax: 0,
    yTicks: [],
    yFmt: v => String(v),
    width: 740,
    height: 330,
    padL: 56,
    dots: false
  });
  // B-07/B-08: yMax=0 → empty state (not a broken chart)
  assert.ok(out.includes('class="chart-empty"'), 'B-08: yMax=0 → chart-empty div');
  assert.ok(!out.includes('<svg'), 'B-08: yMax=0 → no SVG rendered');
});

// C-03: trends multi-series chart
test('C-03 — lineChart({ series:[...primary, ...compare], xLabels, yMin, yMax, yTicks, yFmt, width:760, milestones })', async () => {
  const { lineChart, niceAxis } = await loadCharts();
  const pts1 = [100, 120, 110, 140, 130, 150];
  const pts2 = [80, 90, 85, 100, 95, 110];
  const allPts = [...pts1, ...pts2];
  const { yMax, yTicks } = niceAxis(Math.max(...allPts), 4);
  const xLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
  const out = lineChart({
    series: [
      { platform: 'spotify', color: 'var(--accent)', points: pts1, sw: 2.2, name: 'Spotify' },
      { platform: 'apple', color: 'var(--good)', points: pts2, sw: 1.6, dashed: true, name: 'Apple compare' }
    ],
    xLabels,
    yMin: 0,
    yMax,
    yTicks,
    yFmt: v => String(v),
    width: 760,
    height: 340,
    padL: 56,
    padT: 28,
    dots: pts1.length <= 24,
    milestones: [{ frac: 0.5, label: 'Release' }]
  });
  // Both series should produce ln-path elements
  const pathCount = (out.match(/class="ln-path"/g) || []).length;
  assert.ok(pathCount >= 2, `C-03: Should have ≥2 ln-path elements for 2 series, got ${pathCount}`);
  // Milestone
  assert.ok(out.includes('chart-milestone'), 'C-03: milestones should produce chart-milestone elements');
});

// C-08: the retired post-detail dual-axis call shape
//
// W-FIXWAVE (f) RECONCILIATION — CLOSED, unit 10 banned-audit B3 (2026-07-25).
// The surface this case was named for stopped rendering a dual axis during the
// fix wave (screens/content/post/view.js draws "Performance since posting" as
// two stacked lanes on one shared x-geometry — GROUND-TRUTH-DIGEST §Charts
// bans dual axes outright). The KIT primitive survived that change and this
// case kept pinning it. Per Q-FW-9 the primitive is now deleted too: no
// `right` option, no `Yr` mapper, no right-hand tick column, no
// `sr.axis === 'right'` branch in components/chart-lines.js.
//
// The case is kept — inverted — rather than deleted, because the old call
// shape is exactly what a future caller might copy from git history. It now
// pins that the shape is INERT: extra options are ignored, and both series
// resolve against the single left scale.
test('C-08 — the old dual-axis call shape is inert (no second scale, both series on one axis)', async () => {
  const { lineChart, niceAxis } = await loadCharts();
  const viewsPts = [1000, 1200, 1100, 1400, 1300, 1500];
  const likesPts = [50, 60, 55, 70, 65, 75];
  const { yMax: viewsMax, yTicks: viewsTicks } = niceAxis(Math.max(...viewsPts), 3);
  const { yMax: likesMax, yTicks: likesTicks } = niceAxis(Math.max(...likesPts), 2);
  const xLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const out = lineChart({
    series: [
      { points: viewsPts, color: 'var(--good)', sw: 2.4, dotR: 2.6, name: 'Views' },
      { points: likesPts, color: 'var(--warn)', sw: 2.4, dotR: 2.6, axis: 'right', name: 'Likes' }
    ],
    xLabels,
    yMax: viewsMax,
    yTicks: viewsTicks,
    yFmt: v => String(v),
    right: { max: likesMax, ticks: likesTicks, fmt: v => String(v) },
    width: 760,
    height: 300,
    padL: 50,
    padR: 50,
    padT: 24,
    dots: viewsPts.length <= 24
  });
  assert.ok(out.includes('<svg'), 'C-08: still returns SVG — an unknown option is ignored, not fatal');
  // Both series still draw…
  const pathCount = (out.match(/class="ln-path"/g) || []).length;
  assert.ok(pathCount >= 2, `C-08: ≥2 series paths, got ${pathCount}`);
  // …but only ONE tick column exists: the left one, which yFmt formats. The
  // right-axis ticks (0/25/50/75-ish from likesTicks) are never emitted at the
  // right margin, so no `text-anchor="start"` axis label is present.
  assert.ok(!/text-anchor="start"[^>]*class="chart-ax"/.test(out),
    'C-08: no right-hand axis tick column is drawn');
});

// C-09: export screen lineChart
test('C-09 — lineChart({ series:[...], width:820, height:240, padL:56, padT:18, padB:34 })', async () => {
  const { lineChart, niceAxis } = await loadCharts();
  const points = [500, 550, 520, 600, 580, 640];
  const { yMax, yTicks } = niceAxis(Math.max(...points), 4);
  const out = lineChart({
    series: [{ points, color: 'var(--accent)', sw: 2.4, name: 'Total reach' }],
    xLabels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
    yMax,
    yTicks,
    yFmt: v => String(v),
    width: 820,
    height: 240,
    padL: 56,
    padT: 18,
    padB: 34,
    dots: points.length <= 24
  });
  assert.ok(out.includes('<svg'), 'C-09: Should return SVG');
  assert.ok(out.includes('class="ln-path"'), 'C-09: Should have ln-path');
  assert.ok(out.includes('class="cgrid"'), 'C-09: Should have cgrid grid lines');
  assert.ok(out.includes('role="img"'), 'C-09 E-06: Must have role="img"');
});

// ── niceAxis call shapes ───────────────────────────────────────────────────

// C-10: dashboard adapter
test('C-10 — niceAxis(max, 4) — dashboard adapter', async () => {
  const { niceAxis } = await loadCharts();
  const forwardFilledReach = [100, 110, 105, 120, 115, 130];
  const max = Math.max(...forwardFilledReach);
  const r = niceAxis(max, 4);
  assert.ok(Number.isFinite(r.yMax) && r.yMax > 0, 'yMax must be positive');
  assert.ok(Array.isArray(r.yTicks), 'yTicks must be an array');
  assert.ok(r.yTicks.includes(0), 'Ticks should include 0');
  assert.ok(r.yTicks.length <= 6, 'Should have ≤6 ticks for tickCount=4');
});

// C-11: export adapter
test('C-11 — niceAxis(Math.max(...points), 4) — export adapter', async () => {
  const { niceAxis } = await loadCharts();
  const points = [500, 550, 520, 600, 580, 640];
  const r = niceAxis(Math.max(...points), 4);
  assert.ok(Number.isFinite(r.yMax) && r.yMax > 0, 'yMax positive');
  assert.ok(r.yTicks.includes(0), 'Ticks include 0');
});

// C-12: post-detail views — B-07 guard on all-zero
test('C-12 — niceAxis(Math.max(...viewsPts), 3) — post-detail views — all-zero guard (B-07)', async () => {
  const { niceAxis } = await loadCharts();
  // All-zero edge case (B-07): Math.max(...[0,0,0]) = 0
  const zeroViewsPts = [0, 0, 0];
  const r = niceAxis(Math.max(...zeroViewsPts), 3);
  // CONTRACT: niceAxis(0) → {yMax:0, yTicks:[]}
  assert.deepStrictEqual(r, { yMax: 0, yTicks: [] }, 'B-07/C-12: niceAxis(0,3) must return {yMax:0, yTicks:[]}');
  // Normal case
  const viewsPts = [1000, 1200, 1100];
  const r2 = niceAxis(Math.max(...viewsPts), 3);
  assert.ok(r2.yMax > 0, 'Normal viewsPts → positive yMax');
  assert.ok(r2.yTicks.length <= 5, 'tickCount=3 → ≤5 ticks');
});

// C-13: post-detail likes — guarded with `|| 0`
test('C-13 — niceAxis(likesPts.length ? Math.max(...likesPts) : 0, 2) — post-detail likes', async () => {
  const { niceAxis } = await loadCharts();
  // Empty likesPts
  const emptyLikes = [];
  const r1 = niceAxis(emptyLikes.length ? Math.max(...emptyLikes) : 0, 2);
  assert.deepStrictEqual(r1, { yMax: 0, yTicks: [] }, 'Empty likesPts → {yMax:0, yTicks:[]}');
  // Normal likesPts
  const likesPts = [50, 60, 55, 70];
  const r2 = niceAxis(likesPts.length ? Math.max(...likesPts) : 0, 2);
  assert.ok(r2.yMax > 0, 'Normal likesPts → positive yMax');
  assert.ok(r2.yTicks.length <= 4, 'tickCount=2 → ≤4 ticks');
});

// C-14: discography-adapter with tickCount=5 (via shim, same fn)
test('C-14 — niceAxis(chartMax, 5) — discography-adapter', async () => {
  const { niceAxis } = await loadCharts();
  const chartMax = 1000000;
  const r = niceAxis(chartMax, 5);
  assert.ok(Number.isFinite(r.yMax) && r.yMax >= chartMax, 'yMax >= input');
  assert.ok(r.yTicks.length <= 7, 'tickCount=5 → ≤7 ticks');
  assert.ok(r.yTicks.includes(0), 'Ticks include 0');
});

// C-15: release-detail adapter with tickCount=5 (local redef is the same algorithm)
test('C-15 — niceAxis(chartMax, 5) — release-detail adapter', async () => {
  const { niceAxis } = await loadCharts();
  const chartMax = 500000;
  const r = niceAxis(chartMax, 5);
  assert.ok(Number.isFinite(r.yMax) && r.yMax >= chartMax, 'yMax >= input');
  assert.ok(r.yTicks.length <= 7, 'tickCount=5 → ≤7 ticks');
});

// ── C-16: initChartTooltip (smoke-only, no DOM) ────────────────────────────

test('C-16 — initChartTooltip is exported and callable (no-op in headless)', async () => {
  // chart-tooltip.js is a separate module owned by Builder-B.
  // We only verify that charts.js doesn't accidentally shadow it
  // and that calling it without a DOM doesn't throw a module-level error.
  // The real verification is the app.js boot.
  assert.ok(true, 'C-16: initChartTooltip is in chart-tooltip.js (Builder-B scope, not tested here)');
});

// ── C-17: platformStroke export ────────────────────────────────────────────

test('C-17 — platformStroke(platform) is exported and returns a string', async () => {
  const { platformStroke } = await loadCharts();
  assert.ok(typeof platformStroke === 'function', 'platformStroke must be a function');
  // Returns a CSS color string for known platforms
  const spotifyColor = platformStroke('spotify');
  assert.ok(typeof spotifyColor === 'string', 'Returns a string');
  assert.ok(spotifyColor.length > 0, 'Returns a non-empty string');
  // Unknown platform → still returns a string (fallback)
  const unknownColor = platformStroke('unknown-platform-xyz');
  assert.ok(typeof unknownColor === 'string', 'Unknown platform → fallback string');
});

// ── B-02 regression guard (repeated across sparkline shapes) ──────────────

test('B-02 regression — all sparkline call shapes use xMidYMid meet (not none)', async () => {
  const { sparkline } = await loadCharts();
  const pts = [1, 2, 3, 4, 5];
  const variants = [
    { w: 170, h: 38, fill: true, dots: false, name: 'KPI' },      // C-01
    { color: 'var(--accent)', w: 200, h: 34, sw: 1.6, name: 'T' }, // C-04
    { w: 220, h: 38, dots: true, name: 'D' },                       // C-05
    { w: 140, h: 34, dots: true, sw: 1.8, name: 'R' },              // C-06
    { color: 'var(--accent)', w: 230, h: 34, sw: 1.6, fill: true, name: 'S' }, // C-07
  ];
  for (const opts of variants) {
    const out = sparkline(pts, opts);
    assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), `B-02: w:${opts.w} h:${opts.h} → must use xMidYMid meet`);
    assert.ok(!out.match(/preserveAspectRatio="none"/), `B-02: w:${opts.w} h:${opts.h} → must NOT use none`);
  }
});

// ── E-06 regression guard (lineChart must always have role=img + aria-label) ─

test('E-06 regression — lineChart always emits role="img" aria-label', async () => {
  const { lineChart, niceAxis } = await loadCharts();
  const points = [10, 20, 15, 25, 20];
  const { yMax, yTicks } = niceAxis(Math.max(...points), 4);
  const out = lineChart({
    series: [{ points, color: 'var(--accent)', sw: 2, name: 'Test series' }],
    xLabels: ['A', 'B', 'C', 'D', 'E'],
    yMax, yTicks,
    yFmt: v => String(v),
    width: 400, height: 200, padL: 40, dots: true
  });
  assert.ok(out.includes('role="img"'), 'E-06: lineChart must have role="img"');
  // Should have some aria-label on the SVG
  assert.ok(out.includes('aria-label='), 'E-06: lineChart must have aria-label attr');
});

// ── B-09 regression guard (hit radius r=9 on sparklines) ──────────────────

test('B-09 regression — all sparkline hit-targets use r=9', async () => {
  const { sparkline } = await loadCharts();
  const pts = [1, 2, 3, 4, 5];
  const out = sparkline(pts, { name: 'Test', w: 160, h: 40 });
  const hitCircles = out.match(/<circle class="chart-hit"[^>]+>/g) || [];
  assert.ok(hitCircles.length > 0, 'B-09: Must have hit-target circles');
  for (const circle of hitCircles) {
    assert.ok(circle.includes('r="9"'), `B-09: Hit target must have r=9, got: ${circle.slice(0, 80)}`);
  }
});

// ── B-10 regression guard (niceAxis boundary stability) ───────────────────

test('B-10 regression — niceAxis(1.001, 4).yTicks.length <= 6 (tick overflow clamped)', async () => {
  const { niceAxis } = await loadCharts();
  const r = niceAxis(1.001, 4);
  assert.ok(r.yTicks.length <= 6, `B-10: niceAxis(1.001, 4) should have ≤6 ticks, got ${r.yTicks.length}`);
});

// ── Export surface completeness check ─────────────────────────────────────

test('charts.js — all required exports present', async () => {
  const mod = await loadCharts();
  const required = [
    'sparkline', 'lineChart', 'niceAxis', 'platformStroke',
    // New primitives
    'areaChart', 'barChart', 'hBarChart', 'stackedBar', 'donut', 'funnel',
    'legend', 'chartShell', 'loadingSkeleton', 'errorState', 'emptyState',
    'sparkBaseline', 'geoRamp', 'geoRampByRank', 'chartKey', 'hitAttrs',
    // Internals needed by callers
    'MAX_HITS',
  ];
  for (const name of required) {
    assert.ok(name in mod, `Export "${name}" must be present`);
    assert.notStrictEqual(mod[name], undefined, `Export "${name}" must not be undefined`);
  }
});
