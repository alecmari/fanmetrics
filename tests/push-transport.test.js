'use strict';

// ---------------------------------------------------------------------------
// Stage 2.12 (client half) — electron/v2/sync/push-transport.js.
//
// The transport is driven against a REAL migrated SQLite database and the REAL
// outbox, write-model and preflight modules; only the cloud call is a scripted
// fake. That split is deliberate: the module's whole contract is "what do I
// hand the outbox, given what the cloud said", so faking the outbox would test
// nothing, while faking the cloud is exactly the injected seam the module
// documents.
//
// The fake cloud below is a small MODEL of
// supabase/platform-migrations/0005_ingest_receipts_push.sql — an op_id keyed
// receipt map, an applied-row list, and a per-org revision counter. It is a
// MODEL, not the migration: the migration's own behaviour is proven against
// PGlite in tests/platform-migration-0005.test.js. What is proven HERE is that
// the transport reacts correctly to the shapes that migration returns.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { acceptObservation } = require('../electron/v2/write-models/observations');
const outbox = require('../electron/v2/sync/outbox');
const {
  CODES,
  PUSH_SCHEMA_VERSION,
  buildPushOperation,
  drainOutbox,
  mapRpcOutcomes,
  mapRpcResults,
} = require('../electron/v2/sync/push-transport');
const { CSV_MANUAL_COLLECTOR_KINDS } = require('../electron/v2/sync/outbox-preflight');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'push-transport-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `push-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

const RECV = '2026-08-04T12:00:00Z';
const ORG_ID = 'org-green-door-0001';
const INSTALL_ID = 'install-admin-writer-01';
const ADMIN_DEVICE = 'device-admin-writer-0001';
const PULL_ONLY_DEVICE = 'device-pull-only-canary-02';

function draft(over = {}) {
  return {
    dedup_key: 'obs1:CELL-A',
    subject_type: 'platform_account',
    subject_id: 'acct-local-1',
    subject_ref: 'acct:instagram:12345',
    platform_key: 'instagram_2',
    metric_key: 'followers',
    period_kind: 'day',
    period_bucket: '2026-08-03',
    value: 100,
    captured_at: '2026-08-03T12:00:00Z',
    collector_kind: 'dom_scrape',
    collector_id: 'ig-dom',
    quality_kind: 'exact',
    quality_detail: null,
    source_row_ref: 'scrape:profile',
    ...over,
  };
}

function accept(db, over = {}, options = {}) {
  return acceptObservation(draft(over), { db, receivedAt: RECV, ...options });
}

/** The passing admin-writer preflight input this transport requires. */
function preflightOptions(over = {}) {
  return {
    settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    ...over,
  };
}

function drainOptions(callRpc, over = {}) {
  return {
    callRpc,
    orgId: ORG_ID,
    installId: INSTALL_ID,
    now: RECV,
    maxBatches: 5,
    preflight: preflightOptions(over.preflight),
    ...over,
  };
}

/**
 * A WELL-FORMED push envelope, matching what 0005 actually returns:
 * `{schema_version, org_id, results}`. Round-1 finding 1 made these echoes
 * required, so a unit-level mapping test must supply them or it is testing the
 * malformed-envelope path by accident.
 */
function pushEnvelope(results, over = {}) {
  return { schema_version: PUSH_SCHEMA_VERSION, org_id: ORG_ID, results, ...over };
}

/**
 * The device-local row id an operation publishes. `buildPushOperation` puts
 * `payload.id` here, and 0005 echoes it back as `result.sync_id` on BOTH
 * adapters — so the two agreeing is the invariant round-2 finding 3 pins.
 */
function rowIdFor(opId) {
  return `local-row-${opId}`;
}

/** A sent operation, in the shape `buildPushOperation` really produces. */
function sentOp(opId, over = {}) {
  return { op_id: opId, table: 'observations', op: 'insert', sync_id: rowIdFor(opId), ...over };
}

/** A well-formed SUCCESS outcome for one op, as 0005 emits it. */
function okOutcome(opId, over = {}) {
  return {
    op_id: opId,
    ok: true,
    replayed: false,
    result: {
      ok: true,
      table: 'observations',
      op: 'insert',
      row_id: `cloud-${opId}`,
      // R2-F3: 0005 echoes the sync_id the operation carried, and the transport
      // now REQUIRES it to match before it will ack or receipt.
      sync_id: rowIdFor(opId),
      server_rev: 1,
    },
    ...over,
  };
}

function outboxRows(db) {
  return db.prepare('SELECT * FROM sync_outbox ORDER BY seq ASC').all();
}

function statuses(db) {
  return outboxRows(db).map((row) => row.status);
}

// ---------------------------------------------------------------------------
// A MODEL of the 0005 RPC. Receipts keyed by op_id; a replayed op returns the
// stored result and applies nothing.
// ---------------------------------------------------------------------------
function fakeCloud(options = {}) {
  const receipts = new Map();
  const applied = [];
  const calls = [];
  let rev = 0;
  const failures = new Map(Object.entries(options.failOps || {}));
  let dieAfterCommit = options.dieAfterCommit === true;
  let throwEveryCall = options.throwEveryCall === true;

  const cloud = {
    receipts,
    applied,
    calls,
    get revision() { return rev; },
    failOp(opId, code) { failures.set(opId, code); },
    healOp(opId) { failures.delete(opId); },
    setDieAfterCommit(value) { dieAfterCommit = value === true; },
    setThrowEveryCall(value) { throwEveryCall = value === true; },
    async call(request) {
      calls.push(request);
      if (throwEveryCall) throw new Error('network unreachable');

      const results = [];
      for (const operation of request.operations) {
        const opId = operation.op_id;
        if (receipts.has(opId)) {
          results.push({ op_id: opId, ok: true, replayed: true, result: receipts.get(opId) });
          continue;
        }
        const failure = failures.get(opId);
        if (failure) {
          results.push({
            op_id: opId,
            ok: false,
            replayed: false,
            error_code: failure,
            error_message: `scripted refusal for ${opId}`,
          });
          continue;
        }
        rev += 1;
        applied.push({ opId, op: operation.op, syncId: operation.sync_id, rev });
        const stored = {
          ok: true,
          table: operation.table,
          op: operation.op,
          row_id: `cloud-${applied.length}`,
          sync_id: operation.sync_id,
          server_rev: rev,
        };
        receipts.set(opId, stored);
        results.push({ op_id: opId, ok: true, replayed: false, result: stored });
      }

      if (dieAfterCommit) {
        // The committed-but-response-lost case: the cloud state above is
        // already durable, and the caller never sees the answer.
        throw new Error('connection reset after commit');
      }
      return { schema_version: PUSH_SCHEMA_VERSION, org_id: request.orgId, results };
    },
  };
  return cloud;
}

// ===========================================================================
// A. The happy drain
// ===========================================================================

test('a full drain publishes every scraper operation, acks them all, and advances the watermark', async () => {
  const db = freshDb();
  // A supersede pair: the insert plus the incumbent's superseded_by update.
  accept(db, { quality_kind: 'rounded', value: 90 });
  accept(db, { quality_kind: 'exact', value: 100 });
  assert.equal(outboxRows(db).length, 3, 'two inserts plus one supersession update');

  const cloud = fakeCloud();
  const summary = await drainOutbox(db, drainOptions(cloud.call));

  assert.deepEqual(statuses(db), ['acked', 'acked', 'acked']);
  assert.equal(summary.acked, 3);
  assert.equal(summary.retried, 0);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.watermark, 3, 'the watermark advances to the last terminal seq');
  assert.equal(outbox.getWatermark(db), 3);
  assert.equal(cloud.applied.length, 3);
  db.close();
});

test('the operation payload carries op_id, org scoping, the table/op kind and the device-minted sync_id', async () => {
  const db = freshDb();
  const result = accept(db);
  const cloud = fakeCloud();
  await drainOutbox(db, drainOptions(cloud.call, { syncOrigin: 'desktop-app' }));

  assert.equal(cloud.calls.length, 1);
  const request = cloud.calls[0];
  assert.equal(request.orgId, ORG_ID);
  assert.equal(request.installId, INSTALL_ID);
  assert.equal(request.schemaVersion, PUSH_SCHEMA_VERSION);
  assert.equal(request.operations.length, 1);

  const [operation] = request.operations;
  const row = outboxRows(db)[0];
  assert.equal(operation.op_id, row.operation_id, 'op_id IS the outbox operation identity');
  assert.equal(operation.table, 'observations');
  assert.equal(operation.op, 'insert');
  assert.equal(operation.sync_id, result.observation_id, 'the local row id is carried as sync_id');
  assert.equal(operation.local_rev, row.seq);
  assert.equal(operation.sync_origin, 'desktop-app');
  assert.equal(operation.payload.dedup_key, 'obs1:CELL-A', 'the opaque key travels verbatim');
  db.close();
});

test('a drain over an empty queue is a clean no-op', async () => {
  const db = freshDb();
  const cloud = fakeCloud();
  const summary = await drainOutbox(db, drainOptions(cloud.call));
  assert.equal(summary.batches, 0);
  assert.equal(summary.reserved, 0);
  assert.equal(cloud.calls.length, 0, 'no operations means no cloud call at all');
  db.close();
});

// ===========================================================================
// B. Replay safety — the committed-but-response-lost push
// ===========================================================================

test('LOST RESPONSE: a push that commits and then dies is recovered, replayed, and acked exactly once', async () => {
  const db = freshDb();
  accept(db);
  const cloud = fakeCloud({ dieAfterCommit: true });

  // Cycle 1: the cloud commits, then the response is lost. The row must NOT be
  // acked on a claim nobody observed.
  const first = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  assert.equal(first.acked, 0);
  assert.equal(first.retried, 1);
  assert.deepEqual(statuses(db), ['pending'], 'a lost response returns the row to pending, never acks it');
  assert.equal(cloud.applied.length, 1, 'the cloud DID apply it — that is the whole hazard');

  // Cycle 2: the network is healthy again. The re-sent op hits its receipt.
  cloud.setDieAfterCommit(false);
  const second = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  assert.equal(second.acked, 1);
  assert.deepEqual(statuses(db), ['acked']);
  assert.equal(cloud.applied.length, 1, 'nothing was applied twice');

  const replayed = cloud.calls[1];
  assert.equal(replayed.operations[0].op_id, cloud.calls[0].operations[0].op_id, 'the op_id is stable across the retry');
  db.close();
});

test('CRASH between the RPC commit and recordBatchResults: recoverInFlight returns the row and the replay acks it', async () => {
  const db = freshDb();
  accept(db);
  const cloud = fakeCloud();

  // Simulate the crash by reserving and calling the cloud by hand, then never
  // recording — exactly the window the module's header describes.
  const reservation = outbox.reserveBatch(db, { now: RECV });
  const built = buildPushOperation(reservation.rows[0], { syncOrigin: 'device' });
  assert.equal(built.ok, true);
  await cloud.call({
    orgId: ORG_ID,
    installId: INSTALL_ID,
    schemaVersion: PUSH_SCHEMA_VERSION,
    operations: [built.operation],
  });
  assert.deepEqual(statuses(db), ['in_flight'], 'the row is stranded in_flight, as it would be after a crash');

  const summary = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  assert.equal(summary.recovered, 1, 'recoverInFlight is the drain cycle first act after the preflight');
  assert.equal(summary.acked, 1);
  assert.deepEqual(statuses(db), ['acked']);
  assert.equal(cloud.applied.length, 1, 'the receipt made the redelivery a no-op');

  const row = outboxRows(db)[0];
  assert.equal(row.recovery_count, 1);
  assert.equal(row.attempt_count, 1, 'recovery charges no retry — only the successful delivery counts');
  db.close();
});

// ===========================================================================
// C. Failure accounting — retry, bound, dead letter, cascade
// ===========================================================================

test('a per-operation refusal retries, and dead-letters at the bound with the cascade intact', async () => {
  const db = freshDb();
  accept(db, { quality_kind: 'rounded', value: 90 });
  accept(db, { quality_kind: 'exact', value: 100 });
  const rows = outboxRows(db);
  const insertOpId = rows[0].operation_id;

  const cloud = fakeCloud();
  cloud.failOp(insertOpId, 'E_INGEST_ADAPTER_FAILED');
  // The second insert has no parent, so it acks; the update op is gated behind
  // the FIRST insert, which never acks.
  cloud.failOp(rows[1].operation_id, 'E_INGEST_ADAPTER_FAILED');

  for (let cycle = 0; cycle < outbox.MAX_RETRY_ATTEMPTS; cycle += 1) {
    // eslint-disable-next-line no-await-in-loop
    await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  }

  const after = outboxRows(db);
  assert.equal(after[0].status, 'dead_letter');
  assert.equal(after[0].attempt_count, outbox.MAX_RETRY_ATTEMPTS);
  assert.match(after[0].last_error, /E_INGEST_ADAPTER_FAILED/);
  assert.equal(after[1].status, 'dead_letter');
  assert.equal(
    after[2].status,
    'dead_letter',
    'the child of a dead-lettered parent cascades rather than waiting forever',
  );
  assert.match(after[2].last_error, /cascaded_dead_letter_ancestor/);
  assert.equal(after[2].attempt_count, 0, 'a cascaded row is charged no attempt');

  const deadLetters = outbox.listDeadLetters(db);
  assert.equal(deadLetters.length, 3, 'every failure is VISIBLE on the dead-letter surface');
  db.close();
});

test('a transport-layer throw fails every operation of the batch retryably — never an optimistic ack', async () => {
  const db = freshDb();
  accept(db);
  const cloud = fakeCloud({ throwEveryCall: true });

  const summary = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  assert.equal(summary.acked, 0);
  assert.equal(summary.retried, 1);
  assert.deepEqual(statuses(db), ['pending']);
  assert.match(summary.results[0].error, /^E_PUSH_RPC_FAILED: network unreachable/);
  db.close();
});

// ===========================================================================
// D. The fail-closed preflight
// ===========================================================================

test('a preflight blocker aborts the cycle BEFORE any reservation — nothing is left in_flight', async () => {
  const db = freshDb();
  accept(db);
  let called = false;
  const callRpc = async () => { called = true; return { results: [] }; };

  await assert.rejects(
    () => drainOutbox(db, drainOptions(callRpc, {
      preflight: preflightOptions({ settings: { teamSyncEnabled: true, teamAutoSyncEnabled: false } }),
    })),
    (error) => {
      assert.equal(error.code, 'E_PREFLIGHT_MESH_ENABLED', 'the typed blocker code is surfaced verbatim');
      return true;
    },
  );

  assert.equal(called, false, 'no cloud call is made when the preflight refuses');
  assert.deepEqual(statuses(db), ['pending'], 'the refusal happens before reserveBatch, so nothing is stranded');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'in_flight'").get().n,
    0,
  );
  db.close();
});

test('a pull-only device may not drain: the admin-writer requirement is enforced on the pass', async () => {
  const db = freshDb();
  accept(db);
  let called = false;
  const callRpc = async () => { called = true; return { results: [] }; };

  await assert.rejects(
    () => drainOutbox(db, drainOptions(callRpc, {
      preflight: preflightOptions({ deviceId: PULL_ONLY_DEVICE }),
    })),
    (error) => {
      assert.equal(error.code, 'E_PREFLIGHT_NOT_ADMIN_WRITER');
      return true;
    },
  );
  assert.equal(called, false);
  assert.deepEqual(statuses(db), ['pending']);
  db.close();
});

test('drainOutbox refuses to start without an injected callRpc — this module opens no connection of its own', async () => {
  const db = freshDb();
  await assert.rejects(
    () => drainOutbox(db, { orgId: ORG_ID, installId: INSTALL_ID, now: RECV, preflight: preflightOptions() }),
    (error) => {
      assert.equal(error.code, CODES.RPC_REQUIRED);
      return true;
    },
  );
  db.close();
});

// ===========================================================================
// E. The result contract — plain data, never a guess
// ===========================================================================

test('REGRESSION: results are delivered as PLAIN DATA — an accessor-bearing cloud outcome is normalized, and the raw one would be refused by the outbox', async () => {
  const db = freshDb();
  accept(db);

  // A hostile outcome: `ok` is an ACCESSOR returning a truthy NON-boolean.
  // Handing this object to the outbox unchanged is a refusal (proved below);
  // the transport must neither forward it nor coerce it into an ack.
  const hostile = (opId) => {
    const outcome = { op_id: opId, replayed: false };
    Object.defineProperty(outcome, 'ok', { get: () => 'yes', enumerable: true });
    return outcome;
  };
  const callRpc = async ({ orgId, operations }) => ({
    schema_version: PUSH_SCHEMA_VERSION,
    org_id: orgId,
    results: operations.map((operation) => hostile(operation.op_id)),
  });

  const summary = await drainOutbox(db, drainOptions(callRpc, { maxBatches: 1 }));
  assert.equal(summary.acked, 0, 'a non-boolean ok is never coerced into an ack');
  assert.equal(summary.retried, 1);

  const [delivered] = summary.results;
  assert.equal(delivered.ok, false);
  assert.match(delivered.error, /^E_PUSH_RESULT_MALFORMED: outcome\.ok must be strictly boolean/);

  // The delivered object is plain data: a value property, not an accessor, and
  // it is not the object the fake cloud returned.
  const descriptor = Object.getOwnPropertyDescriptor(delivered, 'ok');
  assert.equal(descriptor.get, undefined);
  assert.equal(descriptor.value, false);

  // And the proof that normalization is load-bearing: the raw outcome IS
  // refused by the outbox.
  const reservation = outbox.reserveBatch(db, { now: RECV });
  assert.throws(
    () => outbox.recordBatchResults(db, {
      batchToken: reservation.batchToken,
      results: [hostile(reservation.rows[0].operation_id)],
      now: RECV,
    }),
    (error) => {
      assert.equal(error.code, 'E_OUTBOX_RESULT_INVALID');
      return true;
    },
  );
  db.close();
});

test('an outcome the cloud never returned is a typed failure, never an assumed success', () => {
  const operations = [sentOp('outop1:aaa'), sentOp('outop1:bbb')];
  const mapped = mapRpcOutcomes(operations, pushEnvelope([okOutcome('outop1:aaa')]), { orgId: ORG_ID });
  assert.deepEqual(mapped[0], { operationId: 'outop1:aaa', ok: true });
  assert.equal(mapped[1].ok, false);
  assert.match(mapped[1].error, /^E_PUSH_RESULT_MISSING/);
});

test('an envelope without a results array fails every operation of the batch', () => {
  const operations = [{ op_id: 'outop1:aaa' }];
  for (const envelope of [null, undefined, 42, {}, { results: 'nope' }]) {
    const mapped = mapRpcOutcomes(operations, envelope);
    assert.equal(mapped[0].ok, false);
    assert.match(mapped[0].error, /^E_PUSH_RESULT_MALFORMED/);
  }
});

test('a receipt replay is an ORDINARY success: replayed:true acks cleanly', () => {
  const mapped = mapRpcOutcomes(
    [sentOp('outop1:aaa')],
    pushEnvelope([{
      op_id: 'outop1:aaa', ok: true, replayed: true,
      result: { ok: true, server_rev: 7, sync_id: rowIdFor('outop1:aaa') },
    }]),
    { orgId: ORG_ID },
  );
  assert.deepEqual(mapped, [{ operationId: 'outop1:aaa', ok: true }]);
});

test('a typed cloud refusal is carried through verbatim so the dead-letter surface explains itself', () => {
  const mapped = mapRpcOutcomes([{ op_id: 'outop1:aaa' }], pushEnvelope([{
    op_id: 'outop1:aaa',
    ok: false,
    error_code: 'E_INGEST_LOCAL_ONLY_REFUSED',
    error_message: 'a local_only observation may never be published',
  }]), { orgId: ORG_ID });
  assert.equal(mapped[0].ok, false);
  assert.equal(
    mapped[0].error,
    'E_INGEST_LOCAL_ONLY_REFUSED: a local_only observation may never be published',
  );
});

// ===========================================================================
// F. Owner ruling §1.3 — scraper-origin-only publish
// ===========================================================================

test('ENQUEUE SUPPRESSION: a csv_export observation is stored local_only and enqueues NOTHING', () => {
  const db = freshDb();
  const result = accept(db, { collector_kind: 'csv_export', quality_kind: 'manual', source_row_ref: 'run:1#4' });
  assert.equal(result.written, 1, 'the row is still stored locally — only publication is scoped');

  const row = db.prepare('SELECT * FROM observations WHERE id = ?').get(result.observation_id);
  assert.equal(row.sync_eligibility, 'local_only');
  assert.equal(outboxRows(db).length, 0, 'no outbox row exists for declared evidence');
  db.close();
});

test('ENQUEUE SUPPRESSION: a manual observation superseding a scraper incumbent enqueues NEITHER the insert nor the update', () => {
  const db = freshDb();
  accept(db, { quality_kind: 'rounded', value: 90 });
  assert.equal(outboxRows(db).length, 1, 'the scraper row publishes normally');

  const manual = accept(db, { collector_kind: 'manual', quality_kind: 'manual', value: 100 });
  assert.equal(manual.written, 1);
  assert.equal(
    outboxRows(db).length,
    1,
    'the manual row supersedes locally but adds neither an insert op nor a superseded_by update op',
  );

  const stored = db.prepare('SELECT * FROM observations WHERE id = ?').get(manual.observation_id);
  assert.equal(stored.sync_eligibility, 'local_only');
  db.close();
});

test('scraper-origin rows keep their previous behaviour byte for byte', () => {
  const db = freshDb();
  const result = accept(db, { sync_eligibility: 'eligible' });
  const row = db.prepare('SELECT * FROM observations WHERE id = ?').get(result.observation_id);
  assert.equal(row.sync_eligibility, 'eligible', 'a caller-supplied value is untouched for scraper rows');

  const db2 = freshDb();
  const plain = accept(db2);
  const plainRow = db2.prepare('SELECT * FROM observations WHERE id = ?').get(plain.observation_id);
  assert.equal(plainRow.sync_eligibility, null, 'and an unset value stays unset');
  assert.equal(outboxRows(db2).length, 1);
  db.close();
  db2.close();
});

test('the write-model local constant matches the preflight module its comment names', () => {
  // The write model deliberately restates the pair rather than importing the
  // 1300-line preflight module; this is the pin that makes a drift a failure.
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'write-models', 'observations.js'),
    'utf8',
  );
  const match = source.match(/const CSV_MANUAL_COLLECTOR_KINDS = Object\.freeze\(\[([^\]]*)\]\)/);
  assert.ok(match, 'the write model must carry the frozen local pair');
  const restated = match[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
  assert.deepEqual(restated, [...CSV_MANUAL_COLLECTOR_KINDS]);
});

test('DEFENSIVE ARM: a csv/manual row that reached the queue anyway is failed loudly and reaches the dead-letter surface', async () => {
  const db = freshDb();
  // Bypass the write model entirely — this is the row the enqueue gate should
  // have stopped, inserted directly the way a future path or an older queue
  // entry could have.
  const payload = {
    id: 'local-row-csv-1',
    dedup_key: 'obs1:CELL-CSV',
    capture_seq: 1,
    collector_kind: 'csv_export',
    sync_eligibility: 'local_only',
  };
  db.prepare(`
    INSERT INTO sync_outbox (operation_id, table_name, row_id, op_kind, payload_json, status, created_at)
    VALUES (?, 'observations', ?, 'insert', ?, 'pending', ?)
  `).run('outop1:smuggled', payload.id, JSON.stringify(payload), RECV);

  const cloud = fakeCloud();
  const summary = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));

  assert.equal(summary.skipped, 1);
  assert.equal(summary.sent, 0);
  assert.equal(cloud.calls.length, 0, 'a local-only row never crosses the seam');
  assert.match(summary.results[0].error, /^E_PUSH_LOCAL_ONLY_ROW/);
  assert.deepEqual(statuses(db), ['pending'], 'the first refusal is a retry, not a silent drop');

  for (let cycle = 1; cycle < outbox.MAX_RETRY_ATTEMPTS; cycle += 1) {
    // eslint-disable-next-line no-await-in-loop
    await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  }
  assert.deepEqual(statuses(db), ['dead_letter'], 'a row that should never have been enqueued becomes VISIBLE');
  const [letter] = outbox.listDeadLetters(db);
  assert.match(letter.lastError, /E_PUSH_LOCAL_ONLY_ROW/);
  db.close();
});

test('DEFENSIVE ARM: the never-publish denylist is consulted by the transport, not assumed clean', () => {
  const built = buildPushOperation(
    {
      operation_id: 'outop1:comments',
      table_name: 'comments',
      op_kind: 'insert',
      payload_json: '{}',
      seq: 1,
    },
    { syncOrigin: 'device' },
  );
  assert.equal(built.ok, false);
  assert.match(built.error, /^E_PUSH_TABLE_NOT_PERMITTED/);
});

test('DEFENSIVE ARM: an unknown op kind and an unreadable payload are typed refusals, not crashes', () => {
  const badKind = buildPushOperation(
    { operation_id: 'outop1:x', table_name: 'observations', op_kind: 'delete', payload_json: '{}', seq: 1 },
    { syncOrigin: 'device' },
  );
  assert.equal(badKind.ok, false);
  assert.match(badKind.error, /^E_PUSH_OP_NOT_PERMITTED/);

  const badPayload = buildPushOperation(
    { operation_id: 'outop1:y', table_name: 'observations', op_kind: 'insert', payload_json: '{not json', seq: 1 },
    { syncOrigin: 'device' },
  );
  assert.equal(badPayload.ok, false);
  assert.match(badPayload.error, /^E_PUSH_PAYLOAD_UNREADABLE/);
});

// ===========================================================================
// G. Pacing
// ===========================================================================

test('pacing: maxBatches bounds one drain call, and the parent gate is reported rather than looking like an empty queue', async () => {
  const db = freshDb();
  accept(db, { quality_kind: 'rounded', value: 90 });
  accept(db, { quality_kind: 'exact', value: 100 });

  const cloud = fakeCloud();
  const first = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1, limit: 2 }));
  assert.equal(first.batches, 1);
  assert.equal(first.reserved, 2, 'the two inserts reserve; the child is gated behind its parent');
  assert.equal(first.gatedByParent, 1);
  assert.deepEqual(statuses(db), ['acked', 'acked', 'pending']);

  const second = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  assert.equal(second.acked, 1);
  assert.deepEqual(statuses(db), ['acked', 'acked', 'acked']);
  db.close();
});

// ===========================================================================
// H. Round-1 review findings — three regressions, each pinned by its own repro
// ===========================================================================

test('R1-F1: a bare {op_id, ok:true} outcome NEVER acks — a success must carry the fields a success carries', () => {
  // The reviewer's verbatim reproduction. Before the fix this returned
  // [{operationId, ok:true}] and receipted a revision that did not exist.
  const bare = mapRpcOutcomes([{ op_id: 'outop1:repro' }], {
    results: [{ op_id: 'outop1:repro', ok: true }],
  });
  assert.equal(bare[0].ok, false, 'a bare success outcome is never an ack');
  assert.equal(typeof bare[0].error, 'string');

  // With the envelope echoes present, the refusal is the PER-OP one and it
  // names every field the outcome failed to carry.
  const perOp = mapRpcOutcomes(
    [{ op_id: 'outop1:repro' }],
    pushEnvelope([{ op_id: 'outop1:repro', ok: true }]),
    { orgId: ORG_ID },
  );
  assert.equal(perOp[0].ok, false);
  assert.match(perOp[0].error, /^E_PUSH_RESULT_INCOMPLETE/);
  for (const field of ['replayed', 'result', 'result.server_rev']) {
    assert.ok(perOp[0].error.includes(field), `the refusal must name the missing ${field}`);
  }
});

test('R1-F1: each individually-missing success field is refused, and a complete success still acks', () => {
  const map = (outcome) => mapRpcOutcomes(
    [sentOp('outop1:a', { sync_id: 'local-1' })],
    pushEnvelope([outcome]),
    { orgId: ORG_ID },
  )[0];

  const incomplete = {
    'no replayed flag': { op_id: 'outop1:a', ok: true, result: { server_rev: 4 } },
    'no result body': { op_id: 'outop1:a', ok: true, replayed: false },
    'result without server_rev': { op_id: 'outop1:a', ok: true, replayed: false, result: { row_id: 'r' } },
    'null server_rev': { op_id: 'outop1:a', ok: true, replayed: false, result: { server_rev: null } },
    'negative server_rev': { op_id: 'outop1:a', ok: true, replayed: false, result: { server_rev: -1 } },
    'non-integer server_rev': { op_id: 'outop1:a', ok: true, replayed: false, result: { server_rev: 1.5 } },
    'non-boolean replayed': { op_id: 'outop1:a', ok: true, replayed: 'yes', result: { server_rev: 4 } },
  };
  for (const [label, outcome] of Object.entries(incomplete)) {
    const mapped = map(outcome);
    assert.equal(mapped.ok, false, `${label} must not ack`);
    assert.match(mapped.error, /^E_PUSH_RESULT_INCOMPLETE/, label);
  }

  // The real RPC's shape still acks, including a bigint-as-string revision.
  assert.deepEqual(
    map({ op_id: 'outop1:a', ok: true, replayed: false, result: { server_rev: 4, sync_id: 'local-1' } }),
    { operationId: 'outop1:a', ok: true },
  );
  assert.deepEqual(
    map({ op_id: 'outop1:a', ok: true, replayed: true, result: { server_rev: '9007199254740991', sync_id: 'local-1' } }),
    { operationId: 'outop1:a', ok: true },
  );
});

test('R1-F1: the envelope schema_version and org_id echoes are required, and a wrong echo fails the whole batch', () => {
  const operations = [sentOp('outop1:a'), sentOp('outop1:b')];
  const good = [okOutcome('outop1:a'), okOutcome('outop1:b')];

  const noVersion = mapRpcOutcomes(operations, { org_id: ORG_ID, results: good }, { orgId: ORG_ID });
  assert.deepEqual(noVersion.map((r) => r.ok), [false, false]);
  assert.match(noVersion[0].error, /schema_version undefined, expected 1/);

  const wrongVersion = mapRpcOutcomes(operations, pushEnvelope(good, { schema_version: 2 }), { orgId: ORG_ID });
  assert.deepEqual(wrongVersion.map((r) => r.ok), [false, false]);
  assert.match(wrongVersion[0].error, /schema_version 2, expected 1/);

  const wrongOrg = mapRpcOutcomes(operations, pushEnvelope(good, { org_id: 'org-someone-else' }), { orgId: ORG_ID });
  assert.deepEqual(wrongOrg.map((r) => r.ok), [false, false]);
  assert.match(wrongOrg[0].error, /^E_PUSH_RESULT_MALFORMED: the RPC envelope echoes org_id org-someone-else/);

  // Omitting the context skips ONLY the org echo check — every other refusal
  // is self-contained, so the 2-argument public contract still works.
  assert.deepEqual(
    mapRpcOutcomes(operations, pushEnvelope(good, { org_id: 'org-someone-else' })).map((r) => r.ok),
    [true, true],
  );
});

test('R1-F2: two outcomes for one operation are a REFUSAL, never first-wins', () => {
  // The reviewer's verbatim reproduction: before the fix this acked on the
  // first entry and silently discarded the contradiction.
  const contradictory = mapRpcOutcomes(
    [sentOp('outop1:repro')],
    pushEnvelope([
      { op_id: 'outop1:repro', ok: true, replayed: false, result: { server_rev: 1 } },
      { op_id: 'outop1:repro', ok: false, error_code: 'E_INGEST_REFUSED' },
    ]),
    { orgId: ORG_ID },
  );
  assert.equal(contradictory[0].ok, false, 'ambiguity is a refusal');
  assert.match(contradictory[0].error, /^E_PUSH_RESULT_AMBIGUOUS/);

  // Order does not matter — the refusal is about the duplication itself.
  const reversed = mapRpcOutcomes(
    [sentOp('outop1:repro')],
    pushEnvelope([
      { op_id: 'outop1:repro', ok: false, error_code: 'E_INGEST_REFUSED' },
      { op_id: 'outop1:repro', ok: true, replayed: false, result: { server_rev: 1 } },
    ]),
    { orgId: ORG_ID },
  );
  assert.equal(reversed[0].ok, false);
  assert.match(reversed[0].error, /^E_PUSH_RESULT_AMBIGUOUS/);

  // Two IDENTICAL outcomes are refused too: deciding that they "agree" would be
  // exactly the guess this module refuses to make.
  const identical = mapRpcOutcomes(
    [sentOp('outop1:repro')],
    pushEnvelope([okOutcome('outop1:repro'), okOutcome('outop1:repro')]),
    { orgId: ORG_ID },
  );
  assert.equal(identical[0].ok, false);
  assert.match(identical[0].error, /^E_PUSH_RESULT_AMBIGUOUS/);

  // And a duplicate for ONE op does not contaminate its neighbours.
  const mixed = mapRpcOutcomes(
    [sentOp('outop1:dup'), sentOp('outop1:clean')],
    pushEnvelope([okOutcome('outop1:dup'), okOutcome('outop1:dup'), okOutcome('outop1:clean')]),
    { orgId: ORG_ID },
  );
  assert.deepEqual(mixed.map((r) => r.ok), [false, true]);
});

test('R1-F2: a duplicated outcome never produces a local receipt', async () => {
  const db = freshDb();
  accept(db);
  const callRpc = async ({ orgId, operations }) => ({
    schema_version: PUSH_SCHEMA_VERSION,
    org_id: orgId,
    results: operations.flatMap((operation) => [
      { op_id: operation.op_id, ok: true, replayed: false, result: { server_rev: 1 } },
      { op_id: operation.op_id, ok: false, error_code: 'E_INGEST_REFUSED', error_message: 'no' },
    ]),
  });

  const summary = await drainOutbox(db, drainOptions(callRpc, { maxBatches: 1 }));
  assert.equal(summary.acked, 0);
  assert.equal(summary.retried, 1);
  assert.equal(summary.receipted, 0, 'an ambiguous outcome receipts nothing');
  assert.deepEqual(statuses(db), ['pending']);
  db.close();
});

test('R1-F3: a throwing envelope accessor never escapes — it degrades to per-op refusals', () => {
  // The reviewer's verbatim reproduction: before the fix this THREW.
  const envelope = {};
  Object.defineProperty(envelope, 'results', {
    get() { throw new Error('results getter boom'); },
  });
  const mapped = mapRpcOutcomes([{ op_id: 'outop1:repro' }], envelope);
  assert.equal(mapped[0].ok, false);
  assert.match(mapped[0].error, /^E_PUSH_RESULT_MALFORMED/);

  // The same guarantee for a throwing schema_version / org_id echo...
  const echoBoom = { results: [] };
  Object.defineProperty(echoBoom, 'schema_version', {
    get() { throw new Error('schema_version getter boom'); },
  });
  assert.equal(mapRpcOutcomes([{ op_id: 'outop1:a' }], echoBoom)[0].ok, false);

  // ...for an exotic array-like whose index getters throw...
  const exotic = { length: 1 };
  Object.defineProperty(exotic, '0', { get() { throw new Error('index boom'); }, enumerable: true });
  assert.equal(mapRpcOutcomes([{ op_id: 'outop1:a' }], { results: exotic })[0].ok, false);

  // ...and for a per-outcome accessor that throws AFTER its op_id was read,
  // which is attributable and therefore refused by name.
  const throwingOk = { op_id: 'outop1:a' };
  Object.defineProperty(throwingOk, 'ok', {
    get() { throw new Error('ok getter boom'); },
    enumerable: true,
  });
  const attributed = mapRpcOutcomes([{ op_id: 'outop1:a' }], pushEnvelope([throwingOk]), { orgId: ORG_ID });
  assert.equal(attributed[0].ok, false);
  assert.match(attributed[0].error, /^E_PUSH_RESULT_MALFORMED: the outcome for this operation could not be read/);
});

test('R1-F3: a throwing envelope leaves NOTHING in_flight — the batch still reaches recordBatchResults', async () => {
  const db = freshDb();
  accept(db);
  const callRpc = async () => {
    const envelope = {};
    Object.defineProperty(envelope, 'results', {
      get() { throw new Error('results getter boom'); },
    });
    return envelope;
  };

  // The drain must NOT throw: a raise here would strand the reserved batch.
  const summary = await drainOutbox(db, drainOptions(callRpc, { maxBatches: 1 }));
  assert.equal(summary.acked, 0);
  assert.equal(summary.retried, 1, 'the operation is recorded as a retryable failure');
  assert.equal(summary.receipted, 0);
  assert.deepEqual(statuses(db), ['pending'], 'nothing is stranded in_flight');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'in_flight'").get().n,
    0,
  );
  assert.match(summary.results[0].error, /^E_PUSH_RESULT_MALFORMED/);

  // And the row is still drainable afterwards — the failure was retryable.
  const cloud = fakeCloud();
  const recovered = await drainOutbox(db, drainOptions(cloud.call, { maxBatches: 1 }));
  assert.equal(recovered.acked, 1);
  db.close();
});

// ===========================================================================
// J. Round-2 review regressions (terra cumulative, a9f71bdb..094ee3b5)
// ===========================================================================

test('R2-F3: a success about a DIFFERENT row is refused, and writes no receipt', () => {
  // The reviewer's verbatim reproduction. Before the fix this acked: the
  // outcome was syntactically complete, so nothing compared WHICH row it was
  // about, and the local receipt bound this device's row id to revision 42.
  // The next pull would then have suppressed whatever genuinely landed at 42
  // as if it were our own echo — silently dropping another device's evidence.
  const sent = [sentOp('outop1:aaa', { sync_id: 'local-row-1' })];
  const mapped = mapRpcResults(sent, pushEnvelope([{
    op_id: 'outop1:aaa',
    ok: true,
    replayed: false,
    result: { ok: true, row_id: 'cloud-9', sync_id: 'SOMEONE-ELSES-ROW', server_rev: 42 },
  }]), { orgId: ORG_ID });

  assert.equal(mapped.results[0].ok, false, 'an outcome about another row is never an ack');
  assert.match(mapped.results[0].error, /^E_PUSH_RESULT_MISMATCH/);
  assert.match(mapped.results[0].error, /SOMEONE-ELSES-ROW/);
  assert.match(mapped.results[0].error, /local-row-1/);
  assert.deepEqual(mapped.receipts, [], 'and no receipt binds our row id to a foreign revision');

  // A success with NO sync_id at all is incomplete, not merely mismatched.
  const bare = mapRpcResults(sent, pushEnvelope([{
    op_id: 'outop1:aaa', ok: true, replayed: false, result: { server_rev: 42 },
  }]), { orgId: ORG_ID });
  assert.match(bare.results[0].error, /^E_PUSH_RESULT_INCOMPLETE.*result\.sync_id/);
  assert.deepEqual(bare.receipts, []);

  // And an operation this module could not bind at all is refused rather than
  // acked on a vacuous match.
  const unbindable = mapRpcResults([{ op_id: 'outop1:aaa' }], pushEnvelope([okOutcome('outop1:aaa')]), { orgId: ORG_ID });
  assert.match(unbindable.results[0].error, /^E_PUSH_RESULT_MISMATCH: the sent operation carries no sync_id/);
  assert.deepEqual(unbindable.receipts, []);

  // The matching echo still acks — the check binds, it does not block.
  const matched = mapRpcResults(sent, pushEnvelope([{
    op_id: 'outop1:aaa', ok: true, replayed: false, result: { server_rev: 42, sync_id: 'local-row-1' },
  }]), { orgId: ORG_ID });
  assert.deepEqual(matched.results, [{ operationId: 'outop1:aaa', ok: true }]);
  assert.deepEqual(matched.receipts, [{ opId: 'outop1:aaa', serverRev: 42, rowId: 'local-row-1' }]);
});

test('R2-F3: a mismatched success reaches the outbox as a retryable failure, receipting nothing', async () => {
  const db = freshDb();
  const accepted = accept(db);
  // A cloud that answers about a row nobody sent.
  const callRpc = async ({ operations }) => ({
    schema_version: PUSH_SCHEMA_VERSION,
    org_id: ORG_ID,
    results: operations.map((operation) => ({
      op_id: operation.op_id,
      ok: true,
      replayed: false,
      result: { ok: true, server_rev: 5, sync_id: 'not-the-row-we-sent' },
    })),
  });

  // ONE cycle, so the assertion is about a single attempt's accounting rather
  // than about how many times the default helper re-drains.
  const summary = await drainOutbox(db, drainOptions(callRpc, { maxBatches: 1 }));
  assert.equal(summary.acked, 0, 'a mismatched success is never an ack');
  assert.equal(summary.retried, 1, 'it is an ordinary retryable failure the outbox accounts for');
  assert.equal(summary.receipted, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_local_receipts').get().n, 0);
  assert.equal(
    db.prepare('SELECT synced_at FROM observations WHERE id = ?').get(accepted.observation_id).synced_at,
    null,
    'and the row is not marked synced on a claim the cloud did not make about it',
  );
  db.close();
});

test('R2-F4: an outcome that only INHERITS its fields states nothing and never acks', () => {
  // The reviewer's verbatim reproduction: an object with ZERO own properties
  // answered every question the mapper asked, because a plain `.op_id` read
  // walks the prototype chain.
  const proto = {
    op_id: 'outop1:bbb', ok: true, replayed: false,
    result: { server_rev: 7, sync_id: rowIdFor('outop1:bbb') },
  };
  const inherited = Object.create(proto);
  assert.deepEqual(Object.keys(inherited), [], 'the fixture really carries no own properties');

  const mapped = mapRpcResults([sentOp('outop1:bbb')], pushEnvelope([inherited]), { orgId: ORG_ID });
  assert.equal(mapped.results[0].ok, false);
  assert.match(mapped.results[0].error, /^E_PUSH_RESULT_MISSING/,
    'with no OWN op_id the entry is unattributable, so its operation reports a missing outcome');
  assert.deepEqual(mapped.receipts, []);

  // The same discipline on the ENVELOPE: an inherited `results` array states
  // nothing either, and fails the whole batch retryably.
  const envelopeProto = { schema_version: PUSH_SCHEMA_VERSION, org_id: ORG_ID, results: [okOutcome('outop1:bbb')] };
  const inheritedEnvelope = Object.create(envelopeProto);
  const batch = mapRpcResults([sentOp('outop1:bbb')], inheritedEnvelope, { orgId: ORG_ID });
  assert.equal(batch.results[0].ok, false);
  assert.match(batch.results[0].error, /^E_PUSH_RESULT_MALFORMED/);
  assert.deepEqual(batch.receipts, []);

  // An own-property outcome with the same content still acks.
  const own = mapRpcResults([sentOp('outop1:bbb')], pushEnvelope([okOutcome('outop1:bbb')]), { orgId: ORG_ID });
  assert.deepEqual(own.results, [{ operationId: 'outop1:bbb', ok: true }]);
});
