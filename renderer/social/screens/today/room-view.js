// screens/today/room-view.js — the Today "room" view (optimize-16, 2026-09-27
// today). The app menu (Option-Command-R) dispatches a plain
// `window.CustomEvent('sa:room-view')`; this module is the ONE listener for
// it. Room view is a display-only toggle: one column, 150% type, both
// artists expanded in the roster table — no data changes.
//
// PER-DISPLAY MEMORY IS FUTURE WORK (per the unit brief). What is remembered
// today is a single flag in localStorage, read once at boot so the page does
// not flash out of room mode on a reload; every read/write is wrapped in
// try/catch (localStorage can throw — private mode, quota, a disabled store).
//
// DOM ONLY. No render function here reads this module; `view.js` reads
// `initialRoomClass()` once (pure, synchronous) to avoid a flash, and this
// module owns the live toggle after that.
const ROOM_KEY = 'sa_today_room_view';
const PAGE_ID = 'sa-board-page';
const ROOM_CLASS = 'room';

function _read() {
  try {
    return globalThis.localStorage && globalThis.localStorage.getItem(ROOM_KEY) === '1';
  } catch (_) {
    return false;
  }
}

function _write(on) {
  try {
    if (globalThis.localStorage) globalThis.localStorage.setItem(ROOM_KEY, on ? '1' : '0');
  } catch (_) { /* no-op — the toggle still applies to the live DOM */ }
}

/** initialRoomClass() → ' room' or '' — read once at render time. */
export function initialRoomClass() {
  return _read() ? ' ' + ROOM_CLASS : '';
}

/** isRoomView() → the current remembered flag (test seam / callers that need the bool). */
export function isRoomView() { return _read(); }

function _toggle() {
  const on = !_read();
  _write(on);
  if (typeof document === 'undefined') return on;
  const el = document.getElementById(PAGE_ID);
  if (el) el.classList.toggle(ROOM_CLASS, on);
  return on;
}

let _bound = false;
/** bindRoomView() — idempotent; safe to call from every render/adopt. */
export function bindRoomView() {
  if (_bound || typeof globalThis.addEventListener !== 'function') return;
  _bound = true;
  globalThis.addEventListener('sa:room-view', _toggle);
}

// Self-registers on import — the same "one listener, bound once" shape the
// board's own pointer/drag modules use (drag.js). Guarded: a non-browser test
// environment with no `addEventListener` simply never binds.
bindRoomView();
