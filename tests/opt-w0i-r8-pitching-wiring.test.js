'use strict';

// tests/opt-w0i-r8-pitching-wiring.test.js — optimize-16 Wave 0 integration
// (w0i, 2026-09-25), unit r8-curators.
//
// The r8 verifier's open issues, closed by the integrator:
//   1. The pitching adapter carries vm.misattribution and vm.pitchesClock
//      (the wiring patch, reviewed and applied).
//   2. HONEST BASIS: the pending age chip (and the kanban card) name the
//      clock's REAL basis. With no capture timestamp the clock is set by a
//      pitch date on file, and the chip used to say "the newest pitch capture"
//      anyway while the funnel line on the same screen said "the newest pitch
//      date on file".
//   3. PERFORMANCE: the misattribution check no longer loads every artist's
//      full discography on every pitching read. Release titles are read once
//      per workspace snapshot (curator-identity.js cachedReleaseReader).
//      Measured on the clone DB (scratchpad/w0i/r8-timing.mjs, real read
//      models, node:sqlite read-only): Delia cold 127.7 ms wall / 107.3 ms
//      main-process with 2 discography reads; warm 5.4 ms / 1.0 ms with 0
//      reads; Elias warm 12.4 ms / 2.7 ms with 0 reads; after a workspace
//      refresh (new roster array) the next read is cold again (2 reads).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne' };
const DELIA = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh' };

// Clone-shaped fixture: Delia's Groover rows 620–622 pitch Elias's "End of
// Beginning"; the newest Groover capture is 2026-07-13.
function install({ failFirstMaxRead = false } = {}) {
  const calls = { discography: [], playlisting: 0 };
  let maxFailuresLeft = failFirstMaxRead ? 1 : 0;
  globalThis.window = {
    api: {
      v2: {
        playlisting: {
          load: async () => {
            calls.playlisting++;
            return {
              submissions: [
                { id: 620, curatorName: 'A', playlistName: 'P1', platformKey: 'groover', status: 'pending', trackTitle: 'Middle of Nowhere', datePitched: '2026-06-20' },
                { id: 621, curatorName: 'B', playlistName: 'P2', platformKey: 'groover', status: 'rejected', trackTitle: 'Middle of Nowhere', datePitched: '2026-06-21', dateResolved: '2026-06-25' },
                { id: 622, curatorName: 'C', playlistName: 'P3', platformKey: 'groover', status: 'accepted', trackTitle: 'Middle of Nowhere', datePitched: '2026-06-22', dateResolved: '2026-06-28' },
                { id: 700, curatorName: 'D', playlistName: 'P4', platformKey: 'groover', status: 'pending', trackTitle: 'Brook By Brook', datePitched: '2026-07-01' },
              ],
              filters: { statuses: ['pending', 'accepted', 'rejected'], platforms: ['groover'] },
              platformBreakdown: [{ platformKey: 'groover', capturedAt: '2026-07-13T10:00:00.000Z' }],
            };
          },
        },
        discography: {
          load: async (id) => {
            calls.discography.push(id);
            if (id === MAX.id && maxFailuresLeft > 0) { maxFailuresLeft--; throw new Error('read failed'); }
            if (id === MAX.id) return { releases: [{ title: 'Middle of Nowhere' }, { title: 'Aleph 0' }], summary: [{ big: 'vm' }] };
            return { releases: [{ title: 'Brook By Brook' }] };
          },
        },
      },
    },
  };
  return calls;
}

test('adapter: vm carries misattribution (checked, the real flags) and the capture clock', async () => {
  install();
  const { loadPlaylistingVM } = await import(url('screens/music/pitching/adapter.js'));
  const roster = [MAX, DELIA];
  const vm = await loadPlaylistingVM(DELIA.id, { workspaceArtists: roster });
  assert.equal(vm.misattribution.status, 'checked');
  assert.deepEqual(vm.misattribution.flaggedIds, [620, 621, 622]);
  assert.equal(vm.misattribution.groups[0].text, '3 pitches look like Elias Thorne’s “Middle of Nowhere”');
  assert.deepEqual(vm.pitchesClock, { asOf: '2026-07-13', basis: 'capture', newestCapture: '2026-07-13', newestRecord: '2026-07-01' });
  assert.equal(vm.submissions.pitchesClock, vm.pitchesClock, 'attached to the rows for filterRows');
  // Without a roster the check is honestly unchecked, never "0 flagged".
  const bare = await loadPlaylistingVM(DELIA.id);
  assert.equal(bare.misattribution.status, 'unchecked');
  assert.equal(bare.misattribution.reason, 'no-other-artists');
});

test('performance: release titles are read once per workspace snapshot, not on every pitching read', async () => {
  const calls = install();
  const { loadPlaylistingVM } = await import(url('screens/music/pitching/adapter.js'));
  const roster = [MAX, DELIA];
  await loadPlaylistingVM(DELIA.id, { workspaceArtists: roster });
  assert.equal(calls.discography.length, 2, 'cold: one read per artist');
  await loadPlaylistingVM(DELIA.id, { workspaceArtists: roster });
  await loadPlaylistingVM(MAX.id, { workspaceArtists: roster }); // an artist switch reuses the snapshot
  assert.equal(calls.discography.length, 2, 'warm: no further discography reads');
  assert.equal(calls.playlisting, 3, 'the pitch rows themselves are always read fresh');
  // A workspace refresh (app.js refreshWorkspace at a capture boundary) hands a NEW roster array.
  const refreshed = roster.map((a) => ({ ...a }));
  const vm = await loadPlaylistingVM(DELIA.id, { workspaceArtists: refreshed });
  assert.equal(calls.discography.length, 4, 'a new snapshot reads again');
  assert.equal(vm.misattribution.count, 3);
});

test('performance: a failed release read is not cached — the next read retries, and meanwhile the check says unchecked', async () => {
  const calls = install({ failFirstMaxRead: true });
  const { loadPlaylistingVM } = await import(url('screens/music/pitching/adapter.js'));
  const roster = [MAX, DELIA];
  const first = await loadPlaylistingVM(DELIA.id, { workspaceArtists: roster });
  assert.equal(first.misattribution.status, 'unchecked', 'the only other artist could not be read');
  assert.equal(first.misattribution.reason, 'catalog-read-failed');
  const second = await loadPlaylistingVM(DELIA.id, { workspaceArtists: roster });
  assert.equal(second.misattribution.status, 'checked');
  assert.equal(second.misattribution.count, 3);
  assert.deepEqual(calls.discography.filter((id) => id === MAX.id).length, 2, 'Max retried once, Delia read once');
});

test('cachedReleaseReader keeps the catalog entry only (title, id, date, type, members), never the whole discography VM', async () => {
  const { cachedReleaseReader } = await import(url('adapters/curator-identity.js'));
  // 2026-09-25 optimize-16 w2b1 (u25): Pitching and Playlists read the next release, the
  // release-date order and album names from this same cached snapshot.
  const read = cachedReleaseReader(async () => ({ releases: [{ title: 'A', id: 'r1', releaseDate: '2026-11-13T00:00:00Z', streams: 9, members: [{ id: 'm1', title: 'B', streams: 4 }] }], summary: [{}] }), {});
  assert.deepEqual(await read('x'), { releases: [{ title: 'A', id: 'r1', releaseDate: '2026-11-13', releaseType: null, members: [{ id: 'm1', title: 'B' }] }] });
  assert.equal(cachedReleaseReader(null, {}), null);
});

function mappedRow(o) {
  return {
    id: o.id, curator: 'Cur', playlist: 'List', playlistUrl: '', playlistSaves: null, commentLink: '',
    platformKey: 'groover', platformName: 'Groover', statusKey: o.statusKey || 'pending', statusLabel: 'Pending',
    statusTone: 'muted', track: 'Song', trackKey: 'song', datePitched: o.datePitched, dateResolved: o.dateResolved || null,
    feedback: '', creditsNum: null, credits: '—', source: 'csv', sourceBadge: 'From CSV',
  };
}

test('age chip names the clock\'s REAL basis: a pitch date on file is never called a capture', async () => {
  const { renderPlaylistingView } = await import(url('screens/music/pitching/view.js'));
  // No capture timestamp anywhere: the clock is the newest pitch date on file (2026-07-05).
  const rows = [mappedRow({ id: 'a', datePitched: '2026-06-10' }), mappedRow({ id: 'b', datePitched: '2026-07-05' })];
  const vm = { summary: [], funnel: null, filters: { statuses: [], platforms: [], tracks: [] }, submissions: rows };
  // 2026-09-25 optimize-16 w2b1 (u25): the Awaiting lane (DESIGN-1.6 §5.4) prints the age AND
  // when the status was last checked, so an age never implies a fresh status.
  // No capture was read for this platform, so it says the status was never
  // captured — never "last checked".
  const html = renderPlaylistingView(vm, { artistName: 'Test' }, { now: '2026-07-05T12:00:00Z' });
  assert.match(html, /Pitched 3 weeks ago/);
  assert.match(html, /status never captured; set by hand in the Log/);
  assert.doesNotMatch(html, /status last checked/, 'no capture was read, so none is claimed');
  // With a capture it names the capture day and its age.
  const vm2 = { ...vm, truth: { groover: { platformKey: 'groover', capturedAt: '2026-07-01', records: {}, kind: 'groover' } } };
  const html2 = renderPlaylistingView(vm2, { artistName: 'Test' }, { now: '2026-07-10T12:00:00Z' });
  assert.match(html2, /status last checked Jul 1 \(9 days ago\)/);
});

test('kanban cards count to the pitch clock and say so — never "N days ago"', async () => {
  const { renderPlaylistingView } = await import(url('screens/music/pitching/view.js'));
  const rows = [mappedRow({ id: 'a', datePitched: '2026-06-10' }), mappedRow({ id: 'b', datePitched: '2026-07-05' })];
  const html = renderPlaylistingView({ summary: [], funnel: null, filters: { statuses: [], platforms: [], tracks: [] }, submissions: rows }, { artistName: 'Test' });
  if (/pd-k-card/.test(html)) {
    assert.doesNotMatch(html, /days ago/);
    assert.match(html, /Pitched 25 days before 2026-07-05, the newest pitch date on file/);
  } else {
    // The board is drawn by the Music screen's pitching pill; check the helper directly.
    // (kanban.js, the bucketing module, was deleted 2026-09-30 as unreachable.)
    const { filterRows, pitchClockPhrase } = await import(url('screens/music/pitching/compute.js'));
    const slice = filterRows(rows, {});
    assert.equal(pitchClockPhrase(slice), '2026-07-05, the newest pitch date on file');
  }
});
