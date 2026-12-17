'use strict';

/**
 * Compute the next wall-clock `hour:00` after `now`, in local time.
 * If `now` is at or past today's window, returns tomorrow at hour:00.
 * Uses the local Date constructor so DST transitions land on the intended
 * wall-clock hour (never use 24 h arithmetic — it drifts one hour across DST).
 */
function computeNextScheduledAtMs(now, hour) {
  const todayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0);
  if (now.getTime() < todayAt.getTime()) return todayAt.getTime();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, 0, 0, 0);
  return tomorrow.getTime();
}

/**
 * Like computeNextScheduledAtMs, but returns `now.getTime()` immediately when
 * today's scheduled window has already passed AND today has not been scraped.
 * Used on cold-boot seed, clock-jump recompute, timezone-change recompute, and
 * the poisoned-state heal pass so we never silently skip a day.
 *
 * @param {Date}        now
 * @param {number}      hour        — 0-23
 * @param {string|null} lastRunDate — 'YYYY-MM-DD' of last successful run, or null
 * @param {string}      todayStr    — 'YYYY-MM-DD' for today
 */
function computeNextScheduledAtMsWithCatchup(now, hour, lastRunDate, todayStr) {
  const todayAtMs = new Date(
    now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0
  ).getTime();
  if (now.getTime() >= todayAtMs && lastRunDate !== todayStr) return now.getTime();
  return computeNextScheduledAtMs(now, hour);
}

// ---------------------------------------------------------------------------
// IANA-tz helper (used by the cadence scheduler for workspaceTimezone)
// ---------------------------------------------------------------------------

const DAY_ABBR_TO_NUMBER = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

// Short weekday names as returned by Intl in 'en-US' locale → 0-based index.
const INTL_SHORT_WEEKDAY_TO_DOW = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

/**
 * Return the day-of-week (0=Sun…6=Sat) for a UTC ms instant in the given
 * IANA timezone, using Intl.DateTimeFormat so it is correct for ALL zones
 * including UTC+13/+14 (e.g. Pacific/Apia, Pacific/Auckland in NZDT) where
 * UTC noon may be the NEXT calendar day locally.
 */
function getDowInTz(utcMs, tz) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const weekdayPart = parts.find((p) => p.type === 'weekday');
  if (!weekdayPart) return 0;
  const n = INTL_SHORT_WEEKDAY_TO_DOW[weekdayPart.value];
  return typeof n === 'number' ? n : 0;
}

/**
 * Parse scrapingDayOfWeek ('sun'|'mon'|...'sat') to a JS day number (0=Sun).
 * Returns 0 (Sunday) on any bad input — matching the default.
 */
function parseDayOfWeek(raw) {
  if (typeof raw !== 'string') return 0;
  const n = DAY_ABBR_TO_NUMBER[raw.toLowerCase().trim().slice(0, 3)];
  return typeof n === 'number' ? n : 0;
}

/**
 * Given a UTC ms instant, return the local-time parts {year,month0,day,hour}
 * in the target IANA timezone, using Intl.DateTimeFormat.formatToParts.
 *
 * month0 is 0-indexed (January = 0) to match JS Date conventions.
 */
function getPartsInTz(utcMs, tz) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const get = (type) => {
    const p = parts.find((x) => x.type === type);
    return p ? Number(p.value) : 0;
  };
  // hour12: false gives 0–23; the formatToParts hour can return 24 for midnight
  // on some engines — normalise it.
  const h = get('hour') % 24;
  return {
    year: get('year'),
    month0: get('month') - 1,
    day: get('day'),
    hour: h,
  };
}

// ---------------------------------------------------------------------------
// Zone arithmetic (round 3 rewrite). The old code estimated the day offset as
// "months × 30" and stepped to tomorrow with "now + 25 h", so month ends, year
// ends and late hours landed on the wrong day (a Jan 1 occurrence came back as
// Dec 23; after 23:00 "tomorrow" skipped a day). Now:
//   · calendar days are stepped with Date.UTC(y, m, d + n) (normalises months,
//     years and leap days);
//   · a zone's wall clock is turned into an instant from the zone's real UTC
//     offset at that instant, checked against both offsets around it, so DST
//     changes in either direction are exact. A wall time that does not exist
//     (spring forward) moves forward by the gap (02:00 → 03:00, like JS Date
//     for the host zone); one that occurs twice (fall back) takes the first.
// ---------------------------------------------------------------------------

const _offsetFmtCache = new Map();
function _offsetFmt(tz) {
  let f = _offsetFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    _offsetFmtCache.set(tz, f);
  }
  return f;
}

/** The zone's wall clock at `utcMs`, as a UTC-epoch number (ms), whole seconds. */
function _wallMsAt(utcMs, tz) {
  const parts = _offsetFmt(tz).formatToParts(new Date(utcMs));
  const get = (type) => {
    const p = parts.find((x) => x.type === type);
    return p ? Number(p.value) : 0;
  };
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
}

/** The zone's UTC offset (ms, east positive) in effect at `utcMs`. */
const _offsetCache = new Map();
function _offsetAt(utcMs, tz) {
  const whole = Math.floor(utcMs / 1000) * 1000;
  const key = `${tz}|${whole}`;
  const hit = _offsetCache.get(key);
  if (hit !== undefined) return hit;
  const off = _wallMsAt(whole, tz) - whole;
  if (_offsetCache.size > 4096) _offsetCache.clear();
  _offsetCache.set(key, off);
  return off;
}

/** The zone's local calendar date at `utcMs` → { year, month0, day, dow }. */
function _localYmdInTz(utcMs, tz) {
  const w = new Date(_wallMsAt(utcMs, tz));
  return { year: w.getUTCFullYear(), month0: w.getUTCMonth(), day: w.getUTCDate(), dow: w.getUTCDay() };
}

/** { year, month0, day, dow } of the calendar date `n` days after the given one. */
function _addDays(year, month0, day, n) {
  const d = new Date(Date.UTC(year, month0, day + n));
  return { year: d.getUTCFullYear(), month0: d.getUTCMonth(), day: d.getUTCDate(), dow: d.getUTCDay() };
}

/**
 * The instant at which the wall clock in `tz` reads (year, month0, day,
 * targetHour:00). Exact across month and year ends, leap days and DST changes
 * in both directions; a non-existent wall time moves forward by the gap, a
 * repeated one takes the first occurrence. Never throws for a valid zone.
 */
function localWallClockToUtcMs(year, month0, day, targetHour, tz) {
  const wall = Date.UTC(year, month0, day, targetHour, 0, 0, 0);
  // Every offset in effect within a day and a half either side (a DST change
  // is never closer to another than that).
  const offsets = new Set();
  for (const k of [-36, -12, 0, 12, 36]) offsets.add(_offsetAt(wall + k * 3600000, tz));
  const solutions = [];
  for (const off of offsets) {
    const utc = wall - off;
    if (_offsetAt(utc, tz) === off) solutions.push(utc);
  }
  if (solutions.length) return Math.min(...solutions);
  // A gap (clocks went forward): read the wall time with the offset from
  // before the change, which lands just as far past the change.
  return wall - Math.min(...offsets);
}

/** The next weekly occurrence (`targetDay` 0=Sun, `hour`) in `tz` strictly after `now`. */
function computeNextWeeklyInTz(now, targetDay, hour, tz) {
  const nowMs = now.getTime();
  const t = _localYmdInTz(nowMs, tz);
  for (let k = 0; k <= 14; k++) {
    const d = _addDays(t.year, t.month0, t.day, k);
    if (d.dow !== targetDay) continue;
    const utcMs = localWallClockToUtcMs(d.year, d.month0, d.day, hour, tz);
    if (utcMs > nowMs) return utcMs;
  }
  return computeNextWeeklyHostLocal(now, targetDay, hour);
}

/**
 * Host-local weekly fallback: next occurrence of targetDay at hour in local time.
 * Uses the same DST-safe local-Date constructor pattern as computeNextScheduledAtMs.
 *
 * This is also used when workspaceTimezone is not provided (display-only) or
 * when the Intl path is unavailable.
 */
function computeNextWeeklyHostLocal(now, targetDay, hour) {
  const todayDow = now.getDay(); // 0=Sun
  let daysUntilTarget = ((targetDay - todayDow) + 7) % 7;

  // Build the candidate date in host-local time.
  const candidateDate = new Date(
    now.getFullYear(), now.getMonth(), now.getDate() + daysUntilTarget, hour, 0, 0, 0
  );

  // If the candidate is now or in the past (same weekday but hour already passed,
  // OR daysUntilTarget=0 meaning today), advance by 7 days.
  if (candidateDate.getTime() <= now.getTime()) {
    return new Date(
      now.getFullYear(), now.getMonth(), now.getDate() + daysUntilTarget + 7, hour, 0, 0, 0
    ).getTime();
  }

  return candidateDate.getTime();
}

// ---------------------------------------------------------------------------
// Primary cadence dispatcher
// ---------------------------------------------------------------------------

/**
 * Compute the next auto-scrape UTC ms for the configured cadence.
 *
 * cadence  = 'daily'  → existing daily-at-hour behavior (host-local if no tz,
 *                        or IANA-tz-aware when tz is provided).
 *            'weekly' → next occurrence of dayOfWeek at hour. Default: Sunday.
 *                        Uses IANA tz when provided and valid; host-local otherwise.
 *            'manual' → returns Infinity (scheduler never auto-fires).
 *
 * Default cadence is 'weekly' (aligning with the long-standing UI promise of
 * "weekly · Sundays" — the backend was daily but the UI always said weekly).
 *
 * dayOfWeek: 'sun'|'mon'|'tue'|'wed'|'thu'|'fri'|'sat' (or 0–6 number).
 * tz:        IANA timezone string, or empty/null for host-local.
 *
 * @param {Date}          now
 * @param {string}        cadence     — 'daily'|'weekly'|'manual'
 * @param {number}        hour        — 0-23, already clamped by main.js
 * @param {string|number} dayOfWeek   — see above (only used for 'weekly')
 * @param {string|null}   tz          — IANA timezone (empty = host-local)
 * @returns {number}  UTC ms, or Infinity for 'manual'
 */
function computeNextScheduledAtMsForCadence(now, cadence, hour, dayOfWeek, tz) {
  if (cadence === 'manual') return Infinity;

  const useTz = typeof tz === 'string' && tz.trim().length > 0 ? tz.trim() : null;

  if (cadence === 'daily') {
    if (useTz) {
      return _nextDailyInTz(now, hour, useTz);
    }
    // Host-local daily — existing behavior.
    return computeNextScheduledAtMs(now, hour);
  }

  // cadence === 'weekly' (or any unrecognised value — default to weekly)
  const targetDay = typeof dayOfWeek === 'number'
    ? ((dayOfWeek % 7) + 7) % 7
    : parseDayOfWeek(dayOfWeek);

  if (useTz) {
    try {
      return computeNextWeeklyInTz(now, targetDay, hour, useTz);
    } catch (_) {
      // Intl path unavailable or invalid tz — fall back to host-local.
      return computeNextWeeklyHostLocal(now, targetDay, hour);
    }
  }

  return computeNextWeeklyHostLocal(now, targetDay, hour);
}

/**
 * Like computeNextScheduledAtMsForCadence but with catch-up semantics for the
 * daily cadence (mirrors computeNextScheduledAtMsWithCatchup).
 *
 * For weekly cadence: if the scheduler was idle for more than 7 days (missed a
 * week), return now immediately so the run fires on the next tick. For daily:
 * same catch-up as the existing function.
 *
 * @param {Date}          now
 * @param {string}        cadence
 * @param {number}        hour
 * @param {string|number} dayOfWeek
 * @param {string|null}   tz
 * @param {string|null}   lastRunDate — 'YYYY-MM-DD'
 * @param {string}        todayStr    — 'YYYY-MM-DD'
 * @param {{lastRunMs?:number, notBeforeMs?:number}} [opts]
 * @returns {number}  UTC ms, or Infinity for 'manual'
 */
function computeNextScheduledAtMsForCadenceWithCatchup(now, cadence, hour, dayOfWeek, tz, lastRunDate, todayStr, opts = {}) {
  if (cadence === 'manual') return Infinity;
  const nowMs = now.getTime();
  // Round 3: `lastRunMs` (the completion time of the last COMPLETED sweep)
  // decides "was this occurrence already swept?" by time, not by date: a
  // catch-up that ran before the hour on the occurrence day did not sweep that
  // day's period (the date test said it had, and a sleep then dropped it).
  // `notBeforeMs` (the moment the schedule was last changed) keeps an
  // occurrence of the NEW grid that fell before the change from counting as
  // missed (a day-of-week change otherwise fired an extra sweep at once).
  // Either may be absent; the owed-plan check in main.js still settles a due
  // tick that owes nothing, so firing can never sweep a period twice.
  const lastRunMs = opts && Number.isFinite(opts.lastRunMs) ? opts.lastRunMs : null;
  const notBeforeMs = opts && Number.isFinite(opts.notBeforeMs) ? opts.notBeforeMs : null;
  const useTz = typeof tz === 'string' && tz.trim().length > 0 ? tz.trim() : null;

  if (cadence === 'daily') {
    // Only today's occurrence is caught up (as before): before today's hour
    // the next occurrence is simply today's.
    const todayAtMs = useTz
      ? _nextDailyInTzFromMidnight(now, hour, useTz)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0).getTime();
    const swept = lastRunMs !== null ? lastRunMs >= todayAtMs : lastRunDate === todayStr;
    const beforeChange = notBeforeMs !== null && todayAtMs <= notBeforeMs;
    if (nowMs >= todayAtMs && !swept && !beforeChange) return nowMs;
    return computeNextScheduledAtMsForCadence(now, 'daily', hour, null, tz);
  }

  // Weekly: fire now when the latest occurrence at or before now was not swept
  // (it is after the last completed sweep — by time when known, else on a
  // later local day than lastRunDate) and not before the last schedule change.
  // No last run at all → no catch-up (as before).
  if (lastRunDate || lastRunMs !== null) {
    const latest = _latestOccurrenceAtOrBefore(nowMs, 'weekly', hour, dayOfWeek, tz);
    if (latest !== null) {
      const missed = lastRunMs !== null ? latest > lastRunMs : _localDateStr(latest) > String(lastRunDate);
      if (missed && (notBeforeMs === null || latest > notBeforeMs)) return nowMs;
    }
  }
  return computeNextScheduledAtMsForCadence(now, 'weekly', hour, dayOfWeek, tz);
}

/** Host-local 'YYYY-MM-DD' of an instant (the format of lastRunDate). */
function _localDateStr(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The latest scheduled occurrence at or before `nowMs`, or null. */
function _latestOccurrenceAtOrBefore(nowMs, cadence, hour, dayOfWeek, tz) {
  const span = cadence === 'daily' ? 3 * 86400000 : 9 * 86400000;
  let latest = null;
  let c = computeNextScheduledAtMsForCadence(new Date(nowMs - span), cadence, hour, dayOfWeek, tz);
  for (let i = 0; i < 16 && Number.isFinite(c) && c <= nowMs; i++) {
    latest = c;
    const n = computeNextScheduledAtMsForCadence(new Date(c), cadence, hour, dayOfWeek, tz);
    if (!(n > c)) break;
    c = n;
  }
  return latest;
}

// ---------------------------------------------------------------------------
// Private TZ-aware daily helpers
// ---------------------------------------------------------------------------

/** The instant of today's `hour:00` in `tz` (today = the zone's local date at `now`). */
function _nextDailyInTzFromMidnight(now, hour, tz) {
  const t = _localYmdInTz(now.getTime(), tz);
  return localWallClockToUtcMs(t.year, t.month0, t.day, hour, tz);
}

/** The next daily `hour:00` in `tz` strictly after `now`. */
function _nextDailyInTz(now, hour, tz) {
  const nowMs = now.getTime();
  const t = _localYmdInTz(nowMs, tz);
  for (let k = 0; k <= 2; k++) {
    const d = _addDays(t.year, t.month0, t.day, k);
    const utcMs = localWallClockToUtcMs(d.year, d.month0, d.day, hour, tz);
    if (utcMs > nowMs) return utcMs;
  }
  return computeNextScheduledAtMs(now, hour);
}

module.exports = {
  computeNextScheduledAtMs,
  computeNextScheduledAtMsWithCatchup,
  computeNextScheduledAtMsForCadence,
  computeNextScheduledAtMsForCadenceWithCatchup,
  // Exported for testing:
  parseDayOfWeek,
  computeNextWeeklyHostLocal,
  computeNextWeeklyInTz,
  getPartsInTz,
  getDowInTz,
  localWallClockToUtcMs,
};
