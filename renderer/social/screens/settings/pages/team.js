// screens/settings/pages/team.js — Settings › Team (DESIGN-1.6 §5.9).
//
// "Who is on your team, and which Macs share data?" One page for the team
// story that used to be split across Organization, Account, Team & devices and
// Sync (audit settings-shell-team-split):
//   · Organization        — name, avatar, accent (admin edits)
//   · This Mac's account  — sign-in, organization, team sync switch, devices
//                           and this Mac's role (sections/account.js)
//   · Sync between Macs   — when sync runs, with Sync now inline
//   · Invite a teammate   — issue / copy / revoke (sections/team.js)
// The replication doctrine moved to Advanced › How sync works.
//
// TODO (not built — no backend): "Make someone else admin…". The IPC contract
// has no admin-transfer channel (team:cloud:* offers invite issue/accept/
// revoke, device enrol/set-writer/revoke and member revoke; a re-invite can
// change a member's role but never to owner), so no row is drawn rather than a
// control that could not work. See the unit report.

import { registerSettingsSection } from '../view.js';
import { head, panel, SCOPE_TEAM } from '../row.js';
import { renderOrganizationPanel, loadOrganizationSection } from '../sections/organization.js';
import { renderAccountSection, loadAccountSection } from '../sections/account.js';
import { renderTeamSection, loadTeamSection } from '../sections/team.js';
import { editionSwitchRow, editionsPanel, loadSyncSection } from '../sections/sync.js';

export function renderTeamPage(vm, ctx) {
  const c = ctx || {};
  return head({
    title: 'Team',
    sub: 'Who is on your team, and which Macs share data?',
  })
    + renderOrganizationPanel(vm, c)
    + renderAccountSection(vm, c)
    + panel({
      id: 'tm-sync',
      title: 'Sync between Macs',
      sub: 'When does this Mac share with your team?',
      scope: SCOPE_TEAM,
      // The switch first; the old observation "Sync now" stays off the page while
      // editions are off (the old push is off for v1), and the Editions panel owns
      // the per-role button when they are on.
      body: editionSwitchRow(vm),
    })
    + editionsPanel(vm)
    + renderTeamSection(vm, c);
}

export async function loadTeamPage(state) {
  if (!state) return;
  // The identity read first: the invite form and the account panel both
  // decide what to draw from it.
  await loadAccountSection(state).catch(() => {});
  await Promise.all([
    loadOrganizationSection(state).catch(() => {}),
    loadTeamSection(state).catch(() => {}),
    loadSyncSection(state).catch(() => {}),
  ]);
}

// No badge: being signed out, or having invited nobody, is a configuration,
// not a fault.
registerSettingsSection('team', {
  render: renderTeamPage,
  load: loadTeamPage,
});
