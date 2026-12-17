'use strict';

// tests/r19-d-content-g-in-field.test.js — 1.9 Plan D, Content Task 9 (review
// focus 5): G and X never act while typing, with a modifier held, or under an
// open sheet or Peek. Two posts are selected each time; no write is called.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/content-select-harness');

let h;
test.before(async () => { h = await createHarness(); });
test.after(() => h.dispose());
test.beforeEach(async () => {
  await h.reset();
  await h.click(h.toggle(1));
  await h.click(h.toggle(2));
  assert.deepEqual(h.selected(), [1, 2]);
});

function addField(id, tag = 'input') {
  const html = tag === 'input' ? `<input type="text" id="${id}">` : `<${tag} id="${id}"></${tag}>`;
  for (const n of h.M.MN.nodesFromMarkup(html, h.doc)) h.doc.getElementById('content-page').appendChild(n);
  return h.doc.getElementById(id);
}

test('g typed into the filter field never groups; the field keeps the letter', async () => {
  const field = addField(`${h.M.F.CONTENT_FIELD_ID}-input`);
  field.focus();
  const ev = await h.key('g');
  assert.equal(ev.defaultPrevented, false, 'the letter goes into the field');
  assert.deepEqual(h.calls, []);
  const ev2 = await h.key('x');
  assert.equal(ev2.defaultPrevented, false);
  assert.deepEqual(h.selected(), [1, 2], 'x typed in the field selects nothing');
});

test('g in a textarea or a contenteditable never groups', async () => {
  addField('t-area', 'textarea').focus();
  await h.key('g');
  const ce = addField('t-ce', 'div');
  ce.isContentEditable = true;
  ce.focus();
  await h.key('g');
  assert.deepEqual(h.calls, []);
});

test('G with a modifier held never groups (⌘, Ctrl, Alt, Shift)', async () => {
  h.card(1).focus();
  for (const mod of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
    await h.key('g', mod);
    await h.key('G', mod);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.selected(), [1, 2]);
});

test('G under an open Peek (a sheet host) never groups; X never selects', async () => {
  h.M.PK.registerPeek('post', () => ({ title: 'Post', html: '<p>x</p>' }));
  h.card(3).focus();
  assert.equal(h.M.PK.openPeek({ kind: 'post', id: '3', opener: h.card(3), ctx: h.ctx }), true);
  h.card(3).focus();
  await h.key('g');
  await h.key('x');
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.selected(), [1, 2]);
});

test('Esc in the filter field is the field\'s own: the selection stays', async () => {
  addField(`${h.M.F.CONTENT_FIELD_ID}-input`).focus();
  await h.key('Escape');
  assert.deepEqual(h.selected(), [1, 2]);
});

test('with the post page open, G does nothing', async () => {
  h.ctx.contentPostOpen = true;
  h.ctx.contentSel = 1;
  h.paint();
  await h.key('g');
  assert.deepEqual(h.calls, []);
});
