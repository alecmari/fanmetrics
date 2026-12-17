'use strict';

// U5.3 — Localized bright/dark edge pair.
//
// audit §8.3: "brighten only the light-facing 20-30% of the perimeter and
// subtly darken the opposite edge. Never restore a uniform bright ring."
// Acceptance gate: "Bright specular is localized; the opposite edge is
// darker; neither makes a sticker ring."
//
// The old rim/gloss white ramps were FIXED-ANGLE (145deg dark / 160deg
// light) — independent of where the live specular origin (--g-spec-x/y,
// driven at runtime by components/light-origin.js) actually sits. This unit
// replaces those fixed-angle white stops with radial gradients positioned AT
// the live origin (bright) and at its mirrored antipode (dark), and turns
// .lg__gloss's uniform `inset 0 0 0 1px` rings into directionally-offset
// ones via --g-edge-ox/oy (also derived from --g-spec-x/y). Two new tokens,
// --g-edge-lit-a / --g-edge-dark-a, exist purely as additive bonuses on top
// of that baseline — non-zero in 00-base.css so 96-glass.css has a real
// number to consume, but structured so the CONTRIBUTION each one adds is
// zero when the token itself is zero (the additive contract).
//
// These are pure source checks — no live rendering or four-position capture,
// which the brief explicitly defers to the wave matrix.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

function glassCss() { return readRenderer('styles/96-glass.css'); }
function baseCss() { return readRenderer('styles/00-base.css'); }

// Strip /* ... */ comments so prose that quotes old code (`was
// linear-gradient(160deg, …)`) can't be mistaken for surviving rules.
function stripComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }

// Slice out just the .lg__rim / .lg__gloss rule bodies (both modes), so
// assertions can't accidentally match unrelated parts of the file (the
// Z4 hero tier, the transient plane, etc. all live further down).
function rimGlossSection() {
  const css = glassCss();
  const start = css.indexOf('\n.lg__gloss {');
  const end = css.indexOf('\n.lg__grain {');
  assert.ok(start >= 0 && end > start, 'the .lg__gloss/.lg__rim rules exist');
  return css.slice(start, end);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 — every brightening term added/changed by this unit references
//     var(--g-spec-x) and/or var(--g-spec-y); no fixed-angle 145/160deg
//     bright-white stop survives as the sole rim treatment
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: the old fixed-angle white specular ramps are gone from .lg__rim', () => {
  const section = stripComments(rimGlossSection());
  // The historical defect: a linear-gradient at a hardcoded angle whose
  // stops are literal rgb(255 255 255 / ...) — i.e. a white ramp with no
  // positional dependency at all. None may survive.
  const linearWhiteRamp = /linear-gradient\(1[46]0deg,\s*\n?\s*rgb\(255 255 255/;
  assert.ok(!linearWhiteRamp.test(section),
    'no linear-gradient(145deg|160deg, rgb(255 255 255 …)) white ramp remains');
});

test('U5.3: the replacement bright/dark radials in .lg__rim are positioned at var(--g-spec-x)/(--g-spec-y)', () => {
  const section = rimGlossSection();
  // Bright: centred AT the live origin.
  assert.match(section, /radial-gradient\(var\(--g-arc-size\) var\(--g-arc-size\) at var\(--g-spec-x\) var\(--g-spec-y\)/,
    'a bright arc is centred at the live specular origin');
  // Dark: centred at the MIRRORED / antipodal position — still a function of
  // the same two variables, never a third, independent well.
  assert.match(section, /at calc\(100% - var\(--g-spec-x\)\) calc\(100% - var\(--g-spec-y\)\)/,
    'a dark counter-arc is centred at the mirrored position');
  // Both dark and light .lg__rim must carry both, not just one mode.
  const bright = section.match(/at var\(--g-spec-x\) var\(--g-spec-y\)/g) || [];
  const dark = section.match(/at calc\(100% - var\(--g-spec-x\)\) calc\(100% - var\(--g-spec-y\)\)/g) || [];
  assert.ok(bright.length >= 4, `expected the bright-origin position in every rim/gloss ramp (dark+light, x2 rules each); found ${bright.length}`);
  assert.ok(dark.length >= 2, `expected the mirrored dark position in both rim modes; found ${dark.length}`);
});

test('U5.3: .lg__gloss no longer carries a fixed-angle linear-gradient specular wash', () => {
  const section = stripComments(rimGlossSection());
  const glossBlocks = section.split(/\.lg__rim\s*\{/)[0]; // just the two .lg__gloss rules
  assert.ok(!/linear-gradient\(1[46]0deg/.test(glossBlocks),
    'no linear-gradient(145deg|160deg …) survives in .lg__gloss');
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — no uniform `inset 0 0 0 1px rgb(0 0 0 / …)` ring remains on .lg__gloss
//     in either mode without positional modulation
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: .lg__gloss carries no zero-offset uniform dark inset ring in either mode', () => {
  const section = stripComments(rimGlossSection());
  assert.ok(!/inset 0 0 0 1px rgb\(0 0 0/.test(section),
    'no `inset 0 0 0 1px rgb(0 0 0 / …)` (zero offset = uniform all the way round) remains');
  // the replacement carries a non-zero, position-derived offset.
  const offsetRings = section.match(/inset var\(--g-edge-ox\) var\(--g-edge-oy\) 1px rgb\(0 0 0/g) || [];
  assert.equal(offsetRings.length, 2, 'both dark and light .lg__gloss rings take the directional offset');
});

test('U5.3: --g-edge-ox/oy are derived from --g-spec-x/y via typed calc() division', () => {
  const css = glassCss();
  assert.match(css, /--g-edge-ox:\s*calc\(\(var\(--g-spec-x\)\s*-\s*50%\)\s*\/\s*1%\s*\*\s*-?[\d.]+px\)/,
    '--g-edge-ox divides a --g-spec-x-based percentage by 1% (typed arithmetic) before scaling to px');
  assert.match(css, /--g-edge-oy:\s*calc\(\(var\(--g-spec-y\)\s*-\s*50%\)\s*\/\s*1%\s*\*\s*-?[\d.]+px\)/,
    '--g-edge-oy does the same for --g-spec-y');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — --g-edge-lit-a / --g-edge-dark-a non-zero in 00-base.css and consumed
//     in 96-glass.css
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: --g-edge-lit-a and --g-edge-dark-a are non-zero in 00-base.css', () => {
  const base = baseCss();
  const lit = base.match(/--g-edge-lit-a:\s*([\d.]+)\s*;/);
  const dark = base.match(/--g-edge-dark-a:\s*([\d.]+)\s*;/);
  assert.ok(lit, '--g-edge-lit-a is declared');
  assert.ok(dark, '--g-edge-dark-a is declared');
  assert.ok(parseFloat(lit[1]) > 0, `--g-edge-lit-a (${lit[1]}) must be non-zero`);
  assert.ok(parseFloat(dark[1]) > 0, `--g-edge-dark-a (${dark[1]}) must be non-zero`);
});

test('U5.3: both tokens are consumed inside 96-glass.css', () => {
  const css = glassCss();
  assert.match(css, /var\(--g-edge-lit-a\)/, '--g-edge-lit-a is read somewhere in 96-glass.css');
  assert.match(css, /var\(--g-edge-dark-a\)/, '--g-edge-dark-a is read somewhere in 96-glass.css');
  // consumed more than once — rim AND gloss, not a single stray reference.
  const litHits = (css.match(/var\(--g-edge-lit-a\)/g) || []).length;
  const darkHits = (css.match(/var\(--g-edge-dark-a\)/g) || []).length;
  assert.ok(litHits >= 2, `--g-edge-lit-a should be consumed by more than one rule; found ${litHits}`);
  assert.ok(darkHits >= 2, `--g-edge-dark-a should be consumed by more than one rule; found ${darkHits}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — the light-mode hairline survives verbatim
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: the light-rim hairline box-shadow survives byte-for-byte', () => {
  const css = glassCss();
  assert.match(css, /box-shadow: inset 0 0 0 1px oklch\(62% \.018 var\(--sub-h\) \/ \.22\);/,
    'the hairline that gives a resting card its extent (owner ruling) is untouched');
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 — light-rim peak white alpha <= .40 (A12)
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: the light-rim bright peak stays at literal .40 * var(--glass), never boosted by --g-edge-lit-a', () => {
  const css = glassCss();
  const lightRimStart = css.indexOf('html:not([data-mode="dark"]) .lg__rim {');
  const lightRimEnd = css.indexOf('\n}', lightRimStart);
  assert.ok(lightRimStart >= 0, 'the light-mode .lg__rim override exists');
  const lightRim = css.slice(lightRimStart, lightRimEnd);
  const m = lightRim.match(/at var\(--g-spec-x\) var\(--g-spec-y\),\s*\n\s*rgb\(255 255 255 \/ calc\(((?:[^()]|\([^()]*\))*)\)\) 0%,/);
  assert.ok(m, 'the light-rim bright-arc peak stop is present');
  assert.equal(m[1].trim(), '.40 * var(--glass)',
    `the peak stop's calc() must be exactly ".40 * var(--glass)" (A12 ceiling), got "${m[1].trim()}"`);
  assert.ok(!/--g-edge-lit-a/.test(m[1]), '--g-edge-lit-a must not appear in the peak stop itself');
});

// ═══════════════════════════════════════════════════════════════════════════
// 6 — transitions on rim/gloss gated by prefers-reduced-motion: no-preference
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: the rim/gloss transition is gated under prefers-reduced-motion: no-preference and uses var(--dur)/var(--ease)', () => {
  const css = glassCss();
  const gate = css.match(/@media \(prefers-reduced-motion: no-preference\) \{\s*\n[^}]*\.lg__rim,\s*\.lg__gloss \{ transition: ([^}]*) \}/);
  assert.ok(gate, 'a no-preference-gated rule targets .lg__rim and .lg__gloss together');
  assert.match(gate[1], /var\(--dur\)/, 'the transition duration is the --dur token');
  assert.match(gate[1], /var\(--ease\)/, 'the transition easing is the --ease token');
});

// ═══════════════════════════════════════════════════════════════════════════
// 7 — at lit-a/dark-a = 0 the added layers resolve to no-ops
// ═══════════════════════════════════════════════════════════════════════════

// Finds every `calc(...)` span (arbitrary nesting depth, via balanced-paren
// scanning rather than a fixed-depth regex) that contains a literal
// occurrence of `var(--name)`.
function calcSpansContaining(css, varLiteral) {
  const spans = [];
  let searchFrom = 0;
  for (;;) {
    const hit = css.indexOf(varLiteral, searchFrom);
    if (hit < 0) break;
    searchFrom = hit + 1;
    // Walk backward to the nearest unmatched "calc(" that encloses `hit`.
    // Every depth-0 "(" is an enclosing group boundary; if it isn't preceded
    // by "calc" it's just an intermediate group (e.g. "calc((.30 + …" has
    // one), so keep walking past it rather than stopping.
    let openCalc = -1;
    let depth = 0;
    for (let i = hit - 1; i >= 0; i--) {
      const ch = css[i];
      if (ch === ')') depth++;
      else if (ch === '(') {
        if (depth === 0) {
          if (css.slice(Math.max(0, i - 4), i) === 'calc') { openCalc = i; break; }
          // else: an intermediate group boundary — keep scanning left.
        } else {
          depth--;
        }
      }
    }
    if (openCalc < 0) continue;
    // Walk forward from openCalc's matching "(" to its balanced ")".
    let d = 0;
    let close = -1;
    for (let i = openCalc; i < css.length; i++) {
      if (css[i] === '(') d++;
      else if (css[i] === ')') { d--; if (d === 0) { close = i; break; } }
    }
    if (close < 0) continue;
    spans.push(css.slice(openCalc - 4, close + 1)); // include the "calc" prefix
  }
  return spans;
}

test('U5.3: every --g-edge-dark-a use is a direct multiplicative factor (zero token => zero contribution)', () => {
  const css = glassCss();
  const uses = calcSpansContaining(css, 'var(--g-edge-dark-a)');
  assert.ok(uses.length >= 4, `expected at least 4 calc() uses of --g-edge-dark-a; found ${uses.length}: ${JSON.stringify(uses)}`);
  for (const u of uses) {
    // Every use is either a bare product ("var(--g-edge-dark-a) * X") or an
    // additive bonus on an existing baseline ("BASE + var(--g-edge-dark-a) *
    // X") — in both forms the TERM CONTAINING the token is a product, so the
    // token's own contribution is exactly zero at --g-edge-dark-a: 0.
    const isProduct = /var\(--g-edge-dark-a\)\s*\*\s*[\d.a-zA-Z%()\- ]+/.test(u)
      || /[\d.]+\s*\+\s*var\(--g-edge-dark-a\)\s*\*\s*[\d.]+/.test(u);
    assert.ok(isProduct, `--g-edge-dark-a use is not a clean multiplicative term: ${u}`);
  }
});

test('U5.3: every --g-edge-lit-a use is additive-only over an existing non-zero baseline (never the sole source of alpha)', () => {
  const css = glassCss();
  const uses = calcSpansContaining(css, 'var(--g-edge-lit-a)');
  assert.ok(uses.length >= 3, `expected at least 3 calc() uses of --g-edge-lit-a; found ${uses.length}: ${JSON.stringify(uses)}`);
  for (const u of uses) {
    // Pattern: "(BASE + var(--g-edge-lit-a) [* k])" or "BASE + var(--g-edge-lit-a) * k" —
    // there is always a non-zero literal BASE term added to the token, so at
    // --g-edge-lit-a: 0 the expression reduces to exactly that pre-existing
    // baseline (the render before this unit), not to zero and not to
    // something new.
    assert.match(u, /[\d.]+\s*\+\s*var\(--g-edge-lit-a\)/,
      `--g-edge-lit-a use has no literal baseline term added alongside it: ${u}`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 — the arc-size token exists and .cpill widens it
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3: --g-arc-size is declared on .lg and widened on .cpill', () => {
  const css = glassCss();
  assert.match(css, /--g-arc-size:\s*58%;/, 'the default (narrow) arc size is declared');
  const cpillBlock = css.slice(css.indexOf('.cpill {'), css.indexOf('.cpill > .lg__content'));
  assert.match(cpillBlock, /--g-arc-size:\s*72%;/, '.cpill widens the arc');
});

// ═══════════════════════════════════════════════════════════════════════════
// 9 — THE RESOLVER WRITES THE RULED ARC INTENSITIES (updated by U5.6)
//
// This pin originally recorded a DEFECT rather than a design: U5.3 put .35
// and .15 in 00-base.css but left applyGlass writing the placeholder '0'
// inline on every pass, and an inline custom property always beats the
// stylesheet — so the ruled intensities never reached a pixel and this test
// documented the hardcode as out of scope.
//
// U5.6 closed the handoff. The pin is UPDATED, never deleted: it now asserts
// the resolver's real behaviour, which is that the two arc alphas follow the
// same decoration-removal rule as the edge chroma — the ruled value normally,
// zero under data-glass="off" and under Increase Contrast. The live half of
// this claim (that the values actually resolve that way at runtime) is
// checked in tests/u56-context-response.test.js; what is checked here is that
// the placeholder zero is GONE and cannot come back unnoticed.
// ═══════════════════════════════════════════════════════════════════════════

test('U5.3 (updated by U5.6): the resolver writes the ruled .35/.15 arc intensities, never a hardcoded 0', () => {
  const src = readRenderer('components/glass.js');

  assert.ok(!/setProperty\('--g-edge-lit-a',\s*'0'\)/.test(src),
    'the U5.3-era placeholder write of --g-edge-lit-a to a literal 0 is gone');
  assert.ok(!/setProperty\('--g-edge-dark-a',\s*'0'\)/.test(src),
    'the U5.3-era placeholder write of --g-edge-dark-a to a literal 0 is gone');

  // The ruled numbers live as named constants, not as literals buried in the
  // setProperty call, so 00-base.css's declaration and the resolver's write
  // can be diffed against each other.
  assert.match(src, /const EDGE_LIT_A = 0\.35;/, 'the lit arc intensity is the ruled .35');
  assert.match(src, /const EDGE_DARK_A = 0\.15;/, 'the dark arc intensity is the ruled .15');

  // Both are gated on `decorated` — the SAME expression that gates the edge
  // chroma — so off and Increase Contrast remove them rather than cap them.
  assert.match(src, /setProperty\('--g-edge-lit-a',\s*decorated \? EDGE_LIT_A\.toFixed\(2\)\s*:\s*'0'\)/,
    '--g-edge-lit-a resolves to the ruled value normally and 0 when undecorated');
  assert.match(src, /setProperty\('--g-edge-dark-a',\s*decorated \? EDGE_DARK_A\.toFixed\(2\)\s*:\s*'0'\)/,
    '--g-edge-dark-a resolves to the ruled value normally and 0 when undecorated');

  // …and `decorated` is still defined as "not off AND not Increase Contrast".
  assert.match(src, /const decorated = !\(off \|\| contrastMore\);/,
    'the decoration gate is unchanged — two independent kill switches, not one');
});

test('U5.3 (updated by U5.6): the resolver\'s arc constants match 00-base.css\'s declared defaults', () => {
  const src = readRenderer('components/glass.js');
  const base = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css'), 'utf8');

  const jsLit = parseFloat(src.match(/const EDGE_LIT_A = ([\d.]+);/)[1]);
  const jsDark = parseFloat(src.match(/const EDGE_DARK_A = ([\d.]+);/)[1]);
  const cssLit = parseFloat(base.match(/--g-edge-lit-a:\s*([\d.]+)\s*;/)[1]);
  const cssDark = parseFloat(base.match(/--g-edge-dark-a:\s*([\d.]+)\s*;/)[1]);

  assert.equal(jsLit, cssLit, 'the resolver and the stylesheet fallback agree on the lit arc');
  assert.equal(jsDark, cssDark, 'the resolver and the stylesheet fallback agree on the dark arc');
});
