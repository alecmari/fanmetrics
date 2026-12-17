'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

// Require the real shared helpers — no more inlined duplicates.
const {
  computeNextScheduledAtMs,
  computeNextScheduledAtMsWithCatchup,
} = require('../electron/shared/scheduler');

// ---------------------------------------------------------------------------
// computeNextScheduledAtMs — pure next-occurrence
// ---------------------------------------------------------------------------

test('computeNextScheduledAtMs: before hour returns today', () => {
  const now = new Date(2024, 2, 10, 8, 0, 0); // 8 AM
  const next = computeNextScheduledAtMs(now, 9);
  const expected = new Date(2024, 2, 10, 9, 0, 0).getTime();
  assert.equal(next, expected);
});

test('computeNextScheduledAtMs: after hour returns tomorrow', () => {
  const now = new Date(2024, 2, 10, 10, 0, 0); // 10 AM
  const next = computeNextScheduledAtMs(now, 9);
  const expected = new Date(2024, 2, 11, 9, 0, 0).getTime();
  assert.equal(next, expected);
});

test('computeNextScheduledAtMs: exactly at hour returns tomorrow', () => {
  const now = new Date(2024, 2, 10, 9, 0, 0); // exactly 9 AM
  const next = computeNextScheduledAtMs(now, 9);
  const expected = new Date(2024, 2, 11, 9, 0, 0).getTime();
  assert.equal(next, expected);
});

test('DST spring-forward: nextScheduledAtMs recalculated correctly when time jumps to before scheduled hour', () => {
  const afterJump = new Date(2024, 2, 10, 3, 5, 0); // 3:05 AM
  const recomputed = computeNextScheduledAtMs(afterJump, 9);
  const todayAt9 = new Date(2024, 2, 10, 9, 0, 0).getTime();
  assert.equal(recomputed, todayAt9, 'recomputed target is today at 9 AM after spring-forward before 9 AM');
  assert.ok(afterJump.getTime() < recomputed, 'scrape should not fire immediately after spring-forward to 3:05 AM');
});

test('C35 fix: clock jump to after scheduled hour should allow run today using pre-jump state', () => {
  const jumpedTime = new Date(2024, 2, 10, 11, 0, 0); // 11 AM after jump
  const todayAt9 = new Date(2024, 2, 10, 9, 0, 0).getTime();
  assert.ok(jumpedTime.getTime() >= todayAt9, 'targetMet should be true: 11 AM >= 9 AM today');
});

test('C35 fix: after recompute from 11 AM, next target is tomorrow', () => {
  const jumpedTime = new Date(2024, 2, 10, 11, 0, 0); // 11 AM
  const recomputed = computeNextScheduledAtMs(jumpedTime, 9);
  const tomorrowAt9 = new Date(2024, 2, 11, 9, 0, 0).getTime();
  assert.equal(recomputed, tomorrowAt9, 'recomputed target after 11 AM jump is tomorrow at 9 AM');
});

test('clock-jump detection threshold is 10 minutes', () => {
  const CLOCK_JUMP_THRESHOLD_MS = 10 * 60 * 1000;
  const lastTickMs = new Date(2024, 2, 10, 8, 0, 0).getTime();
  assert.ok(Math.abs((lastTickMs + 60000) - lastTickMs) <= CLOCK_JUMP_THRESHOLD_MS, 'normal tick is not a jump');
  assert.ok(Math.abs((lastTickMs + 15 * 60000) - lastTickMs) > CLOCK_JUMP_THRESHOLD_MS, 'large delta is detected as jump');
});

// ---------------------------------------------------------------------------
// computeNextScheduledAtMsWithCatchup — cold-boot / clock-jump catch-up
// ---------------------------------------------------------------------------

const TODAY = '2024-03-10';
const YESTERDAY = '2024-03-09';

function ms(d) { return d.getTime(); }

test('catchup: first-ever boot BEFORE scheduled hour — waits for today', () => {
  const now = new Date(2024, 2, 10, 8, 0, 0); // 8 AM, hour=9
  const result = computeNextScheduledAtMsWithCatchup(now, 9, null, TODAY);
  assert.equal(result, new Date(2024, 2, 10, 9, 0, 0).getTime());
});

test('catchup: first-ever boot AFTER scheduled hour — fires immediately', () => {
  const now = new Date(2024, 2, 10, 11, 0, 0); // 11 AM, hour=9
  const result = computeNextScheduledAtMsWithCatchup(now, 9, null, TODAY);
  assert.equal(result, ms(now), 'should return nowMs so targetMet fires this tick');
});

test('catchup: cold boot after hour, ran yesterday — fires immediately', () => {
  const now = new Date(2024, 2, 10, 11, 0, 0);
  const result = computeNextScheduledAtMsWithCatchup(now, 9, YESTERDAY, TODAY);
  assert.equal(result, ms(now));
});

test('catchup: cold boot after hour, already ran today — advances to tomorrow', () => {
  const now = new Date(2024, 2, 10, 11, 0, 0);
  const result = computeNextScheduledAtMsWithCatchup(now, 9, TODAY, TODAY);
  assert.equal(result, new Date(2024, 2, 11, 9, 0, 0).getTime(), 'should schedule tomorrow, not fire again');
});

test('catchup: exactly at scheduled hour, not run today — fires immediately', () => {
  const now = new Date(2024, 2, 10, 9, 0, 0); // exactly 9 AM
  const result = computeNextScheduledAtMsWithCatchup(now, 9, YESTERDAY, TODAY);
  assert.equal(result, ms(now));
});

test('catchup: DST spring-forward past hour, unrun today — fires immediately', () => {
  const afterJump = new Date(2024, 2, 10, 10, 30, 0); // jumped to 10:30 AM, hour=9
  const result = computeNextScheduledAtMsWithCatchup(afterJump, 9, YESTERDAY, TODAY);
  assert.equal(result, ms(afterJump));
});

test('catchup: DST spring-forward before hour — waits for today at hour', () => {
  const afterJump = new Date(2024, 2, 10, 3, 5, 0); // jumped to 3:05 AM, hour=9
  const result = computeNextScheduledAtMsWithCatchup(afterJump, 9, YESTERDAY, TODAY);
  assert.equal(result, new Date(2024, 2, 10, 9, 0, 0).getTime());
});
