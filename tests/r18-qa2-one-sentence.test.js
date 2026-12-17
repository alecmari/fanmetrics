// r18 live QA: the Ask answer sheet's lede cut "September (feat. X)" at
// "feat.". oneSentence must skip abbreviations and stops inside brackets/quotes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneSentence } from '../renderer/social/components/answer-sheet.js';

test('does not end on common abbreviations', () => {
  assert.equal(oneSentence('September (feat. X) gained 40 plays. More here.'), 'September (feat. X) gained 40 plays.');
  assert.equal(oneSentence('Song ft. Y rose 12%. Then fell.'), 'Song ft. Y rose 12%.');
  assert.equal(oneSentence('Up 3 vs. last week. Next.'), 'Up 3 vs. last week.');
  assert.equal(oneSentence('Track No. 5 rose. X'), 'Track No. 5 rose.');
  assert.equal(oneSentence('Played at St. Louis and Dr. Who. Later.'), 'Played at St. Louis and Dr. Who.');
  assert.equal(oneSentence('Mr. A and Mrs. B came. Bye.'), 'Mr. A and Mrs. B came.');
  assert.equal(oneSentence('Some e.g. plays, i.e. streams, approx. 40. Rest.'), 'Some e.g. plays, i.e. streams, approx. 40.');
});

test('does not end inside unclosed brackets or quotes', () => {
  assert.equal(oneSentence('He said (wow. Really) ok. Tail.'), 'He said (wow. Really) ok.');
  assert.equal(oneSentence('Title “Go. Now” rose. Tail.'), 'Title “Go. Now” rose.');
  assert.equal(oneSentence('Title "Go. Now" rose. Tail.'), 'Title "Go. Now" rose.');
});

test('keeps the existing behaviour for plain text', () => {
  assert.equal(oneSentence(''), '');
  assert.equal(oneSentence(null), '');
  assert.equal(oneSentence('Plain one'), 'Plain one.');
  assert.equal(oneSentence('One! Two'), 'One!');
  assert.equal(oneSentence('Is it up? Yes.'), 'Is it up?');
  assert.equal(oneSentence('  spaced   out.  More. '), 'spaced out.');
  assert.equal(oneSentence('Plays rose 1.5% today. More.'), 'Plays rose 1.5% today.');
});

test('a lower-case word after a stop means the sentence runs on', () => {
  assert.equal(oneSentence('Hit "Go. Now." today. Then more.'), 'Hit "Go. Now." today.');
});
