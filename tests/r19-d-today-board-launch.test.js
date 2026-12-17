'use strict';

// tests/r19-d-today-board-launch.test.js — 1.9 Plan D, Today T11 commit 1
// (HIGH RISK: what a launch writes). A launch alone never changes what a
// person stored: the stored string is compared byte for byte before and after
// two launches, for a normal board, an unreadable record, a board holding a
// second copy of a single-instance tile, a board holding a newer build's tile,
// and a Metric widget with a chosen account. A person's own edit still saves.
// A desk tile an older build turned into a placeholder comes back as that
// desk tile (I-T12-1). Fake storage only; no profile is read.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const DESK = ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-next', 'desk-unusual', 'desk-since'];
const BOARDS_KEY = 'today.boards.v1';
const ARTISTS = [{ id: 'ws-a', name: 'Artist A' }, { id: 'ws-b', name: 'Artist B' }];

let B; let M; let P; let U;
test.before(async () => {
  await import(url('screens', 'today', 'widgets', 'index.js'));
  B = await import(url('screens', 'today', 'board.js'));
  M = await import(url('screens', 'today', 'migration.js'));
  P = await import(url('screens', 'today', 'persistence.js'));
  U = await import(url('core', 'undo-stack.js'));
});

const realSetTimeout = globalThis.setTimeout;
const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
let fresh = 0;

function memoryStorage(seed, opts = {}) {
  const values = new Map(Object.entries(seed || {}));
  const writes = [];
  return {
    values, writes,
    getItem(k) { if (opts.readThrows) throw new Error('read'); return values.has(k) ? values.get(k) : null; },
    setItem(k, v) { writes.push(k); values.set(k, String(v)); },
    removeItem(k) { writes.push('rm:' + k); values.delete(k); },
  };
}

// One launch: a fresh renderer (the board's iid counter and the warning
// ledger start empty, as they do in a new window), the screen's handlers
// imported anew, and initBoard run once.
async function launch(storage, active = 'ws-a') {
  const doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  const restore = install(doc, { localStorage: storage, setTimeout: (fn, ms, ...a) => unref(realSetTimeout(fn, ms, ...a)) });
  B.resetSeqForTest();
  M.clearMigWarnings();
  fresh += 1;
  const H = await import(url('screens', 'today', 'handlers.js') + '?launch=' + fresh);
  U.clearUndo();
  H.initBoard({ artists: ARTISTS, activeArtistId: active });
  return { H, restore };
}

// The record exactly as persistBoards writes it (same key order).
const rec6 = (boards, extra = {}) => JSON.stringify({
  v: 1, lv: 6, seq: 40, chrome: 'hairline', chromeBy: { 'ws-a': 'hairline', 'ws-b': 'tinted' }, boards, mig: ['an older line'], ...extra,
});
const deskOf = (n0) => DESK.map((tpl, i) => ({ iid: tpl + '#' + (n0 + i), tpl, size: B.getWidget(tpl).defaultSize, cfg: B.defaultCfg(tpl) }));

async function twoLaunches(raw, { active = 'ws-a', check } = {}) {
  const storage = memoryStorage({ [BOARDS_KEY]: raw });
  for (let n = 0; n < 2; n += 1) {
    const { H, restore } = await launch(storage, active);
    try {
      if (check) check(H, n);
      assert.equal(storage.values.get(BOARDS_KEY), raw, 'launch ' + (n + 1) + ' left the stored string byte for byte');
    } finally { restore(); }
  }
  return storage;
}

test('a normal board: two launches leave the stored string byte for byte', async () => {
  const a = deskOf(1).concat([{ iid: 'posts#20', tpl: 'posts', size: '2x2', cfg: {} }]);
  const b = deskOf(21);
  const st = await twoLaunches(rec6({ 'ws-a': a, 'ws-b': b }), {
    check: (H) => assert.deepEqual(H.boardSnapshot().items.map((i) => i.iid), a.map((i) => i.iid)),
  });
  assert.deepEqual(st.writes, [], 'nothing was written');
});

test('a record that will not parse, has v not 1, or has no boards stays byte for byte, and one plain sentence says so', async () => {
  const cases = [
    '{"v":1,"lv":6,"boards":{"ws-a":[{"iid":"posts#1"',
    rec6({ 'ws-a': [{ iid: 'posts#1', tpl: 'posts', size: '2x2', cfg: {} }] }, { v: 2 }),
    JSON.stringify({ v: 1, lv: 6, seq: 3 }),
    // Today WB M-2: `boards` is a list, not a map of artists.
    JSON.stringify({ v: 1, lv: 6, seq: 3, boards: [{ iid: 'posts#1', tpl: 'posts', size: '2x2', cfg: {} }] }),
  ];
  for (const raw of cases) {
    const st = await twoLaunches(raw, {
      check: (H) => {
        assert.deepEqual(H.boardSnapshot().items.map((i) => i.tpl), DESK, 'the default is shown');
        const said = H.boardSnapshot().migWarnings.filter((w) => w === P.UNREADABLE_BOARDS_SENTENCE);
        assert.equal(said.length, 1, 'one sentence');
      },
    });
    assert.deepEqual(st.writes, []);
  }
  assert.doesNotMatch(P.UNREADABLE_BOARDS_SENTENCE, /—|because|due to|degraded/);
});

test('a read that throws is treated as held: nothing is written over it', async () => {
  const raw = rec6({ 'ws-a': [{ iid: 'posts#1', tpl: 'posts', size: '2x2', cfg: {} }] });
  const storage = memoryStorage({ [BOARDS_KEY]: raw }, { readThrows: true });
  const { restore } = await launch(storage);
  try {
    assert.deepEqual(storage.writes, []);
    assert.equal(storage.values.get(BOARDS_KEY), raw);
    assert.equal(P.boardsKeyHeld(), true);
  } finally { restore(); }
});

test('boardsKeyHeld says whether anything is stored under the boards key', async () => {
  const a = await launch(memoryStorage({}));
  try { /* a fresh profile: the default gets recorded */ } finally { a.restore(); }
  const doc = new KitDocument();
  const restore = install(doc, { localStorage: memoryStorage({}) });
  try { assert.equal(P.boardsKeyHeld(), false); } finally { restore(); }
  const restore2 = install(doc, { localStorage: memoryStorage({ [BOARDS_KEY]: 'x' }) });
  try { assert.equal(P.boardsKeyHeld(), true); } finally { restore2(); }
});

test('a second copy of a single-instance tile: the screen shows one, the stored board keeps both', async () => {
  const a = deskOf(1).concat([{ iid: 'desk-next#30', tpl: 'desk-next', size: '1x1', cfg: {} }]);
  await twoLaunches(rec6({ 'ws-a': a }), {
    check: (H) => assert.equal(H.boardSnapshot().items.filter((i) => i.tpl === 'desk-next').length, 1),
  });
});

test('a newer build’s tile: shown as a placeholder, stored as the newer build wrote it', async () => {
  const a = [{ iid: 'desk-future#9', tpl: 'desk-future', size: '2x1', cfg: { a: 1 } }, { iid: 'posts#1', tpl: 'posts', size: '2x1', cfg: {} }];
  await twoLaunches(rec6({ 'ws-a': a }, { lv: 7 }), {
    check: (H) => assert.equal(H.boardSnapshot().items[0].tpl, 'unsupported-widget'),
  });
});

test('a Metric widget keeps its chosen account across launches (I-PRE-1)', async () => {
  const a = [{ iid: 'metric#3', tpl: 'metric', size: '2x1', cfg: { account: 'ig-1', metric: 'followers', face: 'total' } }];
  await twoLaunches(rec6({ 'ws-a': a }), {
    check: (H) => assert.deepEqual(H.boardSnapshot().items[0].cfg, { account: 'ig-1', metric: 'followers', face: 'total' }),
  });
  assert.equal(B.getWidget('metric').keepCfg, true);
});

test('a person’s own edit still saves, and saves the board they see', async () => {
  const a = deskOf(1).concat([{ iid: 'desk-next#30', tpl: 'desk-next', size: '1x1', cfg: {} }, { iid: 'posts#31', tpl: 'posts', size: '2x1', cfg: {} }]);
  const raw = rec6({ 'ws-a': a, 'ws-b': deskOf(41) });
  const storage = memoryStorage({ [BOARDS_KEY]: raw });
  const { H, restore } = await launch(storage);
  try {
    assert.equal(storage.values.get(BOARDS_KEY), raw);
    H.boardActions.remove({ dataset: { wid: 'posts#31' } }, undefined, 'click');
    const after = JSON.parse(storage.values.get(BOARDS_KEY));
    assert.deepEqual(after.boards['ws-a'].map((i) => i.iid), deskOf(1).map((i) => i.iid), 'the edit saved what is on screen');
    assert.deepEqual(after.boards['ws-b'], deskOf(41), 'the other artist’s board is untouched');
    assert.equal(after.v, 1); assert.equal(after.lv, 6);
  } finally { restore(); U.clearUndo(); }
});

test('an unreadable record is replaced only by a person’s own edit', async () => {
  const raw = '{"v":1,"lv":6,"boards":{"ws-a":[{"iid":"posts#1"';
  const storage = memoryStorage({ [BOARDS_KEY]: raw });
  const { H, restore } = await launch(storage);
  try {
    assert.equal(storage.values.get(BOARDS_KEY), raw);
    const since = H.boardSnapshot().items.find((i) => i.tpl === 'desk-since').iid;
    H.boardActions.remove({ dataset: { wid: since } }, undefined, 'click');
    const after = JSON.parse(storage.values.get(BOARDS_KEY));
    assert.equal(after.v, 1); assert.equal(after.lv, 6);
    assert.ok(!after.boards['ws-a'].some((i) => i.tpl === 'desk-since'));
    assert.ok(after.mig.includes(P.UNREADABLE_BOARDS_SENTENCE), 'the sentence is kept with the record');
  } finally { restore(); U.clearUndo(); }
});

test('a desk tile an older build turned into a placeholder comes back as that desk tile (I-T12-1)', async () => {
  // As an older build stores them: the first launch there writes `was: <tpl>`,
  // a second launch there overwrites it with the placeholder's own id, so only
  // the iid prefix still names the tile.
  const ph = (iid, was, size) => ({ iid, tpl: 'unsupported-widget', size, cfg: { was, wasSize: size, warn: 'x' } });
  const a = [
    ph('desk-streams#1', 'unsupported-widget', '2x2'),
    ph('unsupported-widget#9', 'desk-capture', '1x2'),
    ph('desk-needs#3', 'desk-needs', '1x2'),
    ph('gone-thing#4', 'unsupported-widget', '2x1'),
    ph('unsupported-widget#5', 'gone-thing', '2x1'),
    { iid: 'posts#6', tpl: 'posts', size: '2x1', cfg: {} },
  ];
  const raw = rec6({ 'ws-a': a });
  await twoLaunches(raw, {
    check: (H) => {
      const items = H.boardSnapshot().items;
      assert.deepEqual(items.map((i) => [i.iid, i.tpl, i.size]), [
        ['desk-streams#1', 'desk-streams', '2x2'],
        ['unsupported-widget#9', 'desk-capture', '1x2'],
        ['desk-needs#3', 'desk-needs', '1x2'],
        ['gone-thing#4', 'unsupported-widget', '2x1'],
        ['unsupported-widget#5', 'unsupported-widget', '2x1'],
        ['posts#6', 'posts', '2x1'],
      ]);
      assert.deepEqual(items[0].cfg, B.defaultCfg('desk-streams'));
    },
  });
  // the pure path, as the review's probe P5b drives it
  const st = M.boardStateFor({ boards: { a: JSON.parse(raw).boards['ws-a'] } }, 'a', {});
  assert.equal(st.items[1].tpl, 'desk-capture');
  // a healed desk tile is still single-instance
  const dup = M.boardStateFor({ boards: { a: [ph('desk-next#1', 'desk-next', '2x1'), { iid: 'desk-next#2', tpl: 'desk-next', size: '2x1', cfg: {} }] } }, 'a', {});
  assert.deepEqual(dup.items.map((i) => i.iid), ['desk-next#1']);
});
