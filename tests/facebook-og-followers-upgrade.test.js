'use strict';

// FB-4 / FB-14 (1.0.2 register, Tier-1 corruption stoppers) — src/scrapers/facebook.js
//
// `_runOgFollowersUpgrade` is the extracted (from `_scrapeInner`) helper that
// runs the og:description exact-followers upgrade and decides whether the
// result is trustworthy enough to win the top rank. It is exported purely so
// it can be unit-tested without a full Playwright page double; `fetchExactLikes`
// is injected via `fetchExactLikesImpl` so no network is touched.
//
// FB-4: "no tracker.warn when the og fetch returns null (a genuine,
// diagnosable failure is silent)". fetchExactLikes resolves to null on
// network failure / timeout / non-200 / missing tag / abort — a genuine,
// diagnosable miss of the exact-followers upgrade. Previously this only hit
// `logger.warn`/`logger.info`, which never reaches the run's warning history
// (`warning_count` stays 0 on a degraded run). Fixed: `tracker.warn` now
// fires with code FACEBOOK_OG_FETCH_FAILED whenever the upgrade comes back
// completely empty-handed (null result, or an unexpected throw).
//
// FB-14: "the rounded-DOM cross-check is discarded when og wins... an
// 'exact' og value wildly inconsistent with the rounded DOM value should not
// silently win." Fixed: when a rounded DOM baseline (parsedFollowers) is
// available, an og 'exact'/'og_likes' candidate is rejected (not applied,
// caller keeps the rounded value) and a separate tracker.warn fires with
// code FACEBOOK_OG_PLAUSIBILITY_MISMATCH when the candidate is more than 5x
// off (either direction) from the rounded baseline — comfortably above
// normal DOM-rounding noise, but well below the FB-1 repro (~30x) and FB-2
// repro (10x) mis-parse magnitudes this guard exists to catch.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  _runOgFollowersUpgrade,
  _isPlausibleAgainstRounded,
} = require('../src/scrapers/facebook');

function makeTracker() {
  const warnings = [];
  return {
    warnings,
    warn(code, message, details) {
      warnings.push({ code, message, details });
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// _isPlausibleAgainstRounded — pure guard function
// ─────────────────────────────────────────────────────────────────────────────

test('_isPlausibleAgainstRounded: no rounded baseline -> plausible (absence is not evidence of implausibility)', () => {
  assert.equal(_isPlausibleAgainstRounded(413910, 0), true);
  assert.equal(_isPlausibleAgainstRounded(413910, null), true);
  assert.equal(_isPlausibleAgainstRounded(413910, NaN), true);
});

test('_isPlausibleAgainstRounded: normal DOM-rounding noise is plausible', () => {
  // "13K" DOM bucket vs a real 13,910 exact value.
  assert.equal(_isPlausibleAgainstRounded(13910, 13000), true);
  // Low end of a rounding bucket can legitimately be off by ~2x.
  assert.equal(_isPlausibleAgainstRounded(1400, 1000), true);
});

test('_isPlausibleAgainstRounded: FB-1-shaped 10x+ inflation is implausible', () => {
  // "Suite 4, 13,910 followers" swallow-bug repro value vs the real rounded DOM baseline.
  assert.equal(_isPlausibleAgainstRounded(413910, 13910), false);
});

test('_isPlausibleAgainstRounded: FB-2-shaped 10x comma-decimal inflation is implausible', () => {
  assert.equal(_isPlausibleAgainstRounded(139000, 13900), false);
});

test('_isPlausibleAgainstRounded: a candidate far below the baseline is also implausible', () => {
  assert.equal(_isPlausibleAgainstRounded(100, 13910), false);
});

test('_isPlausibleAgainstRounded: negative or non-finite candidate is never plausible', () => {
  assert.equal(_isPlausibleAgainstRounded(-5, 13910), false);
  assert.equal(_isPlausibleAgainstRounded(NaN, 13910), false);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-4: tracker.warn on a null/failed og fetch
// ─────────────────────────────────────────────────────────────────────────────

test('FB-4: fetchExactLikes resolving to null raises tracker.warn(FACEBOOK_OG_FETCH_FAILED)', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13000,
    tracker,
    fetchExactLikesImpl: async () => null,
  });

  assert.equal(result.exactFollowers, null);
  assert.equal(result.followersSource, null);
  assert.equal(tracker.warnings.length, 1);
  assert.equal(tracker.warnings[0].code, 'FACEBOOK_OG_FETCH_FAILED');
});

test('FB-4: fetchExactLikes throwing also raises tracker.warn(FACEBOOK_OG_FETCH_FAILED) (belt-and-suspenders catch)', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13000,
    tracker,
    fetchExactLikesImpl: async () => { throw new Error('unexpected'); },
  });

  assert.equal(result.exactFollowers, null);
  assert.equal(tracker.warnings.length, 1);
  assert.equal(tracker.warnings[0].code, 'FACEBOOK_OG_FETCH_FAILED');
});

test('FB-4: an og_image_only result (image recovered, no counts) is NOT treated as a hard fetch failure, but IS an upgrade-unavailable warn', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13000,
    tracker,
    fetchExactLikesImpl: async () => ({
      followers: null,
      likes: null,
      source: 'og_image_only',
      image: 'https://scontent.example.com/profile.jpg',
    }),
  });

  assert.equal(result.ogImage, 'https://scontent.example.com/profile.jpg');
  assert.equal(result.exactFollowers, null);
  assert.equal(tracker.warnings.length, 1, 'a recovered image is a partial success, but the exact-followers miss must still be diagnosable');
  assert.equal(tracker.warnings[0].code, 'FACEBOOK_OG_UPGRADE_UNAVAILABLE');
  assert.notEqual(tracker.warnings[0].code, 'FACEBOOK_OG_FETCH_FAILED', 'must use the softer code, not the hard-failure one, since a real image WAS recovered');
});

test('a clean successful og fetch raises no tracker.warn', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13000,
    tracker,
    fetchExactLikesImpl: async () => ({ followers: 13910, likes: 13659, source: 'og_followers', image: null }),
  });

  assert.equal(result.exactFollowers, 13910);
  assert.equal(result.followersSource, 'exact');
  assert.equal(tracker.warnings.length, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-14: plausibility guard applied against the rounded DOM baseline
// ─────────────────────────────────────────────────────────────────────────────

test('FB-14: a wildly inconsistent og:followers value is discarded, not applied, and raises tracker.warn(FACEBOOK_OG_PLAUSIBILITY_MISMATCH)', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13910, // rounded DOM baseline
    tracker,
    // Repro value from the FB-1 swallow-bug — must never reach exactFollowers.
    fetchExactLikesImpl: async () => ({ followers: 413910, likes: null, source: 'og_followers', image: null }),
  });

  assert.equal(result.exactFollowers, null, 'the implausible value must not win the top rank');
  assert.equal(result.followersSource, null);
  assert.equal(tracker.warnings.length, 1);
  assert.equal(tracker.warnings[0].code, 'FACEBOOK_OG_PLAUSIBILITY_MISMATCH');
});

test('FB-14: a wildly inconsistent og_likes proxy value is also discarded and warned', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13900,
    tracker,
    // FB-2-shaped comma-decimal 10x inflation repro value.
    fetchExactLikesImpl: async () => ({ followers: null, likes: 139000, source: 'og_likes', image: null }),
  });

  assert.equal(result.exactFollowers, null);
  assert.equal(tracker.warnings.length, 1);
  assert.equal(tracker.warnings[0].code, 'FACEBOOK_OG_PLAUSIBILITY_MISMATCH');
});

test('FB-14: a plausible og:followers value (normal rounding noise) is accepted with no warn', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13000,
    tracker,
    fetchExactLikesImpl: async () => ({ followers: 13910, likes: null, source: 'og_followers', image: null }),
  });

  assert.equal(result.exactFollowers, 13910);
  assert.equal(result.followersSource, 'exact');
  assert.equal(tracker.warnings.length, 0);
});

test('FB-14: with no rounded DOM baseline (parsedFollowers falsy), the guard does not block a real exact value', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 0, // e.g. DOM only parsed "following", not "followers"
    tracker,
    fetchExactLikesImpl: async () => ({ followers: 999999, likes: null, source: 'og_followers', image: null }),
  });

  assert.equal(result.exactFollowers, 999999);
  assert.equal(result.followersSource, 'exact');
  assert.equal(tracker.warnings.length, 0);
});

test('og:image is still captured even when the plausibility guard rejects the counts', async () => {
  const tracker = makeTracker();
  const result = await _runOgFollowersUpgrade({
    pageId: 'eliasthornemusic',
    parsedFollowers: 13910,
    tracker,
    fetchExactLikesImpl: async () => ({
      followers: 413910,
      likes: null,
      source: 'og_followers',
      image: 'https://scontent.example.com/profile.jpg',
    }),
  });

  assert.equal(result.ogImage, 'https://scontent.example.com/profile.jpg');
  assert.equal(result.exactFollowers, null);
});
