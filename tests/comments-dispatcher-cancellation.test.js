'use strict';

// Verifies cancellation behavior through the IG/TT dispatchers:
//
//   1. Pre-aborted signal: dispatcher rejects with CANCELLED before fetching.
//   2. Late abort during in-flight fetch: workers propagate CANCELLED and the
//      TT finally block closes every extra worker page (no leaks).
//
// Fetch stubs use signal-aware promises so an external abort actually
// terminates the simulated in-flight request (real Playwright pages do not
// honor AbortSignal, but the worker fetch should still observe the abort
// either through the signal it receives, or by the next loop iteration).

const test = require('node:test');
const assert = require('node:assert/strict');

const ig = require('../src/scrapers/instagram-comments').__test;
const tt = require('../src/scrapers/tiktok-comments').__test;

function abortablePending(signal) {
  return new Promise((_resolve, reject) => {
    if (signal && signal.aborted) {
      return reject(Object.assign(new Error('aborted'), { code: 'CANCELLED' }));
    }
    if (signal) {
      signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { code: 'CANCELLED' }));
      }, { once: true });
    }
  });
}

// ────────────────────────────────────────────────────────────────────
// Pre-aborted signal
// ────────────────────────────────────────────────────────────────────

test('IG: pre-aborted signal rejects with CANCELLED before any fetch', async () => {
  const fetchCalls = [];
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    ig._scrapeCommentsInner(
      { cookies: async () => [{ name: 'sessionid', value: 'x' }] },
      { url: () => 'https://www.instagram.com/test/' },
      'tester', 5, () => {},
      [{ shortcode: 'a1', commentCount: 5, likes: 1 }],
      ac.signal, null,
      {
        _fetchAllComments: async (_p, sc) => { fetchCalls.push(sc); return { comments: [], error: null }; },
        _ensureInstagramOrigin: async () => {},
        _delay: async () => {},
      },
    ),
    (err) => err && err.code === 'CANCELLED',
  );
  assert.equal(fetchCalls.length, 0, 'no fetch should be issued under a pre-aborted signal');
});

test('TT: pre-aborted signal rejects with CANCELLED before any fetch', async () => {
  const fetchCalls = [];
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    tt._scrapeCommentsInner(
      { newPage: async () => ({ close: async () => {} }) },
      { close: async () => {} },
      'tester', 5, () => {},
      [{ id: 'v1', comments: 5, likes: 1 }],
      ac.signal, null,
      {
        _fetchCommentsForVideo: async (_p, vid) => { fetchCalls.push(vid); return { comments: [], error: null, structural: false }; },
        _preflightSession: async () => {},
      },
    ),
    (err) => err && err.code === 'CANCELLED',
  );
  assert.equal(fetchCalls.length, 0);
});

// ────────────────────────────────────────────────────────────────────
// Late abort during fetch — verifies the TT finally block closes pages
// ────────────────────────────────────────────────────────────────────

test('TT: abort mid-fetch propagates CANCELLED and closes every extra worker page', async () => {
  const closed = [];
  const newPaged = [];
  const mainPage = { label: 'main', close: async () => { closed.push('main'); } };
  const fakeContext = {
    newPage: async () => {
      const label = `worker-${newPaged.length + 1}`;
      newPaged.push(label);
      return { label, close: async () => { closed.push(label); } };
    },
  };

  // Fewer posts than concurrency would clamp worker pages, so use ≥3 posts.
  const posts = Array.from({ length: 5 }, (_, i) => ({ id: `v${i}`, comments: 3, likes: 1 }));

  const ac = new AbortController();
  // Stub fetch: never resolves on its own; only rejects on abort.
  const inFlight = tt._scrapeCommentsInner(
    fakeContext, mainPage, 'tester', posts.length, () => {},
    posts, ac.signal, null,
    {
      _fetchCommentsForVideo: (_p, _vid, _url, signal) => abortablePending(signal),
      _preflightSession: async () => {},
    },
  );

  // Yield long enough for the dispatcher to create worker pages and call fetch.
  await new Promise(r => setTimeout(r, 50));
  assert.ok(newPaged.length >= 1, 'extra worker pages must be created before abort');

  ac.abort();
  await assert.rejects(inFlight, (err) => err && err.code === 'CANCELLED');

  // Finally block must have closed each worker page from newPaged.
  for (const label of newPaged) {
    assert.ok(closed.includes(label), `worker page ${label} should have been closed`);
  }
  // The main page is NOT in workerPages.slice(1), so it should NOT be closed here.
  assert.ok(!closed.includes('main'), 'main page is closed by the scrapeComments wrapper, not the inner');
});

test('IG: abort mid-fetch propagates CANCELLED', async () => {
  const ac = new AbortController();
  const posts = Array.from({ length: 5 }, (_, i) => ({ shortcode: `a${i}`, commentCount: 5, likes: 1 }));
  const inFlight = ig._scrapeCommentsInner(
    { cookies: async () => [{ name: 'sessionid', value: 'x' }] },
    { url: () => 'https://www.instagram.com/test/' },
    'tester', posts.length, () => {},
    posts, ac.signal, null,
    {
      _fetchAllComments: (_p, _sc) => abortablePending(ac.signal),
      _ensureInstagramOrigin: async () => {},
      _delay: async () => {},
    },
  );
  await new Promise(r => setTimeout(r, 50));
  ac.abort();
  await assert.rejects(inFlight, (err) => err && err.code === 'CANCELLED');
});
