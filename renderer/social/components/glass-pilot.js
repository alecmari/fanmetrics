// components/glass-pilot.js — PILOT (2026-10-08): the chrome glass overhaul,
// drawn partly by the Glass-HQ liquid-glass library (vendor/liquid-glass).
//
// Owner-approved pilot, ON by default since 2026-10-08. Settings › Appearance ›
// "Liquid Glass (pilot)" turns it off (localStorage `sa.glassPilot` = '0').
// Owner brief, round 2: "smoother, more liquid, cleaner … a full glass
// overhaul, Apple motif with some extra".
//
// ── What changes ────────────────────────────────────────────────────────────
//   · ONE SURFACE — the ambient wash is off; the page colour runs edge to edge.
//   · SIDEBAR SLAB — a floating, rounded neutral glass slab inset from the
//     window edge, with a specular rim and a soft drop shadow. CSS, not the library:
//     it springs between open and rail with a real spring curve (linear()).
//   · SELECTION LENS — a clear glass droplet (library) tinted with a wash of
//     the org accent, that slides liquidly from row to row.
//   · TOOLBAR CAPSULES — library glass that bends the page scrolling beneath;
//     they swell under the pointer and squish on press, with gel overshoot.
//   · SCROLL EDGE — a soft frost band under the toolbar (replaces the dim
//     #scrimtop and the opaque #scroll-edge) that the capsules float on.
//   · MOTION (round 3, components/glass-pilot-motion.js) — menus, popovers,
//     modals and sheets grow out of their opener on a gel spring and shrink
//     back into it; the route rises into place; the rail flyout grows out of
//     its row.
//   · CONTROLS (round 4, components/glass-pilot-controls.js) — segmented
//     selections slide, switch knobs carry across rebuilds, checkboxes pop,
//     disclosures reveal; snapping hovers fade; replaying entrances stop.
//
// ── Why the slab is CSS (measured 2026-10-08) ───────────────────────────────
// As a library surface the 240×884 slab re-prepared large material maps on
// every frame of a collapse: 134 slow frames over 4 sidebar trips against 10
// with the pilot off. Over the still ambient wash its refraction was invisible
// anyway. With the slab in CSS and the library only on the lens and the
// capsules, sidebar travel measured at the baseline (8 vs 5).
//
// ── Why a persistent layer ──────────────────────────────────────────────────
// The shell rebuilds #app on every render: the sidebar, every capsule and
// #main-content are new elements after each route change. The pilot's glass
// therefore lives on PROXIES and strips in body-level elements that outlive
// renders: after each render (and whenever a scene measures) the proxies take
// the boxes of the real chrome, and `fluid: true` springs the glass outline
// to the new box, so the lens and the capsules morph instead of jumping.
//
// ── Two library scenes, two small content layers ────────────────────────────
// The library refracts ONE explicit live layer per scene, through an SVG
// filter on that layer. A full-window layer cost 20–40 ms frames whenever
// glass moved, so each scene paints into a small strip that samples what is
// behind it through backdrop-filter (Chromium applies an element's filter to
// its backdrop-filtered backdrop):
//   A · #lgp-under — the slab itself (clipped to the slab shape): the LENS.
//   B · #lgp-band  — the toolbar strip and scroll edge: the CAPSULES.
//
// Fallback: no WebGPU adapter, a GPU or map error, Reduce Transparency, or the
// glass slider at Off → full teardown; the glass.js chrome returns untouched.
// Reduced motion: the library drops elasticity; the CSS springs become fades.
//
// The vendor module is imported lazily, so a Mac with the pilot off never
// loads it. syncGlassPilot() is idempotent; the shell calls it after every
// route glassScan().

import { increaseContrastOn, reduceTransparencyOn } from './glass.js';
import { MOTION_CSS, startPilotMotion, stopPilotMotion } from './glass-pilot-motion.js';
import { CONTROLS_CSS, startPilotControls, stopPilotControls } from './glass-pilot-controls.js';

export const GLASS_PILOT_KEY = 'sa.glassPilot';
// vendor/liquid-glass's first-paint cache (capped at 200k chars, see its README).
export const LIB_CACHE_KEY = 'liquid-glass:first-paint';
const LIB_DB_NAME = 'liquid-glass';
let storageCleared = false;
const STYLE_ID = 'glass-pilot-style';
const CAPSULE_IDS = ['histcap', 'searchcap', 'journalcap', 'questionscap', 'bellcap', 'acctcap'];
const HOVER_GROW = 2; // px each side
const PRESS_GROW = 4; // px each side
const INSET = 8;
const RADIUS = 20;
const BAND_H = 66;
const LENS_GAP = 6;

// A damped spring (k 170, c 19): settles in ~580 ms with a 3% overshoot.
const SPRING = 'linear(0.0005, 0.0486, 0.1508, 0.2894, 0.4257, 0.5645, 0.6795, 0.7832, '
  + '0.8607, 0.9242, 0.9673, 0.9989, 1.0175, 1.0281, 1.0328, 1.0331, 1.0305, 1.0267, '
  + '1.0219, 1.0174, 1.0129, 1.0093, 1.0061, 1.0038, 1.0000)';
const SPRING_MS = 580;
// Route rise: k 520, c 40 — 230 ms, near-critical (0.2% overshoot).
const ROUTE_SPRING = 'linear(0.0005, 0.0349, 0.1143, 0.2071, 0.3072, 0.4155, 0.5089, 0.6010, 0.6752, '
  + '0.7446, 0.7980, 0.8461, 0.8820, 0.9132, 0.9358, 0.9549, 0.9683, 0.9792, 0.9866, 0.9924, 1.0000)';
const ROUTE_MS = 230;
// The menus' "gel": k 300, c 22 — ~540 ms with a 7% overshoot.
const GEL_CSS = 'linear(0.0003, 0.0545, 0.1736, 0.3332, 0.4920, 0.6409, 0.7765, 0.8803, 0.9589, '
  + '1.0164, 1.0503, 1.0681, 1.0737, 1.0706, 1.0622, 1.0506, 1.0389, 1.0272, 1.0176, 1.0097, '
  + '1.0034, 0.9992, 0.9965, 0.9950, 0.9946, 0.9947, 0.9954, 0.9962, 1.0000)';

// Inline <style> (style-src allows it) so the pilot needs no rebuild of the
// generated styles.css bundle and leaves nothing behind when it is removed.
const CSS = `
@property --lgp-veil { syntax: '<number>'; inherits: true; initial-value: 0; }

/* ── The proxies: geometry only, never painted ── */
#lgp { position: fixed; inset: 0; pointer-events: none; z-index: -1; contain: layout style; }
#lgp > div { position: fixed; pointer-events: none; background: transparent; }

/* ── The slab (and scene A's content layer) ──
   A strip as wide as the OPEN sidebar, clipped to the slab's rounded shape.
   The clip springs when --sb-w changes, so the frost, the tint and the lens
   painted into it travel together. */
#lgp-under {
  position: fixed;
  top: 0; bottom: 0; left: 0;
  width: var(--sb-w-open, 256px);
  z-index: 54;
  pointer-events: none;
  background: color-mix(in oklab, var(--sf-raised) var(--lgp-under-a, 78%), transparent);
  -webkit-backdrop-filter: blur(22px) saturate(1.5);
          backdrop-filter: blur(22px) saturate(1.5);
  clip-path: inset(var(--sb-slab-top, ${INSET}px) calc(100% - var(--sb-w) + ${INSET}px) ${INSET}px ${INSET}px round ${RADIUS}px);
  transition: clip-path ${SPRING_MS}ms ${SPRING};
}
/* 1.9 M2: the slab's tint follows the glass choice (data-chrome-tint, written
   by applyGlass). Tinted keeps the slab's earlier 78% / 84% in every tone;
   Clear is the classic plate's Clear alpha plus the same 4 points. The blur
   stays 22px at both. */
html { --lgp-under-a: 78%; }
html[data-chrome-tint="clear"] { --lgp-under-a: 56%; }
html[data-mode="dark"] { --lgp-under-a: 84%; }
html[data-mode="dark"][data-chrome-tint="clear"] { --lgp-under-a: 62%; }
/* Rim and shadow: one persistent box that follows the same spring. The rim
   is a specular top edge plus a hairline; the shadow is two soft layers. */
#lgp-rim {
  position: fixed;
  /* winbtn-17: the slab's top is --sb-slab-top (03-sidebar.css) — INSET when
     open (the lights sit inside the slab, as in Finder), and BELOW the lights'
     band on the collapsed rail, so the native buttons sit in clear space. */
  top: var(--sb-slab-top, ${INSET}px); bottom: ${INSET}px; left: ${INSET}px;
  width: calc(var(--sb-w) - ${INSET * 2}px);
  border-radius: ${RADIUS}px;
  z-index: 54;
  pointer-events: none;
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / .9),
    inset 0 0 0 .5px rgb(0 0 0 / .06),
    0 .5px 1.5px rgb(0 0 0 / .05),
    0 10px 30px -14px rgb(0 0 0 / .16);
  background: linear-gradient(180deg, rgb(255 255 255 / .22), rgb(255 255 255 / 0) 120px);
  transition: width ${SPRING_MS}ms ${SPRING}, top ${SPRING_MS}ms ${SPRING}, opacity var(--dur) var(--ease);
}
/* 1.9 S3, S4: in dark the rim gets a dark ring under the lit hairline, and a
   brighter lip (.22, the classic dark --sel-spec-top) and wash (.08). The
   light rim above is unchanged. */
html[data-mode="dark"] #lgp-rim {
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / .22),
    inset 0 0 0 .5px rgb(255 255 255 / .08),
    inset 0 0 0 1px rgb(0 0 0 / .32),
    0 .5px 1.5px rgb(0 0 0 / .4),
    0 12px 34px -14px rgb(0 0 0 / .55);
  background: linear-gradient(180deg, rgb(255 255 255 / .08), rgb(255 255 255 / 0) 120px);
}
/* 1.9 S5: the rim and its shadow recede while the window is inactive. */
html[data-window="inactive"] #lgp-rim { opacity: .7; }

/* ── The frost (under the band) ──
   Clear at rest; once the page has scrolled, a soft frost the capsules float
   on. No mask: a mask would fade the glass painted into it too.
   perf-17 (owner 2026-10-12, "it also just scrolls slow"; measured): the
   frost used to be the band itself, so the capsules' refraction filter (~108
   SVG primitives across the full window width) re-ran on every frame of a
   scroll, because its backdrop moved — 74–637 dropped frames per page at
   120 Hz, against 0–1 with the band hidden. The frost and its blur now live
   on their own layer, which is cheap to scroll.
   1.9 S7: the stops are 86 / 72 / 24%, so text scrolled under the capsules
   keeps a contrast floor. */
#lgp-frost {
  position: fixed;
  top: 0; right: 0; left: 0;
  height: ${BAND_H}px;
  z-index: 53;
  pointer-events: none;
  background: linear-gradient(180deg,
    color-mix(in oklab, var(--sf-base) calc(var(--lgp-veil) * 86%), transparent) 0,
    color-mix(in oklab, var(--sf-base) calc(var(--lgp-veil) * 72%), transparent) 70%,
    color-mix(in oklab, var(--sf-base) calc(var(--lgp-veil) * 24%), transparent) 100%);
  -webkit-backdrop-filter: blur(calc(var(--lgp-veil) * 8px + .01px)) saturate(calc(1 + var(--lgp-veil) * .4));
          backdrop-filter: blur(calc(var(--lgp-veil) * 8px + .01px)) saturate(calc(1 + var(--lgp-veil) * .4));
  transition: --lgp-veil 280ms var(--ease-standard);
}
html[data-scrolled="1"] #lgp-frost { --lgp-veil: 1; }
/* 1.9 C1: a blur of .01px is still a blur pass (96-glass.css: a zeroed blur
   is not off), so at rest the frost takes none at all. Scrolled, the veil
   ramps the blur in as before.
   1.9 GLASS-8: back at the top the blur used to drop in the first frame
   while the tint faded for 280 ms. Going to rest, the filter now transitions
   with the veil (the duration and curve lists repeat): none counts as blur(0)
   saturate(1), so the radius falls on the tint's curve and the layer ends
   with no filter at all. Scrolling in, only the veil moves, as before. */
html:not([data-scrolled="1"]) #lgp-frost {
  -webkit-backdrop-filter: none; backdrop-filter: none;
  transition-property: --lgp-veil, backdrop-filter;
}
/* Fades only and Instant: the blur goes at once (the veil keeps its own rule). */
html:is([data-motion="instant"], [data-motion="reduced"]):not([data-scrolled="1"]) #lgp-frost { transition-property: --lgp-veil; }

/* ── The band (scene B's content layer) ──
   Paints nothing of its own: at rest it samples what is behind it (the page
   under the frost — the same picture the capsules bent before) and the
   capsules refract it. While a scroll is under way (.is-scrolling, set by
   the scroll watcher below and cleared 160 ms after the last scroll event)
   it stops sampling, so the filter has a still input and is not re-run per
   frame; the capsules keep their glass and sit on the frost. */
#lgp-band {
  position: fixed;
  top: 0; right: 0; left: 0;
  height: ${BAND_H}px;
  z-index: 53;
  pointer-events: none;
  background: transparent;
  -webkit-backdrop-filter: blur(.01px);
          backdrop-filter: blur(.01px);
}
#lgp-band.is-scrolling {
  -webkit-backdrop-filter: none;
          backdrop-filter: none;
}

@media (prefers-reduced-motion: reduce) {
  #lgp-under, #lgp-rim { transition-duration: 1ms; }
  /* The inactive-window recession changes at once, with no fade. */
  #lgp-rim { transition-property: width, top; }
  /* Back at the top the blur goes at once. */
  html:not([data-scrolled="1"]) #lgp-frost { transition-property: --lgp-veil; }
}
/* The app's own Motion setting, not only the Mac's (2026-10-08 review:
   Instant and Reduced still ran the 580 ms slab spring). */
html:is([data-motion="instant"], [data-motion="reduced"]) :is(#lgp-under, #lgp-rim) { transition: none !important; }

/* ── One window surface ──
   Owner, round 3: the slab on the pink ambient wash read as a separate panel
   ("a really big separation … broken up very explicitly"), and the wash
   showing through as the rail collapsed "almost ruins the effect". Apple's
   sidebar floats over ONE continuous window surface, so the wash is off and
   the page colour runs edge to edge, behind the slab and the toolbar alike. */
html[data-glass-pilot="on"] #ambient { visibility: hidden !important; }
html[data-glass-pilot="on"] body { background: var(--sf-base) !important; }
/* 1.9 GLASS-8: at Clear the wash comes back BEHIND THE SLAB ONLY, so Clear
   has colour to let through (over the flat page it measured 2/255 from
   Tinted). #ambient is shown again as the window's --sf-base ground (body
   goes transparent, as without the pilot: the root's boot colour is not
   theme-tracked), and only its wash layers and grain are clipped to the
   slab's own shape, on the slab's spring. So the window around the slab
   stays one flat surface and nothing shows past the rail as it collapses:
   the two things the hiding above prevents. Tinted keeps the flat window. */
html[data-glass-pilot="on"][data-chrome-tint="clear"] #ambient { visibility: visible !important; }
html[data-glass-pilot="on"][data-chrome-tint="clear"] body { background: transparent !important; }
html[data-glass-pilot="on"][data-chrome-tint="clear"] #ambient > .amb-layer,
html[data-glass-pilot="on"][data-chrome-tint="clear"] #ambient::after {
  clip-path: inset(var(--sb-slab-top, ${INSET}px) calc(100% - var(--sb-w) + ${INSET}px) ${INSET}px ${INSET}px round ${RADIUS}px);
  transition-property: opacity, clip-path;
  transition-duration: var(--dur-slow), ${SPRING_MS}ms;
  transition-timing-function: var(--ease-standard), ${SPRING};
}
/* The clip moves as the slab's does: 1ms under Reduce Motion, none on
   Instant and Fades only. */
@media (prefers-reduced-motion: reduce) {
  html[data-glass-pilot="on"][data-chrome-tint="clear"] #ambient > .amb-layer,
  html[data-glass-pilot="on"][data-chrome-tint="clear"] #ambient::after { transition-duration: var(--dur-fast), 1ms; }
}
html[data-glass-pilot="on"][data-chrome-tint="clear"]:is([data-motion="instant"], [data-motion="reduced"]) #ambient > .amb-layer,
html[data-glass-pilot="on"][data-chrome-tint="clear"]:is([data-motion="instant"], [data-motion="reduced"]) #ambient::after { transition-property: opacity; }

/* ── The old material steps aside ── */
html[data-glass-pilot="on"] #sidebar .sb-plate { display: none !important; }
html[data-glass-pilot="on"] #sidebar #tabs .tab-liquid { display: none !important; }
html[data-glass-pilot="on"] #sidebar .tab[aria-current="page"] { background: transparent !important; }
html[data-glass-pilot="on"] #sidebar .tab:not([aria-current="page"]):hover {
  background: color-mix(in oklab, var(--text) 5%, transparent);
}
html[data-glass-pilot="on"] #chrome .cpill {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  box-shadow: none !important;
  filter: none !important;
}
html[data-glass-pilot="on"] #chrome .cpill > :not(.lg__content) { display: none !important; }
/* 1.9 M3: the classic group lens is a child of the capsule group, not of a
   .cpill, so the rule above misses it; under the pilot it would draw a second
   rim around Journal, Ask, Bell and the avatar. */
html[data-glass-pilot="on"] #chrome .lg-group__lens { display: none !important; }
html[data-glass-pilot="on"] #scrimtop,
html[data-glass-pilot="on"] #scroll-edge { display: none !important; }

/* ── Motion for the rest of the app (round 3, snappier in round 4) ──
   Route change: the new screen rises 6px into place on a near-critical
   spring (k 520, c 40: 230 ms, no visible overshoot) while the old one fades
   in 70 ms. Owner round 4: "make the page changes snappier, shorten the
   rise" (was 14px on the 580 ms slab spring). */
@keyframes lgp-route-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@keyframes lgp-route-out { from { opacity: 1; } to { opacity: 0; } }
html[data-glass-pilot="on"]:not([data-vt-motion="fade"]):not([data-motion="reduced"]):not([data-motion="instant"])[data-vt]::view-transition-new(sa-main) {
  animation: lgp-route-in ${ROUTE_MS}ms ${ROUTE_SPRING} both;
}
html[data-glass-pilot="on"]:not([data-vt-motion="fade"]):not([data-motion="reduced"]):not([data-motion="instant"])[data-vt]::view-transition-old(sa-main) {
  animation: lgp-route-out ${ROUTE_MS}ms ${ROUTE_SPRING} both;
}
/* Old and new fade on the same curve and add up (plus-lighter), so the column
   never dims mid-change. A 70 ms fade-out under a 230 ms fade-in left both
   half-transparent at once, which read as a flicker (owner, 2026-10-12). */
html[data-glass-pilot="on"][data-vt]::view-transition-image-pair(sa-main) { isolation: isolate; }
html[data-glass-pilot="on"][data-vt]::view-transition-old(sa-main),
html[data-glass-pilot="on"][data-vt]::view-transition-new(sa-main) { mix-blend-mode: plus-lighter; }
/* The rail's Music flyout grows out of its row like the menus do. */
html[data-glass-pilot="on"] #sidebar .sb-sub {
  transform-origin: 0 18px;
  transform: translateX(-6px) scale(.88, .8);
  transition: opacity 120ms cubic-bezier(.2, .8, .2, 1), transform 540ms ${GEL_CSS};
}
html[data-glass-pilot="on"] #sidebar .sb-group:is(:hover, :focus-within) > .sb-sub { transform: none; }
@media (prefers-reduced-motion: reduce) {
  html[data-glass-pilot="on"] #sidebar .sb-sub { transform: none; transition: opacity 120ms linear; }
}
html[data-glass-pilot="on"][data-motion="reduced"] #sidebar .sb-sub { transform: none; transition: opacity 120ms linear; }
html[data-glass-pilot="on"][data-motion="instant"] #sidebar .sb-sub { transform: none; transition: none; }
${MOTION_CSS}
${CONTROLS_CSS}
`;
// The rules a person's window gets, for tests (ensureStyle injects CSS).
export const PILOT_CSS = CSS;

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;

let lib = null;
let loading = null;
let failed = null;
let lastDiagnostic = null;
let modeObserver = null;
// 1.9 S6: forced colours pause the pilot; this listener re-syncs when they
// switch on or off while the app is open.
const FORCED_COLORS = '(forced-colors: active)';
let forcedMq = null;
const onForcedChange = () => syncGlassPilot();
let pointerBound = false;
// perf-17: the band stops sampling its backdrop while a scroll is under way.
const SCROLL_SETTLE_MS = 160;
let scrollBound = false;
let scrollTimer = null;
function onScrollActivity() {
  const band = owned['lgp-band'];
  if (!band) return;
  if (!scrollTimer) band.classList.add('is-scrolling');
  else clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    scrollTimer = null;
    const b = owned['lgp-band'];
    if (b) b.classList.remove('is-scrolling');
  }, SCROLL_SETTLE_MS);
}
function bindScroll(on) {
  if (on === scrollBound) return;
  scrollBound = on;
  if (on) document.addEventListener('scroll', onScrollActivity, { capture: true, passive: true });
  else {
    document.removeEventListener('scroll', onScrollActivity, { capture: true });
    if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = null; }
    const b = owned['lgp-band'];
    if (b) b.classList.remove('is-scrolling');
  }
}

let sceneA = null; // lens, painted into #lgp-under
let sceneB = null; // capsules, painted into #lgp-band
let appearance = null;
let accent = null;
let motionLevel = null;
let lens = null; // { el, remove }
const caps = new Map(); // id → { el, remove }
let hoverId = null;
let pressId = null;
const owned = {}; // id → element: #lgp, #lgp-under, #lgp-rim, #lgp-band

/* ── The switch ─────────────────────────────────────────────────────────── */

// ON BY DEFAULT since 2026-10-08 (owner: "do all of those", after the
// adversarial review's findings were fixed). Only an explicit switch-off is
// stored ('0'); unset or '1' means on. Storage that cannot be read keeps the
// standard glass, the safe side.
export function glassPilotEnabled() {
  try {
    return localStorage.getItem(GLASS_PILOT_KEY) !== '0';
  } catch (_e) {
    return false;
  }
}

export function setGlassPilot(on) {
  try {
    localStorage.setItem(GLASS_PILOT_KEY, on ? '1' : '0');
  } catch (_e) { /* a per-Mac convenience; the switch simply does not stick */ }
  // An explicit switch (either way) re-arms the one-time storage cleanup;
  // a switch-on also retries after a fallback.
  storageCleared = false;
  if (on) failed = null;
  syncGlassPilot();
}

/** For Settings and diagnostics: 'off' | 'loading' | 'on' | 'paused' | 'fallback'. */
export function glassPilotState() {
  if (!glassPilotEnabled()) return 'off';
  if (failed) return 'fallback';
  if (hasDom() && glassOff()) return 'paused';
  if (sceneA) return 'on';
  return 'loading';
}

export const glassPilotDiagnostic = () => ({
  state: glassPilotState(),
  reason: failed ? String(failed.message || failed) : null,
  surfaces: (lens ? 1 : 0) + caps.size,
  last: lastDiagnostic,
});

/* ── Environment ────────────────────────────────────────────────────────── */

const isDark = () => document.documentElement.getAttribute('data-mode') === 'dark';

// Paused (the standard, solid-capable chrome returns) under Reduce
// Transparency, Increase Contrast — app or Mac — forced colours (1.9 S6) and
// the glass slider at Off.
// Increase Contrast was being overridden by the pilot's transparent capsules
// (2026-10-08 review).
function glassOff() {
  const root = document.documentElement;
  return root.getAttribute('data-glass') === 'off'
    || root.getAttribute('data-ic') === '1'
    || reduceTransparencyOn()
    || increaseContrastOn()
    || (typeof matchMedia === 'function' && !!matchMedia(FORCED_COLORS).matches);
}

// The library's motion level from the app's own Motion setting first.
function libMotion() {
  const m = document.documentElement.getAttribute('data-motion');
  if (m === 'instant') return 'none';
  if (m === 'reduced') return 'reduced';
  return undefined; // the library follows the Mac's Reduce Motion itself
}

// A WASH of the org accent as the six-digit hex the library's tint takes. A
// full-strength tint turns the lens into a solid button and swallows the
// accent-coloured icon on the selected row, so it is mixed toward white
// (light) or the dark ground (dark). The token may be any CSS colour (oklch
// here), so one canvas pixel normalises it.
function accentWash() {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    if (!v) return undefined;
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#000';
    g.fillStyle = v;
    g.fillRect(0, 0, 1, 1);
    const px = g.getImageData(0, 0, 1, 1).data;
    const base = isDark() ? [40, 36, 52] : [255, 255, 255];
    const k = isDark() ? 0.42 : 0.28;
    return '#' + [0, 1, 2]
      .map((i) => Math.round(base[i] + (px[i] - base[i]) * k).toString(16).padStart(2, '0'))
      .join('');
  } catch (_e) {
    return undefined;
  }
}

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement('style');
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.appendChild(s);
}

function own(id) {
  let el = owned[id];
  if (el && el.isConnected) return el;
  el = document.createElement('div');
  el.id = id;
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  owned[id] = el;
  return el;
}

function proxy(cls) {
  const el = document.createElement('div');
  el.className = cls;
  own('lgp').appendChild(el);
  return el;
}

function place(el, r) {
  const s = el.style;
  const v = (n) => `${Math.round(n * 2) / 2}px`;
  const next = [v(r.left), v(r.top), v(r.width), v(r.height)];
  if (s.left === next[0] && s.top === next[1] && s.width === next[2] && s.height === next[3]) return;
  s.left = next[0];
  s.top = next[1];
  s.width = next[2];
  s.height = next[3];
}

const visible = (el) => {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? r : null;
};

/* ── Following the chrome ───────────────────────────────────────────────── */

// The selection lens: the current row, sidebar or footer. While the rail is
// collapsed the row is a square icon cell, and the lens morphs to it.
function syncLens() {
  if (!lens) return;
  const r = visible(document.querySelector('#sidebar .tab[aria-current="page"]'));
  if (!r) {
    lens.el.style.width = '0px';
    return;
  }
  // Inside the slab, never touching its rim: the row spans the sidebar's
  // full width, the slab is inset by INSET, and the lens keeps LENS_GAP more.
  const sb = document.getElementById('sidebar');
  const sbr = sb ? sb.getBoundingClientRect() : r;
  const left = Math.max(r.left, sbr.left + INSET + LENS_GAP);
  const right = Math.min(r.right, sbr.right - INSET - LENS_GAP);
  place(lens.el, { left, top: r.top, width: Math.max(0, right - left), height: r.height });
}

function syncCapsules() {
  if (!sceneB) return;
  for (const id of CAPSULE_IDS) {
    const r = visible(document.getElementById(id));
    let cap = caps.get(id);
    if (!r) {
      if (cap) {
        cap.remove();
        cap.el.remove();
        caps.delete(id);
      }
      continue;
    }
    if (!cap) {
      const el = proxy('lgp-cap');
      el.dataset.cap = id;
      cap = {
        el,
        remove: sceneB.addSurface(el, {
          material: 'regular',
          appearance,
          radius: 'capsule',
          refraction: 28,
          // No layout spring: a capsule's box changes only when the chrome
          // re-lays, and a morph re-evaluates the band's filter every frame.
          fluid: false,
          motion: libMotion(),
        }),
      };
      caps.set(id, cap);
    }
    const grow = pressId === id ? PRESS_GROW : (hoverId === id ? HOVER_GROW : 0);
    place(cap.el, {
      left: r.left - grow,
      top: r.top - grow,
      width: r.width + grow * 2,
      height: r.height + grow * 2,
    });
  }
}

// One animator per scene: it runs before the scene samples geometry, which
// happens only when something can have changed (input, scroll, resize, DOM
// mutation, a running transition or spring). It never requests frames.
const followerA = { frame() { syncLens(); return false; }, dispose() {} };
const followerB = { frame() { syncCapsules(); return false; }, dispose() {} };

/* ── Pointer: hover swell and press squish ──────────────────────────────── */

const capOf = (t) => {
  const el = t && t.closest ? t.closest('#chrome .cpill') : null;
  return el && CAPSULE_IDS.includes(el.id) ? el.id : null;
};

function onPointer(e) {
  if (!sceneB) return;
  const id = capOf(e.target);
  if (e.type === 'pointerover') hoverId = id;
  else if (e.type === 'pointerdown') pressId = id;
  else if (e.type === 'pointerup' || e.type === 'pointercancel') pressId = null;
  else if (e.type === 'pointerleave') hoverId = null;
  syncCapsules();
}

function bindPointer(on) {
  if (on === pointerBound) return;
  pointerBound = on;
  const m = on ? 'addEventListener' : 'removeEventListener';
  for (const t of ['pointerover', 'pointerdown', 'pointerup', 'pointercancel']) document[m](t, onPointer, true);
  document.documentElement[m]('pointerleave', onPointer);
}

/* ── Lifecycle ──────────────────────────────────────────────────────────── */

function watchMode() {
  if (!forcedMq && typeof matchMedia === 'function') {
    const q = matchMedia(FORCED_COLORS);
    if (q && typeof q.addEventListener === 'function') {
      forcedMq = q;
      forcedMq.addEventListener('change', onForcedChange);
    }
  }
  if (modeObserver || typeof MutationObserver !== 'function') return;
  modeObserver = new MutationObserver(() => syncGlassPilot());
  modeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-mode', 'data-glass', 'data-tone', 'data-motion', 'data-ic'],
  });
}

function clearSurfaces() {
  for (const cap of caps.values()) {
    try { cap.remove(); } catch (_e) { /* gone */ }
    cap.el.remove();
  }
  caps.clear();
  if (lens) {
    try { lens.remove(); } catch (_e) { /* gone */ }
    lens.el.remove();
  }
  lens = null;
}

let live = false; // anything of the pilot's is on the page or listening

function teardown() {
  // Off means off: with nothing live, a render costs one attribute read.
  if (!live) {
    document.documentElement.removeAttribute('data-glass-pilot');
    return;
  }
  live = false;
  clearSurfaces();
  for (const s of [sceneA, sceneB]) {
    if (!s) continue;
    try { s.dispose(); } catch (_e) { /* gone */ }
  }
  sceneA = null;
  sceneB = null;
  appearance = null;
  accent = null;
  motionLevel = null;
  hoverId = null;
  pressId = null;
  bindPointer(false);
  bindScroll(false);
  stopPilotMotion();
  stopPilotControls();
  for (const id of Object.keys(owned)) {
    if (owned[id]) owned[id].remove();
    delete owned[id];
  }
  document.documentElement.removeAttribute('data-glass-pilot');
  const style = document.getElementById(STYLE_ID);
  if (style) style.remove();
  // The library marks its scene root (here <body>) and never unmarks it.
  if (document.body) document.body.removeAttribute('data-glass-ready');
}

function fallBack(err) {
  failed = err || new Error('unavailable');
  try { console.warn('[glass-pilot] falling back to the standard glass:', failed); } catch (_e) { /* */ }
  teardown();
}

async function load() {
  if (typeof navigator === 'undefined' || !navigator.gpu) throw new Error('WebGPU is unavailable');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter');
  return import('../vendor/liquid-glass/liquid-glass-dom.js');
}

const onDiagnostic = (d) => {
  lastDiagnostic = { surfaces: d.surfaces, maps: d.maps, mapTime: Math.round(d.mapTime) };
  if (d.error) fallBack(d.error);
};

function buildScenes() {
  sceneA = lib.createGlassScene(document.body, { maxSurfaces: 2, onDiagnostic });
  sceneB = lib.createGlassScene(document.body, { maxSurfaces: 8, onDiagnostic });
  sceneA.addAnimator(followerA);
  sceneB.addAnimator(followerB);
  sceneA.setContent(own('lgp-under'));
  sceneB.setContent(own('lgp-band'));
}

// Surfaces carry their appearance and tint, so a theme or accent change
// rebuilds them (springs restart — a deliberate, rare event).
function buildSurfaces() {
  clearSurfaces();
  const lensEl = proxy('lgp-lens');
  lens = {
    el: lensEl,
    remove: sceneA.addSurface(lensEl, {
      material: 'clear',
      appearance,
      radius: 12,
      refraction: 36,
      tint: accent,
      fluid: true,
      motion: libMotion(),
    }),
  };
  syncLens();
  syncCapsules();
}

export function syncGlassPilot() {
  if (!hasDom()) return;
  if (!glassPilotEnabled() || failed) {
    if (modeObserver) { modeObserver.disconnect(); modeObserver = null; }
    if (forcedMq) { forcedMq.removeEventListener('change', onForcedChange); forcedMq = null; }
    teardown();
    // Switching the pilot off gives back the library's storage: its
    // first-paint cache in the app's shared localStorage and its IndexedDB
    // map store. Once per session, not on every render. (Its idle worker
    // and GPU device live until the app restarts: the library has no API
    // to release them, and terminating the worker would break a re-enable
    // in the same session.)
    if (!glassPilotEnabled() && !storageCleared) {
      storageCleared = true;
      try { localStorage.removeItem(LIB_CACHE_KEY); } catch (_e) { /* */ }
      try { if (lib && typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(LIB_DB_NAME); } catch (_e) { /* */ }
    }
    return;
  }
  watchMode();
  if (glassOff()) {
    teardown();
    return;
  }
  if (!lib) {
    if (!loading) {
      loading = load().then((m) => {
        lib = m;
        syncGlassPilot();
      }, (err) => {
        loading = null;
        fallBack(err);
      });
    }
    return;
  }
  if (!document.getElementById('sidebar')) return;

  try {
    live = true;
    ensureStyle();
    // Order matters only for stacking ties: rim and slab share z 54.
    own('lgp');
    own('lgp-under');
    own('lgp-rim');
    own('lgp-frost');
    own('lgp-band');
    document.documentElement.setAttribute('data-glass-pilot', 'on');
    bindPointer(true);
    bindScroll(true);
    startPilotMotion();
    startPilotControls();
    if (!sceneA) buildScenes();
    const nextAppearance = isDark() ? 'dark' : 'light';
    const nextAccent = accentWash();
    const nextMotion = libMotion() || 'system';
    if (!lens || nextAppearance !== appearance || nextAccent !== accent || nextMotion !== motionLevel) {
      appearance = nextAppearance;
      accent = nextAccent;
      motionLevel = nextMotion;
      buildSurfaces();
    } else {
      syncLens();
      syncCapsules();
    }
  } catch (err) {
    fallBack(err);
  }
}
