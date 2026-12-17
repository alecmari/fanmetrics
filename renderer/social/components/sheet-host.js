// components/sheet-host.js — one mounted kit sheet on the focus stack (1.9
// Plan D, Group 0, Task 4b; decisions 19 and 33). Peek uses it, the "What
// else happened" sheet (Task 7b) uses it, and a screen may use it for a sheet
// of its own.
//
//   openSheetHost({ rootId, id, title, body, foot, opener, onClose, onKeydown,
//                   live, sourceCards })
//     -> { update({ title, body, foot, live, sourceCards }), close({ restoreFocus }), isOpen() }
//   mergeCards(a, b) -> Map
//   isSheetHostOpen() -> true while any host is open
//   closeAllSheetHosts({ restoreFocus }) -> newest first (a route change)
//
// MOUNT. kit.scrim({ body: kit.sheet(...), action: '<id>-close' }) in
// #<rootId> on <body>, outside #app, built with nodesFromMarkup, so a screen
// repaint never rebuilds it. The close action `<id>-close` (the sheet's close
// button and the veil) is registered by the caller. A visually hidden
// role="status" node in the root carries `live`. The sheet's title
// (#<id>-title, tabindex="-1") takes focus. After every paint the morph
// runner redraws any morph button inside in its job's state (its repaint
// hook watches #app only).
//
// ONE LAYER. A modal layer: Escape closes it and focus returns to `opener`.
// Opening again with the same rootId replaces the content and keeps the one
// layer. A route change closes every host, newest first, so each close finds
// its own layer on top.
//
// SOURCE CARDS (decision 33; mechanism changed by SHARED-F I3). The host
// never reads or writes the screen's popover context: a screen may set its
// context at any time (a load, a filter, a repaint) while a sheet is up. The
// open hosts' cards, merged in open order (a later host's ids win), go to the
// popover through setSheetCards(), which source triggers look up before the
// screen's context; an update or a second open replaces that host's cards,
// never adds to the previous content's. When the last host closes the sheet
// cards are dropped and the screen's context is whatever the screen last set.
//
// A screen's own sheet uses a rootId of its own (`<screen>-sheet-root`,
// never `peek-root` or `what-else-root`) and registers its `<id>-close` with
// registerRouteActions.

import { sheet, scrim } from './kit/sheet.js';
import { setSheetCards, popoverAnchor, closePopover } from './popover.js';
import { pushLayer, popLayer, updateLayer } from '../core/focus-layers.js';
import { nodesFromMarkup } from '../core/markup-nodes.js';
import { reapplyMorphs } from '../core/morph.js';
import { onRouteLeave } from '../router/index.js';
import { escapeHtml } from '../lib.js';

const _open = new Map(); // rootId -> host record

const _doc = () => (typeof document !== 'undefined' ? document : null);

function entriesOf(cards) {
  if (!cards) return [];
  if (cards instanceof Map) return Array.from(cards.entries());
  if (typeof cards === 'object') return Object.entries(cards);
  return [];
}

/** mergeCards(a, b) -> a new Map of both; ids in `b` win. Either may be a Map, an object or null. */
export function mergeCards(a, b) {
  return new Map([...entriesOf(a), ...entriesOf(b)]);
}

function rootNode(doc, rootId) {
  let root = doc.getElementById(rootId);
  if (!root) {
    root = doc.createElement('div');
    root.id = rootId;
    doc.body.appendChild(root);
  }
  return root;
}

function lastElementChild(node) {
  if (!node) return null;
  if ('lastElementChild' in node && node.lastElementChild !== undefined) return node.lastElementChild;
  const kids = Array.from(node.children || []);
  return kids.length ? kids[kids.length - 1] : null;
}

// Move an existing root on <body> to the end of <body> (a new root is
// appended there anyway).
function raiseRoot(doc, rootId) {
  const root = doc.getElementById(rootId);
  if (root && root.parentNode === doc.body && lastElementChild(doc.body) !== root) doc.body.appendChild(root);
}

function clear(root) {
  if (!root) return;
  for (const child of Array.from(root.childNodes || [])) root.removeChild(child);
}

// Every open host's cards, in open order, to the popover; null when none.
function syncCards() {
  let cards = null;
  for (const rec of _open.values()) cards = mergeCards(cards, rec.view.sourceCards);
  setSheetCards(cards);
}

// An open (focus: true) moves focus to the title; an update keeps it there
// when it was inside the sheet (or had fallen to <body> with the old nodes).
function paint(rec, { focus = false } = {}) {
  const doc = rec.doc;
  const root = rootNode(doc, rec.rootId);
  const active = doc.activeElement;
  const hadFocus = focus || !active || active === doc.body || root.contains(active);
  const { title, body, foot, live } = rec.view;
  const html = scrim({ body: sheet({ id: rec.id, title, body, foot, closeAction: `${rec.id}-close` }), action: `${rec.id}-close` })
    + `<div class="sr-only" role="status" aria-live="polite">${escapeHtml(live == null ? '' : live)}</div>`;
  clear(root);
  for (const node of nodesFromMarkup(html, doc)) root.appendChild(node);
  const head = doc.getElementById(`${rec.id}-title`);
  if (head) head.setAttribute('tabindex', '-1');
  try { reapplyMorphs(root); } catch (_) { /* a morph face is decoration here */ }
  if (hadFocus && head && typeof head.focus === 'function') head.focus();
  return root;
}

// Close the host's page and context; the layer is the caller's to pop.
function teardown(rec) {
  if (_open.get(rec.rootId) !== rec) return false;
  _open.delete(rec.rootId);
  const root = rec.doc.getElementById(rec.rootId);
  try {
    const anchor = popoverAnchor();
    if (anchor && root && root.contains(anchor)) closePopover(true);
  } catch (_) { /* the popover is optional */ }
  clear(root);
  syncCards();
  if (typeof rec.onClose === 'function') {
    try { rec.onClose(); } catch (err) { console.error('[sheet-host] onClose failed', err); }
  }
  return true;
}

function handleOf(rec) {
  return {
    update(patch = {}) {
      if (_open.get(rec.rootId) !== rec) return false;
      for (const k of ['title', 'body', 'foot', 'live', 'sourceCards']) if (k in patch) rec.view[k] = patch[k];
      syncCards();
      paint(rec);
      return true;
    },
    close({ restoreFocus = true } = {}) {
      const layerId = rec.layerId;
      if (!teardown(rec)) return false;
      popLayer(layerId, { restoreFocus });
      return true;
    },
    isOpen() { return _open.get(rec.rootId) === rec; },
  };
}

/** openSheetHost(spec) -> { update, close, isOpen }. See the header. */
export function openSheetHost({
  rootId, id, title, body, foot = '', opener = null, onClose = null, onKeydown = null, live = '', sourceCards = null,
} = {}) {
  const doc = _doc();
  if (!doc) return null;
  if (!rootId || !id) throw new Error('openSheetHost: rootId and id are required');
  let rec = _open.get(rootId);
  const view = { title, body, foot, live, sourceCards };
  if (rec) {
    // The same root again: new content, the same layer.
    rec.id = id;
    rec.view = view;
    rec.onClose = onClose;
    rec.onKeydown = onKeydown;
    updateLayer(rec.layerId, { opener });
  } else {
    // Every kit sheet scrim draws at the same z-index, so the newest sheet
    // must be <body>'s last element child or it draws under an older root
    // while it holds focus. Only a sheet that is not open yet is moved.
    raiseRoot(doc, rootId);
    rec = { doc, rootId, id, view, onClose, onKeydown, layerId: null };
    _open.set(rootId, rec);
  }
  syncCards();
  paint(rec, { focus: true });
  if (rec.layerId == null) {
    const r = rec;
    rec.layerId = pushLayer({
      root: () => doc.getElementById(r.rootId),
      opener,
      modal: true,
      onClose: () => { teardown(r); },
      onKeydown: (event) => (typeof r.onKeydown === 'function' ? r.onKeydown(event) : false),
    });
  }
  return handleOf(rec);
}

/** isSheetHostOpen() -> true while any sheet host is open (SHARED-F I2). */
export function isSheetHostOpen() {
  return _open.size > 0;
}

/** closeAllSheetHosts({ restoreFocus }) -> closes every open host, newest first. */
export function closeAllSheetHosts({ restoreFocus = false } = {}) {
  for (const rec of Array.from(_open.values()).reverse()) handleOf(rec).close({ restoreFocus });
}

onRouteLeave(() => {
  closeAllSheetHosts({ restoreFocus: false });
});

/** Test seam: drop every host without touching the page. */
export function __resetSheetHostsForTest() {
  _open.clear();
  setSheetCards(null);
}
