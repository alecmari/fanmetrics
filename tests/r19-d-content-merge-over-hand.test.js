'use strict';

// tests/r19-d-content-merge-over-hand.test.js — 1.9 Plan D, Content C11 fix
// wave, C-1 (Critical). A merge over an upload that already sits under a live
// override made by hand (a manual group, or a `solo:` split) overwrites that
// row in place, and no renderer call can bring the old row back. So:
//   - G (and the bar) write nothing when more than that one group is selected
//     and any selected upload is grouped or split by hand; the bar says
//     "Ungroup the grouped post first", G says why once.
//   - Group with… (post page), the review's Merge and the post page's Split
//     still write, but push no Undo entry and say nothing about undoing.
//   - The plain case (no override) still groups and still undoes.
// Every case runs on the REAL write model (temp SQLite) and compares the
// override rows a person made before and after G or ⌘Z.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, seed, rows, ARTIST, pgo } = require('./helpers/content-real-harness');

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());

const BLOCK_TOAST = 'One of these is already grouped or split by hand. Ungroup it first.';
const live = () => rows().filter((r) => r.undone_at == null).map(({ post_id, group_id, source, reason, rules_version }) => ({ post_id, group_id, source, reason, rules_version }));
const cardOf = (members) => h.cards().find((c) => members.includes(c));
const toastTexts = () => h.toasts.map((t) => t.text);

// Content WB fix wave (M-10): Group with…, Merge and Not the same over a
// grouping made by hand ask first with the app's confirm dialog. `answer`
// presses its Replace it (true) or Cancel (false); `asked` records whether
// the dialog was drawn and its words.
// The open dialog only (a closed one leaves the page after its fade).
const openDialog = () => [...h.doc.querySelectorAll('.sa-confirm-backdrop')].find((b) => !b.classList.contains('is-out')) || null;
const confirmBtn = (a) => { const d = openDialog(); return d ? d.querySelector(`[data-action="confirm-modal-${a}"]`) : null; };
async function runAction(name, data, { answer = null } = {}) {
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${v}"`).join('');
  const [btn] = h.M.MN.nodesFromMarkup(`<button type="button" data-action="${name}"${attrs}>x</button>`, h.doc);
  h.doc.body.appendChild(btn);
  const fn = h.M.EV.getRegisteredAction(name, 'content');
  const run = fn(btn, h.ctx, 'click');
  await h.flush();
  const accept = confirmBtn('accept');
  const asked = accept ? { text: (openDialog().querySelector('.kit-modal__text') || {}).textContent || '' } : null;
  if (accept) {
    assert.notEqual(answer, null, 'the test answers the dialog');
    confirmBtn(answer ? 'accept' : 'cancel').click();
    // The closed dialog leaves the page after its fade (core/toast.js, 350 ms);
    // until then its aria-modal node holds ⌘Z, as it does in the app.
    await new Promise((r) => setTimeout(r, 400));
  }
  await run;
  await h.flush();
  h.doc.body.removeChild(btn);
  return asked;
}

const SPLIT_TOAST = 'One of these was split by hand, so they can’t be grouped here.';
async function assertGBlocked(selectCards, { bar = /Ungroup the grouped post first/, toast = BLOCK_TOAST } = {}) {
  for (const c of selectCards) await h.click(h.toggle(c));
  assert.match(h.bar(), bar);
  assert.doesNotMatch(h.bar(), /Group \(G\)/);
  assert.equal(h.doc.querySelector('[data-action="content-group-selected"]'), null, 'no Group button on the bar');
  const before = live();
  h.calls.length = 0; h.toasts.length = 0;
  h.card(selectCards[0]).focus();
  await h.key('g');
  assert.deepEqual(h.calls, [], 'G writes nothing');
  assert.deepEqual(toastTexts(), [toast], 'said once');
  assert.deepEqual(live(), before, 'no hand-made grouping or split changed');
  assert.equal(h.M.U.canUndo(), false, 'no Undo entry');
  const took = await h.cmdZ(h.doc.body);
  assert.equal(took, false);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(live(), before, 'still unchanged after ⌘Z');
  assert.deepEqual(h.selected(), selectCards.slice().sort((a, b) => a - b), 'the selection is kept');
}

test('manual group + a post: G writes nothing and says why once; the group keeps its rows', async () => {
  const [p1, p2, p3] = seed(6);
  pgo.assignGroup(ARTIST, [p1, p2], 'm:mine', { source: 'suggestion-accepted', reason: 'Captions start the same way', rulesVersion: 3 });
  await h.reset();
  await assertGBlocked([cardOf([p1, p2]), p3]);
  assert.deepEqual(live().map((r) => [r.post_id, r.group_id, r.source, r.reason, r.rules_version]), [
    [p1, 'm:mine', 'suggestion-accepted', 'Captions start the same way', 3],
    [p2, 'm:mine', 'suggestion-accepted', 'Captions start the same way', 3],
  ]);
});

// Content WB fix wave (M-9): a split has no Ungroup, so neither the bar nor
// G asks for one; they say what is true.
test('a split post + a post: G writes nothing; the split stays; nothing asks to ungroup it', async () => {
  const ids = seed(6);
  const [, , p3, p4] = ids;
  pgo.assignSolo(ARTIST, p4, { source: 'manual', reason: 'not the same' });
  await h.reset();
  await assertGBlocked([p4, p3], { bar: /^2 selected · One was split by hand, so these can’t be grouped · Clear \(Esc\)/, toast: SPLIT_TOAST });
  assert.doesNotMatch(h.bar(), /Ungroup/);
  assert.equal(live().length, 1);
  assert.equal(live()[0].post_id, p4);
  assert.match(live()[0].group_id, /^solo:/);
});

test('two manual groups: G writes nothing; both groups keep their rows', async () => {
  const [p1, p2, p3, p4] = seed(6);
  pgo.assignGroup(ARTIST, [p1, p2], 'm:one', { source: 'manual' });
  pgo.assignGroup(ARTIST, [p3, p4], 'm:two', { source: 'manual', reason: 'same video' });
  await h.reset();
  await assertGBlocked([cardOf([p1, p2]), cardOf([p3, p4])]);
  assert.deepEqual(live().map((r) => [r.post_id, r.group_id]), [[p1, 'm:one'], [p2, 'm:one'], [p3, 'm:two'], [p4, 'm:two']]);
});

test('exactly one manual group selected still reads "1 group selected · Ungroup (G) · Clear (Esc)"', async () => {
  const [p1, p2] = seed(6);
  pgo.assignGroup(ARTIST, [p1, p2], 'm:mine', { source: 'manual' });
  await h.reset();
  await h.click(h.toggle(cardOf([p1, p2])));
  assert.match(h.bar(), /^1 group selected · Ungroup \(G\) · Clear \(Esc\)/);
});

test('the plain case (no override) still groups with G and ⌘Z still undoes it', async () => {
  const ids = seed(6);
  await h.reset();
  await h.click(h.toggle(ids[2])); await h.click(h.toggle(ids[3]));
  assert.match(h.bar(), /^2 selected · Group \(G\) · Clear \(Esc\)/);
  h.card(ids[2]).focus();
  await h.key('g');
  assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1);
  assert.deepEqual(live().map((r) => r.post_id), [ids[2], ids[3]]);
  assert.equal(h.M.U.canUndo(), true);
  h.calls.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), true);
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo']);
  assert.deepEqual(live(), [], 'back to no override');
});

test('Group with… over a manual group still groups, but pushes no Undo and says nothing about undoing', async () => {
  const [p1, p2, p3] = seed(6);
  pgo.assignGroup(ARTIST, [p1, p2], 'm:mine', { source: 'manual', reason: 'same reel' });
  await h.reset();
  h.toasts.length = 0;
  const asked = await runAction('content-groupwith', { ids: `${p1},${p2},${p3}` }, { answer: true });
  assert.equal(asked && asked.text, 'This replaces the grouping you made by hand.', 'it asked first');
  assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1, 'it still writes');
  assert.equal(h.M.U.canUndo(), false, 'no Undo entry');
  assert.equal(toastTexts().length, 1);
  assert.doesNotMatch(toastTexts()[0], /undo/i);
  const after = live();
  h.calls.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), false);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(live(), after, '⌘Z changes nothing');
});

test('Group with… with no override keeps its Undo', async () => {
  const [, , p3, p4] = seed(6);
  await h.reset();
  assert.equal(await runAction('content-groupwith', { ids: `${p3},${p4}` }), null, 'nothing made by hand: no question');
  assert.equal(h.M.U.canUndo(), true);
  assert.equal(await h.cmdZ(h.doc.body), true);
  assert.deepEqual(live(), []);
});

test('the review\'s Merge over a split post pushes no Undo; over free posts it keeps its Undo', async () => {
  const [, , p3, p4, p5, p6] = seed(6);
  pgo.assignSolo(ARTIST, p4, { source: 'manual', reason: 'not the same' });
  await h.reset();
  assert.ok(await runAction('content-merge', { ids: `${p3},${p4}`, reason: 'Captions match' }, { answer: true }), 'it asked first');
  assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1);
  assert.equal(h.M.U.canUndo(), false);
  assert.doesNotMatch(toastTexts().at(-1), /undo/i);
  await h.reset();
  assert.equal(await runAction('content-merge', { ids: `${p5},${p6}`, reason: 'Captions match' }), null, 'no question');
  assert.equal(h.M.U.canUndo(), true);
});

test('the review\'s Merge with a post this Mac has not read pushes no Undo (it cannot say what was there)', async () => {
  const [p1, p2] = seed(6);
  await h.reset();
  h.ctx.contentUniverse = { ...h.ctx.contentUniverse, posts: h.ctx.contentUniverse.posts.filter((p) => Number(p.postId) !== p2) };
  h.ctx.contentReview = null; h.ctx.contentSuggest = null;
  await runAction('content-merge', { ids: `${p1},${p2}` });
  assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1);
  assert.equal(h.M.U.canUndo(), false);
});

test('Split of an upload in a manual group pushes no Undo; ⌘Z cannot dissolve the rest of the group', async () => {
  const [p1, p2, p3] = seed(6);
  pgo.assignGroup(ARTIST, [p1, p2, p3], 'm:three', { source: 'manual' });
  await h.reset();
  await runAction('content-split', { id: String(p3) });
  assert.equal(h.calls.filter((c) => c[0] === 'split').length, 1);
  assert.equal(h.M.U.canUndo(), false);
  const after = live();
  assert.equal(await h.cmdZ(h.doc.body), false);
  assert.deepEqual(live(), after);
  assert.deepEqual(after.filter((r) => r.group_id === 'm:three').map((r) => r.post_id), [p1, p2]);
});

// ── Content WB fix wave (M-10): Cancel over a grouping made by hand ─────────

for (const [name, data, split] of [
  ['content-groupwith', (p) => ({ ids: `${p[0]},${p[1]},${p[2]}` }), false],
  ['content-merge', (p) => ({ ids: `${p[0]},${p[2]}`, reason: 'Captions match' }), false],
  ['content-notsame', (p) => ({ ids: `${p[0]},${p[2]}` }), false],
  ['content-merge', (p) => ({ ids: `${p[2]},${p[3]}`, reason: 'Captions match' }), true],
]) {
  test(`M-10: ${name} over ${split ? 'a split' : 'a grouping'} made by hand asks first; Cancel changes nothing`, async () => {
    const p = seed(6);
    if (split) pgo.assignSolo(ARTIST, p[3], { source: 'manual', reason: 'not the same' });
    else pgo.assignGroup(ARTIST, [p[0], p[1]], 'm:mine', { source: 'manual', reason: 'same reel' });
    await h.reset();
    const before = live();
    h.calls.length = 0; h.toasts.length = 0;
    const asked = await runAction(name, data(p), { answer: false });
    assert.equal(asked && asked.text, 'This replaces the grouping you made by hand.');
    assert.deepEqual(h.calls, [], 'no write');
    assert.deepEqual(toastTexts(), [], 'nothing said');
    assert.deepEqual(live(), before, 'the grouping made by hand is as it was');
    assert.equal(h.M.U.canUndo(), false);
  });
}

test('M-10: Not the same over a grouping made by hand, answered Replace it, writes and pushes no Undo', async () => {
  const p = seed(6);
  pgo.assignGroup(ARTIST, [p[0], p[1]], 'm:mine', { source: 'manual' });
  await h.reset();
  const asked = await runAction('content-notsame', { ids: `${p[0]},${p[2]}` }, { answer: true });
  assert.ok(asked);
  assert.ok(h.calls.some((c) => c[0] === 'split'), 'it writes');
  assert.equal(h.M.U.canUndo(), false, 'still no Undo');
});
