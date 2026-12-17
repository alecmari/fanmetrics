'use strict';

// Export-history write-model: recordExport / listExports / getExport round-trips,
// newest-first ordering, limit cap, workspace-wide (null account_id) behaviour,
// and SET NULL on account delete.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-export-history-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { recordExport, listExports, getExport } = require('../electron/v2/write-models/export-history');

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

// ---------------------------------------------------------------------------
// recordExport
// ---------------------------------------------------------------------------

test('recordExport: inserts a row and returns expected shape', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  const result = recordExport({ accountId: 'acc-1', kind: 'report', format: 'pdf', rangeLabel: 'Jan–Mar 2026', filePath: '/tmp/export.pdf' });
  assert.ok(result, 'should return a result');
  assert.equal(result.ok, true);
  assert.ok(result.id, 'should return an id');
  assert.equal(result.accountId, 'acc-1');
  assert.equal(result.kind, 'report');
  assert.equal(result.format, 'pdf');
  assert.equal(result.rangeLabel, 'Jan–Mar 2026');
  assert.equal(result.filePath, '/tmp/export.pdf');
  assert.ok(result.createdAt, 'createdAt must be set');

  const row = getDb().prepare('SELECT * FROM export_history WHERE id = ?').get(result.id);
  assert.ok(row, 'row must exist in DB');
  assert.equal(row.account_id, 'acc-1');
  assert.equal(row.kind, 'report');
  assert.equal(row.format, 'pdf');
  assert.equal(row.range_label, 'Jan–Mar 2026');
  assert.equal(row.file_path, '/tmp/export.pdf');
});

test('recordExport: accountId is nullable for workspace-wide exports', () => {
  freshDb();
  const result = recordExport({ kind: 'spreadsheet', format: 'google-sheets', rangeLabel: 'Q1 2026' });
  assert.equal(result.accountId, null, 'accountId should be null');
  const row = getDb().prepare('SELECT account_id FROM export_history WHERE id = ?').get(result.id);
  assert.equal(row.account_id, null, 'account_id stored as NULL');
});

test('recordExport: optional fields default to null gracefully', () => {
  freshDb();
  upsertAccount({ id: 'acc-opt', name: 'Artist' });
  const result = recordExport({ accountId: 'acc-opt', kind: 'report', format: 'pdf' });
  assert.equal(result.rangeLabel, null);
  assert.equal(result.filePath, null);
  const row = getDb().prepare('SELECT range_label, file_path FROM export_history WHERE id = ?').get(result.id);
  assert.equal(row.range_label, null);
  assert.equal(row.file_path, null);
});

test('recordExport: returns null when kind or format is missing', () => {
  freshDb();
  assert.equal(recordExport({ format: 'pdf' }), null, 'missing kind');
  assert.equal(recordExport({ kind: 'report' }), null, 'missing format');
  assert.equal(recordExport({}), null, 'both missing');
});

test('recordExport: uses an explicit id when provided', () => {
  freshDb();
  const result = recordExport({ id: 'ex-explicit', kind: 'report', format: 'pdf' });
  assert.equal(result.id, 'ex-explicit');
});

// ---------------------------------------------------------------------------
// listExports — per-account
// ---------------------------------------------------------------------------

test('listExports: returns rows newest-first for a given account', () => {
  freshDb();
  upsertAccount({ id: 'acc-list', name: 'Artist' });

  // Insert with explicit timestamps so ordering is predictable.
  recordExport({ id: 'ex-old', accountId: 'acc-list', kind: 'report', format: 'pdf', createdAt: '2026-01-01T00:00:00.000Z' });
  recordExport({ id: 'ex-mid', accountId: 'acc-list', kind: 'spreadsheet', format: 'excel', createdAt: '2026-03-01T00:00:00.000Z' });
  recordExport({ id: 'ex-new', accountId: 'acc-list', kind: 'report', format: 'csv', createdAt: '2026-06-01T00:00:00.000Z' });

  const rows = listExports({ accountId: 'acc-list' });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].id, 'ex-new', 'newest first');
  assert.equal(rows[1].id, 'ex-mid');
  assert.equal(rows[2].id, 'ex-old');
});

test('listExports: limit caps the result count', () => {
  freshDb();
  upsertAccount({ id: 'acc-lim', name: 'Artist' });
  for (let i = 1; i <= 5; i++) {
    recordExport({ accountId: 'acc-lim', kind: 'report', format: 'pdf', createdAt: `2026-0${i}-01T00:00:00.000Z` });
  }
  const rows = listExports({ accountId: 'acc-lim', limit: 3 });
  assert.equal(rows.length, 3, 'limit respected');
  // Should be the three newest.
  assert.equal(rows[0].range_label, null); // we didn't set rangeLabel, just checking count
});

test('listExports: default limit of 20 does not over-return', () => {
  freshDb();
  upsertAccount({ id: 'acc-def', name: 'Artist' });
  for (let i = 1; i <= 25; i++) {
    const mo = String(i % 12 + 1).padStart(2, '0');
    recordExport({ accountId: 'acc-def', kind: 'report', format: 'pdf', createdAt: `2026-${mo}-01T00:00:00.000Z` });
  }
  const rows = listExports({ accountId: 'acc-def' });
  assert.ok(rows.length <= 20, `default limit should be at most 20, got ${rows.length}`);
});

test('listExports: only returns rows for the queried account', () => {
  freshDb();
  upsertAccount({ id: 'acc-a', name: 'A' });
  upsertAccount({ id: 'acc-b', name: 'B' });
  recordExport({ accountId: 'acc-a', kind: 'report', format: 'pdf' });
  recordExport({ accountId: 'acc-b', kind: 'report', format: 'pdf' });
  const rows = listExports({ accountId: 'acc-a' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].account_id, 'acc-a');
});

// ---------------------------------------------------------------------------
// listExports — workspace-wide (null accountId)
// ---------------------------------------------------------------------------

test('listExports: null accountId returns only workspace-wide rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-ws', name: 'Artist' });
  recordExport({ accountId: 'acc-ws', kind: 'report', format: 'pdf' });          // per-account
  recordExport({ kind: 'spreadsheet', format: 'google-sheets' });                // workspace-wide
  recordExport({ kind: 'spreadsheet', format: 'excel' });                         // workspace-wide

  const wsRows = listExports({ accountId: null });
  assert.equal(wsRows.length, 2, 'only workspace-wide rows returned when accountId is null');
  for (const r of wsRows) {
    assert.equal(r.account_id, null, 'each returned row must have null account_id');
  }
});

test('listExports: returns empty array when no exports exist', () => {
  freshDb();
  const rows = listExports({ accountId: null });
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, 0);
});

// ---------------------------------------------------------------------------
// getExport
// ---------------------------------------------------------------------------

test('getExport: returns the row by id', () => {
  freshDb();
  upsertAccount({ id: 'acc-get', name: 'Artist' });
  const r = recordExport({ accountId: 'acc-get', kind: 'report', format: 'pdf', rangeLabel: 'Q2 2026', filePath: '/tmp/q2.pdf' });
  const row = getExport(r.id);
  assert.ok(row, 'row should be found');
  assert.equal(row.id, r.id);
  assert.equal(row.account_id, 'acc-get');
  assert.equal(row.kind, 'report');
  assert.equal(row.format, 'pdf');
  assert.equal(row.range_label, 'Q2 2026');
  assert.equal(row.file_path, '/tmp/q2.pdf');
});

test('getExport: returns null for a non-existent id', () => {
  freshDb();
  const row = getExport('does-not-exist');
  assert.equal(row, null);
});

// ---------------------------------------------------------------------------
// Account delete → SET NULL on export_history.account_id
// ---------------------------------------------------------------------------

test('deleting an account SET NULLs export_history rows (history survives)', () => {
  freshDb();
  upsertAccount({ id: 'acc-del', name: 'Artist' });
  const r = recordExport({ accountId: 'acc-del', kind: 'report', format: 'pdf' });
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run('acc-del');
  const row = getExport(r.id);
  assert.ok(row, 'export record must survive account delete');
  assert.equal(row.account_id, null, 'account_id nulled (SET NULL), not deleted');
});
