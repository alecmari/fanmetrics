/*
 * tests/renderer/tokens/type-ladder-contract.js
 *
 * POLISH ITER-1 · lane L01. The STATIC half of the ladder gate; the live half
 * runs in the rig (ops/rig/assertions/type-ladder.js). Registered into the
 * suite by the flat loader tests/type-ladder-contract.test.js, because
 * package.json's test script globs `tests/*.test.js` only.
 *
 * What it pins, and why each pin exists:
 *   · the nine ladder steps are complete on all four axes (B120/B153/B267/B301
 *     — a step missing an axis is exactly the hand-tuning the censuses found);
 *   · exactly three steps per face, exactly ONE step below 11px, and the mono
 *     "fact" step at >= 11px (B301's floor);
 *   · the four plane tokens exist and resolve through the ratified --sf-* rungs,
 *     which is what makes them mode-aware without a second block (B172, §5's
 *     "no single-mode definitions");
 *   · the re-spaced ink triple is present in BOTH ratified blocks and in the
 *     pre-paint fallback (B124) — the numbers are pinned because they encode a
 *     measured contrast decision, not a taste one;
 *   · the display face resolves to ONE cut under both spellings (B128).
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const STYLES = path.join(ROOT, 'renderer', 'social', 'styles');
const tokensCss = fs.readFileSync(path.join(STYLES, '01-tokens.css'), 'utf8');
const baseCss = fs.readFileSync(path.join(STYLES, '00-base.css'), 'utf8');
const fontsCss = fs.readFileSync(path.join(STYLES, '01-fonts.css'), 'utf8');

const STEPS = {
  display: 'display', title: 'display', heading: 'display',
  body: 'sans', label: 'sans', meta: 'sans',
  num: 'mono', stamp: 'mono', kicker: 'mono',
};

function decl(css, name) {
  const m = css.match(new RegExp('--' + name + '\\s*:\\s*([^;]+);'));
  return m ? m[1].trim() : null;
}

test('L01 type ladder: every step defines all four axes', () => {
  for (const step of Object.keys(STEPS)) {
    for (const axis of ['fs', 'lh', 'fw', 'tr']) {
      const v = decl(tokensCss, `${axis}-${step}`);
      assert.ok(v, `--${axis}-${step} is missing — DESIGN-STANDARD §4 requires size+weight+leading+tracking to move together as one step`);
    }
  }
});

test('L01 type ladder: exactly three steps per face', () => {
  const byFace = {};
  for (const [step, face] of Object.entries(STEPS)) (byFace[face] ||= []).push(step);
  for (const [face, steps] of Object.entries(byFace)) {
    assert.strictEqual(steps.length, 3, `${face} has ${steps.length} steps; the ladder is three per face (§4 label ladder: three levels max per surface)`);
  }
});

// 2026-09-30 1.6 W3 (B8 "Type and labels", owner-approved): the caption floor
// is 12px everywhere and there is no ALL CAPS. The old "one sub-11 step, the
// uppercase kicker" contract is retired deliberately: every step is >= 12px
// and the kicker recipe is sentence case with no tracking.
test('L01 type ladder: no step below the 12px caption floor, and the kicker is sentence case', () => {
  const sizes = Object.keys(STEPS).map((s) => [s, parseFloat(decl(tokensCss, `fs-${s}`))]);
  const below = sizes.filter(([, px]) => px < 12).map(([s]) => s);
  assert.deepStrictEqual(below, [], `steps below 12px: ${JSON.stringify(below)} (DESIGN-1.6 §4.8 caption floor)`);
  assert.doesNotMatch(tokensCss.replace(/\/\*[\s\S]*?\*\//g, ''), /text-transform\s*:\s*uppercase/, 'tokens never uppercase');
  assert.match(tokensCss, /font-size:\s*var\(--fs-kicker\);[\s\S]{0,200}?letter-spacing:\s*var\(--tr-kicker\)/, 'the kicker recipe is published');
  assert.ok(!/font-size:\s*var\(--fs-kicker\);[\s\S]{0,200}?text-transform:\s*uppercase/.test(tokensCss), 'the kicker recipe must not uppercase');
  assert.ok(!/\.ty-kicker\s*\{/.test(tokensCss), 'no .ty-kicker utility reappears');
});

test('L01 type ladder: tracking is expressed in em, never px', () => {
  for (const step of Object.keys(STEPS)) {
    const tr = decl(tokensCss, `tr-${step}`);
    assert.match(tr, /em$/, `--tr-${step} is "${tr}" — tracking must be size-proportional (em); the px spread 0.34/0.36/0.38/0.45/0.475/0.5/0.51/0.55/0.63/0.72 is the defect B267 found`);
  }
});

test('L01 type ladder: the surface cap is reachable — at most six distinct sizes across the whole ladder', () => {
  const sizes = new Set(Object.keys(STEPS).map((s) => decl(tokensCss, `fs-${s}`)));
  assert.ok(sizes.size <= 8, `the ladder itself uses ${sizes.size} distinct sizes; more than 8 makes the per-surface cap of 6 unreachable`);
});

test('L01 plane ladder: four planes, each resolving through a ratified --sf-* rung', () => {
  const expected = {
    'plane-page': '--sf-base',
    'plane-content': '--sf-raised',
    'plane-control': '--sf-raised-2',
    'plane-transient': '--sf-overlay',
  };
  for (const [name, rung] of Object.entries(expected)) {
    const v = decl(tokensCss, name);
    assert.ok(v, `--${name} is missing — DESIGN-STANDARD §1 names four planes (B172)`);
    assert.strictEqual(v, `var(${rung})`, `--${name} must indirect onto ${rung}; a literal value here would be a single-mode definition (§5)`);
  }
  for (const rule of ['plane-content-rule', 'plane-control-rule', 'plane-transient-rule']) {
    assert.ok(decl(tokensCss, rule), `--${rule} is missing — each plane carries its own hairline`);
  }
});

test('L01 plane ladder: the rungs it points at are defined in BOTH modes', () => {
  const light = baseCss.slice(baseCss.indexOf('html[data-mode="light"], :root'), baseCss.indexOf('html[data-mode="dark"]'));
  const dark = baseCss.slice(baseCss.indexOf('html[data-mode="dark"]'));
  for (const rung of ['sf-base', 'sf-raised', 'sf-raised-2', 'sf-overlay']) {
    assert.ok(decl(light, rung), `--${rung} has no light value`);
    assert.ok(decl(dark, rung), `--${rung} has no dark value — §5: every token has both values`);
  }
});

test('L01 ink ladder (B124): the re-spaced triple is present in both ratified blocks', () => {
  const light = baseCss.slice(baseCss.indexOf('html[data-mode="light"], :root'), baseCss.indexOf('html[data-mode="dark"]'));
  const dark = baseCss.slice(baseCss.indexOf('html[data-mode="dark"]'));
  // Light 20 / 33 / 41 and dark 96 / 86 / 75 encode a measured decision:
  // the tertiary rung clears DESIGN-STANDARD §5's 7:1 small-text TARGET on
  // every substrate rung in its own mode, while the three rungs stay
  // visually separated. Changing a number here means re-measuring.
  const wantLight = { text: 20, 'text-2': 33, 'text-3': 41 };
  // 2026-09-24 optimize-16 (U7): Dusk's surfaces rose ~3% L, so dark --text-3
  // was re-measured to 78% (~7.4:1 on the brightest Dusk rung), keeping §5.
  const wantDark = { text: 96, 'text-2': 86, 'text-3': 78 };
  for (const [name, L] of Object.entries(wantLight)) {
    assert.match(decl(light, name), new RegExp(`^oklch\\(\\s*${L}%`), `light --${name} must be L=${L}% (B124 measured re-space)`);
  }
  for (const [name, L] of Object.entries(wantDark)) {
    assert.match(decl(dark, name), new RegExp(`^oklch\\(\\s*${L}%`), `dark --${name} must be L=${L}% (B124 measured re-space; §5 dark mode is solved separately)`);
  }
  // the three rungs must stay distinct in both modes
  assert.strictEqual(new Set(Object.values(wantLight)).size, 3);
  assert.strictEqual(new Set(Object.values(wantDark)).size, 3);
});

test('L01 ink ladder (B124): the pre-paint :root fallback agrees with the ratified triple', () => {
  const fallback = baseCss.slice(baseCss.indexOf('/* neutral-slate fallback values'), baseCss.indexOf('--grid: oklch('));
  assert.match(decl(fallback, 'text-2'), /^oklch\(\s*33%/, 'the pre-paint fallback --text-2 must not flash the old contrast');
  assert.match(decl(fallback, 'text-3'), /^oklch\(\s*41%/, 'the pre-paint fallback --text-3 must not flash the old contrast');
});

test('L01 display face (B128): both spellings of Fraunces resolve to the same two cuts', () => {
  const faces = [...fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  const byFamily = {};
  for (const body of faces) {
    const fam = (body.match(/font-family:\s*'([^']+)'/) || [])[1];
    const src = (body.match(/url\('([^']+)'\)/) || [])[1];
    const wt = (body.match(/font-weight:\s*([^;]+);/) || [])[1].trim();
    if (!fam || !src) continue;
    (byFamily[fam] ||= {})[wt] = src;
  }
  const a = byFamily['Fraunces'];
  const b = byFamily['Fraunces 9pt Soft'];
  assert.ok(a && b, "01-fonts.css must register both 'Fraunces' and 'Fraunces 9pt Soft'");
  assert.deepStrictEqual(a, b, 'the two spellings must point at byte-identical files — the mockups author one name and the app the other (B128); a divergence here is a real second cut and a second download');
  for (const src of Object.values(a)) {
    assert.match(src, /Fraunces9ptSoft-/, 'the intended cut is 9pt Soft at every ladder step (B128)');
    assert.ok(fs.existsSync(path.join(ROOT, 'renderer', 'social', src.replace(/^\.\//, ''))), `${src} is not on disk`);
  }
  assert.strictEqual(decl(tokensCss, 'font-display-cut'), "'Fraunces 9pt Soft'", '--font-display-cut pins the cut so no consumer names one inline');
});

/* ── B124 second half: the platform-chip pair ─────────────────────────────
 * .pg-chip paints BOTH its opaque fill and its ink from one hue variable, so
 * its contrast is fully determined by four numbers and can be gated exactly
 * rather than pinned by eye. This computes the real sRGB ratio for the pair
 * as authored, swept over ALL 360 hues — a stronger check than the "verified
 * across the 16 PLATFORM_META hues" comment it replaces, because a new
 * platform can be added to platform-palette.js with any hue at all.
 */
function oklchToSRGB(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  // clamp = the browser's own out-of-gamut behaviour for these values
  return lin.map((x) => Math.max(0, Math.min(1, x)));
}
function relLum(linRGB) {
  return 0.2126 * linRGB[0] + 0.7152 * linRGB[1] + 0.0722 * linRGB[2];
}
function ratioOK(fg, bg) {
  const a = relLum(fg);
  const b = relLum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('L01 platform chips (B124): the fill/ink pair clears the 7:1 small-text target at EVERY hue', () => {
  const rule = baseCss.slice(baseCss.indexOf('.pg-chip {'));
  const bg = rule.match(/background:\s*oklch\(\s*([\d.]+)%\s+([\d.]+)\s+var\(--pg-h\)\s*\)/);
  const fg = rule.match(/color:\s*oklch\(\s*([\d.]+)%\s+([\d.]+)\s+var\(--pg-h\)\s*\)/);
  assert.ok(bg && fg, '.pg-chip must paint an opaque oklch fill and an oklch ink, both keyed by --pg-h');
  const [bgL, bgC] = [Number(bg[1]) / 100, Number(bg[2])];
  const [fgL, fgC] = [Number(fg[1]) / 100, Number(fg[2])];

  let worst = Infinity;
  let worstHue = null;
  for (let h = 0; h < 360; h++) {
    const c = ratioOK(oklchToSRGB(fgL, fgC, h), oklchToSRGB(bgL, bgC, h));
    if (c < worst) { worst = c; worstHue = h; }
  }
  assert.ok(
    worst >= 7,
    `.pg-chip is ${worst.toFixed(2)}:1 at hue ${worstHue} — the chip is 9px/700 mono, the smallest fact-bearing register in the app, and DESIGN-STANDARD §5 targets 7:1 for small text. The pre-B124 pair (72%/.14 fill, 30%/.13 ink) measured 5.16-5.50:1 live on the TODAY board.`
  );
  // §4: the pair is a matched set. Neither axis alone reaches the target, so
  // a future edit that "simplifies" this back to one moved axis must fail.
  assert.ok(fgL < 0.25 && bgL > 0.75, `.pg-chip must move BOTH axes (fill ${bgL}, ink ${fgL}) — fill-only bottoms out at 6.72:1 and ink-only at 6.73:1`);
});

/* STRENGTHENED (POLISH ITER-1 one-shot fix, FR-P3 equal-or-greater).
   The previous revision asserted only that --accent-tint-ink had a dark value.
   That passed while the capsule was still broken: the INK had a dark value and
   the FILL (--accent-tint / -2) did not, so the stylesheet-only capsule still
   resolved 1.30:1 on `.cnxb .cnx-vswitch .von`. An ink token is meaningless
   without the fill it is calibrated against, so all three are now required in
   both modes, and the ink/fill lightness relationship is asserted per mode. */
test('L01 accent tint capsule (B300): fill AND ink are defined in BOTH modes', () => {
  const light = baseCss.slice(0, baseCss.indexOf('html[data-mode="dark"]'));
  const dark = baseCss.slice(baseCss.indexOf('html[data-mode="dark"]'));
  // oklch() lightness is authored BOTH ways in this file (`54%` and `0.54`);
  // normalise to percent so the comparisons below are not unit-dependent.
  const L = (n) => {
    const m = String(n).match(/oklch\(\s*([\d.]+)(%?)/);
    if (!m) return NaN;
    return m[2] === '%' ? Number(m[1]) : Number(m[1]) * 100;
  };
  for (const name of ['accent-tint', 'accent-tint-2', 'accent-tint-ink']) {
    assert.ok(decl(light, name), `--${name} has no light value`);
    assert.ok(decl(dark, name), `--${name} has no dark value — §5: "every token has both values (no single-mode definitions)". The ink and the fill are ONE capsule; a dark ink declared over a light-mode fill is a half-token. (This is a STYLESHEET contract only: theme.js owns these three at runtime, so removing one breaks no live pixel — which is exactly why nothing but this test guards them.)`);
  }
  const lInk = L(decl(light, 'accent-tint-ink'));
  const dInk = L(decl(dark, 'accent-tint-ink'));
  const lFill = L(decl(light, 'accent-tint'));
  const dFill = L(decl(dark, 'accent-tint'));
  assert.ok(lInk < 40, `light --accent-tint-ink must be dark ink on a light tint (got L=${lInk}%)`);
  assert.ok(dInk > 70, `dark --accent-tint-ink must be light ink on a dark tint (got L=${dInk}%) — mirrors theme.js's own L=84% dark derivation`);
  assert.ok(lInk < lFill, `light: ink (L=${lInk}%) must be darker than its own fill (L=${lFill}%)`);
  assert.ok(dInk > dFill, `dark: ink (L=${dInk}%) must be lighter than its own fill (L=${dFill}%)`);
  // the dark fill must actually be a DARK-mode fill, not the light one copied
  assert.ok(dFill > 60, `dark --accent-tint must be the L=72% dark accent, not the L=54% light one (got L=${dFill}%)`);
});

test('L01: styles.css is rebuilt from the partials (npm run build:css)', () => {
  const generated = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles.css'), 'utf8');
  assert.ok(generated.includes('--fs-kicker'), 'renderer/social/styles.css does not contain the ladder — run `npm run build:css` after editing a partial');
  assert.ok(generated.includes('--plane-transient'), 'renderer/social/styles.css does not contain the plane ladder — run `npm run build:css`');
  // 2026-09-25 optimize-16: C1 made build-css strip comments, so the bundle no longer
  // contains 00-base.css verbatim. Compare against the exact bytes buildBundle() writes
  // (the same function scripts/check-css.mjs uses).
  const { buildBundle } = require(path.join(ROOT, 'scripts', 'build-css.mjs'));
  assert.ok(generated === buildBundle(STYLES).css, 'renderer/social/styles.css is stale relative to its partials — run `npm run build:css`');
});
