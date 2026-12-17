'use strict';

// CHARACTERIZATION TESTS — choosePreferredEntry (Stage 0 of the hardening plan).
//
// Purpose: freeze the EXACT current behavior of choosePreferredEntry BEFORE the
// Stage 1 data-clobber guard is added, so the Stage 1 diff proves precisely what
// changed and what was deliberately preserved (hardening rule #3).
//
// Today's decision order (electron/store/shared/analytics-entry.js):
//   1. null / non-object guards
//   2. followers-source quality tier  (graph=exact > manual > og_likes > rounded > unknown)
//   3. recent_posts COUNT             (length only — engagement metrics are NOT read)
//   4. scraped_at                     (existing wins ties; incoming must be strictly newer)
//
// The `.followers` NUMBER and per-post engagement are NOT consulted anywhere in
// this function. That absence is the root of the Stage 1 clobber bug, so it is
// characterized explicitly below.
//
// PART 1 assertions document behavior Stage 1 PRESERVES (they must stay green
// through every later stage). PART 2 assertions document the CURRENT clobber
// behavior that Stage 1 intentionally CHANGES — those specific assertions are
// expected to be updated in Stage 1 with an explanatory diff.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  choosePreferredEntry,
  followersQuality,
  recentPostCount,
  SOURCE_RANK,
} = require('../electron/store/shared/analytics-entry');

function entry({
  source = 'rounded',
  posts = 0,
  scrapedAt = '2026-05-20T00:00:00Z',
  followers = 100,
  engagement = null, // when set, every synthesized post carries these metrics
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

// ===========================================================================
// PART 1 — tiebreak contract PRESERVED across Stage 1 (must stay green)
// ===========================================================================

test('CHAR: SOURCE_RANK frozen values — graph/exact 4, manual 3, og_likes 2, rounded 1, unknown 0', () => {
  assert.equal(SOURCE_RANK.graph, 4);
  assert.equal(SOURCE_RANK.exact, 4);
  assert.equal(SOURCE_RANK.manual, 3);
  assert.equal(SOURCE_RANK.og_likes, 2);
  assert.equal(SOURCE_RANK.rounded, 1);
  assert.equal(SOURCE_RANK.unknown, 0);
});

test('CHAR: null/undefined existing returns incoming; null/undefined incoming returns existing', () => {
  const e = entry();
  assert.equal(choosePreferredEntry(null, e), e);
  assert.equal(choosePreferredEntry(undefined, e), e);
  assert.equal(choosePreferredEntry(e, null), e);
  assert.equal(choosePreferredEntry(e, undefined), e);
});

test('CHAR: non-object existing returns incoming; non-object incoming returns existing', () => {
  const e = entry();
  assert.equal(choosePreferredEntry('not-an-object', e), e);
  assert.equal(choosePreferredEntry(e, 42), e);
});

test('CHAR: higher quality tier wins outright over more posts + newer timestamp', () => {
  const existing = entry({ source: 'graph', posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'rounded', posts: 50, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('CHAR: same tier — existing with strictly MORE posts wins (even if incoming newer)', () => {
  const existing = entry({ source: 'rounded', posts: 10, scrapedAt: '2026-05-19T00:00:00Z', followers: 5000 });
  const incoming = entry({ source: 'rounded', posts: 3, scrapedAt: '2026-05-28T00:00:00Z', followers: 5000 });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('CHAR: same tier — incoming with strictly MORE posts wins (even if incoming OLDER)', () => {
  const existing = entry({ source: 'rounded', posts: 3, scrapedAt: '2026-05-28T00:00:00Z', followers: 5000 });
  const incoming = entry({ source: 'rounded', posts: 10, scrapedAt: '2026-05-19T00:00:00Z', followers: 5000 });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('CHAR: same tier — equal posts, incoming strictly NEWER scraped_at wins', () => {
  const existing = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('CHAR: same tier — equal posts, equal scraped_at: existing wins the tie', () => {
  const existing = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-20T00:00:00Z' });
  const incoming = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-20T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('CHAR: same tier — equal posts, existing NEWER scraped_at: existing wins', () => {
  const existing = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-28T00:00:00Z' });
  const incoming = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-19T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('CHAR: same tier — equal posts, incoming MISSING scraped_at: incoming wins (&&-guard short-circuit quirk)', () => {
  // Documented quirk: the scraped_at comparison is guarded by
  // `existingScrapedAt && incomingScrapedAt`. When incoming has no scraped_at the
  // guard is falsy, so control falls through to `return incoming`.
  const existing = entry({ source: 'rounded', posts: 5, scrapedAt: '2026-05-28T00:00:00Z', followers: 5000 });
  const incoming = entry({ source: 'rounded', posts: 5, scrapedAt: '', followers: 5000 });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('CHAR: recentPostCount — non-array recent_posts counts as 0', () => {
  assert.equal(recentPostCount({ recent_posts: null }), 0);
  assert.equal(recentPostCount({ recent_posts: undefined }), 0);
  assert.equal(recentPostCount({ recent_posts: 'nope' }), 0);
  assert.equal(recentPostCount({ recent_posts: [{ id: 'a' }, { id: 'b' }] }), 2);
  assert.equal(recentPostCount({}), 0);
});

test('CHAR: followersQuality — missing source -> rounded(1); explicit unknown -> 0; unrecognized -> rounded(1)', () => {
  assert.equal(followersQuality({ followers: 100 }), SOURCE_RANK.rounded);
  assert.equal(followersQuality({ followers_source: null }), SOURCE_RANK.rounded);
  assert.equal(followersQuality({ followers_source: 'unknown' }), SOURCE_RANK.unknown);
  assert.equal(followersQuality({ followers_source: 'something-new' }), SOURCE_RANK.rounded);
  assert.equal(followersQuality({ followers_source: 'graph' }), SOURCE_RANK.graph);
});

// ===========================================================================
// PART 2 — clobber behavior FLIPPED by Stage 1.
//
// These three assertions previously documented real data-loss paths (the
// committed Stage 0 version asserted `incoming` won — the clobber). Stage 1 adds
// the no-clobber guards to choosePreferredEntry, so each now resolves to
// `existing`. The git diff between the Stage 0 and Stage 1 commits is the
// before/after proof of the fix (hardening rule #3).
// ===========================================================================

test('FIXED(Stage 1): followers number IS consulted — a newer same-tier 0-follower entry no longer clobbers a positive one', () => {
  // existing has a real 5,000-follower count; incoming resolved to followers:0
  // (e.g. drifted meta shape) with no source. Pre-Stage-1 the newer incoming
  // won and destroyed the 5,000. Now guard #1 keeps existing.
  const existing = entry({ source: 'rounded', followers: 5000, posts: 4, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: undefined, followers: 0, posts: 4, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing); // was `incoming` pre-Stage-1
  assert.equal(choosePreferredEntry(existing, incoming).followers, 5000); // good data preserved
});

test('FIXED(Stage 1): an explicit followers:0 rounded entry no longer clobbers a positive rounded entry on a newer timestamp', () => {
  const existing = entry({ source: 'rounded', followers: 13000, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'rounded', followers: 0, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing); // was `incoming` pre-Stage-1
});

test('FIXED(Stage 1): post ENGAGEMENT IS consulted — an all-zero-engagement array no longer overwrites a non-zero one of equal length', () => {
  // Both carry 4 posts and the same follower count + tier; only engagement
  // differs. Pre-Stage-1 the newer all-zero scrape won and wiped real
  // engagement. Now guard #2 keeps existing (no stronger reach signal incoming).
  const existing = entry({
    source: 'graph', followers: 9000, posts: 4, scrapedAt: '2026-05-19T00:00:00Z',
    engagement: { likes: 120, comments: 8, views: 3000 },
  });
  const incoming = entry({
    source: 'graph', followers: 9000, posts: 4, scrapedAt: '2026-05-28T00:00:00Z',
    engagement: { likes: 0, comments: 0, views: 0 },
  });
  assert.equal(choosePreferredEntry(existing, incoming), existing); // was `incoming` pre-Stage-1
});
