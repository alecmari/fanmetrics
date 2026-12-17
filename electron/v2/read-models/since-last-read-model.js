'use strict';

// since-last-read-model.js — one since-last-time answer every screen can ask
// for (1.9 Plan E, Task 8). Before this, the only since-last-time line was
// built inside the weekly brief's masthead and only Today read it; the brief
// now takes its capture count and sentence from here.
//
// loadSinceLast(db, { accountId, since = null, now }) →
//   { ok: true, accountId, since, sinceBasis, fromDate, toDate, newCaptures,
//     stats, leftOut, text }
//   | { ok: false, reason }
//
//   since       the caller's instant or day ('last-seen'), kept as given; when
//               null, the newest capture instant of the SITTING before this
//               artist's newest sitting ('last-capture'). A sitting is a run of
//               capture instants less than SITTING_GAP_HOURS apart (a sweep over
//               several connections is one sitting; one connection captured
//               on two days is two). One sitting only:
//               { ok: false, reason: 'no-earlier-capture' }.
//               Where the window starts: a caller's `since` that cs.ctDay reads
//               as a plain day (a bare day, or an exact UTC midnight such as
//               '2026-11-03T00:00:00.000Z') starts at that day's Central
//               midnight (America/Chicago: 05:00Z or 06:00Z). Any other `since`
//               is its own instant. "Before" is at or before that instant and
//               "after" strictly after it, compared in UTC milliseconds, for the
//               stats, newCaptures and toDate alike.
//   fromDate    the Central day of `since` (cs.ctDay: a bare day is kept; an
//               instant is filed on its America/Chicago day; an exact UTC
//               midnight is read as that day). (1.9 Plan D, Task 14.)
//   toDate      the Central day (cs.ctDay) of the newest capture instant
//               strictly after `since`: the last sitting's `last` when it is
//               after `since`; null when nothing was captured after `since`.
//               It can be the same day as fromDate, and it can be today.
//               The two days label the window between sittings, not each
//               reading's own day: toDate comes from the capture instants
//               (sittings), so a successful run that recorded no number can
//               set it, while imported history feeds the stats but never sets
//               toDate.
//   newCaptures connections whose last capture (collector status
//               `connection.lastCollected.at`) is after `since` — the count the
//               weekly brief has always made.
//   stats       exactly three, in order: followers, streams, listeners. Each
//               { key, from, to, change, platforms }: per platform (per
//               service, for streams) `from` is its newest reading at or before
//               `since` and `to` its newest reading taken after `since`
//               (strictly after). A platform not read since is never "no
//               change": it is left out as 'one-side-only'. ONE rule for all
//               three: from, to and change are sums over the platforms with a
//               reading on BOTH sides, named in `platforms`; all three are null
//               when none is (never 0).
//               Each stat also names its sides (1.9 Plan D, Task 14 amended):
//               byPlatform: [{ platformKey, from, to, change }], one row per key
//               in `platforms`, in that order, with that key's own from, to and
//               to - from (for streams the key is the service). A key read on one
//               side only is in leftOut, never here; a stat with no key on both
//               sides has byPlatform: [] beside its three nulls. The sums are
//               kept for the weekly brief and `text`; a screen compares the
//               sides and never adds them across platforms.
//   leftOut     everything left out of a stat, said:
//               { platformKey, reason, stat } with reason
//                 'rounded-counts'  a service that rounds its counts (streams);
//                 'one-side-only'   a platform or service read on one side only
//                                   (with `songs` when only some of a counted
//                                   service's songs were read on one side);
//                 'counter-reset'   songs whose counter reset between the two
//                                   sides (`songs`: how many), not rebased.
//   text        "Since Nov 3: 2 new captures".
//
// Read-only: every statement is a SELECT on the handle it is given.

const { snapshotsFrom } = require('./_effective-snapshots');
const { IMPORT_PROVENANCE } = require('../import/history/preview');
const REG = require('./presentation/platform-registry');
const WS = require('./presentation/weekly-streams');
const cs = require('./presentation/collection/collector-status');

const STAT_KEYS = Object.freeze(['followers', 'streams', 'listeners']);
const MINUS = '\u2212';

// Two capture instants less than this many hours apart are one sitting. A plan
// author's value (1.9 Plan E, Task 8 review), not a measured one: the owner can
// change it.
const SITTING_GAP_HOURS = 6;
const HOUR_MS = 60 * 60 * 1000;

function _all(db, sql, ...params) {
  try { return db.prepare(sql).all(...params); } catch (_) { return []; }
}
function _get(db, sql, ...params) {
  try { return db.prepare(sql).get(...params) || null; } catch (_) { return null; }
}
function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _ms(v) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// The `since` values cs.ctDay reads as a plain day rather than an instant: a
// bare day, and an exact UTC midnight (T00:00Z, T00:00:00Z, T00:00:00.000Z;
// ctDay's own two tests, collector-status.js ctDay). Returns that day or null.
function _plainDay(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(s) || (/^\d{4}-\d{2}-\d{2}T/.test(s) && /T00:00(:00(\.0+)?)?Z$/.test(s));
  return plain ? cs.ctDay(s) : null;
}

// A day given as `since` starts at that day's Central midnight (the calendar
// fromDate is read on), for the stats, the capture count and toDate alike;
// any other `since` is its own instant. Central midnight is 05:00Z (CDT) or
// 06:00Z (CST), never inside a clock change (the clocks change at 02:00).
function _sinceMs(since) {
  const day = _plainDay(since);
  if (day) {
    for (const h of ['05', '06']) {
      const iso = `${day}T${h}:00:00.000Z`;
      if (cs.ctClock(iso) === '00:00') return Date.parse(iso);
    }
  }
  return _ms(since);
}

// The weekly brief's words, verbatim (weekly-brief-read-model fmtCount /
// _plural / _day / _fmtDay): the brief's sentence is built from these.
function _fmtCount(n) {
  const v = _num(n);
  if (v == null) return null;
  return (Math.round(v) < 0 ? MINUS : '') + String(Math.round(Math.abs(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function _plural(n, one, many) { return `${_fmtCount(n)} ${n === 1 ? one : many}`; }
function _fmtDay(value, ref) { return cs.fmtDay(cs.ctDay(typeof value === 'string' ? value : null), ref); }

/** Connections whose last capture is after `since` (an instant or a day). */
function newCapturesSince(connections, since) {
  const t = Date.parse(since);
  return (connections || []).filter((c) => c.lastCollected && c.lastCollected.at && Date.parse(c.lastCollected.at) > t).length;
}

/** "Since Nov 3: 2 new captures" — `ref` is the clock day (year shown only when it differs). */
function sinceSentence(since, newCaptures, ref) {
  return `Since ${_fmtDay(since, ref)}: ${_plural(newCaptures, 'new capture', 'new captures')}`;
}

/** The artist's connections, built exactly as the weekly brief builds them. */
function _connections(db, accountId, now) {
  const clock = cs.resolveNow(db, now);
  const flags = cs.misfiledPitchFlags(db, { now: clock.now, accountId });
  const status = cs.loadCollectorStatus({ db, accountId, now, flags });
  const artist = (status.artists || [])[0] || { connections: [] };
  return { connections: artist.connections || [], ref: clock.now };
}

// ── sittings ─────────────────────────────────────────────────────────────────

// The stored history the collector status draws `lastCollected` from, each
// row with its own instant, scoped to the artist by account_id and bounded by
// an index on (account_id, …):
//   daily_snapshots.scraped_at      (idx_daily_snapshots_account_*) — not a
//                                    history-import row (a file, not a capture);
//   release_metric_points.captured_at (account_id, platform_key, captured_at)
//                                    — not source 'imported';
//   stream_imports.created_at       (idx_stream_imports_account_created);
//   scrape_runs.finished_at         (idx_scrape_runs_account_started) — a
//                                    successful run that is not a comments run.
function captureInstantQueries(db) {
  const imported = IMPORT_PROVENANCE.available(db) ? ` AND NOT ${IMPORT_PROVENANCE.importedSql('daily_snapshots')}` : '';
  return [
    { source: 'daily_snapshots.scraped_at',
      sql: `SELECT DISTINCT scraped_at AS at FROM ${snapshotsFrom(db)} WHERE account_id = ?${imported}` },
    { source: 'release_metric_points.captured_at',
      sql: "SELECT DISTINCT captured_at AS at FROM release_metric_points WHERE account_id = ? AND COALESCE(source, '') != 'imported'" },
    { source: 'stream_imports.created_at',
      sql: 'SELECT DISTINCT created_at AS at FROM stream_imports WHERE account_id = ?' },
    { source: 'scrape_runs.finished_at',
      // `+status`: keep the planner on the per-artist index, not the status one.
      sql: "SELECT DISTINCT finished_at AS at FROM scrape_runs WHERE account_id = ? AND +status = 'success' AND run_type != 'comments' AND finished_at IS NOT NULL" },
  ];
}

/** The artist's sittings, oldest first: [{ first, last }] as the stored strings. */
function sittings(db, accountId) {
  const byMs = new Map();
  for (const q of captureInstantQueries(db)) {
    for (const r of _all(db, q.sql, accountId)) {
      const t = _ms(r.at);
      if (t != null && !byMs.has(t)) byMs.set(t, r.at);
    }
  }
  const instants = Array.from(byMs.keys()).sort((a, b) => a - b);
  const out = [];
  let prev = null;
  for (const t of instants) {
    if (prev == null || t - prev >= SITTING_GAP_HOURS * HOUR_MS) out.push({ first: byMs.get(t), last: byMs.get(t) });
    else out[out.length - 1].last = byMs.get(t);
    prev = t;
  }
  return out;
}

// ── stats ────────────────────────────────────────────────────────────────────

// sides: Map key → { from, to, oneSide? }. One rule: sum over the keys read on both
// sides; every other key is left out, and said.
function _stat(key, sides, leftOut) {
  let from = 0;
  let to = 0;
  const platforms = [];
  const own = new Map();
  for (const [pk, s] of sides) {
    if (s.from == null || s.to == null) {
      if (s.oneSide || s.from != null || s.to != null) leftOut.push({ platformKey: pk, reason: 'one-side-only', stat: key });
      continue;
    }
    from += s.from;
    to += s.to;
    platforms.push(pk);
    own.set(pk, { platformKey: pk, from: s.from, to: s.to, change: s.to - s.from });
  }
  platforms.sort();
  const byPlatform = platforms.map((pk) => own.get(pk));
  if (!platforms.length) return { key, from: null, to: null, change: null, platforms, byPlatform };
  return { key, from, to, change: to - from, platforms, byPlatform };
}

// Newest reading per platform on each side. A row is on the "from" side when
// it was read (scraped_at) at or before `since`, on the "to" side when it was
// read strictly after `since` (a platform not read since has no "to" side and
// is left out, never counted as no change); the newest is the latest data day,
// then the latest read.
function _snapshotSides(rows, sinceMs) {
  const newer = (a, b) => !b || a.d > b.d || (a.d === b.d && String(a.a) > String(b.a));
  const by = new Map();
  for (const r of rows) {
    const v = _num(r.v);
    if (v == null) continue;
    if (!by.has(r.pk)) by.set(r.pk, { fromRow: null, toRow: null });
    const e = by.get(r.pk);
    const at = _ms(r.a);
    if (at == null) continue;
    if (at > sinceMs) { if (newer(r, e.toRow)) e.toRow = r; }
    else if (newer(r, e.fromRow)) e.fromRow = r;
  }
  const out = new Map();
  for (const [pk, e] of by) out.set(pk, { from: e.fromRow ? _num(e.fromRow.v) : null, to: e.toRow ? _num(e.toRow.v) : null });
  return out;
}

function _followers(db, accountId, sinceMs, leftOut) {
  const rows = _all(db, `SELECT platform_key AS pk, snapshot_date AS d, scraped_at AS a, followers AS v
                           FROM ${snapshotsFrom(db)}
                          WHERE account_id = ? AND followers IS NOT NULL`, accountId);
  return _stat('followers', _snapshotSides(rows, sinceMs), leftOut);
}

// Monthly listeners: Spotify's own gauge, the one the weekly brief reads
// (a compound 'spotify_2' is a separate audience and is never added in).
function _listeners(db, accountId, sinceMs, leftOut) {
  const rows = _all(db, `SELECT platform_key AS pk, snapshot_date AS d, scraped_at AS a, monthly_listeners AS v
                           FROM ${snapshotsFrom(db)}
                          WHERE account_id = ? AND platform_key = 'spotify' AND monthly_listeners IS NOT NULL`, accountId);
  return _stat('listeners', _snapshotSides(rows, sinceMs), leftOut);
}

// Streams: each song's lifetime counter (release_metric_points.streams),
// normalized per song by the one definition (weekly-streams
// normalizeCumulativeStreams). Per service, the "from" capture is its newest
// capture at or before `since` that holds a count, the "to" capture its newest
// one taken strictly after `since` (a service not read since is left out,
// never counted as no change); a window-only reading (streams NULL) is not a zero and is skipped. Only
// songs counted at both captures, on the same counter basis, are added; songs
// read on one side only and songs whose counter reset are left out and said.
function _streams(db, accountId, sinceMs, leftOut) {
  const rows = _all(db, `SELECT release_id, platform_key, captured_at, streams, source, payload_json
                           FROM release_metric_points
                          WHERE account_id = ?
                          ORDER BY captured_at`, accountId)
    .filter((r) => REG.isStreamingPlatform(r.platform_key));
  const rounded = new Set();
  const byRelease = new Map();
  for (const r of rows) {
    if (REG.isRoundedService(r.platform_key)) {
      if (_num(r.streams) != null) rounded.add(r.platform_key);
      continue;
    }
    if (!byRelease.has(r.release_id)) byRelease.set(r.release_id, []);
    byRelease.get(r.release_id).push(r);
  }
  for (const pk of rounded) leftOut.push({ platformKey: pk, reason: 'rounded-counts', stat: 'streams' });
  // service → capture instant → release → { v, seg }
  const services = new Map();
  for (const pts of byRelease.values()) {
    for (const n of WS.normalizeCumulativeStreams(pts)) {
      const v = _num(n.streams);
      const at = _ms(n.captured_at);
      if (v == null || at == null) continue;
      const svc = REG.foldStreamingPlatform(n.platform_key);
      if (!services.has(svc)) services.set(svc, new Map());
      const caps = services.get(svc);
      if (!caps.has(at)) caps.set(at, new Map());
      caps.get(at).set(n.release_id, { v, seg: Number.isInteger(n.basisSeg) ? n.basisSeg : 0 });
    }
  }
  const sides = new Map();
  for (const [svc, caps] of services) {
    const instants = Array.from(caps.keys()).sort((a, b) => a - b);
    const before = instants.filter((t) => t <= sinceMs);
    const after = instants.filter((t) => t > sinceMs);
    // Read on one side only: before `since` only (not read since) or after only.
    if (!before.length || !after.length) { sides.set(svc, { from: null, to: null, oneSide: true }); continue; }
    const fromCap = caps.get(before[before.length - 1]);
    const toCap = caps.get(after[after.length - 1]);
    let from = 0;
    let to = 0;
    let n = 0;
    let reset = 0;
    let oneSide = 0;
    for (const [rid, f] of fromCap) {
      const t = toCap.get(rid);
      if (!t) { oneSide += 1; continue; }
      if (t.seg !== f.seg) { reset += 1; continue; }
      from += f.v;
      to += t.v;
      n += 1;
    }
    for (const rid of toCap.keys()) if (!fromCap.has(rid)) oneSide += 1;
    if (reset) leftOut.push({ platformKey: svc, reason: 'counter-reset', stat: 'streams', songs: reset });
    if (n) {
      if (oneSide) leftOut.push({ platformKey: svc, reason: 'one-side-only', stat: 'streams', songs: oneSide });
      sides.set(svc, { from, to });
    } else if (!reset) {
      sides.set(svc, { from: null, to: null, oneSide: true }); // no song on both sides
    }
  }
  return _stat('streams', sides, leftOut);
}

const _STAT_ORDER = new Map(STAT_KEYS.map((k, i) => [k, i]));
function _byStatThenKey(a, b) {
  return (_STAT_ORDER.get(a.stat) - _STAT_ORDER.get(b.stat))
    || (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1 : 0)
    || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0);
}

// ── the answer ───────────────────────────────────────────────────────────────

function loadSinceLast(db, opts = {}) {
  const accountId = opts && opts.accountId;
  if (!db || !accountId) return { ok: false, reason: 'no-account' };
  if (!_get(db, 'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL', accountId)) {
    return { ok: false, reason: 'unknown-artist' };
  }
  let since = typeof opts.since === 'string' && _ms(opts.since) != null ? opts.since : null;
  let sinceBasis = 'last-seen';
  // Read once: `since` (when the caller gave none) and `toDate` both come from it.
  const ss = sittings(db, accountId);
  if (since == null) {
    if (ss.length < 2) return { ok: false, reason: 'no-earlier-capture' };
    since = ss[ss.length - 2].last;
    sinceBasis = 'last-capture';
  }
  const { connections, ref } = _connections(db, accountId, opts.now);
  // A caller's day starts at its Central midnight. The default `since` is a
  // stored capture instant and is used as that instant.
  const sinceMs = sinceBasis === 'last-seen' ? _sinceMs(since) : _ms(since);
  const newest = ss.length ? ss[ss.length - 1].last : null;
  const fromDate = cs.ctDay(since);
  const toDate = newest != null && _ms(newest) > sinceMs ? cs.ctDay(newest) : null;
  const newCaptures = newCapturesSince(connections, new Date(sinceMs).toISOString());
  const leftOut = [];
  const stats = [
    _followers(db, accountId, sinceMs, leftOut),
    _streams(db, accountId, sinceMs, leftOut),
    _listeners(db, accountId, sinceMs, leftOut),
  ];
  leftOut.sort(_byStatThenKey);
  return {
    ok: true, accountId, since, sinceBasis, fromDate, toDate, newCaptures, stats, leftOut,
    text: sinceSentence(since, newCaptures, ref),
  };
}

module.exports = {
  loadSinceLast, newCapturesSince, sinceSentence, sittings, captureInstantQueries,
  STAT_KEYS, SITTING_GAP_HOURS,
};
