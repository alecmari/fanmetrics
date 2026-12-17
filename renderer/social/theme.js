/* PORT · U-06 · the accent engine. theme.js owns WHICH seed is live and the
   legacy token family; the engine owns the RAIL, the WCAG solvers, the reserve
   guard and the ratified accent tokens. One rail definition, imported — never
   a second copy of the ten seeds. */
import {
  RAIL,
  ACCENT_DEFAULT,
  seedOf,
  solveFill,
  relLum,
  applyAccent,
  FILL_L0,
  CHROMA_CEIL,
} from './components/accent-engine.js';
/* B-2 · the material's resolver, called at the END of applyTheme so a mode
   flip re-resolves the per-theme half of the glass token set. glass.js is a
   LEAF (it imports nothing), so this arrow creates no cycle. */
import { glassResolve, setGlassA11y } from './components/glass.js';

const STORAGE_KEY = 'sa_theme';

/* PORT · U-06 · O1 (owner-approved, register S3): the product opens on
   AMETHYST, h296 c.175 — the "PURPLE first impression". The seed itself lives
   in the engine's rail and is read from there, never re-typed here.

   WHY THE DEFAULT IS CARRIED AS `custom` + THE SEED'S OWN NUMBERS, and not as
   `preset: 'amethyst'` — this is a reconciliation, and it is worth stating so
   nobody "tidies" it back:

     · The rail resolves by name (see PRESETS below), so `preset: 'amethyst'`
       would produce exactly the same accent. It would ALSO leave the legacy
       Settings ▸ Appearance swatch row with nothing selected and its hue /
       chroma sliders reading indigo's 234 / .15 while the app painted 296 /
       .175, because that screen resolves both from THEME_PRESETS and falls
       back to index 1. A control that displays a colour the product is not
       using is worse than a control that displays no name.
     · THEME_PRESETS cannot simply grow the ten rail seeds: its length is a
       pinned surface (tests/settings-screen.test.js:917 — "7 named accent
       presets + the Custom indicator"), and tests/ is not this unit's tree.
     · Carried this way every control tells the truth: the Custom swatch is
       lit, both sliders read 296 / .175, and the painted accent is amethyst.

   The rail's own named UI is U-07's `#appearance` panel, which renders RAIL
   straight from the engine and sets `preset` to a seed id. SD-U06-4 flips this
   line back to `preset: ACCENT_DEFAULT` the moment that panel is the accent
   control and the legacy swatch row is retired. */
const DEFAULT_SEED = seedOf(ACCENT_DEFAULT);
const DEFAULT_THEME = {
  mode: 'light',
  /* optimize-16 (owner decision 2026-09-24): which dark the 'dark' mode is —
     'dusk' (the lifted slate ladder) or 'midnight' (near-black). Kept apart
     from `mode` on purpose: `mode` stays light/dark/system so every reader
     of it (the pre-paint loader, the settings validator, glass, the accent
     solve) is unchanged, and Midnight is simply a dark with a tone. */
  darkTone: 'dusk',
  preset: 'custom',
  customHue: DEFAULT_SEED.h,
  customChroma: DEFAULT_SEED.c,
  cardStyle: 'outlined',
};

/* THEME_PRESETS — the legacy Settings ▸ Appearance swatch row. SEVEN entries,
 * and seven is a pinned surface (tests/settings-screen.test.js:917). The ten
 * rail seeds are deliberately NOT here: they are the PORT's accent vocabulary,
 * they live in the engine, and U-07's `#appearance` panel renders them from
 * there. See PRESETS below for the resolution map, which does carry both.
 *
 * Neither `mono` nor `contrast` has a rail counterpart and neither may be
 * dropped: they are the only chroma-0 seeds in the tree, and the whole
 * "collapse the non-semantic categoricals to grey" rule (--secondary,
 * --status-beta, --geo-*, the chart hexagon) keys off C === 0. The rail's
 * `graphite` is NEAR-monochrome (c .030), not monochrome.
 */
export const THEME_PRESETS = [
  { id: 'cyan', name: 'Cyan', hue: 200, chroma: 0.14 },
  // CANON 2026-07-07 (Direction C "Signal", owner ruling — supersedes the
  // 2026-07-01 indigo-282 mockup migration in the hue dimension only):
  // accent demoted by hue-shift alone, 282→240; chroma held at 0.176 exactly
  // per THEME-REFRESH-OPTIONS.md. Dark accent stays pinned at L=72% by the
  // architecture; only hue moved. See docs/v5-redesign/THEME-REFRESH-OPTIONS.md.
  // KICKOFF §4.2 TOKEN MIGRATION (2026-07-23, UNIT 0): moved again,
  // hue 240→234, chroma 0.176→0.15. L values / clampLForWhiteInk untouched.
  { id: 'indigo', name: 'Indigo', hue: 234, chroma: 0.15 },
  { id: 'emerald', name: 'Emerald', hue: 155, chroma: 0.14 },
  { id: 'amber', name: 'Warm Amber', hue: 70, chroma: 0.16 },
  { id: 'magenta', name: 'Magenta', hue: 345, chroma: 0.16 },
  { id: 'mono', name: 'Monochrome', hue: 240, chroma: 0.0 },
  { id: 'contrast', name: 'High Contrast', hue: 0, chroma: 0.0, highContrast: true },
];

/* The RESOLUTION map — every seed name that may appear in a persisted
   `sa_theme`, legacy or rail. The rail is adapted to this table's shape: `h`/`c`
   are the engine's names for the same two numbers, nothing is re-declared, only
   re-keyed, and L never appears in a seed because it is SYSTEM-OWNED (S3).
   A rail seed therefore resolves and paints correctly the moment U-07's panel
   writes one, without that panel having to teach this file anything. */
const RAIL_PRESETS = RAIL.map((s) => ({ id: s.id, name: s.name, hue: s.h, chroma: s.c, note: s.note }));

const PRESETS = Object.fromEntries(
  THEME_PRESETS.concat(RAIL_PRESETS).map((p) => [p.id, p]),
);

// W-FIXWAVE (motion cluster, tokens-grammar.C1): 'flat' (Elevated — soft drop
// shadow, no border) and 'glass' (Frosted — blur + inset highlight) are DELETED.
// Both emitted exactly the banned recipes: static floating card shadows, and a
// blur(16px) saturate(1.4) backdrop-filter glass surface. Q30 already removed
// the Settings control, but removing a control does not remove a capability —
// see themeVars() for why the branches had to go too.
//
// Outlined is now the only card style: a 1px hairline edge, no shadow, no blur.
export const CARD_STYLES = [
  { id: 'outlined', name: 'Outlined', desc: 'Crisp 1px edges' },
];

function resolveMode(theme) {
  if (theme.mode === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme.mode === 'dark' ? 'dark' : 'light';
}

/* ── THE FOUR MODES (optimize-16, owner decision 2026-09-24) ─────────────────
   Four peer choices in one segmented control. The ids are what the controls
   emit; the names are the product's words for them.
     light    → Daylight   { mode: 'light' }
     dark     → Dusk       { mode: 'dark', darkTone: 'dusk' }
     midnight → Midnight   { mode: 'dark', darkTone: 'midnight' }
     system   → System     { mode: 'system' } — follows macOS Light/Dark, and
                           its dark is always Dusk. */
export const THEME_CHOICES = Object.freeze([
  Object.freeze({ id: 'light', name: 'Daylight' }),
  Object.freeze({ id: 'dark', name: 'Dusk' }),
  Object.freeze({ id: 'midnight', name: 'Midnight' }),
  Object.freeze({ id: 'system', name: 'System' }),
]);
export const THEME_CHOICE_IDS = Object.freeze(THEME_CHOICES.map((c) => c.id));

/** The choice a stored theme currently is. */
export function themeChoiceOf(theme) {
  const t = theme || {};
  if (t.mode === 'system') return 'system';
  if (t.mode === 'dark') return t.darkTone === 'midnight' ? 'midnight' : 'dark';
  return 'light';
}

/** The product name of a choice id ('dark' → 'Dusk'). */
export function themeChoiceName(id) {
  const hit = THEME_CHOICES.find((c) => c.id === id);
  return hit ? hit.name : '';
}

/** A theme with `choice` applied. Unknown choices return the theme unchanged. */
export function themeFromChoice(theme, choice) {
  const t = { ...(theme || {}) };
  switch (choice) {
    case 'light': return { ...t, mode: 'light' };
    case 'dark': return { ...t, mode: 'dark', darkTone: 'dusk' };
    case 'midnight': return { ...t, mode: 'dark', darkTone: 'midnight' };
    case 'system': return { ...t, mode: 'system' };
    default: return t;
  }
}

/** 'midnight' when the painted mode is Midnight, else null. System is never
    Midnight — its dark is Dusk by the owner's ruling. */
export function resolveTone(theme) {
  const t = theme || {};
  return (t.mode === 'dark' && t.darkTone === 'midnight') ? 'midnight' : null;
}

/* THE ONE-TIME MIGRATION. Before the four modes, near-black lived in
   `sa_profile.darkVariant` ('true-black' | 'slate-ink'), a sub-setting of
   dark. A stored theme with no `darkTone` predates the ruling: its tone is
   read from that old field once, then written back, so the answer is stable
   (a later Dusk choice can never be re-migrated to Midnight). The old profile
   field is left in place — nothing is deleted. */
function migrateDarkTone(parsed) {
  if (parsed && typeof parsed.darkTone === 'string') return null;
  let variant = null;
  try {
    const raw = localStorage.getItem('sa_profile');
    const profile = raw ? JSON.parse(raw) : null;
    variant = profile && typeof profile.darkVariant === 'string' ? profile.darkVariant : null;
  } catch (_) {
    variant = null;
  }
  return variant === 'true-black' ? 'midnight' : 'dusk';
}

function resolvePreset(theme) {
  if (theme.preset === 'custom') {
    return {
      // CANON 2026-07-07 (Direction C "Signal"): default custom-hue fallback
      // moves with the indigo preset's hue-shift (282→240); chroma unchanged.
      // KICKOFF §4.2 TOKEN MIGRATION (2026-07-23, UNIT 0): moved again with
      // the indigo preset, 240→234 / 0.176→0.15.
      // PORT · U-06: and again with the accent ruling — a custom accent that
      // has never been dragged starts where the eye already is, which is now
      // the default rail seed, not the retired indigo.
      hue: theme.customHue ?? seedOf(ACCENT_DEFAULT).h,
      chroma: theme.customChroma ?? seedOf(ACCENT_DEFAULT).c,
      highContrast: false,
    };
  }
  return PRESETS[theme.preset] || PRESETS[ACCENT_DEFAULT];
}

export function loadTheme() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_THEME };
    const parsed = JSON.parse(raw);
    const theme = { ...DEFAULT_THEME, ...parsed };
    const migrated = migrateDarkTone(parsed);
    if (migrated) {
      theme.darkTone = migrated;
      saveTheme(theme);
    }
    return theme;
  } catch (_error) {
    return { ...DEFAULT_THEME };
  }
}

export function saveTheme(theme) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(theme));
  } catch (_error) {
    // Ignore local storage write failures so theme changes remain non-blocking.
  }
}

// ---------------------------------------------------------------------------
// §2.2 Accent lightness clamp (measured-contrast approach).
//
// Converts an oklch(L C H) to an approximate WCAG relative luminance via the
// linear-sRGB pipeline: oklch → oklab → linear-sRGB → Y (relative luminance).
// This is an approximation that uses the OKLab-to-linear-sRGB matrix and the
// sRGB inverse-gamma. It is accurate enough to replicate the spec's results
// (±0.002 contrast ratio vs the spec's cited values), and the spec itself uses
// "measured contrast" — this is the measurement.
//
// Returns the WCAG 2.1 contrast ratio of foreground relative luminance fgLum
// on background relative luminance bgLum.
function wcagContrast(fgLum, bgLum) {
  const light = Math.max(fgLum, bgLum) + 0.05;
  const dark = Math.min(fgLum, bgLum) + 0.05;
  return light / dark;
}

// OKLab (L,a,b) → linear sRGB (r,g,b)
function oklabToLinearRGB(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

// linear sRGB component → relative luminance contribution
function linearToLum(c) {
  const v = Math.max(0, Math.min(1, c));
  return v;
}

// oklch(L C H) → WCAG relative luminance (approximation; accurate ±0.003)
function oklchToRelLum(L, C, H) {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);
  const [r, g, bl] = oklabToLinearRGB(L, a, b);
  // linearToLum is identity clamped to [0,1]
  const rL = linearToLum(r);
  const gL = linearToLum(g);
  const blL = linearToLum(bl);
  // WCAG relative luminance from linear sRGB
  return 0.2126 * rL + 0.7152 * gL + 0.0722 * blL;
}

// §2.2 · `clampLForWhiteInk(startL, C, H)` — RETIRED BY PORT · U-06.
//
// It clamped L so white ink on oklch(L C H) held 4.55:1, stepping down 0.005
// at a time from startL and skipping pure-neutral accents. Its replacement is
// components/accent-engine.js's `solveFill()`: the same algorithm at the RULED
// floor of 4.6 (register S3), returning `{ L, moved }` so the Appearance panel
// can disclose a clamp instead of silently moving the owner's colour. See the
// L_a comment in themeVars() below.
//
// The tombstone stays because the name is cited in prose that is not this
// unit's to edit — styles/00-base.css:212, tests/fw-ink-worst-case-contrast
// .test.js:22 and tests/admin-badge-contrast.test.js:25 — and a reader who
// greps for it should land on what happened to it, not on nothing.
// `clampLForTextOnBg()` below is the SURVIVING sibling and mirrors its shape;
// it solves the opposite pairing (accent AS ink) and is still live.

// FW-REMEDIATION (2026-07-24): clamp L so oklch(L C H) works as TEXT on an
// opaque background of known relative luminance. Mirrors clampLForWhiteInk's
// shape (step L down 0.005 at a time from a starting value, bail at 0.20,
// pure-neutral accents skip the clamp) but solves the OPPOSITE pairing: white
// ink ON the accent vs the accent AS ink on the substrate. The two are not
// interchangeable — clampLForWhiteInk(0.54) leaves the default accent at
// 4.29:1 as 12.5px link text on --bg, which is exactly what the populated-data
// axe sweep caught on Today's "why?" / "Open in Explore" controls.
function clampLForTextOnBg(startL, C, H, bgLum, target) {
  // Rounded to 4dp: the 0.005 step accumulates float noise (0.54 - 10 steps =
  // 0.4900000000000001), and this value is interpolated straight into a CSS
  // oklch() string that ends up in an inline style attribute.
  const round4 = (n) => Number(n.toFixed(4));
  if (C === 0) return round4(startL);
  let L = startL;
  while (L > 0.20) {
    if (wcagContrast(oklchToRelLum(L, C, H), bgLum) >= target) return round4(L);
    L -= 0.005;
  }
  return round4(L);
}

// RES-A (POLISH ITER-1 · B124(c)) — the SMALL-TEXT sibling of the clamp above,
// for the dark branch. On a dark substrate contrast RISES with L, so the light
// branch's "step down" solver cannot reach a higher target here; this mirrors
// its shape exactly in the opposite direction (0.005 steps, bail at 0.98,
// pure-neutral accents skip the solve, 4dp rounding for the inline string).
function raiseLForTextOnBg(startL, C, H, bgLum, target) {
  const round4 = (n) => Number(n.toFixed(4));
  if (C === 0) return round4(startL);
  let L = startL;
  while (L < 0.98) {
    if (wcagContrast(oklchToRelLum(L, C, H), bgLum) >= target) return round4(L);
    L += 0.005;
  }
  return round4(L);
}

/* RES-A (POLISH ITER-1 · B124(c)) — THE TWO ACCENT-AS-INK TARGETS.
 *
 * DESIGN-STANDARD §5 states the contrast rule as two numbers, not one:
 * "4.5:1 minimum, 7:1 target for small text". The accent family had a solver
 * for the MINIMUM only (`--accent-text`, solved at 4.6 — the floor plus the
 * engine's ruled 0.1 headroom), and every accent-coloured node inherited it
 * regardless of size. That is right for accent ink at >=12px and wrong below
 * it: measured live on TODAY, `.crow .cg.k` ("0d", 10.5px mono, the Collectors
 * grade) sat at 5.53:1 light / 6.82:1 dark — over the floor, under the target.
 *
 * The fix is a SECOND solved token, not a moved one. Raising `--accent-text`
 * itself would darken (light) / lighten (dark) accent ink app-wide, including
 * the >=12px link-style controls the 4.6 solve was ratified for, and the
 * ratified `--accent` is owner-ruled unchangeable. So:
 *
 *   --accent-text        target 4.6  — accent ink at >=12px (UNCHANGED)
 *   --accent-text-small  target 7.0  — accent ink at <=11.5px
 *
 * Same hue, same chroma, same substrate reference, same solver shape — only
 * the target moves. Enumerated consumers are listed in 00-base.css beside the
 * :root fallback, and the live rule is enforced by
 * ops/rig/assertions/type-ladder.js §F in whichever mode the rig runs. */
export const ACCENT_TEXT_TARGET = 4.6;
export const ACCENT_TEXT_SMALL_TARGET = 7;

/* The contrast solvers have one deliberately mirrored source of truth:
 * 00-base.css's painted --sf-* ladders. This must NEVER be derived from the
 * legacy --bg/--surface values below: applyTheme() bridges those names to the
 * CSS ladder, so their previous formulae were dead values that did not paint.
 *
 * tests/theme-solver-grounds.test.js source-inspects both CSS mode blocks and
 * proves themeVars' compatibility aliases still equal these numbers. Keep the
 * mirror literal and that test together; a generated import would add boot
 * coupling for six static CSS declarations. */
const _SOLVER_GROUND = Object.freeze({
  light: Object.freeze({
    '--sf-sunken-2': Object.freeze({ L: 0.93, C: 0.0108, H: 91 }),
    '--sf-sunken': Object.freeze({ L: 0.948, C: 0.0081, H: 91 }),
    '--sf-base': Object.freeze({ L: 0.964, C: 0.0045, H: 91 }),
    '--sf-raised': Object.freeze({ L: 0.982, C: 0.0025, H: 91 }),
    '--sf-raised-2': Object.freeze({ L: 0.993, C: 0.0013, H: 91 }),
  }),
  /* optimize-16: Dusk, the lifted dark ladder (00-base.css html[data-mode=
     "dark"]). Midnight's near-black substrate only makes light ink MORE
     legible, so the solver keeps grounding dark against Dusk — the harder
     case of the two. */
  dark: Object.freeze({
    '--sf-sunken-2': Object.freeze({ L: 0.125, C: 0.010, H: 264 }),
    '--sf-sunken': Object.freeze({ L: 0.155, C: 0.011, H: 264 }),
    '--sf-base': Object.freeze({ L: 0.18, C: 0.012, H: 264 }),
    '--sf-raised': Object.freeze({ L: 0.23, C: 0.014, H: 264 }),
    '--sf-raised-2': Object.freeze({ L: 0.275, C: 0.015, H: 264 }),
  }),
});

function groundLuminance(mode, rung) {
  const ground = _SOLVER_GROUND[mode][rung];
  return oklchToRelLum(ground.L, ground.C, ground.H);
}

function groundOklch(ground) {
  return `oklch(${Number((ground.L * 100).toFixed(4))}% ${ground.C.toFixed(4)} ${ground.H})`;
}

function assignPaintedLegacySurfaceAliases(vars, mode) {
  const ground = _SOLVER_GROUND[mode];
  vars['--bg'] = groundOklch(ground['--sf-base']);
  vars['--bg-2'] = groundOklch(ground['--sf-sunken']);
  vars['--bg-3'] = groundOklch(ground['--sf-sunken-2']);
  // 1.9 F1: --surface/--surface-2 are retired (call sites read --sf-raised/-2).
}

// themeVars() is the COMPLETE resolved token map for a theme — all 74 names
// (85 before the 1.9 token work retired names; 84 until RES-A minted
// --accent-text-small).
//
// PORT · U-02 note: it is no longer the same thing as "what gets painted".
// applyTheme() below now writes only the 23 computed names plus the 5 bridge
// pointers; the rest are owned by 00-base.css's html[data-mode] ladders.
// (1.9 F1 retired --surface/-2, --border/-2 and the --radius-* quad: they are
// no longer keys here, bridges or CSS names.)
// The full map is still the right shape for this function, because it is what
// callers actually want: appearance-vars.js reads the live --accent out of it
// to compose the Vivid chart palette. Its legacy surface aliases are emitted
// from _SOLVER_GROUND so callers see the same ladder CSS actually paints.
export function themeVars(theme) {
  const preset = resolvePreset(theme);
  const hue = theme.customHue ?? preset.hue;
  const chroma = theme.customChroma ?? preset.chroma;
  const dark = resolveMode(theme) === 'dark';
  const highContrast = preset.highContrast === true;
  // NOTE: `theme.cardStyle` is deliberately NOT read here any more — see the
  // card-token block near the end of this function (W-FIXWAVE tokens-grammar.C1).
  // CANON 2026-07-07 (Direction C "Signal", owner ruling — supersedes the
  // 2026-07-01 "fold the accent hue into every neutral" formula that made
  // --bg/--surface/--border/--text/--grid/shadows/card-border all carry the
  // live accent's hue at up to chroma*0.35 (≈0.062 for the old hue-282
  // indigo preset — a visibly lavender-tinted "neutral"). Structural
  // neutrals now pin to a FIXED near-neutral hue (250) and a FIXED low
  // chroma budget, independent of whichever accent hue/preset is active —
  // this is the actual "cut substrate chroma ~70%, pin hue ~250" instruction
  // (THEME-REFRESH-OPTIONS.md Direction C token plan). The accent family
  // itself (--accent/--accent-2/--accent-tint*/--accent-ink/--accent-glow),
  // the chart ramp, and the geo ramp are UNCHANGED by this — they correctly
  // continue to derive from the live accent hue/chroma (`hue`/`chroma`
  // below), only the "neutral" substrate stops doing so. Values below match
  // 00-base.css's :root fallback exactly (light) and this file's own dark
  // branch target (Direction C, spec line 63) so the pre-paint fallback and
  // the post-boot inline styles never diverge again.
  const neutralHue = 250;
  const neutralTint = 0.007; // fixed low chroma budget for ALL structural neutrals
  const vars = {};
  const H = Number(neutralHue);
  const C = Number(chroma);
  const solverMode = dark ? 'dark' : 'light';

  // Compatibility only: applyTheme() still writes bridge pointers for these
  // three legacy names (--bg/-2/-3). Keeping them in themeVars is required for callers, but
  // they now describe those bridge targets instead of a second, unpainted
  // neutral ladder.
  assignPaintedLegacySurfaceAliases(vars, solverMode);

  // ── §2.2 Accent lightness clamp ──────────────────────────────────────────
  // L_a: the light-mode accent fill lightness, solved so white ink clears the
  // floor ON it. Used ONLY by the light branch — dark pins its own L.
  //
  // PORT · U-06: this is now the ENGINE'S solver at the ENGINE'S ruled floor
  // (FLOOR 4.6 from L0 .545), not clampLForWhiteInk's 4.55 from .54. The two
  // are the same algorithm — step L down 0.005 until white ink clears — so
  // this is a floor raise, never a lowering: every seed the old clamp passed
  // still passes, and the seeds that only just cleared 4.55 now clear 4.6.
  // register S3: "FLOOR = 4.6 — deliberately +0.1 over 4.5 for headroom."
  // clampLForWhiteInk is retained above as the documented predecessor and is
  // still the shape clampLForTextOnBg mirrors.
  const L_a = C > 0
    ? solveFill(FILL_L0.light, Math.min(C, CHROMA_CEIL), Number(hue), relLum(0.99, 0.004, Number(hue))).L
    : 0.54;

  // ── §2.2 Contrast-aware --accent-ink ─────────────────────────────────────
  // Belt-and-suspenders: even after the clamp, verify the ink by measurement.
  // In light mode the clamp guarantees the white branch; this is the safety net.
  function computeAccentInkLight(La, c, h) {
    if (c === 0) return 'oklch(99% 0 0)'; // mono/contrast: near-white on near-black accent
    const whiteLum = oklchToRelLum(0.99, 0, 0);
    const accentLum = oklchToRelLum(La, c, h);
    if (wcagContrast(whiteLum, accentLum) >= 4.5) {
      return 'oklch(99% 0 0)';
    }
    return `oklch(20% ${Number(c * 0.4).toFixed(4)} ${Number(h)})`;
  }

  if (dark) {
    // ── Legacy surface aliases ──────────────────────────────────────────────
    // Assigned above from the painted dark --sf-* ladder. Do not reintroduce
    // formulas here: applyTheme() never paints those formulas.
    // ── Grid ─────────────────────────────────────────────────────────────────
    // (1.9 F1: --border/--border-2 retired; rules are --rule/--rule-strong in CSS.)
    vars['--grid'] = `oklch(32% 0.012 ${H} / 0.55)`;
    // ── Text ─────────────────────────────────────────────────────────────────
    vars['--text'] = highContrast ? 'oklch(99% 0 0)' : `oklch(96% ${(neutralTint * 0.15).toFixed(4)} ${H})`;
    vars['--text-2'] = highContrast ? 'oklch(85% 0 0)' : `oklch(72% ${(neutralTint * 0.2).toFixed(4)} ${H})`;
    // a11y (C-polish-56 / axe): muted/tertiary text at L=56% measured only
    // ~4.0–4.3:1 on the dark surfaces (below WCAG AA 4.5:1). L=62% clears AA on
    // every dark background (bg/bg-2/surface/surface-2 all ≥4.6:1) while staying
    // visibly dimmer than --text-2 (72%), so the 3-tier text hierarchy holds.
    // Re-measured against the re-anchored (12%-pinned, de-tinted) substrate —
    // still clears AA with even more headroom than the old 14.5% ladder since
    // de-tinting raises neutral-vs-text contrast (see T0 handoff note).
    vars['--text-3'] = highContrast ? 'oklch(65% 0 0)' : `oklch(62% ${(neutralTint * 0.25).toFixed(4)} ${H})`;
    // ── Accent family ────────────────────────────────────────────────────────
    vars['--accent'] = C > 0 ? `oklch(72% ${C} ${Number(hue)})` : 'oklch(99% 0 0)';
    vars['--accent-2'] = C > 0 ? `oklch(62% ${C} ${Number(hue)})` : 'oklch(85% 0 0)';
    vars['--accent-tint'] = C > 0 ? `oklch(72% ${C} ${Number(hue)} / 0.14)` : 'oklch(99% 0 0 / 0.10)';
    vars['--accent-tint-2'] = C > 0 ? `oklch(72% ${C} ${Number(hue)} / 0.22)` : 'oklch(99% 0 0 / 0.16)';
    // Dark mode accent (L=72%) → dark ink always clears >6:1 against L=72%
    vars['--accent-ink'] = C > 0 ? `oklch(18% ${Number(C * 0.5).toFixed(4)} ${Number(hue)})` : 'oklch(10% 0 0)';
    vars['--accent-glow'] = C > 0 ? `oklch(72% ${C} ${Number(hue)} / 0.30)` : 'oklch(99% 0 0 / 0.12)';
    // FW-REMEDIATION (2026-07-24): --accent-text — dark mode needs no clamp,
    // so this is deliberately "text = fill" (the same shape the semantic
    // good/warn/bad/info tokens already use in this branch). Plain --accent
    // (L=72%) measured 7.33-8.37:1 as text against every dark substrate
    // (--bg 8.37, --bg-2 8.18, --surface 7.87, --surface-2 7.33, --bg-3 7.40),
    // well clear of AA. Defined here so consumers can use one token in both
    // modes instead of an html[data-mode] fork.
    vars['--accent-text'] = vars['--accent'];
    // RES-A (B124(c)): --accent-text-small — the <=11.5px sibling. The note
    // above is true against themeVars' OWN --bg (12%); against the ladder the
    // compositor actually paints it is not. Measured live on TODAY in real
    // dark (sa_theme.mode + reload), `.crow .cg.k` at 10.5px reads 6.82:1 on
    // --sf-base — over AA, UNDER §5's 7:1 small-text target. Solved UP from
    // the same L=72% fill against the lightest content rung (--sf-raised-2),
    // so every darker rung is automatically safe. Default amethyst lands at
    // L=76.5%, i.e. still unmistakably the accent, 4.5% brighter.
    vars['--accent-text-small'] = C > 0
      ? `oklch(${raiseLForTextOnBg(0.72, C, Number(hue),
          groundLuminance('dark', '--sf-raised-2'),
          ACCENT_TEXT_SMALL_TARGET)} ${C} ${Number(hue)})`
      : vars['--accent-text'];
    // OE-U3: --accent-tint-ink — the AA-safe color for TEXT sitting on the
    // --accent-tint/-2 background (e.g. .imp-status-busy/.imp-status-previewed),
    // distinct from --accent-ink (which is calibrated for text on a SOLID
    // --accent fill, e.g. .btn.primary, and is the wrong geometry here — at
    // the default indigo preset --accent-ink resolves to near-white, which
    // would be near-invisible on a light accent tint). Dark mode is NOT
    // "ink = fill" here, unlike good/warn/bad/info/warn-static above —
    // plain --accent (L=72%) live-verified to FAIL AA (4.07-4.38:1) against
    // every real consumer (.sig-tile, .sig-rings-core, .coach-mark,
    // .adm-denied-tile, .cmp-range-pill.is-active, .health-row-glyph--system)
    // at their real 10-14% tint alphas over --bg-2. L=84% clears every one
    // with margin (5.84-7.51:1) — found via live iteration in a real
    // Electron window (hand OKLCH/luminance math for this two-step
    // color-mix-then-paint-composite case repeatedly disagreed with the
    // real browser and is not trustworthy for this token).
    vars['--accent-tint-ink'] = C > 0 ? `oklch(84% ${C} ${Number(hue)})` : 'oklch(99% 0 0)';
    // ── Semantic fills (dark) — CANON 2026-07-01: mockup 2A up/down/warn ──────
    // #41D88E / #FB6E72 / #F5B73C converted to oklch (see DESIGN-SYSTEM-CLAUDE-
    // EXTRACT §2A). Ink = fill in dark (sits on the matching tint).
    vars['--good'] = 'oklch(78.6% 0.165 157)';
    vars['--good-ink'] = 'oklch(78.6% 0.165 157)'; // dark: ink = fill (clears AA on tint)
    vars['--warn'] = 'oklch(81.7% 0.15 80)';
    vars['--warn-ink'] = 'oklch(81.7% 0.15 80)';
    vars['--bad'] = 'oklch(71.1% 0.173 21)';
    vars['--bad-ink'] = 'oklch(71.1% 0.173 21)';
    vars['--info'] = 'oklch(72% 0.14 245)';
    vars['--info-ink'] = 'oklch(72% 0.14 245)';
    // warn-static is mode-invariant (same both modes)
    vars['--warn-static'] = 'oklch(70% 0.15 70)';
    // OE-U3: dark ink is BRIGHTER than --warn-static itself (70%), unlike
    // good/warn/bad/info's "ink = fill" precedent — those bases already sit
    // at 72-82% L (bright enough against their own diluted tint), but
    // warn-static's 70% is NOT quite enough headroom once diluted into a
    // 10-20% tint over the dark substrate. Live-verified in a real Electron
    // window (not hand math — this app's two-step color-mix-then-paint-
    // composite behavior did not match any hand-rolled OKLCH-space or
    // luminance-space mixing model tried) against every real dark-mode
    // consumer (.badge.amber, .alert-banner, .exp-flask, .cr-icon.warn,
    // .locked-icon, .os-chip.os-linux, .co-icon, .cmp-error-tile,
    // .log-line.level-warn .log-level) — 80% clears AA at every one with
    // margin (4.61-6.86:1); the previous ink=fill (70%) failed 2 of them
    // live (.badge.amber 4.44:1, .alert-banner 4.18:1).
    vars['--warn-static-ink'] = 'oklch(80% 0.15 70)';
    // ── --secondary (static teal) ────────────────────────────────────────────
    // Non-semantic: collapse to grey under chroma===0 (§2.4 global rule)
    if (C === 0) {
      vars['--secondary'] = 'oklch(64% 0 0)';
      vars['--secondary-ink'] = 'oklch(64% 0 0)'; // dark: ink = fill
    } else {
      vars['--secondary'] = 'oklch(72% 0.12 195)';
      vars['--secondary-ink'] = 'oklch(72% 0.12 195)'; // dark: ink = fill
    }
    // ── --status-beta (static magenta categorical) ───────────────────────────
    if (C === 0) {
      vars['--status-beta'] = 'oklch(70% 0 0)';
      vars['--status-beta-ink'] = 'oklch(70% 0 0)';
    } else {
      vars['--status-beta'] = 'oklch(72% 0.15 320)';
      vars['--status-beta-ink'] = 'oklch(72% 0.15 320)';
    }
    // ── --hairline (KICKOFF §4.2, UNIT 0) — dark: ratified rgba(238,241,247,
    // .08), converted to oklch via the standard sRGB→OKLab pipeline (matches
    // 00-base.css's :root fallback comment/value exactly). ───────────────────
    vars['--hairline'] = 'oklch(95.76% 0.0087 264.52 / 0.08)';
    // ── CAMPAIGN ROSE (interim, KICKOFF §4.2) — OPEN-QUESTION, see
    // 00-base.css's matching comment for the full rationale. Dark source hex
    // C7-7E-95. Ink = fill (dark-mode precedent shared with --secondary/
    // --good/--warn/--bad/--status-beta above) — NOT live-contrast-verified
    // for this specific hue/tint. NEVER add --campaign-glow (ruling Q09). ───
    vars['--campaign'] = 'oklch(67.6% 0.095 359.6)';
    vars['--campaign-ink'] = 'oklch(67.6% 0.095 359.6)';
    vars['--campaign-tint'] = 'oklch(67.6% 0.095 359.6 / 0.14)';
    // ── Categorical chart ramp — Signal T2: chroma 0.15→0.17 (the desaturated
    // neutral substrate can carry more categorical saturation without the
    // "candy" effect it would have had on the old tinted substrate), hues
    // re-cut to an accent-aligned hexagon so chart-1 IS the live --accent hue
    // exactly (not a fixed offset from it) and chart-3..6 are placed at
    // +45/+90/+135/+180 from that same hue. chart-2 stays the fixed static
    // teal (H195) — colorblind-safety anchor, unchanged by accent/preset
    // choice. Net: every one of the 6 series is >=45° of hue apart from
    // every other (was 30–90° under the old +60/+150/-60/+210 spread, which
    // put chart-2(secondary H195) only 30–45° from its neighbors on some
    // presets) — verified by exhaustive pairwise check, see
    // scripts/measure-contrast.mjs's chart-on-substrate section. ───────────
    if (C === 0) {
      vars['--chart-1'] = vars['--accent']; // near-white in dark mono
      vars['--chart-2'] = 'oklch(64% 0 0)';
      vars['--chart-3'] = 'oklch(78% 0 0)';
      vars['--chart-4'] = 'oklch(52% 0 0)';
      vars['--chart-5'] = 'oklch(40% 0 0)';
      vars['--chart-6'] = 'oklch(88% 0 0)';
    } else {
      vars['--chart-1'] = vars['--accent'];
      vars['--chart-2'] = vars['--secondary'];
      vars['--chart-3'] = `oklch(70% 0.17 calc(${Number(hue)} + 45))`;
      vars['--chart-4'] = `oklch(70% 0.17 calc(${Number(hue)} + 90))`;
      vars['--chart-5'] = `oklch(70% 0.17 calc(${Number(hue)} + 135))`;
      vars['--chart-6'] = `oklch(70% 0.17 calc(${Number(hue)} + 180))`;
    }
    // ── Geo ramp — accent-hue-tied by design (sequential choropleth ramp,
    // NOT a "neutral" substrate token), so this uses the live `hue` directly,
    // never the de-tinted neutral `H` (T2 handoff: "already uses the live
    // accent chroma C... doesn't apply the substrate de-tint"). ─────────────
    if (C === 0) {
      vars['--geo-1'] = 'oklch(26% 0 0)';
      vars['--geo-2'] = 'oklch(42% 0 0)';
      vars['--geo-3'] = 'oklch(60% 0 0)';
      vars['--geo-4'] = 'oklch(80% 0 0)'; // NOT near-black accent, avoids 60→99 cliff
    } else {
      vars['--geo-1'] = `oklch(28% ${C * 0.5} ${Number(hue)})`;
      vars['--geo-2'] = `oklch(40% ${C * 0.7} ${Number(hue)})`;
      vars['--geo-3'] = `oklch(56% ${C * 0.9} ${Number(hue)})`;
      vars['--geo-4'] = vars['--accent'];
    }
    // ── Shadow ramp (mode-aware) ─────────────────────────────────────────────
    vars['--shadow-sm'] = '0 1px 2px oklch(0% 0 0 / 0.4), 0 1px 3px oklch(0% 0 0 / 0.35)';
    vars['--shadow-md'] = '0 6px 16px -8px oklch(0% 0 0 / 0.5), 0 2px 6px -3px oklch(0% 0 0 / 0.4)';
    vars['--shadow-xl'] = '0 28px 70px -20px oklch(0% 0 0 / 0.65), 0 8px 22px -10px oklch(0% 0 0 / 0.5)';
  } else {
    // ── Surfaces (light) — legacy aliases ───────────────────────────────────
    // Assigned above from the painted light --sf-* ladder. Do not reintroduce
    // a :root-fallback parity ladder here: that fallback is not the runtime
    // substrate and was the source of the false contrast solve.
    // ── Grid (light) ─────────────────────────────────────────────────────────
    vars['--grid'] = `oklch(88% ${(neutralTint * 0.857).toFixed(4)} ${H} / 0.55)`;
    // ── Text (light) ─────────────────────────────────────────────────────────
    vars['--text'] = highContrast ? 'oklch(4% 0 0)' : `oklch(18% ${(neutralTint * 1.143).toFixed(4)} ${H})`;
    vars['--text-2'] = highContrast ? 'oklch(28% 0 0)' : `oklch(42% ${(neutralTint * 1.143).toFixed(4)} ${H})`;
    // a11y (C-polish-56 / axe): muted/tertiary text at L=58% measured only
    // ~4.0–4.3:1 on the light surfaces (below WCAG AA 4.5:1). L=50% clears AA
    // on every light background (bg/surface/bg-2/bg-3 all ≥4.8:1) while staying
    // visibly lighter than --text-2 (42%), so the 3-tier text hierarchy holds.
    // Re-measured against the de-tinted substrate — clears AA with even more
    // headroom than before (de-tinting raises neutral-vs-text contrast).
    vars['--text-3'] = highContrast ? 'oklch(45% 0 0)' : `oklch(50% ${(neutralTint * 1.143).toFixed(4)} ${H})`;
    // ── Accent family (light) ────────────────────────────────────────────────
    // §2.2: L_a is the measured-contrast clamped lightness (≤0.54).
    vars['--accent'] = C > 0 ? `oklch(${L_a} ${C} ${Number(hue)})` : 'oklch(10% 0 0)';
    vars['--accent-2'] = C > 0 ? `oklch(${Math.max(0.10, L_a - 0.10)} ${C} ${Number(hue)})` : 'oklch(4% 0 0)';
    vars['--accent-tint'] = C > 0 ? `oklch(${L_a} ${C} ${Number(hue)} / 0.10)` : 'oklch(10% 0 0 / 0.08)';
    vars['--accent-tint-2'] = C > 0 ? `oklch(${L_a} ${C} ${Number(hue)} / 0.18)` : 'oklch(10% 0 0 / 0.16)';
    vars['--accent-ink'] = computeAccentInkLight(L_a, C, Number(hue));
    vars['--accent-glow'] = C > 0 ? `oklch(${L_a} ${C} ${Number(hue)} / 0.22)` : 'oklch(10% 0 0 / 0.08)';
    // FW-REMEDIATION (2026-07-24): --accent-text — the accent used as PLAIN
    // TEXT on the plain neutral substrate (quiet link-style controls such as
    // Today's "why?" and "Open in Explore →"). This is the third accent-as-ink
    // geometry, and the only one the family was missing: --accent-ink is text
    // on a SOLID accent fill, --accent-tint-ink is text on an accent TINT, and
    // neither answers "accent-colored text on --bg/--bg-2/--bg-3". The
    // populated-data axe sweep measured plain --accent at 4.29:1 on Today's
    // --bg card (below AA 4.5:1) — the ratified accent itself is NOT changed
    // (owner ruling: accent 234 default + customizable), only this dedicated
    // text alias is clamped. Clamped against --sf-sunken-2, the darkest light
    // substrate, so every lighter surface is automatically safe; swept
    // 0-330deg at chroma 0.08-0.20 (>=4.60:1 everywhere, worst case on
    // --sf-sunken-2). C === 0 (mono/high-contrast presets) inherits --accent, which
    // is already near-black.
    // RES-A (B124(c)): the substrate reference is hoisted to a local so the
    // two solves below cannot drift apart — same ground, same hue, same
    // chroma, only the TARGET differs (see ACCENT_TEXT_*_TARGET above).
    const lightInkGroundLum = groundLuminance('light', '--sf-sunken-2');
    vars['--accent-text'] = C > 0
      ? `oklch(${clampLForTextOnBg(L_a, C, Number(hue), lightInkGroundLum, ACCENT_TEXT_TARGET)} ${C} ${Number(hue)})`
      : vars['--accent'];
    // RES-A (B124(c)): --accent-text-small — the <=11.5px sibling, solved at
    // §5's 7:1 small-text TARGET instead of the 4.6 floor+headroom. Same
    // clamp, same ground (the darkest light rung, --sf-sunken-2 93%, so every
    // lighter surface is safe), same hue/chroma — only the target moves.
    // Default amethyst: 52.5% -> 43% L. Swept 0-350deg at chroma 0.08-0.20:
    // >=7.00:1 everywhere, never bottoming out on the solver's 0.20 bail.
    vars['--accent-text-small'] = C > 0
      ? `oklch(${clampLForTextOnBg(L_a, C, Number(hue), lightInkGroundLum, ACCENT_TEXT_SMALL_TARGET)} ${C} ${Number(hue)})`
      : vars['--accent-text'];
    // OE-U3: --accent-tint-ink — AA-safe TEXT color for the --accent-tint/-2
    // background (e.g. .imp-status-busy/.imp-status-previewed), distinct from
    // --accent-ink (calibrated for text on a SOLID --accent fill like
    // .btn.primary — the wrong geometry for a light translucent tint, where
    // --accent-ink often resolves to near-white and would be nearly
    // invisible). Mirrors computeAccentInkLight's own dark-ink formula
    // (oklch(20% C*0.4 H)), swept 0-330deg / chroma 0.12-0.20 against every
    // tint alpha in use (10/14/18%) — clears >=4.5:1 everywhere.
    vars['--accent-tint-ink'] = C > 0 ? `oklch(20% ${Number(C * 0.4).toFixed(4)} ${Number(hue)})` : 'oklch(10% 0 0)';
    // ── Semantic fills (light) — CANON 2026-07-01: mockup 2A light up/down/warn
    // #0E9E6E / #D6453F / #B5790C converted to oklch. The mockup HUE is adopted;
    // the mockup L (62 / 59.6 / 62.3%) is AA-CLAMPED down because ~40 components
    // use --good/--warn/--bad directly as TEXT color (e.g. .status-pill.success,
    // .import-status.success), and the mockup L drops those below WCAG AA 4.5:1
    // on the light tints (measured: good 3.27, warn 3.52, bad 4.20). The clamp
    // machinery's contract — light semantic tokens stay legible AS TEXT — is
    // preserved (owner task: "keep the clamp and note it"). -ink ≈ fill (both
    // AA-safe). Dark mode keeps the bright mockup values (tints make them safe).
    // FW-REMEDIATION (2026-07-24) — THE -INK WORST-CASE RULE.
    // The old -ink values were calibrated against ONE pairing (the 18% badge
    // tint over the page background) and the populated-data axe sweep proved
    // that is not the worst case the system actually paints: a `.delta` pill
    // on Today / Data-Collect measured 4.23-4.25:1 (below AA 4.5:1) because
    // the pill's parent is --bg, not --surface, and the darkest legal parent
    // (--bg-3) drops the same pairing to 3.81:1. Every one of the five light
    // -ink tokens failed that worst case, not just good/bad — the empty-data
    // smoke simply never rendered a tinted pill to catch it.
    // The rule (now enforced by tests/fw-ink-worst-case-contrast.test.js):
    //   an -ink token must clear >=4.6:1 as TEXT on its OWN tint at the
    //   HIGHEST alpha in use (18% — .delta, .src-good/-warn/-bad, .am-pill)
    //   over the DARKEST light substrate (--bg-3).
    // Because that is the system-wide worst case, every lighter parent and
    // every smaller tint alpha (8/10/12/14/15/16%) is automatically safe;
    // measured worst-of-all-parents after this change: good 4.62, warn 4.63,
    // bad 4.61, info 4.61, secondary 4.64 at 18%, >=5.67 flat. Darkening ink
    // can only RAISE contrast on a light substrate, so no existing pairing
    // regresses. Hue/chroma are untouched — this moves L only. Dark mode is
    // unaffected (that branch keeps ink = fill).
    vars['--good'] = 'oklch(50.5% 0.132 163)'; // flat text clears the painted --sf-sunken ground
    vars['--good-ink'] = 'oklch(42.75% 0.132 163)'; // AA on the good@18% tint over --bg-3 (4.62:1)
    vars['--warn'] = 'oklch(52% 0.129 74)'; // flat text clears the painted --sf-sunken ground
    vars['--warn-ink'] = 'oklch(46.25% 0.129 74)'; // AA on the warn@18% tint over --bg-3 (4.63:1)
    vars['--bad'] = 'oklch(54.5% 0.183 27)'; // flat text clears the painted --sf-sunken ground
    vars['--bad-ink'] = 'oklch(47.25% 0.183 27)'; // AA on the bad@18% tint over --bg-3 (4.61:1)
    vars['--info'] = 'oklch(52.5% 0.13 245)'; // flat text clears the painted --sf-sunken ground
    vars['--info-ink'] = 'oklch(45.25% 0.13 245)'; // AA on the info@18% tint over --bg-3 (4.61:1)
    // warn-static: mode-invariant amber (same both modes — A-09 fix)
    vars['--warn-static'] = 'oklch(70% 0.15 70)';
    // OE-U3: AA-safe ink for text sitting on --warn-static's own tint
    // (e.g. .badge.amber, .health-amber's siblings, .alert-banner) — the raw
    // 70%-L warn-static text measured 2.1-2.3:1 on its own 10-20% tint in
    // light mode (far below AA). L=42% clears >=4.5:1 across every tint alpha
    // in use (measured worst case 6.76:1 at the highest 20% tint).
    vars['--warn-static-ink'] = 'oklch(42% 0.15 70)';
    // ── --secondary (static teal, light) ────────────────────────────────────
    if (C === 0) {
      vars['--secondary'] = 'oklch(48% 0 0)';
      vars['--secondary-ink'] = 'oklch(38% 0 0)';
    } else {
      vars['--secondary'] = 'oklch(50.5% 0.12 195)'; // mirrors the CSS fallback and clears flat text on --sf-sunken
      // FW-REMEDIATION: -ink worst-case rule (see the semantic-fill block
      // above) — 47% measured 3.99:1 on the secondary@18% tint over --bg-3.
      vars['--secondary-ink'] = 'oklch(42.5% 0.12 195)'; // AA on that worst case (4.64:1)
    }
    // ── --status-beta (static magenta, light) ────────────────────────────────
    if (C === 0) {
      vars['--status-beta'] = 'oklch(40% 0 0)';
      vars['--status-beta-ink'] = 'oklch(34% 0 0)';
    } else {
      vars['--status-beta'] = 'oklch(58% 0.15 320)';
      vars['--status-beta-ink'] = 'oklch(50% 0.15 320)';
    }
    // ── --hairline (KICKOFF §4.2, UNIT 0) — light: ratified rgba(22,28,44,
    // .10), converted to oklch via the standard sRGB→OKLab pipeline (matches
    // 00-base.css's :root fallback exactly). ─────────────────────────────────
    vars['--hairline'] = 'oklch(22.87% 0.0325 268.04 / 0.10)';
    // ── CAMPAIGN ROSE (interim, KICKOFF §4.2) — OPEN-QUESTION, see
    // 00-base.css's matching comment for the full rationale. Light source hex
    // A8-56-71. --campaign-ink follows this branch's "ink" precedent
    // (--secondary-ink/--good-ink: L clamped down for AA-as-text-on-tint) —
    // NOT live-contrast-verified for this specific hue/tint combination.
    // --campaign-tint follows --accent-tint's 10%-alpha encoding. NEVER add
    // --campaign-glow (ruling Q09). ──────────────────────────────────────────
    vars['--campaign'] = 'oklch(55.9% 0.111 0.4)';
    vars['--campaign-ink'] = 'oklch(44% 0.111 0.4)';
    vars['--campaign-tint'] = 'oklch(55.9% 0.111 0.4 / 0.10)';
    // ── Categorical chart ramp (light) — Signal T2: same chroma-0.17 /
    // accent-aligned-hexagon re-cut as the dark branch above (see that
    // branch's comment for the full rationale). Hue offsets +45/+90/+135/
    // +180 from the live accent hue, chart-2 held at the fixed static teal
    // (H195) colorblind-safety anchor. ───────────────────────────────────────
    if (C === 0) {
      vars['--chart-1'] = vars['--accent']; // near-black in light mono (oklch 10%)
      vars['--chart-2'] = 'oklch(48% 0 0)';
      vars['--chart-3'] = 'oklch(35% 0 0)';
      vars['--chart-4'] = 'oklch(60% 0 0)';
      vars['--chart-5'] = 'oklch(72% 0 0)';
      vars['--chart-6'] = 'oklch(28% 0 0)';
    } else {
      vars['--chart-1'] = vars['--accent'];
      vars['--chart-2'] = vars['--secondary'];
      vars['--chart-3'] = `oklch(58% 0.17 calc(${Number(hue)} + 45))`;
      vars['--chart-4'] = `oklch(58% 0.17 calc(${Number(hue)} + 90))`;
      vars['--chart-5'] = `oklch(58% 0.17 calc(${Number(hue)} + 135))`;
      vars['--chart-6'] = `oklch(58% 0.17 calc(${Number(hue)} + 180))`;
    }
    // ── Geo ramp (light) — accent-hue-tied by design, see the dark branch's
    // comment above; uses `hue` directly, never the de-tinted neutral `H`. ──
    if (C === 0) {
      vars['--geo-1'] = 'oklch(92% 0 0)';
      vars['--geo-2'] = 'oklch(78% 0 0)';
      vars['--geo-3'] = 'oklch(58% 0 0)';
      vars['--geo-4'] = 'oklch(30% 0 0)'; // NOT near-black accent, avoids 58→10 cliff
    } else {
      vars['--geo-1'] = `oklch(94% ${C * 0.4} ${Number(hue)})`;
      vars['--geo-2'] = `oklch(86% ${C * 0.6} ${Number(hue)})`;
      vars['--geo-3'] = `oklch(74% ${C * 0.8} ${Number(hue)})`;
      vars['--geo-4'] = vars['--accent'];
    }
    // ── Shadow ramp (light, H-tinted) ───────────────────────────────────────
    vars['--shadow-sm'] = `0 1px 2px oklch(40% 0.03 ${H} / 0.06), 0 1px 3px oklch(40% 0.03 ${H} / 0.05)`;
    vars['--shadow-md'] = `0 6px 16px -8px oklch(40% 0.03 ${H} / 0.14), 0 2px 6px -3px oklch(40% 0.03 ${H} / 0.10)`;
    vars['--shadow-xl'] = `0 28px 70px -20px oklch(40% 0.04 ${H} / 0.28), 0 8px 22px -10px oklch(40% 0.03 ${H} / 0.16)`;
  }

  // ── §5.2 Shadow ramp — kept tokens (mode-agnostic wrappers) ─────────────
  // --shadow-lg and --shadow-hover are kept exactly as-is (§13 "kept")
  vars['--shadow-lg'] = dark
    ? '0 18px 48px -16px oklch(0% 0 0 / 0.6), 0 4px 12px -6px oklch(0% 0 0 / 0.5)'
    : `0 18px 44px -16px oklch(40% 0.03 ${H} / 0.22), 0 4px 12px -6px oklch(40% 0.03 ${H} / 0.14)`;
  vars['--shadow-hover'] = dark
    ? '0 12px 28px -12px oklch(0% 0 0 / 0.55), 0 2px 6px -3px oklch(0% 0 0 / 0.45)'
    : `0 12px 26px -12px oklch(40% 0.03 ${H} / 0.18), 0 2px 6px -3px oklch(40% 0.03 ${H} / 0.12)`;

  // ── Radius ramp — KICKOFF §4.2 TOKEN MIGRATION (unit 0), COMPLETED by
  // unit 10 (U10-04, 2026-07-24). Ratified canonical set is 6/10/12/999
  // ONLY, matching 00-base.css's :root fallback exactly. The six legacy
  // aliases (--radius-xs/-sm/--radius/-lg/-md/-pill) that unit 0 left
  // standing were deleted here once every consumer was rewritten to the
  // canonical name; do not reintroduce them. ─────────────────────────────
  // 1.9 F1 (Plan B, Task 3): the quad itself is retired too. Radii are CSS-
  // owned --r-sm/--r-md/--r-lg/--r-pill (00-base.css); nothing here paints
  // or reads them, so themeVars() no longer carries them.

  // ── Scrim (§2.1 / §13) ───────────────────────────────────────────────────
  vars['--scrim'] = 'oklch(0% 0 0 / 0.50)';

  // ── Spacing scale (§4 / §13) ─────────────────────────────────────────────
  vars['--space-1'] = '4px';
  vars['--space-2'] = '8px';
  vars['--space-3'] = '12px';
  vars['--space-4'] = '16px';
  vars['--space-5'] = '20px';
  vars['--space-6'] = '24px';
  vars['--space-7'] = '32px';
  vars['--space-8'] = '48px';

  // ── Motion (§6 / §13) — CANON 2026-07-01: mockup easing scale (extract §3) ─
  // Durations keep the Calm ladder (0.12/0.18/0.28/0.6s). The default UI easing
  // adopts the mockup's pervasive curve cubic-bezier(.2,.8,.2,1) (owner
  // decision, supersedes R4/R5's (0.4,0,0.2,1)).
  vars['--dur-fast'] = '0.12s';
  vars['--dur'] = '0.18s';
  vars['--dur-slow'] = '0.28s';
  vars['--dur-chart'] = '0.6s';
  vars['--ease-standard'] = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  vars['--ease-enter'] = 'cubic-bezier(0.16, 1, 0.3, 1)';

  // MOTION-SPEC D3 (W-MOTION T1), narrowed by 1.9 Plan B F3: the five speeds
  // (--dur-micro/--dur-fast/--dur/--dur-slow/--dur-chart, Standard's values)
  // and the curves, mirroring 00-base.css's :root. themeVars() only computes
  // them; applyTheme() paints none of them (CSS-OWNED, below), so each
  // html[data-motion] block in 00-skins.css is the one definition of its
  // setting. --ease-spring-press and --stagger-step are retired with the
  // per-component durations (and --ease-spring / --ease-spring-pop and
  // --lift-sm/--lift-md stay deleted: KICKOFF §4.2).
  vars['--dur-micro'] = '0.09s';
  vars['--ease-exit'] = 'cubic-bezier(0.4, 0, 1, 1)';

  // ── Typography (§3 / §13) ────────────────────────────────────────────────
  // --font-sans and --font-mono are static defaults in 00-base.css :root;
  // they are repeated here so applyTheme() always (re)sets them correctly —
  // this is the exact mechanism that was silently overriding the CSS-layer
  // fallback with stale values (see W-THEME-T3-FIX-1 live-QA send-back).
  // CANON 2026-07-07 (Direction C "Signal", owner ruling — supersedes the
  // 2026-07-01 type pairing): display→Fraunces,
  // numeric/data→JetBrains Mono (a true monospace, already vendored on disk —
  // zero procurement). --font-sans (Hanken Grotesk) unchanged. Matches
  // 01-fonts.css / 00-base.css's :root fallback exactly.
  vars['--font-sans'] = "'Hanken Grotesk', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
  vars['--font-mono'] = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace";
  vars['--font-display'] = "'Fraunces', 'Iowan Old Style', 'Palatino', Georgia, 'Times New Roman', serif";

  // ── Card tokens — UNCONDITIONAL (W-FIXWAVE motion cluster, tokens-grammar.C1)
  //
  // This used to branch on `theme.cardStyle`: 'glass' wrote a translucent
  // --card-bg plus `blur(16px) saturate(1.4)` into --card-backdrop and a
  // two-layer inset+drop --card-shadow; 'flat' wrote a transparent border and a
  // three-layer floating drop shadow. Those are the exact banned recipes
  // (no static card shadows, no glass/blur, no glows), and 00-base.css consumes
  // --card-shadow/--card-backdrop on `.card` and ~10 other rules, so the values
  // written here land on every card in the app.
  //
  // Deleting the Settings control (Q30) was NOT sufficient: cardStyle persists
  // in localStorage under `sa_theme`, and applyTheme() runs on every boot. Any
  // user or tester who picked "Elevated"/"Frosted" before that ruling would keep
  // rendering banned styling forever, with no UI left to undo it. Collapsing the
  // branch is what actually removes the capability — a stale persisted value is
  // now inert rather than unfixable.
  //
  // Outlined tokens are therefore emitted unconditionally, ignoring
  // theme.cardStyle entirely. electron/shared/validate.js still ACCEPTS the
  // legacy 'flat'/'glass' strings (out of scope for this wave, and harmless now
  // that nothing reads them) — see the open question in the fix-wave report.
  vars['--card-bg'] = 'var(--sf-raised)';
  vars['--card-border'] = dark ? `oklch(30% 0.014 ${H})` : `oklch(88% 0.01 ${H})`;
  vars['--card-shadow'] = 'none';
  vars['--card-backdrop'] = 'none';

  // ── Layout constants (kept) ───────────────────────────────────────────────
  // FR-14 (f): `--sidebar-w` removed — zero consumers app-wide (the retired
  // fixed sidebar this token sized; the island chrome has no such element).
  vars['--topbar-h'] = '60px';

  return vars;
}

// §2.2 / #18: accentVars() is the cheap path for the appearance-screen hue
// slider's 'input' (drag) throttle. It returns exactly the 4 accent-derived
// vars that the slider throttle sets per drag tick, taken from the SAME
// themeVars() computation so they can never drift from the full apply.
//
// CONTRACT NOTE: tests/settings-screen.test.js:#18 pins this to exactly
// ['--accent', '--accent-2', '--accent-ink', '--accent-tint'] (4 keys).
// That test is not a chart contract (AUDIT §C) but is an existing, un-editable
// frozen test. DESIGN-LANGUAGE.md §2.2 specifies extending this to 6 vars
// (adding --accent-tint-2 and --accent-glow), but the test cannot be changed
// per the task rules ("do NOT edit tests outside chart scope"). The two new
// tokens are correctly set by applyTheme() (full themeVars()); only the
// drag-throttle path misses them — a known Phase-1 limitation. When the test
// is updated to match the §2.2 spec, remove the NOTE above and return all 6.
export function accentVars(theme) {
  const all = themeVars(theme);
  return {
    '--accent': all['--accent'],
    '--accent-2': all['--accent-2'],
    '--accent-tint': all['--accent-tint'],
    '--accent-ink': all['--accent-ink'],
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PORT · U-02 · applyTheme() DE-INLINED
// ───────────────────────────────────────────────────────────────────────────
// This function used to iterate every key of themeVars() and write it as an
// inline custom property on <html>. That was 85 names, and an inline
// declaration beats every stylesheet rule there is — so `html[data-mode=
// "dark"]{--text:…}` was silently dead for any name this loop also wrote.
// 00-skins.css:15-22 documents the same trap having already killed the skin
// system, and the motion profile axis needs a whole separate module
// (screens/settings/appearance-vars.js) purely to write its five tokens back
// AFTER this function has clobbered them.
//
// The 74 names now split three ways (23 + 5 + 46). Every one is accounted
// for; none was dropped.
//
//   COMPUTED (23) — written below; 22 until RES-A minted
//     --accent-text-small. These are solved from the live accent hue/chroma
//     (and, for the four non-semantic categoricals, from the chroma-0
//     mono/high-contrast collapse). A stylesheet cannot express them: the
//     value does not exist until a preset is resolved.
//
//   BRIDGED (5; 9 until 1.9 F1) — written below as a one-line var() indirection. The VALUE
//     moved to CSS; only the legacy NAME is asserted here, pointing at the
//     ratified role that now owns it. This is the colour half of the
//     existing-token bridge that 00-base.css's U-01 block hands off to this
//     file — kept in ONE place, here, rather than split across two.
//     ~780 var(--accent) and ~852 --border call sites kept resolving (retired 1.9 F1).
//
//   CSS-OWNED (46) — no longer written at all. Surfaces, ink, signals, grid,
//     the shadow ramp, radii, spacing, motion, fonts and the layout constants
//     are static per theme, so 00-base.css owns them outright. themeVars()
//     still computes them: it remains the complete resolved token map (that
//     is what appearance-vars.js reads for the live accent hue, and what the
//     :root pre-paint fallback is diffed against), it is simply no longer the
//     thing that paints them.
//
// Two consequences worth stating out loud, because they are features:
//   · the light shadow ramp now resolves from 00-base.css's ratified halved,
//     hue-250-neutral values instead of this file's 2x tinted ones
//     (register S2: "Ratified values win");
//   · 00-skins.css's html[data-motion] and html[data-density] blocks stop
//     being dormant, because nothing writes --dur-*/--space-* inline any more.
// ═══════════════════════════════════════════════════════════════════════════
/* PORT · U-06 · the dark accent fill this tree actually paints.
   The dark branch of themeVars() pins `--accent` at L .72 — a BRIGHT fill
   carrying DARK ink — where the contract solves a mid fill carrying WHITE ink.
   That difference is not portable tonight (SD-U06-1: it is pinned by
   tests/fw-ink-worst-case-contrast.test.js, and tests/ belongs to U-91), so
   the engine is told the fill in force rather than left to derive a hover and
   a focus ring around a fill nothing is painting. Mirrors the `oklch(72% …)`
   literal in the dark branch; the two move together or not at all. */
const DARK_ACCENT_L = 0.72;
/* The chroma-0 presets (`mono`, `contrast`) are outside the rail entirely —
   the contract has no monochrome seed — and paint a near-black / near-white
   accent that no solver would ever choose. Same treatment, same reason. */
const MONO_ACCENT_L = { light: 0.10, dark: 0.99 };

export function applyTheme(theme) {
  const mode = resolveMode(theme);
  const dark = mode === 'dark';
  document.documentElement.dataset.mode = mode;
  // optimize-16: Midnight is dark + a tone. 00-base.css's
  // html[data-mode="dark"][data-tone="midnight"] block swaps the substrate.
  const tone = dark ? resolveTone(theme) : null;
  if (tone) document.documentElement.dataset.tone = tone;
  else if (document.documentElement.dataset) delete document.documentElement.dataset.tone;
  const vars = themeVars(theme);
  const root = document.documentElement.style;

  // ── PORT · U-06 · THE RATIFIED ACCENT TOKENS (15) ────────────────────────
  // The engine solves and writes --sub-h, --acc-h/-c/-l and the nine accent
  // roles + --selection + --chart-1 (register S3). --acc-h/-c/-l are what the
  // backdrop's mesh, blobs and curtains read DIRECTLY — U-05's --bd-acc-l is a
  // pass-through waiting for exactly this write.
  //
  // ORDER IS DELIBERATE: this runs FIRST and the legacy COMPUTED block below
  // then overwrites the four names the two systems share — --accent,
  // --accent-ink, --accent-text and --chart-1. In light those four now agree
  // by construction (themeVars' L_a is the engine's own solveFill). In dark
  // the legacy geometry wins, which is SD-U06-1 and is the only place the two
  // disagree. Everything the engine alone owns is untouched by that block.
  const preset = resolvePreset(theme);
  const seedHue = theme.customHue ?? preset.hue;
  const seedChroma = theme.customChroma ?? preset.chroma;
  const fillL = Number(seedChroma) === 0
    ? MONO_ACCENT_L[dark ? 'dark' : 'light']
    : (dark ? DARK_ACCENT_L : undefined);
  applyAccent({ hue: Number(seedHue), chroma: Number(seedChroma), dark, fillL });

  // ── COMPUTED (23) — accent-solver output, no CSS expression exists ───────
  root.setProperty('--accent', vars['--accent']);
  root.setProperty('--accent-2', vars['--accent-2']);
  root.setProperty('--accent-tint', vars['--accent-tint']);
  root.setProperty('--accent-tint-2', vars['--accent-tint-2']);
  root.setProperty('--accent-ink', vars['--accent-ink']);
  root.setProperty('--accent-tint-ink', vars['--accent-tint-ink']);
  root.setProperty('--accent-text', vars['--accent-text']);
  // RES-A (B124(c)): the <=11.5px accent-ink sibling. Written here and not
  // left to the stylesheet for the same reason --accent-text is: it is solver
  // output (per-seed, per-mode), and an inline value beats any :root rule.
  root.setProperty('--accent-text-small', vars['--accent-text-small']);
  root.setProperty('--accent-glow', vars['--accent-glow']);
  // non-semantic categoricals: they collapse to grey under the chroma-0
  // mono / high-contrast presets, so they are preset-derived, not static
  root.setProperty('--secondary', vars['--secondary']);
  root.setProperty('--secondary-ink', vars['--secondary-ink']);
  root.setProperty('--status-beta', vars['--status-beta']);
  root.setProperty('--status-beta-ink', vars['--status-beta-ink']);
  // the categorical ramp is an accent-aligned hexagon: chart-1 IS the accent
  root.setProperty('--chart-1', vars['--chart-1']);
  root.setProperty('--chart-2', vars['--chart-2']);
  root.setProperty('--chart-3', vars['--chart-3']);
  root.setProperty('--chart-4', vars['--chart-4']);
  root.setProperty('--chart-5', vars['--chart-5']);
  root.setProperty('--chart-6', vars['--chart-6']);
  // the sequential choropleth ramp is accent-hue-tied by design
  root.setProperty('--geo-1', vars['--geo-1']);
  root.setProperty('--geo-2', vars['--geo-2']);
  root.setProperty('--geo-3', vars['--geo-3']);
  root.setProperty('--geo-4', vars['--geo-4']);

  // ── BRIDGED (5) — legacy name -> ratified role. The value lives in CSS. ──
  // Both ladders declare every role on the right-hand side, so these follow
  // light/dark on their own and carry the warm-paper / slate substrate to
  // every legacy call site without touching one of them.
  root.setProperty('--bg', 'var(--sf-base)');
  root.setProperty('--bg-2', 'var(--sf-sunken)');
  root.setProperty('--bg-3', 'var(--sf-sunken-2)');
  // 1.9 F1: the --surface/-2 and --border/-2 bridges are gone; their call
  // sites read --sf-raised/-2 and --rule/--rule-strong directly.
  root.setProperty('--card-border', 'var(--rule)');
  root.setProperty('--hairline', 'var(--rule-faint)');

  /* B-2 · THE MODE JUST FLIPPED, SO THE MATERIAL'S PER-THEME HALF IS STALE.
     `document.documentElement.dataset.mode` at the top of this function is the
     input glass.js's resolver reads (isDarkMode(), components/glass.js), and
     roughly a third of what applyGlass writes forks on it: --glass-floor
     (0.55 dark / 0.72 light) and therefore --g-a / --g-a-chrome / --g-a-frame,
     --g-sat, and the substrate class. applyGlass had no external caller at
     all, so a light→dark flip in session kept light's floor and light's
     weaker saturate on every glass surface until the next reload.

     glassResolve() is booted-gated, so the applyTheme call that runs during
     boot — before U-90 reaches initGlass — is honestly a no-op and the
     engine's own first pass is still the first pass. After boot, every flip
     re-resolves.

     No cycle: glass.js imports nothing. The try/catch keeps the rule that the
     THEME must never fail because the material did — theme.js writes the
     tokens every screen in the product depends on, and the glass engine is a
     decoration layered on top of them. */
  try {
    glassResolve();
  } catch (_) {
    /* intentionally swallowed — see above */
  }

  saveTheme(theme);

  /* DESIGN-1.6 (2026-09-25 optimize-16 w1d) · THE ONE THEME EVENT. Every
     path that changes the look ends here — the avatar menu's segmented
     control, Settings, the Appearance sheet, and a macOS Light/Dark flip
     under System (app.js re-applies on prefers-color-scheme change). Owners
     of per-theme state listen instead of being called: backdrop.js
     re-resolves the org wells for the new mode (which repaints #ambient and
     re-resolves the glass edge colour), and the Appearance sheet repaints its
     swatches. Emitted AFTER the tokens and the glass resolve, so listeners
     read the new theme. */
  ensureA11yBridge();
  emitThemeChanged(theme, mode, tone);
}

export const THEME_CHANGED_EVENT = 'sa:theme-changed';

function emitThemeChanged(theme, mode, tone) {
  if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
  if (typeof CustomEvent !== 'function') return;
  let choice = null;
  try { choice = themeChoiceOf(theme); } catch (_) { choice = null; }
  try {
    document.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT, {
      detail: { mode, tone: tone || null, choice },
    }));
  } catch (_) {
    /* a listener must never break the theme */
  }
}

/* DESIGN-1.6 §2.6 / owner gate G-RT · THE A11Y BRIDGE. When the main process
   exposes macOS's own Reduce Transparency / Increase Contrast over IPC
   (nativeTheme, unit 1.9's `theme:a11y` channel), subscribe once and hand the
   values to the glass resolver. Until preload exposes it this is a no-op and
   the fallback stands: the CSS media queries plus the in-app toggles
   (Appearance › Surfaces: Solid, Contrast: More). Feature-detected shapes:
     window.api.theme.onA11y(cb)  — push, cb({ reduceTransparency, increaseContrast })
     window.api.theme.a11y()      — pull, resolves to the same object */
let a11yBridged = false;

export function ensureA11yBridge() {
  if (a11yBridged) return false;
  if (typeof window === 'undefined' || !window.api || !window.api.theme) return false;
  const api = window.api.theme;
  const push = (v) => {
    if (!v || typeof v !== 'object') return;
    try {
      setGlassA11y({
        nativeReduceTransparency: v.reduceTransparency === true,
        nativeIncreaseContrast: v.increaseContrast === true,
      });
    } catch (_) {
      /* the theme never fails because the material did */
    }
  };
  let wired = false;
  if (typeof api.onA11y === 'function') {
    try { api.onA11y(push); wired = true; } catch (_) { /* no bridge */ }
  }
  if (typeof api.a11y === 'function') {
    try {
      const r = api.a11y();
      if (r && typeof r.then === 'function') r.then(push, () => {});
      else push(r);
      wired = true;
    } catch (_) { /* no bridge */ }
  }
  a11yBridged = wired;
  return wired;
}

/* The account menu's quick switch. It cycles the three fixed looks —
   Daylight → Dusk → Midnight → Daylight — from whatever is on screen now (a
   System user moves on from what System resolved to). System itself is chosen
   in Appearance, where all four are offered side by side. */
export const THEME_CYCLE = Object.freeze(['light', 'dark', 'midnight']);

export function nextThemeChoice(theme) {
  const t = theme || {};
  let current = themeChoiceOf(t);
  if (current === 'system') {
    try {
      current = resolveMode(t) === 'dark' ? 'dark' : 'light';
    } catch (_) {
      current = 'light'; // no window (module inspection) — System reads as Daylight
    }
  }
  const i = THEME_CYCLE.indexOf(current);
  return THEME_CYCLE[(i + 1) % THEME_CYCLE.length];
}

export function toggleTheme(theme) {
  return themeFromChoice(theme, nextThemeChoice(theme));
}
