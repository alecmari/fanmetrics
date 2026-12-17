'use strict';

// optimize-16 · U24 (2026-09-24) — the report cover's "What changed" figure
// read "−1,566,987 · Engagement moved the most this period" for Elias Thorne over
// 90 days. The briefing's `engagement` mover is the lifetime likes+comments of
// the posts PUBLISHED in a window, summed across every platform, minus the same
// for the window before — a post-cohort comparison totalled across platforms
// (law A27), not a movement. The movers below are the real 90-day and 30-day
// briefing output for Elias Thorne (cloned DB, 2026-09-24).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BRIEFING = path.join(ROOT, 'electron', 'v2', 'read-models', 'briefing-read-model.js');
const SURGE = path.join(ROOT, 'electron', 'v2', 'read-models', 'surge-read-model.js');

const MAX_90 = [
  { metricKey: 'engagement', current: 286331, prior: 1853238, delta: -1566907, deltaPct: -84.5, deltaPctReason: null, zScore: -0.6 },
  { metricKey: 'postViews', current: 6588325, prior: 15134371, delta: -8546046, deltaPct: -56.5, deltaPctReason: null, zScore: 0.31 },
  { metricKey: 'streamsTotal', current: 66795, prior: 72210, delta: -5415, deltaPct: null, deltaPctReason: 'thin', zScore: null },
  { metricKey: 'followers', current: 1391983, prior: 994417, delta: null, deltaPct: null, deltaPctReason: 'cohort-change', zScore: null },
];
const MAX_30 = [
  { metricKey: 'postViews', current: 6189764, prior: 254189, delta: 5935575, deltaPct: null, deltaPctReason: 'thin', zScore: 1.02 },
  { metricKey: 'engagement', current: 262521, prior: 17162, delta: 245359, deltaPct: null, deltaPctReason: 'thin', zScore: -0.28 },
  { metricKey: 'streamsTotal', current: 18401, prior: 19876, delta: -1475, deltaPct: -7.4, deltaPctReason: null, zScore: null },
  { metricKey: 'followers', current: 1391983, prior: 1367609, delta: null, deltaPct: null, deltaPctReason: 'cohort-change', zScore: null },
];

function withBriefing(movers, fn) {
  const saved = [BRIEFING, SURGE].map((k) => require.cache[k]);
  const stub = (file, exp) => { require.cache[file] = { id: file, filename: file, loaded: true, exports: exp }; };
  stub(BRIEFING, { loadBriefing: () => ({
    movers, signals: {}, honesty: { stalePlatforms: [] }, generatedAt: '2026-09-24T12:00:00.000Z',
  }) });
  stub(SURGE, { loadSurge: () => ({ items: [] }) });
  try {
    const { serializeWhatChanged } = require('../electron/v2/report/sections/period');
    return fn(serializeWhatChanged);
  } finally {
    [BRIEFING, SURGE].forEach((k, i) => { if (saved[i]) require.cache[k] = saved[i]; else delete require.cache[k]; });
  }
}

const ENTRY = { id: 'period.what-changed', arc: 'period', group: 'period', label: 'What changed', unit: 'full', reads: [] };
const ctx = (days) => ({ accountId: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', artistName: 'Elias Thorne', window: { days } });

test('U24 · Elias 90 days: no Engagement headline, no −1,566,907, no figure when nothing compares like for like', () => {
  withBriefing(MAX_90, (serialize) => {
    const s = serialize(ENTRY, ctx(90));
    assert.equal(s.status, 'ok');
    assert.ok(!/Engagement/.test(s.headline.sentence));
    assert.equal(s.headline.figure, null, 'thin streams and a cohort-censored follower total are not a figure');
    const list = s.blocks.find((b) => b.kind === 'mover-list');
    assert.deepEqual(list.data.map((m) => m.metricKey), ['streamsTotal', 'followers'],
      'post-cohort totals (engagement, post views) are not listed as movers');
    assert.ok(JSON.stringify(s).indexOf('-1566907') === -1);
    assert.ok(s.honesty.methods.some((m) => /per-post figures/.test(m)), 'the omission is stated');
  });
});

test('U24 · Elias 30 days: the figure is the like-for-like streams change, worded as fewer gained', () => {
  withBriefing(MAX_30, (serialize) => {
    const s = serialize(ENTRY, ctx(30));
    assert.equal(s.headline.figure, -1475);
    // 2026-09-25 optimize-16 w0i (r4 verifier): the summed-across-services
    // figure says it is an orientation total (was 'Streams moved the most: …').
    assert.equal(s.headline.sentence, 'Streams, all services added together, moved the most: fewer were gained than in the period before.');
    assert.match(s.headline.unit, /all services added together \(orientation only\)/);
  });
});

test('U24 · a like-for-like follower move still leads, with its own figure', () => {
  const movers = [
    { metricKey: 'engagement', current: 10, prior: 900, delta: -890, deltaPct: -98.9, deltaPctReason: null, zScore: -3 },
    { metricKey: 'followers', current: 1200, prior: 1000, delta: 200, deltaPct: 20, deltaPctReason: null, zScore: 2 },
  ];
  withBriefing(movers, (serialize) => {
    const s = serialize(ENTRY, ctx(30));
    assert.equal(s.headline.figure, 200);
    // 2026-09-25 optimize-16 w0i: the followers mover adds accounts together
    // and says so (was 'Followers moved the most this period.').
    assert.equal(s.headline.sentence, 'Followers, all accounts added together, moved the most this period.');
  });
});

test('U24 · the printed mover table says why a change is not like-for-like', async () => {
  const { renderBlock } = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'explore', 'report', 'blocks.js'));
  const html = renderBlock({ kind: 'mover-list', title: 'What moved', data: MAX_90.slice(2) });
  assert.match(html, /Earlier period only partly captured/);
  assert.match(html, /An account joined the total — not comparable/);
});
