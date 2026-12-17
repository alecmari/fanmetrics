// layout/chrome-actions.js — the floating chrome's delegated behaviour (U-03).
//
// CONTRACT: ELEVATED-APP.html:7046-7075 (`closePops`), :7016-7045 (SEARCH ·
// the circle that becomes a field), :7184 (the search toggle), :7355-7364
// (⌘K + Escape), and the two-line Appearance wiring the vocabulary manifest
// specified for this unit ("`toggleAppearance(document.getElementById(
// 'appearance'))` on click, and `aria-expanded` from `isAppearanceOpen()`").
//
// WHY A SEPARATE FILE. `layout/shell.js` is a PURE HTML-STRING renderer and
// stays one. This module holds the chrome's three DOM-local behaviours — the
// two sibling popovers and the search capsule's width state — plus the island
// registrations that let them survive `#app.innerHTML` swaps. It registers
// into `core/events.js` AT IMPORT (the same posture every `screens/*/
// handlers.js` has: registry population, zero DOM touched, so it is safe to
// import in the node test environment), and it exports ONE installer,
// `initChromeShell()`, for the two listeners that genuinely need a document:
// outside-click-closes and Escape-closes. Nothing here self-installs — U-90
// owns the boot call site, exactly as FR-4 rules for layout/scroll-engine.js.
//
// ACTIONS THIS FILE ADDS: `chrome-wsmenu` · `appearance` · `search`.
// (`chrome-search` — the chrome field's keystroke hand-off into the palette —
// was retired by A301 along with the decoy field itself; the `search` circle
// opens the palette directly now.)
//
// SD-U03-7 — WHY THE WORKSPACE TOGGLE IS `chrome-wsmenu`, NOT `wsmenu`.
// `screens/today/handlers.js` already registers a GLOBAL `wsmenu` handler for
// the Today BOARD's own in-body artist switcher (`screens/today/workspace.js`,
// which emits `#wsbtn`/`#wsmenu`/`.wspill` — names §3 of the vocabulary
// manifest RESERVED for this unit). `screens/index.js` is imported AFTER
// `layout/shell.js` in app.js, so a flat `wsmenu` registration here would be
// silently overwritten by Today's and the chrome capsule would run the board's
// handler — the exact global-shadowing defect ruling W-INTERACT-FIX-2 exists
// to prevent. A different contract gets a different name. The duplicate IDS
// are a separate, logged contract question (the board route `today-board` is
// U-20's temp route and is not reachable from the island today, so nothing
// collides in a live surface yet — but U-20's swap into `today` must rename or
// retire that switcher first, since the chrome now carries the real one).
// Everything ELSE the island chrome emits reuses an action app.js already
// registers verbatim — `route`, `select-artist`, `account-menu-toggle`,
// `toggle-activity`, `journal-toggle`, `history-back`/`-forward`,
// `toggle-theme`, `open-add-artist`, `dismiss-notice` — so the shell is live
// the moment it renders, with no wiring change anywhere.
//
// THE POPOVERS ARE ISLANDS (`data-island="chrome-pop"`). `#app.innerHTML` is
// swapped wholesale on every state change, including the ~1/second activity
// tick during a scrape. Without this, opening Appearance and dragging the
// Material slider for ten seconds while a scrape runs would close the sheet
// ten times. `core/islands.js`'s harvest/adopt bracket already exists in
// app.js (T-ISL-1) and is the sanctioned way for a subtree to survive the
// swap; this adds no call site.

import { registerActions } from '../core/events.js';
import { registerIslandType } from '../core/islands.js';
import {
  toggleAppearance, closeAppearance, isAppearanceOpen,
} from '../components/appearance-panel.js';
import { glassScan, glassSettle } from '../components/glass.js';
import { openPalette } from '../components/command-palette.js';
import { nextRovingIndex } from '../core/roving-tabindex.js';
import { watchLayer } from '../core/focus-layers.js';

export const CHROME_ISLAND_KIND = 'chrome-pop';

// ── 2026-09-27 optimize-16 sidebar-zones: "Up next"'s Show more ────────────
// Per-artist, in-memory only (no persistence needed — a fresh render session
// starts collapsed again, the same posture as every other DOM-local chrome
// toggle in this file). `activeArtistId` is always a string by the time it
// reaches the sidebar row, so this Set never mixes types.
const _upNextExpanded = new Set();

/** True once this artist's "Up next" zone has been expanded past 3 rows. */
export function isUpNextExpanded(accountId) {
  return !!accountId && _upNextExpanded.has(String(accountId));
}

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;
/* CHROME-SCOPED, never `getElementById` — `#wsbtn`/`#wsmenu` are duplicated by
   the Today board's own switcher (SD-U03-7 above), and a document-wide id
   lookup would resolve to whichever node is first in document order. Scoping
   to `#chrome` means this module can only ever move the chrome's own nodes,
   whatever else shares the name. */
const byId = (id) => {
  if (!hasDom()) return null;
  // String CONCATENATION, not a template literal, and deliberately so: this
  // module emits no HTML at all, and `tests/renderer-social-xss.test.js`
  // rightly requires every `layout/**` file that interpolates into a template
  // literal to import escapeHtml. Importing it here to satisfy a selector
  // string would be an unused import bought to quiet a real rule.
  return document.querySelector('#chrome #' + id) || document.getElementById(id);
};

/* The material is mounted per element and every capsule is re-parsed by the
   render swap, so a freshly-adopted chrome needs one scan. Coalesced to once
   per adopt burst, and never allowed to fail the render: the engine may not
   be booted yet (U-90 owns `initGlass()`), in which case this is a no-op. */
let scanQueued = false;
function scheduleGlassScan() {
  if (scanQueued || !hasDom()) return;
  scanQueued = true;
  const run = () => {
    scanQueued = false;
    try { glassScan(); } catch (_error) { /* the chrome must render without the material */ }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

/* A popover is BUILT while it is still `hidden`, so its box is 0×0 when
   glassScan reaches it and the lens is never generated. glassSettle() is
   U-04's own answer to exactly that (`components/glass.js`), and it
   short-circuits on an unchanged geometry key, so calling it on every open
   costs nothing. */
function settleGlass() {
  try { glassSettle(); } catch (_error) { /* ditto */ }
}

registerIslandType(CHROME_ISLAND_KIND, {
  onAdopt: () => { scheduleGlassScan(); },
});

// ── popover plumbing ────────────────────────────────────────────────────────

const POPS = [
  { pop: 'wsmenu', btn: 'wsbtn' },
  { pop: 'appearance', btn: 'apbtn' },
];

export function isPopOpen(popId) {
  if (popId === 'appearance') return isAppearanceOpen();
  const el = byId(popId);
  return !!(el && !el.hasAttribute('hidden'));
}

function setExpanded(btnId, open) {
  const btn = byId(btnId);
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/**
 * Close every chrome popover (and the search field) except `exceptId`.
 * The contract's `closePops(except)`, ported whole.
 */
export function closeChromePops(exceptId) {
  if (!hasDom()) return;
  for (const { pop, btn } of POPS) {
    if (pop === exceptId) continue;
    if (pop === 'appearance') {
      const host = byId('appearance');
      if (host) closeAppearance(host);
    } else {
      const el = byId(pop);
      if (el) el.setAttribute('hidden', '');
    }
    setExpanded(btn, false);
  }
  if (exceptId !== 'searchcap') setSearchOpen(false);
}

/**
 * SEARCH · the circle that becomes a field. The capsule's width is
 * transitioned, which changes its displacement map's geometry key, so the lens
 * has to be regenerated once it has finished widening (the contract drives
 * that three ways; glassSettle short-circuits on an unchanged key, so the
 * timeout backstop alone is enough here).
 */
export function setSearchOpen(open) {
  if (!hasDom()) return false;
  const cap = byId('searchcap');
  if (!cap) return false;
  const next = !!open;
  if ((cap.dataset.open === '1') === next) return next;
  if (next) cap.dataset.open = '1'; else delete cap.dataset.open;
  const btn = byId('searchbtn');
  if (btn) btn.setAttribute('aria-expanded', next ? 'true' : 'false');
  const input = byId('searchin');
  if (input) {
    // A field nobody can see must not be a tab stop.
    input.tabIndex = next ? 0 : -1;
    if (next) {
      try { input.focus(); } catch (_error) { /* not focusable in this env */ }
    } else {
      input.value = '';
      try { input.blur(); } catch (_error) { /* ditto */ }
    }
  }
  let ms = 0;
  try {
    ms = (parseFloat(getComputedStyle(cap).transitionDuration) || 0) * 1000;
  } catch (_error) { ms = 0; }
  setTimeout(settleGlass, ms + 40);
  return next;
}

export const actions = {
  // The workspace / artist capsule's popover. Pure DOM state — the artist
  // ROWS inside it dispatch app.js's already-registered `select-artist`.
  // Named `chrome-wsmenu`, not `wsmenu` — see SD-U03-7 in this file's header.
  'chrome-wsmenu': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!hasDom()) return;
    const el = byId('wsmenu');
    if (!el) return;
    const opening = el.hasAttribute('hidden');
    closeChromePops(opening ? 'wsmenu' : null);
    if (opening) el.removeAttribute('hidden'); else el.setAttribute('hidden', '');
    setExpanded('wsbtn', opening);
    if (opening) settleGlass();
  },

  // The Appearance sheet. U-07's component owns its own content, its own
  // host-scoped listeners and its own glass mount — this is the two-line
  // wiring its manifest entry specified, and nothing more.
  appearance: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!hasDom()) return;
    const host = byId('appearance');
    if (!host) return;
    const opening = !isAppearanceOpen();
    closeChromePops(opening ? 'appearance' : null);
    toggleAppearance(host);
    setExpanded('apbtn', isAppearanceOpen());
    if (isAppearanceOpen()) settleGlass();
  },

  // A301 — THE SEARCH CIRCLE IS THE PALETTE'S TRIGGER.
  //
  // It used to be a width TOGGLE on the capsule (38 → 264px) that revealed
  // `#searchin`, took focus, and then — on the first keystroke, via the
  // `chrome-search` handler this replaces — opened the modal palette, seeded
  // it, collapsed the capsule and cleared `#searchin.value`. Two search
  // surfaces stacked, the one the user typed into discarding what they typed.
  // Now the click opens the ONE search surface directly, which is also the
  // exact behaviour ⌘K has always had, so mouse and keyboard reach the same
  // place by the same path. See shell.js's searchCapsuleHtml for the markup
  // half and the recorded deviation.
  //
  // Still a toggle rather than a launcher: clicking it while the palette is
  // open closes it again, so the same control stays reversible with the mouse
  // exactly as Escape makes it reversible with the keyboard.
  search: (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!ctx) return;
    closeChromePops('searchcap');
    if (ctx.palette && ctx.palette.open) {
      ctx.palette = null;
    } else {
      openPalette(ctx);
    }
    // render() itself asserts focus into the palette input while the palette
    // is open (app.js's applyRestore, A292) — nothing to schedule here.
    if (typeof ctx._render === 'function') ctx._render();
  },

  // "Up next"'s Show more (2026-09-27 optimize-16 sidebar-zones): expands
  // the zone from 3 rows to the rest, for this artist only. There is no
  // collapse back — the same one-way "Show more" every other list in the
  // app uses (roster, notification menu).
  'sb-upnext-more': (target, ctx) => {
    const id = target && target.dataset ? target.dataset.artistId : null;
    if (!id) return;
    _upNextExpanded.add(String(id));
    if (ctx && typeof ctx._render === 'function') ctx._render();
  },
};

registerActions(actions);

// ── the installer (U-90 calls this once at boot) ─────────────────────────────

let installed = false;

function onDocumentClick(ev) {
  const el = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
  const action = el && el.dataset ? el.dataset.action : null;
  // Clicking INTO the open search field, or onto a chrome toggle, is not an
  // outside click — treating it as one would make the field impossible to
  // click into and every toggle a no-op.
  if (action === 'chrome-wsmenu' || action === 'appearance' || action === 'search') return;
  const inside = ev.target && ev.target.closest
    ? ev.target.closest('#wsmenu, #appearance, #searchcap')
    : null;
  if (inside) return;
  closeChromePops();
}

// U16 (2026-09-24 optimize-16) · THE SIDEBAR'S ARROW KEYS. The sidebar is a
// roving-tabindex list (layout/shell.js stamps tabindex="0" on the current
// row only): Tab enters it once, ↑/↓ walk its VISIBLE rows (Music's modes are
// hidden inside the collapsed rail's flyout until the parent holds focus),
// Home/End jump to the ends. No wrap — the core/roving-tabindex.js posture.
// Activation stays native (Enter/Space on a <button>).
const SIDEBAR_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

function _visibleRow(el) {
  try { return !!(el && el.getClientRects && el.getClientRects().length > 0); } catch (_error) { return false; }
}

export function sidebarKeyTarget(rows, currentIndex, key) {
  const n = Array.isArray(rows) ? rows.length : 0;
  if (!n || currentIndex < 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return nextRovingIndex(n, currentIndex, key === 'ArrowUp' ? -1 : 1);
}

function onSidebarKeydown(ev) {
  if (!SIDEBAR_KEYS.has(ev.key) || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  const sidebar = el && el.closest ? el.closest('#sidebar') : null;
  if (!sidebar || !el.matches || !el.matches('button.tab')) return false;
  let rows = [];
  try { rows = Array.from(sidebar.querySelectorAll('button.tab')).filter(_visibleRow); } catch (_error) { return false; }
  const cur = rows.indexOf(el);
  const next = sidebarKeyTarget(rows, cur, ev.key);
  if (next < 0) return false;
  ev.preventDefault();
  ev.stopPropagation();
  if (next === cur) return true;
  for (const row of rows) row.setAttribute('tabindex', row === rows[next] ? '0' : '-1');
  try { rows[next].focus(); } catch (_error) { /* not focusable in this env */ }
  return true;
}

function onDocumentKeydown(ev) {
  onSidebarKeydown(ev);
}

// ESCAPE. The chrome's popovers (the search field, the workspace menu, the
// Appearance menu) are ONE watched, non-modal layer on the focus stack
// (core/focus-layers.js; 1.9 Task 10), present while any of them is open. The
// stack consumes the key before app.js's own document-level handler, so the
// same keystroke never ALSO pops a drill level. Its Escape runs the ladder
// this file kept before Task 10, whatever order the three opened in: the
// search field closes first and focus goes back to the search button;
// otherwise the menus close and focus goes back to the workspace button (or
// Appearance's). The layer names no opener: the ladder returns focus itself.
// Tab is not trapped: a popover sits beside the page.
const _searchOpen = () => { const cap = byId('searchcap'); return !!(cap && cap.dataset.open === '1'); };
function _focusChrome(id) {
  const btn = byId(id);
  if (btn) { try { btn.focus(); } catch (_error) { /* not focusable in this env */ } }
}
export function chromeEscape() {
  if (_searchOpen()) {
    setSearchOpen(false);
    _focusChrome('searchbtn');
    return;
  }
  const returnTo = isPopOpen('wsmenu') ? 'wsbtn' : 'apbtn';
  closeChromePops();
  _focusChrome(returnTo);
}
export function chromePopsLayer() {
  return {
    present: () => _searchOpen() || isPopOpen('wsmenu') || isPopOpen('appearance'),
    root: () => (_searchOpen() ? byId('searchcap') : (isPopOpen('wsmenu') ? byId('wsmenu') : byId('appearance'))),
    onClose: () => { chromeEscape(); },
    modal: false,
  };
}
function watchChromePops() {
  return [watchLayer(chromePopsLayer())];
}
let _unwatchPops = [];

/**
 * Install the chrome's two document-level listeners. Idempotent.
 * **U-90 owns the call site** — this module never calls it for you.
 * The delegated actions above work without it; this adds outside-click-closes
 * and Escape-closes.
 *
 * @returns {{ dispose: () => void }|null}
 */
export function initChromeShell() {
  if (!hasDom()) return null;
  const controls = {
    dispose: () => {
      if (!installed) return;
      document.removeEventListener('click', onDocumentClick, true);
      document.removeEventListener('keydown', onDocumentKeydown, true);
      for (const unwatch of _unwatchPops) unwatch();
      _unwatchPops = [];
      installed = false;
    },
  };
  if (installed) return controls;
  installed = true;
  // CAPTURE phase for both: the sidebar's arrow keys are consumed BEFORE
  // app.js's own document-level handler sees them. Escape for the popovers
  // is the focus stack's (watchChromePops above), also in the capture phase.
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('keydown', onDocumentKeydown, true);
  _unwatchPops = watchChromePops();
  return controls;
}

export const isChromeShellInstalled = () => installed;
