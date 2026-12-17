'use strict';

// tests/helpers/content-real-harness.js — 1.9 Plan D, Content C11 fix wave.
// The real Content grid and handlers in the kit DOM double, with
// window.api.v2.postGroups and postHistory wired to the REAL electron write
// and read models on a temp SQLite database (the handler logic copied:
// validate, creativeGroupId, assign / undo / revive). Copied from the C10
// review's probe harness. Content binds its keyboard once per process, so a
// test file builds ONE harness, seeds, and calls reset() before each test.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..', '..');
const { installElectronStub } = require(path.join(ROOT, 'tests/helpers/concurrency'));
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'content-real-'));
installElectronStub(BASE);
const { KitDocument, install } = require(path.join(ROOT, 'tests/helpers/kit-dom'));
const dbi = require(path.join(ROOT, 'electron/v2/db/index'));
const acc = require(path.join(ROOT, 'electron/v2/write-models/accounts'));
const posts = require(path.join(ROOT, 'electron/v2/write-models/posts'));
const pgo = require(path.join(ROOT, 'electron/v2/write-models/post-group-overrides'));
const { loadPostHistory } = require(path.join(ROOT, 'electron/v2/read-models/post-history-read-model'));
const { validatePostHistoryOpts } = require(path.join(ROOT, 'electron/shared/validate'));
const { creativeGroupId } = require(path.join(ROOT, 'electron/v2/read-models/_same-post-match'));
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const ARTIST = 'artist-1';

function seed(n = 6) {
  dbi.closeDatabase();
  dbi.bootstrap(path.join(BASE, `db-${Date.now()}-${Math.random()}.db`));
  acc.upsertAccount({ id: ARTIST, name: 'A' });
  acc.upsertAccount({ id: 'artist-2', name: 'B' });
  acc.upsertPlatform({ accountId: ARTIST, platformKey: 'instagram', username: 'a' });
  acc.upsertPlatform({ accountId: ARTIST, platformKey: 'tiktok', username: 'a' });
  const ids = [];
  const words = ['apple', 'banana', 'cherry', 'dragon', 'eel', 'fig', 'grape', 'horse'];
  for (let i = 0; i < n; i++) {
    const r = posts.upsertPost({ accountId: ARTIST, platformKey: i % 2 ? 'tiktok' : 'instagram', post: { id: `x${i}`, type: 'reel', caption: `${words[i]} unique caption ${i * 7919}`, date: new Date(Date.UTC(2026, 8, 1 + i * 3)).toISOString() } });
    posts.upsertMetricPoint({ postId: r.id, capturedAt: '2026-11-01T00:00:00.000Z', likes: 5, comments: 1, views: 100 + i });
    ids.push(r.id);
  }
  return ids;
}
function rows() { return dbi.getDb().prepare('SELECT post_id, group_id, source, reason, rules_version, undone_at, updated_at FROM post_group_overrides ORDER BY post_id').all().map((r) => ({ ...r })); }
function err(e) { return { error: e && e.message ? e.message : String(e), code: e && e.code }; }

async function createHarness() {
  const M = {
    P: await import(url('screens', 'content', 'posts.js')), F: await import(url('screens', 'content', 'filters.js')),
    A: await import(url('adapters', 'content-adapter.js')), H: await import(url('screens', 'content', 'handlers.js')),
    EV: await import(url('core', 'events.js')), LK: await import(url('core', 'list-keys.js')),
    U: await import(url('core', 'undo-stack.js')), PK: await import(url('components', 'peek.js')),
    FL: await import(url('core', 'focus-layers.js')), SH: await import(url('components', 'sheet-host.js')),
    POP: await import(url('components', 'popover.js')), MN: await import(url('core', 'markup-nodes.js')),
  };
  const doc = new KitDocument();
  const restoreGlobals = install(doc, { requestAnimationFrame: (fn) => fn() });
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  const h = { doc, M, toasts, calls: [], ARTIST, rows, pgo, dbi, gate: null };
  h.paint = () => {
    const page = doc.getElementById('content-page');
    while (page.firstChild) page.removeChild(page.firstChild);
    const html = M.P.renderPostsWorkspace({ fs: h.ctx.contentFilters, vm: h.ctx.contentUniverse, ctx: h.ctx });
    for (const n of M.MN.nodesFromMarkup(html, doc)) page.appendChild(n);
  };
  const wrap = (name, fn) => async (...a) => {
    h.calls.push([name, ...JSON.parse(JSON.stringify(a))]);
    if (h.gate) await h.gate;
    if (h.readerMain) return { error: 'Posts are grouped on the writer Mac.' };
    try { return fn(...a); } catch (e) { return err(e); }
  };
  h.api = () => ({
    v2: {
      postGroups: {
        suggest: async () => ({ groups: [] }),
        create: wrap('create', (a, p) => { const d = pgo.validateCreateGroupPayload(p); return pgo.assignGroup(a, d.postIds, d.groupId || creativeGroupId(d.postIds), d.options); }),
        split: wrap('split', (a, p) => { const d = pgo.validateSplitPayload(p); return pgo.assignSolo(a, d.postId, d.options); }),
        undo: wrap('undo', (a, p) => { const d = pgo.validateUndoPayload(p); return pgo.undoOverrides(a, d.postIds); }),
        restore: wrap('restore', (a, p) => { const d = pgo.validateRestorePayload(p); return pgo.reviveOverrides(a, d.postIds, d.undoneAt); }),
      },
      postHistory: { load: async (id, o) => loadPostHistory(id, validatePostHistoryOpts(o)) },
      personas: { list: async () => ({ personas: [] }) },
    },
    accounts: { list: async () => ({ accounts: [], revision: 1 }) },
  });
  h.reload = async () => { h.ctx.contentUniverse = await M.A.loadContentVM(h.ctx.activeArtistId, { limit: 400 }); h.paint(); };
  h.reset = async ({ role = 'writer' } = {}) => {
    M.U.clearUndo();
    M.FL.__resetFocusLayersForTest(); M.PK.__resetPeekForTest(); M.SH.__resetSheetHostsForTest(); M.POP.setPopoverContext(null);
    h.calls.length = 0; toasts.length = 0; h.gate = null; h.readerMain = false;
    doc.window.api = h.api();
    const vm = await M.A.loadContentVM(ARTIST, { limit: 400 });
    h.reloads = 0;
    h.ctx = {
      route: 'content', activeArtistId: ARTIST, collectRole: role, editionRole: role,
      contentUniverse: vm, contentFilters: M.F.setWin(M.F.initContentFilters(), '90d'), mediaCache: {},
      _render() { h.paint(); },
      _rerenderWithLoad() { h.reloads += 1; h.pendingReload = h.reload(); },
    };
    M.H.initContentClickAway(h.ctx);
    if (!doc.getElementById('content-page')) for (const n of M.MN.nodesFromMarkup('<div id="content-page"></div>', doc)) doc.body.appendChild(n);
    h.paint();
  };
  doc.addEventListener('click', (e) => {
    const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
    if (!t) return;
    const fn = M.EV.getRegisteredAction(t.getAttribute('data-action'), 'content');
    if (fn) h.pending = fn(t, h.ctx, 'click');
  });
  M.LK.initListKeys(doc);
  M.H.initContentKeyboard();
  h.card = (id) => doc.querySelector(`.ctnt-card[data-row][data-i="${id}"]`);
  h.cards = () => [...doc.querySelectorAll('.ctnt-card[data-row]')].map((c) => Number(c.getAttribute('data-i')));
  h.toggle = (id) => doc.querySelector(`[data-action="content-select"][data-i="${id}"]`);
  h.bar = () => { const b = doc.querySelector('[data-select-bar]'); return b ? b.textContent : null; };
  h.selected = () => [...(h.ctx.contentSelected || [])].map(Number).sort((a, b) => a - b);
  h.flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); if (h.pendingReload) { await h.pendingReload; h.pendingReload = null; } };
  h.click = async (el) => { h.pending = null; el.click(); await h.pending; await h.flush(); };
  h.key = async (k, extra = {}) => { h.pending = null; const ev = doc.key(k, extra); await h.flush(); return ev; };
  h.cmdZ = async (target) => {
    const ev = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: target || doc.activeElement, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    const took = M.U.handleUndoKey(ev, { doc });
    await h.flush(); await h.flush();
    return took;
  };
  h.dispose = () => { M.PK.__resetPeekForTest(); M.SH.__resetSheetHostsForTest(); M.FL.__resetFocusLayersForTest(); M.U.clearUndo(); delete globalThis.__SA_TOAST_SPY__; restoreGlobals(); dbi.closeDatabase(); try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) {} };
  return h;
}
module.exports = { createHarness, seed, rows, ARTIST, pgo };
