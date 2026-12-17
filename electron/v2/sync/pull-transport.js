'use strict';

// ---------------------------------------------------------------------------
// pull-transport.js — the client half of Stage 2.13: read cloud observations
// above a server-assigned revision cursor, apply them locally, and suppress
// the echo of this device's own writes.
//
// Governing contracts:
//   * `docs/alpha/INTERNAL-OPERATIONAL-PLAN.md` §2.5 items 3, 6, 7 and 8 — the
//     cursor rule, echo suppression by receipt, and the conflict posture.
//   * `docs/alpha/BREAKDOWN-VALIDATION-AND-AMENDMENTS.md` D1, D2, D6 — the
//     three defects this module is shaped to be immune to.
//   * `docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md` rule 9 — "cloud-origin rows
//     never re-enqueue", the seam 2.11 established and this unit consumes.
//   * `electron/v2/db/schema/044_sync_pull.sql` — the cursor, receipt and
//     quarantine tables this module is the only writer of.
//
// WHAT THIS MODULE DOES NOT DO
//   * IT PERFORMS NO NETWORK I/O AND OPENS NO CONNECTION. The cloud read is a
//     `callPull` function the caller INJECTS. Live Supabase wiring — the
//     client, the session, the URL, HTTP retries — is a LATER SEAM and is
//     deliberately absent: nothing here imports a network library, reads a
//     credential, or knows a hostname.
//   * It does not decide WHEN to pull. There is no timer, no interval and no
//     scheduler in this file; a caller drives each cycle.
//   * IT NEVER WRITES AN OBSERVATION ITSELF. Every applied row goes through
//     `applyCloudObservation` (electron/v2/write-models/observations.js), the
//     ONE trusted cloud-apply seam. This module has no INSERT, no UPDATE and no
//     supersession statement against `observations` — so the conflict table of
//     breakdown v1.3 §2.6 step 5 keeps exactly one implementation.
//   * IT INVENTS NO DEVICE-LOCAL IDENTITY. The cloud shape deliberately drops
//     the local `subject_id`, `platform_key`, `import_run_id`,
//     `supersedes_tombstone`, `synced_at`, `created_at` and the local row id
//     (0005's own column-mapping note says so, verbatim: they "are DROPPED, not
//     smuggled into an unrelated column"). A pulled row therefore CANNOT
//     reconstruct `subject_id` and `platform_key` on its own, and this file
//     refuses to guess them: they come from an injected `resolveSubject` seam
//     the device owns, or from the row if the caller's adapter already attached
//     them, and a row that yields neither is QUARANTINED with a typed reason
//     rather than mapped by invention.
//   * It does not push, drain, retry or dead-letter. `sync_outbox` is
//     electron/v2/sync/outbox.js's table and this module never reads or writes
//     it — the whole point of echo suppression is that a pulled row produces no
//     outbox row at all.
//   * It does not open, close or own a database handle. `db` is a parameter.
//
// -------------------------------------------------------------------------
// THE CURSOR IS SERVER-ASSIGNED (§2.5 item 6, D1)
// -------------------------------------------------------------------------
// Pull is "rows where org matches and server_rev > :last_seen_rev ORDER BY
// server_rev". `server_rev` is allocated by the cloud, inside the ingest
// transaction, from a per-org commit-ordered counter
// (`sync_ingest.allocate_server_rev`, 0005) and stamped by a trigger no client
// role can write. This device only ever COPIES a revision it was handed. There
// is no local counter here, and NO WALL CLOCK IS CONSULTED for any pull
// decision — a locally-derived or clock-derived cursor IS the D1 defect.
//
// -------------------------------------------------------------------------
// ATOMICITY: THE BATCH AND ITS CURSOR COMMIT TOGETHER
// -------------------------------------------------------------------------
// `applyPullBatch` applies every row of a batch AND advances `last_seen_rev`
// inside ONE `BEGIN IMMEDIATE`. There is no window in which the cursor claims
// work that did not commit. A crash mid-pull loses the whole batch, the cursor
// is unmoved, the next cycle re-pulls the same rows, and re-applying them is a
// no-op — so nothing is lost and nothing is applied twice. Advancing the cursor
// in its own transaction (before OR after the apply) would break exactly this
// property and is the single most important thing this module does not do.
//
// The cloud call is awaited OUTSIDE any transaction: SQLite's write lock is
// never held across an `await`.
//
// -------------------------------------------------------------------------
// ECHO SUPPRESSION, IN TWO LAYERS (§2.5 item 7, contract rule 9)
// -------------------------------------------------------------------------
//  1. BY RECEIPT (the cheap layer). A row whose `server_rev` matches a receipt
//     this device holds (electron/v2/sync/receipts.js, written by the push
//     transport's ack path) is OUR OWN write coming back. It is skipped
//     without touching the write model at all.
//  2. BY IDENTITY (the backstop). A row whose device-minted UUID already exists
//     locally has already been applied — whether this device originated it or a
//     previous pull landed it. Applied as a no-op.
// Layer 2 is what makes layer 1 an optimization rather than a correctness
// requirement: if the local receipt is missing (see push-transport.js's ack
// ordering note), the echo is absorbed instead of skipped, and the outcome is
// identical. Nothing in either layer can produce an outbox row: cloud-applied
// rows go through `applyCloudObservation`, which suppresses the enqueue by
// construction, and `enqueueOperation` refuses `origin: 'cloud'`
// unconditionally as a second, independent arm.
//
// LOCAL-ONLY ROWS ARE NOT PART OF THIS (breakdown §63). A row stamped
// `sync_eligibility = 'local_only'` is outside sync entirely: it never
// enqueues, the cloud CHECK refuses it, and it can therefore never come back.
// If one ever DOES arrive it is quarantined, never applied — echo suppression
// must not be the mechanism by which a local-only row acquires a cloud origin.
//
// -------------------------------------------------------------------------
// CONFLICTS (§2.5 item 8, D2, D6)
// -------------------------------------------------------------------------
// Observations are insert-only plus supersession under Option A identity, so
// there is no last-writer-wins here and no clock comparison. A pulled row is
// handed to the write model's conflict table and lands wherever that table puts
// it: an identical replay writes nothing, a strictly higher-quality capture
// supersedes, an equal or lower one is stored subordinate.
//
// D2 — "pulled row with same natural key but different client UUID collides
// locally → cursor wedges forever". Three things make that impossible here:
//   * the NATURAL KEY decides, never the UUID. The write model matches on
//     `dedup_key`, so a cloud row whose cell already exists locally is disposed
//     by the conflict table and never creates a second live row;
//   * THE CLOUD UUID IS ADOPTED. When the row IS new to this device it is
//     inserted under the cloud's own `sync_id` (via the write model's public
//     `newId` minter) rather than under a freshly minted local UUID — so the
//     same logical row carries the same id everywhere, and a later re-delivery
//     is recognizable by identity at all;
//   * one bad row can never stall the cursor: every apply runs inside its own
//     SAVEPOINT, and any refusal quarantines the row and advances past it.
//
// -------------------------------------------------------------------------
// WHICH REFUSALS MOVE THE CURSOR, AND WHY (round-2 review)
// -------------------------------------------------------------------------
// Quarantine has two classes, and the difference is whether the row's revision
// is a coordinate in THIS org's stream:
//
//   ADVANCES — the row is provably in-org at a known revision, and this device
//     simply cannot use it: the write model refused it, it carries no client
//     UUID to adopt, its own accessors raised, it is soft-deleted, it is
//     incomplete, its subject cannot be resolved. Skipping it loses exactly
//     that row, visibly, and the page keeps moving.
//
//   HOLDS — the row cannot be proven to belong to this org's stream at all: a
//     foreign `org_id`, an absent one, an unreadable revision, or a caller that
//     named no org. Its number is not a position in this cursor's sequence, so
//     advancing to it would skip real rows that are never offered again.
//
// The asymmetry is deliberate: the first class trades one visible row for
// forward progress; the second refuses to trade invisible rows for it. A page
// of nothing but the second class therefore stalls — loudly, in the quarantine
// ledger — rather than silently losing evidence.
// ---------------------------------------------------------------------------

const { applyCloudObservation } = require('../write-models/observations');
const { UNSCOPED_ORG_KEY, orgKeyFor, receiptedRevs } = require('./receipts');

/** Default rows requested per cloud call. */
const DEFAULT_PULL_LIMIT = 500;

/**
 * PACING. One `pullObservations` call performs at most `maxBatches` cloud
 * calls and then returns; there is no timer here, for the same reason
 * push-transport.js has none — the caller owns the app's scheduling.
 */
const DEFAULT_MAX_BATCHES = 1;

/** The eligibility value that means "this row must never leave its device". */
const SYNC_ELIGIBILITY_LOCAL_ONLY = 'local_only';

class PullTransportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PullTransportError';
    this.code = code;
  }
}

const CODES = Object.freeze({
  // Thrown — the pull cycle cannot start or cannot continue. In every one of
  // these cases the cursor is UNMOVED and nothing has been applied.
  DB_UNAVAILABLE: 'E_PULL_DB_UNAVAILABLE',
  OPTIONS_INVALID: 'E_PULL_OPTIONS_INVALID',
  CALL_REQUIRED: 'E_PULL_CALL_REQUIRED',
  TRANSACTION_REQUIRED: 'E_PULL_TRANSACTION_REQUIRED',
  // The injected cloud read threw. Revocation, an expired session and a dropped
  // connection all arrive here; the cause is preserved on `error.cause`.
  PULL_FAILED: 'E_PULL_FAILED',
  // The injected cloud read resolved to something that is not a row array.
  RESULT_MALFORMED: 'E_PULL_RESULT_MALFORMED',
});

/**
 * The typed reasons a single row is quarantined. Each is recorded verbatim in
 * `sync_pull_quarantine.reason_code` alongside the row's payload, so the
 * refusal is enumerable and explains itself — the same honesty bar 043's
 * dead-letter surface sets for the push half.
 */
const QUARANTINE_REASONS = Object.freeze({
  ROW_MALFORMED: 'E_PULL_ROW_MALFORMED',
  REV_INVALID: 'E_PULL_REV_INVALID',
  ROW_INCOMPLETE: 'E_PULL_ROW_INCOMPLETE',
  SUBJECT_UNRESOLVED: 'E_PULL_SUBJECT_UNRESOLVED',
  LOCAL_ONLY_REFUSED: 'E_PULL_LOCAL_ONLY_REFUSED',
  DELETE_UNSUPPORTED: 'E_PULL_DELETE_UNSUPPORTED',
  APPLY_REFUSED: 'E_PULL_APPLY_REFUSED',
  // Round-2 finding 1: a row belonging to another org, or to no provable org.
  // The ONE reason that does NOT advance the cursor — see the ORG SCOPE GATE.
  ORG_MISMATCH: 'E_PULL_ORG_MISMATCH',
  // Round-2 finding 2: a row with no device-minted client UUID to adopt.
  SYNC_ID_MISSING: 'E_PULL_SYNC_ID_MISSING',
  // Round-2 finding 5: a row whose own property accessors raised.
  ROW_UNREADABLE: 'E_PULL_ROW_UNREADABLE',
});

function _err(code, message, cause) {
  const error = new PullTransportError(code, message);
  if (cause !== undefined) error.cause = cause;
  throw error;
}

/** What a caught value is called when it cannot be printed at all. */
const UNPRINTABLE_THROWN = 'unprintable thrown value';

// ---------------------------------------------------------------------------
// A CAUGHT VALUE MUST NEVER THROW AGAIN DURING ITS OWN REFUSAL (round-3 F3-1)
//
// Every refusal in this module explains itself, and every explanation used to
// read `(error && error.message) || String(error)` straight off the caught
// value. But a `throw` may carry ANY value, and a thrown value is exactly as
// foreign as the cloud rows this file already snapshots defensively:
//
//   * `error.message` may be an OWN ACCESSOR that raises;
//   * `String(error)` may raise too — a null-prototype object has no
//     `toString`, and a `toString`/`Symbol.toPrimitive` the value defines can
//     raise by construction.
//
// When both raise inside `_unreadableRow`, the SECOND raise escapes the
// quarantine machinery altogether: nothing is recorded, the cursor is unmoved,
// and the same page is offered again on every subsequent cycle. That is the
// permanent wedge quarantine exists to prevent, reached through quarantine's
// own error reporting — the one door it could not see.
//
// So description is a total function. It never raises, and when it can learn
// nothing it says so with a fixed literal rather than propagating the failure.
// ---------------------------------------------------------------------------

/** Describe a caught value for a refusal message. NEVER raises. */
function _describeThrown(error) {
  try {
    const message = error && error.message;
    if (message) return String(message);
  } catch (_) { /* an own `message` accessor raised — fall through */ }
  try {
    const text = String(error);
    if (text) return text;
  } catch (_) { /* `String()` raised (null prototype, hostile toString) */ }
  return UNPRINTABLE_THROWN;
}

/** Read a caught value's typed code for a refusal message. NEVER raises. */
function _describeThrownCode(error) {
  try {
    const code = error && error.code;
    if (code) return String(code);
  } catch (_) { /* an own `code` accessor raised — fall through */ }
  return 'E_UNKNOWN';
}

function _requireDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    _err(CODES.DB_UNAVAILABLE, 'a SQLite database handle is required');
  }
}

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

// ---------------------------------------------------------------------------
// SNAPSHOT-ONCE DISCIPLINE
//
// The convention outbox.js, outbox-preflight.js, push-transport.js and
// receipts.js all document under their own headings. Every exported function
// reads each property of its caller-supplied input EXACTLY ONCE, at entry, into
// a plain frozen snapshot, and then uses only that snapshot.
//
// It matters twice over here, because there are TWO untrusted input surfaces:
// the caller's `options`, and THE CLOUD ROWS — foreign data returned by an
// injected function, which may be exotic objects with accessors. `_snapshotRow`
// reads each field of each row exactly once, so the value this module VALIDATES
// is provably the value it APPLIES, the value it counts, and (for a refusal)
// the value it writes into the quarantine payload.
//
// Only structures this module CONSTRUCTS are frozen. The caller's database
// handle and its `callPull` / `resolveSubject` functions are never frozen:
// freezing an object the caller still owns would be a mutation of caller state,
// not a defense of ours.
// ---------------------------------------------------------------------------

function _snapshotPullOptions(options) {
  const source = options !== null && typeof options === 'object' ? options : {};
  return Object.freeze({
    callPull: source.callPull,
    orgId: source.orgId,
    now: source.now,
    limit: source.limit,
    maxBatches: source.maxBatches,
    resolveSubject: source.resolveSubject,
  });
}

function _snapshotBatchInput(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const rows = source.rows;
  return Object.freeze({
    rows: Array.isArray(rows) ? _snapshotRows(rows) : null,
    orgId: source.orgId,
    now: source.now,
    resolveSubject: source.resolveSubject,
    manageTransaction: source.manageTransaction,
  });
}

/**
 * Snapshot the whole page, ONE ROW AT A TIME, so a hostile row cannot take the
 * page down with it (round-2 finding 5).
 *
 * The snapshot necessarily runs BEFORE the batch transaction opens — it is what
 * decides which rows there are to apply. That made it the one place in this
 * module where a raise could escape past the quarantine machinery entirely: a
 * pulled row with a throwing accessor produced a RAW, untyped throw out of
 * `applyPullBatch` and out of `pullObservations`, with nothing recorded and the
 * cursor unmoved — so the very same page came back on the next cycle and threw
 * again, forever. That is the wedge quarantine exists to prevent, reached
 * through the one door quarantine could not see.
 *
 * Each element access AND each element snapshot is therefore guarded
 * individually. An unreadable row becomes an ordinary quarantine candidate the
 * batch loop disposes of like any other, and its neighbours still apply.
 *
 * The CONTAINER's own `length` and index reads are guarded once, around the
 * loop: if the array itself is hostile there is no page to speak of, and the
 * caller gets a typed batch-level refusal with the cursor unmoved.
 */
function _snapshotRows(rows) {
  const snapshots = [];
  try {
    const count = rows.length;
    for (let index = 0; index < count; index += 1) {
      let element;
      try {
        element = rows[index];
      } catch (error) {
        snapshots.push(_unreadableRow(undefined, undefined, error));
        continue;
      }
      snapshots.push(_snapshotRow(element));
    }
  } catch (error) {
    _err(
      CODES.RESULT_MALFORMED,
      `the pulled page could not be enumerated: ${_describeThrown(error)}`,
      error,
    );
  }
  return Object.freeze(snapshots);
}

/**
 * Read ONE OWN property, or `undefined` when the object does not itself carry
 * it. A plain `row.key` read walks the prototype chain, so a row that merely
 * INHERITS its fields would be treated as if it had stated them. The cloud's
 * rows arrive as `JSON.parse` output, whose every property is own and plain,
 * so nothing legitimate is lost. `hasOwnProperty` is called through
 * `Object.prototype`, never through the row, so a row that defines its own
 * `hasOwnProperty` cannot lie about the answer.
 */
function _own(source, key) {
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

/** The snapshot of a row whose own accessors raised. */
function _unreadableRow(serverRev, orgId, error) {
  return Object.freeze({
    isObject: true,
    readable: false,
    serverRev,
    orgId,
    // GUARDED (round-3 F3-1): the value that raised may itself raise when read.
    readError: _describeThrown(error),
  });
}

/**
 * Snapshot ONE cloud row. Every field is read exactly once.
 *
 * THE ROW SHAPE, stated once. `callPull` resolves to rows in the cloud
 * `public.observations` shape (0004) plus the `server_rev` 0005 stamps:
 *
 *   server_rev, sync_id, dedup_key, capture_seq, subject_kind, subject_ref,
 *   metric_key, period_kind, period_bucket, value, value_kind, absent_reason,
 *   captured_at, collector_kind, collector_id, quality_kind, quality_claimed,
 *   quality_detail, confidence, source_row_ref, sync_eligibility, org_id,
 *   deleted_at
 *
 * `subject_type` is accepted as an alias of `subject_kind` — they are the same
 * concept under 0004's name and 042's name, and a caller's adapter may hand
 * back either. `subject_id` and `platform_key` are read if present but are NOT
 * part of the cloud shape (see the header): they normally arrive from the
 * injected `resolveSubject` seam.
 */
function _snapshotRow(row) {
  if (row === null || typeof row !== 'object') {
    return Object.freeze({ isObject: false, readable: false, serverRev: undefined, orgId: undefined });
  }

  // ---- THE TWO ATTRIBUTION FIELDS, each in its OWN guard. -----------------
  // `server_rev` says where in a revision stream the row sits; `org_id` says
  // WHOSE stream that is. Together they are what lets the batch loop decide
  // whether the cursor may move past a row it cannot otherwise read. Reading
  // them separately is the same trick push-transport.js plays with `op_id`:
  // an outcome that cannot be read at all can still be refused BY NAME.
  let serverRev;
  let orgId;
  try { serverRev = _own(row, 'server_rev'); } catch (_) { serverRev = undefined; }
  try { orgId = _own(row, 'org_id'); } catch (_) { orgId = undefined; }

  try {
    const hasSubjectKind = Object.prototype.hasOwnProperty.call(row, 'subject_kind');
    return Object.freeze({
      isObject: true,
      readable: true,
      serverRev,
      orgId,
      syncId: _own(row, 'sync_id'),
      dedupKey: _own(row, 'dedup_key'),
      captureSeq: _own(row, 'capture_seq'),
      subjectType: hasSubjectKind ? _own(row, 'subject_kind') : _own(row, 'subject_type'),
      subjectRef: _own(row, 'subject_ref'),
      subjectId: _own(row, 'subject_id'),
      platformKey: _own(row, 'platform_key'),
      metricKey: _own(row, 'metric_key'),
      periodKind: _own(row, 'period_kind'),
      periodBucket: _own(row, 'period_bucket'),
      value: _own(row, 'value'),
      valueKind: _own(row, 'value_kind'),
      absentReason: _own(row, 'absent_reason'),
      capturedAt: _own(row, 'captured_at'),
      collectorKind: _own(row, 'collector_kind'),
      collectorId: _own(row, 'collector_id'),
      qualityKind: _own(row, 'quality_kind'),
      qualityClaimed: _own(row, 'quality_claimed'),
      qualityDetail: _own(row, 'quality_detail'),
      confidence: _own(row, 'confidence'),
      sourceRowRef: _own(row, 'source_row_ref'),
      syncEligibility: _own(row, 'sync_eligibility'),
      deletedAt: _own(row, 'deleted_at'),
    });
  } catch (error) {
    return _unreadableRow(serverRev, orgId, error);
  }
}

/**
 * Is this row PROVABLY a row of the org the caller asked for? (round-2 f1)
 *
 * `server_rev` is allocated PER ORG — `sync_ingest.allocate_server_rev(p_org_id)`
 * counts from `sync_ingest.org_server_rev`, keyed by org. Revision 100 of org-b
 * is therefore not a coordinate in org-a's stream at all; it is a number from a
 * different sequence that happens to be spelled the same way. Letting one move
 * org-a's cursor to 100 skips EVERY unapplied org-a row between the cursor and
 * 100 — permanently, because the cursor only moves forward. That is the whole
 * severity of the finding: the bad row was applied (visible, fixable), but the
 * rows it silently skipped were not (invisible, unfixable).
 *
 * FAIL-CLOSED. Proof requires the caller to have named an org AND the row to
 * carry exactly that string. A row with no `org_id`, a row whose `org_id` is
 * not a string, and every row seen by a caller that named no org are all
 * unprovable and all refused. RLS and `live-callers.js`'s own
 * `org_id=eq.<orgId>` filter should mean this never fires; this is the
 * defense-in-depth arm, and `sync-driver.js` already refuses an unscoped pull
 * for exactly the same reason.
 */
function _rowIsProvablyInOrg(rowOrgId, requestedOrgId) {
  if (!_nonEmptyString(requestedOrgId)) return false;
  return typeof rowOrgId === 'string' && rowOrgId === requestedOrgId;
}

/**
 * Coerce a cloud integer (`bigint` in Postgres, which a driver may hand back as
 * a number, a BigInt or a decimal string) to a JS safe integer, or `undefined`
 * when it is not one. NEVER rounds and never guesses: a value that is not an
 * exact integer is refused by the caller rather than silently truncated.
 */
function _safeInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined;
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : undefined;
  }
  if (typeof value === 'string' && /^-?[0-9]+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function _nullableText(value) {
  return _nonEmptyString(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

/**
 * The org's current `last_seen_rev`. A missing row reads as 0 — the correct
 * "never pulled" answer — so no migration seeds a sentinel it cannot know.
 */
function readCursor(db, input = {}) {
  _requireDb(db);
  const source = input !== null && typeof input === 'object' ? input : {};
  const orgKey = orgKeyFor(source.orgId);
  const row = db.prepare('SELECT last_seen_rev FROM sync_pull_cursor WHERE org_key = ?').get(orgKey);
  return row ? Number(row.last_seen_rev) : 0;
}

/**
 * Advance the cursor. STRICTLY FORWARD: the `WHERE ... < ?` clause on the
 * update makes a regression physically impossible even if a caller passed a
 * smaller value, so an out-of-order cloud page can never rewind the device past
 * work it already applied.
 *
 * Private on purpose — the ONLY caller is `applyPullBatch`, inside the same
 * transaction as the rows it accounts for.
 */
function _advanceCursorLocked(db, orgKey, rev, now) {
  db.prepare(`
    INSERT INTO sync_pull_cursor (org_key, last_seen_rev, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT (org_key) DO UPDATE
       SET last_seen_rev = excluded.last_seen_rev,
           updated_at    = excluded.updated_at
     WHERE sync_pull_cursor.last_seen_rev < excluded.last_seen_rev
  `).run(orgKey, rev, now);
}

// ---------------------------------------------------------------------------
// Quarantine
// ---------------------------------------------------------------------------

/**
 * Record a refused row and MOVE ON. The payload written is this module's own
 * snapshot, not the caller's object: what is preserved is exactly what was
 * decided on, and a hostile accessor cannot make the ledger disagree with the
 * refusal.
 */
function _quarantineLocked(db, orgKey, snapshot, reasonCode, detail, now) {
  let payloadJson;
  try {
    payloadJson = JSON.stringify(snapshot, (key, value) => (typeof value === 'bigint' ? String(value) : value));
  } catch (error) {
    payloadJson = null;
  }
  if (typeof payloadJson !== 'string') {
    payloadJson = JSON.stringify({ unserializable: true, note: 'the pulled row could not be serialized' });
  }
  const rev = _safeInteger(snapshot && snapshot.serverRev) ?? null;

  // DEDUPLICATED, because one class of refusal REPEATS (round-2 finding 1).
  // Every other reason advances the cursor past its row, so that row is never
  // offered again and its ledger entry is naturally unique. An ORG_MISMATCH
  // deliberately does NOT advance, so the same page returns every cycle — and
  // an append-only insert would grow the ledger without bound while adding no
  // information. The ledger records the FACT of a distinct refusal; the
  // batch summary's `quarantined` counter still counts every occurrence, so a
  // caller watching a stalled cursor still sees the loop.
  //
  // The identity of "the same refusal" is (org, reason, revision, payload).
  // `IS` rather than `=` on the revision so a NULL matches a NULL — SQLite's
  // null-safe comparison, which plain `=` would answer NULL for.
  const existing = db.prepare(`
    SELECT id FROM sync_pull_quarantine
     WHERE org_key = ? AND reason_code = ? AND server_rev IS ? AND payload_json = ?
     LIMIT 1
  `).get(orgKey, reasonCode, rev, payloadJson);
  if (existing) return;

  db.prepare(`
    INSERT INTO sync_pull_quarantine
      (org_key, server_rev, reason_code, reason_detail, payload_json, quarantined_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(orgKey, rev, reasonCode, detail, payloadJson, now);
}

/**
 * The IPC-ready read of the quarantine ledger — plain data, newest first, with
 * everything a renderer needs to explain one refusal without a second lookup.
 * Mirrors `listDeadLetters` (outbox.js) in shape and in intent.
 */
function listQuarantine(db, input = {}) {
  _requireDb(db);
  const source = input !== null && typeof input === 'object' ? input : {};
  const requested = source.limit;
  const orgKey = orgKeyFor(source.orgId);
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 500) : 100;
  const rows = db.prepare(`
    SELECT id, org_key, server_rev, reason_code, reason_detail, payload_json, quarantined_at
      FROM sync_pull_quarantine
     WHERE org_key = ?
     ORDER BY quarantined_at DESC, id DESC
     LIMIT ?
  `).all(orgKey, limit);
  return rows.map((row) => ({
    id: Number(row.id),
    orgKey: row.org_key,
    serverRev: row.server_rev === null ? null : Number(row.server_rev),
    reasonCode: row.reason_code,
    reasonDetail: row.reason_detail,
    payloadJson: row.payload_json,
    quarantinedAt: row.quarantined_at,
  }));
}

// ---------------------------------------------------------------------------
// Cloud row → local draft
// ---------------------------------------------------------------------------

/**
 * Map ONE snapshotted cloud row onto the draft `applyCloudObservation` accepts,
 * or refuse it with a typed quarantine reason.
 *
 * WHAT IS DELIBERATELY NOT PASSED. `received_at`, `capture_seq`,
 * `superseded_by`, `supersedes_tombstone` and `created_at` are RECEIVER-OWNED
 * and the write model rejects a draft that asserts any of them. That is the
 * correct posture for a pulled row too:
 *   * `received_at` is THIS device's clock (D4), supplied as the caller's
 *     `now`, never the cloud's;
 *   * `capture_seq` is the LOCAL chain position for this cell — the cloud's own
 *     sequence describes the cloud's chain and the two are allowed to differ;
 *   * `superseded_by` names a CLOUD row id that is meaningless locally; the
 *     write model's conflict table decides supersession from the local chain.
 *
 * @param {object} snapshot a `_snapshotRow` result
 * @param {*} resolved the (already snapshotted) `resolveSubject` answer, or null
 * @returns {{ok:true, draft:object}|{ok:false, reasonCode:string, detail:string}}
 */
function buildLocalDraft(snapshot, resolved) {
  if (!snapshot || snapshot.isObject !== true) {
    return { ok: false, reasonCode: QUARANTINE_REASONS.ROW_MALFORMED, detail: 'the pulled row is not an object' };
  }

  // A cloud soft-delete has no local expression: `observations` is append-only
  // with supersession and carries no deleted_at (042). Refusing VISIBLY is the
  // honest answer — silently ignoring it would let a deletion disappear.
  if (snapshot.deletedAt !== undefined && snapshot.deletedAt !== null && snapshot.deletedAt !== '') {
    return {
      ok: false,
      reasonCode: QUARANTINE_REASONS.DELETE_UNSUPPORTED,
      detail: 'the cloud row is soft-deleted and the local observations table has no delete path (042 is append-only)',
    };
  }

  // Breakdown §63 / contract §5.1. A local_only row is outside sync entirely
  // and the cloud's own CHECK forbids storing one, so this can only fire on a
  // corrupted or hostile page. It is refused BEFORE anything is applied, so
  // echo suppression can never be the path by which a local_only row acquires
  // a cloud origin.
  if (snapshot.syncEligibility === SYNC_ELIGIBILITY_LOCAL_ONLY) {
    return {
      ok: false,
      reasonCode: QUARANTINE_REASONS.LOCAL_ONLY_REFUSED,
      detail: 'a local_only row may never be published and may never be pulled back (breakdown §63)',
    };
  }

  const subjectType = _nullableText(resolved && resolved.subjectType) || _nullableText(snapshot.subjectType);
  const subjectId = _nullableText(resolved && resolved.subjectId) || _nullableText(snapshot.subjectId);
  const platformKey = _nullableText(resolved && resolved.platformKey) || _nullableText(snapshot.platformKey);

  const missingIdentity = [];
  if (!subjectType) missingIdentity.push('subject_type');
  if (!subjectId) missingIdentity.push('subject_id');
  if (!platformKey) missingIdentity.push('platform_key');
  if (missingIdentity.length > 0) {
    return {
      ok: false,
      reasonCode: QUARANTINE_REASONS.SUBJECT_UNRESOLVED,
      detail:
        `the cloud shape carries no device-local ${missingIdentity.join(', ')} and the resolveSubject seam ` +
        'supplied none — this module invents no mapping (0005 drops these columns by design)',
    };
  }

  const missing = [];
  if (!_nonEmptyString(snapshot.dedupKey)) missing.push('dedup_key');
  if (!_nonEmptyString(snapshot.subjectRef)) missing.push('subject_ref');
  if (!_nonEmptyString(snapshot.metricKey)) missing.push('metric_key');
  if (!_nonEmptyString(snapshot.capturedAt)) missing.push('captured_at');
  if (!_nonEmptyString(snapshot.collectorKind)) missing.push('collector_kind');
  if (!_nonEmptyString(snapshot.qualityKind)) missing.push('quality_kind');
  if (!_nonEmptyString(snapshot.sourceRowRef)) missing.push('source_row_ref');
  if (missing.length > 0) {
    return {
      ok: false,
      reasonCode: QUARANTINE_REASONS.ROW_INCOMPLETE,
      detail: `the pulled row is missing required column(s): ${missing.join(', ')}`,
    };
  }

  let value = null;
  if (snapshot.value !== undefined && snapshot.value !== null) {
    const parsed = _safeInteger(snapshot.value);
    if (parsed === undefined) {
      return {
        ok: false,
        reasonCode: QUARANTINE_REASONS.ROW_INCOMPLETE,
        detail: `value must be an exact integer or null, got ${typeof snapshot.value} (${String(snapshot.value)})`,
      };
    }
    value = parsed;
  }

  return {
    ok: true,
    draft: {
      dedup_key: snapshot.dedupKey,
      subject_type: subjectType,
      subject_id: subjectId,
      subject_ref: snapshot.subjectRef,
      platform_key: platformKey,
      metric_key: snapshot.metricKey,
      org_id: _nullableText(snapshot.orgId),
      period_kind: _nullableText(snapshot.periodKind),
      period_bucket: _nullableText(snapshot.periodBucket),
      value,
      value_kind: _nullableText(snapshot.valueKind),
      absent_reason: _nullableText(snapshot.absentReason),
      captured_at: snapshot.capturedAt,
      collector_kind: snapshot.collectorKind,
      collector_id: _nullableText(snapshot.collectorId),
      quality_kind: snapshot.qualityKind,
      quality_claimed: _nullableText(snapshot.qualityClaimed),
      quality_detail: _nullableText(snapshot.qualityDetail),
      confidence: typeof snapshot.confidence === 'number' ? snapshot.confidence : null,
      source_row_ref: snapshot.sourceRowRef,
      sync_eligibility: _nullableText(snapshot.syncEligibility),
    },
  };
}

/** Snapshot the `resolveSubject` answer — each field read exactly once. */
function _snapshotResolved(resolved) {
  if (resolved === null || typeof resolved !== 'object') return null;
  return Object.freeze({
    subjectType: resolved.subjectType,
    subjectId: resolved.subjectId,
    platformKey: resolved.platformKey,
  });
}

// ---------------------------------------------------------------------------
// The atomic batch apply
// ---------------------------------------------------------------------------

/**
 * Apply ONE page of cloud rows and advance the cursor, ATOMICALLY.
 *
 * SYNCHRONOUS by design. Nothing in this function awaits, so the write
 * transaction it opens is never held across the network seam.
 *
 * @param {object} db
 * @param {object} input
 * @param {Array} input.rows        cloud rows, ascending by `server_rev`
 * @param {string} [input.orgId]
 * @param {string} input.now        the RECEIVER clock, caller-supplied
 * @param {Function} [input.resolveSubject]  device-local identity seam:
 *   `(rowSnapshot) => {subjectType?, subjectId, platformKey} | null`
 * @param {boolean} [input.manageTransaction=true]  false asserts the caller
 *   already owns an open transaction. This is what lets a test reproduce a
 *   crash before commit exactly — open a transaction, apply, then ROLLBACK
 *   instead of COMMIT — without a test-only hook existing in this file.
 * @returns {{applied:number, echoesSkipped:number, quarantined:number,
 *            noops:number, received:number, outOfOrder:number, newCursor:number}}
 */
function applyPullBatch(db, input = {}) {
  _requireDb(db);
  const snapshot = _snapshotBatchInput(input);

  if (snapshot.rows === null) {
    _err(CODES.OPTIONS_INVALID, 'input.rows must be an array');
  }
  if (!_nonEmptyString(snapshot.now)) {
    _err(CODES.OPTIONS_INVALID, 'input.now (receiver clock) is required');
  }
  if (snapshot.resolveSubject !== undefined && typeof snapshot.resolveSubject !== 'function') {
    _err(CODES.OPTIONS_INVALID, 'input.resolveSubject must be a function when supplied');
  }
  const orgKey = orgKeyFor(snapshot.orgId);
  const now = snapshot.now;

  const manage = snapshot.manageTransaction !== false;
  if (!manage && !db.isTransaction) {
    _err(
      CODES.TRANSACTION_REQUIRED,
      'input.manageTransaction is false but no transaction is active (db.isTransaction is false) — ' +
        'the batch apply and the cursor advance must commit together',
    );
  }

  const summary = {
    applied: 0,
    echoesSkipped: 0,
    quarantined: 0,
    noops: 0,
    received: snapshot.rows.length,
    outOfOrder: 0,
    newCursor: 0,
  };

  if (manage) db.exec('BEGIN IMMEDIATE');
  let savepointOpen = false;
  try {
    const startingCursor = readCursor(db, { orgId: snapshot.orgId });
    let highest = startingCursor;
    let lastRev = null;

    // ECHO LAYER 1, asked ONCE for the whole page rather than row by row.
    const revs = [];
    for (const row of snapshot.rows) {
      const rev = row.isObject ? _safeInteger(row.serverRev) : undefined;
      if (rev !== undefined) revs.push(rev);
    }
    const echoed = receiptedRevs(db, { serverRevs: revs, orgId: snapshot.orgId });

    const idExists = db.prepare('SELECT 1 AS hit FROM observations WHERE id = ? LIMIT 1');

    for (const row of snapshot.rows) {
      if (row.isObject !== true) {
        _quarantineLocked(db, orgKey, row, QUARANTINE_REASONS.ROW_MALFORMED, 'the pulled row is not an object', now);
        summary.quarantined += 1;
        continue;
      }

      // A row with no usable revision cannot be accounted for in the cursor at
      // all — it is quarantined and the page's other rows carry the cursor
      // past it.
      const serverRev = _safeInteger(row.serverRev);
      if (serverRev === undefined || serverRev <= 0) {
        _quarantineLocked(
          db, orgKey, row, QUARANTINE_REASONS.REV_INVALID,
          `server_rev must be a positive integer, got ${typeof row.serverRev} (${String(row.serverRev)})`,
          now,
        );
        summary.quarantined += 1;
        continue;
      }

      // =====================================================================
      // THE ORG SCOPE GATE (round-2 finding 1).
      //
      // NOTHING above this line has been allowed to touch `highest`, and that
      // ordering is the entire fix: a revision may only move this org's cursor
      // once the row carrying it is PROVEN to belong to this org's revision
      // stream. A foreign row is quarantined and treated as NOT PART OF THE
      // STREAM — it contributes nothing to the cursor, because the alternative
      // is to skip real rows that will never be offered again.
      //
      // The cost of this choice, stated plainly: a page consisting ONLY of
      // unprovable rows makes no forward progress, and the same page is offered
      // again next cycle. That is deliberate. A stalled cursor is loud,
      // recoverable and loses nothing; an advanced cursor is silent, permanent
      // and loses evidence. The quarantine ledger is deduplicated (see
      // `_quarantineLocked`) so a repeating page leaves ONE row of evidence per
      // distinct refusal rather than one per cycle, and `summary.quarantined`
      // still counts every occurrence so the caller can see the loop.
      // =====================================================================
      if (!_rowIsProvablyInOrg(row.orgId, snapshot.orgId)) {
        _quarantineLocked(
          db, orgKey, row, QUARANTINE_REASONS.ORG_MISMATCH,
          `the row reports org ${JSON.stringify(row.orgId) || 'null'} but this pull is scoped to ` +
          `${JSON.stringify(snapshot.orgId) || 'no org'}; a foreign revision is not a coordinate in ` +
          'this org revision stream and must never advance its cursor',
          now,
        );
        summary.quarantined += 1;
        continue;
      }

      // ---- From here the row is PROVEN in-org, so its revision IS a
      // coordinate in this org's stream and may carry the cursor. -----------
      if (lastRev !== null && serverRev < lastRev) summary.outOfOrder += 1;
      lastRev = serverRev;
      if (serverRev > highest) highest = serverRev;

      // ---- A row whose own accessors raised (round-2 finding 5). It is
      // attributable — its revision and org read cleanly, in their own guards —
      // so it is an ordinary poison row: quarantined, and the cursor advances
      // past it exactly as it does for one the write model refuses. It cannot
      // be applied, because nothing else about it could be read.
      if (row.readable !== true) {
        _quarantineLocked(
          db, orgKey, row, QUARANTINE_REASONS.ROW_UNREADABLE,
          `reading the pulled row raised: ${String(row.readError)}`, now,
        );
        summary.quarantined += 1;
        continue;
      }

      // Already below the cursor: a re-delivery of settled work. Applying it
      // would be a harmless no-op, but skipping is cheaper and equally safe.
      if (serverRev <= startingCursor) {
        summary.noops += 1;
        continue;
      }

      // ---- ECHO LAYER 1 — by receipt (§2.5 item 7). ----------------------
      if (echoed.has(serverRev)) {
        summary.echoesSkipped += 1;
        continue;
      }

      // ---- THE CLIENT UUID IS REQUIRED (round-2 finding 2). ---------------
      // D2's remedy is that a pulled row is applied under the CLOUD's own
      // client UUID, so one logical row carries one identity everywhere and a
      // later re-delivery is recognizable by identity. A row with no usable
      // `sync_id` used to fall through to the write model's default minter and
      // be inserted under a FRESH LOCAL UUID — silently creating exactly the
      // divergence adoption exists to prevent, and one this device could never
      // afterwards recognize as already-applied. There is nothing to adopt, so
      // the row is refused rather than invented. Its revision is in-stream, so
      // the cursor advances past it like any other poison row.
      if (!_nonEmptyString(row.syncId)) {
        _quarantineLocked(
          db, orgKey, row, QUARANTINE_REASONS.SYNC_ID_MISSING,
          `the row carries no client UUID (sync_id=${String(row.syncId)}); there is no identity to ` +
          'adopt, and minting a local one would be the D2 divergence adoption exists to prevent',
          now,
        );
        summary.quarantined += 1;
        continue;
      }

      let resolved = null;
      if (typeof snapshot.resolveSubject === 'function') {
        try {
          resolved = _snapshotResolved(snapshot.resolveSubject(row));
        } catch (error) {
          _quarantineLocked(
            db, orgKey, row, QUARANTINE_REASONS.SUBJECT_UNRESOLVED,
            `resolveSubject threw: ${_describeThrown(error)}`, now,
          );
          summary.quarantined += 1;
          continue;
        }
      }

      const built = buildLocalDraft(row, resolved);
      if (!built.ok) {
        _quarantineLocked(db, orgKey, row, built.reasonCode, built.detail, now);
        summary.quarantined += 1;
        continue;
      }

      // ---- ECHO LAYER 2 — by identity (the backstop). --------------------
      // The device-minted UUID this row carries already exists locally, so this
      // row has already been applied — either this device originated it, or a
      // previous pull landed it. Nothing to do, and crucially NO INSERT that
      // would collide on the primary key and wedge the cursor (D2).
      const syncId = row.syncId;   // proven non-empty by the gate above
      if (idExists.get(syncId)) {
        summary.noops += 1;
        continue;
      }

      // ---- APPLY, inside its own SAVEPOINT. ------------------------------
      // The savepoint is what makes "one poison row can never stall the cursor"
      // true rather than hopeful: a refusal rolls back that row's partial
      // writes and leaves the BATCH transaction alive, so the remaining rows
      // still apply and the cursor still advances past the bad one.
      db.exec('SAVEPOINT pull_row');
      savepointOpen = true;
      try {
        const result = applyCloudObservation(built.draft, {
          db,
          receivedAt: now,
          // D2 ADOPTION: the cloud's own client UUID becomes the local row id
          // when this row is new here, instead of a freshly minted local one.
          // A constant minter is deliberate — the write model re-mints on its
          // retry-once path, and re-minting the SAME id there is exactly right
          // for an idempotent cloud apply. There is no fallback to the write
          // model's own minter: a row with nothing to adopt was refused above
          // (round-2 finding 2), so this minter is never absent.
          newId: () => syncId,
          // The batch transaction is already open and owns the atomicity of
          // apply-plus-cursor; the write model must not open a second one.
          manageTransaction: false,
        });
        db.exec('RELEASE pull_row');
        savepointOpen = false;

        if (result && result.written > 0) summary.applied += 1;
        else summary.noops += 1;
      } catch (error) {
        if (savepointOpen) {
          try { db.exec('ROLLBACK TO pull_row'); db.exec('RELEASE pull_row'); } catch (_) { /* already unwound */ }
          savepointOpen = false;
        }
        _quarantineLocked(
          db, orgKey, row, QUARANTINE_REASONS.APPLY_REFUSED,
          `${_describeThrownCode(error)}: ${_describeThrown(error)}`, now,
        );
        summary.quarantined += 1;
      }
    }

    // THE CURSOR ADVANCE — the last statement before the commit, in the SAME
    // transaction as every row above. Crash anywhere before this line and the
    // whole batch, cursor included, is rolled back.
    if (highest > startingCursor) {
      _advanceCursorLocked(db, orgKey, highest, now);
    }
    summary.newCursor = highest;

    if (manage) db.exec('COMMIT');
    return summary;
  } catch (error) {
    if (manage) {
      try { db.exec('ROLLBACK'); } catch (_) { /* SQLite may have aborted it already */ }
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The pull cycle
// ---------------------------------------------------------------------------

/**
 * Run one pull cycle: read the cursor, ask the cloud for everything above it,
 * apply each page atomically.
 *
 * @param {object} db
 * @param {object} options
 * @param {Function} options.callPull  INJECTED cloud read:
 *   `async ({orgId, lastSeenRev, limit}) => rows` — rows above `lastSeenRev`,
 *   for this org, ORDERED BY `server_rev` ascending.
 * @param {string} [options.orgId]
 * @param {string} options.now         the RECEIVER clock, caller-supplied
 * @param {number} [options.limit=500]
 * @param {number} [options.maxBatches=1]
 * @param {Function} [options.resolveSubject]
 * @returns {Promise<object>} a summary of the cycle
 *
 * FAILURE POSTURE. If `callPull` throws — a revoked device, an expired session,
 * a dropped connection — this function throws `E_PULL_FAILED` with the cause
 * attached, having applied NOTHING from that page and left the cursor exactly
 * where the last COMMITTED page put it. Pages already committed by an earlier
 * iteration stay committed and their cursor stays advanced, which is correct:
 * each page is independently atomic and the cursor never claims uncommitted
 * work.
 */
async function pullObservations(db, options = {}) {
  _requireDb(db);
  const input = _snapshotPullOptions(options);

  if (typeof input.callPull !== 'function') {
    _err(
      CODES.CALL_REQUIRED,
      'options.callPull is required — this module performs no network I/O of its own and the live transport is an injected seam',
    );
  }
  if (!_nonEmptyString(input.now)) {
    _err(CODES.OPTIONS_INVALID, 'options.now (receiver clock) is required');
  }
  if (input.resolveSubject !== undefined && typeof input.resolveSubject !== 'function') {
    _err(CODES.OPTIONS_INVALID, 'options.resolveSubject must be a function when supplied');
  }

  const limit = Number.isInteger(input.limit) && input.limit > 0 ? input.limit : DEFAULT_PULL_LIMIT;
  const maxBatches =
    Number.isInteger(input.maxBatches) && input.maxBatches > 0 ? input.maxBatches : DEFAULT_MAX_BATCHES;

  const summary = {
    batches: 0,
    received: 0,
    applied: 0,
    echoesSkipped: 0,
    quarantined: 0,
    noops: 0,
    outOfOrder: 0,
    newCursor: readCursor(db, { orgId: input.orgId }),
  };

  for (let cycle = 0; cycle < maxBatches; cycle += 1) {
    let rows;
    try {
      // The ONE await that crosses the seam. NO transaction is open here — the
      // write lock is never held across the network call.
      // eslint-disable-next-line no-await-in-loop
      rows = await input.callPull({
        orgId: input.orgId,
        lastSeenRev: summary.newCursor,
        limit,
      });
    } catch (error) {
      _err(
        CODES.PULL_FAILED,
        `the injected cloud read failed: ${_describeThrown(error)}`,
        error,
      );
    }

    if (!Array.isArray(rows)) {
      _err(
        CODES.RESULT_MALFORMED,
        `callPull must resolve to an array of rows, got ${rows === null ? 'null' : typeof rows}`,
      );
    }
    if (rows.length === 0) break;

    const batch = applyPullBatch(db, {
      rows,
      orgId: input.orgId,
      now: input.now,
      resolveSubject: input.resolveSubject,
    });

    summary.batches += 1;
    summary.received += batch.received;
    summary.applied += batch.applied;
    summary.echoesSkipped += batch.echoesSkipped;
    summary.quarantined += batch.quarantined;
    summary.noops += batch.noops;
    summary.outOfOrder += batch.outOfOrder;
    summary.newCursor = batch.newCursor;

    if (rows.length < limit) break;
  }

  return summary;
}

module.exports = {
  CODES,
  QUARANTINE_REASONS,
  DEFAULT_PULL_LIMIT,
  DEFAULT_MAX_BATCHES,
  UNSCOPED_ORG_KEY,
  PullTransportError,
  readCursor,
  listQuarantine,
  buildLocalDraft,
  applyPullBatch,
  pullObservations,
};
