'use strict';

// 1.9 Plan F, Task 9 (Z1): the platforms' own window figures
// (account_window_stats), passed on as the platform reported them.

const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./helpers/r19-f-world');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');
const { loadAccountWindowStats } = require('../electron/v2/read-models/account-window-stats-read-model');

const w = world();
test.after(() => w.close());
w.account('acc-mel', 'Elias Thorne');
const stat = (row) => w.ins('account_window_stats', { account_id: 'acc-mel', source_origin: 'passive', ...row });
stat({ platform_key: 'spotify', captured_at: '2026-11-02', period: 'last_28_days', metric: 'listeners',
  from_date: '2026-10-05', to_date: '2026-11-01', value_num: 7980, previous_num: 7500, change_pct: 6.4 });
stat({ platform_key: 'spotify', captured_at: '2026-11-09', period: 'last_28_days', metric: 'listeners',
  from_date: '2026-10-12', to_date: '2026-11-08', value_num: 8410, previous_num: 7980, change_pct: 5.4, series_json: '[]' });
stat({ platform_key: 'apple', captured_at: '2026-11-09', period: 'l28', metric: 'radio_spins',
  from_date: '2026-10-12', to_date: '2026-11-08', value_num: 37 });
const days = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08'];
stat({ platform_key: 'pandora', captured_at: '2026-11-09', period: 'l7', metric: 'streams', value_num: 2100,
  series_json: JSON.stringify(days.map((date, i) => ({ date, value: i === 3 ? null : 300 + i }))) });
// Another artist's figure never shows.
w.account('acc-delia', 'Delia Marsh');
w.ins('account_window_stats', { account_id: 'acc-delia', platform_key: 'spotify', captured_at: '2026-11-09',
  period: 'last_28_days', metric: 'listeners', value_num: 99 });

const res = () => loadAccountWindowStats(w.db, { accountId: 'acc-mel' });
function figIn(r, platformKey, period, metric) {
  const p = r.platforms.find((x) => x.platformKey === platformKey);
  assert.ok(p, platformKey);
  const per = p.periods.filter((x) => period == null || x.period === period);
  const f = per.flatMap((x) => x.figures).find((x) => x.metric === metric);
  assert.ok(f, `${platformKey} ${period} ${metric}`);
  return f;
}
const fig = (platformKey, period, metric) => figIn(res(), platformKey, period, metric);
const allFigures = () => res().platforms.flatMap((p) => p.periods.flatMap((x) => x.figures));

test('the newest figure per window, as the platform reported it', () => {
  const sp = fig('spotify', 'last_28_days', 'listeners');
  assert.deepEqual([sp.value, sp.previous, sp.changePct, sp.capturedAt], [8410, 7980, 5.4, '2026-11-09']);
  assert.deepEqual([sp.from, sp.to], ['2026-10-12', '2026-11-08']);
  assert.equal(res().platforms.find((p) => p.platformKey === 'spotify').periods[0].figures.length, 1);
});

test('no stored change is never made up', () => {
  assert.deepEqual([fig('apple', null, 'radio_spins').previous, fig('apple', null, 'radio_spins').changePct], [null, null]);
  assert.equal(fig('apple', null, 'radio_spins').changeReason, 'not-given');
});

test('no daily line is said, not drawn empty', () => {
  const sp = fig('spotify', 'last_28_days', 'listeners');
  assert.deepEqual([sp.series, sp.seriesReason], [null, 'not-given']);
  assert.equal(sp.seriesReasonText, 'This platform gave the figure without a daily line');
  const pd = fig('pandora', null, 'streams');
  assert.equal(pd.series.length, 7);
  assert.equal(pd.seriesReason, null);
  assert.deepEqual(pd.series[0], { day: '2026-11-02', value: 300 });
  assert.deepEqual(pd.series[3], { day: '2026-11-05', value: null }, 'a gap stays a gap');
});

test('history gives every capture, oldest first', () => {
  const h = loadAccountWindowStats(w.db, { accountId: 'acc-mel', history: true });
  assert.deepEqual(figIn(h, 'spotify', 'last_28_days', 'listeners').history.map((x) => x.capturedAt), ['2026-11-02', '2026-11-09']);
  assert.equal(fig('spotify', 'last_28_days', 'listeners').history, undefined, 'no history unless asked');
});

test('labels are plain and every figure has its source', () => {
  assert.equal(fig('apple', null, 'radio_spins').label, 'Radio spins');
  for (const f of allFigures()) assert.equal(Object.keys(f.sourceFacts).length, 7);
  const sp = fig('spotify', 'last_28_days', 'listeners');
  assert.equal(sp.label, 'Listeners');
  assert.equal(sp.sourceFacts.basis, 'last 28 days');
  assert.equal(sp.sourceFacts.dataThrough, '2026-11-08');
  const r = res();
  assert.equal(r.platforms.find((p) => p.platformKey === 'spotify').periods[0].periodLabel, 'Last 28 days');
  assert.equal(r.platforms.find((p) => p.platformKey === 'apple').periods[0].periodLabel, 'Last 28 days');
  assert.equal(r.platforms.find((p) => p.platformKey === 'apple').label, 'Apple Music');
  const texts = [];
  for (const p of r.platforms) {
    texts.push(p.label);
    for (const per of p.periods) { texts.push(per.periodLabel); for (const f of per.figures) texts.push(f.label, f.seriesReasonText, f.changeNote); }
  }
  for (const t of texts.filter((x) => x != null)) { assert.equal(causalVerbIn(t), null, t); assert.doesNotMatch(t, /degraded/i); }
});

test('an unknown metric reads as its name; one platform; no rows', () => {
  stat({ platform_key: 'spotify', captured_at: '2026-11-09', period: 'last_7_days', metric: 'new_fan_count', value_num: 4 });
  assert.equal(fig('spotify', 'last_7_days', 'new_fan_count').label, 'New fan count');
  const only = loadAccountWindowStats(w.db, { accountId: 'acc-mel', platformKey: 'pandora' });
  assert.deepEqual(only.platforms.map((p) => p.platformKey), ['pandora']);
  assert.deepEqual(loadAccountWindowStats(w.db, { accountId: 'acc-nobody' }), { available: false, platforms: [] });
});

test('a rounded service: no change passed on, the series is labelled rounded', () => {
  stat({ platform_key: 'youtubemusic', captured_at: '2026-11-09', period: 'last_28_days', metric: 'listeners',
    value_num: 1200, previous_num: 1100, change_pct: 9.1, series_json: JSON.stringify([{ date: '2026-11-08', value: 1200 }]) });
  const f = fig('youtubemusic', 'last_28_days', 'listeners');
  assert.deepEqual([f.previous, f.changePct, f.changeReason], [null, null, 'rounded-counts']);
  assert.equal(f.value, 1200);
  assert.equal(f.series.length, 1);
  assert.equal(f.sourceFacts.precision, 'rounded');
});
