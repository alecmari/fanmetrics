// screens/welcome/index.js — actions for the first-run Welcome (1.7 M4).
//
// The Welcome is NOT its own route. It is the first face of the existing
// 'onboarding' route (screens/onboarding/index.js renders it while
// `state.welcomeFlow` is set), so it inherits that route's DEV_ONLY status:
// never written to sa_route, never restored, never reachable from nav or ⌘K.
// app.js sets `state.welcomeFlow` at boot ONLY when adapters/welcome-adapter.js's
// gate says the profile is virgin.
//
// Everything that touches the backend reuses what Settings › Account and
// Settings › Workspace already call — no new team IPC:
//   sign in / organizations / use this org  → adapters/identity-adapter.js
//   invitation code                          → screens/data/team/cloud-adapter.js acceptInvitation
//   restore a file                           → the 'settings-import-workspace' action
//                                              (workspaceTransfer:import, its confirmation + restart)
//   open at login / stay awake               → adapters/app-presence-adapter.js
//
// Handlers read `ctx` (== the shared state object) and re-render through the
// shared hooks. Passwords and invitation codes are read off uncontrolled inputs
// at submit and cleared at once; they are never put on state.
import { registerActions } from '../../core/events.js';
import {
  loadIdentityVM,
  loadMemberships,
  signIn as apiSignIn,
  establishIdentity as apiEstablish,
  setInappSyncEnabled as apiSetInappSyncEnabled,
  refusalCopy,
} from '../../adapters/identity-adapter.js';
import { acceptInvitation as apiAcceptInvitation } from '../data/team/cloud-adapter.js';
import { loadWelcomeSyncProgress } from '../../adapters/welcome-sync-progress.js';
import { checkEditionNow, loadEditionSyncEnabled } from '../../adapters/edition-sync-adapter.js';
import { loadKeepRunning, setLoginItem, setKeepAwake } from '../../adapters/app-presence-adapter.js';
import { markWelcomeDone, enableEditionSyncOnJoin } from '../../adapters/welcome-adapter.js';
import { landingRouteFor } from '../onboarding/adapter.js';
import { WELCOME_EMAIL_ID, WELCOME_PASSWORD_ID, WELCOME_INVITE_ID } from './view.js';
import {
  canUseTeamCapture, teamCaptureCopy, setTeamCaptureSetting, loadTeamCaptureSwitch, canRelaunch, relaunchApp,
} from '../settings/sections/team-capture-switch.js';

const PATHS = new Set(['fresh', 'team', 'restore']);
const KEEP_KEYS = new Set(['loginItem', 'keepAwake', 'teamCapture']);

// Release 18: the team switch (settings.teamCapture, "Streaming captures on
// this Mac") is offered on the keep-running page to a joining owner, admin or
// manager only (fix round 3: it is about capturing; every Mac receives the
// team's numbers without it, and the server refuses viewers and artists a
// capture lease). It starts checked for an admin or a manager, not for the
// owner: on the owner's evidence writer, captures under the lock before the
// team cutover publish service partitions early, so the owner is asked.

/** Pure: is the switch offered to this flow, does it start checked, and in which words? */
export function teamCaptureOfferFor(flow) {
  const joined = !!(flow && flow.path === 'team' && flow.orgId);
  const role = flow && typeof flow.role === 'string' ? flow.role.trim().toLowerCase() : '';
  const offered = joined && canUseTeamCapture(role);
  return { offered, on: offered && role !== 'owner', mode: teamCaptureCopy(role).mode };
}

function flowOf(ctx) {
  return ctx && ctx.welcomeFlow && typeof ctx.welcomeFlow === 'object' ? ctx.welcomeFlow : null;
}

function _artists(ctx) {
  const ws = ctx && ctx.workspace;
  return ws && Array.isArray(ws.artists) ? ws.artists : [];
}

function rerender(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

function rerenderWithLoad(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return rerender(ctx);
}

function click(eventType) { return !eventType || eventType === 'click'; }

function notice(flow, kind, text, code = null) { flow.notice = { kind, text, code }; }

function fail(flow, res, fallback) {
  const text = (res && res.message) ? refusalCopy(res.code, res.message) : ((res && res.error) || fallback);
  notice(flow, 'error', text || fallback, (res && res.code) || null);
}

function readInput(id) {
  const doc = (typeof document !== 'undefined') ? document : null;
  const el = doc ? doc.getElementById(id) : null;
  return el && typeof el.value === 'string' ? el : null;
}

// Leaving the Welcome (Skip, or Open Today): remember it, then land where the
// profile's mode boots. Mirrors onboarding/index.js leaveFlow.
function leave(ctx) {
  markWelcomeDone().catch(() => {});
  ctx.welcomeFlow = null;
  ctx.onboardingStep = 1;
  ctx.route = landingRouteFor(ctx.profile);
  return rerenderWithLoad(ctx);
}

// Run one async step with the busy flag; always repaints afterwards.
async function run(ctx, flow, busyKey, fn) {
  if (flow.busy) return;
  flow.busy = busyKey;
  flow.notice = null;
  rerender(ctx);
  try {
    await fn();
  } catch (err) {
    notice(flow, 'error', (err && err.message) || 'Something went wrong. Try again.');
  } finally {
    flow.busy = null;
    rerender(ctx);
  }
}

async function loadOrgs(flow) {
  const res = await loadMemberships();
  if (!res.ok) { fail(flow, res, 'Could not read your organizations.'); return false; }
  flow.memberships = res.memberships;
  flow.step = 'org';
  return true;
}

async function enterKeep(flow) {
  const cur = await loadKeepRunning();
  const supported = cur.loginItem.supported !== false;
  const capture = teamCaptureOfferFor(flow);
  // What this profile already holds (a re-run Welcome may find it on): the
  // switch starts from it, and Continue writes only a change, ON or OFF.
  const prior = capture.offered ? (await loadTeamCaptureSwitch().catch(() => ({ saved: null }))).saved === true : false;
  // Main counts the switch only with sync between Macs on (settings.editionSync,
  // team-flags.settingWantsTeamCapture). "Use this organization" turns that on,
  // but its save can fail, so read what was actually saved (fix round 2): with
  // it off the switch starts unchecked and the last page tells the truth.
  const syncOn = capture.offered ? (await loadEditionSyncEnabled().catch(() => false)) === true : false;
  flow.keep = {
    loginSupported: supported,
    loginReason: cur.loginItem.reason || null,
    // Owner decision: both switches start ON. A dev build cannot register a
    // login item, so that switch is shown off and disabled.
    loginItem: supported,
    keepAwake: true,
    teamCaptureOffered: capture.offered,
    teamCaptureMode: capture.mode,
    teamCapturePrior: prior,
    teamCapture: prior || (capture.on && syncOn),
    teamCaptureSyncOn: syncOn,
    teamCaptureChange: null,
  };
  flow.step = 'keep';
}

export const actions = {
  'welcome-choose': (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    const path = target && target.dataset ? target.dataset.path : '';
    if (!PATHS.has(path)) return;
    flow.path = path;
    rerender(ctx);
    // The repaint replaces the radio; put keyboard focus back on the chosen one.
    try {
      const doc = (typeof document !== 'undefined') ? document : null;
      const el = doc && doc.querySelector('.wel-radio:checked');
      if (el && typeof el.focus === 'function') el.focus();
    } catch (_) { /* no DOM */ }
  },

  'welcome-next': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    if (flow.path === 'fresh') {
      // START FRESH: hand over to the existing first-run flow (screens/onboarding).
      ctx.welcomeFlow = null;
      ctx.welcomeHandover = true;
      ctx.onboardingStep = 1;
      return rerender(ctx);
    }
    if (flow.path === 'restore') { flow.step = 'restore'; flow.notice = null; return rerender(ctx); }
    // JOIN YOUR TEAM
    await run(ctx, flow, 'signin', async () => {
      const vm = await loadIdentityVM();
      // The in-app sync master switch must be on for any cloud call to be
      // answered. Choosing "Join your team" is the explicit ask to turn it on.
      if (vm && vm.enabled === false) {
        const sw = await apiSetInappSyncEnabled(true);
        if (!sw.ok) { fail(flow, sw, 'Could not turn team sync on for this Mac.'); flow.step = 'signin'; return; }
      }
      const fresh = await loadIdentityVM();
      flow.signedIn = !!(fresh && fresh.signedIn);
      flow.email = (fresh && fresh.email) || flow.email || '';
      flow.step = 'signin';
      if (flow.signedIn) await loadOrgs(flow);
    });
  },

  'welcome-back': (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType) || flow.busy) return;
    flow.notice = null;
    const back = { signin: 'choose', org: 'signin', restore: 'choose', keep: flow.path === 'team' && flow.orgId ? 'sync' : 'choose', done: 'keep' };
    if (back[flow.step]) flow.step = back[flow.step];
    rerender(ctx);
  },

  'welcome-signin-submit': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    const emailEl = readInput(WELCOME_EMAIL_ID);
    const pwEl = readInput(WELCOME_PASSWORD_ID);
    const email = emailEl ? emailEl.value.trim() : '';
    const password = pwEl ? pwEl.value : '';
    flow.email = email;
    if (!email || !password) {
      notice(flow, 'error', 'Enter the email and password of your team account.');
      return rerender(ctx);
    }
    await run(ctx, flow, 'signin', async () => {
      const res = await apiSignIn({ email, password });
      if (pwEl) pwEl.value = '';
      if (!res.ok) { fail(flow, res, 'Sign-in failed. Check the email and password.'); return; }
      flow.signedIn = true;
      await loadOrgs(flow);
    });
  },

  'welcome-orgs': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    await run(ctx, flow, 'signin', async () => { await loadOrgs(flow); });
  },

  'welcome-invite-toggle': (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType) || flow.busy) return;
    flow.notice = null;
    if (flow.step === 'org') { flow.step = 'signin'; flow.inviteOpen = true; } else { flow.inviteOpen = !flow.inviteOpen; }
    rerender(ctx);
  },

  'welcome-invite-redeem': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    const el = readInput(WELCOME_INVITE_ID);
    const token = el ? el.value.trim() : '';
    if (!flow.signedIn) { notice(flow, 'error', 'Sign in first, then enter the code.'); return rerender(ctx); }
    if (!token) { notice(flow, 'error', 'Paste the invitation code first.'); return rerender(ctx); }
    await run(ctx, flow, 'invite', async () => {
      const res = await apiAcceptInvitation({ token });
      if (el) el.value = '';
      if (!res.ok) { fail(flow, res, 'Could not use that code. Check it and try again.'); return; }
      flow.inviteOpen = false;
      await loadOrgs(flow);
      if (flow.step === 'org') notice(flow, 'success', 'Invitation accepted. Choose the organization to connect this Mac.');
    });
  },

  'welcome-use-org': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    const orgId = target && target.dataset ? target.dataset.orgId : '';
    // The id must be one the cloud itself listed for this account.
    const row = (flow.memberships || []).find((m) => m && m.orgId === orgId);
    if (!row) return;
    await run(ctx, flow, 'establish', async () => {
      const res = await apiEstablish({ orgId: row.orgId });
      if (!res.ok) { fail(flow, res, 'Could not connect this Mac to that organization.'); return; }
      flow.orgId = row.orgId;
      flow.orgName = row.orgName || null;
      flow.role = row.role || null;
      // This Mac joins to receive. The result is kept: the keep page re-reads
      // the saved value before it offers the team switch.
      flow.editionSyncOn = await enableEditionSyncOnJoin(); // a boolean, never throws
      flow.sync = await loadWelcomeSyncProgress({ artists: _artists(ctx) });
      flow.step = 'sync';
    });
  },

  // PLAN-SYNC U9: ask the receiver to look now, then re-read real progress.
  'welcome-sync-check': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    await run(ctx, flow, 'sync-check', async () => {
      await checkEditionNow();
      flow.sync = await loadWelcomeSyncProgress({ artists: _artists(ctx) });
    });
  },

  'welcome-sync-continue': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    await run(ctx, flow, 'keep', async () => { await enterKeep(flow); });
  },

  // RESTORE reuses the Settings › Workspace import action whole: the file
  // dialog, the validation, the replace confirmation, the safety backup choice
  // and the automatic restart all live behind workspaceTransfer:import.
  'welcome-restore-pick': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    if (typeof ctx._dispatchAction !== 'function') {
      notice(flow, 'error', 'Restore is not available here.');
      return rerender(ctx);
    }
    await run(ctx, flow, 'restore', async () => { await ctx._dispatchAction('settings-import-workspace'); });
  },

  'welcome-toggle': (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType) || flow.busy) return;
    const key = target && target.dataset ? target.dataset.key : '';
    if (!KEEP_KEYS.has(key)) return;
    if (key === 'loginItem' && flow.keep.loginSupported === false) return;
    if (key === 'teamCapture' && flow.keep.teamCaptureOffered !== true) return;
    flow.keep[key] = !flow.keep[key];
    rerender(ctx);
  },

  'welcome-keep-continue': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    await run(ctx, flow, 'keep', async () => {
      if (flow.keep.loginSupported !== false) {
        const res = await setLoginItem(flow.keep.loginItem === true);
        if (!res.ok) { fail(flow, res, 'Could not change Open at login.'); return; }
      }
      const awake = await setKeepAwake(flow.keep.keepAwake === true);
      if (!awake.ok) { fail(flow, awake, 'Could not change Keep awake.'); return; }
      // Written only when it differs from what the profile holds, ON or OFF
      // (an earlier run may have left it on).
      if (flow.keep.teamCaptureOffered === true) {
        const want = flow.keep.teamCapture === true;
        if (want !== (flow.keep.teamCapturePrior === true)) {
          const cap = await setTeamCaptureSetting(want, { role: flow.role });
          if (!cap.ok) { fail(flow, cap, want ? 'Could not turn on streaming captures.' : 'Could not turn off streaming captures.'); return; }
          flow.keep.teamCaptureChange = want ? 'on' : 'off';
          flow.canRelaunch = canRelaunch();
        }
      }
      flow.step = 'done';
    });
  },

  // Streaming captures start on the next launch; restart now when the build can.
  'welcome-restart': async (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType)) return;
    await run(ctx, flow, 'restart', async () => {
      await markWelcomeDone().catch(() => {});
      const r = await relaunchApp();
      if (!r.ok) notice(flow, 'info', 'Quit Fanmetrics and open it again to apply the change.');
    });
  },

  // "Not now": change nothing, and say so on the last page.
  'welcome-keep-skip': (target, ctx, eventType) => {
    const flow = flowOf(ctx);
    if (!flow || !click(eventType) || flow.busy) return;
    // The team switch is not written either: it stays what the profile holds,
    // and the last page says so when that is on.
    const k = flow.keep || {};
    flow.keep = { ...k, loginItem: false, keepAwake: false, teamCapture: k.teamCapturePrior === true, teamCaptureChange: null };
    flow.step = 'done';
    rerender(ctx);
  },

  'welcome-finish': (target, ctx, eventType) => {
    if (!flowOf(ctx) || !click(eventType)) return undefined;
    return leave(ctx);
  },

  // The always-present way out.
  'welcome-skip': (target, ctx, eventType) => {
    if (!flowOf(ctx) || !click(eventType)) return undefined;
    return leave(ctx);
  },
};

registerActions(actions);
