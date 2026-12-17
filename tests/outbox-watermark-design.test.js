'use strict';

// S1 — Outbox watermark mechanics model (docs/team-platform/SPIKES.md, gates U2.1).
//
// Models the mechanism chosen in
// docs/team-platform/spike-notes/S1-outbox-watermark.md: ONE interleaved,
// append-only outbox sequence spanning every synced table (a la
// the retired electron/mesh/oplog.js's sync_oplog — id INTEGER PRIMARY KEY shared across
// tables, NOT per-table cursors), drained in strict ascending id order, each
// batch applied to the "cloud" store inside a single atomic transaction
// (mirrors the mandated single Postgres RPC per push,
// docs/team-platform/BUILD-PLAN-AMENDMENTS.md §A.2), with the local watermark
// advancing ONLY after that transaction is observed to commit (§A.3). Ack
// unit is per-batch (transaction-level); row-level safety on replay comes
// from §B's idempotent per-table conflict targets, not per-row acks.
//
// installOplogTriggers was cited as design precedent only. It was never invoked
// from any production init path, and FU-SY-4 deleted electron/mesh/oplog.js
// outright with the legacy device-mesh engine; the citation is now purely
// historical. This file models the MECHANISM and touches no mesh code.
//
// Fast-growth (post_metric_points-alike) and slow-growth (accounts-alike)
// rows are interleaved in the SAME sequence so a mid-drain batch failure can
// never let a slow row's id be jumped over.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const BATCH_SIZE = 25;

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    -- Local outbox: single interleaved sequence across every synced table --
    -- directly modeling sync_oplog's shared "id INTEGER PRIMARY KEY".
    CREATE TABLE outbox (
      id INTEGER PRIMARY KEY,
      table_name TEXT NOT NULL,
      natural_key TEXT NOT NULL,
      day_bucket TEXT,
      captured_at TEXT NOT NULL,
      payload TEXT NOT NULL
    );

    -- Single scalar watermark (NOT per-table) -- the mechanism under test.
    CREATE TABLE watermark (id INTEGER PRIMARY KEY CHECK (id = 1), cursor INTEGER NOT NULL);
    INSERT INTO watermark (id, cursor) VALUES (1, 0);

    -- "Cloud" ingest targets modeling BUILD-PLAN-AMENDMENTS.md §B per-table
    -- conflict semantics.
    --
    -- Fast-growth: post_metric_points-alike. Day-bucketed idempotency key,
    -- last-capture-wins guard (arrival order must never beat capture order).
    CREATE TABLE cloud_post_metric_points (
      post_natural_key TEXT NOT NULL,
      day_bucket TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      likes INTEGER,
      PRIMARY KEY (post_natural_key, day_bucket)
    );

    -- Slow-growth: accounts-alike. Keep-newest by natural key.
    CREATE TABLE cloud_accounts (
      natural_key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Ack ledger: proves each outbox row's cloud effect was durably recorded
    -- exactly once, independent of how many ingest attempts it took.
    CREATE TABLE acked (outbox_id INTEGER PRIMARY KEY);
  `);
  return db;
}

function close(db) {
  try { db.close(); } catch (_) {}
}

// --- outbox producers -------------------------------------------------

function insertFastRow(db, i, capturedAt) {
  const postNaturalKey = `post-${i % 7}`; // small pool of posts, many metric captures each
  const dayBucket = capturedAt.slice(0, 10);
  db.prepare(`
    INSERT INTO outbox (table_name, natural_key, day_bucket, captured_at, payload)
    VALUES ('post_metric_points', ?, ?, ?, ?)
  `).run(postNaturalKey, dayBucket, capturedAt, JSON.stringify({ likes: i }));
}

function insertSlowRow(db, i, capturedAt) {
  const naturalKey = `account-${i}`; // one row per account, rarely written
  db.prepare(`
    INSERT INTO outbox (table_name, natural_key, day_bucket, captured_at, payload)
    VALUES ('accounts', ?, NULL, ?, ?)
  `).run(naturalKey, capturedAt, JSON.stringify({ name: `Artist ${i}` }));
}

// --- ingest / drain model ----------------------------------------------

// Applies one batch inside a single atomic transaction, mirroring the
// mandated single Postgres RPC per push (§A.2). Either every row in the
// batch lands (+ is ack-ledgered) or none do -- Postgres transactionality
// means a "partial-batch failure" can never leave the batch half-committed.
function ingestBatch(db, rows, { forceFail = false } = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (forceFail) throw new Error('SIMULATED_RPC_FAILURE');
    for (const row of rows) {
      if (row.table_name === 'post_metric_points') {
        const payload = JSON.parse(row.payload);
        db.prepare(`
          INSERT INTO cloud_post_metric_points (post_natural_key, day_bucket, captured_at, likes)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(post_natural_key, day_bucket) DO UPDATE SET
            captured_at = excluded.captured_at,
            likes = excluded.likes
          WHERE excluded.captured_at > cloud_post_metric_points.captured_at
        `).run(row.natural_key, row.day_bucket, row.captured_at, payload.likes);
      } else if (row.table_name === 'accounts') {
        const payload = JSON.parse(row.payload);
        db.prepare(`
          INSERT INTO cloud_accounts (natural_key, name, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(natural_key) DO UPDATE SET
            name = excluded.name,
            updated_at = excluded.updated_at
          WHERE excluded.updated_at > cloud_accounts.updated_at
        `).run(row.natural_key, payload.name, row.captured_at);
      } else {
        throw new Error(`unmodeled table in test fixture: ${row.table_name}`);
      }
      // INSERT OR IGNORE: replaying an already-acked id must not error or duplicate.
      db.prepare('INSERT OR IGNORE INTO acked (outbox_id) VALUES (?)').run(row.id);
    }
    db.exec('COMMIT');
    return { success: true };
  } catch (err) {
    db.exec('ROLLBACK');
    return { success: false, error: err.message };
  }
}

function currentCursor(db) {
  return db.prepare('SELECT cursor FROM watermark WHERE id = 1').get().cursor;
}

function nextBatch(db) {
  const cursor = currentCursor(db);
  return db.prepare('SELECT * FROM outbox WHERE id > ? ORDER BY id ASC LIMIT ?').all(cursor, BATCH_SIZE);
}

// One drain attempt: select the next contiguous batch past the current
// watermark and try to ingest it. The watermark advances ONLY when the
// batch's ingest call reports success (§A.3) -- on failure the cursor is
// left untouched, so the identical row range is reproduced on retry.
function drainOnce(db, { forceFail = false } = {}) {
  const cursorBefore = currentCursor(db);
  const rows = nextBatch(db);
  if (rows.length === 0) return { drained: 0, exhausted: true, cursorBefore, cursorAfter: cursorBefore };
  const result = ingestBatch(db, rows, { forceFail });
  if (!result.success) {
    return {
      drained: 0, exhausted: false, failed: true,
      batchStart: rows[0].id, batchEnd: rows[rows.length - 1].id,
      cursorBefore, cursorAfter: currentCursor(db),
    };
  }
  const maxId = rows[rows.length - 1].id;
  db.prepare('UPDATE watermark SET cursor = ? WHERE id = 1').run(maxId);
  return {
    drained: rows.length, exhausted: rows.length < BATCH_SIZE,
    batchStart: rows[0].id, batchEnd: maxId,
    cursorBefore, cursorAfter: currentCursor(db),
  };
}

// Drains everything, optionally forcing exactly one attempt at a given
// outbox id to fail (models a single mid-drain partial-batch failure). A
// failed attempt does not retry itself -- the caller must call drainOnce/
// drainAll again, exactly as a real client would on its next tick.
function drainAll(db, { forceFailOnceAtId = null } = {}) {
  const attempts = [];
  let forced = false;
  for (let i = 0; i < 10000; i += 1) {
    const rows = nextBatch(db);
    if (rows.length === 0) break;
    const shouldForceFail = !forced && forceFailOnceAtId != null && rows[0].id === forceFailOnceAtId;
    const outcome = drainOnce(db, { forceFail: shouldForceFail });
    attempts.push(outcome);
    if (shouldForceFail) {
      forced = true;
      assert.equal(outcome.failed, true, 'the forced attempt must actually fail so the test exercises the failure path');
      continue; // caller "retries" on the next loop iteration, same range
    }
  }
  return attempts;
}

// --- fixtures ------------------------------------------------------------

const TOTAL_ROWS = 120;
const SLOW_ROW_STRIDE = 6; // 1 slow row every 6 -> 20 slow rows spread across 5 batches of 25

function seedInterleaved(db) {
  const fastIds = [];
  const slowIds = [];
  for (let i = 0; i < TOTAL_ROWS; i += 1) {
    const day = String(1 + Math.floor(i / 40)).padStart(2, '0');
    const capturedAt = `2026-07-${day}T00:00:00.000Z`;
    if (i % SLOW_ROW_STRIDE === SLOW_ROW_STRIDE - 1) {
      insertSlowRow(db, i, capturedAt);
      slowIds.push(db.prepare('SELECT last_insert_rowid() id').get().id);
    } else {
      insertFastRow(db, i, capturedAt);
      fastIds.push(db.prepare('SELECT last_insert_rowid() id').get().id);
    }
  }
  return { fastIds, slowIds };
}

// --- tests -----------------------------------------------------------------

test('single interleaved sequence: a mid-drain partial-batch failure blocks the watermark, and retry recovers every fast AND slow row exactly once (P1, P3, P4)', () => {
  const db = freshDb();
  try {
    const { fastIds, slowIds } = seedInterleaved(db);
    assert.equal(fastIds.length + slowIds.length, TOTAL_ROWS);
    assert.ok(slowIds.length >= 15, 'fixture must actually interleave a meaningful slow-growth minority');

    // Force the 3rd batch (ids 51-75) to fail -- it contains both fast and
    // slow rows, proving the failure isn't isolated to one table's shape.
    const forceFailId = 51;
    const failingBatchSlowIds = slowIds.filter((id) => id >= 51 && id <= 75);
    assert.ok(failingBatchSlowIds.length > 0, 'the forced-failure batch must straddle at least one slow-growth row');

    const cursorBeforeDrain = currentCursor(db);
    assert.equal(cursorBeforeDrain, 0);

    const attempts = drainAll(db, { forceFailOnceAtId: forceFailId });

    // P1: the failed attempt must not have advanced the watermark past the
    // batch it failed on -- resume must reproduce the identical range.
    const failedAttempt = attempts.find((a) => a.failed);
    assert.ok(failedAttempt, 'a forced failure must be observed in the attempt log');
    assert.equal(failedAttempt.batchStart, 51);
    assert.equal(failedAttempt.batchEnd, 75);

    // P3: watermark is monotonic, never regresses, and a failed attempt
    // leaves it EXACTLY where it found it (recorded live, per attempt --
    // not inferred from the final state after the fact).
    let lastCursor = 0;
    for (const attempt of attempts) {
      assert.ok(attempt.cursorBefore >= lastCursor, 'cursor must never regress across attempts');
      if (attempt.failed) {
        assert.equal(attempt.cursorAfter, attempt.cursorBefore, 'a failed batch must leave the watermark untouched so the identical range is retried');
      } else {
        assert.equal(attempt.cursorAfter, attempt.batchEnd, 'a successful batch must advance the watermark to exactly the last id it ingested');
        assert.ok(attempt.cursorAfter > attempt.cursorBefore, 'a successful batch must strictly advance the watermark');
      }
      lastCursor = attempt.cursorAfter;
    }
    assert.equal(currentCursor(db), TOTAL_ROWS, 'a fully drained outbox must leave the watermark at the last row id');

    // P4 / no-skip: every slow row that lived inside the failed batch must
    // still have made it to the cloud after the retry succeeded.
    for (const slowId of failingBatchSlowIds) {
      const naturalKey = db.prepare('SELECT natural_key FROM outbox WHERE id = ?').get(slowId).natural_key;
      const landed = db.prepare('SELECT 1 FROM cloud_accounts WHERE natural_key = ?').get(naturalKey);
      assert.ok(landed, `slow-growth row ${naturalKey} (outbox id ${slowId}) inside the failed batch must not be skipped after retry`);
    }

    // P5: exactly-once ack ledger -- every outbox row acked exactly once,
    // none skipped, none double-counted (PRIMARY KEY would throw on a
    // literal double-insert; this asserts against silent gaps too).
    const ackedCount = db.prepare('SELECT COUNT(*) c FROM acked').get().c;
    assert.equal(ackedCount, TOTAL_ROWS, 'every outbox row must have exactly one ack ledger entry');
    const unacked = db.prepare(`
      SELECT o.id FROM outbox o LEFT JOIN acked a ON a.outbox_id = o.id WHERE a.outbox_id IS NULL
    `).all();
    assert.deepEqual(unacked, [], 'no outbox row may be left unacked once the drain reports fully exhausted');

    // Full row-count parity: no row silently dropped, none silently duplicated.
    const cloudFastCount = db.prepare('SELECT COUNT(*) c FROM cloud_post_metric_points').get().c;
    const cloudSlowCount = db.prepare('SELECT COUNT(*) c FROM cloud_accounts').get().c;
    const distinctFastKeys = db.prepare(`
      SELECT COUNT(DISTINCT natural_key || '|' || day_bucket) c FROM outbox WHERE table_name = 'post_metric_points'
    `).get().c;
    assert.equal(cloudFastCount, distinctFastKeys, 'fast-growth cloud rows must match the distinct day-bucketed keys enqueued, not the raw insert count');
    assert.equal(cloudSlowCount, slowIds.length, 'every slow-growth row must have a corresponding cloud_accounts row -- none skipped');
  } finally {
    close(db);
  }
});

test('replaying an already-committed batch (ambiguous ack: server committed, client never observed success) never double-applies or double-acks a row (P2)', () => {
  const db = freshDb();
  try {
    seedInterleaved(db);
    drainAll(db); // clean full drain, no injected failure

    const cloudFastBefore = db.prepare('SELECT COUNT(*) c FROM cloud_post_metric_points').get().c;
    const cloudSlowBefore = db.prepare('SELECT COUNT(*) c FROM cloud_accounts').get().c;
    const ackedBefore = db.prepare('SELECT COUNT(*) c FROM acked').get().c;
    assert.equal(ackedBefore, TOTAL_ROWS);

    // Simulate the client re-sending a range it already got a (lost)
    // success for -- e.g. the batch covering ids 1-25, replayed verbatim.
    const replayRows = db.prepare('SELECT * FROM outbox WHERE id BETWEEN 1 AND 25 ORDER BY id ASC').all();
    const replayResult = ingestBatch(db, replayRows, { forceFail: false });
    assert.equal(replayResult.success, true, 'a replayed already-committed batch must still succeed (idempotent), not error');

    const cloudFastAfter = db.prepare('SELECT COUNT(*) c FROM cloud_post_metric_points').get().c;
    const cloudSlowAfter = db.prepare('SELECT COUNT(*) c FROM cloud_accounts').get().c;
    const ackedAfter = db.prepare('SELECT COUNT(*) c FROM acked').get().c;

    assert.equal(cloudFastAfter, cloudFastBefore, 'replaying a committed batch must not create duplicate fast-growth cloud rows');
    assert.equal(cloudSlowAfter, cloudSlowBefore, 'replaying a committed batch must not create duplicate slow-growth cloud rows');
    assert.equal(ackedAfter, ackedBefore, 'replaying a committed batch must not inflate the ack ledger -- still exactly one ack per row');
  } finally {
    close(db);
  }
});

test('a later-arriving, later-captured value for the same day-bucket key wins; an out-of-order (stale) replay never regresses cloud state', () => {
  const db = freshDb();
  try {
    // Two captures for the same post on the same day, out of capture order
    // arriving at the ingest layer -- arrival order must never beat capture
    // order (BUILD-PLAN-AMENDMENTS.md §B.1).
    const stale = { id: 1, table_name: 'post_metric_points', natural_key: 'post-0', day_bucket: '2026-07-01', captured_at: '2026-07-01T09:00:00.000Z', payload: JSON.stringify({ likes: 10 }) };
    const fresh = { id: 2, table_name: 'post_metric_points', natural_key: 'post-0', day_bucket: '2026-07-01', captured_at: '2026-07-01T18:00:00.000Z', payload: JSON.stringify({ likes: 99 }) };

    assert.equal(ingestBatch(db, [fresh]).success, true);
    assert.equal(ingestBatch(db, [stale]).success, true, 'a stale-captured replay must still be accepted as a no-op, not rejected');

    const row = db.prepare('SELECT likes, captured_at FROM cloud_post_metric_points WHERE post_natural_key = ? AND day_bucket = ?').get('post-0', '2026-07-01');
    assert.equal(row.likes, 99, 'last-capture-wins: a later capture arriving first must not be clobbered by an earlier capture arriving second');
    assert.equal(row.captured_at, '2026-07-01T18:00:00.000Z');
  } finally {
    close(db);
  }
});
