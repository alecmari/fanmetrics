// screens/status/index.js — the Status route: "Is everything working?" (1.6 B5).
//
// Route 'status', in the sidebar footer for EVERY role (a reader's Mac has a
// disk, a backup and an update too; its capture rows are simply not built).
// Data: state.statusData (handlers.js load()) through adapters/status-adapter.js.
// The Team sync row is answered by adapters/status-sync-adapter.js (a hook:
// "Not set up yet" until editions are wired).
import { registerScreen } from '../../core/screens.js';
import { load } from './handlers.js';
import { renderStatus } from './view.js';
import { buildStatusVM, backupSheetVM } from '../../adapters/status-adapter.js';
import { safetyNoticesFrom, syncTone } from '../../adapters/sync-safety-adapter.js';
import { roleOf } from '../../state/collect-role.js';
import { automatedScrapingEnabledFrom } from '../../components/collection-moved.js';
import { storageRowVM, storageSheetVM, diagSheetVM } from './tools-adapter.js';

// The housekeeping card + its sheets (state.statusTools, handlers.js).
function toolsVM(t) {
  const tools = t || {};
  const sh = tools.sheet || null;
  const scan = tools.scan || (tools.scanCode ? { ok: false, code: tools.scanCode } : null);
  return {
    storage: storageRowVM(scan, { loading: tools.scanning === true, nowMs: Date.now() }),
    storageSheet: sh && sh.kind === 'storage' ? storageSheetVM(scan, { ...sh, loading: tools.scanning === true }) : null,
    diagSheet: sh && sh.kind === 'diag' ? diagSheetVM(sh) : null,
  };
}

registerScreen('status', {
  render: (state, ctx) => {
    const d = state.statusData || null;
    ctx.statusData = d;
    ctx.statusTools = state.statusTools || null;
    const role = roleOf(state.collectRole);
    const org = state.organization || state.org || null;
    const artistList = state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [];
    // 1.8.3: the safety-net warning cards, built here so status-adapter.js never imports them.
    const extra = d && d.raw
      ? safetyNoticesFrom({
        edition: d.edition || null,
        flags: d.safety ? d.safety.flags : null,
        crosscheck: d.safety ? d.safety.crosscheck : null,
        artists: artistList,
        confirm: d.syncConfirm || null,
        busy: d.syncBusy || null,
        undoPick: d.undoPick || null,
      })
      : [];
    const vm = d && d.raw
      ? buildStatusVM({
        raw: d.raw,
        sync: d.sync,
        role,
        nowMs: Date.now(),
        orgName: org && typeof org.name === 'string' ? org.name : '',
        keep: d.keep,
        busy: d.busy || null,
        // fix16 w-ui: the hold / partition notices.
        edition: d.edition || null,
        artists: artistList,
        extraNotices: extra,
        syncConfirm: d.syncConfirm || null,
        syncBusy: d.syncBusy || null,
        // The Schedule block has a switch only where this build runs it.
        scheduleRunsHere: automatedScrapingEnabledFrom(state),
        // 1.9 R3: the Team sync row reads the same tone as the topbar dot.
        syncTone: syncTone({ sync: d.sync, edition: d.edition || null, flags: d.safety ? d.safety.flags : null, crosscheck: d.safety ? d.safety.crosscheck : null }),
      })
      : null;
    const sheet = d && d.sheet ? backupSheetVM(d.sheet) : null;
    return renderStatus(vm, { loading: !d || d.loading === true, error: d ? d.error : '', sheet, tools: toolsVM(state.statusTools), open: d ? d.open : null });
  },
  load,
  ctxKeys: ['statusData', 'statusTools'],
});

export { renderStatus, load };
