'use strict';

// Stale-cursor guard vs. transient retry — regression for the live abort at
// 19/20 posts (TIKTOK_PARTIAL_POST_COLLECTION).
//
// Observed sequence before the fix in src/scrapers/tiktok-posts.js
// → __test._paginatePosts:
//   transient empty_body → "retrying once" → continue → top-of-loop
//   stale-cursor guard fires immediately (prevCursor was updated
//   UNCONDITIONALLY before the failed fetch, so the retry's re-issued cursor
//   already equals it) → pagination aborts → partial collection.
//
// The fix: prevCursor is only advanced after a SUCCESSFUL fetch. So:
//   - a retry re-issuing the SAME cursor after a transient failure must be
//     allowed to proceed and complete pagination; and
//   - a cursor that TikTok successfully returns twice in a row (genuinely
//     stuck) must STILL abort the loop.
//
// Stub conventions follow tests/tiktok-posts-cancel-propagation.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');

// ─── Stub external dep: tiktok-client ────────────────────────────────────────
// browserFetch keeps its real single-awaited-browser-step shape by routing
// through page.evaluate; delay is instant but preserves the "already aborted →
// CANCELLED" reject contract.
const clientPath = require.resolve('../src/scrapers/tiktok-client');
const realClient = require('../src/scrapers/tiktok-client');

require.cache[clientPath] = {
  id: clientPath,
  filename: clientPath,
  loaded: true,
  exports: {
    ...realClient,
    browserFetch: async (page, url) => page.evaluate(async () => ({}), { url }),
    delay: (_ms, signal) => {
      if (signal && signal.aborted) {
        return Promise.reject(Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' }));
      }
      return Promise.resolve();
    },
  },
};

// Load the REAL module under test AFTER the dep stub is in place.
const { __test } = require('../src/scrapers/tiktok-posts');
const { _paginatePosts } = __test;

// Restore the real tiktok-client cache entry so no other test inherits the stub.
process.on('exit', () => {
  try {
    require.cache[clientPath].exports = realClient;
  } catch (_) { /* cache already gone */ }
});

// _paginatePosts(page, username, secUid, maxPosts, alreadyHave, startCursor, signal)
const ARGS = {
  username: 'targetuser',
  secUid: 'SEC_UID_ABC',
  maxPosts: 50,
  alreadyHave: 0,
  startCursor: 0,
  signal: null,
};

function callPaginate(page, overrides = {}) {
  const a = { ...ARGS, ...overrides };
  return _paginatePosts(page, a.username, a.secUid, a.maxPosts, a.alreadyHave, a.startCursor, a.signal);
}

function item(id) {
  return { id, desc: `post ${id}`, author: { uniqueId: 'targetuser' }, stats: { diggCount: 1 } };
}

// ─── THE FIX: a transient failure + retry must NOT read as a stale cursor ────

test('transient empty_body then a NEW page: retry completes ALL pages (no stale-cursor abort)', async () => {
  // Call 1 (cursor=0): transient empty_body throw.
  // Call 2 (retry, cursor=0 re-issued): succeeds, advances cursor to 30.
  // Call 3 (cursor=30): succeeds, hasMore=false → clean finish.
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      if (calls === 1) throw new Error('empty_body');
      if (calls === 2) {
        return { statusCode: 0, hasMore: true, cursor: 30, itemList: [item('1001'), item('1002')] };
      }
      return { statusCode: 0, hasMore: false, cursor: 60, itemList: [item('1003')] };
    },
  };

  const result = await callPaginate(page);

  assert.equal(calls, 3, 'retry must re-issue the fetch, then continue to the next page');
  assert.deepEqual(
    result.map((p) => p.id),
    ['1001', '1002', '1003'],
    'pagination must complete all pages after the transient retry'
  );
});

test('transient failure mid-pagination (cursor already advanced) also survives the retry', async () => {
  // Page 1 succeeds (cursor 0 → 30), page 2 throws ECONNRESET once, retry of
  // page 2 succeeds and finishes. prevCursor=0 vs retried cursor=30 — but the
  // real regression risk is the guard state, so assert full completion.
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      if (calls === 1) return { statusCode: 0, hasMore: true, cursor: 30, itemList: [item('2001')] };
      if (calls === 2) throw new Error('ECONNRESET');
      return { statusCode: 0, hasMore: false, cursor: 60, itemList: [item('2002')] };
    },
  };

  const result = await callPaginate(page);

  assert.equal(calls, 3);
  assert.deepEqual(result.map((p) => p.id), ['2001', '2002']);
});

// ─── THE CONTROL: a genuinely stuck cursor must STILL abort ──────────────────

test('genuinely stuck cursor (same cursor returned twice SUCCESSFULLY) still aborts pagination', async () => {
  // Both successful pages return cursor=30 with hasMore=true. After the second
  // success, cursor === prevCursor → the stale-cursor guard must break the
  // loop instead of spinning until the iteration cap.
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      return { statusCode: 0, hasMore: true, cursor: 30, itemList: [item(`300${calls}`)] };
    },
  };

  const result = await callPaginate(page);

  assert.equal(calls, 2, 'stale-cursor guard must fire on the third iteration (after two successes on the same cursor)');
  assert.deepEqual(result.map((p) => p.id), ['3001', '3002'], 'posts gathered before the abort are kept');
});

test('stuck cursor reached via a transient retry still aborts (retry does not disable the guard)', async () => {
  // Call 1: transient failure. Calls 2 and 3: successes that both return
  // cursor=30. The guard must still detect the stuck cursor after the retry.
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      if (calls === 1) throw new Error('empty_body');
      return { statusCode: 0, hasMore: true, cursor: 30, itemList: [item(`400${calls}`)] };
    },
  };

  const result = await callPaginate(page);

  assert.equal(calls, 3, 'one retry + two successes on the same cursor, then abort');
  assert.deepEqual(result.map((p) => p.id), ['4002', '4003']);
});

// ─── Cap safety: retries must not create an unbounded loop ───────────────────

test('a second consecutive transient failure on the same cursor breaks (single retry only)', async () => {
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      throw new Error('empty_body');
    },
  };

  const result = await callPaginate(page);

  assert.equal(calls, 2, 'exactly one retry — the second transient failure must break, not loop');
  assert.ok(Array.isArray(result));
  assert.equal(result.length, 0);
});
