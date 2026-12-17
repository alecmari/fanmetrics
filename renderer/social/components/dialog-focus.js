// components/dialog-focus.js — the shared dialog keyboard floor.
//
// PD-23 / LV-9: `role="dialog" aria-modal="true"` is a PROMISE to assistive
// tech — focus is inside, Tab stays inside, Escape gets you out. Two surfaces
// declared it and delivered none of it: the Pitch Desk's Log-pitch modal
// (`.lp-modal`) left focus on <body> and let Tab walk the page behind it, and
// the approval-digest drawer had the same gap. The ⌘K palette (LV-9) declares
// `aria-modal` without trapping Tab for the same reason.
//
// Two overlays had already each written their own private copy of this trap
// (`overlays/artist-modal.js` `.am-modal`, `overlays/import-csv.js`
// `.imp-modal`). This module is the third copy factored out rather than
// written again; those two have now moved onto the stack too, and the
// focusable selector (core/focus-layers.js FOCUSABLE_SEL) is byte-equivalent
// to theirs.
//
// 1.9 Plan B Task 10: this module is a WRAPPER over core/focus-layers.js, the
// one focus manager. Every export keeps its signature. installDialogFocusTrap
// no longer adds a keydown listener of its own: it WATCHES the selector, so
// the dialog joins the one stack while it is in the DOM and leaves when it
// goes. The trap itself (wrap at the ends, pull stray focus back in, leave
// the middle to the browser, hold focus when nothing inside can take it) is
// the stack's 'edges' trap, the same behaviour this file used to carry.
// Escape stays where it was (app.js's ladder, or the dialog's own module):
// a watched dialog names no onClose, so the stack passes Escape on.
//
// Nothing here reads or writes app state, so it is safe to import from a
// screen module.

import { focusRing, watchLayer } from '../core/focus-layers.js';

// Visible, enabled focusables in DOM order. `el === document.activeElement`
// keeps the currently-focused node in the cycle even if it measures 0x0 (a
// focused element inside a collapsing row), matching artist-modal.js.
export function focusablesIn(root) {
  return focusRing(root);
}

const _bound = new Set();

// installDialogFocusTrap('.lp-modal') — idempotent, boot-safe, DOM-optional.
// The stack resolves the dialog by selector on every keypress, so it keeps
// working across the renderer's full-HTML re-render (the node identity changes
// on every paint; the selector does not).
export function installDialogFocusTrap(selector) {
  if (!selector || _bound.has(selector)) return;
  if (typeof document === 'undefined' || !document.addEventListener) return;
  _bound.add(selector);
  watchLayer({ selector, modal: true });
}

// focusFirstIn('.lp-modal') — move focus into a dialog that has just opened.
// Deferred one frame because the caller mutates state and then re-renders, so
// the node does not exist yet at call time (same rAF handshake app.js's
// focusArtistDrawer() uses for '#artist-drawer-name').
//
// `preferSelector` lets a caller name the field a user actually wants first
// (the Log-pitch modal wants the track title, not its own close ✕).
export function focusFirstIn(selector, preferSelector = '') {
  if (typeof document === 'undefined') return;
  const apply = () => {
    const root = document.querySelector(selector);
    if (!root) return;
    const preferred = preferSelector ? root.querySelector(preferSelector) : null;
    const target = preferred || focusablesIn(root)[0];
    if (target && typeof target.focus === 'function') target.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
  else apply();
}
