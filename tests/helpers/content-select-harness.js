'use strict';

// tests/helpers/content-select-harness.js — 1.9 Plan D, Content Task 9: one
// Content grid mounted in the kit DOM double with the REAL handlers (list
// keys, Content's keyboard, the registered actions) and a fake `window.api`
// that records every call. Content binds its keyboard once per process, so a
// test file builds ONE harness and calls reset() before each test.

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, install } = require('./kit-dom');

const SOCIAL = path.join(__dirname, '..', '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const ARTIST = 'artist-1';
const STAMP = '2026-09-21T18:05:00.000Z';

function row(o) {
  return {
    id: o.id, platform: o.pk || 'instagram', basePlatform: o.pk || 'instagram', postType: 'video', handle: 'artist',
    caption: o.caption || `post ${o.id}`, captionMissing: false, groupId: o.groupId || null,
    publishedAt: `2026-09-${String(10 + o.id).padStart(2, '0')}T18:00:00.000Z`,
    url: `https://example.test/${o.id}`, coverUrl: null, likes: 10, comments: 1, views: 100, shares: null, saves: null,
    capturedAt: '2026-09-21T18:05:00.000Z', history: [],
  };
}

async function createHarness() {
  const M = {
    P: await import(url('screens', 'content', 'posts.js')),
    F: await import(url('screens', 'content', 'filters.js')),
    A: await import(url('adapters', 'content-adapter.js')),
    H: await import(url('screens', 'content', 'handlers.js')),
    EV: await import(url('core', 'events.js')),
    LK: await import(url('core', 'list-keys.js')),
    U: await import(url('core', 'undo-stack.js')),
    PK: await import(url('components', 'peek.js')),
    FL: await import(url('core', 'focus-layers.js')),
    SH: await import(url('components', 'sheet-host.js')),
    POP: await import(url('components', 'popover.js')),
    MN: await import(url('core', 'markup-nodes.js')),
  };
  const doc = new KitDocument();
  const restoreGlobals = install(doc, { requestAnimationFrame: (fn) => fn() });
  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  const h = { doc, M, toasts, calls: [], ctx: null, answers: {}, ARTIST, STAMP };

  h.paint = () => {
    const page = doc.getElementById('content-page');
    while (page.firstChild) page.removeChild(page.firstChild);
    const html = M.P.renderPostsWorkspace({ fs: h.ctx.contentFilters, vm: h.ctx.contentUniverse, ctx: h.ctx });
    for (const n of M.MN.nodesFromMarkup(html, doc)) page.appendChild(n);
  };

  // The fake bridge: every call recorded as [method, ...args]; answers can be
  // set per test (h.answers.undo = (accountId, payload) => answer).
  h.api = () => ({
    v2: {
      postGroups: {
        suggest: async () => ({ groups: [] }),
        create: async (...a) => { h.calls.push(['create', ...a]); return h.answers.create ? h.answers.create(...a) : { ok: true, groupId: 'm-1' }; },
        split: async (...a) => { h.calls.push(['split', ...a]); return { ok: true }; },
        undo: async (...a) => {
          h.calls.push(['undo', ...a]);
          return h.answers.undo ? h.answers.undo(...a) : { ok: true, undone: a[1].postIds.length, undoneAt: STAMP };
        },
        restore: async (...a) => { h.calls.push(['restore', ...a]); return h.answers.restore ? h.answers.restore(...a) : { ok: true, restored: a[1].postIds.length }; },
      },
      postHistory: {
        load: async (_id, o) => ({
          accountId: ARTIST, total: h.rows.length, posts: (o.platform == null ? h.rows : []).slice(o.offset || 0, (o.offset || 0) + o.limit),
          aggregates: null, window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
        }),
      },
      personas: { list: async () => ({ personas: [] }) },
    },
    accounts: { list: async () => ({ accounts: [], revision: 1 }) },
  });

  h.reset = async ({ rows, role = 'writer' } = {}) => {
    M.U.clearUndo();
    M.FL.__resetFocusLayersForTest(); M.PK.__resetPeekForTest(); M.SH.__resetSheetHostsForTest(); M.POP.setPopoverContext(null);
    h.rows = (rows || [1, 2, 3].map((id) => ({ id }))).map(row);
    h.calls.length = 0;
    h.toasts.length = 0;
    h.answers = {};
    doc.window.api = h.api();
    const vm = await M.A.loadContentVM(ARTIST, { limit: 400 });
    h.reloads = 0;
    h.ctx = {
      route: 'content', activeArtistId: ARTIST, collectRole: role, editionRole: role,
      contentUniverse: vm, contentFilters: M.F.setWin(M.F.initContentFilters(), '90d'), mediaCache: {},
      _render() { h.paint(); },
      // The real app re-reads the universe here (contentReload); the test
      // counts the re-read and paints from the central render.
      _rerenderWithLoad() { h.reloads += 1; h.paint(); },
    };
    M.H.initContentClickAway(h.ctx);
    if (!doc.getElementById('content-page')) {
      for (const n of M.MN.nodesFromMarkup('<div id="content-page"></div>', doc)) doc.body.appendChild(n);
    }
    h.paint();
  };

  // One delegated click dispatcher (as app.js): the nearest [data-action].
  doc.addEventListener('click', (e) => {
    const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
    if (!t) return;
    const fn = M.EV.getRegisteredAction(t.getAttribute('data-action'), 'content');
    if (fn) h.pending = fn(t, h.ctx, 'click');
  });
  M.LK.initListKeys(doc);
  h.keyboardBound = M.H.initContentKeyboard();

  h.card = (id) => doc.querySelector(`.ctnt-card[data-row][data-i="${id}"]`);
  h.toggle = (id) => doc.querySelector(`[data-action="content-select"][data-i="${id}"]`);
  h.bar = () => doc.querySelector('[data-select-bar]');
  h.selected = () => [...(h.ctx.contentSelected || [])].map(Number).sort((a, b) => a - b);
  h.flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  h.click = async (el) => { h.pending = null; el.click(); await h.pending; await h.flush(); };
  h.key = async (k, extra = {}) => { h.pending = null; const ev = doc.key(k, extra); await h.pending; await h.flush(); return ev; };
  // ⌘Z through the stack's one key rule (app.js _globalKeydown calls it).
  h.cmdZ = async () => {
    const ev = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: doc.activeElement, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    const took = M.U.handleUndoKey(ev, { doc });
    await h.flush();
    return took;
  };
  h.dispose = () => {
    M.PK.__resetPeekForTest(); M.SH.__resetSheetHostsForTest(); M.FL.__resetFocusLayersForTest(); M.U.clearUndo();
    delete globalThis.__SA_TOAST_SPY__;
    restoreGlobals();
  };
  return h;
}

module.exports = { createHarness, ARTIST, STAMP };
