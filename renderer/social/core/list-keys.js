// core/list-keys.js — keyboard keys for lists (1.9 Plan B, Task 21; spec F10,
// rulings R98, R99, R120).
//
//   initListKeys(doc = document)   started once from app.js, beside
//                                  initXtabsKeys(); idempotent per document.
//
// ONE delegated, bubble-phase `keydown` listener on the document (no
// capture-phase listener: tests/r19-b-focus-layers.test.js lists those). It
// acts only when the focused element is a `[data-row]` inside a
// `[data-list-keys]` container, or the container itself:
//
//   J / K    focus the next / previous row of THAT container: its own rows,
//            never the rows of a list nested inside one of them. J at the
//            last row stays there; K at the first stays there. With the
//            container focused and no row, J goes to the first row.
//   Enter    with focus on the row itself (a button or link inside the row
//            keeps its own native Enter): click the row when it carries
//            data-action, else its first [data-action].
//   Space    with focus on the row itself: when the row has data-peek-action,
//            fire that action for the row and keep the page from scrolling;
//            with none, nothing happens and nothing is prevented. The action
//            is fired as components/scope-brush.js fires `scope-set`: a real
//            click on a momentary hidden button carrying data-action (and the
//            row's own data-* attributes, data-row among them), so it reaches
//            app.js's one delegated dispatcher and nothing else. The button
//            is put inside the list's own container, so a list in an open
//            sheet or popover clicks inside that layer and never closes it.
//
// ROVING TABINDEX. The row that takes focus gets tabindex="0" and its
// siblings "-1". The kit table (components/kit/table.js) draws its first
// action row at "0"; this engine takes it over from there. A row that is
// `hidden` (or inside a hidden element) or not drawn at all (no client
// rects) is skipped by J and K and never holds the stop.
//
// A LIST THAT REPAINTS. For a container with an id, the engine remembers the
// row that last held the stop (its data-row and its place). The stop follows
// focus: a row reached by J or K, a click or Tab (a bubbling `focusin`)
// becomes the remembered row. After an #app commit (core/commit-hook.js, the
// one shared observer; no focus moves) the stop goes back to the row with
// that data-row, so a re-sort keeps it on the same row; when that row is
// gone, the row now in its place holds it. When the focused row itself was
// removed in that commit (focus fell to <body>), the next J lands on the row
// now in its place and K on the one before; any other J or K on the bare
// page does nothing. A route change forgets every stop (forgetListStops,
// called from app.js render), so a list on another screen with the same id
// inherits none. K on the container with no row focused does nothing and
// leaves the key alone.
//
// LEFT ALONE: a key another handler already took (defaultPrevented: Present
// mode stops its own keys at window capture before they get here), a key
// with Cmd, Ctrl or Alt, a key while typing (input, textarea, select,
// contenteditable), and any key while a layer of the focus stack sits above
// the list (core/focus-layers.js layerAbove): a list inside the open sheet
// still works, a list under it does not.
//
// I is not here (ruling R99): components/popover.js opens a focused source
// trigger's card on I in its window-capture sampler and stops the key. W is
// Plan F's, registered with the feature it opens.

import { layerAbove } from './focus-layers.js';
import { onAppCommit, hasChildListChange } from './commit-hook.js';

const CONTAINER = '[data-list-keys]';
const ROW = '[data-row]';
const _bound = new WeakSet();
// doc -> Map(container id -> { row: data-row, index }) : the last stop.
const _stops = new WeakMap();
// doc -> { row, list id } that last took focus (any list), and doc -> the container
// id whose focused row was removed in the last commit (the one jump allowed).
const _lastFocus = new WeakMap();
const _orphanId = new WeakMap();

function _typing(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  const ce = typeof el.getAttribute === 'function' ? el.getAttribute('contenteditable') : null;
  return ce === '' || ce === 'true' || ce === 'plaintext-only';
}

const _isContainer = (el) => !!(el && typeof el.hasAttribute === 'function' && el.hasAttribute('data-list-keys'));
const _isRow = (el) => !!(el && typeof el.hasAttribute === 'function' && el.hasAttribute('data-row'));

// The container a row belongs to: its nearest [data-list-keys] ancestor.
function _ownerOf(row) {
  const up = row && row.parentNode;
  return up && typeof up.closest === 'function' ? up.closest(CONTAINER) : null;
}

// The container's own rows, in document order.
function _rowsOf(container) {
  return Array.from(container.querySelectorAll(ROW)).filter((r) => _ownerOf(r) === container);
}

// A row a person can see: not hidden, not inside a hidden element, and drawn
// (a real browser gives an undrawn row no client rects).
function _drawn(r) {
  if (typeof r.closest === 'function' && r.closest('[hidden]')) return false;
  if (typeof r.getClientRects === 'function') {
    const rects = r.getClientRects();
    if (rects && rects.length === 0) return false;
  }
  return true;
}

function _stopsOf(doc) {
  let m = _stops.get(doc);
  if (!m) { m = new Map(); _stops.set(doc, m); }
  return m;
}

function _remember(doc, container, row, drawn) {
  const id = container.getAttribute('id');
  const rowId = row.getAttribute('data-row');
  if (!id || rowId == null) return;
  _stopsOf(doc).set(id, { row: rowId, index: Math.max(0, drawn.indexOf(row)) });
}

function _setStop(all, row) {
  for (const r of all) r.setAttribute('tabindex', r === row ? '0' : '-1');
}

// A row took focus (J, K, a click, Tab): it holds the stop and is remembered.
function _took(doc, container, row) {
  const all = _rowsOf(container);
  _setStop(all, row);
  _remember(doc, container, row, all.filter(_drawn));
  _lastFocus.set(doc, { row, list: container.getAttribute('id') });
  _orphanId.delete(doc);
}

function _focusRow(doc, container, row) {
  _took(doc, container, row);
  if (typeof row.focus === 'function') row.focus();
}

function _onFocusIn(event, doc) {
  const t = event && event.target;
  _orphanId.delete(doc);
  const container = _isRow(t) ? _ownerOf(t) : null;
  if (!container) { _lastFocus.delete(doc); return; } // focus is not on a row
  _took(doc, container, t);
}

const _fell = (doc, el) => {
  const body = doc.body;
  return !el || el === body || el === doc.documentElement
    || (_isRow(el) && body && typeof body.contains === 'function' && !body.contains(el));
};

/** forgetListStops(doc) — a route change: every remembered stop is dropped. */
export function forgetListStops(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return;
  _stops.delete(doc);
  _lastFocus.delete(doc);
  _orphanId.delete(doc);
}

// The remembered stop of a container that is still on the page: the row with
// that data-row, else the row now in its place (null when the list is empty).
function _stopRow(doc, container) {
  const id = container.getAttribute('id');
  const memo = id ? _stopsOf(doc).get(id) : null;
  if (!memo) return null;
  const drawn = _rowsOf(container).filter(_drawn);
  if (!drawn.length) return null;
  const same = drawn.find((r) => r.getAttribute('data-row') === memo.row);
  return { row: same || drawn[Math.min(memo.index, drawn.length - 1)], same: !!same, index: memo.index, drawn };
}

/**
 * restoreListStops(doc) — puts each remembered roving stop back after a
 * repaint (tabindex only; focus never moves). Run on every #app commit.
 */
export function restoreListStops(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || typeof doc.getElementById !== 'function') return;
  const last = _lastFocus.get(doc) || null;
  const lostFocus = !!(last && doc.body && typeof doc.body.contains === 'function' && !doc.body.contains(last.row) && _fell(doc, doc.activeElement));
  for (const [id, memo] of Array.from(_stopsOf(doc).entries())) {
    const container = doc.getElementById(id);
    if (!container || !_isContainer(container)) continue;
    const s = _stopRow(doc, container);
    if (!s) continue;
    if (s.row.getAttribute('tabindex') !== '0') _setStop(_rowsOf(container), s.row);
    // The row that had focus left in this commit: one jump is allowed.
    // The same row of the same list (two lists may share a row value).
    if (!s.same && lostFocus && last.list === id && last.row.getAttribute('data-row') === memo.row) {
      _orphanId.set(doc, id);
      _lastFocus.delete(doc);
    }
  }
}

// Focus fell to <body> because the focused row was removed in the last
// commit: the container it belonged to, and the row now in its place.
function _orphan(doc, el) {
  if (!_fell(doc, el)) return null;
  const id = _orphanId.get(doc);
  if (!id) return null;
  const container = doc.getElementById(id);
  if (!container || !_isContainer(container)) return null;
  const s = _stopRow(doc, container);
  return s && !s.same ? { container, s } : null;
}

function _peek(row, action, doc, container) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.style.display = 'none';
  for (const a of Array.from(row.attributes || [])) {
    if (!a || typeof a.name !== 'string' || !a.name.startsWith('data-')) continue;
    if (a.name === 'data-action' || a.name === 'data-peek-action') continue;
    btn.setAttribute(a.name, a.value);
  }
  btn.setAttribute('data-action', action);
  btn.setAttribute('tabindex', '-1');
  const host = container || doc.body;
  host.appendChild(btn);
  btn.click();
  if (btn.parentNode) btn.parentNode.removeChild(btn);
}

function _onKey(event, doc) {
  if (!event || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key;
  const isJ = key === 'j' || key === 'J';
  const isK = key === 'k' || key === 'K';
  const isEnter = key === 'Enter';
  const isSpace = key === ' ' || key === 'Spacebar';
  if (!isJ && !isK && !isEnter && !isSpace) return;
  const el = doc.activeElement;
  if (el && _typing(el)) return;

  if (isJ || isK) {
    const lost = _orphan(doc, el);
    if (lost) {
      if (layerAbove(lost.container)) return;
      const { drawn, index } = lost.s;
      event.preventDefault();
      _focusRow(doc, lost.container, isJ ? drawn[Math.min(index, drawn.length - 1)] : drawn[Math.max(0, Math.min(index, drawn.length) - 1)]);
      return;
    }
  }
  if (!el) return;

  let container = null;
  let row = null;
  if (_isRow(el)) { row = el; container = _ownerOf(el); } else if (_isContainer(el)) container = el;
  if (!container) return;
  if (layerAbove(container)) return;

  if (isJ || isK) {
    const rows = _rowsOf(container).filter(_drawn);
    if (!rows.length) return;
    let next = null;
    if (!row) next = isJ ? rows[0] : null;
    else {
      const i = rows.indexOf(row);
      next = i < 0 ? rows[0] : rows[Math.max(0, Math.min(rows.length - 1, i + (isJ ? 1 : -1)))];
    }
    if (!next) return;
    event.preventDefault();
    _focusRow(doc, container, next);
    return;
  }
  if (!row || event.repeat) return;
  if (isEnter) {
    const target = row.hasAttribute('data-action') ? row : row.querySelector('[data-action]');
    if (!target) return;
    event.preventDefault();
    target.click();
    return;
  }
  const peek = row.getAttribute('data-peek-action');
  if (!peek) return;
  event.preventDefault();
  _peek(row, peek, doc, container);
}

/** initListKeys(doc) — binds the one bubble-phase listener; idempotent. */
export function initListKeys(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || typeof doc.addEventListener !== 'function' || _bound.has(doc)) return;
  _bound.add(doc);
  doc.addEventListener('keydown', (event) => _onKey(event, doc));
  doc.addEventListener('focusin', (event) => _onFocusIn(event, doc));
  // A repaint keeps each list's stop on its row (no-op without an observer).
  if (typeof document !== 'undefined' && doc === document) {
    onAppCommit((records) => { if (hasChildListChange(records)) restoreListStops(doc); });
  }
}
