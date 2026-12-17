'use strict';

// tests/music-section-seed.test.js — L17 (lane "Seam markers and legacy
// cleanup"), finding musicSectionSeed.
//
// THE DEFECT this pins the fix for: before this unit, screens/music/
// handlers.js's load() had exactly one signal for "did an outside caller
// explicitly ask for this musicSection, or is it a stale leftover from
// something THIS screen did earlier" — a value diff, `state.musicSection !==
// state.musicSectionLast` (OSB1-FIX2). That heuristic has a structural blind
// spot, documented at the time as a known limit: a seed that asks for the
// SAME section the visit last switched to in-visit is indistinguishable from
// the leak and silently loses to FR-P6's default release-surface entry
// decision. Concretely: a user opens Music, switches to Pitching in-body
// (stamping musicSectionLast='pitching' alongside musicSection='pitching'),
// leaves the route, and later clicks the notification bell's Music →
// Pitching deep link again — `'pitching' !== 'pitching'` reads false, the
// deep link is silently dropped, and the entry opens the release surface
// instead of Pitching.
//
// THE FIX: an explicit, one-shot `state.musicSectionSeed` marker, stamped by
// the two legal outside writers in the SAME statement that sets
// state.musicSection (app.js's 'route' action afterClear hook; state/
// index.js's boot-time rehome step) and consumed — read, folded into the
// entry decision, cleared — by the loader on every pass. Sections 1-2 below
// pin the two WRITE sites by source; section 3 pins the READ/consume site
// and the exact leak scenario end to end.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
function rendererUrl(rel) {
  return 'file://' + path.join(ROOT, 'renderer', 'social', rel);
}
const readRenderer = (rel) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', rel), 'utf8');

// ── 1 & 2: the two WRITE sites (source-scrape, mirrors this codebase's own
// "conventions_static_file_sweep_tests" precedent — tests/scroll-preserve.
// test.js) ───────────────────────────────────────────────────────────────

test('musicSectionSeed WRITE 1: app.js stamps the marker in the SAME statement as the route-action music-section deep-link seed', () => {
  const src = readRenderer('app.js');
  const musicBranch = src.match(
    /state\.route === 'music' && target\.dataset\.section && MUSIC_SECTIONS\.has\(target\.dataset\.section\)\) \{[\s\S]*?\n {8}\}/
  );
  assert.ok(musicBranch, 'the route action\'s music-section afterClear branch must still exist');
  const body = musicBranch[0];
  assert.match(body, /state\.musicSection = target\.dataset\.section;/);
  assert.match(
    body,
    /state\.musicSectionSeed = true;/,
    'the marker must be set alongside musicSection, not left implicit'
  );
});

test('musicSectionSeed WRITE 2: state/index.js stamps the marker in the SAME statement as the boot-time music rehome', () => {
  const src = readRenderer('state/index.js');
  assert.match(
    src,
    /rehomed\.route === 'music' && rehomed\.section\) \{ state\.musicSection = rehomed\.section; state\.musicSectionSeed = true; \}/,
    'a persisted pre-swap route rehomed onto music+section at boot must also count as an explicit ask'
  );
});

// ── 3: the READ/consume site — end-to-end behavior via screens/music/
// handlers.js's load(), same harness shape as tests/music-entry-fr-p6.test.js
// (FR-P6, the entry contract this loader also enforces) ────────────────────

function catalogRaw() {
  return {
    summary: [],
    sourceMix: [{ platformKey: 'spotify', total: 100000 }],
    releases: [
      { id: 'rel-top', title: 'Top Momentum', releaseType: 'album', releaseDate: '2026-02-01', total: 90000, week: 9000, sources: ['spotify'], latestSources: { spotify: 'api' }, spark: [1, 2, 3, 4] },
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
            id: releaseId,
            title: `Title of ${releaseId}`,
            releaseDate: '2026-02-01',
            total: { total: 1000, week: 10, weekAnchorDate: '2026-08-10' },
            chart: { series: [{ platformKey: 'spotify', points: [1, 2, 3], measured: [true, true, true] }], xLabels: ['2026-08-01'] },
            table: [{ platformKey: 'spotify', total: 1000, week: 10 }],
          }),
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

test('musicSectionSeed READ (the leak this unit closes): a Pitching deep link is honoured even when the visit last left off on Pitching too', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    // The exact shape the leak scenario leaves behind: a PRIOR visit switched
    // in-body to Pitching, so musicSectionLast === musicSection === 'pitching'
    // already (the value-diff heuristic alone reads this as "nothing new").
    // The bell click this visit re-set musicSection='pitching' AND stamped the
    // explicit marker — that is the one fact that must decide this entry.
    const state = entryState({
      musicSection: 'pitching',
      musicSectionLast: 'pitching',
      musicSectionSeed: true,
    });
    await load(state);
    assert.strictEqual(state.musicSection, 'pitching', 'the explicit deep-link ask wins over FR-P6\'s default release-surface entry decision');
    assert.strictEqual(state.musicEntryPending, false, 'an honoured ask never raises the entry-decision-pending flag');
    assert.ok(state.playlisting, 'the Pitching VM must actually load, not just the section flag flip');
  } finally { delete globalThis.window; }
});

test('musicSectionSeed READ: an ordinary reload with the SAME leftover section (no explicit ask) still defaults to the release surface, per FR-P6 — the fix is additive, not a behavior change', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    const state = entryState({
      musicSection: 'pitching',
      musicSectionLast: 'pitching',
      musicSectionSeed: false,
    });
    await load(state);
    // 2026-09-25 optimize-16 w2a1i: DESIGN-1.6 §1.5 retired landing-on-release,
    // so the default entry decision (no explicit ask) now lands on the
    // Catalog report — still never the leftover Pitching value.
    assert.strictEqual(state.musicSection, 'catalog', 'with no explicit ask, the default entry decision still governs (it lands on Catalog)');
    assert.strictEqual(state.currentReleaseId, null);
  } finally { delete globalThis.window; }
});

test('musicSectionSeed READ: the marker is consumed (cleared) on every load() pass, seeded or not, so it can never leak into a later entry', async () => {
  const { load } = await import(rendererUrl('screens/music/handlers.js'));
  installWindow();
  try {
    const seeded = entryState({ musicSection: 'pitching', musicSectionLast: 'pitching', musicSectionSeed: true });
    await load(seeded);
    assert.strictEqual(seeded.musicSectionSeed, false, 'consumed after an honoured ask');

    const unseeded = entryState({ musicSectionSeed: false });
    await load(unseeded);
    assert.strictEqual(unseeded.musicSectionSeed, false, 'stays false across an ordinary entry — never flips itself on');
  } finally { delete globalThis.window; }
});
