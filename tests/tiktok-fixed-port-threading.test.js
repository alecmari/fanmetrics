'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CK-1 FIX 4 [verify] — TikTok Fixed-port setting threads exactly into the
// OAuth redirect construction.
//
// The owner registered a fixed port (e.g. 43817) in the TikTok developer
// portal's redirect-URI allowlist — TikTok's sandbox requires an EXACT match
// between the registered redirect_uri and the one sent in both the
// authorization request and the token exchange. A mismatch (wrong port, or
// falling back to an OS-assigned ephemeral port because the typed value never
// reached the server) fails the flow with no useful error from TikTok's side.
//
// This test drives the REAL loopback server end-to-end (binds 127.0.0.1 on
// the exact requested port) through the full renderer → validator →
// tiktok/oauth.js → loopback-oauth.js chain, and asserts:
//   1. connections-tiktok-oauth-start (renderer handler) reads the typed
//      fixed-port field and parses it into startPayload.fixedPort (an int).
//   2. validateTiktokOauthStart accepts it and forwards it unchanged.
//   3. tiktok/oauth.js's startFlow threads it into the loopback opts.port.
//   4. The loopback server actually BINDS to that exact port (not an
//      ephemeral fallback).
//   5. The SAME port appears in the authorization URL's redirect_uri AND the
//      token-exchange body's redirect_uri (TikTok's exact-match requirement).
// No fix was needed here — this is a regression-pinning test per the brief's
// "if fine, add a regression test" instruction.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');

const { validateTiktokOauthStart } = require('../electron/shared/validate.js');
const { createTiktokOauth } = require('../electron/tiktok/oauth.js');

// Grab an OS-assigned free port, then release it immediately — used as a
// stand-in for the owner's registered fixed port (avoids hardcoding a real
// port number that might be busy in CI).
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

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

const GOOD_TT_CLIENT = { clientId: 'client-key-123', clientSecret: 'client-secret-456' };
function makeTiktokStore(tiktokNamespace) {
  const data = { tiktok: tiktokNamespace || {} };
  return {
    isAvailable: () => true,
    getNamespace(ns) { return JSON.parse(JSON.stringify(data[ns] || {})); },
    async setEntry(ns, key, entry) { if (!data[ns]) data[ns] = {}; data[ns][key] = entry; },
    _raw: data,
  };
}

// ── 1: renderer handler parses/forwards the typed port ──────────────────────

test('FIX 4: connections-tiktok-oauth-start parses the typed Fixed-port field into an integer startPayload.fixedPort', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const port = await getFreePort();

  const inputs = {
    clientId: { dataset: { connField: 'clientId' }, value: 'ck' },
    clientSecret: { dataset: { connField: 'clientSecret' }, value: 'cs' },
    fixedPort: { dataset: { connField: 'fixedPort' }, value: String(port) },
  };
  const card = {
    dataset: { platform: 'tiktok', accountId: 'openid-1' },
    querySelector(sel) {
      const m = /\[data-conn-field="([^"]+)"\]/.exec(sel);
      return m ? inputs[m[1]] || null : null;
    },
  };
  const target = { dataset: { accountId: 'openid-1' }, closest: (sel) => (sel === '.conn-card' ? card : null) };

  const priorDocument = global.document;
  const priorCSS = global.CSS;
  global.CSS = { escape: (s) => String(s) };
  global.document = {
    querySelector(sel) {
      const pm = /\.conn-card\[data-platform="([^"]*)"\]\[data-account-id="([^"]*)"\]/.exec(sel);
      if (!pm) return null;
      return card.dataset.platform === pm[1] && card.dataset.accountId === pm[2] ? card : null;
    },
  };

  let capturedStartPayload = null;
  const priorWindow = global.window;
  global.window = {
    api: {
      connections: {
        async clientSave() { return { connected: false }; },
        async tiktokOauthStart(payload) { capturedStartPayload = payload; return { flowId: 'flow-x' }; },
        async tiktokOauthComplete() { return { ok: true }; },
      },
    },
  };

  try {
    await actions['connections-tiktok-oauth-start'](target, { activeArtistId: 'artist-1', notice: null, _render: () => {} });
  } finally {
    global.document = priorDocument;
    global.CSS = priorCSS;
    global.window = priorWindow;
  }

  assert.ok(capturedStartPayload, 'tiktokOauthStart must have been called');
  assert.equal(capturedStartPayload.fixedPort, port, 'FIX 4: the typed port must reach the start payload as an integer, matching the field value exactly');
  assert.equal(typeof capturedStartPayload.fixedPort, 'number');
});

// ── 2-5: full real-server round trip through validate → startFlow → loopback ─

test('FIX 4: a validated fixedPort threads unchanged through startFlow into a REAL bound server, and matches in both the auth URL and the token exchange', async () => {
  const port = await getFreePort();

  const clean = validateTiktokOauthStart({ accountId: 'acc-real', fixedPort: port });
  assert.equal(clean.fixedPort, port, 'validator must forward the exact port unchanged');

  let authUrlSeen = null;
  let exchangeBody = null;
  const openBrowser = async (authUrl) => {
    authUrlSeen = authUrl;
    const u = new URL(authUrl);
    const redirectUri = u.searchParams.get('redirect_uri');
    const state = u.searchParams.get('state');
    await hitCallback(redirectUri, { code: 'AUTH_CODE', state });
  };
  const fetchImpl = async (url, options) => {
    exchangeBody = new URLSearchParams(options.body);
    return { ok: true, status: 200, json: { access_token: 'AT', refresh_token: 'RT', open_id: 'oid-1' } };
  };

  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    openBrowser,
    fetchImpl,
  });

  const started = await oauth.startFlow({ accountId: clean.accountId, fixedPort: clean.fixedPort });
  assert.ok(started.flowId, `startFlow must succeed: ${JSON.stringify(started)}`);

  const completed = await oauth.completeFlow({ flowId: started.flowId });
  assert.deepEqual(completed, { openId: 'oid-1' }, `completeFlow must succeed end-to-end: ${JSON.stringify(completed)}`);

  assert.ok(authUrlSeen, 'the browser must have been opened with the authorize URL');
  const authRedirect = new URL(authUrlSeen).searchParams.get('redirect_uri');
  assert.equal(
    new URL(authRedirect).port, String(port),
    `FIX 4: the server must bind to the EXACT requested fixed port (got redirect_uri=${authRedirect}, wanted port=${port})`,
  );

  assert.ok(exchangeBody, 'the token exchange must have been called');
  const exchangeRedirect = exchangeBody.get('redirect_uri');
  assert.equal(
    exchangeRedirect, authRedirect,
    'FIX 4: the SAME redirect_uri (same port) must be echoed in both the authorize URL and the token-exchange body — TikTok requires an exact match',
  );
});

test('FIX 4: without a fixedPort, the server falls back to an OS-assigned ephemeral port (no regression to the default path)', async () => {
  let authUrlSeen = null;
  const openBrowser = async (authUrl) => {
    authUrlSeen = authUrl;
    const u = new URL(authUrl);
    const redirectUri = u.searchParams.get('redirect_uri');
    const state = u.searchParams.get('state');
    await hitCallback(redirectUri, { code: 'AUTH_CODE', state });
  };
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    openBrowser,
    fetchImpl: async () => ({ ok: true, status: 200, json: { access_token: 'AT', refresh_token: 'RT', open_id: 'oid-2' } }),
  });

  const started = await oauth.startFlow({ accountId: 'acc-ephemeral' });
  assert.ok(started.flowId);
  await oauth.completeFlow({ flowId: started.flowId });

  const redirect = new URL(authUrlSeen).searchParams.get('redirect_uri');
  assert.ok(Number(new URL(redirect).port) > 0, 'must still bind to SOME port when no fixedPort is given');
});
