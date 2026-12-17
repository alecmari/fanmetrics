'use strict';

// tests/roster-screen.test.js — the Roster screen's registration, loader and
// actions.
//
// 2026-09-25 optimize-16 w2b1 (u210): REWRITTEN with the Roster rebuild
// (DESIGN-1.6 §5.10). The V5 placard wall it pinned (manager-only gate,
// fixture coverage dots and momentum traces, the reach level, the compare
// rail and its four actions, the org strip) is deleted: it only ever drew on
// test data (AUDIT-PLAN "Roster"). The new screen's read model and view are
// pinned in tests/opt-w2-u210-roster-readmodel.test.js and
// tests/opt-w2-u210-roster-view.test.js; this file keeps the wiring.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let screensReg; let eventsReg; let handlers; let adapter; let shellMod;

test.before(async () => {
  screensReg = await import(rendererUrl('core/screens.js'));
  eventsReg = await import(rendererUrl('core/events.js'));
  handlers = await import(rendererUrl('screens/roster/handlers.js'));
  adapter = await import(rendererUrl('screens/roster/adapter.js'));
  await import(rendererUrl('screens/roster/index.js'));
  shellMod = await import(rendererUrl('layout/shell.js'));
});

const BLOCK = {
  ok: true,
  now: '2026-09-25T15:00:00.000Z',
  windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: false } },
  artists: [{
    id: 'a1', name: 'Elias Thorne', names: 1, accounts: 1, up: null, asOf: '2026-09-21',
    followers: { ok: false, reason: 'no_readings', rows: [], narrow: [], wide: [] },
    listeners: { state: 'absent', reason: 'not_collected' }, streams: { state: 'absent', reason: 'not_collected' },
    topPost: { state: 'none' }, postsThisWeek: { state: 'none', perPlatform: [] }, errors: {},
  }],
};

test('the Roster is open to every role (DESIGN-1.6 §5.1): canSeeRoster never locks it', () => {
  for (const p of [{ modeId: 'manager' }, { modeId: 'artist' }, null]) assert.equal(adapter.canSeeRoster(p, null), true);
});

test('index.js registers the roster screen with render + load and declares the ctx keys it threads itself', () => {
  const entry = screensReg.getScreen('roster');
  assert.ok(entry, 'roster screen registered');
  assert.equal(typeof entry.render, 'function');
  assert.equal(typeof entry.load, 'function');
  // 2026-09-27 optimize-16 W2 integration: + rosterJump (the jump card open under a row, §4.5).
  assert.deepEqual([...entry.ctxKeys].sort(), ['org', 'rosterData', 'rosterJump']);
});

test('index.js registers the roster actions; the retired compare/select actions are gone', () => {
  for (const a of ['roster-retry', 'roster-present']) assert.ok(eventsReg.hasRegisteredAction(a), `${a} registered`);
  for (const a of ['roster-compare-pin', 'roster-compare-toggle', 'roster-compare-clear']) {
    assert.equal(Object.prototype.hasOwnProperty.call(handlers.actions, a), false, `${a} retired`);
  }
});

test('registered render: no data yet → the skeleton at final geometry; data → the table; state.org still threads', () => {
  const entry = screensReg.getScreen('roster');
  const ctx = {};
  const loading = entry.render({}, ctx);
  assert.match(loading, /data-rst-state="loading"/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /<table class="rst-table">/, 'the skeleton is the real table geometry');
  const ctx2 = {};
  const html = entry.render({ rosterData: { status: 'ready', block: BLOCK }, org: { name: 'Acme' } }, ctx2);
  assert.match(html, /data-rst-state="ready"/);
  assert.equal(ctx2.org.name, 'Acme');
  assert.match(html, /Not enough readings in this window/);
});

test('load(): reads the roster block, the collection status and the hidden spans; a failed read is a typed error', async () => {
  const calls = [];
  globalThis.window = { api: {
    v2: { workspace: { load: async () => { calls.push('ws'); return { artists: [], roster: BLOCK }; } },
      hiddenSpans: { list: async (id) => { calls.push('spans:' + id); return { ok: true, spans: [] }; } } },
    collection: { status: async (id) => { calls.push('status:' + id); return { artists: [] }; } },
  } };
  try {
    const state = { mediaCache: {} };
    await handlers.load(state);
    assert.equal(state.rosterData.status, 'ready');
    assert.equal(state.rosterData.block, BLOCK);
    assert.deepEqual(calls.sort(), ['spans:a1', 'status:null', 'ws']);
    globalThis.window.api.v2.workspace.load = async () => { throw new Error('boom'); };
    const s2 = {};
    await handlers.load(s2);
    assert.equal(s2.rosterData.status, 'error');
    const s3 = { rosterData: state.rosterData };
    await handlers.load(s3);
    assert.equal(s3.rosterData.status, 'ready', 'a failed refresh keeps the last good block on screen');
    assert.equal(s3.rosterData.refreshError, 'read_failed');
  } finally {
    delete globalThis.window;
  }
});

test('roster-retry reloads; roster-present navigates through navigateTo (Present when registered, else Reports › weekly)', async () => {
  // 2026-09-25 optimize-16 w2b1 (fix round): roster-present used to write
  // ctx.route by hand, skipping the history push, the state clear and the
  // retired-route guard. It now goes through the router: Present's own
  // enterPresent (roster mode) when that screen is registered, otherwise
  // navigateTo('explore') with the Report segment and the weekly preset seeded
  // after the clear.
  let reloaded = 0;
  const ctx = { _rerenderWithLoad: () => { reloaded += 1; } };
  handlers.actions['roster-retry']({ dataset: {} }, ctx, 'click');
  assert.equal(reloaded, 1);
  assert.equal(ctx.rosterData.status, 'loading');
  handlers.actions['roster-retry']({ dataset: {} }, ctx, 'keydown');
  assert.equal(reloaded, 1, 'non-click events are ignored');
  const c2 = {
    route: 'roster', notice: null, retiredNotice: null, drillStack: [],
    activity: { open: false, data: null, loading: false },
    _rerenderWithLoad: async () => { reloaded += 1; },
  };
  await handlers.actions['roster-present']({ dataset: {} }, c2, 'click');
  if (screensReg.hasScreen('present')) {
    assert.equal(c2.route, 'present');
    assert.equal(c2.presentSession && c2.presentSession.mode, 'roster');
  } else {
    assert.equal(c2.route, 'explore');
    assert.equal(c2.exploreSeg, 'report');
    assert.equal(c2.exploreRpt && c2.exploreRpt.preset, 'weekly', 'the weekly preset is seeded');
    assert.ok(Array.isArray(c2.exploreRpt.picks) && c2.exploreRpt.picks.length > 0);
    assert.equal(c2.exploreRpt.windowDays, 7);
  }
  const src = require('fs').readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/roster/handlers.js'), 'utf8')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /ctx\.route\s*=/, 'no route written by hand');
  assert.match(src, /navigateTo\(ctx, 'explore'/);
  assert.match(src, /enterPresent\(ctx, \{ mode: 'roster'/);
});

test('weeklyReportSeed: the composer state with the weekly preset (feature-detected)', async () => {
  const seed = await handlers.weeklyReportSeed(null);
  assert.ok(seed, 'Reports ships a weekly preset today');
  assert.equal(seed.preset, 'weekly');
  assert.equal(seed.savedId, null);
  assert.equal(seed.windowDays, 7);
});

test('nav: the roster route item is still declared, label "Roster", icon "users"', () => {
  const item = shellMod.NAV_ITEMS.find((i) => i.route === 'roster');
  assert.ok(item, 'roster nav item present');
  assert.equal(item.label, 'Roster');
  assert.equal(item.iconName, 'users');
});
