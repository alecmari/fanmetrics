'use strict';

// Releases live-look fix wave, commit 2 (2026-11-17): Playlists has a door
// (Pitching's head) and a way back; the Pitching empty line is on a plate;
// "status last checked" is said once (by the banner); a pitch is shown under
// the recording it was logged for, never a version that shares its title key;
// a release page's crumb names the release; every event mark is focusable and
// named.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const NOW = Date.parse('2026-11-15T18:00:00Z');
const WRITER = { activeArtistId: 'art-1', artistName: 'Delia Marsh', collectRole: 'writer' };

function vm({ capturedAt = '2026-11-13T12:00:00Z' } = {}) {
  return {
    submissions: [
      { id: 1, statusKey: 'pending', platformKey: 'submithub', track: 'Paper Moons', trackKey: 'paper moons', playlist: 'Caused By Rain', curator: 'Lo-Fi Lane', playlistSaves: 18400, datePitched: '2026-11-03', source: 'manual' },
      { id: 2, statusKey: 'pending', platformKey: 'submithub', track: 'Paper Moons', trackKey: 'paper moons', playlist: 'Dawn', curator: 'Dawn Co', playlistSaves: null, datePitched: '2026-11-04', source: 'manual' },
      { id: 4, statusKey: 'accepted', platformKey: 'submithub', track: 'Glass', trackKey: 'glass', playlist: 'Night Owls', curator: 'Owl', datePitched: '2026-10-01', dateResolved: '2026-10-05' },
    ],
    truth: { submithub: { kind: 'plain', capturedAt } },
    releases: [],
    pitchesClock: { newestCapture: '2026-11-14', basis: 'capture' },
    filters: {},
  };
}

test('Pitching carries a keyboard-reachable door to Playlists; Playlists a door back', async () => {
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(vm(), WRITER, { now: NOW });
  const head = /<header class="ptc-head">[\s\S]*?<\/header>/.exec(html)[0];
  assert.match(head, /<button type="button" class="btn sm ghost ptc-pllink" data-action="music-subnav-select" data-value="playlists">Playlists <svg/);
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  for (const v of [null, { songs: [] }]) {
    const pl = renderMusicPlaylists(v, { pitchesFailed: !v, ctx: WRITER });
    assert.match(pl, /<button type="button" class="btn sm ghost mpl2-back" data-action="music-subnav-select" data-value="pitching"><svg[\s\S]*?<\/svg> Pitching<\/button>/);
  }
});

test('Pitching with no pitch on record: the empty line sits on the kit card plate', async () => {
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(null, WRITER, { now: NOW });
  assert.match(html, /<section class="kit-card ptc-emptycard" aria-label="No pitches on record"><div class="kit-empty/);
});

test('"status last checked" is said by the banner alone when the banner shows', async () => {
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const stale = renderPlaylistingView(vm({ capturedAt: '2026-06-15T12:00:00Z' }), WRITER, { now: NOW });
  assert.match(stale, /class="kit-banner/, 'the stale capture draws the banner');
  assert.doesNotMatch(stale, /status last checked/);
  const fresh = renderPlaylistingView(vm(), WRITER, { now: NOW });
  assert.doesNotMatch(fresh, /class="kit-banner/);
  assert.match(fresh, /status last checked Nov 13/, 'with no banner the group still says it once');
});

test('Playlists: a pitch is shown under the recording it was logged for', async () => {
  const { songsOf } = await import(url('adapters', 'playlists-adapter.js'));
  const releases = [
    { id: 'remix', title: 'Home (Cosmo Remix)', releaseDate: '2026-06-01' },
    { id: 'home', title: 'Home', releaseDate: '2025-09-12' },
  ];
  const sub = (id, track) => ({ id, statusKey: 'pending', platformKey: 'submithub', track, trackKey: 'home' });
  const songs = songsOf({ submissions: [sub(1, 'Home')], releases });
  assert.equal(songs.length, 1);
  assert.equal(songs[0].title, 'Home');
  assert.equal(songs[0].releaseId, 'home');
  // A logged title that matches neither recording is shown as logged, credited to none.
  const odd = songsOf({ submissions: [sub(2, 'Home (Acoustic)')], releases });
  assert.equal(odd[0].title, 'Home (Acoustic)');
  assert.equal(odd[0].releaseId, null);
  // One recording under the key: it is that recording.
  const one = songsOf({ submissions: [sub(3, 'home')], releases: [releases[1]] });
  assert.equal(one[0].releaseId, 'home');
});

test('a release page crumb names the release; the cut falls only at the end of the name', () => {
  const app = fs.readFileSync(path.join(SOCIAL, 'app.js'), 'utf8');
  assert.match(app, /navSections: \{ musicSection: state\.musicSection, exploreSeg: state\.exploreSeg, releaseTitle: /);
  const shell = fs.readFileSync(path.join(SOCIAL, 'layout', 'shell.js'), 'utf8');
  assert.match(shell, /s\.musicSection === 'release'\) return \{ parent: item\.label, leaf: \(typeof s\.releaseTitle === 'string' && s\.releaseTitle\.trim\(\)\) \? s\.releaseTitle\.trim\(\) : 'Release' \}/);
  const css = fs.readFileSync(path.join(SOCIAL, 'styles', '03-sidebar.css'), 'utf8');
  assert.match(css, /#chrome \.tb-title:has\(\.tb-title-parent\) \.tb-title-leaf \{ min-width: 0; overflow: hidden; text-overflow: ellipsis;/);
});

test('every event mark is focusable and named; focus shows the hover card', async () => {
  const { eventMarkersSvg } = await import(url('components', 'chart-events.js'));
  const out = eventMarkersSvg({
    events: [
      { date: '2026-10-27', kind: 'calendar', label: 'Demo interview' },
      { date: '2026-10-27', kind: 'calendar', label: 'Home release show' },
    ],
    xOf: () => 100, baselineY: 50,
  });
  const g = /<g class="chart-evt [^>]*>/.exec(out.svg)[0];
  assert.match(g, /tabindex="0"/);
  assert.match(g, /aria-label="Event: Demo interview; Event: Home release show, Oct 27, 2026"/);
  const tip = fs.readFileSync(path.join(SOCIAL, 'components', 'chart-tooltip.js'), 'utf8');
  assert.match(tip, /document\.addEventListener\('focusin', onFocusIn, true\);/);
});
