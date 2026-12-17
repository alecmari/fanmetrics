// screens/settings/pages/general.js — Settings › General (DESIGN-1.6 §5.9).
//
// "How should Fanmetrics look and behave on this Mac?" — Appearance,
// Menu bar and Updates. Everything here is saved on this Mac only. It is the
// page a bare Settings visit lands on (rail.js SETTINGS_DEFAULT_SECTION).
//
// Live homes gathered here (2026-09-25 optimize-16 w1a):
//   · Appearance            ← the old Appearance page (sections/appearance.js)
//   · Show streams in menu  ← Diagnostics & about (sections/diagnostics.js)
//   · Check automatically   ← Diagnostics & about
//   · Check now / install / private update feed ← Workspace (sections/workspace.js)
//   · What's new            ← Diagnostics & about

import { registerSettingsSection } from '../view.js';
import { head, panel, row, tog, SCOPE_MAC } from '../row.js';
import { registerRouteActions } from '../../../core/events.js';
import { showToast } from '../../../core/toast.js';
import { loadKeepRunning, setLoginItem, setKeepAwake, DEV_BUILD_NOTE } from '../../../adapters/app-presence-adapter.js';
import { renderAppearanceSection } from '../sections/appearance.js';
import { menuBarRow, menuBarCapturesRow, updatesSwitchRow, whatsNewRow } from '../sections/diagnostics.js';
import { writerOnly } from '../../../state/collect-role.js';
import { updatesPanel } from '../sections/workspace.js';

function versionRow(ctx) {
  const v = (ctx && typeof ctx.appVersion === 'string' && ctx.appVersion.trim()) ? ctx.appVersion.trim() : null;
  return row({
    id: 'gn-version',
    label: 'Fanmetrics',
    val: v ? `Version ${v}` : 'Version not reported',
    dim: !v,
    help: v ? 'The version this Mac is running.' : 'The app didn’t report its version on this launch.',
  });
}

// 1.7 M4 — the same two switches the first-run Welcome offers, so they can be
// changed later. State comes from the main process (loadGeneralPage), never
// from a guess: a dev build shows Open at login disabled with the reason.
export function keepRunningPanel(ctx) {
  const kr = ctx && ctx.keepRunning ? ctx.keepRunning : null;
  if (!kr) return '';
  const login = kr.loginItem || {};
  const awake = kr.keepAwake || {};
  const loginOk = login.supported !== false;
  const loginRow = row({
    id: 'gn-login-item',
    label: 'Open at login',
    ctl: tog({ action: 'sn-toggle-login-item', on: loginOk && login.enabled === true, label: 'Open at login', disabled: !loginOk, reason: loginOk ? '' : DEV_BUILD_NOTE }),
    help: loginOk
      ? 'Fanmetrics opens by itself when this Mac starts.'
      : DEV_BUILD_NOTE,
  });
  const awakeRow = row({
    id: 'gn-keep-awake',
    label: 'Keep this Mac awake while Fanmetrics is open',
    ctl: tog({ action: 'sn-toggle-keep-awake', on: awake.enabled === true, label: 'Keep this Mac awake while Fanmetrics is open' }),
    help: 'This Mac will not go to sleep while the app is open. The screen can still turn off.',
  });
  return panel({
    id: 'gn-keep-running',
    title: 'Keep this Mac running',
    sub: 'Should this Mac keep collecting and receiving while nobody is at it?',
    scope: SCOPE_MAC,
    body: loginRow + awakeRow,
  });
}

export const keepRunningActions = {
  'sn-toggle-login-item': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const kr = ctx.keepRunning;
    if (!kr || (kr.loginItem && kr.loginItem.supported === false)) return;
    const res = await setLoginItem(!(kr.loginItem && kr.loginItem.enabled === true));
    if (res && res.ok === false) showToast('error', res.error || 'Could not change it.');
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
  'sn-toggle-keep-awake': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const kr = ctx.keepRunning;
    if (!kr) return;
    const res = await setKeepAwake(!(kr.keepAwake && kr.keepAwake.enabled === true));
    if (res && res.ok === false) showToast('error', res.error || 'Could not change it.');
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },
};
registerRouteActions('settings', keepRunningActions);

export function renderGeneralPage(vm, ctx) {
  const c = ctx || {};
  return head({
    title: 'General',
    sub: 'How should Fanmetrics look and behave on this Mac?',
    scope: SCOPE_MAC,
  })
    + renderAppearanceSection(vm, c)
    + panel({
      id: 'gn-menubar',
      title: 'Menu bar',
      sub: 'What should the menu bar show when the window is closed?',
      scope: SCOPE_MAC,
      // u211 (2026-09-27 W2 integration): the captures line is a writer's to-do,
      // so a reader Mac never sees the switch.
      body: menuBarRow(vm) + writerOnly(c, menuBarCapturesRow(vm)),
    })
    + keepRunningPanel(c)
    + updatesPanel(c, versionRow(c) + whatsNewRow() + updatesSwitchRow(vm));
}

export async function loadGeneralPage(state) {
  if (!state) return;
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  if (api && api.app && typeof api.app.updaterStatus === 'function') {
    state.updaterStatus = await api.app.updaterStatus().catch(() => null);
  }
  // 1.7 M4: open-at-login + stay-awake, read from the main process.
  const kr = await loadKeepRunning();
  state.keepRunning = kr.known ? kr : null;
}

// No badge: nothing on this page is ever broken, only chosen.
registerSettingsSection('general', {
  render: renderGeneralPage,
  load: loadGeneralPage,
});
