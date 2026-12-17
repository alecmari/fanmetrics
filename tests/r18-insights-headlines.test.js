'use strict';

// release-18 insights — the renderer half (pure helpers).
//
//   · finding-first headlines (adapters/_shared/finding-headline.js): real
//     numbers, the period named, whole % at 10+ and one decimal under 10, no
//     adjectives, the plain title when there is not enough data;
//   · "Updated 5 min ago" (adapters/_shared/freshness-foot.js) on the format
//     kernel's one age ladder, and the skeleton/stale/fresh rule;
//   · the long-trend sentences (adapters/_shared/long-trends.js): calm arrows,
//     a suggestion only on a down arrow, hidden until ready;
//   · the typical-range capsule geometry and tooltip
//     (adapters/_shared/typical-range.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = (rel) => import(url(rel));

function assertCalm(text, banned) {
  const low = String(text).toLowerCase();
  for (const w of banned) {
    assert.ok(!new RegExp(`\\b${w}\\b`).test(low), `"${text}" carries the banned word "${w}"`);
  }
}

// ── finding-headline ───────────────────────────────────────────────────────

test('pctText: whole numbers at 10% and above, one decimal under 10%', async () => {
  const { pctText } = await load('adapters/_shared/finding-headline.js');
  assert.equal(pctText(12.4), '12%');
  assert.equal(pctText(-12.6), '13%');
  assert.equal(pctText(9.96), '10%');
  assert.equal(pctText(9.94), '9.9%');
  assert.equal(pctText(4.24), '4.2%');
  assert.equal(pctText(4), '4.0%');
  assert.equal(pctText(0.04), '0%');
  assert.equal(pctText(1234.4), '1,234%');
  assert.equal(pctText(null), null);
  assert.equal(pctText(NaN), null);
});

test('changePct: no honest base → null', async () => {
  const { changePct } = await load('adapters/_shared/finding-headline.js');
  assert.equal(changePct(110, 100), 10);
  assert.equal(changePct(110, 0), null);
  assert.equal(changePct(110, -5), null);
  assert.equal(changePct(null, 100), null);
  assert.equal(changePct(100, undefined), null);
});

test('findingHeadline: states the finding, names the period, moves the title to the kicker', async () => {
  const { findingHeadline, BANNED_HEADLINE_WORDS } = await load('adapters/_shared/finding-headline.js');
  const up = findingHeadline({
    title: 'Trends', subject: 'Followers', current: 53900, previous: 48125,
    period: 'over the last 30 days', value: '53,900',
  });
  assert.equal(up.headline, 'Followers are up 12% over the last 30 days: 53,900');
  assert.equal(up.kicker, 'Trends');
  assert.equal(up.direction, 'up');
  assert.equal(up.pct, 12);

  const down = findingHeadline({
    title: 'Momentum', subject: 'Spotify streams', current: 958, previous: 1000,
    period: 'on the usual week', value: '958 in the week to Oct 19',
  });
  assert.equal(down.headline, 'Spotify streams are down 4.2% on the usual week: 958 in the week to Oct 19');
  assert.equal(down.direction, 'down');

  const flat = findingHeadline({ title: 'T', subject: 'Followers', current: 100000, previous: 99999, period: 'since Jul 1' });
  assert.equal(flat.headline, 'Followers are unchanged since Jul 1');
  assert.equal(flat.direction, 'flat');

  const singular = findingHeadline({ title: 'T', subject: 'Reach', plural: false, current: 112, previous: 100, period: 'this month' });
  assert.equal(singular.headline, 'Reach is up 12% this month');

  for (const h of [up, down, flat, singular]) assertCalm(h.headline, BANNED_HEADLINE_WORDS);
});

test('findingHeadline: not enough data → the plain title and no kicker', async () => {
  const { findingHeadline } = await load('adapters/_shared/finding-headline.js');
  const cases = [
    { title: 'Trends', subject: 'Followers', current: 10, previous: 0, period: 'over the last 30 days' },
    { title: 'Trends', subject: 'Followers', current: 10, previous: null, period: 'over the last 30 days' },
    { title: 'Trends', subject: 'Followers', current: 10, previous: 9, period: '' },
    { title: 'Trends', subject: '', current: 10, previous: 9, period: 'x' },
    {},
  ];
  for (const c of cases) {
    const h = findingHeadline(c);
    assert.equal(h.headline, c.title || '');
    assert.equal(h.kicker, null);
    assert.equal(h.direction, null);
  }
});

test('signedPctText uses the true minus sign', async () => {
  const { signedPctText } = await load('adapters/_shared/finding-headline.js');
  assert.equal(signedPctText(12.2), '+12%');
  assert.equal(signedPctText(-4.21), '−4.2%');
  assert.equal(signedPctText(0.01), '0%');
  assert.equal(signedPctText(null), null);
});

// ── freshness-foot ─────────────────────────────────────────────────────────

test('updatedAgo: minutes for an instant, days for a capture day, a date past 60 days, blank when absent', async () => {
  const { updatedAgo } = await load('adapters/_shared/freshness-foot.js');
  const now = Date.parse('2026-10-26T17:00:00Z'); // noon Central
  assert.equal(updatedAgo('2026-10-26T16:55:00Z', { now }), 'Updated 5 minutes ago');
  assert.equal(updatedAgo('2026-10-26T16:59:30Z', { now }), 'Updated just now');
  assert.equal(updatedAgo('2026-10-26T14:00:00Z', { now }), 'Updated 3 hours ago');
  assert.equal(updatedAgo('2026-10-26', { now }), 'Updated today');
  assert.equal(updatedAgo('2026-10-25', { now }), 'Updated yesterday');
  assert.equal(updatedAgo('2026-10-21', { now }), 'Updated 5 days ago');
  assert.match(updatedAgo('2026-06-01', { now }), /^Updated Jun 1/);
  assert.equal(updatedAgo(null, { now }), '');
  assert.equal(updatedAgo('', { now }), '');
  assert.equal(updatedAgo('not a date', { now }), '');
});

test('cardFreshState: a skeleton only when nothing has ever loaded', async () => {
  const { cardFreshState, STALE_LABEL } = await load('adapters/_shared/freshness-foot.js');
  assert.equal(cardFreshState({ hasValue: false, refreshing: true }), 'skeleton');
  assert.equal(cardFreshState({ hasValue: false, refreshing: false }), 'skeleton');
  assert.equal(cardFreshState({ hasValue: true, refreshing: true }), 'stale');
  assert.equal(cardFreshState({ hasValue: true, refreshing: false }), 'fresh');
  assert.equal(cardFreshState(), 'skeleton');
  assert.match(STALE_LABEL, /last numbers/);
});

// ── long trends ────────────────────────────────────────────────────────────

const metric = (over) => Object.assign({
  id: 'followers:instagram', metric: 'followers', platformKey: 'instagram', basePlatform: 'instagram',
  label: null, latest: 50000, ready: true, kind: 'gauge', direction: 'up', pct: 12,
  recent: { value: 14, days: 90 }, baseline: { value: 12.5, days: 365 },
}, over);

test('trendSentence: real numbers, both windows named, calm words', async () => {
  const { trendSentence } = await load('adapters/_shared/long-trends.js');
  const { BANNED_HEADLINE_WORDS } = await load('adapters/_shared/finding-headline.js');
  const up = trendSentence(metric());
  assert.equal(up, 'Instagram followers: 14 a day over the last 90 days, up 12% on the 365-day average of 13 a day.');
  const flat = trendSentence(metric({ direction: 'flat', pct: 2 }));
  assert.match(flat, /in line with the 365-day average/);
  const nullPct = trendSentence(metric({ direction: 'up', pct: null, baseline: { value: 0, days: 365 } }));
  assert.match(nullPct, /compared with the 365-day average/);
  const posts = trendSentence(metric({ id: 'posts:all', metric: 'posts', kind: 'flow', direction: 'down', pct: -20, recent: { value: 0.5 }, baseline: { value: 0.625, days: 365 } }));
  assert.equal(posts, 'Posts: 3.5 a week over the last 90 days, down 20% on the 365-day average of 4.4 a week.');
  const level = trendSentence(metric({ metric: 'monthly_listeners', platformKey: 'spotify', basePlatform: 'spotify', kind: 'level', pct: 4.2, direction: 'flat', recent: { value: 12040 }, baseline: { value: 11560, days: 365 } }));
  assert.equal(level, 'Spotify monthly listeners: 12,040 on average over the last 90 days, in line with the 365-day average of 11,560.');
  for (const s of [up, flat, nullPct, posts, level]) assertCalm(s, BANNED_HEADLINE_WORDS);
  assert.equal(trendSentence(metric({ ready: false })), null);
  assert.equal(trendSentence(null), null);
});

test('trendSuggestion: exactly one suggestion, and only on a down arrow', async () => {
  const { trendSuggestion } = await load('adapters/_shared/long-trends.js');
  assert.equal(trendSuggestion(metric({ direction: 'up' })), null);
  assert.equal(trendSuggestion(metric({ direction: 'flat' })), null);
  const s = trendSuggestion(metric({ direction: 'down', pct: -15 }));
  assert.equal(typeof s, 'string');
  assert.match(s, /^One thing to try: /);
  assert.match(trendSuggestion(metric({ metric: 'posts', direction: 'down' })), /schedule/);
  assert.match(trendSuggestion(metric({ metric: 'monthly_listeners', platformKey: 'spotify', basePlatform: 'spotify', direction: 'down' })), /Spotify/);
});

test('shapeLongTrends: hidden until ready, posts first, then largest accounts, limit honoured', async () => {
  const { shapeLongTrends, TREND_ARROWS } = await load('adapters/_shared/long-trends.js');
  assert.deepEqual(shapeLongTrends(null).rows, []);
  assert.equal(shapeLongTrends(null).ready, false);
  assert.equal(shapeLongTrends({ metrics: 'nope' }).ready, false);

  const notReady = shapeLongTrends({ anchor: '2026-10-25', metrics: [metric({ ready: false, reason: 'short-history' })] });
  assert.equal(notReady.ready, false, 'under 180 days of history draws nothing');
  assert.equal(notReady.hiddenCount, 1);

  const raw = {
    anchor: '2026-10-25',
    metrics: [
      metric({ id: 'a', latest: 100 }),
      metric({ id: 'b', latest: 9000, direction: 'down', pct: -15 }),
      metric({ id: 'posts:all', metric: 'posts', kind: 'flow', latest: 3, recent: { value: 0.5 }, baseline: { value: 0.5, days: 365 }, direction: 'flat', pct: 0 }),
      metric({ id: 'c', ready: false }),
    ],
  };
  const all = shapeLongTrends(raw);
  assert.equal(all.ready, true);
  assert.deepEqual(all.rows.map((r) => r.id), ['posts:all', 'b', 'a']);
  assert.equal(all.rows[1].arrow, TREND_ARROWS.down);
  assert.ok(all.rows[1].suggestion, 'the down row carries its suggestion');
  assert.equal(all.rows[0].suggestion, null);
  assert.equal(all.rows[2].suggestion, null);
  assert.equal(all.hiddenCount, 1);
  assert.equal(all.anchor, '2026-10-25');

  const two = shapeLongTrends(raw, { limit: 2 });
  assert.equal(two.rows.length, 2);
  assert.equal(two.more, 1);
});

// ── typical range ──────────────────────────────────────────────────────────

test('capsuleModel: the capsule is p25..p75 on a 0..2×p75 track; the post is the dot', async () => {
  const { capsuleModel } = await load('adapters/_shared/typical-range.js');
  const r = { p25: 1000, p50: 1500, p75: 2000, n: 12, weeks: 12, position: 'within', young: false };
  const m = capsuleModel(r, 1500);
  assert.equal(m.lo, 25);
  assert.equal(m.width, 25);
  assert.equal(m.median, 37.5);
  assert.equal(m.dot, 37.5);
  assert.equal(m.clamped, false);
  assert.equal(m.position, 'within');

  const past = capsuleModel({ ...r, position: 'above' }, 9000);
  assert.equal(past.dot, 100);
  assert.equal(past.clamped, true);
  assert.equal(past.position, 'above');

  const derived = capsuleModel({ p25: 1000, p50: 1500, p75: 2000 }, 10);
  assert.equal(derived.position, 'below');

  assert.equal(capsuleModel(null, 10), null);
  assert.equal(capsuleModel(r, null), null, 'no views figure → no dot, no capsule');
  assert.equal(capsuleModel({ p25: 0, p50: 0, p75: 0 }, 10), null);
});

test('capsuleTooltip explains the range, its size, its window and where the post sits', async () => {
  const { capsuleTooltip, categoryOf } = await load('adapters/_shared/typical-range.js');
  const r = { p25: 1200, p50: 2100, p75: 3400, n: 18, weeks: 12, position: 'above', young: true };
  const t = capsuleTooltip(r, { views: 5600, basePlatform: 'instagram', category: 'reel' });
  assert.equal(t, 'Typical range for Instagram reels and shorts: 1,200–3,400 views — the middle half of 18 posts '
    + 'over the last 12 weeks (median 2,100). This post: 5,600 views, above that range. '
    + 'It is under a week old and still collecting views.');
  assert.match(capsuleTooltip({ ...r, young: false, position: 'within' }, { views: 2000 }), /inside that range\.$/);
  assert.equal(capsuleTooltip(null), '');
  assert.equal(categoryOf('reel', 'instagram'), 'reel');
  assert.equal(categoryOf('', 'tiktok'), 'reel');
  assert.equal(categoryOf('', 'youtube'), 'video');
  assert.equal(categoryOf('image', 'instagram'), 'post');
});
