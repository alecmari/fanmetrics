'use strict';

// chart-hover.test.js — Unit D2 / DESIGN-V5-SIGNAL §5.
//
// jsdom-free: tests pure functions and rendered HTML strings only.
// DOM-attach behaviour (initChartHover, attachChartHover) is not tested here —
// it requires a live DOM and is exercised by the signal-layer + dashboard
// integration tests that render full page HTML.
//
// Coverage:
//   (a) nearestBucketIdx — math correctness at edges and midpoints
//   (b) buildTipHtml — HTML structure and XSS escaping of user/platform strings
//   (c) stepBucket — keyboard navigation: ArrowLeft, ArrowRight, boundary clamp
//
// (d)/(f)/(g)/(h) — the Dashboard-view-specific reach-card data-chart-hover,
// surging-now sig-tile/eyebrow, KPI-card sig-hover, and reach-hero sig-canvas
// coverage RETIRED S4-U2 (THE HOME SWAP): screens/dashboard/view.js is
// deleted. Today (its replacement) has no reach chart, no KPI grid, and no
// reach hero at all (an editorial movers/signals/pins layout instead, using
// sparkline() not lineChart()+chartShell()+data-chart-hover) — genuinely no
// equivalent to repoint to (the "Surging now" CONCEPT survives as Today's
// Signals-rail surge cards, but with different markup already covered by
// tests/today-screen.test.js's signals-rail tests, not this file's).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

async function loadChartHover() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'chart-hover.js'));
}

// ── (a) nearestBucketIdx ─────────────────────────────────────────────────────

test('nearestBucketIdx — returns 0 for empty buckets', async () => {
  const { nearestBucketIdx } = await loadChartHover();
  assert.equal(nearestBucketIdx([], 0.5), 0);
  assert.equal(nearestBucketIdx(null, 0.5), 0);
});

test('nearestBucketIdx — exact match', async () => {
  const { nearestBucketIdx } = await loadChartHover();
  const buckets = [{ xFrac: 0 }, { xFrac: 0.5 }, { xFrac: 1 }];
  assert.equal(nearestBucketIdx(buckets, 0), 0);
  assert.equal(nearestBucketIdx(buckets, 0.5), 1);
  assert.equal(nearestBucketIdx(buckets, 1), 2);
});

test('nearestBucketIdx — midpoint goes to nearest', async () => {
  const { nearestBucketIdx } = await loadChartHover();
  const buckets = [{ xFrac: 0 }, { xFrac: 0.3 }, { xFrac: 0.7 }, { xFrac: 1 }];
  // 0.21 is closer to 0.3 (dist 0.09) than to 0.0 (dist 0.21)
  assert.equal(nearestBucketIdx(buckets, 0.21), 1);
  // 0.9 is closer to 1.0 (dist 0.1) than to 0.7 (dist 0.2)
  assert.equal(nearestBucketIdx(buckets, 0.9), 3);
  // 0.05 is closer to 0.0 (dist 0.05) than to 0.3 (dist 0.25)
  assert.equal(nearestBucketIdx(buckets, 0.05), 0);
  // Exact tie (0.15 from both 0 and 0.3) — first bucket (lower index) wins
  assert.equal(nearestBucketIdx(buckets, 0.15), 0);
});

test('nearestBucketIdx — clamped past left edge', async () => {
  const { nearestBucketIdx } = await loadChartHover();
  const buckets = [{ xFrac: 0.1 }, { xFrac: 0.5 }, { xFrac: 0.9 }];
  assert.equal(nearestBucketIdx(buckets, -0.5), 0);
});

test('nearestBucketIdx — clamped past right edge', async () => {
  const { nearestBucketIdx } = await loadChartHover();
  const buckets = [{ xFrac: 0.1 }, { xFrac: 0.5 }, { xFrac: 0.9 }];
  assert.equal(nearestBucketIdx(buckets, 1.5), 2);
});

test('nearestBucketIdx — single bucket always returns 0', async () => {
  const { nearestBucketIdx } = await loadChartHover();
  assert.equal(nearestBucketIdx([{ xFrac: 0.6 }], 0), 0);
  assert.equal(nearestBucketIdx([{ xFrac: 0.6 }], 1), 0);
});

// ── (b) buildTipHtml ─────────────────────────────────────────────────────────

test('buildTipHtml — returns empty string for null activeBucket', async () => {
  const { buildTipHtml } = await loadChartHover();
  assert.equal(buildTipHtml(null, [], 0), '');
  assert.equal(buildTipHtml(undefined, [], 0), '');
});

test('buildTipHtml — renders date header from bucket label', async () => {
  const { buildTipHtml } = await loadChartHover();
  const html = buildTipHtml({ label: 'Jan 12', xFrac: 0 }, [], 0);
  assert.ok(html.includes('sct-head'), 'Should have sct-head class');
  assert.ok(html.includes('Jan 12'), 'Should include the date label');
});

test('buildTipHtml — renders one row per series with value', async () => {
  const { buildTipHtml } = await loadChartHover();
  const series = [
    { name: 'TikTok', color: '#FF0050', values: ['12.3K', '14.1K'] },
    { name: 'Instagram', color: '#E1306C', values: ['8.7K', '9.2K'] },
  ];
  const html = buildTipHtml({ label: 'Feb 1', xFrac: 0 }, series, 1);
  assert.ok(html.includes('sct-row'), 'Should have sct-row class');
  assert.ok(html.includes('TikTok'), 'Should include first series name');
  assert.ok(html.includes('Instagram'), 'Should include second series name');
  assert.ok(html.includes('14.1K'), 'Should include value at bucketIdx=1');
  assert.ok(html.includes('9.2K'), 'Should include second series value');
});

test('buildTipHtml — omits row when series value is null at that index', async () => {
  const { buildTipHtml } = await loadChartHover();
  const series = [
    { name: 'Spotify', color: '#1DB954', values: [null, '5K'] },
    { name: 'Apple', color: '#FC3C44', values: ['3K', '4K'] },
  ];
  const html = buildTipHtml({ label: 'Feb 1', xFrac: 0 }, series, 0);
  assert.ok(!html.includes('Spotify'), 'Null-value series row should be omitted');
  assert.ok(html.includes('Apple'), 'Non-null series should be present');
  assert.ok(html.includes('3K'), 'Apple value at index 0 should appear');
});

test('buildTipHtml — multi-series with union-aligned null-padding: late-start series omitted at early buckets', async () => {
  const { buildTipHtml } = await loadChartHover();
  // Series A (Spotify): full-length, present at every bucket index 0-4.
  // Series B (YouTube): late-start, union-aligned so indices 0-2 are null,
  // real values at indices 3 and 4 only. Reproduces the SIGNAL tooltip bug
  // where YouTube showed "489" while hovering a December 2025 bucket.
  const series = [
    { name: 'Spotify', color: '#1DB954', values: ['100', '110', '120', '130', '140'] },
    { name: 'YouTube', color: '#FF0000', values: [null, null, null, '489', '502'] },
  ];

  // Hovering early bucket (index 0): B must be omitted; A must show its value.
  const html0 = buildTipHtml({ label: '2025-12-10', xFrac: 0 }, series, 0);
  assert.ok(html0.includes('Spotify'), 'A (full-length) shows at early bucket');
  assert.ok(html0.includes('100'), 'A shows correct value at index 0');
  assert.ok(!html0.includes('YouTube'), 'B (late-start) must be omitted at early bucket');
  assert.ok(!html0.includes('489'), '489 must not appear when hovering pre-start bucket');

  // Hovering B's first real bucket (index 3): both series show correct values.
  const html3 = buildTipHtml({ label: '2026-05-01', xFrac: 0.75 }, series, 3);
  assert.ok(html3.includes('Spotify'), 'A shows at bucket 3');
  assert.ok(html3.includes('130'), 'A shows correct value at index 3');
  assert.ok(html3.includes('YouTube'), 'B shows at its first real bucket');
  assert.ok(html3.includes('489'), 'B shows its value 489 at the correct bucket index');

  // Hovering last bucket (index 4): both series show correct values.
  const html4 = buildTipHtml({ label: '2026-05-15', xFrac: 1 }, series, 4);
  assert.ok(html4.includes('140'), 'A shows correct value at index 4');
  assert.ok(html4.includes('502'), 'B shows correct value at index 4');
});

test('buildTipHtml — XSS escaping: platform name with HTML chars', async () => {
  const { buildTipHtml } = await loadChartHover();
  const series = [{ name: '<script>alert(1)</script>', color: 'var(--accent)', values: ['99'] }];
  const html = buildTipHtml({ label: 'Mar 1', xFrac: 0 }, series, 0);
  assert.ok(!html.includes('<script>'), 'Script tag must be escaped');
  assert.ok(html.includes('&lt;script&gt;'), 'Should be HTML-escaped');
});

test('buildTipHtml — XSS escaping: bucket label with HTML chars', async () => {
  const { buildTipHtml } = await loadChartHover();
  const html = buildTipHtml({ label: '<b>2026-01-01</b>', xFrac: 0 }, [], 0);
  assert.ok(!html.includes('<b>'), 'Bold tag must be escaped in label');
  assert.ok(html.includes('&lt;b&gt;'), 'Should be HTML-escaped');
});

test('buildTipHtml — XSS escaping: series value with HTML chars', async () => {
  const { buildTipHtml } = await loadChartHover();
  const series = [{ name: 'X', color: '#000', values: ['<img onerror=alert(1)>'] }];
  const html = buildTipHtml({ label: 'Now', xFrac: 0 }, series, 0);
  assert.ok(!html.includes('<img'), 'img tag must be escaped');
  assert.ok(html.includes('&lt;img'), 'Should be HTML-escaped');
});

test('buildTipHtml — color dot uses inline style (not unsafe interpolation)', async () => {
  const { buildTipHtml } = await loadChartHover();
  const series = [{ name: 'Test', color: 'var(--accent)', values: ['5'] }];
  const html = buildTipHtml({ label: 'Q1', xFrac: 0 }, series, 0);
  assert.ok(html.includes('sct-dot'), 'Should have color dot element');
  assert.ok(html.includes('style='), 'Color dot should use inline style');
  assert.ok(html.includes('var(--accent)'), 'CSS variable should appear in dot style');
});

// ── (c) stepBucket ───────────────────────────────────────────────────────────

test('stepBucket — ArrowRight from null starts at 0', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(null, 'right', 5), 0);
});

test('stepBucket — ArrowLeft from null starts at last', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(null, 'left', 5), 4);
});

test('stepBucket — ArrowRight increments by 1', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(2, 'right', 5), 3);
  assert.equal(stepBucket(0, 'right', 5), 1);
});

test('stepBucket — ArrowLeft decrements by 1', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(2, 'left', 5), 1);
  assert.equal(stepBucket(4, 'left', 5), 3);
});

test('stepBucket — ArrowRight clamps at last bucket', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(4, 'right', 5), 4);
});

test('stepBucket — ArrowLeft clamps at 0', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(0, 'left', 5), 0);
});

test('stepBucket — returns 0 when total is 0', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(0, 'right', 0), 0);
  assert.equal(stepBucket(null, 'left', 0), 0);
});

test('stepBucket — negative current treated as null (right → 0)', async () => {
  const { stepBucket } = await loadChartHover();
  assert.equal(stepBucket(-1, 'right', 5), 0);
});
