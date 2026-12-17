'use strict';

// Large-catalog hardening for the capture shapers (80+ song artists, e.g.
// Delia Marsh's 81). Two invariants per platform:
//   1. ACCUMULATION: multiple same-window per-song responses (paged or
//      lazy-loaded as the user scrolls) UNION rather than the last response
//      replacing earlier pages. A refire of the same page refreshes in place
//      (no duplicates; newest value wins).
//   2. (Pandora) the release set is the UNION across windows — a track present
//      only in a non-base window (l7 hot song missing from the lifetime top-N)
//      is not silently dropped.

const test = require('node:test');
const assert = require('node:assert/strict');

const spotify = require('../electron/capture/shapers/spotify');
const apple = require('../electron/capture/shapers/apple');
const amazon = require('../electron/capture/shapers/amazon');
const pandora = require('../electron/capture/shapers/pandora');

// ── Spotify ───────────────────────────────────────────────────────────────────

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
const CAT = `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs`;

const SPOTIFY_STATS = {
  streams:   { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
};

test('spotify: same-window songs pages ACCUMULATE (paged catalog survives)', () => {
  const state = spotify.createState();
  spotify.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: SPOTIFY_STATS }, state);
  spotify.shape({ url: `${CAT}?time-filter=28day`, json: { songs: [
    { trackName: 'Song A', numStreams: '100', numListeners: '10', numSavers: '1' },
    { trackName: 'Song B', numStreams: '200', numListeners: '20', numSavers: '2' },
  ] } }, state);
  spotify.shape({ url: `${CAT}?time-filter=28day`, json: { songs: [
    { trackName: 'Song C', numStreams: '300', numListeners: '30', numSavers: '3' },
    { trackName: 'Song D', numStreams: '400', numListeners: '40', numSavers: '4' },
  ] } }, state);

  const p = spotify.buildPayload(state);
  assert.equal(p.releases.length, 4, 'both pages of the 28d songs list survive');
  const titles = p.releases.map((r) => r.title).sort();
  assert.deepEqual(titles, ['Song A', 'Song B', 'Song C', 'Song D']);
});

test('spotify: refired songs page refreshes per title (no duplicates, newest wins)', () => {
  const state = spotify.createState();
  spotify.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: SPOTIFY_STATS }, state);
  spotify.shape({ url: `${CAT}?time-filter=28day`, json: { songs: [
    { trackName: 'Song A', numStreams: '100', numListeners: '10', numSavers: '1' },
  ] } }, state);
  // The user revisits the tab; the same page refires with a fresher count.
  spotify.shape({ url: `${CAT}?time-filter=28day`, json: { songs: [
    { trackName: 'Song A', numStreams: '150', numListeners: '15', numSavers: '1' },
  ] } }, state);

  const p = spotify.buildPayload(state);
  assert.equal(p.releases.length, 1, 'refire does not duplicate');
  assert.equal(p.releases[0].signals.listeners28d, 15, 'newest page value wins');
});

// ── Apple Music ───────────────────────────────────────────────────────────────

const AM_BASE = 'https://artists.apple.com';
const AM_ID = 'r/123';
const amSongsUrl = (offset, period) =>
  `${AM_BASE}/api/measure/catalog/${encodeURIComponent(AM_ID)}/details/songs?offset=${offset}&limit=200&sortKey=plays&sortOrder=desc&period=${period}`;

test('apple: offset-paged details/songs responses ACCUMULATE by title', () => {
  const state = apple.createState();
  apple.shape({ url: amSongsUrl(0, 'l28'), json: { data: { results: [
    { name: 'Song A', plays: 100, listenersCount: 10 },
    { name: 'Song B', plays: 90, listenersCount: 9 },
  ] } } }, state);
  apple.shape({ url: amSongsUrl(200, 'l28'), json: { data: { results: [
    { name: 'Song C', plays: 80, listenersCount: 8 },
  ] } } }, state);

  const win = state.windows && state.windows.l28;
  assert.ok(win, 'l28 window exists');
  assert.equal(win.releases.length, 3, 'both offset pages survive');

  // Refire of page 1 with fresher plays: refresh, not duplicate.
  apple.shape({ url: amSongsUrl(0, 'l28'), json: { data: { results: [
    { name: 'Song A', plays: 120, listenersCount: 12 },
  ] } } }, state);
  assert.equal(win.releases.length, 3, 'refire does not duplicate');
  const a = win.releases.find((r) => r.title === 'Song A');
  assert.equal(a.signals.plays, 120, 'newest plays win per title');
});

// ── Amazon ────────────────────────────────────────────────────────────────────

const AMZ_URL = 'https://reporting.artists.amazon.com/V1/web/report/-';
const lifetimeBody = JSON.stringify({
  artistAsin: 'B000ARTIST',
  topTracksQueryV2: { startTime: '2015-01-01T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
});

test('amazon: same-window topTracks bags UNION by ASIN (newest wins per track)', () => {
  const state = amazon.createState();
  amazon.shape({ url: AMZ_URL, postData: lifetimeBody, json: { topTracksInfo: { trackInfoList: [
    { globalAsin: 'A1', title: 'Song A', streams: 100 },
    { globalAsin: 'A2', title: 'Song B', streams: 90 },
  ] } } }, state);
  amazon.shape({ url: AMZ_URL, postData: lifetimeBody, json: { topTracksInfo: { trackInfoList: [
    { globalAsin: 'A2', title: 'Song B', streams: 95 },
    { globalAsin: 'A3', title: 'Song C', streams: 80 },
  ] } } }, state);

  const list = state.topTracksByWindow.lifetime;
  assert.equal(list.length, 3, 'union across bags, not replacement');
  const b = list.find((t) => t.globalAsin === 'A2');
  assert.equal(b.streams, 95, 'newest bag wins per ASIN');
});

// ── Pandora ───────────────────────────────────────────────────────────────────

const AR = 'AR:57398084';
const PAND_BASE = `https://amp.pandora.com/rest/artist/${AR}/insights`;
const pandUrl = (endpoint, start, end) => `${PAND_BASE}/${endpoint}?startDate=${start}&endDate=${end}`;

const PAND_TS_LIFETIME = {
  metrics: [
    { metric: 'streams', total: 95000, previousTotal: null, percentChange: null, points: {} },
    { metric: 'listeners', total: 9100, previousTotal: null, percentChange: null, points: {} },
  ],
};

test('pandora: same-window top-tracks responses ACCUMULATE by trackId', () => {
  const state = pandora.createState();
  pandora.shape({ url: pandUrl('top-tracks', '2019-01-01', '2026-06-08'), json: [
    { title: 'Song A', streams: 1000, trackId: 'TR:1' },
    { title: 'Song B', streams: 900, trackId: 'TR:2' },
  ] }, state);
  pandora.shape({ url: pandUrl('top-tracks', '2019-01-01', '2026-06-08'), json: [
    { title: 'Song B', streams: 950, trackId: 'TR:2' },
    { title: 'Song C', streams: 800, trackId: 'TR:3' },
  ] }, state);
  pandora.shape({ url: pandUrl('time-series', '2019-01-01', '2026-06-08'), json: PAND_TS_LIFETIME }, state);

  const p = pandora.buildPayload(state);
  assert.equal(p.releases.length, 3, 'same-window pages union');
  const b = p.releases.find((r) => r.title === 'Song B');
  assert.equal(b.allTimeStreams, 950, 'newest value wins per trackId');
});

test('pandora: release set is the UNION across windows (non-base tracks kept)', () => {
  const state = pandora.createState();
  // Lifetime window: top-N list with A + B.
  pandora.shape({ url: pandUrl('top-tracks', '2019-01-01', '2026-06-08'), json: [
    { title: 'Song A', streams: 1000, trackId: 'TR:1' },
    { title: 'Song B', streams: 900, trackId: 'TR:2' },
  ] }, state);
  pandora.shape({ url: pandUrl('time-series', '2019-01-01', '2026-06-08'), json: PAND_TS_LIFETIME }, state);
  // 7-day window: a hot song MISSING from the lifetime top-N.
  pandora.shape({ url: pandUrl('top-tracks', '2026-06-01', '2026-06-08'), json: [
    { title: 'Song HOT', streams: 410, trackId: 'TR:9' },
  ] }, state);

  const p = pandora.buildPayload(state);
  const titles = p.releases.map((r) => r.title);
  assert.ok(titles.includes('Song HOT'), 'l7-only track is not dropped');
  const hot = p.releases.find((r) => r.title === 'Song HOT');
  assert.equal(hot.allTimeStreams, null, 'windowed count never poses as all-time');
  assert.equal(hot.last7dStreams, 410, '7d count lands in the 7d slot');
  // Base-window ordering preserved at the head of the list.
  assert.deepEqual(titles.slice(0, 2), ['Song A', 'Song B']);
});
