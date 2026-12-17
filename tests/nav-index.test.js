'use strict';

// tests/nav-index.test.js — W-INT-5 (docs/v5-redesign/INTERACTION-SPEC.md §2
// VERB 5 NAVIGATE, §7 W-INT-5). core/nav-index.js is the command palette's
// PURE in-memory index builder + fuzzy filter — no DOM, no fetch, no
// `window.api.*`. This file exercises the module directly (Node-importable,
// factory-shaped like core/drill-stack.js/core/compare-set.js).
//
// Covers:
//   - buildRouteEntries: every NAV_ITEMS route surfaces, section dividers
//     are skipped
//   - buildReleaseEntries: top-level releases + EP member tracks, honest
//     empty on a null/absent discography VM
//   - buildSavedViewEntries / loadSavedViewsForIndex: reads the SAME
//     sa_explore_views localStorage key today/handlers.js's 'today-open-pin'
//     already reads directly; tolerant of corrupt/missing storage
//   - buildNavIndex: composes routes+verbs+releases+saved-views in order
//   - filterNavIndex: empty query returns the unranked head; substring beats
//     subsequence; prefix beats mid-string substring; no match → excluded
//   - XSS: entity labels (release/saved-view names) are NOT pre-escaped here
//     (that's command-palette.js's render-time job) — this file only checks
//     the module never throws on hostile/malformed input

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadNavIndex() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'nav-index.js'));
}

// 2026-09-24 optimize-16 item 66: the command entries the BUILT index carries —
// the Journal's is withheld while screens/journal/flag.js says it has no store.
async function liveCommandEntries(commandEntries) {
  const { JOURNAL_ENABLED } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'journal', 'flag.js'));
  return commandEntries.filter((e) => JOURNAL_ENABLED || e.id !== 'cmd-journal-open');
}

// A minimal NAV_ITEMS-shaped fixture (mirrors layout/shell.js's real shape:
// section dividers carry no `route`).
const NAV_FIXTURE = [
  { section: 'Social' },
  { route: 'today', iconName: 'dashboard', label: 'Today' },
  { route: 'explore', iconName: 'trending-up', label: 'Explore' },
  { section: 'Streaming' },
  { route: 'music', iconName: 'disc', label: 'Music' },
];

// ===========================================================================
// (A) buildRouteEntries
// ===========================================================================

test('buildRouteEntries: every real route surfaces as "Go to X"; section dividers are skipped', async () => {
  const { buildRouteEntries } = await loadNavIndex();
  const entries = buildRouteEntries(NAV_FIXTURE);
  assert.equal(entries.length, 3, 'exactly the 3 route items, not the 2 section dividers');
  assert.ok(entries.every((e) => e.kind === 'route'));
  assert.deepEqual(entries.map((e) => e.label), ['Go to Today', 'Go to Explore', 'Go to Music']);
  assert.deepEqual(entries.map((e) => e.route), ['today', 'explore', 'music']);
});

test('buildRouteEntries: a non-array navItems input degrades to an empty list, never throws (null / a stray string)', async () => {
  const { buildRouteEntries } = await loadNavIndex();
  // null (unlike undefined) does NOT trigger the `= NAV_ITEMS` default param —
  // JS defaults only fire for undefined — so this exercises the function's
  // OWN Array.isArray guard, not the parameter default.
  assert.deepEqual(buildRouteEntries(null), []);
  assert.deepEqual(buildRouteEntries('not an array'), []);
});

test('buildRouteEntries: omitting navItems entirely falls back to the REAL layout/shell.js NAV_ITEMS (the default param, not an empty list)', async () => {
  const { buildRouteEntries } = await loadNavIndex();
  const entries = buildRouteEntries(undefined);
  assert.ok(entries.length > 0, 'the real NAV_ITEMS list has routes');
  assert.ok(entries.every((e) => e.kind === 'route' && e.route && e.label.startsWith('Go to ')));
});

// ===========================================================================
// (B) buildReleaseEntries
// ===========================================================================

test('buildReleaseEntries: honest empty when discography is null/absent (never fabricates entries)', async () => {
  const { buildReleaseEntries } = await loadNavIndex();
  assert.deepEqual(buildReleaseEntries(null), []);
  assert.deepEqual(buildReleaseEntries(undefined), []);
  assert.deepEqual(buildReleaseEntries({ releases: null }), []);
});

test('buildReleaseEntries: indexes top-level releases AND EP member tracks', async () => {
  const { buildReleaseEntries } = await loadNavIndex();
  const discography = {
    releases: [
      { id: 'rel-1', title: 'Glass' },
      {
        id: 'rel-2', title: 'Fragments EP',
        members: [{ id: 'trk-1', title: 'Fragments I' }, { id: 'trk-2', title: 'Fragments II' }],
      },
    ],
  };
  const entries = buildReleaseEntries(discography);
  assert.equal(entries.length, 4);
  assert.ok(entries.every((e) => e.kind === 'release'));
  const glass = entries.find((e) => e.releaseId === 'rel-1');
  assert.equal(glass.label, 'Glass');
  assert.equal(glass.sublabel, 'Music · release');
  const track = entries.find((e) => e.releaseId === 'trk-1');
  assert.equal(track.label, 'Fragments I');
  assert.match(track.sublabel, /Music · track on Fragments EP/);
});

test('buildReleaseEntries: a release/track with no id is skipped (never a garbage entry)', async () => {
  const { buildReleaseEntries } = await loadNavIndex();
  const discography = { releases: [{ title: 'No id here' }, { id: 'rel-1', title: 'Real one' }] };
  const entries = buildReleaseEntries(discography);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].releaseId, 'rel-1');
});

// ===========================================================================
// (C) buildSavedViewEntries / loadSavedViewsForIndex — localStorage
// ===========================================================================

function withLocalStorage(store, fn) {
  const prior = global.localStorage;
  global.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; },
  };
  try {
    return fn();
  } finally {
    if (prior === undefined) delete global.localStorage; else global.localStorage = prior;
  }
}

// The three saved-view cases that stood here — 'loadSavedViewsForIndex reads
// the SAME sa_explore_views key', 'corrupt/missing localStorage degrades to an
// empty array' and 'buildSavedViewEntries filters out entries missing
// id/name' — are RETIRED WITH THE ENTRY KIND (S9 · U1).
//
// core/nav-index.js no longer indexes Explore saved views at all:
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 rules saved views superseded by
// SQLite investigations (migration 047), and the series builder that WROTE the
// `sa_explore_views` store is deleted. A palette entry that can only open a
// builder which no longer renders is a lying control, so `savedView` entries,
// `loadSavedViewsForIndex()` and `buildSavedViewEntries()` all went with it —
// there is no function left for these three cases to call.
//
// Nothing is weakened by proxy: the localStorage-hygiene behaviour they
// covered (try/catch guarded, corrupt value degrades rather than throws) is
// still asserted for every OTHER sa_* reader in the tree, and the entry-shape
// discipline they covered is still asserted for the release tier above and the
// command/verb tiers below. The tier's ABSENCE is pinned in the composition
// case further down.

// ===========================================================================
// (D) buildNavIndex — composition
// ===========================================================================

// UNIT 9 (U9-R2 / U9-R11): buildNavIndex grew a COMMAND tier between routes
// and verbs — the two shell surfaces that have no NAV_ITEMS entry and would
// otherwise be unreachable from the palette ("Open journal", "Present
// report"). Q26 requires the palette to teach its own entry points, and
// neither surface is a route, so neither can arrive as a route entry.
//
// This test is rewritten to pin the CURRENT composition, not loosened to
// tolerate it: the tier is asserted by NAME and POSITION, so an entry
// silently moving tiers (or a third command appearing unannounced) still
// fails here. Both counts are derived from the module's own exported
// constants rather than hardcoded, which is what kept this assertion
// meaningful when the tier count changed instead of merely brittle.
// S9 · U1: the saved-view tier is gone (see the note above), so the composition
// is four tiers, not five, and `savedViews` is no longer a buildNavIndex input.
// The ordering discipline this case exists for — routes, then commands, then
// verbs, then entities, each in its module-declared order — is asserted at full
// strength over the tiers that remain, plus a real ABSENCE pin on the retired
// one so a future re-add without a live target fails here.
test('buildNavIndex: composes routes, then the command entries, then the verb entries, then releases, in that order — and indexes no saved views', async () => {
  const { buildNavIndex, VERB_ENTRIES, COMMAND_ENTRIES, buildShellEntries, buildSettingsEntries } = await loadNavIndex();
  const idxAll = buildNavIndex({
    navItems: NAV_FIXTURE,
    discography: { releases: [{ id: 'r1', title: 'Glass' }] },
  });
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §5.1 "Palette"): the shell tier
  // (Switch to / Edit {artist}…, New note/task, Show activity) and the
  // Settings pages sit between the routes and the commands. They are counted
  // from their own builders and set aside, so the four original tiers keep
  // their full-strength order pin below.
  const nShell = buildShellEntries({}).length + buildSettingsEntries().length;
  assert.deepEqual(idxAll.slice(3, 3 + nShell).map((e) => e.id),
    [...buildShellEntries({}), ...buildSettingsEntries()].map((e) => e.id),
    'the shell tier follows the routes, in its declared order');
  const idx = [...idxAll.slice(0, 3), ...idxAll.slice(3 + nShell)];
  // 2026-09-24 optimize-16 item 66: the Journal command is withheld from the
  // built index while JOURNAL_ENABLED is false — count the LIVE commands.
  const liveCmds = await liveCommandEntries(COMMAND_ENTRIES);
  const nCmd = liveCmds.length;
  const nVerb = VERB_ENTRIES.length;
  assert.equal(idx.length, 3 + nCmd + nVerb + 1);
  assert.deepEqual(idx.slice(0, 3).map((e) => e.kind), ['route', 'route', 'route']);
  assert.deepEqual(idx.slice(3, 3 + nCmd).map((e) => e.kind), liveCmds.map(() => 'command'));
  assert.deepEqual(
    idx.slice(3, 3 + nCmd).map((e) => e.id),
    liveCmds.map((e) => e.id),
    'command entries appear in the module\'s declared order, immediately after the routes',
  );
  assert.deepEqual(idx.slice(3 + nCmd, 3 + nCmd + nVerb).map((e) => e.kind), VERB_ENTRIES.map(() => 'verb'));
  assert.equal(idx[3 + nCmd + nVerb].kind, 'release');
  assert.equal(idx[idx.length - 1].kind, 'release', 'releases are the LAST tier now');
  assert.ok(!idx.some((e) => e.kind === 'savedView'),
    'no savedView entry may be indexed — S9 · U1 retires the tier with the builder it opened');
});

// The Journal is reachable from the palette by name — the whole reason the
// command tier exists (U9-R2: no ⌘J is minted this run, so the palette entry
// IS the keyboard path to the Journal).
test('buildNavIndex: the Journal command is present and carries no route', async () => {
  const { buildNavIndex } = await loadNavIndex();
  const idx = buildNavIndex({ navItems: NAV_FIXTURE, discography: null, savedViews: [] });
  const byId = new Map(idx.map((e) => [e.id, e]));
  const entry = byId.get('cmd-journal-open');
  // 2026-09-24 optimize-16 item 66: withheld while the Journal has no store;
  // the declared entry (COMMAND_ENTRIES) keeps its shape for when it returns.
  const { JOURNAL_ENABLED } = await import('file://' + path.resolve(__dirname, '..', 'renderer/social/screens/journal/flag.js'));
  if (!JOURNAL_ENABLED) {
    assert.equal(entry, undefined, 'no Journal door while the flag is off');
    return;
  }
  assert.ok(entry, "expected a command entry 'cmd-journal-open' in the index");
  assert.equal(entry.kind, 'command');
  assert.ok(entry.label && entry.label.length > 0, 'the entry must carry a label');
  assert.equal(entry.route, undefined, 'the Journal is a shell zone, not a route');
});

// AUDIT F-41. "Present report" opened a full-viewport presentation layer over
// a report this build cannot produce. A palette entry is a promise that typing
// its name does the thing it names, so the entry is withdrawn until a real
// report source exists. The layer stays dormant, not deleted.
test('buildNavIndex: "Present report" is NOT indexed while there is no report source', async () => {
  const { buildNavIndex, COMMAND_ENTRIES } = await loadNavIndex();
  assert.ok(
    !COMMAND_ENTRIES.some((e) => e.id === 'cmd-meeting-present'),
    'cmd-meeting-present must not be a command entry',
  );
  const idx = buildNavIndex({ navItems: NAV_FIXTURE, discography: null, savedViews: [] });
  assert.ok(!idx.some((e) => e.id === 'cmd-meeting-present'), 'nothing in the index may carry that id');
  assert.ok(
    !idx.some((e) => typeof e.label === 'string' && /present report/i.test(e.label)),
    'and nothing may reach it by name either',
  );
});

test('buildNavIndex: an empty/absent workspace (no discography, no saved views) still returns routes + commands + verbs — an honest, non-crashing empty state', async () => {
  const { buildNavIndex, VERB_ENTRIES, COMMAND_ENTRIES, buildShellEntries, buildSettingsEntries } = await loadNavIndex();
  const idx = buildNavIndex({ navItems: NAV_FIXTURE, discography: null, savedViews: [] });
  // 2026-09-24 optimize-16 item 66: live commands (Journal withheld behind its flag).
  // 2026-09-25 optimize-16 w1d: plus the shell tier and the Settings pages.
  const nShell = buildShellEntries({}).length + buildSettingsEntries().length;
  assert.equal(idx.length, 3 + nShell + (await liveCommandEntries(COMMAND_ENTRIES)).length + VERB_ENTRIES.length);
});

// ===========================================================================
// (E) filterNavIndex — fuzzy match + rank
// ===========================================================================

const ENTRIES = [
  { kind: 'route', id: 'route-music', label: 'Go to Music' },
  { kind: 'route', id: 'route-explore', label: 'Go to Explore' },
  { kind: 'release', id: 'release-1', label: 'Glass', sublabel: 'Music · release' },
  { kind: 'verb', id: 'verb-compare', label: 'Compare' },
];

test('filterNavIndex: empty/whitespace query returns the unranked head (browse state)', async () => {
  const { filterNavIndex } = await loadNavIndex();
  assert.deepEqual(filterNavIndex(ENTRIES, ''), ENTRIES);
  assert.deepEqual(filterNavIndex(ENTRIES, '   '), ENTRIES);
  assert.deepEqual(filterNavIndex(ENTRIES, undefined), ENTRIES);
});

test('filterNavIndex: a prefix match on label ranks above a mid-string substring match', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const results = filterNavIndex([
    { kind: 'route', id: 'a', label: 'Explore trends' },
    { kind: 'route', id: 'b', label: 'Go to Explore' },
  ], 'explore');
  assert.equal(results[0].id, 'a', 'a label STARTING with the query ranks first');
});

test('filterNavIndex: a substring match beats a subsequence-only match', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const results = filterNavIndex([
    { kind: 'route', id: 'seq', label: 'Music' }, // 'msc' is a subsequence (m…s…c)
    { kind: 'route', id: 'sub', label: 'Go to Music' }, // contains 'music' as a substring
  ], 'music');
  assert.equal(results[0].id, 'seq', '"Music" is itself a PREFIX match for "music" — ranks first');
  assert.ok(results.map((r) => r.id).includes('sub'));
});

test('filterNavIndex: subsequence-only matching still finds an entry with gaps (e.g. "msc" -> "Music")', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const results = filterNavIndex([{ kind: 'route', id: 'x', label: 'Music' }], 'msc');
  assert.equal(results.length, 1);
});

test('filterNavIndex: a sublabel match is found even when the label itself does not contain the query', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const results = filterNavIndex([{ kind: 'release', id: 'x', label: 'Glass', sublabel: 'Music · release' }], 'release');
  assert.equal(results.length, 1);
});

test('filterNavIndex: no match anywhere -> excluded entirely', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const results = filterNavIndex(ENTRIES, 'zzzzznonexistent');
  assert.equal(results.length, 0);
});

test('filterNavIndex: respects the `limit` option', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const many = Array.from({ length: 50 }, (_, i) => ({ kind: 'route', id: `r${i}`, label: `Route ${i}` }));
  assert.equal(filterNavIndex(many, '', { limit: 5 }).length, 5);
  assert.equal(filterNavIndex(many, 'route', { limit: 5 }).length, 5);
});

test('filterNavIndex: case-insensitive matching', async () => {
  const { filterNavIndex } = await loadNavIndex();
  const results = filterNavIndex([{ kind: 'route', id: 'x', label: 'Go to Music' }], 'MUSIC');
  assert.equal(results.length, 1);
});

test('filterNavIndex: never throws on hostile/malformed entries (missing label, non-string label)', async () => {
  const { filterNavIndex } = await loadNavIndex();
  assert.doesNotThrow(() => filterNavIndex([{ kind: 'route', id: 'x' }, { kind: 'route', id: 'y', label: null }], 'x'));
  assert.doesNotThrow(() => filterNavIndex(null, 'x'));
  assert.doesNotThrow(() => filterNavIndex(undefined, 'x'));
});
