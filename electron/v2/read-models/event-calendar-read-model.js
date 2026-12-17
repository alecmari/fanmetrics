'use strict';

// Event calendar read model (PLAN-1.7 §4.3 "One calendar view"). 1.7 data
// foundation 2026-10-01. Backend only: no IPC is wired yet.
//
// NOT the 1.6 posts calendar (calendar-read-model.js), which stays as it is.
// This is the calm, layered month: releases are the strong marks, posts are
// small dots (a count per day, never a list), events are labelled chips, and
// travel / personal are optional layers that are off unless asked for.
//
// READ-ONLY. Every day is a Central day (D13). Events come from
// events-read-model (so cancelled, merged, deleted and unticked-calendar rows
// are already gone, and every event carries UTC + Central + local display).
//
// API (args, ctx?) with ctx = { db?, now? }; a missing DB -> null.
//   loadEventCalendar({ from, to, accountIds?, layers?, countFrom?, countTo? })
//     -> { available, from, to, countFrom, countTo,
//          layers: [{ key, on, count, inReports, connected, detail? }],
//          windows: [{ id, accountId, releaseRef, title, startDay, endDay, clippedStart, clippedEnd, releaseDay }],
//          days: { 'YYYY-MM-DD': { events: [view], releases: [mark], windows: [mark], posts: { count, byAccount } } } }
//     days{} cover from..to (the 5-6 week grid); every count covers only
//     countFrom..countTo (default from..to: "this month" on a month grid),
//     which must lie inside from..to (else error 'bad-count-range'). A post
//     stamped after now (ctx.now, default the clock) is neither a dot nor
//     counted, as in dayPosts.
//     layers[].count: shows / press / other / travel / personal = events
//     (a Google hold is not counted on any layer: detail.holds); releases = release DAYS
//     only (detail = { windows, milestones }); posts = posts.
//     layers[].connected: the layer has a source at all, so the figure strip
//     can say "not connected" instead of 0 (shows / press: a ticked calendar
//     of that kind, or a manual / email event of that layer; travel /
//     personal: a ticked calendar of that kind; releases / posts / other:
//     always, they are the app's own data).
//     windows: each release window once, for a continuous lane; per-day
//     window marks stay for compatibility (edge 'start' / 'end' / 'only' on
//     a true first / last day, 'continues' where the range clips it).
//   dayPosts({ day, accountIds? })  -> { available, day, posts: [{ id, accountId, platform, basePlatform,
//       publishedAt, centralTime, firstLine, coverUrl, url }], more }
//     The post-dot hover and the day list: that Central day's posts, oldest
//     first, at most 50, never one published after now.
//   calendarStatus()  -> { available, connected, sources: [{ id, displayName, kind, accountId, accountEmail,
//       enabled, lastSyncAt, lastError, needsReauth }], needsReauth, kindsTicked, lastReadAt }
// layers: a list of keys to switch on; default DEFAULT_LAYERS. Keys:
//   shows (type show) · press (press, radio/TV/sync) · releases (releases,
//   release windows, release-milestone events) · posts · other (campaign,
//   other) · travel · personal (the last two never reach reports).

const { tryDb } = require('../db/helpers/db-safe');
const { centralDayKey } = require('./_date-utils');
const { listEvents } = require('./events-read-model');

const LAYER_KEYS = Object.freeze(['shows', 'press', 'releases', 'posts', 'other', 'travel', 'personal']);
const DEFAULT_LAYERS = Object.freeze(['shows', 'press', 'releases', 'posts', 'other']);
const NEVER_IN_REPORTS = new Set(['travel', 'personal']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function _db(ctx) { return (ctx && ctx.db) || tryDb(); }
function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
// ctx.now (ISO / Date / ms) or the clock; a bad value is the clock, never a throw.
function _nowMs(ctx) {
  const v = ctx && ctx.now;
  const ms = v == null ? NaN : (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));
  return Number.isNaN(ms) ? Date.now() : ms;
}
function _addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The calendar layer an event view belongs to. */
function layerOf(v) {
  if (v.layer === 'travel' || v.layer === 'personal') return v.layer;
  if (v.type === 'show') return 'shows';
  if (v.type === 'press' || v.type === 'radio_tv_sync') return 'press';
  if (v.type === 'release_milestone') return 'releases';
  return 'other';
}

function _accountFilter(col, accountIds, binds) {
  if (accountIds == null) return '';
  const ids = (Array.isArray(accountIds) ? accountIds : [accountIds]).filter((x) => typeof x === 'string' && x);
  if (!ids.length) return ' AND 0';
  binds.push(...ids);
  return ` AND ${col} IN (${ids.map(() => '?').join(', ')})`;
}

// Which layers have a source at all (see layers[].connected).
function _connected(db) {
  const out = { shows: false, press: false, releases: true, posts: true, other: true, travel: false, personal: false };
  if (_hasTable(db, 'calendar_sources')) {
    for (const r of db.prepare('SELECT DISTINCT kind FROM calendar_sources WHERE enabled = 1').all()) out[r.kind] = true;
  }
  if (_hasTable(db, 'events')) {
    const manual = (types) => !!db.prepare(`SELECT 1 FROM events WHERE source <> 'google' AND deleted_at IS NULL AND layer = 'main'
                                              AND type IN (${types.map(() => '?').join(', ')}) LIMIT 1`).get(...types);
    if (!out.shows) out.shows = manual(['show']);
    if (!out.press) out.press = manual(['press', 'radio_tv_sync']);
  }
  return out;
}

function loadEventCalendar({ from, to, accountIds = null, layers = null, countFrom = null, countTo = null } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  const on = new Set((Array.isArray(layers) ? layers : DEFAULT_LAYERS).filter((k) => LAYER_KEYS.includes(k)));
  const counts = Object.fromEntries(LAYER_KEYS.map((k) => [k, 0]));
  const detail = {
    shows: { holds: 0 }, press: { holds: 0 }, other: { holds: 0 }, travel: { holds: 0 }, personal: { holds: 0 },
    releases: { windows: 0, milestones: 0 },
  };
  const days = {};
  const windows = [];
  let connected = null;
  const cf = countFrom == null ? from : countFrom;
  const ct = countTo == null ? to : countTo;
  const dayOf = (d) => {
    if (!days[d]) days[d] = { events: [], releases: [], windows: [], posts: { count: 0, byAccount: {} } };
    return days[d];
  };
  const shape = (available, extra = {}) => ({
    available, from, to, countFrom: cf, countTo: ct,
    layers: LAYER_KEYS.map((key) => ({
      key, on: on.has(key), count: counts[key], inReports: !NEVER_IN_REPORTS.has(key),
      connected: connected ? connected[key] : false, ...(detail[key] ? { detail: detail[key] } : {}),
    })),
    windows, days, ...extra,
  });
  if (!DAY_RE.test(String(from || '')) || !DAY_RE.test(String(to || '')) || from > to) return shape(true, { error: 'bad-range' });
  // The count range must lie inside the loaded range: nothing outside from..to
  // is read, so a wider count would silently undercount.
  if (!DAY_RE.test(String(cf)) || !DAY_RE.test(String(ct)) || cf > ct || cf < from || ct > to) {
    return shape(true, { error: 'bad-count-range' });
  }
  connected = _connected(db);
  // Counted only inside countFrom..countTo (a day, or a span that overlaps it).
  const inCount = (d) => d >= cf && d <= ct;
  const overlaps = (a, b) => a <= ct && b >= cf;

  // Events (every layer is counted, so a switched-off layer can say "3").
  const ev = listEvents({ from, to, accountIds }, { db });
  if (ev && ev.available) {
    for (const v of ev.events) {
      const key = layerOf(v);
      if (overlaps(v.centralDay, v.centralEndDay || v.centralDay)) {
        // A hold is never counted, on any layer (a held milestone is not a
        // release fact either); event layers say how many as detail.holds.
        if (v.tentative) { if (detail[key] && 'holds' in detail[key]) detail[key].holds += 1; }
        else if (key === 'releases') detail.releases.milestones += 1;
        else counts[key] += 1;
      }
      if (!on.has(key)) continue;
      // A multi-day event (all-day, or timed past midnight) sits on each of its days in range.
      const last = v.centralEndDay || v.centralDay;
      for (let d = v.centralDay < from ? from : v.centralDay; d <= last && d <= to; d = _addDays(d, 1)) {
        dayOf(d).events.push({ ...v, calendarLayer: key });
      }
    }
  }

  // Releases: the strong marks. release_date is a day (or a UTC-midnight stamp
  // of one); centralDayKey keeps it on its written day.
  if (_hasTable(db, 'releases')) {
    const binds = [_addDays(from, -1), _addDays(to, 1)];
    const rows = db.prepare(`SELECT id, account_id, title, release_type, release_date FROM releases
                              WHERE release_date IS NOT NULL AND substr(release_date, 1, 10) BETWEEN ? AND ?
                              ${_accountFilter('account_id', accountIds, binds)}
                              ORDER BY release_date, title`).all(...binds);
    for (const r of rows) {
      const d = centralDayKey(r.release_date);
      if (!d || d < from || d > to) continue;
      if (inCount(d)) counts.releases += 1;
      if (on.has('releases')) {
        dayOf(d).releases.push({ id: r.id, accountId: r.account_id, title: r.title, releaseType: r.release_type, day: d });
      }
    }
  }
  if (_hasTable(db, 'release_windows')) {
    const binds = [to, from];
    // release_ref has no FK (059); a window whose release is gone has no releaseDay.
    const join = _hasTable(db, 'releases') ? 'LEFT JOIN releases r ON r.id = w.release_ref' : '';
    const rows = db.prepare(`SELECT w.id, w.account_id, w.release_ref, w.release_title, w.start_day, w.end_day,
                                    ${join ? 'r.release_date' : 'NULL AS release_date'}
                               FROM release_windows w ${join}
                              WHERE w.cleared_at IS NULL AND w.start_day <= ? AND w.end_day >= ?
                              ${_accountFilter('w.account_id', accountIds, binds)}
                              ORDER BY w.start_day`).all(...binds);
    for (const w of rows) {
      if (overlaps(w.start_day, w.end_day)) detail.releases.windows += 1;
      if (!on.has('releases')) continue;
      const clippedStart = w.start_day < from;
      const clippedEnd = w.end_day > to;
      const mark = { id: w.id, accountId: w.account_id, releaseRef: w.release_ref, title: w.release_title, startDay: w.start_day, endDay: w.end_day };
      windows.push({ ...mark, clippedStart, clippedEnd, releaseDay: w.release_date ? centralDayKey(w.release_date) : null });
      // Per-day marks (compatibility): an end cap only on a TRUE first / last day.
      const first = clippedStart ? from : w.start_day;
      const last = clippedEnd ? to : w.end_day;
      const edgeOf = (isStart, isEnd) => (isStart && isEnd ? 'only' : isStart ? 'start' : isEnd ? 'end' : 'continues');
      if (first === last) dayOf(first).windows.push({ ...mark, edge: edgeOf(!clippedStart, !clippedEnd) });
      else {
        dayOf(first).windows.push({ ...mark, edge: edgeOf(!clippedStart, false) });
        dayOf(last).windows.push({ ...mark, edge: edgeOf(false, !clippedEnd) });
      }
    }
  }

  // Posts: small dots, a count per Central day. A post stamped after now is
  // not counted (dayPosts never lists one, so the dot and its list agree).
  if (_hasTable(db, 'posts')) {
    const nowMs = _nowMs(ctx);
    const binds = [`${_addDays(from, -1)}T00:00:00`, `${_addDays(to, 2)}T00:00:00`];
    const rows = db.prepare(`SELECT account_id, published_at FROM posts
                              WHERE deleted_at IS NULL AND published_at IS NOT NULL
                                AND published_at >= ? AND published_at < ?
                              ${_accountFilter('account_id', accountIds, binds)}`).all(...binds);
    for (const p of rows) {
      const d = centralDayKey(p.published_at);
      if (!d || d < from || d > to || Date.parse(p.published_at) > nowMs) continue;
      if (inCount(d)) counts.posts += 1;
      if (!on.has('posts')) continue;
      const slot = dayOf(d).posts;
      slot.count += 1;
      slot.byAccount[p.account_id] = (slot.byAccount[p.account_id] || 0) + 1;
    }
  }

  return shape(!!(ev && ev.available));
}

const DAY_POSTS_LIMIT = 50;
const _timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });

/** One Central day's posts, oldest first (the dot hover and the day list). */
function dayPosts({ day, accountIds = null } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!DAY_RE.test(String(day || ''))) return { available: true, day, posts: [], more: false, error: 'bad-day' };
  if (!_hasTable(db, 'posts')) return { available: false, day, posts: [], more: false };
  const nowMs = _nowMs(ctx);
  // A Central day lies inside [day - 1, day + 2) in UTC; centralDayKey decides.
  const binds = [`${_addDays(day, -1)}T00:00:00`, `${_addDays(day, 2)}T00:00:00`];
  const rows = db.prepare(`SELECT id, account_id, platform_key, base_platform, published_at, caption, title, description, url,
                                  json_extract(payload_json, '$.cover') AS cover_url
                             FROM posts
                            WHERE deleted_at IS NULL AND published_at IS NOT NULL
                              AND published_at >= ? AND published_at < ?
                            ${_accountFilter('account_id', accountIds, binds)}
                            ORDER BY published_at, id`).all(...binds)
    .filter((p) => centralDayKey(p.published_at) === day && !(Date.parse(p.published_at) > nowMs));
  const posts = rows.slice(0, DAY_POSTS_LIMIT).map((p) => {
    const text = String(p.caption || p.title || p.description || '').trim();
    const ms = Date.parse(p.published_at);
    return {
      id: p.id, accountId: p.account_id, platform: p.platform_key, basePlatform: p.base_platform, publishedAt: p.published_at,
      centralTime: Number.isNaN(ms) ? null : _timeFmt.format(new Date(ms)).replace(/\s/g, ' '),
      firstLine: text ? text.split('\n')[0].slice(0, 200) : null,
      coverUrl: typeof p.cover_url === 'string' ? p.cover_url : null,
      url: p.url || null,
    };
  });
  return { available: true, day, posts, more: rows.length > DAY_POSTS_LIMIT };
}

/**
 * The calendar connection, for the empty state, "not connected" figures,
 * the Travel toggle, "read 2 min ago" and "Google Calendar needs you to sign
 * in again". Read-only; before 068 -> { available: false }.
 */
function calendarStatus(ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!_hasTable(db, 'calendar_sources')) {
    return { available: false, connected: false, sources: [], needsReauth: false, kindsTicked: [], lastReadAt: null };
  }
  const st = _hasTable(db, 'calendar_sync_state');
  const sources = db.prepare(`SELECT s.id, s.display_name, s.kind, s.account_id, s.account_email, s.enabled,
                                     ${st ? 'x.last_sync_at, x.last_error, x.needs_reauth' : 'NULL AS last_sync_at, NULL AS last_error, 0 AS needs_reauth'}
                                FROM calendar_sources s ${st ? 'LEFT JOIN calendar_sync_state x ON x.source_id = s.id' : ''}
                               ORDER BY s.enabled DESC, s.display_name, s.id`).all()
    .map((r) => ({
      id: r.id, displayName: r.display_name || null, kind: r.kind, accountId: r.account_id || null, accountEmail: r.account_email,
      enabled: r.enabled === 1, lastSyncAt: r.last_sync_at || null, lastError: r.last_error || null, needsReauth: r.needs_reauth === 1,
    }));
  const ticked = sources.filter((s) => s.enabled);
  const reads = ticked.map((s) => s.lastSyncAt).filter(Boolean).sort();
  return {
    available: true,
    connected: sources.length > 0,
    sources,
    needsReauth: ticked.some((s) => s.needsReauth),
    kindsTicked: [...new Set(ticked.map((s) => s.kind))].sort(),
    lastReadAt: reads.length ? reads[reads.length - 1] : null,
  };
}

module.exports = { loadEventCalendar, dayPosts, calendarStatus, layerOf, LAYER_KEYS, DEFAULT_LAYERS };
