// screens/settings/pages/data.js — Settings › Data & backups (DESIGN-1.6 §5.9).
//
// "What is stored on this Mac, and how do you back it up or move it?"
//   · Retention        — how long run and health logs stay
//   · On this disk     — the live storage count, with backup pruning (the one
//                        irreversible action, still behind its two-step confirm)
//   · Export & backups — Reports, workspace export / import, artist setup,
//                        and one sentence on what an export contains
//   · Google Sheets    — credentials, Sync now (disabled until a spreadsheet ID
//                        is set) and auto-sync, in ONE place
// The Danger zone is deleted (it had nothing to run), and its old id resolves
// here. The dated row census moved to Advanced.

import { registerSettingsSection } from '../view.js';
import { head, panel, SCOPE_MAC } from '../row.js';
import { renderDataSection, sheetsRows, loadDataSection } from '../sections/data.js';
import { transferRows } from '../sections/workspace.js';
import { renderSheetsServiceRow } from '../../connections/view.js';

export function renderDataPage(vm, ctx) {
  const c = ctx || {};
  return head({
    title: 'Data & backups',
    sub: 'What is stored on this Mac, and how do you back it up or move it?',
    scope: SCOPE_MAC,
  })
    + renderDataSection(vm, { ...c, transferRowsHtml: transferRows(c) })
    + panel({
      id: 'da-sheets',
      title: 'Google Sheets',
      sub: 'Should your numbers also land in a spreadsheet?',
      scope: SCOPE_MAC,
      body: sheetsRows(vm, c, renderSheetsServiceRow(c)),
    });
}

export async function loadDataPage(state) {
  if (!state) return;
  await loadDataSection(state);
  if (!state.sheets || typeof state.sheets !== 'object') {
    state.sheets = { config: null, connection: null, lastSync: null };
  }
  const sheetsApi = (typeof window !== 'undefined' && window.api && window.api.sheets) || null;
  if (state.sheets.config == null && sheetsApi && typeof sheetsApi.loadConfig === 'function') {
    state.sheets.config = await sheetsApi.loadConfig().catch(() => null);
    if (state.sheets.config && state.sheets.config.lastSync && state.sheets.lastSync == null) {
      state.sheets.lastSync = state.sheets.config.lastSync;
    }
  }
}

registerSettingsSection('data', {
  render: renderDataPage,
  load: loadDataPage,
});
