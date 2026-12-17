'use strict';

// The PostgREST calls the CLOUD team lifecycle makes (FU-SY-8).
//
// RAW `fetch`, NOT supabase-js, for the same reason electron/identity/cloud-rpc.js
// and electron/v2/sync/live-callers.js do it: one transport, one auth attach
// point, one error shape to audit. The token is supplied by the caller and comes
// from the ONE cloud session (R7); nothing here reads or writes a credential
// store.
//
// ── WHY THIS IS NOT electron/identity/cloud-rpc.js's `_call` ────────────────
//
// It very nearly is — the redactor bar, the "raw body goes to `.detail`, the
// message is canonical prose" split, and the "a refusal is a typed throw, never
// a half-shaped success" rule are copied deliberately. What it cannot reuse is
// that module's CLASSIFICATION ORDER. Migration 0008 raises every authorization
// and lifecycle refusal with `ERRCODE='insufficient_privilege'`, which PostgREST
// answers 403; the identity transport turns a 403 whose body carries no token IT
// knows into `E_IDENTITY_NO_SESSION` and discards the body. Routed through it,
// `E_INVITE_USED`, `E_SEAT_UNAVAILABLE` and `E_WRITER_FORBIDDEN` would all reach
// the owner as "sign in again" with the real answer thrown away.
//
// So the classifier runs FIRST here: a recognised 0008 token wins, and only an
// UNRECOGNISED 401/403 falls back to "the session was rejected".
//
// ── THE REDACTOR BAR ────────────────────────────────────────────────────────
//
// A fetch implementation is entitled to put anything — including a full request
// dump — into an error, and these calls carry the project's anon key in one
// header and a bearer token in another. Every string this module emits passes
// through `_redact` with both registered. Nothing else in here stringifies a
// header.
//
// ── THE INVITATION TOKEN ────────────────────────────────────────────────────
//
// `callInvitationIssue` is the only function in this tree whose RESULT carries a
// bearer secret, and `callInvitationAccept` is the only one whose ARGUMENTS do.
// Neither logs, and neither puts the token anywhere but its return value /
// request body: the redactor covers the anon key and the access token, and the
// invitation token is additionally registered on the accept call so a transport
// error can never quote back the secret it was handed.

const {
  TEAM_ERROR_CODES,
  teamError,
  classifyTeamRefusal,
  teamRefusalMessage,
} = require('./errors');

const MAX_DETAIL_CHARS = 400;

function _base(config) {
  return String(config.url || '').replace(/\/+$/, '');
}

function _headers(config, token) {
  return {
    apikey: config.anonKey,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

// Built per call so it always covers THIS call's secrets. `length >= 8` keeps a
// short or empty value from turning every message into '[redacted]'.
function _redactor(config, token, extraSecrets = []) {
  const secrets = [token, config && config.anonKey, ...extraSecrets]
    .filter((value) => typeof value === 'string' && value.length >= 8);
  return (text) => {
    let out = typeof text === 'string' ? text : String(text);
    for (const secret of secrets) out = out.split(secret).join('[redacted]');
    return out;
  };
}

function _assertConfig(config) {
  if (!config || config.ok !== true || !config.url || !config.anonKey) {
    throw teamError(
      TEAM_ERROR_CODES.CONFIG_REFUSED,
      teamRefusalMessage(TEAM_ERROR_CODES.CONFIG_REFUSED),
      config && config.reason ? `relay config refused (reason: ${config.reason})` : 'relay config absent',
    );
  }
}

function _assertToken(token) {
  if (typeof token !== 'string' || token === '') {
    throw teamError(
      TEAM_ERROR_CODES.NO_SESSION,
      teamRefusalMessage(TEAM_ERROR_CODES.NO_SESSION),
    );
  }
}

/**
 * One HTTP round trip, with every failure mode turned into a typed refusal.
 *
 * @param {object} options
 * @param {object} options.config       a `describeRelayConfig()` result
 * @param {string} options.token        the caller's access token
 * @param {string} options.path         path under the project URL
 * @param {string} [options.method]     defaults to POST (every 0008 entry point is an RPC)
 * @param {object} [options.body]       JSON body
 * @param {string[]} [options.secrets]  extra values the redactor must cover
 * @param {Function} [options.fetchImpl]
 * @returns {Promise<*>} the parsed JSON body (null for 204)
 */
async function _call({
  config, token, path, method = 'POST', body = null, secrets = [], fetchImpl = null,
}) {
  _assertConfig(config);
  _assertToken(token);
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const redact = _redactor(config, token, secrets);
  if (typeof doFetch !== 'function') {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_UNREACHABLE,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_UNREACHABLE),
      'no fetch implementation is available',
    );
  }

  let response;
  try {
    response = await doFetch(`${_base(config)}${path}`, {
      method,
      headers: _headers(config, token),
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_UNREACHABLE,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_UNREACHABLE),
      redact(`the request failed before any response: ${(error && error.message) || String(error)}`),
    );
  }

  const status = response && Number.isInteger(response.status) ? response.status : 0;
  let parsed = null;
  try {
    const text = typeof response.text === 'function' ? await response.text() : '';
    parsed = text ? JSON.parse(text) : null;
  } catch (_) {
    parsed = null;
  }

  if (status >= 200 && status < 300) return parsed;

  // THE TYPED TOKEN WINS. See the module header: 0008's refusals are all 403,
  // so deciding "expired session" before reading the body would discard every
  // real answer this surface has.
  const code = classifyTeamRefusal(parsed);
  const described = parsed
    ? redact(JSON.stringify(parsed).slice(0, MAX_DETAIL_CHARS))
    : '';

  if (code === TEAM_ERROR_CODES.CLOUD_REFUSED && (status === 401 || status === 403)) {
    throw teamError(
      TEAM_ERROR_CODES.NO_SESSION,
      teamRefusalMessage(TEAM_ERROR_CODES.NO_SESSION),
      described || `the cloud rejected the session (HTTP ${status})`,
    );
  }

  // THE MESSAGE IS CANONICAL PROSE, THE BODY IS `.detail`. `.detail` is logged
  // main-process-side and is not carried across the IPC boundary — redaction
  // strips known secret shapes, not schema names, constraint names, function
  // signatures or SQLSTATE prose, so a redacted body is still a service error
  // and still may not be shown to anyone.
  const refusal = teamError(
    code,
    teamRefusalMessage(code),
    described || `HTTP ${status}`,
  );
  // The ONE structured datum lifted out of a refusal body, and the only one:
  // the id of the live invitation that is blocking a re-issue. Attached as a
  // named field rather than left inside `.detail`, because `.detail` never
  // crosses the IPC boundary and this has to.
  if (code === TEAM_ERROR_CODES.INVITE_ACTIVE_EXISTS) {
    const blocking = _extractBlockingInvitationId(parsed);
    if (blocking) refusal.blockingInvitationId = blocking;
  }
  throw refusal;
}

// THE BLOCKING INVITATION ID (FU-SY-8 verification round, product finding).
//
// `E_INVITE_ACTIVE_EXISTS` tells the owner to revoke the live invitation before
// issuing another — and until now gave them no way to name it, which made the
// copy a dead end. 0008 identifies the offending row inside the refusal, so this
// lifts it out into a typed field the UI can act on.
//
// AN INVITATION ID IS NOT A SECRET. It is a row id, not a bearer token — the
// token is 32 random bytes and never appears in any refusal — so carrying it
// across the IPC boundary discloses nothing the roster would not.
//
// TWO ACCEPTED SHAPES, PRIMARY FIRST:
//   1. `invitation_id=<uuid>` — the stable, parseable form 0008 is being amended
//      to carry in DETAIL. Matched anywhere in message/details/hint.
//   2. `(id <uuid>)` — the prose form the current draft interpolates into its
//      message. Kept as a documented tolerance so this flow works against the
//      draft as it stands today AND after the amendment lands.
// Neither matching means NO id, and the UI falls back to honest copy with no
// action rather than offering a button it cannot aim.
const UUID_RE = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const BLOCKING_ID_PATTERNS = [
  new RegExp(`invitation_id\\s*[=:]\\s*(${UUID_RE})`),
  new RegExp(`\\(\\s*id\\s+(${UUID_RE})\\s*\\)`),
];

function _extractBlockingInvitationId(body) {
  const text = [
    body && body.message,
    body && body.details,
    body && body.hint,
  ].filter((v) => typeof v === 'string').join(' ');
  if (!text) return null;
  for (const re of BLOCKING_ID_PATTERNS) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function _requireString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, `${label} is required.`);
  }
  return value.trim();
}

// THE WRITER-ELECTION SKIP IS A REASON, NOT A FLAG (two-user proof §9.2).
//
// `device_revoke` and `member_revoke` both report whether the org was left
// WRITER-LESS, and 0008 declares that field `text`: NULL, `'caller_not_owner'`
// or `'no_eligible_owner_device'` (sections 8 and 9), with the contract stating
// that the body "names which". This module tested `=== true` against it. No
// value the server can produce is `=== true`, so the expression was constantly
// false and the ONE signal that an org has stopped publishing was discarded at
// the transport — silently, and in the direction that hides a fault.
//
// Two fields come out of one: the verbatim REASON for the copy that has to name
// it, and a boolean for the callers that only branch. The boolean is derived
// from the same value rather than re-read, so the two can never disagree, and a
// non-string truthy value (a shape 0008 cannot emit, but a future server might)
// still reads as "skipped, reason unknown" rather than as "not skipped".
function _electionSkipReason(value) {
  return (typeof value === 'string' && value.trim() !== '') ? value.trim() : null;
}

function _electionWasSkipped(value) {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

/**
 * `public.invitation_issue` (0008).
 *
 * THE RETURN CARRIES THE ONE-TIME TOKEN. The database stores only its SHA-256
 * hash and has no way to re-issue it, so this value is the single copy that will
 * ever exist. It is returned and nothing else: not logged, not cached, not
 * written to any store.
 *
 * IT ALSO CARRIES `reinvite`, AND THAT IS NOT DECORATION. Deviation D-o made
 * re-inviting an existing member OWNER-ONLY precisely because acceptance
 * REWRITES that member's role — re-invitation IS the sanctioned role-change
 * path. 0008 returns the flag (§4's return body) and audits it beside
 * `existing_role`; this transport used to drop it, so the one moment the owner
 * could be told "handing this token over will change what that teammate can do"
 * passed in silence. `existing_role` is carried when present: the AUTHORED
 * draft keeps it in the audit detail only, so it is read defensively rather
 * than required.
 *
 * NEITHER IS A SECRET. A boolean and a role name disclose nothing the roster
 * would not; the token is the only secret on this path and it is unchanged.
 *
 * @returns {Promise<{invitationId: string, token: string, expiresAt: string|null,
 *                    reinvite: boolean, existingRole: string|null}>}
 */
async function callInvitationIssue({
  config, token, orgId, email, role, ttlHours = 24, fetchImpl = null,
}) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/invitation_issue',
    body: {
      p_org_id: _requireString(orgId, 'An organization id'),
      p_email: _requireString(email, 'An email address'),
      p_role: _requireString(role, 'A role'),
      p_ttl: `${Number(ttlHours)} hours`,
    },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.invitation_id || !result.token) {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_REFUSED,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_REFUSED),
      'invitation_issue answered 2xx with no invitation_id/token',
    );
  }
  return {
    invitationId: result.invitation_id,
    token: result.token,
    expiresAt: result.expires_at || null,
    reinvite: result.reinvite === true,
    existingRole: (typeof result.existing_role === 'string' && result.existing_role !== '')
      ? result.existing_role
      : null,
  };
}

/**
 * `public.invitation_accept` (0008).
 *
 * The invitation token is an ARGUMENT here and is registered with the redactor
 * so no transport error can quote it back. The expiry path is the one refusal
 * 0008 RETURNS rather than raises (`{ ok:false, code:'E_INVITE_EXPIRED' }`) —
 * turned into a typed throw here so a caller cannot mistake it for success.
 *
 * `admit_verified` and `seat_id` are carried. `admit_verified` is SYNC-21's
 * post-write read-back — the server confirming, through `sync_authz.is_entitled`
 * inside the same transaction, that the membership it just wrote is one the
 * authorization layer actually sees; a join that lands without it is not the
 * same event as one that does, and the difference is not this module's to
 * discard. `seat_id` names the seat the admission consumed, which is what makes
 * "you took seat X" reportable rather than inferred. Both are ids and booleans;
 * the token remains the only secret on this path and it does not come back.
 */
async function callInvitationAccept({ config, token, inviteToken, fetchImpl = null }) {
  const secret = _requireString(inviteToken, 'An invitation token');
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/invitation_accept',
    body: { p_token: secret },
    secrets: [secret],
    fetchImpl,
  });
  if (result && typeof result === 'object' && result.ok === false) {
    const code = typeof result.code === 'string' ? result.code : TEAM_ERROR_CODES.CLOUD_REFUSED;
    throw teamError(code, teamRefusalMessage(code), 'invitation_accept returned a refusal envelope');
  }
  if (!result || typeof result !== 'object' || !result.org_id) {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_REFUSED,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_REFUSED),
      'invitation_accept answered 2xx with no org_id',
    );
  }
  return {
    orgId: result.org_id,
    role: result.role || null,
    status: result.status || null,
    admitVerified: result.admit_verified === true,
    seatId: (typeof result.seat_id === 'string' && result.seat_id !== '') ? result.seat_id : null,
  };
}

/**
 * `public.invitation_revoke` (0008).
 *
 * The AUTHORED draft returns a body (the §6.5 sketch returned void), and the
 * two flags in it are the difference between "revoked" and "there was nothing
 * left to revoke": `revoked` is false when the row was already revoked or
 * already accepted, and `was_accepted` says which. Idempotent either way.
 */
async function callInvitationRevoke({ config, token, invitationId, fetchImpl = null }) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/invitation_revoke',
    body: { p_invitation_id: _requireString(invitationId, 'An invitation id') },
    fetchImpl,
  });
  const row = (result && typeof result === 'object') ? result : {};
  return {
    invitationId: row.invitation_id || invitationId,
    revoked: row.revoked === true,
    wasAccepted: row.was_accepted === true,
  };
}

/**
 * `public.device_set_writer` (0008). Single-writer: the server clears the
 * incumbent inside the same transaction and reports how many designations it
 * cleared doing so.
 *
 * OWNER-ONLY IS THE SERVER'S RULE HERE, not a house style: the draft checks
 * `sync_authz.is_org_owner` and refuses a non-owner with `E_WRITER_FORBIDDEN`
 * (SD-60), and 0007's row guard enforces the same predicate on every write path
 * that could clear a designation.
 */
async function callDeviceSetWriter({ config, token, orgId, deviceRowId, fetchImpl = null }) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/device_set_writer',
    body: {
      p_org_id: _requireString(orgId, 'An organization id'),
      p_device_id: _requireString(deviceRowId, 'A device id'),
    },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.device_id) {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_REFUSED,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_REFUSED),
      'device_set_writer answered 2xx with no device_id',
    );
  }
  return {
    orgId: result.org_id || orgId,
    deviceRowId: result.device_id,
    installId: result.install_id || null,
    evidenceWriter: result.evidence_writer === true,
    clearedDesignations: Number.isFinite(Number(result.cleared_designations))
      ? Number(result.cleared_designations)
      : null,
  };
}

/**
 * `public.device_revoke` (0008). The server hands the writer designation on when
 * the revoked device held it; `replacementWriterDeviceId` is null when it did
 * not, or when no active device was left to receive it.
 */
async function callDeviceRevoke({ config, token, orgId, deviceRowId, fetchImpl = null }) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/device_revoke',
    body: {
      p_org_id: _requireString(orgId, 'An organization id'),
      p_device_id: _requireString(deviceRowId, 'A device id'),
    },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.device_id) {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_REFUSED,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_REFUSED),
      'device_revoke answered 2xx with no device_id',
    );
  }
  return {
    deviceRowId: result.device_id,
    wasEvidenceWriter: result.was_evidence_writer === true,
    replacementWriterDeviceId: result.replacement_writer_device_id || null,
    // The draft leaves an org WRITERLESS rather than electing a non-owner's
    // device (SD-60). That is a real outcome an operator has to be told about,
    // so it is carried rather than inferred from a null replacement — and the
    // REASON travels with it, because "no writer" and "no writer because no
    // owner has a Mac enrolled" are different things to be told.
    writerElectionSkipped: _electionWasSkipped(result.writer_election_skipped),
    writerElectionSkippedReason: _electionSkipReason(result.writer_election_skipped),
  };
}

/** `public.member_revoke` (0008). Membership, devices and seat, in one transaction. */
async function callMemberRevoke({ config, token, orgId, userId, fetchImpl = null }) {
  const result = await _call({
    config,
    token,
    path: '/rest/v1/rpc/member_revoke',
    body: {
      p_org_id: _requireString(orgId, 'An organization id'),
      p_user_id: _requireString(userId, 'A member id'),
    },
    fetchImpl,
  });
  if (!result || typeof result !== 'object' || !result.user_id) {
    throw teamError(
      TEAM_ERROR_CODES.CLOUD_REFUSED,
      teamRefusalMessage(TEAM_ERROR_CODES.CLOUD_REFUSED),
      'member_revoke answered 2xx with no user_id',
    );
  }
  return {
    userId: result.user_id,
    // The draft is idempotent through an activity_log idempotency key: a replay
    // answers with the ORIGINAL outcome and `replayed: true` rather than doing
    // the work twice.
    replayed: result.replayed === true,
    devicesRevoked: Number.isFinite(Number(result.devices_revoked)) ? Number(result.devices_revoked) : null,
    seatsReleased: Number.isFinite(Number(result.seats_released)) ? Number(result.seats_released) : null,
    replacementWriterDeviceId: result.replacement_writer_device_id || null,
    // Same contract as `device_revoke` — including on the replay branch, where
    // 0008 re-reads the recorded reason with `->>` and hands back the same text.
    writerElectionSkipped: _electionWasSkipped(result.writer_election_skipped),
    writerElectionSkippedReason: _electionSkipReason(result.writer_election_skipped),
  };
}

module.exports = {
  callInvitationIssue,
  callInvitationAccept,
  callInvitationRevoke,
  callDeviceSetWriter,
  callDeviceRevoke,
  callMemberRevoke,
  _call,
};
