// core/pin-report.js — pin a number to Reports, by the number menu or by a
// drag onto the Reports row (1.9 Plan D, Group 0, Task 5).
//
//   pinPayloadFrom(el, ctx) -> payload | null
//   pinToReport(payload) -> { pin, created } | null
//   installPinDrag(doc = document, { ctx }) -> boolean (once per document)
//   PIN_MIME = 'application/x-sa-pin'
//   action 'pin-to-report' (click)
//
// THE PIN. A report pin is stored by adapters/pins-adapter.js addReportPin
// (beside Today's pins, target: 'report'). A new pin can be undone (the undo
// stack and an Undo toast); pinning the same number again says so and adds no
// undo entry; a failed write says nothing changed. A number with no value has
// no numAttrs and so no pin.
//
// THE DRAG. A number's wrapper is draggable (numAttrs). Its drag carries
// PIN_MIME (the JSON payload) and text/plain (the value). The drag listeners
// sit on the document in the CAPTURE phase and act only on a drag that
// carries PIN_MIME: they take it before the file drop (overlays/drop, bubble
// phase) ever sees it, so a pin drag never opens the drop sheet, never
// navigates and never pins anywhere but the Reports row. A drag without
// PIN_MIME (files, text) passes through untouched.

import { addReportPin, removePin } from '../adapters/pins-adapter.js';
import { pushUndo } from './undo-stack.js';
import { showToast, undoToast } from './toast.js';
import { registerActions } from './events.js';
import { closeNumberMenu, isNumberMenuOpen } from '../components/number-menu.js';
import { state } from '../state/index.js';

export const PIN_MIME = 'application/x-sa-pin';
const REPORTS_ROW = '[data-nav-id="reports"]';
const TARGET_CLASS = 'is-pin-target';

function attr(el, name) {
  return el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
}

function sectionOf(c) {
  if (c.route === 'explore') return typeof c.exploreSeg === 'string' ? c.exploreSeg : null;
  if (c.route === 'music') return typeof c.musicSection === 'string' ? c.musicSection : null;
  return null;
}

/**
 * pinPayloadFrom(el, ctx) -> { accountId, kind: 'number', ref, label,
 * valueText, asOf, route, section } | null. Reads the data-num* attributes of
 * `el` (a menu item or the number's wrapper) and the screen from ctx. The
 * artist is the number's own (data-num-account, SHARED-F I4), else the
 * active one. Null without an artist, a figure id or a value.
 */
export function pinPayloadFrom(el, ctx) {
  const c = ctx || {};
  const own = attr(el, 'data-num-account');
  const accountId = own ? String(own) : (c.activeArtistId ? String(c.activeArtistId) : null);
  const figure = accountId ? figureFrom(el, c) : null;
  return figure ? { accountId, ...figure } : null;
}

// The figure part of a payload (no artist): null without a figure id or a value.
function figureFrom(el, c) {
  const ref = attr(el, 'data-num');
  const value = attr(el, 'data-num-value');
  if (!ref || value == null || value === '') return null;
  return {
    kind: 'number',
    ref,
    label: attr(el, 'data-num-label') || '',
    valueText: value,
    asOf: attr(el, 'data-num-asof') || null,
    route: typeof c.route === 'string' ? c.route : null,
    section: sectionOf(c),
  };
}

/**
 * pinToReport(payload, { noArtist }) -> { pin, created } | null. Says what
 * happened in a toast. `noArtist: true` (no artist is active, so there is no
 * payload) says to choose one instead of saying the pin failed.
 */
export function pinToReport(payload, { noArtist = false } = {}) {
  if (!payload && noArtist) {
    showToast('info', 'Choose an artist to pin this.');
    return null;
  }
  const res = payload ? addReportPin(payload) : null;
  if (!res) {
    showToast('error', 'Could not pin this. Nothing changed.');
    return null;
  }
  if (!res.created) {
    showToast('info', 'Already pinned to Reports.');
    return res;
  }
  const { pin } = res;
  const id = pushUndo({ label: 'Pinned to Reports.', undo: () => removePin(pin.id) });
  undoToast(pin.label ? `Pinned to Reports: ${pin.label}.` : 'Pinned to Reports.', id);
  return res;
}

registerActions({
  'pin-to-report': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    if (isNumberMenuOpen()) closeNumberMenu();
    return pinToReport(pinPayloadFrom(target, ctx), { noArtist: !attr(target, 'data-num-account') && !(ctx && ctx.activeArtistId) });
  },
});

// ── the drag ─────────────────────────────────────────────────────────────────

const _installed = new WeakSet();

function hasPin(dt) {
  if (!dt || !dt.types) return false;
  try { return Array.from(dt.types).includes(PIN_MIME); } catch (_) { return false; }
}

function rowAt(target) {
  return target && typeof target.closest === 'function' ? target.closest(REPORTS_ROW) : null;
}

function markRow(doc, row) {
  for (const el of Array.from(doc.querySelectorAll(`.${TARGET_CLASS}`))) {
    if (el !== row) el.classList.remove(TARGET_CLASS);
  }
  if (row && !row.classList.contains(TARGET_CLASS)) row.classList.add(TARGET_CLASS);
}

function readPayload(dt) {
  try {
    const raw = dt.getData(PIN_MIME);
    const p = raw ? JSON.parse(raw) : null;
    return p && typeof p === 'object' ? p : null;
  } catch (_) { return null; }
}

/**
 * installPinDrag(doc = document, { ctx = () => state }) -> true the first time
 * for a document. `ctx()` names the artist and screen active at the drop.
 */
export function installPinDrag(doc = (typeof document !== 'undefined' ? document : null), { ctx = () => state } = {}) {
  if (!doc || typeof doc.addEventListener !== 'function' || _installed.has(doc)) return false;
  _installed.add(doc);

  doc.addEventListener('dragstart', (e) => {
    const t = e.target;
    const src = t && typeof t.closest === 'function' ? t.closest('[data-num][draggable="true"]') : null;
    if (!src || !e.dataTransfer) return;
    // The number's own artist rides in the drag (SHARED-F I4); without one
    // the pin goes to the artist active at the drop.
    const figure = figureFrom(src, ctx() || {});
    if (!figure) return;
    const own = attr(src, 'data-num-account');
    const payload = own ? { accountId: String(own), ...figure } : figure;
    try {
      e.dataTransfer.setData(PIN_MIME, JSON.stringify(payload));
      e.dataTransfer.setData('text/plain', payload.valueText);
      e.dataTransfer.effectAllowed = 'copy';
    } catch (_) { /* a drag that cannot carry data is a plain drag */ }
  }, true);

  const over = (e) => {
    if (!hasPin(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const row = rowAt(e.target);
    e.dataTransfer.dropEffect = row ? 'copy' : 'none';
    markRow(doc, row);
  };
  doc.addEventListener('dragenter', over, true);
  doc.addEventListener('dragover', over, true);

  doc.addEventListener('dragleave', (e) => {
    if (!hasPin(e.dataTransfer)) return;
    e.stopPropagation();
    const row = rowAt(e.target);
    const into = e.relatedTarget ? rowAt(e.relatedTarget) : null;
    if (row && into !== row) row.classList.remove(TARGET_CLASS);
  }, true);

  doc.addEventListener('drop', (e) => {
    if (!hasPin(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    markRow(doc, null);
    if (!rowAt(e.target)) return;
    const c = ctx() || {};
    const p = readPayload(e.dataTransfer);
    if (!p) { showToast('error', 'Could not pin this. Nothing changed.'); return; }
    const accountId = p.accountId ? String(p.accountId) : (c.activeArtistId ? String(c.activeArtistId) : null);
    if (!accountId) { pinToReport(null, { noArtist: true }); return; }
    pinToReport({ ...p, accountId });
  }, true);

  doc.addEventListener('dragend', () => { markRow(doc, null); }, true);
  return true;
}
