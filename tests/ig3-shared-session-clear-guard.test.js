'use strict';

// tests/ig3-shared-session-clear-guard.test.js
//
// IG-3 (CRIT) — the Instagram "reconnect" remediation called clearSession()
// on the ONE shared `.shared` session directory that every artist/page/
// account on a platform depends on (electron/instagram-browser.js,
// electron/facebook-browser.js, electron/tiktok-browser.js all have the same
// shape). Under the platform-scoped session model, sessionDirPath() is
// intentionally handle-blind — see electron/sessions.js and
// tests/sessions-shared.test.js — so `clearSession(username, userData)`
// always resolved to the shared dir regardless of `username`. A user
// following the app's own "Reconnect"/"Disconnect" advice for ONE artist
// silently logged out every other artist sharing that platform's login.
//
// Fix:
//   - electron/sessions.js gains a pure query `isSharedSessionDir(platform,
//     dirPath, userData)` — does NOT change sessionDirPath's resolution.
//   - clearSession() in all three *-browser.js files now refuses to delete
//     a shared-dir target unless the caller passes `opts.confirmShared ===
//     true`, returning a typed `{ success:false, shared:true, message }`
//     instead of deleting anything. A confirmed clear, or a clear of a
//     genuinely non-shared dir, behaves exactly as before.
//   - electron/ipc-handlers.js's three LOGOUT handlers stopped discarding
//     the `opts` argument and now pass it through to clearSession.
//
// Pins:
//   (a) shared-dir clearSession() without confirmShared refuses (typed) and
//       deletes nothing — instagram, facebook, tiktok.
//   (b) shared-dir clearSession() WITH opts.confirmShared:true clears it.
//   (c) isSharedSessionDir correctly distinguishes the shared dir from an
//       arbitrary non-shared dir (the predicate the guard relies on).
//   (d) opts actually reach clearSession through the REAL LOGOUT IPC
//       handler layer, using the call shape derived by actually running
//       preload.js (never hand-mirrored) — instagram, facebook, tiktok.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ig3-shared-clear-'));

function stub(specifier, exports) {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

stub('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registered = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registered.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};
const electronExports = {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: {
    showOpenDialog: async () => ({ canceled: true }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0 }),
  },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
};
stub('electron', electronExports);

stub('../electron/store', {
  loadSettings: () => ({}), loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}), loadHistory: () => [], getPostsByDate: () => ({ days: {} }),
  loadPostIndex: () => ({ posts: {} }), getBasePlatform: (p) => p,
  peekCorruptWarnings: () => [], drainCorruptWarnings: () => [], acknowledgeCorruptFile: () => {},
});
stub('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});
stub('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}), getYouTubeQuotaEstimate: () => 0,
  estimateMonthlyCost: () => ({}), getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});
stub('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'ig3-ipc-test.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
registerIpcHandlers();

const EXPECTED_RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = { senderFrame: { url: EXPECTED_RENDERER_URL, isMainFrame: true }, sender: {} };

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const { sharedSessionDirPath, isSharedSessionDir } = require('../electron/sessions');

let fixtureCounter = 0;
function freshUserData(tag) {
  fixtureCounter += 1;
  return fs.mkdtempSync(path.join(TEST_BASE, `${tag}-${fixtureCounter}-`));
}

function writeSharedStorage(platform, userData) {
  const sharedDir = sharedSessionDirPath(platform, userData);
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.writeFileSync(path.join(sharedDir, 'storage.json'), JSON.stringify({ cookies: [{ name: 'sessionid', value: 'live' }] }));
  return sharedDir;
}

const PLATFORMS = [
  { platform: 'instagram', mod: require('../electron/instagram-browser'), channelKey: 'INSTAGRAM', apiKey: 'instagram' },
  { platform: 'facebook',  mod: require('../electron/facebook-browser'),  channelKey: 'FACEBOOK',  apiKey: 'facebook' },
  { platform: 'tiktok',    mod: require('../electron/tiktok-browser'),    channelKey: 'TIKTOK',    apiKey: 'tiktok' },
];

// ---------------------------------------------------------------------------
// (c) isSharedSessionDir — the pure predicate the guard relies on
// ---------------------------------------------------------------------------

test('isSharedSessionDir: true for the real shared dir, false for an arbitrary sibling dir', () => {
  const userData = freshUserData('predicate');
  const sharedDir = sharedSessionDirPath('instagram', userData);
  assert.equal(isSharedSessionDir('instagram', sharedDir, userData), true);

  const siblingDir = path.join(userData, 'ig-sessions', 'some_other_handle');
  assert.equal(isSharedSessionDir('instagram', siblingDir, userData), false);

  assert.equal(isSharedSessionDir('instagram', null, userData), false);
});

// ---------------------------------------------------------------------------
// (a) + (b) direct clearSession() pins, per platform, against the real
// exported function and a real temp-dir fixture (no stubbing of the code
// under test itself).
// ---------------------------------------------------------------------------

for (const { platform, mod } of PLATFORMS) {
  test(`${platform}: clearSession refuses the shared session without confirmShared`, () => {
    const userData = freshUserData(`${platform}-refuse`);
    const sharedDir = writeSharedStorage(platform, userData);

    const result = mod.clearSession(null, userData);

    assert.equal(result.success, false, 'must refuse rather than silently delete');
    assert.equal(result.shared, true, 'refusal must be typed as shared');
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.length > 0, 'refusal must carry an honest message');
    assert.ok(fs.existsSync(sharedDir), 'shared dir must survive the refusal');
    assert.ok(fs.existsSync(path.join(sharedDir, 'storage.json')), 'storage.json must survive the refusal');
  });

  test(`${platform}: clearSession clears the shared session when opts.confirmShared is true`, () => {
    const userData = freshUserData(`${platform}-confirm`);
    const sharedDir = writeSharedStorage(platform, userData);

    const result = mod.clearSession(null, userData, { confirmShared: true });

    assert.equal(result.success, true);
    assert.ok(!fs.existsSync(sharedDir), 'shared dir must be gone once explicitly confirmed');
  });

  test(`${platform}: clearSession is a no-op (not an error) against an already-absent shared dir`, () => {
    const userData = freshUserData(`${platform}-absent`);
    // No storage written — sharedSessionDirPath resolves but nothing exists on disk.
    const result = mod.clearSession(null, userData);
    // Nothing to protect (dir does not exist) — either a shared-refusal or a
    // plain success is acceptable, but it must never throw and must not
    // fabricate a directory.
    assert.equal(typeof result, 'object');
    assert.ok(!fs.existsSync(sharedSessionDirPath(platform, userData)));
  });
}

// ---------------------------------------------------------------------------
// (d) opts reach clearSession through the REAL LOGOUT IPC handler layer.
// The (channel, args) shape is derived by actually executing preload.js —
// never hand-mirrored — so this proves the renderer's real call shape
// survives all the way to the guard, and that the handler no longer
// discards `opts`.
// ---------------------------------------------------------------------------

for (const { platform, channelKey, apiKey } of PLATFORMS) {
  test(`${platform}: opts reach clearSession through the real LOGOUT handler (shape derived from preload.js)`, async () => {
    const electronEntry = require.cache[require.resolve('electron')];

    const invokedWith = [];
    const originalInvoke = electronEntry.exports.ipcRenderer.invoke;
    electronEntry.exports.ipcRenderer.invoke = (...args) => { invokedWith.push(args); return Promise.resolve(null); };

    let capturedApi = null;
    const originalExpose = electronEntry.exports.contextBridge.exposeInMainWorld;
    electronEntry.exports.contextBridge.exposeInMainWorld = (name, api) => { if (name === 'api') capturedApi = api; };

    delete require.cache[require.resolve('../electron/preload')];
    require('../electron/preload');

    electronEntry.exports.contextBridge.exposeInMainWorld = originalExpose;
    // NOTE: ipcRenderer.invoke stays swapped until the `finally` below — the
    // captured `logout` closure calls `ipcRenderer.invoke` at CALL time (not
    // capture time), reading whatever `.invoke` is currently set on the same
    // shared object, so restoring it now would make every derived call below
    // silently hit the original no-op stub instead of `invokedWith`.

    assert.ok(
      capturedApi && capturedApi[apiKey] && typeof capturedApi[apiKey].logout === 'function',
      `preload must expose window.api.${apiKey}.logout`,
    );

    // Derive the real call shape by actually invoking preload's wrapper —
    // do not hand-write the (channel, username, opts) tuple.
    capturedApi[apiKey].logout(null, { confirmShared: true });
    const [derivedChannel, derivedUsername, derivedOpts] = invokedWith.at(-1);
    assert.equal(derivedChannel, CHANNELS[channelKey].LOGOUT);
    assert.deepEqual(derivedOpts, { confirmShared: true });

    const handler = registered.get(derivedChannel);
    assert.equal(typeof handler, 'function', `${derivedChannel} must be registered by registerIpcHandlers()`);

    // Point app.getPath('userData') at a fresh fixture for this test only —
    // `app` is the same object reference ipc-handlers.js destructured at
    // require time, so mutating its method here reaches the real handler.
    const userData = freshUserData(`${platform}-ipc`);
    const originalGetPath = electronExports.app.getPath;
    electronExports.app.getPath = () => userData;
    try {
      const sharedDir = writeSharedStorage(platform, userData);

      // Feed the EXACT derived args into the real handler: confirmShared
      // must reach the real clearSession and allow the clear.
      const confirmedResult = await handler(MOCK_EVENT, derivedUsername, derivedOpts);
      assert.equal(confirmedResult.success, true, 'opts.confirmShared must have reached clearSession through the handler');
      assert.ok(!fs.existsSync(sharedDir), 'shared dir must be gone — proves opts were not discarded');

      // Inverse: derive the no-opts call shape the same way and prove the
      // handler still refuses (the original bug was discarding opts
      // entirely and always deleting — this pins that it no longer does).
      writeSharedStorage(platform, userData);
      capturedApi[apiKey].logout(null);
      const [, plainUsername, plainOpts] = invokedWith.at(-1);
      const refusedResult = await handler(MOCK_EVENT, plainUsername, plainOpts);
      assert.equal(refusedResult.success, false);
      assert.equal(refusedResult.shared, true);
      assert.ok(fs.existsSync(sharedDir), 'shared dir must survive when the caller sends no confirmShared opt');
    } finally {
      electronExports.app.getPath = originalGetPath;
      electronEntry.exports.ipcRenderer.invoke = originalInvoke;
    }
  });
}
