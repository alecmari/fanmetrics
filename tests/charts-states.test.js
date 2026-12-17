'use strict';

// charts-states.test.js — Builder-A ownership.
// Tests: emptyState, loadingSkeleton, errorState, chartShell, geoRamp.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  return await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js'));
}

// ── emptyState ────────────────────────────────────────────────────────────────

test('emptyState — CONTRACT: outermost element has class="chart-empty"', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'no-data' });
  assert.ok(out.startsWith('<div class="chart-empty"'), 'Outermost element must have chart-empty class');
});

test('emptyState — CONTRACT: default call (no args) → chart-empty', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState();
  assert.ok(out.startsWith('<div class="chart-empty"'));
});

test('emptyState — data-empty-reason attr set', async () => {
  const { emptyState } = await loadCharts();
  assert.ok(emptyState({ reason: 'no-history' }).includes('data-empty-reason="no-history"'));
  assert.ok(emptyState({ reason: 'no-platforms' }).includes('data-empty-reason="no-platforms"'));
  assert.ok(emptyState({ reason: 'narrow-window' }).includes('data-empty-reason="narrow-window"'));
  assert.ok(emptyState({ reason: 'no-data' }).includes('data-empty-reason="no-data"'));
});

test('emptyState — role=status for SR announcement', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'no-data' });
  assert.ok(out.includes('role="status"'), 'emptyState must have role=status');
});

test('emptyState — reason-branched copy: no-history', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'no-history' });
  assert.ok(out.includes('Not enough history yet'), '"no-history" reason should say history is short');
  assert.ok(out.includes('Each sweep adds a point'), 'Should say sweeps build the chart (plain words, no "scrape")');
});

test('emptyState — reason-branched copy: no-platforms', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'no-platforms' });
  assert.ok(out.includes('selected platforms'), '"no-platforms" should mention selected platforms');
  assert.ok(out.includes('platform'), 'Should mention enabling a platform');
});

test('emptyState — reason-branched copy: narrow-window', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'narrow-window' });
  assert.ok(out.includes('Widen'), '"narrow-window" should mention widening the range');
});

test('emptyState — caller-override headline/sub overrides default copy', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'no-history', headline: 'Custom Title', sub: 'Custom subtitle' });
  assert.ok(out.includes('Custom Title'), 'Custom headline should be used');
  assert.ok(out.includes('Custom subtitle'), 'Custom sub should be used');
  assert.ok(!out.includes('snapshot history'), 'Default copy should not appear when overridden');
});

test('emptyState — CTA button emitted when ctaLabel + ctaAction provided', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ ctaLabel: 'Run Scrape', ctaAction: 'run-scrape' });
  assert.ok(out.includes('<button'), 'CTA should be a button');
  assert.ok(out.includes('Run Scrape'), 'CTA label text present');
  assert.ok(out.includes('data-action="run-scrape"'), 'CTA has data-action');
});

// 1.9 Plan B, Task 18 (ruling R84): the empty state is the kit's one design —
// no icon tile, no illustration; the headline is the kit's line. These two
// pins used to require the accent icon tile and `p.t-title`.
test('emptyState — no icon tile: the one design has no illustration', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState();
  assert.ok(!out.includes('--accent-tint'), 'no accent icon tile');
  assert.ok(!out.includes('<svg'), 'no icon SVG');
});

test('emptyState — the headline is the kit empty state\'s line', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ reason: 'no-data' });
  assert.ok(out.includes('<p class="kit-empty__line">No data yet</p>'), 'Headline is the kit line');
});

test('emptyState — height style when height provided', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ height: 300 });
  assert.ok(out.includes('min-height:300px'), 'Should have min-height style when height provided');
});

test('emptyState — escaping: headline and sub XSS escaped', async () => {
  const { emptyState } = await loadCharts();
  const out = emptyState({ headline: '<script>evil</script>', sub: '<b>bad</b>' });
  assert.ok(!out.includes('<script>evil</script>'), 'Headline must be escaped');
  assert.ok(!out.includes('<b>bad</b>'), 'Sub must be escaped');
});

// ── loadingSkeleton ───────────────────────────────────────────────────────────

test('loadingSkeleton — returns div with chart-skeleton class', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ height: 200 });
  assert.ok(out.includes('class="chart-skeleton"'), 'Should have chart-skeleton class');
  assert.ok(out.startsWith('<div'), 'Should be a div');
});

test('loadingSkeleton — aria-busy=true + aria-label', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ height: 200 });
  assert.ok(out.includes('aria-busy="true"'), 'Should have aria-busy=true');
  assert.ok(out.includes('aria-label="Loading chart"'), 'Should have loading label');
});

test('loadingSkeleton — height in style', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ height: 180 });
  assert.ok(out.includes('height:180px'), 'Height style should be applied');
});

test('loadingSkeleton — width style when provided', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ width: 400, height: 200 });
  assert.ok(out.includes('width:400px'), 'Width style should be applied');
});

test('loadingSkeleton — kind=line has SVG with dashed baseline', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ kind: 'line', height: 200 });
  assert.ok(out.includes('<svg'), 'Line skeleton should have SVG element');
  assert.ok(out.includes('stroke-dasharray'), 'Line skeleton should have dashed baseline');
});

test('loadingSkeleton — kind=bars has multiple column divs', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ kind: 'bars', height: 200 });
  const colDivs = (out.match(/flex:1;height:\d+px/g) || []).length;
  assert.ok(colDivs >= 4, `Bars skeleton should have ≥4 column divs, got ${colDivs}`);
});

test('loadingSkeleton — kind=donut has ring element', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ kind: 'donut', height: 160 });
  assert.ok(out.includes('border-radius:50%'), 'Donut skeleton should have circular element');
  assert.ok(out.includes('border:'), 'Donut skeleton should have ring border');
});

test('loadingSkeleton — default kind=line', async () => {
  const { loadingSkeleton } = await loadCharts();
  const out = loadingSkeleton({ height: 200 });
  assert.ok(out.includes('stroke-dasharray'), 'Default kind should be line');
});

// ── errorState ────────────────────────────────────────────────────────────────

test('errorState — has chart-error AND chart-empty classes (CONTRACT)', async () => {
  const { errorState } = await loadCharts();
  const out = errorState();
  assert.ok(out.includes('chart-error'), 'Must have chart-error class');
  assert.ok(out.includes('chart-empty'), 'Must also have chart-empty class for CONTRACT compatibility');
});

test('errorState — role=status', async () => {
  const { errorState } = await loadCharts();
  const out = errorState();
  assert.ok(out.includes('role="status"'), 'errorState must have role=status');
});

test('errorState — "Couldn\'t load this chart" title', async () => {
  const { errorState } = await loadCharts();
  const out = errorState();
  assert.ok(out.includes('load this chart'), 'Should have error title mentioning loading');
});

test('errorState — Retry button with data-action', async () => {
  const { errorState } = await loadCharts();
  const out = errorState({ retryAction: 'chart-retry' });
  assert.ok(out.includes('<button'), 'Should have Retry button');
  assert.ok(out.includes('Retry'), 'Button text should be "Retry"');
  assert.ok(out.includes('data-action="chart-retry"'), 'Retry button should have data-action');
});

test('errorState — custom retryAction', async () => {
  const { errorState } = await loadCharts();
  const out = errorState({ retryAction: 'reload-chart' });
  assert.ok(out.includes('data-action="reload-chart"'), 'Custom retryAction should be used');
});

test('errorState — message displayed', async () => {
  const { errorState } = await loadCharts();
  const out = errorState({ message: 'Network timeout' });
  assert.ok(out.includes('Network timeout'), 'Message should appear in output');
});

test('errorState — error icon tile present', async () => {
  const { errorState } = await loadCharts();
  const out = errorState();
  assert.ok(out.includes('var(--bad)'), 'Error tile should use --bad color');
  assert.ok(out.includes('<svg'), 'Should have icon SVG');
});

test('errorState — height option applied', async () => {
  const { errorState } = await loadCharts();
  const out = errorState({ height: 250 });
  assert.ok(out.includes('min-height:250px'), 'Should have min-height style');
});

test('errorState — message XSS escaped', async () => {
  const { errorState } = await loadCharts();
  const out = errorState({ message: '<img src=x onerror=1>' });
  assert.ok(!out.includes('<img src=x onerror=1>'), 'Message must be escaped');
});

// ── chartShell ────────────────────────────────────────────────────────────────

test('chartShell — wraps body in chart-shell div', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ body: '<div>chart here</div>' });
  assert.ok(out.includes('class="chart-shell"'), 'Should have chart-shell class');
  assert.ok(out.includes('<div>chart here</div>'), 'Body should be included');
  assert.ok(out.includes('chart-shell-body'), 'Should have chart-shell-body wrapper');
});

test('chartShell — title rendered with t-title class', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ title: 'Monthly Streams', body: '' });
  assert.ok(out.includes('Monthly Streams'), 'Title text should be present');
  assert.ok(out.includes('card-title t-title'), 'Title should use card-title t-title');
});

test('chartShell — legend HTML included when provided', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ body: '', legend: '<div class="chart-legend">legend</div>' });
  assert.ok(out.includes('legend</div>'), 'Legend HTML should be included');
});

test('chartShell — ariaLabel applied', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ body: '', ariaLabel: 'Streams over time' });
  assert.ok(out.includes('aria-label="Streams over time"'), 'aria-label should be applied');
});

test('chartShell — height style when height provided', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ body: '', height: 320 });
  assert.ok(out.includes('min-height:320px'), 'Should have min-height style');
});

test('chartShell — no title/legend → just body in shell', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ body: '<svg>chart</svg>' });
  assert.ok(!out.includes('card-title'), 'No title block when title not provided');
  assert.ok(out.includes('<svg>chart</svg>'), 'Body content present');
});

test('chartShell — title escaping', async () => {
  const { chartShell } = await loadCharts();
  const out = chartShell({ title: '<script>evil</script>', body: '' });
  assert.ok(!out.includes('<script>evil</script>'), 'Title must be escaped');
});

// ── geoRamp ───────────────────────────────────────────────────────────────────

test('geoRamp — quartile 1 (0–24%)', async () => {
  const { geoRamp } = await loadCharts();
  assert.strictEqual(geoRamp(0, 0, 100), 'geo-1');
  assert.strictEqual(geoRamp(10, 0, 100), 'geo-1');
  assert.strictEqual(geoRamp(24, 0, 100), 'geo-1');
});

test('geoRamp — quartile 2 (25–49%)', async () => {
  const { geoRamp } = await loadCharts();
  assert.strictEqual(geoRamp(25, 0, 100), 'geo-2');
  assert.strictEqual(geoRamp(40, 0, 100), 'geo-2');
  assert.strictEqual(geoRamp(49, 0, 100), 'geo-2');
});

test('geoRamp — quartile 3 (50–74%)', async () => {
  const { geoRamp } = await loadCharts();
  assert.strictEqual(geoRamp(50, 0, 100), 'geo-3');
  assert.strictEqual(geoRamp(60, 0, 100), 'geo-3');
  assert.strictEqual(geoRamp(74, 0, 100), 'geo-3');
});

test('geoRamp — quartile 4 (75–100%)', async () => {
  const { geoRamp } = await loadCharts();
  assert.strictEqual(geoRamp(75, 0, 100), 'geo-4');
  assert.strictEqual(geoRamp(100, 0, 100), 'geo-4');
});

test('geoRamp — max=min guard (no division by zero)', async () => {
  const { geoRamp } = await loadCharts();
  // max === min, (max-min)||1 = 1, f = (v-min)/1 = 0 → geo-1
  assert.strictEqual(geoRamp(5, 5, 5), 'geo-1');
});

test('geoRampByRank — count=1 always returns geo-4', async () => {
  const { geoRampByRank } = await loadCharts();
  assert.strictEqual(geoRampByRank(0, 1), 'geo-4');
});

test('geoRampByRank — rank 0 (most common) → geo-4', async () => {
  const { geoRampByRank } = await loadCharts();
  assert.strictEqual(geoRampByRank(0, 4), 'geo-4');
});

test('geoRampByRank — rank count-1 (least common) → geo-1', async () => {
  const { geoRampByRank } = await loadCharts();
  assert.strictEqual(geoRampByRank(3, 4), 'geo-1');
});

test('geoRampByRank — middle ranks', async () => {
  const { geoRampByRank } = await loadCharts();
  // With count=4: rank0→geo-4, rank1→geo-3, rank2→geo-2, rank3→geo-1
  assert.strictEqual(geoRampByRank(1, 4), 'geo-3');
  assert.strictEqual(geoRampByRank(2, 4), 'geo-2');
});

test('geoRampByRank — all results in geo-1..geo-4 range', async () => {
  const { geoRampByRank } = await loadCharts();
  const count = 10;
  for (let i = 0; i < count; i++) {
    const cls = geoRampByRank(i, count);
    assert.ok(['geo-1', 'geo-2', 'geo-3', 'geo-4'].includes(cls), `rank ${i} → invalid class: ${cls}`);
  }
});
