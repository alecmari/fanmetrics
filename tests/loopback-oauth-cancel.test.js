'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CK-1 FIX 3 — cancel leaves the loopback http.Server listening.
//
// meta/oauth.js's cancelFlow and tiktok/oauth.js's cancelFlow used to only
// zero the in-memory flow record (or, for TikTok, just delete the map entry).
// The actual http.Server created inside runLoopbackFlow's closure was never
// told about the cancel — it kept listening on 127.0.0.1 until it received a
// callback request, errored, or hit its own 5-minute timeout. A suspended
// `await flow.loopbackPromise` (e.g. inside connections-tiktok-oauth-start's
// single await chain) could "revive" a stale, already-dismissed panel minutes
// later.
//
// Fix: runLoopbackFlow now accepts an optional `abortSignal`. meta/oauth.js
// and tiktok/oauth.js each create one AbortController per flow, thread its
// signal in, and cancelFlow calls controller.abort() — which closes the
// server and settles the pending promise immediately. Both cancelFlow
// implementations are idempotent.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const loopback = require('../electron/connectors/loopback-oauth');

function hitCallback(redirectUri, query) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(query || {})) {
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

function parseAuthUrl(authUrl) {
  const u = new URL(authUrl);
  return { redirectUri: u.searchParams.get('redirect_uri'), state: u.searchParams.get('state') };
}

const BASE_OPTS = {
  errorPrefix: 'yt',
  authorizeUrl: 'https://accounts.example.com/o/oauth2/auth',
  tokenUrl: 'https://oauth2.example.com/token',
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  scope: 'read',
};

// ── runLoopbackFlow: abortSignal support (the primitive) ────────────────────

test('FIX 3: aborting mid-flight resolves the promise immediately with a typed cancelled error', async () => {
  const controller = new AbortController();
  let authUrlSeen = null;
  const openBrowser = (authUrl) => { authUrlSeen = authUrl; }; // never hits the callback

  const flowPromise = loopback.runLoopbackFlow({
    ...BASE_OPTS, openBrowser, fetchImpl: async () => ({ ok: true, json: {} }),
    timeoutMs: 5 * 60 * 1000, // long — must NOT be what resolves this
    abortSignal: controller.signal,
  });

  // Give the server a tick to actually bind before cancelling.
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(authUrlSeen, 'sanity: the flow must have started (opened the browser) before cancel');

  const start = Date.now();
  controller.abort();
  const result = await flowPromise;
  const elapsed = Date.now() - start;

  assert.equal(result.error, 'yt_oauth_cancelled');
  assert.ok(elapsed < 2000, `FIX 3: cancel must settle near-instantly, not wait for the 5-minute timeout (took ${elapsed}ms)`);
});

test('FIX 3: aborting closes the server — a callback request after cancel is refused, not accepted', async () => {
  const controller = new AbortController();
  let redirectUri = null;
  const openBrowser = (authUrl) => {
    redirectUri = parseAuthUrl(authUrl).redirectUri;
  };

  const flowPromise = loopback.runLoopbackFlow({
    ...BASE_OPTS, openBrowser, fetchImpl: async () => ({ ok: true, json: {} }),
    timeoutMs: 5 * 60 * 1000,
    abortSignal: controller.signal,
  });

  await new Promise((r) => setTimeout(r, 20));
  controller.abort();
  await flowPromise;

  let refused = false;
  try {
    await hitCallback(redirectUri, { code: 'late', state: 'late' });
  } catch (e) {
    refused = e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET');
  }
  assert.ok(refused, 'FIX 3: the server must actually be closed after cancel — no dangling listener');
});

test('FIX 3: double-abort is idempotent — no throw, no second resolution attempt', async () => {
  const controller = new AbortController();
  const openBrowser = () => {};
  const flowPromise = loopback.runLoopbackFlow({
    ...BASE_OPTS, openBrowser, fetchImpl: async () => ({ ok: true, json: {} }),
    timeoutMs: 5 * 60 * 1000,
    abortSignal: controller.signal,
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotThrow(() => controller.abort());
  assert.doesNotThrow(() => controller.abort()); // AbortController itself already no-ops a repeat abort
  const result = await flowPromise;
  assert.equal(result.error, 'yt_oauth_cancelled');
});

test('FIX 3: a flow that completes normally is unaffected by abortSignal support (no signal fired)', async () => {
  const controller = new AbortController();
  const openBrowser = async (authUrl) => {
    const { redirectUri, state } = parseAuthUrl(authUrl);
    await hitCallback(redirectUri, { code: 'CODE', state });
  };
  const result = await loopback.runLoopbackFlow({
    ...BASE_OPTS, openBrowser,
    fetchImpl: async () => ({ ok: true, status: 200, json: { access_token: 'AT' } }),
    timeoutMs: 5000,
    abortSignal: controller.signal,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.tokens.access_token, 'AT');

  // Aborting AFTER the flow already settled must be a harmless no-op.
  assert.doesNotThrow(() => controller.abort());
});

test('FIX 3: an already-aborted signal at call time settles immediately without opening the browser', async () => {
  const controller = new AbortController();
  controller.abort();
  let browserOpened = false;
  const openBrowser = () => { browserOpened = true; };

  const result = await loopback.runLoopbackFlow({
    ...BASE_OPTS, openBrowser, fetchImpl: async () => ({ ok: true, json: {} }),
    timeoutMs: 5000,
    abortSignal: controller.signal,
  });

  assert.equal(result.error, 'yt_oauth_cancelled');
  assert.equal(browserOpened, false, 'a pre-cancelled flow must never open the browser for a dead flow');
});

// ── meta/oauth.js cancelFlow — abort actually reaches the server ────────────

test('FIX 3 (meta): cancelFlow aborts the underlying loopback server (server closes; no stale revival)', async () => {
  const { createMetaOauth } = require('../electron/meta/oauth.js');

  let redirectUri = null;
  const openBrowser = (authUrl) => { redirectUri = parseAuthUrl(authUrl).redirectUri; };
  const fakeSecretStore = {
    isAvailable: () => true,
    getNamespace: () => ({ client: { appId: 'app-id', appSecret: 'app-secret' } }),
  };
  const oauth = createMetaOauth({ secretStore: fakeSecretStore, openBrowser });

  const started = await oauth.startFlow({ platform: 'instagram', accountId: 'acc-1' });
  assert.ok(started.flowId, `startFlow must succeed: ${JSON.stringify(started)}`);

  // Give the server a tick to bind before cancelling.
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(redirectUri, 'sanity: the loopback server must have bound and opened the browser');

  const cancelled = oauth.cancelFlow({ flowId: started.flowId });
  assert.deepEqual(cancelled, { ok: true });

  let refused = false;
  try {
    await hitCallback(redirectUri, { code: 'late', state: 'late' });
  } catch (e) {
    refused = e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET');
  }
  assert.ok(refused, 'FIX 3: meta cancelFlow must close the actual loopback server, not just the flow record');
});

test('FIX 3 (meta): cancelFlow is idempotent — cancelling twice never throws', async () => {
  const { createMetaOauth } = require('../electron/meta/oauth.js');
  const fakeSecretStore = {
    isAvailable: () => true,
    getNamespace: () => ({ client: { appId: 'app-id', appSecret: 'app-secret' } }),
  };
  const oauth = createMetaOauth({ secretStore: fakeSecretStore, openBrowser: () => {} });

  const started = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-2' });
  assert.ok(started.flowId);

  assert.doesNotThrow(() => oauth.cancelFlow({ flowId: started.flowId }));
  assert.doesNotThrow(() => oauth.cancelFlow({ flowId: started.flowId })); // flow already gone
  assert.doesNotThrow(() => oauth.cancelFlow({ flowId: 'never-existed' }));
});

// ── tiktok/oauth.js cancelFlow — abort actually reaches the server ──────────

test('FIX 3 (tiktok): cancelFlow aborts the underlying loopback server', async () => {
  const { createTiktokOauth } = require('../electron/tiktok/oauth.js');

  let redirectUri = null;
  const openBrowser = (authUrl) => { redirectUri = parseAuthUrl(authUrl).redirectUri; };
  const fakeSecretStore = {
    isAvailable: () => true,
    getNamespace: () => ({ client: { clientId: 'ck', clientSecret: 'cs' } }),
  };
  const oauth = createTiktokOauth({ secretStore: fakeSecretStore, openBrowser });

  const started = await oauth.startFlow({ accountId: 'acc-1' });
  assert.ok(started.flowId, `startFlow must succeed: ${JSON.stringify(started)}`);

  await new Promise((r) => setTimeout(r, 20));
  assert.ok(redirectUri, 'sanity: the loopback server must have bound and opened the browser');

  const cancelled = oauth.cancelFlow({ flowId: started.flowId });
  assert.deepEqual(cancelled, { ok: true });

  let refused = false;
  try {
    await hitCallback(redirectUri, { code: 'late', state: 'late' });
  } catch (e) {
    refused = e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET');
  }
  assert.ok(refused, 'FIX 3: tiktok cancelFlow must close the actual loopback server, not just delete the map entry');
});

test('FIX 3 (tiktok): cancelFlow is idempotent — cancelling twice, or an unknown flowId, never throws', async () => {
  const { createTiktokOauth } = require('../electron/tiktok/oauth.js');
  const fakeSecretStore = {
    isAvailable: () => true,
    getNamespace: () => ({ client: { clientId: 'ck', clientSecret: 'cs' } }),
  };
  const oauth = createTiktokOauth({ secretStore: fakeSecretStore, openBrowser: () => {} });

  const started = await oauth.startFlow({ accountId: 'acc-1' });
  assert.ok(started.flowId);

  assert.doesNotThrow(() => oauth.cancelFlow({ flowId: started.flowId }));
  assert.doesNotThrow(() => oauth.cancelFlow({ flowId: started.flowId }));
  assert.doesNotThrow(() => oauth.cancelFlow({ flowId: 'never-existed' }));
});

test('FIX 3 (tiktok): a suspended completeFlow await settles promptly (not minutes later) after cancel', async () => {
  const { createTiktokOauth } = require('../electron/tiktok/oauth.js');
  const fakeSecretStore = {
    isAvailable: () => true,
    getNamespace: () => ({ client: { clientId: 'ck', clientSecret: 'cs' } }),
  };
  const oauth = createTiktokOauth({ secretStore: fakeSecretStore, openBrowser: () => {} });

  const started = await oauth.startFlow({ accountId: 'acc-1' });
  assert.ok(started.flowId);

  // Mirrors handlers.js: the renderer's single await chain is mid-flight on
  // completeFlow when the user clicks Cancel.
  const completePromise = oauth.completeFlow({ flowId: started.flowId });

  await new Promise((r) => setTimeout(r, 20));
  const start = Date.now();
  oauth.cancelFlow({ flowId: started.flowId });
  const result = await completePromise;
  const elapsed = Date.now() - start;

  assert.ok(result && result.error, 'a cancelled completeFlow must resolve with a typed error, not hang');
  assert.ok(elapsed < 2000, `FIX 3: must settle promptly, not wait out the 5-minute flow timeout (took ${elapsed}ms)`);
});
