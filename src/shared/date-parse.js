// Canonical Facebook + relative-date parser. Replaces the duplicated
// implementations in electron/store.js (_parseLegacyFbDate) and
// src/scrapers/facebook.js (parseFacebookDate).
//
// Enforces the "never future-date" rule:
//   - Relative strings ("3 days ago") clamp to `referenceDate` if computed
//     delta would land past it (e.g. negative amounts, clock skew).
//   - Full dates with a 4-digit year that parse as future → null (treated as
//     parse error; callers should fall back to chronology-from-neighbors).
//   - Month-day strings without year ("Apr 2") assume current year; if that
//     lands in the future (e.g. January now, parsing "Dec 15"), roll back one
//     year instead of fabricating a future timestamp.

const FB_PRIVACY_SUFFIX_RE = /,\s*(public|friends?|private|custom|only\s+me)\s*$/i;
const RELATIVE_RE = /^(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago$/i;
// Compact relative: "3d", "5h", "2w", "3m" (minutes), "1s", "3 d", "5 hr", "2 wk"
const COMPACT_RE = /^(\d+)\s*([smhdw])(?:ec|in|r|ay|eek)?s?\s*(?:ago)?$/i;
const COMPACT_UNIT_MAP = {
  s: 'second',
  m: 'minute',
  h: 'hour',
  d: 'day',
  w: 'week',
};
const YEAR_SUFFIX_RE = /,\s*\d{4}$/;

const REL_MS = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
  month: 2_592_000_000,   // approx 30d
  year: 31_536_000_000,   // approx 365d
};

// Clock-skew tolerance: treat "up to 60s into the future" as now, not an error.
const FUTURE_TOLERANCE_MS = 60_000;

// DST transitions can cause a "1 day ago" computation to land up to an hour
// past the reference (subtracting 24h in UTC across a spring-forward). Widen
// the tolerance when the reference and parsed timestamps straddle an offset
// change so legitimately past dates don't get rejected as "future".
function _isFuture(d, referenceMs) {
  const diff = d.getTime() - referenceMs;
  if (diff <= FUTURE_TOLERANCE_MS) return false;
  const ref = new Date(referenceMs);
  const offsetDelta = Math.abs(d.getTimezoneOffset() - ref.getTimezoneOffset());
  if (offsetDelta > 0) {
    // Offset differs between parsed and reference → likely a DST straddle.
    // Allow up to |offsetDelta| + base tolerance before declaring "future".
    const slack = offsetDelta * 60_000 + FUTURE_TOLERANCE_MS;
    return diff > slack;
  }
  return true;
}

/**
 * Parse a Facebook-style / relative date string.
 * @param {string} raw - the user-facing date text from the DOM / payload.
 * @param {object} [opts]
 * @param {Date}   [opts.referenceDate=new Date()] - anchor for "X ago" + rollback.
 * @returns {Date|null}
 */
function parseDateString(raw, opts) {
  if (!raw || typeof raw !== 'string') return null;
  const referenceDate = (opts && opts.referenceDate instanceof Date) ? opts.referenceDate : new Date();
  const refMs = referenceDate.getTime();

  const cleaned = raw.replace(FB_PRIVACY_SUFFIX_RE, '').trim();
  if (!cleaned) return null;

  // 1. Relative: "3 days ago"
  const rel = cleaned.match(RELATIVE_RE);
  if (rel) {
    const amount = parseInt(rel[1], 10);
    const unit = rel[2].toLowerCase();
    if (!Number.isFinite(amount) || amount < 0) return null;
    if (unit === 'month' || unit === 'year') {
      const d = new Date(referenceDate);
      if (unit === 'month') d.setMonth(d.getMonth() - amount);
      else d.setFullYear(d.getFullYear() - amount);
      return _isFuture(d, refMs) ? new Date(refMs) : d;
    }
    const msPerUnit = REL_MS[unit];
    if (!msPerUnit) return null;
    const parsed = new Date(refMs - amount * msPerUnit);
    return _isFuture(parsed, refMs) ? new Date(refMs) : parsed;
  }

  // 1b. Compact relative: "3d", "5h", "2w", "5 hr ago"
  const compact = cleaned.match(COMPACT_RE);
  if (compact) {
    const amount = parseInt(compact[1], 10);
    const unitKey = compact[2].toLowerCase();
    const unit = COMPACT_UNIT_MAP[unitKey];
    const msPerUnit = unit ? REL_MS[unit] : null;
    if (!Number.isFinite(amount) || amount < 0 || !msPerUnit) return null;
    const parsed = new Date(refMs - amount * msPerUnit);
    return _isFuture(parsed, refMs) ? new Date(refMs) : parsed;
  }

  // 2. Has 4-digit year: "Apr 2, 2024" or "January 15, 2023"
  if (YEAR_SUFFIX_RE.test(cleaned)) {
    const tempD = new Date(cleaned);
    if (isNaN(tempD.getTime())) return null;
    // Reconstruct as local midnight to avoid UTC offset shifting the date
    const d = new Date(tempD.getFullYear(), tempD.getMonth(), tempD.getDate());
    if (_isFuture(d, refMs)) return null; // future full-date → treat as error
    return d;
  }

  // 3. Month + day only: "Apr 2" / "April 2" — assume current year, rollback on future.
  const curYear = referenceDate.getFullYear();
  let d = new Date(`${cleaned}, ${curYear}`);
  if (isNaN(d.getTime())) return null;
  if (_isFuture(d, refMs)) {
    d = new Date(`${cleaned}, ${curYear - 1}`);
    if (isNaN(d.getTime())) return null;
    if (_isFuture(d, refMs)) return null;
  }
  return d;
}

/** Same as parseDateString but returns an ISO timestamp string (null on fail). */
function parseDateToISO(raw, opts) {
  const d = parseDateString(raw, opts);
  return d ? d.toISOString() : null;
}

module.exports = {
  parseDateString,
  parseDateToISO,
  FUTURE_TOLERANCE_MS,
};
