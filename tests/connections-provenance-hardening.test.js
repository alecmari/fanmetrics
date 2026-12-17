'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Connections + provenance hardening tests (operational-fixes pass).
//
// Covers:
//   CONN-1  — Meta platform inference: FB assetId → 'facebook', IG assetId → 'instagram'
//   CONN-2  — connect/reconnect return { error:'oauth_not_implemented' } for
//              loopback platforms; bluesky still returns { started:true }
//   CONN-3  — connections-open-capture shows notice when captureApi.open returns { error }
//   PROV-1  — commitSyncImport adds warnings[] when streaming capture yields 0 metric points
//   PROV-2  — audience_sources sourceOrigin is set from data.source_origin (passive)
//   PROV-3  — loadConnectionsVM annotates API cards with captureNote when capture sync active
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
// ── toast spy ────────────────────────────────────────────────────────────────
// The legacy `ctx.notice = { kind, text }` write channel migrated to direct
// core/toast.js showToast() calls; tests observe notifications through the
// __SA_TOAST_SPY__ test seam (see renderer/social/core/toast.js) instead of
// reading ctx.notice.
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── Electron stub ──────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-prov-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
// electron-log stub (used by PROV-1 warning)
require.cache[require.resolve('electron-log')] = {
  id: require.resolve('electron-log'),
  filename: require.resolve('electron-log'),
  loaded: true,
  exports: { warn: () => {}, info: () => {}, error: () => {} },
};

// ── Modules under test ────────────────────────────────────────────────────────
const {
  buildDto,
  listAllStatuses,
  getStatus,
  handleMetaSave,
  registerConnectionsHandlers,
  _inferMetaPlatform,
} = require('../electron/connections/ipc-handlers');

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertAudienceSource } = require('../electron/v2/write-models/audience');
const { loadSources } = require('../electron/v2/read-models/sources-read-model');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

// ── DB helpers ────────────────────────────────────────────────────────────────
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Fake secret-store (mirrors connections-ipc.test.js) ───────────────────────
function makeFakeSecretStore(initial) {
  const data = Object.assign({ meta: {}, google: {}, tiktok: {}, soundcloud: {}, spotify: {} }, initial || {});
  return {
    getEntry(ns, key) { const d = data[ns] || {}; const v = d[key]; return v ? JSON.parse(JSON.stringify(v)) : null; },
    getNamespace(ns) { return JSON.parse(JSON.stringify(data[ns] || {})); },
    listKeys(ns) { const d = data[ns] || {}; return Object.keys(d).filter((k) => k !== 'client'); },
    async setEntry(ns, key, entry) { if (!data[ns]) data[ns] = {}; data[ns][key] = JSON.parse(JSON.stringify(entry)); },
    async deleteEntry(ns, key) { if (data[ns]) delete data[ns][key]; },
    invalidate() {},
    _raw: data,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CONN-1: Meta platform inference
// ─────────────────────────────────────────────────────────────────────────────

test('CONN-1: _inferMetaPlatform — igUserId present → instagram', () => {
  const entry = { igUserId: '17841400', systemUserToken: 'tok' };
  assert.equal(_inferMetaPlatform(entry), 'instagram');
});

test('CONN-1: _inferMetaPlatform — pageId only (no igUserId) → facebook', () => {
  const entry = { pageId: 'page-123', systemUserToken: 'tok' };
  assert.equal(_inferMetaPlatform(entry), 'facebook');
});

test('CONN-1: _inferMetaPlatform — explicit platform field wins', () => {
  // A stored entry with platform='facebook' wins regardless of other fields.
  const entry = { platform: 'facebook', igUserId: '123' };
  assert.equal(_inferMetaPlatform(entry), 'facebook');
});

test('CONN-1: _inferMetaPlatform — null/missing entry defaults to instagram', () => {
  assert.equal(_inferMetaPlatform(null), 'instagram');
  assert.equal(_inferMetaPlatform(undefined), 'instagram');
  assert.equal(_inferMetaPlatform({}), 'instagram');
});

test('CONN-1: getStatus(facebook, assetId) — FB asset stored with pageId returns platform=facebook', async () => {
  const store = makeFakeSecretStore({
    meta: {
      'page-abc': { systemUserToken: 'SUT', pageId: 'page-abc', connectedAt: 1 },
    },
  });
  const dto = getStatus(store, 'facebook', 'page-abc');
  assert.equal(dto.platform, 'facebook', 'FB asset must produce platform=facebook DTO');
  assert.equal(dto.connected, true);
});

test('CONN-1: getStatus(instagram, assetId) — IG asset stored with igUserId returns platform=instagram', async () => {
  const store = makeFakeSecretStore({
    meta: {
      'ig-asset': { systemUserToken: 'SUT', igUserId: '17841400', connectedAt: 1 },
    },
  });
  const dto = getStatus(store, 'instagram', 'ig-asset');
  assert.equal(dto.platform, 'instagram', 'IG asset must produce platform=instagram DTO');
  assert.equal(dto.connected, true);
});

test('CONN-1: listAllStatuses separates FB and IG assets in separate DTOs with correct platforms', async () => {
  const store = makeFakeSecretStore({
    meta: {
      'page-fb':  { systemUserToken: 'SUT-FB', pageId: 'page-fb', connectedAt: 1 },
      'ig-asset': { systemUserToken: 'SUT-IG', igUserId: '17841400', connectedAt: 1 },
    },
  });
  const statuses = listAllStatuses(store);
  const fbDto = statuses.find((s) => s.accountId === 'page-fb');
  const igDto = statuses.find((s) => s.accountId === 'ig-asset');
  assert.ok(fbDto, 'FB DTO must be present');
  assert.ok(igDto, 'IG DTO must be present');
  assert.equal(fbDto.platform, 'facebook', 'FB asset must have platform=facebook');
  assert.equal(igDto.platform, 'instagram', 'IG asset must have platform=instagram');
});

test('CONN-1: handleMetaSave with pageId-only stores platform=facebook and returns facebook DTO', async () => {
  const store = makeFakeSecretStore({});
  const dto = await handleMetaSave(store, {
    assetId: 'page-xyz',
    pageId: 'page-xyz',
    igUserId: null,
    token: 'EAABtokenx'.padEnd(20, 'x'),
  });
  assert.equal(dto.platform, 'facebook', 'meta:save with pageId-only must produce facebook DTO');
  assert.equal(dto.connected, true);
  // Confirm the persisted entry carries platform='facebook'
  const stored = store._raw.meta['page-xyz'];
  assert.equal(stored.platform, 'facebook', 'platform field must be stored for deterministic re-reads');
});

test('CONN-1: handleMetaSave with igUserId stores platform=instagram and returns instagram DTO', async () => {
  const store = makeFakeSecretStore({});
  const dto = await handleMetaSave(store, {
    assetId: 'ig-xyz',
    igUserId: '987654321',
    pageId: null,
    token: 'EAABtokenx'.padEnd(20, 'x'),
  });
  assert.equal(dto.platform, 'instagram', 'meta:save with igUserId must produce instagram DTO');
  assert.equal(dto.connected, true);
  const stored = store._raw.meta['ig-xyz'];
  assert.equal(stored.platform, 'instagram', 'platform field must be stored');
});

// ─────────────────────────────────────────────────────────────────────────────
// CONN-2: connect / reconnect return oauth_not_implemented for loopback platforms
// ─────────────────────────────────────────────────────────────────────────────

test('CONN-2: registerConnectionsHandlers — connect(youtube) returns oauth_not_implemented', async () => {
  const store = makeFakeSecretStore({});
  const handlers = {};
  const ctx = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    CHANNELS: {
      CONNECTIONS: {
        LIST: 'connections:list',
        STATUS: 'connections:status',
        CONNECT: 'connections:connect',
        RECONNECT: 'connections:reconnect',
        DISCONNECT: 'connections:disconnect',
        META_SAVE: 'connections:meta:save',
        CLIENT_SAVE: 'connections:client:save',
      },
    },
    validateSender: () => {},
    secretStore: store,
  };
  registerConnectionsHandlers(ctx);

  const fakeEvent = {};
  const result = await handlers['connections:connect'](fakeEvent, 'youtube', 'UC123');
  assert.equal(result.error, 'oauth_not_implemented',
    'youtube connect must return oauth_not_implemented (not started:true)');
  assert.ok(!result.started, 'started must not be true for unimplemented OAuth');
});

test('CONN-2: connect(tiktok) returns oauth_not_implemented', async () => {
  const store = makeFakeSecretStore({});
  const handlers = {};
  const ctx = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    CHANNELS: {
      CONNECTIONS: {
        LIST: 'l', STATUS: 's', CONNECT: 'connections:connect',
        RECONNECT: 'r', DISCONNECT: 'd', META_SAVE: 'm', CLIENT_SAVE: 'c',
      },
    },
    validateSender: () => {},
    secretStore: store,
  };
  registerConnectionsHandlers(ctx);
  const result = await handlers['connections:connect']({}, 'tiktok', 'openid-1');
  assert.equal(result.error, 'use_tiktok_oauth',
    'tiktok connect must return use_tiktok_oauth (OAuth panels handle it)');
});

test('CONN-2: reconnect(youtube) returns oauth_not_implemented', async () => {
  const store = makeFakeSecretStore({});
  const handlers = {};
  const ctx = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    CHANNELS: {
      CONNECTIONS: {
        LIST: 'l', STATUS: 's', CONNECT: 'co',
        RECONNECT: 'connections:reconnect', DISCONNECT: 'd', META_SAVE: 'm', CLIENT_SAVE: 'c',
      },
    },
    validateSender: () => {},
    secretStore: store,
  };
  registerConnectionsHandlers(ctx);
  const result = await handlers['connections:reconnect']({}, 'youtube', 'UC456');
  assert.equal(result.error, 'oauth_not_implemented',
    'youtube reconnect must return oauth_not_implemented');
});

test('CONN-2: connect(bluesky) still returns { started:true } (keyless, works immediately)', async () => {
  const store = makeFakeSecretStore({});
  const handlers = {};
  const ctx = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    CHANNELS: {
      CONNECTIONS: {
        LIST: 'l', STATUS: 's', CONNECT: 'connections:connect',
        RECONNECT: 'r', DISCONNECT: 'd', META_SAVE: 'm', CLIENT_SAVE: 'c',
      },
    },
    validateSender: () => {},
    secretStore: store,
  };
  registerConnectionsHandlers(ctx);
  const result = await handlers['connections:connect']({}, 'bluesky', 'public');
  assert.equal(result.started, true, 'bluesky connect must still return started:true');
  assert.ok(!result.error, 'bluesky connect must not return an error');
});

test('CONN-2: connect(instagram) returns use_meta_save (uses paste flow, not loopback)', async () => {
  const store = makeFakeSecretStore({});
  const handlers = {};
  const ctx = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    CHANNELS: {
      CONNECTIONS: {
        LIST: 'l', STATUS: 's', CONNECT: 'connections:connect',
        RECONNECT: 'r', DISCONNECT: 'd', META_SAVE: 'm', CLIENT_SAVE: 'c',
      },
    },
    validateSender: () => {},
    secretStore: store,
  };
  registerConnectionsHandlers(ctx);
  const result = await handlers['connections:connect']({}, 'instagram', 'asset-1');
  assert.equal(result.error, 'use_meta_save',
    'instagram connect must return use_meta_save (not oauth_not_implemented)');
});

// ─────────────────────────────────────────────────────────────────────────────
// PROV-2: audience_sources sourceOrigin propagated from data.source_origin
// ─────────────────────────────────────────────────────────────────────────────

test('PROV-2: passive capture payload sets sourceOrigin=passive in audience_sources', () => {
  freshDb();
  upsertAccount({ id: 'acc-prov2', name: 'PROV-2 Test Artist' });

  const payload = {
    platform: 'spotify',
    source_origin: 'passive',   // set by Electron capture window
    capturedAt: '2026-06-15T10:00:00Z',
    releases: [
      { title: 'Demo Song', allTimeStreams: 1000 },
    ],
    sources: {
      streamSources: [
        { source: 'Playlist', percentage: 60 },
        { source: 'Browse', percentage: 40 },
      ],
    },
    demographics: {},
    geo: {},
  };

  const preview = buildSyncPreview('acc-prov2', payload);
  assert.ok(preview.ok, `buildSyncPreview failed: ${JSON.stringify(preview)}`);
  assert.ok(preview.token, 'token must be present');

  const result = commitSyncImport('acc-prov2', preview.token);
  assert.ok(result.ok, `commitSyncImport failed: ${JSON.stringify(result)}`);

  // Now read it back and verify sourceOrigin
  const vm = loadSources('acc-prov2');
  const spotifyPlat = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(spotifyPlat, 'spotify platform must be present in sources read-model');
  assert.equal(spotifyPlat.sourceOrigin, 'passive',
    'PROV-2: passive capture must produce sourceOrigin=passive, not extension');
});

test('PROV-2: extension/CSV payload (no source_origin) leaves sourceOrigin=extension (NULL fallback)', () => {
  freshDb();
  upsertAccount({ id: 'acc-prov2b', name: 'PROV-2b Test Artist' });

  const payload = {
    platform: 'spotify',
    // NO source_origin field → extension/CSV path
    capturedAt: '2026-06-15T11:00:00Z',
    releases: [
      { title: 'CSV Song', allTimeStreams: 500 },
    ],
    sources: {
      streamSources: [
        { source: 'Library', percentage: 100 },
      ],
    },
    demographics: {},
    geo: {},
  };

  const preview = buildSyncPreview('acc-prov2b', payload);
  assert.ok(preview.ok, `buildSyncPreview failed: ${JSON.stringify(preview)}`);
  const result = commitSyncImport('acc-prov2b', preview.token);
  assert.ok(result.ok, `commitSyncImport failed: ${JSON.stringify(result)}`);

  const vm = loadSources('acc-prov2b');
  const spotifyPlat = vm.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(spotifyPlat, 'spotify platform must be present');
  // NULL → 'extension' is the standing law (migration 009 sentinel)
  assert.equal(spotifyPlat.sourceOrigin, 'extension',
    'PROV-2: extension payload must produce sourceOrigin=extension (legacy NULL→extension fallback)');
});

// ─────────────────────────────────────────────────────────────────────────────
// PROV-1: commitSyncImport warns when streaming capture yields 0 metric points
// ─────────────────────────────────────────────────────────────────────────────

test('PROV-1: streaming capture with no releases array → warnings[] present in result', () => {
  freshDb();
  upsertAccount({ id: 'acc-prov1a', name: 'PROV-1 No Releases' });

  // Payload with audience data but no releases (simulates a capture of
  // the Overview tab but not the Songs tab).
  const payload = {
    platform: 'spotify',
    capturedAt: '2026-06-15T12:00:00Z',
    releases: [],  // empty — song tab not captured
    demographics: {
      gender: { male: 55, female: 45 },
    },
    geo: {
      countries: [{ code: 'US', name: 'United States', listeners: 1000 }],
    },
    sources: {},
  };

  const preview = buildSyncPreview('acc-prov1a', payload);
  assert.ok(preview.ok, `buildSyncPreview failed: ${JSON.stringify(preview)}`);
  const result = commitSyncImport('acc-prov1a', preview.token);
  assert.ok(result.ok, `commitSyncImport must still be ok (partial import is valid): ${JSON.stringify(result)}`);
  assert.ok(Array.isArray(result.warnings) && result.warnings.length > 0,
    'PROV-1: result must carry warnings[] when zero metric points were written');
  assert.ok(result.warnings[0].toLowerCase().includes('song'),
    `PROV-1: warning must mention songs (got: "${result.warnings[0]}")`);
});

test('PROV-1: streaming capture WITH releases → no warnings (metric points written)', () => {
  freshDb();
  upsertAccount({ id: 'acc-prov1b', name: 'PROV-1 With Releases' });

  const payload = {
    platform: 'spotify',
    capturedAt: '2026-06-15T13:00:00Z',
    releases: [
      { title: 'Good Song', allTimeStreams: 5000 },
    ],
    demographics: {},
    geo: {},
    sources: {},
  };

  const preview = buildSyncPreview('acc-prov1b', payload);
  assert.ok(preview.ok, `buildSyncPreview failed: ${JSON.stringify(preview)}`);
  const result = commitSyncImport('acc-prov1b', preview.token);
  assert.ok(result.ok, 'commitSyncImport must succeed');
  assert.ok(!result.warnings || result.warnings.length === 0,
    'PROV-1: no warnings when metric points were written');
  assert.ok(result.detail && result.detail.metricPoints > 0,
    'PROV-1: metricPoints must be > 0 when releases were imported');
});

test('PROV-1: pitching capture → no warnings even with 0 metricPoints (pitching does not use metric points)', () => {
  freshDb();
  upsertAccount({ id: 'acc-prov1c', name: 'PROV-1 Pitching' });

  const payload = {
    platform: 'groover',
    kind: 'pitching',
    capturedAt: '2026-06-15T14:00:00Z',
    submissions: [
      { curatorName: 'DJ Test', playlistName: 'Chill Mix', trackTitle: 'Song A',
        datePitched: '2026-06-01', status: 'pending', credits: 2 },
    ],
  };

  const preview = buildSyncPreview('acc-prov1c', payload);
  assert.ok(preview.ok, `buildSyncPreview failed: ${JSON.stringify(preview)}`);
  const result = commitSyncImport('acc-prov1c', preview.token);
  assert.ok(result.ok, 'pitching import must succeed');
  assert.ok(!result.warnings || result.warnings.length === 0,
    'PROV-1: no warnings for pitching capture (metric points are not expected)');
});

// ─────────────────────────────────────────────────────────────────────────────
// PROV-3: loadConnectionsVM annotates API cards with captureNote
// (pure logic test — no window.api; exercises the annotation code path via the
//  exported adapter functions directly)
// ─────────────────────────────────────────────────────────────────────────────

// We test PROV-3 via the exported dtosToCardVMs + buildCaptureVMs + the annotation
// step that lives in loadConnectionsVM. Since loadConnectionsVM calls window.api
// internally, we test the annotation logic via a helper that mimics the post-load step.

test('PROV-3: captureNote annotation — adapter-level logic', async () => {
  const mod = await import('../renderer/social/adapters/connections-adapter.js');
  const { dtosToCardVMs, buildCaptureVMs } = mod;

  // Simulate: Spotify API card NOT connected, but Capture Sync has spotify synced.
  const apiDtos = [
    { platform: 'spotify', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
  ];
  const syncRaw = {
    platforms: [
      { platformKey: 'spotify', status: 'ok', lastSyncedAt: new Date(Date.now() - 3600_000).toISOString(), rowCount: 150 },
    ],
    pitchPlatforms: [],
  };

  const apiVMs = dtosToCardVMs(apiDtos);
  const captureVMs = buildCaptureVMs(syncRaw);

  // Apply the PROV-3 annotation (mirrors loadConnectionsVM logic)
  const connectedCaptureKeys = new Set(
    captureVMs.filter((cv) => cv.connected).map((cv) => cv.platform)
  );
  for (const vm of apiVMs) {
    if (connectedCaptureKeys.has(vm.platform)) {
      vm.captureNote = 'Data collected via Capture Sync';
    }
  }

  const spotifyApiVM = apiVMs.find((v) => v.platform === 'spotify');
  assert.ok(spotifyApiVM, 'Spotify API VM must be present');
  assert.equal(spotifyApiVM.connected, false, 'connected status must NOT be changed by the annotation');
  assert.equal(spotifyApiVM.captureNote, 'Data collected via Capture Sync',
    'PROV-3: Spotify API card must be annotated with captureNote when capture sync is active');

  // Platforms without capture sync must NOT get a captureNote
  const blueskyVM = apiVMs.find((v) => v.platform === 'bluesky');
  assert.ok(blueskyVM, 'bluesky VM must be present');
  assert.ok(!blueskyVM.captureNote,
    'PROV-3: platform with no capture sync must not get a captureNote');
});

test('PROV-3: captureNote not added when capture platform has never synced', async () => {
  const mod = await import('../renderer/social/adapters/connections-adapter.js');
  const { dtosToCardVMs, buildCaptureVMs } = mod;

  const apiDtos = [
    { platform: 'spotify', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
  ];
  const syncRaw = {
    platforms: [
      // spotify present but status=never (never synced)
      { platformKey: 'spotify', status: 'never', lastSyncedAt: null, rowCount: 0 },
    ],
    pitchPlatforms: [],
  };

  const apiVMs = dtosToCardVMs(apiDtos);
  const captureVMs = buildCaptureVMs(syncRaw);

  const connectedCaptureKeys = new Set(
    captureVMs.filter((cv) => cv.connected).map((cv) => cv.platform)
  );
  for (const vm of apiVMs) {
    if (connectedCaptureKeys.has(vm.platform)) {
      vm.captureNote = 'Data collected via Capture Sync';
    }
  }

  const spotifyApiVM = apiVMs.find((v) => v.platform === 'spotify');
  assert.ok(!spotifyApiVM.captureNote,
    'PROV-3: no captureNote when capture platform has never synced');
});

// ─────────────────────────────────────────────────────────────────────────────
// CONN-3: connections-open-capture shows notice when captureApi.open returns error
// (pure renderer-handler logic, tested in isolation)
// ─────────────────────────────────────────────────────────────────────────────

test('CONN-3: connections-open-capture sets ctx.notice when captureApi.open returns { error }', async () => {
  // Load the handlers module as ESM
  const handlersModule = await import('../renderer/social/screens/connections/handlers.js');
  const { actions } = handlersModule;

  let rerenderCalled = false;

  const ctx = {
    activeArtistId: 'acc-123',
    // 154-1 corrected: manual capture remains available while automated
    // scraping is off, so this reaches the capture-open error path it covers.
    manualCaptureWindowAvailable: true,
    notice: null,
    _render: () => { rerenderCalled = true; },
    _rerenderWithLoad: null,
  };

  // Mock target dataset
  const target = { dataset: { platform: 'spotify' } };

  // Override window.api.capture in the global scope (renderer env simulation)
  const origWindow = global.window;
  global.window = {
    api: {
      capture: {
        open: async () => ({ error: 'capture_window_busy' }),
      },
    },
  };

  try {
    await actions['connections-open-capture'](target, ctx);
  } finally {
    global.window = origWindow;
  }

  assert.ok(lastToast(), 'CONN-3: notice must be set when captureApi.open returns an error');
  assert.equal(lastToast().kind, 'error', 'notice kind must be error');
  assert.ok(lastToast().text.includes('capture_window_busy'),
    `CONN-3: notice text must include the error code (got: "${lastToast().text}")`);
  assert.ok(rerenderCalled, 'CONN-3: _render must be called after setting the notice');
});

test('CONN-3: connections-open-capture does NOT set notice on success (no error in result)', async () => {
  const handlersModule = await import('../renderer/social/screens/connections/handlers.js');
  const { actions } = handlersModule;

  const ctx = {
    activeArtistId: 'acc-123',
    notice: null,
    _render: () => {},
    _rerenderWithLoad: null,
  };

  const target = { dataset: { platform: 'apple' } };

  const origWindow = global.window;
  global.window = {
    api: {
      capture: {
        open: async () => ({ ok: true }),
      },
    },
  };

  try {
    await actions['connections-open-capture'](target, ctx);
  } finally {
    global.window = origWindow;
  }

  assert.ok(!lastToast(), 'CONN-3: no notice set when captureApi.open succeeds');
});
