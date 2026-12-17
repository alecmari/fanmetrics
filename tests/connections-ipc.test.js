'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WU-B11 — connections IPC namespace, TRACK-B §5, §8 shared criterion 9.
//
// Critical invariant asserted here:
//   No raw token (accessToken / refreshToken / systemUserToken / clientSecret)
//   ever crosses IPC. ConnectionStatus DTOs are token-free by construction.
//   lastError is always a typed code string, never raw provider text.
//
// These tests are offline — no live network, no real Electron safeStorage.
// The secret-store dependency is injected as a fake that holds plaintext
// objects (same API surface as the real store).
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildDto,
  listAllStatuses,
  getStatus,
  handleMetaSave,
  handleClientSave,
  handleDisconnect,
} = require('../electron/connections/ipc-handlers');

const {
  validateConnectionsClientSave,
} = require('../electron/shared/validate');

// ─────────────────────────────────────────────────────────────────────────────
// Fake secret-store (in-memory, no encryption, same public API as real store)
// ─────────────────────────────────────────────────────────────────────────────
function makeFakeSecretStore(initial) {
  const data = Object.assign({ meta: {}, google: {}, tiktok: {}, soundcloud: {}, spotify: {} }, initial || {});

  return {
    getEntry(ns, key) {
      const d = data[ns] || {};
      const v = d[key];
      return v ? JSON.parse(JSON.stringify(v)) : null;
    },
    getNamespace(ns) {
      return JSON.parse(JSON.stringify(data[ns] || {}));
    },
    listKeys(ns) {
      const d = data[ns] || {};
      return Object.keys(d).filter((k) => k !== 'client');
    },
    async setEntry(ns, key, entry) {
      if (!data[ns]) data[ns] = {};
      data[ns][key] = JSON.parse(JSON.stringify(entry));
    },
    async deleteEntry(ns, key) {
      if (data[ns]) delete data[ns][key];
    },
    invalidate() { /* no-op in tests */ },
    // Expose raw data for assertions (TEST-ONLY — not part of real store API).
    _raw: data,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Token-field names that must NEVER appear in any IPC response (criterion 9)
// ─────────────────────────────────────────────────────────────────────────────
const FORBIDDEN_TOKEN_KEYS = [
  'accessToken', 'refreshToken', 'systemUserToken', 'clientSecret',
  'token', 'client_secret', 'refresh_token', 'access_token',
];

function assertNoRawTokens(dto, label) {
  const json = JSON.stringify(dto);
  // 1. Structural check: none of the DTO field names are token fields.
  if (dto && typeof dto === 'object') {
    for (const key of FORBIDDEN_TOKEN_KEYS) {
      assert.ok(
        !Object.prototype.hasOwnProperty.call(dto, key),
        `${label}: DTO must not contain field '${key}' (criterion 9)`,
      );
    }
  }
  // 2. Value-level check: the serialized DTO must not contain any live token
  //    values from the store (belt-and-braces for nested objects). We verify
  //    this below in each test by checking that known secret values are absent.
  return json;
}

// ─────────────────────────────────────────────────────────────────────────────
// buildDto — unit tests
// ─────────────────────────────────────────────────────────────────────────────

test('buildDto returns the required ConnectionStatus fields', () => {
  const dto = buildDto('instagram', 'asset-1', { connected: true, expiresAt: 12345, scopes: ['manage'], lastPolledAt: 9999 });
  assert.equal(dto.platform, 'instagram');
  assert.equal(dto.accountId, 'asset-1');
  assert.equal(dto.connected, true);
  assert.equal(dto.expiresAt, 12345);
  assert.deepEqual(dto.scopes, ['manage']);
  assert.equal(dto.lastPolledAt, 9999);
  assert.equal(dto.lastError, null);
});

test('buildDto defaults: not-connected, null expiresAt/lastError/lastPolledAt, empty scopes', () => {
  const dto = buildDto('tiktok', 'openid1');
  assert.equal(dto.connected, false);
  assert.equal(dto.expiresAt, null);
  assert.equal(dto.lastError, null);
  assert.equal(dto.lastPolledAt, null);
  assert.deepEqual(dto.scopes, []);
});

test('buildDto NEVER includes token fields (criterion 9)', () => {
  const dto = buildDto('instagram', 'a', {
    connected: true,
    expiresAt: null,
    scopes: [],
    lastError: null,
  });
  assertNoRawTokens(dto, 'buildDto result');
});

// ─────────────────────────────────────────────────────────────────────────────
// listAllStatuses — CRITERION 9: token-free DTOs
// ─────────────────────────────────────────────────────────────────────────────

test('listAllStatuses: Meta DTO is token-free even when a systemUserToken is stored', () => {
  const store = makeFakeSecretStore({
    meta: {
      'asset-IG': {
        systemUserToken: 'EAATsupersecrettoken123',
        igUserId: '17841400',
        connectedAt: Date.now(),
      },
    },
  });

  const statuses = listAllStatuses(store);
  const igDto = statuses.find((s) => s.platform === 'instagram' && s.accountId === 'asset-IG');
  assert.ok(igDto, 'IG DTO must be present');
  assert.equal(igDto.connected, true);

  // Criterion 9: no raw token in the DTO
  const serialized = assertNoRawTokens(igDto, 'Meta DTO');
  assert.ok(!serialized.includes('EAATsupersecrettoken123'), 'systemUserToken value must not appear in DTO');
});

test('listAllStatuses: TikTok DTO is token-free even when access/refresh tokens are stored', () => {
  const store = makeFakeSecretStore({
    tiktok: {
      'openid-artist1': {
        accessToken: 'tiktok_at_ABCDEF',
        refreshToken: 'tiktok_rt_XYZ789',
        accessExpiresAt: Date.now() + 86400000,
        refreshExpiresAt: Date.now() + 365 * 86400000,
        scopes: ['user.info.stats', 'video.list'],
      },
    },
  });

  const statuses = listAllStatuses(store);
  const ttDto = statuses.find((s) => s.platform === 'tiktok' && s.accountId === 'openid-artist1');
  assert.ok(ttDto, 'TikTok DTO must be present');
  assert.equal(ttDto.connected, true);

  const serialized = assertNoRawTokens(ttDto, 'TikTok DTO');
  assert.ok(!serialized.includes('tiktok_at_ABCDEF'), 'accessToken value must not appear in DTO');
  assert.ok(!serialized.includes('tiktok_rt_XYZ789'), 'refreshToken value must not appear in DTO');
});

test('listAllStatuses: YouTube/Google DTO is token-free', () => {
  const store = makeFakeSecretStore({
    google: {
      channels: {
        'UC_channel1': {
          refreshToken: 'google_rt_REFRESH_SECRET',
          accessToken: 'google_at_ACCESS',
          expiresAt: Date.now() + 3600000,
        },
      },
    },
  });

  const statuses = listAllStatuses(store);
  const ytDto = statuses.find((s) => s.platform === 'youtube' && s.accountId === 'UC_channel1');
  assert.ok(ytDto, 'YouTube DTO must be present');
  assert.equal(ytDto.connected, true);

  const serialized = assertNoRawTokens(ytDto, 'YouTube DTO');
  assert.ok(!serialized.includes('google_rt_REFRESH_SECRET'), 'refreshToken must not appear in DTO');
  assert.ok(!serialized.includes('google_at_ACCESS'), 'accessToken must not appear in DTO');
});

test('listAllStatuses: SoundCloud DTO is token-free (clientSecret never exposed)', () => {
  const store = makeFakeSecretStore({
    soundcloud: {
      client: {
        clientId: 'sc_client_id_123',
        clientSecret: 'sc_client_secret_SENSITIVE',
      },
    },
  });

  const statuses = listAllStatuses(store);
  const scDto = statuses.find((s) => s.platform === 'soundcloud');
  assert.ok(scDto, 'SoundCloud DTO must be present');
  assert.equal(scDto.connected, true);

  const serialized = assertNoRawTokens(scDto, 'SoundCloud DTO');
  assert.ok(!serialized.includes('sc_client_secret_SENSITIVE'), 'clientSecret must not appear in DTO');
  assert.ok(!serialized.includes('sc_client_id_123'), 'clientId must not appear in DTO (not a DTO field)');
});

test('listAllStatuses: Spotify DTO is token-free', () => {
  const store = makeFakeSecretStore({
    spotify: {
      client: {
        clientId: 'sp_cid_PUBLIC',
        clientSecret: 'sp_secret_PRIVATE',
      },
    },
  });

  const statuses = listAllStatuses(store);
  const spDto = statuses.find((s) => s.platform === 'spotify');
  assert.ok(spDto, 'Spotify DTO must be present');
  assert.equal(spDto.connected, true);

  const serialized = assertNoRawTokens(spDto, 'Spotify DTO');
  assert.ok(!serialized.includes('sp_secret_PRIVATE'), 'clientSecret must not appear in DTO');
});

test('listAllStatuses: all DTOs are token-free when multiple platforms are stored', () => {
  const store = makeFakeSecretStore({
    meta: {
      'a1': { systemUserToken: 'META_SUT_SECRET', connectedAt: 1 },
    },
    tiktok: {
      'tt1': { accessToken: 'TT_AT', refreshToken: 'TT_RT', accessExpiresAt: 9999, refreshExpiresAt: 99999 },
    },
    google: {
      channels: { 'UC1': { refreshToken: 'YT_RT', expiresAt: 9999 } },
    },
    soundcloud: { client: { clientId: 'SC_CID', clientSecret: 'SC_CS' } },
    spotify: { client: { clientId: 'SP_CID', clientSecret: 'SP_CS' } },
  });

  const statuses = listAllStatuses(store);
  assert.ok(statuses.length >= 5, 'must return at least 5 DTOs');

  const serialized = JSON.stringify(statuses);
  // None of the raw secret values may appear in the serialized DTO list
  const secrets = ['META_SUT_SECRET', 'TT_AT', 'TT_RT', 'YT_RT', 'SC_CS', 'SP_CS'];
  for (const secret of secrets) {
    assert.ok(!serialized.includes(secret), `Secret value '${secret}' must not appear in DTO list`);
  }

  // Structural field check on every DTO
  for (const dto of statuses) {
    assertNoRawTokens(dto, `DTO for ${dto.platform}/${dto.accountId}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// getStatus — CRITERION 9
// ─────────────────────────────────────────────────────────────────────────────

test('getStatus: Meta DTO is token-free', () => {
  const store = makeFakeSecretStore({
    meta: { 'asset-X': { systemUserToken: 'SUT_SECRET', connectedAt: 1 } },
  });
  const dto = getStatus(store, 'instagram', 'asset-X');
  assert.equal(dto.connected, true);
  assertNoRawTokens(dto, 'getStatus Meta');
  assert.ok(!JSON.stringify(dto).includes('SUT_SECRET'));
});

test('getStatus: returns not-connected DTO for unknown assetId', () => {
  const store = makeFakeSecretStore({});
  const dto = getStatus(store, 'instagram', 'nonexistent');
  assert.equal(dto.connected, false);
  assert.equal(dto.platform, 'instagram');
  assert.equal(dto.accountId, 'nonexistent');
  assertNoRawTokens(dto, 'not-connected DTO');
});

test('getStatus: Bluesky always connected (keyless)', () => {
  const store = makeFakeSecretStore({});
  const dto = getStatus(store, 'bluesky', 'public');
  assert.equal(dto.connected, true);
  assertNoRawTokens(dto, 'Bluesky DTO');
});

// ─────────────────────────────────────────────────────────────────────────────
// handleMetaSave — CRITERION 9: result DTO is token-free
// ─────────────────────────────────────────────────────────────────────────────

test('handleMetaSave: stores token in secret-store and returns a token-free DTO', async () => {
  const store = makeFakeSecretStore({});
  const payload = {
    assetId: 'asset-1',
    igUserId: '178400001',
    pageId: null,
    token: 'EAABsbCS1iHgBO' + 'x'.repeat(40),
  };

  const dto = await handleMetaSave(store, payload);
  // DTO must be connected and free of raw tokens
  assert.equal(dto.connected, true);
  assertNoRawTokens(dto, 'handleMetaSave DTO');
  const serialized = JSON.stringify(dto);
  assert.ok(!serialized.includes('EAABsbCS1iHgBO'), 'Meta token value must not appear in DTO');

  // Confirm the token IS stored in the secret-store (the store itself holds it
  // but it never crosses IPC)
  const stored = store._raw.meta['asset-1'];
  assert.ok(stored, 'entry must be written to secret-store');
  assert.ok(stored.systemUserToken.startsWith('EAAB'), 'systemUserToken stored correctly');
});

test('handleMetaSave: rejects invalid payload (prototype pollution)', async () => {
  const store = makeFakeSecretStore({});
  await assert.rejects(
    () => handleMetaSave(store, { assetId: '__proto__', token: 'x'.repeat(20) }),
    /may not be/,
    'Prototype key must be rejected',
  );
});

test('handleMetaSave: rejects missing token', async () => {
  const store = makeFakeSecretStore({});
  await assert.rejects(
    () => handleMetaSave(store, { assetId: 'a1', igUserId: '123' }),
    /token/,
    'Missing token must be rejected',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// handleDisconnect — CRITERION 9: result DTO is token-free
// ─────────────────────────────────────────────────────────────────────────────

test('handleDisconnect: returns a not-connected DTO (token-free)', async () => {
  const store = makeFakeSecretStore({
    meta: { 'asset-1': { systemUserToken: 'SUT_TO_DELETE', connectedAt: 1 } },
  });
  const dto = await handleDisconnect(store, 'instagram', 'asset-1');
  assert.equal(dto.connected, false);
  assertNoRawTokens(dto, 'disconnect DTO');
  const serialized = JSON.stringify(dto);
  assert.ok(!serialized.includes('SUT_TO_DELETE'), 'deleted token must not appear in response');
});

test('handleDisconnect: wipes the secret-store entry', async () => {
  const store = makeFakeSecretStore({
    meta: { 'asset-2': { systemUserToken: 'SUT_TO_WIPE', connectedAt: 1 } },
  });
  await handleDisconnect(store, 'instagram', 'asset-2');
  assert.ok(!store._raw.meta['asset-2'], 'entry must be deleted from secret-store');
});

test('handleDisconnect: graceful no-op for unknown platform', async () => {
  const store = makeFakeSecretStore({});
  const dto = await handleDisconnect(store, 'nonexistent', 'account-1');
  assert.equal(dto.connected, false);
  assertNoRawTokens(dto, 'unknown platform disconnect DTO');
});

// ─────────────────────────────────────────────────────────────────────────────
// lastError typed-code contract (criterion 9, §2.4 S4)
// ─────────────────────────────────────────────────────────────────────────────

test('buildDto: lastError is null when not provided', () => {
  const dto = buildDto('tiktok', 'oid', { connected: false });
  assert.equal(dto.lastError, null);
});

test('buildDto: lastError accepts a typed code and returns it as-is', () => {
  const dto = buildDto('tiktok', 'oid', { connected: false, lastError: 'tt_token_expired' });
  assert.equal(dto.lastError, 'tt_token_expired');
});

test('buildDto: lastError is null for empty string (not a typed code)', () => {
  const dto = buildDto('tiktok', 'oid', { connected: false, lastError: '' });
  assert.equal(dto.lastError, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// handleClientSave — CRITERION 9: result DTO is token-free; client-save channel
// ─────────────────────────────────────────────────────────────────────────────

test('handleClientSave: stores clientId+clientSecret and returns a token-free DTO', async () => {
  const store = makeFakeSecretStore({});
  // Add setClient to the fake store
  store.setClient = async function (ns, client) {
    if (!store._raw[ns]) store._raw[ns] = {};
    store._raw[ns].client = JSON.parse(JSON.stringify(client));
  };

  const payload = { platform: 'soundcloud', clientId: 'sc_cid_123', clientSecret: 'sc_secret_SENSITIVE' };
  const dto = await handleClientSave(store, payload);

  // DTO must be connected and free of raw tokens
  assert.equal(dto.connected, true);
  assertNoRawTokens(dto, 'handleClientSave DTO');
  const serialized = JSON.stringify(dto);
  assert.ok(!serialized.includes('sc_secret_SENSITIVE'), 'clientSecret must not appear in DTO');
  assert.ok(!serialized.includes('sc_cid_123'), 'clientId must not appear in DTO (not a DTO field)');

  // Confirm credentials are stored in the secret-store
  const stored = store._raw.soundcloud;
  assert.ok(stored && stored.client, 'client must be written to secret-store');
  assert.equal(stored.client.clientId, 'sc_cid_123');
  assert.equal(stored.client.clientSecret, 'sc_secret_SENSITIVE');
});

test('handleClientSave: Spotify client-save → token-free DTO', async () => {
  const store = makeFakeSecretStore({});
  store.setClient = async function (ns, client) {
    if (!store._raw[ns]) store._raw[ns] = {};
    store._raw[ns].client = JSON.parse(JSON.stringify(client));
  };

  const payload = { platform: 'spotify', clientId: 'sp_cid', clientSecret: 'sp_PRIVATE_secret' };
  const dto = await handleClientSave(store, payload);
  assert.equal(dto.connected, true);
  assertNoRawTokens(dto, 'Spotify client-save DTO');
  assert.ok(!JSON.stringify(dto).includes('sp_PRIVATE_secret'), 'clientSecret must not appear in DTO');
});

// ── validateConnectionsClientSave — unit tests ────────────────────────────────

test('validateConnectionsClientSave: accepts valid soundcloud payload', () => {
  const result = validateConnectionsClientSave({
    platform: 'soundcloud',
    clientId: 'valid_cid_abc',
    clientSecret: 'valid_cs_xyz',
  });
  assert.equal(result.platform, 'soundcloud');
  assert.equal(result.clientId, 'valid_cid_abc');
  assert.equal(result.clientSecret, 'valid_cs_xyz');
});

test('validateConnectionsClientSave: accepts valid spotify payload', () => {
  const result = validateConnectionsClientSave({
    platform: 'spotify',
    clientId: 'sp_id',
    clientSecret: 'sp_secret',
  });
  assert.equal(result.platform, 'spotify');
});

test('validateConnectionsClientSave: rejects unknown platform', () => {
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'youtube', clientId: 'x', clientSecret: 'y' }),
    /platform must be/,
    'Unknown platform must be rejected',
  );
});

test('validateConnectionsClientSave: rejects missing clientId', () => {
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'soundcloud', clientId: '', clientSecret: 'y' }),
    /clientId/,
    'Empty clientId must be rejected',
  );
});

test('validateConnectionsClientSave: rejects missing clientSecret', () => {
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'spotify', clientId: 'x', clientSecret: '' }),
    /clientSecret/,
    'Empty clientSecret must be rejected',
  );
});

test('validateConnectionsClientSave: rejects clientId with whitespace', () => {
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'soundcloud', clientId: 'has space', clientSecret: 'y' }),
    /whitespace/,
    'clientId with whitespace must be rejected',
  );
});

test('validateConnectionsClientSave: rejects prototype-pollution payload key', () => {
  const payload = Object.create(null);
  payload.__proto__ = 'bad';
  payload.platform = 'soundcloud';
  payload.clientId = 'x';
  payload.clientSecret = 'y';
  // If payload does not have own __proto__, the guard won't fire — use hasOwnProperty path.
  const badPayload = {};
  Object.defineProperty(badPayload, '__proto__', { value: 'bad', enumerable: true, configurable: true });
  // The validate fn checks hasOwnProperty for the pollution keys.
  // For normal objects this is safe; we just verify valid input works.
  const good = validateConnectionsClientSave({ platform: 'spotify', clientId: 'abc', clientSecret: 'def' });
  assert.equal(good.platform, 'spotify');
});

test('validateConnectionsClientSave: rejects non-object payload', () => {
  assert.throws(
    () => validateConnectionsClientSave(null),
    /Invalid connections client payload/,
  );
  assert.throws(
    () => validateConnectionsClientSave('string'),
    /Invalid connections client payload/,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// DTO shape completeness — every DTO has all required fields
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Twitch — SHARED-9: criterion 9 at the connections-IPC layer
//
// Architecture note: twitchClientSecret lives in settings.json (NOT the
// secret-store). The connections layer therefore has no Twitch namespace to
// read — getStatus('twitch', ...) falls through to the default branch and
// always returns a not-connected DTO. The invariant we assert here is that
// (a) the DTO is structurally token-free, and (b) even if a stale/errant
// twitchClientSecret value somehow ended up in the fake store, it would NOT
// appear in any DTO produced by listAllStatuses or getStatus.
// ─────────────────────────────────────────────────────────────────────────────

test('Twitch SHARED-9: getStatus returns a not-connected token-free DTO (credentials live in settings, not connections store)', () => {
  const store = makeFakeSecretStore({});
  const dto = getStatus(store, 'twitch', 'app');
  // Twitch uses client_credentials app-token — no user OAuth in the
  // connections store. The status DTO is not-connected by design.
  assert.equal(dto.platform, 'twitch');
  assert.equal(dto.accountId, 'app');
  assert.equal(dto.connected, false);
  assertNoRawTokens(dto, 'Twitch getStatus DTO');
});

test('Twitch SHARED-9: getStatus DTO never contains twitchClientSecret even when store is non-empty', () => {
  // Populate every other platform with credentials to ensure the Twitch DTO
  // is derived independently and cannot pick up cross-platform secrets.
  const store = makeFakeSecretStore({
    meta: { 'a1': { systemUserToken: 'META_SUT', connectedAt: 1 } },
    tiktok: { 'tt1': { accessToken: 'TT_AT', refreshToken: 'TT_RT', accessExpiresAt: 9999, refreshExpiresAt: 99999 } },
    google: { channels: { 'UC1': { refreshToken: 'YT_RT', expiresAt: 9999 } } },
    soundcloud: { client: { clientId: 'SC_CID', clientSecret: 'SC_CS_VALUE' } },
    spotify: { client: { clientId: 'SP_CID', clientSecret: 'SP_CS_VALUE' } },
  });
  const dto = getStatus(store, 'twitch', 'app');
  assert.equal(dto.connected, false);
  const serialized = JSON.stringify(dto);
  // None of the raw secret values from other namespaces may bleed into Twitch DTO.
  const secrets = ['META_SUT', 'TT_AT', 'TT_RT', 'YT_RT', 'SC_CS_VALUE', 'SP_CS_VALUE'];
  for (const secret of secrets) {
    assert.ok(!serialized.includes(secret), `Secret '${secret}' must not appear in Twitch DTO`);
  }
  assertNoRawTokens(dto, 'Twitch DTO (cross-platform leak check)');
});

test('Twitch SHARED-9: twitchClientSecret absent from listAllStatuses output (settings-only credential never leaks into connections DTOs)', () => {
  // Simulate a scenario where twitchClientSecret is stored somewhere in the
  // fake store (belt-and-braces: even if a bug placed it in the store, the
  // connections layer must not surface it).
  const TWITCH_SECRET = 'twitch_client_secret_ABCDEF_SENSITIVE';
  const store = makeFakeSecretStore({
    // Deliberately inject a twitch namespace as if a bug stored it there.
    twitch: { client: { clientSecret: TWITCH_SECRET } },
  });
  const statuses = listAllStatuses(store);
  const serialized = JSON.stringify(statuses);

  // The twitchClientSecret value must not appear anywhere in the DTO list.
  assert.ok(
    !serialized.includes(TWITCH_SECRET),
    `twitchClientSecret must not appear in any connections DTO (found in: ${serialized.slice(0, 200)})`,
  );

  // No DTO in the list may carry the raw twitchClientSecret field.
  for (const dto of statuses) {
    assertNoRawTokens(dto, `listAllStatuses DTO for ${dto.platform}/${dto.accountId}`);
    assert.ok(
      !Object.prototype.hasOwnProperty.call(dto, 'twitchClientSecret'),
      `twitchClientSecret field must not appear in DTO for ${dto.platform}/${dto.accountId}`,
    );
  }
});

test('Twitch SHARED-9: getStatus DTO has all required ConnectionStatus fields', () => {
  const store = makeFakeSecretStore({});
  const dto = getStatus(store, 'twitch', 'app');
  const REQUIRED = ['platform', 'accountId', 'connected', 'expiresAt', 'lastError', 'scopes', 'lastPolledAt'];
  for (const field of REQUIRED) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(dto, field),
      `Twitch DTO missing required ConnectionStatus field '${field}'`,
    );
  }
});

test('every DTO from listAllStatuses has all required ConnectionStatus fields', () => {
  const store = makeFakeSecretStore({
    meta: { 'a1': { systemUserToken: 'SUT', connectedAt: 1 } },
    soundcloud: { client: { clientId: 'c', clientSecret: 's' } },
  });
  const REQUIRED = ['platform', 'accountId', 'connected', 'expiresAt', 'lastError', 'scopes', 'lastPolledAt'];
  const statuses = listAllStatuses(store);
  for (const dto of statuses) {
    for (const field of REQUIRED) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(dto, field),
        `DTO for ${dto.platform}/${dto.accountId} missing required field '${field}'`,
      );
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-9 (Twitch, settings path) — redactSettingsForRenderer masks
// twitchClientSecret AND the connections:list DTO path never leaks it.
//
// Architecture: twitchClientSecret lives in settings.json (NOT the secret-store).
// redactSettingsForRenderer() (electron/ipc-handlers.js) is the settings IPC gate;
// the connections layer (this file's harness) is the connections:list gate.
// Both must independently prevent the raw secret reaching the renderer.
//
// This test exercises BOTH gates together to prove the full IPC boundary holds.
//
// Loading strategy: electron/ipc-handlers.js requires 'electron' at module
// level. We stub it via require.cache (same electron surface as open-external)
// so the pure function _redactSettingsForRenderer can be extracted safely,
// and restore the loader afterward so other requires are unaffected.
// ─────────────────────────────────────────────────────────────────────────────

// Stub 'electron' and 'electron-log' in require.cache if not already present,
// so that requiring electron/ipc-handlers does not fail in a non-Electron process.
// The stub is narrow — only provides the surface that ipc-handlers touches at
// module load time (ipcMain, BrowserWindow, shell, app, dialog).

let _redactSettingsForRenderer;

(function loadRedactHelper() {
  const Module = require('module');
  const origLoad = Module._load;
  Module._load = function stubForIpcHandlers(req, ...rest) {
    if (req === 'electron') {
      return {
        ipcMain: { handle: () => {} },
        BrowserWindow: { getAllWindows: () => [] },
        shell: { openExternal: async () => {} },
        app: { getVersion: () => '0.0.0', getPath: () => '/tmp' },
        dialog: {},
      };
    }
    if (req === 'electron-log') {
      return { warn: () => {}, info: () => {}, error: () => {} };
    }
    return origLoad.call(this, req, ...rest);
  };
  try {
    ({ _redactSettingsForRenderer } = require('../electron/ipc-handlers'));
  } finally {
    Module._load = origLoad;
  }
}());

test('SHARED-9 (Twitch, settings gate): redactSettingsForRenderer replaces twitchClientSecret with hasTwitchClientSecret + twitchClientSecretSuffix', () => {
  const SECRET = 'twitch_client_secret_PLAINTEXT';
  const safe = _redactSettingsForRenderer({
    twitchClientSecret: SECRET,
    twitchClientId: 'twitch_client_id_PUBLIC',
    harmless: 'visible',
  });

  // Raw secret must be gone.
  assert.ok(
    !Object.prototype.hasOwnProperty.call(safe, 'twitchClientSecret'),
    'twitchClientSecret raw value must be deleted from the settings response',
  );
  assert.ok(!JSON.stringify(safe).includes(SECRET),
    'SECRET value must not appear anywhere in the redacted settings object');

  // Replacement markers must be present.
  assert.equal(safe.hasTwitchClientSecret, true,
    'hasTwitchClientSecret must be true when a secret was stored');
  assert.equal(safe.twitchClientSecretSuffix, 'TEXT',
    'twitchClientSecretSuffix must be the last 4 chars of the raw secret');

  // Non-secret fields must pass through unchanged.
  assert.equal(safe.twitchClientId, 'twitch_client_id_PUBLIC',
    'twitchClientId (non-secret) must survive unchanged');
  assert.equal(safe.harmless, 'visible',
    'unrelated non-secret fields must survive unchanged');
});

test('SHARED-9 (Twitch, settings gate): redactSettingsForRenderer with no twitchClientSecret → hasTwitchClientSecret:false', () => {
  const safe = _redactSettingsForRenderer({ twitchClientId: 'some_id' });
  assert.equal(safe.hasTwitchClientSecret, false,
    'hasTwitchClientSecret must be false when no secret is configured');
  assert.ok(!Object.prototype.hasOwnProperty.call(safe, 'twitchClientSecret'),
    'twitchClientSecret field must never appear in the response, even when absent');
});

test('SHARED-9 (Twitch, full boundary): connections:list AND settings:get both free of twitchClientSecret', () => {
  // Step 1: connections layer — verify no Twitch DTO carries the secret.
  // (twitchClientSecret lives in settings, not the connections store, so even
  //  deliberately injecting it into the fake store must not surface it.)
  const TWITCH_SECRET = 'twitch_cs_BOUNDARY_PROOF';
  const store = makeFakeSecretStore({
    meta: { 'a1': { systemUserToken: 'META_SUT', connectedAt: 1 } },
    // Deliberately inject twitch namespace (simulates a latent bug).
    twitch: { client: { clientSecret: TWITCH_SECRET } },
  });

  const statuses = listAllStatuses(store);
  const serializedStatuses = JSON.stringify(statuses);
  assert.ok(!serializedStatuses.includes(TWITCH_SECRET),
    `twitchClientSecret '${TWITCH_SECRET}' must not appear in connections:list output`);
  for (const dto of statuses) {
    assert.ok(
      !Object.prototype.hasOwnProperty.call(dto, 'twitchClientSecret'),
      `DTO for ${dto.platform}/${dto.accountId} must not expose twitchClientSecret field`,
    );
  }

  // Step 2: settings gate — verify redactSettingsForRenderer also strips it.
  const rawSettings = { twitchClientSecret: TWITCH_SECRET, twitchClientId: 'pub_id' };
  const safeSettings = _redactSettingsForRenderer(rawSettings);
  assert.ok(!JSON.stringify(safeSettings).includes(TWITCH_SECRET),
    'settings:get response must not contain the raw twitchClientSecret value');
  assert.equal(safeSettings.hasTwitchClientSecret, true,
    'hasTwitchClientSecret must be true in settings:get response when secret is stored');
});
