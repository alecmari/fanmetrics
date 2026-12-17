// screens/settings/pages/advanced.js — Settings › More › Advanced
// (DESIGN-1.6 §5.9 "collapsed groups (Materials: Grain; accent sliders;
// diagnostics)").
//
// "What's under the hood?" Every group starts collapsed; opening one is the
// owner's choice (`ctx.settingsDisc`).
//   · Materials            — grain, accent hue and strength, retired controls
//   · Collection accuracy  — "Keep exact counts over rounded ones" (read by
//                            scraper-runner.js at save time), only where this
//                            app collects
//   · This build           — version, revision, design generation, paired Macs
//   · Sync details         — what sharing is doing on this Mac right now (1.8.3)
//   · How sync works       — transport, pause, skew, conflicts, repair and the
//                            received-evidence ledger (moved from Sync)
//   · Engine decisions     — the register, as reference (moved from Engine &
//                            insights; no badge, nothing to set)
//   · Stored rows          — the dated row census (moved from Data & storage)

import { registerSettingsSection } from '../view.js';
import { head, panel, disc, readSettings, SCOPE_MAC, SCOPE_TEAM, SCOPE_READONLY } from '../row.js';
import { renderAdvancedMaterialsRows } from '../sections/appearance.js';
import { preferExactRow } from '../sections/collector.js';
import { buildRows, loadDiagnosticsSection, syncDebugRows, loadSyncDebugSection } from '../sections/diagnostics.js';
import { syncDoctrineRows, syncEvidencePanel, loadSyncSection } from '../sections/sync.js';
import { engineDecisionsBody } from '../sections/engine.js';
import { renderStoreCensusRows } from '../sections/data.js';
import { loadSettingsBundle } from '../../../adapters/accounts-adapter.js';
import { automatedScrapingEnabledFrom } from '../../../components/collection-moved.js';

function group(ctx, id, title, sub, scope, body) {
  const open = !!(ctx.settingsDisc && ctx.settingsDisc[id]);
  return panel({
    id,
    title,
    sub,
    scope,
    body: disc(id, `${open ? 'Hide' : 'Show'} ${title.charAt(0).toLowerCase()}${title.slice(1)}`, body, open),
  });
}

export function renderAdvancedPage(vm, ctx) {
  const c = ctx || {};
  // null = not read (a failed read is `{}`): the row says so, never a default.
  const settings = readSettings(c.settings);
  const collects = automatedScrapingEnabledFrom(c);
  return head({
    title: 'Advanced',
    sub: 'What is under the hood, for when you need it?',
  })
    + group(c, 'adv-materials', 'Materials', 'What else about the look can you fine-tune?', SCOPE_MAC,
      renderAdvancedMaterialsRows(c))
    + (collects
      ? group(c, 'adv-accuracy', 'Collection accuracy', 'Which number wins when two captures disagree?',
        SCOPE_MAC, preferExactRow(settings))
      : '')
    + group(c, 'adv-build', 'This build', 'Which version is this Mac running?',
      `${SCOPE_READONLY}. Read from the app running on this Mac.`,
      buildRows(vm, c))
    + group(c, 'adv-syncdebug', 'Sync details', 'What is sharing doing on this Mac right now?',
      `${SCOPE_READONLY}. Read from this Mac.`, syncDebugRows(vm, c))
    + group(c, 'adv-sync', 'How sync works', 'What moves between your Macs, and what happens when they disagree?',
      SCOPE_TEAM, syncDoctrineRows(vm) + syncEvidencePanel(vm))
    + group(c, 'adv-engine', 'Engine decisions', 'Which rules are still waiting on a decision?',
      `${SCOPE_READONLY}. The same on every Mac running this version.`,
      engineDecisionsBody())
    + group(c, 'adv-census', 'Stored rows', 'How many rows did each platform have at the last count?',
      `${SCOPE_READONLY}. Counted on this Mac.`, renderStoreCensusRows());
}

export async function loadAdvancedPage(state) {
  if (!state) return;
  await Promise.all([
    loadDiagnosticsSection(state).catch(() => {}),
    loadSyncSection(state).catch(() => {}),
    loadSyncDebugSection(state).catch(() => {}),
    state.settings ? Promise.resolve() : loadSettingsBundle()
      .then((s) => { state.settings = s; })
      .catch(() => {}),
  ]);
}

registerSettingsSection('advanced', {
  render: renderAdvancedPage,
  load: loadAdvancedPage,
});
