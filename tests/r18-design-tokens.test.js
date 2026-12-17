'use strict';

// tests/r18-design-tokens.test.js — release-18, design team, unit "tokens".
// Pins the four token rulings applied from the Apple field guide:
//   1  concentric corners: --r-min floor + a per-element --r-inner
//      (inner radius = outer radius − padding), used by nested children;
//   2  no off-scale literal border-radius (only a short, named allowlist of
//      glyph-scale marks and the glass layer's own token-derived bezel calc);
//   3  ONE elevation system: the legacy --shadow-* names alias --elev-*,
//      and the repeated overlay cast is the --elev-modal token;
//   4  no cubic-bezier() outside the --ease* token definitions, and the
//      reduced-motion blocks are still there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'renderer', 'social', 'styles');
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith('.css')).sort();
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
const SRC = Object.fromEntries(FILES.map((f) => [f, strip(fs.readFileSync(path.join(DIR, f), 'utf8'))]));
const BASE = SRC['00-base.css'];
const lineOf = (css, idx) => css.slice(0, idx).split('\n').length;

function rule(css, selector) {
  const i = css.indexOf(selector + ' {');
  assert.ok(i >= 0, `rule ${selector} exists`);
  return css.slice(i, css.indexOf('}', i));
}

test('1 · concentric corners: --r-min floor and a per-element --r-inner formula', () => {
  assert.match(BASE, /--r-min:\s*4px;/);
  const m = BASE.match(/:where\(\*, \*::before, \*::after\) \{\s*--r-inner:\s*max\(calc\(var\(--r-outer, var\(--r-lg\)\) - var\(--pad, var\(--space-3\)\)\), var\(--r-min\)\);\s*\}/);
  assert.ok(m, '--r-inner = max(outer − pad, --r-min), declared per element');
  // A :root-only declaration would freeze at the root's values (var() is
  // substituted where the custom property is declared).
  for (const [f, css] of Object.entries(SRC)) {
    const all = [...css.matchAll(/--r-inner\s*:/g)];
    assert.ok(f === '00-base.css' ? all.length === 1 : all.length === 0, `${f}: --r-inner is declared once, in 00-base.css`);
  }
});

// container rule → child rule that reads --r-inner. Each pair is a real
// DOM nesting (see the view file named), not two unrelated selectors.
const PAIRS = [
  ['12-chart-kernel.css', '.ck-wk-tog', '.ck-wk-tog__b'],
  ['23-calendar.css', '.rt-track', '.rt-win'],
  ['23-calendar.css', '.pp-row', '.pp-th'],                 // event-calendar/popover.js
  ['23-event-sheet.css', '.evs-menu', '.evs-mi'],           // overlays/event-sheet/view.js
  ['23-event-sheet.css', '.evs-hits', '.evs-hit'],
  ['23-event-sheet.css', '.evs-seg', '.evs-seg-b'],
  ['23-files.css', '.fl-tile', '.fl-cover'],                // files/grid.js
  ['23-files.css', '.fl-lay', '.fl-lay > button'],
  ['22-explore-aud.css', '.aud-index', '.aud-index__i'],
  ['22-explore-aud.css', '.aud-seg', '.aud-seg__b'],
  ['22-explore-aud.css', '.aud-wchips', '.aud-wchip'],
  // '.ctnt-seg' / '.ctnt-seg__b' retired 2026-11-17 (1.9 D Content Task 15): the post page pills are the kit segmented.
  ['22-explore-rpt.css', '.xrpt-seg', '.xrpt-seg-btn'],
  ['30-artist-modal.css', '.ah-seg', '.ah-seg__b'],
  ['30-artist-modal.css', '.ah-menu', '.ah-menu__i'],
  ['05-passport.css', '.pp-menu', '.pp-menu__item'],
  ['10-compare-tray.css', '.cpt-expanded > .lg__content', '.cpt-expanded__scroll'],
  ['30-answer-sheet.css', '.ask-strip-track', '.ask-strip-band'],
  ['30-customizer.css', '.cz-gl', '.cz-gl b'],
  // release-18 controls: the shared segmented families (00-base.css)
  ['00-base.css', '.seg:has(> button)', '.seg button'],
  ['00-base.css', '.segmented', '.segmented .seg'],
];
// 1.9 (G-1 re-decided 2026-11-12): card 14 and tray 20 join the ramp; the cell is 6
const PX = { 'r-sm': 6, 'r-md': 10, 'r-lg': 12, 'r-row': 10, 'r-cell': 6, 'r-card': 14, 'r-tray': 20, 'radius-control': 6, 'radius-region': 10, 'radius-overlay': 12 };

test('1 · nested children read --r-inner from the CONTAINER, and inner < outer', () => {
  for (const [f, outer, inner] of PAIRS) {
    const o = rule(SRC[f], outer);
    const m = o.match(/--r-outer: var\(--([\w-]+)\); --pad: (\d+)px;/);
    assert.ok(m, `${f} ${outer} declares --r-outer/--pad`);
    const own = o.match(/border-radius: (?:var\(--([\w-]+)\)|inherit)/);
    if (own && own[1]) assert.equal(own[1], m[1], `${outer}: --r-outer matches its own border-radius`);
    const c = rule(SRC[f], inner);
    assert.match(c, /border-radius: var\(--r-inner\)/, `${inner} reads --r-inner`);
    assert.doesNotMatch(c, /--r-outer|--pad\s*:/, `${inner} does not restate its container's corner`);
    const out = PX[m[1]];
    const res = Math.max(out - Number(m[2]), 4);
    assert.ok(out <= 4 || res < out, `${inner}: ${res}px inside ${outer}'s ${out}px`);
  }
});

test('1 · --r-inner is only read under a declared context, and contexts do not leak into scroll bodies', () => {
  // the no-context fallback is --r-min by accident of arithmetic; nothing may rely on it
  for (const [f, css] of Object.entries(SRC)) {
    for (const m of css.matchAll(/([^{}]+)\{[^}]*border-radius:[^;}]*var\(--r-inner\)/g)) {
      const sel = m[1].trim().split('\n').pop().trim();
      assert.ok(PAIRS.some(([pf, , inner]) => pf === f && inner === sel),
        `${f}: ${sel} reads --r-inner but is not a pinned container/child pair`);
    }
    // a rule that sets border-radius: var(--r-inner) must not also declare the context
    for (const m of css.matchAll(/\{([^}]*)\}/g)) {
      if (/border-radius:[^;]*var\(--r-inner\)/.test(m[1])) assert.doesNotMatch(m[1], /--r-outer\s*:|--pad\s*:/, `${f}: a child restates its container's --r-outer/--pad`);
    }
  }
  assert.match(SRC['10-compare-tray.css'], /\.cpt-expanded__scroll > \* \{ --r-outer: initial; --pad: initial; \}/);
});

test('2 · no off-scale literal border-radius outside the named allowlist', () => {
  // glyph micro-geometry (a filled square, a diamond, a tick, a square
  // milestone dot) and the glass layer's token-derived bezel insets
  const ALLOW = new Set([
    '05-provenance.css|1.5px', '05-provenance.css|1px', '23-event-sheet.css|1px', '24-vf-catlist.css|1px',
    '96-glass.css|calc(var(--g-radius) - var(--g-bezel) * 1px)', '96-glass.css|calc(var(--g-radius) - 6px)',
    // 8–10px legend swatches: a literal 2px, named here rather than disguised
    '05-passport.css|2px', '11-chips.css|2px', '20-status.css|2px', '22-explore-fam2.css|2px', '23-calendar.css|2px',
  ]);
  const offenders = [];
  for (const [f, css] of Object.entries(SRC)) {
    for (const m of css.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)[;}]/g)) {
      const v = m[1].replace(/\s*!important\s*$/, '').trim();
      if (!/\d(\.\d+)?px/.test(v)) continue;
      if (/^var\(--[\w-]+\)$/.test(v)) continue;
      if (!ALLOW.has(`${f}|${v}`)) offenders.push(`${f}:${lineOf(css, m.index)} border-radius: ${v}`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
  // no token arithmetic that just spells a literal (e.g. calc(var(--r-min) / 2) === 2px)
  for (const [f, css] of Object.entries(SRC)) {
    assert.doesNotMatch(css, /border(?:-[a-z]+)*-radius\s*:\s*calc\(var\(--r-min\)/, `${f}: --r-min is not divided into an off-scale value`);
  }
});

test('2 · var() radius fallbacks are gone (one was wrong: --r-md is 10, not 12)', () => {
  for (const [f, css] of Object.entries(SRC)) {
    assert.doesNotMatch(css, /var\(--(r-(sm|md|lg|pill|row|cell)|radius-(control|region|overlay|round)),\s*\d/, `${f}: radius tokens without literal fallbacks`);
  }
  assert.match(SRC['01-tokens.css'], /--r-row: var\(--r-md\);/);
});

test('3 · legacy --shadow-* keep their ruled values (alias onto --elev-* held for owner sign-off)', () => {
  // Repointing --shadow-* onto --elev-1/2/3 changes every shadow on screen
  // and reverses the 2026-07-07 light-mode ruling (halved, hue-250 neutral),
  // so release-18 does not ship it. Both mode value sets stay as ruled.
  const light = {
    sm: '0 1px 2px oklch(40% 0.015 250 / 0.03), 0 1px 3px oklch(40% 0.015 250 / 0.025)',
    xl: '0 28px 70px -20px oklch(40% 0.02 250 / 0.14), 0 8px 22px -10px oklch(40% 0.015 250 / 0.08)',
  };
  const dark = {
    sm: '0 1px 2px oklch(0% 0 0 / 0.4), 0 1px 3px oklch(0% 0 0 / 0.35)',
    xl: '0 28px 70px -20px oklch(0% 0 0 / 0.65), 0 8px 22px -10px oklch(0% 0 0 / 0.5)',
  };
  for (const k of ['sm', 'md', 'lg', 'hover', 'xl']) {
    const decls = [...BASE.matchAll(new RegExp(`--shadow-${k}:\\s*([^;]+);`, 'g'))].map((m) => m[1].trim());
    assert.equal(decls.length, 2, `--shadow-${k}: one light and one dark value`);
    assert.ok(decls.every((d) => !/var\(--elev/.test(d)), `--shadow-${k} is not aliased onto --elev-*`);
    if (light[k]) assert.deepEqual(decls, [light[k], dark[k]]);
  }
  for (const [f, css] of Object.entries(SRC)) {
    if (f === '00-base.css') continue;
    assert.doesNotMatch(css, /--shadow-[a-z]+\s*:/, `${f}: no second shadow ramp`);
  }
  assert.match(BASE, /--elev-modal: 0 24px 60px -12px oklch\(0% 0 0 \/ \.35\);/);
  for (const [f, css] of Object.entries(SRC)) {
    assert.doesNotMatch(css, /box-shadow:[^;]*0 24px 60px -12px (oklch\(0% 0 0|rgb\(0 0 0) \/ \.35\)/, `${f}: the overlay cast is var(--elev-modal)`);
  }
});

test('4 · no cubic-bezier() outside the easing token definitions; reduced motion kept', () => {
  const offenders = [];
  for (const [f, css] of Object.entries(SRC)) {
    css.split('\n').forEach((l, i) => {
      if (!l.includes('cubic-bezier(') || /^\s*--ease[\w-]*\s*:/.test(l)) return;
      offenders.push(`${f}:${i + 1} ${l.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
  assert.match(rule(BASE, '.boot-progress > span'), /animation: boot-slide 1\.4s var\(--ease-standard\) infinite;/);
  assert.match(BASE, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(BASE, /animation-duration: 0\.001ms !important/);
});

// 1.9 Plan B Task 5 (R25): the glide spring is retired; the crossfade runs the slow speed on the standard curve.
test('4 · the ambient glide crossfade runs a token speed and curve (regression: opt-w1d-u16 §2.3; r19-b-raw-values)', () => {
  assert.match(SRC['97-backdrop.css'], /transition: opacity var\(--dur-slow\) var\(--ease-standard\);/);
});
