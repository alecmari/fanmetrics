'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-health-events-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');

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
// Test 1 — record + read roundtrip
// ---------------------------------------------------------------------------
test('recordHealthEvent → loadRecentHealthEvents roundtrip', () => {
  freshDb();
  const {
    recordHealthEvent, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');

  const result = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    platformKey: 'instagram',
    message: 'Session storage could not be written.',
    detail: { path: '/tmp/test', error: 'ENOSPC' },
  });

  assert.ok(result, 'should return a result');
  assert.equal(result.ok, true, 'ok should be true');
  assert.ok(result.id, 'should have an id');
  assert.ok(result.id.startsWith('he_'), 'id should be prefixed he_');
  assert.equal(result.deduped, undefined, 'should not be deduped on first insert');

  const rows = loadRecentHealthEvents({ limit: 10 });
  assert.ok(Array.isArray(rows), 'loadRecentHealthEvents should return array');
  assert.equal(rows.length, 1, 'should have one row');

  const row = rows[0];
  assert.equal(row.id, result.id);
  assert.equal(row.source, 'sessions');
  assert.equal(row.errorCode, 'E_STORAGE_SAVE_FAILED');
  assert.equal(row.platformKey, 'instagram');
  assert.equal(row.message, 'Session storage could not be written.');
  assert.deepEqual(row.detail, { path: '/tmp/test', error: 'ENOSPC' });
  assert.equal(row.acknowledgedAt, null);
});

// ---------------------------------------------------------------------------
// Test 2 — dedupe-throttle: same key within 6h → deduped:true
// ---------------------------------------------------------------------------
test('dedupe-throttle: identical key within 6h returns deduped:true', () => {
  freshDb();
  const { recordHealthEvent } = require('../electron/v2/write-models/health-events');
  const { upsertAccount } = require('../electron/v2/write-models/accounts');

  // account_id has a FK constraint — create the account before using it.
  upsertAccount({ id: 'acc-dedup-1', name: 'Dedup Test Account' });

  const first = recordHealthEvent({
    source: 'scrape-gate',
    errorCode: 'E_SCRAPE_GATE_DRAIN_TIMEOUT',
    accountId: 'acc-dedup-1',
    platformKey: null,
    message: 'Drain timed out.',
    detail: { elapsedMs: 30001 },
  });
  assert.equal(first.ok, true);
  assert.equal(first.deduped, undefined);

  const second = recordHealthEvent({
    source: 'scrape-gate',
    errorCode: 'E_SCRAPE_GATE_DRAIN_TIMEOUT',
    accountId: 'acc-dedup-1',
    platformKey: null,
    message: 'Drain timed out again.',
    detail: { elapsedMs: 30002 },
  });
  assert.equal(second.ok, true);
  assert.equal(second.deduped, true, 'second identical event within 6h should be deduped');
  assert.equal(second.id, first.id, 'deduped result should return existing id');
});

// ---------------------------------------------------------------------------
// Test 3 — dedupe-throttle: different platform_key → new row
// ---------------------------------------------------------------------------
test('dedupe-throttle: different platformKey → new row inserted', () => {
  freshDb();
  const { recordHealthEvent, loadRecentHealthEvents } = require('../electron/v2/write-models/health-events');

  const a = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    platformKey: 'instagram',
    message: 'Save failed.',
  });
  const b = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    platformKey: 'facebook',
    message: 'Save failed.',
  });

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.deduped, undefined);
  assert.equal(b.deduped, undefined, 'different platformKey should NOT be deduped');
  assert.notEqual(a.id, b.id, 'should have different ids');

  const rows = loadRecentHealthEvents();
  assert.equal(rows.length, 2);
});

// ---------------------------------------------------------------------------
// Test 4 — dedupe-throttle: acknowledged duplicate → new row
// ---------------------------------------------------------------------------
test('dedupe-throttle: acknowledged duplicate → new row (acknowledged events excluded from dedup window)', () => {
  freshDb();
  const {
    recordHealthEvent, acknowledgeHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');

  const first = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_SESSION_STORAGE_CORRUPT',
    platformKey: 'instagram',
    message: 'Corrupt.',
  });
  assert.equal(first.ok, true);

  // Acknowledge the first event
  const ack = acknowledgeHealthEvents({ ids: [first.id] });
  assert.equal(ack.ok, true);
  assert.equal(ack.changed, 1);

  // Now record the same key — should NOT be deduped because the existing row
  // is acknowledged.
  const second = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_SESSION_STORAGE_CORRUPT',
    platformKey: 'instagram',
    message: 'Corrupt again.',
  });
  assert.equal(second.ok, true);
  assert.equal(second.deduped, undefined, 'acknowledged event should not block dedup of new occurrence');
  assert.notEqual(second.id, first.id);

  const rows = loadRecentHealthEvents({ includeAcknowledged: true });
  assert.equal(rows.length, 2);
});

// ---------------------------------------------------------------------------
// Test 5 — acknowledgeHealthEvents idempotency
// ---------------------------------------------------------------------------
test('acknowledgeHealthEvents is idempotent (first timestamp wins)', () => {
  freshDb();
  const {
    recordHealthEvent, acknowledgeHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');

  const r = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    message: 'Save failed.',
  });

  const ack1 = acknowledgeHealthEvents({ ids: [r.id] });
  assert.equal(ack1.changed, 1);

  const ack2 = acknowledgeHealthEvents({ ids: [r.id] });
  assert.equal(ack2.changed, 0, 'second ack should change 0 rows (idempotent)');

  const rows = loadRecentHealthEvents({ includeAcknowledged: true });
  assert.equal(rows.length, 1);
  assert.ok(rows[0].acknowledgedAt, 'acknowledgedAt should be set');
});

// ---------------------------------------------------------------------------
// Test 6 — acknowledgeAllHealthEvents with before= filter
// ---------------------------------------------------------------------------
test('acknowledgeAllHealthEvents respects before timestamp', () => {
  freshDb();
  const {
    recordHealthEvent, acknowledgeAllHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');

  // r1 is backdated to 1 day ago so it falls clearly before the cutoff.
  // r2 uses the default occurred_at (now) so it falls after the cutoff.
  const r1 = recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', message: '1' });
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  getDb().prepare('UPDATE health_events SET occurred_at = ? WHERE id = ?').run(oneDayAgo, r1.id);

  // cutoff is set to 1 hour ago — r1 (1 day ago) is before it, r2 (now) is after.
  const cutoff = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const r2 = recordHealthEvent({ source: 's', errorCode: 'E_SCRAPE_GATE_DRAIN_TIMEOUT', message: '2' });

  // Acknowledge only events before cutoff.
  const ack = acknowledgeAllHealthEvents({ before: cutoff });
  assert.equal(ack.ok, true);
  assert.ok(ack.changed >= 1, 'at least one row should be acknowledged');

  const rows = loadRecentHealthEvents({ includeAcknowledged: true });
  const row1 = rows.find((r) => r.id === r1.id);
  const row2 = rows.find((r) => r.id === r2.id);
  assert.ok(row1 && row1.acknowledgedAt, 'r1 should be acknowledged');
  assert.equal(row2 && row2.acknowledgedAt, null, 'r2 should not be acknowledged');
});

// ---------------------------------------------------------------------------
// Test 6b — HLTH-02: acknowledgeAllHealthEvents({ accountId }) scopes to one
// account — events for other accounts must remain untouched.
// ---------------------------------------------------------------------------
test('acknowledgeAllHealthEvents({ accountId }) only acks that account\'s events (HLTH-02)', () => {
  freshDb();
  const {
    recordHealthEvent, acknowledgeAllHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');
  const { upsertAccount } = require('../electron/v2/write-models/accounts');

  upsertAccount({ id: 'acc-hlth02-a', name: 'Artist A' });
  upsertAccount({ id: 'acc-hlth02-b', name: 'Artist B' });

  const evtA = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    accountId: 'acc-hlth02-a',
    message: 'Artist A failure.',
  });
  const evtB = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    accountId: 'acc-hlth02-b',
    message: 'Artist B failure.',
  });
  // A workspace-level event with no account at all — must not be swept up by
  // a scoped dismiss-all either.
  const evtNone = recordHealthEvent({
    source: 'sessions',
    errorCode: 'E_STORAGE_SAVE_FAILED',
    message: 'Unscoped failure.',
  });

  assert.equal(evtA.ok, true);
  assert.equal(evtB.ok, true);
  assert.equal(evtNone.ok, true);

  // Dismiss-all scoped to account A only.
  const ack = acknowledgeAllHealthEvents({ accountId: 'acc-hlth02-a' });
  assert.equal(ack.ok, true);
  assert.equal(ack.changed, 1, 'only account A\'s single event should be acknowledged');

  const rows = loadRecentHealthEvents({ includeAcknowledged: true });
  const rowA = rows.find((r) => r.id === evtA.id);
  const rowB = rows.find((r) => r.id === evtB.id);
  const rowNone = rows.find((r) => r.id === evtNone.id);

  assert.ok(rowA && rowA.acknowledgedAt, 'account A event should be acknowledged');
  assert.equal(rowB && rowB.acknowledgedAt, null, 'account B event must remain untouched');
  assert.equal(rowNone && rowNone.acknowledgedAt, null, 'unscoped event must remain untouched');
});

// ---------------------------------------------------------------------------
// Test 6c — acknowledgeAllHealthEvents with no accountId keeps the prior
// workspace-wide behavior (backward compatibility).
// ---------------------------------------------------------------------------
test('acknowledgeAllHealthEvents with no accountId acks across all accounts (backward compat)', () => {
  freshDb();
  const {
    recordHealthEvent, acknowledgeAllHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');
  const { upsertAccount } = require('../electron/v2/write-models/accounts');

  upsertAccount({ id: 'acc-hlth02-c', name: 'Artist C' });
  upsertAccount({ id: 'acc-hlth02-d', name: 'Artist D' });

  recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', accountId: 'acc-hlth02-c', message: 'c' });
  recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', accountId: 'acc-hlth02-d', message: 'd' });

  const ack = acknowledgeAllHealthEvents({});
  assert.equal(ack.ok, true);
  assert.equal(ack.changed, 2, 'workspace-wide dismiss-all should ack both accounts\' events');

  const rows = loadRecentHealthEvents({ includeAcknowledged: true });
  assert.ok(rows.every((r) => r.acknowledgedAt), 'all rows should be acknowledged');
});

// ---------------------------------------------------------------------------
// Test 7 — pruneOldHealthEvents respects retentionDays and keeps recent rows
// ---------------------------------------------------------------------------
test('pruneOldHealthEvents removes old rows and keeps recent ones', () => {
  freshDb();
  const {
    recordHealthEvent, pruneOldHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');

  // Insert a row then backdate it to 10 days ago via direct SQL.
  const old = recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', message: 'old' });
  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  getDb().prepare('UPDATE health_events SET occurred_at = ? WHERE id = ?').run(tenDaysAgo, old.id);

  // Insert a recent row (occurred_at = now, default from recordHealthEvent).
  const recent = recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', platformKey: 'fb', message: 'recent' });

  // Prune with 7-day retention — old row should go, recent stays.
  const prune = pruneOldHealthEvents({ retentionDays: 7 });
  assert.equal(prune.ok, true);
  assert.equal(prune.removed, 1, 'should remove exactly one old row');

  const rows = loadRecentHealthEvents();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, recent.id, 'recent row should survive pruning');
});

// ---------------------------------------------------------------------------
// Test 8 — pruneOldHealthEvents with 0 or negative retentionDays → no-op
// ---------------------------------------------------------------------------
test('pruneOldHealthEvents with invalid retentionDays is a no-op', () => {
  freshDb();
  const { recordHealthEvent, pruneOldHealthEvents, loadRecentHealthEvents } =
    require('../electron/v2/write-models/health-events');

  recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', message: 'x' });

  const r0 = pruneOldHealthEvents({ retentionDays: 0 });
  assert.equal(r0.ok, false, 'retentionDays=0 should return ok:false');

  const rNeg = pruneOldHealthEvents({ retentionDays: -1 });
  assert.equal(rNeg.ok, false);

  const rows = loadRecentHealthEvents();
  assert.equal(rows.length, 1, 'row should still be present');
});

// ---------------------------------------------------------------------------
// Test 9 — recordHealthEvent never throws when DB is closed
// ---------------------------------------------------------------------------
test('recordHealthEvent returns { ok:false } or null when DB is closed — never throws', () => {
  freshDb();
  // First record something (exercises the happy path in a fresh DB).
  const {
    recordHealthEvent,
  } = require('../electron/v2/write-models/health-events');

  // Close the DB — getDbSafe() will return null after this.
  closeDatabase();

  let threw = false;
  let result;
  try {
    result = recordHealthEvent({
      source: 'sessions',
      errorCode: 'E_STORAGE_SAVE_FAILED',
      message: 'DB is closed.',
    });
  } catch (e) {
    threw = true;
  }

  assert.equal(threw, false, 'recordHealthEvent must not throw when DB is closed');
  // Should return either null (DB not available) or { ok:false }.
  assert.ok(result === null || (result && result.ok === false),
    'should return null or { ok:false } when DB is closed');
});

// ---------------------------------------------------------------------------
// Test 10 — loadRecentHealthEvents includeAcknowledged=false filter
// ---------------------------------------------------------------------------
test('loadRecentHealthEvents(includeAcknowledged=false) excludes acknowledged rows', () => {
  freshDb();
  const {
    recordHealthEvent, acknowledgeHealthEvents, loadRecentHealthEvents,
  } = require('../electron/v2/write-models/health-events');

  const r1 = recordHealthEvent({ source: 's', errorCode: 'E_STORAGE_SAVE_FAILED', message: '1' });
  const r2 = recordHealthEvent({ source: 's', errorCode: 'E_SCRAPE_GATE_DRAIN_TIMEOUT', message: '2' });

  acknowledgeHealthEvents({ ids: [r1.id] });

  const unacked = loadRecentHealthEvents({ includeAcknowledged: false });
  assert.equal(unacked.length, 1);
  assert.equal(unacked[0].id, r2.id);

  const all = loadRecentHealthEvents({ includeAcknowledged: true });
  assert.equal(all.length, 2);
});
