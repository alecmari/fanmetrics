// screens/settings/sections/diagnostics.js — build identity, paired devices,
// and the three switches that moved out of "Diagnostics & about".
//
// 1.6 SETTINGS IA (2026-09-25 optimize-16 w1a): "Diagnostics & about" (old id
// `diagnostics`, an alias of `advanced` now) is retired as a page.
//   · General › Updates        — "Check for updates automatically"
//   · General › Menu bar       — "Show streams in the menu bar"
//   · Alerts & insights        — "Desktop notifications"
//   · Advanced › This build    — product, version, revision, design generation
//                                and paired devices (each read live, never a
//                                constant typed into the page)
// DELETED as evidenced no-ops or false claims: the four self-check bands
// (always "not run", nothing could run them), "Diagnostics from another
// device" (the retired remote-diagnostics feature), and the literal
// "Data collection: manual · read-only" / "collection role: receives" rows
// (hardcoded, contradicted by Connections & keys on the same Mac).
//
// THE BUILD VERSION IS REAL: `ctx.appVersion` and `ctx.buildIdentity` come from
// the running app; an absent read renders the typed-absent stamp, never a
// fabricated string.

import { NOT_A_CAPTURE } from '../../../components/stamp.js';
import { registerRouteActions } from '../../../core/events.js';
import { SETTINGS_GAPS } from '../../../adapters/settings-adapter.js';
import { loadSettingsDevicesVM } from '../../../adapters/settings-device-adapter.js';
import { row, panel, tog, btn, txtf, unreadRow as sharedUnreadRow, SCOPE_MAC } from '../row.js';
import { escapeHtml } from '../../../lib.js';
import { showToast } from '../../../core/toast.js';
import { clockLabel } from '../../../adapters/status-adapter.js';
import {
  loadSyncDebug, crosscheckDrift, runCrosscheck, sendDiagnostics, safetyResultMessage, stampLabel,
} from '../../../adapters/sync-safety-adapter.js';

function _diag(vm) {
  return (vm && vm.diagnostics && typeof vm.diagnostics === 'object') ? vm.diagnostics : null;
}

/* ── Paired devices (Advanced › This build) ────────────────────────────────
   1.6 (2026-09-25 optimize-16 w1a): the four "self-check" bands are DELETED —
   they were always "not run" and nothing on the page could run them
   (evidenced no-op). "Diagnostics from another device" is deleted too: it
   described the retired remote-diagnostics feature. What stays is the one
   live read: how many Macs are paired. */

function fleetRow(vm) {
  const d = _diag(vm);
  const counts = d && d.devices && d.devices.counts ? d.devices.counts : null;
  const roster = d && d.devices ? d.devices.devices : undefined;
  const readable = !!(d && d.devices && d.devices.read);

  let state = 'unset';
  let val = null;
  let tail;

  if (counts && Number.isFinite(counts.total)) {
    state = 'on';
    val = `${counts.total} device${counts.total === 1 ? '' : 's'} paired`;
    tail = '';
  } else if (readable && Array.isArray(roster) && roster.length === 0) {
    state = 'off';
    tail = ' Nothing has been paired to this organization, so this Mac is working on its own.';
  } else {
    tail = ` ${SETTINGS_GAPS.teamGated.statement} ${SETTINGS_GAPS.teamGated.explanation}`;
  }

  return row({
    id: 'dg-fleet',
    state,
    label: 'Paired devices',
    val,
    help: `Every Mac paired to this organization, counted from the device registry.${tail}`,
    prov: counts
      ? 'Counted from the device registry'
      : 'Not readable until this organization has more than one device',
  });
}

/* ── panel 3 · About ──────────────────────────────────────────────────────── */

function buildVersionRow(ctx) {
  const v = (ctx && typeof ctx.appVersion === 'string' && ctx.appVersion.trim() !== '')
    ? ctx.appVersion.trim()
    : null;

  if (!v) {
    return row({
      id: 'ab-build',
      state: 'unset',
      label: 'Build version',
      val: NOT_A_CAPTURE,
      help: 'The app did not report its version on this launch. A version string is not printed '
        + 'from a constant typed into this page — either the build says what it is, or this row '
        + 'says it does not know.',
      prov: 'Reported by the app itself',
    });
  }

  return row({
    id: 'ab-build',
    state: 'on',
    label: 'Build version',
    val: v,
    help: 'Read from the running app itself, not from a constant on this page.',
    prov: 'Reported by the app itself',
  });
}

// F-01 (runtime identity). Which SOURCE tree is this window running? A version
// string alone cannot answer that while two checkouts of the app exist on the
// machine; the short git SHA can. Read from window.api.app.buildIdentity — and
// when the build cannot say (a packaged bundle with no .git beside it, or git
// unavailable), this row says it does not know rather than printing something
// that looks like a commit.
function buildShaRow(ctx) {
  const id = (ctx && ctx.buildIdentity && typeof ctx.buildIdentity === 'object') ? ctx.buildIdentity : null;
  const sha = (id && typeof id.shortSha === 'string' && id.shortSha.trim() !== '')
    ? id.shortSha.trim()
    : null;

  if (!sha) {
    return row({
      id: 'ab-sha',
      state: 'unset',
      label: 'Source revision',
      val: NOT_A_CAPTURE,
      help: 'The running build did not report a git revision on this launch — a packaged bundle '
        + 'carries no checkout beside it. No revision is invented here to fill the gap.',
      prov: 'Stamped into this build when it was made',
    });
  }

  return row({
    id: 'ab-sha',
    state: 'on',
    label: 'Source revision',
    val: sha,
    help: 'The short git SHA of the checkout this window is running, read from the running '
      + 'process. With two builds installed side by side, this is the row that tells them apart.',
    prov: 'Stamped into this build when it was made',
  });
}

// The design generation this build's product surface belongs to. Reported BY
// the build (the main process owns the constant), not typed into this page.
function buildGenerationRow(ctx) {
  const id = (ctx && ctx.buildIdentity && typeof ctx.buildIdentity === 'object') ? ctx.buildIdentity : null;
  const gen = (id && typeof id.generation === 'string' && id.generation.trim() !== '')
    ? id.generation.trim()
    : null;
  const packagedKnown = id && typeof id.packaged === 'boolean';

  if (!gen) {
    return row({
      id: 'ab-generation',
      state: 'unset',
      label: 'Design generation',
      val: NOT_A_CAPTURE,
      help: 'The app did not report a design generation on this launch.',
      prov: 'Stamped into this build when it was made',
    });
  }

  return row({
    id: 'ab-generation',
    state: 'on',
    label: 'Design generation',
    val: packagedKnown && id.packaged === false ? `${gen} · development build` : gen,
    help: 'The generation of the product surface this build ships. Reported by the running app, '
      + 'not printed from a constant on this page.',
    prov: 'Stamped into this build when it was made',
  });
}

// 1.6 (Release M) — the "What's new" sheet shown once after an update can be
// read again from here. The action is the overlay's own (overlays/whats-new.js,
// registered globally); it reads the bundled notes, so no new channel.
export function whatsNewRow() {
  return row({
    id: 'ab-whats-new',
    label: 'What’s new in this version',
    ctl: btn({ action: 'whats-new-open', tone: 'ghost', label: 'Show' }),
    help: 'The release notes shown once after the last update.',
  });
}

/** The chassis spine's settings bundle, or null when it did not answer. */
function _spineSettings(vm) {
  return (vm && vm.settings && typeof vm.settings === 'object' && Object.keys(vm.settings).length)
    ? vm.settings
    : null;
}

/**
 * "Couldn't read this setting · Retry" — a failed read never shows a default
 * (§5.9). One row for every page: row.js `unreadRow`.
 */
function unreadRow(id, label) {
  return sharedUnreadRow({ id, label });
}

/** General › Updates — the automatic-check switch. */
export function updatesSwitchRow(vm) {
  const s = _spineSettings(vm);
  if (!s) return unreadRow('ab-updates', 'Check for updates automatically');
  const on = s.checkForUpdates === true;
  return row({
    id: 'ab-updates',
    label: 'Check for updates automatically',
    ctl: tog({ action: 'sn-toggle-check-updates', on, label: 'Check for updates automatically' }),
    help: 'Checks now and then for a new version and tells you when one is ready.',
  });
}

/** Alerts & insights — desktop notifications. */
export function notificationsRow(vm) {
  const s = _spineSettings(vm);
  if (!s) return unreadRow('ab-notify', 'Desktop notifications');
  const on = s.notificationsEnabled === true;
  return row({
    id: 'ab-notify',
    label: 'Desktop notifications',
    ctl: tog({ action: 'sn-toggle-notifications', on, label: 'Desktop notifications' }),
    help: 'A macOS notification when a capture finishes or a number moves unexpectedly.',
  });
}

/** General › Menu bar — the streams item. */
export function menuBarRow(vm) {
  const s = _spineSettings(vm);
  if (!s) return unreadRow('ab-menubar', 'Show streams in the menu bar');
  const on = s.menuBarEnabled !== false;
  return row({
    id: 'ab-menubar',
    label: 'Show streams in the menu bar',
    ctl: tog({ action: 'sn-toggle-menubar', on, label: 'Show streams in the menu bar' }),
    help: 'A small menu-bar item with the selected artist’s streams, read from data already on this Mac.',
  });
}

/** General › Menu bar — this week's captures line (writer Macs only; the
 *  caller wraps it in writerOnly). 2026-09-27 optimize-16 W2 integration (u211). */
export function menuBarCapturesRow(vm) {
  const s = _spineSettings(vm);
  if (!s) return unreadRow('ab-menubar-captures', 'Show this week’s captures');
  const on = s.menuBarCaptures !== false;
  return row({
    id: 'ab-menubar-captures',
    label: 'Show this week’s captures',
    ctl: tog({ action: 'sn-toggle-menubar-captures', on, label: 'Show this week’s captures' }),
    help: 'One line in the menu bar with the captures still to do this week, read from this Mac.',
  });
}

/** Advanced › This build — product, version, revision, generation, devices. */
export function buildRows(vm, ctx) {
  return row({ id: 'ab-product', label: 'Product', val: 'Fanmetrics' })
    + buildVersionRow(ctx)
    + buildShaRow(ctx)
    + buildGenerationRow(ctx)
    + fleetRow(vm);
}

/**
 * The build panel, under its historical name (the runtime-identity suites
 * address it here).
 */
export function renderDiagnosticsSection(vm, ctx) {
  return panel({
    id: 'dg-about-panel',
    title: 'This build',
    sub: 'Which version is this Mac running?',
    scope: SCOPE_MAC,
    body: buildRows(vm, ctx),
  });
}

/** The data door: the device registry (one optional read). */
export async function loadDiagnosticsSection(state) {
  const devices = await loadSettingsDevicesVM().catch(() => null);
  const prev = state.settingsChassis || {};
  state.settingsChassis = {
    ...prev,
    diagnostics: { devices, settings: prev.settings || null },
  };
}

/* ── the two writes on this section ───────────────────────────────────────── */

/**
 * Both patch the SAME two stored keys the live body's own General card patches
 * (`notificationsEnabled` · `checkForUpdates`), so the two surfaces can never
 * disagree about what is stored.
 *
 * They are NOT the live body's `settings-toggle-notifications` /
 * `settings-toggle-check-updates` handlers, and reusing those would have been
 * a silent bug rather than a saving: both read `target.checked`, because the
 * live body draws a checkbox. `row.js`'s `tog()` is a `role="switch"` BUTTON —
 * `target.checked` on it is `undefined`, so every flip would have patched
 * `false` and the switch would only ever turn off. The next value therefore
 * comes from the STORED value on the chassis VM, which is the thing the switch
 * is drawn from in the first place.
 *
 * Route-scoped and `sn-`-prefixed for the reason `sections/sync.js` records.
 */
async function _patchSetting(ctx, patch) {
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  if (!api || !api.settings || typeof api.settings.patch !== 'function') return;
  try {
    await api.settings.patch(patch);
  } catch (_e) {
    // The reload below re-reads the stored value, so a refused patch leaves
    // the switch showing what is actually stored rather than what was clicked.
  }
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
}

function _storedSettings(ctx) {
  const chassis = (ctx.settingsChassis && typeof ctx.settingsChassis === 'object')
    ? ctx.settingsChassis
    : null;
  return (chassis && chassis.settings && typeof chassis.settings === 'object')
    ? chassis.settings
    : null;
}

/* ── Advanced › Sync details (1.8.3 safety net) ────────────────────────────
   "What is sharing doing on this Mac right now?" Read from this Mac only:
   window.api.sync.debugSnapshot / flags / crosscheck (cached). The note for the
   team owner lives in settingsChassis.syncDebug.note ONLY while the page is open:
   it is never persisted, and it travels only with "Send to the team owner".
   Diagnostics results show the file NAME, never a path. */

function _sd(ctx) {
  const c = ctx && ctx.settingsChassis && typeof ctx.settingsChassis === 'object' ? ctx.settingsChassis : null;
  return c && c.syncDebug && typeof c.syncDebug === 'object' ? c.syncDebug : {};
}

function _setSd(ctx, patch) {
  const prev = ctx.settingsChassis || {};
  ctx.settingsChassis = { ...prev, syncDebug: { ..._sd(ctx), ...patch } };
}

export async function loadSyncDebugSection(state) {
  const d = await loadSyncDebug();
  const prev = state.settingsChassis || {};
  const prevSd = prev.syncDebug || {};
  state.settingsChassis = {
    ...prev,
    syncDebug: { snap: d.snap, flags: d.flags, cc: d.cc, note: prevSd.note || '', busy: null, result: prevSd.result || null },
  };
}

function _diagnosticsRow(sd) {
  const flags = sd.flags && sd.flags.ok === true ? sd.flags : null;
  const noUpload = !!(flags && flags.diagUploadAllowed === false);
  const busy = sd.busy || null;
  const result = sd.result ? String(sd.result) : '';
  return row({
    id: 'sd-send',
    label: 'Diagnostics for the team owner',
    ctl: `<div class="sn-sd-send">`
      + txtf({ action: 'sn-diag-note', value: sd.note || '', placeholder: 'What happened? (optional)', ariaLabel: 'Note for the team owner' })
      + btn({ action: 'sn-diag-save', label: 'Save to Desktop', tone: 'ghost', disabled: !!busy })
      + btn({
        action: 'sn-diag-send',
        label: busy === 'send' ? 'Sending…' : 'Send to the team owner',
        disabled: !!busy || noUpload,
        reason: noUpload ? 'The team owner has not turned on diagnostics sharing.' : undefined,
      })
      + `</div>${result ? `<p class="sn-sd-result" role="status">${escapeHtml(result)}</p>` : ''}`,
    help: 'Saves a diagnostics file to your Desktop. It never includes your data file, passwords or keys. Sending also gives the team owner a copy.',
  });
}

export function syncDebugRows(vm, ctx) {
  const sd = _sd(ctx);
  const snap = sd.snap && sd.snap.ok === true ? sd.snap : null;
  if (!snap) {
    return row({ id: 'sd-off', label: 'Sharing on this Mac', val: 'Not running', help: 'Team sharing is off on this Mac, so there is nothing to show.' })
      + _diagnosticsRow(sd);
  }
  const flags = sd.flags && sd.flags.ok === true ? sd.flags : null;
  const cc = sd.cc || null;
  const arr = (v) => (Array.isArray(v) ? v : []);
  const n = arr(snap.holds).length + arr(snap.shrinkWarnings).length + arr(snap.verifyFailures).length + arr(snap.declined).length;
  const errs = arr(snap.errors).filter((x) => x && x.code != null && x.words).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 5);

  const stateRow = row({
    id: 'sd-state',
    label: 'Sharing on this Mac',
    val: snap.role === 'writer' ? 'Sends the team’s numbers' : (snap.role === 'reader' ? 'Receives the team’s numbers' : 'Off'),
    help: `Last check-in with the team: ${stampLabel(snap.heartbeat && snap.heartbeat.lastOkAt) || 'not yet'}.`,
  });
  const heldRow = row({
    id: 'sd-held',
    label: 'Set aside',
    val: n === 0 ? 'Nothing set aside' : `${n} item${n === 1 ? '' : 's'}`,
    help: 'Choices waiting for you are on Status.',
  });
  const recentRow = row({
    id: 'sd-recent',
    label: 'Recent sharing problems',
    ...(errs.length
      ? { valHtml: `<ol class="sn-sd-errs">${errs.map((x) => `<li><time datetime="${escapeHtml(x.at || '')}">${escapeHtml(stampLabel(x.at))}</time> <span>${escapeHtml(x.words)}</span></li>`).join('')}</ol>` }
      : { val: 'None recorded' }),
    help: 'In plain words, newest first. The full list is in the diagnostics file.',
  });

  const busy = sd.busy || null;
  const code = cc && cc.code;
  const notReady = !cc || code === 'E_NOT_READY' || code === 'E_IDENTITY_NO_SESSION';
  let ccVal;
  if (cc && cc.ok === true) {
    const drift = crosscheckDrift(cc).length;
    ccVal = drift > 0 ? `${drift} artist${drift === 1 ? '' : 's'} differ · checked ${clockLabel(cc.at) || 'today'}` : `Matches the team · checked ${clockLabel(cc.at) || 'today'}`;
  } else if (code === 'E_XCHECK_NOT_RUN') ccVal = 'Not run yet today';
  else if (notReady) ccVal = 'Not available on this Mac';
  else ccVal = 'Could not run';
  const xcheckRow = row({
    id: 'sd-xcheck',
    label: 'Team comparison',
    ctl: `<span class="sn-sd-val">${escapeHtml(ccVal)}</span>` + btn({ action: 'sn-sync-crosscheck', label: busy === 'xcheck' ? 'Comparing…' : 'Check now', disabled: busy === 'xcheck' || notReady }),
    help: 'Compares this Mac’s row counts with the team’s, once a day. Check now runs it again; it can take up to two minutes.',
  });

  let sw;
  if (flags && flags.paused) sw = 'Sharing paused by the team owner';
  else if (flags) sw = `Size check: ${flags.shrinkMode === 'enforce' ? 'holds back' : 'warns'} · After-save check: ${flags.verifyMode === 'enforce' ? 'holds back' : 'warns'}`;
  else sw = 'Not available on this Mac';
  const switchRow = row({
    id: 'sd-switches',
    label: 'Team safety switches',
    val: sw,
    help: 'Set by the team owner. These switches can only make sharing more careful, never less.',
  });
  return stateRow + heldRow + recentRow + xcheckRow + switchRow + _diagnosticsRow(sd);
}

async function _sdRerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') await ctx._rerenderWithLoad();
}

async function _sdDiag(ctx, upload) {
  const sd = _sd(ctx);
  if (sd.busy) return;
  _setSd(ctx, { busy: upload ? 'send' : 'save' });
  if (typeof ctx._render === 'function') ctx._render();
  const res = await sendDiagnostics({ note: upload ? (sd.note || '') : '', upload });
  const msg = typeof res.message === 'string' ? res.message : '';
  const result = res.fileName ? `${msg} File: ${res.fileName}` : msg;
  _setSd(ctx, { busy: null, result, ...(upload && res.uploaded === true ? { note: '' } : {}) });
  await _sdRerender(ctx);
}

const syncDebugActions = {
  // Typing only keeps the note; no repaint (it would drop the caret).
  'sn-diag-note': (target, ctx, eventType) => {
    if (eventType !== 'input') return;
    _setSd(ctx, { note: String((target && target.value) || '').slice(0, 500) });
  },
  'sn-diag-save': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _sdDiag(ctx, false);
  },
  'sn-diag-send': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _sdDiag(ctx, true);
  },
  'sn-sync-crosscheck': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (_sd(ctx).busy) return;
    _setSd(ctx, { busy: 'xcheck' });
    if (typeof ctx._render === 'function') ctx._render();
    const res = await runCrosscheck({ force: true });
    showToast(res && res.ok ? 'success' : 'error', safetyResultMessage('xcheck', res, ''));
    _setSd(ctx, { busy: null });
    await _sdRerender(ctx);
  },
};

export const diagnosticsSectionActions = {
  ...syncDebugActions,
  'sn-toggle-check-updates': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _storedSettings(ctx);
    if (!s) return;
    await _patchSetting(ctx, { checkForUpdates: !(s.checkForUpdates === true) });
  },
  'sn-toggle-menubar': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _storedSettings(ctx);
    if (!s) return;
    await _patchSetting(ctx, { menuBarEnabled: s.menuBarEnabled === false });
  },
  'sn-toggle-menubar-captures': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _storedSettings(ctx);
    if (!s) return;
    await _patchSetting(ctx, { menuBarCaptures: s.menuBarCaptures === false });
  },
  'sn-toggle-notifications': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const s = _storedSettings(ctx);
    if (!s) return;
    await _patchSetting(ctx, { notificationsEnabled: !(s.notificationsEnabled === true) });
  },
};

registerRouteActions('settings', diagnosticsSectionActions);
