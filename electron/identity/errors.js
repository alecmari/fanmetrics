'use strict';

// The typed vocabulary of the in-app cloud-identity flow (U1).
//
// Every refusal this tree produces is a CODE plus a message, never a bare
// Error: the identity surface is one of the two places where "it silently did
// nothing" is indistinguishable from "it worked" (the other is the sync driver's
// skip set), so a caller must always be able to name what refused it.
//
// The `E_IDENTITY_CLOUD_*` codes mirror the tokens migration 0006 raises. The
// database is the authority; this table is how the desktop reads its answers
// without parsing prose.

const IDENTITY_ERROR_CODES = Object.freeze({
  // -- local preconditions ---------------------------------------------------
  ENCRYPTION_UNAVAILABLE: 'E_IDENTITY_ENCRYPTION_UNAVAILABLE',
  CONFIG_REFUSED: 'E_IDENTITY_CONFIG_REFUSED',
  NO_SESSION: 'E_IDENTITY_NO_SESSION',
  NO_MEMBERSHIP: 'E_IDENTITY_NO_MEMBERSHIP',
  ORG_UNRESOLVED: 'E_IDENTITY_ORG_UNRESOLVED',
  DEVICE_UNRESOLVED: 'E_IDENTITY_DEVICE_UNRESOLVED',
  STORE_UNAVAILABLE: 'E_IDENTITY_STORE_UNAVAILABLE',
  NOT_VERIFIED: 'E_IDENTITY_NOT_VERIFIED',
  // A request whose OWN fields contradict each other, refused before any
  // network call. `createNew` with a pinned `orgId` is the shape this exists
  // for: "join that org" and "make a new one" cannot both be the intent, and
  // guessing which one the caller meant is how a second org gets created
  // silently under a name they already use.
  INVALID_REQUEST: 'E_IDENTITY_INVALID_REQUEST',

  // -- cloud refusals, echoed from 0006 / PostgREST --------------------------
  CLOUD_UNREACHABLE: 'E_IDENTITY_CLOUD_UNREACHABLE',
  CLOUD_REFUSED: 'E_IDENTITY_CLOUD_REFUSED',
  BOOTSTRAP_FORBIDDEN: 'E_ORG_BOOTSTRAP_FORBIDDEN',
  ALREADY_BOOTSTRAPPED: 'E_ORG_ALREADY_BOOTSTRAPPED',
  INSTALL_TAKEN: 'E_DEVICE_INSTALL_TAKEN',
  SLOT_UNAVAILABLE: 'E_DEVICE_SLOT_UNAVAILABLE',
  NOT_ENTITLED: 'E_DEVICE_NOT_ENTITLED',

  // -- cloud refusals, echoed from 0008's `device_set_writer` ----------------
  //
  // The identity surface reaches exactly ONE 0008 RPC — `device_set_writer`,
  // which is how this tree designates the evidence writer (see cloud-rpc.js).
  // Its three typed refusals are listed here for the same reason every 0006
  // token is: a token with no entry is classified `E_IDENTITY_CLOUD_REFUSED`,
  // and — because 0008 raises all three with `insufficient_privilege` (HTTP
  // 403) — the transport's unrecognised-403 rule would then turn "only the
  // owner may do this" into "sign in again". Spelled identically to
  // electron/v2/team/errors.js: one code per fact, whichever surface produced
  // it.
  WRITER_FORBIDDEN: 'E_WRITER_FORBIDDEN',
  DEVICE_NOT_ACTIVE: 'E_DEVICE_NOT_ACTIVE',
  ORG_UNPROVISIONED: 'E_ORG_UNPROVISIONED',
});

// The tokens 0006 and 0008 spell inside their refusal messages, in the order
// they must be matched: the most specific first, so `E_DEVICE_NOT_ENTITLED`
// never shadows a message that also happens to contain it.
const CLOUD_TOKENS = Object.freeze([
  IDENTITY_ERROR_CODES.BOOTSTRAP_FORBIDDEN,
  IDENTITY_ERROR_CODES.ALREADY_BOOTSTRAPPED,
  IDENTITY_ERROR_CODES.INSTALL_TAKEN,
  IDENTITY_ERROR_CODES.SLOT_UNAVAILABLE,
  IDENTITY_ERROR_CODES.NOT_ENTITLED,
  IDENTITY_ERROR_CODES.WRITER_FORBIDDEN,
  IDENTITY_ERROR_CODES.DEVICE_NOT_ACTIVE,
  IDENTITY_ERROR_CODES.ORG_UNPROVISIONED,
  'E_ORG_NAME_REQUIRED',
  'E_DEVICE_LABEL_REQUIRED',
  'E_IDENTITY_NO_SESSION',
]);

class IdentityError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = 'IdentityError';
    this.code = code;
    if (detail !== null && detail !== undefined) this.detail = detail;
  }
}

function identityError(code, message, detail) {
  return new IdentityError(code, message, detail);
}

/**
 * Map a PostgREST error body onto one of 0006's typed tokens.
 *
 * The tokens are spelled INSIDE the refusal message (0005's `not_evidence_writer`
 * precedent), so this reads the message rather than inventing a side channel.
 * A body with no recognizable token is `CLOUD_REFUSED` — never silently "ok".
 *
 * @param {object|null} body  the parsed PostgREST error body
 * @returns {string} an IDENTITY_ERROR_CODES value
 */
function classifyCloudRefusal(body) {
  const text = [
    body && body.message,
    body && body.details,
    body && body.hint,
  ].filter((v) => typeof v === 'string').join(' ');
  for (const token of CLOUD_TOKENS) {
    if (text.includes(token)) return token;
  }
  return IDENTITY_ERROR_CODES.CLOUD_REFUSED;
}

module.exports = { IDENTITY_ERROR_CODES, IdentityError, identityError, classifyCloudRefusal, CLOUD_TOKENS };
