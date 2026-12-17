// components/peek.js — Peek: Space on a list row opens a quick look at it in
// the one sheet host (1.9 Plan D, Group 0, Task 4b; PLAN 5.7; decisions 18,
// 31, 32).
//
//   registerPeek(kind, fill)          one filler per kind; a second throws
//   openPeek({ kind, id, opener, ctx }) -> boolean
//   closePeek({ restoreFocus = true }), isPeekOpen(), peekKinds()
//   PEEK_ROOT_ID = 'peek-root'; actions 'peek-open', 'peek-close'
//
// ROWS. A row inside [data-list-keys] carries
//   data-row data-peek-action="peek-open" data-peek-kind="post"|"release" data-peek-id="<id>"
// and core/list-keys.js turns Space on the focused row into a click on a
// momentary hidden button that carries the row's data-* attributes. The
// opener is the focused row (the button is gone after the click); when a
// repaint drew the row again, the new row with the same kind and id.
//
// FILLERS. fill({ id, ctx }) returns { title, html, foot?, sourceCards? }, a
// Promise of that, or null. `html` and `foot` are HTML the screen built from
// kit pieces; `title` is text; `sourceCards` (a collectSourceCards Map or a
// plain object) feeds the source triggers inside `html`. Content owns 'post'
// and Releases owns 'release'; a kind with no filler does nothing at all on
// Space. A promise shows the kit skeleton at once ("Loading"), then the
// result; a rejection or a throw shows one line, "This could not be read.",
// and no cards. A null result opens nothing (and closes an open Peek).
//
// KEYS. Escape is the stack's (focus back to the row). Space with focus on
// the sheet's title or body closes Peek and returns focus to the row; on a
// control Space is the control's own.

import { skeleton, emptyState } from './kit/empty.js';
import { openSheetHost } from './sheet-host.js';
import { registerActions } from '../core/events.js';

export const PEEK_ROOT_ID = 'peek-root';
const SHEET_ID = 'peek-sheet';
const CONTROL = 'button, a, input, select, textarea, [role="button"], [contenteditable]';

const _fillers = new Map();
let _host = null;
let _token = 0;

/** registerPeek(kind, fill). Throws when the kind already has a filler (decision 32). */
export function registerPeek(kind, fill) {
  const k = kind == null ? '' : String(kind);
  if (!k) throw new Error('registerPeek: a kind is required');
  if (typeof fill !== 'function') throw new Error(`registerPeek: "${k}" needs a filler function`);
  if (_fillers.has(k)) throw new Error(`registerPeek: "${k}" already has a filler`);
  _fillers.set(k, fill);
}

/** peekKinds() -> the kinds that have a filler. */
export function peekKinds() {
  return Array.from(_fillers.keys());
}

/** isPeekOpen() -> true while Peek's sheet is up. */
export function isPeekOpen() {
  return !!(_host && _host.isOpen());
}

/** closePeek({ restoreFocus = true }) -> true when Peek was open. */
export function closePeek({ restoreFocus = true } = {}) {
  _token += 1;
  const h = _host;
  _host = null;
  return h ? h.close({ restoreFocus }) : false;
}

function isControl(el) {
  return !!(el && typeof el.closest === 'function' && el.closest(CONTROL));
}

function onKeydown(event) {
  const key = event && event.key;
  if (key !== ' ' && key !== 'Spacebar') return false;
  if (isControl(event.target)) return false; // the control's own Space
  if (typeof event.preventDefault === 'function') event.preventDefault();
  closePeek();
  return true;
}

function view(result) {
  return {
    title: String(result.title),
    body: result.html == null ? '' : String(result.html),
    foot: result.foot == null ? '' : String(result.foot),
    sourceCards: result.sourceCards || null,
    live: '',
  };
}

const usable = (r) => !!(r && typeof r === 'object' && r.title != null && String(r.title).trim() !== '');

const FAILED = () => ({
  title: 'Not available',
  body: emptyState({ line: 'This could not be read.' }),
  foot: '',
  sourceCards: null,
  live: 'This could not be read.',
});

function show(spec, opener) {
  const onClose = () => { if (_host && !_host.isOpen()) _host = null; };
  _host = openSheetHost({ rootId: PEEK_ROOT_ID, id: SHEET_ID, opener, onClose, onKeydown, ...spec });
  return !!_host;
}

/**
 * openPeek({ kind, id, opener, ctx }) -> true when a sheet opened (or is
 * loading). A kind with no filler, or a null result, opens nothing.
 */
export function openPeek({ kind, id, opener = null, ctx = {} } = {}) {
  const fill = _fillers.get(kind == null ? '' : String(kind));
  if (!fill) return false;
  const token = ++_token;
  let result;
  try {
    result = fill({ id, ctx });
  } catch (err) {
    console.error('[peek] filler failed', err);
    return show(FAILED(), opener);
  }
  if (result && typeof result.then === 'function') {
    show({ title: 'Loading', body: skeleton({ kind: 'rows', rows: 3 }), foot: '', sourceCards: null, live: 'Loading.' }, opener);
    const host = _host;
    Promise.resolve(result).then((r) => {
      if (token !== _token || !host || !host.isOpen()) return;
      if (r == null) { closePeek(); return; }
      host.update(usable(r) ? view(r) : FAILED());
    }, (err) => {
      if (token !== _token || !host || !host.isOpen()) return;
      console.error('[peek] filler failed', err);
      host.update(FAILED());
    });
    return true;
  }
  if (result == null) {
    closePeek();
    return false;
  }
  return show(usable(result) ? view(result) : FAILED(), opener);
}

// The opener for a row (SHARED-F M1): the focused row while it is on the
// page; after a screen repaint drew it again, the new row with the same kind
// and id (read by attribute, so no id needs quoting in a selector). Anything
// else that had focus is the opener as it is.
function rowOpener(node, kind, id) {
  const isRow = (el) => !!el && typeof el.getAttribute === 'function' && el.hasAttribute && el.hasAttribute('data-row')
    && el.getAttribute('data-peek-kind') === kind && el.getAttribute('data-peek-id') === id;
  if (!isRow(node)) return node;
  // The list the row sat in (its [data-list-keys] container's id): after a
  // repaint the same row in the same list wins over a twin elsewhere (the
  // Streams table row, not the rail row with the same release).
  const box = typeof node.closest === 'function' ? node.closest('[data-list-keys]') : null;
  const boxId = box && typeof box.getAttribute === 'function' ? box.getAttribute('id') : null;
  return () => {
    if (node.isConnected !== false) return node;
    const doc = node.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.querySelectorAll !== 'function') return node;
    const all = Array.from(doc.querySelectorAll('[data-row][data-peek-kind]')).filter(isRow);
    const same = boxId ? all.find((el) => { const b = typeof el.closest === 'function' ? el.closest('[data-list-keys]') : null; return !!b && b.getAttribute('id') === boxId; }) : null;
    return same || all[0] || node;
  };
}

const _closeAction = (_t, _ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  closePeek();
};

registerActions({
  'peek-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return false;
    const kind = target && typeof target.getAttribute === 'function' ? target.getAttribute('data-peek-kind') : null;
    const id = target && typeof target.getAttribute === 'function' ? target.getAttribute('data-peek-id') : null;
    if (!kind || !_fillers.has(kind)) return false;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    return openPeek({ kind, id, opener: rowOpener(active, kind, id), ctx });
  },
  'peek-close': _closeAction,
  // The kit sheet's close button and veil carry `<sheet id>-close`.
  [`${SHEET_ID}-close`]: _closeAction,
});

/** Test seam: no fillers, nothing open. */
export function __resetPeekForTest() {
  closePeek({ restoreFocus: false });
  _fillers.clear();
}
