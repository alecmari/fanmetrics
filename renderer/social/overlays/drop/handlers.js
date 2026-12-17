// overlays/drop/handlers.js — the drop flow and the sheet's delegated actions
// (1.7 U9). The sheet lives in state.dropSheet and paints into its own host
// (a sibling of #app, see index.js), so opening it never re-renders a route.
//
// Flow: files.pathOf(File) → files:expand → files:stage-all (progress over
// files:progress) → the sheet. Spreadsheets are not staged as files: alone they
// go through the ONE import door (D18: history:inspect first; a known platform
// export hands off to the existing Import-CSV overlay; anything else opens the
// history import, U10); in a mixed drop they become "Check next" rows.
// Add → files:add-all (+ files:attach for a ticked "already here" row) → toast
// with Undo (files:undo-add). Cancel discards every staged row of the drop.
//
// Owner override 2026-10-01: files work on reader Macs too; only the history
// import is writer-only (history:list().canImport).
import { showToast } from '../../core/toast.js';
import { navigateTo } from '../../router/index.js';
import { previewPath } from '../../adapters/import-adapter.js';
import {
  buildRows, rowFromStage, refusalCopy, counts, choiceFor, decodeBelongs, isSpreadsheetPath, baseName, importDoor,
} from '../../adapters/drop-adapter.js';
import { badgeOf } from '../../adapters/files/library-adapter.js';
import { renderSheet } from './sheet.js';

export const HOST_ID = 'sa-drop-host';
const SHEET_ID = 'sa-drop-sheet';

let _ctx = null; // the app state (dispatch hands it to every action)
let _labels = { artists: [], orgName: '', releases: {}, events: {}, byArtist: {} };
let _canImport = null; // history:list().canImport, cached; null = unknown
let _gen = 0; // one number per drop; Cancel while checking bumps it (F6)
let _returnFocus = null; // what had focus before the sheet opened (F9)
let _historyDoor = null; // U10's opener: fn({ path, inspect, queue }) → truthy when it opened

/**
 * U10 registers the history import sheet here. Until something registers (or
 * claims the 'sa:import-history-open' event with preventDefault), a spreadsheet
 * that isn't a platform export gets an honest toast instead of silence (F3).
 */
export function registerHistoryDoor(fn) { _historyDoor = typeof fn === 'function' ? fn : null; return () => { if (_historyDoor === fn) _historyDoor = null; }; }
export function historyDoorReady() { return !!_historyDoor; }

export function bindCtx(ctx) { if (ctx && typeof ctx === 'object') _ctx = ctx; return _ctx; }
export function labels() { return _labels; }
export function canImportCached() { return _canImport; }

function _files() { return (typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.files) || null; }
function _history() { return (typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.history) || null; }

async function _call(ns, fn, payload) {
  const api = ns === 'history' ? _history() : _files();
  if (!api || typeof api[fn] !== 'function') return { ok: false, code: 'E_NOT_READY', error: 'This is not ready yet.' };
  try { return (await api[fn](payload)) || { ok: false, code: 'E_EMPTY', error: 'No answer.' }; } catch (e) {
    return { ok: false, code: 'E_IPC', error: (e && e.message) || 'The app didn’t answer. Try again.' };
  }
}

/** Who can import history here (asks once, then caches). */
export async function refreshCanImport() {
  const r = await _call('history', 'list', {});
  if (r && typeof r.canImport === 'boolean') _canImport = r.canImport;
  return _canImport;
}

// ── paint ────────────────────────────────────────────────────────────────────
export function paintSheet() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById(HOST_ID);
  if (!host) return;
  let slot = document.getElementById(SHEET_ID);
  if (!slot) {
    slot = document.createElement('div');
    slot.id = SHEET_ID;
    host.appendChild(slot);
  }
  const s = _ctx && _ctx.dropSheet;
  const list = slot.querySelector('[data-scroll-preserve="drop-list"]');
  const top = list ? list.scrollTop : 0;
  const hadFocus = slot.contains(document.activeElement) ? _focusKey(document.activeElement) : null;
  const html = s && s.phase ? renderSheet(s, _labels) : '';
  slot.innerHTML = html;
  const nl = slot.querySelector('[data-scroll-preserve="drop-list"]');
  if (nl && top) nl.scrollTop = top;
  if (!html) return;
  const back = hadFocus ? slot.querySelector(hadFocus) : null;
  const target = back || slot.querySelector('.dp-add:not([disabled])') || slot.querySelector('.dp-x') || slot.querySelector('[role="dialog"],[role="alertdialog"]');
  if (target && typeof target.focus === 'function' && !slot.contains(document.activeElement)) {
    try { target.focus({ preventScroll: true }); } catch (_) { /* detached */ }
  }
}

function _focusKey(el) {
  if (!el || !el.getAttribute) return null;
  const a = el.getAttribute('data-action');
  const row = el.getAttribute('data-row');
  if (!a) return null;
  return row ? `[data-action="${CSS.escape(a)}"][data-row="${CSS.escape(row)}"]` : `[data-action="${CSS.escape(a)}"]`;
}

function _set(patch) {
  if (!_ctx) return;
  const wasOpen = !!(_ctx.dropSheet && _ctx.dropSheet.phase);
  if (patch && !wasOpen && typeof document !== 'undefined') {
    const a = document.activeElement;
    _returnFocus = a && a !== document.body && !(a.closest && a.closest(`#${HOST_ID}`)) ? a : null;
  }
  _ctx.dropSheet = patch ? { ...(_ctx.dropSheet || {}), ...patch } : null;
  paintSheet();
  if (!patch && wasOpen) _restoreFocus();
}

function _restoreFocus() {
  const el = _returnFocus;
  _returnFocus = null;
  if (!el || typeof document === 'undefined' || !el.isConnected || typeof el.focus !== 'function') return;
  try { el.focus({ preventScroll: true }); } catch (_) { /* gone */ }
}

function _render() { if (_ctx && typeof _ctx._render === 'function') _ctx._render(); }

// ── labels for the Belongs-to menus ──────────────────────────────────────────
function _artists() {
  const w = _ctx && _ctx.workspace;
  const list = w && Array.isArray(w.artists) ? w.artists : [];
  return list.filter((a) => a && a.id != null).map((a) => ({ id: String(a.id), name: String(a.name || '') }));
}

function _orgName() {
  const w = _ctx && _ctx.workspace;
  return (w && (w.orgName || (w.org && w.org.name) || w.name)) || '';
}

async function _loadLabels(rows) {
  _labels = { ..._labels, artists: _artists(), orgName: _orgName() };
  const accts = [...new Set(rows.filter((r) => r.kind === 'add' && r.accountId).map((r) => r.accountId))].slice(0, 8);
  const api = typeof window !== 'undefined' && window.api && window.api.v2;
  const today = new Date();
  const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const from = day(new Date(today.getTime() - 30 * 864e5));
  const to = day(new Date(today.getTime() + 180 * 864e5));
  await Promise.all(accts.map(async (acct) => {
    if (_labels.byArtist[acct]) return;
    const by = { releases: [], events: [] };
    try {
      const d = api && api.discography && typeof api.discography.load === 'function' ? await api.discography.load(acct) : null;
      for (const r of (d && Array.isArray(d.releases) ? d.releases : []).slice(0, 40)) {
        if (!r || r.id == null) continue;
        _labels.releases[String(r.id)] = { title: String(r.title || r.name || ''), accountId: acct };
        by.releases.push(String(r.id));
      }
    } catch (_) { /* menu shows the artist only */ }
    try {
      const ev = api && api.events && typeof api.events.list === 'function' ? await api.events.list({ from, to, accountIds: [acct], holds: false }) : null;
      for (const e of (ev && Array.isArray(ev.events) ? ev.events : []).slice(0, 30)) {
        const id = e && (e.id || e.eventId);
        if (!id) continue;
        _labels.events[String(id)] = { title: String(e.title || ''), day: e.centralDay || e.startDay || e.day || '', accountId: acct };
        by.events.push(String(id));
      }
    } catch (_) { /* menu shows releases only */ }
    _labels.byArtist[acct] = by;
  }));
  // A guessed release/event of another artist still needs its name.
  for (const r of rows) {
    if (r.eventId && !_labels.events[r.eventId] && api && api.events && typeof api.events.get === 'function') {
      try {
        const e = await api.events.get({ id: r.eventId });
        if (e && e.title) _labels.events[r.eventId] = { title: String(e.title), day: e.centralDay || e.startDay || '', accountId: r.accountId };
      } catch (_) { /* "An event" */ }
    }
  }
  paintSheet();
}

// ── the drop ────────────────────────────────────────────────────────────────
/**
 * Start a drop. files: DOM File objects (a real drop), or paths (Files › Add
 * files, already granted by files:pick). target: { kind, id, label } | null.
 */
export async function startDrop({ files = null, paths = null, target = null } = {}) {
  if (!_ctx) return;
  const api = _files();
  const list = [];
  const noPath = [];
  if (Array.isArray(paths)) for (const p of paths) if (typeof p === 'string' && p) list.push(p);
  if (files) {
    for (const f of Array.from(files)) {
      let p = '';
      try { p = api && typeof api.pathOf === 'function' ? api.pathOf(f) : ''; } catch (_) { p = ''; }
      if (p) list.push(p); else noPath.push(f && f.name ? String(f.name) : '');
    }
  }
  if (!list.length && !noPath.length) return;
  const gen = ++_gen;
  const live = () => gen === _gen && !!(_ctx && _ctx.dropSheet && _ctx.dropSheet.phase);
  const dropTarget = target && target.kind ? (target.kind === 'library' ? { kind: 'library' } : { kind: target.kind, id: String(target.id) }) : null;
  const targetLabel = target && target.label ? String(target.label) : '';
  if (_canImport === null) refreshCanImport();
  // One spreadsheet, alone: the import door, no sheet.
  if (list.length === 1 && !noPath.length && isSpreadsheetPath(list[0])) {
    await openImportDoor(list[0]);
    return;
  }
  _set({ phase: 'staging', source: paths ? 'pick' : 'drop', done: 0, total: list.length, dropTarget, targetLabel, rows: [], filter: '', selectedId: null, banner: null, targetHas: null, started: true });
  const ex = list.length ? await _call('files', 'expand', { paths: list }) : { ok: true, files: [], refused: [] };
  if (!live()) return; // cancelled while checking: nothing was staged yet
  if (!ex || ex.ok === false) { _set({ phase: 'error', error: (ex && ex.error) || 'The drop couldn’t be read.' }); return; }
  const all = Array.isArray(ex.files) ? ex.files : [];
  const sheets = all.filter(isSpreadsheetPath);
  const rest = all.filter((p) => !isSpreadsheetPath(p));
  _set({ total: rest.length || 1 });
  if (_canImport === null && sheets.length) await refreshCanImport();
  const st = rest.length ? await _call('files', 'stageAll', { paths: rest, dropTarget }) : { ok: true, staged: [], refused: [] };
  if (!live()) {
    // F6: cancelled while stage-all ran. Discard what it staged; show nothing.
    await _discard(buildRows({ staged: st && Array.isArray(st.staged) ? st : { staged: [] } }));
    return;
  }
  let banner = null;
  let staged = st;
  if (st && st.code === 'no-space') {
    banner = { needBytes: st.needBytes, freeBytes: st.freeBytes, paths: rest };
    staged = { staged: [], refused: [] };
  } else if (!st || (st.ok === false && !Array.isArray(st.staged))) {
    _set({ phase: 'error', error: (st && st.error) || 'The drop couldn’t be read.' });
    return;
  }
  const rows = buildRows({ expand: ex, staged, spreadsheets: sheets, noPath, canImport: _canImport, dropTarget, artists: _artists() });
  _set({ phase: 'ready', rows, banner, total: rest.length });
  _loadLabels(rows);
  if (dropTarget && targetLabel && (dropTarget.kind === 'release' || dropTarget.kind === 'event')) _loadTargetHas(dropTarget);
}

async function _loadTargetHas(t) {
  const r = await _call('files', 'card', { owner: t.kind, id: t.id });
  const items = r && Array.isArray(r.items) ? r.items : null;
  if (!items || !_ctx || !_ctx.dropSheet) return;
  _set({ targetHas: items.map((i) => ({ name: String(i.displayName || ''), badge: badgeOf(i.displayName, i.mime) })) });
}

/** files:progress (main → renderer) while stage-all runs. */
export function onProgress(msg) {
  const s = _ctx && _ctx.dropSheet;
  if (!s || s.phase !== 'staging' || !msg) return;
  const done = Number(msg.done);
  const total = Number(msg.total);
  if (Number.isFinite(done) && Number.isFinite(total)) _set({ done, total });
}

// ── D18: one import door ────────────────────────────────────────────────────
export async function openImportDoor(path, { queue = [] } = {}) {
  if (!_ctx) return { door: 'none' };
  const can = _canImport === null ? await refreshCanImport() : _canImport;
  if (can === false) {
    showToast('info', 'History is imported on the sending Mac');
    return { door: 'reader' };
  }
  const inspect = await _call('history', 'inspect', { path });
  let csvPreview = null;
  if (_ctx.activeArtistId && /\.csv$/i.test(path)) {
    try { csvPreview = await previewPath(_ctx.activeArtistId, path, null); } catch (_) { csvPreview = null; }
  }
  const d = importDoor({ inspect, csvPreview, canImport: can });
  if (d.door === 'platform') {
    const name = baseName(path);
    const detected = { serviceLabel: csvPreview.serviceLabel, formatLabel: csvPreview.formatLabel, dateRange: csvPreview.dateRange, alreadyImported: !!csvPreview.alreadyImported };
    const imp = _ctx.importState || {};
    _ctx.importState = { ...imp, open: true, busy: false, error: null, service: csvPreview.serviceId || imp.service, files: [{ name, path, service: csvPreview.serviceId, detected, preview: csvPreview, status: 'previewed', error: null }] };
    _render();
  } else if (d.door === 'history') {
    // U10's import sheet opens off state.importHistory, its registered door,
    // or by claiming this (cancelable) event. Nobody home: say so (F3).
    _ctx.importHistory = { path, inspect, queue: queue.slice(), openedAt: Date.now() };
    let opened = false;
    if (_historyDoor) { try { opened = !!(await _historyDoor({ path, inspect, queue: queue.slice() })); } catch (_) { opened = false; } }
    if (!opened) {
      try {
        const ev = new CustomEvent('sa:import-history-open', { detail: { path, queue: queue.slice() }, cancelable: true });
        opened = !window.dispatchEvent(ev);
      } catch (_) { /* no DOM */ }
    }
    if (!opened) {
      _ctx.importHistory = null;
      const n = 1 + queue.length;
      showToast('info', n === 1 ? `${baseName(path)} can’t be imported in this build yet` : `${n} spreadsheets can’t be imported in this build yet`);
      d.door = 'unavailable';
    }
    _render();
  } else if (d.door === 'error') {
    showToast('error', d.error);
  }
  return d;
}

/**
 * Every ticked spreadsheet of a drop (F5): platform exports share the one
 * Import-CSV overlay (its file list takes several); the others go to the
 * history import as one opener plus a queue.
 */
export async function openImportDoors(paths) {
  const list = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p);
  if (!list.length) return [];
  if (list.length === 1) return [await openImportDoor(list[0])];
  const can = _canImport === null ? await refreshCanImport() : _canImport;
  if (can === false) { showToast('info', 'History is imported on the sending Mac'); return list.map(() => ({ door: 'reader' })); }
  const platform = [];
  const history = [];
  const out = [];
  for (const p of list) {
    let csvPreview = null;
    if (_ctx.activeArtistId && /\.csv$/i.test(p)) { try { csvPreview = await previewPath(_ctx.activeArtistId, p, null); } catch (_) { csvPreview = null; } }
    const d = importDoor({ inspect: { ok: true }, csvPreview, canImport: can });
    if (d.door === 'platform') platform.push({ p, csvPreview }); else history.push(p);
    out.push(d);
  }
  if (platform.length) {
    const imp = _ctx.importState || {};
    const first = platform[0].csvPreview;
    _ctx.importState = { ...imp, open: true, busy: false, error: null, service: first.serviceId || imp.service,
      files: platform.map(({ p, csvPreview: c }) => ({ name: baseName(p), path: p, service: c.serviceId, detected: { serviceLabel: c.serviceLabel, formatLabel: c.formatLabel, dateRange: c.dateRange, alreadyImported: !!c.alreadyImported }, preview: c, status: 'previewed', error: null })) };
    _render();
  }
  if (history.length) {
    // The platform overlay is up: the history import waits behind it in the queue.
    if (!platform.length) await openImportDoor(history[0], { queue: history.slice(1) });
    else if (_historyDoor) _ctx.importHistory = { path: history[0], inspect: null, queue: history.slice(1), openedAt: Date.now(), pending: true };
    else showToast('info', history.length === 1 ? `${baseName(history[0])} can’t be imported in this build yet` : `${history.length} spreadsheets can’t be imported in this build yet`);
  }
  return out;
}

// ── helpers for actions ─────────────────────────────────────────────────────
function _sheet() { return _ctx && _ctx.dropSheet && _ctx.dropSheet.phase ? _ctx.dropSheet : null; }
function _rowOf(target) {
  const s = _sheet();
  const id = target && target.dataset ? target.dataset.row : '';
  return s && id ? s.rows.find((r) => r.id === id) || null : null;
}
function _replaceRow(id, next) {
  const s = _sheet();
  if (!s) return;
  const rows = s.rows.map((r) => (r.id === id ? next : r));
  rows.junk = s.rows.junk;
  rows.junkNames = s.rows.junkNames;
  _set({ rows });
}
function _patchRow(id, patch) {
  const s = _sheet();
  if (!s) return;
  const rows = s.rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
  rows.junk = s.rows.junk;
  rows.junkNames = s.rows.junkNames;
  _set({ rows });
}
const _isClick = (t) => !t || t === 'click';
const _isChange = (t) => t === 'change' || t === 'input';
const _value = (target) => (target && 'value' in target ? String(target.value) : '');

async function _discard(rows) {
  for (const r of rows) if (r.kind === 'add' && r.queueId) await _call('files', 'discard', { queueId: r.queueId });
}

function _withBelongs(r, value) {
  const b = decodeBelongs(value);
  const next = { ...r, ...b };
  if (r.status === 'no-artist' && (b.accountId || b.ownerScope === 'org')) { next.status = null; next.statusLabel = ''; next.statusTip = ''; next.ticked = true; }
  return next;
}

async function _restage(row, { contractOk = false } = {}) {
  const s = _sheet();
  if (!s || !row.path) return;
  _patchRow(row.id, { line: contractOk ? 'Adding…' : 'Trying again…', fix: null });
  const r = await _call('files', 'stage', { path: row.path, dropTarget: s.dropTarget, ...(contractOk ? { contractOk: true } : {}) });
  if (r && r.ok && r.queueId && s.rows.some((x) => x.id !== row.id && x.queueId === String(r.queueId))) {
    // The same bytes are already a row of this drop: that row stands for it.
    const rows = s.rows.filter((x) => x.id !== row.id);
    rows.junk = s.rows.junk;
    rows.junkNames = s.rows.junkNames;
    _set({ rows });
    return;
  }
  if (r && r.ok && r.queueId) {
    const next = rowFromStage({ ...r, path: row.path }, { path: row.path, dropTarget: s.dropTarget, artists: _artists() });
    if (contractOk) {
      // F4: the button promised adding, so the row comes back ticked. With no
      // artist it lands in Needs attention, as its ⓘ says.
      next.ticked = true;
      next.note = 'Will be added';
    }
    _replaceRow(row.id, next);
    _loadLabels([next]);
    return;
  }
  const copy = refusalCopy(r && r.code, r && (r.reason || r.error));
  _replaceRow(row.id, { ...row, code: r && r.code, line: copy.line, icon: copy.icon, tone: copy.tone, tip: copy.tip, fix: copy.fix && row.path ? copy.fix : null });
}

async function _undoAll(tokens) {
  let ok = 0;
  for (const t of tokens) {
    const r = await _call('files', 'undoAdd', { undo: t });
    if (r && r.ok) ok += 1;
  }
  if (ok) showToast('info', ok === 1 ? 'Removed 1 file' : `Removed ${ok} files`);
  else showToast('warn', 'Undo is no longer available.');
  _render();
}

export function closeSheet() {
  const s = _sheet();
  if (!s) { if (_ctx) _ctx.dropSheet = null; paintSheet(); return; }
  _set(null);
  _discard(s.rows || []);
}

export const actions = Object.freeze({
  'drop-tick': (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const r = _rowOf(target);
    if (!r || r.kind === 'no') return;
    _patchRow(r.id, { ticked: !r.ticked });
  },
  'drop-select': (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const r = _rowOf(target);
    if (r) _set({ selectedId: r.id });
  },
  'drop-filter': (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const f = target.dataset.filter || '';
    const s = _sheet();
    if (!s) return;
    _set({ filter: s.filter === f ? '' : f });
  },
  'drop-set-type': (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isChange(t)) return;
    const r = _rowOf(target);
    const v = _value(target);
    if (r && v) _patchRow(r.id, { type: v });
  },
  'drop-set-belongs': (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isChange(t)) return;
    const r = _rowOf(target);
    if (!r) return;
    const next = _withBelongs(r, _value(target));
    _replaceRow(r.id, next);
    if (next.accountId) _loadLabels([next]);
  },
  'drop-bulk-artist': (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isChange(t)) return;
    const v = _value(target);
    const s = _sheet();
    if (!s || !v) return;
    const rows = s.rows.map((r) => (r.kind === 'add' && r.ticked && r.status !== 'already' ? _withBelongs(r, v) : r));
    rows.junk = s.rows.junk;
    rows.junkNames = s.rows.junkNames;
    _set({ rows });
    _loadLabels(rows);
  },
  'drop-add-anyway': async (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const r = _rowOf(target);
    if (r && r.kind === 'no' && r.code === 'contract-suspected') await _restage(r, { contractOk: true });
  },
  'drop-retry': async (target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const r = _rowOf(target);
    if (r && r.kind === 'no') await _restage(r);
  },
  'drop-retry-all': async (_target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const s = _sheet();
    if (!s || !s.banner) return;
    const paths = Array.isArray(s.banner.paths) ? s.banner.paths : [];
    if (paths.length) {
      _set(null);
      await startDrop({ paths, target: s.dropTarget ? { ...s.dropTarget, label: s.targetLabel } : null });
    } else {
      _set({ banner: null });
      await actions['drop-add-all'](null, ctx, 'click');
    }
  },
  'drop-open-storage': (_target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    // Storage lives on Settings › Data & backups.
    ctx.settingsSection = 'data';
    navigateTo(ctx, 'settings', { rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : _render()) });
  },
  'drop-cancel': (_target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    closeSheet();
  },
  'drop-add-all': async (_target, ctx, t) => {
    bindCtx(ctx);
    if (!_isClick(t)) return;
    const s = _sheet();
    if (!s || s.phase !== 'ready') return;
    const rows = s.rows;
    const single = rows.length === 1 && rows[0].kind === 'add';
    const picked = rows.filter((r) => r.kind === 'add' && (r.ticked || single));
    const dupes = picked.filter((r) => r.status === 'already');
    const adds = picked.filter((r) => r.status !== 'already');
    const csv = rows.filter((r) => r.kind === 'csv' && r.ticked);
    const skipped = rows.filter((r) => r.kind === 'add' && !picked.includes(r));
    _set({ phase: 'adding' });
    const tokens = [];
    const failed = [];
    let added = 0;
    if (adds.length) {
      const choices = {};
      for (const r of adds) choices[r.queueId] = choiceFor(r);
      const res = await _call('files', 'addAll', { ids: adds.map((r) => r.queueId), choices });
      if (res && res.code === 'no-space') {
        _set({ phase: 'ready', banner: { needBytes: res.needBytes, freeBytes: res.freeBytes, addedCount: 0, paths: [] } });
        return;
      }
      for (const a of (res && Array.isArray(res.added) ? res.added : [])) {
        added += 1;
        if (a && a.undo) tokens.push(a.undo);
      }
      for (const f of (res && Array.isArray(res.failed) ? res.failed : [])) failed.push(f);
      if (res && res.ok === false && !Array.isArray(res.added)) failed.push(...adds.map((r) => ({ queueId: r.queueId, code: res.code, reason: res.error })));
    }
    // "Already here", ticked: file the library copy under the chosen place; drop the staged twin.
    for (const r of dupes) {
      const c = choiceFor(r);
      const res = await _call('files', 'attach', { id: r.existing[0].id, ...(c.accountId ? { accountId: c.accountId } : {}), ...(c.releaseId ? { releaseId: c.releaseId } : {}), ...(c.eventId ? { eventId: c.eventId } : {}) });
      if (res && res.ok !== false) { added += 1; await _call('files', 'discard', { queueId: r.queueId }); } else failed.push({ queueId: r.queueId, code: res && res.code, reason: res && res.error });
    }
    if (failed.length) {
      // F5: the failed rows and every unticked staged row stay, so Add or
      // Cancel still settles each one; the spreadsheets wait for that too.
      const keep = rows.filter((r) => failed.some((f) => f.queueId === r.queueId) || skipped.includes(r) || r.kind === 'csv').map((r) => {
        const f = failed.find((x) => x.queueId === r.queueId);
        return f ? { ...r, status: 'failed', statusLabel: 'Not added', statusTip: (f && f.reason) || 'That couldn’t be saved.', ticked: true } : r;
      });
      keep.junk = 0;
      _set({ phase: 'ready', rows: keep, filter: '' });
    } else {
      _ctx.dropSheet = null;
      paintSheet();
      await _discard(skipped);
    }
    if (added) {
      showToast('success', added === 1 ? 'Added 1 file' : `Added ${added} files`, tokens.length ? { action: { label: 'Undo', onClick: () => _undoAll(tokens) }, duration: 8000 } : {});
      _render();
    }
    if (!failed.length && csv.length) await openImportDoors(csv.map((r) => r.path));
  },
});

// Exposed for tests.
export const _test = { counts, _withBelongs };
