'use strict';

// optimize-16 · Unit U16 (ONE-STEP NAVIGATION), 2026-09-24. Owner: "the 2 step
// navigation (main nav, and sub nav) can be kind of annoying … feel free to
// reorganize as long as all data is still reachable." Regression pins for:
//   · the sidebar TREE — order, ids, ⌘1…⌘5 map (2026-09-27 second pass),
//     Audience/Ask/Reports promoted out of Explore (orchestrator IA ruling:
//     "Ask" is one row, Compare stays reachable via the palette);
//   · REACHABILITY — every registered NAV_ITEMS route, every Music section and
//     every Explore segment has a door, and every door dispatches an action
//     that really exists;
//   · exactly one "you are here" row per render, in every state;
//   · the palette's "Go to" list mirrors the sidebar, and its executor seeds
//     the same section/segment fields the sidebar does;
//   · COLLAPSE — the persisted profile.ui.navCollapsed preference, the toggle,
//     ⌘\, and the CSS that turns the rail on (preference OR narrow window);
//   · the keyboard map (roving tabindex + ↑/↓/Home/End).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

function shellArgs(extra = {}) {
  return {
    workspace: { artists: [{ id: 'a1', name: 'Elias <Thorne>', postCount: 1, totalReach: 1 }], user: { name: 'You' } },
    route: 'today', activeArtistId: 'a1', bodyHtml: '<p>b</p>', themeMode: 'light', theme: {},
    notice: null, activity: null, ...extra,
  };
}
const sidebarOf = (html) => html.slice(html.indexOf('<aside id="sidebar"'), html.indexOf('</aside>') + 8);
const navOf = (html) => {
  const s = html.indexOf('<nav id="tabs"');
  return html.slice(s, html.indexOf('</nav>', s));
};
const rowTag = (html, id) => {
  const m = html.match(new RegExp(`<button class="tab[^"]*" type="button"[^>]*data-nav-id="${id}"[^>]*>`));
  return m ? m[0] : null;
};

// ── the tree ─────────────────────────────────────────────────────────────────
// 2026-09-27 optimize-16 sidebar (owner-approved SECOND pass): five FIXED
// rows — Today · Audience · Releases · Content · Reports. Pitching (with its
// Playlists child) FOLDS BACK into Releases instead of keeping its own
// top-level row: it keeps a ⌘K door (cmd-pitching-open) and its route is
// unchanged, it just has no sidebar seat any more — same shape Roster and
// Ask already had. Music relabels to Releases (musicSection stays 'catalog').
test('U16 tree: Today · Audience · Releases · Content · Reports; footer Connections · Settings', async () => {
  const { SIDEBAR_TREE, SIDEBAR_FOOTER, SIDEBAR_SHORTCUTS } = await import(url('layout/shell.js'));
  // 1.7 U0 (owner 2026-10-01): Calendar is the sixth row, route 'event-calendar'.
  assert.deepEqual(SIDEBAR_TREE.map((i) => i.id), ['today', 'audience', 'music', 'content', 'reports', 'event-calendar']);
  assert.deepEqual(SIDEBAR_TREE.map((i) => i.label), ['Today', 'Audience', 'Releases', 'Content', 'Reports', 'Calendar']);
  const music = SIDEBAR_TREE.find((i) => i.id === 'music');
  assert.equal(music.section, 'catalog', 'the Releases row is Music › Catalog underneath');
  assert.ok(!(music.children || []).length, 'Releases has no STATIC children — the launch-window row is dynamic');
  assert.ok(!SIDEBAR_TREE.some((i) => i.id === 'pitching'), 'Pitching has no top-level row any more');
  assert.deepEqual(
    SIDEBAR_TREE.filter((i) => i.route === 'explore').map((i) => [i.id, i.seg]),
    [['audience', 'audience'], ['reports', 'report']],
    'Ask has no row any more — Investigations/Compare stay reachable via ⌘K only',
  );
  assert.ok(!SIDEBAR_TREE.some((i) => i.id === 'ask'), 'Ask is retired from the tree');
  assert.ok(!SIDEBAR_TREE.some((i) => i.id === 'roster'), 'Roster is retired from the tree');
  // 1.7 U0: Files heads the footer and is NOT writer-only (owner override 2026-10-01).
  assert.deepEqual(SIDEBAR_FOOTER.map((i) => [i.id, !!i.writerOnly]), [['files', false], ['connections', true], ['status', false], ['settings', false]]);
  assert.deepEqual([...SIDEBAR_SHORTCUTS], ['today', 'audience', 'music', 'content', 'reports', 'event-calendar'],
    '⌘1…⌘6 follow the sidebar order');
});

// ── reachability ─────────────────────────────────────────────────────────────
// 2026-09-27 optimize-16 nav: Roster is the one NAV_ITEMS route with no
// sidebar row any more. It is reachable through Today's "All artists
// (Roster)" link (renderWorkspaceCapsule) and the cmd-roster-open ⌘K
// command instead, so it is the one explicit exemption from this sweep.
const SIDEBAR_EXEMPT_ROUTES = new Set(['roster']);

test('U16 reachability: every registered NAV_ITEMS route has a sidebar door (Roster excepted), and no retired route has one', async () => {
  const { NAV_ITEMS, sidebarDestinations } = await import(url('layout/shell.js'));
  const { RETIRED_ROUTES } = await import(url('router/index.js'));
  const { COMMAND_ENTRIES } = await import(url('core/nav-index.js'));
  const routes = new Set(sidebarDestinations({ profileModeId: 'manager' }).map((d) => d.route));
  for (const item of NAV_ITEMS.filter((i) => i.route)) {
    if (SIDEBAR_EXEMPT_ROUTES.has(item.route)) continue;
    assert.ok(routes.has(item.route), `${item.route} is one click away in the sidebar`);
  }
  assert.ok(!routes.has('roster'), 'Roster has no sidebar row any more');
  for (const r of routes) assert.ok(!RETIRED_ROUTES.has(r), `${r} is not a retired route`);
  assert.ok(COMMAND_ENTRIES.some((e) => e.id === 'cmd-roster-open' && e.route === 'roster'), 'Roster keeps a ⌘K door');
  const readerRoutes = sidebarDestinations({ collectRole: 'reader' }).map((d) => d.route);
  assert.ok(!readerRoutes.includes('connections'), 'readers lose Connections');
  assert.ok(sidebarDestinations({ collectRole: 'writer' }).some((d) => d.route === 'connections'));
});

test('U16 reachability: Releases (Catalog) is the one Music row; Pitching/Playlists have no row but stay real subnav values; Audience/Reports are promoted rows, Investigations/Compare are ⌘K-only', async () => {
  const { sidebarDestinations } = await import(url('layout/shell.js'));
  const { COMMAND_ENTRIES } = await import(url('core/nav-index.js'));
  const dests = sidebarDestinations({ profileModeId: 'artist' });
  const musicSrc = read('screens/music/view.js');
  assert.ok(dests.some((d) => d.route === 'music' && d.section === 'catalog'), 'Music › catalog has a row');
  for (const section of ['catalog', 'pitching', 'playlists']) {
    assert.match(musicSrc, new RegExp(`id: '${section}'`), `'${section}' is a real Music subnav value`);
  }
  for (const section of ['pitching', 'playlists']) {
    assert.ok(!dests.some((d) => d.route === 'music' && d.section === section), `Music › ${section} has no sidebar row`);
  }
  assert.ok(COMMAND_ENTRIES.some((e) => e.id === 'cmd-pitching-open' && e.route === 'music' && e.section === 'pitching'),
    'Pitching keeps a ⌘K door');
  const families = read('screens/explore/families.js');
  for (const seg of ['audience', 'investigations', 'report', 'compare']) {
    assert.match(families, new RegExp(`'${seg}'`), `'${seg}' is a real Explore segment id`);
  }
  for (const seg of ['audience', 'report']) {
    assert.ok(dests.some((d) => d.route === 'explore' && d.seg === seg), `Explore › ${seg} has a promoted row`);
  }
  assert.ok(!dests.some((d) => d.route === 'explore' && d.seg === 'investigations'), 'Ask/Investigations has no sidebar row');
  assert.ok(COMMAND_ENTRIES.some((e) => e.id === 'cmd-ask-open' && e.route === 'explore' && e.seg === 'investigations'),
    'Ask keeps a ⌘K door');
});

test('U16 reachability: Compare and Ask keep a keyboard door — palette commands on the same route+seg mechanism', async () => {
  const { COMMAND_ENTRIES, buildNavIndex } = await import(url('core/nav-index.js'));
  const cmp = COMMAND_ENTRIES.find((e) => e.id === 'cmd-compare-open');
  assert.ok(cmp, 'the Compare command exists');
  assert.equal(cmp.route, 'explore');
  assert.equal(cmp.seg, 'compare');
  assert.ok(buildNavIndex({}).some((e) => e.id === 'cmd-compare-open'), 'and is indexed');
  const ask = COMMAND_ENTRIES.find((e) => e.id === 'cmd-ask-open');
  assert.ok(ask, 'the Ask command exists');
  assert.equal(ask.route, 'explore');
  assert.equal(ask.seg, 'investigations');
  assert.ok(buildNavIndex({}).some((e) => e.id === 'cmd-ask-open'), 'and is indexed');
  assert.match(read('components/command-palette.js'), /if \(entry\.seg\) ctx\.exploreSeg = entry\.seg;/,
    'the command executor seeds the segment');
});

test('U16 reachability: off its route a row is a data-action="route" link carrying its seed; on its route it is the screen\'s own switch', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const off = sidebarOf(renderShell(shellArgs({ route: 'today' })));
  assert.match(rowTag(off, 'music'), /data-action="route" data-route="music" data-section="catalog"/, 'Releases row = Catalog');
  assert.match(rowTag(off, 'audience'), /data-action="route" data-route="explore" data-seg="audience"/);
  assert.match(rowTag(off, 'reports'), /data-action="route" data-route="explore" data-seg="report"/);
  assert.equal(rowTag(off, 'pitching'), null, 'Pitching has no sidebar row any more');
  assert.equal(rowTag(off, 'music-playlists'), null, 'Playlists has no sidebar row any more');
  assert.equal(rowTag(off, 'ask'), null, 'Ask has no sidebar row any more');
  assert.equal(rowTag(off, 'roster'), null, 'Roster has no sidebar row any more');
  assert.doesNotMatch(off, /data-route="audience"/, 'the retired audience route is never named');

  const onExplore = sidebarOf(renderShell(shellArgs({ route: 'explore', navSections: { exploreSeg: 'investigations' } })));
  assert.match(rowTag(onExplore, 'reports'), /data-action="a-seg" data-v="report"/);

  // …and those in-screen actions really exist, answering exactly these attributes.
  assert.match(read('screens/music/handlers.js'), /'music-subnav-select': \(target, ctx, eventType\) => \{[\s\S]*?getAttribute\('data-value'\)/);
  assert.match(read('screens/explore/handlers.js'), /'a-seg': \(target, ctx, eventType\) => \{[\s\S]*?target\.dataset\.v/);
});

test('U16 reachability: app.js seeds the Explore segment from a sidebar route link, after the clear block', () => {
  const app = read('app.js');
  assert.match(app, /function _seedExploreSegment\(target\) \{\s*if \(state\.route === 'explore' && target && target\.dataset && target\.dataset\.seg\) \{\s*state\.exploreSeg = target\.dataset\.seg;/);
  const i = app.indexOf("if (action === 'route') {");
  const body = app.slice(i, app.indexOf("if (action === 'navigate')", i));
  assert.match(body, /afterClear: \(\) => \{[\s\S]*_seedExploreSegment\(target\);\s*\},/);
});

// ── you are here ─────────────────────────────────────────────────────────────
// 2026-09-27 optimize-16 sidebar (second pass): Explore's Investigations/
// Compare AND Music's Pitching/Playlists (no sidebar row any more) render
// with NO current row at all, which is the owner-approved fallback ("none
// highlighted is fine") — `want: null` cases below assert zero matches, not
// a stray one.
test('U16 current row: at most one aria-current per render, on the most specific row', async () => {
  const { renderShell, sidebarCurrentId } = await import(url('layout/shell.js'));
  const cases = [
    ['today', {}, 'today'],
    ['content', {}, 'content'],
    ['music', { musicSection: 'pitching' }, null],
    ['music', { musicSection: 'playlists' }, null],
    ['music', { musicSection: 'catalog' }, 'music'],
    ['music', { musicSection: 'release' }, 'music'],
    ['explore', { exploreSeg: 'audience' }, 'audience'],
    ['explore', { exploreSeg: 'report' }, 'reports'],
    ['explore', { exploreSeg: 'compare' }, null],
    ['explore', { exploreSeg: 'investigations' }, null],
    ['explore', {}, null],
    // SHARED-F4: on Roster the switcher's "All artists (Roster)" row is the
    // one current row, so no tree row is (two at once before).
    ['roster', {}, null],
    ['connections', {}, 'connections'],
    ['settings', {}, 'settings'],
  ];
  for (const [route, navSections, want] of cases) {
    assert.equal(sidebarCurrentId(route, navSections), want, `${route} ${JSON.stringify(navSections)}`);
    const aside = sidebarOf(renderShell(shellArgs({ route, navSections, profileModeId: 'manager' })));
    const current = [...aside.matchAll(/data-nav-id="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]);
    assert.deepEqual(current, want === null ? [] : [want], `${route}: ${want === null ? 'no' : 'one'} current row`);
    const focusable = [...aside.matchAll(/<button class="tab[^"]*"[^>]*tabindex="0"/g)];
    assert.equal(focusable.length, 1, `${route}: one Tab stop (roving tabindex)`);
  }
  // 1.9 R5: the first-run Welcome (route 'onboarding') lights its home row, Today.
  assert.equal(sidebarCurrentId('onboarding', {}), 'today', 'the Welcome landing marks Today');
});

test('U16 title bar: the page title names the row, escaped', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(shellArgs({ route: 'music', navSections: { musicSection: 'catalog' } }));
  assert.match(html, /<span class="tb-title-leaf">Releases<\/span>/);
  assert.match(renderShell(shellArgs({ route: 'explore', navSections: { exploreSeg: 'audience' } })), /<span class="tb-title-leaf">Audience<\/span>/);
  assert.doesNotMatch(html, /id="island"|class="cx cx-c"/, 'the centre island is retired');
  assert.match(html, /Elias &lt;Thorne&gt;/, 'the workspace name is escaped in the sidebar switcher');
});

// ── palette mirrors the sidebar ──────────────────────────────────────────────
test('U16 palette: "Go to" rows mirror the sidebar row for row, and seed like the sidebar', async () => {
  const { sidebarDestinations } = await import(url('layout/shell.js'));
  const { buildRouteEntries } = await import(url('core/nav-index.js'));
  const entries = buildRouteEntries(undefined, { profileModeId: 'manager' });
  const dests = sidebarDestinations({ profileModeId: 'manager' });
  assert.equal(entries.length, dests.length);
  // 2026-09-27 optimize-16 sidebar (second pass): Roster and Ask are gone
  // from the mirror (they have their own cmd-roster-open / cmd-ask-open
  // commands instead — see the reachability tests above), and now Pitching
  // and its Playlists child are gone from the mirror too (cmd-pitching-open
  // instead); Music relabels to Releases.
  assert.deepEqual(entries.map((e) => e.label), [
    'Go to Today', 'Go to Audience', 'Go to Releases', 'Go to Content', 'Go to Reports', 'Go to Calendar',
    'Go to Files', 'Go to Connections', 'Go to Status', 'Go to Settings',
  ]);
  const byLabel = Object.fromEntries(entries.map((e) => [e.label, e]));
  assert.equal(byLabel['Go to Audience'].seg, 'audience');
  assert.equal(byLabel['Go to Audience'].id, 'route-explore-audience', 'never "route-audience" (a retired route id)');
  assert.equal(byLabel['Go to Releases'].section, undefined, 'a parent row is a plain visit');
  assert.ok(!('Go to Ask' in byLabel), 'Ask is not in the sidebar mirror');
  assert.ok(!('Go to Roster' in byLabel), 'Roster is not in the sidebar mirror');
  assert.ok(!('Go to Pitching' in byLabel), 'Pitching is not in the sidebar mirror');
  assert.ok(!('Go to Pitching › Playlists' in byLabel), 'Playlists is not in the sidebar mirror');
});

// 2026-09-27 optimize-16 cmdk: screens are no longer palette rows (the sidebar
// is the map), so a "Pitching"/"Reports" row no longer exists. What survives
// is the seeding discipline: a Thing that lands on Music › Pitching (a curator)
// seeds Music's section through the real navigateTo, exactly as the sidebar does.
test('U16 palette (2026-09-27 optimize-16 cmdk): a curator Thing seeds Music › Pitching through navigateTo', async () => {
  await import(url('components/command-palette.js'));
  const { getRegisteredAction } = await import(url('core/events.js'));
  const { paletteResults } = await import(url('components/command-palette.js'));
  const exec = getRegisteredAction('palette-execute');
  let reruns = 0;
  const ctx = {
    route: 'today', notice: null, drillStack: [], activity: { open: false, data: null, loading: false },
    activeArtistId: 'a1', workspace: { artists: [{ id: 'a1', name: 'Elias Thorne' }] },
    pitchRoi: { curators: [{ name: 'Chill Horizons', accepted: 3, pitches: 7 }] },
    palette: { open: true, query: 'chill horizons', activeIndex: 0 }, shortcutSheetOpen: false, comparePins: [],
    _render: () => {}, _rerenderWithLoad: async () => { reruns += 1; },
  };
  const i = paletteResults(ctx).findIndex((r) => r.kind === 'curator' && r.label === 'Chill Horizons');
  assert.ok(i >= 0);
  await exec({ dataset: { index: String(i) } }, ctx, 'click');
  assert.equal(ctx.route, 'music');
  assert.equal(ctx.musicSection, 'pitching');
  assert.equal(ctx.musicSectionSeed, true);
  assert.equal(reruns, 1);
  // No "Go to" rows: typing a screen name lists no route entry for it.
  const nav = { ...ctx, palette: { open: true, query: 'reports', activeIndex: 0 } };
  assert.ok(!paletteResults(nav).some((r) => r.label === 'Go to Reports'));
});

// ── collapse ─────────────────────────────────────────────────────────────────
test('U16 collapse: the toggle reflects the persisted preference and app.js flips profile.ui.navCollapsed', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const open = renderShell(shellArgs());
  // 2026-09-25 optimize-16 w1d: the owner override keeps the ICON RAIL (not
  // §2.2's full hide), so the toggle says what it does to the labels; ⌃⌘S is
  // the §5.1 keyboard-map shortcut (⌘\ still works).
  assert.match(open, /id="sbtoggle"[^>]*data-action="sidebar-toggle"[\s\S]*?aria-expanded="true"[\s\S]*?aria-label="Collapse sidebar to icons \(⌃⌘S\)"/);
  const shut = renderShell(shellArgs({ sidebarCollapsed: true }));
  assert.match(shut, /aria-expanded="false"[\s\S]*?aria-label="Show sidebar labels \(⌃⌘S\)"/);
  const app = read('app.js');
  assert.match(app, /if \(action === 'sidebar-toggle'\) \{[\s\S]*?navCollapsed: !ui\.navCollapsed[\s\S]*?applyProfile\(state\.profile\);[\s\S]*?render\(\);/,
    'the one persisted preference (profile.ui.navCollapsed → html[data-rail]) — nothing new stored');
  assert.match(app, /sidebarCollapsed: !!\(state\.profile && state\.profile\.ui && state\.profile\.ui\.navCollapsed\)/);
  assert.match(read('profile.js'), /root\.dataset\.rail = canonical\.ui\.navCollapsed \? 'collapsed' : 'expanded';/,
    'applyProfile paints the rail attribute before the first frame');
});

test('U16 collapse CSS: preference OR narrow window → the rail; motion is the plate clip; pills return when collapsed', () => {
  const css = read('styles/03-sidebar.css');
  // 2026-09-27 optimize-16 rail-revert: only --sb-w moves on both triggers —
  // ONE continuous full-height rail, never a cut-short frame top.
  assert.match(css, /html\[data-rail="collapsed"\] \{\s*--sb-w: var\(--sb-w-rail\);\s*\}/);
  assert.match(css, /@media \(max-width: 1099px\) \{\s*:root \{\s*--sb-w: var\(--sb-w-rail\);\s*\}/);
  // 2026-09-25 optimize-16 w1d (§2.2): the sidebar is edge to edge with radius
  // 0 (the window corner clips it), so the travel clip has no rounding.
  assert.match(css, /clip-path: inset\(0 calc\(var\(--sb-w-open\) - var\(--sb-w\)\) 0 0\);/);
  assert.match(css, /transition: clip-path var\(--dur-slow\) var\(--ease-standard\);/, 'clip, not width, animates');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /transition:[^;]*\bwidth\b/, 'no width transition');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*#sidebar \.sb-plate,/);
  assert.match(css, /@container sb \(max-width: 100px\)/, 'one collapsed-rail block for both triggers');
  // 2026-09-27 optimize-16 nav: the in-page second-level pills (Music's
  // .mus-subnav, Explore's .xseg-wrap) are RETIRED from their own render
  // functions, not merely hidden by this rule any more — there is nothing
  // left for it to hide.
  assert.doesNotMatch(css, /\.mus-subnav/, 'no leftover .mus-subnav hide rule');
  assert.doesNotMatch(css, /\.xseg-wrap/, 'no leftover .xseg-wrap hide rule');
  // The rail's labels stay in the accessibility tree (opacity, never display:none).
  const rail = css.slice(css.indexOf('@container sb'));
  assert.doesNotMatch(rail, /\.sb-label[^{]*\{[^}]*display:\s*none/);
});

// ── keyboard ─────────────────────────────────────────────────────────────────
test('U16 keyboard: ⌘1…⌘6 click rows by nav id (palette-open excluded); ⌘\\ clicks the toggle', () => {
  const app = read('app.js');
  const i = app.indexOf("/^[1-6]$/.test(event.key)");
  assert.ok(i > 0);
  const branch = app.slice(i - 200, i + 600);
  assert.match(branch, /!\(state\.palette && state\.palette\.open\)/);
  assert.match(branch, /SIDEBAR_SHORTCUTS\[Number\(event\.key\) - 1\]/);
  // 2026-09-25 optimize-16 w1d: ⌃⌘S (§5.1 keyboard map) joins ⌘\ on the same toggle click.
  // release-18 (shell unit): the click lives in _toggleSidebarFromShortcut(),
  // shared with View › Toggle Sidebar — still one path, the toggle's own click.
  assert.match(app, /const _ctrlCmdS = event\.ctrlKey && event\.metaKey[\s\S]{0,200}event\.key === '\\\\' && \(event\.metaKey \|\| event\.ctrlKey\)[\s\S]{0,300}_toggleSidebarFromShortcut\(\)/);
  assert.match(app, /function _toggleSidebarFromShortcut\(\) \{[\s\S]{0,300}document\.getElementById\('sbtoggle'\)[\s\S]{0,200}toggle\.click\(\);/);
  assert.ok(i < app.indexOf("if (state.palette && state.palette.open) {\n      if (event.key === 'Escape')"),
    'checked before the palette-open floor, which keeps its own ⌘1–4 scope keys');
});

test('U16 keyboard: ↑/↓/Home/End walk the visible rows without wrapping', async () => {
  const { sidebarKeyTarget } = await import(url('layout/chrome-actions.js'));
  const rows = [1, 2, 3, 4];
  assert.equal(sidebarKeyTarget(rows, 1, 'ArrowDown'), 2);
  assert.equal(sidebarKeyTarget(rows, 1, 'ArrowUp'), 0);
  assert.equal(sidebarKeyTarget(rows, 3, 'ArrowDown'), 3, 'no wrap at the end');
  assert.equal(sidebarKeyTarget(rows, 0, 'ArrowUp'), 0, 'no wrap at the start');
  assert.equal(sidebarKeyTarget(rows, 2, 'Home'), 0);
  assert.equal(sidebarKeyTarget(rows, 0, 'End'), 3);
  assert.equal(sidebarKeyTarget([], 0, 'ArrowDown'), -1);
  assert.equal(sidebarKeyTarget(rows, -1, 'ArrowDown'), -1, 'focus not on a row → not handled');
});

test('U16 liquid: #tabs is re-registered on the y axis with its own row identity', () => {
  const shell = read('layout/shell.js');
  assert.match(shell, /registerTablist\(\{ id: 'chrome-tabs', selector: '#tabs', axis: 'y', keyAttr: 'data-nav-id' \}\);/);
  const css = read('styles/03-sidebar.css');
  assert.match(css, /#sidebar #tabs \.tab-liquid \{[^}]*transform-origin: 0 0;/);
});
