'use strict';

/**
 * UTC-only calendar primitives.
 *
 * DETERMINISM CONTRACT
 * --------------------
 * Two machines analysing the same data must place every event in the same day
 * and the same week. That rules out three things absolutely:
 *
 *   1. WALL-CLOCK READS. Nothing here asks the host what time it is. A function
 *      that consults the current instant is not a function of its inputs, so
 *      the same input can produce different output on a second machine (or the
 *      same machine a second later). Callers that need "today" must obtain it
 *      once, upstream, and pass the resulting ISO string in.
 *   2. LOCAL TIME ZONES. Every computation is UTC. Local-time bucketing makes
 *      the day boundary a property of the machine's TZ database, which differs
 *      by OS version and by user setting. Because UTC has no daylight-saving
 *      transitions, every UTC day is exactly 86400000 ms and the epoch
 *      arithmetic below is exact.
 *   3. LOCALE-SENSITIVE FORMATTING OR COLLATION. Locale data ships with the
 *      ICU build, which differs between Node builds and between Intel and Apple
 *      Silicon distributions. All output here is a fixed 'YYYY-MM-DD' string
 *      assembled by hand.
 *
 * These bans are mechanically checked by scripts/lint-determinism.mjs.
 *
 * WHY 'YYYY-MM-DD' MONDAY KEYS AND NOT ISO WEEK NUMBERS
 * -----------------------------------------------------
 * There are no ISO week numbers and no week-year arithmetic anywhere in this
 * module, deliberately. The main repo carries a live bug of exactly that shape:
 * cohort-trajectories-read-model.js labels a week by pairing the CALENDAR year
 * of some day in the week with an ISO WEEK NUMBER, so the week beginning
 * 2025-12-29 -- which is ISO week 2026-W01, because ISO 8601 assigns a week to
 * the year containing its Thursday -- is emitted as "2025-W01". That collides
 * with the genuine 2025-W01 (the week of 2024-12-30) and silently merges two
 * cohorts a year apart.
 *
 * The bug is not a coding slip that better review would have caught; it is
 * inherent to a key format that carries two independent fields which must be
 * derived from each other. The fix chosen here is to make the bug
 * INEXPRESSIBLE: a week is identified by the calendar date of its Monday. That
 * key is a plain day, derived from the day it is asked about by pure
 * subtraction, with no year field to get wrong, no 52-vs-53-week table, and no
 * Thursday rule. Sorting the keys as strings also sorts them chronologically,
 * which ISO week labels do not.
 */

/**
 * Strict ISO-8601 shape accepted by dayKey.
 *
 * Accepted:  YYYY-MM-DD
 *            YYYY-MM-DD hh:mm            (T or a single space separator)
 *            YYYY-MM-DDThh:mm:ss
 *            YYYY-MM-DDThh:mm:ss.fff     (any number of fractional digits)
 *            ...each optionally suffixed with 'Z' or '+00:00'
 *
 * Rejected by construction: every non-zero UTC offset, bare years, two-digit
 * years, ordinal and week dates, and every human or US-style rendering.
 */
const STRICT_ISO =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|\+00:00)?)?$/;

const MS_PER_DAY = 86400000;

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

function pad4(n) {
  if (n >= 1000) return String(n);
  if (n >= 100) return `0${n}`;
  if (n >= 10) return `00${n}`;
  return `000${n}`;
}

/**
 * Epoch milliseconds for a UTC civil date, with the two-digit-year trap closed.
 *
 * Date.UTC maps year arguments 0..99 into 1900..1999 for legacy reasons, so
 * Date.UTC(26, 0, 1) is 1926, not 0026. The strict pattern above admits
 * four-digit years such as '0026', so that remapping is reachable and is
 * corrected explicitly here rather than left as a latent surprise.
 *
 * @returns {number} epoch ms at 00:00:00.000Z of the given civil date
 */
function utcEpochMs(year, month, day) {
  const ms = Date.UTC(year, month - 1, day);
  if (year >= 0 && year <= 99) {
    const shifted = new Date(ms);
    shifted.setUTCFullYear(year);
    return shifted.getTime();
  }
  return ms;
}

/**
 * Normalise an ISO-ish timestamp to its UTC day key.
 *
 * Behaviour is total and silent: any input that is not exactly one of the
 * accepted shapes, or that names a civil date which does not exist, returns
 * null. It never throws and it NEVER GUESSES. Guessing is the failure mode
 * being designed out -- a parser that falls back to the platform Date
 * constructor will happily accept 'Sep 22, 2025' and 'a year ago' on one
 * machine and produce a different answer (or Invalid Date) on another, and a
 * parser that accepts a non-zero UTC offset silently moves events across the
 * day boundary depending on where the string was produced.
 *
 * A non-zero offset is rejected rather than converted, on purpose. Converting
 * would be arithmetically easy but would mean the engine accepts inputs whose
 * day assignment depends on a field the rest of the pipeline does not carry;
 * the ingestion layer is responsible for normalising to UTC before this point,
 * and a rejection here surfaces that omission instead of hiding it.
 *
 * @param {unknown} isoString
 * @returns {string|null} 'YYYY-MM-DD' in UTC, or null
 */
function dayKey(isoString) {
  if (typeof isoString !== 'string') return null;
  if (!STRICT_ISO.test(isoString)) return null;

  const year = Number(isoString.slice(0, 4));
  const month = Number(isoString.slice(5, 7));
  const day = Number(isoString.slice(8, 10));

  // Reject impossible civil dates (month 00 or 13, day 00, 2026-02-30, and the
  // non-leap 29 February) by round-tripping through the epoch and requiring the
  // decomposed components to match what was asked for.
  const ms = utcEpochMs(year, month, day);
  if (!Number.isFinite(ms)) return null;
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() + 1 !== month ||
    back.getUTCDate() !== day
  ) {
    return null;
  }

  // Reject out-of-range clock fields. The pattern only constrains digit counts,
  // so '2026-08-13T99:99' would otherwise pass. The time is discarded after
  // validation -- it cannot change the UTC day -- but accepting a nonsensical
  // time would mean accepting a corrupt record.
  if (isoString.length > 10) {
    const hh = Number(isoString.slice(11, 13));
    const mm = Number(isoString.slice(14, 16));
    if (hh > 23 || mm > 59) return null;
    if (isoString.length > 16 && isoString[16] === ':') {
      const ss = Number(isoString.slice(17, 19));
      if (ss > 59) return null;
    }
  }

  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Epoch ms for a validated day key. Returns null for anything dayKey rejects.
 * @param {unknown} value
 * @returns {number|null}
 */
function epochMsOfDay(value) {
  const key = dayKey(value);
  if (key === null) return null;
  return utcEpochMs(Number(key.slice(0, 4)), Number(key.slice(5, 7)), Number(key.slice(8, 10)));
}

/**
 * Render epoch ms as a day key, or null if it falls outside the four-digit-year
 * window the strict pattern can express. Keeping the codomain equal to the
 * domain means every value this module returns can be fed back into it.
 */
function keyFromEpochMs(ms) {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  return `${pad4(year)}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/**
 * The UTC Monday that opens the week containing the given day.
 *
 * Returns a plain day key, not a week label. A Monday maps to itself.
 *
 * Derivation: getUTCDay yields 0 for Sunday through 6 for Saturday, so
 * (dayOfWeek + 6) % 7 yields 0 for Monday through 6 for Sunday -- the number of
 * days to step back. Subtraction is exact because every UTC day is exactly
 * 86400000 ms; there is no daylight-saving transition to shorten or lengthen a
 * day, which is why this arithmetic would be unsafe in local time and is safe
 * here.
 *
 * @param {unknown} dayKeyStr
 * @returns {string|null} 'YYYY-MM-DD' of the Monday, or null
 */
function weekStart(dayKeyStr) {
  const ms = epochMsOfDay(dayKeyStr);
  if (ms === null) return null;
  const dayOfWeek = new Date(ms).getUTCDay();
  const backOff = (dayOfWeek + 6) % 7;
  return keyFromEpochMs(ms - backOff * MS_PER_DAY);
}

/**
 * Shift a day key by a whole number of days (negative shifts backwards).
 *
 * @param {unknown} dayKeyStr
 * @param {number} n whole number of days
 * @returns {string|null} shifted day key, or null on invalid input
 */
function addDays(dayKeyStr, n) {
  const ms = epochMsOfDay(dayKeyStr);
  if (ms === null) return null;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) return null;
  const shifted = ms + n * MS_PER_DAY;
  if (!Number.isFinite(shifted) || !Number.isSafeInteger(shifted)) return null;
  return keyFromEpochMs(shifted);
}

/**
 * Whole days from b to a, so that addDays(b, diffDays(a, b)) === a.
 *
 * Exact for the same reason weekStart is: both operands are midnight UTC, and
 * the gap between two UTC midnights is always an exact multiple of 86400000 ms.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {number|null} a - b in days, or null on invalid input
 */
function diffDays(a, b) {
  const msA = epochMsOfDay(a);
  const msB = epochMsOfDay(b);
  if (msA === null || msB === null) return null;
  return (msA - msB) / MS_PER_DAY;
}

module.exports = {
  dayKey,
  weekStart,
  addDays,
  diffDays,
};
