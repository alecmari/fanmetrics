'use strict';

// ---------------------------------------------------------------------------
// Stage 2.11 — transactional sync outbox with visible dead letters.
// `docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md` section 4's FULL required
// test matrix (12 numbered cases), authored by a dedicated test worker.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { acceptObservation, applyCloudObservation } = require('../electron/v2/write-models/observations');
const outbox = require('../electron/v2/sync/outbox');
const neverPublish = require('../electron/v2/sync/never-publish');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-outbox-'));
let dbCounter = 0;

function newDbPath() {
  dbCounter += 1;
  return path.join(TEST_BASE, `outbox-${dbCounter}.sqlite`);
}

function freshDb() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  runMigrations(db);
  return db;
}

const RECV = '2026-08-03T12:00:00Z';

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

// FU-SY-6 verification round: `enqueueOperation` now ENFORCES contract rule 1
// ("one transaction" — it runs inside the caller's open transaction and never
// opens one of its own). Production's only caller, observations.js, has always
// satisfied it; several cases below drove the function bare, which is a call
// production never makes. This helper supplies the missing transaction and is a
// pure passthrough when one is already open, so no case's assertions change.
function enqueueInTxn(db, input) {
  if (db.isTransaction) return outbox.enqueueOperation(db, input);
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = outbox.enqueueOperation(db, input);
    db.exec('COMMIT');
    return res;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* the original error is the report */ }
    throw err;
  }
}

function outboxRows(db) {
  return db.prepare('SELECT * FROM sync_outbox ORDER BY seq ASC').all();
}

// ---------------------------------------------------------------------------

test('[1] enqueue and mutation commit atomically — a forced failure mid-transaction leaves neither', () => {
  const db = freshDb();
  const realPrepare = db.prepare.bind(db);
  let shouldFail = false;
  db.prepare = (sql) => {
    if (shouldFail && /INSERT OR IGNORE INTO sync_outbox/.test(sql)) {
      throw new Error('SQLITE_BUSY: simulated failure inside the enqueue statement');
    }
    return realPrepare(sql);
  };

  shouldFail = true;
  assert.throws(() => accept(db), /E_OBS_WRITE_CONTENTION|simulated failure/);
  db.prepare = realPrepare;

  // Neither the observation row nor an outbox row exists — the transaction
  // rolled back both together.
  const obsCount = db.prepare('SELECT COUNT(*) AS n FROM observations').get().n;
  const outboxCount = db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n;
  assert.equal(obsCount, 0);
  assert.equal(outboxCount, 0);

  // A subsequent, non-failing accept succeeds normally and enqueues.
  const result = accept(db);
  assert.equal(result.written, 1);
  assert.equal(outboxRows(db).length, 1);
});

test('[1b] supersede-branch enqueue and mutation commit atomically — a forced failure mid-transaction leaves neither the new row nor the outbox row, and the original live row is untouched', () => {
  const db = freshDb();

  // Pre-seed a LIVE row so the next accept() takes the cmp>0 supersede path
  // (_supersede: insert subordinate → repoint → clear, then outbox enqueues).
  const live = accept(db, { quality_kind: 'proxy', captured_at: '2026-08-03T12:00:00Z' });
  assert.equal(outboxRows(db).length, 1);

  const realPrepare = db.prepare.bind(db);
  let shouldFail = false;
  db.prepare = (sql) => {
    if (shouldFail && /INSERT OR IGNORE INTO sync_outbox/.test(sql)) {
      throw new Error('SQLITE_BUSY: simulated failure inside the enqueue statement');
    }
    return realPrepare(sql);
  };

  shouldFail = true;
  assert.throws(
    () => accept(db, { quality_kind: 'exact', captured_at: '2026-08-03T13:00:00Z' }),
    /E_OBS_WRITE_CONTENTION|simulated failure/,
  );
  db.prepare = realPrepare;

  // Neither the superseding observation row nor any new outbox row
  // persisted — the whole supersession rolled back together.
  const obsRows = db.prepare('SELECT * FROM observations').all();
  assert.equal(obsRows.length, 1, 'the failed supersede must not leave a second observation row behind');
  assert.equal(obsRows[0].id, live.observation_id);
  assert.equal(obsRows[0].superseded_by, null, 'the original live row must be untouched — still live');

  assert.equal(outboxRows(db).length, 1, 'no new outbox row from the failed supersede attempt');
  assert.equal(outboxRows(db)[0].row_id, live.observation_id);

  // A subsequent, non-failing accept succeeds normally and supersedes.
  const result = accept(db, { quality_kind: 'exact', captured_at: '2026-08-03T14:00:00Z' });
  assert.equal(result.written, 1);
  assert.equal(result.disposition, 'superseded');
  const rowsAfter = db.prepare('SELECT * FROM observations').all();
  assert.equal(rowsAfter.length, 2);
});

test('[6] an empty outbox drains cleanly as a no-op', () => {
  const db = freshDb();
  const batch = outbox.reserveBatch(db, { now: RECV });
  assert.equal(batch.rows.length, 0);
  const result = outbox.recordBatchResults(db, { batchToken: batch.batchToken, results: [], now: RECV });
  assert.deepEqual(result, { acked: 0, retried: 0, deadLettered: 0, watermark: 0 });
  assert.equal(outbox.getWatermark(db), 0);
});

test('[8] a never-publish table is refused, fail-closed, including a table absent from the permit list entirely', () => {
  assert.throws(
    () => neverPublish.assertPublishable('accounts'),
    (err) => err.code === 'E_OUTBOX_NEVER_PUBLISH_TABLE',
  );
  assert.throws(
    () => neverPublish.assertPublishable('some_table_nobody_enumerated'),
    (err) => err.code === 'E_OUTBOX_TABLE_NOT_PERMITTED',
  );
  assert.equal(neverPublish.isPublishable('observations'), true);
  assert.equal(neverPublish.isPublishable('accounts'), false);
  assert.equal(neverPublish.isPublishable('some_table_nobody_enumerated'), false);

  const db = freshDb();
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'accounts',
      rowId: 'x',
      opKind: 'insert',
      payload: { a: 1 },
      identityParts: ['t', 'x'],
      now: RECV,
    }),
    (err) => err.code === 'E_OUTBOX_NEVER_PUBLISH_TABLE',
  );
});

test('[9] a cloud-origin row does not enqueue', () => {
  const db = freshDb();
  // STAGE 2.11 round-2 ruling A2: the cloud-apply seam is now a DISTINCT
  // exported entry point, not a caller-supplied `origin` option on the
  // public `acceptObservation` path.
  const result = applyCloudObservation(draft(), { db, receivedAt: RECV });
  assert.equal(result.written, 1);
  // The local mutation happened...
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 1);
  // ...but nothing was enqueued.
  assert.equal(outboxRows(db).length, 0);
});

test('[A2] an ordinary caller cannot opt itself out of publication via acceptObservation — origin is not an accepted option', () => {
  const db = freshDb();
  // Reproduces the original defect: a purely local draft with
  // options.origin: 'cloud' used to write one observation row and enqueue
  // ZERO outbox rows — an ordinary caller suppressing its own publication.
  assert.throws(
    () => acceptObservation(draft(), { db, receivedAt: RECV, origin: 'cloud' }),
    (err) => err.code === 'E_OBS_ORIGIN_NOT_SUPPORTED',
    'acceptObservation must refuse an options.origin argument outright',
  );
  // Nothing was written — the guard fires before any mutation.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);
  assert.equal(outboxRows(db).length, 0);

  // The same refusal holds for origin: 'local' too — the option is not
  // accepted at all, regardless of the value asserted.
  assert.throws(
    () => acceptObservation(draft(), { db, receivedAt: RECV, origin: 'local' }),
    (err) => err.code === 'E_OBS_ORIGIN_NOT_SUPPORTED',
  );

  // The ordinary path (no origin option) still works and still publishes.
  const result = accept(db);
  assert.equal(result.written, 1);
  assert.equal(outboxRows(db).length, 1);
});

test('[10] parent-before-child ordering holds under interleaving (supersession)', () => {
  const db = freshDb();
  accept(db, { quality_kind: 'proxy', captured_at: '2026-08-03T12:00:00Z' });
  const second = accept(db, { quality_kind: 'exact', captured_at: '2026-08-03T13:00:00Z' });
  assert.equal(second.branch, 4); // strictly higher quality supersedes

  const rows = outboxRows(db);
  assert.equal(rows.length, 3); // insert(A), insert(B), update(A.superseded_by=B)
  const insertB = rows.find((r) => r.op_kind === 'insert' && r.row_id === second.observation_id);
  const updateA = rows.find((r) => r.op_kind === 'update_superseded_by');
  assert.ok(insertB, 'insert of the new live row must be enqueued');
  assert.ok(updateA, 'update of the superseded row must be enqueued');
  // The parent (insert of the new row) must have a LOWER seq than the child
  // (the update that references it) — never drained before its parent.
  assert.ok(insertB.seq < updateA.seq, 'parent insert must precede dependent child update in seq order');
  assert.equal(updateA.parent_operation_id, insertB.operation_id);
});

test('[11] duplicate acknowledgement is idempotent', () => {
  const db = freshDb();
  accept(db);
  const batch = outbox.reserveBatch(db, { now: RECV });
  assert.equal(batch.rows.length, 1);
  const operationId = batch.rows[0].operation_id;

  const first = outbox.recordBatchResults(db, { batchToken: batch.batchToken, results: [{ operationId, ok: true }], now: RECV });
  assert.equal(first.acked, 1);
  const row1 = db.prepare('SELECT attempt_count, acked_at FROM sync_outbox WHERE operation_id = ?').get(operationId);

  // Recording the SAME acknowledgement again is harmless and does not
  // double-advance attempt_count or the acked timestamp. It needs no valid
  // token match either — the row is already terminal (rule 7 / R3 exemption).
  const second = outbox.recordBatchResults(db, { batchToken: batch.batchToken, results: [{ operationId, ok: true }], now: '2026-08-03T13:00:00Z' });
  assert.equal(second.acked, 0);
  const row2 = db.prepare('SELECT attempt_count, acked_at FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(row2.attempt_count, row1.attempt_count);
  assert.equal(row2.acked_at, row1.acked_at);
});

test('[12] the watermark does not advance when the commit was not observed', () => {
  const db = freshDb();
  accept(db, { captured_at: '2026-08-03T12:00:00Z' });
  accept(db, { dedup_key: 'obs1:CELL-B', captured_at: '2026-08-03T12:00:00Z' });
  const batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(batch.rows.length, 2);

  // Only the FIRST operation's result is ever recorded — the process is
  // imagined to have crashed before the second's outcome was observed.
  const first = batch.rows[0];
  outbox.recordBatchResults(db, { batchToken: batch.batchToken, results: [{ operationId: first.operation_id, ok: true }], now: RECV });

  // The watermark must stop at the first row and NOT jump ahead of the
  // still-in-flight second row, even though the first row is terminal.
  assert.equal(outbox.getWatermark(db), first.seq);
});

test('[3] retry bound is honoured exactly — the boundary attempt is tested, not just "many"', () => {
  const db = freshDb();
  accept(db);
  let batch = outbox.reserveBatch(db, { now: RECV });
  const operationId = batch.rows[0].operation_id;

  // Fail MAX_RETRY_ATTEMPTS - 1 times: still pending/retryable each time.
  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS - 1; i += 1) {
    const result = outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId, ok: false, error: `attempt ${i}` }],
      now: RECV,
    });
    assert.equal(result.deadLettered, 0, `attempt ${i} must not dead-letter yet`);
    assert.equal(result.retried, 1);
    const row = db.prepare('SELECT status, attempt_count FROM sync_outbox WHERE operation_id = ?').get(operationId);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempt_count, i + 1);
    batch = outbox.reserveBatch(db, { now: RECV }); // re-reserve for the next attempt
  }

  // The Nth (== MAX_RETRY_ATTEMPTS) failure is the boundary: it dead-letters.
  const boundary = outbox.recordBatchResults(db, {
    batchToken: batch.batchToken,
    results: [{ operationId, ok: false, error: 'final failure' }],
    now: RECV,
  });
  assert.equal(boundary.deadLettered, 1);
  const row = db.prepare('SELECT status, attempt_count FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(row.status, 'dead_letter');
  assert.equal(row.attempt_count, outbox.MAX_RETRY_ATTEMPTS);
});

test('[4] an exhausted operation lands in the dead-letter state, is still queryable, and is never deleted', () => {
  const db = freshDb();
  accept(db);
  let batch = outbox.reserveBatch(db, { now: RECV });
  const operationId = batch.rows[0].operation_id;

  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS; i += 1) {
    outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId, ok: false, error: `fail ${i}` }],
      now: RECV,
    });
    if (i < outbox.MAX_RETRY_ATTEMPTS - 1) batch = outbox.reserveBatch(db, { now: RECV });
  }

  const row = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(row.status, 'dead_letter');
  assert.ok(row.dead_lettered_at);
  assert.equal(row.last_error, `fail ${outbox.MAX_RETRY_ATTEMPTS - 1}`);

  const dead = outbox.listDeadLetters(db);
  assert.equal(dead.length, 1);
  assert.equal(dead[0].operationId, operationId);

  // Still present after a fresh COUNT — never deleted.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);
});

test('[unit] listDeadLetters exposes the required fields (companion to the IPC-level [5] test below)', () => {
  const db = freshDb();
  accept(db);
  let batch = outbox.reserveBatch(db, { now: RECV });
  const operationId = batch.rows[0].operation_id;
  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS; i += 1) {
    outbox.recordBatchResults(db, { batchToken: batch.batchToken, results: [{ operationId, ok: false, error: `f${i}` }], now: RECV });
    if (i < outbox.MAX_RETRY_ATTEMPTS - 1) batch = outbox.reserveBatch(db, { now: RECV });
  }

  const [row] = outbox.listDeadLetters(db);
  for (const field of ['operationId', 'tableName', 'attemptCount', 'lastError', 'firstAttemptAt', 'lastAttemptAt']) {
    assert.ok(Object.prototype.hasOwnProperty.call(row, field), `dead-letter row must expose ${field}`);
  }
  assert.equal(row.tableName, 'observations');
  assert.equal(row.attemptCount, outbox.MAX_RETRY_ATTEMPTS);
});

test('[7] an oversized payload is refused with a typed error rather than truncated', () => {
  const db = freshDb();
  const hugePayload = { blob: 'x'.repeat(outbox.MAX_PAYLOAD_BYTES + 10) };
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'observations',
      rowId: 'row-1',
      opKind: 'insert',
      payload: hugePayload,
      identityParts: ['observations', 'insert', 'obs1:X', '1'],
      now: RECV,
    }),
    (err) => err.code === 'E_OUTBOX_PAYLOAD_TOO_LARGE',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 0);
});

test('[2] restart mid-drain loses nothing and duplicates nothing', () => {
  const db = freshDb();
  accept(db, { captured_at: '2026-08-03T12:00:00Z' });
  accept(db, { dedup_key: 'obs1:CELL-B', captured_at: '2026-08-03T12:00:00Z' });

  const batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(batch.rows.length, 2);
  // Both rows are now in_flight — simulate the process dying before ANY
  // delivery result is recorded.
  const inFlightBefore = db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'in_flight'").get().n;
  assert.equal(inFlightBefore, 2);

  // "Restart": recovery resets in_flight rows to pending so they can be
  // redelivered — nothing is lost, and nothing has been marked delivered.
  const recovery = outbox.recoverInFlight(db, { now: '2026-08-03T13:00:00Z' });
  assert.equal(recovery.recovered, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'pending'").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'in_flight'").get().n, 0);
  assert.equal(outbox.getWatermark(db), 0);

  // A fresh drain now redelivers exactly the same two operations — no
  // duplicate rows were minted by the crash/recovery cycle.
  const redrain = outbox.reserveBatch(db, { now: '2026-08-03T14:00:00Z', limit: 10 });
  assert.equal(redrain.rows.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 2);

  const results = redrain.rows.map((row) => ({ operationId: row.operation_id, ok: true }));
  const done = outbox.recordBatchResults(db, { batchToken: redrain.batchToken, results, now: '2026-08-03T15:00:00Z' });
  assert.equal(done.acked, 2);
  assert.equal(outbox.getWatermark(db), redrain.rows[1].seq);
});

test('re-enqueuing the same logical mutation after a simulated crash is idempotent (stable operation identity)', () => {
  const db = freshDb();
  const identityParts = ['observations', 'insert', 'obs1:STABLE', '1'];
  const first = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'row-stable',
    opKind: 'insert',
    payload: { id: 'row-stable', dedup_key: 'obs1:STABLE' },
    identityParts,
    now: RECV,
  });
  assert.equal(first.enqueued, true);

  // The caller retries after presuming the first attempt may not have
  // committed (crash-recovery replay) — same content, same identity parts.
  const second = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'row-stable',
    opKind: 'insert',
    payload: { id: 'row-stable', dedup_key: 'obs1:STABLE' },
    identityParts,
    now: RECV,
  });
  assert.equal(second.operationId, first.operationId);
  assert.equal(second.enqueued, false); // absorbed, not duplicated

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);
});

test('subordinate insert (lower/equal quality) enqueues a single insert op, no parent update', () => {
  const db = freshDb();
  accept(db, { quality_kind: 'exact', captured_at: '2026-08-03T12:00:00Z' });
  const subordinate = accept(db, { quality_kind: 'proxy', captured_at: '2026-08-03T13:00:00Z' });
  assert.equal(subordinate.branch, 5);

  const rows = outboxRows(db);
  assert.equal(rows.length, 2); // insert(live) + insert(subordinate); no update op
  assert.equal(rows.filter((r) => r.op_kind === 'update_superseded_by').length, 0);
  const subordinateOp = rows.find((r) => r.row_id === subordinate.observation_id);
  assert.ok(subordinateOp);
  const payload = JSON.parse(subordinateOp.payload_json);
  assert.equal(payload.superseded_by, subordinate.live_observation_id);
});

test('an identical replay (branch 3) enqueues nothing', () => {
  const db = freshDb();
  accept(db);
  assert.equal(outboxRows(db).length, 1);
  const replay = accept(db); // same draft, same provenance
  assert.equal(replay.written, 0);
  assert.equal(outboxRows(db).length, 1); // unchanged
});

// ---------------------------------------------------------------------------
// [5] the dead-letter IPC surface enumerates it with the required fields.
//
// Every OTHER test in this file drives `outbox.js` / `never-publish.js`
// directly against a bare `DatabaseSync`. This one instead drives the ACTUAL
// registered `ipcMain.handle(CHANNELS.V2.OUTBOX_DEAD_LETTERS, ...)` handler
// from `electron/ipc-handlers.js` — asserting only that `listDeadLetters`
// returns the right shape (as the earlier "[unit] listDeadLetters" test
// does) would be a tautology against rule 6 ("a renderer surface can
// enumerate them"): the IPC wiring itself — contract channel string, preload
// mirror, and the handler function `ipcMain.handle` actually registered —
// is exactly the thing left unexercised by testing the module function
// alone.
//
// `electron` and `electron-log` are stubbed via the same `require.cache`
// substitution technique `tests/health-ipc.test.js` uses, so
// `electron/ipc-handlers.js` loads and registers its real handler functions
// against a mock `ipcMain` outside an actual Electron process. This block
// runs in its own child process — Node's test runner isolates each matched
// file by default — so replacing the module-scoped DB singleton
// (`electron/v2/db/connection.js`) here cannot collide with the bare
// `DatabaseSync` handles `freshDb()` opens elsewhere in this same file.
// ---------------------------------------------------------------------------

function stubRequireCache(specifier, exportsValue) {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue };
}

const IPC_TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-outbox-ipc-'));

stubRequireCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const _ipcRegisteredHandlers = new Map();
const _mockIpcMain = {
  handle: (channel, fn) => _ipcRegisteredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};
stubRequireCache('electron', {
  ipcMain: _mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => IPC_TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    invoke: () => Promise.resolve(),
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  },
});

// FU-SY-6: v2:outbox:deadLetters is gated behind the in-app sync master switch
// (it loads and executes electron/v2/sync/outbox.js). This block drives that
// channel's LIVE behaviour, so it enables the switch; the disabled envelope is
// pinned in tests/fu-sy-6-sync-off-state.test.js.
const _realStore = require('../electron/store');
stubRequireCache('../electron/store', {
  ..._realStore,
  loadSettings: () => ({ inappSyncEnabled: true }),
});

const { bootstrap: _ipcBootstrap } = require('../electron/v2/db/index');
const _ipcDb = _ipcBootstrap(path.join(IPC_TEST_BASE, 'ipc-outbox-test.sqlite'));
const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();

const _MOCK_IPC_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

// ---------------------------------------------------------------------------
// Round-2 director rulings (`s211-r2-rulings.md`) — R1 through R6. Each name
// pins its ruling number; each reproduces the ORIGINAL failure against this
// file's real module + a real temporary SQLite database and asserts the
// fixed behavior refuses it.
// ---------------------------------------------------------------------------

test('[R1] a late acknowledgement of a dead-lettered operation is ignored — dead_letter is terminal and absorbing', () => {
  const db = freshDb();
  accept(db);
  let batch = outbox.reserveBatch(db, { now: RECV });
  const operationId = batch.rows[0].operation_id;

  // Drive the operation to dead_letter via MAX_RETRY_ATTEMPTS failures.
  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS; i += 1) {
    outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId, ok: false, error: `r1-fail-${i}` }],
      now: RECV,
    });
    if (i < outbox.MAX_RETRY_ATTEMPTS - 1) batch = outbox.reserveBatch(db, { now: RECV });
  }
  const before = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(before.status, 'dead_letter');
  assert.equal(before.attempt_count, outbox.MAX_RETRY_ATTEMPTS);
  assert.equal(outbox.listDeadLetters(db).length, 1);

  // A late acknowledgement arrives (e.g. a stray/duplicate ack from a
  // transport that does not know the row was already dead-lettered).
  // batchToken is deliberately arbitrary/stale: the dead_letter guard must
  // win before any token check even runs.
  const result = outbox.recordBatchResults(db, {
    batchToken: 'some-unrelated-stale-token',
    results: [{ operationId, ok: true }],
    now: '2026-08-03T20:00:00Z',
  });
  assert.equal(result.acked, 0, 'a dead letter must never be counted as acked');

  const after = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(after.status, 'dead_letter', 'status must stay dead_letter, never flip to acked');
  assert.equal(after.attempt_count, outbox.MAX_RETRY_ATTEMPTS, 'attempt_count must not increment past the bound');
  assert.ok(after.dead_lettered_at, 'dead_lettered_at must remain set');
  assert.equal(after.acked_at, before.acked_at, 'acked_at must not be stamped');

  assert.equal(outbox.listDeadLetters(db).length, 1, 'listDeadLetters() must stay at 1, not drop to 0');
});

test('[R2] a child gated behind an unacked parent is not reservable, and cascades to dead_letter when the parent does', () => {
  const db = freshDb();
  db.exec('BEGIN IMMEDIATE');
  const parent = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'r2-parent-row',
    opKind: 'insert',
    payload: { id: 'r2-parent-row' },
    identityParts: ['r2', 'parent'],
    now: RECV,
  });
  const child = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'r2-child-row',
    opKind: 'update_superseded_by',
    payload: { id: 'r2-child-row', superseded_by: 'r2-parent-row' },
    identityParts: ['r2', 'child'],
    parentOperationId: parent.operationId,
    now: RECV,
  });
  db.exec('COMMIT');

  // R2(a): the child must NOT be reservable while the parent is pending, and
  // the gating must be OBSERVABLE — gatedByParent must report it rather than
  // the caller seeing an indistinguishable empty-ish batch.
  const gatedBatch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(gatedBatch.rows.length, 1, 'only the parent is reservable');
  assert.equal(gatedBatch.rows[0].operation_id, parent.operationId);
  assert.equal(gatedBatch.gatedByParent, 1, 'the child must be reported as gated by its unacked parent');
  // (rows.length === 1 and rows[0] === parent, asserted above, already fully
  // prove the child is absent from a length-1 array — no separate assertion
  // needed here.)

  // Drive the PARENT to dead_letter (never acked) via MAX_RETRY_ATTEMPTS
  // failures — reproduces the original scenario where the child was
  // reserved, acked, and the watermark advanced past a parent that never
  // published (referential corruption of the remote read model).
  let batch = gatedBatch;
  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS; i += 1) {
    outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId: parent.operationId, ok: false, error: `r2-fail-${i}` }],
      now: RECV,
    });
    if (i < outbox.MAX_RETRY_ATTEMPTS - 1) {
      batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
      // The child stays gated (parent still not acked, now pending-again
      // between retries) on every intermediate reservation too.
      assert.ok(!batch.rows.some((r) => r.operation_id === child.operationId));
    }
  }

  // R2(b): the child must cascade to dead_letter — never reserved, never
  // acked, and now itself visible on the dead-letter surface with a
  // last_error identifying the ancestor.
  const parentRow = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?').get(parent.operationId);
  const childRow = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?').get(child.operationId);
  assert.equal(parentRow.status, 'dead_letter');
  assert.equal(childRow.status, 'dead_letter', 'the child must cascade to dead_letter with its parent');
  assert.ok(
    childRow.last_error && childRow.last_error.includes(parent.operationId),
    'the cascaded child last_error must identify the ancestor operation id',
  );
  assert.equal(childRow.attempt_count, 0, 'a cascaded child was never actually attempted — no attempt is charged');

  const deadLetterIds = outbox.listDeadLetters(db).map((r) => r.operationId);
  assert.ok(deadLetterIds.includes(parent.operationId));
  assert.ok(deadLetterIds.includes(child.operationId), 'the cascaded child must surface on the dead-letter view');

  // Nothing is reservable anymore — the child never leaks through as pending.
  const finalBatch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(finalBatch.rows.length, 0);
});

test('[R3] recordBatchResults refuses a result for a row that was never reserved', () => {
  const db = freshDb();
  const enqueueResult = accept(db);
  const operationId = db.prepare('SELECT operation_id FROM sync_outbox LIMIT 1').get().operation_id;
  assert.ok(operationId);

  // No reserveBatch call happened. Reproduces the original defect: ok:true
  // immediately after enqueue used to yield status acked, attempt_count 1,
  // watermark 1 — with no reservation ever taken.
  assert.throws(
    () => outbox.recordBatchResults(db, {
      batchToken: 'never-reserved-token',
      results: [{ operationId, ok: true }],
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.BATCH_TOKEN_INVALID,
    'a result for an unreserved row must throw the typed BATCH_TOKEN_INVALID error',
  );

  // Omitting batchToken entirely is refused too.
  assert.throws(
    () => outbox.recordBatchResults(db, { results: [{ operationId, ok: true }], now: RECV }),
    (err) => err.code === outbox.CODES.BATCH_TOKEN_INVALID,
  );

  // Nothing transitioned: the row is still pending, untouched.
  const row = db.prepare('SELECT status, attempt_count FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(row.status, 'pending');
  assert.equal(row.attempt_count, 0);
  assert.equal(outbox.getWatermark(db), 0);
  assert.equal(enqueueResult.written, 1);
});

test('[R4] acceptObservation with manageTransaction:false and no active transaction fails closed before any mutation', () => {
  const db = freshDb();

  // No BEGIN has been issued — db.isTransaction is false. Reproduces the
  // original defect: SQLite would autocommit the supersession, then the
  // enqueue would throw, leaving a half-applied mutation with no
  // transaction left to roll back.
  assert.equal(db.isTransaction, false);
  assert.throws(
    () => acceptObservation(draft(), { db, receivedAt: RECV, manageTransaction: false }),
    (err) => err.code === 'E_OBS_TRANSACTION_REQUIRED',
  );

  // No partial state of any kind — the guard fired before any statement ran.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 0);

  // Sanity: the SAME call succeeds when the caller genuinely owns an open
  // transaction (manageTransaction:false is a legitimate mode, not disabled).
  db.exec('BEGIN IMMEDIATE');
  const result = acceptObservation(draft(), { db, receivedAt: RECV, manageTransaction: false });
  db.exec('COMMIT');
  assert.equal(result.written, 1);
});

test('[R5] two different payloads sharing identityParts collide loudly; an identical replay stays a silent no-op', () => {
  const db = freshDb();
  const identityParts = ['r5', 'shared-identity'];

  const first = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'r5-row-a',
    opKind: 'insert',
    payload: { id: 'r5-row-a', value: 1 },
    identityParts,
    now: RECV,
  });
  assert.equal(first.enqueued, true);

  // A DIFFERENT mutation (different rowId/payload) collides on the SAME
  // caller-supplied identityParts. Reproduces the original defect: this used
  // to return enqueued:false and be silently absorbed by INSERT OR IGNORE.
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'observations',
      rowId: 'r5-row-b',
      opKind: 'insert',
      payload: { id: 'r5-row-b', value: 2 },
      identityParts,
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.IDENTITY_COLLISION,
    'a colliding but content-different enqueue must throw the typed identity-collision error',
  );
  // The collision attempt left the original row untouched — still exactly one row.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);

  // An IDENTICAL replay of the FIRST mutation (crash-replay idempotency, rule
  // 3) must still return enqueued:false, unchanged — this is the legitimate
  // path and must not become an error.
  const replay = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'r5-row-a',
    opKind: 'insert',
    payload: { id: 'r5-row-a', value: 1 },
    identityParts,
    now: RECV,
  });
  assert.equal(replay.enqueued, false);
  assert.equal(replay.operationId, first.operationId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);
});

test('[R6] operation_id is unchanged across a crash between remote application and recordBatchResults (fake-transport)', () => {
  // R6 / checker finding F7: the restart test previously asserted only row
  // COUNTS after recovery, which recoverInFlight's UPDATE-only path can never
  // change. This test exercises the actual duplicate-APPLICATION window: a
  // fake transport applies the operation remotely, the process is imagined
  // to crash BEFORE recordBatchResults is ever called, recovery redelivers,
  // and the identity a downstream consumer would dedupe on must be stable.
  //
  // NOTE: at-most-once APPLICATION on the remote side is the cloud-ingestion
  // unit's obligation, not this one's — Stage 2.11 provides only a stable,
  // content-addressed operation identity for that later unit to dedupe on.
  const db = freshDb();
  accept(db);

  const batch1 = outbox.reserveBatch(db, { now: RECV });
  assert.equal(batch1.rows.length, 1);
  const operationIdBeforeCrash = batch1.rows[0].operation_id;

  // Fake transport: "applies" the operation remotely (no real network call —
  // this unit does no I/O) and then the process crashes before the delivery
  // result is ever recorded.
  const fakeTransportApply = (row) => ({ applied: true, operationId: row.operation_id });
  fakeTransportApply(batch1.rows[0]);
  // (no assertion on the fake transport's own return value here — `applied`
  // is a hardcoded literal on this local lambda and can never be false. The
  // property this test actually verifies is operation_id stability across
  // the crash, asserted below via `operationIdAfterRedelivery ===
  // operationIdBeforeCrash`, plus `recovery_count` as the observable sign
  // that recovery — not a fresh delivery — is what happened.)
  // (crash — recordBatchResults is never called for batch1)

  const recovery = outbox.recoverInFlight(db, { now: '2026-08-03T16:00:00Z' });
  assert.equal(recovery.recovered, 1);
  const recoveredRow = db.prepare('SELECT status, recovery_count FROM sync_outbox WHERE operation_id = ?').get(operationIdBeforeCrash);
  assert.equal(recoveredRow.status, 'pending');
  assert.equal(recoveredRow.recovery_count, 1, 'N2 additive observability: recovery_count increments, not attempt_count');

  const batch2 = outbox.reserveBatch(db, { now: '2026-08-03T17:00:00Z' });
  assert.equal(batch2.rows.length, 1);
  const operationIdAfterRedelivery = batch2.rows[0].operation_id;

  // The identity a downstream consumer dedupes on is UNCHANGED across the crash.
  assert.equal(operationIdAfterRedelivery, operationIdBeforeCrash);

  const done = outbox.recordBatchResults(db, {
    batchToken: batch2.batchToken,
    results: [{ operationId: operationIdAfterRedelivery, ok: true }],
    now: '2026-08-03T18:00:00Z',
  });
  assert.equal(done.acked, 1);
});

// ---------------------------------------------------------------------------
// Internal-polish round (Stage 2.11, five non-blocking verifier findings).
// P1 and P2 below pin behavior with a required mutation-kill proof — see the
// round's kickoff doc. Both are regression tests for signals that stayed
// green under a wrong implementation; they exist specifically to break if
// that wrong implementation ever comes back.
// ---------------------------------------------------------------------------

test('[P1] a pending row whose parent_operation_id names a row that does not exist is reported as gated, not invisible (defense in depth: row inserted directly, bypassing enqueueOperation)', () => {
  // STAGE 2.11 round-2 ruling A3: enqueueOperation now REFUSES to create this
  // row at all (see [A3] below) — no caller can reach this state through the
  // public API anymore. This test now inserts the orphan directly via raw
  // SQL, bypassing enqueueOperation entirely, to prove reserveBatch's own
  // gating/visibility logic is STILL correct defense-in-depth if a row in
  // this shape ever reaches the table by any other path.
  const db = freshDb();
  const orphanParentId = 'sha256:does-not-exist-in-sync-outbox';
  db.exec('BEGIN IMMEDIATE');
  db.prepare(`
    INSERT INTO sync_outbox
      (operation_id, table_name, row_id, op_kind, payload_json, parent_operation_id, status, created_at)
    VALUES (?, 'observations', 'p1-orphan-child-row', 'update_superseded_by', ?, ?, 'pending', ?)
  `).run('outop1:p1-orphan-direct', JSON.stringify({ id: 'p1-orphan-child-row', superseded_by: orphanParentId }), orphanParentId, RECV);
  db.exec('COMMIT');

  const batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });

  // The orphan must never be reservable...
  assert.equal(batch.rows.length, 0, 'a row with a missing parent must not be reservable');
  // ...and the blocked-vs-empty signal must say so. Before the fix this
  // reported 0 (INNER JOIN drops rows whose parent does not exist at all),
  // making a permanently-blocked queue indistinguishable from an empty one.
  assert.equal(
    batch.gatedByParent,
    1,
    'an orphan-parent row must be counted as gated, not silently dropped from the signal',
  );

  const pendingCount = db.prepare(
    "SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'pending'",
  ).get().n;
  assert.equal(pendingCount, 1, 'the orphan row itself is still there, pending, waiting forever');
});

test('[A3] enqueueOperation refuses a parentOperationId that names no existing operation, fail closed', () => {
  const db = freshDb();
  const orphanParentId = 'outop1:does-not-exist-in-sync-outbox';
  // Reproduces the original defect: enqueueing a pending operation whose
  // parentOperationId names an operation that does not exist used to be
  // silently accepted (rows 0, gatedByParent 1 on reserveBatch — visible but
  // permanently unreachable, with no repair path). It must now be rejected
  // AT ENQUEUE instead.
  db.exec('BEGIN IMMEDIATE');
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'observations',
      rowId: 'a3-orphan-child-row',
      opKind: 'update_superseded_by',
      payload: { id: 'a3-orphan-child-row', superseded_by: orphanParentId },
      identityParts: ['a3', 'orphan-child'],
      parentOperationId: orphanParentId,
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.PARENT_UNKNOWN,
    'an unknown parentOperationId must throw the typed E_OUTBOX_PARENT_UNKNOWN error',
  );
  db.exec('ROLLBACK');

  // Nothing was stored — the bad state was never created.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 0);

  // Sanity: a parentOperationId that DOES name an existing row (even one
  // enqueued earlier in the SAME transaction) still succeeds normally.
  db.exec('BEGIN IMMEDIATE');
  const parent = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'a3-parent-row',
    opKind: 'insert',
    payload: { id: 'a3-parent-row' },
    identityParts: ['a3', 'parent'],
    now: RECV,
  });
  const child = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'a3-child-row',
    opKind: 'update_superseded_by',
    payload: { id: 'a3-child-row', superseded_by: 'a3-parent-row' },
    identityParts: ['a3', 'child'],
    parentOperationId: parent.operationId,
    now: RECV,
  });
  db.exec('COMMIT');
  assert.equal(child.enqueued, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 2);
});

test('[N1] the watermark advances PAST a dead-lettered row and keeps advancing when a later row acks (drain cursor, not publication cursor)', () => {
  // Director ruling: the watermark tracks how far the queue has DRAINED
  // (every row up to it is terminal — acked or dead_letter), not how far it
  // has successfully PUBLISHED. "Fixing" this so dead_letter stops the
  // advance was explicitly ruled FORBIDDEN — a permanently-stuck watermark
  // behind an exhausted row would wedge the whole drain, and dead_letter
  // already has its own visible surface (listDeadLetters) for operator
  // follow-up. A prior internal round applied exactly that forbidden
  // mutation as a probe and the full suite stayed green at 26/26 — nothing
  // detected it. This test exists so that never happens silently again: it
  // MUST fail if a future edit reintroduces the forbidden "stop at
  // dead_letter" behavior.
  const db = freshDb();
  accept(db, { captured_at: '2026-08-03T12:00:00Z' });

  let batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(batch.rows.length, 1);
  const first = batch.rows[0];

  // Drive the FIRST (and only, so far) row to dead_letter via
  // MAX_RETRY_ATTEMPTS failures.
  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS; i += 1) {
    outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId: first.operation_id, ok: false, error: `n1-fail-${i}` }],
      now: RECV,
    });
    if (i < outbox.MAX_RETRY_ATTEMPTS - 1) {
      batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
    }
  }
  const firstRow = db.prepare('SELECT status FROM sync_outbox WHERE operation_id = ?').get(first.operation_id);
  assert.equal(firstRow.status, 'dead_letter');

  // The watermark must advance to the dead-lettered row's own seq: it is
  // terminal, and it is the only row that exists so far.
  assert.equal(
    outbox.getWatermark(db),
    first.seq,
    'the watermark must advance past (to) a dead-lettered row, not refuse to move',
  );

  // Now enqueue and ack a SECOND row, arriving strictly after the dead
  // letter, and confirm the watermark keeps advancing past it too — proving
  // the dead letter did not wedge the cursor for anything that comes after.
  accept(db, { dedup_key: 'obs1:CELL-N1', captured_at: '2026-08-03T12:00:00Z' });
  const secondBatch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(secondBatch.rows.length, 1);
  const second = secondBatch.rows[0];
  outbox.recordBatchResults(db, {
    batchToken: secondBatch.batchToken,
    results: [{ operationId: second.operation_id, ok: true }],
    now: RECV,
  });
  assert.equal(
    outbox.getWatermark(db),
    second.seq,
    'the watermark must keep advancing past the dead-lettered row once the next row acks',
  );
});

// ---------------------------------------------------------------------------
// Round-3 director rulings (A1, A4, A5, A6) — regression tests reproducing
// each ORIGINAL failure from the round-two audit against this file's real
// module and a real temporary SQLite database.
// ---------------------------------------------------------------------------

test('[A1] a malformed truthy non-boolean ok value is rejected atomically, not coerced into a fake ack', () => {
  const db = freshDb();
  accept(db);
  const batch = outbox.reserveBatch(db, { now: RECV });
  assert.equal(batch.rows.length, 1);
  const operationId = batch.rows[0].operation_id;

  // Reproduces the original defect: a result whose `ok` field is the STRING
  // "false" (truthy in JS) and which ALSO carries an error message used to
  // enter the success branch — acked 1, status acked, watermark 1.
  assert.throws(
    () => outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId, ok: 'false', error: 'looked like a failure but ok was truthy' }],
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.RESULT_INVALID,
    'a non-boolean ok must throw the typed E_OUTBOX_RESULT_INVALID error',
  );

  // Nothing transitioned: the row is still in_flight, untouched, and the
  // watermark never advanced past it.
  const row = db.prepare('SELECT status, attempt_count, acked_at FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(row.status, 'in_flight', 'the row must remain in_flight, never coerced into acked');
  assert.equal(row.attempt_count, 0);
  assert.equal(row.acked_at, null);
  assert.equal(outbox.getWatermark(db), 0, 'the watermark must not advance past a rejected malformed result');

  // A batch mixing one well-formed result with one malformed result must
  // roll back atomically — the well-formed result must NOT partially commit.
  const db2 = freshDb();
  accept(db2, { captured_at: '2026-08-03T12:00:00Z' });
  accept(db2, { dedup_key: 'obs1:CELL-A1B', captured_at: '2026-08-03T12:00:00Z' });
  const batch2 = outbox.reserveBatch(db2, { now: RECV, limit: 10 });
  assert.equal(batch2.rows.length, 2);
  assert.throws(
    () => outbox.recordBatchResults(db2, {
      batchToken: batch2.batchToken,
      results: [
        { operationId: batch2.rows[0].operation_id, ok: true },
        { operationId: batch2.rows[1].operation_id, ok: 'false', error: 'malformed' },
      ],
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.RESULT_INVALID,
  );
  const rows2 = db2.prepare('SELECT status FROM sync_outbox ORDER BY seq ASC').all();
  assert.ok(rows2.every((r) => r.status === 'in_flight'), 'neither result may commit when the batch contains a malformed one');
  assert.equal(outbox.getWatermark(db2), 0);

  // A strict-boolean check closes BOTH directions: ok: undefined (a result
  // missing the field entirely) is malformed too, not just a truthy
  // non-boolean. Before this fix it silently fell through to the retry
  // branch; the director's ruling ("require ok to be strictly boolean...")
  // now refuses it just as loudly.
  assert.throws(
    () => outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId }],
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.RESULT_INVALID,
  );
  const stillInFlight = db.prepare('SELECT status, attempt_count FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(stillInFlight.status, 'in_flight');
  assert.equal(stillInFlight.attempt_count, 0);

  // A well-formed retry (ok: false, with a string error) still works exactly
  // as before — only malformed shapes are newly refused.
  const retryResult = outbox.recordBatchResults(db, {
    batchToken: batch.batchToken,
    results: [{ operationId, ok: false, error: 'a real failure' }],
    now: RECV,
  });
  assert.equal(retryResult.retried, 1);
});

test('[A4] the dead-letter cascade is iterative and completes a deep acyclic lineage that previously overflowed the call stack', () => {
  const db = freshDb();
  // Reproduces the original defect at a depth well past the reproducer's
  // pinned overflow point (6001): a chain this deep used to throw
  // RangeError: Maximum call stack size exceeded, roll back the whole
  // transition, and leave the root stuck in_flight forever.
  const DEPTH = 8000;
  const ids = [];
  for (let i = 0; i < DEPTH; i += 1) ids.push(`outop1:a4-node-${i}`);

  db.exec('BEGIN IMMEDIATE');
  const insert = db.prepare(`
    INSERT INTO sync_outbox
      (operation_id, table_name, row_id, op_kind, payload_json, parent_operation_id, status, created_at)
    VALUES (?, 'observations', ?, 'insert', ?, ?, 'pending', ?)
  `);
  for (let i = 0; i < DEPTH; i += 1) {
    const parentId = i === 0 ? null : ids[i - 1];
    insert.run(ids[i], `a4-row-${i}`, JSON.stringify({ i }), parentId, RECV);
  }
  db.exec('COMMIT');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, DEPTH);

  // Drive the ROOT to dead_letter via MAX_RETRY_ATTEMPTS failures — only the
  // root is ever reservable (every descendant is gated behind its unacked
  // parent), so no batch ever contains more than the root.
  let batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  assert.equal(batch.rows.length, 1);
  assert.equal(batch.rows[0].operation_id, ids[0]);

  let boundary;
  for (let i = 0; i < outbox.MAX_RETRY_ATTEMPTS; i += 1) {
    boundary = outbox.recordBatchResults(db, {
      batchToken: batch.batchToken,
      results: [{ operationId: ids[0], ok: false, error: `a4-fail-${i}` }],
      now: RECV,
    });
    if (i < outbox.MAX_RETRY_ATTEMPTS - 1) batch = outbox.reserveBatch(db, { now: RECV, limit: 10 });
  }
  // The call above must NOT have thrown RangeError — reaching this line at
  // all is the primary proof. Assert the transition actually completed too.
  assert.equal(boundary.deadLettered, 1);

  const rootRow = db.prepare('SELECT status, attempt_count FROM sync_outbox WHERE operation_id = ?').get(ids[0]);
  assert.equal(rootRow.status, 'dead_letter');
  assert.equal(rootRow.attempt_count, outbox.MAX_RETRY_ATTEMPTS);

  // Every descendant, all the way to the end of the chain, cascaded too.
  const terminalCount = db.prepare(
    "SELECT COUNT(*) AS n FROM sync_outbox WHERE status = 'dead_letter'",
  ).get().n;
  assert.equal(terminalCount, DEPTH, 'the entire chain must cascade to dead_letter, not just the root');

  const lastRow = db.prepare('SELECT status, last_error FROM sync_outbox WHERE operation_id = ?').get(ids[DEPTH - 1]);
  assert.equal(lastRow.status, 'dead_letter');
  assert.ok(lastRow.last_error && lastRow.last_error.startsWith('cascaded_dead_letter_ancestor:'));
});

test('[A5] a genuinely different lineage (same identityParts, different parentOperationId) collides loudly instead of being absorbed', () => {
  const db = freshDb();
  db.exec('BEGIN IMMEDIATE');
  const parent = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'a5-parent-row',
    opKind: 'insert',
    payload: { id: 'a5-parent-row' },
    identityParts: ['a5', 'parent'],
    now: RECV,
  });
  db.exec('COMMIT');

  // Enqueue an operation with NO parent.
  const identityParts = ['a5', 'shared-identity'];
  const first = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'a5-row',
    opKind: 'insert',
    payload: { id: 'a5-row', value: 1 },
    identityParts,
    now: RECV,
  });
  assert.equal(first.enqueued, true);
  const storedRow = db.prepare('SELECT parent_operation_id FROM sync_outbox WHERE operation_id = ?').get(first.operationId);
  assert.equal(storedRow.parent_operation_id, null);

  // Replay the SAME identityParts, table, row, op and payload, but WITH a
  // parentOperationId this time. Reproduces the original defect: this used
  // to return enqueued:false and leave the stored row's parent NULL,
  // silently absorbing a genuinely different lineage.
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'observations',
      rowId: 'a5-row',
      opKind: 'insert',
      payload: { id: 'a5-row', value: 1 },
      identityParts,
      parentOperationId: parent.operationId,
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.IDENTITY_COLLISION,
    'a replay that differs only in parentOperationId must throw the typed identity-collision error',
  );

  // The stored row is untouched — still parentless.
  const after = db.prepare('SELECT parent_operation_id FROM sync_outbox WHERE operation_id = ?').get(first.operationId);
  assert.equal(after.parent_operation_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 2); // parent + first row only
});

test('[A6] payload comparison is content-based — a key-reordered replay of identical content still returns enqueued false', () => {
  const db = freshDb();
  const identityParts = ['a6', 'shared-identity'];

  const first = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'a6-row',
    opKind: 'insert',
    payload: { a: 1, b: 2 },
    identityParts,
    now: RECV,
  });
  assert.equal(first.enqueued, true);

  // Replay the SAME identity with the SAME keys and values but in the
  // OPPOSITE insertion order. Reproduces the original defect: comparing raw
  // JSON.stringify bytes made this throw E_OUTBOX_IDENTITY_COLLISION where
  // crash-replay idempotency requires enqueued:false.
  const reordered = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'a6-row',
    opKind: 'insert',
    payload: { b: 2, a: 1 },
    identityParts,
    now: RECV,
  });
  assert.equal(reordered.enqueued, false, 'a key-reordered replay of identical content must be a silent no-op');
  assert.equal(reordered.operationId, first.operationId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);

  // A GENUINE content difference (not just key order) still collides loudly.
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'observations',
      rowId: 'a6-row',
      opKind: 'insert',
      payload: { a: 1, b: 999 },
      identityParts,
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.IDENTITY_COLLISION,
    'a genuinely different payload must still collide, canonicalization does not paper over real differences',
  );
});

// ---------------------------------------------------------------------------
// 2.11-F1 — the two findings the unit was FROZEN on, each pinned by its exact
// director reproduction. Both reproduce through the module's public surface
// with no source edit; both were invisible to the committed guard tests
// because those tests use plain data properties and non-terminal parents.
// ---------------------------------------------------------------------------

test('[F1-1] delivery-result properties are read EXACTLY ONCE — an ok accessor cannot answer one value to shape validation and another inside the transaction', () => {
  // ---- the frozen-candidate reproduction, verbatim -----------------------
  // A result whose `ok` is an ACCESSOR returning false for its first two reads
  // and a non-boolean string thereafter. Before the snapshot-once fix, FOUR
  // property reads occurred (the pre-transaction shape pre-pass and the
  // transaction loop read independently); the call returned acked 1 with the
  // watermark advanced to 1, leaving the row acked at attempt_count 1, where
  // honouring only the validated value is required.
  const db = freshDb();
  accept(db);
  const batch = outbox.reserveBatch(db, { now: RECV });
  assert.equal(batch.rows.length, 1);
  const operationId = batch.rows[0].operation_id;

  let okReads = 0;
  const flipping = { operationId };
  Object.defineProperty(flipping, 'ok', {
    enumerable: true,
    get() {
      okReads += 1;
      return okReads <= 2 ? false : 'ack-me-anyway';
    },
  });

  const outcome = outbox.recordBatchResults(db, {
    batchToken: batch.batchToken,
    results: [flipping],
    now: RECV,
  });

  // ONE read. This is the load-bearing assertion: with more than one read the
  // validated value and the acted-on value can differ, which is the entire
  // defect. Do not relax this to "at most four".
  assert.equal(okReads, 1, 'ok must be read exactly once, at the entry snapshot, and never again');

  // The single read returned false, so the row takes the FAILURE path — the
  // later accessor value has no effect whatsoever.
  assert.equal(outcome.acked, 0, 'the row must not be acked by a value that never passed validation');
  assert.equal(outcome.retried, 1);
  assert.equal(outcome.watermark, 0, 'the watermark must not advance for a non-terminal row');
  const row = db.prepare('SELECT status, attempt_count, acked_at FROM sync_outbox WHERE operation_id = ?').get(operationId);
  assert.equal(row.status, 'pending', 'the row must follow the value validation actually saw');
  assert.equal(row.attempt_count, 1);
  assert.equal(row.acked_at, null);
  assert.equal(outbox.getWatermark(db), 0);

  // ---- the mirror direction: a first read that is malformed --------------
  // When the ONE read yields a non-boolean, the typed refusal happens before
  // any transaction opens and the row is untouched — an accessor cannot buy
  // itself a pass by answering acceptably on a later read either.
  const db2 = freshDb();
  accept(db2);
  const batch2 = outbox.reserveBatch(db2, { now: RECV });
  const operationId2 = batch2.rows[0].operation_id;
  let okReads2 = 0;
  const malformedFirst = { operationId: operationId2 };
  Object.defineProperty(malformedFirst, 'ok', {
    enumerable: true,
    get() {
      okReads2 += 1;
      return okReads2 === 1 ? 'not-a-boolean' : true;
    },
  });
  assert.throws(
    () => outbox.recordBatchResults(db2, {
      batchToken: batch2.batchToken,
      results: [malformedFirst],
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.RESULT_INVALID,
  );
  assert.equal(okReads2, 1, 'ok must be read exactly once even on the refusal path');
  const row2 = db2.prepare('SELECT status, attempt_count FROM sync_outbox WHERE operation_id = ?').get(operationId2);
  assert.equal(row2.status, 'in_flight');
  assert.equal(row2.attempt_count, 0);
  assert.equal(outbox.getWatermark(db2), 0);

  // ---- the same discipline on operationId -------------------------------
  // The property that selects WHICH row a result applies to is equally
  // load-bearing: an accessor naming row A to validation and row B to the
  // transaction loop would transition a row that was never validated.
  const db3 = freshDb();
  accept(db3, { captured_at: '2026-08-03T12:00:00Z' });
  accept(db3, { dedup_key: 'obs1:CELL-F1C', captured_at: '2026-08-03T12:00:00Z' });
  const batch3 = outbox.reserveBatch(db3, { now: RECV, limit: 10 });
  assert.equal(batch3.rows.length, 2);
  const rowA = batch3.rows[0];
  const rowB = batch3.rows[1];
  let idReads = 0;
  const swapping = { ok: true };
  Object.defineProperty(swapping, 'operationId', {
    enumerable: true,
    get() {
      idReads += 1;
      return idReads === 1 ? rowA.operation_id : rowB.operation_id;
    },
  });
  const outcome3 = outbox.recordBatchResults(db3, {
    batchToken: batch3.batchToken,
    results: [swapping],
    now: RECV,
  });
  assert.equal(idReads, 1, 'operationId must be read exactly once, at the entry snapshot');
  assert.equal(outcome3.acked, 1);
  const statusA = db3.prepare('SELECT status FROM sync_outbox WHERE operation_id = ?').get(rowA.operation_id).status;
  const statusB = db3.prepare('SELECT status FROM sync_outbox WHERE operation_id = ?').get(rowB.operation_id).status;
  assert.equal(statusA, 'acked', 'the row named by the single read is the row that transitions');
  assert.equal(statusB, 'in_flight', 'a row named only by a later accessor read must not be touched');
});

test('[F1-2] enqueueOperation reads each caller property EXACTLY ONCE — the same accessor TOCTOU class on the enqueue surface', () => {
  // The never-publish gate (contract rule 8) and the INSERT used to read
  // `tableName` independently, so an accessor could pass a permitted table to
  // assertPublishable and store a never-publish table. Under snapshot-once
  // there is a single read and the two cannot disagree.
  const db = freshDb();
  let tableReads = 0;
  const input = {
    rowId: 'f1-2-row',
    opKind: 'insert',
    payload: { id: 'f1-2-row' },
    identityParts: ['f1-2', 'table-accessor'],
    now: RECV,
  };
  Object.defineProperty(input, 'tableName', {
    enumerable: true,
    get() {
      tableReads += 1;
      return tableReads === 1 ? 'observations' : 'raw_scrape_results';
    },
  });

  db.exec('BEGIN IMMEDIATE');
  const enqueued = enqueueInTxn(db, input);
  db.exec('COMMIT');

  assert.equal(tableReads, 1, 'tableName must be read exactly once, at the entry snapshot');
  assert.equal(enqueued.enqueued, true);
  const stored = db.prepare('SELECT table_name FROM sync_outbox WHERE operation_id = ?').get(enqueued.operationId);
  assert.equal(stored.table_name, 'observations', 'the stored table must be the one the never-publish gate approved');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE table_name = 'raw_scrape_results'").get().n,
    0,
    'a never-publish table must never reach the outbox by way of a second property read',
  );

  // Identity parts are materialized once too: the elements that are VALIDATED
  // are the elements that are HASHED. An index accessor that answers a clean
  // string to validation and a different string to the join would otherwise
  // produce an identity that never passed validation.
  const db2 = freshDb();
  let partReads = 0;
  const parts = ['f1-2', 'placeholder'];
  Object.defineProperty(parts, '1', {
    enumerable: true,
    configurable: true,
    get() {
      partReads += 1;
      return partReads === 1 ? 'validated-part' : 'hashed-different-part';
    },
  });
  db2.exec('BEGIN IMMEDIATE');
  const enqueued2 = outbox.enqueueOperation(db2, {
    tableName: 'observations',
    rowId: 'f1-2b-row',
    opKind: 'insert',
    payload: { id: 'f1-2b-row' },
    identityParts: parts,
    now: RECV,
  });
  db2.exec('COMMIT');
  assert.equal(partReads, 1, 'each identity part must be read exactly once, at the entry snapshot');
  assert.equal(
    enqueued2.operationId,
    outbox.deriveOperationId(['f1-2', 'validated-part']),
    'the identity must hash exactly the parts that passed validation',
  );
});

test('[F2] a child naming a DEAD-LETTERED parent is refused at enqueue — existence is not enough, the parent must still be able to ack', () => {
  const db = freshDb();

  // A parent, then driven all the way to the terminal dead_letter state.
  db.exec('BEGIN IMMEDIATE');
  const parent = enqueueInTxn(db, {
    tableName: 'observations',
    rowId: 'f2-parent-row',
    opKind: 'insert',
    payload: { id: 'f2-parent-row' },
    identityParts: ['f2', 'parent'],
    now: RECV,
  });
  db.exec('COMMIT');

  for (let attempt = 0; attempt < outbox.MAX_RETRY_ATTEMPTS; attempt += 1) {
    const failBatch = outbox.reserveBatch(db, { now: RECV });
    assert.equal(failBatch.rows.length, 1);
    outbox.recordBatchResults(db, {
      batchToken: failBatch.batchToken,
      results: [{ operationId: parent.operationId, ok: false, error: 'transport down' }],
      now: RECV,
    });
  }
  assert.equal(
    db.prepare('SELECT status FROM sync_outbox WHERE operation_id = ?').get(parent.operationId).status,
    'dead_letter',
  );

  // ---- the frozen-candidate reproduction, verbatim -----------------------
  // Enqueueing a child naming that dead-lettered parent used to SUCCEED: the
  // lineage check confirmed the parent EXISTS but not that it could still
  // acknowledge. The child then sat at pending with attempt_count 0,
  // reserveBatch returned zero rows with the gated count at 1, and the
  // dead-letter listing showed only the parent — permanently unreachable by
  // every route. It is the same class the A3 missing-parent check closed,
  // reached here because existence was tested instead of terminal state.
  db.exec('BEGIN IMMEDIATE');
  assert.throws(
    () => enqueueInTxn(db, {
      tableName: 'observations',
      rowId: 'f2-child-row',
      opKind: 'update_superseded_by',
      payload: { id: 'f2-child-row', superseded_by: 'f2-parent-row' },
      identityParts: ['f2', 'child-of-dead-letter'],
      parentOperationId: parent.operationId,
      now: RECV,
    }),
    (err) => err.code === outbox.CODES.PARENT_TERMINAL,
    'a dead-lettered parent must throw the typed E_OUTBOX_PARENT_TERMINAL error',
  );
  db.exec('ROLLBACK');

  // The unreachable state was never created.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE row_id = 'f2-child-row'").get().n, 0);
  const afterBatch = outbox.reserveBatch(db, { now: RECV });
  assert.equal(afterBatch.rows.length, 0);
  assert.equal(afterBatch.gatedByParent, 0, 'no row is left blocked behind the terminal parent');
  const deadLetters = outbox.listDeadLetters(db);
  assert.equal(deadLetters.length, 1);
  assert.equal(deadLetters[0].operationId, parent.operationId);

  // ---- the fix must not over-refuse -------------------------------------
  // Only the TERMINAL parent is refused. An acked parent is accepted and its
  // child is immediately reservable; a pending parent is the ordinary lineage
  // case and is accepted exactly as before.
  const db2 = freshDb();
  db2.exec('BEGIN IMMEDIATE');
  const ackedParent = outbox.enqueueOperation(db2, {
    tableName: 'observations',
    rowId: 'f2-acked-parent-row',
    opKind: 'insert',
    payload: { id: 'f2-acked-parent-row' },
    identityParts: ['f2', 'acked-parent'],
    now: RECV,
  });
  db2.exec('COMMIT');
  const parentBatch = outbox.reserveBatch(db2, { now: RECV });
  outbox.recordBatchResults(db2, {
    batchToken: parentBatch.batchToken,
    results: [{ operationId: ackedParent.operationId, ok: true }],
    now: RECV,
  });
  assert.equal(
    db2.prepare('SELECT status FROM sync_outbox WHERE operation_id = ?').get(ackedParent.operationId).status,
    'acked',
  );

  db2.exec('BEGIN IMMEDIATE');
  const childOfAcked = outbox.enqueueOperation(db2, {
    tableName: 'observations',
    rowId: 'f2-child-of-acked-row',
    opKind: 'update_superseded_by',
    payload: { id: 'f2-child-of-acked-row' },
    identityParts: ['f2', 'child-of-acked'],
    parentOperationId: ackedParent.operationId,
    now: RECV,
  });
  db2.exec('COMMIT');
  assert.equal(childOfAcked.enqueued, true, 'an acked parent must still accept a child');
  const childBatch = outbox.reserveBatch(db2, { now: RECV });
  assert.equal(childBatch.rows.length, 1, 'the child of an acked parent is immediately reservable');
  assert.equal(childBatch.rows[0].operation_id, childOfAcked.operationId);

  const db3 = freshDb();
  db3.exec('BEGIN IMMEDIATE');
  const pendingParent = outbox.enqueueOperation(db3, {
    tableName: 'observations',
    rowId: 'f2-pending-parent-row',
    opKind: 'insert',
    payload: { id: 'f2-pending-parent-row' },
    identityParts: ['f2', 'pending-parent'],
    now: RECV,
  });
  const childOfPending = outbox.enqueueOperation(db3, {
    tableName: 'observations',
    rowId: 'f2-child-of-pending-row',
    opKind: 'update_superseded_by',
    payload: { id: 'f2-child-of-pending-row' },
    identityParts: ['f2', 'child-of-pending'],
    parentOperationId: pendingParent.operationId,
    now: RECV,
  });
  db3.exec('COMMIT');
  assert.equal(childOfPending.enqueued, true, 'a pending parent is the ordinary lineage case and is still accepted');
});


// REMOVED 2026-08-31 (IPC reaping): the four tests pinning `v2:outbox:deadLetters`
// — contract pin, preload mirror, and the two handler-behaviour tests. The channel
// was census-verified to have zero renderer callers and was deleted with its
// handler and preload bridge. The outbox write/drain coverage above is untouched.