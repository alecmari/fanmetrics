'use strict';

// U5.5 — Scale-dependent thickness tiers.
//
// audit §8.5: "palettes/popovers receive deeper contact shadow, slightly
// stronger edge refraction, and softer diffusion than pills, while
// preserving opaque inner plates." Acceptance gate: "Large popovers look
// thicker than pills while their inner plate remains opaque."
//
// Three named rungs (sm/md/lg) are declared at the top of 96-glass.css, each
// supplying five terms: --g-thickness, --g-refract, --g-bezel, --g-shadow
// and --g-diffuse (a contact-shadow blur/spread px value — never --g-blur*,
// the lens filter clamped against padding at glass.js:652). The five
// pre-existing tier blocks (.lg--chrome, .cpill, .lg--overlay/.pop,
// .lg--frame, .lg--frame.lg--hero) consume the sm/md rungs for their
// --g-thickness/--g-refract/--g-bezel instead of declaring bare literals;
// .lg--sheet is a brand-new, unconsumed lg-rung class (U5.9 wires a caller).
//
// These are pure source checks — no live rendering, deferred to the wave
// matrix per the brief.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

function glassCss() { return readRenderer('styles/96-glass.css'); }

function stripComments(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }

// Pull `--name: value;` out of the top-level :root rung block (the FIRST
// :root rule in the file — the header comment above it says as much).
function rungToken(css, name) {
  const m = css.match(new RegExp('--' + name + ':\\s*([^;]+);'));
  assert.ok(m, `--${name} is declared`);
  return m[1].trim();
}

function rungBlock(css, tier, prop) {
  return parseFloat(rungToken(css, `g-tier-${tier}-${prop}`));
}

// Extract a named top-level block's body, `selector { ... }`, by locating the
// exact `selector {` opener and its matching close brace (balanced, so
// nested calc()/gradient parens inside don't terminate it early).
function blockBody(css, selectorStart) {
  const idx = css.indexOf(selectorStart);
  assert.ok(idx >= 0, `selector "${selectorStart}" exists`);
  const braceOpen = css.indexOf('{', idx);
  let depth = 0;
  for (let i = braceOpen; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(braceOpen + 1, i);
    }
  }
  throw new Error(`unbalanced braces for "${selectorStart}"`);
}

// The five pre-existing tier blocks named in the brief, keyed for the
// resolution table below.
const FIVE_BLOCKS = {
  '.lg--chrome':        { selector: '.lg--chrome {', rung: 'md' },
  '.cpill':             { selector: '.cpill {', rung: 'sm' },
  '.lg--overlay, .pop': { selector: '.lg--overlay,\n.pop {', rung: 'md' },
  '.lg--frame.lg--hero':{ selector: '.lg--frame.lg--hero {', rung: 'sm' },
};

// ═══════════════════════════════════════════════════════════════════════════
// 1 — three rungs declared, each supplying the five terms
// ═══════════════════════════════════════════════════════════════════════════

// 2026-09-24 optimize-16 (C3): sm/md shadow+diffuse were declared but never
// consumed (only .lg--sheet reads a rung shadow), so they were removed. sm/md
// carry the three geometry terms; lg carries all five.
test('U5.5: three named rungs — sm/md declare the geometry terms, lg all five', () => {
  const css = glassCss();
  for (const tier of ['sm', 'md', 'lg']) {
    const props = tier === 'lg'
      ? ['thickness', 'refract', 'bezel', 'shadow', 'diffuse']
      : ['thickness', 'refract', 'bezel'];
    for (const prop of props) {
      const name = `g-tier-${tier}-${prop}`;
      assert.match(css, new RegExp(`--${name}:\\s*[^;]+;`), `--${name} is declared`);
    }
  }
  for (const name of ['g-tier-sm-shadow', 'g-tier-sm-diffuse', 'g-tier-md-shadow', 'g-tier-md-diffuse']) {
    assert.ok(!new RegExp(`--${name}\\b`).test(css), `--${name} stays removed (it had no consumer)`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — no tier block declares a bare --g-thickness/--g-refract/--g-bezel
//     literal; each references a rung token
// ═══════════════════════════════════════════════════════════════════════════

test('U5.5: none of the five tier blocks declare a bare thickness/refract/bezel literal', () => {
  const css = glassCss();
  const blocks = {
    '.lg--chrome':         blockBody(css, '.lg--chrome {'),
    '.cpill':              blockBody(css, '.cpill {'),
    '.lg--overlay, .pop':  blockBody(css, '.lg--overlay,\n.pop {'),
    '.lg--frame.lg--hero': blockBody(css, '.lg--frame.lg--hero {'),
  };
  const bareLiteral = /--g-(thickness|refract|bezel):\s*[\d.]+/;
  for (const [name, body] of Object.entries(blocks)) {
    assert.ok(!bareLiteral.test(stripComments(body)),
      `${name} must not declare a bare --g-thickness/--g-refract/--g-bezel literal; found in: ${body}`);
    for (const prop of ['thickness', 'refract', 'bezel']) {
      assert.match(stripComments(body), new RegExp(`--g-${prop}:\\s*var\\(--g-tier-`),
        `${name} must reference a rung token for --g-${prop}`);
    }
  }
});

test('U5.5: .lg--frame declares no bare --g-bezel/--g-thickness literal and keeps its var()-derived --g-refract', () => {
  const css = glassCss();
  // .lg--frame is a special case: it declares neither --g-bezel nor
  // --g-thickness at all (falls through to the root default, deliberately
  // left alone per the hard rule — see the resolution table below), and its
  // --g-refract is already a var() reference to --g-refract-frame, not a
  // bare literal.
  // The frame and route workbench intentionally share one material rule. Keep
  // this pin on that declaration block rather than matching the later
  // light-mode tint override for `.lg--frame`, which is a different property
  // and would make this assertion inspect the wrong CSS block.
  const body = stripComments(blockBody(css, ':is(.lg--frame, .lg--workbench) {'));
  assert.ok(!/--g-bezel:\s*[\d.]+/.test(body), '.lg--frame declares no bare --g-bezel literal');
  assert.ok(!/--g-thickness:\s*[\d.]+/.test(body), '.lg--frame declares no bare --g-thickness literal');
  assert.match(body, /--g-refract:\s*var\(--g-refract-frame/, '.lg--frame keeps its var()-derived --g-refract');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — monotonic ordering across the rungs
// ═══════════════════════════════════════════════════════════════════════════

// 2026-09-24 optimize-16 (C3): only the lg rung carries a contact-shadow depth
// now; it must stay deeper than the plain .lg dark default (.28) it replaces.
test('U5.5: the lg rung\'s contact shadow is deeper than the base .lg shadow', () => {
  const css = glassCss();
  const lg = rungBlock(css, 'lg', 'shadow');
  assert.ok(lg > 0.28, `expected lg (${lg}) > the .lg dark default .28`);
});

test('U5.5: edge refraction is monotonic non-decreasing — lg >= md >= sm', () => {
  const css = glassCss();
  const sm = rungBlock(css, 'sm', 'refract');
  const md = rungBlock(css, 'md', 'refract');
  const lg = rungBlock(css, 'lg', 'refract');
  assert.ok(lg >= md && md >= sm, `expected lg (${lg}) >= md (${md}) >= sm (${sm})`);
});

test('U5.5: sm bezel is unchanged at 10 (the geometric ceiling for the 38px pill)', () => {
  const css = glassCss();
  assert.equal(rungBlock(css, 'sm', 'bezel'), 10);
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — --g-refract never carries a px unit anywhere (C-10: multiple of bezel)
// ═══════════════════════════════════════════════════════════════════════════

test('U5.5: --g-refract is never declared with a px unit anywhere in the file', () => {
  const css = stripComments(glassCss());
  const withPx = css.match(/--g-refract(?:-frame)?:\s*[\d.]+px/g) || [];
  assert.equal(withPx.length, 0, `--g-refract must be a bare multiple, never px; found: ${JSON.stringify(withPx)}`);
  // and the rung tokens themselves are bare numbers.
  for (const tier of ['sm', 'md', 'lg']) {
    const raw = rungToken(css, `g-tier-${tier}-refract`);
    assert.ok(!/px/.test(raw), `--g-tier-${tier}-refract (${raw}) must not carry px`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 — --g-blur* is never redefined by any rung
// ═══════════════════════════════════════════════════════════════════════════

test('U5.5: no rung token or new rule redefines --g-blur*', () => {
  const css = glassCss();
  // top-of-file rung :root block only.
  // 2026-09-24 optimize-16 (C3): section headers rewritten without unit IDs; anchor follows the new header.
  const rungStart = css.indexOf('SIZE TIERS');
  const rungRootStart = css.indexOf(':root {', rungStart);
  const rungRootBody = blockBody(css, css.slice(rungRootStart, rungRootStart + 8));
  assert.ok(!/--g-blur/.test(rungRootBody), 'the rung token block does not touch --g-blur*');
  // .lg--sheet, the new consumer.
  const sheetBody = blockBody(css, '.lg--sheet {');
  assert.ok(!/--g-blur/.test(sheetBody), '.lg--sheet does not touch --g-blur*');
});

// ═══════════════════════════════════════════════════════════════════════════
// 6 — --g-a*/--glass-floor untouched; the +.40 overlay clamp byte-identical
// ═══════════════════════════════════════════════════════════════════════════

// SUPERSEDED (UNIT S5, OWNER RULING 10.6e, 2026-08-27) — "Drop downs like
// this should defract the text behind it rather than being clear because it
// makes it hard to read. should be opaque." The bare `+ .40` literal this
// test used to pin clamped to 100% in LIGHT (floor .72 + .40 = 1.12) but only
// .95 in DARK (floor .55 + .40) — a five-point crack the pre-ruling pin never
// caught because it only checked the LITERAL was unchanged, not what it
// resolved to. 10.6e replaces the literal with a shared --g-overlay-a-lift
// token (.50) so the SAME clamp reaches 100% in both themes; see
// tests/s5-overlay-opacity-and-group-headings.test.js for the full pin
// (token declaration, all six plate/beak consumers, and the worst-case
// opacity arithmetic). This test now pins the NEW formula byte-identical
// instead, so it still catches an unannounced drift — just not back to the
// literal 10.6e deliberately retired.
test('U5.5 (superseded by 10.6e): the overlay plate lift now reads the shared --g-overlay-a-lift token, not a bare literal', () => {
  const css = glassCss();
  assert.match(css,
    /background: color-mix\(in oklab,\s*\n\s*var\(--sf-overlay\) calc\(clamp\(0%, \(var\(--g-a\) \+ var\(--g-overlay-a-lift\)\) \* 100%, 100%\)\), transparent\);/,
    'the .lg--overlay/.pop plate lift clamp must read --g-overlay-a-lift (10.6e)');
});

test('U5.5: no rung token or new rule declares --g-a/--g-a-chrome/--g-a-frame/--glass-floor', () => {
  const css = glassCss();
  // 2026-09-24 optimize-16 (C3): section headers rewritten without unit IDs; anchor follows the new header.
  const rungStart = css.indexOf('SIZE TIERS');
  const rungRootStart = css.indexOf(':root {', rungStart);
  const rungRootBody = blockBody(css, css.slice(rungRootStart, rungRootStart + 8));
  const sheetBody = blockBody(css, '.lg--sheet {');
  for (const body of [rungRootBody, sheetBody]) {
    assert.ok(!/--g-a(-chrome|-frame)?:/.test(stripComments(body)), 'no --g-a*/--glass-floor literal assignment');
    assert.ok(!/--glass-floor:/.test(stripComments(body)), 'no --glass-floor literal assignment');
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 7 — .lg--sheet (the lg rung) is declared though unconsumed
// ═══════════════════════════════════════════════════════════════════════════

test('U5.5: .lg--sheet is declared, consumes the lg rung, and is constructed ONLY by U5.9\'s three transient surfaces', () => {
  const css = glassCss();
  const body = stripComments(blockBody(css, '.lg--sheet {'));
  assert.match(body, /--g-refract:\s*var\(--g-tier-lg-refract\)/);
  assert.match(body, /--g-bezel:\s*var\(--g-tier-lg-bezel\)/);
  assert.match(body, /--g-thickness:\s*var\(--g-tier-lg-thickness\)/);
  assert.match(body, /--g-shadow:\s*var\(--g-tier-lg-shadow\)/);
  assert.match(body, /var\(--g-tier-lg-diffuse\)/, 'the diffuse term is consumed in the contact shadow');

  // THE CONSUMER SET IS CLOSED. This assertion read:
  //     assert.ok(!hit, `.lg--sheet must not be constructed by any renderer JS
  //                      yet; found in ${hit}`);
  // — the "declared, unconsumed" half of U5.5, which named U5.9 as the unit
  // that would retire it (see the rung's own comment in 96-glass.css). U5.9
  // has: the rung now has exactly three consumers, and the pin becomes an
  // allow-list rather than a ban. It is not weakened — a fourth surface
  // quietly adopting the lg rung still fails here, which is the property that
  // actually mattered, and the rung's five terms above are unchanged.
  const glob = require('fs');
  const walk = (dir, out = []) => {
    for (const entry of glob.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p, out);
      else if (/\.(js|mjs)$/.test(entry.name)) out.push(p);
    }
    return out;
  };
  const ALLOWED = [
    'layout/activity-panel.js',      // the Activity panel (F-42)
    'components/command-palette.js', // the ⌘K palette + the `?` sheet (F-43)
    'app.js',                        // the shared render-loop wiring (U5.9)
    // A READER, not a constructor: the area budget sorts nodes into the chrome
    // and transient planes by this class (TRANSIENT_CLASS, U5.9's scoped
    // budget change). It adds the class to nothing.
    'components/glass.js',
  ];
  const jsFiles = walk(R('.'));
  const hits = jsFiles
    .filter((f) => fs.readFileSync(f, 'utf8').includes('lg--sheet'))
    .map((f) => path.relative(R('.'), f).split(path.sep).join('/'))
    .sort();
  const unexpected = hits.filter((f) => !ALLOWED.includes(f));
  assert.deepEqual(unexpected, [], `.lg--sheet may only be constructed by U5.9's transient family; found in ${unexpected.join(', ')}`);
  assert.ok(hits.includes('layout/activity-panel.js') && hits.includes('components/command-palette.js'),
    'the rung is genuinely consumed — both emitters construct it');
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 — resolution table: the five existing tier classes resolve identically
//     (or a named, justified delta) to pre-unit values
// ═══════════════════════════════════════════════════════════════════════════

// pre-unit literal values, transcribed from the diff this unit lands on top
// of (0a6f1615 + the three committed W5 units).
const PRE_UNIT = {
  '.lg--chrome':         { thickness: 14, refract: 1.75, bezel: 9 },
  '.cpill':              { thickness: 14, refract: 1.85, bezel: 10 },
  '.lg--overlay, .pop':  { thickness: 14, refract: 1.75, bezel: 9 },
  '.lg--frame.lg--hero': { thickness: 14, refract: 1.70, bezel: 10 },
};

// named, justified deltas — every entry here is a DELIBERATE change from
// PRE_UNIT, documented inline at its declaration site in 96-glass.css.
const NAMED_DELTAS = {
  '.lg--chrome':         { refract: 1.90 },
  '.lg--overlay, .pop':  { refract: 1.90 },
  '.lg--frame.lg--hero': { refract: 1.85 },
};

test('U5.5: resolution table — thickness/bezel are byte-identical; refract matches pre-unit or its named delta', () => {
  const css = glassCss();
  const rungOf = { '.lg--chrome': 'md', '.cpill': 'sm', '.lg--overlay, .pop': 'md', '.lg--frame.lg--hero': 'sm' };
  for (const [name, pre] of Object.entries(PRE_UNIT)) {
    const tier = rungOf[name];
    const resolved = {
      thickness: rungBlock(css, tier, 'thickness'),
      refract: rungBlock(css, tier, 'refract'),
      bezel: rungBlock(css, tier, 'bezel'),
    };
    assert.equal(resolved.thickness, pre.thickness, `${name} thickness must be byte-identical (${pre.thickness})`);
    assert.equal(resolved.bezel, pre.bezel, `${name} bezel must be byte-identical (${pre.bezel})`);
    const expectedRefract = (NAMED_DELTAS[name] && NAMED_DELTAS[name].refract) ?? pre.refract;
    assert.equal(resolved.refract, expectedRefract,
      `${name} refract must equal pre-unit (${pre.refract}) or its named delta`);
  }
});

test('U5.5: .lg--frame\'s untouched geometry still resolves through the root defaults (6/12)', () => {
  const base = readRenderer('styles/00-base.css');
  assert.match(base, /--g-bezel:\s*6;/);
  assert.match(base, /--g-thickness:\s*12;/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 9 — glass.js untouched (scope boundary)
// ═══════════════════════════════════════════════════════════════════════════

test('U5.5: components/glass.js still writes --g-thick-k as the constant 1 (out of this unit\'s scope)', () => {
  const src = readRenderer('components/glass.js');
  assert.match(src, /setProperty\('--g-thick-k',\s*'1'\)/,
    'glass.js is untouched — --g-thick-k stays inline-pinned at 1 until a future unit reads a tier\'s own k');
});
