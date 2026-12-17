'use strict';

// tests/r19-d-shared-what-else.test.js — 1.9 Plan D, Group 0, Task 7a: the
// pure "What else happened" model. It turns the X1 answer into a view model:
// groups in the model's order with the capture group last, the base rate as
// the model's own sentence, the owner's words as quotes apart from the app's
// line, a 120-day clamp that says so, and a source card per line with facts.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const FACTS = { source: 'scrape', capturedAt: '2026-11-05T10:00:00.000Z', capturedBy: null, dataThrough: '2026-11-04', dataThroughBasis: 'reported', precision: 'exact', basis: null };
const ANSWER = { available: true, window: { from: '2026-11-03', to: '2026-11-09' }, sourceFacts: FACTS,
  heldHere: { thisMacOnly: true, tables: ['events', 'journal_notes', 'comments'], text: 'Comments, events and notes stay on this Mac, so this shows what this Mac holds.' },
  groups: [
    { kind: 'capture', label: 'How this was captured', measurement: true, baseRate: null, baseRateReason: 'measurement', baseRateText: null,
      items: [{ type: 'gap', day: '2026-11-04', text: 'Spotify: no reading for 9 days, Oct 26 to Nov 4', sourceFacts: FACTS }] },
    { kind: 'posts', label: 'Posts published', measurement: false, baseRateReason: null,
      baseRateText: 'Posts landed in 9 of the last 12 weeks; 7 of those had no unusual move',
      items: [{ day: '2026-11-03', at: '2026-11-03T18:00:00.000Z', text: 'A reel posted Nov 3', caption: 'Thanks to everyone who came, because of the radio spot', sourceFacts: null }] },
    { kind: 'notes', label: 'Your notes', measurement: false, baseRateReason: 'no-series', baseRateText: null,
      items: [{ day: '2026-11-05', text: 'Note written Nov 5', body: 'Big week', sourceFacts: null }] },
  ] };

let M; let US; let PF;
test.before(async () => {
  M = await import(url('overlays', 'what-else', 'model.js'));
  US = await import(url('adapters', '_shared', 'usual.js'));
  PF = await import(url('lib', 'passport-format.js'));
});

test('groups keep the model order; the capture group is always last', () => {
  assert.deepEqual(M.whatElseVM(ANSWER, { from: '2026-11-03', to: '2026-11-09' }).groups.map((g) => g.kind), ['posts', 'notes', 'capture']);
});

test('the base rate is the model’s sentence; a reason code never shows', () => {
  const vm = M.whatElseVM(ANSWER, { from: '2026-11-03', to: '2026-11-09' });
  assert.equal(vm.groups[0].rate, 'Posts landed in 9 of the last 12 weeks; 7 of those had no unusual move');
  assert.equal(vm.groups[1].rate, null);
  assert.doesNotMatch(JSON.stringify(vm), /no-series|measurement"|bad-range/);
});

test('review focus 4: the owner’s words are a quote, never inside an app sentence', () => {
  const post = M.whatElseVM(ANSWER, { from: '2026-11-03', to: '2026-11-09' }).groups[0].items[0];
  assert.equal(post.text, 'A reel posted Nov 3');
  assert.equal(post.quote, 'Thanks to everyone who came, because of the radio spot');
  assert.equal(US.causalVerbIn(post.text), null);
});

test('a long quote is trimmed and clipped at 280 with an ellipsis', () => {
  const long = '  ' + 'word '.repeat(80) + '  ';
  const a = { ...ANSWER, groups: [{ ...ANSWER.groups[2], items: [{ day: '2026-11-05', text: 'Note written Nov 5', body: long, sourceFacts: null }] }] };
  const q = M.whatElseVM(a, { from: '2026-11-03', to: '2026-11-09' }).groups[0].items[0].quote;
  assert.equal(q.length, 280);
  assert.ok(q.endsWith('…'));
  assert.ok(!q.startsWith(' '));
  const blank = { ...ANSWER, groups: [{ ...ANSWER.groups[2], items: [{ day: '2026-11-05', text: 'Note written Nov 5', body: '   ', sourceFacts: null }] }] };
  assert.equal(M.whatElseVM(blank, { from: '2026-11-03', to: '2026-11-09' }).groups[0].items[0].quote, null);
});

test('review focus 4: a window over 120 days is clamped and says so', () => {
  assert.equal(M.WE_MAX_DAYS, 120);
  assert.deepEqual(M.clampWindow('2026-06-01', '2026-11-09'), { from: '2026-07-12', to: '2026-11-09', clamped: true });
  assert.deepEqual(M.clampWindow('2026-11-03', '2026-11-09'), { from: '2026-11-03', to: '2026-11-09', clamped: false });
  assert.deepEqual(M.clampWindow('2026-07-12', '2026-11-09'), { from: '2026-07-12', to: '2026-11-09', clamped: false }, 'exactly 120 days is not clamped');
  const vm = M.whatElseVM(ANSWER, { from: '2026-07-12', to: '2026-11-09', clamped: true });
  assert.equal(vm.note, `Showing ${PF.fmtDay('2026-07-12')} to ${PF.fmtDay('2026-11-09')}, the last 120 days of this window.`);
  assert.equal(M.whatElseVM(ANSWER, { from: '2026-11-03', to: '2026-11-09' }).note, null);
});

test('unavailable answers are plain sentences', () => {
  assert.equal(M.whatElseVM({ available: false, reason: 'span' }, {}).line, 'Pick a window of 120 days or less.');
  assert.equal(M.whatElseVM({ available: false, reason: 'unknown-account' }, {}).line, 'This artist is no longer in the app.');
  assert.equal(M.whatElseVM({ available: false, reason: 'no-db' }, {}).line, 'This Mac’s data is not open right now.');
  assert.equal(M.whatElseVM({ available: false, reason: 'bad-range' }, {}).line, 'These dates could not be read.');
  assert.equal(M.whatElseVM({ available: false, reason: 'mystery' }, {}).line, 'This could not be read.');
  assert.equal(M.whatElseVM({ error: 'Invalid range.', code: 'E_INVALID' }, {}).line, 'This could not be read.');
  assert.equal(M.whatElseVM(null, {}).state, 'unavailable');
});

test('SHARED-F S6 m4: an answer whose groups are not a list is unreadable, never “nothing happened”', () => {
  for (const groups of [undefined, null, {}, 'x']) {
    const vm = M.whatElseVM({ ...ANSWER, groups }, { from: '2026-11-03', to: '2026-11-09' });
    assert.equal(vm.state, 'unavailable', String(groups));
    assert.equal(vm.line, 'This could not be read.');
  }
});

test('nothing on record is one line; held-here words come through', () => {
  const vm = M.whatElseVM({ ...ANSWER, groups: [] }, { from: '2026-11-03', to: '2026-11-09' });
  assert.equal(vm.state, 'empty');
  assert.equal(vm.line, `Nothing else is on record for ${PF.fmtDay('2026-11-03')} to ${PF.fmtDay('2026-11-09')}.`);
  assert.equal(vm.heldHere, ANSWER.heldHere.text);
  assert.equal(M.whatElseVM({ ...ANSWER, heldHere: { text: '' } }, { from: '2026-11-03', to: '2026-11-09' }).heldHere, null);
});

test('the ready model carries the title, the range and each line’s day', () => {
  const vm = M.whatElseVM(ANSWER, { from: '2026-11-03', to: '2026-11-09' });
  assert.equal(vm.state, 'ready');
  assert.equal(vm.title, 'What else happened');
  assert.equal(vm.range, `${PF.fmtDay('2026-11-03')} to ${PF.fmtDay('2026-11-09')}`);
  assert.equal(vm.groups[0].label, 'Posts published');
  assert.equal(vm.groups[0].items[0].day, '2026-11-03');
  assert.equal(vm.groups[0].items[0].dayText, PF.fmtDay('2026-11-03'));
  for (const g of vm.groups) for (const it of g.items) assert.equal(US.causalVerbIn(it.text), null);
});

test('each line with facts gets its source card; a line without facts gets none', () => {
  const vm = M.whatElseVM(ANSWER, { from: '2026-11-03', to: '2026-11-09' });
  assert.equal(vm.groups[2].items[0].cardId, 'src-we-capture-0');
  assert.equal(vm.groups[0].items[0].cardId, null);
  assert.deepEqual([...vm.cards.keys()], ['src-we-capture-0']);
});
