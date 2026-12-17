'use strict';

// ---------------------------------------------------------------------------
// push-transport.js — the client half of Stage 2.12: drain the outbox into the
// cloud ingest RPC and record the per-operation outcomes.
//
// Governing contracts:
//   * `docs/alpha/STAGE-2.11-OUTBOX-CONTRACT-v1.md` — the eleven ruled outbox
//     behaviors this module CONSUMES (it changes none of them).
//   * `docs/alpha/INTERNAL-OPERATIONAL-PLAN.md` §2.5 items 2-5 — the local
//     drain half and the cloud RPC's shape.
//   * `supabase/platform-migrations/0005_ingest_receipts_push.sql` — the RPC
//     this module calls, and the operation/result shapes below are its own.
//   * Owner ruling §1.3 (scraper-origin-only publish) — enforced at ENQUEUE in
//     electron/v2/write-models/observations.js, and defensively here.
//
// WHAT THIS MODULE DOES NOT DO
//   * IT PERFORMS NO NETWORK I/O AND OPENS NO CONNECTION. The cloud call is a
//     `callRpc` function the caller INJECTS. Live Supabase wiring — the client,
//     the session, the URL, retries at the HTTP layer — is a LATER SEAM and is
//     deliberately absent: nothing here imports a network library, reads a
//     credential, or knows a hostname. A caller supplies a function; this
//     module supplies operations and interprets results.
//   * It does not decide WHEN to drain. There is no timer, no interval and no
//     scheduler in this file; a caller drives each cycle. Pacing within one
//     call is bounded by `limit` and `maxBatches` and by nothing else.
//   * It does not mutate `sync_outbox` directly. Every state transition goes
//     through electron/v2/sync/outbox.js, which owns the table and its rules
//     (retry bound, dead-letter cascade, watermark). This module supplies
//     RESULTS; the outbox decides what they mean.
//   * It does not pull, and it holds no cursor. The pull half (2.13) consumes
//     `server_rev` below a commit-order watermark and is a separate unit.
//   * It does not open, close or own a database handle. `db` is a parameter;
//     electron/v2/db/connection.js owns the singleton.
//
// TRANSACTION DISCIPLINE. This module opens NO transaction of its own. The
// outbox's own `BEGIN IMMEDIATE` blocks are closed before this file awaits
// anything, so a network call never spans an open write transaction and never
// holds SQLite's write lock across an await.
//
// REPLAY SAFETY, end to end. A crash between the RPC's commit and
// `recordBatchResults` loses nothing and applies nothing twice:
//   1. the reserved rows are still `in_flight` after the restart;
//   2. `recoverInFlight` (this module's first act each cycle, after the
//      preflight) returns them to `pending` without charging a retry;
//   3. the re-sent operation carries the SAME `op_id`, so the cloud finds its
//      receipt, applies nothing, and returns the ORIGINAL stored result with
//      `replayed: true`;
//   4. a replayed result is `ok: true` like any other success, so the row acks
//      cleanly. The mapping below deliberately does NOT treat `replayed` as a
//      failure or as a special case — that is what makes step 3 an ack rather
//      than an eternal retry.
//
// ---------------------------------------------------------------------------
// ACK ORDERING AND ITS CRASH WINDOW (Stage 2.13, §2.5 item 3)
//
// On an ack this cycle also records a LOCAL receipt — `(op_id, server_rev,
// acked_at)` in `sync_local_receipts` — and stamps `observations.synced_at`
// for the row the operation named. Both go through electron/v2/sync/
// receipts.js.
//
// THEY ARE WRITTEN IN A SECOND TRANSACTION, IMMEDIATELY AFTER
// `recordBatchResults` COMMITS — not inside it. `electron/v2/sync/outbox.js`
// owns `sync_outbox` and opens/commits its own `BEGIN IMMEDIATE`; its public
// API accepts delivery results and nothing else, so there is no way to enlist
// additional work in that transaction without reaching inside a module this
// unit must not modify. Wrapping the call in an outer transaction is not an
// option either — SQLite has no nested `BEGIN`, and `recordBatchResults` would
// fail outright.
//
// WHY THE WINDOW IS SAFE. A crash between the two commits leaves an operation
// ACKED with no local receipt. That is a degradation, not a divergence:
//   * the CLOUD receipt (`public.ingest_receipts`, UNIQUE (org_id, op_id)) is
//     and remains the authoritative replay record — nothing about push
//     idempotency depends on the local one;
//   * the local receipt's ONLY job is cheap echo suppression on pull. Missing
//     it, the echo of this device's own row is not skipped — it is APPLIED,
//     and the pull's second, independent layer absorbs it: the row's
//     device-minted UUID already exists locally, so the apply is a no-op. No
//     duplicate row, no supersession, and no re-publication (the cloud-apply
//     seam enqueues nothing and `enqueueOperation` refuses `origin: 'cloud'`);
//   * `synced_at` is a marker, never a decision input for delivery — the
//     outbox row's own `status` is what governs whether work is re-sent.
// The reverse order (receipts first, ack second) would be strictly worse: it
// would claim an acknowledgement the outbox had not recorded, and a crash
// there could suppress the echo of work that then re-sent.
// ---------------------------------------------------------------------------

const {
  MAX_RETRY_ATTEMPTS,
  getWatermark,
  recordBatchResults,
  recoverInFlight,
  reserveBatch,
} = require('./outbox');
const { CSV_MANUAL_COLLECTOR_KINDS, assertOutboxPreflight, verifyPreflightPass } = require('./outbox-preflight');
const { isPublishable } = require('./never-publish');
const { recordAcks } = require('./receipts');

/**
 * The payload schema version this transport speaks. It must match the version
 * `public.push_ingest_batch` accepts; a mismatch is an ENVELOPE refusal at the
 * cloud, which fails the whole batch loudly rather than half-applying it.
 */
const PUSH_SCHEMA_VERSION = 1;

/**
 * The operation kinds electron/v2/write-models/observations.js enqueues, and
 * the only ones the cloud allowlist admits. Stated here so a row carrying
 * anything else is refused BEFORE it reaches the network, not after.
 */
const PUSH_OP_KINDS = Object.freeze(['insert', 'update_superseded_by']);

/** Default reservation size per batch, matching the outbox's own default. */
const DEFAULT_BATCH_LIMIT = 100;

/**
 * PACING (the outbox has none — contract rule 5 bounds retries but schedules
 * nothing). One drain call reserves at most `maxBatches` batches of at most
 * `limit` operations and then returns. There is no timer here on purpose:
 * a timer inside a module the main process requires is a background writer
 * nobody asked for, and the caller already owns the app's scheduling.
 */
const DEFAULT_MAX_BATCHES = 1;

class PushTransportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PushTransportError';
    this.code = code;
  }
}

const CODES = Object.freeze({
  // Thrown — the drain cycle cannot start or cannot continue.
  DB_UNAVAILABLE: 'E_PUSH_DB_UNAVAILABLE',
  OPTIONS_INVALID: 'E_PUSH_OPTIONS_INVALID',
  RPC_REQUIRED: 'E_PUSH_RPC_REQUIRED',
  PREFLIGHT_REQUIRED: 'E_PUSH_PREFLIGHT_REQUIRED',

  // Per-operation outcomes. These are never thrown: they are the `error`
  // string of a plain `{operationId, ok:false, error}` result, so the outbox's
  // own retry accounting and dead-letter surface handle them.
  LOCAL_ONLY_ROW: 'E_PUSH_LOCAL_ONLY_ROW',
  TABLE_NOT_PERMITTED: 'E_PUSH_TABLE_NOT_PERMITTED',
  OP_NOT_PERMITTED: 'E_PUSH_OP_NOT_PERMITTED',
  PAYLOAD_UNREADABLE: 'E_PUSH_PAYLOAD_UNREADABLE',
  RPC_FAILED: 'E_PUSH_RPC_FAILED',
  RESULT_MISSING: 'E_PUSH_RESULT_MISSING',
  RESULT_MALFORMED: 'E_PUSH_RESULT_MALFORMED',
  // An outcome that CLAIMS success but does not carry the fields the RPC
  // contract promises a success carries. Round-1 finding 1: a bare
  // `{op_id, ok:true}` used to ack, which fabricates an acknowledgement out of
  // an envelope the cloud never produced and receipts a revision that does not
  // exist.
  RESULT_INCOMPLETE: 'E_PUSH_RESULT_INCOMPLETE',
  // More than one outcome for one operation. Round-1 finding 2: first-wins
  // silently picked the optimistic one out of a contradictory pair.
  RESULT_AMBIGUOUS: 'E_PUSH_RESULT_AMBIGUOUS',
  // A syntactically complete success that is about a DIFFERENT row than the
  // operation published. Round-2 finding 3: acking it wrote a local receipt
  // binding this device's row id to another row's revision, and the next pull
  // would then suppress that other row as if it were our own echo.
  RESULT_MISMATCH: 'E_PUSH_RESULT_MISMATCH',
});

function _err(code, message) {
  throw new PushTransportError(code, message);
}

function _requireDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    _err(CODES.DB_UNAVAILABLE, 'a SQLite database handle is required');
  }
}

// ---------------------------------------------------------------------------
// SNAPSHOT-ONCE DISCIPLINE
//
// The SAME convention outbox.js and outbox-preflight.js document under their
// own headings. Every exported function reads each property of its
// caller-supplied input EXACTLY ONCE, at entry, into a plain frozen snapshot,
// and then uses only that snapshot.
//
// The class it closes is property-getter TOCTOU. It matters twice over in this
// module, because it has TWO untrusted input surfaces rather than one:
//   * the caller's `options` (the same surface the outbox already defends), and
//   * the RPC ENVELOPE, which is foreign data returned by an injected function
//     and may be an exotic object with accessors. `_snapshotOutcome` below
//     reads each field of each per-op outcome exactly once, so the value this
//     module DECIDES on is provably the value it DELIVERS to the outbox.
//
// Only structures this module CONSTRUCTS are frozen. The caller's database
// handle, its `callRpc` function and its preflight settings object are never
// frozen: freezing an object the caller still owns would be a mutation of
// caller state, not a defense of ours.
// ---------------------------------------------------------------------------

/** Snapshot of `drainOutbox`'s caller options. Every property read once. */
function _snapshotDrainOptions(options) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const preflightSource =
    source.preflight !== null && typeof source.preflight === 'object' ? source.preflight : {};
  return Object.freeze({
    callRpc: source.callRpc,
    orgId: source.orgId,
    installId: source.installId,
    syncOrigin: source.syncOrigin,
    now: source.now,
    limit: source.limit,
    maxBatches: source.maxBatches,
    // The preflight module takes its own snapshot of these; they are read once
    // HERE so the values this module validates are the values it forwards.
    preflight: Object.freeze({
      settings: preflightSource.settings,
      deviceId: preflightSource.deviceId,
      adminWriterDeviceId: preflightSource.adminWriterDeviceId,
      syncDenylist: preflightSource.syncDenylist,
      identityColumn: preflightSource.identityColumn,
      localPeerId: preflightSource.localPeerId,
    }),
  });
}

const UNREADABLE_OUTCOME = Object.freeze({
  isObject: false, readable: false, opId: null, ok: null,
  code: null, message: null, replayed: null, hasResult: false,
  serverRev: null, syncId: null,
});

/**
 * Read ONE OWN, ENUMERABLE-OR-NOT property, or `undefined` when the object does
 * not itself carry it (round-2 finding 4).
 *
 * A plain `source.key` read walks the PROTOTYPE CHAIN, so
 * `Object.create({op_id, ok:true, replayed:false, result:{server_rev:7}})` —
 * an object with ZERO own properties — answered every question this module
 * asks and produced an ack. The cloud's envelope arrives as `JSON.parse`
 * output, whose every property is own and plain, so nothing legitimate is lost
 * by refusing to look up the chain; what IS closed is a foreign object that
 * inherits a success it never actually stated.
 *
 * `hasOwnProperty` is called through `Object.prototype`, never through the
 * object, so a `hasOwnProperty` the source defines itself cannot lie about the
 * answer. The read of `source[key]` may still be an own accessor that throws —
 * that is the caller's guard to hold, and both callers below hold it.
 */
function _own(source, key) {
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

/**
 * Snapshot ONE per-operation outcome out of the RPC envelope. Each field is
 * read exactly once; `ok` in particular must never be read twice, because the
 * outbox refuses a non-boolean and a second read could answer differently.
 *
 * READING IT CANNOT THROW (round-1 finding 3). The envelope is foreign data
 * returned by an injected function, so any of these property reads may be an
 * accessor that raises. A raise here would escape `mapRpcResults`, escape the
 * drain cycle's RPC try/catch (which only wraps the `await`), and strand the
 * whole reserved batch `in_flight` with no result recorded — the one thing
 * this module's crash window is designed never to do. So a throwing outcome is
 * caught and reported as UNREADABLE, which maps to `ok: false`.
 *
 * `op_id` is read in its own guard: when it survives, an otherwise-unreadable
 * outcome can still be ATTRIBUTED to its operation and refused by name; when
 * it does not, the entry is unattributable and its operation reports a missing
 * outcome instead. Both are refusals — the difference is only how precisely
 * the dead-letter surface can explain itself.
 */
function _snapshotOutcome(outcome) {
  if (outcome === null || typeof outcome !== 'object') {
    return UNREADABLE_OUTCOME;
  }

  let opId = null;
  try {
    opId = _own(outcome, 'op_id');
  } catch (_) {
    opId = null;
  }

  try {
    // The cloud's stored result object, read ONCE, and then exactly two fields
    // taken out of it: `server_rev`, which the local receipt stores, and
    // `sync_id`, which BINDS the outcome to the operation this module sent
    // (round-2 finding 3). They are the only values this module ever accepts
    // from the cloud's result body; everything else it records about an
    // operation comes from the operation itself.
    const stored = _own(outcome, 'result');
    const storedIsObject = stored !== null && typeof stored === 'object';
    return Object.freeze({
      isObject: true,
      readable: true,
      opId,
      ok: _own(outcome, 'ok'),
      code: _own(outcome, 'error_code'),
      message: _own(outcome, 'error_message'),
      replayed: _own(outcome, 'replayed'),
      hasResult: storedIsObject,
      serverRev: storedIsObject ? _own(stored, 'server_rev') : null,
      syncId: storedIsObject ? _own(stored, 'sync_id') : null,
    });
  } catch (_) {
    return Object.freeze({ ...UNREADABLE_OUTCOME, isObject: true, opId });
  }
}

/**
 * Coerce the cloud's `server_rev` — a Postgres `bigint`, which a driver may
 * hand back as a number, a BigInt or a decimal string — to a JS safe integer,
 * or `undefined` when it is not one. NEVER rounds and never guesses: a coerced
 * revision would suppress the WRONG echo.
 *
 * Round-1 finding 1 tightened what `undefined` MEANS on the ack path. It used
 * to produce a receipt with no revision (safe in itself — it suppresses no
 * echo), which quietly accepted an ack whose success envelope was incomplete.
 * A success the cloud really produced ALWAYS carries `result.server_rev`
 * (0005 reads it straight back out of `observations` after the row trigger
 * stamps it, on both adapters and on the replay path), so an absent or
 * uncoercible revision means the outcome is not a real success envelope — and
 * it is now refused rather than half-accepted.
 */
function _serverRevValue(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  if (typeof value === 'bigint') {
    return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined;
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * Snapshot the RPC envelope itself.
 *
 * READING IT CANNOT THROW (round-1 finding 3). `envelope.results` may be a
 * throwing accessor, and `Array.from` over an exotic array-like fires its index
 * getters — either raise would escape the drain cycle between reservation and
 * recording. A throwing envelope is therefore indistinguishable, here, from a
 * malformed one: both answer `isObject: false`, which fails every operation of
 * the batch retryably.
 */
function _snapshotEnvelope(envelope) {
  if (envelope === null || typeof envelope !== 'object') {
    return Object.freeze({ isObject: false, results: null, schemaVersion: null, orgId: null });
  }
  try {
    // OWN properties only, for the same reason `_snapshotOutcome` reads own
    // properties (round-2 finding 4): an envelope that merely INHERITS a
    // `results` array states nothing itself.
    const results = _own(envelope, 'results');
    return Object.freeze({
      isObject: true,
      // Materialized ONCE, inside the guard: index accessors fire here or not
      // at all.
      results: Array.isArray(results) ? Object.freeze(Array.from(results)) : null,
      schemaVersion: _own(envelope, 'schema_version'),
      orgId: _own(envelope, 'org_id'),
    });
  } catch (_) {
    return Object.freeze({ isObject: false, results: null, schemaVersion: null, orgId: null });
  }
}

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

// ---------------------------------------------------------------------------
// Operation construction
// ---------------------------------------------------------------------------

/**
 * Turn ONE reserved outbox row into either an RPC operation or a local refusal.
 *
 * Refusals produced here never reach the network. They are returned as
 * `{ ok:false, error }` so the caller can hand them to `recordBatchResults`
 * exactly like a cloud failure: the outbox charges the attempt, retries, and
 * dead-letters at the bound. That is deliberate — see the §1.3 note below.
 *
 * @param {object} row  a row as `reserveBatch` returns it
 * @param {object} context  {orgId, syncOrigin}
 * @returns {{ok:true, operation:object}|{ok:false, error:string}}
 */
function buildPushOperation(row, context = {}) {
  const source = row !== null && typeof row === 'object' ? row : {};
  const operationId = source.operation_id;
  const tableName = source.table_name;
  const opKind = source.op_kind;
  const payloadJson = source.payload_json;
  const seq = source.seq;

  const contextSource = context !== null && typeof context === 'object' ? context : {};
  const syncOrigin = contextSource.syncOrigin;

  if (!_nonEmptyString(operationId)) {
    return { ok: false, error: `${CODES.PAYLOAD_UNREADABLE}: the reserved row carries no operation_id` };
  }

  // The never-publish two-sided check, consulted HERE rather than trusted from
  // enqueue time. `enqueueOperation` already refuses a non-publishable table,
  // but a transport that assumes the queue is clean is a transport that
  // publishes whatever a future enqueue path lets through.
  if (!isPublishable(tableName)) {
    return {
      ok: false,
      error: `${CODES.TABLE_NOT_PERMITTED}: ${String(tableName)} is not a publishable table`,
    };
  }

  if (!PUSH_OP_KINDS.includes(opKind)) {
    return {
      ok: false,
      error: `${CODES.OP_NOT_PERMITTED}: ${String(opKind)} is not a publishable operation kind`,
    };
  }

  let payload;
  try {
    payload = JSON.parse(payloadJson);
  } catch (error) {
    return {
      ok: false,
      error: `${CODES.PAYLOAD_UNREADABLE}: payload_json is not valid JSON (${error.message})`,
    };
  }
  if (payload === null || typeof payload !== 'object') {
    return { ok: false, error: `${CODES.PAYLOAD_UNREADABLE}: payload_json is not an object` };
  }

  // -----------------------------------------------------------------------
  // OWNER RULING §1.3 — SCRAPER-ORIGIN-ONLY PUBLISH, defensive arm.
  //
  // The BINDING enforcement is at ENQUEUE: the write model forces
  // `sync_eligibility = 'local_only'` on a csv_export/manual row and skips the
  // outbox entirely, so no such row should ever be reserved here. This check
  // exists for the row that got in anyway (an older queue entry, a future
  // enqueue path, a hand-written row).
  //
  // WHY IT FAILS THE ROW RATHER THAN SILENTLY SKIPPING IT. A silent skip would
  // leave the row `in_flight` or quietly pending forever with no surface. An
  // `ok: false` result charges an attempt, retries, and after
  // MAX_RETRY_ATTEMPTS lands the row in the DEAD-LETTER surface with this exact
  // error string — which is the CORRECT outcome, because a row that should
  // never have been enqueued is a defect that must be VISIBLE, not absorbed.
  // Dead-lettering it is fail-loud; skipping it is fail-quiet.
  //
  // The check reads both tells: the collector kind the owner ruling names, and
  // the eligibility the write model stamps. Either one is disqualifying.
  // (An `update_superseded_by` payload is the `{id, superseded_by}` pair and
  // carries neither tell — it cannot: its subject row's own insert operation is
  // its outbox parent, so if that insert was refused this child is never
  // reservable, and if it reaches the cloud orphaned the RPC refuses it with
  // E_INGEST_UNRESOLVED_SYNC_REF.)
  // -----------------------------------------------------------------------
  if (
    CSV_MANUAL_COLLECTOR_KINDS.includes(payload.collector_kind)
    || payload.sync_eligibility === 'local_only'
  ) {
    return {
      ok: false,
      error:
        `${CODES.LOCAL_ONLY_ROW}: operation ${operationId} carries a local-only row ` +
        `(collector_kind=${String(payload.collector_kind)}, sync_eligibility=${String(payload.sync_eligibility)}) ` +
        'and must never have been enqueued (owner ruling §1.3)',
    };
  }

  return {
    ok: true,
    operation: {
      op_id: operationId,
      table: tableName,
      op: opKind,
      // The device-minted client UUID. 0004 reserves `sync_id` for exactly
      // this, and 0005's adapters resolve every cross-row reference through
      // (org_id, sync_id).
      sync_id: payload.id,
      // The device-owned revision. The outbox `seq` is the device's own
      // monotonic ordering of its mutations, which is what `local_rev` means;
      // it is never confused with the server-assigned `server_rev` (D3).
      local_rev: seq,
      // §2.6 pins no vocabulary for `sync_origin`, so this file invents none —
      // the caller supplies it.
      sync_origin: syncOrigin,
      payload,
    },
  };
}

// ---------------------------------------------------------------------------
// Result mapping
// ---------------------------------------------------------------------------

/**
 * Map the RPC envelope onto `recordBatchResults` input.
 *
 * EVERY returned entry is a PLAIN DATA OBJECT this module constructs — never
 * an object the RPC returned, and never one carrying an accessor. The outbox
 * validates `ok` as STRICTLY BOOLEAN and refuses the whole batch otherwise, so
 * a foreign object with a getter-backed `ok` would either be refused outright
 * or (worse) answer one value to validation and another to the transaction.
 * Normalizing here is what keeps that contract satisfiable.
 *
 * AN UNKNOWN OR MALFORMED OUTCOME IS NEVER A GUESS. A missing entry, a
 * non-object entry, or an `ok` that is not strictly `true`/`false` produces
 * `ok: false` with a typed error — never an optimistic ack. An ack is a claim
 * that the cloud committed; this module makes that claim only when the cloud
 * said so in the exact shape it promised.
 *
 * A SUCCESS IS ONLY A SUCCESS IN THE SHAPE THE RPC PROMISES. An outcome that
 * says `ok: true` but omits `replayed`, `result`, or `result.server_rev` — or
 * that arrives in an envelope whose `schema_version`/`org_id` echoes are wrong
 * — is refused, not acked. So is an operation the envelope answered TWICE:
 * ambiguity is a refusal.
 *
 * NOTHING HERE THROWS. Every read of the envelope is guarded, because a raise
 * would escape the drain cycle between `reserveBatch` and `recordBatchResults`
 * and strand the batch `in_flight`.
 *
 * @param {Array} operations the operations that were sent, in order
 * @param {*} envelope the value `callRpc` resolved to
 * @param {object} [context] optional `{orgId}` for the envelope's org echo
 *   check. Omitting it skips only that one check; every other refusal above is
 *   self-contained.
 * @returns {Array<{operationId:string, ok:boolean, error?:string}>}
 */
function mapRpcOutcomes(operations, envelope, context) {
  return mapRpcResults(operations, envelope, context).results;
}

/**
 * The single pass over the envelope, producing BOTH of the things a drain
 * cycle needs from it: the delivery results the outbox consumes, and the local
 * receipts §2.5 item 3 records.
 *
 * ONE PASS, not two, is the point. Snapshot-once forbids reading the caller's
 * envelope a second time to extract revisions, because the second read could
 * legitimately answer differently — so the receipt and the ack it accompanies
 * are derived from the SAME observation of the same object.
 *
 * A receipt's `rowId` comes from the operation THIS module sent
 * (`operation.sync_id`, which is the local `observations.id` for both op kinds
 * the write model enqueues), never from the cloud's echo of it: the cloud is
 * authoritative about the revision it assigned and about nothing else here.
 *
 * @returns {{results: Array<{operationId:string, ok:boolean, error?:string}>,
 *            receipts: Array<{opId:string, serverRev:number|undefined, rowId:*}>}}
 */
function mapRpcResults(operations, envelope, context = {}) {
  const sent = Array.isArray(operations) ? operations : [];
  const receipts = [];

  /** Every operation of the batch fails with one shared reason. */
  const allFailed = (error) => ({
    results: sent.map((operation) => ({ operationId: operation.op_id, ok: false, error })),
    receipts: [],
  });

  const contextSource = context !== null && typeof context === 'object' ? context : {};
  const expectedOrgId = contextSource.orgId;

  const snapshot = _snapshotEnvelope(envelope);

  if (!snapshot.isObject || snapshot.results === null) {
    return allFailed(`${CODES.RESULT_MALFORMED}: the RPC did not return an envelope with a results array`);
  }

  // ---- THE ENVELOPE'S OWN REQUIRED FIELDS (round-1 finding 1).
  //
  // 0005 returns `{schema_version, org_id, results}` on every call. A response
  // missing either echo is not that function's output — it is a proxy page, a
  // truncated body, a stub, or a different endpoint — and NOTHING in it may be
  // read as an acknowledgement. Checking the echoes is cheap and it is the only
  // evidence this module has that it is talking to the contract it thinks it is.
  if (snapshot.schemaVersion !== PUSH_SCHEMA_VERSION) {
    return allFailed(
      `${CODES.RESULT_MALFORMED}: the RPC envelope declares schema_version ` +
      `${String(snapshot.schemaVersion)}, expected ${PUSH_SCHEMA_VERSION}`,
    );
  }
  if (_nonEmptyString(expectedOrgId) && snapshot.orgId !== expectedOrgId) {
    return allFailed(
      `${CODES.RESULT_MALFORMED}: the RPC envelope echoes org_id ` +
      `${String(snapshot.orgId)}, expected ${expectedOrgId}`,
    );
  }

  // ---- Index the outcomes by op_id, snapshotting each exactly once on the
  // way in, and record which op_ids arrived MORE THAN ONCE.
  //
  // Round-1 finding 2: this used to be first-wins, so a results array carrying
  // both `{ok:true}` and `{ok:false}` for one operation acked it on the first
  // entry and discarded the contradiction. The cloud never emits two outcomes
  // for one op_id, so a batch that contains them is a response this module does
  // not understand — and an ambiguous answer is a REFUSAL, never a vote.
  // Contents are deliberately not compared: deciding that two entries "agree"
  // would be exactly the guess this module refuses to make.
  const byOpId = new Map();
  const duplicated = new Set();
  for (const entry of snapshot.results) {
    const outcome = _snapshotOutcome(entry);
    if (!outcome.isObject || !_nonEmptyString(outcome.opId)) continue;
    if (byOpId.has(outcome.opId)) {
      duplicated.add(outcome.opId);
      continue;
    }
    byOpId.set(outcome.opId, outcome);
  }

  const results = sent.map((operation) => {
    const operationId = operation.op_id;

    if (duplicated.has(operationId)) {
      return {
        operationId,
        ok: false,
        error: `${CODES.RESULT_AMBIGUOUS}: the RPC returned more than one outcome for this operation`,
      };
    }

    const outcome = byOpId.get(operationId);

    if (!outcome) {
      return {
        operationId,
        ok: false,
        error: `${CODES.RESULT_MISSING}: the RPC returned no outcome for this operation`,
      };
    }

    if (!outcome.readable) {
      return {
        operationId,
        ok: false,
        error: `${CODES.RESULT_MALFORMED}: the outcome for this operation could not be read`,
      };
    }

    if (outcome.ok === true) {
      // ---- A SUCCESS MUST LOOK LIKE ONE (round-1 finding 1).
      //
      // 0005's success outcome is `{op_id, ok, replayed, result:{..., server_rev}}`.
      // `server_rev` is load-bearing twice over: it is what the local receipt
      // stores, and the receipt is what suppresses this row's echo on the next
      // pull. Acking a success envelope without it would ack a row whose echo
      // can never be suppressed — and would assert the cloud committed
      // something on evidence the cloud did not actually send.
      const serverRev = _serverRevValue(outcome.serverRev);
      const missing = [];
      if (typeof outcome.replayed !== 'boolean') missing.push('replayed');
      if (!outcome.hasResult) missing.push('result');
      if (serverRev === undefined) missing.push('result.server_rev');
      if (!_nonEmptyString(outcome.syncId)) missing.push('result.sync_id');

      if (missing.length > 0) {
        return {
          operationId,
          ok: false,
          error:
            `${CODES.RESULT_INCOMPLETE}: the RPC reported success without the fields a success carries ` +
            `(missing: ${missing.join(', ')})`,
        };
      }

      // ---- THE OUTCOME MUST BE ABOUT THE OPERATION WE SENT (round-2 finding 3).
      //
      // `op_id` alone is not enough. A success carries a revision, and that
      // revision is written into a LOCAL RECEIPT keyed to `operation.sync_id`
      // — the row this device asked to publish. If the outcome's own
      // `result.sync_id` names a DIFFERENT row, then either the cloud answered
      // about someone else's work or the envelope was tampered with, and
      // receipting it would bind this device's row id to a revision belonging
      // to another row. The next pull would then suppress, as "our own echo",
      // whatever genuinely lands at that revision — silently dropping another
      // device's evidence. That is the worst failure this transport can cause,
      // so the binding is checked before the ack, not after.
      //
      // 0005 echoes `sync_id` on BOTH adapters: the insert adapter returns the
      // `sync_id` the envelope carried, and the update_superseded_by adapter
      // returns `v_local_ref`, which IS the `payload.id` `buildPushOperation`
      // put in `operation.sync_id`. So one comparison covers both op kinds.
      const sentSyncId = operation.sync_id;
      if (!_nonEmptyString(sentSyncId)) {
        return {
          operationId,
          ok: false,
          error:
            `${CODES.RESULT_MISMATCH}: the sent operation carries no sync_id, so a success outcome ` +
            'cannot be bound to the row it claims to be about',
        };
      }
      if (outcome.syncId !== sentSyncId) {
        return {
          operationId,
          ok: false,
          error:
            `${CODES.RESULT_MISMATCH}: the outcome reports row ${String(outcome.syncId)} but this ` +
            `operation published row ${sentSyncId}`,
        };
      }

      // A receipt replay (`replayed: true`) is a success like any other: the
      // cloud holds the authoritative result and applied nothing this time.
      // Acking it is the whole point of the receipt.
      receipts.push({ opId: operationId, serverRev, rowId: operation.sync_id });
      return { operationId, ok: true };
    }

    if (outcome.ok === false) {
      const code = _nonEmptyString(outcome.code) ? outcome.code : 'E_INGEST_UNSPECIFIED';
      const message = _nonEmptyString(outcome.message) ? outcome.message : 'no message supplied';
      return { operationId, ok: false, error: `${code}: ${message}` };
    }

    return {
      operationId,
      ok: false,
      error: `${CODES.RESULT_MALFORMED}: outcome.ok must be strictly boolean, got ${typeof outcome.ok} (${String(outcome.ok)})`,
    };
  });

  return { results, receipts };
}

// ---------------------------------------------------------------------------
// The drain cycle
// ---------------------------------------------------------------------------

/**
 * Drain pending outbox operations into the cloud ingest RPC.
 *
 * FAIL-CLOSED PREFLIGHT, FIRST. `assertOutboxPreflight` runs before ANY row is
 * touched — before recovery, before reservation — and its pass is then
 * re-verified with `requireAdminWriter: true`. Either call throwing aborts the
 * cycle with the typed code surfaced on `error.code`, and because both run
 * before the first reservation, an aborted cycle leaves NOTHING `in_flight`.
 * The preflight module is read-only to this unit; nothing here re-implements,
 * relaxes or short-circuits any of its checks.
 *
 * @param {object} db
 * @param {object} options
 * @param {Function} options.callRpc  INJECTED cloud call:
 *   `async ({orgId, installId, schemaVersion, operations}) => envelope`.
 *   The envelope is `public.push_ingest_batch`'s return value.
 * @param {string} options.orgId
 * @param {string} options.installId  the §D device context the RPC sets.
 * @param {string} options.now        the RECEIVER clock, caller-supplied.
 * @param {string} [options.syncOrigin='device']
 * @param {number} [options.limit=100]
 * @param {number} [options.maxBatches=1]
 * @param {object} options.preflight  {settings, deviceId, adminWriterDeviceId, ...}
 * @returns {Promise<object>} a summary of the cycle
 */
async function drainOutbox(db, options = {}) {
  _requireDb(db);
  const input = _snapshotDrainOptions(options);

  if (typeof input.callRpc !== 'function') {
    _err(
      CODES.RPC_REQUIRED,
      'options.callRpc is required — this module performs no network I/O of its own and the live transport is an injected seam',
    );
  }
  if (!_nonEmptyString(input.orgId)) {
    _err(CODES.OPTIONS_INVALID, 'options.orgId is required');
  }
  if (!_nonEmptyString(input.installId)) {
    _err(CODES.OPTIONS_INVALID, 'options.installId is required (the §D device context)');
  }
  if (!_nonEmptyString(input.now)) {
    _err(CODES.OPTIONS_INVALID, 'options.now (receiver clock) is required');
  }

  const syncOrigin = _nonEmptyString(input.syncOrigin) ? input.syncOrigin : 'device';
  const limit = Number.isInteger(input.limit) && input.limit > 0 ? input.limit : DEFAULT_BATCH_LIMIT;
  const maxBatches =
    Number.isInteger(input.maxBatches) && input.maxBatches > 0 ? input.maxBatches : DEFAULT_MAX_BATCHES;

  // ---- FAIL-CLOSED PREFLIGHT, before anything else touches a row. ---------
  const pass = assertOutboxPreflight({
    db,
    settings: input.preflight.settings,
    deviceId: input.preflight.deviceId,
    adminWriterDeviceId: input.preflight.adminWriterDeviceId,
    syncDenylist: input.preflight.syncDenylist,
    identityColumn: input.preflight.identityColumn,
    localPeerId: input.preflight.localPeerId,
  });
  verifyPreflightPass(pass, { db, requireAdminWriter: true });

  // ---- Crash recovery (contract rule 10). Rows still `in_flight` after an
  // abrupt restart had an UNKNOWN outcome; returning them to pending is safe
  // because the cloud receipt makes redelivery a no-op.
  const { recovered } = recoverInFlight(db, { now: input.now });

  const summary = {
    recovered,
    batches: 0,
    reserved: 0,
    sent: 0,
    skipped: 0,
    acked: 0,
    retried: 0,
    deadLettered: 0,
    gatedByParent: 0,
    // §2.5 item 3: how many local receipts this cycle recorded. Reported so a
    // caller can SEE the optimization layer working (or not) rather than infer
    // it — a cycle that acks and receipts nothing is visibly different from one
    // that acks and receipts everything.
    receipted: 0,
    watermark: getWatermark(db),
    results: [],
  };

  for (let cycle = 0; cycle < maxBatches; cycle += 1) {
    const reservation = reserveBatch(db, { limit, now: input.now });
    summary.gatedByParent = reservation.gatedByParent;
    if (reservation.rows.length === 0) break;

    summary.batches += 1;
    summary.reserved += reservation.rows.length;

    const operations = [];
    const localResults = [];
    for (const row of reservation.rows) {
      const built = buildPushOperation(row, { syncOrigin });
      if (built.ok) {
        operations.push(built.operation);
      } else {
        summary.skipped += 1;
        localResults.push({ operationId: row.operation_id, ok: false, error: built.error });
      }
    }

    let cloudResults = [];
    let cloudReceipts = [];
    if (operations.length > 0) {
      summary.sent += operations.length;
      let envelope;
      try {
        // The ONE await that crosses the seam. No transaction is open here.
        // eslint-disable-next-line no-await-in-loop
        envelope = await input.callRpc({
          orgId: input.orgId,
          installId: input.installId,
          schemaVersion: PUSH_SCHEMA_VERSION,
          operations,
        });
      } catch (error) {
        // A transport failure is a RETRYABLE failure for every operation in
        // the batch: the cycle cannot know which (if any) committed, and the
        // receipt makes a redelivery safe. It is never an ack.
        const reason = error && error.message ? error.message : String(error);
        cloudResults = operations.map((operation) => ({
          operationId: operation.op_id,
          ok: false,
          error: `${CODES.RPC_FAILED}: ${reason}`,
        }));
        envelope = undefined;
      }
      if (envelope !== undefined) {
        // BELT AND BRACES (round-1 finding 3). `mapRpcResults` guards every
        // read of the foreign envelope itself, so this catch should be
        // unreachable — it exists to make "nothing throws between reservation
        // and recording" a STRUCTURAL property of the cycle rather than a
        // property of one function staying correct. A raise here would leave
        // the reserved batch `in_flight` with no result recorded; degrading to
        // a retryable per-op failure keeps the invariant no matter what.
        try {
          const mapped = mapRpcResults(operations, envelope, { orgId: input.orgId });
          cloudResults = mapped.results;
          cloudReceipts = mapped.receipts;
        } catch (error) {
          const reason = error && error.message ? error.message : String(error);
          cloudResults = operations.map((operation) => ({
            operationId: operation.op_id,
            ok: false,
            error: `${CODES.RESULT_MALFORMED}: the RPC envelope could not be interpreted (${reason})`,
          }));
          cloudReceipts = [];
        }
      }
    }

    const results = localResults.concat(cloudResults);
    const recorded = recordBatchResults(db, {
      batchToken: reservation.batchToken,
      results,
      now: input.now,
    });

    // ---- LOCAL RECEIPTS (§2.5 item 3). See ACK ORDERING AND ITS CRASH WINDOW
    // in this file's header for why this is a SECOND transaction and why that
    // is safe. It runs only after `recordBatchResults` has COMMITTED, so a
    // receipt never claims an acknowledgement the outbox has not recorded.
    if (cloudReceipts.length > 0) {
      recordAcks(db, { receipts: cloudReceipts, orgId: input.orgId, now: input.now });
      summary.receipted += cloudReceipts.length;
    }

    summary.acked += recorded.acked;
    summary.retried += recorded.retried;
    summary.deadLettered += recorded.deadLettered;
    summary.watermark = recorded.watermark;
    summary.results = summary.results.concat(results);
  }

  return summary;
}

module.exports = {
  CODES,
  PUSH_SCHEMA_VERSION,
  PUSH_OP_KINDS,
  DEFAULT_BATCH_LIMIT,
  DEFAULT_MAX_BATCHES,
  MAX_RETRY_ATTEMPTS,
  PushTransportError,
  buildPushOperation,
  mapRpcOutcomes,
  mapRpcResults,
  drainOutbox,
};
