'use strict';

// today-default-layout-order.test.js — U2.5 / F-10 (audit).
//
// F-10: Today gave its largest areas to the quiet Digest/Alerts states while
// collector errors — the workspace's own collection-integrity signal and the
// clearest next action — sat third, in a smaller peer card. board.js's
// DEFAULT_LAYOUT is reordered so `collector-health` leads, ahead of `digest`
// and `notify-findings`. This is a REORDER only: no widget changed size, no
// pack/size machinery or migration/persistence logic was touched.
//
// The second half of this file proves the fallback-only contract: reordering
// DEFAULT_LAYOUT affects only a NEW workspace (or an explicit reset) — a
// saved (non-default) board loaded through the normal `boardStateFor` path is
// completely untouched by the change, because that path only reaches for
// `fallbackItems` when nothing is stored for the workspace.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadBoard() {
  const board = await import(rendererUrl('screens/today/board.js'));
  await import(rendererUrl('screens/today/widgets/index.js'));
  return board;
}
async function loadMigration() { return import(rendererUrl('screens/today/migration.js')); }

// 2026-09-27 optimize-16 today — THE WIDGETS BAND (part A). `collector-
// health`, `digest`, `notify-findings`, `movement` and `team-integrity` are
// cut from DEFAULT_LAYOUT (brief-view.js's Coverage/What-changed/Needs-you
// sections now state those facts in prose). Their old ordering rule
// (collector-health leads digest/notify-findings) is retired with them; this
// file now pins that a FRESH board excludes exactly those five and keeps
// every remaining template legal.
test('DEFAULT_LAYOUT: the five cut widgets are absent from a fresh board', async () => {
  const { DEFAULT_LAYOUT, defaultBoard } = await loadBoard();
  const cut = ['collector-health', 'digest', 'notify-findings', 'movement', 'team-integrity'];
  for (const tpl of cut) {
    assert.ok(!DEFAULT_LAYOUT.some((x) => x.tpl === tpl), tpl + ' must not be in DEFAULT_LAYOUT');
    assert.ok(!defaultBoard().some((it) => it.tpl === tpl), tpl + ' must not appear on a fresh board');
  }
});

// 1.9 Plan D, Today Task 12 (controller ruling 5, design review C1 and M1):
// a FRESH board is the desk only, the eight desk tiles in mockup order at the
// sizes the 168 px rows can hold. The three designed kinds (Release, Streams,
// Posts) leave the fresh layout and stay in the gallery, one press away; a
// STORED board keeps them (migration.js v6 only adds the desk in front).
test('DEFAULT_LAYOUT is the eight desk tiles in mockup order, and every size is legal', async () => {
  const { DEFAULT_LAYOUT, DESK_TPLS, getWidget, visibleTpls: vis } = await loadBoard();
  assert.deepEqual(DEFAULT_LAYOUT.map((x) => [x.tpl, x.size]), [
    ['desk-streams', '2x2'], ['desk-capture', '1x1'], ['desk-needs', '1x2'],
    ['desk-coverage', '2x1'], ['desk-changed', '2x1'],
    ['desk-next', '2x1'], ['desk-unusual', '2x1'], ['desk-since', '1x1'],
  ]);
  assert.deepEqual(DEFAULT_LAYOUT.map((x) => x.tpl), DESK_TPLS);

  for (const row of DEFAULT_LAYOUT) {
    const def = getWidget(row.tpl);
    assert.ok(def, row.tpl + ' must resolve to a registered widget');
    assert.ok(!def.hidden, row.tpl + ' must not be hidden from the gallery — it is the default itself');
    assert.ok(def.sizes.indexOf(row.size) >= 0, row.tpl + '@' + row.size + ' must be a legal size for its widget');
    assert.equal(def.quiet, false, row.tpl + ' holds its place on the desk');
  }
  for (const kind of ['release', 'streams', 'posts']) {
    assert.ok(vis().includes(kind), kind + ' stays in the gallery');
  }

  // The seven templates the three kinds absorbed are still registered (their
  // code and migration path survive) but are no longer offered for a fresh
  // placement — hidden from both the gallery (visibleTpls) and canAdd.
  const { visibleTpls } = await loadBoard();
  const visible = visibleTpls();
  for (const replaced of [
    'streaming-snapshot', 'top-movers', 'quiet-gainers',
    'countdown', 'pinned-release', 'latest-posts', 'pinned-post',
  ]) {
    assert.ok(getWidget(replaced), replaced + ' is still registered');
    assert.ok(visible.indexOf(replaced) < 0, replaced + ' is hidden from the gallery');
  }
});

test('fallback-only regression proof: a saved (non-default) board is untouched by the reorder', async () => {
  await import(rendererUrl('screens/today/widgets/index.js'));
  const { boardStateFor } = await loadMigration();

  // A workspace with its OWN saved board — deliberately in an order that
  // does not match DEFAULT_LAYOUT at all — must come back byte-identical in
  // template order. boardStateFor only substitutes fallbackItems when
  // nothing is stored (`!Array.isArray(stored)`).
  const savedOrder = [
    { iid: 'w1', tpl: 'milestones', size: '2x1', cfg: {} },
    { iid: 'w2', tpl: 'top-movers', size: '2x1', cfg: {} },
    { iid: 'w3', tpl: 'quiet-gainers', size: '2x1', cfg: {} },
  ];
  const record = { boards: { ws1: savedOrder }, chromeBy: {} };

  const st = boardStateFor(record, 'ws1', { firstWsId: 'ws1', fallbackItems: [{ tpl: 'SHOULD-NOT-APPEAR', size: '1x1' }] });

  assert.equal(st.items.length, savedOrder.length);
  assert.deepEqual(st.items.map((it) => it.tpl), ['milestones', 'top-movers', 'quiet-gainers']);
  assert.ok(!st.items.some((it) => it.tpl === 'SHOULD-NOT-APPEAR'), 'fallbackItems must never leak into a saved board');
});

test('fallback-only regression proof: a workspace with NO saved board gets the new DEFAULT_LAYOUT order', async () => {
  const { DEFAULT_LAYOUT, defaultBoard } = await loadBoard();
  const { boardStateFor } = await loadMigration();
  await import(rendererUrl('screens/today/widgets/index.js'));

  const record = { boards: {}, chromeBy: {} };
  const st = boardStateFor(record, 'brand-new-ws', { firstWsId: 'brand-new-ws', fallbackItems: defaultBoard() });

  assert.deepEqual(st.items.map((it) => it.tpl), DEFAULT_LAYOUT.map((x) => x.tpl));
  assert.equal(st.items[0].tpl, DEFAULT_LAYOUT[0].tpl);
});
