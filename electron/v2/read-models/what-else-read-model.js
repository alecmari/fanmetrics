'use strict';

// what-else-read-model.js — X1 "what else happened" (1.9 Plan F, task 8).
//
// loadWhatElse(db, { accountId, from, to, seriesKey, now, runQuality })
//   → { available, window: { from, to }, groups, heldHere, sourceFacts }
//
// Everything on record for one artist in a window of Central days [from, to]
// (both included), grouped by kind, each kind with how often it sat next to a
// move before. drivers-read-model ranks candidates for a rise; this model
// ranks nothing and says only WHEN: every line is timing, never a cause
// (timing-context causalVerbIn is checked on every string built here, and a
// name that would bring a banned word in is left out of the line).
//
// GROUPS, in this order; a kind with nothing in the window is left out:
//   posts         Posts published (drivers _loadPosts)
//   releases      Release days (drivers _loadReleases)
//   placements    Playlists and stations first seen (capture-extras
//                 _foldPlacements over every stored row up to `to`, so a
//                 station the app saw before the window is not new in it)
//   pitches       Pitches accepted: status 'accepted', dated by date_resolved;
//                 a row without one is left out, never dated by the sync clock
//   shows         Shows and press: listEvents, main layer, no Google holds,
//                 types show / press / radio_tv_sync, by start day
//   notes         Your notes: journal_notes of kind 'note', not deleted,
//                 scoped to the artist (dated by when written) or to a date
//   source-shift  Where streams came from: audience_sources (and
//                 release_sources per release, by pct), the capture on or
//                 before `from` against the newest on or before `to`, one
//                 platform and one capture pair at a time; a source that moved
//                 5 points or more. Shares are compared, never added.
//   city-shift    Which cities listened: per platform (one stored period), the
//                 top 10 of audience_geo at the same two captures; the cities
//                 that entered or left.
//   comment-jump  Comments: a week (7 days ending on `to`, `to` − 7, …) whose
//                 count by posted_at is at least twice the median of the 12
//                 weeks before it and at least 5; listed when 4 or more of its
//                 days are in the window (a window under 4 days: the week
//                 that holds `to`). A week is judged only when
//                 this Mac holds comments from its oldest comparison week.
//   capture       How this was captured (measurement: true): outages and quiet
//                 spans (run-ledger), stream imports, a gap between readings
//                 longer than USUAL_RULES.GAP_DAYS, a source or method switch
//                 between adjacent readings (seamBetween; a stream song set
//                 that only gained songs is a 'songs-added' line for songs
//                 never read before and a 'songs-counted-again' line for songs
//                 an earlier reading held), and the
//                 `runQuality` seam's lines for each import. Never a rate.
//
// THE BASE RATE (each kind but capture). The series `seriesKey` (weekly-brief
// seriesPoints) is cut at `to` — no reading after the window enters it — and
// timing-context baseRate is run over it with this kind's items, each given as
// { publishedAt } at its stored instant (`at`); a record that stores only a
// day (a release day, an all-day show, a date note, a bare-day capture or
// resolved day) is filed at noon UTC on that day. The rate's weeks are the weekly hops
// in the 12 weeks before the base of the newest hop, so items are loaded from
// that base − 12 weeks (or `from`, if earlier), not from the window: `items`
// shows only the window, the rate sees them all. The shifts' rate population
// is every adjacent capture pair in that span (each dated at its later
// capture); the window's own shift lines are the from/to pair above.
//   baseRate null with baseRateReason 'no-series' (no seriesKey, an unknown
//   key, or no reading), 'rounded-counts' (a service whose counts are
//   rounded: YouTube Music) or 'no-recent-reading' (the newest reading on or
//   before `to`, or the rate's last week — the base of the newest hop — ends
//   more than 14 days before min(to, today): weeks that ended long ago are
//   not compared); the capture group's reason is 'measurement'. Each group
//   carries baseRateText: the rate's text, the no-recent-reading sentence, or
//   null. When the series has no reading inside the window, the capture group
//   says so and names the last reading before it, if any (type
//   'no-reading-in-window'; a series never read at all gets no line).
//
// Read-only. Comments, events and journal notes stay on this Mac: heldHere.

const cs = require('./presentation/collection/collector-status');
const { loadRunLedger } = require('./presentation/collection/run-ledger');
const U = require('./presentation/usual');
const T = require('./presentation/timing-context');
const W = require('./presentation/usual-words');
const SF = require('./presentation/source-facts');
const { readingSource } = require('./presentation/reading-source');
const { heldHere } = require('./presentation/held-here');
const { isRoundedService } = require('./presentation/platform-registry');
const { foldPlace } = require('./presentation/places');
const D = require('./drivers-read-model');
const WB = require('./weekly-brief-read-model');
const { _foldPlacements } = require('./capture-extras-read-model');
const { listEvents } = require('./events-read-model');
const { snapshotsFrom } = require('./_effective-snapshots');
const { parsePitchDate } = require('./_pitch-date');
const { uniquePitchRows } = require('./_pitch-dedupe');

const WHAT_ELSE_RULES = Object.freeze({
  MAX_SPAN_DAYS: 120,
  SOURCE_SHIFT_POINTS: 5,
  CITY_TOP: 10,
  COMMENT_JUMP_TIMES: 2,
  COMMENT_JUMP_MIN: 5,
});

// `lead` opens the rate sentence: plain timing words that fit the kind
// ("landed" for posts only).
const KINDS = Object.freeze([
  { kind: 'posts', label: 'Posts published', lead: 'Posts landed in', few: 'posts' },
  { kind: 'releases', label: 'Release days', lead: 'Releases came out in', few: 'release days' },
  { kind: 'placements', label: 'Playlists and stations first seen', lead: 'New playlists and stations turned up in', few: 'new playlists or stations' },
  { kind: 'pitches', label: 'Pitches accepted', lead: 'Pitch answers came in', few: 'accepted pitches' },
  { kind: 'shows', label: 'Shows and press', lead: 'Shows and press fell in', few: 'shows or press' },
  { kind: 'notes', label: 'Your notes', lead: 'You wrote notes in', few: 'notes' },
  { kind: 'source-shift', label: 'Where streams came from', lead: 'The source mix shifted in', few: 'source shifts' },
  { kind: 'city-shift', label: 'Which cities listened', lead: 'The top cities shifted in', few: 'city changes' },
  { kind: 'comment-jump', label: 'Comments', lead: 'Comments jumped in', few: 'comment jumps' },
  { kind: 'capture', label: 'How this was captured', lead: null, few: null },
]);

const HELD_TABLES = Object.freeze(['events', 'journal_notes', 'comments']);
const SHOW_TYPES = Object.freeze(['show', 'press', 'radio_tv_sync']);
const SHOW_WORDS = Object.freeze({ show: 'Show', press: 'Press', radio_tv_sync: 'Radio, TV or sync' });
const SEAM_WORDS = Object.freeze({
  source_changed: 'read a different way',
  method_seam: 'counted a different way',
  window_changed: 'the window changed',
});
const RECENT_READING_DAYS = 14;
const NO_RECENT_TEXT = 'No recent weekly readings to compare against';
const ARROW = '→';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// ── small helpers ────────────────────────────────────────────────────────────

function _all(db, sql, ...params) {
  try { return db.prepare(sql).all(...params); } catch (_) { return []; }
}
function _allFirst(db, sqls, ...params) {
  for (const sql of sqls) {
    try { return db.prepare(sql).all(...params); } catch (_) { /* the next shape */ }
  }
  return [];
}
function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
/**
 * A stored instant → its ISO form, or null when the value holds only a day.
 * 'YYYY-MM-DD HH:MM:SS' (SQLite's own clock) and a time with no zone are UTC.
 * An exact UTC midnight is how several stores write a bare day (collector-status
 * ctDay reads it so), so it is a day, not an instant.
 */
function _instantIso(v) {
  if (v == null) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(String(v).trim());
  if (!m) return null;
  const zone = !m[3] || /^z$/i.test(m[3]) ? 'Z' : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  if (zone === 'Z' && /^00:00(:00(\.0+)?)?$/.test(m[2])) return null;
  const t = Date.parse(`${m[1]}T${m[2]}${zone}`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
/** A stored day or instant → its Central day ('YYYY-MM-DD'), or null. */
function _dayOf(v) {
  if (v == null) return null;
  const inst = _instantIso(v);
  if (inst) return cs.ctDay(inst);
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}
function _inside(day, fromDay, toDay) { return !!day && day >= fromDay && day <= toDay; }
function _noon(day) { return `${day}T12:00:00.000Z`; }
function _cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
/** The line with a name in it, unless the name brings a cause word in. */
function _safe(text, fallback) { return T.causalVerbIn(text) ? fallback : text; }
function _q(name) { return name ? `"${String(name).trim()}"` : null; }
function _ms(day, end) { return Date.parse(`${day}T${end ? '23:59:59.999' : '00:00:00.000'}Z`); }

// A record the person or a platform keeps (not a reading): the lane word when
// one was stored, nothing else is recorded.
const LANE = Object.freeze({ extension: 'passive' });
function _recordFacts(sourceWord) {
  const w = typeof sourceWord === 'string' && sourceWord ? (LANE[sourceWord] || sourceWord) : null;
  return {
    source: readingSource({ source: w, payload: {} }),
    capturedAt: null,
    capturedBy: null,
    dataThrough: null,
    dataThroughBasis: null,
    precision: 'exact',
    basis: null,
  };
}

// ── loaders: (db, accountId, fromDay, toDay) → items, ascending by day ──────

function _posts(db, accountId, fromDay, toDay, ry) {
  // A day either side, so a post near midnight lands on its Central day.
  const rows = D._loadPosts(db, accountId, null, _ms(cs.addDays(fromDay, -1)), _ms(cs.addDays(toDay, 1), true));
  const items = [];
  for (const p of rows) {
    const day = _dayOf(p.published_at);
    if (!_inside(day, fromDay, toDay)) continue;
    const what = `${W.platformName(p.platform_key)} ${T.postTypeWord(p.post_type)}`;
    items.push({
      day, at: _instantIso(p.published_at), id: p.id, platformKey: p.platform_key, postType: p.post_type || null,
      // The owner's own words, unchanged even with a cause word; never put in a sentence built here.
      caption: p.caption == null ? null : String(p.caption), url: p.url || null,
      text: _safe(`${what} posted ${W.wDay(day, ry)}`, `A post, ${W.wDay(day, ry)}`),
    });
  }
  if (items.length) {
    const ids = items.map((i) => i.id);
    const facts = new Map(_all(db, `SELECT id, indexed_at, payload_json FROM posts WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)
      .map((r) => [r.id, SF.sourceFactsForPostPoint({ captured_at: r.indexed_at, payload_json: r.payload_json })]));
    for (const i of items) i.sourceFacts = facts.get(i.id) || SF.sourceFactsForPostPoint({});
  }
  return items;
}

function _releases(db, accountId, fromDay, toDay, ry) {
  return D._loadReleases(db, accountId, _ms(fromDay), _ms(toDay)).map((r) => {
    const day = String(r.release_date).slice(0, 10);
    return {
      day, at: _instantIso(r.release_date), id: String(r.id), title: r.title || null, releaseType: r.release_type || null,
      text: _safe(`Release day: ${_q(r.title) || 'a release'}, ${W.wDay(day, ry)}`, `Release day, ${W.wDay(day, ry)}`),
      sourceFacts: _recordFacts(null),
    };
  }).filter((i) => _inside(i.day, fromDay, toDay));
}

function _placements(db, accountId, fromDay, toDay, ry) {
  // Every stored row up to `to` (none after it): firstSeen is the app's first
  // sight of it ever, and the figure is never one read after the window.
  const rows = _all(db, `SELECT platform_key, subject_key, kind, external_id, name, metric, value_num, city, region,
                                country_code, period, window_start, window_end, captured_at, source_origin
                           FROM platform_placements WHERE account_id = ?`, accountId)
    .filter((r) => { const d = _dayOf(r.captured_at); return d && d <= toDay; });
  // One item per placement whatever window it was listed under: the earliest
  // sight. Its identity is _foldPlacements' key without the period.
  const idOf = (r) => [r.platform_key, r.subject_key, r.kind, r.external_id || r.name].join('|');
  const first = new Map();
  for (const it of _foldPlacements(rows, () => null)) {
    const tail = `|${it.period == null ? '' : it.period}`;
    const k = it.key.endsWith(tail) ? it.key.slice(0, -tail.length) : it.key;
    const had = first.get(k);
    if (!had || it.firstSeen < had.it.firstSeen) first.set(k, { k, it });
  }
  const items = [];
  for (const { k, it } of first.values()) {
    const day = _dayOf(it.firstSeen);
    if (!_inside(day, fromDay, toDay)) continue;
    const row = rows.find((r) => r.captured_at === it.firstSeen && idOf(r) === k) || {};
    const word = it.kind === 'radio' ? 'Station' : it.kind === 'playlist' ? 'Playlist' : 'Placement';
    items.push({
      day, at: _instantIso(it.firstSeen), name: it.name, kind: it.kind, platformKey: it.platformKey, place: it.place,
      text: _safe(`${word} ${_q(it.name)} first seen on ${W.platformName(it.platformKey)} ${W.wDay(day, ry)}`,
        `${word} first seen on ${W.platformName(it.platformKey)} ${W.wDay(day, ry)}`),
      sourceFacts: SF.sourceFactsForAudienceWindow({ platform_key: row.platform_key, captured_at: row.captured_at, period: row.period, source_origin: row.source_origin }),
    });
  }
  return items.sort((a, b) => a.day.localeCompare(b.day) || String(a.name).localeCompare(String(b.name)));
}

function _pitches(db, accountId, fromDay, toDay, ry) {
  const rows = uniquePitchRows(_allFirst(db, [
    `SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved, release_id, payload_json, feedback, source
       FROM pitch_submissions WHERE account_id = ? ORDER BY date_pitched, id`,
    `SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved
       FROM pitch_submissions WHERE account_id = ? ORDER BY date_pitched, id`,
  ], accountId));
  const items = [];
  for (const r of rows) {
    if (r.status !== 'accepted') continue;
    // Dated by its resolved day only: pitch_status_events.occurred_at is the
    // sync clock (when this Mac noticed), not when the curator said yes.
    // An instant is filed on its US Central day; a bare day (or a written-out
    // date parsePitchDate reads) stays as stored.
    const at = _instantIso(r.date_resolved);
    const day = at ? cs.ctDay(at) : parsePitchDate(r.date_resolved);
    if (!_inside(day, fromDay, toDay)) continue;
    const where = r.playlist_name || r.curator_name || null;
    items.push({
      day, at, id: r.id, platformKey: r.platform_key, track: r.track_title || null,
      playlist: r.playlist_name || null, curator: r.curator_name || null,
      text: _safe(`Pitch accepted: ${_q(r.track_title) || 'a song'}${where ? ` for ${_q(where)}` : ''}, ${W.wDay(day, ry)}`,
        `Pitch accepted, ${W.wDay(day, ry)}`),
      sourceFacts: _recordFacts(r.source),
    });
  }
  return items.sort((a, b) => a.day.localeCompare(b.day));
}

function _shows(db, accountId, fromDay, toDay, ry) {
  let res;
  try {
    res = listEvents({ from: fromDay, to: toDay, accountIds: [accountId], layers: ['main'], types: SHOW_TYPES.slice(), holds: false }, { db });
  } catch (_) { res = null; }
  const seen = new Set();
  const items = [];
  for (const e of (res && res.events) || []) {
    const day = e.centralDay;
    if (!_inside(day, fromDay, toDay) || seen.has(e.groupId)) continue;
    seen.add(e.groupId);
    const word = SHOW_WORDS[e.type] || 'Event';
    items.push({
      day, at: e.allDay ? null : _instantIso(e.startsAt), id: e.id, type: e.type, title: e.title || null, city: e.city || null, venue: e.venue || null,
      text: _safe(`${word}${e.city ? ` in ${e.city}` : ''}, ${W.wDay(day, ry)}`, `${word}, ${W.wDay(day, ry)}`),
      sourceFacts: _recordFacts(e.source),
    });
  }
  return items;
}

function _notes(db, accountId, fromDay, toDay, ry) {
  const rows = _allFirst(db, [
    `SELECT id, scope_type, scope_ref, body, created_at, pinned FROM journal_notes
      WHERE account_id = ? AND deleted_at IS NULL AND kind = 'note' AND scope_type IN ('artist', 'date')`,
    `SELECT id, scope_type, scope_ref, body, created_at, pinned FROM journal_notes
      WHERE account_id = ? AND deleted_at IS NULL AND scope_type IN ('artist', 'date')`,
  ], accountId);
  const items = [];
  for (const r of rows) {
    const day = r.scope_type === 'date' ? _dayOf(r.scope_ref) : _dayOf(r.created_at);
    if (!_inside(day, fromDay, toDay)) continue;
    items.push({
      // `body`: the owner's own words, unchanged even with a cause word; never put in a sentence built here.
      day, at: r.scope_type === 'date' ? null : _instantIso(r.created_at), id: r.id, scope: r.scope_type, body: r.body, pinned: r.pinned === 1,
      text: r.scope_type === 'date' ? `Note for ${W.wDay(day, ry)}` : `Note written ${W.wDay(day, ry)}`,
      sourceFacts: _recordFacts('manual'),
    });
  }
  return items.sort((a, b) => a.day.localeCompare(b.day) || String(a.id).localeCompare(String(b.id)));
}

// Captures of one series of shares/lists: [{ key, at, day, rows }] ascending.
function _captures(rows, groupKey) {
  const m = new Map();
  for (const r of rows) {
    const day = _dayOf(r.captured_at);
    if (!day) continue;
    const k = `${groupKey(r)}\u0001${r.captured_at}`;
    if (!m.has(k)) m.set(k, { group: groupKey(r), at: r.captured_at, day, rows: [] });
    m.get(k).rows.push(r);
  }
  const byGroup = new Map();
  for (const c of m.values()) {
    if (!byGroup.has(c.group)) byGroup.set(c.group, []);
    byGroup.get(c.group).push(c);
  }
  for (const list of byGroup.values()) list.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return byGroup;
}

// The capture pairs compared. 'window': the newest capture on or before
// `fromDay` against the newest on or before `toDay` (two different captures).
// 'history': every adjacent pair whose later capture lies in [fromDay, toDay].
function _pairs(list, fromDay, toDay, mode) {
  if (mode === 'window') {
    let a = null;
    let b = null;
    for (const c of list) {
      if (c.day <= fromDay) a = c;
      if (c.day <= toDay) b = c;
    }
    return a && b && a !== b ? [[a, b]] : [];
  }
  const out = [];
  for (let i = 1; i < list.length; i += 1) if (_inside(list[i].day, fromDay, toDay)) out.push([list[i - 1], list[i]]);
  return out;
}

function _sourceShifts(db, accountId, fromDay, toDay, ry, mode) {
  const items = [];
  const min = WHAT_ELSE_RULES.SOURCE_SHIFT_POINTS;
  const audience = _all(db, `SELECT platform_key, captured_at, source, percentage, source_origin
                               FROM audience_sources WHERE account_id = ?`, accountId)
    .filter((r) => { const d = _dayOf(r.captured_at); return d && d <= toDay; });
  for (const list of _captures(audience, (r) => r.platform_key).values()) {
    for (const [a, b] of _pairs(list, fromDay, toDay, mode)) {
      const before = new Map(a.rows.map((r) => [r.source, _num(r.percentage)]));
      for (const r of b.rows) {
        const was = before.get(r.source);
        const now = _num(r.percentage);
        if (was == null || now == null || Math.abs(now - was) < min) continue;
        const pk = r.platform_key;
        items.push({
          day: b.day, at: _instantIso(b.at), scope: 'artist', platformKey: pk, source: r.source, before: was, after: now,
          change: Math.round((now - was) * 10) / 10, beforeDay: a.day, afterDay: b.day,
          text: _safe(`${W.platformName(pk)}: ${_cap(String(r.source))} ${was}% ${ARROW} ${now}%`,
            `${W.platformName(pk)}: one source ${was}% ${ARROW} ${now}%`),
          sourceFacts: SF.sourceFactsForAudienceWindow({ platform_key: pk, captured_at: b.at, period: null, source_origin: r.source_origin }),
        });
      }
    }
  }
  const titles = new Map(_all(db, 'SELECT id, title FROM releases WHERE account_id = ?', accountId).map((r) => [r.id, r.title]));
  const rel = _all(db, `SELECT release_id, platform_key, captured_at, period, kind, ref, name, pct, source
                          FROM release_sources WHERE account_id = ? AND pct IS NOT NULL`, accountId)
    .filter((r) => { const d = _dayOf(r.captured_at); return d && d <= toDay; });
  for (const list of _captures(rel, (r) => [r.release_id, r.platform_key, r.period].join('\u0002')).values()) {
    for (const [a, b] of _pairs(list, fromDay, toDay, mode)) {
      const before = new Map(a.rows.map((r) => [r.ref, _num(r.pct)]));
      for (const r of b.rows) {
        const was = before.get(r.ref);
        const now = _num(r.pct);
        if (was == null || now == null || Math.abs(now - was) < min) continue;
        const title = titles.get(r.release_id) || null;
        const head = `${W.platformName(r.platform_key)}${title ? `, ${_q(title)}` : ''}`;
        items.push({
          day: b.day, at: _instantIso(b.at), scope: 'release', releaseId: r.release_id, releaseTitle: title, platformKey: r.platform_key,
          period: r.period, source: r.name, ref: r.ref, before: was, after: now,
          change: Math.round((now - was) * 10) / 10, beforeDay: a.day, afterDay: b.day,
          text: _safe(`${head}: ${_cap(String(r.name))} ${was}% ${ARROW} ${now}%`,
            `${W.platformName(r.platform_key)}: one source of a song ${was}% ${ARROW} ${now}%`),
          sourceFacts: SF.sourceFactsForAudienceWindow({ platform_key: r.platform_key, captured_at: b.at, period: r.period, source: r.source }),
        });
      }
    }
  }
  return items.sort((x, y) => x.day.localeCompare(y.day) || Math.abs(y.change) - Math.abs(x.change)
    || String(x.platformKey).localeCompare(String(y.platformKey)) || String(x.source).localeCompare(String(y.source)));
}

function _cityKey(r) { return `${foldPlace(r.name)}|${String(r.code || '').toUpperCase()}`; }
function _top(rows) {
  return rows.filter((r) => _num(r.listeners) != null)
    .sort((a, b) => _num(b.listeners) - _num(a.listeners) || foldPlace(a.name).localeCompare(foldPlace(b.name)))
    .slice(0, WHAT_ELSE_RULES.CITY_TOP);
}

function _cityShifts(db, accountId, fromDay, toDay, ry, mode) {
  const rows = _all(db, `SELECT platform_key, captured_at, period, name, code, region, listeners, source
                           FROM audience_geo WHERE account_id = ? AND scope = 'city'`, accountId)
    .filter((r) => { const d = _dayOf(r.captured_at); return d && d <= toDay; });
  const byPeriod = _captures(rows, (r) => `${r.platform_key}\u0002${r.period == null ? '' : r.period}`);
  // The window compares one stored period per platform: one with a pair, the
  // newest later capture first, then the period's name.
  const chosen = new Map();
  for (const [g, list] of byPeriod) {
    const pairs = _pairs(list, fromDay, toDay, mode);
    if (!pairs.length) continue;
    const pk = g.split('\u0002')[0];
    if (mode === 'history') { chosen.set(g, pairs); continue; }
    const had = chosen.get(pk);
    const at = pairs[0][1].at;
    if (!had || at > had.at || (at === had.at && g < had.g)) chosen.set(pk, { g, at, pairs });
  }
  const items = [];
  for (const v of chosen.values()) {
    const pairs = Array.isArray(v) ? v : v.pairs;
    for (const [a, b] of pairs) {
      const ta = _top(a.rows);
      const tb = _top(b.rows);
      const ka = new Map(ta.map((r, i) => [_cityKey(r), i + 1]));
      const kb = new Map(tb.map((r, i) => [_cityKey(r), i + 1]));
      const pk = b.rows[0].platform_key;
      const period = b.rows[0].period == null ? null : b.rows[0].period;
      const facts = SF.sourceFactsForAudienceWindow({ platform_key: pk, captured_at: b.at, period, source: b.rows[0].source });
      const line = (r, change) => ({
        day: b.day, at: _instantIso(b.at), platformKey: pk, period, city: r.name, code: r.code || null, region: r.region || null, change,
        beforeRank: ka.get(_cityKey(r)) || null, afterRank: kb.get(_cityKey(r)) || null, beforeDay: a.day, afterDay: b.day,
        text: _safe(`${r.name} ${change} the top ${WHAT_ELSE_RULES.CITY_TOP} cities on ${W.platformName(pk)}`,
          `A city ${change} the top ${WHAT_ELSE_RULES.CITY_TOP} cities on ${W.platformName(pk)}`),
        sourceFacts: facts,
      });
      for (const r of tb) if (!ka.has(_cityKey(r))) items.push(line(r, 'entered'));
      for (const r of ta) if (!kb.has(_cityKey(r))) items.push(line(r, 'left'));
    }
  }
  return items.sort((x, y) => x.day.localeCompare(y.day) || String(x.platformKey).localeCompare(String(y.platformKey))
    || (x.change === y.change ? 0 : x.change === 'entered' ? -1 : 1) || String(x.city).localeCompare(String(y.city)));
}

function _median(values) {
  const v = values.slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Weeks are 7 Central days ending on `anchorDay`, anchorDay − 7, …; the loader
// returns every week ending in [fromDay, toDay] (the rate's population).
// _weekInWindow says which of them the window lists.
function _commentJumps(db, accountId, fromDay, toDay, ry, anchorDay) {
  const weeks = T.TIMING_RULES.BASE_RATE_WEEKS;
  const rows = _all(db, 'SELECT posted_at, captured_at FROM comments WHERE account_id = ? AND posted_at IS NOT NULL', accountId);
  const byDay = new Map();
  let earliest = null;
  for (const r of rows) {
    const d = _dayOf(r.posted_at);
    if (!d) continue;
    if (!earliest || d < earliest) earliest = d;
    const e = byDay.get(d) || { n: 0, newest: null, posted: null };
    e.n += 1;
    if (r.captured_at && (!e.newest || String(r.captured_at) > e.newest)) e.newest = String(r.captured_at);
    const at = _instantIso(r.posted_at);
    if (at && (!e.posted || at > e.posted)) e.posted = at;
    byDay.set(d, e);
  }
  const week = (end) => {
    let n = 0;
    let newest = null;
    let posted = null;
    for (let i = 0; i < 7; i += 1) {
      const e = byDay.get(cs.addDays(end, -i));
      if (!e) continue;
      n += e.n;
      if (e.newest && (!newest || e.newest > newest)) newest = e.newest;
      if (e.posted && (!posted || e.posted > posted)) posted = e.posted;
    }
    return { n, newest, posted };
  };
  const items = [];
  if (!earliest) return items;
  for (let end = anchorDay; end >= fromDay; end = cs.addDays(end, -7)) {
    if (end > toDay) continue;
    const prior = [];
    for (let k = 1; k <= weeks; k += 1) prior.push(cs.addDays(end, -7 * k));
    // Weeks before this Mac held any comment are not weeks of zero.
    if (earliest > prior[prior.length - 1]) continue;
    const cur = week(end);
    const median = _median(prior.map((p) => week(p).n));
    if (cur.n < WHAT_ELSE_RULES.COMMENT_JUMP_MIN || cur.n < WHAT_ELSE_RULES.COMMENT_JUMP_TIMES * median) continue;
    items.push({
      // Filed for the rate at the week's newest comment (when posted_at holds a time).
      day: end, at: cur.posted, weekFrom: cs.addDays(end, -6), weekTo: end, count: cur.n, median, weeks,
      text: `${cur.n} comments in the week to ${W.wDay(end, ry)} (a usual week had ${W.wCount(median)})`,
      sourceFacts: SF.sourceFactsForComments({ newestCapturedAt: cur.newest }),
    });
  }
  return items.reverse();
}

// A week is in the window when 4 or more of its 7 days are. A window shorter
// than 4 days lists only the week that holds its last day.
const WEEK_IN_WINDOW_DAYS = 4;
function _weekInWindow(item, fromDay, toDay) {
  if (cs.dayDiff(fromDay, toDay) + 1 < WEEK_IN_WINDOW_DAYS) return item.weekFrom <= toDay && item.weekTo >= toDay;
  const a = item.weekFrom > fromDay ? item.weekFrom : fromDay;
  const b = item.weekTo < toDay ? item.weekTo : toDay;
  return b >= a && cs.dayDiff(a, b) + 1 >= WEEK_IN_WINDOW_DAYS;
}

// ── capture lines ───────────────────────────────────────────────────────────

function _seriesName(key) {
  const [fam, pk] = key.split(':');
  if (key === 'gauge:spotify_ml') return 'Spotify monthly listeners';
  if (key === 'gauge:apple_plays_28d') return 'Apple Music plays, last 28 days';
  if (fam === 'streams') return `${W.platformName(pk)} plays`;
  const base = String(pk).toLowerCase().replace(/_\d+$/, '');
  return `${W.platformName(pk)} ${base === 'youtube' || base === 'youtubemusic' ? 'subscribers' : 'followers'}`;
}

function _seriesKeys(db, accountId) {
  // Through the corrections seam: a platform whose only reading is a typed
  // correction is still a series.
  const audience = _all(db, `SELECT DISTINCT s.platform_key FROM ${snapshotsFrom(db, 's')}
                              WHERE s.account_id = ? AND s.followers IS NOT NULL ORDER BY s.platform_key`, accountId)
    .map((r) => `audience:${r.platform_key}`);
  return [...audience, 'gauge:spotify_ml', 'gauge:apple_plays_28d', ...WB.STREAM_SERVICES.map((s) => `streams:${s}`)];
}

// A stream total whose song set only grew between two readings, read the same
// way (same family, method and window): the songs that joined, split into
// those never in an earlier reading of the loaded series (`added`) and those
// that were, then missed (`again`); else null. Losing a song, or any other
// change, stays a seam (usual.js seamBetween).
function _songsJoined(a, b, seenBefore) {
  if (!a.parts || !b.parts || a.family !== b.family || a.method !== b.method || a.window !== b.window) return null;
  const before = Object.keys(a.parts);
  const after = new Set(Object.keys(b.parts));
  if (!before.every((k) => after.has(k)) || after.size === before.length) return null;
  const joined = [...after].filter((k) => !(k in a.parts));
  const again = joined.filter((k) => seenBefore.has(k)).length;
  return { added: joined.length - again, again };
}

function _readingLines(db, accountId, fromDay, toDay, ry) {
  const items = [];
  for (const key of _seriesKeys(db, accountId)) {
    const sp = WB.seriesPoints(db, { accountId, key, until: toDay });
    if (!sp || !sp.points.length) continue;
    const { list } = U.prepareReadings(sp.points, { kind: sp.kind, rounding: sp.rounding, window: sp.window });
    const name = _seriesName(key);
    const pk = key.split(':')[1];
    const seen = new Set(); // songs in any reading before `a`
    for (let i = 1; i < list.length; i += 1) {
      const a = list[i - 1];
      const b = list[i];
      if (i >= 2 && list[i - 2].parts) for (const k of Object.keys(list[i - 2].parts)) seen.add(k);
      const days = b.day - a.day;
      const facts = SF.sourceFactsForSeriesPoint(b, { platformKey: pk, rounding: sp.rounding });
      const between = `between the ${W.wDay(a.date, ry)} and ${W.wDay(b.date, ry)} readings`;
      if (days > U.USUAL_RULES.GAP_DAYS && a.date < toDay && b.date > fromDay) {
        items.push({ type: 'gap', day: b.date, seriesKey: key, from: a.date, to: b.date, days,
          text: `${name}: no reading for ${days} days, ${between}`, sourceFacts: facts });
      }
      const seam = U.seamBetween(a, b);
      const joined = seam === 'method_seam' ? _songsJoined(a, b, seen) : null;
      if (joined && _inside(b.date, fromDay, toDay)) {
        const { added, again } = joined;
        if (added) {
          items.push({ type: 'songs-added', day: b.date, seriesKey: key, from: a.date, to: b.date, added,
            text: `${name}: ${added} more ${added === 1 ? 'song' : 'songs'} counted from ${W.wDay(b.date, ry)}`, sourceFacts: facts });
        }
        if (again) {
          items.push({ type: 'songs-counted-again', day: b.date, seriesKey: key, from: a.date, to: b.date, again,
            text: `${name}: ${again} ${again === 1 ? 'song' : 'songs'} counted again from ${W.wDay(b.date, ry)}`, sourceFacts: facts });
        }
      } else if (seam && !joined && _inside(b.date, fromDay, toDay)) {
        items.push({ type: 'seam', day: b.date, seriesKey: key, from: a.date, to: b.date, seam,
          text: `${name}: ${SEAM_WORDS[seam] || 'read a different way'} ${between}`, sourceFacts: facts });
      }
    }
  }
  return items;
}

function _captureLines(db, { accountId, fromDay, toDay, ry, now, runQuality, seriesLine }) {
  const items = [];
  let art = null;
  try {
    const led = loadRunLedger({ db, now, accountId, from: fromDay, to: toDay });
    art = (led.artists || []).find((a) => a.accountId === accountId) || null;
  } catch (_) { art = null; }
  if (art) {
    for (const o of art.outages || []) {
      items.push({ type: 'outage', day: o.from, from: o.from, to: o.to, minor: !!o.minor, ongoing: !!o.ongoing,
        text: _safe(o.title, `${o.label}: runs failed from ${W.wDay(o.from, ry)}`), sourceFacts: _recordFacts(null) });
    }
    for (const q of art.quietSpans || []) {
      items.push({ type: 'quiet', day: q.from, from: q.from, to: q.to, days: q.days,
        text: _safe(q.title, `No runs recorded from ${W.wDay(q.from, ry)}`), sourceFacts: _recordFacts(null) });
    }
  }
  const imports = D._loadImports(db, accountId, _ms(cs.addDays(fromDay, -1)), _ms(cs.addDays(toDay, 1), true))
    .map((im) => ({ im, day: _dayOf(im.created_at) }))
    .filter((x) => _inside(x.day, fromDay, toDay));
  for (const { im, day } of imports) {
    const id = String(im.id);
    const rows = _num(im.row_count);
    items.push({ type: 'import', day, importId: id, service: im.service, sourceFile: im.source_file || null, rowCount: rows,
      text: `${W.platformName(im.service)} plays file imported ${W.wDay(day, ry)}${rows != null ? ` (${W.wCount(rows)} ${rows === 1 ? 'row' : 'rows'})` : ''}`,
      sourceFacts: _recordFacts('imported') });
    if (typeof runQuality === 'function') {
      let lines = null;
      try { lines = runQuality(id); } catch (_) { lines = null; }
      for (const l of Array.isArray(lines) ? lines : []) {
        if (!l || typeof l.text !== 'string' || !l.text || T.causalVerbIn(l.text)) continue;
        items.push({ type: 'run-quality', day, importId: id, text: l.text, sourceFacts: _recordFacts('imported') });
      }
    }
  }
  items.push(..._readingLines(db, accountId, fromDay, toDay, ry));
  if (seriesLine) items.push(seriesLine);
  const order = { outage: 0, quiet: 1, import: 2, 'run-quality': 2, gap: 3, seam: 4, 'songs-added': 4, 'songs-counted-again': 4, 'no-reading-in-window': 5 };
  return items.map((it, i) => [it, i])
    .sort(([a, ia], [b, ib]) => String(a.day).localeCompare(String(b.day)) || (order[a.type] - order[b.type]) || ia - ib)
    .map(([it]) => it);
}

// ── the base rate ───────────────────────────────────────────────────────────

function _platformOfKey(key) { return String(key || '').split(':')[1] || ''; }

function _rateText(meta, br) {
  if (!br.intervals) return 'Too few weekly readings to compare yet';
  if (!br.enough) return `Too few weeks with ${meta.few} to compare yet`;
  const w = br.window ? br.window.weeks : null;
  const head = w === br.intervals
    ? `${meta.lead} ${br.withPosts} of the last ${br.intervals} weeks`
    : `${meta.lead} ${br.withPosts} of ${br.intervals} weekly intervals in the last ${w} weeks`;
  return br.withPostsNoJump != null ? `${head}; ${br.withPostsNoJump} of those had no unusual move` : head;
}

/**
 * loadWhatElse(db, opts) — see the header.
 *   opts { accountId, from, to ('YYYY-MM-DD', both included, Central days),
 *          seriesKey (a weekly-brief seriesPoints key) = null, now,
 *          runQuality ((importId) => [{ text }] | null) = null }
 * A span over 120 days, or from after to → { available: false, reason: 'span' }.
 */
function loadWhatElse(db, { accountId, from, to, seriesKey = null, now, runQuality = null } = {}) {
  if (!db) return { available: false, reason: 'no-db' };
  if (!DAY_RE.test(String(from || '')) || !DAY_RE.test(String(to || ''))) return { available: false, reason: 'bad-range' };
  const span = cs.dayDiff(from, to);
  if (span == null || span < 0 || span > WHAT_ELSE_RULES.MAX_SPAN_DAYS) return { available: false, reason: 'span' };
  if (!accountId || !_all(db, 'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL', accountId).length) {
    return { available: false, reason: 'unknown-account' };
  }
  const clock = cs.resolveNow(db, now);
  // Nothing dated after today has happened yet.
  const toDay = clock.now && clock.now < to ? clock.now : to;
  const fromDay = from;
  const ry = Number(to.slice(0, 4));

  // The series, cut at `to`, and the one usual its base rate is judged by.
  let reason = null;
  let rate = null;
  const sp = typeof seriesKey === 'string' && seriesKey ? WB.seriesPoints(db, { accountId, key: seriesKey, until: to }) : null;
  const hasPoints = !!(sp && sp.points.some((p) => _num(p.value) != null));
  const last = hasPoints ? sp.points.filter((p) => _num(p.value) != null).at(-1) : null;
  const lastFacts = last ? SF.sourceFactsForSeriesPoint(last, { platformKey: _platformOfKey(seriesKey), rounding: sp.rounding }) : null;
  // Judged against today when the window runs past it: no reading can be newer.
  const staleDays = last ? cs.dayDiff(last.date, toDay) : null;
  if (typeof seriesKey !== 'string' || !seriesKey) reason = 'no-series';
  else if (isRoundedService(_platformOfKey(seriesKey))) reason = 'rounded-counts';
  else if (!hasPoints) reason = 'no-series';
  else if (sp.rounding === 'k_display') reason = 'rounded-counts';
  else if (staleDays != null && staleDays > RECENT_READING_DAYS) reason = 'no-recent-reading';
  else {
    const opts = { kind: sp.kind, rounding: sp.rounding, window: sp.window, endDate: to };
    const usual = U.usualFor(sp.points, opts);
    // The rate's weeks end at the base of the newest hop: they too must end
    // near the window, or "the last 12 weeks" would be weeks long gone.
    const baseDay = usual.comparison && usual.comparison.base ? usual.comparison.base.date : null;
    if (baseDay && cs.dayDiff(baseDay, toDay) > RECENT_READING_DAYS) reason = 'no-recent-reading';
    else rate = { sp, opts, usual };
  }
  // Items are loaded back to the base rate's oldest week (12 weeks before the
  // base reading of the newest hop), and a day more.
  const base = rate && rate.usual.comparison && rate.usual.comparison.base ? rate.usual.comparison.base.date : null;
  const histDay = base ? cs.addDays(base, -(T.TIMING_RULES.BASE_RATE_WEEKS * 7) - 1) : fromDay;
  const loadFrom = histDay < fromDay ? histDay : fromDay;

  const loaders = {
    posts: (a, b) => _posts(db, accountId, a, b, ry),
    releases: (a, b) => _releases(db, accountId, a, b, ry),
    placements: (a, b) => _placements(db, accountId, a, b, ry),
    pitches: (a, b) => _pitches(db, accountId, a, b, ry),
    shows: (a, b) => _shows(db, accountId, a, b, ry),
    notes: (a, b) => _notes(db, accountId, a, b, ry),
    'comment-jump': (a, b) => _commentJumps(db, accountId, a, b, ry, toDay),
  };
  // The series has no reading inside the window: say so, and name the last
  // one before it. True for a past window too: later readings may exist.
  let seriesLine = null;
  if (last && last.date < fromDay) {
    seriesLine = { type: 'no-reading-in-window', day: fromDay, seriesKey, lastBefore: last.date,
      text: `${_seriesName(seriesKey)}: no reading in this window; the last before it was ${W.wDay(last.date, ry)}`, sourceFacts: lastFacts };
  } else if (sp && !hasPoints) {
    // Nothing on or before `to`; only a series read after the window is named.
    const later = WB.seriesPoints(db, { accountId, key: seriesKey });
    if (later && later.points.some((p) => _num(p.value) != null)) {
      seriesLine = { type: 'no-reading-in-window', day: fromDay, seriesKey, lastBefore: null,
        text: `${_seriesName(seriesKey)}: no reading in or before this window`,
        sourceFacts: SF.sourceFactsForSeriesPoint(null, { platformKey: _platformOfKey(seriesKey), rounding: sp.rounding }) };
    }
  }
  const groups = [];
  for (const meta of KINDS) {
    if (meta.kind === 'capture') {
      const items = _captureLines(db, { accountId, fromDay, toDay, ry, now: clock.now, runQuality, seriesLine });
      if (items.length) {
        groups.push({ kind: meta.kind, label: meta.label, measurement: true, items,
          baseRate: null, baseRateReason: 'measurement', baseRateText: null });
      }
      continue;
    }
    let items;
    let all;
    if (meta.kind === 'source-shift' || meta.kind === 'city-shift') {
      const fn = meta.kind === 'source-shift' ? _sourceShifts : _cityShifts;
      items = fn(db, accountId, fromDay, toDay, ry, 'window');
      all = rate ? fn(db, accountId, loadFrom, toDay, ry, 'history') : [];
    } else {
      all = loaders[meta.kind](loadFrom, toDay);
      items = meta.kind === 'comment-jump'
        ? all.filter((i) => _weekInWindow(i, fromDay, toDay))
        : all.filter((i) => _inside(i.day, fromDay, toDay));
    }
    if (!items.length) continue;
    let baseRate = null;
    if (rate) {
      // Each item at its stored instant; only a record that stores a day and
      // no time is filed at noon UTC on that day.
      const br = T.baseRate(rate.sp.points, all.map((i) => ({ publishedAt: i.at || _noon(i.day) })), rate.usual, rate.opts);
      baseRate = { ...br, text: _rateText(meta, br) };
    }
    groups.push({
      kind: meta.kind, label: meta.label, measurement: false, items,
      baseRate, baseRateReason: baseRate ? null : reason,
      baseRateText: baseRate ? baseRate.text : (reason === 'no-recent-reading' ? NO_RECENT_TEXT : null),
    });
  }

  // The series' newest reading on or before `to`, with or without a rate.
  const sourceFacts = lastFacts;
  return {
    available: true,
    window: { from, to },
    groups,
    heldHere: heldHere(HELD_TABLES.slice()),
    sourceFacts,
  };
}

module.exports = { loadWhatElse, WHAT_ELSE_RULES, _rateText, _KINDS: KINDS };
