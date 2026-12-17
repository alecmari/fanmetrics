'use strict';

// 1.9 Plan A, Task 11 (R17) — each freshness answer names what it is measured
// against. loadSyncStatus measures from the account's own last capture;
// computeFreshnessBoard measures against the calendar. The two stay separate
// (see the header of freshness-board-read-model.js); this only proves each
// result says which one it is, on every path that returns a result, and that
// the board's word survives the team controller's reshaping on its way to the
// renderer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-a-freshness-basis-'));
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

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { insertStreamImport } = require('../electron/v2/write-models/releases');
const { recordConnectionCapture } = require('../electron/v2/write-models/connection-freshness');
const { loadSyncStatus } = require('../electron/v2/read-models/sync-read-model');
const { computeFreshnessBoard } = require('../electron/v2/read-models/freshness-board-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACCOUNT = 'acct-r19-a-basis';
const NOW = '2026-11-12T12:00:00.000Z';

let n = 0;
function freshDb() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `basis-${n}.sqlite`));
}

test('each freshness result says what it is measured against', async () => {
  freshDb();
  upsertAccount({ id: ACCOUNT, name: 'Basis Artist' });
  insertStreamImport({ accountId: ACCOUNT, service: 'spotify', rowCount: 3, createdAt: '2026-11-10T00:00:00.000Z' });
  recordConnectionCapture({
    accountId: ACCOUNT, platformKey: 'spotify', basePlatform: 'spotify', sourceTier: 'streaming',
    sourceOrigin: 'passive', captureOutcome: 'ok', rowCount: 3, nowSyncedIso: NOW,
  });
  const sync = await loadSyncStatus(ACCOUNT);
  assert.ok(sync.totalImports > 0, 'the full sync path ran');
  assert.equal(sync.basis, 'since-last-capture');
  const board = await computeFreshnessBoard(ACCOUNT, { nowSyncedIso: NOW });
  assert.ok(board.artists.length > 0, 'the full board path ran');
  assert.equal(board.basis, 'calendar');
});

test('the early and empty returns carry the same basis', () => {
  // No database at all.
  closeDatabase();
  assert.equal(loadSyncStatus(ACCOUNT).basis, 'since-last-capture', 'no database');
  assert.equal(computeFreshnessBoard(ACCOUNT, { nowSyncedIso: NOW }).basis, 'calendar', 'no database');

  // A database, but no such account / nothing captured.
  freshDb();
  assert.equal(loadSyncStatus('acct-r19-a-missing').basis, 'since-last-capture', 'missing account');
  assert.equal(computeFreshnessBoard('acct-r19-a-missing', { nowSyncedIso: NOW }).basis, 'calendar', 'empty board');
  upsertAccount({ id: ACCOUNT, name: 'Basis Artist' });
  assert.equal(loadSyncStatus(ACCOUNT).basis, 'since-last-capture', 'account with no imports');
  assert.equal(computeFreshnessBoard(null, { nowSyncedIso: NOW }).basis, 'calendar', 'unscoped empty board');
});

test('the board\'s basis survives the team controller on its way to the renderer', async () => {
  freshDb();
  upsertAccount({ id: ACCOUNT, name: 'Basis Artist' });
  const { createTeamController } = require('../electron/team/controller');
  const memStore = { get: () => undefined, set: () => {}, delete: () => {} };
  const controller = createTeamController({ deps: { store: memStore, deviceKeyStore: null } });
  const vm = await controller.loadFreshness({ accountId: ACCOUNT });
  assert.ok(Array.isArray(vm.freshness));
  assert.equal(vm.basis, 'calendar');
});
