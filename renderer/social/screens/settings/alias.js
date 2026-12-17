// screens/settings/alias.js — the ONE alias table (DESIGN-1.6 §5.9).
//
// Every retired Settings section id → the job page that now holds it, so a
// saved `sa_settings_section`, a deep link (`data-route="settings"
// data-section="account"`), an app-menu item or a test that names an old id
// lands on the right page. rail.js resolves through this table
// (`resolveSettingsSection`); nothing else keeps a copy.
//
// 2026-09-25 optimize-16 w1a.
//
// NOT an alias: `connections`. Connections is a first-class ROUTE, and three
// suites pin that it is not a Settings section (settings-u35-truth,
// settings-live-qa-doorways UNIT 2, w3-live-qa-sendback FINDING 7) so links
// get retargeted at the route rather than re-guarded. (The one caller that
// used to send it, the Today "runbooks" widget, was deleted 2026-09-30.)
// tests/opt-w1a-u12-settings-ia.test.js
// lists every settings deep link in the renderer and fails on any new one that
// does not resolve (fix round 2026-09-25).

/**
 * SETTINGS_ALIASES — every retired id → the page that now holds its job
 * (DESIGN-1.6 §5.9). The two spec spellings of the Collector node
 * (`collector`) and API connections (`api-connections`) are listed beside the
 * ids the old rail actually used (`capture`, `api`).
 */
export const SETTINGS_ALIASES = Object.freeze({
  organization: 'team',
  account: 'team',
  sync: 'team',
  workspace: 'artists',
  personas: 'artists',
  appearance: 'general',
  capture: 'connections-keys',
  collector: 'connections-keys',
  api: 'connections-keys',
  'api-connections': 'connections-keys',
  engine: 'alerts',
  diagnostics: 'advanced',
  danger: 'data',
});

