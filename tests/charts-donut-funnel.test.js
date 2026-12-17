'use strict';

// charts-donut-funnel.test.js — Builder-A ownership.
// Tests: donut, funnel, legend.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// ── donut ─────────────────────────────────────────────────────────────────────

test('donut — empty segments → chart-empty', async () => {
  const { donut } = await loadCharts();
  assert.ok(donut({ segments: [] }).includes('chart-empty'));
  assert.ok(donut({ segments: [{ label: 'A', value: 0 }] }).includes('chart-empty'), 'sum=0 → chart-empty');
});

test('donut — returns SVG with donutchart class', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'Spotify', value: 60 }, { label: 'Apple', value: 40 }] });
  assert.ok(out.startsWith('<svg class="donutchart"'), 'Should start with <svg class="donutchart"');
});

test('donut — N segments → N donut-seg paths', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'A', value: 50 }, { label: 'B', value: 30 }, { label: 'C', value: 20 }] });
  const paths = out.match(/class="donut-seg chart-hit"/g) || [];
  assert.strictEqual(paths.length, 3, 'Should have 3 donut-seg paths for 3 segments');
});

test('donut — each segment has chart-hit and data-cv', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'Spotify', value: 60 }, { label: 'Apple', value: 40 }] });
  assert.ok(out.includes('chart-hit'), 'Segments must have chart-hit class');
  assert.ok(out.includes('data-cv='), 'Segments must have data-cv');
});

test('donut — role=img + auto aria-label with percentages', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'Spotify', value: 60 }, { label: 'Apple', value: 40 }] });
  assert.ok(out.includes('role="img"'), 'Must have role=img');
  // Auto aria-label should contain segment names and percentages
  assert.ok(out.includes('Spotify'), 'aria-label should mention Spotify');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.ok(out.includes('60.0%'), 'aria-label should include 60.0%');
});

test('donut — explicit ariaLabel used when provided', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'A', value: 100 }], ariaLabel: 'Platform breakdown' });
  assert.ok(out.includes('aria-label="Platform breakdown"'));
});

test('donut — center label text present in SVG', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'X', value: 100 }], centerLabel: '1.2M', centerSub: 'total' });
  assert.ok(out.includes('1.2M'), 'centerLabel text should be present');
  assert.ok(out.includes('total'), 'centerSub text should be present');
});

test('donut — ring geometry: innerR ≈ 0.68r (ringRatio=0.32)', async () => {
  const { donut } = await loadCharts();
  const size = 160;
  const out = donut({ segments: [{ label: 'A', value: 100 }], size });
  // r = size/2 - 2 = 78; innerR = 78 * 0.68 = 53.04; ringR = (78 + 53.04)/2 = 65.52
  // stroke-width = 78 - 53.04 = 24.96
  const strokeWidth = out.match(/stroke-width="([\d.]+)"/)?.[1];
  assert.ok(strokeWidth, 'Should have stroke-width on arc');
  const sw = parseFloat(strokeWidth);
  // Expected: r=78, innerR=78*(1-0.32)=53.04, strokeW=78-53.04=24.96
  assert.ok(Math.abs(sw - 24.96) < 0.5, `Stroke-width ${sw} should be ≈24.96 (ring thickness)`);
});

test('donut — size option applies to viewBox and width/height', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'A', value: 100 }], size: 200 });
  assert.ok(out.includes('viewBox="0 0 200 200"'));
  assert.ok(out.includes('width="200"'));
  assert.ok(out.includes('height="200"'));
});

test('donut — data-chart-key and animate attrs', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'A', value: 100 }], chartKey: 'donut-1', animate: true });
  assert.ok(out.includes('data-chart-key="donut-1"'));
  assert.ok(out.includes('data-chart-anim="draw"'));
});

test('donut — escaping: label and name XSS', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: '<script>bad</script>', value: 100 }] });
  assert.ok(!out.includes('<script>bad</script>'), 'Label must be escaped');
});

test('donut — single segment (full ring)', async () => {
  const { donut } = await loadCharts();
  const out = donut({ segments: [{ label: 'Only', value: 100 }] });
  assert.ok(out.includes('donut-seg'), 'Single segment should still render arc');
});

// ── funnel ────────────────────────────────────────────────────────────────────

test('funnel — empty steps → chart-empty', async () => {
  const { funnel } = await loadCharts();
  assert.ok(funnel({ steps: [] }).includes('chart-empty'));
});

test('funnel — first step count=0 → chart-empty with "No pitches yet"', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'Sub', count: 0 }] });
  assert.ok(out.includes('chart-empty'));
  assert.ok(out.includes('No pitches yet'));
});

test('funnel — returns div with funnel class', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'Submitted', count: 100 }, { label: 'Accepted', count: 20 }] });
  assert.ok(out.includes('class="funnel"'));
  assert.ok(out.startsWith('<div'));
});

test('funnel — N steps → N fstep elements', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [
    { label: 'Submitted', count: 100 },
    { label: 'Responded', count: 40 },
    { label: 'Accepted', count: 12 },
    { label: 'Placed', count: 8 },
  ]});
  const fsteps = out.match(/class="fstep chart-hit"/g) || [];
  assert.strictEqual(fsteps.length, 4, 'Should have 4 fstep elements');
});

test('funnel — each step has chart-hit and data-cv', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'Sub', count: 100 }, { label: 'Acc', count: 25 }] });
  assert.ok(out.includes('chart-hit'), 'fstep must be chart-hit');
  assert.ok(out.includes('data-cv='), 'fstep must have data-cv');
});

test('funnel — first step width = 100%', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'Sub', count: 100 }, { label: 'Acc', count: 50 }] });
  assert.ok(out.includes('width:100.0%'), 'First step should be 100% wide');
});

test('funnel — widths are monotonically non-increasing', async () => {
  const { funnel } = await loadCharts();
  const steps = [
    { label: 'S', count: 120 },
    { label: 'R', count: 40 },
    { label: 'A', count: 12 },
    { label: 'P', count: 8 },
  ];
  const out = funnel({ steps });
  const widths = [...out.matchAll(/width:([\d.]+)%/g)].map(m => parseFloat(m[1]));
  for (let i = 1; i < widths.length; i++) {
    assert.ok(widths[i] <= widths[i - 1], `Width at step ${i} (${widths[i]}) should be ≤ step ${i-1} (${widths[i-1]})`);
  }
});

test('funnel — 4-step: canonical alpha ramp 35/55/75/100', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [
    { label: 'A', count: 100 },
    { label: 'B', count: 80 },
    { label: 'C', count: 60 },
    { label: 'D', count: 40 },
  ]});
  // Step 1: 35%, step 2: 55%, step 3: 75%, step 4: var(--accent)
  assert.ok(out.includes('35%'), 'Step 1 should use 35% alpha');
  assert.ok(out.includes('55%'), 'Step 2 should use 55% alpha');
  assert.ok(out.includes('75%'), 'Step 3 should use 75% alpha');
  assert.ok(out.includes('background:var(--accent)'), 'Last step should be solid --accent');
});

test('funnel — min width 6% for zero/tiny steps', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'S', count: 100 }, { label: 'A', count: 0 }] });
  // Second step count=0 → width should be min 6%
  const widths = [...out.matchAll(/width:([\d.]+)%/g)].map(m => parseFloat(m[1]));
  assert.ok(widths.every(w => w >= 6), `All widths should be ≥6%, got: ${widths}`);
});

test('funnel — connector chevrons between steps', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'A', count: 100 }, { label: 'B', count: 50 }, { label: 'C', count: 20 }] });
  // N=3 steps → 2 chevrons
  const chevrons = (out.match(/›/g) || []).length;
  assert.strictEqual(chevrons, 2, 'Should have N-1=2 chevrons for 3 steps');
});

test('funnel — role=img + auto aria-label', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'Submitted', count: 100 }, { label: 'Placed', count: 8 }] });
  assert.ok(out.includes('role="img"'));
  assert.ok(out.includes('Submitted'), 'aria-label should include step labels');
  assert.ok(out.includes('100'), 'aria-label should include counts');
});

test('funnel — explicit ariaLabel used', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: 'A', count: 10 }], ariaLabel: 'Pitch pipeline' });
  assert.ok(out.includes('aria-label="Pitch pipeline"'));
});

test('funnel — escaping: step label XSS escaped', async () => {
  const { funnel } = await loadCharts();
  const out = funnel({ steps: [{ label: '<script>evil</script>', count: 50 }] });
  assert.ok(!out.includes('<script>evil</script>'), 'Step label must be escaped');
});

// ── legend ────────────────────────────────────────────────────────────────────

test('legend — returns div with chart-legend class', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'Spotify', color: 'green' }]);
  assert.ok(out.includes('class="chart-legend"'));
  assert.ok(out.startsWith('<div'));
});

test('legend — interactive items → button with aria-pressed', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red', on: true }, { label: 'B', color: 'blue', on: false }], { action: 'toggle' });
  assert.ok(out.includes('<button'), 'Interactive items should be buttons');
  assert.ok(out.includes('aria-pressed="true"'), 'on=true → aria-pressed=true');
  assert.ok(out.includes('aria-pressed="false"'), 'on=false → aria-pressed=false');
});

test('legend — interactive items have data-action', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'X', color: 'red' }], { action: 'my-action' });
  assert.ok(out.includes('data-action="my-action"'), 'Should have data-action');
});

test('legend — interactive items have data-legend-key with label', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'Spotify', color: 'green' }], { action: 'toggle' });
  assert.ok(out.includes('data-legend-key="Spotify"'), 'Should have data-legend-key');
});

test('legend — static items (no action) → span, no aria-pressed', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red' }, { label: 'B', color: 'blue' }]);
  assert.ok(!out.includes('<button'), 'Static items should be spans, not buttons');
  assert.ok(!out.includes('aria-pressed'), 'Static items should have no aria-pressed');
  assert.ok(out.includes('<span class="chart-legend-item"'), 'Static items should be spans');
});

test('legend — per-item action overrides global null', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red', action: 'per-item-action' }]);
  assert.ok(out.includes('<button'), 'Per-item action should make it a button');
  assert.ok(out.includes('data-action="per-item-action"'));
});

test('legend — swatch shape: dot (round) by default', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red' }]);
  assert.ok(out.includes('chart-legend-sw dot'), 'Default swatch shape should be dot');
});

test('legend — swatch shape: sq for bar/area series', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red', shape: 'sq' }]);
  assert.ok(out.includes('chart-legend-sw sq'), 'sq shape specified should be sq class');
});

test('legend — swatch size applied via style', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red' }], { size: 12 });
  assert.ok(out.includes('width:12px'), 'Swatch size should be applied');
  assert.ok(out.includes('height:12px'), 'Swatch height should match size');
});

test('legend — on defaults to true when not specified', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: 'A', color: 'red' }], { action: 'toggle' });
  assert.ok(out.includes('aria-pressed="true"'), 'Default on=true → aria-pressed="true"');
});

test('legend — escaping: label and color XSS escaped', async () => {
  const { legend } = await loadCharts();
  const out = legend([{ label: '<script>bad</script>', color: '"/><svg/onload=evil>' }]);
  assert.ok(!out.includes('<script>bad</script>'), 'Label must be escaped');
  assert.ok(!out.includes('<svg/onload'), 'Color must be escaped');
});

test('legend — empty items array → empty legend div', async () => {
  const { legend } = await loadCharts();
  const out = legend([]);
  assert.strictEqual(out, '<div class="chart-legend"></div>');
});
