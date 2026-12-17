'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-accounts-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, archiveAccount, upsertPlatform, deletePlatformsExcept, mirrorAccountsData } =
  require('../electron/v2/write-models/accounts');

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

test('upsertAccount: inserts a new account row', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Test Artist', revision: 1 });
  const row = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get('acc-1');
  assert.equal(row.id, 'acc-1');
  assert.equal(row.name, 'Test Artist');
  assert.equal(row.revision, 1);
  assert.ok(row.created_at, 'created_at should be set');
  assert.ok(row.updated_at, 'updated_at should be set');
  assert.equal(row.archived_at, null);
});

test('upsertAccount: derives missing createdAt and updatedAt', () => {
  freshDb();
  upsertAccount({ id: 'acc-ts', name: 'No Timestamps' });
  const row = getDb().prepare('SELECT created_at, updated_at FROM accounts WHERE id = ?').get('acc-ts');
  assert.ok(row.created_at.includes('T'), 'created_at should be ISO');
  assert.ok(row.updated_at.includes('T'), 'updated_at should be ISO');
});

test('upsertAccount: UPSERT preserves existing created_at', () => {
  freshDb();
  const explicit = '2024-01-15T10:00:00.000Z';
  upsertAccount({ id: 'acc-2', name: 'Artist', revision: 1, createdAt: explicit });
  upsertAccount({ id: 'acc-2', name: 'Artist Updated', revision: 2 });
  const row = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get('acc-2');
  assert.equal(row.created_at, explicit, 'created_at should be preserved on UPSERT');
  assert.equal(row.name, 'Artist Updated', 'name should update');
  assert.equal(row.revision, 2);
});

test('archiveAccount: sets archived_at without deleting the row', () => {
  freshDb();
  upsertAccount({ id: 'acc-3', name: 'To Archive', revision: 1 });
  archiveAccount({ id: 'acc-3', archivedAt: '2025-01-01T00:00:00.000Z' });
  const row = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get('acc-3');
  assert.ok(row, 'row should still exist');
  assert.equal(row.archived_at, '2025-01-01T00:00:00.000Z');
});

test('upsertPlatform: inserts an account_platforms row', () => {
  freshDb();
  upsertAccount({ id: 'acc-4', name: 'Plat Test' });
  upsertPlatform({ accountId: 'acc-4', platformKey: 'instagram', basePlatform: 'instagram', enabled: 1, username: 'user123' });
  const row = getDb().prepare('SELECT * FROM account_platforms WHERE account_id = ?').get('acc-4');
  assert.equal(row.platform_key, 'instagram');
  assert.equal(row.username, 'user123');
  assert.equal(row.enabled, 1);
});

test('upsertPlatform: UPSERT updates existing row', () => {
  freshDb();
  upsertAccount({ id: 'acc-5', name: 'Plat Upsert' });
  upsertPlatform({ accountId: 'acc-5', platformKey: 'instagram', basePlatform: 'instagram', username: 'old' });
  upsertPlatform({ accountId: 'acc-5', platformKey: 'instagram', basePlatform: 'instagram', username: 'new' });
  const row = getDb().prepare('SELECT username FROM account_platforms WHERE account_id = ?').get('acc-5');
  assert.equal(row.username, 'new');
});

test('deletePlatformsExcept: removes platforms not in keepList', () => {
  freshDb();
  upsertAccount({ id: 'acc-6', name: 'Multi Plat' });
  upsertPlatform({ accountId: 'acc-6', platformKey: 'instagram', basePlatform: 'instagram' });
  upsertPlatform({ accountId: 'acc-6', platformKey: 'tiktok', basePlatform: 'tiktok' });
  upsertPlatform({ accountId: 'acc-6', platformKey: 'youtube', basePlatform: 'youtube' });
  deletePlatformsExcept({ accountId: 'acc-6', keepPlatformKeys: ['instagram'] });
  const rows = getDb().prepare('SELECT platform_key FROM account_platforms WHERE account_id = ?').all('acc-6');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].platform_key, 'instagram');
});

test('mirrorAccountsData: upserts all accounts and soft-archives absent ones', () => {
  freshDb();
  // Pre-populate two accounts in SQLite
  upsertAccount({ id: 'old-acc', name: 'Old Account' });
  // Mirror data with only one of them
  mirrorAccountsData({
    revision: 5,
    accounts: [{ id: 'new-acc', name: 'New Account', platforms: { instagram: { enabled: true, username: 'newuser' } } }],
  });
  const newRow = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get('new-acc');
  assert.ok(newRow, 'new account should be inserted');
  const oldRow = getDb().prepare('SELECT archived_at FROM accounts WHERE id = ?').get('old-acc');
  assert.ok(oldRow.archived_at, 'old account should be soft-archived');
  const platRow = getDb().prepare('SELECT username FROM account_platforms WHERE account_id = ?').get('new-acc');
  assert.equal(platRow.username, 'newuser');
});

test('mirrorAccountsData: compound platform key (instagram_2) gets correct base_platform', () => {
  freshDb();
  mirrorAccountsData({
    revision: 1,
    accounts: [{ id: 'acc-compound', name: 'Multi IG', platforms: { instagram_2: { enabled: true, username: 'second' } } }],
  });
  const plat = getDb().prepare('SELECT base_platform FROM account_platforms WHERE account_id = ?').get('acc-compound');
  assert.equal(plat.base_platform, 'instagram');
});
