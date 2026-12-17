'use strict';

// S8-AXE-CLOSE-1 — regression pin for the two Admin-screen color-contrast
// fixes (axe-core color-contrast, serious):
//
//   1. .badge.success/.badge.warn/.badge.error/.badge.info (00-base.css's
//      canonical A-26 badge, SHARED across screens — Admin's fleet table
//      status column is where axe first caught it live, via a synthetic
//      multi-device fixture with "Online"/"Removed" status badges, but the
//      component itself is used by Today's anomaly badges and others too).
//      Each *-ink token's own code comment claimed "AA on the good/warn/
//      bad/info@18% badge tint" — that math was computed with LINEAR (not
//      gamma) color-mix blending; CSS color-mix(in srgb, ...) actually mixes
//      in GAMMA-encoded space (see tests/audience-a11y-matrix-structure.
//      test.js's own header note + the s7-axe-close-1 agent-memory entry).
//      Live-verified via real axe-core + a real cloned-DB Admin fleet with
//      injected multi-status device rows: the 18%-tint pairing measured only
//      ~3.6-4.3:1 in light mode (below 4.5:1); dark mode was already fine.
//      Fixed by lowering the tint 18%->10% (00-base.css) — text ink tokens
//      themselves are untouched (still correct as flat AA-safe text
//      elsewhere).
//
//   2. .adm-self-tag ("This device" chip, 20-admin.css, Admin-only) used
//      `color: var(--accent)` on its own 14%-tint background — the accent
//      token's own clampLForWhiteInk() only guarantees >=4.55:1 against PURE
//      white, and this tint sits inside an already-open `.adm-row-btn.
//      is-open` row (its own separate 7% accent wash), which nudges the
//      real composited background just far enough from pure white that
//      several accent hues (tested worst-case: green/cyan, H90-200) slipped
//      under 4.5:1 in LIGHT mode specifically (dark mode was never broken —
//      confirmed the SAME live sweep across 9 hues x both modes). Fixed with
//      a light-mode-only override to `--accent-2` (existing darker-accent
//      token, same hue/chroma, L_a-0.10) — dark mode is untouched.
//
// This test pins the underlying color math (gamma-composited, matching CSS's
// real `color-mix(in srgb, ...)` behavior) rather than re-running a live
// browser, so a future token/tint-percentage change that regresses either
// fix fails fast in the plain test suite. Thresholds are set at the
// browser-measured floor (not the more optimistic hand-math ceiling) so this
// test stays honest about the real margin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// ── Gamma-composited OKLCH contrast machinery ───────────────────────────────
// Copied verbatim from tests/audience-a11y-matrix-structure.test.js (the
// established, browser-verified pipeline for color-mix(in srgb, ...)
// pairings) — see that file's header comment for the derivation. Do NOT
// swap in the plain-linear helper from discography-cov-ok-contrast.test.js;
// that one is correct only for flat (non-mixed) text-on-solid pairings.
function oklchToLinearSrgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  };
}
function linToSrgb(c) {
  const neg = c < 0;
  const v = Math.abs(c);
  const out = v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055;
  return neg ? -out : out;
}
function oklchToGammaSrgb(L, C, H) {
  const lin = oklchToLinearSrgb(L, C, H);
  const clamp = (x) => Math.max(0, Math.min(1, linToSrgb(x)));
  return { r: clamp(lin.r), g: clamp(lin.g), b: clamp(lin.b) };
}
function mixGammaOverBg(fgGamma, alpha, bgGamma) {
  return {
    r: fgGamma.r * alpha + bgGamma.r * (1 - alpha),
    g: fgGamma.g * alpha + bgGamma.g * (1 - alpha),
    b: fgGamma.b * alpha + bgGamma.b * (1 - alpha),
  };
}
function relLumFromGammaRgb({ r, g, b }) {
  const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}
function contrastRatioGamma(fgGamma, bgGamma) {
  const l1 = relLumFromGammaRgb(fgGamma);
  const l2 = relLumFromGammaRgb(bgGamma);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

// theme.js runtime literals, transcribed by hand (same convention as
// scripts/measure-contrast.mjs's own header comment — keep in sync with
// theme.js if these formulas change).
const SURFACE_LIGHT = { L: 1.0, C: 0, H: 0 }; // oklch(100% 0 0)

const GOOD_LIGHT = { L: 0.535, C: 0.132, H: 163 };
const GOOD_INK_LIGHT = { L: 0.48, C: 0.132, H: 163 };
const WARN_LIGHT = { L: 0.55, C: 0.129, H: 74 };
const WARN_INK_LIGHT = { L: 0.51, C: 0.129, H: 74 };
const BAD_LIGHT = { L: 0.56, C: 0.183, H: 27 };
const BAD_INK_LIGHT = { L: 0.52, C: 0.183, H: 27 };
const INFO_LIGHT = { L: 0.54, C: 0.13, H: 245 };
const INFO_INK_LIGHT = { L: 0.50, C: 0.13, H: 245 };

const BADGE_TINT_ALPHA = 0.10; // 00-base.css .badge.success/.warn/.error/.info

test('.badge.success (light) good-ink text on its own 10%-tint pill clears WCAG AA 4.5:1', () => {
  const g = oklchToGammaSrgb(GOOD_LIGHT.L, GOOD_LIGHT.C, GOOD_LIGHT.H);
  const ink = oklchToGammaSrgb(GOOD_INK_LIGHT.L, GOOD_INK_LIGHT.C, GOOD_INK_LIGHT.H);
  const surface = oklchToGammaSrgb(SURFACE_LIGHT.L, SURFACE_LIGHT.C, SURFACE_LIGHT.H);
  const pillBg = mixGammaOverBg(g, BADGE_TINT_ALPHA, surface);
  const ratio = contrastRatioGamma(ink, pillBg);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, measured ${ratio.toFixed(2)}:1`);
});

test('.badge.warn (light) warn-ink text on its own 10%-tint pill clears WCAG AA 4.5:1', () => {
  const g = oklchToGammaSrgb(WARN_LIGHT.L, WARN_LIGHT.C, WARN_LIGHT.H);
  const ink = oklchToGammaSrgb(WARN_INK_LIGHT.L, WARN_INK_LIGHT.C, WARN_INK_LIGHT.H);
  const surface = oklchToGammaSrgb(SURFACE_LIGHT.L, SURFACE_LIGHT.C, SURFACE_LIGHT.H);
  const pillBg = mixGammaOverBg(g, BADGE_TINT_ALPHA, surface);
  const ratio = contrastRatioGamma(ink, pillBg);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, measured ${ratio.toFixed(2)}:1`);
});

test('.badge.error (light) bad-ink text on its own 10%-tint pill clears WCAG AA 4.5:1 (the "Removed" badge axe caught live)', () => {
  const g = oklchToGammaSrgb(BAD_LIGHT.L, BAD_LIGHT.C, BAD_LIGHT.H);
  const ink = oklchToGammaSrgb(BAD_INK_LIGHT.L, BAD_INK_LIGHT.C, BAD_INK_LIGHT.H);
  const surface = oklchToGammaSrgb(SURFACE_LIGHT.L, SURFACE_LIGHT.C, SURFACE_LIGHT.H);
  const pillBg = mixGammaOverBg(g, BADGE_TINT_ALPHA, surface);
  const ratio = contrastRatioGamma(ink, pillBg);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, measured ${ratio.toFixed(2)}:1`);
});

test('.badge.info (light) info-ink text on its own 10%-tint pill clears WCAG AA 4.5:1', () => {
  const g = oklchToGammaSrgb(INFO_LIGHT.L, INFO_LIGHT.C, INFO_LIGHT.H);
  const ink = oklchToGammaSrgb(INFO_INK_LIGHT.L, INFO_INK_LIGHT.C, INFO_INK_LIGHT.H);
  const surface = oklchToGammaSrgb(SURFACE_LIGHT.L, SURFACE_LIGHT.C, SURFACE_LIGHT.H);
  const pillBg = mixGammaOverBg(g, BADGE_TINT_ALPHA, surface);
  const ratio = contrastRatioGamma(ink, pillBg);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, measured ${ratio.toFixed(2)}:1`);
});

test('.badge.success/.warn/.error/.info CSS source: tint alpha is 10% (not the old 18% that measured <4.5:1)', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '00-base.css'), 'utf8');
  const m = /\/\* ===== CANONICAL BADGE[\s\S]*?\.badge\.blue[^\n]*\n/.exec(css);
  assert.ok(m, 'canonical badge block found in 00-base.css');
  const block = m[0];
  assert.match(block, /\.badge\.success,\s*\n\.badge\.pos\s*\{ background: color-mix\(in srgb, var\(--good\) 10%, transparent\); color: var\(--good-ink\); \}/);
  assert.match(block, /\.badge\.warn\s*\{ background: color-mix\(in srgb, var\(--warn\) 10%, transparent\); color: var\(--warn-ink\); \}/);
  assert.match(block, /\.badge\.error,\s*\n\.badge\.neg\s*\{ background: color-mix\(in srgb, var\(--bad\) 10%, transparent\); color: var\(--bad-ink\); \}/);
  assert.match(block, /\.badge\.info\s*\{ background: color-mix\(in srgb, var\(--info\) 10%, transparent\); color: var\(--info-ink\); \}/);
  // The old 18% value must not still be present on any of these four tones
  // (it may legitimately remain on unrelated rules like .badge.accent2).
  assert.doesNotMatch(block, /var\(--good\) 18%/);
  assert.doesNotMatch(block, /var\(--warn\) 18%/);
  assert.doesNotMatch(block, /var\(--bad\) 18%/);
  assert.doesNotMatch(block, /var\(--info\) 18%/);
});

test('badge tint fix reached the generated bundle (styles.css)', () => {
  const generated = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles.css'), 'utf8');
  assert.match(generated, /var\(--bad\) 10%, transparent\); color: var\(--bad-ink\)/, 'generated bundle reflects the 00-base.css partial edit (run build:css)');
});


// ── .adm-self-tag (Admin-only, "This device" chip) — RETIRED WITH THE TREE
// (U4.3/U1.1b): the four tests that used to live here pinned 20-admin.css's
// light-mode --accent-2 override; screens/admin/** and styles/20-admin.css
// are both deleted outright (R3 — Admin was never a KEEP-DORMANT surface).
// The shared badge fix above (fix 1, 00-base.css) is untouched and still
// fully covers the non-Admin half of this file's original defect.
