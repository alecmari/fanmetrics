'use strict';

// tests/r19-d-releases-undo.test.js — 1.9 Plan D, Releases Task 10 (HIGH
// RISK: undo paths). Every action the Releases screen owns that can be taken
// back goes onto the ONE shared undo stack (core/undo-stack.js) with the kit's
// Undo toast (core/toast.js undoToast), so ⌘Z reaches it:
//
//   group releases      → dissolve(accountId, newGroupId), after re-reading the
//                         group on screen (same title, same members, no cover
//                         of its own, else refused)
//   ungroup             → always asks first; no undo (R10 C1: a re-create makes a
//                         different group, so nothing could restore what was there)
//   pin / unpin Today   → removePin(newId) / addPin(saved)   (catalog head, release page)
//   attribution scan    → attribution.undo for each link the scan newly made
//   delete a pitch      → fixes.restorePitchRows({ undoToken })
//
// Each entry carries the artist it was made for and the life of its toast
// (UNDO_TOAST_MS). It is valid only while that artist is the ACTIVE artist
// (R10 I3): after an artist switch, or once the toast's time is up, ⌘Z refuses
// it once in the stack's own words, spends it and makes no call. ⌘Z behind an
// open modal layer or an open aria-modal dialog does nothing and keeps the
// entry; a refused undo is said once and spent.

const nodeTest = require('node:test');
// Each test is bounded: a handler that waits on a confirm nobody answers fails, not hangs.
const test = (name, fn) => nodeTest(name, { timeout: 8000 }, fn);
test.before = nodeTest.before;
test.beforeEach = nodeTest.beforeEach;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);

// Node 24 has no localStorage: the pins adapter reads and writes this one.
const _ls = new Map();
// `blindReads` > 0: that many next reads answer nothing (a page that missed a
// pin another read then finds; R10 M20).
let blindReads = 0;
globalThis.localStorage = {
  getItem: (k) => { if (blindReads > 0) { blindReads -= 1; return null; } return _ls.has(k) ? _ls.get(k) : null; },
  setItem: (k, v) => { _ls.set(k, String(v)); },
  removeItem: (k) => { _ls.delete(k); },
  clear: () => _ls.clear(),
};

let U; let FL; let PINS; let CAT; let REL; let PIT; let TOAST; let COMPACT;
test.before(async () => {
  U = await import(url('core', 'undo-stack.js'));
  TOAST = await import(url('core', 'toast.js'));
  COMPACT = await import(url('screens', 'music', 'catalog-compact.js'));
  FL = await import(url('core', 'focus-layers.js'));
  PINS = await import(url('adapters', 'pins-adapter.js'));
  CAT = await import(url('screens', 'music', 'catalog', 'handlers.js'));
  REL = await import(url('screens', 'music', 'release', 'handlers.js'));
  PIT = await import(url('screens', 'music', 'pitching', 'handlers.js'));
});
test.beforeEach(() => {
  U.clearUndo(); FL.__resetFocusLayersForTest(); toasts.length = 0; _ls.clear(); blindReads = 0;
  delete globalThis.document; delete globalThis.window; delete globalThis.requestAnimationFrame;
});

const tick = () => new Promise((r) => setImmediate(r));
const DEAD = 'That change can’t be undone any more. Nothing changed.';
const FAILED = 'Couldn’t undo. Nothing changed.';
const BODY = { tagName: 'BODY', isContentEditable: false };
const SHEET = { tagName: 'DIV', isContentEditable: false, contains: () => false };
function cmdZ() {
  const ev = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: BODY, defaultPrevented: false };
  ev.preventDefault = () => { ev.defaultPrevented = true; };
  return ev;
}
const pressCmdZ = () => U.handleUndoKey(cmdZ(), { doc: { activeElement: BODY } });

// `world` given: every reload paints the active artist's catalog from it (the
// songs r1..r4 plus the groups it holds), the way the real reload does.
function ctxFor(extra = {}, world = null) {
  let renders = 0;
  const ctx = {
    activeArtistId: 'acc-mel',
    workspace: { artists: [{ id: 'acc-mel', name: 'Elias' }, { id: 'acc-other', name: 'Other' }] },
    discographyExpandedGroups: {},
    discographySelect: { active: false, picked: {}, type: 'album', name: '', error: null, busy: false },
    _rerenderWithLoad: () => { renders += 1; if (world) ctx.discography = vmFromWorld(world, ctx.activeArtistId); },
    _render: () => { renders += 1; },
    ...extra,
  };
  if (world && !extra.discography) ctx.discography = vmFromWorld(world, ctx.activeArtistId);
  Object.defineProperty(ctx, 'renders', { get: () => renders });
  return ctx;
}
function vmFromWorld(w, acc) {
  const groups = w.groups[acc] || {};
  const grouped = new Set(Object.values(groups).flatMap((g) => g.members));
  const songs = ['r1', 'r2', 'r3', 'r4'].filter((id) => !grouped.has(id)).map((id) => ({ id, title: id.toUpperCase(), artworkUrl: `https://img/${id}.jpg` }));
  const rows = Object.entries(groups).map(([id, g]) => ({
    id, title: g.title, releaseType: g.releaseType, isGroup: true,
    // an artless group borrows its first member's cover, as the read model does
    artworkUrl: g.cover || `https://img/${g.members[0]}.jpg`,
    members: g.members.map((m) => ({ id: m, title: m.toUpperCase(), artworkUrl: `https://img/${m}.jpg`, groupId: id })),
  }));
  return { releases: [...rows, ...songs] };
}
// Run `fn` with the clock moved past an undo toast's life.
async function pastTheToast(fn) {
  const real = Date.now;
  const later = real() + TOAST.UNDO_TOAST_MS + 50;
  Date.now = () => later;
  try { return await fn(); } finally { Date.now = real; }
}
function selectFor(ctx, ids, name = 'Home') {
  ctx.discographySelect = { active: true, picked: Object.fromEntries(ids.map((id) => [id, true])), type: 'album', name, error: null, busy: false };
}

// ── the confirm dialog's DOM (the same shim as hard-015 / confirm-modal) ─────
function makeNode(tag) {
  const _attrs = {}; const _children = []; const _handlers = {};
  const node = {
    tagName: (tag || 'div').toUpperCase(), className: '', textContent: '', _attrs, _children, parentNode: null,
    classList: {
      add(...c) { c.forEach((x) => { if (!node.className.split(' ').includes(x)) node.className = `${node.className} ${x}`.trim(); }); },
      remove(...c) { c.forEach((x) => { node.className = node.className.split(' ').filter((y) => y !== x).join(' '); }); },
      contains(x) { return node.className.split(' ').includes(x); },
    },
    setAttribute(k, v) { _attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(_attrs, k) ? _attrs[k] : null; },
    removeAttribute(k) { delete _attrs[k]; },
    appendChild(ch) { ch.parentNode = node; _children.push(ch); return ch; },
    removeChild(ch) { ch.parentNode = null; const i = _children.indexOf(ch); if (i !== -1) _children.splice(i, 1); },
    addEventListener(t, fn) { (_handlers[t] = _handlers[t] || []).push(fn); },
    removeEventListener(t, fn) { if (_handlers[t]) _handlers[t] = _handlers[t].filter((f) => f !== fn); },
    dispatch(t, evt) { (_handlers[t] || []).slice().forEach((fn) => fn(evt)); },
    focus() { if (globalThis.document) globalThis.document.activeElement = node; },
    closest(sel) {
      if (sel !== '[data-action]') return null;
      for (let cur = node; cur; cur = cur.parentNode) if (Object.prototype.hasOwnProperty.call(cur._attrs || {}, 'data-action')) return cur;
      return null;
    },
  };
  return node;
}
function deep(root, pred) {
  const q = [...(root._children || [])];
  while (q.length) { const n = q.shift(); if (pred(n)) return n; q.push(...(n._children || [])); }
  return null;
}
function textOf(root) {
  let s = root.textContent || root.nodeValue || '';
  for (const c of (root._children || [])) s += textOf(c);
  return s;
}
function installConfirmDom() {
  const byId = {};
  const body = makeNode('div');
  const doc = {
    getElementById: (id) => byId[id] || null,
    createElement(tag) {
      const n = makeNode(tag); let id = '';
      Object.defineProperty(n, 'id', { get: () => id, set(v) { if (id) delete byId[id]; id = v; if (v) byId[v] = n; }, configurable: true, enumerable: true });
      return n;
    },
    createTextNode: (t) => ({ nodeValue: String(t), textContent: String(t), _children: [] }),
    body,
    activeElement: null,
    addEventListener() {}, removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  return body;
}
function openConfirm(body) {
  const root = body._children.find((n) => n.id === 'sa-confirm-root');
  return root ? root._children[root._children.length - 1] || null : null;
}
function acceptConfirm(body) {
  const bd = openConfirm(body);
  if (!bd) throw new Error('no confirm open');
  const ok = deep(bd, (n) => (n._attrs || {})['data-action'] === 'confirm-modal-accept');
  bd.dispatch('click', { target: ok });
}
function cancelConfirm(body) {
  const bd = openConfirm(body);
  if (!bd) throw new Error('no confirm open');
  const no = deep(bd, (n) => (n._attrs || {})['data-action'] === 'confirm-modal-cancel');
  bd.dispatch('click', { target: no });
}

// ── a fake main process holding one small world per artist ──────────────────
function world() {
  const groups = { 'acc-mel': {}, 'acc-other': { 'grp-o': { title: 'Other LP', releaseType: 'album', members: ['o1', 'o2'] } } };
  const links = { 'acc-mel': { 9: true }, 'acc-other': { 50: true } }; // id → live
  const pitches = { 'acc-mel': { p1: { id: 'p1' }, p2: { id: 'p2' } }, 'acc-other': { p9: { id: 'p9' } } };
  const trash = {};
  const calls = [];
  let seq = 0;
  // RELEASES WB I-1: the group-create undo reads the catalog from the store
  // (discography.load, the read the screen's own reload makes). `w.loads`
  // counts those reads; `w.failLoad` makes the next ones fail.
  const self = { loads: 0, failLoad: null };
  const api = { v2: {
    discography: {
      load: async (acc) => {
        self.loads += 1;
        if (self.failLoad === 'throw') throw new Error('read failed');
        if (self.failLoad === 'null') return null;
        return rawFromWorld(groups, acc);
      },
    },
    releaseGroups: {
      create: async (acc, payload) => {
        calls.push(['create', acc, payload]);
        seq += 1; const id = seq === 1 ? 'grp-1' : `grp-${seq}`;
        groups[acc][id] = { title: payload.title, releaseType: payload.releaseType, members: payload.memberReleaseIds.slice() };
        return { ok: true, group: { id, memberCount: payload.memberReleaseIds.length } };
      },
      dissolve: async (acc, id) => {
        calls.push(['dissolve', acc, id]);
        if (!groups[acc][id]) return { ok: true, removed: false };
        delete groups[acc][id];
        return { ok: true, removed: true };
      },
    },
    attribution: {
      linkedPosts: async (acc) => { calls.push(['linkedPosts', acc]); return { links: Object.keys(links[acc]).filter((k) => links[acc][k]).map((id) => ({ id: Number(id) })) }; },
      scan: async (acc) => {
        calls.push(['scan', acc]);
        links[acc][9] = true; links[acc][10] = true; links[acc][11] = true; // 9 was already live
        return { ok: true, linked: 3, matches: [{ postId: 1, id: 9 }, { postId: 2, id: 10 }, { postId: 3, id: 11 }] };
      },
      undo: async (acc, id) => { calls.push(['undo', acc, id]); const was = !!links[acc][id]; links[acc][id] = false; return { ok: true, undone: was ? 1 : 0 }; },
    },
    fixes: {
      deletePitchRows: async ({ accountId, pitchIds }) => {
        calls.push(['deletePitchRows', accountId, pitchIds]);
        const token = 'abcdef12';
        trash[token] = { accountId, rows: pitchIds.map((id) => pitches[accountId][id]) };
        for (const id of pitchIds) delete pitches[accountId][id];
        return { ok: true, undoToken: token };
      },
      restorePitchRows: async ({ undoToken }) => {
        calls.push(['restorePitchRows', undoToken]);
        const t = trash[undoToken];
        if (!t) return { ok: false, code: 'not-found' };
        for (const r of t.rows) pitches[t.accountId][r.id] = r;
        delete trash[undoToken];
        return { ok: true };
      },
    },
  } };
  return Object.assign(self, { api, groups, links, pitches, calls, snap: () => JSON.parse(JSON.stringify({ groups, links, pitches })) });
}
// What the read model answers for one artist: the songs r1..r4 not in a
// group, and each group with its members (an artless group borrows its first
// member's cover, as the read model does).
function rawFromWorld(groups, acc) {
  const mine = groups[acc] || {};
  const grouped = new Set(Object.values(mine).flatMap((g) => g.members));
  const song = (id) => ({ id, title: id.toUpperCase(), releaseType: 'single', artworkUrl: `https://img/${id}.jpg` });
  return {
    releases: [
      ...Object.entries(mine).map(([id, g]) => ({
        id, title: g.title, releaseType: g.releaseType, isGroup: true,
        artworkUrl: g.cover || `https://img/${g.members[0]}.jpg`,
        memberCount: g.members.length,
        members: g.members.map(song),
      })),
      ...['r1', 'r2', 'r3', 'r4'].filter((id) => !grouped.has(id)).map(song),
    ],
  };
}
// RELEASES WB I-1: a ctx whose reload is ASYNC, as the real rerenderWithLoad
// is: the list on screen changes only when `settle()` lands the read.
function lateCtx(w, extra = {}) {
  const pending = [];
  const ctx = ctxFor(extra, w);
  ctx._rerenderWithLoad = () => { const acc = ctx.activeArtistId; pending.push(() => { ctx.discography = vmFromWorld(w, acc); }); };
  ctx.settle = () => { while (pending.length) pending.shift()(); };
  return ctx;
}
const callsFor = (calls, acc) => calls.filter((c) => c[1] === acc || (c[1] && c[1].accountId === acc));

function vmWithGroup(extra = {}) {
  const member = (id, more = {}) => ({ id, title: id.toUpperCase(), artworkUrl: null, groupId: 'g1', ...more });
  return {
    releases: [
      { id: 'g1', title: 'Home', releaseType: 'album', isGroup: true, artworkUrl: null, memberCount: 3, members: [member('r1'), member('r2'), member('r3')], ...extra },
      { id: 's9', title: 'Single', releaseType: 'single' },
    ],
  };
}

// ── Group releases ──────────────────────────────────────────────────────────
test('group create: one entry labelled with the count and title; ⌘Z dissolves exactly that group and restores the prior state', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, w);
  selectFor(ctx, ['r1', 'r2', 'r3']);
  const before = w.snap();
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(U.canUndo(), true);
  const t = toasts.find((x) => x.kind === 'success');
  assert.equal(t.text, 'Grouped 3 releases as “Home”.', 'the owner\'s title in curly quotes');
  assert.ok(w.groups['acc-mel']['grp-1']);
  assert.equal(pressCmdZ(), true); await tick(); await tick();
  assert.deepEqual(w.calls.filter((c) => c[0] === 'dissolve'), [['dissolve', 'acc-mel', 'grp-1']]);
  assert.deepEqual(w.snap(), before, 'the prior state is back');
  assert.equal(U.canUndo(), false, 'one undo, then spent');
});

test('group create that re-used an existing group title (the group was updated in place) pushes no undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  w.groups['acc-mel'].g1 = { title: 'Home', releaseType: 'album', members: ['r1', 'r2', 'r3'] };
  w.api.v2.releaseGroups.create = async () => ({ ok: true, group: { id: 'g1', memberCount: 2 } });
  const ctx = ctxFor({ discography: vmWithGroup() });
  ctx.discographySelect = { active: true, picked: { s9: true, r9: true }, type: 'album', name: 'Home', error: null, busy: false };
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(U.canUndo(), false, 'dissolving would delete the group that was there before');
});

test('R10 M7: a group-create undo whose dissolve answers removed: false is refused in its own words, once, and spent', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  w.api.v2.releaseGroups.dissolve = async (acc, id) => { w.calls.push(['dissolve', acc, id]); return { ok: true, removed: false }; };
  toasts.length = 0;
  const r = await U.undoLast();
  assert.equal(r.ok, false);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: that group is no longer there.']]);
  assert.equal(await U.undoLast(), null, 'spent');
  assert.equal(toasts.length, 1);
});

// R10 I1 / RELEASES WB I-1: the group-create undo reads the group from the
// STORE before it dissolves anything (the list on screen may not have caught
// up: here it never reloads), and refuses once (spent, no call) when the
// group no longer has exactly the title and members it was made with, or has
// a cover of its own now.
for (const [what, change, reason] of [
  ['renamed', (g) => { g.title = 'Home (Deluxe)'; }, 'Not undone: that group has changed since.'],
  ['given another member', (g) => { g.members.push('r4'); }, 'Not undone: that group has changed since.'],
  // WB N6: the member set must be the same, not a part of it.
  ['left with fewer members', (g) => { g.members.pop(); }, 'Not undone: that group has changed since.'],
  ['given a cover of its own', (g) => { g.cover = 'data:image/png;base64,AAAA'; }, 'Not undone: that group has a cover of its own now.'],
]) {
  test(`R10 I1: a group ${what} since it was made: ⌘Z refuses once, makes no call, and the group stays (the store decides, not the list on screen)`, async () => {
    const w = world(); globalThis.window = { api: w.api };
    const ctx = lateCtx(w);
    selectFor(ctx, ['r1', 'r2', 'r3']);
    await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
    ctx.settle();
    change(w.groups['acc-mel']['grp-1']); // stored; the screen has not reloaded
    const mid = w.snap();
    toasts.length = 0;
    assert.equal(pressCmdZ(), true); await tick(); await tick();
    assert.equal(w.calls.filter((c) => c[0] === 'dissolve').length, 0, 'nothing dissolved');
    assert.deepEqual(w.snap(), mid);
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', reason]]);
    assert.equal(pressCmdZ(), false, 'spent: the stack is empty');
  });
}

test('R10 I1: a group no longer stored (still on screen): the group-create undo refuses and makes no call', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  delete w.groups['acc-mel']['grp-1']; // gone from the store; the list on screen still shows it
  toasts.length = 0;
  assert.equal((await U.undoLast()).ok, false);
  assert.equal(w.calls.filter((c) => c[0] === 'dissolve').length, 0);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: that group is no longer there.']]);
});

// ── Ungroup (R10 C1: always asks first, never an undo) ─────────────────────
test('R10 C1: ungroup a group with no cover of its own: the confirm asks first, the group goes, and no undo entry is pushed', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  w.groups['acc-mel'].g1 = { title: 'Home', releaseType: 'album', members: ['r1', 'r2', 'r3'] };
  const ctx = ctxFor({ discography: vmWithGroup() });
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'g1', groupTitle: 'Home' } }, ctx, 'click');
  const bd = openConfirm(body);
  assert.ok(bd, 'the confirm opened');
  assert.match(textOf(bd), /Ungroup “Home”\? The songs stay in your catalog\. Only the album or EP is removed\./);
  assert.doesNotMatch(textOf(bd), /cover/, 'the cover sentence only where it applies');
  assert.doesNotMatch(textOf(bd), /—/);
  acceptConfirm(body);
  await p;
  assert.deepEqual(w.calls.filter((c) => c[0] === 'dissolve'), [['dissolve', 'acc-mel', 'g1']]);
  assert.equal(w.groups['acc-mel'].g1, undefined);
  assert.equal(U.canUndo(), false, 'no undo entry');
  assert.equal(pressCmdZ(), false, 'the stack is empty: ⌘Z re-creates nothing');
  assert.equal(w.calls.filter((c) => c[0] === 'create').length, 0);
  assert.equal(toasts.some((t) => /grouped again/.test(t.text)), false);
});

test('R10 C1: cancelling the ungroup confirm writes nothing and pushes nothing', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  w.groups['acc-mel'].g1 = { title: 'Home', releaseType: 'album', members: ['r1', 'r2', 'r3'] };
  const before = w.snap();
  const ctx = ctxFor({ discography: vmWithGroup() });
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'g1', groupTitle: 'Home' } }, ctx, 'click');
  cancelConfirm(body);
  await p;
  assert.deepEqual(w.calls, [], 'no call at all');
  assert.deepEqual(w.snap(), before);
  assert.equal(U.canUndo(), false);
});

test('ungroup a group with its own cover: the confirm says the cover is not kept, and no undo is pushed', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  const ctx = ctxFor({ discography: vmWithGroup({ artworkUrl: 'data:image/png;base64,AAAA' }) });
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'g1', groupTitle: 'Home' } }, ctx, 'click');
  const bd = openConfirm(body);
  assert.ok(bd, 'the confirm opened');
  assert.match(textOf(bd), /The group's own cover is not kept\./);
  assert.doesNotMatch(textOf(bd), /—/);
  acceptConfirm(body);
  await p;
  assert.deepEqual(w.calls.filter((c) => c[0] === 'dissolve'), [['dissolve', 'acc-mel', 'g1']]);
  assert.equal(U.canUndo(), false, 'no undo entry: a re-created group cannot have its cover back');
});

test('ungroup: a cover the group only borrows from a member does not count as its own; it still asks first and pushes no undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  w.groups['acc-mel'].g1 = { title: 'Home', releaseType: 'album', members: ['r1', 'r2', 'r3'] };
  const vm = vmWithGroup({ artworkUrl: 'https://img/a.jpg' });
  vm.releases[0].members[1].artworkUrl = 'https://img/a.jpg';
  const ctx = ctxFor({ discography: vm });
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'g1', groupTitle: 'Home' } }, ctx, 'click');
  assert.ok(openConfirm(body), 'the confirm opened');
  assert.doesNotMatch(textOf(openConfirm(body)), /cover/);
  acceptConfirm(body);
  await p;
  assert.equal(w.groups['acc-mel'].g1, undefined);
  assert.equal(U.canUndo(), false);
});

test('R10 m4: a reader Mac is not offered Ungroup; a writer is', () => {
  const group = vmWithGroup().releases[0];
  const html = (extra) => COMPACT.renderCatalogListTable([group], 'streams', {}, { discographyExpandedGroups: { g1: true }, ...extra });
  assert.match(html({}), /data-action="discography-ungroup"/, 'a writer sees Ungroup');
  assert.doesNotMatch(html({ collectRole: 'reader' }), /discography-ungroup/, 'a reader Mac (collect role)');
  assert.doesNotMatch(html({ editionRole: 'reader' }), /discography-ungroup/, 'a reader Mac (edition)');
  assert.match(html({ collectRole: 'reader' }), /Open Album page/, 'the group page stays reachable');
});

test('ungroup a group this screen cannot see (no members known): it asks first and pushes no undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  const ctx = ctxFor({ discography: { releases: [] } });
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'g1', groupTitle: 'Home' } }, ctx, 'click');
  assert.ok(openConfirm(body));
  assert.doesNotMatch(textOf(openConfirm(body)), /—/);
  acceptConfirm(body);
  await p;
  assert.equal(U.canUndo(), false);
});

// ── RELEASES WB fix wave, commit 1: a group undo decides from what is stored ─
const dissolves = (w) => w.calls.filter((c) => c[0] === 'dissolve');

test('WB I-1 (WB-P1): ⌘Z pressed before the reload lands reads the store, dissolves the new group and says so; never refused for "no longer there"', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = lateCtx(w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.discography.releases.some((r) => r.id === 'grp-1'), false, 'the list on screen has not caught up');
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick(); await tick(); await tick();
  assert.ok(w.loads >= 1, 'the undo read the catalog from the store');
  assert.deepEqual(dissolves(w), [['dissolve', 'acc-mel', 'grp-1']]);
  assert.equal(w.groups['acc-mel']['grp-1'], undefined, 'the new group is gone');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', 'Ungrouped “Home”.']]);
  ctx.settle();
  assert.equal(ctx.discography.releases.some((r) => r.id === 'grp-1'), false);
  assert.equal(pressCmdZ(), false, 'spent');
});

test('WB I-1: the toast\'s own Undo, pressed before the reload lands, does what ⌘Z does', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = lateCtx(w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  toasts.length = 0;
  // The toast's Undo names its entry (undoLast({ id })). Ids count up, so a
  // throwaway entry pushed and run now tells the group entry's id.
  const probe = U.pushUndo({ label: 'probe', undo: async () => true });
  assert.equal((await U.undoLast()).ok, true);
  const r = await U.undoLast({ id: probe - 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(dissolves(w), [['dissolve', 'acc-mel', 'grp-1']]);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', 'Ungrouped “Home”.']]);
});

test('WB I-1 (WB-P2): a cover uploaded on the new group, then ⌘Z before the reload lands: refused in one line; the group and its cover stay', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = lateCtx(w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  ctx.settle(); // the list shows the new group, borrowing r1's cover
  w.api.v2.discography.uploadArtwork = async (acc, id) => { w.calls.push(['upload', acc, id]); w.groups[acc][id].cover = 'data:image/png;base64,OWN'; return { ok: true, artworkUrl: 'data:image/png;base64,OWN' }; };
  await REL.actions['upload-release-cover']({ dataset: { releaseId: 'grp-1' } }, ctx, 'click');
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick(); await tick(); await tick();
  assert.equal(dissolves(w).length, 0, 'nothing dissolved');
  assert.equal(w.groups['acc-mel']['grp-1'].cover, 'data:image/png;base64,OWN', 'the group and its cover stay');
  assert.equal(toasts.length, 1, 'said once');
  assert.notEqual(toasts[0].kind, 'success');
  assert.equal(pressCmdZ(), false, 'spent');
});

test('WB I-1: a cover of its own set in the store (the list on screen still shows the borrowed one): refused, nothing dissolved', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = lateCtx(w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  ctx.settle();
  w.groups['acc-mel']['grp-1'].cover = 'data:image/png;base64,OWN';
  toasts.length = 0;
  assert.equal((await U.undoLast()).ok, false);
  assert.equal(dissolves(w).length, 0);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: that group has a cover of its own now.']]);
});

for (const [how, mode] of [['throws', 'throw'], ['answers nothing', 'null']]) {
  test(`WB I-1: when the catalog read ${how}, the undo refuses in one line, changes nothing and is spent`, async () => {
    const w = world(); globalThis.window = { api: w.api };
    const ctx = ctxFor({}, w);
    selectFor(ctx, ['r1', 'r2']);
    await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
    w.failLoad = mode;
    const mid = w.snap();
    toasts.length = 0;
    assert.equal(pressCmdZ(), true); await tick(); await tick(); await tick();
    assert.equal(dissolves(w).length, 0, 'never guessed');
    assert.deepEqual(w.snap(), mid);
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: the catalog couldn’t be read. Nothing changed.']]);
    assert.equal(pressCmdZ(), false, 'spent');
  });
}

test('WB m2: a title stored NFC and typed decomposed ("Café") is the same title: the undo dissolves it', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const create = w.api.v2.releaseGroups.create;
  w.api.v2.releaseGroups.create = (acc, p) => create(acc, { ...p, title: p.title.normalize('NFC') });
  const ctx = ctxFor({}, w);
  selectFor(ctx, ['r1', 'r2'], 'Café');
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  toasts.length = 0;
  assert.equal((await U.undoLast()).ok, true);
  assert.deepEqual(dissolves(w), [['dissolve', 'acc-mel', 'grp-1']]);
});

test('WB N13 / follow-up 1: when the stored groups cannot be read before the create, the create runs and pushes no undo', async () => {
  for (const mode of ['throw', 'null']) {
    U.clearUndo(); toasts.length = 0;
    const w = world(); globalThis.window = { api: w.api };
    const ctx = ctxFor({}, null);
    delete ctx.discography;
    w.failLoad = mode;
    selectFor(ctx, ['r1', 'r2']);
    await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
    assert.ok(w.groups['acc-mel']['grp-1'], `${mode}: the group was made`);
    assert.equal(toasts.at(-1).text, 'Grouped 2 releases as “Home”.');
    assert.equal(U.canUndo(), false, `${mode}: no undo`);
    assert.equal(pressCmdZ(), false);
  }
});

test('follow-up 1: a create re-using the title of a group stored but not yet on screen pushes no undo; ⌘Z dissolves nothing', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = lateCtx(w);
  // made a moment ago (another create, its reload still in flight): stored, not on screen
  w.groups['acc-mel']['grp-home'] = { title: 'Home', releaseType: 'album', members: ['r3', 'r4'] };
  assert.equal(ctx.discography.releases.some((r) => r.id === 'grp-home'), false);
  // main re-uses a group by its title: it updates that group in place and answers its id
  w.api.v2.releaseGroups.create = async (acc, p) => {
    w.calls.push(['create', acc, p]);
    w.groups[acc]['grp-home'].members = p.memberReleaseIds.slice();
    return { ok: true, group: { id: 'grp-home', memberCount: p.memberReleaseIds.length } };
  };
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(toasts.at(-1).text, 'Grouped 2 releases as “Home”.');
  assert.equal(U.canUndo(), false, 'no undo: dissolving would delete the group that was there before');
  toasts.length = 0;
  assert.equal(pressCmdZ(), false, 'the stack holds nothing for this create');
  await tick(); await tick();
  assert.equal(dissolves(w).length, 0, 'nothing dissolved');
  assert.ok(w.groups['acc-mel']['grp-home'], 'the group stays');
  assert.deepEqual(toasts, []);
});

test('follow-up 1: the same title in another case is the same stored group (no undo)', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = lateCtx(w);
  w.groups['acc-mel']['grp-home'] = { title: 'Home', releaseType: 'album', members: ['r3', 'r4'] };
  selectFor(ctx, ['r1', 'r2'], 'HOME');
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(U.canUndo(), false);
});

test('follow-up 1: with the list on screen unknown, the store decides: a new group gets its undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, null);
  delete ctx.discography;
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  assert.equal(U.canUndo(), true);
});

test('WB I-2 (WB-P3): group "Home", ungroup a different group "Old", then ⌘Z: the stack\'s one line and nothing changes', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  w.groups['acc-mel'].old = { title: 'Old', releaseType: 'album', members: ['r3', 'r4'] };
  const ctx = ctxFor({}, w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'old', groupTitle: 'Old' } }, ctx, 'click');
  acceptConfirm(body); await p;
  const mid = w.snap();
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick(); await tick(); await tick();
  assert.deepEqual(dissolves(w), [['dissolve', 'acc-mel', 'old']], 'only the ungroup the person asked for');
  assert.ok(w.groups['acc-mel']['grp-1'], '"Home" stays');
  assert.deepEqual(w.snap(), mid);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(pressCmdZ(), false, 'spent');
});

test('WB I-2: an older pin entry is not reached past an ungroup either', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  w.groups['acc-mel'].old = { title: 'Old', releaseType: 'album', members: ['r3', 'r4'] };
  const ctx = ctxFor({}, w);
  CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click');
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'old', groupTitle: 'Old' } }, ctx, 'click');
  acceptConfirm(body); await p;
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(PINS.pinsForArtist('acc-mel').length, 1, 'the pin stays');
});

test('WB I-2: a cover change on the release page also ends an older group-create entry', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, w);
  selectFor(ctx, ['r1', 'r2']);
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  w.api.v2.discography.uploadArtwork = async () => ({ ok: true, artworkUrl: 'data:image/png;base64,X' });
  await REL.actions['upload-release-cover']({ dataset: { releaseId: 'r3' } }, ctx, 'click');
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick(); await tick();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(dissolves(w).length, 0);
});

test('WB: a successful ungroup says so in one plain line with no Undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  w.groups['acc-mel'].old = { title: 'Old', releaseType: 'album', members: ['r3', 'r4'] };
  const ctx = ctxFor({}, w);
  const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'old', groupTitle: 'Old' } }, ctx, 'click');
  acceptConfirm(body); await p;
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['success', 'Ungrouped “Old”.']]);
  assert.equal(U.canUndo(), false, 'no Undo');
  assert.equal(pressCmdZ(), false);
});

for (const [how, fail] of [['answers an error', async () => ({ error: 'The group could not be removed.' })], ['throws', async () => { throw new Error('ipc closed'); }]]) {
  test(`WB M23': an ungroup whose dissolve ${how} says so in one error line`, async () => {
    const w = world(); globalThis.window = { api: w.api };
    const body = installConfirmDom();
    w.groups['acc-mel'].old = { title: 'Old', releaseType: 'album', members: ['r3', 'r4'] };
    w.api.v2.releaseGroups.dissolve = fail;
    const ctx = ctxFor({}, w);
    const p = CAT.actions['discography-ungroup']({ dataset: { groupId: 'old', groupTitle: 'Old' } }, ctx, 'click');
    acceptConfirm(body); await p;
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].kind, 'error');
    assert.ok(w.groups['acc-mel'].old, 'the group stays');
    assert.equal(U.canUndo(), false);
  });
}

test('WB: every toast of the catalog handlers puts the owner\'s title in curly quotes', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'music', 'catalog', 'handlers.js'), 'utf8');
  assert.doesNotMatch(src, /"\$\{title\}"/, 'no straight quotes around a title');
});

test('WB N15: a Mac that may not write gets no Undo on a pitch delete it could not undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  const ctx = ctxFor({ editionRole: 'reader' });
  const p = PIT.actions['pitch-row-delete']({ dataset: { pitchIds: 'p1' } }, ctx, 'click');
  acceptConfirm(body); await p;
  assert.equal(toasts.at(-1).text, 'Pitch deleted.');
  assert.equal(pressCmdZ(), false, 'no entry was pushed, so ⌘Z has nothing to say');
  assert.equal(w.calls.filter((c) => c[0] === 'restorePitchRows').length, 0);
});

test('WB N12: a scan undo whose links were all already removed says so, once, and is spent', async () => {
  const w = world(); globalThis.window = { api: w.api };
  await scanned(w);
  w.links['acc-mel'][10] = false; w.links['acc-mel'][11] = false; // removed elsewhere meanwhile
  toasts.length = 0;
  const r = await U.undoLast();
  assert.equal(r.ok, false, 'not reported as done');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Those links were already removed.']]);
  assert.equal(await U.undoLast(), null, 'spent');
});

// ── Pin to Today (catalog head and release page) ────────────────────────────
test('catalog pin then ⌘Z removes the new pin; unpin then ⌘Z puts it back; the other artist\'s pins are untouched', async () => {
  PINS.addPin({ accountId: 'acc-other', kind: 'screen', ref: 'music:catalog', label: 'Music › Catalog', route: 'music', section: 'catalog' });
  const other = JSON.stringify(PINS.pinsForArtist('acc-other'));
  const ctx = ctxFor();
  const before = PINS.listPins().length;
  CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click');
  const mine = PINS.pinsForArtist('acc-mel');
  assert.equal(mine.length, 1);
  assert.equal(toasts.at(-1).text, 'Pinned to Today. Pins stay on this Mac.');
  assert.equal(pressCmdZ(), true); await tick();
  assert.equal(PINS.pinsForArtist('acc-mel').length, 0, 'the pin made for Elias is gone');
  assert.equal(JSON.stringify(PINS.pinsForArtist('acc-other')), other, 'the other artist untouched');
  assert.equal(PINS.listPins().length, before);

  CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click');
  const saved = PINS.pinsForArtist('acc-mel')[0];
  CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click'); // unpin
  assert.equal(PINS.pinsForArtist('acc-mel').length, 0);
  assert.equal(toasts.at(-1).text, 'Removed from Today.');
  assert.equal(pressCmdZ(), true); await tick();
  const back = PINS.pinsForArtist('acc-mel');
  assert.equal(back.length, 1);
  const strip = ({ id, ...rest }) => rest;
  assert.deepEqual(strip(back[0]), strip(saved), 'the same pin, same day pinned');
  assert.equal(JSON.stringify(PINS.pinsForArtist('acc-other')), other);
});

test('release page pin then ⌘Z: removePin is called with the new pin id', async () => {
  const ctx = ctxFor();
  REL.actions['release-pin-today']({ dataset: { releaseId: 'rel-7', releaseTitle: 'Home' } }, ctx, 'click');
  const pin = PINS.pinsForArtist('acc-mel')[0];
  assert.equal(pin.ref, 'rel-7');
  assert.equal((await U.undoLast()).ok, true);
  assert.equal(PINS.listPins().some((p) => p.id === pin.id), false);
});

test('a pin already taken off Today elsewhere: the undo is refused in plain words, once, and spent', async () => {
  const ctx = ctxFor();
  REL.actions['release-pin-today']({ dataset: { releaseId: 'rel-7', releaseTitle: 'Home' } }, ctx, 'click');
  PINS.removePin(PINS.pinsForArtist('acc-mel')[0].id);
  toasts.length = 0;
  const r = await U.undoLast();
  assert.equal(r.ok, false);
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: that pin is no longer on Today.']]);
  assert.equal(await U.undoLast(), null, 'spent: nothing runs again');
  assert.equal(toasts.length, 1);
});

// A clock for `new Date()` only (the undo stack's Date.now stays real).
async function onDay(iso, fn) {
  const Real = Date;
  class Fixed extends Real { constructor(...a) { if (a.length) super(...a); else super(iso); } static now() { return Real.now(); } }
  globalThis.Date = Fixed;
  try { return await fn(); } finally { globalThis.Date = Real; }
}

test('R10 M5: two pins made on different days, both unpinned later: each ⌘Z puts its pin back with its own first day', async () => {
  const ctx = ctxFor();
  await onDay('2026-11-01T09:00:00.000Z', () => CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click'));
  await onDay('2026-11-03T09:00:00.000Z', () => REL.actions['release-pin-today']({ dataset: { releaseId: 'rel-7', releaseTitle: 'Home' } }, ctx, 'click'));
  const days = () => Object.fromEntries(PINS.pinsForArtist('acc-mel').map((p) => [p.ref, p.pinnedAt]));
  const before = days();
  assert.deepEqual(before, { 'music:catalog': '2026-11-01T09:00:00.000Z', 'rel-7': '2026-11-03T09:00:00.000Z' });
  U.clearUndo();
  await onDay('2026-11-17T12:00:00.000Z', async () => {
    CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click');
    REL.actions['release-pin-today']({ dataset: { releaseId: 'rel-7', releaseTitle: 'Home' } }, ctx, 'click');
    assert.deepEqual(days(), {});
    assert.equal(pressCmdZ(), true); await tick();
    assert.equal(pressCmdZ(), true); await tick();
  });
  assert.deepEqual(days(), before, 'both pins back, each with the day it was first pinned');
});

test('R10 M20: a re-pin that finds the pin already on Today pushes no undo, so ⌘Z cannot take the older pin away', async () => {
  const ctx = ctxFor();
  REL.actions['release-pin-today']({ dataset: { releaseId: 'rel-7', releaseTitle: 'Home' } }, ctx, 'click');
  CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click');
  U.clearUndo();
  const pins = JSON.stringify(PINS.listPins());
  for (const press of [
    () => { blindReads = 1; REL.actions['release-pin-today']({ dataset: { releaseId: 'rel-7', releaseTitle: 'Home' } }, ctx, 'click'); },
    () => { blindReads = 1; CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click'); },
  ]) {
    toasts.length = 0;
    press(); // the page missed the pin; addPin finds it (created: false)
    assert.equal(toasts.at(-1).text, 'Pinned to Today. Pins stay on this Mac.');
    assert.equal(U.canUndo(), false, 'no undo entry');
    assert.equal(pressCmdZ(), false);
    assert.equal(JSON.stringify(PINS.listPins()), pins, 'the older pin stays');
  }
});

// ── Attribution scan ────────────────────────────────────────────────────────
test('attribution scan: ⌘Z undoes only the links the scan newly made, for the artist it ran for', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({ currentReleaseId: 'rel-1', releaseDetail: { markerDraft: '#home', markerDraftReleaseId: 'rel-1' } });
  const before = w.snap();
  await REL.actions['attribution-scan']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.equal(toasts.at(-1).text, 'Linked 2 posts to #home.');
  assert.equal(pressCmdZ(), true); await tick(); await tick();
  assert.deepEqual(w.calls.filter((c) => c[0] === 'undo').map((c) => [c[1], c[2]]), [['acc-mel', 10], ['acc-mel', 11]]);
  const live = (links) => Object.fromEntries(Object.entries(links).map(([a, m]) => [a, Object.keys(m).filter((k) => m[k]).sort()]));
  assert.deepEqual(live(w.snap().links), live(before.links), 'the same links are live as before; link 9 (live before the scan) stays linked');
  assert.equal(toasts.at(-1).text, 'Removed 2 links.');
  assert.deepEqual(callsFor(w.calls, 'acc-other'), [], 'nothing was asked of the other artist');
});

async function scanned(w, extra = {}) {
  const ctx = ctxFor({ currentReleaseId: 'rel-1', releaseDetail: { markerDraft: '#home', markerDraftReleaseId: 'rel-1' }, ...extra });
  await REL.actions['attribution-scan']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  return ctx;
}

test('R10 M15: a scan undo that removes only some links is not reported as done; the line reads right with one left', async () => {
  const w = world(); globalThis.window = { api: w.api };
  await scanned(w);
  const undo = w.api.v2.attribution.undo;
  w.api.v2.attribution.undo = async (acc, id) => (id === 11 ? { ok: false } : undo(acc, id));
  toasts.length = 0;
  const r = await U.undoLast();
  assert.equal(r.ok, false, 'a partial undo is not done');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Only 1 of 2 links was removed. 1 link is still linked.']]);
  assert.equal(await U.undoLast(), null, 'spent');
});

test('R10 m2: a link already removed elsewhere is not counted as removed by the scan undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  await scanned(w);
  w.links['acc-mel'][11] = false; // removed from the linked-post list meanwhile
  toasts.length = 0;
  const r = await U.undoLast();
  assert.equal(r.ok, true, 'every link the scan made is off again');
  assert.equal(toasts.at(-1).text, 'Removed 1 link.', 'only the one this undo took off is counted');
});

test('R10 M16: a Mac that lost write rights before ⌘Z gets no scan undo: refused once, no call', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = await scanned(w);
  ctx.editionRole = 'reader';
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(w.calls.filter((c) => c[0] === 'undo').length, 0);
  assert.equal(pressCmdZ(), false, 'spent');
});

test('R10 M22: when the "links before" read fails, the scan pushes no undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  w.api.v2.attribution.linkedPosts = async () => ({ error: 'read failed' });
  await scanned(w);
  assert.equal(w.calls.filter((c) => c[0] === 'scan').length, 1, 'the scan ran');
  assert.equal(toasts.at(-1).text, 'Linked 3 posts to #home.');
  assert.equal(U.canUndo(), false, 'nothing can say which links are new');
  assert.equal(pressCmdZ(), false);
  assert.equal(w.calls.filter((c) => c[0] === 'undo').length, 0);
});

test('attribution re-scan with no new links pushes no undo', async () => {
  const w = world(); globalThis.window = { api: w.api };
  w.links['acc-mel'][10] = true; w.links['acc-mel'][11] = true;
  _ls.set('sa_release_marker:rel-1', '#home');
  const ctx = ctxFor({ currentReleaseId: 'rel-1', releaseDetail: {} });
  await REL.actions['attribution-rescan']({ dataset: { releaseId: 'rel-1' } }, ctx, 'click');
  assert.equal(w.calls.filter((c) => c[0] === 'scan').length, 1, 'the re-scan ran');
  assert.equal(U.canUndo(), false);
  assert.doesNotMatch(toasts.at(-1).text, /—/);
});

// ── Delete a pitch row ──────────────────────────────────────────────────────
test('pitch delete: ⌘Z restores the rows through restorePitchRows with the token', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  const ctx = ctxFor({ playlisting: {}, playlistingArtistId: 'acc-mel' });
  const before = w.snap();
  const p = PIT.actions['pitch-row-delete']({ dataset: { pitchIds: 'p1,p2' } }, ctx, 'click');
  acceptConfirm(body);
  await p;
  assert.equal(w.pitches['acc-mel'].p1, undefined);
  assert.equal(toasts.at(-1).text, 'Pitch deleted.');
  assert.equal(pressCmdZ(), true); await tick(); await tick();
  assert.deepEqual(w.calls.filter((c) => c[0] === 'restorePitchRows'), [['restorePitchRows', 'abcdef12']]);
  assert.deepEqual(w.snap(), before);
});

test('R10 M17: the pitch entry keeps the artist it was made for, even when the artist changed while the delete ran', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  const ctx = ctxFor();
  const del = w.api.v2.fixes.deletePitchRows;
  w.api.v2.fixes.deletePitchRows = async (a) => { const r = await del(a); ctx.activeArtistId = 'acc-other'; return r; };
  const p = PIT.actions['pitch-row-delete']({ dataset: { pitchIds: 'p1' } }, ctx, 'click');
  acceptConfirm(body);
  await p;
  ctx.activeArtistId = 'acc-mel'; // back on the artist the pitch was deleted from
  assert.equal(U.canUndo(), true, 'the entry belongs to Elias, not to the artist on screen when it was pushed');
  assert.equal((await U.undoLast()).ok, true);
  assert.ok(w.pitches['acc-mel'].p1, 'the row is back under Elias');
});

test('R10 M18: restorePitchRowsByToken on a Mac without write rights makes no call', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const r = await PIT.restorePitchRowsByToken('abcdef12', ctxFor({ editionRole: 'reader' }));
  assert.equal(r.ok, false);
  assert.equal(w.calls.length, 0);
});

test('R10 M18: a Mac that lost write rights before ⌘Z gets no pitch restore', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const body = installConfirmDom();
  const ctx = ctxFor();
  const p = PIT.actions['pitch-row-delete']({ dataset: { pitchId: 'p1' } }, ctx, 'click');
  acceptConfirm(body);
  await p;
  ctx.editionRole = 'reader';
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(w.calls.filter((c) => c[0] === 'restorePitchRows').length, 0);
});

test('a restore the main process refuses is said once in its own words, with no em dash, and spent', async () => {
  const w = world(); globalThis.window = { api: w.api };
  w.api.v2.fixes.restorePitchRows = async () => ({ ok: false, code: 'backup-failed' });
  const body = installConfirmDom();
  const ctx = ctxFor();
  const p = PIT.actions['pitch-row-delete']({ dataset: { pitchId: 'p1' } }, ctx, 'click');
  acceptConfirm(body);
  await p;
  toasts.length = 0;
  const r = await U.undoLast();
  assert.equal(r.ok, false);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].kind, 'error');
  assert.doesNotMatch(toasts[0].text, /—/);
  assert.match(toasts[0].text, /^Not undone: /);
  assert.equal(await U.undoLast(), null);
  assert.equal(toasts.length, 1);
});

// ── the shared rules, met by this screen's entries ──────────────────────────
test('a failing undo ({ ok: false }) says the stack\'s one line and leaves the data as it was', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, w);
  ctx.discographySelect = { active: true, picked: { r1: true, r2: true }, type: 'ep', name: 'Home', error: null, busy: false };
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  w.api.v2.releaseGroups.dissolve = async () => ({ ok: false });
  const mid = w.snap();
  toasts.length = 0;
  await U.undoLast();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', FAILED]]);
  assert.deepEqual(w.snap(), mid);
  assert.equal(await U.undoLast(), null);
});

// R10 I3 and I1/I2: one action of each kind this screen undoes. `act` makes the
// change for Elias and answers the ctx; `calls` names the writes its undo makes.
const KINDS = [
  ['pin', async (w) => { const ctx = ctxFor(); CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click'); return ctx; },
    () => PINS.pinsForArtist('acc-mel').length === 1],
  ['scan', async (w) => scanned(w), (w) => w.calls.filter((c) => c[0] === 'undo').length === 0],
  ['group create', async (w) => { const ctx = ctxFor({}, w); selectFor(ctx, ['r1', 'r2']); await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click'); return ctx; },
    (w) => w.calls.filter((c) => c[0] === 'dissolve').length === 0 && !!w.groups['acc-mel']['grp-1']],
  ['pitch delete', async (w) => {
    const body = installConfirmDom(); const ctx = ctxFor();
    const p = PIT.actions['pitch-row-delete']({ dataset: { pitchIds: 'p1' } }, ctx, 'click');
    acceptConfirm(body); await p; return ctx;
  }, (w) => w.calls.filter((c) => c[0] === 'restorePitchRows').length === 0 && !w.pitches['acc-mel'].p1],
];

for (const [kind, act, untouched] of KINDS) {
  test(`R10 I3 (${kind}): after an artist switch ⌘Z refuses the entry once in the stack's words, spends it and writes nothing`, async () => {
    const w = world(); globalThis.window = { api: w.api };
    const ctx = await act(w);
    assert.equal(U.canUndo(), true);
    ctx.activeArtistId = 'acc-other';
    toasts.length = 0;
    assert.equal(pressCmdZ(), true); await tick(); await tick();
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
    assert.ok(untouched(w), 'nothing was undone');
    ctx.activeArtistId = 'acc-mel';
    assert.equal(pressCmdZ(), false, 'spent: switching back does not bring it back');
    assert.ok(untouched(w));
  });

  test(`R10 I1/I2 (${kind}): once the toast's time is up, ⌘Z refuses the entry once and makes no call`, async () => {
    const w = world(); globalThis.window = { api: w.api };
    await act(w);
    toasts.length = 0;
    await pastTheToast(async () => {
      assert.equal(U.canUndo(), false);
      assert.equal(pressCmdZ(), true); await tick(); await tick();
    });
    assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
    assert.ok(untouched(w), 'nothing was undone');
    assert.equal(pressCmdZ(), false, 'spent');
  });
}

test('R10 I1/I2: the time limit is the life of the Undo toast', () => {
  assert.equal(TOAST.UNDO_TOAST_MS, 10000);
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'music', 'undo-entry.js'), 'utf8');
  assert.match(src, /ttlMs: UNDO_TOAST_MS/);
});

test('an entry whose artist is gone is refused once in plain words and spent; nothing is written', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({ discography: { releases: [] } });
  ctx.discographySelect = { active: true, picked: { r1: true, r2: true }, type: 'album', name: 'Home', error: null, busy: false };
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  ctx.workspace.artists = ctx.workspace.artists.filter((a) => a.id !== 'acc-mel');
  toasts.length = 0;
  assert.equal(pressCmdZ(), true); await tick();
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(w.calls.filter((c) => c[0] === 'dissolve').length, 0);
  assert.equal(pressCmdZ(), false, 'spent: the stack is empty');
  assert.equal(toasts.length, 1);
});

test('a Mac that turned reader before ⌘Z gets no undo of a write it can no longer make', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({ discography: { releases: [] } });
  ctx.discographySelect = { active: true, picked: { r1: true, r2: true }, type: 'album', name: 'Home', error: null, busy: false };
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  ctx.editionRole = 'reader';
  assert.equal(U.canUndo(), false);
  await U.undoLast();
  assert.equal(w.calls.filter((c) => c[0] === 'dissolve').length, 0);
});

test('⌘Z behind an open modal layer does nothing and keeps the entry', async () => {
  const w = world(); globalThis.window = { api: w.api };
  const ctx = ctxFor({}, w);
  ctx.discographySelect = { active: true, picked: { r1: true, r2: true }, type: 'album', name: 'Home', error: null, busy: false };
  await CAT.actions['discography-group-create']({ dataset: {} }, ctx, 'click');
  const id = FL.pushLayer({ root: SHEET, opener: null, onClose: () => {}, modal: true });
  toasts.length = 0;
  assert.equal(pressCmdZ(), false); await tick();
  assert.equal(w.calls.filter((c) => c[0] === 'dissolve').length, 0);
  assert.equal(U.canUndo(), true, 'the entry is kept');
  assert.deepEqual(toasts, []);
  FL.popLayer(id, { restoreFocus: false });
  assert.equal(pressCmdZ(), true); await tick(); await tick();
  assert.equal(w.calls.filter((c) => c[0] === 'dissolve').length, 1);
});

test('⌘Z while an aria-modal dialog is open in the page does nothing and keeps the entry', async () => {
  const ctx = ctxFor();
  CAT.actions['catalog-pin-today']({ dataset: {} }, ctx, 'click');
  const dlg = { isConnected: true, closest: () => null };
  globalThis.document = { querySelectorAll: (sel) => (sel === '[aria-modal="true"]' ? [dlg] : []), activeElement: BODY };
  assert.equal(pressCmdZ(), false); await tick();
  assert.equal(PINS.pinsForArtist('acc-mel').length, 1);
  assert.equal(U.canUndo(), true);
  delete globalThis.document;
  assert.equal(pressCmdZ(), true); await tick();
  assert.equal(PINS.pinsForArtist('acc-mel').length, 0);
});

test('no music overlay joins the focus stack with an edit: the stack\'s own modal rule is the only guard', () => {
  const files = [];
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (n.name.endsWith('.js')) files.push(p); } };
  walk(path.join(SOCIAL, 'screens', 'music'));
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /\b(pushLayer|watchLayer)\s*\(/, path.relative(SOCIAL, f));
    assert.doesNotMatch(src, /from '[^']*core\/undo-stack\.js'[\s\S]*\bundoLast\s*\(/, `${path.relative(SOCIAL, f)} runs no undo of its own`);
  }
});

test('the screen makes no second undo: every Undo it offers for these actions comes from the stack', () => {
  const read = (...p) => fs.readFileSync(path.join(SOCIAL, 'screens', 'music', ...p), 'utf8');
  const rel = read('release', 'handlers.js');
  assert.doesNotMatch(rel, /_undoScanBatch\(/, 'the old scan toast Undo is gone');
  const cat = read('catalog', 'handlers.js');
  assert.doesNotMatch(cat, /only the album\/EP rollup is removed/);
  assert.doesNotMatch(cat, /is grouped again/, 'R10 C1: no ungroup undo and no re-create toast');
  const pit = read('pitching', 'handlers.js');
  assert.doesNotMatch(pit, /onClick: \(\) => \{ restorePitchRowsByToken/);
});
