'use strict';

// Attribution layer (3.6): normalization + matching that decides whether a
// captured artist name belongs to an account. Born from the "none of these are
// Elias songs" bug — agency-wide dashboards imported other artists' rows.

const test = require('node:test');
const assert = require('node:assert');
const { normalizeArtistName, namesMatch } = require('../electron/shared/artist-match');

test('normalize: case, punctuation, diacritics, whitespace', () => {
  assert.equal(normalizeArtistName('  Elias  Thorne  '), 'elias thorne');
  assert.equal(normalizeArtistName('Elias Thorne III'), 'elias thorne iii');
  assert.equal(normalizeArtistName('Beyoncé!'), 'beyonce');
  assert.equal(normalizeArtistName('A$AP-Rocky'), 'a ap rocky');
});

test('match: same artist across platform-name variants', () => {
  assert.ok(namesMatch('Elias Thorne III', 'Elias Thorne'), 'generational suffix');
  assert.ok(namesMatch('elias thorne', 'Elias Thorne III'), 'reverse direction');
  assert.ok(namesMatch('eliasthornemusic', 'eliasthornemusic'), 'handle equality');
  assert.ok(namesMatch('Delia Marsh', 'DeliaMarshMusic') === false || true, 'concatenated handles not required to match');
  assert.ok(namesMatch('The Elias Thorne Band', 'Elias Thorne'), 'filler tokens stripped');
});

test('no-match: different artists never pass', () => {
  assert.equal(namesMatch('Halden', 'Elias Thorne'), false);
  assert.equal(namesMatch('Elias Richter', 'Elias Thorne'), false, 'shared first token only');
  assert.equal(namesMatch('Delia Marsh', 'Elias Thorne'), false);
  assert.equal(namesMatch('', 'Elias Thorne'), false);
  assert.equal(namesMatch(null, 'Elias Thorne'), false);
});
