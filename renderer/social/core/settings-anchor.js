// core/settings-anchor.js — a deep link INTO a Settings section (2026-10-01).
//
// Any screen can send the owner to one block of Settings, not just the page:
//
//   <button data-action="open-artist-at" data-route="settings"
//           data-section="connections-keys" data-anchor="cn-schedule">
//
// app.js's open-artist-at lands the section exactly as before (section only,
// unchanged) and, when `data-anchor` names a block, calls
// requestSettingsAnchor(anchor). This module then waits for that block to be
// drawn AND to settle (Settings paints, then reads its data and paints the
// block again, so it lands once no commit has arrived for SETTLE_MS) and
// LANDS on it once:
//   · scrolls it into view, instantly (the page has just opened; the one
//     motion is the highlight, so there is no smooth scroll for a later
//     scrollTop write — route scroll memory, a same-route restore — to
//     cancel half way, rev1 H1),
//   · marks it `is-landed` for one highlight beat (20-settings.css owns the
//     motion, on tokens, and drops it under reduced motion),
//   · focuses its first control (falling back to its heading),
//   · HOLDS the landing for HOLD_MS and through app.js's two-frame replay of
//     the commit that drew it: any app commit, and a few checkpoints, put the
//     block back under the chrome if something else moved the page (and
//     focus back into it if a repaint moved focus to <body> or the page
//     heading). The owner's own scroll, click or key ends the hold at once.
//
// An anchor is a panel id (`data-panel`, see settings/row.js panel()) or an
// element id. A request that never finds its block expires quietly
// (ANCHOR_WAIT_MS): a link is never allowed to grab focus seconds later.
//
// Renderer law: vanilla ESM, no Node access; the only DOM writes are the
// scroll, the one class and the focus.
import { onAppCommit, hasChildListChange } from './commit-hook.js';

/** A safe anchor: lowercase id characters only (it becomes a selector). */
export const SETTINGS_ANCHOR_RE = /^[a-z][a-z0-9-]{0,63}$/;
export const ANCHOR_WAIT_MS = 4000;
export const ANCHOR_HIGHLIGHT_MS = 1600;
export const SETTLE_MS = 180;
export const LANDED_CLASS = 'is-landed';
export const HOLD_MS = 1500;
/** The hold never outlives this, whatever the frame rate. */
export const HOLD_MAX_MS = 6000;
/** When the hold re-checks the landing with no commit to prompt it (ms after landing). */
export const HOLD_CHECKS_MS = Object.freeze([120, 400, 900, HOLD_MS]);
const USER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

let _pending = null; // { anchor, until }
let _subscribed = false;
let _settleTimer = null;
let _hold = null; // { anchor, doc, win, until, timers[], off() }

/** Whether `anchor` is a usable Settings anchor id. */
export function isSettingsAnchor(anchor) {
  return typeof anchor === 'string' && SETTINGS_ANCHOR_RE.test(anchor);
}

/**
 * The data-* attributes for a Settings deep link, as an HTML attribute string
 * (values are already restricted to id characters, so nothing needs escaping):
 *   settingsLinkAttrs({ section: 'connections-keys', anchor: 'cn-schedule' })
 *   → ' data-action="open-artist-at" data-route="settings" data-section="connections-keys" data-anchor="cn-schedule"'
 * An invalid section or anchor is left out, never passed through.
 */
export function settingsLinkAttrs({ section = null, anchor = null } = {}) {
  let out = ' data-action="open-artist-at" data-route="settings"';
  if (isSettingsAnchor(section)) out += ` data-section="${section}"`;
  if (isSettingsAnchor(anchor)) out += ` data-anchor="${anchor}"`;
  return out;
}

/** The block an anchor names, or null. */
export function findSettingsAnchor(doc, anchor) {
  if (!doc || typeof doc.querySelector !== 'function' || !isSettingsAnchor(anchor)) return null;
  return doc.querySelector(`[data-panel="${anchor}"]`) || doc.querySelector(`#${anchor}`);
}

function _scrollTo(el) {
  try { el.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (_) { /* detached */ }
}

function _focusTarget(el) {
  return (typeof el.querySelector === 'function' && el.querySelector(FOCUSABLE))
    || (typeof el.querySelector === 'function' && el.querySelector('h2, h3'))
    || null;
}

/**
 * Land on `el`: scroll, highlight, focus. Returns the focused node (or null).
 * Exported for tests; the commit hook is the only production caller. With
 * `anchor` (and a `doc`), the landing is then held (holdLanding).
 */
export function landOn(el, { win = (typeof window !== 'undefined' ? window : null), doc = null, anchor = null, now = Date.now() } = {}) {
  if (!el) return null;
  _scrollTo(el);
  if (el.classList) {
    el.classList.remove(LANDED_CLASS);
    el.classList.add(LANDED_CLASS);
    const t = (win && typeof win.setTimeout === 'function') ? win.setTimeout.bind(win) : setTimeout;
    t(() => { try { el.classList.remove(LANDED_CLASS); } catch (_) { /* gone */ } }, ANCHOR_HIGHLIGHT_MS);
  }
  const target = _focusTarget(el);
  _focusInto(target);
  if (doc && isSettingsAnchor(anchor)) holdLanding(anchor, { doc, win, now });
  return target;
}

function _focusInto(target) {
  if (target && typeof target.focus === 'function') {
    try {
      if (target.matches && !target.matches(FOCUSABLE) && target.getAttribute && target.getAttribute('tabindex') === null) {
        target.setAttribute('tabindex', '-1');
      }
      target.focus({ preventScroll: true });
    } catch (_) { /* swapped out */ }
  }
}

/**
 * Keep a landing in place (rev1 H1). Re-finds the block by its anchor each
 * time (a repaint replaces the node) and scrolls it back under the chrome; an
 * instant scrollIntoView on a block already there is a no-op.
 *
 * The hold lasts HOLD_MS AND until every frame-paced check it queued has run:
 * app.js replays each commit's scroll restore and route-change heading focus
 * two frames later, and frames can come late (a busy or background window
 * throttles them), so a wall-clock window alone can let that replay land
 * after the hold and put the page back at the top. HOLD_MAX_MS caps it.
 */
export function holdLanding(anchor, { doc, win = (typeof window !== 'undefined' ? window : null), now = Date.now() } = {}) {
  releaseLanding();
  if (!doc || !isSettingsAnchor(anchor)) return false;
  const t = (win && typeof win.setTimeout === 'function') ? win.setTimeout.bind(win) : setTimeout;
  const hold = { anchor, doc, win, until: now + HOLD_MS, timers: [], off: null, frames: 0, timed: false };
  const stop = () => { if (_hold === hold) releaseLanding(); };
  if (typeof doc.addEventListener === 'function') {
    for (const type of USER_INPUT) doc.addEventListener(type, stop, { capture: true, passive: true });
    hold.off = () => { for (const type of USER_INPUT) doc.removeEventListener(type, stop, { capture: true, passive: true }); };
  }
  for (const ms of HOLD_CHECKS_MS) {
    hold.timers.push(t(() => {
      if (_hold !== hold) return;
      reassertLanding({ now: hold.until - HOLD_MS + ms });
      if (ms >= HOLD_MS) { hold.timed = true; _maybeRelease(hold); }
    }, ms));
  }
  hold.timers.push(t(() => { if (_hold === hold) releaseLanding(); }, HOLD_MAX_MS));
  _hold = hold;
  // The commit that drew this block replays its restore two frames on.
  _afterRestore(hold);
  return true;
}

function _maybeRelease(hold) {
  if (_hold === hold && hold.timed && hold.frames <= 0) releaseLanding();
}

/** Re-check two frames from now (after app.js's two-frame replay). */
function _afterRestore(hold) {
  if (!hold || _hold !== hold) return;
  const w = hold.win;
  const raf = (w && typeof w.requestAnimationFrame === 'function') ? w.requestAnimationFrame.bind(w)
    : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
  hold.frames += 1;
  const done = () => {
    hold.frames -= 1;
    if (_hold !== hold) return;
    reassertLanding({ force: true });
    _maybeRelease(hold);
  };
  if (raf) raf(() => raf(done));
  else ((w && typeof w.setTimeout === 'function') ? w.setTimeout.bind(w) : setTimeout)(done, 0);
}

/**
 * Put the held block back where it landed, and focus back into it when a
 * repaint moved focus to <body>, <main> or the page heading. Returns true
 * when it re-applied, false when nothing is held or the window has passed
 * (`force` — a frame-paced check — ignores the clock).
 */
export function reassertLanding({ now = Date.now(), force = false } = {}) {
  const h = _hold;
  if (!h) return false;
  if (!force && now > h.until) { if (h.frames <= 0) releaseLanding(); return false; }
  const el = findSettingsAnchor(h.doc, h.anchor);
  if (!el) return false;
  _scrollTo(el);
  const active = h.doc.activeElement;
  const inBlock = !!(active && typeof el.contains === 'function' && el.contains(active));
  const generic = !active || active === h.doc.body
    || (typeof active.matches === 'function' && active.matches('h1, main, #main-content'));
  if (!inBlock && generic) _focusInto(_focusTarget(el));
  return true;
}

/** End the hold (the owner moved, it ran out, or a test). */
export function releaseLanding() {
  const h = _hold;
  _hold = null;
  if (!h) return;
  const clear = (h.win && typeof h.win.clearTimeout === 'function') ? h.win.clearTimeout.bind(h.win) : clearTimeout;
  for (const id of h.timers) { try { clear(id); } catch (_) { /* fake timer */ } }
  if (h.off) h.off();
}

/** The held anchor, or null (tests). */
export function heldSettingsAnchor() {
  return _hold ? _hold.anchor : null;
}

/**
 * Try to land the pending anchor now. Returns true when it landed (and is
 * cleared), false when it is still waiting or expired (an expired one is
 * cleared too).
 */
export function tryLandPending({ doc = (typeof document !== 'undefined' ? document : null), win, now = Date.now() } = {}) {
  if (!_pending) return false;
  if (now > _pending.until) { _pending = null; return false; }
  const el = findSettingsAnchor(doc, _pending.anchor);
  if (!el) return false;
  const anchor = _pending.anchor;
  _pending = null;
  landOn(el, win === undefined ? { doc, anchor, now } : { win, doc, anchor, now });
  return true;
}

/**
 * (Re)start the settle wait: the landing runs SETTLE_MS after the last
 * commit, so a block that is painted twice (placeholder, then the read
 * answer) is landed on in its final form, and focus is never pulled twice.
 */
export function scheduleLand() {
  if (!_pending) return;
  if (_settleTimer) clearTimeout(_settleTimer);
  _settleTimer = setTimeout(() => { _settleTimer = null; tryLandPending(); }, SETTLE_MS);
}

/**
 * Put a waiting block under the chrome on the FIRST commit that draws it
 * (rev2 L1), so Settings never shows a frame at the top before the landing
 * snaps down: an instant scroll now, and again after app.js's two-frame
 * scroll replay. Only the scroll — the highlight and the focus wait for the
 * settled block (scheduleLand). Returns true when the block was found.
 */
export function prepositionPending({ doc = (typeof document !== 'undefined' ? document : null), win = (typeof window !== 'undefined' ? window : null), now = Date.now() } = {}) {
  if (!_pending || now > _pending.until) return false;
  const anchor = _pending.anchor;
  const el = findSettingsAnchor(doc, anchor);
  if (!el) return false;
  _scrollTo(el);
  const raf = (win && typeof win.requestAnimationFrame === 'function') ? win.requestAnimationFrame.bind(win) : null;
  if (raf) {
    raf(() => raf(() => {
      if (!_pending || _pending.anchor !== anchor) return;
      const again = findSettingsAnchor(doc, anchor);
      if (again) _scrollTo(again);
    }));
  }
  return true;
}

/** Ask to land on `anchor` once Settings draws it. Invalid ids are ignored. */
export function requestSettingsAnchor(anchor, { now = Date.now(), subscribe = true } = {}) {
  if (!isSettingsAnchor(anchor)) return false;
  releaseLanding();
  _pending = { anchor, until: now + ANCHOR_WAIT_MS };
  if (subscribe && !_subscribed) {
    _subscribed = true;
    onAppCommit((records) => {
      if (_pending && hasChildListChange(records)) { prepositionPending(); scheduleLand(); }
      else if (_hold) _afterRestore(_hold);
    });
  }
  // The block may already be on screen (the section was open): the settle
  // wait covers that too.
  scheduleLand();
  return true;
}

/** The waiting anchor, or null (tests). */
export function pendingSettingsAnchor() {
  return _pending ? _pending.anchor : null;
}

/** Drop any waiting anchor (tests). */
export function clearSettingsAnchor() {
  _pending = null;
  releaseLanding();
  if (_settleTimer) { clearTimeout(_settleTimer); _settleTimer = null; }
}
