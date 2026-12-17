'use strict';

// S8-AXE-CLOSE-2 — regression pins for the 3 color-contrast fixes found on
// the qa-profile-clone (real-data, custom-hue) axe re-verify round that the
// canonical empty-profile smoke gate cannot see (each bug needs real DB rows
// or a non-default accent hue to render at all):
//
//   1. .nav-item.active (05-signal.css) — --accent-2 as text on the 12%
//      accent-tint nav background is NOT hue-robust in dark mode (the SAME
//      trap 00-base.css's .chip.on/.chip.active comments already documented:
//      fails 4.5:1 for the red/magenta half of the wheel, e.g. hue 312
//      measures ~4.20:1). .nav-item.active never got the matching
//      html[data-mode="dark"] branch those two siblings already have. Live
//      axe against a real custom-hue(312) profile caught 10 hits (one per
//      nav item) in dark mode only. Fixed with the identical dark-mode
//      override: plain --accent instead of --accent-2.
//
//   2. .vs-typical-badge.pos/.neg (20-posts.css, Content screen's post rows)
//      — the 14%-oklch-vs-bg2 tint measured 4.43:1 in light mode against
//      real post data (fails AA 4.5:1 by a hair); a no-artist/empty-profile
//      smoke run never renders a real vs-typical badge, so this was
//      invisible to the canonical gate. Fixed by dropping the tint to 10%,
//      matching the shared .badge.pos/.badge.neg fix from S8-AXE-CLOSE-1.
//
//   3. .avatar-chip (00-base.css, A-18 — shared by workspace.js's exposed
//      .mem-avatar AND components/ui.js's aria-hidden decorative avatar())
//      — the original oklch(62% 0.12 H) bg / oklch(96% 0.03 H) text pairing
//      failed WCAG AA at EVERY hue on the wheel (live-swept 0-345 in 15deg
//      steps: worst 3.04:1 at hue 195, best only 3.41:1 at hue 330) — a
//      component-wide bug, only axe-visible where the chip renders with an
//      accessible name (workspace.js's Artists-roster row, initials as real
//      text content — components/ui.js's avatar() is aria-hidden and exempt,
//      which is why this had never been caught). Fixed by darkening the
//      background 62%->46% L (text 96%->97% L) — swept 0-345 again at the
//      new values: worst 5.85:1 (hue 195), clears AA across the entire wheel.
//
// This test pins the underlying color math (matching CSS's real
// `color-mix(in oklch, ...)` component-wise interpolation, and CSS's own
// oklch() constructor) rather than re-running a live browser, so a future
// token/tint-percentage change that regresses any of the 3 fixes fails fast
// in the plain test suite.

const test = require('node:test');
const assert = require('node:assert/strict');

// ── OKLCH -> gamma sRGB (copied verbatim from tests/admin-badge-contrast.test.js
// / tests/audience-a11y-matrix-structure.test.js's shared, browser-verified
// pipeline — do NOT swap in a plain-linear helper). ──────────────────────────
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

// ── CSS color-mix(in oklch, A p%, B (100-p)%) — component-wise OKLCH
// interpolation (shortest hue arc), matching the CSS Color 4 spec's
// rectangular-then-hue-shortest-path behavior for a polar color space. This
// is DIFFERENT from the gamma-sRGB alpha-compositing helper above (that one
// is for `color-mix(in srgb, X p%, transparent)`); .vs-typical-badge and
// .nav-item.active's own background both use `color-mix(in oklch, ...)`
// against an OPAQUE second color, which CSS interpolates in OKLCH space
// itself, not by alpha-blending gamma sRGB. ─────────────────────────────────
function shortestHueLerp(h1, h2, t) {
  let diff = ((h2 - h1 + 540) % 360) - 180;
  return h1 + diff * t;
}
function mixOklch(a, pctA, b) {
  const t = pctA / 100;
  // color-mix(in oklch, A p%, B) = lerp from B to A at fraction p (A's own
  // weight is p%, B's is 100-p%; interpolating FROM b TO a at t=p/100).
  return {
    L: b.L + (a.L - b.L) * t,
    C: b.C + (a.C - b.C) * t,
    H: shortestHueLerp(b.H, a.H, t),
  };
}

// theme.js runtime literals, transcribed by hand (same convention as
// tests/admin-badge-contrast.test.js — keep in sync with theme.js if these
// formulas change).
const GOOD_LIGHT = { L: 0.535, C: 0.132, H: 163 };
const GOOD_INK_LIGHT = { L: 0.48, C: 0.132, H: 163 };
const BAD_LIGHT = { L: 0.56, C: 0.183, H: 27 };
const BAD_INK_LIGHT = { L: 0.52, C: 0.183, H: 27 };

const NEUTRAL_TINT = 0.007;
function bgLight(H) { return { L: 0.95, C: NEUTRAL_TINT, H }; } // --bg-2, light
function bgDark(H) { return { L: 0.145, C: NEUTRAL_TINT * 0.5, H }; } // --bg-2, dark

const ACCENT_2_DARK_HUE312 = { L: 0.44, C: 0.176, H: 312 }; // theme.js:330-ish, dark --accent-2 at hue 312
const ACCENT_DARK_HUE312 = { L: 0.72, C: 0.176, H: 312 }; // theme.js dark --accent (bright), hue 312
const NAV_TINT_ALPHA = 0.12; // .nav-item.active background: 12%-accent-tint

// Hue sweep for the hue-robustness assertions (matches the live-swept set
// used to find/verify each fix).
const HUE_SWEEP = [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180, 195, 210, 225, 240, 255, 270, 285, 300, 315, 330, 345];

// ── Fix 1: .nav-item.active dark-mode contrast (hue 312, the reproduced hue) ──
test('.nav-item.active dark-mode text (--accent) on the 12%-accent-tint background clears AA at hue 312', () => {
  const accentG = oklchToGammaSrgb(ACCENT_DARK_HUE312.L, ACCENT_DARK_HUE312.C, ACCENT_DARK_HUE312.H);
  // Tint background composited over a dark elevated surface (~oklch(20% ... 312), an
  // approximation of the app shell's dark background the nav rail sits on).
  const shellBg = oklchToGammaSrgb(0.20, 0.01, 312);
  const tintOklch = mixOklch(ACCENT_DARK_HUE312, NAV_TINT_ALPHA * 100, { L: 0.20, C: 0.01, H: 312 });
  const tintG = oklchToGammaSrgb(tintOklch.L, tintOklch.C, tintOklch.H);
  const ratio = contrastRatioGamma(accentG, tintG);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, got ${ratio.toFixed(3)}:1 (plain --accent, dark, hue 312)`);
});

test('.nav-item.active dark-mode --accent-2 (the OLD, unfixed text color) fails AA at hue 312 — proves the bug this fix closes', () => {
  const accent2G = oklchToGammaSrgb(ACCENT_2_DARK_HUE312.L, ACCENT_2_DARK_HUE312.C, ACCENT_2_DARK_HUE312.H);
  const tintOklch = mixOklch(ACCENT_2_DARK_HUE312, NAV_TINT_ALPHA * 100, { L: 0.20, C: 0.01, H: 312 });
  const tintG = oklchToGammaSrgb(tintOklch.L, tintOklch.C, tintOklch.H);
  const ratio = contrastRatioGamma(accent2G, tintG);
  assert.ok(ratio < 4.5, `expected the OLD --accent-2 pairing to FAIL (<4.5:1) at hue 312 — got ${ratio.toFixed(3)}:1, meaning the bug this fix targets may no longer reproduce`);
});

// ── Fix 2: .vs-typical-badge.pos/.neg tint (10%, matching the shared .badge fix) ──
const BADGE_TINT_ALPHA = 10; // percent, matches color-mix(in oklch, var(--bad) 10%, var(--bg-2))

test('.vs-typical-badge.neg (light) bad-ink text on its own 10%-tint pill clears WCAG AA 4.5:1', () => {
  const tintOklch = mixOklch(BAD_LIGHT, BADGE_TINT_ALPHA, bgLight(27));
  const tintG = oklchToGammaSrgb(tintOklch.L, tintOklch.C, tintOklch.H);
  const inkG = oklchToGammaSrgb(BAD_INK_LIGHT.L, BAD_INK_LIGHT.C, BAD_INK_LIGHT.H);
  const ratio = contrastRatioGamma(inkG, tintG);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, got ${ratio.toFixed(3)}:1`);
});

test('.vs-typical-badge.pos (light) good-ink text on its own 10%-tint pill clears WCAG AA 4.5:1', () => {
  const tintOklch = mixOklch(GOOD_LIGHT, BADGE_TINT_ALPHA, bgLight(163));
  const tintG = oklchToGammaSrgb(tintOklch.L, tintOklch.C, tintOklch.H);
  const inkG = oklchToGammaSrgb(GOOD_INK_LIGHT.L, GOOD_INK_LIGHT.C, GOOD_INK_LIGHT.H);
  const ratio = contrastRatioGamma(inkG, tintG);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, got ${ratio.toFixed(3)}:1`);
});

test('.vs-typical-badge.neg (light) at the OLD 14% tint fails AA — proves the bug this fix closes', () => {
  const tintOklch = mixOklch(BAD_LIGHT, 14, bgLight(27));
  const tintG = oklchToGammaSrgb(tintOklch.L, tintOklch.C, tintOklch.H);
  const inkG = oklchToGammaSrgb(BAD_INK_LIGHT.L, BAD_INK_LIGHT.C, BAD_INK_LIGHT.H);
  const ratio = contrastRatioGamma(inkG, tintG);
  assert.ok(ratio < 4.5, `expected the OLD 14% pairing to FAIL (<4.5:1) — got ${ratio.toFixed(3)}:1, meaning the bug this fix targets may no longer reproduce`);
});

// ── Fix 3: .avatar-chip parametric formula — sweep the FULL hue wheel ─────────
function avatarChipRatio(hue, bgL, fgL) {
  const bg = oklchToGammaSrgb(bgL, 0.12, hue);
  const fg = oklchToGammaSrgb(fgL, hue === 0 ? 0 : 0.02, hue); // C=0.02 per the fixed formula (chroma value itself is hue-independent)
  return contrastRatioGamma(fg, bg);
}

test('.avatar-chip (new formula: 46% L bg / 97% L text) clears WCAG AA 4.5:1 at every swept hue', () => {
  for (const hue of HUE_SWEEP) {
    const ratio = avatarChipRatio(hue, 0.46, 0.97);
    assert.ok(ratio >= 4.5, `hue ${hue}: expected >=4.5:1, got ${ratio.toFixed(3)}:1`);
  }
});

test('.avatar-chip at the OLD formula (62% L bg / 96% L text) fails AA at every swept hue — proves the bug this fix closes', () => {
  for (const hue of HUE_SWEEP) {
    const ratio = avatarChipRatio(hue, 0.62, 0.96);
    assert.ok(ratio < 4.5, `hue ${hue}: expected the OLD formula to FAIL (<4.5:1) — got ${ratio.toFixed(3)}:1, meaning the bug this fix targets may no longer reproduce`);
  }
});

// ── Source-pin: assert the actual CSS values, so a future edit that silently
// reverts any of these 3 fixes fails immediately without needing the math
// above to be re-derived. ─────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');

// UNIT 10 (U10-05, 2026-07-24) — this pin USED to read 05-signal.css and
// assert `html[data-mode="dark"] .nav-item.active { color: var(--accent) }`.
// The whole sidebar `.nav-item` family was deleted in that sweep (the topbar
// unit removed every emitter; layout/shell.js's never-called renderToolsBand
// was the last thing keeping the selector looking reachable, and U10-19
// deleted it). Repointing rather than deleting the pin, because the FIX being
// guarded is not gone — `.chip.on` / `.chip.active` in 00-base.css are the
// live twins of the exact same "accent-as-text-on-tint" pairing and carry the
// identical dark-mode branch (the deleted rule's own comment said it inherited
// the fix FROM .chip.on). The topbar's active route needs no such override: it
// is a solid `--accent` fill with `--accent-ink` text, not accent-on-tint
// (02-shell-topbar.css). So this test still guards the same regression, on the
// surviving surface — and additionally asserts the dead selector stays dead.
test('00-base.css: the accent-on-tint chips have a dark-mode override to plain --accent', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '00-base.css'), 'utf8');
  assert.match(css, /html\[data-mode="dark"\]\s+\.chip\.on\s*\{[^}]*color:\s*var\(--accent\)/,
    'expected a html[data-mode="dark"] .chip.on override to color: var(--accent)');
  assert.match(css, /html\[data-mode="dark"\]\s+\.chip\.active\s*\{[^}]*color:\s*var\(--accent\)/,
    'expected a html[data-mode="dark"] .chip.active override to color: var(--accent)');
});

test('05-signal.css: the deleted sidebar .nav-item family does not come back', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '05-signal.css'), 'utf8');
  const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(declarations, /\.nav-item/,
    '.nav-item was deleted with the sidebar (U10-05) — a new rule here would be styling a selector nothing emits');
  assert.doesNotMatch(declarations, /\.sidebar-status/,
    '.sidebar-status was deleted with the sidebar (topbar unit) — nothing emits it');
});

test('20-posts.css: .vs-typical-badge.pos/.neg use a 10% tint, not 14%', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '20-posts.css'), 'utf8');
  assert.match(css, /\.vs-typical-badge\.pos\s*\{[^}]*color-mix\(in oklch, var\(--good\) 10%, var\(--bg-2\)\)/);
  assert.match(css, /\.vs-typical-badge\.neg\s*\{[^}]*color-mix\(in oklch, var\(--bad\) 10%, var\(--bg-2\)\)/);
  assert.doesNotMatch(css, /\.vs-typical-badge\.(pos|neg)\s*\{[^}]*14%/);
});

test('00-base.css: .avatar-chip uses the darkened 46%-L background / 97%-L text pairing', () => {
  // 1.9 Task 15 fix round 1: the chip reads the artist tokens (one source for
  // the artist colour); the pairing pinned here is the tokens' value, in both
  // themes.
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '00-base.css'), 'utf8');
  assert.match(css, /\.avatar-chip\s*\{[^}]*background:\s*oklch\(var\(--artist-l\) var\(--artist-c\) var\(--av-h, 250\)\)/);
  assert.match(css, /\.avatar-chip\s*\{[^}]*color:\s*oklch\(var\(--artist-ink-l\) var\(--artist-ink-c\) var\(--av-h, 250\)\)/);
  const tok = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '01-tokens.css'), 'utf8');
  for (const sel of [':root {', ':root[data-mode="dark"] {']) {
    const at = tok.indexOf(`${sel}\n  --artist-l:`);
    assert.ok(at >= 0, `${sel} carries the artist tokens`);
    const block = tok.slice(at, tok.indexOf('}', at));
    assert.match(block, /--artist-l: 46%;/);
    assert.match(block, /--artist-c: 0\.12;/);
    assert.match(block, /--artist-ink-l: 97%;/);
    assert.match(block, /--artist-ink-c: 0\.02;/);
  }
});
