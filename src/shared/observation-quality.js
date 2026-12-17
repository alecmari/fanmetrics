'use strict';

// ---------------------------------------------------------------------------
// Evidence normalization + quality/freshness/precedence kernel.
//
// Breakdown v1.3 §2.7 ("Build one evidence normalization and precedence
// kernel"). This module is a CANDIDATE: at the commit that introduces it it is
// wired to NOTHING. No consumer imports it, no read model consults it, and the
// existing rank copies (`SOURCE_RANK` in electron/store/shared/analytics-entry.js,
// `FOLLOWERS_SOURCE_RANK_CASE` in electron/v2/write-models/snapshots.js) are
// deliberately left in place. §2.7 step 8 is explicit: duplicate rank copies are
// removed only AFTER all callers use the shared kernel, and that cutover is
// §2.9's work, not this module's.
//
// The kernel is pure: no I/O, no clock, no storage, no policy constants that a
// caller cannot override. Every time-dependent function takes `now` and its
// window as arguments precisely so nothing here can quietly become policy.
// It is also HOST-INDEPENDENT: every instant it accepts must prove a timezone
// anchor before it is parsed (see `isTimezoneAnchoredInstant`), so no answer
// this module gives can change with the machine's `TZ`.
//
// Vocabulary is PINNED by COLLECTOR-CONTRACT-v1.md §3 and mirrored by breakdown
// v1.3 §2.6's `observations` column spec. This module does not invent enum
// values; where the mapping table says "actual collector" it returns `null` and
// makes the caller supply it (see mapLegacySource).
//
// OPEN, and deliberately NOT decided here:
//   - OQ-4 / PR-2 (provisional): the registry `tie_break` field stays `null`;
//     there is no collector-kind promotion at equal quality. This kernel
//     therefore returns an UNDECIDED marker for equal-quality conflicts and
//     never fabricates an ordering.
//   - OC-1 (open conflict): whether `captured_at` recency may break an
//     equal-quality tie. It may not, today — breakdown v1.3 §2.6 step 5 carries
//     a fail-safe default (subordinate insert, incumbent stays live, "consults
//     no clock"). That default is the SINK's write-time rule, not a ranking, so
//     it is not implemented here either. `comparePrecedence` never consults a
//     clock.
// Neither item has been ratified by the owner, and nothing in this file should
// be read as claiming otherwise.
// ---------------------------------------------------------------------------

/** @typedef {'api'|'dom_scrape'|'csv_export'|'manual'} CollectorKind */
/** @typedef {'exact'|'manual'|'proxy'|'rounded'|'unknown'} QualityKind */

// COLLECTOR-CONTRACT-v1.md §3, verbatim. `passive_capture` is reserved
// vocabulary only (OQ-5) and is NOT a legal value.
const COLLECTOR_KINDS = Object.freeze(['api', 'dom_scrape', 'csv_export', 'manual']);
const QUALITY_KINDS = Object.freeze(['exact', 'manual', 'proxy', 'rounded', 'unknown']);

const COLLECTOR_KIND_SET = new Set(COLLECTOR_KINDS);

// Quality precedence: exact > manual > proxy > rounded > unknown
// (COLLECTOR-CONTRACT-v1.md §3; breakdown v1.3 §2.7 step 2).
//
// The ordering is a property of `quality_kind` ALONE. `collector_kind` never
// enters it — that is what keeps "exact DOM == exact API" true (contract §3 R10,
// §8.1). Collapsing the two into one scale is a defect: the provenance split is
// the whole point of carrying two columns.
//
// The absolute numbers are an implementation detail; only the relative order is
// contractual, exactly as with the legacy SOURCE_RANK they reproduce.
const QUALITY_RANK = Object.freeze({
  exact: 4,
  manual: 3,
  proxy: 2,
  rounded: 1,
  unknown: 0,
});

// PR-2 (provisional, OQ-4 open): no owner ruling exists, so there is no
// tie-break. Exported as a named constant so a future ruling arrives as a
// visible data change with a ruling id, never as anonymous code.
const TIE_BREAK = null;

// ---------------------------------------------------------------------------
// Provenance mapping table — breakdown v1.3 §2.7, one entry per table row.
//
// `legacy_source` is the value stored in `followers_source` today (the keys of
// electron/store/shared/analytics-entry.js SOURCE_RANK). `null` marks a row of
// the §2.7 table that has NO legacy source value: CSV export predates nothing,
// it is new-vocabulary-only and arrives through the CSV adapter.
// ---------------------------------------------------------------------------
const PROVENANCE_ROWS = Object.freeze([
  Object.freeze({
    provenance: 'Graph/API exact value',
    legacy_source: 'graph',
    collector_kind: 'api',
    quality_kind: 'exact',
  }),
  Object.freeze({
    provenance: 'Exact browser/DOM value',
    legacy_source: 'exact',
    collector_kind: 'dom_scrape',
    quality_kind: 'exact',
  }),
  Object.freeze({
    provenance: 'Manual override',
    legacy_source: 'manual',
    collector_kind: 'manual',
    quality_kind: 'manual',
  }),
  Object.freeze({
    provenance: 'og_likes proxy',
    legacy_source: 'og_likes',
    collector_kind: 'dom_scrape',
    quality_kind: 'proxy',
  }),
  Object.freeze({
    provenance: 'Rounded browser value',
    legacy_source: 'rounded',
    collector_kind: 'dom_scrape',
    quality_kind: 'rounded',
  }),
  Object.freeze({
    // "Missing/indeterminate → actual collector | unknown". The §2.7 table's
    // collector column says "actual collector" — a value only the caller
    // (registry/descriptor) knows. `CollectorKind` has no 'unknown' member, so
    // this row pins NO collector kind and the caller must supply it. Returning
    // null here is the whole reason this module does not have to invent an enum
    // value the contract does not define.
    provenance: 'Missing/indeterminate',
    legacy_source: 'unknown',
    collector_kind: null,
    quality_kind: 'unknown',
  }),
  Object.freeze({
    // "CSV exact export → csv_export | exact unless descriptor says otherwise".
    // The "unless" half is `clampQuality`: a descriptor/binding ceiling may only
    // LOWER the claim, never raise it (contract §5, §7.1).
    provenance: 'CSV exact export',
    legacy_source: null,
    collector_kind: 'csv_export',
    quality_kind: 'exact',
  }),
]);

// Legacy entries written before the source label existed (pre-Bug 6.5) carry no
// `followers_source` at all, and `followersQuality` treats them as `rounded`.
// Any UNRECOGNIZED string falls into the same branch there. Both are reproduced
// here verbatim — reproducing the live fallback is the point of the equivalence
// proof; "fixing" it in the kernel would be a silent behavior change.
const LEGACY_FALLBACK_QUALITY = 'rounded';

const LEGACY_SOURCE_ROWS = new Map(
  PROVENANCE_ROWS.filter((row) => row.legacy_source !== null).map((row) => [row.legacy_source, row]),
);

function isQualityKind(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(QUALITY_RANK, value);
}

function isCollectorKind(value) {
  return typeof value === 'string' && COLLECTOR_KIND_SET.has(value);
}

/**
 * Rank of a quality kind. Throws on anything outside the pinned enum — it never
 * falls back to a default, because a silent default is exactly how a future
 * enum addition would reorder evidence without a test noticing.
 * @param {QualityKind} qualityKind
 * @returns {number}
 */
function qualityRank(qualityKind) {
  if (!isQualityKind(qualityKind)) {
    throw new TypeError(`E_QUALITY_KIND_INVALID: ${String(qualityKind)}`);
  }
  return QUALITY_RANK[qualityKind];
}

/**
 * Compare two quality kinds. -1 = a lower, 0 = equal, 1 = a higher.
 * Collector kind is not an input, by design (R10).
 */
function compareQuality(a, b) {
  const ra = qualityRank(a);
  const rb = qualityRank(b);
  if (ra < rb) return -1;
  if (ra > rb) return 1;
  return 0;
}

/**
 * Lowest (most conservative) of a claim and any ceilings. This is the
 * "unless descriptor says otherwise" half of the CSV row and the general
 * `quality_kind = min(claim, descriptor ceiling, binding ceiling)` rule of
 * contract §7.1. A ceiling may only LOWER; `null`/`undefined` ceilings are
 * "no ceiling" and are skipped.
 * @param {QualityKind} claim
 * @param {Array<QualityKind|null|undefined>} [ceilings]
 * @returns {{quality_kind: QualityKind, quality_claimed: QualityKind, clamped: boolean}}
 */
function clampQuality(claim, ceilings = []) {
  const claimed = claim;
  qualityRank(claimed);
  if (!Array.isArray(ceilings)) {
    throw new TypeError('E_QUALITY_CEILINGS_INVALID: ceilings must be an array');
  }
  let effective = claimed;
  for (const ceiling of ceilings) {
    if (ceiling === null || ceiling === undefined) continue;
    if (compareQuality(ceiling, effective) < 0) effective = ceiling;
  }
  return {
    quality_kind: effective,
    quality_claimed: claimed,
    clamped: effective !== claimed,
  };
}

/**
 * Map a legacy `followers_source` value onto the contract's
 * (collector_kind, quality_kind) pair.
 *
 * @param {string|null|undefined} legacySource
 * @param {{collectorKind?: CollectorKind}} [options]
 *        `collectorKind` is only consulted for rows whose collector kind the
 *        table leaves open ("actual collector"). Supplying one that CONTRADICTS
 *        a pinned row throws: a caller may not restate provenance the mapping
 *        table already owns (contract §7.1 — provenance is never
 *        collector-assertable).
 * @returns {{legacy_source: string|null, collector_kind: CollectorKind|null,
 *            quality_kind: QualityKind, collector_kind_source: 'table'|'caller'|'unresolved',
 *            mapped_by: 'table'|'legacy_absent_fallback'|'legacy_unrecognized_fallback'}}
 */
function mapLegacySource(legacySource, options = {}) {
  const hint = options && options.collectorKind !== undefined ? options.collectorKind : null;
  if (hint !== null && !isCollectorKind(hint)) {
    throw new TypeError(`E_COLLECTOR_KIND_INVALID: ${String(hint)}`);
  }

  const absent = legacySource === null || legacySource === undefined || legacySource === '';
  const row = !absent && typeof legacySource === 'string' ? LEGACY_SOURCE_ROWS.get(legacySource) : undefined;

  let quality;
  let tableCollectorKind;
  let mappedBy;
  if (row) {
    quality = row.quality_kind;
    tableCollectorKind = row.collector_kind;
    mappedBy = 'table';
  } else {
    // Reproduces followersQuality's fallback exactly: absent OR unrecognized
    // label ⇒ rounded. The collector kind is genuinely unknown for these rows —
    // an unlabeled legacy entry is not evidence that a DOM scrape produced it —
    // so it is left open rather than asserted as `dom_scrape`.
    quality = LEGACY_FALLBACK_QUALITY;
    tableCollectorKind = null;
    mappedBy = absent ? 'legacy_absent_fallback' : 'legacy_unrecognized_fallback';
  }

  let collectorKind = tableCollectorKind;
  let collectorKindSource = tableCollectorKind === null ? 'unresolved' : 'table';
  if (hint !== null) {
    if (tableCollectorKind !== null && tableCollectorKind !== hint) {
      throw new Error(
        `E_COLLECTOR_KIND_PINNED: legacy source "${String(legacySource)}" pins ` +
          `collector_kind "${tableCollectorKind}"; caller supplied "${hint}"`,
      );
    }
    if (tableCollectorKind === null) {
      collectorKind = hint;
      collectorKindSource = 'caller';
    }
  }

  return {
    legacy_source: absent ? null : legacySource,
    collector_kind: collectorKind,
    quality_kind: quality,
    collector_kind_source: collectorKindSource,
    mapped_by: mappedBy,
  };
}

// ---------------------------------------------------------------------------
// Instants
//
// EVERY temporal comparison in this module goes through `toEpochMs`, and there
// is exactly one of it on purpose: an instant is either proven absolute here or
// it never reaches a comparison. The comparison sites are enumerated in the
// `toEpochMs` doc block below.
// ---------------------------------------------------------------------------

// Strict, timezone-ANCHORED ISO-8601 form. Checked BEFORE parsing.
//
// `Date.parse` is not a validator. Given a date-time string with no offset
// (`'2026-08-02T00:30:00'`) ECMA-262 makes it a LOCAL time, so the epoch value
// it returns depends on the host's `TZ`. That turned D10 into a host-dependent
// decision: with a `'2026-08-02T03:00:00Z'` tombstone, the same capture was
// {suppressed: true, eligible: false} under `TZ=UTC` and
// {suppressed: false, eligible: true} under `TZ=America/Chicago`
// (S2-P7-R1-F1). A kernel that ranks and suppresses evidence may not have an
// answer that changes with the machine it runs on.
//
// The fix is fail-closed and lexical: only a string whose FORM proves an
// absolute instant is accepted, and everything else throws `E_INSTANT_INVALID`.
// Nothing is guessed, defaulted, or coerced to UTC — coercing would be inventing
// a timezone policy this unit has no authority to set (the caller knows which
// zone its data came from; the kernel does not).
//
// ACCEPTED: `YYYY-MM-DDTHH:MM:SS[.f{1,9}]` followed by `Z` or `±HH:MM`.
// REJECTED, deliberately narrower than full ISO-8601 (each is a real ISO or
// near-ISO form whose instant is ambiguous, engine-dependent, or both):
//   - no offset .................. '2026-08-02T00:30:00'   (host-dependent)
//   - date only .................. '2026-08-02'            (midnight in WHICH zone?)
//   - no seconds ................. '2026-08-02T00:30Z'
//   - basic-format offset ........ '2026-08-02T00:30:00+0200', '...+02'
//   - lowercase designators ...... '2026-08-02t00:30:00z'
//   - non-ISO shapes ............. 'Aug 2 2026 00:30 GMT', '2026/08/02'
//   - impossible calendar dates .. '2026-02-30T00:00:00Z'  (V8 silently rolls
//                                   this to March 2; see DAYS_IN_MONTH below)
//   - end-of-day hour 24 ......... '2026-08-02T24:00:00Z'  (legal ISO, but it
//                                   denotes the NEXT day and engines differ)
const ISO_INSTANT_FORM = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const DAYS_IN_MONTH = Object.freeze([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Does this string's FORM prove it names one absolute instant?
 * Purely lexical + calendar arithmetic — no clock, no locale, no timezone
 * database is consulted, so the answer is identical on every host.
 */
function isTimezoneAnchoredInstant(value) {
  if (typeof value !== 'string') return false;
  const m = ISO_INSTANT_FORM.exec(value);
  if (m === null) return false;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  if (month < 1 || month > 12) return false;
  const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
  if (day < 1 || day > maxDay) return false;
  // Hour 24 is legal ISO-8601 end-of-day notation, but it names a point on the
  // FOLLOWING date; rejecting it is cheaper than carrying that ambiguity.
  if (hour > 23 || minute > 59 || second > 59) return false;

  // Offset half (absent for the `Z` form, which is offset +00:00 by definition).
  if (m[7] !== undefined) {
    if (Number(m[8]) > 23 || Number(m[9]) > 59) return false;
  }
  return true;
}

/**
 * Convert a caller-supplied instant to epoch ms.
 *
 * Accepts, in order: a valid `Date`; a finite number (already epoch ms, so it
 * carries no timezone at all and cannot drift); a timezone-ANCHORED ISO string.
 * Everything else throws `E_INSTANT_INVALID` — a record whose `captured_at`
 * cannot be read as an unambiguous instant is a contract violation the caller
 * must see, not a record this kernel may quietly rank last or silently
 * reinterpret in the host's timezone.
 *
 * TEMPORAL COMPARISON SITES IN THIS MODULE — all of them funnel through here,
 * so this one guard covers the whole kernel:
 *   1. `isStale`                 → `options.now`      (this function)
 *   2. `isStale`                 → `record.captured_at`
 *   3. `isSuppressedByTombstone` → `capturedAt`
 *   4. `isSuppressedByTombstone` → `tombstoneAt`
 *   5. `supersedesTombstone`     → `capturedAt`
 *   6. `supersedesTombstone`     → `tombstoneAt`
 *   7. `evaluateRecord`          → reaches 1–6 via the three predicates above
 *   8. `selectLive`              → reaches 1–6 via `evaluateRecord`
 * `comparePrecedence` / `resolvePrecedence` compare no instant at all (OC-1),
 * and `freshnessWindowMs` is a DURATION, not an instant — it has no timezone to
 * be wrong about and is range-checked in `isStale` instead.
 */
function toEpochMs(value, label) {
  if (value instanceof Date) {
    const t = value.getTime();
    if (!Number.isFinite(t)) throw new TypeError(`E_INSTANT_INVALID: ${label}`);
    return t;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    if (!isTimezoneAnchoredInstant(value)) {
      throw new TypeError(
        `E_INSTANT_INVALID: ${label}=${value} is not a timezone-anchored instant ` +
          '(required form: YYYY-MM-DDTHH:MM:SS[.fff] followed by Z or ±HH:MM)',
      );
    }
    const t = Date.parse(value);
    // Backstop only. Every string that passes the form check above is parseable
    // by a conforming engine; this branch exists so an engine divergence fails
    // CLOSED instead of returning NaN into an arithmetic comparison.
    if (Number.isFinite(t)) return t;
    throw new TypeError(`E_INSTANT_INVALID: ${label}=${value} did not parse to a finite instant`);
  }
  throw new TypeError(`E_INSTANT_INVALID: ${label}=${String(value)}`);
}

/**
 * Is `captured_at` older than the caller's freshness window?
 * Stale iff `now - captured_at > freshnessWindowMs` (strict — a record exactly
 * at the window edge is still fresh). No default window exists on purpose:
 * freshness policy belongs to the caller, not to this kernel.
 */
function isStale(record, options) {
  const opts = options || {};
  if (!Number.isFinite(opts.freshnessWindowMs) || opts.freshnessWindowMs < 0) {
    throw new TypeError('E_FRESHNESS_WINDOW_REQUIRED: freshnessWindowMs must be a finite number >= 0');
  }
  const now = toEpochMs(opts.now, 'now');
  const capturedAt = toEpochMs(record && record.captured_at, 'captured_at');
  return now - capturedAt > opts.freshnessWindowMs;
}

// ---------------------------------------------------------------------------
// Tombstones — pure predicates, D10 semantics. No storage, no lookup.
// ---------------------------------------------------------------------------

/**
 * D10: a tombstone suppresses a capture with `captured_at <= tombstone_at`.
 * The boundary is inclusive; flipping it to `<` resurrects a capture taken in
 * the same instant as the deletion.
 */
function isSuppressedByTombstone(capturedAt, tombstoneAt) {
  if (tombstoneAt === null || tombstoneAt === undefined) return false;
  return toEpochMs(capturedAt, 'captured_at') <= toEpochMs(tombstoneAt, 'tombstone_at');
}

/**
 * D10: a STRICTLY newer capture is not suppressed and does not resurrect the
 * deleted row — it becomes a distinct row carrying a `supersedes_tombstone`
 * link. This predicate reports eligibility for that link; writing it is the
 * sink's job.
 */
function supersedesTombstone(capturedAt, tombstoneAt) {
  if (tombstoneAt === null || tombstoneAt === undefined) return false;
  return toEpochMs(capturedAt, 'captured_at') > toEpochMs(tombstoneAt, 'tombstone_at');
}

// ---------------------------------------------------------------------------
// Record evaluation
// ---------------------------------------------------------------------------

/**
 * Classify one observation-shaped record.
 *
 * Disposition precedence mirrors breakdown v1.3 §2.6 step 5's conflict table,
 * where the tombstone branch is evaluated FIRST:
 *   tombstone_suppressed > superseded > partial/absent > live_candidate
 *
 * `stale` is orthogonal and REPORTED ONLY — it never changes `live_candidate`.
 * Whether stale evidence still counts is a caller policy (see selectLive's
 * `requireFresh`), and hardcoding it here would be exactly the freshness policy
 * this unit is not authorized to set.
 *
 * @param {{quality_kind?: QualityKind, collector_kind?: CollectorKind|null,
 *          value?: number|null, absent_reason?: string|null,
 *          captured_at: string, superseded_by?: string|null}} record
 * @param {{now: string|number|Date, freshnessWindowMs: number,
 *          tombstoneAt?: string|number|Date|null}} options
 */
function evaluateRecord(record, options) {
  if (!record || typeof record !== 'object') {
    throw new TypeError('E_RECORD_INVALID: record must be an object');
  }
  const opts = options || {};
  const tombstoneAt = opts.tombstoneAt === undefined ? null : opts.tombstoneAt;

  const qualityKind = record.quality_kind;
  qualityRank(qualityKind); // validate — throws on an unpinned enum value

  const collectorKind = record.collector_kind === undefined ? null : record.collector_kind;
  if (collectorKind !== null && !isCollectorKind(collectorKind)) {
    throw new TypeError(`E_COLLECTOR_KIND_INVALID: ${String(collectorKind)}`);
  }

  const stale = isStale(record, opts);
  const superseded = record.superseded_by !== null && record.superseded_by !== undefined;
  const tombstoneSuppressed = isSuppressedByTombstone(record.captured_at, tombstoneAt);
  const supersedesTombstoneEligible = supersedesTombstone(record.captured_at, tombstoneAt);

  // Contract §7.1: `value` is integer|null in v1, and `absent_reason` is present
  // iff `value === null`. A null-valued observation is real evidence of absence
  // but it carries no value to rank, so it is never a live VALUE candidate.
  const valueAbsent = record.value === null || record.value === undefined;
  const hasAbsentReason = typeof record.absent_reason === 'string' && record.absent_reason !== '';

  const liveCandidate = !superseded && !tombstoneSuppressed && !valueAbsent;

  let disposition;
  if (tombstoneSuppressed) disposition = 'tombstone_suppressed';
  else if (superseded) disposition = 'superseded';
  else if (valueAbsent) disposition = hasAbsentReason ? 'partial' : 'absent';
  else disposition = 'live_candidate';

  return {
    quality_kind: qualityKind,
    quality_rank: QUALITY_RANK[qualityKind],
    collector_kind: collectorKind,
    disposition,
    live_candidate: liveCandidate,
    superseded,
    tombstone_suppressed: tombstoneSuppressed,
    supersedes_tombstone_eligible: supersedesTombstoneEligible,
    value_absent: valueAbsent,
    absent_reason: hasAbsentReason ? record.absent_reason : null,
    stale,
    fresh: !stale,
  };
}

// ---------------------------------------------------------------------------
// Precedence
// ---------------------------------------------------------------------------

/**
 * Rank two observation-shaped records against each other on the ONLY axis this
 * kernel is authorized to use: quality.
 *
 * @returns {-1|1|null} -1 = b wins, 1 = a wins, `null` = UNDECIDED.
 *
 * `null` is returned for every equal-quality pair, whatever their collector
 * kinds, whatever their capture times. It is not "a tie the caller may break
 * however it likes" — it is the kernel refusing to invent an ordering that no
 * owner has ruled (PR-2/OQ-4 for the collector axis, OC-1 for the recency axis).
 * Returning 0 here would be a lie shaped like a comparator.
 */
function comparePrecedence(a, b) {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') {
    throw new TypeError('E_RECORD_INVALID: comparePrecedence needs two records');
  }
  const cmp = compareQuality(a.quality_kind, b.quality_kind);
  if (cmp === 0) return null;
  return cmp > 0 ? 1 : -1;
}

/**
 * Two-record resolution with a named reason.
 * @returns {{winner: 'a'|'b'|null, reason: string, tie_break: null}}
 */
function resolvePrecedence(a, b) {
  const cmp = comparePrecedence(a, b);
  if (cmp === null) {
    return { winner: null, reason: 'undecided_equal_quality', tie_break: TIE_BREAK };
  }
  return { winner: cmp > 0 ? 'a' : 'b', reason: 'quality', tie_break: TIE_BREAK };
}

/**
 * Pick the live value among observation-shaped records for ONE evidence cell.
 *
 * @param {Array<object>} records
 * @param {{now: string|number|Date, freshnessWindowMs: number,
 *          tombstoneAt?: string|number|Date|null, requireFresh?: boolean}} options
 * @returns {{winner: object|null, winner_index: number|null, reason: string,
 *            tie_break: null, evaluations: Array<object>,
 *            candidate_indexes: number[], tied_indexes: number[]}}
 *
 * Reasons: `quality` (a single strictly-highest-quality candidate),
 * `undecided_equal_quality` (two or more candidates tie at the top — winner is
 * null and the tied indexes are reported), `no_live_candidate` (everything was
 * superseded, tombstone-suppressed, value-absent, or filtered out by
 * `requireFresh`).
 */
function selectLive(records, options) {
  if (!Array.isArray(records)) {
    throw new TypeError('E_RECORDS_INVALID: records must be an array');
  }
  const opts = options || {};
  const requireFresh = opts.requireFresh === true;

  const evaluations = records.map((record) => evaluateRecord(record, opts));
  const candidateIndexes = [];
  for (let i = 0; i < evaluations.length; i += 1) {
    const evaluation = evaluations[i];
    if (!evaluation.live_candidate) continue;
    if (requireFresh && evaluation.stale) continue;
    candidateIndexes.push(i);
  }

  if (candidateIndexes.length === 0) {
    return {
      winner: null,
      winner_index: null,
      reason: 'no_live_candidate',
      tie_break: TIE_BREAK,
      evaluations,
      candidate_indexes: candidateIndexes,
      tied_indexes: [],
    };
  }

  let topRank = -1;
  for (const i of candidateIndexes) {
    if (evaluations[i].quality_rank > topRank) topRank = evaluations[i].quality_rank;
  }
  const tied = candidateIndexes.filter((i) => evaluations[i].quality_rank === topRank);

  if (tied.length > 1) {
    return {
      winner: null,
      winner_index: null,
      reason: 'undecided_equal_quality',
      tie_break: TIE_BREAK,
      evaluations,
      candidate_indexes: candidateIndexes,
      tied_indexes: tied,
    };
  }

  return {
    winner: records[tied[0]],
    winner_index: tied[0],
    reason: 'quality',
    tie_break: TIE_BREAK,
    evaluations,
    candidate_indexes: candidateIndexes,
    tied_indexes: tied,
  };
}

module.exports = {
  COLLECTOR_KINDS,
  QUALITY_KINDS,
  QUALITY_RANK,
  PROVENANCE_ROWS,
  LEGACY_FALLBACK_QUALITY,
  TIE_BREAK,
  isCollectorKind,
  isQualityKind,
  qualityRank,
  compareQuality,
  clampQuality,
  mapLegacySource,
  isTimezoneAnchoredInstant,
  isStale,
  isSuppressedByTombstone,
  supersedesTombstone,
  evaluateRecord,
  comparePrecedence,
  resolvePrecedence,
  selectLive,
};
