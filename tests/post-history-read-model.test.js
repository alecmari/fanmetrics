'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron and electron-log before importing the db module — the read
// model and the db connection both depend on electron.app.getPath() at boot
// time. (Mirrors tests/v2-trends-read-model.test.js.)
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'post-history-read-model-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* electron-log may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { upsertPersona, assignPlatformToPersona } = require('../electron/v2/write-models/personas');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `post-history-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-05-25T10:00:00.000Z';

const A1 = '11111111-1111-1111-1111-111111111111';
const A2 = '22222222-2222-2222-2222-222222222222';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

// Returns the inserted post's rowid (posts.id).
function seedPost(db, accountId, opts = {}) {
  const externalPostId = opts.externalPostId || `ext-${++_counter}-${Math.random().toString(36).slice(2)}`;
  const platformKey = opts.platformKey || 'instagram';
  const basePlatform = opts.basePlatform || 'instagram';
  const canonicalKey = opts.canonicalKey || `${platformKey}:${externalPostId}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, title, description, url, published_at, indexed_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId,
    platformKey,
    basePlatform,
    externalPostId,
    canonicalKey,
    opts.postType || null,
    'caption' in opts ? opts.caption : null,
    'title' in opts ? opts.title : null,
    'description' in opts ? opts.description : null,
    'url' in opts ? opts.url : null,
    'publishedAt' in opts ? opts.publishedAt : null,
    opts.indexedAt || NOW,
    'deletedAt' in opts ? opts.deletedAt : null,
  );
  return info.lastInsertRowid;
}

function seedMetric(db, postId, capturedAt, opts = {}) {
  // account_id mirrors the production write path (posts.js upsertMetricPoint)
  // and migration 036's backfill — the read models scope by it now (PERF/036).
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate)
    VALUES (?, (SELECT account_id FROM posts WHERE id = ?), ?, ?, ?, ?, ?, ?, ?)
  `).run(
    postId,
    postId,
    capturedAt,
    opts.likes != null ? opts.likes : null,
    opts.comments != null ? opts.comments : null,
    opts.views != null ? opts.views : null,
    opts.shares != null ? opts.shares : null,
    opts.saves != null ? opts.saves : null,
    opts.engagementRate != null ? opts.engagementRate : null,
  );
}

// ---------------------------------------------------------------------------
// (1) Empty / no-posts cases
// ---------------------------------------------------------------------------

test('loadPostHistory: unknown account returns well-formed empty result', () => {
  freshDb();
  const out = loadPostHistory('00000000-0000-0000-0000-000000000000');
  assert.equal(out.accountId, '00000000-0000-0000-0000-000000000000');
  assert.equal(out.total, 0);
  assert.deepEqual(out.posts, []);
  closeDatabase();
});

test('loadPostHistory: account that exists but has no posts returns empty list, no throw', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Posts Artist');
  const out = loadPostHistory(A1);
  assert.equal(out.accountId, A1);
  assert.equal(out.total, 0);
  assert.deepEqual(out.posts, []);
  closeDatabase();
});

test('loadPostHistory: when DB is not bootstrapped it returns an empty result instead of throwing', () => {
  // _tryDb() swallows the "no db" error and the function returns an empty shape.
  closeDatabase();
  const out = loadPostHistory(A1);
  assert.deepEqual(out, { accountId: A1, total: 0, posts: [], aggregates: null });
});

// ---------------------------------------------------------------------------
// (2) Seeded posts: expected fields + ordering
// ---------------------------------------------------------------------------

test('loadPostHistory: a seeded post comes back with the mapped public field shape', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Fields Artist');
  const postId = seedPost(db, A1, {
    platformKey: 'instagram',
    basePlatform: 'instagram',
    externalPostId: 'IG-100',
    caption: 'Hello world',
    url: 'https://example.com/p/IG-100',
    publishedAt: '2026-05-01T12:00:00.000Z',
  });
  seedMetric(db, postId, '2026-05-02T00:00:00.000Z', {
    likes: 42, comments: 7, views: 1000, engagementRate: 4.9,
  });

  const out = loadPostHistory(A1);
  assert.equal(out.total, 1);
  assert.equal(out.posts.length, 1);
  const p = out.posts[0];
  assert.equal(p.id, postId);
  assert.equal(p.platform, 'instagram');
  assert.equal(p.basePlatform, 'instagram');
  assert.equal(p.externalPostId, 'IG-100');
  assert.equal(p.caption, 'Hello world');
  assert.equal(p.publishedAt, '2026-05-01T12:00:00.000Z');
  assert.equal(p.url, 'https://example.com/p/IG-100');
  assert.equal(p.likes, 42);
  assert.equal(p.comments, 7);
  assert.equal(p.views, 1000);
  assert.equal(p.engagementRate, 4.9);
  // Exact public key set — no leakage of internal columns. 3.5 rewrite (Stage 5)
  // adds the joined account_platforms handle/label/profile fields. FIX-11 adds
  // typicalMultiple (server-side vs-typical multiplier, null when baseline < 5).
  // HARD-016 adds shares and saves (TikTok; null for platforms that don't report them).
  // 2026-09-25 optimize-16 w0-7: capturedAt added (the latest metric point's own
  // capture time, content-false-capture-date) — additive.
  // 2026-09-25 optimize-16 w2a1i: autoGroupKey added (the §5.3 stage-1
  // automatic group, computed server-side over the whole post set) — additive.
  // 2026-10-26 release-18 insights: typicalRange added (25th–75th percentile of
  // views over 12 weeks; null when the population is under 5) — additive.
  // 2026-11-17 1.9 D Content Task 6: sourceFacts added (the latest metric
  // point's source card; null when never measured) — additive.
  assert.deepEqual(Object.keys(p).sort(), [
    'autoGroupKey', 'basePlatform', 'caption', 'captionMissing', 'capturedAt', 'comments', 'coverUrl', 'engagementRate',
    'externalPostId', 'groupId', 'handle', 'id', 'likes', 'platform', 'platformLabel',
    'postType', 'profileUrl', 'publishedAt', 'saves', 'shares', 'sourceFacts', 'typicalMultiple', 'typicalRange', 'url', 'views',
  ]);
  // No platform row seeded → handle/label/profile are honest nulls.
  assert.equal(p.handle, null);
  assert.equal(p.platformLabel, null);
  assert.equal(p.profileUrl, null);
  // 1.6-C: `history` is opt-in. The default call above carries no such key; the
  // same post with withHistory:true carries it, day-collapsed.
  const withHist = loadPostHistory(A1, { withHistory: true }).posts[0];
  assert.deepEqual(Object.keys(withHist).sort(), [...Object.keys(p), 'history'].sort());
  assert.deepEqual(withHist.history, [
    { day: '2026-05-02', capturedAt: '2026-05-02T00:00:00.000Z', views: 1000, likes: 42, comments: 7 },
  ]);
  closeDatabase();
});

// 3.5 rewrite (Stage 5): the read model joins account_platforms so each post row
// carries the platform account's handle/username + label + profile_url. Matched
// on the CONCRETE platform_key so a compound account resolves to its own handle.
function seedPlatform(db, accountId, opts = {}) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
  `).run(
    accountId,
    opts.platformKey || 'instagram',
    opts.basePlatform || 'instagram',
    opts.label || null,
    opts.username || null,
    opts.profileUrl || null,
    NOW, NOW,
  );
}

test('loadPostHistory: joins account_platforms handle/label/profile per concrete platform_key', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Handle Artist');
  // Two compound IG accounts with DISTINCT handles.
  seedPlatform(db, A1, { platformKey: 'instagram',   basePlatform: 'instagram', username: 'maincoop',   label: 'Main',   profileUrl: 'https://ig/maincoop' });
  seedPlatform(db, A1, { platformKey: 'instagram_2', basePlatform: 'instagram', username: 'sidecoop',   label: 'Side',   profileUrl: 'https://ig/sidecoop' });
  seedPost(db, A1, { platformKey: 'instagram',   basePlatform: 'instagram', externalPostId: 'main-1', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { platformKey: 'instagram_2', basePlatform: 'instagram', externalPostId: 'side-1', publishedAt: '2026-05-01T00:00:00.000Z' });

  const out = loadPostHistory(A1);
  const byExt = Object.fromEntries(out.posts.map((p) => [p.externalPostId, p]));
  assert.equal(byExt['main-1'].handle, 'maincoop');
  assert.equal(byExt['main-1'].platformLabel, 'Main');
  assert.equal(byExt['main-1'].profileUrl, 'https://ig/maincoop');
  // Compound key must resolve to its OWN handle, not the primary IG handle.
  assert.equal(byExt['side-1'].handle, 'sidecoop');
  assert.equal(byExt['side-1'].platformLabel, 'Side');
  closeDatabase();
});

test('loadPostHistory: Twitch VODs + clips are returned and filterable (platform + type categories)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Twitch Artist');
  // A VOD (post_type 'video') and a clip (post_type 'clip') — what the Twitch
  // scraper stores. Plus an unrelated IG post to prove the platform filter scopes.
  seedPost(db, A1, { platformKey: 'twitch', basePlatform: 'twitch', externalPostId: 'tw-vod', postType: 'video', caption: 'Stream VOD', publishedAt: '2026-05-03T00:00:00.000Z' });
  seedPost(db, A1, { platformKey: 'twitch', basePlatform: 'twitch', externalPostId: 'tw-clip', postType: 'clip', caption: 'Best moment', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { platformKey: 'instagram', basePlatform: 'instagram', externalPostId: 'ig-1', publishedAt: '2026-05-01T00:00:00.000Z' });

  // Unfiltered: all three are present (Twitch posts are NOT hidden by default).
  const all = loadPostHistory(A1);
  const allExt = all.posts.map((p) => p.externalPostId).sort();
  assert.deepEqual(allExt, ['ig-1', 'tw-clip', 'tw-vod'], 'Twitch posts show under the All filter');

  // Platform filter → Twitch returns exactly the VOD + clip.
  const tw = loadPostHistory(A1, { platform: 'twitch' });
  assert.deepEqual(tw.posts.map((p) => p.externalPostId).sort(), ['tw-clip', 'tw-vod']);

  // Type categories: VOD ('video') → Videos; clip ('clip') → Reels.
  const vids = loadPostHistory(A1, { platform: 'twitch', type: 'video' });
  assert.deepEqual(vids.posts.map((p) => p.externalPostId), ['tw-vod'], 'VOD surfaces under Videos');
  const reels = loadPostHistory(A1, { platform: 'twitch', type: 'reel' });
  assert.deepEqual(reels.posts.map((p) => p.externalPostId), ['tw-clip'], 'clip surfaces under Reels');
  closeDatabase();
});

test('loadPostHistory: sort=topEngagement orders by latest metric engagement_rate desc', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Engagement Artist');
  const low  = seedPost(db, A1, { externalPostId: 'low',  publishedAt: '2026-05-03T00:00:00.000Z' });
  const high = seedPost(db, A1, { externalPostId: 'high', publishedAt: '2026-05-01T00:00:00.000Z' });
  const none = seedPost(db, A1, { externalPostId: 'none', publishedAt: '2026-05-02T00:00:00.000Z' });
  // Engagement is DERIVED as (likes + comments) / views * 100 (the stored
  // engagement_rate column is always empty). high = (99+9)/100*100 = 108;
  // low = (10+1)/100*100 = 11; `none` has no metric point → sinks to the bottom.
  // `high` is the OLDEST published, so topEngagement must still float it to top.
  seedMetric(db, low,  '2026-05-04T00:00:00.000Z', { likes: 10, comments: 1, views: 100 });
  seedMetric(db, high, '2026-05-04T00:00:00.000Z', { likes: 99, comments: 9, views: 100 });

  const out = loadPostHistory(A1, { sort: 'topEngagement' });
  const order = out.posts.map((p) => p.externalPostId);
  assert.deepEqual(order, ['high', 'low', 'none']);
  assert.equal(out.posts[0].engagementRate, 108);
  closeDatabase();
});

test('loadPostHistory: caption falls back to title, then description, then "Untitled post"', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Fallback Artist');
  seedPost(db, A1, { externalPostId: 'cap', caption: 'real caption', title: 't', description: 'd', publishedAt: '2026-05-04T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'ttl', title: 'the title', description: 'd', publishedAt: '2026-05-03T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'desc', description: 'the description', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'none', publishedAt: '2026-05-01T00:00:00.000Z' });

  const out = loadPostHistory(A1);
  const byExt = Object.fromEntries(out.posts.map((p) => [p.externalPostId, p.caption]));
  assert.equal(byExt['cap'], 'real caption');
  assert.equal(byExt['ttl'], 'the title');
  assert.equal(byExt['desc'], 'the description');
  assert.equal(byExt['none'], 'Untitled post');
  closeDatabase();
});

test('loadPostHistory: missing metric points yield null numeric fields (honest unknown, not fabricated 0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Metrics Artist');
  seedPost(db, A1, { externalPostId: 'nometrics', caption: 'lonely', publishedAt: '2026-05-01T00:00:00.000Z' });
  const out = loadPostHistory(A1);
  const p = out.posts[0];
  assert.equal(p.likes, null);
  assert.equal(p.comments, null);
  assert.equal(p.views, null);
  // Engagement is derived from views; with no metric point (no views) it is an
  // honest null (the UI renders "—"), not a fabricated 0%.
  assert.equal(p.engagementRate, null);
  closeDatabase();
});

test('loadPostHistory: latest metric point per post wins (MAX captured_at)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Latest Metric Artist');
  const postId = seedPost(db, A1, { externalPostId: 'metricwin', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedMetric(db, postId, '2026-05-01T00:00:00.000Z', { likes: 10, views: 100 });
  seedMetric(db, postId, '2026-05-09T00:00:00.000Z', { likes: 999, views: 9000 });
  seedMetric(db, postId, '2026-05-05T00:00:00.000Z', { likes: 50, views: 500 });
  const out = loadPostHistory(A1);
  assert.equal(out.posts[0].likes, 999);
  assert.equal(out.posts[0].views, 9000);
  closeDatabase();
});

test('loadPostHistory: default sort is most-recent published_at first', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Recent Sort');
  seedPost(db, A1, { externalPostId: 'old',    publishedAt: '2026-01-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'newest', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'mid',    publishedAt: '2026-03-01T00:00:00.000Z' });
  const out = loadPostHistory(A1);
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['newest', 'mid', 'old']);
  closeDatabase();
});

test('loadPostHistory: soft-deleted posts (deleted_at set) are excluded from list and total', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Soft Delete Artist');
  seedPost(db, A1, { externalPostId: 'live',    publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'deleted', publishedAt: '2026-05-02T00:00:00.000Z', deletedAt: '2026-05-03T00:00:00.000Z' });
  const out = loadPostHistory(A1);
  assert.equal(out.total, 1);
  assert.equal(out.posts.length, 1);
  assert.equal(out.posts[0].externalPostId, 'live');
  closeDatabase();
});

test('loadPostHistory: only the requested account is returned', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  seedPost(db, A1, { externalPostId: 'a1-post', caption: 'mine',    publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A2, { externalPostId: 'a2-post', caption: 'theirs',  publishedAt: '2026-05-01T00:00:00.000Z' });
  const out = loadPostHistory(A1);
  assert.equal(out.total, 1);
  assert.equal(out.posts.length, 1);
  assert.equal(out.posts[0].caption, 'mine');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (3) opts behavior: sort / limit / offset / platform filter
// ---------------------------------------------------------------------------

test('loadPostHistory: sort=oldest returns ascending published_at', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Oldest Sort');
  seedPost(db, A1, { externalPostId: 'old',    publishedAt: '2026-01-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'newest', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'mid',    publishedAt: '2026-03-01T00:00:00.000Z' });
  const out = loadPostHistory(A1, { sort: 'oldest' });
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['old', 'mid', 'newest']);
  closeDatabase();
});

test('loadPostHistory: sort=mostLikes orders by latest-metric likes descending', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Likes Sort');
  const a = seedPost(db, A1, { externalPostId: 'a', publishedAt: '2026-05-01T00:00:00.000Z' });
  const b = seedPost(db, A1, { externalPostId: 'b', publishedAt: '2026-05-02T00:00:00.000Z' });
  const c = seedPost(db, A1, { externalPostId: 'c', publishedAt: '2026-05-03T00:00:00.000Z' });
  seedMetric(db, a, NOW, { likes: 5 });
  seedMetric(db, b, NOW, { likes: 500 });
  seedMetric(db, c, NOW, { likes: 50 });
  const out = loadPostHistory(A1, { sort: 'mostLikes' });
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['b', 'c', 'a']);
  closeDatabase();
});

test('loadPostHistory: sort=mostViews orders by latest-metric views descending', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Views Sort');
  const a = seedPost(db, A1, { externalPostId: 'a', publishedAt: '2026-05-01T00:00:00.000Z' });
  const b = seedPost(db, A1, { externalPostId: 'b', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedMetric(db, a, NOW, { views: 9000 });
  seedMetric(db, b, NOW, { views: 10 });
  const out = loadPostHistory(A1, { sort: 'mostViews' });
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['a', 'b']);
  closeDatabase();
});

test('loadPostHistory: unknown sort value falls back to recent', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Bad Sort');
  seedPost(db, A1, { externalPostId: 'old',    publishedAt: '2026-01-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'newest', publishedAt: '2026-05-01T00:00:00.000Z' });
  const out = loadPostHistory(A1, { sort: 'totally-not-a-sort' });
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['newest', 'old']);
  closeDatabase();
});

test('loadPostHistory: limit caps the list but total stays the full count', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Limit Artist');
  for (let i = 0; i < 5; i++) {
    seedPost(db, A1, { externalPostId: `p${i}`, publishedAt: `2026-05-0${i + 1}T00:00:00.000Z` });
  }
  const out = loadPostHistory(A1, { limit: 2 });
  assert.equal(out.total, 5);
  assert.equal(out.posts.length, 2);
  closeDatabase();
});

test('loadPostHistory: offset pages through results', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Offset Artist');
  // published descending: p4 (newest) ... p0 (oldest)
  for (let i = 0; i < 5; i++) {
    seedPost(db, A1, { externalPostId: `p${i}`, publishedAt: `2026-05-0${i + 1}T00:00:00.000Z` });
  }
  const page1 = loadPostHistory(A1, { limit: 2, offset: 0 });
  const page2 = loadPostHistory(A1, { limit: 2, offset: 2 });
  assert.deepEqual(page1.posts.map((p) => p.externalPostId), ['p4', 'p3']);
  assert.deepEqual(page2.posts.map((p) => p.externalPostId), ['p2', 'p1']);
  closeDatabase();
});

test('loadPostHistory: limit is clamped to a maximum of 500', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Oversized Limit');
  for (let i = 0; i < 10; i++) {
    seedPost(db, A1, { externalPostId: `p${i}`, publishedAt: `2026-05-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` });
  }
  // A huge limit must not throw; it should clamp and still return the rows that exist.
  const out = loadPostHistory(A1, { limit: 10_000_000 });
  assert.equal(out.total, 10);
  assert.equal(out.posts.length, 10);
  closeDatabase();
});

test('loadPostHistory: platform filter matches the compound platform_key', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Platform Key Filter');
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram',   basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'ig2', platformKey: 'instagram_2', basePlatform: 'instagram', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok',      basePlatform: 'tiktok',    publishedAt: '2026-05-03T00:00:00.000Z' });
  const out = loadPostHistory(A1, { platform: 'instagram_2' });
  assert.equal(out.total, 1);
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['ig2']);
  closeDatabase();
});

test('loadPostHistory: platform filter matches base_platform across compound keys', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Base Platform Filter');
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram',   basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'ig2', platformKey: 'instagram_2', basePlatform: 'instagram', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok',      basePlatform: 'tiktok',    publishedAt: '2026-05-03T00:00:00.000Z' });
  const out = loadPostHistory(A1, { platform: 'instagram' });
  // base_platform 'instagram' OR platform_key 'instagram' → both IG rows.
  assert.equal(out.total, 2);
  assert.deepEqual(out.posts.map((p) => p.externalPostId).sort(), ['ig1', 'ig2']);
  closeDatabase();
});

test('loadPostHistory: platform filter with no matches returns an empty, well-formed result', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Platform Match');
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  const out = loadPostHistory(A1, { platform: 'youtube' });
  assert.equal(out.accountId, A1);
  assert.equal(out.total, 0);
  assert.deepEqual(out.posts, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Edge cases: ordering with null published_at, oversized values, scraper-ish junk
// ---------------------------------------------------------------------------

test('loadPostHistory: posts with null published_at sort last under recent, fall back to indexed_at order', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Null Published');
  seedPost(db, A1, { externalPostId: 'dated',   publishedAt: '2026-05-01T00:00:00.000Z', indexedAt: '2026-05-01T00:00:00.000Z' });
  // Two undated posts; recent sort tiebreaks on indexed_at DESC.
  seedPost(db, A1, { externalPostId: 'undated-early', publishedAt: null, indexedAt: '2026-04-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'undated-late',  publishedAt: null, indexedAt: '2026-04-15T00:00:00.000Z' });
  const out = loadPostHistory(A1);
  assert.equal(out.total, 3);
  // NULLS LAST: the dated post is first, then undated by indexed_at DESC.
  assert.deepEqual(
    out.posts.map((p) => p.externalPostId),
    ['dated', 'undated-late', 'undated-early']
  );
  // null published_at is surfaced as null, not coerced.
  const undated = out.posts.find((p) => p.externalPostId === 'undated-late');
  assert.equal(undated.publishedAt, null);
  closeDatabase();
});

test('loadPostHistory: oversized metric values and very long captions pass through intact', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Oversized Artist');
  const bigLikes = Number.MAX_SAFE_INTEGER;
  const longCaption = 'x'.repeat(50_000);
  const postId = seedPost(db, A1, { externalPostId: 'whale', caption: longCaption, publishedAt: '2026-05-01T00:00:00.000Z' });
  seedMetric(db, postId, NOW, { likes: bigLikes, views: bigLikes, comments: 123456789 });
  const out = loadPostHistory(A1);
  const p = out.posts[0];
  assert.equal(p.likes, bigLikes);
  assert.equal(p.views, bigLikes);
  assert.equal(p.comments, 123456789);
  assert.equal(p.caption.length, 50_000);
  closeDatabase();
});

test('loadPostHistory: partial scraper payload (only external id, empty strings) does not throw and is well-formed', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Partial Scraper');
  // Simulate a thin/partial scraper row: empty-string caption/title/description, no url, no published_at.
  seedPost(db, A1, {
    externalPostId: 'thin',
    caption: '',
    title: '',
    description: '',
    url: '',
    publishedAt: null,
  });
  const out = loadPostHistory(A1);
  assert.equal(out.total, 1);
  const p = out.posts[0];
  // Empty strings are falsy → caption falls through to "Untitled post".
  assert.equal(p.caption, 'Untitled post');
  // Empty url string is falsy → coerced to null by the read model.
  assert.equal(p.url, null);
  assert.equal(p.publishedAt, null);
  assert.equal(p.likes, null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (4) Stage-5 type + rangeDays filters (Posts screen controls must drive data)
// ---------------------------------------------------------------------------

test('loadPostHistory: type filter matches post_type and excludes others', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Type Filter');
  seedPost(db, A1, { externalPostId: 'r1', postType: 'reel',  publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'v1', postType: 'video', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'p1', postType: 'post',  publishedAt: '2026-05-03T00:00:00.000Z' });
  const out = loadPostHistory(A1, { type: 'reel' });
  assert.equal(out.total, 1);
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['r1']);
  closeDatabase();
});

test('loadPostHistory: type filter is case-insensitive', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Type Case');
  seedPost(db, A1, { externalPostId: 'R', postType: 'Reel', publishedAt: '2026-05-01T00:00:00.000Z' });
  const out = loadPostHistory(A1, { type: 'reel' });
  assert.equal(out.total, 1);
  assert.equal(out.posts[0].externalPostId, 'R');
  closeDatabase();
});

test('loadPostHistory: type filter composes with platform filter (AND)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Type x Platform');
  seedPost(db, A1, { externalPostId: 'ig-reel', platformKey: 'instagram', basePlatform: 'instagram', postType: 'reel', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk-reel', platformKey: 'tiktok',    basePlatform: 'tiktok',    postType: 'reel', publishedAt: '2026-05-02T00:00:00.000Z' });
  const out = loadPostHistory(A1, { type: 'reel', platform: 'instagram' });
  assert.equal(out.total, 1);
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['ig-reel']);
  closeDatabase();
});

test('loadPostHistory: rangeDays keeps only posts within the window (relative to now)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Range Filter');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
  seedPost(db, A1, { externalPostId: 'recent', publishedAt: daysAgo(5) });
  seedPost(db, A1, { externalPostId: 'old',    publishedAt: daysAgo(100) });
  const out = loadPostHistory(A1, { rangeDays: 28 });
  assert.equal(out.total, 1);
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['recent']);
  closeDatabase();
});

test('loadPostHistory: rangeDays excludes posts with unknown (null) published_at', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Range Null');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
  seedPost(db, A1, { externalPostId: 'recent', publishedAt: daysAgo(3) });
  seedPost(db, A1, { externalPostId: 'undated', publishedAt: null });
  const out = loadPostHistory(A1, { rangeDays: 28 });
  assert.equal(out.total, 1);
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['recent']);
  closeDatabase();
});

test('loadPostHistory: no type/range filter returns all (back-compat)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Filter');
  seedPost(db, A1, { externalPostId: 'a', postType: 'reel',  publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'b', postType: 'video', publishedAt: '2026-05-02T00:00:00.000Z' });
  const out = loadPostHistory(A1, {});
  assert.equal(out.total, 2);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (5) STREAMING_CATALOG_BASE_PLATFORMS exclusion (SONGS-AS-POSTS fix).
//
// Spotify and YouTube Music rows in `posts` are old Apify-era catalog tracks
// (post_type=NULL, streams as 'views', 0 likes/comments). They pollute Content
// performance and duplicate Discography. They must be excluded at read time.
// SoundCloud is a social audio platform — its track rows have real social
// engagement (likes, comments, reposts) and MUST NOT be excluded.
// ---------------------------------------------------------------------------

test('loadPostHistory: SONGS-AS-POSTS — spotify posts are excluded from Content performance', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Exclusion Artist');
  // Two catalog-style spotify posts (post_type NULL, like old Apify scraper).
  seedPost(db, A1, {
    externalPostId: 'sp-release-be-free', platformKey: 'spotify', basePlatform: 'spotify',
    caption: 'Release and Be Still', publishedAt: '2026-05-01T00:00:00.000Z',
  });
  seedPost(db, A1, {
    externalPostId: 'sp-crawl', platformKey: 'spotify', basePlatform: 'spotify',
    caption: 'Crawl Through Canyons', publishedAt: '2026-05-02T00:00:00.000Z',
  });
  // A social post from Instagram — must still appear.
  seedPost(db, A1, {
    externalPostId: 'ig-real', platformKey: 'instagram', basePlatform: 'instagram',
    caption: 'Real social post', publishedAt: '2026-05-03T00:00:00.000Z',
  });

  const out = loadPostHistory(A1);
  assert.equal(out.total, 1, 'spotify catalog rows excluded; only social post counted');
  assert.equal(out.posts.length, 1);
  assert.equal(out.posts[0].externalPostId, 'ig-real', 'only the Instagram post is returned');
  assert.ok(!out.posts.some((p) => p.basePlatform === 'spotify'), 'no spotify row in results');
  closeDatabase();
});

test('loadPostHistory: SONGS-AS-POSTS — youtubemusic posts are excluded from Content performance', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'YTM Exclusion Artist');
  // YouTube Music catalog tracks (base_platform='youtubemusic').
  seedPost(db, A1, {
    externalPostId: 'ytm-1', platformKey: 'youtubemusic', basePlatform: 'youtubemusic',
    caption: 'YTM Track One', publishedAt: '2026-05-01T00:00:00.000Z',
  });
  seedPost(db, A1, {
    externalPostId: 'ytm-2', platformKey: 'youtubemusic', basePlatform: 'youtubemusic',
    caption: 'YTM Track Two', publishedAt: '2026-05-02T00:00:00.000Z',
  });
  // A real YouTube (non-Music) video post — must still appear.
  seedPost(db, A1, {
    externalPostId: 'yt-video', platformKey: 'youtube', basePlatform: 'youtube',
    caption: 'YouTube video post', postType: 'video', publishedAt: '2026-05-03T00:00:00.000Z',
  });

  const out = loadPostHistory(A1);
  assert.equal(out.total, 1, 'youtubemusic catalog rows excluded; youtube video present');
  assert.equal(out.posts[0].externalPostId, 'yt-video', 'only the YouTube video is returned');
  assert.ok(!out.posts.some((p) => p.basePlatform === 'youtubemusic'), 'no youtubemusic row in results');
  closeDatabase();
});

test('loadPostHistory: SONGS-AS-POSTS — SoundCloud tracks are NOT excluded (social audio platform)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'SoundCloud Artist');
  // SoundCloud tracks have real social engagement (likes, comments, reposts).
  const scId = seedPost(db, A1, {
    externalPostId: 'sc-track-1', platformKey: 'soundcloud', basePlatform: 'soundcloud',
    caption: 'My Track', publishedAt: '2026-05-01T00:00:00.000Z',
  });
  seedMetric(db, scId, NOW, { likes: 42, comments: 5, views: 1200 });

  const out = loadPostHistory(A1);
  assert.equal(out.total, 1, 'SoundCloud track is present in Content performance');
  assert.equal(out.posts[0].externalPostId, 'sc-track-1');
  assert.equal(out.posts[0].basePlatform, 'soundcloud');
  assert.equal(out.posts[0].likes, 42);
  closeDatabase();
});

test('loadPostHistory: SONGS-AS-POSTS — spotify compound key (e.g. spotify_2) is also excluded', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Compound Spotify');
  // A compound spotify key — still a streaming catalog platform, must be excluded.
  seedPost(db, A1, {
    externalPostId: 'sp2-track', platformKey: 'spotify_2', basePlatform: 'spotify',
    caption: 'Compound track', publishedAt: '2026-05-01T00:00:00.000Z',
  });
  seedPost(db, A1, {
    externalPostId: 'ig-live', platformKey: 'instagram', basePlatform: 'instagram',
    publishedAt: '2026-05-02T00:00:00.000Z',
  });

  const out = loadPostHistory(A1);
  assert.equal(out.total, 1, 'compound spotify_2 row also excluded');
  assert.equal(out.posts[0].externalPostId, 'ig-live');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (5b) Platform-aware NULL post_type routing (TYPE FILTER LYING fix).
//
// TikTok posts with NULL/empty post_type display as "Reel" (base-aware fallback
// in postTypeLabel), but the old type filter matched them under "Posts" (via the
// '' token in the post bucket). The fix routes NULL/empty post_type on TikTok
// to the reel bucket, and only to the post bucket on non-reel-default platforms.
// ---------------------------------------------------------------------------

test('loadPostHistory: type=post does NOT include TikTok rows with NULL post_type (reel-default platform)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'TikTok Type Artist');
  // TikTok post with NULL type → displays as "Reel", should NOT match "Posts" filter.
  seedPost(db, A1, { externalPostId: 'tk-null', platformKey: 'tiktok', basePlatform: 'tiktok',
    postType: null, caption: 'TikTok NULL type', publishedAt: '2026-05-01T00:00:00.000Z' });
  // Instagram post with NULL type → displays as "Post", SHOULD match "Posts" filter.
  seedPost(db, A1, { externalPostId: 'ig-null', platformKey: 'instagram', basePlatform: 'instagram',
    postType: null, caption: 'IG NULL type', publishedAt: '2026-05-02T00:00:00.000Z' });
  // A real explicit post (post_type='post') → must match "Posts" filter.
  seedPost(db, A1, { externalPostId: 'fb-post', platformKey: 'facebook', basePlatform: 'facebook',
    postType: 'post', caption: 'FB explicit post', publishedAt: '2026-05-03T00:00:00.000Z' });

  const posts = loadPostHistory(A1, { type: 'post' });
  const ids = posts.posts.map((p) => p.externalPostId).sort();
  assert.ok(!ids.includes('tk-null'), 'TikTok NULL post_type must NOT appear under Posts filter');
  assert.ok(ids.includes('ig-null'), 'Instagram NULL post_type must appear under Posts filter');
  assert.ok(ids.includes('fb-post'), 'explicit post type must appear under Posts filter');
  closeDatabase();
});

test('loadPostHistory: type=reel INCLUDES TikTok rows with NULL post_type (reel-default platform)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'TikTok Reel Artist');
  // TikTok post with NULL type → should surface under Reels filter.
  seedPost(db, A1, { externalPostId: 'tk-null', platformKey: 'tiktok', basePlatform: 'tiktok',
    postType: null, caption: 'TikTok NULL type', publishedAt: '2026-05-01T00:00:00.000Z' });
  // TikTok post with explicit 'short' type → also Reels.
  seedPost(db, A1, { externalPostId: 'tk-short', platformKey: 'tiktok', basePlatform: 'tiktok',
    postType: 'short', caption: 'TikTok Short', publishedAt: '2026-05-02T00:00:00.000Z' });
  // Instagram NULL post_type → NOT reel on IG (no reel default), must NOT appear.
  seedPost(db, A1, { externalPostId: 'ig-null', platformKey: 'instagram', basePlatform: 'instagram',
    postType: null, caption: 'IG NULL type', publishedAt: '2026-05-03T00:00:00.000Z' });
  // IG explicit reel type → must appear.
  seedPost(db, A1, { externalPostId: 'ig-reel', platformKey: 'instagram', basePlatform: 'instagram',
    postType: 'reel', caption: 'IG Reel', publishedAt: '2026-05-04T00:00:00.000Z' });

  const reels = loadPostHistory(A1, { type: 'reel' });
  const ids = reels.posts.map((p) => p.externalPostId).sort();
  assert.ok(ids.includes('tk-null'), 'TikTok NULL post_type must appear under Reels filter');
  assert.ok(ids.includes('tk-short'), 'TikTok explicit short must appear under Reels filter');
  assert.ok(!ids.includes('ig-null'), 'Instagram NULL post_type must NOT appear under Reels filter');
  assert.ok(ids.includes('ig-reel'), 'Instagram explicit reel must appear under Reels filter');
  closeDatabase();
});

// B10: 'Top video engagement' / type=video must INCLUDE NULL-typed YouTube
// rows — the YouTube scraper doesn't always populate post_type, but every
// YouTube post IS long-form video (the same platform-inference this file's
// _classifyPostCategory already applies for the "vs typical" baseline).
// _buildTypeClause previously had NO NULL arm for the 'video' category (unlike
// 'reel'/'post', which are already platform-gated for NULL routing), so these
// rows silently dropped out of "Top video engagement" ranking.
test('loadPostHistory: type=video INCLUDES YouTube rows with NULL post_type (video-default platform, B10)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Video Type Artist');
  // Explicit video type → matches Videos filter.
  seedPost(db, A1, { externalPostId: 'yt-video', platformKey: 'youtube', basePlatform: 'youtube',
    postType: 'video', caption: 'YT video', publishedAt: '2026-05-01T00:00:00.000Z' });
  // YouTube NULL type → IS video (video-default platform), must appear.
  seedPost(db, A1, { externalPostId: 'yt-null', platformKey: 'youtube', basePlatform: 'youtube',
    postType: null, caption: 'YT untyped', publishedAt: '2026-05-02T00:00:00.000Z' });
  // Instagram NULL type → NOT video on IG (no video default), must NOT appear.
  seedPost(db, A1, { externalPostId: 'ig-null', platformKey: 'instagram', basePlatform: 'instagram',
    postType: null, caption: 'IG untyped', publishedAt: '2026-05-03T00:00:00.000Z' });

  const vids = loadPostHistory(A1, { type: 'video' });
  const ids = vids.posts.map((p) => p.externalPostId);
  assert.ok(ids.includes('yt-video'), 'explicit video type is returned under Videos filter');
  assert.ok(ids.includes('yt-null'), 'YouTube NULL type IS returned under Videos filter (B10)');
  assert.ok(!ids.includes('ig-null'), 'Instagram NULL type is NOT returned under Videos filter');
  closeDatabase();
});

// B10 companion: type=video ranks a NULL-typed YouTube post by its engagement
// (the concrete "Top video engagement" sort mode), not just presence-filtered.
test('loadPostHistory: NULL-typed YouTube post appears in Top video engagement ranking (B10)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Top Video Engagement Artist');
  const nullTyped = seedPost(db, A1, { externalPostId: 'yt-null-eng', platformKey: 'youtube', basePlatform: 'youtube',
    postType: null, caption: 'Untyped YT upload', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedMetric(db, nullTyped, '2026-05-02T00:00:00.000Z', { views: 1000, likes: 100, comments: 10 });

  const result = loadPostHistory(A1, { type: 'video', sort: 'topEngagement' });
  const ids = result.posts.map((p) => p.externalPostId);
  assert.ok(ids.includes('yt-null-eng'), 'NULL-typed YouTube post must rank under Top video engagement');
  closeDatabase();
});

// B10 companion: the 'post' bucket's NULL exclusion must also exclude
// video-default platforms (YouTube), not just reel-default platforms, so a
// NULL-typed YouTube row is never double-counted into BOTH 'video' and 'post'.
test("loadPostHistory: type=post does NOT include YouTube rows with NULL post_type (video-default platform, B10)", () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'YouTube Post Exclusion Artist');
  seedPost(db, A1, { externalPostId: 'yt-null', platformKey: 'youtube', basePlatform: 'youtube',
    postType: null, caption: 'YT untyped', publishedAt: '2026-05-01T00:00:00.000Z' });

  const posts = loadPostHistory(A1, { type: 'post' });
  const ids = posts.posts.map((p) => p.externalPostId);
  assert.ok(!ids.includes('yt-null'), 'YouTube NULL post_type must NOT appear under Posts filter (it is video)');
  closeDatabase();
});

test('loadPostHistory: non-spotify posts are unaffected by catalog exclusion (exact key set)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Unaffected IG');
  seedPost(db, A1, {
    externalPostId: 'ig-september', platformKey: 'instagram', basePlatform: 'instagram',
    caption: 'September', publishedAt: '2026-05-10T00:00:00.000Z',
  });

  const out = loadPostHistory(A1);
  const p = out.posts[0];
  // FIX-11: typicalMultiple is now part of the returned shape.
  // HARD-016: shares and saves added (TikTok; null for platforms that don't report them).
  // 2026-09-25 optimize-16 w0-7: capturedAt added (the latest metric point's own
  // capture time, content-false-capture-date) — additive.
  // 2026-09-25 optimize-16 w2a1i: autoGroupKey added (the §5.3 stage-1
  // automatic group, computed server-side over the whole post set) — additive.
  // 2026-10-26 release-18 insights: typicalRange added (25th–75th percentile of
  // views over 12 weeks; null when the population is under 5) — additive.
  // 2026-11-17 1.9 D Content Task 6: sourceFacts added (the latest metric
  // point's source card; null when never measured) — additive.
  assert.deepEqual(Object.keys(p).sort(), [
    'autoGroupKey', 'basePlatform', 'caption', 'captionMissing', 'capturedAt', 'comments', 'coverUrl', 'engagementRate',
    'externalPostId', 'groupId', 'handle', 'id', 'likes', 'platform', 'platformLabel',
    'postType', 'profileUrl', 'publishedAt', 'saves', 'shares', 'sourceFacts', 'typicalMultiple', 'typicalRange', 'url', 'views',
  ]);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (6) Multi-select platform filter (3.5 — Posts multi-select).
//     `platform` accepts a single string (back-compat) OR an array of keys.
//     Empty array = "show all" (no clause). A non-empty array is OR-ed: a post
//     matches if its platform_key OR base_platform is any of the selected keys.
//     The filter is AND-ed with persona scope.
// ---------------------------------------------------------------------------

test('loadPostHistory: empty platform array returns ALL posts (= show all, no clause)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Empty Array Filter');
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok',    basePlatform: 'tiktok',    publishedAt: '2026-05-02T00:00:00.000Z' });
  const out = loadPostHistory(A1, { platform: [] });
  assert.equal(out.total, 2, 'empty array emits no platform filter');
  assert.deepEqual(out.posts.map((p) => p.externalPostId).sort(), ['ig1', 'tk1']);
  closeDatabase();
});

test('loadPostHistory: multi-platform array matches the UNION of selected platforms (incl. compound keys)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Multi Platform');
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram',   basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'ig2', platformKey: 'instagram_2', basePlatform: 'instagram', publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok',      basePlatform: 'tiktok',    publishedAt: '2026-05-03T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'yt1', platformKey: 'youtube',     basePlatform: 'youtube',   publishedAt: '2026-05-04T00:00:00.000Z' });
  const out = loadPostHistory(A1, { platform: ['instagram', 'tiktok'] });
  // base_platform 'instagram' picks up the compound key too; youtube excluded.
  assert.equal(out.total, 3, 'IG (base + compound) + TikTok matched; YouTube excluded');
  assert.deepEqual(out.posts.map((p) => p.externalPostId).sort(), ['ig1', 'ig2', 'tk1']);
  closeDatabase();
});

test('loadPostHistory: single-string platform still works (back-compat)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'String Back Compat');
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok',    basePlatform: 'tiktok',    publishedAt: '2026-05-02T00:00:00.000Z' });
  const out = loadPostHistory(A1, { platform: 'tiktok' });
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['tk1']);
  closeDatabase();
});

test('loadPostHistory: multi-platform filter is AND-ed with persona scope (intersection, honest empty)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Platform x Persona');
  // Persona Alpha owns instagram + youtube only (tiktok belongs to no persona).
  seedPlatform(db, A1, { platformKey: 'instagram', basePlatform: 'instagram' });
  seedPlatform(db, A1, { platformKey: 'tiktok',    basePlatform: 'tiktok' });
  seedPlatform(db, A1, { platformKey: 'youtube',   basePlatform: 'youtube' });
  const alpha = upsertPersona({ accountId: A1, name: 'Alpha', isPrimary: true });
  assignPlatformToPersona({ accountId: A1, platformKey: 'instagram', personaId: alpha.id });
  assignPlatformToPersona({ accountId: A1, platformKey: 'youtube',   personaId: alpha.id });
  seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-05-01T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok',    basePlatform: 'tiktok',    publishedAt: '2026-05-02T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'yt1', platformKey: 'youtube',   basePlatform: 'youtube',   publishedAt: '2026-05-03T00:00:00.000Z' });

  // Select instagram + tiktok, scoped to Alpha (instagram + youtube) → IG only.
  const out = loadPostHistory(A1, { platform: ['instagram', 'tiktok'], personaId: alpha.id });
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['ig1'], 'platform ∩ persona = instagram only');

  // A selected platform OUTSIDE the persona → correctly empty, no crash.
  const empty = loadPostHistory(A1, { platform: ['tiktok'], personaId: alpha.id });
  assert.equal(empty.total, 0, 'platform outside the persona yields an honest empty set');
  assert.deepEqual(empty.posts, []);
  closeDatabase();
});

test('loadPostHistory: PARAM-ORDER regression — multi-platform + non-default limit/offset returns correct rows', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Param Order');
  // 4 matched posts (instagram + tiktok) + 2 youtube posts that MUST be excluded.
  // The youtube posts are the NEWEST, so if the platform IN-clause params shifted
  // into the limit/offset slots they would leak into the page — they must not.
  seedPost(db, A1, { externalPostId: 'ig-a', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-05-06T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk-b', platformKey: 'tiktok',    basePlatform: 'tiktok',    publishedAt: '2026-05-05T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'ig-c', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-05-04T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'tk-d', platformKey: 'tiktok',    basePlatform: 'tiktok',    publishedAt: '2026-05-03T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'yt-x', platformKey: 'youtube',   basePlatform: 'youtube',   publishedAt: '2026-05-10T00:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'yt-y', platformKey: 'youtube',   basePlatform: 'youtube',   publishedAt: '2026-05-09T00:00:00.000Z' });

  // recent order of the 4 matched: ig-a, tk-b, ig-c, tk-d. offset 1, limit 2 → [tk-b, ig-c].
  const out = loadPostHistory(A1, { platform: ['instagram', 'tiktok'], sort: 'recent', limit: 2, offset: 1 });
  assert.equal(out.total, 4, 'count query honors the platform IN-clause (youtube excluded)');
  assert.deepEqual(out.posts.map((p) => p.externalPostId), ['tk-b', 'ig-c'], 'limit/offset bind AFTER the platform params — no shift');
  assert.ok(!out.posts.some((p) => p.externalPostId.startsWith('yt')), 'no youtube rows leaked into the page');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// BS-EMPTY-1: Bluesky views are null in the VM (not-applicable, not 0)
//
// Bluesky has no view/impression metric at all. The scraper stores views=0
// because it has nothing to store, but COALESCE(0) is indistinguishable in
// SQL from a genuine measured-zero. The read model must override views to null
// for all bluesky posts so the UI can render "—" (not-applicable) instead of
// "0 views" implying a real (but zero) measurement.
// ---------------------------------------------------------------------------

test('BS-EMPTY-1: Bluesky post views is null in VM (not 0) — not-applicable, not a real zero', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Bluesky Artist');
  // Seed a bluesky post WITH a metric point that stores views=0
  // (mirrors what the Bluesky scraper actually writes).
  const postId = seedPost(db, A1, {
    externalPostId: 'at://did:plc:abc123/app.bsky.feed.post/xyz',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    caption: 'Hello from Bluesky',
    publishedAt: '2026-05-10T12:00:00.000Z',
  });
  seedMetric(db, postId, '2026-05-10T13:00:00.000Z', { likes: 42, comments: 5, views: 0 });

  const out = loadPostHistory(A1);
  assert.equal(out.total, 1);
  const p = out.posts[0];
  assert.equal(p.basePlatform, 'bluesky');
  // views must be null (not-applicable), not 0.
  assert.equal(p.views, null,
    'Bluesky views must be null in the VM so the UI can render — rather than 0');
  // likes and comments are real metrics and must pass through.
  assert.equal(p.likes, 42);
  assert.equal(p.comments, 5);
  closeDatabase();
});

test('BS-EMPTY-1b: Bluesky post with no metric point also yields views=null', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Bluesky No Metric');
  seedPost(db, A1, {
    externalPostId: 'at://did:plc:def456/app.bsky.feed.post/abc',
    platformKey: 'bluesky',
    basePlatform: 'bluesky',
    caption: 'Second post',
    publishedAt: '2026-05-11T00:00:00.000Z',
  });
  // No metric point at all.
  const out = loadPostHistory(A1);
  const p = out.posts[0];
  assert.equal(p.basePlatform, 'bluesky');
  assert.equal(p.views, null,
    'Bluesky post with no metric point must also have views=null, not COALESCE 0');
  closeDatabase();
});

// HARD-019 REVERSES THIS TEST'S ORIGINAL CLAIM. It used to assert that an
// Instagram `views = 0` is "a real measurement" that must render as 0. It is not:
// `views` is a LIFETIME counter, and across the owner's entire workspace it has
// never once been observed at 0 as a genuine reading — 710 IG image rows carry a
// 0 the capture path fabricated, and the platforms that do measure views (tiktok
// 3,213 rows, youtube 3,010) have no 0 rows at all. compare-read-model has always
// applied `measured iff views > 0`; every other read model trusted the column and
// printed the fabrication. The rule is now shared, so this surface agrees.
test('HARD-019: an Instagram views=0 is a failed read, not a measured zero', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Instagram Check');
  const postId = seedPost(db, A1, {
    externalPostId: 'ig-view-check',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    publishedAt: '2026-05-10T00:00:00.000Z',
  });
  seedMetric(db, postId, NOW, { likes: 10, views: 0 });

  const out = loadPostHistory(A1);
  const p = out.posts[0];
  assert.equal(p.basePlatform, 'instagram');
  assert.equal(p.views, null,
    'a 0 on a lifetime view counter must render "—", never a confident "0 views"');
  assert.equal(p.likes, 10,
    'the metrics that WERE measured are untouched — this gate is views-only');
  closeDatabase();
});

test('HARD-019: a real Instagram view count still flows through untouched', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Instagram Real Views');
  const postId = seedPost(db, A1, {
    externalPostId: 'ig-real-views',
    platformKey: 'instagram',
    basePlatform: 'instagram',
    postType: 'reel',
    publishedAt: '2026-05-10T00:00:00.000Z',
  });
  seedMetric(db, postId, NOW, { likes: 10, views: 7564732 });

  const out = loadPostHistory(A1);
  assert.equal(out.posts[0].views, 7564732,
    'the gate must never delete a measurement — that is the other half of the defect');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// POST-01: population-wide "Top post" aggregate (not page-scoped)
// ---------------------------------------------------------------------------

test('POST-01: aggregates.topPost reflects the TRUE population top even when it is not on page 1', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Top Post Check');

  // Seed 3 posts, sorted 'recent' (published_at DESC) so the page-1 order is
  // NOT view-count order. The highest-view post ("the real hit") is the OLDEST
  // (published first) — with limit=2 sorted by recency, it lands on page 2,
  // never appearing in the page-1 loaded list a page-scoped reduce would use.
  const hitId = seedPost(db, A1, {
    externalPostId: 'post-hit',
    caption: 'The real hit',
    publishedAt: '2026-05-01T00:00:00.000Z', // oldest → last in 'recent' order
  });
  seedMetric(db, hitId, NOW, { likes: 500, comments: 20, views: 999000 });

  const midId = seedPost(db, A1, {
    externalPostId: 'post-mid',
    caption: 'Middle post',
    publishedAt: '2026-05-15T00:00:00.000Z',
  });
  seedMetric(db, midId, NOW, { likes: 50, comments: 5, views: 5000 });

  const newestId = seedPost(db, A1, {
    externalPostId: 'post-newest',
    caption: 'Newest post',
    publishedAt: '2026-05-25T00:00:00.000Z', // newest → first in 'recent' order
  });
  seedMetric(db, newestId, NOW, { likes: 10, comments: 1, views: 1000 });

  // sort='recent' + limit=2: page 1 = [newest, mid] — "the real hit" (highest
  // views) is NOT in the loaded page.
  const out = loadPostHistory(A1, { sort: 'recent', limit: 2, offset: 0 });
  assert.equal(out.posts.length, 2, 'page 1 has 2 rows');
  assert.ok(
    !out.posts.some((p) => p.id === hitId),
    'sanity check: the true top post is NOT on the loaded page',
  );

  assert.ok(out.aggregates, 'aggregates present');
  assert.ok(out.aggregates.topPost, 'topPost present');
  assert.equal(out.aggregates.topPost.id, hitId, 'topPost is the population-wide max-views post');
  assert.equal(out.aggregates.topPost.views, 999000, 'topPost.views is the true max');
  assert.equal(out.aggregates.topPost.caption, 'The real hit');
  closeDatabase();
});

test('POST-01: aggregates.topPost is null when the filtered population has no view-reporting post', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Views Population');
  // Bluesky genuinely has no impression metric (still in PLATFORMS_NO_VIEWS), so a
  // Bluesky-only population has no view-reporting post → topPost must be null.
  const bsId = seedPost(db, A1, {
    externalPostId: 'bs-post',
    basePlatform: 'bluesky',
    platformKey: 'bluesky',
    caption: 'Bluesky post',
    publishedAt: '2026-05-10T00:00:00.000Z',
  });
  seedMetric(db, bsId, NOW, { likes: 40, comments: 2, views: 0 });

  const out = loadPostHistory(A1, { platform: ['bluesky'] });
  assert.ok(out.aggregates, 'aggregates present');
  assert.equal(out.aggregates.topPost, null, 'no view-reporting post → honest null, not a fabricated "top"');
  closeDatabase();
});

test('FIX-2: a DOM-scraped FB post with real views survives through the post-history read model', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'FB Views Survive');
  const fbId = seedPost(db, A1, {
    externalPostId: 'fb-viewed',
    basePlatform: 'facebook',
    platformKey: 'facebook',
    caption: 'FB reel with views',
    publishedAt: '2026-05-10T00:00:00.000Z',
  });
  // The DOM scraper genuinely extracts FB view counts — they must NOT be nulled.
  seedMetric(db, fbId, NOW, { likes: 40, comments: 2, views: 1234 });

  const out = loadPostHistory(A1, { platform: ['facebook'] });
  const p = out.posts.find((r) => r.externalPostId === 'fb-viewed');
  assert.ok(p, 'fb post present in list');
  assert.equal(p.views, 1234, 'FB views flow through post-history (no longer blanket-nulled)');
  // And it becomes the population-wide topPost (FB is view-reporting now).
  assert.ok(out.aggregates.topPost, 'topPost present');
  assert.equal(out.aggregates.topPost.id, fbId, 'the viewed FB post is the topPost');
  assert.equal(out.aggregates.topPost.views, 1234, 'topPost.views is the real FB count');
  closeDatabase();
});

test('POST-01: aggregates.topPost honors the same platform filter as the list', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Filtered Top Post');
  const igId = seedPost(db, A1, {
    externalPostId: 'ig-post',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    caption: 'Instagram post',
    publishedAt: '2026-05-10T00:00:00.000Z',
  });
  seedMetric(db, igId, NOW, { likes: 10, comments: 1, views: 100000 }); // biggest overall, but wrong platform

  const ttId = seedPost(db, A1, {
    externalPostId: 'tt-post',
    basePlatform: 'tiktok',
    platformKey: 'tiktok',
    caption: 'TikTok post',
    publishedAt: '2026-05-11T00:00:00.000Z',
  });
  seedMetric(db, ttId, NOW, { likes: 5, comments: 1, views: 500 });

  const out = loadPostHistory(A1, { platform: ['tiktok'] });
  assert.equal(out.aggregates.topPost.id, ttId, 'topPost is scoped to the platform filter, not the global max');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Period-gain (TOTAL VIEWS / TOP POST window semantics)
//
// When rangeDays > 0, aggregates.totalViews must reflect GAINED views in the
// window (not the lifetime cumulative total), mirroring dashboard viewsGained7d.
// All-time (rangeDays=0/null) keeps the lifetime sum.
// ---------------------------------------------------------------------------

// (a) Big-lifetime flat-week post: prior = 900,000; latest = 900,000 → gain = 0.
// This is the canonical "lifetime leakage" bug: the old code returned 900,000;
// the new code must return 0 for a flat week.
test('period-gain: flat-week post (prior == latest) contributes 0 to windowed totalViews', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Flat Week Artist');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

  const postId = seedPost(db, A1, {
    externalPostId: 'flat-week',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(60), // old post, well outside the 7d window
  });
  // Prior (before window): 900,000 views, captured 9 days ago.
  seedMetric(db, postId, daysAgo(9), { views: 900000, likes: 500, comments: 20 });
  // Latest (anchor): still 900,000 — no new views this week.
  seedMetric(db, postId, daysAgo(1), { views: 900000, likes: 505, comments: 21 });

  // All-time: lifetime sum = 900,000.
  const allTime = loadPostHistory(A1);
  assert.equal(allTime.aggregates.totalViews, 900000, 'all-time: lifetime latest = 900,000');

  // 7d window: gain = MAX(900,000 - 900,000, 0) = 0.
  const windowed = loadPostHistory(A1, { rangeDays: 7 });
  // rangeDays=7 restricts posts to published_at within last 7 days, so this OLD
  // post is excluded from the window entirely — totalViews must be 0.
  assert.equal(windowed.aggregates.totalViews, 0,
    'flat-week old post is outside the window → windowed totalViews = 0 (not 900,000 lifetime)');
  closeDatabase();
});

// (b) New-in-window post (no prior point, published inside the window) → gain = full latest.
test('period-gain: new-in-window post with no prior contributes its full latest views', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'New Post Artist');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

  const postId = seedPost(db, A1, {
    externalPostId: 'brand-new',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(2), // published 2 days ago — well inside a 7d window
  });
  // Only ONE metric point (the first-ever capture). No prior.
  seedMetric(db, postId, daysAgo(1), { views: 42000, likes: 300, comments: 15 });

  const windowed = loadPostHistory(A1, { rangeDays: 7 });
  assert.ok(windowed.aggregates, 'aggregates present');
  assert.equal(
    windowed.aggregates.totalViews,
    42000,
    'new-in-window post with no prior: full latest views (42,000) counted as gain',
  );
  // topPost also uses the gain.
  assert.ok(windowed.aggregates.topPost, 'topPost present');
  assert.equal(windowed.aggregates.topPost.views, 42000, 'topPost.views = full latest for new post');
  closeDatabase();
});

// (c) Old post with NO prior capture — excluded from windowed gain, counted uncovered.
// An old post (published_at before the window) that has only a latest capture but
// no capture at or before (anchor - rangeDays) cannot have its gain attributed to
// the window. It must NOT contribute to totalViews when a window is active.
test('period-gain: old post with only a latest capture is excluded from windowed gain', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Old No Prior Artist');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

  // Post published 90 days ago — outside the 7d window.
  const oldPostId = seedPost(db, A1, {
    externalPostId: 'old-no-prior',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(90),
  });
  // Only a LATEST capture (no prior before the window start).
  // This post cannot prove how many views it gained in the window — excluded.
  seedMetric(db, oldPostId, daysAgo(1), { views: 500000, likes: 2000, comments: 80 });

  // New post in the window with a full prior+latest pair.
  const newPostId = seedPost(db, A1, {
    externalPostId: 'new-with-prior',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(3),
  });
  seedMetric(db, newPostId, daysAgo(9),  { views: 1000, likes: 10, comments: 1 });
  seedMetric(db, newPostId, daysAgo(1),  { views: 5000, likes: 50, comments: 5 });

  const windowed = loadPostHistory(A1, { rangeDays: 7 });
  // The old post is excluded from the windowed list entirely (rangeClause).
  // Only the new post appears; its gain = 5000 - 1000 = 4000.
  // totalViews must NOT include the old post's 500,000.
  assert.equal(
    windowed.aggregates.totalViews,
    4000,
    'windowed totalViews = 4,000 (new-post gain only); old post 500,000 NOT leaked in',
  );
  closeDatabase();
});

// (d) All-time window (rangeDays=0 or absent) → lifetime sum unchanged.
test('period-gain: all-time (no rangeDays) keeps the lifetime sum, not the gain', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'All Time Artist');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

  const postId = seedPost(db, A1, {
    externalPostId: 'all-time-post',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(60),
  });
  seedMetric(db, postId, daysAgo(30), { views: 200000, likes: 100, comments: 10 });
  seedMetric(db, postId, daysAgo(1),  { views: 350000, likes: 200, comments: 20 });

  // All-time (no rangeDays): totalViews = lifetime latest = 350,000.
  const allTime = loadPostHistory(A1);
  assert.equal(allTime.aggregates.totalViews, 350000, 'all-time totalViews = 350,000 (lifetime latest)');

  // Explicitly passing rangeDays=0 should also use lifetime (treated as all-time).
  const zeroRange = loadPostHistory(A1, { rangeDays: 0 });
  assert.equal(zeroRange.aggregates.totalViews, 350000, 'rangeDays=0 also uses lifetime sum');
  closeDatabase();
});

// (e) topPost ranking: post A gained more in the window, post B has bigger lifetime.
// Under a window, A must win. Under All-time, B must win.
test('period-gain: topPost ranks by window gain (not lifetime) when rangeDays is active', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Top Post Gain Artist');
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

  // Post A: gained a lot this week (small lifetime, big recent gain).
  const aId = seedPost(db, A1, {
    externalPostId: 'post-a',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(3), // new post in window
  });
  seedMetric(db, aId, daysAgo(9), { views: 1000,    likes: 10, comments: 1 });
  seedMetric(db, aId, daysAgo(1), { views: 201000,  likes: 100, comments: 10 }); // gained 200,000 this week

  // Post B: massive lifetime but flat week (nothing gained in the window).
  const bId = seedPost(db, A1, {
    externalPostId: 'post-b',
    basePlatform: 'instagram',
    platformKey: 'instagram',
    publishedAt: daysAgo(60), // old post, outside the 7d window
  });
  seedMetric(db, bId, daysAgo(9), { views: 5000000, likes: 5000, comments: 500 });
  seedMetric(db, bId, daysAgo(1), { views: 5000000, likes: 5001, comments: 500 }); // flat week

  // Windowed 7d: only post A is in the window (post B's publishedAt is 60d ago).
  // → A wins by gain (200,000).
  const windowed = loadPostHistory(A1, { rangeDays: 7 });
  assert.ok(windowed.aggregates.topPost, 'topPost present in windowed query');
  assert.equal(
    windowed.aggregates.topPost.id,
    aId,
    'windowed topPost = post A (higher window gain), not post B (higher lifetime)',
  );
  assert.equal(
    windowed.aggregates.topPost.views,
    200000,
    'windowed topPost.views = 200,000 (the gain, not the 201,000 lifetime)',
  );

  // All-time: post B has the bigger lifetime latest (5,000,000) → B wins.
  const allTime = loadPostHistory(A1);
  assert.ok(allTime.aggregates.topPost, 'topPost present in all-time query');
  assert.equal(
    allTime.aggregates.topPost.id,
    bId,
    'all-time topPost = post B (higher lifetime views)',
  );
  assert.equal(allTime.aggregates.topPost.views, 5000000, 'all-time topPost.views = 5,000,000');
  closeDatabase();
});
