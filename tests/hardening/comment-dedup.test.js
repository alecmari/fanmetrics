'use strict';

// Hardening tests for comment deduplication semantics.
// Pins DEEP-006 and DEEP-007.
//
// DEEP-006: same comment identity (external_comment_id) arriving in two
//   snapshots with DIFFERENT capturedAt values should land as ONE row
//   (keep-latest). Currently the UNIQUE(platform_key, external_comment_id,
//   captured_at) key allows a second row — data inflates without bound.
//
// DEEP-007: two genuinely different comments that happen to share the same
//   external id within one capturedAt (FB per-post counter collision, different
//   posts) should BOTH be retained. Currently the UNIQUE key drops the second
//   on the same platform+id+capturedAt even when they belong to different posts
//   — silent data-loss.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Hermetic DB setup — must happen BEFORE requiring any electron-adjacent module
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-comment-dedup-'));

// Stub `electron` so app.getPath() returns our temp dir
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Stub `electron-log` to suppress noise
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* not installed — fine */ }

// Now safe to load DB + write-models
const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../../electron/v2/write-models/accounts');
const { upsertComments } = require('../../electron/v2/write-models/comments');

// ---------------------------------------------------------------------------
// freshDb helper — gives each test its own isolated database file
// ---------------------------------------------------------------------------

let _dbCounter = 0;
function freshDb() {
  closeDatabase();
  _dbCounter++;
  return bootstrap(path.join(TEST_BASE, `db-${_dbCounter}.sqlite`));
}

// ---------------------------------------------------------------------------
// Seed helper: one account + one platform (required FK for comments)
// ---------------------------------------------------------------------------

const ACCOUNT_ID = 'acct-dedup-test';
const PLATFORM_KEY = 'facebook';
const STABLE_NOW = '2026-01-15T12:00:00.000Z';

function seedAccount() {
  upsertAccount({ id: ACCOUNT_ID, name: 'Dedup Test Artist' });
  upsertPlatform({ accountId: ACCOUNT_ID, platformKey: PLATFORM_KEY, basePlatform: 'facebook' });
}

// Count rows in comments table for our account
function countComments(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM comments WHERE account_id = ?').get(ACCOUNT_ID).n;
}

// ---------------------------------------------------------------------------
// Cleanup on exit
// ---------------------------------------------------------------------------

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ===========================================================================
// GREEN: same external_comment_id + same capturedAt inserted twice → one row,
//        second call returns inserted:0.
// ===========================================================================

test('GREEN: identical comment id + capturedAt is idempotent (second insert skipped)', () => {
  freshDb();
  seedAccount();

  const commentPayload = [
    {
      id: 'post-A',
      comments: [{ id: 'cmt-001', text: 'hello', user: 'alice', date: '2026-01-14' }],
    },
  ];

  const first = upsertComments({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    capturedAt: STABLE_NOW,
    comments: commentPayload,
    resolvePostId: () => null,
  });

  const second = upsertComments({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    capturedAt: STABLE_NOW,
    comments: commentPayload,
    resolvePostId: () => null,
  });

  const db = getDb();
  const rows = countComments(db);

  assert.equal(first.inserted, 1, 'first call should insert 1 row');
  assert.equal(second.inserted, 0, 'second call (same capturedAt) should insert 0 rows');
  assert.equal(second.skipped, 1, 'second call should report 1 skipped');
  assert.equal(rows, 1, 'exactly one row should exist in comments table');
});

// ===========================================================================
// EXECUTABLE BACKLOG: DEEP-006 — same comment id, two DIFFERENT capturedAt
//   values → should store only ONE row (keep-latest by identity), but currently
//   the UNIQUE(platform_key, external_comment_id, captured_at) key admits BOTH.
//   Fails on the assertion (rows === 2, expected 1).
// ===========================================================================

// EXECUTABLE BACKLOG: DEEP-006 — same comment identity across two snapshot timestamps should keep only one row (latest), not one per capturedAt
test('RED DEEP-006: same comment id with two different capturedAt values → only ONE row should survive', () => {
  freshDb();
  seedAccount();

  const commentPayload = [
    {
      id: 'post-B',
      comments: [{ id: 'cmt-002', text: 'world', user: 'bob', date: '2026-01-14' }],
    },
  ];

  const capturedAt1 = '2026-01-14T08:00:00.000Z';
  const capturedAt2 = '2026-01-15T08:00:00.000Z';

  upsertComments({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    capturedAt: capturedAt1,
    comments: commentPayload,
    resolvePostId: () => null,
  });

  upsertComments({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    capturedAt: capturedAt2,
    comments: commentPayload,
    resolvePostId: () => null,
  });

  const db = getDb();
  const rows = countComments(db);

  // CORRECT behavior: only the latest snapshot's row survives.
  // CURRENT behavior: two rows are inserted (one per capturedAt) — assertion fails here.
  assert.equal(rows, 1, 'DEEP-006: same comment id from two snapshots should collapse to one row');
});

// ===========================================================================
// EXECUTABLE BACKLOG: DEEP-007 — two DIFFERENT comments on two DIFFERENT posts
//   that happen to share the same external_comment_id in one capturedAt snapshot
//   (FB per-post counter collision) → BOTH should be retained, but the
//   UNIQUE(platform_key, external_comment_id, captured_at) key drops the second.
//   Fails on the assertion (rows === 1, expected 2).
// ===========================================================================

// EXECUTABLE BACKLOG: DEEP-007 — different posts with the same comment id in one capturedAt should each retain their comment row, not silently drop the duplicate
test('RED DEEP-007: two different posts with the same external comment id in one capturedAt → BOTH rows should be retained', () => {
  freshDb();
  seedAccount();

  // Two post-level wrappers, each with a comment that has the SAME id
  // (this is what the FB scraper produces when it uses per-post counters).
  const SHARED_CMT_ID = 'cmt-counter-1';
  const commentsInput = [
    {
      id: 'post-X',
      comments: [{ id: SHARED_CMT_ID, text: 'nice track', user: 'carol', date: '2026-01-14' }],
    },
    {
      id: 'post-Y',
      comments: [{ id: SHARED_CMT_ID, text: 'great vibes', user: 'dave', date: '2026-01-14' }],
    },
  ];

  const result = upsertComments({
    accountId: ACCOUNT_ID,
    platformKey: PLATFORM_KEY,
    capturedAt: STABLE_NOW,
    comments: commentsInput,
    resolvePostId: () => null,
  });

  const db = getDb();
  const rows = countComments(db);

  // CORRECT behavior: both comments survive because they belong to different posts.
  // CURRENT behavior: second insert is dropped by UNIQUE(platform_key, external_comment_id, captured_at).
  assert.equal(rows, 2, 'DEEP-007: two different posts with colliding comment id should each have their row retained');
  // Also assert that inserted count reflects both were accepted
  assert.equal(result.inserted, 2, 'DEEP-007: upsertComments should report inserted:2');
});
