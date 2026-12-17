'use strict';

// ---------------------------------------------------------------------------
// outbox.js — transactional publish outbox with visible dead letters.
//
// Stage 2.11 (`docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md`). Implements the
// eleven ruled behaviors of section 1 against migration 043's
// `sync_outbox` / `sync_outbox_watermark` tables. See that contract for the
// authoritative rule numbering referenced in the comments below.
//
// WHAT THIS MODULE DOES NOT DO
//   * It performs no network I/O and knows nothing about a transport. Actual
//     delivery is supplied by the caller (a later stage's sync engine) as a
//     list of per-operation results; this module only records the outcome.
//   * It does not decide WHICH write-models enqueue. `observations.js` is the
//     only caller in this first cut.
//   * It never required the retired electron/mesh tree (ADR-001) and reuses none of its
//     table names or schema shapes.
// ---------------------------------------------------------------------------

const crypto = require('crypto');

const { F_SEP } = require('../../../src/shared/dedup-key');
const { assertPublishable } = require('./never-publish');

const STATUS = Object.freeze({
  PENDING: 'pending',
  IN_FLIGHT: 'in_flight',
  ACKED: 'acked',
  DEAD_LETTER: 'dead_letter',
});

// The prefix names this module's own identity recipe, distinct from
// `src/shared/dedup-key.js`'s `obs1:` observation identity — this is an
// OUTBOX OPERATION identity, not an observation identity, even though it
// reuses the same pinned separator and hashing approach rather than
// inventing a second scheme (contract rule 3).
const OPERATION_ID_PREFIX = 'outop1:';

// 256 KiB. Large enough for any single observation row's JSON encoding many
// times over; small enough that a runaway payload is refused rather than
// silently accepted and later found unliftable by a real transport.
const MAX_PAYLOAD_BYTES = 262144;

// Bounded retry (contract rule 5). The Nth failed attempt (1-indexed) that
// reaches this count moves the row to the terminal dead-letter state.
const MAX_RETRY_ATTEMPTS = 5;

class OutboxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OutboxError';
    this.code = code;
  }
}

const CODES = Object.freeze({
  IDENTITY_PARTS_INVALID: 'E_OUTBOX_IDENTITY_PARTS_INVALID',
  PAYLOAD_INVALID: 'E_OUTBOX_PAYLOAD_INVALID',
  PAYLOAD_TOO_LARGE: 'E_OUTBOX_PAYLOAD_TOO_LARGE',
  DB_UNAVAILABLE: 'E_OUTBOX_DB_UNAVAILABLE',
  BATCH_TOKEN_INVALID: 'E_OUTBOX_BATCH_TOKEN_INVALID',
  IDENTITY_COLLISION: 'E_OUTBOX_IDENTITY_COLLISION',
  PARENT_UNKNOWN: 'E_OUTBOX_PARENT_UNKNOWN',
  // 2.11-F1 finding 2: the named parent exists but is already TERMINAL, so it
  // can never ack and the child could never be reserved or cascaded.
  PARENT_TERMINAL: 'E_OUTBOX_PARENT_TERMINAL',
  RESULT_INVALID: 'E_OUTBOX_RESULT_INVALID',
  // FU-SY-6 verification round: contract rule 1 ("one transaction") was only
  // documented on `enqueueOperation`, never enforced. Matches the code
  // receipts.js already raises for the same class of caller error.
  TRANSACTION_REQUIRED: 'E_OUTBOX_TRANSACTION_REQUIRED',
});

function _err(code, message) {
  throw new OutboxError(code, message);
}

// ---------------------------------------------------------------------------
// SNAPSHOT-ONCE DISCIPLINE (2.11-F1 finding 1)
//
// This is the SAME convention established at S2-P9 A.1 round three and
// documented in the sibling module `electron/v2/sync/outbox-preflight.js`
// under its own "SNAPSHOT-ONCE DISCIPLINE" heading. It was a settled campaign
// convention that had not been carried across to this module; F1 carries it.
//
// RULE: every exported function reads each property of its caller-supplied
// input EXACTLY ONCE, at entry, into a plain frozen snapshot, and then uses
// only that snapshot. Nothing past the snapshot ever touches a caller object
// again.
//
// The class this closes is property-getter TOCTOU. Concretely, and both
// reproduced through the public surface:
//   * a delivery result whose `ok` is an ACCESSOR could answer `false` to the
//     pre-transaction shape validation and something else to the transaction
//     loop that re-read it, so a row could be acked by a value that never
//     passed validation;
//   * an enqueue input whose `tableName` is an accessor could answer a
//     permitted table to `assertPublishable` and a different table to the
//     INSERT that followed.
//
// DO NOT "simplify" any function below back to reading `input.x` / `result.x`
// at the point of use. Re-reading a caller property is the exact defect this
// closes, and it is INVISIBLE to any test written with plain data properties —
// the committed guard tests use data properties and stayed green throughout.
//
// Only structures this module CONSTRUCTS are frozen. A caller's `payload`
// object and a caller's database handle are never frozen: freezing an object
// the caller still owns would be a mutation of caller state, not a defense of
// ours (the foreign-value confinement ruling in the sibling module).
// ---------------------------------------------------------------------------

/**
 * Materialize a caller-supplied array ONCE into an owned frozen array. Element
 * reads (which may be index accessors on an exotic array-like) fire here, once,
 * and never again.
 */
function _ownedArray(value) {
  return Array.isArray(value) ? Object.freeze(Array.from(value)) : value;
}

/** Snapshot of `enqueueOperation`'s caller input. Every property read once. */
function _snapshotEnqueueInput(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const origin = source.origin;
  const tableName = source.tableName;
  const rowId = source.rowId;
  const opKind = source.opKind;
  // Held by reference and read exactly once more, by the single
  // `JSON.stringify` below. The caller still owns it; it is not frozen.
  const payload = source.payload;
  const identityParts = source.identityParts;
  const parentOperationId = source.parentOperationId;
  const now = source.now;
  return Object.freeze({
    origin: origin === undefined ? 'local' : origin,
    tableName,
    rowId,
    opKind,
    payload,
    identityParts: _ownedArray(identityParts),
    parentOperationId: parentOperationId === undefined ? null : parentOperationId,
    now,
  });
}

/**
 * Snapshot of `recordBatchResults`'s caller-supplied delivery results — the
 * exact input F1 finding 1 was reproduced through. `operationId`, `ok` and
 * `error` are each read ONCE here, so the shape pre-pass and the transaction
 * loop below are guaranteed to be reasoning about the same values.
 *
 * A non-object entry is captured as `isObject:false` rather than rejected
 * here, so the pre-pass keeps ownership of every typed error message and the
 * validation order is byte-for-byte what it was before this snapshot existed.
 */
function _snapshotResults(results) {
  const list = Array.isArray(results) ? Array.from(results) : [];
  return Object.freeze(list.map((result) => {
    if (result === null || typeof result !== 'object') {
      return Object.freeze({ isObject: false, operationId: undefined, ok: undefined, error: undefined });
    }
    return Object.freeze({
      isObject: true,
      operationId: result.operationId,
      ok: result.ok,
      error: result.error,
    });
  }));
}

/**
 * Deterministically ordered serialization of a parsed JSON value, for
 * COMPARISON only (round-2 rulings A5/A6). Object keys are sorted
 * recursively so semantically-identical content compares equal regardless
 * of the source object's property insertion order; arrays keep their order
 * (order is significant for arrays) and every element is canonicalized in
 * turn. Never used to rewrite a stored byte — `payload_json` remains
 * immutable once inserted (contract rule 2).
 */
function _canonicalize(value) {
  if (Array.isArray(value)) {
    return `[${value.map(_canonicalize).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${_canonicalize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Compare two payload_json strings by CONTENT, not by byte sequence (round-2
 * ruling A6) — key order in the serialized JSON must never change whether a
 * crash-replay is recognized as identical. Malformed JSON on either side
 * (should not happen — both sides came through `JSON.stringify`) falls back
 * to a raw string comparison rather than throwing out of a comparison helper.
 */
function _payloadsEquivalent(a, b) {
  if (a === b) return true;
  try {
    return _canonicalize(JSON.parse(a)) === _canonicalize(JSON.parse(b));
  } catch (_) {
    return false;
  }
}

function _requireDb(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    _err(CODES.DB_UNAVAILABLE, 'a sqlite database handle with .prepare()/.exec() is required');
  }
  return db;
}

/**
 * Derive an outbox operation's stable, content-deterministic identity.
 * Reuses `src/shared/dedup-key.js`'s pinned F-SEP byte and sha256-hex recipe
 * rather than inventing a second identity scheme (contract rule 3).
 *
 * @param {string[]} parts ordered, already-stable string components
 * @returns {string} `outop1:<sha256 hex>`
 */
function deriveOperationId(parts) {
  if (!Array.isArray(parts)) {
    _err(CODES.IDENTITY_PARTS_INVALID, 'identity parts must be a non-empty array of strings');
  }
  // Snapshot-once: materialize the caller's array before validating it, so the
  // elements that are VALIDATED are byte-identical to the elements that are
  // HASHED. Validating `parts` and then hashing `parts.join(...)` re-read every
  // element and let an index accessor hash something that never passed.
  const owned = Object.freeze(Array.from(parts));
  if (owned.length === 0) {
    _err(CODES.IDENTITY_PARTS_INVALID, 'identity parts must be a non-empty array of strings');
  }
  for (const part of owned) {
    if (typeof part !== 'string' || part.length === 0) {
      _err(CODES.IDENTITY_PARTS_INVALID, 'every identity part must be a non-empty string');
    }
    if (part.includes(F_SEP)) {
      _err(CODES.IDENTITY_PARTS_INVALID, 'identity part contains the pinned F-SEP byte');
    }
  }
  const digest = crypto.createHash('sha256').update(owned.join(F_SEP), 'utf8').digest('hex');
  return OPERATION_ID_PREFIX + digest;
}

/**
 * Enqueue one outbox operation INSIDE the caller's already-open transaction
 * (contract rule 1 — this function never opens or commits a transaction of
 * its own; it is called from within `observations.js`'s existing
 * `BEGIN IMMEDIATE` block).
 *
 * @param {object} db                     open sqlite handle
 * @param {object} input
 * @param {string} input.tableName        must pass `never-publish.assertPublishable`
 * @param {string} input.rowId            the local row id this op describes
 * @param {string} input.opKind           e.g. 'insert' | 'update_superseded_by'
 * @param {object} input.payload          JSON-serializable, immutable once stored
 * @param {string[]} input.identityParts  fed to `deriveOperationId`
 * @param {string}  [input.parentOperationId] informational lineage only
 * @param {string}  [input.origin='local'] 'local' | 'cloud'
 * @param {string}  input.now             receiver-clock instant for created_at
 * @returns {{ok:true, enqueued:boolean, operationId:string, seq:number|null, reason?:string}}
 */
function enqueueOperation(db, input = {}) {
  _requireDb(db);
  // Snapshot-once (2.11-F1 finding 1). Every caller property is read here and
  // nowhere else; `input` is not touched again below this line.
  const snap = _snapshotEnqueueInput(input);
  const origin = snap.origin;

  // Rule 9: cloud-origin rows never enqueue. This is the echo-suppression
  // seam 2.13 depends on — a row applied locally because it arrived FROM the
  // cloud must not generate an outbox operation that would publish it right
  // back. Checked first and unconditionally: no never-publish check, no
  // identity derivation, no table touch.
  if (origin === 'cloud') {
    return { ok: true, enqueued: false, operationId: null, seq: null, reason: 'cloud_origin' };
  }
  if (origin !== 'local') {
    _err(CODES.PAYLOAD_INVALID, `origin must be "local" or "cloud", got "${String(origin)}"`);
  }

  // Rule 8: fail-closed never-publish consult. Throws a typed error for
  // anything not explicitly permitted.
  assertPublishable(snap.tableName);

  if (typeof snap.rowId !== 'string' || snap.rowId === '') {
    _err(CODES.PAYLOAD_INVALID, 'rowId must be a non-empty string');
  }
  if (typeof snap.opKind !== 'string' || snap.opKind === '') {
    _err(CODES.PAYLOAD_INVALID, 'opKind must be a non-empty string');
  }
  if (snap.payload === undefined || snap.payload === null || typeof snap.payload !== 'object') {
    _err(CODES.PAYLOAD_INVALID, 'payload must be an object');
  }
  if (typeof snap.now !== 'string' || snap.now === '') {
    _err(CODES.PAYLOAD_INVALID, 'now (receiver clock) is required');
  }

  let payloadJson;
  try {
    payloadJson = JSON.stringify(snap.payload);
  } catch (e) {
    _err(CODES.PAYLOAD_INVALID, `payload is not JSON-serializable: ${e.message}`);
  }
  // Rule from §4: an oversized payload is refused with a typed error rather
  // than truncated — silently truncating would corrupt an immutable,
  // content-addressed record.
  if (Buffer.byteLength(payloadJson, 'utf8') > MAX_PAYLOAD_BYTES) {
    _err(
      CODES.PAYLOAD_TOO_LARGE,
      `outbox payload is ${Buffer.byteLength(payloadJson, 'utf8')} bytes, exceeding the ${MAX_PAYLOAD_BYTES}-byte bound`,
    );
  }

  const operationId = deriveOperationId(snap.identityParts);
  const parentOperationId = snap.parentOperationId;

  // FU-SY-6 verification round — CONTRACT RULE 1, ENFORCED.
  //
  // The doc comment above has always said this function runs inside the
  // caller's open transaction and never opens one of its own. Nothing checked
  // it. Called without a transaction, SQLite autocommits the INSERT on its own:
  // the local mutation and its outbox operation stop being atomic, and a
  // mutation that fails afterwards leaves a published operation for a row that
  // does not exist — the exact half-applied state rule 1 exists to prevent, and
  // it would be silent. The lineage SELECT immediately below has the same
  // requirement for a different reason: its comment already ASSERTS it "runs
  // inside the caller's own transaction", which is what makes a parent enqueued
  // earlier in that transaction visible to it.
  //
  // `db.isTransaction` is node:sqlite's own signal, the same one
  // observations.js:808 and receipts.js:223 use.
  //
  // PLACED IMMEDIATELY BEFORE THE FIRST DATABASE TOUCH, not at function entry,
  // and the ordering is deliberate: every refusal above this line — cloud
  // origin (rule 9), never-publish (rule 8), and each payload validation —
  // writes nothing and therefore needs no transaction. Checking first would
  // have re-typed a denylist violation as a transaction complaint, turning the
  // loudest refusal in this module into the quietest. Nothing below this line
  // can run without a transaction.
  if (!db.isTransaction) {
    _err(
      CODES.TRANSACTION_REQUIRED,
      'enqueueOperation must be called inside the caller\'s open transaction '
      + '(contract rule 1) but no transaction is active (db.isTransaction is false)',
    );
  }

  // Round-2 ruling A3: validate lineage AT ENQUEUE, fail closed. A
  // parentOperationId that names no existing row would stall the drain
  // permanently with no repair path (reserveBatch would gate it forever) —
  // refusing to create that state is better than curing it. Safe to check
  // here because sync_outbox rows are never deleted (append-only, rule 5)
  // and this runs inside the caller's own transaction (rule 1), so a parent
  // enqueued earlier in the SAME transaction is already visible to this
  // SELECT.
  if (parentOperationId !== null) {
    const parentRow = db.prepare(
      'SELECT operation_id, status FROM sync_outbox WHERE operation_id = ?',
    ).get(parentOperationId);
    if (!parentRow) {
      _err(
        CODES.PARENT_UNKNOWN,
        `parentOperationId ${parentOperationId} names no existing sync_outbox operation — ` +
          'refusing to enqueue an operation with unreachable lineage',
      );
    }
    // 2.11-F1 finding 2. Existence is NOT enough: the parent must still be
    // CAPABLE OF ACKNOWLEDGING. `dead_letter` is terminal and absorbing
    // (round-2 ruling R1), so a dead-lettered parent can never become acked;
    // and the dead-letter cascade (R2(b)) only reaches descendants that exist
    // AT CASCADE TIME, so a child enqueued afterwards misses it entirely. Such
    // a child would sit pending forever: `reserveBatch` gates it on an acked
    // parent, it can never be reserved, can never exhaust its retry bound, and
    // can therefore never appear on the dead-letter surface either.
    //
    // This is the SAME permanently-unreachable-row class the A3 missing-parent
    // check already closed, reachable by a different route. The ruling is the
    // same one: refuse to CREATE the bad state rather than try to cure it
    // afterwards. An `acked` parent is deliberately still accepted — that
    // child is immediately reservable — as are `pending` and `in_flight`
    // parents, which are the ordinary lineage case.
    if (parentRow.status === STATUS.DEAD_LETTER) {
      _err(
        CODES.PARENT_TERMINAL,
        `parentOperationId ${parentOperationId} is already dead_letter (terminal and absorbing) — ` +
          'refusing to enqueue a child that could never be drained, cascaded, or dead-lettered',
      );
    }
  }

  // INSERT OR IGNORE on the UNIQUE(operation_id) index is what makes
  // re-enqueuing the same logical mutation after a crash harmless (rule 3):
  // the second attempt's content-deterministic identity collides with the
  // first and is silently absorbed rather than duplicated.
  const info = db.prepare(`
    INSERT OR IGNORE INTO sync_outbox
      (operation_id, table_name, row_id, op_kind, payload_json, parent_operation_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(operationId, snap.tableName, snap.rowId, snap.opKind, payloadJson, parentOperationId, snap.now);

  const row = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?').get(operationId);

  // Round-2 ruling R5: `deriveOperationId` hashes only `identityParts`, so a
  // caller-supplied identity is not bound to the content it addresses. When
  // the UNIQUE(operation_id) index absorbed this insert (`changes === 0`),
  // distinguish the two reasons that can happen:
  //   - legitimate crash-replay idempotency (rule 3): the stored row's
  //     content-bearing fields MATCH this call's — return enqueued:false
  //     exactly as before, unchanged.
  //   - identity collision: two DIFFERENT mutations share identityParts and
  //     therefore the same operation_id, and INSERT OR IGNORE would silently
  //     drop the second one's content. Loud, typed failure instead.
  if (Number(info.changes) === 0 && row) {
    // Round-2 ruling A5: `parent_operation_id` joins the comparison — it
    // distinguishes drain ORDER (contract rule 4), a first-class guarantee,
    // so two mutations that differ only in lineage are DIFFERENT mutations
    // and must not be silently absorbed into one another.
    // Round-2 ruling A6: payload content is compared, not raw JSON bytes —
    // `_payloadsEquivalent` canonicalizes both sides (sorted keys,
    // recursively) so key-order alone never breaks crash-replay idempotency.
    const storedParent = row.parent_operation_id === undefined ? null : row.parent_operation_id;
    const matches = _payloadsEquivalent(row.payload_json, payloadJson)
      && row.row_id === snap.rowId
      && row.op_kind === snap.opKind
      && row.table_name === snap.tableName
      && storedParent === parentOperationId;
    if (!matches) {
      _err(
        CODES.IDENTITY_COLLISION,
        `identity collision: operation_id ${operationId} is already stored with different content ` +
          '(two different mutations shared identityParts)',
      );
    }
  }

  return {
    ok: true,
    // `changes === 0` means the UNIQUE(operation_id) index absorbed a
    // duplicate insert (rule 3: idempotent re-enqueue after a crash) — the
    // row already existed and nothing new was written.
    enqueued: Number(info.changes) > 0,
    operationId,
    seq: row ? row.seq : null,
  };
}

/**
 * Reserve up to `limit` pending operations, in ascending `seq` order, for
 * delivery. Atomic under `BEGIN IMMEDIATE` (rule 11): either the whole batch
 * is marked `in_flight` or none of it is.
 *
 * Round-2 ruling R2(a): a row whose `parent_operation_id` names a row that is
 * not `acked` is NOT reservable — a child becomes reservable only once its
 * parent is acked. The gate is expressed as a self-join in the SELECT itself
 * (covered by `idx_sync_outbox_status_seq` on the outer scan) rather than
 * filtered in application code, so it composes correctly with `LIMIT`.
 *
 * Round-2 ruling R2: the gating must be OBSERVABLE — a caller must be able to
 * distinguish "nothing reservable yet because parents are pending" from
 * "queue empty". `gatedByParent` reports, database-wide and independent of
 * `limit`, how many pending rows have a parent that is not acked — including
 * a `parent_operation_id` that names a row which does not exist at all (an
 * orphan is reported as blocked, never silently invisible); a caller sees
 * `rows.length === 0 && gatedByParent > 0` and knows the queue is not
 * actually empty, it is blocked.
 *
 * @returns {{batchToken:string, rows:Array, gatedByParent:number}}
 */
function reserveBatch(db, options = {}) {
  _requireDb(db);
  // Snapshot-once (2.11-F1 finding 1): each caller property read exactly once,
  // here. `options` is not touched again below. `limit` in particular must not
  // be validated and then re-read into the SQL LIMIT.
  const source = options !== null && typeof options === 'object' ? options : {};
  const rawLimit = source.limit;
  const now = source.now;
  const rawBatchToken = source.batchToken;

  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : 100;
  if (typeof now !== 'string' || now === '') {
    _err(CODES.PAYLOAD_INVALID, 'now (receiver clock) is required');
  }
  const batchToken = rawBatchToken || crypto.randomUUID();

  db.exec('BEGIN IMMEDIATE');
  try {
    const rows = db.prepare(`
      SELECT o.* FROM sync_outbox o
      LEFT JOIN sync_outbox p ON p.operation_id = o.parent_operation_id
       WHERE o.status = ?
         AND (o.parent_operation_id IS NULL OR p.status = ?)
       ORDER BY o.seq ASC
       LIMIT ?
    `).all(STATUS.PENDING, STATUS.ACKED, limit);

    // LEFT JOIN (not INNER JOIN): a pending row whose parent_operation_id
    // names a row that does NOT exist (an orphan reference) must still count
    // as gated. An INNER JOIN would silently drop that row from the count —
    // rows.length 0 AND gatedByParent 0 is indistinguishable from an empty
    // queue, and the row would wait forever with no observable signal.
    const gatedByParentRow = db.prepare(`
      SELECT COUNT(*) AS n FROM sync_outbox o
      LEFT JOIN sync_outbox p ON p.operation_id = o.parent_operation_id
       WHERE o.status = ?
         AND o.parent_operation_id IS NOT NULL
         AND (p.operation_id IS NULL OR p.status != ?)
    `).get(STATUS.PENDING, STATUS.ACKED);
    const gatedByParent = gatedByParentRow ? Number(gatedByParentRow.n) : 0;

    const mark = db.prepare(`
      UPDATE sync_outbox
         SET status = ?, reserved_at = ?, reserved_by = ?
       WHERE seq = ? AND status = ?
    `);
    for (const row of rows) {
      mark.run(STATUS.IN_FLIGHT, now, batchToken, row.seq, STATUS.PENDING);
    }
    db.exec('COMMIT');
    return {
      batchToken,
      rows: rows.map((row) => ({ ...row, status: STATUS.IN_FLIGHT, reserved_at: now, reserved_by: batchToken })),
      gatedByParent,
    };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* may already be aborted */ }
    throw err;
  }
}

/** Advance the watermark to the highest seq reachable by an unbroken run of
 * terminal (acked or dead_letter) rows starting just after the current
 * watermark. Never optimistic: a gap (a pending/in_flight row) stops the
 * advance at the row before the gap (rule 10). */
function _advanceWatermarkLocked(db, now) {
  const current = db.prepare('SELECT last_drained_seq FROM sync_outbox_watermark WHERE id = 1').get();
  let watermark = current ? current.last_drained_seq : 0;

  const candidates = db.prepare(
    `SELECT seq, status FROM sync_outbox WHERE seq > ? ORDER BY seq ASC`,
  ).all(watermark);
  for (const row of candidates) {
    if (row.status === STATUS.ACKED || row.status === STATUS.DEAD_LETTER) {
      watermark = row.seq;
    } else {
      break;
    }
  }
  db.prepare(
    'UPDATE sync_outbox_watermark SET last_drained_seq = ?, updated_at = ? WHERE id = 1',
  ).run(watermark, now);
  return watermark;
}

/** Current watermark value. */
function getWatermark(db) {
  _requireDb(db);
  const row = db.prepare('SELECT last_drained_seq FROM sync_outbox_watermark WHERE id = 1').get();
  return row ? row.last_drained_seq : 0;
}

/**
 * Round-2 ruling R2(b): when an operation transitions to dead_letter, every
 * descendant (transitively, by `parent_operation_id`) must cascade to
 * dead_letter too, rather than waiting forever behind a parent that will
 * never publish. A descendant already terminal (`acked` or `dead_letter`) is
 * left alone — dead_letter is absorbing (R1) and an acked row is done.
 * Cascaded rows record a `last_error` naming the ancestor so the dead-letter
 * surface explains why, and are NOT charged an attempt (no delivery attempt
 * occurred for them, matching the N2 no-retry-for-non-attempts philosophy).
 * `visited` guards against revisiting a row within one cascade call (there is
 * no legitimate cycle in `parent_operation_id`, but the guard is cheap and
 * makes the traversal provably terminating regardless).
 *
 * Round-2 ruling A4: ITERATIVE, not recursive — an explicit work list (push
 * children, pop until empty) rather than a call-stack frame per generation.
 * A deep-but-acyclic lineage (a legitimate parent-to-child chain thousands of
 * operations long) must not overflow the JS call stack; `visited` still
 * guards against a cyclic or self-referential lineage looping forever. Stays
 * inside the caller's single transaction — no `db.exec` of its own.
 */
function _cascadeDeadLetter(db, ancestorOperationId, now, visited) {
  const childrenStmt = db.prepare(
    'SELECT operation_id, status FROM sync_outbox WHERE parent_operation_id = ?',
  );
  const cascadeUpdate = db.prepare(`
    UPDATE sync_outbox
       SET status = ?, last_error = ?, last_attempt_at = ?, dead_lettered_at = ?,
           reserved_at = NULL, reserved_by = NULL
     WHERE operation_id = ?
  `);

  const worklist = [ancestorOperationId];
  while (worklist.length > 0) {
    const parentOperationId = worklist.pop();
    const children = childrenStmt.all(parentOperationId);
    for (const child of children) {
      if (visited.has(child.operation_id)) continue;
      visited.add(child.operation_id);
      // A child already terminal (acked or dead_letter) is left alone AND
      // its own descendants are not visited from here — matching the
      // original recursive behavior exactly: dead_letter's own cascade
      // already reached them, and an acked child's descendants are not
      // blocked by this ancestor at all.
      if (child.status === STATUS.ACKED || child.status === STATUS.DEAD_LETTER) continue;
      const reason = `cascaded_dead_letter_ancestor:${parentOperationId}`;
      cascadeUpdate.run(STATUS.DEAD_LETTER, reason, now, now, child.operation_id);
      worklist.push(child.operation_id);
    }
  }
}

/**
 * Record the delivery outcome of a reserved batch, atomically (rule 11).
 * Each result transitions its row to a terminal or retryable state; the
 * watermark is then advanced (rule 10) from the SAME transaction, so the
 * watermark can never reflect a commit that was not actually observed.
 *
 * Round-2 ruling R3: results are reservation-bound. `input.batchToken` (the
 * value `reserveBatch` returned) is REQUIRED, and a result may transition a
 * row only when that row's status is `in_flight` AND its `reserved_by`
 * equals the supplied token — otherwise the typed `BATCH_TOKEN_INVALID`
 * error is thrown, refusing results for rows that were never reserved (or
 * were reserved under a different token). A row that is already terminal
 * (`acked` or `dead_letter`) is exempt from the token check and handled by
 * its own idempotent/absorbing guard below — that is the legitimate
 * duplicate-acknowledgement path (rule 7) and must not require a token.
 *
 * Round-2 ruling R1: dead_letter is TERMINAL and ABSORBING. No result of any
 * kind — including `ok: true` — may transition a row out of it. The success
 * branch below carries the SAME dead_letter guard the failure branch already
 * had, three lines below it, symmetrically.
 *
 * @param {object} db
 * @param {object} input
 * @param {string} input.batchToken the token `reserveBatch` returned for the
 *   batch these results belong to (required; rule R3).
 * @param {Array<{operationId:string, ok:boolean, error?:string}>} input.results
 * @param {string} input.now
 * @returns {{acked:number, retried:number, deadLettered:number, watermark:number}}
 */
function recordBatchResults(db, input = {}) {
  _requireDb(db);
  // ---- SNAPSHOT-ONCE (2.11-F1 finding 1) --------------------------------
  // THE defect this unit was frozen on. The shape pre-pass below used to run
  // against the caller's own result objects and the transaction loop then
  // RE-READ the same properties, so a result whose `ok` was an accessor could
  // return one value to validation and another inside the transaction — four
  // property reads were observed on a single call, and a row was acked on a
  // value that never passed validation. Every caller property is now read
  // exactly once, HERE, and `input` is never touched again below this line.
  const source = input !== null && typeof input === 'object' ? input : {};
  const results = _snapshotResults(source.results);
  const now = source.now;
  const suppliedBatchToken = source.batchToken;
  // -----------------------------------------------------------------------
  if (typeof now !== 'string' || now === '') {
    _err(CODES.PAYLOAD_INVALID, 'now (receiver clock) is required');
  }
  if (typeof suppliedBatchToken !== 'string' || suppliedBatchToken === '') {
    _err(
      CODES.BATCH_TOKEN_INVALID,
      'input.batchToken is required — recordBatchResults only accepts results for a reserved batch',
    );
  }
  const batchToken = suppliedBatchToken;

  // Round-2 ruling A1: validate the SHAPE of every result BEFORE any
  // transaction opens. `results` crosses this module's one untrusted input
  // boundary (delivery outcomes are supplied by a caller this module does
  // not control) — a malformed result (a truthy non-boolean `ok`, or a
  // success result that also carries an error) must be refused atomically,
  // never coerced and never allowed to commit part of a batch. Doing this in
  // a pre-pass, before `BEGIN IMMEDIATE`, means nothing can partially commit:
  // either every result in the batch is well-formed, or nothing runs.
  for (const result of results) {
    // `result` is this module's own frozen snapshot entry, never the caller's
    // object; `isObject:false` records that the caller supplied a non-object.
    if (!result.isObject) {
      _err(CODES.RESULT_INVALID, 'each result must be an object');
    }
    if (typeof result.operationId !== 'string' || result.operationId === '') {
      _err(CODES.RESULT_INVALID, 'each result.operationId must be a non-empty string');
    }
    if (typeof result.ok !== 'boolean') {
      _err(
        CODES.RESULT_INVALID,
        `result for ${result.operationId}: ok must be strictly boolean, got ${typeof result.ok} (${String(result.ok)})`,
      );
    }
    if (result.error !== undefined && typeof result.error !== 'string') {
      _err(CODES.RESULT_INVALID, `result for ${result.operationId}: error must be a string when present`);
    }
    if (result.ok === true && typeof result.error === 'string') {
      _err(
        CODES.RESULT_INVALID,
        `result for ${result.operationId}: a success result (ok: true) may not also carry an error`,
      );
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    let acked = 0;
    let retried = 0;
    let deadLettered = 0;

    const readRow = db.prepare('SELECT * FROM sync_outbox WHERE operation_id = ?');
    const toAcked = db.prepare(`
      UPDATE sync_outbox
         SET status = ?, acked_at = ?, last_attempt_at = ?,
             attempt_count = attempt_count + 1,
             first_attempt_at = COALESCE(first_attempt_at, ?)
       WHERE operation_id = ?
    `);
    const toRetry = db.prepare(`
      UPDATE sync_outbox
         SET status = ?, last_error = ?, last_attempt_at = ?,
             attempt_count = attempt_count + 1,
             first_attempt_at = COALESCE(first_attempt_at, ?),
             reserved_at = NULL, reserved_by = NULL
       WHERE operation_id = ?
    `);
    const toDeadLetter = db.prepare(`
      UPDATE sync_outbox
         SET status = ?, last_error = ?, last_attempt_at = ?,
             attempt_count = attempt_count + 1,
             first_attempt_at = COALESCE(first_attempt_at, ?),
             dead_lettered_at = ?
       WHERE operation_id = ?
    `);

    const cascadeVisited = new Set();

    for (const result of results) {
      const row = readRow.get(result.operationId);
      if (!row) continue; // unknown operation id — nothing to transition

      // Terminal rows are exempt from the reservation-token check: dead_letter
      // is absorbing (R1, checked first so it wins over a stale/mismatched
      // token on a row that is done regardless of what this result claims),
      // and an already-acked row is the legitimate idempotent-ack replay
      // (rule 7) which also needs no token.
      if (row.status === STATUS.DEAD_LETTER) continue;
      if (result.ok && row.status === STATUS.ACKED) continue;

      // Round-2 ruling R3: anything else must be a live reservation under
      // THIS batch's token — a row that was never reserved, or was reserved
      // by a different batch, cannot receive a result.
      if (row.status !== STATUS.IN_FLIGHT || row.reserved_by !== batchToken) {
        _err(
          CODES.BATCH_TOKEN_INVALID,
          `operation ${result.operationId} is not reserved under batchToken ${batchToken} ` +
            `(status=${row.status}, reserved_by=${row.reserved_by === null ? 'null' : row.reserved_by})`,
        );
      }

      if (result.ok) {
        toAcked.run(STATUS.ACKED, now, now, now, result.operationId);
        acked += 1;
        continue;
      }

      const nextAttempt = row.attempt_count + 1;
      const reason = typeof result.error === 'string' ? result.error : 'unknown delivery failure';
      if (nextAttempt >= MAX_RETRY_ATTEMPTS) {
        toDeadLetter.run(STATUS.DEAD_LETTER, reason, now, now, now, result.operationId);
        deadLettered += 1;
        cascadeVisited.add(result.operationId);
        _cascadeDeadLetter(db, result.operationId, now, cascadeVisited);
      } else {
        toRetry.run(STATUS.PENDING, reason, now, now, result.operationId);
        retried += 1;
      }
    }

    const watermark = _advanceWatermarkLocked(db, now);
    db.exec('COMMIT');
    return { acked, retried, deadLettered, watermark };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* may already be aborted */ }
    throw err;
  }
}

/**
 * Crash recovery (rule 10). Any row still `in_flight` after an abrupt restart
 * was reserved but never received a recorded delivery result — its outcome is
 * unknown, so it is returned to `pending` rather than assumed delivered.
 * Redelivery is safe because acknowledgement is idempotent (rule 7) and
 * because delivery itself is never assumed to have mutated remote state
 * without a recorded, observed result.
 *
 * Round-2 ruling N2 (director ruled the audit WRONG that this should charge a
 * bounded-retry attempt — it does NOT and must not: no delivery attempt
 * occurred, and charging one would dead-letter healthy work after an
 * unrelated crash). The additive `recovery_count` column is bumped instead —
 * observability only, never consulted by the retry bound.
 */
function recoverInFlight(db, options = {}) {
  _requireDb(db);
  // Snapshot-once (2.11-F1 finding 1).
  const source = options !== null && typeof options === 'object' ? options : {};
  const now = source.now;
  if (typeof now !== 'string' || now === '') {
    _err(CODES.PAYLOAD_INVALID, 'now (receiver clock) is required');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const info = db.prepare(`
      UPDATE sync_outbox
         SET status = ?, reserved_at = NULL, reserved_by = NULL,
             recovery_count = recovery_count + 1
       WHERE status = ?
    `).run(STATUS.PENDING, STATUS.IN_FLIGHT);
    db.exec('COMMIT');
    return { recovered: Number(info.changes) };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* may already be aborted */ }
    throw err;
  }
}

/**
 * Dead-lettered operations, queryable for the IPC read surface (rule 6):
 * identity, table, attempt count, last failure reason, first/last attempt
 * timestamps. Newest first. Never deleted, always readable.
 */
function listDeadLetters(db, options = {}) {
  _requireDb(db);
  // Snapshot-once (2.11-F1 finding 1): `limit` is read once and then bounded,
  // so the value that passes the bound check is the value that reaches SQL.
  const source = options !== null && typeof options === 'object' ? options : {};
  const rawLimit = source.limit;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;
  const rows = db.prepare(`
    SELECT operation_id, table_name, row_id, op_kind, attempt_count, last_error,
           first_attempt_at, last_attempt_at, dead_lettered_at, created_at, recovery_count
      FROM sync_outbox
     WHERE status = ?
     ORDER BY dead_lettered_at DESC, seq DESC
     LIMIT ?
  `).all(STATUS.DEAD_LETTER, limit);
  return rows.map((row) => ({
    operationId: row.operation_id,
    tableName: row.table_name,
    rowId: row.row_id,
    opKind: row.op_kind,
    attemptCount: row.attempt_count,
    lastError: row.last_error,
    firstAttemptAt: row.first_attempt_at,
    lastAttemptAt: row.last_attempt_at,
    deadLetteredAt: row.dead_lettered_at,
    createdAt: row.created_at,
    // Round-2 ruling N2 (additive observability only — never consulted by
    // the retry bound): how many times this operation was found in_flight
    // after an abrupt restart and returned to pending by recoverInFlight.
    recoveryCount: row.recovery_count,
  }));
}

module.exports = {
  CODES,
  STATUS,
  MAX_PAYLOAD_BYTES,
  MAX_RETRY_ATTEMPTS,
  OPERATION_ID_PREFIX,
  OutboxError,
  deriveOperationId,
  enqueueOperation,
  reserveBatch,
  recordBatchResults,
  recoverInFlight,
  getWatermark,
  listDeadLetters,
};
