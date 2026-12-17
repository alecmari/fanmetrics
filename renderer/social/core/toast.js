// core/toast.js — lightweight, accessible toast + the "needs-wiring" popup +
// the non-blocking confirm modal.
//
// Decoupled from the render loop: a toast is a single DOM node appended to the
// body that auto-dismisses, so handlers can surface feedback without forcing a
// full app re-render (the central render() wipes #app.innerHTML; a toast living
// outside #app survives that and animates independently).
//
// Per decision D1, controls whose backend does not exist yet render per the
// mockup but route their `data-action` to `needs-wiring`, which calls
// `needsWiring(feature, detail)` here — a "⚠ Still needs wiring" popup — instead
// of faking data or silently no-op'ing.
//
// confirmModal(): a non-blocking, promise-based replacement for window.confirm()
// that never parks the JS event loop. See the exported function docs below.
//
// XSS posture: never innerHTML. A toast draws the kit toast (components/kit/
// toast.js) and the confirm dialog draws the kit modal (components/kit/
// sheet.js) from an HTML string in which every caller value is escaped, and
// builds its nodes with core/markup-nodes.js (createElement / setAttribute /
// textContent only). Colors and chrome come from styles/95-toast.css,
// styles/13-kit-toast.css and styles/13-kit-sheet.css (theme vars only).
//
// LF-1 (unified status rail, owner live finding): this same root now also
// hosts the scrape-progress card (layout/status-rail.js) as a DOM SIBLING of
// the toast nodes it creates below — the structural fix for "the scraping bar
// and the notification bar overlap and get confusing." `ensureStatusRailRoot`
// is the shared accessor both modules use so there is only ever ONE fixed
// strip on screen. New toasts insert themselves immediately BEFORE the
// scrape-progress card (when present) so that card stays pinned as the last
// child — closest to the fixed bottom edge — while notifications queue above
// it, exactly like a real notification tray with a pinned status row.

import { glassScan } from '../components/glass.js';
import { modal as kitModal } from '../components/kit/sheet.js';
import { button as kitButton } from '../components/kit/button.js';
import { toast as kitToast, secondsText, UNDO_ICON } from '../components/kit/toast.js';
import { escapeHtml } from '../lib.js';
import { pushLayer, popLayer, LAYER_RANK } from './focus-layers.js';
import { nodesFromMarkup } from './markup-nodes.js';
// undo-stack.js imports this module back: safe because each only calls the
// other's functions at call time. Nothing here may be called at import.
import { undoLast } from './undo-stack.js';

const CONTAINER_ID = 'sa-toast-root';
const SCRAPE_CARD_ID = 'sa-scrape-status';
const DEFAULT_DURATION = 4200;

// Lazily create (once) the live region that hosts toasts. `role="status"` +
// `aria-live="polite"` so screen readers announce new toasts without stealing
// focus.
function _ensureRoot() {
  // _hasFullDom guards against partial document stubs (e.g. unit tests that
  // define only createElement for view rendering) as well as no-DOM environments.
  if (!_hasFullDom()) return null;
  let root = document.getElementById(CONTAINER_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = CONTAINER_ID;
    root.className = 'sa-toast-root sa-status-rail';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    document.body.appendChild(root);
  }
  return root;
}

// Public accessor for the shared rail root — layout/status-rail.js mounts the
// scrape-progress card into this exact node so it is always a DOM sibling of
// whatever toasts are showing, never a second competing fixed element.
export function ensureStatusRailRoot() {
  return _ensureRoot();
}

// Find a node under `root` by one of its classes. A walk over .children
// rather than querySelector, so the no-DOM test shims (which build the toast
// with createElement alone) are read the same way as the real document.
function _findByClass(root, cls) {
  if (!root) return null;
  const list = String(root.className && root.className.baseVal != null ? root.className.baseVal : root.className || '').split(/\s+/);
  if (list.includes(cls)) return root;
  for (const c of Array.from(root.children || [])) {
    const hit = _findByClass(c, cls);
    if (hit) return hit;
  }
  return null;
}

// Show a toast. `kind` is one of 'info' | 'success' | 'warn' | 'error' (any
// other value falls back to 'info'). `text` is plain text. Returns the toast
// element (or null when there's no DOM).
//
// Optional 3rd arg:
//   opts.action = { label, onClick, icon? } (Attribution v1's D10 "undo toast"
//     contract — e.g. "Linked 4 posts to Dreamcatcher · Undo"): a small kit
//     button after the words. `label` is plain text; `onClick` is called with
//     no args on click, AFTER which the toast dismisses immediately (so a
//     second click can't double-fire the undo). `icon` is trusted HTML from
//     code (never data), drawn before the label: undoToast passes the kit's
//     UNDO_ICON so a live Undo toast has the same face as the K10 specimens.
//   opts.duration (ms) — how long it stays (default 4.2 s).
//   opts.countdown: true (1.9 K10) — a line along the foot empties over
//     `duration`; under Fades only, Instant and Reduce Motion the seconds left
//     show as text instead, updated once a second (a timer that exists only
//     while a counting toast is up, cleared when it leaves).
// Every existing 2-arg call site is unaffected.
//
// THE LOOK (1.9 Plan B, Task 13): the toast's face is the kit toast (K10,
// components/kit/toast.js), drawn from an HTML string in which every caller
// value is escaped and built into nodes without innerHTML
// (core/markup-nodes.js). The face is the content layer (lg__content) of the
// liquid-glass overlay host the toast always had, so the host keeps its
// placement in the shared rail, its arrival and its leaving (95-toast.css,
// 25-shell-motion.css). A toast is never a layer on the focus stack and never
// takes focus: its button is reached by Tab in page order.
export function showToast(kind, text, opts = {}) {
  const allowed = new Set(['info', 'success', 'warn', 'error']);
  const tone = allowed.has(kind) ? kind : 'info';
  const words = String(text == null ? '' : text);
  const o = opts || {};

  // Test seam: no-DOM unit tests observe toasts via this optional global spy
  // (set only by tests; never defined in the real renderer). Runs before the
  // DOM guard so headless node:test environments still see the call.
  if (typeof globalThis !== 'undefined' && typeof globalThis.__SA_TOAST_SPY__ === 'function') {
    globalThis.__SA_TOAST_SPY__({ kind: tone, text: words });
  }

  const root = _ensureRoot();
  if (!root) return null;

  // Optional opts.duration (ms) — errors/warnings surfaced via the app-wide
  // notice channel linger longer than the default so failures aren't missed.
  const duration = (Number.isFinite(o.duration) && o.duration > 0)
    ? o.duration
    : DEFAULT_DURATION;
  const countdown = o.countdown === true;

  const el = document.createElement('div');
  el.className = `sa-toast sa-toast-${tone} lg lg--overlay`;
  el.setAttribute('data-glass', '');

  const action = o.action;
  const hasAction = !!(action && action.label != null && String(action.label).trim() && typeof action.onClick === 'function');
  const markup = kitToast({
    kind: tone,
    text: words,
    // No data-action: the button's own listener below runs it, never the
    // app's delegated dispatcher.
    action: hasAction ? { label: String(action.label), icon: action.icon || undefined } : null,
    countdown,
    durationMs: duration,
    cls: 'lg__content',
  });
  // Never throw on a live screen (R55): a face that cannot be built leaves
  // the words in a plain content layer.
  try {
    for (const n of nodesFromMarkup(markup, document)) el.appendChild(n);
  } catch (err) {
    console.error('[toast] toast draw failed', err);
    const content = document.createElement('div');
    content.className = 'lg__content';
    content.textContent = words;
    el.appendChild(content);
  }

  let ticker = null;
  const dismiss = () => {
    if (ticker != null) { clearInterval(ticker); ticker = null; }
    el.classList.remove('is-in');
    el.classList.add('is-out');
    const remove = () => { if (el.parentNode) el.parentNode.removeChild(el); };
    el.addEventListener('transitionend', remove, { once: true });
    // Fallback removal in case the transition never fires (reduced motion etc).
    setTimeout(remove, 400);
  };

  if (hasAction) {
    const btn = _findByClass(el, 'kit-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        action.onClick();
        dismiss();
      });
    }
  }

  // Keep the pinned scrape-progress card (if present) as the LAST child —
  // closest to the fixed bottom edge — by inserting this toast just before
  // it. Absent the card, this is equivalent to appendChild.
  const scrapeCard = document.getElementById(SCRAPE_CARD_ID);
  if (scrapeCard && scrapeCard.parentNode === root) {
    root.insertBefore(el, scrapeCard);
  } else {
    root.appendChild(el);
  }

  // Toasts live outside the render tree, so app.js's post-render scan cannot
  // see their first paint. Scan only after the host is connected; a failed
  // material mount leaves the existing opaque CSS fallback intact.
  try { glassScan(); } catch (_) { /* notification remains usable without glass */ }

  // Trigger the enter transition on the next frame so the initial (off-screen)
  // state is painted first.
  const raf = (typeof requestAnimationFrame === 'function')
    ? requestAnimationFrame
    : (fn) => setTimeout(fn, 16);
  raf(() => el.classList.add('is-in'));

  // The seconds left (shown where the line is not): once a second, from the
  // clock, until the toast leaves.
  if (countdown) {
    const secs = _findByClass(el, 'kit-toast__secs');
    const endsAt = Date.now() + duration;
    if (secs) {
      ticker = setInterval(() => {
        const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
        secs.textContent = secondsText(left);
        if (left <= 0 && ticker != null) { clearInterval(ticker); ticker = null; }
      }, 1000);
    }
  }

  setTimeout(dismiss, duration);
  return el;
}

/** How long an Undo toast stays (Content's grouping writes kept 10 s). */
export const UNDO_TOAST_MS = 10000;

/**
 * undoToast(text, undoId) -> the toast element (or null without a DOM)
 * A 10-second success toast with the countdown line and an Undo button. Undo
 * runs the stack's entry `undoId` while it is the newest valid one
 * (core/undo-stack.js undoLast({ id })): when a newer change sits above it,
 * nothing is undone out of order and an info toast says to undo the newer
 * change first; when the entry is already gone (⌘Z took it, or it ran out),
 * nothing happens. When the toast's time runs out the entry stays on the
 * stack until its own time limit says otherwise.
 */
export function undoToast(text, undoId) {
  return showToast('success', text, {
    duration: UNDO_TOAST_MS,
    countdown: true,
    action: {
      label: 'Undo',
      icon: UNDO_ICON,
      onClick: () => { undoLast({ id: undoId }).catch((err) => console.error('[toast] undo failed', err)); },
    },
  });
}

// The D1 "still needs wiring" popup. `feature` is the stable feature id (for
// the dev/QA log + grep), `detail` is the human-readable reason shown after the
// warning glyph. Rendered as a warn toast so it reads as a soft "not yet"
// rather than an error.
export function needsWiring(feature, detail) {
  const reason = detail && String(detail).trim()
    ? String(detail).trim()
    : 'This control is built for layout but not yet connected to a backend.';
  // The ⚠ glyph is part of the message text (textContent-safe). `feature` is
  // not shown to the user but is intentionally kept on the call so future
  // wiring sessions can grep call sites; we surface only the human detail.
  void feature;
  return showToast('warn', `⚠ Still needs wiring — ${reason}`);
}

// ─── Confirm modal ─────────────────────────────────────────────────────────
//
// Non-blocking, promise-based replacement for window.confirm(). Lives outside
// #app (mounted directly on document.body at id="sa-confirm-root") so it
// survives the central render() wiping #app.innerHTML — identical reasoning to
// the toast root.
//
// API:
//   confirmModal(opts) => Promise<boolean>
//   confirmModal('plain string') => Promise<boolean>   (shorthand)
//
// opts shape:
//   { message, title?, confirmLabel?, cancelLabel?, tone? }
//   message       (required) — body text, may contain \n. Written via textContent
//                              into white-space:pre-wrap so newlines display.
//   title         (optional) — heading text.
//   confirmLabel  (default 'Confirm') — label for the accept button.
//   cancelLabel   (default 'Cancel') — label for the cancel button.
//   tone          ('default' | 'danger') — danger styles the confirm button red.
//
// Resolves true on confirm, false on cancel / backdrop click / Escape.
// Only one modal can be open at a time; opening a second resolves the first false.
// If typeof document === 'undefined', resolves false immediately.
//
// THE LOOK (1.9 Plan B, Task 10): the dialog is the kit modal (K11), opaque
// --sf-overlay on the modal elevation, with kit buttons in its foot (Cancel
// plain, the confirm primary, or danger for tone 'danger'). A title is its
// heading; with no title the dialog is labelled by its message. The backdrop
// is still `.sa-confirm-backdrop` in #sa-confirm-root (app.js's Escape guard
// and the artist tools' keep sheet read that slot).
//
// ── KEYBOARD / FOCUS CONTRACT (B069 remediation U1.3, audit F-31) ──────────
// Three rules, and the reason each one is written the way it is. Since 1.9
// Task 10 the keys come from the ONE focus stack (core/focus-layers.js): the
// dialog is a layer, pushed on open and popped in close(), and the stack's
// single keydown listener is live exactly while a layer is up.
//
//  1. THE LAYER'S LIFETIME IS THE DIALOG'S LIFETIME. It is pushed on open and
//     popped in exactly ONE place — close(). (An older version removed its
//     own listener on the backdrop's first `transitionend` and on an
//     unconditional `setTimeout(..., 1000)` fired from OPEN: one second after
//     the modal appeared, Escape and Enter silently stopped working.) Escape
//     cancels for the FULL lifetime.
//
//  2. FOCUS IS TRAPPED. Tab / Shift-Tab cycle within the dialog's own
//     focusables and never reach the document behind it. The dialog is built
//     right here and its only interactive nodes are the two footer buttons
//     (the message is escaped text, never markup), so the layer STATES its
//     ring as that two-element list rather than sweeping for it. A Tab
//     arriving while focus has escaped the ring pulls it back in.
//
//  3. INITIAL FOCUS IS ALWAYS CANCEL, AND ENTER ONLY ACCEPTS FROM CONFIRM.
//     A stray Enter — a keypress still in flight from whatever the user was
//     doing when the dialog appeared — must never commit the action. Cancel
//     is the landing spot for every tone, and Enter accepts only when trapped
//     focus is actually ON the confirm button. Accepting is a deliberate
//     Tab-then-Enter, never a reflex.

const CONFIRM_ROOT_ID = 'sa-confirm-root';

// Track the currently open modal so we can displace it if a second is opened.
let _activeConfirmCleanup = null;
let _confirmSeq = 0;

function _hasFullDom() {
  return typeof document !== 'undefined'
    && typeof document.getElementById === 'function'
    && typeof document.createElement === 'function'
    && document.body != null;
}

function _ensureConfirmRoot() {
  if (!_hasFullDom()) return null;
  let root = document.getElementById(CONFIRM_ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = CONFIRM_ROOT_ID;
    document.body.appendChild(root);
  }
  return root;
}

export function confirmModal(opts) {
  // No-DOM guard — never silently proceed with a destructive action.
  // Also guard against partial stubs (e.g. test environments with a minimal
  // document object that lacks getElementById/createElement/body).
  if (!_hasFullDom()) return Promise.resolve(false);

  // Normalise opts: accept a plain string as the message.
  if (typeof opts === 'string') opts = { message: opts };
  const {
    message = '',
    title = '',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    tone = 'default',
  } = opts || {};

  // Displace any existing open modal, resolving it false.
  if (_activeConfirmCleanup) {
    _activeConfirmCleanup(false);
    _activeConfirmCleanup = null;
  }

  const root = _ensureConfirmRoot();
  if (!root) return Promise.resolve(false);

  return new Promise((resolve) => {
    // Remember what had focus before we opened: the layer's opener, where
    // focus goes back on close.
    const previouslyFocused = document.activeElement || null;
    _confirmSeq += 1;
    const dialogId = `sa-confirm-${_confirmSeq}`;

    // Backdrop: the confirm slot app.js's Escape guard reads.
    const backdrop = document.createElement('div');
    backdrop.className = 'sa-confirm-backdrop';

    // The dialog: the kit modal. Every caller value is escaped into the
    // string, and the nodes are built without innerHTML (core/markup-nodes.js).
    // A label the kit would refuse (empty) falls back to the default words
    // rather than throwing on a live screen (ruling R55).
    const cancelText = String(cancelLabel ?? '').trim() ? String(cancelLabel) : 'Cancel';
    const confirmText = String(confirmLabel ?? '').trim() ? String(confirmLabel) : 'Confirm';
    try {
      const markup = kitModal({
        id: dialogId,
        title: title ? String(title) : '',
        body: `<p class="kit-modal__text">${escapeHtml(String(message))}</p>`,
        actions: kitButton({ label: cancelText, kind: 'plain', action: 'confirm-modal-cancel' })
          + kitButton({ label: confirmText, kind: tone === 'danger' ? 'danger' : 'primary', action: 'confirm-modal-accept' }),
        closable: false,
      });
      for (const n of nodesFromMarkup(markup, document)) backdrop.appendChild(n);
    } catch (err) {
      // Never throw on a live screen (R55): a dialog that cannot be drawn is
      // a declined one, the same answer as the no-DOM guard above. Logged,
      // so a decline nobody asked for is never silent.
      console.error('[toast] confirm dialog draw failed', err);
      resolve(false);
      return;
    }
    root.appendChild(backdrop);
    try { glassScan(); } catch (_) { /* the dialog is opaque; nothing depends on the scan */ }

    const find = (action) => (typeof backdrop.querySelector === 'function'
      ? backdrop.querySelector(`[data-action="${action}"]`) : null);
    const cancelBtn = find('confirm-modal-cancel');
    const confirmBtn = find('confirm-modal-accept');

    // ── Cleanup / resolve helper ────────────────────────────────────────────
    // THE SINGLE cleanup point. Every teardown the open dialog owns — its
    // layer on the focus stack (and with it the trap and the keys), the node
    // removal, the opener refocus — happens here and nowhere else, so "are
    // the keys still live?" has exactly one answer: "is the dialog still
    // open?".
    let resolved = false;
    let layerId = null;
    function close(result) {
      if (resolved) return;
      resolved = true;
      if (_activeConfirmCleanup === close) _activeConfirmCleanup = null;

      // Pop the layer FIRST: the stack stops arbitrating, then returns focus
      // to the opener (or, if it has left the page, to the layer below or the
      // page title).
      popLayer(layerId);

      // Exit animation — mirror the toast dismiss pattern.
      backdrop.classList.add('is-out');
      const removeNode = () => {
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      };
      backdrop.addEventListener('transitionend', removeNode, { once: true });
      // Fallback removal in case the transition never fires (reduced motion etc).
      setTimeout(removeNode, 350);

      resolve(result);
    }

    // Register this modal's close as the active cleanup so a subsequent open
    // can displace it.
    _activeConfirmCleanup = close;

    // ── Single delegated listener on the overlay root (house rule) ─────────
    backdrop.addEventListener('click', (e) => {
      const t = e.target;
      // Backdrop click (clicking the backdrop itself, not the dialog): cancel.
      if (t === backdrop) { close(false); return; }
      // Walk up to find a [data-action] target (handles icon children etc).
      const actionEl = t.closest('[data-action]');
      if (!actionEl) return;
      const a = actionEl.getAttribute('data-action');
      if (a === 'confirm-modal-accept') { close(true); return; }
      if (a === 'confirm-modal-cancel') { close(false); return; }
    });

    function focusNode(node) {
      if (node && typeof node.focus === 'function') {
        try { node.focus(); } catch (_) { /* ignore */ }
      }
    }

    // ── Keyboard: a layer on the one focus stack ────────────────────────────
    // Escape → cancel (for the dialog's full lifetime).
    // Tab / Shift-Tab → cycle inside the stated ring; focus never leaves.
    // Enter → accept ONLY while focus is on the confirm button.
    const focusRing = [cancelBtn, confirmBtn].filter(Boolean);
    // The top rank (ruling R72): a sheet or a covering panel that appears
    // after the question still lands under it.
    layerId = pushLayer({
      root: () => backdrop,
      opener: previouslyFocused,
      rank: LAYER_RANK.confirm,
      onClose: () => { close(false); },
      modal: true,
      ring: () => focusRing,
      cycle: 'every',
      onKeydown: (e) => {
        if (e.key === 'Enter' && document.activeElement === confirmBtn) { close(true); return true; }
        return false;
      },
    });

    // ── Enter animation ─────────────────────────────────────────────────────
    const raf = (typeof requestAnimationFrame === 'function')
      ? requestAnimationFrame
      : (fn) => setTimeout(fn, 16);
    raf(() => backdrop.classList.add('is-in'));

    // ── Initial focus ───────────────────────────────────────────────────────
    // ALWAYS cancel, for every tone. See rule 3 in the contract above.
    raf(() => { focusNode(cancelBtn); });
  });
}
