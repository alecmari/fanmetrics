'use strict';

// Capture Window (3.6) — Pandora AMP shaper tests.
// Fixture shapes mirror extension/collectors/pandora.js (time-series metrics
// array, top-tracks array, zip3 points — live-verified shapes).

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/pandora');

const AR = 'AR:57398084';
const BASE = `https://amp.pandora.com/rest/artist/${AR}/insights`;

const TS_28 = {
  metrics: [
    { metric: 'streams', total: 4200, previousTotal: 3800, percentChange: 10.5, points: { '2026-06-07': 140, '2026-06-06': 150 } },
    { metric: 'listeners', total: 800, previousTotal: 760, percentChange: 5.2, points: {} },
    { metric: 'thumbs', total: 33, previousTotal: 30, percentChange: 10, points: {} },
    { metric: 'stationadds', total: 12, previousTotal: 9, percentChange: 33.3, points: {} },
  ],
};

const TS_LIFETIME = {
  metrics: [
    { metric: 'streams', total: 95000, previousTotal: null, percentChange: null, points: {} },
    { metric: 'listeners', total: 9100, previousTotal: null, percentChange: null, points: {} },
    { metric: 'thumbs', total: 410, previousTotal: null, percentChange: null, points: {} },
    { metric: 'stationadds', total: 150, previousTotal: null, percentChange: null, points: {} },
  ],
};

const TOP_TRACKS_LIFETIME = [
  { title: 'Amber Signal', streams: 51000, trackId: 'TR:1', imageUrl: 'https://img/1.jpg' },
  { title: 'September', streams: 30000, trackId: 'TR:2', imageUrl: null },
];
const TOP_TRACKS_7 = [{ title: 'Amber Signal', streams: 410, trackId: 'TR:1' }];

const ZIP3 = { points: [{ zip3: 941, total: 1200, pandoraZip3Total: 90000 }, { zip3: 100, total: 800 }] };

function url(endpoint, start, end) {
  return `${BASE}/${endpoint}?startDate=${start}&endDate=${end}`;
}

test('pandora: URL classification + AR id extraction (incl. %3A encoding)', () => {
  assert.equal(shaper.matches(url('time-series', '2026-05-11', '2026-06-08')), 'time-series');
  assert.equal(shaper.matches(url('top-tracks', '2026-05-11', '2026-06-08')), 'top-tracks');
  assert.equal(shaper.matches(url('zip3', '2026-05-11', '2026-06-08')), 'zip3');
  assert.equal(shaper.matches('https://amp.pandora.com/rest/user/my-creators'), 'my-creators');
  assert.equal(shaper._arIdFromUrl(url('zip3', 'a', 'b')), AR);
  assert.equal(shaper._arIdFromUrl('https://amp.pandora.com/rest/artist/AR%3A555/insights/zip3?x=1'), 'AR:555');
});

test('pandora: window label derived from the date span (live grammar)', () => {
  // Rolling windows — the exact spans observed in the CAPTURE_DIAG log (2026-06-15).
  assert.equal(shaper._windowFromUrl(url('time-series', '2026-06-07', '2026-06-13')).label, 'l7');
  assert.equal(shaper._windowFromUrl(url('time-series', '2026-05-17', '2026-06-13')).label, 'l28');
  assert.equal(shaper._windowFromUrl(url('time-series', '2026-03-16', '2026-06-13')).label, 'l90');
  assert.equal(shaper._windowFromUrl(url('time-series', '2025-06-14', '2026-06-13')).label, 'l365');
  // Calendar-anchored windows MUST get distinct labels — they previously collided
  // with the same-length rolling window and silently overwrote it.
  assert.equal(shaper._windowFromUrl(url('time-series', '2026-04-01', '2026-06-30')).label, 'quarter'); // was wrongly l90
  assert.equal(shaper._windowFromUrl(url('time-series', '2026-01-01', '2026-12-31')).label, 'ytd');     // was wrongly l365
  // A genuinely wide span is lifetime.
  assert.equal(shaper._windowFromUrl(url('time-series', '2019-01-01', '2026-06-08')).label, 'lifetime');
});

test('pandora: required roles satisfied by a single insights page load', () => {
  const state = shaper.createState();
  const roles = [];
  for (const evt of [
    { url: url('time-series', '2026-05-11', '2026-06-08'), json: TS_28 },
    { url: url('top-tracks', '2026-05-11', '2026-06-08'), json: TOP_TRACKS_LIFETIME },
    { url: url('zip3', '2026-05-11', '2026-06-08'), json: ZIP3 },
  ]) {
    const r = shaper.shape(evt, state);
    if (r) roles.push(...r.roles);
  }
  assert.deepEqual(roles.sort(), ['time-series', 'top-tracks', 'zip3']);
  assert.equal(state.arId, AR);
});

test('pandora: multi-window merge mirrors the extension _mergeWindows', () => {
  const state = shaper.createState();
  // lifetime + l28 + l7 windows arrive as the user toggles the range selector.
  shaper.shape({ url: url('time-series', '2019-01-01', '2026-06-08'), json: TS_LIFETIME }, state);
  shaper.shape({ url: url('top-tracks', '2019-01-01', '2026-06-08'), json: TOP_TRACKS_LIFETIME }, state);
  shaper.shape({ url: url('zip3', '2019-01-01', '2026-06-08'), json: ZIP3 }, state);
  shaper.shape({ url: url('time-series', '2026-05-11', '2026-06-08'), json: TS_28 }, state);
  shaper.shape({ url: url('top-tracks', '2026-06-01', '2026-06-08'), json: TOP_TRACKS_7 }, state);
  shaper.shape({ url: 'https://amp.pandora.com/rest/user/my-creators', json: { creators: [{ pandoraId: AR, name: 'Elias Thorne III' }] } }, state);

  const p = shaper.buildPayload(state);
  assert.equal(p.platform, 'pandora');
  assert.equal(p.artistRef.id, AR);
  assert.equal(p.artistRef.name, 'Elias Thorne III');

  // account: lifetime streams; monthlyListeners from l28.
  assert.equal(p.account.streams, 95000);
  assert.equal(p.account.monthlyListeners, 800);
  assert.ok(Math.abs(p.account.streamsPerListener - (95000 / 9100)) < 1e-9);

  // releases: lifetime base window; last7d filled from the l7 window.
  assert.equal(p.releases[0].title, 'Amber Signal');
  assert.equal(p.releases[0].allTimeStreams, 51000);
  assert.equal(p.releases[0].last7dStreams, 410);
  assert.equal(p.releases[0].signals.byWindow.lifetime, 51000);

  // geo: ZIP3 regions land as countries-scope rows (US-only platform reality).
  assert.equal(p.geo.countries[0].code, '941');
  assert.equal(p.geo.countries[0].name, 'ZIP3-941');
  assert.equal(p.geo.countries[0].listeners, 1200);

  // per-window signal aggregates preserved.
  assert.equal(p.signals.byWindow.l28.streams, 4200);
  assert.equal(p.signals.byWindow.lifetime.streams, 95000);
  assert.equal(p.signals.thumbs, 410);
  assert.equal(p.signals.stationAdds, 150);

  // period spans the widest (lifetime) window.
  assert.equal(p.period.label, 'lifetime');
  assert.equal(p.period.start, '2019-01-01');
});

test('pandora: empty state still builds a structurally-complete payload', () => {
  const p = shaper.buildPayload(shaper.createState());
  assert.equal(p.platform, 'pandora');
  assert.deepEqual(p.releases, []);
  assert.deepEqual(p.geo, { countries: [], cities: [] });
});
