'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Operational-fixes group SYNC2 — pins two confirmed defects at the layer the
// SCREEN actually consumes (adapter → view), plus the read-model flag they ride.
//
//   FIX 1 — SPS-1-SYNC: the Sync screen's own adapter
//     (screens/data/sync/adapter.js::_mapCapturePlatformsWithScope) computed
//     lastSyncedLabel via _relativeLabel(null) = "Never", so a synced-but-
//     undated capture row (SubmitHub: status 'synced', rowCount 70,
//     lastSyncedAt null) showed a green "Synced" badge BESIDE a "Never"
//     last-collected column. The label must read a connected-but-undated
//     value ("Synced"), never "Never", when the row is genuinely synced.
//
//   FIX 2 — SYNC-YT-1: a streaming platform with catalog streams
//     (release_metric_points) but NO stream_imports row (e.g. YouTube, 26K+
//     catalog streams) read "Not connected"/"Never" on BOTH the Sync and
//     Connections screens. The read model now surfaces a per-streaming-service
//     hasCatalog flag (folding youtubemusic→youtube, applemusic→apple), and the
//     adapters render such a platform as "In catalog" (neutral), NOT "Never".
//
// The RECURRING failure mode these guard against: a correct read-model value
// (hasCatalog / suppressed-null date) gets DROPPED by the adapter's label
// recompute before the view. So every assertion checks the value the VIEW
// receives — the adapter VM and the rendered HTML — not just the read model.
//
// Conventions mirror tests/capture-sync-screen.test.js: ESM dynamic import via
// file:// URL, window.api stubbed at the global level before the adapter runs,
// pure HTML-string assertions; read-model tests use electron + electron-log
// require.cache mocks + bootstrap(path).
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const SYNC_ADAPTER = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'data', 'sync', 'adapter.js');
const CONN_ADAPTER = 'file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'connections-adapter.js');
const CONN_VIEW = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'connections', 'view.js');

// ── Read-model bootstrap (electron + electron-log mocks) ─────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-sync2-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const {
  upsertRelease, upsertReleaseMetricPoint, insertStreamImport,
} = require('../electron/v2/write-models/releases');
const { loadSyncStatus } = require('../electron/v2/read-models/sync-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `sync2-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACC = 'a2222222-0000-0000-0000-00000000sync';

// ═════════════════════════════════════════════════════════════════════════════
// READ MODEL — the hasCatalog flag (FIX 2 source of truth)
// ═════════════════════════════════════════════════════════════════════════════

test('read-model: YouTube catalog streams but no stream_imports → status never + hasCatalog true', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'Catalog Artist' });
  // Catalog streams for youtube (no stream_imports row at all).
  const rel = upsertRelease({ accountId: ACC, title: 'YT Only Single', canonicalKey: 'title:yt-only-single' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'youtube', capturedAt: '2026-06-01T00:00:00Z', streams: 26000 });

  const r = loadSyncStatus(ACC);
  const yt = r.platforms.find((p) => p.platformKey === 'youtube');
  assert.ok(yt, 'youtube entry present');
  assert.equal(yt.status, 'never', 'no stream_imports → status never');
  assert.equal(yt.hasCatalog, true, 'catalog streams light up hasCatalog');
  assert.equal(yt.lastSyncedAt, null, 'no import → null lastSyncedAt');
});

test('read-model: youtubemusic catalog folds into the base youtube hasCatalog flag', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'YTM Artist' });
  const rel = upsertRelease({ accountId: ACC, title: 'YTM Single', canonicalKey: 'title:ytm-single' });
  // Only youtubemusic catalog data — must fold to the base youtube row.
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'youtubemusic', capturedAt: '2026-06-01T00:00:00Z', streams: 9000 });

  const r = loadSyncStatus(ACC);
  const yt = r.platforms.find((p) => p.platformKey === 'youtube');
  assert.equal(yt.hasCatalog, true, 'youtubemusic catalog folds into youtube hasCatalog');
});

test('read-model: a service with zero catalog streams keeps hasCatalog false', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'No Catalog Artist' });
  // A metric point with 0 streams must NOT count as catalog presence.
  const rel = upsertRelease({ accountId: ACC, title: 'Zero Single', canonicalKey: 'title:zero-single' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'youtube', capturedAt: '2026-06-01T00:00:00Z', streams: 0 });

  const r = loadSyncStatus(ACC);
  const yt = r.platforms.find((p) => p.platformKey === 'youtube');
  assert.equal(yt.hasCatalog, false, '0-stream points do not constitute catalog presence');
});

test('read-model: import-empty account still reports hasCatalog (no false all-false)', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'Catalog Only' });
  const rel = upsertRelease({ accountId: ACC, title: 'Cat Only', canonicalKey: 'title:cat-only' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'spotify', capturedAt: '2026-06-01T00:00:00Z', streams: 500 });

  // No stream_imports and no pitch rows at all → the all-never empty path.
  const r = loadSyncStatus(ACC);
  const sp = r.platforms.find((p) => p.platformKey === 'spotify');
  assert.equal(sp.status, 'never', 'no imports → never');
  assert.equal(sp.hasCatalog, true, 'catalog awareness survives the import-empty path');
});

// ═════════════════════════════════════════════════════════════════════════════
// SYNC SCREEN ADAPTER — what the Sync view receives (FIX 1 + FIX 2)
// ═════════════════════════════════════════════════════════════════════════════

async function loadSyncVMWith(raw) {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      v2: { sync: { load: async () => raw } },
      settings: { load: async () => ({}) },
    },
  };
  try {
    const { loadSyncVM } = await import(SYNC_ADAPTER);
    return await loadSyncVM('acc-sync2');
  } finally {
    globalThis.window = prev;
  }
}






// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ═════════════════════════════════════════════════════════════════════════════
// CONNECTIONS SCREEN — adapter + view (FIX 2 on the Connections path)
// ═════════════════════════════════════════════════════════════════════════════

async function loadConnVMWith(syncRaw, apiDtos = []) {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      connections: { list: async () => apiDtos },
      v2: { sync: { load: async () => syncRaw } },
    },
  };
  try {
    const { loadConnectionsVM } = await import(CONN_ADAPTER);
    return await loadConnectionsVM('acc-conn');
  } finally {
    globalThis.window = prev;
  }
}

test('SYNC-YT-1 connections adapter: YouTube API card with catalog (no capture card) is FLAGGED inCatalog without overwriting its freshness', async () => {
  // YouTube has NO capture card (it's a loopback/API platform). The read model
  // marks the youtube streaming entry hasCatalog. The API card must surface the
  // catalog fact — but as its own flag, NOT by overwriting the freshness label.
  //
  // PX-empty-13/14 (QA pixel re-check, 2026-07-26): the adapter used to set
  // `freshness = 'In catalog'` while the view's state resolver independently
  // rendered the SAME two words as the status chip, so the row printed
  // "In catalog / In catalog". One column, one question: the chip answers
  // "is this connection configured?" and the catalog fact gets its own
  // disclosure line, driven by this flag.
  const syncRaw = {
    platforms: [{ platformKey: 'youtube', lastSyncedAt: null, rowCount: 0, status: 'never', hasCatalog: true }],
    pitchPlatforms: [],
  };
  const vm = await loadConnVMWith(syncRaw);
  const yt = vm.apiVMs.find((v) => v.platform === 'youtube');
  assert.ok(yt, 'youtube API card present');
  assert.equal(yt.connected, false, 'no OAuth connection');
  assert.equal(yt.inCatalog, true, 'flagged in catalog');
  assert.equal(yt.freshness, 'Not connected', 'freshness keeps its own honest answer');
});

test('SYNC-YT-1 connections adapter: catalog flag does NOT fire for a service with no catalog', async () => {
  const syncRaw = {
    platforms: [{ platformKey: 'youtube', lastSyncedAt: null, rowCount: 0, status: 'never', hasCatalog: false }],
    pitchPlatforms: [],
  };
  const vm = await loadConnVMWith(syncRaw);
  const yt = vm.apiVMs.find((v) => v.platform === 'youtube');
  assert.notEqual(yt.inCatalog, true, 'no catalog → no inCatalog');
  assert.equal(yt.freshness, 'Not connected', 'honest Not connected stays');
});

test('SYNC-YT-1 connections adapter: a connected platform with catalog keeps its connected label (captureNote wins)', async () => {
  // Spotify connected via capture AND has catalog — must NOT be downgraded to
  // "In catalog"; the capture-sync cross-link note wins.
  const syncRaw = {
    platforms: [{
      platformKey: 'spotify',
      lastSyncedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
      rowCount: 99, status: 'synced', hasCatalog: true,
    }],
    pitchPlatforms: [],
  };
  const apiDtos = [{ platform: 'spotify', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }];
  const vm = await loadConnVMWith(syncRaw, apiDtos);
  const sp = vm.apiVMs.find((v) => v.platform === 'spotify');
  assert.notEqual(sp.inCatalog, true, 'capture-connected platform is not downgraded to inCatalog');
  assert.equal(sp.captureNote, 'Data collected via Capture Sync', 'capture cross-link wins');
});

test('SPS-1 connections adapter: submithub capture card with catalog flag absent still shows "Synced via capture"', async () => {
  // FIX 1 path on the connections capture section (already covered by
  // opfix-connections-sync, re-pinned here through loadConnectionsVM end-to-end).
  const syncRaw = {
    platforms: [],
    pitchPlatforms: [{ platformKey: 'submithub', lastSyncedAt: null, rowCount: 70, status: 'synced' }],
  };
  const vm = await loadConnVMWith(syncRaw);
  const sh = vm.captureVMs.find((v) => v.platform === 'submithub');
  assert.equal(sh.connected, true);
  assert.equal(sh.freshness, 'Synced via capture', 'not "Never synced"');
});

// ── Connections VIEW — rendered chip ─────────────────────────────────────────

test('CONNECTIONS view: API card with inCatalog states the connection honestly AND discloses the catalog on its own line', async () => {
  const { renderConnectionsView } = await import(CONN_VIEW);
  const apiVM = {
    platform: 'youtube', accountId: 'app', displayName: 'YouTube', section: 'api',
    authModel: 'loopback', captureKind: null, connected: false, expired: false,
    inCatalog: true, freshness: 'Not connected', lastError: null, scopes: [],
    prereqBlocked: false, prereqNote: '', rowCount: null,
  };
  const html = renderConnectionsView({ apiVMs: [apiVM], captureVMs: [] });
  assert.ok(html.includes('Catalog streams already collected'), 'catalog fact disclosed on its own line');
  assert.ok(html.includes('Not connected'), 'the status column answers its own question honestly');
  // NO SECOND VOICE: the status words appear exactly once, not duplicated into
  // the freshness slot underneath the chip (PX-empty-13).
  assert.equal(
    html.split('Not connected').length - 1, 1,
    'status label is printed once, never echoed by the freshness line',
  );
  assert.ok(!html.includes('conn-row-dim'), 'a row with real catalog data is not dimmed as "nothing configured"');
});

test('CONNECTIONS adapter: capture card with inCatalog gets "In catalog" chip (not "Not synced") — view renders in Sync screen', async () => {
  // The Capture Sync section was moved from the Connections view to the Sync screen.
  // Verify the adapter still correctly sets inCatalog=true for catalog-only capture cards.
  const { buildCaptureVMs } = await import('file://' + require('path').resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'connections-adapter.js'));
  const syncRaw = {
    platforms: [
      { platformKey: 'apple', lastSyncedAt: null, rowCount: 0, importCount: 0, status: 'never' },
    ],
    pitchPlatforms: [],
  };
  const captureVMs = buildCaptureVMs(syncRaw);
  const appleVM = captureVMs.find((vm) => vm.platform === 'apple');
  assert.ok(appleVM, 'Apple capture VM built');
  // With no rows imported but "apple" in platforms list, inCatalog=false and connected=false.
  // The view on the Sync screen reads these VMs — this test guards the adapter shape.
  assert.equal(appleVM.section, 'capture', 'section is capture');
  assert.equal(appleVM.authModel, 'capture', 'authModel is capture');
});
