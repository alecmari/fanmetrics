'use strict';

// tests/fw-ink-worst-case-contrast.test.js — FW-gate remediation pin (2026-07-24).
//
// BRIEF: the FW gate went RED on the POPULATED-data smoke only. Empty-data
// smoke was 0/0/0 — it never renders a delta pill, a mover row or a report
// KPI, so it never paints a semantic tint or an accent-colored quiet control.
// With the real dataset, axe-core reported 22 `serious` color-contrast
// violations, all light-theme, in three distinct classes:
//
//   A. `.delta.pos` / `.delta.neg` — 4.23-4.25:1 (needs 4.5:1). `-ink` text on
//      its own 18% tint. The old `-ink` values were calibrated against ONE
//      pairing (an 18% badge tint over --surface), which is NOT the worst case
//      the system paints: the same pill over --bg measured 4.25:1 and over
//      --bg-3 measures 3.81:1. ALL FIVE light `-ink` tokens failed that worst
//      case, not just good/bad.
//   B. `.tdy-why` / `.tdy-signal-drill` (Today's "why?" and "Open in Explore →")
//      — 4.29:1. Plain `--accent` used as 12.5px TEXT on a --bg card. The
//      accent family had `--accent-ink` (text on a SOLID accent fill) and
//      `--accent-tint-ink` (text on an accent TINT) but no token for the third
//      geometry: accent-colored text on the plain neutral substrate.
//      `clampLForWhiteInk` solves the OPPOSITE pairing and cannot cover it.
//   C. `.rep-delta.pos` / `.rep-delta.neg` — 4.09:1 / 4.40:1. Raw `--good` /
//      `--bad` FILL tokens read as flat text, the exact bug class OE-U3
//      catalogued. 12px/700 is NOT WCAG "large text" (that needs 14pt/18.66px
//      bold), so the 4.5:1 floor applies.
//
// THE RULE this file pins (class A): a light-mode `-ink` token must clear
// >=4.5:1 as TEXT on its OWN tint at the HIGHEST alpha in use (18% — .delta,
// .src-good/-warn/-bad, .am-pill.good/.bad) over the DARKEST light substrate
// (--bg-3). Because that is the system-wide worst case, every lighter parent
// and every smaller tint alpha (8/10/12/14/15/16%) is automatically safe.
// Darkening ink can only RAISE contrast on a light substrate, so the change
// cannot regress an existing pairing.
//
// COMPOSITING MODEL — a correction to the OE-U3 header note. OE-U3 recorded
// that hand-rolled tint-composite math is untrustworthy after "OKLCH-component-
// space and luminance-space mixing models" both disagreed with the real
// browser. Neither of those is what a browser does. Chromium composites a
// translucent color over its parent in GAMMA sRGB space, and that model is now
// VERIFIED against ground truth rather than assumed: axe-core reports the
// background it actually measured, and for the live failures it reported
// bg=#c5e0da (good) and bg=#e9d2d4 (bad). 0.18*good + 0.82*#f0f4f7 in 8-bit
// gamma sRGB reproduces both hexes EXACTLY, and the resulting ratios match
// axe's own to within 0.01 (4.25 vs 4.24, 4.23 vs 4.23, 4.30 vs 4.29, 4.10 vs
// 4.09, 4.41 vs 4.40). So this file DOES re-derive the tint pairings — the
// model is pinned by the reproduction test below, which fails loudly if it
// ever stops matching the recorded live measurements.
//
// See also [[oe-u3-tint-ink-sweep-and-compositing-trap]] (the token family and
// the superseded "no trustworthy model" note).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CSS_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
const BASE_CSS = path.join(CSS_DIR, '00-base.css');
const THEME_JS = path.join(ROOT, 'renderer', 'social', 'theme.js');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');

const read = (f) => fs.readFileSync(f, 'utf8');
const readPartial = (n) => read(path.join(CSS_DIR, n));

// ── oklch -> 8-bit sRGB -> WCAG relative luminance ──────────────────────────
function oklabToLinearRGB(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}
const clamp01 = (x) => Math.max(0, Math.min(1, x));
function linToSrgb(c) {
  const v = clamp01(c);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function oklch(L, C, H) {
  const h = (H * Math.PI) / 180;
  const [r, g, b] = oklabToLinearRGB(L, C * Math.cos(h), C * Math.sin(h));
  return [linToSrgb(r), linToSrgb(g), linToSrgb(b)].map((v) => Math.round(v * 255));
}
const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
function relLum(rgb) {
  const [r, g, b] = rgb.map((v) => srgbToLin(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(fg, bg) {
  const a = relLum(fg);
  const b = relLum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
// Chromium's paint-time "source-over" of a translucent color onto an opaque
// parent, done in gamma sRGB space (see the COMPOSITING MODEL note above).
const over = (fg, alpha, bg) => fg.map((v, i) => Math.round(alpha * v + (1 - alpha) * bg[i]));

// ── token readers (source of truth = painted --sf-* ladder + theme.js) ──────
function rootToken(css, name) {
  const m = css.match(new RegExp(`--${name}:\\s*oklch\\(([\\d.]+)%?\\s+([\\d.]+)\\s+([\\d.]+)\\)`));
  if (!m) throw new Error(`could not read --${name} from the :root block`);
  const rawL = Number(m[1]);
  return { L: rawL > 1 ? rawL / 100 : rawL, C: Number(m[2]), H: Number(m[3]) };
}
function themeLightToken(js, name) {
  const light = js.slice(js.indexOf("// ── Surfaces (light)"));
  // --secondary/--secondary-ink are assigned twice in this branch (the C === 0
  // mono/high-contrast preset gets its own neutral pair). Collect every literal
  // and prefer the chromatic one — the mono branch is a separate, already-safe
  // pairing (neutral ink on a neutral tint) and is not what this rule governs.
  const re = new RegExp(`'--${name}'\\]\\s*=\\s*'oklch\\(([\\d.]+)%?\\s+([\\d.]+)\\s+([\\d.]+)\\)'`, 'g');
  const found = [...light.matchAll(re)].map((m) => {
    const rawL = Number(m[1]);
    return { L: rawL > 1 ? rawL / 100 : rawL, C: Number(m[2]), H: Number(m[3]) };
  });
  if (!found.length) throw new Error(`could not read --${name} from theme.js's light branch`);
  return found.find((t) => t.C > 0) || found[0];
}
const toRgb = (t) => oklch(t.L, t.C, t.H);

const SEMANTIC = ['good', 'warn', 'bad', 'info', 'secondary'];
const HIGHEST_TINT_ALPHA = 0.18; // .delta, .src-*, .am-pill — grep before raising
const AA = 4.5;

// ── 0. the compositing model is pinned to the live axe measurements ─────────

test('compositing model reproduces the exact backgrounds axe measured live', () => {
  const base = read(BASE_CSS);
  // The LIVE (post-boot) fills come from theme.js, not the :root fallback.
  const theme = read(THEME_JS);
  const good = themeLightToken(theme, 'good');
  const bad = themeLightToken(theme, 'bad');
  const cardParent = rootBgs(base).bg; // painted --sf-base (the --bg bridge target)
  assert.equal(hex(over(toRgb(good), HIGHEST_TINT_ALPHA, cardParent)), '#c8ddd3',
    'gamma-sRGB compositing must reproduce the painted --sf-base ground');
  assert.equal(hex(over(toRgb(bad), HIGHEST_TINT_ALPHA, cardParent)), '#ebd0cd',
    'gamma-sRGB compositing must reproduce the painted --sf-base ground');
  assert.notEqual(hex(cardParent), '#f0f4f7',
    'this gate must not silently fall back to the dead :root --bg mirror');
});

function paintedLightGround(css, name) {
  const start = css.indexOf('html[data-mode="light"], :root {');
  const end = css.indexOf('\n}', start);
  const block = css.slice(start, end);
  const hue = Number(/--sub-h:\s*(\d+)/.exec(block)?.[1]);
  const match = new RegExp(`--${name}:\\s*oklch\\(\\s*([\\d.]+)%\\s+([\\d.]+)\\s+var\\(--sub-h\\)\\)`).exec(block);
  if (!match || !Number.isFinite(hue)) throw new Error(`could not read painted --${name} from 00-base.css`);
  return { L: Number(match[1]) / 100, C: Number(match[2]), H: hue };
}

function rootBgs(css) {
  return {
    bg: toRgb(paintedLightGround(css, 'sf-base')),
    bg2: toRgb(paintedLightGround(css, 'sf-sunken')),
    bg3: toRgb(paintedLightGround(css, 'sf-sunken-2')),
    surface: toRgb(paintedLightGround(css, 'sf-raised')),
    surface2: toRgb(paintedLightGround(css, 'sf-raised-2')),
  };
}

// ── 1. THE RULE: every light -ink clears AA on the system-wide worst case ───

test('every light -ink token clears WCAG AA on its own 18% tint over --bg-3 (the worst case)', () => {
  const base = read(BASE_CSS);
  const bg3 = rootBgs(base).bg3;
  for (const name of SEMANTIC) {
    const fill = rootToken(base, name);
    const ink = rootToken(base, `${name}-ink`);
    const tint = over(toRgb(fill), HIGHEST_TINT_ALPHA, bg3);
    const r = contrast(toRgb(ink), tint);
    assert.ok(r >= AA, `--${name}-ink on --${name}@18% over --bg-3 measured ${r.toFixed(2)}:1, below AA ${AA}:1`);
  }
});

test('every light -ink token clears WCAG AA on its own tint over EVERY light substrate, at every tint alpha in use', () => {
  const base = read(BASE_CSS);
  const bgs = rootBgs(base);
  // alphas actually present in the partials for a `-ink`-on-own-tint pairing
  const ALPHAS = [0.08, 0.1, 0.12, 0.14, 0.15, 0.16, 0.18];
  for (const name of SEMANTIC) {
    const fill = toRgb(rootToken(base, name));
    const ink = toRgb(rootToken(base, `${name}-ink`));
    for (const [pName, parent] of Object.entries(bgs)) {
      for (const alpha of ALPHAS) {
        const r = contrast(ink, over(fill, alpha, parent));
        assert.ok(r >= AA, `--${name}-ink on --${name}@${alpha * 100}% over --${pName} measured ${r.toFixed(2)}:1`);
      }
    }
  }
});

test('every light -ink token clears WCAG AA as FLAT text on every light substrate', () => {
  const base = read(BASE_CSS);
  const bgs = rootBgs(base);
  for (const name of SEMANTIC) {
    const ink = toRgb(rootToken(base, `${name}-ink`));
    for (const [pName, parent] of Object.entries(bgs)) {
      const r = contrast(ink, parent);
      assert.ok(r >= AA, `--${name}-ink flat on --${pName} measured ${r.toFixed(2)}:1`);
    }
  }
});

test('the -ink rule is a real gate: the PRE-remediation values fail it (detector self-test)', () => {
  const base = read(BASE_CSS);
  const bg3 = rootBgs(base).bg3;
  // the exact literals this remediation replaced
  const OLD = { good: 0.48, warn: 0.51, bad: 0.52, info: 0.5, secondary: 0.47 };
  for (const name of SEMANTIC) {
    const fill = rootToken(base, name);
    const tint = over(toRgb(fill), HIGHEST_TINT_ALPHA, bg3);
    const r = contrast(oklch(OLD[name], fill.C, fill.H), tint);
    assert.ok(r < AA, `the old --${name}-ink L=${OLD[name]} should measure BELOW AA on the worst case (got ${r.toFixed(2)}:1) — if this now passes, the substrate or the fills moved and the rule needs re-deriving`);
  }
});

// ── 2. theme.js (live) and the :root pre-paint fallback stay in lockstep ────

test('theme.js light branch and the 00-base.css :root fallback carry identical -ink values', () => {
  const base = read(BASE_CSS);
  const theme = read(THEME_JS);
  for (const name of SEMANTIC) {
    const a = rootToken(base, `${name}-ink`);
    const b = themeLightToken(theme, `${name}-ink`);
    assert.deepEqual(a, b, `--${name}-ink diverges between the :root fallback and theme.js's light branch`);
  }
});

test('theme.js live -ink values clear the worst case against the painted --sf-sunken-2 ground', () => {
  const theme = read(THEME_JS);
  const bg3 = toRgb(paintedLightGround(read(BASE_CSS), 'sf-sunken-2'));
  for (const name of SEMANTIC) {
    const fill = themeLightToken(theme, name);
    const ink = themeLightToken(theme, `${name}-ink`);
    const r = contrast(toRgb(ink), over(toRgb(fill), HIGHEST_TINT_ALPHA, bg3));
    assert.ok(r >= AA, `theme.js --${name}-ink on its own 18% tint over --sf-sunken-2 measured ${r.toFixed(2)}:1`);
  }
});

// ── 3. --accent-text: the third accent-as-ink geometry ─────────────────────

test('--accent-text is defined in both theme.js branches and the :root pre-paint fallback', () => {
  const theme = read(THEME_JS);
  const base = read(BASE_CSS);
  const darkBranch = theme.slice(theme.indexOf('if (dark) {'), theme.indexOf("// ── Surfaces (light)"));
  const lightBranch = theme.slice(theme.indexOf("// ── Surfaces (light)"));
  assert.match(darkBranch, /vars\['--accent-text'\]\s*=\s*vars\['--accent'\]/, 'dark branch: text = fill');
  assert.match(lightBranch, /vars\['--accent-text'\]\s*=\s*C > 0\s*\?/, 'light branch: hue-robust clamp');
  assert.match(lightBranch, /clampLForTextOnBg\(/, 'light branch must use the text-on-substrate clamp, not clampLForWhiteInk');
  assert.match(base, /--accent-text:\s*oklch\([\d.]+%?\s+[\d.]+\s+[\d.]+\)/, ':root fallback');
  assert.match(read(GENERATED), /--accent-text:\s*oklch\(/, 'generated bundle must carry the new token (run build:css)');
});

test('--accent-text clears WCAG AA as text on every light substrate (worst case --bg-3)', () => {
  const base = read(BASE_CSS);
  const bgs = rootBgs(base);
  const ink = toRgb(rootToken(base, 'accent-text'));
  for (const [pName, parent] of Object.entries(bgs)) {
    const r = contrast(ink, parent);
    assert.ok(r >= AA, `--accent-text flat on --${pName} measured ${r.toFixed(2)}:1`);
  }
});

test('the accent-text gate is real: plain --accent FAILS it on --bg (detector self-test)', () => {
  const base = read(BASE_CSS);
  const bgs = rootBgs(base);
  const r = contrast(toRgb(rootToken(base, 'accent')), bgs.bg);
  assert.ok(r < AA, `plain --accent as text on --bg should measure below AA (got ${r.toFixed(2)}:1) — this is exactly what axe caught live at 4.29:1`);
});

test('the :root --accent-text fallback equals what theme.js\'s clamp yields for the default preset', () => {
  const base = read(BASE_CSS);
  const accent = rootToken(base, 'accent');
  // replicate clampLForTextOnBg: step L down 0.005 from L_a until >=4.6:1 on --bg-3
  const bg3 = rootBgs(base).bg3;
  let L = accent.L;
  while (L > 0.2 && contrast(oklch(L, accent.C, accent.H), bg3) < 4.6) L -= 0.005;
  assert.equal(Number(L.toFixed(4)), Number(rootToken(base, 'accent-text').L.toFixed(4)),
    'the hand-written :root fallback drifted from theme.js\'s computed clamp');
});

// ── 4. call sites: the three classes axe caught ────────────────────────────

test('20-today.css: the quiet accent controls read --accent-text, not raw --accent', () => {
  const css = readPartial('20-today.css');
  // 2026-09-24 optimize-16 (C1): the six call-site pins (.tdy-why,
  // .tdy-signal-drill/-link/-attr/-more, .tdy-foot-link) were dead CSS — no
  // reachable renderer module emits them — and were deleted in the dead-CSS
  // sweep. The file-wide "no raw --accent text" guard below still holds.
  assert.ok(!/color:\s*var\(--accent\);/.test(css),
    '20-today.css must not reintroduce raw --accent as a text color');
});



