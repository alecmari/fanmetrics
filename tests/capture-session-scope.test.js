'use strict';

// Per-artist browser sessions (capture session scope) — unit tests.
//
// Tests cover:
//   1. Partition resolution (shared default, artist scope, weird accountIds)
//   2. _sanitizePartitionSegment: only [a-z0-9-] pass; bad chars stripped
//   3. Settings validation for captureSessionScopes (keys, values, bad shapes)
//   4. Sync adapter VM carries sessionScope per platform
//   5. View renders the scope control + hint

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// ── 1 & 2. Partition resolution + sanitization ───────────────────────────────
// capture-host.js requires Electron at the top level AND calls
// require('../store/settings-store') lazily inside resolvePartition().
//
// Strategy:
//   a) Keep Module._load patched permanently (for both the initial load and
//      subsequent lazy require calls inside the exported functions).
//   b) Use a mutable `_settingsMock` object so each test can set what
//      loadSettings() returns.
//
// The patch intercepts only `electron`, `electron-log`, and the settings-store
// path; everything else falls through to the real loader.

const Module = require('module');
const _origLoad = Module._load.bind(Module);

let _settingsMock = {};

// Resolve the absolute path of settings-store so the endsWith check is exact.
const SETTINGS_STORE_ABS = path.resolve(ROOT, 'electron', 'store', 'settings-store.js');

Module._load = function fakeLoad(id, parent, isMain) {
  if (id === 'electron') {
    return {
      BaseWindow: class {},
      WebContentsView: class {},
      BrowserWindow: { getAllWindows: () => [] },
      ipcMain: { on: () => {}, handle: () => {} },
      session: { fromPartition: () => ({ getUserAgent: () => '', setUserAgent: () => {} }) },
    };
  }
  if (id.includes('electron-log')) {
    return { info: () => {}, warn: () => {}, error: () => {} };
  }
  // Intercept the settings-store require (called lazily inside resolvePartition).
  // Match by suffix to work regardless of what `parent` is.
  if (id === '../store/settings-store' || id.endsWith('/store/settings-store')) {
    return { loadSettings: () => ({ ..._settingsMock }) };
  }
  // Also intercept by absolute resolved path in case Node resolves before calling.
  try {
    const resolved = Module._resolveFilename(id, parent);
    if (resolved === SETTINGS_STORE_ABS) {
      return { loadSettings: () => ({ ..._settingsMock }) };
    }
  } catch (_) { /* resolution may fail for built-ins */ }
  return _origLoad(id, parent, isMain);
};

// Load capture-host AFTER the mock is in place. The module is cached, so
// subsequent calls through the exported functions still pass through our
// patched Module._load when they call require('../store/settings-store').
const { resolvePartition, _sanitizePartitionSegment, PARTITION_SHARED } =
  require('../electron/capture/capture-host');

test('PARTITION_SHARED constant is persist:capture', () => {
  assert.equal(PARTITION_SHARED, 'persist:capture');
});

test('resolvePartition: absent scope → shared partition', () => {
  _settingsMock = {};
  assert.equal(resolvePartition('acct-1', 'spotify'), 'persist:capture');
});

test('resolvePartition: stored "shared" value → shared partition', () => {
  _settingsMock = { captureSessionScopes: { 'acct-1:spotify': 'shared' } };
  assert.equal(resolvePartition('acct-1', 'spotify'), 'persist:capture');
});

test('resolvePartition: stored "artist" value → per-artist partition', () => {
  _settingsMock = { captureSessionScopes: { 'acct-1:dailyplaylists': 'artist' } };
  assert.equal(resolvePartition('acct-1', 'dailyplaylists'), 'persist:capture:acct-1');
});

test('resolvePartition: overrideScope "artist" bypasses settings lookup', () => {
  _settingsMock = {}; // empty — would default to shared without override
  assert.equal(resolvePartition('acct-2', 'groover', 'artist'), 'persist:capture:acct-2');
});

test('resolvePartition: overrideScope "shared" bypasses settings lookup', () => {
  _settingsMock = { captureSessionScopes: { 'acct-2:groover': 'artist' } };
  assert.equal(resolvePartition('acct-2', 'groover', 'shared'), 'persist:capture');
});

test('resolvePartition: different platforms on same account are independent', () => {
  _settingsMock = { captureSessionScopes: {
    'acct-3:dailyplaylists': 'artist',
    'acct-3:groover': 'shared',
  } };
  assert.equal(resolvePartition('acct-3', 'dailyplaylists'), 'persist:capture:acct-3');
  assert.equal(resolvePartition('acct-3', 'groover'), 'persist:capture');
  assert.equal(resolvePartition('acct-3', 'submithub'), 'persist:capture'); // absent = shared
});

test('resolvePartition: same platform on two different accounts yields distinct partitions', () => {
  _settingsMock = { captureSessionScopes: {
    'acct-a:dailyplaylists': 'artist',
    'acct-b:dailyplaylists': 'artist',
  } };
  const pa = resolvePartition('acct-a', 'dailyplaylists');
  const pb = resolvePartition('acct-b', 'dailyplaylists');
  assert.notEqual(pa, pb);
  assert.match(pa, /persist:capture:acct-a/);
  assert.match(pb, /persist:capture:acct-b/);
});

test('resolvePartition: empty accountId with artist scope → falls back to shared', () => {
  _settingsMock = {};
  // _sanitizePartitionSegment('') → '' which is falsy → fallback to PARTITION_SHARED
  assert.equal(resolvePartition('', 'spotify', 'artist'), 'persist:capture');
});

test('_sanitizePartitionSegment: UUID-like id is preserved (only lowercase hex + dash)', () => {
  const id = '7f3e2b1a-d4c5-4e6f-9a0b-1c2d3e4f5a6b';
  assert.equal(_sanitizePartitionSegment(id), id);
});

test('_sanitizePartitionSegment: uppercase is lowercased', () => {
  const id = 'ABCDEF-1234';
  assert.equal(_sanitizePartitionSegment(id), 'abcdef-1234');
});

test('_sanitizePartitionSegment: unsafe characters are stripped', () => {
  assert.equal(_sanitizePartitionSegment('../evil/path'), 'evilpath');
  assert.equal(_sanitizePartitionSegment('id:with:colon'), 'idwithcolon');
  assert.equal(_sanitizePartitionSegment('id with spaces'), 'idwithspaces');
  assert.equal(_sanitizePartitionSegment('id\x00null'), 'idnull');
});

test('_sanitizePartitionSegment: only [a-z0-9-] survive', () => {
  const result = _sanitizePartitionSegment('!@#$%^&*()_+{}|[]abc123-xyz');
  assert.match(result, /^[a-z0-9-]+$/);
  assert.ok(result.includes('abc123-xyz'));
});

// ── 3. Settings validation for captureSessionScopes ──────────────────────────

const { validateSettingsPatch } = require('../electron/shared/validate');

test('validateSettingsPatch: accepts empty captureSessionScopes object', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ captureSessionScopes: {} }));
});

test('validateSettingsPatch: accepts valid artist scope entry', () => {
  assert.doesNotThrow(() => validateSettingsPatch({
    captureSessionScopes: { 'a1b2c3d4-e5f6-7890-abcd-ef1234567890:spotify': 'artist' },
  }));
});

test('validateSettingsPatch: accepts valid shared scope entry (explicit)', () => {
  assert.doesNotThrow(() => validateSettingsPatch({
    captureSessionScopes: { 'a1b2c3d4-e5f6-7890-abcd-ef1234567890:groover': 'shared' },
  }));
});

test('validateSettingsPatch: rejects captureSessionScopes as array', () => {
  assert.throws(
    () => validateSettingsPatch({ captureSessionScopes: [] }),
    /must be an object/,
  );
});

test('validateSettingsPatch: rejects captureSessionScopes key with no colon', () => {
  assert.throws(
    () => validateSettingsPatch({ captureSessionScopes: { 'badkey': 'artist' } }),
    /<accountId>:<platform>/,
  );
});

test('validateSettingsPatch: rejects captureSessionScopes key with invalid accountId segment', () => {
  assert.throws(
    () => validateSettingsPatch({ captureSessionScopes: { 'notauuid:spotify': 'artist' } }),
    /invalid accountId segment/,
  );
});

test('validateSettingsPatch: rejects captureSessionScopes with invalid scope value', () => {
  assert.throws(
    () => validateSettingsPatch({
      captureSessionScopes: { 'a1b2c3d4-e5f6-7890-abcd-ef1234567890:spotify': 'exclusive' },
    }),
    /must be 'shared' or 'artist'/,
  );
});

test('validateSettingsPatch: rejects captureSessionScopes key with path separators', () => {
  const badKey = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890:spo/tify';
  assert.throws(
    () => validateSettingsPatch({ captureSessionScopes: { [badKey]: 'artist' } }),
    /unsafe characters/,
  );
});

// ── 4. Sync adapter VM carries sessionScope ───────────────────────────────────

const ADAPTER_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'data', 'sync', 'adapter.js');



// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

