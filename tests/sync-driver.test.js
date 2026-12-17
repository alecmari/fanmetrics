'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (C) — electron/v2/sync/sync-driver.js.
//
// The composition root, driven against a REAL migrated database with SCRIPTED
// transports. Nothing here opens a socket: the point of these tests is the
// COMPOSITION — which half runs, which is skipped and why, what the summary
// says — not the transports, which have their own suites.
//
// Coverage map:
//   composition   both halves run and both summaries are surfaced
//   §D role       a pull-only device SKIPS push and STILL PULLS
//   no session    both halves skipped, typed, and neither transport is called
//   config        a refused relay config skips both halves, typed
//   failures      a throwing transport is surfaced typed, never rethrown
//   identity      an absent orgId/installId skips rather than half-runs
//   getStatus     plain data, honest zeros, last-run memory
//   no timers     the module schedules nothing
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { CODES, makeSyncDriver } = require('../electron/v2/sync/sync-driver');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-driver-'));
let dbCounter = 0;

const ORG_ID = 'org-green-door-0001';
const INSTALL_ID = '11111111-2222-3333-4444-555555555555';
const ADMIN_DEVICE = 'device-admin-writer-0001';
const OTHER_DEVICE = 'device-pull-only-0002';
const URL_BASE = 'https://abcdefghijklmnopqrst.supabase.co';

const OK_CONFIG = Object.freeze({
  ok: true, reason: 'ok', field: null, message: null,
  url: URL_BASE, anonKey: 'sb_publishable_TEST_0123456789', projectRef: 'abcdefghijklmnopqrst',
});

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `driver-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

const PUSH_SUMMARY = Object.freeze({
  recovered: 0, batches: 1, reserved: 2, sent: 2, skipped: 0,
  acked: 2, retried: 0, deadLettered: 0, gatedByParent: 0, receipted: 2,
  watermark: 2, results: [],
});
const PULL_SUMMARY = Object.freeze({
  batches: 1, received: 3, applied: 2, echoesSkipped: 1,
  quarantined: 0, noops: 0, outOfOrder: 0, newCursor: 9,
});

/**
 * A driver whose transports are scripted. `seen` records what each was given.
 *
 * GW-2: `identityImpl` is scripted here for the same reason `drainImpl` and
 * `pullImpl` are — the driver now consults `public.sync_identity_status` on
 * every cycle, and an unscripted probe would be this suite's first socket. The
 * default answer is `active`, the state every pre-GW-2 case in this file
 * implicitly assumed; the eight-state behaviour has its own suite
 * (tests/gw-2-revoked-sync-truthfulness.test.js).
 */
function driverFor(db, over = {}) {
  const seen = { push: [], pull: [], identity: [] };
  const driver = makeSyncDriver({
    db,
    config: OK_CONFIG,
    getAccessToken: async () => 'a-user-jwt',
    settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    orgId: ORG_ID,
    installId: INSTALL_ID,
    now: () => '2026-08-04T12:00:00Z',
    drainImpl: async (handle, options) => { seen.push.push(options); return { ...PUSH_SUMMARY }; },
    pullImpl: async (handle, options) => { seen.pull.push(options); return { ...PULL_SUMMARY }; },
    identityImpl: async (request) => {
      seen.identity.push(request);
      return { state: 'active', device_id: 'dev-row-1', evidence_writer: true };
    },
    ...over,
  });
  return { driver, seen };
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

test('runOnce composes both halves and surfaces both transport summaries', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db);

  const summary = await driver.runOnce();

  assert.equal(summary.startedAt, '2026-08-04T12:00:00Z');
  assert.equal(summary.finishedAt, '2026-08-04T12:00:00Z');
  assert.equal(summary.role, 'admin-writer');
  assert.equal(summary.orgId, ORG_ID);
  assert.equal(summary.push.acked, 2);
  assert.equal(summary.push.receipted, 2);
  assert.equal(summary.pull.applied, 2);
  assert.equal(summary.pull.newCursor, 9);
  // The discriminator, not `skipped` — a drain summary's own `skipped` is a
  // NUMERIC count of locally-refused rows and must never be read as a code.
  assert.equal(summary.push.outcome, undefined);
  assert.equal(summary.pull.outcome, undefined);
  assert.equal(summary.push.skipped, 0, 'the drain summary keeps its own numeric skipped counter');

  // The push half is handed the identity + the preflight bundle, never a
  // renderer-shaped blob.
  assert.equal(seen.push.length, 1);
  assert.equal(seen.push[0].orgId, ORG_ID);
  assert.equal(seen.push[0].installId, INSTALL_ID);
  assert.equal(seen.push[0].preflight.deviceId, ADMIN_DEVICE);
  assert.equal(seen.push[0].preflight.adminWriterDeviceId, ADMIN_DEVICE);
  assert.equal(typeof seen.push[0].now, 'string');

  // The pull half is handed the REAL subject resolver.
  assert.equal(seen.pull.length, 1);
  assert.equal(seen.pull[0].orgId, ORG_ID);
  assert.equal(typeof seen.pull[0].resolveSubject, 'function');
  db.close();
});

// ---------------------------------------------------------------------------
// §D device-role model
// ---------------------------------------------------------------------------

test('a pull-only device SKIPS push with a typed reason and STILL PULLS', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, { deviceId: OTHER_DEVICE, adminWriterDeviceId: ADMIN_DEVICE });

  const summary = await driver.runOnce();

  assert.equal(summary.role, 'pull-only');
  assert.equal(summary.push.skipped, CODES.DEVICE_PULL_ONLY);
  assert.match(summary.push.detail, /pull-only/);
  assert.equal(seen.push.length, 0, 'a pull-only device must never enter the push half');

  assert.equal(summary.push.outcome, 'skipped');

  // The whole point: it is a first-class participant on the pull side.
  assert.equal(summary.pull.applied, 2);
  assert.equal(summary.pull.outcome, undefined);
  assert.equal(seen.pull.length, 1, 'a pull-only device must still pull');
  db.close();
});

test('an UNDESIGNATED admin writer promotes nobody — the device is pull-only', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, { adminWriterDeviceId: null });
  const summary = await driver.runOnce();
  assert.equal(summary.push.skipped, CODES.DEVICE_PULL_ONLY);
  assert.equal(seen.push.length, 0);
  assert.equal(seen.pull.length, 1);
  db.close();
});

test('a device with NO identity is pull-only, not promoted by the absence', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, { deviceId: null });
  const summary = await driver.runOnce();
  assert.equal(summary.push.skipped, CODES.DEVICE_PULL_ONLY);
  assert.equal(seen.push.length, 0);
  db.close();
});

// ---------------------------------------------------------------------------
// Session and config
// ---------------------------------------------------------------------------

test('no live session skips BOTH halves, typed, and calls neither transport', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, {
    getAccessToken: async () => { throw new Error('no stored cloud session'); },
  });

  const summary = await driver.runOnce();

  assert.equal(summary.push.skipped, CODES.NO_SESSION);
  assert.equal(summary.pull.skipped, CODES.NO_SESSION);
  assert.match(summary.push.detail, /no stored cloud session/);
  assert.equal(seen.push.length, 0);
  assert.equal(seen.pull.length, 0);
  assert.equal(typeof summary.finishedAt, 'string');
  db.close();
});

test('an empty token is a skip, not a request with no credential', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, { getAccessToken: async () => '' });
  const summary = await driver.runOnce();
  assert.equal(summary.push.skipped, CODES.NO_SESSION);
  assert.equal(summary.pull.skipped, CODES.NO_SESSION);
  assert.equal(seen.pull.length, 0);
  db.close();
});

test('a refused relay config skips both halves, typed, without throwing', async () => {
  const db = freshDb();
  // No scripted transports here: the driver must build the LIVE callers, and
  // the refusal must surface as a skip rather than an exception.
  const driver = makeSyncDriver({
    db,
    config: { ok: false, reason: 'missing', field: 'url', url: null, anonKey: null },
    getAccessToken: async () => 'a-user-jwt',
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    orgId: ORG_ID,
    installId: INSTALL_ID,
  });

  const summary = await driver.runOnce();
  assert.equal(summary.push.skipped, 'E_LIVE_CONFIG_REFUSED');
  assert.equal(summary.pull.skipped, 'E_LIVE_CONFIG_REFUSED');
  assert.match(summary.push.detail, /reason=missing/);
  db.close();
});

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

test('an absent orgId skips both halves rather than syncing something unscoped', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, { orgId: null });
  const summary = await driver.runOnce();
  assert.equal(summary.push.skipped, CODES.ORG_UNRESOLVED);
  assert.equal(summary.pull.skipped, CODES.ORG_UNRESOLVED);
  assert.equal(seen.push.length, 0);
  assert.equal(seen.pull.length, 0);
  db.close();
});

test('an absent installId skips only the push half — the pull still runs', async () => {
  const db = freshDb();
  const { driver, seen } = driverFor(db, { installId: null });
  const summary = await driver.runOnce();
  assert.equal(summary.push.skipped, CODES.INSTALL_UNRESOLVED);
  assert.equal(seen.push.length, 0);
  assert.equal(summary.pull.applied, 2);
  assert.equal(seen.pull.length, 1);
  db.close();
});

// ---------------------------------------------------------------------------
// Failure surfacing
// ---------------------------------------------------------------------------

test('a throwing push transport is surfaced typed and is never rethrown', async () => {
  const db = freshDb();
  const blocked = new Error('E_PREFLIGHT_NOT_ADMIN_WRITER: device is not the designated admin writer');
  blocked.code = 'E_PREFLIGHT_NOT_ADMIN_WRITER';
  const { driver, seen } = driverFor(db, { drainImpl: async () => { throw blocked; } });

  const summary = await driver.runOnce();
  assert.equal(summary.push.failed, 'E_PREFLIGHT_NOT_ADMIN_WRITER');
  assert.match(summary.push.detail, /not the designated admin writer/);
  // A failed push must not cost the device its pull.
  assert.equal(summary.pull.applied, 2);
  assert.equal(seen.pull.length, 1);
  db.close();
});

test('a throwing pull transport is surfaced typed and is never rethrown', async () => {
  const db = freshDb();
  const down = new Error('E_PULL_FAILED: the injected cloud read failed: ETIMEDOUT');
  down.code = 'E_PULL_FAILED';
  const { driver } = driverFor(db, { pullImpl: async () => { throw down; } });

  const summary = await driver.runOnce();
  assert.equal(summary.pull.failed, 'E_PULL_FAILED');
  assert.match(summary.pull.detail, /ETIMEDOUT/);
  assert.equal(summary.push.acked, 2, 'a failed pull must not cost the device its push');
  db.close();
});

test('an untyped transport throw still surfaces with a driver-level code', async () => {
  const db = freshDb();
  const { driver } = driverFor(db, { pullImpl: async () => { throw new Error('boom'); } });
  const summary = await driver.runOnce();
  assert.equal(summary.pull.failed, CODES.PULL_FAILED);
  assert.match(summary.pull.detail, /boom/);
  db.close();
});

// ---------------------------------------------------------------------------
// Construction — programmer errors DO throw
// ---------------------------------------------------------------------------

test('makeSyncDriver refuses to build without a database or a token supplier', () => {
  assert.throws(
    () => makeSyncDriver({ getAccessToken: async () => 't' }),
    (error) => error.code === CODES.DB_UNAVAILABLE,
  );
  const db = freshDb();
  assert.throws(
    () => makeSyncDriver({ db }),
    (error) => error.code === CODES.TOKEN_SUPPLIER_REQUIRED,
  );
  db.close();
});

// ---------------------------------------------------------------------------
// getStatus
// ---------------------------------------------------------------------------

test('getStatus reports honest zeros on a device that has never synced', () => {
  const db = freshDb();
  const { driver } = driverFor(db);
  const status = driver.getStatus();

  assert.deepEqual(status.outbox, { pending: 0, in_flight: 0, acked: 0, dead_letter: 0 });
  assert.equal(status.deadLetters, 0);
  assert.equal(status.watermark, 0);
  assert.equal(status.pullCursor, 0);
  assert.equal(status.receipts, 0);
  assert.equal(status.quarantined, 0);
  assert.equal(status.lastRun, null);
  assert.equal(status.error, null);
  assert.equal(status.role, 'admin-writer');
  assert.equal(status.orgId, ORG_ID);
  db.close();
});

test('getStatus counts outbox rows by status, the cursor, receipts and quarantine', () => {
  const db = freshDb();
  const now = '2026-08-04T12:00:00Z';
  const insert = db.prepare(
    'INSERT INTO sync_outbox (operation_id, table_name, row_id, op_kind, payload_json, status, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insert.run('op-1', 'observations', 'row-1', 'insert', '{}', 'pending', now);
  insert.run('op-2', 'observations', 'row-2', 'insert', '{}', 'pending', now);
  insert.run('op-3', 'observations', 'row-3', 'insert', '{}', 'dead_letter', now);
  db.prepare('INSERT INTO sync_pull_cursor (org_key, last_seen_rev, updated_at) VALUES (?, ?, ?)')
    .run(ORG_ID, 12, now);
  db.prepare('INSERT INTO sync_local_receipts (op_id, org_key, server_rev, row_id, acked_at) VALUES (?, ?, ?, ?, ?)')
    .run('op-9', ORG_ID, 12, 'row-9', now);
  db.prepare(
    'INSERT INTO sync_pull_quarantine (org_key, server_rev, reason_code, reason_detail, payload_json, quarantined_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?)',
  ).run(ORG_ID, 13, 'E_PULL_SUBJECT_UNRESOLVED', 'foreign local: ref', '{}', now);

  const status = driverFor(db).driver.getStatus();
  assert.equal(status.outbox.pending, 2);
  assert.equal(status.outbox.dead_letter, 1);
  assert.equal(status.deadLetters, 1);
  assert.equal(status.pullCursor, 12);
  assert.equal(status.receipts, 1);
  assert.equal(status.quarantined, 1);
  db.close();
});

test('getStatus carries the last run summary in memory after runOnce', async () => {
  const db = freshDb();
  const { driver } = driverFor(db);
  assert.equal(driver.getStatus().lastRun, null);
  await driver.runOnce();
  const status = driver.getStatus();
  assert.equal(status.lastRun.push.acked, 2);
  assert.equal(status.lastRun.pull.applied, 2);
  db.close();
});

test('getStatus reports a read failure typed instead of pretending everything is zero', () => {
  const db = freshDb();
  const { driver } = driverFor(db);
  const broken = { prepare: () => { throw new Error('database is locked'); } };
  const status = driver.getStatus(broken);
  assert.equal(status.error.code, CODES.STATUS_FAILED);
  assert.match(status.error.detail, /database is locked/);
  db.close();
});

test('describe() reports the wiring and carries no secret', () => {
  const db = freshDb();
  const described = driverFor(db).driver.describe();
  assert.deepEqual(described, {
    role: 'admin-writer',
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    orgId: ORG_ID,
    hasInstallId: true,
  });
  assert.ok(!JSON.stringify(described).includes(OK_CONFIG.anonKey));
  db.close();
});

// ---------------------------------------------------------------------------
// No cadence of its own
// ---------------------------------------------------------------------------

test('the driver schedules nothing — no timer, no interval', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../electron/v2/sync/sync-driver.js'), 'utf8');
  const code = src.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.ok(!/setInterval\s*\(/.test(code), 'the driver must hold no interval; the caller owns cadence');
  assert.ok(!/setTimeout\s*\(/.test(code), 'the driver must hold no timer; the caller owns cadence');
});
