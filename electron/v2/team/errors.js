'use strict';

// The typed vocabulary of the CLOUD team lifecycle (FU-SY-8).
//
// Same doctrine as electron/identity/errors.js, and deliberately the same
// SHAPE (`{ code, message, detail? }`), because the two surfaces share a
// renderer: a refusal from either one has to be branchable on a code and
// showable as prose without anybody parsing English.
//
// ── WHY THIS TABLE EXISTS RATHER THAN REUSING THE IDENTITY ONE ──────────────
//
// Migration 0008 raises its refusals with `USING ERRCODE='insufficient_privilege'`,
// which PostgREST answers as HTTP 403. electron/identity/cloud-rpc.js maps a
// 401/403 whose body carries no token IT recognises to `E_IDENTITY_NO_SESSION`
// and DROPS the body — so every single 0008 refusal, `E_INVITE_USED` included,
// would reach the app as "you are not signed in any more", with the real reason
// discarded before anyone could read it. The tokens below are what makes the
// difference between "sign in again" and "that invitation has already been
// used", and the classifier that reads them has to run BEFORE the 403 rule.
//
// The `E_IDENTITY_*` codes are reused verbatim where the meaning is identical
// (no session, refused config, unresolved org, unreachable cloud). One code per
// fact, whichever surface produced it.

const TEAM_ERROR_CODES = Object.freeze({
  // -- local preconditions, shared with the identity surface -----------------
  CONFIG_REFUSED: 'E_IDENTITY_CONFIG_REFUSED',
  NO_SESSION: 'E_IDENTITY_NO_SESSION',
  ORG_UNRESOLVED: 'E_IDENTITY_ORG_UNRESOLVED',
  CLOUD_UNREACHABLE: 'E_IDENTITY_CLOUD_UNREACHABLE',
  CLOUD_REFUSED: 'E_IDENTITY_CLOUD_REFUSED',

  // -- local validation ------------------------------------------------------
  INVALID_INPUT: 'E_TEAM_INVALID_INPUT',

  // -- cloud refusals, echoed from 0008 --------------------------------------
  //
  // Read off the AUTHORED 0008 draft, not off the §6.5 sketch: the draft added
  // refusals the sketch had no equivalent for (a live duplicate invitation, an
  // unconfirmed Auth email, the owner-immutability rule on acceptance, the
  // post-write admission read-back, and the SD-60 owner-only guard on any path
  // that clears a writer designation). A token with no entry here would be
  // classified `E_IDENTITY_CLOUD_REFUSED` and shown as "the cloud refused this
  // request", which is true and useless.
  INVITE_FORBIDDEN: 'E_INVITE_FORBIDDEN',
  INVITE_ROLE_FORBIDDEN: 'E_INVITE_ROLE_FORBIDDEN',
  INVITE_INVALID: 'E_INVITE_INVALID',
  INVITE_REVOKED: 'E_INVITE_REVOKED',
  INVITE_USED: 'E_INVITE_USED',
  INVITE_EXPIRED: 'E_INVITE_EXPIRED',
  INVITE_ACTIVE_EXISTS: 'E_INVITE_ACTIVE_EXISTS',
  INVITE_CONFLICT: 'E_INVITE_CONFLICT',
  INVITE_OWNER_IMMUTABLE: 'E_INVITE_OWNER_IMMUTABLE',
  EMAIL_UNCONFIRMED: 'E_IDENTITY_EMAIL_UNCONFIRMED',
  ADMIT_VERIFY_FAILED: 'E_ADMIT_VERIFY_FAILED',
  SEAT_UNAVAILABLE: 'E_SEAT_UNAVAILABLE',
  ORG_UNPROVISIONED: 'E_ORG_UNPROVISIONED',
  WRITER_FORBIDDEN: 'E_WRITER_FORBIDDEN',
  WRITER_NOT_OWNER: 'E_WRITER_NOT_OWNER',
  WRITER_ALREADY_DESIGNATED: 'E_WRITER_ALREADY_DESIGNATED',
  REVOKE_WRITER_REQUIRES_OWNER: 'E_REVOKE_WRITER_REQUIRES_OWNER',
  DEVICE_NOT_ACTIVE: 'E_DEVICE_NOT_ACTIVE',
  DEVICE_NOT_FOUND: 'E_DEVICE_NOT_FOUND',
  DEVICE_REVOKE_FORBIDDEN: 'E_DEVICE_REVOKE_FORBIDDEN',
  MEMBER_REVOKE_FORBIDDEN: 'E_MEMBER_REVOKE_FORBIDDEN',
  DEVICE_NOT_ENTITLED: 'E_DEVICE_NOT_ENTITLED',
  // 0008 re-creates `device_enroll`, so the enrolment channel can meet these
  // three too. Spelled identically to electron/identity/errors.js on purpose:
  // one code per fact, whichever surface produced it.
  DEVICE_INSTALL_TAKEN: 'E_DEVICE_INSTALL_TAKEN',
  DEVICE_LABEL_REQUIRED: 'E_DEVICE_LABEL_REQUIRED',
  DEVICE_SLOT_UNAVAILABLE: 'E_DEVICE_SLOT_UNAVAILABLE',
});

// The tokens 0008 spells inside its refusal messages, MOST SPECIFIC FIRST so a
// longer token is never shadowed by a shorter one it contains.
//
// `E_OWNER_PLURALITY_OBSERVED` and `E_STALE_WRITER_DESIGNATION` are deliberately
// ABSENT: the draft raises them only as APPLY-TIME warnings during the
// migration, never from a runtime RPC, so listing them here would be a
// classification for a message that cannot arrive.
const TEAM_CLOUD_TOKENS = Object.freeze([
  TEAM_ERROR_CODES.INVITE_ROLE_FORBIDDEN,
  TEAM_ERROR_CODES.INVITE_OWNER_IMMUTABLE,
  TEAM_ERROR_CODES.INVITE_ACTIVE_EXISTS,
  TEAM_ERROR_CODES.INVITE_CONFLICT,
  TEAM_ERROR_CODES.INVITE_FORBIDDEN,
  TEAM_ERROR_CODES.INVITE_INVALID,
  TEAM_ERROR_CODES.INVITE_REVOKED,
  TEAM_ERROR_CODES.INVITE_USED,
  TEAM_ERROR_CODES.INVITE_EXPIRED,
  TEAM_ERROR_CODES.EMAIL_UNCONFIRMED,
  TEAM_ERROR_CODES.ADMIT_VERIFY_FAILED,
  TEAM_ERROR_CODES.SEAT_UNAVAILABLE,
  TEAM_ERROR_CODES.ORG_UNPROVISIONED,
  TEAM_ERROR_CODES.REVOKE_WRITER_REQUIRES_OWNER,
  TEAM_ERROR_CODES.WRITER_ALREADY_DESIGNATED,
  TEAM_ERROR_CODES.WRITER_FORBIDDEN,
  TEAM_ERROR_CODES.WRITER_NOT_OWNER,
  TEAM_ERROR_CODES.DEVICE_REVOKE_FORBIDDEN,
  TEAM_ERROR_CODES.MEMBER_REVOKE_FORBIDDEN,
  TEAM_ERROR_CODES.DEVICE_NOT_ENTITLED,
  TEAM_ERROR_CODES.DEVICE_NOT_ACTIVE,
  TEAM_ERROR_CODES.DEVICE_NOT_FOUND,
  TEAM_ERROR_CODES.DEVICE_INSTALL_TAKEN,
  TEAM_ERROR_CODES.DEVICE_LABEL_REQUIRED,
  TEAM_ERROR_CODES.DEVICE_SLOT_UNAVAILABLE,
  // 0008 raises this one itself when `auth.uid()` is null.
  TEAM_ERROR_CODES.NO_SESSION,
]);

class TeamError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = 'TeamError';
    this.code = code;
    if (detail !== null && detail !== undefined) this.detail = detail;
  }
}

function teamError(code, message, detail) {
  return new TeamError(code, message, detail);
}

/**
 * Map a PostgREST error body onto one of 0008's typed tokens.
 *
 * Reads the MESSAGE, because that is where 0008 spells the token (the 0005
 * `not_evidence_writer` precedent the identity classifier already follows).
 * A body with no recognisable token is `E_IDENTITY_CLOUD_REFUSED` — never
 * silently "ok", and never a guess.
 *
 * @param {object|null} body the parsed PostgREST error body
 * @returns {string} a TEAM_ERROR_CODES value
 */
function classifyTeamRefusal(body) {
  const text = [
    body && body.message,
    body && body.details,
    body && body.hint,
  ].filter((v) => typeof v === 'string').join(' ');
  for (const token of TEAM_CLOUD_TOKENS) {
    if (text.includes(token)) return token;
  }
  return TEAM_ERROR_CODES.CLOUD_REFUSED;
}

// CANONICAL PROSE, KEYED BY CODE.
//
// The renderer must never see a service error, and "the main process redacted
// it" is not the same guarantee as "the message was never the body". Every code
// this surface can produce therefore has authored prose here, and the transport
// uses THIS as the message while the raw body goes to `.detail` for the
// main-process log only.
const TEAM_REFUSAL_MESSAGES = Object.freeze({
  [TEAM_ERROR_CODES.CONFIG_REFUSED]: 'This build has no usable cloud configuration, so team changes cannot be made.',
  [TEAM_ERROR_CODES.NO_SESSION]: 'This Mac is not signed in to the cloud any more. Sign in again to continue.',
  [TEAM_ERROR_CODES.ORG_UNRESOLVED]: 'This Mac could not determine which organization it belongs to.',
  [TEAM_ERROR_CODES.CLOUD_UNREACHABLE]: 'Could not reach the cloud. Check your connection and try again.',
  [TEAM_ERROR_CODES.CLOUD_REFUSED]: 'The cloud refused this request. Nothing was changed on this Mac.',
  [TEAM_ERROR_CODES.INVALID_INPUT]: 'That request was not valid.',
  [TEAM_ERROR_CODES.INVITE_FORBIDDEN]: 'Only an owner or admin of this organization can manage invitations.',
  [TEAM_ERROR_CODES.INVITE_ROLE_FORBIDDEN]: 'This account is not allowed to invite someone at that role.',
  [TEAM_ERROR_CODES.INVITE_INVALID]: 'That invitation is not valid. Check the token and the email address it was issued to.',
  [TEAM_ERROR_CODES.INVITE_REVOKED]: 'That invitation was revoked. Ask for a new one.',
  [TEAM_ERROR_CODES.INVITE_USED]: 'That invitation has already been used. This Mac may already be part of the organization — reload to check.',
  [TEAM_ERROR_CODES.INVITE_EXPIRED]: 'That invitation has expired. Ask for a new one.',
  [TEAM_ERROR_CODES.INVITE_ACTIVE_EXISTS]: 'A live invitation for that address already exists. Revoke it before issuing another.',
  [TEAM_ERROR_CODES.INVITE_CONFLICT]: 'The cloud refused to record that invitation. Do not retry it — check the existing invitations first.',
  [TEAM_ERROR_CODES.INVITE_OWNER_IMMUTABLE]: 'This account already owns that organization, and redeeming an invitation must never change an ownership row.',
  [TEAM_ERROR_CODES.EMAIL_UNCONFIRMED]: 'This account’s email address is not confirmed yet, and an invitation binds only to a confirmed address.',
  [TEAM_ERROR_CODES.ADMIT_VERIFY_FAILED]: 'The cloud could not confirm the membership it had just written, so nothing was granted. Try again.',
  [TEAM_ERROR_CODES.SEAT_UNAVAILABLE]: 'This organization has no free seat. Remove a member first, or raise the seat count.',
  [TEAM_ERROR_CODES.ORG_UNPROVISIONED]: 'This organization has no license record yet, so team changes cannot be made.',
  // SD-60, as the DRAFT enforces it: `device_set_writer` checks
  // `sync_authz.is_org_owner`, and 0007's row guard makes clearing a designation
  // owner-only on every write path. This is the server's rule, not the app's
  // house style, and the copy says so plainly.
  [TEAM_ERROR_CODES.WRITER_FORBIDDEN]: 'Only the owner of this organization can change which device is the evidence writer.',
  [TEAM_ERROR_CODES.WRITER_NOT_OWNER]: 'Only the owner of this organization can change which device is the evidence writer.',
  [TEAM_ERROR_CODES.WRITER_ALREADY_DESIGNATED]: 'That device is already the evidence writer. Nothing changed.',
  [TEAM_ERROR_CODES.REVOKE_WRITER_REQUIRES_OWNER]: 'That device is the evidence writer, and only the organization owner can remove a device that holds the designation.',
  [TEAM_ERROR_CODES.DEVICE_NOT_ACTIVE]: 'That device is not active in this organization.',
  [TEAM_ERROR_CODES.DEVICE_NOT_FOUND]: 'That device is not in this organization.',
  [TEAM_ERROR_CODES.DEVICE_REVOKE_FORBIDDEN]: 'This account is not allowed to remove that device.',
  [TEAM_ERROR_CODES.MEMBER_REVOKE_FORBIDDEN]: 'This account is not allowed to remove that member.',
  [TEAM_ERROR_CODES.DEVICE_NOT_ENTITLED]: 'This device is not entitled to that action.',
  [TEAM_ERROR_CODES.DEVICE_INSTALL_TAKEN]: 'Another device is already registered with this installation id.',
  [TEAM_ERROR_CODES.DEVICE_LABEL_REQUIRED]: 'This Mac needs a device name before it can enrol.',
  [TEAM_ERROR_CODES.DEVICE_SLOT_UNAVAILABLE]: 'This organization has no free device slot.',
});

const TEAM_FALLBACK_MESSAGE = 'The team operation failed.';

/**
 * The prose a caller is allowed to show for a typed refusal.
 * @param {string} code
 * @param {string} [fallback]
 * @returns {string}
 */
function teamRefusalMessage(code, fallback = TEAM_FALLBACK_MESSAGE) {
  const canonical = typeof code === 'string' ? TEAM_REFUSAL_MESSAGES[code] : null;
  return canonical || fallback;
}

module.exports = {
  TEAM_ERROR_CODES,
  TEAM_CLOUD_TOKENS,
  TEAM_REFUSAL_MESSAGES,
  TEAM_FALLBACK_MESSAGE,
  TeamError,
  teamError,
  classifyTeamRefusal,
  teamRefusalMessage,
};
