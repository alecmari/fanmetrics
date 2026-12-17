'use strict';

// tests/post-captures-adapter.test.js — renderer/social/adapters/post-captures.js,
// the pure shaping behind the 1.6 post page: time since posting, the range
// chips, gaps (> 3× the median interval), the summary figures, and the
// "Every capture" rows. Absent is null, never 0; nothing is summed.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const MOD = 'file://' + path.join(__dirname, '..', 'renderer', 'social', 'adapters', 'post-captures.js');
const DAY = 86400000;
const PUB = '2026-06-03T12:00:00.000Z';
const at = (days) => new Date(Date.parse(PUB) + days * DAY).toISOString();

test('capturesFor: per-capture rows when the read answered, else the day history; sorted; bad rows skipped', async () => {
  const A = await import(MOD);
  const det = { captures: [{ capturedAt: at(2), views: 20 }, { capturedAt: at(1), views: 10 }, { capturedAt: 'nope', views: 1 }] };
  const c = A.capturesFor({ history: [] }, det);
  assert.equal(c.source, 'captures');
  assert.deepEqual(c.list.map((x) => x.views), [10, 20]);
  const h = A.capturesFor({ history: [{ day: '2026-06-05', capturedAt: null, views: 5, likes: null }] }, null);
  assert.equal(h.source, 'history');
  assert.equal(h.list.length, 1);
  assert.equal(h.list[0].likes, null);
});

test('seriesOf: x is days since posting; a capture without the metric is not a point (never 0)', async () => {
  const A = await import(MOD);
  const list = A.capturesFor({}, { captures: [{ capturedAt: at(4), views: 100 }, { capturedAt: at(5), views: null, likes: 3 }, { capturedAt: at(6), views: 130 }] }).list;
  const origin = A.originOf(PUB, list);
  assert.equal(origin.kind, 'posted');
  const s = A.seriesOf(list, 'views', origin);
  assert.deepEqual(s.map((p) => [Math.round(p.age), p.v]), [[4, 100], [6, 130]]);
  assert.equal(A.hasMetric(list, 'saves'), false);
  // No publish time: the origin is the first capture, and says so.
  assert.equal(A.originOf(null, list).kind, 'first-reading');
});

test('inRange: First 48 h / 7 d / 30 d / 90 d / All cut by age since posting; All is the default', async () => {
  const A = await import(MOD);
  const pts = [0.5, 1.9, 3, 20, 60, 110].map((age, i) => ({ age, t: i, v: i }));
  assert.deepEqual(A.inRange(pts, '48h').map((p) => p.age), [0.5, 1.9]);
  assert.deepEqual(A.inRange(pts, '7d').map((p) => p.age), [0.5, 1.9, 3]);
  assert.equal(A.inRange(pts, '30d').length, 4);
  assert.equal(A.inRange(pts, '90d').length, 5);
  assert.equal(A.inRange(pts, 'all').length, 6);
  assert.equal(A.rangeOf('bogus').id, 'all');
  assert.deepEqual(A.RANGES.map((r) => r.label), ['First 48 h', '7 d', '30 d', '90 d', 'All']);
});

test('segmentsOf: a gap is an interval over 3× the median; fewer than 3 intervals never judge a gap', async () => {
  const A = await import(MOD);
  const mk = (days) => days.map((d, i) => ({ t: Date.parse(PUB) + d * DAY, age: d, v: i }));
  const segs = A.segmentsOf(mk([4, 5, 6, 7, 19, 20]));
  assert.deepEqual(segs.map((s) => s.gap), [false, false, false, true, false]);
  assert.equal(A.spanLabel(segs[3].gapMs), '12 d');
  // exactly 3× is not a gap (strictly more)
  assert.deepEqual(A.segmentsOf(mk([0, 1, 2, 3, 6])).map((s) => s.gap), [false, false, false, false]);
  assert.deepEqual(A.segmentsOf(mk([0, 1, 30])).map((s) => s.gap), [false, false]);
  assert.equal(A.spanLabel(3 * 3600000), '3 h');
});

test('summaryOf: +X since first reading, first → latest, the last interval and a rounded per-day rate', async () => {
  const A = await import(MOD);
  const pts = [
    { t: 0, age: 4, v: 18533 },
    { t: DAY * 100, age: 104, v: 27892 },
    { t: DAY * 100 + 3 * 3600000, age: 104.125, v: 27933 },
  ];
  const s = A.summaryOf(pts);
  assert.equal(s.delta, 27933 - 18533);
  assert.equal(s.count, 3);
  assert.equal(s.lastInterval.delta, 41);
  assert.equal(s.lastInterval.perDay, 328, '41 in 3 h ≈ 328 a day, rounded');
  const one = A.summaryOf([{ t: 0, age: 4, v: 10 }]);
  assert.equal(one.delta, null, 'one reading has no change');
  assert.equal(one.lastInterval, null);
  assert.equal(A.summaryOf([]), null);
});

test('stepRows: newest first; absent value and a change next to an absent value are null, never 0', async () => {
  const A = await import(MOD);
  const list = A.capturesFor({}, { captures: [
    { capturedAt: at(4), views: 100 }, { capturedAt: at(5), views: null }, { capturedAt: at(6), views: 130 }, { capturedAt: at(7), views: 150 },
  ] }).list;
  const rows = A.stepRows(list, 'views', A.originOf(PUB, list));
  assert.deepEqual(rows.map((r) => r.v), [150, 130, null, 100]);
  assert.deepEqual(rows.map((r) => r.change), [20, null, null, null]);
  assert.equal(Math.round(rows[0].age), 7);
});

test('yDomain: a flat run never collapses to a zero-height scale', async () => {
  const A = await import(MOD);
  assert.deepEqual(A.yDomain([{ v: 5 }, { v: 5 }]), { lo: 4, hi: 6 });
  assert.equal(A.yDomain([]), null);
});
