'use strict';

// tests/r19-d-content-filter-field.test.js — 1.9 Plan D, Content Task 4: the
// K4 filter field replaces Content's five toolbar menus (Scope, Type, Sort,
// Cards show, Search captions). Tokens map onto the one filter store
// (screens/content/filter-field.js); the order is also a visible K2
// segmented beside the window line (S1b) and both always agree; the window
// line counts uploads, the field counts posts (S5); saved views go through
// the shared store (Task 2's views.js).
//
// Read against the code: the kit segmented is role="tablist" / role="tab" /
// aria-selected (controller ruling: the tests assert the kit's roles, not the
// plan's radiogroup); the DOM double cannot match an attribute selector with
// a space in its value, so controls are found by aria-label in code.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');
const { contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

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
let VIEW; let F; let FF; let RAIL; let EV; let SS; let SV; let U;
test.before(async () => {
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  VIEW = await import(url('screens', 'content', 'view.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  FF = await import(url('screens', 'content', 'filter-field.js'));
  RAIL = await import(url('screens', 'content', 'rail.js'));
  await import(url('screens', 'content', 'posts.js'));
  await import(url('screens', 'content', 'handlers.js'));
  EV = await import(url('core', 'events.js'));
  SS = await import(url('core', 'scope-state.js'));
  SV = await import(url('core', 'saved-views.js'));
  U = await import(url('core', 'undo-stack.js'));
});
test.after(() => { delete globalThis.localStorage; delete globalThis.__SA_TOAST_SPY__; });
test.beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  toasts.length = 0;
  U.clearUndo();
  SV.__resetSavedViewsForTest();
});

const NOW = Date.parse('2026-09-22T15:00:00Z');

async function fixtureCtx({ view = 'posts', preset = '28d' } = {}) {
  const vm = await contentUniverseFixture();
  const scope = SS.scopeFor(preset, NOW);
  const ctx = {
    route: 'content',
    activeArtistId: 'artist-1',
    contentView: view,
    contentFilters: { ...F.syncContentWindow(F.initContentFilters(), scope), view },
    contentRail: RAIL.initContentRail(),
    contentUniverse: vm,
    globalScope: scope,
    scope,
    _render() {},
  };
  return ctx;
}

const render = (ctx) => VIEW.renderContentView(null, ctx);

async function mountCtx(ctx) {
  const doc = new KitDocument();
  await mount(doc, render(ctx));
  ctx._doc = doc;
  // The screen's own render is a no-op here; the harness redraws once after
  // each action (a fresh body), so two draws never interleave.
  ctx._remount = async () => { for (const c of [...doc.body.children]) doc.body.removeChild(c); await mount(doc, render(ctx)); };
  return doc;
}

const byLabel = (doc, sel, label) => [...doc.querySelectorAll(sel)].find((el) => el.getAttribute('aria-label') === label) || null;

function target(data = {}, extra = {}) {
  return { dataset: { ...data }, getAttribute: (n) => (n.startsWith('data-') ? (data[n.slice(5)] ?? null) : null), classList: { contains: () => false }, closest: () => null, ...extra };
}

async function runAction(name, data, ctx, eventType = 'click', t = null) {
  const fn = EV.getRegisteredAction(name, 'content');
  assert.equal(typeof fn, 'function', `${name} is registered for Content`);
  await fn(t || target(data), ctx, eventType);
  await new Promise((r) => setImmediate(r));
  if (ctx._remount) await ctx._remount();
}

// The count's number is a kit roll (digit cells): read its data-roll and the noun.
function countText(doc) {
  const c = doc.getElementById('content-filter-count');
  const roll = c && c.querySelector('.kit-roll');
  const noun = c && c.querySelector('.kit-filter__noun');
  return roll ? `${roll.getAttribute('data-roll')}${noun ? noun.textContent : ''}` : (c ? c.textContent : '');
}

const sortValues = (ctx) => FF.tokensFromStore(ctx.contentFilters).filter((t) => t.key === 'sort').map((t) => t.value);

test('five dropdowns are gone; one field with the live count', async () => {
  const ctx = await fixtureCtx();
  const html = render(ctx);
  assert.doesNotMatch(html, /data-action="cmenu"/);
  assert.doesNotMatch(html, /content-search-input|data-action="sortchip"/);
  const doc = new KitDocument();
  await mount(doc, html);
  assert.ok(doc.getElementById('content-filter-input'), 'the field input');
  const n = F.countFor(ctx.contentFilters, ctx.contentUniverse, F.visiblePosts(ctx.contentFilters, ctx.contentUniverse));
  assert.equal(n.unit.startsWith('post'), true);
  assert.match(countText(doc), new RegExp(`^${n.n} ${n.unit}$`));
});

test('typing "insta" suggests Platform: Instagram; adding it filters', async () => {
  const ctx = await fixtureCtx();
  assert.equal(FF.suggestFor('insta', ctx.contentUniverse)[0].label, 'Platform: Instagram');
  await runAction('content-filter-add', { key: 'platform', value: 'instagram' }, ctx);
  assert.deepEqual(ctx.contentFilters.plats, ['instagram']);
  assert.ok(F.visiblePosts(ctx.contentFilters, ctx.contentUniverse).every((p) => p.bp === 'instagram'));
});

test('an empty draft offers platforms, a sort and a figure first', () => {
  const v = { platforms: ['instagram', 'tiktok'], posts: [], accounts: [] };
  assert.deepEqual(FF.suggestFor('', v).slice(0, 4).map((s) => s.label),
    ['Platform: Instagram', 'Platform: TikTok', 'Sort: Best vs usual', 'Show: Views']);
  assert.deepEqual(FF.suggestFor('', v).slice(4).map((s) => s.label), ['Type:', 'Account:', 'Caption:']);
});

test('the starter list is drawn for the empty draft (hidden until focus)', async () => {
  const ctx = await fixtureCtx();
  const doc = await mountCtx(ctx);
  const list = doc.getElementById('content-filter-list');
  assert.ok(list && list.hasAttribute('data-starters'));
  assert.match(list.textContent, /Platform: Instagram/);
});

test('a second Sort token replaces the first', async () => {
  const ctx = await fixtureCtx();
  await runAction('content-filter-add', { key: 'sort', value: 'attention' }, ctx);
  await runAction('content-filter-add', { key: 'sort', value: 'newest' }, ctx);
  assert.deepEqual(sortValues(ctx), ['newest']);
});

test('the order is a visible control beside the window line and agrees with the token', async () => {
  const ctx = await fixtureCtx({ preset: '28d' });
  let doc = await mountCtx(ctx);
  const seg = byLabel(doc, '[role="tablist"]', 'Order');
  assert.ok(seg, 'the Order segmented');
  assert.deepEqual([...seg.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim()), ['Newest', 'Best vs usual', 'Needs attention']);
  assert.equal(seg.querySelector('[aria-selected="true"]').textContent.trim(), 'Best vs usual');
  await runAction('content-sort', { value: 'attention' }, ctx);
  assert.equal(ctx.contentFilters.order, 'attention');
  assert.deepEqual(sortValues(ctx), ['attention']);
  await runAction('content-filter-add', { key: 'sort', value: 'newest' }, ctx);
  doc = ctx._doc;
  assert.equal(byLabel(doc, '[role="tablist"]', 'Order').querySelector('[aria-selected="true"]').textContent.trim(), 'Newest');
  await runAction('content-sort', { value: 'best' }, ctx);
  assert.deepEqual(sortValues(ctx), [], 'the window default removes the Sort token');
});

test('the Table view has no order control (its headers sort)', async () => {
  const ctx = await fixtureCtx({ view: 'table' });
  const doc = await mountCtx(ctx);
  assert.equal(!!byLabel(doc, '[role="tablist"]', 'Order'), false);
});

test('the window line counts uploads; the field counts posts; the grid head drops its count', async () => {
  const ctx = await fixtureCtx({ preset: '28d' });
  const doc = await mountCtx(ctx);
  const uploads = F.visiblePosts(ctx.contentFilters, ctx.contentUniverse).length;
  assert.match(doc.querySelector('[data-window-line]').textContent,
    new RegExp(`^${uploads} uploads · Last 28 days of readings, ending Sep 21`));
  assert.equal(!!doc.querySelector('.ctnt-grid__n'), false);
});

test('the input node and count survive typing (patched in place)', async () => {
  const ctx = await fixtureCtx();
  const doc = await mountCtx(ctx);
  const input = doc.getElementById('content-filter-input');
  const count = doc.getElementById('content-filter-count');
  input.value = 'insta';
  const fn = EV.getRegisteredAction('content-filter-input', 'content');
  await fn(input, ctx, 'input');
  assert.ok(doc.getElementById('content-filter-input') === input, 'the same input node');
  assert.ok(doc.getElementById('content-filter-count') === count, 'the same count node');
  assert.equal(ctx.contentFilterDraft, 'insta');
  const list = doc.getElementById('content-filter-list');
  assert.ok(list && !list.hasAttribute('hidden'));
  assert.match(list.textContent, /Platform: Instagram/);
});

test('Save view saves under the suggested name and draws it as the active view', async () => {
  const ctx = await fixtureCtx({ preset: '90d' });
  await mountCtx(ctx);
  await runAction('content-filter-add', { key: 'platform', value: 'tiktok' }, ctx);
  await runAction('content-filter-save-view', {}, ctx);
  const doc = ctx._doc;
  const chip = [...doc.querySelectorAll('[data-action="content-filter-apply-view"]')].find((b) => b.getAttribute('aria-pressed') === 'true');
  assert.ok(chip, 'the saved view is the active one');
  assert.equal(chip.textContent.trim(), 'Platform: TikTok');
  assert.equal(doc.getElementById('content-view-name').value, 'Platform: TikTok');
  assert.ok(byLabel(doc, 'button', 'More for this view'));
  assert.equal(!!doc.querySelector('[data-action="content-filter-save-view"]'), false, 'no Save view while a view is active');
});

test('rename from the name row; a refusal is shown in words', async () => {
  const ctx = await fixtureCtx({ preset: '90d' });
  await mountCtx(ctx);
  await runAction('content-filter-add', { key: 'platform', value: 'tiktok' }, ctx);
  await runAction('content-filter-save-view', {}, ctx);
  const id = ctx.contentViewNaming.id;
  ctx._doc.getElementById('content-view-name').value = 'TikTok only';
  await runAction('content-view-rename', {}, ctx, 'click', ctx._doc.querySelector('[data-action="content-view-rename"]'));
  assert.equal(SV.listViews('content', 'artist-1')[0].name, 'TikTok only');
  assert.equal(ctx.contentViewNaming, null);
  ctx.contentViewNaming = { id, name: '' };
  await ctx._remount();
  ctx._doc.getElementById('content-view-name').value = '   ';
  await runAction('content-view-rename', {}, ctx, 'click', ctx._doc.querySelector('[data-action="content-view-rename"]'));
  assert.ok(ctx._doc.querySelector('.ctnt-filter__err'), 'the store\'s refusal is on screen');
});

test('Clear removes every token and the order goes back to the window default', async () => {
  const ctx = await fixtureCtx();
  await runAction('content-filter-add', { key: 'platform', value: 'instagram' }, ctx);
  await runAction('content-filter-add', { key: 'sort', value: 'attention' }, ctx);
  await runAction('content-filter-clear', {}, ctx);
  assert.deepEqual(FF.tokensFromStore(ctx.contentFilters), []);
  assert.equal(ctx.contentFilters.order, 'best');
});

test('remove takes one token away', async () => {
  const ctx = await fixtureCtx();
  await runAction('content-filter-add', { key: 'platform', value: 'instagram' }, ctx);
  await runAction('content-filter-add', { key: 'platform', value: 'tiktok' }, ctx);
  await runAction('content-filter-remove', { key: 'platform', value: 'instagram' }, ctx);
  assert.deepEqual(ctx.contentFilters.plats, ['tiktok']);
});

test('date words point to the top bar and never make a token', () => {
  const vm = { posts: [], accounts: [] };
  assert.equal(FF.suggestFor('since release', vm)[0].label, 'Set the range in the top bar');
  assert.equal(FF.suggestFor('since release', vm).some((s) => s.key === 'date'), false);
  assert.equal(FF.tokenFor('range', 'x'), null);
});

test('a word that names nothing is offered as a caption search', () => {
  const s = FF.suggestFor('lantern', { posts: [], accounts: [] });
  assert.deepEqual(s.map((x) => x.label), ['Caption: lantern']);
});
