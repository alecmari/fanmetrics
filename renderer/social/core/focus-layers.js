// core/focus-layers.js — ONE focus manager for every dialog, drawer, sheet and
// popover (1.9 Plan B, Task 10; K11, F8, A11Y-01; rulings R9, R10).
//
// One stack of layers, bottom to top, ordered by RANK first and join order
// second (ruling R72): a layer that joins late lands above every layer of its
// own rank and below every higher one, so a confirm (LAYER_RANK.confirm) stays
// on top of a sheet or a covering panel that appears after it.
//   · Escape goes to the TOP layer: it closes it, and only it, and focus goes
//     back to its opener.
//   · Tab is held by the NEAREST MODAL layer (the highest one that is modal),
//     and never reaches what is behind it. A non-modal layer (a popover or a
//     list beside the content) owns Escape but does not switch Tab off: focus
//     inside a non-modal layer above the modal one goes back into the modal
//     one, next to that layer's opener. With no modal layer, Tab is the
//     browser's.
// Everything that used to keep its own trap is a layer here now:
// components/dialog-focus.js and core/overlay-modality.js are wrappers over
// this stack, and the confirm dialog, the Ask sheet, the About card, the
// artist tools' keep sheet, the goal editor, the chrome popovers, the house
// dropdown's open list and the calendar's event popover push or watch layers
// instead of listening for Tab or Escape themselves.
//
// THE ONE LISTENER. handleLayerKeydown() runs from one place: the single
// document keydown listener below, in the CAPTURE phase, so the stack decides
// before any other handler sees the key (the private Escape handlers it
// replaces ran in capture for the same reason). It is live only while a layer
// is up or a surface is watched, and a consumed Escape stops there
// (stopImmediatePropagation): app.js's Escape ladder, or a second handler,
// never closes a second surface with the same keypress. Tab is never stopped
// (a dropdown inside a dialog still hears it and closes its list).
// Ruling R71: the listener stays on document. Every other capture-phase
// keydown listener in the renderer is named in tests/r19-b-focus-layers.test.js
// with the reason it cannot act on Escape or Tab ahead of the stack: it is a
// different key, it only samples, or it stands down while a layer that is not
// its own surface is on top (layerAbove below).
//
// ERRORS. A callback that throws is logged (console.error, prefixed
// "[focus-layers]") and never reaches the key handler: a throwing onClose is
// a refusal (the layer stays, Escape is still consumed); a throwing ring is an
// empty ring; a throwing onKeydown consumes nothing.
//
// A LAYER: pushLayer({ root, opener, onClose, modal, rank, ring, cycle, tab,
//                      takesEscape, onKeydown, doc })
//   root       Element | selector string | () => Element. Read at every key,
//              because the renderer replaces nodes on every paint.
//   opener     Element | selector | () => Element; where focus returns. Left
//              out when the layer's owner returns focus itself.
//   onClose    (event) => void | false. Escape calls it; returning false
//              refuses (the layer stays, the key is still consumed). Left out
//              when another handler owns this surface's Escape (app.js's
//              ladder owns the palette, the Journal, Help…): the stack then
//              passes Escape on untouched.
//   modal      true (default): Tab is trapped. false: Escape only. 'inside':
//              modal only while focus is already inside root (a popover that
//              holds Tab once you are in it but never pulls focus in).
//   rank       small integer, default LAYER_RANK.base. See the ordering above.
//   ring       (root) => Element[]; the Tab stops, when the layer states them.
//              Default: every visible, enabled stop inside root.
//   cycle      'edges' (default): the browser moves focus between inner stops
//              and the stack only wraps at the ends and pulls stray focus
//              back in. 'every': the stack moves focus on every Tab (a ring
//              the layer states, like the confirm dialog's two buttons).
//   tab        (event, root) => boolean; the layer moves focus on Tab itself
//              (returns true when it acted). Replaces ring and cycle.
//   takesEscape (event) => boolean; false passes this Escape on untouched
//              (a modifier held, focus in a field), as if there were no onClose.
//   onKeydown  (event) => boolean; any other key, top layer only.
//
// A WATCHED LAYER: watchLayer({ selector | present, root, … }) — a surface
// whose open state is its presence on the page (a modal drawn by the app's
// HTML-string render). It joins the stack when it appears and leaves when it
// goes, synced at every keypress and before every push, so a layer of the
// same rank pushed while it is open lands above it, and a surface that comes
// back lands under any higher-rank layer already up. Its owner keeps its
// focus entry and exit.
//
// FOCUS RETURN. Escape and popLayer() return focus to the opener; an opener
// that has left the page falls back to the last focused element of the layer
// below, then to the page title (core/scroll-keeper.js
// moveFocusOnRouteChange: the heading of #main-content, else <main>, which is
// what a route change focuses). Popping a layer that is not on top moves no
// focus: the user is in the layer above it.
//
// HOME. core/: this is behaviour, not kit. It touches the DOM only when called
// and runs nothing at import.

import { moveFocusOnRouteChange } from './scroll-keeper.js';

// The Tab stops of a layer: the selector dialog-focus.js, overlay-modality.js
// and the import / artist-window modals all wrote out byte for byte.
// The named ranks. A layer that is not a question asked over everything
// takes the default.
export const LAYER_RANK = Object.freeze({ base: 0, confirm: 2 });

export const FOCUSABLE_SEL = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const _stack = [];
const _watches = [];
const _bound = new Map(); // doc -> true while the one listener is on it
let _seq = 0;

const _defaultDoc = () => (typeof document !== 'undefined' ? document : null);

// A callback or a DOM call that throws: logged, never rethrown into the key
// handler.
function _log(what, err) {
  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    console.error(`[focus-layers] ${what} failed`, err);
  }
}

function _resolve(ref, doc) {
  if (!ref) return null;
  if (typeof ref === 'function') {
    try { return ref() || null; } catch (err) { _log('root', err); return null; }
  }
  if (typeof ref === 'string') {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    try { return doc.querySelector(ref); } catch (err) { _log('selector', err); return null; }
  }
  return ref;
}

function _contains(root, node) {
  if (!root || !node) return false;
  if (root === node) return true;
  if (typeof root.contains === 'function') {
    try { return !!root.contains(node); } catch (err) { _log('contains', err); return false; }
  }
  for (let p = node.parentNode || node.parent; p; p = p.parentNode || p.parent) if (p === root) return true;
  return false;
}

function _inPage(node, doc) {
  if (!node || typeof node.focus !== 'function') return false;
  if (node.isConnected === false) return false;
  if (node.isConnected === true) return true;
  if (doc && typeof doc.contains === 'function') {
    try { return !!doc.contains(node); } catch (err) { _log('contains', err); return false; }
  }
  return true;
}

function _focus(node) {
  if (!node || typeof node.focus !== 'function') return false;
  try { node.focus({ preventScroll: true }); } catch (err) { _log('focus', err); return false; }
  return true;
}

function _prevent(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
}

/**
 * focusRing(root, doc) -> the visible, enabled Tab stops inside root, in DOM
 * order. Disabled, aria-hidden and zero-size nodes are not stops; the
 * focused node stays in the ring even when it measures 0x0 (a focused
 * control inside a collapsing row).
 */
export function focusRing(root, doc = _defaultDoc()) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  let nodes = [];
  try { nodes = Array.from(root.querySelectorAll(FOCUSABLE_SEL) || []); } catch (err) { _log('focusRing', err); return []; }
  const active = doc ? doc.activeElement : null;
  return nodes.filter((el) => el
    && !(typeof el.hasAttribute === 'function' && el.hasAttribute('disabled'))
    && !(typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true')
    && (el.offsetWidth > 0 || el.offsetHeight > 0 || el === active));
}

/**
 * cycleFocus(event, ring, doc) -> true when it moved focus. Tab and
 * Shift-Tab step through `ring` and wrap; focus outside the ring re-enters at
 * the first stop (Tab) or the last (Shift-Tab). Any other key, or an empty
 * ring, is left alone.
 */
export function cycleFocus(event, ring, doc = _defaultDoc()) {
  if (!event || event.key !== 'Tab') return false;
  const stops = Array.isArray(ring) ? ring : [];
  if (!stops.length) return false;
  _prevent(event);
  const active = doc ? doc.activeElement : null;
  let idx = stops.indexOf(active);
  if (idx === -1) idx = event.shiftKey ? 0 : -1;
  const next = event.shiftKey
    ? stops[(idx - 1 + stops.length) % stops.length]
    : stops[(idx + 1) % stops.length];
  _focus(next);
  return true;
}

// True when a native Tab from `active` would leave past `edge`: active sits
// before the first stop (Shift-Tab) or after the last (Tab). Needs
// compareDocumentPosition; without it the browser is left to move focus.
function _pastEdge(edge, active, shiftKey) {
  if (!edge || !active || typeof edge.compareDocumentPosition !== 'function') return false;
  let pos = 0;
  try { pos = edge.compareDocumentPosition(active); } catch (err) { _log('compareDocumentPosition', err); return false; }
  return shiftKey ? !!(pos & 2) : !!(pos & 4); // PRECEDING : FOLLOWING
}

// 'edges': wrap at the ends, pull stray focus back in, leave the middle to
// the browser. Returns true when it acted.
function _wrapEdges(event, root, stops, doc) {
  const active = doc ? doc.activeElement : null;
  const first = stops[0];
  const last = stops[stops.length - 1];
  const outside = !_contains(root, active);
  if (event.shiftKey) {
    if (active === first || outside || (stops.indexOf(active) === -1 && _pastEdge(first, active, true))) {
      _prevent(event);
      _focus(last);
      return true;
    }
  } else if (active === last || outside || (stops.indexOf(active) === -1 && _pastEdge(last, active, false))) {
    _prevent(event);
    _focus(first);
    return true;
  }
  return false;
}

function _stops(layer, root) {
  try { return layer.ring ? (layer.ring(root) || []) : focusRing(root, layer.doc); } catch (err) { _log('ring', err); return []; }
}

function _trapTab(event, layer) {
  const root = _resolve(layer.root, layer.doc);
  if (!root) return false;
  if (layer.tab) {
    try { return !!layer.tab(event, root); } catch (err) { _log('tab', err); return false; }
  }
  const stops = _stops(layer, root);
  if (!stops.length) {
    // Nothing to land on: hold focus where it is rather than let Tab reach
    // the page behind a modal layer.
    _prevent(event);
    return true;
  }
  if (layer.cycle === 'every') return cycleFocus(event, stops, layer.doc);
  return _wrapEdges(event, root, stops, layer.doc);
}

// Is this layer modal for the key going down now? 'inside': only while focus
// is already in its root.
function _modalNow(layer) {
  if (layer.modal !== 'inside') return layer.modal;
  const active = layer.doc ? layer.doc.activeElement : null;
  return _contains(_resolve(layer.root, layer.doc), active);
}

// Focus sits in a non-modal layer above the modal one (a portaled list): put
// it back in the modal layer at the stop after that layer's opener (before it
// with Shift), or at the ring's edge when the opener is not in the ring.
function _landBeside(event, layer, opener) {
  const root = _resolve(layer.root, layer.doc);
  if (!root) return false;
  const stops = _stops(layer, root);
  _prevent(event);
  if (!stops.length) return true;
  const n = stops.length;
  const i = opener ? stops.indexOf(opener) : -1;
  let next;
  if (i === -1) next = event.shiftKey ? stops[n - 1] : stops[0];
  else next = event.shiftKey ? stops[(i - 1 + n) % n] : stops[(i + 1) % n];
  _focus(next);
  return true;
}

// Tab: the nearest modal layer holds it. Layers above it are non-modal.
function _handleTab(event) {
  let at = -1;
  for (let i = _stack.length - 1; i >= 0; i -= 1) {
    if (_modalNow(_stack[i])) { at = i; break; }
  }
  if (at === -1) return false;
  const layer = _stack[at];
  const active = layer.doc ? layer.doc.activeElement : null;
  for (let i = _stack.length - 1; i > at; i -= 1) {
    const above = _stack[i];
    if (_contains(_resolve(above.root, above.doc), active)) return _landBeside(event, layer, _resolve(above.opener, above.doc));
  }
  return _trapTab(event, layer);
}

// ── the one listener ────────────────────────────────────────────────────────

function _onKeydown(event) { handleLayerKeydown(event); }

function _docsInUse() {
  const docs = new Set();
  for (const l of _stack) if (l.doc) docs.add(l.doc);
  for (const w of _watches) if (w.doc) docs.add(w.doc);
  return docs;
}

function _syncListeners() {
  const want = _docsInUse();
  for (const d of want) {
    if (_bound.has(d) || typeof d.addEventListener !== 'function') continue;
    d.addEventListener('keydown', _onKeydown, true);
    _bound.set(d, true);
  }
  for (const d of Array.from(_bound.keys())) {
    if (want.has(d)) continue;
    if (typeof d.removeEventListener === 'function') d.removeEventListener('keydown', _onKeydown, true);
    _bound.delete(d);
  }
}

// ── watched surfaces ─────────────────────────────────────────────────────────

function _watchPresent(w) {
  if (typeof w.present === 'function') {
    try { return !!w.present(); } catch (err) { _log('present', err); return false; }
  }
  return !!_resolve(w.selector, w.doc);
}

function _syncWatches() {
  for (const w of _watches) {
    const onStack = w.id != null && _stack.some((l) => l.id === w.id);
    if (!onStack) w.id = null;
    const present = _watchPresent(w);
    if (present && w.id == null) {
      w.id = _push({ ...w.spec, root: w.spec.root || w.selector, doc: w.doc, watch: w });
    } else if (!present && w.id != null) {
      _remove(w.id);
      w.id = null;
    }
  }
}

/**
 * watchLayer({ selector, present, root, opener, onClose, modal, rank, ring,
 * cycle, tab, takesEscape, onKeydown, doc }) -> unwatch(). `selector` (or
 * `present()`) says whether the surface is open; `root` defaults to the
 * selector. A surface that reappears rejoins at its rank (ruling R72).
 */
export function watchLayer(spec = {}) {
  const doc = spec.doc || _defaultDoc();
  const w = { selector: spec.selector || null, present: spec.present || null, spec, doc, id: null };
  _watches.push(w);
  _syncListeners();
  return function unwatch() {
    const i = _watches.indexOf(w);
    if (i === -1) return;
    _watches.splice(i, 1);
    if (w.id != null) _remove(w.id);
    _syncListeners();
  };
}

// ── the stack ────────────────────────────────────────────────────────────────

const _modalOf = (m) => (m === 'inside' ? 'inside' : m !== false);

function _push(spec) {
  const doc = spec.doc || _defaultDoc();
  const rank = Number.isInteger(spec.rank) ? spec.rank : LAYER_RANK.base;
  // Rank first, join order second: in after the last layer of this rank or
  // lower.
  let at = _stack.length;
  while (at > 0 && _stack[at - 1].rank > rank) at -= 1;
  const below = _stack[at - 1];
  if (below && doc) {
    // What the user was on in the layer now being covered: the fallback when
    // the new layer's opener has gone by the time it closes.
    const active = doc.activeElement;
    if (active && _contains(_resolve(below.root, below.doc), active)) below.lastFocused = active;
  }
  _seq += 1;
  _stack.splice(at, 0, {
    id: _seq,
    rank,
    root: spec.root || null,
    opener: spec.opener || null,
    hasOpener: spec.opener != null,
    onClose: typeof spec.onClose === 'function' ? spec.onClose : null,
    takesEscape: typeof spec.takesEscape === 'function' ? spec.takesEscape : null,
    modal: _modalOf(spec.modal),
    ring: typeof spec.ring === 'function' ? spec.ring : null,
    cycle: spec.cycle === 'every' ? 'every' : 'edges',
    tab: typeof spec.tab === 'function' ? spec.tab : null,
    onKeydown: typeof spec.onKeydown === 'function' ? spec.onKeydown : null,
    doc,
    lastFocused: null,
  });
  _syncListeners();
  return _seq;
}

function _remove(id) {
  const i = _stack.findIndex((l) => l.id === id);
  if (i === -1) return null;
  const [layer] = _stack.splice(i, 1);
  _syncListeners();
  return { layer, wasTop: i === _stack.length };
}

function _restore(layer) {
  const doc = layer.doc;
  const opener = _resolve(layer.opener, doc);
  if (_inPage(opener, doc) && _focus(opener)) return;
  const below = _stack[_stack.length - 1];
  if (below && _inPage(below.lastFocused, below.doc) && _focus(below.lastFocused)) return;
  moveFocusOnRouteChange(false, doc);
}

/** pushLayer(spec) -> id. See the header for the spec. */
export function pushLayer(spec = {}) {
  _syncWatches();
  return _push(spec);
}

/**
 * popLayer(id, { restoreFocus = true }) -> true when the layer was on the
 * stack. Focus goes back to the opener only when the layer was on top and it
 * names one; `restoreFocus: false` leaves focus to the layer's owner.
 */
export function popLayer(id, { restoreFocus = true } = {}) {
  const gone = _remove(id);
  if (!gone) return false;
  if (restoreFocus && gone.wasTop && gone.layer.hasOpener) _restore(gone.layer);
  return true;
}

/** updateLayer(id, patch) — change a live layer's `modal`, `root`, `ring` or `opener`. */
export function updateLayer(id, patch = {}) {
  const layer = _stack.find((l) => l.id === id);
  if (!layer) return false;
  if ('modal' in patch) layer.modal = _modalOf(patch.modal);
  if ('root' in patch) layer.root = patch.root;
  if ('ring' in patch) layer.ring = typeof patch.ring === 'function' ? patch.ring : null;
  if ('opener' in patch) { layer.opener = patch.opener; layer.hasOpener = patch.opener != null; }
  return true;
}

/** topLayer() -> { id, root } of the top layer, or null. */
export function topLayer() {
  const top = _stack[_stack.length - 1];
  return top ? { id: top.id, root: _resolve(top.root, top.doc) } : null;
}

// Where an aria-modal="true" node is drawn but is not open over the page:
// inside [hidden] (or hidden itself), or a kit specimen drawn inline on the
// kit page (components/kit/sheet.js scrim({ inline: true })).
const NOT_OPEN_MODAL = '[hidden], .kit-scrim--inline';

// Is a dialog that declares itself modal open in the page? Some screens draw
// one with a scrim but never join the stack (Content's larger cover,
// Connections' detail sheet); the page's own claim counts the same.
function _pageModal(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  let nodes;
  try { nodes = doc.querySelectorAll('[aria-modal="true"]'); } catch (err) { _log('aria-modal', err); return false; }
  for (const n of Array.from(nodes || [])) {
    if (!n || n.isConnected === false) continue;
    let away = false;
    if (typeof n.closest === 'function') {
      try { away = !!n.closest(NOT_OPEN_MODAL); } catch (err) { _log('aria-modal', err); }
    }
    if (!away) return true;
  }
  return false;
}

/**
 * hasModalLayer() -> true while a layer below the confirm's rank is modal now
 * (a sheet, a dialog, Peek, the Customizer, the history import sheet, the
 * Journal covering the page below 900 px; a modal: 'inside' layer only while
 * focus is in it), or while the page holds an open node marked
 * aria-modal="true" that is not inside [hidden] or a kit page specimen (a
 * docked Journal carries none: core/overlay-modality.js removes it). Watched
 * surfaces count. Non-modal layers (a popover, an open capsule, a menu) do
 * not. The confirm layer is left out (app.js handles it before anything asks
 * this; its dialog node, while open, would block anyway). Read by
 * core/undo-stack.js (decision 52).
 */
export function hasModalLayer() {
  _syncWatches();
  if (_stack.some((l) => l.rank < LAYER_RANK.confirm && !!_modalNow(l))) return true;
  return _pageModal(_defaultDoc());
}

/** hasLayer(id) -> true while that layer is on the stack. */
export function hasLayer(id) {
  return _stack.some((l) => l.id === id);
}

/**
 * layerAbove(node) -> true when a layer that is not `node`'s own surface is
 * on top: the stack is not empty and the top layer's root neither holds node
 * nor sits inside it. A capture-phase key handler that is not itself a layer
 * asks this before it acts on Escape, so the top layer keeps the key (ruling
 * R71). No node named, with a layer up: true.
 */
export function layerAbove(node) {
  _syncWatches();
  const top = _stack[_stack.length - 1];
  if (!top) return false;
  const root = _resolve(top.root, top.doc);
  if (!root || !node) return true;
  return !(_contains(root, node) || _contains(node, root));
}

/**
 * handleLayerKeydown(event) -> true when the stack consumed the key. Called
 * only by the one listener above (and by tests).
 */
export function handleLayerKeydown(event) {
  if (!event) return false;
  _syncWatches();
  const top = _stack[_stack.length - 1];
  if (!top) return false;
  if (event.key === 'Escape') {
    if (!top.onClose) return false; // its owner (app.js's ladder) keeps Escape
    if (top.takesEscape) {
      let takes = false;
      try { takes = !!top.takesEscape(event); } catch (err) { _log('takesEscape', err); }
      if (!takes) return false; // not this one: passed on untouched
    }
    _prevent(event);
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    else if (typeof event.stopPropagation === 'function') event.stopPropagation();
    let result;
    // A close that throws is a refusal: the layer stays, the key is consumed.
    try { result = top.onClose(event); } catch (err) { _log('onClose', err); result = false; }
    if (result === false) return true; // refused: the layer stays
    const gone = _remove(top.id);
    if (gone && gone.wasTop && gone.layer.hasOpener) _restore(gone.layer);
    return true;
  }
  if (event.key === 'Tab') return _handleTab(event);
  if (top.onKeydown) {
    try { return !!top.onKeydown(event); } catch (err) { _log('onKeydown', err); return false; }
  }
  return false;
}

/** Test seam: an empty stack, no watches, no listener. */
export function __resetFocusLayersForTest() {
  _stack.length = 0;
  _watches.length = 0;
  for (const d of Array.from(_bound.keys())) {
    if (typeof d.removeEventListener === 'function') d.removeEventListener('keydown', _onKeydown, true);
  }
  _bound.clear();
}
