'use strict';

// 1.7 calendar artist assignment (electron/calendar/artist-rules.js): pure.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assignArtist, resolveTitleRules, containsPhrase, normPhrase, DEFAULT_TITLE_RULES } = require('../electron/calendar/artist-rules');

const ACCOUNTS = [{ id: 'acc-mel', name: 'Elias Thorne' }, { id: 'acc-delia', name: 'Delia Marsh' }];
const RULES = resolveTitleRules([{ phrase: 'Frost and Feathers', artistName: 'Elias Thorne' }], ACCOUNTS);

test('Frost and Feathers counts as Elias Thorne, however it is written', () => {
  assert.deepEqual(RULES, [{ phrase: 'Frost and Feathers', accountId: 'acc-mel' }]);
  for (const title of ['Frost and Feathers at Riverfest', 'FROST & FEATHERS — live', 'frost and feathers', 'Show: Fröst and Feathers!']) {
    assert.equal(assignArtist({ title, rules: RULES, accounts: ACCOUNTS }), 'acc-mel', title);
  }
  assert.equal(assignArtist({ title: 'Frost and Featherstyle workshop', rules: RULES, accounts: ACCOUNTS }), null, 'whole words only');
  assert.equal(assignArtist({ title: 'Frost and Feathers', calendarAccountId: 'acc-delia', rules: RULES, accounts: ACCOUNTS }), 'acc-mel', 'a title rule wins over the calendar');
});

test('the calendar mapping, then a single name in the title, else all artists', () => {
  assert.equal(assignArtist({ title: 'Soundcheck', calendarAccountId: 'acc-delia', rules: RULES, accounts: ACCOUNTS }), 'acc-delia');
  assert.equal(assignArtist({ title: 'Elias Thorne at The Echo', calendarAccountId: 'acc-delia', rules: RULES, accounts: ACCOUNTS }), 'acc-delia');
  assert.equal(assignArtist({ title: 'Delia Marsh at Knuckleheads', rules: RULES, accounts: ACCOUNTS }), 'acc-delia');
  assert.equal(assignArtist({ title: 'Elias Thorne + Delia Marsh co-bill', rules: RULES, accounts: ACCOUNTS }), null, 'two names: ambiguous');
  assert.equal(assignArtist({ title: 'Label meeting', rules: RULES, accounts: ACCOUNTS }), null);
  assert.equal(assignArtist({ title: null, rules: RULES, accounts: ACCOUNTS }), null);
});

test('rules naming two artists cancel out; unknown artists drop the rule', () => {
  const rules = [{ phrase: 'Duo', accountId: 'acc-mel' }, { phrase: 'Duo night', accountId: 'acc-delia' }];
  assert.equal(assignArtist({ title: 'Duo night', calendarAccountId: 'acc-delia', rules, accounts: ACCOUNTS }), 'acc-delia');
  assert.deepEqual(resolveTitleRules([{ phrase: 'X', artistName: 'Nobody' }, { phrase: 'Y', accountId: 'acc-gone' }, { phrase: '  ', accountId: 'acc-mel' }], ACCOUNTS), []);
  assert.deepEqual(resolveTitleRules([{ phrase: 'KH', accountId: 'acc-delia' }], ACCOUNTS), [{ phrase: 'KH', accountId: 'acc-delia' }]);
});

test('phrase normalisation', () => {
  assert.equal(normPhrase('  Fröst & Feathers!! '), 'frost and feathers');
  assert.equal(containsPhrase('Elias Thorne—Live', 'elias thorne'), true);
  assert.equal(containsPhrase('Maxine Cooperman', 'elias thorne'), false);
  assert.equal(containsPhrase('anything', ''), false);
});
