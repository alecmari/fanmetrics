'use strict';

// Regression: _fetchCommentsForPost used to break out of its extraction loop
// the moment the FIRST pass extracted 0 comments (`newCount === 0 &&
// scrollAttempts === 0` → break) — it never clicked "view more comments",
// never scrolled, never retried. On the mobile-web variant (iPhone Safari UA)
// comments frequently render below the fold or behind a "View comments"
// expander, so EVERY post extracted 0 and tripped the comments-runner
// FB_SESSION_OR_SELECTOR_FAILURE refuse-to-save guard.
//
// These tests drive _fetchCommentsForPost with a stubbed Playwright page
// (same style as tests/tiktok-comments-pagination.test.js) and assert:
//   (a) an empty first pass no longer aborts the post — a second pass that
//       finds comments still collects them;
//   (b) the loop still terminates after the empty-extraction retry budget
//       when extraction stays 0 forever.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Stub facebook-browser before requiring facebook-comments (matches the
// pattern in facebook-comments-handle.test.js — keeps Playwright out of the
// test process).
const stubPath = path.resolve(__dirname, '..', 'electron', 'facebook-browser.js');
require.cache[stubPath] = {
  id: stubPath,
  filename: stubPath,
  loaded: true,
  exports: { createContext: async () => { throw new Error('__TEST_STUB__'); } },
};

const { __test } = require('../src/scrapers/facebook-comments');

const FAST = { initialWaitMs: 0, scrollDelayMs: 0 };
const POST_URL = 'https://www.facebook.com/artist/posts/pfbidTESTPOST';

/**
 * Build a fake Playwright page for _fetchCommentsForPost.
 *
 * Evaluate-call dispatch:
 *  - args === LOAD_MORE_COMMENT_PATTERNS  → the load-more click probe
 *  - args === COMMENTS_EXPANDER_PATTERNS  → the collapsed-section expander
 *  - no args, first call                  → the overlay-strip cleanup
 *  - no args, subsequent calls            → extraction passes (shift from queue;
 *                                           once exhausted, keep returning the
 *                                           last scripted result)
 */
function makeFakePage({ extractionQueue, loadMore = false, expand = false }) {
  const calls = { goto: 0, overlay: 0, extraction: 0, loadMore: 0, expand: 0 };
  const queue = [...extractionQueue];
  let last = { comments: [], root: 'document' };

  const page = {
    calls,
    goto: async () => { calls.goto++; },
    evaluate: async (_fn, args) => {
      if (args === __test.LOAD_MORE_COMMENT_PATTERNS) {
        calls.loadMore++;
        return typeof loadMore === 'function' ? loadMore(calls) : loadMore;
      }
      if (args === __test.COMMENTS_EXPANDER_PATTERNS) {
        calls.expand++;
        return typeof expand === 'function' ? expand(calls) : expand;
      }
      // No-arg evaluates: overlay strip first, then extraction passes.
      if (calls.overlay === 0) {
        calls.overlay++;
        return undefined;
      }
      calls.extraction++;
      if (queue.length > 0) last = queue.shift();
      return last;
    },
  };
  return page;
}

test('(a) empty first pass no longer aborts — comments found on pass 2 are collected', async () => {
  const pass2Comments = [
    { user: 'Jane Doe', text: 'Great song, on repeat all week!', likes: 2, date: '2 hours ago' },
    { user: 'John Fan', text: 'Love this one', likes: 0, date: '' },
  ];
  const page = makeFakePage({
    extractionQueue: [
      { comments: [], root: 'document' },                          // pass 1: below the fold → 0
      { comments: pass2Comments, root: 'aria-comments-region' },   // pass 2: comments rendered
      { comments: pass2Comments, root: 'aria-comments-region' },   // pass 3: no growth → stop
    ],
    loadMore: true,
  });

  const result = await __test._fetchCommentsForPost(page, POST_URL, null, FAST);

  assert.equal(result.length, 2, 'both pass-2 comments must be collected');
  assert.equal(result[0].user, 'Jane Doe');
  assert.equal(result[1].text, 'Love this one');

  // Ids stay post-scoped and content-derived (DEEP-007/ST-12 invariant
  // survives the loop rework).
  const h = __test._postHash(POST_URL);
  assert.equal(result[0].id, __test._deriveCommentId(h, 'Jane Doe', 'Great song, on repeat all week!'));
  assert.equal(result[1].id, __test._deriveCommentId(h, 'John Fan', 'Love this one'));

  // The old code broke before ever probing load-more; the fix must probe it.
  assert.ok(page.calls.loadMore >= 1, 'load-more must be attempted after an empty first pass');
  assert.equal(page.calls.extraction, 3, 'pass1 empty, pass2 finds, pass3 confirms no growth');
});

test('(a2) collapsed section: load-more misses, expander is tried before retrying', async () => {
  const page = makeFakePage({
    extractionQueue: [
      { comments: [], root: 'article-parent' },  // pass 1: collapsed
      { comments: [{ user: 'Ana', text: 'brilliant track', likes: 1, date: '' }], root: 'aria-comments-region' },
      { comments: [{ user: 'Ana', text: 'brilliant track', likes: 1, date: '' }], root: 'aria-comments-region' },
    ],
    loadMore: false,   // no "view more comments" button exists yet
    expand: true,      // but the "View comments" expander does
  });

  const result = await __test._fetchCommentsForPost(page, POST_URL, null, FAST);

  assert.equal(result.length, 1);
  assert.equal(result[0].user, 'Ana');
  assert.ok(page.calls.expand >= 1, 'expander must be tried when load-more finds nothing and 0 comments so far');
});

test('(b) loop terminates after the retry budget when extraction stays 0', async () => {
  const page = makeFakePage({
    extractionQueue: [{ comments: [], root: 'document' }],
    loadMore: true, // worst case: load-more always claims success, extraction never yields
  });

  const result = await __test._fetchCommentsForPost(page, POST_URL, null, FAST);

  assert.deepEqual(result, [], 'no comments fabricated');
  assert.equal(
    page.calls.extraction,
    1 + __test.EMPTY_EXTRACTION_MAX_ATTEMPTS,
    'exactly first pass + retry budget extraction passes, then stop'
  );
});

test('(b2) loop terminates when neither load-more nor expander find anything', async () => {
  const page = makeFakePage({
    extractionQueue: [{ comments: [], root: 'document' }],
    loadMore: false,
    expand: false, // expander falls back to a scroll nudge and returns false
  });

  const result = await __test._fetchCommentsForPost(page, POST_URL, null, FAST);

  assert.deepEqual(result, []);
  assert.equal(page.calls.extraction, 1 + __test.EMPTY_EXTRACTION_MAX_ATTEMPTS);
  assert.ok(page.calls.expand >= 1, 'expander path must be exercised while empty');
});

test('retry budget is bounded (guards against accidental loosening)', () => {
  assert.ok(__test.EMPTY_EXTRACTION_MAX_ATTEMPTS >= 2, 'must allow at least 2 retries on empty first pass');
  assert.ok(__test.EMPTY_EXTRACTION_MAX_ATTEMPTS <= 5, 'must stay bounded');
  assert.ok(__test.MAX_SCROLL_ATTEMPTS <= 10);
});

test('cancellation semantics intact: pre-aborted signal rejects with CANCELLED', async () => {
  const ac = new AbortController();
  ac.abort();
  const page = makeFakePage({ extractionQueue: [{ comments: [], root: 'document' }] });
  await assert.rejects(
    () => __test._fetchCommentsForPost(page, POST_URL, ac.signal, FAST),
    (err) => err && err.code === 'CANCELLED'
  );
});

test('growth-stop semantics preserved: once comments exist, a no-growth pass ends the loop', async () => {
  const c = [{ user: 'Bo', text: 'first!', likes: 0, date: '' }];
  const page = makeFakePage({
    extractionQueue: [
      { comments: c, root: 'aria-comments-region' }, // pass 1 finds comments
      { comments: c, root: 'aria-comments-region' }, // pass 2: no growth → break
    ],
    loadMore: true,
  });

  const result = await __test._fetchCommentsForPost(page, POST_URL, null, FAST);
  assert.equal(result.length, 1);
  assert.equal(page.calls.extraction, 2, 'must stop right after the first no-growth pass');
});
