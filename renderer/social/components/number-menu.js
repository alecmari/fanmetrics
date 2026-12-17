// components/number-menu.js — the number menu (1.9 Plan D, Group 0, Task 4a;
// PLAN 5.7 "every number answers a right-click").
//
//   numAttrs({ ref, value, label, asOf, src, accountId, we }) -> string
//   openNumberMenu(host, { x, y, opener }) -> boolean
//   closeNumberMenu({ restoreFocus = true })
//   isNumberMenuOpen() -> boolean
//   numberMenuHost() -> the open menu's number host, or null
//   numberMenuItems(host) -> kit menu items (pure)
//   NUM_MENU_ROOT_ID = 'num-menu-root'
//
// A HOST. The element that wraps a drawn number carries numAttrs(...): the
// figure's stable id, the number exactly as drawn, its label, its day, its
// source card id, the artist it is for (SHARED-F I4: a screen that draws
// more than one artist's rows passes accountId, so a pin or a What else on
// that row is that artist's, not the chosen one's), and
// data-context-action="num-menu". A missing number is a
// gap, not a number: numAttrs throws for it, so a gap never gets a menu (or a
// pin). Every value is escaped.
//
// OPENING. Right-click, the Menu key and Shift+F10 all arrive as
// `contextmenu`; app.js's one contextmenu delegation hands the innermost
// [data-context-action] host its registered action, so a number inside a row
// that has its own menu (Pitching's awaiting rows) opens the number's menu
// and only that one. On macOS the two keys do not: numberMenuKeydown, below.
//
// THE MENU. One kit menu (K5) in #num-menu-root on <body>, outside #app, so a
// screen repaint never rebuilds it. It is one layer on the focus stack
// (modal: 'inside'): Escape is the stack's and focus goes back to the opener.
// A press outside it (a capture-phase pointerdown listener that exists only
// while it is open) closes it without moving focus. A route change closes it.
// It paints with nodesFromMarkup, never innerHTML.

import { menu } from './kit/menu.js';
import { SOURCE_POP_PREFIX } from './kit/source-card.js';
import { openPopover } from './popover.js';
import { pushLayer, popLayer } from '../core/focus-layers.js';
import { nodesFromMarkup } from '../core/markup-nodes.js';
import { showToast } from '../core/toast.js';
import { registerActions } from '../core/events.js';
import { onRouteLeave } from '../router/index.js';
import { escapeHtml } from '../lib.js';

export const NUM_MENU_ROOT_ID = 'num-menu-root';

const DAY = /^(\d{4}-\d{2}-\d{2})/;
const text = (v) => (v == null ? '' : String(v));

/**
 * numAttrs({ ref, value, label = '', asOf = null, src = null, accountId = null, we = null }) ->
 * ' data-num="…" data-num-value="…" data-num-label="…"[ data-num-asof="…"]
 * [ data-num-src="…"][ data-num-account="…"] data-context-action="num-menu" draggable="true"
 * [ data-we-from="…" data-we-to="…"[ data-we-series="…"][ data-we-account="…"]]'
 * The window's artist is we.accountId, else the number's accountId.
 * Throws without a ref, and for a missing value (null, undefined or '').
 */
export function numAttrs({ ref, value, label = '', asOf = null, src = null, accountId = null, we = null } = {}) {
  const r = text(ref).trim();
  if (!r) throw new Error('numAttrs: a ref (the figure’s stable id) is required');
  if (value == null || text(value) === '') throw new Error('numAttrs: a value is required (a gap gets no number menu)');
  const day = DAY.exec(text(asOf));
  const source = text(src).trim();
  const account = text(accountId).trim();
  let out = ` data-num="${escapeHtml(r)}" data-num-value="${escapeHtml(text(value))}" data-num-label="${escapeHtml(text(label))}"`
    + (day ? ` data-num-asof="${day[1]}"` : '')
    + (source ? ` data-num-src="${escapeHtml(source)}"` : '')
    + (account ? ` data-num-account="${escapeHtml(account)}"` : '')
    + ' data-context-action="num-menu" draggable="true"';
  const from = we && text(we.from).trim();
  const to = we && text(we.to).trim();
  if (from && to) {
    out += ` data-we-from="${escapeHtml(from)}" data-we-to="${escapeHtml(to)}"`;
    const series = text(we.series).trim();
    if (series) out += ` data-we-series="${escapeHtml(series)}"`;
    const weAccount = text(we.accountId).trim() || account;
    if (weAccount) out += ` data-we-account="${escapeHtml(weAccount)}"`;
  }
  return out;
}

// ── reading a host ───────────────────────────────────────────────────────────

const NUM_DATA = ['num', 'num-value', 'num-label', 'num-asof', 'num-src', 'num-account'];

function attr(el, name) {
  return el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
}

function hostData(host) {
  const out = {};
  for (const name of NUM_DATA) {
    const v = attr(host, `data-${name}`);
    if (v != null) out[name] = v;
  }
  return out;
}

// The source trigger for the host's card, inside the host (read by attribute,
// not by a selector that would have to quote the card id).
function sourceTriggerIn(host) {
  const src = attr(host, 'data-num-src');
  if (!src || !host || typeof host.querySelectorAll !== 'function') return null;
  const want = SOURCE_POP_PREFIX + src;
  for (const el of Array.from(host.querySelectorAll('[data-pop]'))) {
    if (el.getAttribute('data-pop') === want) return el;
  }
  return null;
}

/** numberMenuItems(host) -> the menu's items, in order (pure). */
export function numberMenuItems(host) {
  const dataAttrs = hostData(host);
  const items = [{ label: 'Copy value', action: 'num-copy', dataAttrs }];
  if (sourceTriggerIn(host)) items.push({ label: 'Show source', action: 'num-source', keys: ['I'], dataAttrs });
  items.push({ label: 'Pin to Reports', action: 'pin-to-report', dataAttrs });
  // 1.9 Plan D Task 7b: on a move only (the host or an ancestor names a
  // window with data-we-from), "What else happened" opens that window.
  const move = host && typeof host.closest === 'function' ? host.closest('[data-we-from]') : null;
  const from = attr(move, 'data-we-from');
  const to = attr(move, 'data-we-to');
  if (from && to) {
    const we = { 'we-from': from, 'we-to': to };
    const series = attr(move, 'data-we-series');
    if (series) we['we-series'] = series;
    const weAccount = attr(move, 'data-we-account');
    if (weAccount) we['we-account'] = weAccount;
    items.push({ label: 'What else happened', action: 'what-else-open', keys: ['W'], dataAttrs: we });
  }
  return items;
}

// ── the open menu ────────────────────────────────────────────────────────────

let _layerId = null;
let _host = null;
let _onPointer = null;
let _openPopover = openPopover;

const _doc = () => (typeof document !== 'undefined' ? document : null);

function rootNode(doc) {
  let root = doc.getElementById(NUM_MENU_ROOT_ID);
  if (!root) {
    root = doc.createElement('div');
    root.id = NUM_MENU_ROOT_ID;
    doc.body.appendChild(root);
  }
  return root;
}

function clearRoot(root) {
  if (!root) return;
  for (const child of Array.from(root.childNodes || [])) root.removeChild(child);
}

function viewport() {
  const w = typeof window !== 'undefined' && window ? window : {};
  return { vw: Number(w.innerWidth) || 0, vh: Number(w.innerHeight) || 0 };
}

function place(root, menuEl, host, x, y) {
  let px = Number(x) || 0;
  let py = Number(y) || 0;
  if (!(px > 0 || py > 0) && host && typeof host.getBoundingClientRect === 'function') {
    const r = host.getBoundingClientRect();
    px = r.left + 24;
    py = r.top + Math.min(r.height, 28);
  }
  const { vw, vh } = viewport();
  const w = (menuEl && menuEl.offsetWidth) || 200;
  const h = (menuEl && menuEl.offsetHeight) || 120;
  if (vw) px = Math.min(px, vw - w - 8);
  if (vh) py = Math.min(py, vh - h - 8);
  root.style.left = `${Math.max(0, Math.round(px))}px`;
  root.style.top = `${Math.max(0, Math.round(py))}px`;
}

// The focused element inside the host (or a focused row that holds it), else
// the first thing in it that takes Tab (never a tabindex="-1" row trigger,
// decision 66; SHARED-F M2), else the host when it takes Tab itself, else its
// row, else the host (SHARED-F m5: never the page title when a row is there).
function openerFor(host, doc) {
  const active = doc.activeElement;
  if (active && active !== doc.body
    && ((host.contains && host.contains(active)) || (active.contains && active.contains(host)))) return active;
  const all = typeof host.querySelectorAll === 'function' ? Array.from(host.querySelectorAll('[tabindex], button, a[href]')) : [];
  const inner = all.find((el) => el.getAttribute('tabindex') !== '-1');
  if (inner) return inner;
  const ht = host.getAttribute && host.getAttribute('tabindex');
  if (ht != null && ht !== '-1') return host;
  return (host.closest && host.closest('[data-row]')) || host;
}

function teardown() {
  const doc = _doc();
  if (doc && _onPointer) doc.removeEventListener('pointerdown', _onPointer, true);
  _onPointer = null;
  _host = null;
  _layerId = null;
  if (doc) clearRoot(doc.getElementById(NUM_MENU_ROOT_ID));
}

/** isNumberMenuOpen() -> true while the menu is on the page. */
export function isNumberMenuOpen() {
  return _layerId != null;
}

/** numberMenuHost() -> the number host the open menu belongs to, or null. */
export function numberMenuHost() {
  return _layerId != null ? _host : null;
}

/** closeNumberMenu({ restoreFocus = true }) -> true when a menu was open. */
export function closeNumberMenu({ restoreFocus = true } = {}) {
  if (_layerId == null) return false;
  const id = _layerId;
  teardown();
  popLayer(id, { restoreFocus });
  return true;
}

/**
 * openNumberMenu(host, { x, y, opener }) -> true when it opened. `x`, `y` are
 * the pointer (both 0 from the keyboard: the menu sits at the host). `opener`
 * is where focus returns; by default the focused element inside the host.
 */
export function openNumberMenu(host, { x = 0, y = 0, opener = null } = {}) {
  const doc = _doc();
  if (!doc || !host || !attr(host, 'data-num') || !attr(host, 'data-num-value')) return false;
  closeNumberMenu({ restoreFocus: false });
  const back = opener || openerFor(host, doc);
  const label = attr(host, 'data-num-label');
  const html = menu({ id: 'num-menu', items: numberMenuItems(host), ariaLabel: label ? `${label}: actions` : 'Number actions' });
  const root = rootNode(doc);
  clearRoot(root);
  for (const node of nodesFromMarkup(html, doc)) root.appendChild(node);
  const menuEl = root.querySelector('[role="menu"]');
  place(root, menuEl, host, x, y);
  _host = host;
  _layerId = pushLayer({
    root,
    opener: back,
    modal: 'inside',
    // Escape: the stack pops the layer and returns focus; the page is ours.
    onClose: () => { teardown(); },
  });
  _onPointer = (event) => {
    const t = event && event.target;
    if (t && root.contains(t)) return;
    closeNumberMenu({ restoreFocus: false });
  };
  doc.addEventListener('pointerdown', _onPointer, true);
  const first = root.querySelector('.kit-menu__item[tabindex="0"]');
  if (first && typeof first.focus === 'function') first.focus();
  return true;
}

// The host an item belongs to: the open menu's, else the host on the page
// with the item's figure id.
function hostOf(item) {
  if (_host) return _host;
  const ref = attr(item, 'data-num');
  const doc = _doc();
  if (!ref || !doc) return null;
  for (const el of Array.from(doc.querySelectorAll('[data-num]'))) {
    if (el.getAttribute('data-num') === ref && el.getAttribute('data-context-action') === 'num-menu') return el;
  }
  return null;
}

async function copyValue(item) {
  const value = text(attr(item, 'data-num-value'));
  closeNumberMenu();
  if (!value) return false;
  const clip = typeof navigator !== 'undefined' && navigator ? navigator.clipboard : null;
  try {
    if (!clip || typeof clip.writeText !== 'function') throw new Error('no clipboard');
    await clip.writeText(value);
  } catch (_) {
    showToast('error', 'Could not copy.');
    return false;
  }
  showToast('success', `Copied ${value}.`);
  return true;
}

function showSource(item) {
  const host = hostOf(item);
  const trigger = sourceTriggerIn(host);
  closeNumberMenu({ restoreFocus: false });
  if (!trigger) return false;
  if (typeof trigger.focus === 'function') trigger.focus();
  return !!_openPopover(trigger);
}

registerActions({
  'num-menu': (host, _state, eventType, event) => {
    if (eventType !== 'contextmenu') return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    openNumberMenu(host, { x: event && event.clientX, y: event && event.clientY });
  },
  'num-copy': (item, _state, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return copyValue(item);
  },
  'num-source': (item, _state, eventType) => {
    if (eventType && eventType !== 'click') return;
    showSource(item);
  },
});

onRouteLeave(() => { closeNumberMenu({ restoreFocus: false }); });

// Shift+F10 and the Menu key do not arrive as `contextmenu` on macOS: from the
// keyboard, focus inside a number host (its innermost [data-context-action])
// opens that number's menu at the number; Escape returns focus to the opener.
// One BUBBLE-phase listener (R71: the capture-phase list stays as it is).
export function numberMenuKeydown(event) {
  const t = event && event.target;
  if (!t || event.defaultPrevented || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return false;
  const host = typeof t.closest === 'function' ? t.closest('[data-context-action]') : null;
  if (!host || host.getAttribute('data-context-action') !== 'num-menu' || !openNumberMenu(host, { opener: t })) return false;
  event.preventDefault();
  return true;
}
if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') document.addEventListener('keydown', numberMenuKeydown);

/** Test seam: replace openPopover (null puts the real one back). */
export function __setOpenPopoverForTest(fn) {
  _openPopover = typeof fn === 'function' ? fn : openPopover;
}
