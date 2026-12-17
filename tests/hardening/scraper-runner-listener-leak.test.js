'use strict';

/**
 * tests/hardening/scraper-runner-listener-leak.test.js
 *
 * Pins DEEP-028: _callerAbortPromise in electron/scraper-runner.js attached an
 * abort listener that was never removed on the success path. When a shared
 * AbortSignal is passed across N successive runScraper calls (or N direct
 * _callerAbortPromise calls), the signal accumulated N listeners even though
 * they should be cleaned up once the underlying work has settled.
 *
 * The FIX makes _callerAbortPromise return { promise, cleanup }; the caller
 * stores cleanup and runs it via `raced.then(cleanup, cleanup)` once the race
 * settles. This test exercises the REAL exported function (via __test) rather
 * than a copy, so a future regression in the source is actually caught.
 *
 * Run:
 *   ALLOW_LEGACY_COLLECTION=1 node --test tests/hardening/scraper-runner-listener-leak.test.js
 */

const test   = require('node:test');
const assert = require('node:assert/strict');
const os     = require('os');
const Module = require('module');
const { getEventListeners } = require('events');

// ---------------------------------------------------------------------------
// Load the REAL scraper-runner with a minimal electron stub (it touches only a
// thin slice of the Electron API at require time). We then read the private
// _callerAbortPromise off its __test export.
// ---------------------------------------------------------------------------
const origResolve = Module._resolveFilename;
const origLoad = Module._load;
const electronStub = {
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
};
const electronLogStub = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

Module._resolveFilename = function patched(request, parent, ...rest) {
  if (request === 'electron') return request;
  return origResolve.call(this, request, parent, ...rest);
};
Module._load = function patched(request, parent, ...rest) {
  if (request === 'electron') return electronStub;
  if (request === 'electron-log') return electronLogStub;
  return origLoad.call(this, request, parent, ...rest);
};

const { __test } = require('../../electron/scraper-runner');

Module._resolveFilename = origResolve;
Module._load = origLoad;

const _callerAbortPromise = __test._callerAbortPromise;

// ---------------------------------------------------------------------------
// DEEP-028 — the listener no longer accumulates on the success path.
// ---------------------------------------------------------------------------
test('DEEP-028: __test._callerAbortPromise is exported and returns { promise, cleanup }', () => {
  assert.equal(typeof _callerAbortPromise, 'function', 'real _callerAbortPromise must be exported for the regression test');
  const ac = new AbortController();
  const r = _callerAbortPromise(ac.signal);
  assert.ok(r && typeof r === 'object', 'returns an object');
  assert.ok('promise' in r && 'cleanup' in r, 'returns { promise, cleanup }');
  assert.equal(typeof r.cleanup, 'function', 'cleanup is a function');
  r.cleanup(); // do not leave the listener behind
});

test('DEEP-028: listener count stays flat across N success-path iterations (with cleanup)', () => {
  const N = 8;
  const ac = new AbortController();

  // Simulate N successive coalescing callers that share the same outer signal.
  // On the success path the underlying work resolves and the caller runs
  // cleanup() (mirrors `raced.then(cleanup, cleanup)` in runScraper).
  for (let i = 0; i < N; i++) {
    const { cleanup } = _callerAbortPromise(ac.signal);
    cleanup();
  }

  const count = getEventListeners(ac.signal, 'abort').length;
  assert.equal(
    count,
    0,
    `Expected 0 abort listeners after ${N} cleaned-up success-path calls, got ${count} (DEEP-028).`,
  );
});

test('DEEP-028: without cleanup the listener is still present (shows cleanup is load-bearing)', () => {
  const ac = new AbortController();
  const { promise } = _callerAbortPromise(ac.signal);
  // We intentionally do NOT call cleanup here.
  assert.equal(getEventListeners(ac.signal, 'abort').length, 1,
    'one listener is attached until cleanup() runs');
  // Settle the signal so the dangling promise rejects and is consumed.
  ac.abort();
  return assert.rejects(promise, (err) => err.code === 'CANCELLED');
});

// ---------------------------------------------------------------------------
// Abort-path + edge cases on the REAL function.
// ---------------------------------------------------------------------------
test('DEEP-028: rejects with CANCELLED when the signal fires', async () => {
  const ac = new AbortController();
  const { promise } = _callerAbortPromise(ac.signal);
  ac.abort();
  await assert.rejects(promise, (err) => err.code === 'CANCELLED');
});

test('DEEP-028: no signal → { promise: null, cleanup: noop }', () => {
  const r = _callerAbortPromise(null);
  assert.equal(r.promise, null);
  assert.equal(typeof r.cleanup, 'function');
  assert.doesNotThrow(() => r.cleanup());
});

test('DEEP-028: already-aborted signal → immediately-rejecting promise, noop cleanup', async () => {
  const ac = new AbortController();
  ac.abort();
  const { promise, cleanup } = _callerAbortPromise(ac.signal);
  assert.doesNotThrow(() => cleanup());
  await assert.rejects(promise, (err) => err.code === 'CANCELLED');
});

// ---------------------------------------------------------------------------
// DEEP-029 — Instagram scroll onScroll listener (deferred; needs live Playwright)
// ---------------------------------------------------------------------------
test('DEEP-029: instagram scroll onScroll response listener removed on cancel path [DEFERRED — needs live Playwright page]', { skip: 'DEEP-029 requires a live Playwright page object with on/off("response") and cannot be driven hermetically; deferred until a scraper integration-test harness exists' }, () => {
  assert.fail('Should not reach here — test is skipped');
});
