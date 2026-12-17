'use strict';

// THE CLOUD TEAM LIFECYCLE (FU-SY-8).
//
// Invite a teammate → they accept on their own Mac → their Mac enrols as a
// device → owner moves the evidence writer, retires a device, or removes a
// member. Seven operations, six of them fronting migration 0008's SECURITY
// DEFINER RPCs and one (enrolment) fronting 0006's `device_enroll`.
//
// ── WHAT THIS MODULE DOES NOT DO ────────────────────────────────────────────
//
// It does not decide who may do what. Every authorization question — is the
// caller an owner or admin, does the org have a free seat, may this role be
// invited, is that device in this org — is answered inside the database, in the
// same transaction as the write and the `activity_log` row. Re-deriving any of
// those answers here would produce a second opinion that can disagree with the
// one that actually governs, which is the shape of defect the 1.0.2 diagnosis
// found in the retired relay (a client that INFERRED revocation).
//
// It does not own tokens or sessions. It asks the ONE shared cloud session for
// an access token, exactly as electron/identity/orchestrator.js does.
//
// It does not resurrect any part of the retired pairing ceremony (SD-52). There
// is no pairBegin, no SAS, no encrypted DEK, no join-request poll.
//
// ── THE INVITATION TOKEN (SD-33, §6.5 token law) ────────────────────────────
//
// `issueInvitation` returns a secret that exists exactly once: the database
// keeps only its SHA-256 hash. It is returned to the caller and NOTHING else —
// not logged here, not logged by the IPC skin, not persisted. SD-33 is why it
// exists at all: this project's Supabase Auth Site-URL configuration is broken
// for email links, so the app must NOT claim email delivery; the owner conveys
// the token out of band and the UI says so.
//
// ── ENROLMENT GOES THROUGH THE IDENTITY ORCHESTRATOR, DELIBERATELY ──────────
//
// `enrollDevice` calls `establishIdentity`, which calls 0006's `device_enroll`
// AND writes the local identity entry plus the derived settings cache in the
// order that survives a mid-flight failure. A second, thinner enrolment path
// that called the RPC directly would leave a teammate's Mac holding a cloud
// devices row and no local identity — enrolled by the server's reckoning and
// invisible to its own app. One enrolment path, one end state.

const { TEAM_ERROR_CODES, teamError, teamRefusalMessage, TeamError } = require('./errors');
const defaultRpc = require('./cloud-rpc');
const identityStore = require('../../identity/identity-store');

// The live `public.org_role` enum, minus `owner`: an owner is minted by
// `org_bootstrap` and never invited (0008 refuses `p_role = 'owner'` outright,
// so this list is a fail-fast mirror of the database's rule, not a second
// authority). Roles for individual teammates are an OPEN owner gate (SD-57) —
// nothing here presumes one, and there is no default.
const INVITABLE_ROLES = Object.freeze(['admin', 'manager', 'artist', 'viewer']);

const MIN_TTL_HOURS = 1;
const MAX_TTL_HOURS = 168; // 0008 refuses a ttl over 7 days
const DEFAULT_TTL_HOURS = 24;

function _str(value) {
  return (typeof value === 'string' && value.trim() !== '') ? value.trim() : null;
}

/**
 * Build the team orchestrator.
 *
 * Every impure edge is injected, exactly like the identity orchestrator, so the
 * whole lifecycle is testable in plain node with no Electron runtime and no
 * network.
 *
 * @param {object} deps
 * @param {object} deps.secretStore            reads the persisted cloud identity (org id)
 * @param {Function} deps.describeConfig       () → relay config description
 * @param {Function} deps.getAccessToken       async () → access token
 * @param {object} deps.identityOrchestrator   the ONE identity orchestrator (enrolment + writer cache)
 * @param {object} [deps.rpc]                  defaults to ./cloud-rpc
 * @param {Function} [deps.fetchImpl]
 */
function createTeamOrchestrator(deps = {}) {
  const {
    secretStore = null,
    describeConfig = null,
    getAccessToken = null,
    identityOrchestrator = null,
    rpc = defaultRpc,
    fetchImpl = null,
  } = deps;

  function _config() {
    try {
      const cfg = typeof describeConfig === 'function' ? describeConfig() : null;
      return cfg || null;
    } catch (_) {
      return null;
    }
  }

  function _requireConfig() {
    const cfg = _config();
    if (!cfg || cfg.ok !== true) {
      throw teamError(
        TEAM_ERROR_CODES.CONFIG_REFUSED,
        teamRefusalMessage(TEAM_ERROR_CODES.CONFIG_REFUSED),
        cfg && cfg.reason ? `relay config refused (reason: ${cfg.reason})` : 'relay config absent',
      );
    }
    return cfg;
  }

  async function _requireToken() {
    if (typeof getAccessToken !== 'function') {
      throw teamError(
        TEAM_ERROR_CODES.NO_SESSION,
        teamRefusalMessage(TEAM_ERROR_CODES.NO_SESSION),
        'no access-token supplier is wired',
      );
    }
    let token;
    try {
      token = await getAccessToken();
    } catch (err) {
      throw teamError(
        TEAM_ERROR_CODES.NO_SESSION,
        teamRefusalMessage(TEAM_ERROR_CODES.NO_SESSION),
        (err && err.message) || 'the token supplier threw',
      );
    }
    if (typeof token !== 'string' || token === '') {
      throw teamError(
        TEAM_ERROR_CODES.NO_SESSION,
        teamRefusalMessage(TEAM_ERROR_CODES.NO_SESSION),
      );
    }
    return token;
  }

  // The org this Mac is wired to. Read from the persisted cloud identity — the
  // SAME entry `resolveSyncWiring` takes `orgId` from — so a team operation can
  // never be aimed at an org this device is not actually established in.
  //
  // A renderer-supplied org id is accepted ONLY for enrolment, where the caller
  // is genuinely choosing which membership to bind to (and the database still
  // refuses an org the account is not a member of). Every other operation reads
  // it from here and takes no org argument at all.
  function _requireOrgId() {
    const identity = identityStore.readIdentity(secretStore);
    const orgId = identity ? _str(identity.orgId) : null;
    if (!orgId) {
      throw teamError(
        TEAM_ERROR_CODES.ORG_UNRESOLVED,
        teamRefusalMessage(TEAM_ERROR_CODES.ORG_UNRESOLVED),
        'no established cloud identity on this Mac',
      );
    }
    return orgId;
  }

  async function _context() {
    const config = _requireConfig();
    const token = await _requireToken();
    const orgId = _requireOrgId();
    return { config, token, orgId };
  }

  // Re-read the CLOUD roster and let the identity orchestrator rewrite its own
  // local designation cache (R5/R10 — the cloud is the single writer authority).
  //
  // BEST-EFFORT BY DESIGN, and only after the server write already succeeded:
  // the operation the caller asked for is done and durable at that point, so a
  // failed follow-up read must not be reported as a failed revoke. The refusal
  // is returned as `rosterError` instead, so the caller can say "it worked, the
  // list below may be stale" rather than either lying or crying wolf.
  async function _refreshRoster() {
    if (!identityOrchestrator || typeof identityOrchestrator.refreshWriterDesignation !== 'function') {
      return { devices: [], adminWriterDeviceId: null, isWriter: false, rosterError: 'unavailable' };
    }
    try {
      const res = await identityOrchestrator.refreshWriterDesignation();
      return {
        devices: Array.isArray(res.devices) ? res.devices : [],
        adminWriterDeviceId: res.adminWriterDeviceId || null,
        isWriter: res.isWriter === true,
        rosterError: null,
      };
    } catch (err) {
      return {
        devices: [],
        adminWriterDeviceId: null,
        isWriter: false,
        rosterError: (err && typeof err.code === 'string') ? err.code : TEAM_ERROR_CODES.CLOUD_REFUSED,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Invitations
  // -------------------------------------------------------------------------

  /**
   * Issue an invitation. RETURNS THE ONE-TIME TOKEN — see the module header.
   *
   * @param {object} opts
   * @param {string} opts.email      the teammate's email, exactly as their Auth account spells it
   * @param {string} opts.role       one of INVITABLE_ROLES
   * @param {number} [opts.ttlHours]
   */
  async function issueInvitation({ email, role, ttlHours = DEFAULT_TTL_HOURS } = {}) {
    const cleanEmail = _str(email);
    if (!cleanEmail) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'An email address is required.');
    }
    const cleanRole = _str(role);
    if (!cleanRole || !INVITABLE_ROLES.includes(cleanRole)) {
      throw teamError(
        TEAM_ERROR_CODES.INVALID_INPUT,
        'Choose a role for this teammate.',
      );
    }
    const hours = Number.isFinite(Number(ttlHours)) ? Math.floor(Number(ttlHours)) : DEFAULT_TTL_HOURS;
    if (hours < MIN_TTL_HOURS || hours > MAX_TTL_HOURS) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'That invitation lifetime is out of range.');
    }

    const { config, token, orgId } = await _context();
    const issued = await rpc.callInvitationIssue({
      config, token, orgId, email: cleanEmail, role: cleanRole, ttlHours: hours, fetchImpl,
    });
    // The email and role are echoed from THIS call's arguments, never from a
    // server body, so nothing here can widen into an unreviewed field.
    //
    // `reinvite` and `existingRole` are the exception, and they are copied BY
    // NAME rather than spread. They cannot be derived from the arguments — only
    // the database knows whether that address already belongs to a member — and
    // dropping them (which this function used to do) removed the evidence for
    // deviation D-o's whole point: redeeming this invitation will CHANGE that
    // teammate's role, and the owner deciding whether to hand the token over is
    // the last person who can act on knowing it.
    return {
      invitationId: issued.invitationId,
      token: issued.token,
      expiresAt: issued.expiresAt,
      email: cleanEmail,
      role: cleanRole,
      reinvite: issued.reinvite === true,
      existingRole: issued.existingRole || null,
    };
  }

  /**
   * Accept an invitation on THIS Mac. The database binds acceptance to the
   * caller's own confirmed Auth email and derives the user id server-side —
   * there is no identity argument here and there must never be one.
   *
   * The token is never echoed back to the caller.
   */
  async function acceptInvitation({ token: inviteToken } = {}) {
    const secret = _str(inviteToken);
    if (!secret) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'Paste the invitation token first.');
    }
    const config = _requireConfig();
    const token = await _requireToken();
    const accepted = await rpc.callInvitationAccept({ config, token, inviteToken: secret, fetchImpl });
    // `admitVerified` is SYNC-21's in-transaction read-back and `seatId` names
    // the seat the admission consumed. Both were dropped here; the harness only
    // ever saw them because it captured the raw envelope, which is the shape of
    // a client that reports less than it was told.
    return {
      orgId: accepted.orgId,
      role: accepted.role,
      status: accepted.status,
      admitVerified: accepted.admitVerified === true,
      seatId: accepted.seatId || null,
    };
  }

  /** Revoke an outstanding invitation. Idempotent; an accepted one is left alone. */
  async function revokeInvitation({ invitationId } = {}) {
    const id = _str(invitationId);
    if (!id) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'An invitation id is required.');
    }
    const config = _requireConfig();
    const token = await _requireToken();
    const res = await rpc.callInvitationRevoke({ config, token, invitationId: id, fetchImpl });
    // `revoked:false` is a real answer, not a failure: the row was already
    // revoked, or it had already been accepted (`wasAccepted`), and 0008
    // deliberately leaves an accepted invitation alone.
    return { invitationId: res.invitationId, revoked: res.revoked, wasAccepted: res.wasAccepted };
  }

  // -------------------------------------------------------------------------
  // Devices and members
  // -------------------------------------------------------------------------

  /**
   * Enrol THIS Mac as a device of an org the signed-in account already belongs
   * to (0006 `device_enroll`, idempotent per install id).
   *
   * Delegates to the identity orchestrator's establish path so the local
   * identity entry and derived settings cache land coherently — see the module
   * header for why a direct RPC call here would be a defect rather than a
   * shortcut.
   */
  async function enrollDevice({ orgId = null, deviceLabel = null } = {}) {
    if (!identityOrchestrator || typeof identityOrchestrator.establishIdentity !== 'function') {
      throw teamError(
        TEAM_ERROR_CODES.CONFIG_REFUSED,
        teamRefusalMessage(TEAM_ERROR_CODES.CONFIG_REFUSED),
        'no identity orchestrator is wired',
      );
    }
    const result = await identityOrchestrator.establishIdentity({
      orgId: _str(orgId),
      deviceLabel: _str(deviceLabel),
    });
    // Copied BY NAME. `establishIdentity` returns the persisted identity record
    // too, and that record is not this channel's business.
    return {
      changed: result.changed === true,
      reason: typeof result.reason === 'string' ? result.reason : null,
      device: result.device || null,
      wiring: result.wiring || null,
    };
  }

  /**
   * Move the evidence-writer designation to one device (0008 `device_set_writer`).
   *
   * SINGLE WRITER IS THE SERVER'S JOB HERE, unlike the identity surface's
   * column-level PATCH path, which had to clear the incumbent itself in a second
   * round trip. 0008 clears and sets inside one transaction, so there is no
   * window in which the org has two writers or none.
   */
  async function setWriterDevice({ deviceRowId } = {}) {
    const target = _str(deviceRowId);
    if (!target) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'A device id is required.');
    }
    const { config, token, orgId } = await _context();
    const res = await rpc.callDeviceSetWriter({ config, token, orgId, deviceRowId: target, fetchImpl });
    const roster = await _refreshRoster();
    return {
      deviceRowId: res.deviceRowId,
      installId: res.installId,
      evidenceWriter: res.evidenceWriter,
      clearedDesignations: res.clearedDesignations,
      isWriter: roster.isWriter,
      adminWriterDeviceId: roster.adminWriterDeviceId,
      devices: roster.devices,
      rosterError: roster.rosterError,
    };
  }

  /** Retire a device (0008 `device_revoke`). The server hands the writer role on. */
  async function revokeDevice({ deviceRowId } = {}) {
    const target = _str(deviceRowId);
    if (!target) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'A device id is required.');
    }
    const { config, token, orgId } = await _context();
    const res = await rpc.callDeviceRevoke({ config, token, orgId, deviceRowId: target, fetchImpl });
    const roster = await _refreshRoster();
    return {
      deviceRowId: res.deviceRowId,
      wasEvidenceWriter: res.wasEvidenceWriter,
      replacementWriterDeviceId: res.replacementWriterDeviceId,
      // SD-60: the server refuses to elect a non-owner's device, so an org can
      // legitimately come out of this WRITERLESS. Carried, never inferred — and
      // the reason travels with the fact, because the server names which.
      writerElectionSkipped: res.writerElectionSkipped,
      writerElectionSkippedReason: res.writerElectionSkippedReason,
      isWriter: roster.isWriter,
      adminWriterDeviceId: roster.adminWriterDeviceId,
      devices: roster.devices,
      rosterError: roster.rosterError,
    };
  }

  /** Remove a member (0008 `member_revoke`): membership, devices and seat, atomically. */
  async function revokeMember({ userId } = {}) {
    const target = _str(userId);
    if (!target) {
      throw teamError(TEAM_ERROR_CODES.INVALID_INPUT, 'A member id is required.');
    }
    const { config, token, orgId } = await _context();
    const res = await rpc.callMemberRevoke({ config, token, orgId, userId: target, fetchImpl });
    const roster = await _refreshRoster();
    return {
      userId: res.userId,
      replayed: res.replayed,
      devicesRevoked: res.devicesRevoked,
      seatsReleased: res.seatsReleased,
      replacementWriterDeviceId: res.replacementWriterDeviceId,
      writerElectionSkipped: res.writerElectionSkipped,
      writerElectionSkippedReason: res.writerElectionSkippedReason,
      isWriter: roster.isWriter,
      adminWriterDeviceId: roster.adminWriterDeviceId,
      devices: roster.devices,
      rosterError: roster.rosterError,
    };
  }

  return {
    issueInvitation,
    acceptInvitation,
    revokeInvitation,
    enrollDevice,
    setWriterDevice,
    revokeDevice,
    revokeMember,
  };
}

module.exports = {
  createTeamOrchestrator,
  INVITABLE_ROLES,
  MIN_TTL_HOURS,
  MAX_TTL_HOURS,
  DEFAULT_TTL_HOURS,
  TeamError,
};
