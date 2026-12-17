'use strict';

// tests/post-captures-dedupe.test.js — the post-detail read model's per-capture
// series for the 1.6 post page ("Since it was posted" / "Every capture").
// Each capture is written twice, milliseconds apart: rows sharing a UTC hour
// are ONE capture (the last row wins; a NULL never overwrites a read value;
// nothing is invented).

const test = require('node:test');
const assert = require('node:assert/strict');
const { _dedupeCapturesPerHour, EMPTY } = require('../electron/v2/read-models/post-detail-read-model.js');

const r = (at, o = {}) => ({ captured_at: at, views: null, likes: null, comments: null, shares: null, saves: null, engagement_rate: null, ...o });

test('two writes of one capture (ms apart) collapse to one row; the later row wins', () => {
  const out = _dedupeCapturesPerHour([
    r('2026-09-21T21:04:20.220Z', { views: 27900, likes: 670 }),
    r('2026-09-21T21:04:20.255Z', { views: 27933, likes: 679 }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].captured_at, '2026-09-21T21:04:20.255Z');
  assert.equal(out[0].views, 27933);
  assert.equal(out[0].likes, 679);
});

test('a NULL in the later write is filled from the same capture, never turned into 0', () => {
  const out = _dedupeCapturesPerHour([
    r('2026-09-21T21:04:20.220Z', { views: 27933, comments: 19 }),
    r('2026-09-21T21:04:20.255Z', { views: null, comments: 19, shares: null }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].views, 27933);
  assert.equal(out[0].shares, null, 'absent stays absent');
});

test('captures in different hours of one day stay separate (not day-collapsed), order kept', () => {
  const out = _dedupeCapturesPerHour([
    r('2026-09-21T18:00:01.000Z', { views: 27892 }),
    r('2026-09-21T18:00:01.030Z', { views: 27892 }),
    r('2026-09-21T21:00:00.000Z', { views: 27933 }),
    r('2026-09-22T00:10:00.000Z', { views: 28000 }),
  ]);
  assert.deepEqual(out.map((x) => x.views), [27892, 27933, 28000]);
});

test('empty, malformed and missing timestamps are skipped, never thrown on', () => {
  assert.deepEqual(_dedupeCapturesPerHour([]), []);
  assert.deepEqual(_dedupeCapturesPerHour(null), []);
  assert.deepEqual(_dedupeCapturesPerHour([r(null), r('bad'), null]), []);
});

test('the frozen EMPTY carries an empty captures list (the page reads it without a guard)', () => {
  assert.ok(Array.isArray(EMPTY.captures));
  assert.equal(EMPTY.captures.length, 0);
});
