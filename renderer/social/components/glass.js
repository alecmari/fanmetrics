// components/glass.js — the glass engine. CSS: styles/96-glass.css.
//
// Three jobs, one mechanism:
//   1 · THE RESOLVER. applyGlass() is the single writer of the resolved glass
//       tokens: it reads the slider level, prefers-reduced-transparency,
//       prefers-contrast and a CSS.supports probe, and writes one inline
//       --glass (plus the derived tokens) and one data-glass state on <html>.
//       It is JS, not @media, because @media loses to the inline --glass.
//   2 · THE MATERIAL. A per-element SVG displacement map (refraction in R/G,
//       frost weight in B), cached by geometry, rebuilt on resize (debounced),
//       never per frame; one filter per surface grades its blur through it.
//   3 · THE BUDGET. Live glass is capped by viewport AREA plus count caps; the
//       Appearance panel shows the meter, and an over-budget frame is clamped.
//
// Never: put backdrop-filter / isolation / opacity < 1 on a `.lg` container
// (Backdrop Root — the lens renders nothing); emit a zero-radius blur (it still
// creates a layer and a containing block — remove the property instead); write
// style.backdropFilter per element during a slider drag; call CSS
// contrast-color() (unavailable in this Chromium); use a native window material
// or a WebGL/chromatic-aberration pass.
//
// initGlass() is the single, idempotent entry point; importing this module has
// no side effects.

/* ═══════════════════════════════════════════════════════════════════════════
   0 · ENVIRONMENT
   ═══════════════════════════════════════════════════════════════════════════ */

const SVGNS = 'http://www.w3.org/2000/svg';
const XLINKNS = 'http://www.w3.org/1999/xlink';
const IOR = 1.5;

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;
const rootEl = () => (hasDom() ? document.documentElement : null);

// If the platform cannot composite backdrop-filter at all, the resolver forces
// matte rather than stacking invisible layers over a solid card.
function supportsBackdropFilter() {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
  return CSS.supports('backdrop-filter', 'blur(1px)')
    || CSS.supports('-webkit-backdrop-filter', 'blur(1px)');
}

function mq(query) {
  if (typeof matchMedia !== 'function') return null;
  try {
    return matchMedia(query);
  } catch (_e) {
    return null;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE STANDARD DETENT
   The slider's default (0.70, persisted under `glass`) is the state where
   chrome is at FULL material and content is quiet. Above it, content cards
   walk toward full material; below it, everything walks toward matte. The
   inline --glass at the detent is the chrome weight, 1.000 (glassSplit).
   There is one control — no per-zone opacity sliders.
   ═══════════════════════════════════════════════════════════════════════════ */

export const GLASS_STANDARD = 0.70;
export const GLASS_DEFAULT = GLASS_STANDARD;

/* DESIGN-1.6 §2.4 · "Sidebar & toolbar: Tinted | Clear" (w1ai-b 2026-09-25).
   The stored level stays the one control; Settings writes it at two detents
   (Tinted 0.70, Clear 0.85). The MIGRATION rule reads any stored level ≥ .75
   as Clear and everything below as Tinted, so a value left by the old slider
   lands on the nearer choice. applyGlass() stamps the answer on the root as
   html[data-chrome-tint]; 96-glass.css maps it to the sidebar plate alpha
   (Dusk 80/58 %, Midnight 84/62 %, Daylight 74/52 %) and the capsule tint
   (.38 / .30, +.08 while scrolled). Nothing else reads it: content never
   changes with this choice. */
export const CHROME_CLEAR_FLOOR = 0.75;
export function chromeTintOf(t) {
  const n = Number(t);
  return Number.isFinite(n) && n >= CHROME_CLEAR_FLOOR ? 'clear' : 'tinted';
}

// Chrome blur ceiling; never 0 while the material is on. 12px keeps the
// backdrop legible-but-soft so the bezel refraction has something sharp to
// bend (20px smeared the pill interior flat).
const BLUR_CEILING_PX = 12;

// Count caps, reported beside the area figure.
const CAP_AREA = 0.25;
const CAP_LARGE = 3;
const CAP_FULL_AREA = 6;

/* Transient surfaces (`.lg--sheet`: Activity, the ⌘K palette, the `?` sheet)
   are charged against their own area cap. They are larger than any capsule
   (the palette alone is ~27% of a 1440×900 viewport) and at most one is open
   at a time, so charging them to the persistent chrome plane's 25% would put
   the budget over whenever one opened. `over` still covers both planes and
   both count caps. */
const CAP_TRANSIENT_AREA = 0.30;
// The transient plane's marker class (the lg tier class itself).
const TRANSIENT_CLASS = 'lg--sheet';
/* The Appearance surfaces' area readouts (appearance-panel.js AP_SURFACES).
   Listed rather than imported so the engine does not depend on the panel. */
const AREA_READOUT_IDS = ['apov-area-out', 'apset-area-out'];
// "large" and "full-area", as fractions of the viewport.
const LARGE_FRACTION = 0.12;
const FULL_AREA_FRACTION = 0.60;

/* ---- SUBSTRATE-DERIVED EDGE COLOUR ---------------------------------------
   The rim, inner bloom and contact shadow take their hue from the active
   backdrop's first two wells (--bd-h1/--bd-c1, --bd-h2/--bd-c2 on <html>) —
   at most two hues, so a neutral substrate gives neutral glass. The wells are
   read, never written (backdrop.js writes them). backdrop.js imports this
   module, so the reader below mirrors backdrop.js's instead of importing it. */

// Per-theme rim alpha: a default midpoint inside a hard clamp.
const EDGE_A_MID_LIGHT = 0.09;
const EDGE_A_MID_DARK = 0.12;
const EDGE_A_MIN_LIGHT = 0.06;
const EDGE_A_MAX_LIGHT = 0.12;
const EDGE_A_MIN_DARK = 0.08;
const EDGE_A_MAX_DARK = 0.16;

// The lit/dark arc intensities. Additive bonuses over stops that carry their
// own baseline; zeroed under data-glass="off" and Increase Contrast.
const EDGE_LIT_A = 0.35;
const EDGE_DARK_A = 0.15;

/* How far inactive-window glass recedes (0..1). Decoration only: it scales
   rim, bloom and contact shadow and never touches --g-a* or --glass-floor, so
   worst-case contrast is unchanged. */
const RECEDE_W = 0.65;

/* Substrate luminance class — deterministic, never sampled (no canvas, no
   pixel readback). Inputs: the backdrop character's per-theme base lightness
   (the table below mirrors 97-backdrop.css) and the loudest well's chroma. */
const SUBSTRATE_L = {
  paper: { light: 0.94, dark: 0.16 },
  field: { light: 0.88, dark: 0.20 },
  aurora: { light: 0.84, dark: 0.26 },
  ink: { light: 0.62, dark: 0.12 },
};
// Unknown ids classify as `field`, the default character.
const SUBSTRATE_FALLBACK = 'field';
// backdrop.js's BD_C_CEIL, mirrored (see the import-cycle note above).
const SUBSTRATE_C_REF = 0.175;
const SUBSTRATE_PULL = 0.45;
const SUBSTRATE_T_LIGHT = 0.72;
const SUBSTRATE_T_DARK = 0.34;

// Below this chroma the substrate is neutral (the quiet colourways sit at
// .016-.04; chromatic ones at .08 and up).
const EDGE_NEUTRAL_C = 0.05;

// The rim is a hint of the substrate: a fraction of its chroma, with a ceiling.
const EDGE_C_TRANSFER = 0.55;
const EDGE_C_CEIL = 0.10;
// Defensive read ceiling, independent of backdrop.js's own clamp.
const EDGE_C_READ_CEIL = 0.40;

// The bloom is always softer than the rim that casts it.
const BLOOM_A_SHARE = 0.62;
const BLOOM_W_MIN = 2;
const BLOOM_W_MAX = 4;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Mirrors backdrop.js's reader (see the import-cycle note above).
function readVar(name) {
  const root = rootEl();
  if (!root || typeof getComputedStyle !== 'function') return NaN;
  const raw = getComputedStyle(root).getPropertyValue(name);
  if (!raw) return NaN;
  return parseFloat(String(raw).trim());
}

// An unreadable substrate resolves to neutral (no colour), not a guess.
function substrateEdge() {
  const rawH1 = readVar('--bd-h1');
  const rawH2 = readVar('--bd-h2');
  const rawC1 = readVar('--bd-c1');
  const rawC2 = readVar('--bd-c2');
  const hue = (v, fb) => (Number.isFinite(v) ? ((v % 360) + 360) % 360 : fb);
  const h1 = hue(rawH1, 0);
  const h2 = hue(rawH2, h1);
  const c1 = Number.isFinite(rawC1) ? clamp(rawC1, 0, EDGE_C_READ_CEIL) : 0;
  const c2 = Number.isFinite(rawC2) ? clamp(rawC2, 0, EDGE_C_READ_CEIL) : 0;
  return {
    h1,
    h2,
    c1,
    c2,
    // Neutral only if BOTH wells are quiet.
    neutral: Math.max(c1, c2) < EDGE_NEUTRAL_C,
  };
}

const edgeChroma = (c) => clamp(c * EDGE_C_TRANSFER, 0, EDGE_C_CEIL);

/**
 * The substrate luminance class. Pure and total: always one of three strings.
 *
 *   backdropId  'paper' | 'field' | 'aurora' | 'ink'; anything else → 'field'.
 *   dark        the theme (data-mode="dark").
 *   wells       [{h, c}, ...] as backdrop.js writes them; only chroma is read.
 *               Missing/unreadable → chroma 0.
 *
 * Start from the character's base lightness for the theme, pull toward mid in
 * proportion to the loudest well's chroma, then band with closed thresholds.
 *
 * @returns {'light'|'mid'|'dark'}
 */
export function substrateClass(backdropId, dark, wells) {
  const band = SUBSTRATE_L[backdropId] || SUBSTRATE_L[SUBSTRATE_FALLBACK];
  const L = dark ? band.dark : band.light;

  let c = 0;
  if (Array.isArray(wells)) {
    for (const w of wells) {
      const v = w ? Number(w.c) : NaN;
      if (Number.isFinite(v) && v > c) c = v;
    }
  }
  const k = clamp(c / SUBSTRATE_C_REF, 0, 1);
  const lum = L + (0.5 - L) * k * SUBSTRATE_PULL;

  if (lum >= SUBSTRATE_T_LIGHT) return 'light';
  if (lum <= SUBSTRATE_T_DARK) return 'dark';
  return 'mid';
}

// The four wells, read (never written) the same way substrateEdge() does.
function readWells() {
  const out = [];
  for (let i = 1; i <= 4; i++) {
    const c = readVar('--bd-c' + i);
    out.push({ h: readVar('--bd-h' + i), c: Number.isFinite(c) ? c : 0 });
  }
  return out;
}

export const glassSplit = (t) => ({
  chrome: Math.max(0, Math.min(1, t / GLASS_STANDARD)),
  content: t > GLASS_STANDARD ? Math.max(0, Math.min(1, (t - GLASS_STANDARD) / (1 - GLASS_STANDARD))) : 0,
});

// Readout label; the number is always shown beside it.
export function glassLabel(t) {
  if (t <= 0.001) return 'Matte';
  if (Math.abs(t - GLASS_STANDARD) < 0.015) return 'Standard';
  if (t >= 0.999) return 'Showcase';
  return t < GLASS_STANDARD ? 'Below standard' : 'Toward showcase';
}

/* ═══════════════════════════════════════════════════════════════════════════
   2 · MODULE STATE
   `level` is the one public control; persistence belongs to the Appearance
   panel, which seeds it through initGlass({ level }). `tier` is the
   chrome-only fallback switch ('full' ships; 'chrome' keeps pills and rails
   glass and makes frames/overlays opaque with unchanged geometry).
   ═══════════════════════════════════════════════════════════════════════════ */

export const GLASS_TIERS = ['full', 'chrome'];

let level = GLASS_DEFAULT;
let tier = 'full';
let booted = false;
let defsEl = null;
let glassUid = 0;
let lastArea = 0;
// The transient plane's own running figure (see CAP_TRANSIENT_AREA).
let lastTransientArea = 0;
let lastCounts = { live: 0, large: 0, fullArea: 0, transient: 0 };
const glassNodes = [];

let mqTrans = null;
let mqContrast = null;

/* DESIGN-1.6 §2.6 (2026-09-25 optimize-16 w1d) · the non-media a11y inputs.
   · inAppContrast — Appearance › Contrast: More (appearance-panel.js);
   · nativeReduceTransparency / nativeIncreaseContrast — macOS nativeTheme over
     IPC once G-RT lands (theme.js ensureA11yBridge; absent → both false).
   Reduce Transparency from any source forces matte (data-glass="off", which
   the CSS renders as the §2.6 RT recipe); Increase Contrast from any source
   caps the material AND stamps html[data-ic="1"], which the CSS keys the
   §2.6 IC recipe on (the in-app toggle has no media query to ride). */
const a11y = { inAppContrast: false, nativeReduceTransparency: false, nativeIncreaseContrast: false };

export function setGlassA11y(patch) {
  const p = patch || {};
  for (const k of Object.keys(a11y)) if (typeof p[k] === 'boolean') a11y[k] = p[k];
  if (booted && hasDom()) applyGlass();
  return { ...a11y };
}
export const getGlassA11y = () => ({ ...a11y });

/** True when Increase Contrast is on from any source (media, native, in-app). */
export function increaseContrastOn() {
  return !!((mqContrast && mqContrast.matches) || a11y.nativeIncreaseContrast || a11y.inAppContrast);
}
/** True when Reduce Transparency is on from the OS (media or native). */
export function reduceTransparencyOn() {
  return !!((mqTrans && mqTrans.matches) || a11y.nativeReduceTransparency);
}

/* ═══════════════════════════════════════════════════════════════════════════
   3 · THE RESOLVER — the only reader of the accessibility media queries for
   the material and the only writer of --glass / data-glass. Everything else
   (tint, gloss, rim, lens scale, plate alpha, blur radii) derives from it.
   ═══════════════════════════════════════════════════════════════════════════ */

export function applyGlass() {
  const root = rootEl();
  if (!root) return null;

  // An outer resolve starts with no budget clamp and re-measures; the clamp
  // loop at the end re-enters applyGlass and must keep the plane it imposed.
  if (!budgetClampResolving) budgetClampPlane = null;

  let g = level;
  // Reduce Transparency (or no backdrop-filter support) forces matte; Increase
  // Contrast caps the material rather than removing it.
  if (reduceTransparencyOn() || !supportsBackdropFilter()) g = 0;
  const icOn = increaseContrastOn();
  if (icOn) g = Math.min(g, 0.35);
  // §2.6: the IC recipe's CSS hook, present or absent (never "0").
  if (icOn) root.dataset.ic = '1';
  else delete root.dataset.ic;

  const z = glassSplit(g);
  const off = g <= 0.001;
  const dark = isDarkMode();

  // data-glass: 'off' (matte), 'chrome' (the tier switch), or 'on'.
  if (off) root.dataset.glass = 'off';
  else if (tier === 'chrome') root.dataset.glass = 'chrome';
  else root.dataset.glass = 'on';
  // §2.4 Tinted | Clear, from the level the owner chose (Increase Contrast's
  // cap and Solid both land on Tinted; matte then hides the material anyway).
  root.dataset.chromeTint = chromeTintOf(level);

  const S = root.style;
  // --glass IS the chrome weight; the content zone re-points it at
  // --g-frame-glass in CSS.
  S.setProperty('--glass', z.chrome.toFixed(3));
  S.setProperty('--g-chrome-glass', z.chrome.toFixed(3));
  S.setProperty('--g-content', z.content.toFixed(3));
  // Content cards: .16 of chrome at the Standard detent, full at Showcase.
  S.setProperty('--g-frame-glass', (z.chrome * (0.16 + 0.84 * z.content)).toFixed(3));
  S.setProperty('--g-refract-frame', (0.30 + 1.00 * z.content).toFixed(3));

  // The per-theme opacity FLOOR binds the slider: alpha = 1 - g·(1 - floor),
  // so at full material the surface sits exactly on the floor and worst-case
  // contrast stays closed-form. .58 / .44 let the refracted backdrop read
  // through (higher floors read as tinted plastic); popover plates add
  // --g-overlay-a-lift on top, and chrome labels sit on plateless pills.
  const floor = dark ? 0.44 : 0.58;
  S.setProperty('--glass-floor', String(floor));
  S.setProperty('--g-a', (1 - z.chrome * (1 - floor)).toFixed(3));
  S.setProperty('--g-a-chrome', (1 - z.chrome * (1 - floor)).toFixed(3));

  // The content veil is a separate ramp: near-solid at the Standard detent
  // (a calm card that still shows the field), walking down to the same floor
  // at Showcase.
  const quiet = dark ? 0.90 : 0.945;
  const aq = 1 - z.chrome * (1 - quiet);
  S.setProperty('--g-a-frame', (aq - z.content * (aq - floor)).toFixed(3));

  // Chrome blur: never 0 while on — which is why "off" removes the property.
  S.setProperty('--g-blur', (z.chrome > 0 ? Math.max(6, BLUR_CEILING_PX * z.chrome) : 0).toFixed(1) + 'px');
  // Content-card blur (a card's lens exists only above Standard); smaller than
  // chrome because a full-card lens is a much larger pass.
  S.setProperty('--g-blur-frame', (z.content > 0 ? Math.max(3, 9 * z.content) : 0).toFixed(1) + 'px');
  // Hero cards keep full material at every detent, so their blur tracks chrome.
  S.setProperty('--g-blur-hero', (z.chrome > 0 ? Math.max(3, 9 * z.chrome) : 0).toFixed(1) + 'px');

  // Dark gets the stronger saturate: its substrate is low-chroma, so the
  // transmitted colour has further to travel.
  S.setProperty('--g-sat', (1 + (dark ? 0.78 : 0.55) * z.chrome).toFixed(2));

  /* ---- The edge-colour tokens. Two independent kill switches:
       · off — no material, so no edge colour;
       · Increase Contrast — decoration is removed (alpha AND chroma to 0),
         even though the material itself is only capped. */
  const contrastMore = icOn;
  const decorated = !(off || contrastMore);
  const sub = substrateEdge();
  // A neutral substrate keeps the rim's alpha (the edge still exists) and
  // loses only its chroma.
  const chromatic = decorated && !sub.neutral;

  const edgeA = decorated
    ? clamp(
      dark ? EDGE_A_MID_DARK : EDGE_A_MID_LIGHT,
      dark ? EDGE_A_MIN_DARK : EDGE_A_MIN_LIGHT,
      dark ? EDGE_A_MAX_DARK : EDGE_A_MAX_LIGHT,
    )
    : 0;
  // Rim alpha does not ride the slider here (that would walk through the
  // floor at low detents); CSS multiplies by --glass on the stop itself.
  const bloomA = clamp(edgeA * BLOOM_A_SHARE, 0, edgeA);

  S.setProperty('--g-edge-h', sub.h1.toFixed(1));
  S.setProperty('--g-edge-c', chromatic ? edgeChroma(sub.c1).toFixed(4) : '0');
  S.setProperty('--g-edge-h2', sub.h2.toFixed(1));
  S.setProperty('--g-edge-c2', chromatic ? edgeChroma(sub.c2).toFixed(4) : '0');
  S.setProperty('--g-edge-a', edgeA.toFixed(4));
  S.setProperty('--g-bloom-a', bloomA.toFixed(4));
  S.setProperty('--g-bloom-w', clamp(BLOOM_W_MIN + 2 * z.chrome, BLOOM_W_MIN, BLOOM_W_MAX).toFixed(1) + 'px');
  S.setProperty('--g-edge-neutral', sub.neutral ? '1' : '0');

  /* The unmodulated mirrors. 96-glass.css's context factors scale the rim and
     bloom from these *-base names; a custom property that reads itself is
     cyclic and resolves to nothing. Same number, two names, one writer. */
  S.setProperty('--g-edge-a-base', edgeA.toFixed(4));
  S.setProperty('--g-bloom-a-base', bloomA.toFixed(4));

  // Lit/dark arc split, under the same `decorated` gate as the edge chroma.
  S.setProperty('--g-edge-lit-a', decorated ? EDGE_LIT_A.toFixed(2) : '0');
  S.setProperty('--g-edge-dark-a', decorated ? EDGE_DARK_A.toFixed(2) : '0');

  // Identity value; a per-tier thickness scalar is not implemented.
  S.setProperty('--g-thick-k', '1');

  /* The three context attributes are written only here and in
     applyWindowState / setGlassExpanding. (data-hidden and data-static belong to
     backdrop.js, data-scrolled to scroll-engine.js.) */
  root.dataset.substrate = substrateClass(root.getAttribute('data-backdrop'), dark, readWells());
  applyWindowState();
  applyExpanding();

  // Resolved tokens just moved, so no travel may keep its cached inputs.
  for (const n of glassNodes) n.travel = null;
  glassRefresh();

  /* Budget clamp: glassRefresh() just rebuilt and measured every surface. If
     the frame is over budget, take a plane off the material and measure again —
     at most three passes (one per plane; the re-entrancy guard stops nested
     escalation). If still over with nothing left to switch off, that is
     reported, not hidden. */
  if (!budgetClampResolving) {
    const PLANES = ['transient', 'chrome', 'both'];
    let passes = 0;
    budgetClampResolving = true;
    try {
      let verdict = glassBudget();
      while (verdict && verdict.over && passes < PLANES.length) {
        // Start on the plane that is actually over; escalate from there.
        const start = (passes === 0 && !verdict.overTransient && verdict.overArea) ? 1 : 0;
        budgetClampPlane = PLANES[Math.max(passes, start)];
        passes = Math.max(passes, start) + 1;
        applyGlass();
        verdict = glassBudget();
      }
      budgetClampReport = {
        plane: budgetClampPlane,
        passes,
        // TRUE means the clamp ran out of planes and the frame is still over.
        over: !!(verdict && verdict.over),
      };
    } finally {
      budgetClampResolving = false;
    }
    syncClampWatch();
  }

  return {
    level: g,
    chrome: z.chrome,
    content: z.content,
    state: root.dataset.glass,
    clamp: glassClamp(),
  };
}

// The theme attribute is `data-mode` (light|dark).
function isDarkMode() {
  const root = rootEl();
  return !!root && root.getAttribute('data-mode') === 'dark';
}

/* ═══════════════════════════════════════════════════════════════════════════
   3a · RE-RESOLVE. For events that move the resolver's INPUTS underneath it:
   a substrate change (edge hue and data-substrate derive from the wells) and a
   light/dark flip (floors, alphas and saturate fork on the mode). Without it
   the rim kept the old hue and the old theme's floor until reload.
   A no-op before initGlass has booted. Called on discrete user actions only;
   idempotent (unchanged geometry short-circuits the rebuild).
   ═══════════════════════════════════════════════════════════════════════════ */
export function glassResolve() {
  if (!booted || !hasDom()) return null;
  return applyGlass();
}

export const getGlassLevel = () => level;
export const getGlassTier = () => tier;

/* ═══════════════════════════════════════════════════════════════════════════
   3b · CONTEXT RESPONSE. Three root attributes, one writer (this module):
     data-window="active|inactive"  WINDOW FOCUS, not page visibility (a hidden
       window is backdrop.js's data-hidden). Inactive glass recedes.
     data-substrate="light|mid|dark"  the deterministic luminance class.
     data-expanding="1"  present only while a source-anchored surface travels
       (materialize.js calls setGlassExpanding around its travel).
   Recession may touch --g-recede (and through it, in CSS, rim/bloom/shadow)
   but never --g-a*, --glass-floor or a filter.
   ═══════════════════════════════════════════════════════════════════════════ */

let windowActive = true;
let expanding = false;

/** True while the window has focus. Never derived from document.visibilityState. */
export const isWindowActive = () => windowActive;

function applyWindowState() {
  const root = rootEl();
  if (!root) return windowActive;
  root.dataset.window = windowActive ? 'active' : 'inactive';
  // Matte has no decoration to recede, so the weight is zeroed too.
  const off = root.dataset.glass === 'off';
  root.style.setProperty('--g-recede', !windowActive && !off ? RECEDE_W.toFixed(2) : '0');
  return windowActive;
}

function applyExpanding() {
  const root = rootEl();
  if (!root) return expanding;
  // Present or absent, never "0" — the CSS matches on the attribute.
  if (expanding) root.dataset.expanding = '1';
  else delete root.dataset.expanding;
  return expanding;
}

/**
 * Source-anchored expansion flag. This module records WHETHER a surface is
 * travelling; materialize.js decides when it starts and stops.
 *
 * @param {boolean} on
 * @returns {boolean} the resolved state
 */
export function setGlassExpanding(on) {
  expanding = !!on;
  return applyExpanding();
}

/* ---- THE DRAG PATH ---------------------------------------------------------
   While the slider is held, one rAF-coalesced pass writes root custom
   properties only (no element's backdropFilter), and data-dragging="glass"
   kills layer transitions. Release runs the full engine pass; the caller
   persists there.
   --------------------------------------------------------------------------- */
let dragQueued = false;

export function setGlassLevel(next, opts) {
  const dragging = !!(opts && opts.dragging);
  const v = Number(next);
  level = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : GLASS_DEFAULT;
  const root = rootEl();
  if (!root) return level;

  if (dragging) {
    root.dataset.dragging = 'glass';
    if (!dragQueued && typeof requestAnimationFrame === 'function') {
      dragQueued = true;
      requestAnimationFrame(() => {
        dragQueued = false;
        applyGlassRootOnly();
      });
    } else if (typeof requestAnimationFrame !== 'function') {
      applyGlassRootOnly();
    }
    return level;
  }

  delete root.dataset.dragging;
  applyGlass();
  return level;
}

// The drag preview: the same resolver with the per-element pass muted, so
// the arithmetic exists once.
let suppressElementPass = false;
function applyGlassRootOnly() {
  suppressElementPass = true;
  try {
    applyGlass();
  } finally {
    suppressElementPass = false;
  }
}

/* ---- the chrome-only tier switch ('full' | 'chrome') ---------------------- */
export function setGlassTier(next) {
  tier = GLASS_TIERS.includes(next) ? next : 'full';
  applyGlass();
  return tier;
}

/* ═══════════════════════════════════════════════════════════════════════════
   4 · THE DISPLACEMENT MAP
   Per pixel: signed distance to the rounded rect, its outward normal, and a
   refraction magnitude from a convex squircle bezel profile through Snell's
   law (n 1 → 1.5). Encoded R = 128 + nx·m·127, G = 128 + ny·m·127 (128 = no
   shift): maximal at the rim, zero at the bezel's inner edge, a gentle warp
   inside. BLUE carries the frost weight the filter grades its blur through.
   ═══════════════════════════════════════════════════════════════════════════ */

function sdRoundRect(px, py, hw, hh, r) {
  const qx = Math.abs(px) - (hw - r);
  const qy = Math.abs(py) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Convex squircle h(u) = (1 - (1-u)^4)^(1/4), u = 0 at the rim: the
// backdrop compresses into the rim, the real-glass signature.
const profile = (u) => {
  const v = 1 - u;
  return Math.pow(Math.max(0, 1 - v * v * v * v), 0.25);
};

export function buildLUT(bezel, thickness) {
  const N = 256;
  const lut = new Float32Array(N + 1);
  let max = 0;
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const d = 1 / (N * 2);
    const u1 = Math.max(0, u - d);
    const u2 = Math.min(1, u + d);
    const slope = thickness * (profile(u2) - profile(u1)) / ((u2 - u1) * bezel);
    const t1 = Math.atan(Math.abs(slope));
    const t2 = Math.asin(Math.min(1, Math.sin(t1) / IOR));   // Snell
    const m = thickness * Math.tan(t1 - t2);
    lut[i] = m;
    if (m > max) max = m;
  }
  if (max > 0) for (let i = 0; i <= N; i++) lut[i] /= max;
  return lut;
}

// RIM_BAND  the clear (low-frost) band as a multiple of the bezel, so the
//           displacement is seen rather than smeared;
// BAND_CAP  capped at this fraction of the half-extent so a short bar keeps a
//           frosted core;
// WAVE_AMP  the interior warp floor — summed into the same R/G channels,
//           weighted by 1 minus the rim term, so there is no seam.
const RIM_BAND = 1.65;
const BAND_CAP = 0.42;
const WAVE_AMP = 0.14;
const TAU = Math.PI * 2;

// The filter region is padded beyond the element: rim pixels sample outward
// (edge-colour bloom) and the graded blur needs real samples past the edge.
// Derived from the bezel only, so dragging the slider never changes the key.
const padOf = (bezel) => Math.min(56, Math.round(bezel * 1.2) + 34);
const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/* One rounded-rect shape painted into a map buffer. (ox, oy) is the shape's
   top-left in buffer pixels; everything the shape does not cover keeps the
   neutral fill (128, 128, 0). Shared by the per-surface map and the §2.7
   group map, so a lone capsule and a grouped one bend light identically. */
function paintShapeInto(D, W, ox, oy, w, h, radius, bezel, thickness) {
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.min(radius, Math.min(hw, hh));
  const bz = Math.max(1, Math.min(bezel, Math.min(hw, hh) - 1));
  const lut = buildLUT(bz, Math.max(1, thickness));

  // The frost ramp is a smoothstep, so there is no ring boundary to see.
  const band = Math.min(bz * RIM_BAND, Math.min(hw, hh) * BAND_CAP);
  // Clear band before the frost ramp starts.
  const rampA = band * 0.55;
  // Clamp the ramp end to the available depth, or a short element never
  // reaches full frost and its labels lose their ground.
  const rampB = Math.min(band * 1.95, Math.min(hw, hh) * 0.85);
  // Long-wavelength interior warp: contours bend rather than ripple.
  const lx = Math.max(240, w) * 0.62;
  const ly = Math.max(140, h) * 0.78;

  for (let y = oy; y < oy + h; y++) {
    const py = y - oy + 0.5 - hh;
    for (let x = ox; x < ox + w; x++) {
      const px = x - ox + 0.5 - hw;
      const i = (y * W + x) * 4;
      const sd = sdRoundRect(px, py, hw, hh, r);
      const dist = -sd;
      // Outside the shape: leave the neutral, unfrosted fill.
      if (sd >= 0) continue;
      let dx = 0;
      let dy = 0;
      if (dist < bz) {
        const e = 0.75;
        let nx = sdRoundRect(px + e, py, hw, hh, r) - sdRoundRect(px - e, py, hw, hh, r);
        let ny = sdRoundRect(px, py + e, hw, hh, r) - sdRoundRect(px, py - e, hw, hh, r);
        const len = Math.hypot(nx, ny) || 1;
        nx /= len;
        ny /= len;
        const m = lut[Math.round((dist / bz) * 256)];
        dx = nx * m;
        dy = ny * m;
      }
      const iw = Math.min(1, dist / bz);
      dx += WAVE_AMP * iw * Math.sin(px / lx * TAU + 0.7) * Math.cos(py / ly * TAU * 0.8);
      dy += WAVE_AMP * iw * Math.cos(px / lx * TAU * 0.85) * Math.sin(py / ly * TAU + 1.9);
      D[i] = Math.max(0, Math.min(255, Math.round(128 + dx * 127)));
      D[i + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 127)));
      // BLUE = the frost weight the filter chain grades its blur through.
      D[i + 2] = Math.round(255 * smoothstep((dist - rampA) / (rampB - rampA)));
      D[i + 3] = 255;
    }
  }
}

function neutralFill(D) {
  for (let i = 0; i < D.length; i += 4) { D[i] = 128; D[i + 1] = 128; D[i + 2] = 0; D[i + 3] = 255; }
}

export function makeDisplacementMap(w, h, radius, bezel, thickness) {
  w = Math.max(2, Math.round(w));
  h = Math.max(2, Math.round(h));
  const bz = Math.max(1, Math.min(bezel, Math.min(w / 2, h / 2) - 1));
  const pad = padOf(bz);
  const W = w + pad * 2;
  const H = h + pad * 2;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(W, H);
  neutralFill(img.data);
  paintShapeInto(img.data, W, pad, pad, w, h, radius, bezel, thickness);
  ctx.putImageData(img, 0, 0);
  return { href: cv.toDataURL('image/png'), pad };
}

/* §2.7 · THE COMBINED MAP (GlassEffectContainer). One map for a whole
   capsule group: every member's shape painted at its offset inside the
   group's union box, neutral everywhere between them. `shapes` are
   {x, y, w, h, radius, bezel, thickness} in union-box pixels. The pad is the
   widest member's, so every rim samples real pixels past its edge. */
export function makeGroupDisplacementMap(uw, uh, shapes) {
  uw = Math.max(2, Math.round(uw));
  uh = Math.max(2, Math.round(uh));
  let pad = 0;
  for (const sh of shapes) {
    const bz = Math.max(1, Math.min(sh.bezel, Math.min(sh.w / 2, sh.h / 2) - 1));
    pad = Math.max(pad, padOf(bz));
  }
  const W = uw + pad * 2;
  const H = uh + pad * 2;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(W, H);
  neutralFill(img.data);
  for (const sh of shapes) {
    const w = Math.max(2, Math.round(sh.w));
    const h = Math.max(2, Math.round(sh.h));
    const ox = Math.max(0, Math.min(W - w, pad + Math.round(sh.x)));
    const oy = Math.max(0, Math.min(H - h, pad + Math.round(sh.y)));
    paintShapeInto(img.data, W, ox, oy, w, h, sh.radius, sh.bezel, sh.thickness);
  }
  ctx.putImageData(img, 0, 0);
  return { href: cv.toDataURL('image/png'), pad };
}

/* The group lens's clip: the union of its members' rounded rects, as one
   path() (non-zero fill, so the gaps between capsules stay untouched). */
export function groupClipPath(shapes) {
  const f = (n) => Math.round(n * 100) / 100;
  const parts = shapes.map((sh) => {
    const r = Math.max(0, Math.min(sh.radius, sh.w / 2, sh.h / 2));
    const x = sh.x;
    const y = sh.y;
    const w = sh.w;
    const h = sh.h;
    return `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)}`
      + `V${f(y + h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}`
      + `H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)}`
      + `V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`;
  });
  return `path('${parts.join('')}')`;
}

/* ---- THE MAP CACHE ---------------------------------------------------------
   A map is a pure function of (w, h, radius, bezel, thickness), so it is
   cached by that key, not per element: a route that mounts the same chrome as
   the last one reuses its maps (a fresh build is ~80ms canvas + ~24ms
   toDataURL). Bounded LRU — an unbounded cache of data: URLs is a leak. */
const MAP_CACHE_MAX = 64;
const mapCache = new Map();

function cachedDisplacementMap(key, w, h, radius, bezel, thickness) {
  const hit = mapCache.get(key);
  if (hit) {
    // refresh recency so on-screen chrome is never the evicted entry
    mapCache.delete(key);
    mapCache.set(key, hit);
    return hit;
  }
  const map = makeDisplacementMap(w, h, radius, bezel, thickness);
  mapCache.set(key, map);
  if (mapCache.size > MAP_CACHE_MAX) mapCache.delete(mapCache.keys().next().value);
  return map;
}

/* Geometry-only, so theme/accent/substrate never invalidate it. Exported for
   tests and for changes to the profile arithmetic, which the key cannot see. */
export function clearGlassMapCache() {
  mapCache.clear();
}

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE ONE FILTER
   stdDeviation cannot vary per pixel, so a blurred and an unblurred branch are
   blended through the frost mask in the map's BLUE channel:
     feImage → map · feDisplacementMap(SourceGraphic) → disp ·
     feGaussianBlur(disp) → soft · feColorMatrix(map: B→A) → fmask ·
     (soft IN fmask) OVER disp.
   = soft·m + disp·(1 − m), because the backdrop under a lens is opaque — the
   same pixels the old `soft IN fmask + disp OUT fmask` arithmetic sum made
   (live diff 2026-09-24: sidebar max Δ 2/255). Glass O (optimize-16): the
   mask must be consumed ONCE. Two masked branches (IN + OUT, or the same pair
   through feMerge / arithmetic) took the 224×826 sidebar lens past the frame
   budget on every scrolled frame — Music release 20-44 frames over 16.7ms per
   5,000px against 2-5 with this chain. Never merge clearIn over softIn either:
   (1 − m) applied twice darkens the frost ramp into a ring.
   filterUnits must be userSpaceOnUse with the exact padded pixel box
   (objectBoundingBox misplaces the lens); backdrop-filter clips the result to
   the border box, so the padding costs no visible area.
   ═══════════════════════════════════════════════════════════════════════════ */

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

export function buildFilter(id, w, h, href, scale, pad, std) {
  const X = -pad;
  const Y = -pad;
  const W = w + pad * 2;
  const H = h + pad * 2;
  const f = svgEl('filter', {
    id,
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    x: X, y: Y, width: W, height: H,
    'color-interpolation-filters': 'sRGB',
  });
  const im = svgEl('feImage', { x: X, y: Y, width: W, height: H, preserveAspectRatio: 'none', result: 'map' });
  im.setAttribute('href', href);
  im.setAttributeNS(XLINKNS, 'xlink:href', href);
  f.appendChild(im);
  f.appendChild(svgEl('feDisplacementMap', {
    in: 'SourceGraphic', in2: 'map', scale,
    xChannelSelector: 'R', yChannelSelector: 'G', result: 'disp',
  }));
  f.appendChild(svgEl('feGaussianBlur', { in: 'disp', stdDeviation: std, edgeMode: 'duplicate', result: 'soft' }));
  f.appendChild(svgEl('feColorMatrix', {
    in: 'map', type: 'matrix', result: 'fmask',
    values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0',
  }));
  f.appendChild(svgEl('feComposite', { in: 'soft', in2: 'fmask', operator: 'in', result: 'softIn' }));
  f.appendChild(svgEl('feComposite', { in: 'softIn', in2: 'disp', operator: 'over' }));
  return f;
}

/* ═══════════════════════════════════════════════════════════════════════════
   6 · MOUNT, SCALE, REBUILD. One backdrop-filter element (the lens) per zone:
     CHROME  (pills)            lens only — the tint veil is enough;
     FRAME   (cards, workbench) lens + floor-clamped plate;
     OVERLAY (menus, sheets)    lens + plate — the most opaque tier.
   ═══════════════════════════════════════════════════════════════════════════ */

const LAYERS_CHROME = ['lens', 'tint', 'gloss', 'rim', 'grain'];
const LAYERS_FRAME = ['lens', 'plate', 'tint', 'gloss', 'rim', 'grain'];
const LAYERS_OVERLAY = ['lens', 'plate', 'tint', 'gloss', 'rim', 'grain'];

export function mountGlass(el) {
  if (el.dataset.lgMounted) return;
  el.dataset.lgMounted = '1';
  // `.lg--chrome` strips carry small text, so they take the overlay set (with
  // the plate); CSS pulls both to inset 0 as one surface.
  const names = el.classList.contains('lg--chrome') ? LAYERS_OVERLAY
    : (el.classList.contains('lg--frame') || el.classList.contains('lg--workbench')) ? LAYERS_FRAME
      : el.classList.contains('lg--overlay') ? LAYERS_OVERLAY
        : LAYERS_CHROME;
  const first = el.firstElementChild;
  for (const n of names) {
    const d = document.createElement('div');
    d.className = 'lg__' + n;
    el.insertBefore(d, first);
  }
}

function cssNum(el, prop, fb) {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(prop));
  return Number.isFinite(v) ? v : fb;
}

// Refraction in bezel units, never px: a fixed px scale reads as a lens on a
// large slab and as a tear on a thin bar.
const currentScale = (el) => cssNum(el, '--g-refract', 1.3) * cssNum(el, '--g-bezel', 6) * cssNum(el, '--glass', 1);

// DESIGN-1.6 §2.1 (2026-09-25 optimize-16 w1d): glass lives on CHROME only.
// A content frame, a hero card or a route workbench never carries a lens at
// any level — content sits opaque on the window. (Before 1.6 a frame walked
// toward full material above the Standard detent.) The CSS hides these
// surfaces outright (display:contents, 96-glass.css); this predicate keeps the
// engine from ever building a map or a filter for one. Unit 3.2 deletes the
// branch with the classes.
function isQuietFrame(el) {
  return el.classList.contains('lg--frame')
    || el.classList.contains('lg--workbench')
    || el.classList.contains('lg--hero')
    || isContentPlaneGlass(el);
}

/* §2.1 (w1d fix round): a glass capsule rendered INSIDE the content plane
   (#main-content) or on the Present stage is content, not chrome — the
   Reports presets strip, a screen's segmented sub-nav while it sits in the
   page, the map scrubber, the Present dock. It keeps its shape but no lens
   (96-glass.css gives it the matte recipe). Exempt: menus, popovers and
   sheets that open from content (overlay tier), the floating compare tray
   (a toast-like panel), the Appearance specimen, and a sub-nav a screen has
   docked into the toolbar band (data-glass-docked, §2.1 ".xcap when the
   sidebar is collapsed"). */
export const CONTENT_PLANE_SELECTOR = '#main-content, .mm-stage';
export function isContentPlaneGlass(el) {
  if (!el || typeof el.closest !== 'function' || !el.classList) return false;
  if (!el.closest(CONTENT_PLANE_SELECTOR)) return false;
  if (el.closest('[data-glass-docked]')) return false;
  const c = el.classList;
  return !(c.contains('lg--specimen') || c.contains('lg--overlay') || c.contains(TRANSIENT_CLASS)
    || c.contains('pop') || c.contains('cpt-tray'));
}

/* §2.1: the sidebar is Regular glass, FROST ONLY — a plain
   blur()+saturate()+brightness() backdrop-filter with no url(#…) displacement
   map (a 256×900 map pass is the single most expensive lens on screen, and
   Apple's sidebar does not lens its content). Opt-in by data-lens="frost", and
   the sidebar plate is frost by definition. */
export const FROST_SAT = 1.6;
export const FROST_BRIGHT = 1.01;
export const FROST_BLUR_MAX = 12;
/* Frost costs about half a lensed pass (no feImage/feDisplacementMap/mask
   composite), so it is charged at half its area (§2.7 area recount). */
export const FROST_AREA_WEIGHT = 0.5;

export function isFrostSurface(el) {
  if (!el) return false;
  if (el.dataset && el.dataset.lens === 'frost') return true;
  return !!(el.classList && el.classList.contains('sb-plate') && typeof el.closest === 'function' && el.closest('#sidebar'));
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE BUDGET CLAMP. Over budget, the engine takes the lens OFF a plane rather
   than lowering the level: area counts surfaces that carry a lens at all, so a
   weaker lens removes no compositing pass. Escalation, cheapest first:
     1 · transient (the surface just opened) · 2 · chrome · 3 · both.
   Stops as soon as the frame is under cap. A clamped surface keeps its veil
   and plate — contrast can only improve. Nothing is sticky: every outer
   applyGlass() starts unclamped and re-measures.
   ═══════════════════════════════════════════════════════════════════════════ */
let budgetClampPlane = null;      // null | 'transient' | 'chrome' | 'both'
let budgetClampResolving = false; // re-entrancy guard for the escalation loop
let budgetClampReport = { plane: null, passes: 0, over: false };

function isBudgetClamped(el) {
  if (!budgetClampPlane) return false;
  if (budgetClampPlane === 'both') return true;
  const transient = !!(el.classList && el.classList.contains(TRANSIENT_CLASS));
  return budgetClampPlane === 'transient' ? transient : !transient;
}

/* THE RELEASE PATH (2026-09-24 optimize-16 Fix P). The clamp is only ever
   decided inside applyGlass(), and nothing re-resolves when an overlay CLOSES:
   change the theme with the Appearance popover open (chrome 16% + popover 19%
   = 35% of 25%) and the chrome went matte and stayed matte until reload.
   So while a clamp holds, every measurement also prices the frame as if the
   clamp were lifted (areaBudget's `held` figures); the moment that fits, one
   deferred resolve lifts it. A clamp is also watched on a slow timer so a
   close path that never measures (a popover hidden without a glass call)
   still gets noticed. The watch exists only while a plane is clamped. */
const CLAMP_WATCH_MS = 500;
let clampWatch = null;
let clampReleaseQueued = false;

function syncClampWatch() {
  if (budgetClampPlane && !clampWatch && typeof setInterval === 'function') {
    clampWatch = setInterval(() => {
      try { areaBudget(); } catch (_) { /* the meter must never break the chrome */ }
    }, CLAMP_WATCH_MS);
    // Never keep a process (the node test runner) alive for a meter.
    if (clampWatch && typeof clampWatch.unref === 'function') clampWatch.unref();
  } else if (!budgetClampPlane && clampWatch) {
    clearInterval(clampWatch);
    clampWatch = null;
  }
}

function queueClampRelease() {
  if (clampReleaseQueued) return;
  clampReleaseQueued = true;
  setTimeout(() => {
    clampReleaseQueued = false;
    // An outer resolve starts unclamped and re-measures, so it either lifts
    // the clamp or re-imposes exactly what the frame still needs.
    if (budgetClampPlane && !budgetClampResolving && booted) applyGlass();
  }, 0);
}

/** The clamp's live state, for the Appearance readout and for probes. */
export function glassClamp() {
  return { ...budgetClampReport };
}

// The chrome-only tier at element level: frames, workbenches and overlays
// carry no lens (geometry is unchanged in CSS).
function isTierSuppressed(el) {
  if (tier !== 'chrome') return false;
  if (el.classList.contains('lg--specimen')) return false;
  return el.classList.contains('lg--frame')
    || el.classList.contains('lg--workbench')
    || el.classList.contains('lg--overlay');
}

// Everything applyScale reads, from ONE computed-style object.
function readScaleInputs(el, blurProp) {
  const cs = getComputedStyle(el);
  const num = (prop, fb) => {
    const v = parseFloat(cs.getPropertyValue(prop));
    return Number.isFinite(v) ? v : fb;
  };
  return {
    blur: num(blurProp, 0),
    sat: num('--g-sat', 1.5),
    bright: num('--g-bright', 1.01),
    refract: num('--g-refract', 1.3),
    bezel: num('--g-bezel', 6),
    glass: num('--glass', 1),
  };
}

// During a travel only --g-blur and --g-refract move, and materialize.js
// writes both inline on the surface. The other inputs are read once per
// travel and cached on the record (cleared by any rebuild or resolve); the
// two ramped ones are read from the inline style, a string read that forces
// no style recalc.
function travelScaleInputs(rec, blurProp) {
  if (!rec.travel) rec.travel = readScaleInputs(rec.el, blurProp);
  const t = rec.travel;
  const style = rec.el.style;
  const inline = (prop, fb) => {
    const v = parseFloat(style.getPropertyValue(prop));
    return Number.isFinite(v) ? v : fb;
  };
  return {
    ...t,
    blur: blurProp === '--g-blur' ? inline('--g-blur', t.blur) : t.blur,
    refract: inline('--g-refract', t.refract),
  };
}

function applyFrost(rec, preBlur) {
  const root = rootEl();
  const off = !!root && root.dataset.glass === 'off';
  const clamped = isBudgetClamped(rec.el);
  rec.active = !(off || clamped);
  if (!rec.active) { clearLensFilter(rec.lens); return; }
  const blur = Math.min(FROST_BLUR_MAX, Number.isFinite(preBlur) ? preBlur : cssNum(rec.el, '--g-blur', FROST_BLUR_MAX));
  const fx = `blur(${blur.toFixed(1)}px) saturate(${FROST_SAT}) brightness(${FROST_BRIGHT})`;
  rec.lens.style.backdropFilter = fx;
  rec.lens.style.webkitBackdropFilter = fx;
}

// Which blur token a surface's filter reads (frame / hero / chrome).
function blurPropOf(el) {
  const isFrame = el.classList.contains('lg--frame') || el.classList.contains('lg--workbench');
  if (!isFrame) return '--g-blur';
  return el.classList.contains('lg--hero') ? '--g-blur-hero' : '--g-blur-frame';
}

// `pre` (optional): scale inputs already read in a batch read phase, so a
// write pass never forces a style flush (2026-09-27 optimize-16 w2c perf).
function applyScale(rec, fromTravel, pre) {
  if (rec.frost) { applyFrost(rec, pre && pre.frostBlur); return; }
  if (rec.grouped) { rec.active = false; clearLensFilter(rec.lens); return; }
  if (!rec.f) return;
  const root = rootEl();
  const off = !!root && root.dataset.glass === 'off';

  // Content cards at or below Standard carry no backdrop-filter at all: the
  // veil is near-opaque there, so a full-card pass would render an invisible
  // difference at real cost. Grain, rim, veil and hover specular keep them in
  // the same optical world.
  const isFrame = rec.el.classList.contains('lg--frame') || rec.el.classList.contains('lg--workbench');
  const isHero = rec.el.classList.contains('lg--hero');
  const quiet = isQuietFrame(rec.el) || isTierSuppressed(rec.el) || isBudgetClamped(rec.el);
  rec.active = !(off || quiet);
  if (quiet && !off) {
    clearLensFilter(rec.lens);
    return;
  }

  // Every zone's blur is the graded one inside its own filter (never a CSS
  // blur(), which is uniform). Frame blur stays smaller than chrome blur.
  const blurProp = isFrame ? (isHero ? '--g-blur-hero' : '--g-blur-frame') : '--g-blur';
  const inp = fromTravel ? travelScaleInputs(rec, blurProp) : (pre && pre.sc ? pre.sc : readScaleInputs(rec.el, blurProp));
  const fb = inp.blur;

  const fx = off ? 'none'
    : `url(#${rec.id}) saturate(${inp.sat}) brightness(${inp.bright})`;

  const dm = rec.f.querySelector('feDisplacementMap');
  if (dm) dm.setAttribute('scale', inp.refract * inp.bezel * inp.glass);
  // Sigma is a live attribute like scale — the map is geometry-only, so the
  // slider never regenerates one. Capped at 0.45 of the pad: beyond that it
  // samples past the padded region and fades the interior edge.
  const gb = rec.f.querySelector('feGaussianBlur');
  if (gb) gb.setAttribute('stdDeviation', Math.max(0, Math.min(fb, (rec.pad || 0) * 0.45)).toFixed(2));

  /* TRAVEL FROST (2026-09-27 optimize-16 w2c perf). While a surface travels
     (materialize.js: scale .92 → 1), its lens is the plain frost recipe —
     blur(ramped --g-blur) + saturate + brightness, no url(#…) displacement
     pass — and the lensed filter lands at settle (glassRefresh). Measured at
     1728@2x, the command palette's open dropped ~45 frames at 120 Hz with the
     displacement lens re-rasterised under a scaling surface, ~12 with frost,
     ~10 with no lens at all. §3.2 ramps refraction from 0 over the travel;
     frost is that ramp's cheap start state held for the travel's ~0.4 s, and
     the diffusion ramp is kept. The filter's attributes above still track the
     ramp, so settle lands on a filter that is already at rest. */
  if (fromTravel && !off) {
    const blurPx = Math.max(0, Math.min(FROST_BLUR_MAX, fb));
    const frostFx = `blur(${blurPx.toFixed(2)}px) saturate(${inp.sat}) brightness(${inp.bright})`;
    rec.lens.style.backdropFilter = frostFx;
    rec.lens.style.webkitBackdropFilter = frostFx;
    return;
  }

  if (off) clearLensFilter(rec.lens);
  else {
    rec.lens.style.backdropFilter = fx;
    rec.lens.style.webkitBackdropFilter = fx;
  }
}

// Removed, never zeroed: a zero blur still creates a layer and a
// containing block.
function clearLensFilter(lens) {
  lens.style.removeProperty('backdrop-filter');
  lens.style.removeProperty('-webkit-backdrop-filter');
}

// The map and filter region live in the element's LAYOUT box
// (offsetWidth/offsetHeight), which a transform does not move — so a
// transform travel (materialize.js scales every frame) never changes the key
// or regenerates a map. areaBudget deliberately uses getBoundingClientRect:
// it measures visual, on-screen area.
function geometryBox(el) {
  // offsetWidth/Height are HTMLElement-only; fall back to the rect elsewhere.
  const w = Number.isFinite(el.offsetWidth) ? el.offsetWidth : null;
  const h = Number.isFinite(el.offsetHeight) ? el.offsetHeight : null;
  if (w != null && h != null) return { w, h };
  const r = el.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height) };
}

/* ---- READ/WRITE SPLIT ------------------------------------------------------
   readGeometryInputs() is the read half (layout box + computed style, no DOM
   writes); applyRebuildFromInputs() is the write half. glassScan() reads a
   whole batch before writing any of it, so N mounts cost one forced layout
   instead of one per node. rebuild() composes the two for single-node callers. */
function readGeometryInputs(el) {
  const { w, h } = geometryBox(el);
  if (!w || !h) return { w, h };

  // Frost surfaces carry no map at all (§2.1).
  if (isFrostSurface(el)) return { w, h, frost: true, frostBlur: cssNum(el, '--g-blur', FROST_BLUR_MAX) };

  // A grouped capsule's lens belongs to its group (§2.7): no map of its own.
  if (groupedMembers.has(el)) return { w, h, grouped: true };

  // A quiet card never mounts its lens, so it gets no map.
  if (isQuietFrame(el) || isTierSuppressed(el) || isBudgetClamped(el)) {
    return { w, h, quiet: true };
  }

  const cs = getComputedStyle(el);
  const radius = parseFloat(cs.borderTopLeftRadius) || 0;
  const bezel = cssNum(el, '--g-bezel', 6);
  const thickness = cssNum(el, '--g-thickness', 12);
  const key = [w, h, radius, bezel, thickness].join(':');
  // Everything the write half's applyScale / buildFilter would otherwise read
  // AFTER a write (a forced style flush per node) — read here, in the batch.
  const sc = readScaleInputs(el, blurPropOf(el));
  return { w, h, quiet: false, radius, bezel, thickness, key, sc };
}

function applyRebuildFromInputs(rec, inputs, force) {
  const el = rec.el;
  rec.travel = null;
  if (!inputs.w || !inputs.h) return;

  if (inputs.frost) {
    if (rec.f) { rec.f.remove(); rec.f = null; }
    rec.key = null;
    rec.frost = true;
    applyFrost(rec, inputs.frostBlur);
    return;
  }
  rec.frost = false;
  rec.grouped = !!inputs.grouped;

  // Crossing the Standard detent must force a genuine rebuild next time.
  // A grouped capsule is quiet the same way: the group's lens is its lens.
  if (inputs.quiet || inputs.grouped) {
    if (rec.f) { rec.f.remove(); rec.f = null; }
    rec.key = null;
    rec.active = false;
    clearLensFilter(rec.lens);
    return;
  }

  const { w, h, radius, bezel, thickness, key, sc } = inputs;
  if (!force && key === rec.key) { applyScale(rec, false, inputs); return; }
  rec.key = key;
  const map = cachedDisplacementMap(key, w, h, radius, bezel, thickness);
  rec.pad = map.pad;
  if (rec.f) rec.f.remove();
  rec.f = buildFilter(rec.id, w, h, map.href, sc ? sc.refract * sc.bezel * sc.glass : currentScale(el), map.pad, 0);
  if (defsEl) defsEl.appendChild(rec.f);
  applyScale(rec, false, inputs);
}

/* The batch form of rebuild(): read every node, then write every node — one
   style/layout flush for the whole set instead of one per node. */
function rebuildBatch(recs, force) {
  if (!recs.length) return;
  const inputs = recs.map((n) => readGeometryInputs(n.el));
  for (let i = 0; i < recs.length; i++) applyRebuildFromInputs(recs[i], inputs[i], force);
}

/* ═══════════════════════════════════════════════════════════════════════════
   6b · CAPSULE GROUPS — DESIGN-1.6 §2.7 PLAN OF RECORD (GlassEffectContainer;
   2026-09-25 optimize-16 w1d fix round). A toolbar group renders as ONE
   container with ONE lens and ONE combined map: a single backdrop-filter pass
   over the group's union box, clipped to the union of its capsules, instead
   of one pass per capsule. The members keep their own tint, gloss, rim and
   grain (the veil and the specular are per shape); only their lens goes
   quiet. The host is any `[data-glass-group]` element — the trailing
   [Journal · Bell · Avatar] group (`#utilcap`, layout/shell.js) — and the
   toolbar's leading group (`#chrome > .cx-l`: history plus a docked centre
   capsule) by definition. The Search capsule is NOT grouped: it sits in
   `.cx-r` beside the trailing group and keeps its own lens (w1d integration,
   2026-09-25; the fix round grouped all of `.cx-r`, Search included). A group
   forms only with two or more laid-out capsule children; overlays and sheets
   that live beside the capsules (the account menu, the bell menu) are never
   members.
   ═══════════════════════════════════════════════════════════════════════════ */
export const GROUP_HOST_SELECTOR = '[data-glass-group], #chrome > .cx-l';
const GROUP_LENS_CLASS = 'lg-group__lens';

const glassGroups = [];              // { host, lens, members, id, f, key, pad, active, area }
let groupedMembers = new Set();      // capsule elements whose lens the group owns

function isGroupMember(el) {
  if (!el || !el.classList || !el.classList.contains('lg')) return false;
  if (!el.hasAttribute || !el.hasAttribute('data-glass')) return false;
  if (el.classList.contains('lg--overlay') || el.classList.contains(TRANSIENT_CLASS) || el.classList.contains('pop')) return false;
  if (el.hidden) return false;
  return true;
}

// Read-only: which laid-out capsules each host groups this pass.
function readGroupMembership() {
  const out = [];
  for (const host of document.querySelectorAll(GROUP_HOST_SELECTOR)) {
    const members = [];
    for (const c of host.children) {
      if (!isGroupMember(c)) continue;
      const { w, h } = geometryBox(c);
      if (w > 0 && h > 0) members.push(c);
    }
    out.push({ host, members: members.length >= 2 ? members : [] });
  }
  return out;
}

function dropGroup(i) {
  const g = glassGroups[i];
  if (g.f) g.f.remove();
  if (g.lens && g.lens.isConnected) g.lens.remove();
  glassGroups.splice(i, 1);
}

function groupActiveNow(g) {
  const root = rootEl();
  const off = !!root && root.dataset.glass === 'off';
  return !(off || isBudgetClamped(g.host));
}

function applyGroupScale(g, pre) {
  g.active = groupActiveNow(g);
  if (!g.active || !g.f || !g.members.length) { clearLensFilter(g.lens); return; }
  const inp = pre || readScaleInputs(g.members[0], '--g-blur');
  const dm = g.f.querySelector('feDisplacementMap');
  if (dm) dm.setAttribute('scale', inp.refract * inp.bezel * inp.glass);
  const gb = g.f.querySelector('feGaussianBlur');
  if (gb) gb.setAttribute('stdDeviation', Math.max(0, Math.min(inp.blur, (g.pad || 0) * 0.45)).toFixed(2));
  const fx = `url(#${g.id}) saturate(${inp.sat}) brightness(${inp.bright})`;
  g.lens.style.backdropFilter = fx;
  g.lens.style.webkitBackdropFilter = fx;
}

/* Membership first (the member records read it), then geometry. Called at the
   head of every refresh / settle / resize pass, and by the scan only when the
   group STRUCTURE changed (groupStructureChanged below).

   2026-09-27 optimize-16 w2c perf: READ ALL, THEN WRITE ALL. The pass used to
   interleave per group — read the members' rects, write the lens to 0,0, read
   the lens rect, write its box, read the members' computed style for the
   filter — which forced a fresh style/layout at every read (measured 5–7 ms
   each at 1728@2x, four of them per commit). Now: (W1) structural writes
   (a new lens is created AT 0,0), (R) every read for every group, (W2) every
   write. The lens origin is recovered from its current px offset instead of
   parking it at 0,0 and re-reading. */
function syncGroups(force) {
  if (!hasDom()) return;
  const plan = readGroupMembership();
  const next = new Set();
  for (const p of plan) for (const m of p.members) next.add(m);
  groupedMembers = next;

  // Drop groups whose host left, or that no longer have two members.
  for (let i = glassGroups.length - 1; i >= 0; i--) {
    const g = glassGroups[i];
    const p = plan.find((q) => q.host === g.host);
    if (!g.host.isConnected || !p || !p.members.length) dropGroup(i);
  }

  // W1 · structure: find or create each live group and its lens.
  const live = [];
  for (const p of plan) {
    if (!p.members.length) continue;
    let g = glassGroups.find((q) => q.host === p.host);
    if (!g) {
      g = { host: p.host, lens: null, members: [], id: 'lgg-' + (++glassUid), f: null, key: null, pad: 0, active: false, area: 0 };
      glassGroups.push(g);
    }
    g.members = p.members;
    if (!g.lens || !g.lens.isConnected || g.lens.parentNode !== g.host) {
      const lens = document.createElement('div');
      lens.className = GROUP_LENS_CLASS;
      lens.setAttribute('aria-hidden', 'true');
      lens.dataset.lgGroup = g.id;
      // Born at the containing block's origin, so the read phase below
      // measures that origin directly.
      lens.style.left = '0px';
      lens.style.top = '0px';
      // FIRST child: an absolutely placed box paints before the capsules
      // that follow it, so their veils sit on the one shared lens.
      g.host.insertBefore(lens, g.host.firstChild);
      g.lens = lens;
      g.key = null;
    }
    live.push(g);
  }

  // R · every read, for every group, before any write. The union box in
  // viewport pixels; each shape's layout size (offsetWidth/Height,
  // transform-free) at its offset in it.
  const reads = live.map((g) => {
    const rects = g.members.map((m) => m.getBoundingClientRect());
    // Unrounded: the lens lands on the capsules' own sub-pixel positions.
    const x0 = Math.min(...rects.map((r) => r.left));
    const y0 = Math.min(...rects.map((r) => r.top));
    const x1 = Math.max(...rects.map((r) => r.right));
    const y1 = Math.max(...rects.map((r) => r.bottom));
    const shapes = g.members.map((m, i) => {
      const cs = getComputedStyle(m);
      const box = geometryBox(m);
      return {
        x: Math.round((rects[i].left - x0) * 100) / 100,
        y: Math.round((rects[i].top - y0) * 100) / 100,
        w: box.w,
        h: box.h,
        radius: parseFloat(cs.borderTopLeftRadius) || 0,
        bezel: cssNum(m, '--g-bezel', 6),
        thickness: cssNum(m, '--g-thickness', 12),
      };
    });
    // Where the lens's containing block puts (0,0): the lens's rect minus the
    // px offset this engine last wrote on it (a new lens was born at 0,0).
    const lr = g.lens.getBoundingClientRect();
    const curL = parseFloat(g.lens.style.left) || 0;
    const curT = parseFloat(g.lens.style.top) || 0;
    const origin = { left: lr.left - curL, top: lr.top - curT };
    const sc = readScaleInputs(g.members[0], '--g-blur');
    return { x0, y0, x1, y1, shapes, origin, sc };
  });

  // W2 · every write.
  live.forEach((g, gi) => {
    const { x0, y0, x1, y1, shapes, origin, sc } = reads[gi];
    const uw = Math.ceil(x1 - x0);
    const uh = Math.ceil(y1 - y0);
    g.lens.style.left = `${(x0 - origin.left).toFixed(2)}px`;
    g.lens.style.top = `${(y0 - origin.top).toFixed(2)}px`;
    g.lens.style.width = `${uw}px`;
    g.lens.style.height = `${uh}px`;
    g.area = uw * uh;

    const key = `${uw}x${uh}|` + shapes.map((sh) => [sh.x, sh.y, sh.w, sh.h, sh.radius, sh.bezel, sh.thickness].join(':')).join('|');
    if (force || key !== g.key || !g.f) {
      g.key = key;
      g.lens.style.clipPath = groupClipPath(shapes);
      const map = cachedGroupMap(key, uw, uh, shapes);
      g.pad = map.pad;
      if (g.f) g.f.remove();
      g.f = buildFilter(g.id, uw, uh, map.href, sc.refract * sc.bezel * sc.glass, map.pad, 0);
      if (defsEl) defsEl.appendChild(g.f);
    }
    applyGroupScale(g, sc);
    watchGroupMembers(g);
  });

  // A capsule that joined or left a group since its own last build: its lens
  // hands over (or takes back) the pass. Fresh records are built by the scan.
  const regroup = [];
  for (const n of glassNodes) {
    const inGroup = groupedMembers.has(n.el);
    // The CSS hook that drops the member lens's will-change layer. Written
    // only on a change: an attribute write is a style invalidation.
    if (inGroup) { if (n.el.dataset.lgGrouped !== '1') n.el.dataset.lgGrouped = '1'; }
    else if (n.el.dataset.lgGrouped) delete n.el.dataset.lgGrouped;
    if ((inGroup && !n.grouped && (n.f || n.active)) || (!inGroup && n.grouped)) regroup.push(n);
  }
  rebuildBatch(regroup, false);
  lastGroupSig = groupStructureSig();
}

/* THE SCAN'S CHEAP GATE (2026-09-27 optimize-16 w2c perf). A route commit
   almost never touches the toolbar groups, yet the scan used to re-run the
   whole group pass after every commit — four forced style/layout flushes for
   an unchanged picture. The structure a group pass depends on is DOM
   identity (hosts, their children, each child's class and `hidden`) — read
   here WITHOUT any layout read — plus geometry, which the ResizeObserver
   below (every host and every child) and the resize / refresh / settle paths
   already cover. Same structure → the scan skips the group pass. */
let lastGroupSig = null;
function groupStructureSig() {
  const sig = [];
  for (const host of document.querySelectorAll(GROUP_HOST_SELECTOR)) {
    sig.push(host);
    for (const c of host.children) {
      if (c.classList && c.classList.contains(GROUP_LENS_CLASS)) continue;
      sig.push(c, c.className, !!c.hidden);
    }
  }
  for (const g of glassGroups) sig.push(g.lens && g.lens.isConnected);
  return sig;
}
function groupStructureChanged() {
  const now = groupStructureSig();
  const prev = lastGroupSig;
  if (!prev || prev.length !== now.length) return true;
  for (let i = 0; i < now.length; i++) if (prev[i] !== now[i]) return true;
  return false;
}

/* A member that changes size without a render (a font swap, a badge) moves
   the union box: one rAF-coalesced re-sync, never per frame of a scroll.
   The host and EVERY child are watched (a non-member that becomes laid out
   can join the group), each once. */
let groupRO = null;
let groupSyncQueued = false;
let groupWatched = typeof WeakSet === 'function' ? new WeakSet() : null;
function watchGroupMembers(g) {
  if (typeof ResizeObserver !== 'function') return;
  if (!groupRO) {
    groupRO = new ResizeObserver(() => {
      if (groupSyncQueued || typeof requestAnimationFrame !== 'function') return;
      groupSyncQueued = true;
      requestAnimationFrame(() => {
        groupSyncQueued = false;
        try { syncGroups(false); areaBudgetSoon(); } catch (_) { /* the chrome must never fail on a re-sync */ }
      });
    });
  }
  const targets = [g.host, ...Array.from(g.host.children || [])]
    .filter((c) => c && !(c.classList && c.classList.contains(GROUP_LENS_CLASS)));
  for (const m of targets) {
    if (groupWatched && groupWatched.has(m)) continue;
    groupRO.observe(m);
    if (groupWatched) groupWatched.add(m);
  }
}

function cachedGroupMap(key, uw, uh, shapes) {
  const k = 'group|' + key;
  const hit = mapCache.get(k);
  if (hit) { mapCache.delete(k); mapCache.set(k, hit); return hit; }
  const map = makeGroupDisplacementMap(uw, uh, shapes);
  mapCache.set(k, map);
  if (mapCache.size > MAP_CACHE_MAX) mapCache.delete(mapCache.keys().next().value);
  return map;
}

/** The live groups, for probes and tests: one entry per lens container. */
export function glassGroupState() {
  return glassGroups.map((g) => ({
    id: g.id,
    host: g.host.id || g.host.className || g.host.tagName,
    members: g.members.map((m) => m.id || m.className),
    active: !!g.active,
    filter: !!g.f,
    backdrop: g.lens ? (g.lens.style.backdropFilter || '') : '',
  }));
}

function rebuild(rec, force) {
  applyRebuildFromInputs(rec, readGeometryInputs(rec.el), force);
}

/* ═══════════════════════════════════════════════════════════════════════════
   7 · SCAN / REFRESH / SETTLE
   ═══════════════════════════════════════════════════════════════════════════ */

// Register or re-register every glass element. The selector is
// `.lg[data-glass]`, not bare `[data-glass]`: the resolver also writes
// data-glass on <html>, which must never be mounted as a surface.
export function glassScan() {
  if (!hasDom()) return;

  // Phase 1 · mount: DOM-structure writes only, no layout reads.
  const fresh = [];
  for (const el of document.querySelectorAll('.lg[data-glass]')) {
    mountGlass(el);
    if (el.dataset.lgId) continue;
    const lens = el.querySelector('.lg__lens');
    if (!lens) continue;
    el.dataset.lgId = 'lgf-' + (++glassUid);
    const rec = { el, lens, id: el.dataset.lgId };
    glassNodes.push(rec);
    fresh.push(rec);
  }

  // Phase 1b · §2.7 capsule groups: membership (which the member reads
  // below consult), the group lens and its combined map — only when the
  // group structure changed (2026-09-27 optimize-16 w2c perf: an unchanged
  // toolbar costs no layout read here; geometry is the ResizeObserver's).
  const groupsChanged = groupStructureChanged();
  if (groupsChanged) syncGroups(false);

  // Phase 2 · read: one batched geometry/computed-style pass.
  const inputs = fresh.map((rec) => readGeometryInputs(rec.el));

  // Phase 3 · write: build filters for the batch (every node here is new).
  for (let i = 0; i < fresh.length; i++) applyRebuildFromInputs(fresh[i], inputs[i], true);

  // Drop records whose element left the DOM, and records whose lens was
  // replaced under a surviving element (a popover re-render) — else a filter
  // leaks per re-render.
  let dropped = 0;
  for (let i = glassNodes.length - 1; i >= 0; i--) {
    const n = glassNodes[i];
    if (!n.el.isConnected || !n.lens.isConnected) {
      if (n.f) n.f.remove();
      glassNodes.splice(i, 1);
      dropped += 1;
    }
  }
  // The area meter is a SETTLE measurement (it reads a rect per surface, a
  // forced layout right after the commit's innerHTML write): it runs only when
  // the set of surfaces changed, and on the settle timer, never inside the
  // commit (2026-09-27 optimize-16 w2c perf). The budget CLAMP is decided in
  // applyGlass(), which still measures synchronously.
  if (fresh.length || dropped || groupsChanged) areaBudgetSoon();
}

// rebuild(), not applyScale(): crossing the Standard detent may need to
// create or discard a filter; an unchanged key short-circuits to applyScale.
export function glassRefresh() {
  if (suppressElementPass || !hasDom()) return;
  syncGroups(false);
  rebuildBatch(glassNodes.slice(), false);
  areaBudget();
}

function isSelfOrWithin(node, root) {
  for (let n = node; n; n = n.parentNode) if (n === root) return true;
  return false;
}

/* Per-frame path during a transform travel (materialize.js). A travel only
 * changes feDisplacementMap@scale (--g-refract) and feGaussianBlur@stdDeviation
 * (--g-blur); everything else reaches the surface through the cascade, and a
 * transform cannot change the geometry key. So each frame runs applyScale on
 * the travelling subtree only — no rebuild, no rect reads, no areaBudget (the
 * travel's settle runs a full glassRefresh). */
export function glassRefreshTravel(el) {
  if (suppressElementPass || !hasDom() || !el) return;
  for (const n of glassNodes) {
    if (!isSelfOrWithin(n.el, el)) continue;
    // A popover built while hidden has no filter yet: its first measurable frame
    // must be allowed to create one.
    // The per-travel input cache applies to the travelling surface itself,
    // where materialize.js's inline writes live; descendants read the cascade.
    if (n.f || n.frost) applyScale(n, n.el === el); else rebuild(n, false);
  }
}

// A popover is built while `hidden` (0×0), so the scan could not draw its
// map; re-run the pass once it is laid out. Synchronous on purpose: the box
// is measurable this tick, and a rAF would pop the material in late (or never
// run in a throttled background window).
export function glassSettle() {
  if (!hasDom()) return;
  // A popover/palette settling does not move the toolbar groups; their
  // geometry is the ResizeObserver's (2026-09-27 optimize-16 w2c perf).
  if (groupStructureChanged()) syncGroups(false);
  rebuildBatch(glassNodes.slice(), false);
  areaBudget();
}

/* ═══════════════════════════════════════════════════════════════════════════
   8 · THE AREA BUDGET. Measured in on-screen AREA (each lens is a compositing
   pass over whatever is behind it), split into the chrome plane (CAP_AREA)
   and the transient plane (CAP_TRANSIENT_AREA); the large/full-area count caps
   stay global. Quiet cards carry no filter and so cost nothing. The readout is
   live in the Appearance panel.
   ═══════════════════════════════════════════════════════════════════════════ */

export function areaBudget() {
  if (!hasDom()) return null;
  const vp = innerWidth * innerHeight;
  if (!vp) return null;
  let px = 0;
  let pxTransient = 0;
  let live = 0;
  let large = 0;
  let fullArea = 0;
  let transient = 0;
  // What the frame would cost with the clamp lifted: the surfaces held off
  // ONLY by the budget clamp, priced beside the live ones (see the release
  // path above). Zero whenever no clamp holds.
  const root = rootEl();
  const matte = !!root && root.dataset.glass === 'off';
  let heldPx = 0;
  let heldPxTransient = 0;
  let heldLarge = 0;
  let heldFullArea = 0;
  for (const n of glassNodes) {
    const held = n.active === false && !!budgetClampPlane && !matte
      && isBudgetClamped(n.el) && !isQuietFrame(n.el) && !isTierSuppressed(n.el);
    if (n.active === false && !held) continue;
    const r = n.el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) continue;          // offscreen: free
    const vis = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * r.width
      * (n.frost ? FROST_AREA_WEIGHT : 1);
    // Which plane pays — read from the live class, since a record outlives a
    // re-render.
    const isTransient = !!(n.el.classList && n.el.classList.contains(TRANSIENT_CLASS));
    if (held) {
      if (isTransient) heldPxTransient += vis; else heldPx += vis;
      if (vis / vp >= LARGE_FRACTION) heldLarge += 1;
      if (vis / vp >= FULL_AREA_FRACTION) heldFullArea += 1;
      continue;
    }
    if (isTransient) { pxTransient += vis; transient += 1; } else { px += vis; }
    live += 1;
    const frac = vis / vp;
    if (frac >= LARGE_FRACTION) large += 1;
    if (frac >= FULL_AREA_FRACTION) fullArea += 1;
  }
  // §2.7: a capsule group is ONE pass over its union box, chrome plane.
  for (const g of glassGroups) {
    if (!g.lens || !g.lens.isConnected) continue;
    const held = !g.active && !!budgetClampPlane && !matte && isBudgetClamped(g.host);
    if (!g.active && !held) continue;
    const r = g.lens.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) continue;
    const vis = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * r.width;
    if (held) { heldPx += vis; continue; }
    px += vis;
    live += 1;
    if (vis / vp >= LARGE_FRACTION) large += 1;
    if (vis / vp >= FULL_AREA_FRACTION) fullArea += 1;
  }
  lastArea = px / vp;
  lastTransientArea = pxTransient / vp;
  lastCounts = { live, large, fullArea, transient };

  // Release: a clamped frame that would now fit unclamped gets its material
  // back (one deferred re-resolve; never from inside the escalation loop).
  if (budgetClampPlane && !budgetClampResolving) {
    const fits = (px + heldPx) / vp <= CAP_AREA
      && (pxTransient + heldPxTransient) / vp <= CAP_TRANSIENT_AREA
      && large + heldLarge <= CAP_LARGE
      && fullArea + heldFullArea <= CAP_FULL_AREA;
    if (fits) queueClampRelease();
  }

  /* Write every Appearance readout that exists (namespaced ids). */
  for (const out of AREA_READOUT_IDS.map((id) => document.getElementById(id))) {
    if (!out) continue;
    {
    // Both planes are named; the transient half only while one is open.
    const pc = Math.round(lastArea * 100);
    const pcT = Math.round(lastTransientArea * 100);
    out.textContent = transient
      ? `${pc}% of 25% · ${pcT}% of 30%`
      : `${pc}% of 25%`;
    // The rounded, human-facing readout — not glassBudget()'s verdict.
    const overReadout = pc > 25 || pcT > 30;
    out.style.color = overReadout ? 'var(--bad-ink)' : 'var(--text-2)';
    }
  }
  return glassBudget();
}

/* A settle measurement, not a per-frame one: areaBudget() forces layout, so
   the scroll path asks through this debounce and the reading lands once the
   gesture settles. A timer, not rAF (a rAF would force layout inside the very
   frame the scroll is producing). Direct callers still get it immediately. */
const AREA_SETTLE_MS = 160;
let areaTimer = null;

export function areaBudgetSoon() {
  if (!hasDom()) return;
  if (areaTimer) clearTimeout(areaTimer);
  areaTimer = setTimeout(() => {
    areaTimer = null;
    try {
      areaBudget();
    } catch (_) {
      /* the chrome must never fail because the area meter did */
    }
  }, AREA_SETTLE_MS);
}

// Machine-readable verdict across both planes and both count caps.
export function glassBudget() {
  const overArea = lastArea > CAP_AREA;
  const overTransient = lastTransientArea > CAP_TRANSIENT_AREA;
  const over = overArea || overTransient
    || lastCounts.large > CAP_LARGE || lastCounts.fullArea > CAP_FULL_AREA;
  return {
    area: lastArea,
    areaCap: CAP_AREA,
    overArea,
    // The transient plane, reported beside the chrome plane.
    transientArea: lastTransientArea,
    transientAreaCap: CAP_TRANSIENT_AREA,
    overTransient,
    transient: lastCounts.transient,
    label: Math.round(lastArea * 100) + '% of 25%',
    transientLabel: Math.round(lastTransientArea * 100) + '% of 30%',
    live: lastCounts.live,
    large: lastCounts.large,
    largeCap: CAP_LARGE,
    fullArea: lastCounts.fullArea,
    fullAreaCap: CAP_FULL_AREA,
    over,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   9 · BOOT. initGlass is the single, idempotent entry point. Both media
   listeners stay live: Reduce Transparency and Increase Contrast toggle at
   runtime.
   ═══════════════════════════════════════════════════════════════════════════ */

let resizeTimer = null;

export function initGlass(opts) {
  if (!hasDom()) return null;
  if (opts && Number.isFinite(Number(opts.level))) {
    level = Math.max(0, Math.min(1, Number(opts.level)));
  }
  if (opts && GLASS_TIERS.includes(opts.tier)) tier = opts.tier;

  if (!booted) {
    booted = true;

    // The one <defs> host for every generated filter; the engine owns their
    // lifetime.
    defsEl = document.getElementById('lg-defs');
    if (!defsEl) {
      defsEl = document.createElementNS(SVGNS, 'svg');
      defsEl.setAttribute('id', 'lg-defs');
      defsEl.setAttribute('width', '0');
      defsEl.setAttribute('height', '0');
      defsEl.setAttribute('aria-hidden', 'true');
      defsEl.style.position = 'absolute';
      defsEl.style.width = '0';
      defsEl.style.height = '0';
      defsEl.style.overflow = 'hidden';
      document.body.appendChild(defsEl);
    }

    mqTrans = mq('(prefers-reduced-transparency: reduce)');
    mqContrast = mq('(prefers-contrast: more)');
    const onMediaChange = () => { applyGlass(); };
    for (const m of [mqTrans, mqContrast]) {
      if (!m) continue;
      if (typeof m.addEventListener === 'function') m.addEventListener('change', onMediaChange);
      else if (typeof m.addListener === 'function') m.addListener(onMediaChange);
    }

    /* Window focus pair, installed once. window focus/blur do not bubble, so
       this hears only the window's own focus. The handlers write custom
       properties and one attribute — never applyGlass(), which would rebuild
       every filter because the user clicked another window. */
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      // Seed from the real focus state; a window restored in the background must
      // not paint as the front one.
      if (typeof document.hasFocus === 'function') windowActive = !!document.hasFocus();
      window.addEventListener('blur', () => {
        if (!windowActive) return;
        windowActive = false;
        applyWindowState();
      });
      window.addEventListener('focus', () => {
        if (windowActive) return;
        windowActive = true;
        applyWindowState();
      });
    }

    // Maps are regenerated on resize, debounced 140ms, never per frame.
    addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        syncGroups(false);
        rebuildBatch(glassNodes.slice(), false);
        areaBudget();
      }, 140);
    });

    // Page visibility (data-hidden) is backdrop.js's: it pauses the field's
    // animations, and glass owns nothing to pause.
  }

  applyGlass();
  glassScan();
  return { level, tier, budget: glassBudget() };
}
