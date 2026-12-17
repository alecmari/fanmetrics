'use strict';

// Stage 1 (hardening, KEYSTONE) — adversarial coverage of the choosePreferredEntry
// no-clobber guards. Every case in the Stage 1 validation gate is pinned here,
// AND every "legitimate path the guard must NOT block" (hardening rule #4).
//
// choosePreferredEntry returns the chosen entry object by reference identity, so
// assertions compare against `existing` / `incoming` directly.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  choosePreferredEntry,
  isPositiveFollowers,
  isPositiveStreamingReach,
  totalEngagement,
  isAllZeroEngagement,
  hasNonZeroEngagement,
} = require('../electron/store/shared/analytics-entry');

function makeEntry({
  source,            // followers_source; omit to leave unset (-> rounded tier)
  followers,         // number | null; omit to leave the field absent
  monthlyListeners,  // number; omit to leave absent
  posts = 0,         // number of synthesized recent_posts
  engagement = null, // { likes, comments, views, shares } applied to every post
  scrapedAt = '2026-05-20T00:00:00Z',
} = {}) {
  const e = { scraped_at: scrapedAt };
  if (followers !== undefined) e.followers = followers;
  if (source !== undefined) e.followers_source = source;
  if (monthlyListeners !== undefined) e.monthly_listeners = monthlyListeners;
  e.recent_posts = Array.from({ length: posts }, (_, i) => ({ id: `p${i}`, ...(engagement || {}) }));
  return e;
}

const ENG = { likes: 40, comments: 3, views: 200, shares: 1 };
const ZERO = { likes: 0, comments: 0, views: 0, shares: 0 };

// ---------------------------------------------------------------------------
// Helper-level sanity (the building blocks of the guards)
// ---------------------------------------------------------------------------

test('helpers: isPositiveFollowers / streaming / engagement classification', () => {
  assert.equal(isPositiveFollowers({ followers: 5000 }), true);
  assert.equal(isPositiveFollowers({ followers: 0 }), false);
  assert.equal(isPositiveFollowers({ followers: null }), false);
  assert.equal(isPositiveFollowers({}), false);
  assert.equal(isPositiveStreamingReach({ monthly_listeners: 51000 }), true);
  assert.equal(isPositiveStreamingReach({ monthly_listeners: 0 }), false);
  assert.equal(isPositiveStreamingReach({}), false);
  assert.equal(totalEngagement(makeEntry({ posts: 3, engagement: ENG })), (40 + 3 + 200 + 1) * 3);
  assert.equal(isAllZeroEngagement(makeEntry({ posts: 3, engagement: ZERO })), true);
  assert.equal(isAllZeroEngagement(makeEntry({ posts: 0 })), false, 'empty array is NOT all-zero');
  assert.equal(hasNonZeroEngagement(makeEntry({ posts: 3, engagement: ENG })), true);
});

// ---------------------------------------------------------------------------
// GATE: legitimate paths the guard must NOT block
// ---------------------------------------------------------------------------

test('0->N growth: a brand-new account gaining followers writes (existing followers 0)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 0, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'rounded', followers: 1500, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('0->N growth from a prior unknown (null followers) writes', () => {
  const existing = makeEntry({ source: 'unknown', followers: null, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'rounded', followers: 1500, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('legitimate decline to a still-positive number writes (real follower drop)', () => {
  const existing = makeEntry({ source: 'graph', followers: 5000, posts: 3, engagement: ENG, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'graph', followers: 4800, posts: 3, engagement: ENG, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('first-ever entry: nothing to clobber, must write — even with 0 followers', () => {
  const incoming = makeEntry({ source: 'rounded', followers: 0, posts: 0 });
  assert.equal(choosePreferredEntry(null, incoming), incoming);
  assert.equal(choosePreferredEntry(undefined, incoming), incoming);
});

test('precedence intact: exact beats rounded and graph beats rounded (both positive)', () => {
  const roundedNewer = makeEntry({ source: 'rounded', followers: 5100, posts: 30, scrapedAt: '2026-05-28T00:00:00Z' });
  const exact = makeEntry({ source: 'exact', followers: 5000, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const graph = makeEntry({ source: 'graph', followers: 5000, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  assert.equal(choosePreferredEntry(exact, roundedNewer), exact);
  assert.equal(choosePreferredEntry(graph, roundedNewer), graph);
});

test('empty incoming posts array does NOT clobber existing posts (0 never beats >0 on count)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 8, engagement: ENG, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'rounded', followers: 5000, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('same-day re-scrape ties resolve as before: fuller wins, equal-count newer wins', () => {
  const fullerOld = makeEntry({ source: 'rounded', followers: 5000, posts: 20, engagement: ENG, scrapedAt: '2026-05-20T12:05:00Z' });
  const thinNew = makeEntry({ source: 'rounded', followers: 5000, posts: 8, engagement: ENG, scrapedAt: '2026-05-20T12:10:00Z' });
  assert.equal(choosePreferredEntry(fullerOld, thinNew), fullerOld);

  const sameOld = makeEntry({ source: 'rounded', followers: 5000, posts: 20, engagement: ENG, scrapedAt: '2026-05-20T12:05:00Z' });
  const sameNew = makeEntry({ source: 'rounded', followers: 5000, posts: 20, engagement: ENG, scrapedAt: '2026-05-20T12:10:00Z' });
  assert.equal(choosePreferredEntry(sameOld, sameNew), sameNew);
});

test('manual override is never clobbered by a rounded scrape (positive incoming)', () => {
  const manual = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const rounded = makeEntry({ source: 'rounded', followers: 13000, posts: 30, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(manual, rounded), manual);
});

test('streaming: a legit monthly_listeners update with blank followers is NOT frozen', () => {
  // Mirrors the spotify scraper output: blank followers (no source -> rounded
  // tier, NOT "unknown"), real monthly_listeners. Must update, not freeze.
  const existing = makeEntry({ source: 'rounded', followers: 1200, monthlyListeners: 50000, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'rounded', followers: 0, monthlyListeners: 51000, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

// ---------------------------------------------------------------------------
// GATE: clobbers the guard MUST block
// ---------------------------------------------------------------------------

test('a newer 0-follower scrape does NOT clobber a positive follower count', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 4, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: undefined, followers: 0, posts: 4, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('a null/unknown-follower scrape does NOT clobber a positive follower count', () => {
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 4, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'unknown', followers: null, posts: 4, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('a HIGHER-tier incoming with null followers (failed graph fetch) cannot clobber a positive existing', () => {
  // Guard #1 runs before the tier comparison, so even a 'graph'-labelled entry
  // with no actual number cannot win over a real stored count.
  const existing = makeEntry({ source: 'rounded', followers: 5000, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const failedGraph = makeEntry({ source: 'graph', followers: null, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, failedGraph), existing);
});

test('an all-zero-engagement scrape does NOT overwrite prior non-zero engagement (same tier, same followers)', () => {
  const existing = makeEntry({ source: 'graph', followers: 9000, posts: 5, engagement: ENG, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'graph', followers: 9000, posts: 5, engagement: ZERO, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('an all-zero-engagement scrape with MORE posts still does not overwrite prior non-zero engagement', () => {
  // Without guard #2 the higher post-count would win. The guard blocks it.
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 3, engagement: ENG, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'rounded', followers: 9000, posts: 12, engagement: ZERO, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('manual override is never clobbered by a drifted 0-follower scrape', () => {
  const manual = makeEntry({ source: 'manual', followers: 13659, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const drifted = makeEntry({ source: undefined, followers: 0, posts: 0, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(manual, drifted), manual);
});

// ---------------------------------------------------------------------------
// GATE: the engagement guard's escape hatch — a real reach gain is NOT suppressed
// ---------------------------------------------------------------------------

test('all-zero-engagement incoming with a STRONGER follower signal is accepted (no suppression of a real gain)', () => {
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 5, engagement: ENG, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'graph', followers: 9500, posts: 5, engagement: ZERO, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('all-zero-engagement incoming with a higher follower COUNT (same tier) is accepted', () => {
  const existing = makeEntry({ source: 'rounded', followers: 9000, posts: 5, engagement: ENG, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = makeEntry({ source: 'rounded', followers: 12000, posts: 5, engagement: ZERO, scrapedAt: '2026-05-28T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

// ---------------------------------------------------------------------------
// IG-VAL-2 (WU-B1): clobber-guard — graph entry does NOT lose to a same-day rounded
// TRACK-B §3.1 + instagram.md §8 trap: if followers_source is missing or 'rounded'
// on an incoming entry, it must NOT overwrite a 'graph' (rank-4) existing entry.
// This is the test the spec pins in tests/analytics-entry-clobber-guard.test.js.
// ---------------------------------------------------------------------------

test('IG-VAL-2: same-day rounded entry does NOT clobber existing graph entry', () => {
  // Simulates a re-scrape that runs both an API (graph) and a stale rounded path
  // on the same date. The graph entry must win.
  const graphEntry = makeEntry({
    source: 'graph',
    followers: 45230,
    posts: 3,
    engagement: ENG,
    scrapedAt: '2026-06-10T10:00:00Z',
  });
  const roundedEntry = makeEntry({
    source: 'rounded',
    followers: 45000, // rounded value from og:meta tag
    posts: 5,         // even with MORE posts, rounded must lose to graph
    engagement: ENG,
    scrapedAt: '2026-06-10T11:00:00Z', // newer timestamp
  });
  // graph (rank 4) must beat rounded (rank 1) regardless of post count or recency
  assert.equal(choosePreferredEntry(graphEntry, roundedEntry), graphEntry,
    'graph entry must win over same-day rounded entry (the §8 trap)');
  // Symmetry: graph incoming also wins over rounded existing
  assert.equal(choosePreferredEntry(roundedEntry, graphEntry), graphEntry,
    'graph entry must win regardless of argument order');
});

test('IG-VAL-2: graph entry wins over rounded even with null followers (guards run first)', () => {
  // The clobber-guard (guard #1: null-followers) runs before the tier comparison.
  // A graph entry with null followers must NOT beat a rounded entry with real followers.
  const roundedWithFollowers = makeEntry({
    source: 'rounded',
    followers: 45000,
    posts: 3,
    engagement: ENG,
    scrapedAt: '2026-06-10T10:00:00Z',
  });
  const graphNullFollowers = makeEntry({
    source: 'graph',
    followers: null, // Graph call succeeded but returned null
    posts: 0,
    scrapedAt: '2026-06-10T11:00:00Z',
  });
  // Guard #1 (null-followers) fires before the tier comparison:
  // a graph entry with null followers cannot clobber a real positive count.
  assert.equal(choosePreferredEntry(roundedWithFollowers, graphNullFollowers), roundedWithFollowers,
    'null-follower graph entry must not clobber a positive rounded entry (guard #1)');
});

test('IG-VAL-2: graph with real positive followers beats rounded on same day', () => {
  // The happy-path: a real API-sourced graph entry with followers wins.
  const existing = makeEntry({
    source: 'rounded',
    followers: 44000,
    posts: 8,
    engagement: ENG,
    scrapedAt: '2026-06-09T10:00:00Z',
  });
  const graphIncoming = makeEntry({
    source: 'graph',
    followers: 45230,
    posts: 3,
    engagement: ENG,
    scrapedAt: '2026-06-10T10:00:00Z',
  });
  assert.equal(choosePreferredEntry(existing, graphIncoming), graphIncoming,
    'graph incoming with positive followers must win over existing rounded');
});
