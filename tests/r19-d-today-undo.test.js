'use strict';

// tests/r19-d-today-undo.test.js — 1.9 Plan D, Today Task 2 (HIGH RISK: the
// undo path). Every board change on Today pushes one entry onto the
// app's one undo stack (core/undo-stack.js) and shows the kit's Undo toast
// (core/toast.js undoToast). The board's own 9-second snapshot, its `undo`
// verb and the band head's inline toast are gone.
//
// The rules pinned here, besides each action's own round trip:
//   · an undo writes back only to the board it was taken on, and refuses in
//     plain words while another artist's board is showing (Review focus 5);
//   · an undo whose board changed underneath it refuses in plain words and
//     leaves storage byte for byte as it was (never half done, no tile lost);
//   · ⌘Z with the edit sheet open (aria-modal="false") still runs the stack.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const BOARDS_KEY = 'today.boards.v1';
const ARTISTS = [{ id: 'ws-a', name: 'Artist A' }, { id: 'ws-b', name: 'Artist B' }];

// Toasts are read from the page; the 10 s timers they start must not hold the
// test process open, so every timer the code starts is unref'd.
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
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    failKey: null,
    setItem(key, value) {
      if (this.failKey === key) throw new Error('QuotaExceededError');
      values.set(key, String(value));
    },
    removeItem(key) { values.delete(key); },
  };
}

let U; let KM; let P; let B; let H; let doc; let storage; let restore;
let iidSeq = 100;
let fresh = 0;

test.before(async () => {
  U = await import(url('core', 'undo-stack.js'));
  KM = await import(url('screens', 'today', 'keymove.js'));
  P = await import(url('screens', 'today', 'persistence.js'));
  B = await import(url('screens', 'today', 'board.js'));
});
test.afterEach(() => { if (restore) { restore(); restore = null; } U.clearUndo(); });

function boardOf(ws, tpls) {
  return { ws, items: tpls.map((tpl) => { iidSeq += 1; return { iid: tpl + '#' + iidSeq, tpl, size: '2x1', cfg: {} }; }) };
}

async function boot(boards, { tasks } = {}) {
  doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  const record = { v: 1, lv: P.BOARD_LAYOUT_VERSION, seq: iidSeq, chrome: 'hairline', chromeBy: {}, boards: {}, mig: [] };
  for (const b of boards) record.boards[b.ws] = b.items;
  const seed = { [BOARDS_KEY]: JSON.stringify(record) };
  for (const [ws, list] of Object.entries(tasks || {})) seed[P.taskKey(ws)] = JSON.stringify(list);
  storage = memoryStorage(seed);
  restore = install(doc, { localStorage: storage, ...TIMERS });
  fresh += 1;
  H = await import(url('screens', 'today', 'handlers.js') + '?today-undo=' + fresh);
  U.clearUndo();
  H.initBoard({ artists: ARTISTS, activeArtistId: boards[0].ws });
  return H;
}

const raw = () => storage.getItem(BOARDS_KEY);
const storedTpls = (ws) => JSON.parse(raw()).boards[ws].map((x) => x.tpl);
const tplsOf = () => H.boardSnapshot().items.map((x) => x.tpl);
const iidOf = (tpl) => H.boardSnapshot().items.find((x) => x.tpl === tpl).iid;
const toastTexts = () => doc.querySelectorAll('.sa-toast').map((t) => t.textContent);
const lastToast = () => toastTexts().at(-1) || '';
const switchTo = (ws) => H.initBoard({ artists: ARTISTS, activeArtistId: ws });
const act = (verb, dataset = {}) => H.boardActions[verb]({ dataset }, undefined, 'click');

test('removing a widget pushes one undo entry and the kit toast says what was removed', async () => {
  await boot([boardOf('ws-a', ['release', 'streams', 'posts'])]);
  act('remove', { wid: iidOf('streams') });
  assert.equal(U.canUndo(), true);
  assert.match(doc.querySelector('.sa-toast').textContent, /Removed “Streams”\./);
  assert.ok(doc.querySelector('.sa-toast [data-undo-id], .sa-toast .kit-btn'), 'the toast carries its own Undo button');
  assert.deepEqual(tplsOf(), ['release', 'posts']);
  // Cache a pack of the two-tile set at this column count (a remove with no
  // #sa-board does not repack by itself). The undo runs with no #sa-board, so
  // only its W4 guard can make the next snapshot pack the restored set.
  H._BOARD.packed = null;
  assert.equal(H.boardSnapshot().packed.placed.length, 2);
  const r = await U.undoLast();
  assert.deepEqual(r, { ok: true, label: 'Removed “Streams”.', reason: null });
  assert.deepEqual(tplsOf(), ['release', 'streams', 'posts']);
  assert.equal(H.boardSnapshot().packed.placed.length, 3, 'the pack describes the restored set, not the old one');
  assert.deepEqual(storedTpls('ws-a'), ['release', 'streams', 'posts']); // persisted, not only painted
  assert.match(lastToast(), /“Streams” is back on the board\./);
  assert.equal(U.canUndo(), false, 'one entry, used once');
});

test('undo after an artist switch refuses in words and writes neither board', async () => {
  await boot([boardOf('ws-a', ['release', 'posts']), boardOf('ws-b', ['streams'])]);
  act('remove', { wid: iidOf('release') }); // on ws-a
  switchTo('ws-b');
  const before = raw();
  const r = await U.undoLast();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'Not undone: that change was made on Artist A’s board. Nothing changed.');
  assert.match(lastToast(), /Not undone: that change was made on Artist A’s board\./);
  assert.equal(raw(), before, 'storage is byte for byte what it was');
  assert.deepEqual(storedTpls('ws-a'), ['posts']);
  assert.deepEqual(storedTpls('ws-b'), ['streams']);
  assert.deepEqual(tplsOf(), ['streams'], 'artist B’s board on screen is untouched');
});

test('undo refuses when the app has another artist chosen, even before Today reloads', async () => {
  await boot([boardOf('ws-a', ['release', 'posts']), boardOf('ws-b', ['streams'])]);
  const app = { activeArtistId: 'ws-a' };
  H.boardActions.remove({ dataset: { wid: iidOf('release') } }, app, 'click');
  app.activeArtistId = 'ws-b'; // the shell's switch, made on another screen
  const before = raw();
  const r = await U.undoLast();
  assert.equal(r.ok, false);
  assert.match(r.reason, /^Not undone: that change was made on Artist A’s board\./);
  assert.equal(raw(), before);
});

test('undo after switching away and back puts the tile back on the board it came from', async () => {
  await boot([boardOf('ws-a', ['release', 'posts']), boardOf('ws-b', ['streams'])]);
  act('remove', { wid: iidOf('release') });
  switchTo('ws-b');
  switchTo('ws-a');
  const r = await U.undoLast();
  assert.equal(r.ok, true);
  assert.deepEqual(storedTpls('ws-a'), ['release', 'posts']);
  assert.deepEqual(storedTpls('ws-b'), ['streams']);
});

test('a refused undo on a board that changed underneath leaves storage byte-identical and loses no tile', async () => {
  await boot([boardOf('ws-a', ['release', 'streams', 'posts'])]);
  act('remove', { wid: iidOf('streams') });
  // A write that is not on the stack (a knob change is one): the board the
  // undo would replace is no longer the one it left.
  H._BOARD.items[0].size = '2x2';
  H._boardApi.save();
  const before = raw();
  const r = await U.undoLast();
  assert.deepEqual(r, { ok: false, label: 'Removed “Streams”.', reason: 'Not undone: the board has changed since. Nothing changed.' });
  assert.equal(raw(), before, 'storage is byte for byte what it was');
  assert.deepEqual(tplsOf(), ['release', 'posts']);
  assert.equal(H.boardSnapshot().items[0].size, '2x2', 'the later change is kept');
  assert.equal(toastTexts().filter((t) => /Not undone/.test(t)).length, 1, 'the refusal is said once');
});

test('a keyboard move and Restore defaults are each one undo entry', async () => {
  await boot([boardOf('ws-a', ['posts', 'streams', 'release'])]);
  const api = H._boardApi;
  const rel = iidOf('release');
  KM.beginKeyMove(rel, api);
  KM.stepMove(rel, -2, api);
  KM.commitKeyMove(api);
  assert.deepEqual(storedTpls('ws-a'), ['release', 'posts', 'streams']);
  assert.match(lastToast(), /Moved “Release”\./);
  act('reset');
  assert.match(lastToast(), /Board reset to the default layout\./);
  assert.deepEqual(storedTpls('ws-a'), B.DEFAULT_LAYOUT.map((x) => x.tpl));
  assert.equal((await U.undoLast()).label, 'Board reset to the default layout.');
  assert.deepEqual(storedTpls('ws-a'), ['release', 'posts', 'streams']);
  assert.equal((await U.undoLast()).label, 'Moved “Release”.');
  assert.deepEqual(storedTpls('ws-a'), ['posts', 'streams', 'release']);
  assert.equal(await U.undoLast(), null, 'nothing else was pushed');
});

test('a carry dropped where it started pushes nothing', async () => {
  await boot([boardOf('ws-a', ['posts', 'streams'])]);
  const api = H._boardApi;
  KM.beginKeyMove(iidOf('posts'), api);
  KM.commitKeyMove(api);
  assert.equal(U.canUndo(), false);
});

test('resize, add and board style are each undone on the stack', async () => {
  await boot([boardOf('ws-a', ['posts', 'release'])]);
  act('size-pick', { wid: iidOf('posts'), size: '2x2' });
  assert.match(lastToast(), /“Posts” is now large\./);
  act('add', { wid: 'streams' });
  assert.match(lastToast(), /Added “Streams”\./);
  act('chrome', { v: 'tinted' });
  assert.match(lastToast(), /Board style changed\./);
  act('chrome', { v: 'tinted' }); // the same style again changes nothing and pushes nothing
  assert.equal((await U.undoLast()).label, 'Board style changed.');
  assert.equal(JSON.parse(raw()).chromeBy['ws-a'], 'hairline');
  assert.equal((await U.undoLast()).label, 'Added “Streams”.');
  assert.deepEqual(storedTpls('ws-a'), ['posts', 'release']);
  assert.equal((await U.undoLast()).label, '“Posts” is now large.');
  assert.equal(JSON.parse(raw()).boards['ws-a'][0].size, '2x1');
});

test('a storage write that fails during an undo refuses it and changes nothing', async () => {
  await boot([boardOf('ws-a', ['release', 'streams', 'posts'])]);
  act('remove', { wid: iidOf('streams') });
  const before = raw();
  const memBefore = JSON.stringify({ items: H._BOARD.items, chrome: H._BOARD.chrome, record: H._BOARD.record });
  storage.failKey = BOARDS_KEY;
  const r = await U.undoLast();
  storage.failKey = null;
  assert.deepEqual(r, { ok: false, label: 'Removed “Streams”.', reason: 'Not undone: the board could not be saved. Nothing changed.' });
  assert.equal(raw(), before, 'storage is byte for byte what it was');
  assert.equal(JSON.stringify({ items: H._BOARD.items, chrome: H._BOARD.chrome, record: H._BOARD.record }), memBefore,
    'memory is the board as it was before the undo ran');
  assert.deepEqual(tplsOf(), ['release', 'posts']);
  assert.equal(H.boardSnapshot().packed.placed.length, 2, 'the pack describes the board as it is');
  assert.equal(toastTexts().filter((t) => /Not undone: the board could not be saved\./.test(t)).length, 1, 'the refusal is said once');
  assert.equal(toastTexts().filter((t) => /is back on the board/.test(t)).length, 0, 'no success is claimed');
});

test('an undo refused during a keyboard carry writes nothing', async () => {
  await boot([boardOf('ws-a', ['release', 'streams', 'posts', 'tasks'])]);
  const api = H._boardApi;
  act('remove', { wid: iidOf('streams') });
  // A later change that is not on the stack, so the undo will refuse.
  H._BOARD.items[0].size = '2x2';
  api.save();
  const goals = iidOf('tasks');
  KM.beginKeyMove(goals, api);
  KM.stepMove(goals, -2, api);
  api.save(); // another change saved the interim order mid carry
  const before = raw();
  try {
    const r = await U.undoLast();
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'Not undone: the board has changed since. Nothing changed.');
    assert.equal(raw(), before, 'storage is byte for byte what it was');
  } finally {
    if (KM.isCarrying()) KM.cancelKeyMove(true, api);
  }
});

test('nothing on Today writes the old device task list (the Journal owns tasks)', async () => {
  const fs = require('node:fs');
  // No control anywhere in the renderer emits a task verb or draws the old
  // task field, so the handlers' task verbs have no way in.
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.js$/.test(e.name)) files.push(p);
    }
  };
  walk(SOCIAL);
  const emitters = files.filter((f) => /data-action="task-(?:del|clear|toggle|add)"|class="tkin|'tkin'|"tkin"/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(emitters.map((f) => path.relative(SOCIAL, f)), []);
  // And the board's own flows leave the key alone.
  const tasks = [{ id: 't1', text: 'Book the van', done: false }];
  await boot([boardOf('ws-a', ['tasks', 'release', 'posts']), boardOf('ws-b', ['streams'])], { tasks: { 'ws-a': tasks } });
  const keyA = P.taskKey('ws-a');
  const tasksBefore = storage.getItem(keyA);
  const html = B.renderBoardHTML(H.boardSnapshot().items, H.boardSnapshot().packed, { editing: false, cols: 4 });
  assert.doesNotMatch(html, /data-action="task-|tkin/);
  act('remove', { wid: iidOf('release') });
  await U.undoLast();
  switchTo('ws-b');
  switchTo('ws-a');
  assert.equal(storage.getItem(keyA), tasksBefore);
  assert.deepEqual([...storage.values.keys()].filter((k) => k.startsWith('today.tasks.v1') && k !== keyA), []);
  assert.equal(H.boardActions.undo, undefined);
});

test('⌘Z with the edit sheet open still runs the stack (the sheet is not modal)', async () => {
  await boot([boardOf('ws-a', ['release', 'posts'])]);
  await mount(doc, '<div id="cfg" role="dialog" aria-modal="false" aria-label="Edit widget"></div>');
  act('remove', { wid: iidOf('posts') });
  const ev = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: doc.body, preventDefault() { this.defaultPrevented = true; } };
  assert.equal(U.handleUndoKey(ev, { doc }), true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(storedTpls('ws-a'), ['release', 'posts']);
});

test('the page head no longer draws its own undo toast, and the board has no undo verb', async () => {
  const brief = await import(url('screens', 'today', 'brief-view.js'));
  assert.doesNotMatch(brief.editControlsHTML(true), /wbh-toast|data-action="undo"/);
  assert.doesNotMatch(brief.editControlsHTML(false), /wbh-toast|data-action="undo"/);
  await boot([boardOf('ws-a', ['release'])]);
  assert.equal(H.boardActions.undo, undefined);
  assert.equal('undo' in H.boardSnapshot(), false);
  const dock = await import(url('screens', 'today', 'dock.js'));
  assert.doesNotMatch(dock.renderDockHTML({ ...H.boardSnapshot(), undo: 'Removed “X”.' }), /undobar|data-action="undo"/);
});

test('live look: a toast whose undo already ran (⌘Z) no longer offers a live Undo', async () => {
  await boot([boardOf('ws-a', ['release', 'streams', 'posts'])]);
  act('remove', { wid: iidOf('streams') });
  const first = doc.querySelectorAll('.sa-toast')[0];
  assert.ok(first.querySelector('.kit-btn'), 'the toast offers Undo while the change stands');
  const r = await U.undoLast();
  assert.equal(r.ok, true);
  assert.equal(first.querySelector('.kit-btn'), null, 'the spent toast has no Undo button left');
  assert.match(first.textContent, /Removed “Streams”\./, 'its words stay');
});
