'use strict';

const { Buffer } = require('node:buffer');

const { rowId: canonicalRowId } = require('./canonical.js');
const { dayKey, addDays } = require('./calendar.js');

/**
 * Admission: raw consensus rows -> (active set, quarantine set, dataset-now).
 *
 * WHAT THIS IS
 * ------------
 * Admission is the operator specified by R28 of the convergence architecture,
 * which REPLACES the "run to fixed point" language of R5. There are exactly
 * three stages and each runs exactly ONCE per evaluation:
 *
 *     P (parse)  strict per-row type and shape validation
 *     C (clamp)  dataset-now, and rejection of rows beyond the clamp ceiling
 *     K (caps)   last-of-day collapse, then the per-entity-day row cap
 *
 * There is no iteration and no feedback. In particular, the output of a stage
 * is never fed back into the candidate domain of an earlier one, and quarantine
 * records are NEVER an input: the candidate domain is always the complete raw
 * row set under control state. Termination is therefore trivial (three passes)
 * and oscillation is not merely unlikely but unrepresentable. Quarantine exists
 * for OBSERVABILITY and for cross-device equality checking through
 * admitted_root; a receiving device that is handed quarantine records must
 * still derive its own, and must get the same ones.
 *
 * The practical consequence people get wrong: quarantine is not sticky (R6). A
 * row rejected by the clamp today is re-derived from scratch tomorrow, and if a
 * later capture widens the ceiling past it, it becomes active again on EVERY
 * device at once, with no release step, no un-quarantine record, and no
 * migration. That property falls out of computing the ceiling from the whole
 * P-surviving set rather than from the rows that happen to have survived C.
 *
 * PURITY
 * ------
 * admit() is a pure function of (rawRows, controlState, params). It reads no
 * clock, no environment, and no module-level mutable state; it never mutates
 * its arguments; and it returns the caller's own row objects by reference in
 * `active` rather than copies, so identity comparisons downstream stay cheap.
 * Two calls with equal inputs return deeply equal outputs, and -- the property
 * that actually matters -- so do two calls whose `rawRows` arrays differ only
 * in order. Every decision below is a function of row CONTENT; array position
 * never appears in a predicate, and every returned list is explicitly ordered.
 *
 * DETERMINISM NOTES
 * -----------------
 * - All ordering uses explicit total comparators over bytes. `compareBytewise`
 *   compares UTF-8 bytes, not UTF-16 code units, because the two disagree for
 *   supplementary-plane characters (a surrogate pair sorts below U+E000 in
 *   UTF-16 order and above it in UTF-8 order) and "bytewise" in the spec means
 *   the encoded bytes.
 * - Day keys are compared as strings. That is exact, not a shortcut: every key
 *   is a fixed-width zero-padded 'YYYY-MM-DD', so lexicographic order and
 *   chronological order coincide.
 * - Captured-at instants are compared through a normalised fixed-width key
 *   (milliseconds always present), because the raw wire forms are NOT
 *   lexicographically ordered: '...:00.500Z' would sort BEFORE '...:00Z' since
 *   '.' (0x2E) is below 'Z' (0x5A), inverting a half-second.
 * - This module performs no arithmetic on observation VALUES at all, so it
 *   needs none of the BigInt statistics helpers. The one BigInt use is the i64
 *   range check in stage P, which is a comparison of exact integers parsed from
 *   decimal text -- never a Number, so the 2^53 cliff is structurally out of
 *   reach.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * - No poison detection. Same-id-different-bytes across the store is R3's job
 *   and produces a synced poison record; admission cannot emit one, so on the
 *   one shape it can observe locally (see `parse:id-collision`) it quarantines
 *   loudly rather than picking a winner.
 * - No refusal. An empty admitted set returns datasetNow === null; turning that
 *   into a typed refusal status is the engine's decision (R8), not admission's.
 * - No assertion handling. Human corrections (R9) are consumed by the detector
 *   and findings layers out of EvaluationInput; admission reads control state
 *   only for entity aliases (see buildAliasResolver).
 */

/** Identifies the admission logic itself, for keying quarantine records (R6). */
const ADMISSION_LOGIC_VERSION = 'admission-v1';

/**
 * The complete observation projection (R2), in a fixed order.
 *
 * Admission is CLOSED over this list: a row carrying any other own property is
 * quarantined rather than trimmed. Trimming would be the more forgiving choice
 * and is exactly wrong here -- the row id is the hash of the whole object, so a
 * stray field is already baked into the identity, and silently ignoring it
 * would let two devices that disagree about which fields exist agree about the
 * active set while disagreeing about its contents.
 */
const OBSERVATION_FIELDS = Object.freeze([
  'capturedAt',
  'entity',
  'eventTime',
  'metric',
  'source',
  'valueMicros',
  'windowType',
]);

/** Window semantics a row may declare. */
const WINDOW_TYPES = Object.freeze(['counter', 'gauge', 'rolling']);

/**
 * The CLOSED vocabulary of quarantine reasons.
 *
 * Reasons are canonical synced records (R6) and are compared across devices, so
 * they are fixed strings rather than interpolated messages. A reason that
 * embedded a field name, an index, or a received value would make the
 * quarantine root depend on incidental text and would turn a phrasing change
 * into a false integrity incident.
 */
const QUARANTINE_REASONS = Object.freeze({
  UNHASHABLE: 'parse:unhashable',
  NOT_AN_OBJECT: 'parse:not-an-object',
  MISSING_FIELD: 'parse:missing-field',
  UNKNOWN_FIELD: 'parse:unknown-field',
  ENTITY: 'parse:entity',
  ENTITY_OVERSIZE: 'parse:entity-oversize',
  ENTITY_NOT_NFC: 'parse:entity-not-nfc',
  METRIC: 'parse:metric',
  METRIC_OVERSIZE: 'parse:metric-oversize',
  METRIC_NOT_NFC: 'parse:metric-not-nfc',
  SOURCE: 'parse:source',
  SOURCE_OVERSIZE: 'parse:source-oversize',
  SOURCE_NOT_NFC: 'parse:source-not-nfc',
  WINDOW_TYPE: 'parse:window-type',
  VALUE: 'parse:value',
  VALUE_RANGE: 'parse:value-range',
  EVENT_TIME: 'parse:event-time',
  CAPTURED_AT: 'parse:captured-at',
  CLAMP_FUTURE: 'clamp:future',
  CAP_SUPERSEDED: 'cap:superseded',
  CAP_OVERFLOW: 'cap:overflow',
});

/** Typed error for caller/integration faults (never for row-level defects). */
class AdmissionError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'AdmissionError';
    this.code = code;
  }
}

const ADMISSION_ERROR_CODES = Object.freeze({
  ROWS: 'E_ROWS',
  PARAMS: 'E_PARAMS',
  CONTROL_STATE: 'E_CONTROL_STATE',
  ALIAS_SHAPE: 'E_ALIAS_SHAPE',
  CLAMP_RANGE: 'E_CLAMP_RANGE',
});

/**
 * Maximum length, in UTF-16 code units, of a free-text observation field.
 *
 * This is an engine constant, not a parameter: it participates in semantic_fp
 * (R24), so changing it is a semantic change that must move the fingerprint. It
 * exists because "oversize -> quarantine" is required by R5 and because an
 * unbounded string turns a single corrupt row into an unbounded hash cost.
 */
const MAX_TEXT_LENGTH = 1024;

/** i64 bounds. Values are carried as decimal text and compared as BigInt. */
const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/**
 * Canonical decimal integer: either a lone zero, or an optionally-negated digit
 * string with no leading zero. Rejects '+1', '007', '1.0', '1e6', ' 1', '',
 * 'NaN', 'Infinity', and -- note the shape of the pattern -- '-0'.
 *
 * The minus sign sits INSIDE the non-zero branch on purpose. Writing it as an
 * optional prefix on the whole alternation is the natural first draft and it
 * quietly admits '-0', which is a second byte string denoting zero: two rows
 * identical in meaning, different in id, both active, forever. One value, one
 * spelling.
 */
const CANONICAL_DECIMAL = /^(0|-?[1-9][0-9]*)$/;

/**
 * The one strict UTC wire grammar for captured-at (§9, Sol 3.16).
 *
 * Deliberately narrower than what calendar.dayKey accepts. dayKey exists to
 * bucket a timestamp into a day and so tolerates a missing time, a space
 * separator, arbitrary fractional digits, and the '+00:00' spelling of UTC.
 * Captured-at is different: it is an ORDERING key -- last-of-day is decided by
 * it -- so every accepted spelling is a way for two devices to disagree about
 * which of two rows is newer. One grammar, one meaning:
 *
 *     YYYY-MM-DDThh:mm:ssZ           (milliseconds optional, exactly three)
 *     YYYY-MM-DDThh:mm:ss.mmmZ
 *
 * Everything else -- offsets including '+00:00', space separators, microsecond
 * precision, a missing time -- is quarantined for the ingestion layer to fix,
 * rather than normalised here where the normalisation itself would become an
 * unversioned semantic rule.
 */
const STRICT_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/**
 * Total order over the UTF-8 bytes of two strings.
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
function compareBytewise(a, b) {
  if (a === b) return 0;
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Injective composite key for grouping.
 *
 * Length-prefixing each part is what makes it injective: a plain separator join
 * collides ('a|b' + 'c' vs 'a' + 'b|c'), and a collision here would silently
 * merge two entities' rows into one last-of-day group.
 *
 * @param {string[]} parts
 * @returns {string}
 */
function groupKey(parts) {
  let out = '';
  for (let i = 0; i < parts.length; i += 1) {
    out += `${parts[i].length}:${parts[i]}`;
  }
  return out;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validate params and return only the fields admission uses.
 *
 * A malformed param is an integration fault, not a data defect, so it throws
 * instead of quarantining: there is no row to blame, and a silent default would
 * make two differently-configured devices disagree about the active set while
 * both reported success. Unknown params are ignored -- the object is shared
 * with the detector and findings layers, which carry their own keys.
 *
 * @param {unknown} params
 * @returns {{clampSlackDays: number, maxRowsPerEntityDay: number}}
 */
function readParams(params) {
  if (!isPlainObject(params)) {
    throw new AdmissionError(ADMISSION_ERROR_CODES.PARAMS, 'params must be a plain object');
  }
  const { clampSlackDays, maxRowsPerEntityDay } = params;
  if (!Number.isSafeInteger(clampSlackDays) || clampSlackDays < 0) {
    throw new AdmissionError(
      ADMISSION_ERROR_CODES.PARAMS,
      'clampSlackDays must be a non-negative safe integer number of whole days'
    );
  }
  if (!Number.isSafeInteger(maxRowsPerEntityDay) || maxRowsPerEntityDay < 1) {
    throw new AdmissionError(
      ADMISSION_ERROR_CODES.PARAMS,
      'maxRowsPerEntityDay must be a safe integer >= 1'
    );
  }
  return { clampSlackDays, maxRowsPerEntityDay };
}

/**
 * Build the entity resolver from alias control state (R10).
 *
 * WHY ADMISSION RESOLVES ALIASES AT ALL
 * Two rows for the same real entity under two spellings must not both survive
 * last-of-day; if they did, a detector that resolved the alias afterwards would
 * see two rows for one (entity, metric, day) and the invariant admission exists
 * to establish would be false at exactly the moment it mattered. R28 says the
 * candidate domain is the raw row set UNDER CONTROL STATE, and this is the only
 * place control state can bind.
 *
 * The resolution rule is R10's: union the winning alias edges, then take the
 * bytewise-least member of each component as its canonical root. Computing the
 * least member in a second pass over finished components (rather than
 * maintaining it during union) is what makes the result independent of the
 * order the edges arrive in -- the least element of a set is a property of the
 * set. Cycles are absorbed harmlessly for the same reason: a cycle is just a
 * component, and a component always has a least member. Cycle detection and the
 * resulting poison record (R10) belong to the store, which owns the record
 * namespace; admission would have nowhere to put one.
 *
 * SHAPE CONTRACT: each alias record must carry non-empty string `from` and `to`
 * fields; any other fields (provenance, sequence, author, id) are ignored here
 * because selection among competing edges is the store's job. A record that
 * does not match throws rather than being skipped. Skipping would be a silent
 * divergence -- the whole failure mode this architecture exists to prevent --
 * whereas a throw surfaces the interface mismatch on the first evaluation.
 *
 * @param {unknown} controlState
 * @returns {(entity: string) => string}
 */
function buildAliasResolver(controlState) {
  if (!isPlainObject(controlState)) {
    throw new AdmissionError(
      ADMISSION_ERROR_CODES.CONTROL_STATE,
      'controlState must be a plain object with assertions and aliases arrays'
    );
  }
  const { aliases, assertions } = controlState;
  if (!Array.isArray(aliases) || !Array.isArray(assertions)) {
    throw new AdmissionError(
      ADMISSION_ERROR_CODES.CONTROL_STATE,
      'controlState.assertions and controlState.aliases must both be arrays'
    );
  }
  if (aliases.length === 0) return (entity) => entity;

  /** @type {Map<string, string>} member -> parent */
  const parent = new Map();

  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    // Path compression. It changes the tree shape, never the partition, so the
    // resulting components -- and therefore the roots chosen below -- are the
    // same with or without it.
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };

  const add = (x) => {
    if (!parent.has(x)) parent.set(x, x);
  };

  for (let i = 0; i < aliases.length; i += 1) {
    const edge = aliases[i];
    const from = isPlainObject(edge) ? edge.from : undefined;
    const to = isPlainObject(edge) ? edge.to : undefined;
    if (typeof from !== 'string' || typeof to !== 'string' || from === '' || to === '') {
      throw new AdmissionError(
        ADMISSION_ERROR_CODES.ALIAS_SHAPE,
        'every alias record must carry non-empty string "from" and "to" fields'
      );
    }
    // Alias endpoints are normalised rather than rejected: control state has no
    // quarantine channel, and canonical hashing normalises anyway, so an NFD
    // spelling here denotes the same entity as its NFC form.
    const a = from.normalize('NFC');
    const b = to.normalize('NFC');
    add(a);
    add(b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  /** @type {Map<string, string>} component representative -> bytewise-least member */
  const least = new Map();
  for (const member of parent.keys()) {
    const root = find(member);
    const current = least.get(root);
    if (current === undefined || compareBytewise(member, current) < 0) {
      least.set(root, member);
    }
  }

  /** @type {Map<string, string>} member -> canonical root */
  const canonicalOf = new Map();
  for (const member of parent.keys()) {
    canonicalOf.set(member, least.get(find(member)));
  }

  return (entity) => {
    const resolved = canonicalOf.get(entity);
    return resolved === undefined ? entity : resolved;
  };
}

/**
 * A total, deterministic description of a value that canonical hashing rejects.
 *
 * Every quarantine record is keyed by row id, so a row whose id cannot be
 * computed still needs one. Refusing to produce an id would mean the row could
 * not be reported at all -- it would vanish, which is the one outcome this
 * pipeline must never have. The descriptor renders types and contents as plain
 * strings so the result is always hashable, and it is deterministic: Number ->
 * String is fully specified by ECMAScript (shortest round-tripping form), keys
 * are ordered bytewise rather than by insertion, and cycles and depth are cut
 * with explicit markers instead of throwing.
 *
 * The resulting id is domain-separated by the wrapper key in `identify`, so it
 * cannot be confused with the id of any well-formed observation.
 *
 * RESIDUAL, stated plainly: description is lossy where serialisation is not.
 * Two unhashable rows that differ only below the depth limit, or only inside a
 * cycle, or only in a getter that throws, describe identically and therefore
 * share one degraded id, so they collapse into ONE quarantine record instead of
 * two. This costs a line of observability and costs nothing in convergence --
 * the collapse is a pure function of content, so every device collapses the
 * same pair the same way -- and it applies only to rows that were already being
 * rejected as unhashable.
 */
function degradedDescriptor(value, seen, depth) {
  if (depth > 32) return { t: 'depth-limit' };
  if (value === null) return { t: 'null' };
  const type = typeof value;
  if (type === 'undefined') return { t: 'undefined' };
  if (type === 'boolean') return { t: 'boolean', v: value ? 'true' : 'false' };
  if (type === 'string') return { t: 'string', v: value.normalize('NFC') };
  if (type === 'number') {
    if (Object.is(value, -0)) return { t: 'number', v: '-0' };
    return { t: 'number', v: String(value) };
  }
  if (type === 'bigint') return { t: 'bigint', v: value.toString(10) };
  if (type === 'symbol') return { t: 'symbol', v: String(value.description) };
  if (type === 'function') return { t: 'function' };
  if (seen.has(value)) return { t: 'cycle' };
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items = [];
      for (let i = 0; i < value.length; i += 1) {
        items.push(degradedDescriptor(value[i], seen, depth + 1));
      }
      return { t: 'array', items };
    }
    const names = Object.getOwnPropertyNames(value).slice().sort(compareBytewise);
    const entries = [];
    for (let i = 0; i < names.length; i += 1) {
      let child;
      try {
        child = degradedDescriptor(value[names[i]], seen, depth + 1);
      } catch {
        // A throwing getter is still a describable fact about the row.
        child = { t: 'accessor-threw' };
      }
      entries.push([names[i].normalize('NFC'), child]);
    }
    const symbolCount = Object.getOwnPropertySymbols(value).length;
    return { t: 'object', entries, symbolKeys: String(symbolCount) };
  } finally {
    seen.delete(value);
  }
}

/**
 * Row identity.
 *
 * `hashable: false` means canonical hashing refused the row, so the id came
 * from the degraded descriptor above. Such a row is always quarantined (stage P
 * checks `hashable` first), which is what keeps the guarantee that every ACTIVE
 * row carries a true content-addressed id.
 *
 * Both branches derive the id from the row's content alone, so equal ids imply
 * equal content and folding duplicates by id is exactly set semantics. There is
 * deliberately no "same id, different bytes" check here: for hashable rows that
 * condition is a SHA-256 collision, and for degraded rows it cannot arise
 * because the id is the hash of the very description being compared. The store
 * is where same-id-different-body becomes poison (R3); admission sees one raw
 * set and folds it.
 *
 * @param {unknown} row
 * @returns {{rowId: string, hashable: boolean}}
 */
function identify(row) {
  try {
    return { rowId: canonicalRowId(row), hashable: true };
  } catch {
    const wrapped = { admissionDegradedRowV1: degradedDescriptor(row, new Set(), 0) };
    return { rowId: canonicalRowId(wrapped), hashable: false };
  }
}

/**
 * The id admission uses for a row, as a TOTAL function: it never throws, for
 * any input whatsoever.
 *
 * For a well-formed observation this is exactly canonical.rowId. For anything
 * canonical hashing refuses it is the degraded id described above. Exported
 * because quarantine records are keyed by row id (R6) and their writer needs to
 * name rows that, by definition, could not be named the ordinary way.
 *
 * @param {unknown} row
 * @returns {string} 64-character lowercase hex
 */
function admissionRowId(row) {
  return identify(row).rowId;
}

/**
 * Classify a free-text field.
 * @returns {'ok'|'invalid'|'oversize'|'not-nfc'}
 */
function checkText(value) {
  if (typeof value !== 'string' || value.length === 0) return 'invalid';
  if (value.length > MAX_TEXT_LENGTH) return 'oversize';
  if (value.normalize('NFC') !== value) return 'not-nfc';
  return 'ok';
}

const TEXT_FIELDS = Object.freeze(['entity', 'metric', 'source']);

const TEXT_REASONS = Object.freeze({
  entity: Object.freeze({
    invalid: QUARANTINE_REASONS.ENTITY,
    oversize: QUARANTINE_REASONS.ENTITY_OVERSIZE,
    'not-nfc': QUARANTINE_REASONS.ENTITY_NOT_NFC,
  }),
  metric: Object.freeze({
    invalid: QUARANTINE_REASONS.METRIC,
    oversize: QUARANTINE_REASONS.METRIC_OVERSIZE,
    'not-nfc': QUARANTINE_REASONS.METRIC_NOT_NFC,
  }),
  source: Object.freeze({
    invalid: QUARANTINE_REASONS.SOURCE,
    oversize: QUARANTINE_REASONS.SOURCE_OVERSIZE,
    'not-nfc': QUARANTINE_REASONS.SOURCE_NOT_NFC,
  }),
});

/**
 * Validate a captured-at timestamp and return its ordering key.
 *
 * The key is the wire form with milliseconds forced present, which makes every
 * key the same width and therefore lexicographically ordered by instant. Two
 * spellings of one instant ('...:00Z' and '...:00.000Z') collapse to the same
 * key and are separated by the row-id tie-break; they are genuinely different
 * rows (different bytes, different ids) that happen to be simultaneous.
 *
 * @param {unknown} value
 * @returns {{day: string, key: string}|null} null when the value is not
 *   acceptable under the strict grammar
 */
function parseCapturedAt(value) {
  if (typeof value !== 'string') return null;
  if (!STRICT_UTC_TIMESTAMP.test(value)) return null;
  const day = value.slice(0, 10);
  // dayKey re-validates the civil date, which the pattern cannot: it accepts
  // '2026-02-30' and '2025-02-29' as digit shapes.
  if (dayKey(day) !== day) return null;
  const hh = Number(value.slice(11, 13));
  const mm = Number(value.slice(14, 16));
  const ss = Number(value.slice(17, 19));
  // 60 is rejected along with everything above it. A leap second has no place
  // in a UTC-days model, and accepting one would mean accepting an instant that
  // the day arithmetic elsewhere cannot represent.
  if (hh > 23 || mm > 59 || ss > 59) return null;
  const millis = value.length === 24 ? value.slice(19, 23) : '.000';
  return { day, key: `${value.slice(0, 19)}${millis}Z` };
}

/**
 * Stage P for one row: the first failing check in a FIXED order wins.
 *
 * Fixing the order is what makes the reason itself deterministic. A row that is
 * wrong in two ways must produce the same reason on every device, or the
 * quarantine root diverges even though the active set agrees.
 *
 * @param {unknown} row
 * @param {boolean} hashable
 * @returns {{reason: string}|{reason: null, capturedDay: string, capturedKey: string}}
 */
function parseRow(row, hashable) {
  if (!hashable) return { reason: QUARANTINE_REASONS.UNHASHABLE };
  if (!isPlainObject(row)) return { reason: QUARANTINE_REASONS.NOT_AN_OBJECT };

  for (let i = 0; i < OBSERVATION_FIELDS.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(row, OBSERVATION_FIELDS[i])) {
      return { reason: QUARANTINE_REASONS.MISSING_FIELD };
    }
  }
  if (Object.getOwnPropertyNames(row).length !== OBSERVATION_FIELDS.length) {
    return { reason: QUARANTINE_REASONS.UNKNOWN_FIELD };
  }

  for (let i = 0; i < TEXT_FIELDS.length; i += 1) {
    const field = TEXT_FIELDS[i];
    const verdict = checkText(row[field]);
    if (verdict !== 'ok') return { reason: TEXT_REASONS[field][verdict] };
  }

  if (!WINDOW_TYPES.includes(row.windowType)) {
    return { reason: QUARANTINE_REASONS.WINDOW_TYPE };
  }

  const { valueMicros } = row;
  if (typeof valueMicros !== 'string' || !CANONICAL_DECIMAL.test(valueMicros)) {
    return { reason: QUARANTINE_REASONS.VALUE };
  }
  const parsed = BigInt(valueMicros);
  if (parsed < I64_MIN || parsed > I64_MAX) {
    return { reason: QUARANTINE_REASONS.VALUE_RANGE };
  }

  // eventTime must be a bare day key and must already be in canonical form.
  // dayKey would happily accept '2026-08-13T05:00:00Z' and bucket it, but a row
  // whose event time carried a time-of-day would have a different id from the
  // identical row without one, so the two forms are not interchangeable and
  // only one is admitted.
  if (typeof row.eventTime !== 'string' || dayKey(row.eventTime) !== row.eventTime) {
    return { reason: QUARANTINE_REASONS.EVENT_TIME };
  }

  const captured = parseCapturedAt(row.capturedAt);
  if (captured === null) return { reason: QUARANTINE_REASONS.CAPTURED_AT };

  return { reason: null, capturedDay: captured.day, capturedKey: captured.key };
}

/**
 * Run admission over a raw row set.
 *
 * @param {unknown[]} rawRows the COMPLETE raw row set (order irrelevant)
 * @param {{assertions: unknown[], aliases: unknown[]}} controlState
 * @param {{clampSlackDays: number, maxRowsPerEntityDay: number}} params
 * @returns {{active: object[], quarantine: {rowId: string, reason: string}[],
 *   datasetNow: string|null}}
 * @throws {AdmissionError} on a caller/integration fault, never on row data
 */
function admit(rawRows, controlState, params) {
  if (!Array.isArray(rawRows)) {
    throw new AdmissionError(ADMISSION_ERROR_CODES.ROWS, 'rawRows must be an array');
  }
  const { clampSlackDays, maxRowsPerEntityDay } = readParams(params);
  const resolveEntity = buildAliasResolver(controlState);

  // ---- identity pass -----------------------------------------------------
  // The raw row set is a SET. An array is merely how it is delivered, so equal
  // ids are folded here and the fold happens before any stage runs. Everything
  // downstream therefore sees each row exactly once no matter how many times
  // the caller listed it.
  //
  // The representative kept for a repeated id is the first one the array
  // listed. That is not an order dependence: equal ids mean equal content, so
  // the members of a fold can differ only in property INSERTION ORDER, which
  // canonical serialisation erases and which no consumer can observe.
  /** @type {Map<string, {rowId: string, row: unknown, hashable: boolean}>} */
  const byId = new Map();
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i];
    const { rowId, hashable } = identify(row);
    if (!byId.has(rowId)) byId.set(rowId, { rowId, row, hashable });
  }

  /** @type {{rowId: string, reason: string}[]} */
  const quarantine = [];
  /** @type {{rowId: string, row: object, entityRoot: string, metric: string,
   *   eventDay: string, capturedDay: string, capturedKey: string}[]} */
  let survivors = [];

  // ---- stage P: parse ----------------------------------------------------
  for (const entry of byId.values()) {
    // Iteration order is input order, and it is irrelevant: every decision
    // below depends only on the entry's content, and every output list is
    // explicitly ordered before it is returned.
    const verdict = parseRow(entry.row, entry.hashable);
    if (verdict.reason !== null) {
      quarantine.push({ rowId: entry.rowId, reason: verdict.reason });
      continue;
    }
    const row = /** @type {any} */ (entry.row);
    survivors.push({
      rowId: entry.rowId,
      row,
      entityRoot: resolveEntity(row.entity),
      metric: row.metric,
      eventDay: row.eventTime,
      capturedDay: verdict.capturedDay,
      capturedKey: verdict.capturedKey,
    });
  }

  // ---- stage C: clamp ----------------------------------------------------
  // The ceiling is computed over ALL P-survivors, including the rows that are
  // about to be clamped. That is the whole mechanism behind non-sticky
  // quarantine: a later capture raises max(capturedAt), which raises the
  // ceiling, which re-admits previously clamped rows on the next evaluation --
  // identically on every device, with no release step. Deriving the ceiling
  // from post-clamp survivors would make the stage self-referential and would
  // reintroduce the fixed-point iteration R28 removed.
  let datasetNow = null;
  if (survivors.length > 0) {
    let maxEventDay = survivors[0].eventDay;
    let maxCapturedDay = survivors[0].capturedDay;
    for (let i = 1; i < survivors.length; i += 1) {
      if (survivors[i].eventDay > maxEventDay) maxEventDay = survivors[i].eventDay;
      if (survivors[i].capturedDay > maxCapturedDay) maxCapturedDay = survivors[i].capturedDay;
    }
    const ceiling = addDays(maxCapturedDay, clampSlackDays);
    if (ceiling === null) {
      // Only reachable at the far edge of the four-digit-year window. Refusing
      // is correct: silently keeping the unshifted ceiling would admit rows the
      // clamp is meant to reject.
      throw new AdmissionError(
        ADMISSION_ERROR_CODES.CLAMP_RANGE,
        'clamp ceiling falls outside the representable calendar range'
      );
    }

    const kept = [];
    for (let i = 0; i < survivors.length; i += 1) {
      if (survivors[i].eventDay > ceiling) {
        quarantine.push({ rowId: survivors[i].rowId, reason: QUARANTINE_REASONS.CLAMP_FUTURE });
      } else {
        kept.push(survivors[i]);
      }
    }
    survivors = kept;

    // R8 to the letter: max event time over the pre-clamp survivors, clamped.
    // Note that when the maximum was clamped away, dataset-now sits at the
    // ceiling and can therefore exceed every surviving row's event day. That is
    // intended -- dataset-now is the edge of the dataset's observed time, not
    // the newest admitted row -- and it keeps the value stable while a burst of
    // implausible future rows is rejected.
    datasetNow = maxEventDay > ceiling ? ceiling : maxEventDay;
  }

  // ---- stage K: caps -----------------------------------------------------
  // K1, last-of-day: at most one row per (entity, metric, event day), the one
  // captured last. Entities are compared after alias resolution so that two
  // spellings of one entity collapse together instead of each keeping a winner.
  /** @type {Map<string, {rowId: string, row: object, entityRoot: string, eventDay: string, capturedKey: string}>} */
  const newestByCell = new Map();
  for (let i = 0; i < survivors.length; i += 1) {
    const cand = survivors[i];
    const key = groupKey([cand.entityRoot, cand.metric, cand.eventDay]);
    const held = newestByCell.get(key);
    if (held === undefined) {
      newestByCell.set(key, cand);
      continue;
    }
    // Newest by captured-at, ties broken by row id bytewise. The tie-break is
    // not decoration: without it two rows captured in the same millisecond
    // would be separated by whichever the array listed first, which is exactly
    // the arrival-order dependence R5 forbids.
    let winner = held;
    let loser = cand;
    if (
      cand.capturedKey > held.capturedKey ||
      (cand.capturedKey === held.capturedKey && compareBytewise(cand.rowId, held.rowId) > 0)
    ) {
      winner = cand;
      loser = held;
    }
    newestByCell.set(key, winner);
    quarantine.push({ rowId: loser.rowId, reason: QUARANTINE_REASONS.CAP_SUPERSEDED });
  }

  // K2, the per-entity-day cap: rank by the fixed total order (event day, row
  // id) and quarantine the overflow. Within one (entity, event day) group the
  // event day is constant, so the ranking reduces to row id -- an arbitrary but
  // stable choice, which is the point. Any rule that preferred "larger" or
  // "more recent" rows would make the surviving set depend on values the cap is
  // supposed to be blind to.
  /** @type {Map<string, object[]>} */
  const byEntityDay = new Map();
  for (const cand of newestByCell.values()) {
    const key = groupKey([cand.entityRoot, cand.eventDay]);
    const bucket = byEntityDay.get(key);
    if (bucket === undefined) byEntityDay.set(key, [cand]);
    else bucket.push(cand);
  }

  /** @type {{rowId: string, row: object}[]} */
  const admitted = [];
  for (const bucket of byEntityDay.values()) {
    if (bucket.length <= maxRowsPerEntityDay) {
      for (let i = 0; i < bucket.length; i += 1) admitted.push(bucket[i]);
      continue;
    }
    const ranked = bucket.slice().sort((a, b) => {
      const byDay = a.eventDay < b.eventDay ? -1 : a.eventDay > b.eventDay ? 1 : 0;
      return byDay !== 0 ? byDay : compareBytewise(a.rowId, b.rowId);
    });
    for (let i = 0; i < ranked.length; i += 1) {
      if (i < maxRowsPerEntityDay) admitted.push(ranked[i]);
      else quarantine.push({ rowId: ranked[i].rowId, reason: QUARANTINE_REASONS.CAP_OVERFLOW });
    }
  }

  admitted.sort((a, b) => compareBytewise(a.rowId, b.rowId));
  quarantine.sort((a, b) => compareBytewise(a.rowId, b.rowId));

  return {
    active: admitted.map((entry) => entry.row),
    quarantine,
    datasetNow,
  };
}

module.exports = {
  ADMISSION_LOGIC_VERSION,
  OBSERVATION_FIELDS,
  WINDOW_TYPES,
  QUARANTINE_REASONS,
  AdmissionError,
  ADMISSION_ERROR_CODES,
  admissionRowId,
  admit,
};
