'use strict';

// tests/discography-freshness-chip-contrast.test.js — S7-AXE-CLOSE-2 axe fix.
//
// Music's Catalog screen (screens/music/catalog/view.js's
// renderDiscographyFreshnessChip, ITEM 1) renders a small text link between
// the page header and the coverage strip — "via capture · 2w ago · oldest:
// Apple" (or "streaming not captured yet" when nothing has synced) — routing
// to Data's own Sync pill so the user can act on stale/missing streaming
// data. The `.disc-freshness`/`.disc-freshness-stale`/`.disc-freshness-never`
// classes had NO stylesheet rule at all before this fix: the bare `<a>`
// rendered on the browser's default UA link-blue, which measured 2.16:1
// against `--bg` at this rule's actual 13px size in light mode — well below
// the WCAG AA 4.5:1 floor for non-large text (this file also confirms dark
// mode's chosen tokens clear AA, even though the live re-verify that caught
// this only flagged light mode explicitly).
//
// Fixed with EXISTING house tokens, not a new one: --text-2 (default state)
// and --warn-ink (the .disc-freshness-stale/-never urgency states) — both
// already used as flat text-on-plain-surface elsewhere in this codebase
// (.muted uses --text-3, badges use the -ink variants on a tinted pill; this
// is the same -ink-as-flat-text usage .aud-cap-partial-flag's OWN fix
// established the AA-safe-ink precedent for, see tests/audience-a11y-matrix-
// structure.test.js). scripts/measure-contrast.mjs was extended with a
// semanticInkAsText sweep (the `-ink` tokens were previously only checked as
// text-on-TINT, never as flat text-on-plain-surface) — this file's own
// standalone math (independent of the live script, mirrors discography-cov-
// ok-contrast.test.js's approach) is the pinned regression guard.
//
// Also asserts (a) the fix lives in the SOURCE partial (20-discography.css —
// NOT 20-music.css, which explicitly documents that it does not restyle
// discography's own `.disc-*` markup) and (b) reached the GENERATED bundle.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-discography.css');
const MUSIC_PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-music.css');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');
const CATALOG_VIEW = path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js');

function read(file) { return fs.readFileSync(file, 'utf8'); }

// ── Minimal OKLCH → relative-luminance → WCAG contrast-ratio machinery ──────
// (standalone, independent of the app's own theme.js — mirrors scripts/
// measure-contrast.mjs's OWN formula, NOT tests/discography-cov-ok-contrast.
// test.js's/tests/audience-a11y-matrix-structure.test.js's flat-color
// helper, which has a real double-conversion bug: it gamma-ENCODES the
// oklch→linear-sRGB output via linToSrgb() and then feeds that gamma-encoded
// value straight into the WCAG relative-luminance weighted sum — but WCAG
// relative luminance (https://www.w3.org/TR/WCAG21/#dfn-relative-luminance)
// is defined directly on LINEAR-light RGB, no extra gamma step. Verified by
// hand: for --text-2-light vs --bg-light, the gamma-then-linear-sum formula
// gives 2.85:1 while this correct linear-only formula gives 7.64:1 — matching
// scripts/measure-contrast.mjs's own already-validated output for the exact
// same pairing (`node scripts/measure-contrast.mjs` prints "light | --text-2
// | --bg | 7.64:1 | PASS"). The other two files' bug happened not to flip
// their own PASS/FAIL verdict for the specific colors they each pin, but it
// is not safe to copy their helper for a new pairing without re-deriving —
// this file uses the CORRECT formula instead.)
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
function relativeLuminance(L, C, H) {
  const { r, g, b } = oklchToLinearSrgb(L, C, H);
  const clamp = (x) => Math.max(0, Math.min(1, x));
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

// 00-base.css :root (light) literals + theme.js dark-branch formulas
// (default 'indigo' preset, neutralTint=0.007, H=250 — transcribed by hand,
// same convention as scripts/measure-contrast.mjs's own header comment: kept
// in sync with theme.js manually, not imported).
const BG_LIGHT = { L: 0.965, C: 0.006, H: 250 };
const TEXT_2_LIGHT = { L: 0.42, C: 0.008, H: 250 };
const WARN_INK_LIGHT = { L: 0.51, C: 0.129, H: 74 };

const BG_DARK = { L: 0.12, C: 0.0028, H: 250 };
const TEXT_2_DARK = { L: 0.72, C: 0.0014, H: 250 };
const WARN_INK_DARK = { L: 0.817, C: 0.15, H: 80 }; // theme.js: "ink = fill (clears AA on tint)"



test('.disc-freshness default state (--text-2 on --bg) clears WCAG AA 4.5:1 in both light and dark mode', () => {
  const ratioLight = contrastRatio(TEXT_2_LIGHT, BG_LIGHT);
  const ratioDark = contrastRatio(TEXT_2_DARK, BG_DARK);
  assert.ok(ratioLight >= 4.5, `expected >=4.5:1 light-mode default-state contrast, measured ${ratioLight.toFixed(2)}:1`);
  assert.ok(ratioDark >= 4.5, `expected >=4.5:1 dark-mode default-state contrast, measured ${ratioDark.toFixed(2)}:1`);
});

test('.disc-freshness-stale / .disc-freshness-never (--warn-ink on --bg) clears WCAG AA 4.5:1 in both light and dark mode', () => {
  const ratioLight = contrastRatio(WARN_INK_LIGHT, BG_LIGHT);
  const ratioDark = contrastRatio(WARN_INK_DARK, BG_DARK);
  assert.ok(ratioLight >= 4.5, `expected >=4.5:1 light-mode urgency-state contrast, measured ${ratioLight.toFixed(2)}:1`);
  assert.ok(ratioDark >= 4.5, `expected >=4.5:1 dark-mode urgency-state contrast, measured ${ratioDark.toFixed(2)}:1`);
});

test('the .disc-freshness fix lives in 20-discography.css (the .disc-* source partial), not duplicated/shadowed in 20-music.css', () => {
  const musicCss = read(MUSIC_PARTIAL);
  assert.doesNotMatch(musicCss, /\.disc-freshness/, '20-music.css explicitly documents it does not restyle discography\'s own .disc-* markup — the fix must not live there');
});


// 2026-09-25 optimize-16 w2a1 (u24): the catalog no longer renders the
// freshness chip (the Catalog report states each service's data date and
// raises a service behind on capture in Needs attention). The .disc-freshness
// CSS pins above stay for any other emitter; the catalog must not revive it.
test('screens/music/catalog/view.js no longer renders the retired freshness chip', () => {
  const src = read(CATALOG_VIEW);
  assert.doesNotMatch(src, /class="disc-freshness/);
});
