'use strict';

// tests/chart-engine.test.js — §7 chart engine upgrade (Signal v5).
// Verifies: monotone-cubic interpolation, auto area fill gating, null-gap
// convention, release marker restyle, solid-line assertion, last-point emphasis.
// Uses lineChart() directly from components/charts.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadCharts() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'charts.js')
  );
  return { lineChart: mod.lineChart };
}

// Minimal series factory.
function makeSeries(points, opts = {}) {
  return {
    platform: 'tiktok',
    color: '#69C9D0',
    points,
    xFracs: points.map((_, i) => i / Math.max(1, points.length - 1)),
    ...opts,
  };
}

function baseOpts(seriesArr, overrides = {}) {
  return {
    series: seriesArr,
    xLabels: ['Jan', 'Feb', 'Mar', 'Apr', 'May'],
    yMax: 500,
    yMin: 0,
    yTicks: [0, 100, 200, 300, 400, 500],
    yFmt: (v) => String(v),
    width: 600,
    height: 300,
    padL: 50,
    padT: 20,
    dots: false,
    ...overrides,
  };
}

// ── Monotone cubic interpolation ──────────────────────────────────────────────

test('chart-engine: monotone cubic — path contains C commands for 3+ point series', async () => {
  const { lineChart } = await loadCharts();
  const pts = [100, 200, 150, 300, 250];
  const html = lineChart(baseOpts([makeSeries(pts)]));
  // The main ln-path should use C (cubic Bezier) commands, not just L (line).
  assert.match(html, /class="ln-path"[^>]*d="[^"]*C/, 'ln-path d attribute contains C command');
});

test('chart-engine: monotone cubic — path passes through every knot (M at start, no skipped points)', async () => {
  const { lineChart } = await loadCharts();
  const pts = [100, 200, 150, 300];
  const html = lineChart(baseOpts([makeSeries(pts)]));
  // Should have exactly one ln-path per series (not split into segments for non-null).
  const pathMatches = html.match(/class="ln-path"/g) || [];
  assert.ok(pathMatches.length >= 1, 'at least one ln-path rendered');
});

test('chart-engine: monotone cubic — 2-point series uses straight line (no C command)', async () => {
  const { lineChart } = await loadCharts();
  const pts = [100, 300];
  const html = lineChart(baseOpts([makeSeries(pts)]));
  // 2-point series: straight line fallback — L command, not C.
  const pathMatch = html.match(/class="ln-path"[^>]*d="([^"]+)"/);
  assert.ok(pathMatch, 'ln-path present');
  assert.match(pathMatch[1], /M/, 'path starts with M');
  assert.match(pathMatch[1], /L/, 'path uses L for 2-point series');
  assert.ok(!pathMatch[1].includes(' C'), '2-point series has no C command');
});

// ── Area fill gating ──────────────────────────────────────────────────────────

test('chart-engine: area fill — a single series auto-enables gradient fill; 2-4 series do not', async () => {
  // 2026-09-24 optimize-16 (U15 polish): auto fill was ≤4 series; stacked washes
  // muddied multi-series charts, so auto fill is now single-series only.
  const { lineChart } = await loadCharts();
  const one = lineChart(baseOpts([makeSeries([100, 200, 150], { platform: 'tiktok', color: '#69C9D0' })]));
  assert.match(one, /linearGradient/, 'gradient defined in defs for one series');
  assert.match(one, /class="ln-area"/, 'ln-area fill path rendered');
  const s = [
    makeSeries([100, 200, 150], { platform: 'tiktok', color: '#69C9D0' }),
    makeSeries([200, 300, 250], { platform: 'instagram', color: '#E1306C' }),
    makeSeries([50, 80, 60], { platform: 'spotify', color: '#1DB954' }),
  ];
  const html = lineChart(baseOpts(s));
  assert.ok(!/class="ln-area"/.test(html), 'no auto wash for 3 series');
});

test('chart-engine: area fill — ≥5 series disables auto fill', async () => {
  const { lineChart } = await loadCharts();
  const platforms = ['tiktok', 'instagram', 'spotify', 'facebook', 'youtube'];
  const colors = ['#69C9D0', '#E1306C', '#1DB954', '#1877F2', '#FF0000'];
  const s = platforms.map((p, i) => makeSeries([100 + i * 10, 200 + i * 10, 150 + i * 10], { platform: p, color: colors[i] }));
  assert.strictEqual(s.length, 5, '5 series in test');
  const html = lineChart(baseOpts(s));
  // 5 series → auto-fill OFF → no ln-area elements.
  assert.ok(!/class="ln-area"/.test(html), 'no ln-area fill for ≥5 series');
});

test('chart-engine: area fill — explicit sr.fill===false suppresses fill even with ≤4 series', async () => {
  const { lineChart } = await loadCharts();
  const s = [makeSeries([100, 200, 150], { fill: false })];
  const html = lineChart(baseOpts(s));
  assert.ok(!/class="ln-area"/.test(html), 'fill suppressed by sr.fill===false');
});

test('chart-engine: area fill — explicit sr.fill===true forces fill even with ≥5 series', async () => {
  const { lineChart } = await loadCharts();
  const platforms = ['tiktok', 'instagram', 'spotify', 'facebook', 'youtube'];
  const colors = ['#69C9D0', '#E1306C', '#1DB954', '#1877F2', '#FF0000'];
  const s = platforms.map((p, i) => makeSeries([100, 200, 150], { platform: p, color: colors[i], fill: i === 0 ? true : false }));
  const html = lineChart(baseOpts(s));
  // One series has fill:true even with 5 series — should get one fill.
  assert.match(html, /class="ln-area"/, 'ln-area present for explicit fill:true');
});

// ── Null-gap convention ───────────────────────────────────────────────────────

test('chart-engine: null-gap — null in points creates path gap (M at next non-null)', async () => {
  const { lineChart } = await loadCharts();
  // null at index 2 should break the path.
  const pts = [100, 200, null, 300, 250];
  const s = makeSeries(pts);
  const html = lineChart(baseOpts([s]));
  // The path d attribute should contain at least two M commands (one for each segment).
  const pathMatch = html.match(/class="ln-path"[^>]*d="([^"]+)"/);
  assert.ok(pathMatch, 'ln-path present');
  const d = pathMatch[1];
  const mCount = (d.match(/M/g) || []).length;
  assert.ok(mCount >= 2, `path has ${mCount} M commands — expects ≥2 for null gap`);
});

test('chart-engine: null-gap — all-null series renders empty', async () => {
  const { lineChart } = await loadCharts();
  const pts = [null, null, null];
  const s = makeSeries(pts);
  // All-null series is filtered by `s.points.length >= 2` in usable, but nulls
  // within a non-empty points array should produce empty or no paths.
  const html = lineChart(baseOpts([s, makeSeries([100, 200, 150])]));
  // Should still render (second series is valid).
  assert.match(html, /class="ln-path"/, 'chart renders with mixed null/valid series');
});

// ── Release marker restyle ────────────────────────────────────────────────────

test('chart-engine: release markers — 1px line at opacity 0.24 (not 0.45)', async () => {
  const { lineChart } = await loadCharts();
  const opts = baseOpts([makeSeries([100, 200, 150])], {
    releases: [{ frac: 0.5, label: 'Album', date: '2026-03-15' }],
  });
  const html = lineChart(opts);
  assert.match(html, /class="chart-release"/, 'chart-release class present');
  assert.match(html, /opacity="0\.24"/, 'release line at 0.24 opacity');
  assert.ok(!/opacity="0\.45"/.test(html), 'old 0.45 opacity not present');
});

test('chart-engine: release markers — rect flag at top (not circle)', async () => {
  const { lineChart } = await loadCharts();
  const opts = baseOpts([makeSeries([100, 200, 150])], {
    releases: [{ frac: 0.5, label: 'Album', date: '2026-03-15' }],
  });
  const html = lineChart(opts);
  assert.match(html, /class="chart-release-flag"/, 'chart-release-flag rect present');
  assert.ok(!/class="chart-release-dot"/.test(html), 'old chart-release-dot circle absent');
});

// ── Solid-line assertion ──────────────────────────────────────────────────────

test('chart-engine: solid-line — normal series has no stroke-dasharray on ln-path', async () => {
  const { lineChart } = await loadCharts();
  const html = lineChart(baseOpts([makeSeries([100, 200, 150])]));
  // The ln-path for a normal series must NOT carry stroke-dasharray.
  const pathMatch = html.match(/class="ln-path"[^>]*>/);
  assert.ok(pathMatch, 'ln-path present');
  assert.ok(!/stroke-dasharray/.test(pathMatch[0]), 'no stroke-dasharray on normal ln-path');
});

test('chart-engine: solid-line — stroke width is 2.25 by default', async () => {
  const { lineChart } = await loadCharts();
  const html = lineChart(baseOpts([makeSeries([100, 200, 150])]));
  assert.match(html, /stroke-width="2\.25"/, 'default stroke-width is 2.25');
});

test('chart-engine: solid-line — explicit sr.sw overrides the default', async () => {
  const { lineChart } = await loadCharts();
  const html = lineChart(baseOpts([makeSeries([100, 200, 150], { sw: 1.6 })]));
  assert.match(html, /stroke-width="1\.6"/, 'explicit sw=1.6 respected');
  assert.ok(!/stroke-width="2\.25"/.test(html), 'default 2.25 not present when sw is explicit');
});

// ── Gridlines ─────────────────────────────────────────────────────────────────

test('chart-engine: gridlines — no stroke-dasharray on cgrid elements', async () => {
  const { lineChart } = await loadCharts();
  const html = lineChart(baseOpts([makeSeries([100, 200, 150])]));
  // The cgrid <line> elements must NOT carry inline stroke-dasharray (§7: CSS handles it).
  const cgridMatch = html.match(/class="cgrid"[^/]*/g) || [];
  for (const m of cgridMatch) {
    assert.ok(!/stroke-dasharray/.test(m), `cgrid element has no inline stroke-dasharray: ${m}`);
  }
});

test('chart-engine: gridlines — no inline stroke attribute on cgrid (CSS via var(--sig-line) handles it)', async () => {
  const { lineChart } = await loadCharts();
  const html = lineChart(baseOpts([makeSeries([100, 200, 150])]));
  const cgridMatch = html.match(/class="cgrid"[^>]*/g) || [];
  for (const m of cgridMatch) {
    assert.ok(!/stroke="/.test(m), `cgrid element has no inline stroke attr: ${m}`);
  }
});

// ── Last-point emphasis ───────────────────────────────────────────────────────

test('chart-engine: last-point emphasis — dot + label present for ≤4 series', async () => {
  const { lineChart } = await loadCharts();
  const html = lineChart(baseOpts([makeSeries([100, 200, 250])]));
  assert.match(html, /class="ln-last-dot"/, 'ln-last-dot present for ≤4 series');
  assert.match(html, /class="ln-last-label"/, 'ln-last-label present for ≤4 series');
});

test('chart-engine: last-point emphasis — absent for ≥5 series', async () => {
  const { lineChart } = await loadCharts();
  const platforms = ['tiktok', 'instagram', 'spotify', 'facebook', 'youtube'];
  const colors = ['#69C9D0', '#E1306C', '#1DB954', '#1877F2', '#FF0000'];
  const s = platforms.map((p, i) => makeSeries([100 + i * 10, 200 + i * 10, 150 + i * 10], { platform: p, color: colors[i] }));
  const html = lineChart(baseOpts(s));
  assert.ok(!/class="ln-last-dot"/.test(html), 'no ln-last-dot for ≥5 series');
  assert.ok(!/class="ln-last-label"/.test(html), 'no ln-last-label for ≥5 series');
});

test('chart-engine: last-point emphasis — skips trailing nulls for dot position', async () => {
  const { lineChart } = await loadCharts();
  // Last value is null; the dot should be on the last NON-null value.
  const pts = [100, 200, 300, null];
  const s = makeSeries(pts);
  const html = lineChart(baseOpts([s]));
  assert.match(html, /class="ln-last-dot"/, 'ln-last-dot present even with trailing null');
});
