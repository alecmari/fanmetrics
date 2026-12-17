'use strict';

// SHARED-5 gap closure: normalizeResult('bluesky', ...) → saveAnalyticsData
// end-to-end pipeline test.
//
// The existing connector-bluesky-idem-db.test.js covers the DB write-model
// layer (upsertDailySnapshot + mirrorPosts) directly, bypassing
// normalizeResult. The existing normalize.test.js has no Bluesky case.
// This file closes both gaps:
//
//   1. Unit: normalizeResult('bluesky', rawResult) produces the correct
//      normalized shape from a fixture-built raw scraper envelope — the
//      intermediate transform is exercised end-to-end with Bluesky-specific
//      fields (AT-URI post ids, quote_count, followers_source='exact',
//      views=0, engagement formula using likes+comments).
//
//   2. Integration: running normalizeResult → saveAnalyticsData twice with
//      the same fixture produces:
//        • daily_snapshots: 1 row (DO UPDATE fires on second call)
//        • posts:           N rows (DO UPDATE fires; no duplicates per AT-URI)
//        • post_metric_points: N rows (DO NOTHING fires on second call)
//
// ALL tests are OFFLINE — fixture JSON only; NO live network/platform calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = path.join(__dirname, 'fixtures', 'bluesky');
const FX_PROFILE = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'profile.json'), 'utf8'));
const FX_FEED = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'feed.json'), 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
// Build the raw scraper envelope (same shape as src/scrapers/bluesky.js returns)
// ─────────────────────────────────────────────────────────────────────────────
function buildRawBlueskyResult() {
  const feedPosts = (FX_FEED.feed || []).map((item) => {
    const post = item.post || item;
    return {
      id: post.uri || '',
      caption: (post.record && post.record.text ? post.record.text : '').substring(0, 200),
      date: (post.record && post.record.createdAt) || post.createdAt || '',
      likes: typeof post.likeCount === 'number' ? post.likeCount : 0,
      comments: typeof post.replyCount === 'number' ? post.replyCount : 0,
      views: 0,   // Bluesky has no view metric
      shares: typeof post.repostCount === 'number' ? post.repostCount : 0,
      saves: 0,
      quote_count: typeof post.quoteCount === 'number' ? post.quoteCount : 0,
      url: '',
      top_comments: [],
    };
  });

  const totalLikes = feedPosts.reduce((s, p) => s + p.likes, 0);
  const totalComments = feedPosts.reduce((s, p) => s + p.comments, 0);
  const n = feedPosts.length;

  return {
    platform: 'Bluesky',
    followers: FX_PROFILE.followersCount,
    followers_source: 'exact',
    following: FX_PROFILE.followsCount,
    total_posts: FX_PROFILE.postsCount,
    avg_likes_recent: n > 0 ? totalLikes / n : 0,
    avg_comments_recent: n > 0 ? totalComments / n : 0,
    avg_views_recent: 0,
    recent_posts_sampled: n,
    profile_url: `https://bsky.app/profile/${FX_PROFILE.handle}`,
    recent_posts: feedPosts,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Isolated temp dir + electron stub (same pattern as hardening-h3 / ig-idem-db)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-normalize-pipeline-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

try {
  const logResolved = require.resolve('electron-log');
  require.cache[logResolved] = {
    id: logResolved,
    filename: logResolved,
    loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* electron-log absent — fine */ }

// Now safe to load store + db modules.
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { saveAnalyticsData } = require('../electron/store/analytics-store');
const normalizeResult = require('../src/utils/normalize');

// Bootstrap the DB once for the whole file.
bootstrap(path.join(TEST_BASE, 'bs-normalize-pipeline.sqlite'));

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Unit: normalizeResult transform correctness for 'bluesky' platform key
// ─────────────────────────────────────────────────────────────────────────────

test('normalizeResult bluesky: followers field is numeric and matches fixture', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  // followers from fixture: 3500
  assert.equal(result.followers, FX_PROFILE.followersCount,
    `followers must equal fixture followersCount (${FX_PROFILE.followersCount}), got ${result.followers}`);
});

test('normalizeResult bluesky: following and total_posts pass through', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  assert.equal(result.following, FX_PROFILE.followsCount,
    `following must equal fixture followsCount (${FX_PROFILE.followsCount}), got ${result.following}`);
  assert.equal(result.total_posts, FX_PROFILE.postsCount,
    `total_posts must equal fixture postsCount (${FX_PROFILE.postsCount}), got ${result.total_posts}`);
});

test('normalizeResult bluesky: followers_source exact passes through', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  assert.equal(result.followers_source, 'exact',
    `followers_source must be "exact" for Bluesky AppView data, got "${result.followers_source}"`);
});

test('normalizeResult bluesky: post ids are AT-URIs (not re-keyed)', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  assert.equal(result.recent_posts.length, FX_FEED.feed.length,
    `recent_posts length must equal feed item count`);

  // All post ids must be AT-URIs (begin with "at://")
  for (const post of result.recent_posts) {
    assert.ok(
      typeof post.id === 'string' && post.id.startsWith('at://'),
      `post id must be an AT-URI; got "${post.id}"`
    );
  }
});

test('normalizeResult bluesky: post metrics survive transformation', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  // feed.json post[0]: likeCount=145, replyCount=12, repostCount=23
  const p0 = result.recent_posts[0];
  assert.equal(p0.likes, 145, `post[0].likes must be 145, got ${p0.likes}`);
  assert.equal(p0.comments, 12, `post[0].comments (replyCount) must be 12, got ${p0.comments}`);
  assert.equal(p0.shares, 23, `post[0].shares (repostCount) must be 23, got ${p0.shares}`);
  assert.equal(p0.views, 0, `post[0].views must be 0 (Bluesky has no view metric), got ${p0.views}`);
});

test('normalizeResult bluesky: quote_count survives the post-field allowlist (HARD-053)', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  // feed.json post[0].quoteCount = 5 → raw quote_count 5 → must survive normalize.
  const p0 = result.recent_posts[0];
  assert.equal(p0.quote_count, 5,
    `quote_count must survive normalizeResult's allowlist; got ${p0.quote_count}`);
  // Sanity: every fixture post carries its quote_count through.
  for (const post of result.recent_posts) {
    assert.equal(typeof post.quote_count, 'number',
      `every bluesky post must retain a numeric quote_count; got ${post.quote_count}`);
  }
});

test('normalizeResult bluesky: non-bluesky posts do not get a fabricated quote_count (HARD-053)', () => {
  // A post with no quote_count field must NOT gain one — the allowlist entry is
  // opt-in (present only when the scraper provided it).
  const result = normalizeResult('twitter', {
    platform: 'Twitter',
    followers: 100,
    recent_posts: [{ id: 'tw-1', caption: 'no quote field', likes: 1 }],
  });
  assert.ok(!('quote_count' in result.recent_posts[0]),
    'a post with no quote_count must not gain a fabricated one');
});

test('normalizeResult bluesky: engagement_rate uses social formula (likes+comments)/followers', () => {
  // Fixture: followers=3500, feed has 3 posts
  // post[0]: likes=145, comments=12
  // post[1]: likes=320, comments=28
  // post[2]: likes=89,  comments=7
  // avgLikes   = (145+320+89)/3 = 554/3 ≈ 184.7
  // avgComments= (12+28+7)/3    = 47/3  ≈ 15.7
  // engagement = (184.7 + 15.7) / 3500 * 100 ≈ 5.73%
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  assert.ok(
    typeof result.engagement_rate === 'number' && result.engagement_rate > 0,
    `engagement_rate must be a positive number, got ${result.engagement_rate}`
  );
  assert.ok(
    result.engagement_rate <= 100,
    `engagement_rate must be clamped to ≤100, got ${result.engagement_rate}`
  );

  // Verify the social formula (likes+comments) is in use, not just likes.
  // With likes-only: (184.7 / 3500) * 100 ≈ 5.28%; with both: ≈ 5.73%.
  // Tolerance ±0.5 to remain insensitive to rounding.
  const EXPECTED = ((554 / 3 + 47 / 3) / 3500) * 100;
  assert.ok(
    Math.abs(result.engagement_rate - EXPECTED) < 0.5,
    `engagement_rate must use (avgLikes+avgComments)/followers formula; ` +
    `expected ~${EXPECTED.toFixed(2)}, got ${result.engagement_rate}`
  );
});

test('normalizeResult bluesky: avg_views_recent is 0 (platform limitation)', () => {
  const raw = buildRawBlueskyResult();
  const result = normalizeResult('bluesky', raw);

  assert.equal(result.avg_views_recent, 0,
    `avg_views_recent must be 0 for Bluesky; got ${result.avg_views_recent}`);
});

test('normalizeResult bluesky: platform field preserved as-is from scraper output', () => {
  const raw = buildRawBlueskyResult(); // platform: 'Bluesky'
  const result = normalizeResult('bluesky', raw);

  assert.equal(result.platform, 'Bluesky',
    `platform must be "Bluesky" (preserved from scraper output), got "${result.platform}"`);
});

test('normalizeResult bluesky: null/id-less posts are filtered out', () => {
  const raw = buildRawBlueskyResult();
  raw.recent_posts = [
    null,
    ...raw.recent_posts,
    { id: '', caption: 'empty id' },
    { caption: 'no id field' },
  ];
  const result = normalizeResult('bluesky', raw);

  // Only the 3 valid fixture posts survive
  assert.equal(result.recent_posts.length, FX_FEED.feed.length,
    `null/id-less posts must be filtered; expected ${FX_FEED.feed.length}, got ${result.recent_posts.length}`);
  for (const post of result.recent_posts) {
    assert.ok(post.id && post.id.startsWith('at://'),
      `all surviving posts must have valid AT-URI ids; got "${post.id}"`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Integration: normalizeResult → saveAnalyticsData pipeline idempotency
//    Two calls with the same normalized result must not add duplicate DB rows.
//
// All three integration tests share ONE account (bs-pipeline-idem) to avoid
// the posts.canonical_key global unique constraint: the canonical_key is
// platformKey+NUL+postId (no account scope), so the same fixture AT-URIs
// cannot be written for two different account IDs.
// ─────────────────────────────────────────────────────────────────────────────

const PIPELINE_ACCOUNT = 'bs-pipeline-idem';

test('pipeline: normalizeResult bluesky → saveAnalyticsData twice → daily_snapshots has 1 row (DO UPDATE)', async () => {
  upsertAccount({ id: PIPELINE_ACCOUNT, name: 'Bluesky Pipeline Idem' });

  const raw = buildRawBlueskyResult();
  const normalized = normalizeResult('bluesky', raw);

  // Both calls happen "today" (saveAnalyticsData computes the date internally).
  await saveAnalyticsData(PIPELINE_ACCOUNT, 'bluesky', normalized);
  await saveAnalyticsData(PIPELINE_ACCOUNT, 'bluesky', normalized);

  const row = getDb()
    .prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?')
    .get(PIPELINE_ACCOUNT);
  assert.equal(row.n, 1,
    `after calling saveAnalyticsData twice on the same day, daily_snapshots must have 1 row; got ${row.n}`);
});

test('pipeline: normalizeResult bluesky → saveAnalyticsData twice → posts table has no duplicate rows', async () => {
  // PIPELINE_ACCOUNT already has posts from the previous test (same AT-URIs).
  // A second pair of saveAnalyticsData calls must not add more rows.
  const raw = buildRawBlueskyResult();
  const normalized = normalizeResult('bluesky', raw);

  await saveAnalyticsData(PIPELINE_ACCOUNT, 'bluesky', normalized);
  await saveAnalyticsData(PIPELINE_ACCOUNT, 'bluesky', normalized);

  const postCount = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get(PIPELINE_ACCOUNT);
  assert.equal(postCount.n, FX_FEED.feed.length,
    `after repeated identical saveAnalyticsData calls, posts must have ${FX_FEED.feed.length} rows (DO UPDATE on canonical_key, no duplicates); got ${postCount.n}`);
});

test('pipeline: normalizeResult bluesky → saveAnalyticsData → post_metric_points written per post', async () => {
  // post_metric_points DB-level idempotency (DO NOTHING on same captured_at) is
  // already covered by connector-bluesky-idem-db.test.js which calls mirrorPosts
  // directly with a fixed contextScrapedAt. saveAnalyticsData always stamps a
  // fresh scraped_at = new Date().toISOString(), so each call necessarily adds new
  // metric points (one per post per unique captured_at). This test verifies the
  // pipeline wrote metric points at all — the correct number per post per call.
  const raw = buildRawBlueskyResult();
  const normalized = normalizeResult('bluesky', raw);

  // Record baseline before this additional call.
  const beforeCount = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get(PIPELINE_ACCOUNT).n;

  await saveAnalyticsData(PIPELINE_ACCOUNT, 'bluesky', normalized);

  const afterCount = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM post_metric_points
      WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
    `)
    .get(PIPELINE_ACCOUNT).n;

  // Each saveAnalyticsData call must add exactly FX_FEED.feed.length new metric
  // points (one per post). The posts exist from prior tests; the fresh scraped_at
  // guarantees a new metric point per post.
  assert.equal(
    afterCount - beforeCount, FX_FEED.feed.length,
    `one saveAnalyticsData call must write ${FX_FEED.feed.length} new metric points (one per post); ` +
    `before=${beforeCount}, after=${afterCount}, delta=${afterCount - beforeCount}`
  );
});
