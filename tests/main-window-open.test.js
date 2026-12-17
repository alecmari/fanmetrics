'use strict';

// Unit tests for the window.open / will-navigate URL gate exported by
// electron/main.js. The exhaustive policy matrix lives in
// tests/open-external.test.js — this file's job is to prove main.js routes
// both navigation gates through the shared allowlist instead of its prior
// http-or-https-only check.
//
// Loading main.js in plain Node requires stubbing the modules it requires at
// top of file (electron, electron-log, electron-updater)
// and ensuring the app.whenReady().then(...) callback never fires (so
// createWindow + the rest of the boot sequence do not run). All other
// internal modules are picked up normally because they are pure JS.

const test = require('node:test');
const assert = require('node:assert/strict');

const Module = require('module');
const originalLoad = Module._load;
const openExternalCalls = [];

Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: {
        getVersion: () => '0.0.0',
        getPath: () => '/tmp',
        getName: () => 'fanmetrics',
        // F-01 (runtime identity): main.js derives a dev app id + userData
        // profile at module load, so the stub must model the real app's
        // setters too — a stub thinner than the object it stands in for is
        // how a boot-time call goes untested.
        isPackaged: false,
        setPath: () => {},
        setName: () => {},
        setAppUserModelId: () => {},
        // whenReady's callback never runs — return a thenable whose .then
        // discards the callback and itself returns a thenable whose .catch
        // is also a no-op. Cheap insurance against future .catch chains.
        whenReady: () => ({ then: () => ({ catch: () => {} }) }),
        on: () => {},
        quit: () => {},
        requestSingleInstanceLock: () => true,
      },
      BrowserWindow: class {
        static getAllWindows() { return []; }
        static fromWebContents() { return null; }
      },
      shell: { openExternal: (u) => { openExternalCalls.push(u); } },
      ipcMain: { handle: () => {} },
      dialog: {},
    };
  }
  if (request === 'electron-log') {
    return {
      warn() {}, info() {}, error() {}, debug() {},
      transports: { file: { level: 'info' } },
      hooks: [],
    };
  }
  if (request === 'electron-updater') {
    return {
      autoUpdater: {
        on() {},
        checkForUpdates: () => Promise.resolve(),
        setFeedURL() {},
        quitAndInstall() {},
        logger: null,
        autoDownload: false,
        autoInstallOnAppQuit: false,
      },
    };
  }
  return originalLoad.call(this, request, ...rest);
};

let _openExternalIfAllowed;
try {
  ({ _openExternalIfAllowed } = require('../electron/main'));
} finally {
  Module._load = originalLoad;
}

function reset() { openExternalCalls.length = 0; }

test('window.open gate: https://example.com is allowed', () => {
  reset();
  const ok = _openExternalIfAllowed('https://example.com');
  assert.equal(ok, true);
  assert.deepEqual(openExternalCalls, ['https://example.com']);
});

test('window.open gate: http://example.com is rejected (https-only)', () => {
  reset();
  const ok = _openExternalIfAllowed('http://example.com');
  assert.equal(ok, false);
  assert.deepEqual(openExternalCalls, []);
});

test('window.open gate: https://localhost is rejected', () => {
  reset();
  const ok = _openExternalIfAllowed('https://localhost/foo');
  assert.equal(ok, false);
  assert.deepEqual(openExternalCalls, []);
});

test('window.open gate: cloud metadata 169.254.169.254 is rejected', () => {
  reset();
  const ok = _openExternalIfAllowed('https://169.254.169.254/latest/meta-data/');
  assert.equal(ok, false);
  assert.deepEqual(openExternalCalls, []);
});

test('window.open gate: javascript: scheme is rejected', () => {
  reset();
  const ok = _openExternalIfAllowed('javascript:alert(1)');
  assert.equal(ok, false);
  assert.deepEqual(openExternalCalls, []);
});

test('window.open gate: non-string input is rejected', () => {
  reset();
  assert.equal(_openExternalIfAllowed(null), false);
  assert.equal(_openExternalIfAllowed(undefined), false);
  assert.equal(_openExternalIfAllowed(42), false);
  assert.deepEqual(openExternalCalls, []);
});
