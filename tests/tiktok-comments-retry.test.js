'use strict';

// Verifies the serial-retry and reclassification behaviour added for the
// Comments-tab-never-rendered throttle scenario (spec §2c, §2d).
//
// Two scenarios:
//   1. All-structural-failure on the first pass → serial retry (patient=true)
//      succeeds → run recovers: no throw, comments present.
//   2. All-structural-failure on BOTH the first pass AND the serial retry →
//      run throws with code === 'TIKTOK_THROTTLED_OR_CHALLENGED'
//      (NOT 'TIKTOK_AUTH_OR_SIGNING').
//
// No network access. artifact capture (captureFailureArtifact) is safe even
// with a null/stub page because its outer try/catch swallows all errors.

const test = require('node:test');
const assert = require('node:assert/strict');

const { __test } = require('../src/scrapers/tiktok-comments');

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

/**
 * Build a minimal post list: `n` posts that each have comments > 0
 * so they aren't skipped by the zero-commentCount guard.
 */
function makePosts(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `vid${i}`,
    comments: 3,
    likes: 5,
    url: `https://www.tiktok.com/@tester/video/vid${i}`,
  }));
}

/**
 * Build a stub _fetchCommentsForVideo that:
 *   - On the first pass (opts.patient falsy): always returns structural failure.
 *   - On the retry pass (opts.patient === true):  returns `patientResult` for
 *     every post. Pass { comments: [...], structural: false } to simulate
 *     recovery, or { comments: [], structural: true } to simulate retry failure.
 */
function makeFetchStub(patientResult) {
  const calls = [];
  const fn = async (_page, videoId, _url, _signal, opts = {}) => {
    calls.push({ videoId, patient: Boolean(opts.patient) });
    if (opts.patient) {
      return patientResult;
    }
    // First-pass: always structural failure (tab never rendered)
    return { comments: [], error: 'no comment API response after clicking Comments tab', structural: true };
  };
  fn.calls = calls;
  return fn;
}

/**
 * Minimal fake page stub. captureFailureArtifact checks for
 * `typeof page.screenshot === 'function'` — provide that so the best-effort
 * code path actually runs (and swallows its own errors gracefully).
 */
function makeFakePage() {
  return {
    screenshot: async () => Buffer.alloc(0),
    content: async () => '<html></html>',
    evaluate: async () => ({}),
    url: () => 'https://www.tiktok.com/@tester/video/vid0',
    mouse: { wheel: async () => {} },
    goto: async () => {},
    locator: () => ({
      first: () => ({
        waitFor: async () => { throw new Error('not visible'); },
        click: async () => { throw new Error('not visible'); },
      }),
    }),
    getByRole: () => ({
      first: () => ({
        waitFor: async () => { throw new Error('not visible'); },
        click: async () => { throw new Error('not visible'); },
      }),
    }),
    waitForResponse: async () => { throw new Error('no response'); },
  };
}

/**
 * Fake browser context: newPage returns a clone of the main page stub.
 */
function makeFakeContext(mainPage) {
  return {
    newPage: async () => ({
      ...mainPage,
      close: async () => {},
    }),
  };
}

// --------------------------------------------------------------------------
// Test 1: First pass all-structural, serial retry succeeds → recovery
// --------------------------------------------------------------------------

test('Serial retry recovers when patient pass returns comments', async () => {
  const RECOVERY_COMMENT = { id: 'c1', user: 'u', text: 'hello', likes: 0, date: '', replies: 0 };

  const fetchStub = makeFetchStub({
    comments: [RECOVERY_COMMENT],
    error: null,
    structural: false,
  });

  const mainPage = makeFakePage();
  const fakeContext = makeFakeContext(mainPage);
  const posts = makePosts(4); // > STRUCTURAL_FAILURE_THRESHOLD (3)

  const result = await __test._scrapeCommentsInner(
    fakeContext,
    mainPage,
    'tester',
    posts.length,
    () => {},
    posts,
    null,   // signal
    null,   // commentCache
    {
      _fetchCommentsForVideo: fetchStub,
      _preflightSession: async () => {},
    },
    null,   // userDataPath
  );

  // Run should not throw — it recovered.
  assert.ok(result, 'expected a result object (no throw)');
  assert.ok(result.posts, 'result must have posts array');

  // At least one post should have comments after recovery.
  const recovered = result.posts.filter(p => p.comments && p.comments.length > 0);
  assert.ok(recovered.length > 0, `expected recovered posts with comments; got ${recovered.length}`);

  // Verify that patient=true calls happened (the retry pass ran).
  const patientCalls = fetchStub.calls.filter(c => c.patient);
  assert.ok(patientCalls.length > 0, 'expected at least one patient=true fetch call in the retry pass');

  // Verify first-pass calls also happened (patient=false).
  const firstPassCalls = fetchStub.calls.filter(c => !c.patient);
  assert.ok(firstPassCalls.length > 0, 'expected first-pass (patient=false) fetch calls');
});

// --------------------------------------------------------------------------
// Test 2: Both passes fail structurally → throws TIKTOK_THROTTLED_OR_CHALLENGED
// --------------------------------------------------------------------------

test('Double-pass structural failure throws TIKTOK_THROTTLED_OR_CHALLENGED, not TIKTOK_AUTH_OR_SIGNING', async () => {
  const fetchStub = makeFetchStub({
    comments: [],
    error: 'no comment API response after clicking Comments tab',
    structural: true,
  });

  const mainPage = makeFakePage();
  const fakeContext = makeFakeContext(mainPage);
  const posts = makePosts(4); // > STRUCTURAL_FAILURE_THRESHOLD (3)

  let caught;
  try {
    await __test._scrapeCommentsInner(
      fakeContext,
      mainPage,
      'tester',
      posts.length,
      () => {},
      posts,
      null,   // signal
      null,   // commentCache
      {
        _fetchCommentsForVideo: fetchStub,
        _preflightSession: async () => {},
      },
      null,   // userDataPath — artifact capture will no-op (best-effort)
    );
  } catch (e) {
    caught = e;
  }

  assert.ok(caught, 'expected the run to throw when both passes fail');
  assert.equal(
    caught.code,
    'TIKTOK_THROTTLED_OR_CHALLENGED',
    `expected TIKTOK_THROTTLED_OR_CHALLENGED but got '${caught && caught.code}'`
  );
  assert.notEqual(
    caught.code,
    'TIKTOK_AUTH_OR_SIGNING',
    'must NOT be misclassified as auth/signing error'
  );
  assert.ok(
    typeof caught.userMessage === 'string' && caught.userMessage.length > 0,
    'error must carry a userMessage'
  );
  assert.match(
    caught.userMessage,
    /rate.?limit|throttl/i,
    'userMessage should reference rate-limiting or throttling'
  );

  // Both first-pass and patient-pass calls should have run.
  const patientCalls = fetchStub.calls.filter(c => c.patient);
  assert.ok(patientCalls.length > 0, 'serial retry pass (patient=true) must have run');
  const firstPassCalls = fetchStub.calls.filter(c => !c.patient);
  assert.ok(firstPassCalls.length > 0, 'first pass (patient=false) must have run');
});

// --------------------------------------------------------------------------
// Test 3: PER_POST_CONCURRENCY is now 2 (not 3)
// --------------------------------------------------------------------------

test('PER_POST_CONCURRENCY is 2', () => {
  assert.equal(
    __test.PER_POST_CONCURRENCY,
    2,
    `Expected PER_POST_CONCURRENCY === 2 but got ${__test.PER_POST_CONCURRENCY}`
  );
});
