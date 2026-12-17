'use strict';

// 1.9 Plan D Content Task 14 (HIGH RISK, electron/**, read only): the post
// detail read model gates its chart series through the same measured-value
// rules as its tiles (an unmeasured reading is a gap, null, never 0) and reads
// the newest non-skipped comment-read outcome for the post as `commentRead`.
//
// A real temporary database through the app's own bootstrap (the way
// tests/v2-read-models-seeded.test.js does); outcomes are written with the
// app's own insert-only writer (held-capture-figures.insertCommentCaptureOutcome).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-d-content-detail-gate-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { insertCommentCaptureOutcome } = require('../electron/v2/write-models/held-capture-figures');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-00000000d140';
const A2 = 'aaaaaaaa-0000-0000-0000-00000000d141';

let n = 0;
function freshDb() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `gate-${n}.sqlite`));
  const db = getDb();
  for (const [id, name] of [[A1, 'Gate Artist'], [A2, 'Other Artist']]) {
    db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
      .run(id, name, NOW, NOW);
  }
  return db;
}

function seedPost(db, accountId, platformKey, externalId, postType) {
  const canonicalKey = `${platformKey}\x00${externalId}\x00${accountId}`;
  db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, platformKey.replace(/_\d+$/, ''), externalId, canonicalKey,
    postType, `Caption ${externalId}`, '2026-11-01T12:00:00.000Z', NOW);
  return db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey).id;
}

function seedPoint(db, postId, capturedAt, m = {}) {
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, NULL, '{}')
  `).run(postId, capturedAt, m.likes ?? null, m.comments ?? null, m.views ?? null,
    m.shares ?? null, m.saves ?? null);
}

function outcome(accountId, platformKey, externalPostId, capturedAt, extra = {}) {
  const res = insertCommentCaptureOutcome({
    accountId, platformKey, basePlatform: platformKey.replace(/_\d+$/, ''),
    externalPostId, capturedAt, ...extra,
  });
  assert.ok(res && res.ok, 'the outcome row was written');
}

const series = (d, key) => {
  const s = d.chart.series.find((x) => x.key === key);
  return s ? s.points : undefined;
};

test('a reading without a measured view count is null in chart.series', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'tiktok', 'p-gap', 'video');
  // Day 2's stored 0 views is a failed read (measuredViews: views must be > 0),
  // day 3's NULL views was never read. Neither may plot as 0.
  seedPoint(db, id, '2026-11-02T18:00:00.000Z', { likes: 40, views: 1200 });
  seedPoint(db, id, '2026-11-03T18:00:00.000Z', { likes: 55, views: 0 });
  seedPoint(db, id, '2026-11-04T18:00:00.000Z', { likes: 70, views: 1500 });
  seedPoint(db, id, '2026-11-05T18:00:00.000Z', { likes: 80, views: null });
  const d = loadPostDetail(A1, id);
  assert.equal(d.chart.hasData, true);
  assert.deepEqual(series(d, 'views').slice(0, 3), [1200, null, 1500]);
  assert.deepEqual(series(d, 'views'), [1200, null, 1500, null]);
  assert.equal(series(d, 'views').includes(0), false, 'no unmeasured reading plots as 0');
  closeDatabase();
});

test('measured figures reach every reader unchanged: a real 0 stays 0, views > 0 untouched', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'tiktok', 'p-real', 'video');
  seedPoint(db, id, '2026-11-02T18:00:00.000Z', { likes: 0, views: 900, shares: 0, saves: 0 });
  seedPoint(db, id, '2026-11-03T18:00:00.000Z', { likes: 12, views: 1800, shares: 3, saves: 1 });
  const d = loadPostDetail(A1, id);
  assert.deepEqual(series(d, 'views'), [900, 1800]);
  assert.deepEqual(series(d, 'likes'), [0, 12], 'a real 0 likes is a measured fact');
  assert.deepEqual(series(d, 'shares'), [0, 3], 'TikTok measures shares: a real 0 stays 0');
  assert.deepEqual(series(d, 'saves'), [0, 1], 'TikTok measures saves: a real 0 stays 0');
  closeDatabase();
});

test('the detail chart and the post list history now say the same views, a failed read included', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'tiktok', 'p-parity', 'video');
  seedPoint(db, id, '2026-11-02T18:00:00.000Z', { likes: 5, views: 500 });
  seedPoint(db, id, '2026-11-03T18:00:00.000Z', { likes: 6, views: 0 });
  seedPoint(db, id, '2026-11-04T18:00:00.000Z', { likes: 7, views: 700 });
  const d = loadPostDetail(A1, id);
  const hist = loadPostHistory(A1, { withHistory: true }).posts.find((p) => p.id === id).history;
  assert.deepEqual(hist.map((h) => h.views), series(d, 'views'));
  assert.deepEqual(series(d, 'views'), [500, null, 700]);
  closeDatabase();
});

test('a views series with no measured reading at all is dropped, not drawn as a flat zero', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'instagram', 'p-novw', 'reel');
  seedPoint(db, id, '2026-11-02T18:00:00.000Z', { likes: 10, views: 0 });
  seedPoint(db, id, '2026-11-03T18:00:00.000Z', { likes: 20, views: 0 });
  const d = loadPostDetail(A1, id);
  assert.equal(series(d, 'views'), undefined);
  assert.deepEqual(series(d, 'likes'), [10, 20]);
  closeDatabase();
});

test('commentRead takes the newest non-skipped outcome', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'instagram', 'p-cmt', 'reel');
  seedPost(db, A1, 'instagram_2', 'p-cmt', 'reel');
  outcome(A1, 'instagram', 'p-cmt', '2026-11-10T18:00:00.000Z', { reportedCount: 250, readCount: 250, truncated: false });
  outcome(A1, 'instagram', 'p-cmt', '2026-11-12T18:00:00.000Z', { reportedCount: 300, readCount: 300, truncated: true });
  // Newer, but skipped: never the answer.
  outcome(A1, 'instagram', 'p-cmt', '2026-11-13T18:00:00.000Z', { reportedCount: 0, skippedReason: 'zero_commentCount' });
  // Same id on another account slot, another artist, another post: never read here.
  outcome(A1, 'instagram_2', 'p-cmt', '2026-11-14T18:00:00.000Z', { reportedCount: 9, readCount: 9 });
  outcome(A2, 'instagram', 'p-cmt', '2026-11-14T18:00:00.000Z', { reportedCount: 8, readCount: 8 });
  outcome(A1, 'instagram', 'p-other', '2026-11-14T18:00:00.000Z', { reportedCount: 7, readCount: 7 });
  // The table has no column that says a count came from a rounded label, so
  // reportedRounded is null (not recorded), never a guessed false.
  assert.deepEqual(loadPostDetail(A1, id).commentRead, {
    reportedCount: 300, readCount: 300, truncated: true, reportedRounded: null, at: '2026-11-12T18:00:00.000Z',
  });
  closeDatabase();
});

test('commentRead keeps a missing figure a gap: no comments list and no truncation word stay null', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'tiktok', 'p-part', 'video');
  outcome(A1, 'tiktok', 'p-part', '2026-11-12T18:00:00.000Z', { reportedCount: 1200, readCount: null, truncated: null });
  assert.deepEqual(loadPostDetail(A1, id).commentRead, {
    reportedCount: 1200, readCount: null, truncated: null, reportedRounded: null, at: '2026-11-12T18:00:00.000Z',
  });
  closeDatabase();
});

test('no outcome row gives null, not zeros', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'instagram', 'p-none', 'reel');
  seedPoint(db, id, '2026-11-02T18:00:00.000Z', { likes: 1, views: 10 });
  assert.equal(loadPostDetail(A1, id).commentRead, null);
  closeDatabase();
});

test('only skipped outcomes give null', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'instagram', 'p-skip', 'reel');
  outcome(A1, 'instagram', 'p-skip', '2026-11-12T18:00:00.000Z', { reportedCount: 0, skippedReason: 'zero_commentCount' });
  assert.equal(loadPostDetail(A1, id).commentRead, null);
  closeDatabase();
});

test('reading the detail writes nothing', () => {
  const db = freshDb();
  const id = seedPost(db, A1, 'instagram', 'p-ro', 'reel');
  seedPoint(db, id, '2026-11-02T18:00:00.000Z', { likes: 1, views: 10 });
  seedPoint(db, id, '2026-11-03T18:00:00.000Z', { likes: 2, views: 0 });
  outcome(A1, 'instagram', 'p-ro', '2026-11-12T18:00:00.000Z', { reportedCount: 3, readCount: 3 });
  const before = db.prepare('SELECT total_changes() AS c').get().c;
  loadPostDetail(A1, id);
  assert.equal(db.prepare('SELECT total_changes() AS c').get().c, before);
  closeDatabase();
});
