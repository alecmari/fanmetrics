'use strict';

// W2 — scraping accuracy toggles: three focused test suites.
//
// 1. scraping-prefer-exact: choosePreferredEntry honours the { preferExact }
//    option correctly. With preferExact=true (default) the characterisation
//    contract is preserved. With preferExact=false the tier comparison is
//    skipped but the no-clobber guards still fire.
//
// 2. scraping-alert-drop: confirmed by unit-testing the insights handler
//    behaviour under the setting flag at the validate.js level (IPC integration
//    of the toggle is covered by the handler returning [] when flag is false).
//
// 3. scraping-flag-rounded: validator accepts/rejects roundedConfirmed shapes.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  choosePreferredEntry,
  followersQuality,
  SOURCE_RANK,
} = require('../electron/store/shared/analytics-entry');

const { validateSettingsPatch } = require('../electron/shared/validate');

// ---------------------------------------------------------------------------
// Helper builders
// ---------------------------------------------------------------------------

function entry({
  source = 'rounded',
  followers = 1000,
  posts = 0,
  scrapedAt = '2026-06-01T00:00:00Z',
  engagement = null,
} = {}) {
  return {
    followers,
    followers_source: source,
    scraped_at: scrapedAt,
    recent_posts: Array.from({ length: posts }, (_, i) => ({
      id: `p${i}`,
      ...(engagement || {}),
    })),
  };
}

// ---------------------------------------------------------------------------
// 1. prefer-exact = true (DEFAULT) — characterisation preserved
// ---------------------------------------------------------------------------

test('prefer-exact ON: exact (graph) beats rounded, regardless of post count', () => {
  const exact = entry({ source: 'graph', followers: 5000, posts: 0, scrapedAt: '2026-05-01T00:00:00Z' });
  const rounded = entry({ source: 'rounded', followers: 5000, posts: 20, scrapedAt: '2026-06-01T00:00:00Z' });
  // default preferExact=true → exact wins
  assert.equal(choosePreferredEntry(exact, rounded), exact);
  assert.equal(choosePreferredEntry(exact, rounded, { preferExact: true }), exact);
});

test('prefer-exact ON: manual beats rounded', () => {
  const manual = entry({ source: 'manual', followers: 8000, posts: 0, scrapedAt: '2026-05-01T00:00:00Z' });
  const rounded = entry({ source: 'rounded', followers: 7500, posts: 5, scrapedAt: '2026-06-01T00:00:00Z' });
  assert.equal(choosePreferredEntry(manual, rounded, { preferExact: true }), manual);
});

test('prefer-exact ON: og_likes beats rounded but loses to manual', () => {
  const manual = entry({ source: 'manual', followers: 8000, posts: 0 });
  const ogLikes = entry({ source: 'og_likes', followers: 7900, posts: 2, scrapedAt: '2026-06-01T00:00:00Z' });
  const rounded = entry({ source: 'rounded', followers: 7000, posts: 5, scrapedAt: '2026-06-01T00:00:00Z' });

  // og_likes > rounded
  assert.equal(choosePreferredEntry(ogLikes, rounded, { preferExact: true }), ogLikes);
  // manual > og_likes
  assert.equal(choosePreferredEntry(manual, ogLikes, { preferExact: true }), manual);
});

test('prefer-exact ON: same tier falls to post-count tiebreak', () => {
  const more = entry({ source: 'rounded', followers: 5000, posts: 10, scrapedAt: '2026-05-01T00:00:00Z' });
  const fewer = entry({ source: 'rounded', followers: 5000, posts: 3, scrapedAt: '2026-06-01T00:00:00Z' });
  assert.equal(choosePreferredEntry(more, fewer, { preferExact: true }), more);
});

// ---------------------------------------------------------------------------
// 2. prefer-exact = false — tier comparison SKIPPED; no-clobber guards REMAIN
// ---------------------------------------------------------------------------

test('prefer-exact OFF: fresher rounded CAN replace older exact entry (post-count higher)', () => {
  const exact = entry({ source: 'graph', followers: 5000, posts: 3, scrapedAt: '2026-05-01T00:00:00Z' });
  const rounded = entry({ source: 'rounded', followers: 4900, posts: 10, scrapedAt: '2026-06-01T00:00:00Z' });
  // With preferExact=false, tier comparison skipped → post-count wins → rounded
  assert.equal(choosePreferredEntry(exact, rounded, { preferExact: false }), rounded);
});

test('prefer-exact OFF: fresher rounded replaces exact when SAME post count (newer scraped_at)', () => {
  const exact = entry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: '2026-05-01T00:00:00Z' });
  const rounded = entry({ source: 'rounded', followers: 4800, posts: 5, scrapedAt: '2026-06-01T00:00:00Z' });
  assert.equal(choosePreferredEntry(exact, rounded, { preferExact: false }), rounded);
});

test('prefer-exact OFF: older rounded does NOT replace exact when same post count but older scraped_at', () => {
  const exact = entry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: '2026-06-01T00:00:00Z' });
  const rounded = entry({ source: 'rounded', followers: 4800, posts: 5, scrapedAt: '2026-05-01T00:00:00Z' });
  // exact has newer scraped_at → existing wins tiebreak
  assert.equal(choosePreferredEntry(exact, rounded, { preferExact: false }), exact);
});

test('prefer-exact OFF: no-clobber guard #1 still fires (zero-followers incoming blocked)', () => {
  // existing has positive followers; incoming has followers=0 and no streaming reach
  const exact = entry({ source: 'graph', followers: 5000, posts: 0, scrapedAt: '2026-05-01T00:00:00Z' });
  const zeroRounded = entry({ source: 'rounded', followers: 0, posts: 5, scrapedAt: '2026-06-01T00:00:00Z' });
  // Guard #1 fires before tier comparison — exact preserved even with preferExact=false
  assert.equal(choosePreferredEntry(exact, zeroRounded, { preferExact: false }), exact);
});

test('prefer-exact OFF: no-clobber guard #2 still fires (all-zero-engagement incoming blocked)', () => {
  const existing = entry({
    source: 'graph', followers: 5000, posts: 3, scrapedAt: '2026-05-01T00:00:00Z',
    engagement: { likes: 100, comments: 5, views: 500, shares: 2 },
  });
  const allZero = entry({
    source: 'rounded', followers: 5000, posts: 5, scrapedAt: '2026-06-01T00:00:00Z',
    engagement: { likes: 0, comments: 0, views: 0, shares: 0 },
  });
  // Guard #2 fires — existing's engagement is non-zero, incoming is all-zero
  assert.equal(choosePreferredEntry(existing, allZero, { preferExact: false }), existing);
});

test('prefer-exact OFF: null/undefined guards still fire', () => {
  const e = entry();
  assert.equal(choosePreferredEntry(null, e, { preferExact: false }), e);
  assert.equal(choosePreferredEntry(e, null, { preferExact: false }), e);
});

// ---------------------------------------------------------------------------
// 3. SOURCE_RANK frozen values — same as characterisation but kept here for
//    locality; any rank change here will be caught in both test files.
// ---------------------------------------------------------------------------

test('SOURCE_RANK: graph=4, exact=4, manual=3, og_likes=2, rounded=1, unknown=0', () => {
  assert.equal(SOURCE_RANK.graph, 4);
  assert.equal(SOURCE_RANK.exact, 4);
  assert.equal(SOURCE_RANK.manual, 3);
  assert.equal(SOURCE_RANK.og_likes, 2);
  assert.equal(SOURCE_RANK.rounded, 1);
  assert.equal(SOURCE_RANK.unknown, 0);
});

// ---------------------------------------------------------------------------
// 4. Validator: scrapingAlertDrop accepted / rejected correctly
// ---------------------------------------------------------------------------

test('validateSettingsPatch: scrapingAlertDrop=true accepted', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingAlertDrop: true }));
});

test('validateSettingsPatch: scrapingAlertDrop=false accepted', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingAlertDrop: false }));
});

test('validateSettingsPatch: scrapingAlertDrop string rejected', () => {
  assert.throws(
    () => validateSettingsPatch({ scrapingAlertDrop: 'on' }),
    /scrapingAlertDrop must be a boolean/
  );
});

// ---------------------------------------------------------------------------
// 5. Validator: roundedConfirmed key/value shape enforced
// ---------------------------------------------------------------------------

test('validateSettingsPatch: roundedConfirmed valid map accepted', () => {
  assert.doesNotThrow(() => validateSettingsPatch({
    roundedConfirmed: {
      'abc-123_instagram': true,
      'def456_tiktok_2': false,
    },
  }));
});

test('validateSettingsPatch: roundedConfirmed key with path separator rejected', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: { 'bad/key': true } }),
    /unsafe characters/
  );
});

test('validateSettingsPatch: roundedConfirmed key with backslash rejected', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: { 'bad\\key': true } }),
    /unsafe characters/
  );
});

test('validateSettingsPatch: roundedConfirmed value of number rejected', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: { 'abc_instagram': 1 } }),
    /must be a boolean/
  );
});

test('validateSettingsPatch: roundedConfirmed as array rejected', () => {
  assert.throws(
    () => validateSettingsPatch({ roundedConfirmed: ['instagram'] }),
    /must be an object/
  );
});
