'use strict';

// tests/r19-d-content-select-ungroup.test.js — 1.9 Plan D, Content C10 ride
// (Task 9, HIGH RISK undo path). G on exactly one selected MANUAL group
// ungroups it with the same call and the same Undo entry the post page's More
// menu uses; a group the app made by itself is not a manual group. While a
// group or ungroup from the bar or G waits for its answer, G, the bar's action
// and ⌘Z make no second call, and the bar's action says it is working. The
// new select/group/ungroup actions are on the shared owner-data write list.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHarness, ARTIST, STAMP } = require('./helpers/content-select-harness');

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());

// 1, 2, 3 plain; 4 and 5 one manual group; 6 and 7 one group the app made
// itself (same caption, two platforms, a day apart).
const ROWS = [
  { id: 1 }, { id: 2 }, { id: 3 },
  { id: 4, groupId: 'm-7' }, { id: 5, groupId: 'm-7', pk: 'tiktok' },
  { id: 6, caption: 'Tour starts Friday' }, { id: 7, caption: 'Tour starts Friday', pk: 'tiktok' },
];
test.beforeEach(async () => { await h.reset({ rows: ROWS }); });

const cardIds = () => h.doc.querySelectorAll('[data-action="content-select"]').map((t) => Number(t.getAttribute('data-i')));
const groupCard = (members) => cardIds().find((i) => members.includes(i));
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

test('the fixture draws one manual group card and one card the app grouped itself', () => {
  const ids = cardIds();
  assert.equal(ids.length, 5, `cards: ${ids.join(',')}`);
  const groups = h.M.P.postGroupsFor(h.ctx.contentFilters, h.ctx.contentUniverse).groups;
  assert.equal(groups.find((g) => g.uploads.length === 2 && g.basis === 'manual').uploads.length, 2);
  assert.equal(groups.find((g) => g.uploads.length === 2 && g.basis === 'auto').uploads.length, 2);
});

test('one manual group selected: the bar reads the plan\'s words; G ungroups it with the post page\'s call and Undo', async () => {
  const g = groupCard([4, 5]);
  await h.click(h.toggle(g));
  assert.match(h.bar().textContent, /^1 group selected · Ungroup \(G\) · Clear \(Esc\)/);
  assert.equal(h.doc.getElementById('content-select-status').textContent, '1 group selected');
  h.card(g).focus();
  const ev = await h.key('g');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(h.calls, [['undo', ARTIST, { postIds: [4, 5] }]]);
  assert.match(h.toasts.at(-1).text, /^Ungrouped 2 uploads/);
  assert.equal(h.M.U.canUndo(), true);
  assert.deepEqual(h.selected(), [], 'the selection is spent once the ungroup is answered');
  assert.equal(h.reloads, 1, 'the list is re-read');
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.at(-1), ['restore', ARTIST, { postIds: [4, 5], undoneAt: STAMP }]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.M.U.canUndo(), false, 'spent');
});

test('the bar\'s Ungroup button runs the same ungroup', async () => {
  const g = groupCard([4, 5]);
  await h.click(h.toggle(g));
  await h.click(h.bar().querySelector('[data-action="content-ungroup-selected"]'));
  assert.deepEqual(h.calls, [['undo', ARTIST, { postIds: [4, 5] }]]);
  assert.match(h.toasts.at(-1).text, /^Ungrouped 2 uploads/);
});

test('a partial answer to G\'s ungroup pushes no Undo, as on the post page', async () => {
  h.answers.undo = (_a, p) => ({ ok: true, undone: p.postIds.length - 1, undoneAt: STAMP });
  const g = groupCard([4, 5]);
  await h.click(h.toggle(g));
  h.card(g).focus();
  await h.key('g');
  assert.equal(h.M.U.canUndo(), false);
  assert.equal(h.toasts.at(-1).text, 'This grouping is undone.');
});

test('a group the app made itself is not a manual group: the bar asks for two and G writes nothing', async () => {
  const g = groupCard([6, 7]);
  await h.click(h.toggle(g));
  assert.match(h.bar().textContent, /^1 selected · Select two or more to group · Clear \(Esc\)/);
  assert.equal(h.bar().querySelector('[data-action="content-ungroup-selected"]'), null);
  h.card(g).focus();
  await h.key('g');
  assert.deepEqual(h.calls, []);
});

test('one plain post selected still asks for two', async () => {
  await h.click(h.toggle(1));
  assert.match(h.bar().textContent, /^1 selected · Select two or more to group · Clear \(Esc\)/);
});

// C11 fix wave (review C-1): a merge would write over the manual group's rows
// and no call could bring them back, so G writes nothing and says why once.
test('a manual group and a plain post selected: the bar says to ungroup first and G writes nothing', async () => {
  const g = groupCard([4, 5]);
  await h.click(h.toggle(g));
  await h.click(h.toggle(1));
  assert.match(h.bar().textContent, /^2 selected · Ungroup the grouped post first · Clear \(Esc\)/);
  h.card(1).focus();
  const ev = await h.key('g');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.toasts.map((t) => t.text), ['One of these is already grouped or split by hand. Ungroup it first.']);
  assert.equal(h.M.U.canUndo(), false);
});

// ── one write at a time ──────────────────────────────────────────────────────

test('two G presses before the answer arrives make one call; the bar\'s action says it is working', async () => {
  const d = deferred();
  h.answers.create = () => d.p;
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  h.card(1).focus();
  await h.key('g');
  const second = await h.key('g');
  assert.equal(second.defaultPrevented, true, 'the second G is taken, and does nothing');
  assert.equal(h.calls.length, 1, 'one call');
  const act = h.bar().querySelector('[data-select-act]');
  assert.ok(act, 'the bar still draws its action');
  assert.equal(act.getAttribute('aria-disabled'), 'true');
  assert.equal(act.getAttribute('data-action'), null, 'a press does nothing');
  assert.notEqual(act.getAttribute('tabindex'), '-1', 'kept in the Tab order');
  assert.equal(act.tagName, 'BUTTON');
  assert.match(act.textContent, /^Grouping/);
  // A stale node with the old action, or the bar's Ungroup: no call either.
  // (Not awaited: a second write would wait on the same held answer.)
  h.M.EV.getRegisteredAction('content-group-selected', 'content')({ dataset: {} }, h.ctx, 'click');
  h.M.EV.getRegisteredAction('content-ungroup-selected', 'content')({ dataset: {} }, h.ctx, 'click');
  await h.flush();
  assert.equal(h.calls.length, 1, 'still one call');
  d.resolve({ ok: true, groupId: 'm-9' });
  await h.flush();
  assert.equal(h.calls.length, 1);
  assert.match(h.toasts.at(-1).text, /^Grouped 2 uploads/);
  assert.equal(h.M.U.canUndo(), true);
  assert.equal(h.bar().querySelector('[aria-disabled="true"]'), null, 'working state gone');
});

test('a G ungroup in flight: a second G and ⌘Z make no call; the answer then pushes its own Undo', async () => {
  // An older entry on the stack: group 1 and 2 first.
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  h.card(1).focus();
  await h.key('g');
  assert.equal(h.calls.length, 1);
  const d = deferred();
  h.answers.undo = () => d.p;
  const g = groupCard([4, 5]);
  await h.click(h.toggle(g));
  h.card(g).focus();
  await h.key('g');
  assert.deepEqual(h.calls.map((c) => c[0]), ['create', 'undo']);
  const act = h.bar().querySelector('[data-select-act]');
  assert.equal(act.getAttribute('aria-disabled'), 'true');
  assert.match(act.textContent, /^Ungrouping/);
  await h.key('g');
  h.toasts.length = 0;
  await h.cmdZ();
  assert.deepEqual(h.calls.map((c) => c[0]), ['create', 'undo'], 'no undo of the older group while the ungroup waits');
  assert.equal(h.toasts.length, 1, 'said once');
  d.resolve({ ok: true, undone: 2, undoneAt: STAMP });
  await h.flush();
  assert.deepEqual(h.calls.map((c) => c[0]), ['create', 'undo']);
  assert.match(h.toasts.at(-1).text, /^Ungrouped 2 uploads/);
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.at(-1), ['restore', ARTIST, { postIds: [4, 5], undoneAt: STAMP }]);
});

test('a refused write clears the working state and keeps the selection', async () => {
  h.answers.create = () => ({ ok: false, error: 'nope' });
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  await h.click(h.bar().querySelector('[data-action="content-group-selected"]'));
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.selected(), [1, 2]);
  const act = h.bar().querySelector('[data-select-act]');
  assert.equal(act.getAttribute('aria-disabled'), null);
  assert.equal(act.getAttribute('data-action'), 'content-group-selected');
});

// ── the shared owner-data write list ─────────────────────────────────────────

test('the select, group and ungroup actions are on the shared owner-data write list', async () => {
  const C = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', 'state', 'collect-role.js')).href);
  for (const a of ['content-select', 'content-group-selected', 'content-ungroup-selected', 'content-select-clear']) {
    assert.ok(C.OWNER_DATA_WRITE_ACTIONS.includes(a), a);
    assert.equal(C.isRefusedForReader('reader', { dataset: { action: a } }), true, a);
    assert.equal(C.isRefusedForOwnerData({ collectRole: 'writer', editionRole: 'reader' }, { dataset: { action: a } }), true, a);
  }
});

test('a reader Mac: one manual group, G and the Ungroup action call nothing', async () => {
  await h.reset({ rows: ROWS, role: 'reader' });
  assert.equal(h.bar(), null);
  h.ctx.contentSelected = new Set([groupCard([4, 5]) || 4]);
  h.card(4) && h.card(4).focus();
  await h.key('g');
  await h.M.EV.getRegisteredAction('content-ungroup-selected', 'content')({ dataset: {} }, h.ctx, 'click');
  assert.deepEqual(h.calls, []);
});
