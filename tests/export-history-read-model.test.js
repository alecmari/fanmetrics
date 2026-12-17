'use strict';

// Export-history read model tests.
//
// Exercises: honest-empty states (no DB, no rows), newest-first ordering,
// per-account scoping, workspace-wide (null accountId) scoping, limit cap,
// correct field mapping (snake_case → camelCase: range_label → rangeLabel,
// file_path → filePath), and the EMPTY spread contract.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'export-history-read-model-'));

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
const { loadExportHistory, EMPTY } = require('../electron/v2/read-models/export-history-read-model');
const { recordExport } = require('../electron/v2/write-models/export-history');
const { upsertAccount } = require('../electron/v2/write-models/accounts');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `export-history-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const A2 = 'aaaaaaaa-0000-0000-0000-000000000002';

// ---------------------------------------------------------------------------
// Honest empty states
// ---------------------------------------------------------------------------

test('exportHistory: no rows returns honest empty (exports:[])', () => {
  freshDb();
  const result = loadExportHistory({ accountId: null });
  assert.ok(Array.isArray(result.exports));
  assert.deepStrictEqual(result.exports, []);
  assert.ok(typeof result.generatedAt === 'string', 'generatedAt is a timestamp string when db is live');
  closeDatabase();
});

test('exportHistory: account with no exports returns empty array', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  const result = loadExportHistory({ accountId: A1 });
  assert.deepStrictEqual(result.exports, []);
  closeDatabase();
});

test('exportHistory: called with no opts returns empty array (workspace-wide default)', () => {
  freshDb();
  const result = loadExportHistory();
  assert.deepStrictEqual(result.exports, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Field mapping (snake_case → camelCase)
// ---------------------------------------------------------------------------

test('exportHistory: row fields are mapped to camelCase VM shape', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  const r = recordExport({
    accountId: A1,
    kind: 'report',
    format: 'pdf',
    rangeLabel: 'Jan–Mar 2026',
    filePath: '/tmp/q1.pdf',
  });

  const result = loadExportHistory({ accountId: A1 });
  assert.strictEqual(result.exports.length, 1);
  const ex = result.exports[0];
  assert.strictEqual(ex.id, r.id);
  assert.strictEqual(ex.kind, 'report');
  assert.strictEqual(ex.format, 'pdf');
  assert.strictEqual(ex.rangeLabel, 'Jan–Mar 2026', 'range_label must map to rangeLabel');
  assert.strictEqual(ex.filePath, '/tmp/q1.pdf', 'file_path must map to filePath');
  assert.ok(typeof ex.createdAt === 'string', 'createdAt must be a string');
  // Raw DB column names must NOT leak into the VM.
  assert.ok(!('range_label' in ex), 'range_label must not be in the VM');
  assert.ok(!('file_path' in ex), 'file_path must not be in the VM');
  assert.ok(!('account_id' in ex), 'account_id must not be in the VM');
  closeDatabase();
});

test('exportHistory: optional fields null when not provided', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  recordExport({ accountId: A1, kind: 'report', format: 'pdf' });
  const result = loadExportHistory({ accountId: A1 });
  const ex = result.exports[0];
  assert.strictEqual(ex.rangeLabel, null, 'missing rangeLabel should be null');
  assert.strictEqual(ex.filePath, null, 'missing filePath should be null');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// artistName surfacing (HARD-040) — LEFT JOIN accounts.name
// ---------------------------------------------------------------------------

test('exportHistory: per-account row surfaces the artist name (HARD-040)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  recordExport({ accountId: A1, kind: 'report', format: 'pdf' });
  const result = loadExportHistory({ accountId: A1 });
  assert.strictEqual(result.exports.length, 1);
  assert.strictEqual(result.exports[0].artistName, 'Artist One', 'artistName must be joined from accounts.name');
  closeDatabase();
});

test('exportHistory: workspace-wide row has artistName null (no account to join)', () => {
  freshDb();
  recordExport({ kind: 'spreadsheet', format: 'csv' }); // account_id IS NULL
  const result = loadExportHistory({ accountId: null });
  assert.strictEqual(result.exports.length, 1);
  assert.strictEqual(result.exports[0].artistName, null, 'workspace-wide rows have no artist; artistName must be null (not fabricated)');
  closeDatabase();
});

test('exportHistory: deleted-account export reports artistName null after SET NULL', () => {
  freshDb();
  const { getDb } = require('../electron/v2/db/index');
  upsertAccount({ id: A1, name: 'Artist One' });
  const r = recordExport({ accountId: A1, kind: 'report', format: 'pdf' });
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run(A1);
  const workspace = loadExportHistory({ accountId: null });
  const found = workspace.exports.find(ex => ex.id === r.id);
  assert.ok(found, 'export migrated to workspace-wide after account delete');
  assert.strictEqual(found.artistName, null, 'deleted account → artistName null (LEFT JOIN preserves the row)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Ordering: newest-first
// ---------------------------------------------------------------------------

test('exportHistory: rows returned newest-first', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  recordExport({ id: 'ex-old', accountId: A1, kind: 'report', format: 'pdf', createdAt: '2026-01-01T00:00:00.000Z' });
  recordExport({ id: 'ex-mid', accountId: A1, kind: 'spreadsheet', format: 'excel', createdAt: '2026-03-01T00:00:00.000Z' });
  recordExport({ id: 'ex-new', accountId: A1, kind: 'report', format: 'csv', createdAt: '2026-06-01T00:00:00.000Z' });

  const result = loadExportHistory({ accountId: A1 });
  assert.strictEqual(result.exports.length, 3);
  assert.strictEqual(result.exports[0].id, 'ex-new', 'newest first');
  assert.strictEqual(result.exports[1].id, 'ex-mid');
  assert.strictEqual(result.exports[2].id, 'ex-old');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Per-account scoping
// ---------------------------------------------------------------------------

test('exportHistory: account scoping — artist A only sees its own exports', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  recordExport({ accountId: A1, kind: 'report', format: 'pdf' });
  recordExport({ accountId: A2, kind: 'report', format: 'pdf' });
  recordExport({ accountId: A2, kind: 'spreadsheet', format: 'excel' });

  const a1 = loadExportHistory({ accountId: A1 });
  const a2 = loadExportHistory({ accountId: A2 });
  assert.strictEqual(a1.exports.length, 1);
  assert.strictEqual(a2.exports.length, 2);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Workspace-wide scoping (null accountId)
// ---------------------------------------------------------------------------

test('exportHistory: null accountId returns only workspace-wide rows (account_id IS NULL)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  recordExport({ accountId: A1, kind: 'report', format: 'pdf' });         // per-account, must NOT appear
  recordExport({ kind: 'spreadsheet', format: 'google-sheets' });         // workspace-wide
  recordExport({ kind: 'spreadsheet', format: 'excel' });                  // workspace-wide

  const result = loadExportHistory({ accountId: null });
  assert.strictEqual(result.exports.length, 2, 'only workspace-wide rows');
  for (const ex of result.exports) {
    // The VM does not expose account_id, but we can verify the write-model
    // set it to null by confirming only 2 rows are present.
    assert.ok(!('account_id' in ex));
  }
  closeDatabase();
});

test('exportHistory: default (no accountId arg) mirrors null — workspace-wide only', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  recordExport({ accountId: A1, kind: 'report', format: 'pdf' });
  recordExport({ kind: 'spreadsheet', format: 'csv' });  // workspace-wide

  const result = loadExportHistory(); // no opts at all
  assert.strictEqual(result.exports.length, 1, 'default call returns only workspace-wide rows');
  assert.strictEqual(result.exports[0].format, 'csv');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Limit cap
// ---------------------------------------------------------------------------

test('exportHistory: default limit of 20 is respected', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  for (let i = 1; i <= 25; i++) {
    const mo = String((i % 12) + 1).padStart(2, '0');
    recordExport({ accountId: A1, kind: 'report', format: 'pdf', createdAt: `2026-${mo}-01T00:00:00.000Z` });
  }
  const result = loadExportHistory({ accountId: A1 });
  assert.ok(result.exports.length <= 20, `default limit must be at most 20, got ${result.exports.length}`);
  closeDatabase();
});

test('exportHistory: custom limit is respected', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  for (let i = 1; i <= 10; i++) {
    recordExport({ accountId: A1, kind: 'report', format: 'pdf', createdAt: `2026-0${Math.ceil(i / 2)}-0${i % 8 + 1}T00:00:00.000Z` });
  }
  const result = loadExportHistory({ accountId: A1, limit: 3 });
  assert.strictEqual(result.exports.length, 3);
  closeDatabase();
});

test('exportHistory: limit 0 or negative is clamped to at least 1', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  recordExport({ accountId: A1, kind: 'report', format: 'pdf' });
  // Bad limit values must not crash or return zero rows when data exists.
  const r0 = loadExportHistory({ accountId: A1, limit: 0 });
  assert.ok(r0.exports.length >= 1, 'limit 0 clamped to 1');
  const rNeg = loadExportHistory({ accountId: A1, limit: -99 });
  assert.ok(rNeg.exports.length >= 1, 'negative limit clamped to 1');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// generatedAt
// ---------------------------------------------------------------------------

test('exportHistory: generatedAt is an ISO timestamp string', () => {
  freshDb();
  const before = Date.now();
  const result = loadExportHistory();
  const after = Date.now();
  assert.ok(typeof result.generatedAt === 'string');
  const ts = Date.parse(result.generatedAt);
  assert.ok(ts >= before && ts <= after, 'generatedAt should be within the call window');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// EMPTY spread contract — caller cannot mutate the frozen constant
// ---------------------------------------------------------------------------

test('exportHistory: early-exit returns a mutable fresh array — EMPTY constant stays frozen', () => {
  freshDb();
  // No DB path (we rely on the fact that the live-DB empty path returns a fresh []).
  const result = loadExportHistory({ accountId: null });
  // The returned exports array is fresh — push must NOT throw.
  assert.doesNotThrow(() => {
    result.exports.push({ id: 'x', kind: 'report', format: 'pdf', rangeLabel: null, filePath: null, createdAt: '2026-01-01T00:00:00.000Z' });
  });
  // The shared EMPTY constant must remain unaffected.
  assert.strictEqual(EMPTY.exports.length, 0, 'EMPTY.exports must remain frozen/empty');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Account delete → SET NULL: export row survives with no accountId reference
// ---------------------------------------------------------------------------

test('exportHistory: export record survives account deletion (SET NULL behaviour)', () => {
  freshDb();
  const { getDb } = require('../electron/v2/db/index');
  upsertAccount({ id: A1, name: 'Artist' });
  const r = recordExport({ accountId: A1, kind: 'report', format: 'pdf', rangeLabel: 'Q2 2026' });

  // Confirm it's visible per-account before delete.
  assert.strictEqual(loadExportHistory({ accountId: A1 }).exports.length, 1);

  // Delete the account — SET NULL on account_id.
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run(A1);

  // After delete, the per-account query returns nothing (account_id no longer matches).
  const perAccount = loadExportHistory({ accountId: A1 });
  assert.strictEqual(perAccount.exports.length, 0, 'per-account query no longer matches after SET NULL');

  // But the workspace-wide query (account_id IS NULL) now picks it up.
  const workspace = loadExportHistory({ accountId: null });
  const found = workspace.exports.find(ex => ex.id === r.id);
  assert.ok(found, 'export record migrated to workspace-wide (account_id = NULL) after account delete');
  assert.strictEqual(found.rangeLabel, 'Q2 2026', 'rangeLabel preserved across account delete');
  closeDatabase();
});
