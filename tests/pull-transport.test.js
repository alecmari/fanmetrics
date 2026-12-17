'use strict';

// ---------------------------------------------------------------------------
// Stage 2.13 — electron/v2/sync/pull-transport.js and electron/v2/sync/
// receipts.js.
//
// Driven against a REAL migrated SQLite database and the REAL write model,
// outbox, push transport and preflight; only the two cloud calls (`callRpc`,
// `callPull`) are scripted fakes. That split is deliberate and is the same one
// tests/push-transport.test.js makes: faking the write model would test
// nothing, while faking the cloud is exactly the injected seam these modules
// document.
//
// Coverage map — the ruled behaviors, each as a distinct named test:
//   §2.5 item 6  cursor is server-assigned, advances atomically with the batch
//   §2.5 item 3  local receipts, idempotent, stamping the synced marker
//   §2.5 item 7  echo suppression by receipt, and by identity as the backstop
//   §2.5 item 8  insert-only + supersession; a pulled duplicate is a no-op
//   D2           different client UUID adopted, no divergence, no wedge
//   D2 (2nd half) poison-row quarantine; one bad row never stalls the cursor
//   breakdown §63 a local_only row is never applied and never marked synced
//   rule 9       a pulled row NEVER produces an outbox operation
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
const { drainOutbox, PUSH_SCHEMA_VERSION } = require('../electron/v2/sync/push-transport');
const receipts = require('../electron/v2/sync/receipts');
const {
  CODES,
  QUARANTINE_REASONS,
  applyPullBatch,
  buildLocalDraft,
  listQuarantine,
  pullObservations,
  readCursor,
} = require('../electron/v2/sync/pull-transport');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-transport-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `pull-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

const RECV = '2026-08-04T12:00:00Z';
const ORG_ID = 'org-green-door-0001';
const INSTALL_ID = 'install-admin-writer-01';
const ADMIN_DEVICE = 'device-admin-writer-0001';

const DEDUP_A = 'obs1:CELL-A';

/** The device-local identity the cloud shape deliberately does not carry. */
function resolveSubject() {
  return { subjectId: 'acct-local-1', platformKey: 'instagram_2' };
}

/** A local draft, in the shape a collector hands the write model. */
function draft(over = {}) {
  return {
    dedup_key: DEDUP_A,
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
    source_row_ref: 'scrape:profile',
    ...over,
  };
}

function accept(db, over = {}, options = {}) {
  return acceptObservation(draft(over), { db, receivedAt: RECV, ...options });
}

/**
 * A row in the CLOUD `public.observations` shape (0004) plus the `server_rev`
 * 0005 stamps — exactly what `callPull` is contracted to resolve to. Note what
 * is ABSENT: `subject_id`, `platform_key`, `import_run_id`, `created_at` and
 * the local row id, all of which 0005's adapter drops on the way up.
 */
function cloudRow(over = {}) {
  return {
    server_rev: 1,
    sync_id: 'cloud-uuid-0000-0000-0001',
    org_id: ORG_ID,
    dedup_key: DEDUP_A,
    capture_seq: 1,
    subject_kind: 'platform_account',
    subject_ref: 'acct:instagram:12345',
    metric_key: 'followers',
    period_kind: 'day',
    period_bucket: '2026-08-03',
    value: 100,
    value_kind: null,
    absent_reason: null,
    captured_at: '2026-08-03T12:00:00Z',
    received_at: '2026-08-03T12:05:00Z',
    collector_kind: 'dom_scrape',
    collector_id: 'ig-dom',
    quality_kind: 'exact',
    quality_claimed: null,
    quality_detail: null,
    confidence: null,
    source_row_ref: 'scrape:profile',
    sync_eligibility: 'eligible',
    superseded_by: null,
    deleted_at: null,
    ...over,
  };
}

/** A `callPull` that hands back a fixed page and records how it was asked. */
function fakePull(pages) {
  const calls = [];
  const queue = Array.isArray(pages[0]) ? pages.slice() : [pages];
  return {
    calls,
    async call(request) {
      calls.push(request);
      return queue.length > 0 ? queue.shift() : [];
    },
  };
}

function pullOptions(callPull, over = {}) {
  return { callPull, orgId: ORG_ID, now: RECV, resolveSubject, ...over };
}

function observations(db) {
  return db.prepare('SELECT * FROM observations ORDER BY capture_seq ASC').all();
}

function liveRows(db) {
  return db.prepare('SELECT * FROM observations WHERE superseded_by IS NULL').all();
}

function outboxCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n;
}

// ===========================================================================
// A. The happy pull — §2.5 item 6
// ===========================================================================

test('a pull applies its page and advances the cursor to the highest server_rev', async () => {
  const db = freshDb();
  assert.equal(readCursor(db, { orgId: ORG_ID }), 0, 'a device that never pulled sits at revision 0');

  const cloud = fakePull([
    cloudRow({ server_rev: 4, sync_id: 'cloud-a', dedup_key: 'obs1:CELL-A' }),
    cloudRow({ server_rev: 9, sync_id: 'cloud-b', dedup_key: 'obs1:CELL-B', subject_ref: 'acct:instagram:99' }),
  ]);
  const summary = await pullObservations(db, pullOptions(cloud.call));

  assert.equal(summary.applied, 2);
  assert.equal(summary.echoesSkipped, 0);
  assert.equal(summary.quarantined, 0);
  assert.equal(summary.newCursor, 9, 'the cursor is the highest server_rev of the applied page');
  assert.equal(readCursor(db, { orgId: ORG_ID }), 9);

  assert.equal(observations(db).length, 2);
  assert.equal(outboxCount(db), 0, 'rule 9: a pulled row never produces an outbox operation');

  assert.equal(cloud.calls.length, 1);
  assert.deepEqual(cloud.calls[0], { orgId: ORG_ID, lastSeenRev: 0, limit: 500 },
    'the cloud is asked for rows ABOVE the cursor — never for a time window');
  db.close();
});

test('the pulled row carries the CLOUD uuid and this device clock, never the cloud clock', async () => {
  const db = freshDb();
  const cloud = fakePull([cloudRow({ server_rev: 3, sync_id: 'cloud-uuid-abc' })]);
  await pullObservations(db, pullOptions(cloud.call));

  const [row] = observations(db);
  assert.equal(row.id, 'cloud-uuid-abc', 'D2 adoption: the cloud client UUID becomes the local row id');
  assert.equal(row.received_at, RECV, 'received_at is THIS device receiver clock (D4), not the cloud value');
  assert.equal(row.captured_at, '2026-08-03T12:00:00Z', 'captured_at travels verbatim — it is evidence');
  assert.equal(row.subject_id, 'acct-local-1', 'device-local identity came from the resolveSubject seam');
  assert.equal(row.platform_key, 'instagram_2');
  assert.equal(row.subject_type, 'platform_account', 'the cloud subject_kind maps to the local subject_type');
  assert.equal(row.capture_seq, 1, 'capture_seq is the LOCAL chain position, assigned by the write model');
  db.close();
});

test('a second pull asks from the advanced cursor and an empty page is a clean no-op', async () => {
  const db = freshDb();
  const cloud = fakePull([[cloudRow({ server_rev: 5 })], []]);
  await pullObservations(db, pullOptions(cloud.call));
  const summary = await pullObservations(db, pullOptions(cloud.call));

  assert.equal(summary.applied, 0);
  assert.equal(summary.batches, 0, 'an empty page ends the cycle without a batch');
  assert.equal(summary.newCursor, 5, 'the cursor does not move on an empty page');
  assert.equal(cloud.calls[1].lastSeenRev, 5);
  db.close();
});

// ===========================================================================
// B. Atomicity — the batch and its cursor commit together
// ===========================================================================

test('a crash BEFORE the commit loses the whole batch AND leaves the cursor unmoved', async () => {
  const db = freshDb();
  const rows = [
    cloudRow({ server_rev: 1, sync_id: 'cloud-x' }),
    cloudRow({ server_rev: 2, sync_id: 'cloud-x' }),   // the same row redelivered
  ];

  // THE CRASH, reproduced exactly: the caller owns the transaction, the batch
  // applies inside it, and the process dies before COMMIT. No test-only hook
  // exists in the module for this — `manageTransaction: false` is the same
  // composition seam the write model already documents.
  db.exec('BEGIN IMMEDIATE');
  const crashed = applyPullBatch(db, {
    rows, orgId: ORG_ID, now: RECV, resolveSubject, manageTransaction: false,
  });
  assert.equal(crashed.applied, 1, 'the apply DID happen inside the doomed transaction');
  assert.equal(crashed.newCursor, 2);
  db.exec('ROLLBACK');

  assert.equal(observations(db).length, 0, 'nothing survived the rollback');
  assert.equal(readCursor(db, { orgId: ORG_ID }), 0, 'and the cursor did NOT advance past work that never committed');

  // The re-pull after restart: the same rows arrive again and land exactly once.
  const cloud = fakePull([rows]);
  const summary = await pullObservations(db, pullOptions(cloud.call));
  assert.equal(summary.applied, 1);
  assert.equal(summary.noops, 1, 'the redelivered twin is absorbed by identity, not inserted again');
  assert.equal(summary.quarantined, 0);
  assert.equal(readCursor(db, { orgId: ORG_ID }), 2);

  const all = observations(db);
  assert.equal(all.length, 1, 'exactly one row — nothing lost, nothing applied twice');
  assert.equal(all[0].capture_seq, 1, 'and exactly one chain entry: the cell was not extended by the replay');
  assert.equal(all[0].superseded_by, null, 'the single row is live; no phantom supersession was created');
  db.close();
});

test('re-pulling an already-applied page changes nothing and does not re-quarantine', async () => {
  const db = freshDb();
  const rows = [cloudRow({ server_rev: 7, sync_id: 'cloud-y' })];
  await pullObservations(db, pullOptions(fakePull([rows]).call));

  const summary = await pullObservations(db, pullOptions(fakePull([rows]).call));
  assert.equal(summary.applied, 0);
  assert.equal(summary.noops, 1);
  assert.equal(summary.quarantined, 0);
  assert.equal(observations(db).length, 1);
  assert.equal(readCursor(db, { orgId: ORG_ID }), 7, 'the cursor holds, it does not double-advance');
  db.close();
});

test('the cursor is strictly forward: an out-of-order page can never rewind it', () => {
  const db = freshDb();
  applyPullBatch(db, { rows: [cloudRow({ server_rev: 20, sync_id: 'c-20' })], orgId: ORG_ID, now: RECV, resolveSubject });
  assert.equal(readCursor(db, { orgId: ORG_ID }), 20);

  const late = applyPullBatch(db, {
    rows: [cloudRow({ server_rev: 5, sync_id: 'c-5' })], orgId: ORG_ID, now: RECV, resolveSubject,
  });
  assert.equal(late.newCursor, 20, 'the batch reports the cursor it left behind, not the row it saw');
  assert.equal(readCursor(db, { orgId: ORG_ID }), 20, 'a lower revision never rewinds the device');
  db.close();
});

// ===========================================================================
// C. Echo suppression — §2.5 item 7, the composition proof
// ===========================================================================

/** A MODEL of the 0005 push RPC, matching tests/push-transport.test.js's. */
function fakeCloud() {
  const receiptMap = new Map();
  let rev = 0;
  return {
    get revision() { return rev; },
    async call(request) {
      const results = [];
      for (const operation of request.operations) {
        const opId = operation.op_id;
        if (receiptMap.has(opId)) {
          results.push({ op_id: opId, ok: true, replayed: true, result: receiptMap.get(opId) });
          continue;
        }
        rev += 1;
        const stored = {
          ok: true,
          table: operation.table,
          op: operation.op,
          row_id: `cloud-row-${rev}`,
          sync_id: operation.sync_id,
          server_rev: rev,
        };
        receiptMap.set(opId, stored);
        results.push({ op_id: opId, ok: true, replayed: false, result: stored });
      }
      return { schema_version: PUSH_SCHEMA_VERSION, org_id: request.orgId, results };
    },
  };
}

function drainOptions(callRpc) {
  return {
    callRpc,
    orgId: ORG_ID,
    installId: INSTALL_ID,
    now: RECV,
    maxBatches: 5,
    preflight: {
      settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
      deviceId: ADMIN_DEVICE,
      adminWriterDeviceId: ADMIN_DEVICE,
    },
  };
}

/** Push one real local observation through the real outbox and push transport. */
async function pushOne(db, over = {}) {
  const accepted = accept(db, over);
  const summary = await drainOutbox(db, drainOptions(fakeCloud().call));
  return { accepted, summary };
}

test('the push ack records a local receipt and stamps the observation synced marker', async () => {
  const db = freshDb();
  const { accepted, summary } = await pushOne(db);

  assert.equal(summary.acked, 1);
  assert.equal(summary.receipted, 1, 'the ack path records one local receipt per acked operation');

  const opId = db.prepare('SELECT operation_id FROM sync_outbox').get().operation_id;
  const receipt = receipts.getReceipt(db, { opId });
  assert.ok(receipt, 'a receipt exists for the acked operation');
  assert.equal(receipt.serverRev, 1, 'the SERVER-assigned revision was copied, never invented');
  assert.equal(receipt.rowId, accepted.observation_id, 'the receipt names the local row the op published');
  assert.equal(receipt.orgKey, ORG_ID);
  assert.equal(receipt.ackedAt, RECV);

  const row = db.prepare('SELECT synced_at FROM observations WHERE id = ?').get(accepted.observation_id);
  assert.equal(row.synced_at, RECV, 'the §2.5 item 3 synced marker is stamped on ack');
  db.close();
});

test('COMPOSITION: a pushed row echoing back is SKIPPED by receipt and never re-enqueued', async () => {
  const db = freshDb();
  const { accepted } = await pushOne(db);

  const outboxBefore = db.prepare('SELECT operation_id, status FROM sync_outbox ORDER BY seq').all();
  assert.equal(outboxBefore.length, 1);
  assert.equal(outboxBefore[0].status, 'acked');

  // The cloud now hands the row straight back — the bounce-back §2.5 item 7
  // forbids. `sync_id` is the device-minted UUID, which is this device's own
  // local row id, and `server_rev` is the revision the ack receipted.
  const echo = cloudRow({ server_rev: 1, sync_id: accepted.observation_id });
  const summary = await pullObservations(db, pullOptions(fakePull([echo]).call));

  assert.equal(summary.echoesSkipped, 1, 'the echo is suppressed BY RECEIPT');
  assert.equal(summary.applied, 0);
  assert.equal(summary.noops, 0, 'it never even reached the write model');
  assert.equal(summary.quarantined, 0);
  assert.equal(readCursor(db, { orgId: ORG_ID }), 1, 'and the cursor still advances past it');

  assert.equal(observations(db).length, 1, 'no second row');
  assert.deepEqual(
    db.prepare('SELECT operation_id, status FROM sync_outbox ORDER BY seq').all(),
    outboxBefore,
    'THE COMPOSITION PROOF: the outbox is byte-for-byte unchanged — no bounce-back operation exists',
  );
  db.close();
});

test('with the local receipt LOST, the echo is still absorbed — by identity, the backstop', async () => {
  const db = freshDb();
  const { accepted } = await pushOne(db);

  // Reproduce the documented crash window: the outbox acked, the receipt
  // transaction never committed.
  db.exec('DELETE FROM sync_local_receipts');
  assert.equal(receipts.hasReceiptForRev(db, { serverRev: 1, orgId: ORG_ID }), false);

  const echo = cloudRow({ server_rev: 1, sync_id: accepted.observation_id });
  const summary = await pullObservations(db, pullOptions(fakePull([echo]).call));

  assert.equal(summary.echoesSkipped, 0, 'layer 1 could not fire — the receipt is gone');
  assert.equal(summary.noops, 1, 'layer 2 did: the row UUID already exists locally');
  assert.equal(summary.applied, 0);
  assert.equal(observations(db).length, 1, 'still no duplicate — the degradation is cosmetic, not semantic');
  assert.equal(outboxCount(db), 1, 'and still no bounce-back operation');
  db.close();
});

// ===========================================================================
// D. D2 — same natural key, different client UUID
// ===========================================================================

test('D2: an IDENTICAL row under a different client UUID is a no-op, not a divergence', async () => {
  const db = freshDb();
  const local = accept(db, {}, { newId: () => 'local-uuid-1' });
  assert.equal(local.observation_id, 'local-uuid-1');
  const outboxBefore = outboxCount(db);

  // Another device captured the same cell and published first; its row carries
  // ITS uuid, which this device has never seen.
  const summary = await pullObservations(db, pullOptions(
    fakePull([cloudRow({ server_rev: 6, sync_id: 'other-device-uuid-9' })]).call,
  ));

  assert.equal(summary.quarantined, 0, 'a UUID collision is NOT a poison row — it never wedges the cursor');
  assert.equal(summary.applied, 0);
  assert.equal(summary.noops, 1, 'the natural key matched: identical value and provenance is a replay');
  assert.equal(readCursor(db, { orgId: ORG_ID }), 6);

  const all = observations(db);
  assert.equal(all.length, 1, 'NO DIVERGENCE: one cell, one row — the second UUID created nothing');
  assert.equal(all[0].id, 'local-uuid-1');
  assert.equal(all[0].superseded_by, null);
  assert.equal(outboxCount(db), outboxBefore, 'and no operation was enqueued by the apply');
  db.close();
});

test('D2: a BETTER row under a different client UUID supersedes, adopting the cloud UUID', async () => {
  const db = freshDb();
  accept(db, { quality_kind: 'rounded', value: 90 }, { newId: () => 'local-uuid-1' });
  const outboxBefore = outboxCount(db);

  const summary = await pullObservations(db, pullOptions(
    fakePull([cloudRow({ server_rev: 6, sync_id: 'other-device-uuid-9', quality_kind: 'exact', value: 100 })]).call,
  ));

  assert.equal(summary.applied, 1);
  assert.equal(summary.quarantined, 0);

  const all = observations(db);
  assert.equal(all.length, 2, 'append-only: the superseded capture is still readable');
  const live = liveRows(db);
  assert.equal(live.length, 1, 'exactly one live row at the live-cell index, as always');
  assert.equal(live[0].id, 'other-device-uuid-9', 'ADOPTION: the new row carries the CLOUD uuid, not a fresh local one');
  assert.equal(live[0].value, 100);
  assert.equal(live[0].capture_seq, 2, 'the local chain extended by exactly one');

  const superseded = all.find((row) => row.id === 'local-uuid-1');
  assert.equal(superseded.superseded_by, 'other-device-uuid-9');
  assert.equal(outboxCount(db), outboxBefore, 'rule 9: the supersession of a local row by a CLOUD row publishes nothing');
  db.close();
});

test('D2: a LOWER-quality row from another device is stored subordinate, never dropped', async () => {
  const db = freshDb();
  accept(db, { quality_kind: 'exact', value: 100 }, { newId: () => 'local-uuid-1' });

  const summary = await pullObservations(db, pullOptions(
    fakePull([cloudRow({ server_rev: 6, sync_id: 'other-device-uuid-9', quality_kind: 'rounded', value: 90 })]).call,
  ));

  assert.equal(summary.applied, 1);
  assert.equal(observations(db).length, 2);
  const live = liveRows(db);
  assert.equal(live.length, 1);
  assert.equal(live[0].id, 'local-uuid-1', 'quality beats arrival order: the incumbent stays live');
  db.close();
});

// ===========================================================================
// E. Poison-row quarantine — D2's second half
// ===========================================================================

test('a row the write model REFUSES is quarantined and the cursor advances past it', async () => {
  const db = freshDb();
  const cloud = fakePull([[
    cloudRow({ server_rev: 11, sync_id: 'poison-1', quality_kind: 'not-a-quality' }),
    cloudRow({ server_rev: 12, sync_id: 'good-1', dedup_key: 'obs1:CELL-B', subject_ref: 'acct:instagram:99' }),
  ]]);
  const summary = await pullObservations(db, pullOptions(cloud.call));

  assert.equal(summary.quarantined, 1);
  assert.equal(summary.applied, 1, 'the poison row did not take the rest of the page down with it');
  assert.equal(readCursor(db, { orgId: ORG_ID }), 12, 'THE WEDGE TEST: the cursor advanced PAST the bad row');
  assert.equal(observations(db).length, 1);

  const [entry] = listQuarantine(db, { orgId: ORG_ID });
  assert.equal(entry.reasonCode, QUARANTINE_REASONS.APPLY_REFUSED);
  assert.equal(entry.serverRev, 11, 'the ledger says exactly where in the revision stream the loss sits');
  assert.match(entry.reasonDetail, /E_QUALITY_KIND_INVALID|not-a-quality/);
  assert.equal(entry.quarantinedAt, RECV);
  assert.equal(JSON.parse(entry.payloadJson).syncId, 'poison-1', 'the refused row itself is preserved verbatim');

  // And the wedge cannot re-form: the next cycle asks from ABOVE the bad row.
  const again = await pullObservations(db, pullOptions(fakePull([[]]).call));
  assert.equal(again.quarantined, 0);
  assert.equal(listQuarantine(db, { orgId: ORG_ID }).length, 1, 'the same row is not quarantined twice');
  db.close();
});

test('the quarantine reasons are typed and distinct: malformed, revless, incomplete, unresolved', () => {
  const db = freshDb();
  const summary = applyPullBatch(db, {
    rows: [
      null,
      cloudRow({ server_rev: 'yesterday', sync_id: 'r-1' }),
      cloudRow({ server_rev: 31, sync_id: 'r-2', source_row_ref: null }),
      cloudRow({ server_rev: 32, sync_id: 'r-3', value: 1.5 }),
      cloudRow({ server_rev: 33, sync_id: 'r-4', deleted_at: '2026-08-04T00:00:00Z' }),
    ],
    orgId: ORG_ID,
    now: RECV,
    resolveSubject,
  });

  assert.equal(summary.quarantined, 5);
  assert.equal(summary.applied, 0);
  assert.equal(summary.newCursor, 33, 'a page of nothing but poison still advances the cursor as far as it can');

  const codes = listQuarantine(db, { orgId: ORG_ID }).map((row) => row.reasonCode).sort();
  assert.deepEqual(codes.filter((code, index) => codes.indexOf(code) === index).sort(), [
    QUARANTINE_REASONS.DELETE_UNSUPPORTED,
    QUARANTINE_REASONS.REV_INVALID,
    QUARANTINE_REASONS.ROW_INCOMPLETE,
    QUARANTINE_REASONS.ROW_MALFORMED,
  ].sort());
  db.close();
});

test('a row whose device-local identity cannot be resolved is quarantined, never invented', () => {
  const db = freshDb();
  // NO resolveSubject seam, and the cloud shape carries no subject_id /
  // platform_key. The module refuses rather than guessing.
  const summary = applyPullBatch(db, {
    rows: [cloudRow({ server_rev: 2, sync_id: 'r-1' })], orgId: ORG_ID, now: RECV,
  });
  assert.equal(summary.quarantined, 1);
  assert.equal(summary.applied, 0);

  const [entry] = listQuarantine(db, { orgId: ORG_ID });
  assert.equal(entry.reasonCode, QUARANTINE_REASONS.SUBJECT_UNRESOLVED);
  assert.match(entry.reasonDetail, /subject_id, platform_key/);
  assert.equal(observations(db).length, 0);
  db.close();
});

test('a resolveSubject that throws quarantines its row and leaves the batch alive', () => {
  const db = freshDb();
  let call = 0;
  const summary = applyPullBatch(db, {
    rows: [
      cloudRow({ server_rev: 2, sync_id: 'r-1' }),
      cloudRow({ server_rev: 3, sync_id: 'r-2', dedup_key: 'obs1:CELL-B', subject_ref: 'acct:instagram:99' }),
    ],
    orgId: ORG_ID,
    now: RECV,
    resolveSubject: () => {
      call += 1;
      if (call === 1) throw new Error('no local account maps to this subject');
      return resolveSubject();
    },
  });
  assert.equal(summary.quarantined, 1);
  assert.equal(summary.applied, 1);
  assert.equal(listQuarantine(db, { orgId: ORG_ID })[0].reasonCode, QUARANTINE_REASONS.SUBJECT_UNRESOLVED);
  db.close();
});

// ===========================================================================
// F. local_only rows are outside sync entirely — breakdown §63
// ===========================================================================

test('a local_only row is NEVER applied, never marked cloud-origin, and never marked synced', async () => {
  const db = freshDb();
  // A CSV import: stamped local_only at build time, and never enqueued.
  const local = accept(db, { collector_kind: 'csv_export', quality_kind: 'manual', source_row_ref: 'csv:row-7' });
  assert.equal(outboxCount(db), 0, 'owner ruling §1.3: a declared-evidence row never enqueues');
  const before = db.prepare('SELECT * FROM observations WHERE id = ?').get(local.observation_id);
  assert.equal(before.sync_eligibility, 'local_only');
  assert.equal(before.synced_at, null);

  // The impossible page: the cloud CHECK forbids storing such a row, so this
  // can only be corruption or hostility. It must be refused, not absorbed.
  const summary = await pullObservations(db, pullOptions(fakePull([
    cloudRow({ server_rev: 8, sync_id: 'cloud-local-only', sync_eligibility: 'local_only' }),
  ]).call));

  assert.equal(summary.quarantined, 1);
  assert.equal(summary.applied, 0);
  assert.equal(summary.noops, 0);
  assert.equal(listQuarantine(db, { orgId: ORG_ID })[0].reasonCode, QUARANTINE_REASONS.LOCAL_ONLY_REFUSED);
  assert.equal(readCursor(db, { orgId: ORG_ID }), 8, 'and it still cannot wedge the cursor');

  const after = db.prepare('SELECT * FROM observations WHERE id = ?').get(local.observation_id);
  assert.equal(observations(db).length, 1, 'the local row is untouched');
  assert.equal(after.sync_eligibility, 'local_only', 'its eligibility was not rewritten');
  assert.equal(after.synced_at, null, 'and echo suppression did not hand it a cloud origin');
  assert.equal(outboxCount(db), 0);
  db.close();
});

test('the ack path refuses to stamp a local_only row even if one is named', () => {
  const db = freshDb();
  const local = accept(db, { collector_kind: 'manual', quality_kind: 'manual', source_row_ref: 'manual:row-1' });
  const result = receipts.recordAck(db, {
    opId: 'outop1:forged', serverRev: 4, rowId: local.observation_id, orgId: ORG_ID, now: RECV,
  });
  assert.equal(result.recorded, 1, 'the receipt itself is recorded — the refusal is scoped to the row marker');
  assert.equal(result.stamped, 0, 'breakdown §63: a local_only row never acquires a sync marker');
  assert.equal(
    db.prepare('SELECT synced_at FROM observations WHERE id = ?').get(local.observation_id).synced_at,
    null,
  );
  db.close();
});

// ===========================================================================
// G. Cloud failures — typed, cursor unmoved, nothing partially applied
// ===========================================================================

test('a revoked or failed cloud read throws typed, applies nothing, and leaves the cursor unmoved', async () => {
  const db = freshDb();
  await pullObservations(db, pullOptions(fakePull([cloudRow({ server_rev: 3, sync_id: 'ok-1' })]).call));
  assert.equal(readCursor(db, { orgId: ORG_ID }), 3);

  const cause = new Error('permission denied for relation observations');
  await assert.rejects(
    () => pullObservations(db, pullOptions(async () => { throw cause; })),
    (error) => {
      assert.equal(error.name, 'PullTransportError');
      assert.equal(error.code, CODES.PULL_FAILED);
      assert.equal(error.cause, cause, 'the revocation reason is preserved, not flattened to a string');
      return true;
    },
  );

  assert.equal(readCursor(db, { orgId: ORG_ID }), 3, 'the cursor is exactly where the last COMMITTED page left it');
  assert.equal(observations(db).length, 1, 'no partial apply');
  assert.equal(listQuarantine(db, { orgId: ORG_ID }).length, 0, 'a transport failure is not a poison row');
  db.close();
});

test('a callPull that resolves to a non-array is a typed refusal, never an assumed empty page', async () => {
  const db = freshDb();
  for (const bad of [null, undefined, 42, 'rows', { rows: [] }]) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(
      () => pullObservations(db, pullOptions(async () => bad)),
      (error) => {
        assert.equal(error.code, CODES.RESULT_MALFORMED);
        return true;
      },
    );
  }
  assert.equal(readCursor(db, { orgId: ORG_ID }), 0);
  db.close();
});

test('the module refuses to run without its injected seam and without a receiver clock', async () => {
  const db = freshDb();
  await assert.rejects(() => pullObservations(db, { orgId: ORG_ID, now: RECV }),
    (error) => error.code === CODES.CALL_REQUIRED);
  await assert.rejects(() => pullObservations(db, { callPull: async () => [], orgId: ORG_ID }),
    (error) => error.code === CODES.OPTIONS_INVALID);
  await assert.rejects(() => pullObservations(null, pullOptions(async () => [])),
    (error) => error.code === CODES.DB_UNAVAILABLE);
  assert.throws(
    () => applyPullBatch(db, { rows: [], now: RECV, manageTransaction: false }),
    (error) => error.code === CODES.TRANSACTION_REQUIRED,
  );
  db.close();
});

// ===========================================================================
// H. Receipts — §2.5 item 3 in isolation
// ===========================================================================

test('recording the same acknowledgement twice is harmless and does not rewrite it', () => {
  const db = freshDb();
  const local = accept(db);
  const first = receipts.recordAck(db, {
    opId: 'outop1:aaa', serverRev: 5, rowId: local.observation_id, orgId: ORG_ID, now: RECV,
  });
  const second = receipts.recordAck(db, {
    opId: 'outop1:aaa', serverRev: 99, rowId: local.observation_id, orgId: ORG_ID, now: '2026-08-05T00:00:00Z',
  });

  assert.equal(first.recorded, 1);
  assert.equal(second.recorded, 0, 'contract rule 7: idempotent, and nothing double-advances');
  assert.equal(second.skipped, 1);

  const receipt = receipts.getReceipt(db, { opId: 'outop1:aaa' });
  assert.equal(receipt.serverRev, 5, 'first write wins — a later envelope cannot rewrite a known revision');
  assert.equal(receipt.ackedAt, RECV);
  assert.equal(
    db.prepare('SELECT synced_at FROM observations WHERE id = ?').get(local.observation_id).synced_at,
    RECV,
    'and the synced marker keeps the FIRST acknowledgement clock',
  );
  db.close();
});

test('a receipt with no reported revision is recorded but suppresses no echo', () => {
  const db = freshDb();
  receipts.recordAck(db, { opId: 'outop1:bbb', serverRev: undefined, orgId: ORG_ID, now: RECV });
  const receipt = receipts.getReceipt(db, { opId: 'outop1:bbb' });
  assert.equal(receipt.serverRev, null, 'no revision is invented to fill the gap');
  assert.equal(receipts.hasReceiptForRev(db, { serverRev: 0, orgId: ORG_ID }), false);
  assert.deepEqual([...receipts.receiptedRevs(db, { serverRevs: [0, 1, 2], orgId: ORG_ID })], []);
  db.close();
});

test('the echo probe is org-scoped: another org receipt never suppresses this org row', async () => {
  const db = freshDb();
  receipts.recordAck(db, { opId: 'outop1:ccc', serverRev: 4, orgId: 'some-other-org', now: RECV });
  assert.equal(receipts.hasReceiptForRev(db, { serverRev: 4, orgId: ORG_ID }), false);

  const summary = await pullObservations(db, pullOptions(
    fakePull([cloudRow({ server_rev: 4, sync_id: 'cloud-z' })]).call,
  ));
  assert.equal(summary.echoesSkipped, 0, 'a foreign org receipt is not this org echo');
  assert.equal(summary.applied, 1);
  db.close();
});

test('an unenrolled device gets an explicit org key rather than a NULL one', () => {
  const db = freshDb();
  receipts.recordAck(db, { opId: 'outop1:ddd', serverRev: 2, now: RECV });
  assert.equal(receipts.getReceipt(db, { opId: 'outop1:ddd' }).orgKey, receipts.UNSCOPED_ORG_KEY);
  assert.equal(receipts.orgKeyFor(''), receipts.UNSCOPED_ORG_KEY);
  assert.equal(receipts.orgKeyFor(ORG_ID), ORG_ID);
  db.close();
});

test('recordAcks refuses a malformed batch BEFORE it opens a transaction', () => {
  const db = freshDb();
  assert.throws(() => receipts.recordAcks(db, { receipts: [{ opId: '' }], now: RECV }),
    (error) => error.code === receipts.CODES.INPUT_INVALID);
  assert.throws(() => receipts.recordAcks(db, { receipts: [], now: '' }),
    (error) => error.code === receipts.CODES.INPUT_INVALID);
  assert.equal(db.isTransaction, false, 'a refused batch leaves no transaction open');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_local_receipts').get().n, 0);
  db.close();
});

// ===========================================================================
// I. Mapping and module hygiene
// ===========================================================================

test('buildLocalDraft never passes a receiver-owned field the write model rejects', () => {
  const built = buildLocalDraft(
    {
      isObject: true,
      serverRev: 1,
      syncId: 'x',
      dedupKey: DEDUP_A,
      subjectType: 'platform_account',
      subjectRef: 'acct:instagram:12345',
      metricKey: 'followers',
      capturedAt: '2026-08-03T12:00:00Z',
      collectorKind: 'dom_scrape',
      qualityKind: 'exact',
      sourceRowRef: 'scrape:profile',
      value: 100,
    },
    { subjectId: 'acct-local-1', platformKey: 'instagram_2' },
  );
  assert.equal(built.ok, true);
  for (const reserved of ['received_at', 'capture_seq', 'superseded_by', 'supersedes_tombstone', 'created_at']) {
    assert.ok(!(reserved in built.draft), `${reserved} is receiver-owned and must never be asserted by a draft`);
  }
  // `buildLocalDraft` is pure — no database, nothing to close.
});

test('pull-transport performs no network I/O and mutates no outbox table', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'sync', 'pull-transport.js'), 'utf8',
  );
  for (const forbidden of ['node:http', 'node:https', "require('http'", "require('https'", "require('net'", 'fetch(', 'XMLHttpRequest']) {
    assert.ok(!source.includes(forbidden), `pull-transport must not reference ${forbidden}`);
  }
  const statements = source.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  assert.ok(!/INSERT\s+INTO\s+sync_outbox/i.test(statements), 'the pull never enqueues');
  assert.ok(!/UPDATE\s+sync_outbox/i.test(statements), 'the pull never transitions a delivery state');
  assert.ok(!/INSERT\s+INTO\s+observations/i.test(statements),
    'every observation write goes through applyCloudObservation, the one cloud-apply seam');
  assert.ok(!/UPDATE\s+observations/i.test(statements));
});

// ===========================================================================
// J. Round-2 review regressions (terra cumulative, a9f71bdb..094ee3b5)
// ===========================================================================

test('R2-F1: a FOREIGN-ORG row is quarantined and never advances this org cursor', async () => {
  const db = freshDb();
  // Two org-a rows are waiting at revisions 2 and 3. The page also carries a
  // row of org-b at revision 100 — which RLS and live-callers' own
  // `org_id=eq.` filter should make impossible, so this is defense in depth.
  const summary = await pullObservations(db, pullOptions(fakePull([[
    cloudRow({ server_rev: 2, sync_id: 'mine-1' }),
    cloudRow({ server_rev: 100, sync_id: 'theirs-1', org_id: 'org-somebody-else', dedup_key: 'obs1:CELL-Z' }),
  ]]).call));

  assert.equal(summary.applied, 1, 'only the in-org row was applied');
  assert.equal(summary.quarantined, 1);
  assert.equal(
    readCursor(db, { orgId: ORG_ID }), 2,
    'THE FINDING: revision 100 belongs to another org revision stream and must not carry this cursor — '
    + 'advancing to 100 would permanently skip every unapplied org row between 2 and 100',
  );

  const rows = observations(db);
  assert.equal(rows.length, 1, 'and the foreign row was never written into this device store');
  assert.equal(rows[0].id, 'mine-1');

  const [entry] = listQuarantine(db, { orgId: ORG_ID });
  assert.equal(entry.reasonCode, QUARANTINE_REASONS.ORG_MISMATCH);
  assert.equal(entry.serverRev, 100, 'the ledger still records where the foreign row claimed to sit');
  assert.match(entry.reasonDetail, /org-somebody-else/);
  db.close();
});

test('R2-F1: an unprovable org is refused too, and the repeating ledger stays bounded', () => {
  const db = freshDb();
  const foreign = cloudRow({ server_rev: 100, sync_id: 'theirs-1', org_id: 'org-somebody-else' });

  // A row with NO org_id at all, and a caller that named no org, are equally
  // unprovable — fail-closed in both directions.
  for (const rows of [[cloudRow({ server_rev: 7, sync_id: 'n-1', org_id: null })], [foreign]]) {
    const s = applyPullBatch(db, { rows, orgId: ORG_ID, now: RECV, resolveSubject });
    assert.equal(s.quarantined, 1);
    assert.equal(s.applied, 0);
  }
  const unscoped = applyPullBatch(db, { rows: [cloudRow({ server_rev: 8, sync_id: 'u-1' })], now: RECV, resolveSubject });
  assert.equal(unscoped.quarantined, 1, 'a caller that named no org can prove nothing in-org');
  assert.equal(unscoped.newCursor, 0, 'and moves no cursor');

  // THE COST OF NOT ADVANCING, bounded: the same foreign page returns every
  // cycle, so the ledger deduplicates while the summary still counts each pass.
  const before = listQuarantine(db, { orgId: ORG_ID }).length;
  for (let cycle = 0; cycle < 5; cycle += 1) {
    const s = applyPullBatch(db, { rows: [foreign], orgId: ORG_ID, now: RECV, resolveSubject });
    assert.equal(s.quarantined, 1, 'every occurrence is counted for the caller');
  }
  assert.equal(
    listQuarantine(db, { orgId: ORG_ID }).length, before,
    'but a repeating refusal leaves ONE row of evidence, not one per cycle',
  );
  db.close();
});

test('R2-F2: a row with no client UUID is quarantined, never applied under a minted one', async () => {
  const db = freshDb();
  const summary = await pullObservations(db, pullOptions(fakePull([[
    cloudRow({ server_rev: 4, sync_id: null }),
    cloudRow({ server_rev: 5, sync_id: '', dedup_key: 'obs1:CELL-B', subject_ref: 'acct:instagram:99' }),
    cloudRow({ server_rev: 6, sync_id: 'good-1', dedup_key: 'obs1:CELL-C', subject_ref: 'acct:instagram:77' }),
  ]]).call));

  assert.equal(summary.quarantined, 2, 'null and empty are both "nothing to adopt"');
  assert.equal(summary.applied, 1);

  const rows = observations(db);
  assert.equal(rows.length, 1, 'THE FINDING: no row was inserted under a freshly minted local UUID');
  assert.equal(rows[0].id, 'good-1', 'the only row present carries the CLOUD uuid it adopted');

  const codes = listQuarantine(db, { orgId: ORG_ID }).map((row) => row.reasonCode);
  assert.deepEqual(codes, [QUARANTINE_REASONS.SYNC_ID_MISSING, QUARANTINE_REASONS.SYNC_ID_MISSING]);
  assert.equal(
    readCursor(db, { orgId: ORG_ID }), 6,
    'their revisions ARE in this org stream, so the cursor still advances past them like any poison row',
  );
  db.close();
});

test('R2-F5: a row with a throwing accessor is quarantined, not thrown, and the page continues', async () => {
  const db = freshDb();
  const hostile = cloudRow({ server_rev: 9, sync_id: 'hostile-1' });
  Object.defineProperty(hostile, 'dedup_key', {
    get() { throw new Error('hostile accessor'); },
    enumerable: true,
  });

  const summary = await pullObservations(db, pullOptions(fakePull([[
    hostile,
    cloudRow({ server_rev: 10, sync_id: 'good-1', dedup_key: 'obs1:CELL-B', subject_ref: 'acct:instagram:99' }),
  ]]).call));

  assert.equal(summary.quarantined, 1, 'THE FINDING: it degrades to a quarantine entry instead of a raw throw');
  assert.equal(summary.applied, 1, 'and its neighbour still applied — one hostile row does not take the page down');
  assert.equal(
    readCursor(db, { orgId: ORG_ID }), 10,
    'the cursor advanced past it, so the same page cannot wedge every retry',
  );

  const [entry] = listQuarantine(db, { orgId: ORG_ID });
  assert.equal(entry.reasonCode, QUARANTINE_REASONS.ROW_UNREADABLE);
  assert.equal(entry.serverRev, 9,
    'server_rev and org_id are read in their OWN guards, so an unreadable row is still attributable');
  assert.match(entry.reasonDetail, /hostile accessor/);
  db.close();
});

test('R3-F1: a thrown value whose OWN message getter throws is still quarantined, never re-raised', () => {
  // OS-P3 round-3 finding F3-1. The quarantine path used to read `error.message`
  // (and, failing that, `String(error)`) off the CAUGHT value with no guard. A
  // row whose accessor throws a HOSTILE value — one whose own `.message` getter
  // raises, on a null prototype so `String()` raises too — therefore raised a
  // SECOND time while being quarantined. That second raise escaped
  // `_snapshotRow`, escaped `_snapshotRows`' own (equally unguarded) catch, and
  // came out of `applyPullBatch` raw: nothing recorded, cursor unmoved, and the
  // very same page offered again forever. It is the wedge quarantine exists to
  // prevent, reached through quarantine's own error-reporting.
  //
  // A caught value must never be able to throw again during its own refusal.
  const db = freshDb();
  const hostile = { server_rev: 1, org_id: ORG_ID };
  Object.defineProperty(hostile, 'sync_id', {
    get() {
      throw Object.create(null, { message: { get() { throw new Error('escape'); } } });
    },
    enumerable: true,
  });

  const summary = applyPullBatch(db, { rows: [hostile], orgId: ORG_ID, now: RECV, resolveSubject });

  assert.equal(summary.quarantined, 1, 'THE FINDING: it degrades to a quarantine entry instead of a raw throw');
  assert.equal(summary.applied, 0);
  assert.equal(
    summary.newCursor, 1,
    'its attribution fields read cleanly in their own guards, so it is an ordinary poison row and the cursor advances past it',
  );
  assert.equal(readCursor(db, { orgId: ORG_ID }), 1);

  const [entry] = listQuarantine(db, { orgId: ORG_ID });
  assert.equal(entry.reasonCode, QUARANTINE_REASONS.ROW_UNREADABLE);
  assert.equal(entry.serverRev, 1);
  assert.match(
    entry.reasonDetail, /unprintable thrown value/,
    'the refusal still explains itself — with a fixed literal, because the value itself could not be printed',
  );
  db.close();
});

test('R2-F5: a hostile row whose ATTRIBUTION fields also throw holds the cursor rather than skipping', () => {
  const db = freshDb();
  const opaque = cloudRow({ sync_id: 'opaque-1' });
  Object.defineProperty(opaque, 'server_rev', { get() { throw new Error('no rev for you'); }, enumerable: true });

  const summary = applyPullBatch(db, { rows: [opaque], orgId: ORG_ID, now: RECV, resolveSubject });
  assert.equal(summary.quarantined, 1);
  assert.equal(summary.applied, 0);
  assert.equal(
    summary.newCursor, 0,
    'with no readable revision there is nothing to advance TO — holding is the only choice that cannot skip',
  );
  assert.equal(listQuarantine(db, { orgId: ORG_ID })[0].reasonCode, QUARANTINE_REASONS.REV_INVALID);
  db.close();
});

test('R2-F5: a hostile INDEX on the page degrades to a quarantined row, not a raw throw', () => {
  const db = freshDb();
  applyPullBatch(db, { rows: [cloudRow({ server_rev: 3, sync_id: 'a-1' })], orgId: ORG_ID, now: RECV, resolveSubject });

  // The element ACCESS itself raises — `Array.from`'s index read was the other
  // door out of the snapshot, alongside the property reads.
  const rows = [
    null,
    cloudRow({ server_rev: 4, sync_id: 'b-1', dedup_key: 'obs1:CELL-B', subject_ref: 'acct:instagram:99' }),
  ];
  Object.defineProperty(rows, '0', {
    get() { throw new Error('hostile index'); },
    configurable: true,
    enumerable: true,
  });

  const summary = applyPullBatch(db, { rows, orgId: ORG_ID, now: RECV, resolveSubject });
  assert.equal(summary.quarantined, 1, 'the unreadable element became an ordinary quarantine candidate');
  assert.equal(summary.applied, 1, 'and its readable neighbour still applied');
  assert.equal(readCursor(db, { orgId: ORG_ID }), 4, 'the page made forward progress');
  db.close();
});

test('R2-F4 (pull side): a row that only INHERITS its fields states nothing and is refused', () => {
  const db = freshDb();
  const inherited = Object.create(cloudRow({ server_rev: 12, sync_id: 'inherited-1' }));
  assert.deepEqual(Object.keys(inherited), [], 'the fixture really carries no own properties');

  const summary = applyPullBatch(db, { rows: [inherited], orgId: ORG_ID, now: RECV, resolveSubject });
  assert.equal(summary.applied, 0);
  assert.equal(summary.quarantined, 1);
  assert.equal(
    listQuarantine(db, { orgId: ORG_ID })[0].reasonCode, QUARANTINE_REASONS.REV_INVALID,
    'it has no OWN server_rev either, and the revision gate is the first one it fails — '
    + 'both that gate and the org gate are fail-closed, so either answer refuses it',
  );
  assert.equal(readCursor(db, { orgId: ORG_ID }), 0, 'and neither gate lets an unprovable row move the cursor');
  assert.equal(observations(db).length, 0);

  // With an OWN revision but a merely-inherited org, the ORG gate is what
  // catches it — the two gates are independent.
  const ownRev = Object.create(cloudRow({ sync_id: 'inherited-2' }));
  Object.defineProperty(ownRev, 'server_rev', { value: 13, enumerable: true });
  const second = applyPullBatch(db, { rows: [ownRev], orgId: ORG_ID, now: RECV, resolveSubject });
  assert.equal(second.quarantined, 1);
  assert.equal(second.newCursor, 0, 'an unprovable org still moves nothing');
  assert.ok(
    listQuarantine(db, { orgId: ORG_ID }).some((row) => row.reasonCode === QUARANTINE_REASONS.ORG_MISMATCH),
    'with no OWN org_id it cannot be proven in-org, which is the fail-closed answer',
  );
  db.close();
});
