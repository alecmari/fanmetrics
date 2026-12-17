'use strict';

// ST-12 (1.0.2 register, ops/plan-102/register/update-fix.json) regression
// coverage.
//
// Corruption mechanism (live-measured: 47 of 96 current-era FB comment ids
// carried more than one distinct text across captures): _deriveCommentId used
// to be `fb_c_${postHash}_${index}`, where `index` was the ORDINAL position a
// comment landed at in `allComments` (a Map rebuilt fresh every scrape) —
// i.e. DOM discovery order, not any property of the comment itself. FB's own
// comment ordering is not stable across scrapes (new comments, deletions,
// edits, and the "Most relevant"/"All comments" filter all reorder or resize
// the list). When ordinal N named a DIFFERENT real comment on a later scrape,
// the write model's upsert on (platform_key, external_comment_id,
// external_post_id) silently overwrote the earlier comment's stored
// text/author under that id — reported as a routine "skipped" (already
// exists) upsert, not a failure.
//
// The fix (src/scrapers/facebook-comments.js _deriveCommentId) derives the id
// from the comment's own (user, text) content instead of its position, so:
//   - the SAME comment, wherever FB now renders it, re-derives the SAME id
//     (correct upsert-in-place across scrapes);
//   - a comment that now occupies a stale ordinal's old slot gets its OWN id
//     and can never again overwrite the unrelated comment that used to be
//     there.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Stub facebook-browser before requiring facebook-comments (keeps Playwright
// out of the test process — same pattern as facebook-comments-handle.test.js).
const stubPath = path.resolve(__dirname, '..', 'electron', 'facebook-browser.js');
require.cache[stubPath] = {
  id: stubPath,
  filename: stubPath,
  loaded: true,
  exports: { createContext: async () => { throw new Error('__TEST_STUB__'); } },
};

const { __test } = require('../src/scrapers/facebook-comments');

const FAST = { initialWaitMs: 0, scrollDelayMs: 0 };
const POST_URL = 'https://www.facebook.com/artist/posts/pfbidREORDERED';

function makeFakePage(extractionResult) {
  const calls = { overlay: 0, extraction: 0 };
  const page = {
    calls,
    goto: async () => {},
    evaluate: async () => {
      if (calls.overlay === 0) { calls.overlay++; return undefined; }
      calls.extraction++;
      return extractionResult;
    },
  };
  return page;
}

test('ST-12: reordered DOM discovery across two scrapes does not relabel comments onto a stale ordinal', async () => {
  const h = __test._postHash(POST_URL);

  // Scrape 1: FB renders comment A first, then B (typical newest-first order).
  const scrape1Page = makeFakePage({
    comments: [
      { user: 'Alice', text: 'First comment ever', likes: 0, date: '' },
      { user: 'Bob', text: 'Second one here', likes: 0, date: '' },
    ],
    root: 'aria-comments-region',
  });
  const result1 = await __test._fetchCommentsForPost(scrape1Page, POST_URL, null, FAST);
  assert.equal(result1.length, 2);
  const idA1 = result1.find((c) => c.user === 'Alice').id;
  const idB1 = result1.find((c) => c.user === 'Bob').id;

  // Scrape 2: a NEW comment (Carol) landed and FB now shows Carol first,
  // pushing Bob and Alice down — the ordinal that used to name Alice (index
  // 0) now names Carol. Under the old bug, Carol would have minted id
  // fb_c_<hash>_0 — Alice's OLD id — and overwritten Alice's stored row.
  const scrape2Page = makeFakePage({
    comments: [
      { user: 'Carol', text: 'Brand new comment', likes: 0, date: '' },
      { user: 'Bob', text: 'Second one here', likes: 0, date: '' },
      { user: 'Alice', text: 'First comment ever', likes: 0, date: '' },
    ],
    root: 'aria-comments-region',
  });
  const result2 = await __test._fetchCommentsForPost(scrape2Page, POST_URL, null, FAST);
  assert.equal(result2.length, 3);
  const idA2 = result2.find((c) => c.user === 'Alice').id;
  const idB2 = result2.find((c) => c.user === 'Bob').id;
  const idC2 = result2.find((c) => c.user === 'Carol').id;

  // The content-derived ids for Alice and Bob are STABLE across the reorder —
  // this is what makes the write model's upsert land on the correct row
  // instead of inserting a duplicate.
  assert.equal(idA2, idA1, "Alice's id must survive the reorder unchanged");
  assert.equal(idB2, idB1, "Bob's id must survive the reorder unchanged");

  // Carol (the new comment now occupying Alice's OLD ordinal position 0)
  // must NOT collide with Alice's id — this is the exact corruption ST-12
  // describes: under the old ordinal scheme, idC2 would equal idA1.
  assert.notEqual(idC2, idA1, "a new comment at a stale ordinal must not steal the old occupant's id");
  assert.equal(
    idC2,
    __test._deriveCommentId(h, 'Carol', 'Brand new comment'),
    "Carol's id must be derived from her own content",
  );

  // Sanity: with the OLD (buggy) index-based scheme this WOULD have collided.
  // Document the mechanism explicitly using the pre-ST-12 shape, without
  // resurrecting the removed 2-arg signature.
  const oldStyleIdForOrdinal0 = `fb_c_${h}_0`;
  assert.equal(idA1.startsWith(`fb_c_${h}_`), true);
  assert.notEqual(idA1, oldStyleIdForOrdinal0, 'the fix no longer produces the bare-ordinal id shape at all');
});

test('ST-12: the same comment content re-derives the same id across independent scrapes (idempotent upsert key)', async () => {
  const page1 = makeFakePage({
    comments: [{ user: 'Dana', text: 'Unchanged comment text', likes: 2, date: '' }],
    root: 'aria-comments-region',
  });
  const result1 = await __test._fetchCommentsForPost(page1, POST_URL, null, FAST);

  const page2 = makeFakePage({
    comments: [{ user: 'Dana', text: 'Unchanged comment text', likes: 5, date: '' }],
    root: 'aria-comments-region',
  });
  const result2 = await __test._fetchCommentsForPost(page2, POST_URL, null, FAST);

  assert.equal(result1[0].id, result2[0].id, 'same (user, text) must re-derive the identical id regardless of scrape session');
});

test('ST-12: an edited comment (same author, different text) mints a new identity rather than mutating history silently', async () => {
  const page1 = makeFakePage({
    comments: [{ user: 'Eve', text: 'original wording', likes: 0, date: '' }],
    root: 'aria-comments-region',
  });
  const result1 = await __test._fetchCommentsForPost(page1, POST_URL, null, FAST);

  const page2 = makeFakePage({
    comments: [{ user: 'Eve', text: 'edited wording', likes: 0, date: '' }],
    root: 'aria-comments-region',
  });
  const result2 = await __test._fetchCommentsForPost(page2, POST_URL, null, FAST);

  assert.notEqual(result1[0].id, result2[0].id, 'a content change must not silently overwrite the prior identity');
});
