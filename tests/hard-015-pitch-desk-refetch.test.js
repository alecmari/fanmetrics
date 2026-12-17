'use strict';

// tests/hard-015-pitch-desk-refetch.test.js — regression pin for HARD-015
// ("Pitch Desk never reloads after its own writes — table and KPIs stay
// stale", ops/harden-2026-08-28/backlog.json).
//
// ROOT CAUSE (confirmed against the current tree, not the original finding's
// stale line numbers — the file has grown since):
//   Every write handler in screens/music/pitching/handlers.js
//   (pitch-row-delete, pitch-row-reassign, pitch-status-update,
//   playlisting-log-pitch-submit) called `ctx._rerenderWithLoad()` on success
//   without invalidating `ctx.playlisting` first. `_rerenderWithLoad` →
//   app.js's `rerenderWithLoad()` → `loadRouteData()` → Music's own loader
//   (screens/music/handlers.js `_load()`, line ~1105:
//   `if (state.musicSection === 'pitching' && !state.playlisting) { await
//   _loadPitchingSection(state); }`) only refetches the pitching VM when
//   `!state.playlisting`. Because nothing nulled it, the guard stayed false,
//   the "reload" was a no-op, and the table + every KPI derived from
//   `ctx.playlisting` (pitching/view.js's `summary`/`funnel`, built straight
//   off `vm`) kept painting the PRE-WRITE rows.
//
// THE FIX (screens/music/pitching/handlers.js, `_invalidatePitchingVm`):
//   each success branch now nulls `ctx.playlisting` + `ctx.playlistingArtistId`
//   (mirroring the existing artist-switch invalidation block in
//   screens/music/handlers.js:950-954) BEFORE calling `ctx._rerenderWithLoad()`.
//   This re-arms the loader's existing freshness gate — no bespoke reload
//   mechanism, no new IPC — so the very next `_load()` pass refetches the
//   playlisting VM, pitch callouts and pitch-ROI ledger together and the
//   table/KPIs repaint from the fresh read. Scroll/selection preservation is
//   unchanged: `_rerenderWithLoad` already wraps the reload in
//   `preserveScrollAround` (app.js:5174), which every one of these calls was
//   already routed through.
//
// This file pins, per write action:
//   (A) pitch-status-update      — success invalidates before reload; a
//                                   failed/rejected update does NOT.
//   (B) playlisting-log-pitch-submit — success invalidates before reload; a
//                                   validation error or a rejected write does
//                                   NOT (and does not call the API at all in
//                                   the validation case).
//   (C) pitch-row-delete         — success (confirm accepted) invalidates
//                                   before reload.
//   (D) pitch-row-reassign       — success (confirm accepted) invalidates
//                                   before reload.
//   (E) END-TO-END: screens/music/handlers.js's real `load()` — given a
//       state shaped exactly like the moment after a write handler nulled
//       ctx.playlisting (in-place reload, not a fresh entry), the loader
//       actually calls window.api.v2.playlisting.load again and replaces
//       state.playlisting with the FRESH VM, proving the reload is not a
//       no-op end-to-end (not just that a field got nulled).
//
// Conventions: node:test + node:assert/strict, ESM dynamic import via
// file:// URL (house convention — see tests/data-fix-ui.test.js, which this
// file's (A)-(D) harness mirrors, and tests/music-entry-fr-p6.test.js, which
// (E)'s stub mirrors). The confirm-accept DOM shim in (C)/(D) is the same
// minimal-DOM-surface trick tests/confirm-modal.test.js already proved out
// (confirmModal builds its dialog synchronously before its returned Promise
// suspends the caller, so the accept button exists in the tree by the time
// the handler call returns control to the test).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

const HANDLERS_PATH_PLAYLIST = rendererUrl('screens/music/pitching/handlers.js');

// ── (A)/(B): no-DOM unit harness (status-update, log-pitch-submit never
// touch confirmModal) ────────────────────────────────────────────────────────

test('(A) pitch-status-update: success nulls ctx.playlisting + ctx.playlistingArtistId BEFORE _rerenderWithLoad fires', async () => {
  globalThis.window = {
    api: { v2: { playlisting: { updateStatus: async () => ({ ok: true }) } } },
  };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-a1`);
    const snapshots = [];
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: { submissions: [{ id: 42, statusKey: 'pending' }] }, // pre-write VM
      playlistingArtistId: 'acct-1',
      _rerenderWithLoad: () => snapshots.push({ playlisting: ctx.playlisting, playlistingArtistId: ctx.playlistingArtistId }),
    };
    const target = { dataset: { pitchId: '42' }, value: 'accepted' };
    await mod.actions['pitch-status-update'](target, ctx, 'change');

    assert.strictEqual(snapshots.length, 1, '_rerenderWithLoad must fire exactly once on success');
    assert.strictEqual(snapshots[0].playlisting, null, 'ctx.playlisting must already be null by the time the reload fires — the stale VM must never survive to repaint');
    assert.strictEqual(snapshots[0].playlistingArtistId, null, 'ctx.playlistingArtistId must be cleared too, mirroring the artist-switch invalidation shape');
  } finally {
    delete globalThis.window;
  }
});

test('(A) pitch-status-update: a REJECTED update (ok:false) must NOT touch ctx.playlisting — nothing was written', async () => {
  globalThis.window = {
    api: { v2: { playlisting: { updateStatus: async () => ({ ok: false, code: 'not-found' }) } } },
  };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-a2`);
    const staleVm = { submissions: [{ id: 42, statusKey: 'pending' }] };
    let reloadCalled = false;
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: staleVm,
      playlistingArtistId: 'acct-1',
      _rerenderWithLoad: () => { reloadCalled = true; },
    };
    await mod.actions['pitch-status-update']({ dataset: { pitchId: '42' }, value: 'accepted' }, ctx, 'change');

    assert.strictEqual(reloadCalled, false, 'a rejected write must not trigger a reload at all');
    assert.strictEqual(ctx.playlisting, staleVm, 'ctx.playlisting must be untouched — no write took effect, so the existing rows are still correct');
  } finally {
    delete globalThis.window;
  }
});

test('(B) playlisting-log-pitch-submit: success nulls ctx.playlisting + ctx.playlistingArtistId BEFORE _rerenderWithLoad fires', async () => {
  globalThis.window = {
    api: { v2: { playlisting: { addPitch: async () => ({ ok: true }) } } },
  };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-b1`);
    const snapshots = [];
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: { submissions: [] }, // pre-write VM — does not yet contain the row being logged
      playlistingArtistId: 'acct-1',
      playlistingLogPitchDraft: { platformKey: 'groover', trackTitleFree: 'New Track' },
      _rerenderWithLoad: () => snapshots.push({ playlisting: ctx.playlisting, playlistingArtistId: ctx.playlistingArtistId }),
    };
    await mod.actions['playlisting-log-pitch-submit'](null, ctx, 'click');

    // Two _rerenderWithLoad calls happen for this action: one for the busy-flag
    // paint (BEFORE the write — must NOT invalidate, nothing has happened yet)
    // and one on the success branch (AFTER the write — MUST invalidate).
    assert.ok(snapshots.length >= 2, `expected a busy-paint render plus a success render, got ${snapshots.length}`);
    assert.notStrictEqual(snapshots[0].playlisting, null, 'the busy-flag render (pre-write) must NOT have nulled playlisting yet');
    const last = snapshots[snapshots.length - 1];
    assert.strictEqual(last.playlisting, null, 'ctx.playlisting must be null by the FINAL (post-write) reload — the newly-logged row must come from a fresh read, not the pre-write submissions array');
    assert.strictEqual(last.playlistingArtistId, null);
  } finally {
    delete globalThis.window;
  }
});

test('(B) playlisting-log-pitch-submit: a validation failure (no platform) never calls the API and never invalidates', async () => {
  globalThis.window = { api: { v2: { playlisting: { addPitch: async () => { throw new Error('must not be called'); } } } } };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-b2`);
    const staleVm = { submissions: [{ id: 1 }] };
    let renderCount = 0;
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: staleVm,
      playlistingLogPitchDraft: {}, // no platformKey — must fail validation
      _rerenderWithLoad: () => { renderCount += 1; },
    };
    await mod.actions['playlisting-log-pitch-submit'](null, ctx, 'click');

    assert.strictEqual(ctx.playlistingLogPitchError, 'Platform is required.');
    assert.strictEqual(ctx.playlisting, staleVm, 'a validation-only failure must never touch the VM — no write occurred');
  } finally {
    delete globalThis.window;
  }
});

test('(B) playlisting-log-pitch-submit: a REJECTED write (ok:false) does not invalidate the VM — nothing was written', async () => {
  globalThis.window = { api: { v2: { playlisting: { addPitch: async () => ({ ok: false, code: 'no-db' }) } } } };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-b3`);
    const staleVm = { submissions: [{ id: 1 }] };
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: staleVm,
      playlistingLogPitchDraft: { platformKey: 'groover', trackTitleFree: 'X' },
      _rerenderWithLoad: () => {},
    };
    await mod.actions['playlisting-log-pitch-submit'](null, ctx, 'click');

    assert.strictEqual(ctx.playlistingLogPitchError, 'Could not log pitch (no-db).');
    assert.strictEqual(ctx.playlisting, staleVm, 'a rejected write must not null the VM — the pre-write rows are still the correct rows');
  } finally {
    delete globalThis.window;
  }
});

// ── (C)/(D): confirm-accept DOM shim (pitch-row-delete, pitch-row-reassign
// both gate their write behind confirmModal, which resolves false with no
// DOM present — see tests/data-fix-ui.test.js's own note on this). Minimal
// DOM surface, same trick as tests/confirm-modal.test.js. ──────────────────

function makeNode(tag) {
  const _attrs = {};
  const _children = [];
  const _handlers = {};
  const node = {
    tagName: (tag || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    _attrs,
    _children,
    parentNode: null,
    classList: {
      add(...cls) { cls.forEach((c) => { if (!node.className.split(' ').includes(c)) node.className = (node.className + ' ' + c).trim(); }); },
      remove(...cls) { cls.forEach((c) => { node.className = node.className.split(' ').filter((x) => x !== c).join(' '); }); },
      contains(c) { return node.className.split(' ').includes(c); },
    },
    setAttribute(k, v) { _attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(_attrs, k) ? _attrs[k] : null; },
    appendChild(child) { child.parentNode = node; _children.push(child); return child; },
    removeChild(child) { child.parentNode = null; const i = _children.indexOf(child); if (i !== -1) _children.splice(i, 1); },
    addEventListener(type, fn) { (_handlers[type] = _handlers[type] || []).push(fn); },
    removeEventListener(type, fn) { if (_handlers[type]) _handlers[type] = _handlers[type].filter((f) => f !== fn); },
    dispatch(type, evt) { (_handlers[type] || []).slice().forEach((fn) => fn(evt)); },
    focus() { if (globalThis.document) globalThis.document.activeElement = node; },
    closest(sel) {
      if (sel === '[data-action]') {
        let cur = node;
        while (cur) { if (Object.prototype.hasOwnProperty.call(cur._attrs || {}, 'data-action')) return cur; cur = cur.parentNode; }
        return null;
      }
      return null;
    },
  };
  return node;
}

function _findDeep(root, pred) {
  const queue = [...(root._children || [])];
  while (queue.length) {
    const n = queue.shift();
    if (pred(n)) return n;
    queue.push(...(n._children || []));
  }
  return null;
}

function installConfirmDom() {
  const _byId = {};
  const body = makeNode('div');
  body.id = 'body';
  const docObj = {
    getElementById(id) { return Object.prototype.hasOwnProperty.call(_byId, id) ? _byId[id] : null; },
    createElement(tag) {
      const n = makeNode(tag);
      let _id = '';
      Object.defineProperty(n, 'id', {
        get() { return _id; },
        set(v) { if (_id) delete _byId[_id]; _id = v; if (v) _byId[v] = n; },
        configurable: true, enumerable: true,
      });
      return n;
    },
    body,
    activeElement: null,
    _keydownHandlers: [],
    addEventListener(type, fn) { if (type === 'keydown') docObj._keydownHandlers.push(fn); },
    removeEventListener(type, fn) { if (type === 'keydown') docObj._keydownHandlers = docObj._keydownHandlers.filter((f) => f !== fn); },
  };
  globalThis.document = docObj;
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  return { body };
}

function getConfirmBackdrop(body) {
  const root = body._children.find((n) => n.id === 'sa-confirm-root');
  if (!root) return null;
  return root._children[root._children.length - 1] || null;
}

function acceptOpenConfirm(body) {
  const backdrop = getConfirmBackdrop(body);
  if (!backdrop) throw new Error('confirmModal did not mount a backdrop — DOM shim is missing something confirmModal touches');
  const acceptBtn = _findDeep(backdrop, (n) => (n._attrs || {})['data-action'] === 'confirm-modal-accept');
  if (!acceptBtn) throw new Error('confirm-modal-accept button not found');
  backdrop.dispatch('click', { target: acceptBtn });
}

test('(C) pitch-row-delete: success (confirm accepted) nulls ctx.playlisting + ctx.playlistingArtistId BEFORE _rerenderWithLoad fires', async () => {
  const { body } = installConfirmDom();
  globalThis.window = { api: { v2: { fixes: { deletePitchRows: async () => ({ ok: true }) } } } };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-c1`);
    const snapshots = [];
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: { submissions: [{ id: 42 }] },
      playlistingArtistId: 'acct-1',
      _rerenderWithLoad: () => snapshots.push({ playlisting: ctx.playlisting, playlistingArtistId: ctx.playlistingArtistId }),
    };
    const target = { dataset: { pitchId: '42' } };

    const handlerPromise = mod.actions['pitch-row-delete'](target, ctx, 'click');
    acceptOpenConfirm(body); // confirmModal's dialog is built synchronously — safe to accept right away
    await handlerPromise;

    assert.strictEqual(snapshots.length, 1, '_rerenderWithLoad must fire exactly once on a successful delete');
    assert.strictEqual(snapshots[0].playlisting, null, 'the deleted row must not still be sitting in a surviving VM when the reload fires');
    assert.strictEqual(snapshots[0].playlistingArtistId, null);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
  }
});

test('(D) pitch-row-reassign: success (confirm accepted) nulls ctx.playlisting + ctx.playlistingArtistId BEFORE _rerenderWithLoad fires', async () => {
  const { body } = installConfirmDom();
  globalThis.window = { api: { v2: { fixes: { reassignPitchRows: async () => ({ ok: true }) } } } };
  try {
    const mod = await import(HANDLERS_PATH_PLAYLIST + `?cb=${Date.now()}-d1`);
    const snapshots = [];
    const ctx = {
      activeArtistId: 'acct-1',
      playlisting: { submissions: [{ id: 42 }] },
      playlistingArtistId: 'acct-1',
      _rerenderWithLoad: () => snapshots.push({ playlisting: ctx.playlisting, playlistingArtistId: ctx.playlistingArtistId }),
    };
    const target = { dataset: { pitchId: '42', toAccountId: 'acct-2', toArtistName: 'Side Project' } };

    const handlerPromise = mod.actions['pitch-row-reassign'](target, ctx, 'click');
    acceptOpenConfirm(body);
    await handlerPromise;

    assert.strictEqual(snapshots.length, 1, '_rerenderWithLoad must fire exactly once on a successful reassign');
    assert.strictEqual(snapshots[0].playlisting, null, 'the moved row must not still be sitting in this artist\'s surviving VM when the reload fires');
    assert.strictEqual(snapshots[0].playlistingArtistId, null);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
  }
});

// ── (E) END-TO-END: the real Music route loader actually refetches ─────────
//
// Proves the OTHER half of the fix: that nulling ctx.playlisting is not just
// a satisfied assertion but the exact signal screens/music/handlers.js's
// `_load()` (line ~1105) is waiting for. Stub shape mirrors
// tests/music-entry-fr-p6.test.js's `installWindow()` (discography.load +
// sync.load, the two channels `_load()` always touches), plus
// v2.playlisting.load — the channel `_loadPitchingSection` calls.

function installLoaderWindow(playlistingLoadImpl) {
  const calls = { playlisting: 0, discography: 0 };
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async () => { calls.discography += 1; return { summary: [], sourceMix: [], releases: [] }; },
        },
        sync: { load: async () => ({ platforms: [] }) },
        playlisting: {
          load: async (accountId) => { calls.playlisting += 1; return playlistingLoadImpl(accountId); },
        },
      },
    },
  };
  return calls;
}

test('(E) end-to-end: after a write handler nulls ctx.playlisting, the Music route loader actually refetches it (not a no-op reload)', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));

  const STALE_SUBS = [{ id: 42, status: 'pending', platformKey: 'groover', trackTitle: 'Old', datePitched: '2026-05-01' }];
  const FRESH_SUBS = [{ id: 42, status: 'accepted', platformKey: 'groover', trackTitle: 'Old', datePitched: '2026-05-01' }];
  const calls = installLoaderWindow((_accountId) => ({
    summary: [], funnel: null, filters: { statuses: [], platforms: [], tracks: [] },
    submissions: FRESH_SUBS,
  }));

  try {
    // State shaped exactly like the moment right after a write handler's
    // `_invalidatePitchingVm(ctx)` ran: playlisting/playlistingArtistId are
    // null, but this is an IN-PLACE RELOAD, not a fresh entry — discography
    // is already populated (the route-leave preamble is what nulls it, and
    // that has not happened here), so the loader must not fall into the
    // FR-P6 entry-decision path.
    const state = {
      route: 'music',
      activeArtistId: 'artist-1',
      musicSection: 'pitching',
      musicSectionLast: 'pitching',
      musicVisitArtistId: 'artist-1', // already visited this artist this session
      musicEntryPending: false,
      currentReleaseId: null,
      musicLastReleaseId: null,
      discography: { summary: [], sourceMix: [], releases: [] }, // populated -> not a fresh entry
      releaseDetailPage: null,
      musicRail: null,
      // The exact post-invalidation shape the fix leaves behind:
      playlisting: null,
      playlistingArtistId: null,
      pitchCallouts: [{ id: 'evt-old' }], // stale callouts — must survive until _loadPitchingSection overwrites them too
      pitchRoi: { stale: true },
    };

    await load(state);

    assert.strictEqual(calls.playlisting, 1, 'window.api.v2.playlisting.load must actually be called again — the reload must not be a no-op');
    assert.ok(state.playlisting, 'state.playlisting must be repopulated after the reload');
    // loadPlaylistingVM maps raw rows (status/trackTitle) into VM rows
    // (statusKey/track) — assert on the mapped shape the view actually reads
    // (pitching/view.js's status <select> renders off row.statusKey).
    assert.strictEqual(state.playlisting.submissions.length, 1);
    assert.strictEqual(state.playlisting.submissions[0].statusKey, 'accepted', 'the table must repaint from the FRESH read (status now "accepted"), never the pre-write "pending" row');
    assert.notStrictEqual(state.playlisting.submissions[0].statusKey, STALE_SUBS[0].status, 'sanity: fresh and stale fixtures must actually differ, or this test would pass vacuously');
    assert.strictEqual(state.playlistingArtistId, 'artist-1', 'the freshly-loaded VM must be re-stamped with the artist it was loaded for');
  } finally {
    delete globalThis.window;
  }
});
