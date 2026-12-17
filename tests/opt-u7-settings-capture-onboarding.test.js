'use strict';
// opt-u7 — optimize-16 unit U7 (2026-09-24): Settings de-essay, Team sync
// honesty, rounded-flag honesty, Settings typography, promoted Appearance
// controls, Sync now + setup doors, rail glyph ⓘ, onboarding display style,
// and the four theme modes. Items 60-65, 71 + owner decision. (Item 70 moved to U13.)

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = path.join(ROOT, 'renderer', 'social');
const url = (rel) => 'file://' + path.join(R, rel);
const read = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

// ── item 60 · policy pages ───────────────────────────────────────────────────

// 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): the Danger zone is DELETED —
// it had nothing to run — and its old id resolves to Data & backups.
test('60 · the Danger zone is deleted; its id resolves to Data & backups', async () => {
  assert.equal(fs.existsSync(path.join(R, 'screens/settings/sections/danger.js')), false);
  const rail = await import(url('screens/settings/rail.js'));
  assert.equal(rail.resolveSettingsSection('danger'), 'data');
  assert.ok(!rail.SETTINGS_SECTION_IDS.includes('danger'));
});

// 2026-09-25 optimize-16 w1a: Engine & insights is retired as a page — the
// floor explanation is "How alerts are chosen" on Alerts & insights, the
// decision register is reference on Advanced, and the permanent ◆4 badge is
// gone (a badge may only mark something fixable on its page).
test('60 · the alerts floor is one line with the rules behind "How alerts are chosen"', async () => {
  const engine = await import(url('screens/settings/sections/engine.js'));
  const closed = engine.alertsFloorHow({});
  assert.match(closed, /data-action="disc" data-id="en-how"/);
  assert.match(closed, /How alerts are chosen/);
  assert.match(closed, /class="sn-howsum"/, 'the one-line summary stays visible');
  assert.match(closed, /<div class="sn-dbody" id="snd-en-how" hidden>/, 'the rules are collapsed by default');
  const reg = engine.engineDecisionsBody();
  assert.equal((reg.match(/class="sn-dec[ "]/g) || []).length, engine.OWNER_DECISIONS.length);
  assert.equal(typeof engine.engineBadge, 'undefined', 'no badge for something that cannot be fixed here');
});

test('60 · Data & backups leads with the retention control; policy rows collapse; the census moved to Advanced', async () => {
  const data = await import(url('screens/settings/sections/data.js'));
  const html = data.renderDataSection({ settings: { sheetsAutoSyncEnabled: false } }, {});
  const at = (s) => html.indexOf(s);
  assert.ok(at('data-action="sn-set-retention"') > 0);
  assert.ok(at('data-action="sn-set-retention"') < at('data-id="da-how"'), 'control before the disclosure');
  const body = html.slice(at('data-id="da-how"'), at('data-panel="da-disk'));
  for (const id of ['da-rolling', 'da-ns-records', 'da-authority']) {
    assert.ok(body.includes(`data-row="${id}"`), `${id} is inside "How this works"`);
  }
  // 2026-09-25 optimize-16 w1a: the frozen census is Advanced reference now,
  // and the no-control "Spreadsheet export" / "Import history" rows are gone.
  assert.ok(at('data-panel="da-export-panel"') > 0);
  assert.equal(at('data-panel="da-store-panel"'), -1);
  assert.equal(at('data-row="da-sheet-export"'), -1);
  assert.equal(at('data-row="da-import-history"'), -1);
  assert.match(data.renderStoreCensusRows(), /census/);
});

// 2026-09-25 optimize-16 w1a: the Collector node page is retired; its parts
// sit on Connections & keys, and the node doctrine + portals stay collapsed.
test('60 · Connections & keys keeps the collection role panel with its doctrine collapsed', async () => {
  const col = await import(url('screens/settings/sections/collector.js'));
  const html = col.renderCollectionRolePanel(false);
  const at = (s) => html.indexOf(s);
  assert.match(html, /data-id="cn-how"/);
  assert.ok(at('data-panel="cn-portals"') > at('data-id="cn-how"'), 'portal list lives inside the disclosure');
  assert.match(html, /data-route="connections"/, 'the one real door is still there');
});

// ── item 61 · Team sync ──────────────────────────────────────────────────────

function identityVM(over = {}) {
  return {
    available: true, signedIn: false, email: null, uid: null, signedInAt: null, established: false,
    orgId: null, deviceRowId: null, installId: null, deviceId: null, adminWriterDeviceId: null,
    isWriter: false, legacySessionPresent: false, encryptionAvailable: true, enabled: true,
    config: { ok: true, reason: 'ok', projectRef: 'p' },
    wiring: { orgId: null, deviceId: null, installId: null, adminWriterDeviceId: null },
    schemaVersion: 1,
    ...over,
  };
}

function switchRow(html) {
  const at = html.indexOf('set-account-sync-switch-row');
  return html.slice(at, at + 3000);
}

test('61 · an unusable cloud config renders Team sync OFF + disabled with the reason inline', async () => {
  const { renderSettingsAccount } = await import(url('screens/settings/account.js'));
  const html = renderSettingsAccount({}, {
    cloudIdentity: identityVM({ configKnown: true, config: { ok: false, reason: 'missing' } }),
  });
  const row = switchRow(html);
  assert.match(row, /aria-checked="false"/, 'drawn off, whatever is stored');
  assert.match(row, /<button disabled/);
  assert.doesNotMatch(row, /data-action="identity-sync-switch"/, 'no write path from a disabled switch');
  assert.match(row, /no usable cloud configuration/);
  assert.match(row, /stored choice \(on\) is kept/, 'the stored setting is named, not changed');
});

test('61 · a healthy or unknown config keeps the live switch', async () => {
  const { renderSettingsAccount } = await import(url('screens/settings/account.js'));
  const ok = switchRow(renderSettingsAccount({}, { cloudIdentity: identityVM() }));
  assert.match(ok, /data-action="identity-sync-switch"/);
  assert.match(ok, /aria-checked="true"/);
  const unknown = switchRow(renderSettingsAccount({}, {
    cloudIdentity: identityVM({ configKnown: false, config: { ok: false, reason: 'missing' } }),
  }));
  assert.match(unknown, /data-action="identity-sync-switch"/, 'an unread config is not a verdict');
});

// ── item 62 · rounded-number flag ────────────────────────────────────────────

// 2026-09-25 optimize-16 w1a: "Flag rounded numbers for review" is DELETED —
// it could only be turned off and nothing reviews the flagged rows (evidenced
// no-op, DESIGN-1.6 §5.9). Its handler is gone with it.
test('62 · the rounded-number flag is deleted, control and handler', async () => {
  const col = await import(url('screens/settings/sections/collector.js'));
  assert.equal(col.collectorSectionActions['sn-cap-flag'], undefined);
  assert.doesNotMatch(read('screens/settings/sections/collector.js'), /data-row="cn-flag-rounded"|id: 'cn-flag-rounded'/);
});

// ── item 63 · type, time zone, appearance ────────────────────────────────────

test('63 · Settings partials are zero-Fraunces; .sn-title is Hanken display weight', () => {
  for (const f of ['20-settings.css', '22-settings-a.css', '22-settings-b.css', '22-settings-c.css']) {
    const css = stripComments(read(`styles/${f}`));
    assert.doesNotMatch(css, /var\(--font-display\)/, `${f} sets no Fraunces`);
  }
  const css = stripComments(read('styles/20-settings.css'));
  const rule = css.slice(css.indexOf('.sn-title {'), css.indexOf('}', css.indexOf('.sn-title {')));
  assert.match(rule, /font-family: var\(--font-sans\)/);
  // 2026-09-25 optimize-16 w1a: the screen title is sans 26/650 (DESIGN-1.6 §4.8).
  assert.match(rule, /font-weight: 650/);
});

test('63 · the workspace time zone is the app dropdown, searchable', () => {
  const src = read('screens/settings/sections/workspace.js');
  const at = src.indexOf("action: 'workspace-set-timezone'");
  assert.ok(at > 0);
  assert.match(src.slice(at, at + 400), /searchable: true/);
});

test('63 · chart palette is a real control on both Appearance surfaces; the dark variant became a mode', async () => {
  const panel = await import(url('components/appearance-panel.js'));
  const labels = panel.RETIRED_CONTROLS.map((r) => r.label);
  assert.ok(!labels.includes('Chart palette') && !labels.includes('Dark-mode variant'), 'no longer retired');
  assert.ok(labels.includes('Chart draw-in'), 'draw-in stays retired');
  assert.equal(panel.RETIRED_FOOTER, `${labels.length} controls removed · 0 fields deleted`);

  const pop = panel.renderAppearancePanel();
  assert.match(pop, /data-action="ap-palette" data-v="colorblind"/);
  assert.doesNotMatch(pop, /ap-darkvariant/, 'no separate dark-variant control');

  const sect = await import(url('screens/settings/sections/appearance.js'));
  const html = sect.renderAppearanceSection(null, {});
  assert.match(html, /data-action="ap-palette"[^>]*data-value="vivid"/);
  assert.doesNotMatch(html, /ap-darkvariant/);
  assert.ok(sect.APPEARANCE_SECTION_VERBS.includes('ap-palette'));

  // the handler validates the value against the closed set
  assert.equal(panel.handleAppearanceAction({ dataset: { action: 'ap-palette', v: 'neon' } }, 'click'), false);
  assert.equal(panel.handleAppearanceAction({ dataset: { action: 'ap-theme', v: 'oled' } }, 'click'), false);
});

// ── owner decision · four theme modes ────────────────────────────────────────

test('modes · Daylight / Dusk / Midnight / System are four peer choices on both surfaces', async () => {
  const theme = await import(url('theme.js'));
  assert.deepEqual(theme.THEME_CHOICES.map((c) => c.name), ['Daylight', 'Dusk', 'Midnight', 'System']);
  const panel = await import(url('components/appearance-panel.js'));
  const pop = panel.renderAppearancePanel();
  for (const id of ['light', 'dark', 'midnight', 'system']) {
    assert.match(pop, new RegExp(`data-action="ap-theme" data-v="${id}"`));
  }
  const sect = await import(url('screens/settings/sections/appearance.js'));
  const html = sect.renderAppearanceSection(null, {});
  for (const name of ['Daylight', 'Dusk', 'Midnight', 'System']) assert.ok(html.includes(`>${name}<`), name);
});

test('modes · Midnight is a dark with a tone; mode stays light/dark/system', async () => {
  const t = await import(url('theme.js'));
  const mid = t.themeFromChoice({ mode: 'light', preset: 'amethyst' }, 'midnight');
  assert.equal(mid.mode, 'dark');
  assert.equal(mid.darkTone, 'midnight');
  assert.equal(t.themeChoiceOf(mid), 'midnight');
  assert.equal(t.resolveTone(mid), 'midnight');
  const dusk = t.themeFromChoice(mid, 'dark');
  assert.equal(dusk.darkTone, 'dusk');
  assert.equal(t.resolveTone(dusk), null);
  assert.equal(t.resolveTone({ mode: 'system', darkTone: 'midnight' }), null, 'System’s dark is Dusk');
  // the quick switch cycles the three fixed looks
  assert.equal(t.nextThemeChoice({ mode: 'light' }), 'dark');
  assert.equal(t.nextThemeChoice(dusk), 'midnight');
  assert.equal(t.nextThemeChoice(mid), 'light');
});

test('modes · a stored true-black profile migrates to Midnight once; slate-ink to Dusk', async () => {
  const t = await import(url('theme.js'));
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  try {
    store.set('sa_theme', JSON.stringify({ mode: 'dark', preset: 'amethyst' }));
    store.set('sa_profile', JSON.stringify({ darkVariant: 'true-black' }));
    const a = t.loadTheme();
    assert.equal(t.themeChoiceOf(a), 'midnight');
    assert.equal(JSON.parse(store.get('sa_theme')).darkTone, 'midnight', 'written back once');
    // a later Dusk choice is never re-migrated, even though the old field remains
    store.set('sa_theme', JSON.stringify({ ...a, darkTone: 'dusk' }));
    assert.equal(t.themeChoiceOf(t.loadTheme()), 'dark');

    store.set('sa_theme', JSON.stringify({ mode: 'dark' }));
    store.set('sa_profile', JSON.stringify({ darkVariant: 'slate-ink' }));
    assert.equal(t.themeChoiceOf(t.loadTheme()), 'dark');
  } finally {
    delete globalThis.localStorage;
  }
});

test('modes · Dusk ladder is lifted and Midnight has its own data-tone substrate block', () => {
  const css = read('styles/00-base.css');
  const dusk = css.slice(css.indexOf('html[data-mode="dark"] {'), css.indexOf('\n}', css.indexOf('html[data-mode="dark"] {')));
  assert.match(dusk, /--sf-base:\s+oklch\(18\.0% /);
  assert.match(dusk, /--sf-raised-2: oklch\(27\.5% /);
  assert.match(dusk, /--text-3: oklch\(78% /, 'tertiary ink re-solved for the lifted ground');
  const midAt = css.indexOf('html[data-mode="dark"][data-tone="midnight"] {');
  assert.ok(midAt > 0);
  const mid = css.slice(midAt, css.indexOf('\n}', midAt));
  assert.match(mid, /--sf-base:\s+oklch\( 4\.0% /);
  // nothing paints the near-black ladder inline any more
  assert.doesNotMatch(read('screens/settings/appearance-vars.js'), /function darkVariantVars/);
  assert.match(read('theme.js'), /dataset\.tone = tone/);
});

// ── item 64 · Sync now + setup doors ─────────────────────────────────────────

// 2026-09-25 optimize-16 w1a: Google Sheets is one group on Data & backups;
// "Sync now" is disabled until a spreadsheet ID is set.
test('64 · Data & backups offers Sync now beside the auto-sync switch, inert while syncing or without a spreadsheet', async () => {
  const data = await import(url('screens/settings/sections/data.js'));
  const withId = { sheets: { config: { spreadsheetId: 'SHEET' } } };
  const idle = data.sheetsRows({ settings: { sheetsAutoSyncEnabled: true } }, withId, '');
  assert.match(idle, /data-action="sheets-sync-now"/);
  assert.doesNotMatch(idle, /data-action="sheets-sync-now"[^>]*disabled/);
  assert.match(idle, /data-action="sn-toggle-sheets-autosync"/);
  const busy = data.sheetsRows({ settings: {} }, { ...withId, settingsBusy: { sheetsSync: true } }, '');
  assert.match(busy, /data-action="sheets-sync-now"[^>]*disabled/);
  const noId = data.sheetsRows({ settings: { a: 1 } }, { sheets: { config: { spreadsheetId: '' } } }, '');
  assert.match(noId, /data-action="sheets-sync-now"[^>]*disabled/);
  const handlers = await import(url('screens/settings/handlers.js'));
  assert.equal(typeof handlers.actions['sheets-sync-now'], 'function', 'the emitter has a live handler');
});

test('64 · the workspace transfer panel carries the setup export/import doors', async () => {
  const src = read('screens/settings/sections/workspace.js');
  assert.match(src, /action: 'settings-export-setup'/);
  assert.match(src, /action: 'settings-import-setup'/);
  const handlers = await import(url('screens/settings/handlers.js'));
  assert.equal(typeof handlers.actions['settings-export-setup'], 'function');
  assert.equal(typeof handlers.actions['settings-import-setup'], 'function');
});

// ── item 65 · rail ───────────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w1a: ordinary rows carry no state glyph any more,
// so the glyph legend ⓘ left the sidebar header; the groups keep their gap.
test('65 · the sidebar header leads with "‹ Settings"; groups get their own gap', async () => {
  const rail = await import(url('screens/settings/rail.js'));
  const html = rail.renderSettingsSidebar({});
  assert.doesNotMatch(html, /sn-legend|State glyphs<\/div>/, 'no legend block at the foot');
  assert.match(html, /class="sb-sethead"/);
  assert.ok(html.indexOf('sb-sethead') < html.indexOf('sb-sgroup'), 'header comes first');
  assert.match(stripComments(read('styles/03-sidebar.css')),
    /#sidebar \.sb-sgroup \+ \.sb-sgroup \{ margin-top: var\(--space-3\); \}/);
});

// ── item 71 ─────────────────────────────────────────────────────────────

test('71 · onboarding anchor uses the 1.5 display style; inputs sit on the --sf ladder', () => {
  const css = stripComments(read('styles/20-onboarding.css'));
  const anchor = css.slice(css.indexOf('.onb-anchor {'), css.indexOf('}', css.indexOf('.onb-anchor {')));
  assert.match(anchor, /font-family: var\(--font-sans\)/);
  assert.match(anchor, /font-weight: 700/);
  const input = css.slice(css.indexOf('.onb-input {'), css.indexOf('}', css.indexOf('.onb-input {')));
  assert.match(input, /background: var\(--sf-sunken\)/);
  assert.doesNotMatch(input, /var\(--sf-raised\)/);
});
