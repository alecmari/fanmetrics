'use strict';

// tests/r19-d-content-select-g.test.js — 1.9 Plan D, Content Task 9 (HIGH
// RISK: changes an undo path): select posts (the card's toggle, or X on the
// focused card), G groups two or more (merge, source manual) with Undo, the
// selection bar says what G will do, the selection count is said once in one
// polite live region, Esc clears it; an ungroup pushes an Undo only when its
// answer set aside every named upload and carries its stamp, and that Undo
// calls post-groups:restore with exactly those ids and that stamp. The real
// handlers run against a fake window.api that records every call.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, ARTIST, STAMP } = require('./helpers/content-select-harness');

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());
test.beforeEach(async () => { await h.reset(); });

const grouped = (ids) => ['create', ARTIST, { postIds: ids, source: 'manual' }];

// CONTENT-LL item 1: an ungroup offers Undo without asking only when the rows
// read show every named upload under the one group made by hand. The ungroup
// tests below read 4, 5 and 6 as that group.
const GROUPED = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4, groupId: 'm-9' }, { id: 5, groupId: 'm-9', pk: 'tiktok' }, { id: 6, groupId: 'm-9', pk: 'youtube' }];

test('Content binds its keyboard in this process (the key tests below are real)', () => {
  assert.equal(h.keyboardBound, true);
});

test('each card has a select toggle out of the Tab order, not pressed; the grid adds no Tab stops', () => {
  const toggles = h.doc.querySelectorAll('[data-action="content-select"]');
  assert.equal(toggles.length, 3);
  for (const t of toggles) {
    assert.equal(t.getAttribute('tabindex'), '-1');
    assert.equal(t.getAttribute('aria-pressed'), 'false');
    assert.equal(t.tagName, 'BUTTON');
  }
  assert.equal(h.doc.querySelectorAll('[data-action="content-select"]:not([tabindex="-1"])').length, 0);
  assert.equal(h.doc.querySelectorAll('#content-cards [tabindex="0"]').length, 1, 'one Tab stop for the grid');
});

test('mouse only: click two toggles, the bar says Group, its Group button groups them once, Undo splits them back', async () => {
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  assert.deepEqual(h.selected(), [1, 2]);
  assert.equal(h.toggle(1).getAttribute('aria-pressed'), 'true');
  assert.match(h.bar().textContent, /^2 selected · Group \(G\) · Clear \(Esc\)/);
  assert.equal(h.calls.length, 0, 'selecting writes nothing');
  await h.click(h.bar().querySelector('[data-action="content-group-selected"]'));
  assert.deepEqual(h.calls, [grouped([1, 2])]);
  assert.match(h.toasts.at(-1).text, /^Grouped 2 uploads/);
  assert.equal(h.M.U.canUndo(), true);
  assert.deepEqual(h.selected(), [], 'the selection is spent once the grouping is written');
  assert.equal(h.ctx.contentReload, true, 'the list is re-read, never patched');
  assert.equal(h.reloads, 1);
  const r = await h.M.U.undoLast();
  assert.equal(r.ok, true);
  assert.deepEqual(h.calls.at(-1), ['undo', ARTIST, { postIds: [1, 2] }]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.reloads, 2, 'the undo re-reads the list too');
});

test('keyboard only: X, J, X, G groups two uploads; ⌘Z undoes it', async () => {
  const first = h.doc.querySelector('#content-cards [data-row][tabindex="0"]');
  first.focus();
  const a = Number(first.getAttribute('data-i'));
  await h.key('x');
  await h.key('j');
  const b = Number(h.doc.activeElement.getAttribute('data-i'));
  assert.notEqual(a, b, 'J moved to the next card');
  await h.key('x');
  assert.deepEqual(h.selected(), [a, b].sort((x, y) => x - y));
  assert.match(h.bar().textContent, /^2 selected · Group \(G\) · Clear \(Esc\)/);
  const ev = await h.key('g');
  assert.equal(ev.defaultPrevented, true);
  const both = [a, b].sort((x, y) => x - y);
  assert.deepEqual(h.calls, [grouped(both)]);
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.at(-1), ['undo', ARTIST, { postIds: both }]);
  assert.equal(h.calls.length, 2);
});

test('X twice on the same card clears it; X keeps focus on that card', async () => {
  h.card(2).focus();
  await h.key('x');
  assert.deepEqual(h.selected(), [2]);
  assert.equal(h.doc.activeElement.getAttribute('data-i'), '2', 'focus stays on the card after the redraw');
  await h.key('X');
  assert.deepEqual(h.selected(), []);
});

test('one selected: the bar asks for two; G writes nothing and says nothing more', async () => {
  await h.click(h.toggle(3));
  assert.match(h.bar().textContent, /^1 selected · Select two or more to group · Clear \(Esc\)/);
  assert.equal(h.bar().querySelector('[data-action="content-group-selected"]'), null);
  h.card(3).focus();
  const before = h.toasts.length;
  await h.key('g');
  assert.deepEqual(h.calls, []);
  assert.equal(h.toasts.length, before, 'no second status line');
});

test('the count is said once, in one polite live region that stays put across redraws', async () => {
  const bar = h.bar();
  const live = bar.querySelectorAll('[aria-live]');
  assert.equal(live.length, 1, 'one live region in the bar');
  assert.equal(live[0].getAttribute('aria-live'), 'polite');
  assert.equal(live[0].textContent, '', 'nothing said before anything is selected');
  const id = live[0].getAttribute('id');
  const node = live[0];
  await h.click(h.toggle(1));
  assert.ok(h.doc.getElementById(id) === node, 'the same live node is kept across the redraw (its words change in place)');
  assert.equal(h.doc.querySelectorAll(`#${id}`).length, 1);
  assert.equal(h.doc.getElementById(id).textContent, '1 selected');
  await h.click(h.toggle(2));
  assert.equal(h.doc.getElementById(id).textContent, '2 selected');
  assert.equal(h.doc.querySelectorAll('[data-select-bar] [aria-live]').length, 1);
});

test('Esc clears the selection first; nothing else on the page runs', async () => {
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  h.card(1).focus();
  const ev = await h.key('Escape');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(h.selected(), []);
  assert.equal(h.bar().querySelector('[aria-live]').textContent, '');
  assert.equal(h.calls.length, 0);
});

test('the bar\'s Clear button clears the selection (no keyboard needed)', async () => {
  await h.click(h.toggle(1));
  await h.click(h.bar().querySelector('[data-action="content-select-clear"]'));
  assert.deepEqual(h.selected(), []);
});

// ── ungroup with Undo (Task 8's restore) ─────────────────────────────────────

test('ungroup that set aside every upload pushes an Undo; ⌘Z restores exactly those ids with that stamp', async () => {
  await h.reset({ rows: GROUPED });
  const fn = h.M.EV.getRegisteredAction('content-ungroup', 'content');
  await fn({ dataset: { ids: '4,5,6' } }, h.ctx, 'click');
  assert.deepEqual(h.calls, [['undo', ARTIST, { postIds: [4, 5, 6] }]]);
  assert.equal(h.M.U.canUndo(), true);
  assert.match(h.toasts.at(-1).text, /^Ungrouped 3 uploads/);
  assert.equal(h.reloads, 1);
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.at(-1), ['restore', ARTIST, { postIds: [4, 5, 6], undoneAt: STAMP }]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.reloads, 2, 'the restore re-reads the list');
  assert.equal(h.M.U.canUndo(), false, 'the entry is spent');
});

test('a partial ungroup (fewer set aside than named) offers no Undo and says nothing about one', async () => {
  await h.reset({ rows: GROUPED });
  h.answers.undo = (_a, p) => ({ ok: true, undone: p.postIds.length - 1, undoneAt: STAMP });
  const fn = h.M.EV.getRegisteredAction('content-ungroup', 'content');
  await fn({ dataset: { ids: '4,5,6' } }, h.ctx, 'click');
  assert.equal(h.M.U.canUndo(), false);
  const t = h.toasts.at(-1);
  assert.equal(t.kind, 'success');
  assert.equal(t.text, 'This grouping is undone.');
  assert.doesNotMatch(h.toasts.map((x) => x.text).join(' '), /\bUndo\b|can be undone|put back/);
  assert.equal(await h.cmdZ(), false, 'nothing on the stack to take');
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo'], 'restore never called');
});

test('an ungroup answer without a stamp offers no Undo', async () => {
  await h.reset({ rows: GROUPED });
  h.answers.undo = (_a, p) => ({ ok: true, undone: p.postIds.length });
  const fn = h.M.EV.getRegisteredAction('content-ungroup', 'content');
  await fn({ dataset: { ids: '4,5' } }, h.ctx, 'click');
  assert.equal(h.M.U.canUndo(), false);
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo']);
});

test('a refused restore is said once, in the channel\'s own sentence; the entry is spent and the list re-read', async () => {
  await h.reset({ rows: GROUPED });
  const WORDS = 'These uploads changed after they were ungrouped, so the grouping was not put back.';
  h.answers.restore = () => ({ ok: false, restored: 0, code: 'E_POST_GROUP_RESTORE_STALE', error: WORDS });
  const fn = h.M.EV.getRegisteredAction('content-ungroup', 'content');
  await fn({ dataset: { ids: '4,5' } }, h.ctx, 'click');
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo', 'restore']);
  assert.deepEqual(h.toasts.map((t) => [t.kind, t.text]), [['error', WORDS]], 'said once, nothing else');
  assert.equal(h.M.U.canUndo(), false, 'spent');
  assert.equal(await h.cmdZ(), false, 'never retried');
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo', 'restore']);
  assert.equal(h.reloads, 2, 'the list shows the truth after the refusal');
});

// ── a reader Mac ─────────────────────────────────────────────────────────────

test('a reader Mac sees no toggle and no bar; X, G and the actions do nothing and call nothing', async () => {
  await h.reset({ role: 'reader' });
  assert.equal(h.doc.querySelectorAll('[data-action="content-select"]').length, 0);
  assert.equal(h.bar(), null);
  assert.doesNotMatch(h.doc.getElementById('content-page').textContent, /selected|Group \(G\)|X selects/);
  h.card(1).focus();
  await h.key('x');
  await h.key('j');
  await h.key('x');
  await h.key('g');
  const sel = h.M.EV.getRegisteredAction('content-select', 'content');
  await sel({ dataset: { i: '1' }, getAttribute: (k) => (k === 'data-i' ? '1' : null) }, h.ctx, 'click');
  h.ctx.contentSelected = new Set([1, 2]);
  await h.M.EV.getRegisteredAction('content-group-selected', 'content')({ dataset: {} }, h.ctx, 'click');
  await h.M.EV.getRegisteredAction('content-ungroup', 'content')({ dataset: { ids: '1,2' } }, h.ctx, 'click');
  assert.deepEqual(h.calls, [], 'no call at all');
  assert.equal(h.M.U.canUndo(), false);
});
