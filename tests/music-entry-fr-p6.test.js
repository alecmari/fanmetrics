'use strict';

// tests/music-entry-fr-p6.test.js — FR-P6, the Music ENTRY CONTRACT
// (owner ruling, 2026-08-18; unit OSB1-FIX).
//
// FR-P6, verbatim: "EVERY entry to Music opens the release surface — last-viewed
// release if state carries one, else top-momentum via defaultRailReleaseId — and
// the catalog page is reachable ONLY via the back link within the current visit
// (an explicit in-visit choice flag, cleared on route leave and on artist switch;
// never persisted). No legacy frame may paint while the default release resolves."
//
// This file is the regression pin for the three OSB-1 verifier findings:
//   (a) RE-ENTRY REGRESSION — Music → other route → Music landed on the pre-port
//       Discography catalog and STAYED. Mechanism: applyRouteAndClearState clears
//       state.currentReleaseId on every navigation while state.musicSection
//       persists, so a visit that had opened a release came back with
//       section 'release' and no id, and the old loader guard
//       (`!currentReleaseId && musicSection === 'catalog'`) never fired.
//   (b) LEGACY FLASH — a fully-laid-out legacy catalog frame painted for ~280ms
//       on first entry, from a repaint landing after the loader had assigned
//       state.discography but before the default release's detail VM resolved.
//   (c) The claimed back-link stickiness mechanism did not exist.
//
// ── OSB1-FIX2 (FR-P3 amendment, documented) ────────────────────────────────
// Section 3 used to pin `state.musicSectionChoice`, a field written on every
// section switch and cleared on every entry — and READ NOWHERE. Pinning it
// pinned decoration: the flag could be deleted, or written with the wrong
// value, without a single assertion failing, while the stickiness it was
// credited with is produced by the unconditional entry decision plus the
// entry/in-place-reload split. The field is deleted this unit and its tests are
// rewritten to pin the BEHAVIOR (a back-link/xtab switch sticks for the rest of
// the visit, dies at the route leave, and dies on an artist switch) — strictly
// stronger, since the behavior assertions fail for every way the mechanism can
// break, including deleting it.
//
// Section 3 additionally pins the OSB1-FIX2 LEAK the verifier reproduced at
// both viewports: an in-visit xtab switch moved state.musicSection without
// moving state.musicSectionLast, so on the NEXT entry the stale section read as
// an outside seed and the Pitch Desk opened instead of the release surface
// (alternating, because the loader's finally re-snapshotted afterwards). The
// snapshot is now stamped by BOTH writers — the loader's finally AND
// _setMusicSection — so only a value written by something other than this
// screen can ever be honoured as a seed.
//
// Conventions mirror tests/music-screen.test.js exactly (node:test +
// node:assert/strict, ESM dynamic import via file:// URL, a globalThis.window
// stub for the IPC surface, pure HTML-string assertions).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}
const readRenderer = (rel) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', rel), 'utf8');

// ── The stub IPC surface ────────────────────────────────────────────────────
// Three real channels the Music loader reaches: discography.load (the catalog),
// discography.releaseDetail (the release the entry opens) and sync.load (the
// rail's capture dates). Everything else the loader may probe is absent, which
// every adapter already treats as "render the typed absent state".
//
// The catalog is deliberately ordered so that momentum rank ≠ array order:
// 'rel-mid' is listed FIRST but 'rel-top' has the larger weekly movement, so a
// test asserting the top-momentum pick cannot pass by accidentally taking
// releases[0].
function catalogRaw() {
  return {
    summary: [],
    sourceMix: [{ platformKey: 'spotify', total: 100000 }],
    releases: [
      { id: 'rel-mid', title: 'Middle', releaseType: 'single', releaseDate: '2026-01-01', total: 50000, week: 200, sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3, 4] },
      { id: 'rel-top', title: 'Top Momentum', releaseType: 'album', releaseDate: '2026-02-01', total: 90000, week: 9000, sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3, 4] },
      { id: 'rel-low', title: 'Low', releaseType: 'single', releaseDate: '2025-12-01', total: 10000, week: 5, sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3, 4] },
    ],
  };
}

function releaseDetailRaw(releaseId) {
  return {
    id: releaseId,
    title: `Title of ${releaseId}`,
    releaseDate: '2026-02-01',
    total: { total: 1000, week: 10, weekAnchorDate: '2026-08-10' },
    chart: { series: [{ platformKey: 'spotify', points: [1, 2, 3], measured: [true, true, true] }], xLabels: ['2026-08-01', '2026-08-08', '2026-08-15'] },
    table: [{ platformKey: 'spotify', total: 1000, week: 10 }],
  };
}

// Installs the stub and returns a call log. `opts.detailFor` may return null for
// a given id to model "the read model cannot answer for this release".
function installWindow(opts = {}) {
  const calls = { catalog: [], detail: [], sync: 0 };
  const detailFor = opts.detailFor || ((id) => releaseDetailRaw(id));
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async (accountId) => { calls.catalog.push(accountId); return catalogRaw(); },
          releaseDetail: async (accountId, releaseId) => {
            calls.detail.push({ accountId, releaseId });
            return detailFor(releaseId);
          },
        },
        sync: { load: async () => { calls.sync += 1; return { platforms: [{ platformKey: 'spotify', lastSyncedAt: '2026-08-17T00:00:00.000Z' }] }; } },
      },
    },
  };
  return calls;
}

// A state object shaped like the real shared app state at the moment the route
// loader runs. `discography: null` IS the route-leave signal the router preamble
// leaves behind (`if (state.route !== 'music') state.discography = null;`), so a
// null catalog VM here means "this load is an ENTRY"; a populated one means
// "this load is an in-place reload inside the visit".
function entryState(overrides = {}) {
  return {
    route: 'music',
    activeArtistId: 'artist-1',
    musicSection: 'catalog',
    musicSectionLast: null,
    musicLastReleaseId: null,
    musicVisitArtistId: null,
    musicEntryPending: false,
    currentReleaseId: null,
    discography: null,
    releaseDetailPage: null,
    musicRail: null,
    playlisting: null,
    playlistingArtistId: null,
    releaseDetail: null,
    ...overrides,
  };
}

// ── 1. The pick itself (pure) ───────────────────────────────────────────────

test('FR-P6 default pick: defaultRailReleaseId returns the TOP-MOMENTUM live release, not the catalog\'s array order', async () => {
  const { buildMusicRailVM, defaultRailReleaseId } = await import(rendererUrl('adapters/music-adapter.js'));
  const rail = buildMusicRailVM(
    {
      releases: catalogRaw().releases.map((r) => ({
        ...r,
        meta: '', totalNum: r.total, weekTone: 'pos', artworkUrl: null,
      })),
    },
    { platforms: [{ platformKey: 'spotify', lastSyncedAt: '2026-08-17T00:00:00.000Z' }] },
  );
  // 2026-09-25 optimize-16 w2a1 (u24): the rail lists every release (`all`);
  // `rows` holds only releases with a Spotify 7-day figure, which this
  // fixture (no Spotify readings) has none of, so the pick falls back to the
  // largest measured weekly gain — still never the catalog's array order.
  assert.ok(rail && Array.isArray(rail.all) && rail.all.length, 'fixture must produce rail rows');
  assert.notStrictEqual(rail.all[0].id, 'rel-top', 'the fixture is only meaningful if momentum order differs from array order');
  assert.strictEqual(defaultRailReleaseId(rail), 'rel-top', 'the artifact\'s own selId = byMomentum[0].id');
});

test('FR-P6 default pick: an empty rail yields null — never a fabricated id', async () => {
  const { defaultRailReleaseId } = await import(rendererUrl('adapters/music-adapter.js'));
  assert.strictEqual(defaultRailReleaseId(null), null);
  assert.strictEqual(defaultRailReleaseId({ rows: [], empty: [] }), null);
});

// ── 2. The entry rule ───────────────────────────────────────────────────────

test('FR-P6 entry rule: a FRESH ENTRY with no last-viewed release lands on the Catalog report (landing-on-release retired)', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  const calls = installWindow();
  try {
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 "Catalog landing" retired
    // the top-momentum default: a fresh entry lands on the Catalog report and
    // never auto-opens (or even reads) a release.
    const state = entryState();
    await load(state);
    assert.strictEqual(state.musicSection, 'catalog', 'the Catalog report is the landing');
    assert.strictEqual(state.currentReleaseId, null);
    assert.strictEqual(state.releaseDetailPage, null);
    assert.strictEqual(state.musicLastReleaseId, null);
    assert.strictEqual(calls.detail.length, 0, 'no release detail is read on a plain landing');
  } finally { delete globalThis.window; }
});

test('FR-P6 entry rule (finding (a)): RE-ENTRY with section stuck at \'release\' and the id cleared still opens the release surface — never the legacy catalog', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // The exact post-navigation shape the router leaves behind: musicSection
    // persists (applyRouteAndClearState does not clear it), currentReleaseId is
    // cleared (it does clear that), state.discography is nulled on route-leave.
    const state = entryState({
      musicSection: 'release',
      musicSectionLast: 'release',
      musicLastReleaseId: 'rel-low',
      currentReleaseId: null,
      discography: null,
    });
    await load(state);
    assert.strictEqual(state.musicSection, 'release');
    assert.strictEqual(state.currentReleaseId, 'rel-low', 'the LAST-VIEWED release wins over the top-momentum default');
    assert.ok(state.releaseDetailPage);
  } finally { delete globalThis.window; }
});

test('FR-P6 entry rule: an entry that already seeded a release (a release deep link) opens THAT release and never re-fetches it', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  const calls = installWindow();
  try {
    const state = entryState({ currentReleaseId: 'rel-low', musicSection: 'release', musicLastReleaseId: 'rel-top' });
    await load(state);
    assert.strictEqual(state.currentReleaseId, 'rel-low', 'the seeded release outranks the last-viewed one');
    assert.strictEqual(state.musicSection, 'release');
    const forLow = calls.detail.filter((c) => c.releaseId === 'rel-low');
    assert.strictEqual(forLow.length, 1, 'the VM the first fetch already produced must be reused, not fetched twice');
  } finally { delete globalThis.window; }
});

test('FR-P6 entry rule: a release the detail read model cannot answer for lands on the catalog honestly — never an empty Release pane', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow({ detailFor: () => null });
  try {
    const state = entryState();
    await load(state);
    assert.strictEqual(state.musicSection, 'catalog');
    assert.strictEqual(state.currentReleaseId, null, 'never keep pointing at an id the read model refused');
    assert.strictEqual(state.releaseDetailPage, null);
  } finally { delete globalThis.window; }
});

test('FR-P6 entry rule: an ARTIST SWITCH re-decides — the previous artist\'s release id and last-viewed id are both dropped', async () => {
  const { load, actions } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 retired landing-on-release (no top-momentum default);
    // this session last viewed rel-low, which an entry still reopens.
    const state = entryState({ musicLastReleaseId: 'rel-low' });
    await load(state);
    assert.strictEqual(state.currentReleaseId, 'rel-low');
    assert.strictEqual(state.musicVisitArtistId, 'artist-1');

    // The user is sitting on the catalog page by an in-visit back-link choice —
    // the state that must NOT survive the switch (OSB1-FIX2: asserted through
    // the behavior, not through a flag nothing reads).
    state._render = () => {};
    actions['music-section-set']({ getAttribute: (n) => (n === 'data-value' ? 'catalog' : null) }, state);
    assert.strictEqual(state.musicSection, 'catalog');

    // Switch artist WITHOUT leaving the route: state.discography survives (the
    // router preamble only nulls it on route-leave), so only the artist-change
    // signal can trigger the re-decision.
    state.activeArtistId = 'artist-2';
    await load(state);
    // 2026-09-25 optimize-16 w2a1i: no default pick any more — the new
    // artist lands on their Catalog report, never on the old artist's release.
    assert.strictEqual(state.musicSection, 'catalog', 'an artist switch is an entry: it lands on the new artist\'s Catalog report');
    assert.strictEqual(state.currentReleaseId, null, 'the previous artist\'s release id is dropped');
    assert.strictEqual(state.musicLastReleaseId, null, 'and so is their last-viewed id');
    assert.strictEqual(state.musicVisitArtistId, 'artist-2');
  } finally { delete globalThis.window; }
});

test('FR-P6 entry rule: an entry that EXPLICITLY asks for Pitching (a rehome deep link / history restore) is honoured, not overridden', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // musicSectionLast is what THIS screen last settled on; musicSection differs
    // because an outside seed wrote it between visits. That difference is the
    // only signal distinguishing an explicit ask from a stale leftover.
    const state = entryState({ musicSection: 'pitching', musicSectionLast: 'release' });
    await load(state);
    assert.strictEqual(state.musicSection, 'pitching');
    assert.strictEqual(state.musicEntryPending, false);
  } finally { delete globalThis.window; }
});

// ── 3. In-visit section switching (behavior, not a flag) ───────────────────
// OSB1-FIX2: these pin what the user experiences — the switch takes effect,
// sticks for the visit, dies at the route leave — plus the one piece of
// internal state that MUST move with it (musicSectionLast, the snapshot that
// keeps an in-visit switch from masquerading as an outside seed next entry).

test('FR-P6 switch: all three doors (back link, xtabs, subbar) change the section AND advance the visit snapshot — one helper, three doors', async () => {
  const { actions, routeActions } = await import(rendererUrl('screens/music/handlers.js'));
  const base = () => ({ musicSection: 'release', musicSectionLast: 'release', currentReleaseId: 'rel-top', playlisting: {}, activeArtistId: 'a1', _render: () => {} });

  const viaBackLink = base();
  actions['music-section-set']({ getAttribute: (n) => (n === 'data-value' ? 'catalog' : null) }, viaBackLink);
  assert.strictEqual(viaBackLink.musicSection, 'catalog', 'the back link is the ruled door to the catalog page');
  assert.strictEqual(viaBackLink.musicSectionLast, 'catalog', 'and the snapshot moves with it, so the next entry cannot read it as a seed');

  const viaXtabs = base();
  actions['music-subnav-select']({ getAttribute: (n) => (n === 'data-value' ? 'pitching' : null) }, viaXtabs, 'click');
  assert.strictEqual(viaXtabs.musicSection, 'pitching');
  assert.strictEqual(viaXtabs.musicSectionLast, 'pitching');

  const viaSubbar = base();
  routeActions['subbar-select']({ dataset: { segment: 'catalog' } }, viaSubbar, 'click');
  assert.strictEqual(viaSubbar.musicSection, 'catalog');
  assert.strictEqual(viaSubbar.musicSectionLast, 'catalog');

  // A rejected switch (unknown section id, or the Release pill with no release
  // open) must move NEITHER field — otherwise the snapshot could drift away
  // from the section actually on screen.
  const rejected = base();
  rejected.currentReleaseId = null;
  routeActions['subbar-select']({ dataset: { segment: 'release' } }, rejected, 'click');
  assert.strictEqual(rejected.musicSection, 'release');
  assert.strictEqual(rejected.musicSectionLast, 'release');
  actions['music-section-set']({ getAttribute: () => 'not-a-section' }, rejected);
  assert.strictEqual(rejected.musicSectionLast, 'release');
});

test('FR-P6 switch: the catalog choice STICKS for the rest of the visit (an in-place reload never re-decides)', async () => {
  const { load, actions } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 retired landing-on-release (no top-momentum default);
    // this session last viewed rel-top, which an entry still reopens.
    const state = entryState({ musicLastReleaseId: 'rel-top' });
    await load(state);
    assert.strictEqual(state.musicSection, 'release');

    // The user asks for the catalog page, in-visit.
    state._render = () => {};
    actions['music-section-set']({ getAttribute: (n) => (n === 'data-value' ? 'catalog' : null) }, state);
    assert.strictEqual(state.musicSection, 'catalog');

    // An in-place reload (a sort change, a filter, an activity-driven refresh):
    // state.discography is still populated, so this is NOT an entry.
    await load(state);
    assert.strictEqual(state.musicSection, 'catalog', 'the catalog must not be yanked away mid-visit');
    assert.strictEqual(state.musicEntryPending, false, 'an in-place reload raises no skeleton — S5-FIX-2 stale-while-revalidate stays intact');
  } finally { delete globalThis.window; }
});

test('FR-P6 switch: the catalog choice does NOT survive a route leave — the next entry opens the release surface again (finding (c))', async () => {
  const { load, actions } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 retired landing-on-release (no top-momentum default);
    // this session last viewed rel-top, which an entry still reopens.
    const state = entryState({ musicLastReleaseId: 'rel-top' });
    await load(state);
    state._render = () => {};
    actions['music-section-set']({ getAttribute: (n) => (n === 'data-value' ? 'catalog' : null) }, state);
    assert.strictEqual(state.musicSection, 'catalog');

    // Leave the route. The router preamble's own effects, verbatim:
    state.discography = null;
    state.releaseDetailPage = null;
    state.currentReleaseId = null;

    await load(state);
    assert.strictEqual(state.musicSection, 'release', 'the catalog is reachable ONLY via the back link within the current visit');
  } finally { delete globalThis.window; }
});

test('OSB1-FIX2 (the leak): an in-visit PITCHING switch never survives a route leave — TWO consecutive re-entries both open the release surface', async () => {
  const { load, actions } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 retired landing-on-release (no top-momentum default);
    // this session last viewed rel-top, which an entry still reopens.
    const state = entryState({ musicLastReleaseId: 'rel-top' });
    state._render = () => {};

    // The exact verifier path, run twice consecutively. Before the fix the
    // FIRST re-entry landed on the Pitch Desk and the second landed correctly
    // (alternating), because only the loader's finally snapshotted the section.
    for (const pass of [1, 2]) {
      await load(state);
      assert.strictEqual(state.musicSection, 'release', `entry ${pass}: every entry opens the release surface`);

      // In-body Pitching xtab, inside the visit.
      actions['music-subnav-select']({ getAttribute: (n) => (n === 'data-value' ? 'pitching' : null) }, state, 'click');
      assert.strictEqual(state.musicSection, 'pitching', `entry ${pass}: the xtab switch is honoured in-visit`);

      // Route away (the router preamble's own effects, verbatim) — note that
      // musicSection is deliberately NOT cleared, which is what made the stale
      // value readable as a seed.
      state.discography = null;
      state.releaseDetailPage = null;
      state.playlisting = null;
      state.currentReleaseId = null;
    }

    await load(state);
    assert.strictEqual(state.musicSection, 'release', 'no alternating: the third entry opens the release surface too');
    assert.strictEqual(state.currentReleaseId, 'rel-top');
  } finally { delete globalThis.window; }
});

test('OSB1-FIX2: a GENUINE pitching seed written between visits is still honoured after a visit that ended on the release surface', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 retired landing-on-release (no top-momentum default);
    // this session last viewed rel-top, which an entry still reopens.
    const state = entryState({ musicLastReleaseId: 'rel-top' });
    await load(state);
    assert.strictEqual(state.musicSection, 'release');

    // Route leave, then an outside seed (the notification bell's
    // data-section="pitching" afterClear hook / the playlisting→music rehome).
    state.discography = null;
    state.releaseDetailPage = null;
    state.currentReleaseId = null;
    state.musicSection = 'pitching';

    await load(state);
    assert.strictEqual(state.musicSection, 'pitching', 'an explicit ask is not a default and is honoured as asked');
    assert.strictEqual(state.musicEntryPending, false);
  } finally { delete globalThis.window; }
});

test('OSB1-FIX2: musicSectionChoice is GONE — the dead field is deleted from the screen, not just unread', () => {
  for (const rel of ['screens/music/handlers.js', 'screens/music/index.js', 'screens/music/view.js', 'state/index.js']) {
    const src = readRenderer(rel);
    // Prose in the removal notes names the retired field; a live reference is an
    // assignment or a property read.
    assert.ok(!/(?:state|ctx)\.musicSectionChoice/.test(src), `${rel} must carry no live musicSectionChoice reference`);
    assert.ok(!/musicSectionChoice\s*:/.test(src), `${rel} must not re-declare musicSectionChoice`);
  }
});

test('FR-P6: nothing persists the entry fields — only sa_route and sa_artist are ever written', () => {
  const src = readRenderer('state/index.js');
  for (const field of ['musicLastReleaseId', 'musicEntryPending', 'musicVisitArtistId', 'musicSectionLast']) {
    assert.ok(!src.includes(field), `${field} must never appear in the persistence module`);
  }
  const idx = readRenderer('screens/music/index.js');
  assert.ok(/musicSectionLast:\s*null/.test(idx), 'the visit-scoped fields are declared in the screen\'s own stateInit');
  assert.ok(/musicLastReleaseId:\s*null/.test(idx));
  assert.ok(/musicEntryPending:\s*false/.test(idx));
});

test('FR-P6 entry rule: a visit holding ANY Music VM is underway — a null catalog (channel down) must not make every in-place reload look like an entry', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  // The catalog channel is down for this artist, so state.discography can never
  // become truthy; the user is on the Pitch Desk with its own VM in hand.
  globalThis.window.api.v2.discography.load = async () => null;
  try {
    const state = entryState({
      musicSection: 'pitching',
      musicSectionLast: 'pitching',
      musicVisitArtistId: 'artist-1',
      playlisting: { summary: [], funnel: null, filters: { statuses: [], platforms: [] }, submissions: [] },
      playlistingArtistId: 'artist-1',
    });
    await load(state);
    assert.strictEqual(state.musicEntryPending, false, 'an in-place reload mid-visit must never raise the skeleton');
    assert.strictEqual(state.musicSection, 'pitching', 'nor yank the section the user is working in');
  } finally { delete globalThis.window; }
});

// ── 4. No legacy frame while the entry decides (finding (b)) ────────────────

test('FR-P6 ordering: musicEntryPending is raised SYNCHRONOUSLY, before the loader\'s first await, and lowered when the decision commits', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    const state = entryState();
    const p = load(state);
    assert.strictEqual(state.musicEntryPending, true, 'the flag must be up before any repaint can land mid-load');
    await p;
    assert.strictEqual(state.musicEntryPending, false);
  } finally { delete globalThis.window; }
});

test('FR-P6 ordering: the flag is lowered on EVERY exit path — the no-artist branch and a rejecting loader both leave the screen renderable', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    const noArtist = entryState({ activeArtistId: null });
    await load(noArtist);
    assert.strictEqual(noArtist.musicEntryPending, false);
  } finally { delete globalThis.window; }

  installWindow();
  globalThis.window.api.v2.discography.load = async () => { throw new Error('channel down'); };
  try {
    const state = entryState();
    // SUPERSEDED (Wave 2, live-QA bug 8): this row used to assert that a
    // refused catalog read REJECTS the loader. That rejection was the bug —
    // it skipped everything after the Promise.all, including the commit of
    // the release-detail read running in the same batch, which is how a rail
    // click could move the selection while the pane kept the previous
    // release's numbers. The catalog read is typed now (handlers.js's
    // _readCatalog), so the loader resolves and records the refusal.
    //
    // What this row was WRITTEN to protect is unchanged and still asserted:
    // a failed catalog read never strands the screen on its skeleton.
    await load(state);
    assert.strictEqual(state.musicEntryPending, false, 'a failed load must never strand the screen on its skeleton');
    assert.ok(state.discographyError, 'and the failure is recorded rather than thrown away');
    assert.strictEqual(state.discographyError.kind, 'read-rejected');
  } finally { delete globalThis.window; }
});

test('FR-P6 ordering (render-level): while the entry decides, the route renders the ported skeleton — no .mc-grid and no .cat-measure, even with a populated catalog VM in hand', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  // The exact mid-load shape finding (b) measured: the loader has ALREADY
  // assigned state.discography (so the old `routeLoading && !sectionVm` guard
  // reads healthy) while the default release's detail VM is still in flight.
  const ctx = {
    musicEntryPending: true,
    routeLoading: true,
    musicSection: 'catalog',
    discography: {
      summary: [], sourceMix: [],
      releases: [{ id: 'rel-top', title: 'Top Momentum', meta: 'Album · 2026', total: '90,000', totalNum: 90000, week: '+1%', weekTone: 'pos', sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3], artworkUrl: null }],
    },
    releaseDetailPage: null,
    currentReleaseId: null,
    musicRail: null,
    mediaCache: {},
  };
  const html = renderMusicView(null, ctx);
  assert.ok(!html.includes('mc-grid'), 'the legacy momentum-cards grid must never lay out during an entry');
  assert.ok(!html.includes('cat-measure'), 'the legacy discography masthead/body must never lay out during an entry');
  assert.ok(!html.includes('mc-toolbar'), 'nor the legacy Cards/Compact toolbar');
  // 2026-09-25 optimize-16 w2a1 (u24): the catalog body is the Catalog report now.
  assert.ok(!html.includes('class="catr"'), 'nor the Catalog report');

  // And the SAME ctx with the flag lowered is genuinely capable of rendering
  // that legacy body — otherwise this test would pass for the wrong reason.
  const unguarded = renderMusicView(null, { ...ctx, musicEntryPending: false, routeLoading: false });
  assert.ok(unguarded.includes('class="catr"'),
    'neutering probe: with the flag down this exact ctx DOES render the catalog body, so the assertions above are load-bearing');
});

// ── 5. One cache-protocol owner (the declared duplication is collapsed) ─────

test('OSB1-FIX: the Music screen no longer carries a second copy of ensureCovers, and app.js\'s music cover branch is no longer gated on musicSection', () => {
  const handlers = readRenderer('screens/music/handlers.js');
  assert.ok(!/function\s+_warmRailCovers/.test(handlers), 'the duplicated cover warmer must be deleted, not merely unused');
  // An assignment, not a mention: the collapse note above _releaseDetailOpts
  // names the deleted timer in prose, which is documentation, not a live timer.
  assert.ok(!/_railCoverRepaintTimer\s*=/.test(handlers), 'and with it the second debounced repaint timer that fired mid-load');
  assert.ok(!/window\.api\?\.media\?\.cover/.test(handlers), 'the media:cover proxy has exactly one renderer-side caller');

  const app = readRenderer('app.js');
  const branch = app.match(/state\.route === 'music' && state\.discography[^\n]*\n/);
  assert.ok(branch, 'app.js keeps a music branch in _currentRouteCoverUrls');
  assert.ok(!/state\.route === 'music' && state\.musicSection === 'catalog'/.test(app),
    'the musicSection gate is removed — the rail draws in every section');
  assert.ok(!/state\.route === 'music' && state\.musicSection === 'release'/.test(app),
    'and the release-cover source is unioned rather than chained behind it');
  assert.ok(/state\.route === 'music' && state\.releaseDetailPage && state\.releaseDetailPage\.artworkUrl/.test(app),
    'the open release\'s own cover is still warmed');
});
