'use strict';

// optimize-16 U22 (2026-09-24) — the renderer homes for capture extras:
//   - Music › release "Discovery" section (Shazam, radio & playlists,
//     milestones, song-page stats, lifetime totals, album figures)
//   - the Geography source switch (Apple Music · Spotify)
//   - Music › Playlists "Editorial & algorithmic" group
//   - the chart-marker and Today-milestone adapter hooks
// Pins: honest empties, no sum across platforms, windows named, radio rows
// carry no invented add date, every data string escaped, delegated actions.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

globalThis.__SA_TOAST_SPY__ = () => {};
const ROOT = path.resolve(__dirname, '..');
const url = (...rel) => 'file://' + path.join(ROOT, 'renderer', 'social', ...rel);

const EVIL = '<img src=x onerror=alert(1)>';

function rawDiscovery(o = {}) {
  return {
    available: true,
    shazam: {
      latest: { value: 19, date: '2025-04-14', sourceKind: 'import', period: null },
      series: [{ date: '2025-01-10', value: 2 }, { date: '2025-04-14', value: 19 }],
      platformKey: 'applemusic',
    },
    placements: [
      { key: 'a', kind: 'radio', name: `KKFI ${EVIL}`, platformKey: 'applemusic', subjectKey: 'song:1',
        songTitle: 'Paper Lanterns', metric: 'spins', value: 3, place: 'Kansas City, Missouri',
        period: 'ltd', firstSeen: '2026-08-15', lastSeen: '2026-09-19' },
      { key: 'b', kind: 'radio', name: 'Radio Purmerend', platformKey: 'applemusic', subjectKey: 'song:1',
        songTitle: 'Paper Lanterns', metric: 'spins', value: 1, place: null,
        period: 'ltd', firstSeen: '2026-08-15', lastSeen: '2026-08-15' },
    ],
    milestones: [
      { id: 'm1', date: '2026-08-14', dateText: 'August 14, 2026', label: `10 plays in ${EVIL}`, text: null,
        place: 'Hong Kong', platformKey: 'applemusic', songTitle: 'Paper Lanterns', firstSeen: '2026-08-15' },
      { id: 'm2', date: null, dateText: 'Someday', label: 'Undated card', text: null,
        place: null, platformKey: 'applemusic', songTitle: 'Paper Lanterns', firstSeen: '2026-08-15' },
    ],
    songStats: [
      { releaseId: 'r1', songTitle: 'Paper Lanterns', platformKey: 'spotify', period: 'last_28_days',
        fromDate: '2026-07-19', toDate: '2026-08-15', metric: 'streams', value: 2814, previous: 3338,
        changePct: -15.698, capturedAt: '2026-08-15', series: [] },
      { releaseId: 'r1', songTitle: 'Paper Lanterns', platformKey: 'spotify', period: 'last_28_days',
        fromDate: '2026-07-19', toDate: '2026-08-15', metric: 'saves', value: 43, previous: null,
        changePct: null, capturedAt: '2026-08-15', series: [] },
    ],
    lifetime: [{ releaseId: 'r1', songTitle: 'Paper Lanterns', platformKey: 'spotify', value: 65037,
      capturedAt: '2026-08-15', sourceLabel: 'song page' }],
    albums: [{ albumId: '9', name: 'Paper Lanterns - Single', platformKey: 'applemusic', period: 'ltd',
      metric: 'album_sales', value: 2, capturedAt: '2026-08-15' }],
    ...o,
  };
}

test('U22 adapter: Discovery VM names windows and sources, never invents an add date', async () => {
  const { buildDiscoveryVM, periodWords } = await import(url('adapters', 'capture-extras-adapter.js'));
  const vm = buildDiscoveryVM(rawDiscovery());
  assert.equal(vm.available, true);
  assert.equal(vm.shazam.value, '19');
  assert.equal(vm.shazam.sourceLabel, 'Apple Music CSV import');
  assert.equal(vm.shazam.spark.length, 2);
  const [kkfi, purm] = vm.placements;
  assert.equal(kkfi.figure, '3 spins');
  assert.equal(kkfi.windowLabel, 'all time');
  assert.equal(kkfi.seenLabel, 'First seen Aug 15, 2026 · last seen Sep 19, 2026');
  assert.equal(purm.figure, '1 spin');
  assert.equal(purm.seenLabel, 'Seen Aug 15, 2026');
  assert.equal(vm.milestones[1].dateLabel, 'Someday', 'Apple\'s own date text when it does not parse');
  const row = vm.songRows[0];
  assert.equal(row.streams, '2,814');
  assert.equal(row.windowLabel, 'last 28 days');
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.equal(row.changeLabel, '−15.7% vs previous');
  assert.deepEqual(row.others, [{ label: 'Saves', value: '43' }]);
  assert.equal(vm.lifetime[0].sourceLabel, 'Spotify song page');
  assert.equal(periodWords('l28'), 'last 28 days');
  assert.equal(periodWords('last_12_months'), 'last 12 months');
  // One Shazam reading is a figure, not a line.
  const one = buildDiscoveryVM(rawDiscovery({ shazam: { latest: { value: 4, date: '2026-01-01' }, series: [{ date: '2026-01-01', value: 4 }] } }));
  assert.deepEqual(one.shazam.spark, []);
  // Absent → honest empty VM.
  assert.equal(buildDiscoveryVM(null).available, false);
  assert.equal(buildDiscoveryVM({ available: false, placements: [], milestones: [] }).available, false);
});

test('U22 view: Discovery section renders every kind, escaped, with an honest empty state', async () => {
  const { buildDiscoveryVM } = await import(url('adapters', 'capture-extras-adapter.js'));
  const { renderReleaseDiscoverySection, lifetimeHeaderLine, memberStatLine } = await import(url('screens', 'music', 'release', 'discovery-section.js'));
  const vm = { discoveryPanel: buildDiscoveryVM(rawDiscovery()) };
  const html = renderReleaseDiscoverySection(vm);
  assert.ok(html.includes('id="rel-discovery"') || html.includes('rel-discovery'));
  for (const s of ['Lifetime streams, Spotify', '65,037', 'Shazams', 'Album purchases', 'From the song page',
    'Radio &amp; playlists', 'Milestones', '2,814', 'Not pitches']) {
    assert.ok(html.includes(s), `missing: ${s}`);
  }
  assert.ok(!html.includes('<img src=x'), 'data strings escaped');
  assert.ok(html.includes('&lt;img src=x'));
  assert.ok(!/\son[a-z]+=/i.test(html.replace(/&lt;img src=x onerror=alert\(1\)&gt;/g, '')), 'no inline handlers');
  assert.ok(!/fraunces/i.test(html));
  const empty = renderReleaseDiscoverySection({ discoveryPanel: buildDiscoveryVM(null) });
  assert.ok(empty.includes('Nothing from this song’s own pages captured yet.'));
  assert.ok(lifetimeHeaderLine(vm).includes('65,037'));
  assert.equal(lifetimeHeaderLine({ discoveryPanel: buildDiscoveryVM(null) }), '');
  assert.ok(memberStatLine(vm, 'r1').includes('Spotify: 2,814 streams, last 28 days'));
  assert.equal(memberStatLine(vm, 'other'), '');
});

test('U22 view: Geography source switch shows only with two sources and repaints from bySource', async () => {
  const { renderReleaseGeoSection } = await import(url('screens', 'music', 'release', 'geo-section.js'));
  const panel = (platformKey, platformName, unitWord, name) => ({
    unread: false, available: true, releaseId: 'r1', title: 'Song', platformKey, platformName, unitWord,
    capturedAt: '2026-08-15', asOfLabel: 'Aug 15', source: 'passive', period: platformKey === 'spotify' ? 'last_28_days' : 'ltd',
    scopeUsed: 'country', total: 10, ranked: [{ name, code: 'US', region: null, value: 10, sharePct: 100, dataKey: 'usa', onMap: true }],
    cities: [], topN: [{ name, code: 'US', region: null, value: 10, sharePct: 100, dataKey: 'usa', onMap: true }],
    remainderCount: 0, points: [], mapStats: null, metroNames: [], homeName: null,
  });
  const apple = panel('applemusic', 'Apple Music', 'plays', 'United States');
  const spot = panel('spotify', 'Spotify', 'streams', `Spotland ${EVIL}`);
  const geo = { ...apple, sources: [{ platformKey: 'applemusic', name: 'Apple Music' }, { platformKey: 'spotify', name: 'Spotify' }], bySource: { applemusic: apple, spotify: spot } };
  const def = renderReleaseGeoSection({ geo }, { releaseDetail: {} });
  assert.ok(def.includes('data-action="release-geo-source"'));
  assert.ok(def.includes('Plays, all time'));
  const sw = renderReleaseGeoSection({ geo }, { releaseDetail: { geoSource: 'spotify' } });
  assert.ok(sw.includes('Streams, last 28 days'));
  assert.ok(sw.includes('&lt;img src=x'));
  assert.ok(!sw.includes('<img src=x'));
  const single = renderReleaseGeoSection({ geo: { ...apple, sources: [{ platformKey: 'applemusic', name: 'Apple Music' }], bySource: { applemusic: apple } } }, {});
  assert.ok(!single.includes('release-geo-source'), 'no switch with one source');
});

test('U22 handler: the source switch is a registered, render-only action', async () => {
  const { actions } = await import(url('screens', 'music', 'release', 'handlers.js'));
  assert.equal(typeof actions['release-geo-source'], 'function');
  let rendered = 0;
  const ctx = { _render: () => { rendered++; }, currentReleaseId: 'r1' };
  actions['release-geo-source']({ dataset: { value: 'spotify' } }, ctx, 'click');
  assert.equal(ctx.releaseDetail.geoSource, 'spotify');
  assert.equal(rendered, 1);
});

test('U22 view: Playlists shows an "Editorial & algorithmic" group apart from pitches', async () => {
  const { buildEditorialPlacementsVM } = await import(url('adapters', 'capture-extras-adapter.js'));
  const { renderMusicPlaylists } = await import(url('screens', 'music', 'playlists', 'view.js'));
  const ed = buildEditorialPlacementsVM({ placements: [
    { key: 'x', kind: 'radio', name: `WRUW ${EVIL}`, subjectKey: 'artist', songTitle: null, metric: 'spins', value: 2,
      place: 'Cleveland, Ohio', period: 'ltd', firstSeen: '2026-08-15', lastSeen: '2026-08-15', platformKey: 'applemusic' },
  ] });
  assert.equal(ed.available, true);
  assert.equal(ed.groups[0].label, 'Radio stations');
  // 2026-09-27 optimize-16 W2 integrate (u25): Playlists was rebuilt (§5.4,
  // "Where your songs live"): the VM is { songs, … } (no `cards`), the absence
  // line reads "No song has been pitched yet…", and the editorial group sits in
  // a "Chosen by the platforms" card ("editorial and algorithmic"). The rule
  // pinned here is unchanged: with no pitch the group still shows.
  // 1.9 Plan D Releases Task 12a: the absence is the kit's one empty line
  // ("No song pitched yet."); the editorial group still follows it, apart
  // from the (absent) pitches, in its own "Chosen by the platforms" card.
  const html = renderMusicPlaylists({ songs: [], editorial: ed }, {});
  assert.ok(html.includes('No song pitched yet.'));
  assert.ok(html.includes('editorial and algorithmic'));
  assert.ok(html.indexOf('Chosen by the platforms') > html.indexOf('No song pitched yet.'), 'the group sits apart, after the empty line');
  assert.ok(html.includes('Radio stations'));
  assert.ok(html.includes('All songs · Cleveland, Ohio · all time · Seen Aug 15, 2026'));
  assert.ok(!html.includes('<img src=x'));
  // Absent → the screen is unchanged.
  const none = renderMusicPlaylists({ songs: [] }, {});
  assert.ok(!none.includes('editorial'));
});

test('U22 hooks: release event markers carry only real dates; Today milestones say when unwired', async () => {
  const { releaseEventMarkerRows, releaseEventMarkers, loadPlatformMilestonesVM } = await import(url('adapters', 'capture-extras-adapter.js'));
  const rows = releaseEventMarkerRows({
    discovery: rawDiscovery(),
    insights: { playlists: [{ name: 'Fresh & Hot', dateAdded: '2026-06-25' }, { name: 'Radio', dateAdded: null }] },
  });
  assert.deepEqual(rows, [
    // 2026-09-24 optimize-16 fix-loop B: playlist rows are labelled "first seen on", never "added".
    { date: '2026-06-25', kind: 'playlist-add', label: 'First seen on Fresh & Hot' },
    { date: '2026-08-14', kind: 'milestone', label: `10 plays in ${EVIL}` },
  ], 'undated milestone and radio rows are never markers; labels stay raw for the caller to escape');
  assert.deepEqual(await releaseEventMarkers('a', 'r', { rawDetail: { discovery: null } }), []);
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { milestones: { list: async () => ({ milestones: [] }) } } } };
  try {
    assert.deepEqual(await loadPlatformMilestonesVM('a'), { available: false, unwired: true, rows: [] });
    globalThis.window.api.v2.milestones.list = async () => ({ milestones: [], platformMilestones: { available: true, milestones: [
      { id: 'x', date: '2026-08-14', label: '10 plays in Hong Kong', platformKey: 'applemusic' },
    ] } });
    const vm = await loadPlatformMilestonesVM('a');
    assert.equal(vm.rows[0].dateLabel, 'Aug 14, 2026');
    assert.equal(vm.rows[0].platformName, 'Apple Music');
  } finally {
    globalThis.window = prev;
  }
});
