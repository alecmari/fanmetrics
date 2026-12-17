'use strict';

// tests/r19-d-today-wb-boards.test.js — 1.9 Plan D, Today whole-branch fix
// wave, commit 2 (HIGH RISK: stored boards; reports/TODAY-WB-review.md I-2,
// M-1, M-3).
//   · The sentences that protect a stored board are drawn on Today, once, in
//     the page's notice place above the board: an unreadable record (kept
//     exactly as it is; changing a board will replace it) and the v6 desk
//     move (the plan's own sentence). Showing or dismissing one writes
//     nothing; the unreadable one goes once the record is replaced; the desk
//     one is said on the launch that moved the record, not on the next.
//   · saveBoard clears keepStoredRecord only on a person's own change (the
//     review's surviving mutation G8).
//   · switchWorkspace (the `ws` verb) keeps the startup save's rule: it never
//     writes over an unreadable record, never stores what load made of a
//     stored board, and records a default only for an artist with nothing
//     stored.
// Fake storage only; no profile is read.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const DESK = ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-next', 'desk-unusual', 'desk-since'];
const BOARDS_KEY = 'today.boards.v1';
const ARTISTS = [{ id: 'ws-a', name: 'Artist A' }, { id: 'ws-b', name: 'Artist B' }, { id: 'ws-c', name: 'Artist C' }, { id: 'ws-d', name: 'Artist D' }];

let B; let M; let P; let U; let V;
test.before(async () => {
  await import(url('screens', 'today', 'widgets', 'index.js'));
  B = await import(url('screens', 'today', 'board.js'));
  M = await import(url('screens', 'today', 'migration.js'));
  P = await import(url('screens', 'today', 'persistence.js'));
  U = await import(url('core', 'undo-stack.js'));
  V = await import(url('screens', 'today', 'view.js'));
});

const realSetTimeout = globalThis.setTimeout;
const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
let fresh = 0;

function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  const writes = [];
  return {
    values, writes,
    getItem(k) { return values.has(k) ? values.get(k) : null; },
    setItem(k, v) { writes.push(k); values.set(k, String(v)); },
    removeItem(k) { writes.push('rm:' + k); values.delete(k); },
  };
}
const boardWrites = (st) => st.writes.filter((k) => k === BOARDS_KEY || k === 'rm:' + BOARDS_KEY).length;

// One launch: a fresh renderer (board counter, ledger and handlers module
// start empty, as in a new window), then initBoard once.
async function launch(storage, active = 'ws-a') {
  const doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  const restore = install(doc, { localStorage: storage, setTimeout: (fn, ms, ...a) => unref(realSetTimeout(fn, ms, ...a)) });
  B.resetSeqForTest();
  M.clearMigWarnings();
  fresh += 1;
  const H = await import(url('screens', 'today', 'handlers.js') + '?wb=' + fresh);
  U.clearUndo();
  H.initBoard({ artists: ARTISTS, activeArtistId: active });
  return { H, doc, restore };
}

const rec = (boards, extra = {}) => JSON.stringify({
  v: 1, lv: 6, seq: 40, chrome: 'hairline', chromeBy: { 'ws-a': 'hairline' }, boards, mig: ['an older line'], ...extra,
});
const deskOf = (n0) => DESK.map((tpl, i) => ({ iid: tpl + '#' + (n0 + i), tpl, size: B.getWidget(tpl).defaultSize, cfg: B.defaultCfg(tpl) }));
const UNREADABLE = '{"v":1,"lv":6,"boards":{"ws-a":[{"iid":"posts#1"';
const click = (H, act, dataset) => H.boardActions[act]({ dataset }, undefined, 'click');

// ── I-2: the unreadable record is said on the page, and showing it writes nothing ──

test('the unreadable sentence says the boards could not be read, are kept as they are, and a change replaces them', () => {
  const s = P.UNREADABLE_BOARDS_SENTENCE;
  assert.match(s, /could not be read/);
  assert.match(s, /kept exactly as they are/);
  assert.match(s, /Changing a board will replace them\./);
  assert.doesNotMatch(s, /—|because|due to|degraded/);
});

test('an unreadable record: the sentence is drawn above the board; showing and dismissing it write nothing', async () => {
  const storage = memoryStorage({ [BOARDS_KEY]: UNREADABLE });
  const { H, restore } = await launch(storage);
  try {
    const snap = H.boardSnapshot();
    assert.deepEqual(snap.notices, [{ key: 'unreadable', text: P.UNREADABLE_BOARDS_SENTENCE }]);
    const page = V.renderTodayBoardPage({ brief: null }, {}, snap);
    const place = /<div id="sa-board-notices"[\s\S]*?<\/div><\/div>/.exec(page);
    assert.ok(place, 'the notice place is drawn');
    assert.ok(page.indexOf('sa-board-notices') < page.indexOf('id="sa-board"'), 'above the board');
    assert.match(page, /kit-banner--info/);
    assert.match(page, /could not be read, so the default board is showing\. They are kept exactly as they are\. Changing a board will replace them\./);
    assert.match(page, /data-action="board-notice-dismiss"[^>]*data-notice="unreadable"/);
    assert.equal(page.split('Your saved Today boards could not be read').length - 1, 1, 'said once');
    click(H, 'board-notice-dismiss', { notice: 'unreadable' });
    assert.deepEqual(H.boardSnapshot().notices, [], 'dismissed for this session');
    assert.doesNotMatch(V.renderTodayBoardPage({ brief: null }, {}, H.boardSnapshot()), /sa-board-notices/);
    assert.equal(storage.values.get(BOARDS_KEY), UNREADABLE, 'byte for byte');
    assert.deepEqual(storage.writes, [], 'nothing was written');
  } finally { restore(); }
  // A dismissal is memory only: the next window says it again while the
  // record is still unreadable, and still writes nothing.
  const again = await launch(storage);
  try {
    assert.equal(again.H.boardSnapshot().notices.length, 1);
    assert.deepEqual(storage.writes, []);
  } finally { again.restore(); }
});

test('the person’s own change replaces the record and takes the sentence down', async () => {
  const storage = memoryStorage({ [BOARDS_KEY]: UNREADABLE });
  const { H, doc, restore } = await launch(storage);
  try {
    const [wrap] = await mount(doc, '<div id="sa-board-page"><h1 class="pa-title">Today</h1>'
      + V.boardNoticesHTML(H.boardSnapshot().notices) + '<div id="sa-board"></div></div>');
    assert.ok(doc.getElementById('sa-board-notices'));
    const since = H.boardSnapshot().items.find((i) => i.tpl === 'desk-since').iid;
    H.boardActions.remove({ dataset: { wid: since } }, undefined, 'click');
    assert.equal(boardWrites(storage), 1, 'the edit saved');
    assert.deepEqual(H.boardSnapshot().notices, []);
    assert.equal(doc.getElementById('sa-board-notices'), null, 'the place is taken down with it');
    assert.ok(wrap);
  } finally { restore(); U.clearUndo(); }
});

test('OK takes the notice down in the page and focus goes to the page title', async () => {
  const storage = memoryStorage({ [BOARDS_KEY]: UNREADABLE });
  const { H, doc, restore } = await launch(storage);
  try {
    await mount(doc, '<div id="sa-board-page"><h1 class="pa-title">Today</h1>'
      + V.boardNoticesHTML(H.boardSnapshot().notices) + '</div>');
    const ok = doc.querySelector('[data-action="board-notice-dismiss"]');
    ok.focus();
    H.boardActions['board-notice-dismiss'](ok, undefined, 'click');
    assert.equal(doc.getElementById('sa-board-notices'), null);
    assert.equal(doc.activeElement && doc.activeElement.className, 'pa-title');
    assert.deepEqual(storage.writes, []);
  } finally { restore(); }
});

// ── M-2: a record whose `boards` is a list is unreadable, and kept ──────────

test('a record whose boards is a list: two launches leave it byte for byte, the notice shows, a person’s change clears it', async () => {
  const raw = JSON.stringify({ v: 1, lv: 6, seq: 3, chrome: 'hairline', boards: [{ iid: 'posts#1', tpl: 'posts', size: '2x2', cfg: {} }], mig: [] });
  const storage = memoryStorage({ [BOARDS_KEY]: raw });
  for (let n = 0; n < 2; n += 1) {
    const { H, restore } = await launch(storage);
    try {
      assert.deepEqual(H.boardSnapshot().notices, [{ key: 'unreadable', text: P.UNREADABLE_BOARDS_SENTENCE }], 'launch ' + (n + 1));
      assert.deepEqual(H.boardSnapshot().items.map((i) => i.tpl), DESK, 'the default is shown');
      assert.equal(storage.values.get(BOARDS_KEY), raw, 'launch ' + (n + 1) + ' left it byte for byte');
      assert.deepEqual(storage.writes, []);
    } finally { restore(); }
  }
  const { H, restore } = await launch(storage);
  try {
    const since = H.boardSnapshot().items.find((i) => i.tpl === 'desk-since').iid;
    H.boardActions.remove({ dataset: { wid: since } }, undefined, 'click');
    assert.equal(boardWrites(storage), 1, 'the person’s change replaced it');
    assert.deepEqual(H.boardSnapshot().notices, []);
    const after = JSON.parse(storage.values.get(BOARDS_KEY));
    assert.ok(!Array.isArray(after.boards));
    assert.ok(!after.boards['ws-a'].some((i) => i.tpl === 'desk-since'));
    assert.equal(after.v, 1); assert.equal(after.lv, 6);
  } finally { restore(); U.clearUndo(); }
});

// ── I-2: the desk move is said once, on the launch that moved the record ──

test('a v5 record: the desk sentence is drawn on the launch that moves it, not on the next', async () => {
  const raw = rec({ 'ws-a': [{ iid: 'posts#1', tpl: 'posts', size: '2x2', cfg: {} }] }, { lv: 5 });
  const storage = memoryStorage({ [BOARDS_KEY]: raw });
  const one = await launch(storage);
  let moved;
  try {
    assert.deepEqual(one.H.boardSnapshot().notices, [{ key: 'desk', text: M.DESK_SENTENCE }]);
    assert.match(M.DESK_SENTENCE, /^Today now opens on eight desk tiles above your own widgets\. Nothing you had was removed\. Hide any tile from Edit widgets\.$/);
    assert.equal(boardWrites(storage), 1, 'the move itself is recorded once, as before');
    moved = storage.values.get(BOARDS_KEY);
    assert.equal(JSON.parse(moved).lv, 6);
    assert.equal(JSON.parse(moved).v, 1);
    const page = V.renderTodayBoardPage({ brief: null }, {}, one.H.boardSnapshot());
    assert.match(page, /data-notice="desk"/);
    click(one.H, 'board-notice-dismiss', { notice: 'desk' });
    assert.deepEqual(one.H.boardSnapshot().notices, []);
    assert.equal(boardWrites(storage), 1, 'dismissing wrote nothing');
  } finally { one.restore(); }
  const two = await launch(storage);
  try {
    assert.deepEqual(two.H.boardSnapshot().notices, [], 'the next launch reads it moved');
    assert.equal(storage.values.get(BOARDS_KEY), moved);
    assert.equal(boardWrites(storage), 1);
  } finally { two.restore(); }
});

test('a normal lv 6 record and a first run: no notice, nothing drawn', async () => {
  const st = memoryStorage({ [BOARDS_KEY]: rec({ 'ws-a': deskOf(1) }) });
  const a = await launch(st);
  try {
    assert.deepEqual(a.H.boardSnapshot().notices, []);
    assert.doesNotMatch(V.renderTodayBoardPage({ brief: null }, {}, a.H.boardSnapshot()), /sa-board-notices/);
    assert.deepEqual(st.writes, []);
  } finally { a.restore(); }
  const b = await launch(memoryStorage({}));
  try { assert.deepEqual(b.H.boardSnapshot().notices, []); } finally { b.restore(); }
});

test('notice text is escaped where it is drawn', () => {
  const html = V.boardNoticesHTML([{ key: 'x"><img>', text: 'A <b>bold</b> line.' }]);
  assert.doesNotMatch(html, /<b>bold|<img>/);
  assert.match(html, /A &lt;b&gt;bold&lt;\/b&gt; line\./);
  assert.equal(V.boardNoticesHTML([]), '');
});

// ── M-3 (G8): only a person's own change clears keepStoredRecord ────────────

test('an unreadable record: a shell switch keeps it; after a person’s edit, a new artist’s default is recorded', async () => {
  const storage = memoryStorage({ [BOARDS_KEY]: UNREADABLE });
  const { H, restore } = await launch(storage);
  try {
    H.initBoard({ artists: ARTISTS, activeArtistId: 'ws-c' }); // the shell's switch, no edit
    assert.equal(boardWrites(storage), 0, 'a switch is not a person’s change');
    assert.equal(storage.values.get(BOARDS_KEY), UNREADABLE);
    assert.equal(H.boardSnapshot().notices.length, 1, 'still kept, still said');
    const since = H.boardSnapshot().items.find((i) => i.tpl === 'desk-since').iid;
    H.boardActions.remove({ dataset: { wid: since } }, undefined, 'click');
    assert.equal(boardWrites(storage), 1, 'the edit replaced the record');
    H.initBoard({ artists: ARTISTS, activeArtistId: 'ws-d' });
    assert.equal(boardWrites(storage), 2, 'a new artist’s default is recorded once the record is the person’s');
    const after = JSON.parse(storage.values.get(BOARDS_KEY));
    assert.deepEqual(after.boards['ws-d'].map((i) => i.tpl), DESK);
    assert.ok(!after.boards['ws-c'].some((i) => i.tpl === 'desk-since'));
  } finally { restore(); U.clearUndo(); }
});

// ── M-1: switchWorkspace keeps the startup save's rule ──────────────────────

test('switchWorkspace never writes over an unreadable record', async () => {
  const storage = memoryStorage({ [BOARDS_KEY]: UNREADABLE });
  const { H, restore } = await launch(storage);
  try {
    click(H, 'ws', { ws: 'ws-b' });
    click(H, 'ws', { ws: 'ws-c' });
    assert.equal(boardWrites(storage), 0);
    assert.equal(storage.values.get(BOARDS_KEY), UNREADABLE);
  } finally { restore(); }
});

test('switchWorkspace never stores what load made of a stored board; an artist with nothing stored gets its default', async () => {
  const a = deskOf(1);
  const b = deskOf(21).concat([
    { iid: 'desk-next#30', tpl: 'desk-next', size: '1x1', cfg: {} },
    { iid: 'desk-future#31', tpl: 'desk-future', size: '2x1', cfg: { q: 1 } },
  ]);
  const raw = rec({ 'ws-a': a, 'ws-b': b });
  const storage = memoryStorage({ [BOARDS_KEY]: raw });
  const { H, restore } = await launch(storage);
  try {
    click(H, 'ws', { ws: 'ws-b' });
    assert.equal(H.boardSnapshot().items.filter((i) => i.tpl === 'desk-next').length, 1, 'the screen shows one');
    assert.equal(boardWrites(storage), 0, 'the switch wrote nothing');
    assert.equal(storage.values.get(BOARDS_KEY), raw, 'byte for byte');
    click(H, 'ws', { ws: 'ws-c' });
    assert.equal(boardWrites(storage), 1, 'the new artist’s default is recorded');
    const after = JSON.parse(storage.values.get(BOARDS_KEY));
    assert.deepEqual(after.boards['ws-c'].map((i) => i.tpl), DESK);
    assert.deepEqual(after.boards['ws-a'], a, 'the others are untouched');
    assert.deepEqual(after.boards['ws-b'], b, 'the duplicate and the newer tile are kept as stored');
    assert.equal(after.v, 1); assert.equal(after.lv, 6);
    click(H, 'ws', { ws: 'ws-a' });
    assert.equal(boardWrites(storage), 1, 'switching back writes nothing');
  } finally { restore(); }
});
