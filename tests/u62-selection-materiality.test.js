'use strict';

// U6.2 — SELECTION MATERIALITY.
//
// Owner question, answered 2026-08-23: selected states going flat is
// half-design / half-artifact. The opaque plate STAYS (the
// no-text-over-translucency law); the FLATNESS goes. Every addition this unit
// makes is decoration painted on top of an unchanged fill:
//
//   1 · `.tab-liquid`  — inner-top specular hairline + a specular arc that
//       rides the LIVE light origin (--g-spec-x/y) + a two-term substrate-hued
//       contact shadow (the `.cpill` sm-rung idiom).
//   2 · segmented controls (the three `.xtabs` families, `.seg button.on`,
//       Explore's sliding `.xseg-pill`) — hairline top-light + 1px contact.
//   3 · in-plate selections (`.sn-item.sn-on`, `#content-ptable tr.open`) —
//       EDGE DEFINITION ONLY, no shadow.
//   4 · press — a brightness step on the indicator, never a transform.
//
// These are pure source checks, matching the U5.x / U6.1 house convention;
// live four-position capture is the Wave 6 gate's job, not this file's.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

function glassCss() { return readRenderer('styles/96-glass.css'); }

// Strip /* … */ so the section's own prose (which quotes property names and
// explains what is deliberately ABSENT) can never satisfy an assertion.
function stripComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }

// The unit's whole surface is one appended section in 96-glass.css. Slicing to
// it keeps every assertion below from accidentally matching the seven-layer
// engine, the Tier-2 recipe or the scrim plane further up the same file.
function selectionSection() {
  const css = glassCss();
  // 2026-09-24 optimize-16 (C3): section headers rewritten without unit IDs; anchor follows the new header.
  const start = css.indexOf('SELECTION MATERIALITY');
  assert.ok(start >= 0, 'the U6.2 selection-materiality section exists in 96-glass.css');
  return stripComments(css.slice(start));
}

// Return the declaration body of the FIRST rule whose selector list matches.
function ruleBody(section, selectorNeedle) {
  const i = section.indexOf(selectorNeedle);
  assert.ok(i >= 0, `a rule for \`${selectorNeedle}\` exists`);
  const open = section.indexOf('{', i);
  const close = section.indexOf('}', open);
  assert.ok(open > 0 && close > open, `\`${selectorNeedle}\` has a rule body`);
  return section.slice(open + 1, close);
}

// Split a shadow list on its TOP-LEVEL commas only — `color-mix(in oklab, …)`
// and `calc(…)` both carry commas of their own, and a naive split would report
// half a function as a shadow term.
function splitTopLevel(value) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 — the indicator: specular participation, contact shadow, and NO transform
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/1: the indicator sheen is positioned at the LIVE specular origin', () => {
  const body = ruleBody(selectionSection(), '#tabs .tab-liquid::before');
  assert.match(body, /radial-gradient\([^;]*at\s+var\(--g-spec-x\)\s+var\(--g-spec-y\)/,
    'the roaming arc is centred on var(--g-spec-x) var(--g-spec-y), not a fixed angle');
  assert.match(body, /linear-gradient\(180deg,/,
    'the inner-top specular hairline is a top-anchored linear ramp');
});

test('U6.2/1: the indicator carries a substrate-hued two-term contact shadow', () => {
  const section = selectionSection();
  const light = ruleBody(section, '#tabs .tab-liquid {');
  // The `.cpill` idiom: oklch lightness/chroma with the SUBSTRATE hue.
  assert.match(light, /box-shadow:/, 'the light-mode indicator declares a box-shadow');
  assert.match(light, /oklch\(32% \.027 var\(--sub-h\)/, 'the contact term is substrate-hued');
  assert.match(light, /oklch\(32% \.031 var\(--sub-h\)/, 'the lift term is substrate-hued');
  const dark = ruleBody(section, 'html[data-mode="dark"] #tabs .tab-liquid');
  assert.match(dark, /oklch\(0% 0 0/, 'dark mode swaps to the neutral black stack, as `.cpill` does');
});

test('U6.2/1: NO transform property is added to .tab-liquid — U6.1 owns those channels', () => {
  const section = selectionSection();
  // Every declaration in the whole section, matched by property name.
  const props = [...section.matchAll(/(^|[;{])\s*([a-z-]+)\s*:/g)].map((m) => m[2]);
  for (const banned of ['transform', 'translate', 'scale', 'rotate', 'transform-origin']) {
    assert.ok(!props.includes(banned),
      `the U6.2 section declares no \`${banned}\` — translate3d/scaleX belong to U6.1's engine`);
  }
  // …and specifically not inside any `.tab-liquid` rule body.
  const re = /\.tab-liquid[^{]*\{([^}]*)\}/g;
  for (const m of section.matchAll(re)) {
    assert.ok(!/\btransform\b/.test(m[1]),
      `no transform inside a .tab-liquid rule body: ${m[1].trim().slice(0, 80)}`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — segments: a top-light and ONE contact term, self-contained
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/2: every segmented selected surface takes the smaller top-light', () => {
  const section = selectionSection();
  const i = section.indexOf('.ctnt-subnav .xtabs .tab[aria-selected="true"]::after');
  assert.ok(i >= 0, 'the segment top-light rule exists');
  const open = section.indexOf('{', i);
  const selectors = section.slice(i, open);
  for (const needle of [
    '.mus-subnav .xtabs .tab[aria-selected="true"]::after',
    '.ctnt-tbar .xtabs .tab[aria-selected="true"]::after',
    '.expl-chassis .xseg-pill::after',
    '.seg button.on::after',
  ]) {
    assert.ok(selectors.includes(needle), `${needle} is in the segment top-light group`);
  }
  const body = section.slice(open + 1, section.indexOf('}', open));
  assert.match(body, /var\(--sel-seg-top\)/, 'the segment top-light uses its own smaller token');
  assert.match(body, /pointer-events:\s*none/, 'the added paint never takes the pointer');
});

test('U6.2/2: the segments keep their existing rings and add exactly one contact term', () => {
  const section = selectionSection();
  const xtabs = ruleBody(section, '.ctnt-tbar .xtabs .tab[aria-selected="true"] {');
  assert.match(xtabs, /inset 0 0 0 1px color-mix\(in oklab, var\(--accent\) 34%, transparent\)/,
    'the pre-unit 34% accent inset ring is restated byte-identically');
  assert.equal((xtabs.match(/oklch\(/g) || []).length, 1, 'exactly ONE new contact term, not a stack');
  const seg = ruleBody(section, '.seg button.on {\n');
  assert.match(seg, /0 0 0 1px var\(--rule-strong\)/, "`.seg button.on`'s own ring is preserved");
});

test('U6.2/2: `.seg button.on` is given the positioning context its pseudo needs', () => {
  const section = selectionSection();
  assert.match(section, /\.seg button\.on \{ position: relative; z-index: 0; \}/,
    'a static ancestor would anchor the segment pseudo to the page and break its paint order');
});

test('U6.2/2: the segment sheen paints UNDER the label, never over it', () => {
  const section = selectionSection();
  const i = section.indexOf('.ctnt-subnav .xtabs .tab[aria-selected="true"]::after');
  const open = section.indexOf('{', i);
  const body = section.slice(open + 1, section.indexOf('}', open));
  assert.match(body, /z-index:\s*-1/,
    'a positioned pseudo at z-index auto would wash out the glyphs it sits on');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — in-plate selections: edge definition only, NO shadow
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/3: the in-plate row/rail treatment is inset-only — depth inside a plate reads wrong', () => {
  const section = selectionSection();
  for (const sel of ['.sn-item.sn-on', '.ctnt-chassis #content-ptable tbody tr.open td']) {
    const body = ruleBody(section, sel);
    const shadows = body.match(/box-shadow:([\s\S]*?);/);
    assert.ok(shadows, `${sel} declares a box-shadow`);
    const terms = splitTopLevel(shadows[1]);
    for (const term of terms) {
      assert.ok(/^inset\b/.test(term),
        `${sel} term "${term}" is inset — an in-plate selection gets edge definition, never a drop shadow`);
    }
    assert.ok(!/oklch\(|rgb\(255/.test(body),
      `${sel} carries no specular or substrate-hued shadow colour`);
  }
});

test('U6.2/3: the row hairline is drawn on the CELLS, not on the <tr>', () => {
  const section = selectionSection();
  assert.ok(section.includes('#content-ptable tbody tr.open td'),
    'a box-shadow on a <tr> is not painted under border-collapse: collapse');
  assert.ok(!/tr\.open\s*\{/.test(section), 'no box-shadow is declared on the row element itself');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — press composes without contending for the transform channel
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/4: the pressed indicator answers with brightness, not a transform', () => {
  const section = selectionSection();
  const body = ruleBody(section, '#tabs:has(.tab[aria-current="page"]:active) .tab-liquid');
  assert.match(body, /filter:\s*brightness\(calc\(1 \+ \(var\(--sel-press-b\) - 1\) \* var\(--sel-material\)\)\)/,
    'the press signal is a compositor filter on a channel the engine does not write, '
    + 'and it degrades to brightness(1) under the same gate as every other addition');
  // 1.9 Plan B Task 5 (R25): press down is --dur-micro.
  assert.match(body, /transition: filter var\(--dur-micro\)/,
    'it holds the press family\'s own down-duration');
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 — the off state: one multiplier zeroes every added term
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/5: data-glass="off" and Increase Contrast both zero --sel-material', () => {
  const section = selectionSection();
  assert.match(section, /html\[data-glass="off"\] \{ --sel-material: 0; \}/,
    'the matte switch removes the decoration');
  assert.match(section, /@media \(prefers-contrast: more\) \{ :root \{ --sel-material: 0; \} \}/,
    'Increase Contrast removes it without depending on JS having run');
});

test('U6.2/5: EVERY added colour term is multiplied by --sel-material', () => {
  const section = selectionSection();
  // Each alpha slot the unit introduces must carry the multiplier, or the
  // off-state would be partial — the exact drift the single master token
  // exists to prevent. Collect every `calc(...)` used as an alpha and assert
  // the multiplier is present in all of them.
  const calcs = [...section.matchAll(/calc\(var\(--sel-[a-z-]+\)[^)]*\)/g)].map((m) => m[0]);
  assert.ok(calcs.length >= 12, `every added term is a calc() (found ${calcs.length})`);
  for (const c of calcs) {
    assert.ok(c.includes('var(--sel-material)'), `"${c}" carries the master multiplier`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 6 — AA: the fills and the ink are untouched
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/6: the unit declares no `color` and no `background` on any selected surface', () => {
  const section = selectionSection();
  const props = [...section.matchAll(/(^|[;{])\s*([a-z-]+)\s*:/g)].map((m) => m[2]);
  assert.ok(!props.includes('color'), 'no ink is re-pointed — the AA pair is exactly the pre-unit pair');
  // `background` appears ONLY on the two decoration pseudo-elements, which
  // paint over the fill rather than replacing it. No selected ELEMENT's own
  // background is touched.
  const re = /([^{}]+)\{([^}]*)\}/g;
  for (const m of section.matchAll(re)) {
    if (!/\bbackground\s*:/.test(m[2])) continue;
    assert.match(m[1], /::(before|after)/,
      `background is only declared on a decoration pseudo, not on "${m[1].trim().slice(0, 70)}"`);
  }
});

test('U6.2/6: the selection ink/fill tokens are not redefined by this unit', () => {
  const section = selectionSection();
  for (const token of ['--sel:', '--sel-ink:', '--accent:', '--accent-ink:',
    '--accent-tint:', '--accent-tint-ink:', '--text:']) {
    assert.ok(!section.includes(token),
      `${token} is not redefined — the fill and the ink are outside this unit's contract`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 7 — reduced motion drops the travel, keeps the state
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/7: reduced motion removes the sheen and press transitions', () => {
  const section = selectionSection();
  const i = section.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(i >= 0, 'the unit states its own reduced-motion gate');
  const block = section.slice(i, section.indexOf('}\n}', i) + 3);
  assert.ok(block.includes('#tabs .tab-liquid::before'), 'the sheen transition is removed');
  assert.ok(block.includes(':active) .tab-liquid'), 'the press transition is removed');
  assert.match(block, /transition: none/, 'removed, not merely shortened');
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 — the bundle carries it
// ═══════════════════════════════════════════════════════════════════════════

test('U6.2/8: the built bundle contains the selection-materiality rules', () => {
  const bundle = readRenderer('styles.css');
  assert.ok(bundle.includes('#tabs .tab-liquid::before'), 'styles.css is rebuilt with the sheen');
  assert.ok(bundle.includes('--sel-material'), 'styles.css carries the master multiplier');
});
