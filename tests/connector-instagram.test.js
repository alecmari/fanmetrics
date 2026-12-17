'use strict';

// WU-B1 — Instagram connector tests
// PARITY CRITERIA: IG-COV-1, IG-COV-2, IG-VAL-1, IG-VAL-3, IG-IDEM-1, IG-IDEM-2,
//                  IG-EMPTY-1, IG-PROV-1
//
// ALL tests are OFFLINE — fixture JSON only; NO live network calls.
// The meta client is injected (fake) so no electron runtime is required.
// Shared criteria 1, 2, 10 (client never throws; isConfigured; transient/revocation
// split) are covered in tests/connector-meta-client.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ─────────────────────────────────────────────────────────────────────────────
// DB bootstrap for IG-IDEM-1 and IG-IDEM-2 DB-level idempotency tests
// ─────────────────────────────────────────────────────────────────────────────
// bootstrap() accepts an explicit dbPath; no Electron mock needed.
// accounts-store (required lazily inside mirrorPosts / mirrorDailySnapshot) is
// guarded in a try/catch in each mirror module — it falls through harmlessly if
// unavailable (electron package in test context returns a string, not the app
// object; paths.js throws; the guard catch swallows and skips the tombstone
// check, which is correct for a non-Electron test process).
const _DB_TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-idem2-'));
const { bootstrap: _dbBootstrap, getDb: _getDb, closeDatabase: _closeDatabase } =
  require('../electron/v2/db/index');
const { upsertAccount: _upsertAccount } = require('../electron/v2/write-models/accounts');
const { mirrorPosts: _mirrorPosts } = require('../electron/v2/ingest/posts-mirror');
const { mirrorDailySnapshot: _mirrorDailySnapshot } = require('../electron/v2/ingest/snapshots-mirror');

let _dbCounter = 0;
function _freshDb() {
  _closeDatabase();
  _dbCounter++;
  return _dbBootstrap(path.join(_DB_TEST_BASE, `ig-idem2-${_dbCounter}.sqlite`));
}

process.on('exit', () => {
  try { _closeDatabase(); } catch (_) {}
  try { fs.rmSync(_DB_TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = path.join(__dirname, 'fixtures', 'meta');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

const F_USER = fixture('ig-user.json');
const F_MEDIA = fixture('ig-media.json');
const F_INSIGHTS_VIEWS = fixture('ig-media-insights-views.json');
const F_INSIGHTS_ZERO = fixture('ig-media-insights-zero.json');
const F_INSIGHTS_ERROR = fixture('ig-media-insights-error.json');
const F_COMMENTS = fixture('ig-comments.json');
const F_MEDIA_EMPTY = fixture('ig-media-empty.json');

// ─────────────────────────────────────────────────────────────────────────────
// Fake meta client builder
// ─────────────────────────────────────────────────────────────────────────────
// Mimics the electron/meta/client.js API surface without any network calls.
// Tests control what each fn returns. Real mapping helpers (mapIgMedia, etc.)
// are pulled from the actual client so the mapping logic is exercised.

const { createMetaClient } = require('../electron/meta/client');

// Create a real client with a fake store so mapping helpers are exercised.
function makeRealMappingClient(assetId, token) {
  const store = {
    getEntry(ns, key) {
      if (ns !== 'meta') throw new Error(`unexpected ns: ${ns}`);
      if (key !== assetId) return null;
      return { systemUserToken: token, igUserId: 'ig_' + assetId, pageId: null };
    },
  };
  return createMetaClient({ store });
}

/**
 * Build a fully-fake meta client where each Graph fn returns the provided
 * fixture (or an error shape). Mapping helpers are delegated to a real mapping
 * client so the type-mapping logic under test is real.
 *
 * mediaInsightsMap: { [mediaId]: fixtureBody } — per-media insights fixture.
 * commentsMap:      { [mediaId]: fixtureBody } — per-media comments fixture.
 * All default to F_INSIGHTS_VIEWS / F_COMMENTS when not specified per-id.
 */
function makeFakeClient({
  userFixture = F_USER,
  mediaFixture = F_MEDIA,
  mediaInsightsMap = null,
  commentsMap = null,
  defaultInsightsFixture = F_INSIGHTS_VIEWS,
  defaultCommentsFixture = F_COMMENTS,
  isConfiguredResult = true,
} = {}) {
  const mapper = makeRealMappingClient('asset1', 'tok');

  return {
    isConfigured(_assetId) { return isConfiguredResult; },
    invalidate() {},
    async getIgUser(_assetId, _igUserId) { return userFixture; },
    async getIgMedia(_assetId, _igUserId, _limit) { return mediaFixture; },
    async getIgMediaInsights(_assetId, mediaId) {
      if (mediaInsightsMap && mediaInsightsMap[mediaId] !== undefined) {
        return mediaInsightsMap[mediaId];
      }
      return defaultInsightsFixture;
    },
    async getIgComments(_assetId, _mediaId, _limit) { return defaultCommentsFixture; },
    // Real mapping helpers — not faked, so the type-mapping under test is exercised.
    mapIgMedia: (node) => mapper.mapIgMedia(node),
    extractIgViews: (body) => mapper.extractIgViews(body),
    mapComment: (node, platform) => mapper.mapComment(node, platform),
    mean: (arr) => mapper.mean(arr),
  };
}

// Helper: build scraper config
function makeConfig(overrides = {}) {
  return {
    platform: {
      assetId: 'asset1',
      igUserId: 'ig_17841400000001234',
      username: 'testartist',
      ...(overrides.platform || {}),
    },
    maxPosts: 25,
    metaClient: overrides.metaClient || makeFakeClient(),
    ...overrides,
  };
}

// Load the scraper under test
const { scrape } = require('../src/scrapers/instagram');

// ─────────────────────────────────────────────────────────────────────────────
// IG-COV-1: followers path exists — exact integer from followers_count
// ─────────────────────────────────────────────────────────────────────────────
test('IG-COV-1: followers = followers_count exact integer from Graph', async () => {
  const result = await scrape(makeConfig());
  assert.equal(result.followers, 45230, 'followers must be exact integer from followers_count');
  assert.equal(result.following, 312);
  assert.equal(result.total_posts, 189);
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-COV-2: post type mapping (reel / video / image)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-COV-2: post type — REELS product_type → reel', async () => {
  const result = await scrape(makeConfig());
  const reelPost = result.recent_posts.find(p => p.id === '17854360000001111');
  assert.ok(reelPost, 'reel post must be present');
  assert.equal(reelPost.type, 'reel', 'media_product_type=REELS must map to reel');
});

test('IG-COV-2: post type — VIDEO media_type + FEED product_type → video', async () => {
  const result = await scrape(makeConfig());
  const videoPost = result.recent_posts.find(p => p.id === '17854360000002222');
  assert.ok(videoPost, 'video post must be present');
  assert.equal(videoPost.type, 'video', 'media_type=VIDEO with non-REELS product_type must map to video');
});

test('IG-COV-2: post type — IMAGE media_type → image', async () => {
  const result = await scrape(makeConfig());
  const imagePost = result.recent_posts.find(p => p.id === '17854360000003333');
  assert.ok(imagePost, 'image post must be present');
  assert.equal(imagePost.type, 'image', 'media_type=IMAGE must map to image');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-VAL-1: followers_source === 'graph' (the §8 trap)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-VAL-1: followers_source is exactly "graph" (rank-4 stamp)', async () => {
  const result = await scrape(makeConfig());
  assert.equal(result.followers_source, 'graph',
    'followers_source MUST be "graph" — without this stamp a stale rounded value can clobber the API entry');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-VAL-3: post.views = insights 'views' metric (not impressions)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-VAL-3: post.views from insights views metric (replaced impressions Apr 2025)', async () => {
  // Reel post should have views=28500 from the insights fixture
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({
      mediaInsightsMap: {
        '17854360000001111': F_INSIGHTS_VIEWS,
        '17854360000002222': F_INSIGHTS_ZERO,
        '17854360000003333': F_INSIGHTS_ERROR,
      },
    }),
  }));
  const reelPost = result.recent_posts.find(p => p.id === '17854360000001111');
  assert.ok(reelPost, 'reel post must be present');
  assert.equal(reelPost.views, 28500, 'views must come from insights "views" metric');

  const videoPost = result.recent_posts.find(p => p.id === '17854360000002222');
  assert.equal(videoPost.views, 0, 'a REAL insights value of 0 must stay 0 (not coerced to null)');

  const imagePost = result.recent_posts.find(p => p.id === '17854360000003333');
  // HARD-003/HARD-018: an errored/absent insights call (images never expose views)
  // must yield null — a fabricated 0 falsely claims "0 views" for an uncollected metric.
  assert.equal(imagePost.views, null, 'insights error (image) must produce views=null, not throw');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-IDEM-1: snapshot same-day re-run produces 1 row (via envelope + normalizeResult path)
// IG-IDEM-2: posts DO UPDATE, post_metric_points DO NOTHING
// These are envelope-level assertions. The SQLite mirror-layer row-count idempotency is
// covered in tests/v2-write-snapshots.test.js (upsertDailySnapshot DO UPDATE → 1 row) and
// tests/v2-write-posts.test.js (upsertPost DO UPDATE; upsertMetricPoint DO NOTHING).
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-1/IG-IDEM-2: double-run produces same envelope (idempotent fields)', async () => {
  const config = makeConfig();
  const r1 = await scrape(config);
  const r2 = await scrape(config);
  assert.equal(r1.followers, r2.followers, 'followers must be stable across runs');
  assert.equal(r1.followers_source, r2.followers_source, 'followers_source must be stable');
  assert.equal(r1.recent_posts.length, r2.recent_posts.length, 'post count must be stable');
  // Metric values from same fixture must be identical
  for (let i = 0; i < r1.recent_posts.length; i++) {
    assert.equal(r1.recent_posts[i].id, r2.recent_posts[i].id, `post[${i}].id stable`);
    assert.equal(r1.recent_posts[i].likes, r2.recent_posts[i].likes, `post[${i}].likes stable`);
    assert.equal(r1.recent_posts[i].views, r2.recent_posts[i].views, `post[${i}].views stable`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-EMPTY-1: zero posts — recent_posts:[], averages 0, followers still present
// ─────────────────────────────────────────────────────────────────────────────
test('IG-EMPTY-1: zero posts → recent_posts:[], avg_*=0, followers not fabricated', async () => {
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ mediaFixture: F_MEDIA_EMPTY }),
  }));
  assert.deepEqual(result.recent_posts, [], 'recent_posts must be []');
  assert.equal(result.recent_posts_sampled, 0, 'recent_posts_sampled must be 0');
  assert.equal(result.avg_likes_recent, 0, 'avg_likes_recent must be 0 with no posts');
  assert.equal(result.avg_comments_recent, 0, 'avg_comments_recent must be 0 with no posts');
  assert.equal(result.avg_views_recent, 0, 'avg_views_recent must be 0 with no posts');
  // followers still present (not null/fabricated)
  assert.equal(result.followers, 45230, 'followers must still be present even with zero posts');
  assert.equal(result.followers_source, 'graph', 'followers_source must still be "graph"');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-EMPTY-1 extended: null followers stays null + unknown (not fabricated)
// ─────────────────────────────────────────────────────────────────────────────
test('IG-EMPTY-1 null-followers: null followers not fabricated, followers_source still graph', async () => {
  const nullUserFixture = { ...F_USER, followers_count: null };
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ userFixture: nullUserFixture, mediaFixture: F_MEDIA_EMPTY }),
  }));
  assert.equal(result.followers, null, 'null followers must stay null');
  // followers_source is always 'graph' per §4.1 — the API is always exact, but
  // the Graph API can legitimately return null for suppressed counts; we honor that
  // and stamp 'graph' regardless (the rank-4 stamp is about the data source, not
  // whether the value was positive).
  assert.equal(result.followers_source, 'graph');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-PROV-1: provenance — followers_source='graph'
// ─────────────────────────────────────────────────────────────────────────────
test('IG-PROV-1: provenance — followers_source strictly "graph"', async () => {
  const result = await scrape(makeConfig());
  assert.equal(result.followers_source, 'graph');
  assert.equal(typeof result.followers_source, 'string');
  // Must be exactly 'graph' — not 'exact', 'rounded', or absent
  assert.ok(result.followers_source === 'graph', '"graph" is the ONLY acceptable provenance for Meta IG');
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared criterion 1 (via scraper layer): API errors surface as throws, not silent nulls
// ─────────────────────────────────────────────────────────────────────────────
test('shared-1: meta_token_invalid from client → INSTAGRAM_AUTH_REQUIRED throw', async () => {
  const badTokenClient = {
    isConfigured: () => true,
    invalidate: () => {},
    async getIgUser() { return { error: 'meta_token_invalid' }; },
    async getIgMedia() { return { data: [] }; },
    async getIgMediaInsights() { return { data: [] }; },
    async getIgComments() { return { data: [] }; },
    mapIgMedia: makeFakeClient().mapIgMedia,
    extractIgViews: makeFakeClient().extractIgViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: badTokenClient })),
    (err) => {
      assert.ok(err.message.includes('INSTAGRAM_AUTH_REQUIRED'), `expected AUTH_REQUIRED, got: ${err.message}`);
      return true;
    }
  );
});

test('shared-1: meta_not_configured from client → INSTAGRAM_NOT_CONFIGURED throw', async () => {
  const notConfiguredClient = {
    isConfigured: () => true, // bypass gate, then fail at API call
    invalidate: () => {},
    async getIgUser() { return { error: 'meta_not_configured' }; },
    async getIgMedia() { return { data: [] }; },
    async getIgMediaInsights() { return { data: [] }; },
    async getIgComments() { return { data: [] }; },
    mapIgMedia: makeFakeClient().mapIgMedia,
    extractIgViews: makeFakeClient().extractIgViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: notConfiguredClient })),
    (err) => {
      assert.ok(err.message.includes('INSTAGRAM_NOT_CONFIGURED'), `expected NOT_CONFIGURED, got: ${err.message}`);
      return true;
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared criterion 2: isConfigured false → INSTAGRAM_NOT_CONFIGURED (fallback rule)
// ─────────────────────────────────────────────────────────────────────────────
test('shared-2: isConfigured false with no legacy env → INSTAGRAM_NOT_CONFIGURED', async () => {
  // Make sure no ALLOW_LEGACY_COLLECTION env is set
  const savedEnv = process.env.ALLOW_LEGACY_COLLECTION;
  delete process.env.ALLOW_LEGACY_COLLECTION;
  process.env.SA_DISABLE_LEGACY_COLLECTION = '1'; // 3.6: legacy is default-ON; force compliant posture
  try {
    const unconfiguredClient = {
      isConfigured: () => false,
    };
    const config = {
      platform: { assetId: 'asset1', igUserId: 'ig_123', username: 'testartist' },
      maxPosts: 25,
      metaClient: unconfiguredClient,
    };
    await assert.rejects(
      () => scrape(config),
      (err) => {
        assert.ok(err.message.includes('INSTAGRAM_NOT_CONFIGURED'), `got: ${err.message}`);
        return true;
      }
    );
  } finally {
    delete process.env.SA_DISABLE_LEGACY_COLLECTION;
    if (savedEnv !== undefined) process.env.ALLOW_LEGACY_COLLECTION = savedEnv;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Envelope field completeness — all standard envelope fields present
// ─────────────────────────────────────────────────────────────────────────────
test('envelope: all standard fields present with correct types', async () => {
  const result = await scrape(makeConfig());
  assert.equal(result.platform, 'Instagram', 'platform must be "Instagram"');
  assert.equal(typeof result.followers, 'number');
  assert.equal(result.followers_source, 'graph');
  assert.equal(typeof result.following, 'number');
  assert.equal(typeof result.total_posts, 'number');
  assert.equal(typeof result.avg_likes_recent, 'number');
  assert.equal(typeof result.avg_comments_recent, 'number');
  assert.equal(typeof result.avg_views_recent, 'number');
  assert.equal(typeof result.recent_posts_sampled, 'number');
  assert.ok(typeof result.profile_url === 'string' && result.profile_url.includes('instagram.com'));
  assert.ok(Array.isArray(result.recent_posts), 'recent_posts must be an array');
});

// ─────────────────────────────────────────────────────────────────────────────
// profile_url — constructed from username
// ─────────────────────────────────────────────────────────────────────────────
test('profile_url: constructed as https://www.instagram.com/<username>', async () => {
  const result = await scrape(makeConfig());
  // F_USER has username 'testartist'
  assert.equal(result.profile_url, 'https://www.instagram.com/testartist');
});

// ─────────────────────────────────────────────────────────────────────────────
// top_comments mapping — limit 5, correct fields {user, text, likes}
// ─────────────────────────────────────────────────────────────────────────────
test('top_comments: limit 5, fields {user, text, likes}', async () => {
  const result = await scrape(makeConfig());
  const reelPost = result.recent_posts.find(p => p.id === '17854360000001111');
  assert.ok(reelPost, 'reel post must be present');
  assert.ok(Array.isArray(reelPost.top_comments), 'top_comments must be array');
  assert.ok(reelPost.top_comments.length <= 5, 'top_comments must have at most 5 entries');
  for (const c of reelPost.top_comments) {
    assert.ok('user' in c, 'comment must have user');
    assert.ok('text' in c, 'comment must have text');
    assert.ok('likes' in c, 'comment must have likes');
    assert.ok(typeof c.user === 'string');
    assert.ok(typeof c.text === 'string');
    assert.ok(typeof c.likes === 'number');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// avg_views_recent computed from post.views
// ─────────────────────────────────────────────────────────────────────────────
test('avg_views_recent: computed mean of post.views (within ±1)', async () => {
  // All posts get same insights fixture (28500 views)
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ defaultInsightsFixture: F_INSIGHTS_VIEWS }),
  }));
  const n = result.recent_posts.length;
  assert.ok(n > 0, 'need posts to compute average');
  const totalViews = result.recent_posts.reduce((s, p) => s + p.views, 0);
  const expectedAvg = totalViews / n;
  assert.ok(Math.abs(result.avg_views_recent - expectedAvg) <= 1,
    `avg_views_recent ${result.avg_views_recent} should be within ±1 of ${expectedAvg}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// avatar: present when profile_picture_url is in the user response
// ─────────────────────────────────────────────────────────────────────────────
test('avatar: present when profile_picture_url returned', async () => {
  const result = await scrape(makeConfig());
  // F_USER has profile_picture_url
  assert.ok(result.avatar, 'avatar must be present when profile_picture_url is available');
});

test('avatar: absent (not null/empty) when profile_picture_url missing', async () => {
  const noAvatarUser = { ...F_USER };
  delete noAvatarUser.profile_picture_url;
  const result = await scrape(makeConfig({
    metaClient: makeFakeClient({ userFixture: noAvatarUser }),
  }));
  // Should not be present at all (not set to null or empty string)
  assert.ok(!result.avatar, 'avatar must not be present when profile_picture_url absent');
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared criterion 10: transient vs revocation split
// (client layer tested in connector-meta-client.test.js; here we test the
//  scraper-level mapping: meta_rate_limited is NOT INSTAGRAM_AUTH_REQUIRED)
// ─────────────────────────────────────────────────────────────────────────────
test('shared-10: meta_rate_limited → generic API error, NOT AUTH_REQUIRED', async () => {
  const rateLimitedClient = {
    isConfigured: () => true,
    invalidate: () => {},
    async getIgUser() { return { error: 'meta_rate_limited' }; },
    async getIgMedia() { return { data: [] }; },
    async getIgMediaInsights() { return { data: [] }; },
    async getIgComments() { return { data: [] }; },
    mapIgMedia: makeFakeClient().mapIgMedia,
    extractIgViews: makeFakeClient().extractIgViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: rateLimitedClient })),
    (err) => {
      assert.ok(!err.message.includes('AUTH_REQUIRED'),
        `rate_limited must NOT produce AUTH_REQUIRED; got: ${err.message}`);
      return true;
    }
  );
});

test('shared-10: meta_token_invalid → INSTAGRAM_AUTH_REQUIRED (revocation)', async () => {
  const revokedClient = {
    isConfigured: () => true,
    invalidate: () => {},
    async getIgUser() { return { error: 'meta_token_invalid' }; },
    async getIgMedia() { return { data: [] }; },
    async getIgMediaInsights() { return { data: [] }; },
    async getIgComments() { return { data: [] }; },
    mapIgMedia: makeFakeClient().mapIgMedia,
    extractIgViews: makeFakeClient().extractIgViews,
    mapComment: makeFakeClient().mapComment,
    mean: makeFakeClient().mean,
  };
  await assert.rejects(
    () => scrape(makeConfig({ metaClient: revokedClient })),
    (err) => {
      assert.ok(err.message.includes('AUTH_REQUIRED'),
        `token_invalid MUST produce AUTH_REQUIRED; got: ${err.message}`);
      return true;
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-IDEM-1: DB-level idempotency — daily_snapshots DO UPDATE (1 row per day)
//
// Two rounds of mirrorDailySnapshot() with the same (accountId, 'instagram',
// snapshot_date) must produce exactly 1 row in daily_snapshots (ON CONFLICT
// DO UPDATE). This exercises the actual UNIQUE(account_id, platform_key,
// snapshot_date) constraint in SQLite, not just the scraper envelope.
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-1 (DB-level): two mirrorDailySnapshot rounds produce exactly 1 row in daily_snapshots', () => {
  _freshDb();
  _upsertAccount({ id: 'ig-idem1-acc', name: 'Instagram Snapshot Idempotency Test' });

  const snapshot = {
    scraped_at: '2026-06-11T10:00:00.000Z',
    followers: 45230,
    followers_source: 'graph',
    following: 312,
    total_posts: 189,
    avg_likes_recent: 1800,
    avg_comments_recent: 45,
    avg_views_recent: 14000,
    recent_posts_sampled: 3,
    recent_posts: [
      { id: '17854360000001111', type: 'reel', likes: 1842, comments: 47, views: 28500 },
      { id: '17854360000002222', type: 'video', likes: 932, comments: 23, views: 0 },
      { id: '17854360000003333', type: 'image', likes: 2100, comments: 65, views: 0 },
    ],
  };

  // Round 1 — inserts the snapshot
  _mirrorDailySnapshot('ig-idem1-acc', 'instagram', snapshot);
  const countAfterRound1 = _getDb()
    .prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'")
    .get('ig-idem1-acc').n;
  assert.equal(countAfterRound1, 1, 'daily_snapshots must have 1 row after first mirrorDailySnapshot');

  // Round 2 — same snapshot_date (derived from scraped_at); must UPDATE, not INSERT
  _mirrorDailySnapshot('ig-idem1-acc', 'instagram', snapshot);
  const countAfterRound2 = _getDb()
    .prepare("SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'")
    .get('ig-idem1-acc').n;
  assert.equal(countAfterRound2, 1,
    'daily_snapshots must still have 1 row after second mirrorDailySnapshot (DO UPDATE, not INSERT)');

  // Confirm the persisted row has the correct followers value
  const row = _getDb()
    .prepare("SELECT followers FROM daily_snapshots WHERE account_id = ? AND platform_key = 'instagram'")
    .get('ig-idem1-acc');
  assert.equal(row.followers, 45230, 'daily_snapshots.followers must match the fixture value');
});

// ─────────────────────────────────────────────────────────────────────────────
// IG-IDEM-2: DB-level idempotency — posts DO UPDATE, post_metric_points DO NOTHING
//
// Two rounds of mirrorPosts() with identical Instagram posts and the same
// contextScrapedAt must produce:
//   - Exactly N rows in `posts` (DO UPDATE — no duplicate rows)
//   - Exactly N rows in `post_metric_points` (DO NOTHING — same captured_at is a no-op)
//
// This exercises the actual UNIQUE(account_id, platform_key, external_post_id) +
// UNIQUE(post_id, captured_at) constraints in SQLite, not just the scraper envelope.
// ─────────────────────────────────────────────────────────────────────────────
test('IG-IDEM-2 (DB-level): two mirrorPosts rounds produce same posts count and no duplicate post_metric_points', () => {
  _freshDb();
  _upsertAccount({ id: 'ig-idem2-acc', name: 'Instagram Idempotency Test' });

  const capturedAt = '2026-06-01T18:00:00.000Z';

  // Build a posts array matching the ig-media.json fixture shape (3 posts)
  const igPosts = [
    { id: '17854360000001111', type: 'reel', likes: 1842, comments: 47, views: 28500 },
    { id: '17854360000002222', type: 'video', likes: 932, comments: 23, views: 0 },
    { id: '17854360000003333', type: 'image', likes: 2100, comments: 65, views: 0 },
  ];

  // Round 1
  _mirrorPosts('ig-idem2-acc', 'instagram', igPosts, { contextScrapedAt: capturedAt });
  const postsAfterRound1 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-idem2-acc').n;
  const metricsAfterRound1 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM post_metric_points pmp JOIN posts p ON pmp.post_id = p.id WHERE p.account_id = ?"
  ).get('ig-idem2-acc').n;

  assert.equal(postsAfterRound1, igPosts.length, `posts table must have ${igPosts.length} rows after round 1`);
  assert.equal(metricsAfterRound1, igPosts.length, `post_metric_points must have ${igPosts.length} rows after round 1`);

  // Round 2 — same posts, same capturedAt: posts DO UPDATE (same count), metrics DO NOTHING (same count)
  _mirrorPosts('ig-idem2-acc', 'instagram', igPosts, { contextScrapedAt: capturedAt });
  const postsAfterRound2 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND platform_key = 'instagram'"
  ).get('ig-idem2-acc').n;
  const metricsAfterRound2 = _getDb().prepare(
    "SELECT COUNT(*) AS n FROM post_metric_points pmp JOIN posts p ON pmp.post_id = p.id WHERE p.account_id = ?"
  ).get('ig-idem2-acc').n;

  assert.equal(postsAfterRound2, igPosts.length,
    `posts table must still have ${igPosts.length} rows after round 2 (DO UPDATE, no duplicates)`);
  assert.equal(metricsAfterRound2, igPosts.length,
    `post_metric_points must still have ${igPosts.length} rows after round 2 (DO NOTHING — same captured_at)`);
});

// ─────────────────────────────────────────────────────────────────────────────
// Fallback rule: ALLOW_LEGACY_COLLECTION=1 + no assetId → legacy path gated
// (tests only the routing logic; actual Playwright body is not invoked because
//  the legacy path requires browser infrastructure that isn't available offline)
// ─────────────────────────────────────────────────────────────────────────────
test('fallback-rule: config without assetId + no client → throws NOT_CONFIGURED when no legacy env', async () => {
  const savedEnv = process.env.ALLOW_LEGACY_COLLECTION;
  delete process.env.ALLOW_LEGACY_COLLECTION;
  process.env.SA_DISABLE_LEGACY_COLLECTION = '1'; // 3.6: legacy is default-ON; force compliant posture
  try {
    await assert.rejects(
      () => scrape({ platform: { username: 'testartist' }, maxPosts: 10 }),
      (err) => {
        assert.ok(err.message.includes('INSTAGRAM_NOT_CONFIGURED'), `got: ${err.message}`);
        return true;
      }
    );
  } finally {
    delete process.env.SA_DISABLE_LEGACY_COLLECTION;
    if (savedEnv !== undefined) process.env.ALLOW_LEGACY_COLLECTION = savedEnv;
  }
});
