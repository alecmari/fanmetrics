'use strict';

// charts-bars.test.js — Builder-A ownership.
// Tests: barChart, hBarChart, stackedBar.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// ── barChart ──────────────────────────────────────────────────────────────────

test('barChart — empty data → emptyState with class="chart-empty"', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [] });
  assert.ok(out.includes('class="chart-empty"'), 'Empty data should yield chart-empty');
});

test('barChart — returns SVG with barchart class', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 10 }, { label: 'B', value: 20 }] });
  assert.ok(out.includes('class="barchart"'), 'Should have barchart class');
  assert.ok(out.startsWith('<svg'), 'Should be an SVG');
});

test('barChart — preserveAspectRatio + width=100%', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'X', value: 5 }] });
  assert.ok(out.includes('preserveAspectRatio="xMidYMid meet"'));
  assert.ok(out.includes('width="100%"'));
});

test('barChart — role=img + aria-label', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 5 }], ariaLabel: 'Sources' });
  assert.ok(out.includes('role="img"'));
  assert.ok(out.includes('aria-label="Sources"'));
});

test('barChart — default aria-label when none provided', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 5 }] });
  assert.ok(out.includes('aria-label="Bar chart"'), 'Should have default aria-label');
});

test('barChart — each bar has chart-hit class and data-cv', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 10 }, { label: 'B', value: 20 }, { label: 'C', value: 5 }] });
  const hitMatches = out.match(/class="bar chart-hit"/g) || [];
  assert.strictEqual(hitMatches.length, 3, 'Should have 3 chart-hit bars');
  assert.ok(out.includes('data-cv='), 'Bars must have data-cv');
});

test('barChart — bars have rx=4 (top corner radius)', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 10 }] });
  assert.ok(out.includes('rx="4"'), 'Bar rect should have rx=4 for top corner radius');
});

test('barChart — bar gap ratio ≈0.35', async () => {
  const { barChart } = await loadCharts();
  // With width=480, padL=40, padR=12, 2 bars: plotW=428, slotW=214, barW=214/1.35≈158.5
  const out = barChart({ data: [{ label: 'A', value: 50 }, { label: 'B', value: 100 }], width: 480, padL: 40, padR: 12 });
  // Extract bar widths
  const widths = [...out.matchAll(/width="([\d.]+)"/g)].map(m => parseFloat(m[1]));
  const barWidths = widths.filter(w => w > 5 && w < 300); // filter out viewBox width
  assert.ok(barWidths.length > 0, 'Should have bar width attrs');
  // Each barW should be slot / 1.35
  const slotW = (480 - 40 - 12) / 2;
  const expectedBarW = slotW / 1.35;
  for (const bw of barWidths) {
    if (bw > 10 && bw < 300) { // skip tiny widths from the SVG viewBox
      assert.ok(Math.abs(bw - expectedBarW) < 1, `Bar width ${bw} should be ≈${expectedBarW.toFixed(1)}`);
    }
  }
});

test('barChart — negative values clamped to 0 height', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: -10 }] });
  // Bar height should be 0 or the SVG should not have negative height
  assert.ok(!out.includes('height="-'), 'No negative bar height');
});

test('barChart — gridlines have cgrid class', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 50 }], yTicks: [0, 25, 50], yMax: 50 });
  assert.ok(out.includes('class="cgrid"'), 'Gridlines must have cgrid class');
});

test('barChart — valueLabels shows text above bars', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 42 }], valueLabels: true });
  assert.ok(out.includes('42'), 'Value label text should be present');
  assert.ok(out.includes('t-num-sm'), 'Value label should use t-num-sm class');
});

test('barChart — grouped mode: sub-bars per category', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({
    data: [{ label: 'Jan', values: [{ value: 10, name: 'A' }, { value: 20, name: 'B' }] }],
    grouped: true,
  });
  const hitBars = out.match(/class="bar chart-hit"/g) || [];
  assert.strictEqual(hitBars.length, 2, 'Should have 2 sub-bars for grouped');
});

test('barChart — colorAt function used for colors', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 10 }], colorAt: () => 'pink' });
  assert.ok(out.includes('fill="pink"'), 'colorAt result used as fill');
});

test('barChart — data-chart-key and data-chart-anim when animate=true + chartKey', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: 'A', value: 5 }], chartKey: 'test-key', animate: true });
  assert.ok(out.includes('data-chart-key="test-key"'), 'Should have data-chart-key');
  assert.ok(out.includes('data-chart-anim="draw"'), 'Should have data-chart-anim when animate=true');
});

test('barChart — escaping: label and color XSS escaped', async () => {
  const { barChart } = await loadCharts();
  const out = barChart({ data: [{ label: '<img onerror=1>', value: 5, color: '"/><script>' }] });
  assert.ok(!out.includes('<img onerror=1>'), 'Label must be escaped');
  assert.ok(!out.includes('<script>'), 'Color must be escaped');
});

// ── hBarChart ─────────────────────────────────────────────────────────────────

test('hBarChart — empty data → chart-empty', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [] });
  assert.ok(out.includes('class="chart-empty"'));
});

test('hBarChart — returns div with hbarchart class', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [{ label: 'Rock', value: 50 }] });
  assert.ok(out.includes('class="hbarchart"'), 'Should have hbarchart class');
  assert.ok(out.startsWith('<div'), 'Should be a div (HTML, not SVG)');
});

test('hBarChart — role=img + aria-label', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [{ label: 'X', value: 10 }], ariaLabel: 'Age distribution' });
  assert.ok(out.includes('role="img"'));
  assert.ok(out.includes('aria-label="Age distribution"'));
});

test('hBarChart — fill has chart-hit class and data-cv', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [{ label: 'A', value: 50 }, { label: 'B', value: 25 }], max: 50 });
  const hits = out.match(/hbar-fill[^"]*chart-hit/g) || [];
  // Check that hbar-fill and chart-hit appear together
  assert.ok(out.includes('hbar-fill') && out.includes('chart-hit'), 'hbar-fill must also be chart-hit');
  assert.ok(out.includes('data-cv='), 'Fill must have data-cv');
});

test('hBarChart — width% is the TRUE proportion (no 4% floor), hairline min-width keeps a small real value visible', async () => {
  const { hBarChart } = await loadCharts();
  // Value=50, max=50 → 100%
  const outFull = hBarChart({ data: [{ label: 'A', value: 50 }], max: 50 });
  assert.ok(outFull.includes('100.0%') || outFull.includes('100%'), 'Full bar should be 100%');

  // PX-empty-10: the old `Math.max(4, …)` floor made every share below 4%
  // render at the SAME length — on the Audience screen's 448px track that is a
  // hard 17.9px, so 2.2% and 1.4% were pixel-identical and the bar stopped
  // encoding its own number. Two different values must now produce two
  // different widths.
  const outSmall = hBarChart({ data: [
    { label: 'A', value: 100 },
    { label: 'B', value: 2.2 },
    { label: 'C', value: 1.4 },
  ], max: 100 });
  assert.ok(outSmall.includes('width:2.2%'), '2.2% of max renders at 2.2%, not a 4% floor');
  assert.ok(outSmall.includes('width:1.4%'), '1.4% of max renders at 1.4%, not a 4% floor');

  // A small-but-real value still gets a hairline so it cannot vanish…
  assert.ok(outSmall.includes('min-width:2px'), 'a nonzero value carries the 2px hairline');

  // …and a genuine zero is drawn as zero: absence reads as absence.
  const outZero = hBarChart({ data: [{ label: 'B', value: 0 }], max: 50 });
  assert.ok(outZero.includes('width:0.0%'), 'zero renders at zero width, never a floor');
  // (`min-width:80px` on the row LABEL is unrelated — pin the fill's hairline.)
  assert.ok(!outZero.includes('min-width:2px'), 'zero gets no hairline — it is not a small value, it is none');
});

test('hBarChart — isMax=true → "top" class on fill', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [{ label: 'A', value: 100, isMax: true }] });
  // The fill div should have class "top" (or "hbar-fill top")
  assert.ok(out.includes(' top'), 'isMax should add "top" class');
});

test('hBarChart — showValue=false hides value text', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [{ label: 'A', value: 42 }], showValue: false });
  assert.ok(!out.includes('hbar-val'), 'hbar-val should not appear when showValue=false');
});

test('hBarChart — escaping: label XSS escaped', async () => {
  const { hBarChart } = await loadCharts();
  const out = hBarChart({ data: [{ label: '<script>x</script>', value: 10 }] });
  assert.ok(!out.includes('<script>x</script>'), 'Label must be escaped');
  assert.ok(out.includes('&lt;script&gt;'), 'Script tag should be entity-escaped');
});

// ── stackedBar ────────────────────────────────────────────────────────────────

test('stackedBar — empty → chart-empty', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [] });
  assert.ok(out.includes('class="chart-empty"'));
});

test('stackedBar — returns div with stackedbar class', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: 'Direct', value: 60 }, { label: 'Playlist', value: 40 }] });
  assert.ok(out.includes('class="stackedbar"'));
  assert.ok(out.startsWith('<div'), 'Should be a div');
});

test('stackedBar — has stack-track div', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: 'A', value: 50 }, { label: 'B', value: 50 }] });
  assert.ok(out.includes('class="stack-track"'));
});

test('stackedBar — each segment has bar-seg and chart-hit', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: 'A', value: 60 }, { label: 'B', value: 40 }] });
  const segs = out.match(/class="bar-seg chart-hit"/g) || [];
  assert.strictEqual(segs.length, 2, 'Should have 2 bar-seg chart-hit spans');
  assert.ok(out.includes('data-cv='), 'Segments must have data-cv');
});

test('stackedBar — pct computed from value when not provided', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: 'A', value: 60 }, { label: 'B', value: 40 }] });
  // 60/100 = 60%, 40/100 = 40%
  assert.ok(out.includes('60.00%'), 'First segment should be 60%');
  assert.ok(out.includes('40.00%'), 'Second segment should be 40%');
});

test('stackedBar — explicit pct used when provided', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: 'A', value: 0, pct: 0.7 }, { label: 'B', value: 0, pct: 0.3 }] });
  assert.ok(out.includes('70.00%'), 'Explicit pct=0.7 → 70%');
  assert.ok(out.includes('30.00%'), 'Explicit pct=0.3 → 30%');
});

test('stackedBar — inline label only when pct >= inlineLabelMinPct', async () => {
  const { stackedBar } = await loadCharts();
  // 80% segment gets inline label; 20% does not (default min=12%)
  const out = stackedBar({ segments: [{ label: 'Big', value: 80 }, { label: 'Small', value: 20 }], inlineLabelMinPct: 12 });
  assert.ok(out.includes('>Big<'), 'Big segment (80%) should have inline label');
  // Small segment (20%) should also have inline label since 20 >= 12
  assert.ok(out.includes('>Small<'), 'Small segment (20%) should have inline label');

  // With a segment below threshold (5%)
  const out2 = stackedBar({ segments: [{ label: 'Tiny', value: 5 }, { label: 'Big', value: 95 }], inlineLabelMinPct: 12 });
  // "Tiny" at 5% is below 12% threshold, should not appear as inline label
  // (it should not appear in the span, though it'll appear in the aria-label)
  const tinyInSeg = out2.match(/class="bar-seg[^>]*>[^<]*Tiny/);
  assert.ok(!tinyInSeg, 'Tiny segment below threshold should not have inline label in bar-seg');
});

test('stackedBar — role=img with aria-label', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: 'Direct', value: 60 }, { label: 'Playlist', value: 40 }], ariaLabel: 'Discovery sources' });
  assert.ok(out.includes('role="img"'));
  assert.ok(out.includes('aria-label="Discovery sources"'));
});

test('stackedBar — escaping: segment label XSS escaped', async () => {
  const { stackedBar } = await loadCharts();
  const out = stackedBar({ segments: [{ label: '<script>evil</script>', value: 100 }] });
  assert.ok(!out.includes('<script>evil</script>'), 'Label must be escaped');
});
