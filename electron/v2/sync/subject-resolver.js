'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (B) — THE REAL `resolveSubject`.
//
// `pull-transport.js` takes device-local subject identity from an INJECTED
// `resolveSubject(row)` seam and invents nothing when the seam answers nothing.
// This module is that seam's production implementation. It is READ-ONLY: it
// SELECTs from the local v2 database and writes nothing, anywhere.
//
// CONTRACT (pull-transport.js `_snapshotResolved`):
//   resolveSubject(row) → { subjectType?, subjectId, platformKey } | null
// where `row` is EITHER the transport's camelCase snapshot (`subjectRef` — the
// production path) OR the snake_case cloud row (`subject_ref`). See OS-P5-F1 at
// the read below for why both spellings are accepted here and nowhere else.
// A `null` answer is not a failure of this module — it is the answer that makes
// the transport quarantine the row with `E_PULL_SUBJECT_UNRESOLVED`, which is
// an enumerable, explained refusal an operator can act on. Quarantine is the
// CORRECT outcome for everything this module cannot resolve with proof.
//
// ---------------------------------------------------------------------------
// WHY A RESOLVER IS NEEDED AT ALL
// ---------------------------------------------------------------------------
//
// The cloud row shape (0004 `public.observations`) deliberately DOES NOT carry
// `subject_id` or `platform_key`: 0005's column mapping drops them on the way
// up ("DROPPED, not smuggled into an unrelated column"). They are device-local
// by nature —
//
//   subject_id   the local `accounts.id` this observation is about;
//   platform_key the local config-SLOT label ('instagram_2'), which encodes
//                which of a device's several slots for one platform holds this
//                account. Two devices can name the same real account
//                `instagram_2` and `instagram_5`.
//
// — while the local `observations` table requires both NOT NULL (042). What
// DOES cross is `subject_ref`, the normalized identity `src/shared/
// identity-census.js` derives. So the inverse this module performs is:
//
//   {subject_kind, subject_ref}  ->  {subject_id, platform_key} on THIS device
//
// ---------------------------------------------------------------------------
// THE FORWARD DERIVATION, INVERTED BY RE-DERIVATION (never by re-parsing)
// ---------------------------------------------------------------------------
//
// `identity-census.js#deriveIdentity(accountId, accountName, platformKey,
// platformConfig)` mints, for one (account, platform slot) pair:
//
//   resolved   -> subject_ref = `acct:${base_platform}:${external_key}`
//   unresolved -> subject_ref = `local:${accountId}`, sync_eligibility local_only
//
// This module inverts the FIRST form by running that very function over every
// local `account_platforms` row and indexing the answers by `subject_ref`. It
// does NOT re-parse `acct:<platform>:<external_key>` back into a handle and go
// looking for it: a second copy of the normalization rules (case folding, the
// `@` strip, the URL patterns, the per-platform authorized-field table) would
// be a second opinion about identity, and the two would drift. Running the one
// real derivation is the only way the inverse is provably the inverse.
//
// The `account_platforms` columns feed `deriveIdentity`'s `platformConfig`
// under the names `write-models/accounts.js#mirrorAccountsData` wrote them
// from: `external_id -> externalId`, `username -> username`, `profile_url ->
// profileUrl`, `page_id -> pageId`.
//
// ---------------------------------------------------------------------------
// 'local:' REFS FROM ANOTHER DEVICE ARE UNRESOLVABLE BY CONSTRUCTION — AND
// QUARANTINING THEM IS CORRECT
// ---------------------------------------------------------------------------
//
// The fail-closed branch of `deriveIdentity` (the 8-of-16 rows tonight's
// convergence dry-run found: platforms with no external-key rule, and slots
// with no authorized identity field) mints `local:<local_account_id>` — the
// raw `accounts.json` UUID, minted on the device that created the account.
// It is NOT content-derived and NOT reproducible anywhere else.
//
// Therefore:
//   * A `local:` ref this device ALSO derives can be matched — it is in the
//     index like any other, because the index is built from this device's own
//     accounts. A device resolving its OWN local ref is resolving a fact.
//   * A `local:` ref minted on ANOTHER device names an account id this device
//     has never seen. There is no evidence anywhere on this machine that maps
//     it to a local account, so ANY answer would be a guess. Returning null —
//     and letting the transport quarantine it — is the CORRECT behavior, not a
//     gap. The row is preserved with its payload and a typed reason; an owner
//     can adjudicate it. A guess would silently attach another device's
//     unresolved account's metrics to a local account, which is the over-merge
//     the whole identity design exists to prevent.
//   * In practice such a row should never arrive: `local:` refs carry
//     `sync_eligibility = 'local_only'`, the cloud's own CHECK forbids storing
//     a local_only row, and `pull-transport.js#buildLocalDraft` refuses one
//     BEFORE this seam is consulted. A `local:` ref reaching here means the
//     eligibility marking was lost somewhere — which is exactly when guessing
//     would be most damaging.
//
// ---------------------------------------------------------------------------
// AMBIGUITY IS A REFUSAL, NEVER A VOTE
// ---------------------------------------------------------------------------
//
// `identity-census.js` states the governing asymmetry: an UNDER-merge is always
// acceptable, an OVER-merge never is. So:
//   * a ref matching TWO local accounts (the census's own `duplicateClusters`
//     case, which is real) → null;
//   * a ref matching ONE account through TWO platform slots → null, because
//     `platform_key` is required and choosing a slot would be an invention.
// Both are recorded as `E_PULL_SUBJECT_UNRESOLVED` and are owner-adjudicable.
//
// THE SAME ASYMMETRY GOVERNS THE TWO KEY SPELLINGS (F3). This seam accepts the
// subject ref under either `subjectRef` (the pull transport's row snapshot) or
// `subject_ref` (the raw cloud row). A row carrying BOTH with DIFFERENT
// non-empty values is naming two different subjects at once, and there is no
// honest tie-break — so it is refused, exactly as an ambiguous index match is.
// The precedence, in full:
//
//   both present, EQUAL      -> resolve (the aliases agree)
//   exactly one present      -> resolve (the ordinary case for both callers)
//   both present, DIFFERENT  -> null   (fail-closed; the transport quarantines)
//   neither present          -> null
//
// `subjectType` IS DELIBERATELY NOT SYNTHESIZED. The local `subject_type`
// column has no enforced domain (042 carries no CHECK on it, deliberately), and
// the cloud's `subject_kind` is the same concept under 0004's name — so the
// honest answer is the one the row already carries, and the transport uses it
// whenever this module leaves `subjectType` undefined.
//
// SNAPSHOT LIFETIME. The index is built once, lazily, per resolver instance,
// which is one sync cycle. A page of rows is therefore resolved against ONE
// consistent view of the device's accounts rather than a view that can change
// between two rows of the same atomically-applied batch.
// ---------------------------------------------------------------------------

const { deriveIdentity } = require('../../../src/shared/identity-census');

const CODES = Object.freeze({
  DB_UNAVAILABLE: 'E_SUBJECT_DB_UNAVAILABLE',
});

class SubjectResolverError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SubjectResolverError';
    this.code = code;
  }
}

function _nonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

function _text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function _requireDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new SubjectResolverError(CODES.DB_UNAVAILABLE, 'a SQLite database handle is required');
  }
}

/**
 * Read every local (account, platform slot) pair and derive its subject_ref
 * with the ONE real derivation. Read-only.
 *
 * Slots are read whether or not they are `enabled`: a disabled slot still
 * IDENTIFIES its account, and refusing to resolve a row because the owner
 * toggled collection off would quarantine correct data.
 */
function buildSubjectIndex(db) {
  _requireDb(db);
  const index = new Map();
  const rows = db.prepare(
    'SELECT account_id, platform_key, username, page_id, external_id, profile_url ' +
    'FROM account_platforms ORDER BY account_id, platform_key',
  ).all();

  for (const row of rows) {
    const accountId = _text(row && row.account_id);
    const platformKey = _text(row && row.platform_key);
    if (!accountId || !platformKey) continue;

    const identity = deriveIdentity(accountId, null, platformKey, {
      externalId: _text(row.external_id),
      username: _text(row.username),
      profileUrl: _text(row.profile_url),
      pageId: _text(row.page_id),
    });
    const subjectRef = identity && _text(identity.subject_ref);
    if (!subjectRef) continue;

    const bucket = index.get(subjectRef);
    if (bucket) bucket.push({ accountId, platformKey });
    else index.set(subjectRef, [{ accountId, platformKey }]);
  }

  return index;
}

/**
 * Decide ONE ref against the index. Exported for tests and for anything that
 * wants the decision without a database handle.
 *
 * @returns {{subjectId:string, platformKey:string}|null}
 */
function resolveFromIndex(index, subjectRef) {
  if (!(index instanceof Map) || !_nonEmptyString(subjectRef)) return null;
  const matches = index.get(subjectRef);
  if (!Array.isArray(matches) || matches.length === 0) return null;
  if (matches.length === 1) return { subjectId: matches[0].accountId, platformKey: matches[0].platformKey };

  // More than one slot answers to this identity. Two DIFFERENT accounts is the
  // over-merge case; two slots on ONE account still leaves `platform_key`
  // undetermined. Both refuse.
  return null;
}

/**
 * Build the production `resolveSubject` for one sync cycle.
 *
 * @param {object} options
 * @param {object} options.db  a SQLite handle (read-only use)
 * @returns {Function} resolveSubject(row) → {subjectId, platformKey} | null.
 *   `row` may be the pull transport's camelCase snapshot or a snake_case cloud
 *   row; both spellings of the subject ref are read (OS-P5-F1). When a row
 *   carries BOTH and they DISAGREE, the answer is null — see the alias
 *   precedence at the read below (F3).
 */
function makeSubjectResolver(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const db = source.db;
  _requireDb(db);

  let index = null;

  return function resolveSubject(row) {
    if (row === null || typeof row !== 'object') return null;

    // ---- BOTH KEY SPELLINGS, because this seam has TWO real callers with two
    // real shapes (OS-P5-F1).
    //
    // `pull-transport.js` calls the seam with its OWN frozen row SNAPSHOT,
    // whose keys are camelCase (`subjectRef`) — that is the PRODUCTION path
    // the composition root joins. The cloud row itself is snake_case
    // (`subject_ref`), which is what a caller holding an unsnapshotted row
    // hands over. Reading only one spelling made this resolver answer `null`
    // for every row of the production composition, quarantining
    // E_PULL_SUBJECT_UNRESOLVED on a device whose accounts resolve the
    // identity perfectly — invisible to both suites, because each exercised
    // its own side of the seam with its own shape.
    //
    // Accepting both HERE, rather than reshaping at the call site, is
    // deliberate: the boundary is this function's argument, so its tolerance
    // belongs to this function, and neither transport needs to know the other
    // module's key convention.
    //
    // SNAPSHOT-ONCE holds: each spelling is read EXACTLY ONCE, into its own
    // const, before either is used. A getter cannot answer one value to the
    // check and another to the lookup.
    const camel = _text(row.subjectRef);
    const snake = _text(row.subject_ref);

    // ---- CONTRADICTORY ALIASES ARE A REFUSAL, NEVER A PRECEDENCE (F3).
    //
    // Accepting two spellings of one field creates a case neither caller can
    // produce on purpose: a row carrying BOTH, with DIFFERENT non-empty values.
    // A `camel || snake` precedence answers it silently — it picks one identity
    // out of two and resolves the row's metrics onto that account, with no
    // record that the other was ever offered.
    //
    // There is no honest way to choose. The two values name DIFFERENT real-world
    // subjects, so picking either is a coin flip that lands, half the time, on
    // attaching one account's evidence to another — the over-merge
    // `identity-census.js` states as the one error that is never acceptable
    // ("an UNDER-merge is always acceptable, an OVER-merge never is"), and the
    // same asymmetry the ambiguity rules above already apply to a ref matching
    // two accounts.
    //
    // So the precedence is, exactly:
    //   both present and EQUAL      -> that value (the aliases agree; no conflict)
    //   exactly one present         -> that value (the ordinary case, both callers)
    //   both present and DIFFERENT  -> null, and the transport quarantines the
    //                                  row E_PULL_SUBJECT_UNRESOLVED with its
    //                                  payload, for an owner to adjudicate
    //   neither present             -> null
    if (camel && snake && camel !== snake) return null;

    const subjectRef = camel || snake;
    if (!subjectRef) return null;

    // Built on first use so a cycle that pulls nothing pays nothing, and so a
    // page is resolved against ONE view of the device's accounts.
    if (index === null) index = buildSubjectIndex(db);

    return resolveFromIndex(index, subjectRef);
  };
}

module.exports = {
  CODES,
  SubjectResolverError,
  buildSubjectIndex,
  resolveFromIndex,
  makeSubjectResolver,
};
