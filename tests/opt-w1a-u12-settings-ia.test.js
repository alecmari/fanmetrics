'use strict';

// opt-w1a-u12-settings-ia — optimize-16 wave 1a, unit 1.2 (2026-09-25).
// DESIGN-1.6 §5.9 / §1.7: Settings is seven job sections inside the one
// sidebar, every retired id resolves through ONE alias table, every live
// control keeps a named home, the evidenced no-ops are deleted, badges mark
// only fixable things, panes are opaque, and every page states its scope and
// the question it answers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');
const url = (rel) => 'file://' + path.join(R, rel);
const read = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

function installStore(seed = {}) {
  const m = { ...seed };
  globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
    setItem: (k, v) => { m[k] = String(v); },
    removeItem: (k) => { delete m[k]; },
  };
  return m;
}
installStore();

const OLD_IDS = ['organization', 'workspace', 'personas', 'appearance', 'capture', 'api', 'account',
  'team', 'sync', 'data', 'engine', 'diagnostics', 'danger'];

const SETTINGS = {
  checkForUpdates: true, notificationsEnabled: false, menuBarEnabled: true,
  autoScrapeEnabled: true, autoScrapeHour: 11, scrapingFrequency: 'daily',
  scrapingAlertDrop: true, scrapingPreferExact: false, sheetsAutoSyncEnabled: false,
  creativeAnalysisEnabled: false, creativeAnalysisAutoQueue: false,
};

function richCtx(over = {}) {
  return {
    settingsDisc: {},
    settings: SETTINGS,
    workspace: { artists: [{ id: 'a1', name: 'Elias Thorne', platformCount: 12 }], role: 'admin' },
    activeArtistId: 'a1',
    automatedScrapingEnabled: true,
    sheets: { config: { spreadsheetId: '' } },
    appVersion: '1.6.0',
    organization: { name: 'Org', avatarPath: null, accent: null },
    ...over,
  };
}
const richVM = { settings: SETTINGS, role: 'admin', collector: { sessions: [], brokenCount: 0 } };

let rail; let view;
test.before(async () => {
  await import(url('screens/settings/index.js'));
  rail = await import(url('screens/settings/rail.js'));
  view = await import(url('screens/settings/view.js'));
});

const render = (id, ctx = richCtx(), vm = richVM) => view.renderSettingsChassis(vm, { settingsSectionId: id, ...ctx });

// ── IA ───────────────────────────────────────────────────────────────────────

test('seven job sections, in the spec order, with General the landing page', () => {
  assert.deepEqual(rail.SETTINGS_SECTION_IDS,
    ['general', 'connections-keys', 'calendars', 'artists', 'team', 'alerts', 'data', 'advanced']);
  assert.deepEqual(rail.SETTINGS_SECTION_IDS.map((id) => rail.SETTINGS_SECTION_LABELS[id]),
    ['General', 'Connections & keys', 'Calendars', 'Artists', 'Team', 'Alerts & insights', 'Data & backups', 'Advanced']);
  assert.equal(rail.SETTINGS_DEFAULT_SECTION, 'general');
  assert.deepEqual(view.registeredSettingsSections(), rail.SETTINGS_SECTION_IDS, 'every page registers');
  // Advanced sits alone under "More".
  const more = rail.SETTINGS_RAIL.find((g) => g.group === 'More');
  assert.deepEqual(more.items.map((i) => i.id), ['advanced']);
  const html = rail.renderSettingsSidebar({ activeId: 'general' });
  assert.ok(html.indexOf('>More<') < html.indexOf('data-id="advanced"'));
});

test('ONE alias table: every retired id resolves to its home and opens it', () => {
  const HOME = {
    organization: 'team', account: 'team', sync: 'team', team: 'team',
    workspace: 'artists', personas: 'artists', appearance: 'general',
    capture: 'connections-keys', api: 'connections-keys', collector: 'connections-keys',
    'api-connections': 'connections-keys', engine: 'alerts', diagnostics: 'advanced',
    danger: 'data', data: 'data',
  };
  for (const [old, home] of Object.entries(HOME)) {
    assert.equal(rail.resolveSettingsSection(old), home, old);
    assert.equal(rail.isSettingsSection(old), true, old);
    assert.match(render(old), new RegExp(`data-section="${home}"`), `${old} opens ${home}`);
  }
  for (const old of OLD_IDS) assert.ok(rail.resolveSettingsSection(old), `${old} resolves`);
  // Unknown ids land on General, never on "whatever was open last".
  assert.equal(rail.settingsSectionOrDefault('connections'), 'general');
  assert.equal(rail.settingsSectionOrDefault(null), 'general');
  // One table: rail.js re-exports it from alias.js and keeps no copy.
  assert.match(read('screens/settings/rail.js'), /export \{ SETTINGS_ALIASES \} from '\.\/alias\.js';/);
  assert.doesNotMatch(read('screens/settings/rail.js'), /organization: 'team'/);
});

test('the sidebar marks the alias home current; the rail action stores the canonical id', async () => {
  const html = rail.renderSettingsSidebar({ activeId: 'diagnostics' });
  assert.deepEqual([...html.matchAll(/data-id="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]), ['advanced']);
  const store = installStore();
  const { routeActions } = await import(url('screens/settings/handlers.js'));
  const prev = globalThis.window;
  globalThis.window = { api: {} };
  try {
    const ctx = { route: 'settings', settingsSectionId: 'general', settingsChassis: {}, _render() {} };
    await routeActions.rail({ dataset: { id: 'account' } }, ctx, 'click');
    assert.equal(ctx.settingsSectionId, 'team');
    assert.equal(store.sa_settings_section, 'team');
    // Same page (an alias of the open one) is not a navigation.
    let renders = 0;
    const same = { route: 'settings', settingsSectionId: 'team', settingsChassis: {}, _render() { renders += 1; } };
    await routeActions.rail({ dataset: { id: 'organization' } }, same, 'click');
    assert.equal(renders, 0);
  } finally {
    globalThis.window = prev;
    installStore();
  }
});

// ── Page grammar: question + scope, opaque ───────────────────────────────────

test('every page asks its question and every group states where it lives', () => {
  for (const id of rail.SETTINGS_SECTION_IDS) {
    const html = render(id);
    const sub = /<h1 class="sn-title">[^<]*<\/h1><button[^>]*aria-label="About this page: ([^"]*)"/.exec(html);
    assert.ok(sub && /\?$/.test(sub[1].replace(/&nbsp;/g, ' ').trim()), `${id}: the subtitle is a question`);
    const scopes = [...html.matchAll(/class="sn-pscope[^"]*">([^<]*)</g)].map((m) => m[1]);
    assert.ok(scopes.length > 0, `${id}: at least one scope line`);
    for (const s of scopes) {
      // Fix round 2026-09-25: a group that holds nothing to set says so
      // ("Nothing to set here. …") instead of borrowing a "Saved…" sentence.
      assert.match(s, /Saved on this Mac only|Shared with your team|Nothing to set here/, `${id}: scope copy is one of the three sentences`);
    }
    assert.doesNotMatch(html, /class="sn-stamp"|text-transform/, `${id}: no engineering stamp`);
  }
});

test('panes are opaque: no glass classes in the markup, no material filter in the partial', () => {
  for (const id of rail.SETTINGS_SECTION_IDS) {
    assert.doesNotMatch(render(id), /\blg\b|lg--|data-glass/, `${id} draws no glass`);
  }
  const css = stripComments(read('styles/20-settings.css'));
  assert.ok(!/backdrop-filter/.test(css));
  assert.match(css, /\.sn-pane \{[^}]*background: var\(--sf-base\);/);
  assert.match(css, /\.sn-inner \{[^}]*max-width: var\(--measure-reading, 760px\);/, 'reading measure');
  assert.doesNotMatch(css, /text-transform:\s*uppercase/, 'no uppercase in Settings');
});

// ── Deleted no-ops ───────────────────────────────────────────────────────────

test('deleted: Danger zone, flag-rounded, the self-check bands, the inert schedule, the false Sheets row', async () => {
  assert.equal(fs.existsSync(path.join(R, 'screens/settings/sections/danger.js')), false);
  const all = rail.SETTINGS_SECTION_IDS.map((id) => render(id, richCtx({ settingsDisc: {
    'adv-materials': true, 'adv-accuracy': true, 'adv-build': true, 'adv-sync': true, 'adv-engine': true, 'adv-census': true,
  } }))).join('');
  for (const gone of ['cn-flag-rounded', 'sn-cap-flag', 'dg-probe', 'Self-diagnostics', 'dg-remote-bundle',
    'da-sheet-export', 'Spreadsheet export', 'da-import-history', 'Danger zone', 'ab-collection', 'ab-role']) {
    assert.ok(!all.includes(gone), `${gone} is gone`);
  }
  const diag = await import(url('screens/settings/sections/diagnostics.js'));
  assert.equal(diag.PROBE_BANDS, undefined);
  // Where this app does not collect, the schedule is one statement, no control.
  const notCollecting = render('connections-keys', richCtx({ automatedScrapingEnabled: false }));
  const sched = notCollecting.slice(notCollecting.indexOf('data-panel="cn-schedule"'), notCollecting.indexOf('data-panel="cn-node"'));
  assert.match(sched, /does not collect on a schedule/);
  assert.doesNotMatch(sched, /data-action=/);
});

// ── Live controls keep named homes ───────────────────────────────────────────

test('every live control keeps a named home', () => {
  const homes = [
    ['connections-keys', 'sn-cap-auto', 'Automatic collection (autoScrapeEnabled)'],
    ['connections-keys', 'sn-cap-hour', 'run hour (autoScrapeHour)'],
    ['connections-keys', 'sn-cap-freq', 'frequency — electron/main.js reads it'],
    ['connections-keys', 'sn-cap-artist', 'per-artist inclusion — scraper-runner reads it'],
    ['alerts', 'sn-cap-drop', 'the drop alert'],
    ['alerts', 'sn-toggle-notifications', 'desktop notifications'],
    ['alerts', 'settings-toggle-creative-enabled', 'creative insights'],
    ['general', 'sn-toggle-check-updates', 'auto-update'],
    ['general', 'sn-toggle-menubar', 'menu-bar streams'],
    ['general', 'settings-check-update', 'Check for updates'],
    ['general', 'whats-new-open', "What's new"],
    ['general', 'cz-set', 'Surfaces: Clear · Tinted · Solid'],
    ['data', 'sheets-sync-now', 'Google Sheets Sync now'],
    ['data', 'sn-toggle-sheets-autosync', 'Google Sheets auto-sync'],
    ['data', 'integrations-key-open', 'Google Sheets credentials'],
    ['data', 'settings-export-workspace', 'workspace export'],
    ['data', 'sn-prune-backups', 'backup pruning'],
    ['artists', 'workspace-set-mode', 'Mode'],
    ['artists', 'open-edit-artist', 'artist Edit'],
    ['team', 'sn-org-name', 'organization name'],
  ];
  for (const [page, action, what] of homes) {
    let html = render(page);
    if (action === 'sn-prune-backups') continue; // drawn once the disk count lands (covered by the census suite)
    assert.match(html, new RegExp(`data-action="${action}"`), `${what} lives on ${page}`);
  }
  // prefer-exact: live only where this app collects (scraper-runner reads it at save time).
  const adv = render('advanced', richCtx({ settingsDisc: { 'adv-accuracy': true } }));
  assert.match(adv, /data-action="sn-cap-exact"/);
  assert.doesNotMatch(render('advanced', richCtx({ automatedScrapingEnabled: false })), /adv-accuracy/);
  // The schedule is writer-only: removed, not disabled, for a reader.
  const reader = render('connections-keys', richCtx({ cloudMemberships: [{ role: 'viewer' }] }));
  assert.doesNotMatch(reader, /data-panel="cn-schedule"/);
});

test('Google Sheets is in one place, and Sync now waits for a spreadsheet ID', () => {
  const noId = render('data');
  assert.match(noId, /data-action="sheets-sync-now"[^>]*disabled/);
  const withId = render('data', richCtx({ sheets: { config: { spreadsheetId: 'SHEET-1' } } }));
  assert.doesNotMatch(withId, /data-action="sheets-sync-now"[^>]*disabled/);
  for (const id of rail.SETTINGS_SECTION_IDS.filter((x) => x !== 'data')) {
    assert.doesNotMatch(render(id), /svc-sheets|sheets-sync-now/, `${id} carries no Sheets control`);
  }
  // 2026-09-25 optimize-16 w1ai-b: the sentence names only what the bundle
  // holds (no board.json, no hidden-span store; Local Storage is excluded).
  assert.match(noId, /every Journal note and task/, 'the export contents sentence');
  assert.doesNotMatch(noId, /board\.json|copied-\s*Facebook span/);
});

test('every data-action a Settings page emits reaches a registered handler', async () => {
  const { getRegisteredAction } = await import(url('core/events.js'));
  // `route` is the app's own navigation verb; the artist sheet verbs are
  // handled inline by app.js and "What's new" by the overlays barrel — each
  // pinned by source below rather than trusted.
  // 1.6 B4: the Customizer's verbs are global (overlays barrel) and serve Settings › Appearance too.
  const APP_VERBS = new Set(['route', 'open-add-artist', 'open-edit-artist', 'whats-new-open', 'cz-set', 'cz-text', 'cz-preset', 'customizer-open']);
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §8 1.1a): the artist window's
  // verbs moved out of app.js's switch into overlays/artist-window-actions.js
  // (registered once by app.js, so unit 1.5 owns the window end to end).
  const aw = read('overlays/artist-window-actions.js');
  assert.match(aw, /'open-add-artist': async/);
  assert.match(aw, /'open-edit-artist': async/);
  assert.match(read('app.js'), /installArtistWindowActions\(\{/);
  assert.match(read('overlays/index.js'), /registerActions\(whatsNewActions\)/);
  assert.match(read('overlays/index.js'), /registerActions\(customizerActions\)/);
  const missing = [];
  for (const id of rail.SETTINGS_SECTION_IDS) {
    for (const [, a] of render(id, richCtx({ sheets: { config: { spreadsheetId: 'S' } } })).matchAll(/data-action="([^"]+)"/g)) {
      if (APP_VERBS.has(a)) continue;
      if (!getRegisteredAction(a, 'settings')) missing.push(`${id}: ${a}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

// ── Badges only mark fixable things ──────────────────────────────────────────

test('badges: only Connections & keys declares one, and only for rows that need the owner', async () => {
  const { connectionsKeysBadge } = await import(url('screens/settings/pages/connections-keys.js'));
  const ok = { platform: 'instagram', accountId: '1', displayName: 'Instagram', authModel: 'meta_oauth', section: 'api', connected: true, tokenState: { state: 'connected' } };
  const revoked = { ...ok, platform: 'facebook', displayName: 'Facebook', tokenState: { state: 'revoked' } };
  assert.equal(connectionsKeysBadge({ connections: { apiVMs: [ok] } }), null);
  const b = connectionsKeysBadge({ connections: { apiVMs: [ok, revoked] } });
  assert.equal(b.count, 1);
  assert.equal(b.state, 'bad');
  assert.equal(connectionsKeysBadge({}), null, 'nothing read, nothing claimed');
  const model = view.settingsSidebarModel({ connections: { apiVMs: [revoked] }, collector: { brokenCount: 3 } }, {});
  assert.deepEqual(Object.keys(model.badges), ['connections-keys'], 'no engine ◆4, no collector ▲');
});

// ── General › Appearance ─────────────────────────────────────────────────────

test('Tinted | Clear migrates the stored level: ≥ .75 reads as Clear', async () => {
  const ap = await import(url('screens/settings/sections/appearance.js'));
  assert.equal(ap.transparencyChoiceOf(0.70), 'tinted');
  assert.equal(ap.transparencyChoiceOf(0.749), 'tinted');
  assert.equal(ap.transparencyChoiceOf(0.75), 'clear');
  assert.equal(ap.transparencyChoiceOf(0.85), 'clear');
  assert.equal(ap.transparencyChoiceOf(undefined), 'tinted');
  assert.ok(ap.TRANSPARENCY_CLEAR >= ap.TRANSPARENCY_CLEAR_FLOOR && ap.TRANSPARENCY_TINTED < ap.TRANSPARENCY_CLEAR_FLOOR);
  assert.ok(ap.APPEARANCE_SECTION_VERBS.includes('ap-transparency'));
  const html = ap.renderGeneralAppearancePanel();
  // 1.9 D Task 6: the Surfaces tiles carry Tinted | Clear (the default reads Tinted).
  assert.match(html, /aria-checked="true"[^>]*data-action="cz-set" data-key="glass" data-value="tinted"/);
  assert.doesNotMatch(html, /data-action="ap-glass"|data-action="ap-backdrop"|data-action="ap-bdmotion"|data-action="ap-grain"/,
    'the slider, background and grain left General');
});

test('theme tiles are real mini-windows in a radiogroup; all ten accents are offered', async () => {
  const ap = await import(url('screens/settings/sections/appearance.js'));
  const html = ap.renderGeneralAppearancePanel();
  assert.match(html, /role="radiogroup" aria-label="Theme"/);
  // Fix round 2026-09-25: one tab stop (roving tabindex) — the chosen tile is 0.
  const tiles = [...html.matchAll(/role="radio" aria-checked="(true|false)" tabindex="(0|-1)" data-action="ap-theme" data-value="([a-z]+)"/g)];
  assert.deepEqual(tiles.map((m) => m[3]), ['light', 'dark', 'midnight', 'system']);
  assert.equal(tiles.filter((m) => m[1] === 'true').length, 1, 'exactly one checked');
  assert.equal(tiles.filter((m) => m[2] === '0').length, 1, 'exactly one tab stop');
  assert.equal(tiles.find((m) => m[2] === '0')[1], 'true', 'the tab stop is the chosen tile');
  for (const m of ['light', 'dark', 'midnight']) assert.match(html, new RegExp(`class="sn-mw" data-mw="${m}"`));
  assert.equal((html.match(/data-action="ap-accent"/g) || []).length, 10);
});

test('the mini-window preview tokens match each theme\'s ladder in 00-base.css', () => {
  const base = read('styles/00-base.css');
  const block = (sel) => {
    const i = base.indexOf(sel);
    return base.slice(i, base.indexOf('\n}', i));
  };
  const val = (b, tok) => (new RegExp(`${tok}:\\s*(oklch\\((?:[^()]|\\([^)]*\\))*\\))`).exec(b) || [])[1];
  const norm = (v, subH, inkH) => v.replace('var(--sub-h)', subH).replace('var(--ink-h)', inkH).replace(/\s+/g, ' ');
  // the --mw-* blocks moved to 01-tokens.css (raw-value gate, 1.9 Plan B R26)
  const css = read('styles/20-settings.css') + read('styles/01-tokens.css');
  const mw = (m) => {
    const i = css.indexOf(`.sn-mw[data-mw="${m}"] {`);
    return css.slice(i, css.indexOf('}', i));
  };
  const light = block('html[data-mode="light"], :root {');
  const dark = block('html[data-mode="dark"] {');
  const mid = block('html[data-mode="dark"][data-tone="midnight"] {');
  const cases = [
    ['light', light, light, '91', '260'],
    ['dark', dark, dark, '264', '260'],
    ['midnight', mid, dark, '264', '260'],
  ];
  for (const [m, ladder, inkLadder, subH, inkH] of cases) {
    const t = mw(m);
    for (const [mwTok, tok] of [['--mw-sb', '--sf-sunken'], ['--mw-base', '--sf-base'], ['--mw-raised', '--sf-raised'], ['--mw-rule', '--rule']]) {
      assert.equal(val(t, mwTok).replace(/\s+/g, ' '), norm(val(ladder, tok), subH, inkH), `${m} ${mwTok}`);
    }
    assert.equal(val(t, '--mw-ink').replace(/\s+/g, ' '), norm(val(inkLadder, '--text'), subH, inkH), `${m} --mw-ink`);
  }
});

// ── Admin transfer: not drawn without a backend ──────────────────────────────

test('no "Make someone else admin" control is drawn while no IPC channel exists for it', () => {
  const contract = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-contract.js'), 'utf8');
  const hasChannel = /transfer[-_:]?admin|admin[-_:]?transfer|set-?owner/i.test(contract);
  const team = render('team');
  if (!hasChannel) assert.doesNotMatch(team, /Make someone else admin/);
});
