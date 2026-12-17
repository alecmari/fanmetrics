'use strict';

// optimize-16 w0r repair (2026-09-25), unit r3-audience-change.
// The consumers of the audience-change primitive must name their measure:
//   · Today "What changed" pickFollowers states FOLLOWERS only — Delia Marsh's
//     Spotify 12,504 → 12,814 is monthly listeners and never "+310 followers";
//     her Spotify followers 4,699 → 4,716 are the "+17 followers".
//   · The menu bar prints one line per measure, dated by the capture its change
//     is counted from; a listener figure is never inside the "Followers" line.
//   · Roster's fixture leg never invents a level for a real artist.
// Real values below are Delia Marsh / Elias Thorne clone readings.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const fmt = require(path.join(ROOT, 'electron/menubar/format.js'));

// Delia Marsh, Spotify, 30-day trends shape (clone DB, Aug 30 → Sep 20 2026).
const DATES = ['2026-08-30', '2026-09-06', '2026-09-13', '2026-09-16', '2026-09-20'];
const DELIA_SPOTIFY = {
  platformKey: 'spotify',
  basePlatform: 'spotify',
  label: 'Spotify',
  metric: 'monthly_listeners',
  // The untyped primary series IS the listener gauge on a streaming base.
  points: DATES.map((date, i) => ({ date, value: [12504, 12611, 12690, 12744, 12814][i] })),
  followerSeries: { metric: 'followers', points: DATES.map((date, i) => ({ date, value: [4699, 4703, 4706, 4708, 4716][i], source: null })) },
  listenerSeries: { metric: 'monthly_listeners', points: DATES.map((date, i) => ({ date, value: [12504, 12611, 12690, 12744, 12814][i] })) },
};

test('pickFollowers: Delia Spotify reads +17 FOLLOWERS, never the +310 monthly-listener move', async () => {
  const { pickFollowers } = await import(url('renderer/social/screens/today/what-changed.js'));
  const it = pickFollowers({ platforms: [DELIA_SPOTIFY] });
  assert.ok(it);
  assert.equal(it.kind, 'followers');
  assert.equal(it.measure, 'followers');
  assert.equal(it.change, 17);
  assert.equal(it.unit, 'followers');
  assert.deepEqual(it.spark, [4699, 4703, 4706, 4708, 4716]);
  assert.match(it.window, /Aug 30/);
  assert.match(it.window, /Sep 20/);
});

test('pickFollowers: a platform with only a listener gauge or only subscribers is not a follower candidate', async () => {
  const { pickFollowers } = await import(url('renderer/social/screens/today/what-changed.js'));
  const listenerOnly = { ...DELIA_SPOTIFY, followerSeries: null };
  const yt = {
    platformKey: 'youtube', basePlatform: 'youtube', label: 'YouTube', metric: 'subscribers',
    points: [{ date: '2026-09-14', value: 1000 }, { date: '2026-09-21', value: 1460 }],
    followerSeries: { points: [{ date: '2026-09-14', value: 1000 }, { date: '2026-09-21', value: 1460 }] },
    listenerSeries: null,
  };
  assert.equal(pickFollowers({ platforms: [listenerOnly, yt] }), null);
});

test('pickFollowers: source switch is not growth; a flagged step is dated', async () => {
  const { pickFollowers } = await import(url('renderer/social/screens/today/what-changed.js'));
  const fb = {
    platformKey: 'facebook', basePlatform: 'facebook', label: 'Facebook',
    points: [{ date: '2026-09-01', value: 10 }, { date: '2026-09-20', value: 2335 }],
    followerSeries: { points: [{ date: '2026-09-01', value: 10, source: 'og_likes' }, { date: '2026-09-20', value: 2335, source: 'exact' }] },
  };
  assert.equal(pickFollowers({ platforms: [fb] }), null, 'no like-for-like pair → no item');
  const ig = {
    platformKey: 'instagram', basePlatform: 'instagram', label: 'Instagram',
    points: [],
    followerSeries: { points: [
      { date: '2026-08-24', value: 27957 }, { date: '2026-08-31', value: 27958 }, { date: '2026-09-07', value: 27950 },
      { date: '2026-09-14', value: 27951 }, { date: '2026-09-21', value: 36802 },
    ] },
  };
  const it = pickFollowers({ platforms: [ig] });
  assert.equal(it.change, 8845);
  assert.match(it.note, /\+8,851 of it in the week to Sep 21/);
});

const MAX_CARDS = [
  { basePlatform: 'instagram', measure: 'followers', delta7dAbs: 8851, change7d: { measure: 'followers', from: { date: '2026-09-14' }, to: { date: '2026-09-21' } } },
  { basePlatform: 'tiktok', measure: 'followers', delta7dAbs: -318, change7d: { measure: 'followers', from: { date: '2026-09-14' }, to: { date: '2026-09-21' } } },
  { basePlatform: 'youtube', measure: 'subscribers', delta7dAbs: 460, change7d: { measure: 'subscribers', from: { date: '2026-09-14' }, to: { date: '2026-09-21' } } },
  { basePlatform: 'spotify', measure: 'monthly_listeners', delta7dAbs: 362, change7d: { measure: 'monthly_listeners', from: { date: '2026-09-12' }, to: { date: '2026-09-20' } } },
  { basePlatform: 'facebook', measure: 'followers', delta7dAbs: null, change7d: { measure: 'followers', ok: false, reason: 'source-changed', from: null, to: { date: '2026-09-21' } } },
];

// 2026-09-25 optimize-16 w2b2 (u211): the grouped per-measure lines
// ("Followers since Sep 14: Instagram +8,851 · TikTok −318") and the legacy
// followerLine are retired for ONE ROW PER ACCOUNT led by its persona
// (decision 22), built by electron/menubar/figures.js audienceRows and
// printed by format.audienceLine. The invariants stay: listeners are never
// "followers", absent changes are left out, nothing is summed, dates are the
// dataset's own.
const figures = require(path.join(ROOT, 'electron/menubar/figures.js'));
const linesOf = (cards, ctx) => fmt.audienceLines(figures.audienceRows(cards, ctx || { artistName: 'Elias Thorne' }), 10).lines;

test('menu bar: one row per account, dated; listeners never "followers"', () => {
  const lines = linesOf(MAX_CARDS);
  assert.deepEqual(lines, [
    'Elias Thorne · Instagram followers: +8,851 (Sep 14 → Sep 21)',
    'Elias Thorne · YouTube subscribers: +460 (Sep 14 → Sep 21)',
    'Elias Thorne · TikTok followers: −318 (Sep 14 → Sep 21)',
  ], 'the listener card carries no levels here, so it is left out rather than printed as "gained"');
  assert.ok(!lines.some((l) => /Spotify[^\n]*followers/.test(l)));
  assert.ok(!lines.some((l) => /Facebook/.test(l)), 'an absent change is left out, never 0');
  assert.equal(typeof fmt.followerLine, 'undefined', 'the legacy multi-line followerLine is retired');
});

test('menu bar: each account states its own dates; a card that does not name its measure is left out', () => {
  const cards = [
    { basePlatform: 'instagram', measure: 'followers', delta7dAbs: 5, change7d: { measure: 'followers', from: { date: '2026-09-14' }, to: { date: '2026-09-21' } } },
    { basePlatform: 'tiktok', measure: 'followers', delta7dAbs: 3, change7d: { measure: 'followers', from: { date: '2026-09-13' }, to: { date: '2026-09-21' } } },
    { basePlatform: 'spotify', delta7dAbs: 120 },
  ];
  assert.deepEqual(linesOf(cards), [
    'Elias Thorne · Instagram followers: +5 (Sep 14 → Sep 21)',
    'Elias Thorne · TikTok followers: +3 (Sep 13 → Sep 21)',
  ]);
  assert.deepEqual(linesOf([{ basePlatform: 'spotify', delta7dAbs: 120 }]), []);
  assert.deepEqual(linesOf([]), []);
});

test('menu bar: the year is the dataset\'s own (latest capture), never the wall clock', () => {
  const cards = [{ basePlatform: 'instagram', measure: 'followers', delta7dAbs: 2, change7d: { measure: 'followers', from: { date: '2025-12-28' }, to: { date: '2026-01-04' } } }];
  assert.deepEqual(linesOf(cards), ['Elias Thorne · Instagram followers: +2 (Dec 28 2025 → Jan 4)']);
});

// 2026-09-25 optimize-16 w2b1 (u210): RETIRED with the markup it pinned — the Roster rebuild (DESIGN-1.6 §5.10) deletes the fixture coverage/momentum leg and the level line; the Roster reads real readings only, pinned in tests/opt-w2-u210-roster-view.test.js (no fixture, no level, no reach).
//   was: test('roster: fixtures ON never invent a level or series for a real artist; a fixture artist keeps its anchored level')
