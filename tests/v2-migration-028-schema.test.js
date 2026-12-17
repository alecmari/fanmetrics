'use strict';

// Migration 028 schema test — post_release_links (Attribution table).
//
// Asserts the upgrade path (table + indexes materialize), the FK delete behavior
// (post CASCADE, release SET NULL), and idempotency under UNIQUE(post_id,
// release_id) via ON CONFLICT — the property Attribution's write-model relies on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-028-'));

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

const A = 'aaaaaaaa-0000-0000-0000-00000000prl1';
const R = 'rrrrrrrr-0000-0000-0000-00000000prl1';
const NOW = '2026-06-01T00:00:00Z';
let _n = 0;
let _pid = 0;

function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `prl-${++_n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single','2026-03-01',?, '{}', ?, ?)`).run(R, A, 'Song', `title:${R}`, NOW, NOW);
  return db;
}

function addPost(db) {
  _pid++;
  db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(A, 'instagram', 'instagram', `ext-${_pid}`, `ck-${_pid}`, 'caption #tag', NOW, NOW);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

function link(db, postId, releaseId) {
  db.prepare(`INSERT INTO post_release_links
      (account_id, post_id, release_id, marker, match_type, confidence, linked_at, payload_json)
    VALUES (?,?,?,?,?,?,?, '{}')
    ON CONFLICT (post_id, release_id) DO NOTHING`)
    .run(A, postId, releaseId, '#tag', 'exact', 1.0, NOW);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('028: table + indexes exist after bootstrap', () => {
  freshDb();
  const db = getDb();
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='post_release_links'").get(),
    'post_release_links table present',
  );
  for (const idx of ['idx_post_release_links_account', 'idx_post_release_links_release', 'idx_post_release_links_post']) {
    assert.ok(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(idx),
      `${idx} present`,
    );
  }
});

test('028: idempotent insert under UNIQUE(post_id, release_id)', () => {
  const db = freshDb();
  const p = addPost(db);
  link(db, p, R);
  link(db, p, R); // ON CONFLICT DO NOTHING — must not create a second row
  const n = db.prepare('SELECT COUNT(*) c FROM post_release_links WHERE post_id=? AND release_id=?').get(p, R).c;
  assert.equal(n, 1, 're-linking the same (post,release) is a no-op');
});

test('028: a post may link to multiple releases', () => {
  const db = freshDb();
  const R2 = 'rrrrrrrr-0000-0000-0000-00000000prl2';
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single','2026-04-01',?, '{}', ?, ?)`).run(R2, A, 'Song2', `title:${R2}`, NOW, NOW);
  const p = addPost(db);
  link(db, p, R);
  link(db, p, R2);
  const n = db.prepare('SELECT COUNT(*) c FROM post_release_links WHERE post_id=?').get(p).c;
  assert.equal(n, 2, 'one post can promote two releases');
});

test('028: FK — deleting a post CASCADEs its links away', () => {
  const db = freshDb();
  const p = addPost(db);
  link(db, p, R);
  db.prepare('DELETE FROM posts WHERE id=?').run(p);
  const n = db.prepare('SELECT COUNT(*) c FROM post_release_links WHERE post_id=?').get(p).c;
  assert.equal(n, 0, 'links cascade-deleted with the post');
});

test('028: FK — deleting a release SET NULLs the link release_id (audit row survives)', () => {
  const db = freshDb();
  const p = addPost(db);
  link(db, p, R);
  db.prepare('DELETE FROM releases WHERE id=?').run(R);
  const row = db.prepare('SELECT release_id FROM post_release_links WHERE post_id=?').get(p);
  assert.ok(row, 'the link row is retained for audit');
  assert.equal(row.release_id, null, 'release_id nulled, not cascaded');
});
