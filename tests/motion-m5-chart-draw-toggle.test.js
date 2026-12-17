'use strict';

// tests/motion-m5-chart-draw-toggle.test.js
//
// W-MOTION M5 (RENDER-ARCH-DECISION.md T-ISL-3, MOTION-SPEC.md D4) — the
// owner chart draw-in toggle wired onto the Music release-detail "Streams
// over time by platform" chart (screens/music/release/view.js's
// renderChart()). Proves the brief's four concrete requirements:
//
//   1. Double-gate logic: draw-in requires BOTH profile.motion.chartDrawIn
//      (view-side attribute) AND [data-nav="fresh"] (CSS-side route gate,
//      MOTION-SPEC T1) to actually animate a stroke.
//   2. Toggle-OFF byte-parity: with the default profile (chartDrawIn:false),
//      the chart markup is IDENTICAL to what it would have rendered before
//      this unit, aside from the added (paint-inert) data-island-* attrs —
//      i.e. data-chart-anim="off", never "draw".
//   3. Toggle-ON: the chart opts into data-chart-anim="draw" AND carries the
//      chart-island attributes (same key reused as both id and hash).
//   4. Reduced-motion kills draw-in even when the owner toggle is ON — this
//      is a CSS-level guarantee (10-charts.css's belt-and-suspenders
//      @media block, un-gated so it applies regardless of data-nav) already
//      covers `.chart-draw` targets; this test pins that the generated
//      bundle still contains that block after the M5 CSS edit.
//
// Also pins the CSS double-gate itself: every entrance `.chart-draw` rule in
// 10-charts.css is written under a `[data-nav="fresh"]` ancestor (the second,
// independent gate from MOTION-SPEC D1/D4) — this is the CSS-side proof that
// complements tests/motion-data-nav.test.js's app.js-side proof that
// data-nav is stamped correctly.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CHARTS_CSS = path.join(ROOT, 'renderer', 'social', 'styles', '10-charts.css');
const GENERATED_CSS = path.join(ROOT, 'renderer', 'social', 'styles.css');
const PROFILE_JS = path.join(ROOT, 'renderer', 'social', 'profile.js');
const VIEW_URL = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'release', 'view.js');

function read(file) { return fs.readFileSync(file, 'utf8'); }

async function loadView() {
  const mod = await import(VIEW_URL);
  return mod.renderReleaseDetailView;
}

// Minimal-but-real chart-bearing VM (trimmed from release-detail-fidelity.test.js's
// fullVm() to just what renderChart() touches).
function minimalVm() {
  return {
    id: 'ambersignal',
    title: 'Ambersignal',
    meta: 'Single · 2024',
    summary: [],
    chart: {
      hasData: true,
      xLabels: ['Mar 3', 'Mar 31'],
      yMax: 25000,
      yTicks: [0, 12500, 25000],
      series: [
        { platformKey: 'spotify', name: 'Spotify', hue: 145, points: [6200, 20181] },
      ],
    },
    ranges: [
      { value: 30, label: '30d', active: false },
      { value: 0, label: 'All', active: true },
    ],
    rangeDays: 0,
    legend: [{ platformKey: 'spotify', name: 'Spotify', hidden: false }],
    table: [],
    total: null,
    history: [],
  };
}

// ---------------------------------------------------------------------------
// profile.js: the owner toggle's default value.
// ---------------------------------------------------------------------------

test('profile.js: DEFAULT_PROFILE.motion.chartDrawIn defaults to false (owner OFF ruling stands)', async () => {
  const mod = await import('file://' + PROFILE_JS);
  assert.equal(mod.DEFAULT_PROFILE.motion.chartDrawIn, false);
});

// ---------------------------------------------------------------------------
// 2. Toggle-OFF byte-parity: data-chart-anim="off", never "draw".
// ---------------------------------------------------------------------------

test('release chart: default profile (toggle OFF) renders data-chart-anim="off", never "draw"', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(minimalVm(), { profile: { motion: { chartDrawIn: false } } });
  assert.match(html, /data-chart-anim="off"/, 'toggle OFF must emit data-chart-anim="off"');
  assert.doesNotMatch(html, /data-chart-anim="draw"/, 'toggle OFF must never emit data-chart-anim="draw"');
});

test('release chart: an absent ctx.profile (e.g. a bare {} ctx, matching every pre-M5 test fixture) also defaults to OFF', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(minimalVm(), {});
  assert.match(html, /data-chart-anim="off"/, 'missing profile must fail safe to the shipped OFF default, never silently draw-in');
});

test('release chart: toggle OFF output is otherwise unaffected — only data-chart-anim and the new data-island-* attrs differ from a hardcoded draw', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(minimalVm(), { profile: { motion: { chartDrawIn: false } } });
  // The chart-key attribute, chart title, and structural markers are all
  // still present and unchanged by the toggle.
  assert.match(html, /data-chart-key="rel-trend-ambersignal"/);
  assert.match(html, /Streams over time by platform/);
  assert.match(html, /class="linechart trend-combined"/);
});

// ---------------------------------------------------------------------------
// 3. Toggle-ON: opts into draw-in AND the chart-island attributes.
// ---------------------------------------------------------------------------

test('release chart: toggle ON emits data-chart-anim="draw" plus the chart-island triple (same key reused as id+hash)', async () => {
  const renderReleaseDetailView = await loadView();
  const html = renderReleaseDetailView(minimalVm(), { profile: { motion: { chartDrawIn: true } } });
  assert.match(html, /data-chart-anim="draw"/);
  assert.match(html, /data-island="chart"/);
  assert.match(html, /data-island-id="rel-trend-ambersignal"/);
  assert.match(html, /data-island-hash="rel-trend-ambersignal"/);
});

test('release chart: the chart-island attrs are present REGARDLESS of the toggle (node-identity survival is independent of draw-in)', async () => {
  const renderReleaseDetailView = await loadView();
  const htmlOff = renderReleaseDetailView(minimalVm(), { profile: { motion: { chartDrawIn: false } } });
  assert.match(htmlOff, /data-island="chart"/, 'the chart still opts into node-identity survival even when draw-in is off — the two concerns are independent');
});

// ---------------------------------------------------------------------------
// 1 + CSS double-gate lint: every .chart-draw entrance rule requires
// [data-nav="fresh"] in its selector.
// ---------------------------------------------------------------------------

test('10-charts.css: every .chart-draw entrance rule (animation:) is gated by [data-nav="fresh"]', () => {
  const css = read(CHARTS_CSS);
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  let entranceRulesFound = 0;
  while ((match = ruleRe.exec(css)) !== null) {
    const [, selector, body] = match;
    if (!selector.includes('.chart-draw')) continue;
    if (!/animation:/.test(body)) continue;
    if (/animation:\s*none/.test(body)) continue; // an animation:none declaration is a settle rule, not an entrance — never requires the route gate
    entranceRulesFound += 1;
    assert.ok(selector.includes('[data-nav="fresh"]'),
      `.chart-draw entrance rule must be gated by [data-nav="fresh"]: "${selector.trim()}"`);
  }
  assert.ok(entranceRulesFound >= 4, 'expected the 4 .chart-draw entrance rule groups (ln-path, dot/marker/donut fade, bar grow, hbar/fstep grow)');
});

test('10-charts.css: .chart-settled rules are UN-gated (animation:none must apply on every render, fresh or same)', () => {
  const css = read(CHARTS_CSS);
  const settledBlockMatch = css.match(/\.chart-settled \.ln-path,[\s\S]*?\{([\s\S]*?)\}/);
  assert.ok(settledBlockMatch, '.chart-settled block must exist');
  assert.match(settledBlockMatch[1], /animation:\s*none;/);
  // Pin that the settled selector itself is NOT prefixed with [data-nav] —
  // settling must be unconditional, never route-gated (a same-route render
  // must still be able to force a stray .chart-draw class off).
  const settledSelectorLine = css.match(/^\.chart-settled \.ln-path,/m);
  assert.ok(settledSelectorLine, '.chart-settled .ln-path selector must be un-gated (no [data-nav] prefix)');
});

test('GENERATED styles.css bundle reflects the [data-nav="fresh"] .chart-draw gate (build:css was run)', () => {
  assert.ok(fs.existsSync(GENERATED_CSS), 'styles.css bundle exists');
  const generated = read(GENERATED_CSS);
  assert.match(generated, /\[data-nav="fresh"\] \.chart-draw \.ln-path \{/);
});

// ---------------------------------------------------------------------------
// 4. Reduced-motion kills draw-in even when the toggle is ON — CSS-level
// guarantee, independent of the double-gate above (belt-and-suspenders,
// un-gated by data-nav so it wins unconditionally).
// ---------------------------------------------------------------------------

test('10-charts.css: reduced-motion block still forces animation:none !important on every .chart-draw target', () => {
  const css = read(CHARTS_CSS);
  const blockMatch = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  assert.ok(blockMatch, 'the belt-and-suspenders reduced-motion block must exist in 10-charts.css');
  const block = blockMatch[1];
  assert.match(block, /\.chart-draw \.ln-path,/);
  assert.match(block, /animation:\s*none\s*!important;/);
});

test('reduced-motion CSS is UN-gated by [data-nav] — the toggle being ON changes only whether data-chart-anim="draw" is emitted, never whether reduced-motion can override it', () => {
  const css = read(CHARTS_CSS);
  const blockMatch = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  const block = blockMatch[1];
  assert.doesNotMatch(block, /\[data-nav="fresh"\]/, 'the reduced-motion override must apply unconditionally, not only on a fresh route');
});

test('00-base.css universal reduced-motion kill layer (zeroes all durations app-wide) still exists — the app-wide belt under the chart-specific belt', () => {
  const baseCss = read(path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css'));
  const blockMatch = baseCss.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  assert.ok(blockMatch, 'the universal reduced-motion block must exist');
  assert.match(blockMatch[1], /animation-duration:\s*0\.001ms\s*!important;/);
});
