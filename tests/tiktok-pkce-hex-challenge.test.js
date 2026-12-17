'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// TikTok desktop Login Kit — PKCE code_challenge must be HEX-encoded SHA256.
//
// TikTok's "Login Kit for Desktop" documentation: "Create the code challenge by
// hashing the code verifier using hex encoding of SHA256", with the sample
// `CryptoJS.SHA256(code_verifier).toString(CryptoJS.enc.Hex)`. RFC 7636 (and
// every other provider we connect to) uses base64url instead. With the
// base64url form the browser authorization appears to succeed and the token
// exchange then fails in-band — the failure the owner would see as "The TikTok
// sign-in didn't complete."
//
// These pins drive the REAL loopback server end-to-end through
// tiktok/oauth.js → loopback-oauth.js and assert, from the outside:
//   1. the authorization URL carries a 64-char lowercase-hex code_challenge;
//   2. it equals hex(SHA256(code_verifier)) of the verifier that later reaches
//      the token exchange body (the two halves agree, as TikTok will check);
//   3. the verifier stays inside TikTok's unreserved charset + 43–128 length;
//   4. the default (no option) and Meta's flow still emit RFC base64url —
//      nothing but TikTok moved.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

const loopback = require('../electron/connectors/loopback-oauth.js');
const {
  createTiktokOauth,
  TT_PKCE_CHALLENGE_ENCODING,
} = require('../electron/tiktok/oauth.js');

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const B64URL_SHA256 = /^[A-Za-z0-9_-]{43}$/;
const TT_UNRESERVED = /^[A-Za-z0-9\-._~]{43,128}$/;

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}
function sha256B64url(s) {
  return loopback._base64url(crypto.createHash('sha256').update(s).digest());
}

function hitCallback(redirectUri, query) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, String(v));
  return new Promise((resolve, reject) => {
    const req = http.get(u.toString(), (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
  });
}

function makeTiktokStore() {
  const data = { tiktok: { client: { clientId: 'ck-test', clientSecret: 'cs-test' } } };
  return {
    isAvailable: () => true,
    getNamespace(ns) { return JSON.parse(JSON.stringify(data[ns] || {})); },
    async setEntry(ns, key, entry) { if (!data[ns]) data[ns] = {}; data[ns][key] = entry; },
    _raw: data,
  };
}

// ── generatePkce unit pins ───────────────────────────────────────────────────

test('generatePkce({challengeEncoding:"hex"}) emits hex(SHA256(verifier)); default stays RFC base64url', () => {
  const hex = loopback.generatePkce({ challengeEncoding: 'hex' });
  assert.match(hex.codeChallenge, HEX_SHA256, 'hex challenge must be 64 lowercase hex chars');
  assert.equal(hex.codeChallenge, sha256Hex(hex.codeVerifier));
  assert.equal(hex.codeChallengeMethod, 'S256');
  assert.match(hex.codeVerifier, TT_UNRESERVED, 'verifier must satisfy TikTok charset + 43–128 length');

  const dflt = loopback.generatePkce();
  assert.match(dflt.codeChallenge, B64URL_SHA256, 'default challenge must remain base64url');
  assert.equal(dflt.codeChallenge, sha256B64url(dflt.codeVerifier));

  // An unknown encoding never silently changes a standards-conformant provider.
  const bogus = loopback.generatePkce({ challengeEncoding: 'base32' });
  assert.match(bogus.codeChallenge, B64URL_SHA256);
  assert.deepEqual([...loopback.PKCE_CHALLENGE_ENCODINGS], ['base64url', 'hex']);
});

test('TikTok pins its flow to the hex encoding', () => {
  assert.equal(TT_PKCE_CHALLENGE_ENCODING, 'hex');
});

// ── end-to-end: real loopback server, TikTok module, captured both halves ──

test('TikTok startFlow: the auth URL code_challenge is hex(SHA256) of the verifier sent to the token exchange', async () => {
  let authUrl = null;
  let tokenBody = null;

  const fetchImpl = async (url, init) => {
    tokenBody = new URLSearchParams(String(init.body));
    return {
      ok: true,
      status: 200,
      json: {
        access_token: 'at', refresh_token: 'rt', open_id: 'open-1',
        expires_in: 86400, refresh_expires_in: 31536000,
        scope: 'user.info.basic,user.info.stats,video.list', token_type: 'Bearer',
      },
    };
  };

  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore(),
    fetchImpl,
    openBrowser: (u) => { authUrl = u; },
    now: () => 1_700_000_000_000,
  });

  const started = await oauth.startFlow({ accountId: 'artist-mel' });
  assert.ok(started.flowId, `startFlow must return a flowId, got ${JSON.stringify(started)}`);

  // The opener fires once the server is bound — wait for it.
  for (let i = 0; i < 200 && !authUrl; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.ok(authUrl, 'authorization URL must have been handed to the browser opener');

  const u = new URL(authUrl);
  const challenge = u.searchParams.get('code_challenge');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(challenge, HEX_SHA256, 'TikTok must receive a HEX code_challenge, not base64url');
  assert.equal(u.searchParams.get('client_key'), 'ck-test');
  assert.match(u.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

  const status = await hitCallback(u.searchParams.get('redirect_uri'), {
    code: 'auth-code-xyz', state: u.searchParams.get('state'),
  });
  assert.equal(status, 200);

  const done = await oauth.completeFlow({ flowId: started.flowId });
  assert.deepEqual(done, { openId: 'open-1' });

  assert.ok(tokenBody, 'token exchange must have been attempted');
  const verifier = tokenBody.get('code_verifier');
  assert.match(verifier, TT_UNRESERVED);
  assert.equal(challenge, sha256Hex(verifier),
    'the challenge TikTok stored must equal hex(SHA256) of the verifier we later send — otherwise the exchange is rejected');
  assert.equal(tokenBody.get('redirect_uri'), u.searchParams.get('redirect_uri'));
  assert.equal(tokenBody.get('client_key'), 'ck-test');
});

// ── regression guard: nobody else moved ─────────────────────────────────────

test('runLoopbackFlow without pkceChallengeEncoding still emits RFC 7636 base64url (Meta/YouTube unchanged)', async () => {
  let authUrl = null;
  let tokenBody = null;
  const flow = loopback.runLoopbackFlow({
    errorPrefix: 'meta',
    authorizeUrl: 'https://example.invalid/authorize',
    tokenUrl: 'https://example.invalid/token',
    clientId: 'meta-client',
    openBrowser: (u) => { authUrl = u; },
    fetchImpl: async (_url, init) => {
      tokenBody = new URLSearchParams(String(init.body));
      return { ok: true, status: 200, json: { access_token: 'x' } };
    },
    timeoutMs: 5000,
  });
  for (let i = 0; i < 200 && !authUrl; i += 1) await new Promise((r) => setTimeout(r, 5));
  const u = new URL(authUrl);
  const challenge = u.searchParams.get('code_challenge');
  assert.match(challenge, B64URL_SHA256);
  await hitCallback(u.searchParams.get('redirect_uri'), { code: 'c', state: u.searchParams.get('state') });
  const result = await flow;
  assert.ok(result.tokens);
  assert.equal(challenge, sha256B64url(tokenBody.get('code_verifier')));
});
