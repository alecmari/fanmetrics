'use strict';

// Capture Window (3.6) — Spotify shaper tests.
// Fixture shapes mirror the live-verified bodies from the extension collector
// tests (audience-engagement-view/v1, catalog-view/v1, fanatic v2 — 2026-06-09).

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/spotify');

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;

const STATS_28D = {
  streams: { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  streams_per_listener: { current_period_agg: '1.9' },
  saves: { current_period_agg: '170' },
  playlist_adds: { current_period_agg: '364' },
  followers: { current_period_agg: '2030' },
  monthly_active_listeners: { monthlyActiveListeners: { currentPeriodAgg: '1500' } },
};

const LOCATIONS = {
  geography: [
    { name: 'United States', num: '1252', activeListeners: '784', pctActiveListeners: '62.6' },
    { name: 'United Kingdom', num: '168', activeListeners: '113', pctActiveListeners: '67.3' },
  ],
};

const TOP_CITIES = {
  geography: [{ name: 'London', num: '54', region: 'ENG', country: 'GB' }],
};

const GENDER = { female: '1128', male: '1547', nonbinary: '28', unknown: '113' };
const GENDER_BY_AGE = {
  age_0_17: '141', age_18_24: '676', age_25_34: '1042', age_35_44: '366',
  age_45_54: '282', age_55_64: '197', age_65: '112',
};

const SONGS = {
  songs: [
    { trackName: 'September', numStreams: '5362', numListeners: '2803', numSavers: '170' },
    { trackName: 'Sparse', numStreams: '1116', numListeners: '845', numSavers: '54' },
  ],
};

const SEGMENTS = {
  artistId: ARTIST,
  mostRecentSegmentCounts: {
    date: '2026-06-08',
    listeners: { active: { total: 900, super: 120, moderate: 400, light: 380 }, newActive: 65 },
  },
};

const META = { latestDate: '2026-06-08' };

function feedAll(state) {
  const events = [
    { url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D },
    { url: `${AEV}/locations?time_filter=28day`, json: LOCATIONS },
    { url: `${AEV}/top-cities?time_filter=28day`, json: TOP_CITIES },
    { url: `${AEV}/gender?time_filter=28day`, json: GENDER },
    { url: `${AEV}/gender-by-age?time_filter=28day`, json: GENDER_BY_AGE },
    { url: `https://generic.wg.spotify.com/fanatic-audience-segments/v2/artist/${ARTIST}/segments`, json: SEGMENTS },
    { url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`, json: SONGS },
    { url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META },
  ];
  const roles = [];
  for (const evt of events) {
    const r = shaper.shape(evt, state);
    if (r) roles.push(...r.roles);
  }
  return roles;
}

test('spotify: URL classification covers every checklist surface', () => {
  assert.equal(shaper.matches(`${AEV}/stats?from_date=a&to_date=b`), 'stats');
  assert.equal(shaper.matches(`${AEV}/gender?time_filter=28day`), 'gender');
  assert.equal(shaper.matches(`${AEV}/gender-by-age?time_filter=28day`), 'gender-by-age');
  assert.equal(shaper.matches(`${AEV}/locations?time_filter=28day`), 'locations');
  assert.equal(shaper.matches(`${AEV}/top-cities?time_filter=28day`), 'top-cities');
  assert.equal(shaper.matches('https://generic.wg.spotify.com/catalog-view/v1/artist/x/songs'), 'songs');
  assert.equal(shaper.matches('https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date'), 'meta');
  assert.equal(shaper.matches('https://artists.spotify.com/some/page.html'), null, 'page navigations are not data');
});

test('spotify: stats window inferred from from_date/to_date span', () => {
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2026-06-01&to_date=2026-06-08`), '7d');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`), '28d');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2025-06-08&to_date=2026-06-08`), '12mo');
});

test('spotify: full pass satisfies all required checklist roles', () => {
  const state = shaper.createState();
  const roles = feedAll(state);
  for (const required of ['stats:28d', 'gender', 'gender-by-age', 'locations', 'top-cities', 'catalog-view']) {
    assert.ok(roles.includes(required), `role ${required} satisfied`);
  }
});

test('spotify: buildPayload assembles the extension-compatible payload', () => {
  const state = shaper.createState();
  feedAll(state);
  const p = shaper.buildPayload(state);

  assert.equal(p.kind, 'streaming');
  assert.equal(p.platform, 'spotify');
  assert.equal(p.artistRef.id, ARTIST, 'artist id extracted from API URL');
  assert.equal(p.capturedAt, '2026-06-08', 'capturedAt from meta/latest-date (S4A-VAL-5)');
  assert.equal(p.capturedAtSource, 'meta');

  // Account from the 28d stats window + segments.
  assert.equal(p.account.streams, 5362);
  assert.equal(p.account.followers, 2030);
  assert.equal(p.account.monthlyListeners, 2803);
  assert.equal(p.account.monthlyActiveListeners, 1500);
  assert.equal(p.account.saves, 170);
  assert.equal(p.account.playlistAdds, 364);
  assert.equal(p.account.superListeners, 120);
  assert.equal(p.account.newActiveListeners, 65);

  // Geo: countries have code:null (S4A-VAL-1); cities carry ISO-2 (S4A-VAL-2).
  assert.equal(p.geo.countries.length, 2);
  assert.equal(p.geo.countries[0].code, null);
  assert.equal(p.geo.countries[0].name, 'United States');
  assert.equal(p.geo.cities[0].country, 'GB');

  // Demographics are percentages 0–100, 1-decimal (S4A-VAL-3).
  const g = p.demographics.gender;
  assert.ok(g.male > 0 && g.male < 100);
  assert.ok(Math.abs((g.male + g.female + g.nonBinary + g.unspecified) - 100) < 0.5);

  // Releases from catalog-view.
  // The songs URL carries time-filter=28day (a windowed request), so allTimeStreams
  // must be null — windowed counts must never enter the cumulative DB column.
  // The 28-day stream count lands in signals.windowStreams28d (carried through
  // signals.observedWindows=['28d']) rather than allTimeStreams.
  assert.equal(p.releases.length, 2);
  assert.equal(p.releases[0].title, 'September');
  assert.equal(p.releases[0].allTimeStreams, null,
    'S4A-VAL-4 fix: 28d windowed numStreams must NOT populate allTimeStreams (data corruption)');
  assert.equal(p.releases[0].signals.listeners28d, 2803);

  // Multi-window signal block carries the 28d entry.
  assert.ok(Array.isArray(p.signals.windows));
  assert.equal(p.signals.windows[0].window, '28d');
});

test('spotify: capturedAt falls back to today when meta never observed', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.capturedAtSource, 'fallback');
  assert.match(p.capturedAt, /^\d{4}-\d{2}-\d{2}$/);
});

test('spotify: payload passes the sync-import empty-harvest gate once songs land', () => {
  const state = shaper.createState();
  feedAll(state);
  const p = shaper.buildPayload(state);
  const hasReleases = Array.isArray(p.releases) && p.releases.length > 0;
  assert.ok(hasReleases, 'releases present — not an empty harvest');
});
