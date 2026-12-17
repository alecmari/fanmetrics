'use strict';

// optimize-16 wave 0b, unit 0.12 (2026-09-25) — jumps and timing notes
// (electron/v2/read-models/presentation/timing-context.js), DESIGN-1.6 §4.5:
//   · posts in an interval are filtered by capture INSTANT;
//   · the timing note carries its precision ("±7 days") and a base rate
//     computed per interval over one stated 12-week window;
//   · fewer than 3 earlier intervals with posts → "too few earlier posts";
//   · jump words, with "about" / "nearly all" for rounded shares;
//   · the banned causal verbs never appear in anything this module builds.

const test = require('node:test');
const assert = require('node:assert/strict');

const U = require('../electron/v2/read-models/presentation/usual');
const T = require('../electron/v2/read-models/presentation/timing-context');
const { SERIES, MAX_IG_POSTS } = require('./opt-w0b-u12-fixtures.test.js');

const IG = SERIES.maxInstagram;
const igUsual = () => U.usualFor(IG.points, IG.opts);

test('u12 timing · Elias Instagram Sep 14 → 21: the Sep 15 reel and the Sep 17 photo, ±7 days', () => {
  const t = T.timingNote(IG.points, MAX_IG_POSTS, igUsual(), IG.opts);
  assert.equal(t.ok, true);
  assert.deepEqual(t.posts.map((p) => [p.id, p.date, p.typeWord]), [[1651, '2026-09-15', 'reel'], [1650, '2026-09-17', 'photo']]);
  assert.deepEqual(t.interval, { from: '2026-09-14', to: '2026-09-21', days: 7, precisionDays: 7 });
  assert.equal(t.lead, 'Posted between the Sep 14 and Sep 21 readings (timing only, ±7 days): the Sep 15 reel and the Sep 17 photo.');
  // The Sep 14 02:36 UTC reel was published BEFORE the Sep 14 19:04 capture:
  // it belongs to the previous interval, not this one.
  assert.ok(!t.posts.some((p) => p.id === 1652));
});

test('u12 timing · the base rate is per interval over the 12 weeks before (Jun 22 → Sep 14)', () => {
  const br = T.baseRate(IG.points, MAX_IG_POSTS, igUsual(), IG.opts);
  assert.deepEqual(br.window, { from: '2026-06-22', to: '2026-09-14', weeks: 12 });
  assert.equal(br.intervals, 12);
  assert.equal(br.withPosts, 8);
  assert.equal(br.withPostsNoJump, 8, 'no interval with posts moved unusually');
  assert.equal(br.enough, true);
  // The largest weekly move in the window is the +244 week of Jul 13 → 20 —
  // an interval with NO posts (a window starting Jul 22 would hide it).
  assert.deepEqual([br.maxHop.from, br.maxHop.to, br.maxHop.perWeek, br.maxHop.posts, br.maxHop.unusual],
    ['2026-07-13', '2026-07-20', 244, 0, true]);
  assert.deepEqual([br.maxHopWithPosts.from, br.maxHopWithPosts.perWeek], ['2026-08-11', 68]);
  const t = T.timingNote(IG.points, MAX_IG_POSTS, igUsual(), IG.opts);
  assert.equal(t.baseRateText, 'In the 12 weeks before, 8 of 12 weekly intervals on this account had posts, and the largest weekly move was +244.');
  assert.deepEqual(t.context.baseRate, {
    intervals: 12, withPosts: 8, withPostsNoJump: 8, maxHop: 244, window: { from: '2026-06-22', to: '2026-09-14', weeks: 12 }, enough: true,
  });
  assert.equal(t.context.postsInInterval.length, 2);
});

test('u12 timing · fewer than 3 earlier intervals with posts → "too few earlier posts to judge"', () => {
  const onlyRecent = MAX_IG_POSTS.filter((p) => p.publishedAt >= '2026-09-08');
  const t = T.timingNote(IG.points, onlyRecent, igUsual(), IG.opts);
  // Only the Sep 8 → 14 interval had posts before the one being judged.
  assert.equal(t.baseRate.withPosts, 1);
  assert.equal(t.baseRate.enough, false);
  assert.equal(t.baseRateText, 'Too few earlier posts to judge (1 of 12 weekly intervals in the 12 weeks before had posts).');
});

test('u12 timing · no posts in the interval says so plainly', () => {
  const t = T.timingNote(IG.points, [], igUsual(), IG.opts);
  assert.equal(t.lead, 'No posts on this account between the Sep 14 and Sep 21 readings.');
  assert.equal(t.baseRate.withPosts, 0);
});

test('u12 timing · posts are filtered by instant: > base capture, ≤ new capture', () => {
  const base = { date: '2026-09-14', at: '2026-09-14T19:04:06.326Z' };
  const next = { date: '2026-09-21', at: '2026-09-21T21:01:03.881Z' };
  const r = T.postsInInterval([
    { id: 'at-base', publishedAt: '2026-09-14T19:04:06.326Z' },
    { id: 'after-base', publishedAt: '2026-09-14T19:04:07.000Z', type: 'image' },
    { id: 'at-new', published_at: '2026-09-21T21:01:03.881Z', post_type: 'video' },
    { id: 'after-new', publishedAt: '2026-09-21T21:01:04.000Z' },
    { id: 'undated', publishedAt: null },
    { id: 'junk', publishedAt: 'soon' },
  ], base, next);
  assert.deepEqual(r.posts.map((p) => [p.id, p.typeWord]), [['after-base', 'photo'], ['at-new', 'video']]);
  assert.equal(r.undated, 2);
  assert.equal(r.dayOnly, false);
});

test('u12 timing · a reading with no capture time counts to the end of its day and widens the precision', () => {
  const base = { date: '2026-07-04', at: '2026-07-04' };
  const next = { date: '2026-07-11', at: '2026-07-11' };
  assert.equal(T.timingPrecisionDays(base, next), 8);
  const r = T.postsInInterval([{ id: 1, publishedAt: '2026-07-04T23:00:00Z' }, { id: 2, publishedAt: '2026-07-11T23:00:00Z' }], base, next);
  assert.deepEqual(r.posts.map((p) => p.id), [2]);
  assert.equal(r.dayOnly, true);
  assert.equal(T.timingPrecisionDays({ date: '2026-09-14', at: '2026-09-14T19:04:06Z' }, { date: '2026-09-21', at: '2026-09-21T21:01:03Z' }), 7);
});

test('u12 timing · more than 3 posts are counted, not listed', () => {
  const list = T.postsInInterval(MAX_IG_POSTS, { date: '2026-09-08', at: '2026-09-08T15:36:05.024Z' }, { date: '2026-09-14', at: '2026-09-14T19:04:06.326Z' }).posts;
  assert.equal(list.length, 4);
  // 2026-09-25 optimize-16 w1c round 2: post days are Central (§4.2); reel 1652 at 02:36Z Sep 14 is Sep 13 in Central.
  assert.equal(T.postsPhrase(list, 2026), '4 posts, the first Sep 8 and the last Sep 13');
  assert.equal(T.postsPhrase(list.slice(0, 3), 2026), 'the Sep 8 photo, the Sep 9 reel and the Sep 10 reel');
  assert.equal(T.postsPhrase([], 2026), null);
});

test('u12 timing · jump words: exact share for exact numbers, "nearly all" / "about" for rounded ones', () => {
  const jig = U.jumpCheck(IG.points, IG.opts);
  const w = T.jumpWords(jig, IG.words);
  assert.equal(w.glyph, '⚑');
  assert.equal(w.headline, 'Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)');
  assert.equal(w.share, '96%');
  assert.equal(w.shareText, '96% of the change over the last 90 days came between these two readings.');
  const yt = SERIES.maxYouTube;
  const wy = T.jumpWords(U.jumpCheck(yt.points, yt.opts), yt.words);
  assert.equal(wy.headline, 'Unusual jump: ≈ +460 in the week to Sep 21 (a usual week is smaller than YouTube’s rounding, nearest 10)');
  assert.equal(wy.share, 'nearly all');
  assert.equal(T.shareWords(0.9604, false), '96%');
  assert.equal(T.shareWords(0.83, true), 'about 83%');
  assert.equal(T.shareWords(null, false), null);
  const kml = SERIES.deliaSpotifyListeners;
  assert.equal(T.jumpWords(U.jumpCheck(kml.points, kml.opts)), null, 'no jump, no words');
});

test('u12 timing · a hop over 8 days names its length and weekly pace in the jump headline', () => {
  const pts = [];
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  for (let i = 0; i < 10; i += 1) pts.push({ date: new Date(t0 + i * 7 * 86400000).toISOString().slice(0, 10), value: 5000 + i * 10 });
  pts.push({ date: '2026-08-12', value: 7000 });
  const j = U.jumpCheck(pts, { kind: 'audience' });
  assert.equal(j.isJump, true);
  assert.equal(T.jumpWords(j).headline, 'Unusual jump: +1,910 over 9 days to Aug 12 (about +1,486 a week; a usual week is about +10)');
});

test('u12 timing · causal lint: the banned verbs are caught, and nothing built here uses them', () => {
  assert.equal(T.causalVerbIn('The reel drove the jump'), 'drove');
  assert.equal(T.causalVerbIn('up THANKS  TO the reel'), 'thanks to');
  assert.equal(T.causalVerbIn('Because of the post'), 'because');
  assert.equal(T.causalVerbIn('This led to'), 'led to');
  assert.equal(T.causalVerbIn('boosted'), 'boosted');
  assert.equal(T.causalVerbIn('caused'), 'caused');
  assert.equal(T.causalVerbIn('Posted around the same time'), null);
  const texts = [];
  const igu = igUsual();
  const t = T.timingNote(IG.points, MAX_IG_POSTS, igu, IG.opts);
  texts.push(t.lead, t.baseRateText);
  const t2 = T.timingNote(IG.points, MAX_IG_POSTS.slice(-2), igu, IG.opts);
  texts.push(t2.lead, t2.baseRateText);
  texts.push(T.timingNote(IG.points, [], igu, IG.opts).lead);
  for (const name of Object.keys(SERIES)) {
    const s = SERIES[name];
    const jw = T.jumpWords(U.jumpCheck(s.points, s.opts), s.words);
    if (jw) texts.push(jw.headline, jw.shareText);
  }
  assert.ok(texts.length >= 9);
  for (const text of texts) assert.equal(T.causalVerbIn(text), null, text);
  for (const phrase of T.ALLOWED_TIMING_PHRASES) assert.equal(T.causalVerbIn(phrase), null);
});

test('u12 timing · post type words', () => {
  assert.equal(T.postTypeWord('image'), 'photo');
  assert.equal(T.postTypeWord('Reel'), 'reel');
  assert.equal(T.postTypeWord('carousel_album'), 'post');
  assert.equal(T.postTypeWord(null), 'post');
});

test('u12 timing · not comparable → no timing note', () => {
  const s = SERIES.deliaFacebook;
  const t = T.timingNote(s.points, [], U.usualFor(s.points, s.opts), s.opts);
  assert.deepEqual([t.ok, t.lead, t.baseRate], [false, null, null]);
});
