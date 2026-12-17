// adapters/welcome-adapter.js — the first-run Welcome: gate + flow model (1.7 M4).
//
// ── THE GATE (the rule that protects the owner's profile) ───────────────────
// The Welcome shows ONLY on a virgin profile. ALL of these must hold:
//   1. the workspace loaded and has no artists and no enabled accounts;
//   2. this Mac is not enrolled in a team (identity not established, no legacy
//      pairing record);
//   3. settings.welcomeDone is not true (finished or skipped once, never again);
//   4. a bridge exists to ask (window.api) — no bridge means no Welcome.
// Every uncertain read FAILS CLOSED (no Welcome): a workspace that did not
// load, a settings read that threw. An existing profile has artists, so it can
// never see this screen, whatever else is true.
//
// Pure `shouldShowWelcome()` holds the rule; `loadWelcomeGate()` gathers the
// three inputs through the same adapters the rest of the app uses. Nothing
// here is persisted except through `markWelcomeDone()` (settings allowlist).

import { loadIdentityVM } from './identity-adapter.js';
import { setEditionSyncEnabled } from './edition-sync-adapter.js';
import { capFirst } from '../lib/text-case.js';

export const WELCOME_STEPS = Object.freeze(['choose', 'signin', 'org', 'sync', 'restore', 'keep', 'done']);

/**
 * Pure. `workspace` is the workspace read model ({ artists:[{ enabledPlatforms }] }),
 * `identity` the identity VM ({ established, legacySessionPresent }), `settings`
 * the loaded settings object. Anything missing or malformed → false.
 */
export function shouldShowWelcome({ workspace, identity, settings } = {}) {
  if (!workspace || typeof workspace !== 'object' || !Array.isArray(workspace.artists)) return false;
  if (workspace.artists.length > 0) return false;
  if (!identity || typeof identity !== 'object') return false;
  if (identity.established === true || identity.legacySessionPresent === true) return false;
  if (!settings || typeof settings !== 'object') return false;
  if (settings.welcomeDone === true) return false;
  return true;
}

function _api() {
  return (typeof window !== 'undefined' && window && window.api) ? window.api : null;
}

/** Gather the gate inputs and decide. Never throws; any failure → false. */
export async function loadWelcomeGate(workspace) {
  try {
    const api = _api();
    if (!api || !api.settings || typeof api.settings.load !== 'function') return false;
    // Cheapest refusal first: no IPC at all for a profile that has artists.
    if (!workspace || !Array.isArray(workspace.artists) || workspace.artists.length > 0) return false;
    const settings = await api.settings.load();
    if (settings && settings.welcomeDone === true) return false;
    const identity = await loadIdentityVM();
    return shouldShowWelcome({ workspace, identity, settings });
  } catch (_) {
    return false;
  }
}

/** Remember that the Welcome was finished or skipped. Best effort, never throws. */
export async function markWelcomeDone() {
  try {
    const api = _api();
    if (!api || !api.settings || typeof api.settings.patch !== 'function') return false;
    const res = await api.settings.patch({ welcomeDone: true });
    return !!(res && res.success !== false);
  } catch (_) {
    return false;
  }
}

/**
 * Joining a team means this Mac is here to RECEIVE: turn published-editions sync
 * on (settings.editionSync). Called once "Use this organization" succeeded; the
 * old in-app sync switch is turned on separately at sign-in. Never throws.
 */
export async function enableEditionSyncOnJoin() {
  try {
    const r = await setEditionSyncEnabled(true);
    return !!(r && r.ok);
  } catch (_) {
    return false;
  }
}

// ── the flow model ──────────────────────────────────────────────────────────

/** A fresh, in-memory flow. Never persisted. */
export function newWelcomeFlow() {
  return {
    step: 'choose',
    path: 'team',          // 'team' | 'restore' | 'fresh' — "Join your team" is pre-selected
    busy: null,            // 'signin' | 'invite' | 'establish' | 'restore' | 'keep' | null
    notice: null,          // { kind: 'error'|'success'|'info', text, code? } | null
    email: '',
    signedIn: false,
    inviteOpen: false,
    memberships: [],
    orgId: null,
    orgName: null,
    role: null,
    keep: { loginItem: true, keepAwake: true, loginSupported: true, loginReason: null },
    sync: null,            // the welcome-sync-progress hook's last answer
  };
}

/** Rail labels for a path. The second label follows the path picked. */
export function railLabels(path) {
  const second = path === 'restore' ? 'Restore' : (path === 'fresh' ? 'Add an artist' : 'Join');
  return ['Choose', second, 'Keep running', 'Done'];
}

const RAIL_INDEX = Object.freeze({
  choose: 0, signin: 1, org: 1, sync: 1, restore: 1, keep: 2, done: 3,
});

export function railIndexFor(step) {
  return Object.prototype.hasOwnProperty.call(RAIL_INDEX, step) ? RAIL_INDEX[step] : 0;
}

/** Initials for an organization avatar ("Green Door Artists" → "BK"). */
export function orgInitials(name) {
  const words = String(name == null ? '' : name).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const pick = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0];
  return pick.toUpperCase();
}

/** Role word for a membership ("owner" → "Owner"); never invents a role. */
export function roleLabel(role) {
  const r = String(role == null ? '' : role).trim();
  return capFirst(r);
}
