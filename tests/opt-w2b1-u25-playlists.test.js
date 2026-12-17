'use strict';

// opt-w2b1-u25-playlists.test.js — optimize-16 w2b1, unit u25 (2026-09-25).
// Music › Playlists "Where your songs live" (DESIGN-1.6 §5.4) on REAL clone
// data (tests/fixtures/opt-w2b1-u25-pitching.json):
//   · the song switcher's members ARE the matrix columns, oldest release first;
//   · the default song is the newest release with an approval (Elias: September);
//   · the ladder is one bar per approving playlist and never a sum;
//   · the matrix keeps playlists with 3+ approvals, one shape per answer;
//   · the capture how-to is writer-only; a reader gets one line.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FX = require('./fixtures/opt-w2b1-u25-pitching.json');
const R = (...p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', ...p)).href;

async function vmFor(who) {
  const fx = FX[who];
  const pl = JSON.parse(JSON.stringify(fx.pl));
  const disco = { [FX.max.id]: { releases: FX.max.releases }, [FX.kit.id]: { releases: FX.kit.releases } };
  globalThis.window = { api: { v2: { playlisting: { load: async () => pl }, discography: { load: async (id) => disco[id] } } } };
  try {
    const { loadPlaylistingVM } = await import(R('screens', 'music', 'pitching', 'adapter.js'));
    return await loadPlaylistingVM(fx.id, {});
  } finally {
    delete globalThis.window;
  }
}

test('Elias: switcher members === matrix columns, oldest release first; default song September', async () => {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  PA._resetPlaylistSnapshotsCell();
  const vm = PA.buildPlaylistsVM(await vmFor('max'), null, { artistName: 'Elias Thorne' });
  const titles = vm.songs.map((s) => s.title);
  assert.deepEqual(vm.matrix.cols.map((s) => s.key), vm.songs.map((s) => s.key));
  assert.deepEqual(titles.slice(0, 4), ['Marlow', 'Pantomime', 'Rooms I Outgrew', 'Watch the Clock'], 'the 2025 album tracks lead');
  assert.equal(vm.songs[0].album, 'The Daydreamer');
  assert.ok(titles.indexOf('Amber Signal') < titles.indexOf('Paper Lanterns') && titles.indexOf('Paper Lanterns') < titles.indexOf('Middle of Nowhere'));
  assert.equal(vm.song.key, 'september');
  assert.deepEqual([vm.pitched.counts.approved, vm.pitched.counts.declined, vm.pitched.counts.awaiting], [8, 22, 1]);
  assert.equal(vm.pitched.ladder.length, 8, 'one bar per approving playlist');
  assert.equal(vm.pitched.ladder[0].name, 'Pop Underground 2026');
  assert.equal(vm.pitched.ladder[0].followers, 14470);
  assert.ok(vm.pitched.ladder.every((l, i, a) => i === 0 || (a[i - 1].followers ?? -1) >= (l.followers ?? -1)), 'largest first');
  assert.ok(vm.matrix.rows.length > 0 && vm.matrix.rows.every((r) => r.approvals >= 3));
});

test('the ladder is never summed; followers are labelled as the platform last showed them', async () => {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(R('screens', 'music', 'playlists', 'view.js'));
  const vm = PA.buildPlaylistsVM(await vmFor('max'), null, { artistName: 'Elias Thorne' });
  const sum = vm.pitched.ladder.reduce((n, l) => n + (l.followers || 0), 0);
  const html = renderMusicPlaylists(vm, { ctx: { collectRole: 'writer' } });
  assert.ok(!html.includes(sum.toLocaleString('en-US')), 'no audience total anywhere');
  assert.match(html, /followers as Daily Playlists last showed them/);
  assert.match(html, /Followers are never added up/);
  assert.match(html, /data-action="passport:open"/, 'follower figures are passport numbers');
  assert.match(html, /<th scope="row" class="mpl2-mx__rh">/, 'matrix row heads carry scope');
  // 1.9 Plan D Task 12: the marks are icon-set icons; "not pitched" has none, words only.
  for (const k of ['approved', 'declined', 'awaiting']) assert.match(html, new RegExp(`mpl2-m--${k}`), `${k} shape drawn`);
  assert.match(html, /<span class="mpl2-key">not pitched<\/span>/, 'not pitched: words only');
});

test('Chosen by the platforms: unread → a button; a reader never sees the capture how-to', async () => {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(R('screens', 'music', 'playlists', 'view.js'));
  PA._resetPlaylistSnapshotsCell();
  const vmRead = await vmFor('max');
  const vm = PA.buildPlaylistsVM(vmRead, null);
  const html = renderMusicPlaylists(vm);
  assert.match(html, /have not been read yet/);
  assert.match(html, /data-action="playlists-song" data-song="september">Read them now/);
  // A read song with no Spotify rows: the how-to is writer-only.
  globalThis.window = { api: { v2: { discography: { releaseDetail: async () => ({ insights: { available: false }, releaseSources: { available: false } }) }, notifications: { list: async () => ({ events: [] }) } } } };
  try {
    await PA.loadPlaylistSnapshots(FX.max.id);
    await PA.loadPlaylistsSongDetail(FX.max.id, vmRead);
  } finally {
    delete globalThis.window;
  }
  const vm2 = PA.buildPlaylistsVM(vmRead, PA.peekPlaylistSnapshots(FX.max.id));
  const writer = renderMusicPlaylists(vm2, { ctx: { collectRole: 'writer' } });
  const reader = renderMusicPlaylists(vm2, { ctx: { collectRole: 'reader' } });
  assert.match(writer, /Open this song’s Playlists tab in Spotify for Artists/);
  assert.ok(!/Open this song’s Playlists tab/.test(reader), 'writer-only');
  assert.match(reader, /Your team captures these\./);
  assert.match(writer, /No Pandora station chose this song in the captured breakdown\./);
});

test('Delia: every song with a pitch is a column; the default is the newest release with an approval', async () => {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  PA._resetPlaylistSnapshotsCell();
  const vm = PA.buildPlaylistsVM(await vmFor('kit'), null);
  assert.equal(vm.songs.length, vm.matrix.cols.length);
  assert.ok(vm.songs.length > 6, 'more than six songs → the pop-up switcher');
  assert.equal(vm.song.title, 'Rise Up and Wander On');
  const { renderMusicPlaylists } = await import(R('screens', 'music', 'playlists', 'view.js'));
  assert.match(renderMusicPlaylists(vm), /class="sa-select-hidden" data-action="playlists-song"/);
});
