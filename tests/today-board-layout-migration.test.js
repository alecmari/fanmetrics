'use strict';

// today-board-layout-migration.test.js — B6 / F-10 residual.
//
// F-10 reordered the STOCK board so `collector-health` leads. That ruling
// reached new workspaces and nobody else: a stored board is replayed verbatim,
// and DEFAULT_LAYOUT is only consulted when there is nothing stored. Every
// owner who had already opened Today kept the pre-F-10 arrangement forever.
//
// migration.js now carries a LAYOUT VERSION (`record.lv`, separate from the
// storage-format `v`, which readBoardsRecord checks for equality and therefore
// may not move) and a one-time reorder gated on it.
//
// The reorder is deliberately timid, and these three cases are the whole
// contract:
//
//   OLD STOCK    → migrated. A board that is, item for item and size for size,
//                  exactly what we handed the owner is one they have not
//                  arranged, so reordering it takes nothing away from them.
//   CUSTOMISED   → untouched. Any difference at all — an item added, removed,
//                  resized or moved — means the owner arranged this board, and
//                  a board somebody arranged is not ours to rearrange.
//   ALREADY NEW  → nothing to do, and the version stamp is what says so.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function load() {
  const board = await import(rendererUrl('screens/today/board.js'));
  await import(rendererUrl('screens/today/widgets/index.js'));
  const mig = await import(rendererUrl('screens/today/migration.js'));
  const persist = await import(rendererUrl('screens/today/persistence.js'));
  return { board, mig, persist };
}

async function loadHandlersFresh() {
  return import(rendererUrl('screens/today/handlers.js') + '?legacy-layout-regression=' + Math.random());
}

function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  return {
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
  };
}

/** The exact stored shape produced by the legacy v2 migration. */
function storedFrom(layout, mig) {
  return mig.migrateLegacyBoard({
    present: true,
    parsed: { v: 2, items: layout.map((x) => ({ id: x.tpl, size: x.size })), chrome: 'hairline' },
  }, 'Test workspace').items;
}

// 2026-09-30 optimize-16 cleanup: the owner cut eleven Today widgets and their
// templates were deleted. The F-10 reorder (collector-health to the front of an
// exact pre-F-10 stock board) is RETIRED — its only mover is a cut widget — so
// the board migration is now three passes, each version-gated:
//   strip    drop every cut widget from EVERY stored board (CUT_WIDGET_TPLS at
//            lv < 2, CUT_WIDGET_TPLS_V5 at lv < 5);
//   kind-map map the old catalogue/posts templates onto streams/release/posts;
//   rename   metric-chart/goal-tracker/explore-pin/saved-investigations onto
//            metric/goal/saved-answer.
// Tests that pinned the retired reorder, and the ones that pinned the two
// "mixed historical iid scheme" / "monotonic defaultBoard" paths that existed
// only to feed it, were deleted in that commit.

const CUT_TPLS = [
  'collector-health', 'digest', 'notify-findings', 'movement', 'team-integrity',
  'badge-findings', 'capture-actions', 'follower-mix', 'head-to-head', 'cross-platform-matchup', 'geography',
];

/** Stored items for a layout, exactly as a board written by an older build holds them. */
function storedDirect(layout) {
  return layout.map((x) => ({ iid: x.tpl + '#1', tpl: x.tpl, size: x.size, cfg: {} }));
}

// 1.9 Plan D, Today Task 12: layout v6 puts the eight desk tiles in front of
// every board. The passes below are pinned on the person's own items, so the
// desk is read off the front first (r19-d-today-desk-migration.test.js pins
// the v6 pass itself).
const DESK = ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-next', 'desk-unusual', 'desk-since'];
const own = (list) => list.filter((x) => DESK.indexOf(x.tpl) < 0);
const DESK_LINE = /Nothing you had was removed\./;

/** What the strip + kind-map + rename passes must produce for `items`. */
function expectedAfter(mig, items) {
  const strippedBefore = items.filter((it) => CUT_TPLS.indexOf(it.tpl) < 0);
  const { items: mapped0, mapped } = mig.mapToKinds(strippedBefore);
  const { items: expected, renamed } = mig.renameToV4Kinds(mapped0);
  return { strippedBefore, expected, mapped, renamed };
}

test('B6 · OLD STOCK → migrated once: cut widgets dropped, then mapped to kinds', async () => {
  const { mig, persist } = await load();
  mig.clearMigWarnings();

  const legacy = mig.legacyStockLayout();
  const before = storedDirect(legacy);
  const record = { v: 1, lv: 0, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: before }, mig: [] };

  const out = mig.migrateBoardLayout(record);

  assert.deepEqual(out.migrated, ['ws1'], 'the stock board was migrated');
  assert.equal(out.changed, true);
  assert.equal(record.lv, persist.BOARD_LAYOUT_VERSION, 'and the record is stamped');

  assert.deepEqual(record.boards.ws1.slice(0, 8).map((x) => x.tpl), DESK, 'v6: the desk in front');
  const after = own(record.boards.ws1);
  for (const cut of CUT_TPLS) assert.ok(!after.some((it) => it.tpl === cut), `${cut} was dropped`);
  for (const mapped of ['quiet-gainers', 'streaming-snapshot', 'top-movers', 'latest-posts', 'pinned-release']) {
    assert.ok(!after.some((it) => it.tpl === mapped), `${mapped} was mapped away`);
  }
  assert.deepEqual(after.map((x) => x.tpl),
    ['streams', 'milestones', 'metric', 'posts', 'release', 'saved-answer'],
    'survivors keep their order; mapped/renamed kinds sit at their first member\'s slot');
  const beforeByTpl = new Map(before.map((it) => [it.tpl, it]));
  assert.deepEqual(after.find((it) => it.tpl === 'milestones'), beforeByTpl.get('milestones'),
    'milestones kept its own iid/size/cfg');
  for (const kind of ['streams', 'posts', 'release']) {
    const it = after.find((x) => x.tpl === kind);
    assert.ok(it, `${kind} is present`);
    assert.ok(['1x1', '2x1', '2x2'].indexOf(it.size) >= 0, `${kind} has a legal v3 size`);
  }

  // One warning per pass that changed something: the brief move (lv < 2), the
  // six widgets deleted in the second cut (lv < 5), the kind-map, the rename,
  // and the desk (lv < 6).
  const warnings = mig.migWarnings();
  assert.equal(warnings.length, 5, 'one warning per pass, not one per item');
  assert.match(warnings[4], DESK_LINE);
  assert.match(warnings[0], /weekly brief/i);
  assert.match(warnings[1], /no longer exist in this version/i);
  assert.match(warnings[2], /Streams, Release and Posts/);
  assert.match(warnings[3], /gallery now offers 7 kinds/);

  // IDEMPOTENT. A second pass must not touch the board again.
  const snapshot = JSON.stringify(record.boards.ws1);
  const second = mig.migrateBoardLayout(record);
  assert.deepEqual(second.migrated, [], 'a second pass migrates nothing');
  assert.equal(JSON.stringify(record.boards.ws1), snapshot, 'and changes nothing');
});

test('B6 · a v4 board still holding the six second-cut widgets loses exactly those, with one warning', async () => {
  const { mig, persist } = await load();
  mig.clearMigWarnings();
  const items = [
    { iid: 'streams#1', tpl: 'streams', size: '2x1', cfg: {} },
    { iid: 'geography#1', tpl: 'geography', size: '2x1', cfg: { release: 'x' } },
    { iid: 'head-to-head#1', tpl: 'head-to-head', size: '2x1', cfg: {} },
    { iid: 'tasks#1', tpl: 'tasks', size: '2x1', cfg: { keep: 'me' } },
    { iid: 'badge-findings#1', tpl: 'badge-findings', size: '2x1', cfg: {} },
    { iid: 'follower-mix#1', tpl: 'follower-mix', size: '2x1', cfg: {} },
    { iid: 'capture-actions#1', tpl: 'capture-actions', size: '2x1', cfg: {} },
    { iid: 'cross-platform-matchup#1', tpl: 'cross-platform-matchup', size: '2x1', cfg: {} },
  ];
  const record = { v: 1, lv: 4, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: items }, mig: [] };
  const out = mig.migrateBoardLayout(record);
  assert.deepEqual(out.migrated, ['ws1']);
  assert.deepEqual(own(record.boards.ws1).map((x) => x.tpl), ['streams', 'tasks']);
  assert.deepEqual(own(record.boards.ws1)[1].cfg, { keep: 'me' }, 'the survivor is untouched, cfg included');
  assert.equal(record.lv, persist.BOARD_LAYOUT_VERSION);
  assert.equal(mig.migWarnings().length, 2, 'the cut, then the desk');
  assert.match(mig.migWarnings()[0], /6 widgets/);
  assert.match(mig.migWarnings()[1], DESK_LINE);
});

test('B6 · a legacy v2 board naming a cut widget drops it with a stated reason, never a placeholder', async () => {
  const { mig } = await load();
  mig.clearMigWarnings();
  const out = mig.migrateLegacyBoard({
    present: true,
    parsed: { v: 2, items: [{ id: 'digest', size: 'row' }, { id: 'milestones', size: '2x1' }, { id: 'geography', size: '2x1' }], chrome: 'hairline' },
  }, 'Test workspace');
  assert.deepEqual(out.items.map((x) => x.tpl), ['milestones']);
  assert.ok(!out.items.some((x) => x.tpl === 'unsupported-widget'));
  assert.equal(mig.migWarnings().filter((w) => /was removed from Today/.test(w)).length, 2);
});

// A customized board is never REARRANGED — but the cut-widget strip and the
// v3/v4 kind-mapping are rules that apply regardless, with every other custom
// widget preserved in its original relative position. The expected shape is
// computed with the real `mig.mapToKinds` / `mig.renameToV4Kinds`, so this
// test tracks KIND_MAP instead of re-deriving it.
test('B6 · CUSTOMISED → the cut widgets still go, and mapped ones merge into kinds', async () => {
  const { mig } = await load();
  const legacy = mig.legacyStockLayout();

  const cases = {
    'one item resized': () => {
      const s = storedDirect(legacy);
      s[3].size = '2x2';
      return s;
    },
    'one item removed (a non-cut one)': () => storedDirect(legacy).slice(0, -1),
    'one item added': () => {
      const s = storedDirect(legacy);
      s.push({ iid: 'explore-pin#99', tpl: 'explore-pin', size: '2x1', cfg: {} });
      return s;
    },
    'two non-cut items swapped': () => {
      const s = storedDirect(legacy);
      const t = s[4]; s[4] = s[5]; s[5] = t;
      return s;
    },
  };

  for (const [name, build] of Object.entries(cases)) {
    mig.clearMigWarnings();
    const items = build();
    const record = { v: 1, lv: 0, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: items }, mig: [] };
    const { strippedBefore, expected, mapped, renamed } = expectedAfter(mig, items);
    const renamedFrom = renamed.map((r) => r.from);
    const unmappedBefore = strippedBefore.filter((it) => mapped.indexOf(it.tpl) < 0 && renamedFrom.indexOf(it.tpl) < 0);

    const out = mig.migrateBoardLayout(record);
    const after = own(record.boards.ws1);

    for (const cut of CUT_TPLS) assert.ok(!after.some((it) => it.tpl === cut), `${name}: ${cut} dropped`);
    assert.deepEqual(after.map((x) => x.tpl), expected.map((x) => x.tpl), `${name}: matches mapToKinds' own shape`);
    for (const it of unmappedBefore) {
      assert.deepEqual(after.find((x) => x.iid === it.iid), it, `${name}: ${it.tpl} untouched`);
    }
    assert.deepEqual(out.migrated, ['ws1'], `${name}: migrated (cut widgets were present)`);
    assert.ok(mig.migWarnings().length >= 1, `${name}: told about the change`);
  }
});

// The scenario an owner actually hits — a stored old 14-widget stock layout
// that ALSO carries a widget the owner added themselves. The custom widget and
// its position among the survivors are untouched.
test('B6 · a customized old 14-widget stock layout migrates: cut widgets go and kinds merge, the custom widget does not', async () => {
  const { mig } = await load();
  mig.clearMigWarnings();

  const before = storedDirect(mig.legacyStockLayout());
  const customWidget = { iid: 'tasks#custom-1', tpl: 'tasks', size: '2x1', cfg: { ownerPin: 'keep-me' } };
  before.splice(5, 0, customWidget);

  const record = { v: 1, lv: 0, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: before }, mig: [] };
  const out = mig.migrateBoardLayout(record);

  assert.deepEqual(out.migrated, ['ws1'], 'a stored 14-widget-plus-custom board is migrated');
  const after = own(record.boards.ws1);
  for (const cut of CUT_TPLS) assert.ok(!after.some((it) => it.tpl === cut), `${cut} was dropped`);
  for (const mapped of ['quiet-gainers', 'streaming-snapshot', 'top-movers', 'latest-posts', 'pinned-release']) {
    assert.ok(!after.some((it) => it.tpl === mapped), `${mapped} was mapped away`);
  }
  assert.deepEqual(after.find((it) => it.iid === 'tasks#custom-1'), customWidget,
    'the custom widget is untouched, cfg included');
  const { expected } = expectedAfter(mig, before);
  assert.deepEqual(after.map((x) => x.tpl), expected.map((x) => x.tpl),
    'the survivors, custom widget included, match mapToKinds\' own shape');
  assert.equal(after.length, 7, '6 survivors (milestones + 5 kinds) plus the 1 custom');
});

// A board with NO cut widgets and NOTHING mappable: the strip, kind-map and
// rename passes leave it byte for byte; only v6 adds the desk in front.
test('B6 · a board with no cut or mappable widgets is fully untouched', async () => {
  const { mig } = await load();
  const items = [
    { iid: 'milestones#1', tpl: 'milestones', size: '2x1', cfg: {} },
    { iid: 'tasks#1', tpl: 'tasks', size: '2x1', cfg: {} },
    { iid: 'goal#1', tpl: 'goal', size: '2x1', cfg: {} },
  ];
  mig.clearMigWarnings();
  const record = { v: 1, lv: 0, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: items }, mig: [] };
  const snapshot = JSON.stringify(items);

  const out = mig.migrateBoardLayout(record);

  assert.deepEqual(out.migrated, ['ws1'], 'v6 adds the desk');
  assert.equal(JSON.stringify(record.boards.ws1.slice(8)), snapshot, 'its own items byte-identical — nothing else to do');
  assert.equal(JSON.stringify(own(record.boards.ws1)), snapshot);
  assert.equal(mig.migWarnings().length, 1);
  assert.match(mig.migWarnings()[0], DESK_LINE);
  // with the desk already on it, the board is the true no-op case
  mig.clearMigWarnings();
  const full = record.boards.ws1.slice();
  const rec2 = { v: 1, lv: 0, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: full }, mig: [] };
  const out2 = mig.migrateBoardLayout(rec2);
  assert.deepEqual(out2.migrated, []);
  assert.deepEqual(out2.skipped, ['ws1']);
  assert.deepEqual(mig.migWarnings(), []);
});

// `milestones` is NOT a cut widget and NOT mapped, so a customized field on it
// survives every pass byte-identical.
test('B6 · CUSTOMISED fields on an unmapped widget → untouched by any pass', async () => {
  const { mig } = await load();
  const legacy = mig.legacyStockLayout();
  const cases = {
    'custom iid': (m) => { m.iid = 'milestones#99'; },
    'custom cfg': (m) => { m.cfg = { ownerChoice: 'keep-me' }; },
    'extra persisted field': (m) => { m.ownerNote = 'keep-me'; },
  };

  for (const [name, mutate] of Object.entries(cases)) {
    mig.clearMigWarnings();
    const items = storedDirect(legacy);
    mutate(items.find((it) => it.tpl === 'milestones'));
    const record = { v: 1, lv: 0, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: items }, mig: [] };
    const customized = items.find((it) => it.tpl === 'milestones');

    const out = mig.migrateBoardLayout(record);

    assert.deepEqual(out.migrated, ['ws1'], `${name}: migrated (cut/mappable widgets were present)`);
    const after = record.boards.ws1;
    assert.deepEqual(after.find((it) => it.tpl === 'milestones'), customized,
      `${name}: the customized field survives untouched`);
    for (const cut of CUT_TPLS) assert.ok(!after.some((it) => it.tpl === cut), `${name}: ${cut} still dropped`);
  }
});

// This legacy v2 stock board runs through migrateLegacyBoard (which drops the
// cut widgets with a stated reason), then migrateBoardLayout's kind-map and
// rename passes.
test('B6 · initBoard sends a stock legacy v2 board through the current layout migration', async () => {
  const { mig, persist } = await load();
  const raw = {
    v: 2,
    items: mig.legacyStockLayout().map((x) => ({ id: x.tpl, size: x.size })),
    chrome: 'hairline',
  };
  const prior = globalThis.localStorage;
  const storage = memoryStorage({ 'today.layout.v2': JSON.stringify(raw) });
  globalThis.localStorage = storage;
  try {
    const { initBoard, boardSnapshot } = await loadHandlersFresh();
    initBoard({ artists: [{ id: 'ws1', name: 'Test workspace' }], activeArtistId: 'ws1' });
    const liveItems = boardSnapshot().items;
    assert.deepEqual(liveItems.slice(0, 8).map((x) => x.tpl), DESK, 'v6: the desk in front');
    assert.deepEqual(own(liveItems).map((x) => x.tpl),
      ['streams', 'milestones', 'metric', 'posts', 'release', 'saved-answer'],
      'legacy stock data is assessed by the same strip-map-rename migration as a stored record');
    const saved = JSON.parse(storage.getItem('today.boards.v1'));
    assert.equal(saved.lv, persist.BOARD_LAYOUT_VERSION, 'the record is stamped only after the migration has run');
  } finally {
    if (prior === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prior;
  }
});

test('B6 · initBoard keeps a customized (non-cut) order, but still strips and kind-maps it', async () => {
  const { mig, persist } = await load();
  const layout = mig.legacyStockLayout();
  // Swap two NON-CUT items (quiet-gainers / milestones) — an owner arrangement.
  // quiet-gainers is itself a v3-mapped id, so it merges into `streams` at ITS
  // swapped slot.
  const qgIdx = layout.findIndex((x) => x.tpl === 'quiet-gainers');
  const msIdx = layout.findIndex((x) => x.tpl === 'milestones');
  const t = layout[qgIdx]; layout[qgIdx] = layout[msIdx]; layout[msIdx] = t;
  const raw = { v: 2, items: layout.map((x) => ({ id: x.tpl, size: x.size })), chrome: 'hairline' };
  const prior = globalThis.localStorage;
  const storage = memoryStorage({ 'today.layout.v2': JSON.stringify(raw) });
  globalThis.localStorage = storage;
  try {
    const { initBoard, boardSnapshot } = await loadHandlersFresh();
    initBoard({ artists: [{ id: 'ws1', name: 'Test workspace' }], activeArtistId: 'ws1' });
    const liveTpls = own(boardSnapshot().items).map((x) => x.tpl);
    const { expected } = expectedAfter(mig, layout.map((x) => ({ iid: x.tpl + '#1', tpl: x.tpl, size: x.size, cfg: {} })));
    const expectedOrder = expected.map((x) => x.tpl);
    assert.deepEqual(liveTpls, expectedOrder,
      'the owner\'s milestones/quiet-gainers swap survives (as streams\' new slot); the cut widgets do not');
    const saved = JSON.parse(storage.getItem('today.boards.v1'));
    assert.deepEqual(own(saved.boards.ws1).map((x) => x.tpl), expectedOrder);
    assert.deepEqual(saved.boards.ws1.slice(0, 8).map((x) => x.tpl), DESK);
    assert.equal(saved.lv, persist.BOARD_LAYOUT_VERSION, 'the assessed legacy record is not left pretending to be pre-migration');
  } finally {
    if (prior === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prior;
  }
});

test('B6 · ALREADY AT THE CURRENT VERSION → not even examined', async () => {
  const { mig, persist } = await load();
  mig.clearMigWarnings();

  // A board that LOOKS like old stock but is stamped current. The stamp wins:
  // a board written by this build in this order is one the owner chose, and
  // re-deriving intent from its contents would undo that choice.
  const items = storedFrom(mig.legacyStockLayout(), mig);
  mig.clearMigWarnings(); // building the fixture through the legacy path warns; that is not under test
  const record = {
    v: 1, lv: persist.BOARD_LAYOUT_VERSION, seq: 0, chrome: 'hairline', chromeBy: {}, boards: { ws1: items }, mig: [],
  };
  const snapshot = JSON.stringify(items);

  const out = mig.migrateBoardLayout(record);
  assert.equal(out.changed, false, 'nothing to do');
  assert.deepEqual(out.migrated, []);
  assert.deepEqual(out.skipped, [], 'the boards were not even walked');
  assert.equal(JSON.stringify(record.boards.ws1), snapshot);
  assert.deepEqual(mig.migWarnings(), []);
});

test('B6 · a fresh record is born at the current layout version', async () => {
  const { persist } = await load();
  const rec = persist.emptyBoardsRecord();
  assert.equal(rec.lv, persist.BOARD_LAYOUT_VERSION,
    'a new record has nothing to migrate forward and says so');
  assert.equal(rec.v, 1, 'and the STORAGE format version is untouched');
});

test('B6 · the layout version is separate from the storage format version', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'today', 'persistence.js'), 'utf8',
  );
  // readBoardsRecord checks `v` for EQUALITY. If the layout migration had
  // ridden that number, every existing record would have failed the check and
  // silently reset to the stock board — the exact data loss this migration
  // exists to avoid.
  assert.match(src, /p\.v !== 1/, 'the storage format is still checked for equality against 1');
  assert.match(src, /export const BOARD_LAYOUT_VERSION/, 'and the layout version is its own constant');

  const read = /export function readBoardsRecord\(\)[\s\S]*?\n\}/.exec(src);
  assert.ok(read, 'readBoardsRecord exists');
  assert.match(read[0], /lv:/, 'it reads the layout version');
  assert.equal(/p\.lv !== /.test(read[0]), false,
    'and it never REJECTS a record for its layout version — an old layout is migrated, not discarded');
});

// 2026-09-27 optimize-16 today: this used to assert legacyStockLayout() was
// DERIVED from board.DEFAULT_LAYOUT (a swap applied at read time), so the two
// could never drift. optimize-16 cut DEFAULT_LAYOUT from the historical
// 14-widget stock board down to 9 widgets, which made that derivation
// impossible — legacyStockLayout() is now a LITERAL transcription of the
// pre-F10 board (see migration.js), independent of the current stock board.
// This test pins that literal against an independently-typed copy, so a typo
// in migration.js is caught rather than silently matching itself.
const PRE_F10_STOCK_LAYOUT = [
  { tpl: 'digest', size: 'row' },
  { tpl: 'notify-findings', size: '2x2' },
  { tpl: 'collector-health', size: '2x2' },
  { tpl: 'quiet-gainers', size: '2x1' },
  { tpl: 'milestones', size: '2x1' },
  { tpl: 'streaming-snapshot', size: '2x1' },
  { tpl: 'badge-findings', size: '2x1' },
  { tpl: 'movement', size: 'row' },
  { tpl: 'metric-chart', size: '2x2' },
  { tpl: 'latest-posts', size: '2x2' },
  { tpl: 'team-integrity', size: '2x1' },
  { tpl: 'top-movers', size: '2x1' },
  { tpl: 'pinned-release', size: '2x1' },
  { tpl: 'explore-pin', size: '2x1' },
];

test('B6 · the legacy stock layout is the literal pre-F10 14-widget board', async () => {
  const { board, mig } = await load();
  const legacy = mig.legacyStockLayout();
  assert.deepEqual(legacy, PRE_F10_STOCK_LAYOUT,
    'legacyStockLayout() matches the independently-transcribed pre-F10 board exactly, item for item and size for size');
  assert.equal(legacy.length, 14, 'the historical stock board held 14 widgets');
  assert.equal(legacy[2].tpl, 'collector-health',
    'collector-health was third before F-10 moved it to first');
  assert.notDeepEqual(
    legacy.map((x) => x.tpl),
    board.DEFAULT_LAYOUT.map((x) => x.tpl),
    'the current stock board (cut to 9 widgets by optimize-16) is a different, shorter list — the migration is not a no-op',
  );
});
