'use strict';

// tests/r19-d-content-ll-fix.test.js — 1.9 Plan D, Content: the fix wave after
// the live look (CONTENT-LL items 1 and 2).
//
// 1. G on a hand-made group: its Undo entry lives its normal life (the
//    stack's time limit, the same artist) whatever happens to the selection
//    bar; Esc clears the selection only. Undo within the limit restores the
//    same group's uploads with the ungroup's stamp; after the limit ⌘Z says
//    the stack's one line and calls nothing. An ungroup the restore could not
//    put back exactly asks first (the app's confirm) and pushes no Undo.
// 2. The selection only ever holds posts on screen: a filter that hides a
//    selected post takes it out, so G never groups a post the person cannot
//    see.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, ARTIST, STAMP } = require('./helpers/content-select-harness');

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());

// 1, 2, 3 plain Instagram; 8 plain TikTok; 4 and 5 one manual group.
const ROWS = [
  { id: 1 }, { id: 2 }, { id: 3 }, { id: 8, pk: 'tiktok' },
  { id: 4, groupId: 'm-7' }, { id: 5, groupId: 'm-7', pk: 'tiktok' },
];
test.beforeEach(async () => { await h.reset({ rows: ROWS }); });

const DEAD = 'That change can’t be undone any more. Nothing changed.';
const cardIds = () => h.doc.querySelectorAll('.ctnt-card[data-row]').map((c) => Number(c.getAttribute('data-i')));
const groupCard = () => cardIds().find((i) => i === 4 || i === 5);
const openDialog = () => [...h.doc.querySelectorAll('.sa-confirm-backdrop')].find((b) => !b.classList.contains('is-out')) || null;
const confirmBtn = (a) => { const d = openDialog(); return d ? d.querySelector(`[data-action="confirm-modal-${a}"]`) : null; };
const fade = () => new Promise((r) => setTimeout(r, 400));

async function ungroupWithG() {
  const g = groupCard();
  h.card(g).focus();
  await h.key('x');
  assert.match(h.bar().textContent, /^1 group selected · Ungroup \(G\)/);
  await h.key('g');
  assert.deepEqual(h.calls, [['undo', ARTIST, { postIds: [4, 5] }]]);
  assert.match(h.toasts.at(-1).text, /^Ungrouped 2 uploads/);
}

test('item 1: Esc on the bar clears the selection only; ⌘Z within the limit restores the same group', async () => {
  await ungroupWithG();
  // Select another card and clear the bar with Esc, as a person would.
  h.card(1).focus();
  await h.key('x');
  assert.deepEqual(h.selected(), [1]);
  const esc = await h.key('Escape');
  assert.equal(esc.defaultPrevented, true);
  assert.deepEqual(h.selected(), []);
  // Esc again with nothing selected goes on to the page's own Escape.
  await h.key('Escape');
  assert.equal(h.M.U.canUndo(), true, 'the ungroup\'s entry is still live');
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.at(-1), ['restore', ARTIST, { postIds: [4, 5], undoneAt: STAMP }]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.toasts.at(-1).text, 'Grouping put back.');
});

test('item 1: past the stack\'s time limit ⌘Z says the one line and calls nothing', async () => {
  await ungroupWithG();
  await h.key('Escape');
  const real = Date.now;
  Date.now = () => real() + 10001;
  try {
    assert.equal(await h.cmdZ(), true);
  } finally {
    Date.now = real;
  }
  assert.equal(h.calls.length, 1, 'no restore call');
  assert.equal(h.toasts.at(-1).text, DEAD);
  assert.equal(h.M.U.canUndo(), false);
});

async function ungroupAction(ids, answer) {
  const [btn] = h.M.MN.nodesFromMarkup(`<button type="button" data-action="content-ungroup" data-ids="${ids}">x</button>`, h.doc);
  h.doc.body.appendChild(btn);
  const run = h.M.EV.getRegisteredAction('content-ungroup', 'content')(btn, h.ctx, 'click');
  await h.flush();
  const dialog = openDialog();
  const text = dialog ? (dialog.querySelector('.kit-modal__text') || {}).textContent || '' : null;
  if (dialog) { confirmBtn(answer ? 'accept' : 'cancel').click(); await fade(); }
  await run;
  await h.flush();
  h.doc.body.removeChild(btn);
  return text;
}

test('item 1: an ungroup the restore could not put back asks first; Cancel calls nothing', async () => {
  const text = await ungroupAction('4,5,1', false);
  assert.match(text, /can’t be undone/);
  assert.deepEqual(h.calls, []);
  assert.equal(h.M.U.canUndo(), false);
});

test('item 1: answered Ungroup, it ungroups and pushes no Undo', async () => {
  await ungroupAction('4,5,1', true);
  assert.deepEqual(h.calls, [['undo', ARTIST, { postIds: [4, 5, 1] }]]);
  assert.equal(h.M.U.canUndo(), false, 'no Undo entry');
  assert.equal(h.toasts.at(-1).text, 'This grouping is undone.');
});

test('item 1: the one hand-made group from the post page asks nothing and keeps its Undo', async () => {
  const text = await ungroupAction('4,5', true);
  assert.equal(text, null, 'no dialog');
  assert.equal(h.M.U.canUndo(), true);
});

test('item 1: the pure check', async () => {
  const { ungroupRestorable } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'select.js')).href);
  const rows = [{ postId: 1, groupId: 'm-1' }, { postId: 2, groupId: 'm-1' }, { postId: 3, groupId: 'm-2' }, { postId: 4, groupId: 'solo:4' }, { postId: 5, groupId: null }];
  assert.equal(ungroupRestorable(rows, [1, 2]), true);
  assert.equal(ungroupRestorable(rows, [1, 3]), false, 'two groups');
  assert.equal(ungroupRestorable(rows, [1, 4]), false, 'a split');
  assert.equal(ungroupRestorable(rows, [1, 5]), false, 'no override');
  assert.equal(ungroupRestorable(rows, [1, 9]), false, 'not read');
  assert.equal(ungroupRestorable(rows, [1]), false, 'one upload');
});

// ── item 2 ───────────────────────────────────────────────────────────────────

function filterTo(pk) {
  const [btn] = h.M.MN.nodesFromMarkup(`<button type="button" data-action="acct" data-p="${pk}">x</button>`, h.doc);
  h.doc.body.appendChild(btn);
  h.M.EV.getRegisteredAction('acct', 'content')(btn, h.ctx, 'click');
  h.doc.body.removeChild(btn);
}

test('item 2: select A, filter A away, clear the filter, select B and C: G groups B and C only', async () => {
  await h.click(h.toggle(1));
  assert.deepEqual(h.selected(), [1]);
  const tt = h.ctx.contentUniverse.accounts.find((k) => /tiktok/.test(k));
  assert.ok(tt, `a TikTok account in ${h.ctx.contentUniverse.accounts}`);
  filterTo(tt);
  await h.flush();
  assert.equal(h.card(1), null, 'A is filtered away');
  assert.deepEqual(h.selected(), [], 'A left the selection');
  assert.doesNotMatch(h.bar().textContent, /selected/, 'the bar counts nothing');
  filterTo(tt); // the same account again clears it
  await h.flush();
  assert.ok(h.card(1), 'A is back on screen');
  assert.deepEqual(h.selected(), [], 'and not selected');
  await h.click(h.toggle(2));
  await h.click(h.toggle(3));
  assert.match(h.bar().textContent, /^2 selected · Group \(G\)/);
  h.card(2).focus();
  await h.key('g');
  assert.deepEqual(h.calls, [['create', ARTIST, { postIds: [2, 3], source: 'manual' }]]);
});

test('item 2: the pure check keeps only drawn cards', async () => {
  const { keepShown } = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'select.js')).href);
  const out = keepShown(new Set([1, 2, 3]), [{ first: { postId: 2 } }, { first: { postId: 3 } }, { first: { postId: 9 } }]);
  assert.deepEqual([...out].sort(), [2, 3]);
});
