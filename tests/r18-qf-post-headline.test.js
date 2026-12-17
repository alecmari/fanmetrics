'use strict';

// tests/r18-qf-post-headline.test.js — release-18 QA fix (unit qf-post).
//
// "Views are up 286,313% from hour 14 to day 7": a percentage from a tiny
// first reading says nothing. When the figure rose 10× or more, or at least
// doubled from a base under 1,000, the shared finding helper states the plain
// change ("Views grew from 172 to 492,630 between hour 14 and day 7"), or —
// for a comparison that is not a span — the multiple ("12× the usual week").

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = (rel) => import(url(rel));
const DAY = 86400000;

test('isTinyBase: 10× or more, or at least double from under 1,000; falls never qualify', async () => {
  const { isTinyBase } = await load('adapters/_shared/finding-headline.js');
  assert.equal(isTinyBase(492630, 172), true);
  assert.equal(isTinyBase(20000, 1500), true, '13× from a large base');
  assert.equal(isTinyBase(500, 200), true, 'doubled from under 1,000');
  assert.equal(isTinyBase(260, 200), false, '+30% from 200 stays a percentage');
  assert.equal(isTinyBase(1380, 1000), false);
  assert.equal(isTinyBase(5000, 2000), false, '2.5× from a base of 2,000 stays a percentage');
  assert.equal(isTinyBase(10, 900), false, 'a fall is a bounded percentage');
  assert.equal(isTinyBase(10, 0), false);
  assert.equal(isTinyBase(null, 10), false);
});

test('multipleText: whole at 10× and up, one decimal under', async () => {
  const { multipleText } = await load('adapters/_shared/finding-headline.js');
  assert.equal(multipleText(2864.13), '2,864×');
  assert.equal(multipleText(3.44), '3.4×');
  assert.equal(multipleText(0), null);
});

test('findingHeadline: a tiny base states the plain from→to change, never a giant percentage', async () => {
  const { findingHeadline, BANNED_HEADLINE_WORDS } = await load('adapters/_shared/finding-headline.js');
  const h = findingHeadline({
    title: 'Since it was posted', subject: 'Views', current: 492630, previous: 172,
    period: 'from hour 14 to day 7', between: 'between hour 14 and day 7', value: '492,630',
  });
  assert.equal(h.headline, 'Views grew from 172 to 492,630 between hour 14 and day 7');
  assert.equal(h.kicker, 'Since it was posted');
  assert.equal(h.direction, 'up');
  assert.doesNotMatch(h.headline, /%/);
  // without `between`, the period words follow
  const f = findingHeadline({ title: 'Trends', subject: 'Followers', current: 6000, previous: 500, period: 'over the last 30 days', value: '6,000', note: ' across 2 accounts' });
  assert.equal(f.headline, 'Followers grew from 500 to 6,000 over the last 30 days across 2 accounts');
  // a comparison that is not a span → the multiple
  const m = findingHeadline({ title: 'Momentum', subject: 'Spotify streams', current: 3180, previous: 250, period: 'on the usual week', base: 'the usual week', value: '3,180 in the week to Oct 19' });
  assert.equal(m.headline, 'Spotify streams are 13× the usual week: 3,180 in the week to Oct 19');
  // pre-formatted figures are used as given
  const r = findingHeadline({ title: 'T', subject: 'Followers', current: 4000, previous: 300, period: 'since Jul 1', fromText: '≈ 300', toText: '≈ 4,000' });
  assert.equal(r.headline, 'Followers grew from ≈ 300 to ≈ 4,000 since Jul 1');
  for (const x of [h, f, m, r]) {
    for (const w of BANNED_HEADLINE_WORDS) assert.ok(!new RegExp(`\\b${w}\\b`).test(x.headline.toLowerCase()), w);
  }
  // an ordinary base keeps the percentage sentence
  const ok = findingHeadline({ title: 'T', subject: 'Followers', current: 53900, previous: 48125, period: 'over the last 30 days', value: '53,900' });
  assert.equal(ok.headline, 'Followers are up 12% over the last 30 days: 53,900');
});

test('sinceHeadline: a 172-view first reading says "grew from 172 to 492,630 between hour 14 and day 7"', async () => {
  const S = await load('screens/content/post-since.js');
  const pts = (list) => list.map(([age, v]) => ({ age, v, t: age * DAY, at: '' }));
  const one = S.sinceHeadline([{ u: { p: { handle: 'a' } }, pts: pts([[14 / 24, 172], [7.05, 492630]]) }], 'views');
  assert.equal(one.headline, 'Views grew from 172 to 492,630 between hour 14 and day 7');
  assert.equal(one.kicker, 'Since it was posted');
  // several uploads: whose figure it is still says so
  const two = S.sinceHeadline([
    { u: { p: { handle: 'lead' } }, pts: pts([[0, 3], [1.5, 900]]) },
    { u: { p: { handle: 'other' } }, pts: pts([[0, 9], [3, 99]]) },
  ], 'likes');
  assert.equal(two.headline, 'Likes grew from 3 to 900 in the first 36 hours on @lead');
  // an ordinary base keeps the percentage
  const ok = S.sinceHeadline([{ u: { p: { handle: 'a' } }, pts: pts([[5 / 24, 1000], [14.2, 1380]]) }], 'views');
  assert.equal(ok.headline, 'Views are up 38% from hour 5 to day 14: 1,380');
});
