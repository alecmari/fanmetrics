'use strict';

// tests/r19-d-releases-wb-fixwave.test.js — 1.9 Plan D, Releases whole-branch
// fix wave, commit 2: Playlists opens Log a pitch where it is pressed; the
// matrix followers keep their reading date; one playlist key for Awaiting,
// Pitch next and the matrix; Pitch next followers in a number host; the song
// switcher tells two songs of one title apart; a curator badge beside its
// name is not read twice; the lead's fact line in sentence case and every
// lead figure names its artist.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const _ls = new Map();
globalThis.localStorage = { getItem: (k) => (_ls.has(k) ? _ls.get(k) : null), setItem: (k, v) => { _ls.set(k, String(v)); }, removeItem: (k) => { _ls.delete(k); } };

const NOW = Date.parse('2026-11-15T18:00:00Z');
const ART = 'art-1';
const WRITER = { activeArtistId: ART, artistName: 'Delia Marsh', collectRole: 'writer' };
const LINK = 'https://open.spotify.com/playlist/abc';

// One playlist pitched four songs: three approved (one row with its link, two
// without), one still waiting (no link). Another playlist waits with a link.
function submissions() {
  const base = { platformKey: 'spotify', playlist: 'Caused By Rain', curator: 'Lo-Fi Lane', source: 'manual' };
  return [
    { ...base, id: 11, statusKey: 'accepted', track: 'Alpha', trackKey: 'alpha', playlistUrl: `${LINK}?si=1`, playlistSaves: 18400, datePitched: '2026-09-01', dateResolved: '2026-09-05' },
    { ...base, id: 12, statusKey: 'accepted', track: 'Bravo', trackKey: 'bravo', playlistUrl: '', playlistSaves: 18100, datePitched: '2026-09-10', dateResolved: '2026-09-15' },
    { ...base, id: 13, statusKey: 'accepted', track: 'Charlie', trackKey: 'charlie', playlistUrl: '', playlistSaves: null, datePitched: '2026-10-01', dateResolved: '2026-10-05' },
    { ...base, id: 14, statusKey: 'pending', track: 'Delta', trackKey: 'delta', playlistUrl: '', playlistSaves: 18100, datePitched: '2026-11-03' },
  ];
}
function pitchingVm() {
  return {
    submissions: submissions(),
    truth: { submithub: { kind: 'plain', capturedAt: '2026-11-13T12:00:00Z' } },
    releases: [], pitchesClock: { newestCapture: '2026-11-14', basis: 'capture' }, filters: {},
  };
}
const SNAP = { artistId: ART, settled: true, playlists: [{ playlistUrl: LINK, latest: 19250, latestAt: '2026-11-10' }] };

// The ref prefix every followers host of one playlist carries.
const prefixes = (html) => [...html.matchAll(/data-num="(playlist:[^"]*?:followers)(?::[^"]*)?"/g)].map((m) => m[1]);

// ── I-3: Log a pitch on Playlists ───────────────────────────────────────────
test('I-3: "Log a pitch…" on the Playlists empty state opens the dialog there, focus aimed at its first field; closing leaves nothing set', async () => {
  globalThis.window = { api: { v2: { playlistFollowers: { list: async () => ({ playlists: [] }) } } } };
  const PA = await import(url('adapters', 'playlists-adapter.js'));
  await PA.loadPlaylistSnapshots('art-9'); PA.markPlaylistsSettled('art-9');
  const V = await import(url('screens', 'music', 'view.js'));
  const PH = await import(url('screens', 'music', 'pitching', 'handlers.js'));
  const ctx = {
    activeArtistId: 'art-9', artistName: 'Delia', collectRole: 'writer', route: 'music', musicSection: 'playlists',
    workspace: { artists: [{ id: 'art-9', name: 'Delia' }] },
    playlisting: { submissions: [], truth: null, pitchDedupe: null, filters: { statuses: [], tracks: [], platforms: [] } },
    discography: { releases: [] }, _rerenderWithLoad() {},
  };
  const before = V.renderMusicView(null, ctx);
  assert.match(before, /data-action="playlisting-log-pitch"[^>]*>(<span[^>]*>)?Log a pitch…</, 'one label everywhere');
  assert.doesNotMatch(before, /lp-modal/);
  PH.actions['playlisting-log-pitch']({ dataset: {} }, ctx, 'click');
  const open = V.renderMusicView(null, ctx);
  assert.match(open, /class="lp-modal[^"]*"[^>]*role="dialog" aria-modal="true" aria-label="Log a pitch"/, 'the dialog is drawn where it was asked for');
  assert.match(open, /class="lp-input"/, 'with its first field');
  PH.actions['playlisting-log-pitch-close']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.playlistingLogPitchOpen, false);
  ctx.musicSection = 'pitching';
  assert.doesNotMatch(V.renderMusicView(null, ctx), /lp-modal/, 'Pitching opens with no dialog nobody asked for');
});

// ── I-4 and one key ─────────────────────────────────────────────────────────
test('I-4: a matrix row keeps its reading date: the number menu carries it and its label says it is a dated reading', async () => {
  const { buildPlaylistsVM } = await import(url('adapters', 'playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  const pvm = buildPlaylistsVM(pitchingVm(), SNAP);
  const row = pvm.matrix.rows[0];
  assert.equal(row.followersFrom, 'snapshot');
  assert.equal(row.followersAt, '2026-11-10');
  const html = renderMusicPlaylists(pvm, { ctx: WRITER });
  const host = html.match(/<span class="n" data-num="playlist:[^"]*:followers:snapshot"[^>]*>/);
  assert.ok(host, 'a dated reading is named as one in its ref');
  assert.match(host[0], /data-num-value="19,250"/);
  assert.match(host[0], /data-num-asof="2026-11-10"/);
  assert.match(host[0], /data-num-label="Caused By Rain followers on Spotify, dated reading"/);
  assert.match(host[0], /data-num-account="art-1"/);
  // without a reading the pitch record's figure says it is not dated
  const plain = renderMusicPlaylists(buildPlaylistsVM(pitchingVm(), { artistId: ART, settled: true, playlists: [] }), { ctx: WRITER });
  const p = plain.match(/<span class="n" data-num="playlist:[^"]*:followers:pitch:11"[^>]*>/);
  assert.ok(p, 'the pitch record figure names the record it came from');
  assert.match(p[0], /data-num-label="Caused By Rain followers on Spotify, from the pitch record, not dated"/);
  assert.doesNotMatch(p[0], /data-num-asof/);
});

test('one playlist key: Awaiting, Pitch next and the matrix build the same key for one playlist, link or no link on the row', async () => {
  const { buildPlaylistsVM } = await import(url('adapters', 'playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const { playlistKeyOf } = await import(url('screens', 'music', 'pitching', 'followups-model.js'));
  const [withLink, , , waiting] = submissions();
  assert.equal(playlistKeyOf(withLink), playlistKeyOf(waiting), 'the row with the link and the row without name one playlist');
  const pvm = buildPlaylistsVM(pitchingVm(), SNAP);
  assert.equal(pvm.matrix.rows[0].key, playlistKeyOf(withLink), 'the matrix groups by the same function');
  const matrix = new Set(prefixes(renderMusicPlaylists(pvm, { ctx: WRITER })));
  const pitching = renderPlaylistingView(pitchingVm(), WRITER, { now: NOW });
  const awaitRow = pitching.slice(pitching.indexOf('data-row-key="await:14"'), pitching.indexOf('</li>', pitching.indexOf('data-row-key="await:14"')));
  const awaiting = new Set(prefixes(awaitRow));
  assert.equal(matrix.size, 1);
  assert.deepEqual([...awaiting], [...matrix], 'one prefix names one playlist on both pages');
  const next = pitching.slice(pitching.indexOf('ptc-lane--next'), pitching.indexOf('</section>', pitching.indexOf('ptc-lane--next')));
  assert.deepEqual([...new Set(prefixes(next))], [...matrix], 'Pitch next names it the same way');
});

test('a pitch record figure and a dated reading of one playlist never share a ref', async () => {
  const { buildPlaylistsVM } = await import(url('adapters', 'playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const refs = (html) => [...html.matchAll(/data-num="(playlist:[^"]*)"[^>]*data-num-value="([^"]*)"/g)].map((m) => [m[1], m[2]]);
  const all = [...refs(renderMusicPlaylists(buildPlaylistsVM(pitchingVm(), SNAP), { ctx: WRITER })), ...refs(renderPlaylistingView(pitchingVm(), WRITER, { now: NOW }))];
  const byRef = new Map();
  for (const [ref, v] of all) {
    if (byRef.has(ref)) assert.equal(byRef.get(ref), v, `${ref} names one number`);
    byRef.set(ref, v);
  }
  assert.ok(all.some(([r]) => r.endsWith(':followers:snapshot')));
  assert.ok(all.some(([r]) => /:followers:pitch:14$/.test(r)), 'the waiting row names its own record');
});

test('Awaiting: a followers figure from the pitch record says "not dated" and carries no date', async () => {
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(pitchingVm(), WRITER, { now: NOW });
  const row = html.slice(html.indexOf('data-row-key="await:14"'), html.indexOf('</li>', html.indexOf('data-row-key="await:14"')));
  const host = row.match(/<span class="n" data-num="[^"]*"[^>]*>/)[0];
  assert.match(host, /data-num-label="Caused By Rain followers on Spotify, from the pitch record, not dated"/);
  assert.doesNotMatch(host, /data-num-asof/);
  assert.doesNotMatch(html, /as the platform last showed them/);
});

test('Pitch next: followers is a number host like Awaiting\'s (number menu, artist, source)', async () => {
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(pitchingVm(), WRITER, { now: NOW });
  const next = html.slice(html.indexOf('ptc-lane--next'), html.indexOf('</section>', html.indexOf('ptc-lane--next')));
  const host = next.match(/<span class="n" data-num="playlist:[^"]*:followers:pitch:11"[^>]*>18,400<\/span> followers/);
  assert.ok(host, 'the highest pitch record figure, in a number host');
  assert.match(host[0], /data-num-account="art-1"/);
  assert.match(host[0], /data-context-action="num-menu"/);
  assert.match(host[0], /not dated/);
});

// ── K2 switcher ─────────────────────────────────────────────────────────────
test('K2 switcher: two songs with one title read "title · album", in sight and in the accessible name', async () => {
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  const ss = [{ key: 'intro-a', title: 'Intro', album: 'First Light' }, { key: 'intro-b', title: 'Intro', album: 'Late Hours' }, { key: 'glass', title: 'Glass', album: 'Late Hours' }];
  const vm = {
    songs: ss, song: ss[0], chosen: { status: 'unread' }, editorial: { available: false, groups: [] },
    pitched: { counts: { approved: 0, declined: 0, awaiting: 0 }, awaitingBy: [], ladder: [], ticks: [], ladderTop: 0, dpAt: null, eventsStatus: 'ok' },
    matrix: { rows: [], cols: ss, threshold: 3, dpAt: null }, artistFirst: 'Delia', snapshotNote: null,
  };
  const html = renderMusicPlaylists(vm, { ctx: WRITER });
  const seg = html.slice(html.indexOf('mpl2-switch'), html.indexOf('</div>', html.indexOf('mpl2-switch')));
  const text = seg.replace(/<[^>]+>/g, '|');
  assert.match(text, /Intro · First Light/);
  assert.match(text, /Intro · Late Hours/);
  assert.match(text, /\|Glass\|/, 'a title of its own stays as it is');
});

// ── curator badge ───────────────────────────────────────────────────────────
test('a curator badge beside its visible name is hidden from assistive tech; the matrix and ladder use the same badge', async () => {
  const { buildPlaylistsVM } = await import(url('adapters', 'playlists-adapter.js'));
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const { renderCurators } = await import(url('screens', 'music', 'pitching', 'curators-view.js'));
  const BADGE = /<span class="kit-curator" aria-hidden="true">LL<\/span><span class="ptc-cur__n">Lo-Fi Lane<\/span>/;
  const pitching = renderPlaylistingView(pitchingVm(), WRITER, { now: NOW });
  assert.match(pitching, BADGE);
  assert.doesNotMatch(pitching, /class="kit-curator" role="img"/, 'the name is read once');
  assert.match(renderPlaylistingView(pitchingVm(), { ...WRITER, playlistingViewMode: 'log' }, { now: NOW }), BADGE);
  assert.match(renderCurators(pitchingVm(), WRITER), BADGE);
  const pvm = buildPlaylistsVM(pitchingVm(), SNAP, { song: 'alpha' });
  const playlists = renderMusicPlaylists(pvm, { ctx: WRITER });
  const matrix = playlists.slice(playlists.indexOf('mpl2-matrix'));
  assert.match(matrix, BADGE, 'the matrix row head');
  const ladder = playlists.slice(playlists.indexOf('class="mpl2-lad"'), playlists.indexOf('</ol>'));
  assert.match(ladder, BADGE, 'the ladder row');
});

// ── the lead ────────────────────────────────────────────────────────────────
test('lead: the fact line is in sentence case and every lead figure names its artist (V4)', async () => {
  const { renderPlaylistingView } = await import(url('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(pitchingVm(), WRITER, { now: NOW });
  const lead = html.slice(html.indexOf('<section class="ptc-lead'), html.indexOf('</section>', html.indexOf('<section class="ptc-lead')));
  assert.match(lead.replace(/<[^>]+>/g, ''), /By pitch date, to Nov 14/);
  const hosts = [...lead.matchAll(/<span[^>]*data-num="pitching:[^"]*"[^>]*>/g)].map((m) => m[0]);
  assert.ok(hosts.length >= 3, 'accepted, rate and oldest');
  for (const h of hosts) assert.match(h, /data-num-account="art-1"/, h);
  assert.ok(hosts.some((h) => /:accepted:last-90"/.test(h)) && hosts.some((h) => /:accepted:prev-90"/.test(h)));
});
