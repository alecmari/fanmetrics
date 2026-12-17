'use strict';

// Hardening H1 — removeAccount quiesces in-flight scrapes (pre-fix RED).
//
// This is the (a) "scrape-activity gate" half of the keystone: a destructive
// mutation (removeAccount) must WAIT for in-flight scrapes on that account to
// drain before it writes the tombstone + purges, so a scrape mid-write-back
// completes BEFORE the purge (its rows are then deleted) instead of writing an
// orphan AFTER the purge.
//
// Pre-fix: removeAccount does not consult electron/scrape-gate.js (the module
// does not exist), so the require below throws MODULE_NOT_FOUND → RED. Once the
// gate exists and removeAccount is wrapped in withAccountQuiesced, removeAccount
// blocks until the simulated in-flight scrape calls endScrape.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  installElectronStub,
  makeTempBase,
  freshDb,
  flushMicrotasks,
  cleanup,
} = require('./helpers/concurrency');

const BASE = makeTempBase('h1-remove-quiesce');
installElectronStub(BASE);

try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) { /* ok */ }

// RED until electron/scrape-gate.js exists.
const { beginScrape, endScrape, setCanceller, _reset } = require('../electron/scrape-gate');
const { addAccount, removeAccount, isTombstoned } = require('../electron/store/accounts-store');

freshDb(BASE, 'h1-remove-quiesce.sqlite');
process.on('exit', () => cleanup(BASE));

test('removeAccount waits for an in-flight scrape to drain before purging', async () => {
  _reset();
  // No-op canceller so the test controls drain timing explicitly (a real scrape
  // would be aborted by the runner's registered canceller, then call endScrape).
  setCanceller(() => {});

  const id = 'quiesceAcct';
  await addAccount({
    id,
    name: 'Quiesce',
    platforms: { instagram: { enabled: true, username: 'q' } },
  });

  // Simulate an in-flight scrape for this account.
  beginScrape(id);

  let removed = false;
  const removal = removeAccount(id).then(() => { removed = true; });

  // While the scrape is active, removeAccount must NOT have proceeded: no
  // tombstone yet, and the removal promise has not resolved.
  await flushMicrotasks(5);
  assert.equal(removed, false, 'removeAccount must block while a scrape is in flight');
  assert.equal(isTombstoned(id), false, 'tombstone must NOT be written while a scrape is active');

  // The scrape finishes — the gate drains and removeAccount proceeds.
  endScrape(id);
  await removal;

  assert.equal(removed, true, 'removeAccount must resolve after the scrape drains');
  assert.equal(isTombstoned(id), true, 'tombstone must be written once the scrape has drained');
});
