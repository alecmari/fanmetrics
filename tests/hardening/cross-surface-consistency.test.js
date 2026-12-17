'use strict';

// Hardening test: cross-surface-consistency
// Track A2 — pins HARD-002, HARD-008, HARD-016.
//
// Verifies that metric values for a post are IDENTICAL across:
//   dashboard.recentPostGroups[*].posts  (dashboard surface)
//   loadPostHistory().posts              (post-history surface)
//   loadPostDetail().post.latest         (post-detail surface)
//
// GREEN tests = regression guards for invariants that already hold.
// RED tests (EXECUTABLE BACKLOG) = known bugs, fail on assertion, not on setup.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Hermetic DB setup — stub electron BEFORE any electron-adjacent require.
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-cross-surface-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, 'db-' + _n + '.sqlite'));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Write-model imports
// ---------------------------------------------------------------------------
const { upsertAccount, upsertPlatform } = require('../../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../../electron/v2/write-models/posts');

// ---------------------------------------------------------------------------
// Read-model imports
// ---------------------------------------------------------------------------
const { loadDashboard }     = require('../../electron/v2/read-models/dashboard-read-model');
const { loadPostHistory }   = require('../../electron/v2/read-models/post-history-read-model');
const { loadPostDetail }    = require('../../electron/v2/read-models/post-detail-read-model');
const { loadCompare }       = require('../../electron/v2/read-models/compare-read-model');

// ---------------------------------------------------------------------------
// Shared seed helpers
// ---------------------------------------------------------------------------

const ACCOUNT_ID = 'acct-cross-surface-001';
const PLATFORM_KEY = 'instagram';

// Stable capturedAt strings — never now() so reruns are idempotent.
const CAPTURED_AT_1 = '2025-06-01T12:00:00.000Z';
const CAPTURED_AT_2 = '2025-06-02T12:00:00.000Z';

// Seed a minimal account + instagram platform, one post with metrics, one without.
// Returns { postId, postId2 } — integer row IDs from posts table.
function seedFixture() {
  upsertAccount({ id: ACCOUNT_ID, name: 'Cross-Surface Test Artist' });
  upsertPlatform({ accountId: ACCOUNT_ID, platformKey: PLATFORM_KEY, basePlatform: 'instagram' });

  // Post 1: has a metric point (likes:42, comments:5, views:1000).
  const p1 = upsertPost({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    post: {
      id: 'ext-post-001',
      caption: 'Test post with metrics',
      date: '2025-05-20T10:00:00.000Z',
      url: 'https://instagram.com/p/ext-post-001',
    },
  });

  upsertMetricPoint({
    postId: p1.id,
    capturedAt: CAPTURED_AT_1,
    likes: 42,
    comments: 5,
    views: 1000,
  });

  // Post 2: NO metric point at all.
  const p2 = upsertPost({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    post: {
      id: 'ext-post-002',
      caption: 'Test post WITHOUT metrics',
      date: '2025-05-21T10:00:00.000Z',
      url: 'https://instagram.com/p/ext-post-002',
    },
  });

  return { postId: p1.id, postId2: p2.id };
}

// ---------------------------------------------------------------------------
// GREEN — same metric appears identically across all three surfaces
// ---------------------------------------------------------------------------

test('GREEN — dashboard recentPosts likes match postHistory likes for the same post', () => {
  freshDb();
  const { postId } = seedFixture();

  const dashboard = loadDashboard(ACCOUNT_ID);
  const history   = loadPostHistory(ACCOUNT_ID);

  // Find the post on the dashboard (across all platform groups).
  const allDashPosts = dashboard.recentPostGroups
    ? dashboard.recentPostGroups.flatMap(g => g.posts)
    : dashboard.recentPosts || [];

  const dashPost = allDashPosts.find(p => p.externalPostId === 'ext-post-001');
  assert.ok(dashPost, 'post should appear in dashboard recentPosts');

  const histPost = history.posts.find(p => p.externalPostId === 'ext-post-001');
  assert.ok(histPost, 'post should appear in postHistory');

  assert.equal(
    dashPost.likes,
    histPost.likes,
    `dashboard.likes (${dashPost.likes}) must equal postHistory.likes (${histPost.likes})`
  );
});

test('GREEN — dashboard recentPosts comments match postHistory comments', () => {
  freshDb();
  const { postId } = seedFixture();

  const dashboard = loadDashboard(ACCOUNT_ID);
  const history   = loadPostHistory(ACCOUNT_ID);

  const allDashPosts = dashboard.recentPostGroups
    ? dashboard.recentPostGroups.flatMap(g => g.posts)
    : dashboard.recentPosts || [];

  const dashPost = allDashPosts.find(p => p.externalPostId === 'ext-post-001');
  const histPost = history.posts.find(p => p.externalPostId === 'ext-post-001');

  assert.ok(dashPost, 'post should appear in dashboard');
  assert.ok(histPost, 'post should appear in postHistory');

  assert.equal(
    dashPost.comments,
    histPost.comments,
    `dashboard.comments (${dashPost.comments}) must equal postHistory.comments (${histPost.comments})`
  );
});

test('GREEN — dashboard recentPosts views match postHistory views', () => {
  freshDb();
  const { postId } = seedFixture();

  const dashboard = loadDashboard(ACCOUNT_ID);
  const history   = loadPostHistory(ACCOUNT_ID);

  const allDashPosts = dashboard.recentPostGroups
    ? dashboard.recentPostGroups.flatMap(g => g.posts)
    : dashboard.recentPosts || [];

  const dashPost = allDashPosts.find(p => p.externalPostId === 'ext-post-001');
  const histPost = history.posts.find(p => p.externalPostId === 'ext-post-001');

  assert.ok(dashPost, 'post should appear in dashboard');
  assert.ok(histPost, 'post should appear in postHistory');

  assert.equal(
    dashPost.views,
    histPost.views,
    `dashboard.views (${dashPost.views}) must equal postHistory.views (${histPost.views})`
  );
});

test('GREEN — postHistory likes match postDetail latest.likes', () => {
  freshDb();
  const { postId } = seedFixture();

  const history = loadPostHistory(ACCOUNT_ID);
  const detail  = loadPostDetail(ACCOUNT_ID, postId);

  const histPost = history.posts.find(p => p.externalPostId === 'ext-post-001');
  assert.ok(histPost, 'post should appear in postHistory');
  assert.ok(detail.post, 'postDetail should have a post');

  assert.equal(
    histPost.likes,
    detail.post.latest.likes,
    `postHistory.likes (${histPost.likes}) must equal postDetail.latest.likes (${detail.post.latest.likes})`
  );
});

test('GREEN — postHistory views match postDetail latest.views', () => {
  freshDb();
  const { postId } = seedFixture();

  const history = loadPostHistory(ACCOUNT_ID);
  const detail  = loadPostDetail(ACCOUNT_ID, postId);

  const histPost = history.posts.find(p => p.externalPostId === 'ext-post-001');
  assert.ok(histPost, 'post should appear in postHistory');
  assert.ok(detail.post, 'postDetail should have a post');

  assert.equal(
    histPost.views,
    detail.post.latest.views,
    `postHistory.views (${histPost.views}) must equal postDetail.latest.views (${detail.post.latest.views})`
  );
});

test('GREEN — postHistory comments match postDetail latest.comments', () => {
  freshDb();
  const { postId } = seedFixture();

  const history = loadPostHistory(ACCOUNT_ID);
  const detail  = loadPostDetail(ACCOUNT_ID, postId);

  const histPost = history.posts.find(p => p.externalPostId === 'ext-post-001');
  assert.ok(histPost, 'post should appear in postHistory');
  assert.ok(detail.post, 'postDetail should have a post');

  assert.equal(
    histPost.comments,
    detail.post.latest.comments,
    `postHistory.comments (${histPost.comments}) must equal postDetail.latest.comments (${detail.post.latest.comments})`
  );
});

test('GREEN — postDetail likes value matches the seeded metric (42)', () => {
  freshDb();
  const { postId } = seedFixture();

  const detail = loadPostDetail(ACCOUNT_ID, postId);
  assert.ok(detail.post, 'postDetail should have a post');
  assert.equal(
    detail.post.latest.likes,
    42,
    `postDetail.latest.likes should be exactly 42 (seeded value)`
  );
});

test('GREEN — postDetail views value matches the seeded metric (1000)', () => {
  freshDb();
  const { postId } = seedFixture();

  const detail = loadPostDetail(ACCOUNT_ID, postId);
  assert.ok(detail.post, 'postDetail should have a post');
  assert.equal(
    detail.post.latest.views,
    1000,
    `postDetail.latest.views should be exactly 1000 (seeded value)`
  );
});

// ---------------------------------------------------------------------------
// GREEN — reconciliation: dashboard total is sum of parts
// ---------------------------------------------------------------------------

test('GREEN — postHistory aggregates.totalLikes equals sum of post likes on the page', () => {
  freshDb();
  seedFixture();

  // With limit=500 we get all posts; aggregate should equal sum of rows.
  const history = loadPostHistory(ACCOUNT_ID, { limit: 500 });
  assert.ok(history.aggregates, 'postHistory should include aggregates');

  // Sum of likes across posts (COALESCE(0) for those with no metric).
  const sumLikes = history.posts.reduce((acc, p) => acc + (p.likes || 0), 0);
  assert.equal(
    history.aggregates.totalLikes,
    sumLikes,
    `aggregates.totalLikes (${history.aggregates.totalLikes}) must equal sum of post likes (${sumLikes})`
  );
});

test('GREEN — postHistory aggregates.totalViews uses period-gain (not lifetime sum) when a window is active', () => {
  // Cross-surface contract: posts-screen totalViews must mirror the dashboard's
  // viewsGained7d convention when the same window is active. For All-time (no
  // rangeDays) it falls back to the lifetime sum so existing dashboards that
  // show all-time totals are unaffected.
  freshDb();

  // Seed an account with one post that has TWO metric captures:
  //   prior  (captured 9 days ago): 800,000 views — before the 7d window
  //   latest (captured 1 day ago):  900,000 views — the freshest (anchor)
  // Published 3 days ago → within the 7d wall-clock window.
  // Gained in the 7d window = MAX(900,000 − 800,000, 0) = 100,000.
  const acctId = 'acct-period-gain-xsurface';
  upsertAccount({ id: acctId, name: 'Period Gain Cross-Surface Artist' });
  upsertPlatform({ accountId: acctId, platformKey: PLATFORM_KEY, basePlatform: 'instagram' });

  const now = new Date();
  const pubAt       = new Date(now); pubAt.setDate(now.getDate() - 3);       // 3 days ago
  const capLatest   = new Date(now); capLatest.setDate(now.getDate() - 1);   // anchor: 1 day ago
  const capPrior    = new Date(now); capPrior.setDate(now.getDate() - 9);    // before window start

  const p = upsertPost({
    accountId: acctId,
    platformKey: PLATFORM_KEY,
    post: { id: 'gain-xsurface-001', caption: 'Period gain cross-surface', date: pubAt.toISOString() },
  });

  upsertMetricPoint({ postId: p.id, capturedAt: capPrior.toISOString(),  views: 800000, likes: 100, comments: 5 });
  upsertMetricPoint({ postId: p.id, capturedAt: capLatest.toISOString(), views: 900000, likes: 110, comments: 6 });

  // All-time: totalViews = lifetime latest = 900,000.
  const allTime = loadPostHistory(acctId, { limit: 500 });
  assert.ok(allTime.aggregates, 'aggregates present (all-time)');
  assert.equal(
    allTime.aggregates.totalViews,
    900000,
    'all-time totalViews must be the lifetime sum (latest metric point)',
  );

  // Windowed 7d: totalViews = gained-in-window = 100,000 (NOT the 900,000 lifetime).
  const windowed = loadPostHistory(acctId, { limit: 500, rangeDays: 7 });
  assert.ok(windowed.aggregates, 'aggregates present (7d window)');
  assert.notEqual(
    windowed.aggregates.totalViews,
    allTime.aggregates.totalViews,
    'windowed totalViews MUST differ from lifetime sum — period gain ≠ lifetime',
  );
  assert.equal(
    windowed.aggregates.totalViews,
    100000,
    'windowed totalViews = 100,000 (gained in the 7d window, not the 900,000 lifetime)',
  );
});

// ---------------------------------------------------------------------------
// EXECUTABLE BACKLOG: HARD-002
// Post with NO metric point should surface null (honest unknown), not 0.
// Currently COALESCE(...,0) in both dashboard and post-history read models
// fabricates a zero for posts that have never been measured.
// ---------------------------------------------------------------------------

// EXECUTABLE BACKLOG: HARD-002 — post without metric point should return null likes/views/comments, not 0
test('RED — HARD-002: postHistory returns null likes for post with no metric point (not 0)', () => {
  freshDb();
  const { postId2 } = seedFixture();

  const history = loadPostHistory(ACCOUNT_ID);
  const histPost2 = history.posts.find(p => p.externalPostId === 'ext-post-002');
  assert.ok(histPost2, 'post without metrics should appear in postHistory');

  // CORRECT behavior: null (honest "never measured").
  // CURRENT behavior: 0 (fabricated COALESCE(0) — fails here on assertion).
  assert.equal(
    histPost2.likes,
    null,
    `HARD-002: postHistory.likes for unmeasured post should be null, got ${histPost2.likes}`
  );
});

// EXECUTABLE BACKLOG: HARD-002 — unmeasured post views should be null, not 0
test('RED — HARD-002: postHistory returns null views for post with no metric point (not 0)', () => {
  freshDb();
  const { postId2 } = seedFixture();

  const history = loadPostHistory(ACCOUNT_ID);
  const histPost2 = history.posts.find(p => p.externalPostId === 'ext-post-002');
  assert.ok(histPost2, 'post without metrics should appear in postHistory');

  // CORRECT: null. CURRENT: 0 (COALESCE fabrication).
  assert.equal(
    histPost2.views,
    null,
    `HARD-002: postHistory.views for unmeasured post should be null, got ${histPost2.views}`
  );
});

// EXECUTABLE BACKLOG: HARD-002 — unmeasured post comments should be null, not 0
test('RED — HARD-002: postHistory returns null comments for post with no metric point (not 0)', () => {
  freshDb();
  const { postId2 } = seedFixture();

  const history = loadPostHistory(ACCOUNT_ID);
  const histPost2 = history.posts.find(p => p.externalPostId === 'ext-post-002');
  assert.ok(histPost2, 'post without metrics should appear in postHistory');

  // CORRECT: null. CURRENT: 0 (COALESCE fabrication).
  assert.equal(
    histPost2.comments,
    null,
    `HARD-002: postHistory.comments for unmeasured post should be null, got ${histPost2.comments}`
  );
});

// EXECUTABLE BACKLOG: HARD-002 — dashboard recentPosts unmeasured post likes should be null
test('RED — HARD-002: dashboard recentPosts returns null likes for post with no metric point (not 0)', () => {
  freshDb();
  seedFixture();

  const dashboard = loadDashboard(ACCOUNT_ID);
  const allDashPosts = dashboard.recentPostGroups
    ? dashboard.recentPostGroups.flatMap(g => g.posts)
    : dashboard.recentPosts || [];

  const dashPost2 = allDashPosts.find(p => p.externalPostId === 'ext-post-002');
  assert.ok(dashPost2, 'post without metrics should appear on dashboard');

  // CORRECT: null. CURRENT: 0 (COALESCE fabrication).
  assert.equal(
    dashPost2.likes,
    null,
    `HARD-002: dashboard.likes for unmeasured post should be null, got ${dashPost2.likes}`
  );
});

// ---------------------------------------------------------------------------
// EXECUTABLE BACKLOG: HARD-016
// TikTok posts with shares/saves in a metric point should expose those values
// via loadPostHistory list. Currently the metric join in post-history-read-model
// does NOT select shares/saves columns, so they are dropped (always undefined/absent).
// ---------------------------------------------------------------------------

test('RED — HARD-016: postHistory list exposes shares for tiktok post with shares in metric', () => {
  freshDb();

  // Seed a tiktok account+platform+post+metric with shares and saves.
  const TT_ACCT = 'acct-tiktok-hard016';
  upsertAccount({ id: TT_ACCT, name: 'TikTok Test Artist' });
  upsertPlatform({ accountId: TT_ACCT, platformKey: 'tiktok', basePlatform: 'tiktok' });

  const ttPost = upsertPost({
    accountId: TT_ACCT,
    platformKey: 'tiktok',
    post: {
      id: 'tt-post-shares-001',
      caption: 'TikTok post with shares and saves',
      date: '2025-05-22T10:00:00.000Z',
      url: 'https://tiktok.com/@artist/video/tt-post-shares-001',
    },
  });

  upsertMetricPoint({
    postId: ttPost.id,
    capturedAt: CAPTURED_AT_2,
    likes: 500,
    comments: 30,
    views: 10000,
    shares: 120,
    saves: 80,
  });

  const history = loadPostHistory(TT_ACCT);
  const histTtPost = history.posts.find(p => p.externalPostId === 'tt-post-shares-001');
  assert.ok(histTtPost, 'tiktok post should appear in postHistory');

  // CORRECT: shares should be 120 (non-null).
  // CURRENT: postHistory metric join omits shares/saves columns entirely —
  // histTtPost.shares will be undefined/null.
  assert.ok(
    histTtPost.shares != null && histTtPost.shares === 120,
    `HARD-016: postHistory.shares for tiktok post should be 120, got ${histTtPost.shares}`
  );
});

test('RED — HARD-016: postHistory list exposes saves for tiktok post with saves in metric', () => {
  freshDb();

  const TT_ACCT = 'acct-tiktok-hard016-saves';
  upsertAccount({ id: TT_ACCT, name: 'TikTok Test Artist (saves)' });
  upsertPlatform({ accountId: TT_ACCT, platformKey: 'tiktok', basePlatform: 'tiktok' });

  const ttPost = upsertPost({
    accountId: TT_ACCT,
    platformKey: 'tiktok',
    post: {
      id: 'tt-post-saves-001',
      caption: 'TikTok post with saves',
      date: '2025-05-23T10:00:00.000Z',
      url: 'https://tiktok.com/@artist/video/tt-post-saves-001',
    },
  });

  upsertMetricPoint({
    postId: ttPost.id,
    capturedAt: CAPTURED_AT_2,
    likes: 300,
    comments: 20,
    views: 5000,
    shares: 60,
    saves: 45,
  });

  const history = loadPostHistory(TT_ACCT);
  const histTtPost = history.posts.find(p => p.externalPostId === 'tt-post-saves-001');
  assert.ok(histTtPost, 'tiktok post should appear in postHistory');

  // CORRECT: saves should be 45 (non-null).
  // CURRENT: postHistory metric join omits saves column — will be undefined/null.
  assert.ok(
    histTtPost.saves != null && histTtPost.saves === 45,
    `HARD-016: postHistory.saves for tiktok post should be 45, got ${histTtPost.saves}`
  );
});
