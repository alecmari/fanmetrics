'use strict';

// ---------------------------------------------------------------------------
// findings write model — the ONE owner of roster publication and supersession
// for the `findings` table (migration 045, account-scoped by 051).
//
// =====================================================================
// EVERY OPERATION IS SCOPED TO ONE ACCOUNT. THERE IS NO GLOBAL ROSTER.
// =====================================================================
// The engine evaluates ONE account's history per run, so a roster is always
// "account A's findings as of generation N" and never "the device's findings".
// Before migration 051 that was true of the computation and false of the
// storage: the supersession stamp ran over every live row on the device, so
// publishing account B's roster — the legitimately EMPTY one included — retired
// account A's live findings, and `readCurrentGeneration` then reported nothing
// live at all.
//
// `accountId` is therefore REQUIRED on every entry point here, `generation` is a
// PER-ACCOUNT counter, and every statement in this file carries
// `WHERE account_id = ?`. There is deliberately NO default and NO "all accounts"
// mode: a caller that does not know which account it is publishing for does not
// know what it is publishing.
//
// The account is NOT part of the hashed record and NOT part of `identity_fp`.
// `findings_root` is an R16 convergence value and must stay a function of the
// evidence alone; the engine that computes it is pinned byte-for-byte against
// `ops/explore-engine-lab/src/**` and has no account concept. The scope lives in
// the composite primary key `(account_id, identity_fp)` instead — which is what
// makes it real, because the engine's fingerprint hashes no account field and
// two accounts on one platform genuinely do produce equal fingerprints.
//
// =====================================================================
// THIS TABLE IS STRUCTURALLY UNPUBLISHABLE — AND NOT BY ITS OWN SAY-SO
// =====================================================================
// `electron/v2/sync/never-publish.js` is a FAIL-CLOSED PERMIT LIST whose
// `PUBLISHABLE_TABLES` is exactly ['observations'], and
// `electron/v2/sync/outbox.js` (assertPublishable, :286) refuses every table
// that is not on it. `findings` is therefore unpublishable WITHOUT any edit to
// the sync layer: default-deny already covers it. This module accordingly
// requires NOTHING from `../sync/**` — no outbox, no never-publish — and adds
// no name to any list. A findings row can never enter a sync envelope because
// no code path exists that would put it there.
//
// =====================================================================
// WHAT THIS MODULE DELIBERATELY DOES NOT DO
// =====================================================================
//   * It does NOT compute anything. Not the identity fingerprint, not the rank
//     score, not the order key, not the findings root. Every one of those is
//     an ENGINE output (R14) and arrives here already derived. Recomputing a
//     consensus value on the write side would be a second implementation of
//     the scoring function and therefore a divergence source.
//   * It does NOT read a clock. `publishedAt` is caller-supplied, matching the
//     engine's own no-clock rule; `created_at` / `updated_at` come from it.
//   * It does NOT aggregate over consensus values. No SUM, no MAX, no CAST
//     over `rank_score_micros` or any micros field anywhere in this file (§9).
//     Micros stay decimal STRINGS end to end; they routinely exceed what an
//     IEEE double holds exactly, so any arithmetic in SQL would silently lie.
//   * It does NOT delete. A finding that leaves the roster is stamped
//     `superseded_at_generation` and keeps its row. History is never silently
//     destroyed.
//   * It does NOT touch `seen_at` / `suppressed_until`. Those are DEVICE-LOCAL
//     user state (R-P1 / R32), never synced and never part of the root, and a
//     republish must not clear what the local user did.
//   * It does NOT derive the address tuple. `identityTuples` arrive from the
//     engine index-aligned with the records (engine/findings.js) and are stored
//     verbatim. `identityFp` is a digest and cannot be read backwards, so this
//     is the only honest way the address reaches disk.
// ---------------------------------------------------------------------------

const { getDbSafe } = require('../db/helpers/db-safe');
// The CALENDAR-VALID day domain, from the one module that defines it. The engine
// admits a window only when `dayKey(value) === value`, so a shape-only regex here
// was strictly more permissive than the engine that produced the value: it
// accepted 2026-02-30 and 2026-13-01, which the engine rejects outright. Two
// spellings of "is this a day?" in one pipeline is a divergence waiting to
// happen, so there is now one.
const { dayKey } = require('../engine/calendar');

const TABLE = 'findings';

/**
 * Migration 053. ONE ROW PER ACCOUNT recording that a publication HAPPENED —
 * the durable answer to "has a pass ever run for this account", which the
 * `findings` table cannot give when the answer it published was EMPTY. See
 * 053_findings_publications.sql for the whole argument; the short version is
 * that an empty publication inserts no finding row, so `rows[0].generation`
 * reported `null` for "ran and found nothing" and for "never ran" alike, and
 * two Today surfaces said opposite things about the same account as a result.
 */
const PUBLICATIONS_TABLE = 'findings_publications';

const SCHEMA_VERSION = 'findings-v1';
const EVIDENCE_UNIT = 'micros';
const TIERS = Object.freeze(['notify', 'badge', 'log']);
const STATUSES = Object.freeze(['active', 'suppressed']);

/** The rank-input terms that must be present, and which of them are micros. */
const RANK_INPUT_MICROS_KEYS = Object.freeze([
  'tierMicros', 'recencyMicros', 'magnitudeMicros', 'preScoreMicros',
  'diversityNum', 'diversityDen', 'diversifiedMicros',
]);

/** The engine's direction domain, mirrored for the stored address tuple. */
const DIRECTIONS = Object.freeze(['up', 'down', 'n/a']);

/**
 * The sentinel 051 attributed pre-migration rows to. It is not an account id and
 * no publication may ever use it: those rows were published before the account
 * was recorded anywhere, and claiming them for a real account would manufacture
 * an R21 history that account never produced.
 */
const UNATTRIBUTED_ACCOUNT_ID = 'unattributed:pre-051';

const ERROR_CODES = Object.freeze({
  INPUT: 'E_FINDINGS_INPUT',
  RECORD: 'E_FINDINGS_RECORD',
  DUPLICATE: 'E_FINDINGS_DUPLICATE_IDENTITY',
  SCHEMA_VERSION: 'E_FINDINGS_SCHEMA_VERSION',
  GENERATION: 'E_FINDINGS_GENERATION_NOT_ADVANCED',
  ACCOUNT: 'E_FINDINGS_ACCOUNT_REQUIRED',
  TUPLE: 'E_FINDINGS_TUPLE',
  NO_DB: 'E_FINDINGS_NO_DB',
});

class FindingsWriteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FindingsWriteError';
    this.code = code;
  }
}

function _err(code, message) {
  return new FindingsWriteError(code, message);
}

/**
 * A CALENDAR-VALID day key, not merely a well-shaped one.
 *
 * `dayKey` normalizes any admitted instant to 'YYYY-MM-DD' and returns null for
 * anything it cannot place, so the round-trip is exactly the engine's own
 * `isDayKey`: '2026-02-30' shapes correctly and does not round-trip, and is
 * refused here for the same reason the engine refuses it.
 */
function isDayKey(value) {
  if (typeof value !== 'string') return false;
  try {
    return dayKey(value) === value;
  } catch (_) {
    return false;
  }
}

const INSTANT_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/;
// Decimal digits only. The same grammar 045's CHECK enforces
// (`rank_score_micros GLOB '[0-9]*' AND NOT ... GLOB '*[^0-9]*'`), asserted here
// so a bad value is refused with a named error before it reaches SQLite.
//
// This is the UNSIGNED grammar and it is correct for every RANKING term: the
// engine's `preScore` is asserted `>= 0` (engine/findings.js:508), `diversified`
// is a floorDiv of a non-negative product, and `rankScore` is either that value
// compressed or offset upward — so no rank input and no rank score can be
// negative, and the 045 CHECK that says so stays true.
const DECIMAL_RE = /^\d+$/;
// The SIGNED grammar, for EVIDENCE values whose quantity has a direction.
// Canonical BigInt rendering, so '-' may lead but never trail and never stands
// alone. No SQLite CHECK constrains `evidence_json` (045:164 can only assert
// that it is a JSON array — a CHECK cannot walk it), so this regex is the only
// gate and it must admit exactly what the engine legitimately emits.
const SIGNED_DECIMAL_RE = /^-?\d+$/;
const ORDER_KEY_RE = /^\d{20}:/;

/**
 * EVIDENCE KEYS WHOSE VALUE IS SEMANTICALLY SIGNED.
 *
 * The engine deliberately admits negative evidence: `parseCanonicalDecimal`
 * accepts a leading '-' (engine/findings.js:489), the rank magnitude is taken
 * over |v| (:497), and a net-negative record is given `status: 'suppressed'`
 * rather than being dropped (:523) — a decline is a finding, it just sorts
 * below every positive one. Observations themselves are signed at the door
 * (`CANONICAL_DECIMAL = /^(0|-?[1-9][0-9]*)$/`, engine/admission.js:182).
 *
 * So the write model must accept a leading '-' on exactly the keys that carry a
 * direction, and must keep refusing it on the counts and spreads that cannot
 * legitimately be negative. It is NOT a blanket loosening: a negative
 * `baselineSampleCount` or `gapDays` is still a defect and is still refused.
 *
 * SIGNED (this list) — every one is a difference, a rate, a median of
 * differences, or a raw observation value:
 *   rateMicrosPerDay      (mad-rate-outlier) per-day change; negative on decline
 *   baselineMedianMicros  (mad-rate-outlier, cusum) median of signed rates/deltas
 *   deviationMicros       (mad-rate-outlier) rate − baseline median
 *   weeklyDeltaMicros     (cusum) week-over-week change
 *   previousValueMicros   (milestone-ladder) raw observation value
 *   currentValueMicros    (milestone-ladder) raw observation value
 *   lastValueMicros       (relative-staleness) raw observation value
 *
 * UNSIGNED (deliberately absent) — non-negative by construction:
 *   baselineMadMicros, madZeroFloorMicros, modZThresholdTenths (spreads/constants)
 *   cusumMicros (clamped at 0), decisionIntervalMicros, slackMicros
 *   thresholdMicros (a ladder rung), deltaMicros (milestone; an UP-crossing only)
 *   baselineSampleCount, runLengthCount, sustainedWeeksCount, cadenceSampleCount
 *   gapDays, cadenceDays, medianCadenceDays, thresholdDays, observedGapDays
 *
 * A NEW detector emitting a new signed key must add it here. That is the point:
 * the refusal names this list, so the choice is made once, in the open, rather
 * than by a regex that shrugs at everything.
 */
const SIGNED_EVIDENCE_KEYS = Object.freeze(new Set([
  'rateMicrosPerDay',
  'baselineMedianMicros',
  'deviationMicros',
  'weeklyDeltaMicros',
  'previousValueMicros',
  'currentValueMicros',
  'lastValueMicros',
]));

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSafeIndex = (v) => Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;

function _requireDb(options) {
  const db = options && options.db ? options.db : getDbSafe();
  if (!db) throw _err(ERROR_CODES.NO_DB, 'no database handle available');
  return db;
}

function _requireDecimal(value, at) {
  if (typeof value !== 'string' || !DECIMAL_RE.test(value)) {
    throw _err(
      ERROR_CODES.RECORD,
      `${at} must be a decimal micros STRING (digits only) — never a number. `
      + 'Micros exceed IEEE-double exactness and are BigInt everywhere upstream.',
    );
  }
  return value;
}

/**
 * One evidence value, validated against the grammar its KEY earns.
 *
 * Signed keys admit a leading '-'; every other key stays digits-only. Both
 * refusals name the key and the list, because "this value is wrong" and "this
 * key is not yet known to be signed" are different defects with different fixes.
 */
function _requireEvidenceDecimal(value, key, at) {
  const signed = SIGNED_EVIDENCE_KEYS.has(key);
  const re = signed ? SIGNED_DECIMAL_RE : DECIMAL_RE;
  if (typeof value !== 'string' || !re.test(value)) {
    throw _err(
      ERROR_CODES.RECORD,
      `${at} must be a ${signed ? 'SIGNED ' : ''}decimal micros STRING `
      + `(${signed ? "an optional leading '-' then digits" : 'digits only'}) — never a number. `
      + 'Micros exceed IEEE-double exactness and are BigInt everywhere upstream.'
      + (signed || typeof value !== 'string' || !SIGNED_DECIMAL_RE.test(value)
        ? ''
        : ` Evidence key '${key}' is not in SIGNED_EVIDENCE_KEYS: a negative value here is either a `
          + 'detector defect or a key that must be declared signed there, deliberately, with its reason.'),
    );
  }
  return value;
}

function _requireAccountId(value, at) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw _err(
      ERROR_CODES.ACCOUNT,
      `${at} is required — a findings roster belongs to exactly one account and there is no `
      + 'device-wide roster. Publishing without it superseded every other account\'s findings.',
    );
  }
  return value.trim();
}

/**
 * A PUBLISHABLE account id: everything `_requireAccountId` demands, and not the
 * 051 sentinel. The sentinel names rows whose publishing account was never
 * recorded; it is READABLE (a diagnostic may want to look at what 051 parked
 * there) but nothing may ever publish INTO it, because that would silently merge
 * an unattributable history with a real account's.
 */
function _requirePublishableAccountId(value, at) {
  const accountId = _requireAccountId(value, at);
  if (accountId === UNATTRIBUTED_ACCOUNT_ID) {
    throw _err(
      ERROR_CODES.ACCOUNT,
      `${at} must not be '${UNATTRIBUTED_ACCOUNT_ID}' — that sentinel names rows migration 051 `
      + 'could not attribute to any account, and nothing may publish into it.',
    );
  }
  return accountId;
}

/**
 * Flatten one engine `identityTuple` into the address columns 051 added.
 *
 * NOTHING IS DERIVED. `identityFp` is a digest and cannot be read backwards, so
 * the address is stored only because the engine hands it over index-aligned with
 * the records it hashed. `qualifier` is normalized to '' when absent — the same
 * single spelling of "no qualifier" the engine's `makeCandidate` and
 * `identityFingerprint` use, so the stored address renders the bytes the
 * fingerprint was taken over.
 */
function _prepareTuple(tuple, at) {
  if (!isPlainObject(tuple)) throw _err(ERROR_CODES.TUPLE, `${at} must be a plain object`);
  for (const key of ['detectorId', 'entity', 'platform', 'metric']) {
    if (typeof tuple[key] !== 'string' || tuple[key].length === 0) {
      throw _err(ERROR_CODES.TUPLE, `${at}.${key} must be a non-empty string`);
    }
  }
  if (!DIRECTIONS.includes(tuple.direction)) {
    throw _err(ERROR_CODES.TUPLE, `${at}.direction must be one of ${DIRECTIONS.join(', ')}`);
  }
  const w = tuple.window;
  if (!isPlainObject(w) || !isDayKey(w.start) || !isDayKey(w.end)) {
    throw _err(
      ERROR_CODES.TUPLE,
      `${at}.window must be {start, end} as CALENDAR-VALID 'YYYY-MM-DD' day keys — `
      + 'the address is the window the fingerprint was taken over',
    );
  }
  if (w.start > w.end) throw _err(ERROR_CODES.TUPLE, `${at}.window.start must not follow window.end`);
  if (tuple.qualifier !== undefined && tuple.qualifier !== null && typeof tuple.qualifier !== 'string') {
    throw _err(ERROR_CODES.TUPLE, `${at}.qualifier must be a string when present`);
  }
  return {
    detectorId: tuple.detectorId,
    entity: tuple.entity,
    platform: tuple.platform,
    metric: tuple.metric,
    direction: tuple.direction,
    qualifier: tuple.qualifier === undefined || tuple.qualifier === null ? '' : tuple.qualifier,
    windowStart: w.start,
    windowEnd: w.end,
  };
}

/**
 * Validate one R14 record and flatten it into the column tuple 045/051 wants.
 * Nothing is derived here; every field is taken as the engine published it.
 *
 * `tuple` is the engine's matching `identityTuple` or null. When present it is
 * the source of the address AND of the window (the R14 record itself carries no
 * window — that is why 045 stored NULL on every row). When absent, all seven
 * address columns stay NULL rather than being invented, unless the caller
 * supplied `record.window` directly.
 */
function _prepareRecord(record, tuple, at) {
  if (!isPlainObject(record)) throw _err(ERROR_CODES.RECORD, `${at} must be a plain object`);

  if (record.schemaVersion !== SCHEMA_VERSION) {
    throw _err(
      ERROR_CODES.SCHEMA_VERSION,
      `${at}.schemaVersion must be '${SCHEMA_VERSION}' — this write model understands no other `
      + `record shape (got ${JSON.stringify(record.schemaVersion)})`,
    );
  }
  if (typeof record.identityFp !== 'string' || record.identityFp.length === 0) {
    throw _err(ERROR_CODES.RECORD, `${at}.identityFp must be a non-empty string`);
  }
  if (!TIERS.includes(record.tier)) {
    throw _err(ERROR_CODES.RECORD, `${at}.tier must be one of ${TIERS.join(', ')}`);
  }
  if (!STATUSES.includes(record.status)) {
    throw _err(ERROR_CODES.RECORD, `${at}.status must be one of ${STATUSES.join(', ')}`);
  }
  if (record.evidenceUnit !== EVIDENCE_UNIT) {
    throw _err(ERROR_CODES.RECORD, `${at}.evidenceUnit must be '${EVIDENCE_UNIT}'`);
  }

  if (!Array.isArray(record.evidence)) {
    throw _err(ERROR_CODES.RECORD, `${at}.evidence must be an array of {k, vMicros}`);
  }
  const evidence = record.evidence.map((e, i) => {
    if (!isPlainObject(e) || typeof e.k !== 'string' || e.k.length === 0) {
      throw _err(ERROR_CODES.RECORD, `${at}.evidence[${i}].k must be a non-empty string`);
    }
    _requireEvidenceDecimal(e.vMicros, e.k, `${at}.evidence[${i}].vMicros`);
    return { k: e.k, vMicros: e.vMicros };
  });

  const ri = record.rankInputs;
  if (!isPlainObject(ri)) throw _err(ERROR_CODES.RECORD, `${at}.rankInputs must be a plain object`);
  for (const key of RANK_INPUT_MICROS_KEYS) _requireDecimal(ri[key], `${at}.rankInputs.${key}`);
  if (!isSafeIndex(ri.diversityK)) {
    throw _err(ERROR_CODES.RECORD, `${at}.rankInputs.diversityK must be a non-negative plain integer`);
  }
  const rankInputs = {
    tierMicros: ri.tierMicros,
    recencyMicros: ri.recencyMicros,
    magnitudeMicros: ri.magnitudeMicros,
    preScoreMicros: ri.preScoreMicros,
    diversityK: ri.diversityK,
    diversityNum: ri.diversityNum,
    diversityDen: ri.diversityDen,
    diversifiedMicros: ri.diversifiedMicros,
  };

  _requireDecimal(record.rankScoreMicros, `${at}.rankScoreMicros`);
  if (typeof record.orderKey !== 'string' || !ORDER_KEY_RE.test(record.orderKey)) {
    throw _err(
      ERROR_CODES.RECORD,
      `${at}.orderKey must be the engine's buildOrderKey output: 20 complemented digits, ':', `
      + 'then the identity fingerprint. It is an OPAQUE sort token — never parse a score out of it.',
    );
  }

  // The window is OPTIONAL: the R14 record the engine emits carries no window,
  // so it arrives either on the matching identity tuple (the normal path since
  // 051) or from a caller that has it, and a caller that has neither stores NULL
  // rather than a fabricated date. Both or neither — the schema CHECKs the pair.
  let windowStart = null;
  let windowEnd = null;
  if (record.window !== undefined && record.window !== null) {
    const w = record.window;
    if (!isPlainObject(w) || !isDayKey(w.start) || !isDayKey(w.end)) {
      throw _err(
        ERROR_CODES.RECORD,
        `${at}.window must be {start, end} as CALENDAR-VALID 'YYYY-MM-DD' day keys — `
        + 'the same domain the engine admits, so a date the engine would refuse is refused here too',
      );
    }
    if (w.start > w.end) {
      throw _err(ERROR_CODES.RECORD, `${at}.window.start must not follow window.end`);
    }
    windowStart = w.start;
    windowEnd = w.end;
  }

  const address = tuple ? _prepareTuple(tuple, `${at}.identityTuple`) : null;
  if (address) {
    // The tuple's window IS the window the fingerprint was taken over. A caller
    // that also supplied one must agree with it: two windows for one identity is
    // a wiring defect, not a value to pick between.
    if (windowStart !== null && (windowStart !== address.windowStart || windowEnd !== address.windowEnd)) {
      throw _err(
        ERROR_CODES.TUPLE,
        `${at}.window disagrees with the identity tuple's window `
        + `(${windowStart}..${windowEnd} vs ${address.windowStart}..${address.windowEnd})`,
      );
    }
    windowStart = address.windowStart;
    windowEnd = address.windowEnd;
  }

  return {
    identityFp: record.identityFp,
    tier: record.tier,
    status: record.status,
    schemaVersion: record.schemaVersion,
    evidenceUnit: record.evidenceUnit,
    evidenceJson: JSON.stringify(evidence),
    rankInputsJson: JSON.stringify(rankInputs),
    rankScoreMicros: record.rankScoreMicros,
    orderKey: record.orderKey,
    windowStart,
    windowEnd,
    detectorId: address ? address.detectorId : null,
    entity: address ? address.entity : null,
    platform: address ? address.platform : null,
    metric: address ? address.metric : null,
    direction: address ? address.direction : null,
    qualifier: address ? address.qualifier : null,
  };
}

const INSERT_SQL = `
  INSERT INTO ${TABLE} (
    account_id, identity_fp, tier, status, schema_version,
    evidence_unit, evidence_json, rank_inputs_json, rank_score_micros, order_key,
    window_start, window_end,
    detector_id, entity, platform, metric, direction, qualifier,
    first_seen_generation, evaluated_over_json, findings_root,
    generation, superseded_at_generation,
    created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  ON CONFLICT(account_id, identity_fp) DO UPDATE SET
    tier                     = excluded.tier,
    status                   = excluded.status,
    schema_version           = excluded.schema_version,
    evidence_unit            = excluded.evidence_unit,
    evidence_json            = excluded.evidence_json,
    rank_inputs_json         = excluded.rank_inputs_json,
    rank_score_micros        = excluded.rank_score_micros,
    order_key                = excluded.order_key,
    window_start             = excluded.window_start,
    window_end               = excluded.window_end,
    detector_id              = excluded.detector_id,
    entity                   = excluded.entity,
    platform                 = excluded.platform,
    metric                   = excluded.metric,
    direction                = excluded.direction,
    qualifier                = excluded.qualifier,
    evaluated_over_json      = excluded.evaluated_over_json,
    findings_root            = excluded.findings_root,
    generation               = excluded.generation,
    superseded_at_generation = NULL,
    updated_at               = excluded.updated_at
`;
// first_seen_generation (R21), created_at, seen_at and suppressed_until are
// DELIBERATELY absent from the SET list. first_seen_generation records when the
// identity first appeared and must survive every republish; the two local-only
// columns are the device user's, not the publisher's.
//
// The ADDRESS columns ARE in the SET list. The address is a function of the
// identity fingerprint, so a republish restates the same bytes for the same
// identity — except in the one case that matters: a row published before 051
// (or by a caller with no tuple) carries NULLs, and the first republish that
// does have the tuple must be allowed to fill them in rather than being stuck
// with a permanent blank.

const READ_COLUMNS = `
  account_id, identity_fp, tier, status, schema_version,
  evidence_unit, evidence_json, rank_inputs_json, rank_score_micros, order_key,
  window_start, window_end,
  detector_id, entity, platform, metric, direction, qualifier,
  first_seen_generation, evaluated_over_json, findings_root,
  generation, superseded_at_generation,
  created_at, updated_at, seen_at, suppressed_until
`;

// Ordering is the published roster order, spelled with COLLATE BINARY on both
// key columns (§9). TEXT already collates BINARY in SQLite; stating it keeps the
// guarantee visible instead of inherited.
const ORDER_BY = 'ORDER BY order_key COLLATE BINARY, identity_fp COLLATE BINARY';

function _mapRow(row) {
  return {
    accountId: row.account_id,
    identityFp: row.identity_fp,
    tier: row.tier,
    status: row.status,
    schemaVersion: row.schema_version,
    evidenceUnit: row.evidence_unit,
    evidence: JSON.parse(row.evidence_json),
    rankInputs: JSON.parse(row.rank_inputs_json),
    // Straight through as the decimal STRING it was stored as. Never Number().
    rankScoreMicros: row.rank_score_micros,
    orderKey: row.order_key,
    window: row.window_start === null ? null : { start: row.window_start, end: row.window_end },
    // The carried-forward address, or null when the row predates 051 / was
    // published without a tuple. Null means "not recorded", never "no address".
    address: row.detector_id === null ? null : {
      detectorId: row.detector_id,
      entity: row.entity,
      platform: row.platform,
      metric: row.metric,
      direction: row.direction,
      qualifier: row.qualifier,
    },
    firstSeenGeneration: row.first_seen_generation,
    evaluatedOver: JSON.parse(row.evaluated_over_json),
    findingsRoot: row.findings_root,
    generation: row.generation,
    supersededAtGeneration: row.superseded_at_generation,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    seenAt: row.seen_at,
    suppressedUntil: row.suppressed_until,
  };
}

/**
 * The highest generation THIS ACCOUNT's rows carry, or null when it has none.
 *
 * Generations are per-account (051). A device-wide probe would make one
 * account's publication history advance another's counter, which is how the
 * pre-051 global counter turned two accounts into competitors for one sequence.
 */
function _maxGeneration(db, accountId) {
  // No aggregate function: ORDER BY + LIMIT 1 reads the value rather than
  // computing one. (`generation` is bookkeeping, not a consensus value, but the
  // house rule is that this file runs no SQL aggregation at all.)
  const row = db.prepare(
    `SELECT generation FROM ${TABLE} WHERE account_id = ? ORDER BY generation DESC LIMIT 1`
  ).get(accountId);
  return row ? row.generation : null;
}

/**
 * Publish a whole finding roster as one generation, in ONE transaction.
 *
 * INPUT IS THE FULL R14 RECORDS, NOT THE TRIMMED ROSTER ITEMS. The engine's
 * `buildFindings` returns a `roster` of five-field items
 * ({identityFp, tier, evidence, rankScoreMicros, orderKey}) alongside the full
 * records it hashed into the root. Those trimmed items are NOT sufficient here:
 * they carry no `schemaVersion`, no `status` and no `rankInputs`, all of which
 * this table stores and all of which are required for a divergence between two
 * devices to localise to a term. The wiring unit must hand over the FULL
 * records.
 *
 * SEMANTICS — WHOLE-GENERATION REPLACE, WITHIN ONE ACCOUNT:
 *   * `accountId` is REQUIRED and scopes every statement. Another account's
 *     roster is neither read nor written nor superseded — publishing account B,
 *     including publishing B's empty roster, leaves account A exactly as it was;
 *   * `generation` is a PER-ACCOUNT counter and must advance past this
 *     account's own stored generations only;
 *   * every incoming record is upserted at `generation`;
 *   * every row of THIS ACCOUNT not in the incoming roster is stamped
 *     `superseded_at_generation = generation` and KEPT — nothing is ever
 *     deleted, because history is never silently destroyed;
 *   * `first_seen_generation` (R21) is written once, on first insert, and is
 *     never overwritten;
 *   * an identity that returns after being superseded is un-superseded
 *     (`superseded_at_generation` back to NULL) and keeps its original
 *     `first_seen_generation`;
 *   * `seen_at` / `suppressed_until` (local-only, R-P1/R32) are untouched;
 *   * `publishedAt` is CALLER-SUPPLIED. The engine reads no clock and neither
 *     does this module.
 *
 * Generations must advance: `generation` has to be strictly greater than every
 * generation already stored, otherwise the supersession stamp could not be
 * greater than the row it stamps and the run is refused outright.
 *
 * @param {object}   input
 * @param {string}   input.accountId      the account this roster was evaluated FOR. Required.
 * @param {object[]} input.records        FULL R14 records (see above).
 * @param {object[]} [input.identityTuples] the engine's address tuples, index-aligned
 *                                        with `records`. When present, every record
 *                                        must have one; when absent, the address
 *                                        columns are stored NULL rather than invented.
 * @param {string}   input.findingsRoot   R14 merkle root of this roster.
 * @param {number}   input.generation     publishing generation for THIS account; strictly increasing.
 * @param {*}        input.evaluatedOver  R29(c) — the U the roots were computed over.
 * @param {string}   input.publishedAt    caller's clock, 'YYYY-MM-DDT…'.
 * @param {object}   [options]
 * @param {object}   [options.db]                 explicit handle; defaults to the singleton.
 * @param {boolean}  [options.manageTransaction]  false when the caller already owns one.
 * @returns {{accountId: string, inserted: number, updated: number, superseded: number, generation: number}}
 */
function publishRoster(input = {}, options = {}) {
  const db = _requireDb(options);

  if (!isPlainObject(input)) throw _err(ERROR_CODES.INPUT, 'input must be a plain object');
  const accountId = _requirePublishableAccountId(input.accountId, 'input.accountId');
  if (!Array.isArray(input.records)) {
    throw _err(ERROR_CODES.INPUT, 'input.records must be an array of FULL R14 records');
  }
  if (input.identityTuples !== undefined && input.identityTuples !== null
      && !Array.isArray(input.identityTuples)) {
    throw _err(ERROR_CODES.INPUT, 'input.identityTuples, when present, must be an array');
  }
  if (typeof input.findingsRoot !== 'string' || input.findingsRoot.length === 0) {
    throw _err(ERROR_CODES.INPUT, 'input.findingsRoot must be a non-empty string');
  }
  if (!isSafeIndex(input.generation)) {
    throw _err(ERROR_CODES.INPUT, 'input.generation must be a non-negative plain integer');
  }
  if (input.evaluatedOver === undefined) {
    throw _err(ERROR_CODES.INPUT, 'input.evaluatedOver is required (R29(c) — the U the roots were computed over)');
  }
  if (typeof input.publishedAt !== 'string' || !INSTANT_PREFIX_RE.test(input.publishedAt)) {
    throw _err(
      ERROR_CODES.INPUT,
      'input.publishedAt is required and must be a timezone-anchored instant — this module reads no clock',
    );
  }

  const evaluatedOverJson = JSON.stringify(input.evaluatedOver);
  if (typeof evaluatedOverJson !== 'string') {
    throw _err(ERROR_CODES.INPUT, 'input.evaluatedOver must be JSON-serializable');
  }

  // Tuples are matched by identityFp, not by array position. The engine emits
  // them index-aligned, but binding the address to the digest instead of to an
  // index means a caller that reorders one array and not the other gets a named
  // refusal rather than every finding wearing its neighbour's address.
  let tupleByFp = null;
  if (Array.isArray(input.identityTuples)) {
    tupleByFp = new Map();
    for (let i = 0; i < input.identityTuples.length; i += 1) {
      const t = input.identityTuples[i];
      if (!isPlainObject(t) || typeof t.identityFp !== 'string' || t.identityFp.length === 0) {
        throw _err(ERROR_CODES.TUPLE, `input.identityTuples[${i}].identityFp must be a non-empty string`);
      }
      tupleByFp.set(t.identityFp, t);
    }
  }

  const prepared = input.records.map((r, i) => {
    let tuple = null;
    if (tupleByFp !== null) {
      tuple = tupleByFp.get(r && r.identityFp) || null;
      if (tuple === null) {
        // A PARTIAL tuple set is a wiring defect, not a state of the data: the
        // engine publishes one tuple per record on every non-throwing path, so a
        // record with no tuple means the two arrays came from different places.
        throw _err(
          ERROR_CODES.TUPLE,
          `records[${i}] has no matching entry in input.identityTuples — supply the engine's whole `
          + 'tuple array or none of it; a half-addressed roster is not publishable',
        );
      }
    }
    return _prepareRecord(r, tuple, `records[${i}]`);
  });
  const incoming = new Set();
  for (const p of prepared) {
    if (incoming.has(p.identityFp)) {
      throw _err(
        ERROR_CODES.DUPLICATE,
        `records contain identityFp ${p.identityFp} twice — the engine folds equal identities `
        + 'before publishing, so a duplicate here is a caller defect',
      );
    }
    incoming.add(p.identityFp);
  }

  const manage = options.manageTransaction !== false;
  if (manage) db.exec('BEGIN IMMEDIATE');
  try {
    const maxGen = _maxGeneration(db, accountId);
    if (maxGen !== null && input.generation <= maxGen) {
      throw _err(
        ERROR_CODES.GENERATION,
        `input.generation ${input.generation} does not advance past the stored generation ${maxGen} `
        + `for account ${accountId}; each publication is a new generation`,
      );
    }

    // One pre-read decides the counts, so nothing has to be inferred from
    // changes() (an upsert reports 1 either way). SCOPED: another account's rows
    // are not this publication's business in either direction.
    const existing = db.prepare(
      `SELECT identity_fp, superseded_at_generation FROM ${TABLE} WHERE account_id = ?`
    ).all(accountId);
    let inserted = 0;
    let updated = 0;
    let superseded = 0;
    for (const row of existing) {
      if (incoming.has(row.identity_fp)) updated += 1;
      else if (row.superseded_at_generation === null) superseded += 1;
    }
    inserted = prepared.length - updated;

    // 1. Stamp every currently-live row OF THIS ACCOUNT as superseded at this
    //    generation. The upserts below immediately un-stamp the ones that came
    //    back, so the stamp survives only on the identities that actually left
    //    the roster. No DELETE, ever — and the `account_id` predicate is the
    //    whole fix for the cross-account wipe: without it, publishing one
    //    account (even an empty roster) retired every other account's findings.
    db.prepare(
      `UPDATE ${TABLE} SET superseded_at_generation = ?, updated_at = ?`
      + ' WHERE account_id = ? AND superseded_at_generation IS NULL'
    ).run(input.generation, input.publishedAt, accountId);

    // 2. Upsert the incoming roster.
    const insert = db.prepare(INSERT_SQL);
    for (const p of prepared) {
      insert.run(
        accountId, p.identityFp, p.tier, p.status, p.schemaVersion,
        p.evidenceUnit, p.evidenceJson, p.rankInputsJson, p.rankScoreMicros, p.orderKey,
        p.windowStart, p.windowEnd,
        p.detectorId, p.entity, p.platform, p.metric, p.direction, p.qualifier,
        input.generation, evaluatedOverJson, input.findingsRoot,
        input.generation,
        input.publishedAt, input.publishedAt,
      );
    }

    // 3. Record THAT THIS PUBLICATION HAPPENED (053), in the SAME transaction.
    //    Inside, because a publication that committed its rows and lost its
    //    publication record would be exactly the ambiguity 053 exists to close,
    //    only harder to notice. Latest-wins per account: the row is this
    //    account's current publication and its high-water mark.
    //
    //    `finding_count` is `prepared.length` — the size of the roster actually
    //    published, 0 included. A 0 here is a MEASURED zero and is the whole
    //    reason the table exists.
    //
    //    GUARDED. A pre-053 database (an older workspace file opened by this
    //    build before its migrations ran, or a fixture built table-by-table)
    //    has no such table, and a missing bookkeeping row must never cost a
    //    real roster its publication. The rows are the deliverable; this is the
    //    note about them. The failure is swallowed here and NOWHERE ELSE: a
    //    reader that finds no publication row reports "not recorded", which is
    //    true, rather than "never ran", which would not be.
    try {
      db.prepare(
        `INSERT INTO ${PUBLICATIONS_TABLE}`
        + ' (account_id, generation, findings_root, finding_count, published_at)'
        + ' VALUES (?, ?, ?, ?, ?)'
        + ' ON CONFLICT(account_id) DO UPDATE SET'
        + '   generation    = excluded.generation,'
        + '   findings_root = excluded.findings_root,'
        + '   finding_count = excluded.finding_count,'
        + '   published_at  = excluded.published_at'
      ).run(accountId, input.generation, input.findingsRoot, prepared.length, input.publishedAt);
    } catch (err) {
      // Only the "table is not there yet" shape is tolerable. Anything else is
      // a real defect in this statement and must not be hidden by a catch that
      // was written for a migration gap.
      const message = (err && err.message) ? String(err.message) : String(err);
      if (!/no such table/i.test(message)) throw err;
    }

    if (manage) db.exec('COMMIT');
    return { accountId, inserted, updated, superseded, generation: input.generation };
  } catch (err) {
    if (manage) {
      try { db.exec('ROLLBACK'); } catch (_) { /* the transaction is already gone */ }
    }
    throw err;
  }
}

/**
 * ONE ACCOUNT's current roster and the generation it belongs to, read in ONE
 * transaction.
 *
 * §9: a UI read returns the view model AND the generation together, from a
 * single read transaction, so the caller can never pair rows from one
 * generation with a generation number from another.
 *
 * `accountId` is REQUIRED. There is no unscoped read: a roster mixed across
 * accounts is not a roster, and before 051 the unscoped read is what made one
 * account's publication look like every account's.
 *
 * ── 053 · "RAN AND FOUND NOTHING" IS NOT "NEVER RAN" ────────────────────────
 *
 * `rows[0].generation` cannot answer for an EMPTY publication, because an empty
 * publication inserts no row to read it from. It used to report `null` there —
 * the same value it reports for an account nobody has ever evaluated — and two
 * Today surfaces then contradicted each other over the same account: the
 * grading pill said "no findings pass has run" while the digest said the pass
 * "ran and published no finding". Migration 053 records the publication itself,
 * and this read consults it whenever there is no live row, so the three states
 * are finally distinct on the wire:
 *
 *   rows: [...], generation: N, publication: {...}   a live roster
 *   rows: [],    generation: N, publication: {...}   a pass RAN and published
 *                                                    nothing. A real answer.
 *   rows: [],    generation: null, publication: null nothing is recorded. Either
 *                                                    no pass has ever run, or it
 *                                                    ran before 053 and left no
 *                                                    note (see 053's no-backfill
 *                                                    rule). Not claimed as
 *                                                    "never ran" by this module.
 *
 * A LIVE ROW ALWAYS WINS. The publication row is bookkeeping written beside the
 * rows; the rows are the roster. An account with live findings and no
 * publication row (published before 053) keeps reporting its real generation
 * exactly as it always did.
 *
 * @param {object}  options
 * @param {string}  options.accountId
 * @param {object}  [options.db]
 * @param {boolean} [options.manageTransaction]
 * @returns {{accountId: string, rows: object[], generation: (number|null),
 *           publication: ({generation: number, findingsRoot: string,
 *                          findingCount: number, publishedAt: string}|null)}}
 *          rows in published roster order.
 */
function readCurrentGeneration(options = {}) {
  const db = _requireDb(options);
  const accountId = _requireAccountId(options && options.accountId, 'options.accountId');
  const manage = options.manageTransaction !== false;
  if (manage) db.exec('BEGIN');
  try {
    const rows = db.prepare(
      `SELECT ${READ_COLUMNS} FROM ${TABLE}`
      + ` WHERE account_id = ? AND superseded_at_generation IS NULL ${ORDER_BY}`
    ).all(accountId).map(_mapRow);
    // Read INSIDE the same transaction as the rows, for the reason §9 states
    // about the generation: a publication row that landed between two separate
    // reads would pair one publication's bookkeeping with another's roster.
    const publication = _readPublication(db, accountId);
    const generation = rows.length
      ? rows[0].generation
      : (publication ? publication.generation : null);
    if (manage) db.exec('COMMIT');
    return { accountId, rows, generation, publication };
  } catch (err) {
    if (manage) {
      try { db.exec('ROLLBACK'); } catch (_) { /* already gone */ }
    }
    throw err;
  }
}

/**
 * This account's latest publication record (053), or null when none is stored.
 *
 * NULL MEANS "NOT RECORDED", NEVER "NEVER RAN". A database that has not applied
 * 053 has no table at all, and a pre-053 publication left no row (053 does not
 * backfill one, because it would have to invent `published_at`). Both answer
 * null here, and a caller must render that as an absence of the record rather
 * than as an absence of the pass.
 */
function _readPublication(db, accountId) {
  let row;
  try {
    row = db.prepare(
      `SELECT generation, findings_root, finding_count, published_at FROM ${PUBLICATIONS_TABLE}`
      + ' WHERE account_id = ?'
    ).get(accountId);
  } catch (err) {
    // Same narrow tolerance the write side takes: a missing table is a
    // migration state, anything else is a defect in this statement.
    const message = (err && err.message) ? String(err.message) : String(err);
    if (!/no such table/i.test(message)) throw err;
    return null;
  }
  if (!row) return null;
  return {
    generation: row.generation,
    findingsRoot: row.findings_root,
    findingCount: row.finding_count,
    publishedAt: row.published_at,
  };
}

/**
 * The roster as of `generation`, read in ONE transaction.
 *
 * HONEST LIMIT. The table keeps ONE row per identity — its LATEST payload plus
 * supersession bookkeeping — not a payload snapshot per generation. Membership
 * at `generation` is therefore answered from that bookkeeping
 * (`first_seen_generation <= g < superseded_at_generation`), and each returned
 * row carries its latest stored payload. For the CURRENT generation this is
 * exact; for an older one it reports membership faithfully and content as of
 * the row's own `generation`.
 *
 * Generations are PER ACCOUNT (051), so `accountId` is required: generation 3
 * of account A and generation 3 of account B are unrelated numbers.
 *
 * @param {number}  generation
 * @param {object}  options
 * @param {string}  options.accountId
 * @param {object}  [options.db]
 * @param {boolean} [options.manageTransaction]
 * @returns {{accountId: string, rows: object[], generation: number}} rows in published roster order.
 */
function readRosterAtGeneration(generation, options = {}) {
  const db = _requireDb(options);
  const accountId = _requireAccountId(options && options.accountId, 'options.accountId');
  if (!isSafeIndex(generation)) {
    throw _err(ERROR_CODES.INPUT, 'generation must be a non-negative plain integer');
  }
  const manage = options.manageTransaction !== false;
  if (manage) db.exec('BEGIN');
  try {
    const rows = db.prepare(
      `SELECT ${READ_COLUMNS} FROM ${TABLE}
        WHERE account_id = ?
          AND first_seen_generation <= ?
          AND (superseded_at_generation IS NULL OR superseded_at_generation > ?)
        ${ORDER_BY}`
    ).all(accountId, generation, generation).map(_mapRow);
    if (manage) db.exec('COMMIT');
    return { accountId, rows, generation };
  } catch (err) {
    if (manage) {
      try { db.exec('ROLLBACK'); } catch (_) { /* already gone */ }
    }
    throw err;
  }
}

module.exports = {
  publishRoster,
  readCurrentGeneration,
  readRosterAtGeneration,
  FindingsWriteError,
  ERROR_CODES,
  FINDINGS_TABLE: TABLE,
  FINDINGS_PUBLICATIONS_TABLE: PUBLICATIONS_TABLE,
  FINDINGS_SCHEMA_VERSION: SCHEMA_VERSION,
  FINDINGS_UNATTRIBUTED_ACCOUNT_ID: UNATTRIBUTED_ACCOUNT_ID,
  // Exported so a test can pin the list itself rather than re-spelling it, and
  // so a detector author can see it without reading this file top to bottom.
  FINDINGS_SIGNED_EVIDENCE_KEYS: SIGNED_EVIDENCE_KEYS,
};
