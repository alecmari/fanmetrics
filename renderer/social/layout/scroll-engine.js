// layout/scroll-engine.js — the chrome's ONE scroll-linked pass (U-03, FR-4).
//
// CONTRACT: ELEVATED-APP.html:7404-7437 (`SCRIM_RAMP = 100`, smoothstep,
// `data-scrolled`, one rAF-coalesced passive listener, `onScrollFrame`
// running parallax + scrim + area meter together) and :2957-2969 (PARALLAX).
//
// TWO scroll-linked effects, ONE frame:
//   1 · the scroll-edge dim (#scrimtop) — opacity ramps 0 → 1 over the first
//       SCRIM_RAMP px with a smoothstepped falloff, so the page reads as
//       DISAPPEARING into the surface rather than sliding under a bar. It is
//       scroll-LINKED, never animated: there is no transition on #scrimtop in
//       any state, which is exactly why reduced motion keeps the whole effect
//       (A22). Do not add one.
//   2 · the substrate parallax — delegated to U-05's `applyFieldParallax()`
//       (components/backdrop.js), which owns PARALLAX 0.15 / PARALLAX_CAP 240
//       and the Still gate. U-05's manifest entry hands the CALL to this
//       module by name ("backdrop.js deliberately registers no scroll
//       listener — two units writing one scroll loop is how a scroll loop
//       gets written twice"). This is that one loop.
//   plus `html[data-scrolled]`, which 96-glass.css already consumes to raise
//   the capsule tint to .54 once real content is passing under the pills.
//
// FR-4 — NO IMPORT-TIME SELF-INSTALL. This module exports `initScrollEngine()`
// and nothing calls it here. **U-90 wires the single installer call** at boot,
// beside the other W0 engine installers (initGlass / initBackdrop). Importing
// this file has no side effect at all, which is also what keeps it loadable in
// the node test environment.
//
// THIS TREE IS NOT THE CONTRACT'S DOCUMENT (recorded deviation D-U03-5): the
// window never scrolls here — `.content` (00-base.css) is the scroll container
// and `window.scrollY` is permanently 0. A `window`-scoped listener would
// therefore be silently dead. The listener is installed on `document` in the
// CAPTURE phase (scroll does not bubble, but it does capture) and answers only
// for the route's own `.content` scroller, so it survives every `#app`
// innerHTML swap without re-installation and ignores the inner scrollers
// (`[data-scroll-preserve]` tables and lists) that would otherwise drive the
// chrome's state from a table's scrollbar.

import { applyFieldParallax, PARALLAX, PARALLAX_CAP } from '../components/backdrop.js';
import { areaBudgetSoon } from '../components/glass.js';

/* The scroll distance over which the dim arrives. At scrollTop 0 the opacity
   is exactly 0 — the effect is ABSENT at rest, not merely faint. */
export const SCRIM_RAMP = 100;

/* `data-scrolled` flips a few px in, not at 1px: a trackpad's rubber-band
   overscroll must not flicker the capsule tint. The contract's own threshold. */
export const SCROLLED_AT = 4;

export const SCRIM_ID = 'scrimtop';

/* Re-exported so a consumer (or a probe) reads ONE definition of the parallax
   pair rather than a second copy that can drift from U-05's. */
export { PARALLAX, PARALLAX_CAP };

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;

/* smoothstep, not a step: there must be no moment where the band visibly
   "switches on". Same curve the contract's glass ramp uses. */
export function smoothstep(t) {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/* The scrim's opacity for a given scroll offset — pure, so the ramp is
   provable without a DOM. */
export function scrimOpacity(scrollY) {
  const y = Number.isFinite(Number(scrollY)) ? Math.max(0, Number(scrollY)) : 0;
  return Number(smoothstep(y / SCRIM_RAMP).toFixed(3));
}

/* The app's real scroller. `.content` is recreated on every render, so this is
   resolved per call rather than cached. */
export function scrollerEl() {
  if (!hasDom()) return null;
  return document.querySelector('.app--topbar .shell-body > .content')
    || document.querySelector('.app--topbar .content')
    || null;
}

export function currentScrollTop() {
  const el = scrollerEl();
  if (el) return Math.max(0, el.scrollTop || 0);
  if (typeof window !== 'undefined' && Number.isFinite(window.scrollY)) {
    return Math.max(0, window.scrollY);
  }
  return 0;
}

/* ONE pass, two style writes, no layout read — exactly the contract's
   `onScrollFrame`. Exported so a boot (or a headless probe that fires no
   scroll events) can settle the chrome by calling it directly. */
export function applyScrollFrame(scrollY) {
  if (!hasDom()) return null;
  const y = Number.isFinite(Number(scrollY)) ? Math.max(0, Number(scrollY)) : currentScrollTop();
  const root = document.documentElement;
  root.dataset.scrolled = y > SCROLLED_AT ? '1' : '0';
  const scrim = document.getElementById(SCRIM_ID);
  if (scrim) scrim.style.opacity = scrimOpacity(y).toFixed(3);
  try {
    applyFieldParallax(y);
  } catch (_error) { /* the chrome must never fail because the substrate did */ }
  try {
    /* SETTLE, NOT PER FRAME. areaBudget() forces a layout by reading a rect for
       every live glass node; running it inside the scroll frame charged the
       gesture for a measurement nothing reads until the gesture is over. */
    areaBudgetSoon();
  } catch (_error) { /* nor because the area meter did */ }
  return y;
}

/* NO SCROLL PAUSE HERE, deliberately — see 97-backdrop.css §10. Pausing the
   substrate's drift for the length of a gesture was built and measured on
   2026-08-27 and removed: a lens re-runs its backdrop-filter on any frame
   where the backdrop changed, and during a scroll the content behind it is
   already moving every frame, so suppressing the field's own 8 changes a
   second lands on frames that were repainting anyway. It measured as a wash
   (p95 16.6ms either way) while adding an <html> attribute write that
   re-resolves nine animations at both ends of every scroll. */

let installed = false;
let queued = false;

function frame() {
  queued = false;
  applyScrollFrame(currentScrollTop());
}

function schedule() {
  if (queued) return;
  queued = true;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(frame);
  else frame();
}

/* Only the route's own scroll container drives the chrome. A `data-scroll-
   preserve` table scrolling inside the page must not dim the top of the app. */
function ownsScroll(target) {
  if (!target) return false;
  if (target === document || target === window) return true;
  if (typeof target.matches !== 'function') return false;
  return target.matches('.app--topbar .content, .app--topbar .shell-body > .content');
}

function onScroll(ev) {
  if (!ownsScroll(ev && ev.target)) return;
  schedule();
}

/**
 * Install the single passive, rAF-coalesced scroll pass. Idempotent — a second
 * call re-settles the chrome and installs nothing. **U-90 owns the call site**;
 * this module never calls it for you (FR-4).
 *
 * @returns {{ dispose: () => void, apply: () => number|null }|null}
 */
export function initScrollEngine() {
  if (!hasDom()) return null;
  const controls = {
    apply: () => applyScrollFrame(currentScrollTop()),
    dispose: () => {
      if (!installed) return;
      document.removeEventListener('scroll', onScroll, true);
      installed = false;
    },
  };
  if (installed) {
    // Boot the scroll-linked state again so a re-init lands with the right dim
    // and the right chrome tint rather than at scroll-0 values.
    controls.apply();
    return controls;
  }
  installed = true;
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  controls.apply();
  return controls;
}

export const isScrollEngineInstalled = () => installed;
