// overlays/drop/index.js — the 1.7 drop overlay + drop sheet (U9).
//
// Not a route: it opens over any route. Importing this module (once, from the
// overlays barrel) installs:
//   · D12 drop safety — document-level dragover/drop ALWAYS preventDefault, so
//     a stray drop anywhere can never navigate the window to the dropped file
//     (main's will-navigate also allows any file:// today). The one exception:
//     a drag with no files over an editable field (dragging text into a box).
//   · the drag overlay (pointer-transparent, so a Files card under the pointer
//     still gets dragover and lights up as the target: [data-drop-target]);
//   · the sheet host, a body-level sibling of #app (overlays/drop/handlers.js
//     paints state.dropSheet into it; the app's render never touches it);
//   · Escape closes the sheet; Tab stays inside it (dialog-focus.js);
//   · files:progress feeds the sheet's "Checking 3 of 14…".
// Files › Add files hands its picked paths over by setting
// state.dropSheet = { source: 'pick', paths, dropTarget } (screens/files/
// handlers.js); the host notices on the next render and starts the same flow.
//
// Owner override 2026-10-01: drops work on reader Macs too (a quiet note says
// files stay on this Mac); only the history import is writer-only.
import { state } from '../../state/index.js';
import { installDialogFocusTrap } from '../../components/dialog-focus.js';
import { dragVM } from '../../adapters/drop-adapter.js';
import { renderDragOverlay } from './overlay.js';
import { renderSheet } from './sheet.js';
import { layerAbove } from '../../core/focus-layers.js';
import {
  HOST_ID, actions as sheetActions, bindCtx, startDrop, onProgress, paintSheet, closeSheet, openImportDoor,
  refreshCanImport, canImportCached, labels, registerHistoryDoor, historyDoorReady, openImportDoors,
} from './handlers.js';

const OVER_ID = 'sa-drop-over';
const HIDE_AFTER_MS = 160; // no dragover for this long = the drag left the window

let _installed = false;
let _hideTimer = null;
let _lastKey = '';

/** The sheet as HTML (tests; the live sheet paints itself into its host). */
export function renderDropSheet(s = state.dropSheet) {
  return renderSheet(s, labels());
}

export const actions = sheetActions;
export { startDrop, closeSheet, openImportDoor, openImportDoors, registerHistoryDoor, historyDoorReady };

/** Open the drop sheet for paths already granted (e.g. by files:pick). */
export function openDropSheet({ paths = [], dropTarget = null, label = '' } = {}) {
  bindCtx(state);
  return startDrop({ paths, target: dropTarget ? { ...dropTarget, label } : null });
}

function _host() {
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = HOST_ID;
    host.className = 'dp-host';
    document.body.appendChild(host);
  }
  return host;
}

function _hasFiles(dt) {
  if (!dt) return false;
  const types = dt.types ? Array.from(dt.types) : [];
  return types.includes('Files');
}

function _editable(el) {
  return !!(el && el.closest && el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]'));
}

function _types(dt) {
  const out = [];
  if (dt && dt.items) for (const it of Array.from(dt.items)) if (it && it.kind === 'file') out.push(String(it.type || ''));
  return out;
}

/** The drop target under the pointer: { kind, id, label, el } | null. */
function _targetAt(el) {
  const t = el && el.closest ? el.closest('[data-drop-target]') : null;
  if (!t) return null;
  const kind = t.getAttribute('data-drop-target');
  const id = t.getAttribute('data-drop-id') || '';
  if (!kind || (!id && kind !== 'library')) return null;
  let label = t.getAttribute('data-drop-label') || '';
  if (!label) {
    // The Files card says "Drop files on Blue Skies"; its name is the label.
    const words = (t.querySelector('b, span') || t).textContent || '';
    const m = /Drop files on (.+)$/.exec(words.trim());
    label = m ? m[1].trim() : '';
  }
  const card = t.closest('.fc') || t;
  return { kind, id, label, el: card };
}

function _paneRect() {
  const main = document.getElementById('main-content') || document.querySelector('main');
  if (!main) return null;
  const r = main.getBoundingClientRect();
  const pad = 12;
  // Below the toolbar islands: the ring covers the content, not the chrome.
  const bar = document.querySelector('header.tb');
  const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
  const top = Math.max(r.top, barBottom > 0 && barBottom < window.innerHeight / 3 ? barBottom : 0);
  return { left: r.left + pad, top: top + pad, right: Math.max(0, window.innerWidth - r.right) + pad, bottom: Math.max(0, window.innerHeight - r.bottom) + pad };
}

function _reader() {
  return state.collectRole === 'reader';
}

function _showOverlay(dt, target) {
  const host = _host();
  let over = document.getElementById(OVER_ID);
  if (!over) {
    over = document.createElement('div');
    over.id = OVER_ID;
    host.appendChild(over);
  }
  const types = _types(dt);
  const hot = target ? target.el.getBoundingClientRect() : null;
  const key = `${types.join('|')}#${target ? `${target.kind}:${target.id}:${Math.round(hot.top)}:${Math.round(hot.left)}:${Math.round(hot.width)}` : ''}#${canImportCached()}`;
  if (key === _lastKey) return;
  _lastKey = key;
  const vm = dragVM(types, { reader: _reader(), canImport: canImportCached(), historyReady: historyDoorReady(), targetLabel: target ? (target.label || 'this page') : '' });
  _markTarget(target ? target.el : null);
  over.innerHTML = renderDragOverlay(vm, { pane: _paneRect(), hot });
  document.documentElement.classList.add('is-dropping');
}

// F7: the hovered card's own content dims under the ring, so one label reads.
let _marked = null;
function _markTarget(el) {
  if (_marked === el) return;
  if (_marked && _marked.classList) _marked.classList.remove('dp-target-on');
  _marked = el || null;
  if (_marked && _marked.classList) _marked.classList.add('dp-target-on');
}

function _hideOverlay() {
  clearTimeout(_hideTimer);
  _hideTimer = null;
  _lastKey = '';
  const over = document.getElementById(OVER_ID);
  if (over) over.innerHTML = '';
  document.documentElement.classList.remove('is-dropping');
  _markTarget(null);
}

function _onDragOver(e) {
  const files = _hasFiles(e.dataTransfer);
  if (!files && _editable(e.target)) return; // text into a field keeps working
  e.preventDefault();
  if (!files) { if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'; return; }
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  if (state.dropSheet && state.dropSheet.phase) return; // one drop at a time: the sheet is up
  if (canImportCached() === null && e.type === 'dragenter') refreshCanImport().then(() => { _lastKey = ''; });
  _showOverlay(e.dataTransfer, _targetAt(e.target));
  clearTimeout(_hideTimer);
  _hideTimer = setTimeout(_hideOverlay, HIDE_AFTER_MS);
}

function _onDrop(e) {
  const files = _hasFiles(e.dataTransfer);
  if (!files && _editable(e.target)) return;
  e.preventDefault(); // D12: never let the window navigate to a dropped file
  _hideOverlay();
  if (!files) return;
  if (state.dropSheet && state.dropSheet.phase) return;
  const target = _targetAt(e.target);
  const list = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
  if (!list.length) return;
  bindCtx(state);
  startDrop({ files: list, target: target ? { kind: target.kind, id: target.id, label: target.label } : null });
}

function _onKey(e) {
  if (e.key !== 'Escape') return;
  if (!state.dropSheet || !state.dropSheet.phase) return;
  if (document.querySelector('.sa-dd-wrap.sa-dd-open')) return; // the menu closes first
  // A layer on the focus stack above the sheet (a confirm, an open list) owns
  // this Escape (ruling R71).
  if (layerAbove(document.querySelector(`#${HOST_ID} [role="dialog"], #${HOST_ID} [role="alertdialog"]`))) return;
  e.preventDefault();
  e.stopPropagation();
  if (state.dropSheet.phase === 'adding') return; // the add is already running
  // 'staging' closes too (F6): the drop's checking result is discarded on arrival.
  bindCtx(state);
  closeSheet();
}

// Files › Add files sets state.dropSheet = { source: 'pick', paths } and renders.
function _pickHandoff() {
  const s = state.dropSheet;
  if (!s || s.phase || s.started || !Array.isArray(s.paths) || !s.paths.length) return;
  const paths = s.paths;
  const dt = s.dropTarget || null;
  state.dropSheet = null;
  bindCtx(state);
  startDrop({ paths, target: dt ? { ...dt, label: '' } : null });
}

/** Install once (no-op without a DOM: node tests import this module). */
export function installDrop() {
  if (_installed || typeof document === 'undefined' || !document.addEventListener) return false;
  _installed = true;
  bindCtx(state);
  document.addEventListener('dragenter', _onDragOver);
  document.addEventListener('dragover', _onDragOver);
  document.addEventListener('drop', _onDrop);
  document.addEventListener('dragend', _hideOverlay);
  document.addEventListener('keydown', _onKey, true);
  installDialogFocusTrap(`#${HOST_ID} [role="dialog"], #${HOST_ID} [role="alertdialog"]`);
  const ready = () => {
    _host();
    paintSheet();
    try {
      const api = window.api && window.api.v2 && window.api.v2.files;
      if (api && typeof api.onProgress === 'function') api.onProgress(onProgress);
    } catch (_) { /* no progress: the sheet still opens */ }
    try {
      const app = document.getElementById('app') || document.body;
      new MutationObserver(_pickHandoff).observe(app, { childList: true, subtree: true });
    } catch (_) { /* no observer: Add files still opens via openDropSheet */ }
  };
  if (document.body) ready(); else document.addEventListener('DOMContentLoaded', ready, { once: true });
  return true;
}

installDrop();
