'use strict';

// migration-upgrade-replay.test.js — Track B4 (upgrade safety)
// Green: bootstrap a fresh DB (runs all 001..035), seed an account + posts +
// metric points + a release + snapshots, record row counts, then call
// runMigrations(getDb()) AGAIN and assert idempotency + data preservation.
// "Customer upgrades the app with real data" safety proof.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── hermetic temp DB ──────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-migupgrade-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');
const { runMigrations } = require('../../electron/v2/db/migrate');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, 'db-' + _n + '.sqlite'));
}

// Derive the expected migration count from the .sql files actually on disk
// rather than hardcoding it — adding a new additive migration must not require
// editing this test, and the real integrity guard is test #8's deepEqual of
// recorded-names vs files-on-disk (every file applied exactly once, none
// duplicated or missing). This keeps the count assertions honest as the schema
// grows without turning every migration into a test edit.
const SCHEMA_DIR = path.join(__dirname, '../../electron/v2/db/schema');
function migrationCount() {
  return fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).length;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── write-model imports ───────────────────────────────────────────────────────
const { upsertAccount, upsertPlatform } = require('../../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../../electron/v2/write-models/posts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../../electron/v2/write-models/releases');
const { upsertDailySnapshot } = require('../../electron/v2/write-models/snapshots');

// ── helpers ───────────────────────────────────────────────────────────────────
function countRows(db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

// ── test suite ────────────────────────────────────────────────────────────────

test('migration upgrade replay — full safety proof', async (t) => {

  // ── 1. Bootstrap (runs 001..035) ────────────────────────────────────────────
  await t.test('bootstrap applies all migrations on disk', () => {
    freshDb();
    const db = getDb();
    const applied = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all();
    assert.equal(applied.length, migrationCount(), `expected ${migrationCount()} applied migrations, got ${applied.length}`);
  });

  // ── 2. Seed data ────────────────────────────────────────────────────────────
  let beforeCounts = {};

  await t.test('seed: account, platform, posts, metric points, release, release metric points, snapshots', () => {
    const db = getDb();

    const ACCOUNT_ID = 'acct-upgrade-test-01';
    const PLATFORM_KEY = 'instagram';

    // Account + platform
    upsertAccount({ id: ACCOUNT_ID, name: 'Upgrade Test Artist' });
    upsertPlatform({ accountId: ACCOUNT_ID, platformKey: PLATFORM_KEY, basePlatform: 'instagram' });

    // Posts + metric points
    for (let i = 1; i <= 5; i++) {
      const postResult = upsertPost({
        accountId: ACCOUNT_ID,
        platformKey: PLATFORM_KEY,
        post: {
          id: `post-${i}`,
          date: '2024-01-0' + i,
          caption: `Test caption number ${i} — upgrade replay safety seed`,
        },
      });
      assert.ok(postResult && postResult.ok, `upsertPost ${i} should succeed`);
      assert.ok(postResult.id, `post ${i} should have a numeric DB id`);

      upsertMetricPoint({
        postId: postResult.id,
        capturedAt: `2024-02-0${i}T00:00:00.000Z`,
        likes: 100 * i,
        comments: 10 * i,
        views: 1000 * i,
      });
    }

    // Release + release metric points
    const releaseResult = upsertRelease({
      accountId: ACCOUNT_ID,
      title: 'Upgrade Replay Test Album',
      releaseType: 'album',
      releaseDate: '2023-06-01',
    });
    assert.ok(releaseResult && releaseResult.ok, 'upsertRelease should succeed');
    assert.ok(releaseResult.id, 'release should have an id');

    for (let i = 1; i <= 3; i++) {
      upsertReleaseMetricPoint({
        releaseId: releaseResult.id,
        platformKey: 'spotify',
        capturedAt: `2024-03-0${i}T00:00:00.000Z`,
        streams: 5000 * i,
      });
    }

    // Daily snapshots
    for (let i = 1; i <= 4; i++) {
      upsertDailySnapshot({
        accountId: ACCOUNT_ID,
        platformKey: PLATFORM_KEY,
        basePlatform: 'instagram',
        snapshotDate: `2024-01-0${i}`,
        scrapedAt: `2024-01-0${i}T12:00:00.000Z`,
        snapshot: { followers: 10000 + i * 100, following: 500, total_posts: 200 + i },
      });
    }

    // Record counts from all seeded tables BEFORE second migration run
    const tables = [
      'accounts',
      'account_platforms',
      'posts',
      'post_metric_points',
      'releases',
      'release_metric_points',
      'daily_snapshots',
      'schema_migrations',
    ];
    for (const t of tables) {
      beforeCounts[t] = countRows(db, t);
    }

    assert.ok(beforeCounts.accounts >= 1, 'accounts should have rows');
    assert.ok(beforeCounts.posts >= 5, 'posts should have rows');
    assert.ok(beforeCounts.post_metric_points >= 5, 'post_metric_points should have rows');
    assert.ok(beforeCounts.releases >= 1, 'releases should have rows');
    assert.ok(beforeCounts.release_metric_points >= 3, 'release_metric_points should have rows');
    assert.ok(beforeCounts.daily_snapshots >= 4, 'daily_snapshots should have rows');
  });

  // ── 3. Re-run migrations (idempotency check) ────────────────────────────────
  await t.test('re-running runMigrations() does not throw', () => {
    const db = getDb();
    assert.doesNotThrow(() => runMigrations(db), 'second runMigrations() call must not throw');
  });

  // ── 4. schema_migrations count unchanged ────────────────────────────────────
  await t.test('schema_migrations row count is unchanged after second run (no duplicates)', () => {
    const db = getDb();
    const afterCount = countRows(db, 'schema_migrations');
    assert.equal(
      afterCount,
      beforeCounts.schema_migrations,
      `schema_migrations count changed: before=${beforeCounts.schema_migrations} after=${afterCount}`,
    );
  });

  // ── 5. schema_migrations lists exactly 35 entries ───────────────────────────
  await t.test('schema_migrations lists every on-disk migration after second run', () => {
    const db = getDb();
    const applied = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all();
    assert.equal(applied.length, migrationCount(), `expected ${migrationCount()} migrations, got ${applied.length}`);
  });

  // ── 6. All seeded data rows are preserved ────────────────────────────────────
  await t.test('all seeded table row counts are preserved after second migration run', () => {
    const db = getDb();
    const preservedTables = [
      'accounts',
      'account_platforms',
      'posts',
      'post_metric_points',
      'releases',
      'release_metric_points',
      'daily_snapshots',
    ];
    for (const table of preservedTables) {
      const after = countRows(db, table);
      assert.equal(
        after,
        beforeCounts[table],
        `${table}: row count changed after migration re-run (before=${beforeCounts[table]}, after=${after})`,
      );
    }
  });

  // ── 7. No migration file is duplicated in schema_migrations ─────────────────
  await t.test('no migration name is duplicated in schema_migrations', () => {
    const db = getDb();
    const rows = db.prepare('SELECT name, COUNT(*) AS cnt FROM schema_migrations GROUP BY name HAVING cnt > 1').all();
    assert.equal(rows.length, 0, `found duplicated migration names: ${rows.map(r => r.name).join(', ')}`);
  });

  // ── 8. All expected migration file names are present ────────────────────────
  await t.test('all migration filenames on disk are recorded in schema_migrations', () => {
    const db = getDb();
    const filesOnDisk = fs.readdirSync(SCHEMA_DIR).filter(f => f.endsWith('.sql')).sort();
    const recorded = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map(r => r.name);

    assert.equal(recorded.length, filesOnDisk.length, `recorded count ${recorded.length} must equal sql files on disk ${filesOnDisk.length}`);
    assert.deepEqual(recorded, filesOnDisk, 'schema_migrations names must match the sql files on disk exactly');
  });

  // ── 9. Third run is also idempotent ─────────────────────────────────────────
  await t.test('running runMigrations() a third time is still idempotent', () => {
    const db = getDb();
    assert.doesNotThrow(() => runMigrations(db), 'third runMigrations() call must not throw');
    const count = countRows(db, 'schema_migrations');
    assert.equal(count, migrationCount(), `schema_migrations should still have ${migrationCount()} rows after third run, got ${count}`);
  });
});
