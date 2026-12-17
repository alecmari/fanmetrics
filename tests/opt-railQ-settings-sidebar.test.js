'use strict';

// tests/opt-railQ-settings-sidebar.test.js — optimize-16 Rail Q (2026-09-24).
//
// OWNER: "it's always one side tab, never two." Apple's rule is one navigation
// sidebar per window. While Settings is open, the ONE sidebar shows "‹ Settings"
// and the Settings section groups; the Settings screen draws no second rail.
// And: "these aren't the same size … is that the apple way?" — every docked
// column shares the sidebar's top/bottom edge through one chrome-inset token.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function shellArgs(extra = {}) {
  return {
    workspace: { artists: [{ id: 'a1', name: 'Elias', postCount: 1, totalReach: 1 }], user: { name: 'You' } },
    route: 'settings', activeArtistId: 'a1', bodyHtml: '<p>b</p>', themeMode: 'light', theme: {},
    notice: null, activity: null, ...extra,
  };
}
const sidebarOf = (html) => html.slice(html.indexOf('<aside id="sidebar"'), html.indexOf('</aside>') + 8);

test('Rail Q · Settings renders NO second navigation rail', async () => {
  await import(url('screens/settings/index.js'));
  const { renderSettingsChassis } = await import(url('screens/settings/view.js'));
  const html = renderSettingsChassis(null, { settingsSectionId: 'appearance' });
  assert.doesNotMatch(html, /sn-rail|data-action="rail"|<nav\b/, 'the chassis is the pane alone');
  assert.match(html, /class="sn-pane"/); // 2026-09-25 optimize-16 w1a: opaque pane, no glass classes
  assert.match(stripComments(read('styles/20-settings.css')), /\.sn-page \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);/,
    'the pane takes the full width');
});

test('Rail Q · every Settings section is reachable (and named) from the one sidebar', async () => {
  const settings = await import(url('screens/settings/index.js'));
  void settings;
  const { getScreen } = await import(url('core/screens.js'));
  const { renderShell } = await import(url('layout/shell.js'));
  const { SETTINGS_SECTION_IDS, SETTINGS_SECTION_LABELS } = await import(url('screens/settings/rail.js'));
  const def = getScreen('settings');
  assert.equal(typeof def.sidebar, 'function', 'the screen exposes the sidebar hook');
  // 2026-09-25 optimize-16 w1a: seven job sections; a retired id ('engine')
  // resolves through the alias table to its home ('alerts').
  const nav = def.sidebar({ settingsView: 'rail', settingsSectionId: 'engine', settingsChassis: null }, {});
  assert.equal(nav.kind, 'settings');
  const aside = sidebarOf(renderShell(shellArgs({ sidebarNav: nav })));
  assert.match(aside, /<div class="sb-body" data-sb-mode="settings"/);
  assert.doesNotMatch(aside, /data-nav-id="today"/, 'the app nav is swapped out, not doubled');
  assert.equal(SETTINGS_SECTION_IDS.length, 8); // 1.7 U0: + Calendars
  for (const id of SETTINGS_SECTION_IDS) {
    const m = aside.match(new RegExp(`<button class="tab[^"]*" type="button" data-action="rail" data-id="${id}"[^>]*>`));
    assert.ok(m, `${id} has a sidebar row`);
    assert.match(m[0], new RegExp(`aria-label="${SETTINGS_SECTION_LABELS[id].replace('&', '&amp;')}"`), `${id} is named`);
  }
  const current = [...aside.matchAll(/data-id="([^"]+)"[^>]*aria-current="page"/g)].map((x) => x[1]);
  assert.deepEqual(current, ['alerts'], 'only the selected section is current');
  const tabStops = [...aside.matchAll(/data-action="rail"[^>]*tabindex="0"/g)];
  assert.equal(tabStops.length, 1, 'one roving tab stop');
  assert.match(aside, /data-action="sidebar-settings-back" aria-label="Leave Settings"/, 'the way back');
  // The legacy body (settingsView null) hands the sidebar nothing.
  assert.equal(def.sidebar({ settingsView: null }, {}), null);
});

test('Rail Q · every section has a distinct icon for the collapsed rail', async () => {
  const { SETTINGS_RAIL } = await import(url('screens/settings/rail.js'));
  const { icon } = await import(url('icons.js'));
  const items = SETTINGS_RAIL.flatMap((g) => g.items);
  const names = items.map((i) => i.iconName);
  assert.ok(names.every(Boolean), 'every section names an icon');
  assert.equal(new Set(names).size, names.length, 'no two sections share an icon');
  for (const n of names) assert.match(icon(n, { size: 16 }), /<svg/, `${n} exists in icons.js`);
});

test('Rail Q · badges are the sections\' own, drawn in the sidebar row', async () => {
  const { renderSettingsSidebar } = await import(url('screens/settings/rail.js'));
  // 2026-09-25 optimize-16 w1a: badges mark only something fixable on the
  // page (§5.9); the badge's meaning is part of the row's accessible name.
  const html = renderSettingsSidebar({ activeId: 'general', badges: { 'connections-keys': { state: 'bad', count: 2, help: '2 sign-ins need you' } } });
  const row = html.match(/<button[^>]*data-id="connections-keys"[^>]*>[\s\S]*?<\/button>/)[0];
  assert.match(row, /class="sn-badge sn-badge--bad"/);
  assert.match(row, /<span class="sn-bcount">2<\/span>/);
  assert.match(row, /title="2 sign-ins need you"/);
  assert.match(row, /aria-label="Connections &amp; keys, 2 sign-ins need you"/);
  assert.doesNotMatch(html.match(/<button[^>]*data-id="team"[^>]*>[\s\S]*?<\/button>/)[0], /sn-badge/, 'no badge where none is declared');
});

test('Rail Q · the existing section routing is unchanged; app.js wires the hook and the back action', () => {
  assert.match(read('screens/settings/handlers.js'), /rail: async \(target, ctx, eventType\) => \{/);
  const app = read('app.js');
  assert.match(app, /sidebarNav: getScreen\(state\.route\)\?\.sidebar\?\.\(state, sharedCtx\) \?\? null,/);
  assert.match(app, /'sidebar-settings-back': \(target, ctx\) => \{[\s\S]{0,300}historyBack\(ctx, \{ rerenderWithLoad \}\)[\s\S]{0,120}navigateTo\(ctx, 'today', \{ rerenderWithLoad \}\)/);
  assert.match(read('core/screens.js'), /sidebar: typeof def\.sidebar === 'function' \? def\.sidebar : undefined,/);
});

// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §3.2 + the w1c ruling): the sidebar
// never moves on a route change, so the Settings swap is ONE 150ms opacity
// crossfade of the swapped list — no slide, no stagger — and never on an
// ancestor of the liquid indicator or the plate (the body is their sibling).
test('Rail Q · the Settings swap is a 150ms crossfade of the list, never a slide, never on a glass ancestor', () => {
  const js = read('layout/sidebar-rail.js');
  const fn = js.slice(js.indexOf('export function syncSidebarMode'), js.indexOf('// ── The sidebar'));
  assert.match(js, /export const SIDEBAR_SWAP_MS = 150;/);
  // w1d fix round (2026-09-25 optimize-16): the fade runs on the body's rows
  // (sidebarFadeTargets), never on `.sb-body`, which holds the liquid indicator.
  assert.match(fn, /el\.animate\(\[\{ opacity: 0 \}, \{ opacity: 1 \}\], \{ duration: SIDEBAR_SWAP_MS/);
  assert.doesNotMatch(fn, /body\.animate\(/, 'never an ancestor of the liquid indicator');
  assert.doesNotMatch(fn, /translateX|transform/, 'no slide');
  assert.doesNotMatch(fn, /delay:/, 'no stagger');
  assert.match(fn, /plan\.kind === 'none'\) return;/, 'Instant swaps without a fade');
  assert.match(read('app.js'), /syncLiquidIndicator\(\);\s*\/\/ Rail Q[^\n]*\n\s*syncSidebarMode\(\);/);
});

test('Rail Q · collapsed Settings list: captions become dividers (still named), badge is a mark on the icon', () => {
  const css = stripComments(read('styles/03-sidebar.css'));
  const rail = css.slice(css.indexOf('@container sb (max-width: 100px)'));
  assert.match(rail, /#sidebar \.sb-glabel \{[^}]*clip-path: inset\(50%\);/);
  assert.doesNotMatch(rail, /\.sb-glabel[^{]*\{[^}]*display:\s*none/);
  assert.match(rail, /#sidebar \.sb-sgroup \+ \.sb-sgroup \{[^}]*border-top: 1px solid var\(--rule-faint\);/);
  assert.match(rail, /#sidebar \.tab \.sn-badge \{[^}]*position: absolute;/);
});

test('Rail Q · one chrome inset: the sidebar and every docked column share top, bottom and radius', () => {
  const sb = stripComments(read('styles/03-sidebar.css'));
  assert.match(sb, /--chrome-inset-top: calc\(var\(--chrome-h\) \+ 22px\);/);
  assert.match(sb, /--chrome-inset-bottom: var\(--space-5\);/);
  assert.match(sb, /--chrome-col-h: calc\(100vh - var\(--chrome-inset-top\) - var\(--chrome-inset-bottom\)\);/);
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §2.2): the sidebar is EDGE TO
  // EDGE — top 0, bottom 0, left 0, radius 0 (the window corner clips it);
  // its rows start below the traffic-light strip (--sb-top). The docked
  // columns keep the shared inset below. 2026-09-27 optimize-16 rail-revert:
  // top is the --sb-frame-top var, pinned to 0px in every state — ONE
  // continuous full-height rail, never cut short below the toolbar row.
  assert.match(sb, /#sidebar \{[^}]*top: var\(--sb-frame-top\);[^}]*bottom: 0;[^}]*left: 0;/);
  assert.match(sb, /--sb-frame-top: 0px;/);
  assert.match(sb, /#sidebar \.sb-plate \{[^}]*border-radius: 0;/);
  assert.match(stripComments(read('styles/02-shell-topbar.css')), /padding-top: var\(--chrome-inset-top\);/,
    'the page itself starts on the same line');
  for (const [file, sel] of [['styles/20-music.css', '.mus-rail {'], ['styles/22-explore-rpt.css', '.xrail {'], ['styles/20-content.css', '.ctnt-detail {']]) {
    const css = stripComments(read(file));
    const i = css.indexOf(sel);
    const body = css.slice(i, css.indexOf('}', i));
    assert.match(body, /position: sticky;/, `${file} ${sel} docks`);
    assert.match(body, /max-height: var\(--chrome-col-h\);/, `${file} ${sel} is bounded by the one token`);
    assert.doesNotMatch(body, /22px/, `${file} ${sel} states no clearance of its own`);
  }
  assert.match(stripComments(read('styles/22-music-catalog.css')), /\.mus-rail > \.mrl \{\s*flex: 1 1 auto;/,
    'the catalog card fills its column, so its bottom edge meets the sidebar\'s');
});
