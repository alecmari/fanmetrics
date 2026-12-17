'use strict';

// tests/opt-railQ-icon-rail.test.js — optimize-16 Unit "Rail Q" (2026-09-24).
//
// OWNER: "Have it collapsible down to just the icons so you can navigate using
// icons rather than words." Pins:
//   · every sidebar destination is reachable AND named when collapsed —
//     aria-label on every row (children included), the artist switcher named;
//   · the rail CSS: house-tooltip labels on hover AND keyboard focus, Music's
//     modes in a flyout opened by hover or focus (hidden by opacity so ↓ from
//     the Music icon still reaches them), Escape's shut state, the Music icon
//     carrying the selection when a child is current;
//   · the plate at REST is the live width (a collapsed rail pays for a real
//     78pt lens, 2026-09-27 optimize-16 rail-revert), the clip only exists
//     for the travel, nothing animates width;
//   · the choice persists (profile.ui.navCollapsed + the sa_sidebar16 once-only
//     reset) and the toggle runs through the travel helper;
//   · sub-section restore: Music › Catalog/Pitching/Playlists and Explore's
//     Audience/Ask/Reports survive a reload (sa_music_section / sa_explore_seg),
//     including over a stale Release drill in the reloaded window's hash;
//   · Music's loader honours an explicit Catalog / Playlists ask on entry.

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
    workspace: { artists: [{ id: 'a1', name: 'Elias <Thorne>', postCount: 1, totalReach: 1 }], user: { name: 'You' } },
    route: 'today', activeArtistId: 'a1', bodyHtml: '<p>b</p>', themeMode: 'light', theme: {},
    notice: null, activity: null, sidebarCollapsed: true, ...extra,
  };
}
const sidebarOf = (html) => html.slice(html.indexOf('<aside id="sidebar"'), html.indexOf('</aside>') + 8);
const rowTag = (html, id) => {
  const m = html.match(new RegExp(`<button class="tab[^"]*" type="button"[^>]*data-nav-id="${id}"[^>]*>`));
  return m ? m[0] : null;
};

// The collapsed rail's rules live in ONE container-query block.
function railBlock() {
  const css = stripComments(read('styles/03-sidebar.css'));
  const i = css.indexOf('@container sb (max-width: 100px)');
  assert.ok(i > 0, 'the collapsed-rail block exists');
  let depth = 0;
  for (let j = css.indexOf('{', i); j < css.length; j++) {
    if (css[j] === '{') depth += 1;
    else if (css[j] === '}') { depth -= 1; if (depth === 0) return css.slice(i, j + 1); }
  }
  throw new Error('unbalanced rail block');
}

// ── reachable and named ──────────────────────────────────────────────────────
test('Rail Q · every sidebar destination renders as a named row in the collapsed rail', async () => {
  const { renderShell, sidebarDestinations } = await import(url('layout/shell.js'));
  const aside = sidebarOf(renderShell(shellArgs({ profileModeId: 'manager', profile: { modeId: 'manager' } })));
  const dests = sidebarDestinations({ profileModeId: 'manager' });
  // 2026-09-27 optimize-16 sidebar (owner-approved SECOND pass, held-writes
  // gate correction): Today, Audience, Releases, Content, Reports — 5 fixed
  // rows — plus the footer's Connections and Settings — 7 total. Pitching
  // folded back into Releases and lost its own row (and its Playlists
  // child) entirely — see shell.js's SIDEBAR_TREE comment. Roster and Ask
  // still carry no row.
  // 1.6 B5: Status joins the footer for every role, so 8 total.
  // 1.7 U0: Calendar joins the tree and Files the footer, so 10 total.
  assert.equal(dests.length, 10, 'six sidebar sections, Files, Connections, Status, Settings');
  for (const d of dests) {
    const tag = rowTag(aside, d.id);
    assert.ok(tag, `${d.id} has a row`);
    assert.match(tag, new RegExp(`aria-label="${d.label}"`), `${d.id} is named "${d.label}"`);
    assert.match(tag, /data-action="(route|music-subnav-select|a-seg)"/, `${d.id} dispatches a real action`);
  }
  // Pitching has no sidebar seat any more (second pass) — no Pitching flyout group.
  assert.ok(!/<div class="sb-sub" role="group" aria-label="Pitching">/.test(aside), 'no Pitching flyout group remains');
  // The artist switcher is named by the artist, and draws the name as its rail tooltip.
  assert.match(aside, /id="wsbtn"[^>]*aria-label="Workspace: Elias &lt;Thorne&gt;"/);
  assert.match(aside, /<span class="wsname">Elias &lt;Thorne&gt;<\/span>/);
});

test('Rail Q · Roster and Settings stay at the bottom and are named (manager profile)', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell(shellArgs({ profile: { modeId: 'manager' }, isManager: true, profileModeId: 'manager' }));
  const foot = html.slice(html.indexOf('<nav class="sb-foot"'), html.indexOf('</nav>', html.indexOf('<nav class="sb-foot"')));
  assert.match(rowTag(foot, 'settings'), /aria-label="Settings"/);
  if (/data-nav-id="roster"/.test(foot)) assert.match(rowTag(foot, 'roster'), /aria-label="Roster"/);
});

test('Rail Q · the aria-label is escaped from the same label the row draws', () => {
  const src = read('layout/shell.js');
  // 2026-09-25 optimize-16 w1d: a row with a count capsule (Connections) names
  // the count in words too, so the attribute is built from the label first.
  assert.match(src, /const aria = hasCount \? `\$\{item\.label\}, \$\{count\} \$\{countNoun\}` : item\.label;/);
  // 1.6 B5: the Status row's red dot adds ", needs you" (ariaFull) — never colour alone.
  assert.match(src, /const ariaFull = dot \? `\$\{aria\}, needs you` : aria;/);
  assert.match(src, /` aria-label="\$\{escapeHtml\(ariaFull\)\}">`/);
});

// ── active state ─────────────────────────────────────────────────────────────
test('Rail Q · Releases/Pitching/Playlists light the right row (in sync with the route)', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  // 2026-09-27 optimize-16 sidebar (owner-approved SECOND pass, held-writes
  // gate correction): Releases (Catalog) has no static child any more — it
  // IS the current row itself. Pitching lost its sidebar seat entirely, so
  // neither Pitching nor Playlists lights any row (shell.js's
  // sidebarCurrentId returns null for both, same as Ask/Investigations).
  const catalog = sidebarOf(renderShell(shellArgs({ route: 'music', navSections: { musicSection: 'catalog' } })));
  assert.deepEqual([...catalog.matchAll(/data-nav-id="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]), ['music'],
    'catalog: the Releases row itself is current');

  const pitching = sidebarOf(renderShell(shellArgs({ route: 'music', navSections: { musicSection: 'pitching' } })));
  assert.deepEqual([...pitching.matchAll(/data-nav-id="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]), [],
    'pitching: no sidebar row lights (Pitching has no seat)');

  const playlists = sidebarOf(renderShell(shellArgs({ route: 'music', navSections: { musicSection: 'playlists' } })));
  assert.deepEqual([...playlists.matchAll(/data-nav-id="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]), [],
    'playlists: no sidebar row lights (Playlists has no seat)');

  const rel = sidebarOf(renderShell(shellArgs({ route: 'music', navSections: { musicSection: 'release' } })));
  assert.match(rowTag(rel, 'music'), /aria-current="page"/, 'Release is carried by the Releases row itself');
  const rail = railBlock();
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §2.2): the selection is the
  // accent 16% fill (--sb-sel) with --text labels at constant weight.
  // 2026-09-27 optimize-16 rail-titlebar (owner "make it feel less empty" —
  // the pill is now proportional to the 24px icon, not the full 44px hit
  // target): the fill moved from `.tab[data-holds="1"]` onto its `.sb-ic` chip.
  assert.match(rail, /#sidebar \.tab\[data-holds="1"\] \{\s*color: var\(--text\);\s*\}/,
    'in the rail the Music icon\'s label ink marks the selection while a child is current');
  assert.match(rail, /#sidebar \.tab\[data-holds="1"\] \.sb-ic,\s*#sidebar \.sb-sub \.tab\[aria-current="page"\] \.sb-ic \{[^}]*\}/,
    'the icon carries the accent ink');
  assert.match(rail, /#sidebar \.tab\[aria-current="page"\] \.sb-ic,\s*#sidebar \.tab\[data-holds="1"\] \.sb-ic \{\s*background: var\(--sb-sel\);\s*\}/,
    'and the chip carries the fill, proportional to the icon');
  assert.match(rail, /#sidebar \.sb-sub \.tab\[aria-current="page"\] \{\s*color: var\(--text\);\s*background: var\(--sb-sel\);/,
    'and the child paints it inside the flyout (not only when the liquid engine is on)');
});

// ── tooltips + flyout CSS ────────────────────────────────────────────────────
test('Rail Q · tooltips: house-tooltip material, on hover AND keyboard focus, never display:none', () => {
  const rail = railBlock();
  assert.match(rail, /#sidebar \.sb-label,\s*#sidebar #wscap \.wsname \{[^}]*background: var\(--sf-raised\);[^}]*box-shadow: var\(--shadow-lg\);[^}]*pointer-events: none;/);
  assert.match(rail, /#sidebar \.tab:hover \.sb-label,\s*#sidebar \.tab:focus-visible \.sb-label,\s*#sidebar #wscap \.wspill:hover \.wsname,\s*#sidebar #wscap \.wspill:focus-visible \.wsname \{ opacity: 1; \}/);
  assert.match(rail, /left: calc\(100% \+ var\(--space-3\)\);/, 'in the gutter to the right of the rail, never over an icon');
  assert.doesNotMatch(rail, /\.sb-label[^{]*\{[^}]*display:\s*none/);
  assert.doesNotMatch(rail, /\.wsname[^{]*\{[^}]*display:\s*none/, 'the artist name is the tooltip now, not removed');
});

test('Rail Q · Music flyout: hover or focus opens it, opacity hides it (rows stay focusable), Escape shuts it, glass only while open', () => {
  const rail = railBlock();
  const sub = /#sidebar \.sb-sub \{([^}]*)\}/.exec(rail);
  assert.ok(sub);
  assert.match(sub[1], /opacity: 0;/);
  assert.match(sub[1], /pointer-events: none;/);
  assert.doesNotMatch(sub[1], /display:\s*none|visibility:\s*hidden/, 'a hidden row must stay focusable by ↓');
  assert.doesNotMatch(sub[1], /backdrop-filter/, 'a shut flyout costs no backdrop pass');
  assert.match(rail, /#sidebar \.sb-group:hover > \.sb-sub,\s*#sidebar \.sb-group:focus-within > \.sb-sub \{[^}]*opacity: 1;[^}]*pointer-events: auto;[^}]*backdrop-filter: var\(--g2-filter\);/);
  assert.match(rail, /#sidebar \.sb-group\[data-flyout-shut\] > \.sb-sub \{[^}]*opacity: 0;/);
  // Shut must come after open so it wins at equal specificity.
  assert.ok(rail.indexOf('[data-flyout-shut] > .sb-sub') > rail.indexOf('.sb-group:focus-within > .sb-sub'));
});

test('Rail Q · Escape handler: capture phase, shuts the flyout, returns focus to the Music icon', () => {
  const src = read('layout/sidebar-rail.js');
  assert.match(src, /document\.addEventListener\('keydown', \(event\) => \{[\s\S]*?event\.key !== 'Escape'[\s\S]*?setAttribute\('data-flyout-shut', ''\)[\s\S]*?parent\.focus\(\);[\s\S]*?event\.stopPropagation\(\);[\s\S]*?\}, true\);/);
  assert.match(src, /closest\('#sidebar \.sb-sub'\)[\s\S]*?removeAttribute\('data-flyout-shut'\)/, 'focus re-entering the flyout reopens it');
});

// ── plate, motion, glass budget ──────────────────────────────────────────────
test('Rail Q · the plate is the live width at rest; the clip exists only for the travel; nothing animates width', () => {
  const css = stripComments(read('styles/03-sidebar.css'));
  const rest = /#sidebar \.sb-plate \{([^}]*)\}/.exec(css);
  assert.ok(rest);
  assert.match(rest[1], /width: var\(--sb-w\);/, 'a collapsed rail pays for a rail-sized lens');
  assert.doesNotMatch(rest[1], /clip-path/, 'no clip (and no backdrop root) at rest');
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §2.2): the sidebar is edge to
  // edge with radius 0 (the window corner clips it), so the travel clip has
  // no rounded corner.
  assert.match(css, /html\[data-rail-moving\] #sidebar \.sb-plate \{[^}]*width: var\(--sb-w-open\);[^}]*clip-path: inset\(0 calc\(var\(--sb-w-open\) - var\(--sb-w\)\) 0 0\);/);
  assert.match(rest[1], /z-index: 0;/, 'the plate is its own stacking context, so its layers stay under the rows');
  assert.doesNotMatch(rest[1], /isolation|opacity/, 'never a backdrop root on the .lg plate');
  assert.doesNotMatch(css, /transition:[^;]*\bwidth\b/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*#sidebar \.sb-sub \{ transition: none; \}/);
  const js = read('layout/sidebar-rail.js');
  assert.match(js, /clipPath: clip\(wBefore\) \}, \{ clipPath: clip\(wAfter\)/, 'the plate travel is a clip');
  assert.match(js, /transform: 'translateX\(' \+ dx \+ 'px\)' \}, \{ transform: 'translateX\(0\)' \}/, 'the content plane rides a transform');
  // 2026-09-25 optimize-16 w1a: motionAllowed() returns a plan {kind} (DESIGN-1.6 §3.4); only 'full' slides.
  // 2026-09-25 optimize-16 w1a (fix round): DESIGN-1.6 §3.4 — Reduce Motion no
  // longer snaps; it crossfades the window over 150ms. Only Instant changes
  // outright.
  assert.match(js, /if \(plan\.kind === 'fade'\) \{[\s\S]*?withTransition\([\s\S]*?\{ kind: 'crossfade' \}\);/, 'reduced motion crossfades');
  assert.match(js, /if \(plan\.kind !== 'full' \|\| dur <= 0\) \{[\s\S]*?commit\(\);/, 'Instant changes outright');
  assert.match(js, /removeAttribute\('data-rail-moving'\);\s*try \{ glassRefresh\(\); \}/, 'the lens is re-cut for the resting box');
});

test('Rail Q · toggleSidebarRail commits exactly once without a DOM (node)', async () => {
  const { toggleSidebarRail, railIsCollapsed, initSidebarRail } = await import(url('layout/sidebar-rail.js'));
  let n = 0;
  toggleSidebarRail(() => { n += 1; });
  assert.equal(n, 1);
  assert.equal(railIsCollapsed(), false);
  assert.doesNotThrow(() => initSidebarRail());
});

// ── persistence of the collapse choice ───────────────────────────────────────
test('Rail Q · the toggle still flips the one persisted preference, now through the travel; sa_sidebar16 once-only reset intact', () => {
  const app = read('app.js');
  assert.match(app, /if \(action === 'sidebar-toggle'\) \{[\s\S]{0,400}toggleSidebarRail\(\(\) => \{\s*state\.profile = \{ \.\.\.profile, ui: \{ \.\.\.ui, navCollapsed: !ui\.navCollapsed \} \};\s*applyProfile\(state\.profile\);\s*render\(\);\s*\}\);/);
  // 2026-09-25 optimize-16 w1d: the import also brings initSidebarWidth (the 220–320 resize).
  assert.match(app, /import \{ toggleSidebarRail, initSidebarRail, syncSidebarMode, initSidebarWidth \} from '\.\/layout\/sidebar-rail\.js';/);
  assert.match(app, /initChartTooltip\(\);\s*initSidebarRail\(\);/);
  assert.match(app, /if \(!localStorage\.getItem\('sa_sidebar16'\)\) \{[\s\S]{0,300}navCollapsed: false[\s\S]{0,120}localStorage\.setItem\('sa_sidebar16', '1'\);/,
    'first run opens expanded once, then the user\'s choice wins');
  assert.match(read('profile.js'), /root\.dataset\.rail = canonical\.ui\.navCollapsed \? 'collapsed' : 'expanded';/);
});

// ── sub-section persistence + restore ────────────────────────────────────────
function makeStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}
async function loadState(storage) {
  globalThis.localStorage = storage;
  if (!globalThis.window) globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) };
  if (!globalThis.matchMedia) globalThis.matchMedia = globalThis.window.matchMedia;
  return import(`${url('state/index.js')}?t=${Math.random()}`);
}

test('Rail Q · reload on Music › Pitching / Playlists / Catalog restores that row (with the explicit-ask marker)', async () => {
  for (const section of ['pitching', 'playlists', 'catalog']) {
    const mod = await loadState(makeStorage({ sa_route: 'music', sa_music_section: section }));
    mod.restoreState({ rehome: () => null });
    assert.equal(mod.state.route, 'music');
    assert.equal(mod.state.musicSection, section);
    assert.equal(mod.state.musicSectionSeed, true, 'the Music loader treats it as a deliberate ask');
    assert.equal(mod.restoredMusicSection(), section);
    assert.equal(mod.routeWasRestored(), true, 'Fix P\'s flag is untouched');
  }
  const rel = await loadState(makeStorage({ sa_route: 'music', sa_music_section: 'release' }));
  rel.restoreState({ rehome: () => null });
  assert.notEqual(rel.state.musicSectionSeed, true, 'Release is never restored (its id is not persisted)');
  assert.equal(rel.restoredMusicSection(), null);
});

test('Rail Q · reload on Audience / Reports / Ask restores that row; a stale key for another route is ignored', async () => {
  for (const seg of ['audience', 'report', 'investigations']) {
    const mod = await loadState(makeStorage({ sa_route: 'explore', sa_explore_seg: seg }));
    mod.restoreState({ rehome: () => null });
    assert.equal(mod.state.exploreSeg, seg);
  }
  const bogus = await loadState(makeStorage({ sa_route: 'explore', sa_explore_seg: '<nope>' }));
  bogus.restoreState({ rehome: () => null });
  assert.notEqual(bogus.state.exploreSeg, '<nope>');
  const other = await loadState(makeStorage({ sa_route: 'today', sa_explore_seg: 'audience', sa_music_section: 'pitching' }));
  other.restoreState({ rehome: () => null });
  assert.notEqual(other.state.exploreSeg, 'audience');
  assert.notEqual(other.state.musicSectionSeed, true);
});

test('Rail Q · persistNavSections writes only the current route\'s row, clears Release, and skips unchanged writes', async () => {
  const storage = makeStorage({});
  const mod = await loadState(storage);
  let writes = 0;
  const set = storage.setItem;
  storage.setItem = (k, v) => { writes += 1; set(k, v); };
  Object.assign(mod.state, { route: 'music', musicSection: 'playlists' });
  mod.persistNavSections();
  mod.persistNavSections();
  assert.equal(storage.map.get('sa_music_section'), 'playlists');
  assert.equal(writes, 1, 'an unchanged row is not rewritten every paint');
  mod.state.musicSection = 'release';
  mod.persistNavSections();
  assert.equal(storage.map.has('sa_music_section'), false, 'Release clears it');
  Object.assign(mod.state, { route: 'explore', exploreSeg: 'audience' });
  mod.persistNavSections();
  assert.equal(storage.map.get('sa_explore_seg'), 'audience');
  Object.assign(mod.state, { route: 'today' });
  mod.persistNavSections();
  assert.equal(storage.map.get('sa_explore_seg'), 'audience', 'another route never touches it');
});

test('Rail Q · app.js persists the row every paint and re-applies it over a stale Release drill in the hash', () => {
  const app = read('app.js');
  assert.match(app, /persistNavSections\(\);\s*\/\/ CHROME REGION/);
  assert.match(app, /const savedMusic = restoredMusicSection\(\);\s*if \(state\.route === 'music' && savedMusic\) \{\s*state\.musicSection = savedMusic;\s*state\.musicSectionSeed = true;/);
  // Fix P's guard is untouched.
  assert.match(app, /cfg\.landingRoute && !routeWasRestored\(\)/);
});

// ── Music's loader honours the sidebar's explicit asks ───────────────────────
function catalogRaw() {
  return {
    summary: [],
    sourceMix: [{ platformKey: 'spotify', total: 100000 }],
    releases: [
      { id: 'rel-top', title: 'Top', releaseType: 'single', releaseDate: '2026-02-01', total: 90000, week: 9000, sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3, 4] },
    ],
  };
}
function installWindow() {
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async () => catalogRaw(),
          releaseDetail: async (accountId, releaseId) => ({
            id: releaseId, title: 'T', releaseDate: '2026-02-01',
            total: { total: 1000, week: 10, weekAnchorDate: '2026-08-10' },
            chart: { series: [{ platformKey: 'spotify', points: [1, 2, 3], measured: [true, true, true] }], xLabels: ['2026-08-01'] },
            table: [{ platformKey: 'spotify', total: 1000, week: 10 }],
          }),
        },
        sync: { load: async () => ({ platforms: [] }) },
        playlisting: { load: async () => ({ submissions: [] }) },
        notifications: { loadCallouts: async () => ({ events: [] }) },
        pitchRoi: { load: async () => null },
      },
    },
  };
}
function entryState(overrides = {}) {
  return {
    route: 'music', activeArtistId: 'artist-1', musicSection: 'catalog', musicSectionLast: null,
    musicSectionSeed: false, musicLastReleaseId: null, musicVisitArtistId: null, musicEntryPending: false,
    currentReleaseId: null, discography: null, releaseDetailPage: null, musicRail: null, playlisting: null,
    playlistingArtistId: null, releaseDetail: null, ...overrides,
  };
}

test('Rail Q · Music entry: an explicit Catalog or Playlists ask lands there (it used to open Release)', async () => {
  const { load } = await import(url('screens/music/handlers.js'));
  installWindow();
  try {
    for (const section of ['catalog', 'playlists']) {
      const state = entryState({ musicSection: section, musicSectionSeed: true });
      await load(state);
      assert.equal(state.musicSection, section, `${section} honoured`);
      assert.equal(state.musicSectionSeed, false, 'consumed');
    }
  } finally { delete globalThis.window; }
});

test('Rail Q · Music entry: a leftover Catalog/Playlists value without the marker still takes the default entry', async () => {
  const { load } = await import(url('screens/music/handlers.js'));
  installWindow();
  try {
    for (const section of ['catalog', 'playlists']) {
      // 2026-09-25 optimize-16 w2a1i: the default entry is now the Catalog
      // report (DESIGN-1.6 §1.5, landing-on-release retired); a leftover
      // value is still not an ask. With a release viewed earlier this
      // session the entry reopens it, never the leftover section.
      const state = entryState({ musicSection: section, musicSectionLast: null, musicSectionSeed: false });
      await load(state);
      assert.equal(state.musicSection, 'catalog', `${section} leftover is not an ask (default entry lands on Catalog)`);
      assert.equal(state.currentReleaseId, null);
      const seen = entryState({ musicSection: section, musicSectionLast: null, musicSectionSeed: false, musicLastReleaseId: 'rel-top' });
      await load(seen);
      assert.equal(seen.musicSection, 'release', `${section} leftover is not an ask (the last-viewed release reopens)`);
    }
  } finally { delete globalThis.window; }
});
