'use strict';

// Capture Window (3.6) — Apple Music for Artists shaper, MULTI-WINDOW + date.
//
// Regression tests for the import-drop bug: data the user viewed under a window
// OTHER than l28 (e.g. Top Songs / Places under "12 Weeks") used to be captured
// into state.windows[period] but DROPPED at export because buildPayload only
// exported the l28 window. buildPayload now UNIONs releases across all windows
// and picks the best non-empty window per geo scope / demographics.
//
// Also covers the passive data-through-date fallback (latest_data > kpi.endDate >
// time_series.endDate) and the stats/time_series matcher (passive — the SPA
// already fires it on every Overview load).

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/apple');

const IDENTITY = 'ami:identity:ea49209ca6778c2e02dce36ba9339fec';
const BASE = 'https://artists.apple.com';

function kpiUrl(period, feature, breakout) {
  const target = { targetId: IDENTITY, targetType: 'artist', feature, sortKey: 'total', sortOrder: 'desc' };
  if (breakout) { target.breakout = breakout; target.limit = 200; }
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify([target]))}`;
}
function tsUrl(period, feature) {
  const target = { targetId: IDENTITY, targetType: 'artist', feature: feature || 'plays' };
  return `${BASE}/api/measure/stats/time_series?period=${period}&granularity=d` +
    `&targets=${encodeURIComponent(JSON.stringify([target]))}`;
}
function detailsUrl(period) {
  return `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/details/songs` +
    `?offset=0&limit=200&sortKey=plays&sortOrder=desc&period=${period}`;
}
const terrDictUrl = `${BASE}/api/measure/locations/territories?filters=PLAYS`;
const cityDictUrl = `${BASE}/api/measure/locations/${encodeURIComponent(IDENTITY)}/top_cities?period=l28`;

const kpiBody = (results, endDate) => ({ kpi: endDate ? { results, endDate } : { results } });

const TERRITORIES = [
  { id: 143441, name: 'United States', countryCode: 'USA' },
  { id: 143444, name: 'United Kingdom', countryCode: 'GBR' },
];
const TOP_CITIES = [{ id: 7780, name: 'London', areaShortName: 'ENG', countryCode: 'GBR' }];
const TERRITORY = kpiBody([
  { kpiTotal: 900, query: { territory: 143441 } },
  { kpiTotal: 200, query: { territory: 143444 } },
]);
const CITY = kpiBody([{ kpiTotal: 120, query: { city: 7780 } }]);
const GENDER = kpiBody([
  { kpiTotal: 600, query: { gender: 1 } },
  { kpiTotal: 400, query: { gender: 2 } },
]);
const AGE = kpiBody([{ kpiTotal: 500, query: { age: 3 } }]);

const feed = (state, events) => {
  const roles = [];
  for (const evt of events) {
    const r = shaper.shape(evt, state);
    if (r) roles.push(...r.roles);
  }
  return roles;
};

// ── DROP-1: songs viewed under a non-l28 window still import ──────────────────
test('multi-window: Top Songs viewed under l84 are exported in payload.releases', () => {
  const state = shaper.createState();
  // User browsed Music under 12 weeks only — songs land in windows.l84.
  feed(state, [
    { url: kpiUrl('l28', 'plays'), json: kpiBody([{ kpiTotal: 4200 }]) }, // overview default
    { url: detailsUrl('l84'), json: { data: { total: 2, results: [
      { name: 'Paper Lanterns', plays: 5370, listenersCount: 22, release: '2026-01-01' },
      { name: 'Middle of Nowhere', plays: 3330, listenersCount: 14, release: '2026-02-02' },
    ] } } },
  ]);
  const p = shaper.buildPayload(state);
  const titles = p.releases.map((r) => r.title).sort();
  assert.deepEqual(titles, ['Middle of Nowhere', 'Paper Lanterns'],
    'songs captured under l84 must NOT be dropped at export');
});

// ── DROP-2: geo viewed under a non-l28 window still imports ───────────────────
test('multi-window: Places (territory+city) viewed under l84 are exported in payload.geo', () => {
  const state = shaper.createState();
  feed(state, [
    { url: terrDictUrl, json: TERRITORIES },
    { url: cityDictUrl, json: TOP_CITIES },
    { url: kpiUrl('l84', 'plays', 'territory'), json: TERRITORY },
    { url: kpiUrl('l84', 'plays', 'city'), json: CITY },
  ]);
  const p = shaper.buildPayload(state);
  assert.equal(p.geo.countries.length, 2, 'countries captured under l84 survive export');
  assert.equal(p.geo.cities.length, 1, 'cities captured under l84 survive export');
  assert.equal(p.geo.countries[0].code, 'USA');
  assert.equal(p.geo.cities[0].name, 'London');
});

// ── DROP-3: demographics viewed under a non-l28 window still import ───────────
test('multi-window: demographics viewed under l84 are exported in payload.demographics', () => {
  const state = shaper.createState();
  feed(state, [
    { url: kpiUrl('l84', 'plays', 'gender'), json: GENDER },
    { url: kpiUrl('l84', 'plays', 'age'), json: AGE },
  ]);
  const p = shaper.buildPayload(state);
  assert.ok(p.demographics, 'demographics captured under l84 must not be dropped');
  assert.equal(p.demographics.gender.male, 60);
  assert.equal(p.demographics.gender.female, 40);
  assert.equal(p.demographics.age['25-34'], 100);
});

// ── Per-song lifetime streams: union takes allTimeStreams from the ltd window ──
test('multi-window: lifetime streams (ltd) merge onto the same song seen under l28', () => {
  const state = shaper.createState();
  feed(state, [
    { url: detailsUrl('l28'), json: { data: { results: [
      { name: 'Amber Signal', plays: 2100, listenersCount: 1500, release: '2026-05-07' },
    ] } } },
    { url: detailsUrl('ltd'), json: { data: { results: [
      { name: 'Amber Signal', plays: 54000, listenersCount: 31000, release: '2026-05-07' },
    ] } } },
  ]);
  const p = shaper.buildPayload(state);
  assert.equal(p.releases.length, 1, 'same title across windows is one merged release');
  assert.equal(p.releases[0].allTimeStreams, 54000, 'lifetime from ltd window');
  assert.equal(p.releases[0].signals.plays, 2100, 'l28 signals preserved (l28-preferred)');
});

// ── Canonical dedup: feat-credited spelling in one window == bare title in another
test('multi-window: "Song (feat. X)" (l28) and "Song" (ltd) merge to ONE release', () => {
  const state = shaper.createState();
  feed(state, [
    { url: detailsUrl('l28'), json: { data: { results: [
      { name: 'September (feat. Ava Lindqvist)', plays: 900, listenersCount: 640, release: '2026-04-01' },
    ] } } },
    { url: detailsUrl('ltd'), json: { data: { results: [
      { name: 'September', plays: 28000, listenersCount: 12000, release: '2026-04-01' },
    ] } } },
  ]);
  const p = shaper.buildPayload(state);
  assert.equal(p.releases.length, 1, 'feat-credit variant must NOT split into two releases (would double-upsert)');
  assert.equal(p.releases[0].allTimeStreams, 28000, 'lifetime from the ltd spelling merges onto the one release');
});

// ── time_series matcher: passive date + streams fallback, NO role emitted ─────
test('time_series: classified, sets capturedAt from endDate, streams fallback, no role', () => {
  const state = shaper.createState();
  assert.equal(shaper.matches(tsUrl('l28', 'plays')), 'time-series');
  const roles = feed(state, [
    { url: tsUrl('l28', 'plays'), json: {
      startDate: '2026-06-01', endDate: '2026-06-13',
      results: [{ date: '2026-06-12', value: 100 }, { date: '2026-06-13', value: 120 }],
    } },
  ]);
  assert.deepEqual(roles, [], 'time_series must NOT emit a checklist role (cannot false-pass)');
  const p = shaper.buildPayload(state);
  assert.equal(p.capturedAt, '2026-06-13', 'capturedAt from time_series endDate');
  assert.equal(p.capturedAtSource, 'timeseries_enddate');
  assert.equal(p.account.streams, 220, 'streams fallback = sum of daily values when kpi absent');
  assert.deepEqual(p.signals.windows.l28.timeSeries.map((x) => x.value), [100, 120]);
});

// ── time_series must NOT match the unrelated listeningNow ticker ──────────────
test('time_series: listeningNow/<id>/time_series is NOT matched', () => {
  assert.equal(
    shaper.matches(`${BASE}/api/measure/listeningNow/${encodeURIComponent(IDENTITY)}/time_series`),
    null,
    'live-listener ticker must not be treated as the stats time-series',
  );
});

// ── Date precedence: latest_data > kpi.endDate > time_series.endDate ──────────
test('capturedAt precedence: kpi.endDate outranks time_series, latest_data outranks both', () => {
  // time_series first (rank 1), then kpi endDate (rank 2) overrides.
  const a = shaper.createState();
  feed(a, [
    { url: tsUrl('l28', 'plays'), json: { endDate: '2026-06-10', results: [{ date: '2026-06-10', value: 5 }] } },
    { url: kpiUrl('l28', 'plays'), json: kpiBody([{ kpiTotal: 4200 }], '2026-06-13') },
  ]);
  assert.equal(shaper.buildPayload(a).capturedAt, '2026-06-13', 'kpi endDate outranks time_series');

  // latest_data wins even when it arrives AFTER a kpi endDate.
  const b = shaper.createState();
  feed(b, [
    { url: kpiUrl('l28', 'plays'), json: kpiBody([{ kpiTotal: 4200 }], '2026-06-13') },
    { url: `${BASE}/api/measure/stats/latest_data`, json: '2026-06-14T00:00:00Z' },
  ]);
  const pb = shaper.buildPayload(b);
  assert.equal(pb.capturedAt, '2026-06-14', 'latest_data outranks kpi endDate regardless of order');
  assert.equal(pb.capturedAtSource, 'latest_data');

  // latest_data is NOT overwritten by a later lower-trust source.
  const c = shaper.createState();
  feed(c, [
    { url: `${BASE}/api/measure/stats/latest_data`, json: '2026-06-14T00:00:00Z' },
    { url: tsUrl('l28', 'plays'), json: { endDate: '2026-06-10', results: [{ date: '2026-06-10', value: 5 }] } },
  ]);
  assert.equal(shaper.buildPayload(c).capturedAt, '2026-06-14', 'lower-trust source cannot downgrade latest_data');
});

// ── Geo completeness: a territory with a code but no dict name still survives ──
test('geo: territory with ISO code but no name falls back to the code (not dropped)', () => {
  const state = shaper.createState();
  feed(state, [
    // Dictionary entry resolves the code but Apple returned no display name.
    { url: terrDictUrl, json: [{ id: 999001, name: null, countryCode: 'BRA' }] },
    { url: kpiUrl('l28', 'plays', 'territory'), json: kpiBody([{ kpiTotal: 77, query: { territory: 999001 } }]) },
  ]);
  const p = shaper.buildPayload(state);
  assert.equal(p.geo.countries.length, 1, 'coded territory must not be silently dropped');
  assert.equal(p.geo.countries[0].code, 'BRA');
  assert.equal(p.geo.countries[0].name, 'BRA', 'name falls back to the ISO code');
});

// ── No-date case still reports the 'fallback' sentinel downstream relies on ────
test('capturedAtSource: stays "fallback" when no passive date source fired', () => {
  const state = shaper.createState();
  feed(state, [{ url: detailsUrl('l28'), json: { data: { results: [{ name: 'X', plays: 1 }] } } }]);
  const p = shaper.buildPayload(state);
  assert.equal(p.capturedAtSource, 'fallback');
});

// ─── Per-song geo (release_geo) + adamId→title + multi-metric ADL ───────────────

const SONG_ID = '2677178824'; // Paper Lanterns
function songKpiUrl(period, feature, breakout, songId) {
  const target = { targetId: songId, targetType: 'song', feature, artistId: IDENTITY, sortKey: 'total', sortOrder: 'desc' };
  if (breakout) { target.breakout = breakout; target.limit = 5; }
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d` +
    `&targets=${encodeURIComponent(JSON.stringify([target]))}`;
}
function catalogSongsUrl() {
  return `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/songs?offset=0&limit=200`;
}

// T8.9 — per-song geo lands in payload.releaseGeo.byAdamId[SONG_ID] with names joined.
test('T8.9 — per-song geo lands in payload.releaseGeo.byAdamId, names joined via dict', () => {
  const state = shaper.createState();
  feed(state, [
    { url: terrDictUrl, json: TERRITORIES },
    { url: cityDictUrl, json: TOP_CITIES },
    { url: songKpiUrl('l28', 'plays', 'territory', SONG_ID), json: kpiBody([{ kpiTotal: 132, query: { territory: 143441 } }]) },
    { url: songKpiUrl('l28', 'plays', 'city', SONG_ID), json: kpiBody([{ kpiTotal: 46, query: { city: 7780 } }]) },
  ]);
  const p = shaper.buildPayload(state);
  assert.ok(p.releaseGeo && p.releaseGeo.byAdamId, 'releaseGeo present');
  const slice = p.releaseGeo.byAdamId[SONG_ID].l28;
  assert.equal(slice.countries[0].name, 'United States', 'territory name joined');
  assert.equal(slice.countries[0].listeners, 132, 'per-song plays preserved');
  assert.equal(slice.cities[0].name, 'London', 'city name joined');
  assert.equal(slice.cities[0].listeners, 46);
  // Artist-level geo must remain untouched by the per-song requests.
  assert.equal(p.geo.countries.length, 0, 'per-song geo never leaks into artist geo');
});

// T8.10 — adamId→title captured from catalog/<id>/songs → releaseGeo.titles.
test('T8.10 — adamId→title from catalog/<id>/songs surfaces in releaseGeo.titles', () => {
  const state = shaper.createState();
  feed(state, [
    { url: terrDictUrl, json: TERRITORIES },
    { url: catalogSongsUrl(), json: { data: { results: [{ adamId: SONG_ID, name: 'Paper Lanterns' }] } } },
    { url: songKpiUrl('l28', 'plays', 'territory', SONG_ID), json: kpiBody([{ kpiTotal: 132, query: { territory: 143441 } }]) },
  ]);
  const p = shaper.buildPayload(state);
  assert.equal(p.releaseGeo.titles[SONG_ID], 'Paper Lanterns', 'title paired to adamId');
});

// T8.11 — per-song geo ADL (avg daily listeners) captured from the multi-feature row.
test('T8.11 — per-song geo captures ADL (avgDailyListeners) alongside plays', () => {
  const state = shaper.createState();
  feed(state, [
    { url: terrDictUrl, json: TERRITORIES },
    { url: songKpiUrl('l28', 'plays', 'territory', SONG_ID), json: kpiBody([{ kpiTotal: 132, kpiAverage: 23, query: { territory: 143441 } }]) },
  ]);
  const c = shaper.buildPayload(state).releaseGeo.byAdamId[SONG_ID].l28.countries[0];
  assert.equal(c.listeners, 132, 'plays preserved');
  assert.equal(c.avgDailyListeners, 23, 'ADL captured (not plays)');
});

// T8.12 — artist geo ADL surfaced WITHOUT dropping the back-compat `listeners` (=plays).
test('T8.12 — artist geo: listeners stays plays (back-compat) AND ADL is added', () => {
  const state = shaper.createState();
  feed(state, [
    { url: terrDictUrl, json: TERRITORIES },
    { url: kpiUrl('l28', 'plays', 'territory'), json: kpiBody([{ kpiTotal: 900, kpiAverage: 23, query: { territory: 143441 } }]) },
  ]);
  const c = shaper.buildPayload(state).geo.countries[0];
  assert.equal(c.listeners, 900, 'listeners === plays (back-compat, do not rename)');
  assert.equal(c.activeListeners, 23, 'ADL persists via activeListeners → audience_geo.active_listeners');
  assert.equal(c.avgDailyListeners, 23, 'explicit ADL alias');
});

// T8.13 — a nameless city is NOT silently dropped (falls back to its id).
test('T8.13 — nameless artist city survives with an id fallback (never dropped)', () => {
  const state = shaper.createState();
  feed(state, [
    // No city dict entry for id 9999 → name unresolved.
    { url: kpiUrl('l28', 'plays', 'city'), json: kpiBody([{ kpiTotal: 50, query: { city: 9999 } }]) },
  ]);
  const cities = shaper.buildPayload(state).geo.cities;
  assert.equal(cities.length, 1, 'nameless city must not vanish');
  assert.equal(cities[0].name, 'City 9999', 'falls back to the city id');
});

// T8.14 — granularity (d/w/m) must NOT split windows; same period → one window.
test('T8.14 — granularity does not create a spurious window', () => {
  const state = shaper.createState();
  const gUrl = (g) => `${BASE}/api/measure/stats/kpi?period=l28&granularity=${g}` +
    `&targets=${encodeURIComponent(JSON.stringify([{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song' }]))}`;
  feed(state, [
    { url: gUrl('d'), json: kpiBody([{ kpiTotal: 1906, query: { song: 'all' } }]) },
    { url: gUrl('w'), json: kpiBody([{ kpiTotal: 1906, query: { song: 'all' } }]) },
  ]);
  assert.deepEqual(Object.keys(state.windows), ['l28'], 'both granularities land in windows.l28');
});

// T8.15 — an empty session OMITS releaseGeo entirely (pays nothing).
test('T8.15 — empty session omits payload.releaseGeo', () => {
  const state = shaper.createState();
  feed(state, [{ url: kpiUrl('l28', 'plays'), json: kpiBody([{ kpiTotal: 4200 }]) }]);
  const p = shaper.buildPayload(state);
  assert.equal(p.releaseGeo, undefined, 'no per-song geo → releaseGeo omitted');
});

// T8.16 — catalog/<id>/songs matcher must NOT steal /details/songs.
test('T8.16 — catalog-songs matcher does not steal details/songs', () => {
  assert.equal(shaper.matches(detailsUrl('l28')), 'details', 'details/songs stays details');
  assert.equal(shaper.matches(catalogSongsUrl()), 'catalog-songs', 'bare catalog list is catalog-songs');
});
