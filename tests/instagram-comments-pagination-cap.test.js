'use strict';

// Area (c): pagination cap + pins audit fix [3].
//
// Exercises the REAL _fetchAllComments() in src/scrapers/instagram-comments.js
// against a fake Playwright page whose .evaluate is fully controlled. The unit
// under test is the real function — only its external dep (page.evaluate) is
// stubbed, never the function itself.
//
// Coverage:
//  1. A page that ALWAYS returns the same non-null next_min_id with
//     has_more_headload_comments:true and an EMPTY comments array TERMINATES
//     (resolves) — the stale-cursor break / MAX_PAGES guard stop it; no hang.
//  2. evaluate is not called more than the MAX_PAGES ceiling (counter on the
//     fake page, asserted <= 51).
//  3. Normal case: a fake page returning a couple of real comment pages then
//     has_more:false returns all of those comments.

const test = require('node:test');
const assert = require('node:assert/strict');

const { __test } = require('../src/scrapers/instagram-comments');
const { _fetchAllComments, MAX_COMMENTS_PER_POST } = __test;

// A plausible IG shortcode — shortcodeToMediaId() is called on it internally
// and must base64-decode cleanly (alphanumeric / - / _ only).
const SHORTCODE = 'CgYQ8A0';

// Build a fake page. evaluateImpl receives (fn, args) where args.cur is the
// cursor the real code threads through. We expose a call counter so tests can
// assert the loop is bounded.
function makeFakePage(evaluateImpl) {
  const page = {
    evaluateCalls: 0,
    cursors: [],
    evaluate: async (fn, args) => {
      page.evaluateCalls += 1;
      page.cursors.push(args ? args.cur : undefined);
      return evaluateImpl(args, page.evaluateCalls);
    },
  };
  return page;
}

test('terminates on a stable non-null cursor with empty comments (no hang)', async () => {
  // ALWAYS returns the same stable cursor, has_more_headload_comments:true,
  // and an empty comments array. Without the stale-cursor / MAX_PAGES guards
  // this would spin forever.
  const STABLE_CURSOR = 'STABLE_MIN_ID_18000000000000000';
  const fakePage = makeFakePage(() => ({
    comments: [],
    next_min_id: STABLE_CURSOR,
    has_more_comments: false,
    has_more_headload_comments: true,
  }));

  const result = await _fetchAllComments(fakePage, SHORTCODE);

  // It RESOLVED (the test reaching this line proves it did not hang).
  assert.ok(result && typeof result === 'object', 'expected a resolved result object');
  assert.deepEqual(result.comments, [], 'no real comments were ever returned');
  assert.equal(result.error, null, 'a clean termination reports no error');
  // First evaluate is called with a null cursor (page 1), then the stable
  // cursor is threaded back in.
  assert.equal(fakePage.cursors[0], null, 'first page is fetched with a null cursor');
});

test('does not loop past the MAX_PAGES ceiling on a stuck cursor (bounded evaluate calls)', async () => {
  const STABLE_CURSOR = 'STABLE_MIN_ID_18000000000000000';
  const fakePage = makeFakePage(() => ({
    comments: [],
    next_min_id: STABLE_CURSOR,
    has_more_comments: false,
    has_more_headload_comments: true,
  }));

  await _fetchAllComments(fakePage, SHORTCODE);

  // The MAX_PAGES ceiling is 50; the stale-cursor break additionally stops a
  // stuck cursor early. Either way the loop is firmly bounded.
  assert.ok(
    fakePage.evaluateCalls >= 1,
    'should fetch at least one page'
  );
  assert.ok(
    fakePage.evaluateCalls <= 51,
    `evaluate must stay under the MAX_PAGES ceiling, got ${fakePage.evaluateCalls}`
  );
});

test('normal case: returns all comments from a couple of real pages then stops on has_more:false', async () => {
  const PAGE_1 = [
    { pk: '111', user: { username: 'alice' }, text: 'first', comment_like_count: 3, created_at: 1700000000, child_comment_count: 1 },
    { pk: '112', user: { username: 'bob' }, text: 'second', comment_like_count: 0, created_at: 1700000100, child_comment_count: 0 },
  ];
  const PAGE_2 = [
    { pk: '113', user: { username: 'carol' }, text: 'third', comment_like_count: 9, created_at: 1700000200, child_comment_count: 0 },
  ];

  const fakePage = makeFakePage((args, callNo) => {
    if (callNo === 1) {
      return {
        comments: PAGE_1,
        next_min_id: 'CURSOR_PAGE_2',
        has_more_comments: true,
        has_more_headload_comments: true,
      };
    }
    // Second (final) page: no more pages.
    return {
      comments: PAGE_2,
      next_min_id: null,
      has_more_comments: false,
      has_more_headload_comments: false,
    };
  });

  const result = await _fetchAllComments(fakePage, SHORTCODE);

  assert.equal(result.error, null);
  assert.equal(fakePage.evaluateCalls, 2, 'exactly two pages were fetched');
  assert.equal(result.comments.length, 3, 'all comments across both pages are returned');

  // Comments are normalized into the scraper's shape.
  assert.deepEqual(
    result.comments.map((c) => c.id),
    ['111', '112', '113']
  );
  assert.deepEqual(
    result.comments.map((c) => c.user),
    ['alice', 'bob', 'carol']
  );
  assert.equal(result.comments[0].text, 'first');
  assert.equal(result.comments[0].likes, 3);
  assert.equal(result.comments[0].replies, 1);
  // created_at (seconds) is converted to an ISO timestamp.
  assert.equal(result.comments[0].date, new Date(1700000000 * 1000).toISOString());

  // The second-page fetch threaded the page-1 cursor back in.
  assert.equal(fakePage.cursors[0], null);
  assert.equal(fakePage.cursors[1], 'CURSOR_PAGE_2');

  // Sanity: the cap is well above what this normal case returned.
  assert.ok(result.comments.length < MAX_COMMENTS_PER_POST);
});
