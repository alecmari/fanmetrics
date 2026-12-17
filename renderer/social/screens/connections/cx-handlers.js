// screens/connections/cx-handlers.js — Connections 1.6: the route loader and
// its delegated actions (DESIGN-1.6 §5.8, §3.2, §7; optimize-16 w2a1, unit
// 2.9, 2026-09-25).
//
// Actions (route-scoped under 'connections', so the generic words never
// shadow another screen):
//   cx:seg        an artist segment (data-plate q | map | hist)
//   cx:cell       open / close one coverage cell's popover
//   cx:fix        "Open the step that fixes this": opens that queue item's steps
//   cx:walk       show / hide one queue item's steps
//   cx:fold       the "up to date" fold
//   cx:runs       Run history: recent ⇄ all runs
//   cx:more       the legend's "More states"
//   cx:retry      re-read one plate (data-plate)
//   cx:done-close dismiss the Next capture card
//   cx:tile       open / close one platform tile's detail sheet (2026-09-27)
//   cx:tile-close close the detail sheet
//   cx:pane       the Coverage by week / Run history panes ('' = back)
//   cx:signhist   the Sign-ins history disclosure
//   cx:site-dismiss  Dismiss one open site change (window.api.v2.health.ackEvents)
//   cx:site-copy     Copy report: plain-text summary to the clipboard
//   cx:drift-close   close the capture-close "site changed" line
//   cx:scope      a capture platform's sign-in scope, shared | artist (moved
//                 from screens/data/sync/handlers.js 'capture-scope-toggle',
//                 same optimistic-revision settings patch)
//   capture       UNCHANGED: the existing handler (screens/connections/
//                 handlers.js boardActions.capture) opens the capture window
//                 for one platform and artist. Nothing about the capture
//                 flow, its requests or its steps changes here.
//
// Keyboard (§7): the map is a role=grid with a roving tabindex. Arrow keys
// move between the visible squares, Home/End jump along a row, Return or
// Space opens a square (it is a button), Esc closes the popover and returns
// focus to its square. One document listener, installed once, acting only
// inside the map or while a popover is open.
//
// Capture completed (§3.2): when the capture window reports an import, the
// queue row fades out, the queue and map are re-read, and a "Next capture"
// card names what to capture next. Push only (the existing capture status
// channel); nothing polls.
import { loadCollectionVM, artistsOf, dataOf, MAX_WEEKS, siteChangesView, siteChangeReport, siteChangeForRun } from '../../adapters/collection-adapter.js';
import { boardActions } from './handlers.js';
import { showToast } from '../../core/toast.js';

let _lastState = null;

// w2a1i (2026-09-25, §5.8 "Every passport dot deep-links here"): the About
// card's "Coverage map" door (components/about-card.js) announces its row as
// a window event just before it opens Connections; the screen's render takes
// it once (takePendingConnFocus) and loadConnections16 scrolls to it.
let _pendingFocus = null;
function _normFocus(d) {
  if (!d || typeof d !== 'object') return null;
  const s = (v) => (typeof v === 'string' && v ? v : null);
  const f = { accountId: s(d.accountId), connectionKey: s(d.connectionKey), rowKey: s(d.rowKey) };
  return f.rowKey || f.connectionKey ? f : null;
}
if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
  window.addEventListener('sa:conn-focus', (ev) => { _pendingFocus = _normFocus(ev && ev.detail); });
}
/** The coverage-door focus waiting for the next Connections render (taken once). */
export function takePendingConnFocus() {
  const f = _pendingFocus;
  _pendingFocus = null;
  return f;
}
let _keysInstalled = false;
let _captureSub = false;
let _seenImports = new Set();

function _render(ctx) {
  if (ctx && typeof ctx._render === 'function') return ctx._render();
  if (ctx && typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return undefined;
}

/** Re-read the status plate only and merge it (after a dismiss / a capture close). */
async function _refreshStatus(ctx) {
  try {
    const next = await loadCollectionVM({ weeks: MAX_WEEKS, only: ['status'] });
    const vm = ctx.connVM || { plates: {}, weeks: MAX_WEEKS, loadedAt: Date.now() };
    ctx.connVM = { ...vm, plates: { ...vm.plates, ...next.plates }, loadedAt: next.loadedAt };
  } catch (_) { /* the next visit re-reads */ }
}

function _after(fn) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { fn(); } catch (_) { /* focus is best-effort */ } });
  else if (typeof setTimeout === 'function') setTimeout(() => { try { fn(); } catch (_) { /* focus is best-effort */ } }, 0);
}

function _cssEsc(s) {
  const v = String(s == null ? '' : s);
  return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&');
}

function _focusCell(row, week) {
  if (typeof document === 'undefined') return;
  const el = document.querySelector(`.cx-map .cx-c[data-row="${_cssEsc(row)}"][data-week="${_cssEsc(week)}"]`);
  if (el) {
    for (const b of document.querySelectorAll('.cx-map .cx-c[tabindex="0"]')) b.setAttribute('tabindex', '-1');
    el.setAttribute('tabindex', '0');
    el.focus({ preventScroll: false });
  }
}

function _closeTile(ctx) {
  const sel = ctx.connTile;
  ctx.connTile = null;
  _render(ctx);
  if (sel) _after(() => {
    if (typeof document === 'undefined') return;
    const b = document.querySelector(`.cx-tile__main[data-key="${_cssEsc(sel.key)}"][data-account-id="${_cssEsc(sel.accountId)}"]`);
    if (b) b.focus({ preventScroll: true });
  });
}

/** settings.captureSessionScopes, or {} when unavailable (read-only). */
async function _loadScopes() {
  try {
    const api = typeof window !== 'undefined' && window ? window.api : null;
    if (!api || !api.settings || typeof api.settings.load !== 'function') return {};
    const s = await api.settings.load();
    const m = s && s.captureSessionScopes;
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  } catch (_) {
    return {};
  }
}

export const cxActions = {
  'cx:seg': (target, ctx) => {
    const ds = (target && target.dataset) || {};
    const id = ds.id ? String(ds.id) : null;
    if (!id) return;
    if (ds.plate === 'q') { ctx.connSeg = id; ctx.connWalk = null; }
    else if (ds.plate === 'map') { ctx.connMapArtist = id; ctx.connCell = null; }
    else if (ds.plate === 'hist') ctx.connHistSeg = id;
    else return;
    _render(ctx);
  },

  'cx:cell': (target, ctx) => {
    const ds = (target && target.dataset) || {};
    if (!ds.row || !ds.week) return;
    const same = ctx.connCell && ctx.connCell.row === ds.row && ctx.connCell.week === ds.week;
    ctx.connCell = same ? null : { row: String(ds.row), week: String(ds.week) };
    _render(ctx);
    _after(() => _focusCell(ds.row, ds.week));
  },

  'cx:fix': (target, ctx) => {
    const ds = (target && target.dataset) || {};
    if (!ds.key) return;
    ctx.connCell = null;
    // The steps live in This week, on the main page.
    ctx.connPane = null;
    ctx.connWalk = String(ds.key);
    // The item must be in view: a segment that hides its artist resets to all.
    ctx.connSeg = 'all';
    _render(ctx);
    _after(() => {
      if (typeof document === 'undefined') return;
      const btn = document.querySelector(`.cx-item[data-key="${_cssEsc(ds.key)}"] .cx-disc`);
      if (btn) { btn.scrollIntoView({ block: 'center' }); btn.focus({ preventScroll: true }); }
    });
  },

  'cx:walk': (target, ctx) => {
    const key = target && target.dataset && target.dataset.key;
    if (!key) return;
    ctx.connWalk = ctx.connWalk === key ? null : String(key);
    _render(ctx);
    _after(() => {
      if (typeof document === 'undefined') return;
      const btn = document.querySelector(`.cx-item[data-key="${_cssEsc(key)}"] .cx-disc`);
      if (btn) btn.focus({ preventScroll: true });
    });
  },

  'cx:fold': (_t, ctx) => { ctx.connFoldOpen = !ctx.connFoldOpen; _render(ctx); },
  'cx:runs': (_t, ctx) => { ctx.connRunsAll = !ctx.connRunsAll; _render(ctx); },
  'cx:more': (_t, ctx) => { ctx.connMoreStates = !ctx.connMoreStates; _render(ctx); },
  'cx:done-close': (_t, ctx) => { ctx.connDone = null; _render(ctx); },
  'cx:tile': (target, ctx) => {
    const ds = (target && target.dataset) || {};
    if (!ds.key || !ds.accountId) return;
    const same = ctx.connTile && ctx.connTile.key === ds.key && ctx.connTile.accountId === ds.accountId;
    ctx.connTile = same ? null : { key: String(ds.key), accountId: String(ds.accountId) };
    _render(ctx);
    if (!same) _after(() => { if (typeof document === 'undefined') return; const x = document.querySelector('.cx-sheet__x'); if (x) x.focus({ preventScroll: true }); });
  },
  'cx:tile-close': (_t, ctx) => { _closeTile(ctx); },
  'cx:pane': (target, ctx) => {
    const ds = (target && target.dataset) || {};
    const pane = ds.pane === 'coverage' || ds.pane === 'history' ? ds.pane : null;
    ctx.connPane = pane;
    ctx.connTile = null;
    ctx.connCell = null;
    if (pane === 'coverage' && ds.accountId) ctx.connMapArtist = String(ds.accountId);
    _render(ctx);
    _after(() => { if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') { const m = typeof document !== 'undefined' && document.querySelector('.cx16'); if (m && m.scrollIntoView) m.scrollIntoView({ block: 'start' }); } });
  },
  'cx:signhist': (_t, ctx) => { ctx.connSignHist = !ctx.connSignHist; _render(ctx); },
  'cx:drift-close': (_t, ctx) => { ctx.connDrift = null; _render(ctx); },
  // Dismiss an open site change through the existing health-event acknowledge.
  'cx:site-dismiss': async (target, ctx) => {
    const id = target && target.dataset && target.dataset.id;
    if (!id) return;
    const api = typeof window !== 'undefined' && window ? window.api : null;
    const ack = api && api.v2 && api.v2.health && api.v2.health.ackEvents;
    if (typeof ack !== 'function') { showToast('warn', 'Could not dismiss this change.'); return; }
    let res = null;
    try { res = await ack({ ids: [String(id)] }); } catch (_) { res = { error: 'failed' }; }
    if (!res || res.error || res.ok === false) { showToast('warn', 'Could not dismiss this change.'); return; }
    await _refreshStatus(ctx);
    _render(ctx);
  },
  // Copy report: platform, when, findings and app version, as plain text.
  'cx:site-copy': async (target, ctx) => {
    const id = target && target.dataset && target.dataset.id;
    const row = id ? siteChangesView(dataOf(ctx.connVM, 'status')).rows.find((r) => r.id === id) : null;
    if (!row) return;
    const text = siteChangeReport(row, { appVersion: ctx.appVersion || null });
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    try {
      if (!nav || !nav.clipboard || typeof nav.clipboard.writeText !== 'function') throw new Error('no clipboard');
      await nav.clipboard.writeText(text);
      showToast('success', 'Report copied');
    } catch (_) {
      showToast('warn', 'Could not copy the report.');
    }
  },
  // Moved from screens/data/sync/handlers.js 'capture-scope-toggle' (2026-09-27;
  // nothing drew it there). Reads data-platform, data-scope (the scope to SET)
  // and data-account-id (the sheet's artist; falls back to the active one).
  // Patches settings.captureSessionScopes["<accountId>:<platform>"] with the
  // current revision (optimistic concurrency); 'shared' is the default, so it
  // is stored by deleting the key.
  'cx:scope': async (target, ctx) => {
    const ds = (target && target.dataset) || {};
    const platform = ds.platform || null;
    const nextScope = ds.scope || null;
    const accountId = ds.accountId || ctx.activeArtistId || null;
    if (!platform || !accountId) return;
    if (nextScope !== 'shared' && nextScope !== 'artist') return;
    const api = typeof window !== 'undefined' && window ? window.api : null;
    if (!api || !api.settings || typeof api.settings.load !== 'function' || typeof api.settings.patch !== 'function') {
      showToast('error', 'Settings API not available.');
      _render(ctx);
      return;
    }
    try {
      const settings = await api.settings.load();
      const currentRev = typeof settings._revision === 'number' ? settings._revision : undefined;
      const existing = (settings.captureSessionScopes && typeof settings.captureSessionScopes === 'object')
        ? settings.captureSessionScopes
        : {};
      const scopeKey = `${accountId}:${platform}`;
      const updated = { ...existing };
      if (nextScope === 'shared') delete updated[scopeKey];
      else updated[scopeKey] = nextScope;
      const result = await api.settings.patch({ captureSessionScopes: updated }, currentRev);
      if (result && result.success === false) {
        showToast('error', `Could not save the sign-in choice: ${result.error || 'unknown error'}`);
      } else {
        ctx.connScopes = updated;
      }
    } catch (err) {
      showToast('error', `Could not save the sign-in choice: ${(err && err.message) || err}`);
    }
    _render(ctx);
  },

  'cx:retry': async (target, ctx) => {
    const plate = target && target.dataset && target.dataset.plate;
    if (!plate) return;
    const next = await loadCollectionVM({ weeks: MAX_WEEKS, only: [plate] });
    const vm = ctx.connVM || { plates: {}, weeks: MAX_WEEKS, loadedAt: Date.now() };
    ctx.connVM = { ...vm, plates: { ...vm.plates, ...next.plates }, loadedAt: next.loadedAt };
    _render(ctx);
  },

  // UNCHANGED capture behaviour (screens/connections/handlers.js).
  capture: boardActions.capture,
};

// ── keyboard ────────────────────────────────────────────────────────────────

function _visibleCells(row) {
  return [...row.querySelectorAll('.cx-c')].filter((b) => b.offsetParent !== null);
}

function _onKey(ev) {
  const st = _lastState;
  if (!st || st.route !== 'connections') return;
  const t = ev.target;
  if (ev.key === 'Escape' && st.connTile && !st.connCell) {
    ev.preventDefault();
    _closeTile(st);
    return;
  }
  if (ev.key === 'Escape' && st.connCell) {
    const { row, week } = st.connCell;
    st.connCell = null;
    ev.preventDefault();
    _render(st);
    _after(() => _focusCell(row, week));
    return;
  }
  if (!t || !t.classList || !t.classList.contains('cx-c') || !t.closest('.cx-map')) return;
  const rowEl = t.closest('.cx-mr');
  if (!rowEl) return;
  const cells = _visibleCells(rowEl);
  const i = cells.indexOf(t);
  let dest = null;
  if (ev.key === 'ArrowRight') dest = cells[Math.min(cells.length - 1, i + 1)];
  else if (ev.key === 'ArrowLeft') dest = cells[Math.max(0, i - 1)];
  else if (ev.key === 'Home') dest = cells[0];
  else if (ev.key === 'End') dest = cells[cells.length - 1];
  else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    const rows = [...t.closest('.cx-map').querySelectorAll('.cx-mr[data-row]')];
    const r = rows.indexOf(rowEl) + (ev.key === 'ArrowDown' ? 1 : -1);
    if (r >= 0 && r < rows.length) {
      const other = _visibleCells(rows[r]);
      // Same week column, counted from this week (the right edge).
      const back = cells.length - 1 - i;
      dest = other[Math.max(0, other.length - 1 - back)] || null;
    }
  }
  if (!dest || dest === t) { if (dest === t) ev.preventDefault(); return; }
  ev.preventDefault();
  t.setAttribute('tabindex', '-1');
  dest.setAttribute('tabindex', '0');
  dest.focus();
}

export function installConnectionsKeys(doc = (typeof document !== 'undefined' ? document : null)) {
  if (_keysInstalled || !doc || typeof doc.addEventListener !== 'function') return false;
  doc.addEventListener('keydown', _onKey);
  _keysInstalled = true;
  return true;
}

// ── capture completed ───────────────────────────────────────────────────────

function _importKey(s) {
  return [s.platform, s.targetArtist, s.startedAt, s.importResult && (s.importResult.runId || s.importResult.imported)].join('|');
}

let _seenDrift = new Set();

// The run that just closed recorded capture-drift findings: one plain line.
async function _onCaptureClosed(status, state) {
  if (state.route !== 'connections' || _seenDrift.has(status.runId)) return false;
  _seenDrift.add(status.runId);
  await _refreshStatus(state);
  const hit = siteChangeForRun(dataOf(state.connVM, 'status'), status.runId);
  if (!hit) return false;
  state.connDrift = { line: hit.message, platformKey: hit.platformKey, label: hit.label, runId: hit.runId };
  _render(state);
  return true;
}

export function onCaptureStatus(status, state = _lastState) {
  if (!status || !state) return false;
  if (status.state === 'closed' && status.runId) { _onCaptureClosed(status, state).catch(() => {}); return true; }
  const imported = status.state === 'imported' && status.importResult && status.importResult.ok !== false;
  if (!imported) return false;
  const key = _importKey(status);
  if (_seenImports.has(key)) return false;
  _seenImports.add(key);
  if (state.route !== 'connections') return false;
  const artists = artistsOf(state.connVM);
  const artist = artists.find((a) => a.name === status.targetArtist) || null;
  const q = dataOf(state.connVM, 'queue');
  const item = q && Array.isArray(q.items)
    ? q.items.find((it) => it.step && it.step.platform === status.platform && (!artist || (it.artists || []).some((a) => a.accountId === artist.accountId)))
    : null;
  state.connLeaving = item ? item.key : null;
  _render(state);
  const reload = async () => {
    const vm = await loadCollectionVM({ weeks: MAX_WEEKS });
    state.connVM = vm;
    state.connLeaving = null;
    state.connFresh = true;
    state.connDone = {
      platform: status.platform || null,
      label: status.platformLabel || null,
      artist: status.targetArtist || null,
      at: new Date().toISOString(),
    };
    _render(state);
  };
  if (typeof setTimeout === 'function') setTimeout(reload, state.connLeaving ? 320 : 0);
  else reload();
  return true;
}

function _subscribeCapture() {
  if (_captureSub || typeof window === 'undefined') return;
  const cap = window.api && window.api.capture;
  if (!cap || typeof cap.onStatus !== 'function') return;
  try {
    cap.onStatus((s) => { try { onCaptureStatus(s); } catch (_) { /* never break the capture window */ } });
    _captureSub = true;
  } catch (_) { /* no subscription: the next visit re-reads */ }
}

// ── the loader ──────────────────────────────────────────────────────────────

/**
 * loadConnections16(state) — reads the five channels (every live artist in one
 * pass; the segments filter locally). A slow read that lands after the route
 * or the artist changed is dropped, never drawn over the newer screen.
 */
export async function loadConnections16(state) {
  _lastState = state;
  installConnectionsKeys();
  _subscribeCapture();
  const route = state.route;
  const artist = state.activeArtistId || null;
  let vm;
  let scopes = {};
  try {
    [vm, scopes] = await Promise.all([loadCollectionVM({ weeks: MAX_WEEKS }), _loadScopes()]);
  } catch (_err) {
    vm = null;
  }
  if (state.route !== route || (state.activeArtistId || null) !== artist) return;
  state.connVM = vm || { plates: {}, weeks: MAX_WEEKS, loadedAt: Date.now() };
  state.connScopes = scopes || {};
  // A deep link from a passport's "Coverage map" door: scroll to its row with
  // this week focused, then forget it.
  const focus = state.connFocus;
  if (focus && typeof setTimeout === 'function') {
    setTimeout(() => {
      if (typeof document === 'undefined') return;
      const row = document.querySelector('.cx-map .cx-mr.is-focus');
      if (row) {
        row.scrollIntoView({ block: 'center' });
        const cells = _visibleCells(row);
        const last = cells[cells.length - 1];
        if (last) { last.setAttribute('tabindex', '0'); last.focus({ preventScroll: true }); }
      }
      state.connFocus = null;
    }, 60);
  }
}

/** Test seam: forget the one-time installs. */
export function _resetConnections16() {
  _lastState = null;
  _keysInstalled = false;
  _captureSub = false;
  _seenImports = new Set();
  _seenDrift = new Set();
}
