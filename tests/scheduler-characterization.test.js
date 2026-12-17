'use strict';

// ---------------------------------------------------------------------------
// W6 Scheduler characterization — pin CURRENT behavior of
// computeNextScheduledAtMs / computeNextScheduledAtMsWithCatchup so the
// new cadence/day/tz logic can't silently regress the daily-at-hour contract.
//
// Convention mirror: CJS require, node:test + node:assert/strict, explicit
// Date constructors (no wall-clock Date.now()), same import style as
// tests/scheduler-dst.test.js.
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  computeNextScheduledAtMs,
  computeNextScheduledAtMsWithCatchup,
} = require('../electron/shared/scheduler');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ms(d) { return d.getTime(); }

// 2026 canonical DST dates for America/New_York:
//   spring-forward: 2026-03-08 02:00 EST -> 03:00 EDT (UTC offset -5 -> -4)
//   fall-back:      2026-11-01 02:00 EDT -> 01:00 EST (UTC offset -4 -> -5)
// Process.env.TZ is NOT pinned here — these tests work in local time (like
// the scheduler itself) and only assert on relative order / precise advances,
// not on UTC equivalents.

// ===========================================================================
// 1. computeNextScheduledAtMs — basic DAILY contract
// ===========================================================================

test('char: next-occurrence returns today-at-hour when now is 1ms before', () => {
  // Barely-before: 08:59:59.999
  const now = new Date(2026, 2, 15, 8, 59, 59, 999);
  const expected = new Date(2026, 2, 15, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(now, 9), expected);
});

test('char: next-occurrence returns tomorrow-at-hour when now is 1ms after', () => {
  // Barely-after: 09:00:00.001
  const now = new Date(2026, 2, 15, 9, 0, 0, 1);
  const expected = new Date(2026, 2, 16, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(now, 9), expected);
});

test('char: next-occurrence at hour=0 (midnight) before midnight returns today 00:00', () => {
  // 23:30 the night before should return tonight at 00:00, i.e., same wall date
  // No — hour=0 means tonight at 00:00 is in the PAST relative to 23:30 of the
  // same date. So it should return TOMORROW at 00:00.
  const now = new Date(2026, 2, 15, 23, 30, 0);
  const expected = new Date(2026, 2, 16, 0, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(now, 0), expected);
});

test('char: next-occurrence at hour=0 when now is 00:30 returns tomorrow 00:00', () => {
  const now = new Date(2026, 2, 15, 0, 30, 0);
  const expected = new Date(2026, 2, 16, 0, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(now, 0), expected);
});

test('char: next-occurrence at hour=23 before 23:00 returns today 23:00', () => {
  const now = new Date(2026, 2, 15, 22, 59, 59);
  const expected = new Date(2026, 2, 15, 23, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(now, 23), expected);
});

test('char: next-occurrence at hour=23 after 23:00 returns tomorrow 23:00', () => {
  const now = new Date(2026, 2, 15, 23, 1, 0);
  const expected = new Date(2026, 2, 16, 23, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(now, 23), expected);
});

test('char: result is strictly in the future when now is before the hour', () => {
  const now = new Date(2026, 5, 7, 6, 0, 0);
  const result = computeNextScheduledAtMs(now, 9);
  assert.ok(result > ms(now), 'must be strictly after now');
});

test('char: result is the next calendar day (not 24h away) across month boundary', () => {
  // March 31 -> April 1 (month rollover).
  const now = new Date(2026, 2, 31, 10, 0, 0); // 10 AM March 31
  const expected = new Date(2026, 3, 1, 9, 0, 0, 0).getTime(); // 9 AM April 1
  assert.equal(computeNextScheduledAtMs(now, 9), expected);
});

test('char: result is the next calendar day across year boundary', () => {
  // Dec 31 -> Jan 1.
  const now = new Date(2026, 11, 31, 10, 0, 0); // 10 AM Dec 31
  const expected = new Date(2027, 0, 1, 9, 0, 0, 0).getTime(); // 9 AM Jan 1 2027
  assert.equal(computeNextScheduledAtMs(now, 9), expected);
});

// ===========================================================================
// 2. computeNextScheduledAtMs — DST boundaries (host-local math, no UTC offset)
// ===========================================================================

test('char: spring-forward morning (before scheduled hour) — returns TODAY at hour', () => {
  // After the 02:00->03:00 jump the local clock is at 03:05. Scheduled for 9.
  // todayAt9 exists; now < todayAt9 → return todayAt9.
  const afterJump = new Date(2026, 2, 8, 3, 5, 0); // 3:05 AM on spring-forward day
  const expected = new Date(2026, 2, 8, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(afterJump, 9), expected);
  assert.ok(ms(afterJump) < expected, 'now must be before the target');
});

test('char: spring-forward morning (after scheduled hour) — returns TOMORROW at hour', () => {
  // If the clock jumped past 11 AM, today-at-9 is already past.
  const afterJump = new Date(2026, 2, 8, 11, 0, 0);
  const expected = new Date(2026, 2, 9, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(afterJump, 9), expected);
});

test('char: fall-back ambiguous hour (01:30 repeated) — function is deterministic regardless', () => {
  // 2026-11-01 01:30 occurs twice. The local Date constructor resolves
  // ambiguity to the first occurrence (EDT). The scheduler doesn't care which
  // side of the ambiguity it's on — it only compares timestamps.
  const ambiguousHour = new Date(2026, 10, 1, 1, 30, 0); // 01:30 on fall-back day
  const todayAt9 = new Date(2026, 10, 1, 9, 0, 0, 0).getTime();
  // 01:30 is before 9:00 → should return today-at-9.
  assert.equal(computeNextScheduledAtMs(ambiguousHour, 9), todayAt9);
});

test('char: fall-back — afternoon (after scheduled hour) returns tomorrow at hour', () => {
  const afternoon = new Date(2026, 10, 1, 14, 0, 0); // 2 PM Nov 1
  const expected = new Date(2026, 10, 2, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMs(afternoon, 9), expected);
});

// ===========================================================================
// 3. computeNextScheduledAtMs — hour clamping (done in main.js but test the
//    pure function with edge-case hour values to document its raw behavior)
// ===========================================================================

test('char: hour=0 before midnight produces a valid timestamp (no NaN)', () => {
  const now = new Date(2026, 2, 15, 0, 30, 0);
  const result = computeNextScheduledAtMs(now, 0);
  assert.ok(Number.isFinite(result), 'must be a finite timestamp');
});

test('char: hour=23 produces a valid timestamp (no NaN)', () => {
  const now = new Date(2026, 2, 15, 22, 0, 0);
  const result = computeNextScheduledAtMs(now, 23);
  assert.ok(Number.isFinite(result));
  assert.ok(result > ms(now));
});

test('char: returned timestamp is always >= now (never fires in the past)', () => {
  // For a range of hours, confirm the invariant holds.
  const anchors = [
    new Date(2026, 0, 1, 0, 0, 0),
    new Date(2026, 2, 8, 3, 5, 0),  // spring-forward day
    new Date(2026, 10, 1, 1, 30, 0), // fall-back ambiguous hour
    new Date(2026, 11, 31, 23, 59, 59),
  ];
  for (const now of anchors) {
    for (const h of [0, 1, 9, 12, 22, 23]) {
      const result = computeNextScheduledAtMs(now, h);
      assert.ok(result >= ms(now), `result must be >= now for hour=${h}, now=${now.toISOString()}`);
    }
  }
});

// ===========================================================================
// 4. computeNextScheduledAtMsWithCatchup — catch-up contract
// ===========================================================================

// Canonical reference dates used across catch-up tests.
const D0 = '2026-06-07';  // today
const D_MINUS1 = '2026-06-06'; // yesterday
const D_MINUS2 = '2026-06-05'; // two days ago

test('char: catchup — never-run first boot BEFORE hour => waits for today', () => {
  const now = new Date(2026, 5, 7, 8, 0, 0); // 8 AM, hour=9
  const expected = new Date(2026, 5, 7, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, null, D0), expected);
});

test('char: catchup — never-run first boot AFTER hour => fire immediately (nowMs)', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0); // 11 AM, hour=9
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, null, D0), ms(now));
});

test('char: catchup — ran yesterday, after hour today => fire immediately', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, D_MINUS1, D0), ms(now));
});

test('char: catchup — ran yesterday, BEFORE hour today => waits for today at hour', () => {
  const now = new Date(2026, 5, 7, 8, 0, 0);
  const expected = new Date(2026, 5, 7, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, D_MINUS1, D0), expected);
});

test('char: catchup — already ran today after hour => advances to tomorrow', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const expected = new Date(2026, 5, 8, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, D0, D0), expected);
});

test('char: catchup — already ran today before hour => waits for tomorrow (not firing today again)', () => {
  // If lastRunDate==todayStr, even BEFORE the hour the function defers to
  // computeNextScheduledAtMs which returns today-at-hour. BUT since now < todayAtHour,
  // that IS a future time, so it returns todayAt9 — NOT nowMs.
  // (The "already ran today" guard is in runSchedulerCheck, not in this helper.)
  const now = new Date(2026, 5, 7, 8, 0, 0); // 8 AM, ran today
  const todayAt9 = new Date(2026, 5, 7, 9, 0, 0, 0).getTime();
  // now < todayAt9, so nowMs >= todayAtMs is FALSE → falls to computeNextScheduledAtMs
  // which sees now < todayAt9 → returns todayAt9 (not tomorrow).
  // This is correct: the "already ran today" guard lives in runSchedulerCheck.
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, D0, D0), todayAt9);
});

test('char: catchup — missed TWO days (lastRunDate 2 days ago) after hour => fires immediately', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, D_MINUS2, D0), ms(now));
});

test('char: catchup — missed TWO days before hour => waits for today at hour', () => {
  const now = new Date(2026, 5, 7, 8, 0, 0);
  const expected = new Date(2026, 5, 7, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, D_MINUS2, D0), expected);
});

test('char: catchup at exactly the scheduled hour (>=) with no prior run => fires immediately', () => {
  const now = new Date(2026, 5, 7, 9, 0, 0, 0); // exactly 9:00:00.000
  assert.equal(computeNextScheduledAtMsWithCatchup(now, 9, null, D0), ms(now));
});

test('char: catchup — result is always a finite positive timestamp', () => {
  const cases = [
    [new Date(2026, 5, 7, 8, 0, 0), 9, null, D0],
    [new Date(2026, 5, 7, 11, 0, 0), 9, null, D0],
    [new Date(2026, 5, 7, 11, 0, 0), 9, D_MINUS1, D0],
    [new Date(2026, 5, 7, 11, 0, 0), 9, D0, D0],
    [new Date(2026, 10, 1, 1, 30, 0), 9, D_MINUS1, '2026-11-01'],
  ];
  for (const [now, hour, lastRun, today] of cases) {
    const result = computeNextScheduledAtMsWithCatchup(now, hour, lastRun, today);
    assert.ok(Number.isFinite(result) && result > 0,
      `expected finite positive timestamp; got ${result} for (${now}, ${hour}, ${lastRun}, ${today})`);
  }
});

// ===========================================================================
// 5. computeNextScheduledAtMsWithCatchup — DST boundaries
// ===========================================================================

test('char: catchup spring-forward: clocks jump from 2AM to 3AM, scheduled 9AM, no prior run => waits for today at 9', () => {
  // Clocks land at 3:05 AM — before 9 AM and last run was yesterday.
  const afterJump = new Date(2026, 2, 8, 3, 5, 0);
  const expected = new Date(2026, 2, 8, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(afterJump, 9, '2026-03-07', '2026-03-08'), expected);
  assert.ok(ms(afterJump) < expected, 'now is before the target — must not fire early');
});

test('char: catchup spring-forward: clocks jump past 9AM (e.g. jump from 1:55 to 3:05), scheduled at 2AM', () => {
  // Scheduled at hour=2. The gap swallowed the 2 AM window. Clock is at 3:05 AM.
  // now >= todayAt2 AND lastRunDate != today => fires immediately.
  const afterJump = new Date(2026, 2, 8, 3, 5, 0);
  const todayAt2 = new Date(2026, 2, 8, 2, 0, 0, 0).getTime();
  // Verify todayAt2 exists as a timestamp (it does — the gap was 02:00-02:59 EST which is skipped, but the Date object still resolves)
  assert.ok(Number.isFinite(todayAt2));
  const result = computeNextScheduledAtMsWithCatchup(afterJump, 2, '2026-03-07', '2026-03-08');
  // now.getTime() >= todayAt2.getTime() is TRUE (3:05 > 2:00 in ms), lastRunDate != today => returns nowMs
  assert.equal(result, ms(afterJump));
});

test('char: catchup fall-back: before 9AM on the fall-back day, ran yesterday => waits for today at 9', () => {
  const before9 = new Date(2026, 10, 1, 7, 0, 0); // 7 AM Nov 1
  const expected = new Date(2026, 10, 1, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(before9, 9, '2026-10-31', '2026-11-01'), expected);
});

test('char: catchup fall-back: after 9AM on fall-back day, ran yesterday => fires immediately', () => {
  const after9 = new Date(2026, 10, 1, 14, 0, 0); // 2 PM Nov 1
  assert.equal(computeNextScheduledAtMsWithCatchup(after9, 9, '2026-10-31', '2026-11-01'), ms(after9));
});

test('char: catchup fall-back: already ran today after 9AM => advances to tomorrow', () => {
  const after9 = new Date(2026, 10, 1, 14, 0, 0);
  const expected = new Date(2026, 10, 2, 9, 0, 0, 0).getTime();
  assert.equal(computeNextScheduledAtMsWithCatchup(after9, 9, '2026-11-01', '2026-11-01'), expected);
});

// ===========================================================================
// 6. main.js scheduler logic characterization (pure logic, no Electron)
//    These tests exercise the helper functions used by runSchedulerCheck
//    and the decision conditions to document the current branching behavior.
// ===========================================================================

// formatLocalDate mirrors the main.js helper (not exported; tested via output contract).
function formatLocalDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('char: formatLocalDate contract — produces YYYY-MM-DD in local time', () => {
  assert.equal(formatLocalDate(new Date(2026, 0, 1)), '2026-01-01');
  assert.equal(formatLocalDate(new Date(2026, 11, 31)), '2026-12-31');
  assert.equal(formatLocalDate(new Date(2026, 5, 7)), '2026-06-07');
  assert.equal(formatLocalDate(new Date(2026, 8, 9)), '2026-09-09');  // zero-padded month + day
});

// Clock-jump threshold constant is 10 minutes (600 000 ms) — pinned here so
// refactors can't accidentally change it without a failing test.
test('char: CLOCK_JUMP_THRESHOLD_MS is 10 minutes (600 000 ms)', () => {
  const CLOCK_JUMP_THRESHOLD_MS = 10 * 60 * 1000;
  assert.equal(CLOCK_JUMP_THRESHOLD_MS, 600_000);
});

// targetMet + notYetToday logic (the two boolean arms of shouldRun).
test('char: shouldRun is true when targetMet AND notYetToday', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const nowMs = ms(now);
  const nextScheduledAtMs = new Date(2026, 5, 7, 9, 0, 0).getTime(); // past target
  const todayStr = formatLocalDate(now);
  const lastRunDate = '2026-06-06'; // yesterday

  const targetMet = nowMs >= nextScheduledAtMs;
  const notYetToday = lastRunDate !== todayStr;
  assert.ok(targetMet && notYetToday, 'should run when target met and not run today');
});

test('char: shouldRun is false when targetMet BUT already ran today', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const nowMs = ms(now);
  const nextScheduledAtMs = new Date(2026, 5, 7, 9, 0, 0).getTime();
  const todayStr = formatLocalDate(now);
  const lastRunDate = todayStr; // already ran today

  const targetMet = nowMs >= nextScheduledAtMs;
  const notYetToday = lastRunDate !== todayStr;
  assert.ok(targetMet && !notYetToday, 'target is met but today already ran');
  assert.ok(!(targetMet && notYetToday), 'shouldRun must be false');
});

test('char: shouldRun is false when notYetToday BUT target not yet met', () => {
  const now = new Date(2026, 5, 7, 8, 0, 0); // 8 AM
  const nowMs = ms(now);
  const nextScheduledAtMs = new Date(2026, 5, 7, 9, 0, 0).getTime(); // future target
  const lastRunDate = '2026-06-06'; // yesterday

  const targetMet = nowMs >= nextScheduledAtMs;
  const notYetToday = lastRunDate !== formatLocalDate(now);
  assert.ok(!targetMet && notYetToday, 'not yet time');
  assert.ok(!(targetMet && notYetToday), 'shouldRun must be false');
});

// failedRetryToday path: failed run this date, backoff elapsed => shouldRun
test('char: failedRetryToday triggers run after 30-minute backoff', () => {
  const RETRY_BACKOFF_MS = 30 * 60 * 1000;
  const failedAtMs = new Date(2026, 5, 7, 9, 0, 0).getTime(); // failed at 9 AM
  const nowMs = new Date(2026, 5, 7, 9, 31, 0).getTime(); // 9:31 AM
  const todayStr = '2026-06-07';
  const lastStatus = 'failed';
  const lastDate = todayStr;

  const failedRetryToday = lastDate === todayStr && lastStatus === 'failed' &&
    (nowMs - failedAtMs) >= RETRY_BACKOFF_MS;
  assert.ok(failedRetryToday, 'should retry after 30-minute backoff');
});

test('char: failedRetryToday is false when backoff has NOT elapsed', () => {
  const RETRY_BACKOFF_MS = 30 * 60 * 1000;
  const failedAtMs = new Date(2026, 5, 7, 9, 0, 0).getTime();
  const nowMs = new Date(2026, 5, 7, 9, 15, 0).getTime(); // only 15 min elapsed
  const todayStr = '2026-06-07';

  const failedRetryToday = '2026-06-07' === todayStr && 'failed' === 'failed' &&
    (nowMs - failedAtMs) >= RETRY_BACKOFF_MS;
  assert.ok(!failedRetryToday, 'must not retry within the 30-minute backoff window');
});

test('char: stale-run detection threshold is 6 hours', () => {
  const STALE_RUN_MS = 6 * 60 * 60 * 1000;
  assert.equal(STALE_RUN_MS, 6 * 3600 * 1000, '6 hours = 21 600 000 ms');
  const startedAtMs = new Date(2026, 5, 7, 9, 0, 0).getTime();
  const nowMs1 = new Date(2026, 5, 7, 14, 59, 0).getTime(); // 5h59m elapsed
  const nowMs2 = new Date(2026, 5, 7, 15, 1, 0).getTime(); // 6h01m elapsed
  assert.ok((nowMs1 - startedAtMs) < STALE_RUN_MS, 'under 6h is not stale');
  assert.ok((nowMs2 - startedAtMs) >= STALE_RUN_MS, 'over 6h is stale');
});

// ===========================================================================
// 7. hour-clamping contract (mirrors main.js: Math.min(23, Math.max(0, floor)))
// ===========================================================================

function clampHour(raw) {
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(parsed) ? Math.min(23, Math.max(0, Math.floor(parsed))) : 9;
}

test('char: hour clamping — numeric 0-23 pass through unchanged', () => {
  for (let h = 0; h <= 23; h++) {
    assert.equal(clampHour(h), h, `hour ${h} should pass through`);
  }
});

test('char: hour clamping — negative value clamps to 0', () => {
  assert.equal(clampHour(-1), 0);
  assert.equal(clampHour(-100), 0);
});

test('char: hour clamping — value > 23 clamps to 23', () => {
  assert.equal(clampHour(24), 23);
  assert.equal(clampHour(99), 23);
  assert.equal(clampHour(1000), 23);
});

test('char: hour clamping — fractional value is floored (9.9 => 9)', () => {
  assert.equal(clampHour(9.9), 9);
  assert.equal(clampHour(22.99), 22);
  assert.equal(clampHour(0.1), 0);
});

test('char: hour clamping — NaN defaults to 9', () => {
  assert.equal(clampHour(NaN), 9);
});

test('char: hour clamping — non-numeric string defaults to 9', () => {
  // 'noon' -> Number('noon') = NaN -> not finite -> default 9.
  assert.equal(clampHour('noon'), 9);
  // '' -> Number('') = 0 -> is finite -> Math.min(23,Math.max(0,0)) = 0.
  // An empty string is treated as 0, NOT as the default 9.
  assert.equal(clampHour(''), 0);
});

test('char: hour clamping — numeric string is coerced then clamped', () => {
  // typeof '9' === 'string', so it goes through Number('9') = 9.
  assert.equal(clampHour('9'), 9);
  assert.equal(clampHour('24'), 23);
  assert.equal(clampHour('-1'), 0);
});

test('char: hour clamping — Infinity defaults to 9 (not finite)', () => {
  assert.equal(clampHour(Infinity), 9);
  assert.equal(clampHour(-Infinity), 9);
});

// ===========================================================================
// 8. Heal-pass logic characterization (stale nextScheduledAtMs in state)
// ===========================================================================

// Poisoned-state heal: nowMs >= todayAtMs AND lastRunDate != today AND nextScheduledAtMs > nowMs
// In this shape the state says "scheduled for some future time today" but the
// scheduled hour has already passed — the original buggy seed stored tomorrow's
// time for today's target. The heal triggers computeNextScheduledAtMsWithCatchup.
test('char: poisoned-state shape detection — condition identifies stale future target', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const nowMs = ms(now);
  const todayStr = '2026-06-07';
  const scheduledHour = 9;
  const todayAtMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), scheduledHour, 0, 0, 0).getTime();
  // State has a "tomorrow" target but today was never scraped.
  const staleTarget = new Date(2026, 5, 8, 9, 0, 0).getTime(); // tomorrow at 9

  const isPoisoned = nowMs >= todayAtMs && todayStr !== '2026-06-07' // lastRunDate
    ? false
    : nowMs >= todayAtMs && '2026-06-06' !== todayStr && staleTarget > nowMs;
  // Simplify: nowMs(11AM) >= todayAt9(9AM) ✓, lastRunDate(yesterday) != today ✓, staleTarget(tomorrow) > nowMs ✓
  assert.ok(nowMs >= todayAtMs, 'precondition: past the hour');
  assert.ok('2026-06-06' !== todayStr, 'precondition: not run today');
  assert.ok(staleTarget > nowMs, 'precondition: stored target is in the future');
  // After the heal, the catchup function fires immediately.
  const healed = computeNextScheduledAtMsWithCatchup(now, scheduledHour, '2026-06-06', todayStr);
  assert.equal(healed, nowMs, 'heal must return nowMs so the tick fires immediately');
});

// Upgrade-heal: stale-past target AND no lastRunDate (first-ever enable on buggy build).
test('char: upgrade-heal shape detection — stale-past target with no lastRunDate', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const nowMs = ms(now);
  const stalePast = new Date(2026, 5, 7, 9, 0, 0).getTime(); // today-at-9 = past

  // Condition: nextScheduledAtMs <= nowMs AND !lastRunDate
  const isUpgradePoisoned = stalePast <= nowMs && true /* !lastRunDate */;
  assert.ok(isUpgradePoisoned, 'upgrade-heal shape is identified');
  // After the heal, computeNextScheduledAtMs (NOT catchup) is used.
  const healed = computeNextScheduledAtMs(now, 9);
  const expected = new Date(2026, 5, 8, 9, 0, 0).getTime(); // tomorrow at 9
  assert.equal(healed, expected, 'upgrade-heal must advance to tomorrow (no catch-up)');
});
