'use strict';

// opt-a11yH-contrast-and-modes.test.js — 2026-09-24 optimize-16, unit A11y H.
// Pins the accessibility fixes measured live across Daylight / Dusk / Midnight:
//   1. the chart endpoint value chip mixes its series hue toward --text
//      (3.26:1 -> 6.75:1 on the light card), carried by a per-chip --ln-c;
//   2. dark text-bearing chrome tames the specular gloss that sat above the
//      floor-clamped plate (sidebar labels 4.20:1 min -> >= 5.6:1);
//   3. the absence glyph clears the 3:1 non-text floor;
//   4. Increase Contrast / forced colours turn glass solid with visible
//      borders, without touching the resolver's --glass (u51/u56 contract).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const glass = () => stripComments(read('renderer/social/styles/96-glass.css'));

async function loadCharts() {
  return await import('file://' + path.join(ROOT, 'renderer', 'social', 'components', 'charts.js'));
}

// Extract the body of the first @media block whose query contains `needle`.
function mediaBody(css, needle) {
  const i = css.indexOf(needle);
  assert.ok(i >= 0, `an @media block for ${needle} exists`);
  let depth = 0; let start = -1;
  for (let j = css.indexOf('{', i); j < css.length; j++) {
    if (css[j] === '{') { depth++; if (start < 0) start = j + 1; }
    else if (css[j] === '}') { depth--; if (depth === 0) return css.slice(start, j); }
  }
  throw new Error('unbalanced @media block');
}

test('A11y H: the endpoint value chip carries its series colour as --ln-c', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2, 3], color: 'var(--chart-1)', name: 'Views' }],
    yMax: 3, yTicks: [3], tipFmt: (v) => String(v),
  });
  const m = out.match(/<text class="ln-last-label"[^>]*>/);
  assert.ok(m, 'endpoint chip present');
  assert.match(m[0], /style="--ln-c:var\(--chart-1\)"/, 'series colour handed to CSS');
  assert.match(m[0], /fill="var\(--chart-1\)"/, 'fill attribute kept as the no-CSS fallback');
});

test('A11y H: the chip colour is escaped inside its style attribute', async () => {
  const { lineChart } = await loadCharts();
  const out = lineChart({
    series: [{ points: [1, 2], color: 'red"><script>x</script>', name: 'X' }],
    yMax: 2, yTicks: [2], tipFmt: (v) => String(v),
  });
  assert.ok(!/<script>/.test(out), 'no raw markup escapes the attribute');
});

test('A11y H: .ln-last-label mixes the series hue toward --text', () => {
  const css = stripComments(read('renderer/social/styles/10-charts.css'));
  const i = css.indexOf('.ln-last-label {');
  assert.ok(i >= 0);
  const body = css.slice(i, css.indexOf('}', i));
  assert.match(body, /fill:\s*color-mix\(in oklch, var\(--ln-c\) 60%, var\(--text\)\)/);
});

test('A11y H: dark chrome gloss is capped at .6 and still composes with recession', () => {
  assert.match(glass(),
    /html\[data-mode="dark"\] \.lg--chrome > \.lg__gloss \{ opacity: calc\(\.6 \* var\(--g-ctx-gloss, 1\)\); \}/);
});

test('A11y H: the absence glyph clears the 3:1 non-text floor (opacity .8)', () => {
  const css = stripComments(read('renderer/social/styles/00-base.css'));
  assert.match(css, /\.gap-mark-g \{ opacity: 0\.8;/);
});

test('A11y H: Increase Contrast + forced colours make glass solid with visible borders', () => {
  const css = glass();
  const body = mediaBody(css, '@media (prefers-contrast: more), (forced-colors: active)');
  for (const layer of ['lg__lens', 'lg__tint', 'lg__gloss', 'lg__grain', 'lg__rim']) {
    assert.ok(body.includes(`.lg > .${layer}`), `${layer} hidden on .lg`);
    assert.ok(body.includes(`.cpill > .${layer}`), `${layer} hidden on .cpill`);
  }
  assert.match(body, /\.lg > \.lg__plate,\s*\.cpill > \.lg__plate \{ background: var\(--sf-raised\) !important; \}/);
  assert.match(body, /border: 1px solid var\(--rule-strong\)/);
  assert.ok(!/--glass\s*:/.test(body), 'the resolver-owned --glass is never redefined in CSS');
});

test('A11y H: Increase Contrast lifts hairlines and the tertiary ink', () => {
  const body = mediaBody(glass(), '@media (prefers-contrast: more) {');
  assert.match(body, /--rule-faint: var\(--rule-strong\)/);
  assert.match(body, /--rule: var\(--rule-strong\)/);
  assert.match(body, /--text-3: var\(--text-2\)/);
  assert.match(body, /html\[data-mode\]\[data-tone\]/, 'covers the Midnight block specificity');
});

test('A11y H: forced colours drop the backdrop and keep selection + focus visible', () => {
  const body = mediaBody(glass(), '@media (forced-colors: active) {');
  assert.match(body, /#field \{ display: none !important; \}/);
  assert.match(body, /\[aria-current="page"\],\s*\[aria-selected="true"\] \{ outline: 1px solid Highlight;/);
  assert.match(body, /:focus-visible \{ outline: 2px solid Highlight !important;/);
});

test('A11y H: the new block sits before SELECTION MATERIALITY (u62 scans that section to EOF)', () => {
  const raw = read('renderer/social/styles/96-glass.css');
  const a = raw.indexOf('INCREASE CONTRAST + FORCED COLOURS');
  const b = raw.indexOf('SELECTION MATERIALITY');
  assert.ok(a > 0 && b > 0 && a < b);
});
