'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const clock = require('../electron/shared/sync-clock');

test.beforeEach(() => {
  clock.resetForTests();
});

test.afterEach(() => {
  Date.now = Date._originalNow || Date.now;
  delete Date._originalNow;
});

function stubNow(ms) {
  if (!Date._originalNow) Date._originalNow = Date.now;
  Date.now = () => ms;
}

test('observeServerDate records coarse offset from a Supabase Date header', () => {
  const res = clock.observeServerDate('Sun, 28 Jun 2026 12:00:05 GMT', {
    receivedAtMs: Date.parse('2026-06-28T12:00:00.000Z'),
  });
  assert.equal(res.ok, true);
  assert.equal(res.measured, true);
  assert.equal(res.offsetMs, 5000);
  assert.equal(clock.status().source, 'date-header');
});

test('observeFetchResponse accepts Headers-like objects', () => {
  const headers = { get: (name) => (String(name).toLowerCase() === 'date' ? 'Sun, 28 Jun 2026 12:00:02 GMT' : null) };
  const res = clock.observeFetchResponse({ headers }, {
    receivedAtMs: Date.parse('2026-06-28T12:00:00.000Z'),
  });
  assert.equal(res.ok, true);
  assert.equal(clock.status().offsetMs, 2000);
});

test('nowIso falls back offline and stays monotonic within the process', () => {
  stubNow(Date.parse('2026-06-28T12:00:00.000Z'));
  const first = clock.nowMs();
  const second = clock.nowMs();
  assert.equal(second, first + 1);
  assert.equal(clock.nowIso(), '2026-06-28T12:00:00.002Z');
  assert.equal(clock.status().measured, false);
});
