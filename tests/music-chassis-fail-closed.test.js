'use strict';

// tests/music-chassis-fail-closed.test.js — UNIT U2.1 (audit F-04, F-27, F-34).
//
// Three defects, all of them the same shape: the Music screen answering a
// FAILURE with something that looks like a fact.
//
//   F-04  A rejected release-detail read was collapsed to `null` by
//         `.catch(() => null)`, which is also what the adapter returns for a
//         release that genuinely is not in the catalog. The entry decision
//         then cleared both release ids and dropped the user on Catalog — a
//         channel blip presented as "that release does not exist", with no
//         error, no retry and no way to tell the two apart.
//   F-27  Back/Forward restored `state.musicSection` but never stamped
//         `state.musicSectionSeed`, so the restore leaned on the loader's
//         fallback value-diff heuristic — which is blind to a restore asking
//         for the SAME section the visit already left off on. Back onto a
//         Music visit left on Pitching silently opened Release instead.
//   F-34  The pitch pager's NEXT was a no-op on every page: the handler read
//         `ctx.musicPitch.pages`, but a delegated handler's `ctx` IS the
//         shared state object and `musicPitch` is only ever assigned on the
//         RENDER ctx. `pages` fell back to 1, the step always computed page 0,
//         and the "no change" guard returned. The pager advertised 1 / 5 while
//         rows 11+ were unreachable.
//
// Plus the CHASSIS INVARIANT the F-04 fix required: renderMusicView used to
// early-`return` a bare `<div class="page">` skeleton with no `.mus-chassis`
// and no `.mus-rail`, so the route had two different page geometries and the
// error state had nowhere to live. Every settled render now emits the frame.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}

// ── Shared harness (same shape as tests/music-section-seed.test.js) ─────────

function catalogRaw() {
  return {
    summary: [],
    sourceMix: [{ platformKey: 'spotify', total: 100000 }],
    releases: [
      { id: 'rel-top', title: 'Top Momentum', releaseType: 'album', releaseDate: '2026-02-01', total: 90000, week: 9000, sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3, 4] },
    ],
  };
}

function releaseDetailRaw(releaseId) {
  return {
    id: releaseId,
    title: `Title of ${releaseId}`,
    releaseDate: '2026-02-01',
    total: { total: 1000, week: 10, weekAnchorDate: '2026-08-10' },
    chart: { series: [{ platformKey: 'spotify', points: [1, 2, 3], measured: [true, true, true] }], xLabels: ['2026-08-01'] },
    table: [{ platformKey: 'spotify', total: 1000, week: 10 }],
  };
}

// `releaseDetail` is overridable per test — that one channel is the whole
// point of F-04, so each case installs its own resolve/throw behaviour.
function installWindow(releaseDetail) {
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async () => catalogRaw(),
          releaseDetail: releaseDetail || (async (accountId, releaseId) => releaseDetailRaw(releaseId)),
        },
        sync: { load: async () => ({ platforms: [{ platformKey: 'spotify', lastSyncedAt: '2026-08-17T00:00:00.000Z' }] }) },
        playlisting: { load: async () => ({ submissions: [] }) },
        notifications: { loadCallouts: async () => ({ events: [] }) },
        pitchRoi: { load: async () => null },
      },
    },
  };
}

function entryState(overrides = {}) {
  return {
    route: 'music',
    activeArtistId: 'artist-1',
    musicSection: 'catalog',
    musicSectionLast: null,
    musicSectionSeed: false,
    musicLastReleaseId: null,
    musicVisitArtistId: null,
    musicEntryPending: false,
    musicReleaseRetry: false,
    currentReleaseId: null,
    discography: null,
    releaseDetailPage: null,
    releaseDetailError: null,
    musicRail: null,
    playlisting: null,
    playlistingArtistId: null,
    releaseDetail: null,
    ...overrides,
  };
}

// ════════════════════════════════════════════════════════════════════════════
// F-04 — a refused read is a refusal, not an absence
// ════════════════════════════════════════════════════════════════════════════

test('F-04: a REJECTED release-detail read keeps the Release surface, keeps currentReleaseId, and records a typed error', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow(async () => { throw new Error('release channel down'); });
  try {
    const state = entryState({ currentReleaseId: 'rel-top' });
    await load(state);

    assert.strictEqual(state.currentReleaseId, 'rel-top',
      'a failed read is not evidence the release is gone — the id the user is pointing at is left alone');
    assert.strictEqual(state.musicSection, 'release',
      'the Release surface stays selected; bouncing to Catalog is the false-absence bug');
    assert.strictEqual(state.releaseDetailPage, null,
      'there is no VM, so none is shown — the error carries the explanation instead');
    assert.ok(state.releaseDetailError, 'the failure is RECORDED, not swallowed');
    assert.strictEqual(state.releaseDetailError.kind, 'read-rejected',
      'typed, so the view can tell a refusal from an absence without guessing');
    assert.strictEqual(state.releaseDetailError.releaseId, 'rel-top');
    assert.match(String(state.releaseDetailError.message), /release channel down/,
      'the underlying reason is carried, not replaced by a generic string');
  } finally { delete globalThis.window; }
});

test('F-04: a RESOLVED-NULL release-detail read still falls back to Catalog — the genuine-absence branch is preserved exactly', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow(async () => null);
  try {
    const state = entryState({ currentReleaseId: 'rel-top' });
    await load(state);

    assert.strictEqual(state.musicSection, 'catalog',
      'a release this catalog does not hold still lands on Catalog, exactly as before this unit');
    assert.strictEqual(state.currentReleaseId, null);
    assert.strictEqual(state.musicLastReleaseId, null);
    assert.strictEqual(state.releaseDetailPage, null);
    assert.strictEqual(state.releaseDetailError, null,
      'an absence is not an error — nothing is reported as a failure that was not one');
  } finally { delete globalThis.window; }
});

test('F-04: the typed error is decided fresh by every load — a recovered read clears it', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  let down = true;
  installWindow(async (accountId, releaseId) => {
    if (down) throw new Error('release channel down');
    return releaseDetailRaw(releaseId);
  });
  try {
    const state = entryState({ currentReleaseId: 'rel-top' });
    await load(state);
    assert.ok(state.releaseDetailError, 'precondition: the first read failed');

    // The Retry action's one-shot marker is what lets a visit already underway
    // re-run the entry decision (and therefore the read) at all.
    down = false;
    state.musicReleaseRetry = true;
    await load(state);

    assert.strictEqual(state.releaseDetailError, null, 'a successful re-read clears the error');
    assert.strictEqual(state.musicReleaseRetry, false, 'the retry marker is consumed in the pass that reads it');
    assert.ok(state.releaseDetailPage, 'and the real VM is now on screen');
    assert.strictEqual(state.musicSection, 'release');
  } finally { delete globalThis.window; }
});

test('F-04: the retry action sets the one-shot marker and re-runs the LOAD, not just a repaint', async () => {
  const { actions } = await import(rendererUrl('screens/music/handlers.js'));
  const handler = actions['music-release-retry'];
  assert.strictEqual(typeof handler, 'function', "'music-release-retry' is a registered delegated action");

  let loads = 0;
  const ctx = { musicReleaseRetry: false, _rerenderWithLoad: async () => { loads += 1; } };
  handler({ dataset: {} }, ctx, 'click');
  assert.strictEqual(ctx.musicReleaseRetry, true);
  assert.strictEqual(loads, 1, 'a re-render from current state would only redraw the same error');

  // Non-click events are ignored, like every other delegated action here.
  const ignored = { musicReleaseRetry: false, _rerenderWithLoad: async () => { loads += 1; } };
  handler({ dataset: {} }, ignored, 'change');
  assert.strictEqual(ignored.musicReleaseRetry, false);
  assert.strictEqual(loads, 1);
});

test('F-04 (render): the refused read renders the typed section error, with its retry, inside the Music chassis', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  const html = renderMusicView(null, {
    musicSection: 'release',
    musicEntryPending: false,
    routeLoading: false,
    currentReleaseId: 'rel-top',
    releaseDetailPage: null,
    releaseDetailError: { releaseId: 'rel-top', kind: 'read-rejected', message: 'release channel down' },
    discography: null,
    musicRail: null,
    mediaCache: {},
  });

  assert.ok(html.includes('class="page mus-chassis"'), 'the error renders INSIDE the chassis');
  assert.ok(html.includes('class="mus-rail"'), 'the rail stays live — the catalog did not fail');
  assert.ok(html.includes('absence--section-error'),
    'the shared typed section-error state, not a hand-rolled card');
  assert.ok(html.includes('data-action="music-release-retry"'),
    'a real delegated retry, not a dead button');
  assert.ok(!/onclick=/i.test(html), 'no inline handlers');
  assert.ok(!/Something went wrong/i.test(html),
    'the copy must name what failed and what to do, never the generic apology');
  assert.ok(/could not be read/i.test(html) && /rel-top/.test(html),
    'it names the release whose read failed');
});

// ════════════════════════════════════════════════════════════════════════════
// The chassis invariant — one page geometry for the whole route
// ════════════════════════════════════════════════════════════════════════════

test('CHASSIS INVARIANT: .mus-chassis and .mus-rail are emitted by EVERY settled render of this route', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));

  const base = {
    musicEntryPending: false,
    routeLoading: false,
    musicSection: 'catalog',
    discography: null,
    releaseDetailPage: null,
    releaseDetailError: null,
    currentReleaseId: null,
    musicRail: null,
    playlisting: null,
    mediaCache: {},
  };
  const populatedCatalog = {
    summary: [], sourceMix: [],
    releases: [{ id: 'rel-top', title: 'Top Momentum', meta: 'Album · 2026', total: '90,000', totalNum: 90000, week: '+1%', weekTone: 'pos', sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3], artworkUrl: null }],
  };

  // The populated-Pitching case uses a REAL playlisting VM (built by the
  // section's own adapter off the stub channel) rather than a hand-made
  // object: that view reads deep into the VM's filter vocabulary, and a
  // hand-made stand-in would only prove the test author's imagination.
  installWindow();
  let realPlaylisting;
  try {
    const { loadPlaylistingVM } = await import(rendererUrl('screens/music/pitching/adapter.js'));
    realPlaylisting = await loadPlaylistingVM('artist-1');
  } finally { delete globalThis.window; }

  const cases = [
    ['entry pending (FR-P6 skeleton)', { ...base, musicEntryPending: true, routeLoading: true, discography: populatedCatalog }],
    ['route loading with no section vm', { ...base, routeLoading: true }],
    ['release read refused', { ...base, musicSection: 'release', currentReleaseId: 'rel-top', releaseDetailError: { releaseId: 'rel-top', kind: 'read-rejected', message: 'down' } }],
    ['empty catalog', { ...base, discography: { summary: [], sourceMix: [], releases: [] } }],
    ['populated catalog', { ...base, discography: populatedCatalog }],
    ['pitching, vm not yet loaded', { ...base, musicSection: 'pitching' }],
    ['pitching, populated', { ...base, musicSection: 'pitching', playlisting: realPlaylisting }],
  ];

  for (const [label, ctx] of cases) {
    const html = renderMusicView(null, ctx);
    assert.ok(html.includes('class="page mus-chassis"'), `${label}: emits .mus-chassis`);
    assert.ok(html.includes('class="mus-rail"'), `${label}: emits .mus-rail`);
    assert.ok(html.includes('data-panes="1"'), `${label}: keeps the pane-scroll marker`);
  }
});

// ════════════════════════════════════════════════════════════════════════════
// F-27 — a history restore is an explicit ask
// ════════════════════════════════════════════════════════════════════════════

function historyCtx(overrides = {}) {
  return {
    route: 'today',
    notice: null,
    drillStack: [],
    activity: { open: false, data: null, loading: false },
    ...overrides,
  };
}

test('F-27: a Back onto a music entry stamps musicSectionSeed alongside musicSection, at the moment rerenderWithLoad runs', async () => {
  const { historyBack } = await import(rendererUrl('router/index.js'));
  const seen = [];
  const ctx = historyCtx({
    route: 'today',
    musicSection: 'pitching',
    musicSectionSeed: false,
    routeHistory: {
      stack: [{ route: 'music', section: 'pitching' }, { route: 'today', section: null }],
      index: 1,
    },
  });
  await historyBack(ctx, {
    rerenderWithLoad: async () => {
      seen.push({ section: ctx.musicSection, seed: ctx.musicSectionSeed });
    },
  });
  assert.strictEqual(seen.length, 1, 'the restore re-loads exactly once');
  assert.strictEqual(seen[0].section, 'pitching', 'the section is restored');
  assert.strictEqual(seen[0].seed, true,
    'and the marker is up BEFORE the loader reads it — a restore is an explicit ask');
});

test('F-27: Forward stamps the marker the same way, and a non-music entry never does', async () => {
  const { historyForward } = await import(rendererUrl('router/index.js'));

  const music = historyCtx({
    route: 'today',
    musicSection: 'catalog',
    musicSectionSeed: false,
    routeHistory: {
      stack: [{ route: 'today', section: null }, { route: 'music', section: 'pitching' }],
      index: 0,
    },
  });
  const musicSeen = [];
  await historyForward(music, {
    rerenderWithLoad: async () => { musicSeen.push({ section: music.musicSection, seed: music.musicSectionSeed }); },
  });
  assert.deepStrictEqual(musicSeen, [{ section: 'pitching', seed: true }]);

  // The marker is Music's own field and Music's loader is its only consumer:
  // a settings restore must not start inventing one.
  const settings = historyCtx({
    route: 'today',
    musicSectionSeed: false,
    routeHistory: {
      stack: [{ route: 'today', section: null }, { route: 'settings', section: 'general' }],
      index: 0,
    },
  });
  await historyForward(settings, { rerenderWithLoad: async () => {} });
  assert.strictEqual(settings.musicSectionSeed, false,
    'no other route writes Music\'s marker');
  assert.strictEqual(settings.settingsSection, 'general', 'that route\'s own section still restores');
});

test('F-27 (end to end): after a Back restore, the Music loader opens Pitching — not FR-P6\'s default release surface', async () => {
  const { historyBack } = await import(rendererUrl('router/index.js'));
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // The exact losing shape: the visit had already switched to Pitching
    // in-body, so musicSection === musicSectionLast === 'pitching' and the
    // loader's value-diff heuristic reads "nothing new".
    const state = entryState({
      route: 'today',
      musicSection: 'pitching',
      musicSectionLast: 'pitching',
      musicSectionSeed: false,
    });
    state.notice = null;
    state.drillStack = [];
    state.activity = { open: false, data: null, loading: false };
    state.routeHistory = {
      stack: [{ route: 'music', section: 'pitching' }, { route: 'today', section: null }],
      index: 1,
    };

    await historyBack(state, { rerenderWithLoad: async () => { await load(state); } });

    assert.strictEqual(state.route, 'music');
    assert.strictEqual(state.musicSection, 'pitching',
      'the restored section survives the entry decision');
    assert.ok(state.playlisting, 'and the Pitching VM actually loaded');
    assert.strictEqual(state.musicSectionSeed, false, 'the marker is consumed, never left behind');
  } finally { delete globalThis.window; }
});

// ════════════════════════════════════════════════════════════════════════════
// F-34 — the pitch pager actually pages
// ════════════════════════════════════════════════════════════════════════════

const PITCH_RELEASE = { id: 'rel-top', title: 'Top Momentum', artworkUrl: null, members: [] };

async function pitchFixture(count) {
  const { trackKey } = await import(rendererUrl('adapters/title-key.js'));
  const key = trackKey(PITCH_RELEASE.title);
  const submissions = [];
  for (let i = 0; i < count; i += 1) {
    submissions.push({
      id: `sub-${i}`,
      trackKey: key,
      track: PITCH_RELEASE.title,
      platformKey: 'submithub',
      platformName: 'SubmitHub',
      // Descending dates so the adapter's newest-first sort is deterministic.
      datePitched: `2026-08-${String(46 - i).padStart(2, '0')}`,
      dateResolved: null,
      playlist: `Playlist ${i}`,
      curator: `Curator ${i}`,
      statusKey: 'accepted',
      creditsNum: 1,
    });
  }
  return { submissions };
}

test('F-34 (root cause): nothing in the tree ever writes state.musicPitch — the old handler read a key that is only on the render ctx', async () => {
  const fs = require('fs');
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) files.push(p);
    }
  };
  walk(path.join(ROOT, 'renderer', 'social'));
  const writers = files.filter((f) => /state\.musicPitch\s*=/.test(fs.readFileSync(f, 'utf8')));
  assert.deepStrictEqual(writers, [],
    'state.musicPitch has no writer, so the pager can never read its page count off state');
});

test('F-34: 46 release-scoped submissions page 10/10/10/10/6 through the REAL music-pitch-page handler, covering every row exactly once', async () => {
  const { actions } = await import(rendererUrl('screens/music/handlers.js'));
  const { buildMusicPitchVM, pickPitchRelease } = await import(rendererUrl('adapters/music-pitch-adapter.js'));
  const next = actions['music-pitch-page'];

  const state = {
    playlisting: await pitchFixture(46),
    currentReleaseId: PITCH_RELEASE.id,
    releaseDetailPage: { id: PITCH_RELEASE.id, title: PITCH_RELEASE.title },
    musicRail: null,
    musicPitchUi: { lane: 'all', page: 0, sel: 0 },
    _render: () => {},
  };
  const vmNow = () => buildMusicPitchVM(state.playlisting, pickPitchRelease(state), state.musicPitchUi);

  assert.strictEqual(vmNow().pages, 5, '46 rows at 10 per page is 5 pages');

  const counts = [];
  const seen = [];
  for (let step = 0; step < 5; step += 1) {
    const vm = vmNow();
    assert.strictEqual(vm.page, step, `page index advances to ${step}`);
    counts.push(vm.rows.length);
    for (const row of vm.rows) seen.push(row.index);
    if (step < 4) next({ dataset: { pg: '1' } }, state, 'click');
  }

  assert.deepStrictEqual(counts, [10, 10, 10, 10, 6],
    'NEXT actually moves — this is exactly the assertion the no-op pager failed');
  assert.deepStrictEqual([...seen].sort((a, b) => a - b), Array.from({ length: 46 }, (_, i) => i),
    'the union of rendered rows is 0..45 with no gap and no repeat — rows 11-46 are reachable');

  // And PREV walks back down the same way.
  next({ dataset: { pg: '-1' } }, state, 'click');
  assert.strictEqual(vmNow().page, 3);
});

// 2026-09-25 optimize-16 w2b1 (u25): the release-scoped pager is RETIRED with
// its surface (DESIGN-1.6 §5.4: Pitching is ONE screen). The VM paging above
// still holds for the adapter; what renders is the one Pitching screen, whose
// Log pages through native buttons with only its endpoints disabled
// (tests/playlisting-pagination.test.js).
test('F-34: the retired release-scoped pager is gone — the bridge renders the one Pitching screen', async () => {
  const { buildMusicPitchVM, pickPitchRelease } = await import(rendererUrl('adapters/music-pitch-adapter.js'));
  const { renderMusicPitching } = await import(rendererUrl('screens/music/pitching.js'));
  const state = {
    playlisting: await pitchFixture(46),
    currentReleaseId: PITCH_RELEASE.id,
    releaseDetailPage: { id: PITCH_RELEASE.id, title: PITCH_RELEASE.title },
    musicPitchUi: { lane: 'all', page: 0, sel: 0 },
  };
  const html = renderMusicPitching(buildMusicPitchVM(state.playlisting, pickPitchRelease(state), state.musicPitchUi), state);
  assert.doesNotMatch(html, /mpt-pager|data-pg=/, 'no release-scoped pager');
  assert.match(html, /class="page ptc"/, 'the one Pitching screen');
});
test('F-34: the page count follows the ACTIVE LANE, so a lane with one page cannot be paged off the end', async () => {
  const { actions } = await import(rendererUrl('screens/music/handlers.js'));
  const { buildMusicPitchVM, pickPitchRelease } = await import(rendererUrl('adapters/music-pitch-adapter.js'));
  const next = actions['music-pitch-page'];

  const fixture = await pitchFixture(46);
  // Move five rows onto their own lane. 'all' still has 5 pages; 'groover' has 1.
  for (let i = 0; i < 5; i += 1) fixture.submissions[i].platformKey = 'groover';

  const state = {
    playlisting: fixture,
    currentReleaseId: PITCH_RELEASE.id,
    releaseDetailPage: { id: PITCH_RELEASE.id, title: PITCH_RELEASE.title },
    musicRail: null,
    musicPitchUi: { lane: 'groover', page: 0, sel: 0 },
    _render: () => {},
  };
  const vm = buildMusicPitchVM(state.playlisting, pickPitchRelease(state), state.musicPitchUi);
  assert.strictEqual(vm.pages, 1, 'five rows on this lane is one page');

  next({ dataset: { pg: '1' } }, state, 'click');
  assert.strictEqual(state.musicPitchUi.page, 0,
    'a lane-aware count is what stops NEXT walking past the end of a filtered list');
});

// ════════════════════════════════════════════════════════════════════════════
// LIVE-QA BUG 8 (Wave 2) — THE STALE DETAIL
//
// Fault-injected repro: with `discography:load` rejecting (the DB table
// missing), clicking a DIFFERENT release in the catalog rail moved the rail's
// selection but the detail pane went on printing the PREVIOUS release's
// numbers, with nothing on screen saying anything had failed — the only trace
// was a console "Route load failed".
//
// ROOT CAUSE: the catalog leg sat unguarded in load()'s `Promise.all`, so its
// rejection rejected the whole route load and everything after the await was
// skipped — including the commit of the release-detail read that ran in the
// SAME Promise.all. But the rail click had already written
// state.currentReleaseId (it dispatches 'open-release' → drillTo → the
// rerender pump → this loader), so the selection pointed at B while
// state.releaseDetailPage still held A.
// ════════════════════════════════════════════════════════════════════════════

// The catalog channel is the variable here, so this harness installs it.
function installWindowCatalog(discographyLoad, releaseDetail) {
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: discographyLoad,
          releaseDetail: releaseDetail || (async (accountId, releaseId) => releaseDetailRaw(releaseId)),
        },
        sync: { load: async () => ({ platforms: [] }) },
        playlisting: { load: async () => ({ submissions: [] }) },
        notifications: { loadCallouts: async () => ({ events: [] }) },
        pitchRoi: { load: async () => null },
      },
    },
  };
}

test('BUG 8: a rejected CATALOG read no longer rejects the route load — it is recorded as a typed refusal', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindowCatalog(async () => { throw new Error('no such table: releases'); });
  try {
    const state = entryState({ musicEntryPending: false });
    await load(state); // must NOT throw — that is the whole defect
    assert.strictEqual(state.discography, null, 'no catalog VM was produced');
    assert.ok(state.discographyError, 'the refusal is RECORDED rather than thrown away');
    assert.strictEqual(state.discographyError.kind, 'read-rejected');
    assert.match(String(state.discographyError.message), /no such table/,
      'the underlying reason is carried, not replaced by a generic string');
  } finally { delete globalThis.window; }
});

test('BUG 8 THE REPRO: with the catalog read failing, switching the selected release NEVER leaves the previous release\'s detail behind', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));

  // Visit 1: everything healthy, release A open.
  installWindow();
  const state = entryState({ currentReleaseId: 'rel-A', musicSection: 'release' });
  await load(state);
  assert.strictEqual(state.releaseDetailPage.id, 'rel-A', 'precondition: A\'s numbers are on the pane');
  delete globalThis.window;

  // Now the catalog channel goes down, and the user clicks release B in the
  // rail — which is exactly a currentReleaseId change followed by a reload.
  installWindowCatalog(async () => { throw new Error('no such table: releases'); });
  try {
    state.currentReleaseId = 'rel-B'; // what 'open-release' → drillTo writes
    await load(state);
    assert.strictEqual(state.currentReleaseId, 'rel-B', 'the selection the user made stands');
    assert.ok(state.releaseDetailPage, 'the detail read still committed despite the catalog failure');
    assert.strictEqual(state.releaseDetailPage.id, 'rel-B',
      'THE BUG: the pane must never print the PREVIOUS release\'s numbers under the new selection');
    assert.ok(state.discographyError, 'and the catalog failure is surfaced rather than console-only');
  } finally { delete globalThis.window; }
});

test('BUG 8: if BOTH reads fail, selection and detail still cannot disagree — the typed release error owns the pane', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));

  installWindow();
  const state = entryState({ currentReleaseId: 'rel-A', musicSection: 'release' });
  await load(state);
  assert.strictEqual(state.releaseDetailPage.id, 'rel-A');
  delete globalThis.window;

  installWindowCatalog(
    async () => { throw new Error('no such table: releases'); },
    async () => { throw new Error('release channel down'); },
  );
  try {
    state.currentReleaseId = 'rel-B';
    await load(state);
    assert.strictEqual(state.releaseDetailPage, null, 'no stale VM survives a failed read');
    assert.ok(state.releaseDetailError, 'the failure is typed');
    assert.strictEqual(state.releaseDetailError.releaseId, 'rel-B',
      'and it names the release the user actually selected');
  } finally { delete globalThis.window; }
});

test('BUG 8: the catalog error renders a typed, retryable body inside the chassis — never an "empty catalog"', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  const html = renderMusicView(null, {
    musicSection: 'catalog',
    discography: null,
    discographyError: { kind: 'read-rejected', message: 'no such table: releases' },
    musicRail: null,
  });
  assert.match(html, /mus-chassis/, 'the frame is unchanged — a failure is a settled render');
  assert.match(html, /The catalog could not be read/);
  assert.match(html, /not an artist with no releases/,
    'it says out loud that this is a failed read, not an empty catalog');
  assert.ok(html.includes('data-action="music-catalog-retry"'), 'and it offers the one action that fixes it');
});

test('BUG 8: a resolved-null catalog is NOT an error — the honest empty state is untouched', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindowCatalog(async () => null);
  try {
    const state = entryState();
    await load(state);
    assert.strictEqual(state.discography, null);
    assert.strictEqual(state.discographyError, null,
      'an absent catalog and a refused read are different facts and stay different');
  } finally { delete globalThis.window; }
});

test('BUG 8: the catalog error is one-pass — a successful re-read clears it', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindowCatalog(async () => { throw new Error('down'); });
  const state = entryState();
  await load(state);
  assert.ok(state.discographyError, 'precondition: the first read failed');
  delete globalThis.window;
  installWindow();
  try {
    await load(state);
    assert.strictEqual(state.discographyError, null, 'a successful re-read clears the error');
    assert.ok(state.discography, 'and the catalog is back');
  } finally { delete globalThis.window; }
});

// ── LIVE-QA RE-CHECK (Wave 2) — the catalog error must actually be REACHABLE ──
//
// The re-check found the centre-body `ctx.discographyError` branch was DEAD
// whenever a release is open: `active === 'release' && ctx.currentReleaseId`
// won first, and currentReleaseId survives entry (FR-P6's decision auto-opens
// one), so on a cold entry with the catalog poisoned the branch never rendered
// in ANY driven state. Meanwhile the rail's null-vm state printed "…has not
// returned for this workspace YET…" — asserting a pending read when the read
// was REFUSED — and no retry control appeared anywhere on the screen.
//
// The rail owns the catalog, so the typed catalog failure lives there; the
// centre keeps its own catalog error for the no-open-release case, reordered
// so it is reachable.

function railOf(html) {
  const m = html.match(/<aside class="mus-rail"[^>]*>([\s\S]*?)<\/aside>/);
  assert.ok(m, 'the rail pane could be isolated');
  return m[1];
}
// The centre pane is everything between the mus-body opener and the third
// pane (or the end of the page) — sliced rather than regex-matched, because
// the body nests arbitrarily deep and a lazy `</div>` match stops at the first
// inner close.
function centreOf(html) {
  const start = html.indexOf('class="mus-body"');
  assert.ok(start > -1, 'the centre body could be isolated');
  const end = html.indexOf('<aside class="mus-right"');
  return html.slice(start, end > start ? end : undefined);
}

test('RE-CHECK (1): catalog error + a VALID open release — the rail carries the typed failure, the centre still renders the release', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  const html = renderMusicView(null, {
    musicSection: 'release',
    currentReleaseId: 'rel-A',
    releaseDetailPage: {
      id: 'rel-A', title: 'Title of rel-A', releaseDate: '2026-02-01',
      total: { total: 1000, week: 10 }, table: [], chart: null,
    },
    discography: null,
    discographyError: { kind: 'read-rejected', message: 'no such table: releases' },
    musicRail: null,
    mediaCache: {},
  });
  const rail = railOf(html);
  assert.match(rail, /The catalog could not be read/, 'the rail states the catalog failure');
  assert.match(rail, /not an artist with no releases/);
  assert.ok(rail.includes('data-action="music-catalog-retry"'), 'and offers the retry, in the pane that owns the catalog');
  assert.doesNotMatch(rail, /has not returned for this workspace yet/,
    'THE MISS: a refused read must never be described as one still in flight');

  const centre = centreOf(html);
  assert.match(centre, /Title of rel-A/, 'the open release read SUCCEEDED, so it still renders');
  assert.doesNotMatch(centre, /The catalog could not be read/,
    'the catalog failure does not evict a release whose own read worked');
});

test('RE-CHECK (2): catalog error + NO open release — the previously-dead centre branch renders, and the rail shows the error variant', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  const html = renderMusicView(null, {
    musicSection: 'catalog',
    currentReleaseId: null,
    releaseDetailPage: null,
    discography: null,
    discographyError: { kind: 'read-rejected', message: 'no such table: releases' },
    musicRail: null,
    mediaCache: {},
  });
  const centre = centreOf(html);
  assert.match(centre, /The catalog could not be read/, 'the centre branch is reachable');
  assert.ok(centre.includes('data-action="music-catalog-retry"'));

  const rail = railOf(html);
  assert.match(rail, /The catalog could not be read/);
  assert.doesNotMatch(rail, /has not returned for this workspace yet/, 'never the pending copy');
  assert.match(html, /mus-chassis/, 'the frame is unchanged — a failure is a settled render');
});

test('RE-CHECK (2b): a release OPEN but with no valid detail VM no longer hides the catalog error', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  // The exact live shape: FR-P6 auto-opened a release, the catalog read is
  // poisoned, so no detail VM was produced either.
  const html = renderMusicView(null, {
    musicSection: 'release',
    currentReleaseId: 'rel-A',
    releaseDetailPage: null,
    discography: null,
    discographyError: { kind: 'read-rejected', message: 'no such table: releases' },
    musicRail: null,
    mediaCache: {},
  });
  assert.match(centreOf(html), /The catalog could not be read/,
    'this is the state the live probe drove three times and never saw the branch in');
  assert.match(railOf(html), /The catalog could not be read/);
});

test('RE-CHECK: BOTH reads failed — the release error owns the centre, the rail owns the catalog failure', async () => {
  const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
  const html = renderMusicView(null, {
    musicSection: 'release',
    currentReleaseId: 'rel-B',
    releaseDetailPage: null,
    releaseDetailError: { releaseId: 'rel-B', kind: 'read-rejected', message: 'release channel down' },
    discography: null,
    discographyError: { kind: 'read-rejected', message: 'no such table: releases' },
    musicRail: null,
    mediaCache: {},
  });
  const centre = centreOf(html);
  assert.match(centre, /This release’s details could not be read/,
    'the failure about the thing the user is pointing at wins the centre');
  assert.ok(centre.includes('data-action="music-release-retry"'));
  const rail = railOf(html);
  assert.match(rail, /The catalog could not be read/, 'and the catalog failure is still stated, in the rail');
});

test('RE-CHECK: the rail\'s PENDING copy survives for a genuinely pending read (no error recorded)', async () => {
  const { renderMusicRail } = await import(rendererUrl('screens/music/rail.js'));
  const pending = renderMusicRail(null, {});
  // 2026-09-25 optimize-16 w2a1 (u24): the rail's pending copy names the
  // artist ("…has not returned for this artist yet"), not the workspace.
  assert.match(pending, /has not returned for this artist yet/,
    'a read still in flight is still described as one');
  assert.doesNotMatch(pending, /could not be read/);
  const failed = renderMusicRail(null, { discographyError: { kind: 'read-rejected', message: 'x' } });
  assert.match(failed, /The catalog could not be read/);
  assert.doesNotMatch(failed, /has not returned for this artist yet/);
});

test('RE-CHECK (3): the retry action re-fires the LOAD, and a recovered read clears both surfaces', async () => {
  const { actions, load } = await import(rendererUrl('screens/music/handlers.js'));

  // The action itself re-runs the load pump (no one-shot flag needed — the
  // loader reads the catalog on every pass).
  let loads = 0;
  const ctx = { _rerenderWithLoad: () => { loads += 1; } };
  actions['music-catalog-retry'](null, ctx, 'click');
  assert.strictEqual(loads, 1, 'the retry re-runs the load, not just a repaint');
  actions['music-catalog-retry'](null, ctx, 'keydown');
  assert.strictEqual(loads, 1, 'and only on click');

  // End to end: fail, retry against a healthy channel, both surfaces recover.
  installWindowCatalog(async () => { throw new Error('no such table: releases'); });
  const state = entryState();
  await load(state);
  assert.ok(state.discographyError, 'precondition: the catalog read failed');
  delete globalThis.window;

  installWindow();
  try {
    await load(state); // exactly what 'music-catalog-retry' triggers
    assert.strictEqual(state.discographyError, null);
    const { renderMusicView } = await import(rendererUrl('screens/music/view.js'));
    const html = renderMusicView(null, { ...state, mediaCache: {} });
    assert.doesNotMatch(html, /The catalog could not be read/, 'the error surface is gone after a good read');
  } finally { delete globalThis.window; }
});
