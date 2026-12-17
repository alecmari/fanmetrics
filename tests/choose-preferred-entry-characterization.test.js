'use strict';

// CHARACTERIZATION TESTS — choosePreferredEntry + supporting helpers
// (electron/store/shared/analytics-entry.js).
//
// PURPOSE: Pin EVERY legitimate decision path of choosePreferredEntry BEFORE
// the W2 "accuracy toggles" (scraping-prefer-exact / scraping-alert-drop /
// scraping-flag-rounded) are wired in. These tests must stay GREEN against the
// current code and must not change unless the builder deliberately adjusts one
// of the characterized behaviors.
//
// COVERAGE MAP (paths not covered by prior files only):
//   1. SOURCE_RANK frozen values (all 6 tiers incl. og_likes)
//   2. Null / non-object guards
//   3. Quality-tier precedence across ALL 6 tiers (not just top vs bottom)
//   4. og_likes band — above rounded, below manual/graph/exact
//   5. Manual override precedence (not clobbered by any automated tier)
//   6. Exact / graph tie (same numeric rank) — post-count and scraped_at decide
//   7. All-zero / no-engagement guard (failed scrape does NOT clobber real data)
//   8. All-zero-engagement ESCAPE HATCH — a real reach gain IS accepted
//   9. Streaming-reach (monthly_listeners) signal handling
//  10. Zero/null followers guard — a drifted 0-follower entry is blocked
//  11. 0→N growth path — the guard does NOT freeze new-account writes
//  12. Legitimate follower decline to a still-positive number
//  13. Tie / equal-tier behavior (existing wins the tie; quirk when scraped_at absent)
//  14. hasStrongerReachSignal — used internally by the engagement guard escape hatch

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  choosePreferredEntry,
  followersQuality,
  recentPostCount,
  SOURCE_RANK,
  isPositiveFollowers,
  isPositiveStreamingReach,
  totalEngagement,
  isAllZeroEngagement,
  hasNonZeroEngagement,
  hasStrongerReachSignal,
} = require('../electron/store/shared/analytics-entry');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// Build an entry with fine-grained control over every field the function reads.
// Fields absent from the spec are deliberately omitted so tests stay focused.
function makeEntry({
  source,             // followers_source; omit → no field (treated as rounded by followersQuality)
  followers,          // number | null; omit → field absent
  monthlyListeners,   // number; omit → field absent
  posts = 0,          // recent_posts count
  engagement = null,  // { likes, comments, views, shares } applied to every post stub
  scrapedAt = '2026-05-20T00:00:00Z',
} = {}) {
  const e = { scraped_at: scrapedAt };
  if (followers !== undefined) e.followers = followers;
  if (source !== undefined) e.followers_source = source;
  if (monthlyListeners !== undefined) e.monthly_listeners = monthlyListeners;
  e.recent_posts = Array.from({ length: posts }, (_, i) => ({
    id: `p${i}`,
    ...(engagement || {}),
  }));
  return e;
}

const ENG = { likes: 40, comments: 3, views: 200, shares: 1 };   // non-zero engagement
const ZERO = { likes: 0, comments: 0, views: 0, shares: 0 };      // all-zero engagement

// Chronological constants (all UTC, no DST ambiguity)
const OLD = '2026-05-01T00:00:00Z';
const MID = '2026-05-15T00:00:00Z';
const NEW = '2026-05-28T00:00:00Z';

// ---------------------------------------------------------------------------
// 1. SOURCE_RANK frozen values
// ---------------------------------------------------------------------------

test('CHAR 1a: SOURCE_RANK frozen — graph=4, exact=4, manual=3, og_likes=2, rounded=1, unknown=0', () => {
  assert.equal(SOURCE_RANK.graph, 4);
  assert.equal(SOURCE_RANK.exact, 4);
  assert.equal(SOURCE_RANK.manual, 3);
  assert.equal(SOURCE_RANK.og_likes, 2);
  assert.equal(SOURCE_RANK.rounded, 1);
  assert.equal(SOURCE_RANK.unknown, 0);
});

test('CHAR 1b: SOURCE_RANK relative ordering — graph/exact > manual > og_likes > rounded > unknown', () => {
  assert.ok(SOURCE_RANK.graph > SOURCE_RANK.manual,   'graph > manual');
  assert.ok(SOURCE_RANK.exact > SOURCE_RANK.manual,   'exact > manual');
  assert.ok(SOURCE_RANK.graph === SOURCE_RANK.exact,  'graph === exact (both API-exact integers)');
  assert.ok(SOURCE_RANK.manual > SOURCE_RANK.og_likes,'manual > og_likes');
  assert.ok(SOURCE_RANK.og_likes > SOURCE_RANK.rounded,'og_likes > rounded');
  assert.ok(SOURCE_RANK.rounded > SOURCE_RANK.unknown, 'rounded > unknown');
});

// ---------------------------------------------------------------------------
// 2. Null / non-object guards
// ---------------------------------------------------------------------------

test('CHAR 2a: null existing → incoming returned unchanged', () => {
  const e = makeEntry({ source: 'graph', followers: 9000 });
  assert.equal(choosePreferredEntry(null, e), e);
  assert.equal(choosePreferredEntry(undefined, e), e);
});

test('CHAR 2b: null incoming → existing returned unchanged', () => {
  const e = makeEntry({ source: 'graph', followers: 9000 });
  assert.equal(choosePreferredEntry(e, null), e);
  assert.equal(choosePreferredEntry(e, undefined), e);
});

test('CHAR 2c: non-object (string / number) is treated same as null', () => {
  const e = makeEntry({ source: 'graph', followers: 9000 });
  assert.equal(choosePreferredEntry('not-an-object', e), e);
  assert.equal(choosePreferredEntry(e, 42), e);
});

test('CHAR 2d: first-ever write (both null) — the non-null wins; follower=0 is accepted', () => {
  const incoming = makeEntry({ source: 'rounded', followers: 0 });
  assert.equal(choosePreferredEntry(null, incoming), incoming);
  assert.equal(choosePreferredEntry(undefined, incoming), incoming);
});

// ---------------------------------------------------------------------------
// 3. Quality-tier precedence (full tier matrix)
// ---------------------------------------------------------------------------

test('CHAR 3a: graph wins over every lower tier regardless of post-count / timestamp', () => {
  const graph = makeEntry({ source: 'graph', followers: 5000, posts: 0, scrapedAt: OLD });
  const manual = makeEntry({ source: 'manual', followers: 5000, posts: 30, scrapedAt: NEW });
  const ogL = makeEntry({ source: 'og_likes', followers: 5000, posts: 30, scrapedAt: NEW });
  const rounded = makeEntry({ source: 'rounded', followers: 5000, posts: 30, scrapedAt: NEW });
  const unknown = makeEntry({ source: 'unknown', followers: 5000, posts: 30, scrapedAt: NEW });

  assert.equal(choosePreferredEntry(graph, manual), graph,  'graph beats manual');
  assert.equal(choosePreferredEntry(graph, ogL), graph,     'graph beats og_likes');
  assert.equal(choosePreferredEntry(graph, rounded), graph, 'graph beats rounded');
  assert.equal(choosePreferredEntry(graph, unknown), graph, 'graph beats unknown');
});

test('CHAR 3b: exact (TikTok API) wins over every lower tier', () => {
  const exact = makeEntry({ source: 'exact', followers: 5000, posts: 0, scrapedAt: OLD });
  const rounded = makeEntry({ source: 'rounded', followers: 5000, posts: 30, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(exact, rounded), exact, 'exact beats rounded');
});

test('CHAR 3c: incoming graph/exact upgrade wins over an older lower-tier existing', () => {
  const oldRounded = makeEntry({ source: 'rounded', followers: 5000, posts: 10, scrapedAt: OLD });
  const freshGraph = makeEntry({ source: 'graph', followers: 5100, posts: 0, scrapedAt: NEW });
  const freshExact = makeEntry({ source: 'exact', followers: 5100, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(oldRounded, freshGraph), freshGraph, 'fresh graph beats old rounded');
  assert.equal(choosePreferredEntry(oldRounded, freshExact), freshExact, 'fresh exact beats old rounded');
});

test('CHAR 3d: manual wins over og_likes and rounded (incoming or existing)', () => {
  const manual = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: OLD });
  const ogL = makeEntry({ source: 'og_likes', followers: 13000, posts: 20, scrapedAt: NEW });
  const rounded = makeEntry({ source: 'rounded', followers: 13000, posts: 20, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(manual, ogL), manual,    'manual beats og_likes');
  assert.equal(choosePreferredEntry(manual, rounded), manual,'manual beats rounded');
  assert.equal(choosePreferredEntry(ogL, manual), manual,    'og_likes does not beat manual when incoming');
  assert.equal(choosePreferredEntry(rounded, manual), manual,'rounded does not beat manual when incoming');
});

test('CHAR 3e: unknown is the lowest tier — any higher tier wins', () => {
  const unknown = makeEntry({ source: 'unknown', followers: 9000, posts: 20, scrapedAt: NEW });
  const rounded = makeEntry({ source: 'rounded', followers: 100, posts: 0, scrapedAt: OLD });
  assert.equal(choosePreferredEntry(unknown, rounded), rounded, 'rounded beats unknown');
});

// ---------------------------------------------------------------------------
// 4. og_likes band — above rounded, below manual/graph/exact
// ---------------------------------------------------------------------------

test('CHAR 4a: og_likes beats rounded (incoming og_likes upgrades an existing rounded)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 13000, posts: 5, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'og_likes', followers: 13659, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'og_likes should win over rounded');
});

test('CHAR 4b: og_likes beats rounded when existing — a newer rounded cannot clobber it', () => {
  const existing = makeEntry({ source: 'og_likes', followers: 13659, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 13000, posts: 30, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'existing og_likes must not be clobbered by a newer rounded with more posts');
});

test('CHAR 4c: og_likes loses to manual (og_likes cannot overwrite a manual override)', () => {
  const existing = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'og_likes', followers: 14000, posts: 5, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'manual must not be clobbered by og_likes');
});

test('CHAR 4d: og_likes loses to graph/exact (og_likes is not the real follower count)', () => {
  const existing = makeEntry({ source: 'graph', followers: 13659, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'og_likes', followers: 14000, posts: 5, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'graph must not be clobbered by og_likes');
});

test('CHAR 4e: same og_likes tier — post-count then scraped_at decide', () => {
  const fewer = makeEntry({ source: 'og_likes', followers: 13659, posts: 2, scrapedAt: NEW });
  const more = makeEntry({ source: 'og_likes', followers: 13000, posts: 10, scrapedAt: OLD });
  assert.equal(choosePreferredEntry(fewer, more), more, 'more posts wins within og_likes tier');

  const oldSame = makeEntry({ source: 'og_likes', followers: 13000, posts: 5, scrapedAt: OLD });
  const newSame = makeEntry({ source: 'og_likes', followers: 13659, posts: 5, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(oldSame, newSame), newSame,
    'equal posts → newer scraped_at wins within og_likes tier');
});

// ---------------------------------------------------------------------------
// 5. Manual override precedence — full guard matrix
// ---------------------------------------------------------------------------

test('CHAR 5a: manual is never clobbered by a newer rounded scrape with more posts', () => {
  const manual = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: OLD });
  const rounded = makeEntry({ source: 'rounded', followers: 13000, posts: 50, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(manual, rounded), manual);
});

test('CHAR 5b: manual is never clobbered by a drifted 0-follower scrape', () => {
  const manual = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: OLD });
  const drifted = makeEntry({ source: undefined, followers: 0, posts: 0, scrapedAt: NEW });
  // Zero-follower guard fires first; manual wins regardless.
  assert.equal(choosePreferredEntry(manual, drifted), manual);
});

test('CHAR 5c: a higher-tier (graph) incoming DOES displace manual when conditions allow', () => {
  // A graph-sourced entry with real data legitimately upgrades a manual override.
  // This is an intentional behavior — graph is the real follower count.
  const manual = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: OLD });
  const graph = makeEntry({ source: 'graph', followers: 14000, posts: 5, engagement: ENG, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(manual, graph), graph,
    'graph (tier 4) upgrades manual (tier 3) when the incoming has real data');
});

// ---------------------------------------------------------------------------
// 6. Exact / graph tie — both are tier 4; post-count and scraped_at decide
// ---------------------------------------------------------------------------

test('CHAR 6a: exact and graph rank equally — post-count breaks ties', () => {
  const exact10 = makeEntry({ source: 'exact', followers: 5000, posts: 10, scrapedAt: OLD });
  const graph5 = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(exact10, graph5), exact10, 'exact with more posts beats graph');
  assert.equal(choosePreferredEntry(graph5, exact10), exact10, 'graph with fewer posts loses to exact');
});

test('CHAR 6b: exact vs graph equal posts — newer scraped_at wins', () => {
  const exactOld = makeEntry({ source: 'exact', followers: 5000, posts: 5, scrapedAt: OLD });
  const graphNew = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(exactOld, graphNew), graphNew,
    'newer graph wins over older exact at the same post count');
});

test('CHAR 6c: two exact entries — the one with more posts wins', () => {
  const few = makeEntry({ source: 'exact', followers: 5000, posts: 2, scrapedAt: MID });
  const many = makeEntry({ source: 'exact', followers: 5000, posts: 15, scrapedAt: OLD });
  assert.equal(choosePreferredEntry(few, many), many,
    'incoming exact with more posts wins over existing exact with fewer');
});

// ---------------------------------------------------------------------------
// 7. All-zero / no-engagement guard
// ---------------------------------------------------------------------------

test('CHAR 7a: all-zero-engagement incoming (same tier + equal posts) does NOT clobber real engagement', () => {
  const existing = makeEntry({ source: 'graph', followers: 9000, posts: 5, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'graph', followers: 9000, posts: 5, engagement: ZERO, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'all-zero incoming must not overwrite non-zero existing engagement');
});

test('CHAR 7b: all-zero-engagement incoming with MORE posts still does not overwrite real engagement', () => {
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 3, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 9000, posts: 12, engagement: ZERO, scrapedAt: NEW });
  // Without the guard, 12 > 3 would let incoming win. The guard blocks it.
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'all-zero scrape with more posts still blocked by engagement guard');
});

test('CHAR 7c: empty posts array is NOT "all-zero engagement" — handled by post-count tiebreak', () => {
  // 0 posts never beats >0 on count; the guard does not fire for empty arrays.
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 8, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 5000, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'empty posts array does not beat a real posts array via the engagement guard');
});

test('CHAR 7d: an incoming with non-zero engagement is NOT blocked even if lower count than existing', () => {
  // The guard only fires for all-zero. Partial engagement passes through normal logic.
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 8, engagement: ENG, scrapedAt: NEW });
  const incoming = makeEntry({ source: 'rounded', followers: 5000, posts: 8, engagement: ENG, scrapedAt: OLD });
  // Same tier, same posts, existing has newer timestamp → existing wins. Guard not involved.
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

// ---------------------------------------------------------------------------
// 8. All-zero-engagement ESCAPE HATCH — a real reach gain IS accepted
// ---------------------------------------------------------------------------

test('CHAR 8a: all-zero-engagement incoming with HIGHER source tier is accepted (tier upgrade)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 5, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'graph', followers: 9500, posts: 5, engagement: ZERO, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'graph-tier incoming with zero engagement accepted due to stronger reach signal (higher tier)');
});

test('CHAR 8b: all-zero-engagement incoming with HIGHER follower count (same tier) is accepted', () => {
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 5, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 12000, posts: 5, engagement: ZERO, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'same-tier incoming with more followers + zero engagement accepted (real follower gain)');
});

test('CHAR 8c: all-zero-engagement incoming with SAME tier + SAME followers is BLOCKED (no real gain)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 5, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 9000, posts: 5, engagement: ZERO, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'no real gain in reach → engagement guard blocks the zero-engagement incoming');
});

// ---------------------------------------------------------------------------
// 9. Streaming-reach (monthly_listeners) signal handling
// ---------------------------------------------------------------------------

test('CHAR 9a: spotify update with blank followers but higher monthly_listeners is NOT frozen', () => {
  // Spotify labels follower-count as 'rounded' (no source) and puts its real
  // audience in monthly_listeners. The followers guard has a streaming escape:
  // if incoming.monthly_listeners is positive it is not blocked.
  const existing = makeEntry({ source: 'rounded', followers: 1200, monthlyListeners: 50000, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 0, monthlyListeners: 51000, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'streaming update with positive monthly_listeners must not be frozen by the followers guard');
});

test('CHAR 9b: a spotify update with 0 monthly_listeners AND 0 followers IS blocked', () => {
  const existing = makeEntry({ source: 'rounded', followers: 1200, monthlyListeners: 50000, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 0, monthlyListeners: 0, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'a drifted-zero spotify scrape (no real audience signal) is blocked');
});

test('CHAR 9c: isPositiveStreamingReach — surface-level unit check', () => {
  assert.equal(isPositiveStreamingReach({ monthly_listeners: 51000 }), true);
  assert.equal(isPositiveStreamingReach({ monthly_listeners: 0 }), false);
  assert.equal(isPositiveStreamingReach({ monthly_listeners: -1 }), false);
  assert.equal(isPositiveStreamingReach({}), false);
  assert.equal(isPositiveStreamingReach(null), false);
});

// ---------------------------------------------------------------------------
// 10. Zero / null followers guard
// ---------------------------------------------------------------------------

test('CHAR 10a: a newer 0-follower entry does NOT clobber a positive follower count', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 4, scrapedAt: OLD });
  const incoming = makeEntry({ source: undefined, followers: 0, posts: 4, scrapedAt: NEW });
  const result = choosePreferredEntry(existing, incoming);
  assert.equal(result, existing);
  assert.equal(result.followers, 5000);  // good data preserved
});

test('CHAR 10b: null followers on incoming is treated as no signal — existing is preserved', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 4, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'unknown', followers: null, posts: 4, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('CHAR 10c: a higher-tier incoming with null followers (failed graph fetch) is still blocked', () => {
  // The followers guard runs BEFORE the tier comparison. A graph-labelled entry
  // with no actual number cannot win over a real stored positive count.
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 0, scrapedAt: OLD });
  const failedGraph = makeEntry({ source: 'graph', followers: null, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, failedGraph), existing,
    'guard #1 runs before tier check — failed graph fetch cannot clobber real data');
});

test('CHAR 10d: isPositiveFollowers — surface-level unit check', () => {
  assert.equal(isPositiveFollowers({ followers: 5000 }), true);
  assert.equal(isPositiveFollowers({ followers: 0 }), false);
  assert.equal(isPositiveFollowers({ followers: null }), false);
  assert.equal(isPositiveFollowers({ followers: -1 }), false);
  assert.equal(isPositiveFollowers({}), false);
  assert.equal(isPositiveFollowers(null), false);
});

// ---------------------------------------------------------------------------
// 11. 0→N growth — the zero-follower guard must NOT freeze first writes
// ---------------------------------------------------------------------------

test('CHAR 11a: 0→N growth (existing followers=0) — incoming positive count is accepted', () => {
  const existing = makeEntry({ source: 'rounded', followers: 0, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 1500, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    '0→N growth path must not be blocked — existing is not positive so guard skips');
});

test('CHAR 11b: null-followers existing → incoming positive count is accepted', () => {
  const existing = makeEntry({ source: 'unknown', followers: null, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 1500, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('CHAR 11c: absent-followers existing → incoming positive count is accepted', () => {
  // An entry where the followers field was never set (older schema).
  const existing = { scraped_at: OLD, recent_posts: [] };
  const incoming = makeEntry({ source: 'rounded', followers: 1500, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

// ---------------------------------------------------------------------------
// 12. Legitimate follower decline to a still-positive number
// ---------------------------------------------------------------------------

test('CHAR 12a: a real follower drop to a still-positive count writes normally', () => {
  const existing = makeEntry({ source: 'graph', followers: 5000, posts: 3, engagement: ENG, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'graph', followers: 4800, posts: 3, engagement: ENG, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'a legitimate decline (still positive) must not be suppressed by the guard');
});

test('CHAR 12b: same-tier decline with fewer posts keeps the existing (post-count wins)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 10, scrapedAt: NEW });
  const incoming = makeEntry({ source: 'rounded', followers: 4800, posts: 3, scrapedAt: OLD });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'existing has more posts and newer timestamp — no reason to prefer the declined incoming');
});

// ---------------------------------------------------------------------------
// 13. Tie / equal-tier behavior and scraped_at corner cases
// ---------------------------------------------------------------------------

test('CHAR 13a: same tier, equal posts, equal scraped_at — existing wins the tie', () => {
  const existing = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: MID });
  const incoming = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: MID });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'a true tie resolves in favor of the existing entry (stability)');
});

test('CHAR 13b: same tier, equal posts, existing NEWER — existing wins', () => {
  const existing = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: NEW });
  const incoming = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: OLD });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('CHAR 13c: same tier, equal posts, incoming NEWER — incoming wins', () => {
  const existing = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'graph', followers: 5000, posts: 5, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('CHAR 13d: documented quirk — incoming missing scraped_at causes existing to lose', () => {
  // The scraped_at comparison is guarded by `existingScrapedAt && incomingScrapedAt`.
  // When incoming has no scraped_at the guard is falsy and control falls through to
  // `return incoming`. This is the current behavior; any change here must update this test.
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 5, scrapedAt: NEW });
  const incoming = { followers_source: 'rounded', followers: 5000, recent_posts: Array.from({ length: 5 }, (_, i) => ({ id: `q${i}` })), scraped_at: '' };
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'QUIRK: missing/empty scraped_at on incoming causes incoming to win (&&-guard short-circuit)');
});

test('CHAR 13e: same tier, existing MORE posts → existing wins regardless of timestamp', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 15, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: 5000, posts: 3, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'post-count tiebreak: existing with more posts wins even if incoming is newer');
});

test('CHAR 13f: same tier, incoming MORE posts → incoming wins regardless of timestamp', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 3, scrapedAt: NEW });
  const incoming = makeEntry({ source: 'rounded', followers: 5000, posts: 15, scrapedAt: OLD });
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'post-count tiebreak: incoming with more posts wins even if incoming is older');
});

// ---------------------------------------------------------------------------
// 14. followersQuality helper — unrecognized / absent sources treated as rounded
// ---------------------------------------------------------------------------

test('CHAR 14a: followersQuality — missing source field is treated as rounded', () => {
  assert.equal(followersQuality({ followers: 100 }), SOURCE_RANK.rounded);
  assert.equal(followersQuality({ followers_source: null }), SOURCE_RANK.rounded);
});

test('CHAR 14b: followersQuality — explicit "unknown" is tier 0', () => {
  assert.equal(followersQuality({ followers_source: 'unknown' }), SOURCE_RANK.unknown);
});

test('CHAR 14c: followersQuality — unrecognized string is treated as rounded (not 0)', () => {
  assert.equal(followersQuality({ followers_source: 'something-new' }), SOURCE_RANK.rounded);
  assert.equal(followersQuality({ followers_source: 'api_v3' }), SOURCE_RANK.rounded);
});

test('CHAR 14d: recentPostCount — non-array recent_posts counts as 0', () => {
  assert.equal(recentPostCount({ recent_posts: null }), 0);
  assert.equal(recentPostCount({ recent_posts: undefined }), 0);
  assert.equal(recentPostCount({ recent_posts: 'nope' }), 0);
  assert.equal(recentPostCount({}), 0);
  assert.equal(recentPostCount({ recent_posts: [{}, {}] }), 2);
});

// ---------------------------------------------------------------------------
// 15. hasStrongerReachSignal — internal escape-hatch helper
// ---------------------------------------------------------------------------

test('CHAR 15a: hasStrongerReachSignal — higher tier is always a stronger signal', () => {
  const graph = makeEntry({ source: 'graph', followers: 5000 });
  const rounded = makeEntry({ source: 'rounded', followers: 5000 });
  assert.equal(hasStrongerReachSignal(graph, rounded), true,
    'graph > rounded tier counts as a stronger reach signal');
  assert.equal(hasStrongerReachSignal(rounded, graph), false,
    'rounded is NOT a stronger signal than graph');
});

test('CHAR 15b: hasStrongerReachSignal — same tier, higher follower count is stronger', () => {
  const high = makeEntry({ source: 'rounded', followers: 12000 });
  const low = makeEntry({ source: 'rounded', followers: 9000 });
  assert.equal(hasStrongerReachSignal(high, low), true);
  assert.equal(hasStrongerReachSignal(low, high), false);
});

test('CHAR 15c: hasStrongerReachSignal — same tier, same followers: NOT stronger', () => {
  const a = makeEntry({ source: 'rounded', followers: 9000 });
  const b = makeEntry({ source: 'rounded', followers: 9000 });
  assert.equal(hasStrongerReachSignal(a, b), false,
    'equal tier + equal followers = no stronger signal (guard must not suppress)');
});

test('CHAR 15d: hasStrongerReachSignal — higher monthly_listeners is a stronger streaming signal', () => {
  const moreListeners = makeEntry({ source: 'rounded', followers: 0, monthlyListeners: 51000 });
  const fewerListeners = makeEntry({ source: 'rounded', followers: 0, monthlyListeners: 50000 });
  assert.equal(hasStrongerReachSignal(moreListeners, fewerListeners), true,
    'more monthly_listeners is a stronger streaming reach signal');
});

// ---------------------------------------------------------------------------
// 16. Oversized-value / edge conditions (scraper failure simulation)
// ---------------------------------------------------------------------------

test('CHAR 16a: very large follower counts (overflow boundary) are handled correctly', () => {
  // Number.MAX_SAFE_INTEGER should be accepted as a valid positive followers count.
  const existing = makeEntry({ source: 'rounded', followers: 100, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'graph', followers: Number.MAX_SAFE_INTEGER, posts: 0, scrapedAt: NEW });
  const result = choosePreferredEntry(existing, incoming);
  assert.equal(result, incoming, 'MAX_SAFE_INTEGER follower count is valid and wins on tier');
  assert.equal(result.followers, Number.MAX_SAFE_INTEGER);
});

test('CHAR 16b: Infinity as followers is treated as non-finite and blocked by the followers guard', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: Infinity, posts: 0, scrapedAt: NEW });
  // finitePositive(Infinity) returns null → same as 0 → blocked by followers guard
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'Infinity followers is non-finite → treated as no signal → blocked');
});

test('CHAR 16c: NaN as followers is treated as no signal and blocked', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 0, scrapedAt: OLD });
  const incoming = makeEntry({ source: 'rounded', followers: NaN, posts: 0, scrapedAt: NEW });
  assert.equal(choosePreferredEntry(existing, incoming), existing,
    'NaN followers → blocked by followers guard');
});

test('CHAR 16d: huge post array (simulated over-scrape) does not break post-count tiebreak', () => {
  const HN = 10000;
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 5, scrapedAt: NEW });
  const incoming = makeEntry({ source: 'rounded', followers: 5000, posts: HN, scrapedAt: OLD });
  // incoming has more posts → incoming wins (post count tiebreak)
  assert.equal(choosePreferredEntry(existing, incoming), incoming,
    'a huge post-count (over-scrape) still wins the post-count tiebreak when legitimate');
  assert.equal(recentPostCount(incoming), HN);
});

test('CHAR 16e: malformed entry (missing recent_posts key) does not crash — treats as 0 posts', () => {
  const existing = { scraped_at: OLD, followers: 5000, followers_source: 'rounded' };
  const incoming = { scraped_at: NEW, followers: 5000, followers_source: 'rounded' };
  // Both have no recent_posts; incoming is newer → incoming wins
  const result = choosePreferredEntry(existing, incoming);
  assert.equal(result, incoming, 'entries without recent_posts are handled gracefully');
});

test('CHAR 16f: malformed engagement — a post with string "likes" counts toward totalEngagement', () => {
  // Scraper output occasionally includes string-typed numbers. The postEngagement
  // helper calls Number(v); a numeric string like "40" should be treated as 40.
  const entryWithStringEngagement = makeEntry({ source: 'rounded', followers: 5000, posts: 1, scrapedAt: OLD });
  entryWithStringEngagement.recent_posts[0].likes = '40';
  assert.equal(totalEngagement(entryWithStringEngagement), 40,
    'string-typed engagement values are coerced to numbers by postEngagement');
  assert.equal(hasNonZeroEngagement(entryWithStringEngagement), true);
});

test('CHAR 16g: isAllZeroEngagement — empty array is NOT all-zero', () => {
  // Documented contract: empty array => post-count guard handles it, not engagement guard.
  const empty = makeEntry({ source: 'rounded', followers: 5000, posts: 0 });
  assert.equal(isAllZeroEngagement(empty), false,
    'empty posts array is not "all zero" — it is "no data"');
});
