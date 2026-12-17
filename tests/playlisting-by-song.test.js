'use strict';

// 3.5 — Playlisting per-song surfaces: Track column, song filter, "By song"
// section.
//
// The pitch data always carried trackTitle (adapter mapSubmission → row.track)
// but the screen never rendered it. These tests lock in the per-song feature:
//   - Track column (after Playlist): sortable like the others; '' renders an
//     honest muted '—' and SINKS LAST under track sort regardless of direction
//     (view.js applyFilter missing-value rule U-1).
//   - Song filter: a third <select> (playlisting-set-track) listing the
//     adapter's distinct trimmed tracks; selecting one filters the table AND
//     recomputes the funnel + KPI band from the slice (§5) — a per-song funnel
//     through the EXISTING compute path.
//   - "By song" section between the funnel and the table: one card per song
//     (top-8 by pitched + expander), each with pitched/accepted/placed counts,
//     acceptance rate, per-platform pitched/accepted split, and a mini funnel
//     via the shared funnel() primitive. Cards carry the delegated
//     playlisting-set-song action; the "(no track recorded)" bucket is last and
//     NOT clickable. Section + song select are hidden entirely when no row has
//     a recorded track (hide-unavailable §2).
//   - All user-derived text (track titles!) is escaped; no inline handlers.
//
// Conventions follow tests/playlisting-fidelity.test.js (render the real view
// from a realistic VM; assert on the HTML string).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function loadView() {
  const mod = await import(
    'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod.renderPlaylistingView;
}

async function loadHandlers() {
  const mod = await import(
    'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'handlers.js')
  );
  return mod.actions;
}

// Mapped-row factory (the shape adapter.js mapSubmission emits).
let _id = 0;
function row({ track = '', statusKey = 'pending', platformKey = 'groover', platformName = 'Groover', curator = 'Cur', playlist = 'List', datePitched = '2026-05-01' } = {}) {
  _id++;
  const titleMap = { accepted: 'Accepted', rejected: 'Rejected', pending: 'Pending' };
  return {
    id: String(_id),
    curator,
    playlist,
    playlistUrl: '',
    platformKey,
    platformName,
    statusKey,
    statusLabel: titleMap[statusKey] || statusKey,
    statusTone: statusKey === 'accepted' ? 'pos' : statusKey === 'rejected' ? 'neg' : 'muted',
    track,
    datePitched,
    dateResolved: null,
    feedback: '',
    creditsNum: null,
    credits: '—',
    source: 'extension',
    sourceBadge: 'From extension',
  };
}

function vmFor(submissions, tracks) {
  return {
    summary: [{ label: 'Total pitched', value: String(submissions.length), sub: null }],
    funnel: { submitted: submissions.length, responded: 0, accepted: 0, placed: 0 },
    filters: {
      statuses: [{ value: 'accepted', label: 'Accepted' }, { value: 'rejected', label: 'Rejected' }, { value: 'pending', label: 'Pending' }],
      platforms: [{ value: 'groover', label: 'Groover' }, { value: 'dailyplaylists', label: 'Daily Playlists' }],
      tracks: (tracks || []).map((t) => ({ value: t, label: t })),
    },
    submissions,
  };
}

const ctx = { artistName: 'Elias Thorne III' };

// 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk this file pinned is
// replaced by Pitching › Follow-ups | Curators | Log (DESIGN-1.6 §5.4,
// decision 6: the kanban, the funnel and the "By song" cards are deleted).
// The invariants survive and are pinned on their successors:
//   · the Track column, the song filter, the sink-last rule and escaping →
//     the Log tab (a real <table>, the song is the row header);
//   · the per-song counts and rate → Performance › "By song" (collapsed on
//     Follow-ups), approved ÷ decided, the one rate;
//   · the "no track" bucket → one honest note under that table.
const logCtx = { ...ctx, playlistingViewMode: 'log', playlistingRowsPerPage: 50 };
function logBody(html) {
  const i = html.indexOf('<tbody>');
  return i < 0 ? '' : html.slice(i, html.indexOf('</tbody>', i));
}
async function withKeys(rows) {
  const { trackKey } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'title-key.js'));
  return rows.map((r) => ({ ...r, trackKey: trackKey(r.track || '') }));
}
function perfSongs(html) {
  const i = html.indexOf('<caption>By song</caption>');
  if (i < 0) return [];
  const t = html.slice(i, html.indexOf('</table>', i));
  return [...t.matchAll(/<tr><th scope="row">([\s\S]*?)<\/th>/g)].map((m) => m[1]);
}

// ── Track column (the Log) ────────────────────────────────────────────────────

test('track column: header after Playlist, sortable; cells show the track', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([
    row({ track: 'Neon Nights', statusKey: 'accepted' }),
    row({ track: '', statusKey: 'pending' }),
  ], ['Neon Nights']);
  const html = renderPlaylistingView(vm, logCtx);
  assert.match(html, /data-action="playlisting-sort" data-sort-key="track"/, 'track header sortable');
  // 2026-09-25 w2b1: the song leads the row (it is the row header); then
  // playlist · curator, then platform.
  const trackTh = html.indexOf('data-sort-key="track"');
  const playlistTh = html.indexOf('data-sort-key="playlist"');
  const platformTh = html.indexOf('data-sort-key="platform"');
  assert.ok(trackTh < playlistTh && playlistTh < platformTh, 'Song, then Playlist · curator, then Platform');
  // 1.9 Plan D Task 11a: the Log is the kit's K12 table; the song leads the row.
  assert.match(html, /<tr class="kit-table__row"[^>]*><td class="kit-table__c"><span class="ptc-log__song">Neon Nights<\/span><\/td>/, 'track cell leads the row');
});

test('track column: missing track renders a muted em-dash', async () => {
  const renderPlaylistingView = await loadView();
  const html = renderPlaylistingView(vmFor([row({ track: '' })], []), logCtx);
  // 2026-09-25 w2b1: absence is said in words, muted, never a bare dash.
  assert.match(html, /<td class="kit-table__c"><span class="ptc-log__song"><span class="ptc-absent">song not recorded<\/span><\/span><\/td>/, 'honest muted absence for no track');
});

test('track column: rows missing a track sink last under track sort, both directions', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([
    row({ track: '', curator: 'NoTrack' }),
    row({ track: 'Zenith', curator: 'ZCur' }),
    row({ track: 'Aurora', curator: 'ACur' }),
  ], ['Aurora', 'Zenith']);
  for (const dir of ['asc', 'desc']) {
    const html = logBody(renderPlaylistingView(vm, { ...logCtx, playlistingSort: { key: 'track', dir } }));
    const aIdx = html.indexOf('ACur');
    const zIdx = html.indexOf('ZCur');
    const nIdx = html.indexOf('NoTrack');
    assert.ok(aIdx !== -1 && zIdx !== -1 && nIdx !== -1, `all rows present (${dir})`);
    assert.ok(nIdx > aIdx && nIdx > zIdx, `missing-track row sinks last (${dir})`);
    if (dir === 'asc') assert.ok(aIdx < zIdx, 'Aurora before Zenith asc');
    else assert.ok(zIdx < aIdx, 'Zenith before Aurora desc');
  }
});

test('track column: awaiting + imported husk rows keep the column count (track cell present)', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([
    { ...row({ track: 'Neon Nights', statusKey: 'pending' }), curator: '—', playlist: '—' },
    { ...row({ track: '', statusKey: 'accepted' }), curator: '—', playlist: '—' },
  ], ['Neon Nights']);
  const html = renderPlaylistingView(vm, logCtx);
  // 2026-09-25 w2b1: a real <table>; every row carries one cell per header.
  const head = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>'));
  const headerCols = (head.match(/<th scope="col"/g) || []).length;
  assert.equal(headerCols, 7, 'Song, Playlist · curator, Platform, Status, Pitched, Decided, Actions');
  const rows = logBody(html).split('<tr class="kit-table__row"').slice(1);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    const cells = (r.match(/<t[hd][\s>]/g) || []).length;
    assert.equal(cells, headerCols, 'every row spans every header column');
    assert.match(r, /ptc-log__actw/, 'every row carries the actions cell');
  }
  assert.match(rows[0] + rows[1], /Neon Nights/, 'the awaiting row still shows its track');
  assert.match(rows[0] + rows[1], /playlist and curator not recorded/, 'the husk says what is missing');
});

test('track column: track titles with HTML metacharacters are escaped', async () => {
  const renderPlaylistingView = await loadView();
  const evil = '<img src=x onerror=alert(1)>"&\'';
  const vm = vmFor([row({ track: evil, statusKey: 'accepted' })], [evil]);
  for (const c of [logCtx, ctx]) {
    const html = renderPlaylistingView(vm, c);
    assert.ok(!/<img src=x/.test(html), 'raw tag never reaches the DOM');
    assert.ok(!html.includes(evil), 'raw payload (incl. quote) never appears unescaped');
    assert.ok(!/on(click|change|input)=/i.test(html), 'no inline handlers anywhere');
  }
  assert.match(renderPlaylistingView(vm, logCtx), /&lt;img src=x/, 'track rendered as escaped entities');
});

// ── Song filter (the Log) ────────────────────────────────────────────────────

test('song filter: third select renders with All songs + distinct tracks', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([
    row({ track: 'Neon Nights' }),
    row({ track: 'Aurora' }),
  ], ['Aurora', 'Neon Nights']);
  const html = renderPlaylistingView(vm, logCtx);
  assert.match(html, /data-action="playlisting-set-track"/, 'song select present');
  assert.match(html, /Every song/, '2026-09-25 w2b1: "Every song" is the default option');
  assert.match(html, /aria-label="Filter by song"/, 'labelled for a11y');
});

test('song filter: hidden entirely when no row has a recorded track', async () => {
  const renderPlaylistingView = await loadView();
  const html = renderPlaylistingView(vmFor([row({ track: '' })], []), logCtx);
  assert.ok(!/playlisting-set-track/.test(html), 'no dead song dropdown without track data');
});

test('song filter: selecting a song filters the table AND recomputes a per-song funnel (§5)', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([
    row({ track: 'Neon Nights', statusKey: 'accepted', curator: 'KeepMe' }),
    row({ track: 'Neon Nights', statusKey: 'rejected', curator: 'KeepMe2' }),
    row({ track: 'Neon Nights', statusKey: 'pending', curator: 'KeepMe3' }),
    row({ track: 'Aurora', statusKey: 'accepted', curator: 'DropMe' }),
  ], ['Aurora', 'Neon Nights']);
  const html = renderPlaylistingView(vm, { ...logCtx, playlistingFilter: { status: '', platform: '', track: 'Neon Nights' } });
  const tbl = logBody(html);
  assert.ok(tbl.includes('KeepMe'), 'song rows kept');
  assert.ok(!tbl.includes('DropMe'), 'other songs filtered out of the table');
  // 2026-09-25 w2b1: the funnel is deleted; the Log says what the slice is.
  assert.match(html, /<p class="ptc-log__count n">3 of 4 pitches<\/p>/, 'the count names the slice and the whole');
});

test('song filter: funnel subtitle combines song/status with the funnel platform', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([
    row({ track: 'Neon Nights', statusKey: 'accepted', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Neon Nights', statusKey: 'pending', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Aurora', statusKey: 'accepted', platformKey: 'dailyplaylists', platformName: 'Daily Playlists' }),
  ], ['Aurora', 'Neon Nights']);
  // 2026-09-25 w2b1: status + platform + song combine on the Log's one filter row.
  const html = renderPlaylistingView(vm, { ...logCtx, playlistingFilter: { status: 'accepted', platform: 'groover', track: 'Neon Nights' } });
  assert.match(html, /<p class="ptc-log__count n">1 of 3 pitches<\/p>/, 'combined slice');
  assert.equal((logBody(html).match(/<tr class="kit-table__row"/g) || []).length, 1);
});

// ── Handlers (delegated actions) ─────────────────────────────────────────────

test('handlers: playlisting-set-track stores the track on a FRESH filter object (change only)', async () => {
  const actions = await loadHandlers();
  let rerenders = 0;
  const filter = { status: 'accepted', platform: '', track: '' };
  const fakeCtx = { playlistingFilter: filter, _rerenderWithLoad: () => { rerenders++; } };
  actions['playlisting-set-track']({ value: 'Neon Nights' }, fakeCtx, 'change');
  assert.equal(fakeCtx.playlistingFilter.track, 'Neon Nights');
  assert.equal(fakeCtx.playlistingFilter.status, 'accepted', 'other filter keys preserved');
  assert.notEqual(fakeCtx.playlistingFilter, filter, 'fresh object, not in-place mutation');
  assert.equal(rerenders, 1);
  // Non-change events ignored (native select fires input/click too).
  actions['playlisting-set-track']({ value: 'Aurora' }, fakeCtx, 'click');
  assert.equal(fakeCtx.playlistingFilter.track, 'Neon Nights', 'click ignored');
});

// ── "By song" → Performance › By song (2026-09-25 optimize-16 w2b1) ──────────

test('by song: section renders between the funnel and the table with one card per song', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: 'Neon Nights', statusKey: 'accepted', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Neon Nights', statusKey: 'rejected', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Neon Nights', statusKey: 'accepted', platformKey: 'dailyplaylists', platformName: 'Daily Playlists' }),
    row({ track: 'Aurora', statusKey: 'pending', platformKey: 'groover', platformName: 'Groover' }),
  ]), ['Aurora', 'Neon Nights']);
  const html = renderPlaylistingView(vm, ctx);
  // Performance is collapsed (a <details>) under the lanes, and holds the table.
  assert.match(html, /<details class="ptc-card ptc-perf">/);
  assert.ok(html.indexOf('ptc-lanes') < html.indexOf('ptc-perf'), 'Performance sits under the lanes');
  assert.deepEqual(perfSongs(html), ['Neon Nights', 'Aurora'], 'one row per song, most-pitched first');
});

test('by song: card shows counts, acceptance rate, platform split, and a mini funnel', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: 'Neon Nights', statusKey: 'accepted', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Neon Nights', statusKey: 'rejected', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Neon Nights', statusKey: 'accepted', platformKey: 'dailyplaylists', platformName: 'Daily Playlists' }),
    row({ track: 'Neon Nights', statusKey: 'pending', platformKey: 'dailyplaylists', platformName: 'Daily Playlists' }),
  ]), ['Neon Nights']);
  const html = renderPlaylistingView(vm, ctx);
  const t = html.slice(html.indexOf('<caption>By song</caption>'));
  // Pitches 4 · approved 2 · declined 1 · awaiting 1 · 66.7% = 2 of 3 decided.
  assert.match(t, /<tr><th scope="row">Neon Nights<\/th><td class="r n">4<\/td><td class="r n">2<\/td><td class="r n">1<\/td><td class="r n">1<\/td><td class="r n"><span class="ptc-rate">66\.7%<\/span><span class="ptc-rate__sub">2 of 3<\/span><\/td><\/tr>/);
  // The platform split is its own table ("By platform").
  assert.match(html, /<caption>By platform<\/caption>/);
});

test('by song: cards carry the delegated song-filter action; active card highlighted', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: 'Neon Nights', statusKey: 'accepted' }),
    row({ track: 'Aurora', statusKey: 'pending' }),
  ]), [{ value: 'neon nights', label: 'Neon Nights' }, { value: 'aurora', label: 'Aurora' }].map((o) => o.label));
  vm.filters.tracks = [{ value: 'aurora', label: 'Aurora' }, { value: 'neon nights', label: 'Neon Nights' }];
  // 2026-09-25 w2b1: the song filter is the Log's select; the chosen song is its value.
  const html = renderPlaylistingView(vm, { ...logCtx, playlistingFilter: { status: '', platform: '', track: 'neon nights' } });
  assert.match(html, /data-action="playlisting-set-track"/);
  assert.match(html, /<option value="neon nights" selected>/, 'the chosen song is the select’s value');
  assert.equal((logBody(html).match(/<tr class="kit-table__row"/g) || []).length, 1, 'filtered by the canonical key');
});

test('by song: section ignores the song filter (stays a navigation device) but is governed by the page SCOPE', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: 'Neon Nights', statusKey: 'accepted', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Aurora', statusKey: 'pending', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Borealis', statusKey: 'pending', platformKey: 'dailyplaylists', platformName: 'Daily Playlists' }),
  ]), ['Aurora', 'Borealis', 'Neon Nights']);
  // 2026-09-25 w2b1: Performance reports the whole record; Log filters never slice it.
  const html = renderPlaylistingView(vm, { ...ctx, playlistingFilter: { status: '', platform: 'groover', track: 'neon nights' } });
  assert.deepEqual([...perfSongs(html)].sort(), ['Aurora', 'Borealis', 'Neon Nights']);
});

test('by song: no-track rows form one honest bucket — last, unlabelled-as-button, never clickable', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: '', statusKey: 'accepted', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: '', statusKey: 'pending', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: '', statusKey: 'pending', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: 'Neon Nights', statusKey: 'pending' }),
  ]), ['Neon Nights']);
  const html = renderPlaylistingView(vm, ctx);
  // 2026-09-25 w2b1: one note under the song table; never a row, never a button.
  assert.deepEqual(perfSongs(html), ['Neon Nights']);
  assert.match(html, /3 pitches have no song recorded and appear only in the platform totals\./);
  assert.ok(!/No track linked/.test(html), 'old fake title never rendered');
});

test('by song: no-track bucket shows non-groover copy for SubmitHub-only rows', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: '', statusKey: 'accepted', platformKey: 'submithub', platformName: 'SubmitHub' }),
    row({ track: '', statusKey: 'pending', platformKey: 'submithub', platformName: 'SubmitHub' }),
    row({ track: 'Neon Nights', statusKey: 'pending' }),
  ]), ['Neon Nights']);
  const html = renderPlaylistingView(vm, ctx);
  assert.match(html, /2 pitches have no song recorded/, '2026-09-25 w2b1: one note, the count');
  assert.ok(!/Capture your Groover Campaigns page/.test(html), 'no Groover copy');
});

test('by song: no-track bucket shows mixed copy for both Groover and non-Groover rows', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor(await withKeys([
    row({ track: '', statusKey: 'accepted', platformKey: 'groover', platformName: 'Groover' }),
    row({ track: '', statusKey: 'pending', platformKey: 'submithub', platformName: 'SubmitHub' }),
    row({ track: 'Neon Nights', statusKey: 'pending' }),
  ]), ['Neon Nights']);
  const html = renderPlaylistingView(vm, ctx);
  assert.match(html, /2 pitches have no song recorded/, '2026-09-25 w2b1: one note, the count');
  // The per-platform split lives in "By platform".
  assert.match(html, /<tr><th scope="row">Groover<\/th>/);
  assert.match(html, /<tr><th scope="row">SubmitHub<\/th>/);
});

test('by song: section + bucket hidden entirely when NO row has a recorded track', async () => {
  const renderPlaylistingView = await loadView();
  const vm = vmFor([row({ track: '' }), row({ track: '' })], []);
  const html = renderPlaylistingView(vm, ctx);
  assert.ok(!/id="pd-bysong-h"/.test(html), 'no by-song section without track data (hide-unavailable)');
  assert.ok(!/Unlinked pitches/.test(html), 'no orphan bucket');
});

test('by song: top-6 cap + Show all expander (release-detail pattern)', async () => {
  const renderPlaylistingView = await loadView();
  const tracks = Array.from({ length: 11 }, (_, i) => `Song ${String(i + 1).padStart(2, '0')}`);
  const submissions = [];
  tracks.forEach((t, i) => {
    for (let n = 0; n < 12 - i; n++) submissions.push(row({ track: t, statusKey: 'pending' }));
  });
  submissions.push(row({ track: '' }));
  const vm = vmFor(await withKeys(submissions), tracks);
  // 2026-09-25 w2b1: Performance is already collapsed, so its song table lists
  // every song, most-pitched first, with no second expander inside it.
  const html = renderPlaylistingView(vm, ctx);
  assert.deepEqual(perfSongs(html), tracks);
  assert.ok(!/playlisting-songs-expand/.test(html));
  assert.match(html, /1 pitch has no song recorded/);
});

test('by song: no expander at 6 songs or fewer', async () => {
  const renderPlaylistingView = await loadView();
  const tracks = Array.from({ length: 6 }, (_, i) => `Song ${i + 1}`);
  const vm = vmFor(tracks.map((t) => row({ track: t })), tracks);
  const html = renderPlaylistingView(vm, ctx);
  assert.ok(!/playlisting-songs-expand/.test(html), 'no dead expander under the cap');
});

test('by song: track titles with HTML metacharacters are escaped in cards + data-track', async () => {
  const renderPlaylistingView = await loadView();
  const evil = '<script>alert(1)</script>"&';
  const vm = vmFor(await withKeys([row({ track: evil, statusKey: 'accepted' })]), [evil]);
  // 2026-09-25 w2b1: escaped in the Performance table and in the Log.
  for (const c of [ctx, logCtx]) {
    const html = renderPlaylistingView(vm, c);
    assert.ok(!/<script>alert/.test(html), 'raw script tag never appears');
    assert.ok(!html.includes(evil), 'raw payload (incl. quote) never appears unescaped');
    assert.match(html, /&lt;script&gt;alert/, 'title escaped');
  }
});

// ── Handlers: by-song card click + expander ──────────────────────────────────

