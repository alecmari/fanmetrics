// screens/settings/pages/alerts.js — Settings › Alerts & insights
// (DESIGN-1.6 §5.9).
//
// "What should the app tell you about, and how are alerts chosen?"
//   · Alerts    — desktop notifications (moved from Diagnostics & about) and
//                 the unexpected-drop alert (moved from Collector node), with
//                 "How alerts are chosen" (the notification floor, moved from
//                 Engine & insights) behind a disclosure
//   · Insights  — the two on-device creative-insight switches (moved from API
//                 connections, where they were not an API connection)

import { registerSettingsSection } from '../view.js';
import { head, panel, row, tog, unreadRow, readSettings, SCOPE_MAC } from '../row.js';
import { notificationsRow } from '../sections/diagnostics.js';
import { dropAlertRow } from '../sections/collector.js';
import { alertsFloorHow } from '../sections/engine.js';
import { loadSettingsBundle } from '../../../adapters/accounts-adapter.js';

function insightsRows(settings) {
  if (!settings) {
    // §5.9: a failed read shows "Couldn't read this setting · Retry", never a
    // default — so no switch is drawn in a position the page can't vouch for.
    return unreadRow({ id: 'al-insights', label: 'Creative insights on posts' });
  }
  const enabled = settings.creativeAnalysisEnabled === true;
  const autoQueue = settings.creativeAnalysisAutoQueue === true;
  return row({
    id: 'al-insights',
    label: 'Creative insights on posts',
    ctl: tog({
      action: 'settings-toggle-creative-enabled',
      on: enabled,
      label: 'Creative insights on posts',
    }),
    help: 'Reads each post’s picture and caption with a model that runs on this Mac. Nothing is sent anywhere.',
  })
    + row({
      id: 'al-autoqueue',
      label: 'Look at new posts automatically',
      ctl: tog({
        action: 'settings-toggle-creative-auto-queue',
        on: autoQueue,
        label: 'Look at new posts automatically',
      }),
      help: autoQueue
        ? 'On. New posts are queued for insights as they arrive.'
        : 'Off. Insights run only on posts you ask about.',
    });
}

export function renderAlertsPage(vm, ctx) {
  const c = ctx || {};
  const settings = readSettings(c.settings);
  return head({
    title: 'Alerts & insights',
    sub: 'What should the app tell you about, and how are alerts chosen?',
    scope: SCOPE_MAC,
  })
    + panel({
      id: 'al-alerts',
      title: 'Alerts',
      sub: 'When should the app interrupt you?',
      scope: SCOPE_MAC,
      // The drop alert keeps its row when the settings read fails: the row
      // says it couldn't be read and offers Retry (2026-09-25 fix round).
      body: notificationsRow(vm)
        + dropAlertRow(settings)
        + alertsFloorHow(c),
    })
    + panel({
      id: 'al-insights-panel',
      title: 'Insights',
      sub: 'Should the app look at your posts for you?',
      scope: SCOPE_MAC,
      body: insightsRows(settings),
    });
}

export async function loadAlertsPage(state) {
  if (!state || state.settings) return;
  state.settings = await loadSettingsBundle().catch(() => ({}));
}

registerSettingsSection('alerts', {
  render: renderAlertsPage,
  load: loadAlertsPage,
});
