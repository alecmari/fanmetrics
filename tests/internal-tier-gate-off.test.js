'use strict';

// WU-A0 — internal-tier gate OFF-state (TRACK-A §6, §8.1 #1; DECISIONS.md D2/D4).
//
// With the tier flag OFF (the default in every packaged/production path, and the
// default under `npm test`):
//   • internalTierEnabled() is false
//   • internalTierAllows() returns false for EVERYTHING (incl. the two D2/D4 paths)
//   • assertInternalTierAllowed() throws E_TOS_BLOCKED
//   • isInternalBuild() is false when no build stamp + no test-stamp env is present
//
// No live platform/network/browser. The module is pure (node builtins only).
// These tests SAVE/MUTATE/RESTORE the tier env around each assertion so they are
// deterministic regardless of the harness environment.

const test = require('node:test');
const assert = require('node:assert');
const tier = require('../electron/internal-tier');

const TIER_ENV_KEYS = ['SA_INTERNAL_TIER', 'INTERNAL_TIER', 'SA_INTERNAL_TIER_TEST_BUILD'];

// Run `fn` with the given tier env vars set/cleared, restoring the prior process
// env afterward (even on throw).
function withTierEnv(overrides, fn) {
  const prev = {};
  for (const k of TIER_ENV_KEYS) prev[k] = process.env[k];
  for (const k of TIER_ENV_KEYS) {
    const v = overrides[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { return fn(); }
  finally {
    for (const k of TIER_ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

test('OFF by default: no env + no build stamp → tier disabled', () => {
  withTierEnv({}, () => {
    assert.equal(tier.internalTierEnabled(), false, 'tier must be off with no opt-in');
    assert.equal(tier.isInternalBuild(), false, 'no build stamp present → not an internal build');
  });
});

test('OFF: env opt-in ALONE cannot enable the tier (build-stamp belt-and-suspenders)', () => {
  // SA_INTERNAL_TIER=1 with NO build stamp (and no test-build stamp) must stay off.
  withTierEnv({ SA_INTERNAL_TIER: '1' }, () => {
    assert.equal(tier.isInternalBuild(), false, 'env alone must not satisfy the build stamp');
    assert.equal(tier.internalTierEnabled(), false, 'env alone must not enable the tier');
  });
  // The test alias INTERNAL_TIER=1 alone is likewise inert without the build stamp.
  withTierEnv({ INTERNAL_TIER: '1' }, () => {
    assert.equal(tier.internalTierEnabled(), false);
  });
});

test('OFF: internalTierAllows returns false for EVERYTHING — incl. the D2/D4 paths', () => {
  withTierEnv({}, () => {
    // The two human-approved exceptions are still false when off.
    assert.equal(tier.internalTierAllows('tiktok', 'comments'), false, 'D2 off');
    assert.equal(tier.internalTierAllows('youtubemusic'), false, 'D4 off');
    assert.equal(tier.internalTierAllows('youtubemusic', 'scrape'), false, 'D4 (any ctx) off');
    // Everything else is also false.
    for (const p of ['instagram', 'facebook', 'soundcloud', 'twitter', 'bluesky',
      'youtube', 'twitch', 'spotify', 'apple', 'amazon', 'pandora', 'tiktok']) {
      assert.equal(tier.internalTierAllows(p, 'scrape'), false, `${p} must be false when off`);
      assert.equal(tier.internalTierAllows(p, 'comments'), false, `${p}/comments must be false when off`);
    }
  });
});

test('OFF: assertInternalTierAllowed throws E_TOS_BLOCKED with platform set', () => {
  withTierEnv({}, () => {
    for (const [p, ctx] of [['tiktok', 'comments'], ['youtubemusic', 'scrape'], ['instagram', 'scrape']]) {
      assert.throws(
        () => tier.assertInternalTierAllowed(p, ctx),
        (err) => err && err.code === 'E_TOS_BLOCKED' && err.platform === p,
        `expected ${p}/${ctx} to throw E_TOS_BLOCKED when off`
      );
    }
  });
});

test('OFF: error message points at the research doc and never leaks internals', () => {
  withTierEnv({}, () => {
    let caught;
    try { tier.assertInternalTierAllowed('tiktok', 'comments'); }
    catch (e) { caught = e; }
    assert.ok(caught, 'must throw');
    assert.match(caught.message, /docs\/oauth-migration\/RESEARCH\.md/);
    assert.match(caught.message, /Terms of/);
  });
});

test('exports the exact WU-A0 API surface', () => {
  for (const fn of ['internalTierEnabled', 'internalTierAllows', 'isInternalBuild', 'assertInternalTierAllowed']) {
    assert.equal(typeof tier[fn], 'function', `must export ${fn}()`);
  }
});

test('ON (explicit test build-stamp): the D2/D4 exceptions flip on, nothing else', () => {
  // Only with BOTH the opt-in env AND the explicit test build-stamp does the tier
  // turn on — proving the ON path is reachable offline and that internalTierAllows
  // is scoped to exactly the two exceptions.
  withTierEnv({ SA_INTERNAL_TIER: '1', SA_INTERNAL_TIER_TEST_BUILD: '1' }, () => {
    assert.equal(tier.internalTierEnabled(), true, 'env + test build-stamp → on');
    assert.equal(tier.isInternalBuild(), true);
    // D2 + D4 permitted.
    assert.equal(tier.internalTierAllows('tiktok', 'comments'), true, 'D2 on');
    assert.equal(tier.internalTierAllows('youtubemusic'), true, 'D4 on');
    assert.equal(tier.internalTierAllows('youtubemusic', 'browse'), true, 'D4 any-context on');
    // D2 is context-scoped: tiktok with a non-comments context is NOT permitted.
    assert.equal(tier.internalTierAllows('tiktok', 'scrape'), false, 'tiktok/scrape stays blocked');
    assert.equal(tier.internalTierAllows('tiktok'), false, 'tiktok with no context stays blocked');
    // No other platform is permitted even with the tier on.
    for (const p of ['instagram', 'facebook', 'soundcloud', 'twitter', 'bluesky', 'youtube', 'spotify']) {
      assert.equal(tier.internalTierAllows(p, 'scrape'), false, `${p} must stay blocked even with tier on`);
    }
    // assert variant does not throw for the permitted paths.
    assert.doesNotThrow(() => tier.assertInternalTierAllowed('tiktok', 'comments'));
    assert.doesNotThrow(() => tier.assertInternalTierAllowed('youtubemusic', 'scrape'));
  });
});

test('ON: platform matching is case-insensitive (mirrors tos-guard)', () => {
  withTierEnv({ SA_INTERNAL_TIER: '1', SA_INTERNAL_TIER_TEST_BUILD: '1' }, () => {
    assert.equal(tier.internalTierAllows('TikTok', 'comments'), true);
    assert.equal(tier.internalTierAllows('YouTubeMusic'), true);
  });
});
