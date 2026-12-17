'use strict';

// tests/r19-d-releases-playlists.test.js — 1.9 Plan D, Releases Task 12a:
// Playlists states, followers and the song switcher on the kit.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const V = () => import(url('screens', 'music', 'playlists', 'view.js'));

const WRITER = { activeArtistId: 'art-1', collectRole: 'writer' };
const READER = { activeArtistId: 'art-1', collectRole: 'reader' };

function songs(n, over = {}) {
  return Array.from({ length: n }, (_, i) => ({ key: `song-${i}`, title: over.title || `Song ${i}`, album: i === 0 ? 'Album One' : null }));
}

function vm({ n = 3, followers = 18400, title } = {}) {
  const ss = songs(n, { title });
  return {
    songs: ss, song: ss[0], chosen: { status: 'unread' }, editorial: { available: false, groups: [] },
    pitched: { counts: { approved: 0, declined: 0, awaiting: 0 }, awaitingBy: [], ladder: [], ticks: [], ladderTop: 0, dpAt: null, eventsStatus: 'ok' },
    matrix: {
      rows: [{
        key: 'spotify|caused by rain|x', playlist: 'Caused By Rain', platformKey: 'spotify', url: 'https://open.spotify.com/playlist/abc?si=1',
        curator: 'Lo-Fi Lane', followers, followersFrom: 'pitch', approvals: 3,
        cells: ss.map((s) => ({ song: s.key, state: 'approved' })),
      }],
      cols: ss, threshold: 3, dpAt: null,
    },
    artistFirst: 'Delia', snapshotNote: null,
  };
}

test('no pitched song: one empty state line and one Log a pitch action for a writer; none for a reader', async () => {
  const { renderMusicPlaylists } = await V();
  const empty = { songs: [], song: null, editorial: { available: false, groups: [] } };
  const w = renderMusicPlaylists(empty, { ctx: WRITER });
  assert.equal((w.match(/class="kit-empty__line">No song pitched yet\.</g) || []).length, 1);
  assert.equal((w.match(/data-action="playlisting-log-pitch"/g) || []).length, 1);
  assert.match(w, />Log a pitch…</, 'one label everywhere (WB fix wave)');
  assert.ok(!/Pitches appear here/.test(w), 'no second sentence');
  const r = renderMusicPlaylists(empty, { ctx: READER });
  assert.match(r, /No song pitched yet\./);
  assert.ok(!r.includes('playlisting-log-pitch'), 'a reader is offered no write');
  const ed = renderMusicPlaylists({ ...empty, editorial: { available: true, groups: [{ label: 'Editorial', rows: [{ name: 'Fresh Finds' }] }] } }, { ctx: WRITER });
  assert.match(ed, /Fresh Finds/, 'editorial placements still show under it');
});

test('failed read: one banner line with Retry, no second sentence', async () => {
  const { renderMusicPlaylists } = await V();
  const html = renderMusicPlaylists(null, { pitchesFailed: true, ctx: WRITER });
  assert.match(html, /class="kit-banner/);
  assert.match(html, /Pitch records could not be read\./);
  assert.match(html, /data-action="music-section-set"/);
  assert.match(html, /data-value="playlists"/);
  assert.match(html, />Retry</);
  assert.ok(!/Switch to Pitching/.test(html) && !/kit-empty|mpl2-state/.test(html), 'no second sentence');
});

test('a matrix row head: followers in a number host on the one playlist key; a missing count is a gap', async () => {
  const { renderMusicPlaylists } = await V();
  const { playlistKeyOf } = await import(url('screens', 'music', 'pitching', 'followups-model.js'));
  // WB fix wave: one key for a playlist, the row's link or not (name first).
  const key = playlistKeyOf({ playlistUrl: 'https://open.spotify.com/playlist/abc?si=1', platformKey: 'spotify', playlist: 'Caused By Rain', curator: 'x' });
  assert.equal(key, 'spotify|caused by rain|x');
  const html = renderMusicPlaylists(vm(), { ctx: WRITER });
  assert.match(html, new RegExp(`data-num="playlist:${key.replace(/[|.]/g, '\\$&')}:followers:pitch:`));
  assert.match(html, /data-num-value="18,400"/);
  assert.match(html, /data-num-account="art-1"/);
  const none = renderMusicPlaylists(vm({ followers: null }), { ctx: WRITER });
  const head = none.slice(none.indexOf('mpl2-mx__rh"><span'), none.indexOf('</th>', none.indexOf('mpl2-mx__rh"><span')));
  assert.ok(!head.includes('data-num='), 'no number host for a gap');
  assert.ok(!/0 followers/.test(none));
  assert.match(head, /kit-gap/);
  // the same playlist without its link is the same key; a row naming no playlist falls back to its pitch
  assert.equal(playlistKeyOf({ playlistUrl: '', platformKey: 'spotify', playlist: 'Caused By Rain', curator: 'x' }), key);
  assert.equal(playlistKeyOf({ id: 7 }), 'pitch-7');
});

test('switcher: 3 songs is the kit segmented control with the current song selected; 6 is a select', async () => {
  const { renderMusicPlaylists } = await V();
  const three = renderMusicPlaylists(vm({ n: 3 }), { ctx: WRITER });
  assert.match(three, /class="kit-seg /);
  assert.equal((three.match(/class="kit-seg-tab"/g) || []).length, 3);
  assert.match(three, /aria-selected="true"[^>]*data-action="playlists-song" data-value="song-0"/);
  assert.ok(!three.includes('mpl2-seg'));
  const six = renderMusicPlaylists(vm({ n: 6 }), { ctx: WRITER });
  assert.match(six, /<select[^>]*data-action="playlists-song"/);
  assert.ok(!six.includes('class="kit-seg '));
  const two = renderMusicPlaylists(vm({ n: 2 }), { ctx: WRITER });
  assert.match(two, /class="kit-seg /);
  const one = renderMusicPlaylists(vm({ n: 1 }), { ctx: WRITER });
  assert.ok(!one.includes('kit-seg') && one.includes('Song 0'), 'one song: no control, its title');
  const five = renderMusicPlaylists(vm({ n: 5 }), { ctx: WRITER });
  assert.match(five, /class="kit-seg /);
});

test('a song title with markup is escaped in both switchers', async () => {
  const { renderMusicPlaylists } = await V();
  const bad = '<img onerror=alert(1)>';
  for (const n of [3, 6]) {
    const html = renderMusicPlaylists(vm({ n, title: bad }), { ctx: WRITER });
    assert.ok(!html.includes(bad), `n=${n}: raw title absent`);
    assert.ok(html.includes('&lt;img onerror=alert(1)&gt;'));
  }
});

test('the song handler reads the kit value as well as data-song', async () => {
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'screens', 'music', 'pitching', 'handlers.js'), 'utf8');
  assert.match(src, /dataset\.song \|\| target\.dataset\.value/);
});
