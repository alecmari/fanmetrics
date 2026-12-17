'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-posts-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');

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

test('upsertPost: inserts a post row and returns id + canonicalKey', () => {
  freshDb();
  upsertAccount({ id: 'acc-p1', name: 'Post Account' });
  const result = upsertPost({
    accountId: 'acc-p1', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'abc123', caption: 'Hello world', likes: 500, url: 'https://instagram.com/p/abc123' },
    indexedAt: '2025-03-01T10:00:00.000Z',
  });
  assert.ok(result.id, 'should return an integer id');
  assert.ok(result.canonicalKey.includes('abc123'), 'canonicalKey should include post id');
  const row = getDb().prepare('SELECT * FROM posts WHERE id = ?').get(result.id);
  assert.equal(row.external_post_id, 'abc123');
  assert.equal(row.platform_key, 'instagram');
});

test('upsertPost: canonical_key is globally unique — two platforms with same post id coexist', () => {
  freshDb();
  upsertAccount({ id: 'acc-p2', name: 'Two Plat' });
  const r1 = upsertPost({ accountId: 'acc-p2', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'shared-id' }, indexedAt: '2025-01-01T00:00:00.000Z' });
  const r2 = upsertPost({ accountId: 'acc-p2', platformKey: 'tiktok', basePlatform: 'tiktok', post: { id: 'shared-id' }, indexedAt: '2025-01-01T00:00:00.000Z' });
  assert.notEqual(r1.id, r2.id, 'different platform → different post row');
  assert.notEqual(r1.canonicalKey, r2.canonicalKey, 'canonical keys must differ');
});

test('upsertPost: re-scraping same post id does not create a duplicate row', () => {
  freshDb();
  upsertAccount({ id: 'acc-p3', name: 'Dedup Post' });
  upsertPost({ accountId: 'acc-p3', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'post1', likes: 100 }, indexedAt: '2025-01-01T00:00:00.000Z' });
  upsertPost({ accountId: 'acc-p3', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'post1', likes: 200 }, indexedAt: '2025-01-01T00:00:00.000Z' });
  const rows = getDb().prepare('SELECT * FROM posts WHERE account_id = ?').all('acc-p3');
  assert.equal(rows.length, 1, 'only one post row for same external_post_id');
});

test('upsertMetricPoint: appends stable metric observations', () => {
  freshDb();
  upsertAccount({ id: 'acc-p4', name: 'Metric Account' });
  const { id: postId } = upsertPost({ accountId: 'acc-p4', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'p-metric' }, indexedAt: '2025-01-01T00:00:00.000Z' });
  upsertMetricPoint({ postId, capturedAt: '2025-01-01T10:00:00.000Z', likes: 500, comments: 20 });
  upsertMetricPoint({ postId, capturedAt: '2025-01-02T10:00:00.000Z', likes: 600, comments: 25 });
  const rows = getDb().prepare('SELECT * FROM post_metric_points WHERE post_id = ? ORDER BY captured_at').all(postId);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].likes, 500);
  assert.equal(rows[1].likes, 600);
});

test('upsertMetricPoint: same (post_id, capturedAt) is a no-op (idempotent)', () => {
  freshDb();
  upsertAccount({ id: 'acc-p5', name: 'Idempotent Metric' });
  const { id: postId } = upsertPost({ accountId: 'acc-p5', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'p-idem' }, indexedAt: '2025-01-01T00:00:00.000Z' });
  const capturedAt = '2025-01-01T12:00:00.000Z';
  upsertMetricPoint({ postId, capturedAt, likes: 100 });
  upsertMetricPoint({ postId, capturedAt, likes: 999 }); // same capturedAt — should be no-op
  const rows = getDb().prepare('SELECT likes FROM post_metric_points WHERE post_id = ?').all(postId);
  assert.equal(rows.length, 1, 'only one metric point for same capturedAt');
  assert.equal(rows[0].likes, 100, 'first value should win (ON CONFLICT DO NOTHING)');
});

test('upsertPost: payload_json preserves media preview fields', () => {
  freshDb();
  upsertAccount({ id: 'acc-p6', name: 'Media Preview' });
  upsertPost({
    accountId: 'acc-p6', platformKey: 'tiktok', basePlatform: 'tiktok',
    post: { id: 'vid1', thumbnail_url: 'https://cdn.example.com/thumb.jpg', cover_url: 'https://cdn.example.com/cover.jpg', likes: 1000 },
    indexedAt: '2025-01-01T00:00:00.000Z',
  });
  const row = getDb().prepare('SELECT payload_json FROM posts WHERE external_post_id = ?').get('vid1');
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.thumbnail_url, 'https://cdn.example.com/thumb.jpg');
  assert.equal(payload.cover_url, 'https://cdn.example.com/cover.jpg');
});

// D4 (DB-AUDIT §2): the FB reaction-type breakdown that _overlayGraphMetrics
// now carries onto the post object (src/scrapers/facebook.js) must survive
// the unfiltered spread/jsonStringify path into posts.payload_json — no
// allowlist mapper exists between the scraper and this write model, so this
// is a straight round-trip check.
test('upsertPost: payload_json preserves FB reactions breakdown (D4)', () => {
  freshDb();
  upsertAccount({ id: 'acc-p7', name: 'Reactions Account' });
  upsertPost({
    accountId: 'acc-p7', platformKey: 'facebook', basePlatform: 'facebook',
    post: {
      id: 'fb-post-1', likes: 137, comments: 9, shares: 2,
      reactions: { like: 100, love: 30, haha: 5, wow: 1, sad: 0, angry: 1 },
    },
    indexedAt: '2025-01-01T00:00:00.000Z',
  });
  const row = getDb().prepare('SELECT payload_json FROM posts WHERE external_post_id = ?').get('fb-post-1');
  const payload = JSON.parse(row.payload_json);
  assert.deepEqual(payload.reactions, { like: 100, love: 30, haha: 5, wow: 1, sad: 0, angry: 1 });
});
