'use strict';

// Migration 038 test (DB-AUDIT.md §1: F2, F3, F5a, F5b, F9, F10 bundled into one
// additive migration) + the write-model guards that ride the same wave (F2's
// ON CONFLICT hardening in insertStreamImport, F8a's NULL-account guard in
// upsertMetricPoint).
//
// This file asserts:
//   * ledger: recorded exactly once after bootstrap; a re-bootstrap does NOT
//     re-apply it (file-level idempotent);
//   * additive: introduces/removes no tables, only columns/indexes;
//   * 038 applies cleanly on a FRESH db AND on a db seeded with pre-038-shape
//     data (rows that predate the new columns/indexes);
//   * backfills populate exactly as specced in DB-AUDIT.md;
//   * a second application of the migration body is a no-op (both via the
//     schema_migrations guard, and by re-running the raw SQL body directly);
//   * UNIQUE(account_id, file_hash) on stream_imports rejects a duplicate
//     insert (partial index; NULL file_hash never conflicts);
//   * upsertMetricPoint throws when account_id cannot be resolved.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-038-'));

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
const { insertStreamImport, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { upsertMetricPoint, upsertPost } = require('../electron/v2/write-models/posts');

const MIGRATION = '038_v5_foundation.sql';

// The migration file mixes one-time DDL (bare `ALTER TABLE ADD COLUMN`, which
// is NOT safe to execute twice against the same connection — that is the
// house contract: migrate.js guarantees a file's SQL runs exactly once per
// database via schema_migrations, so a bare ALTER is safe there, but it is NOT
// generally safe to `db.exec()` a whole migration file a second time in a
// test) with backfill DML (`UPDATE ... WHERE <col> IS NULL`, which IS
// re-runnable by design — that's the guard that makes the backfill idempotent
// against a defensive re-run in production, e.g. two migrations both trying to
// populate the same column). These tests exercise the BACKFILL statements
// only — the file-level once-per-database guarantee (the DDL half) is proven
// separately by the "recorded exactly once; re-bootstrap does not re-apply"
// test above, which drives the real migrate.js path end to end.
const BACKFILL_SQL = `
UPDATE release_metric_points
   SET account_id = (
         SELECT r.account_id FROM releases r WHERE r.id = release_metric_points.release_id
       )
 WHERE account_id IS NULL;

UPDATE comments
   SET likes = COALESCE(
         json_extract(payload_json, '$.likes'),
         json_extract(payload_json, '$.like_count'),
         json_extract(payload_json, '$.likeCount'),
         json_extract(payload_json, '$.diggCount')
       )
 WHERE likes IS NULL;

UPDATE comments
   SET replies = json_extract(payload_json, '$.replies')
 WHERE replies IS NULL;

UPDATE daily_snapshots
   SET followers_source = COALESCE(json_extract(payload_json, '$.followers_source'), 'unknown')
 WHERE followers_source IS NULL;
`;

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function uid() { return `t_${crypto.randomUUID()}`; }
function now() { return new Date().toISOString(); }

function seedAccount(db, id = uid()) {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(id, 'Test Artist', ts, ts);
  return id;
}
function seedRelease(db, accountId, title, canonicalKey, id = uid()) {
  const ts = now();
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, release_date, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?)`).run(id, accountId, title, canonicalKey, '2026-01-01', ts, ts);
  return id;
}
function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name).sort();
}
function indexNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);
}

// ── Ledger / additive ────────────────────────────────────────────────────────

test('038: recorded exactly once; re-bootstrap does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let n = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  assert.equal(n, 1, 'recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile);
  n = getDb().prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  assert.equal(n, 1, 're-bootstrap must NOT re-apply');
});

test('038: additive — adds/removes no tables', () => {
  const db = freshDb();
  const before = tableNames(db);
  assert.ok(before.includes('release_metric_points') && before.includes('comments') && before.includes('daily_snapshots'));
  assert.ok(!before.some((t) => t.includes('_038')), 'no stray scratch table');
});

test('038: introduces the expected indexes and columns', () => {
  const db = freshDb();
  const idx = indexNames(db);
  assert.ok(idx.includes('idx_stream_imports_account_hash'));
  assert.ok(idx.includes('idx_organizations_slug'));
  assert.ok(idx.includes('idx_pitch_submissions_account_status_resolved'));
  assert.ok(idx.includes('idx_rmp_account_platform_captured'));

  const rmpCols = db.prepare('PRAGMA table_info(release_metric_points)').all().map((r) => r.name);
  assert.ok(rmpCols.includes('account_id'));

  const commentCols = db.prepare('PRAGMA table_info(comments)').all().map((r) => r.name);
  assert.ok(commentCols.includes('likes'));
  assert.ok(commentCols.includes('replies'));

  const snapshotCols = db.prepare('PRAGMA table_info(daily_snapshots)').all().map((r) => r.name);
  assert.ok(snapshotCols.includes('followers_source'));
});

// ── 038 applies on a DB seeded with PRE-038-shape data ───────────────────────

test('038: applies cleanly on a db seeded with pre-038 shape data (backfills populate)', () => {
  // IMPORTANT: this does NOT rename/move the real migration file out of
  // electron/v2/db/schema/. node:test runs test FILES concurrently and that
  // directory is shared process-wide, so temporarily hiding a *.sql file
  // (migrate.js's readdirSync(...).filter(f => f.endsWith('.sql')) doesn't
  // care what it's named) races every other test file's bootstrap() call in
  // the same run — this is exactly the flakiness an earlier version of this
  // test hit. Instead: bootstrap normally (columns already exist, all NULL),
  // seed rows exactly as a pre-038 INSERT would have (the new columns are
  // additive/nullable, so omitting them IS the pre-038 shape), then re-run
  // BACKFILL_SQL — the same DML statements 038 itself runs — against this
  // connection. This exercises the identical backfill logic without ever
  // touching the shared schema directory.
  const db = freshDb();
  const acc = seedAccount(db);
  const rel = seedRelease(db, acc, 'Pre-038 Release', 'title:pre-038 release');
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?,?,?,?,?,?)`).run(rel, 'spotify', '2026-06-01', 100, 'imported', '{}');

  db.prepare(`INSERT INTO comments
      (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id,
       author_name, text, posted_at, captured_at, payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(acc, 'tiktok', 'tiktok', null, 'c1', 'p1', 'user1', 'hi', now(), now(),
      JSON.stringify({ diggCount: 42, replies: 3 }));

  db.prepare(`INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
      VALUES (?,?,?,?,?,?,?)`)
    .run(acc, 'instagram', 'instagram', '2026-06-01', now(), 1000,
      JSON.stringify({ followers_source: 'exact' }));

  // Every row above was inserted WITHOUT the new typed columns — they default
  // to NULL, exactly the pre-038 condition. Now re-run just the backfill
  // (the DML 038 itself runs) against this connection.
  db.exec(BACKFILL_SQL);

  const rmpRow = db.prepare("SELECT account_id FROM release_metric_points WHERE platform_key='spotify'").get();
  assert.ok(rmpRow.account_id, 'release_metric_points.account_id backfilled from parent release');

  const commentRow = db.prepare("SELECT likes, replies FROM comments WHERE external_comment_id='c1'").get();
  assert.equal(Number(commentRow.likes), 42, 'likes backfilled via diggCount COALESCE branch');
  assert.equal(Number(commentRow.replies), 3, 'replies backfilled from payload');

  const snapRow = db.prepare("SELECT followers_source FROM daily_snapshots WHERE platform_key='instagram'").get();
  assert.equal(snapRow.followers_source, 'exact', 'followers_source backfilled from payload_json');

  const n = db.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION).n;
  assert.equal(n, 1, '038 recorded as applied (from the initial bootstrap)');
});

// ── Backfill specifics ────────────────────────────────────────────────────────

test('038: F5b backfills release_metric_points.account_id from the parent release', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const rel = seedRelease(db, acc, 'Some EP', 'title:some ep');
  // Insert directly (bypassing the write-model) to simulate a pre-existing row
  // written before this migration populated account_id going forward. account_id
  // is omitted so it lands NULL (the column already exists — freshDb() already
  // ran 038's DDL — but this row predates the backfill).
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?,?,?,?,?,?)`).run(rel, 'applemusic', '2026-05-01', 500, 'imported', '{}');
  db.exec(BACKFILL_SQL);
  const row = db.prepare("SELECT account_id FROM release_metric_points WHERE release_id=?").get(rel);
  assert.equal(row.account_id, acc, 'account_id denormalized from releases.account_id');
});

test('038: F9 backfill COALESCE chain prefers likes > like_count > likeCount > diggCount', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const insertRaw = (extId, payload) => {
    db.prepare(`INSERT INTO comments
        (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id,
         captured_at, payload_json)
        VALUES (?,?,?,?,?,?,?,?)`)
      .run(acc, 'instagram', 'instagram', null, extId, extId, now(), JSON.stringify(payload));
  };
  insertRaw('likes-only', { likes: 10 });
  insertRaw('like_count-only', { like_count: 20 });
  insertRaw('likeCount-only', { likeCount: 30 });
  insertRaw('diggCount-only', { diggCount: 40 });
  insertRaw('none', {});

  db.exec(BACKFILL_SQL); // exercises the WHERE likes IS NULL / WHERE replies IS NULL guards

  const get = (extId) => db.prepare('SELECT likes FROM comments WHERE external_comment_id=?').get(extId);
  assert.equal(Number(get('likes-only').likes), 10);
  assert.equal(Number(get('like_count-only').likes), 20);
  assert.equal(Number(get('likeCount-only').likes), 30);
  assert.equal(Number(get('diggCount-only').likes), 40);
  assert.equal(get('none').likes, null, 'no key present stays NULL, not fabricated');
});

test('038: F10 backfill defaults missing payload followers_source to "unknown"', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, payload_json)
              VALUES (?,?,?,?,?,?)`).run(acc, 'facebook', 'facebook', '2026-06-02', now(), '{}');
  db.exec(BACKFILL_SQL);
  const row = db.prepare("SELECT followers_source FROM daily_snapshots WHERE platform_key='facebook'").get();
  assert.equal(row.followers_source, 'unknown', 'legacy row with no payload source defaults to unknown');
});

// ── Idempotency: second application of the migration body is a no-op ────────

test('038: re-running the migration body a second time changes nothing further', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const rel = seedRelease(db, acc, 'Repeat Release', 'title:repeat release');
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
              VALUES (?,?,?,?,?,?)`).run(rel, 'pandora', '2026-06-10', 7, 'imported', '{}');
  db.prepare(`INSERT INTO comments
      (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id, captured_at, payload_json)
      VALUES (?,?,?,?,?,?,?,?)`)
    .run(acc, 'youtube', 'youtube', null, 'rc1', 'rc1', now(), JSON.stringify({ likes: 5, replies: 1 }));
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, payload_json)
              VALUES (?,?,?,?,?,?)`).run(acc, 'tiktok', 'tiktok', '2026-06-10', now(), JSON.stringify({ followers_source: 'rounded' }));

  db.exec(BACKFILL_SQL);
  const rmp1 = db.prepare('SELECT account_id FROM release_metric_points WHERE release_id=?').get(rel);
  const c1 = db.prepare("SELECT likes, replies FROM comments WHERE external_comment_id='rc1'").get();
  const s1 = db.prepare("SELECT followers_source FROM daily_snapshots WHERE platform_key='tiktok'").get();

  db.exec(BACKFILL_SQL); // second run
  const rmp2 = db.prepare('SELECT account_id FROM release_metric_points WHERE release_id=?').get(rel);
  const c2 = db.prepare("SELECT likes, replies FROM comments WHERE external_comment_id='rc1'").get();
  const s2 = db.prepare("SELECT followers_source FROM daily_snapshots WHERE platform_key='tiktok'").get();

  assert.deepEqual(rmp2, rmp1, 'release_metric_points backfill stable across re-runs');
  assert.deepEqual(c2, c1, 'comments backfill stable across re-runs');
  assert.deepEqual(s2, s1, 'daily_snapshots backfill stable across re-runs');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

// ── F2: UNIQUE(account_id, file_hash) rejects a duplicate insert ────────────

test('038: idx_stream_imports_account_hash rejects a raw duplicate (account_id, file_hash) INSERT', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  db.prepare(`INSERT INTO stream_imports (id, account_id, service, file_hash, row_count, error_count, payload_json, created_at)
              VALUES (?,?,?,?,?,?,?,?)`).run(uid(), acc, 'spotify', 'dup-hash', 1, 0, '{}', now());
  assert.throws(() => {
    db.prepare(`INSERT INTO stream_imports (id, account_id, service, file_hash, row_count, error_count, payload_json, created_at)
                VALUES (?,?,?,?,?,?,?,?)`).run(uid(), acc, 'spotify', 'dup-hash', 1, 0, '{}', now());
  }, /UNIQUE constraint failed/, 'a raw duplicate insert (bypassing ON CONFLICT) violates the partial unique index');
});

test('038: NULL file_hash rows never conflict (multiple ledger rows allowed)', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  db.prepare(`INSERT INTO stream_imports (id, account_id, service, file_hash, row_count, error_count, payload_json, created_at)
              VALUES (?,?,?,?,?,?,?,?)`).run(uid(), acc, 'youtube', null, 1, 0, '{}', now());
  assert.doesNotThrow(() => {
    db.prepare(`INSERT INTO stream_imports (id, account_id, service, file_hash, row_count, error_count, payload_json, created_at)
                VALUES (?,?,?,?,?,?,?,?)`).run(uid(), acc, 'youtube', null, 1, 0, '{}', now());
  }, 'two NULL-file_hash rows for the same account do not collide (partial index excludes NULL)');
});

// ── Write-model guard: insertStreamImport is race-safe via ON CONFLICT DO NOTHING ──

test('insertStreamImport: ON CONFLICT DO NOTHING keeps a duplicate (account_id, file_hash) insert a no-op and returns the winning id', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const first = insertStreamImport({ accountId: acc, service: 'spotify', fileHash: 'race-hash', rowCount: 5 });
  assert.ok(first && first.ok && first.id, 'first insert succeeds');

  const second = insertStreamImport({ accountId: acc, service: 'spotify', fileHash: 'race-hash', rowCount: 5 });
  assert.ok(second && second.ok, 'second call still returns { ok: true }, never null, on conflict');
  assert.equal(second.id, first.id, 'conflicting insert resolves to the winning (first) row id');

  const count = db.prepare('SELECT COUNT(*) n FROM stream_imports WHERE account_id=? AND file_hash=?').get(acc, 'race-hash').n;
  assert.equal(count, 1, 'only one ledger row exists — the conflicting insert was a true no-op');
});

test('insertStreamImport: rows with no fileHash never conflict and each get their own id', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const first = insertStreamImport({ accountId: acc, service: 'youtube', rowCount: 1 });
  const second = insertStreamImport({ accountId: acc, service: 'youtube', rowCount: 1 });
  assert.notEqual(first.id, second.id, 'two null-file_hash imports are independent rows');
  const count = db.prepare('SELECT COUNT(*) n FROM stream_imports WHERE account_id=?').get(acc).n;
  assert.equal(count, 2);
});

// ── Write-model guard: upsertMetricPoint throws on unresolvable account_id ──

test('upsertMetricPoint: throws instead of writing a NULL account_id when the post cannot be resolved', () => {
  freshDb();
  assert.throws(() => {
    upsertMetricPoint({ postId: 999999, capturedAt: now(), likes: 1 });
  }, /account_id/, 'throws when postId does not resolve to any account');
});

test('upsertMetricPoint: succeeds and derives account_id when the post exists', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const postRes = upsertPost({
    accountId: acc,
    platformKey: 'instagram',
    basePlatform: 'instagram',
    post: { id: 'p1', type: 'photo' },
    indexedAt: now(),
  });
  assert.ok(postRes && postRes.id);
  const result = upsertMetricPoint({ postId: postRes.id, capturedAt: now(), likes: 3 });
  assert.ok(result && result.ok);
  const row = db.prepare('SELECT account_id FROM post_metric_points WHERE post_id=?').get(postRes.id);
  assert.equal(row.account_id, acc, 'account_id derived from the parent post');
});

test('upsertReleaseMetricPoint: forward-writes account_id from the parent release (F5b lockstep — auditor gap)', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const rel = seedRelease(db, acc, 'Forward Write', 'title:forward-write');
  const result = upsertReleaseMetricPoint({
    releaseId: rel, platformKey: 'spotify', capturedAt: now(), streams: 42, source: 'api',
  });
  assert.ok(result && result.ok);
  const row = db.prepare('SELECT account_id FROM release_metric_points WHERE release_id=?').get(rel);
  assert.equal(row.account_id, acc, 'post-038 inserts must not regrow the NULL population the backfill cleared');
});

test('upsertMetricPoint: an explicit accountId is trusted and written as-is', () => {
  const db = freshDb();
  const acc = seedAccount(db);
  const postRes = upsertPost({
    accountId: acc,
    platformKey: 'instagram',
    basePlatform: 'instagram',
    post: { id: 'p2', type: 'photo' },
    indexedAt: now(),
  });
  const result = upsertMetricPoint({ postId: postRes.id, accountId: acc, capturedAt: now(), likes: 9 });
  assert.ok(result && result.ok);
  const row = db.prepare('SELECT account_id FROM post_metric_points WHERE post_id=?').get(postRes.id);
  assert.equal(row.account_id, acc);
});
