// adapters/identity-adapter.js — the ONE renderer caller of
// `window.api.identity.*` (U1, in-app cloud identity).
//
// COMPATIBILITY LIVES HERE, NOT IN THE VIEW (CLAUDE.md renderer rules). The
// main process answers every identity channel with either `{ ok: true, … }` or
// `{ error, code }` (electron/ipc-handlers.js's `_identityErrorResponse`); this
// module is where that envelope becomes a view model, and it is the only place
// that knows the channel names.
//
// ── WHAT THIS ADAPTER MUST NEVER DO ─────────────────────────────────────────
//
// It never sees, stores, echoes or returns a credential. The password typed
// into the Account section is read off an uncontrolled input at submit, handed
// straight to `identity.signIn`, and dropped — it is never written to app
// state, never placed in a VM, never logged. Every DTO the identity namespace
// returns is token-free by construction on the main-process side (the identity
// store REFUSES a credential-shaped key), so there is no shape this adapter
// could forward by accident either.
//
// It never writes `syncInstallId` or `syncAdminWriterDeviceId` through the
// settings patch channel. Those keys are deliberately absent from
// `ALLOWED_SETTINGS_KEYS` — the absence is a privilege boundary, not an
// oversight — so the writer designation moves ONLY through
// `identity.writerSet`, which validates its target against the cloud roster
// and lets the database's own role policy decide.
//
// EXACTLY ONE SETTINGS KEY MOVES THROUGH HERE: `inappSyncEnabled`, the master
// switch (`setInappSyncEnabled` below). It is on `ALLOWED_SETTINGS_KEYS` WITH A
// STRICT BOOLEAN CHECK (`electron/shared/validate.js:360-367`), which is the
// opposite situation from the two keys above — allow-listed on purpose, so the
// owner-facing control is not a back door but the sanctioned front one. The
// distinction that matters is not "settings vs. channel"; it is whether the
// main process VALIDATES what the renderer asks for, and for this key it does.
//
// ── NULL VS EMPTY (the house doctrine, same as team/adapter.js) ─────────────
//
// `available: false` means the identity API is genuinely absent from this
// build — a different fact from "signed out", and the view says so differently.
// An empty membership list is an empty array, never null: "this account belongs
// to no org" is a real answer and the bootstrap branch depends on being able to
// tell it apart from "we could not ask".
//
// ── REFUSALS ARE VALUES ─────────────────────────────────────────────────────
//
// Nothing here throws. Every call resolves to `{ ok: true, … }` or
// `{ ok: false, code, message }`, where `code` is the typed token the main
// process (and, behind it, migration 0006) produced — `E_ORG_BOOTSTRAP_FORBIDDEN`,
// `E_DEVICE_INSTALL_TAKEN`, `E_IDENTITY_ORG_UNRESOLVED`, and so on. The view
// branches on the CODE and shows the message; it never parses prose, and it
// never converts a refusal into a blank screen.

const FALLBACK_MESSAGE = 'The identity operation failed.';
const GENERIC_CODE = 'E_IDENTITY_FAILED';
const UNAVAILABLE_CODE = 'E_IDENTITY_API_UNAVAILABLE';

// FU-SY-6 — the main process's master-switch refusal. It is a THIRD state, not
// a variant of the other two, and the difference is the whole point:
//   E_IDENTITY_API_UNAVAILABLE  the bridge is absent — nothing the owner can do
//   E_INAPP_SYNC_DISABLED       the bridge is here and the feature is switched
//                               off — something the owner CAN change
// Saying "not available in this build" for the second one would be a lie about
// a setting, so the VM carries `enabled` separately from `available`.
export const SYNC_DISABLED_CODE = 'E_INAPP_SYNC_DISABLED';

// FU-SY-6 VERIFICATION ROUND — THE BRIDGE PATH.
//
// This read was `api.identity`, and the preload exposes the namespace at
// `api.v2.identity` (electron/preload.js:736 opens `v2: {`, :800 declares
// `identity`). Every one of the nine channels was therefore unreachable from
// the renderer, and the Account section rendered a permanent "not available in
// this build" — including on a device where the feature was switched ON. The
// reason it was not caught is worth recording: the adapter tests stubbed
// `{ api: { identity } }`, so the STUB had become the specification. They are
// now shaped like the real preload, and a preload-shape pin test stands beside
// them (tests/ipc-sync-channels.test.js), mirroring the syncEngine pin.
//
// Read exactly the way engine-adapter.js:232-234 reads its own namespace.
function _api() {
  const api = globalThis.window?.api;
  const identity = api && api.v2 && api.v2.identity;
  return (identity && typeof identity === 'object') ? identity : null;
}

// FU-SY-6 VERIFICATION ROUND — CANONICAL REFUSAL COPY (renderer F1).
//
// The main process is the first line of defence here: electron/identity/cloud-rpc.js
// no longer puts a raw PostgREST body in `.message`. This map is the SECOND
// line, and it exists because the campaign rule is "the renderer never shows a
// raw service error" — not "the renderer trusts the main process to have
// stripped it". Keyed by typed code, so a message that somehow arrived carrying
// a body is replaced rather than escaped-and-shown.
//
// A code with no entry falls through to the message as sent, which is already
// canonical prose from the main process. The point is not to enumerate every
// refusal; it is that the codes that carry SERVICE detail can never surface it.
const REFUSAL_COPY = Object.freeze({
  E_IDENTITY_CLOUD_REFUSED: 'The cloud refused this request. Nothing was changed on this Mac.',
  E_IDENTITY_CLOUD_UNREACHABLE: 'Could not reach the cloud. Check your connection and try again.',
  E_IDENTITY_NO_SESSION: 'This Mac is not signed in to the cloud any more. Sign in again to continue.',
  E_IDENTITY_CONFIG_REFUSED: 'This build has no usable cloud configuration, so it cannot sign in.',
  E_IDENTITY_ENCRYPTION_UNAVAILABLE: 'This Mac cannot store credentials securely right now. Unlock the keychain and try again.',
  E_IDENTITY_NO_MEMBERSHIP: 'This account does not belong to an organization yet.',
  E_IDENTITY_ORG_UNRESOLVED: 'This Mac could not determine which organization it belongs to.',
  E_IDENTITY_DEVICE_UNRESOLVED: 'This Mac is not enrolled as a device in this organization.',
  E_IDENTITY_STORE_UNAVAILABLE: 'This Mac cannot read its local identity store right now.',
  E_IDENTITY_NOT_VERIFIED: 'This account has not confirmed its email address yet.',
  E_ORG_BOOTSTRAP_FORBIDDEN: 'This account is not allowed to create an organization.',
  E_IDENTITY_INVALID_REQUEST:
    'That request contradicts itself. Choose an existing organization or create a new one, not both.',
  E_ORG_ALREADY_BOOTSTRAPPED: 'This account already belongs to an organization.',
  E_DEVICE_INSTALL_TAKEN: 'Another device is already registered with this installation id.',
  E_DEVICE_SLOT_UNAVAILABLE: 'This organization has no free device slot.',
  E_DEVICE_NOT_ENTITLED: 'This device is not entitled to that action.',
  // 0008's `device_set_writer` refusals. The Account section's writer toggle is
  // the one control on this surface that reaches an 0008 RPC, and all three of
  // these arrive as HTTP 403 — without an entry here they would have shown the
  // transport's generic "the cloud refused the request". All three are worded
  // identically to screens/data/team/cloud-adapter.js: one fact, one sentence,
  // wherever the owner meets it. SD-60 (owner-only) is the SERVER's rule, so
  // the copy states it as a fact about the organization rather than as an app
  // preference.
  //
  // `E_ORG_UNPROVISIONED` used to say "…so the evidence writer cannot be
  // changed" here and "…so team changes cannot be made" on the team surface.
  // That is ONE server fact — the org has no licenses row — described in two
  // ways depending on which screen the owner happened to be standing on, and
  // the narrower sentence was also the less true one: the missing row blocks
  // every 0008 lifecycle RPC, not only the writer designation. The broader
  // wording is now used in both places, and it matches the main process's own
  // copy in electron/v2/team/errors.js.
  E_WRITER_FORBIDDEN: 'Only the owner of this organization can change which device is the evidence writer.',
  E_DEVICE_NOT_ACTIVE: 'That device is not active in this organization.',
  E_ORG_UNPROVISIONED: 'This organization has no license record yet, so team changes cannot be made.',
});

/**
 * The copy the renderer is allowed to show for a typed refusal.
 *
 * @param {string} code     the typed refusal code
 * @param {string} message  the main process's message
 * @returns {string} canonical prose when the code has any, otherwise `message`
 */
export function refusalCopy(code, message) {
  const canonical = typeof code === 'string' ? REFUSAL_COPY[code] : null;
  if (canonical) return canonical;
  return typeof message === 'string' && message !== '' ? message : FALLBACK_MESSAGE;
}

/** Is the identity namespace wired into this build at all? */
export function identityAvailable() {
  return !!_api();
}

function _unavailable() {
  return {
    ok: false,
    code: UNAVAILABLE_CODE,
    message: 'Cloud sync is not available in this build.',
  };
}

function _failure(resOrErr) {
  const code = (resOrErr && typeof resOrErr.code === 'string' && resOrErr.code) || GENERIC_CODE;
  const raw = (resOrErr && typeof resOrErr.error === 'string' && resOrErr.error)
    || (resOrErr && typeof resOrErr.message === 'string' && resOrErr.message)
    || FALLBACK_MESSAGE;
  // FU-SY-6 verification round (renderer F1): the message the renderer is
  // handed is CANONICAL PROSE for its code. A service body that reached this
  // far — from an older main process, or a path the main-process fix missed —
  // is replaced here rather than escaped and displayed.
  return { ok: false, code, message: refusalCopy(code, raw) };
}

// Call one identity channel. A missing method, an `{ error }` envelope and a
// thrown IPC error all collapse to the SAME typed failure shape, so no call
// site needs its own try/catch and none of them can accidentally treat a
// refusal as a success.
async function _call(method, ...args) {
  const identity = _api();
  if (!identity || typeof identity[method] !== 'function') return _unavailable();
  let res;
  try {
    res = await identity[method](...args);
  } catch (err) {
    return _failure(err);
  }
  if (!res || typeof res !== 'object') return _failure(null);
  if (res.error) return _failure(res);
  return { ok: true, ...res };
}

// ── View models ─────────────────────────────────────────────────────────────

/**
 * Shape the main process's `CloudIdentityVM` for the view.
 *
 * Every field is copied out BY NAME rather than spread, so a future main-process
 * addition can never reach the renderer unreviewed — and a credential-shaped
 * field could not ride along even if one somehow appeared upstream.
 */
function _shapeIdentity(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const cfg = (src.config && typeof src.config === 'object') ? src.config : {};
  const wiring = (src.wiring && typeof src.wiring === 'object') ? src.wiring : {};
  return {
    available: true,
    enabled: true,
    // The main process answered, so the configuration below IS what it reported.
    configKnown: true,
    signedIn: src.signedIn === true,
    email: typeof src.email === 'string' ? src.email : null,
    uid: typeof src.uid === 'string' ? src.uid : null,
    signedInAt: typeof src.signedInAt === 'string' ? src.signedInAt : null,
    established: src.established === true,
    orgId: typeof src.orgId === 'string' ? src.orgId : null,
    deviceRowId: typeof src.deviceRowId === 'string' ? src.deviceRowId : null,
    installId: typeof src.installId === 'string' ? src.installId : null,
    deviceId: typeof src.deviceId === 'string' ? src.deviceId : null,
    adminWriterDeviceId: typeof src.adminWriterDeviceId === 'string' ? src.adminWriterDeviceId : null,
    isWriter: src.isWriter === true,
    legacySessionPresent: src.legacySessionPresent === true,
    // `encryptionAvailable` is a real tri-state upstream (true / false /
    // absent). Only an explicit `false` is a refusal — an absent field must not
    // render the "unlock your keychain" banner on a build that simply did not
    // report it.
    encryptionAvailable: src.encryptionAvailable === false ? false : true,
    // FU-SY-6 verification round (renderer F3): `projectRef` is DROPPED here.
    // A Supabase project reference is an infrastructure identifier, and the
    // renderer has no use for one — nothing in renderer/social/** reads it, and
    // a value copied into a view model is a value one careless template away
    // from being rendered. `reason` stays: it is the whole point of the field,
    // because it is what lets the Account surface say WHY a config is refused.
    config: {
      ok: cfg.ok === true,
      reason: typeof cfg.reason === 'string' ? cfg.reason : 'missing',
    },
    wiring: {
      orgId: wiring.orgId || null,
      deviceId: wiring.deviceId || null,
      installId: wiring.installId || null,
      adminWriterDeviceId: wiring.adminWriterDeviceId || null,
    },
    schemaVersion: Number.isFinite(src.schemaVersion) ? src.schemaVersion : null,
  };
}

/**
 * The "no identity API in this build" VM — a real answer, not a null hole.
 *
 * FU-SY-6 verification round: this shape is also the BASE for the two states
 * below it (switched off, and could-not-read), which is precisely why it now
 * carries `configKnown`. Its `config: { ok: false, reason: 'missing' }` is
 * truthful HERE — with no bridge there is genuinely no configuration to read —
 * but spread onto a state where the main process simply did not answer, it
 * became a claim nobody had checked. `configKnown` is what the view branches on.
 */
export function unavailableIdentityVM() {
  return {
    available: false,
    configKnown: false,
    // An absent bridge is not a switched-off feature. `enabled` stays true here
    // so the view's disabled branch never fires for the wrong reason.
    enabled: true,
    signedIn: false,
    email: null,
    uid: null,
    signedInAt: null,
    established: false,
    orgId: null,
    deviceRowId: null,
    installId: null,
    deviceId: null,
    adminWriterDeviceId: null,
    isWriter: false,
    legacySessionPresent: false,
    encryptionAvailable: true,
    config: { ok: false, reason: 'missing' },
    wiring: { orgId: null, deviceId: null, installId: null, adminWriterDeviceId: null },
    schemaVersion: null,
  };
}

/**
 * Load the identity VM. Never throws, never returns null: an absent API and a
 * refusing main process both resolve to a renderable VM, because the Account
 * section must always be able to say what is actually true.
 */
export async function loadIdentityVM() {
  if (!_api()) return unavailableIdentityVM();
  const res = await _call('describe');
  if (!res.ok) {
    // FU-SY-6: the master switch is its own state. `describe` is gated with the
    // other eight channels precisely so this is the ONE reliable signal — the
    // main process refusing is truer than a describe() that would have reported
    // a signed-out identity nobody is allowed to sign into.
    if (res.code === SYNC_DISABLED_CODE) {
      return {
        ...unavailableIdentityVM(),
        available: true,
        enabled: false,
        // The main process refused to describe anything, so the configuration
        // is not "missing" — it is UNREAD. Same correction as the branch below.
        configKnown: false,
        disabledReason: { code: res.code, message: res.message },
      };
    }
    // FU-SY-6 verification round: a refusal or a transient IPC failure is NOT a
    // configuration verdict. This state used to inherit
    // `config: { ok: false, reason: 'missing' }` from the unavailable VM, and
    // the Account section renders that as "this installation has no usable
    // cloud configuration" — a confident, specific and quite possibly false
    // diagnosis produced by a call that never got an answer. `configKnown:false`
    // is what stops the view attributing a failed read to the config.
    return {
      ...unavailableIdentityVM(),
      available: true,
      configKnown: false,
      loadError: { code: res.code, message: res.message },
    };
  }
  return _shapeIdentity(res.identity);
}

/**
 * The signed-in account's active memberships.
 * `{ ok: true, memberships: [] }` is "this account belongs to no org" — the
 * bootstrap branch's precondition — and is never conflated with a failure.
 */
export async function loadMemberships() {
  const res = await _call('memberships');
  if (!res.ok) return res;
  const rows = Array.isArray(res.memberships) ? res.memberships : [];
  return {
    ok: true,
    memberships: rows.map((m) => ({
      orgId: (m && m.orgId) || null,
      orgName: (m && typeof m.orgName === 'string') ? m.orgName : null,
      orgSlug: (m && typeof m.orgSlug === 'string') ? m.orgSlug : null,
      role: (m && typeof m.role === 'string') ? m.role : null,
      status: (m && typeof m.status === 'string') ? m.status : null,
      joinedAt: (m && typeof m.joinedAt === 'string') ? m.joinedAt : null,
    })).filter((m) => !!m.orgId),
  };
}

/** The org's device roster as the CLOUD sees it — the writer authority (R5). */
export async function loadDevices() {
  const res = await _call('devices');
  if (!res.ok) return res;
  const rows = Array.isArray(res.devices) ? res.devices : [];
  return {
    ok: true,
    devices: rows.map((d) => ({
      deviceRowId: (d && d.deviceRowId) || null,
      // FU-SY-8: the OWNING account of this device row. Copied by name like
      // every other field. It is what lets the Team surface group an org's
      // devices by teammate and name a target for `team:cloud:member:revoke` —
      // `identity:memberships` is scoped to the caller's own rows, so this is
      // the only identifier this device may read for anyone else. It is an
      // opaque uuid, not a credential and not an email.
      userId: (d && typeof d.userId === 'string') ? d.userId : null,
      installId: (d && typeof d.installId === 'string') ? d.installId : null,
      deviceLabel: (d && typeof d.deviceLabel === 'string') ? d.deviceLabel : null,
      // A teammate's enrolment can carry an unbounded platform string (the
      // cloud stores it as sent); clip it so a row stays one readable line.
      platform: (d && typeof d.platform === 'string') ? d.platform.slice(0, 64) : null,
      lastSeenAt: (d && typeof d.lastSeenAt === 'string') ? d.lastSeenAt : null,
      revokedAt: (d && typeof d.revokedAt === 'string') ? d.revokedAt : null,
      isWriter: !!(d && d.isWriter),
    })).filter((d) => !!d.deviceRowId),
  };
}

// ── The master switch ───────────────────────────────────────────────────────

/**
 * The settings key that is the in-app sync master switch. Mirrors
 * `INAPP_SYNC_SETTING_KEY` in electron/ipc-handlers.js, and
 * tests/inapp-sync-enable-switch.test.js asserts the two agree — a renamed key
 * on one side would otherwise produce a control that writes a setting nothing
 * reads.
 */
export const INAPP_SYNC_SETTING_KEY = 'inappSyncEnabled';

/**
 * Turn the in-app sync surface on or off for THIS Mac.
 *
 * THE ONE SETTINGS WRITE THIS ADAPTER MAKES, and it goes through the ordinary
 * validated patch channel — `electron/shared/validate.js` allow-lists the key
 * with a strict boolean check, so a non-boolean is refused by the main process
 * rather than normalized into something truthy. `on === true` here is belt to
 * that braces: the renderer never sends a shape the validator would have to
 * reject.
 *
 * WHAT IT DOES NOT DO. It does not sign this Mac in, it does not join an
 * organization, and it does not make this Mac an evidence writer. It decides
 * whether the identity and sync channels answer at all. The Account section's
 * copy says exactly that, because a switch that reads as "start syncing" would
 * be promising something only a sign-in can deliver.
 *
 * Refusals are values, like every other call in this module.
 *
 * @param {boolean} on
 * @returns {Promise<{ok: true} | {ok: false, code: string, message: string}>}
 */
export async function setInappSyncEnabled(on) {
  const api = globalThis.window?.api;
  const settings = api && api.settings;
  if (!settings || typeof settings.patch !== 'function') {
    return { ok: false, code: 'E_SETTINGS_API_UNAVAILABLE', message: 'This build cannot change settings from here.' };
  }
  let res;
  try {
    res = await settings.patch({ [INAPP_SYNC_SETTING_KEY]: on === true });
  } catch (err) {
    return {
      ok: false,
      code: (err && typeof err.code === 'string' && err.code) || 'E_SETTINGS_PATCH_FAILED',
      message: (err && typeof err.message === 'string' && err.message) || 'Could not save that setting.',
    };
  }
  // `{ success: false, error, code }` is the settings channel's refusal shape
  // (electron/ipc-handlers.js's SETTINGS.PATCH handler). An absent envelope is
  // NOT treated as success — a call that answered nothing proves nothing.
  if (!res || typeof res !== 'object' || res.success !== true) {
    return {
      ok: false,
      code: (res && typeof res.code === 'string' && res.code) || 'E_SETTINGS_PATCH_FAILED',
      message: (res && typeof res.error === 'string' && res.error) || 'Could not save that setting.',
    };
  }
  return { ok: true };
}

// ── Commands ────────────────────────────────────────────────────────────────

/**
 * Sign in. The credential is passed straight through and never retained here.
 * The renderer never receives a token in return — only the refreshed VM.
 */
export async function signIn({ email, password }) {
  const res = await _call('signIn', { email, password });
  if (!res.ok) return res;
  return { ok: true, identity: _shapeIdentity(res.identity) };
}

export async function signOut() {
  const res = await _call('signOut');
  if (!res.ok) return res;
  return { ok: true, identity: _shapeIdentity(res.identity) };
}

/**
 * Establish the cloud identity: pin an existing membership (`orgId`) or
 * bootstrap a new org (`orgName`). Bootstrapping is authorized by the CLOUD's
 * own allowlist — a non-allowlisted account gets `E_ORG_BOOTSTRAP_FORBIDDEN`
 * back, which the view renders verbatim rather than hiding.
 */
export async function establishIdentity({ orgId = null, orgName = null, orgSlug = null, deviceLabel = null, createNew = false } = {}) {
  const payload = {};
  if (orgId) payload.orgId = orgId;
  if (orgName) payload.orgName = orgName;
  if (orgSlug) payload.orgSlug = orgSlug;
  if (deviceLabel) payload.deviceLabel = deviceLabel;
  // Sent only when the caller MEANT a second organization, and only ever as a
  // strict boolean — an absent key and `false` must stay indistinguishable to
  // the channel, so the ordinary bootstrap keeps its existing wire shape.
  if (createNew === true) payload.createNew = true;
  const res = await _call('establish', payload);
  if (!res.ok) return res;
  return {
    ok: true,
    changed: res.changed === true,
    reason: typeof res.reason === 'string' ? res.reason : null,
  };
}

/**
 * Move (or clear) the evidence-writer designation.
 * The LOCAL derived cache is refreshed by the main process, not here (R5/R10):
 * this adapter renders what the channel returns and re-reads the VM afterwards.
 */
export async function setWriterDevice({ deviceRowId, on = true }) {
  const res = await _call('writerSet', { deviceRowId, on });
  if (!res.ok) return res;
  return { ok: true, changed: res.changed === true, isWriter: res.isWriter === true, handoffPublish: handoffPublishOf(res.handoffPublish) };
}

/**
 * FU-BOOT (fix16 w-ipc critic F2): the publish main ran before the writer
 * moved. { status: 'ok'|'skipped'|'error'|'timeout', code } or null.
 */
export function handoffPublishOf(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return null;
  const status = ['ok', 'skipped', 'error', 'timeout'].includes(h.status) ? h.status : null;
  if (!status) return null;
  return { status, code: typeof h.code === 'string' && h.code ? h.code : null };
}

/** True when this Mac's newest captures did not reach the team before the writer moved. */
export function handoffPublishFailed(h) {
  const n = handoffPublishOf(h);
  return !!(n && (n.status === 'error' || n.status === 'timeout'));
}

/** The words for a hand-off whose publish failed or timed out. */
export const HANDOFF_HELD_TEXT = 'This Mac’s newest captures didn’t reach the team and are held here.';

/** Re-read the CLOUD roster and let the main process rewrite its own cache. */
export async function refreshWriterDesignation() {
  const res = await _call('writerRefresh');
  if (!res.ok) return res;
  return { ok: true, changed: res.changed === true, isWriter: res.isWriter === true };
}

/**
 * Delete the superseded legacy pairing entry, once the new identity is green.
 * The main process refuses while it is not green — that refusal is a value here
 * (`verified: false` with a reason), never a silent success.
 */
export async function finalizeLegacyMigration() {
  const res = await _call('migrate');
  if (!res.ok) return res;
  return {
    ok: true,
    legacyPresent: res.legacyPresent === true,
    legacyDeleted: res.legacyDeleted === true,
    verified: res.verified === true,
    reason: typeof res.reason === 'string' ? res.reason : null,
  };
}
