'use strict';

// release-18 qf-numbers — one number for one thing.
//
//   (1) The release page's momentum headline and Today's card for the same
//       Spotify series name the SAME usual week (usual.js usualFor through the
//       chart kernel), and the headline's printed numbers reconcile with its
//       percent: an 8-day change is shown with its per-week figure, never a raw
//       8-day change set against a 7-day usual (QA: "up 61% … 1,324" implied a
//       usual of ~822 while Today said about +718).
//   (2) Audience › Trends rows name their account, and a recent window with no
//       net change never prints "down 100%" beside "no net change".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = (rel) => import(url(rel));

// "Paper Lanterns" Spotify cumulative streams, as the QA profile holds them
// (Today's card evidence window Jun 28 → Sep 20; the release page reads the
// same readings plus older ones).
const READINGS = [
  ['2026-03-23', 45618], ['2026-03-30', 47024], ['2026-04-06', 48327], ['2026-04-13', 49765],
  ['2026-04-20', 51215], ['2026-04-27', 52140], ['2026-05-04', 53027], ['2026-05-11', 54020],
  ['2026-05-18', 54801], ['2026-05-25', 55622], ['2026-06-01', 56352], ['2026-06-02', 56471],
  ['2026-06-16', 58293], ['2026-06-18', 58631], ['2026-06-20', 58884], ['2026-06-21', 58997],
  ['2026-06-28', 59818], ['2026-06-29', 60043], ['2026-07-04', 60898], ['2026-07-11', 61541],
  ['2026-07-14', 61791], ['2026-07-18', 62222], ['2026-07-26', 63029], ['2026-08-01', 63542],
  ['2026-08-04', 63811], ['2026-08-17', 65225], ['2026-08-23', 65857], ['2026-08-30', 66662],
  ['2026-09-06', 67392], ['2026-09-12', 67939], ['2026-09-20', 69263],
].map(([date, value]) => ({ date, value }));

function todayCard() {
  const pts = READINGS.filter((p) => p.date >= '2026-06-28')
    .map((p) => ({ date: p.date, at: p.date, value: p.value, step: 0, family: 'passive' }));
  return {
    kind: 'release', platform: 'spotify',
    evidence: { points: pts, window: { from: '2026-06-28', to: '2026-09-20' }, marks: { compare: { from: '2026-09-12', to: '2026-09-20' } } },
  };
}

test('one usual week: the release headline and Today\'s card derive the same baseline for the same series', async () => {
  const { releaseWeeklyModel, momentumHeadline } = await load('screens/music/release/page.js');
  const { cardWeeklyModel } = await load('screens/today/widgets/desk-changed.js');
  const { weeklyUsualWords } = await load('components/chart-kernel.js');

  const rel = releaseWeeklyModel(READINGS, { title: 'Paper Lanterns', today: '2026-10-26' });
  const card = cardWeeklyModel(todayCard());
  assert.ok(rel && card, 'both surfaces build a weekly model');
  assert.ok(rel.usual.ok && card.usual.ok);
  assert.equal(rel.usual.median, card.usual.median, 'same usual median');
  assert.equal(rel.usual.k, card.usual.k);
  assert.equal(rel.usual.from, card.usual.from);
  assert.equal(rel.usual.to, card.usual.to);
  assert.equal(Math.round(card.usual.median), 718);
  assert.match(weeklyUsualWords(card), /about \+718\b/);

  // Same newest interval on both surfaces.
  assert.equal(rel.current.change, card.current.change);
  assert.equal(rel.current.days, 8);

  const h = momentumHeadline(rel);
  // r18 QA: one comparison plus one value — the per-week figure the percent
  // uses, with the real 8-day span named (never "this week", never 3 numbers).
  assert.match(h.headline, /^Spotify streams are up 61% on a usual week: about 1,159 a week in the 8 days to Sep 20(, 2026)?$/);
  assert.doesNotMatch(h.headline, /1,324|718|this week/);
  // And the percent reconciles with the printed per-week figure and Today's usual.
  assert.equal(h.direction, 'up');
  const implied = 1159 / (1 + h.pct / 100);
  assert.ok(Math.abs(implied - 718) < 2, `the percent implies a usual of ${implied.toFixed(1)}, not 718`);
  assert.doesNotMatch(h.headline, /822/);
});

test('a plain 7-day week keeps the short value; the card names streams, not followers', async () => {
  const { momentumHeadline } = await load('screens/music/release/page.js');
  const { cardWeeklyModel } = await load('screens/today/widgets/desk-changed.js');
  const cur = { state: 'week', days: 7, perWeek: 1436, change: 1436, from: '2026-09-13', to: '2026-09-20' };
  const h = momentumHeadline({ ok: true, current: cur, bars: [cur], usual: { ok: true, median: 718.06 }, fmtOpts: {} });
  assert.match(h.headline, /^Spotify streams are up 100% on a usual week: 1,436 in the week to Sep 20(, 2026)?$/);
  const card = cardWeeklyModel(todayCard());
  assert.equal(card.series.noun, 'streams');
});

// ── Audience › Trends ──────────────────────────────────────────────────────

const gauge = (o) => ({
  ready: true, kind: 'gauge', metric: 'followers', basePlatform: 'youtube', platformKey: 'youtube',
  label: null, username: null, direction: 'up', pct: 10, recent: { value: 11 }, baseline: { value: 10, window: 365 }, ...o,
});

test('trendSentence: two accounts on one platform are told apart by handle (label as fallback)', async () => {
  const { trendSentence, accountName, shapeLongTrends } = await load('adapters/_shared/long-trends.js');
  assert.equal(accountName({ username: 'eliasthornemusic' }), '@eliasthornemusic');
  assert.equal(accountName({ username: '@eliasthornemusic' }), '@eliasthornemusic');
  assert.equal(accountName({ label: 'Elias Thorne III' }), 'Elias Thorne III');
  assert.equal(accountName({ label: 'Elias Thorne III', username: 'eliasthorne3' }), 'Elias Thorne III, @eliasthorne3');
  assert.equal(accountName({ label: 'eliasthorne3', username: 'eliasthorne3' }), '@eliasthorne3');
  assert.equal(accountName({}), null);

  const a = gauge({ id: 'followers:tiktok', basePlatform: 'tiktok', platformKey: 'tiktok', username: 'eliasthornemusic', latest: 9000 });
  const b = gauge({ id: 'followers:tiktok_2', basePlatform: 'tiktok', platformKey: 'tiktok_2', username: 'eliasthornelive', latest: 900 });
  assert.match(trendSentence(a), /^TikTok followers \(@eliasthornemusic\): /);
  const rows = shapeLongTrends({ metrics: [a, b] }).rows;
  const heads = rows.map((r) => r.sentence.split(':')[0]);
  assert.equal(new Set(heads).size, heads.length, 'no two rows read the same');
  // No account name at all: the old wording stays.
  assert.match(trendSentence(gauge({ basePlatform: 'instagram', platformKey: 'instagram' })), /^Instagram followers: /);
});

test('trendSentence: no net change against a real yearly pace is "flat … after about 32 a day", never "down 100%"', async () => {
  const { trendSentence, shapeLongTrends } = await load('adapters/_shared/long-trends.js');
  const m = gauge({ id: 'followers:youtube', username: 'eliasthornemusic', direction: 'down', pct: -100, recent: { value: 0 }, baseline: { value: 32, window: 365 } });
  const s = trendSentence(m);
  assert.equal(s, 'YouTube followers (@eliasthornemusic): flat over the last 90 days, after about 32 a day over the past year.');
  assert.doesNotMatch(s, /%/);
  assert.doesNotMatch(s, /no net change/);
  // Next to nothing (rounds to 0 in the shared unit) reads the same way.
  const tiny = gauge({ direction: 'down', pct: -99.9, recent: { value: 0.01 }, baseline: { value: 32, window: 365 } });
  assert.match(trendSentence(tiny), /: close to flat over the last 90 days, after about 32 a day over the past year\.$/);
  // A shorter baseline names its own window.
  const short = gauge({ direction: 'down', pct: -100, recent: { value: 0 }, baseline: { value: 4, window: 200 } });
  assert.match(trendSentence(short), /after about 4 a day over the last 200 days\.$/);
  // Posts with none recently.
  const posts = { ready: true, kind: 'flow', metric: 'posts', direction: 'down', pct: -100, recent: { value: 0 }, baseline: { value: 2 / 7, window: 365 } };
  assert.equal(trendSentence(posts), 'Posts: none over the last 90 days, after about 2 a week over the past year.');
  // The down arrow (a slowdown) and its one suggestion stay.
  const row = shapeLongTrends({ metrics: [{ ...m, id: 'followers:youtube' }] }).rows[0];
  assert.equal(row.arrow, '↓');
  assert.ok(row.suggestion);
  // The flat (small) dormant case keeps its existing wording.
  const dormant = gauge({ direction: 'flat', small: true, pct: -100, recent: { value: 0 }, baseline: { value: 8 / 365, window: 365 } });
  assert.match(trendSentence(dormant), /no net change over the last 90 days, close to the 365-day average of 8 a year\.$/);
});

test('renderLongTrends: the block is labelled with its fixed windows, whatever the page scope', async () => {
  const { renderLongTrends } = await load('screens/explore/audience/trends.js');
  const { shapeLongTrends } = await load('adapters/_shared/long-trends.js');
  const html = renderLongTrends(shapeLongTrends({ metrics: [gauge({ id: 'followers:youtube', username: 'eliasthornemusic' })] }));
  assert.match(html, /Trends · Last 90 days vs last year/);
  assert.match(html, /whatever range the page shows/);
  assert.match(html, /YouTube followers \(@eliasthornemusic\)/);
});
