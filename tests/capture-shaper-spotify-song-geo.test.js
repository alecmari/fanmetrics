'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Wave B — Spotify for Artists per-song surfaces + parser honesty
// (NC-1..5, NC-8/9, CAP-3, CAP-16/18, CAP-21..33).
//
// Census: 95 JSON endpoint patterns observed, 17 consumed. The per-song
// geography block was live and ONE MATCHER AWAY; `time-filter=all` was
// live-confirmed while the shaper still called it speculative; and the
// source-of-streams matchers fired ZERO times across a 29-page walkthrough.
//
// Graded against tests/fixtures/capture-replay/spotify/** (APPEND-ONLY).
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');

const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const shaper = require('../electron/capture/shapers/spotify.js');
const songParsers = require('../electron/capture/shapers/spotify-parsers.js');

const ARTIST = 'dlcBTt8hKFL2r8D17YJlBf';
const RID = '1DCoy2HxC0mH80xBcpkVI9';
const SSV = `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST}/recording/${RID}`;

function replayAll() {
  const state = shaper.createState();
  const roles = {};
  const coverage = {};
  const degraded = new Set();
  for (const { envelope } of replayFixtures('spotify')) {
    const res = shaper.shape(toShaperEvent(envelope), state);
    if (!res) continue;
    for (const r of res.roles || []) roles[r] = (roles[r] || 0) + 1;
    if (res.coverage) {
      for (const [k, v] of Object.entries(res.coverage)) {
        coverage[k] = coverage[k] || new Set();
        for (const p of v.parts || []) coverage[k].add(p);
      }
    }
    if (Array.isArray(res.degraded)) for (const d of res.degraded) degraded.add(d);
  }
  return { state, roles, coverage, degraded, payload: shaper.buildPayload(state) };
}

// ── NC-1/2/3 — the 3-part song-geo role ─────────────────────────────────────

test('spotify/song-geo: the song-geo matcher classifies all three sub-observations', () => {
  assert.equal(shaper.matches(`${SSV}/streams/country/aggregate?fromDate=2026-07-19&toDate=2026-08-15`), 'song-geo');
  assert.equal(shaper.matches(`${SSV}/streams/city/aggregate?fromDate=2026-07-19&toDate=2026-08-15`), 'song-geo');
  assert.equal(shaper.matches(`${SSV}/streams/country/timeline?fromDate=2026-07-19&toDate=2026-08-15`), 'song-geo');
  assert.equal(shaper.matches(`${SSV}/streams/country/timeline?fromDate=2026-07-19&toDate=2026-08-15&countries=AU,NO,US`), 'song-geo');
});

test('spotify/song-geo: all three parts land from the recorded session', () => {
  const { roles, coverage, state } = replayAll();
  assert.ok(roles['song-geo'] > 0, 'the role fires at all');
  assert.deepEqual([...coverage['song-geo']].sort(), ['city', 'country', 'timeline'],
    'the 3-window requirement is genuinely satisfied, not asserted');
  const bucket = state.songGeo[RID]['28d'];
  assert.equal(bucket.countries.length, 10);
  assert.equal(bucket.cities.length, 10);
  assert.equal(bucket.timeline.length, 3);
});

test('spotify/song-geo: one or two parts is PARTIAL, not satisfied', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: `${SSV}/streams/country/aggregate?fromDate=2026-07-19&toDate=2026-08-15`,
    json: { geography: [{ name: 'US', num: '1312', localized_country: 'United States' }] },
  }, state);
  assert.deepEqual(res.coverage['song-geo'].parts, ['country'],
    'only the part that actually arrived is reported');
  assert.equal(state.songGeo[RID]['28d'].cities, null, 'the absent part is null, never an empty claim');
  assert.equal(state.songGeo[RID]['28d'].timeline, null);
});

test('spotify/song-geo: recorded per-song geography carries the real numbers', () => {
  const { state } = replayAll();
  const b = state.songGeo[RID]['28d'];
  assert.deepEqual(b.countries[0], { code: 'US', name: 'United States', streams: 1312 });
  assert.deepEqual(b.cities[0], { name: 'Chicago', region: 'IL', country: 'US', streams: 103 });
  const codes = b.timeline.map((t) => t.countryCode).sort();
  assert.deepEqual(codes, ['AU', 'NO', 'US']);
  for (const t of b.timeline) {
    assert.ok(t.points.length > 0);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(t.points[0].date), 'dates come from the response');
  }
});

test('spotify/song-geo: a filtered and an unfiltered timeline UNION by country code', () => {
  const { state } = replayAll();
  // The recording contains two timeline responses — one with `countries=AU,NO,US`
  // and one without. Neither may overwrite the other.
  assert.equal(state.songGeo[RID]['28d'].timeline.length, 3);
  assert.equal(new Set(state.songGeo[RID]['28d'].timeline.map((t) => t.countryCode)).size, 3);
});

test('spotify/song-geo: per-song geography NEVER writes into the artist-level geo block', () => {
  const { payload } = replayAll();
  // The artist block comes only from audience-engagement-view /locations and
  // /top-cities. A per-song country row must not appear there.
  const artistCountryNames = new Set(payload.geo.countries.map((c) => c.name));
  assert.ok(!artistCountryNames.has(undefined));
  const bySong = payload.signals.tagged.songGeo[RID]['28d'];
  assert.ok(bySong.countries.length > 0, 'per-song rows exist…');
  // …and are structurally distinguishable — the artist rows carry activePct,
  // the per-song rows do not. Neither set is derived from the other.
  assert.ok(payload.geo.countries.every((c) => 'activePct' in c));
  assert.ok(bySong.countries.every((c) => !('activePct' in c)));
});

test('spotify/song-geo: a geo response with no recording id is dropped and counted', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: 'https://generic.wg.spotify.com/song-stats-view/v1/streams/country/aggregate?fromDate=a&toDate=b',
    json: { geography: [{ name: 'US', num: '1' }] },
  }, state);
  assert.deepEqual(res.roles, []);
  assert.equal(state._parseIssues[0].type, 'spotify_song_geo_no_recording_id');
});

// ── NC-4 / CAP-24/25 — per-song windowed stats ──────────────────────────────

test('spotify/song-geo: the per-song /stats endpoint is matched (the exclusion is gone)', () => {
  assert.equal(shaper.matches(`${SSV}/stats?country=&fromDate=2026-07-19&toDate=2026-08-15`), 'song-stats');
  // …and it is NOT swallowed by the blocked song-sources matcher.
  assert.notEqual(shaper.matches(`${SSV}/stats?country=&fromDate=a&toDate=b`), 'song-sources');
});

test('spotify/song-geo: per-song stats are window-tagged, all three windows retained', () => {
  const { state, coverage } = replayAll();
  assert.deepEqual([...coverage['song-stats']].sort(), ['12mo', '28d', '7d']);
  const s = state.songStats[RID];
  assert.deepEqual(Object.keys(s).sort(), ['12mo', '28d', '7d']);
  assert.equal(s['28d'].metrics.streams.current, 2814);
  assert.equal(s['7d'].metrics.streams.current, 778);
  assert.equal(s['12mo'].metrics.streams.current, 65036);
  assert.equal(s['28d'].fromDate, '2026-07-19');
  assert.equal(s['28d'].toDate, '2026-08-15');
});

test('spotify/song-geo: previous_period_agg and period_change_pct travel INSIDE their own window', () => {
  const { state } = replayAll();
  const w28 = state.songStats[RID]['28d'].metrics.streams;
  const w7 = state.songStats[RID]['7d'].metrics.streams;
  assert.equal(w28.previous, 3338);
  assert.equal(w7.previous, 717);
  assert.notEqual(w28.previous, w7.previous, 'the two windows carry different prior periods');
  // The change pct is reported as the API reported it — not re-derived.
  assert.equal(w28.changePct, -15.698022768124625);
  assert.equal(w7.changePct, 8.507670850767084);
});

test('spotify/song-geo: a RATE is never rounded (CAP-26 — no Math.round of fractions)', () => {
  const { state } = replayAll();
  const spl = state.songStats[RID]['28d'].metrics.streams_per_listener;
  assert.equal(spl.current, 2.3706823925863523, 'the full-precision rate survives');
  assert.notEqual(spl.current, 2, 'not rounded');
  assert.equal(spl.previous, 2.4382761139517894);
  const s7 = state.songStats[RID]['7d'].metrics.streams_per_listener;
  assert.equal(s7.current, 1.6208333333333333);
});

test('spotify/song-geo: an empty period_change string is null, never 0 (CAP-27)', () => {
  const { state } = replayAll();
  for (const win of ['7d', '28d', '12mo']) {
    assert.equal(state.songStats[RID][win].metrics.streams.change, null,
      'S4A sends "" for no value — that is unknown, not zero');
  }
});

test('spotify/song-geo: the daily series keeps its own dates and never fabricates one', () => {
  const { state } = replayAll();
  const series = state.songStats[RID]['7d'].metrics.streams.series;
  assert.equal(series.length, 7);
  assert.equal(series[0].date, '2026-08-09');
  assert.equal(series[0].value, 87);
  assert.deepEqual(
    songParsers._parseSongStats({ streams: { current_period_timeseries: [{ y: '5' }], current_period_agg: '5' } })
      .streams.series,
    [], 'a point with no date is dropped, not given one'
  );
});

// ── NC-5 — per-song lifetime, independent of time-filter ───────────────────

test('spotify/song-geo: song-info supplies a TRUE lifetime total', () => {
  const { state, roles, payload } = replayAll();
  assert.ok(roles['song-info'] > 0);
  assert.deepEqual(state.songInfo[RID], {
    trackId: RID,
    title: 'Paper Lanterns',
    releaseDate: '2025-12-05',
    imageUrl: 'https://i.scdn.co/image/ab67616d00001e02aec1827037ab8e2a9c604ca3',
    lifetimeStreams: 65037,
  });
  const rel = payload.releases.find((r) => r.title === 'Paper Lanterns');
  assert.equal(rel.signals.lifetimeStreams, 65037);
  assert.equal(rel.signals.lifetimeStreamsSource, 'song-info');
});

test('spotify/song-geo: the lifetime total is independent of any time-filter window', () => {
  const state = shaper.createState();
  // No catalog response at all — only the per-song /info. The lifetime figure
  // must still be usable, because it carries no window claim.
  shaper.shape({
    url: `https://generic.wg.spotify.com/song-stats-view/v2/artist/${ARTIST}/recording/${RID}/info`,
    json: { metadata: { name: 'Paper Lanterns', id: RID }, total_stream_count: '65037' },
  }, state);
  assert.equal(state.songInfo[RID].lifetimeStreams, 65037);
  assert.equal(shaper.buildPayload(state).signals.tagged.songInfo[RID].lifetimeStreams, 65037);
});

// ── CAP-30 — BOTH catalog windows are kept, tagged ─────────────────────────

test('spotify/song-geo: time-filter=28day and time-filter=all produce two tagged values', () => {
  const { state, payload } = replayAll();
  assert.deepEqual(Object.keys(state.relDataByWindow).sort(), ['28d', 'all-time']);
  const rel = payload.releases.find((r) => r.title === 'Paper Lanterns');
  assert.deepEqual(rel.signals.streamsByWindow, { 'all-time': 65037, '28d': 2814 });
  assert.equal(rel.allTimeStreams, 65037, 'only the all-time window fills allTimeStreams');
  assert.deepEqual(rel.signals.observedWindows, ['all-time', '28d']);
});

test('spotify/song-geo: neither catalog window overwrites the other', () => {
  const state = shaper.createState();
  const songs = (n) => ({ songs: [{ id: 'T1', trackName: 'Track One', numStreams: String(n), numListeners: '1', numSavers: '0' }] });
  const CAT = `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs`;
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: songs(3335) }, state);
  shaper.shape({ url: `${CAT}?time-filter=all`, json: songs(65037) }, state);
  const rel = shaper.buildPayload(state).releases[0];
  assert.equal(rel.signals.streamsByWindow['28d'], 3335);
  assert.equal(rel.signals.streamsByWindow['all-time'], 65037);
  assert.equal(rel.allTimeStreams, 65037);
  // …and in the other order.
  const s2 = shaper.createState();
  shaper.shape({ url: `${CAT}?time-filter=all`, json: songs(65037) }, s2);
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: songs(3335) }, s2);
  const r2 = shaper.buildPayload(s2).releases[0];
  assert.deepEqual(r2.signals.streamsByWindow, { 'all-time': 65037, '28d': 3335 });
});

test('spotify/song-geo: a windowed count is still never promoted to allTimeStreams', () => {
  const state = shaper.createState();
  shaper.shape({
    url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`,
    json: { songs: [{ id: 'T1', trackName: 'Track One', numStreams: '3335' }] },
  }, state);
  const rel = shaper.buildPayload(state).releases[0];
  assert.equal(rel.allTimeStreams, null, 'a 28-day count in the cumulative column is data corruption');
  assert.equal(rel.signals.streamsByWindow['28d'], 3335, '…but the value is not lost either');
});

// ── CAP-21 — never label a value with a window the request did not carry ────

test('spotify/song-geo: a /stats request with no dates is `unknown`, never a 28-day default', () => {
  const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats`), 'unknown');
  assert.equal(shaper._windowFromStatsUrl('nonsense'), 'unknown');
  // The dated cases are unchanged.
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2026-08-09&to_date=2026-08-15`), '7d');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2026-07-19&to_date=2026-08-15`), '28d');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2025-08-16&to_date=2026-08-15`), '12mo');
});

test('spotify/song-geo: an undated /stats response satisfies NO role and degrades the run', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}/stats`,
    json: { followers: 10 },
  }, state);
  assert.deepEqual(res.roles, [], 'an unknown window cannot satisfy stats:28d');
  assert.deepEqual(res.degraded, ['unknown-window']);
  assert.ok(!('28d' in state.statsByWindow), 'and it is not filed under 28d either');
});

test('spotify/song-geo: per-song date params classify their own window', () => {
  assert.equal(shaper._windowFromSongDates(`${SSV}/stats?fromDate=2026-08-09&toDate=2026-08-15`).window, '7d');
  assert.equal(shaper._windowFromSongDates(`${SSV}/stats?fromDate=2026-07-19&toDate=2026-08-15`).window, '28d');
  assert.equal(shaper._windowFromSongDates(`${SSV}/stats?fromDate=2025-08-16&toDate=2026-08-15`).window, '12mo');
  assert.equal(shaper._windowFromSongDates(`${SSV}/stats`).window, 'unknown');
});

// ── CAP-23/33 — an unrecognised shape emits nothing and increments a counter ─

test('spotify/song-geo: every new parser returns null on an unknown shape, never a husk', () => {
  for (const fn of ['_parseSongCountryAggregate', '_parseSongCityAggregate',
    '_parseSongCountryTimeline', '_parseSongStats', '_parseSongInfo']) {
    for (const body of [null, undefined, 42, 'x', [], {}, { unexpected: true }]) {
      assert.equal(songParsers[fn](body), null, `${fn}(${JSON.stringify(body)})`);
    }
  }
});

test('spotify/song-geo: an unrecognised per-song body satisfies no role and is counted', () => {
  const state = shaper.createState();
  const geo = shaper.shape({ url: `${SSV}/streams/country/aggregate?fromDate=a&toDate=b`, json: { nope: 1 } }, state);
  assert.deepEqual(geo.roles, []);
  const stats = shaper.shape({ url: `${SSV}/stats?fromDate=a&toDate=b`, json: { nope: 1 } }, state);
  assert.deepEqual(stats.roles, []);
  const info = shaper.shape({ url: `${SSV}/info`, json: { nope: 1 } }, state);
  assert.deepEqual(info.roles, []);
  assert.deepEqual(
    state._parseIssues.map((i) => i.type),
    ['spotify_song_geo_unrecognised', 'spotify_song_stats_unrecognised', 'spotify_song_info_unrecognised']
  );
});

test('spotify/song-geo: no value is renormalised or zero-filled (CAP-28/29)', () => {
  // A non-numeric count stays null rather than becoming 0, and a row with no
  // display name keeps a null name rather than echoing the code.
  const rows = songParsers._parseSongCountryAggregate({ geography: [{ name: 'US', num: 'n/a' }] });
  assert.deepEqual(rows, [{ code: 'US', name: null, streams: null }]);
  // Percentages are never derived by renormalising the visible rows.
  const cities = songParsers._parseSongCityAggregate({ geography: [{ name: 'Chicago', num: '103' }] });
  assert.ok(!('percentage' in cities[0]) && !('pct' in cities[0]));
  assert.equal(songParsers._strictNum(''), null);
  assert.equal(songParsers._strictNum('0'), 0, 'a real zero IS zero');
});

// ── CAP-3 / NC-10 — the blocked source matchers stay byte-unchanged ────────

test('spotify/song-geo: the stream-sources and song-sources matchers are unchanged', () => {
  const byId = Object.fromEntries(shaper.matchers.map((m) => [m.id, m]));
  assert.equal(
    byId['song-sources'].test.toString(),
    "(u) => u.includes('song-stats-view') && (u.includes('sos-') || u.includes('/source'))"
  );
  assert.equal(byId['stream-sources'].test.toString(), '(u) => _isSourceUrl(u)');
  // …and the new per-song matchers sit BEFORE song-sources.
  const ids = shaper.matchers.map((m) => m.id);
  assert.ok(ids.indexOf('song-geo') < ids.indexOf('song-sources'));
  assert.ok(ids.indexOf('song-stats') < ids.indexOf('song-sources'));
});

test('spotify/song-geo: no source-of-streams role fires anywhere in the recording', () => {
  const { roles, payload } = replayAll();
  // The census proved these endpoints do not exist in the observed surface.
  // The honest result is zero rows — the checklist marks the role blocked (§4).
  assert.ok(!roles['song-sources'], 'song-sources fired — the census says no such endpoint exists');
  assert.ok(!roles['stream-sources']);
  assert.deepEqual(payload.sources.streamSources, []);
});

// ── NC-8 / NC-9 — home metrics and annotations ─────────────────────────────

test('spotify/song-geo: home-metrics has its own matcher and does not collide with artist-home', () => {
  const HOME = 'https://s4x-home-service.spotify.com/v1';
  assert.equal(shaper.matches(`${HOME}/artist-home-metrics?artistId=${ARTIST}&dateRange=28day`), 'home-metrics');
  assert.equal(shaper.matches(`${HOME}/artist-home?artistId=${ARTIST}`), 'artist-home');
  const state = shaper.createState();
  const res = shaper.shape({ url: `${HOME}/artist-home-metrics?artistId=${ARTIST}`, json: { streams: 1 } }, state);
  assert.deepEqual(res.roles, ['home-metrics']);
  assert.deepEqual(shaper.buildPayload(state).signals.tagged.homeMetrics, { streams: 1 });
});

test('spotify/song-geo: annotations are read, and an EMPTY feed satisfies no role', () => {
  const A = `https://generic.wg.spotify.com/audience-engagement-view/v2/artist/${ARTIST}/annotations`;
  assert.equal(shaper.matches(`${A}?to=2026-08-15&from=2025-08-16`), 'annotations');
  const { roles, state, payload } = replayAll();
  assert.ok(roles.annotations > 0, 'the populated annotations response fires the role');
  assert.ok(state.annotations.length > 0);
  assert.ok(payload.signals.tagged.annotations.length > 0);
  const s2 = shaper.createState();
  assert.deepEqual(shaper.shape({ url: `${A}?from=a&to=b`, json: { timelineAnnotations: [] } }, s2).roles, []);
});

// ── §7 dual-emit ───────────────────────────────────────────────────────────

test('spotify/song-geo: legacy payload keys keep their shapes; new data rides under signals.tagged', () => {
  const { payload, state } = replayAll();
  assert.equal(payload.kind, 'streaming');
  assert.equal(payload.platform, 'spotify');
  assert.equal(payload.artistRef.id, ARTIST);
  assert.equal(payload.period.label, 'last_28_days', 'the artist period block is unchanged');
  for (const k of ['followers', 'monthlyListeners', 'streams', 'saves', 'playlistAdds', 'streamsPerListener']) {
    assert.ok(k in payload.account);
  }
  assert.ok(Array.isArray(payload.geo.countries) && Array.isArray(payload.geo.cities));
  assert.ok(payload.geo.countries.length > 0 && payload.geo.cities.length > 0);
  assert.ok(Array.isArray(payload.sources.streamSources));
  assert.ok(payload.releases.every((r) => 'title' in r && 'isrc' in r
    && 'allTimeStreams' in r && 'last7dStreams' in r));
  const tagged = payload.signals.tagged;
  for (const k of ['songGeo', 'songStats', 'songInfo', 'homeMetrics', 'annotations',
    'catalogWindows', 'statsWindows', 'unknownWindows', 'parseIssues']) {
    assert.ok(k in tagged, `signals.tagged.${k}`);
  }
  assert.deepEqual(tagged.parseIssues, [], 'the recorded corpus parses cleanly');
  assert.deepEqual(tagged.unknownWindows, [], 'every observed window was knowable');
  assert.deepEqual(state._unknownWindows, []);
});
