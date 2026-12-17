/* ═══════════════════════════════════════════════════════════════════════════
   PORT · U-06 · THE ACCENT ENGINE
   ───────────────────────────────────────────────────────────────────────────
   Ported from ELEVATED-APP.html:2453-2532 (JS 2 colour engine + the two rails)
   and :2626-2677 (applyTheme()'s derivation). Register S3, OWNER-APPROVED.

   WHAT THIS MODULE IS. Ten seed scalars in — a hue and a chroma — and a
   complete, PROVED accent family out. The point of deriving rather than
   authoring is that every rung carries a contrast guarantee that a hand-picked
   swatch cannot: white ink clears the floor on the solid, and the accent as
   text clears the floor against the worst legal ground it can ever land on.

   THE TWO NON-NEGOTIABLES (register S3):
     1. The substrate follows the accent's HUE ONLY, at 20%, never its chroma
        (C-3). A page that inherits accent chroma turns pink.
     2. L is SYSTEM-OWNED and is never seeded. A seed is {h, c}. Every
        lightness in this file is solved or fixed by the system.

   NO IMPORT-TIME SIDE EFFECTS. Importing this module in a non-DOM environment
   does nothing; applyAccent() is the only function that touches the document.
   Same convention as components/glass.js and components/backdrop.js.
   ═══════════════════════════════════════════════════════════════════════════ */

/* ---- OKLCH -> linear sRGB (Björn Ottosson's reference implementation) ------
   ELEVATED-APP.html:2459-2467, matrices verbatim. */
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function oklchToLinear(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

/** WCAG relative luminance of an oklch triple (channels clamped into gamut). */
export function relLum(L, C, H) {
  const q = oklchToLinear(L, C, H).map(clamp01);
  return 0.2126 * q[0] + 0.7152 * q[1] + 0.0722 * q[2];
}

/** WCAG 2.1 contrast ratio between two relative luminances. */
export const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/* THE RULED FLOOR. 4.6, not 4.5 — the repo's own worst-case number. The extra
   0.1 is the headroom the fw-ink remediation already assumes everywhere. */
export const FLOOR = 4.6;

/* ---- gamut probe (O12) ----------------------------------------------------
   The chroma ceiling is only defensible if the rungs it produces are actually
   representable. A triple is in sRGB gamut when every linear channel lands in
   [0,1] before clamping; EPS absorbs float noise at the boundary. */
const GAMUT_EPS = 1e-4;
export function inGamut(L, C, H) {
  return oklchToLinear(L, C, H).every((v) => v >= -GAMUT_EPS && v <= 1 + GAMUT_EPS);
}

/* ---- the chroma ceilings (O12) -------------------------------------------
   OD-S ruled the ceiling at 0.17. 0.175 is retained ONLY for the purples that
   need it and is the hard clamp every derivation applies (`min(C, CHROMA_CEIL)`).
   CHROMA_SLIDER_MAX is the ruled editor ceiling: the Appearance panel's chroma
   slider stops at 0.17, so a hand-driven seed can never reach the exception the
   rail is allowed. A18/OD-J: hue + chroma sliders only, never a hex/RGB wheel. */
export const CHROMA_CEIL = 0.175;
export const CHROMA_SLIDER_MAX = 0.17;

/* ---- shortest-arc hue lerp ------------------------------------------------
   The substrate follows the accent's HUE only, at SUB_H_PULL (C-3). */
export const SUB_H_PULL = 0.20;
export function hueLerp(from, to, p) {
  const d = ((to - from + 540) % 360) - 180;
  return (from + d * p + 360) % 360;
}

/* ---- the two solvers ------------------------------------------------------
   solveFill steps a fill's lightness DOWN until white ink clears FLOOR on it.
   Returns { L, moved } so the Appearance panel can print the clamp disclosure
   rather than silently moving the owner's colour. */
export const SOLVE_FILL_MAX_ITERS = 60;
export const SOLVE_FILL_STEP = 0.005;
export const SOLVE_FILL_MIN_L = 0.20;
export function solveFill(L0, C, H, inkLum) {
  let L = L0;
  for (let i = 0; i < SOLVE_FILL_MAX_ITERS; i++) {
    if (contrast(inkLum, relLum(L, C, H)) >= FLOOR) break;
    L -= SOLVE_FILL_STEP;
    if (L < SOLVE_FILL_MIN_L) break;
  }
  return { L: Math.round(L * 1000) / 1000, moved: Math.abs(L - L0) > 0.0005 };
}

/* solveInk steps an INK lightness (the accent used as text) toward legibility
   against a known ground. dir is +1 in dark (walk brighter) and -1 in light
   (walk darker). Wider iteration budget and a wider legal band than solveFill,
   because ink has further to travel from its start. */
export const SOLVE_INK_MAX_ITERS = 80;
export const SOLVE_INK_STEP = 0.005;
export const SOLVE_INK_MIN_L = 0.05;
export const SOLVE_INK_MAX_L = 0.97;
export function solveInk(L0, C, H, groundLum, dir) {
  let L = L0;
  for (let i = 0; i < SOLVE_INK_MAX_ITERS; i++) {
    if (contrast(relLum(L, C, H), groundLum) >= FLOOR) break;
    L += dir * SOLVE_INK_STEP;
    if (L < SOLVE_INK_MIN_L || L > SOLVE_INK_MAX_L) break;
  }
  return Math.round(L * 1000) / 1000;
}

/** oklch() serialiser — the one place a token string is composed. */
export const ok = (L, C, H) => `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(4)} ${H.toFixed(1)})`;

/* ═══════════════════════════════════════════════════════════════════════════
   THE ACCENT RAIL — O1: ship the FULL rail, do not narrow it.
   ELEVATED-APP.html:2518-2531. A purple rail of five, deep violet -> soft
   lavender, then the other seeds one click away. `c` is the SEED chroma; L is
   system-owned and never appears here.
   ═══════════════════════════════════════════════════════════════════════════ */
export const RAIL_PURPLE = [
  { id: 'nocturne', name: 'Nocturne', h: 288, c: 0.155, note: 'deep violet' },
  { id: 'amethyst', name: 'Amethyst', h: 296, c: 0.175, note: 'the default' },
  { id: 'iris', name: 'Iris', h: 305, c: 0.170, note: 'warm violet' },
  { id: 'heliotrope', name: 'Heliotrope', h: 317, c: 0.160, note: 'violet → magenta' },
  { id: 'wisteria', name: 'Wisteria', h: 300, c: 0.100, note: 'soft lavender' },
];

export const RAIL_OTHER = [
  { id: 'signal', name: 'Signal teal', h: 195, c: 0.130, note: 'the Direction C seed' },
  { id: 'moss', name: 'Moss', h: 158, c: 0.130, note: 'green' },
  { id: 'ember', name: 'Ember', h: 42, c: 0.150, note: 'amber' },
  { id: 'cobalt', name: 'Cobalt', h: 252, c: 0.155, note: 'blue' },
  { id: 'graphite', name: 'Graphite', h: 285, c: 0.030, note: 'near-monochrome' },
];

export const RAIL = RAIL_PURPLE.concat(RAIL_OTHER);

/** O1 — the PURPLE first impression. The product opens on amethyst. */
export const ACCENT_DEFAULT = 'amethyst';

/** Rail lookup. An unknown id falls back to the default seed, never to null. */
export const seedOf = (id) => RAIL.find((s) => s.id === id) || RAIL_PURPLE[1];

/** True when `id` names a rail seed (as opposed to a legacy preset). */
export const isRailSeed = (id) => RAIL.some((s) => s.id === id);

/* ═══════════════════════════════════════════════════════════════════════════
   RESERVE GUARD (OD-L / O11)
   ───────────────────────────────────────────────────────────────────────────
   Two hues are reserved by the product for meanings that are NOT "accent":
   milestone gold and campaign rose. An accent that lands within RESERVE_ARC of
   one makes a milestone indistinguishable from ordinary accent paint, so the
   ACCENT rotates ±RESERVE_ROTATION away from it.

   O11 — WE ROTATE **AND WE SAY SO**. The disclosure is not optional. The
   returned object carries the exact sentence the UI renders; a silent rotation
   would be the engine quietly overruling the owner's colour choice.
   ═══════════════════════════════════════════════════════════════════════════ */
export const RESERVES = [
  { name: 'Milestone gold', h: 90 },
  { name: 'Campaign rose', h: 0.4 },
];
export const RESERVE_ARC = 20;
export const RESERVE_ROTATION = 25;

export function reserveGuard(h) {
  for (const r of RESERVES) {
    const signed = ((h - r.h + 540) % 360) - 180;
    if (Math.abs(signed) < RESERVE_ARC) {
      return {
        h: (h + (signed >= 0 ? RESERVE_ROTATION : -RESERVE_ROTATION) + 360) % 360,
        hit: r.name,
        disclosure: `Rotated ${RESERVE_ROTATION}° clear of ${r.name} so the two stay distinguishable.`,
      };
    }
  }
  return { h, hit: null, disclosure: '' };
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE DERIVATION — ELEVATED-APP.html:2626-2677
   ═══════════════════════════════════════════════════════════════════════════ */

/* The paper hue each theme starts from, before the 20% pull toward the accent. */
export const PAPER_H = { light: 91, dark: 264 };

/* The WORST LEGAL GROUND the accent can ever be painted as text on: the topmost
   surface in dark (--sf-overlay) and the deepest well in light (--sf-sunken-2).
   These literals mirror 00-base.css's two ladders; solving against anything
   shallower would ship a pairing the product can actually produce. */
export const WORST_GROUND = {
  light: { L: 0.930, C: 0.0108 },
  dark: { L: 0.295, C: 0.016 },
};

/* Fill and ink starting lightnesses, per theme. */
export const FILL_L0 = { light: 0.545, dark: 0.56 };
export const INK_L0 = { light: 0.46, dark: 0.78 };

/* What the backdrop mesh, blobs and curtains read DIRECTLY — decoupled from
   the solved accent-as-UI-colour, because the substrate is painted at its own
   lightness and only borrows the accent's hue and chroma. */
export const ACC_L = { light: '0.62', dark: '0.44' };

/* --chart-1 is the accent, but at the chart plane's own lightness: charts need
   luminance separation from the grid, which the solved UI fill does not carry
   in dark. --chart-2 is pinned teal H195 and is NOT part of this derivation
   (OD-K) — it lives in 00-base.css's two ladders. */
export const CHART_1_L = { light: 0.545, dark: 0.70 };
export const CHART_2_HUE = 195;

/**
 * Derive the whole accent family from one seed.
 *
 * @param {object} opts
 * @param {string} [opts.seed]   rail seed id (default: ACCENT_DEFAULT)
 * @param {number} [opts.hue]    explicit hue, overrides the seed's
 * @param {number} [opts.chroma] explicit chroma, overrides the seed's
 * @param {boolean} [opts.dark]  resolved theme mode
 * @param {number}  [opts.fillL] EXPLICIT fill lightness — see below
 * @returns {object} the solved family + both disclosure strings
 *
 * ---- about `fillL`, the one seam in this module -------------------------
 * Normally the fill lightness is SOLVED and nothing may supply it. `fillL`
 * exists because a caller can be holding one rung back: this tree's dark
 * `--accent` still paints at the legacy L .72 (a bright fill with dark ink)
 * rather than the contract's solved mid fill with white ink, and the two
 * cannot both be true at once. A hover, an active and a focus ring are
 * DELTAS ON THE FILL THAT IS ACTUALLY PAINTED — deriving them from a fill
 * the product is not painting produces a hover state darker than its own
 * base. So the caller states the fill in force and the family stays
 * coherent around it.
 *
 * When `fillL` is supplied nothing was solved, so `moved` is false and the
 * clamp disclosure is empty — the engine never claims to have adjusted a
 * value it was handed. `--accent-text` is still solved independently; it is
 * a different pairing and does not read the fill.
 *
 * SCOPE-DEBT SD-U06-1 retires this argument: when the dark accent family
 * moves onto the solved fill, the caller simply stops passing it.
 */
export function deriveAccent(opts = {}) {
  const dark = opts.dark === true;
  const base = seedOf(opts.seed);
  const seedH = Number.isFinite(opts.hue) ? Number(opts.hue) : base.h;
  const seedC = Number.isFinite(opts.chroma) ? Number(opts.chroma) : base.c;

  const guarded = reserveGuard(seedH);
  const H = guarded.h;
  const C = seedC;
  const cf = Math.min(C, CHROMA_CEIL);

  const key = dark ? 'dark' : 'light';
  const paperH = PAPER_H[key];

  /* substrate hue = paper hue pulled 20% toward the accent. HUE ONLY — chroma
     stays on the fixed ladder, so the page can never turn pink (C-3). */
  const subH = hueLerp(paperH, H, SUB_H_PULL);

  const inkOnAccent = relLum(0.99, 0.004, H);
  const g = WORST_GROUND[key];
  const worstGround = relLum(g.L, g.C, paperH);

  /* A9 — the solid. White ink must clear the floor ON it, so L is solved. */
  const fill = Number.isFinite(opts.fillL)
    ? { L: Number(opts.fillL), moved: false, given: true }
    : { ...solveFill(FILL_L0[key], cf, H, inkOnAccent), given: false };
  /* A11 — the accent as TEXT, measured against the worst legal parent. */
  const inkC = dark ? Math.min(C * 0.8, 0.13) : C;
  const txtL = solveInk(INK_L0[key], inkC, H, worstGround, dark ? 1 : -1);

  return {
    seedId: base.id,
    dark,
    H,
    C,
    cf,
    fillL: fill.L,
    fillGiven: fill.given,
    textL: txtL,
    subH,
    /* the three the backdrop reads directly */
    accH: H.toFixed(1),
    accC: C.toFixed(4),
    accL: ACC_L[key],
    /* the accent family */
    accent: ok(fill.L, cf, H),
    accentHover: ok(fill.L + (dark ? 0.055 : -0.05), cf, H),
    accentActive: ok(fill.L + (dark ? -0.04 : -0.10), cf, H),
    accentInk: ok(0.99, 0.004, H),
    accentText: ok(txtL, inkC, H),
    accentSf: dark ? ok(0.255, C * 0.42, H) : ok(0.964, C * 0.16, H),
    accentSfHover: dark ? ok(0.300, C * 0.50, H) : ok(0.942, C * 0.24, H),
    accentBorder: dark ? ok(0.400, C * 0.55, H) : ok(0.850, C * 0.42, H),
    accentRing: `oklch(${(fill.L * 100).toFixed(1)}% ${cf.toFixed(4)} ${H.toFixed(1)} / .42)`,
    selection: dark ? ok(0.330, C * 0.45, H) : ok(0.920, C * 0.30, H),
    chart1: ok(CHART_1_L[key], cf, H),
    /* the two disclosures — O11: rotating without saying so is not an option */
    clampNote: fill.moved
      ? `Adjusted to L ${fill.L.toFixed(2)} to keep white ink at ${FLOOR}:1.`
      : '',
    reserveNote: guarded.disclosure,
    reserveHit: guarded.hit,
    seedHue: seedH,
    rotated: guarded.hit !== null,
  };
}

/* The token names deriveAccent() owns. A CSS rule that sets one of these is
   dead above the pre-paint frame — 00-base.css's two ladders carry the
   fallbacks and nothing else may declare them. */
export const ACCENT_TOKEN_NAMES = [
  '--sub-h',
  '--acc-h',
  '--acc-c',
  '--acc-l',
  '--accent',
  '--accent-hover',
  '--accent-active',
  '--accent-ink',
  '--accent-text',
  '--accent-sf',
  '--accent-sf-hover',
  '--accent-border',
  '--accent-ring',
  '--selection',
  '--chart-1',
];

/** The flat custom-property map for a derived family. */
export function accentTokens(d) {
  return {
    '--sub-h': d.subH.toFixed(1),
    '--acc-h': d.accH,
    '--acc-c': d.accC,
    '--acc-l': d.accL,
    '--accent': d.accent,
    '--accent-hover': d.accentHover,
    '--accent-active': d.accentActive,
    '--accent-ink': d.accentInk,
    '--accent-text': d.accentText,
    '--accent-sf': d.accentSf,
    '--accent-sf-hover': d.accentSfHover,
    '--accent-border': d.accentBorder,
    '--accent-ring': d.accentRing,
    '--selection': d.selection,
    '--chart-1': d.chart1,
  };
}

/* ---- runtime state, so the panel can read back what the engine last did ---- */
let lastDerived = null;
let lastMs = 0;

export const getAccentState = () => lastDerived;
/** Acceptance (e): the measured cost of one retheme, in ms. */
export const getRethemeMs = () => lastMs;
/** The clamp disclosure the Appearance panel renders. '' when nothing moved. */
export const getClampNote = () => (lastDerived ? lastDerived.clampNote : '');
/** The reserve-rotation disclosure (O11). '' when no reserve was hit. */
export const getReserveNote = () => (lastDerived ? lastDerived.reserveNote : '');

/**
 * Derive and WRITE the accent family inline on <html>.
 *
 * Inline is not a shortcut here: applyGlass() writes its resolved --glass
 * inline for the same reason (C-6), and a stylesheet cannot express a value
 * that does not exist until a seed is solved. Every name written here is in
 * ACCENT_TOKEN_NAMES and is declared in 00-base.css only as the pre-paint
 * fallback.
 *
 * Returns the derived family plus `ms`, the measured retheme cost.
 */
export function applyAccent(opts = {}) {
  const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  const d = deriveAccent(opts);
  const root = (opts.root || (typeof document !== 'undefined' ? document.documentElement : null));
  if (root && root.style) {
    const tokens = accentTokens(d);
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  }
  const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  lastDerived = d;
  lastMs = t1 - t0;
  return { ...d, ms: lastMs };
}
