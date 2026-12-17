'use strict';

// tests/opt-w0r-r2-freshness-clock-keyed.test.js — optimize-16 wave 0 repair
// round (w0r), unit r2-freshness (2026-09-25).
//
// VERIFIER ISSUE: the per-artist clock was a module-global scope that only
// Today set. (a) Booting straight to Music as Elias read Delia Marsh's
// 2026-09-24; (b) after Today as Elias, switching to Delia on Music read Elias's
// 2026-09-21 — a NEW leak. The clock is now keyed by artist id
// (adapters/_shared/dataset-clock.js state note):
//   · every read takes an optional accountId and then answers with THAT
//     artist's date or null;
//   · cross-artist seeders (Today's coverage seed, the Connections board)
//     feed only per-artist dates and the install-wide date — never the
//     unkeyed page date an unscoped artist page reads;
//   · Today's scope is page-owned and is released by the next page loader
//     that does not name its artist; a shell-owned scope (primeDatasetClock)
//     is never overridden by a page loader.
//
// Dates are the clone DB's real newest captures (daily_snapshots, read-only):
// Elias Thorne 2026-09-21, Delia Marsh 2026-09-24. The Music rail's own sync
// lane is stubbed with each artist's coverage date (labelled below) so the two
// artists are distinguishable on that lane too.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function url(rel) { return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel); }

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne', newest: '2026-09-21' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh', newest: '2026-09-24' };

function install() {
  globalThis.window = {
    api: {
      team: { coordLoad: async () => ({ freshness: [], generatedAt: Date.UTC(2026, 8, 25, 12) }) },
      accounts: { list: async () => ({ accounts: [{ id: MAX.id, name: MAX.name }, { id: DELIA.id, name: DELIA.name }] }) },
      activity: { load: async () => ({ runs: [] }) },
      v2: {
        workspace: { load: async () => ({
          artists: [{ id: MAX.id, name: MAX.name, platformCount: 12 }, { id: DELIA.id, name: DELIA.name, platformCount: 8 }],
          activeArtistId: MAX.id,
        }) },
        // Unscoped → both artists; scoped → that artist only (coverage-read-model).
        coverage: { load: async (accountId) => ({ accounts: [
          { accountId: MAX.id, name: MAX.name, platforms: [{ platformKey: 'instagram', lastSnapshotDate: MAX.newest }] },
          { accountId: DELIA.id, name: DELIA.name, platforms: [{ platformKey: 'youtubemusic', lastSnapshotDate: DELIA.newest }] },
        ].filter((a) => !accountId || a.accountId === accountId) }) },
        health: { load: async () => null },
        personas: { list: async () => ({ personas: [] }) },
        // Music rail's sync lane (stub: each artist's own newest, labelled above).
        sync: { load: async (accountId) => ({ platforms: [
          { platformKey: 'spotify', lastSyncedAt: (accountId === MAX.id ? MAX.newest : DELIA.newest) + 'T18:21:32.067Z' },
        ] }) },
      },
    },
  };
}

const DISCO = { releases: [] };

async function mods() {
  const clock = await import(url('adapters/_shared/dataset-clock.js'));
  const today = await import(url('adapters/today-adapter.js'));
  const music = await import(url('adapters/music-adapter.js'));
  const conns = await import(url('adapters/connections-adapter.js'));
  const release = await import(url('screens/music/release-detail.js'));
  return { clock, today, music, conns, release };
}

test('r2-freshness (a): booting straight to Music as Elias never returns Delia\'s date — no shell wiring needed', async () => {
  const { clock, music, conns, release } = await mods();
  clock.resetDatasetClock();
  try {
    install();
    // Something that reads EVERY artist runs first (the Collectors widget /
    // Connections board, unscoped): it sees Delia's Sep 24.
    await conns.loadConnectionsBoardVM({});
    assert.equal(clock.workspaceDatasetDate(), DELIA.newest, 'the install-wide date knows Sep 24');
    assert.equal(clock.datasetDate(), null, 'but no artist page reads it');
    // Music loads Elias's own rail.
    const rail = await music.loadMusicRailVM(MAX.id, DISCO);
    assert.equal(clock.datasetDate(), MAX.newest);
    assert.equal(rail.today, MAX.newest, 'music rail "today" is Elias\'s own date');
    assert.equal(release.windowEnd({ dates: [] }), MAX.newest, 'release detail windows end at Elias\'s date');
    assert.notEqual(clock.asOf(), 'as of ' + DELIA.newest);
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness (a, reverse): booting straight to Music as Delia never returns Elias\'s date', async () => {
  const { clock, music, conns, release } = await mods();
  clock.resetDatasetClock();
  try {
    install();
    // Elias's scoped Connections board ran first (his page keys the clock to him).
    await conns.loadConnectionsBoardVM({ accountId: MAX.id });
    assert.equal(clock.datasetDate(), MAX.newest);
    // Delia's Music page: its loader does not name an artist, so it releases
    // Elias's page-owned scope rather than reading under it.
    // 2026-09-25 optimize-16 w0i: the rail loader is now KEYED and claims the
    // page scope for its own artist as it starts (a late landing can then
    // never re-scope), so the scope is Delia, not released to null.
    await music.loadMusicRailVM(DELIA.id, DISCO);
    assert.equal(clock.datasetClockScope(), DELIA.id);
    assert.equal(clock.datasetDate(), DELIA.newest);
    assert.equal(release.windowEnd({ dates: [] }), DELIA.newest);
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness (b): Today as Elias, then Delia on Music, reads Delia\'s date (the new leak is gone)', async () => {
  const { clock, today, music } = await mods();
  clock.resetDatasetClock();
  try {
    install();
    const vm = await today.loadTodayBoardVM(MAX.id);
    assert.equal(vm.datasetDate, MAX.newest);
    assert.equal(clock.datasetClockScopeOwner(), 'page');
    // app.js keeps the route on artist switch; Music reloads for Delia.
    await music.loadMusicRailVM(DELIA.id, DISCO);
    assert.equal(clock.datasetDate(), DELIA.newest, 'never Elias\'s Sep 21 on Delia\'s Music page');
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness (b, reverse): Today as Delia, then Elias on Music, reads Elias\'s date', async () => {
  const { clock, today, music } = await mods();
  clock.resetDatasetClock();
  try {
    install();
    const vm = await today.loadTodayBoardVM(DELIA.id);
    assert.equal(vm.datasetDate, DELIA.newest);
    await music.loadMusicRailVM(MAX.id, DISCO);
    assert.equal(clock.datasetDate(), MAX.newest, 'never Delia\'s Sep 24 on Elias\'s Music page');
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness: with the shell wiring (primeDatasetClock on switch), both switch directions hold even after both Music pages loaded', async () => {
  const { clock, today, music, release } = await mods();
  clock.resetDatasetClock();
  try {
    install();
    // Delia's Music first: the unkeyed page date is now Sep 24 (her payload's own).
    assert.equal(await today.primeDatasetClock(DELIA.id), DELIA.newest);
    await music.loadMusicRailVM(DELIA.id, DISCO);
    assert.equal(clock.datasetDate(), DELIA.newest);
    // Switch to Elias: the shell primes his scope; a page loader never overrides it.
    assert.equal(await today.primeDatasetClock(MAX.id), MAX.newest);
    await music.loadMusicRailVM(MAX.id, DISCO);
    assert.equal(clock.datasetClockScopeOwner(), 'shell');
    assert.equal(clock.datasetDate(), MAX.newest);
    assert.equal(release.windowEnd({ dates: [] }), MAX.newest);
    // And back.
    await today.primeDatasetClock(DELIA.id);
    await music.loadMusicRailVM(DELIA.id, DISCO);
    assert.equal(clock.datasetDate(), DELIA.newest);
    // Today under a shell scope for the same artist keeps the shell as owner.
    await today.loadTodayBoardVM(DELIA.id);
    assert.equal(clock.datasetClockScopeOwner(), 'shell');
    assert.equal(clock.datasetDate(), DELIA.newest);
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness: keyed reads answer for the named artist whatever the scope, with no fallback', async () => {
  const { clock } = await mods();
  clock.resetDatasetClock();
  try {
    clock.observeCaptureDateForArtist(MAX.id, MAX.newest);
    clock.observeCaptureDateForArtist(DELIA.id, DELIA.newest);
    clock.observeCaptureDate('2026-09-24'); // an unkeyed page loader
    clock.scopeDatasetClockToArtist(DELIA.id);
    assert.equal(clock.datasetDate(MAX.id), MAX.newest);
    assert.equal(clock.asOf(MAX.id), 'as of ' + MAX.newest);
    assert.equal(clock.hasDatasetDate(MAX.id), true);
    assert.equal(clock.datasetYear(MAX.id), '2026');
    assert.equal(clock.daysSinceDataset('2026-09-14', MAX.id), 7);
    assert.equal(clock.windowStart(7, MAX.id).ms, Date.parse('2026-09-14T00:00:00Z'));
    const clipped = clock.clipSeries([['2026-09-13', 1], ['2026-09-15', 2], ['2026-09-22', 3]], 7, undefined, MAX.id);
    assert.deepEqual(clipped.points.map((p) => p[0]), ['2026-09-15', '2026-09-22']);
    assert.equal(clock.datasetDate(), DELIA.newest, 'unkeyed reads follow the scope');
    assert.equal(clock.datasetDate('artist-with-no-capture'), null, 'never another artist\'s date');
    assert.equal(clock.windowStart(7, 'artist-with-no-capture').ok, false);
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness: a page loader that names its artist keys and scopes the clock, but never over the shell', async () => {
  const { clock } = await mods();
  clock.resetDatasetClock();
  try {
    // 2026-09-25 optimize-16 w0i: a keyed observation now only RECORDS (a
    // late in-flight load used to re-scope through it); the loader claims
    // the scope as it starts with claimDatasetClockForPage.
    clock.claimDatasetClockForPage(DELIA.id);
    assert.equal(clock.observeCaptureDate(DELIA.newest, DELIA.id), DELIA.newest);
    assert.equal(clock.datasetDate(), DELIA.newest);
    clock.claimDatasetClockForPage(MAX.id);
    clock.observeCaptureDate(MAX.newest, MAX.id);
    assert.equal(clock.datasetDate(), MAX.newest, 'Delia → Elias holds with the keyed observe');
    // Shell owns Elias; a late load for Delia (a stale in-flight page) records
    // her date but does not take the scope.
    clock.scopeDatasetClockToArtist(MAX.id);
    clock.observeCaptureDate('2026-09-25', DELIA.id);
    assert.equal(clock.datasetClockScope(), MAX.id);
    assert.equal(clock.datasetDate(), MAX.newest);
    assert.equal(clock.datasetDate(DELIA.id), '2026-09-25');
    // An unkeyed observe never releases a shell scope.
    clock.observeCaptureDate('2026-09-25');
    assert.equal(clock.datasetDate(), MAX.newest);
    // A page scope request for another artist never overrides the shell.
    clock.scopeDatasetClockToArtist(DELIA.id, { owner: 'page' });
    assert.equal(clock.datasetClockScope(), MAX.id);
  } finally { clock.resetDatasetClock(); }
});

test('r2-freshness: cross-artist seeders never feed the unkeyed date; the tenant date is kept', async () => {
  const { clock, today } = await mods();
  clock.resetDatasetClock();
  try {
    install();
    await today.primeDatasetClock(null);
    assert.equal(clock.datasetDate(), null, 'no artist → no artist date');
    assert.equal(clock.workspaceDatasetDate(), DELIA.newest);
    assert.equal(clock.datasetDateForArtist(MAX.id), MAX.newest);
    assert.equal(clock.datasetDateForArtist(DELIA.id), DELIA.newest);
    const vm = await today.loadTodayBoardVM(MAX.id);
    assert.equal(vm.workspaceEmpty, false, 'the tenant fact still sees the install-wide capture');
  } finally { clock.resetDatasetClock(); }
});
