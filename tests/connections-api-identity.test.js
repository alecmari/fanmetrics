'use strict';

// tests/connections-api-identity.test.js — WU-B11 completion wiring
//
// Covers:
//   1. resolveApiIdentity — the scraper-runner ↔ secret-store bridge that
//      supplies config.platform.{assetId,igUserId,pageId,openId} so the
//      official Graph/Display API scraper paths become reachable.
//      • strict artist linkage (entry.accountId must match — NEVER guesses
//        across artists; unlinked legacy entries are ignored)
//      • igUsername disambiguation for multiple IG assets on one artist
//      • honest null on ambiguity / missing store / bad input (never throws)
//   2. TikTok client live-API response mapping (fixtures captured from the
//      REAL endpoints on 2026-07-05, log_ids scrubbed):
//      • token endpoint signals errors IN-BAND (HTTP 200 + {error}) —
//        invalid_client → tt_not_configured, invalid_grant → tt_auth_required
//      • Display API 401 nests the code ({ error: { code } }) — must map to
//        tt_auth_required, not the generic tt_api_error
//   3. validateConnectionsClientSave canonicalizes instagram/facebook → meta
//      (the Connections card platform key) so "Save app credentials" persists.
//   4. validateConnectionsMetaSave accepts the optional accountId linkage and
//      handleMetaSave persists it on the entry.
//   5. TikTok OAuth completeFlow persists the artist accountId on the entry.
//
// NO live network calls — fetch is injected everywhere.

const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveApiIdentity } = require('../electron/connections/api-identity');
const tiktokClient = require('../electron/tiktok/client');
const { createTiktokOauth } = require('../electron/tiktok/oauth');
const { handleMetaSave } = require('../electron/connections/ipc-handlers');
const {
  validateConnectionsClientSave,
  validateConnectionsMetaSave,
} = require('../electron/shared/validate');

// ── Fixtures captured from LIVE endpoints (2026-07-05, secrets/log_ids scrubbed) ──

// POST https://open.tiktokapis.com/v2/oauth/token/ with a bad client key →
// HTTP **200** with an in-band error body (NOT a 4xx).
const FX_TT_TOKEN_INVALID_CLIENT = {
  ok: true,
  status: 200,
  json: {
    error: 'invalid_client',
    error_description: 'Client key or secret is incorrect.',
    log_id: 'SCRUBBED',
  },
};

// Same endpoint shape for a revoked/expired refresh token.
const FX_TT_TOKEN_INVALID_GRANT = {
  ok: true,
  status: 200,
  json: {
    error: 'invalid_grant',
    error_description: 'Refresh token is invalid or expired.',
    log_id: 'SCRUBBED',
  },
};

// GET https://open.tiktokapis.com/v2/user/info/ with a bad bearer → HTTP 401
// with the code NESTED under error.code.
const FX_TT_USERINFO_401 = {
  ok: false,
  status: 401,
  json: {
    data: {},
    error: {
      code: 'access_token_invalid',
      message: 'The access token is invalid or not found in the request.',
      log_id: 'SCRUBBED',
    },
  },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

const ARTIST_A = 'a622d8bb-0000-0000-0000-000000000001';
const ARTIST_B = '5e92973e-0000-0000-0000-000000000002';

function makeStore(blob) {
  return {
    isAvailable: () => true,
    getNamespace: (ns) => JSON.parse(JSON.stringify(blob[ns] || {})),
    getEntry: (ns, k) => (blob[ns] && blob[ns][k])
      ? JSON.parse(JSON.stringify(blob[ns][k])) : null,
    setEntry: async (ns, k, e) => { (blob[ns] = blob[ns] || {})[k] = JSON.parse(JSON.stringify(e)); },
    listKeys: (ns) => Object.keys(blob[ns] || {}).filter((k) => k !== 'client'),
    _blob: blob,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. resolveApiIdentity
// ─────────────────────────────────────────────────────────────────────────────

test('resolveApiIdentity: linked IG OAuth entry → { assetId, igUserId }', () => {
  const store = makeStore({
    meta: {
      'page-111': {
        source: 'oauth', pageAccessToken: 'tok', platform: 'instagram',
        igUserId: '178414000', igUsername: 'eliasthorne', pageId: 'page-111',
        accountId: ARTIST_A,
      },
    },
  });
  const id = resolveApiIdentity(
    { basePlatform: 'instagram', accountId: ARTIST_A, username: 'eliasthorne' },
    { secretStore: store },
  );
  assert.deepEqual(id, { assetId: 'page-111', igUserId: '178414000' });
});

test('resolveApiIdentity: STRICT artist linkage — another artist resolves null', () => {
  const store = makeStore({
    meta: {
      'page-111': {
        pageAccessToken: 'tok', platform: 'instagram',
        igUserId: '178414000', accountId: ARTIST_A,
      },
    },
  });
  const id = resolveApiIdentity(
    { basePlatform: 'instagram', accountId: ARTIST_B, username: 'deliamarsh' },
    { secretStore: store },
  );
  assert.equal(id, null, 'must NEVER hand artist A\'s asset to artist B');
});

test('resolveApiIdentity: unlinked legacy entry (no accountId) is ignored', () => {
  const store = makeStore({
    meta: {
      'page-111': { systemUserToken: 'tok', platform: 'instagram', igUserId: '1784' },
    },
  });
  const id = resolveApiIdentity(
    { basePlatform: 'instagram', accountId: ARTIST_A, username: 'eliasthorne' },
    { secretStore: store },
  );
  assert.equal(id, null, 'unlinked entries must not dispatch (legacy path preserved)');
});

test('resolveApiIdentity: two IG assets on one artist → igUsername disambiguates', () => {
  const store = makeStore({
    meta: {
      'page-111': {
        pageAccessToken: 'tok', platform: 'instagram', igUserId: '111',
        igUsername: 'eliasthorne', accountId: ARTIST_A,
      },
      'page-222': {
        pageAccessToken: 'tok', platform: 'instagram', igUserId: '222',
        igUsername: 'eliasthorne.second', accountId: ARTIST_A,
      },
    },
  });
  const id = resolveApiIdentity(
    { basePlatform: 'instagram', accountId: ARTIST_A, username: '@EliasThorne.Second' },
    { secretStore: store },
  );
  assert.deepEqual(id, { assetId: 'page-222', igUserId: '222' });

  // Ambiguous (no username hint) → honest null, never a guess.
  const ambiguous = resolveApiIdentity(
    { basePlatform: 'instagram', accountId: ARTIST_A },
    { secretStore: store },
  );
  assert.equal(ambiguous, null);
});

test('resolveApiIdentity: facebook entry → { assetId, pageId }; IG entry not matched', () => {
  const store = makeStore({
    meta: {
      'page-333': {
        pageAccessToken: 'tok', platform: 'facebook', pageId: 'page-333',
        accountId: ARTIST_A,
      },
      'page-111': {
        pageAccessToken: 'tok', platform: 'instagram', igUserId: '111',
        accountId: ARTIST_A,
      },
    },
  });
  const id = resolveApiIdentity(
    { basePlatform: 'facebook', accountId: ARTIST_A },
    { secretStore: store },
  );
  assert.deepEqual(id, { assetId: 'page-333', pageId: 'page-333' });
});

test('resolveApiIdentity: tiktok entry → { openId }; multiple → null', () => {
  const store = makeStore({
    tiktok: {
      client: { clientId: 'k', clientSecret: 's' },
      'open-id-1': { refreshToken: 'rt', accountId: ARTIST_A },
    },
  });
  assert.deepEqual(
    resolveApiIdentity({ basePlatform: 'tiktok', accountId: ARTIST_A }, { secretStore: store }),
    { openId: 'open-id-1' },
  );

  store._blob.tiktok['open-id-2'] = { refreshToken: 'rt2', accountId: ARTIST_A };
  assert.equal(
    resolveApiIdentity({ basePlatform: 'tiktok', accountId: ARTIST_A }, { secretStore: store }),
    null,
    'two linked open_ids with no disambiguator → honest null',
  );
});

test('resolveApiIdentity: never throws — bad input / throwing store → null', () => {
  assert.equal(resolveApiIdentity(null), null);
  assert.equal(resolveApiIdentity({}), null);
  assert.equal(
    resolveApiIdentity({ basePlatform: 'spotify', accountId: ARTIST_A }, { secretStore: makeStore({}) }),
    null,
  );
  const throwingStore = { getNamespace: () => { throw new Error('boom'); } };
  assert.equal(
    resolveApiIdentity({ basePlatform: 'instagram', accountId: ARTIST_A }, { secretStore: throwingStore }),
    null,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. TikTok client — live-API response mapping (in-band errors, nested codes)
// ─────────────────────────────────────────────────────────────────────────────

function ttStoreWithExpiredAccess() {
  return makeStore({
    tiktok: {
      client: { clientId: 'k', clientSecret: 's' },
      'open-1': {
        accessToken: 'stale', refreshToken: 'rt',
        accessExpiresAt: Date.now() - 1000,
        refreshExpiresAt: Date.now() + 86400000,
      },
    },
  });
}

test('tiktok client: token endpoint HTTP 200 + invalid_client → tt_not_configured', async () => {
  const res = await tiktokClient.getAccessToken('open-1', {
    secretStore: ttStoreWithExpiredAccess(),
    fetchImpl: async () => FX_TT_TOKEN_INVALID_CLIENT,
  });
  assert.deepEqual(res, { error: 'tt_not_configured' });
});

test('tiktok client: token endpoint HTTP 200 + invalid_grant → tt_auth_required', async () => {
  const res = await tiktokClient.getAccessToken('open-1', {
    secretStore: ttStoreWithExpiredAccess(),
    fetchImpl: async () => FX_TT_TOKEN_INVALID_GRANT,
  });
  assert.deepEqual(res, { error: 'tt_auth_required' });
});

test('tiktok client: user/info 401 with NESTED error.code → tt_auth_required', async () => {
  const store = makeStore({
    tiktok: {
      client: { clientId: 'k', clientSecret: 's' },
      'open-1': {
        accessToken: 'fresh', refreshToken: 'rt',
        accessExpiresAt: Date.now() + 3600000,
        refreshExpiresAt: Date.now() + 86400000,
      },
    },
  });
  const res = await tiktokClient.getUserStats('open-1', {
    secretStore: store,
    fetchImpl: async () => FX_TT_USERINFO_401,
  });
  assert.deepEqual(res, { error: 'tt_auth_required' });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. validateConnectionsClientSave — Meta sub-platform canonicalization
// ─────────────────────────────────────────────────────────────────────────────

test('clientSave validator: instagram/facebook canonicalize to meta namespace', () => {
  for (const p of ['instagram', 'facebook']) {
    const r = validateConnectionsClientSave({
      platform: p, clientId: 'app-id-1', clientSecret: 'app-secret-1',
    });
    assert.equal(r.platform, 'meta', `${p} must save into the shared meta.client slot`);
  }
  // Existing platforms unaffected.
  assert.equal(
    validateConnectionsClientSave({ platform: 'tiktok', clientId: 'a', clientSecret: 'b' }).platform,
    'tiktok',
  );
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'youtube', clientId: 'a', clientSecret: 'b' }),
    /platform must be one of/,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Meta save — optional accountId linkage persists on the entry
// ─────────────────────────────────────────────────────────────────────────────

test('validateConnectionsMetaSave: optional accountId accepted, absent → null', () => {
  const withIt = validateConnectionsMetaSave({
    assetId: 'page-1', igUserId: '111', token: 'tok123', accountId: ARTIST_A,
  });
  assert.equal(withIt.accountId, ARTIST_A);
  const without = validateConnectionsMetaSave({
    assetId: 'page-1', igUserId: '111', token: 'tok123',
  });
  assert.equal(without.accountId, null);
});

test('handleMetaSave: persists the accountId linkage on the secret entry', async () => {
  const store = makeStore({});
  await handleMetaSave(store, {
    platform: 'instagram', assetId: 'page-1', igUserId: '111',
    token: 'tok123', accountId: ARTIST_A,
  });
  assert.equal(store._blob.meta['page-1'].accountId, ARTIST_A);

  await handleMetaSave(store, {
    platform: 'facebook', assetId: 'page-2', pageId: 'page-2', token: 'tok456',
  });
  assert.equal(store._blob.meta['page-2'].accountId, null, 'no linkage sent → null, never undefined');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. TikTok OAuth completeFlow — accountId linkage persists on the entry
// ─────────────────────────────────────────────────────────────────────────────

test('tiktok completeFlow: persists flow.accountId on the stored entry', async () => {
  const store = makeStore({
    tiktok: { client: { clientId: 'k', clientSecret: 's' } },
  });
  const oauth = createTiktokOauth({
    secretStore: store,
    openBrowser: () => {},
    runLoopbackFlowImpl: async () => ({
      tokens: {
        access_token: 'at', refresh_token: 'rt', open_id: 'open-xyz',
        expires_in: 86400, refresh_expires_in: 31536000, scope: 'user.info.basic,video.list',
      },
    }),
    now: () => 1751700000000,
  });
  const { flowId } = await oauth.startFlow({ accountId: ARTIST_A });
  const done = await oauth.completeFlow({ flowId });
  assert.equal(done.openId, 'open-xyz');
  assert.equal(store._blob.tiktok['open-xyz'].accountId, ARTIST_A);

  // The resolver can now find it end-to-end.
  assert.deepEqual(
    resolveApiIdentity({ basePlatform: 'tiktok', accountId: ARTIST_A }, { secretStore: store }),
    { openId: 'open-xyz' },
  );
});
