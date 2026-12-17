'use strict';

// ---------------------------------------------------------------------------
// THE ONE CLIENT READING OF `public.sync_identity_status`'s VOCABULARY.
//
// GW-2. This table used to live, module-private, inside electron/team/
// controller.js — the RETIRED mesh path. The v2 sync engine needs the identical
// reading (electron/v2/sync/sync-driver.js), and W1/FU-SY-2's
// no-fabricated-revocation law is a statement about the WHOLE state domain, so a
// second copy of it is a second definition of "removed from the team". The
// deletion this verdict authorizes is not reversible from inside the app: it
// tells a user they were ejected from an organization.
//
// So the table moved HERE, unchanged in every entry, and both callers read it.
// Nothing else about the controller changed: it imports the same object and the
// same guard function it used to declare.
//
// PLACEMENT. This module sits beside `relay-config.js` — already the shared
// cloud-contract authority that `electron/v2/sync/live-callers.js` requires —
// deliberately OUTSIDE the four trees FU-SY-6 censuses (`electron/v2/sync/`,
// `electron/identity/`, `electron/cloud/`, `electron/v2/team/`). A pure frozen
// table has no kill switch to respect, and putting it inside a gated tree would
// mean the retired controller could only reach it through a lazy require.
//
// ---------------------------------------------------------------------------
// THE VOCABULARY (supabase/platform-migrations/0007, §4)
// ---------------------------------------------------------------------------
//
// `public.sync_identity_status` answers with EXACTLY ONE of eight states. This
// table is the client's whole reading of that vocabulary, and it exists as a
// table rather than as a chain of `if`s because W1's no-fabricated-revocation
// law is a statement about the WHOLE domain, not about the two states that
// happen to be spelled out in a condition:
//
//   identity_unresolved   the caller has not said WHICH identity it is asking
//                         about (both arguments null). Absence, not evidence.
//   not_member            no membership row. Deliberately also the answer for a
//                         non-existent org — the function never says
//                         org_not_found — so it is ABSENCE of a resolvable
//                         identity, never proof this device was removed.
//   membership_revoked    explicit revocation evidence (revoked_at set, or
//                         status='suspended').                         → REVOKED
//   membership_inactive   a membership that exists and is not revoked but is not
//                         yet active (e.g. invited/pending). Not a removal.
//   seat_missing          no live licence seat. A licensing state, not a removal.
//   device_not_enrolled   no devices row for this install id.
//   device_revoked        explicit device revocation evidence.         → REVOKED
//   active                fully resolved; also carries device_id and
//                         evidence_writer.
//
// ONLY `membership_revoked` and `device_revoked` may become E_TEAM_REVOKED (mesh
// path) or E_SYNC_IDENTITY_REVOKED (v2 path). Every other state — including any
// NINTH state a future server migration invents, and any garbage a broken or
// hostile response contains — resolves to 'identity-unresolved' through the
// lookup guard below, which is the fail-closed direction: the user is asked to
// reconnect rather than told they were removed from a team they may still belong
// to.
// ---------------------------------------------------------------------------

/** The three verdicts, named once so no caller spells one wrong. */
const IDENTITY_VERDICT = Object.freeze({
  MEMBER: 'member',
  REVOKED: 'revoked',
  UNRESOLVED: 'identity-unresolved',
});

const IDENTITY_STATE_VERDICTS = Object.freeze({
  identity_unresolved: 'identity-unresolved',
  not_member: 'identity-unresolved',
  membership_revoked: 'revoked',
  membership_inactive: 'identity-unresolved',
  seat_missing: 'identity-unresolved',
  device_not_enrolled: 'identity-unresolved',
  device_revoked: 'revoked',
  active: 'member',
});

// Own-property lookup ONLY. A plain object inherits `constructor`, `toString`,
// `valueOf` … from Object.prototype, so a bare `IDENTITY_STATE_VERDICTS[state]`
// would return a truthy FUNCTION for a response whose `state` is "toString" and
// the caller would then compare it against 'revoked' — accidentally safe today
// and one refactor away from not being. Unknown ⇒ 'identity-unresolved', stated
// once, here.
function identityStateVerdict(state) {
  if (typeof state !== 'string') return IDENTITY_VERDICT.UNRESOLVED;
  if (!Object.prototype.hasOwnProperty.call(IDENTITY_STATE_VERDICTS, state)) return IDENTITY_VERDICT.UNRESOLVED;
  return IDENTITY_STATE_VERDICTS[state];
}

/**
 * The `state` string out of one `sync_identity_status` response body, or null.
 *
 * PostgREST returns a scalar-returning RPC's jsonb as the whole body, but a
 * caller that went through supabase-js, a proxy, or a `Prefer` header can see
 * the same value wrapped in a one-element array. Both shapes are read the same
 * way; anything else is null, which `identityStateVerdict` reads as unresolved.
 *
 * @param {*} payload the parsed response body
 * @returns {string|null}
 */
function identityStateOf(payload) {
  const body = Array.isArray(payload) ? payload[0] : payload;
  if (body === null || typeof body !== 'object') return null;
  const state = body.state;
  return (typeof state === 'string' && state !== '') ? state : null;
}

module.exports = {
  IDENTITY_VERDICT,
  IDENTITY_STATE_VERDICTS,
  identityStateVerdict,
  identityStateOf,
};
