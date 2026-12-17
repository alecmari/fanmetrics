'use strict';

// tests/segmented-overflow-containment.test.js — OP2-1 owner finding #1
// regression.
//
// Bug (owner screenshot-verified, persisted post-sweeps): on Explore's
// config panel, the VIEW segmented control (Overlay / Small multiples /
// Ranked delta / Compare) rendered its 4th pill OUTSIDE the group's rounded
// background box.
//
// Root cause: `.segmented` (components/controls.js's segmented(), styled in
// styles/00-base.css) is `display: inline-flex` with no `flex-wrap`. As a
// flex ITEM inside a column-direction flex parent (e.g. Explore's
// `.expl-rail-section` inside the 260px-wide `.expl-rail`,
// styles/20-explore.css), the default `align-items: stretch` shrinks/grows
// `.segmented`'s own box-model WIDTH to the parent's content width — but its
// CHILDREN (the `.seg` pill buttons) don't shrink below their min-content
// width and, with the old implicit `flex-wrap: nowrap`, simply overflow the
// (now width-constrained) parent box in a single row. The background +
// border-radius are painted on `.segmented` itself, sized to that
// constrained width — not to the overflowing content — so the last pill(s)
// visually spill past the rounded backdrop. Four options with two
// medium/long labels ("Small multiples", "Ranked delta") in a 260px rail is
// exactly the geometry that trips this.
//
// Fix: `.segmented` gets `flex-wrap: wrap` (styles/00-base.css). When a row
// of pills doesn't fit the available width, it wraps to additional lines
// instead of overflowing sideways — the container's background/radius grows
// in HEIGHT to match (flex containers auto-size to their wrapped content),
// so every pill always stays inside the rounded box, at any option count or
// container width. This is the SAME pattern the Timeline screen already
// used locally for its impact-lens metric selector
// (`.tl-metric-selector .segmented { flex-wrap: wrap; }`,
// styles/20-timeline.css) — this fix promotes it to the shared component so
// every segmented() call site gets it for free, not just the one screen that
// happened to get patched ad hoc.
//
// jsdom does not compute real layout/geometry (no getBoundingClientRect
// values from CSS), so "container bounds >= last seg bounds" cannot be
// asserted directly in this suite. Per the brief, this test instead pins the
// STRUCTURAL fix: (1) the shared `.segmented` rule in the generated
// styles.css carries `flex-wrap: wrap` (the actual overflow-containment
// mechanism), and (2) segmented() always renders every option as a sibling
// `.seg` inside a SINGLE `.segmented` flex container (never split across
// multiple boxes, never explicit `white-space: nowrap` per-button that would
// defeat wrapping) — the two invariants that together guarantee containment
// once flex-wrap is honored by the real layout engine. A live-Electron/
// browser screenshot is the ground-truth check for actual pixel bounds; this
// test guards the CSS/markup contract from regressing silently.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const CSS_PATH = path.resolve(__dirname, '..', 'renderer', 'social', 'styles.css');

function loadCss() {
  return fs.readFileSync(CSS_PATH, 'utf8');
}

async function loadControls() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'controls.js')
  );
}

test('.segmented wraps instead of overflowing (the owner-fix rule) in the built styles.css', () => {
  const css = loadCss();
  const m = css.match(/\.segmented\s*\{[^}]*\}/);
  assert.ok(m, '.segmented base rule must exist in the generated stylesheet');
  assert.match(m[0], /flex-wrap:\s*wrap/, '.segmented must set flex-wrap: wrap so pills wrap instead of spilling past the rounded background box');
});

test('.segmented has no competing nowrap override that would defeat the wrap fix', () => {
  const css = loadCss();
  // Any `.segmented { ... flex-wrap: nowrap ... }` or a bare `.segmented`
  // rule with `overflow: hidden` (which would clip the wrapped pill instead
  // of showing it) would reintroduce the same defect class.
  const rules = css.match(/\.segmented[^{,]*\{[^}]*\}/g) || [];
  for (const rule of rules) {
    assert.ok(!/flex-wrap:\s*nowrap/.test(rule), `no .segmented rule may force nowrap (found: ${rule.slice(0, 80)})`);
    assert.ok(!/overflow:\s*hidden/.test(rule), `no .segmented rule may clip overflow instead of wrapping (found: ${rule.slice(0, 80)})`);
  }
});

test('segmented(): a 4-option group with long labels renders as ONE flex container (all pills are siblings, not split boxes)', async () => {
  const { segmented } = await loadControls();
  const html = segmented('explore-set-mode', [
    { value: 'overlay', label: 'Overlay' },
    { value: 'multiples', label: 'Small multiples' },
    { value: 'ranked', label: 'Ranked delta' },
    { value: 'compare', label: 'Compare' },
  ], 'overlay');

  // 1.9 Task 8a: segmented() is now the K2 kit control (a `.kit-seg`
  // tablist); before, this pinned one `.segmented` wrapper of four `.seg`
  // buttons and no inline style. The containment contract is the same:
  // exactly one wrapper, every option a sibling tab inside it.
  const wrapperMatches = html.match(/<div class="kit-seg /g) || [];
  assert.equal(wrapperMatches.length, 1, 'all options render inside a single .kit-seg container');

  const segMatches = html.match(/class="kit-seg-tab"/g) || [];
  assert.equal(segMatches.length, 4, 'all four options render as tabs inside that one container');

  // No per-button nowrap/inline width hack. The one inline style is the
  // group's --seg-i / --seg-n, which places the pill (ruling R46).
  assert.ok(!html.includes('white-space:nowrap'), 'no per-pill nowrap override');
  assert.deepEqual(html.match(/style="[^"]*"/g), ['style="--seg-i: 0; --seg-n: 4;"'], 'only the group carries an inline style, and only the two pill variables');
});

test('segmented(): options render in DOM order regardless of label length (wrap reflows visually, never reorders markup)', async () => {
  const { segmented } = await loadControls();
  const html = segmented('explore-set-mode', [
    { value: 'overlay', label: 'Overlay' },
    { value: 'multiples', label: 'Small multiples' },
    { value: 'ranked', label: 'Ranked delta' },
    { value: 'compare', label: 'Compare' },
  ], 'overlay');
  const order = ['Overlay', 'Small multiples', 'Ranked delta', 'Compare'].map((l) => html.indexOf(`>${l}<`));
  assert.ok(order.every((i) => i > -1), 'every label is present');
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i] > order[i - 1], 'labels stay in source order');
  }
});

// 1.9 Task 8a: segmented() now draws the K2 kit control, which cannot wrap (its
// one pill slides along one row of equal columns). It keeps to its box the
// other way: never wider than its container, its columns shrink together and
// each label ends in an ellipsis, so no tab spills past the rounded well.
test('the kit control keeps to its box: max-width 100%, shrinkable equal columns, ellipsis labels', () => {
  const css = loadCss();
  const seg = css.match(/\.kit-seg\s*\{[^}]*\}/);
  assert.ok(seg, '.kit-seg rule in the built stylesheet');
  assert.match(seg[0], /max-width:\s*100%/);
  assert.match(seg[0], /grid-auto-columns:\s*minmax\(0,\s*1fr\)/);
  const tab = css.match(/\.kit-seg-tab\s*\{[^}]*\}/);
  assert.match(tab[0], /min-width:\s*0/);
  const label = css.match(/\.kit-seg-label\s*\{[^}]*\}/);
  assert.match(label[0], /text-overflow:\s*ellipsis/);
});
