'use strict';

// tests/r19-d-content-fixwave.test.js — 1.9 Plan D, Content Tasks 0-4 review
// fix wave (reports/CONTENT-C1-review.md I-1 to I-4; C-1 is pinned by
// tests/screen-ctx-contract.test.js, I-5 by opt-u9 U9/18):
//   I-1 on a capped list the field draws no count, so the window line carries
//       the one uploads count with its "+"; a complete list keeps the count;
//   I-2 a token change keeps the count's live region (the same node, its
//       words updated), so the change is announced;
//   I-3 the window follows the scope THROUGH THE SCREEN (the registered
//       render and the route loader), not only through syncContentWindow;
//   I-4 the saved view's More menu closes on Esc (focus back on More) and on
//       Tab; after Delete focus goes to the field, never <body>.
//
// One document for the file: Content's keydown listener binds once.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument } = require('./helpers/kit-dom');
const { ROWS, contentUniverseFixture } = require('./opt-w2-u22-fixture.cjs');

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

let VIEW; let F; let RAIL; let EV; let SS; let SV; let U; let H; let SCR; let MN; let SA;
const doc = new KitDocument();
test.before(async () => {
  globalThis.__SA_TOAST_SPY__ = () => {};
  VIEW = await import(url('screens', 'content', 'view.js'));
  F = await import(url('screens', 'content', 'filters.js'));
  RAIL = await import(url('screens', 'content', 'rail.js'));
  await import(url('screens', 'content', 'posts.js'));
  H = await import(url('screens', 'content', 'handlers.js'));
  await import(url('screens', 'content', 'index.js'));
  SCR = await import(url('core', 'screens.js'));
  EV = await import(url('core', 'events.js'));
  SS = await import(url('core', 'scope-state.js'));
  SV = await import(url('core', 'saved-views.js'));
  U = await import(url('core', 'undo-stack.js'));
  MN = await import(url('core', 'markup-nodes.js'));
  SA = await import(url('screens', 'content', 'search-all.js'));
  globalThis.document = doc;
  H.initContentKeyboard();
});
test.after(() => { delete globalThis.localStorage; delete globalThis.__SA_TOAST_SPY__; delete globalThis.document; });
test.beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  U.clearUndo();
  SV.__resetSavedViewsForTest();
});

const NOW = Date.parse('2026-09-22T15:00:00Z');
const render = (ctx) => VIEW.renderContentView(null, ctx);

// The screen's render writes the document synchronously (as the app's does).
function paint(ctx) {
  for (const c of [...doc.body.children]) doc.body.removeChild(c);
  for (const n of MN.nodesFromMarkup(render(ctx), doc)) doc.body.appendChild(n);
}

async function fixtureCtx({ preset = '28d', vm = null } = {}) {
  const universe = vm || await contentUniverseFixture();
  const scope = SS.scopeFor(preset, NOW);
  const ctx = {
    route: 'content',
    activeArtistId: 'artist-1',
    contentView: 'posts',
    contentFilters: { ...F.syncContentWindow(F.initContentFilters(), scope), view: 'posts' },
    contentRail: RAIL.initContentRail(),
    contentUniverse: universe,
    globalScope: scope,
    scope,
  };
  ctx._render = () => paint(ctx);
  H.initContentClickAway(ctx);
  paint(ctx);
  return ctx;
}

function target(data = {}) {
  return { dataset: { ...data }, getAttribute: (n) => (n.startsWith('data-') ? (data[n.slice(5)] ?? null) : null), classList: { contains: () => false }, closest: () => null };
}

async function runAction(name, data, ctx) {
  const fn = EV.getRegisteredAction(name, 'content');
  assert.equal(typeof fn, 'function', `${name} is registered for Content`);
  await fn(target(data), ctx, 'click');
  await new Promise((r) => setImmediate(r));
}

const rollOf = (el) => { const r = el && el.querySelector('.kit-roll'); return r ? r.getAttribute('data-roll') : null; };
const windowLine = () => { const l = doc.querySelector('[data-window-line]'); return l ? l.textContent : ''; };
const key = (k, extra = {}) => doc.fire('keydown', { key: k, target: doc.activeElement || doc.body, ...extra });

// ── I-1 ─────────────────────────────────────────────────────────────────────

test('I-1: a capped list draws no field count; the window line carries the one count with its "+"', async () => {
  const vm = await contentUniverseFixture({ rows: ROWS.slice(0, 3), total: 6 });
  assert.equal(vm.complete, false);
  await fixtureCtx({ preset: 'all', vm });
  assert.ok(doc.getElementById('content-filter-count') == null, 'no second count without its "+"');
  assert.match(windowLine(), /^3\+ uploads · /);
});

test('I-1: a complete list keeps the field count and the window line has no "+"', async () => {
  await fixtureCtx({ preset: 'all' });
  assert.ok(doc.getElementById('content-filter-count'), 'the field count is drawn');
  assert.match(windowLine(), /^6 uploads · /);
});

// ── I-2 ─────────────────────────────────────────────────────────────────────

test('I-2: a token change keeps the same count node and updates its words', async () => {
  const ctx = await fixtureCtx({ preset: 'all' });
  const before = doc.getElementById('content-filter-count');
  const was = rollOf(before);
  assert.ok(before && was, 'a count to start with');
  await runAction('content-filter-add', { key: 'platform', value: 'tiktok' }, ctx);
  const after = doc.getElementById('content-filter-count');
  assert.ok(after === before, 'the live region is carried across the render, not re-inserted');
  assert.notEqual(rollOf(after), was, 'its words changed');
  assert.equal(rollOf(after), String(F.countFor(ctx.contentFilters, ctx.contentUniverse, F.visiblePosts(ctx.contentFilters, ctx.contentUniverse)).n));
});

// ── I-3 ─────────────────────────────────────────────────────────────────────

test('I-3: the registered screen draws the window the scope says, 90 days then 7 days', async () => {
  const vm = await contentUniverseFixture();
  const screen = SCR.getScreen('content');
  const state = { ...SCR.getScreenMeta('content').stateInit, route: 'content', activeArtistId: 'artist-1', contentUniverse: vm, globalScope: SS.scopeFor('90d', NOW) };
  const ctx = { route: 'content', activeArtistId: 'artist-1', scope: state.globalScope };
  let html = screen.render(state, ctx);
  assert.match(html, /data-window-line><span[^>]*>[^<]*<\/span> · Last 90 days of readings/);
  state.globalScope = SS.scopeFor('7d', NOW);
  const ctx2 = { route: 'content', activeArtistId: 'artist-1', scope: state.globalScope };
  html = screen.render(state, ctx2);
  assert.match(html, /data-window-line><span[^>]*>[^<]*<\/span> · Last 7 days of readings/);
});

test('I-3: the route loader moves the stored window to the scope', async () => {
  const vm = await contentUniverseFixture();
  const state = {
    ...SCR.getScreenMeta('content').stateInit,
    route: 'content', activeArtistId: 'artist-1', contentUniverse: vm,
    contentFilters: F.syncContentWindow(F.initContentFilters(), SS.scopeFor('90d', NOW)),
    globalScope: SS.scopeFor('7d', NOW),
    _render() {},
  };
  await H.loadContentChassis(state);
  assert.equal(state.contentFilters.win, '7d');
});

// ── I-4 ─────────────────────────────────────────────────────────────────────

async function withOpenViewMenu() {
  const ctx = await fixtureCtx({ preset: 'all' });
  await runAction('content-filter-add', { key: 'platform', value: 'tiktok' }, ctx);
  await runAction('content-filter-save-view', {}, ctx);
  assert.ok(ctx.contentActiveView || doc.querySelector('[data-action="content-view-more"]'), 'a saved view is active');
  await runAction('content-view-more', {}, ctx);
  assert.equal(ctx.contentViewMenu, true);
  const item = doc.querySelector('#content-view-more-menu [role="menuitem"]');
  assert.ok(item, 'the menu is open');
  item.focus();
  return ctx;
}

test('I-4: Esc closes the More menu and returns focus to More', async () => {
  const ctx = await withOpenViewMenu();
  const ev = key('Escape');
  assert.equal(ctx.contentViewMenu, false);
  assert.ok(doc.getElementById('content-view-more-menu') == null);
  assert.equal(ev.defaultPrevented, true);
  const a = doc.activeElement;
  assert.ok(a && a.getAttribute('data-action') === 'content-view-more', 'focus is on More');
});

test('I-4: Tab closes the More menu', async () => {
  const ctx = await withOpenViewMenu();
  key('Tab');
  assert.equal(ctx.contentViewMenu, false);
  assert.ok(doc.getElementById('content-view-more-menu') == null);
});

// CONTENT-LL item 5 (supersedes "focus goes to the field"): after Delete,
// focus goes to the saved views control, never into the text field (where ⌘Z
// would undo typing instead of the delete).
test('I-4 / LL item 5: after Delete focus goes to the saved views control, not <body> and not the field', async () => {
  const ctx = await withOpenViewMenu();
  const del = doc.querySelector('#content-view-more-menu [data-action="content-view-delete"]');
  assert.ok(del, 'a Delete item');
  await runAction('content-view-delete', { view: del.getAttribute('data-view') }, ctx);
  const a = doc.activeElement;
  assert.ok(a && a !== doc.body, 'focus is somewhere');
  assert.notEqual(a.id, 'content-filter-input', 'not in the filter field');
  assert.equal(a.tagName, 'BUTTON');
  assert.ok(a.closest('.kit-filter__views') || a.getAttribute('data-action') === 'content-view-more', `the saved views control (${a.getAttribute('data-action')} ${a.textContent})`);
});

// ── C3 review fix wave (reports/CONTENT-C3-review.md I-1, M-6) ──────────────
// I-1 (controller ruling b): while the list is capped the window line's count
// is its own live region; the one rerender carries it across full renders the
// same way it carries the field's count. Exactly one live count node exists at
// any time: the field's while the list is complete, the window line's while it
// is capped.

const liveCounts = () => {
  const nodes = [];
  const field = doc.getElementById('content-filter-count');
  if (field) nodes.push(field);
  const line = doc.querySelector('[data-window-line]');
  for (const n of (line ? line.querySelectorAll('[aria-live]') : [])) nodes.push(n);
  return nodes;
};
const tick = () => new Promise((r) => setTimeout(r, 5));

test('C3 I-1: a capped list has one live count, in the window line, with its "+"', async () => {
  const vm = await contentUniverseFixture({ rows: ROWS.slice(0, 3), total: 6 });
  await fixtureCtx({ preset: 'all', vm });
  const live = liveCounts();
  assert.equal(live.length, 1, 'exactly one live count node');
  assert.equal(live[0].getAttribute('aria-live'), 'polite');
  assert.equal(live[0].getAttribute('aria-atomic'), 'true');
  assert.equal(live[0].textContent, '3+ uploads');
  assert.ok(live[0].id !== 'content-filter-count', 'the window line holds it, not the field');
});

test('C3 I-1: a complete list has one live count, the field\'s; the window line count is not live', async () => {
  await fixtureCtx({ preset: 'all' });
  const live = liveCounts();
  assert.equal(live.length, 1, 'exactly one live count node');
  assert.equal(live[0].id, 'content-filter-count');
  assert.match(windowLine(), /^6 uploads · /);
});

test('C3 I-1: a token change on a capped list keeps the one live node and updates its words', async () => {
  const vm = await contentUniverseFixture({ rows: ROWS.slice(0, 3), total: 6 });
  const ctx = await fixtureCtx({ preset: 'all', vm });
  const [before] = liveCounts();
  assert.equal(before.textContent, '3+ uploads');
  await runAction('content-filter-add', { key: 'platform', value: 'tiktok' }, ctx);
  const live = liveCounts();
  assert.equal(live.length, 1, 'still one live count node');
  assert.ok(live[0] === before, 'the live region is carried across the render, not re-inserted');
  assert.equal(live[0].textContent, '1+ uploads');
  assert.match(windowLine(), /^1\+ uploads · /);
});

test('C3 I-1: a caption search that reads the list to complete hands over to the field\'s count, never two', async () => {
  const vm = await contentUniverseFixture({ rows: ROWS.slice(0, 3), total: 6 });
  const ctx = await fixtureCtx({ preset: 'all', vm });
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, o) => ({
            accountId: 'artist-1', total: 6,
            posts: ROWS.slice(o.offset || 0, (o.offset || 0) + o.limit).map((r) => ({ ...r })),
            aggregates: null,
            window: { anchorDate: '2026-09-21', anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: '2026-09-21' },
          }),
        },
        personas: { list: async () => ({ personas: [] }) },
      },
      accounts: { list: async () => ({ accounts: [], revision: 1 }) },
    },
  };
  const counts = [];
  const paint0 = ctx._render;
  ctx._render = () => { paint0(); counts.push(liveCounts().length); };
  try {
    await runAction('content-filter-add', { key: 'caption', value: 'dubré' }, ctx);
    await SA.captionSearchSettled();
    assert.equal(ctx.contentUniverse.complete, true, 'the search read everything');
    assert.ok(doc.getElementById('content-filter-count'), 'the field count takes over');
    await tick();
    const live = liveCounts();
    assert.equal(live.length, 1, 'one live count node');
    assert.equal(live[0].id, 'content-filter-count');
    assert.match(live[0].textContent.replace(/\s+/g, ' '), /\d+ (post|posts|upload|uploads)$/);
    assert.ok(counts.length >= 2 && counts.every((n) => n === 1), `one live count after every render (${counts.join(',')})`);
  } finally {
    ctx._render = paint0;
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  }
});

test('C3 I-1: the hand-over puts the field count in empty, and its words follow a moment later', async () => {
  const vm = await contentUniverseFixture({ rows: ROWS.slice(0, 3), total: 6 });
  const ctx = await fixtureCtx({ preset: 'all', vm });
  assert.ok(doc.getElementById('content-window-count'), 'capped: the window line holds the live count');
  ctx.contentUniverse = await contentUniverseFixture(); // read to complete
  const fn = EV.getRegisteredAction('content-grid-more', 'content');
  fn(target({}), ctx, 'click'); // one synchronous full render
  const handed = doc.getElementById('content-filter-count');
  assert.ok(handed, 'the field count takes over');
  assert.equal(handed.textContent, '', 'inserted empty, so its words are announced when they arrive');
  assert.equal(liveCounts().length, 1, 'never two live counts');
  await tick();
  assert.ok(doc.getElementById('content-filter-count') === handed, 'the same node');
  assert.match(handed.textContent, /6 posts?$|\d+ (posts?|uploads?)$/);
  assert.match(windowLine(), /^6 uploads · /);
});

test('C3 M-6: closing the More menu with More itself returns focus to More', async () => {
  const ctx = await withOpenViewMenu();
  await runAction('content-view-more', {}, ctx);
  assert.equal(ctx.contentViewMenu, false);
  assert.ok(doc.getElementById('content-view-more-menu') == null, 'the menu is closed');
  const a = doc.activeElement;
  assert.ok(a && a.getAttribute('data-action') === 'content-view-more', 'focus is on More');
});

// ── Content whole-branch fix wave (reports/CONTENT-WB-review.md I-2, I-3) ───
// The saved view's More menu is a focus layer while it is open: ⌘Z does
// nothing behind it, Esc closes it (focus on More), Tab is not held (it
// closes the menu, focus on More, the browser moves on) and the kit menu's
// arrows still move between its items (from the review's probe
// wb-viewmenu-undo).

const cmdZ = () => U.handleUndoKey({ key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: doc.activeElement || doc.body, preventDefault() {} }, { doc });

test('WB I-2: ⌘Z does nothing while the More menu is open; after Esc it runs', async () => {
  await withOpenViewMenu();
  let ran = 0;
  U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  assert.equal(cmdZ(), false, 'the menu has the keys');
  await tick();
  assert.equal(ran, 0, 'nothing ran');
  assert.equal(U.canUndo(), true, 'the entry stays');
  key('Escape');
  assert.ok(doc.getElementById('content-view-more-menu') == null);
  assert.equal(cmdZ(), true);
  await tick();
  assert.equal(ran, 1, 'it runs once the menu is closed');
});

test('WB I-3: Tab is not held: it closes the menu, focus on More, and the browser moves on', async () => {
  const ctx = await withOpenViewMenu();
  const ev = key('Tab');
  assert.equal(ev.defaultPrevented, false, 'not trapped');
  assert.equal(ctx.contentViewMenu, false);
  assert.ok(doc.getElementById('content-view-more-menu') == null);
  const a = doc.activeElement;
  assert.ok(a && a.getAttribute('data-action') === 'content-view-more', 'focus is on More');
  let ran = 0;
  U.pushUndo({ label: 'y', undo: async () => { ran += 1; return true; } });
  assert.equal(cmdZ(), true, 'the closed menu holds nothing');
  await tick();
  assert.equal(ran, 1);
});

test('WB I-2: the arrow keys still move between the menu items', async () => {
  const XT = await import(url('components', 'xtabs-keys.js'));
  XT.initXtabsKeys();
  await withOpenViewMenu();
  const items = [...doc.querySelectorAll('#content-view-more-menu [role="menuitem"]')];
  assert.equal(items.length, 2);
  items[0].focus();
  key('ArrowDown');
  assert.equal(doc.activeElement, items[1], 'ArrowDown moves to Delete');
  key('ArrowUp');
  assert.equal(doc.activeElement, items[0], 'ArrowUp moves back to Rename…');
});
