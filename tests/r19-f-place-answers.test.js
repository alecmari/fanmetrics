'use strict';

// 1.9 Plan F task 3: the person's answer to "is this a place?", kept on this
// Mac. A local table made on the first write; reads never write.

const test = require('node:test');
const assert = require('node:assert/strict');

const { answerPlaceName, readPlaceAnswers } = require('../electron/v2/write-models/place-answers');
const { classify } = require('../electron/v2/sync/edition-tables');
const { world } = require('./helpers/r19-f-world');

// classify() returns the class name as a string (edition-tables' exported
// LOCAL_ONLY is the list of local tables, not this word).
const LOCAL_ONLY = 'LOCAL_ONLY';
const NOW = '2026-11-15T15:00:00.000Z';

const worlds = [];
function mk() { const w = world({ now: NOW }); worlds.push(w); return w; }
test.after(() => { for (const w of worlds) w.close(); });

test('an answer is stored, read back and taken back', () => {
  const w = mk();
  const out = answerPlaceName({ accountId: 'acc-mel', name: 'Reading', answer: 'not-place' }, { db: w.db, now: NOW });
  assert.deepEqual(out, { ok: true, folded: 'reading', answer: 'not-place' });
  assert.deepEqual(readPlaceAnswers(w.db, 'acc-mel').get('reading'), { answer: 'not-place', placeKey: null });
  assert.equal(readPlaceAnswers(w.db, 'acc-delia').size, 0, 'one artist\'s answer is not another\'s');
  answerPlaceName({ accountId: 'acc-mel', name: 'Reading', answer: null }, { db: w.db, now: NOW });
  assert.equal(readPlaceAnswers(w.db, 'acc-mel').size, 0);
});

test('a place answer needs a place key', () => {
  const w = mk();
  w.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Paris', code: 'FR', listeners: 500 });
  assert.throws(() => answerPlaceName({ accountId: 'acc-mel', name: 'Paris', answer: 'place' }, { db: w.db, now: NOW }), { code: 'invalid' });
  assert.throws(() => answerPlaceName({ accountId: 'acc-mel', name: 'Paris', answer: 'place', placeKey: 'paris' }, { db: w.db, now: NOW }), { code: 'invalid' });
  answerPlaceName({ accountId: 'acc-mel', name: 'Paris', answer: 'place', placeKey: 'city:paris|FR' }, { db: w.db, now: NOW });
  assert.equal(readPlaceAnswers(w.db, 'acc-mel').get('paris').placeKey, 'city:paris|FR');
  // A later answer replaces the earlier one; a not-place answer keeps no key.
  answerPlaceName({ accountId: 'acc-mel', name: 'PARIS!', answer: 'not-place', placeKey: 'city:paris|FR' }, { db: w.db, now: NOW });
  assert.deepEqual(readPlaceAnswers(w.db, 'acc-mel').get('paris'), { answer: 'not-place', placeKey: null });
});

test('bad input is refused with code invalid', () => {
  const w = mk();
  for (const input of [
    { accountId: '', name: 'Reading', answer: 'not-place' },
    { accountId: 'acc-mel', name: '  !! ', answer: 'not-place' },
    { accountId: 'acc-mel', name: 'Reading', answer: 'maybe' },
  ]) {
    assert.throws(() => answerPlaceName(input, { db: w.db, now: NOW }), { code: 'invalid' }, JSON.stringify(input));
  }
});

test('reading with no table creates nothing', () => {
  const w = mk();
  assert.equal(readPlaceAnswers(w.db, 'acc-mel').size, 0);
  assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'place_name_answers'").get().n, 0);
});

test('the table never travels', () => {
  assert.equal(classify('place_name_answers'), LOCAL_ONLY);
});

// Final review F6 (carried 11): a place answer must name a place the artist's
// catalog holds, checked before the write.
test('final F6: a place answer naming a key no reading or show holds is refused and writes nothing', () => {
  const w = mk();
  w.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 412 });
  for (const placeKey of ['city:atlantis|XX', 'city:', 'country:', 'country:XX', 'city:denver|CA']) {
    assert.throws(() => answerPlaceName({ accountId: 'acc-mel', name: 'atlantis', answer: 'place', placeKey }, { db: w.db, now: NOW }),
      { code: 'invalid' }, placeKey);
  }
  assert.equal(readPlaceAnswers(w.db, 'acc-mel').size, 0);
  assert.equal(answerPlaceName({ accountId: 'acc-mel', name: 'Denver', answer: 'place', placeKey: 'city:denver|US' }, { db: w.db, now: NOW }).ok, true);
  // Another artist's places are not this artist's.
  assert.throws(() => answerPlaceName({ accountId: 'acc-delia', name: 'Denver', answer: 'place', placeKey: 'city:denver|US' }, { db: w.db, now: NOW }),
    { code: 'invalid' });
});
