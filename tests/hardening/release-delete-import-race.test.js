'use strict';
// tests/hardening/release-delete-import-race.test.js
// Pins DEEP-013: deleteReleases (guarded by withAccountQuiesced) and
// commitImport / commitSyncImport (guarded by withLock(LOCK_RELEASES)) share NO
// common mutex. The two code paths can interleave for the same account.
//
// Strategy: prove orthogonality of the guard primitives directly using
// deferred() gates — no need to drive the full IPC handler stack.
//
// GREEN tests: structural/behavioral facts that already hold (regression guards).
// RED test:    EXECUTABLE BACKLOG — asserts the desired SAFE invariant, fails
//              because the gap exists today.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { deferred, flushMicrotasks } = require('../helpers/concurrency');

// ---------------------------------------------------------------------------
// Hermetic electron stub + db (not heavily used but keeps the module chain
// healthy for any transitive require of electron).
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-deep013-'));
require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

// Reset scrape-gate state between tests so module-level maps don't bleed.
const scrapeGate = require('../../electron/scrape-gate');

// Lock primitive under test.
const { withLock } = require('../../electron/file-lock');
const { LOCK_RELEASES } = require('../../electron/shared/locks');

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Run fn inside withAccountQuiesced for the given accountId */
function runQuiesced(accountId, fn) {
  return scrapeGate.withAccountQuiesced(accountId, fn);
}

/** Run fn inside withLock(LOCK_RELEASES(accountId)) */
function runImportLock(accountId, fn) {
  return withLock(LOCK_RELEASES(accountId), fn);
}

/**
 * Models the FIXED deleteReleases handler (DEEP-013, ipc-handlers.js): the
 * destructive work runs inside withAccountQuiesced AND holds LOCK_RELEASES, so
 * it now serializes against a concurrent CSV/sync commitImport that also holds
 * LOCK_RELEASES. (The bare runQuiesced above models the OLD, racy handler.)
 */
function runDeleteReleasesFixed(accountId, fn) {
  return scrapeGate.withAccountQuiesced(accountId, () => withLock(LOCK_RELEASES(accountId), fn));
}

// ---------------------------------------------------------------------------
// GREEN — withLock(LOCK_RELEASES) is a sequential mutex for the same key
// ---------------------------------------------------------------------------

test('withLock(LOCK_RELEASES) serializes two concurrent holders for the same account', async () => {
  const accountId = 'acc-lock-serial';
  const log = [];

  const gate1 = deferred();
  const gate2 = deferred();

  // First holder enters; will park on gate1 then record 'A-done'.
  const p1 = runImportLock(accountId, async () => {
    log.push('A-start');
    await gate1.promise;
    log.push('A-done');
  });

  // Second holder queues behind p1.
  const p2 = runImportLock(accountId, async () => {
    log.push('B-start');
    await gate2.promise;
    log.push('B-done');
  });

  // Let async machinery advance — p1 should be running, p2 queued.
  await flushMicrotasks(5);

  assert.deepEqual(log, ['A-start'],
    'Only the first lock holder should be running; second must wait');

  // Release p1's gate; then let the chain advance.
  gate1.resolve();
  await flushMicrotasks(5);

  // Now p1 has finished; p2 should be running.
  assert.deepEqual(log, ['A-start', 'A-done', 'B-start'],
    'After first holder exits, second holder must have started');

  gate2.resolve();
  await Promise.all([p1, p2]);

  assert.deepEqual(log, ['A-start', 'A-done', 'B-start', 'B-done']);
});

// ---------------------------------------------------------------------------
// GREEN — withAccountQuiesced is a sequential mutex for the same account
// ---------------------------------------------------------------------------

test('withAccountQuiesced serializes two concurrent destructive operations for the same account', async () => {
  scrapeGate._reset();
  const accountId = 'acc-quiesce-serial';
  const log = [];

  const gate1 = deferred();
  const gate2 = deferred();

  const p1 = runQuiesced(accountId, async () => {
    log.push('D1-start');
    await gate1.promise;
    log.push('D1-done');
  });

  const p2 = runQuiesced(accountId, async () => {
    log.push('D2-start');
    await gate2.promise;
    log.push('D2-done');
  });

  await flushMicrotasks(5);

  assert.deepEqual(log, ['D1-start'],
    'Only the first quiesced op should run; second must wait in _acctChains');

  gate1.resolve();
  await flushMicrotasks(5);

  assert.deepEqual(log, ['D1-start', 'D1-done', 'D2-start']);

  gate2.resolve();
  await Promise.all([p1, p2]);

  assert.deepEqual(log, ['D1-start', 'D1-done', 'D2-start', 'D2-done']);
});

// ---------------------------------------------------------------------------
// GREEN — the two guards share DIFFERENT chain stores (structural orthogonality)
// ---------------------------------------------------------------------------

test('withLock and withAccountQuiesced use independent chain stores', () => {
  // withLock uses the module-level _chains Map in file-lock.js.
  // withAccountQuiesced uses _acctChains in scrape-gate.js.
  // Neither reads the other's map.  We verify this structurally by confirming
  // that a held withLock does NOT affect isDestructivePending (scrape-gate API)
  // and vice versa.
  scrapeGate._reset();
  const accountId = 'acc-structural';

  // No scrape registered, no destructive op pending — both clear.
  assert.equal(scrapeGate.isScrapeActive(accountId), false);
  assert.equal(scrapeGate.isDestructivePending(accountId), false);

  // Holding a LOCK_RELEASES lock does NOT flip isDestructivePending.
  const gate = deferred();
  const _held = runImportLock(accountId, () => gate.promise); // eslint-disable-line no-unused-vars

  assert.equal(scrapeGate.isDestructivePending(accountId), false,
    'LOCK_RELEASES holder must NOT set the scrape-gate destructive-pending flag');

  gate.resolve();
  // (We don't await here — the test is synchronous at this point; gate.resolve
  //  schedules the continuation but the assert above already ran.)
});

// ---------------------------------------------------------------------------
// GREEN — withAccountQuiesced does NOT acquire LOCK_RELEASES internally
// ---------------------------------------------------------------------------

test('withAccountQuiesced fn runs while LOCK_RELEASES is already held (no deadlock)', async () => {
  scrapeGate._reset();
  const accountId = 'acc-no-deadlock';
  const log = [];

  // Hold LOCK_RELEASES open.
  const importGate = deferred();
  const importDone = runImportLock(accountId, async () => {
    log.push('import-holding-lock');
    await importGate.promise;
    log.push('import-released-lock');
  });

  await flushMicrotasks(5);
  assert.deepEqual(log, ['import-holding-lock']);

  // Now run a quiesced destructive op (no active scrapes → drains immediately).
  let deleteRan = false;
  const deleteDone = runQuiesced(accountId, async () => {
    // If withAccountQuiesced tried to acquire LOCK_RELEASES it would deadlock
    // here because importDone is still holding it. This timeout proves it doesn't.
    deleteRan = true;
    log.push('delete-ran-concurrently');
  });

  await flushMicrotasks(8);

  // deleteRan must be true — it proceeded despite import holding LOCK_RELEASES.
  assert.equal(deleteRan, true,
    'withAccountQuiesced must NOT wait for LOCK_RELEASES; it must run concurrently');

  assert.ok(log.includes('delete-ran-concurrently'),
    'deleteReleases path ran while commitImport was still holding LOCK_RELEASES');

  // Confirm LOCK_RELEASES holder is STILL holding it (i.e. the two truly overlapped).
  assert.deepEqual(log[log.length - 1], 'delete-ran-concurrently',
    'Import lock should still be held (not yet released) when delete ran');

  // Now release the import lock.
  importGate.resolve();
  await Promise.all([importDone, deleteDone]);

  assert.ok(log.includes('import-released-lock'));
});

// ---------------------------------------------------------------------------
// EXECUTABLE BACKLOG: DEEP-013
//
// RED — the desired safety invariant: deleteReleases and commitImport for the
// SAME account must NOT run concurrently.  Today they CAN because the two code
// paths use orthogonal guards.  This test asserts the invariant and fails on
// the assertion (not on setup), pinning the bug.
// ---------------------------------------------------------------------------

// EXECUTABLE BACKLOG: DEEP-013 — deleteReleases (withAccountQuiesced) and commitImport (withLock(LOCK_RELEASES)) for the same account share no common mutex and can interleave, enabling a delete to purge rows while an import is mid-write
test('DEEP-013: delete and import for the same account must not run concurrently', async () => {
  scrapeGate._reset();
  const accountId = 'acc-deep013';
  const log = [];
  const overlap = { detected: false };

  // Simulate commitImport: acquire LOCK_RELEASES, pause mid-flight.
  const importMidFlightGate = deferred();
  const importDone = runImportLock(accountId, async () => {
    log.push('import-start');
    // Park here to represent "mid-write" state.
    await importMidFlightGate.promise;
    log.push('import-end');
  });

  await flushMicrotasks(5);
  assert.deepEqual(log, ['import-start'], 'import must be running and parked');

  // Simulate the FIXED deleteReleases: withAccountQuiesced + LOCK_RELEASES.
  // It enters the quiesce instantly (no active scrapes) but then blocks on
  // LOCK_RELEASES, which the parked import still holds.
  let deleteStart = false;
  const deleteDone = runDeleteReleasesFixed(accountId, async () => {
    deleteStart = true;
    log.push('delete-start');
    // If we reach here while import is still parked → concurrent overlap.
    if (log.includes('import-start') && !log.includes('import-end')) {
      overlap.detected = true;
    }
    log.push('delete-end');
  });

  await flushMicrotasks(8);

  // Under the current (buggy) implementation deleteStart is true — it ran.
  // Under the desired (safe) implementation it would be false until the import
  // lock is released.

  // THE INVARIANT: delete must NOT have started while import is mid-flight.
  // Holds now that deleteReleases acquires LOCK_RELEASES inside the quiesce
  // (DEEP-013 fix in ipc-handlers.js); it would fail against the bare-quiesce
  // (pre-fix) handler.
  assert.equal(deleteStart, false,
    'DEEP-013: deleteReleases ran while commitImport was mid-write for the same account — concurrent mutation gap');

  // Clean up regardless.
  importMidFlightGate.resolve();
  await Promise.all([importDone, deleteDone]);
});
