'use strict';

// WU-B2 — Facebook connector tests
// PARITY CRITERIA: FB-COV-1, FB-COV-2, FB-VAL-1, FB-VAL-2, FB-VAL-5,
//                  FB-IDEM-2, FB-EMPTY-1, FB-PROV-1
// June-15-2026 S1-parity: field-existence assertions on post-insights metric names.
//
// ALL tests are OFFLINE — fixture JSON only; NO live network calls.
// The meta client is injected (fake) so no electron runtime is required.
// Shared criteria 1, 2, 10 (client never throws; isConfigured; transient/revocation)
// are covered in tests/connector-meta-client.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = path.join(__dirname, 'fixtures', 'meta');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

const F_PAGE = fixture('fb-page.json');
const F_PAGE_PICTURE = fixture('fb-page-picture.json');
const F_POSTS = fixture('fb-posts.json');
const F_POST_INSIGHTS = fixture('fb-post-insights.json');
const F_POST_INSIGHTS_ZERO = fixture('fb-post-insights-zero.json');
const F_POST_INSIGHTS_SCOPE_ABSENT = fixture('fb-post-insights-scope-absent.json');
const F_POSTS_EMPTY = fixture('fb-posts-empty.json');
const F_COMMENTS = fixture('fb-comments.json');

// ─────────────────────────────────────────────────────────────────────────────
// Fake meta client builder
// ─────────────────────────────────────────────────────────────────────────────
const { createMetaClient } = require('../electron/meta/client');

// Create a real client with a fake store so mapping helpers are exercised.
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

/**
 * Build a fully-fake meta client where each Graph fn returns the provided fixture.
 * Mapping helpers (mapFbPost, extractFbViews, mapComment, mean) are delegated to
 * a real mapping client so the type-mapping logic under test is real.
 *
 * postInsightsMap: { [postId]: fixtureBody } — per-post insights fixture.
 * commentsMap:     { [postId]: fixtureBody } — per-post comments fixture.
 */
/**
 * Mirror the real getFbPagePicture processing logic so the fake client returns
 * the same { url } / { url: null } / { error } shape as the real client method.
 */
function processPictureFix(raw) {
  if (!raw) return { url: null };
  if (raw.error) return { error: raw.error };
  const url =
    raw.data && typeof raw.data.url === 'string' && !raw.data.is_silhouette
      ? raw.data.url
      : null;
  return { url };
}

function makeFakeClient({
  pageFixture = F_PAGE,
  pagePictureFixture = F_PAGE_PICTURE,
  postsFixture = F_POSTS,
  postInsightsMap = null,
  commentsMap = null,
  defaultInsightsFixture = F_POST_INSIGHTS,
  defaultCommentsFixture = F_COMMENTS,
  isConfiguredResult = true,
} = {}) {
  const mapper = makeRealMappingClient();

  return {
    isConfigured(_assetId) { return isConfiguredResult; },
    invalidate() {},
    async getFbPage(_assetId, _pageId) { return pageFixture; },
    async getFbPagePicture(_assetId, _pageId) { return processPictureFix(pagePictureFixture); },
    async getFbPosts(_assetId, _pageId, _limit) { return postsFixture; },
    async getFbPostInsights(_assetId, postId) {
      if (postInsightsMap && postInsightsMap[postId] !== undefined) {
        return postInsightsMap[postId];
      }
      return defaultInsightsFixture;
    },
    async getFbComments(_assetId, _postId, _limit) { return defaultCommentsFixture; },
    // Real mapping helpers — not faked.
    mapFbPost: (node) => mapper.mapFbPost(node),
    extractFbViews: (body) => mapper.extractFbViews(body),
    mapComment: (node, platform) => mapper.mapComment(node, platform),
    mean: (arr) => mapper.mean(arr),
  };
}

// Helper: build scraper config
function makeConfig(overrides = {}) {
  return {
    platform: {
      assetId: 'asset1',
      pageId: '111222333444555',
      username: 'testartist',
      ...(overrides.platform || {}),
    },
    maxPosts: 25,
    metaClient: overrides.metaClient || makeFakeClient(),
    ...overrides,
  };
}

// Load the scraper under test
const { scrape } = require('../src/scrapers/facebook');

// ─────────────────────────────────────────────────────────────────────────────
// FB-COV-1: follower preference — followers_count over fan_count
// ─────────────────────────────────────────────────────────────────────────────
test('FB-COV-1: prefers followers_count over fan_count when both present', async () => {
  const result = await scrape(makeConfig());
  // Fixture has followers_count=32100, fan_count=31900 — must prefer followers_count
  assert.equal(result.followers, 32100, 'must use followers_count (32100), not fan_count (31900)');
});

test('FB-COV-1: falls back to fan_count when followers_count absent', async () => {
  const pageNoFollowersCount = { id: F_PAGE.id, name: F_PAGE.name, fan_count: 31900 };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ pageFixture: pageNoFollowersCount }),
  }));
  assert.equal(result.followers, 31900, 'must use fan_count as fallback');
});

test('FB-COV-1: null followers when neither field present', async () => {
  const pageNone = { id: F_PAGE.id, name: F_PAGE.name };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ pageFixture: pageNone }),
  }));
  assert.equal(result.followers, null, 'followers must be null when neither count field present');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-COV-2: post type mapping
// ─────────────────────────────────────────────────────────────────────────────
test('FB-COV-2: attachments.media_type=video → post.type=video', async () => {
  const result = await scrape(makeConfig());
  // First post in fixture has media_type: 'video'
  const videoPost = result.recent_posts.find(
    p => p.id === '111222333444555_999888777666555'
  );
  assert.ok(videoPost, 'video post must be present in result');
  assert.equal(videoPost.type, 'video', 'media_type=video must map to type=video');
});

test('FB-COV-2: non-video attachment → post.type=post', async () => {
  const result = await scrape(makeConfig());
  // Second post in fixture has media_type: 'photo'
  const photoPost = result.recent_posts.find(
    p => p.id === '111222333444555_888777666555444'
  );
  assert.ok(photoPost, 'photo post must be present in result');
  assert.equal(photoPost.type, 'post', 'non-video attachment must map to type=post');
});

test('FB-COV-2: no attachment → post.type=post', async () => {
  const postsNoAttachment = {
    data: [{
      id: '111222333444555_111111111111111',
      message: 'Text only post',
      created_time: '2026-06-10T12:00:00+0000',
      permalink_url: 'https://www.facebook.com/testartist/posts/111111111111111',
      likes: { summary: { total_count: 10 } },
      comments: { summary: { total_count: 2 } },
      shares: { count: 1 },
    }],
  };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ postsFixture: postsNoAttachment }),
  }));
  assert.equal(result.recent_posts[0].type, 'post', 'no attachment → type=post');
});

// ─────────────────────────────────────────────────────────────────────────────
// HARD-027: a Graph-captured FB Reel (media_product_type='REELS') must classify
// as type='reel' so it matches the reel filter, NOT 'video'. A /videos/ permalink
// likewise buckets as 'video'. Previously mapFbPost only did media_type==='video'
// ?'video':'post', so Reels silently fell into the wrong bucket.
// ─────────────────────────────────────────────────────────────────────────────
test('HARD-027: media_product_type=REELS → post.type=reel', async () => {
  const postsReel = {
    data: [{
      id: '111222333444555_222222222222222',
      message: 'A reel',
      created_time: '2026-06-11T12:00:00+0000',
      permalink_url: 'https://www.facebook.com/testartist/reel/222222222222222',
      media_product_type: 'REELS',
      attachments: { data: [{ media_type: 'video' }] },
      likes: { summary: { total_count: 5 } },
      comments: { summary: { total_count: 1 } },
      shares: { count: 0 },
    }],
  };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ postsFixture: postsReel }),
  }));
  assert.equal(result.recent_posts[0].type, 'reel',
    'media_product_type=REELS must map to type=reel (not video)');
});

test('HARD-027: /videos/ permalink → post.type=video even without media_type', async () => {
  const postsVideoUrl = {
    data: [{
      id: '111222333444555_333333333333333',
      message: 'A video by URL',
      created_time: '2026-06-11T13:00:00+0000',
      permalink_url: 'https://www.facebook.com/testartist/videos/333333333333333',
      likes: { summary: { total_count: 5 } },
      comments: { summary: { total_count: 1 } },
      shares: { count: 0 },
    }],
  };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ postsFixture: postsVideoUrl }),
  }));
  assert.equal(result.recent_posts[0].type, 'video',
    'a /videos/ permalink must classify as video');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-VAL-1: followers_source==='graph' + followers_displayed absent/null
// ─────────────────────────────────────────────────────────────────────────────
test('FB-VAL-1: followers_source is exactly "graph" (rank-4 stamp)', async () => {
  const result = await scrape(makeConfig());
  assert.equal(result.followers_source, 'graph',
    'followers_source MUST be "graph" — collapses the legacy 5-tier cascade');
});

test('FB-VAL-1: followers_displayed is absent or null (Graph is exact, no rounded value)', async () => {
  const result = await scrape(makeConfig());
  // followers_displayed must NOT be a positive number — it should be absent or null
  const fd = result.followers_displayed;
  assert.ok(fd == null || fd === undefined,
    'followers_displayed must be absent/null for Graph path (exact count, no rounding)');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-VAL-2: avg_views_recent improvement — computed, NOT hardcoded 0
// ─────────────────────────────────────────────────────────────────────────────
test('FB-VAL-2: avg_views_recent computed from post.views (>0 when posts have views)', async () => {
  const result = await scrape(makeConfig());
  // Fixture: video post has post_video_views=12400, photo post has post_impressions=0
  // (or only video views counted). avg should be > 0.
  assert.ok(result.avg_views_recent > 0,
    'avg_views_recent must be computed mean of post.views (improvement over legacy hardcoded 0)');
});

test('FB-VAL-2: avg_views_recent field is a number, not undefined', async () => {
  const result = await scrape(makeConfig());
  assert.equal(typeof result.avg_views_recent, 'number',
    'avg_views_recent must be a number');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-VAL-5: views scope-absent → post.views=null (honest "—", not a fabricated 0);
// exact when present
// ─────────────────────────────────────────────────────────────────────────────
test('FB-VAL-5: views=null when read_insights scope missing (error fixture)', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({
      defaultInsightsFixture: F_POST_INSIGHTS_SCOPE_ABSENT,
    }),
  }));
  for (const post of result.recent_posts) {
    assert.equal(post.views, null,
      `post.views must be null (not a fabricated 0) when read_insights scope absent; post.id=${post.id}`);
  }
  // avg over all-null views collapses to 0 via the mean() empty-set guard.
  assert.equal(result.avg_views_recent, 0, 'avg_views_recent collapses to 0 when no view data');
});

test('FB-VAL-5: views exact when insights scope present', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({
      postInsightsMap: {
        '111222333444555_999888777666555': F_POST_INSIGHTS,
        '111222333444555_888777666555444': F_POST_INSIGHTS_ZERO,
      },
    }),
  }));
  const videoPost = result.recent_posts.find(p => p.id === '111222333444555_999888777666555');
  // Fixture prefers post_video_views=12400 over post_impressions=18500
  assert.equal(videoPost.views, 12400, 'views must use post_video_views (12400) when present');
});

// ─────────────────────────────────────────────────────────────────────────────
// June-15-2026 S1-parity: field-existence assertion on post-insights metric names
// If post_impressions or post_video_views are renamed/removed, this test fails LOUDLY
// rather than silently degrading avg_views to 0.
// NOTE: Fixtures are post-deprecation-wave captures (dated 2026-06-01+).
// Re-capture against the real Graph API after June 15 2026 if needed.
// ─────────────────────────────────────────────────────────────────────────────
test('S1-parity: fb-post-insights fixture contains expected metric names (post-June-15-2026 shape)', () => {
  const metricNames = F_POST_INSIGHTS.data.map(d => d.name);
  assert.ok(
    metricNames.includes('post_impressions'),
    `fb-post-insights.json missing "post_impressions" metric — re-capture after June 15 2026 if renamed. Found: ${JSON.stringify(metricNames)}`
  );
  assert.ok(
    metricNames.includes('post_video_views'),
    `fb-post-insights.json missing "post_video_views" metric — re-capture after June 15 2026 if renamed. Found: ${JSON.stringify(metricNames)}`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-IDEM-2: metric/comment dedup — DO NOTHING on re-run
// (Envelope-level: same fixture → same results; write-model DO NOTHING is tested
//  in analytics-store tests and facebook-post-dedup-flip.test.js)
// ─────────────────────────────────────────────────────────────────────────────
test('FB-IDEM-2: double-run produces identical envelope (idempotent fields)', async () => {
  const config = makeConfig();
  const r1 = await scrape(config);
  const r2 = await scrape(config);
  assert.equal(r1.followers, r2.followers, 'followers stable across runs');
  assert.equal(r1.followers_source, r2.followers_source, 'followers_source stable');
  assert.equal(r1.recent_posts.length, r2.recent_posts.length, 'post count stable');
  for (let i = 0; i < r1.recent_posts.length; i++) {
    assert.equal(r1.recent_posts[i].id, r2.recent_posts[i].id, `post[${i}].id stable`);
    assert.equal(r1.recent_posts[i].likes, r2.recent_posts[i].likes, `post[${i}].likes stable`);
    assert.equal(r1.recent_posts[i].views, r2.recent_posts[i].views, `post[${i}].views stable`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-EMPTY-1: zero posts — recent_posts:[], avg_*=0, followers still present
// ─────────────────────────────────────────────────────────────────────────────
test('FB-EMPTY-1: zero posts → recent_posts:[], avg_*=0, followers not fabricated', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ postsFixture: F_POSTS_EMPTY }),
  }));
  assert.deepEqual(result.recent_posts, [], 'recent_posts must be []');
  assert.equal(result.recent_posts_sampled, 0, 'recent_posts_sampled must be 0');
  assert.equal(result.avg_likes_recent, 0, 'avg_likes_recent must be 0 with no posts');
  assert.equal(result.avg_comments_recent, 0, 'avg_comments_recent must be 0 with no posts');
  assert.equal(result.avg_views_recent, 0, 'avg_views_recent must be 0 with no posts');
  // Followers still present from page fixture
  assert.equal(result.followers, 32100, 'followers must still be present with zero posts');
  assert.equal(result.followers_source, 'graph', 'followers_source must be graph');
});

test('FB-EMPTY-1 extended: null followers honest — not fabricated', async () => {
  const pageNone = { id: F_PAGE.id, name: F_PAGE.name };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ pageFixture: pageNone, postsFixture: F_POSTS_EMPTY }),
  }));
  assert.equal(result.followers, null, 'null followers must stay null');
  assert.equal(result.followers_source, 'graph', 'followers_source still graph even with null followers');
  assert.equal(result.avg_views_recent, 0, 'avg_views_recent 0 with no posts');
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-PROV-1: provenance — followers_source='graph'
// ─────────────────────────────────────────────────────────────────────────────
test('FB-PROV-1: provenance — followers_source strictly "graph"', async () => {
  const result = await scrape(makeConfig());
  assert.equal(result.followers_source, 'graph');
  assert.equal(typeof result.followers_source, 'string');
  assert.ok(result.followers_source === 'graph',
    '"graph" is the ONLY acceptable provenance for Meta FB connector');
});

// ─────────────────────────────────────────────────────────────────────────────
// Standard envelope fields present
// ─────────────────────────────────────────────────────────────────────────────
test('envelope: all required fields present in result', async () => {
  const result = await scrape(makeConfig());
  const required = [
    'platform', 'followers', 'followers_source', 'following',
    'total_posts', 'avg_likes_recent', 'avg_comments_recent', 'avg_views_recent',
    'recent_posts_sampled', 'profile_url', 'recent_posts',
  ];
  for (const field of required) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, field),
      `envelope must have field: ${field}`);
  }
  assert.equal(result.platform, 'Facebook');
  assert.ok(result.profile_url.includes('facebook.com'), 'profile_url must include facebook.com');
});

test('envelope: post fields complete and correct types', async () => {
  const result = await scrape(makeConfig());
  assert.ok(result.recent_posts.length > 0, 'must have posts from fixture');
  for (const post of result.recent_posts) {
    assert.ok(typeof post.id === 'string' && post.id.length > 0, 'post.id must be non-empty string');
    assert.ok(typeof post.caption === 'string', 'post.caption must be string');
    assert.ok(typeof post.date === 'string', 'post.date must be string');
    assert.ok(['post', 'video'].includes(post.type), `post.type must be post|video, got: ${post.type}`);
    assert.ok(typeof post.likes === 'number', 'post.likes must be number');
    assert.ok(typeof post.comments === 'number', 'post.comments must be number');
    assert.ok(typeof post.views === 'number', 'post.views must be number');
    assert.ok(typeof post.shares === 'number', 'post.shares must be number');
    // HARD-009/HARD-018: FB has no saves concept → null, not a fabricated 0.
    assert.equal(post.saves, null, 'post.saves must be null (FB has no saves metric)');
    assert.ok(Array.isArray(post.top_comments), 'post.top_comments must be array');
  }
});

test('envelope: post.date is ISO string from created_time', async () => {
  const result = await scrape(makeConfig());
  const post = result.recent_posts[0];
  // Fixture created_time: "2026-06-01T17:00:00+0000" → ISO
  assert.ok(post.date, 'post.date must be present');
  assert.ok(!isNaN(new Date(post.date).getTime()), 'post.date must be a valid date string');
  // Must be ISO format, not relative ("3 days ago")
  assert.ok(post.date.includes('2026'), 'post.date must include the year (ISO, not relative)');
  assert.ok(!post.date.includes('ago'), 'post.date must NOT be a relative string');
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared criterion 1: API errors surface as throws, not silent nulls
// ─────────────────────────────────────────────────────────────────────────────
test('shared-1: meta_token_invalid from client → FACEBOOK_AUTH_REQUIRED throw', async () => {
  const badTokenClient = {
    isConfigured: () => true,
    invalidate: () => {},
    async getFbPage() { return { error: 'meta_token_invalid' }; },
    async getFbPosts() { return { data: [] }; },
    async getFbPostInsights() { return { data: [] }; },
    async getFbComments() { return { data: [] }; },
    mapFbPost: makeFakeClient().mapFbPost,
    extractFbViews: makeFakeClient().extractFbViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: badTokenClient })),
    (err) => {
      assert.ok(err.message.includes('FACEBOOK_AUTH_REQUIRED'),
        `expected AUTH_REQUIRED, got: ${err.message}`);
      return true;
    }
  );
});

test('shared-1: meta_not_configured from client → FACEBOOK_NOT_CONFIGURED throw', async () => {
  const notConfiguredClient = {
    isConfigured: () => true,
    invalidate: () => {},
    async getFbPage() { return { error: 'meta_not_configured' }; },
    async getFbPosts() { return { data: [] }; },
    async getFbPostInsights() { return { data: [] }; },
    async getFbComments() { return { data: [] }; },
    mapFbPost: makeFakeClient().mapFbPost,
    extractFbViews: makeFakeClient().extractFbViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: notConfiguredClient })),
    (err) => {
      assert.ok(err.message.includes('FACEBOOK_NOT_CONFIGURED'),
        `expected NOT_CONFIGURED, got: ${err.message}`);
      return true;
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared criterion 2: isConfigured false → FACEBOOK_NOT_CONFIGURED (fallback rule)
// ─────────────────────────────────────────────────────────────────────────────
test('shared-2: isConfigured false with no legacy env → FACEBOOK_NOT_CONFIGURED', async () => {
  const savedEnv = process.env.ALLOW_LEGACY_COLLECTION;
  delete process.env.ALLOW_LEGACY_COLLECTION;
  process.env.SA_DISABLE_LEGACY_COLLECTION = '1'; // 3.6: legacy is default-ON; force compliant posture
  try {
    const notConfiguredClient = makeFakeClient({ isConfiguredResult: false });
    await assert.rejects(
      () => scrape(makeConfig({ metaClient: notConfiguredClient })),
      (err) => {
        assert.ok(err.message.includes('FACEBOOK_NOT_CONFIGURED'),
          `expected NOT_CONFIGURED, got: ${err.message}`);
        return true;
      }
    );
  } finally {
    delete process.env.SA_DISABLE_LEGACY_COLLECTION;
    if (savedEnv !== undefined) {
      process.env.ALLOW_LEGACY_COLLECTION = savedEnv;
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared criterion 10 (transient vs revocation split)
// Tested via the client layer in connector-meta-client.test.js (shared).
// Here we confirm that a transient error from getFbPage does NOT throw AUTH_REQUIRED.
// ─────────────────────────────────────────────────────────────────────────────
test('shared-10: meta_transient from getFbPage → FACEBOOK_API_ERROR (not AUTH_REQUIRED)', async () => {
  const transientClient = {
    isConfigured: () => true,
    invalidate: () => {},
    async getFbPage() { return { error: 'meta_transient' }; },
    async getFbPosts() { return { data: [] }; },
    async getFbPostInsights() { return { data: [] }; },
    async getFbComments() { return { data: [] }; },
    mapFbPost: makeFakeClient().mapFbPost,
    extractFbViews: makeFakeClient().extractFbViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: transientClient })),
    (err) => {
      assert.ok(!err.message.includes('AUTH_REQUIRED'),
        `transient error must NOT map to AUTH_REQUIRED; got: ${err.message}`);
      assert.ok(err.message.includes('FACEBOOK_API_ERROR'),
        `transient error must map to FACEBOOK_API_ERROR; got: ${err.message}`);
      return true;
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Missing assetId / pageId → FACEBOOK_NOT_CONFIGURED
// ─────────────────────────────────────────────────────────────────────────────
test('missing assetId → FACEBOOK_NOT_CONFIGURED even when isConfigured called', async () => {
  const client = makeFakeClient({ isConfiguredResult: false });
  // No assetId — isConfigured won't even be called (assetId is falsy)
  const savedEnv = process.env.ALLOW_LEGACY_COLLECTION;
  delete process.env.ALLOW_LEGACY_COLLECTION;
  process.env.SA_DISABLE_LEGACY_COLLECTION = '1'; // 3.6: legacy is default-ON; force compliant posture
  try {
    await assert.rejects(
      () => scrape({ platform: { pageId: 'test' }, maxPosts: 5, metaClient: client }),
      (err) => {
        assert.ok(err.message.includes('FACEBOOK_NOT_CONFIGURED'),
          `must throw NOT_CONFIGURED; got: ${err.message}`);
        return true;
      }
    );
  } finally {
    delete process.env.SA_DISABLE_LEGACY_COLLECTION;
    if (savedEnv !== undefined) process.env.ALLOW_LEGACY_COLLECTION = savedEnv;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// top_comments shape — from Graph API comments
// ─────────────────────────────────────────────────────────────────────────────
test('top_comments: mapped from FB Graph comments (user from.name, text message)', async () => {
  const result = await scrape(makeConfig());
  // First post should have top_comments from the fixture
  const post = result.recent_posts[0];
  assert.ok(Array.isArray(post.top_comments), 'top_comments must be an array');
  if (post.top_comments.length > 0) {
    for (const tc of post.top_comments) {
      assert.ok(typeof tc.user === 'string', 'comment.user must be string');
      assert.ok(typeof tc.text === 'string', 'comment.text must be string');
      assert.ok(typeof tc.likes === 'number', 'comment.likes must be number');
    }
  }
});

test('top_comments: at most 5 entries per post', async () => {
  // Build a comments fixture with 7 comments — scraper must slice to 5
  const manyCommentsFix = {
    data: Array.from({ length: 7 }, (_, i) => ({
      id: `111222333444555_999888777666555_c${i}`,
      message: `Comment ${i}`,
      from: { name: `User ${i}`, id: `${10000 + i}` },
      like_count: i,
      created_time: `2026-06-01T${18 + i}:00:00+0000`,
      comment_count: 0,
    })),
    summary: { total_count: 7 },
  };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ defaultCommentsFixture: manyCommentsFix }),
  }));
  for (const post of result.recent_posts) {
    assert.ok(post.top_comments.length <= 5,
      `top_comments must have at most 5 entries; got ${post.top_comments.length}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// avatar field — FB parity contract §avatar (facebook.md line 312)
// GET /{pageId}/picture?redirect=false or og:image → avatar? present
// ─────────────────────────────────────────────────────────────────────────────
test('avatar: present and is a string URL when picture endpoint returns a real picture', async () => {
  const result = await scrape(makeConfig());
  // Fixture fb-page-picture.json has is_silhouette=false, url=<real url>
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'avatar'),
    'envelope must have avatar field (facebook.md line 312)');
  assert.ok(typeof result.avatar === 'string' && result.avatar.length > 0,
    `avatar must be a non-empty string URL; got: ${JSON.stringify(result.avatar)}`);
  assert.ok(result.avatar.startsWith('https://'),
    `avatar URL must start with https://; got: ${result.avatar}`);
});

test('avatar: null when picture endpoint returns silhouette (no real picture)', async () => {
  const silhouettePicture = {
    data: { height: 50, is_silhouette: true, url: 'https://example.fbcdn.net/silhouette.jpg', width: 50 },
  };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ pagePictureFixture: silhouettePicture }),
  }));
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'avatar'),
    'avatar field must still be present even when silhouette');
  assert.equal(result.avatar, null, 'avatar must be null when picture is a silhouette');
});

test('avatar: null when picture endpoint returns an error (non-fatal)', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ pagePictureFixture: { error: 'meta_transient' } }),
  }));
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'avatar'),
    'avatar field must be present even when picture fetch fails');
  assert.equal(result.avatar, null, 'avatar must be null on picture fetch error');
  // Scrape must still succeed (non-fatal)
  assert.equal(result.platform, 'Facebook', 'scrape must succeed even when picture endpoint errors');
});

test('avatar: null when getFbPagePicture is absent from client (backward compat)', async () => {
  // A client without getFbPagePicture (e.g. older test double) must not crash.
  const clientNoPicture = makeFakeClient();
  delete clientNoPicture.getFbPagePicture;
  const result = await scrape(makeConfig({ metaClient: clientNoPicture }));
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'avatar'),
    'avatar must be present even when client lacks getFbPagePicture');
  assert.equal(result.avatar, null, 'avatar must be null when client lacks getFbPagePicture');
});

// ─────────────────────────────────────────────────────────────────────────────
// avg_views_recent correctness
// ─────────────────────────────────────────────────────────────────────────────
test('avg_views_recent: correct arithmetic mean of post.views', async () => {
  // Post 1: post_video_views=12400 (preferred over post_impressions=18500)
  // Post 2: zero views (from zero fixture)
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({
      postInsightsMap: {
        '111222333444555_999888777666555': F_POST_INSIGHTS,
        '111222333444555_888777666555444': F_POST_INSIGHTS_ZERO,
      },
    }),
  }));
  const expectedMean = (12400 + 0) / 2;
  assert.equal(result.avg_views_recent, expectedMean,
    `avg_views_recent must be arithmetic mean; expected ${expectedMean}`);
});
