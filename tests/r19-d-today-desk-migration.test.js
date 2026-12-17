'use strict';

// tests/r19-d-today-desk-migration.test.js — 1.9 Plan D, Today Task 12 (HIGH
// RISK: changes what is stored). Layout version 6 puts the eight desk tiles
// on every stored board, in front, once, and a fresh board opens on the desk
// alone. The rules pinned here:
//   · every item a person placed keeps its iid, size, cfg and relative order,
//     placeholders, unknown templates, duplicates and null entries included;
//   · a desk tile already on the board is not inserted again and stays where
//     and how it was; a tile hidden after the move stays hidden;
//   · a board the code cannot read (not an array) is left exactly as stored,
//     and the default is shown without being written over it;
//   · the move runs once (gated by `lv`), `v` never moves, and one artist's
//     move never touches another artist's board;
//   · every older layout version still accepted (0 to 5) walks its passes and
//     ends with the desk in front;
//   · the move is not an undo entry, and an undo taken after it writes only
//     to its own artist's board; ⌘Z does nothing behind an open modal dialog.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const DESK = ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-next', 'desk-unusual', 'desk-since'];
const DESK_SIZES = [['desk-streams', '2x2'], ['desk-capture', '1x2'], ['desk-needs', '1x2'],
  ['desk-coverage', '2x1'], ['desk-changed', '2x1'], ['desk-next', '2x1'], ['desk-unusual', '1x1'], ['desk-since', '1x1']];
const SENTENCE = 'Today now opens on eight desk tiles above your own widgets. Nothing you had was removed. Hide any tile from Edit widgets.';

let B; let M; let P; let D; let U; let FL;
test.before(async () => {
  await import(url('screens', 'today', 'widgets', 'index.js'));
  B = await import(url('screens', 'today', 'board.js'));
  M = await import(url('screens', 'today', 'migration.js'));
  P = await import(url('screens', 'today', 'persistence.js'));
  D = await import(url('screens', 'today', 'dock.js'));
  U = await import(url('core', 'undo-stack.js'));
  FL = await import(url('core', 'focus-layers.js'));
});
// A fresh iid counter per test (M-T12-1), as a new window has: the counter in
// board.js is shared across this file, and a high one hides a missing
// `highestIid` in the move.
test.beforeEach(() => { M.clearMigWarnings(); B.resetSeqForTest(); });

const clone = (v) => JSON.parse(JSON.stringify(v));
const iidsOf = (items) => items.filter((i) => i && typeof i === 'object').map((i) => i.iid);
const deskOnly = (items) => items.filter((i) => i && DESK.includes(i.tpl));
const ownOnly = (items) => items.filter((i) => !(i && DESK.includes(i.tpl)));

// ── the plan's own tests ───────────────────────────────────────────────────

test('keeps every saved item, inserts each desk tile once, and a later hide survives a reload', () => {
  const rec = { v: 1, lv: 5, seq: 7, boards: { a: [
    { iid: 'i3', tpl: 'metric', size: '1x1', cfg: { account: 'ig-1', metric: 'followers' } },
    { iid: 'i5', tpl: 'release', size: '2x2', cfg: { release: 'r9' } },
    { iid: 'i7', tpl: 'gone-widget', size: '1x1', cfg: {} },
    { iid: 'i6', tpl: 'desk-next', size: '1x2', cfg: {} }] }, mig: [] };
  const before = clone(rec.boards.a);
  const out = M.migrateBoardLayout(rec);
  const tpls = rec.boards.a.map((i) => i.tpl);
  assert.deepEqual(tpls, ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed',
    'desk-unusual', 'desk-since', 'metric', 'release', 'gone-widget', 'desk-next']);
  assert.deepEqual(rec.boards.a.slice(-4), before, 'every saved item is byte-equal and in its order');
  assert.equal(rec.boards.a.find((i) => i.iid === 'i6').size, '1x2', 'an existing desk tile is kept where and how it was');
  assert.equal(rec.lv, 6); assert.equal(rec.v, 1);
  assert.equal(new Set(rec.boards.a.map((i) => i.iid)).size, rec.boards.a.length);
  assert.deepEqual(out.migrated, ['a']);
  assert.equal(M.migWarnings().at(-1), SENTENCE);
  // hide one, persist, read back, migrate again
  rec.boards.a = rec.boards.a.filter((i) => i.tpl !== 'desk-since');
  const again = M.migrateBoardLayout(rec);
  assert.ok(!rec.boards.a.some((i) => i.tpl === 'desk-since'));
  assert.equal(again.changed, false);
});

test('inserted desk tiles take their default sizes, and each new iid is fresh from the record’s counter', () => {
  const rec = { v: 1, lv: 5, seq: 0, boards: { a: [] }, mig: [] };
  M.migrateBoardLayout(rec);
  assert.deepEqual(rec.boards.a.map((i) => [i.tpl, i.size]), DESK_SIZES);
  for (const i of rec.boards.a) assert.match(i.iid, new RegExp('^' + i.tpl + '#\\d+$'));
  const nums = rec.boards.a.map((i) => Number(i.iid.split('#')[1]));
  assert.ok(nums.every((n) => n <= rec.seq), 'the record’s counter covers every iid it handed out');
  assert.equal(rec.boards.a.find((i) => i.tpl === 'desk-changed').cfg.tab, 'releases', 'each tile opens on its own default');
});

test('a saved board keeps every widget it has, the old stock three included', () => {
  const rec = { v: 1, lv: 5, seq: 3, boards: { a: [
    { iid: 'i1', tpl: 'release', size: '2x1', cfg: {} }, { iid: 'i2', tpl: 'streams', size: '2x1', cfg: {} }, { iid: 'i3', tpl: 'posts', size: '2x1', cfg: {} }] }, mig: [] };
  M.migrateBoardLayout(rec);
  assert.deepEqual(rec.boards.a.slice(-3).map((i) => [i.iid, i.tpl, i.size]), [['i1', 'release', '2x1'], ['i2', 'streams', '2x1'], ['i3', 'posts', '2x1']]);
  assert.equal(rec.boards.a.length, 11);
});

test('a fresh board is the desk only, and Release, Streams and Posts stay in the dock', () => {
  assert.deepEqual(B.DESK_TPLS, DESK);
  assert.deepEqual(M.DESK_TPLS, DESK);
  assert.deepEqual(B.defaultBoard().map((i) => i.tpl), DESK);
  // Live look 2: a fresh board's capture tile is 1x1 and Unusual moves 2x1;
  // layout v6 still inserts the desk as it shipped (DESK_SIZES).
  assert.deepEqual(B.defaultBoard().map((i) => [i.tpl, i.size]), DESK_SIZES.map(([t, z]) => [t, t === 'desk-capture' ? '1x1' : (t === 'desk-unusual' ? '2x1' : z)]));
  assert.deepEqual(M.DESK_LAYOUT_V6.map((x) => [x.tpl, x.size]), DESK_SIZES);
  const dockTpls = D.trayList(B.defaultBoard()); // the gallery rows, by template id
  for (const tpl of ['release', 'streams', 'posts']) assert.ok(dockTpls.includes(tpl), `${tpl} is addable from the dock`);
});

test('a desk tile whose body is only a sentence stays in the grid', () => {
  for (const tpl of DESK) assert.equal(B.getWidget(tpl).quiet, false, tpl);
  const items = [{ iid: 'd1', tpl: 'desk-unusual', size: '1x1', cfg: {} }];
  const part = B.viewPartition(items, { data: { d1: { phase: 'ready', value: { moves: [] }, error: null } } });
  assert.deepEqual(part.grid.map((g) => g.item.iid), ['d1']);
  assert.equal(part.quiet.length, 0);
});

test('the migration sentence has no em dash and no cause word', () => {
  M.migrateBoardLayout({ v: 1, lv: 5, seq: 0, boards: { a: [] }, mig: [] });
  const s = M.migWarnings().join(' ');
  assert.match(s, /Nothing you had was removed\./);
  assert.doesNotMatch(SENTENCE, /—|because|due to/);
});

// ── every board shape a person can have ────────────────────────────────────

test('a v5 board with its own order and sizes keeps both; the desk goes in front', () => {
  const own = [
    { iid: 'goal#4', tpl: 'goal', size: '1x1', cfg: { goal: 'g1' } },
    { iid: 'posts#2', tpl: 'posts', size: '2x2', cfg: {} },
    { iid: 'metric#9', tpl: 'metric', size: '2x1', cfg: { account: 'tt-1', metric: 'views' } },
    { iid: 'desk-streams#11', tpl: 'desk-streams', size: '2x1', cfg: {} },
    { iid: 'release#1', tpl: 'release', size: '1x1', cfg: { release: 'r2' } },
  ];
  const rec = { v: 1, lv: 5, seq: 11, chrome: 'tinted', chromeBy: { a: 'bare' }, boards: { a: clone(own) }, mig: ['older line'] };
  M.migrateBoardLayout(rec);
  assert.deepEqual(ownOnly(rec.boards.a).concat([]).length, 4);
  // the person's own items, in their order, untouched (the existing desk tile included)
  const kept = rec.boards.a.filter((i) => own.some((o) => o.iid === i.iid));
  assert.deepEqual(kept, own);
  assert.deepEqual(rec.boards.a.slice(0, 7).map((i) => i.tpl), DESK.filter((t) => t !== 'desk-streams'));
  assert.equal(rec.chrome, 'tinted'); assert.deepEqual(rec.chromeBy, { a: 'bare' });
  assert.ok(rec.seq >= 18, 'seven iids handed out past 11');
  assert.equal(new Set(iidsOf(rec.boards.a)).size, rec.boards.a.length);
});

test('a board with tiles hidden from it keeps them hidden: only desk tiles are added, nothing comes back', () => {
  // the person removed Posts and Streams long ago; Release and a metric stay
  const rec = { v: 1, lv: 5, seq: 5, boards: { a: [
    { iid: 'release#1', tpl: 'release', size: '2x1', cfg: {} }, { iid: 'metric#5', tpl: 'metric', size: '1x1', cfg: {} }] }, mig: [] };
  M.migrateBoardLayout(rec);
  const tpls = rec.boards.a.map((i) => i.tpl);
  assert.ok(!tpls.includes('posts') && !tpls.includes('streams'), 'a widget removed before stays removed');
  assert.deepEqual(tpls, DESK.concat(['release', 'metric']));
});

test('a board already at v6 is not examined: a desk tile hidden there stays hidden', () => {
  const items = [{ iid: 'desk-streams#1', tpl: 'desk-streams', size: '2x2', cfg: {} }, { iid: 'posts#2', tpl: 'posts', size: '2x1', cfg: {} }];
  const rec = { v: 1, lv: 6, seq: 2, boards: { a: clone(items) }, mig: [] };
  const out = M.migrateBoardLayout(rec);
  assert.equal(out.changed, false);
  assert.deepEqual(rec.boards.a, items);
  assert.equal(rec.seq, 2);
  assert.deepEqual(M.migWarnings(), []);
});

test('running the move twice changes nothing the second time', () => {
  const rec = { v: 1, lv: 5, seq: 1, boards: { a: [{ iid: 'posts#1', tpl: 'posts', size: '2x1', cfg: {} }], b: [] }, mig: [] };
  M.migrateBoardLayout(rec);
  const once = clone(rec);
  const warnings = M.migWarnings().length;
  const again = M.migrateBoardLayout(rec);
  assert.equal(again.changed, false);
  assert.deepEqual(rec, once);
  assert.equal(M.migWarnings().length, warnings);
});

test('every older layout version still accepted walks its passes and ends with the desk in front', () => {
  // lv 0: the pre-1.7 stock board walks every pass
  const legacy = M.legacyStockLayout().map((x, i) => ({ iid: x.tpl + '#' + (i + 1), tpl: x.tpl, size: x.size, cfg: {} }));
  const rec0 = { v: 1, lv: 0, seq: 14, boards: { a: legacy }, mig: [] };
  M.migrateBoardLayout(rec0);
  assert.equal(rec0.lv, 6);
  assert.deepEqual(rec0.boards.a.slice(0, 8).map((i) => i.tpl), DESK);
  const rest = rec0.boards.a.slice(8).map((i) => i.tpl);
  for (const cut of ['collector-health', 'digest', 'notify-findings', 'movement', 'team-integrity', 'badge-findings']) assert.ok(!rest.includes(cut), cut + ' stripped');
  assert.deepEqual(rest, ['streams', 'milestones', 'metric', 'posts', 'release', 'saved-answer'], 'passes 3 and 4 ran in order under the desk');
  for (const lv of [1, 2, 3, 4, 5]) {
    const own = [{ iid: 'goal#2', tpl: 'goal', size: '1x1', cfg: { goal: 'g' } }, { iid: 'posts#3', tpl: 'posts', size: '2x1', cfg: {} }];
    const rec = { v: 1, lv, seq: 3, boards: { a: clone(own) }, mig: [] };
    M.migrateBoardLayout(rec);
    assert.equal(rec.lv, 6, 'lv ' + lv);
    assert.equal(rec.v, 1, 'lv ' + lv);
    assert.deepEqual(rec.boards.a.slice(0, 8).map((i) => i.tpl), DESK, 'lv ' + lv);
    assert.deepEqual(rec.boards.a.slice(8), own, 'lv ' + lv + ': own items byte-equal');
  }
});

test('a board the code cannot read is left as stored; unknown ids, duplicates and null entries are kept', () => {
  const odd = [
    null,
    { iid: 'x#1', tpl: 'no-such-widget', size: '9x9', cfg: { keep: true } },
    { iid: 'posts#2', tpl: 'posts', size: '2x1', cfg: {} },
    { iid: 'posts#2', tpl: 'posts', size: '2x1', cfg: { dup: 1 } },
    'a string',
    { iid: 'desk-next#3', tpl: 'desk-next', size: '1x1', cfg: {} },
    { iid: 'desk-next#4', tpl: 'desk-next', size: '2x1', cfg: {} },
    { tpl: 42 },
  ];
  const rec = { v: 1, lv: 5, seq: 4, boards: { s: 'not a board', o: { 0: { tpl: 'posts' } }, n: null, odd: clone(odd) }, mig: [] };
  const out = M.migrateBoardLayout(rec);
  assert.equal(rec.boards.s, 'not a board');
  assert.deepEqual(rec.boards.o, { 0: { tpl: 'posts' } });
  assert.equal(rec.boards.n, null);
  assert.deepEqual(out.migrated, ['odd']);
  assert.deepEqual(rec.boards.odd.slice(7), odd, 'every stored entry, odd ones included, in its order');
  assert.deepEqual(rec.boards.odd.slice(0, 7).map((i) => i.tpl), DESK.filter((t) => t !== 'desk-next'), 'desk-next is there (twice): not added a third time');
  const fresh = rec.boards.odd.slice(0, 7).map((i) => i.iid);
  assert.ok(!fresh.some((i) => iidsOf(odd).includes(i)), 'no new iid repeats a stored one');
  // insertDeskTiles alone: not an array is returned as it is
  assert.deepEqual(M.insertDeskTiles('nope', { seq: 0 }), { items: 'nope', added: [] });
  assert.deepEqual(M.insertDeskTiles(null, { seq: 0 }), { items: null, added: [] });
});

test('a stored iid past the record’s counter is never handed out again', () => {
  const rec = { v: 1, lv: 5, seq: 2, boards: { a: [{ iid: 'desk-streams#40', tpl: 'desk-streams', size: '2x2', cfg: {} }], b: [{ iid: 'metric#55', tpl: 'metric', size: '1x1', cfg: {} }] }, mig: [] };
  M.migrateBoardLayout(rec);
  const all = [...rec.boards.a, ...rec.boards.b].map((i) => i.iid);
  assert.equal(new Set(all).size, all.length);
  const nums = all.map((i) => Number(i.split('#')[1]));
  assert.ok(nums.filter((n) => n !== 40 && n !== 55).every((n) => n > 55));
  assert.ok(rec.seq >= Math.max(...nums));
});

test('two artists with different boards: each keeps its own, and one artist’s move never reaches the other', () => {
  const a = [{ iid: 'posts#1', tpl: 'posts', size: '2x2', cfg: {} }, { iid: 'goal#2', tpl: 'goal', size: '1x1', cfg: { goal: 'ga' } }];
  const b = [{ iid: 'desk-streams#3', tpl: 'desk-streams', size: '2x1', cfg: {} }, { iid: 'release#4', tpl: 'release', size: '2x1', cfg: { release: 'rb' } }];
  const rec = { v: 1, lv: 5, seq: 4, boards: { a: clone(a), b: clone(b) }, mig: [] };
  M.migrateBoardLayout(rec);
  assert.deepEqual(ownOnly(rec.boards.a), a);
  assert.deepEqual(rec.boards.b.filter((i) => b.some((o) => o.iid === i.iid)), b);
  assert.equal(deskOnly(rec.boards.a).length, 8);
  assert.equal(deskOnly(rec.boards.b).length, 8);
  const aIids = new Set(iidsOf(rec.boards.a));
  assert.ok(iidsOf(rec.boards.b).every((i) => !aIids.has(i)), 'no item is shared between the two boards');
  assert.notEqual(rec.boards.a, rec.boards.b);
  assert.equal(M.migWarnings().filter((w) => w === SENTENCE).length, 1, 'the sentence is said once per run, not once per artist (M-T12-3)');
  // a board of an artist no longer on the roster is moved like any other and left in place
  const rec2 = { v: 1, lv: 5, seq: 0, boards: { gone: [{ iid: 'posts#1', tpl: 'posts', size: '2x1', cfg: {} }] }, mig: [] };
  M.migrateBoardLayout(rec2);
  assert.equal(rec2.boards.gone.length, 9);
});

// ── through the board as the app loads it ──────────────────────────────────

const BOARDS_KEY = 'today.boards.v1';
const LEGACY_KEY = 'today.layout.v2';
const ARTISTS = [{ id: 'ws-a', name: 'Artist A' }, { id: 'ws-b', name: 'Artist B' }];
const realSetTimeout = globalThis.setTimeout;
const unref = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };
let fresh = 0;

function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  return {
    values,
    getItem(k) { return values.has(k) ? values.get(k) : null; },
    setItem(k, v) { values.set(k, String(v)); },
    removeItem(k) { values.delete(k); },
  };
}

async function boot(seed, active = 'ws-a') {
  const doc = new KitDocument();
  await mount(doc, '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>');
  const storage = memoryStorage(seed);
  const restore = install(doc, { localStorage: storage, setTimeout: (fn, ms, ...a) => unref(realSetTimeout(fn, ms, ...a)) });
  fresh += 1;
  const H = await import(url('screens', 'today', 'handlers.js') + '?desk-mig=' + fresh);
  U.clearUndo();
  H.initBoard({ artists: ARTISTS, activeArtistId: active });
  const stored = () => JSON.parse(storage.getItem(BOARDS_KEY));
  return { H, doc, storage, restore, stored };
}

const v5 = (boards, extra = {}) => ({ v: 1, lv: 5, seq: 20, chrome: 'hairline', chromeBy: {}, boards, mig: [], ...extra });

test('on load: a v5 record moves to v6 once, keeps v 1, and leaves the legacy key and every other key alone', async () => {
  // cfgs the load keeps as they are (the board's own load-time cfg check,
  // boardStateFor normalizeCfg, prunes a choice this test's empty catalog
  // cannot serve; that is not the move)
  const a = [{ iid: 'posts#7', tpl: 'posts', size: '2x2', cfg: {} }, { iid: 'release#8', tpl: 'release', size: '1x1', cfg: {} }];
  const b = [{ iid: 'metric#9', tpl: 'metric', size: '2x1', cfg: { account: 'x', metric: 'followers' } }];
  const legacy = '{"anything":"the owner had"}';
  const { H, storage, restore, stored } = await boot({ [BOARDS_KEY]: JSON.stringify(v5({ 'ws-a': a, 'ws-b': b })), [LEGACY_KEY]: legacy, 'today.workspace.v1': 'ws-a' });
  try {
    const rec = stored();
    assert.equal(rec.v, 1);
    assert.equal(rec.lv, 6);
    // M-T12-2: the stored counter covers every iid on every board, the other
    // artist's new desk tiles included, so no later iid repeats one.
    const nums = Object.values(rec.boards).flat().map((i) => Number(String(i.iid).split('#')[1]));
    assert.ok(nums.every((n) => rec.seq >= n), 'stored seq ' + rec.seq + ' covers every iid');
    assert.equal(rec.mig.filter((w) => w === SENTENCE).length, 1, 'one sentence for two boards moved');
    assert.deepEqual(rec.boards['ws-a'].slice(8), a);
    assert.deepEqual(rec.boards['ws-b'].slice(8), b, 'the other artist’s board moved too, with its own items');
    assert.deepEqual(rec.boards['ws-a'].slice(0, 8).map((i) => i.tpl), DESK);
    assert.equal(storage.getItem(LEGACY_KEY), legacy, 'the legacy key is read and never written');
    assert.deepEqual([...storage.values.keys()].sort(), [BOARDS_KEY, LEGACY_KEY, 'today.workspace.v1'].sort(), 'no other key was written');
    assert.equal(U.canUndo(), false, 'the move is not an undo entry');
    assert.deepEqual(H.boardSnapshot().items.map((i) => i.tpl), DESK.concat(['posts', 'release']));
    assert.ok(H.boardSnapshot().migWarnings.includes(SENTENCE));
  } finally { restore(); }
  // a reload after a hide: the hide survives
  const rec = stored();
  rec.boards['ws-a'] = rec.boards['ws-a'].filter((i) => i.tpl !== 'desk-unusual');
  const again = await boot({ [BOARDS_KEY]: JSON.stringify(rec) });
  try {
    assert.ok(!again.H.boardSnapshot().items.some((i) => i.tpl === 'desk-unusual'));
    assert.deepEqual(again.stored().boards['ws-a'], rec.boards['ws-a']);
    assert.deepEqual(again.stored().boards['ws-b'], rec.boards['ws-b']);
  } finally { again.restore(); }
});

test('on load: a board the code cannot read is shown as the default and is not written over', async () => {
  const { H, restore, stored } = await boot({ [BOARDS_KEY]: JSON.stringify(v5({ 'ws-a': 'garbled', 'ws-b': [{ iid: 'posts#1', tpl: 'posts', size: '2x1', cfg: {} }] })) });
  try {
    assert.deepEqual(H.boardSnapshot().items.map((i) => i.tpl), DESK, 'the default is shown');
    assert.equal(stored().boards['ws-a'], 'garbled', 'the stored value is left as it is');
    assert.equal(stored().lv, 6);
    assert.deepEqual(stored().boards['ws-b'].slice(8).map((i) => i.iid), ['posts#1']);
  } finally { restore(); }
  const n = await boot({ [BOARDS_KEY]: JSON.stringify(v5({ 'ws-a': null })) });
  try {
    assert.deepEqual(n.H.boardSnapshot().items.map((i) => i.tpl), DESK);
    assert.equal(n.stored().boards['ws-a'], null);
  } finally { n.restore(); }
});

test('a fresh profile opens on the desk alone, and Restore defaults gives the desk; its undo puts the stock three back', async () => {
  const { H, restore, stored } = await boot({ [BOARDS_KEY]: JSON.stringify({ ...v5({ 'ws-a': [
    { iid: 'release#1', tpl: 'release', size: '2x1', cfg: {} }, { iid: 'streams#2', tpl: 'streams', size: '2x1', cfg: {} }, { iid: 'posts#3', tpl: 'posts', size: '2x1', cfg: {} }] }), lv: 6 }) });
  try {
    const before = stored().boards['ws-a'];
    H.boardActions.reset({ dataset: {} }, undefined, 'click');
    assert.deepEqual(H.boardSnapshot().items.map((i) => i.tpl), DESK);
    const r = await U.undoLast();
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(stored().boards['ws-a'], before);
  } finally { restore(); U.clearUndo(); }
  const none = await boot({});
  try {
    assert.deepEqual(none.H.boardSnapshot().items.map((i) => i.tpl), DESK);
    assert.equal(none.stored().lv, 6);
  } finally { none.restore(); }
});

test('after the move, an undo on one artist’s board never writes another’s, and ⌘Z waits behind an open dialog', async () => {
  const a = [{ iid: 'posts#7', tpl: 'posts', size: '2x2', cfg: {} }];
  const b = [{ iid: 'metric#9', tpl: 'metric', size: '2x1', cfg: {} }];
  const { H, doc, restore, stored } = await boot({ [BOARDS_KEY]: JSON.stringify(v5({ 'ws-a': a, 'ws-b': b })) });
  try {
    const capture = H.boardSnapshot().items.find((i) => i.tpl === 'desk-capture').iid;
    H.boardActions.remove({ dataset: { wid: capture } }, undefined, 'click');
    assert.equal(U.canUndo(), true);
    H.initBoard({ artists: ARTISTS, activeArtistId: 'ws-b' });
    const bBefore = JSON.stringify(stored().boards['ws-b']);
    const aBefore = JSON.stringify(stored().boards['ws-a']);
    const refused = await U.undoLast();
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /Artist A’s board/);
    assert.equal(JSON.stringify(stored().boards['ws-b']), bBefore, 'artist B’s board is untouched');
    assert.equal(JSON.stringify(stored().boards['ws-a']), aBefore, 'and A’s is not written from B');
    assert.ok(!stored().boards['ws-a'].some((i) => i.iid === capture));
    // back on A: ⌘Z behind an open aria-modal dialog does nothing
    H.initBoard({ artists: ARTISTS, activeArtistId: 'ws-a' });
    await mount(doc, '<div role="dialog" aria-modal="true">a dialog</div>');
    assert.equal(FL.hasModalLayer(), true);
    const ev = { key: 'z', metaKey: true, target: doc.body, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(U.handleUndoKey(ev, { doc }), false);
    assert.ok(!stored().boards['ws-a'].some((i) => i.iid === capture), 'nothing ran');
  } finally { restore(); U.clearUndo(); }
});
