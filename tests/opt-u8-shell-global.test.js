'use strict';

// optimize-16 · Unit U8 (SHELL & GLOBAL), 2026-09-24. Regression pins for:
//   item 5  — a YouTube Music channel URL is never a visible label
//   item 6  — the org identity heads the account menu + artist switcher
//   item 7  — ⌘1–⌘5 switch the five primary tabs (source pin + sheet row)
//   item 66 — the Journal's two doors are withheld behind one flag
//   item 68 — palette: primary tabs lead; satellites are labelled and inside
//             the dialog chrome
//   item 69 — Activity: the counts' window and the list's window are labelled
//   item 1  — the top scrim plateau is ≤ 60%
//   item 3  — dark-mode secondary buttons take the translucent glass pill

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const YTM = 'music.youtube.com/channel/UC0UonqKOEZ_ctegvDces44J?si=R4Zo4aPbm2iA9q4a';

// ── item 5 ─────────────────────────────────────────────────────────────────
test('item 5: cleanUrl names a YouTube Music channel instead of printing its URL', async () => {
  const { cleanUrl, accountSourceUrl } = await import(url('lib.js'));
  assert.equal(cleanUrl(YTM), 'YouTube Music channel');
  assert.equal(cleanUrl('https://' + YTM), 'YouTube Music channel');
  assert.equal(cleanUrl('https://www.youtube.com/@eliasthornemusic'), '@eliasthornemusic');
  assert.equal(cleanUrl('https://youtube.com/channel/UCabc'), 'YouTube channel');
  // Unknown hosts: no noun can honestly be invented — the cleaned URL remains.
  assert.equal(cleanUrl('example.org/artist/x?ref=1'), 'example.org/artist/x');
  // Not URL-like → '' (handed to cleanHandle / cleanDisplayName instead).
  assert.equal(cleanUrl('eliasthornemusic'), '');
  // The URL itself is still available for a tooltip, tracking query stripped.
  assert.equal(accountSourceUrl(YTM), 'music.youtube.com/channel/UC0UonqKOEZ_ctegvDces44J');
});

test('item 5: accountDisplayLabel prefers a known name, keeps the URL in title only', async () => {
  const { accountDisplayLabel } = await import(url('lib.js'));
  const named = accountDisplayLabel(YTM, { platform: 'youtubemusic', name: 'Elias Thorne' });
  assert.deepEqual(named, { text: 'Elias Thorne', title: 'music.youtube.com/channel/UC0UonqKOEZ_ctegvDces44J' });
  const unnamed = accountDisplayLabel(YTM, { platform: 'youtubemusic' });
  assert.equal(unnamed.text, 'YouTube Music channel');
  assert.doesNotMatch(unnamed.text, /music\.youtube\.com/);
  assert.deepEqual(accountDisplayLabel('@nightmoves', { platform: 'instagram' }), { text: '@nightmoves', title: '' });
  assert.equal(accountDisplayLabel('', { platform: 'spotify' }).text, 'Spotify');
});

test('item 5: an Activity row for a YTM run shows the artist, the URL only in title=', async () => {
  const { renderActivityPanel } = await import(url('layout/activity-panel.js'));
  const html = renderActivityPanel({
    runs: [{
      id: 1, accountId: 'a', accountName: 'Elias <Thorne>', platform: 'youtubemusic', platformLabel: 'YouTube Music',
      platformUsername: YTM, runType: 'scrape', status: 'success',
      startedAt: '2026-09-22T10:00:00.000Z', finishedAt: '2026-09-22T10:01:00.000Z', durationMs: 60000,
    }],
    inFlight: [], failedLast24h: 0, successLast24h: 0, generatedAt: '2026-09-24T10:00:00.000Z',
  });
  const title = html.match(/<div class="activity-row-title">([\s\S]*?)<\/div>/)[1];
  assert.match(title, /Elias &lt;Thorne&gt;/, 'the artist name is escaped');
  assert.match(title, /title="music\.youtube\.com\/channel\/UC0UonqKOEZ_ctegvDces44J"/);
  assert.doesNotMatch(title.replace(/title="[^"]*"/, ''), /music\.youtube\.com/, 'no URL in the visible text');
});

// ── item 69 ────────────────────────────────────────────────────────────────
test('item 69: the Activity counts say "Last 24h", the list says it is any age', async () => {
  const { renderActivityPanel } = await import(url('layout/activity-panel.js'));
  const html = renderActivityPanel({
    runs: [{ id: 2, platform: 'instagram', platformUsername: 'nightmoves', status: 'success', runType: 'scrape',
      finishedAt: '2026-09-20T10:00:00.000Z' }],
    inFlight: [], failedLast24h: 0, successLast24h: 5, generatedAt: '2026-09-24T10:00:00.000Z',
  });
  assert.match(html, /<span class="activity-meta-window">Last 24h:<\/span>\s*<span>5 ok<\/span>/);
  assert.doesNotMatch(html, /<span>last 24h<\/span>/, 'the trailing, ambiguous window label is gone');
  assert.match(html, /Recent runs · any age/);
});

// ── item 6 ─────────────────────────────────────────────────────────────────
function shellArgs(extra = {}) {
  return {
    workspace: { artists: [{ id: 'a1', name: 'Elias Thorne', postCount: 1, totalReach: 1 }], activeArtistId: 'a1',
      user: { name: 'You' }, name: null },
    route: 'today', activeArtistId: 'a1', bodyHtml: '<p>b</p>', themeMode: 'dark', theme: {},
    notice: null, activity: null, accountMenuOpen: true, ...extra,
  };
}

test('item 6: the account menu is headed by the org row, never a literal "Workspace"', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const withOrg = renderShell(shellArgs({ org: { id: 'o', name: 'Blue<Key>Artists' } }));
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §5.1 "Avatar menu": identity =
  // name, role · org; §2.8: the switcher's org header in sentence case, never
  // tracked caps): the org rides the identity block's role line.
  assert.match(withOrg, /<div class="menuid-role">Admin · Blue&lt;Key&gt;Artists<\/div>/);
  assert.match(withOrg, /<p class="menucap wsmenu-org">Blue&lt;Key&gt;Artists<\/p>/, 'the artist switcher is headed by the tenant too');
  const none = renderShell(shellArgs());
  assert.match(none, /<div class="menuid-role">Admin<\/div>/, 'no org and no workspace name → the org is omitted');
  assert.doesNotMatch(none, /wsmenu-org/);
  assert.doesNotMatch(none, />Workspace</);
});

test('item 6: app.js loads the org identity at boot and hands it to the shell; roster reads it', () => {
  const app = read('app.js');
  assert.match(app, /import \{ loadOrganizationVM \} from '\.\/adapters\/organization-adapter\.js';/);
  assert.match(app, /state\.org = org;/);
  assert.match(app, /org: state\.organization \|\| state\.org \|\| null,/);
  assert.match(read('state/index.js'), /\n  org: null,\n/);
  assert.match(read('screens/roster/index.js'), /ctx\.org = state\.organization \|\| state\.org \|\| null;/);
});

// ── item 7 ─────────────────────────────────────────────────────────────────
// 2026-09-24 optimize-16 U16: ⌘1–⌘5 became ⌘1–⌘7 and follow the SIDEBAR's
// own order (SIDEBAR_SHORTCUTS), clicking the row by its data-nav-id — the row
// may dispatch a route OR the screen's in-page switch, so the route attribute
// is no longer the key. 2026-09-27 optimize-16 sidebar (second pass): the
// tree shrinks back to five rows, so the shortcuts run ⌘1–⌘5.
// 1.7 U0: Calendar is the sixth row, so ⌘1–⌘6.
test('item 7: ⌘1–⌘6 click the sidebar rows, and never while the palette is open', () => {
  const app = read('app.js');
  const i = app.indexOf("/^[1-6]$/.test(event.key)");
  assert.ok(i > 0, 'the digit branch exists');
  const branch = app.slice(i - 200, i + 900);
  assert.match(branch, /!\(state\.palette && state\.palette\.open\)/);
  assert.match(branch, /SIDEBAR_SHORTCUTS\[Number\(event\.key\) - 1\]/);
  assert.match(branch, /#sidebar button\.tab\[data-nav-id="\$\{navId\}"\]/);
  assert.match(branch, /tabBtn\.click\(\)/);
  assert.ok(i < app.indexOf("if (event.key === '?' && !event.metaKey"), 'checked before the palette-open floor');
});

test('item 7: the cheat-sheet lists the tab shortcut', async () => {
  const { shortcutSheetHtml } = await import(url('components/command-palette.js'));
  // 2026-09-27 optimize-16 sidebar (second pass): the sheet names the new
  // five-row sidebar order — Roster, Ask and now Pitching are gone from it
  // (their own ⌘K doors are unchanged).
  assert.match(shortcutSheetHtml({ shortcutSheetOpen: true }), /go to: Today, Audience, Releases, Content, Reports/);
});

// ── item 66 ────────────────────────────────────────────────────────────────
test('item 66: one flag gates both Journal doors; the code stays', async () => {
  // 2026-09-24 optimize-16 U10: the Journal store landed (migration 056), so
  // the one flag is flipped ON and both doors are open again.
  const { JOURNAL_ENABLED } = await import(url('screens/journal/flag.js'));
  assert.equal(JOURNAL_ENABLED, true);
  const { renderShell } = await import(url('layout/shell.js'));
  assert.match(renderShell(shellArgs({ accountMenuOpen: false })), /tb-journal-btn/);
  const { buildNavIndex, COMMAND_ENTRIES } = await import(url('core/nav-index.js'));
  assert.ok(COMMAND_ENTRIES.some((e) => e.id === 'cmd-journal-open'), 'the entry is still declared');
  assert.ok(buildNavIndex({}).some((e) => e.id === 'cmd-journal-open'), 'and indexed again');
});

// ── item 68 ────────────────────────────────────────────────────────────────
test('item 68: primary sidebar rows lead the palette; Roster keeps its own ⌘K command door', async () => {
  const { buildRouteEntries, buildNavIndex } = await import(url('core/nav-index.js'));
  // 2026-09-27 optimize-16 nav: the "Go to" rows mirror the sidebar row for
  // row — Today · Audience · Releases · Content · Reports · Pitching, in
  // order. Roster has no sidebar-mirrored entry any more (cmd-roster-open).
  const mgrEntries = buildRouteEntries(undefined, { profileModeId: 'manager' });
  const mgr = mgrEntries.map((e) => e.route);
  const firstOf = (r) => mgr.indexOf(r);
  const order = ['today', 'explore', 'music', 'content', 'connections'].map(firstOf);
  assert.ok(order.every((v, k) => v >= 0 && (k === 0 || v > order[k - 1])), 'the routes lead in sidebar order');
  assert.ok(!mgr.includes('roster'), 'Roster has no sidebar-mirrored route entry');
  const idx = buildNavIndex({ profileModeId: 'artist' });
  assert.ok(idx.some((e) => e.id === 'cmd-roster-open'), 'Roster is offered via its command entry, not mode-gated');
  const reader = buildRouteEntries(undefined, { collectRole: 'reader' }).map((e) => e.route);
  assert.ok(!reader.includes('connections'), 'gated exactly like the nav (writer only)');
});

// 2026-09-27 optimize-16 cmdk: the scope satellites are REMOVED (⌘K is one
// Spotlight-style list; PALETTE_SCOPES is empty). The item-68 guarantee that
// survives: nothing inside the pill is nested glass, and no satellite returns.
test('item 68 (2026-09-27 optimize-16 cmdk): no scope satellites, and no nested glass inside the pill', async () => {
  const { commandPaletteHtml, PALETTE_SCOPES } = await import(url('components/command-palette.js'));
  assert.deepEqual(PALETTE_SCOPES, []);
  const html = commandPaletteHtml({ palette: { open: true, query: '' }, profile: { modeId: 'artist' } });
  assert.ok(!html.includes('pal-satellites') && !html.includes('class="pal-sat'));
  const at = html.indexOf('class="pal-dialog');
  const inner = html.slice(html.indexOf('>', at) + 1);
  assert.doesNotMatch(inner, /data-glass|class="[^"]*\blg\b/, 'no nested glass inside the pill');
});

test('item 1: the top scrim plateau is at most 60%', () => {
  const css = read('styles/02-shell-topbar.css');
  const block = css.slice(css.indexOf('#scrimtop {'), css.indexOf('@media print { #scrimtop'));
  const pcts = [...block.matchAll(/var\(--scrim-c\) (\d+)%/g)].map((m) => Number(m[1]));
  assert.ok(pcts.length >= 6);
  assert.ok(Math.max(...pcts) <= 60, `plateau ${Math.max(...pcts)}% > 60%`);
});

test('item 3: dark-mode secondary buttons are a translucent pill, not the solid --surface slab', () => {
  const css = read('styles/00-base.css');
  assert.match(css, /html\[data-mode="dark"\] \.btn:not\(\.primary\):not\(\.ghost\):not\(\.active\) \{\s*background: color-mix\(in oklab, var\(--text\) 10%, transparent\);/);
});
