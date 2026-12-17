// screens/today/keymove.js — the keyboard "carry", the twin every drag must
// have (U-20, M11).
//
// PORTED FROM TODAY-REFINED.html PART 10 (:8199-8304).
//
// ── WHY A CARRY AND NOT ARIA DRAG-AND-DROP ─────────────────────────────────
// `aria-grabbed` / `aria-dropeffect` were DEPRECATED in ARIA 1.1 and the APG's
// drag-and-drop pattern was WITHDRAWN. The endorsed path is button-based move
// controls plus live-region announcements, which is exactly GitHub Projects'
// published move mode and exactly what this is: Enter/Space picks up, arrows
// place with a live preview, Enter commits, Escape cancels.
//
// MANDATORY PARITY WITH THE POINTER DRAG. Every cell the pointer can reach, the
// carry can reach: Left/Right move one slot, Up/Down move by `rowStep` — the
// number of widgets in the current PACKED row, "the closest honest analogue of
// 'a row' on a dense-packed grid of mixed sizes."
//
// WHILE A CARRY IS ACTIVE, EVERY MOVE KEY BELONGS TO THE CARRIED WIDGET.
// "Tab may wander, the carry may not." Without this, focusing another grip
// mid-move let arrows move the wrong widget while the carry still named the
// first, stranding both.
//
// THE CANCEL MUST PERSIST. Another mutation (size, chrome, remove…) may have
// saved the interim order mid-carry, and a cancel that only restores the screen
// leaves the reload disagreeing with what the user watched.

import { rowStep as packedRowStep } from './pack.js';
import { indexOfIid, itemOf, titleOfItem, cloneItems } from './board.js';
import { flip } from './drag.js';

let keyMove = null; // { id, title, order }

export function isCarrying() { return !!keyMove; }
export function carriedId() { return keyMove ? keyMove.id : null; }
/** carriedOrder() -> the board as it was at pick-up (a copy), or null with no carry. */
export function carriedOrder() { return keyMove ? cloneItems(keyMove.order) : null; }

function nodeOf(board, iid) {
  if (!board || typeof board.querySelector !== 'function') return null;
  return board.querySelector('[data-wid="' + String(iid).replace(/["\\]/g, '\\$&') + '"]');
}

function refocus(board, id) {
  const el = nodeOf(board, id);
  if (!el || typeof el.querySelector !== 'function') return;
  const g = el.querySelector('.wgrab');
  if (g && typeof g.focus === 'function') g.focus();
}

export function beginKeyMove(id, api) {
  api.closeCfg();
  const item = itemOf(api.getItems(), id);
  keyMove = { id, title: item ? titleOfItem(item) : '', order: cloneItems(api.getItems()) };
  const el = nodeOf(api.board(), id);
  if (el) el.classList.add('carry');
  api.say('Picked up ' + keyMove.title + ', position ' + (indexOfIid(api.getItems(), id) + 1)
    + ' of ' + api.getItems().length
    + '. Arrow keys to place, Enter to drop, Escape to cancel.');
}

export function cancelKeyMove(silent, api) {
  if (!keyMove) return;
  const k = keyMove;
  keyMove = null;
  const board = api.board();
  flip(board, () => { api.setItems(k.order); api.rerenderBoard(); });
  api.save();
  const el = nodeOf(board, k.id);
  if (el) el.classList.remove('carry');
  if (!silent) api.say('Move cancelled.');
  refocus(board, k.id);
}

export function commitKeyMove(api) {
  if (!keyMove) return;
  const k = keyMove;
  keyMove = null;
  const board = api.board();
  const el = nodeOf(board, k.id);
  if (el) {
    el.classList.remove('carry');
    let reduced = false;
    try {
      reduced = !!(globalThis.matchMedia
        && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) { reduced = false; }
    if (!reduced) { el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 760); }
  }
  api.save();
  // One undo entry for the whole carry (1.9 Plan D Task 2): the board as it
  // was at pick-up. The screen skips it when the widget landed where it began.
  if (typeof api.moved === 'function') api.moved(k.order, k.id, k.title);
  api.say(k.title + ' dropped at position ' + (indexOfIid(api.getItems(), k.id) + 1)
    + ' of ' + api.getItems().length + '.');
  refocus(board, k.id);
}

/** rowStep(id, api) — how far one Up/Down press moves, in list positions. */
export function rowStep(id, api) {
  const packed = api.getPacked();
  if (!packed) return 1;
  return packedRowStep(packed.placed, indexOfIid(api.getItems(), id));
}

export function stepMove(id, delta, api) {
  const items = api.getItems();
  const from = indexOfIid(items, id);
  if (from < 0) return;
  const to = Math.max(0, Math.min(items.length - 1, from + delta));
  if (to === from) {
    api.say('Already at the ' + (delta < 0 ? 'first' : 'last') + ' position.');
    return;
  }
  const board = api.board();
  flip(board, () => {
    const moved = items.splice(from, 1)[0];
    items.splice(to, 0, moved);
    api.rerenderBoard();
  });
  const el = nodeOf(board, id);
  if (el && keyMove) el.classList.add('carry');
  refocus(board, id);
  const it = itemOf(items, id);
  api.say((it ? titleOfItem(it) : '') + ' at position ' + (to + 1) + ' of ' + items.length + '.');
}

/**
 * handleBoardKey(e, api) → true when the key was consumed.
 *
 * Bound at the document level by the screen. Only acts when focus is on a grab
 * handle (or a carry is already running), so it can never swallow a keystroke
 * meant for a text field elsewhere on the page.
 *
 * NOTE ON ESCAPE: it is NOT handled here. Escape belongs to the screen's own
 * unwind ladder — config sheet > popover > keyboard carry > pointer drag >
 * edit mode > nothing — and splitting that order across two files is how an
 * unwind ends up dismissing two things at once.
 */
export function handleBoardKey(e, api) {
  const active = api.activeElement();
  const grab = (active && typeof active.closest === 'function')
    ? active.closest('[data-action="grab"]')
    : null;
  if (!grab || !api.editing()) return false;

  const id = keyMove ? keyMove.id : grab.dataset.wid;
  if (!id) return false;

  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (keyMove) commitKeyMove(api); else beginKeyMove(id, api);
    return true;
  }
  const step = rowStep(id, api);
  const map = {
    ArrowLeft: -1, ArrowRight: 1, ArrowUp: -step, ArrowDown: step,
  };
  if (map[e.key] !== undefined) {
    e.preventDefault();
    // Arrows imply a pick-up, so nothing is unreachable: a user who never
    // presses Enter first still moves the widget they are focused on.
    if (!keyMove) beginKeyMove(id, api);
    stepMove(id, map[e.key], api);
    return true;
  }
  return false;
}

export function resetKeyMoveForTest() { keyMove = null; }
