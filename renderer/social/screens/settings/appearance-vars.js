// screens/settings/appearance-vars.js — density / motion / chart-palette /
// dark-variant inline CSS var overrides for Settings → Appearance (S8-B2;
// motion added by OVERNIGHT-SHELL-REDESIGN unit 8's ratified 4-control
// Appearance — KICKOFF.md §5).
//
// chartPalette/darkVariant (S8-B2) no longer have a Settings UI control as of
// unit 8 (Appearance is EXACTLY 4 controls: Theme/Accent/Density/Motion) —
// this module's handling of them is UNCHANGED and stays load-bearing for
// anyone with a value already persisted from before that ruling; see
// appearance.js's own header for the full removal rationale.
//
// OWNERSHIP NOTE: this logic originally lived in renderer/social/profile.js,
// but that file is HARD-BOUNDARY (integration-owned) for this wave — see the
// S8-B2 worktree brief. It is relocated here, a file this wave fully owns,
// and composes with the UNMODIFIED profile.js/theme.js exports only (never
// edits either). DEFAULT_PROFILE (profile.js, untouched) does NOT declare
// chartPalette/darkVariant — those two are NEW fields this wave introduces
// that live only as ctx.profile.* at the Settings-Appearance render/handler
// layer; loadProfile()'s existing tolerant `{...DEFAULT_PROFILE, ...parsed}`
// merge (profile.js, untouched) already round-trips ANY key a persisted
// profile object carries, known or not, so persistence works without profile.js
// needing to know about them. This module supplies the LOCAL fallback
// ('default' / 'slate-ink') wherever ctx.profile.chartPalette/darkVariant is
// undefined — the single fallback authority for those two fields.
//
// THE PROBLEM this module solves: theme.js's applyTheme() writes ~50 CSS
// custom properties as INLINE styles on document.documentElement.style on
// every call, and inline style always wins over any stylesheet rule
// (00-skins.css's html[data-density="compact"] block, source order,
// specificity — none of it matters against an inline declaration). So a
// data-attribute-only toggle (which is all profile.js's OWN applyProfile()
// does) is dormant by construction for these 3 axes. Fix: after calling the
// real applyProfile(profile) (dataset attrs + persist, untouched), THIS
// module's applyAppearanceVars(profile, theme) ALSO writes the same handful
// of vars inline, AFTER whatever the caller's last theme.js applyTheme()
// call wrote — see appearance.js's reapplyThemeAndProfile() helper, which
// chains all three (applyTheme, then profile.js's applyProfile, then this
// module) in the correct order.
//
// PLAYFULNESS PASS (2026-07-26), two fixes to that arrangement:
//   1. It was no longer the ONE call site. app.js now calls this at BOOT (and
//      after every applyTheme it performs) — without that, a user who chose
//      Lively or Instant got Calm timings on every launch until they happened
//      to open Settings → Appearance, i.e. the ratified Q13 preference was
//      effectively inert for the entire session. Same for the theme toggle,
//      which re-ran applyTheme and silently reverted them mid-session.
//   2. Inline writes are additive, so switching BACK to Calm left the previous
//      profile's durations in place forever. applyAppearanceVars() now removes
//      the keys the active profile does not set (see MOTION_KEYS).
//
// NOTE — do NOT extend this module to any motion token (the five speeds,
// --scale-press, --dist-*, …). Those stay correct precisely because theme.js does not write them, which makes the
// html[data-motion="…"] stylesheet blocks authoritative and live on first
// paint. Mirroring them here would reintroduce the duplication this header
// spends 30 lines apologising for.
import { themeVars } from '../../theme.js';
import { CUSTOM_VAR_KEYS, customVars, loadCustom } from '../../components/appearance-model.js';

// ── Density ──────────────────────────────────────────────────────────────
// Same 3 tokens 00-skins.css's (now-superseded-for-this-purpose, still valid
// as a first-paint pre-JS fallback) html[data-density="compact"] block used.
// 'comfortable' returns {} — no override, theme.js's own --space-4/5/6 stand.
function densityVars(density) {
  if (density !== 'compact') return {};
  return { '--space-4': '12px', '--space-5': '16px', '--space-6': '20px' };
}

// A254 FIX — every key ANY density profile can write. Same additive-inline
// problem MOTION_KEYS below already solves for motion, applied to density:
// densityVars('comfortable') returns {} (comfortable = "no override, let
// the stylesheet stand"), so without an explicit clear, `applyAppearanceVars`
// only ever ADDS `--space-4/5/6` and never REMOVES them — a user who picked
// Compact and then switched back to Comfortable kept Compact's 12/16/20px
// spacing inline for the rest of the session (verified live: after
// Compact → Comfortable, `.sn-panel` padding measured `16px 20px` —
// Compact's stale `--space-5`/`--space-6` — instead of the Comfortable
// `20px 24px` the stylesheet actually specifies). This was latent before
// A250-255 (nothing visibly consumed `--card-pad-y`/`--card-pad-x` on this
// screen), and became a real, live-reachable regression the moment
// `.sn-panel`/`.sn-row` started consuming those tokens (this same pass, see
// 20-settings.css's A254 fix) — same file family, same round-trip, closed
// together rather than shipping a fix that only works one direction.
const DENSITY_KEYS = ['--space-4', '--space-5', '--space-6'];

// ── Motion profile ───────────────────────────────────────────────────────
// 1.9 Plan B F3: this module writes NO motion token. Each motion setting has
// one definition, its html[data-motion="…"] block in 00-skins.css, which sets
// the five speeds (--dur-micro, --dur-fast, --dur, --dur-slow, --dur-chart).
// theme.js no longer writes motion inline either (CSS-OWNED, theme.js), so
// those blocks are live on first paint and there is nothing to mirror.
// Reduced motion stays the floor regardless: 00-base.css's consolidated
// `@media (prefers-reduced-motion: reduce)` block.
//
// What is left is clean-up: a session that started on an older build may
// still carry the five legacy keys inline (this module used to write them),
// and an inline value beats the stylesheet, so applyAppearanceVars() REMOVES
// every key below on each apply. motionVars() is kept so callers and tests
// have one place that says "no inline motion".
function motionVars(_motionId) {
  return {};
}

// Every key an older build of this module could write inline.
const MOTION_KEYS = ['--dur-fast', '--dur', '--dur-slow', '--dur-chart', '--ease-enter'];

// ── Dark-mode surface variant (retired) ─────────────────────────────────
// 2026-09-24 optimize-16 (owner decision): the true-black `darkVariantVars()`
// that lived here is GONE. True black is now its own theme mode, Midnight
// (theme.js `darkTone: 'midnight'` → html[data-tone="midnight"]), and its
// near-black ladder — the same values this function wrote inline — lives in
// 00-base.css, so it is right from the first painted frame.

// The ratified-ladder keys the retired true-black variant used to write
// inline. Nothing writes them inline any more, but a session that started on
// an older build may still carry them, so they are REMOVED on every apply —
// otherwise a stale inline near-black would outrank the Dusk/Midnight CSS.
const DARK_VARIANT_SF_KEYS = ['--sf-sunken-2', '--sf-sunken', '--sf-base', '--sf-raised', '--sf-raised-2', '--sf-overlay'];

// ── Chart series palette preset — the 'colorblind' fixed-hue case ─────────
// 'vivid' needs the live accent hue (only known via theme.js's
// themeVars(theme)) and is composed entirely inside applyAppearanceVars()
// below. 'default' (the fallback) returns {} — theme.js's own accent-hexagon
// ramp (T2: chart-1=accent, chart-2=fixed teal H195, chart-3..6 at
// +45/+90/+135/+180 from the accent hue) stands untouched.
function colorblindChartVars(isDark) {
  // Okabe-Ito-derived categorical set — FIXED hues (not accent-relative),
  // chosen for pairwise distinguishability under deuteranopia/protanopia,
  // which an arbitrary accent hue rotation cannot guarantee. L tuned to
  // theme.js's own per-mode chart lightness (70% dark / 58% light) so
  // contrast-on-substrate stays consistent with the default palette.
  const L = isDark ? '70%' : '58%';
  return {
    '--chart-1': `oklch(${L} 0.15 235)`,  // blue
    '--chart-2': `oklch(${L} 0.14 70)`,   // orange
    '--chart-3': `oklch(${L} 0.11 195)`,  // sky/teal
    '--chart-4': `oklch(${L} 0.14 150)`,  // green
    '--chart-5': `oklch(${L} 0.12 90)`,   // yellow-olive
    '--chart-6': `oklch(${L} 0.13 15)`,   // vermillion
  };
}

// ── The picker option lists (Settings → Appearance surfaces all of these) ──
export const CHART_PALETTE_DEFS = [
  // 2026-09-25 optimize-16 w1a (fix round): one spelling ("colour") on the
  // page, and the spec's "Colour-blind safe". 'default' is named Standard,
  // not "Platform": it sets only the non-service lines (--chart-1…6, which
  // follow the accent); every service keeps its own colour under all three.
  { id: 'default', name: 'Standard', desc: 'Lines that are not a service follow your accent colour.' },
  { id: 'colorblind', name: 'Colour-blind safe', desc: 'Fixed hues that stay distinct with colour-blindness.' },
  { id: 'vivid', name: 'Vivid', desc: 'The Standard hues, more saturated.' },
];

// Legacy (optimize-16): the old dark-variant vocabulary. No control renders
// it now — theme.js reads `darkVariant` ONCE to migrate a stored profile to
// the Dusk/Midnight modes. Kept exported so that migration and its tests have
// one definition of the two ids.
export const DARK_VARIANT_DEFS = [
  { id: 'slate-ink', name: 'Slate ink', desc: 'The standard dark surface.' },
  { id: 'true-black', name: 'True black', desc: 'Near-black surfaces — easier on OLED screens.' },
];

// Local fallback authority for the two NEW fields (not in profile.js's
// DEFAULT_PROFILE — see this module's header). Every render/handler site in
// appearance.js reads through these two helpers rather than each
// hand-rolling its own `|| 'default'`/`|| 'slate-ink'` literal.
export function chartPaletteOf(profile) {
  return (profile && profile.chartPalette) || 'default';
}
export function darkVariantOf(profile) {
  return (profile && profile.darkVariant) || 'slate-ink';
}

// ── applyAppearanceVars(profile, theme) ─────────────────────────────────────
// Call AFTER theme.js's applyTheme(theme) AND profile.js's applyProfile(profile)
// — see appearance.js's reapplyThemeAndProfile(). Writes the inline overrides
// for density (always, theme-independent) + dark-variant/chart-palette (only
// when theme is known, since they need the resolved mode / live accent hue).
/**
 * The stored Customizer fields when the caller did not hand them in (app.js
 * boot calls this with (profile, theme) only). Tolerant: no storage, bad JSON
 * or a missing key all read as the defaults.
 */
function storedCustom() {
  try {
    return JSON.parse(localStorage.getItem('sa_appearance') || 'null');
  } catch (_error) {
    return null;
  }
}

export function applyAppearanceVars(profile, theme, appearance) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  if (!root.style || typeof root.style.setProperty !== 'function') return;

  const motion = motionVars(profile && profile.motionId);
  const density = densityVars(profile && profile.density);
  const custom = customVars(loadCustom(appearance || storedCustom()));
  const vars = {
    ...density,
    ...motion,
    ...custom,
  };
  // Colour-blind safe (profile.chartPalette 'colorblind') also stamps
  // html[data-cvd="on"]: the kernel adds marker shapes, a dash and direct end
  // labels, and 06-platform-hues.css swaps the service colours.
  if (root.dataset) {
    if (chartPaletteOf(profile) === 'colorblind') root.dataset.cvd = 'on';
    else delete root.dataset.cvd;
  }

  // Clear any motion/density override the ACTIVE profile does not itself
  // set — see MOTION_KEYS/DENSITY_KEYS above. Guarded because the no-DOM
  // unit-test stubs implement only setProperty.
  if (typeof root.style.removeProperty === 'function') {
    for (const key of MOTION_KEYS) {
      if (!(key in motion)) root.style.removeProperty(key);
    }
    for (const key of DENSITY_KEYS) {
      if (!(key in density)) root.style.removeProperty(key);
    }
    // 1.6 B4: a Customizer dial back at its default is REMOVED, so 01-tokens.css
    // §9 stands (the same restore-don't-rewrite rule MOTION_KEYS follows).
    for (const key of CUSTOM_VAR_KEYS) {
      if (!(key in custom)) root.style.removeProperty(key);
    }
  }

  if (theme) {
    const isDark = root.dataset.mode === 'dark'
      || theme.mode === 'dark'
      || (theme.mode === 'system' && typeof window !== 'undefined' && window.matchMedia
        && window.matchMedia('(prefers-color-scheme: dark)').matches);

    // optimize-16: no surface token is written here any more — Midnight is a
    // theme mode painted by CSS. Clear any inline leftovers (see above).
    if (typeof root.style.removeProperty === 'function') {
      for (const key of DARK_VARIANT_SF_KEYS) root.style.removeProperty(key);
    }

    const palette = chartPaletteOf(profile);
    if (palette === 'vivid') {
      // Compose vivid's chroma/L bump with the LIVE accent hue (theme.js
      // owns hue resolution — preset vs custom — so reuse its themeVars()
      // rather than re-deriving preset lookup here).
      const live = themeVars(theme);
      // live['--accent'] is `oklch(L C H)` (or a plain literal for chroma-0
      // mono/contrast presets) — pull H out of the accent rather than
      // re-resolving the preset, so vivid always matches whatever accent is
      // ACTUALLY live, custom or preset.
      const hueMatch = /oklch\([^)]*?\s([\d.]+)\)$/.exec(live['--accent'] || '');
      const hue = hueMatch ? hueMatch[1] : 240;
      const L = isDark ? '74%' : '56%';
      Object.assign(vars, {
        '--chart-1': live['--accent'],
        '--chart-2': `oklch(${L} 0.19 195)`,
        '--chart-3': `oklch(${L} 0.22 calc(${hue} + 45))`,
        '--chart-4': `oklch(${L} 0.22 calc(${hue} + 90))`,
        '--chart-5': `oklch(${L} 0.22 calc(${hue} + 135))`,
        '--chart-6': `oklch(${L} 0.22 calc(${hue} + 180))`,
      });
    } else if (palette === 'colorblind') {
      Object.assign(vars, colorblindChartVars(isDark));
    }
    // 'default' -> no chart-* override, theme.js's own ramp stands.
  }

  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
}
