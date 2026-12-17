'use strict';

// WU-A0 — gate composition (TRACK-A §6.4, §8.1 #3; TRACK-B §1.4; DECISIONS.md D2).
//
// The internal-tier predicate (internalTierAllows / assertInternalTierAllowed) is
// INDEPENDENT of tos-guard's BLOCKED/SANCTIONED membership. This is the single most
// important boundary for D2 compliance: when `tiktok` later moves to
// SANCTIONED_PLATFORMS (so the kill-switch no longer blocks ANY collection under
// that key), the comment-scraper path must STILL be blocked with the tier off.
//
// This test proves the predicate does not consult tos-guard's sets at all, by
// driving the predicate against every BLOCKED and SANCTIONED platform — and by
// simulating the future SANCTIONED move for `tiktok` and asserting the predicate
// is unaffected.
//
// No live platform/network/browser; tos-guard is read-only here (its sets are
// never mutated).

const test = require('node:test');
const assert = require('node:assert');
const tier = require('../electron/internal-tier');
const tosGuard = require('../electron/tos-guard');

const TIER_ENV_KEYS = ['SA_INTERNAL_TIER', 'INTERNAL_TIER', 'SA_INTERNAL_TIER_TEST_BUILD'];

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

test('tier OFF: predicate is false for EVERY tos-guard BLOCKED platform', () => {
  withTierEnv({}, () => {
    for (const p of tosGuard.BLOCKED_PLATFORMS) {
      assert.equal(tier.internalTierAllows(p, 'comments'), false, `${p} (blocked) must be false when tier off`);
      assert.equal(tier.internalTierAllows(p, 'scrape'), false, `${p} (blocked) must be false when tier off`);
    }
  });
});

test('tier OFF: predicate is false for EVERY tos-guard SANCTIONED platform', () => {
  withTierEnv({}, () => {
    for (const p of tosGuard.SANCTIONED_PLATFORMS) {
      assert.equal(tier.internalTierAllows(p, 'comments'), false, `${p} (sanctioned) must be false when tier off`);
      assert.equal(tier.internalTierAllows(p, 'scrape'), false, `${p} (sanctioned) must be false when tier off`);
    }
  });
});

test('predicate independence: a SANCTIONED platform is NOT auto-permitted by the tier', () => {
  // Even with the tier ON, membership in SANCTIONED_PLATFORMS must not grant a
  // tier permit. Only the explicit D2/D4 exceptions are allowed. (youtube/twitch
  // are sanctioned today; neither is a tier exception.)
  withTierEnv({ SA_INTERNAL_TIER: '1', SA_INTERNAL_TIER_TEST_BUILD: '1' }, () => {
    for (const p of tosGuard.SANCTIONED_PLATFORMS) {
      assert.equal(tier.internalTierAllows(p, 'scrape'), false,
        `sanctioned ${p} must not be tier-permitted via SANCTIONED membership`);
    }
  });
});

test('D2 invariant: tiktok SANCTIONED + tier OFF → comments path still E_TOS_BLOCKED', () => {
  // Simulate the FUTURE state where the TikTok stats connector has moved
  // `tiktok` into SANCTIONED_PLATFORMS (so tos-guard no longer blocks it). The
  // comment-scraper gate must consult the tier predicate, which — with the tier
  // off — still refuses. We add `tiktok` to the (mutable Set) SANCTIONED list and
  // restore it, asserting the predicate ignores that membership entirely.
  const wasBlocked = tosGuard.BLOCKED_PLATFORMS.has('tiktok');
  const wasSanctioned = tosGuard.SANCTIONED_PLATFORMS.has('tiktok');
  try {
    tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    tosGuard.SANCTIONED_PLATFORMS.add('tiktok');

    // Sanity: with tiktok now SANCTIONED, the OLD gate (tos-guard) would NOT throw.
    assert.doesNotThrow(
      () => tosGuard.assertCollectionAllowed('tiktok', 'comments'),
      'precondition: a SANCTIONED tiktok passes the tos-guard gate'
    );

    // The CORRECT D2 gate (the tier predicate) STILL blocks comments when off.
    withTierEnv({}, () => {
      assert.equal(tier.internalTierAllows('tiktok', 'comments'), false,
        'tier predicate must ignore SANCTIONED membership');
      assert.throws(
        () => tier.assertInternalTierAllowed('tiktok', 'comments'),
        (err) => err && err.code === 'E_TOS_BLOCKED' && err.platform === 'tiktok',
        'D2: SANCTIONED tiktok + tier OFF must still throw via the tier gate'
      );
    });

    // And with the tier ON, the D2 path is permitted regardless of membership.
    withTierEnv({ SA_INTERNAL_TIER: '1', SA_INTERNAL_TIER_TEST_BUILD: '1' }, () => {
      assert.equal(tier.internalTierAllows('tiktok', 'comments'), true);
    });
  } finally {
    // Restore tos-guard sets to their exact prior membership (no global drift).
    if (wasBlocked) tosGuard.BLOCKED_PLATFORMS.add('tiktok');
    else tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    if (wasSanctioned) tosGuard.SANCTIONED_PLATFORMS.add('tiktok');
    else tosGuard.SANCTIONED_PLATFORMS.delete('tiktok');
  }
  // Post-restore guard: tos-guard is back to its real 3.6 baseline (neither set).
  assert.equal(tosGuard.BLOCKED_PLATFORMS.has('tiktok'), false, 'tiktok not in BLOCKED at 3.6 baseline');
  assert.equal(tosGuard.SANCTIONED_PLATFORMS.has('tiktok'), false, 'tiktok not left in SANCTIONED');
});
