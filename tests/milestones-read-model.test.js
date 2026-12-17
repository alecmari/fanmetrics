'use strict';

// Milestones read model tests.
//
// Exercises: honest-empty states (no DB, missing account, archived account,
// no milestones), correct date/label surfacing, ascending-date ordering,
// account isolation (artist A cannot read artist B's milestones), and
// the EMPTY spread contract (caller can mutate the return without poisoning
// the shared frozen constant).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'milestones-read-model-'));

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
const { loadMilestones, EMPTY } = require('../electron/v2/read-models/milestones-read-model');
const { createMilestone } = require('../electron/v2/write-models/milestones');
const { upsertAccount } = require('../electron/v2/write-models/accounts');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `milestones-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const A2 = 'aaaaaaaa-0000-0000-0000-000000000002';
const NOW = new Date().toISOString();

// ---------------------------------------------------------------------------
// Honest empty states
// ---------------------------------------------------------------------------

test('milestones: missing account returns honest empty (milestones:[])', () => {
  freshDb();
  const result = loadMilestones('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.ok(Array.isArray(result.milestones));
  assert.deepStrictEqual(result.milestones, []);
  // EMPTY spread — generatedAt should be a string (or null in EMPTY constant)
  // but the missing-account path returns { ...EMPTY } which has generatedAt: null.
  assert.strictEqual(result.generatedAt, null);
  closeDatabase();
});

test('milestones: archived account returns honest empty', () => {
  freshDb();
  const db = getDb();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived Artist', NOW, NOW, NOW);
  const result = loadMilestones(A1);
  assert.deepStrictEqual(result.milestones, []);
  assert.strictEqual(result.generatedAt, null);
  closeDatabase();
});

test('milestones: account with no milestones returns empty array (not null, not undefined)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  const result = loadMilestones(A1);
  assert.ok(Array.isArray(result.milestones), 'milestones must be an array');
  assert.strictEqual(result.milestones.length, 0);
  assert.ok(typeof result.generatedAt === 'string', 'generatedAt should be a string when db is live');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Correct shape
// ---------------------------------------------------------------------------

test('milestones: returns { id, date, label } — no extra columns', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  const r = createMilestone({ accountId: A1, date: '2026-03-15', label: 'Album launch' });
  const result = loadMilestones(A1);
  assert.strictEqual(result.milestones.length, 1);
  const m = result.milestones[0];
  assert.strictEqual(m.id, r.id);
  assert.strictEqual(m.date, '2026-03-15', 'date should be bare YYYY-MM-DD');
  assert.strictEqual(m.label, 'Album launch');
  // No extra columns (account_id, created_at should NOT be surfaced to the VM).
  assert.ok(!('account_id' in m), 'account_id must not leak into the VM');
  assert.ok(!('milestone_date' in m), 'raw milestone_date column must not be exposed');
  assert.ok(!('created_at' in m), 'created_at must not be in the VM');
  closeDatabase();
});

test('milestones: generatedAt is an ISO timestamp string', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  const before = Date.now();
  const result = loadMilestones(A1);
  const after = Date.now();
  assert.ok(typeof result.generatedAt === 'string');
  const ts = Date.parse(result.generatedAt);
  assert.ok(ts >= before && ts <= after, 'generatedAt should be within the call window');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

test('milestones: sorted by date ascending', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  createMilestone({ accountId: A1, date: '2026-06-01', label: 'Tour end' });
  createMilestone({ accountId: A1, date: '2026-01-15', label: 'Album launch' });
  createMilestone({ accountId: A1, date: '2026-03-10', label: 'Single drop' });

  const result = loadMilestones(A1);
  assert.strictEqual(result.milestones.length, 3);
  assert.deepStrictEqual(
    result.milestones.map(m => m.date),
    ['2026-01-15', '2026-03-10', '2026-06-01'],
    'milestones must be in ascending date order'
  );
  closeDatabase();
});

test('milestones: same-date entries are stable (rowid tiebreak — not thrown away)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  createMilestone({ accountId: A1, date: '2026-04-01', label: 'First Event' });
  createMilestone({ accountId: A1, date: '2026-04-01', label: 'Second Event' });
  createMilestone({ accountId: A1, date: '2026-04-01', label: 'Third Event' });

  const result = loadMilestones(A1);
  // All three same-date milestones must be present (NOT idempotently collapsed).
  assert.strictEqual(result.milestones.length, 3);
  // rowid ordering preserves insertion order within the same date.
  assert.strictEqual(result.milestones[0].label, 'First Event');
  assert.strictEqual(result.milestones[1].label, 'Second Event');
  assert.strictEqual(result.milestones[2].label, 'Third Event');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Account isolation
// ---------------------------------------------------------------------------

test('milestones: artist A cannot read artist B milestones', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  createMilestone({ accountId: A2, date: '2026-05-01', label: 'B Event' });

  const result = loadMilestones(A1);
  assert.deepStrictEqual(result.milestones, [], 'A1 must see none of A2\'s milestones');
  closeDatabase();
});

test('milestones: each account only sees its own milestones', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  createMilestone({ accountId: A1, date: '2026-01-01', label: 'A Event 1' });
  createMilestone({ accountId: A1, date: '2026-02-01', label: 'A Event 2' });
  createMilestone({ accountId: A2, date: '2026-03-01', label: 'B Event 1' });

  const a1 = loadMilestones(A1);
  const a2 = loadMilestones(A2);
  assert.strictEqual(a1.milestones.length, 2);
  assert.ok(a1.milestones.every(m => m.label.startsWith('A')));
  assert.strictEqual(a2.milestones.length, 1);
  assert.strictEqual(a2.milestones[0].label, 'B Event 1');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// EMPTY spread contract — caller cannot mutate the frozen constant
// ---------------------------------------------------------------------------

test('milestones: early-exit returns a mutable fresh array — EMPTY constant stays frozen', () => {
  freshDb();
  // Missing account path returns a fresh { milestones: [], generatedAt: null }.
  const result = loadMilestones('aaaaaaaa-0000-0000-0000-00000000beef');
  // The returned milestones array is fresh (not the frozen EMPTY reference) —
  // push must NOT throw.
  assert.doesNotThrow(() => { result.milestones.push({ id: 'x', date: '2026-01-01', label: 'x' }); });
  // The shared EMPTY constant must remain unaffected.
  assert.strictEqual(EMPTY.milestones.length, 0, 'EMPTY.milestones must remain frozen/empty');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Cascade: milestones removed when account is deleted
// ---------------------------------------------------------------------------

test('milestones: cascade-deleted with account (read model returns empty after delete)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  createMilestone({ accountId: A1, date: '2026-04-01', label: 'Event' });

  // Confirm the milestone exists first.
  assert.strictEqual(loadMilestones(A1).milestones.length, 1);

  // Delete the account — cascade removes the milestone row AND the account row,
  // so the read model's account guard fires and returns EMPTY.
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run(A1);
  const result = loadMilestones(A1);
  assert.deepStrictEqual(result.milestones, []);
  closeDatabase();
});
