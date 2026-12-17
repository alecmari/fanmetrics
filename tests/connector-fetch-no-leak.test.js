'use strict';

// WU-B0f — shared connector fetch helper (TRACK-B §2.2 / M2).
//
// The helper is the belt-and-braces guarantee that a request carrying a
// `Authorization: Bearer <token>` header, or a `client_secret`/`refresh_token`/
// `code`/`code_verifier` body, can never leak those values through a log line.
//
// Strategy: the module is forbidden from logging at all. We hook console.* AND
// (defensively) electron-log, drive a forced fetch error with secret material in
// the request, and assert NOTHING was emitted that contains those values. We
// also assert the typed error codes and the backoff classifier.

const test = require('node:test');
const assert = require('node:assert/strict');

const SECRET_BEARER = 'SECRET_BEARER_TOKEN_abc123';
const SECRET_CLIENT = 'SECRET_CLIENT_secret_def456';
const SECRET_REFRESH = 'SECRET_REFRESH_token_ghi789';
const SECRET_CODE = 'SECRET_authcode_jkl012';
const SECRET_VERIFIER = 'SECRET_code_verifier_mno345';
const ALL_SECRETS = [
  SECRET_BEARER,
  SECRET_CLIENT,
  SECRET_REFRESH,
  SECRET_CODE,
  SECRET_VERIFIER,
];

// Stub electron-log BEFORE requiring the module, so even if the module tried to
// import it, our capturing stub is what it would get.
const _logCaptured = [];
function _capLog(...args) {
  _logCaptured.push(args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' '));
}
function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
require.cache[require.resolve('electron-log')] = {
  id: require.resolve('electron-log'),
  filename: require.resolve('electron-log'),
  loaded: true,
  exports: {
    info: _capLog,
    warn: _capLog,
    error: _capLog,
    debug: _capLog,
    verbose: _capLog,
    log: _capLog,
    hooks: [],
    transports: {},
  },
};

const { _fetchWithTimeout, isTransient, backoffDelay } = require('../electron/connectors/fetch');

// Capture ALL console output for the duration of a fn.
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
  const startLogLen = _logCaptured.length;
  try {
    await fn();
  } finally {
    for (const m of methods) console[m] = orig[m];
  }
  return captured.concat(_logCaptured.slice(startLogLen));
}

test('fetch error with secret-bearing request logs nothing and leaks no secret', async () => {
  // Force a network error: point at an unroutable URL with a tiny timeout so it
  // fails fast WITHOUT any real network egress (TEST-ENV.invalid never resolves;
  // the AbortController fires first).
  const logs = await captureAllLogs(async () => {
    const result = await _fetchWithTimeout('http://127.0.0.1:0/never', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SECRET_BEARER}` },
      body: new URLSearchParams({
        client_secret: SECRET_CLIENT,
        refresh_token: SECRET_REFRESH,
        code: SECRET_CODE,
        code_verifier: SECRET_VERIFIER,
      }).toString(),
      timeoutMs: 50,
    });
    // Typed shape, no throw.
    assert.equal(typeof result, 'object');
    assert.ok(result.error === 'network' || result.error === 'timeout');
    assert.equal(result.status, 0);
  });

  // The module must not log at all; and certainly nothing it emits may contain
  // any secret value.
  const blob = logs.join('\n');
  for (const secret of ALL_SECRETS) {
    assert.ok(
      !blob.includes(secret),
      `log output leaked secret "${secret}": ${blob.slice(0, 400)}`
    );
  }
  // Strongest form of the M2 contract: the helper logs NOTHING.
  assert.equal(logs.length, 0, `helper must not log; got: ${blob.slice(0, 400)}`);
});

test('timeout returns the typed "timeout" code', async () => {
  // Use a server that accepts the socket but never responds, so the only way out
  // is the AbortController timeout (not a connection-refused network error).
  const http = require('http');
  const srv = http.createServer(() => {
    /* never respond */
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const result = await _fetchWithTimeout(`http://127.0.0.1:${port}/hang`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${SECRET_BEARER}` },
      timeoutMs: 60,
    });
    assert.equal(result.error, 'timeout');
    assert.equal(result.status, 0);
  } finally {
    srv.close();
  }
});

test('helper never accepts a logger argument (signature is url, options only)', () => {
  // _fetchWithTimeout.length is the count of params before defaults; the second
  // param has a default so length is 1. There is no third (logger) param.
  assert.equal(_fetchWithTimeout.length, 1);
});

test('non-2xx passes the real status through (not an error shape)', async () => {
  const http = require('http');
  const srv = http.createServer((req, res) => {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message: 'busy' }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const result = await _fetchWithTimeout(`http://127.0.0.1:${port}/x`, { timeoutMs: 1000 });
    assert.equal(result.error, undefined);
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.deepEqual(result.json, { message: 'busy' });
  } finally {
    srv.close();
  }
});

test('backoff classifies 429 and 5xx as transient; 4xx and 200 not', () => {
  assert.equal(isTransient(429), true);
  assert.equal(isTransient(500), true);
  assert.equal(isTransient(503), true);
  assert.equal(isTransient(599), true);
  assert.equal(isTransient(401), false);
  assert.equal(isTransient(400), false);
  assert.equal(isTransient(404), false);
  assert.equal(isTransient(200), false);

  // typed result shapes
  assert.equal(isTransient({ error: 'timeout', status: 0 }), true);
  assert.equal(isTransient({ error: 'network', status: 0 }), true);
  assert.equal(isTransient({ ok: false, status: 429 }), true);
  assert.equal(isTransient({ ok: false, status: 502 }), true);
  assert.equal(isTransient({ ok: false, status: 401 }), false);
  assert.equal(isTransient({ ok: true, status: 200 }), false);
});

test('backoffDelay grows exponentially, caps, and jitters within bounds', () => {
  // With rng=1 (max jitter) the delay equals the full exponential value, capped.
  const rngMax = () => 0.999999;
  const d0 = backoffDelay(0, { baseMs: 100, capMs: 1000, rng: rngMax });
  const d1 = backoffDelay(1, { baseMs: 100, capMs: 1000, rng: rngMax });
  const d2 = backoffDelay(2, { baseMs: 100, capMs: 1000, rng: rngMax });
  const d5 = backoffDelay(5, { baseMs: 100, capMs: 1000, rng: rngMax });

  // 100, 200, 400 ... then capped at 1000.
  assert.ok(d0 >= 99 && d0 <= 100, `d0=${d0}`);
  assert.ok(d1 >= 199 && d1 <= 200, `d1=${d1}`);
  assert.ok(d2 >= 399 && d2 <= 400, `d2=${d2}`);
  assert.ok(d5 <= 1000, `d5 should be capped: ${d5}`);

  // Full jitter: with rng=0 the delay is 0; always within [0, cappedExp].
  assert.equal(backoffDelay(3, { baseMs: 100, capMs: 1000, rng: () => 0 }), 0);
  for (let attempt = 0; attempt < 8; attempt++) {
    const d = backoffDelay(attempt, { baseMs: 250, capMs: 8000 });
    assert.ok(d >= 0 && d <= 8000, `attempt ${attempt} delay out of bounds: ${d}`);
  }
});
