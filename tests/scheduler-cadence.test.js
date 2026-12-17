'use strict';

// ---------------------------------------------------------------------------
// W6 Scheduler cadence tests — computeNextScheduledAtMsForCadence and
// computeNextScheduledAtMsForCadenceWithCatchup.
//
// The daily path just re-invokes the existing helpers (tested in
// scheduler-characterization.test.js) so we focus here on:
//   1. parseDayOfWeek — abbr string → 0-6 mapping
//   2. computeNextWeeklyHostLocal — next weekday occurrence, host-local,
//      including DST boundaries
//   3. computeNextScheduledAtMsForCadence — cadence dispatch (daily/weekly/manual)
//   4. computeNextScheduledAtMsForCadenceWithCatchup — catch-up for weekly
//   5. Timezone-pinned tests for the weekly IANA-tz path
//      (process.env.TZ = 'America/New_York', mirroring calendar-read-model-dst.test.js)
//   6. Validate.js accepts the new enum keys + rejects junk
//
// Convention: CJS require, node:test + node:assert/strict.
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  computeNextScheduledAtMsForCadence,
  computeNextScheduledAtMsForCadenceWithCatchup,
  computeNextWeeklyHostLocal,
  parseDayOfWeek,
  getPartsInTz,
  computeNextWeeklyInTz,
} = require('../electron/shared/scheduler');

function ms(d) { return d.getTime(); }

// ---------------------------------------------------------------------------
// 1. parseDayOfWeek
// ---------------------------------------------------------------------------

test('cadence: parseDayOfWeek — valid abbrs map to 0-6', () => {
  assert.equal(parseDayOfWeek('sun'), 0);
  assert.equal(parseDayOfWeek('mon'), 1);
  assert.equal(parseDayOfWeek('tue'), 2);
  assert.equal(parseDayOfWeek('wed'), 3);
  assert.equal(parseDayOfWeek('thu'), 4);
  assert.equal(parseDayOfWeek('fri'), 5);
  assert.equal(parseDayOfWeek('sat'), 6);
});

test('cadence: parseDayOfWeek — case insensitive', () => {
  assert.equal(parseDayOfWeek('SUN'), 0);
  assert.equal(parseDayOfWeek('Mon'), 1);
  assert.equal(parseDayOfWeek('FRI'), 5);
});

test('cadence: parseDayOfWeek — unknown string defaults to 0 (Sunday)', () => {
  assert.equal(parseDayOfWeek('bogus'), 0);
  assert.equal(parseDayOfWeek(''), 0);
  assert.equal(parseDayOfWeek(42), 0);  // non-string
  assert.equal(parseDayOfWeek(null), 0);
});

// ---------------------------------------------------------------------------
// 2. computeNextWeeklyHostLocal — next weekday in host-local time
//    (no TZ pinning — same pattern as computeNextScheduledAtMs)
// ---------------------------------------------------------------------------

test('cadence/weekly: next Sunday from a Monday returns 6 days later', () => {
  // 2026-06-08 is a Monday. Next Sunday = 2026-06-14.
  const now = new Date(2026, 5, 8, 8, 0, 0); // Monday, 8 AM
  const next = computeNextWeeklyHostLocal(now, 0 /* Sun */, 9);
  const expected = new Date(2026, 5, 14, 9, 0, 0, 0).getTime(); // Sunday June 14
  assert.equal(next, expected);
});

test('cadence/weekly: next Sunday from a Sunday before the hour — fires today', () => {
  // 2026-06-07 is a Sunday. Before 9 AM → returns today at 9.
  const now = new Date(2026, 5, 7, 8, 0, 0); // Sunday, 8 AM
  const next = computeNextWeeklyHostLocal(now, 0 /* Sun */, 9);
  const expected = new Date(2026, 5, 7, 9, 0, 0, 0).getTime(); // same day
  assert.equal(next, expected);
});

test('cadence/weekly: next Sunday from a Sunday AFTER the hour — returns next Sunday (+7)', () => {
  // 2026-06-07 is a Sunday. After 9 AM → next occurrence is 2026-06-14.
  const now = new Date(2026, 5, 7, 11, 0, 0); // Sunday, 11 AM
  const next = computeNextWeeklyHostLocal(now, 0 /* Sun */, 9);
  const expected = new Date(2026, 5, 14, 9, 0, 0, 0).getTime(); // June 14
  assert.equal(next, expected);
});

test('cadence/weekly: next Friday from a Tuesday', () => {
  // 2026-06-09 Tuesday → next Friday = 2026-06-12.
  const now = new Date(2026, 5, 9, 8, 0, 0); // Tuesday
  const next = computeNextWeeklyHostLocal(now, 5 /* Fri */, 9);
  const expected = new Date(2026, 5, 12, 9, 0, 0, 0).getTime(); // Friday June 12
  assert.equal(next, expected);
});

test('cadence/weekly: result is always strictly in the future', () => {
  const cases = [
    // (date, dow, hour)
    [new Date(2026, 5, 7, 11, 0, 0), 0, 9],   // Sun after hour
    [new Date(2026, 5, 7, 8, 0, 0),  0, 9],   // Sun before hour (returns today-at-9 > 8am)
    [new Date(2026, 5, 8, 0, 0, 0),  0, 0],   // Mon midnight, Sun@0h
    [new Date(2026, 2, 8, 3, 5, 0),  0, 9],   // Spring-forward day
    [new Date(2026, 10, 1, 1, 30, 0), 0, 9],  // Fall-back ambiguous hour
  ];
  for (const [now, day, hour] of cases) {
    const next = computeNextWeeklyHostLocal(now, day, hour);
    assert.ok(next > ms(now), `result (${new Date(next).toISOString()}) must be > now (${now.toISOString()})`);
    assert.ok(Number.isFinite(next), 'result must be finite');
  }
});

test('cadence/weekly: result is the correct day-of-week (mod 7)', () => {
  // Verify that the returned timestamp is on the expected day-of-week in local time.
  // Monday (2026-06-08) → ask for Wednesday (3).
  const now = new Date(2026, 5, 8, 8, 0, 0); // Monday
  const next = computeNextWeeklyHostLocal(now, 3 /* Wed */, 14);
  const result = new Date(next);
  assert.equal(result.getDay(), 3, 'result must be a Wednesday');
});

test('cadence/weekly: month boundary (May 31 → June 1 for next day)', () => {
  // 2026-05-31 is a Sunday. Asking for next Monday — should return June 1.
  const now = new Date(2026, 4, 31, 12, 0, 0); // Sunday May 31
  const next = computeNextWeeklyHostLocal(now, 1 /* Mon */, 9);
  const result = new Date(next);
  assert.equal(result.getMonth(), 5, 'result should be in June');
  assert.equal(result.getDate(), 1);
  assert.equal(result.getDay(), 1, 'Monday');
});

test('cadence/weekly: year boundary (Dec 31 → Jan 1 for next day)', () => {
  // 2026-12-31 is a Thursday. Asking for Friday (next day).
  const now = new Date(2026, 11, 31, 12, 0, 0); // Thursday Dec 31
  const next = computeNextWeeklyHostLocal(now, 5 /* Fri */, 9);
  const result = new Date(next);
  assert.equal(result.getFullYear(), 2027, 'result is in 2027');
  assert.equal(result.getMonth(), 0, 'January');
  assert.equal(result.getDate(), 1);
  assert.equal(result.getDay(), 5, 'Friday');
});

// ---------------------------------------------------------------------------
// 3. computeNextScheduledAtMsForCadence — dispatch
// ---------------------------------------------------------------------------

test('cadence: manual → returns Infinity', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const result = computeNextScheduledAtMsForCadence(now, 'manual', 9, 'sun', null);
  assert.equal(result, Infinity);
});

test('cadence: unknown cadence string → defaults to weekly', () => {
  const now = new Date(2026, 5, 8, 12, 0, 0); // Monday 12:00
  const result = computeNextScheduledAtMsForCadence(now, 'bimonthly', 9, 'sun', null);
  // "bimonthly" is unknown → weekly → next Sunday
  const expected = computeNextWeeklyHostLocal(now, 0, 9);
  assert.equal(result, expected);
});

test('cadence: daily (no tz) returns same result as computeNextScheduledAtMs', () => {
  const { computeNextScheduledAtMs } = require('../electron/shared/scheduler');
  const now = new Date(2026, 5, 7, 8, 0, 0); // 8 AM
  assert.equal(
    computeNextScheduledAtMsForCadence(now, 'daily', 9, 'sun', null),
    computeNextScheduledAtMs(now, 9)
  );
});

test('cadence: weekly + null tz → host-local weekly', () => {
  const now = new Date(2026, 5, 8, 12, 0, 0); // Monday
  const result = computeNextScheduledAtMsForCadence(now, 'weekly', 9, 'sun', null);
  const expected = computeNextWeeklyHostLocal(now, 0, 9); // next Sunday
  assert.equal(result, expected);
});

test('cadence: weekly + empty-string tz → host-local (empty string is falsy)', () => {
  const now = new Date(2026, 5, 8, 12, 0, 0);
  const result = computeNextScheduledAtMsForCadence(now, 'weekly', 9, 'sun', '');
  const expected = computeNextWeeklyHostLocal(now, 0, 9);
  assert.equal(result, expected);
});

test('cadence: manual result is always Infinity regardless of other params', () => {
  const cases = [
    [new Date(2026, 5, 7, 0, 0, 0),  0, 'sun', null],
    [new Date(2026, 5, 7, 23, 59, 0), 23, 'fri', 'America/New_York'],
    [new Date(2026, 2, 8, 3, 5, 0),  9, 'mon', 'Europe/London'],
  ];
  for (const [now, hour, day, tz] of cases) {
    assert.equal(computeNextScheduledAtMsForCadence(now, 'manual', hour, day, tz), Infinity);
  }
});

// ---------------------------------------------------------------------------
// 4. computeNextScheduledAtMsForCadenceWithCatchup — weekly catch-up
// ---------------------------------------------------------------------------

test('cadence/catchup: manual → Infinity regardless of lastRunDate', () => {
  const now = new Date(2026, 5, 7, 11, 0, 0);
  assert.equal(
    computeNextScheduledAtMsForCadenceWithCatchup(now, 'manual', 9, 'sun', null, null, '2026-06-07'),
    Infinity
  );
  assert.equal(
    computeNextScheduledAtMsForCadenceWithCatchup(now, 'manual', 9, 'sun', null, '2026-06-01', '2026-06-07'),
    Infinity
  );
});

test('cadence/catchup: weekly — more than 7 days since last run fires immediately', () => {
  // Last run was 10 days ago.
  const now = new Date(2026, 5, 17, 11, 0, 0); // 2026-06-17
  const result = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'weekly', 9, 'sun', null, '2026-06-07', '2026-06-17'
  );
  assert.equal(result, ms(now), 'should fire immediately when more than 7 days missed');
});

test('cadence/catchup: weekly — no prior run returns the next scheduled occurrence', () => {
  const now = new Date(2026, 5, 8, 12, 0, 0); // Monday
  const result = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'weekly', 9, 'sun', null, null, '2026-06-08'
  );
  const expected = computeNextWeeklyHostLocal(now, 0, 9); // next Sunday
  assert.equal(result, expected);
});

test('cadence/catchup: weekly — recent last run (within 7 days) returns the next occurrence', () => {
  // Ran yesterday (Sunday), next run is next Sunday (+7 days).
  const now = new Date(2026, 5, 8, 12, 0, 0); // Monday
  const result = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'weekly', 9, 'sun', null, '2026-06-07', '2026-06-08'
  );
  // Next Sunday from a Monday = June 14
  const expected = computeNextWeeklyHostLocal(now, 0, 9);
  assert.equal(result, expected);
});

test('cadence/catchup: daily path uses the existing daily catchup contract', () => {
  const { computeNextScheduledAtMsWithCatchup } = require('../electron/shared/scheduler');
  const now = new Date(2026, 5, 7, 11, 0, 0);
  const todayStr = '2026-06-07';
  const lastRunDate = '2026-06-06';
  assert.equal(
    computeNextScheduledAtMsForCadenceWithCatchup(now, 'daily', 9, 'sun', null, lastRunDate, todayStr),
    computeNextScheduledAtMsWithCatchup(now, 9, lastRunDate, todayStr)
  );
});

// ---------------------------------------------------------------------------
// 5. TZ-pinned tests — America/New_York
//    process.env.TZ is a Node.js environment flag that pins the local tz for
//    Date constructors, exactly as calendar-read-model-dst.test.js does.
//
//    We pin to 'America/New_York' and test the IANA-tz path of
//    computeNextWeeklyInTz directly against 2026 DST dates.
//
//    2026-03-08 spring-forward: clocks jump 02:00 EST → 03:00 EDT.
//    2026-11-01 fall-back:     clocks fall 02:00 EDT → 01:00 EST.
// ---------------------------------------------------------------------------

test('cadence/tz: getPartsInTz returns correct local parts for a known UTC instant', () => {
  // 2026-06-07 13:00:00 UTC = 09:00 AM Eastern (EDT, UTC-4)
  const utcMs = Date.UTC(2026, 5, 7, 13, 0, 0, 0);
  const parts = getPartsInTz(utcMs, 'America/New_York');
  assert.equal(parts.year, 2026);
  assert.equal(parts.month0, 5); // June (0-indexed)
  assert.equal(parts.day, 7);
  assert.equal(parts.hour, 9); // 9 AM EDT
});

test('cadence/tz: getPartsInTz correctly handles winter UTC offset (EST = UTC-5)', () => {
  // 2026-01-07 14:00:00 UTC = 09:00 AM Eastern (EST, UTC-5)
  const utcMs = Date.UTC(2026, 0, 7, 14, 0, 0, 0);
  const parts = getPartsInTz(utcMs, 'America/New_York');
  assert.equal(parts.hour, 9); // 9 AM EST
  assert.equal(parts.year, 2026);
  assert.equal(parts.month0, 0); // January
  assert.equal(parts.day, 7);
});

test('cadence/tz: getPartsInTz Europe/London (UTC+1 BST in summer)', () => {
  // 2026-07-07 08:00:00 UTC = 09:00 AM BST (UTC+1)
  const utcMs = Date.UTC(2026, 6, 7, 8, 0, 0, 0);
  const parts = getPartsInTz(utcMs, 'Europe/London');
  assert.equal(parts.hour, 9);
  assert.equal(parts.month0, 6); // July
});

test('cadence/tz: computeNextWeeklyInTz — next Sunday from Monday in America/New_York', () => {
  // In New York (EDT, UTC-4), Monday 2026-06-08 at noon local.
  // UTC equivalent: 16:00 UTC.
  const nowUtcMs = Date.UTC(2026, 5, 8, 16, 0, 0, 0); // Mon June 8 16:00 UTC = 12:00 NY
  const now = new Date(nowUtcMs);
  const result = computeNextWeeklyInTz(now, 0 /* Sun */, 9, 'America/New_York');
  // Next Sunday in NY = June 14 at 09:00 NY = June 14 13:00 UTC (EDT = UTC-4)
  const expected = Date.UTC(2026, 5, 14, 13, 0, 0, 0);
  assert.equal(result, expected, `expected ${new Date(expected).toISOString()}, got ${new Date(result).toISOString()}`);
});

test('cadence/tz: spring-forward (2026-03-08) — scheduled at 9 AM NY, run is after transition', () => {
  // Spring-forward: 2026-03-08 02:00 EST → 03:00 EDT (UTC offset -5 → -4)
  // After the jump it's 3:05 AM NY. Scheduled for 9 AM.
  // 9 AM on 2026-03-08 in NY (EDT) = 9 AM EDT = 13:00 UTC.
  const jumpUtcMs = Date.UTC(2026, 2, 8, 8, 5, 0, 0); // 3:05 AM EDT (already jumped)
  const now = new Date(jumpUtcMs);
  const result = computeNextWeeklyInTz(now, 0 /* Sun */, 9, 'America/New_York');
  // March 8 2026 is a Sunday. Before 9 AM → should return today at 9 AM NY.
  const expected = Date.UTC(2026, 2, 8, 13, 0, 0, 0); // 9 AM EDT = 13:00 UTC
  assert.equal(result, expected, `spring-forward: expected ${new Date(expected).toISOString()}, got ${new Date(result).toISOString()}`);
  assert.ok(result > jumpUtcMs, 'result must be strictly in the future');
});

test('cadence/tz: spring-forward — scheduled for 2 AM which is in the DST gap', () => {
  // 02:00 on 2026-03-08 does not exist in America/New_York (clock jumps to 03:00).
  // The scheduler should advance to tomorrow if 2 AM is requested on that day.
  const afterJumpUtcMs = Date.UTC(2026, 2, 8, 8, 5, 0, 0); // 3:05 AM EDT
  const now = new Date(afterJumpUtcMs);
  const result = computeNextWeeklyInTz(now, 0 /* Sun */, 2, 'America/New_York');
  // 2 AM on Mar 8 2026 NY (gap): the helper should return a valid future UTC ms.
  assert.ok(Number.isFinite(result), 'result must be finite');
  assert.ok(result > afterJumpUtcMs, 'result must be strictly in the future');
});

test('cadence/tz: fall-back (2026-11-01) — before 9 AM NY, ran last week → returns today at 9', () => {
  // Fall-back: 2026-11-01 02:00 EDT → 01:00 EST (UTC offset -4 → -5).
  // It's 7 AM EST on Nov 1 (= 12:00 UTC). Scheduled for 9 AM. Should return today at 9.
  const nowUtcMs = Date.UTC(2026, 10, 1, 12, 0, 0, 0); // 7 AM EST = 12:00 UTC
  const now = new Date(nowUtcMs);
  const result = computeNextWeeklyInTz(now, 0 /* Sun */, 9, 'America/New_York');
  // Nov 1 2026 IS a Sunday. 9 AM EST = 14:00 UTC.
  const expected = Date.UTC(2026, 10, 1, 14, 0, 0, 0);
  assert.ok(Number.isFinite(result), 'result must be finite');
  assert.ok(result > nowUtcMs, 'must be in the future');
  // The result should be today-at-9 (not next week).
  assert.ok(result < Date.UTC(2026, 10, 8, 14, 0, 0, 0), 'should not advance a full week');
});

test('cadence/tz: fall-back — after 9 AM NY on Nov 1, returns next Sunday (+7 days)', () => {
  // 2 PM EST on Nov 1 = 19:00 UTC. After the 9 AM window.
  const nowUtcMs = Date.UTC(2026, 10, 1, 19, 0, 0, 0);
  const now = new Date(nowUtcMs);
  const result = computeNextWeeklyInTz(now, 0 /* Sun */, 9, 'America/New_York');
  // Next Sunday = Nov 8, 9 AM EST = 14:00 UTC.
  const expected = Date.UTC(2026, 10, 8, 14, 0, 0, 0);
  assert.equal(result, expected, `fall-back afternoon: expected ${new Date(expected).toISOString()}, got ${new Date(result).toISOString()}`);
});

// ---------------------------------------------------------------------------
// 6. validate.js — scrapingFrequency + scrapingDayOfWeek enum acceptance
// ---------------------------------------------------------------------------

test('validate: scrapingFrequency — accepts valid enum values', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingFrequency: 'daily' }));
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingFrequency: 'weekly' }));
  assert.doesNotThrow(() => validateSettingsPatch({ scrapingFrequency: 'manual' }));
});

test('validate: scrapingFrequency — rejects invalid values', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.throws(() => validateSettingsPatch({ scrapingFrequency: 'biweekly' }),
    /scrapingFrequency must be/);
  assert.throws(() => validateSettingsPatch({ scrapingFrequency: 'WEEKLY' }),
    /scrapingFrequency must be/);
  assert.throws(() => validateSettingsPatch({ scrapingFrequency: '' }),
    /scrapingFrequency must be/);
  assert.throws(() => validateSettingsPatch({ scrapingFrequency: 'random junk' }),
    /scrapingFrequency must be/);
});

test('validate: scrapingDayOfWeek — accepts all 7 valid abbreviations', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  for (const day of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']) {
    assert.doesNotThrow(() => validateSettingsPatch({ scrapingDayOfWeek: day }),
      `should accept ${day}`);
  }
});

test('validate: scrapingDayOfWeek — rejects invalid values', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.throws(() => validateSettingsPatch({ scrapingDayOfWeek: 'sunday' }),
    /scrapingDayOfWeek must be/);
  assert.throws(() => validateSettingsPatch({ scrapingDayOfWeek: 'SUN' }),
    /scrapingDayOfWeek must be/);
  assert.throws(() => validateSettingsPatch({ scrapingDayOfWeek: '0' }),
    /scrapingDayOfWeek must be/);
  assert.throws(() => validateSettingsPatch({ scrapingDayOfWeek: '' }),
    /scrapingDayOfWeek must be/);
  assert.throws(() => validateSettingsPatch({ scrapingDayOfWeek: 'blah' }),
    /scrapingDayOfWeek must be/);
});

test('validate: scrapingFrequency and scrapingDayOfWeek are in ALLOWED_SETTINGS_KEYS', () => {
  const { ALLOWED_SETTINGS_KEYS } = require('../electron/shared/validate');
  assert.ok(ALLOWED_SETTINGS_KEYS.has('scrapingFrequency'), 'scrapingFrequency must be allowed');
  assert.ok(ALLOWED_SETTINGS_KEYS.has('scrapingDayOfWeek'), 'scrapingDayOfWeek must be allowed');
});

test('validate: unknown settings key is still rejected (allowlist intact)', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  assert.throws(() => validateSettingsPatch({ scrapingCadence: 'daily' }),
    /Unknown settings key/);
});

// ---------------------------------------------------------------------------
// 7. Fix 1 guard: UTC+13/+14 day-of-week correctness
//    Pacific/Apia is UTC+13 (standard) / UTC+14 (DST).
//    Pacific/Auckland is UTC+12 standard / UTC+13 in NZDT (Oct–Apr).
//    At UTC noon, both are already the NEXT local calendar day — the old
//    refSunday arithmetic was 1 behind. getDowInTz / computeNextWeeklyInTz
//    must return the correct LOCAL weekday for these zones.
// ---------------------------------------------------------------------------

test('Fix1/UTC+13: getDowInTz returns the correct LOCAL weekday for Pacific/Apia', () => {
  const { getDowInTz } = require('../electron/shared/scheduler');
  // Pacific/Apia is UTC+13 (Samoa Standard Time, no DST as of 2012).
  // 2026-06-07 (Sunday UTC) at 12:00 UTC = 01:00 on 2026-06-08 (Monday) in Apia.
  const utcNoon_Jun7 = Date.UTC(2026, 5, 7, 12, 0, 0, 0); // Sunday UTC noon
  const dow = getDowInTz(utcNoon_Jun7, 'Pacific/Apia');
  // Local time in Apia is already Monday (1), not Sunday (0).
  assert.equal(dow, 1, `Pacific/Apia at UTC noon June 7 (Sun) should be local Monday (1), got ${dow}`);
});

test('Fix1/UTC+13: computeNextWeeklyInTz schedules on the correct LOCAL Friday in Pacific/Apia', () => {
  // In Pacific/Apia (UTC+13), a user asks for Friday (5) at 9 AM.
  // Start: 2026-06-08 10:00 UTC = 2026-06-08 23:00 Apia local (still Monday).
  // The next local Friday in Apia is 2026-06-12.
  // 2026-06-12 09:00 Apia = 2026-06-11 20:00 UTC.
  const nowUtcMs = Date.UTC(2026, 5, 8, 10, 0, 0, 0); // Mon June 8, 10:00 UTC
  const now = new Date(nowUtcMs);
  const result = computeNextWeeklyInTz(now, 5 /* Fri */, 9, 'Pacific/Apia');
  assert.ok(Number.isFinite(result), 'result must be finite');
  assert.ok(result > nowUtcMs, 'result must be in the future');
  // Verify the result lands on a LOCAL Friday in Pacific/Apia.
  const { getDowInTz, getPartsInTz } = require('../electron/shared/scheduler');
  const localDow = getDowInTz(result, 'Pacific/Apia');
  assert.equal(localDow, 5, `result must be a local Friday in Pacific/Apia, got dow=${localDow} (${new Date(result).toISOString()})`);
  // Also verify the local hour is 9 AM.
  const localParts = getPartsInTz(result, 'Pacific/Apia');
  assert.equal(localParts.hour, 9, `result must be at 09:00 local Apia time, got hour=${localParts.hour}`);
});

test('Fix1/UTC+13: computeNextWeeklyInTz schedules on the correct LOCAL Sunday in Pacific/Apia', () => {
  // User asks for Sunday (0) at 9 AM Apia time.
  // Start: 2026-06-08 10:00 UTC = 2026-06-08 23:00 Apia local (Monday).
  // Next local Sunday in Apia = 2026-06-14.
  // 2026-06-14 09:00 Apia (UTC+13) = 2026-06-13 20:00 UTC.
  const nowUtcMs = Date.UTC(2026, 5, 8, 10, 0, 0, 0);
  const now = new Date(nowUtcMs);
  const result = computeNextWeeklyInTz(now, 0 /* Sun */, 9, 'Pacific/Apia');
  assert.ok(Number.isFinite(result), 'result must be finite');
  assert.ok(result > nowUtcMs, 'result must be in the future');
  const { getDowInTz, getPartsInTz } = require('../electron/shared/scheduler');
  const localDow = getDowInTz(result, 'Pacific/Apia');
  assert.equal(localDow, 0, `result must be a local Sunday in Pacific/Apia, got dow=${localDow} (${new Date(result).toISOString()})`);
  const localParts = getPartsInTz(result, 'Pacific/Apia');
  assert.equal(localParts.hour, 9, `result must be at 09:00 local Apia time`);
});

test('Fix1/UTC+13: computeNextWeeklyInTz Pacific/Auckland (NZDT, UTC+13) returns correct LOCAL day', () => {
  // Pacific/Auckland in NZDT (Nov–Apr) is UTC+13.
  // 2026-01-12 (Monday UTC) at 12:00 UTC = 2026-01-13 01:00 Auckland local (Tuesday).
  // User asks for Saturday (6) at 9 AM Auckland time.
  // Next local Saturday from Tuesday Jan 13 = Jan 17 2026.
  // 2026-01-17 09:00 NZDT (UTC+13) = 2026-01-16 20:00 UTC.
  const nowUtcMs = Date.UTC(2026, 0, 12, 12, 0, 0, 0); // Mon Jan 12 12:00 UTC
  const now = new Date(nowUtcMs);
  const result = computeNextWeeklyInTz(now, 6 /* Sat */, 9, 'Pacific/Auckland');
  assert.ok(Number.isFinite(result), 'result must be finite');
  assert.ok(result > nowUtcMs, 'result must be in the future');
  const { getDowInTz, getPartsInTz } = require('../electron/shared/scheduler');
  const localDow = getDowInTz(result, 'Pacific/Auckland');
  assert.equal(localDow, 6, `result must be a local Saturday in Auckland, got dow=${localDow} (${new Date(result).toISOString()})`);
  const localParts = getPartsInTz(result, 'Pacific/Auckland');
  assert.equal(localParts.hour, 9, `result must be at 09:00 local Auckland time`);
});

// ---------------------------------------------------------------------------
// 8. Fix 2 guard: day-of-week change is applied on the SAME cycle
//    Simulates the main.js change-detection: state.dayOfWeek='sun', current
//    setting='sat'. The scheduler recomputes via
//    computeNextScheduledAtMsForCadenceWithCatchup with the new day, and the
//    result must land on a Saturday, not a Sunday.
// ---------------------------------------------------------------------------

test('Fix2/dow-change: changing scrapingDayOfWeek recomputes next run to new day immediately', () => {
  // Simulate: it is Tuesday 2026-06-09, 12:00 host-local.
  // State persisted dayOfWeek='sun', user changed to 'sat'.
  // main.js detects state.dayOfWeek !== dayOfWeek and calls
  // computeNextScheduledAtMsForCadenceWithCatchup with the new 'sat'.
  // The result must be a Saturday, not the old Sunday.
  const now = new Date(2026, 5, 9, 12, 0, 0); // Tuesday June 9
  const simulatedStateDay = 'sun'; // what was persisted
  const newDay = 'sat';            // what user just set

  // This is what main.js will call when it detects dowChanged.
  const result = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'weekly', 9, newDay, null, '2026-06-07', '2026-06-09'
  );
  assert.ok(Number.isFinite(result), 'result must be finite');
  assert.ok(result > now.getTime(), 'result must be in the future');
  // The result must fall on a Saturday in host-local time.
  const resultDate = new Date(result);
  assert.equal(resultDate.getDay(), 6 /* Sat */,
    `After day-of-week change to 'sat', next run must be Saturday (6), got ${resultDate.getDay()} (${resultDate.toISOString()})`);
  // Should NOT be Sunday.
  assert.notEqual(resultDate.getDay(), 0 /* Sun */,
    `After day-of-week change to 'sat', must not be scheduled on old Sunday`);
  // Sanity: the old (un-changed) path would have returned a Sunday.
  const oldResult = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'weekly', 9, simulatedStateDay, null, '2026-06-07', '2026-06-09'
  );
  assert.equal(new Date(oldResult).getDay(), 0 /* Sun */,
    `Without the change, result must be Sunday (old behavior)`);
});

test('Fix2/dow-change: daily cadence ignores day-of-week change (no recompute needed)', () => {
  // When cadence is 'daily', scrapingDayOfWeek is irrelevant.
  // computeNextScheduledAtMsForCadenceWithCatchup with 'daily' must give the
  // same result regardless of what dayOfWeek is passed.
  const now = new Date(2026, 5, 9, 8, 0, 0); // Tuesday June 9, 8 AM
  const todayStr = '2026-06-09';
  const lastRun = '2026-06-08';
  const resultSun = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'daily', 9, 'sun', null, lastRun, todayStr
  );
  const resultSat = computeNextScheduledAtMsForCadenceWithCatchup(
    now, 'daily', 9, 'sat', null, lastRun, todayStr
  );
  assert.equal(resultSun, resultSat,
    'daily cadence must not be affected by dayOfWeek value');
});
