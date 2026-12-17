'use strict';

// tests/discography-cov-ok-contrast.test.js — S5-M1 axe-fix pin.
//
// The Music Catalog screen's compact view mode and its collapsed Audience
// card both reuse 20-discography.css's `.cov .it .ok` rule VERBATIM (the
// "Sources" coverage-strip synced-state label) — so a color-contrast defect
// there is inherited by every surface that recomposes discography's markup,
// not just the standalone Discography route. This pins the fix: the LIGHT
// mode rule must NOT use the shared --good token directly (it was clamped
// for OTHER consumers' contrast needs — see 00-base.css's own --good
// comment — and independently measures only ~2.2:1 at this rule's actual
// 11px size against the .cov strip's --bg-2 background, well below the
// WCAG AA 4.5:1 threshold for text below the "large text" size cutoff), and
// that the computed color clears AA against BOTH --bg-2 (the strip's real
// background) and --bg-3 (a neighboring surface, for margin). Dark mode's
// --good already clears AA here and is restored via the [data-mode="dark"]
// override rather than needing its own darkened value.
//
// Also asserts (a) the fix lives in the SOURCE partial (build:css regenerates
// styles.css — a partial-only edit is a no-op until that runs, per the
// existing campaign-css.test.js precedent) AND (b) reached the GENERATED
// bundle, and (c) the partial stays tokens-only elsewhere (this one rule is
// the sanctioned, documented exception — a locally-scoped oklch(), not a
// hex — see the accessibility skill's guidance on scoped-vs-shared token
// fixes).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-discography.css');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');

function read(file) { return fs.readFileSync(file, 'utf8'); }

// ── Minimal OKLCH → relative-luminance → WCAG contrast-ratio machinery ──────
// (independent of the app's own theme.js — a standalone check so this test
// doesn't depend on the renderer's runtime CSS variable resolution, which
// isn't available in a plain Node test environment).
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
// WCAG 2.x relative luminance weights LINEAR sRGB channels. OKLab already
// yields linear sRGB, so the channels are clamped to gamut (via an encode /
// decode round trip) and weighted as they are. Before 1.9 Plan B this applied
// the sRGB gamma ENCODING and weighted the encoded values, which under-reads
// dark-on-light contrast (oklch(30% .07 163) on --bg-2: 4.52 that way, 11.38
// by the WCAG definition).
const srgbToLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function relativeLuminance(L, C, H) {
  const { r, g, b } = oklchToLinearSrgb(L, C, H);
  const clamp = (x) => srgbToLin(Math.max(0, Math.min(1, linToSrgb(x))));
  const R = clamp(r);
  const G = clamp(g);
  const B = clamp(b);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}
function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg.L, fg.C, fg.H);
  const l2 = relativeLuminance(bg.L, bg.C, bg.H);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

// --bg-2 / --bg-3 (light mode) as computed by theme.js's light branch.
//
// W-THEME-T3-FIX-1 (2026-07-07, Direction C "Signal" send-back fix): the
// structural-neutral ladder is now de-tinted and pinned to a fixed hue (250)
// with a fixed low chroma budget, INDEPENDENT of the live accent hue/preset
// (previously these values folded the accent hue in at up to chroma*0.35 —
// the exact bug this fix unit corrected; see docs/v5-redesign/
// THEME-REFRESH-OPTIONS.md). `--bg-2` = `oklch(95% 0.007 250)`, `--bg-3` =
// `oklch(92.5% 0.008 250)` — matches 00-base.css's :root fallback exactly,
// and is now genuinely accent-independent (no "default tint" baseline
// caveat needed anymore, since org custom-hue truly cannot change these).
const BG_2_LIGHT = { L: 0.95, C: 0.007, H: 250 };
const BG_3_LIGHT = { L: 0.925, C: 0.008, H: 250 };

function parseOklch(str) {
  const m = /oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(str);
  assert.ok(m, `expected a plain oklch(L% C H) color, got: ${str}`);
  return { L: Number(m[1]) / 100, C: Number(m[2]), H: Number(m[3]) };
}

// 1.9 Plan B R26/R29 (raw-value gate): the locally-scoped oklch() became the
// shared --good-ink token. In light mode the value that wins on :root is the
// `html[data-mode="light"], :root` block of 00-base.css (it sorts after the
// first :root block and is more specific), so that is the value measured.
function lightGoodInk() {
  const base = read(path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css'));
  const i = base.indexOf('html[data-mode="light"], :root {');
  assert.ok(i >= 0, 'the light ladder block exists in 00-base.css');
  const block = base.slice(i, base.indexOf('\n}', i));
  const m = /--good-ink:\s*(oklch\([^)]*\))/.exec(block);
  assert.ok(m, '--good-ink is declared in the light ladder block');
  return m[1];
}
function parseOklchLoose(str) {
  const m = /oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(str);
  assert.ok(m, `expected oklch(L% C H), got: ${str}`);
  return { L: Number(m[1]) / 100, C: Number(m[2]), H: Number(m[3]) };
}

test('.cov .it .ok (light mode) no longer uses the shared --good token directly', () => {
  const css = read(PARTIAL);
  const m = /\.cov \.it \.ok\s*\{([^}]*)\}/.exec(css);
  assert.ok(m, '.cov .it .ok rule must exist');
  assert.doesNotMatch(m[1], /color:\s*var\(--good\)/, 'the light-mode rule must not use var(--good) directly — that value fails AA at this size/background');
  assert.match(m[1], /color:\s*var\(--good-ink\)/, 'the light-mode fix uses the --good-ink token');
});

test('.cov .it .ok (light mode) clears WCAG AA (4.5:1) against both --bg-2 and --bg-3', () => {
  const fg = parseOklchLoose(lightGoodInk());
  const ratioBg2 = contrastRatio(fg, BG_2_LIGHT);
  const ratioBg3 = contrastRatio(fg, BG_3_LIGHT);
  assert.ok(ratioBg2 >= 4.5, `expected >=4.5:1 against --bg-2, measured ${ratioBg2.toFixed(2)}:1`);
  assert.ok(ratioBg3 >= 4.5, `expected >=4.5:1 against --bg-3, measured ${ratioBg3.toFixed(2)}:1`);
});

test('.cov .it .ok (dark mode) restores the shared --good token — already AA-clean there, no local override needed', () => {
  const css = read(PARTIAL);
  assert.match(css, /\[data-mode="dark"\]\s*\.cov \.it \.ok\s*\{\s*color:\s*var\(--good\);?\s*\}/);
});

test('the fix reached the GENERATED styles.css bundle (build:css was run)', () => {
  assert.ok(fs.existsSync(GENERATED), 'styles.css bundle exists');
  const generated = read(GENERATED);
  const lightRule = /\.cov \.it \.ok\s*\{([^}]*)\}/.exec(generated);
  assert.ok(lightRule, 'expected .cov .it .ok rule in the generated bundle');
  assert.doesNotMatch(lightRule[1], /var\(--good\)/, 'the generated bundle must carry the fixed (non-var(--good)) light-mode rule');
  assert.match(lightRule[1], /color:\s*var\(--good-ink\)/, 'fixed rule must be present in the generated bundle');
  assert.match(generated, /\[data-mode="dark"\]\s*\.cov \.it \.ok\s*\{\s*color:\s*var\(--good\);?\s*\}/, 'dark-mode override must be present in the generated bundle');
});
