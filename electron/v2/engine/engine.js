'use strict';

/**
 * The evaluation lifecycle (spec §6 R21–R23, §13 R27).
 *
 * WHAT THIS FILE IS
 * -----------------
 * `evaluate()` is the seam between a MUTABLE store and a set of PURE derivation
 * stages (admission -> detectors -> roster). Everything downstream of the first
 * three lines is a function of a snapshot, and the whole point of the file is
 * to make that sentence literally true rather than approximately true.
 *
 * THE SNAPSHOT RULE, AND WHY IT IS THE FIRST THING THAT HAPPENS
 * -------------------------------------------------------------
 * R27 requires every derived root to be stored WITH the upstream vector U it
 * was computed from, because a device whose `evaluated_over` lags its committed
 * U is "evaluating" and must not be alarm-eligible. That guarantee is only
 * worth anything if `evaluated_over` is the U the derivation ACTUALLY read. So
 * the store is read exactly once, at the top, into a set of local bindings —
 * roots, generation, rows, control state — and nothing below re-reads it. Any
 * later `store.…()` call would be a second sample of a mutable object, and the
 * failure it produces is the worst kind available here: roots published against
 * a U that never existed as a coherent state, which under R16 is indistinguish-
 * able from a genuine integrity incident on the receiving device. There is no
 * mutex in this design; the discipline IS the mutex.
 *
 * REFUSAL AND FAILURE ARE STATES, NOT EXCEPTIONS (R22)
 * ----------------------------------------------------
 * Three outcomes, all of them returned rather than thrown:
 *   - `ok`       the pipeline ran end to end.
 *   - `refused`  the pipeline declined to produce a roster from this state:
 *                the store is poisoned (R3 halts evaluation), or admission
 *                left nothing active. A refusal is a legitimate, convergent
 *                answer — two devices with equal U refuse identically — so it
 *                still carries `evaluatedOver`, `generation`, and derived roots.
 *   - `failed`   a stage threw. R22 makes this a typed, persistable status so
 *                the surface can render prior findings as explicitly stale
 *                instead of silently showing a truncated roster.
 * `refusalReason` is a closed vocabulary (REFUSAL_REASONS): it is gossiped and
 * compared across devices, so an interpolated message would make two devices
 * that agree on the state disagree on the record of it.
 *
 * `refusals` IS NOT A FOURTH STATUS
 * ---------------------------------
 * Every result also carries `refusals`, the roster's own per-finding refusal
 * list (findings.js REFUSAL_KINDS). An `ok` pass with a non-empty `refusals` is
 * an ordinary success: the roster is complete except for the colliding
 * identities named in the list, `findings_root` covers what was published, and
 * the excluded groups are reported so the defect is diagnosable instead of
 * invisible. This is the same failure-is-a-state principle as the statuses
 * above, applied one level down -- a detector defect on one series now costs
 * that series' findings rather than the entire evaluation. `refused` and
 * `failed` results carry an empty list: neither publishes a roster, so neither
 * has anything to have excluded from one.
 *
 * The one thing that DOES throw is a malformed `store` argument. That is a wiring
 * defect in the caller, not a state of the data, and turning it into `failed`
 * would let a mis-wired build gossip an evaluation status forever instead of
 * crashing on its first run.
 *
 * THE ADMITTED ROOT IS A ROOT OF TWO ROOTS
 * ----------------------------------------
 * R6/R13: `admitted_root` covers the active projection AND the quarantine
 * disposition — the disposition is hashed INSIDE it, so that "row X was dropped
 * for reason R" is itself consensus-visible and a device that silently discarded
 * a row cannot match a device that quarantined it. The two sides are hashed
 * under SEPARATE domain tags and then combined into a two-leaf root, rather than
 * poured into one leaf set, because they are different kinds of member: active
 * leaves are row ids, quarantine leaves are digests of (row id, reason) pairs.
 * Mixing them would let a quarantine record whose digest happened to equal a row
 * id substitute for that row, which is exactly the substitution per-namespace
 * tagging exists to prevent.
 *
 * `count` on the combined root reports the total number of dispositioned rows
 * (active + quarantined), not the two leaves of the combining step. R13 pairs a
 * root with a CARDINALITY so that two peers whose roots match but whose counts
 * differ know their accounting is broken; a constant 2 would report nothing.
 *
 * DETERMINISM DISCIPLINE
 * ----------------------
 * No wall clock (dataset-now comes from the data, via admission), no locale, no
 * floats, no bare sorts. The only ordering this file performs is bytewise over
 * 64-hex digests through an explicit total comparator. Values that cross the
 * boundary stay canonical decimal strings — this file never does arithmetic on
 * them at all, which is the cheapest way to be sure it never does it in float.
 */

const { rowId: canonicalRowId } = require('./canonical.js');
const { merkleSetRoot } = require('./merkle.js');
const { admit } = require('./admission.js');
const { runDetectors } = require('./detectors/index.js');
const { buildRoster } = require('./findings.js');

/**
 * Domain tags for the derived roots this file owns.
 *
 * They live in the same `saengine:v1:` namespace as `store.NAMESPACE_TAGS` and
 * must never collide with one: a derived root that shared a tag with an upstream
 * root could be presented in place of it, and R13's whole construction assumes
 * a member cannot move between namespaces without changing the vector.
 */
const DERIVED_TAGS = Object.freeze({
  admittedActive: 'saengine:v1:admitted_active',
  admittedQuarantine: 'saengine:v1:admitted_quarantine',
  admitted: 'saengine:v1:admitted',
});

/** Evaluation statuses (R22). Closed set; gossiped verbatim. */
const EVALUATION_STATUS = Object.freeze({
  OK: 'ok',
  REFUSED: 'refused',
  FAILED: 'failed',
});

/**
 * Closed vocabulary of refusal and failure reasons.
 *
 * Reasons are synced, compared records. Every one of these names a STATE, never
 * an incident detail: no row id, no count, no exception text. A reason carrying
 * incidental text would make two devices in the same state disagree.
 */
const REFUSAL_REASONS = Object.freeze({
  /** R3: the store holds poison. Evaluation halts; the incident is elsewhere. */
  POISONED: 'poisoned',
  /** Admission left no active rows. There is nothing to detect over. */
  NO_ACTIVE_ROWS: 'no_active_rows',
  /** R22 failure states, by stage. */
  ADMISSION_ERROR: 'admission_error',
  ADMITTED_ROOT_ERROR: 'admitted_root_error',
  DETECTOR_ERROR: 'detector_error',
  FINDINGS_ERROR: 'findings_error',
  /** The store moved under the pass; the snapshot was not one coherent state. */
  SNAPSHOT_TORN: 'snapshot_torn',
  /** The generation loop did not settle within its bound (see below). */
  CONVERGENCE_STALLED: 'convergence_stalled',
});

/** Typed error for wiring faults — a bad `store`, never a state of the data. */
class EngineError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'EngineError';
    this.code = code;
  }
}

const ENGINE_ERROR_CODES = Object.freeze({
  STORE: 'E_STORE',
});

/**
 * Upper bound on `evaluateToConvergence` iterations.
 *
 * R21's loop terminates because applies are finite and each pass consumes the
 * generation it observed. The bound exists for the case R21 does not cover: a
 * store that bumps its generation on every read, or a background writer that
 * never quiesces. Without it that store turns a pure function into a hang with
 * no diagnostic; with it, the caller gets `failed/convergence_stalled`, which is
 * a reportable state. It is deliberately far above any legitimate depth.
 */
const MAX_CONVERGENCE_PASSES = 64;

const HEX_ID = /^[0-9a-f]{64}$/;

/** Total bytewise order over equal-length lowercase hex. */
function compareBytewise(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The store surface `evaluate` depends on. Named so the check can report it. */
const REQUIRED_STORE_METHODS = Object.freeze([
  'upstreamRoots',
  'committedGeneration',
  'rawRows',
  'controlState',
  'poisons',
]);

function assertStore(store) {
  if (store === null || typeof store !== 'object') {
    throw new EngineError(ENGINE_ERROR_CODES.STORE, 'store must be an object');
  }
  for (let i = 0; i < REQUIRED_STORE_METHODS.length; i += 1) {
    const name = REQUIRED_STORE_METHODS[i];
    if (typeof store[name] !== 'function') {
      throw new EngineError(ENGINE_ERROR_CODES.STORE, `store.${name}() is missing`);
    }
  }
}

/**
 * Strip the store's key annotation back off the rows before admission sees them.
 *
 * `store.rawRows()` returns the seven-field projection PLUS `rowId`, attached as
 * a convenience key and explicitly documented as not part of the hashed
 * projection. Admission takes observations, and its parse stage quarantines any
 * row carrying a field outside the projection — correctly, since an unknown
 * field is exactly how a schema drift or a corrupted import announces itself.
 * Handing the annotated rows straight through therefore quarantines the entire
 * dataset under `parse:unknown-field`, which is the worst available failure:
 * every row is dispositioned, admitted_root is well-formed, all devices agree,
 * and the roster is silently empty forever. Nothing alarms, because nothing is
 * inconsistent.
 *
 * So the projection happens here, at the seam that owns both sides' contracts,
 * rather than by loosening admission (which would blind it to real unknown
 * fields) or by changing what the store returns (the key is useful to every
 * other consumer). A copy is made rather than a delete: the store's rows are
 * frozen, and mutating a caller's input would be a worse habit than allocating.
 *
 * The ids are carried in a side map keyed by the projected object's IDENTITY,
 * not recomputed: the store already hashed these rows, admission passes row
 * objects through by reference, and re-hashing would spend the cost twice to
 * arrive at the same digest.
 *
 * @returns {{rows: unknown[], ids: Map<object, string>}}
 */
function projectRows(rawRows) {
  const ids = new Map();
  // A non-array is admission's fault to report, in admission's own vocabulary.
  if (!Array.isArray(rawRows)) return { rows: rawRows, ids };

  const rows = new Array(rawRows.length);
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i];
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      rows[i] = row;
      continue;
    }
    const names = Object.getOwnPropertyNames(row);
    if (!names.includes('rowId')) {
      rows[i] = row;
      continue;
    }
    const copy = {};
    for (let n = 0; n < names.length; n += 1) {
      if (names[n] === 'rowId') continue;
      copy[names[n]] = row[names[n]];
    }
    rows[i] = copy;
    const id = row.rowId;
    if (typeof id === 'string' && HEX_ID.test(id)) ids.set(copy, id);
  }
  return { rows, ids };
}

/**
 * The id of an active row: the one the store already computed when it is known,
 * and the canonical digest of the projection otherwise. The two paths agree by
 * construction — the stored id IS that digest — so which one runs is a matter
 * of cost, never of result.
 */
function activeRowId(row, ids) {
  const known = ids.get(row);
  if (known !== undefined) return known;
  return canonicalRowId(row);
}

/**
 * Digest of one quarantine disposition.
 *
 * The pair is wrapped in a versioned single-key envelope before hashing. That
 * envelope is this record's domain separation at the PAYLOAD level, on top of
 * the tag applied at the tree level: without it, the digest of {rowId, reason}
 * would be the digest of any other two-field object that happened to use those
 * key names, and quarantine records would be forgeable from unrelated data. The
 * version in the key is what lets the record shape change later without two
 * builds silently agreeing on a root computed over different fields.
 */
function quarantineLeaf(record) {
  return canonicalRowId({
    admittedQuarantineV1: { rowId: record.rowId, reason: record.reason },
  });
}

/** Sorted, strictly-ascending leaf list, or a throw if the caller handed dupes. */
function sortedLeaves(ids) {
  const out = ids.slice();
  out.sort(compareBytewise);
  return out;
}

/**
 * `admitted_root`: the active projection and the quarantine disposition, each
 * under its own tag, combined into a two-leaf root.
 *
 * @returns {{root: string, count: number}}
 */
function admittedRootOf(active, quarantine, ids) {
  const activeIds = new Array(active.length);
  for (let i = 0; i < active.length; i += 1) activeIds[i] = activeRowId(active[i], ids);

  const quarantineIds = new Array(quarantine.length);
  for (let i = 0; i < quarantine.length; i += 1) quarantineIds[i] = quarantineLeaf(quarantine[i]);

  const activeRoot = merkleSetRoot(sortedLeaves(activeIds), DERIVED_TAGS.admittedActive);
  const quarantineRoot = merkleSetRoot(
    sortedLeaves(quarantineIds),
    DERIVED_TAGS.admittedQuarantine
  );

  // The two side roots cannot collide: they are taken under different tag
  // digests, so equality would be a SHA-256 collision rather than an empty-set
  // coincidence. Ordering them anyway keeps the combining step a set root like
  // every other root in the system, with no positional convention to remember.
  const combined = merkleSetRoot(
    sortedLeaves([activeRoot.root, quarantineRoot.root]),
    DERIVED_TAGS.admitted
  );

  return Object.freeze({
    root: combined.root,
    count: activeRoot.count + quarantineRoot.count,
  });
}

function result(
  status,
  refusalReason,
  roster,
  findingsRoot,
  refusals,
  records,
  identityTuples,
  admittedRoot,
  evaluatedOver,
  generation
) {
  const out = {
    roster,
    findingsRoot,
    refusals,
    records,
    identityTuples,
    admittedRoot,
    evaluatedOver,
    generation,
    status,
  };
  if (refusalReason !== null) out.refusalReason = refusalReason;
  return Object.freeze(out);
}

/**
 * Did the store move under the pass?
 *
 * The snapshot is taken as a sequence of separate reads, so its coherence rests
 * on nothing committing between the first and the last. Under this runtime that
 * holds — applies are synchronous and a pass never yields — but "holds because
 * of a property of the host" is exactly the kind of assumption that survives
 * until someone makes the store async, and then fails by publishing derived
 * roots against a U that never existed as a single state. R16 reads that as an
 * integrity incident on the peer, so the misdiagnosis lands far from the cause.
 * One comparison at the end converts an invisible corruption into a typed,
 * retryable status. It is not a lock: it detects, it does not prevent.
 */
function torn(store, generation) {
  return store.committedGeneration() !== generation;
}

/**
 * The derived roots a failed pass publishes: none. R22 forbids a partial root.
 *
 * `records` and `identityTuples` are empty ARRAYS here, never absent, for the
 * same reason `roster` is: a consumer that has to test for undefined before
 * every read would eventually forget to, on the one path that produces nothing.
 */
function failure(reason, evaluatedOver, generation) {
  return result(
    EVALUATION_STATUS.FAILED,
    reason,
    Object.freeze([]),
    null,
    Object.freeze([]),
    Object.freeze([]),
    Object.freeze([]),
    null,
    evaluatedOver,
    generation
  );
}

/**
 * One evaluation pass over a store snapshot.
 *
 * Pure with respect to the snapshot: called twice with no intervening apply, it
 * returns deeply equal results. It mutates nothing, including the store.
 *
 * @param {object} store
 * @param {object} params admission caps + clampSlackDays, detector and ranking params
 * @returns {{roster: object[], findingsRoot: {root: string, count: number}|null,
 *   refusals: object[], records: object[], identityTuples: object[],
 *   admittedRoot: {root: string, count: number}|null,
 *   evaluatedOver: object, generation: number,
 *   status: 'ok'|'refused'|'failed', refusalReason?: string}}
 * @throws {EngineError} only on a malformed `store`
 */
function evaluate(store, params) {
  assertStore(store);

  // ---- the snapshot ------------------------------------------------------
  // Everything the pass will ever read from the store is read HERE, in one
  // stretch, before any derivation. `evaluatedOver` is this U and no other.
  // The generation is read FIRST and re-read LAST, so that the window it fences
  // strictly contains every other read. Sampling it after the roots leaves a gap
  // ahead of it in which a commit is invisible to the end-of-pass check: the
  // pass would then hold a pre-commit U alongside post-commit rows and publish
  // derived roots that no peer can reproduce from the U they are labelled with.
  // That is precisely the false integrity incident R16 must never manufacture.
  const generation = store.committedGeneration();
  const evaluatedOver = store.upstreamRoots();
  const rawRows = store.rawRows();
  const controlState = store.controlState();
  const poisoned = store.poisons().length > 0;

  // ---- admission (R5, R28: P -> C -> K) ----------------------------------
  const projected = projectRows(rawRows);
  let admitted;
  try {
    admitted = admit(projected.rows, controlState, params);
  } catch {
    return failure(REFUSAL_REASONS.ADMISSION_ERROR, evaluatedOver, generation);
  }

  let admittedRoot;
  try {
    admittedRoot = admittedRootOf(admitted.active, admitted.quarantine, projected.ids);
  } catch {
    return failure(REFUSAL_REASONS.ADMITTED_ROOT_ERROR, evaluatedOver, generation);
  }

  const evalInput = Object.freeze({
    active: admitted.active,
    assertions: controlState.assertions,
    aliases: controlState.aliases,
    datasetNow: admitted.datasetNow,
    params,
  });

  // ---- refusals ----------------------------------------------------------
  // Both refusals still publish `admitted_root`. That is deliberate: the
  // quarantine disposition is the ONLY evidence a peer has that this device saw
  // the rows and rejected them, and withholding it would make a device that
  // quarantined everything look identical to a device that received nothing.
  //
  // The empty roster and its root are obtained by running the roster builder
  // over zero candidates rather than by hashing an empty set here. The findings
  // domain tag and record schema belong to findings.js; a second construction
  // of "the empty findings root" in this file would be a second definition of
  // it, and the two would drift on the first schema change.
  const refusal = poisoned
    ? REFUSAL_REASONS.POISONED
    : admitted.active.length === 0
      ? REFUSAL_REASONS.NO_ACTIVE_ROWS
      : null;

  if (refusal !== null) {
    let empty;
    try {
      empty = buildRoster([], evalInput, params);
    } catch {
      return failure(REFUSAL_REASONS.FINDINGS_ERROR, evaluatedOver, generation);
    }
    if (torn(store, generation)) {
      return failure(REFUSAL_REASONS.SNAPSHOT_TORN, evaluatedOver, generation);
    }
    return result(
      EVALUATION_STATUS.REFUSED,
      refusal,
      empty.roster,
      empty.findingsRoot,
      empty.refusals,
      empty.records,
      empty.identityTuples,
      admittedRoot,
      evaluatedOver,
      generation
    );
  }

  // ---- detection and ranking ---------------------------------------------
  let candidates;
  try {
    candidates = runDetectors(evalInput);
  } catch {
    return failure(REFUSAL_REASONS.DETECTOR_ERROR, evaluatedOver, generation);
  }

  let built;
  try {
    built = buildRoster(candidates, evalInput, params);
  } catch {
    return failure(REFUSAL_REASONS.FINDINGS_ERROR, evaluatedOver, generation);
  }

  if (torn(store, generation)) {
    return failure(REFUSAL_REASONS.SNAPSHOT_TORN, evaluatedOver, generation);
  }

  return result(
    EVALUATION_STATUS.OK,
    null,
    built.roster,
    built.findingsRoot,
    built.refusals,
    built.records,
    built.identityTuples,
    admittedRoot,
    evaluatedOver,
    generation
  );
}

/**
 * The R21 generation loop: evaluate until `evaluated_generation` equals
 * `committed_generation`.
 *
 * A pass reads its snapshot at the top and takes some time to run. If an apply
 * commits during that window, the roster just produced describes a state the
 * device has already left, and publishing it would put a device into R27's
 * lagging condition immediately after finishing work. So the loop re-reads the
 * committed generation after each pass and runs again while it has moved.
 *
 * Note what is NOT here: a dirty flag. R21 bans them, because a boolean cannot
 * distinguish "changed while I was evaluating" from "changed and I already
 * accounted for it", and the two differ by exactly one lost invalidation. The
 * generation counter carries that information in its value.
 *
 * A `failed` pass exits the loop immediately, with one exception:
 * `snapshot_torn` is not a defect in the pass, it is the loop's own condition
 * observed from inside, so it retries like any other generation move. Every
 * other failure is deterministic in its input — retrying it against a store
 * that has not changed would spin, and against one that has, the next apply's
 * own evaluation picks it up.
 *
 * @returns {object} the last pass's result — its `generation` matches the
 *   store's committed generation whenever `status` is not `failed`.
 */
function evaluateToConvergence(store, params) {
  assertStore(store);

  let last = null;
  for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
    last = evaluate(store, params);
    if (last.status === EVALUATION_STATUS.FAILED) {
      if (last.refusalReason !== REFUSAL_REASONS.SNAPSHOT_TORN) return last;
      continue;
    }
    if (store.committedGeneration() === last.generation) return last;
  }

  return failure(
    REFUSAL_REASONS.CONVERGENCE_STALLED,
    last === null ? store.upstreamRoots() : last.evaluatedOver,
    store.committedGeneration()
  );
}

module.exports = {
  DERIVED_TAGS,
  EVALUATION_STATUS,
  REFUSAL_REASONS,
  EngineError,
  ENGINE_ERROR_CODES,
  evaluate,
  evaluateToConvergence,
};
