'use strict';

// ---------------------------------------------------------------------------
// receipts.js — LOCAL acknowledgement receipts, the client half of
// `docs/alpha/INTERNAL-OPERATIONAL-PLAN.md` §2.5 item 3:
//
//   "Local receipts: (op_id, server_rev, acked_at); on ack, set the row's
//    synced_rev."
//
// One row per outbox operation the cloud acknowledged. Written by the PUSH
// transport's ack path (electron/v2/sync/push-transport.js); read by the PULL
// transport (electron/v2/sync/pull-transport.js) to skip an echo of this
// device's own write — §2.5 item 7's "skip rows whose rev matches a held
// receipt".
//
// `observations.synced_at` (migration 042) is this tree's "synced_rev"
// analogue: 042 has no revision column, and this unit may not alter it, so the
// ack stamps the NULLABLE `synced_at` marker the schema already carries and
// whose partial index (`idx_observations_unsynced ... WHERE synced_at IS NULL`)
// already exists to answer "what has not been acknowledged yet".
//
// WHAT THIS MODULE DOES NOT DO
//   * IT PERFORMS NO NETWORK I/O. It records an outcome another module was
//     told; it never asks the cloud anything.
//   * It does not decide whether an operation acked. `electron/v2/sync/
//     outbox.js` owns delivery state and `sync_outbox` — this module never
//     reads or writes that table, never transitions an operation's status, and
//     never touches the drain watermark.
//   * It does not insert, supersede or tombstone an observation. The ONE
//     column it ever writes on `observations` is `synced_at`, only on a row
//     that already exists, only from NULL, and never on a `local_only` row
//     (breakdown §63: local_only rows are outside sync entirely). Evidence
//     identity, supersession and the append-only doctrine stay wholly owned by
//     electron/v2/write-models/observations.js.
//   * It implements NO pruning or retention policy. A receipt is small and
//     append-only; expiring one silently would re-open the echo it suppresses.
//     A retention path is a later, separately reviewed unit.
//   * It does not open, close or own a database handle. `db` is a parameter;
//     electron/v2/db/connection.js owns the singleton.
//
// CORRECTNESS POSTURE — read this before relying on a receipt. A local receipt
// is an OPTIMIZATION, not the replay truth. The authoritative idempotency
// record is the CLOUD receipt (`public.ingest_receipts`, UNIQUE (org_id,
// op_id), supabase/platform-migrations/0005), and the pull's own backstop is
// that a pulled row whose device-minted UUID already exists locally is applied
// as a no-op. A LOST local receipt therefore degrades an echo from "skipped
// cheaply" to "applied idempotently and absorbed" — never to a duplicate row
// and never to a re-publication, because `applyCloudObservation` enqueues
// nothing and `enqueueOperation` refuses `origin: 'cloud'` unconditionally.
// That is what makes the ordering documented in push-transport.js's ack path
// safe without a distributed transaction.
// ---------------------------------------------------------------------------

/**
 * The org key used when the caller has no cloud org id yet. Local
 * `observations.org_id` is nullable before enrollment (042) and
 * `sync_pull_cursor.org_key` / `sync_local_receipts.org_key` are NOT NULL, so
 * one EXPLICIT sentinel is substituted rather than letting a NULL key silently
 * defeat the primary key's uniqueness. It is deliberately not a UUID shape, so
 * it can never collide with a real org id.
 */
const UNSCOPED_ORG_KEY = '__unscoped__';

const CODES = Object.freeze({
  DB_UNAVAILABLE: 'E_RECEIPT_DB_UNAVAILABLE',
  INPUT_INVALID: 'E_RECEIPT_INPUT_INVALID',
  TRANSACTION_REQUIRED: 'E_RECEIPT_TRANSACTION_REQUIRED',
});

class ReceiptError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReceiptError';
    this.code = code;
  }
}

function _err(code, message) {
  throw new ReceiptError(code, message);
}

function _requireDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    _err(CODES.DB_UNAVAILABLE, 'a SQLite database handle is required');
  }
}

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

/** Normalize a caller org id to the non-empty key column both tables carry. */
function orgKeyFor(orgId) {
  return _nonEmptyString(orgId) ? orgId : UNSCOPED_ORG_KEY;
}

// ---------------------------------------------------------------------------
// SNAPSHOT-ONCE DISCIPLINE — the same convention outbox.js, outbox-preflight.js
// and push-transport.js document under their own headings. Every exported
// function reads each property of its caller-supplied input EXACTLY ONCE, at
// entry, into a plain frozen snapshot, and then uses only that snapshot. The
// class it closes is property-getter TOCTOU: a value that passes validation
// must be provably the same value that reaches the statement. Only structures
// this module CONSTRUCTS are frozen — never the caller's database handle.
// ---------------------------------------------------------------------------

/** Snapshot ONE receipt descriptor. Every property read exactly once. */
function _snapshotReceipt(source) {
  const entry = source !== null && typeof source === 'object' ? source : {};
  return Object.freeze({
    isObject: source !== null && typeof source === 'object',
    opId: entry.opId,
    serverRev: entry.serverRev,
    rowId: entry.rowId,
  });
}

/** Snapshot the batch input of `recordAcks`. */
function _snapshotAcksInput(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const receipts = source.receipts;
  return Object.freeze({
    receipts: Array.isArray(receipts)
      ? Object.freeze(Array.from(receipts, _snapshotReceipt))
      : null,
    orgId: source.orgId,
    now: source.now,
    manageTransaction: source.manageTransaction,
  });
}

/**
 * A server revision is a SERVER-ASSIGNED non-negative integer this device only
 * ever copies (§2.5 item 6 / D1). Anything else — a float, a string that looks
 * like an instant, a negative number — is recorded as NULL rather than coerced:
 * a receipt with no revision suppresses no echo, which is safe, whereas a
 * coerced revision would suppress the WRONG one.
 */
function _serverRevOrNull(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Stamp `observations.synced_at` for one acknowledged row.
 *
 * IDEMPOTENT and NARROW by construction:
 *   * `WHERE id = ?` — never a natural-key match, so it can only ever touch
 *     the exact row the operation named;
 *   * `AND synced_at IS NULL` — the FIRST acknowledgement's clock is kept; a
 *     replayed ack does not rewrite it, so the marker means "when this device
 *     first learned the cloud held this row", not "when we last talked";
 *   * `AND (sync_eligibility IS NULL OR sync_eligibility <> 'local_only')` —
 *     breakdown §63. A `local_only` row is outside sync entirely and must never
 *     acquire a sync marker. It can never legitimately reach here (the write
 *     model refuses to enqueue one), so this is the defensive arm: if one ever
 *     does, it is a no-op rather than a silent mislabelling.
 *
 * @returns {number} rows changed (0 or 1)
 */
function _stampSynced(db, rowId, now) {
  if (!_nonEmptyString(rowId)) return 0;
  const info = db.prepare(`
    UPDATE observations
       SET synced_at = ?
     WHERE id = ?
       AND synced_at IS NULL
       AND (sync_eligibility IS NULL OR sync_eligibility <> 'local_only')
  `).run(now, rowId);
  return Number(info.changes);
}

/**
 * Record a batch of acknowledgements in ONE transaction.
 *
 * Idempotent (contract rule 7 — "recording the same acknowledgement twice is
 * harmless and does not double-advance anything"): the receipt insert is
 * `INSERT OR IGNORE` on the `op_id` primary key, so the FIRST recorded outcome
 * for an operation stands. That is the correct direction for a replayed push:
 * the cloud returns the ORIGINAL stored result on a replay, so first-write-wins
 * and last-write-wins agree, and first-write-wins additionally refuses to let a
 * malformed later envelope blank a revision that was once known.
 *
 * @param {object} db
 * @param {object} input
 * @param {Array<{opId:string, serverRev?:number, rowId?:string}>} input.receipts
 * @param {string} [input.orgId]  the cloud org; absent ⇒ UNSCOPED_ORG_KEY
 * @param {string} input.now      the RECEIVER clock, caller-supplied
 * @param {boolean} [input.manageTransaction=true]  false asserts the caller
 *   already owns an open transaction (refused if none is active).
 * @returns {{recorded:number, stamped:number, skipped:number}} plain data
 */
function recordAcks(db, input = {}) {
  _requireDb(db);
  const snapshot = _snapshotAcksInput(input);

  if (snapshot.receipts === null) {
    _err(CODES.INPUT_INVALID, 'input.receipts must be an array');
  }
  if (!_nonEmptyString(snapshot.now)) {
    _err(CODES.INPUT_INVALID, 'input.now (receiver clock) is required');
  }
  const orgKey = orgKeyFor(snapshot.orgId);

  // Shape pre-pass BEFORE any transaction opens, matching outbox.js's ruling
  // A1 posture: either every entry of the batch is well-formed or nothing runs.
  for (const receipt of snapshot.receipts) {
    if (!receipt.isObject) {
      _err(CODES.INPUT_INVALID, 'each receipt must be an object');
    }
    if (!_nonEmptyString(receipt.opId)) {
      _err(CODES.INPUT_INVALID, 'each receipt.opId must be a non-empty string');
    }
    if (receipt.rowId !== undefined && receipt.rowId !== null && typeof receipt.rowId !== 'string') {
      _err(CODES.INPUT_INVALID, `receipt for ${receipt.opId}: rowId must be a string when present`);
    }
  }

  const manage = snapshot.manageTransaction !== false;
  if (!manage && !db.isTransaction) {
    _err(
      CODES.TRANSACTION_REQUIRED,
      'input.manageTransaction is false but no transaction is active (db.isTransaction is false)',
    );
  }

  if (manage) db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare(`
      INSERT OR IGNORE INTO sync_local_receipts
        (op_id, org_key, server_rev, row_id, acked_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    let recorded = 0;
    let stamped = 0;
    for (const receipt of snapshot.receipts) {
      const info = insert.run(
        receipt.opId,
        orgKey,
        _serverRevOrNull(receipt.serverRev),
        _nonEmptyString(receipt.rowId) ? receipt.rowId : null,
        snapshot.now,
      );
      if (Number(info.changes) > 0) recorded += 1;
      // The stamp runs whether or not the receipt was newly inserted: a
      // replayed ack whose first attempt crashed between the two statements
      // must still be able to complete the marker.
      stamped += _stampSynced(db, receipt.rowId, snapshot.now);
    }

    if (manage) db.exec('COMMIT');
    return { recorded, stamped, skipped: snapshot.receipts.length - recorded };
  } catch (error) {
    if (manage) {
      try { db.exec('ROLLBACK'); } catch (_) { /* SQLite may have aborted it already */ }
    }
    throw error;
  }
}

/**
 * Record ONE acknowledgement. Thin wrapper over `recordAcks` so there is
 * exactly one implementation of the rule.
 *
 * @param {object} db
 * @param {object} input {opId, serverRev?, rowId?, orgId?, now, manageTransaction?}
 */
function recordAck(db, input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {};
  return recordAcks(db, {
    receipts: [{ opId: source.opId, serverRev: source.serverRev, rowId: source.rowId }],
    orgId: source.orgId,
    now: source.now,
    manageTransaction: source.manageTransaction,
  });
}

// ---------------------------------------------------------------------------
// Reads — the echo-suppression probe
// ---------------------------------------------------------------------------

/**
 * Does this org hold a receipt for this server revision?
 *
 * This is §2.5 item 7's echo test, asked one revision at a time. A NULL
 * `server_rev` never matches: a receipt that recorded no revision suppresses
 * nothing (see the module header's correctness posture).
 *
 * @returns {boolean}
 */
function hasReceiptForRev(db, input = {}) {
  _requireDb(db);
  const source = input !== null && typeof input === 'object' ? input : {};
  const serverRev = source.serverRev;
  const orgKey = orgKeyFor(source.orgId);
  if (!Number.isInteger(serverRev)) return false;
  const row = db.prepare(
    'SELECT 1 AS hit FROM sync_local_receipts WHERE org_key = ? AND server_rev = ? LIMIT 1',
  ).get(orgKey, serverRev);
  return row !== undefined && row !== null;
}

/**
 * The BULK variant: which of these revisions does this org hold a receipt for?
 *
 * One statement per call instead of one per row, so a pull batch asks the
 * question once. Returns a plain `Set` of the matched revisions — a data
 * answer, not a live query object.
 *
 * @param {object} db
 * @param {object} input {serverRevs: number[], orgId?}
 * @returns {Set<number>}
 */
function receiptedRevs(db, input = {}) {
  _requireDb(db);
  const source = input !== null && typeof input === 'object' ? input : {};
  const supplied = source.serverRevs;
  const orgKey = orgKeyFor(source.orgId);
  const matched = new Set();
  if (!Array.isArray(supplied)) return matched;

  // Snapshot-once: each element is read exactly once, into a local array.
  const wanted = [];
  for (const value of supplied) {
    if (Number.isInteger(value) && !wanted.includes(value)) wanted.push(value);
  }
  if (wanted.length === 0) return matched;

  const placeholders = wanted.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT server_rev FROM sync_local_receipts
      WHERE org_key = ? AND server_rev IN (${placeholders})`,
  ).all(orgKey, ...wanted);
  for (const row of rows) matched.add(Number(row.server_rev));
  return matched;
}

/**
 * Read one receipt back, as plain data. Exists for the ack path's own
 * verification and for a future IPC surface; nothing in the pull path needs it.
 */
function getReceipt(db, input = {}) {
  _requireDb(db);
  const source = input !== null && typeof input === 'object' ? input : {};
  const opId = source.opId;
  if (!_nonEmptyString(opId)) return null;
  const row = db.prepare(
    'SELECT op_id, org_key, server_rev, row_id, acked_at FROM sync_local_receipts WHERE op_id = ?',
  ).get(opId);
  if (!row) return null;
  return {
    opId: row.op_id,
    orgKey: row.org_key,
    serverRev: row.server_rev === null ? null : Number(row.server_rev),
    rowId: row.row_id,
    ackedAt: row.acked_at,
  };
}

module.exports = {
  CODES,
  UNSCOPED_ORG_KEY,
  ReceiptError,
  orgKeyFor,
  recordAck,
  recordAcks,
  hasReceiptForRev,
  receiptedRevs,
  getReceipt,
};
