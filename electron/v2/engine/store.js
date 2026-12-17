'use strict';

const { canonicalPayload, rowId: canonicalRowId, CanonicalError } = require('./canonical.js');
const { merkleSetRoot } = require('./merkle.js');

/**
 * The consensus store: raw rows, session manifests and claims, control records,
 * poison, and the upstream root vector U (spec §1 R1-R4, §4 R13, §13 R28).
 *
 * WHAT THIS MODULE IS RESPONSIBLE FOR, AND WHAT IT DELIBERATELY IS NOT
 * -------------------------------------------------------------------
 * R28 draws a hard line: U — the upstream vector — is defined without reference
 * to anything derived, and admission/quarantine are a derived cache that is
 * NEVER a consensus input. This module owns everything on the upstream side of
 * that line and nothing on the other side. It does not clamp, does not cap, does
 * not compute dataset-now, and does not decide what is fit to evaluate.
 *
 * That boundary determines how strict ingestion is allowed to be, which is the
 * single most consequential design decision in this file, so it is stated
 * explicitly:
 *
 *   THE STORE REJECTS WHAT CANNOT BE REPRESENTED AS A ROW.
 *   THE STORE ACCEPTS EVERY ROW THAT CAN, INCLUDING NONSENSE ONES.
 *
 * A row whose `eventTime` reads '2026-13-45', whose `valueMicros` reads 'NaN',
 * or whose `windowType` is a word nobody has defined is a REAL member of the raw
 * consensus set. It is stored, it is hashed into raw_rows_root, it replicates,
 * and admission stage P quarantines it — identically, on every device, from the
 * same inputs (R5, R6; sticky or device-local rejection is banned). If this
 * module dropped such a row at the door instead, two devices that received it
 * through different paths would hold different raw sets, their upstream roots
 * would disagree, and the R16 alarm would fire on a difference no repair
 * exchange could explain. Silent ingest-time filtering is therefore not a
 * safety feature here; it is a divergence generator.
 *
 * What genuinely cannot be represented is rejected loudly and atomically: a row
 * that is not the seven-field string projection, a manifest whose declared row
 * id list does not match its rows (a torn transfer, R4), a record that cannot be
 * canonicalized at all. Those return `{applied: false, reason}` having changed
 * nothing.
 *
 * IDENTITY, DEDUPLICATION, AND POISON (R2, R3, R4)
 * -----------------------------------------------
 * Every member of every namespace is content-addressed. Row identity is exactly
 * `canonical.rowId(observation)` over the seven-field projection — the shared
 * interface contract pins that, so any module may recompute it and get the same
 * answer. Manifests, session claims, and control records are hashed under their
 * own domain tag and a schema version (R1).
 *
 * Because identity is derived from content, re-applying the same row is a
 * content match by construction and deduplicates silently. The interesting case
 * is the one R3 legislates: an id arriving with a DIFFERENT body. Two channels
 * can produce it, and both are treated as poison rather than as a preference
 * between two bodies:
 *
 *   - `id_body_mismatch`: a record carries a DECLARED id (peers transport
 *     `rowId` / `manifestId` / `assertionId` / `aliasId` alongside the bytes)
 *     that does not equal the hash of the bytes it came with. The sender is
 *     asserting an identity its own content does not support.
 *   - `id_collision`: the computed id is already stored under different
 *     canonical bytes. Under content addressing this requires a SHA-256
 *     collision or physical corruption of the store; it is checked anyway,
 *     because §9 requires exactly this re-hash-and-compare as a standing
 *     physical integrity check and because "cannot happen" checks are the only
 *     ones that ever catch corruption.
 *
 * R3 forbids first-writer-wins and forbids silent ignore. So poison detection
 * does two things at once: the apply is refused (nothing from it is stored — the
 * conflicting body never enters the set) AND a poison record is written. The
 * poison record is the one thing that survives a refused apply, and that is
 * deliberate: dropping it would BE the silent ignore the rule bans. Poison
 * records live outside U (they are an alarm, not consensus input), so recording
 * one changes no root and does not bump the generation. Callers — the engine
 * above all — must treat a non-empty `poisons()` as a halt: R3 says evaluation
 * stops and an integrity incident is raised.
 *
 * GENERATIONS (R21)
 * -----------------
 * `committedGeneration()` counts COMMITTED STATE CHANGES, not apply calls. A
 * refused apply leaves it alone, and so does an apply that is a byte-for-byte
 * repeat of state already held, because that apply committed nothing. The useful
 * consequence is that the generation, like U, is a function of the SET of
 * records the device has accepted rather than of the order or the number of
 * times they arrived — two devices that converge on the same data agree on the
 * generation as well, whatever route the data took.
 *
 * DETERMINISM DISCIPLINE
 * ----------------------
 * Every ordering in this file is bytewise over 64-hex ids through an explicit
 * total comparator. Map iteration order (insertion order) is never allowed to
 * reach an output. No wall clock, no locale, no floats: arrival time is not
 * recorded at all, which is R2's `received_at` rule taken to its conclusion —
 * an unsynced field that is never stored cannot leak into a hash.
 */

/** Schema version tag folded into every non-row content id (R1). */
const SCHEMA_VERSION = 1;

/**
 * Per-namespace Merkle domain tags. Exported because derived roots computed
 * elsewhere (admitted_root, findings_root) must follow the same convention and
 * must not collide with these.
 */
const NAMESPACE_TAGS = Object.freeze({
  rawRows: 'saengine:v1:raw_rows',
  manifests: 'saengine:v1:manifests',
  sessionClaims: 'saengine:v1:session_claims',
  assertions: 'saengine:v1:assertions',
  aliases: 'saengine:v1:aliases',
  tombstones: 'saengine:v1:tombstones',
  retention: 'saengine:v1:retention',
  suppressions: 'saengine:v1:suppressions',
});

/** Stable machine-readable rejection reasons returned as `reason`. */
const APPLY_REASONS = Object.freeze({
  SHAPE: 'shape',
  MANIFEST_FIELD: 'manifest_field',
  MANIFEST_ROW_IDS: 'manifest_row_ids',
  MANIFEST_ROW_IDS_MISMATCH: 'manifest_row_ids_mismatch',
  ROW_SHAPE: 'row_shape',
  NOT_CANONICAL: 'not_canonical',
  RECORD_SHAPE: 'record_shape',
  POISON: 'poison',
});

/** Reason codes on poison records (R3). */
const POISON_REASONS = Object.freeze({
  ID_BODY_MISMATCH: 'id_body_mismatch',
  ID_COLLISION: 'id_collision',
});

/**
 * The observation projection (R2): source-derived fields only, all strings.
 * Field ORDER here is documentation; the canonical serializer sorts keys, so no
 * hash depends on it.
 */
const OBSERVATION_FIELDS = Object.freeze([
  'entity',
  'metric',
  'valueMicros',
  'eventTime',
  'capturedAt',
  'windowType',
  'source',
]);

/**
 * Keys a row may carry that are NOT part of its identity.
 *   - `rowId`: the sender's declared identity, checked against the computed one.
 *   - `receivedAt`: local arrival, which R2 pins as unsynced, unhashed, and
 *     invisible to detectors. It is dropped on ingest rather than stored, since
 *     the surest way to keep a local field out of a hash is not to keep it.
 */
const ROW_LOCAL_FIELDS = Object.freeze(['rowId', 'receivedAt']);

const MANIFEST_FIELDS = Object.freeze([
  'deviceId',
  'bootEpoch',
  'deviceSeq',
  'rowIds',
  'semanticFp',
]);

const HEX_ID = /^[0-9a-f]{64}$/;
const DECIMAL_COUNTER = /^(0|[1-9][0-9]*)$/;

/**
 * Total bytewise comparator over equal-length lowercase hex ids.
 *
 * The relational operators on ASCII strings of equal length ARE byte order.
 * Locale-sensitive string comparison is banned outright by the determinism
 * linter, because collation data ships with the ICU build and differs between
 * Node distributions.
 */
function cmpHex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedIds(map) {
  const out = [];
  for (const key of map.keys()) out.push(key);
  return out.sort(cmpHex);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Canonicalize, returning a result rather than throwing, plus the NFC-normalised
 * plain clone the canonical text describes. Re-parsing the canonical text is how
 * the stored object is guaranteed to contain nothing the hash did not see.
 */
function tryCanonical(value) {
  try {
    const text = canonicalPayload(value);
    return { ok: true, text, value: JSON.parse(text) };
  } catch (err) {
    if (err instanceof CanonicalError) return { ok: false, code: err.code };
    throw err;
  }
}

/** Content id under a domain tag and schema version (R1). */
function contentId(domain, body) {
  return canonicalRowId({ d: domain, v: SCHEMA_VERSION, b: body });
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) deepFreeze(value[i]);
    return Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) deepFreeze(value[keys[i]]);
  return Object.freeze(value);
}

/**
 * Normalise a 64-bit counter to a canonical decimal string (R1's i64-as-string
 * rule). Accepts a safe non-negative integer Number or an already-canonical
 * decimal string; rejects BigInt, because the rule is that the CALLER converts
 * and a silent coercion here would hide the one place the conversion was missed.
 */
function normalizeCounter(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return String(value);
  }
  if (typeof value === 'string' && DECIMAL_COUNTER.test(value)) return value;
  return null;
}

/**
 * Validate one incoming row and reduce it to its projection.
 * @returns {{ok: true, projection: object, declaredId: string|null}
 *          |{ok: false, reason: string}}
 */
function readRow(raw) {
  if (!isPlainObject(raw)) return { ok: false, reason: APPLY_REASONS.ROW_SHAPE };

  const projection = {};
  for (let i = 0; i < OBSERVATION_FIELDS.length; i += 1) {
    const field = OBSERVATION_FIELDS[i];
    const value = raw[field];
    if (typeof value !== 'string') return { ok: false, reason: APPLY_REASONS.ROW_SHAPE };
    projection[field] = value;
  }

  // An unrecognised key is refused rather than ignored. Ignoring it would mean
  // a sender could carry information the hash does not cover, and two devices
  // holding "the same" row would disagree about what the row said.
  const keys = Object.getOwnPropertyNames(raw);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (OBSERVATION_FIELDS.includes(key)) continue;
    if (ROW_LOCAL_FIELDS.includes(key)) continue;
    return { ok: false, reason: APPLY_REASONS.ROW_SHAPE };
  }

  let declaredId = null;
  if (Object.prototype.hasOwnProperty.call(raw, 'rowId')) {
    if (typeof raw.rowId !== 'string' || !HEX_ID.test(raw.rowId)) {
      return { ok: false, reason: APPLY_REASONS.ROW_SHAPE };
    }
    declaredId = raw.rowId;
  }

  return { ok: true, projection, declaredId };
}

/**
 * Create a consensus store.
 *
 * @returns {{
 *   applySession: (session: object) => {applied: boolean, reason?: string},
 *   applyAssertion: (assertion: object) => {applied: boolean, reason?: string},
 *   applyAlias: (alias: object) => {applied: boolean, reason?: string},
 *   upstreamRoots: () => object,
 *   rawRows: () => object[],
 *   controlState: () => {assertions: object[], aliases: object[]},
 *   committedGeneration: () => number,
 *   poisons: () => object[],
 * }}
 */
function createStore() {
  /** rowId -> {text, row} where `row` is the frozen public view (projection + rowId). */
  const rows = new Map();
  /** manifestId -> {text, manifest} */
  const manifests = new Map();
  /** claimId -> {manifestId, rowId} */
  const claims = new Map();
  /** assertionId -> {text, record} */
  const assertions = new Map();
  /** aliasId -> {text, record} */
  const aliases = new Map();
  /** poisonId -> frozen poison record */
  const poisonRecords = new Map();

  let generation = 0;

  // Views are pure functions of the committed state, so they are memoised on
  // the generation. This is a cache, never a source of truth: every entry is
  // discarded the moment the generation moves.
  let viewCache = null;

  function bumpGeneration() {
    generation += 1;
    viewCache = null;
  }

  function recordPoison(namespace, id, reason, computedId) {
    const body = { namespace, id, reason, computedId };
    const poisonId = contentId('poison', body);
    if (poisonRecords.has(poisonId)) return;
    poisonRecords.set(poisonId, deepFreeze({ poisonId, ...body }));
    // Deliberately no generation bump: poison is an alarm outside U (see the
    // header). What it must do is be visible, and `poisons()` reads it directly.
    if (viewCache !== null) viewCache.poisons = null;
  }

  /**
   * The R3 gate for one content-addressed insert.
   *
   * @param {string[]} declaredIds every identity the senders claimed for this
   *   body — plural because one body can arrive twice in a session under two
   *   different claims, and each false claim is its own poison.
   * @returns {boolean} true when the insert is poisoned and must not proceed
   */
  function poisoned(namespace, declaredIds, computedId, text, existing) {
    let bad = false;
    for (let i = 0; i < declaredIds.length; i += 1) {
      if (declaredIds[i] !== computedId) {
        recordPoison(namespace, declaredIds[i], POISON_REASONS.ID_BODY_MISMATCH, computedId);
        bad = true;
      }
    }
    if (existing !== undefined && existing.text !== text) {
      recordPoison(namespace, computedId, POISON_REASONS.ID_COLLISION, computedId);
      bad = true;
    }
    return bad;
  }

  /**
   * Apply one session atomically (R4): validate everything, then commit
   * everything, or commit nothing at all.
   */
  function applySession(session) {
    if (!isPlainObject(session)) return { applied: false, reason: APPLY_REASONS.SHAPE };
    const { manifest, rows: incomingRows } = session;
    const sessionKeys = Object.getOwnPropertyNames(session);
    for (let i = 0; i < sessionKeys.length; i += 1) {
      if (sessionKeys[i] !== 'manifest' && sessionKeys[i] !== 'rows') {
        return { applied: false, reason: APPLY_REASONS.SHAPE };
      }
    }
    if (!isPlainObject(manifest) || !Array.isArray(incomingRows)) {
      return { applied: false, reason: APPLY_REASONS.SHAPE };
    }

    // --- manifest fields -------------------------------------------------
    const manifestKeys = Object.getOwnPropertyNames(manifest);
    for (let i = 0; i < manifestKeys.length; i += 1) {
      const key = manifestKeys[i];
      if (MANIFEST_FIELDS.includes(key) || key === 'manifestId') continue;
      return { applied: false, reason: APPLY_REASONS.MANIFEST_FIELD };
    }
    if (typeof manifest.deviceId !== 'string' || manifest.deviceId.length === 0) {
      return { applied: false, reason: APPLY_REASONS.MANIFEST_FIELD };
    }
    if (typeof manifest.semanticFp !== 'string' || manifest.semanticFp.length === 0) {
      return { applied: false, reason: APPLY_REASONS.MANIFEST_FIELD };
    }
    const bootEpoch = normalizeCounter(manifest.bootEpoch);
    const deviceSeq = normalizeCounter(manifest.deviceSeq);
    if (bootEpoch === null || deviceSeq === null) {
      return { applied: false, reason: APPLY_REASONS.MANIFEST_FIELD };
    }
    let declaredManifestId = null;
    if (Object.prototype.hasOwnProperty.call(manifest, 'manifestId')) {
      if (typeof manifest.manifestId !== 'string' || !HEX_ID.test(manifest.manifestId)) {
        return { applied: false, reason: APPLY_REASONS.MANIFEST_FIELD };
      }
      declaredManifestId = manifest.manifestId;
    }

    // The declared list must already be in canonical form. A manifest whose id
    // list is unsorted or repeated would hash differently depending on how the
    // sender happened to assemble it, which would make manifest identity a
    // property of the sender rather than of the session (R4).
    if (!Array.isArray(manifest.rowIds)) {
      return { applied: false, reason: APPLY_REASONS.MANIFEST_ROW_IDS };
    }
    for (let i = 0; i < manifest.rowIds.length; i += 1) {
      const id = manifest.rowIds[i];
      if (typeof id !== 'string' || !HEX_ID.test(id)) {
        return { applied: false, reason: APPLY_REASONS.MANIFEST_ROW_IDS };
      }
      if (i > 0 && cmpHex(manifest.rowIds[i - 1], id) >= 0) {
        return { applied: false, reason: APPLY_REASONS.MANIFEST_ROW_IDS };
      }
    }

    // --- rows ------------------------------------------------------------
    const staged = new Map();
    for (let i = 0; i < incomingRows.length; i += 1) {
      const read = readRow(incomingRows[i]);
      if (!read.ok) return { applied: false, reason: read.reason };
      const canonical = tryCanonical(read.projection);
      if (!canonical.ok) return { applied: false, reason: APPLY_REASONS.NOT_CANONICAL };
      const computedId = canonicalRowId(read.projection);
      const prior = staged.get(computedId);
      if (prior === undefined) {
        staged.set(computedId, {
          text: canonical.text,
          projection: canonical.value,
          declaredIds: read.declaredId === null ? [] : [read.declaredId],
        });
        continue;
      }
      if (prior.text !== canonical.text) {
        // Unreachable without a hash collision; see the header note on why the
        // impossible branch is written down anyway.
        recordPoison('rawRows', computedId, POISON_REASONS.ID_COLLISION, computedId);
        return { applied: false, reason: APPLY_REASONS.POISON };
      }
      // A byte-identical repeat inside one session deduplicates, but a claim it
      // carried does not: every distinct claim still has to face the R3 gate.
      if (read.declaredId !== null && !prior.declaredIds.includes(read.declaredId)) {
        prior.declaredIds.push(read.declaredId);
      }
    }

    // Poison sweep over the whole session before anything is committed, so a
    // refused session leaves a complete alarm rather than the first symptom.
    let sessionPoisoned = false;
    for (const [computedId, entry] of staged) {
      if (poisoned('rawRows', entry.declaredIds, computedId, entry.text, rows.get(computedId))) {
        sessionPoisoned = true;
      }
    }
    if (sessionPoisoned) return { applied: false, reason: APPLY_REASONS.POISON };

    // --- membership agreement (the torn-transfer gate, R4) ---------------
    const computedIds = sortedIds(staged);
    if (computedIds.length !== manifest.rowIds.length) {
      return { applied: false, reason: APPLY_REASONS.MANIFEST_ROW_IDS_MISMATCH };
    }
    for (let i = 0; i < computedIds.length; i += 1) {
      if (computedIds[i] !== manifest.rowIds[i]) {
        return { applied: false, reason: APPLY_REASONS.MANIFEST_ROW_IDS_MISMATCH };
      }
    }

    // --- manifest identity ----------------------------------------------
    const manifestBody = {
      deviceId: manifest.deviceId,
      bootEpoch,
      deviceSeq,
      rowIds: computedIds,
      semanticFp: manifest.semanticFp,
    };
    const manifestCanonical = tryCanonical(manifestBody);
    if (!manifestCanonical.ok) return { applied: false, reason: APPLY_REASONS.NOT_CANONICAL };
    const manifestId = contentId('manifest', manifestCanonical.value);
    if (
      poisoned(
        'manifests',
        declaredManifestId === null ? [] : [declaredManifestId],
        manifestId,
        manifestCanonical.text,
        manifests.get(manifestId)
      )
    ) {
      return { applied: false, reason: APPLY_REASONS.POISON };
    }

    // --- commit ----------------------------------------------------------
    let changed = false;

    for (const [computedId, entry] of staged) {
      if (rows.has(computedId)) continue; // content match: deduplicate
      rows.set(computedId, {
        text: entry.text,
        row: Object.freeze({ ...entry.projection, rowId: computedId }),
      });
      changed = true;
    }

    if (!manifests.has(manifestId)) {
      manifests.set(manifestId, {
        text: manifestCanonical.text,
        manifest: deepFreeze({ ...manifestCanonical.value, manifestId }),
      });
      changed = true;
    }

    for (let i = 0; i < computedIds.length; i += 1) {
      const claimId = contentId('session_row', { manifestId, rowId: computedIds[i] });
      if (claims.has(claimId)) continue;
      claims.set(claimId, Object.freeze({ manifestId, rowId: computedIds[i] }));
      changed = true;
    }

    if (changed) bumpGeneration();
    return { applied: true };
  }

  /**
   * Apply one control record. Assertions and aliases share this path because the
   * store treats both as opaque canonical values: R9's selection order and R10's
   * union-find live in the resolver that reads `controlState()`, not here, and a
   * store that second-guessed their schema would be a second place to keep in
   * step with it.
   */
  function applyControl(namespace, map, idField, record) {
    if (!isPlainObject(record)) return { applied: false, reason: APPLY_REASONS.RECORD_SHAPE };

    const body = {};
    let declaredId = null;
    const keys = Object.getOwnPropertyNames(record);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (key === idField) {
        if (typeof record[key] !== 'string' || !HEX_ID.test(record[key])) {
          return { applied: false, reason: APPLY_REASONS.RECORD_SHAPE };
        }
        declaredId = record[key];
        continue;
      }
      body[key] = record[key];
    }
    if (Object.keys(body).length === 0) {
      return { applied: false, reason: APPLY_REASONS.RECORD_SHAPE };
    }

    const canonical = tryCanonical(body);
    if (!canonical.ok) return { applied: false, reason: APPLY_REASONS.NOT_CANONICAL };

    const id = contentId(namespace, canonical.value);
    const existing = map.get(id);
    if (poisoned(namespace, declaredId === null ? [] : [declaredId], id, canonical.text, existing)) {
      return { applied: false, reason: APPLY_REASONS.POISON };
    }
    if (existing !== undefined) return { applied: true }; // content match

    map.set(id, {
      text: canonical.text,
      record: deepFreeze({ ...canonical.value, [idField]: id }),
    });
    bumpGeneration();
    return { applied: true };
  }

  function views() {
    if (viewCache === null || viewCache.generation !== generation) {
      viewCache = { generation, roots: null, rows: null, control: null, poisons: null };
    }
    return viewCache;
  }

  function rootOf(map, tag) {
    return merkleSetRoot(sortedIds(map), tag);
  }

  return Object.freeze({
    applySession,

    applyAssertion(assertion) {
      return applyControl('assertions', assertions, 'assertionId', assertion);
    },

    applyAlias(alias) {
      return applyControl('aliases', aliases, 'aliasId', alias);
    },

    /**
     * The upstream vector U (R28). Namespaces this build does not yet populate
     * are present with their own empty root: R28 defines U by its eight
     * components, and a device that omitted one could match a device that had
     * members in it.
     */
    upstreamRoots() {
      const cache = views();
      if (cache.roots === null) {
        cache.roots = Object.freeze({
          rawRows: rootOf(rows, NAMESPACE_TAGS.rawRows),
          manifests: rootOf(manifests, NAMESPACE_TAGS.manifests),
          sessionClaims: rootOf(claims, NAMESPACE_TAGS.sessionClaims),
          assertions: rootOf(assertions, NAMESPACE_TAGS.assertions),
          aliases: rootOf(aliases, NAMESPACE_TAGS.aliases),
          tombstones: merkleSetRoot([], NAMESPACE_TAGS.tombstones),
          retention: merkleSetRoot([], NAMESPACE_TAGS.retention),
          suppressions: merkleSetRoot([], NAMESPACE_TAGS.suppressions),
        });
      }
      return cache.roots;
    },

    /**
     * Raw rows in bytewise rowId order. Each element is the seven-field
     * projection plus `rowId`, frozen. NOTE for consumers: `rowId` is attached
     * for use as a key and is NOT part of the hashed projection, so re-hashing a
     * row from this array requires stripping it first.
     */
    rawRows() {
      const cache = views();
      if (cache.rows === null) {
        const ids = sortedIds(rows);
        const out = new Array(ids.length);
        for (let i = 0; i < ids.length; i += 1) out[i] = rows.get(ids[i]).row;
        cache.rows = Object.freeze(out);
      }
      return cache.rows;
    },

    /** Control records, each ordered bytewise by its own content id. */
    controlState() {
      const cache = views();
      if (cache.control === null) {
        const collect = (map) => {
          const ids = sortedIds(map);
          const out = new Array(ids.length);
          for (let i = 0; i < ids.length; i += 1) out[i] = map.get(ids[i]).record;
          return Object.freeze(out);
        };
        cache.control = Object.freeze({
          assertions: collect(assertions),
          aliases: collect(aliases),
        });
      }
      return cache.control;
    },

    committedGeneration() {
      return generation;
    },

    /**
     * Poison records in bytewise id order. A non-empty result means R3 has been
     * triggered: evaluation halts and an integrity incident is raised.
     */
    poisons() {
      const cache = views();
      if (cache.poisons === null) {
        const ids = sortedIds(poisonRecords);
        const out = new Array(ids.length);
        for (let i = 0; i < ids.length; i += 1) out[i] = poisonRecords.get(ids[i]);
        cache.poisons = Object.freeze(out);
      }
      return cache.poisons;
    },
  });
}

module.exports = {
  NAMESPACE_TAGS,
  APPLY_REASONS,
  POISON_REASONS,
  createStore,
};
