// screens/settings/sections/collector-mode.js — "Collector Mac" (1.8.4).
//
// Owner ruling 2026-11-20. ONE Mac per team runs the scheduled social sweep:
// the Mac switched to collector HERE (settings.collectorMode, machine-local)
// that is ALSO the team's server-designated writer. The local switch is only a
// wish; main refuses a scheduled run on a collector the server has not
// confirmed as the writer (electron/main.js _collectorWriterGate), so the
// Owner's designation in Settings › Team remains the real authority.
//
// Who may turn it ON: the roles that may run collection on their Mac at all
// (owner, admin, manager — screens/settings/scope.js isWriterMac; a solo,
// signed-out install counts as the owner's own). After the handoff the
// Manager's Mac is the collector, so a Manager can flip it on their own Mac.
// Turning it OFF is always offered while it is saved on or running.
//
// Main reads the setting once per launch (electron/collection-switch.js), so a
// change waits for a restart; the row says so and offers Restart.
//
// Pure helpers first (unit-tested without a DOM), then the render, then the
// actions (delegated `data-action`, registered on the settings route).

import { registerRouteActions } from '../../../core/events.js';
import { showToast, confirmModal } from '../../../core/toast.js';
import { row, panel, tog, btn, SCOPE_MAC } from '../row.js';
import { COLLECTOR_HERE_COPY, COLLECTION_MOVED_COPY } from '../../../components/collection-moved.js';
import { RESTART_CONFIRM, relaunchApp, QUIT_REOPEN_WORDS } from './team-capture-switch.js';
import { loadSettingsBundle } from '../../../adapters/accounts-adapter.js';
import { loadMemberships } from '../../../adapters/identity-adapter.js';

export const COLLECTOR_SETTING_KEY = 'collectorMode';
export const COLLECTOR_LABEL = 'This Mac is the team’s collector';

/** The confirm shown before turning collector mode ON. Plain words, three facts. */
export const COLLECTOR_ON_CONFIRM = Object.freeze({
  title: 'Make this Mac the team’s collector?',
  message: 'Only one Mac per team should be the collector. It must also be the team’s writer, '
    + 'which the owner sets in Settings › Team; until then no sweep runs. Keep this Mac awake, '
    + 'online and with Fanmetrics open so the scheduled sweeps can run.',
  confirmLabel: 'Make collector',
  cancelLabel: 'Not now',
});

export const COLLECTOR_OFF_CONFIRM = Object.freeze({
  title: 'Stop sweeping on this Mac?',
  message: 'Scheduled sweeps stop here after Fanmetrics restarts. Another Mac must be '
    + 'made the collector for the team’s numbers to keep updating.',
  confirmLabel: 'Stop sweeping',
  cancelLabel: 'Keep it on',
});

export const COLLECTOR_WORDS = Object.freeze({
  pendingOn: 'Saved. Sweeps start here after Fanmetrics restarts.',
  pendingOff: 'Saved. Sweeps here stop after Fanmetrics restarts.',
  onWriter: `On. ${COLLECTOR_HERE_COPY}`,
  onNotWriter: 'On, but this Mac is not the team’s writer yet, so no sweep runs. '
    + 'The owner makes this Mac the writer in Settings › Team.',
  onUnknownWriter: 'On. Sweeps run here once the team confirms this Mac as its writer.',
  env: 'On for this launch (developer override).',
  off: `Off. ${COLLECTION_MOVED_COPY}`,
  roleNo: 'Only an owner, admin or manager can make their Mac the collector.',
});

/** "Run sweep now" (1.8.4 item 5). Main decides and refuses; these are the renderer's words. */
export const SWEEP_NOW_LABEL = 'Run sweep now';
export const SWEEP_NOW_STARTED = 'Sweep started. Artists are swept one at a time; Status shows how it went.';
export const SWEEP_NOW_FAILED = 'The sweep could not start.';

/**
 * Is "Run sweep now" offered? Only where this launch actually sweeps, and (on a
 * collector switched on here) only while this Mac is the team's writer: main
 * refuses it otherwise, so a button that can only fail is not drawn. The
 * dev/test override keeps it.
 *   isWriter  identity:describe isWriter (true / false / null unknown)
 */
export function sweepNowOffered(view, effective, isWriter = null) {
  if (!(view && view.on && !view.pending && effective && effective.on === true)) return false;
  return effective.source === 'env' || isWriter === true;
}

/** The toast for a runSweepNow result. → { tone, text } */
export function sweepNowToast(res) {
  if (res && res.ok === true) return { tone: 'success', text: SWEEP_NOW_STARTED };
  const msg = res && typeof res.error === 'string' && res.error.trim() ? res.error.trim() : SWEEP_NOW_FAILED;
  return { tone: 'warn', text: msg };
}

/** The saved value, or null when settings were not read. */
export function savedCollector(settings) {
  if (!settings || typeof settings !== 'object') return null;
  return settings[COLLECTOR_SETTING_KEY] === true;
}

/** What this launch runs, from the boot payload (app:build-identity). */
export function effectiveCollector(ctx) {
  const b = ctx && ctx.buildIdentity && typeof ctx.buildIdentity === 'object' ? ctx.buildIdentity : null;
  const on = !!((ctx && ctx.automatedScrapingEnabled === true) || (b && b.automatedScrapingEnabled === true));
  const source = b && typeof b.collectionSource === 'string' ? b.collectionSource : (on ? 'setting' : 'off');
  return { on, source };
}

/**
 * The row's view.
 *   saved      settings.collectorMode (null = unread)
 *   effective  { on, source } what this launch runs
 *   isWriter   identity:describe isWriter (true / false / null unknown)
 *   canEnable  this Mac's role may turn it on
 * → { on, pending, note, control:boolean }
 */
export function collectorModeView({ saved = null, effective = { on: false, source: 'off' }, isWriter = null, canEnable = true } = {}) {
  const eff = effective && typeof effective === 'object' ? effective : { on: false, source: 'off' };
  if (eff.source === 'env') return { on: true, pending: false, note: COLLECTOR_WORDS.env, control: false };
  const runsFromSetting = eff.on === true && eff.source === 'setting';
  const on = saved === null ? runsFromSetting : saved === true;
  const pending = saved !== null && on !== runsFromSetting;
  let note;
  if (pending) note = on ? COLLECTOR_WORDS.pendingOn : COLLECTOR_WORDS.pendingOff;
  else if (!on) note = canEnable ? COLLECTOR_WORDS.off : `${COLLECTOR_WORDS.off} ${COLLECTOR_WORDS.roleNo}`;
  else if (isWriter === true) note = COLLECTOR_WORDS.onWriter;
  else if (isWriter === false) note = COLLECTOR_WORDS.onNotWriter;
  else note = COLLECTOR_WORDS.onUnknownWriter;
  // A control only where a click can do something: on (always turnable off),
  // or off with a role that may turn it on.
  const control = saved !== null && (on || canEnable);
  return { on, pending, note, control };
}

/** Is the panel drawn at all? Writer Macs, and any Mac where it is saved on or running. */
export function collectorPanelVisible({ writer = true, saved = null, effective = null } = {}) {
  return writer === true || saved === true || !!(effective && effective.on === true);
}

const COLLECTOR_ENABLE_ROLES = Object.freeze(['owner', 'admin', 'manager']);
/**
 * May this Mac's user turn collector mode ON? Matches main
 * (electron/ipc-handlers.js _collectorModeRoleRefusal): once the memberships
 * are read and the active team is known, only the role in THAT team counts.
 * Before that, the screen's own writer reading (scope.js isWriterMac) decides
 * and main stays the authority.
 */
export function canEnableCollector({ writer = true, ctx = null, identity = null } = {}) {
  const memberships = ctx && Array.isArray(ctx.cloudMemberships) ? ctx.cloudMemberships : null;
  const orgId = identity && typeof identity.orgId === 'string' && identity.orgId ? identity.orgId : null;
  if (!memberships || !orgId) return writer === true;
  const mine = memberships.find((m) => m && m.orgId === orgId) || null;
  const role = mine && typeof mine.role === 'string' ? mine.role.trim().toLowerCase() : '';
  return COLLECTOR_ENABLE_ROLES.includes(role);
}

/**
 * renderCollectorModePanel({ settings, ctx, writer, identity })
 */
export function renderCollectorModePanel({ settings = null, ctx = null, writer = true, identity = null } = {}) {
  const saved = savedCollector(settings);
  const effective = effectiveCollector(ctx);
  if (!collectorPanelVisible({ writer, saved, effective })) return '';
  const id = identity && typeof identity === 'object' && !identity.loadError ? identity : null;
  const isWriter = id && id.signedIn && id.established ? id.isWriter === true : null;
  const view = collectorModeView({ saved, effective, isWriter, canEnable: canEnableCollector({ writer, ctx, identity: id }) });
  const restart = view.pending
    ? btn({ action: 'sn-collector-restart', label: 'Restart', tone: 'ghost' })
    : '';
  const sweepNow = sweepNowOffered(view, effective, isWriter)
    ? btn({ action: 'sn-sweep-now', label: SWEEP_NOW_LABEL, tone: 'ghost' })
    : '';
  const ctl = view.control
    ? tog({ action: 'sn-collector-mode', on: view.on, label: COLLECTOR_LABEL }) + restart + sweepNow
    : ((restart + sweepNow) || '');
  return panel({
    id: 'cn-collector',
    title: 'Collector Mac',
    sub: 'Does this Mac run the team’s scheduled sweeps?',
    scope: SCOPE_MAC,
    more: 'One Mac per team sweeps the social platforms on the schedule below. The owner’s writer '
      + 'designation in Settings › Team decides which Mac that may be.',
    body: row({
      id: 'cn-collector-mode',
      label: COLLECTOR_LABEL,
      ...(ctl ? { ctl } : { val: view.on ? 'On' : 'Off' }),
      help: view.note,
    }),
  });
}

// ── actions ─────────────────────────────────────────────────────────────────

async function _patch(on) {
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  if (!api || !api.settings || typeof api.settings.patch !== 'function') return { ok: false };
  try {
    const res = await api.settings.patch({ [COLLECTOR_SETTING_KEY]: on === true });
    if (res && res.success !== false) return { ok: true };
    // Main refuses without an owner, admin or manager role (1.8.4); say why.
    return { ok: false, error: res && typeof res.error === 'string' && res.code === 'E_COLLECTOR_ROLE' ? res.error : null };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Read the team memberships once if this Settings page has not (ctx.cloudMemberships
 * not an array). The read also tells main the role (ipc-handlers _noteMembershipRoles).
 */
export async function ensureMembershipsRead(ctx, load = loadMemberships) {
  if (!ctx || Array.isArray(ctx.cloudMemberships)) return false;
  try {
    const res = await load();
    if (res && res.ok && Array.isArray(res.memberships)) {
      ctx.cloudMemberships = res.memberships;
      return true;
    }
  } catch (_) { /* main refuses with its own words */ }
  return false;
}

export const collectorModeActions = {
  'sn-collector-mode': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const saved = savedCollector(ctx && ctx.settings);
    // Never flip a switch whose current position was not read.
    if (saved === null) return;
    const want = !saved;
    const go = await confirmModal(want ? { ...COLLECTOR_ON_CONFIRM } : { ...COLLECTOR_OFF_CONFIRM, tone: 'danger' });
    if (!go) return;
    // Main allows ON only from the team role it last read in this launch. If
    // this Settings page has not read it yet, read it now — the same
    // identity:memberships read Settings › Account makes. A failed read leaves
    // main to refuse (fail-closed) with its own words.
    if (want) await ensureMembershipsRead(ctx);
    const r = await _patch(want);
    if (!r.ok) showToast('error', r.error || 'Couldn’t change that setting.');
    try {
      ctx.settings = await loadSettingsBundle();
    } catch (_) { /* repaint from what the store held */ }
    if (typeof ctx._render === 'function') ctx._render();
  },
  'sn-sweep-now': async (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
    if (!api || !api.scrape || typeof api.scrape.runSweepNow !== 'function') {
      showToast('warn', SWEEP_NOW_FAILED);
      return;
    }
    if (target && 'disabled' in target) target.disabled = true;
    let res = null;
    try { res = await api.scrape.runSweepNow(); } catch (_) { res = null; }
    if (target && 'disabled' in target) target.disabled = false;
    const t = sweepNowToast(res);
    showToast(t.tone, t.text);
  },
  'sn-collector-restart': async (_target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const go = await confirmModal({ ...RESTART_CONFIRM, tone: 'danger' });
    if (!go) return;
    const r = await relaunchApp();
    if (!r.ok) showToast('warn', QUIT_REOPEN_WORDS);
  },
};

registerRouteActions('settings', collectorModeActions);
