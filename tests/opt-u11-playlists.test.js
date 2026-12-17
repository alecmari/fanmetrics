'use strict';

// optimize-16 · U11 (Music › Playlists) regression pins — 2026-09-24.
// 2026-09-25 optimize-16 w2b1 (u25): the U11 card grid is replaced by the
// DESIGN-1.6 §5.4 screen (song switcher = matrix columns, "Chosen by the
// platforms" + "Pitched" lanes, the followers ladder, the approvals matrix).
// The honesty pins below carry over to it: figures from pitch records are
// labelled and undated, never summed; a dated reading wins; empty and failed
// states are honest; the renderer never calls playlistFollowers.refresh.
//   - VM is built only from stored data: pitch-record saves + stored snapshots
//   - a pitch-record figure is labelled as such, never trended, and a spread
//     across records is stated as a range
//   - trend line only with ≥2 dated snapshot readings
//   - headline counts + single largest audience (never a sum)
//   - honest empty / failed states, everything escaped
//   - the renderer NEVER calls playlistFollowers.refresh (it fetches from Spotify)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

globalThis.__SA_TOAST_SPY__ = () => {};

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

const SPOT = 'https://open.spotify.com/playlist/';

function row(o) {
  return {
    id: 1, curator: 'Curator', playlist: 'List', playlistUrl: '', playlistSaves: null,
    platformKey: 'dailyplaylists', platformName: 'Daily Playlists', statusKey: 'accepted',
    track: 'Song', trackKey: 'song', datePitched: '2026-01-01', dateResolved: null, ...o,
  };
}

const FIXTURE = {
  submissions: [
    row({ id: 10, playlist: 'Big List', playlistUrl: `${SPOT}AAA?si=x`, playlistSaves: 1577, datePitched: '2026-02-23', track: 'Long Way Home', trackKey: 'long way home', curator: 'Beau Audio' }),
    row({ id: 11, playlist: 'Big List', playlistUrl: `${SPOT}AAA`, playlistSaves: 1612, datePitched: '2026-07-01', track: 'Good Feeling', trackKey: 'good feeling', curator: 'Beau Audio\nStandard' }),
    row({ id: 12, playlist: 'Small List', playlistUrl: `${SPOT}BBB`, playlistSaves: 300, datePitched: '2026-08-01' }),
    row({ id: 13, playlist: 'Waiting List', playlistUrl: `${SPOT}CCC`, playlistSaves: 9000, statusKey: 'pending', datePitched: '2026-09-01' }),
    row({ id: 14, playlist: 'Rejected List', playlistUrl: `${SPOT}DDD`, playlistSaves: 50000, statusKey: 'rejected' }),
    row({ id: 15, playlist: '—', playlistUrl: '' }),
  ],
};

test('buildPlaylistsVM: songs are the matrix columns, oldest release first, album tracks labelled', async () => {
  const { buildPlaylistsVM, _resetPlaylistSnapshotsCell } = await import(url('adapters/playlists-adapter.js'));
  _resetPlaylistSnapshotsCell();
  const vm = buildPlaylistsVM({
    ...FIXTURE,
    releases: [
      { title: 'Long Way Home', releaseDate: '2026-01-01', id: 'r1', members: [] },
      { title: 'The Album', releaseDate: '2025-01-01', id: 'r2', members: [{ id: 'm1', title: 'Song' }, { id: 'm2', title: 'Other' }] },
    ],
  }, null);
  assert.deepEqual(vm.songs.map((x) => x.title), ['Song', 'Long Way Home', 'Good Feeling']);
  assert.equal(vm.songs[0].album, 'The Album', 'an album track names its album');
  assert.deepEqual(vm.matrix.cols.map((x) => x.key), vm.songs.map((x) => x.key), 'switcher members === matrix columns');
  assert.equal(vm.song.key, 'long way home', 'default: the newest release with an approval');
});

test('buildPlaylistsVM: the ladder is one bar per approving playlist, undated pitch-record figures, never summed', async () => {
  const { buildPlaylistsVM } = await import(url('adapters/playlists-adapter.js'));
  const vm = buildPlaylistsVM(FIXTURE, null, { song: 'song' });
  const lad = vm.pitched.ladder;
  assert.deepEqual(lad.map((l) => [l.name, l.followers, l.followersFrom]), [['Small List', 300, 'pitch'], ['Playlist not recorded', null, null]],
    'an approval with no playlist name keeps its bar slot, named as unrecorded, with no figure');
  assert.equal(vm.pitched.counts.approved, 2, 'Small List and the unnamed approval');
  assert.equal(vm.pitched.counts.declined, 1);
  assert.equal(vm.pitched.counts.awaiting, 1);
  assert.ok(!JSON.stringify(vm).includes('59612') && !JSON.stringify(vm).includes('11189'), 'no audience sum anywhere');
  const vm2 = buildPlaylistsVM(FIXTURE, null, { song: 'good feeling' });
  assert.equal(vm2.pitched.ladder[0].followers, 1612, 'one playlist under two URL spellings is one bar, its largest figure');
});

test('buildPlaylistsVM: a dated snapshot wins over the pitch record, and says so', async () => {
  const { buildPlaylistsVM } = await import(url('adapters/playlists-adapter.js'));
  const snap = { artistId: 'a1', status: 'ok', playlists: [{ playlistUrl: `${SPOT}BBB`, latest: 333, latestAt: '2026-09-01T10:00:00Z' }] };
  const vm = buildPlaylistsVM(FIXTURE, snap, { song: 'song' });
  assert.deepEqual([vm.pitched.ladder[0].followers, vm.pitched.ladder[0].followersFrom, vm.pitched.ladder[0].followersAt], [333, 'snapshot', '2026-09-01T10:00:00Z']);
  assert.equal(buildPlaylistsVM(null, null), null, 'null input → null');
});

test('buildPlaylistsVM: the matrix keeps playlists with 3+ approvals; each cell is approved / declined / awaiting / not pitched', async () => {
  const { buildPlaylistsVM } = await import(url('adapters/playlists-adapter.js'));
  const mk = (id, track, statusKey, playlist = 'Hub') => row({ id, playlist, curator: 'Cur', track, trackKey: track.toLowerCase(), statusKey });
  const vm = buildPlaylistsVM({ submissions: [
    mk(1, 'A', 'accepted'), mk(2, 'B', 'accepted'), mk(3, 'C', 'accepted'), mk(4, 'D', 'rejected'), mk(5, 'E', 'pending'),
    mk(6, 'A', 'accepted', 'Two'), mk(7, 'B', 'accepted', 'Two'),
  ] }, null);
  assert.equal(vm.matrix.rows.length, 1, 'only the playlist with three approvals');
  const byCol = Object.fromEntries(vm.matrix.rows[0].cells.map((c) => [c.song, c.state]));
  assert.deepEqual(byCol, { a: 'approved', b: 'approved', c: 'approved', d: 'declined', e: 'awaiting' });
});

test('renderMusicPlaylists: escapes data, distinct shapes with words, honest empty/failed states', async () => {
  const { buildPlaylistsVM } = await import(url('adapters/playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(url('screens/music/playlists/view.js'));
  const evil = '<img src=x onerror=alert(1)>';
  const mk = (id, track) => row({ id, playlist: evil, curator: evil, track, trackKey: track.toLowerCase() });
  const html = renderMusicPlaylists(buildPlaylistsVM({ submissions: [mk(1, 'A'), mk(2, 'B'), mk(3, 'C')] }, null));
  assert.ok(!html.includes('<img src=x'), 'escaped');
  assert.ok(!/\son[a-z]+=/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), 'no inline handlers');
  assert.match(html, /<h1 class="pa-title">Playlists<\/h1>/);
  assert.match(html, /Where your songs live/);
  assert.match(html, /mpl2-m--approved/);
  assert.match(html, /<span class="mpl2-vh">approved<\/span>/, 'each matrix mark carries its word');
  assert.match(html, /<th scope="col" class="mpl2-mx__c/, 'real table heads');
  assert.match(renderMusicPlaylists(null, { pitchesFailed: true }), /Pitch records could not be read\./);
  assert.match(renderMusicPlaylists(buildPlaylistsVM({ submissions: [] }, null)), /No song pitched yet\./);
});

test('Music subnav: Playlists tab → loads list (never refresh), renders the 1.6 screen', async () => {
  const calls = [];
  globalThis.window = {
    api: { v2: {
      playlisting: { load: async () => ({ submissions: [
        { id: 1, playlistName: 'Big List', playlistUrl: `${SPOT}AAA`, playlistSaves: 1612, platformKey: 'dailyplaylists',
          status: 'accepted', trackTitle: 'Song', datePitched: '2026-07-01', curatorName: 'Beau' },
      ], filters: { statuses: ['accepted'], platforms: ['dailyplaylists'] }, platformBreakdown: [] }) },
      playlistFollowers: {
        list: async (id) => { calls.push(['list', id]); return { playlists: [] }; },
        refresh: async () => { calls.push(['refresh']); throw new Error('must not be called'); },
      },
    } },
  };
  try {
    const { actions } = await import(url('screens/music/handlers.js'));
    const { renderMusicView } = await import(url('screens/music/view.js'));
    const target = (attrs) => ({ getAttribute: (n) => (n in attrs ? attrs[n] : null) });
    let renders = 0;
    const state = { activeArtistId: 'artist-1', musicSection: 'catalog', _render: () => { renders++; } };
    actions['music-subnav-select'](target({ 'data-value': 'playlists' }), state, 'click');
    assert.equal(state.musicSection, 'playlists');
    for (let i = 0; i < 20 && !(state.playlisting && renders >= 2); i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(calls, [['list', 'artist-1']], 'list read once; refresh never called');
    const html = renderMusicView(null, { ...state, musicPitchUi: state.musicPitchUi || null });
    // 2026-09-27 optimize-16 nav: the in-body Streaming|Pitching|Playlists
    // xtabs are RETIRED (Releases/Pitching/Playlists are sidebar-only doors
    // now) — this screen renders no `id="music-tab-*"` tab at all.
    assert.doesNotMatch(html, /id="music-tab-playlists"/, 'no in-body Playlists tab renders any more');
    assert.match(html, /class="page mpl2" data-rail="collapsed"/);
    assert.match(html, /Big List/);
    assert.ok(!html.includes('mus-page--3'), 'the screen takes the full width');
  } finally {
    delete globalThis.window;
  }
});

test('static: no renderer module calls playlistFollowers.refresh', () => {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && /playlistFollowers\s*\.\s*refresh\s*\(/.test(fs.readFileSync(p, 'utf8'))) hits.push(p);
    }
  };
  walk(path.join(ROOT, 'renderer', 'social'));
  assert.deepEqual(hits, []);
});
