'use strict';

// charts-sparkline.test.js — Builder-A ownership.
// Tests: sparkline (fixes B-02/B-09/E-07), sparkBaseline (B-20), niceAxis (B-10).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

test('sparkline — CONTRACT: returns empty string for <2 finite points', async () => {
  const { sparkline } = await loadCharts();
  // Empty and single-value arrays
  assert.strictEqual(sparkline([]), '');
  assert.strictEqual(sparkline([1]), '');
  // NaN and undefined are non-finite → filtered out → fewer than 2 → ''
  assert.strictEqual(sparkline([NaN, NaN]), '');
  assert.strictEqual(sparkline([undefined, undefined]), '');
  // Note: null coerces to Number(null)=0, which IS finite, so [null,null] renders
  // a flat line at 0 (this is intentional behavior matching real call sites that
  // can pass [0,0] for newly-scraped artists with zero engagement)
});

test('sparkline — CONTRACT: returns non-empty string for ≥2 finite points', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3]);
  assert.ok(out.length > 0, 'Should return non-empty string');
  assert.ok(out.startsWith('<svg class="spark"'), 'Should start with <svg class="spark"');
});

test('sparkline — B-02: preserveAspectRatio="xMidYMid meet" (not "none")', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { w: 160, h: 40 });
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'Must use xMidYMid meet');
  assert.ok(!out.includes('preserveAspectRatio="none"'), 'Must not use none');
});

test('sparkline — B-02: has width and height attrs for intrinsic aspect ratio', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { w: 200, h: 34 });
  assert.ok(out.includes('width="200"'), 'Must have width attr');
  assert.ok(out.includes('height="34"'), 'Must have height attr');
  assert.ok(out.includes('viewBox="0 0 200 34"'), 'ViewBox must match w/h');
});

test('sparkline — B-09: hit-targets use r=9', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { name: 'Test' });
  // All chart-hit circles in sparkline should have r="9"
  const hitMatches = out.match(/<circle class="chart-hit"[^>]*r="(\d+)"/g) || [];
  assert.ok(hitMatches.length > 0, 'Should have hit-target circles');
  for (const m of hitMatches) {
    assert.ok(m.includes('r="9"'), `Hit target should have r=9, got: ${m}`);
  }
});

test('sparkline — E-07: ariaHidden=true → aria-hidden="true", no role', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { ariaHidden: true });
  assert.ok(out.includes('aria-hidden="true"'), 'Must have aria-hidden="true"');
  assert.ok(!out.includes('role="img"'), 'Must not have role="img" when decorative');
});

test('sparkline — E-07: named series → role="img" aria-label', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { name: 'Total reach' });
  assert.ok(out.includes('role="img"'), 'Must have role="img" when named');
  assert.ok(out.includes('aria-label="Total reach trend"'), 'Must have aria-label with name');
});

test('sparkline — E-07: no name and no ariaHidden → aria-hidden="true"', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { name: '' });
  assert.ok(out.includes('aria-hidden="true"'), 'No name = decorative = aria-hidden');
});

test('sparkline — area fill (B-12/§8.3): 30% vertical gradient when fill=true', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, 2, 3], { fill: true, color: 'var(--accent)' });
  assert.ok(out.includes('<linearGradient'), 'Must use linearGradient for area fill');
  // D-4 (DESIGN.md §7): area-fill alpha lifted 18% → 30% for visibility.
  assert.ok(out.includes('30%'), 'Gradient stop must be 30%');
  assert.ok(out.includes('stop-color="transparent"'), 'Bottom stop must be transparent');
});

test('sparkline — area fill uses unique gradient ids (no collision)', async () => {
  const { sparkline } = await loadCharts();
  const out1 = sparkline([1, 2, 3], { fill: true });
  const out2 = sparkline([4, 5, 6], { fill: true });
  const id1 = (out1.match(/id="(spark-grad-\d+)"/) || [])[1];
  const id2 = (out2.match(/id="(spark-grad-\d+)"/) || [])[1];
  assert.ok(id1 && id2, 'Both should have gradient ids');
  assert.notStrictEqual(id1, id2, 'Gradient ids must be unique per render');
});

test('sparkline — dots: radius 2px, gated on dots=true', async () => {
  const { sparkline } = await loadCharts();
  const withDots = sparkline([1, 2, 3], { dots: true, color: 'red' });
  // Non-hit-target circles (dots) should have r="2"
  const dotMatches = withDots.match(/<circle[^>]*r="2"[^>]*/g) || [];
  assert.ok(dotMatches.length > 0, 'Should have dot circles at r=2');

  const noDots = sparkline([1, 2, 3], { dots: false });
  // Only hit-target circles (r=9) should exist
  const noDotCircles = noDots.match(/<circle[^>]*r="2"/g) || [];
  assert.strictEqual(noDotCircles.length, 0, 'No dots when dots=false');
});

test('sparkline — geometry: finite-number filtering (NaN/null ignored)', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([1, null, NaN, 3]);
  assert.ok(out.length > 0, 'Should render with 2 finite points');
  assert.ok(!out.includes('NaN'), 'No NaN in coordinates');
});

test('sparkline — geometry: all-equal values produce finite Y coordinates', async () => {
  const { sparkline } = await loadCharts();
  const out = sparkline([5, 5, 5]);
  assert.ok(out.length > 0, 'Should render flat line for equal values');
  assert.ok(!out.includes('NaN'), 'No NaN in flat-line coordinates (span fallback ||1)');
});

test('sparkline — geometry: first point at left pad, last at right pad', async () => {
  const { sparkline } = await loadCharts();
  const w = 160, h = 40, pad = 4;
  const out = sparkline([0, 50, 100], { w, h, name: 'T' });
  // First point x should be 4.0 (pad)
  assert.ok(out.includes('M4.0'), 'First point should be at left pad x=4.0');
  // Last point x should be w - pad = 156.0
  assert.ok(out.includes('156.0'), 'Last point should be at right pad x=156.0');
});

test('sparkline — hit-target density: MAX_HITS=120 for long series', async () => {
  const { sparkline } = await loadCharts();
  const pts = Array.from({ length: 500 }, (_, i) => i);
  const out = sparkline(pts, { name: 'Dense' });
  const hitCount = (out.match(/class="chart-hit"/g) || []).length;
  assert.ok(hitCount <= 120, `Should cap at MAX_HITS=120, got ${hitCount}`);
  // First and last should always be present
  assert.ok(hitCount >= 2, 'First and last hit-targets always present');
});

test('sparkline — escaping: XSS in name/color/label is escaped', async () => {
  const { sparkline } = await loadCharts();
  const xssName = '<script>alert(1)</script>';
  const xssColor = 'red"/><script>evil</script>';
  const out = sparkline([1, 2, 3], { name: xssName, color: xssColor });
  assert.ok(!out.includes('<script>'), 'No raw <script> tag in output');
  assert.ok(out.includes('&lt;script&gt;'), 'Script tag should be entity-escaped');
});

// ── sparkBaseline (B-20) ────────────────────────────────────────────────────

test('sparkBaseline — returns dashed-baseline placeholder SVG', async () => {
  const { sparkBaseline } = await loadCharts();
  const out = sparkBaseline({ w: 160, h: 40 });
  assert.ok(out.includes('<svg'), 'Should be SVG');
  assert.ok(out.includes('class="spark spark-empty"'), 'Should have spark-empty class');
  assert.ok(out.includes('aria-hidden="true"'), 'Should be aria-hidden');
  assert.ok(out.includes('stroke-dasharray'), 'Should have dashed stroke');
  assert.ok(out.includes('var(--rule-strong)'), 'Should use --rule-strong color');
});

test('sparkBaseline — uses xMidYMid meet (same as sparkline)', async () => {
  const { sparkBaseline } = await loadCharts();
  const out = sparkBaseline({ w: 200, h: 34 });
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'), 'Must use xMidYMid meet');
});

test('sparkBaseline — default opts (160×40)', async () => {
  const { sparkBaseline } = await loadCharts();
  const out = sparkBaseline();
  assert.ok(out.includes('width="160"'), 'Default width 160');
  assert.ok(out.includes('height="40"'), 'Default height 40');
});

// ── niceAxis (CONTRACT + B-10) ──────────────────────────────────────────────

test('niceAxis — CONTRACT: niceAxis(0) → {yMax:0, yTicks:[]}', async () => {
  const { niceAxis } = await loadCharts();
  const r = niceAxis(0);
  assert.deepStrictEqual(r, { yMax: 0, yTicks: [] });
});

test('niceAxis — CONTRACT: niceAxis(0, 4) → {yMax:0, yTicks:[]}', async () => {
  const { niceAxis } = await loadCharts();
  const r = niceAxis(0, 4);
  assert.deepStrictEqual(r, { yMax: 0, yTicks: [] });
});

test('niceAxis — CONTRACT: negative input → {yMax:0, yTicks:[]}', async () => {
  const { niceAxis } = await loadCharts();
  assert.deepStrictEqual(niceAxis(-5), { yMax: 0, yTicks: [] });
  assert.deepStrictEqual(niceAxis(-100, 4), { yMax: 0, yTicks: [] });
});

test('niceAxis — CONTRACT: NaN → {yMax:0, yTicks:[]}', async () => {
  const { niceAxis } = await loadCharts();
  assert.deepStrictEqual(niceAxis(NaN), { yMax: 0, yTicks: [] });
});

test('niceAxis — CONTRACT: niceAxis(1000, 4) golden', async () => {
  const { niceAxis } = await loadCharts();
  const r = niceAxis(1000, 4);
  assert.strictEqual(r.yMax, 1000);
  assert.ok(r.yTicks.includes(0), 'Ticks should include 0');
  assert.ok(r.yTicks.includes(1000), 'Ticks should include yMax');
});

test('niceAxis — B-10: niceAxis(1.001, 4).yTicks.length <= 6', async () => {
  const { niceAxis } = await loadCharts();
  const r = niceAxis(1.001, 4);
  assert.ok(r.yTicks.length <= 6, `Should have ≤6 ticks, got ${r.yTicks.length}`);
});

test('niceAxis — tickCount honored (3, 2, 5)', async () => {
  const { niceAxis } = await loadCharts();
  const r3 = niceAxis(100, 3);
  assert.ok(r3.yTicks.length <= 5, 'tickCount=3 should produce ≤5 ticks');
  const r2 = niceAxis(100, 2);
  assert.ok(r2.yTicks.length <= 4, 'tickCount=2 should produce ≤4 ticks');
  const r5 = niceAxis(1000, 5);
  assert.ok(r5.yTicks.length <= 7, 'tickCount=5 should produce ≤7 ticks');
});

test('niceAxis — large numbers: no exponential notation', async () => {
  const { niceAxis } = await loadCharts();
  const r = niceAxis(1e12, 4);
  assert.ok(Number.isFinite(r.yMax), 'yMax must be finite');
  assert.ok(r.yTicks.every(Number.isFinite), 'All ticks must be finite');
  // None should be in exponential notation (we check the string form)
  for (const t of r.yTicks) {
    assert.ok(!String(t).includes('e+'), `Tick ${t} should not use exponential notation`);
  }
});
