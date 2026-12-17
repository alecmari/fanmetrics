'use strict';

// tests/opt-w0i-r2-clock-inflight.test.js — optimize-16 Wave 0 integration
// (w0i, 2026-09-25), unit r2-freshness.
//
// The r2 verifier's open issues:
//   · a Connections board read (Today's Collectors widget) still running when
//     the user switched artists landed after the new artist's Today load and,
//     through its KEYED observation, re-scoped the dataset clock back to the
//     old artist (scratchpad/vfy-r2b/board-race.test.cjs, both directions);
//   · the Music rail fed the UNKEYED page date, so a slow rail read for the
//     previous artist overwrote the new artist's page date when it landed
//     (scratchpad/vfy-r2b/race.test.cjs, both directions);
//   · keying the rail alone did not close it without the app shell's scope
//     (scratchpad/vfy-r2b/keyed-race.mjs);
//   · Data > Devices paired a regraded "Fresh" status with the heartbeat's age.
//
// The fix (adapters/_shared/dataset-clock.js state note, "INTEGRATION ROUND"):
// keyed observations only record; loaders claim the page scope when they
// START (newest-started wins); and the app shell binds the unkeyed reads to
// its live active artist (renderer/social/app.js, once at boot). Every
// scenario below runs in BOTH directions, with and without the bound shell,
// and ends with a LATE in-flight observation for the other artist.
//
// Dates are the clone DB's real newest captures (daily_snapshots, read-only):
// Elias Thorne 2026-09-21, Delia Marsh 2026-09-24; newest posts 09-19 / 09-22.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne', newest: '2026-09-21', newestPost: '2026-09-19' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh', newest: '2026-09-24', newestPost: '2026-09-22' };
const byId = (id) => (id === MAX.id ? MAX : DELIA);

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// Every per-artist read can be HELD open (gate[kind][id] = deferred) so a test
// decides exactly when a stale read lands.
function install(gate = {}) {
  const held = async (kind, id, value) => {
    const g = gate[kind] && gate[kind][id];
    if (g) await g.promise;
    return value;
  };
  globalThis.window = {
    api: {
      team: { coordLoad: async (o) => held('board', o && o.accountId, { freshness: [], generatedAt: Date.UTC(2026, 8, 25, 12) }) },
      accounts: { list: async () => ({ accounts: [{ id: MAX.id, name: MAX.name }, { id: DELIA.id, name: DELIA.name }] }) },
      activity: { load: async () => ({ runs: [] }) },
      v2: {
        workspace: { load: async () => ({
          artists: [{ id: MAX.id, name: MAX.name, platformCount: 12 }, { id: DELIA.id, name: DELIA.name, platformCount: 4 }],
          activeArtistId: MAX.id,
        }) },
        coverage: { load: async (accountId) => ({ accounts: [
          { accountId: MAX.id, name: MAX.name, platforms: [{ platformKey: 'instagram', lastSnapshotDate: MAX.newest }] },
          { accountId: DELIA.id, name: DELIA.name, platforms: [{ platformKey: 'youtubemusic', lastSnapshotDate: DELIA.newest }] },
        ].filter((a) => !accountId || a.accountId === accountId) }) },
        health: { load: async () => null },
        personas: { list: async () => ({ personas: [] }) },
        sync: { load: async (id) => held('sync', id, { platforms: [{ platformKey: 'spotify', lastSyncedAt: byId(id).newest + 'T18:21:32.067Z' }] }) },
        postHistory: { load: async (id) => held('posts', id, {
          accountId: id, total: 1,
          posts: [{ id: 1, platform: 'instagram', basePlatform: 'instagram', publishedAt: byId(id).newestPost + 'T15:00:00.000Z' }],
        }) },
      },
    },
  };
}

async function mods() {
  return {
    clock: await import(url('adapters/_shared/dataset-clock.js')),
    today: await import(url('adapters/today-adapter.js')),
    music: await import(url('adapters/music-adapter.js')),
    conns: await import(url('adapters/connections-adapter.js')),
    content: await import(url('adapters/content-adapter.js')),
    release: await import(url('screens/music/release-detail.js')),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

for (const bound of [false, true]) {
  const mode = bound ? 'bound shell' : 'no shell';
  for (const [first, second] of [[DELIA, MAX], [MAX, DELIA]]) {
    // Simulates app.js: state.activeArtistId, bound once.
    const shell = { active: first.id };
    const setup = (clock) => { clock.resetDatasetClock(); if (bound) clock.bindDatasetClockScope(() => shell.active); };

    test(`[${mode}] Today(${first.name}) Collectors board in flight → switch to Today(${second.name}) → the stale board lands: reads ${second.name}'s date`, async () => {
      const { clock, today, conns } = await mods();
      setup(clock);
      try {
        const gate = { board: { [first.id]: deferred() } };
        install(gate);
        await today.loadTodayBoardVM(first.id);
        const inflight = conns.loadConnectionsBoardVM({ accountId: first.id }); // first's Collectors widget
        await flush();
        shell.active = second.id; // the user switches
        const vm = await today.loadTodayBoardVM(second.id);
        assert.equal(vm.datasetDate, second.newest);
        assert.equal(clock.datasetDate(), second.newest);
        gate.board[first.id].resolve();
        await inflight; // the stale widget read lands
        assert.equal(clock.datasetDate(), second.newest, `${second.name}'s Today reads ${first.name}'s date after the late board read`);
        assert.equal(clock.asOf(), 'as of ' + second.newest);
        assert.equal(clock.datasetDate(first.id), first.newest, 'the late read still recorded its own artist\'s date');
      } finally { clock.resetDatasetClock(); }
    });

    test(`[${mode}] Music(${first.name}) rail read in flight → switch to Music(${second.name}) → the stale rail lands: reads ${second.name}'s date`, async () => {
      const { clock, music, release } = await mods();
      setup(clock);
      try {
        const gate = { sync: { [first.id]: deferred() } };
        install(gate);
        const stale = music.loadMusicRailVM(first.id, { releases: [] });
        await flush();
        shell.active = second.id;
        const rail = await music.loadMusicRailVM(second.id, { releases: [] });
        assert.equal(rail.today, second.newest);
        assert.equal(clock.datasetDate(), second.newest);
        gate.sync[first.id].resolve();
        const staleRail = await stale;
        assert.equal(clock.datasetDate(), second.newest, `${second.name}'s Music reads ${first.name}'s date after the late rail read`);
        assert.equal(release.windowEnd({ dates: [] }), second.newest, 'release detail windows end at the active artist\'s date');
        assert.equal(staleRail.today, first.newest, 'the superseded rail VM (dropped by handlers) carries its own artist\'s date, never the other\'s');
      } finally { clock.resetDatasetClock(); }
    });

    test(`[${mode}] Today(${first.name}) load in flight → switch to Music(${second.name}) → the stale Today lands: reads ${second.name}'s date`, async () => {
      const { clock, today, music } = await mods();
      setup(clock);
      try {
        install();
        const staleToday = today.loadTodayBoardVM(first.id); // not awaited: still loading
        shell.active = second.id;
        await music.loadMusicRailVM(second.id, { releases: [] });
        await staleToday;
        assert.equal(clock.datasetDate(), second.newest, 'a late Today load for the previous artist took the scope back');
      } finally { clock.resetDatasetClock(); }
    });
  }
}

for (const [first, second] of [[DELIA, MAX], [MAX, DELIA]]) {
  test(`[bound shell] a late UNKEYED observation (Content / Explore compare for ${first.name}) never dates ${second.name}'s pages`, async () => {
    const { clock, content, music } = await mods();
    const shell = { active: second.id };
    clock.resetDatasetClock();
    clock.bindDatasetClockScope(() => shell.active);
    try {
      const gate = { posts: { [first.id]: deferred() } };
      install(gate);
      await music.loadMusicRailVM(second.id, { releases: [] });
      const compare = content.loadContentVM(first.id); // Explore compare loads the other artist
      await flush();
      gate.posts[first.id].resolve();
      await compare;
      assert.equal(clock.datasetDate(), second.newest);
      assert.equal(clock.datasetClockScopeOwner(), 'shell');
      // And the switch itself needs no re-scoping call: the bound shell follows the active artist.
      shell.active = first.id;
      assert.equal(clock.datasetDate(), null, `${first.name} has no keyed capture yet: "no capture", never ${second.name}'s date`);
      clock.observeCaptureDateForArtist(first.id, first.newest);
      assert.equal(clock.datasetDate(), first.newest);
    } finally { clock.resetDatasetClock(); }
  });

  test(`[bound shell] a prime for ${first.name} still seeding when the user switches to ${second.name} never re-scopes`, async () => {
    const { clock, today } = await mods();
    clock.resetDatasetClock();
    try {
      install();
      const stalePrime = today.primeDatasetClock(first.id);
      await today.primeDatasetClock(second.id);
      await stalePrime;
      assert.equal(clock.datasetClockScope(), second.id);
      assert.equal(clock.datasetDate(), second.newest);
    } finally { clock.resetDatasetClock(); }
  });
}

test('clock invariants: keyed observations record only; stale page tickets are ignored; a bound shell wins and follows the active artist', async () => {
  const { clock } = await mods();
  clock.resetDatasetClock();
  try {
    clock.observeCaptureDate(DELIA.newest, DELIA.id);
    assert.equal(clock.datasetClockScope(), null, 'a keyed observation never scopes');
    const t1 = clock.claimDatasetClockForPage(DELIA.id);
    const t2 = clock.claimDatasetClockForPage(MAX.id);
    assert.ok(t2 > t1);
    clock.scopeDatasetClockToArtist(DELIA.id, { owner: 'page', ticket: t1 });
    assert.equal(clock.datasetClockScope(), MAX.id, 'a superseded load cannot take the scope back');
    const shell = { active: DELIA.id };
    clock.bindDatasetClockScope(() => shell.active);
    assert.equal(clock.datasetDate(), DELIA.newest);
    assert.equal(clock.datasetClockScopeOwner(), 'shell');
    shell.active = MAX.id;
    assert.equal(clock.datasetDate(), null, 'Elias has no keyed date: null, never Delia\'s');
    shell.active = null;
    assert.equal(clock.datasetClockScope(), MAX.id, 'no active artist: the page scope answers, as before');
    clock.bindDatasetClockScope(() => { throw new Error('boom'); });
    assert.equal(clock.datasetClockScope(), MAX.id, 'a throwing provider falls back, never crashes a read');
  } finally { clock.resetDatasetClock(); }
});

test('app.js binds the clock to the live active artist at boot and seeds it once', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  assert.match(src, /import \{ bindDatasetClockScope \} from '\.\/adapters\/_shared\/dataset-clock\.js';/);
  assert.match(src, /bindDatasetClockScope\(\(\) => state\.activeArtistId \|\| null\);/);
  assert.match(src, /primeDatasetClock\(state\.activeArtistId\)\.catch\(\(\) => \{\}\);/);
  // Bound after the boot workspace refresh, before the first route load.
  const bindAt = src.indexOf('bindDatasetClockScope(() => state.activeArtistId');
  const bootRefresh = src.lastIndexOf('await refreshWorkspace();', bindAt);
  assert.ok(bootRefresh > 0 && bindAt - bootRefresh < 400, 'bound right after the boot workspace refresh');
  assert.ok(src.indexOf('await loadRouteData();', bindAt) > bindAt, 'before the boot route load');
});

