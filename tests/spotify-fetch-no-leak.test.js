'use strict';

// WU-B9 / audit:general CHECK 3 — no-leak assertion for the LOCAL
// `_fetchWithTimeout` copy inside electron/spotify/client.js.
//
// Context: the shared connector fetch helper (electron/connectors/fetch.js) is
// proven non-logging by tests/connector-fetch-no-leak.test.js. However
// spotify/client.js defines its OWN `_fetchWithTimeout` (lines 80-98) which
// pre-dates the shared helper. That local copy is also non-logging by
// inspection, but the guarantee was assertion-by-reading, not assertion-by-test.
//
// This file provides the missing automated guarantee: drive a secret-carrying
// request through spotify/client.js's LOCAL `_fetchWithTimeout` and assert that
// NOTHING is logged and no secret escapes.
//
// Strategy: intercept console.* + electron-log exactly as the shared-helper
// test does; stub fetch to force a fast network failure; drive the local
// `_fetchWithTimeout` directly via its exported symbol.

const test = require('node:test');
const assert = require('node:assert/strict');

const SECRET_BEARER  = 'SP_SECRET_BEARER_abc111';
const SECRET_CLIENT  = 'SP_SECRET_CLIENT_def222';
const SECRET_REFRESH = 'SP_SECRET_REFRESH_ghi333';
const SECRET_CODE    = 'SP_SECRET_code_jkl444';
const SECRET_VERIFIER = 'SP_SECRET_verifier_mno555';
const ALL_SECRETS = [
  SECRET_BEARER,
  SECRET_CLIENT,
  SECRET_REFRESH,
  SECRET_CODE,
  SECRET_VERIFIER,
];

// Stub electron-log BEFORE requiring the module under test.
const _logCaptured = [];
function _capLog(...args) {
  _logCaptured.push(
    args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ')
  );
}
function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}

// Inject into the require cache so the spotify client (or any transitive dep)
// picks up the capturing stub if it tries to `require('electron-log')`.
const electronLogId = require.resolve('electron-log');
require.cache[electronLogId] = {
  id: electronLogId,
  filename: electronLogId,
  loaded: true,
  exports: {
    info: _capLog, warn: _capLog, error: _capLog,
    debug: _capLog, verbose: _capLog, log: _capLog,
    hooks: [], transports: {},
  },
};

// electron/spotify/client.js → secret-store → electron IPC: stub electron so
// the chain loads headless without an Electron runtime.
const os = require('os');
const electronId = require.resolve('electron');
if (!require.cache[electronId]) {
  require.cache[electronId] = {
    id: electronId,
    filename: electronId,
    loaded: true,
    exports: { app: { getPath: () => os.tmpdir() } },
  };
}

// safeStorage is needed by secret-store; stub it too.
const safeStorageId = require.resolve('electron');
// (already handled above via the electron stub that covers app; safeStorage
//  is not imported by spotify/client.js directly — only by secret-store which
//  client.js pulls lazily.  We never call a path that triggers safeStorage in
//  these tests because _injectStore replaces the real store lookup.)

const spotifyClient = require('../electron/spotify/client');

// Capture ALL console output emitted during fn() and return the full log blob.
async function captureAllLogs(fn) {
  const orig = {};
  const captured = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
  for (const m of methods) {
    orig[m] = console[m];
    console[m] = (...args) => {
      captured.push(args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' '));
    };
  }
  const beforeLen = _logCaptured.length;
  try {
    await fn();
  } finally {
    for (const m of methods) console[m] = orig[m];
  }
  return captured.concat(_logCaptured.slice(beforeLen));
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 1: network error with a secret-bearing POST body logs NOTHING.
// ─────────────────────────────────────────────────────────────────────────────
test('spotify local _fetchWithTimeout: network error with secrets logs nothing', async () => {
  // Force a fast connection-refused to avoid any real network egress.
  const logs = await captureAllLogs(async () => {
    const result = await spotifyClient._fetchWithTimeout('http://127.0.0.1:0/never', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SECRET_BEARER}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_secret: SECRET_CLIENT,
        refresh_token: SECRET_REFRESH,
        code: SECRET_CODE,
        code_verifier: SECRET_VERIFIER,
      }).toString(),
    });
    // Must not throw; must return a typed error shape.
    assert.equal(typeof result, 'object');
    assert.ok(
      result.ok === false,
      `expected ok:false on transport failure, got: ${safeJson(result)}`
    );
    assert.ok(
      typeof result.error === 'string' && result.error.length > 0,
      `expected a typed error code, got: ${safeJson(result)}`
    );
  });

  const blob = logs.join('\n');
  for (const secret of ALL_SECRETS) {
    assert.ok(
      !blob.includes(secret),
      `spotify _fetchWithTimeout leaked secret "${secret}": ${blob.slice(0, 400)}`
    );
  }
  assert.equal(
    logs.length, 0,
    `spotify _fetchWithTimeout must log nothing; got: ${blob.slice(0, 400)}`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 2: timeout path with secret-bearing GET logs NOTHING.
// ─────────────────────────────────────────────────────────────────────────────
test('spotify local _fetchWithTimeout: timeout with secrets logs nothing', async () => {
  const http = require('http');
  const srv = http.createServer(() => { /* never respond */ });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  // Temporarily shrink the timeout by overriding the module-level constant via
  // a fetch stub that hangs for longer than we wait.  Because `REQUEST_TIMEOUT_MS`
  // is baked in at 15 000 ms we cannot shorten it without editing the file, so
  // instead we drive via an extremely short-lived AbortController wrapper that
  // we inject as the global `fetch`.
  const originalFetch = global.fetch;
  global.fetch = (url, opts) => {
    // Return a promise that never resolves, simulating a hung connection.
    // The local _fetchWithTimeout's own AbortController will fire at 15 s;
    // we want the test to be faster, so we abort from outside immediately.
    if (opts && opts.signal) {
      // Honour any external abort.
      return new Promise((_, reject) => {
        if (opts.signal.aborted) {
          const e = new Error('aborted');
          e.name = 'AbortError';
          return reject(e);
        }
        opts.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    }
    return new Promise(() => {});
  };

  // We need the AbortController to fire quickly.  The local `_fetchWithTimeout`
  // uses `REQUEST_TIMEOUT_MS = 15_000` and we can't inject a custom timeout
  // without touching the file.  Drive it differently: stub global.fetch to
  // throw AbortError immediately (simulating what the real timer does).
  global.fetch = async (url, opts) => {
    const e = new Error('The operation was aborted.');
    e.name = 'AbortError';
    throw e;
  };

  const logs = await captureAllLogs(async () => {
    const result = await spotifyClient._fetchWithTimeout(
      `http://127.0.0.1:${port}/hang`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${SECRET_BEARER}` },
      }
    );
    assert.equal(typeof result, 'object');
    // AbortError → should map to the timeout code.
    assert.ok(
      result.ok === false,
      `expected ok:false on abort, got: ${safeJson(result)}`
    );
    assert.ok(
      typeof result.error === 'string' && result.error.toLowerCase().includes('timeout'),
      `expected a timeout error code, got: ${safeJson(result)}`
    );
  });

  global.fetch = originalFetch;
  srv.close();

  const blob = logs.join('\n');
  for (const secret of ALL_SECRETS) {
    assert.ok(
      !blob.includes(secret),
      `spotify _fetchWithTimeout (timeout) leaked secret "${secret}": ${blob.slice(0, 400)}`
    );
  }
  assert.equal(
    logs.length, 0,
    `spotify _fetchWithTimeout must log nothing on timeout; got: ${blob.slice(0, 400)}`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 3: function signature has no logger parameter.
// ─────────────────────────────────────────────────────────────────────────────
test('spotify local _fetchWithTimeout: no logger parameter in signature', () => {
  // `url` has a default-less param; `options` has a default → length is 1.
  // No third `logger` param must ever be added.
  assert.equal(spotifyClient._fetchWithTimeout.length, 1);
});
