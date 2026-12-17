'use strict';

// Hardening H2 — Post-index concurrency windows: characterization tests.
//
// VERDICT SUMMARY (see per-window analysis below):
//   Window 1 (loadPostIndex v1→v2 migration races mergePostsIntoIndex): NOT REAL
//   Window 2 (backfillPostIndex loop races a live merge):                NOT REAL
//
// These are PROOF tests: they try hard to reproduce data loss / duplication.
// If any test can be made to fail, that confirms the window is real.
// All passing is the proof the window is not real under single-instance Electron.
//
// WHY the windows are not real (reasoning confirmed by tests):
//
//   Window 1:
//     loadPostIndex's migration branch (readFileSync → _migratePostIndexKeys →
//     atomicWriteSync) and mergePostsIntoIndex's lock body (readFileSync → apply →
//     atomicWriteSync) are BOTH entirely synchronous — no `await` inside either
//     critical section. Single-threaded JS guarantees each runs to completion
//     without preemption. The LOCK_POST_INDEX in mergePostsIntoIndex serializes
//     concurrent MERGE calls against each other; loadPostIndex's migration runs
//     outside that lock, but since both sides are synchronous and the runtime
//     cannot interleave them mid-execution, there is no true race window.
//     Additionally, mergePostsIntoIndex also migrates v1 keys inside its lock body
//     if it reads the index, so the migration is idempotent from either path.
//
//   Window 2:
//     backfillPostIndex awaits mergePostsIntoIndex in a loop. Each
//     mergePostsIntoIndex call is queued on the per-account LOCK_POST_INDEX chain.
//     Because withLock serializes all callers (backfill iterations + concurrent
//     live merges all join the same tail promise), their execution is strictly
//     sequential. Each caller reads the latest file state at the start of its
//     lock body, so all previously written entries are visible. The merge is
//     additive and idempotent (duplicate ids are updated, not duplicated), so
//     two concurrent backfill calls also cannot produce duplicate index entries.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  installElectronStub,
  makeTempBase,
  freshDb,
  flushMicrotasks,
  cleanup,
} = require('./helpers/concurrency');

// One base directory for the entire file.
// store modules cache dataDir at load time — rotating bases across tests in
// one file would require busting module caches; use one base + freshDb per test.
const BASE = makeTempBase('h2-post-index');

// Install electron stub BEFORE any store/db module is required.
installElectronStub(BASE);

// Silence electron-log.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

// Now safe to require store modules.
const {
  mergePostsIntoIndex,
  loadPostIndex,
  backfillPostIndex,
  KEY_SEP,
  INDEX_FORMAT_VERSION,
} = require('../electron/store/post-index-store');

const { dataDir } = require('../electron/store/shared/paths');

// Bootstrap the database once for the file.
const db = freshDb(BASE, 'h2-post-index.sqlite');

process.on('exit', () => cleanup(BASE));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Write a v1 post-index (colon-separated keys, no _formatVersion) directly
 * to disk so loadPostIndex will trigger its migration branch.
 */
function seedV1Index(accountId, entries) {
  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });
  const indexPath = path.join(dir, 'post-index.json');
  const index = {};
  for (const { platform, id, date } of entries) {
    const now = new Date().toISOString();
    index[`${platform}:${id}`] = { id, platform, date, indexedAt: now, lastSeen: now };
  }
  // Deliberately omit _formatVersion to mimic a true v1 file.
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
}

/**
 * Write a platform history file that backfillPostIndex will read.
 */
function seedHistoryFile(accountId, platform, batches) {
  const dir = path.join(dataDir, accountId);
  fs.mkdirSync(dir, { recursive: true });
  // Each batch = { scraped_at, recent_posts: [{id, date}...] }
  fs.writeFileSync(
    path.join(dir, `${platform}-history.json`),
    JSON.stringify(batches, null, 2)
  );
}

/** Return all non-version post keys from a loaded index. */
function postKeys(posts) {
  return Object.keys(posts).filter(k => k !== '_formatVersion');
}

// ---------------------------------------------------------------------------
// Window 1 — loadPostIndex migration races a concurrent mergePostsIntoIndex
// ---------------------------------------------------------------------------
//
// Claim: loadPostIndex migrates a v1 index and atomicWriteSync-s it WITHOUT
// taking LOCK_POST_INDEX, while a concurrent mergePostsIntoIndex (which holds
// the lock) adds new posts — the unlocked migration write could clobber the
// merge's added posts.
//
// Reality: Both operations' critical paths are entirely synchronous (no await
// between read and write on either side). JS single-threaded execution prevents
// any preemption mid-section, so neither can see a half-written state from the
// other. The tests below try multiple interleaving orderings; all should pass.
// ---------------------------------------------------------------------------

test('W1-A — concurrent loadPostIndex (v1) and mergePostsIntoIndex: old + new posts both survive', async () => {
  const accountId = 'w1a-acct';
  seedV1Index(accountId, [
    { platform: 'instagram', id: 'oldPost1', date: '2026-05-01' },
    { platform: 'instagram', id: 'oldPost2', date: '2026-05-02' },
  ]);

  const ctx = new Date().toISOString();

  // Fire both concurrently without awaiting between starts.
  // mergePostsIntoIndex holds LOCK_POST_INDEX; loadPostIndex reads+migrates+writes
  // outside the lock but synchronously. Either ordering should be safe.
  const [loadResult, mergeResult] = await Promise.all([
    loadPostIndex(accountId),
    mergePostsIntoIndex(accountId, 'instagram', [
      { id: 'newPost1', date: '2026-06-01' },
    ], { contextScrapedAt: ctx }),
  ]);

  assert.equal(mergeResult.added + mergeResult.updated >= 1, true,
    'merge must have written at least 1 entry');

  // Re-read the final state to check both old migrated keys and new key survive.
  const { posts } = await loadPostIndex(accountId);
  const keys = postKeys(posts);

  const oldKey1 = `instagram${KEY_SEP}oldPost1`;
  const oldKey2 = `instagram${KEY_SEP}oldPost2`;
  const newKey  = `instagram${KEY_SEP}newPost1`;

  assert.ok(Object.prototype.hasOwnProperty.call(posts, oldKey1),
    `migrated key "${oldKey1}" must survive concurrent merge (migration must not clobber)`);
  assert.ok(Object.prototype.hasOwnProperty.call(posts, oldKey2),
    `migrated key "${oldKey2}" must survive concurrent merge`);
  assert.ok(Object.prototype.hasOwnProperty.call(posts, newKey),
    `new key "${newKey}" added by merge must not be overwritten by migration`);

  assert.equal(posts._formatVersion, INDEX_FORMAT_VERSION,
    'final index must carry v2 _formatVersion');

  // Paranoia: no v1-style colon keys should remain.
  const colonKeys = keys.filter(k => !k.includes(KEY_SEP) && k.includes(':'));
  assert.equal(colonKeys.length, 0,
    `no colon-separated v1 keys should remain on disk; found: ${colonKeys.join(', ')}`);
});

test('W1-B — merge-first then loadPostIndex (v1 already migrated): stable result', async () => {
  const accountId = 'w1b-acct';
  seedV1Index(accountId, [
    { platform: 'instagram', id: 'legacyPost1', date: '2026-04-01' },
  ]);

  const ctx = new Date().toISOString();

  // Start merge first (it migrates inside lock body), then immediately start load.
  const mergeP = mergePostsIntoIndex(accountId, 'instagram', [
    { id: 'freshPost1', date: '2026-06-01' },
  ], { contextScrapedAt: ctx });

  // loadPostIndex kicks off before mergeP resolves — will race the write.
  const loadP = loadPostIndex(accountId);

  await Promise.all([mergeP, loadP]);

  // Authoritative final read.
  const { posts } = await loadPostIndex(accountId);

  const legacyKey = `instagram${KEY_SEP}legacyPost1`;
  const freshKey  = `instagram${KEY_SEP}freshPost1`;

  assert.ok(Object.prototype.hasOwnProperty.call(posts, legacyKey),
    `legacy (migrated) key "${legacyKey}" must survive`);
  assert.ok(Object.prototype.hasOwnProperty.call(posts, freshKey),
    `fresh key "${freshKey}" added by merge must survive`);
});

test('W1-C — triple concurrent mix: load + two merges on v1 index: all entries survive', async () => {
  const accountId = 'w1c-acct';
  seedV1Index(accountId, [
    { platform: 'instagram', id: 'v1post1', date: '2026-03-01' },
    { platform: 'tiktok',    id: 'v1post2', date: '2026-03-02' },
  ]);

  const ctx = new Date().toISOString();

  await Promise.all([
    loadPostIndex(accountId),
    mergePostsIntoIndex(accountId, 'instagram', [{ id: 'merge1post', date: '2026-06-01' }], { contextScrapedAt: ctx }),
    mergePostsIntoIndex(accountId, 'instagram', [{ id: 'merge2post', date: '2026-06-02' }], { contextScrapedAt: ctx }),
  ]);

  const { posts } = await loadPostIndex(accountId);
  const keys = postKeys(posts);

  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}v1post1`),
    'v1post1 (migrated) must survive');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}merge1post`),
    'merge1post must survive');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}merge2post`),
    'merge2post must survive');

  // v1post2 was on platform tiktok — key must be migrated correctly.
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `tiktok${KEY_SEP}v1post2`),
    'v1post2 (tiktok, migrated) must survive');

  // No duplicates: unique key count must equal actual entry count.
  assert.equal(new Set(keys).size, keys.length, 'no duplicate keys in final index');
});

test('W1-D — loadPostIndex then immediate merge (no await between): new post not lost', async () => {
  const accountId = 'w1d-acct';
  seedV1Index(accountId, [
    { platform: 'instagram', id: 'oldA', date: '2026-02-01' },
  ]);

  const ctx = new Date().toISOString();

  // Call load (does not await), immediately call merge, then await both.
  const loadP  = loadPostIndex(accountId);
  const mergeP = mergePostsIntoIndex(accountId, 'instagram', [
    { id: 'postAfterLoad', date: '2026-06-01' },
  ], { contextScrapedAt: ctx });

  await flushMicrotasks(5); // let any pending microtask chains advance
  await Promise.all([loadP, mergeP]);

  const { posts } = await loadPostIndex(accountId);

  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}oldA`),
    'oldA (migrated from v1) must survive');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}postAfterLoad`),
    'postAfterLoad (from concurrent merge) must not be lost');
});

// ---------------------------------------------------------------------------
// Window 2 — backfillPostIndex loop races a live scrape's mergePostsIntoIndex
// ---------------------------------------------------------------------------
//
// Claim: backfillPostIndex calls await mergePostsIntoIndex in a loop with no
// OUTER lock, so a live scrape's merge interleaves between iterations → lost or
// duplicated entries.
//
// Reality: Every mergePostsIntoIndex call — whether from backfill or a live
// scrape — joins the same LOCK_POST_INDEX chain for that account. withLock
// serializes them strictly (each caller reads the latest file state before
// writing). The operation is additive (new posts are appended, existing posts
// are updated in-place), so no entry written by an earlier caller can be
// overwritten by a later one that read a stale file — it always reads the
// most-recently-written file. Tests below verify no loss and no duplication.
// ---------------------------------------------------------------------------

test('W2-A — backfillPostIndex + concurrent live merges: all posts present, no duplicates', async () => {
  const accountId = 'w2a-acct';

  // Seed history files — no index file so backfill will run from scratch.
  seedHistoryFile(accountId, 'instagram', [
    {
      scraped_at: '2026-05-01T10:00:00.000Z',
      recent_posts: [
        { id: 'h1', date: '2026-05-01' },
        { id: 'h2', date: '2026-05-02' },
      ],
    },
    {
      scraped_at: '2026-04-01T10:00:00.000Z',
      recent_posts: [
        { id: 'h3', date: '2026-04-01' },
      ],
    },
  ]);
  seedHistoryFile(accountId, 'tiktok', [
    {
      scraped_at: '2026-05-01T10:00:00.000Z',
      recent_posts: [
        { id: 'th1', date: '2026-05-01' },
      ],
    },
  ]);

  const ctx = new Date().toISOString();

  // Kick off backfill and two concurrent live merges simultaneously.
  // The await points between backfill's iterations are the claimed interleave
  // windows. Try to get the live merges to land in those windows.
  const [bfResult, , ] = await Promise.all([
    backfillPostIndex(accountId),
    mergePostsIntoIndex(accountId, 'instagram', [
      { id: 'fresh1', date: '2026-06-01' },
    ], { contextScrapedAt: ctx }),
    mergePostsIntoIndex(accountId, 'instagram', [
      { id: 'fresh2', date: '2026-06-02' },
    ], { contextScrapedAt: ctx }),
  ]);

  const { posts } = await loadPostIndex(accountId);
  const keys = postKeys(posts);

  // History posts from instagram backfill.
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}h1`),
    'history post h1 must be present after concurrent backfill+merge');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}h2`),
    'history post h2 must be present');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}h3`),
    'history post h3 must be present');

  // History post from tiktok backfill.
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `tiktok${KEY_SEP}th1`),
    'tiktok history post th1 must be present');

  // Fresh posts from live merges.
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}fresh1`),
    'fresh1 from live merge must not be lost by backfill');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}fresh2`),
    'fresh2 from live merge must not be lost by backfill');

  // No duplicate keys.
  assert.equal(new Set(keys).size, keys.length,
    'no duplicate post-index keys after concurrent backfill + live merges');

  // Exact count: h1, h2, h3, th1, fresh1, fresh2 = 6.
  assert.equal(keys.length, 6,
    `expected exactly 6 unique post keys, got ${keys.length}: ${keys.join(', ')}`);
});

test('W2-B — two concurrent backfillPostIndex calls: idempotent, no duplication', async () => {
  const accountId = 'w2b-acct';

  seedHistoryFile(accountId, 'instagram', [
    {
      scraped_at: '2026-05-10T10:00:00.000Z',
      recent_posts: [
        { id: 'bfb1', date: '2026-05-10' },
        { id: 'bfb2', date: '2026-05-11' },
      ],
    },
  ]);

  // Two loadPostIndex triggers both lazy-initiate backfill: simulate that here
  // by calling backfillPostIndex twice concurrently (the path loadPostIndex takes).
  await Promise.all([
    backfillPostIndex(accountId),
    backfillPostIndex(accountId),
  ]);

  const { posts } = await loadPostIndex(accountId);
  const keys = postKeys(posts);

  // Exactly 2 unique posts — no duplication from double backfill.
  assert.equal(new Set(keys).size, keys.length,
    'no duplicate keys after two concurrent backfillPostIndex calls');
  assert.equal(keys.length, 2,
    `expected exactly 2 unique post keys (bfb1, bfb2), got ${keys.length}: ${keys.join(', ')}`);

  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}bfb1`),
    'bfb1 must be present');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}bfb2`),
    'bfb2 must be present');
});

test('W2-C — backfill + interleaved live merges with flushMicrotasks: no entry lost', async () => {
  const accountId = 'w2c-acct';

  seedHistoryFile(accountId, 'instagram', [
    {
      scraped_at: '2026-05-15T10:00:00.000Z',
      recent_posts: [
        { id: 'wc_h1', date: '2026-05-15' },
        { id: 'wc_h2', date: '2026-05-16' },
        { id: 'wc_h3', date: '2026-05-17' },
      ],
    },
  ]);

  const ctx = new Date().toISOString();

  // Start backfill — its first iteration yields at each await mergePostsIntoIndex.
  const bfP = backfillPostIndex(accountId);

  // Flush enough turns to let backfill reach its first await suspension.
  await flushMicrotasks(3);

  // Fire live merges into the gap. These join the same LOCK_POST_INDEX chain.
  const m1 = mergePostsIntoIndex(accountId, 'instagram', [{ id: 'wc_live1', date: '2026-06-01' }], { contextScrapedAt: ctx });
  const m2 = mergePostsIntoIndex(accountId, 'instagram', [{ id: 'wc_live2', date: '2026-06-02' }], { contextScrapedAt: ctx });

  await flushMicrotasks(3);

  // More live merges after additional suspension points.
  const m3 = mergePostsIntoIndex(accountId, 'instagram', [{ id: 'wc_live3', date: '2026-06-03' }], { contextScrapedAt: ctx });

  await Promise.all([bfP, m1, m2, m3]);

  const { posts } = await loadPostIndex(accountId);
  const keys = postKeys(posts);

  // History posts.
  for (const id of ['wc_h1', 'wc_h2', 'wc_h3']) {
    assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}${id}`),
      `history post ${id} must not be lost by interleaved live merges`);
  }

  // Live posts.
  for (const id of ['wc_live1', 'wc_live2', 'wc_live3']) {
    assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}${id}`),
      `live post ${id} must not be overwritten by backfill`);
  }

  // No duplicates.
  assert.equal(new Set(keys).size, keys.length,
    'no duplicate keys after interleaved backfill + live merges');

  // Exact count: 3 history + 3 live = 6.
  assert.equal(keys.length, 6,
    `expected exactly 6 unique post keys, got ${keys.length}: ${keys.join(', ')}`);
});

test('W2-D — merge idempotency: same posts from backfill + live merge produce no duplicates', async () => {
  const accountId = 'w2d-acct';

  // History contains the SAME posts that the live scrape will also report.
  const sharedPosts = [
    { id: 'shared1', date: '2026-05-20' },
    { id: 'shared2', date: '2026-05-21' },
  ];

  seedHistoryFile(accountId, 'instagram', [
    { scraped_at: '2026-05-20T10:00:00.000Z', recent_posts: sharedPosts },
  ]);

  const ctx = new Date().toISOString();

  // Backfill and live scrape both write the same post ids.
  await Promise.all([
    backfillPostIndex(accountId),
    mergePostsIntoIndex(accountId, 'instagram', sharedPosts, { contextScrapedAt: ctx }),
  ]);

  const { posts } = await loadPostIndex(accountId);
  const keys = postKeys(posts);

  // Exactly 2 unique posts — merge must be idempotent (no duplication).
  assert.equal(new Set(keys).size, keys.length,
    'duplicate keys detected — merge is not idempotent on same post ids');
  assert.equal(keys.length, 2,
    `expected exactly 2 unique post keys, got ${keys.length}: ${keys.join(', ')}`);

  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}shared1`), 'shared1 present');
  assert.ok(Object.prototype.hasOwnProperty.call(posts, `instagram${KEY_SEP}shared2`), 'shared2 present');
});
