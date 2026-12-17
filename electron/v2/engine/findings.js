'use strict';

const { dayKey, diffDays } = require('./calendar.js');
const { rowId } = require('./canonical.js');
const { merkleSetRoot } = require('./merkle.js');
const { floorDiv } = require('./stats.js');

/**
 * Roster construction: candidates in, ranked findings and `findings_root` out
 * (spec §4 R14, and the v1.1 R18 identity split).
 *
 * WHAT THIS MODULE IS FOR
 * -----------------------
 * Detectors produce CANDIDATES -- "this entity moved, on this metric, over this
 * window". A candidate is a claim. The roster is the ORDERED, DEDUPLICATED,
 * PUBLISHED form of those claims, and it is the thing two devices compare when
 * they ask whether they agree. That comparison is the whole point of the
 * engine, so every decision here is made in favour of "the same inputs give the
 * same bytes" and against every convenience that would weaken it.
 *
 * THE IDENTITY SPLIT (R18 v1.1) -- THE ONE RULE MOST WORTH UNDERSTANDING
 * ----------------------------------------------------------------------
 * A finding has TWO distinct fingerprints and they answer two different
 * questions:
 *
 *   identityFp  -- "WHICH finding is this?"  Hashed over the ADDRESS of the
 *                  claim only: {detectorId, entity, platform, metric, window,
 *                  direction, qualifier}. It deliberately excludes the schema
 *                  version and it deliberately excludes every magnitude.
 *
 *   record hash -- "what does this finding SAY?"  Hashed over the complete
 *                  canonical finding record, magnitudes and rank inputs and
 *                  ordering key included. These are the leaves of
 *                  `findings_root`.
 *
 * Excluding magnitudes from identity is what makes a finding TRACKABLE across
 * evaluations: yesterday's "artist:alpha followers fell over this window" and
 * today's restatement of it with one more day of data are the same finding
 * saying something slightly different, so suppressions, acknowledgements, and
 * user-facing dismissals key off identityFp and survive the restatement. If
 * identity included the numbers, every recomputation would mint a brand new
 * finding and every dismissal would be undone by the next capture.
 *
 * THE QUALIFIER, AND WHY IT IS NOT A MAGNITUDE
 * --------------------------------------------
 * `qualifier` is an optional detector-supplied string (default '') and it is the
 * seventh identity field. It exists because "identity excludes magnitudes" was
 * being read as "identity excludes every number", and those are different
 * statements. A MEASURED magnitude -- what the counter read, how far the rate
 * departed -- is content: it restates as data arrives, and putting it in
 * identity would re-mint the finding on every capture. A detector PARAMETER --
 * which rung of a published ladder was crossed, which arm of a two-sided test
 * fired -- is not measured at all. It is part of the question the detector
 * asked, so two different values of it are two different findings by design.
 *
 * The milestone ladder is the case that forced this. One capture step can cross
 * several rungs at once (3,690 -> 14,296 crosses both 5,000 and 10,000), and the
 * detector emits one candidate per rung because the caller's fire-once
 * bookkeeping is per rung. Without a qualifier those candidates share an address
 * -- same detector, entity, platform, metric, window, direction -- while
 * disagreeing on content, which is precisely the conflict the fold below
 * refuses. Fire-once-per-rung semantics therefore DEPEND on the rung being in
 * the identity; it is not a workaround for the conflict, it is the correct
 * address.
 *
 * Per-detector qualifier semantics are documented in src/detectors/index.js,
 * which owns the vocabulary. This module only requires that the value is a
 * string and hashes it verbatim.
 *
 * Excluding the SCHEMA VERSION from identity is the same argument aimed at
 * ourselves: a v2 record layout must not silently un-dismiss every finding on
 * every device the moment it rolls out. The version lives in the RECORD, where
 * it belongs, so `findings_root` still changes when the layout changes and R16's
 * alarm predicate still notices two devices running different code.
 *
 * WHY THE ARITHMETIC IS ALL BigInt AND ALL RATIONAL
 * -------------------------------------------------
 * Ranking is a scoring function, and scoring functions attract floating point.
 * Floating point is exactly what cannot appear here: R16 turns any derived-root
 * difference between two devices into a durable, unsuppressible integrity
 * incident, so a one-unit-in-the-last-place difference between two CPU targets
 * would not be a rounding curiosity, it would be a false alarm that a human has
 * to forensically dismiss. Every score below is therefore an integer count of
 * micros, every decay factor is an exact rational multiplied out as
 * numerator/denominator, and every quotient goes through the single documented
 * floor helper in stats.js. There is no transcendental call anywhere in the
 * ranking, which is why the magnitude term is a BIT LENGTH rather than a
 * logarithm: the base-2 bucket of an integer is a property of its
 * representation, computable exactly, and identical on every machine.
 */

/**
 * Record layout version. It appears in the finding RECORD (so a layout change
 * moves `findings_root` and is visible to R16) and NOT in `identityFp` (so a
 * layout change does not re-mint every finding). See the header note.
 */
const FINDINGS_SCHEMA_VERSION = 'findings-v1';

/** Domain tag for the derived findings root; matches store.js's tag style. */
const FINDINGS_TAG = 'saengine:v1:findings';

/** Domain tag folded into `identityFp` so it cannot collide with a row id. */
const IDENTITY_TAG = 'saengine:v1:finding_identity';

const TIERS = Object.freeze(['notify', 'badge', 'log']);

const DIRECTIONS = Object.freeze(['up', 'down', 'n/a']);

/**
 * Tier contribution, in micros. Tiers are ordinal, not numeric, so these
 * weights are a policy choice rather than a measurement: a `notify` outranks
 * every `badge` that is not substantially more recent or larger, and a `log`
 * contributes nothing at all and is ordered purely by recency and magnitude.
 */
const TIER_WEIGHTS_MICROS = Object.freeze({
  notify: 3000000n,
  badge: 1000000n,
  log: 0n,
});

/** Recency reaches zero this many whole days after the window closes. */
const RECENCY_WINDOW_DAYS = 14;

/** Recency contribution for a window closing on `datasetNow` itself. */
const RECENCY_FULL_MICROS = 1000000n;

/** Micros contributed per base-2 bucket of the largest evidence magnitude. */
const MAGNITUDE_BUCKET_MICROS = 100000n;

/**
 * Ceiling on the base-2 bucket. A detector emitting a value beyond 2^256 has a
 * defect, but the roster is not the place to refuse it: capping keeps the
 * pre-diversity score inside the bound the diversity clamp below relies on,
 * and the outsized value is still visible in the evidence vector.
 */
const MAGNITUDE_BUCKET_CAP = 256;

/**
 * Diversity decay, as the exact rational the multiplier is built from:
 * multiplier(k) = (1 - floor) * decay^k + floor, with decay = 1/2, floor = 1/4.
 */
const DIVERSITY_DECAY = Object.freeze({ num: 1n, den: 2n });
const DIVERSITY_FLOOR = Object.freeze({ num: 1n, den: 4n });

/**
 * Rank of the entity's k-th finding beyond which the multiplier is pinned.
 * See `diversityMultiplier` for why pinning here is EXACT and not an
 * approximation.
 */
const DIVERSITY_K_CAP = 64;

/**
 * Band base for positive findings. Every positive score is offset by this and
 * every net-negative score is compressed strictly below it, which is the
 * "two-tier offset" of the ranking contract. The constant is three orders of
 * magnitude above the largest score the additive terms can produce, so the two
 * bands cannot touch.
 */
const POSITIVE_BAND_OFFSET_MICROS = 1000000000n;

/** Net-negative scores are divided by this before they enter the lower band. */
const NEGATIVE_COMPRESSION_DEN = 4n;

/**
 * Upper bound asserted on every pre-diversity score. It is far above anything
 * the additive terms can reach (tier 3e6 + recency 1e6 + magnitude 2.56e7) and
 * far below the point where the diversity clamp's exactness argument fails.
 */
const PRE_SCORE_BOUND = 1n << 60n;

/** Width of the zero-padded complement in `orderKey`. */
const ORDER_KEY_DIGITS = 20;
const ORDER_KEY_MAX = 10n ** BigInt(ORDER_KEY_DIGITS) - 1n;

/** Typed rejection. `code` is stable and machine-readable. */
class FindingsError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'FindingsError';
    this.code = code;
  }
}

const FINDINGS_ERROR_CODES = Object.freeze({
  CANDIDATES: 'E_CANDIDATES',
  CANDIDATE_SHAPE: 'E_CANDIDATE_SHAPE',
  EVIDENCE: 'E_EVIDENCE',
  EVAL_INPUT: 'E_EVAL_INPUT',
  PARAMS: 'E_PARAMS',
  SCORE_RANGE: 'E_SCORE_RANGE',
});

/**
 * Closed vocabulary of ROSTER REFUSAL kinds.
 *
 * A refusal is not an error and not a rejected input: it is a candidate group
 * the roster declined to publish, reported alongside the roster it survived.
 * The vocabulary is closed for the same reason the engine's refusal reasons are
 * -- it is compared across devices, so an interpolated message would make two
 * devices in the same state disagree about the record of it.
 *
 * `E_IDENTITY_CONFLICT` used to live in FINDINGS_ERROR_CODES and is deliberately
 * gone: an identity conflict is a state of the candidate set, not a fault in the
 * caller, and throwing it took the entire roster down (see `buildRoster`).
 */
const REFUSAL_KINDS = Object.freeze({
  IDENTITY_CONFLICT: 'identity-conflict',
});

// ---------------------------------------------------------------------------
// Primitive validators
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Parse a canonical decimal string into a BigInt.
 *
 * The round-trip check is the whole validator: BigInt's own parser is lenient
 * (it accepts '007', '+7', whitespace, '0x10'), and every one of those spellings
 * is a DIFFERENT byte string for the same number. Two devices that disagree
 * about the spelling would produce different record hashes for identical
 * findings, so only the spelling that survives the round trip is admitted. That
 * also rules out '-0', which renders back as '0'.
 */
function parseCanonicalDecimal(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  let parsed;
  try {
    parsed = BigInt(text);
  } catch {
    return null;
  }
  return parsed.toString() === text ? parsed : null;
}

function isDayKey(value) {
  return typeof value === 'string' && dayKey(value) === value;
}

/** Bytewise order over equal-length lowercase-hex ids and over plain strings. */
function cmpBytewise(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Identity (R18 v1.1)
// ---------------------------------------------------------------------------

/**
 * `identityFp` of a candidate: the fingerprint of WHICH finding this is.
 *
 * Hashed over the address of the claim and nothing else. The domain tag is a
 * field of the hashed object rather than a prefix so the whole thing goes
 * through one canonical serialization; without it a finding identity and a row
 * id could in principle be presented for one another.
 *
 * `qualifier` is hashed unconditionally, with a missing one read as the empty
 * string. That is what makes the field a widening rather than a fork: a
 * detector that never sets one produces exactly the identity it always produced
 * for that address, and no two spellings of "no qualifier" exist.
 *
 * @param {object} candidate a validated candidate
 * @returns {string} 64-character lowercase hex
 */
function identityFingerprint(candidate) {
  return rowId({
    tag: IDENTITY_TAG,
    detectorId: candidate.detectorId,
    entity: candidate.entity,
    platform: candidate.platform,
    metric: candidate.metric,
    window: { start: candidate.window.start, end: candidate.window.end },
    direction: candidate.direction,
    qualifier: candidate.qualifier ?? '',
  });
}

// ---------------------------------------------------------------------------
// Rank components
// ---------------------------------------------------------------------------

/**
 * Base-2 bucket of a magnitude: the number of significant bits, which is
 * floor(log2(v)) + 1 for v > 0 and 0 for v = 0.
 *
 * Counted by shifting rather than computed with a logarithm on purpose. A
 * floating-point logarithm of a large integer is not bit-identical across
 * builds and would put a rounding boundary right where two adjacent buckets
 * meet; the bit count is a property of the integer itself.
 *
 * The loop is bounded by the bucket cap, so it terminates in at most 256 steps
 * however large the input is.
 *
 * @param {bigint} value
 * @returns {number} 0..MAGNITUDE_BUCKET_CAP
 */
function magnitudeBucket(value) {
  if (typeof value !== 'bigint') throw new TypeError('magnitudeBucket requires a BigInt');
  let remaining = value < 0n ? -value : value;
  let bits = 0;
  while (remaining > 0n && bits < MAGNITUDE_BUCKET_CAP) {
    remaining >>= 1n;
    bits += 1;
  }
  return bits;
}

/**
 * Recency term: full weight for a window closing on `datasetNow`, decaying
 * linearly to exactly zero `RECENCY_WINDOW_DAYS` later.
 *
 * A window whose end is in the FUTURE relative to `datasetNow` scores the same
 * as one closing today rather than more than one closing today. Rewarding a
 * future end date would let a detector buy rank with an optimistic window, and
 * "more recent than the newest data" is not a meaningful state.
 *
 * A null `datasetNow` (no active rows at all) yields zero for every candidate,
 * which is neutral: the term is then a constant and drops out of the ordering.
 *
 * @param {string|null} datasetNow
 * @param {string} windowEnd
 * @returns {bigint} micros in [0, RECENCY_FULL_MICROS]
 */
function recencyMicros(datasetNow, windowEnd) {
  if (datasetNow === null) return 0n;
  const age = diffDays(datasetNow, windowEnd);
  if (age === null) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
      'window end and datasetNow must both be representable day keys'
    );
  }
  if (age <= 0) return RECENCY_FULL_MICROS;
  if (age >= RECENCY_WINDOW_DAYS) return 0n;
  const remaining = BigInt(RECENCY_WINDOW_DAYS - age);
  return floorDiv(RECENCY_FULL_MICROS * remaining, BigInt(RECENCY_WINDOW_DAYS));
}

/**
 * Diversity multiplier for the k-th finding of one entity, as an EXACT rational.
 *
 *   multiplier(k) = (1 - floor) * decay^k + floor
 *                 = (3/4) * (1/2)^k + 1/4
 *                 = (3 + 2^k) / (4 * 2^k)
 *
 *   k = 0 -> 4/4    k = 1 -> 5/8    k = 2 -> 7/16
 *   k = 3 -> 11/32  k = 4 -> 19/64
 *
 * The closed form is what is returned, not a repeated multiplication: repeated
 * multiplication with an intermediate floor at each step would make the result
 * depend on the order the halvings were applied and would drift away from the
 * stated formula. One numerator, one denominator, one floor at the end.
 *
 * WHY PINNING AT `DIVERSITY_K_CAP` IS EXACT, NOT AN APPROXIMATION
 * The multiplier is floor/1 plus the term 3/(4 * 2^k). Applied to a score s the
 * diversified value is floor(s/4 + 3s/(4 * 2^k)). The base s/4 has fractional
 * part in {0, 1/4, 1/2, 3/4}, so it is either an exact integer or at least 1/4
 * below the next one. For k >= 64 and s < 2^60 the extra term is at most
 * 3 * 2^60 / 2^66 = 3/64, which is smaller than that 1/4 gap and cannot carry
 * the floor across an integer boundary. So every k >= 64 yields the identical
 * result, and pinning avoids building a 2^k that no longer fits anywhere
 * useful when an entity carries a pathological number of findings. The bound on
 * s is asserted rather than assumed (see `E_SCORE_RANGE`).
 *
 * @param {number} k rank of the finding within its entity, 0-based
 * @returns {{num: bigint, den: bigint}}
 */
function diversityMultiplier(k) {
  if (!Number.isSafeInteger(k) || k < 0) {
    throw new FindingsError(FINDINGS_ERROR_CODES.PARAMS, 'diversity k must be a non-negative integer');
  }
  const effective = BigInt(k > DIVERSITY_K_CAP ? DIVERSITY_K_CAP : k);
  const power = 1n << effective; // 2^k, exact
  // (1 - floor) as a rational is (den - num)/den = 3/4 for floor = 1/4.
  const floorNum = DIVERSITY_FLOOR.num; // 1
  const floorDen = DIVERSITY_FLOOR.den; // 4
  const headNum = floorDen - floorNum; // 3
  // (headNum/floorDen) * (1/power) + (floorNum/floorDen)
  //   = (headNum + floorNum * power) / (floorDen * power)
  return Object.freeze({
    num: headNum + floorNum * power,
    den: floorDen * power,
  });
}

// ---------------------------------------------------------------------------
// Candidate validation
// ---------------------------------------------------------------------------

/**
 * Validate one candidate and pre-compute everything about it that depends on
 * the candidate ALONE (identity, evidence sum, magnitude, additive score).
 * Nothing that depends on the candidate SET is computed here.
 */
function prepareCandidate(candidate, index, datasetNow) {
  const at = `candidates[${index}]`;
  if (!isPlainObject(candidate)) {
    throw new FindingsError(FINDINGS_ERROR_CODES.CANDIDATE_SHAPE, `${at} must be a plain object`);
  }

  for (const field of ['detectorId', 'entity', 'platform', 'metric']) {
    if (!isNonEmptyString(candidate[field])) {
      throw new FindingsError(
        FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
        `${at}.${field} must be a non-empty string`
      );
    }
  }

  if (!DIRECTIONS.includes(candidate.direction)) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
      `${at}.direction must be one of ${DIRECTIONS.join(', ')}`
    );
  }
  // Absent is the only accepted spelling of "no qualifier". A null or a number
  // would hash to the same identity as the empty string through the `??` in
  // `identityFingerprint`, and two spellings of one address is exactly the
  // ambiguity the canonical-decimal validator below exists to prevent.
  if (candidate.qualifier !== undefined && typeof candidate.qualifier !== 'string') {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
      `${at}.qualifier must be a string when present`
    );
  }
  const qualifier = candidate.qualifier === undefined ? '' : candidate.qualifier;
  if (!TIERS.includes(candidate.tier)) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
      `${at}.tier must be one of ${TIERS.join(', ')}`
    );
  }

  const window = candidate.window;
  if (!isPlainObject(window) || !isDayKey(window.start) || !isDayKey(window.end)) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
      `${at}.window must be {start, end} as 'YYYY-MM-DD' day keys`
    );
  }
  if (window.start > window.end) {
    // Day keys are fixed-width and zero-padded, so string order IS date order.
    throw new FindingsError(
      FINDINGS_ERROR_CODES.CANDIDATE_SHAPE,
      `${at}.window.start must not follow window.end`
    );
  }

  if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.EVIDENCE,
      `${at}.evidence must be a non-empty array`
    );
  }

  // Evidence is a VECTOR: the detector's order is content and is preserved.
  // Keys must be unique so the vector also reads as a lookup, and so a detector
  // cannot smuggle two different values for one label past a consumer that
  // takes the first match.
  const evidence = [];
  const seenKeys = new Set();
  let netMicros = 0n;
  let topAbs = 0n;
  for (let i = 0; i < candidate.evidence.length; i += 1) {
    const entry = candidate.evidence[i];
    if (!isPlainObject(entry) || !isNonEmptyString(entry.k)) {
      throw new FindingsError(
        FINDINGS_ERROR_CODES.EVIDENCE,
        `${at}.evidence[${i}] must be {k, vMicros} with a non-empty k`
      );
    }
    const key = entry.k.normalize('NFC');
    if (seenKeys.has(key)) {
      throw new FindingsError(
        FINDINGS_ERROR_CODES.EVIDENCE,
        `${at}.evidence[${i}] repeats key "${key}"`
      );
    }
    seenKeys.add(key);
    const value = parseCanonicalDecimal(entry.vMicros);
    if (value === null) {
      throw new FindingsError(
        FINDINGS_ERROR_CODES.EVIDENCE,
        `${at}.evidence[${i}].vMicros must be a canonical decimal integer string`
      );
    }
    netMicros += value;
    const abs = value < 0n ? -value : value;
    if (abs > topAbs) topAbs = abs;
    evidence.push(Object.freeze({ k: key, vMicros: value.toString() }));
  }

  const identityFp = identityFingerprint(candidate);

  const tierMicros = TIER_WEIGHTS_MICROS[candidate.tier];
  const recency = recencyMicros(datasetNow, window.end);
  const magnitude = BigInt(magnitudeBucket(topAbs)) * MAGNITUDE_BUCKET_MICROS;
  const preScore = tierMicros + recency + magnitude;

  if (preScore < 0n || preScore >= PRE_SCORE_BOUND) {
    // Unreachable with the constants above; asserted because the diversity
    // clamp's exactness argument depends on this bound holding.
    throw new FindingsError(
      FINDINGS_ERROR_CODES.SCORE_RANGE,
      `${at} produced a pre-diversity score outside the representable band`
    );
  }

  const frozenEvidence = Object.freeze(evidence);
  // Net-negative findings are "suppressed": the claim is real and stays in the
  // roster and in the root, but the two-tier offset puts it below every
  // positive so a surface can truncate the roster without ever hiding a
  // positive behind a negative.
  const status = netMicros < 0n ? 'suppressed' : 'active';

  // Content fingerprint: everything the finding SAYS, before any set-dependent
  // ranking. Two candidates sharing an identityFp must agree on this or the
  // roster would not be a function of identity, which is the property every
  // consumer of identityFp relies on.
  const contentFp = rowId({
    identityFp,
    tier: candidate.tier,
    status,
    evidenceUnit: 'micros',
    evidence: frozenEvidence.map((e) => ({ k: e.k, vMicros: e.vMicros })),
  });

  // The address fields are carried alongside the fingerprint rather than
  // discarded once it is computed. `identityFp` is a digest and cannot be read
  // backwards, so a refusal record built from it alone would tell an operator
  // that two claims collided without telling them WHICH claims -- the one
  // question a diagnostic exists to answer.
  return {
    identityFp,
    contentFp,
    detectorId: candidate.detectorId,
    entity: candidate.entity,
    platform: candidate.platform,
    metric: candidate.metric,
    window: Object.freeze({ start: window.start, end: window.end }),
    direction: candidate.direction,
    qualifier,
    tier: candidate.tier,
    status,
    evidence: frozenEvidence,
    tierMicros,
    recency,
    magnitude,
    preScore,
  };
}

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

function readEvalInput(evalInput) {
  if (!isPlainObject(evalInput)) {
    throw new FindingsError(FINDINGS_ERROR_CODES.EVAL_INPUT, 'evalInput must be a plain object');
  }
  const { datasetNow } = evalInput;
  if (datasetNow !== null && !isDayKey(datasetNow)) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.EVAL_INPUT,
      "evalInput.datasetNow must be a 'YYYY-MM-DD' day key or null"
    );
  }
  return { datasetNow };
}

function readParams(params) {
  // Ranking constants are BUILD-TIME constants under R12: EvaluationInput
  // carries params, but two devices running one build must agree on the scoring
  // function, and a tunable that reached only one of them would present as a
  // derived-root difference -- an R16 integrity incident, not a config drift
  // notice. So params is validated for shape and nothing is read from it; the
  // argument exists so the module signatures line up and so a future cap has a
  // place to arrive.
  if (params === undefined || params === null) return Object.freeze({});
  if (!isPlainObject(params)) {
    throw new FindingsError(FINDINGS_ERROR_CODES.PARAMS, 'params must be a plain object');
  }
  return Object.freeze({});
}

/**
 * Ordering key: a single string whose ASCENDING bytewise order reproduces the
 * roster's order exactly (rank score DESCENDING, then identityFp ascending).
 *
 * Consumers store findings in whatever medium they like and re-derive the
 * published order by ordering on this one column, without re-implementing the
 * two-key comparator and without ever parsing a score back out of a string.
 * The score is complemented against a fixed 20-digit ceiling to turn descending
 * into ascending, and zero-padded to that fixed width so shorter numbers do not
 * sort before longer ones the way they would with variable-width decimals.
 */
function buildOrderKey(rankScore, identityFp) {
  if (rankScore < 0n || rankScore > ORDER_KEY_MAX) {
    throw new FindingsError(
      FINDINGS_ERROR_CODES.SCORE_RANGE,
      'rank score does not fit the ordering key width'
    );
  }
  const complement = (ORDER_KEY_MAX - rankScore).toString().padStart(ORDER_KEY_DIGITS, '0');
  return `${complement}:${identityFp}`;
}

/**
 * One claim inside a refusal record: the full address, the disputed content,
 * and the content fingerprint that made it disputed.
 *
 * The address is spelled out field by field rather than reported as the
 * identityFp alone, because the whole point of the record is to be actionable:
 * a reader has to be able to name the detector, the entity, and the window that
 * need fixing without re-deriving them from a digest that cannot be inverted.
 */
function refusedClaim(item) {
  return Object.freeze({
    contentFp: item.contentFp,
    detectorId: item.detectorId,
    entity: item.entity,
    platform: item.platform,
    metric: item.metric,
    window: item.window,
    direction: item.direction,
    qualifier: item.qualifier,
    tier: item.tier,
    status: item.status,
    evidence: item.evidence,
  });
}

/**
 * Build the published roster and its derived root.
 *
 * PIPELINE
 *   1. validate + prepare    -- per-candidate work only
 *   2. fold by identityFp    -- equal identity with equal content folds;
 *                               equal identity with different content is
 *                               REFUSED: the whole group leaves the roster and
 *                               is reported in `refusals`
 *   3. diversity             -- per-entity decay, k by descending pre-score
 *   4. two-tier offset       -- net-negative compressed below every positive
 *   5. order + root          -- rank desc, identityFp asc; Merkle set root over
 *                               the canonical finding records
 *
 * Every stage is a function of the candidate SET, never of the candidate array
 * order: the fold is keyed by content, k is assigned by an explicit total
 * comparator, and the output is explicitly ordered before it is returned.
 *
 * FAILURE IS A STATE, AT DETECTOR GRANULARITY (R22)
 * -------------------------------------------------
 * An identity conflict means two candidates claimed one address and disagreed
 * about what happened there. Picking a winner is still forbidden -- whichever
 * rule we chose, the roster would silently depend on it and the disagreement
 * would vanish -- but the previous answer, a throw, was worse than the problem.
 * `evaluate()` catches it as `failed/findings_error`, which publishes NO roster
 * and NO derived roots, so one defective detector on one series took down every
 * finding on every entity, permanently: the rows that produced the conflict do
 * not leave the store, so every later evaluation refused too. The real capture
 * history in backtest/ shows exactly that -- one two-rung milestone step killed
 * 73 of 136 sessions and the product surface went blank for six months.
 *
 * So the conflict is now scoped to what it actually implicates. The colliding
 * group is excluded ENTIRELY (all of it, not "all but one" -- excluding some
 * would be picking a winner by another name) and returned in `refusals`, and
 * every other finding publishes normally. `findings_root` covers the ROSTER, so
 * an excluded group is absent from it rather than misrepresented in it;
 * `refusals` is diagnostic output beside the root, not a member of it. Two
 * devices with equal upstream state compute equal refusals and equal roots, so
 * this stays convergent -- the conflict is visible on both, and neither goes
 * dark.
 *
 * @param {unknown[]} candidates detector output (order irrelevant)
 * @param {{datasetNow: string|null}} evalInput the evaluation input (R12)
 * @param {object} [params]
 * @returns {{roster: object[], findingsRoot: {root: string, count: number},
 *   refusals: object[], records: object[], identityTuples: object[]}}
 * @throws {FindingsError} on a caller/integration fault
 */
function buildRoster(candidates, evalInput, params) {
  if (!Array.isArray(candidates)) {
    throw new FindingsError(FINDINGS_ERROR_CODES.CANDIDATES, 'candidates must be an array');
  }
  const { datasetNow } = readEvalInput(evalInput);
  readParams(params);

  // ---- 1 + 2: prepare and fold ------------------------------------------
  // Two levels, because the two collapses are different questions. The inner
  // map folds RESTATEMENTS -- identical content under one identity, which is
  // harmless and folds exactly as a repeated row id folds in admission. The
  // outer map's SIZE then answers the second question without a second pass:
  // one content under an identity publishes, more than one refuses.
  /** @type {Map<string, Map<string, object>>} identityFp -> contentFp -> item */
  const byIdentity = new Map();
  for (let i = 0; i < candidates.length; i += 1) {
    const item = prepareCandidate(candidates[i], i, datasetNow);
    let byContent = byIdentity.get(item.identityFp);
    if (byContent === undefined) {
      byContent = new Map();
      byIdentity.set(item.identityFp, byContent);
    }
    if (!byContent.has(item.contentFp)) byContent.set(item.contentFp, item);
  }

  /** @type {object[]} */
  const prepared = [];
  /** @type {object[]} */
  const conflicted = [];
  for (const byContent of byIdentity.values()) {
    if (byContent.size === 1) {
      for (const item of byContent.values()) prepared.push(item);
    } else {
      conflicted.push([...byContent.values()]);
    }
  }

  // Refusals are ordered by identityFp and their claims by contentFp, both
  // bytewise: the diagnostic has to be a function of the candidate set like
  // everything else here, or two devices reporting the same conflict would
  // report it in different orders and a byte comparison of the two would show a
  // difference that is not one.
  const refusals = conflicted
    .map((claims) => {
      const ordered = claims.slice().sort((a, b) => cmpBytewise(a.contentFp, b.contentFp));
      // One `detectorId` on the record, and a group can in principle span two
      // detectors, so the bytewise-least is taken -- a stated rule rather than
      // "whichever arrived first". Nothing is lost: every claim below carries
      // its own detectorId.
      let detectorId = ordered[0].detectorId;
      for (let i = 1; i < ordered.length; i += 1) {
        if (cmpBytewise(ordered[i].detectorId, detectorId) < 0) detectorId = ordered[i].detectorId;
      }
      return Object.freeze({
        identityFp: ordered[0].identityFp,
        detectorId,
        reason: REFUSAL_KINDS.IDENTITY_CONFLICT,
        candidates: Object.freeze(ordered.map(refusedClaim)),
      });
    })
    .sort((a, b) => cmpBytewise(a.identityFp, b.identityFp));

  // ---- 3: diversity ------------------------------------------------------
  // One entity that moved on nine metrics should not own the whole surface. The
  // decay is applied per ENTITY (not per detector and not per metric) because
  // the crowding a reader experiences is crowding by subject.
  /** @type {Map<string, object[]>} */
  const byEntity = new Map();
  for (const item of prepared) {
    const bucket = byEntity.get(item.entity);
    if (bucket === undefined) byEntity.set(item.entity, [item]);
    else bucket.push(item);
  }

  for (const bucket of byEntity.values()) {
    // k is assigned by descending pre-diversity score, ties by identityFp. The
    // comparator is total, so k is a function of the bucket's contents alone.
    bucket.sort((a, b) => {
      if (a.preScore !== b.preScore) return a.preScore > b.preScore ? -1 : 1;
      return cmpBytewise(a.identityFp, b.identityFp);
    });
    for (let k = 0; k < bucket.length; k += 1) {
      const item = bucket[k];
      const { num, den } = diversityMultiplier(k);
      item.diversityK = k;
      item.diversityNum = num;
      item.diversityDen = den;
      item.diversified = floorDiv(item.preScore * num, den);
    }
  }

  // ---- 4: two-tier offset ------------------------------------------------
  for (const item of prepared) {
    item.rankScore =
      item.status === 'suppressed'
        ? floorDiv(item.diversified, NEGATIVE_COMPRESSION_DEN)
        : POSITIVE_BAND_OFFSET_MICROS + item.diversified;
  }

  // ---- 5: order and root -------------------------------------------------
  const ordered = prepared.slice().sort((a, b) => {
    if (a.rankScore !== b.rankScore) return a.rankScore > b.rankScore ? -1 : 1;
    return cmpBytewise(a.identityFp, b.identityFp);
  });

  const roster = new Array(ordered.length);
  const leaves = new Array(ordered.length);
  // Published beside the roster, index-aligned with it: the FULL R14 record a
  // leaf was taken over, and the address the identity digest was taken over.
  // Both are outputs only -- nothing here is hashed, and the roster, the leaves
  // and every root are computed exactly as they were before these two arrays
  // existed.
  const records = new Array(ordered.length);
  const identityTuples = new Array(ordered.length);
  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i];
    const rankScoreMicros = item.rankScore.toString();
    const orderKey = buildOrderKey(item.rankScore, item.identityFp);

    // R14: the record carries identity, tier, the quantized evidence vector
    // WITH its unit, the rank inputs, the status, the ordering key, and the
    // schema version. Rank inputs are published rather than just the total so a
    // divergence between two devices localises to a term instead of stopping at
    // "the scores differ".
    const record = {
      schemaVersion: FINDINGS_SCHEMA_VERSION,
      identityFp: item.identityFp,
      tier: item.tier,
      status: item.status,
      evidenceUnit: 'micros',
      evidence: item.evidence.map((e) => ({ k: e.k, vMicros: e.vMicros })),
      rankInputs: {
        tierMicros: item.tierMicros.toString(),
        recencyMicros: item.recency.toString(),
        magnitudeMicros: item.magnitude.toString(),
        preScoreMicros: item.preScore.toString(),
        diversityK: item.diversityK,
        diversityNum: item.diversityNum.toString(),
        diversityDen: item.diversityDen.toString(),
        diversifiedMicros: item.diversified.toString(),
      },
      rankScoreMicros,
      orderKey,
    };

    leaves[i] = rowId(record);

    // The SAME object that was hashed is published, not a copy of it. A second
    // construction of the record would be a second definition of what the leaf
    // covers, and the two would drift on the first schema change -- a consumer
    // persisting the published record would then be persisting something the
    // root does not attest. Freezing happens AFTER the digest is taken, so the
    // hashed input is untouched by the exposure.
    Object.freeze(record.rankInputs);
    for (let e = 0; e < record.evidence.length; e += 1) Object.freeze(record.evidence[e]);
    Object.freeze(record.evidence);
    records[i] = Object.freeze(record);

    // The address fields identityFingerprint hashes, carried forward rather
    // than re-derived: identityFp is a digest and cannot be read backwards, so
    // without this a consumer holding a roster can name WHICH findings it has
    // only by keeping its own side table. `item.window` is already the frozen
    // {start, end} the fingerprint was taken over.
    identityTuples[i] = Object.freeze({
      identityFp: item.identityFp,
      detectorId: item.detectorId,
      entity: item.entity,
      platform: item.platform,
      metric: item.metric,
      window: item.window,
      direction: item.direction,
      qualifier: item.qualifier,
    });

    roster[i] = Object.freeze({
      identityFp: item.identityFp,
      tier: item.tier,
      evidence: item.evidence,
      rankScoreMicros,
      orderKey,
    });
  }

  // Leaves are ordered here rather than in roster order: merkleSetRoot takes a
  // SET and rejects anything that is not strictly ascending. Two identical
  // leaves are impossible because identityFp is inside the record and the fold
  // above made it unique, so a duplicate reaching the root would be a real
  // defect and is left to surface as the Merkle order rejection.
  const sortedLeaves = leaves.slice().sort(cmpBytewise);

  return Object.freeze({
    roster: Object.freeze(roster),
    findingsRoot: merkleSetRoot(sortedLeaves, FINDINGS_TAG),
    refusals: Object.freeze(refusals),
    records: Object.freeze(records),
    identityTuples: Object.freeze(identityTuples),
  });
}

module.exports = {
  FINDINGS_SCHEMA_VERSION,
  FINDINGS_TAG,
  TIERS,
  DIRECTIONS,
  TIER_WEIGHTS_MICROS,
  RECENCY_WINDOW_DAYS,
  RECENCY_FULL_MICROS,
  MAGNITUDE_BUCKET_MICROS,
  MAGNITUDE_BUCKET_CAP,
  DIVERSITY_DECAY,
  DIVERSITY_FLOOR,
  DIVERSITY_K_CAP,
  POSITIVE_BAND_OFFSET_MICROS,
  NEGATIVE_COMPRESSION_DEN,
  FindingsError,
  FINDINGS_ERROR_CODES,
  REFUSAL_KINDS,
  identityFingerprint,
  magnitudeBucket,
  recencyMicros,
  diversityMultiplier,
  buildRoster,
};
