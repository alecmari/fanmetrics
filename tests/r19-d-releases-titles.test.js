'use strict';

// Plan D Releases, Task 2: one page title per music section, drawn by
// pageTitle() (components/page-anatomy.js). The release page keeps the view
// transition name its old title carried, so the grid cover still morphs into
// the page title.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-titles';
const CTX = { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-11-17', releases: [], report: null, syncPlatforms: [] } };

function h1s(html) { return html.match(/<h1[\s>][^>]*>[\s\S]*?<\/h1>/g) || []; }

function oneTitle(html, where) {
  const list = h1s(html);
  assert.equal(list.length, 1, `${where}: exactly one <h1>`);
  assert.match(list[0], /^<h1 class="pa-title"/, `${where}: drawn by pageTitle`);
  return list[0];
}

function release(title) {
  return { id: 'rel-1', releaseId: 'rel-1', title, line2: 'Single', releaseDate: '2026-10-01T00:00:00Z',
    ...streams({ spotify: { lifetime: 120400, gain: 4210 } }) };
}

test('release page: one pageTitle with the release name and the old view-transition name', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const { vtName } = await import(url('core/view-transitions.js'));
  const h = oneTitle(renderReleasePage(release('Paper Moons'), CTX), 'release page');
  assert.match(h, />Paper Moons<\/h1>$/);
  const vt = vtName('release', 'rel-1', 'title', 'detail').trim();
  assert.ok(vt, 'vtName gives an attribute');
  assert.ok(h.includes(vt), `the title carries ${vt}`);
  assert.doesNotMatch(h, /rp-title/);
});

test('release page: a title holding markup comes out escaped', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(release('<script>alert(1)</script>'), CTX);
  const h = oneTitle(html, 'escaped title');
  assert.match(h, /&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h1>$/);
  assert.doesNotMatch(html, /<script>alert/);
});

test('release detail view (no page model path): one pageTitle', async () => {
  const { renderReleaseDetailView } = await import(url('screens/music/release/view.js'));
  const html = renderReleaseDetailView({ id: 'rel-1', title: 'Paper Moons', platforms: [], tracks: [] }, CTX);
  const h = oneTitle(html, 'release detail view');
  assert.ok(h.includes('data-vt-detail='), 'keeps its view-transition name');
  assert.match(h, />Paper Moons<\/h1>$/);
});

test('Pitching: one pageTitle when loading, empty and loaded', async () => {
  const { pitchingSkeleton, renderPlaylistingView } = await import(url('screens/music/pitching/view.js'));
  assert.match(oneTitle(pitchingSkeleton(), 'pitching loading'), />Pitching<\/h1>$/);
  const empty = renderPlaylistingView({ submissions: [] }, { artistName: 'Paper', collectRole: 'writer' });
  assert.match(oneTitle(empty, 'pitching empty'), />Pitching<\/h1>$/);
  const sub = { id: 's1', platformKey: 'spotify', curatorName: 'Night Lists', playlistName: 'Late', statusKey: 'pending', status: 'Pending', songTitle: 'Paper Moons', submittedAt: '2026-11-01' };
  const loaded = renderPlaylistingView({ submissions: [sub], placements: [], songs: [] }, { artistName: 'Paper', collectRole: 'writer' });
  assert.match(oneTitle(loaded, 'pitching loaded'), />Pitching<\/h1>$/);
});

test('Playlists: one pageTitle in every state', async () => {
  const { renderMusicPlaylists } = await import(url('screens/music/playlists/view.js'));
  assert.match(oneTitle(renderMusicPlaylists(null, { pitchesFailed: true }), 'playlists error'), />Playlists<\/h1>$/);
  assert.match(oneTitle(renderMusicPlaylists({ songs: [] }, {}), 'playlists empty'), />Playlists<\/h1>$/);
});

test('the music sources draw no <h1> of their own', () => {
  const fs = require('node:fs');
  for (const f of ['pitching/view.js', 'playlists/view.js', 'release/page.js', 'release/view.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'screens', 'music', f), 'utf8');
    assert.doesNotMatch(src, /<h1[\s>]/, `${f} draws its title through pageTitle`);
  }
});
