'use strict';

// 1.9 Plan E Task 10 (N7): one rule for the day's post reading. Migration 095
// adds the view post_metric_daily (the last reading of each UTC day per post)
// and an index; no row of post_metric_points is removed or rewritten, and
// nothing that travels between Macs changes (an index and a view are not hashed).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-post-metric-daily-'));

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
const build = require('../electron/v2/sync/edition-build');

const MIGRATION = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema', '095_post_metric_daily.sql');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-05-25T10:00:00.000Z';
const A1 = '11111111-1111-1111-1111-111111111111';
const A2 = '22222222-2222-2222-2222-222222222222';

let counter = 0;
function freshDb() {
  closeDatabase();
  counter += 1;
  const file = path.join(TEST_BASE, `pmd-${counter}.sqlite`);
  bootstrap(file);
  return file;
}

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, name, NOW, NOW);
}

function seedPost(db, accountId, ext, publishedAt) {
  return Number(db.prepare(`
    INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
                       post_type, caption, url, published_at, indexed_at)
    VALUES (?, 'instagram', 'instagram', ?, ?, 'reel', ?, ?, ?, ?)
  `).run(accountId, ext, `instagram:${ext}`, `caption ${ext}`, `https://example.test/${ext}`, publishedAt, NOW).lastInsertRowid);
}

function seedPoint(db, postId, capturedAt, views, likes, comments) {
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views)
    VALUES (?, (SELECT account_id FROM posts WHERE id = ?), ?, ?, ?, ?)
  `).run(postId, postId, capturedAt, likes, comments, views);
}

// The fixture: several readings within one UTC day (including a capture
// written twice milliseconds apart), readings either side of UTC midnight,
// a reading with a metric not read (NULL), and a second artist.
function seedFixture(db) {
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  const p1 = seedPost(db, A1, 'p1', '2026-05-19T12:00:00.000Z');
  const p2 = seedPost(db, A1, 'p2', '2026-05-20T12:00:00.000Z');
  const p3 = seedPost(db, A2, 'p3', '2026-05-19T12:00:00.000Z');
  seedPoint(db, p1, '2026-05-20T08:00:00.000Z', 100, 10, 1);
  seedPoint(db, p1, '2026-05-20T20:00:00.000Z', 150, 12, 1);
  seedPoint(db, p1, '2026-05-20T20:00:00.030Z', 151, 12, 2);
  seedPoint(db, p1, '2026-05-20T23:59:59.999Z', 160, 13, 2);
  seedPoint(db, p1, '2026-05-21T00:00:00.000Z', 170, 14, 2);
  seedPoint(db, p1, '2026-05-22T12:00:00.000Z', null, 15, null);
  seedPoint(db, p2, '2026-05-21T10:00:00.000Z', 40, 4, 0);
  seedPoint(db, p2, '2026-05-23T09:00:00.000Z', 55, 5, 0);
  seedPoint(db, p2, '2026-05-23T18:30:00.000Z', 60, null, 1);
  seedPoint(db, p3, '2026-05-20T08:00:00.000Z', 900, 90, 9);
  seedPoint(db, p3, '2026-05-20T21:00:00.000Z', 950, 91, 9);
  return { p1, p2, p3 };
}

function count(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM post_metric_points').get().n;
}

test('two readings on one UTC day: the view gives the later one', () => {
  freshDb();
  const db = getDb();
  const { p1, p3 } = seedFixture(db);
  const rows = db.prepare("SELECT * FROM post_metric_daily WHERE post_id = ? AND day = '2026-05-20'").all(p1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].captured_at, '2026-05-20T23:59:59.999Z');
  assert.equal(rows[0].views, 160);
  assert.equal(rows[0].day, '2026-05-20');
  // Every column of the table, plus `day`, and the row is the table's own row.
  const tableCols = db.prepare('PRAGMA table_info(post_metric_points)').all().map((c) => c.name);
  assert.deepEqual(Object.keys(rows[0]), [...tableCols, 'day']);
  const own = db.prepare('SELECT * FROM post_metric_points WHERE post_id = ? AND captured_at = ?').get(p1, '2026-05-20T23:59:59.999Z');
  assert.deepEqual({ ...rows[0] }, { ...own, day: '2026-05-20' });
  // Another artist's reading the same day is its own post's day, untouched.
  const other = db.prepare("SELECT captured_at FROM post_metric_daily WHERE post_id = ? AND day = '2026-05-20'").all(p3);
  assert.deepEqual(other.map((r) => r.captured_at), ['2026-05-20T21:00:00.000Z']);
  // One row per (post_id, day) across the whole view.
  const dupes = db.prepare('SELECT post_id, day, COUNT(*) AS n FROM post_metric_daily GROUP BY post_id, day HAVING n > 1').all();
  assert.deepEqual(dupes, []);
  closeDatabase();
});

test('a reading stamped with another account never wins the post\'s day', () => {
  freshDb();
  const db = getDb();
  const { p1 } = seedFixture(db);
  db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, views)
              VALUES (?, ?, '2026-05-20T23:59:59.9999Z', 99999, 99999)`).run(p1, A2);
  const mine = db.prepare("SELECT captured_at FROM post_metric_daily WHERE account_id = ? AND post_id = ? AND day = '2026-05-20'").all(A1, p1);
  assert.deepEqual(mine.map((r) => r.captured_at), ['2026-05-20T23:59:59.999Z']);
  closeDatabase();
});

test('readings either side of UTC midnight are two days', () => {
  freshDb();
  const db = getDb();
  const { p1, p2 } = seedFixture(db);
  const days = db.prepare('SELECT day, captured_at, views FROM post_metric_daily WHERE post_id = ? ORDER BY day').all(p1);
  assert.deepEqual(days.map((r) => ({ ...r })), [
    { day: '2026-05-20', captured_at: '2026-05-20T23:59:59.999Z', views: 160 },
    { day: '2026-05-21', captured_at: '2026-05-21T00:00:00.000Z', views: 170 },
    { day: '2026-05-22', captured_at: '2026-05-22T12:00:00.000Z', views: null },
  ]);
  const days2 = db.prepare('SELECT day, captured_at FROM post_metric_daily WHERE post_id = ? ORDER BY day').all(p2);
  assert.deepEqual(days2.map((r) => r.captured_at), ['2026-05-21T10:00:00.000Z', '2026-05-23T18:30:00.000Z']);
  closeDatabase();
});

test('the table still holds every reading', () => {
  const file = freshDb();
  const db = getDb();
  seedFixture(db);
  assert.equal(count(db), 11);
  // Re-running the migration and reading through the view and post history
  // changes no row of the table.
  db.exec(fs.readFileSync(MIGRATION, 'utf8'));
  db.prepare('SELECT * FROM post_metric_daily').all();
  loadPostHistory(A1, { withHistory: true });
  assert.equal(count(db), 11);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_metric_daily').get().n, 6);
  closeDatabase();

  // Acceptance: a partition's content hash and hold hash are equal on this
  // database without 095 (no view, no index, no ledger row) and with it.
  const hashes = (writerHead) => {
    const out = {};
    for (const partition of ['artist:' + A1, 'artist:' + A2, 'org']) {
      const e = build.buildEdition({ sourceDbPath: file, partition, outDir: path.join(TEST_BASE, `out-${counter}-${Object.keys(out).length}-${Math.random().toString(36).slice(2)}`), force: true, writerHead, now: NOW });
      out[partition] = { content: e.manifest.content_hash, hold: e.holdHash, fingerprint: e.manifest.fingerprint.hold_hash, tables: e.manifest.tables };
    }
    return out;
  };
  const withView = hashes('092_pitch_uid_index.sql');
  // The writer head at 095 travels in the manifest but is in no content or hold hash.
  assert.deepEqual(hashes('095_post_metric_daily.sql'), withView);
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(file);
  raw.exec('DROP VIEW post_metric_daily; DROP INDEX idx_post_metric_points_post_day;');
  raw.prepare("DELETE FROM schema_migrations WHERE name = '095_post_metric_daily.sql'").run();
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('post_metric_daily', 'idx_post_metric_points_post_day')").get().n, 0);
  raw.close();
  const without = hashes('092_pitch_uid_index.sql');
  assert.deepEqual(without, withView);
  assert.ok(withView['artist:' + A1].tables.post_metric_points.rows === 9);
  closeDatabase();
});

// Recorded at 0b22079f (this task's base; post history is unchanged since
// 38c70e4b) on the fixture above, before post history read the view.
const RECORDED_AT_BASE = [
  {
    externalPostId: 'p1',
    history: [
      { day: '2026-05-20', capturedAt: '2026-05-20T23:59:59.999Z', views: 160, likes: 13, comments: 2 },
      { day: '2026-05-21', capturedAt: '2026-05-21T00:00:00.000Z', views: 170, likes: 14, comments: 2 },
      { day: '2026-05-22', capturedAt: '2026-05-22T12:00:00.000Z', views: null, likes: 15, comments: null },
    ],
  },
  {
    externalPostId: 'p2',
    history: [
      { day: '2026-05-21', capturedAt: '2026-05-21T10:00:00.000Z', views: 40, likes: 4, comments: 0 },
      { day: '2026-05-23', capturedAt: '2026-05-23T18:30:00.000Z', views: 60, likes: null, comments: 1 },
    ],
  },
];

test('post history gives the same series as before the view', () => {
  freshDb();
  const db = getDb();
  seedFixture(db);
  const out = loadPostHistory(A1, { withHistory: true });
  const got = out.posts.map((p) => ({ externalPostId: p.externalPostId, history: p.history }))
    .sort((a, b) => (a.externalPostId < b.externalPostId ? -1 : 1));
  assert.deepEqual(got, RECORDED_AT_BASE);
  closeDatabase();
});

test('the migration runs twice without error', () => {
  freshDb();
  const db = getDb();
  const sql = fs.readFileSync(MIGRATION, 'utf8');
  db.exec(sql);
  db.exec(sql);
  const objs = db.prepare("SELECT type, name FROM sqlite_master WHERE name IN ('post_metric_daily', 'idx_post_metric_points_post_day') ORDER BY name").all();
  assert.deepEqual(objs.map((o) => ({ ...o })), [
    { type: 'index', name: 'idx_post_metric_points_post_day' },
    { type: 'view', name: 'post_metric_daily' },
  ]);
  closeDatabase();
});
