'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// B7 — Connections OAuth: Meta Phase C + TikTok sandbox flow
//
// Coverage:
//   VALIDATORS
//     validateMetaOauthStart — bad platform / proto-pollution / key id
//     validateMetaOauthSave  — proto-pollution / isKey flowId+pageId+accountId
//     validateTiktokOauthStart — bad accountId / invalid fixedPort / valid fixedPort
//     validateOauthFlowId    — bad/absent flowId
//     validateConnectionsClientSave — now accepts 'meta' and 'tiktok' as platform
//   HANDLER STATUS
//     _metaStatusForAsset — pageAccessToken entry → connected:true (Phase C fix)
//     _metaStatusForAsset — systemUserToken entry still → connected:true
//     _metaStatusForAsset — no credential → connected:false
//   TIKTOK OAUTH MODULE
//     startFlow — no client → tt_oauth_no_client
//     startFlow — secrets unavailable → tt_secrets_unavailable
//     startFlow — returns flowId
//     completeFlow — unknown flow → tt_oauth_unknown_flow
//     completeFlow — loopback error maps to typed code
//     completeFlow — declined → tt_oauth_declined
//     completeFlow — state mismatch → tt_oauth_state_mismatch
//     completeFlow — incomplete token (no open_id) → tt_oauth_incomplete_token
//     completeFlow — persists entry at tiktok[openId]
//     completeFlow — token shape (refreshToken, accessToken, accessExpiresAt, scopes)
//     cancelFlow — idempotent, removes flow record
//     fixedPort passthrough — runLoopbackFlowImpl receives opts.port
//     authorize URL is the TikTok authorize endpoint
//     extraAuthParams include client_key
//     extraTokenParams include client_key + client_secret
//   IPC CONTRACT ↔ PRELOAD PARITY
//     All 7 new CONNECTIONS channels match between contract and preload mirror
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

// ── Validators ────────────────────────────────────────────────────────────────
const {
  validateMetaOauthStart,
  validateMetaOauthSave,
  validateTiktokOauthStart,
  validateOauthFlowId,
  validateConnectionsClientSave,
} = require('../electron/shared/validate');

test('validateMetaOauthStart: accepts facebook + accountId', () => {
  const r = validateMetaOauthStart({ platform: 'facebook', accountId: 'acc-123' });
  assert.equal(r.platform, 'facebook');
  assert.equal(r.accountId, 'acc-123');
});

test('validateMetaOauthStart: accepts instagram + accountId', () => {
  const r = validateMetaOauthStart({ platform: 'instagram', accountId: 'acc-456' });
  assert.equal(r.platform, 'instagram');
});

test('validateMetaOauthStart: rejects unknown platform', () => {
  assert.throws(
    () => validateMetaOauthStart({ platform: 'twitter', accountId: 'acc-1' }),
    /platform must be/,
  );
});

test('validateMetaOauthStart: rejects missing platform', () => {
  assert.throws(
    () => validateMetaOauthStart({ accountId: 'acc-1' }),
    /platform must be/,
  );
});

test('validateMetaOauthStart: rejects proto-pollution on payload', () => {
  const payload = { platform: 'facebook', accountId: 'acc-1' };
  Object.defineProperty(payload, '__proto__', { value: {}, enumerable: true });
  assert.throws(() => validateMetaOauthStart(payload), /Forbidden/);
});

test('validateMetaOauthStart: rejects proto-pollution accountId (__proto__)', () => {
  assert.throws(
    () => validateMetaOauthStart({ platform: 'facebook', accountId: '__proto__' }),
    /may not be/,
  );
});

test('validateMetaOauthSave: accepts valid payload', () => {
  const r = validateMetaOauthSave({ flowId: 'flow-abc', pageId: 'page-1', accountId: 'acc-1' });
  assert.equal(r.flowId, 'flow-abc');
  assert.equal(r.pageId, 'page-1');
  assert.equal(r.accountId, 'acc-1');
});

test('validateMetaOauthSave: rejects missing flowId', () => {
  assert.throws(
    () => validateMetaOauthSave({ pageId: 'page-1', accountId: 'acc-1' }),
    /flowId/,
  );
});

test('validateMetaOauthSave: rejects proto-pollution flowId', () => {
  assert.throws(
    () => validateMetaOauthSave({ flowId: '__proto__', pageId: 'p', accountId: 'a' }),
    /may not be/,
  );
});

test('validateTiktokOauthStart: accepts valid accountId', () => {
  const r = validateTiktokOauthStart({ accountId: 'acc-tt-1' });
  assert.equal(r.accountId, 'acc-tt-1');
  assert.equal(r.fixedPort, undefined);
});

test('validateTiktokOauthStart: accepts valid fixedPort', () => {
  const r = validateTiktokOauthStart({ accountId: 'acc-tt-1', fixedPort: 8765 });
  assert.equal(r.fixedPort, 8765);
});

test('validateTiktokOauthStart: rejects fixedPort 0', () => {
  assert.throws(
    () => validateTiktokOauthStart({ accountId: 'a', fixedPort: 0 }),
    /fixedPort/,
  );
});

test('validateTiktokOauthStart: rejects fixedPort > 65535', () => {
  assert.throws(
    () => validateTiktokOauthStart({ accountId: 'a', fixedPort: 70000 }),
    /fixedPort/,
  );
});

test('validateTiktokOauthStart: rejects proto-pollution accountId', () => {
  assert.throws(
    () => validateTiktokOauthStart({ accountId: '__proto__' }),
    /may not be/,
  );
});

test('validateOauthFlowId: accepts valid flowId', () => {
  const r = validateOauthFlowId({ flowId: 'f-abc-123' });
  assert.equal(r.flowId, 'f-abc-123');
});

test('validateOauthFlowId: rejects missing flowId', () => {
  assert.throws(() => validateOauthFlowId({}), /flowId/);
});

test('validateOauthFlowId: rejects non-object', () => {
  assert.throws(() => validateOauthFlowId('flowId'), /Invalid/);
});

test('validateConnectionsClientSave: now accepts platform=meta', () => {
  const r = validateConnectionsClientSave({
    platform: 'meta',
    clientId: 'app-id-123',
    clientSecret: 'app-secret-xyz',
  });
  assert.equal(r.platform, 'meta');
  assert.equal(r.clientId, 'app-id-123');
});

test('validateConnectionsClientSave: now accepts platform=tiktok', () => {
  const r = validateConnectionsClientSave({
    platform: 'tiktok',
    clientId: 'tt-client-key',
    clientSecret: 'tt-client-secret',
  });
  assert.equal(r.platform, 'tiktok');
});

test('validateConnectionsClientSave: still rejects unknown platform', () => {
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'youtube', clientId: 'x', clientSecret: 'y' }),
    /platform must be one of/,
  );
});

// ── _metaStatusForAsset: OAuth entry recognition ─────────────────────────────

const { _metaStatusForAsset } = require('../electron/connections/ipc-handlers');

function makeSecretStore(entries = {}) {
  return {
    getEntry(ns, key) {
      return (entries[ns] && entries[ns][key]) ? JSON.parse(JSON.stringify(entries[ns][key])) : null;
    },
    getNamespace(ns) { return entries[ns] ? JSON.parse(JSON.stringify(entries[ns])) : {}; },
    listKeys(ns) { return Object.keys(entries[ns] || {}).filter(k => k !== 'client'); },
    isAvailable() { return true; },
  };
}

test('_metaStatusForAsset: OAuth entry (pageAccessToken) → connected:true', () => {
  const store = makeSecretStore({
    meta: {
      'page-111': {
        source: 'oauth',
        pageAccessToken: 'PAGE-TOK-111',
        platform: 'facebook',
        connectedAt: 1000,
        grantedScopes: ['pages_show_list'],
      },
    },
  });
  const dto = _metaStatusForAsset(store, 'page-111');
  assert.equal(dto.connected, true);
  assert.equal(dto.platform, 'facebook');
  assert.deepEqual(dto.scopes, ['pages_show_list']);
});

test('_metaStatusForAsset: systemUserToken entry → connected:true (unchanged behavior)', () => {
  const store = makeSecretStore({
    meta: {
      'asset-222': {
        systemUserToken: 'SUT-222',
        platform: 'instagram',
        connectedAt: 2000,
        scopes: ['read_insights'],
      },
    },
  });
  const dto = _metaStatusForAsset(store, 'asset-222');
  assert.equal(dto.connected, true);
  assert.equal(dto.platform, 'instagram');
});

test('_metaStatusForAsset: no credential → connected:false', () => {
  const store = makeSecretStore({ meta: {} });
  const dto = _metaStatusForAsset(store, 'nonexistent');
  assert.equal(dto.connected, false);
});

test('_metaStatusForAsset: entry with neither systemUserToken nor pageAccessToken → connected:false', () => {
  const store = makeSecretStore({
    meta: {
      'page-333': { platform: 'facebook', connectedAt: 3000 },
    },
  });
  const dto = _metaStatusForAsset(store, 'page-333');
  assert.equal(dto.connected, false);
});

// ── TikTok OAuth module ───────────────────────────────────────────────────────

const { createTiktokOauth, TT_AUTHORIZE_URL, TT_TOKEN_URL, TT_SCOPE } = require('../electron/tiktok/oauth');

// Fake secret store for tiktok tests.
function makeTiktokStore({ client, available = true, entries = {} } = {}) {
  const ns = { ...entries };
  if (client) ns.client = client;
  const data = { tiktok: ns };
  return {
    isAvailable() { return available; },
    getNamespace(name) { return data[name] ? JSON.parse(JSON.stringify(data[name])) : {}; },
    setEntry: async (namespace, key, entry) => {
      if (!data[namespace]) data[namespace] = {};
      data[namespace][key] = JSON.parse(JSON.stringify(entry));
    },
    _data: data,
  };
}

const GOOD_TT_CLIENT = { clientId: 'tt-client-key', clientSecret: 'tt-client-secret' };

function makeLoopbackOk(tokenOverrides = {}) {
  return async (opts) => {
    if (typeof opts.openBrowser === 'function') {
      await Promise.resolve(opts.openBrowser(opts.authorizeUrl || 'https://tiktok.com/auth'));
    }
    return {
      tokens: {
        access_token: 'tt-access-tok',
        refresh_token: 'tt-refresh-tok',
        open_id: 'tt-open-id-123',
        expires_in: 86400,
        refresh_expires_in: 31536000,
        scope: TT_SCOPE,
        ...tokenOverrides,
      },
    };
  };
}

test('TikTok startFlow: no client creds → tt_oauth_no_client', async () => {
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore(),
    runLoopbackFlowImpl: makeLoopbackOk(),
    openBrowser: () => {},
  });
  const r = await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(r.error, 'tt_oauth_no_client');
});

test('TikTok startFlow: secrets unavailable → tt_secrets_unavailable', async () => {
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT, available: false }),
    runLoopbackFlowImpl: makeLoopbackOk(),
    openBrowser: () => {},
  });
  const r = await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(r.error, 'tt_secrets_unavailable');
});

test('TikTok startFlow: valid creds → returns flowId', async () => {
  let capturedLoopbackOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => {
      capturedLoopbackOpts = opts;
      return { tokens: { access_token: 'a', refresh_token: 'r', open_id: 'oid-1' } };
    },
    openBrowser: () => {},
  });
  const r = await oauth.startFlow({ accountId: 'acc-1' });
  assert.ok(typeof r.flowId === 'string' && r.flowId.length > 0, 'flowId returned');
});

test('TikTok startFlow: authorize URL uses TT_AUTHORIZE_URL', async () => {
  let capturedOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { tokens: { refresh_token: 'r', open_id: 'oid' } }; },
    openBrowser: () => {},
  });
  await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(capturedOpts && capturedOpts.authorizeUrl, TT_AUTHORIZE_URL);
});

test('TikTok startFlow: token URL uses TT_TOKEN_URL', async () => {
  let capturedOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { tokens: { refresh_token: 'r', open_id: 'oid' } }; },
    openBrowser: () => {},
  });
  await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(capturedOpts && capturedOpts.tokenUrl, TT_TOKEN_URL);
});

test('TikTok startFlow: extraAuthParams include client_key', async () => {
  let capturedOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { tokens: { refresh_token: 'r', open_id: 'oid' } }; },
    openBrowser: () => {},
  });
  await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(capturedOpts && capturedOpts.extraAuthParams && capturedOpts.extraAuthParams.client_key, GOOD_TT_CLIENT.clientId);
});

test('TikTok startFlow: extraTokenParams include client_key and client_secret', async () => {
  let capturedOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { tokens: { refresh_token: 'r', open_id: 'oid' } }; },
    openBrowser: () => {},
  });
  await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(capturedOpts.extraTokenParams.client_key, GOOD_TT_CLIENT.clientId);
  assert.equal(capturedOpts.extraTokenParams.client_secret, GOOD_TT_CLIENT.clientSecret);
});

test('TikTok startFlow: fixedPort passed to loopback helper', async () => {
  let capturedOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { tokens: { refresh_token: 'r', open_id: 'oid' } }; },
    openBrowser: () => {},
  });
  await oauth.startFlow({ accountId: 'acc-1', fixedPort: 8765 });
  assert.equal(capturedOpts && capturedOpts.port, 8765);
});

test('TikTok startFlow: no fixedPort → loopback opts.port is undefined', async () => {
  let capturedOpts = null;
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { tokens: { refresh_token: 'r', open_id: 'oid' } }; },
    openBrowser: () => {},
  });
  await oauth.startFlow({ accountId: 'acc-1' });
  assert.equal(capturedOpts && capturedOpts.port, undefined);
});

test('TikTok completeFlow: unknown flowId → tt_oauth_unknown_flow', async () => {
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: makeLoopbackOk(),
    openBrowser: () => {},
  });
  const r = await oauth.completeFlow({ flowId: 'no-such-flow' });
  assert.equal(r.error, 'tt_oauth_unknown_flow');
});

test('TikTok completeFlow: declined → tt_oauth_declined', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({
    secretStore: store,
    runLoopbackFlowImpl: async () => ({ error: 'tt_oauth_denied' }),
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const r = await oauth.completeFlow({ flowId });
  assert.equal(r.error, 'tt_oauth_declined');
});

test('TikTok completeFlow: state mismatch → tt_oauth_state_mismatch', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({
    secretStore: store,
    runLoopbackFlowImpl: async () => ({ error: 'tt_oauth_state_mismatch' }),
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const r = await oauth.completeFlow({ flowId });
  assert.equal(r.error, 'tt_oauth_state_mismatch');
});

test('TikTok completeFlow: missing open_id → tt_oauth_incomplete_token', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({
    secretStore: store,
    runLoopbackFlowImpl: async () => ({ tokens: { access_token: 'a', refresh_token: 'r' } }),
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const r = await oauth.completeFlow({ flowId });
  assert.equal(r.error, 'tt_oauth_incomplete_token');
});

test('TikTok completeFlow: missing refresh_token → tt_oauth_incomplete_token', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({
    secretStore: store,
    runLoopbackFlowImpl: async () => ({ tokens: { access_token: 'a', open_id: 'oid-1' } }),
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const r = await oauth.completeFlow({ flowId });
  assert.equal(r.error, 'tt_oauth_incomplete_token');
});

test('TikTok completeFlow: success → returns openId', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({ secretStore: store, runLoopbackFlowImpl: makeLoopbackOk(), openBrowser: () => {}, now: () => 5000 });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const r = await oauth.completeFlow({ flowId });
  assert.equal(r.error, undefined);
  assert.equal(r.openId, 'tt-open-id-123');
});

test('TikTok completeFlow: persists entry at tiktok[openId]', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({ secretStore: store, runLoopbackFlowImpl: makeLoopbackOk(), openBrowser: () => {}, now: () => 1000 });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const { openId } = await oauth.completeFlow({ flowId });
  assert.equal(openId, 'tt-open-id-123');
  const persisted = store._data.tiktok[openId];
  assert.ok(persisted, 'entry persisted');
  assert.equal(typeof persisted.refreshToken, 'string');
  assert.ok(persisted.refreshToken, 'refreshToken stored');
  assert.equal(typeof persisted.accessExpiresAt, 'number');
  assert.ok(Array.isArray(persisted.scopes), 'scopes stored');
});

test('TikTok completeFlow: entry shape matches _tiktokStatusForOpenId expectations', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({ secretStore: store, runLoopbackFlowImpl: makeLoopbackOk(), openBrowser: () => {}, now: () => 2000 });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  const { openId } = await oauth.completeFlow({ flowId });
  const entry = store._data.tiktok[openId];
  // _tiktokStatusForOpenId checks entry.refreshToken
  assert.ok(entry.refreshToken, 'refreshToken present');
  // typeof accessExpiresAt
  assert.equal(typeof entry.accessExpiresAt, 'number');
  assert.ok(entry.accessExpiresAt > 0);
  // scopes array
  assert.ok(Array.isArray(entry.scopes) && entry.scopes.length > 0);
  // openId stored in entry
  assert.equal(entry.openId, openId);
});

test('TikTok cancelFlow: idempotent — returns ok:true even for unknown flowId', async () => {
  const oauth = createTiktokOauth({
    secretStore: makeTiktokStore({ client: GOOD_TT_CLIENT }),
    runLoopbackFlowImpl: makeLoopbackOk(),
    openBrowser: () => {},
  });
  const r = oauth.cancelFlow({ flowId: 'nonexistent' });
  assert.equal(r.ok, true);
});

test('TikTok cancelFlow: removes the in-memory flow record (completeFlow after cancel → unknown_flow)', async () => {
  const store = makeTiktokStore({ client: GOOD_TT_CLIENT });
  const oauth = createTiktokOauth({ secretStore: store, runLoopbackFlowImpl: makeLoopbackOk(), openBrowser: () => {} });
  const { flowId } = await oauth.startFlow({ accountId: 'acc-1' });
  oauth.cancelFlow({ flowId });
  const r = await oauth.completeFlow({ flowId });
  assert.equal(r.error, 'tt_oauth_unknown_flow');
});

// ── IPC contract ↔ preload mirror parity ─────────────────────────────────────

test('CONNECTIONS contract ↔ preload: all 7 new OAuth channels match', () => {
  // Load the raw contract strings
  const { CHANNELS } = require('../electron/ipc-contract');
  const C = CHANNELS.CONNECTIONS;

  // Re-derive the const C from preload by reading the file and extracting the
  // CONNECTIONS block. Simpler: just compare the string values from the contract
  // against the channel strings we expect (which are also in preload).
  const expected = {
    META_OAUTH_START:     'connections:meta:oauth:start',
    META_OAUTH_PAGES:     'connections:meta:oauth:pages',
    META_OAUTH_SAVE:      'connections:meta:oauth:save',
    META_OAUTH_CANCEL:    'connections:meta:oauth:cancel',
    TIKTOK_OAUTH_START:    'connections:tiktok:oauth:start',
    TIKTOK_OAUTH_COMPLETE: 'connections:tiktok:oauth:complete',
    TIKTOK_OAUTH_CANCEL:   'connections:tiktok:oauth:cancel',
  };

  for (const [key, val] of Object.entries(expected)) {
    assert.equal(
      C[key],
      val,
      `CHANNELS.CONNECTIONS.${key} should equal '${val}'`,
    );
  }
});

test('CONNECTIONS preload mirror: all 7 new channels present in preload const C', () => {
  // Read the preload source and verify the 7 strings appear in the CONNECTIONS block.
  const preloadSrc = require('fs').readFileSync(
    require('path').join(__dirname, '../electron/preload.js'),
    'utf8',
  );
  const channels = [
    'connections:meta:oauth:start',
    'connections:meta:oauth:pages',
    'connections:meta:oauth:save',
    'connections:meta:oauth:cancel',
    'connections:tiktok:oauth:start',
    'connections:tiktok:oauth:complete',
    'connections:tiktok:oauth:cancel',
  ];
  for (const ch of channels) {
    assert.ok(
      preloadSrc.includes(`'${ch}'`),
      `preload.js should contain '${ch}'`,
    );
  }
});

test('CONNECTIONS preload surface: metaOauthStart/Pages/Save/Cancel wrappers present', () => {
  const preloadSrc = require('fs').readFileSync(
    require('path').join(__dirname, '../electron/preload.js'),
    'utf8',
  );
  const wrappers = ['metaOauthStart', 'metaOauthPages', 'metaOauthSave', 'metaOauthCancel',
    'tiktokOauthStart', 'tiktokOauthComplete', 'tiktokOauthCancel'];
  for (const w of wrappers) {
    assert.ok(preloadSrc.includes(w), `preload.js should contain surface wrapper '${w}'`);
  }
});
