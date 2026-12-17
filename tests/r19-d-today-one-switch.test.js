'use strict';

// tests/r19-d-today-one-switch.test.js — 1.9 Plan D, Today Task 3: one artist
// switch, press-only chips, the dock's kit combobox.
//
// The shell's menu (`#wsmenu`, layout/shell.js) is the one place an artist is
// chosen. Today keeps no second menu, no menu keys and no menu rung on its
// Escape ladder; the shell's choice reaches the board through Today's load
// (`initBoard({ activeArtistId })`). Today's own info chips open on a press
// only (R68), and the dock's category filter is the kit's combobox.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BOARDS_KEY = 'today.boards.v1';
const ARTISTS = [{ id: 'ws-a', name: 'Artist A' }, { id: 'ws-b', name: 'Artist B' }];

const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
const TIMERS = {
  setTimeout: (fn, ms, ...a) => unref(realSetTimeout(fn, ms, ...a)),
  setInterval: (fn, ms, ...a) => unref(realSetInterval(fn, ms, ...a)),
};

function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

let U; let P; let H; let doc; let storage; let restore;
let iidSeq = 500;
let fresh = 0;

test.before(async () => {
  U = await import(url('core', 'undo-stack.js'));
  P = await import(url('screens', 'today', 'persistence.js'));
});
test.afterEach(() => { if (restore) { restore(); restore = null; } U.clearUndo(); });

function boardOf(ws, tpls) {
  return { ws, items: tpls.map((tpl) => { iidSeq += 1; return { iid: tpl + '#' + iidSeq, tpl, size: '2x1', cfg: {} }; }) };
}

async function boot(boards) {
  doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  const record = { v: 1, lv: P.BOARD_LAYOUT_VERSION, seq: iidSeq, chrome: 'hairline', chromeBy: {}, boards: {}, mig: [] };
  for (const b of boards) record.boards[b.ws] = b.items;
  storage = memoryStorage({ [BOARDS_KEY]: JSON.stringify(record) });
  restore = install(doc, { localStorage: storage, ...TIMERS });
  fresh += 1;
  H = await import(url('screens', 'today', 'handlers.js') + '?one-switch=' + fresh);
  U.clearUndo();
  H.initBoard({ artists: ARTISTS, activeArtistId: boards[0].ws });
  return H;
}

const raw = () => storage.getItem(BOARDS_KEY);
const tplsOf = () => H.boardSnapshot().items.map((x) => x.tpl);
const iidOf = (tpl) => H.boardSnapshot().items.find((x) => x.tpl === tpl).iid;
// What Today's route `load(state)` does with the shell's choice
// (screens/today/index.js): the board VM carries `state.activeArtistId`.
const shellPicks = (app, ws) => { app.activeArtistId = ws; H.initBoard({ artists: ARTISTS, activeArtistId: app.activeArtistId }); };

test('Today no longer carries a second artist menu or its keys', () => {
  const src = read('renderer/social/screens/today/workspace.js') + read('renderer/social/screens/today/handlers.js');
  assert.doesNotMatch(src, /getElementById\('wsmenu'\)|getElementById\('wsbtn'\)|wsMenuKeyAction|renderSwitcherHTML/);
  assert.doesNotMatch(src, /openWsMenu|closeWsMenu|paintWsMenu|wsOpen|closest\('#wsw'\)/);
  assert.doesNotMatch(src, /const CHEVRON/);
});

test('Today’s board verbs keep `ws` and drop `wsmenu` and `wsadd`', async () => {
  await boot([boardOf('ws-a', ['release'])]);
  assert.equal(typeof H.boardActions.ws, 'function');
  assert.equal(H.boardActions.wsmenu, undefined);
  assert.equal(H.boardActions.wsadd, undefined);
});

test('Escape on the board with no carry and no sheet leaves edit mode (no artist-menu rung first)', async () => {
  await boot([boardOf('ws-a', ['release', 'posts'])]);
  H._setEditing(true);
  assert.equal(H._BOARD.editing, true);
  assert.equal(H.boardEscape(), true);
  assert.equal(H._BOARD.editing, false);
  assert.equal(H.boardEscape(), false, 'nothing left to unwind');
});

test('the shell menu still switches the board: picking artist B loads B’s board', async () => {
  await boot([boardOf('ws-a', ['release', 'posts']), boardOf('ws-b', ['streams'])]);
  assert.deepEqual(tplsOf(), ['release', 'posts']);
  const app = { activeArtistId: 'ws-a' };
  shellPicks(app, 'ws-b');
  assert.deepEqual(tplsOf(), ['streams']);
  shellPicks(app, 'ws-a');
  assert.deepEqual(tplsOf(), ['release', 'posts']);
});

test('undo after the shell switches artist refuses once and writes neither board', async () => {
  await boot([boardOf('ws-a', ['release', 'posts']), boardOf('ws-b', ['streams'])]);
  const app = { activeArtistId: 'ws-a' };
  H.boardActions.remove({ dataset: { wid: iidOf('release') } }, app, 'click'); // artist A's board
  const afterChange = raw();
  const parsed = JSON.parse(afterChange);
  const aBefore = JSON.stringify(parsed.boards['ws-a']);
  const bBefore = JSON.stringify(parsed.boards['ws-b']);
  shellPicks(app, 'ws-b');
  const beforeUndo = raw();
  assert.equal(JSON.stringify(JSON.parse(beforeUndo).boards['ws-a']), aBefore, 'the switch did not rewrite A');
  assert.equal(JSON.stringify(JSON.parse(beforeUndo).boards['ws-b']), bBefore, 'the switch did not write A into B');
  const r = await U.undoLast();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'Not undone: that change was made on Artist A’s board. Nothing changed.');
  assert.equal(raw(), beforeUndo, 'storage for both artists is byte for byte unchanged');
  const toasts = doc.querySelectorAll('.sa-toast').map((t) => t.textContent);
  assert.equal(toasts.filter((t) => /Not undone: that change was made on Artist A’s board\./.test(t)).length, 1,
    'the refusal is said once');
  assert.deepEqual(tplsOf(), ['streams'], 'artist B’s board on screen is untouched');
});

test('Today’s info chips open on press only', async () => {
  const board = await import(url('screens', 'today', 'board.js'));
  const view = await import(url('screens', 'today', 'view.js'));
  const rail = await import(url('screens', 'today', 'alarm-rail.js'));
  const { pack } = await import(url('screens', 'today', 'pack.js'));
  board.registerWidget('t3-noted', { title: 'Noted', note: 'How it is read.', sizes: ['2x1', '2x2'], quiet: false, render: () => '<div class="kv">1</div>' });
  const items = [{ iid: 't3-noted#1', tpl: 't3-noted', size: '2x1', cfg: {} }];
  const html = [
    board.renderBoardHTML(items, pack(items, 4), { editing: false, cols: 4, data: {} }),
    board.renderBoardHTML(items, pack(items, 4), { editing: true, cols: 4, data: {} }),
    view.advisoryPillHTML({ advisory: { days: null } }),
    view.advisoryPillHTML({ advisory: { days: 0 } }),
    view.healthPillHTML({ advisory: { days: null }, integrity: { gate: 'not-paired' } }),
    rail.integrityPillHTML({ integrity: { gate: 'not-paired' } }),
    rail.integrityPillHTML({ integrity: { available: true, devices: [] } }),
    rail.integrityPillHTML({ integrity: { available: true, devices: [{ hash: 'a' }, { hash: 'a' }] } }),
  ].join('');
  const pops = [...html.matchAll(/<button[^>]*data-action="pop"[^>]*>/g)];
  assert.ok(pops.length >= 4, 'the fixtures draw Today’s own pop triggers');
  for (const m of pops) {
    assert.match(m[0], /data-pop-press/);
    assert.match(m[0], /aria-haspopup="dialog"/);
  }
  assert.match(html, /class="winfo"[^>]*data-pop="w:t3-noted#1" data-pop-press/);
  // The size chip opens its menu on a press too, and stays a menu.
  const size = html.match(/<button class="wtool size"[^>]*>/);
  assert.ok(size, 'edit mode draws the size chip');
  assert.match(size[0], /data-pop-press/);
  assert.match(size[0], /aria-haspopup="menu"/);
  for (const f of ['board.js', 'view.js', 'alarm-rail.js']) {
    const src = read('renderer/social/screens/today/' + f);
    assert.doesNotMatch(src, /data-action="pop" data-pop=/, f + ' writes popPressAttrs, not a bare data-pop');
  }
});

test('the dock category is a kit combobox with a label', async () => {
  const dock = await import(url('screens', 'today', 'dock.js'));
  const html = dock.renderDockHTML({ items: [], trayCat: 'All' });
  // The plan's regex put "Category" after the wrap; the kit draws its <label>
  // before the wrap, so the two are pinned separately.
  assert.match(html, /<label class="kit-combo__label" id="[^"]*" for="dock-cat">Category<\/label>/);
  assert.match(html, /data-dd-action="traycat" data-dd-look="kit"/);
  assert.match(html, /<select class="sa-select-hidden" data-action="traycat"/);
  assert.match(html, /role="combobox"/);
  assert.doesNotMatch(html, /dcatsel/);
  assert.match(html, /Order is reading order: left to right, then down\./);
});

test('the old dock select styles are gone from the Today partial', () => {
  const css = read('renderer/social/styles/20-today.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\.dcatsel|\.wsw\b|\.wsrow/);
});
