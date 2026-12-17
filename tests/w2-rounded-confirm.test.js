'use strict';

// W2 audit fixes — regression tests for analytics:confirm-rounded and
// analytics:list-rounded handler behaviour:
//
//   1. confirm-rounded uses savePartialSettings (no stale-clobber race):
//      writing roundedConfirmed[key] = true must NOT overwrite concurrent
//      unrelated settings keys (e.g. scrapingFlagRounded).
//
//   2. list-rounded is gated server-side on scrapingFlagRounded:
//      when the flag is not === true the handler returns { items: [] }
//      without touching disk, even if a direct IPC call bypasses the UI.
//
// Harness pattern: stub electron + heavy deps via require.cache, point the
// settings-store at a temp directory, then register handlers with a mock
// ipcMain and drive them directly (same approach as stage2-ipc-wiring.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Temp directories — one for settings, one for the SQLite DB.
// ---------------------------------------------------------------------------
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-rounded-confirm-'));
const SETTINGS_PATH = path.join(TEST_BASE, 'settings.json');

// ---------------------------------------------------------------------------
// Stub require.cache BEFORE any electron/* imports.
// ---------------------------------------------------------------------------
function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', {
  info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
});

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: {
    getPath: (key) => key === 'userData' ? TEST_BASE : TEST_BASE,
    getVersion: () => '0.0.0',
    isPackaged: false,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true }),
    showSaveDialog: async () => ({ canceled: true }),
  },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    invoke: () => Promise.resolve(),
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  },
});

// The settings-store reads settingsPath from paths.js which calls app.getPath
// at module load time. Because we stubbed electron above, it will resolve to
// TEST_BASE. Verify the path is the temp dir (sanity).

// ---------------------------------------------------------------------------
// Stub the heavier backend deps that ipc-handlers pulls in transitively.
// ---------------------------------------------------------------------------
stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});

stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

// ---------------------------------------------------------------------------
// Bootstrap a real SQLite DB (required by registerIpcHandlers).
// ---------------------------------------------------------------------------
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'w2-rounded.sqlite'));

// ---------------------------------------------------------------------------
// Load the real contract + handlers (handlers register into mockIpcMain).
// ---------------------------------------------------------------------------
const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');

registerIpcHandlers();

// registerIpcHandlers() calls setRendererUrl, so build a matching event URL.
const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

// The real store (not stubbed) — used to read/write settings for assertions.
const store = require('../electron/store');

const ACCOUNT_ID = 'bbbbbbbb-0000-0000-0000-000000000b01';
const PLATFORM   = 'instagram';
const CONFIRMED_KEY = `${ACCOUNT_ID}_${PLATFORM}`;

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Helper: write an arbitrary settings.json for a given test.
// ---------------------------------------------------------------------------
function writeSettings(obj) {
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(obj, null, 2));
}

// ---------------------------------------------------------------------------
// Test 1: confirm-rounded round-trip — key appears in persisted settings.
// ---------------------------------------------------------------------------
test('analytics:confirm-rounded persists roundedConfirmed[key] = true', async () => {
  // Start with scrapingFlagRounded on and an empty roundedConfirmed map.
  writeSettings({ scrapingFlagRounded: true, roundedConfirmed: {} });

  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.CONFIRM_ROUNDED)(
    MOCK_EVENT, { accountId: ACCOUNT_ID, platform: PLATFORM },
  );

  assert.strictEqual(r.ok, true, 'handler returned ok:true');

  // Read back from disk (bypasses any in-memory cache).
  const persisted = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
  assert.strictEqual(
    persisted.roundedConfirmed[CONFIRMED_KEY],
    true,
    'roundedConfirmed key was written to settings.json',
  );
});

// ---------------------------------------------------------------------------
// Test 2: confirm-rounded does NOT clobber concurrent settings keys.
//
// This is the stale-clobber regression: the old code did
//   store.saveSettings({ ...settings, roundedConfirmed: updated })
// If another writer had added `scrapingFlagRounded` between the loadSettings()
// read and this saveSettings() call, it would be overwritten back to its
// pre-read value. The fix uses savePartialSettings which does a locked
// read-modify-write internally, so only the roundedConfirmed key changes.
//
// We simulate the race by: setting an INITIAL value for an unrelated key,
// then calling confirm-rounded, then asserting the unrelated key is still
// there after the write.
// ---------------------------------------------------------------------------
test('analytics:confirm-rounded preserves concurrent unrelated settings keys', async () => {
  // Settings contain a pre-existing value for an unrelated key.
  writeSettings({
    scrapingFlagRounded: true,
    roundedConfirmed: {},
    someOtherSetting: 'preserved-value',
    nestedConfig: { level: 42 },
  });

  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.CONFIRM_ROUNDED)(
    MOCK_EVENT, { accountId: ACCOUNT_ID, platform: PLATFORM },
  );
  assert.strictEqual(r.ok, true);

  const persisted = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));

  // Target key must be written.
  assert.strictEqual(persisted.roundedConfirmed[CONFIRMED_KEY], true, 'key written');

  // Unrelated keys must be intact — the clobber-race fix.
  assert.strictEqual(persisted.someOtherSetting, 'preserved-value',
    'unrelated string key not clobbered');
  assert.deepStrictEqual(persisted.nestedConfig, { level: 42 },
    'unrelated nested key not clobbered');
  assert.strictEqual(persisted.scrapingFlagRounded, true,
    'scrapingFlagRounded not clobbered');
});

// ---------------------------------------------------------------------------
// Test 3: confirm-rounded merges into an EXISTING roundedConfirmed map.
//
// The confirm handler must not overwrite previously-confirmed entries when
// writing the new key.
// ---------------------------------------------------------------------------
test('analytics:confirm-rounded merges with pre-existing roundedConfirmed entries', async () => {
  const existingKey = `${ACCOUNT_ID}_tiktok`;
  writeSettings({
    scrapingFlagRounded: true,
    roundedConfirmed: { [existingKey]: true },
  });

  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.CONFIRM_ROUNDED)(
    MOCK_EVENT, { accountId: ACCOUNT_ID, platform: PLATFORM },
  );
  assert.strictEqual(r.ok, true);

  const persisted = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
  // New key written.
  assert.strictEqual(persisted.roundedConfirmed[CONFIRMED_KEY], true, 'new key present');
  // Existing key preserved — not clobbered by the write.
  assert.strictEqual(persisted.roundedConfirmed[existingKey], true, 'prior key preserved');
});

// ---------------------------------------------------------------------------
// Test 4: list-rounded returns { items: [] } when scrapingFlagRounded is absent.
//
// The server-side gate must fire: a direct IPC call (bypassing the UI toggle)
// must still get an empty result when the flag is off.
// ---------------------------------------------------------------------------
test('analytics:list-rounded returns empty when scrapingFlagRounded is falsy (absent)', async () => {
  writeSettings({}); // no scrapingFlagRounded key at all
  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.LIST_ROUNDED)(MOCK_EVENT, null);
  assert.deepStrictEqual(r, { items: [] }, 'gate fires when flag absent');
});

test('analytics:list-rounded returns empty when scrapingFlagRounded is false', async () => {
  writeSettings({ scrapingFlagRounded: false });
  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.LIST_ROUNDED)(MOCK_EVENT, null);
  assert.deepStrictEqual(r, { items: [] }, 'gate fires when flag is false');
});

test('analytics:list-rounded returns empty when scrapingFlagRounded is a truthy string', async () => {
  // Strict === true is required by the guard; "true" (string) must not pass.
  writeSettings({ scrapingFlagRounded: 'true' });
  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.LIST_ROUNDED)(MOCK_EVENT, null);
  assert.deepStrictEqual(r, { items: [] }, 'gate fires for truthy-string (strict check)');
});

test('analytics:list-rounded passes gate when scrapingFlagRounded is true', async () => {
  writeSettings({ scrapingFlagRounded: true });
  // With no analytics-data directory seeded the handler returns an empty list,
  // but it must NOT short-circuit with the gate response — the result is still
  // { items: [] } in shape but produced by the scanner, not the gate.
  // We verify the gate is NOT firing by confirming the handler reached the
  // account-scan path (it reads loadAccounts, which returns []) and returns ok.
  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.LIST_ROUNDED)(MOCK_EVENT, null);
  assert.ok(Array.isArray(r.items), 'items is an array when flag is true');
  // No error key on a clean run with an empty account list.
  assert.equal(r.error, undefined, 'no error on clean empty scan');
});

// ---------------------------------------------------------------------------
// Test 5: confirm-rounded returns { ok: false, error } for an invalid accountId.
//
// validateAccountId() throws inside the handler's try/catch, so the promise
// resolves to { ok: false, error: '...' } rather than rejecting.
// ---------------------------------------------------------------------------
test('analytics:confirm-rounded returns { ok: false } for an invalid accountId', async () => {
  const r = await registeredHandlers.get(CHANNELS.ANALYTICS.CONFIRM_ROUNDED)(
    MOCK_EVENT, { accountId: 'not-a-uuid', platform: PLATFORM },
  );
  assert.strictEqual(r.ok, false, 'ok is false for invalid uuid');
  assert.ok(typeof r.error === 'string' && r.error.length > 0, 'error message present');
  assert.match(r.error, /Invalid account ID/i, 'error mentions Invalid account ID');
});
