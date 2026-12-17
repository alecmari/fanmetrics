'use strict';

// PLAN-TEAM-SYNC: THE ONE PLACE the team-sync switches are decided.
//
// Release 18 fix round 3 (critic: the switch flipped the WHOLE team's edition
// format). Three separate answers, never derived from one another:
//
//   RECEIVE  (serviceEditions)  this install reads format-2 org/base editions
//            and runs the service receiver. ALWAYS on with no environment, on
//            every role: the edition sync service that hosts it only runs while
//            team sync (settings.editionSync) is on. Format-1 editions stay
//            readable too.
//   CAPTURE  (enabled)  this Mac is a capturer: the capture lock (leases), the
//            streaming lane, publishing service editions after a capture.
//            settings.teamCapture ("Streaming captures on this Mac"; owner,
//            admin and manager only, the server refuses a lease to anyone
//            else), counted only with settings.editionSync on. Also forced on
//            once the team cutover is done on this Mac (see below): from then
//            on the base edition no longer carries streaming rows, so an
//            unleased streaming capture here would never reach the team.
//   FORMAT   (baseEditionFormat)  what THIS Mac builds as org/base editions
//            when it is the evidence writer. 1 until the team cutover, 2 from
//            then on, never back. The cutover is ONE explicit, persisted team
//            state (settings.teamStreamingCutoverAt, an ISO time), set only by
//            markTeamCutoverDone() from main, after "Publish streaming history
//            to the team" has seeded every service partition. No UI switch and
//            no renderer settings patch can set or clear it (it is not in the
//            settings allowlist).
//
// The environment wins for dev and tests: when SA_TEAM_CAPTURE or
// SA_SERVICE_EDITIONS is set (to anything) it decides CAPTURE and RECEIVE alone,
// both or neither (review F3), and FORMAT is 2 exactly when both are '1'.
//
// The CAPTURE setting is read ONCE per process (the lease manager is wired at
// boot) and held; a change applies on the next launch and the UI says so. The
// cutover state is read live until it is seen true, then held true for the life
// of the process (monotonic: a later unreadable settings file never downgrades).
//
// Every reader goes through these functions: team-capture.teamCaptureFlags,
// edition-build.serviceEditionsEnabled / buildFormat, edition-apply's default
// format acceptance, and everything that calls those. No module captures an
// answer at import time.
//
// Pure apart from the lazy settings read and markTeamCutoverDone's write (no
// Electron import here; the settings store is required on first use and any
// failure reads as OFF / format 1 without latching).

const FLAG_ENV = 'SA_TEAM_CAPTURE';
const SERVICE_FLAG_ENV = 'SA_SERVICE_EDITIONS';
const SETTING_KEY = 'teamCapture';
// The persisted team cutover state (main-only; never in the settings allowlist).
const CUTOVER_KEY = 'teamStreamingCutoverAt';

// The org roles that may run streaming captures. Mirrors the server's
// sync_authz.is_streaming_role (platform migration 0012): owner, admin, manager.
// The server is the authority (a lease is refused for anyone else).
const STREAMING_CAPTURE_ROLES = Object.freeze(['owner', 'admin', 'manager']);

// Every org role (public.org_role, platform migration 0001). Kept for the
// renderer mirror test; since fix round 3 only STREAMING_CAPTURE_ROLES may turn
// the switch on (receiving no longer needs it).
const ORG_ROLES = Object.freeze(['owner', 'admin', 'manager', 'artist', 'viewer']);

function _normRole(role) {
  return typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : null;
}

/** True when an org role may CAPTURE streaming on its Mac (the server's rule). */
function canCaptureStreaming(role) {
  const r = _normRole(role);
  return !!r && STREAMING_CAPTURE_ROLES.includes(r);
}

/**
 * True when an org role may turn the per-install switch on. Fix round 3: the
 * switch is about capturing only (every install receives regardless), so this
 * is exactly canCaptureStreaming: viewers and artists cannot enable it.
 */
function canEnableTeamCapture(role) {
  return canCaptureStreaming(role);
}

/** Pure: has the team cutover been recorded in this settings object? */
function cutoverDoneIn(settings) {
  if (!settings || typeof settings !== 'object') return false;
  const v = settings[CUTOVER_KEY];
  return typeof v === 'string' && v.trim() !== '' && Number.isFinite(Date.parse(v));
}

/**
 * Pure: does a settings object ask for CAPTURE mode? Team sync
 * (settings.editionSync) strictly true, AND either the switch
 * (settings.teamCapture strictly true) or the recorded team cutover (after it,
 * streaming rows reach the team only as service editions, so this Mac's
 * streaming captures must go through the lock).
 */
function settingWantsTeamCapture(settings) {
  return !!settings && typeof settings === 'object' && settings.editionSync === true
    && (settings[SETTING_KEY] === true || cutoverDoneIn(settings));
}

function _envSets(env, key) {
  return !!env && typeof env === 'object' && typeof env[key] === 'string' && env[key] !== '';
}

/** True when the environment speaks for the flags (either variable set). */
function envDecides(env) {
  return _envSets(env, FLAG_ENV) || _envSets(env, SERVICE_FLAG_ENV);
}

/**
 * Pure: decide the flags from an environment and a persisted switch value.
 *   enabled          CAPTURE: this Mac takes leases and publishes service editions
 *   serviceEditions  RECEIVE: format-2 editions are readable and the service
 *                    receiver runs (always true without an environment)
 * → { enabled, serviceEditions, inconsistent, reason, source:'env'|'setting'|'default' }
 */
function resolveTeamSyncFlags({ env = null, setting = false } = {}) {
  if (envDecides(env)) {
    const team = env[FLAG_ENV] === '1';
    const service = env[SERVICE_FLAG_ENV] === '1';
    if (team && !service) {
      return {
        enabled: false, serviceEditions: false, inconsistent: true, source: 'env',
        reason: `${FLAG_ENV}=1 needs ${SERVICE_FLAG_ENV}=1 (captures are caught up and shared as service editions); team capture stays off`,
      };
    }
    if (service && !team) {
      return {
        enabled: false, serviceEditions: false, inconsistent: true, source: 'env',
        reason: `${SERVICE_FLAG_ENV}=1 needs ${FLAG_ENV}=1 (service rows are only written under the team lock); service editions and team capture stay off`,
      };
    }
    return { enabled: team, serviceEditions: service, inconsistent: false, reason: null, source: 'env' };
  }
  if (setting === true) {
    return { enabled: true, serviceEditions: true, inconsistent: false, reason: null, source: 'setting' };
  }
  return { enabled: false, serviceEditions: true, inconsistent: false, reason: null, source: 'default' };
}

// ── the persisted settings, read lazily ────────────────────────────────────

function _defaultSettingsLoader() {
  // Lazy: the settings store pulls in Electron's userData path. Outside the
  // app (plain node tests) this throws, which reads as OFF and is not latched.
  return require('../../store/settings-store').loadSettings();
}

let _loader = _defaultSettingsLoader;
let _reader = null; // test seam: () => boolean (the CAPTURE wish), else from _loader
let _latched = undefined; // undefined = not read yet; else the boolean held for this process
let _cutoverSeen = false; // monotonic within a process

/** The CAPTURE wish as this process started with it (read once, then held). */
function persistedTeamCapture() {
  if (_latched !== undefined) return _latched;
  let v;
  try { v = _reader ? _reader() === true : settingWantsTeamCapture(_loader()); } catch (_) { return false; }
  _latched = v;
  return v;
}

/**
 * THE team cutover state (PLAN-TEAM-SYNC §1.8, owner gate G4): true once
 * markTeamCutoverDone() has recorded that this Mac published the team's
 * streaming history as service editions. Read live until true, then held.
 */
function teamCutoverDone() {
  if (_cutoverSeen) return true;
  try { if (cutoverDoneIn(_loader())) _cutoverSeen = true; } catch (_) { /* unreadable: not yet */ }
  return _cutoverSeen;
}

/**
 * Record the team cutover (main only; called by the seed action once EVERY
 * service partition is on the team server). Idempotent: an existing record is
 * kept. Takes effect at once for the base edition format (no restart).
 *   save  test seam: async (patch) => { success }
 * → { ok, at, already? } | { ok:false, code, message }
 */
async function markTeamCutoverDone({ at = null, save = null } = {}) {
  let current = null;
  try { current = _loader(); } catch (_) { current = null; }
  if (cutoverDoneIn(current)) { _cutoverSeen = true; return { ok: true, already: true, at: current[CUTOVER_KEY] }; }
  const when = typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : new Date().toISOString();
  try {
    const write = typeof save === 'function' ? save : (patch) => require('../../store/settings-store').savePartialSettings(patch);
    const r = await write({ [CUTOVER_KEY]: when });
    if (!r || r.success !== true) return { ok: false, code: 'E_CUTOVER_SAVE', message: (r && r.message) || 'settings not saved' };
  } catch (e) {
    return { ok: false, code: (e && e.code) || 'E_CUTOVER_SAVE', message: (e && e.message) || 'settings not saved' };
  }
  _cutoverSeen = true;
  return { ok: true, at: when };
}

/**
 * THE runtime answer for CAPTURE and RECEIVE. `env` defaults to the live
 * process environment; the persisted settings are consulted only when the
 * environment sets neither flag.
 */
function teamSyncFlags(env = process.env) {
  if (envDecides(env)) return resolveTeamSyncFlags({ env });
  return resolveTeamSyncFlags({ env, setting: persistedTeamCapture() });
}

/** RECEIVE: may this install read format-2 editions and run the service receiver? */
function serviceReceiveEnabled(env = process.env) {
  return teamSyncFlags(env).serviceEditions === true;
}

/**
 * FORMAT: what this Mac builds as org/base editions. The environment (both
 * flags '1') gives 2 for dev and tests; otherwise 2 exactly when the team
 * cutover is done, else 1. Never depends on the per-Mac switch.
 */
function baseEditionFormat(env = process.env) {
  if (envDecides(env)) {
    const f = resolveTeamSyncFlags({ env });
    return f.enabled === true && f.serviceEditions === true ? 2 : 1;
  }
  return teamCutoverDone() ? 2 : 1;
}

/**
 * Release 18 sync-wire: has the team cut over, as far as THIS Mac's own record
 * says? The environment pair (both '1') counts as cut over for dev and tests
 * (it already builds format 2); otherwise the persisted cutover record
 * (teamCutoverDone). A reader Mac never writes the record: capture-gate.js
 * also counts a format-2 base edition it applied from the writer.
 */
function teamCutoverInEffect(env = process.env) {
  if (envDecides(env)) return baseEditionFormat(env) === 2;
  return teamCutoverDone();
}

/**
 * For the UI: what runs now vs what the setting asks for.
 *   settingNow  the value currently saved in settings (null = not readable)
 * → { effective, source, setting, pending }  pending = a restart would change it
 */
function teamSyncSwitchState({ env = process.env, settingNow = null } = {}) {
  const f = teamSyncFlags(env);
  const effective = f.enabled === true;
  const wanted = settingNow === null ? null : settingNow === true;
  const pending = f.source !== 'env' && wanted !== null && wanted !== effective;
  return { effective, source: f.source, setting: wanted, pending };
}

// Test seams. A reader or loader that throws reads as OFF / not done.
function _setSettingReaderForTests(fn) {
  _reader = typeof fn === 'function' ? fn : null;
  _latched = undefined;
}
function _setSettingsLoaderForTests(fn) {
  _loader = typeof fn === 'function' ? fn : _defaultSettingsLoader;
  _latched = undefined;
  _cutoverSeen = false;
}
function _resetForTests() {
  _loader = _defaultSettingsLoader;
  _reader = null;
  _latched = undefined;
  _cutoverSeen = false;
}

module.exports = {
  FLAG_ENV,
  SERVICE_FLAG_ENV,
  SETTING_KEY,
  CUTOVER_KEY,
  STREAMING_CAPTURE_ROLES,
  ORG_ROLES,
  canCaptureStreaming,
  canEnableTeamCapture,
  cutoverDoneIn,
  settingWantsTeamCapture,
  envDecides,
  resolveTeamSyncFlags,
  persistedTeamCapture,
  teamCutoverDone,
  markTeamCutoverDone,
  teamSyncFlags,
  serviceReceiveEnabled,
  baseEditionFormat,
  teamCutoverInEffect,
  teamSyncSwitchState,
  _setSettingReaderForTests,
  _setSettingsLoaderForTests,
  _resetForTests,
};
