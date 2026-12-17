'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// Artist-confirmation pause gate — unit tests.
//
// Tests cover:
//   A. Pure namesMatch backstop logic (no mocking required)
//   B. Host wiring — shared-scope open → paused/pauseReason=confirm/targetArtist;
//      artist-scope open → not paused; RESUME ipc clears pause
//   C. Backstop — _checkIdentityBackstop trips on mismatch, sets mismatch fields

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// ── Electron + dependency mocks ───────────────────────────────────────────────
// Keep a reference to the real Node module loader for fallthrough.
const Module = require('module');
const _realLoad = Module._load.bind(Module);

// Mutable mock state so each test can control behaviour.
let _settingsMock = {};
let _dbMock = null;
let _refNames = [];

// Resolve absolute paths for exact-match interception.
const SETTINGS_STORE_ABS = path.resolve(ROOT, 'electron', 'store', 'settings-store.js');
const DB_SAFE_ABS        = path.resolve(ROOT, 'electron', 'v2', 'db', 'helpers', 'db-safe.js');

// Build a minimal Electron stub.  Accepts optional overrides for ipcMain (used
// by the RESUME test to record handlers) and for WebContentsView.id.
function makeElectronStub(opts = {}) {
  const panelId = opts.panelId || 1;
  return {
    BaseWindow: class {
      constructor() { this.contentView = { addChildView: () => {} }; }
      on() {}
      getContentSize() { return [1280, 880]; }
      isDestroyed() { return false; }
      destroy() {}
    },
    WebContentsView: class {
      constructor() {
        this.webContents = {
          id: panelId,
          isDestroyed: () => false,
          send: () => {},
          loadFile: () => {},
          loadURL: () => Promise.resolve(),
          on: () => {},
          setWindowOpenHandler: () => {},
          executeJavaScript: () => Promise.resolve(null),
          debugger: { attach: () => {}, on: () => {} },
          getURL: () => '',
        };
      }
      setBounds() {}
    },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: opts.ipcMain || { on: () => {}, handle: () => {} },
    session: { fromPartition: () => ({ getUserAgent: () => '', setUserAgent: () => {}, setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} }) },
    app: { getAppPath: () => ROOT },
  };
}

// Global Module._load patch — intercepts electron, electron-log,
// settings-store, and db-safe.  Everything else falls through to _realLoad.
// The electron stub can be overridden per-test by replacing _electronStub.
let _electronStub = makeElectronStub();

Module._load = function fakeLoad(id, parent, isMain) {
  if (id === 'electron') return _electronStub;
  if (id.includes('electron-log')) return { info: () => {}, warn: () => {}, error: () => {} };
  if (id === '../store/settings-store' || id.endsWith('/store/settings-store')) {
    return { loadSettings: () => ({ ..._settingsMock }) };
  }
  try {
    const resolved = Module._resolveFilename(id, parent);
    if (resolved === SETTINGS_STORE_ABS) return { loadSettings: () => ({ ..._settingsMock }) };
    if (resolved === DB_SAFE_ABS)        return { getDbSafe: () => _dbMock };
  } catch (_) { /* builtins won't resolve */ }
  return _realLoad(id, parent, isMain);
};

// ── Shared helper stubs ───────────────────────────────────────────────────────

function patchHelpers() {
  const shaperPath = require.resolve('../electron/capture/shapers');
  require.cache[shaperPath] = {
    id: shaperPath, filename: shaperPath, loaded: true,
    exports: { getShaper: () => ({ matchers: [], matches: () => false }) },
  };
  const cdpPath = require.resolve('../electron/capture/cdp-observer');
  require.cache[cdpPath] = {
    id: cdpPath, filename: cdpPath, loaded: true,
    exports: { createCdpObserver: () => ({ attach: () => {}, detach: () => {} }) },
  };
  const credPath = require.resolve('../electron/capture/credential-helper');
  require.cache[credPath] = {
    id: credPath, filename: credPath, loaded: true,
    exports: {
      buildSnapshotScript: () => '',
      mergePendingCreds: () => ({ username: '', password: '', changed: false }),
      isLoginUrl: () => false,
      getCredentialsStatus: () => ({ saved: false }),
      shouldOfferSave: () => false,
      getCredentials: () => null,
      buildAutofillScript: () => '',
      saveCredentials: () => Promise.resolve(),
      clearCredentials: () => Promise.resolve(),
    },
  };
  const contractPath = require.resolve('../electron/capture/contract');
  require.cache[contractPath] = {
    id: contractPath, filename: contractPath, loaded: true,
    exports: {
      PLATFORMS: {
        spotify: { label: 'Spotify for Artists', startUrl: 'https://artists.spotify.com' },
      },
      isCapturePlatform: (k) => k === 'spotify',
    },
  };
}

function patchCaptureSession(payloadFn) {
  const sessPath = require.resolve('../electron/capture/capture-session');
  const fakeRun = {
    platform: 'spotify',
    accountId: 'test-account-id',
    runId: 'fake-run-id',
    getStatus: () => ({
      state: 'running', kind: 'streaming', platform: 'spotify',
      platformLabel: 'Spotify for Artists',
      percent: 0, stepsDone: 0, stepsTotal: 5, steps: [],
      counts: { responses: 0 }, canImport: false, instruction: '',
    }),
    onStatus: () => {},
    handleResponse: () => false,
    handleDom: () => {},
    buildPayload: payloadFn || (() => null),
    markImported: () => {},
    close: () => {},
  };
  require.cache[sessPath] = {
    id: sessPath, filename: sessPath, loaded: true,
    exports: { CaptureRun: class { constructor() { return fakeRun; } } },
  };
}

function patchArtistMatch(namesMatchFn) {
  const amRealPath = require.resolve('../electron/shared/artist-match');
  // Load the real module once to get namesMatch for the fallback.
  let realNamesMatch;
  try { realNamesMatch = _realLoad(amRealPath, module, false).namesMatch; } catch (_) {}
  require.cache[amRealPath] = {
    id: amRealPath, filename: amRealPath, loaded: true,
    exports: {
      accountReferenceNames: () => _refNames,
      namesMatch: namesMatchFn || realNamesMatch || (() => false),
    },
  };
}

function freshHost() {
  delete require.cache[require.resolve('../electron/capture/capture-host')];
  return require('../electron/capture/capture-host');
}

// ── A. Pure namesMatch logic ──────────────────────────────────────────────────

// Load the real artist-match before any patching so tests in A use real logic.
const { namesMatch } = _realLoad(
  path.resolve(ROOT, 'electron', 'shared', 'artist-match.js'), module, false);

test('namesMatch: exact match', () => {
  assert.ok(namesMatch('Elias Thorne III', 'Elias Thorne III'));
});

test('namesMatch: case-insensitive', () => {
  assert.ok(namesMatch('elias thorne iii', 'Elias Thorne III'));
});

test('namesMatch: Delia Marsh does NOT match Elias Thorne III', () => {
  assert.ok(!namesMatch('Delia Marsh', 'Elias Thorne III'));
});

test('namesMatch: empty candidate does NOT match non-empty reference', () => {
  assert.ok(!namesMatch('', 'Elias Thorne III'));
});

// ── B. Host wiring ────────────────────────────────────────────────────────────

test('openCapture: shared scope starts paused with reason=confirm and targetArtist', () => {
  _electronStub = makeElectronStub();
  _settingsMock = {};  // no scope override → default shared
  _refNames = ['Elias Thorne III', 'Elias Thorne'];
  _dbMock = { prepare: () => ({ get: () => ({ name: 'Elias Thorne III' }) }) };

  patchHelpers();
  patchCaptureSession();
  patchArtistMatch();

  const host = freshHost();
  const result = host.openCapture('test-account-id', 'spotify', null);
  assert.ok(result.ok, 'openCapture returned ok');
  assert.equal(result.sessionScope, 'shared');

  const status = host.getCaptureStatus();
  assert.ok(status, 'status is not null');
  assert.equal(status.paused, true, 'paused=true for shared scope');
  assert.equal(status.pauseReason, 'confirm', 'pauseReason=confirm');
  assert.equal(status.targetArtist, 'Elias Thorne III', 'targetArtist set');

  host.closeCapture();
});

test('openCapture: artist scope does NOT pause', () => {
  _electronStub = makeElectronStub();
  _settingsMock = { captureSessionScopes: { 'test-account-id:spotify': 'artist' } };
  _refNames = ['Elias Thorne III'];
  _dbMock = { prepare: () => ({ get: () => ({ name: 'Elias Thorne III' }) }) };

  patchHelpers();
  patchCaptureSession();
  patchArtistMatch();

  const host = freshHost();
  const result = host.openCapture('test-account-id', 'spotify', null);
  assert.ok(result.ok);
  assert.equal(result.sessionScope, 'artist');

  const status = host.getCaptureStatus();
  assert.equal(status.paused, false, 'paused=false for artist scope');
  assert.equal(status.pauseReason, null);

  host.closeCapture();
});

test('RESUME ipc handler: clears paused=false, pauseReason=null, mismatchArtist=null', () => {
  // Record RESUME handlers by supplying a custom ipcMain to the Electron stub.
  const resumeHandlers = [];
  _electronStub = makeElectronStub({
    panelId: 42,
    ipcMain: {
      on: (channel, handler) => {
        if (channel === 'capture-panel:resume') resumeHandlers.push(handler);
      },
      handle: () => {},
    },
  });
  _settingsMock = {};
  _refNames = ['Elias Thorne III'];
  _dbMock = { prepare: () => ({ get: () => ({ name: 'Elias Thorne III' }) }) };

  patchHelpers();
  patchCaptureSession();
  patchArtistMatch();

  const host = freshHost();
  host.openCapture('test-account-id', 'spotify', null);

  let status = host.getCaptureStatus();
  assert.equal(status.paused, true, 'starts paused');

  assert.ok(resumeHandlers.length > 0, 'RESUME handler registered');
  // Fire the RESUME handler — event.sender.id must equal panelView.webContents.id (42).
  resumeHandlers[0]({ sender: { id: 42 } });

  status = host.getCaptureStatus();
  assert.equal(status.paused, false, 'paused=false after RESUME');
  assert.equal(status.pauseReason, null, 'pauseReason=null after RESUME');
  assert.equal(status.mismatchArtist, null, 'mismatchArtist=null after RESUME');

  host.closeCapture();
});

// ── C. _checkIdentityBackstop ─────────────────────────────────────────────────

test('_checkIdentityBackstop: mismatched payload trips re-pause with mismatch fields', () => {
  _electronStub = makeElectronStub();
  // Open in artist scope (not paused) so backstop can fire.
  _settingsMock = { captureSessionScopes: { 'test-account-id:spotify': 'artist' } };
  _refNames = ['Elias Thorne III', 'Elias Thorne'];
  _dbMock = { prepare: () => ({ get: () => ({ name: 'Elias Thorne III' }) }) };

  patchHelpers();
  // Payload reports Delia Marsh — a mismatch against targetRefNames.
  patchCaptureSession(() => ({ artistRef: { name: 'Delia Marsh' }, streams: [] }));
  patchArtistMatch();

  const host = freshHost();
  host.openCapture('test-account-id', 'spotify', null);

  let status = host.getCaptureStatus();
  assert.equal(status.paused, false, 'artist scope: not paused initially');

  // Call the exported backstop hook.
  host._checkIdentityBackstop();

  status = host.getCaptureStatus();
  assert.equal(status.paused, true, 'backstop re-paused on mismatch');
  assert.equal(status.pauseReason, 'mismatch', 'pauseReason=mismatch');
  assert.equal(status.mismatchArtist, 'Delia Marsh', 'mismatchArtist set');

  host.closeCapture();
});

test('_checkIdentityBackstop: matching payload does NOT trip backstop', () => {
  _electronStub = makeElectronStub();
  _settingsMock = { captureSessionScopes: { 'test-account-id:spotify': 'artist' } };
  _refNames = ['Elias Thorne III', 'Elias Thorne'];
  _dbMock = { prepare: () => ({ get: () => ({ name: 'Elias Thorne III' }) }) };

  patchHelpers();
  // Payload reports the correct artist.
  patchCaptureSession(() => ({ artistRef: { name: 'Elias Thorne III' }, streams: [] }));
  patchArtistMatch();

  const host = freshHost();
  host.openCapture('test-account-id', 'spotify', null);

  let status = host.getCaptureStatus();
  assert.equal(status.paused, false, 'artist scope: not paused initially');

  host._checkIdentityBackstop();

  status = host.getCaptureStatus();
  assert.equal(status.paused, false, 'backstop did not fire for matching artist');

  host.closeCapture();
});
