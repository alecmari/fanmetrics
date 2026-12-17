// KEEP-DORMANT for beta (U4.3/U1.1b director ruling R1, 2026-08-22): this
// module stays on disk, unwired to any live Data screen, through beta —
// revisit post-beta. Not deleted or rehomed alongside this unit's Data/
// Admin/Audience deletions.
//
// ONE EXCEPTION (D4, teammate onboarding card): `acceptInvitation` below is
// imported directly by screens/settings/account.js so a teammate can redeem
// an invitation token from the ONE cloud-identity surface this build's
// navigation can actually reach. That is a plain function reuse of an
// already-live, already-tested IPC call — it does not register this module's
// screen, does not import cloud-view.js/cloud-handlers.js, and does not make
// this directory reachable as a route. Everything else in this file keeps its
// dormant posture.
//
// screens/data/team/cloud-adapter.js — the CLOUD team VM (FU-SY-8).
//
// The ONLY renderer caller of `window.api.v2.team.*`. Compatibility lives here,
// not in the view (CLAUDE.md renderer rules): the main process answers every
// team channel with `{ ok: true, … }` or `{ error, code }`, and this module is
// where that envelope becomes a view model and the only place that knows the
// method names.
//
// ── THE PRELOAD PATH IS THE EXACT DOTTED PATH, AND IT IS PINNED ─────────────
//
// `window.api.v2.team` — beside `window.api.v2.identity`, NOT the top-level
// `window.api.team`, which is the retired mesh surface. This is the FU-SY-6
// lesson written down: an adapter that read `api.identity` while the preload
// exposed `api.v2.identity` produced a permanently dead surface, and no test
// caught it because the adapter's own tests stubbed the shape the adapter
// expected. tests/fu-sy-8-team-channels.test.js pins this read against the
// preload SOURCE, which no stub can satisfy for it.
//
// ── WHAT THIS ADAPTER MUST NEVER DO ────────────────────────────────────────
//
// It never persists the invitation token. `issueInvitation` RESOLVES with it;
// the caller (cloud-handlers.js) parks it in the modal's transient state and
// nulls that state on close. Nothing here writes it to localStorage, logs it,
// or returns it inside any VM that outlives the modal.
//
// It never receives a project URL, an anon key, an access token or a raw service
// error — the main process's envelope carries a typed code and canonical prose,
// and REFUSAL_COPY below is the second line of the same rule.
//
// ── THE ROSTER IS ONLY AS COMPLETE AS THE CLOUD LETS THIS DEVICE SEE ───────
//
// `identity:memberships` is scoped to the CALLER's own rows by design, so this
// device can read its own membership and NOT other members' emails or roles.
// The device roster (`identity:devices`) is org-wide and carries each row's
// owning user id, so teammates are surfaced BY THEIR ENROLLED DEVICES with an
// honest gap where their identity would be. That is a real limit of what this
// device may read; the view says so rather than printing a blank column or
// inventing a name.

import {
  loadIdentityVM,
  loadMemberships,
  loadDevices,
} from '../../../adapters/identity-adapter.js';
import { relativeLabel } from '../../../lib.js';
import { capFirst } from '../../../lib/text-case.js';

const FALLBACK_MESSAGE = 'The team operation failed.';
const GENERIC_CODE = 'E_TEAM_FAILED';
const UNAVAILABLE_CODE = 'E_TEAM_API_UNAVAILABLE';

// The role vocabulary the invite form offers: the live `public.org_role` enum
// minus `owner`. MIRRORS electron/v2/team/orchestrator.js's INVITABLE_ROLES and
// electron/ipc-handlers.js's TEAM_INVITABLE_ROLES; the three are pinned equal by
// tests/fu-sy-8-team-channels.test.js, because a renderer offering a role the
// handler refuses is a control that cannot succeed.
//
// NO DEFAULT IS PRESELECTED. Which role each teammate gets is an OPEN owner gate
// (SD-57), so the form asks rather than assuming, and the UI renders whatever
// role the SERVER reports for an existing member rather than a list of its own.
export const INVITABLE_ROLES = Object.freeze([
  { value: 'admin', label: 'Admin' },
  { value: 'manager', label: 'Manager' },
  { value: 'artist', label: 'Artist' },
  { value: 'viewer', label: 'Viewer' },
]);

// CANONICAL PROSE, KEYED BY TYPED CODE. The main process already replaces a
// service body with authored prose (electron/v2/team/errors.js); this map is the
// second line of that rule, and it is what makes an idempotent replay read as an
// explanation instead of a failure.
const REFUSAL_COPY = Object.freeze({
  E_INAPP_SYNC_DISABLED: 'In-app sync is turned off on this Mac, so team changes are unavailable.',
  E_TEAM_API_UNAVAILABLE: 'Team management is not available in this build.',
  E_TEAM_INVALID_INPUT: 'That request was not valid.',
  E_IDENTITY_NO_SESSION: 'This Mac is not signed in to the cloud any more. Sign in again to continue.',
  E_IDENTITY_CONFIG_REFUSED: 'This build has no usable cloud configuration, so team changes cannot be made.',
  E_IDENTITY_ORG_UNRESOLVED: 'This Mac has not joined an organization yet.',
  E_IDENTITY_CLOUD_UNREACHABLE: 'Could not reach the cloud. Check your connection and try again.',
  E_IDENTITY_CLOUD_REFUSED: 'The cloud refused this request. Nothing was changed on this Mac.',
  E_INVITE_FORBIDDEN: 'Only an owner or admin of this organization can manage invitations.',
  E_INVITE_ROLE_FORBIDDEN: 'This account is not allowed to invite someone at that role.',
  E_INVITE_INVALID: 'That invitation is not valid. Check the token, and that it was issued to the email this Mac is signed in as.',
  E_INVITE_REVOKED: 'That invitation was revoked. Ask for a new one.',
  E_INVITE_USED: 'That invitation has already been used. This Mac may already be part of the organization — reload to check.',
  E_INVITE_EXPIRED: 'That invitation has expired. Ask for a new one.',
  E_SEAT_UNAVAILABLE: 'This organization has no free seat. Remove a member first, or raise the seat count.',
  E_ORG_UNPROVISIONED: 'This organization has no license record yet, so team changes cannot be made.',
  // SD-60 as the 0008 draft ENFORCES it: `device_set_writer` checks
  // `sync_authz.is_org_owner`, and 0007's row guard applies the same predicate
  // to every path that clears a designation. Owner-only is the server's rule,
  // so the copy states it as a fact rather than as an app preference.
  E_WRITER_FORBIDDEN: 'Only the owner of this organization can change which device is the evidence writer.',
  E_WRITER_NOT_OWNER: 'Only the owner of this organization can change which device is the evidence writer.',
  E_WRITER_ALREADY_DESIGNATED: 'That device is already the evidence writer. Nothing changed.',
  E_REVOKE_WRITER_REQUIRES_OWNER: 'That device is the evidence writer, and only the organization owner can remove a device that holds the designation.',
  // NOTE the two spellings. The first is used when the refusal named the
  // blocking invitation and the UI can therefore offer to revoke it; the second
  // is the honest fallback when it did not, and it deliberately does NOT tell
  // the owner to do something this screen gives them no way to do.
  E_INVITE_ACTIVE_EXISTS: 'A live invitation for that address already exists. Revoke it before issuing another.',
  E_INVITE_CONFLICT: 'The cloud refused to record that invitation. Do not retry it — check the existing invitations first.',
  E_INVITE_OWNER_IMMUTABLE: 'This account already owns that organization, and redeeming an invitation must never change an ownership row.',
  E_IDENTITY_EMAIL_UNCONFIRMED: 'This account’s email address is not confirmed yet, and an invitation binds only to a confirmed address.',
  E_ADMIT_VERIFY_FAILED: 'The cloud could not confirm the membership it had just written, so nothing was granted. Try again.',
  E_DEVICE_INSTALL_TAKEN: 'Another device is already registered with this installation id.',
  E_DEVICE_LABEL_REQUIRED: 'This Mac needs a device name before it can enrol.',
  E_DEVICE_SLOT_UNAVAILABLE: 'This organization has no free device slot.',
  E_DEVICE_NOT_ACTIVE: 'That device is not active in this organization.',
  E_DEVICE_NOT_FOUND: 'That device is not in this organization.',
  E_DEVICE_REVOKE_FORBIDDEN: 'This account is not allowed to remove that device.',
  E_MEMBER_REVOKE_FORBIDDEN: 'This account is not allowed to remove that member.',
  E_DEVICE_NOT_ENTITLED: 'This device is not entitled to that action.',
});

/**
 * The copy the renderer is allowed to show for a typed refusal.
 * @param {string} code
 * @param {string} message
 * @returns {string}
 */
export function teamRefusalCopy(code, message) {
  const canonical = typeof code === 'string' ? REFUSAL_COPY[code] : null;
  if (canonical) return canonical;
  return typeof message === 'string' && message !== '' ? message : FALLBACK_MESSAGE;
}

// Read exactly the way identity-adapter.js reads its own namespace.
function _api() {
  const api = globalThis.window?.api;
  const team = api && api.v2 && api.v2.team;
  return (team && typeof team === 'object') ? team : null;
}

// The honest copy for `E_INVITE_ACTIVE_EXISTS` when the refusal did NOT name the
// blocking invitation: no id means no revoke button, so the copy must not tell
// the owner to press one. It points at the only thing they can actually do.
export const ACTIVE_EXISTS_NO_TARGET_COPY = 'A live invitation for that address already exists, and this Mac could not determine which one. Wait for it to expire, or ask the teammate to use the token they already have.';

// WHY AN ORG ENDED UP WITH NO EVIDENCE WRITER (two-user proof §9.2).
//
// 0008 declares `writer_election_skipped` as TEXT and its contract says the
// return body "names which". The two reasons are not the same situation and do
// not have the same recovery: one needs the OWNER to act from their own Mac,
// the other needs an owner to ENROL a Mac at all. A single "no writer" line
// would collapse them, and an admin reading it would go looking for a control
// that cannot help.
//
// An unrecognised reason falls through to prose that says the org is
// writer-less WITHOUT inventing a cause — the honest answer when a future
// server sends a token this build has not been taught.
const WRITER_SKIP_COPY = Object.freeze({
  caller_not_owner: 'This organization now has no evidence writer: the designation can only pass to an owner’s Mac, and this account is not the owner. Ask an owner to designate one — nothing is published until they do.',
  no_eligible_owner_device: 'This organization now has no evidence writer: no owner has an active Mac enrolled to take the designation. Nothing is published until an owner enrols one and designates it.',
});

export const WRITER_SKIP_FALLBACK_COPY = 'This organization now has no evidence writer, so nothing is being published. Designate one from an owner’s Mac.';

/**
 * The copy for a writer-less outcome, keyed by the server's own reason token.
 * @param {string|null} reason  `writerElectionSkippedReason` as the server sent it
 * @returns {string}
 */
export function writerElectionSkipCopy(reason) {
  const canonical = typeof reason === 'string' ? WRITER_SKIP_COPY[reason] : null;
  return canonical || WRITER_SKIP_FALLBACK_COPY;
}

// ── WHAT THIS DEVICE IS ALLOWED TO SEE OF THE ROSTER (0003 devices_select_member)
//
// The policy is `is_entitled(org_id) AND (user_id = auth.uid() OR
// is_org_admin(org_id))`. A member who is neither owner nor admin therefore
// reads ONLY THEIR OWN device rows — the org's other Macs, including whichever
// one holds the evidence-writer designation, are invisible to them by design
// (U1.2's forbidden boundary: one member must not read another's device
// identity).
//
// That is why the two-user proof caught this client telling a manager "no
// device in this organization is the evidence writer" while a device
// demonstrably held it. Fail-closed in the right direction — she was pull-only
// either way — but the STATED REASON was false, and a false reason sends
// someone to fix a problem that does not exist.
//
// So the VM carries what it may CONCLUDE, not just what it read:
//   'org'      the roster is org-wide, so "no writer" is a real answer
//   'self'     the roster is self-scoped, so the org's writer is unknowable here
//   'unknown'  the role could not be read, so neither can be claimed
//
// The role is the SERVER's own answer about this caller (`identity:memberships`
// returns the caller's own row), not a client-side guess at the policy. And a
// roster that contains another user's device row is direct PROOF of org scope
// whatever the role says — that promotion is applied below, so the scope can
// never be understated against visible evidence.
export const ROSTER_SCOPE_ORG = 'org';
export const ROSTER_SCOPE_SELF = 'self';
export const ROSTER_SCOPE_UNKNOWN = 'unknown';

const ORG_WIDE_ROSTER_ROLES = Object.freeze(['owner', 'admin']);

function _rosterScope(role, devices, selfUserId) {
  if (devices.some((d) => d.ownerUserId && d.ownerUserId !== selfUserId)) return ROSTER_SCOPE_ORG;
  if (typeof role !== 'string' || role === '') return ROSTER_SCOPE_UNKNOWN;
  return ORG_WIDE_ROSTER_ROLES.includes(role) ? ROSTER_SCOPE_ORG : ROSTER_SCOPE_SELF;
}

/** Is the cloud team namespace wired into this build at all? */
export function teamCloudAvailable() {
  return !!_api();
}

function _unavailable() {
  return { ok: false, code: UNAVAILABLE_CODE, message: REFUSAL_COPY[UNAVAILABLE_CODE] };
}

function _failure(resOrErr) {
  const code = (resOrErr && typeof resOrErr.code === 'string' && resOrErr.code) || GENERIC_CODE;
  const raw = (resOrErr && typeof resOrErr.error === 'string' && resOrErr.error)
    || (resOrErr && typeof resOrErr.message === 'string' && resOrErr.message)
    || FALLBACK_MESSAGE;
  const failure = { ok: false, code, message: teamRefusalCopy(code, raw) };
  // The one structured field a refusal may carry (see the main process's
  // `_teamErrorResponse`): the live invitation that is blocking a re-issue. It
  // is a row id, not a secret, and it is what turns "revoke it before issuing
  // another" from an instruction into an action. Copied BY NAME, and only when
  // the main process actually sent one.
  const blocking = resOrErr && resOrErr.blockingInvitationId;
  if (typeof blocking === 'string' && blocking) failure.blockingInvitationId = blocking;
  return failure;
}

// Call one team channel. A missing method, an `{ error }` envelope and a thrown
// IPC error all collapse to the SAME typed failure shape, so no call site needs
// its own try/catch and none of them can treat a refusal as a success.
async function _call(method, ...args) {
  const team = _api();
  if (!team || typeof team[method] !== 'function') return _unavailable();
  let res;
  try {
    res = await team[method](...args);
  } catch (err) {
    return _failure(err);
  }
  if (!res || typeof res !== 'object') return _failure(null);
  if (res.error) return _failure(res);
  return { ok: true, ...res };
}

// ── View model ──────────────────────────────────────────────────────────────

const ROLE_LABELS = Object.freeze({
  owner: 'Owner',
  admin: 'Admin',
  manager: 'Manager',
  artist: 'Artist',
  viewer: 'Viewer',
});

/**
 * ROLE-AGNOSTIC BY CONSTRUCTION (SD-57). An unknown role is TITLE-CASED and
 * shown, never dropped and never mapped to a guess: the server owns the
 * vocabulary, and a role this build has not heard of is still that member's real
 * standing.
 */
function _roleLabel(role) {
  if (typeof role !== 'string' || role === '') return null;
  return ROLE_LABELS[role] || capFirst(role);
}

/** The VM every not-active state renders from — a real answer, never a null hole. */
export function inactiveCloudTeamVM(patch = {}) {
  return {
    available: false,
    enabled: true,
    signedIn: false,
    established: false,
    active: false,
    orgId: null,
    orgName: null,
    role: null,
    roleLabel: null,
    isOwner: false,
    selfUserId: null,
    selfDeviceRowId: null,
    adminWriterDeviceId: null,
    members: [],
    devices: [],
    counts: { members: 0, devices: 0, revokedDevices: 0, writers: 0 },
    rosterComplete: false,
    // GW-3: "the cloud read my memberships and this org was not among them".
    // Never true by default — it is a CONCLUSION from a successful read, and an
    // inactive VM has not made one.
    membershipMissing: false,
    // Never `'org'` by default: an inactive VM has read nothing, and claiming
    // org-wide sight of a roster it never fetched is the same lie in a
    // different place.
    rosterScope: ROSTER_SCOPE_UNKNOWN,
    writerKnown: false,
    loadError: null,
    ...patch,
  };
}

function _shapeDevices(rows, identity) {
  const selfInstallId = identity && identity.installId;
  const selfRowId = identity && identity.deviceRowId;
  return rows.map((d) => {
    const revoked = !!d.revokedAt;
    return {
      deviceRowId: d.deviceRowId,
      ownerUserId: (typeof d.userId === 'string' && d.userId) ? d.userId : null,
      label: (typeof d.deviceLabel === 'string' && d.deviceLabel) ? d.deviceLabel : 'Unnamed device',
      platform: (typeof d.platform === 'string' && d.platform) ? d.platform : null,
      lastSeenLabel: relativeLabel(d.lastSeenAt, 'Never'),
      revoked,
      isWriter: !!d.isWriter && !revoked,
      isSelf: !!((selfRowId && d.deviceRowId === selfRowId)
        || (selfInstallId && d.installId && d.installId === selfInstallId)),
    };
  });
}

// Members, derived from what this device may actually read: its OWN membership
// row (email + role, from `identity:memberships` + the identity VM) plus every
// distinct device owner in the org roster. A teammate whose identity this device
// cannot read gets an explicit gap reason, not a blank cell.
function _shapeMembers(devices, identity, membership) {
  const selfUserId = (identity && identity.uid) || null;
  const byUser = new Map();
  for (const d of devices) {
    if (!d.ownerUserId) continue;
    const entry = byUser.get(d.ownerUserId) || { userId: d.ownerUserId, deviceCount: 0, activeDeviceCount: 0 };
    entry.deviceCount += 1;
    if (!d.revoked) entry.activeDeviceCount += 1;
    byUser.set(d.ownerUserId, entry);
  }
  if (selfUserId && !byUser.has(selfUserId)) {
    byUser.set(selfUserId, { userId: selfUserId, deviceCount: 0, activeDeviceCount: 0 });
  }

  const members = [...byUser.values()].map((entry) => {
    const isSelf = !!selfUserId && entry.userId === selfUserId;
    return {
      userId: entry.userId,
      isSelf,
      label: isSelf ? ((identity && identity.email) || 'This account') : null,
      labelGapReason: isSelf
        ? null
        : 'The cloud only returns your own membership row to this device, so this teammate is shown by their enrolled devices.',
      roleLabel: isSelf ? _roleLabel(membership && membership.role) : null,
      deviceCount: entry.deviceCount,
      activeDeviceCount: entry.activeDeviceCount,
    };
  });
  members.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return String(a.label || a.userId).localeCompare(String(b.label || b.userId));
  });
  return members;
}

/**
 * Load the cloud team VM.
 *
 * NEVER THROWS, NEVER RETURNS NULL. Every state — no bridge, master switch off,
 * signed out, not yet in an org, a refused roster read — resolves to a
 * renderable VM, because the Team surface must always be able to say what is
 * actually true.
 *
 * @returns {Promise<object>}
 */
export async function loadCloudTeamVM() {
  const identity = await loadIdentityVM();
  const available = teamCloudAvailable();

  const base = inactiveCloudTeamVM({
    available,
    enabled: identity.enabled !== false,
    signedIn: identity.signedIn === true,
    established: identity.established === true,
    orgId: identity.orgId || null,
    selfUserId: identity.uid || null,
    selfDeviceRowId: identity.deviceRowId || null,
    adminWriterDeviceId: identity.adminWriterDeviceId || null,
  });

  // Not enabled, not signed in, not established, or no bridge: stop here. Each
  // one is a DIFFERENT fact and the view branches on them separately — none of
  // them is "the roster is empty".
  if (!available || base.enabled === false || !base.signedIn || !base.established) {
    return base;
  }

  const [membershipRes, devicesRes] = await Promise.all([loadMemberships(), loadDevices()]);

  if (!devicesRes.ok) {
    return {
      ...base,
      loadError: { code: devicesRes.code, message: teamRefusalCopy(devicesRes.code, devicesRes.message) },
    };
  }

  const memberships = membershipRes.ok ? membershipRes.memberships : [];
  const membership = memberships.find((m) => m.orgId === base.orgId) || null;
  const devices = _shapeDevices(devicesRes.devices, identity);
  const members = _shapeMembers(devices, identity, membership);
  const rosterScope = _rosterScope(membership && membership.role, devices, base.selfUserId);

  return {
    ...base,
    active: true,
    orgName: (membership && membership.orgName) || null,
    role: (membership && membership.role) || null,
    roleLabel: _roleLabel(membership && membership.role),
    // SD-60: writer designation is OWNER-ONLY, and the 0008 draft enforces
    // exactly that (`sync_authz.is_org_owner` in `device_set_writer`, plus
    // 0007's row guard on every designation-clearing path). The UI gate and the
    // server gate are therefore the same rule, not two — which is why the
    // disabled control's copy states it as a fact about the organization rather
    // than as a house style.
    isOwner: !!(membership && membership.role === 'owner'),
    members,
    devices,
    counts: {
      members: members.length,
      devices: devices.filter((d) => !d.revoked).length,
      revokedDevices: devices.filter((d) => d.revoked).length,
      writers: devices.filter((d) => d.isWriter).length,
    },
    // The roster is complete for DEVICES *when this account may read them all*
    // and deliberately partial for MEMBER IDENTITIES — see the module header.
    // The view discloses both; neither is silently presented as complete.
    rosterComplete: false,
    rosterScope,
    // The ONE question the view must not answer from an absence: "does this
    // organization have an evidence writer?" A self-scoped roster cannot
    // answer it in the negative, because the writer may simply be a Mac this
    // account is not permitted to see.
    writerKnown: rosterScope === ROSTER_SCOPE_ORG,
    // GW-3 (GUI walkthrough 2026-08-10) — THE REVOKED TEAMMATE'S OWN SCREEN.
    //
    // `identity:memberships` is filtered `status=eq.active AND revoked_at IS
    // NULL` server-side, so a member whose access was withdrawn reads back an
    // EMPTY list — not an error, not a partial answer, an authoritative "this
    // account belongs to no organization". Set against a local identity that is
    // still bound to `orgId`, that pair is only explicable one way, and it is
    // the one thing the teammate most needs to be told.
    //
    // The read has to have SUCCEEDED for the conclusion to be available:
    // `membershipRes.ok === false` is "we could not ask", which is already its
    // own state (`loadError`) and must never be reported as a revocation. That
    // asymmetry is the whole point — the 1.0.2 diagnosis records a client that
    // mapped every failed membership read to E_TEAM_REVOKED and told people
    // they had been removed when the network had simply blinked.
    membershipMissing: membershipRes.ok === true && !membership,
    loadError: membershipRes.ok
      ? null
      : { code: membershipRes.code, message: teamRefusalCopy(membershipRes.code, membershipRes.message) },
  };
}

// ── Commands ────────────────────────────────────────────────────────────────

/**
 * Issue an invitation. RESOLVES WITH THE ONE-TIME TOKEN.
 *
 * The caller must treat the returned `token` as the single copy that will ever
 * exist (the database keeps only its hash) and must not persist it beyond the
 * modal that shows it. Nothing in this module stores or logs it.
 */
export async function issueInvitation({ email, role, ttlHours = 24 }) {
  const res = await _call('inviteIssue', { email, role, ttlHours });
  if (!res.ok) return res;
  const inv = (res.invitation && typeof res.invitation === 'object') ? res.invitation : {};
  return {
    ok: true,
    invitation: {
      invitationId: typeof inv.invitationId === 'string' ? inv.invitationId : null,
      token: typeof inv.token === 'string' ? inv.token : '',
      expiresAt: typeof inv.expiresAt === 'string' ? inv.expiresAt : null,
      email: typeof inv.email === 'string' ? inv.email : email,
      role: typeof inv.role === 'string' ? inv.role : role,
      // D-o: this address ALREADY belongs to a member, and redeeming the token
      // rewrites their role. The modal warns on it — see cloud-view.js — which
      // is the only moment the owner can still decide not to hand it over.
      reinvite: inv.reinvite === true,
      existingRole: typeof inv.existingRole === 'string' ? inv.existingRole : null,
      existingRoleLabel: _roleLabel(inv.existingRole),
    },
  };
}

/** Accept an invitation on THIS Mac. The token goes out; nothing comes back with it. */
export async function acceptInvitation({ token }) {
  const res = await _call('inviteAccept', { token });
  if (!res.ok) return res;
  return {
    ok: true,
    orgId: typeof res.orgId === 'string' ? res.orgId : null,
    role: typeof res.role === 'string' ? res.role : null,
    roleLabel: _roleLabel(res.role),
    status: typeof res.status === 'string' ? res.status : null,
    // SYNC-21's in-transaction read-back and the seat the admission consumed.
    // `admitVerified:false` on an otherwise-successful accept is a real and
    // reportable difference, not a shrug — the view says so rather than
    // rendering the same "Joined" it would for a verified admission.
    admitVerified: res.admitVerified === true,
    seatId: typeof res.seatId === 'string' ? res.seatId : null,
  };
}

export async function revokeInvitation({ invitationId }) {
  const res = await _call('inviteRevoke', { invitationId });
  if (!res.ok) return res;
  // `revoked:false` with `wasAccepted:true` is the honest "there was nothing
  // left to revoke — they already joined" answer, not a failure.
  return {
    ok: true,
    invitationId: res.invitationId || invitationId,
    revoked: res.revoked === true,
    wasAccepted: res.wasAccepted === true,
  };
}

/** Enrol THIS Mac as a device of the org it is a member of. */
export async function enrollDevice({ orgId = null, deviceLabel = null } = {}) {
  const payload = {};
  if (orgId) payload.orgId = orgId;
  if (deviceLabel) payload.deviceLabel = deviceLabel;
  const res = await _call('deviceEnroll', payload);
  if (!res.ok) return res;
  return { ok: true, changed: res.changed === true, reason: typeof res.reason === 'string' ? res.reason : null };
}

export async function setWriterDevice({ deviceRowId }) {
  const res = await _call('deviceSetWriter', { deviceRowId });
  if (!res.ok) return res;
  const h = res.handoffPublish && typeof res.handoffPublish === 'object' ? res.handoffPublish : null;
  return {
    ok: true,
    deviceRowId: res.deviceRowId || deviceRowId,
    isWriter: res.isWriter === true,
    // FU-BOOT: the publish main ran before the move (adapters/identity-adapter.js handoffPublishOf).
    handoffPublish: h && typeof h.status === 'string' ? { status: h.status, code: typeof h.code === 'string' ? h.code : null } : null,
  };
}

export async function revokeDevice({ deviceRowId }) {
  const res = await _call('deviceRevoke', { deviceRowId });
  if (!res.ok) return res;
  return {
    ok: true,
    deviceRowId: res.deviceRowId || deviceRowId,
    wasEvidenceWriter: res.wasEvidenceWriter === true,
    replacementWriterDeviceId: res.replacementWriterDeviceId || null,
    // SD-60: the server will not hand the designation to a non-owner's device,
    // so an org can end up with NO writer. That is an outcome the operator has
    // to be told about, not one to infer from a missing replacement — and the
    // server's own reason token comes with it, because it decides which
    // recovery the copy can honestly offer.
    writerElectionSkipped: res.writerElectionSkipped === true,
    writerElectionSkippedReason: typeof res.writerElectionSkippedReason === 'string'
      ? res.writerElectionSkippedReason
      : null,
  };
}

export async function revokeMember({ userId }) {
  const res = await _call('memberRevoke', { userId });
  if (!res.ok) return res;
  return {
    ok: true,
    userId: res.userId || userId,
    // The server is idempotent through an activity-log key: a replay reports the
    // ORIGINAL outcome with `replayed:true` rather than doing the work twice.
    replayed: res.replayed === true,
    devicesRevoked: Number.isFinite(res.devicesRevoked) ? res.devicesRevoked : null,
    replacementWriterDeviceId: res.replacementWriterDeviceId || null,
    writerElectionSkipped: res.writerElectionSkipped === true,
    writerElectionSkippedReason: typeof res.writerElectionSkippedReason === 'string'
      ? res.writerElectionSkippedReason
      : null,
  };
}
