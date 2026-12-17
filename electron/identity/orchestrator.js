'use strict';

// THE IN-APP CLOUD IDENTITY ORCHESTRATION (U1).
//
// Sign in → discover membership → bootstrap (if first-run owner) → enrol this
// device → derive the writer designation → persist `('team','cloudIdentity')` →
// migrate a legacy pairing away. This is the whole of "make an app instance mint
// a valid sync identity against staging with zero hand-edited files".
//
// ── WHAT THIS MODULE DOES NOT DO ─────────────────────────────────────────────
//
// It does not change how the sync engine DERIVES its wiring. `resolveSyncWiring`
// (electron/v2/sync/sync-identity.js) and `resolveDeviceRole`
// (electron/v2/sync/outbox-preflight.js) are byte-stable and stay that way: U1
// changes what the three sources CONTAIN, never the derivation. Every coherence
// property below is therefore asserted THROUGH those two functions rather than
// by eye — a test that compares strings itself would pass while the app resolved
// pull-only.
//
// It does not create the auth entry. Sign-in routes through
// `teamController.signIn`, which is `_requireEncryption()` →
// `sb.auth.signInWithPassword` → `cloudSession.beginSignIn().adopt(...)` — the
// documented ONLY way `('team','authSession')` is created, with its generation
// and sequence guards. A direct `setEntry('team','authSession', …)` from here
// would be writing outside the chain that owns it, and both directions of that
// boundary have already been reproduced as real defects.
//
// It does not own tokens. It asks the ONE shared cloud session for one.
//
// ── R5: THE TWO WRITER AUTHORITIES, AND WHY THE CACHE IS SHAPED LIKE THIS ────
//
// The cloud decides who may publish, keyed on `devices.install_id`
// (`sync_authz.is_evidence_writer`). The LOCAL role decision is
// `resolveDeviceRole`, which compares `deviceId === adminWriterDeviceId`
// EXACTLY and never consults `installId` at all. So:
//
//   settings.syncAdminWriterDeviceId := my LOCAL mesh deviceId  ⟸ my cloud row
//                                       (never my install id)      is the writer
//   settings.syncAdminWriterDeviceId := null                    ⟸ otherwise
//
// Writing the INSTALL id into that setting is the intuitive fix and it is the
// trap: the local comparison then fails, push skips as pull-only, and NOTHING
// turns red. Writing null is fail-closed and correct — an absent designation
// promotes nobody, and every device still pulls.
//
// FRESH INSTALLS mint their mesh identity with `deviceId := installId`, which
// unifies the two id spaces going forward and is the same relationship the
// two-instance harness already models. EXISTING installs (Mac A) keep their mesh
// device id; the designation names that id, not the install id.

const { resolveSyncWiring } = require('../v2/sync/sync-identity');
const { IDENTITY_ERROR_CODES, identityError, IdentityError } = require('./errors');
const identityStore = require('./identity-store');
const defaultRpc = require('./cloud-rpc');
const { judgeSyncOutcome } = require('./sync-verdict');

const LEGACY_NAMESPACE = 'team';
const LEGACY_ENTRY = 'session';

const DEFAULT_DEVICE_LABEL = 'This device';

function _str(value) {
  return (typeof value === 'string' && value !== '') ? value : null;
}

function _isIdentityError(err) {
  return !!(err && (err instanceof IdentityError || typeof err.code === 'string'));
}

/**
 * Run a writer-change hook, bounded: it resolves after the hook settles or after
 * `timeoutMs`, whichever comes first, and never throws. Shared with the
 * TEAM_CLOUD.DEVICE_SET_WRITER handler (electron/ipc-handlers.js), which moves
 * the writer without going through this orchestrator.
 *
 * Resolves with the outcome, so a failed hand-off publish is reported rather
 * than swallowed (the move itself still goes ahead):
 *   { status: 'ok' }                      the hook settled without an error
 *   { status: 'skipped', reason }         the hook said there was nothing to do
 *   { status: 'error', code }             it threw, or answered status 'error'
 *   { status: 'timeout' }                 it did not settle within `timeoutMs`
 *   null                                  no hook was given
 * Anything other than ok / skipped is logged as a warning through `opts.log`.
 */
async function boundedWriterHook(fn, arg, timeoutMs = 45 * 1000, opts = {}) {
  if (typeof fn !== 'function') return null;
  const log = opts && opts.log;
  const label = (opts && opts.label) || 'writer-change hook';
  let t = null;
  const TIMEOUT = Symbol('timeout');
  const settled = await Promise.race([
    Promise.resolve().then(() => fn(arg)).then(
      (value) => ({ value }),
      (err) => ({ error: err || new Error('hook failed') }),
    ),
    new Promise((res) => { t = setTimeout(() => res(TIMEOUT), timeoutMs); if (t && typeof t.unref === 'function') t.unref(); }),
  ]);
  if (t) clearTimeout(t);
  let outcome;
  if (settled === TIMEOUT) {
    outcome = { status: 'timeout' };
  } else if (settled.error) {
    const code = typeof settled.error.code === 'string' && settled.error.code ? settled.error.code : 'E_WRITER_HOOK_FAILED';
    outcome = { status: 'error', code };
  } else {
    const v = settled.value;
    if (v && typeof v === 'object' && v.status === 'error') {
      outcome = { status: 'error', code: (typeof v.code === 'string' && v.code) || 'E_WRITER_HOOK_FAILED' };
    } else if (v && typeof v === 'object' && v.status === 'skipped') {
      outcome = { status: 'skipped', reason: typeof v.reason === 'string' ? v.reason : null };
    } else {
      outcome = { status: 'ok' };
    }
  }
  if (outcome.status !== 'ok' && outcome.status !== 'skipped' && log && typeof log.warn === 'function') {
    try { log.warn(`[identity] ${label} ${outcome.status}${outcome.code ? ` (${outcome.code})` : ''}`); } catch (_) { /* logging never breaks a move */ }
  }
  return outcome;
}

/**
 * Build the identity orchestrator.
 *
 * Every impure edge is injected so the whole flow is testable in plain node:
 * the stores, the shared cloud session, the config authority, the RPC client and
 * the clock. Nothing is reached for through a module-level singleton.
 *
 * @param {object} deps
 * @param {object} deps.secretStore
 * @param {object} deps.settingsStore     { loadSettings, savePartialSettings }
 * @param {object} deps.deviceKeyStore    { getIdentity, setIdentity, isAvailable }
 * @param {object} deps.cloudSession      the ONE shared instance (R7)
 * @param {Function} deps.describeConfig  () → relay config description
 * @param {Function} deps.getAccessToken  async () → access token
 * @param {object} [deps.teamController]  the sanctioned sign-in chain
 * @param {object} [deps.rpc]             defaults to ./cloud-rpc
 * @param {Function} [deps.generateDeviceKeys]
 * @param {Function} [deps.randomUUID]
 * @param {Function} [deps.now]
 * @param {Function} [deps.fetchImpl]
 * @param {string} [deps.appVersion]
 * @param {string} [deps.platform]
 * @param {Function} [deps.beforeWriterChange] async ({ deviceRowId, on }) — runs
 *        before a writer move (the edition host publishes what this Mac holds);
 *        its failure never blocks the move.
 * @param {Function} [deps.afterWriterChange]  async () — runs after a successful
 *        move (the edition host re-asks the server for this Mac's role now).
 * @param {number}   [deps.writerHookTimeoutMs] bound on each hook (default 45 s).
 */
function createIdentityOrchestrator(deps = {}) {
  const {
    secretStore = null,
    settingsStore = null,
    deviceKeyStore = null,
    cloudSession = null,
    describeConfig = null,
    getAccessToken = null,
    teamController = null,
    rpc = defaultRpc,
    generateDeviceKeys = null,
    randomUUID = null,
    now = () => new Date(),
    fetchImpl = null,
    appVersion = null,
    platform = process.platform,
    beforeWriterChange = null,
    afterWriterChange = null,
    writerHookTimeoutMs = 45 * 1000,
    log = null,
    computerName = null,
  } = deps;

  function _warn(...args) {
    try { if (log && typeof log.warn === 'function') log.warn(...args); } catch (_) { /* never throw from logging */ }
  }

  // The base64url ed25519 public key of THIS Mac's device identity, or null.
  function _localSignPub() {
    const id = _deviceIdentity();
    return id && typeof id.signPub === 'string' && id.signPub ? id.signPub : null;
  }

  // A label teammates can tell apart ("Alec's MacBook Pro"), not "This device".
  function _defaultLabel() {
    try {
      const n = typeof computerName === 'function' ? computerName() : computerName;
      if (_str(n)) return _str(n).slice(0, 80);
    } catch (_) { /* fall through */ }
    return DEFAULT_DEVICE_LABEL;
  }

  // fix16 sync-role (critic C2): a writer-change hook is bounded. A slow or hung
  // publish never freezes the move; the reader-side demotion hold still keeps
  // any rows that did not make it out.
  function _boundedHook(fn, arg, label) {
    return boundedWriterHook(fn, arg, writerHookTimeoutMs, { log, label });
  }

  const _uuid = typeof randomUUID === 'function'
    ? randomUUID
    : () => require('node:crypto').randomUUID();

  const _keys = typeof generateDeviceKeys === 'function'
    ? generateDeviceKeys
    // FU-SY-4 survivor: the key generator moved to electron/shared/device-crypto.js
    // when electron/mesh/** was excised. Same function, sanctioned address.
    : (label) => require('../shared/device-crypto').generateDeviceKeys(label);

  function _isoNow() {
    try { return now().toISOString(); } catch (_) { return new Date().toISOString(); }
  }

  function _loadSettings() {
    try {
      const s = settingsStore && typeof settingsStore.loadSettings === 'function'
        ? settingsStore.loadSettings()
        : null;
      return (s && typeof s === 'object') ? s : {};
    } catch (_) {
      return {};
    }
  }

  async function _saveSettings(patch) {
    if (!settingsStore || typeof settingsStore.savePartialSettings !== 'function') {
      throw identityError(
        IDENTITY_ERROR_CODES.STORE_UNAVAILABLE,
        'the settings store is unavailable; the sync identity cannot be persisted',
      );
    }
    // MAIN-PROCESS WRITE, DELIBERATELY. `syncInstallId` and
    // `syncAdminWriterDeviceId` are NOT in `ALLOWED_SETTINGS_KEYS` and must
    // never be: the absence is a privilege boundary — a renderer may not name
    // its own install id or promote itself to writer. `savePartialSettings`
    // performs no key validation of its own (validation is the IPC layer's job),
    // which is exactly why a main-process caller can write them and the
    // `settings:patch` channel cannot.
    return settingsStore.savePartialSettings(patch);
  }

  function _deviceIdentity() {
    try {
      return (deviceKeyStore && typeof deviceKeyStore.getIdentity === 'function')
        ? deviceKeyStore.getIdentity()
        : null;
    } catch (_) {
      return null;
    }
  }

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
      throw identityError(
        IDENTITY_ERROR_CODES.CONFIG_REFUSED,
        `the relay configuration is not usable${cfg && cfg.reason ? ` (reason: ${cfg.reason})` : ''}`,
      );
    }
    return cfg;
  }

  async function _requireToken() {
    if (typeof getAccessToken !== 'function') {
      throw identityError(IDENTITY_ERROR_CODES.NO_SESSION, 'no access-token supplier is wired');
    }
    let token;
    try {
      token = await getAccessToken();
    } catch (err) {
      throw identityError(
        IDENTITY_ERROR_CODES.NO_SESSION,
        (err && err.message) || 'no cloud session; sign in first',
      );
    }
    if (typeof token !== 'string' || token === '') {
      throw identityError(IDENTITY_ERROR_CODES.NO_SESSION, 'no cloud session; sign in first');
    }
    return token;
  }

  // The signed-in subject, read from the cloud session's REDACTED describe().
  // That surface carries `email`, `userId` and `signedInAt` and no token by
  // construction, so this function cannot become a token reader by accident.
  function _subject() {
    try {
      const d = (cloudSession && typeof cloudSession.describe === 'function')
        ? cloudSession.describe()
        : null;
      if (!d || !d.hasSession) return null;
      return { uid: _str(d.userId), email: _str(d.email), signedInAt: _str(d.signedInAt) };
    } catch (_) {
      return null;
    }
  }

  function _requireSubject() {
    const subject = _subject();
    if (!subject || !subject.uid) {
      throw identityError(
        IDENTITY_ERROR_CODES.NO_SESSION,
        'no signed-in cloud account; sign in before establishing an identity',
      );
    }
    return subject;
  }

  // -------------------------------------------------------------------------
  // Sign-in — the SANCTIONED chain, called rather than reimplemented.
  // -------------------------------------------------------------------------
  async function signIn({ email, password } = {}) {
    if (!teamController || typeof teamController.signIn !== 'function') {
      throw identityError(
        IDENTITY_ERROR_CODES.STORE_UNAVAILABLE,
        'the sign-in chain is unavailable in this process',
      );
    }
    await teamController.signIn({ email, password });
    return describe();
  }

  async function signOut() {
    // Order matters: drop the derived cache and the identity entry FIRST, so a
    // process that dies mid-sign-out never leaves an identity pointing at a
    // session that is already gone. The auth entry is cleared by the controller
    // through the cloud session's own chain — never from here.
    await identityStore.clearIdentity(secretStore);
    try {
      await _saveSettings({ syncAdminWriterDeviceId: null });
    } catch (_) { /* the identity is already gone; a settings failure is not fatal */ }
    if (teamController && typeof teamController.signOut === 'function') {
      await teamController.signOut();
    }
    return describe();
  }

  // -------------------------------------------------------------------------
  // Membership discovery
  // -------------------------------------------------------------------------
  async function listMemberships() {
    const config = _requireConfig();
    const token = await _requireToken();
    const subject = _requireSubject();
    return rpc.listMemberships({ config, token, userId: subject.uid, fetchImpl });
  }

  async function listOrgDevices(orgId = null) {
    const config = _requireConfig();
    const token = await _requireToken();
    const target = _str(orgId) || (identityStore.readIdentity(secretStore) || {}).orgId || null;
    if (!target) {
      throw identityError(IDENTITY_ERROR_CODES.ORG_UNRESOLVED, 'no org to list devices for');
    }
    return rpc.listDevices({ config, token, orgId: target, fetchImpl });
  }

  // -------------------------------------------------------------------------
  // The mesh device identity.
  //
  // An EXISTING identity is never regenerated: its key material is the mesh
  // identity that `installId` falls back to and that a paired fleet knows this
  // device by. A FRESH one is minted with `deviceId := installId` (R5).
  // -------------------------------------------------------------------------
  async function _ensureDeviceIdentity(installId, deviceLabel) {
    const existing = _deviceIdentity();
    if (existing && _str(existing.deviceId)) {
      return { deviceId: existing.deviceId, minted: false };
    }
    if (!deviceKeyStore || typeof deviceKeyStore.setIdentity !== 'function') {
      throw identityError(
        IDENTITY_ERROR_CODES.STORE_UNAVAILABLE,
        'the device key store is unavailable; a device identity cannot be minted',
      );
    }
    const minted = _keys(deviceLabel || DEFAULT_DEVICE_LABEL);
    // ID-SPACE UNIFICATION (R5). The generator mints its own random deviceId;
    // overriding it with the install id is what makes `resolveDeviceRole`'s exact
    // comparison and the cloud's install-id-keyed authority agree on a fresh
    // install without either of them changing.
    minted.deviceId = installId;
    await deviceKeyStore.setIdentity(minted);
    return { deviceId: installId, minted: true };
  }

  // -------------------------------------------------------------------------
  // Enrolment, with the ONE sanctioned install-id re-mint (R11).
  //
  // `install_id` is GLOBALLY unique. Mac A's hand-edited id is still bound to
  // the untouched proof org, so enrolling it into the real org is a typed
  // refusal by construction — and the correct response is to mint a fresh id,
  // not to steal the row. Exactly one retry: a second collision on a
  // freshly-minted UUID is not a collision, it is a defect, and it must surface.
  // -------------------------------------------------------------------------
  async function _enrolWithFreshIdOnCollision({ config, token, orgId, installId, deviceLabel, mintedThisCall }) {
    try {
      const enrolled = await rpc.callDeviceEnroll({
        config, token, orgId, installId, deviceLabel, platform, appVersion, publicKey: _localSignPub(), fetchImpl,
      });
      return { enrolled, installId, reminted: false };
    } catch (err) {
      const taken = _isIdentityError(err) && err.code === IDENTITY_ERROR_CODES.INSTALL_TAKEN;
      if (!taken || mintedThisCall) throw err;
      const fresh = _uuid();
      const enrolled = await rpc.callDeviceEnroll({
        config, token, orgId, installId: fresh, deviceLabel, platform, appVersion, fetchImpl,
      });
      return { enrolled, installId: fresh, reminted: true };
    }
  }

  function _resolveTargetOrg({ memberships, requestedOrgId, orgName, createNew = false }) {
    const requested = _str(requestedOrgId);

    // EXPLICIT "create a new organization" INTENT.
    //
    // Without this flag, bootstrap was reachable only from a zero-membership
    // account, which made "I already run one org and want a second" impossible
    // to express. The flag is deliberately explicit rather than inferred from
    // "orgName that matches nothing": inference is what turns a typo into a
    // duplicate tenant. The server still owns idempotency — org_bootstrap's
    // GATE 4 refuses E_ORG_ALREADY_BOOTSTRAPPED on (owner, lower(name)) — so a
    // double-click cannot make two orgs even though this branch allows the call.
    if (createNew === true) {
      if (requested) {
        throw identityError(
          IDENTITY_ERROR_CODES.INVALID_REQUEST,
          'choose either an existing org or a new one, not both',
        );
      }
      if (!_str(orgName)) {
        throw identityError(
          IDENTITY_ERROR_CODES.INVALID_REQUEST,
          'a name is required to create a new org',
        );
      }
      return { orgId: null, membership: null, needsBootstrap: true };
    }

    if (requested) {
      const match = memberships.find((m) => m.orgId === requested);
      if (match) return { orgId: requested, membership: match, needsBootstrap: false };
      // A requested org the caller is not a member of is NOT a bootstrap
      // instruction: bootstrap creates a NEW org and would silently make a
      // second one under a name the caller already used.
      throw identityError(
        IDENTITY_ERROR_CODES.NO_MEMBERSHIP,
        `no active membership in org ${requested}`,
      );
    }
    if (memberships.length === 1) {
      return { orgId: memberships[0].orgId, membership: memberships[0], needsBootstrap: false };
    }
    if (memberships.length === 0) {
      if (!_str(orgName)) {
        throw identityError(
          IDENTITY_ERROR_CODES.NO_MEMBERSHIP,
          'this account belongs to no org yet; supply an org name to bootstrap one',
        );
      }
      return { orgId: null, membership: null, needsBootstrap: true };
    }
    // MULTIPLE MEMBERSHIPS => the caller must choose. Picking the first would be
    // a guessed identity match, and a wrong org binds this device's evidence to
    // the wrong tenant.
    throw identityError(
      IDENTITY_ERROR_CODES.ORG_UNRESOLVED,
      'this account belongs to more than one org; choose which one this device syncs with',
      { memberships },
    );
  }

  /**
   * Is the persisted identity already the live one? Used for the strict-no-op
   * launch path: an already-established profile must not rewrite its session
   * entry or churn its settings on every boot.
   */
  function _alreadyEstablished(current, requestedOrgId) {
    if (!identityStore.isComplete(current)) return false;
    const requested = _str(requestedOrgId);
    if (requested && requested !== current.orgId) return false;
    const settings = _loadSettings();
    if (_str(settings.syncInstallId) !== current.installId) return false;
    const identity = _deviceIdentity();
    if (!identity || !_str(identity.deviceId)) return false;
    const subject = _subject();
    if (subject && subject.uid && subject.uid !== current.uid) return false;
    return true;
  }

  /**
   * ESTABLISH THE IDENTITY. The whole flow, once.
   *
   * @param {object} [opts]
   * @param {string} [opts.orgId]        pin an existing membership
   * @param {string} [opts.orgName]      bootstrap this org when there is none
   * @param {boolean} [opts.createNew=false] EXPLICITLY create a new org under this
   *        account, even when it already has memberships. Requires `orgName`;
   *        contradictory with `orgId`. Also defeats the strict no-op.
   * @param {string} [opts.orgSlug]
   * @param {string} [opts.deviceLabel]
   * @param {boolean} [opts.force=false]         re-run even when already established
   *
   * ESTABLISHMENT NEVER DELETES THE LEGACY ENTRY. It is the step that makes the
   * new identity EXIST; whether that identity actually WORKS is a question only
   * a completed sync cycle can answer, and `finalizeLegacyMigration` is where
   * that answer is required. See that function's header for why the split is
   * not merely tidiness.
   */
  async function establishIdentity(opts = {}) {
    const {
      orgId: requestedOrgId = null,
      orgName = null,
      orgSlug = null,
      deviceLabel = null,
      force = false,
      createNew = false,
    } = opts || {};

    const current = identityStore.readIdentity(secretStore);

    // STRICT NO-OP (R6/C5). The launch migration runs on EVERY boot, so an
    // already-established profile must reach this line and stop: no network
    // call, no `setEntry`, no `savePartialSettings`, and no deletion.
    // `createNew` defeats the no-op for the same reason `force` does: the whole
    // point of the intent is that this device ALREADY has a working identity and
    // the operator wants a second org anyway. Letting the strict no-op win here
    // would make the feature silently do nothing for exactly its target case.
    if (!force && createNew !== true && _alreadyEstablished(current, requestedOrgId)) {
      return {
        changed: false,
        reason: 'already-established',
        identity: current,
        legacy: describeLegacy(),
        wiring: describeWiring(),
      };
    }

    const config = _requireConfig();
    const token = await _requireToken();
    const subject = _requireSubject();

    const memberships = await rpc.listMemberships({
      config, token, userId: subject.uid, fetchImpl,
    });

    const target = _resolveTargetOrg({ memberships, requestedOrgId, orgName, createNew });

    let orgId = target.orgId;
    let bootstrapped = null;
    if (target.needsBootstrap) {
      bootstrapped = await rpc.callOrgBootstrap({
        config, token, orgName, orgSlug, fetchImpl,
      });
      orgId = bootstrapped.orgId;
    }

    // The install id: reuse the persisted one, mint when absent. Minting FIRST
    // is load-bearing — `install_id` is the devices row key, so it has to exist
    // before enrolment rather than being derived from the answer.
    //
    // THE IDENTITY ENTRY IS CONSULTED AS A FALLBACK, and it is the authority, so
    // this is a promotion rather than a guess. It matters for exactly one shape:
    // a previous run that wrote the entry and then failed before the derived
    // settings cache landed. Without this the re-run would mint a SECOND install
    // id and enrol a second device row against the same Mac — a re-run that
    // "succeeds" by creating a duplicate is not idempotence.
    const settings = _loadSettings();
    const persistedInstallId = _str(settings.syncInstallId)
      || (current ? _str(current.installId) : null);
    const mintedThisCall = !persistedInstallId;
    let installId = persistedInstallId || _uuid();

    const label = _str(deviceLabel) || _str(settings.deviceLabel) || _defaultLabel();

    const enrolment = await _enrolWithFreshIdOnCollision({
      config, token, orgId, installId, deviceLabel: label, mintedThisCall,
    });
    installId = enrolment.installId;
    const enrolled = enrolment.enrolled;

    // The mesh device identity is ensured AFTER the install id is final, so a
    // fresh install mints `deviceId := installId` against the id that was
    // actually accepted rather than against one the cloud refused.
    const device = await _ensureDeviceIdentity(installId, label);

    // The server only lets a device capture streaming or publish once it holds
    // that device's signing key (sync_authz.can_capture_streaming). A freshly
    // minted identity did not exist at enrolment time, so register it now.
    // Idempotent: device_enroll refreshes the same (org, user, install) row.
    if (device.minted) {
      const signPub = _localSignPub();
      if (signPub) {
        try {
          await rpc.callDeviceEnroll({
            config, token, orgId, installId, deviceLabel: label, platform, appVersion, publicKey: signPub, fetchImpl,
          });
        } catch (err) {
          _warn('[identity] signing key registration failed', err && err.code);
        }
      }
    }

    // R5: the cloud's answer, cached locally in the id space the LOCAL role
    // decision uses. `enrolled.evidenceWriter` is this device's own row as the
    // enrolment transaction left it, so the cache can never be a stale read of
    // somebody else's designation.
    const designation = enrolled.evidenceWriter ? device.deviceId : null;

    // ── PERSISTENCE ORDER IS THE AUTHORITY ORDER ─────────────────────────────
    //
    // The identity ENTRY goes first because it is what makes this device wired:
    // `resolveSyncWiring` takes `orgId` from it and from nowhere else. The
    // settings are a DERIVED CACHE of the cloud's answer — `syncInstallId` is
    // already in the entry, and `syncAdminWriterDeviceId` is a re-derivable read
    // of `devices.evidence_writer_at` that `refreshWriterDesignation()` rebuilds
    // from the cloud on demand.
    //
    // So the two possible mid-flight failures are no longer symmetric, and that
    // is the whole point:
    //
    //   entry fails    → nothing local was written at all. The cloud row exists
    //                    (enrolment is idempotent for the same key), and a
    //                    re-run reaches the same end state.
    //   settings fail  → the entry exists and is authoritative; the re-run finds
    //                    it, reuses its install id rather than minting a second
    //                    one, and repairs the cache.
    //
    // The order it replaces did the opposite: it wrote the cache first, so a
    // failed entry write left a device that had CONSUMED an install id and
    // promoted itself to writer in `settings.json` while owning no identity at
    // all — a profile the app cannot see and cannot repair by re-running,
    // because `_alreadyEstablished` reads the entry that is not there.
    const record = await identityStore.writeIdentity(secretStore, {
      orgId,
      uid: subject.uid,
      email: subject.email,
      installId,
      deviceRowId: enrolled.deviceId,
      signedInAt: subject.signedInAt || _isoNow(),
    });

    await _saveSettings({
      syncInstallId: installId,
      syncAdminWriterDeviceId: designation,
    });

    // R6: the legacy pairing entry is NOT swept here. It is deleted only by
    // `finalizeLegacyMigration`, and only against a genuinely green sync run.
    const legacy = describeLegacy();

    return {
      changed: true,
      reason: bootstrapped ? 'bootstrapped' : 'joined',
      identity: record,
      bootstrapped,
      device: {
        deviceRowId: enrolled.deviceId,
        deviceId: device.deviceId,
        installId,
        minted: device.minted,
        reminted: enrolment.reminted,
        isWriter: enrolled.evidenceWriter,
      },
      legacy,
      wiring: describeWiring(),
    };
  }

  /**
   * Re-read the CLOUD roster and rewrite the local derived cache (R5).
   *
   * Called after a designation change and whenever the identity surface loads
   * with a token in hand. The cloud is the authority in both directions: if my
   * row lost the flag, the cache goes back to null and this device falls back to
   * pull-only on the next driver rebuild.
   */
  /**
   * Make the server's row for THIS Mac complete: its signing key (without it
   * the server refuses every capture lease and publish, E_LEASE_NOT_PERMITTED),
   * a label teammates can tell apart, and the running app version. Runs at
   * launch and before a publish; a no-op when the row is already right.
   *
   * Never un-revokes: device_enroll clears revoked_at, so a row this Mac
   * cannot find, or one that was revoked, is left alone.
   */
  async function ensureDeviceRegistration() {
    const identity = identityStore.readIdentity(secretStore);
    if (!identityStore.isComplete(identity)) return { ok: false, reason: 'not-established' };
    const signPub = _localSignPub();
    if (!signPub) return { ok: false, reason: 'no-local-key' };
    const config = _requireConfig();
    const token = await _requireToken();
    const devices = await rpc.listDevices({ config, token, orgId: identity.orgId, fetchImpl });
    const mine = devices.find((d) => d.installId === identity.installId) || null;
    if (!mine) return { ok: false, reason: 'no-device-row' };
    if (mine.revokedAt) return { ok: false, reason: 'revoked' };
    const settings = _loadSettings();
    const current = _str(mine.deviceLabel);
    const wanted = _str(settings.deviceLabel)
      || ((!current || current === DEFAULT_DEVICE_LABEL) ? _defaultLabel() : current);
    const needs = !mine.hasPublicKey
      || wanted !== current
      || (_str(appVersion) && _str(appVersion) !== _str(mine.appVersion));
    if (!needs) return { ok: true, changed: false };
    await rpc.callDeviceEnroll({
      config, token, orgId: identity.orgId, installId: identity.installId,
      deviceLabel: wanted, platform, appVersion, publicKey: signPub, fetchImpl,
    });
    return { ok: true, changed: true, keyRegistered: !mine.hasPublicKey };
  }

  async function refreshWriterDesignation() {
    const identity = identityStore.readIdentity(secretStore);
    if (!identityStore.isComplete(identity)) {
      throw identityError(
        IDENTITY_ERROR_CODES.ORG_UNRESOLVED,
        'no established cloud identity to refresh the designation for',
      );
    }
    const config = _requireConfig();
    const token = await _requireToken();
    const devices = await rpc.listDevices({ config, token, orgId: identity.orgId, fetchImpl });
    const mine = devices.find((d) => d.installId === identity.installId) || null;
    const local = _deviceIdentity();
    const localDeviceId = local ? _str(local.deviceId) : null;
    const designation = (mine && mine.isWriter && localDeviceId) ? localDeviceId : null;

    const settings = _loadSettings();
    const changed = _str(settings.syncAdminWriterDeviceId) !== designation;
    if (changed) await _saveSettings({ syncAdminWriterDeviceId: designation });

    return {
      changed,
      isWriter: !!(mine && mine.isWriter),
      deviceRowId: mine ? mine.deviceRowId : null,
      adminWriterDeviceId: designation,
      devices,
      wiring: describeWiring(),
    };
  }

  /**
   * Move (or clear) the evidence-writer designation, cloud-first (R10).
   *
   * The target is VALIDATED against the cloud roster before the write, so a
   * caller cannot name a device row that is not in this org. Role enforcement
   * is the database's, not this function's — and only then is the local cache
   * refreshed from the cloud's new answer.
   *
   * ── THE TWO PATHS ARE NOT SYMMETRICAL, AND THAT IS THE FIX ─────────────────
   *
   * DESIGNATE (`on: true`) goes through 0008's `device_set_writer`, which
   * clears the incumbent and sets the target in ONE server transaction. This
   * function used to do that clearing itself, in a loop of PATCHes before a
   * final PATCH, and the two-instance proof recorded both consequences: a
   * promote-while-held collides with 0007's single-writer index and returns an
   * untyped HTTP 400, and the stand-down-then-promote workaround leaves the org
   * WRITER-LESS between the two calls. The loop is gone; the server does it.
   *
   * CLEAR (`on: false`) stays a direct column write, because 0008 has no
   * clear-only RPC — `device_set_writer` always ends with a designated writer.
   * See `cloud-rpc#clearEvidenceWriter`.
   */
  async function setWriterDevice({ deviceRowId, on = true } = {}) {
    const identity = identityStore.readIdentity(secretStore);
    if (!identityStore.isComplete(identity)) {
      throw identityError(
        IDENTITY_ERROR_CODES.ORG_UNRESOLVED,
        'no established cloud identity; establish one before changing the writer',
      );
    }
    const target = _str(deviceRowId);
    if (!target) {
      throw identityError(IDENTITY_ERROR_CODES.DEVICE_UNRESOLVED, 'a device row id is required');
    }
    const config = _requireConfig();
    const token = await _requireToken();

    const devices = await rpc.listDevices({ config, token, orgId: identity.orgId, fetchImpl });
    const match = devices.find((d) => d.deviceRowId === target) || null;
    if (!match) {
      throw identityError(
        IDENTITY_ERROR_CODES.DEVICE_UNRESOLVED,
        'that device is not in this org (or is not visible to this account)',
      );
    }
    if (on && match.revokedAt) {
      throw identityError(
        IDENTITY_ERROR_CODES.DEVICE_UNRESOLVED,
        'a revoked device cannot be the evidence writer',
      );
    }

    // SINGLE WRITER IS THE SERVER'S JOB. `device_set_writer` clears every other
    // designation in the org and sets this one inside a single transaction, so
    // there is no ordering for this function to get wrong and no window in
    // which the org has two writers or none.
    // fix16 sync-role (edition-read-r2-1): publish first, so the outgoing
    // writer's newest captures reach the team before it becomes a reader.
    // fix16 w-ipc (critic F2): the publish outcome rides on the result, so the
    // UI can say when this Mac's newest captures did not reach the team.
    let handoffPublish = null;
    if (typeof beforeWriterChange === 'function') {
      handoffPublish = await _boundedHook(beforeWriterChange, { deviceRowId: target, on }, 'publish before hand-off');
    }
    if (on) {
      await rpc.callDeviceSetWriter({
        config, token, orgId: identity.orgId, deviceRowId: target, fetchImpl,
      });
    } else {
      await rpc.clearEvidenceWriter({ config, token, deviceRowId: target, fetchImpl });
    }

    const result = await refreshWriterDesignation();
    if (typeof afterWriterChange === 'function') {
      await _boundedHook(afterWriterChange, undefined, 'role refresh after hand-off'); // the next beat catches up
    }
    return handoffPublish ? { ...result, handoffPublish } : result;
  }

  // -------------------------------------------------------------------------
  // THE MAC A MIGRATION (R6)
  //
  // EXPLICIT, IDEMPOTENT, AND NOT `unpair()`. `controller.unpair()` is the only
  // existing eraser of the legacy entry and it is the wrong primitive by a wide
  // margin: it calls `deviceKeyStore.clearAll()`, destroying the mesh identity
  // that `installId` falls back to and the DEKs a paired fleet needs — while
  // NOT clearing `syncInstallId` or `syncAdminWriterDeviceId`, so it leaves the
  // stale designation exactly where it was. The worst of both.
  //
  // The migration therefore SUPERSEDES rather than erases, in TWO steps that are
  // deliberately not one: `establishIdentity` writes the new entry and rewrites
  // the designation coherently and stops there, leaving the legacy entry exactly
  // where it was; `finalizeLegacyMigration` deletes it, and only against a sync
  // cycle that genuinely completed a half. Nothing here touches key material.
  // -------------------------------------------------------------------------

  /** The in-process green check: a complete identity that derives a full wiring. */
  function verifyIdentityGreen() {
    const identity = identityStore.readIdentity(secretStore);
    if (!identityStore.isComplete(identity)) {
      return { green: false, reason: IDENTITY_ERROR_CODES.NOT_VERIFIED, wiring: null };
    }
    const wiring = describeWiring();
    const green = !!(wiring.orgId && wiring.deviceId && wiring.installId
      && wiring.orgId === identity.orgId
      && wiring.installId === identity.installId);
    return { green, reason: green ? null : IDENTITY_ERROR_CODES.NOT_VERIFIED, wiring };
  }

  /** Is the legacy pairing entry still on disk? A read, never a write. */
  function _readLegacy() {
    try {
      return (secretStore && typeof secretStore.getEntry === 'function')
        ? secretStore.getEntry(LEGACY_NAMESPACE, LEGACY_ENTRY)
        : null;
    } catch (_) { return null; }
  }

  /** The legacy entry's state, reported without touching it. */
  function describeLegacy() {
    const present = !!_readLegacy();
    return {
      legacyPresent: present,
      legacyDeleted: false,
      verified: null,
      reason: present ? 'awaiting-green-sync' : 'nothing-to-migrate',
    };
  }

  /**
   * DELETE THE LEGACY `('team','session')` ENTRY — the explicit, idempotent
   * finalization step, and the ONLY thing in this module that deletes it.
   *
   * ── WHY THIS IS NOT PART OF ESTABLISHMENT (terra r1, F1) ──────────────────
   *
   * Deleting the legacy entry is IRREVERSIBLE from inside the app: nothing here
   * can write the retired-relay payload back, so the only recovery is the
   * owner's file-level backup. An irreversible step must therefore be paid for
   * with evidence, and `verifyIdentityGreen()` alone is not evidence — it is an
   * IN-PROCESS check that the three local sources agree with each other. Every
   * one of these passes it while the device syncs nothing at all:
   *
   *   • the org row was deleted server-side after the entry was written
   *   • the device row was revoked, so `is_evidence_writer` refuses every push
   *   • the access token is expired and every call comes back 401
   *   • the install id names a row in a DIFFERENT project than the config points at
   *
   * All four are locally coherent and remotely dead. The only check that
   * distinguishes them is a sync cycle that genuinely completed a half, which is
   * exactly what R6 means by "after runOnce() is green against the real org" and
   * what R15's acceptance requires — so this function requires the evidence.
   *
   * ── AND THE EVIDENCE MUST BE THE LATEST ATTEMPT (terra r2) ────────────────
   *
   * The evidence is an OUTCOME RECORD, not a summary. Judging a summary answers
   * "did that cycle work?" and stops there — so a green run followed by a
   * FAILING one still presented a green summary, and this function spent it. The
   * record closes that by carrying two things a summary cannot:
   *
   *   • the STATUS of the latest attempt, written on every path, so a failure
   *     refuses exactly as an absent record does;
   *   • the IDENTITY (`{orgId, installId}`) the attempt ran under, so a proof
   *     earned by a previous enrolment cannot be spent by a re-established one —
   *     re-enrolment mints a fresh install id against the SAME org, which an
   *     org-only check waves through.
   *
   * IDEMPOTENT in both directions: no legacy entry is 'nothing-to-migrate' (not
   * an error), and a second call after a successful delete finds nothing.
   *
   * @param {object} [opts]
   * @param {object} [opts.syncOutcome] the record `recordSyncOutcome` produced
   *   for the most recent `v2:sync:runOnce` attempt. REQUIRED. Judged by the
   *   shared gate (./sync-verdict.js), so the three typed skips disqualify it,
   *   "a summary came back" proves nothing, and a stale or foreign proof refuses.
   */
  async function finalizeLegacyMigration(opts = {}) {
    const syncOutcome = (opts && typeof opts === 'object') ? opts.syncOutcome : null;

    if (!_readLegacy()) {
      return { legacyPresent: false, legacyDeleted: false, verified: null, reason: 'nothing-to-migrate' };
    }

    // The local check still runs, and runs FIRST — it is cheap, and a device
    // whose own three sources disagree has nothing to finalize regardless of
    // what any outcome says. It also supplies the wiring the binding is checked
    // against, so the two gates read the same derivation.
    const local = verifyIdentityGreen();
    if (!local.green) {
      return {
        legacyPresent: true, legacyDeleted: false, verified: false, reason: local.reason, syncReasons: [],
      };
    }

    const verdict = judgeSyncOutcome(syncOutcome, local.wiring);
    if (!verdict.green) {
      return {
        legacyPresent: true,
        legacyDeleted: false,
        verified: false,
        reason: IDENTITY_ERROR_CODES.NOT_VERIFIED,
        syncReasons: verdict.reasons,
      };
    }

    // AND THE SUMMARY MUST BE THIS DEVICE'S. Kept alongside the binding rather
    // than replaced by it: the binding says which identity the ATTEMPT was made
    // under, this says which org the DRIVER reported syncing, and a disagreement
    // between the two is exactly the kind of thing that must refuse rather than
    // be reconciled here.
    const syncSummary = syncOutcome.summary;
    if (syncSummary.orgId && syncSummary.orgId !== local.wiring.orgId) {
      return {
        legacyPresent: true,
        legacyDeleted: false,
        verified: false,
        reason: IDENTITY_ERROR_CODES.NOT_VERIFIED,
        syncReasons: [`the summary is for org ${syncSummary.orgId}, but this device is wired to ${local.wiring.orgId}`],
      };
    }

    if (!secretStore || typeof secretStore.deleteEntry !== 'function') {
      return { legacyPresent: true, legacyDeleted: false, verified: true, reason: IDENTITY_ERROR_CODES.STORE_UNAVAILABLE, syncReasons: [] };
    }
    await secretStore.deleteEntry(LEGACY_NAMESPACE, LEGACY_ENTRY);
    // deviceKeyStore.clearAll() is NEVER called here. Stated in code, not only
    // in prose, so a reader looking for it finds this line instead.
    return { legacyPresent: true, legacyDeleted: true, verified: true, reason: null, syncReasons: [] };
  }

  // -------------------------------------------------------------------------
  // Read models
  // -------------------------------------------------------------------------

  /**
   * The wiring the sync driver WOULD be built with right now, derived through
   * the app's own pure function rather than by re-deriving it here.
   */
  function describeWiring() {
    const settings = _loadSettings();
    const session = identityStore.readIdentity(secretStore);
    const identity = _deviceIdentity();
    const wiring = resolveSyncWiring({ settings, session, identity });
    return {
      orgId: wiring.orgId,
      deviceId: wiring.deviceId,
      installId: wiring.installId,
      adminWriterDeviceId: wiring.adminWriterDeviceId,
    };
  }

  /**
   * The identity view model. TOKEN-FREE BY CONSTRUCTION: every field is copied
   * out by name from the redacted `describe()` and the identity entry, and the
   * identity entry cannot contain a credential (the store refuses one).
   */
  function describe() {
    const subject = _subject();
    const identity = identityStore.readIdentity(secretStore);
    const settings = _loadSettings();
    const cfg = _config();
    const wiring = describeWiring();
    const local = _deviceIdentity();

    return {
      signedIn: !!(subject && subject.uid),
      email: subject ? subject.email : null,
      uid: subject ? subject.uid : null,
      signedInAt: subject ? subject.signedInAt : null,
      established: identityStore.isComplete(identity),
      orgId: identity ? (identity.orgId || null) : null,
      deviceRowId: identity ? (identity.deviceRowId || null) : null,
      installId: _str(settings.syncInstallId),
      deviceId: local ? _str(local.deviceId) : null,
      adminWriterDeviceId: _str(settings.syncAdminWriterDeviceId),
      isWriter: !!(wiring.deviceId && wiring.deviceId === wiring.adminWriterDeviceId),
      legacySessionPresent: (() => {
        try {
          return !!(secretStore && typeof secretStore.getEntry === 'function'
            && secretStore.getEntry(LEGACY_NAMESPACE, LEGACY_ENTRY));
        } catch (_) { return false; }
      })(),
      encryptionAvailable: (() => {
        try {
          return !!(secretStore && typeof secretStore.isAvailable === 'function' && secretStore.isAvailable());
        } catch (_) { return false; }
      })(),
      config: {
        ok: !!(cfg && cfg.ok),
        reason: (cfg && cfg.reason) || 'missing',
        projectRef: (cfg && cfg.projectRef) || null,
      },
      wiring,
      schemaVersion: identityStore.IDENTITY_SCHEMA_VERSION,
    };
  }

  return {
    describe,
    describeWiring,
    describeLegacy,
    signIn,
    signOut,
    listMemberships,
    listOrgDevices,
    establishIdentity,
    ensureDeviceRegistration,
    refreshWriterDesignation,
    setWriterDevice,
    finalizeLegacyMigration,
    verifyIdentityGreen,
  };
}

module.exports = { createIdentityOrchestrator, DEFAULT_DEVICE_LABEL, boundedWriterHook };
