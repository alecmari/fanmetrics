'use strict';

// WU-B4 / audit:general CHECK 3 — no-leak assertion for the LOCAL
// `_fetchWithTimeout` copy inside electron/twitch/helix.js.
//
// Context: the shared connector fetch helper (electron/connectors/fetch.js) is
// proven non-logging by tests/connector-fetch-no-leak.test.js. However
// twitch/helix.js defines its OWN `_fetchWithTimeout` (lines 62-80) which
// pre-dates the shared helper. That local copy is also non-logging by
// inspection, but the guarantee was assertion-by-reading, not assertion-by-test.
//
// This file provides the missing automated guarantee: drive a secret-carrying
// request through helix.js's LOCAL `_fetchWithTimeout` and assert that NOTHING
// is logged and no secret escapes.

const test = require('node:test');
const assert = require('node:assert/strict');

const SECRET_BEARER  = 'TW_SECRET_BEARER_abc111';
const SECRET_CLIENT  = 'TW_SECRET_CLIENT_def222';
const SECRET_REFRESH = 'TW_SECRET_REFRESH_ghi333';
const ALL_SECRETS = [SECRET_BEARER, SECRET_CLIENT, SECRET_REFRESH];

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

// Stub electron (helix.js → settings-store → paths.js → electron app.getPath).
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

const helix = require('../electron/twitch/helix');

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
test('twitch local _fetchWithTimeout: network error with secrets logs nothing', async () => {
  const logs = await captureAllLogs(async () => {
    const result = await helix._fetchWithTimeout('http://127.0.0.1:0/never', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Bearer ${SECRET_BEARER}`,
      },
      body: new URLSearchParams({
        client_secret: SECRET_CLIENT,
        refresh_token: SECRET_REFRESH,
      }).toString(),
    });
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
      `twitch _fetchWithTimeout leaked secret "${secret}": ${blob.slice(0, 400)}`
    );
  }
  assert.equal(
    logs.length, 0,
    `twitch _fetchWithTimeout must log nothing; got: ${blob.slice(0, 400)}`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 2: timeout path (AbortError) with secret-bearing GET logs NOTHING.
// ─────────────────────────────────────────────────────────────────────────────
test('twitch local _fetchWithTimeout: timeout with secrets logs nothing', async () => {
  const originalFetch = global.fetch;
  // Stub global.fetch to throw AbortError immediately (simulating what the
  // internal AbortController does when the 15 s timer fires), so the test runs
  // fast without sleeping 15 s.
  global.fetch = async () => {
    const e = new Error('The operation was aborted.');
    e.name = 'AbortError';
    throw e;
  };

  const logs = await captureAllLogs(async () => {
    const result = await helix._fetchWithTimeout(
      'http://127.0.0.1:1/never',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${SECRET_BEARER}` },
      }
    );
    assert.equal(typeof result, 'object');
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

  const blob = logs.join('\n');
  for (const secret of ALL_SECRETS) {
    assert.ok(
      !blob.includes(secret),
      `twitch _fetchWithTimeout (timeout) leaked secret "${secret}": ${blob.slice(0, 400)}`
    );
  }
  assert.equal(
    logs.length, 0,
    `twitch _fetchWithTimeout must log nothing on timeout; got: ${blob.slice(0, 400)}`
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 3: function signature has no logger parameter.
// ─────────────────────────────────────────────────────────────────────────────
test('twitch local _fetchWithTimeout: no logger parameter in signature', () => {
  // `url` is param 0 (no default); `options` has a default → length is 1.
  // No third `logger` param must ever be added.
  assert.equal(helix._fetchWithTimeout.length, 1);
});
