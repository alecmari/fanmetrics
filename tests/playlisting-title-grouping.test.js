'use strict';

// tests/playlisting-title-grouping.test.js — canonical title grouping in the
// playlisting screens.
//
// Problem: "Paper Lanterns" and "Paper Lanterns (Cover of Old Band)" showed up as
// TWO separate tracks on the playlisting tab. The fix: the adapter stamps each
// row with `trackKey` (from adapters/title-key.js), computeBySong groups by
// canonical key, and filterRows matches by canonical key.
//
// Coverage:
//   1. computeBySong groups title variants into ONE bucket and picks the best
//      display title (most-common; ties → shortest; ties → asc).
//   2. filterRows matches all variants of a canonical group when filtering.
//   3. buildTrackOptions collapses variants to one option (value=key, label=title).
//   4. Subtitle: filter.track is a canonical key; display label is resolved from
//      vm.filters.tracks.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function loadCompute() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'compute.js'));
}

async function loadView() {
  const mod = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js'));
  return mod;
}

// The REAL canonical-key function the adapter (mapSubmission) stamps onto every
// row. Used by the by-song fragmentation tests so they exercise the actual
// title-key logic the screen consumes, not a hand-set key.
async function loadTitleKey() {
  return import('file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'title-key.js'));
}

// Build a minimal mapped-row that mirrors what adapter.js mapSubmission emits.
// Both `track` (display title) and `trackKey` (canonical key) are required for
// these tests to exercise the grouping path.
function row({ track, trackKey, statusKey = 'pending', platformKey = 'groover', platformName = 'Groover', curator, playlist, datePitched } = {}) {
  const titleMap = { accepted: 'Accepted', rejected: 'Rejected', pending: 'Pending' };
  return {
    id: String(Math.random()),
    track: track || '',
    trackKey: trackKey != null ? trackKey : (track ? track.toLowerCase().trim() : ''),
    statusKey: statusKey || 'pending',
    statusLabel: titleMap[statusKey] || 'Pending',
    statusTone: statusKey === 'accepted' ? 'pos' : statusKey === 'rejected' ? 'neg' : 'muted',
    platformKey: platformKey || 'groover',
    platformName: platformName || 'Groover',
    curator: curator || 'Curator',
    playlist: playlist || 'Playlist',
    playlistUrl: '',
    datePitched: datePitched || '2026-05-01',
    dateResolved: null,
    feedback: '',
    creditsNum: null,
    credits: '—',
    source: 'extension',
    sourceBadge: 'From extension',
  };
}

// ── computeBySong: canonical grouping ────────────────────────────────────────

test('computeBySong: title variants with the same trackKey merge into ONE bucket', async () => {
  const { computeBySong } = await loadCompute();

  const songs = computeBySong([
    row({ track: 'Paper Lanterns',             trackKey: 'paper lanterns', statusKey: 'accepted' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns', statusKey: 'rejected' }),
    row({ track: 'paper lanterns',              trackKey: 'paper lanterns', statusKey: 'pending' }),
  ]);

  assert.equal(songs.length, 1, 'three variants → one bucket');
  assert.equal(songs[0].pitched, 3);
  assert.equal(songs[0].accepted, 1);
  assert.equal(songs[0].trackKey, 'paper lanterns');
});

test('computeBySong: distinct canonical keys produce distinct buckets', async () => {
  const { computeBySong } = await loadCompute();

  const songs = computeBySong([
    row({ track: 'Paper Lanterns', trackKey: 'paper lanterns', statusKey: 'accepted' }),
    row({ track: 'Amber Signal 2',  trackKey: 'amber signal 2',  statusKey: 'pending' }),
    row({ track: 'Amber Signal',    trackKey: 'amber signal',    statusKey: 'accepted' }),
  ]);

  assert.equal(songs.length, 3, '"Amber Signal 2" vs "Amber Signal" stay separate');
});

test('computeBySong: picks most-common display title', async () => {
  const { computeBySong } = await loadCompute();

  const songs = computeBySong([
    // "Paper Lanterns" appears twice, cover variant once → most-common wins.
    row({ track: 'Paper Lanterns',             trackKey: 'paper lanterns' }),
    row({ track: 'Paper Lanterns',             trackKey: 'paper lanterns' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns' }),
  ]);

  assert.equal(songs[0].track, 'Paper Lanterns', 'most-common variant is the display title');
});

test('computeBySong: ties broken by shortest title', async () => {
  const { computeBySong } = await loadCompute();

  const songs = computeBySong([
    // Each variant appears once → shortest wins.
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns' }),
    row({ track: 'Paper Lanterns',               trackKey: 'paper lanterns' }),
  ]);

  assert.equal(songs[0].track, 'Paper Lanterns', 'shortest wins on tie');
});

test('computeBySong: no-track rows still form one honest bucket (key = "")', async () => {
  const { computeBySong } = await loadCompute();

  const songs = computeBySong([
    row({ track: '', trackKey: '', statusKey: 'pending' }),
    row({ track: '', trackKey: '', statusKey: 'accepted' }),
  ]);

  // Real songs = 0, but the no-track bucket is appended last.
  assert.equal(songs.length, 1);
  assert.equal(songs[0].isNoTrack, true);
  assert.equal(songs[0].pitched, 2);
});

// ── filterRows via view.js ────────────────────────────────────────────────────

test('view filterRows: filter.track is a canonical key — matches ALL variants', async () => {
  const { renderPlaylistingView } = await loadView();

  // Two variants of the same canonical title.
  const submissions = [
    row({ track: 'Paper Lanterns',              trackKey: 'paper lanterns', curator: 'C1', statusKey: 'accepted' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns', curator: 'C2', statusKey: 'rejected' }),
    row({ track: 'Neon Nights',                  trackKey: 'neon nights',    curator: 'C3', statusKey: 'pending' }),
  ];

  const vm = {
    summary: [],
    funnel: null,
    filters: {
      statuses: [],
      platforms: [],
      tracks: [
        { value: 'paper lanterns', label: 'Paper Lanterns' },
        { value: 'neon nights',    label: 'Neon Nights' },
      ],
    },
    submissions,
  };

  // Filter by the canonical key 'paper lanterns'.
  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is replaced by Follow-ups |
  // Curators | Log (DESIGN-1.6 §5.4); the song filter lives on the Log tab and the
  // per-song tallies in Performance › By song. Same invariant, new home.
  const full = renderPlaylistingView(vm, {
    artistName: 'Test Artist',
    playlistingViewMode: 'log',
    playlistingFilter: { status: '', platform: '', track: 'paper lanterns' },
  });
  const html = full.slice(full.indexOf('<tbody>'), full.indexOf('</tbody>'));

  // Both variants should appear in the table.
  assert.ok(html.includes('C1'), 'first variant (no suffix) kept');
  assert.ok(html.includes('C2'), 'second variant (Cover of Old Band) kept');
  // The unrelated track should be filtered out.
  assert.ok(!html.includes('C3'), 'unrelated track filtered out');
});

test('view filterRows: filter subtitle shows the display label, not the canonical key', async () => {
  const { renderPlaylistingView } = await loadView();

  const submissions = [
    row({ track: 'Paper Lanterns',              trackKey: 'paper lanterns', statusKey: 'accepted' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns', statusKey: 'rejected' }),
  ];

  const vm = {
    summary: [],
    funnel: null,
    filters: {
      statuses: [],
      platforms: [],
      tracks: [{ value: 'paper lanterns', label: 'Paper Lanterns' }],
    },
    submissions,
  };

  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is replaced by Follow-ups |
  // Curators | Log (DESIGN-1.6 §5.4); the song filter lives on the Log tab and the
  // per-song tallies in Performance › By song. Same invariant, new home.
  const html = renderPlaylistingView(vm, {
    artistName: 'Test Artist',
    playlistingViewMode: 'log',
    playlistingFilter: { status: '', platform: '', track: 'paper lanterns' },
  });

  // The filter shows the pretty display label, not the canonical key.
  assert.match(html, /<span class="sa-dd-label">Paper Lanterns<\/span>/, 'the song filter shows the display label');
  assert.match(html, /<p class="ptc-log__count n">2 pitches<\/p>/, 'both variants counted');
  assert.ok(!html.includes('paper lanterns only'), 'canonical key not used verbatim');
});

// ── buildTrackOptions (adapter) ───────────────────────────────────────────────

test('adapter buildTrackOptions: groups variants under one canonical key', async () => {
  // We test via loadPlaylistingVM with a mocked API — that's complex, so instead
  // we test the adapter's exported mapSubmission indirectly via the VM shape.
  // The adapter is not easily unit-testable (it calls window.api), but we can
  // verify via the view that tracks options has one entry for all variants.
  const { renderPlaylistingView } = await loadView();

  const submissions = [
    row({ track: 'Paper Lanterns',              trackKey: 'paper lanterns' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns' }),
    row({ track: 'Neon Nights',                  trackKey: 'neon nights' }),
  ];

  const vm = {
    summary: [],
    funnel: null,
    filters: {
      statuses: [],
      platforms: [],
      // Simulating what adapter.buildTrackOptions produces after grouping:
      tracks: [
        { value: 'paper lanterns', label: 'Paper Lanterns' },
        { value: 'neon nights',    label: 'Neon Nights' },
      ],
    },
    submissions,
  };

  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is replaced by Follow-ups |
  // Curators | Log (DESIGN-1.6 §5.4); the song filter lives on the Log tab and the
  // per-song tallies in Performance › By song. Same invariant, new home.
  const html = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });

  // Extract just the track select HTML for assertions — table rows legitimately
  // contain the full display title ("Paper Lanterns (Cover of Old Band)") so we must
  // not check for its absence in the whole document.
  const selectMatch = html.match(/data-action="playlisting-set-track"[\s\S]*?<\/select>/);
  assert.ok(selectMatch, 'song select rendered');
  const selectHtml = selectMatch[0];

  // "All songs" + 2 options (one per canonical group, not one per raw title).
  const optionCount = (selectHtml.match(/<option/g) || []).length;
  assert.equal(optionCount, 3, 'one option per canonical group + All songs');

  // The display label appears in the dropdown.
  assert.ok(selectHtml.includes('Paper Lanterns'), 'display label shown in dropdown');

  // The cover variant should NOT appear as a separate option value or label.
  assert.ok(!selectHtml.includes('Cover of Old Band'), '(Cover of Old Band) variant not a separate dropdown option');

  // The option value must be the canonical key (for filter matching).
  assert.match(selectHtml, /value="paper lanterns"/, 'canonical key is the option value');
});

// ── song-card data-track uses canonical key ───────────────────────────────────

test('by-song card data-track stores the canonical key, not the display title', async () => {
  const { renderPlaylistingView } = await loadView();

  const submissions = [
    row({ track: 'Paper Lanterns',              trackKey: 'paper lanterns', statusKey: 'accepted' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns', statusKey: 'rejected' }),
  ];

  const vm = {
    summary: [],
    funnel: null,
    filters: {
      statuses: [],
      platforms: [],
      tracks: [{ value: 'paper lanterns', label: 'Paper Lanterns' }],
    },
    submissions,
  };

  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is replaced by Follow-ups |
  // Curators | Log (DESIGN-1.6 §5.4); the song filter lives on the Log tab and the
  // per-song tallies in Performance › By song. Same invariant, new home.
  const log = renderPlaylistingView(vm, { artistName: 'Test', playlistingViewMode: 'log' });
  // The song filter's value is the canonical key; its label the display title.
  assert.match(log, /<option value="paper lanterns">Paper Lanterns<\/option>/, 'value is the canonical key');
  // Performance › By song: one row, the display title.
  const html = renderPlaylistingView(vm, { artistName: 'Test' });
  assert.match(html, /<tr><th scope="row">Paper Lanterns<\/th>/, 'display title shown');
  assert.ok(!/<tr><th scope="row">Paper Lanterns \(Cover of Old Band\)<\/th>/.test(html), 'the variant is not a second row');
});

// ── PL-BYSONG-COVER-FRAGMENT regression (trailing-qualifier covers) ───────────
// A real "(Old Band Cover)" / "(Artist Cover)" title used to fragment into a
// separate song card because the canonical key kept the trailing qualifier.
// These derive trackKey via the REAL adapter function (mirroring mapSubmission)
// and assert the by-song layer the SCREEN consumes — computeBySong AND the
// rendered view — collapses the variants into ONE song.

test('computeBySong: trailing "(… Cover)" variant collapses via real trackKey (no fragment)', async () => {
  const { computeBySong } = await loadCompute();
  const { trackKey } = await loadTitleKey();

  // Stamp trackKey exactly how adapter.mapSubmission does (trackKey(title)).
  const make = (title, statusKey) => row({ track: title, trackKey: trackKey(title), statusKey });
  const songs = computeBySong([
    make('Paper Lanterns', 'accepted'),
    make('Paper Lanterns (Old Band Cover)', 'rejected'),
    make('Paper Lanterns (Cover of Old Band)', 'pending'),
  ]);

  assert.equal(songs.length, 1, 'all three variants (incl. trailing-Cover) → ONE song, not fragmented');
  assert.equal(songs[0].pitched, 3);
  assert.equal(songs[0].trackKey, 'paper lanterns');
});

test('view by-song: trailing-Cover variant renders ONE song card, not two', async () => {
  const { renderPlaylistingView } = await loadView();
  const { trackKey } = await loadTitleKey();

  const make = (title, statusKey) => row({ track: title, trackKey: trackKey(title), statusKey });
  const submissions = [
    make('Paper Lanterns', 'accepted'),
    make('Paper Lanterns (Old Band Cover)', 'rejected'),
  ];

  const vm = {
    summary: [],
    funnel: null,
    filters: { statuses: [], platforms: [], tracks: [{ value: 'paper lanterns', label: 'Paper Lanterns' }] },
    submissions,
  };

  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is replaced by Follow-ups |
  // Curators | Log (DESIGN-1.6 §5.4); the song filter lives on the Log tab and the
  // per-song tallies in Performance › By song. Same invariant, new home.
  const html = renderPlaylistingView(vm, { artistName: 'Test' });

  // Exactly one Performance › By song row for the canonical key.
  const t = html.slice(html.indexOf('<caption>By song</caption>'), html.indexOf('</table>', html.indexOf('<caption>By song</caption>')));
  const rows = t.match(/<tr><th scope="row">/g) || [];
  assert.equal(rows.length, 1, 'one song row for the merged cover, not two');
  assert.match(t, /<tr><th scope="row">Paper Lanterns<\/th><td class="r n">2<\/td>/, 'both variants counted in it');
});

test('by-song card active state matched by canonical key', async () => {
  const { renderPlaylistingView } = await loadView();

  const submissions = [
    row({ track: 'Paper Lanterns',              trackKey: 'paper lanterns', statusKey: 'accepted' }),
    row({ track: 'Paper Lanterns (Cover of Old Band)', trackKey: 'paper lanterns', statusKey: 'rejected' }),
  ];

  const vm = {
    summary: [],
    funnel: null,
    filters: {
      statuses: [],
      platforms: [],
      tracks: [{ value: 'paper lanterns', label: 'Paper Lanterns' }],
    },
    submissions,
  };

  // Filter is set to the canonical key.
  // 2026-09-25 optimize-16 w2b1 (u25): the Pitch Desk is replaced by Follow-ups |
  // Curators | Log (DESIGN-1.6 §5.4); the song filter lives on the Log tab and the
  // per-song tallies in Performance › By song. Same invariant, new home.
  const html = renderPlaylistingView(vm, {
    artistName: 'Test',
    playlistingViewMode: 'log',
    playlistingFilter: { status: '', platform: '', track: 'paper lanterns' },
  });

  // The song filter's chosen option is matched by canonical key.
  assert.match(html, /<option value="paper lanterns" selected>Paper Lanterns<\/option>/, 'active song matched by canonical key');
});
