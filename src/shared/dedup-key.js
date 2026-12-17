'use strict';

// ---------------------------------------------------------------------------
// dedup_key derivation — ALIGN-1 Option A, RULED-CONFIRMED.
//
// Unit 2.10 (sync envelope). This module is the seam migration 042's header
// says does not exist yet:
//
//   "`dedup_key` is a STORED, OPAQUE TEXT column. This schema does NOT compute
//    it ... The write path RECEIVES it as an input, computed upstream by a
//    future seam-isolated derivation that DOES NOT EXIST YET."
//
// It exists now because the owner ruled ALIGN-1 Option A with Riders 1-4
// (`docs/alpha/verification/INTERNAL-ALPHA-COMPLETION-LEDGER.md`, section
// "ALIGN-1 materialization (2026-08-03)"). Option A's definition, quoted
// verbatim by that ledger entry from the dossier's own §4 heading:
//
//   dedup_key = 'obs1:' + sha256([subject_kind, subject_ref, metric,
//                                 period_kind, period_bucket,
//                                 collector_id].join(F-SEP))
//
// org-free locally, `(org_id, dedup_key)` in cloud.
//
// RIDER 3 — THE SEPARATOR IS PINNED HERE, BEFORE ANY ROW IS MINTED.
// Rider 3, quoted by the same ledger entry: "Pin it explicitly — NUL is the
// collision-proof choice and is what the file's bytes say; a space is what
// every reader sees — and require §8.1 to state it in visible characters."
// The pin taken here is therefore U+0000, on the two grounds the rider itself
// names: it is the byte COLLECTOR-CONTRACT-v1.md §8.1 actually stores between
// the quotes of `.join('…')` (dossier §2.1: the only NUL byte in the whole
// alpha corpus, present in the committed blob), and it is the one byte that
// cannot occur inside any of the six field values. The rider's second half —
// "state it in visible characters" — is honoured by writing the separator as
// the escape `'\u0000'` below and NEVER as a raw control character. A test
// asserts this file's bytes contain no literal NUL, because the dossier
// records three separate writing passes that silently re-introduced one.
//
// Rider 3's timing clause is why this module lands with the migration and not
// after it: pinning after 042 costs "the reviewed rebucket of every live
// `obs1:` row, because §8.1 forbids re-deriving historical keys".
//
// RIDER 4 — `period_bucket` DERIVES FROM `captured_at`, NOT THE DESCRIBED
// PERIOD. `derivePeriodBucket` below takes an instant and nothing else. It is
// the only bucket derivation this module offers, so a caller cannot reach an
// Option-A key through the v1.3 "period the value describes" reading without
// hand-building the component itself. Rider 4's consequence is stated, not
// hidden: a backfill or late import of yesterday's figure buckets to TODAY.
//
// RIDER 1 / REGISTER M2 — `source_row_ref` IS NOT HERE AND MUST NOT BE.
// Rider 1 demotes the locator out of identity (Option A's six inputs are the
// whole key). Register M2 — how a non-import `source_row_ref` is derived — is
// EXPLICITLY UNRULED ("What this ruling does NOT resolve"). This module
// therefore neither consumes nor derives `source_row_ref`, and its strict
// allowlist REJECTS it as an input: accepting it would silently pick a branch
// of an open register. A test strips this file's comments and asserts the
// identifier appears nowhere in what is left.
//
// WHAT THIS MODULE DELIBERATELY DOES NOT DO
//   * It does not rank, compare, supersede, or write anything. It has no
//     clock, no I/O and no storage.
//   * It does not decide the §8.2 equal-quality tie-break (open per the same
//     ledger entry).
//   * It does not encode an `obs2:` recipe. Option A adopts §8.1's `obs1:`
//     recipe as written; a seventh input would be Option C, which was not
//     ruled.
//   * It invents NO encoding for an absent identity component. A component
//     that is missing, empty, or not a string FAILS CLOSED (see below) rather
//     than being defaulted to `''`, `'null'`, or omitted — each of those is an
//     unruled encoding decision, and one of them silently collapses two
//     distinct evidence cells into one.
// ---------------------------------------------------------------------------

const crypto = require('crypto');

const { isTimezoneAnchoredInstant } = require('./observation-quality');

// The pinned §8.1 join separator (Rider 3). Written as an escape on purpose —
// see the header. `String.fromCharCode(0)` would defeat the byte scan test.
const F_SEP = '\u0000';

// The visible-characters rendering Rider 3 asks §8.1 to adopt. Exported so a
// document fix, a log line, or a review can name the byte without embedding it.
const F_SEP_VISIBLE = '\\u0000';

// §8.1 versions the recipe by prefix, and historical keys are never re-derived
// ("an `obs2:` coexists"). Option A is the `obs1:` recipe.
const DEDUP_KEY_PREFIX = 'obs1:';

// Option A's six inputs, IN THE ORDER THE FORMULA STATES THEM. The order is
// part of the digest: any permutation is a different recipe. Frozen so a
// caller cannot mutate the array and change every key the process mints.
const DEDUP_KEY_FIELDS = Object.freeze([
  'subject_kind',
  'subject_ref',
  'metric',
  'period_kind',
  'period_bucket',
  'collector_id',
]);

// Any `obs<n>:` prefix followed by a lowercase sha256 hex digest. Deliberately
// not `obs1:`-only: §8.1 states an `obs2:` coexists, so a shape check that
// forbade it would contradict the contract.
const DEDUP_KEY_SHAPE = /^obs[1-9][0-9]*:[0-9a-f]{64}$/;

// A capture-day bucket: the UTC calendar date of `captured_at` (Rider 4).
const UTC_DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

class DedupKeyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DedupKeyError';
    this.code = code;
  }
}

/**
 * Derive `period_bucket` from a capture instant — contract §7.1's rule,
 * adopted by Option A and made explicit by Rider 4: the bucket is "computed by
 * the sink from `captured_at`", NOT from the period the value describes.
 *
 * Takes an instant and nothing else, so the described-period reading is not
 * reachable through this function.
 *
 * @param {string} capturedAt timezone-anchored ISO instant
 * @returns {string} `YYYY-MM-DD`, the UTC calendar day of the capture
 */
function derivePeriodBucket(capturedAt) {
  // The shape authority is the §2.7 kernel's validator. There is deliberately
  // no second instant parser in this file.
  if (!isTimezoneAnchoredInstant(capturedAt)) {
    throw new DedupKeyError(
      'E_DEDUP_CAPTURED_AT_INVALID',
      'period_bucket derives from captured_at (Rider 4) and captured_at must be a timezone-anchored instant',
    );
  }
  // `captured_at` proved a timezone anchor, so this parse is host-independent
  // and the UTC day it names is the same on every machine.
  const utcDay = new Date(capturedAt).toISOString().slice(0, 10);
  /* istanbul ignore next — unreachable while the validator holds; kept as a
     fail-closed backstop rather than a claim that it cannot happen. */
  if (!UTC_DAY_SHAPE.test(utcDay)) {
    throw new DedupKeyError(
      'E_DEDUP_BUCKET_UNDERIVABLE',
      'captured_at parsed to no UTC calendar day',
    );
  }
  return utcDay;
}

function assertComponent(name, value) {
  if (typeof value !== 'string') {
    throw new DedupKeyError(
      'E_DEDUP_COMPONENT_MISSING',
      `dedup_key component ${name} must be a string; no encoding for an absent component is ruled`,
    );
  }
  if (value.length === 0) {
    throw new DedupKeyError(
      'E_DEDUP_COMPONENT_MISSING',
      `dedup_key component ${name} is empty; no encoding for an absent component is ruled`,
    );
  }
  // The collision-proofness Rider 3 buys is only real if the byte cannot occur
  // inside a value. Refusing is the enforcement; escaping would be a second,
  // unruled recipe.
  if (value.includes(F_SEP)) {
    throw new DedupKeyError(
      'E_DEDUP_SEPARATOR_IN_COMPONENT',
      `dedup_key component ${name} contains the pinned F-SEP byte (${F_SEP_VISIBLE})`,
    );
  }
}

/**
 * ALIGN-1 Option A's `dedup_key`, exactly as the ruling states it.
 *
 * Strict allowlist: an unknown key REJECTS the whole call (the same shape
 * contract §7.1 uses for drafts). `source_row_ref` is the key this matters
 * for — Rider 1 demotes it out of identity and register M2 leaves its
 * derivation unruled, so accepting it here would settle an open register by
 * accident.
 *
 * @param {Record<string, string>} components the six Option A inputs
 * @returns {string} `obs1:<sha256 hex>`
 */
function deriveDedupKey(components) {
  if (components === null || typeof components !== 'object' || Array.isArray(components)) {
    throw new DedupKeyError('E_DEDUP_COMPONENTS_INVALID', 'dedup_key components must be an object');
  }

  for (const key of Object.keys(components)) {
    if (!DEDUP_KEY_FIELDS.includes(key)) {
      throw new DedupKeyError(
        'E_DEDUP_UNKNOWN_COMPONENT',
        `unknown dedup_key component ${key}: Option A's inputs are exactly [${DEDUP_KEY_FIELDS.join(', ')}]`,
      );
    }
  }

  const ordered = DEDUP_KEY_FIELDS.map((name) => {
    const value = components[name];
    assertComponent(name, value);
    return value;
  });

  const digest = crypto.createHash('sha256').update(ordered.join(F_SEP), 'utf8').digest('hex');
  return DEDUP_KEY_PREFIX + digest;
}

/**
 * Does this string have the shape of a versioned dedup key? Shape only — it
 * proves nothing about which recipe minted it.
 */
function isDedupKey(value) {
  return typeof value === 'string' && DEDUP_KEY_SHAPE.test(value);
}

module.exports = {
  F_SEP,
  F_SEP_VISIBLE,
  DEDUP_KEY_PREFIX,
  DEDUP_KEY_FIELDS,
  DEDUP_KEY_SHAPE,
  DedupKeyError,
  derivePeriodBucket,
  deriveDedupKey,
  isDedupKey,
};
