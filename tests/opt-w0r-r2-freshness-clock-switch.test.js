'use strict';

// tests/opt-w0r-r2-freshness-clock-switch.test.js — optimize-16 wave 0 repair
// round (w0r), unit r2-freshness, FIX ROUND (2026-09-25).
//
// VERIFIER ISSUE: an ordinary artist switch within one session still leaked
// one artist's dataset date onto the other's pages. The unkeyed page date in
// adapters/_shared/dataset-clock.js was a running maximum shared by every
// artist, and the Music rail (music-adapter loadMusicRailVM) and the Content
// library (content-adapter loadContentVM, also called per artist by Explore
// compare) feed it without naming an artist:
//   · Today(Delia) → Music(Delia) → Music(Elias) read Delia's 2026-09-24;
//   · Music(Delia) → Today(Elias) → Music(Elias) read 2026-09-24.
// The unkeyed page date is now the most recent page payload's own date
// (replaced, not raised), so no sequence can carry another artist's date in.
// These are the verifier's own sequences (scratchpad/vfy-r2/leak.test.cjs),
// both directions, plus the Content / Explore-compare path, driven through the
// REAL today-adapter, music-adapter, content-adapter and dataset-clock.
//
// Dates are the clone DB's real values (read-only):
//   daily_snapshots newest capture: Elias Thorne 2026-09-21, Delia Marsh 2026-09-24
//   posts newest published_at:      Elias Thorne 2026-09-19, Delia Marsh 2026-09-22
// The Music rail's sync lane is stubbed with each artist's capture date.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function url(rel) { return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel); }

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne', newest: '2026-09-21', newestPost: '2026-09-19' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh', newest: '2026-09-24', newestPost: '2026-09-22' };
const byId = (id) => (id === MAX.id ? MAX : DELIA);

function install({ syncFor = (a) => [{ platformKey: 'spotify', lastSyncedAt: a.newest + 'T18:21:32.067Z' }] } = {}) {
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
        coverage: { load: async (accountId) => ({ accounts: [
          { accountId: MAX.id, name: MAX.name, platforms: [{ platformKey: 'instagram', lastSnapshotDate: MAX.newest }] },
          { accountId: DELIA.id, name: DELIA.name, platforms: [{ platformKey: 'youtubemusic', lastSnapshotDate: DELIA.newest }] },
        ].filter((a) => !accountId || a.accountId === accountId) }) },
        health: { load: async () => null },
        personas: { list: async () => ({ personas: [] }) },
        sync: { load: async (accountId) => ({ platforms: syncFor(byId(accountId)) }) },
        postHistory: { load: async (accountId) => {
          const a = byId(accountId);
          return { accountId, total: 1, posts: [{ id: 1, platform: 'instagram', basePlatform: 'instagram', publishedAt: a.newestPost + 'T15:00:00.000Z' }] };
        } },
      },
    },
  };
}

const DISCO = { releases: [] };

async function mods() {
  const clock = await import(url('adapters/_shared/dataset-clock.js'));
  const today = await import(url('adapters/today-adapter.js'));
  const music = await import(url('adapters/music-adapter.js'));
  const content = await import(url('adapters/content-adapter.js'));
  const release = await import(url('screens/music/release-detail.js'));
  return { clock, today, music, content, release };
}

for (const [first, second] of [[DELIA, MAX], [MAX, DELIA]]) {
  test(`VERIFIER case 1: Today(${first.name}) → Music(${first.name}) → Music(${second.name}) reads ${second.name}'s own date`, async () => {
    const { clock, today, music, release } = await mods();
    clock.resetDatasetClock();
    try {
      install();
      await today.loadTodayBoardVM(first.id);
      await music.loadMusicRailVM(first.id, DISCO);
      assert.equal(clock.datasetDate(), first.newest);
      const rail = await music.loadMusicRailVM(second.id, DISCO);
      assert.equal(clock.datasetDate(), second.newest, `${second.name}'s Music reads ${first.name}'s date`);
      assert.equal(rail.today, second.newest);
      assert.equal(release.windowEnd({ dates: [] }), second.newest);
      assert.equal(clock.asOf(), 'as of ' + second.newest);
    } finally { clock.resetDatasetClock(); }
  });

  test(`VERIFIER case 2: Music(${first.name}) → Today(${second.name}) → Music(${second.name}) reads ${second.name}'s own date`, async () => {
    const { clock, today, music } = await mods();
    clock.resetDatasetClock();
    try {
      install();
      await music.loadMusicRailVM(first.id, DISCO);
      const vm = await today.loadTodayBoardVM(second.id);
      assert.equal(vm.datasetDate, second.newest);
      assert.equal(clock.datasetDate(), second.newest, 'Today reads its own artist');
      const rail = await music.loadMusicRailVM(second.id, DISCO);
      assert.equal(clock.datasetDate(), second.newest);
      assert.equal(rail.today, second.newest);
    } finally { clock.resetDatasetClock(); }
  });

  test(`Content / Explore compare: loading ${first.name}'s content never dates ${second.name}'s pages`, async () => {
    const { clock, music, content } = await mods();
    clock.resetDatasetClock();
    try {
      install();
      // Explore compare loads each compared artist's content, the other artist last.
      await content.loadContentVM(second.id);
      await content.loadContentVM(first.id);
      assert.equal(clock.datasetDate(), first.newestPost);
      // Then the second artist's Content page: his/her own newest post, never the first's.
      await content.loadContentVM(second.id);
      assert.equal(clock.datasetDate(), second.newestPost);
      // Music after compare: the rail's own capture date.
      await content.loadContentVM(first.id);
      const rail = await music.loadMusicRailVM(second.id, DISCO);
      assert.equal(clock.datasetDate(), second.newest);
      assert.equal(rail.today, second.newest);
    } finally { clock.resetDatasetClock(); }
  });

  test(`Music(${first.name}) → Music(${second.name}) with no sync lane reads "no capture", not ${first.name}'s date`, async () => {
    const { clock, music } = await mods();
    clock.resetDatasetClock();
    try {
      install({ syncFor: (a) => (a.id === first.id ? [{ platformKey: 'spotify', lastSyncedAt: a.newest + 'T18:21:32.067Z' }] : []) });
      await music.loadMusicRailVM(first.id, DISCO);
      assert.equal(clock.datasetDate(), first.newest);
      const rail = await music.loadMusicRailVM(second.id, DISCO);
      assert.equal(clock.datasetDate(), null);
      assert.equal(clock.asOf(), clock.NOT_A_CAPTURE);
      assert.equal(rail.today, null);
    } finally { clock.resetDatasetClock(); }
  });
}

test('invariant: the unkeyed page date is the latest payload\'s own; the keyed map stays monotonic', async () => {
  const { clock } = await mods();
  clock.resetDatasetClock();
  try {
    clock.observeCaptureDate(DELIA.newest);
    clock.observeCaptureDate(MAX.newest);
    assert.equal(clock.datasetDate(), MAX.newest, 'replaced, not raised');
    clock.observeCaptureDate('not-a-date');
    assert.equal(clock.datasetDate(), null, 'a payload with no date leaves no borrowed date behind');
    assert.equal(clock.workspaceDatasetDate(), DELIA.newest, 'the install-wide date still knows Sep 24');
    clock.observeCaptureDate(DELIA.newest, DELIA.id);
    clock.observeCaptureDate('2026-09-01', DELIA.id);
    assert.equal(clock.datasetDate(DELIA.id), DELIA.newest, 'per artist: never walks backwards');
    // A shell scope still wins over any unkeyed observation.
    clock.observeCaptureDateForArtist(MAX.id, MAX.newest);
    clock.scopeDatasetClockToArtist(MAX.id);
    clock.observeCaptureDate(DELIA.newest);
    assert.equal(clock.datasetDate(), MAX.newest);
  } finally { clock.resetDatasetClock(); }
});
