// screens/settings/sections/team-capture-switch.js — "Streaming captures on this Mac".
//
// Release 18. The ONE per-install switch (settings.teamCapture) that turns the
// two team-sync flags on together in main (electron/v2/sync/team-flags.js):
// the capture lock and the service editions that catch a capture up before it
// starts and share it with the team after. Before this, only environment
// variables could turn them on, and a Mac that opens Fanmetrics from
// Finder or at login never has them.
//
// Release 18 fix round 3: the switch is about CAPTURING only. Every install
// on this build reads the team's editions (format 1 and 2) and receives
// teammates' streaming captures whatever the switch says, so nothing here
// talks about receiving. Who is offered it: an owner, admin or manager of the
// org this Mac is connected to (the server refuses anyone else a capture
// lease, sync_authz.is_streaming_role); viewers and artists never see it
// unless it is already saved on (then only to turn it off).
//
// Once the team cutover is recorded on this Mac ("Publish streaming history
// to the team", settings.teamStreamingCutoverAt, set by main only), main keeps
// the switch on: from then on streaming rows reach the team only as service
// editions, so an unleased capture here would never be shared. The row then
// reads on and offers no control.
//
// Main counts the switch only while sync between Macs (settings.editionSync)
// is on (team-flags.settingWantsTeamCapture). The view follows that rule:
// saved on with sync off reads "off until sync between Macs is on", with no
// Restart, because a restart would change nothing (fix round 2, finding 1).
//
// Turning it OFF is offered whenever it is saved on or running, whatever the
// role or sync state (fix 2): a switch left on after a sign-out would otherwise
// hold every streaming and pitch capture behind a lease nobody can take, with
// no control left to undo it.
//
// Main reads the setting once per launch, so a change waits for a restart.
// "What runs now" is TEAM_CAPTURE.STATUS `.enabled`; "what is saved" is
// settings.teamCapture; when they differ the row says a restart applies it.
//
// Pure helpers first (unit-tested without a DOM), then the three IPC calls.
// Used by Settings › Team (sections/team.js) and the Welcome join flow.

import { preCutoverReason } from '../../../adapters/team-capture-adapter.js';

export const TEAM_CAPTURE_SETTING_KEY = 'teamCapture';

// Mirror of electron/v2/sync/team-flags.js STREAMING_CAPTURE_ROLES and the
// server's is_streaming_role (platform migration 0012).
export const STREAMING_CAPTURE_ROLES = Object.freeze(['owner', 'admin', 'manager']);
// Mirror of team-flags ORG_ROLES (public.org_role): who may turn the switch on.
export const ORG_ROLES = Object.freeze(['owner', 'admin', 'manager', 'artist', 'viewer']);

export const TEAM_CAPTURE_LABEL = 'Streaming captures on this Mac';
export const TEAM_CAPTURE_HELP = 'Lets this Mac capture Spotify, Apple Music, Amazon Music and Pandora numbers '
  + 'and share them with the team, one Mac per service at a time. Every Mac receives the team’s numbers either way.';
export const RESTART_ON_WORDS = 'Saved. Captures start after Fanmetrics restarts.';
export const RESTART_OFF_WORDS = 'Saved. Streaming captures here stop going through the team after Fanmetrics '
  + 'restarts. This Mac keeps receiving the team’s numbers.';
export const QUIT_REOPEN_WORDS = 'Quit Fanmetrics and open it again to apply this now.';

// The persisted team cutover (main-only; electron/v2/sync/team-flags.js CUTOVER_KEY).
export const TEAM_CUTOVER_SETTING_KEY = 'teamStreamingCutoverAt';
export const CUTOVER_LOCKED_WORDS = 'Stays on: this Mac published its streaming history to the team, '
  + 'so its streaming captures are shared through the team from now on.';

// Release 18 sync-wire: running, but no capture lease can be taken until this
// Mac has seen the team switch to shared streaming history (main's capture
// gate, TEAM_CAPTURE.STATUS `waiting`).
export const CUTOVER_WAIT_LABEL = 'Waiting for the team’s streaming history';
/** waiting ({ self, by }) -> the row's sentence, or null. */
export function cutoverWaitWords(waiting) {
  const r = preCutoverReason('spotify', waiting);
  return r ? `${r}.` : null;
}

// Saved on, sync between Macs on, but this Mac is not (or no longer) connected
// to the team: main runs the capture lock, and no lease can be had.
export const NOT_CONNECTED_WORDS = 'This Mac isn’t connected to the team right now, so streaming and pitch captures '
  + 'here wait for a turn they can’t get. Turn this off to capture on this Mac alone.';

// Saved on (an older build let any member turn it on) for a role that may not
// capture: every streaming and pitch capture here would wait for a lease the
// server refuses. Receiving does not depend on it.
export const ROLE_NOT_ALLOWED_LABEL = 'Not available for your role';
export const ROLE_NOT_ALLOWED_WORDS = 'Only an owner, admin or manager can capture streaming numbers for the team. '
  + 'Turn this off to capture on this Mac alone. This Mac keeps receiving the team’s numbers either way.';

// Fix round 2 (finding 1): main counts the switch only while sync between Macs
// (settings.editionSync) is on (team-flags.settingWantsTeamCapture). Saved on
// with sync off, the switch does nothing, and a restart changes nothing.
export const SYNC_OFF_LABEL = 'Off until sync between Macs is on';
export const SYNC_OFF_WORDS = 'This switch counts only while sync between Macs is on. Turn that on above, '
  + 'and a restart applies it. Until then, captures here run as they always have.';
// Running now, but sync between Macs has since been turned off.
export const SYNC_OFF_STOP_WORDS = 'Sync between Macs is off, so this stops after Fanmetrics restarts.';

// Restart asks first: quitting cancels anything running here (a sweep, a capture).
export const RESTART_CONFIRM = Object.freeze({
  title: 'Restart Fanmetrics?',
  message: 'Anything running on this Mac now, such as a sweep or a capture, stops and won’t pick up again on its own.',
  confirmLabel: 'Restart',
  cancelLabel: 'Not now',
});

function _norm(role) {
  return typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : null;
}

/** True when an org role may CAPTURE streaming on its Mac (the server's rule). */
export function canEnableStreamingCapture(role) {
  const r = _norm(role);
  return !!r && STREAMING_CAPTURE_ROLES.includes(r);
}

/**
 * True when an org role may turn the switch on. Fix round 3: capture roles
 * only (owner, admin, manager); receiving needs no switch.
 */
export function canUseTeamCapture(role) {
  return canEnableStreamingCapture(role);
}

/** The row's words. One mode since fix round 3: the switch is about capturing. */
export function teamCaptureCopy(_role) {
  return { mode: 'capture', label: TEAM_CAPTURE_LABEL, help: TEAM_CAPTURE_HELP, onWords: RESTART_ON_WORDS, offWords: RESTART_OFF_WORDS };
}

/**
 * The role this Mac holds in the organization it is connected to.
 * memberships  [{ orgId, role }] (identity:memberships) or null when unread
 * orgId        the organization this Mac is established in
 * → the lower-cased role, or null (no org, no read, no matching row).
 */
export function roleOnThisMac({ memberships = null, orgId = null } = {}) {
  if (!Array.isArray(memberships) || typeof orgId !== 'string' || !orgId) return null;
  const mine = memberships.find((m) => m && m.orgId === orgId);
  return mine ? _norm(mine.role) : null;
}

/**
 * May the switch be turned ON here? A Mac that is signed in, connected to an
 * organization, has team sync ("Share numbers with the team") on, and holds an
 * owner, admin or manager membership there. Every unknown answer is no.
 */
export function teamCaptureEligible({ signedIn = false, established = false, editionSyncOn = false, role = null } = {}) {
  return signedIn === true && established === true && editionSyncOn === true && canUseTeamCapture(role);
}

/**
 * Is the switch drawn at all? When it may be turned on (teamCaptureEligible),
 * and ALWAYS while it is saved on or running, so it can be turned off whatever
 * the role, sign-in or sync state.
 */
export function teamCaptureSwitchVisible({ signedIn = false, established = false, editionSyncOn = false, role = null, saved = null, effective = false, cutover = false } = {}) {
  return teamCaptureEligible({ signedIn, established, editionSyncOn, role }) || saved === true || effective === true || cutover === true;
}

/**
 * What the row says.
 *   saved          settings.teamCapture (null = unreadable)
 *   effective      TEAM_CAPTURE.STATUS .enabled (what this launch runs)
 *   editionSyncOn  settings.editionSync, sync between Macs (main counts the
 *                  switch only with it on: team-flags.settingWantsTeamCapture)
 *   cutover        the team cutover is recorded on this Mac (main keeps the
 *                  switch on from then: team-flags.settingWantsTeamCapture)
 * → { on, pending, dormant, locked, note }
 *   on       the switch position (what is saved, else what runs)
 *   pending  the next launch runs something else (a restart applies it)
 *   dormant  saved on, sync off, not running: nothing a restart would change
 *   locked   on because of the cutover: no control is offered
 */
export function teamCaptureSwitchView({ saved = null, effective = false, role = null, editionSyncOn = true, cutover = false } = {}) {
  const runs = effective === true;
  const locked = cutover === true;
  const on = locked || (saved === null ? runs : saved === true);
  const syncOn = editionSyncOn !== false;
  // What the next launch runs, by main's own rule.
  const next = on && syncOn;
  const pending = saved !== null && next !== runs;
  const dormant = on && !syncOn && !runs;
  const copy = teamCaptureCopy(role);
  let note = null;
  if (pending) note = next ? copy.onWords : (on ? SYNC_OFF_STOP_WORDS : copy.offWords);
  else if (dormant) note = SYNC_OFF_WORDS;
  else if (locked) note = CUTOVER_LOCKED_WORDS;
  return { on, pending, dormant, locked, note };
}

// ── IPC (the ordinary validated settings channel + the read-only status) ────

function _api(api) {
  if (api !== undefined) return api;
  return (typeof window !== 'undefined' && window && window.api) ? window.api : null;
}

/** → { saved: boolean|null, effective: boolean, cutover: boolean, waiting: { self, by }|null }. Never throws. */
export async function loadTeamCaptureSwitch(api) {
  const a = _api(api);
  let saved = null;
  let effective = false;
  let cutover = false;
  let waiting = null;
  try {
    if (a && a.settings && typeof a.settings.load === 'function') {
      const v = await a.settings.load();
      const raw = v && typeof v === 'object' && v.settings && typeof v.settings === 'object' ? v.settings : v;
      if (raw && typeof raw === 'object') {
        saved = raw[TEAM_CAPTURE_SETTING_KEY] === true;
        const c = raw[TEAM_CUTOVER_SETTING_KEY];
        cutover = typeof c === 'string' && c.trim() !== '' && Number.isFinite(Date.parse(c));
      }
    }
  } catch (_) { saved = null; }
  try {
    if (a && a.teamCapture && typeof a.teamCapture.status === 'function') {
      const s = await a.teamCapture.status({ refresh: false });
      effective = !!(s && s.enabled === true);
      const w = s && s.waiting && typeof s.waiting === 'object' ? s.waiting : null;
      waiting = effective && w ? { self: w.self === true, by: typeof w.by === 'string' ? w.by : null } : null;
    }
  } catch (_) { effective = false; waiting = null; }
  return { saved, effective, cutover, waiting };
}

/**
 * Save the switch. Turning it ON needs an owner, admin or manager role in the
 * connected org; turning it off is always allowed (main still keeps it on
 * after the team cutover). → { ok:true } | { ok:false, code }. Never throws.
 */
export async function setTeamCaptureSetting(on, { role = null } = {}, api) {
  const want = on === true;
  if (want && !canUseTeamCapture(role)) return { ok: false, code: 'E_TEAM_CAPTURE_ROLE' };
  const a = _api(api);
  if (!a || !a.settings || typeof a.settings.patch !== 'function') return { ok: false, code: 'E_SETTINGS_API_UNAVAILABLE' };
  try {
    const res = await a.settings.patch({ [TEAM_CAPTURE_SETTING_KEY]: want });
    return res && res.success === true ? { ok: true } : { ok: false, code: (res && res.code) || 'E_SETTINGS_PATCH_FAILED' };
  } catch (e) {
    return { ok: false, code: (e && e.code) || 'E_SETTINGS_PATCH_FAILED' };
  }
}

/** True when this build can restart itself from here (an app.relaunch bridge). */
export function canRelaunch(api) {
  const a = _api(api);
  return !!(a && a.app && typeof a.app.relaunch === 'function');
}

/** Restart the app when the bridge exists. → { ok, code? }. Never throws. */
export async function relaunchApp(api) {
  const a = _api(api);
  if (!canRelaunch(a)) return { ok: false, code: 'E_RELAUNCH_UNAVAILABLE' };
  try {
    await a.app.relaunch();
    return { ok: true };
  } catch (e) {
    return { ok: false, code: (e && e.code) || 'E_RELAUNCH_FAILED' };
  }
}
