'use strict';

// Milestones write-model: createMilestone / listMilestones / deleteMilestone
// round-trip; cascade via account delete; guard against missing required fields.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-milestones-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { createMilestone, listMilestones, deleteMilestone } = require('../electron/v2/write-models/milestones');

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
// createMilestone
// ---------------------------------------------------------------------------

test('createMilestone: inserts a row and returns expected shape', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  const result = createMilestone({ accountId: 'acc-1', date: '2026-03-15', label: 'Album launch' });
  assert.ok(result, 'should return a result');
  assert.equal(result.ok, true);
  assert.ok(result.id, 'should return an id');
  assert.equal(result.accountId, 'acc-1');
  assert.equal(result.date, '2026-03-15');
  assert.equal(result.label, 'Album launch');
  assert.ok(result.createdAt, 'createdAt must be set');

  const row = getDb().prepare('SELECT * FROM milestones WHERE id = ?').get(result.id);
  assert.ok(row, 'row should exist in DB');
  assert.equal(row.account_id, 'acc-1');
  assert.equal(row.milestone_date, '2026-03-15');
  assert.equal(row.label, 'Album launch');
});

test('createMilestone: each call mints a new row (no dedup)', () => {
  freshDb();
  upsertAccount({ id: 'acc-2', name: 'Artist' });
  const r1 = createMilestone({ accountId: 'acc-2', date: '2026-01-01', label: 'New Year' });
  const r2 = createMilestone({ accountId: 'acc-2', date: '2026-01-01', label: 'New Year' });
  assert.notEqual(r1.id, r2.id, 'each call is a distinct row');
  const n = getDb().prepare('SELECT COUNT(*) n FROM milestones WHERE account_id = ?').get('acc-2').n;
  assert.equal(n, 2, 'two separate milestone rows for the same date+label');
});

test('createMilestone: accepts a full ISO date string and stores YYYY-MM-DD', () => {
  freshDb();
  upsertAccount({ id: 'acc-iso', name: 'Artist' });
  const r = createMilestone({ accountId: 'acc-iso', date: '2026-06-07T12:00:00.000Z', label: 'Release' });
  assert.equal(r.date, '2026-06-07', 'ISO timestamp truncated to date key');
  const row = getDb().prepare('SELECT milestone_date FROM milestones WHERE id = ?').get(r.id);
  assert.equal(row.milestone_date, '2026-06-07');
});

test('createMilestone: uses an explicit id when provided', () => {
  freshDb();
  upsertAccount({ id: 'acc-eid', name: 'Artist' });
  const r = createMilestone({ id: 'ms-explicit', accountId: 'acc-eid', date: '2026-04-01', label: 'Tour' });
  assert.equal(r.id, 'ms-explicit');
});

test('createMilestone: returns null when required fields are missing', () => {
  freshDb();
  upsertAccount({ id: 'acc-null', name: 'Artist' });
  assert.equal(createMilestone({ date: '2026-01-01', label: 'X' }), null, 'missing accountId');
  assert.equal(createMilestone({ accountId: 'acc-null', label: 'X' }), null, 'missing date');
  assert.equal(createMilestone({ accountId: 'acc-null', date: '2026-01-01' }), null, 'missing label');
});

// ---------------------------------------------------------------------------
// listMilestones
// ---------------------------------------------------------------------------

test('listMilestones: returns rows sorted by milestone_date ASC', () => {
  freshDb();
  upsertAccount({ id: 'acc-list', name: 'Artist' });
  createMilestone({ accountId: 'acc-list', date: '2026-06-01', label: 'C' });
  createMilestone({ accountId: 'acc-list', date: '2026-01-15', label: 'A' });
  createMilestone({ accountId: 'acc-list', date: '2026-03-10', label: 'B' });
  const rows = listMilestones('acc-list');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].label, 'A', 'first row should be the earliest date');
  assert.equal(rows[1].label, 'B');
  assert.equal(rows[2].label, 'C');
});

test('listMilestones: returns empty array for account with no milestones', () => {
  freshDb();
  upsertAccount({ id: 'acc-empty', name: 'Artist' });
  const rows = listMilestones('acc-empty');
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, 0);
});

test('listMilestones: limit option caps the result set', () => {
  freshDb();
  upsertAccount({ id: 'acc-lim', name: 'Artist' });
  for (let i = 1; i <= 5; i++) {
    createMilestone({ accountId: 'acc-lim', date: `2026-0${i}-01`, label: `M${i}` });
  }
  const rows = listMilestones('acc-lim', { limit: 3 });
  assert.equal(rows.length, 3, 'limit applied');
});

test('listMilestones: only returns milestones for the queried account', () => {
  freshDb();
  upsertAccount({ id: 'acc-x', name: 'X' });
  upsertAccount({ id: 'acc-y', name: 'Y' });
  createMilestone({ accountId: 'acc-x', date: '2026-01-01', label: 'X event' });
  createMilestone({ accountId: 'acc-y', date: '2026-01-01', label: 'Y event' });
  const xRows = listMilestones('acc-x');
  assert.equal(xRows.length, 1);
  assert.equal(xRows[0].label, 'X event');
});

// ---------------------------------------------------------------------------
// deleteMilestone
// ---------------------------------------------------------------------------

test('deleteMilestone: removes the row and returns removed=1', () => {
  freshDb();
  upsertAccount({ id: 'acc-del', name: 'Artist' });
  const r = createMilestone({ accountId: 'acc-del', date: '2026-05-01', label: 'Event' });
  const result = deleteMilestone(r.id);
  assert.equal(result.ok, true);
  assert.equal(result.removed, 1);
  const row = getDb().prepare('SELECT * FROM milestones WHERE id = ?').get(r.id);
  assert.equal(row, undefined, 'row should be gone');
});

test('deleteMilestone: returns removed=0 for a non-existent id (idempotent)', () => {
  freshDb();
  const result = deleteMilestone('does-not-exist');
  assert.equal(result.ok, true);
  assert.equal(result.removed, 0, 'idempotent: no-op when id missing');
});

test('deleteMilestone: only removes the targeted row, leaves others intact', () => {
  freshDb();
  upsertAccount({ id: 'acc-partial', name: 'Artist' });
  const r1 = createMilestone({ accountId: 'acc-partial', date: '2026-01-01', label: 'Keep' });
  const r2 = createMilestone({ accountId: 'acc-partial', date: '2026-02-01', label: 'Delete me' });
  deleteMilestone(r2.id);
  const rows = listMilestones('acc-partial');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, r1.id);
});

// ---------------------------------------------------------------------------
// Account cascade
// ---------------------------------------------------------------------------

test('milestones are cascade-deleted when the account is deleted', () => {
  freshDb();
  upsertAccount({ id: 'acc-casc', name: 'Artist' });
  createMilestone({ accountId: 'acc-casc', date: '2026-01-01', label: 'A' });
  createMilestone({ accountId: 'acc-casc', date: '2026-02-01', label: 'B' });
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run('acc-casc');
  const n = getDb().prepare('SELECT COUNT(*) n FROM milestones WHERE account_id = ?').get('acc-casc').n;
  assert.equal(n, 0, 'cascade delete removes all milestones for the account');
});
