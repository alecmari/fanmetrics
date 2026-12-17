// screens/settings/pages/artists.js — Settings › Artists (DESIGN-1.6 §5.9).
//
// "Which artists does this workspace follow, and how are their accounts
// grouped?" Editing an artist happens in Roster › Edit (the artist sheet);
// this page links there and keeps the workspace-wide choices:
//   · Artists     — the list, each with Edit (the same artist sheet Roster
//                   opens), plus Add artist and a door to Roster
//   · Workspace   — name, time zone, Mode (moved from the Workspace page)
//   · Personas    — the selected artist's account groups (moved from the
//                   Personas page)

import { registerSettingsSection } from '../view.js';
import { head, row } from '../row.js';
import {
  artistsPanel, renderWorkspaceIdentityPanel, loadWorkspaceSection,
} from '../sections/workspace.js';
import { renderPersonasSection, loadPersonasSection } from '../sections/personas.js';

function rosterRow() {
  return row({
    id: 'ar-roster',
    label: 'Roster',
    ctl: '<a class="sn-btn sn-ghost" data-action="route" data-route="roster" href="#/roster">Open Roster</a>',
    help: 'Every artist side by side. Edit an artist’s accounts and history from there or with Edit below.',
  });
}

export function renderArtistsPage(vm, ctx) {
  const c = ctx || {};
  const workspace = c.workspace || (vm && vm.workspace) || null;
  const releasesById = (vm && vm.artistReleases && typeof vm.artistReleases === 'object')
    ? vm.artistReleases
    : null;
  return head({
    title: 'Artists',
    sub: 'Which artists does this workspace follow, and how are their accounts grouped?',
  })
    + artistsPanel(workspace, releasesById, rosterRow())
    + renderWorkspaceIdentityPanel(vm, c)
    + renderPersonasSection(vm, c);
}

export async function loadArtistsPage(state) {
  await Promise.all([
    loadWorkspaceSection(state).catch(() => {}),
    loadPersonasSection(state).catch(() => {}),
  ]);
}

registerSettingsSection('artists', {
  render: renderArtistsPage,
  load: loadArtistsPage,
});
