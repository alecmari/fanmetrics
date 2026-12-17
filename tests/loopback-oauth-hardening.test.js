'use strict';

// WU-B0f / M3 — hardened loopback OAuth helper (TRACK-B §4.7.1).
//
// These tests drive the REAL loopback server (it binds 127.0.0.1:0), but never
// open a browser nor make a real provider call: openBrowser and the token-exchange
// fetch are injected. The injected openBrowser receives the authorization URL,
// from which the test pulls the bound redirect_uri + state, then issues the
// callback request itself.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const loopback = require('../electron/connectors/loopback-oauth');

// Issue a GET against the loopback callback and resolve once the response ends.
function hitCallback(redirectUri, query) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  return new Promise((resolve, reject) => {
    const req = http.get(u.toString(), (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
  });
}

// Parse the authorization URL the flow hands to openBrowser.
function parseAuthUrl(authUrl) {
  const u = new URL(authUrl);
  return {
    redirectUri: u.searchParams.get('redirect_uri'),
    state: u.searchParams.get('state'),
    codeChallenge: u.searchParams.get('code_challenge'),
    method: u.searchParams.get('code_challenge_method'),
  };
}

const BASE_OPTS = {
  errorPrefix: 'yt',
  authorizeUrl: 'https://accounts.example.com/o/oauth2/auth',
  tokenUrl: 'https://oauth2.example.com/token',
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  scope: 'read',
};

test('correct state → token exchange called with the echoed redirect_uri', async () => {
  let exchangeArgs = null;
  const fetchImpl = async (url, options) => {
    exchangeArgs = { url, body: options.body };
    return { ok: true, status: 200, json: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 } };
  };

  let authUrlSeen = null;
  const openBrowser = async (authUrl) => {
    authUrlSeen = authUrl;
    const { redirectUri, state } = parseAuthUrl(authUrl);
    // Drive the callback with the correct state.
    await hitCallback(redirectUri, { code: 'AUTH_CODE_123', state });
  };

  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });

  assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
  assert.deepEqual(result.tokens, { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 });

  // Exchange hit the token endpoint.
  assert.ok(exchangeArgs);
  assert.equal(exchangeArgs.url, BASE_OPTS.tokenUrl);

  // redirect_uri echoed: same value in the auth URL and in the exchange body.
  const authParsed = parseAuthUrl(authUrlSeen);
  const echoedRedirect = new URLSearchParams(exchangeArgs.body).get('redirect_uri');
  assert.equal(echoedRedirect, authParsed.redirectUri);
  assert.ok(authParsed.redirectUri.startsWith('http://127.0.0.1:'));

  // PKCE S256 present in the auth URL and code_verifier in the exchange body.
  assert.equal(authParsed.method, 'S256');
  assert.ok(authParsed.codeChallenge && authParsed.codeChallenge.length > 0);
  assert.ok(new URLSearchParams(exchangeArgs.body).get('code_verifier'));
});

test('wrong state → rejected, NO code exchange', async () => {
  let exchangeCalled = false;
  const fetchImpl = async () => {
    exchangeCalled = true;
    return { ok: true, status: 200, json: { access_token: 'X' } };
  };
  const openBrowser = async (authUrl) => {
    const { redirectUri } = parseAuthUrl(authUrl);
    await hitCallback(redirectUri, { code: 'CODE', state: 'FORGED_STATE_VALUE' });
  };

  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(result.error, 'yt_oauth_state_mismatch');
  assert.equal(exchangeCalled, false, 'code exchange must NOT happen on state mismatch');
});

test('missing state → rejected, NO code exchange', async () => {
  let exchangeCalled = false;
  const fetchImpl = async () => {
    exchangeCalled = true;
    return { ok: true, status: 200, json: { access_token: 'X' } };
  };
  const openBrowser = async (authUrl) => {
    const { redirectUri } = parseAuthUrl(authUrl);
    await hitCallback(redirectUri, { code: 'CODE' }); // no state param
  };

  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(result.error, 'yt_oauth_state_mismatch');
  assert.equal(exchangeCalled, false);
});

test('a second request after the first is refused (server already closed)', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: { access_token: 'AT' } });

  let redirectUri = null;
  const openBrowser = async (authUrl) => {
    const parsed = parseAuthUrl(authUrl);
    redirectUri = parsed.redirectUri;
    await hitCallback(redirectUri, { code: 'CODE', state: parsed.state });
  };

  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(result.error, undefined);

  // The flow has resolved and the server is closed; a second hit must fail at the
  // socket level (connection refused).
  let refused = false;
  try {
    await hitCallback(redirectUri, { code: 'AGAIN', state: 'whatever' });
  } catch (e) {
    refused = e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET');
  }
  assert.ok(refused, 'second connection after close must be refused/reset');
});

test('flow timeout closes the server and fails typed', async () => {
  let exchangeCalled = false;
  const fetchImpl = async () => {
    exchangeCalled = true;
    return { ok: true, status: 200, json: {} };
  };
  let authUrlSeen = null;
  // openBrowser does NOTHING — no redirect ever arrives → timeout.
  const openBrowser = (authUrl) => {
    authUrlSeen = authUrl;
  };

  const start = Date.now();
  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 120 });
  const elapsed = Date.now() - start;

  assert.equal(result.error, 'yt_oauth_timeout');
  assert.equal(exchangeCalled, false);
  assert.ok(elapsed >= 100, `should have waited for the timeout, elapsed=${elapsed}`);

  // After timeout the server is closed: a hit to its (former) port is refused.
  const { redirectUri } = parseAuthUrl(authUrlSeen);
  let refused = false;
  try {
    await hitCallback(redirectUri, { code: 'late', state: 'late' });
  } catch (e) {
    refused = e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET');
  }
  assert.ok(refused, 'server must be closed after timeout');
});

test('binds to 127.0.0.1 (redirect_uri host is loopback, not 0.0.0.0)', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: { access_token: 'AT' } });
  let hostSeen = null;
  const openBrowser = async (authUrl) => {
    const { redirectUri, state } = parseAuthUrl(authUrl);
    hostSeen = new URL(redirectUri).hostname;
    await hitCallback(redirectUri, { code: 'CODE', state });
  };
  await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(hostSeen, '127.0.0.1');
  assert.notEqual(hostSeen, '0.0.0.0');
});

test('a provider error param rejects without exchanging', async () => {
  let exchangeCalled = false;
  const fetchImpl = async () => {
    exchangeCalled = true;
    return { ok: true, status: 200, json: {} };
  };
  const openBrowser = async (authUrl) => {
    const { redirectUri, state } = parseAuthUrl(authUrl);
    await hitCallback(redirectUri, { error: 'access_denied', state });
  };
  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(result.error, 'yt_oauth_denied');
  assert.equal(exchangeCalled, false);
});

test('a failed token exchange yields a typed error (no throw)', async () => {
  const fetchImpl = async () => ({ error: 'network', status: 0 });
  const openBrowser = async (authUrl) => {
    const { redirectUri, state } = parseAuthUrl(authUrl);
    await hitCallback(redirectUri, { code: 'CODE', state });
  };
  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(result.error, 'yt_token_exchange_failed');
});

test('a non-callback path does not consume the single-request budget', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: { access_token: 'AT' } });
  const openBrowser = async (authUrl) => {
    const { redirectUri, state } = parseAuthUrl(authUrl);
    const base = new URL(redirectUri);
    // Probe an unrelated path first (e.g. favicon) — should 404, not finish flow.
    const faviconUrl = `${base.protocol}//${base.host}/favicon.ico`;
    const probe = await hitCallback(faviconUrl, {});
    assert.equal(probe.status, 404);
    // Now the real callback still works.
    await hitCallback(redirectUri, { code: 'CODE', state });
  };
  const result = await loopback.runLoopbackFlow({ ...BASE_OPTS, openBrowser, fetchImpl, timeoutMs: 5000 });
  assert.equal(result.error, undefined);
  assert.equal(result.tokens.access_token, 'AT');
});

test('PKCE + state generators are well-formed and unique', () => {
  const s1 = loopback.generateState();
  const s2 = loopback.generateState();
  assert.notEqual(s1, s2);
  // 32 bytes base64url ≈ 43 chars, url-safe alphabet only.
  assert.match(s1, /^[A-Za-z0-9_-]+$/);
  assert.ok(s1.length >= 43);

  const { codeVerifier, codeChallenge, codeChallengeMethod } = loopback.generatePkce();
  assert.equal(codeChallengeMethod, 'S256');
  assert.match(codeVerifier, /^[A-Za-z0-9_-]+$/);
  assert.match(codeChallenge, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(codeVerifier, codeChallenge);

  // _statesMatch is constant-time-safe on equal length and false otherwise.
  assert.equal(loopback._statesMatch('abc', 'abc'), true);
  assert.equal(loopback._statesMatch('abc', 'abd'), false);
  assert.equal(loopback._statesMatch('abc', 'abcd'), false); // unequal length, no throw
  assert.equal(loopback._statesMatch('abc', ''), false);
  assert.equal(loopback._statesMatch('abc', null), false);
});
