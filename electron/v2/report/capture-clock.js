'use strict';

// THE REPORT'S CAPTURE CLOCK — 2026-09-25 optimize-16 w0-4.
//
// OWNER DEFECT (ask-reports-dataset-clock-is-wall-clock,
// design-system-v-report-asof-wallclock-fallback): the cover read "last 90 days
// · to 2026-09-25" and the footline "from captures through 2026-09-25" for Elias
// Thorne, whose newest capture is 2026-09-21. The cover took the latest `asOf`
// of any section, and several sections set `asOf` to their read model's
// `generatedAt` — `new Date().toISOString()`, in UTC, which on the evening of
// Sep 24 local time was already Sep 25. A clock that can run past the data is
// not a capture clock.
//
// THIS MODULE IS THE ONE PLACE THE REPORT LEARNS HOW FAR ITS DATA RUNS. It reads
// only capture rows — follower/listener snapshots, release metric points and
// post metric points — and returns:
//   asOf     the artist's newest capture date (YYYY-MM-DD), or null when the
//            artist has no capture at all. Never the wall clock.
//   sources  one entry per service: how far that service's captures run
//            ("Spotify through Sep 20 · Instagram through Sep 21"), so a 90-day
//            report can say which sources are behind rather than dating every
//            figure with the newest one.
//
// The wall clock appears exactly once, as a SANITY BOUND: a capture dated more
// than a day past today (a corrupt or mis-zoned row) is not allowed to become
// the clock. It is a filter on capture dates, never a source of one.
//
// Read-only, three cheap indexed aggregates. Adds no collection, no request.

const { tryDb } = require('../db/helpers/db-safe');
const { IMPORT_PROVENANCE } = require('../import/history/preview');
const { reportPlatformLabel } = require('./platform-labels');

const DAY_MS = 86400000;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function _day(v) {
  if (v == null) return null;
  const s = String(v).slice(0, 10);
  return ISO_DAY_RE.test(s) ? s : null;
}

/** Days from `a` to `b` (both YYYY-MM-DD), or null. */
function daysBetween(a, b) {
  const x = _day(a);
  const y = _day(b);
  if (!x || !y) return null;
  return Math.round((Date.parse(`${y}T00:00:00Z`) - Date.parse(`${x}T00:00:00Z`)) / DAY_MS);
}

// FU-IMPORT import2: a row the history import wrote (IMPORT_PROVENANCE.importedSql)
// is a reading from a file, not a capture. It never dates the report nor puts a
// service on the "through" line (an import-only service is not "captured through").
// A hand-built schema without payload_json cannot tell an import apart: no filter.
const _snapshotQuery = (db) => `SELECT platform_key AS k, MAX(snapshot_date) AS d
     FROM daily_snapshots WHERE account_id = ?${IMPORT_PROVENANCE.available(db)
    ? ` AND NOT ${IMPORT_PROVENANCE.importedSql('daily_snapshots')}` : ''} GROUP BY platform_key`;

const _QUERIES = Object.freeze([
  // Follower / listener captures (built per handle: see _snapshotQuery).
  _snapshotQuery,
  // Release stream captures (joined through releases: older rows have no
  // account_id column value of their own).
  `SELECT p.platform_key AS k, MAX(substr(p.captured_at, 1, 10)) AS d
     FROM release_metric_points p JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? GROUP BY p.platform_key`,
  // Post metric captures.
  `SELECT po.platform_key AS k, MAX(substr(m.captured_at, 1, 10)) AS d
     FROM post_metric_points m JOIN posts po ON po.id = m.post_id
    WHERE po.account_id = ? AND po.deleted_at IS NULL GROUP BY po.platform_key`,
]);

/**
 * loadCaptureClock(accountId, { today? }) → { asOf, sources }.
 *
 * `today` is injectable for tests; it is only the sanity bound described in the
 * header, never a date the clock can return.
 */
function loadCaptureClock(accountId, { today = null } = {}) {
  const empty = { asOf: null, sources: [] };
  if (!accountId) return empty;
  const db = tryDb();
  if (!db) return empty;

  const bound = (() => {
    const t = _day(today) || new Date().toISOString().slice(0, 10);
    return new Date(Date.parse(`${t}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  })();

  // Per SERVICE (label), not per raw key: `apple` and `applemusic` are the same
  // service written by two collectors and must not print twice.
  const byLabel = new Map();
  for (const q of _QUERIES) {
    let rows = [];
    try { rows = db.prepare(typeof q === 'function' ? q(db) : q).all(accountId); } catch (_) { rows = []; }
    for (const row of rows) {
      const d = _day(row && row.d);
      if (!d || d > bound || !row.k) continue;
      const label = reportPlatformLabel(row.k);
      const cur = byLabel.get(label);
      if (!cur || d > cur.through) byLabel.set(label, { platformKey: String(row.k), label, through: d });
    }
  }

  const sources = Array.from(byLabel.values())
    .sort((a, b) => (a.through === b.through ? a.label.localeCompare(b.label) : (a.through < b.through ? 1 : -1)));
  const asOf = sources.length ? sources[0].through : null;
  for (const s of sources) s.behindDays = daysBetween(s.through, asOf);
  return { asOf, sources };
}

module.exports = { loadCaptureClock, daysBetween };
