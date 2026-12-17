'use strict';

// Hardening H1 — scrape-gate module (pre-fix RED — module does not exist yet).
//
// This file will error on require until `electron/scrape-gate.js` is created.
// That is the INTENDED pre-fix RED state. Every test in this file is also a
// specification for the gate module's exact API contract.
//
// API contract: electron/scrape-gate.js exports:
//   beginScrape(accountId)          — mark a scrape as active for accountId
//   endScrape(accountId)            — mark the scrape as finished
//   isScrapeActive(accountId)       — boolean
//   isDestructivePending(accountId) — boolean, true while withAccountQuiesced fn is running
//   withAccountQuiesced(accountId, fn, {drainTimeoutMs}={})
//     — wait until no active scrape for accountId, then call fn(); resolves to fn()'s return
//   withWorkspaceQuiesced(fn, {drainTimeoutMs}={})
//     — wait until ALL active scrapes finish, then call fn()
//   setCanceller(fn)                — register a callback (accountId|null) => void that signals
//                                     active scrapers to stop; null means "cancel all"
//   _reset()                        — clear all in-memory state (for test isolation)

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { flushMicrotasks } = require('./helpers/concurrency');

// This require WILL throw MODULE_NOT_FOUND until the gate module is created.
// That makes every test in this file RED in the pre-fix state — as intended.
const {
  beginScrape,
  endScrape,
  isScrapeActive,
  isDestructivePending,
  withAccountQuiesced,
  withWorkspaceQuiesced,
  setCanceller,
  _reset,
} = require('../electron/scrape-gate');

// ---------------------------------------------------------------------------
// Test 5a — withAccountQuiesced blocks fn while a scrape is active
// ---------------------------------------------------------------------------

test('gate-5a — withAccountQuiesced blocks fn until endScrape is called', async () => {
  _reset();

  beginScrape('A');

  let ran = false;

  // Start quiesce — fn must NOT run while the scrape is active.
  const q = withAccountQuiesced('A', () => {
    ran = true;
  });

  // Flush microtasks: enough turns for a polling/promise-chain gate to settle
  // to its next suspension point.
  await flushMicrotasks(5);

  assert.equal(ran, false, 'fn must not run while scrape A is still active');

  // Now drain the scrape — the gate should unblock and run fn.
  endScrape('A');
  await q;

  assert.equal(ran, true, 'fn must run after endScrape(A)');
});

// ---------------------------------------------------------------------------
// Test 5b — canceller is invoked and drains the scrape
// ---------------------------------------------------------------------------

test('gate-5b — withAccountQuiesced resolves when canceller drains the scrape', async () => {
  _reset();

  // Register a canceller that immediately calls endScrape for the named account.
  setCanceller((id) => {
    if (id === 'A') endScrape('A');
  });

  beginScrape('A');

  let ran = false;
  // The gate should trigger the canceller and then resolve.
  await withAccountQuiesced('A', () => {
    ran = true;
  });

  assert.equal(ran, true, 'fn must run after the canceller drains the scrape for A');
});

// ---------------------------------------------------------------------------
// Test 6 — different accounts do NOT serialize each other
// ---------------------------------------------------------------------------

test('gate-6 — withAccountQuiesced for account B is not blocked by a scrape on account A', async () => {
  _reset();

  beginScrape('A');

  // B has no active scrape — quiesce for B must resolve immediately.
  let ranB = false;
  await withAccountQuiesced('B', () => {
    ranB = true;
  });

  assert.equal(ranB, true, 'fn for B must run immediately when only A has an active scrape');

  // Cleanup — end A's scrape so it does not leak into subsequent tests.
  endScrape('A');
});

// ---------------------------------------------------------------------------
// Test 7 — withWorkspaceQuiesced waits for ALL scrapes to drain
// ---------------------------------------------------------------------------

test('gate-7 — withWorkspaceQuiesced waits until all active scrapes finish', async () => {
  _reset();

  beginScrape('A');
  beginScrape('B');

  // Register a canceller that does nothing (we'll drain manually).
  setCanceller(() => {});

  let ranW = false;
  const w = withWorkspaceQuiesced(() => {
    ranW = true;
  });

  await flushMicrotasks(5);
  assert.equal(ranW, false, 'fn must not run while A and B scrapes are active');

  // End A — B still active.
  endScrape('A');
  await flushMicrotasks(5);
  assert.equal(ranW, false, 'fn must not run while B scrape is still active');

  // End B — now all scrapes are done.
  endScrape('B');
  await w;

  assert.equal(ranW, true, 'fn must run after all scrapes have ended');
});

// ---------------------------------------------------------------------------
// Test 8 — isDestructivePending reflects an in-progress withAccountQuiesced fn
// ---------------------------------------------------------------------------

test('gate-8 — isDestructivePending is true during fn execution, false after', async () => {
  _reset();

  let pendingDuringFn;
  await withAccountQuiesced('A', () => {
    pendingDuringFn = isDestructivePending('A');
  });

  assert.equal(pendingDuringFn, true, 'isDestructivePending(A) must be true while fn is executing');
  assert.equal(isDestructivePending('A'), false, 'isDestructivePending(A) must be false after fn completes');
});
