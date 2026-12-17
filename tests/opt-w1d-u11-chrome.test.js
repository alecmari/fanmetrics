'use strict';

// optimize-16 · wave 1d · unit u11-shell — THE CHROME (2026-09-25).
// DESIGN-1.6 §5.1 / §2.2 / §1.7 (toolbar, avatar menu, palette, sidebar
// geometry, role gating) with the OWNER OVERRIDE of §2.2: the sidebar
// collapses to the ICON RAIL (Rail Q), never a full hide.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const MAX = { id: 'a622d8bb', name: 'Elias Thorne', postCount: 10 };
const KIT = { id: '5e92973e', name: 'Delia Marsh', postCount: 5 };
function args(extra = {}) {
  return {
    workspace: { artists: [MAX, KIT], user: { name: 'Alec Marinov', role: 'Admin' } },
    route: 'today', activeArtistId: MAX.id, bodyHtml: '<p>b</p>', themeMode: 'dark', theme: { mode: 'dark' },
    notice: null, activity: null, org: { id: 'o', name: 'Green Door Artists' }, ...extra,
  };
}
const between = (html, a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));

test('toolbar: leading Back / Forward; trailing Search capsule then ONE group [Journal · Bell · Avatar]', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(args({ canGoBack: true }));
  const lead = between(html, '<div class="cx cx-l">', '<div class="cx cx-r">');
  assert.match(lead, /data-action="history-back" aria-label="Back \(⌘\[\)"/);
  assert.match(lead, /data-action="history-forward" aria-label="Forward \(⌘\]\)"[^>]* disabled/);
  const trail = html.slice(html.indexOf('<div class="cx cx-r">'));
  const order = ['id="searchcap"', 'class="tb-journal-btn', 'id="notifbtn"', 'id="acctbtn"'].map((s) => trail.indexOf(s));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), `order ${order}`);
  assert.match(trail, /<span class="srch-ph">Search or jump to…<\/span>\s*<kbd class="kbd" aria-hidden="true">⌘K<\/kbd>/);
  assert.match(trail, /data-action="search"[^>]*aria-keyshortcuts="Meta\+K"/);
  // ONE shared group for the three.
  const util = between(trail, '<div id="utilcap"', '</div>\n    </div>');
  for (const id of ['tb-journal-btn', 'id="notifbtn"', 'id="acctbtn"']) assert.ok(util.includes(id), `${id} is in the shared group`);
  // Removed: gear, palette (Appearance), doc and IDLE.
  assert.doesNotMatch(html, /id="apbtn"|id="gearbtn"|data-action="appearance"|class="activity-pill|>IDLE</);
  assert.doesNotMatch(trail, /data-route="settings"[^>]*class="iconbtn"|id="settingsbtn"/);
  const css = read('styles/02-shell-topbar.css');
  assert.match(css, /#searchcap \{\s*min-width: 260px;\s*\}/, '§2.2: at least 260px');
});

test('toolbar: the sidebar toggle is grouped with Back/Forward in ONE glass capsule and the rail cuts short below the toolbar row (2026-09-27 optimize-16 rail-titlebar)', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const open = renderShell(args());
  assert.match(open, /id="sbtoggle" class="iconbtn" type="button" data-action="sidebar-toggle"[\s\S]*?aria-keyshortcuts="Control\+Meta\+S"/);
  // The toggle now lives INSIDE #histcap's own glass capsule, ahead of Back/Forward.
  const histcap = between(open, '<div id="histcap" class="cpill lg tb-nodrag" data-glass>', '</div>\n    </div>');
  assert.ok(histcap.indexOf('id="sbtogglecap"') < histcap.indexOf('data-action="history-back"'), 'toggle precedes Back inside the shared capsule');
  const css = read('styles/03-sidebar.css');
  assert.match(css, /#histcap #sbtoggle,\s*#histcap #sbtoggle\[aria-expanded="true"\] \{/, 'the toggle wears the same capsule material as Back/Forward, no separate floating circle');
  assert.match(css, /#chrome > \.cx-l \{\s*padding-left: max\(0px, calc\(max\(var\(--sb-w\) \+ 14px/, 'the leading group starts at --sb-w + 14px');
  // OWNER OVERRIDE: collapsed = a plain icon rail (never a full hide) — real
  // 78pt at every Text size (2026-09-27 optimize-16 rail-revert), zoom-divided
  // so the ~54pt traffic lights (TL_X 12, electron/app-menu.js) stay centred
  // with 12pt clear either side, since the lights sit ON the rail again (ONE
  // continuous full-height rail, never cut short below the toolbar row).
  assert.match(css, /--sb-w-rail: calc\(80px \/ var\(--app-zoom, 1\)\);/);
  assert.match(css, /html\[data-rail="collapsed"\] \{\s*--sb-w: var\(--sb-w-rail\);\s*\}/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /html\[data-rail="collapsed"\][^{]*#sidebar[^{]*\{[^}]*display:\s*none/);
});

test('sidebar geometry §2.2: edge to edge, 256 open, resizable 220–320, weight 500 always, accent icons, 16% selection', async () => {
  const css = read('styles/03-sidebar.css');
  assert.match(css, /--sb-w-open: 256px;/);
  // 2026-09-27 optimize-16 rail-revert: top: 0 in every state — ONE
  // continuous full-height rail, open or collapsed.
  assert.match(css, /#sidebar \{[\s\S]*?top: var\(--sb-frame-top\);\s*bottom: 0;\s*left: 0;/);
  assert.match(css, /--sb-frame-top: 0px;/);
  assert.match(css, /#sidebar \.sb-plate \{[^}]*border-radius: 0;/);
  assert.match(css, /--sb-top: 62px;/, '.sb-body starts under the 62px light strip (r18-tlrow: on open macOS the switcher leaves the flow for the strip, so the rows start here; tests/r18-tlrow-switcher.test.js)');
  assert.match(css, /--sb-sel: color-mix\(in oklab, var\(--accent\) 16%, transparent\);/);
  assert.match(css, /--sb-hover: color-mix\(in oklab, var\(--text\) 7%, transparent\);/);
  const tab = css.slice(css.indexOf('#sidebar .tab {'), css.indexOf('}', css.indexOf('#sidebar .tab {')));
  assert.match(tab, /color: var\(--text\);/);
  assert.match(tab, /font-weight: 500;/);
  assert.doesNotMatch(tab, /transform/, 'fill changes only — no press bounce on sidebar rows (§3.2)');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#sidebar[^{]*\.tab[^{]*\{[^}]*font-weight:\s*(?!500)\d+/, 'no state changes the weight');
  assert.match(css, /#sidebar \.sb-ic \{[^}]*color: var\(--accent-text, var\(--accent\)\);/);
  assert.match(css, /#sidebar #tabs \.tab-liquid \{[^}]*background: var\(--sb-sel\);/, 'the liquid indicator wears the same fill');

  const rail = await import(url('layout/sidebar-rail.js'));
  assert.equal(rail.SB_W_DEFAULT, 256);
  assert.equal(rail.clampSidebarWidth(100), 220);
  assert.equal(rail.clampSidebarWidth(999), 320);
  assert.equal(rail.clampSidebarWidth('abc'), 256);
  assert.equal(rail.clampSidebarWidth(263.6), 264);
  const { renderShell } = await import(url('layout/shell.js'));
  assert.match(renderShell(args()), /<div class="sb-resize" role="separator" aria-orientation="vertical" aria-label="Sidebar width"\s*aria-valuemin="220" aria-valuemax="320" tabindex="0" data-sb-resize><\/div>/);
});

test('sidebar §5.1: switcher · Today · Audience · Releases · Content · Reports · footer Connections (capsule) · Settings · org line', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(args({ connectionsCount: 3 }));
  const aside = between(html, '<aside id="sidebar"', '</aside>');
  const ids = [...aside.matchAll(/data-nav-id="([^"]+)"/g)].map((m) => m[1]);
  // 2026-09-27 optimize-16 sidebar (second pass): Roster and Ask stay retired
  // from the sidebar rows (still reachable via the workspace switcher / ⌘K);
  // Music relabels to Releases with no static child of its own (its
  // launch-window row is dynamic, not present in this ctx); Pitching folds
  // back into Releases and loses its own row too (⌘K only, cmd-pitching-open).
  // 1.7 U0: Calendar is the sixth row; Files heads the footer, and the
  // capture badge row takes Connections' slot (Files · Connections · Status ·
  // Settings) rather than jumping ahead of Files.
  assert.deepEqual(ids, ['today', 'audience', 'music', 'content', 'reports', 'event-calendar', 'files', 'connections', 'status', 'settings']);
  assert.ok(aside.indexOf('id="wscap"') < aside.indexOf('data-nav-id="today"'), 'the artist switcher heads the sidebar');
  assert.match(aside, /<nav class="sb-foot" aria-label="Manage">[\s\S]*data-nav-id="connections"[\s\S]*<span class="sb-count" aria-hidden="true">3<\/span>[\s\S]*data-nav-id="status"[\s\S]*data-nav-id="settings"/);
  // 2026-09-25 optimize-16 w1d fix round: the line carries its full text as a
  // title (the org name may ellipsize so the role never does).
  assert.match(aside, /<p class="sb-org" title="Green Door Artists · You’re the admin">[\s\S]*?<span class="sb-org-name">Green Door Artists<\/span><span class="sb-org-role">\u00a0· You’re the admin<\/span><\/p>/);
  const css = read('styles/03-sidebar.css');
  assert.match(css, /#sidebar \.sb-count \{[^}]*background: color-mix\(in oklab, var\(--text\) 9%, transparent\);[^}]*color: var\(--text-2\);/, 'a NEUTRAL capsule, never a status colour');
});

test('switcher §5.1/§2.8: "All artists (Roster)" first; "Edit {artist}…" under each; org header in sentence case', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(args());
  const menu = between(html, '<div id="wsmenu"', '<div class="sb-resize"');
  const first = menu.indexOf('data-action="route" data-route="roster"');
  assert.ok(first > 0 && first < menu.indexOf('data-action="select-artist"'), 'All artists is the first entry');
  assert.match(menu, /<strong>All artists<\/strong><span class="sub">Roster<\/span>/);
  assert.match(menu, /<p class="menucap wsmenu-org">Green Door Artists<\/p>/);
  assert.doesNotMatch(menu, /text-transform|GREEN DOOR/);
  const edits = [...menu.matchAll(/data-action="open-edit-artist" data-artist-id="([^"]+)">\s*<span>Edit ([^<]+)…<\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(edits, [[MAX.id, 'Elias Thorne'], [KIT.id, 'Delia Marsh']]);
  assert.ok(menu.indexOf(`data-artist-id="${MAX.id}"`) < menu.indexOf(`Edit Elias Thorne`), 'edit sits under its artist');
  const css = read('styles/03-sidebar.css');
  assert.match(css, /#sidebar #wsmenu \{\s*left: 10px;\s*top: calc\(var\(--sb-ws-bottom\) \+ 6px\);/, 'drops 6px below the switcher, inset 10px (rail / non-macOS; the open macOS strip position is pinned in tests/r18-tlrow-switcher.test.js)');
});

test('avatar menu §5.1: identity (name, role · org), sync row with a text equivalent, four-way Theme, Settings… ⌘,, shortcuts, What\'s new, Sign out', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(args({ accountMenuOpen: true, identity: { signedIn: true, email: 'alec@example.com' } }));
  const menu = between(html, '<div id="acctmenu"', '${');
  assert.match(menu, /<div class="menuid-name">Alec Marinov<\/div>\s*<div class="menuid-role">Admin · Green Door Artists<\/div>/);
  assert.match(menu, /<span class="acct-sync-dot is-on" aria-hidden="true"><\/span><span class="acct-sync-text">Team sync on · alec@example\.com<\/span>/);
  const seg = [...menu.matchAll(/data-action="theme-set" data-choice="(\w+)" aria-checked="(true|false)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2], m[3]]);
  assert.deepEqual(seg, [['light', 'false', 'Daylight'], ['dark', 'true', 'Dusk'], ['midnight', 'false', 'Midnight'], ['system', 'false', 'System']]);
  const order = ['Settings…', 'Keyboard shortcuts', 'What’s new in 1.6', 'Sign out'].map((t) => menu.indexOf(t));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), `order ${order}`);
  assert.match(menu, /<kbd class="menurow-kbd" aria-hidden="true">⌘,<\/kbd>/);
  assert.match(read('app.js'), /'open-shortcuts': \(target, ctx\) => \{\s*ctx\.accountMenuOpen = false;\s*ctx\.shortcutSheetOpen = true;/);
  const css = read('styles/02-shell-topbar.css');
  assert.match(css, /#chrome #acctmenu \{[^}]*width: 300px;/);
  assert.match(css, /#chrome #notifmenu \{[^}]*width: min\(420px/);
});

test('role gating: a reader loses Connections and every create/edit door, with ONE line saying why', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const { READER_EXPLANATION } = await import(url('state/collect-role.js'));
  const html = renderShell(args({ collectRole: 'reader', connectionsCount: 3, accountMenuOpen: true }));
  assert.doesNotMatch(html, /data-nav-id="connections"|data-route="connections"/);
  assert.doesNotMatch(html, /open-edit-artist|open-add-artist/);
  assert.match(html, new RegExp(`<p class="sb-note">${READER_EXPLANATION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</p>`));
  assert.ok(READER_EXPLANATION.length <= 40, 'one line at the sidebar width');
  assert.match(html, /<span class="sb-org-role">\u00a0· Viewer<\/span>/);
  assert.match(html, /<div class="menuid-role">Viewer · Green Door Artists<\/div>/);
  assert.match(html, /data-collect-role="reader"/);
  const writer = renderShell(args({ connectionsCount: 3 }));
  assert.doesNotMatch(writer, /class="sb-note"/);
  assert.match(writer, /data-nav-id="connections"/);
});

test('palette §5.1: Switch to / Edit {artist}…, Settings pages found by their retired ids, New note / task; 1.5 stubs only once registered', async () => {
  const nav = await import(url('core/nav-index.js'));
  const idx = nav.buildNavIndex({ artists: [MAX, KIT], activeArtistId: MAX.id });
  const byId = Object.fromEntries(idx.map((e) => [e.id, e]));
  assert.equal(byId[`switch-${KIT.id}`].label, 'Switch to Delia Marsh');
  assert.equal(byId[`switch-${KIT.id}`].action, 'select-artist');
  assert.equal(byId[`switch-${MAX.id}`], undefined, 'never "switch" to the artist already shown');
  assert.equal(byId[`edit-${MAX.id}`].action, 'open-edit-artist');
  assert.equal(byId['cmd-note-new'].kind, 'journal');
  assert.equal(byId['cmd-task-new'].journalKind, 'task');
  assert.equal(byId['cmd-goal-new'], undefined, 'no dead row before unit 1.5 registers the action');
  assert.equal(byId['cmd-pin-this'], undefined);
  const withStubs = nav.buildNavIndex({ artists: [MAX], activeArtistId: MAX.id, hasAction: (n) => n === 'goal-new' });
  assert.ok(withStubs.some((e) => e.id === 'cmd-goal-new'));
  // Settings pages: the retired id finds the page, and is never printed.
  assert.equal(nav.filterNavIndex(idx, 'appearance')[0].label, 'Settings › General');
  assert.equal(nav.filterNavIndex(idx, 'danger')[0].id, 'settings-data');
  assert.ok(idx.filter((e) => e.id.startsWith('settings-')).every((e) => e.sublabel === 'Settings'));
  // Readers: no Edit rows.
  const reader = nav.buildNavIndex({ artists: [MAX, KIT], activeArtistId: MAX.id, collectRole: 'reader' });
  assert.ok(!reader.some((e) => e.action === 'open-edit-artist'));
  assert.ok(!reader.some((e) => e.route === 'connections'));
  // 2026-09-27 optimize-16 cmdk: the scope satellites are retired — ⌘K is one
  // grouped list (Top hit / Answers / Things / Actions); artist switching is ⌘⇧A.
  const { PALETTE_SCOPES } = await import(url('components/command-palette.js'));
  assert.deepEqual(PALETTE_SCOPES, []);
  // The executor runs action / artist entries through the ONE dispatcher.
  const cp = read('components/command-palette.js');
  assert.match(cp, /if \(entry\.kind === 'action' \|\| entry\.kind === 'artist'\) \{\s*if \(typeof ctx\._dispatchAction === 'function'\) \{\s*await ctx\._dispatchAction\(entry\.action, entry\.data \|\| \{\}\);/);
  assert.match(cp, /openJournalFor\(\{ kind: entry\.journalKind === 'task' \? 'task' : 'note' \}, ctx\);/);
  assert.match(read('app.js'), /state\._dispatchAction = \(action, data = \{\}\) => _dispatchSynthetic\(action, data\);/);
});

test('settings swap §3.2: ONE 150ms crossfade of the list, never a slide, never on the plate', () => {
  const src = read('layout/sidebar-rail.js');
  const fn = src.slice(src.indexOf('export function syncSidebarMode'), src.indexOf('// ── The sidebar\'s width'));
  assert.match(fn, /const body = document\.querySelector\('#sidebar \.sb-body'\);/);
  // Fix round: the rows fade (sidebarFadeTargets), never `.sb-body` itself —
  // it is an ancestor of the liquid indicator.
  assert.match(fn, /for \(const el of sidebarFadeTargets\(body\)\)/);
  assert.match(fn, /el\.animate\(\[\{ opacity: 0 \}, \{ opacity: 1 \}\], \{ duration: SIDEBAR_SWAP_MS, easing: 'linear', fill: 'backwards' \}\);/);
  assert.doesNotMatch(fn, /body\.animate\(/);
  assert.match(fn, /plan\.kind === 'none'\) return;/, 'Instant swaps with no fade');
  assert.doesNotMatch(fn, /translate|sb-plate|delay/);
});

// 1.9 Plan B Task 5 (R25): in on --dur-slow (opacity standard, travel enter), out on --dur-fast.
test('toast §3.2: bottom-centre of the CONTENT pane, 16px up; slow in; fast opacity out', () => {
  const css = read('styles/95-toast.css');
  const root = css.slice(css.indexOf('.sa-toast-root {'), css.indexOf('}', css.indexOf('.sa-toast-root {')));
  assert.match(root, /left: calc\(var\(--sb-w, 0px\) \+ \(100vw - var\(--sb-w, 0px\)\) \/ 2\);/);
  assert.match(root, /bottom: 16px;/);
  assert.match(root, /transform: translateX\(-50%\);/);
  assert.match(root, /align-items: center;/);
  assert.match(css, /transition: opacity var\(--dur-slow\) var\(--ease-standard\),\s*transform var\(--dur-slow\) var\(--ease-enter\);/);
  const out = css.slice(css.indexOf('.sa-toast.is-out {'), css.indexOf('}', css.indexOf('.sa-toast.is-out {')));
  assert.match(out, /transition: opacity var\(--dur-fast\) var\(--ease-exit\);/);
  assert.doesNotMatch(out, /transform var/, 'the exit is opacity only');
});

test('keyboard §5.1: ⌃⌘S toggles the app sidebar (⌘\\ still works); ⌘1…⌘5 follow the new order', async () => {
  const app = read('app.js');
  assert.match(app, /const _ctrlCmdS = event\.ctrlKey && event\.metaKey && !event\.altKey && !event\.shiftKey\s*\n?\s*&& \(event\.key === 's' \|\| event\.key === 'S' \|\| event\.code === 'KeyS'\);/);
  const { SIDEBAR_SHORTCUTS } = await import(url('layout/shell.js'));
  // 2026-09-27 optimize-16 sidebar (second pass): Roster, Ask and now
  // Pitching all stay off the tree, so the shortcuts run ⌘1…⌘5.
  // 1.7 U0: Calendar is the sixth row, ⌘6.
  assert.deepEqual([...SIDEBAR_SHORTCUTS], ['today', 'audience', 'music', 'content', 'reports', 'event-calendar']);
});
