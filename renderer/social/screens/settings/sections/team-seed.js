// screens/settings/sections/team-seed.js — Settings › Team, "Publish streaming
// history to the team" (PLAN-TEAM-SYNC U9, owner gate G4).
//
// ONE owner-only action. The team's main computer (the evidence writer, the
// Mac that runs the social sweeps) sends the streaming and pitch history it
// already holds to the team server as the first shared copy of each artist and
// service, so a Mac that joins later (the boss's Mac mini) starts with the same
// numbers. Everything that decides — who may, what is missing, whether the
// server is ready, the locks — lives in main (electron/v2/sync/service-seed.js);
// this file draws the door, asks first, and prints main's own words.
//
// Visibility: drawn only on the writer Mac with team streaming sync on
// (edition status role 'writer' and its serviceEditions half present).
// Teammates never see it. Main refuses anyone else anyway.
//
// Flow: press -> dry run (nothing sent) -> a confirmation that names what goes
// and says it runs once -> run, with "Publishing 3 of 14 · Elias · Spotify" while
// it works -> main's result sentence stays on the panel.

import { registerRouteActions } from '../../../core/events.js';
import { showToast, confirmModal } from '../../../core/toast.js';
import { row, panel, btn, SCOPE_TEAM } from '../row.js';

const SERVICE_LABEL = Object.freeze({
  spotify: 'Spotify', apple: 'Apple Music', amazon: 'Amazon Music', pandora: 'Pandora', pitches: 'Pitches',
});
const PROGRESS_MS = 1000;
// Test seam (node:test has no DOM, where confirmModal always answers "no").
let confirmAsk = confirmModal;
export function _setConfirmForTests(fn) { confirmAsk = typeof fn === 'function' ? fn : confirmModal; }

function bridge() {
  const a = typeof window !== 'undefined' ? window.api : null;
  return a && a.sync && typeof a.sync === 'object' ? a.sync : null;
}

function fmtCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function seedState(vm) {
  const s = vm && vm.teamSeed && typeof vm.teamSeed === 'object' ? vm.teamSeed : null;
  return s || null;
}

/** True when this Mac may see the action at all. */
export function seedVisible(vm) {
  const s = seedState(vm);
  return !!(s && s.role === 'writer' && s.serviceOn === true);
}

function progressLine(p) {
  if (!p || p.state !== 'running' || !Number.isFinite(p.total) || p.total <= 0) return null;
  const n = Math.min(p.total, (Number(p.done) || 0) + 1);
  const cur = p.current && p.current.artist ? ` · ${p.current.artist} · ${p.current.label || SERVICE_LABEL[p.current.service] || p.current.service}` : '';
  return `Publishing ${n} of ${p.total}${cur}`;
}

// Sync-wire fix round 1. An artist brought back from the archive after the
// switch has no shared history until this runs again (the run skips archived
// artists, like the base editions do).
export const ARCHIVE_WORDS = 'Bring an artist back from the archive? Run this again so the team gets that artist’s history; it only sends what is missing.';
// The main computer no longer has its record that the team switched (settings
// reset, a fresh profile): teammates' Macs refuse its updates for artists with
// shared streaming history until a run records it again.
export const CUTOVER_LOST_LABEL = 'Teammates aren’t receiving this Mac’s updates';
export const CUTOVER_LOST_WORDS = 'This Mac lost its record that the team switched to shared streaming history, '
  + 'so the other computers refuse its updates for artists with shared history. Press Publish… above to record it again; '
  + 'nothing is sent twice.';

/** The panel, or '' when this Mac is not the team's main computer. */
export function renderSeedPanel(vm) {
  if (!seedVisible(vm)) return '';
  const s = seedState(vm);
  const busy = s.busy === 'checking' || s.busy === 'running';
  const label = s.busy === 'checking' ? 'Checking…' : (s.busy === 'running' ? 'Publishing…' : 'Publish…');
  const notice = s.notice && typeof s.notice.text === 'string' && s.notice.text ? s.notice : null;
  const progress = s.busy === 'running' ? progressLine(s.progress) : null;
  const body = row({
    id: 'tm-seed-run',
    state: notice && notice.kind === 'error' ? 'bad' : 'na',
    label: 'Publish streaming history to the team',
    ctl: btn({ action: 'sn-team-seed', label, disabled: busy }),
    help: 'Sends the streaming and pitch history this Mac already holds to the team server, once, '
      + 'so every computer on the team starts from the same numbers. Artists and services the team '
      + 'already has are left alone, and you see what goes before anything is sent. '
      + ARCHIVE_WORDS,
  });
  // Fix round 1: this Mac lost its record of the switch (main's cutoverLost).
  const lost = s.cutoverLost === true && !busy
    ? row({ id: 'tm-seed-lost', state: 'bad', label: CUTOVER_LOST_LABEL, ctl: '', help: CUTOVER_LOST_WORDS })
    : '';
  return panel({
    id: 'tm-seed',
    title: 'Streaming history',
    sub: 'Does the rest of the team have the history this Mac collected before team sync?',
    scope: SCOPE_TEAM,
    body: body + lost,
    foot: progress || (notice ? notice.text : null),
  });
}

// ── actions ─────────────────────────────────────────────────────────────────

function patch(ctx, next) {
  const chassis = ctx.settingsChassis && typeof ctx.settingsChassis === 'object' ? ctx.settingsChassis : {};
  const cur = chassis.teamSeed && typeof chassis.teamSeed === 'object' ? chassis.teamSeed : {};
  ctx.settingsChassis = { ...chassis, teamSeed: { ...cur, ...next } };
  return ctx.settingsChassis.teamSeed;
}
function read(ctx) {
  const chassis = ctx.settingsChassis && typeof ctx.settingsChassis === 'object' ? ctx.settingsChassis : {};
  return chassis.teamSeed && typeof chassis.teamSeed === 'object' ? chassis.teamSeed : {};
}
function repaint(ctx) { if (typeof ctx._render === 'function') ctx._render(); }

// Sync-wire fix round 2: the run that sends everything also switches the
// whole team to shared streaming history, for good. The confirmation says so
// whenever the team has not switched yet (plan.cutoverDone from main), also
// when nothing is left to send.
export const CUTOVER_CONFIRM_WORDS = 'When everything is on the team server, the whole team switches to shared streaming history. '
  + 'This can’t be undone: from then on the team’s numbers no longer carry streaming and pitch history, '
  + 'and every Mac, this one included, needs the team lock for each streaming capture, import and pitch change.';

function sendable(plan) {
  return (plan && Array.isArray(plan.items) ? plan.items : []).filter((i) => i && (i.state === 'missing' || i.state === 'changed'));
}

/** The confirmation's words: what goes, how much, that it runs once, and the switch. */
export function confirmMessage(plan) {
  const items = sendable(plan);
  const switching = !(plan && plan.cutoverDone === true);
  const tail = switching ? `\n\n${CUTOVER_CONFIRM_WORDS}` : '';
  if (!items.length) {
    return 'The team server already has all the history this Mac holds, so nothing is sent.' + tail;
  }
  const rowsOf = (i) => `${fmtCount(i.rows)} ${i.rows === 1 ? 'row' : 'rows'}`;
  const lines = items.slice(0, 6).map((i) => `${i.artist} · ${SERVICE_LABEL[i.service] || i.service} · ${rowsOf(i)}${i.state === 'changed' ? ' · newer than the team’s copy' : ''}`);
  if (items.length > 6) lines.push(`and ${items.length - 6} more`);
  const pairs = `${items.length} artist and service ${items.length === 1 ? 'pair' : 'pairs'}`;
  const rows = items.reduce((n, i) => n + (Number(i.rows) || 0), 0);
  const already = plan.shared > 0
    ? ` The team already has ${plan.shared} more; ${plan.shared === 1 ? 'it stays' : 'they stay'} as ${plan.shared === 1 ? 'it is' : 'they are'}.`
    : '';
  return `This sends the history this Mac holds for ${pairs} (${fmtCount(rows)} rows) to the team server, `
    + `as the first shared copy of each.${already}\n\n`
    + 'It runs once. Running it again later only sends what is still missing, and nothing on this Mac changes. '
    + 'Every computer on the team should have this version of the app first.\n\n'
    + lines.join('\n') + tail;
}

const UNKNOWN_WORDS = 'The team server did not answer, so the result is unknown. Run it again; it only sends what is still missing.';
export const CUTOVER_TOAST = 'Team switched to shared streaming history';

/**
 * Release 18 sync-wire: a run's answer -> { failed, text, toast }. The
 * notice is main's result sentence followed by main's switch-over sentence
 * (cutoverText): "Team switched to shared streaming history." only when
 * main recorded the cutover; otherwise the honest reason and what to retry
 * (the result sentence names every artist and service that did not go).
 */
export function seedOutcome(r) {
  const base = (r && (r.text || r.message)) || UNKNOWN_WORDS;
  const cut = r && r.cutover && typeof r.cutover === 'object' ? r.cutover : null;
  const extra = r && typeof r.cutoverText === 'string' && r.cutoverText ? r.cutoverText : null;
  const text = extra ? `${base} ${extra}` : base;
  const switched = !!(cut && cut.done === true);
  const failed = !r || r.ok !== true || (Array.isArray(r.failed) && r.failed.length > 0) || r.stopped === true || (!!cut && !switched);
  let toast = null;
  if (!failed && switched && cut.already !== true) toast = { kind: 'success', text: CUTOVER_TOAST };
  else if (!failed && r.published > 0) toast = { kind: 'success', text: 'Streaming history published to the team' };
  else if (failed) toast = { kind: 'warn', text: 'The team hasn’t switched to shared streaming history yet. The details are on the Team page.' };
  return { failed, text, toast, switched };
}

export const teamSeedActions = {
  'sn-team-seed': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = read(ctx);
    if (s.busy) return;
    const api = bridge();
    if (!api || typeof api.seedServiceHistory !== 'function') {
      patch(ctx, { notice: { kind: 'error', text: 'This build can’t publish history to the team.' } });
      repaint(ctx);
      return;
    }
    patch(ctx, { busy: 'checking', notice: null, progress: null });
    repaint(ctx);

    let plan;
    try { plan = await api.seedServiceHistory('plan'); } catch (_) { plan = null; }
    if (!plan || plan.ok !== true) {
      patch(ctx, { busy: null, notice: { kind: 'error', text: (plan && plan.message) || 'The team server did not answer, so nothing was sent.' } });
      repaint(ctx);
      return;
    }
    // Fix round 1: nothing missing still RUNS. That run is what records the
    // switch to shared streaming history after a run whose record was not
    // saved, or on a main computer that lost it, and it reports any artist or
    // service that could not be read or matched.
    // Fix round 2: the switch is permanent and changes every Mac, so the
    // question is asked whenever this run could make it (main says the team
    // has not switched yet), even with nothing to send. Only a run that can
    // neither send nor switch goes without one.
    const toSend = sendable(plan).length || (Number(plan.missing) || 0) + (Number(plan.changed) || 0);
    const nothingToSend = !toSend;
    if (!nothingToSend || plan.cutoverDone !== true) {
      patch(ctx, { busy: null });
      repaint(ctx);
      const go = await confirmAsk({
        title: nothingToSend ? 'Switch the team to shared streaming history?' : 'Publish streaming history to the team?',
        message: confirmMessage(plan),
        confirmLabel: nothingToSend ? 'Switch the team' : 'Publish history',
        cancelLabel: 'Not now',
      });
      if (!go) return;
    }

    patch(ctx, { busy: 'running', notice: null, progress: { state: 'running', done: 0, total: toSend, current: null } });
    repaint(ctx);
    const setI = typeof setInterval === 'function' ? setInterval : null;
    const timer = setI ? setI(async () => {
      try {
        const p = await api.seedServiceHistory('progress');
        if (p && p.ok && p.progress && read(ctx).busy === 'running') { patch(ctx, { progress: p.progress }); repaint(ctx); }
      } catch (_) { /* the run's own answer still arrives */ }
    }, PROGRESS_MS) : null;
    let r;
    try { r = await api.seedServiceHistory('run'); } catch (_) { r = null; } finally { if (timer) clearInterval(timer); }

    const outcome = seedOutcome(r);
    const news = !!(r && (r.published > 0 || (r.cutover && r.cutover.done === true && r.cutover.already !== true)));
    patch(ctx, { busy: null, progress: null, notice: { kind: outcome.failed ? 'error' : (news || !nothingToSend ? 'success' : 'info'), text: outcome.text } });
    if (outcome.switched) patch(ctx, { cutoverLost: false });
    repaint(ctx);
    if (outcome.toast) showToast(outcome.toast.kind, outcome.toast.text);
  },
};

registerRouteActions('settings', teamSeedActions);

/**
 * load(state): whether this Mac is the team's main computer with team streaming
 * sync on. Local only (the edition status), no network. A run in flight
 * survives a reload of the section.
 */
export async function loadSeedSection(state) {
  if (!state) return;
  const api = bridge();
  let role = 'off';
  let serviceOn = false;
  let cutoverLost = false;
  if (api && typeof api.editionStatus === 'function') {
    try {
      const raw = await api.editionStatus();
      const r = raw && typeof raw === 'object' ? raw : {};
      role = r.role === 'writer' || r.role === 'reader' ? r.role : 'off';
      serviceOn = !!(r.serviceEditions && typeof r.serviceEditions === 'object');
      cutoverLost = serviceOn && r.serviceEditions.cutoverLost === true;
    } catch (_) { role = 'off'; serviceOn = false; cutoverLost = false; }
  }
  const chassis = state.settingsChassis && typeof state.settingsChassis === 'object' ? state.settingsChassis : {};
  const prior = chassis.teamSeed && typeof chassis.teamSeed === 'object' ? chassis.teamSeed : {};
  state.settingsChassis = {
    ...chassis,
    teamSeed: {
      role, serviceOn, cutoverLost,
      busy: prior.busy === 'running' ? 'running' : null,
      progress: prior.busy === 'running' ? prior.progress || null : null,
      notice: prior.busy === 'running' ? null : (prior.notice || null),
    },
  };
}
