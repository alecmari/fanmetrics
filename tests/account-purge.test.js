'use strict';

// Stage 6 (hardening, fix #7 — DESTRUCTIVE) — removing an artist account must
// purge ALL of its SQLite time-series (the soft-archive previously left
// daily_snapshots / posts / releases / release_metric_points / stream_imports /
// personas orphaned forever → unbounded growth + stale-data resurrection on ID
// reuse). The purge must touch ONLY the removed account's rows and run in one
// transaction.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-purge-'));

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
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { purgeAccountData } = require('../electron/v2/write-models/accounts');

const NOW = '2026-06-01T00:00:00.000Z';

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  bootstrap(path.join(TEST_BASE, `purge-${_n}.sqlite`));
  return getDb();
}

// Seed one row in every account-scoped table for `id`. Returns identifiers used
// by child rows.
function seedFullAccount(db, id) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, `Artist ${id}`, NOW, NOW);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
              VALUES (?,?,?,1,?,?)`).run(id, 'instagram', 'instagram', NOW, NOW);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', '2026-06-01', NOW, 1000);
  const postRes = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', `${id}-p1`, `instagram\x00${id}-p1`, NOW);
  const postId = postRes.lastInsertRowid;
  db.prepare(`INSERT INTO post_metric_points (post_id, captured_at, likes, payload_json) VALUES (?,?,?,'{}')`).run(postId, NOW, 5);
  db.prepare(`INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, captured_at, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(id, 'instagram', 'instagram', postId, `${id}-c1`, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run(`${id}-rel1`, id, 'Debut', `${id}-canon`, NOW, NOW);
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json)
              VALUES (?,?,?,?,'{}')`).run(`${id}-rel1`, 'spotify', NOW, 12345);
  db.prepare(`INSERT INTO release_tracks (id, release_id, title, created_at, updated_at, payload_json)
              VALUES (?,?,?,?,?,'{}')`).run(`${id}-trk1`, `${id}-rel1`, 'Track 1', NOW, NOW);
  db.prepare(`INSERT INTO stream_imports (id, account_id, service, row_count, created_at)
              VALUES (?,?,?,?,?)`).run(`${id}-imp1`, id, 'spotify', 10, NOW);
  db.prepare(`INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at, payload_json)
              VALUES (?,?,?,1,?,?,'{}')`).run(`${id}-per1`, id, 'Main', NOW, NOW);
  return { postId };
}

// Count this account's rows across every purged table.
function countAll(db, id) {
  const q = (sql, ...args) => db.prepare(sql).get(...args).n;
  return {
    accounts: q('SELECT COUNT(*) n FROM accounts WHERE id=?', id),
    platforms: q('SELECT COUNT(*) n FROM account_platforms WHERE account_id=?', id),
    snapshots: q('SELECT COUNT(*) n FROM daily_snapshots WHERE account_id=?', id),
    posts: q('SELECT COUNT(*) n FROM posts WHERE account_id=?', id),
    postMetrics: q('SELECT COUNT(*) n FROM post_metric_points WHERE post_id IN (SELECT id FROM posts WHERE account_id=?)', id),
    comments: q('SELECT COUNT(*) n FROM comments WHERE account_id=?', id),
    releases: q('SELECT COUNT(*) n FROM releases WHERE account_id=?', id),
    releaseMetrics: q('SELECT COUNT(*) n FROM release_metric_points WHERE release_id IN (SELECT id FROM releases WHERE account_id=?)', id),
    releaseTracks: q('SELECT COUNT(*) n FROM release_tracks WHERE release_id IN (SELECT id FROM releases WHERE account_id=?)', id),
    streamImports: q('SELECT COUNT(*) n FROM stream_imports WHERE account_id=?', id),
    personas: q('SELECT COUNT(*) n FROM personas WHERE account_id=?', id),
  };
}

// Global table-wide counts (catch any cross-account over-deletion not keyed by id).
function countTotals(db) {
  const q = (sql) => db.prepare(sql).get().n;
  return {
    postMetrics: q('SELECT COUNT(*) n FROM post_metric_points'),
    releaseMetrics: q('SELECT COUNT(*) n FROM release_metric_points'),
    releaseTracks: q('SELECT COUNT(*) n FROM release_tracks'),
  };
}

test('purgeAccountData removes ALL of the account time-series and leaves other accounts intact', () => {
  const db = freshDb();
  seedFullAccount(db, 'A');
  seedFullAccount(db, 'B');

  // Both fully populated before the purge.
  const bBefore = countAll(db, 'B');
  for (const [k, v] of Object.entries(countAll(db, 'A'))) assert.equal(v, 1, `A.${k} seeded`);

  const res = purgeAccountData({ accountId: 'A' });
  assert.equal(res.ok, true);
  assert.equal(res.snapshots, 1);
  assert.equal(res.posts, 1);
  assert.equal(res.releases, 1);
  assert.equal(res.releaseMetricPoints, 1);
  assert.equal(res.streamImports, 1);
  assert.equal(res.personas, 1);
  assert.equal(res.platforms, 1);
  assert.equal(res.comments, 1);

  // EVERY time-series table for A is empty...
  const aAfter = countAll(db, 'A');
  for (const k of ['platforms', 'snapshots', 'posts', 'postMetrics', 'comments', 'releases', 'releaseMetrics', 'releaseTracks', 'streamImports', 'personas']) {
    assert.equal(aAfter[k], 0, `A.${k} must be purged`);
  }
  // ...but purge does NOT delete the accounts row itself (the removal flow
  // soft-archives it separately); it must still be present.
  assert.equal(aAfter.accounts, 1, 'accounts row is kept (soft-archive, not hard-delete)');

  // B is byte-for-byte untouched across every table.
  assert.deepEqual(countAll(db, 'B'), bBefore);
  // And no cross-account child rows were collaterally deleted.
  assert.deepEqual(countTotals(db), { postMetrics: 1, releaseMetrics: 1, releaseTracks: 1 });
});

test('ID reuse after purge resurrects NO stale data', () => {
  const db = freshDb();
  seedFullAccount(db, 'A');
  purgeAccountData({ accountId: 'A' });
  // Re-add the SAME account id (reuse) and seed fresh data.
  // accounts row still exists from before; re-inserting children must be the
  // ONLY data present — nothing stale survived the purge.
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?,?,?,?,?,?,'{}')`).run('A', 'tiktok', 'tiktok', '2026-07-01', NOW, 42);
  const after = countAll(db, 'A');
  assert.equal(after.snapshots, 1, 'only the freshly-inserted snapshot exists');
  assert.equal(after.releases, 0, 'no stale releases resurrected');
  assert.equal(after.streamImports, 0, 'no stale stream imports resurrected');
  assert.equal(after.posts, 0, 'no stale posts resurrected');
});

test('purgeAccountData is idempotent (a second purge deletes nothing and does not throw)', () => {
  const db = freshDb();
  seedFullAccount(db, 'A');
  purgeAccountData({ accountId: 'A' });
  const res2 = purgeAccountData({ accountId: 'A' });
  assert.equal(res2.ok, true);
  assert.equal(res2.posts, 0);
  assert.equal(res2.releases, 0);
  assert.equal(res2.snapshots, 0);
});

test('purgeAccountData rejects a missing accountId', () => {
  freshDb();
  assert.deepEqual(purgeAccountData({}), { ok: false, reason: 'missing-args' });
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});
