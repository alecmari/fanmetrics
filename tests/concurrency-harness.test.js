'use strict';

// Smoke test for tests/helpers/concurrency.js.
//
// Two goals:
//   1. Positive control — prove that deferred() + flushMicrotasks() can
//      deterministically order two concurrent async operations (the core
//      interleaving primitive used by all subsequent hardening tests).
//   2. Real store concurrency smoke — prove that two concurrent
//      mergePostsIntoIndex() calls for the SAME account with DISJOINT post-id
//      sets both land in the index (LOCK_POST_INDEX serializes them; no
//      entries are lost). This is a positive control: it should PASS on the
//      current code and documents that the per-account lock works.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Pull in the harness FIRST. installElectronStub must run before any store
// module is required (paths.js reads app.getPath at load time).
const {
  installElectronStub,
  makeTempBase,
  freshDb,
  deferred,
  flushMicrotasks,
  cleanup,
} = require('./helpers/concurrency');

// One baseDir for the whole file. The store caches dataDir at load time, so
// we keep a single baseDir here and use per-test db files to isolate data.
const base = makeTempBase('conc-smoke');
installElectronStub(base);

// Register cleanup on exit so the temp tree is always removed.
process.on('exit', () => cleanup(base));

// ---------------------------------------------------------------------------
// Test 1 — deferred gate ordering
// ---------------------------------------------------------------------------

test('deferred() + flushMicrotasks() deterministically orders two async ops', async () => {
  const gate = deferred();
  const log = [];

  // Op A: parks at the gate, then records 'A-done'.
  const opA = (async () => {
    await gate.promise;     // suspended until gate is released
    log.push('A-done');
  })();

  // Op B: records 'B-tick' synchronously (from its own async entry point),
  // then completes. No gate; it runs to completion on the first flush.
  const opB = (async () => {
    log.push('B-tick');
  })();

  // Give both ops a chance to run to their first suspension point.
  await flushMicrotasks(4);

  // Op B has finished because it had no gate. Op A is still parked.
  assert.deepEqual(log, ['B-tick'],
    'B should complete before A while A is parked at the gate');

  // Release A's gate and let it finish.
  gate.resolve();
  await opA;
  await opB;

  assert.deepEqual(log, ['B-tick', 'A-done'],
    'A-done should appear after B-tick once the gate is released');
});

// ---------------------------------------------------------------------------
// Test 2 — real store concurrency: concurrent mergePostsIntoIndex calls
// ---------------------------------------------------------------------------

test('concurrent mergePostsIntoIndex calls for same account preserve all posts', async () => {
  // Bootstrap a fresh db for this test. post-index-store writes to disk via
  // atomicWriteSync; the db is needed because mergePostsIntoIndex also calls
  // mirrorPosts which calls getDbSafe() (returns null gracefully when no db).
  freshDb(base, 'conc-smoke-store.sqlite');

  // Require the store AFTER the electron stub and db are in place.
  const { mergePostsIntoIndex, loadPostIndex } = require('../electron/store/post-index-store');

  const accountId = 'conc-smoke-acc-' + Date.now();

  // Two disjoint sets of posts — no overlapping IDs.
  const postsA = [
    { id: 'post-A-1', title: 'Alpha 1', date: '2026-01-01' },
    { id: 'post-A-2', title: 'Alpha 2', date: '2026-01-02' },
  ];
  const postsB = [
    { id: 'post-B-1', title: 'Beta 1', date: '2026-01-03' },
    { id: 'post-B-2', title: 'Beta 2', date: '2026-01-04' },
  ];

  // Fire both merges concurrently. LOCK_POST_INDEX(accountId) serializes the
  // actual file reads/writes so neither call clobbers the other.
  const [rA, rB] = await Promise.all([
    mergePostsIntoIndex(accountId, 'instagram', postsA),
    mergePostsIntoIndex(accountId, 'instagram', postsB),
  ]);

  // Both calls should succeed and report the posts they processed.
  assert.ok(typeof rA.added === 'number', 'merge A should return an added count');
  assert.ok(typeof rB.added === 'number', 'merge B should return an added count');
  assert.ok(rA.added + rB.added >= postsA.length + postsB.length,
    `combined adds (${rA.added + rB.added}) should account for all ${postsA.length + postsB.length} posts`);

  // Load the final state and assert both sets are present.
  const { posts } = await loadPostIndex(accountId);
  const keys = Object.keys(posts).filter(k => k !== '_formatVersion');

  // Every post from both sets must appear in the index.
  for (const p of [...postsA, ...postsB]) {
    const found = keys.some(k => k.includes(p.id));
    assert.ok(found, `post ${p.id} should be present in index after concurrent merges`);
  }

  assert.ok(keys.length >= postsA.length + postsB.length,
    `index should contain at least ${postsA.length + postsB.length} entries, got ${keys.length}`);
});
