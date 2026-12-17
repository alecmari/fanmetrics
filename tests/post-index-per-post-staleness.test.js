// Regression: the skip-cache must age PER POST, not off a shared snapshot timestamp.
//
// Bug: the postIndex stamped every post with the snapshot's `scraped_at`. Since
// followers/snapshot scrapes run every ~10 min, every known post looked "captured
// minutes ago" → the freshness gate always hit → posts reused stale metrics and froze
// at their first-enriched value forever. Fix: each post carries its OWN `lastEnrichedAt`
// (advanced only on a real fetch), and buildPostIndexFromRecent uses that per post.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildPostIndexFromRecent, postCacheHit, finalizeRecentPosts, POST_CACHE_MAX_AGE_MS,
} = require('../src/scrapers/custom-scraper-helpers');

const agoIso = (ms) => new Date(Date.now() - ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;

test('finalizeRecentPosts preserves per-post lastEnrichedAt through normalize', () => {
  const stamp = agoIso(DAY);
  const [out] = finalizeRecentPosts([
    { id: 'p1', likes: 10, comments: 1, views: 100, url: 'https://x/p/p1', lastEnrichedAt: stamp },
  ]);
  assert.equal(out.lastEnrichedAt, stamp);
});

test('finalizeRecentPosts keeps the LATER stamp when merging duplicate ids', () => {
  const older = agoIso(3 * DAY);
  const newer = agoIso(1 * DAY);
  const [out] = finalizeRecentPosts([
    { id: 'p1', likes: 10, url: 'https://x/p/p1', lastEnrichedAt: older },
    { id: 'p1', likes: 12, url: 'https://x/p/p1', lastEnrichedAt: newer },
  ]);
  assert.equal(out.lastEnrichedAt, newer);
});

test('buildPostIndexFromRecent uses each post\'s own lastEnrichedAt as lastCaptured', () => {
  const fresh = agoIso(1 * 60 * 60 * 1000); // 1h ago
  const stale = agoIso(2 * DAY); // 2 days ago
  const idx = buildPostIndexFromRecent([
    { id: 'freshPost', likes: 50, comments: 2, views: 900, lastEnrichedAt: fresh },
    { id: 'stalePost', likes: 50, comments: 2, views: 900, lastEnrichedAt: stale },
    { id: 'legacyPost', likes: 50, comments: 2, views: 900 }, // no stamp → null
  ]);
  assert.equal(idx.freshPost.lastCaptured, fresh);
  assert.equal(idx.stalePost.lastCaptured, stale);
  assert.equal(idx.legacyPost.lastCaptured, null);
  // The freshness gate then re-enriches the stale + legacy posts, skips the fresh one.
  assert.ok(postCacheHit(idx, 'freshPost'), 'recently-enriched post → cache hit (skip visit)');
  assert.equal(postCacheHit(idx, 'stalePost'), null, '>24h since enrich → miss (re-enrich)');
  assert.equal(postCacheHit(idx, 'legacyPost'), null, 'no per-post stamp → miss (re-enrich)');
});

test('per-post stamp defeats the freeze: a post stays stale-able even when the snapshot is recent', () => {
  // Simulates the bug scenario: the post was truly enriched 25h ago, but snapshots ran
  // minutes ago. With per-post stamps the post is correctly a MISS (must re-enrich),
  // whereas the old shared-snapshot stamp would have made it a (wrong) hit.
  const idx = buildPostIndexFromRecent([
    { id: 'lucia', likes: 104, comments: 3, views: 5000, lastEnrichedAt: agoIso(25 * 60 * 60 * 1000) },
  ]);
  assert.equal(postCacheHit(idx, 'lucia'), null);
});

test('buildPostIndexFromRecent returns null for empty/garbage input', () => {
  assert.equal(buildPostIndexFromRecent([]), null);
  assert.equal(buildPostIndexFromRecent(null), null);
  assert.equal(buildPostIndexFromRecent([{ notapost: true }]), null);
});
