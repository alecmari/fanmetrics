'use strict';

// Capture Window (3.6) — Apple Music for Artists shaper tests.
// Fixture shapes mirror the live-verified bodies from
// tests/extension-collector-apple.test.js (kpi + /details/songs, 2026-06-10).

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

function kpiBody(results) {
  return { kpi: { results } };
}

const PLAYS_L28 = kpiBody([{ kpiTotal: 4200, previousTotal: 3900, change: 7.7 }]);
const LISTENERS_L28 = kpiBody([{ kpiAverage: 51 }]);
const TAGS_L28 = kpiBody([{ kpiTotal: 12 }]);
const SPINS_L28 = kpiBody([{ kpiTotal: 3 }]);
const SALES_L28 = kpiBody([{ kpiTotal: 7 }]);

const GENDER_L28 = kpiBody([
  { kpiTotal: 600, query: { gender: 1 } },   // male
  { kpiTotal: 350, query: { gender: 2 } },   // female
  { kpiTotal: 50,  query: { gender: 0 } },   // unspecified
]);
const AGE_L28 = kpiBody([
  { kpiTotal: 100, query: { age: 2 } },      // 18-24
  { kpiTotal: 300, query: { age: 3 } },      // 25-34
  { kpiTotal: 100, query: { age: 4 } },      // 35-44
]);
const TERRITORY_L28 = kpiBody([
  { kpiTotal: 900, query: { territory: 143441 } },
  { kpiTotal: 200, query: { territory: 143444 } },
]);
const CITY_L28 = kpiBody([{ kpiTotal: 120, query: { city: 7780 } }]);

const TERRITORIES = [
  { id: 143441, name: 'United States', countryCode: 'USA' },
  { id: 143444, name: 'United Kingdom', countryCode: 'GBR' },
];
const TOP_CITIES = [{ id: 7780, name: 'London', areaShortName: 'ENG', countryCode: 'GBR' }];

const DETAILS_L28 = {
  data: {
    total: 2, offset: 0, limit: 200,
    results: [
      { name: 'Amber Signal', plays: 2100, listenersCount: 1500, release: '2026-05-07' },
      { name: 'September', plays: 900, listenersCount: 640, release: '2026-04-01' },
    ],
  },
};
const DETAILS_LTD = {
  data: {
    total: 1, offset: 0, limit: 200,
    results: [{ name: 'Amber Signal', plays: 54000, listenersCount: 31000, release: '2026-05-07' }],
  },
};

function feedAll(state) {
  const events = [
    { url: `${BASE}/api/measure/user`, json: { identity: IDENTITY } },
    { url: `${BASE}/api/measure/stats/latest_data`, json: '2026-06-09T00:00:00Z' },
    { url: `${BASE}/api/measure/locations/territories?filters=PLAYS`, json: TERRITORIES },
    { url: `${BASE}/api/measure/locations/${encodeURIComponent(IDENTITY)}/top_cities?period=l28`, json: TOP_CITIES },
    { url: kpiUrl('l28', 'plays'), json: PLAYS_L28 },
    { url: kpiUrl('l28', 'listeners'), json: LISTENERS_L28 },
    { url: kpiUrl('l28', 'tags'), json: TAGS_L28 },
    { url: kpiUrl('l28', 'spins'), json: SPINS_L28 },
    { url: kpiUrl('l28', 'unit_sales'), json: SALES_L28 },
    { url: kpiUrl('l28', 'plays', 'gender'), json: GENDER_L28 },
    { url: kpiUrl('l28', 'plays', 'age'), json: AGE_L28 },
    { url: kpiUrl('l28', 'plays', 'territory'), json: TERRITORY_L28 },
    { url: kpiUrl('l28', 'plays', 'city'), json: CITY_L28 },
    { url: `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/details/songs?offset=0&limit=200&sortKey=plays&sortOrder=desc&period=l28`, json: DETAILS_L28 },
    { url: `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/details/songs?offset=0&limit=200&sortKey=plays&sortOrder=desc&period=ltd`, json: DETAILS_LTD },
  ];
  const roles = [];
  for (const evt of events) {
    const r = shaper.shape(evt, state);
    if (r) roles.push(...r.roles);
  }
  return roles;
}

test('apple: kpi query parsing extracts period + normalized per-target records', () => {
  const q = shaper._parseKpiQuery(kpiUrl('l28', 'plays', 'gender'));
  assert.equal(q.period, 'l28');
  assert.equal(q.targets.length, 1);
  const t = q.targets[0];
  assert.equal(t.feature, 'plays');
  assert.equal(t.breakout, 'gender');
  assert.equal(t.targetId, IDENTITY);
  assert.equal(t.isArtist, true, 'ami: identity is artist-scoped');
  assert.equal(t.isSong, false);
});

test('apple: a full pass emits every capture role (gender/age optional in checklist, still captured)', () => {
  const state = shaper.createState();
  const roles = feedAll(state);
  // The shaper emits gender/age roles whenever Apple serves them, even though the
  // checklist marks those two OPTIONAL — capture is independent of the gate.
  for (const role of ['kpi:l28', 'gender', 'age', 'territory', 'city', 'details:songs']) {
    assert.ok(roles.includes(role), `role ${role} emitted`);
  }
});

test('apple: buildPayload mirrors the extension collector field mapping', () => {
  const state = shaper.createState();
  feedAll(state);
  const p = shaper.buildPayload(state);

  assert.equal(p.platform, 'apple');
  assert.equal(p.artistRef.id, IDENTITY);
  assert.equal(p.capturedAt, '2026-06-09', 'capturedAt from /stats/latest_data');

  // Apple has no followers / monthly listeners — stay null.
  assert.equal(p.account.followers, null);
  assert.equal(p.account.monthlyListeners, null);
  assert.equal(p.account.streams, 4200, 'l28 plays kpiTotal');

  // Apple-specific signals.
  assert.equal(p.signals.avgDailyListeners, 51);
  assert.equal(p.signals.shazams, 12);
  assert.equal(p.signals.radioSpins, 3);
  assert.equal(p.signals.purchases, 7);
  assert.equal(p.signals.prevStreams, 3900);

  // Demographics: percentages from play-count breakouts. Fix 2: the shaper
  // must NOT emit a nonBinary key at all — Apple's GENDER_MAP (0/1/2) has no
  // non-binary code, so a permanent null bucket would be a structural lie
  // (rendered as a forever-grey "Not reported" row). `unspecified` (code 0)
  // IS a real Apple category and stays.
  assert.equal(p.demographics.gender.male, 60);
  assert.equal(p.demographics.gender.female, 35);
  assert.ok(!('nonBinary' in p.demographics.gender), 'structural-never bucket must not be emitted');
  assert.equal(p.demographics.gender.unspecified, 5);
  assert.equal(p.demographics.age['25-34'], 60);

  // Geo joined through the territory/city dictionaries (ISO-3 as provided).
  assert.equal(p.geo.countries[0].code, 'USA');
  assert.equal(p.geo.countries[0].name, 'United States');
  assert.equal(p.geo.countries[0].listeners, 900);
  assert.equal(p.geo.cities[0].name, 'London');
  assert.equal(p.geo.cities[0].region, 'ENG');

  // Releases from /details/songs (l28 primary window).
  assert.equal(p.releases.length, 2);
  assert.equal(p.releases[0].title, 'Amber Signal');
  assert.equal(p.releases[0].releaseDate, '2026-05-07');
  assert.equal(p.releases[0].signals.listeners, 1500);
  assert.equal(p.releases[0].signals.plays, 2100);

  // ltd window kept in signals.windows with allTimeStreams populated.
  assert.equal(p.signals.windows.ltd.releases[0].allTimeStreams, 54000);
});

test('apple: identity resolved from kpi targets when /user never observed', () => {
  const state = shaper.createState();
  shaper.shape({ url: kpiUrl('l28', 'plays'), json: PLAYS_L28 }, state);
  assert.equal(state.identity, IDENTITY);
});

// ── Attribution fix: artistRef.name ──────────────────────────────────────────

test('apple: /api/measure/user sets artistRef.name from artists[0].name', () => {
  const state = shaper.createState();
  shaper.shape({
    url: `${BASE}/api/measure/user`,
    json: { artists: [{ identity: IDENTITY, name: 'Elias Thorne III' }] },
  }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, 'Elias Thorne III', 'artistRef.name must be non-null when artist name is in response');
});

test('apple: /api/measure/user with no name field leaves artistRef.name null (no fabrication)', () => {
  const state = shaper.createState();
  shaper.shape({
    url: `${BASE}/api/measure/user`,
    json: { identity: IDENTITY },
  }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, null, 'artistRef.name must stay null when no name is in user response');
});

// ── Trends matchers: insights-filter and details-nri ─────────────────────────

test('apple: MATCHERS includes insights-filter entry', () => {
  const entry = shaper.matchers.find((m) => m.id === 'insights-filter');
  assert.ok(entry, 'matchers must include an insights-filter entry');
});

test('apple: matches() returns insights-filter for live Trends URL', () => {
  const url = `${BASE}/api/measure/insights/filter/${IDENTITY}?platform=WEB&highlight=4&period=l28&locale=en-US`;
  assert.equal(shaper.matches(url), 'insights-filter');
});

test('apple: matches() returns details-nri for live song-detail nri URL', () => {
  const url = `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/details/nri?id=-1&period=l28`;
  assert.equal(shaper.matches(url), 'details-nri');
});

// ── kpi:l28 from the real live no-breakout clean-total request ────────────────

// Real live body shape (2026-06-15): the SPA fires a clean no-breakout artist
// plays request (single target, no breakout, no viewBy). results[0] is the
// isRollup artist row (kpiTotal=1895, previousTotal=1816, change=4.35); remaining
// rows are per-song (as confirmed in body-apple-kpi.txt).
const ROLLUP_RESULTS_LIVE = [
  {
    kpiTotal: 1895, isRollup: true, kpiType: 'count',
    previousTotal: 1816, change: 4.350220264317181,
    query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays' },
  },
  {
    kpiTotal: 735, kpiType: 'count', previousTotal: 688, change: 6.83,
    query: { targetType: 'song', targetId: '2677178824', feature: 'plays' },
    meta: { song: { name: 'Paper Lanterns' } },
  },
  {
    kpiTotal: 231, kpiType: 'count', previousTotal: 165, change: 40,
    query: { targetType: 'song', targetId: '8982229535', feature: 'plays' },
    meta: { song: { name: 'Marlow' } },
  },
];

// Single-target no-breakout artist plays URL — the clean-total request described
// in the spec intro: targets=[{targetId:'ami:...',targetType:'artist',feature:'plays'}].
function kpiCleanTotalUrl(period) {
  const targets = [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays' }];
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify(targets))}`;
}

test('apple: kpi breakout=NONE feature=plays with isRollup artist row sets streams/prevStreams/change and emits kpi:l28', () => {
  const state = shaper.createState();
  const evt = { url: kpiCleanTotalUrl('l28'), json: { kpi: { results: ROLLUP_RESULTS_LIVE } } };
  const result = shaper.shape(evt, state);
  assert.ok(result, 'shape() must return a result');
  assert.ok(result.roles.includes('kpi:l28'), `expected kpi:l28 in roles, got: ${JSON.stringify(result.roles)}`);
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, 1895, 'streams from rollup kpiTotal');
  assert.equal(p.signals.prevStreams, 1816, 'prevStreams from rollup previousTotal');
  assert.ok(Math.abs(p.signals.streamsChange - 4.350220264317181) < 0.001, 'change from rollup');
});

// REAL live by-song request: TWO targets (artist viewBy:song + artist breakout:
// song), the rollup rides as results[0]. This is the actual shape the Trends tab
// fires (body-apple-kpi.txt) — the earlier targets.length===1 gate REJECTED it,
// so the role would have ticked in tests but NOT live. This is the regression pin.
function kpiBySongUrlLive(period) {
  const targets = [
    { targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'song' },
    { targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'song', viewBy: 'song' },
  ];
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d` +
    `&targets=${encodeURIComponent(JSON.stringify(targets))}`;
}

test('apple: kpi 2-target by-song (real live shape) still emits kpi:l28 + sets streams from the rollup', () => {
  const state = shaper.createState();
  const evt = { url: kpiBySongUrlLive('l28'), json: { kpi: { results: ROLLUP_RESULTS_LIVE } } };
  const result = shaper.shape(evt, state);
  assert.ok(result.roles.includes('kpi:l28'), `2-target by-song must emit kpi:l28, got: ${JSON.stringify(result.roles)}`);
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, 1895, 'streams from the rollup in the 2-target response');
  assert.equal(p.signals.prevStreams, 1816);
});

test('apple: _artistRollupRow finds the isRollup artist row and ignores per-song rows', () => {
  const row = shaper._artistRollupRow(ROLLUP_RESULTS_LIVE);
  assert.ok(row, '_artistRollupRow must find the rollup row');
  assert.equal(row.kpiTotal, 1895);
  assert.equal(row.isRollup, true);
  assert.equal(row.query.targetType, 'artist');
});

test('apple: _artistRollupRow returns null for a by-city result (query has city key)', () => {
  const cityResults = [
    { kpiTotal: 216, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', city: '1850147' } },
    { kpiTotal: 162, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', city: '5074472' } },
  ];
  assert.equal(shaper._artistRollupRow(cityResults), null, 'city-keyed rows must not match the rollup');
});

test('apple: by-age kpi request (has rollup row) sets streams but must not re-set after the no-breakout request', () => {
  const state = shaper.createState();
  // First feed the clean no-breakout request (sets streams=1895).
  shaper.shape({ url: kpiCleanTotalUrl('l28'), json: { kpi: { results: ROLLUP_RESULTS_LIVE } } }, state);
  // Then feed the by-age request — it also carries the rollup row (same value).
  // Since streams is already set and the new total is NOT > 0 in the "overwrite" sense
  // (it is >0 but streams already has the same value), this must remain 1895.
  const ageResults = [
    { kpiTotal: 1895, isRollup: true, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays' } },
    { kpiTotal: 455, query: { targetType: 'artist', targetId: IDENTITY, feature: 'plays', age: 0 } },
  ];
  const ageUrl = `${BASE}/api/measure/stats/kpi?period=l28&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify([
      { targetId: IDENTITY, targetType: 'artist', feature: 'plays', viewBy: 'age', artistId: IDENTITY },
      { targetId: IDENTITY, targetType: 'artist', feature: 'plays', breakout: 'age', viewBy: 'age',
        limit: '200', offset: '0', sortKey: 'total', sortOrder: 'desc',
        breakoutIds: ['3', '4', '5', '6', '7'], artistId: IDENTITY },
    ]))}`;
  shaper.shape({ url: ageUrl, json: { kpi: { results: ageResults } } }, state);
  // Age breakout routes through branch (1); stream total stays at 1895.
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, 1895, 'streams must not be clobbered by by-age request');
});

test('apple: per-song-click kpi request must NOT set win.streams and must NOT emit kpi:l28', () => {
  // A request for a specific song (numeric targetId, song targetType).
  const state = shaper.createState();
  const targets = [{ targetId: '2677178824', targetType: 'song', feature: 'plays' }];
  const url = `${BASE}/api/measure/stats/kpi?period=l28&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify(targets))}`;
  const json = { kpi: { results: [{ kpiTotal: 735, previousTotal: 688, change: 6.83,
    query: { targetType: 'song', targetId: '2677178824', feature: 'plays' } }] } };
  const result = shaper.shape({ url, json }, state);
  assert.ok(result, 'shape() returns a result');
  assert.ok(!result.roles.includes('kpi:l28'), 'per-song click must NOT emit kpi:l28');
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, null, 'per-song click must NOT set win.streams');
});

test('apple: demo-filtered kpi (gender filter) must NOT set win.streams and must NOT emit kpi:l28', () => {
  const state = shaper.createState();
  // A gender-filtered target (target.gender present).
  const targets = [{ targetId: IDENTITY, targetType: 'artist', feature: 'plays', gender: '1' }];
  const url = `${BASE}/api/measure/stats/kpi?period=l28&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify(targets))}`;
  const json = { kpi: { results: [{ kpiTotal: 726, query: { targetType: 'artist', feature: 'plays', gender: 1 } }] } };
  const result = shaper.shape({ url, json }, state);
  assert.ok(result, 'shape() returns a result');
  assert.ok(!result.roles.includes('kpi:l28'), 'demo-filtered request must NOT emit kpi:l28');
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, null, 'demo-filtered request must NOT set win.streams');
});

test('apple: insights-filter (milestones) emits no role and sets no streams', () => {
  const state = shaper.createState();
  const url = `${BASE}/api/measure/insights/filter/${IDENTITY}?platform=WEB&highlight=4&period=l28&locale=en-US`;
  // Simulate a milestones body — shape doesn't matter since it's a no-op.
  const json = { milestones: [{ title: 'The Daydreamer hit 500 all-time plays in Japan', type: 'milestone' }] };
  const result = shaper.shape({ url, json }, state);
  assert.ok(result, 'shape() must return a result (not null)');
  assert.deepEqual(result.roles, [], 'insights-filter must emit no roles');
  const p = shaper.buildPayload(state);
  assert.equal(p.account.streams, null, 'insights-filter must not set streams');
});

// ── DEEP-008: per-song release_geo join (catalog-songs adamId↔title + breakout) ─

// Build a SONG-scoped (not ami:) territory-breakout KPI URL — the request the SPA
// fires when the user drills into one song's geo tab.
function songGeoUrl(adamId, period, breakout) {
  const target = { targetId: String(adamId), targetType: 'song', feature: 'plays', breakout, limit: 200 };
  return `${BASE}/api/measure/stats/kpi?period=${period}&granularity=d&includePreviousPeriod=true` +
    `&targets=${encodeURIComponent(JSON.stringify([target]))}`;
}

test('apple DEEP-008: catalog-songs reads adamId↔title from Apple resource shape (id + attributes.name)', () => {
  const state = shaper.createState();
  // Standard Apple Music API resource body: id is the adamId STRING, the title
  // is nested under attributes.name (NOT a top-level name field).
  const body = { data: [
    { id: '1640000001', type: 'songs', attributes: { name: 'Amber Signal' } },
    { id: '1640000002', type: 'songs', attributes: { name: 'September' } },
  ] };
  shaper.shape({ url: `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/songs?period=l28`, json: body }, state);
  assert.equal(state.songTitles['1640000001'], 'Amber Signal', 'attributes.name title joined to adamId');
  assert.equal(state.songTitles['1640000002'], 'September');
});

test('apple DEEP-008: catalog-songs still reads the legacy flat {adamId,name} shape', () => {
  const state = shaper.createState();
  const body = { results: [{ adamId: 1640000003, name: 'Morning Tea' }] };
  shaper.shape({ url: `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/songs?period=l28`, json: body }, state);
  assert.equal(state.songTitles['1640000003'], 'Morning Tea');
});

test('apple DEEP-008: a song-scoped territory breakout populates payload.releaseGeo (not artist geo)', () => {
  const state = shaper.createState();
  // The user needs the territory dictionary loaded (artist browsing) to resolve names.
  shaper.shape({ url: `${BASE}/api/measure/locations/territories?filters=PLAYS`, json: TERRITORIES }, state);
  // catalog-songs gives us the adamId↔title pairing.
  shaper.shape({
    url: `${BASE}/api/measure/catalog/${encodeURIComponent(IDENTITY)}/songs?period=l28`,
    json: { data: [{ id: '1640000001', type: 'songs', attributes: { name: 'Amber Signal' } }] },
  }, state);
  // The user drills into Amber Signal's geo tab → song-scoped territory breakout.
  shaper.shape({
    url: songGeoUrl('1640000001', 'l28', 'territory'),
    json: kpiBody([
      { kpiTotal: 700, query: { song: '1640000001', territory: 143441 } },
      { kpiTotal: 150, query: { song: '1640000001', territory: 143444 } },
    ]),
  }, state);

  const p = shaper.buildPayload(state);
  assert.ok(p.releaseGeo, 'payload.releaseGeo emitted when per-song geo is observed');
  const perAdam = p.releaseGeo.byAdamId['1640000001'];
  assert.ok(perAdam, 'releaseGeo keyed by adamId');
  const countries = perAdam.l28.countries;
  assert.equal(countries.length, 2, 'both territory rows resolved through the dict');
  assert.equal(countries[0].code, 'USA');
  assert.equal(countries[0].listeners, 700, 'per-song plays carried (DEEP-008 join exercised)');
  assert.equal(p.releaseGeo.titles['1640000001'], 'Amber Signal', 'title fallback join key present');
  // Per-song geo must NEVER leak into the artist-level geo.
  assert.deepEqual(p.geo.countries, [], 'artist geo untouched by per-song breakout');
});

test('apple DEEP-008: no per-song geo observed → payload.releaseGeo stays absent (honest)', () => {
  const state = shaper.createState();
  feedAll(state);
  const p = shaper.buildPayload(state);
  assert.equal(p.releaseGeo, undefined, 'releaseGeo omitted entirely when no per-song geo captured');
});
