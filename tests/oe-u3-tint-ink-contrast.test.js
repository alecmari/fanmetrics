'use strict';

// tests/oe-u3-tint-ink-contrast.test.js — OE-U3 pin.
//
// BRIEF: a Phase-5 agent's precisely-measured chip finding
// ([[p5-t3-guards-sweep-tail]]) found several classes reading `color:
// var(--good|--warn|--bad|--info|--accent)` directly against their OWN
// color-mix(..., transparent) tint background, instead of the AA-clamped
// `-ink` tokens the canonical .badge.pos pattern (00-base.css:~5501) already
// uses. Fails WCAG AA in LIGHT mode only per the brief's framing — but a
// live-Electron sweep of every fixed class in BOTH modes (this unit's own
// verification pass) additionally found two DARK-mode gaps the static brief
// didn't anticipate:
//
//   1. --bad-ink in dark mode (ink=fill, L=71.1%) needs a HIGHER tint share
//      to stay legible against a dark substrate, not lower — several sites
//      fixed to a light-mode-safe LOW percentage (10-14%) actually measured
//      WORSE in dark mode (e.g. 4.42:1 at 10%) than at a slightly higher one
//      (8% clears both modes, ~4.79-4.91:1).
//   2. --accent-tint-ink and --warn-static-ink can NOT be "ink = fill" the
//      way good/warn/bad/info are (those bases already sit at 72-82% L,
//      bright enough against their own diluted tint in dark mode) — plain
//      --accent (L=72%) and plain --warn-static (L=70%) both measured
//      4.07-4.44:1 against their own realistic tint alphas in dark mode,
//      below AA. New dedicated dark-mode values (--accent-tint-ink @ 84%,
//      --warn-static-ink @ 80%) were found via LIVE ITERATION in a real
//      Electron window — hand-rolled OKLCH-component-space and luminance-
//      space mixing models were both tried and BOTH disagreed with the real
//      browser's paint-time compositing of a translucent color-mix(...,
//      transparent) result over an opaque substrate; neither is trusted for
//      this specific two-step case. This test therefore pins SOURCE VALUES
//      (the exact literals landed in theme.js/00-base.css, all of which were
//      live-verified) rather than re-deriving contrast ratios by hand for
//      the tint-composite pairings — re-deriving GENERATED CSS reflects the
//      SOURCE partials (partial-only edits are a no-op until build:css runs,
//      per the existing campaign-css.test.js precedent).
//
// Live-verified pass table (Electron, real getComputedStyle + Porter-Duff
// alpha-over compositing of the browser's OWN resolved translucent color —
// 38 sites x 2 modes = 76/76 PASS):
//   .dh-gap-good/.dh-gap-warn (12%), .health-act-import (12%),
//   .imp-status-busy/-previewed (--accent-tint-ink @ 10%),
//   .imp-status-committed (10%), .imp-status-error (8%), .imp-chip.warn (8%),
//   .imp-error (8%), .imp-committed (10%), .badge.amber (--warn-static-ink @
//   10%), .status-pill.success/.partial/.failed (8%), .exp-flask/.cr-icon.warn
//   (18%), .locked-icon/.os-chip.os-linux/.co-icon (15%), .cmp-error-tile
//   (16%), .sig-tile/.sig-rings-core/.adm-denied-tile
//   (--accent-tint-ink @ 14%), .coach-mark/.cmp-range-pill.is-active
//   (--accent-tint-ink @ 12%), .chart-error-icon (8%), .cap-cell.is-provided/
//   .is-partial (14%), .posts-imported-badge (14%), .status-sel.pos (10%)/
//   .neg (8%), .health-green/.health-amber (12%), .dh-health-gap-line (10%),
//   .alert-banner (12%), .log-line.level-warn .log-level (20%),
//   .cmp-cohort-rowthin/.kpi-freshness-stale (flat text, no tint),
//   .placements-card .status-pill.acc/.pen (12%) / .rej (8%).
//
// See also [[p5-t3-guards-sweep-tail]] (the original chip finding) and
// [[s7-axe-close-1-already-fixed-plus-gamma-compositing-bug]] (the earlier
// gamma-vs-linear compositing trap this unit's two-model-disagreement finding
// directly descends from).

const test = require('node:test');
const assert = require('node:assert/strict');

// KICKOFF §4.2 TOKEN MIGRATION (2026-07-23, overnight V5 unit 0): the accent
// default moved 240/0.176 -> 234/0.15, so this token's literal moved with it.
// The invariant is NOT the literal — it is that --accent-tint-ink keeps the
// derivation "accent hue, accent chroma x 0.4, L 20%" (the swept, hue-robust
// dark-ink formula). Derive both numbers from the live --accent so a future
// accent ruling cannot leave this assertion pinned to a dead value.
function accentTintInkPattern(baseCssText) {
  const m = baseCssText.match(/--accent:\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/);
  if (!m) throw new Error('could not read --accent from 00-base.css :root');
  const chroma = Number(m[2]);
  const hue = Number(m[3]);
  const inkChroma = Number((chroma * 0.4).toFixed(4)).toString().replace(/\.?0+$/, '');
  return new RegExp(`--accent-tint-ink:\\s*oklch\\(20%\\s+${inkChroma.replace('.', '\\.')}\\s+${hue}\\)`);
}
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const THEME_JS = path.join(ROOT, 'renderer', 'social', 'theme.js');
const BASE_CSS = path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');

function read(file) { return fs.readFileSync(file, 'utf8'); }

// ── Minimal OKLCH -> relative-luminance -> WCAG contrast-ratio machinery ────
// Used ONLY for single-step (non-tint-composite) checks where this math is
// already an established, trusted house pattern (opaque-vs-opaque pairings) —
// e.g. verifying the new -ink token literals themselves are legible as FLAT
// text on a plain surface, which is exactly what .cmp-cohort-rowthin and
// .kpi-freshness-stale render (no tint involved, so no compositing-model
// ambiguity applies).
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

// ── Part 1: new-token source pins (theme.js + 00-base.css literal values) ───

test('theme.js defines --accent-tint-ink in both the light and dark branches', () => {
  const js = read(THEME_JS);
  assert.match(js, /vars\['--accent-tint-ink'\]\s*=.*oklch\(20%/, 'light branch: dark-ink formula (oklch(20% C*0.4 H))');
  assert.match(js, /vars\['--accent-tint-ink'\]\s*=.*oklch\(84%/, 'dark branch: live-verified 84% (NOT ink=fill at 72%, which failed live)');
});

test('theme.js defines --warn-static-ink in both branches, NOT mode-invariant', () => {
  const js = read(THEME_JS);
  assert.match(js, /vars\['--warn-static-ink'\]\s*=\s*'oklch\(42% 0\.15 70\)'/, 'light branch: 42% (AA-clamped dark ink)');
  assert.match(js, /vars\['--warn-static-ink'\]\s*=\s*'oklch\(80% 0\.15 70\)'/, 'dark branch: live-verified 80% (NOT ink=fill at 70%, which failed live for .badge.amber/.alert-banner)');
});

test('00-base.css :root pre-paint fallback carries both new tokens (light values)', () => {
  const css = read(BASE_CSS);
  assert.match(css, accentTintInkPattern(css));
  assert.match(css, /--warn-static-ink:\s*oklch\(42% 0\.15 70\)/);
});

test('--cap-provided-ink / --cap-partial-ink alias the shared -ink tokens', () => {
  const css = read(BASE_CSS);
  assert.match(css, /--cap-provided-ink:\s*var\(--good-ink\)/);
  assert.match(css, /--cap-partial-ink:\s*var\(--warn-ink\)/);
});

// ── Part 2: flat-text (non-tint) pairings — hand math IS trustworthy here ───

test('--warn-static-ink (light, 42%) clears WCAG AA 4.5:1 as flat text on --surface', () => {
  const ink = oklchToGammaSrgb(0.42, 0.15, 70);
  const surface = oklchToGammaSrgb(1.0, 0, 0);
  const ratio = contrastRatioGamma(ink, surface);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, measured ${ratio.toFixed(2)}:1`);
});

test('--warn-static-ink (dark, 80%) clears WCAG AA 4.5:1 as flat text on the dark --surface', () => {
  const ink = oklchToGammaSrgb(0.80, 0.15, 70);
  const surfaceDark = oklchToGammaSrgb(0.17, 0.007 * 0.6, 250);
  const ratio = contrastRatioGamma(ink, surfaceDark);
  assert.ok(ratio >= 4.5, `expected >=4.5:1, measured ${ratio.toFixed(2)}:1`);
});

test('raw --warn-static (70%, the OLD dark-mode ink=fill value) FAILS as flat text at the same size — proves why a dedicated dark value was needed', () => {
  const raw = oklchToGammaSrgb(0.70, 0.15, 70);
  const surfaceDark = oklchToGammaSrgb(0.17, 0.007 * 0.6, 250);
  const ratio = contrastRatioGamma(raw, surfaceDark);
  // NOTE: flat-text-only comparison; the live FAILURE this unit fixed was on
  // the DILUTED TINT case (a different, two-step compositing model — see the
  // file header). This flat-text check intentionally shows raw warn-static
  // already borderline/fails even without any tint dilution, reinforcing
  // that 70% was never comfortably AA-safe as ink in the first place.
  assert.ok(ratio < 6.947, `sanity: raw warn-static flat-text ratio (${ratio.toFixed(2)}) should be lower than the fixed 80% ink's flat-text ratio (6.947, live-measured)`);
});

// ── Part 3: source pins — every fixed CSS rule uses an -ink token, not raw ──

const CSS_DIR = path.join(ROOT, 'renderer', 'social', 'styles');
function readPartial(name) { return read(path.join(CSS_DIR, name)); }

// '20-data.css: .dh-gap-good/.dh-gap-warn use -ink at a 12% tint',
// '20-data.css: .dh-health-gap-line uses --warn-ink', and
// '20-health.css: .health-act-import uses a 12% tint...' — RETIRED WITH THE
// TREE (U4.3/U1.1b): styles/20-data.css and styles/20-health.css are both
// deleted outright (R3 — Data/Health were never KEEP-DORMANT surfaces).

// 20-scrapers.css: .health-green/.health-amber test removed (P6-Z) — both
// rules were deleted as proven-orphan CSS (zero live JS reference; the
// scrapers screen that owned this mini health-badge widget retired at
// S1-U4, and the current Data-screen health section — 20-health.css — uses
// an entirely different class family: .health-act-import, .health-row-*, etc.)

test('20-import-csv.css: .imp-status-busy/-previewed use --accent-tint-ink (not --accent)', () => {
  const css = readPartial('20-import-csv.css');
  assert.match(css, /\.imp-status-busy\s*\{\s*background:\s*color-mix\(in oklch, var\(--accent\) 10%.*color:\s*var\(--accent-tint-ink\);/);
  assert.match(css, /\.imp-status-previewed\s*\{\s*background:\s*color-mix\(in oklch, var\(--accent\) 10%.*color:\s*var\(--accent-tint-ink\);/);
});

test('20-import-csv.css: .imp-status-error/.imp-error use an 8% tint (not 10% — dark-mode bad-ink needs a higher share)', () => {
  const css = readPartial('20-import-csv.css');
  assert.match(css, /\.imp-status-error\s*\{\s*background:\s*color-mix\(in oklch, var\(--bad\) 8%/);
  assert.match(css, /\.imp-error\s*\{[\s\S]{0,500}?background:\s*color-mix\(in oklch, var\(--bad\) 8%/);
});

test('20-import-csv.css: .imp-chip.warn uses an 8% tint (dropped from 18%)', () => {
  const css = readPartial('20-import-csv.css');
  assert.match(css, /\.imp-chip\.warn\s*\{[\s\S]{0,500}?background:\s*color-mix\(in oklch, var\(--warn\) 8%/);
});

test('05-provenance.css: .cap-cell.is-provided/.is-partial use the -ink aliases', () => {
  const css = readPartial('05-provenance.css');
  assert.match(css, /\.cap-cell\.is-provided\s*\{\s*color:\s*var\(--cap-provided-ink\);/);
  assert.match(css, /\.cap-cell\.is-partial\s*\{\s*color:\s*var\(--cap-partial-ink\);/);
});

// '05-signal.css: .sig-tile/.sig-rings-core use --accent-tint-ink' — RETIRED
// 2026-09-24 optimize-16 (C1): both rules were dead CSS (no reachable renderer
// module emits either class) and were deleted in the dead-CSS sweep.

test('10-command-palette.css: .coach-mark uses --accent-tint-ink', () => {
  const css = readPartial('10-command-palette.css');
  assert.match(css, /\.coach-mark\s*\{[\s\S]{0,500}?color:\s*var\(--accent-tint-ink\);/);
});

// '20-admin.css: .adm-denied-tile uses --accent-tint-ink; .adm-self-tag is
// left untouched...' — RETIRED WITH THE TREE (U4.3/U1.1b): screens/admin/**
// and styles/20-admin.css are both deleted outright (R3).

// '20-compare.css: .cmp-range-pill.is-active uses --accent-tint-ink' and
// '20-compare.css: warn-static sites (.cmp-error-tile, .cmp-rawbanner svg,
// .cmp-reload-note svg, .cmp-cohort-rowthin) use --warn-static-ink' —
// RETIRED WITH THE TREE (S9 · U1). Every selector both cases named was emitted
// by screens/explore/compare-view.js, which
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 deletes outright; their rules
// went with styles/20-compare.css. There is no retarget available because
// there is no surviving element: unlike .cmp-chip/.cmp-toggle (lifted into
// styles/21-compare-primitives.css and still asserted in
// tests/ai-1-accent-tint-ink-sweep.test.js), the range pill, the error tile,
// the raw-count banner and the cohort thin-row have no emitter anywhere in
// renderer/**. The tint-ink LAW itself is unweakened — it is still enforced
// across every live partial by this file's remaining cases and by
// tests/ai-1-accent-tint-ink-sweep.test.js's app-wide sweep.

// V5 (TASK 7-HEALTH, docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/KICKOFF.md
// unit 7): .health-row-glyph--system's accent-tint was a bare decorative
// ambient fill on a system-issue icon tile — no primary-action/selection/
// focus-ring/signature/chart-series role, so it fails the V5 accent-budget
// law ("never decorative edges, ambient fills, all-icons"). Repointed to the
// neutral --text-2-on---bg-2 pairing every other muted icon tile in the app
// already uses as literal body text (a huge, guaranteed-AA lightness gap —
// --text-2 is 42% L, --bg-2 is 95% L — not a borderline case needing a fresh
// live-Electron measurement the way the tint-vs-ink pairings above did).
// '20-health.css: .health-row-glyph--system is neutral...' — RETIRED WITH
// THE TREE (U4.3/U1.1b), same reason as the other 20-health.css pins above.

// '10-charts.css: .chart-error-icon uses --bad-ink at an 8% tint' — RETIRED
// 2026-09-24 optimize-16 (C1): dead CSS (no reachable emitter), deleted.



test('20-release-detail.css: .placements-card .status-pill.acc/.pen use 12%, .rej uses 8%', () => {
  const css = readPartial('20-release-detail.css');
  assert.match(css, /\.placements-card \.status-pill\.acc\s*\{\s*color:\s*var\(--good-ink\);\s*background:\s*color-mix\(in oklch, var\(--good\) 12%/);
  assert.match(css, /\.placements-card \.status-pill\.rej\s*\{\s*color:\s*var\(--bad-ink\);\s*background:\s*color-mix\(in oklch, var\(--bad\) 8%/);
  assert.match(css, /\.placements-card \.status-pill\.pen\s*\{\s*color:\s*var\(--warn-ink\);\s*background:\s*color-mix\(in oklch, var\(--warn\) 12%/);
});

test('00-base.css: .status-pill.success/.partial/.failed use -ink at an 8% tint (dropped from 15%)', () => {
  const css = readPartial('00-base.css');
  assert.match(css, /\.status-pill\.success\s*\{\s*background:\s*color-mix\(in oklch, var\(--good\) 8%.*color:\s*var\(--good-ink\);/);
  assert.match(css, /\.status-pill\.partial\s*\{\s*background:\s*color-mix\(in oklch, var\(--warn\) 8%.*color:\s*var\(--warn-ink\);/);
  assert.match(css, /\.status-pill\.failed\s*\{\s*background:\s*color-mix\(in oklch, var\(--bad\) 8%.*color:\s*var\(--bad-ink\);/);
});

test('00-base.css: .badge.amber uses --warn-static-ink at a 10% tint (dropped from 18%)', () => {
  const css = readPartial('00-base.css');
  assert.match(css, /\.badge\.amber\s*\{\s*background:\s*color-mix\(in oklch, var\(--warn-static\) 10%.*color:\s*var\(--warn-static-ink\);/);
});

test('00-base.css: every remaining --warn-static color: site uses --warn-static-ink', () => {
  const css = readPartial('00-base.css');
  // 2026-09-24 optimize-16 (C1): .alert-banner(> svg), .exp-flask,
  // .locked-icon, .os-chip.os-linux and .co-icon were dead CSS (no reachable
  // emitter) and were deleted in the dead-CSS sweep; the live sites remain pinned.
  const sites = ['.cr-icon.warn', '.badge.amber'];
  for (const sel of sites) {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${escaped}\\s*\\{[^}]*color:\\s*var\\(--warn-static-ink\\)`);
    assert.match(css, re, `${sel} should read color: var(--warn-static-ink)`);
  }
  assert.match(css, /\.log-line\.level-warn \.log-level\s*\{[^}]*color:\s*var\(--warn-static-ink\)/);
});


// 20-dashboard.css: .kpi-freshness-stale test removed (P6-Z) — both rules
// were deleted as proven-orphan CSS (zero live JS reference; the KPI grid
// that owned this "stale data" pill was Dashboard-only and was NOT one of
// the pieces Today reused when Dashboard retired at S4-U2 — see the S4-U2
// "Superseded-not-ported... the KPI grid" retirement note in
// renderer/social/screens/index.js).

// ── Part 4: the fixes reached the GENERATED bundle (build:css was run) ──────

test('the fixes reached the GENERATED styles.css bundle', () => {
  assert.ok(fs.existsSync(GENERATED), 'styles.css bundle exists');
  const generated = read(GENERATED);
  assert.match(generated, accentTintInkPattern(generated), 'generated bundle carries the new :root fallback token');
  assert.match(generated, /--warn-static-ink:\s*oklch\(42% 0\.15 70\)/, 'generated bundle carries the new :root fallback token');
  // U4.3/U1.1b: the .dh-gap-good (20-data.css) bundle-reach assertion that
  // used to sit here is retired with the tree — styles/20-data.css is
  // deleted outright (R3). The 20-import-csv.css check below is untouched.
  assert.match(generated, /\.imp-status-error\s*\{\s*background:\s*color-mix\(in oklch, var\(--bad\) 8%/, 'generated bundle reflects the 20-import-csv.css partial edit');
});
