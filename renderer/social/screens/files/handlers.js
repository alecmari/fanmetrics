// screens/files/handlers.js — the Files route loader and delegated actions (1.7 U8).
//
// ctx === state (the shared app state app.js passes to every action).
// State this screen owns:
//   filesScope 'artist'|'all'  filesView (rail id, 'col:<id>', 'rel:<id>', 'evt:<id>')
//   filesQuery  filesChip  filesZoom 0|1|2  filesSelectedId  filesData (the last read)
//   filesViewBeforeSearch (the rail view a search started from)  filesSearchIn 'all'|'col'
//   filesScopeBefore (the scope a search or Recently deleted widened from)
//
// Every write goes through the v2 files bridge (main runs it on the engine's
// queue): a Needs-attention fix is files:correct (never updateItem), restore /
// delete / purge-now / attach are their own channels. After a write the page
// re-reads and every Files card is invalidated. Owner override 2026-10-01:
// all of this works on reader Macs (files stay on each Mac); nothing here is
// in OWNER_DATA_WRITE_ACTIONS.
import { showToast, confirmModal } from '../../core/toast.js';
import { navigateTo } from '../../router/index.js';
import {
  CHIPS, RAIL_VIEWS, scopeArgs, callFiles, callHistoryList, fileVM, widenAttention,
} from '../../adapters/files/library-adapter.js';
import { loadThumbs, invalidateCards, setSlotPick, slotPick, setSelectedFile } from '../../adapters/files/card-adapter.js';

// The two-step confirm (a test swaps it; the page always uses confirmModal).
let _confirm = confirmModal;
export function __setConfirmForTest(fn) { _confirm = typeof fn === 'function' ? fn : confirmModal; }

const LIB_IMAGES = 24;
const LIB_DOCS = 8;
const LIST_MAX = 200;

function _repaint(ctx) { return typeof ctx._render === 'function' ? ctx._render() : undefined; }
function _reload(ctx) { return typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : load(ctx).then(() => _repaint(ctx)); }
const _isClick = (t) => !t || t === 'click';

// Search and Recently deleted open widened to All artists (as drawn), so a
// no-artist file the attention strip offers can also be found by name. The
// switcher scope comes back when the query is cleared or the view is left;
// picking a scope by hand while widened keeps that choice.
export function widenScope(ctx) {
  if (ctx.filesScopeBefore == null) ctx.filesScopeBefore = ctx.filesScope || 'artist';
  ctx.filesScope = 'all';
}
export function restoreScope(ctx) {
  if (ctx.filesScopeBefore != null) ctx.filesScope = ctx.filesScopeBefore;
  ctx.filesScopeBefore = null;
}

function _listArgs(state, sa) {
  const view = state.filesView || 'all';
  if (state.filesChip) {
    const c = CHIPS.find((x) => x.id === state.filesChip);
    return c ? { view: 'all', ...sa, ...c.args, limit: LIST_MAX } : null;
  }
  if (view === 'deleted') return { view: 'recently_deleted', ...sa, limit: LIST_MAX };
  if (view === 'attention') return { view: 'needs_attention', ...sa, limit: LIST_MAX };
  if (view === 'recent') return { view: 'recent', ...sa, limit: LIST_MAX };
  if (view.startsWith('col:')) return { view: 'collection', collectionId: view.slice(4), ...sa, limit: LIST_MAX };
  if (view.startsWith('rel:')) return { view: 'release', releaseId: view.slice(4), limit: LIST_MAX };
  if (view.startsWith('evt:')) return { view: 'event', eventId: view.slice(4), limit: LIST_MAX };
  if (RAIL_VIEWS[view] && RAIL_VIEWS[view].group) return { view: 'all', ...sa, limit: 500 };
  return null; // the library: three reads below
}

/** Route loader. Every read resolves; a failed read keeps the last good page with one line. */
export async function load(state) {
  const prev = state.filesData || null;
  state.filesData = { ...(prev || {}), loading: true };
  const sa = scopeArgs(state.filesScope, state.activeArtistId);
  const q = String(state.filesQuery || '').trim();
  const from = String(state.filesViewBeforeSearch || '');
  const inCol = q && state.filesSearchIn === 'col' && from.startsWith('col:') ? { collectionId: from.slice(4) } : {};
  const la = q ? null : _listArgs(state, sa);
  const lib = !q && !la;
  // An artist scope also offers the library's no-artist files (widenAttention).
  const scoped = !!sa.accountId;
  const attnView = la && la.view === 'needs_attention';
  const [facets0, storage, collections, tags, history, search, list0, attention0, images, docs, imps, allFacets, allAttention] = await Promise.all([
    callFiles('facets', sa),
    callFiles('storage'),
    callFiles('collections'),
    callFiles('tags', {}),
    callHistoryList({}),
    q ? callFiles('search', { q, ...sa, ...inCol, limit: 100 }) : null,
    la ? callFiles('list', la) : null,
    lib ? callFiles('list', { view: 'needs_attention', ...sa, limit: 9 }) : null,
    lib ? callFiles('list', { view: 'all', ...sa, family: 'image', limit: LIB_IMAGES }) : null,
    lib ? callFiles('list', { view: 'all', ...sa, family: 'document', limit: LIB_DOCS }) : null,
    lib ? callFiles('list', { view: 'all', ...sa, family: 'import', limit: LIB_DOCS }) : null,
    scoped ? callFiles('facets', {}) : null,
    scoped && (lib || attnView) ? callFiles('list', { view: 'needs_attention', limit: lib ? 9 : LIST_MAX }) : null,
  ]);
  const wa = widenAttention({ facets: facets0, allFacets, list: lib ? attention0 : null, allList: allAttention });
  const wl = attnView ? widenAttention({ list: list0, allList: allAttention }).list : list0;
  const facets = wa.facets || facets0;
  const attention = lib ? wa.list : attention0;
  const list = wl;
  let docsAll = docs;
  if (docs && docs.ok && imps && imps.ok) {
    const merged = [...docs.items, ...imps.items].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, LIB_DOCS);
    docsAll = { ...docs, items: merged };
  }
  const failed = !facets.ok && facets.code !== 'E_NO_API';
  state.filesData = {
    loading: false,
    error: failed ? 'Files couldn’t be read. Showing the last answer.' : '',
    facets: facets.ok ? facets : (prev && prev.facets) || facets,
    storage, collections, tags, history, search, list, attention, images, docs: docsAll,
    similar: prev && prev.similar ? prev.similar : null,
    at: Date.now(),
  };
  // Thumbnails after the first paint (lazy): repaint once they land.
  const ids = [];
  for (const r of [list, attention, images, search && { items: [...(search.name || []), ...(search.text || [])] }]) {
    for (const it of (r && r.items) || []) if (it && /^image\//.test(String(it.mime || ''))) ids.push(it.id);
  }
  if (ids.length) loadThumbs(ids).then((got) => { if (got && state.route === 'files') _repaint(state); });
}

let _searchTimer = null;

async function _afterWrite(ctx, res, okText, undo) {
  if (!res || res.ok === false) {
    showToast('error', (res && res.error) || 'That didn’t work.');
    return false;
  }
  invalidateCards();
  if (okText) showToast('success', okText, undo ? { action: undo } : {});
  await _reload(ctx);
  return true;
}

function _id(target) { return target && target.dataset ? target.dataset.fileId || '' : ''; }
function _name(target) { return target && target.dataset ? target.dataset.fileName || '' : ''; }

export async function quickLook(id) {
  if (!id) return;
  const r = await callFiles('quicklook', { id });
  if (r && r.ok === false) showToast('error', r.error || 'Quick Look couldn’t open that file.');
}
export async function openFile(id) {
  if (!id) return;
  const r = await callFiles('open', { id });
  if (r && r.ok === false) showToast('error', r.error || 'That file couldn’t be opened.');
}

function _activeArtistName(ctx) {
  const list = ctx.workspace && Array.isArray(ctx.workspace.artists) ? ctx.workspace.artists : [];
  const hit = list.find((a) => a && String(a.id) === String(ctx.activeArtistId || ''));
  return hit && hit.name ? String(hit.name) : '';
}

export const actions = {
  'files-view': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const v = target.dataset.view || 'all';
    if (v === 'deleted') widenScope(ctx); else restoreScope(ctx);
    ctx.filesView = v;
    ctx.filesChip = null;
    ctx.filesSelectedId = null;
    ctx.filesQuery = '';
    ctx.filesViewBeforeSearch = null;
    ctx.filesSearchIn = 'all';
    _clearSearchBox();
    return _reload(ctx);
  },
  // Search scope: Everywhere, or the collection the search started from.
  'files-search-in': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const v = target.dataset.in === 'col' ? 'col' : 'all';
    if ((ctx.filesSearchIn || 'all') === v) return undefined;
    ctx.filesSearchIn = v;
    ctx.filesSelectedId = null;
    return _reload(ctx);
  },
  'files-chip': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const c = target.dataset.chip || null;
    ctx.filesChip = ctx.filesChip === c ? null : c;
    ctx.filesView = 'all';
    ctx.filesSelectedId = null;
    return _reload(ctx);
  },
  'files-scope': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const s = target.dataset.scope === 'all' ? 'all' : 'artist';
    if (ctx.filesScope === s) return undefined;
    ctx.filesScope = s;
    ctx.filesScopeBefore = null;
    return _reload(ctx);
  },
  'files-zoom': (target, ctx, t) => {
    if (t !== 'input' && t !== 'change') return undefined;
    const z = Number(target.value);
    if (![0, 1, 2].includes(z) || z === ctx.filesZoom) return undefined;
    ctx.filesZoom = z;
    return _repaint(ctx);
  },
  'files-layout': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const l = target.dataset.layout === 'list' ? 'list' : 'grid';
    if ((ctx.filesLayout || 'grid') === l) return undefined;
    ctx.filesLayout = l;
    return _repaint(ctx);
  },
  'files-search': (target, ctx, t) => {
    if (t !== 'input') return undefined;
    const v = String(target.value || '').slice(0, 200);
    clearTimeout(_searchTimer);
    _searchTimer = setTimeout(async () => {
      if (ctx.filesQuery === v) return;
      // While a query is active the rail has no selection; clearing restores it.
      if (v && !ctx.filesQuery) { ctx.filesViewBeforeSearch = ctx.filesView; widenScope(ctx); }
      if (!v && ctx.filesQuery && ctx.filesView !== 'deleted') restoreScope(ctx);
      ctx.filesQuery = v;
      ctx.filesSelectedId = null;
      await _reload(ctx);
      _focusSearch();
    }, 220);
    return undefined;
  },
  'files-search-clear': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    ctx.filesQuery = '';
    if (ctx.filesViewBeforeSearch) ctx.filesView = ctx.filesViewBeforeSearch;
    ctx.filesViewBeforeSearch = null;
    ctx.filesSearchIn = 'all';
    if (ctx.filesView !== 'deleted') restoreScope(ctx);
    _clearSearchBox();
    return _reload(ctx);
  },
  'files-tag': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const tag = String(target.dataset.tag || '');
    if (!tag) return undefined;
    if (!ctx.filesQuery) { ctx.filesViewBeforeSearch = ctx.filesView; widenScope(ctx); }
    ctx.filesQuery = tag;
    return _reload(ctx);
  },
  'file-select': (target, ctx, t) => {
    if (!_isClick(t)) return undefined;
    const id = _id(target);
    if (!id) return undefined;
    ctx.filesSelectedId = id;
    setSelectedFile(id);
    const scope = target.closest && target.closest('.fl-main, .fc-mount');
    _repaint(ctx);
    _refocus(id, scope && scope.classList.contains('fc-mount') ? `[data-files-card="${scope.getAttribute('data-files-card')}"]` : '.fl-main');
    if (ctx.route === 'files' && ctx.filesView === 'deleted' && !ctx.filesQuery) _similar(ctx, id);
    return undefined;
  },
  'file-quicklook': (target, ctx, t) => (_isClick(t) ? quickLook(_id(target)) : undefined),
  'file-compare': (target, ctx, t) => (_isClick(t) ? quickLook(_id(target)) : undefined),
  'file-open': (target, ctx, t) => (_isClick(t) ? openFile(_id(target)) : undefined),
  'file-reveal': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const r = await callFiles('reveal', { id: _id(target) });
    if (r && r.ok === false) showToast('error', r.error || 'That file couldn’t be shown in Finder.');
  },
  // Needs attention: one click files it (files:correct teaches the guesser).
  'file-assign': async (target, ctx, t) => {
    const isSelect = target.tagName === 'SELECT';
    if (isSelect ? t !== 'change' : !_isClick(t)) return;
    const id = _id(target);
    const patch = { id };
    if (isSelect) { if (!target.value) return; patch.type = target.value; }
    else if (target.dataset.type) patch.type = target.dataset.type;
    else if (target.dataset.owner === 'org') { patch.accountId = null; patch.ownerScope = 'org'; }
    else if (target.dataset.owner) { patch.accountId = target.dataset.owner; patch.ownerScope = 'artist'; }
    else return;
    const li = target.closest && target.closest('.fl-attn-i');
    if (li) li.classList.add('is-leaving');
    const r = await callFiles('correct', patch);
    const ok = await _afterWrite(ctx, r, '');
    // A failed fix brings the item back (it is still unfiled) (U8C1-7).
    if (!ok && li) li.classList.remove('is-leaving');
  },
  'file-restore': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const id = _id(target);
    const r = await callFiles('restore', { ids: [id] });
    if (ctx.filesSelectedId === id) ctx.filesSelectedId = null;
    await _afterWrite(ctx, r, 'Restored');
  },
  'file-restore-all': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const rows = ctx.filesData && ctx.filesData.list && ctx.filesData.list.ok ? ctx.filesData.list.items : [];
    const ids = rows.map((i) => i.id).filter(Boolean);
    if (!ids.length) return;
    const r = await callFiles('restore', { ids });
    await _afterWrite(ctx, r, ids.length === 1 ? 'Restored 1 file' : `Restored ${ids.length} files`);
  },
  'file-delete': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const id = _id(target);
    if (!id) return;
    const r = await callFiles('delete', { ids: [id] });
    if (ctx.filesSelectedId === id) ctx.filesSelectedId = null;
    await _afterWrite(ctx, r, 'Moved to Recently deleted', { label: 'Undo', onClick: async () => { await _afterWrite(ctx, await callFiles('restore', { ids: [id] }), 'Restored'); } });
  },
  // Delete now: asks twice (plan §11.2); no Undo after a purge. The footer
  // button always means every listed file; one file is purged only from a
  // button that names it (data-file-id: the inspector's Delete now…).
  'files-purge': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const rows = ctx.filesData && ctx.filesData.list && ctx.filesData.list.ok ? ctx.filesData.list.items : [];
    const oneId = target.dataset && target.dataset.fileId ? target.dataset.fileId : '';
    const sel = oneId ? rows.find((i) => i.id === oneId) : null;
    if (oneId && !sel) return;
    const ids = sel ? [sel.id] : rows.map((i) => i.id);
    if (!ids.length) return;
    const what = sel ? `“${sel.displayName}”` : (ids.length === 1 ? '1 file' : `${ids.length} files`);
    const one = await _confirm({ title: `Delete ${what} now?`, message: 'They are removed from this Mac for good. This can’t be undone.', confirmLabel: 'Delete now…', tone: 'danger' });
    if (!one) return;
    const two = await _confirm({ title: 'Delete for good?', message: `${what} will be gone. There is no Undo.`, confirmLabel: 'Delete for good', tone: 'danger' });
    if (!two) return;
    const r = await callFiles('purgeNow', { ids, confirm: 2 });
    ctx.filesSelectedId = null;
    await _afterWrite(ctx, r, ids.length === 1 ? 'Deleted 1 file' : `Deleted ${ids.length} files`);
  },
  'files-collection-new': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const r = await callFiles('collectionCreate', { name: _nextCollectionName(ctx) });
    await _afterWrite(ctx, r, 'Collection added');
  },
  // Add files: the Finder picker, then the drop sheet (U9) takes the paths.
  'files-add': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const r = await callFiles('pick');
    const paths = r && Array.isArray(r.paths) ? r.paths : [];
    if (!paths.length) return;
    const dropTarget = target.dataset.dropTarget && target.dataset.dropId ? { kind: target.dataset.dropTarget, id: target.dataset.dropId } : null;
    ctx.dropSheet = { source: 'pick', paths, dropTarget };
    setSlotPick(null);
    _repaint(ctx);
  },
  // Release / event slot: this artist's files of that type, then attach.
  'file-slot': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const owner = target.dataset.owner;
    const id = target.dataset.ownerId;
    const type = target.dataset.type;
    const cur = slotPick();
    _slotCtx = ctx;
    if (cur && cur.owner === owner && cur.id === id && cur.type === type) { setSlotPick(null); _repaint(ctx); return; }
    setSlotPick({ owner, id, type, artistName: _activeArtistName(ctx), items: null });
    _repaint(ctx);
    const r = await callFiles('list', { view: 'type', type, ...(ctx.activeArtistId ? { accountId: String(ctx.activeArtistId), includeOrg: true } : {}), limit: 12 });
    const now = slotPick();
    if (!now || now.owner !== owner || now.id !== id || now.type !== type) return;
    setSlotPick({ ...now, items: r && r.ok ? r.items.map((i) => fileVM(i)) : [] });
    _repaint(ctx);
  },
  'file-attach': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const owner = target.dataset.owner;
    const oid = target.dataset.ownerId;
    const patch = { id: _id(target) };
    if (owner === 'release') patch.releaseId = oid;
    else if (owner === 'event') patch.eventId = oid;
    else return;
    setSlotPick(null);
    const r = await callFiles('attach', patch);
    if (!r || r.ok === false) { showToast('error', (r && r.error) || 'That file couldn’t be attached.'); _repaint(ctx); return; }
    invalidateCards();
    showToast('success', 'Attached');
    _repaint(ctx);
  },
  'files-open-in': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const owner = target.dataset.owner;
    const id = target.dataset.ownerId;
    ctx.filesView = owner === 'release' ? `rel:${id}` : owner === 'event' ? `evt:${id}` : 'all';
    ctx.filesChip = null;
    ctx.filesViewBeforeSearch = null;
    restoreScope(ctx);
    ctx.filesQuery = '';
    ctx.filesSelectedId = null;
    await navigateTo(ctx, 'files', { rerenderWithLoad: () => _reload(ctx) });
  },
  'files-open-event': async (target, ctx, t) => {
    if (!_isClick(t)) return;
    const id = target.dataset.eventId;
    if (!id) return;
    ctx.calOpenEventId = id;
    await navigateTo(ctx, 'event-calendar', { rerenderWithLoad: () => _reload(ctx) });
  },
};

// The ctx of the card whose slot picker is open (Esc closes it from the keyboard listener).
let _slotCtx = null;

/** Esc on an open slot picker: close it and put focus back on its chip. true when one was open. */
export function closeSlotPick() {
  const cur = slotPick();
  if (!cur) return false;
  setSlotPick(null);
  if (_slotCtx) _repaint(_slotCtx);
  if (typeof document !== 'undefined') {
    const sel = `[data-action="file-slot"][data-owner="${_cssEsc(cur.owner)}"][data-owner-id="${_cssEsc(cur.id)}"][data-type="${_cssEsc(cur.type)}"]`;
    const chip = document.querySelector(sel);
    if (chip && typeof chip.focus === 'function') chip.focus({ preventScroll: true });
  }
  return true;
}

function _cssEsc(v) {
  const s = String(v == null ? '' : v);
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}

function _nextCollectionName(ctx) {
  const cols = ctx.filesData && ctx.filesData.collections && ctx.filesData.collections.ok ? ctx.filesData.collections.collections : [];
  const names = new Set(cols.flatMap((c) => [c, ...(c.children || [])]).map((c) => String(c.name)));
  let n = 1;
  let name = 'New collection';
  while (names.has(name)) { n += 1; name = `New collection ${n}`; }
  return name;
}

async function _similar(ctx, id) {
  const r = await callFiles('similarLive', { itemId: id });
  if (!ctx.filesData) return;
  ctx.filesData.similar = { forId: id, item: r && r.ok ? r.item : null };
  if (ctx.filesSelectedId === id) _repaint(ctx);
}

// A re-render may keep the live <input>; its typed value must follow the cleared query.
function _clearSearchBox() {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('fl-q');
  if (el) el.value = '';
}

function _focusSearch() {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('fl-q');
  if (el && document.activeElement !== el) {
    el.focus();
    const n = el.value.length;
    try { el.setSelectionRange(n, n); } catch (_) { /* type=search */ }
  }
}

// Focus the file inside the surface it was picked in (the library's main
// column, or that one card). The app's own focus restore also lands here: every
// file-select control carries data-uid=<file id>, a key it discriminates on.
function _refocus(id, scopeSel = '.fl-main') {
  if (typeof document === 'undefined') return;
  const go = () => {
    const root = document.querySelector(scopeSel) || document;
    const el = root.querySelector(`[data-action="file-select"][data-file-id="${_cssEsc(id)}"]`);
    if (el && typeof el.focus === 'function' && document.activeElement !== el) el.focus({ preventScroll: true });
  };
  go();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
}

export { _focusSearch as focusSearch, _name as fileNameOf };
