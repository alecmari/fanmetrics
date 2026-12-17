'use strict';

// Spotify for Artists changed its audience /stats toggles (seen live 2026-09-28):
// 7 days and 12 months now send `?time_filter.type=LAST_7_DAYS|LAST_12_MONTHS`
// with no dates, while 28 days still sends from_date/to_date. The run was
// flagged `unknown-window` and the 7d/12mo readings were never stored.

const test = require('node:test');
const assert = require('node:assert');
const shaper = require('../electron/capture/shapers/spotify.js');

const AEV = 'https://generic.wg.spotify.com/audience-engagement-view/v1/artist/fwMxtu3wgFO9TLNHrKIQlc';

function statsBody(days) {
  const series = days.map((x, i) => ({ x, y: String(100 + i) }));
  return {
    streams: { current_period_timeseries: series, current_period_agg: '5549', previous_period_agg: '5929' },
    listeners: { current_period_timeseries: series, current_period_agg: '3587', previous_period_agg: '3882' },
  };
}

test('spotify stats: named windows map to 7d / 28d / 12mo', () => {
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?time_filter.type=LAST_7_DAYS`), '7d');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?time_filter.type=LAST_28_DAYS`), '28d');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?time_filter.type=LAST_12_MONTHS`), '12mo');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?time_filter.type=SINCE_2015`), 'unknown');
  assert.equal(shaper._windowFromStatsUrl(`${AEV}/stats?from_date=2026-08-30&to_date=2026-09-26`), '28d');
});

test('spotify stats: a named-window response satisfies its role, is not degraded, and dates come from the body', () => {
  const state = shaper.createState();
  const r7 = shaper.shape({ url: `${AEV}/stats?time_filter.type=LAST_7_DAYS`,
    json: statsBody(['2026-09-20', '2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25', '2026-09-26']) }, state);
  assert.deepStrictEqual(r7, { roles: ['stats:7d'] });
  const r12 = shaper.shape({ url: `${AEV}/stats?time_filter.type=LAST_12_MONTHS`,
    json: statsBody(['2025-09-27', '2026-03-01', '2026-09-26']) }, state);
  assert.deepStrictEqual(r12, { roles: ['stats:12mo'] });
  assert.equal(state.statsByWindow['7d'].fromDate, '2026-09-20');
  assert.equal(state.statsByWindow['7d'].toDate, '2026-09-26');
  assert.equal(state.statsByWindow['12mo'].fromDate, '2025-09-27');
  assert.deepStrictEqual(state._unknownWindows, []);
  const windows = shaper.buildPayload(state).signals.windows;
  const got = windows.map((w) => w.window).sort();
  assert.ok(got.includes('7d') && got.includes('12mo'), `payload windows: ${got}`);
});
