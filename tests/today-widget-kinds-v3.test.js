'use strict';

// today-widget-kinds-v3.test.js — 2026-09-27 optimize-16 widgets.
// Layout v3 maps the old catalogue/posts templates onto Streams / Release /
// Posts, merges duplicates into one, and leaves every unmapped widget exactly
// as it was — including a customised v2 board's own widgets and order.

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

// 1.9 Plan D, Today Task 12: layout v6 puts the eight desk tiles in front of
// every board (r19-d-today-desk-migration.test.js); these v3/v4 tests read the
// person's own items behind it.
const DESK = ['desk-streams', 'desk-capture', 'desk-needs', 'desk-coverage', 'desk-changed', 'desk-next', 'desk-unusual', 'desk-since'];
const own = (list) => list.filter((x) => DESK.indexOf(x.tpl) < 0);

test('v3/v4: layout version is 6; Release, Streams and Posts left the fresh band and keep their sizes', async () => {
  const { board, persist } = await load();
  assert.equal(persist.BOARD_LAYOUT_VERSION, 6);
  assert.deepEqual(board.DEFAULT_LAYOUT.map((x) => x.tpl), DESK);
  for (const id of ['streams', 'release', 'posts']) {
    assert.deepEqual(board.getWidget(id).sizes, ['1x1', '2x1', '2x2'], id);
    assert.ok(board.visibleTpls().includes(id), id + ' stays in the dock');
  }
});

test('v3/v4: a customised v2 board keeps its custom widgets and order; mapped ones merge or rename', async () => {
  const { mig } = await load();
  const custom = [
    { iid: 'metric-chart#7', tpl: 'metric-chart', size: '1x1', cfg: { metric: 'x' } },
    { iid: 'top-movers#2', tpl: 'top-movers', size: '2x1', cfg: {} },
    { iid: 'goal-tracker#3', tpl: 'goal-tracker', size: '2x2', cfg: { goal: 'g1' } },
    { iid: 'pinned-release#4', tpl: 'pinned-release', size: '1x2', cfg: { release: 'r9' } },
    { iid: 'streaming-snapshot#5', tpl: 'streaming-snapshot', size: '2x2', cfg: {} },
    { iid: 'latest-posts#6', tpl: 'latest-posts', size: '2x2', cfg: {} },
    { iid: 'pinned-post#8', tpl: 'pinned-post', size: '2x2', cfg: { posts: ['p1'] } },
    { iid: 'countdown#9', tpl: 'countdown', size: '1x1', cfg: {} },
    { iid: 'explore-pin#1', tpl: 'explore-pin', size: '2x1', cfg: { investigation: 'inv1' } },
  ];
  const record = { v: 1, lv: 2, boards: { ws1: custom }, mig: [] };
  mig.migrateBoardLayout(record, 'Elias');
  const out = own(record.boards.ws1);
  // v3 maps top-movers/pinned-release/latest-posts/pinned-post/countdown onto
  // streams/release/posts; v4 (same pass, since the record started below both)
  // then renames metric-chart → metric, goal-tracker → goal, explore-pin →
  // saved-answer. `top-movers` merges into `streams`; the position each
  // survivor takes is the FIRST mapped/renamed item's own slot.
  assert.deepEqual(out.map((x) => x.tpl),
    ['metric', 'streams', 'goal', 'release', 'posts', 'saved-answer']);
  // metric-chart → metric: no field carries (the two schemas do not agree)
  assert.deepEqual(out[0].cfg, {});
  assert.equal(out[0].size, '1x1');
  // goal-tracker → goal: the `goal` field carries straight across
  assert.equal(out[2].tpl, 'goal');
  assert.deepEqual(out[2].cfg, { goal: 'g1' });
  assert.equal(out[2].size, '2x2');
  // sizes: legal ones kept, 1x2 → 2x1
  assert.equal(out[1].size, '2x1');
  assert.equal(out[3].size, '2x1');
  assert.equal(out[4].size, '2x2');
  // pinned choices survive the v3 merge
  assert.equal(out[3].cfg.release, 'r9');
  assert.deepEqual(out[4].cfg.posts, ['p1']);
  // explore-pin → saved-answer: the OLD `investigation` id is NOT carried —
  // it names a row in a different, unrelated store (ask.pins.v1 has no
  // shared ids with saved_investigations) — the survivor opens unconfigured.
  assert.equal(out[5].tpl, 'saved-answer');
  assert.deepEqual(out[5].cfg, {});
  assert.equal(record.lv, 6);
  // idempotent
  const snap = JSON.stringify(record.boards);
  mig.migrateBoardLayout(record, 'Elias');
  assert.equal(JSON.stringify(record.boards), snap);
});

test('v4: a board already at v3 renames the last four templates and nothing else', async () => {
  const { mig } = await load();
  const items = [
    { iid: 'metric-chart#1', tpl: 'metric-chart', size: '2x2', cfg: {} },
    { iid: 'milestones#2', tpl: 'milestones', size: '2x1', cfg: {} },
    { iid: 'saved-investigations#3', tpl: 'saved-investigations', size: '1x1', cfg: {} },
  ];
  const record = { v: 1, lv: 3, boards: { ws1: items }, mig: [] };
  mig.migrateBoardLayout(record, 'Elias');
  const out = own(record.boards.ws1);
  assert.deepEqual(out.map((x) => x.tpl), ['metric', 'milestones', 'saved-answer']);
  assert.deepEqual(out[1], items[1]); // milestones untouched, byte-identical
  assert.equal(record.lv, 6);
});

test('v3: a board with nothing mapped or renamed is untouched', async () => {
  const { mig } = await load();
  const items = [
    { iid: 'milestones#1', tpl: 'milestones', size: '2x2', cfg: {} },
    { iid: 'milestones#2', tpl: 'milestones', size: '2x1', cfg: {} },
  ];
  const before = JSON.stringify(items);
  const record = { v: 1, lv: 4, boards: { ws1: items }, mig: [] };
  mig.migrateBoardLayout(record, 'Elias');
  assert.equal(JSON.stringify(own(record.boards.ws1)), before, 'its own items byte-identical (v6 adds only the desk)');
  assert.equal(JSON.stringify(record.boards.ws1.slice(8)), before);
});

test('v3: release pick counts down to the next date, else days since the latest', async () => {
  await load();
  const { pickRelease } = await import(rendererUrl('screens/today/widgets/release.js'));
  const rels = [{ id: 1, releaseDate: '2026-09-01' }, { id: 2, releaseDate: '2026-11-13' }];
  const a = pickRelease(rels, '2026-09-27', null);
  assert.equal(a.rel.id, 2); assert.equal(a.ahead, true); assert.equal(a.days, 47);
  const b = pickRelease([rels[0]], '2026-09-27', null);
  assert.equal(b.ahead, false); assert.equal(b.days, 26);
  assert.equal(pickRelease(rels, '2026-09-27', 1).rel.id, 1);
});

test('v3: hops rebuild a contiguous chain only', async () => {
  const { hopsToPoints } = await import(rendererUrl('adapters/today-widget-brief.js'));
  const pts = hopsToPoints([
    { from: '2026-08-01', to: '2026-08-08', perWeek: 10 },
    { from: '2026-08-20', to: '2026-08-27', perWeek: 70 },
    { from: '2026-08-27', to: '2026-09-03', perWeek: 70 },
  ]);
  assert.deepEqual(pts.map((p) => p.date), ['2026-08-20', '2026-08-27', '2026-09-03']);
  assert.deepEqual(pts.map((p) => p.value), [0, 70, 140]);
});
