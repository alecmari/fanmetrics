'use strict';

// Hardening H1 — Orphan-write races (pre-fix RED tests).
//
// The vulnerability: a scrape's write-back re-checks isTombstoned() at the STORE
// entry (saveAnalyticsData line ~22 / mergePostsIntoIndex line ~94) BEFORE the
// per-key withLock queues the actual SQLite mirror. If removeAccount (tombstone +
// SQLite purge + dir delete) lands AFTER that entry check but BEFORE the mirror,
// the mirror runs for an account that is now TOMBSTONED and PURGED — and the
// mirror functions (mirrorPosts / mirrorDailySnapshot) have NO tombstone guard,
// so they re-insert an orphan SQLite row that survives the purge.
//
// In the real race the tombstone is written BEFORE the purge (removeAccount
// writes tombstones.json then mirrorPurgeAccountData, both under LOCK_ACCOUNTS),
// so a guard keyed on isTombstoned() correctly closes the window without blocking
// any legitimate (non-removed) write. These tests reproduce the CONSEQUENCE of
// the window deterministically: tombstone+purge the account (via the real
// removeAccount), then fire the mirror that an in-flight scrape would call late,
// and assert no orphan row is left behind.
//
// R1 + R2 ARE EXPECTED TO FAIL against current code (the mirrors have no guard).
// R3 is a non-regression control that MUST PASS pre- and post-fix.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  installElectronStub,
  makeTempBase,
  freshDb,
  cleanup,
} = require('./helpers/concurrency');

// One base directory for this entire file (store modules cache dataDir at load).
const BASE = makeTempBase('h1-orphan');

// Install the electron stub BEFORE any store/db module is required.
installElectronStub(BASE);

// Silence electron-log.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

// Now it is safe to require store/db modules.
const { addAccount, removeAccount, isTombstoned } = require('../electron/store/accounts-store');
const { mergePostsIntoIndex, loadPostIndex } = require('../electron/store/post-index-store');
const { mirrorPosts } = require('../electron/v2/ingest/posts-mirror');
const { mirrorDailySnapshot } = require('../electron/v2/ingest/snapshots-mirror');

// Bootstrap the database once for the file.
const db = freshDb(BASE, 'h1-orphan.sqlite');

process.on('exit', () => cleanup(BASE));

function countPosts(accountId) {
  return db.prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?').get(accountId).n;
}
function countSnapshots(accountId) {
  return db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE account_id = ?').get(accountId).n;
}

// ---------------------------------------------------------------------------
// R1 — post-index orphan: an in-flight scrape's mirrorPosts after removal
// ---------------------------------------------------------------------------
// EXPECTED: FAILS on current code (mirrorPosts inserts a posts row for a
// tombstoned+purged account → got 1, expected 0).
// ---------------------------------------------------------------------------

test('R1 — mirrorPosts must refuse to write for a tombstoned/removed account', async () => {
  const id = 'orphanPostAcct';
  await addAccount({
    id,
    name: 'Orphan Post',
    platforms: { instagram: { enabled: true, username: 'op' } },
  });

  // The user removes the account: writes tombstone, purges SQLite, deletes dir.
  await removeAccount(id);
  assert.equal(isTombstoned(id), true, 'account must be tombstoned after removal (precondition)');
  assert.equal(countPosts(id), 0, 'no posts after purge (precondition)');

  // An in-flight scrape's write-back — whose entry tombstone check ran BEFORE the
  // removal — now reaches its mirror call. This is the orphan window.
  const now = new Date().toISOString();
  mirrorPosts(id, 'instagram', [
    { id: 'orphanPost1', date: '2026-06-01', likes: 42, lastSeen: now, indexedAt: now },
  ], { contextScrapedAt: now });

  assert.equal(
    countPosts(id),
    0,
    'mirrorPosts must NOT insert a posts row for a tombstoned account (orphan SQLite row detected)',
  );
});

// ---------------------------------------------------------------------------
// R2 — daily_snapshots orphan: an in-flight scrape's mirrorDailySnapshot after removal
// ---------------------------------------------------------------------------
// EXPECTED: FAILS on current code (mirrorDailySnapshot inserts a daily_snapshots
// row for a tombstoned+purged account).
// ---------------------------------------------------------------------------

test('R2 — mirrorDailySnapshot must refuse to write for a tombstoned/removed account', async () => {
  const id = 'orphanSnapAcct';
  await addAccount({
    id,
    name: 'Orphan Snap',
    platforms: { instagram: { enabled: true, username: 'os' } },
  });

  await removeAccount(id);
  assert.equal(isTombstoned(id), true, 'account must be tombstoned after removal (precondition)');
  assert.equal(countSnapshots(id), 0, 'no snapshots after purge (precondition)');

  // Late snapshot mirror from an in-flight scrape's write-back.
  mirrorDailySnapshot(id, 'instagram', {
    scraped_at: new Date().toISOString(),
    followers: 100,
    followers_source: 'graph',
    recent_posts: [],
  });

  assert.equal(
    countSnapshots(id),
    0,
    'mirrorDailySnapshot must NOT insert a daily_snapshots row for a tombstoned account (orphan SQLite row detected)',
  );
});

// ---------------------------------------------------------------------------
// R3 — Non-regression control: concurrent merges for disjoint accounts (MUST PASS)
// ---------------------------------------------------------------------------
// Two live accounts' merges run concurrently with no removals. Both must persist
// — confirms the per-account lock + the new guard do NOT over-serialize or block
// legitimate writes. Must pass pre- and post-fix.
// ---------------------------------------------------------------------------

test('R3 (control) — concurrent merges for disjoint live accounts both persist', async () => {
  await addAccount({
    id: 'acctC',
    name: 'Artist C',
    platforms: { instagram: { enabled: true, username: 'artist_c' } },
  });
  await addAccount({
    id: 'acctD',
    name: 'Artist D',
    platforms: { instagram: { enabled: true, username: 'artist_d' } },
  });

  // Pass contextScrapedAt (as saveAnalyticsData does) so the SQLite mirror has a
  // stable capturedAt and actually writes — this is what the guard must NOT block.
  const ctx = new Date().toISOString();
  const [resC, resD] = await Promise.all([
    mergePostsIntoIndex('acctC', 'instagram', [
      { id: 'cPost1', caption: 'from C', date: '2026-06-01', likes: 5 },
      { id: 'cPost2', caption: 'from C again', date: '2026-06-02', likes: 3 },
    ], { contextScrapedAt: ctx }),
    mergePostsIntoIndex('acctD', 'instagram', [
      { id: 'dPost1', caption: 'from D', date: '2026-06-01', likes: 7 },
    ], { contextScrapedAt: ctx }),
  ]);

  const { posts: postsC } = await loadPostIndex('acctC');
  const { posts: postsD } = await loadPostIndex('acctD');
  const cKeys = Object.keys(postsC).filter(k => k !== '_formatVersion');
  const dKeys = Object.keys(postsD).filter(k => k !== '_formatVersion');

  assert.equal(cKeys.length, 2, 'acctC must have 2 posts in its index');
  assert.equal(dKeys.length, 1, 'acctD must have 1 post in its index');
  assert.equal(resC.added, 2, 'acctC merge must report 2 added');
  assert.equal(resD.added, 1, 'acctD merge must report 1 added');
  // The live (non-tombstoned) accounts' rows must be mirrored to SQLite.
  assert.equal(countPosts('acctC'), 2, 'acctC posts must be mirrored to SQLite (guard must not block live writes)');
  assert.equal(countPosts('acctD'), 1, 'acctD posts must be mirrored to SQLite (guard must not block live writes)');
});
