'use strict';

// 1.7 U0 · renderer shell (.sa-work/UI-17-BUILD-PLAN.md §2 U0, owner override
// 2026-10-01). Pins:
//   · Calendar is the sixth sidebar row (route 'event-calendar', ⌘6);
//   · Files heads the footer and is NOT writer-only (readers keep their files);
//   · the old 'calendar' alias still lands on Content › Library › Calendar;
//   · on the events Calendar the switcher shows the org state ("All artists");
//   · both stub screens render, escaped, with their state keys declared;
//   · Settings › Calendars is a canonical section with a registered page;
//   · OWNER_DATA_WRITE_ACTIONS gains ONLY the history-import actions;
//   · the six 1.7 CSS partials exist and name their owner unit;
//   · every Instagram logo carries its own gradient id (plan D27).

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
    notice: null, activity: null, org: { name: 'Green Door Artists' }, ...extra,
  };
}
const sidebarOf = (html) => html.slice(html.indexOf('<aside id="sidebar"'), html.indexOf('</aside>') + 8);

test('v17 shell: Calendar is the sixth row, ⌘6; Files heads the footer for every role', async () => {
  const { SIDEBAR_TREE, SIDEBAR_FOOTER, SIDEBAR_SHORTCUTS, sidebarDestinations } = await import(url('layout/shell.js'));
  const cal = SIDEBAR_TREE[5];
  assert.deepEqual(
    { id: cal.id, label: cal.label, iconName: cal.iconName, route: cal.route },
    { id: 'event-calendar', label: 'Calendar', iconName: 'calendar', route: 'event-calendar' },
  );
  assert.equal(SIDEBAR_SHORTCUTS[5], 'event-calendar');
  const files = SIDEBAR_FOOTER[0];
  assert.deepEqual({ id: files.id, label: files.label, iconName: files.iconName, route: files.route },
    { id: 'files', label: 'Files', iconName: 'file', route: 'files' });
  assert.ok(!files.writerOnly, 'owner override: Files is not writer-only');
  for (const role of ['writer', 'reader']) {
    const routes = sidebarDestinations({ collectRole: role }).map((d) => d.route);
    assert.ok(routes.includes('files'), `${role} keeps Files`);
    assert.ok(routes.includes('event-calendar'), `${role} keeps Calendar`);
  }
  assert.ok(read('app.js').includes('/^[1-6]$/.test(event.key)'), 'the digit guard covers ⌘6');
});

test('v17 shell: the reader sidebar renders Files (and no Connections); the current row is marked', async () => {
  const { renderShell, sidebarCurrentId } = await import(url('layout/shell.js'));
  assert.equal(sidebarCurrentId('event-calendar', {}), 'event-calendar');
  assert.equal(sidebarCurrentId('files', {}), 'files');
  const reader = sidebarOf(renderShell(shellArgs({ route: 'files', collectRole: 'reader' })));
  assert.match(reader, /data-nav-id="files"[^>]*aria-current="page"/);
  assert.doesNotMatch(reader, /data-nav-id="connections"/);
  const full = renderShell(shellArgs({ route: 'event-calendar' }));
  assert.match(sidebarOf(full), /data-route="event-calendar"[^>]*data-nav-id="event-calendar"[^>]*aria-current="page"/);
  assert.match(full, /<span class="tb-title-leaf">Calendar<\/span>/);
  assert.match(renderShell(shellArgs({ route: 'files' })), /<span class="tb-title-leaf">Files<\/span>/);
});

test('v17 shell: the old calendar alias still lands on Content › Library; event-calendar is its own route', async () => {
  const { resolveRoute, REHOMED_ROUTES } = await import(url('router/index.js'));
  assert.equal(REHOMED_ROUTES.calendar, 'content');
  assert.deepEqual(resolveRoute('calendar'), { route: 'content', section: 'library', rejected: false });
  assert.deepEqual(resolveRoute('event-calendar'), { route: 'event-calendar', section: null, rejected: false });
  assert.deepEqual(resolveRoute('files'), { route: 'files', section: null, rejected: false });
});

test('v17 shell: on the events Calendar the switcher shows the org state, escaped', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const cal = renderShell(shellArgs({ route: 'event-calendar' }));
  assert.match(cal, /class="wspill wspill--org"/);
  assert.match(cal, /<span class="wsname">All artists<\/span>/);
  assert.match(cal, /<span class="wsav" aria-hidden="true">G<\/span>/, 'the org initial');
  const today = renderShell(shellArgs({ route: 'today' }));
  assert.doesNotMatch(today, /wspill--org/);
  assert.match(today, /<span class="wsname">Elias &lt;Thorne&gt;<\/span>/);
});

test('v17 shell (critic U0-C1-M1): on Calendar the switcher menu agrees with its "All artists" trigger', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const two = { artists: [
    { id: 'a1', name: 'Elias Thorne', postCount: 3 }, { id: 'a2', name: 'Delia Marsh', postCount: 2 },
  ], user: { name: 'You' } };
  const cal = renderShell(shellArgs({ route: 'event-calendar', workspace: two }));
  const menu = cal.slice(cal.indexOf('id="wsmenu"'));
  // No artist row is checked; the org row is, and picking it only closes the menu.
  assert.doesNotMatch(menu, /data-action="select-artist"[^>]*aria-checked="true"/);
  assert.match(menu, /role="menuitemradio" data-action="chrome-wsmenu" aria-checked="true">[\s\S]*?<strong>All artists<\/strong>/);
  // Roster keeps a door, but it is no longer the "All artists" row.
  assert.match(menu, /data-route="roster" aria-label="Open Roster"/);
  // Elsewhere the active artist is the checked row and "All artists" is the Roster door.
  const today = renderShell(shellArgs({ route: 'today', workspace: two }));
  const tmenu = today.slice(today.indexOf('id="wsmenu"'));
  assert.match(tmenu, /data-artist-id="a1"\s*aria-checked="true"/);
  assert.match(tmenu, /aria-label="All artists \(Roster\)"/);
  assert.doesNotMatch(tmenu, /wsmenu-orgrow/);
  // An artist pick on Calendar leaves for that artist's Today (also a re-pick).
  const app = read('app.js');
  assert.match(app, /const leavingOrgPage = state\.route === 'event-calendar';/);
  assert.match(app, /if \(leavingOrgPage && nextId === state\.activeArtistId\) \{\s*await navigateTo\(state, 'today', \{ rerenderWithLoad \}\);\s*return;/);
  assert.match(app, /const nextRoute = leavingOrgPage \? 'today' : currentRoute;/);
  // The per-artist "Up next"/"Pinned" zone is omitted on the cross-artist page (U0-C1-L2).
  assert.match(read('layout/shell.js'), /route === 'event-calendar' \? '' : renderSidebarMiddle\(/);
});

test('v17 shell (critic U0-C1-L5): the org monogram skips bidi controls and keeps a whole code point', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const rlo = renderShell(shellArgs({ route: 'event-calendar', org: { name: '\u202eAcme' } }));
  assert.match(rlo, /<span class="wsav" aria-hidden="true">A<\/span>/);
  const emoji = renderShell(shellArgs({ route: 'event-calendar', org: { name: '\u{1F3B5} Band' } }));
  assert.match(emoji, /<span class="wsav" aria-hidden="true">\u{1F3B5}<\/span>/u);
});

test('v17 shell: both screens register, render their page, and seed U0\'s state keys', async () => {
  // U5 and U8 replace U0's stubs with the real pages; U0's contract is only
  // that the routes register, render a page for an empty state, and seed the
  // keys U0 promised (screens may seed more).
  const { getScreen, getScreenMeta } = await import(url('core/screens.js'));
  await import(url('screens/event-calendar/index.js'));
  await import(url('screens/files/index.js'));
  const cal = getScreen('event-calendar');
  const files = getScreen('files');
  assert.ok(cal && typeof cal.render === 'function');
  assert.ok(files && typeof files.render === 'function');
  const seed = (id) => ({ ...getScreenMeta(id).stateInit });
  const calHtml = cal.render(seed('event-calendar'), {});
  const filesHtml = files.render(seed('files'), {});
  assert.match(calHtml, /data-screen="event-calendar"/);
  assert.match(calHtml, /<h1 class="[^"]*">[^<]+<\/h1>/);
  assert.match(filesHtml, /<h1 class="[^"]*">[^<]+<\/h1>/);
  for (const k of ['calCursor', 'calLayers', 'calView']) assert.ok(k in getScreenMeta('event-calendar').stateInit, k);
  for (const k of ['filesQuery', 'filesScope', 'filesView']) assert.ok(k in getScreenMeta('files').stateInit, k);
  const barrel = read('screens/index.js');
  assert.match(barrel, /import '\.\/event-calendar\/index\.js';/);
  assert.match(barrel, /import '\.\/files\/index\.js';/);
  const app = read('app.js');
  assert.match(app, /state\.dropSheet === undefined\) state\.dropSheet = null/);
  assert.match(app, /state\.digestSheet === undefined\) state\.digestSheet = null/);
});

test('v17 shell: the two overlays render nothing while closed', async () => {
  // U9 and U11b fill these in; U0's contract is the module shape and that a
  // closed sheet (state.dropSheet / digestSheet null) mounts nothing.
  const drop = await import(url('overlays/drop/index.js'));
  const digest = await import(url('overlays/friday-digest/index.js'));
  assert.equal(typeof drop.renderDropSheet, 'function');
  assert.equal(typeof digest.renderFridayDigest, 'function');
  assert.equal(drop.renderDropSheet({ dropSheet: null }), '');
  assert.equal(digest.renderFridayDigest({ digestSheet: null }), '');
  assert.equal(typeof drop.actions, 'object');
  assert.equal(typeof digest.actions, 'object');
});

test('v17 shell: Settings › Calendars is a canonical section with its own page', async () => {
  const rail = await import(url('screens/settings/rail.js'));
  assert.ok(rail.SETTINGS_SECTION_IDS.includes('calendars'));
  assert.equal(rail.SETTINGS_SECTION_LABELS.calendars, 'Calendars');
  assert.ok(rail.isCanonicalSettingsSection('calendars'));
  assert.match(read('screens/settings/index.js'), /import '\.\/pages\/calendars\.js';/);
  assert.match(read('screens/settings/pages/calendars.js'), /registerSettingsSection\('calendars'/);
});

test('v17 shell: OWNER_DATA_WRITE_ACTIONS gains only the history-import actions (owner override)', async () => {
  const C = await import(url('state/collect-role.js'));
  for (const a of ['import-history-open', 'import-history-commit', 'import-history-undo']) {
    assert.ok(C.OWNER_DATA_WRITE_ACTIONS.includes(a), a);
    assert.equal(C.isRefusedForReader('reader', { dataset: { action: a } }), true, a);
  }
  const fileish = C.OWNER_DATA_WRITE_ACTIONS.filter((a) => /^(files?|drop)-/.test(a));
  assert.deepEqual(fileish, [], 'files, file and drop actions stay allowed on readers');
  for (const a of ['files-add', 'file-delete', 'drop-add', 'drop-add-anyway']) {
    assert.equal(C.isRefusedForReader('reader', { dataset: { action: a } }), false, a);
  }
  const css = read('styles/20-freshness-strip.css');
  for (const a of ['import-history-open', 'import-history-commit', 'import-history-undo']) {
    assert.ok(css.includes(`html[data-owner-data="read"] [data-action="${a}"]`), a);
  }
});

test('v17 shell: the six 1.7 CSS partials exist and name their owner unit', () => {
  const owners = {
    '23-calendar.css': 'U5', '23-event-sheet.css': 'U6', '23-files.css': 'U8',
    '23-drop.css': 'U9', '23-import.css': 'U10', '23-digest.css': 'U11b',
  };
  for (const [file, unit] of Object.entries(owners)) {
    const head = read(`styles/${file}`).split('\n')[0];
    assert.match(head, new RegExp(`owned by ${unit} `), file);
  }
});

test('v17 shell (D27): no Instagram logo puts a gradient id in the document; output stays deterministic', async () => {
  const { platformBrandGlyph } = await import(url('components/platform.js'));
  const a = platformBrandGlyph('instagram', 16);
  const b = platformBrandGlyph('instagram', 16);
  assert.equal(a, b, 'same input, same HTML');
  assert.doesNotMatch(a, /\sid="/, 'no document-scoped id in the inline SVG');
  assert.doesNotMatch(a, /ig-grad/);
  const href = (a.match(/<image href="(data:image\/svg\+xml,[^"]+)"/) || [])[1];
  assert.ok(href, 'the gradient tile is a self-contained data-URI image');
  const inner = decodeURIComponent(href.slice('data:image/svg+xml,'.length));
  assert.match(inner, /<linearGradient id='g'/);
  assert.match(inner, /fill='url\(#g\)'/);
  assert.doesNotMatch(href, /["<>]/, 'attribute-safe');
});

// Critic U0-C2-M1: on a writer Mac with captures pending (the normal state)
// the "N captures to do" row takes Connections' slot; it must not jump ahead
// of Files. The approved order is Files · Connections · Status · Settings.
test('v17 shell: footer order is Files · Connections · Status · Settings with captures pending', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const footOf = (html) => {
    const i = html.indexOf('<nav class="sb-foot"');
    return html.slice(i, html.indexOf('</nav>', i));
  };
  const ids = (html) => [...footOf(html).matchAll(/data-nav-id="([^"]+)"/g)].map((m) => m[1]);
  for (const route of ['today', 'event-calendar', 'files', 'connections']) {
    const pending = renderShell(shellArgs({ route, connectionsCount: 7 }));
    assert.deepEqual(ids(pending), ['files', 'connections', 'status', 'settings'], `${route}: pending`);
    assert.match(footOf(pending), /class="tab sb-capturebadge"[^>]*data-route="connections"/);
    assert.match(footOf(pending), /7 captures to do ›/);
    const idle = renderShell(shellArgs({ route, connectionsCount: 0 }));
    assert.deepEqual(ids(idle), ['files', 'connections', 'status', 'settings'], `${route}: idle`);
    assert.doesNotMatch(footOf(idle), /sb-capturebadge/);
  }
  const reader = renderShell(shellArgs({ collectRole: 'reader', connectionsCount: 7 }));
  assert.deepEqual(ids(reader), ['files', 'status', 'settings'], 'reader: no Connections, no badge');
});

test('v17 shell: the Calendar page never repeats the switcher\'s "All artists" as its kicker', async () => {
  // Critic U0-C2-L1: the switcher already reads "All artists" on this route.
  const { getScreen, getScreenMeta } = await import(url('core/screens.js'));
  await import(url('screens/event-calendar/index.js'));
  const html = getScreen('event-calendar').render({ ...getScreenMeta('event-calendar').stateInit }, {});
  const head = html.slice(0, html.indexOf('</header>'));
  assert.doesNotMatch(head, /All artists/);
});
