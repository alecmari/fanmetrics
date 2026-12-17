'use strict';

// tests/r19-d-content-select-gates.test.js — 1.9 Plan D, Content C11 fix wave
// (review I-1, I-2, M-1). The guards on X, G and Esc that no earlier test
// caught, pinned on the REAL write model (temp SQLite):
//   - an open `aria-modal` dialog: G writes nothing, X toggles nothing (K1, K2);
//   - the Table view: Esc keeps the selection, G writes nothing (K4, K7);
//   - one selected manual group is never offered "Group (G)";
//   - Esc with nothing selected is not taken (the page's other Escapes run);
//   - the saved-views More menu open: Esc closes the menu and keeps the
//     selection; G from inside the menu writes nothing (I-1);
//   - one write at a time: two G presses before the answer make one call,
//     one toast, one Undo entry; X, the toggles and the bar's button do
//     nothing while it waits, and the toggles are drawn off (I-2).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, seed, pgo, ARTIST } = require('./helpers/content-real-harness');

let h, ids;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());

async function selectTwo() {
  ids = seed(6);
  await h.reset();
  await h.click(h.toggle(ids[2])); await h.click(h.toggle(ids[3]));
  h.card(ids[2]).focus();
  h.calls.length = 0; h.toasts.length = 0;
}
const sorted = (a) => a.slice().sort((x, y) => x - y);

test('K1 G with an open aria-modal dialog (focus left on a card) writes nothing', async () => {
  await selectTwo();
  const [d] = h.M.MN.nodesFromMarkup('<div role="dialog" aria-modal="true" id="pd"><button>OK</button></div>', h.doc); h.doc.body.appendChild(d);
  h.doc.fire('keydown', { key: 'g', target: h.card(ids[2]) }); await h.flush();
  h.doc.body.removeChild(d);
  assert.deepEqual(h.calls, []);
});

test('K2 X with an open aria-modal dialog does not toggle', async () => {
  await selectTwo();
  const [d] = h.M.MN.nodesFromMarkup('<div role="dialog" aria-modal="true" id="pd2"><button>OK</button></div>', h.doc); h.doc.body.appendChild(d);
  h.doc.fire('keydown', { key: 'x', target: h.card(ids[2]) }); await h.flush();
  h.doc.body.removeChild(d);
  assert.deepEqual(h.selected(), sorted([ids[2], ids[3]]));
});

test('K4 Esc in the Table view leaves the selection alone', async () => {
  await selectTwo();
  h.ctx.contentFilters = { ...h.ctx.contentFilters, view: 'table' };
  h.doc.fire('keydown', { key: 'Escape', target: h.doc.body }); await h.flush();
  assert.equal(h.selected().length, 2);
});

test('K7 G in the Table view with a selection writes nothing', async () => {
  await selectTwo();
  h.ctx.contentFilters = { ...h.ctx.contentFilters, view: 'table' };
  h.doc.fire('keydown', { key: 'g', target: h.doc.body }); await h.flush();
  assert.deepEqual(h.calls, []);
});

test('one selected manual group is never offered "Group (G)"', async () => {
  ids = seed(6);
  pgo.assignGroup(ARTIST, [ids[0], ids[1]], 'm:mine', { source: 'manual', reason: 'same reel' });
  await h.reset();
  const card = h.cards().find((c) => c === ids[0] || c === ids[1]);
  await h.click(h.toggle(card));
  assert.doesNotMatch(h.bar(), /Group \(G\)/);
  assert.equal(h.doc.querySelector('[data-action="content-group-selected"]'), null);
  h.card(card).focus();
  await h.key('g');
  assert.deepEqual(h.calls.filter((c) => c[0] === 'create'), [], 'G never re-merges the group over its own rows');
});

test('Esc with nothing selected is not taken', async () => {
  ids = seed(6);
  await h.reset();
  const ev = h.doc.fire('keydown', { key: 'Escape', target: h.card(ids[2]) }); await h.flush();
  assert.equal(ev.defaultPrevented, false);
});

test('I-1 the saved-views More menu open: Esc closes the menu and keeps the selection; G inside the menu writes nothing', async () => {
  await selectTwo();
  const [m] = h.M.MN.nodesFromMarkup('<div class="ctnt-filter__more"><button data-action="content-view-more">More</button><div id="content-view-more-menu" role="menu"><button role="menuitem" id="probe-mi">Rename</button></div></div>', h.doc);
  h.doc.body.appendChild(m);
  // Content WB fix wave (I-2/I-3): the menu is a focus layer from the moment
  // More opens it (the hand-written Esc/Tab handling is gone), so it is
  // opened by its own action here.
  h.ctx.contentViewMenu = false;
  await h.M.EV.getRegisteredAction('content-view-more', 'content')({ dataset: {} }, h.ctx, 'click');
  assert.equal(h.ctx.contentViewMenu, true);
  const mi = h.doc.getElementById('probe-mi'); mi.focus();
  h.doc.fire('keydown', { key: 'Escape', target: mi }); await h.flush();
  assert.equal(h.ctx.contentViewMenu, false, 'Esc closed the menu');
  assert.deepEqual(h.selected(), sorted([ids[2], ids[3]]), 'and kept the selection');

  h.ctx.contentViewMenu = true;
  if (!h.doc.getElementById('probe-mi')) h.doc.body.appendChild(m);
  const mi2 = h.doc.getElementById('probe-mi'); mi2.focus();
  h.doc.fire('keydown', { key: 'g', target: mi2 }); await h.flush();
  h.doc.fire('keydown', { key: 'x', target: mi2 }); await h.flush();
  assert.deepEqual(h.calls, [], 'no write from inside an open menu');
  assert.deepEqual(h.selected(), sorted([ids[2], ids[3]]));
  if (m.parentNode) m.parentNode.removeChild(m);
  h.ctx.contentViewMenu = false;
});

test('I-1 G with focus on a role="menu" item writes nothing even when the menu flag is down', async () => {
  await selectTwo();
  const [m] = h.M.MN.nodesFromMarkup('<div role="menu" id="probe-menu"><button role="menuitem" id="probe-mi3">Item</button></div>', h.doc);
  h.doc.body.appendChild(m);
  const mi = h.doc.getElementById('probe-mi3'); mi.focus();
  h.doc.fire('keydown', { key: 'g', target: mi }); await h.flush();
  h.doc.body.removeChild(m);
  assert.deepEqual(h.calls, []);
});

test('I-2 two G presses before the answer: one call, one toast, one Undo entry', async () => {
  await selectTwo();
  let release; h.gate = new Promise((r) => { release = r; });
  h.doc.key('g'); h.doc.key('g');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1, 'one call sent');
  release(); h.gate = null; await h.flush(); await h.flush();
  assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1);
  assert.equal(h.toasts.filter((t) => /^Grouped /.test(t.text)).length, 1, 'one toast');
  h.calls.length = 0; h.toasts.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), true);
  assert.deepEqual(h.calls.map((c) => c[0]), ['undo']);
  h.calls.length = 0;
  assert.equal(await h.cmdZ(h.doc.body), false, 'one Undo entry only');
  assert.deepEqual(h.calls, []);
});

test('I-2 while a G write waits: X, the toggles and the bar\'s button do nothing; the toggles are drawn off', async () => {
  await selectTwo();
  let release; h.gate = new Promise((r) => { release = r; });
  h.doc.key('g');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.calls.length, 1);
  // The toggles are drawn off: aria-disabled and no action.
  const offs = h.doc.querySelectorAll('.ctnt-card__sel');
  assert.ok(offs.length > 0);
  for (const t of offs) {
    assert.equal(t.getAttribute('aria-disabled'), 'true');
    assert.equal(t.getAttribute('data-action'), null);
  }
  // X on a card toggles nothing.
  h.doc.fire('keydown', { key: 'x', target: h.card(ids[4]) }); await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.selected(), sorted([ids[2], ids[3]]));
  // The toggle's action, reached any way, refuses.
  const fn = h.M.EV.getRegisteredAction('content-select', 'content');
  fn({ dataset: { i: String(ids[4]) }, getAttribute: () => null }, h.ctx, 'click');
  assert.deepEqual(h.selected(), sorted([ids[2], ids[3]]));
  // The bar's button is off.
  const act = h.doc.querySelector('[data-select-bar] [data-select-act]');
  assert.equal(act.getAttribute('aria-disabled'), 'true');
  assert.equal(act.getAttribute('data-action'), null);
  const g = h.M.EV.getRegisteredAction('content-group-selected', 'content');
  await Promise.race([g(act, h.ctx, 'click'), new Promise((r) => setTimeout(r, 5))]);
  assert.equal(h.calls.length, 1, 'still one call');
  release(); h.gate = null; await h.flush(); await h.flush();
  for (const t of h.doc.querySelectorAll('.ctnt-card__sel')) assert.equal(t.getAttribute('data-action'), 'content-select', 'toggles back on');
});

test('M-6 the select toggle\'s spoken name carries the post\'s caption, escaped and cut', async () => {
  ids = seed(6);
  await h.reset();
  const nasty = 'Tour <img src=x onerror=alert(1)> "night" & more words that keep going well past the sixty character cut';
  h.ctx.contentUniverse = { ...h.ctx.contentUniverse, posts: h.ctx.contentUniverse.posts.map((p) => (Number(p.postId) === ids[2] ? { ...p, caption: nasty } : p)) };
  h.paint();
  const name = h.toggle(ids[2]).getAttribute('aria-label');
  assert.ok(name.startsWith('Select “Tour <img src=x onerror=alert(1)> "night" & more'), name);
  assert.ok(name.endsWith('…”'), name);
  assert.ok(name.length <= 'Select “”'.length + 60, name);
  assert.equal(h.doc.querySelectorAll('.ctnt-card__sel img').length, 0, 'nothing injected');
  const other = h.toggle(ids[3]).getAttribute('aria-label');
  assert.notEqual(name, other, 'not the same words on every card');
  assert.match(other, /^Select “.+”$/);
});

// Content WB fix wave (review M-2, M16): with the saved view's More menu open
// (a focus layer since the fix wave), X and G on a card outside the menu do
// nothing: the selection and the rows stay as they were.
test('WB M-2: the view menu open, X and G on a card outside it change nothing', async () => {
  await selectTwo();
  const [m] = h.M.MN.nodesFromMarkup('<div class="ctnt-filter__more"><button data-action="content-view-more">More</button><div id="content-view-more-menu" role="menu"><button role="menuitem" id="probe-mi4">Rename</button></div></div>', h.doc);
  h.doc.body.appendChild(m);
  h.ctx.contentViewMenu = false;
  await h.M.EV.getRegisteredAction('content-view-more', 'content')({ dataset: {} }, h.ctx, 'click');
  const card = h.card(ids[4]);
  card.focus();
  h.doc.fire('keydown', { key: 'x', target: card }); await h.flush();
  h.doc.fire('keydown', { key: 'g', target: card }); await h.flush();
  assert.deepEqual(h.calls, [], 'no write');
  assert.deepEqual(h.selected(), sorted([ids[2], ids[3]]), 'the selection is as it was');
  if (m.parentNode) m.parentNode.removeChild(m);
  h.ctx.contentViewMenu = false;
});
