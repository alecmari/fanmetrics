'use strict';

// tests/r19-d-content-undo-stale.test.js — 1.9 Plan D, Content Task 9 (review
// focus 2): an undo never acts after the screen moved on. An entry remembers
// its artist: after the artist changes it refuses in plain words, once, is
// spent, and calls no channel. ⌘Z does nothing while a modal layer or an
// open aria-modal dialog is up, or while focus is in a text field: no call,
// and the entry is kept for later.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, ARTIST } = require('./helpers/content-select-harness');

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());
// CONTENT-LL item 1: 4 and 5 are read as one group made by hand, so their
// ungroup offers its Undo without asking.
const ROWS = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4, groupId: 'm-7' }, { id: 5, groupId: 'm-7', pk: 'tiktok' }];
test.beforeEach(async () => { await h.reset({ rows: ROWS }); });

const DEAD = 'That change can’t be undone any more. Nothing changed.';

async function groupOneAndTwo() {
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  h.card(1).focus();
  await h.key('g');
  assert.deepEqual(h.calls, [['create', ARTIST, { postIds: [1, 2], source: 'manual' }]]);
  h.calls.length = 0;
  h.toasts.length = 0;
}

async function ungroupFourFive() {
  await h.M.EV.getRegisteredAction('content-ungroup', 'content')({ dataset: { ids: '4,5' } }, h.ctx, 'click');
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo']);
  h.calls.length = 0;
  h.toasts.length = 0;
}

test('group, switch artist, ⌘Z: no call, said once in plain words, the entry is spent', async () => {
  await groupOneAndTwo();
  h.ctx.activeArtistId = 'artist-2';
  assert.equal(await h.cmdZ(), true, 'the key is taken so the line shows');
  assert.deepEqual(h.calls, [], 'nothing written for either artist');
  assert.deepEqual(h.toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(await h.cmdZ(), false, 'spent: nothing left to take');
  assert.deepEqual(h.calls, []);
  assert.equal(h.toasts.length, 1, 'never said twice');
});

test('ungroup, switch artist, ⌘Z: the restore is never called; said once; spent', async () => {
  await ungroupFourFive();
  h.ctx.activeArtistId = 'artist-2';
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  h.ctx.activeArtistId = ARTIST;
  assert.equal(await h.cmdZ(), false, 'switching back does not bring it back');
  assert.deepEqual(h.calls, []);
});

test('the toast\'s own Undo after an artist switch writes nothing either; the entry is gone', async () => {
  await ungroupFourFive();
  h.ctx.activeArtistId = 'artist-2';
  // The toast's button names its entry (undoLast({ id })): a dead entry on
  // top is dropped unrun.
  assert.equal(await h.M.U.undoLast({ id: 1e9 }), null);
  assert.deepEqual(h.calls, []);
  assert.equal(h.M.U.canUndo(), false);
  assert.equal(await h.M.U.undoLast(), null, 'nothing left');
  assert.deepEqual(h.calls, []);
});

test('⌘Z with an open aria-modal dialog does nothing and calls nothing; the entry waits', async () => {
  await ungroupFourFive();
  for (const n of h.M.MN.nodesFromMarkup('<div role="dialog" aria-modal="true" id="t-dialog"><button type="button">OK</button></div>', h.doc)) h.doc.body.appendChild(n);
  try {
    assert.equal(await h.cmdZ(), false);
    assert.deepEqual(h.calls, []);
    assert.equal(h.toasts.length, 0);
    assert.equal(h.M.U.canUndo(), true, 'kept for when the dialog is gone');
  } finally {
    const d = h.doc.getElementById('t-dialog');
    d.parentNode.removeChild(d);
  }
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls.map((c) => c[0]), ['restore']);
});

test('⌘Z with Peek open does nothing and calls nothing', async () => {
  await groupOneAndTwo();
  h.M.PK.registerPeek('post', () => ({ title: 'Post', html: '<p>x</p>' }));
  assert.equal(h.M.PK.openPeek({ kind: 'post', id: '1', opener: null, ctx: h.ctx }), true);
  assert.equal(await h.cmdZ(), false);
  assert.deepEqual(h.calls, []);
  assert.equal(h.M.U.canUndo(), true);
});

test('⌘Z with focus in a text field is the field\'s own; no call', async () => {
  await groupOneAndTwo();
  for (const n of h.M.MN.nodesFromMarkup('<input type="text" id="t-field">', h.doc)) h.doc.getElementById('content-page').appendChild(n);
  h.doc.getElementById('t-field').focus();
  assert.equal(await h.cmdZ(), false);
  assert.deepEqual(h.calls, []);
  assert.equal(h.M.U.canUndo(), true);
});

test('a second grouping write without an undo (a partial ungroup) leaves the older group\'s undo dead, unrun', async () => {
  await groupOneAndTwo();
  h.answers.undo = (_a, p) => ({ ok: true, undone: p.postIds.length - 1, undoneAt: '2026-09-21T18:06:00.000Z' });
  await h.M.EV.getRegisteredAction('content-ungroup', 'content')({ dataset: { ids: '4,5' } }, h.ctx, 'click');
  h.calls.length = 0;
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.calls, [], 'the merge entry below the ungroup is not run');
  assert.deepEqual(h.toasts.map((t) => t.text), [DEAD]);
});
