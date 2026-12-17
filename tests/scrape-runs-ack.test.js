'use strict';

// Migration 012 behavior tests — dismissible failed runs.
//
//   1. write-model: acknowledgeRuns / acknowledgeAllFailed are idempotent
//      (first acknowledgement timestamp wins; re-ack is a no-op) and scoped
//      correctly (accountId / before cutoffs; only failed rows for ack-all).
//   2. read-model: failedLast24h EXCLUDES acknowledged runs; feed rows carry
//      acknowledgedAt; opts.includeAcknowledged=false drops them from the
//      feed while the default keeps them (history stays honest).
//   3. validators: the IPC-boundary shapes reject garbage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'scrape-runs-ack-'));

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
const { acknowledgeRuns, acknowledgeAllFailed } = require('../electron/v2/write-models/scrape-runs');
const { loadActivity } = require('../electron/v2/read-models/activity-read-model');
const { validateActivityAckPayload, validateActivityAckAllOpts } = require('../electron/shared/validate');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `ack-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-000000000901';
const A2 = 'aaaaaaaa-0000-0000-0000-000000000902';

function seedAccount(db, id, name) {
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, name, now, now);
}

function seedRun(db, id, accountId, status, startedAt) {
  db.prepare(`
    INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
    VALUES (?, ?, 'tiktok', 'tiktok', 'dashboard', ?, ?, '{}')
  `).run(id, accountId, status, startedAt);
}

function ackAt(db, id) {
  return db.prepare('SELECT acknowledged_at FROM scrape_runs WHERE id = ?').get(id).acknowledged_at;
}

// Recent ISO timestamps (inside the 24h rollup window).
function minutesAgo(n) {
  return new Date(Date.now() - n * 60 * 1000).toISOString();
}

// ---------------------------------------------------------------------------
// Write model — acknowledgeRuns
// ---------------------------------------------------------------------------

test('ack: acknowledgeRuns sets acknowledged_at on the named runs only', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(60));
  seedRun(db, 'run-f2', A1, 'failed', minutesAgo(50));

  const result = acknowledgeRuns({ runIds: ['run-f1'] });
  assert.equal(result.ok, true);
  assert.equal(result.changed, 1);
  assert.ok(ackAt(db, 'run-f1'), 'run-f1 acknowledged');
  assert.equal(ackAt(db, 'run-f2'), null, 'run-f2 untouched');
  closeDatabase();
});

test('ack: acknowledgeRuns is idempotent — first acknowledgement timestamp wins', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(60));

  const first = acknowledgeRuns({ runIds: ['run-f1'] });
  assert.equal(first.changed, 1);
  const stamp = ackAt(db, 'run-f1');
  assert.ok(stamp);

  const second = acknowledgeRuns({ runIds: ['run-f1'] });
  assert.equal(second.ok, true);
  assert.equal(second.changed, 0, 're-ack is a no-op');
  assert.equal(ackAt(db, 'run-f1'), stamp, 'original timestamp preserved');
  closeDatabase();
});

test('ack: acknowledgeRuns with unknown ids / empty list is a safe no-op', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(60));

  assert.deepEqual(acknowledgeRuns({ runIds: ['nope'] }), { ok: true, changed: 0 });
  assert.deepEqual(acknowledgeRuns({ runIds: [] }), { ok: true, changed: 0 });
  assert.equal(ackAt(db, 'run-f1'), null);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Write model — acknowledgeAllFailed
// ---------------------------------------------------------------------------

test('ack-all: only failed+unacknowledged rows are touched; success/running stay NULL', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-ok', A1, 'success', minutesAgo(60));
  seedRun(db, 'run-live', A1, 'running', minutesAgo(5));
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(50));
  seedRun(db, 'run-f2', A1, 'failed', minutesAgo(40));
  acknowledgeRuns({ runIds: ['run-f2'] }); // pre-acknowledged

  const result = acknowledgeAllFailed();
  assert.equal(result.changed, 1, 'only the one unacknowledged failure');
  assert.ok(ackAt(db, 'run-f1'));
  assert.equal(ackAt(db, 'run-ok'), null);
  assert.equal(ackAt(db, 'run-live'), null);

  // Idempotent — nothing left to acknowledge.
  assert.equal(acknowledgeAllFailed().changed, 0);
  closeDatabase();
});

test('ack-all: accountId scopes to one artist; before is an exclusive started_at cutoff', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  seedRun(db, 'run-a1-old', A1, 'failed', minutesAgo(120));
  seedRun(db, 'run-a1-new', A1, 'failed', minutesAgo(10));
  seedRun(db, 'run-a2', A2, 'failed', minutesAgo(120));

  const cutoff = minutesAgo(30);
  const result = acknowledgeAllFailed({ accountId: A1, before: cutoff });
  assert.equal(result.changed, 1, 'only A1 runs started before the cutoff');
  assert.ok(ackAt(db, 'run-a1-old'));
  assert.equal(ackAt(db, 'run-a1-new'), null, 'a failure newer than the snapshot survives');
  assert.equal(ackAt(db, 'run-a2'), null, 'other artist untouched');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Read model — failedLast24h exclusion + feed behavior
// ---------------------------------------------------------------------------

test('read: failedLast24h excludes acknowledged runs; success count unaffected', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-ok', A1, 'success', minutesAgo(60));
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(50));
  seedRun(db, 'run-f2', A1, 'failed', minutesAgo(40));

  assert.equal(loadActivity().failedLast24h, 2, 'both failures count before ack');

  acknowledgeRuns({ runIds: ['run-f1'] });
  let vm = loadActivity();
  assert.equal(vm.failedLast24h, 1, 'acknowledged failure no longer counted');
  assert.equal(vm.successLast24h, 1, 'success rollup unaffected');

  acknowledgeAllFailed();
  vm = loadActivity();
  assert.equal(vm.failedLast24h, 0, 'dismiss-all calms the pill to zero');
  closeDatabase();
});

test('read: feed rows carry id + acknowledgedAt; acknowledged rows stay in the feed by default', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(50));
  acknowledgeRuns({ runIds: ['run-f1'] });

  const vm = loadActivity();
  assert.equal(vm.runs.length, 1, 'acknowledged run still in the feed (history stays honest)');
  const row = vm.runs[0];
  assert.equal(row.id, 'run-f1');
  assert.ok(row.acknowledgedAt, 'feed row carries acknowledgedAt');
  closeDatabase();
});

test('read: includeAcknowledged=false drops acknowledged rows from the feed', () => {
  const db = freshDb();
  seedAccount(db, A1, 'Artist One');
  seedRun(db, 'run-f1', A1, 'failed', minutesAgo(50));
  seedRun(db, 'run-f2', A1, 'failed', minutesAgo(40));
  acknowledgeRuns({ runIds: ['run-f1'] });

  const trimmed = loadActivity({ includeAcknowledged: false });
  assert.equal(trimmed.runs.length, 1);
  assert.equal(trimmed.runs[0].id, 'run-f2');
  assert.equal(trimmed.runs[0].acknowledgedAt, null);

  const full = loadActivity({ includeAcknowledged: true });
  assert.equal(full.runs.length, 2, 'explicit true matches the default');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Validators — IPC boundary shapes
// ---------------------------------------------------------------------------

test('validate: ack payload requires a bounded non-empty runIds array of safe ids', () => {
  assert.deepEqual(validateActivityAckPayload({ runIds: ['run_abc'] }), { runIds: ['run_abc'] });
  assert.throws(() => validateActivityAckPayload(null), /Invalid activity ack payload/);
  assert.throws(() => validateActivityAckPayload({ runIds: [] }), /non-empty/);
  assert.throws(() => validateActivityAckPayload({ runIds: 'run_abc' }), /non-empty array/);
  assert.throws(() => validateActivityAckPayload({ runIds: [42] }), /must be a string/);
  assert.throws(() => validateActivityAckPayload({ runIds: ['../etc/passwd'] }), /invalid/);
  assert.throws(
    () => validateActivityAckPayload({ runIds: Array.from({ length: 201 }, (_, i) => `run_${i}`) }),
    /at most 200/,
  );
});

test('validate: ackAllFailed opts accept {}, accountId (UUID), and ISO before', () => {
  assert.deepEqual(validateActivityAckAllOpts(null), {});
  assert.deepEqual(validateActivityAckAllOpts({}), {});
  const iso = '2026-06-11T10:00:00.000Z';
  assert.deepEqual(
    validateActivityAckAllOpts({ accountId: A1, before: iso }),
    { accountId: A1, before: iso },
  );
  assert.throws(() => validateActivityAckAllOpts({ accountId: 'not-a-uuid' }), /Invalid account ID/);
  assert.throws(() => validateActivityAckAllOpts({ before: 'yesterday' }), /ISO timestamp/);
  assert.throws(() => validateActivityAckAllOpts({ before: 42 }), /ISO timestamp/);
  assert.throws(() => validateActivityAckAllOpts([]), /Invalid activity ackAllFailed opts/);
});
