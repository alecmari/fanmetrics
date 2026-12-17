'use strict';

// optimize-16 · wave 1d · unit u11-shell — THE 1.1a SPINE (2026-09-25).
// DESIGN-1.6 §8 1.1a: per-artist state declared once with ONE generic reset;
// every read stamped with its artist; typed route reads with a section-level
// Retry; Settings aliases; the collect role (offline keeps the last confirmed
// role, decision 4); one theme-changed event; the "open artist at target"
// door; the campaign lens and the route workbench out of the spine; the
// artist-window handlers out of app.js; the two body hosts (#ambient,
// #scroll-edge) for the GLASS unit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');
const APP = read('app.js');

// ── per-artist state ─────────────────────────────────────────────────────────
test('spine: resetPerArtistState resets every declared field, including a screen\'s own perArtist keys', async () => {
  const { registerScreen } = await import(url('core/screens.js'));
  const { resetPerArtistState, PER_ARTIST_STATE } = await import(url('state/index.js'));
  registerScreen('w1d-probe', {
    render: () => '',
    stateInit: { probeRows: [], probeSort: 'name' },
    perArtist: ['probeRows', 'probeSort', '', 7],
  });
  const s = {
    mediaCache: { x: 1 }, discography: { releases: [1] }, personaOptions: [1],
    explore: { a: 1 }, exploreHiddenPlatforms: ['x'], contentPostDetailSort: 'new', routeRead: { status: 'ok' },
    musicSection: 'release', contentSection: 'post', probeRows: [1, 2], probeSort: 'views',
    theme: { mode: 'dark' }, route: 'music',
  };
  const done = resetPerArtistState(s);
  for (const key of Object.keys(PER_ARTIST_STATE)) assert.ok(done.includes(key), `${key} is reset`);
  assert.deepEqual(s.mediaCache, {}, 'covers are artist-scoped (DEEP-014)');
  assert.equal(s.discography, null);
  assert.deepEqual(s.personaOptions, []);
  assert.deepEqual(s.exploreHiddenPlatforms, []);
  assert.equal(s.contentPostDetailSort, 'top');
  assert.equal(s.routeRead, null, 'the previous artist\'s read can never speak for the next');
  assert.equal(s.musicSection, 'catalog', 'a release dossier falls back to its list');
  assert.equal(s.contentSection, 'library', 'a post dossier falls back to its list');
  assert.deepEqual(s.probeRows, [], 'a screen\'s declared key returns to its stateInit value');
  assert.equal(s.probeSort, 'name');
  assert.deepEqual(s.theme, { mode: 'dark' }, 'artist-independent prefs are untouched');
  assert.equal(s.route, 'music');
  // A fresh copy, never the shared stateInit object.
  s.probeRows.push(9);
  resetPerArtistState(s);
  assert.deepEqual(s.probeRows, []);
});

test('spine: app.js select-artist and the open-artist-at door both use the ONE generic reset', () => {
  const at = APP.indexOf("if (action === 'select-artist')");
  assert.ok(at > 0);
  const block = APP.slice(at, APP.indexOf('resetScopedViewState(state);', at));
  assert.match(block, /resetPerArtistState\(state\);/);
  assert.doesNotMatch(block, /state\.discography = null;/, 'no hand-kept list of nulls');
  const door = APP.slice(APP.indexOf('async function openArtistAtTarget'), APP.indexOf('function _dispatchSynthetic'));
  assert.match(door, /resetPerArtistState\(state\);/);
  assert.match(door, /navigateTo\(state, dest,/, 'switch artist, THEN navigate through the one choke point');
  assert.match(door, /_routeForRole\(/, 'a reader is never sent to a writer-only screen');
  assert.match(APP, /'open-artist-at': \(target\) => openArtistAtTarget\(\{/);
  assert.match(APP, /window\.addEventListener\('sa:open-artist-at'/, 'the menu bar / notifications door');
  assert.match(APP, /if \(params\.artist\) state\.activeArtistId = params\.artist;/, '#/route?artist=<id> deep link');
});

// ── typed route reads ────────────────────────────────────────────────────────
test('spine: a route read is typed and stamped with its artist; a failure is refused or unavailable', () => {
  const body = APP.slice(APP.indexOf('async function rerenderWithLoad'), APP.indexOf('async function handleAction'));
  assert.match(body, /state\.routeRead = state\.activeArtistId === _loadArtist\s*\n?\s*\? \{ status: 'ok', route: _readRoute, artistId: _loadArtist \}\s*\n?\s*: \{ status: 'superseded'/);
  assert.match(body, /state\.routeRead = \{ status: refused \? 'refused' : 'unavailable', route: _readRoute, artistId: _loadArtist \};/);
  // Only the CURRENT route's read for the CURRENT artist reaches the shell.
  assert.match(APP, /routeRead: \(state\.routeRead && state\.routeRead\.route === state\.route\s*\n\s*&& state\.routeRead\.artistId === state\.activeArtistId\) \? state\.routeRead : null,/);
  assert.match(APP, /'route-read-retry': \(\) => rerenderWithLoad\(\),/);
});

test('spine: the shell prints ONE section-level line with Retry for a failed read, nothing for ok', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const base = { workspace: { artists: [] }, route: 'today', activeArtistId: null, bodyHtml: '<p id="b">b</p>', themeMode: 'light', theme: {}, notice: null, activity: null };
  const ok = renderShell({ ...base, routeRead: { status: 'ok', route: 'today', artistId: null } });
  assert.doesNotMatch(ok, /class="route-read"/);
  const un = renderShell({ ...base, routeRead: { status: 'unavailable' } });
  assert.match(un, /<div class="route-read" role="status" data-status="unavailable"><span class="route-read-text">Couldn’t read this view just now\.<\/span><button class="btn sm" type="button" data-action="route-read-retry">Retry<\/button><\/div>/);
  assert.ok(un.indexOf('class="route-read"') < un.indexOf('id="b"'), 'above the body, inside main');
  assert.match(renderShell({ ...base, routeRead: { status: 'refused' } }), /data-status="refused"/);
  assert.doesNotMatch(renderShell({ ...base, routeRead: { status: 'superseded' } }), /route-read/, 'a superseded read never speaks');
});

// ── §6 width policy ──────────────────────────────────────────────────────────
test('spine: <main> carries data-width per route — reading screens centred, workbenches fill', async () => {
  const { widthKindFor } = await import(url('state/index.js'));
  assert.equal(widthKindFor('settings'), 'reading');
  for (const r of ['today', 'roster', 'content', 'music', 'explore', 'connections']) assert.equal(widthKindFor(r), 'workbench', r);
  assert.match(APP, /widthKind: widthKindFor\(state\.route\),/);
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell({ workspace: { artists: [] }, route: 'settings', bodyHtml: '', themeMode: 'light', theme: {}, widthKind: 'reading' });
  assert.match(html, /<main id="main-content" class="content" tabindex="-1" aria-label="Main content" data-width="reading">/);
  const css = read('styles/02-shell-topbar.css');
  assert.match(css, /\.content\[data-width="reading"\] > #sa-route \{[^}]*max-width: calc\(var\(--measure-reading\) \+ 2 \* var\(--gutter, 24px\)\);[^}]*margin-inline: auto;/);
});

// ── Settings aliases ─────────────────────────────────────────────────────────
test('spine: a retired Settings id resolves through screens/settings/alias.js before it is stored', async () => {
  const { resolveSettingsSection } = await import(url('screens/settings/rail.js'));
  assert.equal(resolveSettingsSection('appearance'), 'general');
  assert.equal(resolveSettingsSection('account'), 'team');
  assert.match(APP, /state\.settingsSectionId = resolveSettingsSection\(target\.dataset\.section\);/);
});

// ── collect role ─────────────────────────────────────────────────────────────
test('collect role: cloud roles decide; offline keeps the LAST CONFIRMED role; a solo install is a writer', async () => {
  const { deriveCollectRole, saveConfirmedRole, loadLastConfirmedRole } = await import(url('state/collect-role.js'));
  assert.deepEqual(deriveCollectRole({ signedIn: true, memberships: [{ role: 'viewer' }] }), { role: 'reader', source: 'cloud', confirmed: true });
  // FU-BOOT (roles-welcome-r1-5): with no org to say which membership is this
  // Mac's, a mixed answer fails closed; the org names the one that decides.
  assert.equal(deriveCollectRole({ signedIn: true, memberships: [{ role: 'viewer' }, { role: 'Admin' }] }).role, 'reader');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: [{ role: 'owner' }, { role: 'Admin' }] }).role, 'writer');
  assert.equal(deriveCollectRole({ signedIn: true, orgId: 'B', memberships: [{ orgId: 'A', role: 'viewer' }, { orgId: 'B', role: 'Admin' }] }).role, 'writer');
  // Offline (signed in, the read did not answer): the last confirmed role, unconfirmed.
  // FU-BOOT rev2 (N2): the remembered writer answer is bound to its account and org.
  assert.deepEqual(deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: { role: 'writer', account: 'alec', orgId: 'A' }, workspaceRole: 'member', account: 'alec', orgId: 'A' }),
    { role: 'writer', source: 'last-confirmed', confirmed: false }, 'offline never strips capture from a writer\'s Mac');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: 'reader' }).role, 'reader', 'nor hands controls to a reader');
  assert.equal(deriveCollectRole({ workspaceRole: 'member' }).role, 'reader');
  assert.equal(deriveCollectRole({ workspaceRole: 'admin' }).role, 'writer');
  assert.deepEqual(deriveCollectRole({}), { role: 'writer', source: 'default', confirmed: false });
  // Only a confirmed answer is persisted.
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    saveConfirmedRole({ role: 'reader', confirmed: false });
    assert.equal(loadLastConfirmedRole(), null, 'a fallback never overwrites the last real answer');
    saveConfirmedRole({ role: 'reader', confirmed: true });
    assert.equal(loadLastConfirmedRole(), 'reader');
  } finally { delete globalThis.localStorage; }
});

test('collect role: writerOnly removes (never disables); the dispatcher refuses writer-only targets for readers', async () => {
  const { writerOnly, isRefusedForReader, WRITER_ONLY_ACTIONS, roleOf } = await import(url('state/collect-role.js'));
  assert.equal(writerOnly({ collectRole: 'reader' }, '<button>Capture</button>'), '');
  assert.equal(writerOnly({ collectRole: 'writer' }, '<b>x</b>'), '<b>x</b>');
  assert.equal(writerOnly(null, '<b>x</b>'), '<b>x</b>', 'unknown is a writer (a solo install)');
  assert.equal(roleOf('reader'), 'reader');
  // Fix round 2026-09-25 optimize-16 w1d: the list grew from the two
  // artist-window openers to every capture / import / create-artist control
  // (exact set pinned in tests/opt-w1d-u11-role.test.js).
  assert.ok(WRITER_ONLY_ACTIONS.includes('open-add-artist') && WRITER_ONLY_ACTIONS.includes('open-edit-artist'));
  assert.ok(WRITER_ONLY_ACTIONS.includes('capture') && WRITER_ONLY_ACTIONS.includes('open-import'));
  const el = (action, inside = false) => ({ dataset: { action }, closest: (sel) => (inside && sel === '[data-writer-only]' ? {} : null) });
  assert.equal(isRefusedForReader('reader', el('open-edit-artist')), true);
  assert.equal(isRefusedForReader('reader', el('capture-start', true)), true, 'a marked control is refused');
  assert.equal(isRefusedForReader('reader', el('route')), false);
  assert.equal(isRefusedForReader('writer', el('open-edit-artist')), false);
  assert.match(APP, /if \(isRefusedForReader\(state\.collectRole, target\)\) return Promise\.resolve\(\);/);
  assert.match(read('styles/02-shell-topbar.css'), /html\[data-collect-role="reader"\] \[data-writer-only\] \{ display: none !important; \}/);
  // Readers lose Connections: a stray link lands on Today.
  // 2026-09-25 optimize-16 w2a1i: the redirect now also says why, with the
  // reader toast (DESIGN-1.6 §5.8 States), on live links and at boot.
  assert.match(APP, /function _routeForRole\(route\) \{\s*if \(route === 'connections' && state\.collectRole === 'reader'\) \{\s*_readerToast\(\);\s*return 'today';\s*\}\s*return route;/);
  assert.match(APP, /function _readerToast\(\) \{\s*try \{ showToast\('info', CX_READER_LINE\); \}/);
  assert.match(APP, /const targetRoute = _routeForRole\(target\.dataset\.route \|\| 'today'\);/);
  assert.match(APP, /if \(state\.collectRole === 'reader' && state\.route === 'connections'\) \{\s*state\.route = 'today';[\s\S]{0,120}_readerToast\(\);/, 'boot, too');
});

// ── one theme event ──────────────────────────────────────────────────────────
test('theme: the avatar menu\'s four-way control applies through ONE path and app.js adds no second event', () => {
  const fn = APP.slice(APP.indexOf('function applyThemeChoice'), APP.indexOf('// w1d (decision 4): Connections is writer-only.'));
  assert.match(fn, /state\.theme = themeFromChoice\(state\.theme, choice\);\s*saveTheme\(state\.theme\);\s*applyTheme\(state\.theme\);\s*applyAppearanceVars\(state\.profile, state\.theme\);/);
  assert.doesNotMatch(fn, /dispatchEvent/, 'theme.js applyTheme() emits the one sa:theme-changed');
  assert.doesNotMatch(APP, /new CustomEvent\('sa:theme-changed'/);
  assert.match(APP, /'theme-set': \(target\) => \{\s*const choice = target && target\.dataset \? target\.dataset\.choice : null;\s*if \(!applyThemeChoice\(choice\)\) return;/);
});

// ── retired wiring ───────────────────────────────────────────────────────────
test('spine: no campaign lens wiring and no route workbench in app.js or core/screens.js', () => {
  assert.doesNotMatch(APP, /campaign-lens\.js/);
  assert.doesNotMatch(APP, /buildCampaignStripVM|_applyCampaignModeOverride|'campaign-end':/);
  assert.doesNotMatch(APP, /function renderRouteWorkbench|ROUTE_WORKBENCH_ROUTES|route-workbench-host/);
  assert.doesNotMatch(APP, /class="route-workbench/);
  const screens = read('core/screens.js');
  assert.doesNotMatch(screens.replace(/\/\/.*$/gm, ''), /route-workbench/);
});

test('spine: the artist window\'s handlers live in overlays/artist-window-actions.js, registered once', async () => {
  for (const a of ["'open-add-artist'", "'open-edit-artist'", "'artist-drawer-submit'", "'artist-session-logout'"]) {
    assert.ok(!APP.includes(`action === ${a}`), `${a} left app.js's switch`);
  }
  const aw = read('overlays/artist-window-actions.js');
  for (const a of ['open-add-artist', 'open-edit-artist', 'artist-drawer-close', 'artist-drawer-submit', 'artist-drawer-remove-confirm', 'artist-session-check', 'artist-session-login', 'artist-session-logout']) {
    assert.match(aw, new RegExp(`'${a}': `), `${a} is registered by the overlay`);
  }
  assert.match(APP, /installArtistWindowActions\(\{\s*state,\s*render: \(\) => render\(\),/);
  assert.match(APP, /return performSessionLogout\(platformKey, drawer\);/, 'the IG-3 test seam still reaches the same flow');
});

// ── the two body hosts (SHELL ↔ GLASS interface) ────────────────────────────
test('hosts: #ambient is body\'s FIRST child and #scroll-edge exists, both aria-hidden, created once', async () => {
  const { ensureBodyHosts } = await import(url('layout/body-hosts.js'));
  assert.match(APP, /import \{ ensureBodyHosts \} from '\.\/layout\/body-hosts\.js';/);
  assert.match(APP, /export async function initSocialApp\(\) \{\s*ensureBodyHosts\(\);/, 'first thing at boot');
  assert.equal(ensureBodyHosts(null), null, 'no document → no-op');
  const made = [];
  const mk = (tag) => { const n = { tagName: tag, id: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }; made.push(n); return n; };
  const kids = [{ id: 'app' }];
  const doc = {
    body: {
      get firstChild() { return kids[0] || null; },
      insertBefore(n, ref) { const k = kids.indexOf(n); if (k >= 0) kids.splice(k, 1); const i = kids.indexOf(ref); kids.splice(i < 0 ? 0 : i, 0, n); },
      appendChild(n) { kids.push(n); },
    },
    getElementById: (id) => kids.find((k) => k.id === id) || null,
    createElement: mk,
  };
  ensureBodyHosts(doc);
  ensureBodyHosts(doc);
  assert.deepEqual(kids.map((k) => k.id), ['ambient', 'app', 'scroll-edge'], 'idempotent; ambient first');
  assert.equal(made.length, 2, 'created once');
  assert.equal(kids[0].attrs['aria-hidden'], 'true');
  assert.equal(kids[2].attrs['aria-hidden'], 'true');
  // Something inserted ahead of it later is corrected on the next call.
  kids.unshift({ id: 'intruder' });
  ensureBodyHosts(doc);
  assert.equal(kids[0].id, 'ambient');
});

test('hosts: html[data-scrolled="1"] past 4px is the scroll engine\'s, and the toolbar title fades in on it', () => {
  const eng = read('layout/scroll-engine.js');
  assert.match(eng, /export const SCROLLED_AT = 4;/);
  assert.match(eng, /root\.dataset\.scrolled = y > SCROLLED_AT \? '1' : '0';/);
  const css = read('styles/03-sidebar.css');
  assert.match(css, /#chrome \.tb-title \{[^}]*opacity: 0;[^}]*pointer-events: none;/);
  assert.match(css, /html\[data-scrolled="1"\] #chrome \.tb-title \{ opacity: 1; \}/);
});
