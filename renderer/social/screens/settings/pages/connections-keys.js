// screens/settings/pages/connections-keys.js — Settings › Connections & keys
// (DESIGN-1.6 §5.9).
//
// "Which sign-ins and keys does {artist} need, and when does collection run?"
//   · Sign-ins and keys — one row per service, grouped Needs you / Working /
//     Optional (screens/connections/view.js `renderConnectionsView`, the old
//     API connections page)
//   · Collector Mac (1.8.4) — "This Mac is the team's collector"
//     (sections/collector-mode.js)
//   · Schedule (writer Macs only) — the live "Automatic collection" switch and
//     run hour, with frequency, day and per-artist inclusion because
//     electron/main.js and scraper-runner.js read them (sections/collector.js)
//   · This Mac's part in collection — connected services, the for-Artists
//     portals and the designated collector, each read live (fix round
//     2026-09-25), moved from the retired Collector node page
//   · Browser sign-ins — the read-only session list
//
// BADGE: the count of service rows that need the owner (revoked, expired,
// failing). Their Reconnect / Set up button is on this page, so the badge
// marks something fixable here (§5.9 "Badges only mark fixable items"). It
// appears only while this page's own read is loaded; nothing is guessed.

import { registerSettingsSection } from '../view.js';
import { head, panel, readSettings, SCOPE_MAC } from '../row.js';
import { renderApiConnectionsSection, loadApiConnectionsSection } from '../sections/api-connections.js';
import {
  renderSchedulePanel, renderCollectionRolePanel, renderSessionsPanel, loadCollectorSection,
} from '../sections/collector.js';
import { renderCollectorModePanel } from '../sections/collector-mode.js';
import { connectionRowSummary } from '../../../adapters/connections-adapter.js';
import { deriveConnectionRemedyVM } from '../../../adapters/connection-error-adapter.js';
import { isWriterMac } from '../scope.js';
import { loadPersonasVM } from '../../../adapters/personas-adapter.js';
import { loadIdentityVM } from '../../../adapters/identity-adapter.js';

/**
 * platformKey → the artist's stored username, from the artist's accounts
 * (the personas read: every account row carries its platform key and
 * username). Rows it cannot name keep "account 2" (screens/connections/
 * view.js `accountNameFor`). Fix round 2026-09-25: §5.9 "with the account
 * named".
 */
export function accountHandlesFrom(personasVM) {
  const list = personasVM && Array.isArray(personasVM.personas) ? personasVM.personas : null;
  if (!list) return null;
  const out = {};
  for (const p of list) {
    const platforms = p && Array.isArray(p.platforms) ? p.platforms : [];
    for (const pl of platforms) {
      if (!pl || !pl.platformKey || !pl.username) continue;
      if (!Object.prototype.hasOwnProperty.call(out, pl.platformKey)) out[pl.platformKey] = String(pl.username);
    }
  }
  return out;
}

function artistName(ctx) {
  const ws = ctx && ctx.workspace;
  const artists = ws && Array.isArray(ws.artists) ? ws.artists : [];
  const a = artists.find((x) => x && x.id === (ctx && ctx.activeArtistId));
  return a && a.name ? String(a.name) : null;
}

export function renderConnectionsKeysPage(vm, ctx) {
  const c = ctx || {};
  const who = artistName(c);
  // null = not read: the Schedule panel then draws its failed-read rows.
  const settings = readSettings(c.settings) || readSettings(vm && vm.settings);
  const workspace = c.workspace || (vm && vm.workspace) || null;
  const artists = (workspace && Array.isArray(workspace.artists)) ? workspace.artists : null;
  const collector = (vm && vm.collector && typeof vm.collector === 'object') ? vm.collector : null;
  const writer = isWriterMac(vm, c);

  const keys = panel({
    id: 'ck-keys',
    title: 'Sign-ins and keys',
    sub: who ? `Which sign-ins and keys does ${who} need?` : 'Which sign-ins and keys does this artist need?',
    scope: `${SCOPE_MAC}, in its Keychain.`,
    body: renderApiConnectionsSection(vm, {
      ...c,
      settingsEmbed: true,
      accountHandles: (vm && vm.accountHandles) || c.accountHandles || null,
    }),
  });

  return head({
    title: 'Connections & keys',
    sub: 'What does collection need from you, and when does it run?',
  })
    + keys
    // 1.8.4: which Mac sweeps for the team (drawn on writer Macs, and anywhere it is on).
    + renderCollectorModePanel({ settings, ctx: c, writer, identity: (vm && vm.identity) || c.cloudIdentity || null })
    + (writer ? renderSchedulePanel(settings, artists, c.automatedScrapingEnabled) : '')
    + renderCollectionRolePanel({
      discOpen: !!(c.settingsDisc && c.settingsDisc['cn-how']),
      connections: (vm && vm.connections) || null,
      identity: (vm && vm.identity) || c.cloudIdentity || null,
      writer,
    })
    + renderSessionsPanel(collector);
}

export async function loadConnectionsKeysPage(state) {
  if (!state) return;
  const artistId = state.activeArtistId || null;
  const [, , personas, identity] = await Promise.all([
    loadApiConnectionsSection(state).catch(() => {}),
    loadCollectorSection(state).catch(() => {}),
    artistId ? loadPersonasVM(artistId).catch(() => null) : Promise.resolve(null),
    // Local read (identity:describe): the evidence-writer flag the
    // "Designated collector" row states. Never throws (the adapter resolves
    // a refusal to a VM carrying `loadError`).
    loadIdentityVM().catch(() => null),
  ]);
  // A slow read for the artist the owner already switched away from is dropped.
  if ((state.activeArtistId || null) !== artistId) return;
  state.settingsChassis = {
    ...(state.settingsChassis || {}),
    accountHandles: accountHandlesFrom(personas),
    identity,
  };
}

/** The count of service rows that need the owner, from this page's own read. */
export function connectionsKeysBadge(vm) {
  const apiVMs = vm && vm.connections && Array.isArray(vm.connections.apiVMs)
    ? vm.connections.apiVMs
    : null;
  if (!apiVMs) return null;
  let n = 0;
  for (const v of apiVMs) {
    if (!v || v.authModel === 'frozen' || v.authModel === 'blocked') continue;
    const sum = connectionRowSummary(v, v.connected ? deriveConnectionRemedyVM(v) : null);
    if (sum.tone === 'bad' || sum.tone === 'warn') n += 1;
  }
  if (n === 0) return null;
  return {
    state: 'bad',
    count: n,
    help: n === 1 ? '1 sign-in needs you' : `${n} sign-ins need you`,
  };
}

registerSettingsSection('connections-keys', {
  render: renderConnectionsKeysPage,
  load: loadConnectionsKeysPage,
  badge: connectionsKeysBadge,
});
