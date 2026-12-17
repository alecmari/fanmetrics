'use strict';

// Verifies the work-stealing dispatcher in instagram-comments and
// tiktok-comments. With concurrency 3 and one slow post (1000 ms) plus
// nineteen fast posts (50 ms each), batched scheduling would wait for the
// slow post on each batch boundary; work-stealing lets the two idle workers
// drain the fast posts while the slow one is still pending.
//
// Pure work-stealing wall-time floor: max(1000ms, total_fast_work / 2)
// = max(1000, 19*50/2) = 1000ms. Batched (3-at-a-time) would be ~1300ms+.
// Budget: 1300ms, generous enough for CI jitter but tighter than batched.

const test = require('node:test');
const assert = require('node:assert/strict');

const ig = require('../src/scrapers/instagram-comments').__test;
const tt = require('../src/scrapers/tiktok-comments').__test;

const SLOW_POST_MS = 1000;
const FAST_POST_MS = 50;
const TOTAL_POSTS = 20;
const WALL_TIME_BUDGET_MS = 1300;

function makePosts(idPrefix) {
  // One slow post followed by 19 fast ones — slow first so a non-stealing
  // dispatcher would dispatch it to one worker on first dispatch and then
  // sit idle on that worker for ~1s while the batch waits.
  return Array.from({ length: TOTAL_POSTS }, (_, i) => ({
    [idPrefix]: i === 0 ? 'slow' : `fast${i}`,
    likes: 5,
    commentCount: 3,
    comments: 3,
  }));
}

function makeFetchStub(callsArr, slowKey, idKey) {
  return async function fetchStub(arg1, arg2) {
    // IG signature: (page, shortcode). TT signature: (workerPage, videoId, ...).
    // The id is in arg2 for both.
    const id = arg2;
    callsArr.push(id);
    const delayMs = id === slowKey ? SLOW_POST_MS : FAST_POST_MS;
    await new Promise(r => setTimeout(r, delayMs));
    return { comments: [{ id: 'c', user: 'u', text: 't', likes: 0, date: '', replies: 0 }], error: null };
  };
}

test('IG dispatcher steals work across uneven post durations', async () => {
  const calls = [];
  const fakeContext = { cookies: async () => [{ name: 'sessionid', value: 'x' }] };
  const fakePage = { url: () => 'https://www.instagram.com/test/' };

  const start = Date.now();
  const result = await ig._scrapeCommentsInner(
    fakeContext,
    fakePage,
    'test',
    TOTAL_POSTS,
    () => {},
    makePosts('shortcode'),
    null,
    null,
    {
      _fetchAllComments: makeFetchStub(calls, 'slow', 'shortcode'),
      _ensureInstagramOrigin: async () => {},
      _delay: async () => {}, // skip the 200–500 ms post-fetch jitter
    },
  );
  const elapsed = Date.now() - start;

  assert.equal(result.posts.length, TOTAL_POSTS);
  assert.equal(calls.length, TOTAL_POSTS);
  // Work-stealing should keep the wall-time near the slow-post floor.
  assert.ok(elapsed <= WALL_TIME_BUDGET_MS,
    `IG fairness: expected wall-time <= ${WALL_TIME_BUDGET_MS}ms (work-stealing); got ${elapsed}ms`);
});

// TikTok: same pattern but the dispatcher allocates one workerPage per worker.
// Confirm fairness AND that the dispatcher actually used multiple worker pages.
test('TikTok dispatcher steals work across uneven post durations', async () => {
  const calls = [];
  const newPageCalls = [];
  const closeCalls = [];
  const makeMockPage = (label) => ({
    label,
    close: async () => { closeCalls.push(label); },
  });
  const fakeContext = {
    newPage: async () => {
      const label = `worker-${newPageCalls.length + 1}`;
      newPageCalls.push(label);
      return makeMockPage(label);
    },
  };
  const mainPage = makeMockPage('main');

  // TT cached-posts shape: { id, comments, likes, ... }
  const posts = Array.from({ length: TOTAL_POSTS }, (_, i) => ({
    id: i === 0 ? 'slow' : `fast${i}`,
    likes: 5,
    comments: 3,
  }));

  const start = Date.now();
  const result = await tt._scrapeCommentsInner(
    fakeContext,
    mainPage,
    'tester',
    TOTAL_POSTS,
    () => {},
    posts,
    null,
    null,
    {
      _fetchCommentsForVideo: async (workerPage, videoId) => {
        calls.push({ workerPage: workerPage.label, videoId });
        const delayMs = videoId === 'slow' ? SLOW_POST_MS : FAST_POST_MS;
        await new Promise(r => setTimeout(r, delayMs));
        return { comments: [{ id: 'c', user: 'u', text: 't', likes: 0, date: '', replies: 0 }], error: null, structural: false };
      },
      _preflightSession: async () => {},
    },
  );
  const elapsed = Date.now() - start;

  assert.equal(result.posts.length, TOTAL_POSTS);
  assert.equal(calls.length, TOTAL_POSTS);

  // Dispatcher should have created PER_POST_CONCURRENCY - 1 extra pages.
  assert.equal(newPageCalls.length, tt.PER_POST_CONCURRENCY - 1,
    `expected ${tt.PER_POST_CONCURRENCY - 1} extra worker pages, got ${newPageCalls.length}`);

  // All extra worker pages should be closed in the finally block.
  assert.equal(closeCalls.length, tt.PER_POST_CONCURRENCY - 1,
    'all extra worker pages must close after dispatch');

  // Work-stealing assertion.
  assert.ok(elapsed <= WALL_TIME_BUDGET_MS,
    `TT fairness: expected wall-time <= ${WALL_TIME_BUDGET_MS}ms; got ${elapsed}ms`);

  // Spot-check: the slow post should have run on one workerPage and the fast
  // posts spread across the others — i.e. multiple distinct workerPages used.
  const usedPages = new Set(calls.map(c => c.workerPage));
  assert.ok(usedPages.size >= 2,
    `expected fetches spread across workers; only ${usedPages.size} workerPage used`);
});
