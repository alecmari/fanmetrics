'use strict';

// tests/opt-w0i-r4-report-sources.test.js — optimize-16 Wave 0 integration
// (w0i, 2026-09-25), unit r4-report.
//
// The r4 verifier's open issues:
//   1. A cover figure borrowed a date its data does not reach: what-changed
//      put ONE source ("Streams", through the summed series' newest point) on
//      its headline, so the newest service's date stood for all of them.
//      Delia 30 days / Monthly printed "−15,859 · streams, change vs the
//      period before" with no note while Spotify ended Sep 20 and Apple Music
//      Sep 19 (only YouTube Music ran to Sep 24). Now: one source per service.
//   2. That figure adds services together and did not say so. It is labelled
//      an orientation total (unit, sentence and honesty.orientationTotals).
//   3. pitching.results-spend honesty.asOf was always null; it is now the
//      newest decided pitch's own resolution day.
//   4. pitching.lifecycle found its anchor with a string max over event
//      dates, so a display-text date ("Sep 25, 20…") beat every ISO date and
//      Elias's all-captures lifecycle read no events. Dates are parsed now.
// Clone check (scratchpad/w0i/compose.cjs, a copy of the read-only clone):
//   kit-30 → "−15859 · streams, all services added together (orientation
//   only), change vs the period before · Data through: Apple Music
//   2026-09-19, Spotify 2026-09-20"; max-0 lifecycle ok (129 acceptances
//   recorded) and results-spend asOf 2026-07-10.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RM = (rel) => path.join(ROOT, 'electron', 'v2', 'read-models', rel);

function withStubs(stubs, sectionRel, fn) {
  const SEC = require.resolve(`../electron/v2/report/sections/${sectionRel}`);
  const saved = new Map();
  for (const [rel, exportsObj] of Object.entries(stubs)) {
    const MOD = RM(rel);
    saved.set(MOD, require.cache[MOD]);
    require.cache[MOD] = { id: MOD, filename: MOD, loaded: true, exports: exportsObj };
  }
  delete require.cache[SEC];
  try {
    return fn(require(SEC));
  } finally {
    for (const [MOD, prev] of saved) { if (prev) require.cache[MOD] = prev; else delete require.cache[MOD]; }
    delete require.cache[SEC];
  }
}

const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';
const PERIOD_ENTRY = { id: 'period.what-changed', arc: 'period', group: 'period', label: 'What changed', unit: 'full', reads: [] };

function deliaBriefing() {
  return {
    generatedAt: '2026-09-25T00:00:00.000Z',
    dataThrough: '2026-09-24',
    windowDays: 30,
    windowStart: '2026-08-26',
    asOfDate: '2026-09-24',
    movers: [{
      metricKey: 'streamsTotal', platform: null, current: 29975, prior: 45834, delta: -15859, deltaPct: -34.6,
      deltaPctReason: null,
      // The summed series runs to Sep 24 — on YouTube Music alone.
      series: [{ date: '2026-09-20', value: 900 }, { date: '2026-09-24', value: 120 }],
      serviceThrough: [
        { platform: 'applemusic', through: '2026-09-19' },
        { platform: 'spotify', through: '2026-09-20' },
        { platform: 'youtubemusic', through: '2026-09-24' },
      ],
    }],
    signals: {},
    honesty: {},
  };
}

test('what-changed: one source per service (never the summed series\' newest date for all), labelled an orientation total', () => {
  withStubs({
    'briefing-read-model.js': { loadBriefing: () => deliaBriefing() },
    'surge-read-model.js': { loadSurge: () => ({ items: [] }) },
  }, 'period', ({ serializeWhatChanged }) => {
    const s = serializeWhatChanged(PERIOD_ENTRY, { accountId: KIT, window: { days: 30 }, captureClock: '2026-09-24', params: {} });
    const h = s.headline;
    assert.equal(h.figure, -15859);
    assert.deepEqual(h.sources.map((x) => x.through), ['2026-09-19', '2026-09-20', '2026-09-24']);
    assert.ok(h.sources.every((x) => x.label !== 'Streams'), '"Streams" is not a service');
    assert.match(h.unit, /all services added together \(orientation only\)/);
    assert.match(h.sentence, /^Streams, all services added together, moved the most: fewer were gained/);
    assert.ok(s.honesty.orientationTotals.some((o) => o.label === 'Streams across services'));
  });
});

test('what-changed without a per-service breakdown names the total, never a fake service', () => {
  const b = deliaBriefing();
  delete b.movers[0].serviceThrough;
  withStubs({
    'briefing-read-model.js': { loadBriefing: () => b },
    'surge-read-model.js': { loadSurge: () => ({ items: [] }) },
  }, 'period', ({ serializeWhatChanged }) => {
    const s = serializeWhatChanged(PERIOD_ENTRY, { accountId: KIT, window: { days: 30 }, captureClock: '2026-09-24', params: {} });
    assert.deepEqual(s.headline.sources, [{ label: 'All services', through: '2026-09-24' }]);
  });
});

// compose.js _sourceNote turns these per-service sources into the cover's
// "Data through: …" line (covered by opt-w0r-r4-report-honest-figures.test.js).

test('briefing _serviceThrough: each service\'s own newest real point at or before the window end', () => {
  const { _serviceThrough } = require('../electron/v2/read-models/briefing-read-model');
  const hub = { metrics: { streamsPerPlatform: { empty: false, perPlatform: [
    { basePlatform: 'spotify', points: [{ date: '2026-09-18', value: 10 }, { date: '2026-09-20', value: 12 }] },
    { basePlatform: 'applemusic', points: [{ date: '2026-09-19', value: 3 }, { date: '2026-09-23', value: null }] },
    { basePlatform: 'youtubemusic', points: [{ date: '2026-09-24', value: 5 }, { date: '2026-09-26', value: 5 }] },
    { basePlatform: 'pandora', points: [] },
  ] } } };
  // Plan A fix wave A6 (D14): YouTube Music rounds its counts, so it is left
  // out of the combined streams flow and is not one of its contributing
  // services; its own series still runs (checked under its own metric key).
  assert.deepEqual(_serviceThrough(hub, 'streamsTotal', '2026-09-24'), [
    { platform: 'applemusic', through: '2026-09-19' }, // the null point is absence, not a capture
    { platform: 'spotify', through: '2026-09-20' },
  ]);
  const own = { metrics: { streamsPerPlatform: hub.metrics.streamsPerPlatform } };
  assert.deepEqual(_serviceThrough(own, 'streamsPerPlatform', '2026-09-24').find((x) => x.platform === 'youtubemusic'),
    { platform: 'youtubemusic', through: '2026-09-24' }, 'nothing past the window end');
  assert.deepEqual(_serviceThrough({ metrics: {} }, 'streamsTotal', '2026-09-24'), []);
});

const RESULTS_ENTRY = { id: 'pitching.results-spend', arc: 'pitching', group: 'pitching', label: 'Results & spend', unit: 'full', reads: [] };
const LIFE_ENTRY = { id: 'pitching.lifecycle', arc: 'pitching', group: 'pitching', label: 'Funnel over time', unit: 'full', reads: [] };

test('results & spend: asOf is the newest DECIDED pitch\'s own day (display text parsed; pending ignored)', () => {
  withStubs({
    'pitch-roi-read-model.js': { loadPitchRoi: () => ({ funnel: { submitted: 4, accepted: 1, rejected: 2, pending: 1, acceptRatePct: 33.3 }, costs: {}, curators: [], aging: [], bySong: [] }) },
    'playlisting-read-model.js': { loadPlaylisting: () => ({ submissions: [
      { status: 'accepted', dateResolved: 'Oct 03, 2025' },
      { status: 'rejected', dateResolved: '2026-07-10T12:00:00.000Z' },
      { status: 'rejected', dateResolved: '4 months ago' },
      { status: 'pending', dateResolved: null, datePitched: '2026-09-01' },
    ] }) },
  }, 'pitching', ({ serializeResultsSpend }) => {
    const s = serializeResultsSpend(RESULTS_ENTRY, { accountId: KIT, window: {}, params: {} });
    assert.equal(s.honesty.asOf, '2026-07-10');
    assert.equal(s.headline.sentence, '1 of 3 decided pitches were accepted. 1 is still waiting.');
  });
});

test('lifecycle: a display-text event date never wins the anchor; the lane is read and dated by its real newest day', () => {
  const calls = [];
  withStubs({
    'timeline-read-model.js': { loadTimeline: (id, range) => {
      calls.push(range);
      return { lanes: { pitching: [
        { date: '2025-09-25T00:00:00.000Z', kind: 'submitted', platform: 'groover' },
        { date: 'Sep 25, 2025', kind: 'accepted', platform: 'submithub' },
        { date: '2026-07-10', kind: 'accepted', platform: 'dailyplaylists' },
        { date: '2026-07-08', kind: 'submitted', platform: 'dailyplaylists' },
      ] } };
    } },
  }, 'pitching', ({ serializeLifecycle }) => {
    const s = serializeLifecycle(LIFE_ENTRY, { accountId: KIT, window: {}, params: {} });
    assert.equal(calls.length, 2, 'discovery, then the bounded read');
    assert.equal(calls[1].endIso, '2026-07-10T23:59:59.999Z', 'anchored on the real newest day, not "Sep 25, 20"');
    assert.equal(s.status, 'ok');
    assert.equal(s.honesty.asOf, '2026-07-10');
    assert.equal(s.headline.figure, 2, 'both acceptances are bucketed, the display-text one by its parsed day');
    assert.equal(s.headline.unit, 'acceptances recorded');
  });
});
