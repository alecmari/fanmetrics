'use strict';

// Area (c) cancellation + pins audit fix [4].
//
// Verifies the cancellation-propagation guard inside
// src/scrapers/tiktok-posts.js → __test._paginatePosts.
//
// When a cancel arrives mid-pagination, the underlying transport (browserFetch
// / delay) rejects with a CANCELLED-coded error:
//   Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' })
//
// The fix: _paginatePosts must RE-THROW that CANCELLED error instead of
// swallowing it into the generic catch → clean `break` → return-the-posts path.
// A clean break would let scrapePosts run one extra finalize pass on a scrape
// the user already cancelled.
//
// CONTROL: a transient error (ECONNRESET) must NOT propagate as CANCELLED — the
// loop retries once then returns the posts gathered so far. This proves the
// guard is specific to cancellation, not "any error during pagination".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ─── Stub external dep: tiktok-client ────────────────────────────────────────
// _paginatePosts depends on browserFetch + delay (destructured from
// tiktok-client at load time). We keep browserFetch's REAL behavior by routing
// it straight through page.evaluate — the same single awaited browser step the
// real transport performs — so the fake page's throw is the thing under test.
// delay is neutralized to be instant, but still honors the real cancellation
// contract (reject CANCELLED when the signal is already aborted) so we never add
// wall-clock waits to the retry path.
const clientPath = require.resolve('../src/scrapers/tiktok-client');
const realClient = require('../src/scrapers/tiktok-client');

require.cache[clientPath] = {
  id: clientPath,
  filename: clientPath,
  loaded: true,
  exports: {
    ...realClient,
    // Real transport: run the request inside the page, propagate any throw.
    browserFetch: async (page, url) => page.evaluate(async () => ({}), { url }),
    // Instant delay; preserves the "already aborted → CANCELLED" reject contract.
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
  } catch (_) {}
});

function makeCancelledError() {
  return Object.assign(new Error('Scrape cancelled'), { code: 'CANCELLED' });
}

// A fake Playwright page whose only awaited step (page.evaluate, reached via
// browserFetch) throws `err` on the Nth call. throwOn=1 → first pagination step.
function makeThrowingPage(err, { throwOn = 1 } = {}) {
  let calls = 0;
  return {
    evaluate: async () => {
      calls += 1;
      if (calls >= throwOn) throw err;
      // Before the throw point, behave like a successful empty page so the loop
      // would otherwise terminate cleanly (used only when throwOn > 1).
      return { statusCode: 0, itemList: [], hasMore: false, cursor: 0 };
    },
    callCount: () => calls,
  };
}

// _paginatePosts(page, username, secUid, maxPosts, alreadyHave, startCursor, signal)
const ARGS = {
  username: 'targetuser',
  secUid: 'SEC_UID_ABC',
  maxPosts: 20,
  alreadyHave: 0,
  startCursor: 0,
  signal: null,
};

function callPaginate(page, overrides = {}) {
  const a = { ...ARGS, ...overrides };
  return _paginatePosts(page, a.username, a.secUid, a.maxPosts, a.alreadyHave, a.startCursor, a.signal);
}

// ─── THE FIX: CANCELLED propagates ───────────────────────────────────────────

test('_paginatePosts re-throws a CANCELLED error from the first pagination step', async () => {
  const page = makeThrowingPage(makeCancelledError(), { throwOn: 1 });

  await assert.rejects(
    () => callPaginate(page),
    (err) => {
      assert.equal(err.code, 'CANCELLED', 'must surface the CANCELLED code, not swallow it');
      assert.match(err.message, /Scrape cancelled/);
      return true;
    },
  );

  // It must reject on the very first step — no retry, no extra iterations.
  assert.equal(page.callCount(), 1, 'CANCELLED must short-circuit immediately (no retry-once)');
});

test('_paginatePosts propagates CANCELLED even when the abort lands on a later iteration', async () => {
  // First step succeeds (returns more posts + hasMore), then the delay/fetch on
  // the next iteration is cancelled. The CANCELLED must still propagate.
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          statusCode: 0,
          hasMore: true,
          cursor: 5,
          itemList: [{ id: '1001', desc: 'a', author: { uniqueId: 'targetuser' }, stats: { diggCount: 1 } }],
        };
      }
      throw makeCancelledError();
    },
  };

  await assert.rejects(
    () => callPaginate(page, { maxPosts: 50 }),
    (err) => err.code === 'CANCELLED',
  );
  assert.equal(calls, 2, 'should reach the second iteration before the cancel propagates');
});

test('_paginatePosts surfaces CANCELLED via an already-aborted signal during the pagination delay', async () => {
  // First step returns posts + hasMore so the loop reaches the inter-page
  // delay(); the pre-aborted signal makes the stubbed delay reject CANCELLED.
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      return {
        statusCode: 0,
        hasMore: true,
        cursor: 10 + calls,
        itemList: [{ id: `200${calls}`, desc: 'x', author: { uniqueId: 'targetuser' }, stats: { diggCount: 1 } }],
      };
    },
  };

  await assert.rejects(
    () => callPaginate(page, { maxPosts: 50, signal: controller.signal }),
    (err) => err.code === 'CANCELLED',
  );
});

// ─── THE CONTROL: transient error does NOT become CANCELLED ───────────────────

test('CONTROL: a transient ECONNRESET does NOT throw — it returns gathered posts instead', async () => {
  const page = makeThrowingPage(new Error('ECONNRESET'), { throwOn: 1 });

  // Must NOT reject. The guard is specific to CANCELLED, so a transient error
  // falls through to the retry/break path and returns posts ([]) instead of
  // propagating. (The retry re-issues the fetch on the same cursor — the
  // stale-cursor guard only trips after a SUCCESSFUL fetch — so evaluate runs
  // twice, fails twice, then breaks. The load-bearing assertion here is
  // "no throw, returns array".)
  const result = await callPaginate(page);

  assert.ok(Array.isArray(result), 'transient failure must resolve to an array, not throw');
  assert.equal(result.length, 0, 'no posts were gathered before the transient failure');
});

test('CONTROL: a non-transient generic error also does NOT throw CANCELLED (breaks cleanly)', async () => {
  const page = makeThrowingPage(new Error('totally unexpected parser blowup'), { throwOn: 1 });

  const result = await callPaginate(page);

  assert.ok(Array.isArray(result));
  assert.equal(result.length, 0);
  // Non-transient, non-CANCELLED → break on the first failure, no retry.
  assert.equal(page.callCount(), 1, 'non-transient generic error breaks immediately (no retry)');
});

test('CONTROL: a transient error on a LATER page keeps the already-gathered posts (no CANCELLED, no throw)', async () => {
  // Page 1 succeeds and advances the cursor; page 2 throws a transient error.
  // The transient path must NOT propagate — the loop ends and returns the posts
  // gathered from page 1. (Contrast with the CANCELLED case, which DOES throw.)
  let calls = 0;
  const page = {
    evaluate: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          statusCode: 0,
          hasMore: true,
          cursor: 30,
          itemList: [
            { id: '3001', desc: 'first page', author: { uniqueId: 'targetuser' }, stats: { diggCount: 9 } },
          ],
        };
      }
      throw new Error('ETIMEDOUT');
    },
  };

  const result = await callPaginate(page, { maxPosts: 50 });

  assert.ok(Array.isArray(result), 'transient failure on a later page must not throw');
  assert.deepEqual(result.map((p) => p.id), ['3001'], 'posts from the successful page are preserved');
});
