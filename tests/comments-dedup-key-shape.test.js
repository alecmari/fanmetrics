'use strict';

// ST-14 / ST-15 (1.0.2 register, Tier-1 corruption stoppers, interacting pair)
// — electron/v2/write-models/comments.js + migration 049.
//
// ST-15: the comments UNIQUE constraint (platform_key, external_comment_id,
// external_post_id) carried NO account scope. Two different accounts whose
// comments collided on that 3-column key would silently UPDATE each other's
// row through the upsert's ON CONFLICT path — the second account's capture
// reports "skipped" and never gets a row of its own. Migration 049 adds
// account_id to the UNIQUE constraint (SQLite requires a table rebuild for
// that — verified against a replay of every migration file); the write model
// adds account_id to the ON CONFLICT target and to the pre-upsert existence
// check to match.
//
// ST-14: external_post_id (the key's post-reference component) used to flip
// identity depending on whether the post had resolved yet at capture time —
// the resolved post rowid when resolvePostId succeeded, else the raw scraper
// post identifier. The SAME comment, captured once before its post resolves
// and again after, minted two different keys and landed as two rows instead
// of one — and post_id was absent from the upsert's DO UPDATE list, so a
// later resolution couldn't even backfill the existing row. Fixed with two
// changes that together need no schema/data migration (verified against a
// read-only copy of the live DB: every existing row already sits on the
// "resolved" side of the key): (1) post_id is now in the DO UPDATE list
// (COALESCE — advances from NULL to resolved, never regresses), and (2) a
// self-heal UPDATE runs immediately before the upsert whenever a capture
// resolves postId for a comment a prior capture wrote under the unresolved
// key — it migrates that row's identity onto the resolved key in place, so
// the following ON CONFLICT lands on the migrated row instead of minting a
// duplicate.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-dedup-key-shape-'));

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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { upsertComments } = require('../electron/v2/write-models/comments');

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

// ─────────────────────────────────────────────────────────────────────────────
// Migration 049 schema shape
// ─────────────────────────────────────────────────────────────────────────────

test('migration 049: comments UNIQUE constraint includes account_id', () => {
  freshDb();
  const row = getDb().prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='comments'"
  ).get();
  assert.match(row.sql, /UNIQUE\s*\(\s*account_id\s*,\s*platform_key\s*,\s*external_comment_id\s*,\s*external_post_id\s*\)/);
});

test('migration 049: likes/replies columns (added by 038) survive the rebuild', () => {
  freshDb();
  const cols = getDb().prepare("PRAGMA table_info(comments)").all().map((c) => c.name);
  assert.ok(cols.includes('likes'), 'likes column must survive the 049 rebuild');
  assert.ok(cols.includes('replies'), 'replies column must survive the 049 rebuild');
});

test('migration 049: idx_comments_post_ext_id (026, silently dropped by 037\'s rebuild) is restored after full replay', () => {
  freshDb();
  const indexes = getDb().prepare("PRAGMA index_list(comments)").all().map((i) => i.name);
  assert.ok(
    indexes.includes('idx_comments_post_ext_id'),
    'idx_comments_post_ext_id must exist on comments after a full migration replay — post-detail\'s comment load joins/dedups on (post_id, external_comment_id) and falls back to a temp B-TREE without it'
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// ST-15: account scoping
// ─────────────────────────────────────────────────────────────────────────────

test('ST-15: two accounts with colliding (platform_key, external_comment_id, external_post_id) each get their own row', () => {
  freshDb();
  upsertAccount({ id: 'acc-st15-a', name: 'Account A' });
  upsertAccount({ id: 'acc-st15-b', name: 'Account B' });

  const capturedAt = '2026-01-01T00:00:00.000Z';
  const payloadFor = (accountId, text) => ({
    accountId,
    platformKey: 'instagram',
    basePlatform: 'instagram',
    capturedAt,
    // Same shortcode AND same comment id across both accounts — the exact
    // shape that used to collide under the old unscoped 3-column key.
    comments: [
      { shortcode: 'shared-post', id: 'shared-post', comments: [{ id: 'shared-comment', user: 'u', text }] },
    ],
    resolvePostId: () => null,
  });

  const resultA = upsertComments(payloadFor('acc-st15-a', 'from account A'));
  const resultB = upsertComments(payloadFor('acc-st15-b', 'from account B'));

  assert.equal(resultA.inserted, 1, 'account A must get a fresh row');
  assert.equal(resultB.inserted, 1, 'account B must ALSO get a fresh row, not a silent update of A\'s row');
  assert.equal(resultB.skipped, 0, 'account B\'s capture must not be told "skipped" for a row it never wrote');

  const rows = getDb().prepare(
    'SELECT account_id, text FROM comments WHERE platform_key = ? AND external_comment_id = ? ORDER BY account_id'
  ).all('instagram', 'shared-comment');
  assert.equal(rows.length, 2, 'both accounts must have their own row');
  assert.deepEqual(rows.map((r) => r.account_id).sort(), ['acc-st15-a', 'acc-st15-b']);
  const byAccount = Object.fromEntries(rows.map((r) => [r.account_id, r.text]));
  assert.equal(byAccount['acc-st15-a'], 'from account A');
  assert.equal(byAccount['acc-st15-b'], 'from account B', 'account B\'s own text must survive, not be clobbered by A\'s');
});

test('ST-15: a re-scrape for one account still updates only that account\'s row', () => {
  freshDb();
  upsertAccount({ id: 'acc-st15-c', name: 'Account C' });
  upsertAccount({ id: 'acc-st15-d', name: 'Account D' });

  const payloadFor = (accountId, capturedAt, likes) => ({
    accountId,
    platformKey: 'facebook',
    basePlatform: 'facebook',
    capturedAt,
    comments: [
      { shortcode: 'p1', id: 'p1', comments: [{ id: 'c1', user: 'u', text: 'hi', likes }] },
    ],
    resolvePostId: () => null,
  });

  upsertComments(payloadFor('acc-st15-c', '2026-01-01T00:00:00.000Z', 1));
  upsertComments(payloadFor('acc-st15-d', '2026-01-01T00:00:00.000Z', 2));
  upsertComments(payloadFor('acc-st15-c', '2026-01-02T00:00:00.000Z', 99));

  const rows = getDb().prepare(
    'SELECT account_id, likes FROM comments WHERE platform_key = ? AND external_comment_id = ? ORDER BY account_id'
  ).all('facebook', 'c1');
  assert.equal(rows.length, 2, 'still exactly one row per account');
  const byAccount = Object.fromEntries(rows.map((r) => [r.account_id, r.likes]));
  assert.equal(byAccount['acc-st15-c'], 99, 'account C\'s re-scrape must update its own row');
  assert.equal(byAccount['acc-st15-d'], 2, 'account D\'s row must be untouched by C\'s re-scrape');
});

// ─────────────────────────────────────────────────────────────────────────────
// ST-14: stable dedup key across the unresolved -> resolved transition
// ─────────────────────────────────────────────────────────────────────────────

test('ST-14: a comment captured before its post resolves, then again after, collapses to ONE row (self-heal)', () => {
  freshDb();
  upsertAccount({ id: 'acc-st14-a', name: 'Cold Start' });

  // Capture 1: the post has not been written to SQLite yet (cold-start
  // ordering) — resolvePostId returns null, so the row lands keyed under the
  // raw externalPostId ('post-xyz').
  const r1 = upsertComments({
    accountId: 'acc-st14-a', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: '2026-01-01T00:00:00.000Z',
    comments: [
      { shortcode: 'post-xyz', id: 'post-xyz', comments: [{ id: 'cmt-1', user: 'u', text: 'first capture, post unresolved', likes: 5 }] },
    ],
    resolvePostId: () => null,
  });
  assert.equal(r1.inserted, 1);

  const afterFirst = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-st14-a');
  assert.equal(afterFirst.length, 1);
  assert.equal(afterFirst[0].external_post_id, 'post-xyz', 'unresolved capture keys on the raw post identifier');
  assert.equal(afterFirst[0].post_id, null);

  // Now the post gets written to SQLite (as would happen once the posts
  // write-model runs for it).
  const { id: postSqliteId } = upsertPost({
    accountId: 'acc-st14-a', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'post-xyz' }, indexedAt: '2026-01-02T00:00:00.000Z',
  });

  // Capture 2: the SAME comment, now that its post resolves.
  const r2 = upsertComments({
    accountId: 'acc-st14-a', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: '2026-01-03T00:00:00.000Z',
    comments: [
      { shortcode: 'post-xyz', id: 'post-xyz', comments: [{ id: 'cmt-1', user: 'u', text: 'second capture, post now resolved', likes: 12 }] },
    ],
    resolvePostId: (extId) => {
      const row = getDb().prepare('SELECT id FROM posts WHERE external_post_id = ?').get(extId);
      return row ? row.id : null;
    },
  });

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-st14-a');
  assert.equal(rows.length, 1, 'must still be exactly ONE row for this comment — no duplicate under the resolved key');
  assert.equal(rows[0].post_id, postSqliteId, 'post_id must be backfilled onto the migrated row');
  assert.equal(rows[0].external_post_id, String(postSqliteId), 'the row\'s key must now reflect the resolved identity');
  assert.equal(rows[0].text, 'second capture, post now resolved', 'keep-newest text refresh must still apply post-migration');
  assert.equal(rows[0].likes, 12, 'likes must refresh to the newer capture');
  // r2 must report this as a conflict (skipped), not a fresh insert — the
  // self-heal + ON CONFLICT path, not an accidental second row.
  assert.equal(r2.inserted, 0);
  assert.equal(r2.skipped, 1);
});

test('ST-14: post_id backfills onto an existing row even with NO text/likes change (COALESCE in DO UPDATE)', () => {
  freshDb();
  upsertAccount({ id: 'acc-st14-b', name: 'Backfill Only' });

  upsertComments({
    accountId: 'acc-st14-b', platformKey: 'youtube', basePlatform: 'youtube',
    capturedAt: '2026-02-01T00:00:00.000Z',
    comments: [
      { shortcode: 'vid-1', id: 'vid-1', comments: [{ id: 'cmt-yt-1', user: 'u', text: 'stable text' }] },
    ],
    resolvePostId: () => null,
  });

  const { id: postSqliteId } = upsertPost({
    accountId: 'acc-st14-b', platformKey: 'youtube', basePlatform: 'youtube',
    post: { id: 'vid-1' }, indexedAt: '2026-02-02T00:00:00.000Z',
  });

  upsertComments({
    accountId: 'acc-st14-b', platformKey: 'youtube', basePlatform: 'youtube',
    capturedAt: '2026-02-02T00:00:00.000Z',
    comments: [
      { shortcode: 'vid-1', id: 'vid-1', comments: [{ id: 'cmt-yt-1', user: 'u', text: 'stable text' }] },
    ],
    resolvePostId: (extId) => {
      const row = getDb().prepare('SELECT id FROM posts WHERE external_post_id = ?').get(extId);
      return row ? row.id : null;
    },
  });

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-st14-b');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].post_id, postSqliteId, 'post_id must backfill via COALESCE(excluded.post_id, post_id) even when nothing else changed');
});

test('ST-14: re-running the same resolved capture twice is idempotent (self-heal never fires twice / never duplicates)', () => {
  freshDb();
  upsertAccount({ id: 'acc-st14-c', name: 'Idempotent Resolve' });

  upsertComments({
    accountId: 'acc-st14-c', platformKey: 'tiktok', basePlatform: 'tiktok',
    capturedAt: '2026-03-01T00:00:00.000Z',
    comments: [
      { shortcode: 'tt-1', id: 'tt-1', comments: [{ id: 'cmt-tt-1', user: 'u', text: 'unresolved capture' }] },
    ],
    resolvePostId: () => null,
  });

  upsertPost({
    accountId: 'acc-st14-c', platformKey: 'tiktok', basePlatform: 'tiktok',
    post: { id: 'tt-1' }, indexedAt: '2026-03-02T00:00:00.000Z',
  });
  const resolvePostId = (extId) => {
    const row = getDb().prepare('SELECT id FROM posts WHERE external_post_id = ?').get(extId);
    return row ? row.id : null;
  };

  const payload = {
    accountId: 'acc-st14-c', platformKey: 'tiktok', basePlatform: 'tiktok',
    capturedAt: '2026-03-03T00:00:00.000Z',
    comments: [
      { shortcode: 'tt-1', id: 'tt-1', comments: [{ id: 'cmt-tt-1', user: 'u', text: 'resolved capture' }] },
    ],
    resolvePostId,
  };
  upsertComments(payload);
  upsertComments(payload); // exact rerun after resolution — must stay a no-op self-heal + conflict

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ?').all('acc-st14-c');
  assert.equal(rows.length, 1, 'still exactly one row after two resolved-state runs');
});

test('ST-14: different posts sharing a comment id still each keep their own row after both resolve', () => {
  freshDb();
  upsertAccount({ id: 'acc-st14-d', name: 'Shared Comment Id' });

  upsertComments({
    accountId: 'acc-st14-d', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: '2026-04-01T00:00:00.000Z',
    comments: [
      { shortcode: 'postA', id: 'postA', comments: [{ id: 'shared-id', user: 'eve', text: 'on post A' }] },
      { shortcode: 'postB', id: 'postB', comments: [{ id: 'shared-id', user: 'frank', text: 'on post B' }] },
    ],
    resolvePostId: () => null,
  });

  upsertPost({ accountId: 'acc-st14-d', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'postA' }, indexedAt: '2026-04-02T00:00:00.000Z' });
  upsertPost({ accountId: 'acc-st14-d', platformKey: 'instagram', basePlatform: 'instagram', post: { id: 'postB' }, indexedAt: '2026-04-02T00:00:00.000Z' });
  const resolvePostId = (extId) => {
    const row = getDb().prepare('SELECT id FROM posts WHERE external_post_id = ?').get(extId);
    return row ? row.id : null;
  };

  upsertComments({
    accountId: 'acc-st14-d', platformKey: 'instagram', basePlatform: 'instagram',
    capturedAt: '2026-04-03T00:00:00.000Z',
    comments: [
      { shortcode: 'postA', id: 'postA', comments: [{ id: 'shared-id', user: 'eve', text: 'on post A, resolved' }] },
      { shortcode: 'postB', id: 'postB', comments: [{ id: 'shared-id', user: 'frank', text: 'on post B, resolved' }] },
    ],
    resolvePostId,
  });

  const rows = getDb().prepare('SELECT * FROM comments WHERE account_id = ? ORDER BY external_post_id').all('acc-st14-d');
  assert.equal(rows.length, 2, 'both post-scoped rows must survive the resolution transition independently');
  const texts = rows.map((r) => r.text).sort();
  assert.deepEqual(texts, ['on post A, resolved', 'on post B, resolved']);
});
