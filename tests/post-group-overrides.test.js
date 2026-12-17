'use strict';

// Migration 055 + write-models/post-group-overrides.js — stored manual
// corrections to Content > Posts creative grouping.
//
// Covers: migration materialization / skip-on-reboot / re-exec / upgrade from a
// 054-shaped DB / ghost-audit shape equality; assign, idempotent re-assign,
// reassign, solo, undo, revive; refusal (cross-account, deleted, unknown) with
// nothing written; transaction atomicity mid-batch; group id validation; the
// per-account lock; FK cascade through the real purge path; re-ingest survival
// through the real posts write-model (plain upsert AND the Facebook id-flip
// merge AND a soft-deleted revive); sync permit-list exclusion.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'post-group-overrides-'));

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
const { runMigrations, _expectedCatalogFromFiles, _normalizeDdl } = require('../electron/v2/db/migrate');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { purgeAccountData } = require('../electron/v2/write-models/accounts');
const { withLock, LOCK_POST_GROUPS, LOCK_ATTRIBUTION } = require('../electron/shared/locks');
const neverPublish = require('../electron/v2/sync/never-publish');
const {
  CODES, assignGroup, assignSolo, undoOverrides, reviveOverrides, listLiveOverrides, soloGroupId,
} = require('../electron/v2/write-models/post-group-overrides');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const MIGRATION_FILE = '055_post_group_overrides.sql';
const NOW = '2026-09-14T10:00:00.000Z';
const A = '55555555-aaaa-0000-0000-000000000055';
const B = '55555555-bbbb-0000-0000-000000000055';

let _n = 0;
let _ext = 0;

function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `pgo-${++_n}.sqlite`));
  const db = getDb();
  const ins = db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)');
  ins.run(A, 'Artist A', NOW, NOW);
  ins.run(B, 'Artist B', NOW, NOW);
  return db;
}

function addPost(db, { accountId = A, platformKey = 'instagram', caption = 'hello', deletedAt = null } = {}) {
  _ext++;
  const info = db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(accountId, platformKey, platformKey, `ext-${_ext}`, `ck-${_ext}`, caption, NOW, NOW, deletedAt);
  return Number(info.lastInsertRowid);
}

function rawRows(db) {
  return db.prepare('SELECT * FROM post_group_overrides ORDER BY post_id').all().map((r) => ({ ...r }));
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ── MIGRATION ───────────────────────────────────────────────────────────────

test('055: table, columns, FKs and partial index materialize; ledger row recorded once', () => {
  const db = freshDb();
  const cols = db.prepare('PRAGMA table_info(post_group_overrides)').all();
  const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
  assert.deepEqual(cols.map((c) => c.name), [
    'id', 'account_id', 'post_id', 'group_id', 'source', 'reason', 'rules_version',
    'created_at', 'updated_at', 'undone_at', 'payload_json',
  ]);
  assert.equal(byName.id.pk, 1);
  for (const c of ['account_id', 'post_id', 'group_id', 'source', 'created_at', 'updated_at', 'payload_json']) {
    assert.equal(byName[c].notnull, 1, `${c} NOT NULL`);
  }
  for (const c of ['reason', 'rules_version', 'undone_at']) assert.equal(byName[c].notnull, 0, `${c} nullable`);
  assert.equal(byName.source.dflt_value, "'manual'");
  assert.equal(byName.payload_json.dflt_value, "'{}'");

  const fks = db.prepare('PRAGMA foreign_key_list(post_group_overrides)').all()
    .map((f) => `${f.from}->${f.table}.${f.to}:${f.on_delete}`).sort();
  assert.deepEqual(fks, ['account_id->accounts.id:CASCADE', 'post_id->posts.id:CASCADE']);

  const uniques = db.prepare('PRAGMA index_list(post_group_overrides)').all().filter((i) => i.unique);
  assert.equal(uniques.length, 1);
  const uniqueCols = db.prepare(`PRAGMA index_info(${uniques[0].name})`).all().map((c) => c.name);
  assert.deepEqual(uniqueCols, ['post_id'], 'one row per post identity');

  const idx = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_post_group_overrides_account_live'").get();
  assert.ok(idx && /WHERE\s+undone_at IS NULL/i.test(idx.sql), 'partial live-only index present');

  const plan = db.prepare(`EXPLAIN QUERY PLAN
    SELECT post_id FROM post_group_overrides WHERE account_id = ? AND undone_at IS NULL ORDER BY group_id, post_id`)
    .all(A).map((r) => r.detail).join(' | ');
  assert.match(plan, /idx_post_group_overrides_account_live/, `live-list query uses the partial index: ${plan}`);

  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION_FILE).n, 1);
});

test('055: applies twice cleanly — reboot skips it, a raw re-exec is inert', () => {
  freshDb();
  const file = path.join(TEST_BASE, `pgo-${_n}.sqlite`);
  const catalog = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'post_group_overrides' ORDER BY name").all().map((r) => ({ ...r }));
  const before = catalog(getDb());

  closeDatabase();
  bootstrap(file);
  const db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION_FILE).n, 1,
    'the runner skipped the already-applied file');

  db.exec(fs.readFileSync(path.join(SCHEMA_DIR, MIGRATION_FILE), 'utf8'));
  assert.deepEqual(catalog(db), before, 'IF NOT EXISTS makes a hand re-run a no-op');
});

test('055: applies on a DB that already has 001-054 (upgrade path), with no data touched', () => {
  const db = freshDb();
  const postId = addPost(db);
  // Rewind the DB to its 054 shape: drop 055's objects and its ledger row.
  db.exec('DROP INDEX idx_post_group_overrides_account_live; DROP TABLE post_group_overrides;');
  db.prepare('DELETE FROM schema_migrations WHERE name = ?').run(MIGRATION_FILE);
  const postsBefore = db.prepare('SELECT * FROM posts ORDER BY id').all().map((r) => ({ ...r }));

  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_migrations WHERE name = ?').get(MIGRATION_FILE).n, 1);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='post_group_overrides'").get());
  assert.deepEqual(db.prepare('SELECT * FROM posts ORDER BY id').all().map((r) => ({ ...r })), postsBefore);
  assert.equal(assignGroup(A, [postId], 'g').written, 1);
});

test('055: ghost-audit shape — replayed on-disk DDL equals the live catalog for 055 objects', () => {
  const db = freshDb();
  const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
  const expected = _expectedCatalogFromFiles(files, (f) => fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
  assert.ok(expected && Array.isArray(expected.objects));
  const mine = expected.objects.filter((o) => o.file === MIGRATION_FILE);
  assert.deepEqual(mine.map((o) => `${o.type}:${o.name}`).sort(),
    ['index:idx_post_group_overrides_account_live', 'table:post_group_overrides']);
  for (const o of mine) {
    const live = db.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get(o.type, o.name);
    assert.equal(_normalizeDdl(live.sql), _normalizeDdl(o.sql), `${o.name} matches its file`);
  }
});

// ── WRITE MODEL ─────────────────────────────────────────────────────────────

test('assign → idempotent re-assign → reassign → solo → undo → revive', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db, { platformKey: 'tiktok' });

  const first = assignGroup(A, [p1, p2, p1], 'MG-2026-08-25-Sheet-Music', { reason: 'same shoot' });
  assert.deepEqual(first, { ok: true, groupId: 'mg-2026-08-25-sheet-music', postIds: [p1, p2], written: 2, unchanged: 0 });
  assert.deepEqual(listLiveOverrides(A), [
    { postId: p1, groupId: 'mg-2026-08-25-sheet-music', source: 'manual', reason: 'same shoot', rulesVersion: null, updatedAt: rawRows(db)[0].updated_at },
    { postId: p2, groupId: 'mg-2026-08-25-sheet-music', source: 'manual', reason: 'same shoot', rulesVersion: null, updatedAt: rawRows(db)[1].updated_at },
  ]);
  const afterFirst = rawRows(db);

  // Identical re-application: a no-op write — zero changes, row bytes unchanged.
  const again = assignGroup(A, [p1, p2], 'mg-2026-08-25-sheet-music', { reason: 'same shoot' });
  assert.equal(again.written, 0);
  assert.equal(again.unchanged, 2);
  assert.deepEqual(rawRows(db), afterFirst, 'identical re-apply leaves every column untouched');

  // Reassign one post to a different group: one write, created_at preserved.
  const moved = assignGroup(A, [p2], 'other-group', { source: 'suggestion-accepted', rulesVersion: 3 });
  assert.equal(moved.written, 1);
  const p2Row = rawRows(db).find((r) => r.post_id === p2);
  assert.equal(p2Row.group_id, 'other-group');
  assert.equal(p2Row.source, 'suggestion-accepted');
  assert.equal(p2Row.rules_version, 3);
  assert.equal(p2Row.reason, null, 'reason is replaced, not merged');
  assert.equal(p2Row.created_at, afterFirst[1].created_at);
  assert.equal(rawRows(db).length, 2, 'still one row per post');

  // Solo.
  const solo = assignSolo(A, p1, { reason: 'repost months later' });
  assert.equal(solo.groupId, soloGroupId(p1));
  assert.equal(solo.groupId, `solo:${p1}`);
  assert.equal(listLiveOverrides(A).find((o) => o.postId === p1).groupId, `solo:${p1}`);
  assert.equal(assignSolo(A, p1, { reason: 'repost months later' }).written, 0, 'solo is idempotent too');

  // Undo: soft, never deletes, idempotent.
  const u1 = undoOverrides(A, [p1]);
  assert.deepEqual(u1, { ok: true, undone: 1, undoneAt: u1.undoneAt });
  assert.equal(typeof u1.undoneAt, 'string', 'undo returns the stamp it set (1.9 D Content Task 8)');
  assert.deepEqual(listLiveOverrides(A).map((o) => o.postId), [p2], 'undone rows are excluded');
  const undoneRow = rawRows(db).find((r) => r.post_id === p1);
  assert.ok(undoneRow.undone_at, 'row kept with undone_at set');
  assert.equal(undoneRow.undone_at, u1.undoneAt, 'the returned stamp is the stored one');
  assert.equal(rawRows(db).length, 2);
  assert.deepEqual(undoOverrides(A, [p1]), { ok: true, undone: 0, undoneAt: null }, 'second undo is a no-op');

  // Revive: re-assigning an undone row updates it in place.
  const revived = assignSolo(A, p1, { reason: 'repost months later' });
  assert.equal(revived.written, 1, 'reviving an undone row is a real write even with identical values');
  const revivedRow = rawRows(db).find((r) => r.post_id === p1);
  assert.equal(revivedRow.undone_at, null);
  assert.equal(revivedRow.id, undoneRow.id, 'same row, not a new one');
  assert.equal(revivedRow.created_at, afterFirst[0].created_at);
  assert.equal(listLiveOverrides(A).length, 2);
});

test('undo is account-scoped: another tenant cannot undo, unknown ids count 0', () => {
  const db = freshDb();
  const p1 = addPost(db);
  assignGroup(A, [p1], 'g1');
  assert.deepEqual(undoOverrides(B, [p1]), { ok: true, undone: 0, undoneAt: null });
  assert.deepEqual(undoOverrides(A, [987654]), { ok: true, undone: 0, undoneAt: null });
  assert.equal(listLiveOverrides(A).length, 1);
  assert.deepEqual(listLiveOverrides(B), []);
});

test('refusals write nothing: cross-account, deleted, unknown (batch with one bad id)', () => {
  const db = freshDb();
  const mine = addPost(db);
  const theirs = addPost(db, { accountId: B });
  const gone = addPost(db, { deletedAt: NOW });

  expectCode(() => assignGroup(A, [mine, theirs], 'g1'), CODES.POST_WRONG_ACCOUNT);
  assert.deepEqual(rawRows(db), []);

  expectCode(() => assignGroup(A, [mine, gone], 'g1'), CODES.POST_DELETED);
  expectCode(() => assignSolo(A, gone), CODES.POST_DELETED);
  assert.deepEqual(rawRows(db), []);

  expectCode(() => assignGroup(A, [mine, 999999], 'g1'), CODES.POST_NOT_FOUND);
  assert.deepEqual(rawRows(db), []);

  // The error carries the offending ids.
  try { assignGroup(A, [mine, 999999, 999998], 'g1'); } catch (err) {
    assert.deepEqual(err.details.postIds, [999999, 999998]);
    assert.equal(err.name, 'PostGroupOverrideError');
  }

  // Existing rows are untouched by a refused batch.
  assignGroup(A, [mine], 'keep');
  const before = rawRows(db);
  expectCode(() => assignGroup(A, [mine, theirs], 'clobber'), CODES.POST_WRONG_ACCOUNT);
  assert.deepEqual(rawRows(db), before);
});

test('atomicity: a write that fails mid-batch rolls back the rows before it', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db);
  assignGroup(A, [p1], 'original');
  const before = rawRows(db);
  // p1 passes validation and is written first; p2's insert then aborts.
  db.exec(`CREATE TRIGGER pgo_boom BEFORE INSERT ON post_group_overrides
    WHEN NEW.post_id = ${Number(p2)} BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
  assert.throws(() => assignGroup(A, [p1, p2], 'regrouped'), /boom/);
  db.exec('DROP TRIGGER pgo_boom');
  assert.deepEqual(rawRows(db), before, 'p1 was not moved to "regrouped"');
});

test('argument validation: group id charset, length, reserved prefix; ids; options', () => {
  const db = freshDb();
  const p1 = addPost(db);

  expectCode(() => assignGroup(A, [p1], ''), CODES.INVALID_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 'has space'), CODES.INVALID_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 'café'), CODES.INVALID_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 'a/b'), CODES.INVALID_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 'x'.repeat(121)), CODES.INVALID_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 42), CODES.INVALID_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 'solo:123'), CODES.RESERVED_GROUP_ID);
  expectCode(() => assignGroup(A, [p1], 'SOLO:123'), CODES.RESERVED_GROUP_ID);
  assert.equal(assignGroup(A, [p1], 'x'.repeat(120)).written, 1, '120 characters is allowed');
  assert.equal(assignGroup(A, [p1], 'Ok:Group_1-b').groupId, 'ok:group_1-b', 'colon allowed, lowercased');

  expectCode(() => assignGroup('', [p1], 'g'), CODES.INVALID_ACCOUNT);
  expectCode(() => assignGroup(A, [], 'g'), CODES.INVALID_POST_IDS);
  expectCode(() => assignGroup(A, [String(p1)], 'g'), CODES.INVALID_POST_IDS);
  expectCode(() => assignGroup(A, [0], 'g'), CODES.INVALID_POST_IDS);
  expectCode(() => assignGroup(A, [1.5], 'g'), CODES.INVALID_POST_IDS);
  expectCode(() => assignGroup(A, [p1], 'g', { source: 'auto' }), CODES.INVALID_OPTIONS);
  expectCode(() => assignGroup(A, [p1], 'g', { rulesVersion: -1 }), CODES.INVALID_OPTIONS);
  expectCode(() => assignGroup(A, [p1], 'g', { reason: 'r'.repeat(501) }), CODES.INVALID_OPTIONS);
  expectCode(() => assignSolo(A, 'nope'), CODES.INVALID_POST_IDS);
  expectCode(() => undoOverrides(A, []), CODES.INVALID_POST_IDS);
  expectCode(() => listLiveOverrides(null), CODES.INVALID_ACCOUNT);
});

test('lock: per-account key, and concurrent regroups under it resolve strictly in order', async () => {
  assert.equal(LOCK_POST_GROUPS(A), `post-groups:${A}`);
  assert.notEqual(LOCK_POST_GROUPS(A), LOCK_POST_GROUPS(B));
  assert.notEqual(LOCK_POST_GROUPS(A), LOCK_ATTRIBUTION(A));

  const db = freshDb();
  const p1 = addPost(db);
  const events = [];
  const task = (label, group) => withLock(LOCK_POST_GROUPS(A), async () => {
    const seen = (listLiveOverrides(A)[0] || {}).groupId || null;
    events.push(`${label}:start:${seen}`);
    await new Promise((r) => setTimeout(r, 15)); // yield mid-critical-section
    assignGroup(A, [p1], group);
    events.push(`${label}:end`);
  });
  await Promise.all([task('first', 'g-first'), task('second', 'g-second')]);
  assert.deepEqual(events, ['first:start:null', 'first:end', 'second:start:g-first', 'second:end'],
    'the second regroup observed the first one\'s committed result — no interleave');
  assert.equal(listLiveOverrides(A)[0].groupId, 'g-second');
});

test('no SQLite: writes and reads return null (house convention)', () => {
  freshDb();
  closeDatabase();
  assert.equal(assignGroup(A, [1], 'g'), null);
  assert.equal(assignSolo(A, 1), null);
  assert.equal(undoOverrides(A, [1]), null);
  assert.equal(reviveOverrides(A, [1], NOW), null);
  assert.equal(listLiveOverrides(A), null);
});

// ── IDENTITY ────────────────────────────────────────────────────────────────

test('FK cascade: hard-deleting a post (and purging an account) removes its override', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db);
  const pb = addPost(db, { accountId: B });
  assignGroup(A, [p1, p2], 'g');
  assignSolo(B, pb);

  db.prepare('DELETE FROM posts WHERE id = ?').run(p2);
  assert.deepEqual(rawRows(db).map((r) => r.post_id), [p1, pb]);

  // The real destructive path (Settings → remove artist).
  const res = purgeAccountData({ accountId: A });
  assert.equal(res.ok, true);
  assert.deepEqual(rawRows(db).map((r) => r.post_id), [pb], 'A overrides gone, B untouched');

  // posts.id has no AUTOINCREMENT: a new post can reuse a freed rowid. The
  // cascade guarantees it never inherits a stale override.
  const reused = addPost(db, { accountId: A });
  assert.equal(listLiveOverrides(A).some((o) => o.postId === reused), false);
});

test('re-ingest survival: plain upsert keeps posts.id, override still resolves', () => {
  const db = freshDb();
  const post = { id: 'ig-3141', caption: 'Sheet music, live take', date: '2026-08-25T12:00:00.000Z', type: 'reel' };
  const first = upsertPost({ accountId: A, platformKey: 'instagram', post });
  assignGroup(A, [first.id], 'mg-sheet-music');

  const second = upsertPost({ accountId: A, platformKey: 'instagram', post: { ...post, caption: 'Sheet music (live take) edited' } });
  assert.equal(second.id, first.id, 'UPSERT on the external-id triple keeps the row');
  const [override] = listLiveOverrides(A);
  const row = db.prepare('SELECT id, caption FROM posts WHERE id = ?').get(override.postId);
  assert.equal(row.caption, 'Sheet music (live take) edited');
  assert.equal(override.groupId, 'mg-sheet-music');
});

test('re-ingest survival: Facebook synthetic→real id flip changes external_post_id, not posts.id', () => {
  const db = freshDb();
  const base = { caption: 'Elias Thorne III sheet music session tonight', date: '2026-08-25T12:00:00.000Z' };
  const synthetic = upsertPost({ accountId: A, platformKey: 'facebook', post: { ...base, id: 'fb_0123456789abcdef' } });
  assignGroup(A, [synthetic.id], 'mg-sheet-music');

  const real = upsertPost({ accountId: A, platformKey: 'facebook', post: { ...base, id: 'pfbid0RealPermalinkId' } });
  assert.equal(real.merged, true, 'went through the id-flip merge path');
  assert.equal(real.id, synthetic.id, 'same row survives');
  const row = db.prepare('SELECT external_post_id FROM posts WHERE id = ?').get(synthetic.id);
  assert.equal(row.external_post_id, 'pfbid0RealPermalinkId', 'the external-id triple CHANGED — a triple key would have orphaned the override');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts').get().n, 1);
  assert.deepEqual(listLiveOverrides(A).map((o) => [o.postId, o.groupId]), [[synthetic.id, 'mg-sheet-music']]);
});

test('soft-deleted post: override stays live but new assigns are refused; a revive re-attaches it', () => {
  const db = freshDb();
  const base = { caption: 'Elias Thorne III sheet music session tonight', date: '2026-08-25T12:00:00.000Z', id: 'pfbid0RealPermalinkId' };
  const first = upsertPost({ accountId: A, platformKey: 'facebook', post: base });
  assignGroup(A, [first.id], 'mg-sheet-music');

  db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run(NOW, first.id);
  assert.equal(listLiveOverrides(A).length, 1, 'soft delete does not touch the override (read model must hide it)');
  expectCode(() => assignGroup(A, [first.id], 'other'), CODES.POST_DELETED);
  expectCode(() => undoOverrides(A, 'x'), CODES.INVALID_POST_IDS);
  const ud = undoOverrides(A, [first.id]);
  assert.deepEqual(ud, { ok: true, undone: 1, undoneAt: ud.undoneAt }, 'undo is still allowed on a deleted post');
  // Re-live it for the revive leg.
  db.prepare('UPDATE post_group_overrides SET undone_at = NULL WHERE post_id = ?').run(first.id);

  const revived = upsertPost({ accountId: A, platformKey: 'facebook', post: base });
  assert.equal(revived.id, first.id, 'the soft-deleted twin is revived in place');
  assert.equal(db.prepare('SELECT deleted_at FROM posts WHERE id = ?').get(first.id).deleted_at, null);
  assert.deepEqual(listLiveOverrides(A).map((o) => o.postId), [first.id]);
});

// ── SYNC SAFETY ─────────────────────────────────────────────────────────────

test('UNPUBLISHABLE: post_group_overrides can never enter a sync envelope', () => {
  assert.deepEqual([...neverPublish.PUBLISHABLE_TABLES], ['observations']);
  assert.equal(neverPublish.isPublishable('post_group_overrides'), false);
  assert.throws(
    () => neverPublish.assertPublishable('post_group_overrides'),
    (err) => err.code === neverPublish.CODES.NOT_PERMITTED,
  );
});

// ── CHANGE GUARD (ON CONFLICT ... DO UPDATE ... WHERE) ──────────────────────
// Each OR-arm of the guard is load-bearing: dropping one makes a change to that
// field a silent no-op. These pin every arm and the identical-values no-op.

test('change guard: a reason-only re-assign writes 1 row and stores the new reason', () => {
  const db = freshDb();
  const p1 = addPost(db);
  assignGroup(A, [p1], 'mg-reason', { reason: 'first reason', source: 'manual', rulesVersion: 2 });
  const before = rawRows(db)[0];

  const res = assignGroup(A, [p1], 'mg-reason', { reason: 'corrected reason', source: 'manual', rulesVersion: 2 });
  assert.equal(res.written, 1, 'a reason-only change is a real write');
  assert.equal(res.unchanged, 0);
  const after = rawRows(db)[0];
  assert.equal(after.reason, 'corrected reason');
  assert.equal(after.group_id, before.group_id);
  assert.equal(after.source, before.source);
  assert.equal(after.rules_version, before.rules_version);
  assert.equal(after.created_at, before.created_at);
  assert.equal(listLiveOverrides(A)[0].reason, 'corrected reason');

  // Clearing the reason (string → null) is also a change.
  assert.equal(assignGroup(A, [p1], 'mg-reason', { source: 'manual', rulesVersion: 2 }).written, 1);
  assert.equal(rawRows(db)[0].reason, null);
});

test('change guard: an identical re-assign with every option set writes 0 and leaves the row byte-identical', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db);
  const opts = { reason: 'same shoot', source: 'suggestion-accepted', rulesVersion: 7 };
  assert.equal(assignGroup(A, [p1, p2], 'mg-same', opts).written, 2);
  const before = rawRows(db);

  const res = assignGroup(A, [p1, p2], 'MG-SAME', { ...opts });
  assert.deepEqual({ written: res.written, unchanged: res.unchanged }, { written: 0, unchanged: 2 },
    'case-only group id difference normalizes to the same value — still a no-op');
  assert.deepEqual(rawRows(db), before, 'updated_at and every other column untouched');

  // And each OTHER single-field change is one write per row (source, rulesVersion, group).
  assert.equal(assignGroup(A, [p1], 'mg-same', { ...opts, source: 'manual' }).written, 1);
  assert.equal(assignGroup(A, [p1], 'mg-same', { ...opts, source: 'manual', rulesVersion: 8 }).written, 1);
  assert.equal(assignGroup(A, [p1], 'mg-other', { ...opts, source: 'manual', rulesVersion: 8 }).written, 1);
  const p1Row = rawRows(db).find((r) => r.post_id === p1);
  assert.deepEqual([p1Row.group_id, p1Row.source, p1Row.rules_version], ['mg-other', 'manual', 8]);
  assert.deepEqual(rawRows(db).find((r) => r.post_id === p2), before[1], 'p2 untouched');
});

// ── RESTORE (1.9 D Content Task 8: post-groups:restore) ─────────────────────

test('revive restores exactly the rows one undo set aside, all columns but updated_at as they were', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db, { platformKey: 'tiktok' });
  const p3 = addPost(db, { platformKey: 'youtube' });
  assignGroup(A, [p1, p2], 'g-same-video', { source: 'suggestion-accepted', reason: 'same video', rulesVersion: 4 });
  assignGroup(A, [p3], 'g-other');
  const before = rawRows(db);
  const u = undoOverrides(A, [p1, p2]);
  assert.equal(u.undone, 2);
  assert.deepEqual(reviveOverrides(A, [p1, p2], u.undoneAt), { ok: true, restored: 2 });
  const after = rawRows(db);
  const strip = (r) => { const o = { ...r }; delete o.updated_at; return o; };
  assert.deepEqual(after.map(strip), before.map(strip));
  assert.deepEqual(after.find((r) => r.post_id === p3), before.find((r) => r.post_id === p3), 'another group untouched');
  assert.equal(reviveOverrides(A, [p1, p2], u.undoneAt).restored, 0, 'a second revive refuses');
  assert.equal(reviveOverrides(A, [p1], '1999-01-01T00:00:00Z').restored, 0, 'a stale stamp restores nothing');
  expectCode(() => reviveOverrides(A, [p1], 'not a time'), CODES.INVALID_OPTIONS);
  expectCode(() => reviveOverrides(A, [], u.undoneAt), CODES.INVALID_POST_IDS);
});

test('revive is account-scoped: another tenant restores nothing and writes nothing', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db);
  assignGroup(A, [p1, p2], 'g1');
  const u = undoOverrides(A, [p1, p2]);
  const snap = rawRows(db);
  const r = reviveOverrides(B, [p1, p2], u.undoneAt);
  assert.equal(r.ok, false);
  assert.equal(r.restored, 0);
  assert.equal(r.code, CODES.RESTORE_WRONG_ACCOUNT);
  assert.deepEqual(rawRows(db), snap);
});
