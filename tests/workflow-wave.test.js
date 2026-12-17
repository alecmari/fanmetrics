'use strict';

// tests/workflow-wave.test.js — WORKFLOW wave feature tests.
//
// Covers items 1–8 of the WORKFLOW wave:
//   1.  Posts search (q filter, escaping, aggregates)
//   2.  Select-artist route preservation
//   3.  Zombie accounts separator
//   4.  Calendar platform filter + gap readout
//   5.  One type taxonomy (shared post-type-category.js)
//   6.  Route params + navigate action (hash param parser)
//   7.  vs-typical context (median + label)
//   8.  Small honesty fixes (single-capture, grid likes/comments)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

let _dbCounter = 0;
function freshDb() {
  try { closeDatabase(); } catch (_) {}
  _dbCounter++;
  bootstrap(path.join(os.tmpdir(), `ww-test-${process.pid}-${_dbCounter}.sqlite`));
}


const NOW = new Date().toISOString();

// ─── helpers ────────────────────────────────────────────────────────────────
function seedAccount(db, id, name) {
  db.prepare(
    `INSERT OR IGNORE INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`
  ).run(id, name, NOW, NOW);
}
function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(
    `INSERT OR IGNORE INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)`
  ).run(accountId, platformKey, basePlatform, NOW, NOW);
}
function seedPost(db, accountId, platformKey, extId, publishedAt, postType, caption) {
  const canonicalKey = `${platformKey}:${extId}`;
  const result = db.prepare(
    `INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
                        post_type, caption, published_at, indexed_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(accountId, platformKey, platformKey, extId, canonicalKey, postType, caption, publishedAt, publishedAt);
  return result.lastInsertRowid;
}
function seedMetric(db, postId, views, likes, comments, capturedAt) {
  db.prepare(
    `INSERT INTO post_metric_points (post_id, account_id, views, likes, comments, captured_at)
     VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5)`
  ).run(postId, views, likes, comments, capturedAt);
}

const A1 = 'ww-1111-0000-0000-0000-000000000001';

// ─── Item 1: posts search (q filter + aggregates) ──────────────────────────
test('Item 1a: loadPostHistory q filter matches caption LIKE', () => {
  freshDb();
  const db = getDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

  seedAccount(db, A1, 'Search Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const p1 = seedPost(db, A1, 'instagram', 'q1', '2026-04-01T12:00:00.000Z', 'reel', 'Hello world');
  const p2 = seedPost(db, A1, 'instagram', 'q2', '2026-04-02T12:00:00.000Z', 'post', 'Goodbye world');
  const p3 = seedPost(db, A1, 'instagram', 'q3', '2026-04-03T12:00:00.000Z', 'post', 'Something else');
  seedMetric(db, p1, 1000, 10, 5, '2026-04-01T13:00:00.000Z');
  seedMetric(db, p2, 500, 20, 3, '2026-04-02T13:00:00.000Z');
  seedMetric(db, p3, 200, 5, 1, '2026-04-03T13:00:00.000Z');

  const result = loadPostHistory(A1, { q: 'world' });
  assert.equal(result.total, 2, 'q=world finds 2 posts');
  assert.ok(result.posts.every((p) => p.caption.toLowerCase().includes('world')));
  closeDatabase();
});

test('Item 1a: loadPostHistory q filter escapes LIKE wildcards', () => {
  freshDb();
  const db = getDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

  seedAccount(db, A1, 'Escape Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const p1 = seedPost(db, A1, 'instagram', 'e1', '2026-04-01T12:00:00.000Z', 'post', 'price is 100%');
  const p2 = seedPost(db, A1, 'instagram', 'e2', '2026-04-02T12:00:00.000Z', 'post', 'regular post');
  seedMetric(db, p1, 100, 1, 0, '2026-04-01T13:00:00.000Z');
  seedMetric(db, p2, 200, 2, 0, '2026-04-02T13:00:00.000Z');

  // Searching for literal "%" should match only the post with "%" in caption,
  // not all posts (an unescaped % would match everything).
  const result = loadPostHistory(A1, { q: '%' });
  assert.equal(result.total, 1, 'escaped % matches only posts with literal percent sign');
  assert.ok(result.posts[0].caption.includes('%'));
  closeDatabase();
});

test('Item 1b: loadPostHistory returns aggregates for the full filter set', () => {
  freshDb();
  const db = getDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

  seedAccount(db, A1, 'Aggregate Artist');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  const p1 = seedPost(db, A1, 'tiktok', 'a1', '2026-04-01T12:00:00.000Z', 'reel', 'dance1');
  const p2 = seedPost(db, A1, 'tiktok', 'a2', '2026-04-02T12:00:00.000Z', 'reel', 'dance2');
  const p3 = seedPost(db, A1, 'tiktok', 'a3', '2026-04-03T12:00:00.000Z', 'reel', 'dance3');
  seedMetric(db, p1, 1000, 50, 5, '2026-04-01T13:00:00.000Z');
  seedMetric(db, p2, 2000, 80, 10, '2026-04-02T13:00:00.000Z');
  seedMetric(db, p3, 3000, 100, 15, '2026-04-03T13:00:00.000Z');

  // With limit=1 the posts array only has 1 row, but aggregates count all 3.
  const result = loadPostHistory(A1, { limit: 1 });
  assert.equal(result.posts.length, 1, 'limit=1 returns 1 post in list');
  assert.ok(result.aggregates != null, 'aggregates is returned');
  assert.equal(result.aggregates.count, 3, 'aggregates.count = total population');
  assert.equal(result.aggregates.totalViews, 6000, 'aggregates.totalViews = sum of all');
  assert.equal(result.aggregates.totalLikes, 230, 'aggregates.totalLikes = sum of all');
  closeDatabase();
});

test('Item 1b: aggregates respect q filter (not just paging)', () => {
  freshDb();
  const db = getDb();
  const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

  seedAccount(db, A1, 'Filter Aggregate Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const p1 = seedPost(db, A1, 'instagram', 'f1', '2026-04-01T12:00:00.000Z', 'reel', 'summer vibes');
  const p2 = seedPost(db, A1, 'instagram', 'f2', '2026-04-02T12:00:00.000Z', 'post', 'winter mood');
  const p3 = seedPost(db, A1, 'instagram', 'f3', '2026-04-03T12:00:00.000Z', 'reel', 'summer redux');
  seedMetric(db, p1, 500, 10, 2, '2026-04-01T13:00:00.000Z');
  seedMetric(db, p2, 300, 5, 1, '2026-04-02T13:00:00.000Z');
  seedMetric(db, p3, 700, 15, 3, '2026-04-03T13:00:00.000Z');

  const result = loadPostHistory(A1, { q: 'summer' });
  assert.equal(result.aggregates.count, 2, 'aggregates count only summer posts');
  assert.equal(result.aggregates.totalViews, 1200, 'aggregates totalViews only summer posts');
  closeDatabase();
});

// ─── Item 5: shared type taxonomy ──────────────────────────────────────────
test('Item 5: classifyPostType maps reel tokens to reel category', () => {
  const { classifyPostType } = require('../electron/v2/db/helpers/post-type-category');
  assert.equal(classifyPostType('instagram', 'reel'), 'reel');
  assert.equal(classifyPostType('tiktok', 'clip'), 'reel');
  assert.equal(classifyPostType('youtube', 'short'), 'reel');
  assert.equal(classifyPostType('youtube', 'shorts'), 'reel');
});

test('Item 5: classifyPostType maps video tokens to video', () => {
  const { classifyPostType } = require('../electron/v2/db/helpers/post-type-category');
  assert.equal(classifyPostType('youtube', 'video'), 'video');
  assert.equal(classifyPostType('twitch', 'video'), 'video');
});

test('Item 5: classifyPostType maps static tokens to post', () => {
  const { classifyPostType } = require('../electron/v2/db/helpers/post-type-category');
  assert.equal(classifyPostType('instagram', 'image'), 'post');
  assert.equal(classifyPostType('instagram', 'carousel'), 'post');
  assert.equal(classifyPostType('facebook', 'post'), 'post');
});

test('Item 5: classifyPostType NULL fallback: TikTok → reel, others → post', () => {
  const { classifyPostType } = require('../electron/v2/db/helpers/post-type-category');
  assert.equal(classifyPostType('tiktok', null), 'reel', 'untyped tiktok → reel');
  assert.equal(classifyPostType('tiktok', ''), 'reel', 'empty tiktok → reel');
  assert.equal(classifyPostType('instagram', null), 'post', 'untyped instagram → post');
  assert.equal(classifyPostType('youtube', null), 'post', 'untyped youtube → post (not video)');
});

test('Item 5: resolveTypeTokenSet returns correct sets', () => {
  const { resolveTypeTokenSet } = require('../electron/v2/db/helpers/post-type-category');
  assert.deepEqual(resolveTypeTokenSet('reel'), new Set(['reel', 'clip', 'clips', 'short', 'shorts']));
  // 2026-09-24 optimize-16: YouTube's stored 'long' joins the video bucket.
  assert.deepEqual(resolveTypeTokenSet('video'), new Set(['video', 'long']));
  assert.equal(resolveTypeTokenSet('all'), null);
  assert.equal(resolveTypeTokenSet(''), null);
  assert.equal(resolveTypeTokenSet(null), null);
});

test('Item 5: calendar typeCounts uses category-level keys', () => {
  freshDb();
  const db = getDb();
  const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');

  seedAccount(db, A1, 'Taxonomy Calendar Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // image → 'post', reel → 'reel'
  const p1 = seedPost(db, A1, 'instagram', 'tc1', '2026-05-05T12:00:00.000Z', 'image', 'img');
  const p2 = seedPost(db, A1, 'instagram', 'tc2', '2026-05-06T12:00:00.000Z', 'reel', 'reel');
  const p3 = seedPost(db, A1, 'instagram', 'tc3', '2026-05-07T12:00:00.000Z', null, 'untyped');

  const result = loadCalendar(A1, 2026, 5);
  // 'image' and null (non-TikTok) both → 'post'
  assert.equal(result.typeCounts.post, 2, 'image + untyped instagram → post category');
  assert.equal(result.typeCounts.reel, 1, 'reel → reel category');
  assert.equal(result.typeCounts.image, undefined, 'raw image key not present');
  assert.equal(result.typeCounts.unknown, undefined, 'unknown key not present');
  closeDatabase();
});

// ─── Item 6: hash param parser ──────────────────────────────────────────────
test('Item 6: _parseHashParams parses route + query params from hash', async () => {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'app.js')
  );
  const parse = mod._parseHashParams;

  const r1 = parse('#/posts?platform=tiktok&range=28');
  assert.equal(r1.route, 'posts');
  assert.equal(r1.params.platform, 'tiktok');
  assert.equal(r1.params.range, '28');

  const r2 = parse('#/dashboard');
  assert.equal(r2.route, 'dashboard');
  assert.deepEqual(r2.params, {});

  const r3 = parse('');
  assert.equal(r3.route, null);
  assert.deepEqual(r3.params, {});

  const r4 = parse('#/posts?sort=mostViews&q=hello%20world');
  assert.equal(r4.params.sort, 'mostViews');
  assert.equal(r4.params.q, 'hello world');
});

test('Item 6: _parseHashParams handles malformed input safely', async () => {
  const { _parseHashParams } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'app.js')
  );
  assert.doesNotThrow(() => _parseHashParams(null));
  assert.doesNotThrow(() => _parseHashParams(undefined));
  assert.doesNotThrow(() => _parseHashParams('?badstart'));

  const r = _parseHashParams('#/posts?a=b&=nokey&empty=');
  assert.equal(r.params.a, 'b');
  assert.equal(r.params.empty, '');
  // key with no name should be skipped
  assert.ok(!Object.prototype.hasOwnProperty.call(r.params, ''));
});

// ─── Item 7: vs-typical ────────────────────────────────────────────────────
test('Item 7: vsTypicalLabel formats server-side typicalMultiple correctly', async () => {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  );
  // FIX-11: typicalMultiple is now computed SERVER-SIDE (post-history-read-model.js)
  // and attached to each post by the backend. The renderer adapter reads
  // post.typicalMultiple and formats it as "×N.N". We stub the IPC load to return
  // posts with typicalMultiple already attached as the backend would provide.
  const { loadPostsPageVM } = mod;

  const posts = [
    { id: 1, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', date: '2026-05-01T00:00:00.000Z', views: 1000, likes: 10, comments: 2, engagementRate: 1 },
    { id: 2, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', date: '2026-05-02T00:00:00.000Z', views: 2000, likes: 20, comments: 4, engagementRate: 1 },
    { id: 3, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', date: '2026-05-03T00:00:00.000Z', views: 3000, likes: 30, comments: 6, engagementRate: 1 },
    { id: 4, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', date: '2026-05-04T00:00:00.000Z', views: 4000, likes: 40, comments: 8, engagementRate: 1 },
    { id: 5, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', date: '2026-05-05T00:00:00.000Z', views: 5000, likes: 50, comments: 10, engagementRate: 1 },
    // This 6th post has 10,000 views = ×4 of the median (3000).
    { id: 6, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', date: '2026-05-06T00:00:00.000Z', views: 12000, likes: 100, comments: 20, engagementRate: 2 },
  ];

  // Compute the median server-side (FIX-11 moved vsTypical computation to backend).
  // Median of [1000,2000,3000,4000,5000,12000] = (3000+4000)/2 = 3500.
  const MEDIAN = 3500;

  // Install stub — posts now include typicalMultiple as the backend would attach.
  const orig = globalThis.window;
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async () => ({
            total: posts.length,
            posts: posts.map((p) => ({
              ...p, key: `ig:${p.id}`, platformLabel: 'Instagram',
              handle: null, accountLabel: null, profileUrl: null,
              coverUrl: null, url: null, caption: `post ${p.id}`,
              publishedAt: p.date,
              typicalMultiple: p.views != null ? p.views / MEDIAN : null,
            })),
            aggregates: { count: posts.length, totalViews: 27000, totalLikes: 250, totalComments: 50, avgEngagement: 1.2 },
          }),
        },
      },
    },
  };

  try {
    const vm = await loadPostsPageVM('artist-1', { sort: 'recent', range: 0 });
    assert.ok(vm, 'loadPostsPageVM returns a VM');
    // With 6 instagram:reel posts all within 90 days, medians should be computed.
    // Median of [1000,2000,3000,4000,5000,12000] = (3000+4000)/2 = 3500.
    // Post with views=12000 → ×3.4, post with views=1000 → ×0.3.
    const highPost = vm.posts.find((p) => p.views === 12000);
    const lowPost = vm.posts.find((p) => p.views === 1000);
    assert.ok(highPost.vsTypical != null, 'high-view post has vsTypical label');
    assert.ok(lowPost.vsTypical != null, 'low-view post has vsTypical label');
    assert.match(highPost.vsTypical, /^×/, 'vsTypical label starts with ×');
    // ×3.4 for 12000/3500
    const mult = parseFloat(highPost.vsTypical.slice(1));
    assert.ok(mult > 3 && mult < 4, `high-view multiplier ~3.4, got ${mult}`);
  } finally {
    globalThis.window = orig;
  }
});

test('Item 7: vsTypical is null when backend returns no typicalMultiple', async () => {
  const { loadPostsPageVM } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  );

  // Backend omits typicalMultiple when baseline < MIN_BASELINE (5 posts) or when
  // the platform has no view metric. The renderer must handle missing/null gracefully.
  const posts = [1, 2, 3, 4].map((i) => ({
    id: i, platform: 'instagram', basePlatform: 'instagram', postType: 'reel',
    date: `2026-05-0${i}T00:00:00.000Z`, views: i * 1000, likes: i * 10,
    comments: i, engagementRate: 1, key: `ig:${i}`, platformLabel: 'Instagram',
    handle: null, accountLabel: null, profileUrl: null, coverUrl: null, url: null,
    caption: `post ${i}`, publishedAt: `2026-05-0${i}T00:00:00.000Z`,
    // typicalMultiple intentionally absent — backend returns null when < 5 baseline posts.
  }));

  const orig = globalThis.window;
  globalThis.window = {
    api: { v2: { postHistory: { load: async () => ({ total: 4, posts, aggregates: null }) } } },
  };
  try {
    const vm = await loadPostsPageVM('artist-1', { sort: 'recent', range: 0 });
    assert.ok(vm, 'returns VM');
    assert.ok(vm.posts.every((p) => p.vsTypical === null), 'vsTypical null when typicalMultiple absent from backend');
  } finally {
    globalThis.window = orig;
  }
});

// ─── Item 8c: single-capture rendering ─────────────────────────────────────
test('Item 8c: buildChart returns singleCapture when exactly one capture exists', async () => {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'post', 'adapter.js')
  );
  const { loadPostDetailVM } = mod;

  const orig = globalThis.window;
  // Single capture: xLabels has one entry, series: [] (hasData: false)
  globalThis.window = {
    api: {
      v2: {
        postDetail: {
          load: async () => ({
            post: {
              id: 1, platform_key: 'instagram', base_platform: 'instagram',
              external_post_id: 'sc1', caption: 'test', post_type: 'reel',
              cover_url: null, published_at: '2026-05-01T00:00:00.000Z', url: null,
              latest: { views: 5000, likes: 200, comments: 10, shares: null, saves: null, engagementRate: 4.0, capturedAt: '2026-05-02T12:00:00.000Z' },
            },
            chart: {
              xLabels: ['2026-05-02T12:00:00.000Z'],
              series: [],
              hasData: false,
            },
            comments: [],
          }),
        },
      },
      creative: { getForPost: async () => null },
    },
  };
  try {
    const vm = await loadPostDetailVM('artist-1', 1, { sort: 'top', creativeState: null });
    assert.ok(vm, 'returns VM');
    assert.ok(!vm.chart.hasData, 'chart.hasData is false');
    assert.ok(vm.chart.singleCapture != null, 'singleCapture is present');
    assert.equal(vm.chart.singleCapture.viewsLabel, '5,000', 'views formatted correctly');
    assert.equal(vm.chart.singleCapture.likesLabel, '200', 'likes formatted correctly');
    assert.ok(vm.chart.singleCapture.capturedLabel, 'capturedLabel present');
  } finally {
    globalThis.window = orig;
  }
});

test('Item 8c: buildChart returns hasData:false when no captures exist', async () => {
  const { loadPostDetailVM } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'post', 'adapter.js')
  );

  const orig = globalThis.window;
  globalThis.window = {
    api: {
      v2: {
        postDetail: {
          load: async () => ({
            post: {
              id: 2, platform_key: 'tiktok', base_platform: 'tiktok',
              external_post_id: 'nc1', caption: 'new post', post_type: null,
              cover_url: null, published_at: '2026-05-01T00:00:00.000Z', url: null,
              latest: { views: null, likes: null, comments: null, shares: null, saves: null, engagementRate: null, capturedAt: null },
            },
            chart: { xLabels: [], series: [], hasData: false },
            comments: [],
          }),
        },
      },
      creative: { getForPost: async () => null },
    },
  };
  try {
    const vm = await loadPostDetailVM('artist-1', 2, { sort: 'top', creativeState: null });
    assert.ok(vm, 'returns VM');
    assert.ok(!vm.chart.hasData, 'no data');
    assert.equal(vm.chart.singleCapture, undefined, 'no singleCapture when no captures');
  } finally {
    globalThis.window = orig;
  }
});

// ─── Item 8a: /7d suffix on deltas ─────────────────────────────────────────
// (dashboard adapter audience rows carry /7d suffix on delta) RETIRED S4-U2
// (THE HOME SWAP): screens/dashboard/adapter.js's buildAudience() ("Audience
// by platform" widget) is deleted along with the whole screen. Today (its
// replacement) has no audience-by-platform widget at all (superseded-not-
// ported) — genuinely no equivalent to repoint to.
