'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — earliest snapshot day (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

// Release windows read model (migration 059; DESIGN-1.6 decision 19; unit
// 1.5, optimize-16 w1e 2026-09-25).
//
// READ-ONLY. Reads the owner's windows and the facts needed to say what a
// window is right now — never a figure:
//   · state: 'upcoming' | 'running' | 'ended', derived from today's Central
//     day at read time. A window "ends itself": nothing is ever switched off,
//     and nothing stored says it is running.
//   · dayN / days / daysLeft / endedDaysAgo — calendar arithmetic only.
//   · the release it belongs to: found (with its CURRENT title and release
//     day) or gone ("the release this window was for is no longer in the
//     catalog"), keeping the title it was set against.
//   · trackingBegan: this artist's first reading of any kind on this Mac. A
//     release that came out before it gets "No release window: came out
//     before tracking began" — there are no readings to put in one.
//   · suggestion: "first 28 days" from the release day. It is a SUGGESTION:
//     the read model returns it, the editor shows it, and nothing saves it
//     unless the owner presses Save.
//
// House conventions: tryDb() → null on a missing DB; a missing table (a
// database before 059) is an honest empty list with `available: false`.

const { tryDb } = require('../db/helpers/db-safe');

const DAY_MS = 86400000;
const SUGGESTED_DAYS = 28;
const CT = 'America/Chicago';
const _ctFmt = new Intl.DateTimeFormat('en-CA', { timeZone: CT, year: 'numeric', month: '2-digit', day: '2-digit' });

function _has(db, table) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table); } catch (_) { return false; }
}

function _dayNum(day) {
  const t = Date.parse(`${String(day || '').slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : null;
}

function _addDays(day, n) {
  const d = _dayNum(day);
  return d === null ? null : new Date((d + n) * DAY_MS).toISOString().slice(0, 10);
}

/** todayCT(now) → the Central calendar day for `now` (ms, ISO or Date; default: the clock). */
function todayCT(now) {
  let ms;
  if (now == null) ms = Date.now();
  else if (typeof now === 'number') ms = now;
  else if (now instanceof Date) ms = now.getTime();
  else if (typeof now === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(now)) return now;
  else ms = Date.parse(String(now));
  if (!Number.isFinite(ms)) return null;
  return _ctFmt.format(new Date(ms));
}

/** releaseDay(value) → the release's calendar day ('2026-05-08T00:00:00Z' → '2026-05-08'), or null. */
function releaseDay(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  return m ? m[1] : null;
}

/**
 * windowState({ startDay, endDay }, today) → { state, days, dayN, daysLeft, startsInDays, endedDaysAgo }.
 * Pure calendar arithmetic; every count is inclusive of both ends.
 */
function windowState(w, today) {
  const s = _dayNum(w && w.startDay);
  const e = _dayNum(w && w.endDay);
  const t = _dayNum(today);
  if (s === null || e === null || t === null) return { state: null, days: null, dayN: null, daysLeft: null, startsInDays: null, endedDaysAgo: null };
  const days = e - s + 1;
  if (t < s) return { state: 'upcoming', days, dayN: null, daysLeft: null, startsInDays: s - t, endedDaysAgo: null };
  if (t > e) return { state: 'ended', days, dayN: null, daysLeft: null, startsInDays: null, endedDaysAgo: t - e };
  return { state: 'running', days, dayN: t - s + 1, daysLeft: e - t, startsInDays: null, endedDaysAgo: null };
}

function _trackingBegan(db, accountId) {
  if (!_has(db, 'daily_snapshots')) return null;
  const r = db.prepare('SELECT MIN(snapshot_date) AS d FROM daily_snapshots WHERE account_id = ?').get(accountId);
  return r && r.d ? { day: r.d, basis: 'first-reading' } : null;
}

function _shape(row, releases, today) {
  const rel = releases.get(row.release_ref) || null;
  return {
    id: row.id,
    releaseRef: row.release_ref,
    releaseTitle: rel ? rel.title : (row.release_title || null),
    titleWhenSet: row.release_title || null,
    releaseFound: !!rel,
    releaseDay: rel ? releaseDay(rel.release_date) : null,
    startDay: row.start_day,
    endDay: row.end_day,
    hashtag: row.hashtag || null,
    source: row.source || 'owner',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...windowState({ startDay: row.start_day, endDay: row.end_day }, today),
  };
}

function _releasesById(db, accountId) {
  const map = new Map();
  if (!_has(db, 'releases')) return map;
  for (const r of db.prepare('SELECT id, title, release_date FROM releases WHERE account_id = ?').all(accountId)) map.set(r.id, r);
  return map;
}

/**
 * listReleaseWindows(accountId, { db?, now? })
 *   → { ok, available, windows[], trackingBegan, today, generatedAt }
 * Live windows only (cleared ones stay in the table for the record), newest first.
 */
function listReleaseWindows(accountId, opts = {}) {
  const db = opts.db || tryDb();
  const today = todayCT(opts.now);
  if (!db || !accountId) return { ok: false, available: false, windows: [], trackingBegan: null, today, generatedAt: null };
  if (!_has(db, 'release_windows')) {
    return { ok: true, available: false, windows: [], trackingBegan: _trackingBegan(db, accountId), today, generatedAt: new Date().toISOString() };
  }
  const releases = _releasesById(db, accountId);
  const rows = db.prepare(`
    SELECT id, release_ref, release_title, start_day, end_day, hashtag, source, created_at, updated_at
      FROM release_windows
     WHERE account_id = ? AND cleared_at IS NULL
     ORDER BY start_day DESC, id`).all(accountId);
  return {
    ok: true,
    available: true,
    windows: rows.map((r) => _shape(r, releases, today)),
    trackingBegan: _trackingBegan(db, accountId),
    today,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * getReleaseWindow(accountId, releaseRef, { db?, now? })
 *   → { ok, available, release, window, trackingBegan, beforeTracking, suggestion, today }
 * `suggestion` = { startDay, endDay, days: 28, basis: 'first-28-days' } when
 * the release day is known and not before tracking; never stored.
 */
function getReleaseWindow(accountId, releaseRef, opts = {}) {
  const db = opts.db || tryDb();
  const today = todayCT(opts.now);
  const empty = { ok: false, available: false, release: null, window: null, trackingBegan: null, beforeTracking: false, suggestion: null, today };
  if (!db || !accountId || !releaseRef) return empty;
  const releases = _releasesById(db, accountId);
  const rel = releases.get(releaseRef) || null;
  const trackingBegan = _trackingBegan(db, accountId);
  const available = _has(db, 'release_windows');
  let window = null;
  if (available) {
    const row = db.prepare(`
      SELECT id, release_ref, release_title, start_day, end_day, hashtag, source, created_at, updated_at
        FROM release_windows
       WHERE account_id = ? AND release_ref = ? AND cleared_at IS NULL`).get(accountId, releaseRef);
    if (row) window = _shape(row, releases, today);
  }
  const rDay = rel ? releaseDay(rel.release_date) : null;
  const beforeTracking = !!(rDay && trackingBegan && rDay < trackingBegan.day);
  const suggestion = rDay && !beforeTracking
    ? { startDay: rDay, endDay: _addDays(rDay, SUGGESTED_DAYS - 1), days: SUGGESTED_DAYS, basis: 'first-28-days' }
    : null;
  return {
    ok: true,
    available,
    release: rel ? { id: rel.id, title: rel.title, releaseDay: rDay } : null,
    window,
    trackingBegan,
    beforeTracking,
    suggestion,
    today,
  };
}

module.exports = {
  listReleaseWindows,
  getReleaseWindow,
  windowState,
  todayCT,
  releaseDay,
  SUGGESTED_DAYS,
};
