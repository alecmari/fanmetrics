'use strict';

// Shared date helpers for read models. Previously inlined per file
// (DEEP-032/055/059). Single source of truth.

const DAY_MS = 24 * 60 * 60 * 1000;

// Returns the ISO date (YYYY-MM-DD) `days` days before `refDateStr`, computed in
// UTC. Falls back to the input string if it is not a parseable date.
function isoDateNDaysBefore(refDateStr, days) {
  const ref = new Date(`${refDateStr}T00:00:00Z`);
  if (Number.isNaN(ref.getTime())) return refDateStr;
  ref.setUTCDate(ref.getUTCDate() - days);
  return ref.toISOString().slice(0, 10);
}

// ── Central day basis ────────────────────────────────────────────────────────
// 2026-09-27 optimize-16 D13 (owner-approved): Central time (America/Chicago)
// is the ONE day basis for posts, readings and "today" in every read model.
// This is a DISPLAY default only: `workspaceTimezone` is never read or written
// here (main.js schedules with it; changing it would move the 11:00 run on a
// Mac outside Central). Stored rows are never rewritten.
//
// Rules — identical to renderer/social/lib/passport-format.js dayKey and
// presentation/timing-context.js so main and renderer file a post on the
// same day:
//   * a bare 'YYYY-MM-DD' is that day, as written;
//   * a stamp at exactly UTC midnight is how several stores encode a bare day,
//     so it is read as its written day (not shifted to the Central evening
//     before);
//   * any other instant is filed on its Central calendar day. DST is handled
//     by Intl (tz database), never by a fixed offset.
//   * a zone-less 'YYYY-MM-DD[ T]HH:MM[:SS[.f]]' is read as UTC (the SQLite
//     datetime() convention), never as host-local time.
const CENTRAL_TZ = 'America/Chicago';
let _ctFmt = null;
function _centralFmt() {
  if (!_ctFmt) {
    _ctFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: CENTRAL_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    });
  }
  return _ctFmt;
}

function _centralDayOfMs(ms) {
  if (!Number.isFinite(ms)) return null;
  const o = {};
  for (const p of _centralFmt().formatToParts(new Date(ms))) o[p.type] = p.value;
  return `${o.year}-${o.month}-${o.day}`;
}

/** centralDayKey(value) → 'YYYY-MM-DD' on the Central calendar, or null. */
function centralDayKey(value) {
  if (value == null) return null;
  if (value instanceof Date) return _centralDayOfMs(value.getTime());
  if (typeof value === 'number') return _centralDayOfMs(value);
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return null;
  if (/[T ]00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/.test(s)) return s.slice(0, 10);
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
  return _centralDayOfMs(Date.parse(zoned));
}

/** centralTodayKey(now?) → today's Central 'YYYY-MM-DD' (now: ms | Date | ISO). */
function centralTodayKey(now) {
  if (now == null) return _centralDayOfMs(Date.now());
  if (typeof now === 'number') return _centralDayOfMs(now);
  if (now instanceof Date) return _centralDayOfMs(now.getTime());
  return centralDayKey(now);
}

/** mondayOfDay('YYYY-MM-DD') → the Monday that starts its week (pure day math). */
function mondayOfDay(day) {
  const t = Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// SQL side: register `sa_central_day(x)` (same rules as centralDayKey) on the
// connection once, and return the expression to splice into a query in place
// of `substr(x, 1, 10)`. node:sqlite DatabaseSync exposes .function(); a test
// double without it falls back to the UTC substr (the pre-D13 expression).
const _registered = new WeakSet();
function centralDaySql(db, expr) {
  if (db && typeof db === 'object' && _registered.has(db)) return `sa_central_day(${expr})`;
  if (db && typeof db.function === 'function') {
    try {
      db.function('sa_central_day', { deterministic: true }, (v) => centralDayKey(v));
      _registered.add(db);
      return `sa_central_day(${expr})`;
    } catch (_) { /* fall through */ }
  }
  return `substr(${expr}, 1, 10)`;
}

module.exports = {
  DAY_MS,
  isoDateNDaysBefore,
  CENTRAL_TZ,
  centralDayKey,
  centralTodayKey,
  mondayOfDay,
  centralDaySql,
};
