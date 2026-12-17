'use strict';

// FB-IDEM-2 — DB-layer idempotency for the Facebook Graph API connector path.
//
// Verifies that calling mirrorPosts + upsertMetricPoint (and upsertComments)
// twice with identical FB Graph connector output produces:
//   • post_metric_points: DO NOTHING on second call (no duplicate rows)
//   • comments:           DO NOTHING on second call (no duplicate rows)
//
// This covers the gap left by the envelope-level FB-IDEM-2 check in
// connector-facebook.test.js, which only asserts that the scraper produces
// the same envelope on re-run but does not exercise the write-model layer.
//
// ALL tests are OFFLINE — fixture JSON only; NO live network calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures', 'meta');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

const F_PAGE = fixture('fb-page.json');
const F_POSTS = fixture('fb-posts.json');
const F_POST_INSIGHTS = fixture('fb-post-insights.json');
const F_COMMENTS = fixture('fb-comments.json');

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap isolated SQLite DB (same pattern as facebook-post-dedup-flip.test.js)
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-idem-db-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { mirrorPosts } = require('../electron/v2/ingest/posts-mirror');
const { mirrorComments } = require('../electron/v2/ingest/comments-mirror');
const { upsertComments } = require('../electron/v2/write-models/comments');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fake meta client + scrape() — reused from connector-facebook.test.js pattern
// ─────────────────────────────────────────────────────────────────────────────
const { createMetaClient } = require('../electron/meta/client');

function makeRealMappingClient() {
  const store = {
    getEntry(ns, key) {
      if (ns !== 'meta') return null;
      if (key !== 'asset1') return null;
      return { systemUserToken: 'fake-system-user-token', pageId: '111222333444555' };
    },
  };
  return createMetaClient({ store });
}

function makeFakeClient() {
  const mapper = makeRealMappingClient();
  return {
    isConfigured(_assetId) { return true; },
    invalidate() {},
    async getFbPage(_assetId, _pageId) { return F_PAGE; },
    async getFbPosts(_assetId, _pageId, _limit) { return F_POSTS; },
    async getFbPostInsights(_assetId, _postId) { return F_POST_INSIGHTS; },
    async getFbComments(_assetId, _postId, _limit) { return F_COMMENTS; },
    mapFbPost: (node) => mapper.mapFbPost(node),
    extractFbViews: (body) => mapper.extractFbViews(body),
    mapComment: (node, platform) => mapper.mapComment(node, platform),
    mean: (arr) => mapper.mean(arr),
  };
}

const { scrape } = require('../src/scrapers/facebook');

function makeConfig() {
  return {
    platform: { assetId: 'asset1', pageId: '111222333444555', username: 'testartist' },
    maxPosts: 25,
    metaClient: makeFakeClient(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-2 (DB layer): mirrorPosts twice → post_metric_points DO NOTHING
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): mirrorPosts twice with same contextScrapedAt → post_metric_points DO NOTHING', async () => {
  freshDb();
  upsertAccount({ id: 'acc-fb-idem-1', name: 'FB Idem Test' });

  // Run the FB Graph connector scraper to get real connector output.
  const result = await scrape(makeConfig());
  assert.ok(result.recent_posts.length > 0, 'fixture must produce at least one post');

  const CAPTURED_AT = '2026-06-10T12:00:00.000Z';

  // First mirror — inserts posts + metric points.
  mirrorPosts('acc-fb-idem-1', 'facebook', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)')
    .get('acc-fb-idem-1');
  assert.equal(after1.n, result.recent_posts.length,
    `after first mirror: expected ${result.recent_posts.length} metric points, got ${after1.n}`);

  // Second mirror with IDENTICAL posts and SAME contextScrapedAt → DO NOTHING on metric points.
  mirrorPosts('acc-fb-idem-1', 'facebook', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)')
    .get('acc-fb-idem-1');
  assert.equal(after2.n, result.recent_posts.length,
    `after second mirror (same capturedAt): metric point count must NOT grow; expected ${result.recent_posts.length}, got ${after2.n} — DO NOTHING must fire`);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-2 (DB): posts upsert — second mirrorPosts does NOT duplicate posts rows
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): mirrorPosts twice → posts table has no duplicate rows', async () => {
  freshDb();
  upsertAccount({ id: 'acc-fb-idem-2', name: 'FB Idem Posts Test' });

  const result = await scrape(makeConfig());
  const CAPTURED_AT = '2026-06-10T13:00:00.000Z';

  mirrorPosts('acc-fb-idem-2', 'facebook', result.recent_posts, { contextScrapedAt: CAPTURED_AT });
  mirrorPosts('acc-fb-idem-2', 'facebook', result.recent_posts, { contextScrapedAt: CAPTURED_AT });

  const postCount = getDb()
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?')
    .get('acc-fb-idem-2');
  assert.equal(postCount.n, result.recent_posts.length,
    `posts table must have exactly ${result.recent_posts.length} rows after double mirror; got ${postCount.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-2 (DB): comments DO NOTHING — upsertComments twice with same capturedAt
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): upsertComments twice with same capturedAt → comments DO NOTHING', async () => {
  freshDb();
  upsertAccount({ id: 'acc-fb-idem-3', name: 'FB Idem Comments Test' });

  // Build the comments input in the post-wrapper shape that upsertComments expects.
  // This mirrors the shape produced by the FB Graph API connector path: comments
  // are embedded as top_comments inside posts, each with a real Graph comment id.
  const POST_ID = '111222333444555_999888777666555';
  const CAPTURED_AT = '2026-06-10T14:00:00.000Z';

  const commentObjects = F_COMMENTS.data.map((c) => ({
    id: String(c.id),       // real Graph comment id (preserved by synthesizeCommentId)
    user: c.from.name,
    text: c.message,
    likes: c.like_count,
    date: c.created_time,
  }));

  const commentsInput = [{
    shortcode: POST_ID,
    id: POST_ID,
    comments: commentObjects,
  }];

  // First call — inserts comments.
  const r1 = upsertComments({
    accountId: 'acc-fb-idem-3',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    capturedAt: CAPTURED_AT,
    comments: commentsInput,
    resolvePostId: () => null, // no post row needed to test dedup
  });
  assert.ok(r1 && r1.inserted > 0, 'first upsertComments must insert rows');

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?')
    .get('acc-fb-idem-3');

  // Second call with same capturedAt → ON CONFLICT DO NOTHING.
  const r2 = upsertComments({
    accountId: 'acc-fb-idem-3',
    platformKey: 'facebook',
    basePlatform: 'facebook',
    capturedAt: CAPTURED_AT,
    comments: commentsInput,
    resolvePostId: () => null,
  });
  assert.equal(r2.inserted, 0, 'second upsertComments with same capturedAt must insert 0 rows (DO NOTHING)');
  assert.equal(r2.skipped, r1.inserted, 'all rows must be skipped on second call');

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?')
    .get('acc-fb-idem-3');
  assert.equal(after2.n, after1.n,
    `comments count must not grow on re-run; was ${after1.n}, got ${after2.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-2 (DB): full mirrorComments WRAPPER twice → comments DO NOTHING.
//
// Unlike the upsertComments-direct test above, this drives the INGEST-layer
// wrapper end-to-end: mirrorComments → mirror() error-catcher →
// capturedAt = snapshot.saved_at derivation → nested posts[*].comments iteration
// → upsertComments → ON CONFLICT DO NOTHING. The comment objects use the exact
// top_comments shape the Facebook Graph connector emits per post (scrape() output),
// so re-running the same connector snapshot twice must not append duplicate rows.
// This closes the wrapper-layer gap flagged by the FB-IDEM-2 / SHARED-6 audit.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2 (DB): mirrorComments wrapper twice with FB connector top_comments → comments DO NOTHING', async () => {
  freshDb();
  upsertAccount({ id: 'acc-fb-idem-4', name: 'FB Idem mirrorComments Test' });

  // Real FB Graph connector output: comments are emitted as post.top_comments.
  const result = await scrape(makeConfig());
  const postsWithComments = result.recent_posts.filter(
    (p) => Array.isArray(p.top_comments) && p.top_comments.length > 0
  );
  assert.ok(postsWithComments.length > 0,
    'connector output must include at least one post with top_comments for this test');

  // Build the comments snapshot in the shape mirrorComments consumes:
  // { saved_at, posts: [{ id, comments: [...] }] }. The comments array holds the
  // connector's top_comments objects unchanged (user/text/likes/date plus the
  // real Graph comment id preserved through mapComment).
  const SAVED_AT = '2026-06-10T15:00:00.000Z';
  const snapshot = {
    saved_at: SAVED_AT,
    posts: postsWithComments.map((p) => ({
      id: p.id,
      shortcode: p.id,
      comments: p.top_comments,
    })),
  };

  const totalComments = snapshot.posts.reduce((n, p) => n + p.comments.length, 0);
  assert.ok(totalComments > 0, 'snapshot must carry at least one comment');

  // First mirror — inserts comments through the full wrapper.
  mirrorComments('acc-fb-idem-4', 'facebook', snapshot);

  const after1 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?')
    .get('acc-fb-idem-4');
  assert.equal(after1.n, totalComments,
    `after first mirrorComments: expected ${totalComments} comment rows, got ${after1.n}`);

  // Second mirror — IDENTICAL snapshot (same saved_at) → ON CONFLICT DO NOTHING.
  mirrorComments('acc-fb-idem-4', 'facebook', snapshot);

  const after2 = getDb()
    .prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?')
    .get('acc-fb-idem-4');
  assert.equal(after2.n, after1.n,
    `mirrorComments wrapper re-run must not append duplicate rows; was ${after1.n}, got ${after2.n} — DO NOTHING must fire`);
});
