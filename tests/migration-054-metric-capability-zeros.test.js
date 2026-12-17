'use strict';

// HARD-019 — migration 054 + the surfaces it repairs.
//
// Covers the house rebuild checklist for a data-fix migration:
//   * COLUMN AUDIT      — no column is dropped, added, or retyped; only values
//                         change, and only from 0 to NULL.
//   * MATERIALIZATION   — 054 is present, applied, and recorded exactly once.
//   * IDEMPOTENCY       — re-running the file changes nothing.
//   * NO COLLATERAL     — real, positive values on collecting platforms survive.
// plus the finding's own regressionTestIdea: post-history and post-detail must
// return IDENTICAL null shares for the same post.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-054-'));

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
} catch (_) { /* transitive */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { loadPostDetail } = require('../electron/v2/read-models/post-detail-read-model');

const MIGRATION_FILE = '054_metric_capability_zeros.sql';
const MIGRATION_PATH = path.join(
  __dirname, '..', 'electron', 'v2', 'db', 'schema', MIGRATION_FILE
);

const NOW = '2026-08-01T10:00:00.000Z';
const ACCOUNT = '54545454-5454-5454-5454-545454545454';

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `m054-${_counter}.sqlite`));
  const db = getDb();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(ACCOUNT, 'Test artist', NOW, NOW);
  return db;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

function seedPost(db, { basePlatform, postType = null, url = null, externalPostId }) {
  const key = externalPostId || `ext-${++_counter}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, url, published_at, indexed_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `).run(ACCOUNT, basePlatform, basePlatform, key, `${basePlatform}:${key}`,
    postType, 'a caption long enough to be real', url, '2026-07-01T00:00:00.000Z', NOW);
  return info.lastInsertRowid;
}

function seedMetric(db, postId, capturedAt, m = {}) {
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `).run(postId, ACCOUNT, capturedAt,
    m.likes ?? null, m.comments ?? null, m.views ?? null, m.shares ?? null, m.saves ?? null);
}

function point(db, postId, capturedAt) {
  return db.prepare(
    'SELECT views, shares, saves FROM post_metric_points WHERE post_id = ? AND captured_at = ?'
  ).get(postId, capturedAt);
}

function applyMigrationAgain(db) {
  db.exec(fs.readFileSync(MIGRATION_PATH, 'utf8'));
}

// ── Materialization ──────────────────────────────────────────────────────────

test('054: the file exists and bootstrap records it exactly once', () => {
  assert.ok(fs.existsSync(MIGRATION_PATH), `${MIGRATION_FILE} must exist on disk`);
  const db = freshDb();
  const rows = db.prepare(
    'SELECT name FROM schema_migrations WHERE name = ?'
  ).all(MIGRATION_FILE);
  assert.equal(rows.length, 1, '054 must be applied exactly once by the runner');
  closeDatabase();
});

test('054: column audit — post_metric_points keeps its exact shape', () => {
  const db = freshDb();
  const cols = db.prepare('PRAGMA table_info(post_metric_points)').all()
    .map((c) => `${c.name}:${c.type}`);
  for (const expected of [
    'id:INTEGER', 'post_id:INTEGER', 'captured_at:TEXT', 'likes:INTEGER',
    'comments:INTEGER', 'views:INTEGER', 'shares:INTEGER', 'saves:INTEGER',
    'engagement_rate:REAL', 'payload_json:TEXT',
  ]) {
    assert.ok(cols.includes(expected), `column ${expected} must survive 054 unchanged`);
  }
  closeDatabase();
});

test('054 declares no tables, so it cannot brick the materialization assertion', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  const { _extractDeclaredTables } = (() => {
    // migrate.js does not export its parser; re-derive the same conservative
    // fact instead: the file must contain no CREATE TABLE statement at all.
    return { _extractDeclaredTables: null };
  })();
  void _extractDeclaredTables;
  const withoutComments = sql.replace(/--[^\n]*\n/g, '\n');
  assert.equal(
    /CREATE\s+TABLE/i.test(withoutComments), false,
    '054 is a pure data-fix migration and must declare no tables'
  );
});

// ── (1) shares recode ────────────────────────────────────────────────────────

test('054: fabricated shares zeros become NULL on the six non-collecting platforms', () => {
  const db = freshDb();
  const seen = {};
  for (const p of ['instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']) {
    const id = seedPost(db, { basePlatform: p, postType: 'video' });
    seedMetric(db, id, NOW, { likes: 10, comments: 2, shares: 0, views: 99 });
    seen[p] = id;
  }
  applyMigrationAgain(db);
  for (const [p, id] of Object.entries(seen)) {
    assert.equal(point(db, id, NOW).shares, null, `${p} shares=0 must recode to NULL`);
  }
  closeDatabase();
});

test('054: real shares on facebook and tiktok are untouched — including a true 0', () => {
  const db = freshDb();
  const fb = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  const tt = seedPost(db, { basePlatform: 'tiktok', postType: 'video' });
  const ttZero = seedPost(db, { basePlatform: 'tiktok', postType: 'video' });
  seedMetric(db, fb, NOW, { shares: 654, views: 13687 });
  seedMetric(db, tt, NOW, { shares: 187900, views: 17500000 });
  seedMetric(db, ttZero, NOW, { shares: 0, views: 12 });

  applyMigrationAgain(db);

  assert.equal(point(db, fb, NOW).shares, 654);
  assert.equal(point(db, tt, NOW).shares, 187900);
  assert.equal(point(db, ttZero, NOW).shares, 0,
    'a genuine 0 shares on a COLLECTING platform is a true fact and must survive');
  closeDatabase();
});

// ── (2) shape-based views recode ─────────────────────────────────────────────

test('054: views=0 recodes to NULL on shapes that cannot report views', () => {
  const db = freshDb();
  const igImage = seedPost(db, { basePlatform: 'instagram', postType: 'image' });
  const fbPost = seedPost(db, { basePlatform: 'facebook', postType: 'post' });
  const fbUntyped = seedPost(db, { basePlatform: 'facebook', postType: null });
  for (const id of [igImage, fbPost, fbUntyped]) seedMetric(db, id, NOW, { views: 0, likes: 5 });

  applyMigrationAgain(db);

  assert.equal(point(db, igImage, NOW).views, null, 'IG static media never reports views');
  assert.equal(point(db, fbPost, NOW).views, null, 'FB photo/text posts have no play count');
  assert.equal(point(db, fbUntyped, NOW).views, null);
  closeDatabase();
});

test('054: view-bearing shapes keep their real numbers', () => {
  const db = freshDb();
  const igReel = seedPost(db, { basePlatform: 'instagram', postType: 'reel' });
  const fbVideo = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  seedMetric(db, igReel, NOW, { views: 7564732 });
  seedMetric(db, fbVideo, NOW, { views: 13687 });

  applyMigrationAgain(db);

  assert.equal(point(db, igReel, NOW).views, 7564732);
  assert.equal(point(db, fbVideo, NOW).views, 13687);
  closeDatabase();
});

// ── (3) pre-harvester facebook video zeros ───────────────────────────────────

test('054: FB video views=0 before 2026-07-06 recode; after it, they are left alone', () => {
  const db = freshDb();
  const before = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  const after = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  seedMetric(db, before, '2026-06-15T12:00:00.000Z', { views: 0, likes: 3 });
  seedMetric(db, after, '2026-07-20T12:00:00.000Z', { views: 0, likes: 3 });

  applyMigrationAgain(db);

  assert.equal(point(db, before, '2026-06-15T12:00:00.000Z').views, null,
    'the FB view harvester shipped 2026-07-05; nothing before it could write a real number');
  assert.equal(point(db, after, '2026-07-20T12:00:00.000Z').views, 0,
    'after the harvester existed a 0 is not PROVABLY fabricated at rest — the read-model '
    + 'value rule renders it "—" without the migration asserting more than it knows');
  closeDatabase();
});

// ── (4) the regression class: 0 after a measured positive ────────────────────

test('054: a lifetime view counter that regressed to 0 is recoded to NULL', () => {
  const db = freshDb();
  // The live shape of post 82: measured 9,274 then wrote 0 twice, keeping likes.
  const id = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  seedMetric(db, id, '2026-07-28T19:26:00.000Z', { views: 9274, likes: 435, shares: 9 });
  seedMetric(db, id, '2026-07-30T15:53:00.000Z', { views: 0, likes: 435, shares: 9 });
  seedMetric(db, id, '2026-08-25T18:15:00.000Z', { views: 0, likes: 435, shares: 9 });

  applyMigrationAgain(db);

  assert.equal(point(db, id, '2026-07-28T19:26:00.000Z').views, 9274, 'the measurement survives');
  assert.equal(point(db, id, '2026-07-30T15:53:00.000Z').views, null);
  assert.equal(point(db, id, '2026-08-25T18:15:00.000Z').views, null,
    'a monotonic counter cannot decrease — a later 0 is a failed read, not a measurement');
  closeDatabase();
});

test('054: a genuine decrease between two POSITIVE values is not touched', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'tiktok', postType: 'video' });
  seedMetric(db, id, '2026-07-01T00:00:00.000Z', { views: 5000 });
  seedMetric(db, id, '2026-07-02T00:00:00.000Z', { views: 4800 });

  applyMigrationAgain(db);

  assert.equal(point(db, id, '2026-07-02T00:00:00.000Z').views, 4800,
    'the migration only claims 0-over-positive is fabricated; a real decrease is a signal');
  closeDatabase();
});

// ── Idempotency ──────────────────────────────────────────────────────────────

test('054 is idempotent: a second and third apply change nothing', () => {
  const db = freshDb();
  const ig = seedPost(db, { basePlatform: 'instagram', postType: 'image' });
  const tt = seedPost(db, { basePlatform: 'tiktok', postType: 'video' });
  const fb = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  seedMetric(db, ig, NOW, { views: 0, shares: 0, likes: 4 });
  seedMetric(db, tt, NOW, { views: 12, shares: 0, saves: 7 });
  seedMetric(db, fb, '2026-07-28T19:26:00.000Z', { views: 9274 });
  seedMetric(db, fb, '2026-07-30T15:53:00.000Z', { views: 0 });

  const snapshot = () => JSON.stringify(
    db.prepare('SELECT post_id, captured_at, views, shares, saves FROM post_metric_points ORDER BY post_id, captured_at').all()
  );

  applyMigrationAgain(db);
  const afterFirst = snapshot();
  applyMigrationAgain(db);
  assert.equal(snapshot(), afterFirst, 'second apply must be a no-op');
  applyMigrationAgain(db);
  assert.equal(snapshot(), afterFirst, 'third apply must be a no-op');
  closeDatabase();
});

test('054 never resurrects a value: it only ever turns 0 into NULL', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'instagram', postType: 'image' });
  seedMetric(db, id, NOW, { views: 0, shares: 0, likes: 11, comments: 2 });
  applyMigrationAgain(db);
  const row = db.prepare(
    'SELECT likes, comments, views, shares FROM post_metric_points WHERE post_id = ?'
  ).get(id);
  assert.equal(row.likes, 11, 'likes are never in scope');
  assert.equal(row.comments, 2, 'comments are never in scope');
  assert.equal(row.views, null);
  assert.equal(row.shares, null);
  closeDatabase();
});

// ── The finding's regressionTestIdea ─────────────────────────────────────────

test('post-history and post-detail agree on shares for the SAME post', () => {
  // The defect: post-history emitted `shares` raw while post-detail nulled it,
  // so one Instagram post read "0 shares" in the list and "—" on its detail.
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'instagram', postType: 'reel', externalPostId: 'ig-shared' });
  seedMetric(db, id, NOW, { likes: 100, comments: 5, views: 900, shares: 0, saves: 0 });

  const list = loadPostHistory(ACCOUNT).posts.find((p) => p.id === id);
  const detail = loadPostDetail(ACCOUNT, id);

  assert.ok(list, 'the post must appear in post-history');
  assert.equal(list.shares, null, 'post-history must not print a fabricated 0 shares');
  assert.equal(
    list.shares, detail.post.latest.shares,
    'list and detail must return the SAME shares value for the same post'
  );
  assert.equal(list.views, 900, 'a real view count still flows through both surfaces');
  closeDatabase();
});

test('post-history and post-detail agree on views for an IG static image', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'instagram', postType: 'image', externalPostId: 'ig-img' });
  seedMetric(db, id, NOW, { likes: 100, comments: 5, views: 0, shares: 0 });

  const list = loadPostHistory(ACCOUNT).posts.find((p) => p.id === id);
  const detail = loadPostDetail(ACCOUNT, id);

  assert.equal(list.views, null, 'IG static media must not print "0 views"');
  assert.equal(list.views, detail.post.latest.views);
  assert.equal(list.likes, 100, 'the metrics that WERE measured still render');
  closeDatabase();
});

test('facebook video views reach both surfaces intact', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'facebook', postType: 'video', externalPostId: 'fb-vid' });
  seedMetric(db, id, NOW, { likes: 435, comments: 12, views: 9274, shares: 9 });

  const list = loadPostHistory(ACCOUNT).posts.find((p) => p.id === id);
  const detail = loadPostDetail(ACCOUNT, id);

  assert.equal(list.views, 9274, 'FB view data must NOT be discarded — the scraper measures it');
  assert.equal(detail.post.latest.views, 9274);
  assert.equal(list.shares, 9, 'FB shares are real and must not be gated');
  closeDatabase();
});

// ── The write-model guard that keeps the repair durable ──────────────────────
//
// Migration 054 rule (4) recodes a view counter that regressed to 0. Without a
// write-path guard the very next scrape re-inserts the same 0 at a new
// captured_at and the lie comes back. `upsertMetricPoint` refuses to mint it.

const { upsertMetricPoint } = require('../electron/v2/write-models/posts');

test('upsertMetricPoint: a views=0 over a post that already measured >0 is stored NULL', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  seedMetric(db, id, '2026-07-28T19:26:00.000Z', { views: 9274, likes: 435 });

  upsertMetricPoint({
    postId: id, accountId: ACCOUNT, capturedAt: '2026-07-30T15:53:00.000Z',
    likes: 435, comments: 12, views: 0, shares: 9,
  });

  const row = point(db, id, '2026-07-30T15:53:00.000Z');
  assert.equal(row.views, null,
    'a lifetime counter cannot regress to 0 — store the honest "not read" instead');
  assert.equal(
    db.prepare('SELECT likes FROM post_metric_points WHERE post_id = ? AND captured_at = ?')
      .get(id, '2026-07-30T15:53:00.000Z').likes,
    435,
    'the rest of the capture is written normally — the guard is views-only'
  );
  closeDatabase();
});

test('upsertMetricPoint: a FIRST-EVER views=0 is written as 0, not swallowed', () => {
  // Nothing has been measured yet, so there is no regression to detect. The
  // guard must not invent an absence where the collector may simply be honest.
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'tiktok', postType: 'video' });

  upsertMetricPoint({
    postId: id, accountId: ACCOUNT, capturedAt: NOW, likes: 1, comments: 0, views: 0,
  });

  assert.equal(point(db, id, NOW).views, 0,
    'the guard fires ONLY on a regression; it is not a second value rule');
  closeDatabase();
});

test('upsertMetricPoint: a positive views over a positive views is untouched', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'tiktok', postType: 'video' });
  seedMetric(db, id, '2026-07-01T00:00:00.000Z', { views: 5000 });

  upsertMetricPoint({
    postId: id, accountId: ACCOUNT, capturedAt: '2026-07-02T00:00:00.000Z', views: 5200,
  });
  upsertMetricPoint({
    postId: id, accountId: ACCOUNT, capturedAt: '2026-07-03T00:00:00.000Z', views: 4800,
  });

  assert.equal(point(db, id, '2026-07-02T00:00:00.000Z').views, 5200);
  assert.equal(point(db, id, '2026-07-03T00:00:00.000Z').views, 4800,
    'a real decrease between two positive numbers is a signal, not a fabrication');
  closeDatabase();
});

test('upsertMetricPoint: a null views is still written as null', () => {
  const db = freshDb();
  const id = seedPost(db, { basePlatform: 'facebook', postType: 'video' });
  seedMetric(db, id, '2026-07-01T00:00:00.000Z', { views: 900 });

  upsertMetricPoint({
    postId: id, accountId: ACCOUNT, capturedAt: '2026-07-02T00:00:00.000Z', views: null, likes: 3,
  });

  assert.equal(point(db, id, '2026-07-02T00:00:00.000Z').views, null);
  closeDatabase();
});
