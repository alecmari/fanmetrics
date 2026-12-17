'use strict';

// renderer/social/screens/settings/appearance-vars.js (S8-B2, DESIGN-SPEC
// §4.8 Appearance — density/chart-palette/dark-variant inline CSS var
// overrides). This logic lives here (a Settings-owned file), NOT in
// renderer/social/profile.js, which is out of scope for this wave to edit —
// see appearance-vars.js's own header for the full rationale. These tests
// therefore target appearance-vars.js directly rather than profile.js.
//
// Coverage:
//   - densityVars: comfortable is a no-op; compact writes --space-4/5/6.
//   - motionVars (OVERNIGHT-SHELL-REDESIGN unit 8, KICKOFF §5 4-control
//     Appearance): calm is a no-op (theme.js's static durations stand);
//     standard/flowing/instant write the SAME --dur-*/--ease-enter values as
//     00-skins.css's own profile blocks, proving
//     this is a live-wiring fix (inline beats stylesheet) and not a new,
//     drifted set of numbers.
//   - darkVariantVars: slate-ink is a no-op; true-black overrides the
//     surface ladder ONLY in dark mode, never light.
//   - chart palette: default is a no-op; colorblind writes fixed hues
//     unaffected by the live accent; vivid tracks the LIVE accent hue
//     (preset or custom) with the same +45/+90/+135/+180 hexagon geometry
//     theme.js's own default ramp uses.
//   - omitting theme skips mode/hue-dependent overrides (dark-variant,
//     chart-palette) but still applies density (theme-independent).
//   - chartPaletteOf/darkVariantOf: fallback to 'default'/'slate-ink' for an
//     absent/undefined profile or missing field.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function modUrl() {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'settings', 'appearance-vars.js');
}

function installStyledDocumentStub(initialMode) {
  const vars = {};
  const root = {
    dataset: { mode: initialMode || 'light' },
    style: { setProperty(k, v) { vars[k] = v; } },
  };
  globalThis.document = { documentElement: root };
  return { root, vars };
}

// A254 FIX — same stub, PLUS `removeProperty`, so the round-trip-clear path
// (installStyledDocumentStub's plain stub has no removeProperty at all, so
// that guarded branch never runs against it) is actually exercised. `vars`
// tracks presence via real delete rather than `undefined`, matching the real
// CSSStyleDeclaration contract removeProperty follows.
function installClearableStyledDocumentStub(initialMode) {
  const vars = {};
  const root = {
    dataset: { mode: initialMode || 'light' },
    style: {
      setProperty(k, v) { vars[k] = v; },
      removeProperty(k) { delete vars[k]; },
    },
  };
  globalThis.document = { documentElement: root };
  return { root, vars };
}

function cleanup() {
  delete globalThis.document;
  delete globalThis.window;
}

// Read a preset's hue straight out of theme.js's THEME_PRESETS table so accent
// rulings (e.g. KICKOFF §4.2's 240 -> 234 move) can never leave this file
// asserting a stale literal. Parsed rather than imported because theme.js is a
// browser ESM module that touches window/localStorage at import time.
function presetHue(id) {
  const fs = require('fs');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'theme.js'), 'utf8');
  const m = src.match(new RegExp(`id:\\s*'${id}'[^}]*hue:\\s*(\\d+)`));
  if (!m) throw new Error(`preset '${id}' not found in theme.js THEME_PRESETS`);
  return Number(m[1]);
}

const LIGHT_INDIGO = { mode: 'light', preset: 'indigo', customHue: null, customChroma: null, cardStyle: 'outlined' };
const DARK_INDIGO = { mode: 'dark', preset: 'indigo', customHue: null, customChroma: null, cardStyle: 'outlined' };
const DARK_MAGENTA = { mode: 'dark', preset: 'magenta', customHue: null, customChroma: null, cardStyle: 'outlined' };
const DARK_CUSTOM_100 = { mode: 'dark', preset: 'custom', customHue: 100, customChroma: 0.15, cardStyle: 'outlined' };

let mod;
test.before(async () => {
  mod = await import(modUrl());
});

test('applyAppearanceVars: comfortable density writes nothing (theme.js\'s own --space-4/5/6 stand)', () => {
  const { vars } = installStyledDocumentStub('light');
  mod.applyAppearanceVars({ density: 'comfortable' }, LIGHT_INDIGO);
  assert.equal(vars['--space-4'], undefined, 'comfortable is a no-op override');
  cleanup();
});

test('applyAppearanceVars: compact density writes --space-4/5/6 inline (survives theme.js\'s own inline write)', () => {
  const { vars } = installStyledDocumentStub('light');
  mod.applyAppearanceVars({ density: 'compact' }, LIGHT_INDIGO);
  assert.equal(vars['--space-4'], '12px');
  assert.equal(vars['--space-5'], '16px');
  assert.equal(vars['--space-6'], '20px');
  cleanup();
});

// A254 FIX — round-trip coverage `densityVars`'s own "comfortable is a no-op"
// design left open: an inline write is ADDITIVE (setProperty only), so
// without an explicit clear, switching Compact -> Comfortable left Compact's
// --space-4/5/6 on <html> for the rest of the session — invisible before this
// wave (nothing consumed --card-pad-y/-x visibly on Settings), and a live,
// reproducible regression the moment 20-settings.css's .sn-panel/.sn-row
// started consuming them (verified live: `.sn-panel` padding measured
// `16px 20px`, Compact's stale --space-5/--space-6, instead of Comfortable's
// real `20px 24px`, after a Compact -> Comfortable round trip). Mirrors the
// MOTION_KEYS clear this file already had for the identical additive-inline
// problem on the motion axis.
test('applyAppearanceVars: compact -> comfortable CLEARS the stale --space-4/5/6 inline override', () => {
  const { vars } = installClearableStyledDocumentStub('light');
  mod.applyAppearanceVars({ density: 'compact' }, LIGHT_INDIGO);
  assert.equal(vars['--space-5'], '16px', 'sanity: compact wrote the override');
  mod.applyAppearanceVars({ density: 'comfortable' }, LIGHT_INDIGO);
  assert.equal(vars['--space-4'], undefined, 'comfortable must clear the stale --space-4, not just fail to rewrite it');
  assert.equal(vars['--space-5'], undefined, 'comfortable must clear the stale --space-5, not just fail to rewrite it');
  assert.equal(vars['--space-6'], undefined, 'comfortable must clear the stale --space-6, not just fail to rewrite it');
  cleanup();
});

// ── Motion (1.9 Plan B F3: one definition per setting) ──────────────────────
// Updated on purpose. This module used to mirror 00-skins.css's five legacy
// motion values inline for standard / flowing / reduced / instant / lively.
// Each setting now has ONE definition, its html[data-motion] block (theme.js
// paints no motion token, so the block is live on first paint), and this
// module writes no motion token at all. What it still owns is the clean-up:
// an inline value an older build left behind beats the stylesheet, so it is
// removed on every apply.
const MOTION_INLINE_KEYS = ['--dur-fast', '--dur', '--dur-slow', '--dur-chart', '--ease-enter', '--dur-micro'];
for (const motionId of ['calm', 'standard', 'flowing', 'instant', 'reduced', 'lively', undefined]) {
  test(`applyAppearanceVars: motion ${motionId} writes no motion token inline`, () => {
    const { vars } = installStyledDocumentStub('light');
    mod.applyAppearanceVars(motionId === undefined ? {} : { motionId }, LIGHT_INDIGO);
    for (const k of MOTION_INLINE_KEYS) assert.equal(vars[k], undefined, `${k} is the stylesheet's, not inline`);
    cleanup();
  });
}

test('applyAppearanceVars: a stale inline motion value from an older build is CLEARED, with or without a theme', () => {
  const { vars } = installClearableStyledDocumentStub('light');
  Object.assign(vars, { '--dur-fast': '0.10s', '--dur': '0.24s', '--dur-slow': '0.40s', '--dur-chart': '0.9s', '--ease-enter': 'cubic-bezier(0.10, 1, 0.24, 1)' });
  mod.applyAppearanceVars({ motionId: 'flowing' }, LIGHT_INDIGO);
  for (const k of ['--dur-fast', '--dur', '--dur-slow', '--dur-chart', '--ease-enter']) assert.equal(vars[k], undefined, `${k} cleared`);
  vars['--dur'] = '0s';
  mod.applyAppearanceVars({ motionId: 'instant' });
  assert.equal(vars['--dur'], undefined, 'motion clean-up has no theme dependency');
  cleanup();
});

test('applyAppearanceVars: density applies even without a theme arg (mode-independent); dark-variant/chart-palette do not (need mode/hue)', () => {
  const { vars } = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ density: 'compact', darkVariant: 'true-black', chartPalette: 'colorblind' });
  assert.equal(vars['--space-4'], '12px', 'density has no theme dependency, so it applies even without a theme arg');
  assert.equal(vars['--bg'], undefined, 'dark-variant needs theme to resolve mode; omitted -> no override');
  assert.ok(!Object.keys(vars).some((k) => k.startsWith('--chart-')), 'chart-palette needs theme for colorblind\'s mode-tuned lightness; omitted -> no override');
  cleanup();
});

// 2026-09-24 optimize-16 (owner decision): true black became the Midnight
// theme mode, painted by 00-base.css's html[data-tone="midnight"] block — so a
// stored darkVariant no longer writes ANY inline surface token, in either mode.
test('applyAppearanceVars: a stored true-black darkVariant writes no inline surface (Midnight is a CSS theme mode now)', () => {
  const lightRun = installStyledDocumentStub('light');
  mod.applyAppearanceVars({ darkVariant: 'true-black' }, LIGHT_INDIGO);
  assert.equal(lightRun.vars['--bg'], undefined, 'inert in light mode');

  const darkRun = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ darkVariant: 'true-black' }, DARK_INDIGO);
  assert.equal(darkRun.vars['--bg'], undefined, 'no inline --bg in dark either');
  assert.ok(!Object.keys(darkRun.vars).some((k) => k.startsWith('--sf-')), 'no inline --sf-* rung');
  cleanup();
});

test('applyAppearanceVars: slate-ink dark-variant (default) writes nothing (theme.js\'s own dark ladder stands)', () => {
  const { vars } = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ darkVariant: 'slate-ink' }, DARK_INDIGO);
  assert.equal(vars['--bg'], undefined, 'slate-ink is the default no-op');
  cleanup();
});

test('applyAppearanceVars: absent darkVariant field falls back to slate-ink (no-op), same as an explicit slate-ink', () => {
  const { vars } = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({}, DARK_INDIGO);
  assert.equal(vars['--bg'], undefined);
  cleanup();
});

test('applyAppearanceVars: colorblind chart palette writes fixed hues, unaffected by the live accent', () => {
  const { vars } = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ chartPalette: 'colorblind' }, DARK_MAGENTA);
  assert.match(vars['--chart-1'], /235\)$/, 'colorblind chart-1 is the fixed blue hue, not magenta');
  assert.equal(Object.keys(vars).filter((k) => k.startsWith('--chart-')).length, 6);
  cleanup();
});

test('applyAppearanceVars: colorblind chart palette uses light-mode lightness (58%) in light mode', () => {
  const { vars } = installStyledDocumentStub('light');
  mod.applyAppearanceVars({ chartPalette: 'colorblind' }, LIGHT_INDIGO);
  assert.match(vars['--chart-1'], /^oklch\(58%/);
  cleanup();
});

test('applyAppearanceVars: default chart palette (or absent field) writes nothing (theme.js\'s own accent-hexagon ramp stands)', () => {
  const explicitRun = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ chartPalette: 'default' }, DARK_INDIGO);
  assert.ok(!Object.keys(explicitRun.vars).some((k) => k.startsWith('--chart-')), 'explicit default is a no-op override');
  cleanup();

  const absentRun = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({}, DARK_INDIGO);
  assert.ok(!Object.keys(absentRun.vars).some((k) => k.startsWith('--chart-')), 'absent chartPalette also no-ops (falls back to default)');
  cleanup();
});

test('applyAppearanceVars: vivid chart palette tracks the LIVE accent hue for a PRESET accent', () => {
  const { vars } = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ chartPalette: 'vivid' }, DARK_INDIGO);
  // The indigo preset hue is READ FROM THE SOURCE OF TRUTH (theme.js's
  // THEME_PRESETS) rather than hardcoded here. It was pinned to a literal 240
  // and went stale the moment KICKOFF §4.2 moved the accent to 234; deriving it
  // means this test keeps asserting the real invariant — "vivid tracks the LIVE
  // preset hue" — through any future accent ruling.
  const indigoHue = presetHue('indigo');
  assert.match(vars['--chart-1'], new RegExp(`${indigoHue}\\)$`), 'vivid chart-1 follows the live preset accent hue');
  assert.match(vars['--chart-3'], new RegExp(`calc\\(${indigoHue} \\+ 45\\)`), 'vivid keeps the same +45/+90/... hexagon offsets as default');
  cleanup();
});

test('applyAppearanceVars: vivid chart palette tracks the LIVE accent hue for a CUSTOM accent', () => {
  const { vars } = installStyledDocumentStub('dark');
  mod.applyAppearanceVars({ chartPalette: 'vivid' }, DARK_CUSTOM_100);
  assert.match(vars['--chart-1'], /100\)$/, 'vivid chart-1 follows the live custom accent hue');
  assert.match(vars['--chart-3'], /calc\(100 \+ 45\)/);
  assert.match(vars['--chart-4'], /calc\(100 \+ 90\)/);
  assert.match(vars['--chart-5'], /calc\(100 \+ 135\)/);
  assert.match(vars['--chart-6'], /calc\(100 \+ 180\)/);
  cleanup();
});

test('applyAppearanceVars: tolerates a missing/absent document (no throw)', () => {
  delete globalThis.document;
  assert.doesNotThrow(() => mod.applyAppearanceVars({ density: 'compact', darkVariant: 'true-black' }, DARK_INDIGO));
  cleanup();
});

test('applyAppearanceVars: tolerates a document with no .style on documentElement (no throw)', () => {
  globalThis.document = { documentElement: { dataset: {} } };
  assert.doesNotThrow(() => mod.applyAppearanceVars({ density: 'compact' }, LIGHT_INDIGO));
  cleanup();
});

// ── chartPaletteOf / darkVariantOf fallback helpers ─────────────────────────
test('chartPaletteOf / darkVariantOf: fall back to default/slate-ink for undefined, null, or missing profile', () => {
  assert.equal(mod.chartPaletteOf(undefined), 'default');
  assert.equal(mod.chartPaletteOf(null), 'default');
  assert.equal(mod.chartPaletteOf({}), 'default');
  assert.equal(mod.chartPaletteOf({ chartPalette: 'vivid' }), 'vivid');
  assert.equal(mod.darkVariantOf(undefined), 'slate-ink');
  assert.equal(mod.darkVariantOf(null), 'slate-ink');
  assert.equal(mod.darkVariantOf({}), 'slate-ink');
  assert.equal(mod.darkVariantOf({ darkVariant: 'true-black' }), 'true-black');
});

// ── Picker option lists ──────────────────────────────────────────────────────
test('CHART_PALETTE_DEFS / DARK_VARIANT_DEFS: exactly the 3 and 2 documented options', () => {
  assert.deepEqual(mod.CHART_PALETTE_DEFS.map((d) => d.id), ['default', 'colorblind', 'vivid']);
  assert.deepEqual(mod.DARK_VARIANT_DEFS.map((d) => d.id), ['slate-ink', 'true-black']);
  for (const d of mod.CHART_PALETTE_DEFS) { assert.equal(typeof d.name, 'string'); assert.equal(typeof d.desc, 'string'); }
  for (const d of mod.DARK_VARIANT_DEFS) { assert.equal(typeof d.name, 'string'); assert.equal(typeof d.desc, 'string'); }
});
