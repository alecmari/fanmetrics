'use strict';

// Canonical release-title normalization (3.5 rewrite).
// Guards the SINGLE source of truth used by buildReleaseKey(), the post-history /
// post-detail caption matchers, and the CSV parsers' in-file de-dup. The
// feat-credit stripping exists so a feature-credited title (Apple's
// "September (feat. Ava Lindqvist)") resolves to the same key as the plain title
// (Spotify's "September") — they are one recording and must not split.

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReleaseTitle } = require('../electron/v2/db/helpers/release-title');

test('normalizeReleaseTitle: base normalization (lowercase, punctuation collapse)', () => {
  assert.equal(normalizeReleaseTitle('Paper Lanterns'), 'paper lanterns');
  assert.equal(normalizeReleaseTitle("I've Got a Good Reason"), 'i ve got a good reason');
  assert.equal(normalizeReleaseTitle('  Middle of Nowhere  '), 'middle of nowhere');
  assert.equal(normalizeReleaseTitle(''), '');
  assert.equal(normalizeReleaseTitle(null), '');
  assert.equal(normalizeReleaseTitle(undefined), '');
});

test('normalizeReleaseTitle: feature-credited title === plain title (the September merge)', () => {
  const plain = normalizeReleaseTitle('September');
  assert.equal(normalizeReleaseTitle('September (feat. Ava Lindqvist)'), plain);
  assert.equal(normalizeReleaseTitle('September (ft. Ava Lindqvist)'), plain);
  assert.equal(normalizeReleaseTitle('September (featuring Ava Lindqvist)'), plain);
  assert.equal(normalizeReleaseTitle('September [feat. Ava Lindqvist]'), plain);
  assert.equal(plain, 'september');
});

test('normalizeReleaseTitle: bare "with" in a title is NOT a credit and is preserved', () => {
  // Regression guard: "Dwell With It" must NOT collapse to "deal it".
  assert.equal(normalizeReleaseTitle('Dwell With It'), 'dwell with it');
  // Two distinct "with" titles stay distinct.
  assert.notEqual(normalizeReleaseTitle('Dwell With It'), normalizeReleaseTitle('Deal It'));
});

test('normalizeReleaseTitle: non-credit parentheticals are preserved (versions stay distinct)', () => {
  // "(Live)" / "(Remix)" are version markers, not feature credits — keep them so
  // a live version does not silently merge into the studio one.
  assert.notEqual(normalizeReleaseTitle('Let It Ring (Live)'), normalizeReleaseTitle('Let It Ring'));
  assert.equal(normalizeReleaseTitle('Quill Of The 44\'s - Live'), 'quill of the 44 s live');
});
