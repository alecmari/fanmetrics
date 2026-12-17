'use strict';

// Verifies the retry loop and throttle-classification behaviour added to
// tiktok-profile.js (scrapeProfile). Two scenarios:
//
//   1. Recovers on retry: first attempt returns no data from any layer;
//      second attempt returns valid rehydration data → resolves with profile.
//
//   2. Throttle classification: both attempts return no data and no captcha →
//      throws Error with code === 'TIKTOK_THROTTLED_OR_CHALLENGED'.
//
// No network access. Artifact capture (captureFailureArtifact) is guarded in
// the source with try/catch so a stub page that throws on screenshot is fine.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

const { scrapeProfile } = require('../src/scrapers/tiktok-profile');

// ---------------------------------------------------------------------------
// Fake page builder
// ---------------------------------------------------------------------------

/**
 * Build a minimal stub page whose `evaluate` call count controls which layer
 * returns data.
 *
 * extractRehydrationData  → page.evaluate (call 1 per attempt)
 * extractSigiState        → page.evaluate (call 2 per attempt)
 * browserFetch (API)      → page.evaluate (call 3 per attempt) — throws → null
 * page.$                  → captcha check — returns null (no captcha)
 *
 * `evaluateResponses` is a flat array of return values consumed in order per
 * page.evaluate call. Pass `null` to simulate "no data" from that layer.
 * Pass a valid userInfo-shaped object to simulate a successful rehydration hit.
 *
 * Because browserFetch wraps page.evaluate and checks for `_error`, we make
 * the API-layer evaluate return `{ _error: 'fetch_failed', _message: 'stub' }`
 * so it throws (and _fetchUserDetail catches it and returns null). This matches
 * real degraded-page behaviour where the API returns an error body.
 */
function makeFakePage(evaluateResponses) {
  let callIdx = 0;
  return {
    goto: async () => {},
    waitForTimeout: async () => {},
    url: () => 'https://www.tiktok.com/@testuser',
    screenshot: async () => Buffer.alloc(0),
    content: async () => '<html></html>',
    evaluate: async () => {
      const response = evaluateResponses[callIdx] !== undefined
        ? evaluateResponses[callIdx]
        : null;
      callIdx += 1;
      return response;
    },
    $: async () => null, // no captcha element found
    _callCount: () => callIdx,
  };
}

/**
 * Build a rehydration data object that scrapeProfile will successfully extract
 * from via _extractFromRehydration → _parseUserInfo.
 */
function makeValidRehydration(username) {
  return {
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': {
        userInfo: {
          user: {
            secUid: 'sec-uid-123',
            id: 'user-id-456',
            uniqueId: username,
          },
          stats: {
            followerCount: 12345,
            followingCount: 100,
            videoCount: 50,
          },
          statsV2: {
            followerCount: '12345',
          },
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Test 1: Recovers on retry
// ---------------------------------------------------------------------------

test('scrapeProfile recovers on the second attempt when rehydration succeeds', async () => {
  const username = 'testuser';

  // Attempt 1: all 3 layers return null/error
  //   evaluate[0] → null   (rehydration: no __UNIVERSAL_DATA_FOR_REHYDRATION__ el)
  //   evaluate[1] → null   (SIGI_STATE: no element)
  //   evaluate[2] → { _error: 'fetch_failed', ... } (API: fetch error → _fetchUserDetail returns null)
  //
  // Attempt 2 (retry): rehydration succeeds
  //   evaluate[3] → valid rehydration object
  //   (layers 2 & 3 never reached — we return early)

  const evaluateResponses = [
    null,                                               // attempt 1: rehydration → null
    null,                                               // attempt 1: SIGI_STATE → null
    { _error: 'fetch_failed', _message: 'stub' },      // attempt 1: API fetch → throws → null
    makeValidRehydration(username),                     // attempt 2: rehydration → success
  ];

  const page = makeFakePage(evaluateResponses);

  // Count goto calls to verify two navigations occurred
  let gotoCount = 0;
  const originalGoto = page.goto;
  page.goto = async (...args) => { gotoCount++; return originalGoto(...args); };

  const result = await scrapeProfile(page, username, null, null);

  // Should resolve with profile data — not throw
  assert.ok(result, 'expected a profile result (no throw)');
  assert.ok(!result.error, `expected no error object; got: ${JSON.stringify(result.error)}`);
  assert.equal(result.secUid, 'sec-uid-123', 'secUid should match the rehydration data');
  assert.equal(result.followers, 12345, 'followers should be extracted from statsV2');
  assert.equal(result.followers_source, 'exact', 'sub-thousand precision → exact');

  // Two navigations: one per attempt
  assert.equal(gotoCount, 2, `expected 2 goto calls (one per attempt); got ${gotoCount}`);
});

// ---------------------------------------------------------------------------
// Test 2: Both attempts fail → TIKTOK_THROTTLED_OR_CHALLENGED
// ---------------------------------------------------------------------------

test('scrapeProfile throws TIKTOK_THROTTLED_OR_CHALLENGED when both attempts fail', async () => {
  const username = 'testuser';

  // Both attempts: all 3 extraction layers return null/error, no captcha.
  // We need 6 evaluate calls (3 per attempt × 2 attempts).
  const API_ERR = { _error: 'fetch_failed', _message: 'stub' };
  const evaluateResponses = [
    null,     // attempt 1: rehydration
    null,     // attempt 1: SIGI_STATE
    API_ERR,  // attempt 1: API fetch
    null,     // attempt 2: rehydration
    null,     // attempt 2: SIGI_STATE
    API_ERR,  // attempt 2: API fetch
  ];

  // Use a real tmpdir so the artifact capture code path runs and we can assert
  // it doesn't crash (it's best-effort — screenshot/content will work on the stub).
  const tmpUserDataPath = os.tmpdir();

  const page = makeFakePage(evaluateResponses);

  let caught;
  try {
    await scrapeProfile(page, username, null, tmpUserDataPath);
  } catch (e) {
    caught = e;
  }

  assert.ok(caught, 'expected scrapeProfile to throw when both attempts fail');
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
  // Should not be the old generic "private/suspended" message on its own
  assert.ok(
    typeof caught.userMessage === 'string' && caught.userMessage.length > 0,
    'error must carry a userMessage'
  );
  assert.match(
    caught.userMessage,
    /throttl|rate.?limit|blocked/i,
    'userMessage should reference throttling/blocking'
  );
  // The error message should still include the original diagnostic detail
  assert.match(
    caught.message,
    /could not extract profile data|throttle|challenge/i,
    'error message should reference profile extraction failure'
  );
});

// ---------------------------------------------------------------------------
// Test 3: Captcha detected — returns captcha error immediately, no retry
// ---------------------------------------------------------------------------

test('scrapeProfile returns captcha error immediately without retrying', async () => {
  const username = 'testuser';

  // All extraction layers return null, but page.$ finds a captcha element
  const evaluateResponses = [
    null, // rehydration
    null, // SIGI_STATE
    { _error: 'fetch_failed', _message: 'stub' }, // API fetch
  ];

  const page = makeFakePage(evaluateResponses);

  // Override $ to return a truthy captcha element
  page.$ = async (selector) => {
    if (/captcha/i.test(selector)) return { nodeType: 1 }; // truthy stub element
    return null;
  };

  let gotoCount = 0;
  const originalGoto = page.goto;
  page.goto = async (...args) => { gotoCount++; return originalGoto(...args); };

  const result = await scrapeProfile(page, username, null, null);

  // Should return the captcha error object (not throw)
  assert.ok(result, 'expected a result (not a throw)');
  assert.ok(result.error, 'expected result.error to be set for captcha');
  assert.equal(result.error.code, 'TIKTOK_CAPTCHA_REQUIRED', 'should be TIKTOK_CAPTCHA_REQUIRED');

  // Only ONE navigation — captcha stops the retry loop immediately
  assert.equal(gotoCount, 1, `expected only 1 goto call when captcha detected; got ${gotoCount}`);
});
