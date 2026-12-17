'use strict';

// tests/sanctioning-state.test.js
//
// Asserts the EXACT end-state of BLOCKED_PLATFORMS and SANCTIONED_PLATFORMS
// under the 3.6 INTERNAL posture (user decision 2026-06-11): legacy scraping
// returns to service for the internal agency build.
//
// End-state rationale:
//   SANCTIONED — youtube, twitch, bluesky, spotify (live, official-API connectors;
//                preferred source where they exist)
//   BLOCKED    — twitter only (D1 permanent drop — upstream API removed; the
//                legacy toggle does not revive it)
//   Everything else (instagram, facebook, tiktok, soundcloud, youtubemusic)
//   collects via the legacy paths, which are allowed by default; the inverted
//   switch SA_DISABLE_LEGACY_COLLECTION=1 restores the compliant posture.
//
// D2 invariant (TikTok comments gate): the comments gate is driven by the
//   internal-tier predicate OR the legacy-allowed default — independent of
//   BLOCKED/SANCTIONED membership.

const test = require('node:test');
const assert = require('node:assert');
const tosGuard = require('../electron/tos-guard');
const internalTier = require('../electron/internal-tier');

// ── helper: temporarily clear / restore the legacy escape hatch ─────────────
function withNoEscapeHatch(fn) {
  const keys = ['ALLOW_LEGACY_COLLECTION', 'SA_ENABLE_SCRAPERS'];
  const prev = {};
  for (const k of keys) { prev[k] = process.env[k]; delete process.env[k]; }
  try { return fn(); }
  finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

// ── helper: temporarily clear the internal-tier env ─────────────────────────
const TIER_ENV_KEYS = ['SA_INTERNAL_TIER', 'INTERNAL_TIER', 'SA_INTERNAL_TIER_TEST_BUILD'];
function withTierOff(fn) {
  const prev = {};
  for (const k of TIER_ENV_KEYS) prev[k] = process.env[k];
  for (const k of TIER_ENV_KEYS) delete process.env[k];
  try { return fn(); }
  finally {
    for (const k of TIER_ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

// ── 1. BLOCKED_PLATFORMS exact membership ───────────────────────────────────

test('BLOCKED_PLATFORMS contains the dropped platform + the scraper-only youtubemusic (public build)', () => {
  const expected = new Set(['twitter', 'youtubemusic']);
  const actual = tosGuard.BLOCKED_PLATFORMS;

  // Every expected key is present.
  for (const p of expected) {
    assert.ok(actual.has(p), `expected "${p}" in BLOCKED_PLATFORMS`);
  }

  // No extra keys (set sizes must match).
  assert.equal(
    actual.size,
    expected.size,
    `BLOCKED_PLATFORMS has ${actual.size} entries but expected ${expected.size}: ` +
    `actual=[${[...actual].join(', ')}]`
  );
});

// ── 2. SANCTIONED_PLATFORMS exact membership ────────────────────────────────

test('SANCTIONED_PLATFORMS contains exactly the expected four platforms', () => {
  const expected = new Set(['youtube', 'twitch', 'bluesky', 'spotify']);
  const actual = tosGuard.SANCTIONED_PLATFORMS;

  for (const p of expected) {
    assert.ok(actual.has(p), `expected "${p}" in SANCTIONED_PLATFORMS`);
  }

  assert.equal(
    actual.size,
    expected.size,
    `SANCTIONED_PLATFORMS has ${actual.size} entries but expected ${expected.size}: ` +
    `actual=[${[...actual].join(', ')}]`
  );
});

// ── 3. assertCollectionAllowed — blocked platforms throw without escape hatch ─

test('assertCollectionAllowed throws E_TOS_BLOCKED for dropped + scraper-only platforms when scrapers are off', () => {
  withNoEscapeHatch(() => {
    assert.throws(
      () => tosGuard.assertCollectionAllowed('twitter', 'scrape'),
      (err) => {
        assert.ok(err && err.code === 'E_TOS_BLOCKED', 'twitter: expected code E_TOS_BLOCKED');
        assert.equal(err.platform, 'twitter', 'twitter: expected platform on error');
        return true;
      },
      'twitter must throw E_TOS_BLOCKED'
    );
    // youtubemusic has no official path, so it is blocked until the user opts in.
    assert.throws(
      () => tosGuard.assertCollectionAllowed('youtubemusic', 'scrape'),
      (err) => err && err.code === 'E_TOS_BLOCKED' && err.platform === 'youtubemusic',
      'youtubemusic must throw E_TOS_BLOCKED with scrapers off'
    );
    // These gate their legacy path inside the scraper, so the runner-level gate
    // lets them through (their official connectors still work).
    for (const p of ['instagram', 'facebook', 'tiktok', 'soundcloud']) {
      assert.doesNotThrow(
        () => tosGuard.assertCollectionAllowed(p, 'scrape'),
        `${p} must pass the runner-level gate`
      );
    }
  });
});

// ── 4. assertCollectionAllowed — sanctioned platforms pass ───────────────────

test('assertCollectionAllowed passes for every sanctioned platform', () => {
  withNoEscapeHatch(() => {
    for (const p of ['youtube', 'twitch', 'bluesky', 'spotify']) {
      assert.doesNotThrow(
        () => tosGuard.assertCollectionAllowed(p, 'scrape'),
        `${p} must not throw — it is SANCTIONED`
      );
    }
  });
});

// ── 5. D2 invariant — TikTok comments gate is membership-independent ─────────
//
// tiktok is currently BLOCKED (it will move to SANCTIONED when the Display API
// connector lands). Regardless of its BLOCKED/SANCTIONED membership, the
// comments gate must be driven by the INTERNAL-TIER predicate, not by
// assertCollectionAllowed. This test verifies the predicate with the tier OFF.

test('D2: tiktok comments still blocked by the tier predicate when tier is off', () => {
  withTierOff(() => {
    // internalTierAllows('tiktok','comments') must return false with tier off.
    assert.equal(
      internalTier.internalTierAllows('tiktok', 'comments'),
      false,
      'internalTierAllows("tiktok","comments") must be false with tier off'
    );

    // assertInternalTierAllowed must throw E_TOS_BLOCKED.
    assert.throws(
      () => internalTier.assertInternalTierAllowed('tiktok', 'comments'),
      (err) => {
        assert.ok(err && err.code === 'E_TOS_BLOCKED', 'expected code E_TOS_BLOCKED');
        assert.equal(err.platform, 'tiktok', 'expected platform=tiktok on error');
        return true;
      },
      'assertInternalTierAllowed must throw E_TOS_BLOCKED for tiktok comments with tier off'
    );
  });
});

test('D2: tiktok comments gate is membership-independent (works even when tiktok is SANCTIONED)', () => {
  // Simulate the future state: tiktok moved to SANCTIONED, removed from BLOCKED.
  const wasBlocked = tosGuard.BLOCKED_PLATFORMS.has('tiktok');
  const wasSanctioned = tosGuard.SANCTIONED_PLATFORMS.has('tiktok');
  try {
    tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    tosGuard.SANCTIONED_PLATFORMS.add('tiktok');

    withTierOff(() => {
      // tos-guard should NOT throw (tiktok is now SANCTIONED).
      withNoEscapeHatch(() => {
        assert.doesNotThrow(
          () => tosGuard.assertCollectionAllowed('tiktok', 'comments'),
          'sanity: SANCTIONED tiktok passes the tos-guard gate'
        );
      });

      // But the tier predicate must STILL block comments (tier is off).
      assert.equal(
        internalTier.internalTierAllows('tiktok', 'comments'),
        false,
        'tier predicate must ignore SANCTIONED membership when tier is off'
      );
      assert.throws(
        () => internalTier.assertInternalTierAllowed('tiktok', 'comments'),
        (err) => err && err.code === 'E_TOS_BLOCKED',
        'D2: SANCTIONED tiktok + tier OFF must still throw via the tier gate'
      );
    });
  } finally {
    // Restore tos-guard sets to baseline.
    if (wasBlocked) tosGuard.BLOCKED_PLATFORMS.add('tiktok');
    else tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    if (wasSanctioned) tosGuard.SANCTIONED_PLATFORMS.add('tiktok');
    else tosGuard.SANCTIONED_PLATFORMS.delete('tiktok');
  }

  // Post-restore guard: tiktok back to the 3.6 baseline (neither set).
  assert.ok(!tosGuard.BLOCKED_PLATFORMS.has('tiktok'), 'tiktok must not be in BLOCKED at 3.6 baseline');
  assert.ok(!tosGuard.SANCTIONED_PLATFORMS.has('tiktok'), 'tiktok must not remain in SANCTIONED');
});

// ── 6. No cross-contamination — BLOCKED ∩ SANCTIONED = ∅ ────────────────────

test('BLOCKED_PLATFORMS and SANCTIONED_PLATFORMS are disjoint', () => {
  const overlap = [];
  for (const p of tosGuard.BLOCKED_PLATFORMS) {
    if (tosGuard.SANCTIONED_PLATFORMS.has(p)) overlap.push(p);
  }
  assert.deepEqual(overlap, [], `platforms in BOTH sets: [${overlap.join(', ')}]`);
});
