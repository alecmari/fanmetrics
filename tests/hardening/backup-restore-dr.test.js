'use strict';

// Track B4 — disaster recovery: backup and restore
//
// GREEN tests: regression guards proving backup is faithful and restorable.
//
// Scenario covered:
//   1. Bootstrap a fresh DB; seed accounts, posts, metric points, and releases.
//   2. Call backupDatabase() — assert it returns { ok: true, path: <file> }.
//   3. Open the backup file with a new DatabaseSync (read-only) and assert:
//      - Row counts in key tables match the source.
//      - A sample row's canonical field values match exactly.
//   4. Simulate full "restore":
//      - Close the live DB.
//      - Copy the backup file to a fresh path.
//      - Bootstrap from that restored path.
//      - Call a read-model and assert it returns the seeded data.
//
// Design note: each test uses its own subdirectory (within TEST_BASE) so that
// backup files are isolated — the prune policy (max 10 backups) only affects the
// "backups" folder relative to the open DB's parent directory, so tests that each
// have their own DB directory never prune each other's files.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// ---------------------------------------------------------------------------
// Hermetic temp base — electron stub FIRST, before any electron-adjacent require.
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-dr-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  {
    app:          { getPath: () => TEST_BASE },
    BrowserWindow:{ getAllWindows: () => [] },
  },
};

const { bootstrap, getDb, closeDatabase, withTransaction } = require('../../electron/v2/db/index');
const { backupDatabase, listBackups } = require('../../electron/v2/db/backup');

// Write-models
const { upsertAccount, upsertPlatform } = require('../../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../../electron/v2/write-models/posts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../../electron/v2/write-models/releases');

// Read-models
const { loadDiscography } = require('../../electron/v2/read-models/discography-read-model');

// ---------------------------------------------------------------------------
// DB isolation helpers
//
// Each test gets its own subdirectory so that backup files (stored under
// <dbDir>/backups/) are completely isolated from other tests.
// ---------------------------------------------------------------------------
let _testSeq = 0;

/**
 * Close any open DB, create a fresh per-test subdirectory and DB file, and
 * bootstrap migrations. Returns { dbPath, testDir } for use in the test.
 */
function freshIsolatedDb() {
  closeDatabase();
  _testSeq++;
  const testDir = path.join(TEST_BASE, 'test-' + _testSeq);
  fs.mkdirSync(testDir, { recursive: true });
  const dbPath = path.join(testDir, 'main.sqlite');
  bootstrap(dbPath);
  return { dbPath, testDir };
}

// ---------------------------------------------------------------------------
// Cleanup on exit
// ---------------------------------------------------------------------------
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Seed constants
// ---------------------------------------------------------------------------
const ACCOUNT_ID    = 'acct-dr-001';
const PLATFORM_KEY  = 'instagram';
const CAPTURED_AT   = '2025-07-01T12:00:00.000Z';
const CAPTURED_AT_2 = '2025-07-08T12:00:00.000Z';

// ---------------------------------------------------------------------------
// Seed helper — idempotent, uses fixed IDs.
// Returns { postId1, postId2, releaseId }
// ---------------------------------------------------------------------------
function seedAll() {
  // Account + platform
  upsertAccount({ id: ACCOUNT_ID, name: 'DR Test Artist' });
  upsertPlatform({ accountId: ACCOUNT_ID, platformKey: PLATFORM_KEY, basePlatform: 'instagram' });

  // Two posts with metric points
  const p1 = upsertPost({
    accountId:   ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    post:        { id: 'post-dr-001', date: '2025-06-01', caption: 'First post for DR test' },
  });
  const p2 = upsertPost({
    accountId:   ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    post:        { id: 'post-dr-002', date: '2025-06-15', caption: 'Second post for DR test' },
  });
  upsertMetricPoint({ postId: p1.id, capturedAt: CAPTURED_AT,   likes: 100, views: 5000 });
  upsertMetricPoint({ postId: p1.id, capturedAt: CAPTURED_AT_2, likes: 120, views: 6000 });
  upsertMetricPoint({ postId: p2.id, capturedAt: CAPTURED_AT,   likes:  50, views: 2000 });

  // One release with metric points (music-streaming style)
  const rel = upsertRelease({ accountId: ACCOUNT_ID, title: 'DR Album One' });
  upsertReleaseMetricPoint({
    releaseId:   rel.id,
    platformKey: 'spotify',
    capturedAt:  CAPTURED_AT,
    streams:     10000,
  });
  upsertReleaseMetricPoint({
    releaseId:   rel.id,
    platformKey: 'spotify',
    capturedAt:  CAPTURED_AT_2,
    streams:     12500,
  });

  return { postId1: p1.id, postId2: p2.id, releaseId: rel.id };
}

// ---------------------------------------------------------------------------
// Helper: count rows in a table via a DatabaseSync handle
// ---------------------------------------------------------------------------
function countRows(db, table) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return row ? row.n : 0;
}

// ===========================================================================
// GREEN TESTS
// ===========================================================================

test('backup returns ok:true and the file exists on disk', async (t) => {
  freshIsolatedDb();
  seedAll();

  const result = await backupDatabase('dr-test');

  assert.equal(result.ok, true, 'backupDatabase should return ok:true');
  assert.ok(result.path, 'backupDatabase should return a path');
  assert.ok(fs.existsSync(result.path), `Backup file should exist at ${result.path}`);
  const stat = fs.statSync(result.path);
  assert.ok(stat.size > 0, 'Backup file should not be empty');
});

test('backup is placed under <dbDir>/backups/', async (t) => {
  freshIsolatedDb();
  seedAll();

  const result = await backupDatabase('dr-location');

  assert.equal(result.ok, true, 'backupDatabase should succeed');
  const backupDir = path.dirname(result.path);
  assert.ok(backupDir.endsWith('backups'), `Backup should be in a "backups" subdirectory; got ${backupDir}`);
});

test('backup file is a faithful copy — row counts match source', async (t) => {
  freshIsolatedDb();
  seedAll();

  const result = await backupDatabase('dr-counts');
  assert.equal(result.ok, true, 'backup must succeed for this test');

  // Read source counts from the live DB
  const liveDb = getDb();
  const srcAccounts     = countRows(liveDb, 'accounts');
  const srcPlatforms    = countRows(liveDb, 'account_platforms');
  const srcPosts        = countRows(liveDb, 'posts');
  const srcMetricPoints = countRows(liveDb, 'post_metric_points');
  const srcReleases     = countRows(liveDb, 'releases');
  const srcRelPoints    = countRows(liveDb, 'release_metric_points');

  // Open backup with a NEW DatabaseSync (independent read-only connection)
  const bkDb = new DatabaseSync(result.path, { open: true });
  try {
    assert.equal(countRows(bkDb, 'accounts'),              srcAccounts,     'accounts count must match');
    assert.equal(countRows(bkDb, 'account_platforms'),     srcPlatforms,    'account_platforms count must match');
    assert.equal(countRows(bkDb, 'posts'),                 srcPosts,        'posts count must match');
    assert.equal(countRows(bkDb, 'post_metric_points'),    srcMetricPoints, 'post_metric_points count must match');
    assert.equal(countRows(bkDb, 'releases'),              srcReleases,     'releases count must match');
    assert.equal(countRows(bkDb, 'release_metric_points'), srcRelPoints,    'release_metric_points count must match');
  } finally {
    try { bkDb.close(); } catch (_) {}
  }
});

test('backup file contains exact sample row values', async (t) => {
  freshIsolatedDb();
  const { postId1 } = seedAll();

  const result = await backupDatabase('dr-sample');
  assert.equal(result.ok, true, 'backup must succeed');

  // Source: fetch the post row and its first metric point from live DB
  const liveDb = getDb();
  const srcPost = liveDb.prepare('SELECT * FROM posts WHERE id = ?').get(postId1);
  const srcMetric = liveDb.prepare(
    'SELECT * FROM post_metric_points WHERE post_id = ? ORDER BY captured_at ASC LIMIT 1'
  ).get(postId1);
  const srcRelPoint = liveDb.prepare(
    'SELECT * FROM release_metric_points ORDER BY captured_at ASC LIMIT 1'
  ).get();

  // Backup: open and verify same rows exist with same values
  const bkDb = new DatabaseSync(result.path, { open: true });
  try {
    const bkPost = bkDb.prepare('SELECT * FROM posts WHERE id = ?').get(postId1);
    assert.ok(bkPost, 'Post row must exist in backup');
    assert.equal(bkPost.account_id,   srcPost.account_id,   'post.account_id must match');
    assert.equal(bkPost.platform_key, srcPost.platform_key, 'post.platform_key must match');
    assert.equal(bkPost.caption,      srcPost.caption,      'post.caption must match');

    const bkMetric = bkDb.prepare(
      'SELECT * FROM post_metric_points WHERE post_id = ? ORDER BY captured_at ASC LIMIT 1'
    ).get(postId1);
    assert.ok(bkMetric, 'Metric point row must exist in backup');
    assert.equal(bkMetric.likes, srcMetric.likes, 'metric.likes must match');
    assert.equal(bkMetric.views, srcMetric.views, 'metric.views must match');

    const bkRelPoint = bkDb.prepare(
      'SELECT * FROM release_metric_points ORDER BY captured_at ASC LIMIT 1'
    ).get();
    assert.ok(bkRelPoint, 'Release metric point must exist in backup');
    assert.equal(bkRelPoint.streams, srcRelPoint.streams, 'release_metric_point.streams must match');
  } finally {
    try { bkDb.close(); } catch (_) {}
  }
});

test('restore: copy backup over fresh path, bootstrap it, and read model returns seeded data', async (t) => {
  const { testDir } = freshIsolatedDb();
  seedAll();

  const result = await backupDatabase('dr-restore');
  assert.equal(result.ok, true, 'backup must succeed before restore test');

  // ── Simulate restore ────────────────────────────────────────────────────────
  // 1. Close the current live DB (the one we backed up from)
  closeDatabase();

  // 2. Copy the backup file to a new "restored" path (within same test dir)
  const restoredPath = path.join(testDir, 'restored.sqlite');
  fs.copyFileSync(result.path, restoredPath);
  assert.ok(fs.existsSync(restoredPath), 'Restored DB file should exist after copy');

  // 3. Bootstrap from the restored path (runs migrations — all idempotent)
  bootstrap(restoredPath);

  // 4. Read model should return the seeded data
  const disco = loadDiscography(ACCOUNT_ID, {});
  assert.ok(disco, 'loadDiscography should return a result object after restore');
  assert.ok(Array.isArray(disco.releases), 'disco.releases should be an array after restore');
  assert.equal(disco.releases.length, 1, 'Should have exactly 1 release after restore');
  assert.equal(disco.releases[0].title, 'DR Album One', 'Release title should match seeded data');
});

test('listBackups returns an entry for each backup taken (in isolated dir)', async (t) => {
  freshIsolatedDb();
  seedAll();

  // Take two backups in sequence — isolated dir so prune policy does not interfere
  const r1 = await backupDatabase('dr-list-1');
  const r2 = await backupDatabase('dr-list-2');
  assert.equal(r1.ok, true, 'First backup should succeed');
  assert.equal(r2.ok, true, 'Second backup should succeed');

  const backups = listBackups();
  assert.ok(Array.isArray(backups), 'listBackups should return an array');
  // We have at most 1 pre-migration backup + 2 explicit = 3 entries; at least 2.
  assert.ok(backups.length >= 2, `Expected >= 2 backups, got ${backups.length}`);

  const paths = backups.map((b) => b.path);
  assert.ok(paths.includes(r1.path), 'First backup path must appear in list');
  assert.ok(paths.includes(r2.path), 'Second backup path must appear in list');

  // Every listed entry should have size > 0
  for (const entry of backups) {
    assert.ok(entry.size > 0, `Backup entry should have size > 0: ${entry.path}`);
  }
});

test('backupDatabase with no open DB returns ok:false with code no-db', async (t) => {
  // Close any open DB so getDbSafe() returns null
  closeDatabase();

  const result = await backupDatabase('dr-nodb');
  assert.equal(result.ok, false, 'should return ok:false when no DB is open');
  assert.equal(result.code, 'no-db', 'error code should be "no-db"');
});

test('multiple sequential backups get unique filenames (no collision)', async (t) => {
  freshIsolatedDb();
  seedAll();

  // Run three backups sequentially — same tag, same second → seq suffix ensures uniqueness
  const r1 = await backupDatabase('dr-seq');
  const r2 = await backupDatabase('dr-seq');
  const r3 = await backupDatabase('dr-seq');

  for (const r of [r1, r2, r3]) {
    assert.equal(r.ok, true, `Each backup must succeed: ${JSON.stringify(r)}`);
    assert.ok(fs.existsSync(r.path), `Backup file must exist: ${r.path}`);
  }

  // All paths must be unique
  const uniquePaths = new Set([r1.path, r2.path, r3.path]);
  assert.equal(uniquePaths.size, 3, 'All backup filenames must be distinct');
});

test('restored DB: post row count and metric point values survive round-trip', async (t) => {
  const { testDir } = freshIsolatedDb();
  const { postId1 } = seedAll();

  // Backup
  const result = await backupDatabase('dr-roundtrip');
  assert.equal(result.ok, true);

  // Read source values before closing
  const liveDb = getDb();
  const srcPostCount   = countRows(liveDb, 'posts');
  const srcMetricCount = countRows(liveDb, 'post_metric_points');
  const srcMetric = liveDb.prepare(
    'SELECT likes, views FROM post_metric_points WHERE post_id = ? ORDER BY captured_at DESC LIMIT 1'
  ).get(postId1);

  // Close, restore, re-bootstrap
  closeDatabase();
  const restoredPath = path.join(testDir, 'roundtrip-restored.sqlite');
  fs.copyFileSync(result.path, restoredPath);
  bootstrap(restoredPath);

  const restoredDb = getDb();
  assert.equal(
    countRows(restoredDb, 'posts'),
    srcPostCount,
    'Post count must match after restore'
  );
  assert.equal(
    countRows(restoredDb, 'post_metric_points'),
    srcMetricCount,
    'Metric point count must match after restore'
  );

  const restoredMetric = restoredDb.prepare(
    'SELECT likes, views FROM post_metric_points WHERE post_id = ? ORDER BY captured_at DESC LIMIT 1'
  ).get(postId1);
  assert.ok(restoredMetric, 'Latest metric point must exist in restored DB');
  assert.equal(restoredMetric.likes, srcMetric.likes, 'likes must round-trip correctly');
  assert.equal(restoredMetric.views, srcMetric.views, 'views must round-trip correctly');
});
