'use strict';

// tests/r19-d-content-views.test.js — 1.9 Plan D, Content Task 2: saved
// views through the shared store (core/saved-views.js). Content keeps no key
// of its own; a view is filters and scope only (never the Sort token, the
// view switch, the table sort or the page). screens/content/views.js is
// Content's calls into the store; screens/content/filter-field.js maps the
// filter store to tokens and back.
//
// Read against the code (the plan was written before the store):
//   · the scope lives in ctx.globalScope (actions receive the app state as
//     ctx; build-ctx hands screens the same value as ctx.scope), so the plan's
//     `ctx.state.globalScope` is `ctx.globalScope` here;
//   · the list holds 24 views (VIEW_LIMITS.perList), so the 25th save is the
//     refused one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key(i) { return Array.from(m.keys())[i] ?? null; },
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
    clear() { m.clear(); },
  };
}

const toasts = [];
let SV; let SS; let U; let V; let FF; let F;

test.before(async () => {
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  SV = await import(url('core', 'saved-views.js'));
  SS = await import(url('core', 'scope-state.js'));
  U = await import(url('core', 'undo-stack.js'));
  V = await import(url('screens', 'content', 'views.js'));
  FF = await import(url('screens', 'content', 'filter-field.js'));
  F = await import(url('screens', 'content', 'filters.js'));
});
test.after(() => { delete globalThis.localStorage; delete globalThis.__SA_TOAST_SPY__; });
test.beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  toasts.length = 0;
  U.clearUndo();
  SV.__resetSavedViewsForTest();
});

const NOW = Date.parse('2026-11-16T15:00:00Z');
const TT = { key: 'platform', value: 'tiktok', label: 'Platform: TikTok' };
const BEST = { key: 'sort', value: 'best', label: 'Sort: Best vs usual' };

function setTokens(ctx, tokens) {
  ctx.contentFilters = FF.applyTokens(ctx.contentFilters, tokens);
}

function fixtureCtx({ accountId = 'acc-mel', view = 'posts', tokens = [], scope = null } = {}) {
  const ctx = {
    activeArtistId: accountId,
    contentView: view,
    contentFilters: { ...F.initContentFilters(), view },
    contentUniverse: null,
    globalScope: scope,
    _render() {},
  };
  setTokens(ctx, tokens);
  return ctx;
}

test('a saved view keeps the filters and the scope, never the sort or the view', () => {
  const ctx = fixtureCtx({ accountId: 'acc-mel', view: 'table', tokens: [TT, { key: 'sort', value: 'newest', label: 'Sort: Newest' }], scope: SS.scopeFor('90d', NOW) });
  const r = V.saveContentView(ctx, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.view.name, 'Platform: TikTok');
  assert.deepEqual(r.view.tokens, [TT]);
  assert.deepEqual(r.view.scope, { preset: '90d' });
  assert.equal(r.view.screen, 'content');
  assert.equal(JSON.stringify(SV.listViews('content', 'acc-mel')).includes('table'), false);
  assert.equal(JSON.stringify(SV.listViews('content', 'acc-mel')).includes('sort'), false);
});

test('the token mapping round-trips through the filter store', () => {
  const toks = [TT, { key: 'type', value: 'Reel', label: 'Type: Reel' }, { key: 'caption', value: 'tour', label: 'Caption: tour' }, { key: 'show', value: 'views', label: 'Show: Views' }];
  const fs1 = FF.applyTokens(F.initContentFilters(), toks);
  assert.deepEqual(fs1.plats, ['tiktok']);
  assert.deepEqual(fs1.types, ['Reel']);
  assert.equal(fs1.q, 'tour');
  assert.equal(fs1.show, 'views');
  assert.deepEqual(FF.tokensFromStore(fs1).map((t) => `${t.key}=${t.value}`).sort(),
    ['caption=tour', 'platform=tiktok', 'show=views', 'type=Reel']);
  assert.equal(V.CONTENT_SCREEN, 'content');
  assert.deepEqual(V.viewTokens([TT, BEST]), [TT]);
});

test('applying a view sets its filters and range and leaves sort and view alone', () => {
  const ctx = fixtureCtx({ accountId: 'acc-mel', view: 'posts', tokens: [TT, BEST], scope: SS.scopeFor('90d', NOW) });
  const { view } = V.saveContentView(ctx, { now: NOW });
  setTokens(ctx, [{ key: 'sort', value: 'newest', label: 'Sort: Newest' }]);
  ctx.contentFilters.view = 'calendar';
  ctx.globalScope = null;
  assert.equal(V.applyContentView(ctx, view.id, { now: NOW }), true);
  assert.deepEqual(FF.tokensFromStore(ctx.contentFilters).map((t) => `${t.key}=${t.value}`).sort(), ['platform=tiktok', 'sort=newest']);
  assert.equal(ctx.contentFilters.view, 'calendar');
  assert.equal(SS.scopePresetOf(ctx.globalScope), '90d');
  assert.equal(toasts.at(-1).text, 'View applied. Range set to last 90 days.');
});

test('applying a view whose range is the current one says only "View applied."', () => {
  const ctx = fixtureCtx({ tokens: [TT], scope: SS.scopeFor('28d', NOW) });
  const { view } = V.saveContentView(ctx, { now: NOW });
  setTokens(ctx, []);
  assert.equal(V.applyContentView(ctx, view.id, { now: NOW }), true);
  assert.equal(toasts.at(-1).text, 'View applied.');
  assert.equal(V.applyContentView(ctx, 'view-gone', { now: NOW }), false);
});

test('the field is told which view is on, ignoring the sort token', () => {
  const ctx = fixtureCtx({ accountId: 'acc-mel', tokens: [TT], scope: null });
  const { view } = V.saveContentView(ctx, { now: NOW });
  setTokens(ctx, [TT, { key: 'sort', value: 'newest', label: 'Sort: Newest' }]);
  assert.deepEqual(V.fieldViewsFor(ctx), { views: [{ id: view.id, name: 'Platform: TikTok' }], activeView: view.id });
});

test('views are per artist', () => {
  V.saveContentView(fixtureCtx({ accountId: 'acc-mel', tokens: [TT] }), { now: NOW });
  assert.deepEqual(V.fieldViewsFor(fixtureCtx({ accountId: 'acc-delia', tokens: [] })).views, []);
});

test('rename refuses a blank name in the store words; delete has the store undo', async () => {
  const ctx = fixtureCtx({ accountId: 'acc-mel', tokens: [TT] });
  const { view } = V.saveContentView(ctx, { now: NOW });
  assert.equal(V.renameContentView(ctx, view.id, '  ').text, 'A view needs a name.');
  assert.equal(V.renameContentView(ctx, view.id, 'TikTok quarter').view.name, 'TikTok quarter');
  V.deleteContentView(ctx, view.id);
  assert.equal(toasts.at(-1).text, 'View deleted: TikTok quarter.');
  assert.equal(toasts.filter((t) => /View deleted/.test(t.text)).length, 1, 'Content adds no toast of its own');
  assert.equal((await U.undoLast()).ok, true);
  assert.equal(SV.listViews('content', 'acc-mel')[0].name, 'TikTok quarter');
});

test('a full list says so in the store words and keeps the tokens', () => {
  for (let i = 0; i < 24; i += 1) SV.saveView({ screen: 'content', accountId: 'acc-mel', name: `V${i}`, tokens: [TT], scope: null }, { now: NOW + i });
  const ctx = fixtureCtx({ accountId: 'acc-mel', tokens: [TT] });
  assert.equal(V.saveContentView(ctx, { now: NOW }).text, 'This screen holds 24 saved views. Delete one to save another.');
  assert.deepEqual(FF.tokensFromStore(ctx.contentFilters), [TT]);
});

test('Content makes no key of its own', () => {
  assert.doesNotMatch(read('renderer/social/screens/content/views.js'), /localStorage|content\.views/);
  assert.doesNotMatch(read('renderer/social/screens/content/filter-field.js'), /localStorage|content\.views/);
});
