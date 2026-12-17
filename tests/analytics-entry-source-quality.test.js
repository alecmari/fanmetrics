// Unit tests for the 3.2.0 quality-aware choosePreferredEntry — Gemini B.1.
//
// A newer rounded entry must not overwrite an older graph/manual entry just
// because it happens to carry more posts.

const { test } = require('node:test');
const assert = require('node:assert');

const {
  choosePreferredEntry,
  followersQuality,
  SOURCE_RANK,
} = require('../electron/store/shared/analytics-entry');

function entry({ source = 'rounded', posts = 0, scrapedAt = '2026-05-20T00:00:00Z' } = {}) {
  return {
    followers: 100,
    followers_source: source,
    scraped_at: scrapedAt,
    recent_posts: Array.from({ length: posts }, (_, i) => ({ id: `p${i}` })),
  };
}

test('SOURCE_RANK is graph > manual > rounded > unknown', () => {
  assert.ok(SOURCE_RANK.graph > SOURCE_RANK.manual);
  assert.ok(SOURCE_RANK.manual > SOURCE_RANK.rounded);
  assert.ok(SOURCE_RANK.rounded > SOURCE_RANK.unknown);
});

test('followersQuality: legacy entry (no source) is treated as rounded', () => {
  assert.equal(followersQuality({ followers: 100 }), SOURCE_RANK.rounded);
});

test('graph entry wins over a newer rounded entry with more posts (B.1)', () => {
  const existing = entry({ source: 'graph', posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'rounded', posts: 10, scrapedAt: '2026-05-20T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('manual entry wins over a newer rounded entry', () => {
  const existing = entry({ source: 'manual', posts: 0 });
  const incoming = entry({ source: 'rounded', posts: 5 });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('newer graph entry takes over an older rounded one', () => {
  const existing = entry({ source: 'rounded', posts: 5, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'graph', posts: 0, scrapedAt: '2026-05-20T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('within the same quality tier, post-count tie-breaks (preserves old behaviour)', () => {
  const existing = entry({ source: 'rounded', posts: 10 });
  const incoming = entry({ source: 'rounded', posts: 3 });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('within the same quality tier, equal post counts: scraped_at decides', () => {
  const existing = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-20T00:00:00Z' });
  const incoming = entry({ source: 'graph', posts: 5, scrapedAt: '2026-05-19T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('null inputs are tolerated (returns the non-null entry)', () => {
  const e = entry();
  assert.equal(choosePreferredEntry(null, e), e);
  assert.equal(choosePreferredEntry(e, null), e);
});

test('unknown is the lowest tier — anything else wins', () => {
  const existing = entry({ source: 'unknown', posts: 10 });
  const incoming = entry({ source: 'rounded', posts: 0 });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

// Iteration 11 (deep audit): TikTok labels its API-derived followers as
// 'exact', not 'graph'. The rank table must rank 'exact' equal to 'graph'
// (both are API-exact integers) so a stale `rounded` entry on a compound
// TikTok platform does not silently outrank the fresh `exact` value.
test('exact (TikTok) and graph (Facebook) rank equally — both are API-exact', () => {
  assert.equal(SOURCE_RANK.exact, SOURCE_RANK.graph);
});

test('TikTok exact entry wins over a newer rounded entry', () => {
  const existing = entry({ source: 'exact', posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'rounded', posts: 20, scrapedAt: '2026-05-20T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('TikTok exact entry does NOT lose to graph (same quality tier)', () => {
  // Same quality → falls back to post-count then scraped_at. exact has more
  // posts so it should win.
  const existing = entry({ source: 'exact', posts: 10 });
  const incoming = entry({ source: 'graph', posts: 5 });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});
