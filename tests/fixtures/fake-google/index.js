'use strict';

// In-process fake of the Google endpoints the calendar engine reads
// (oauth2 token refresh, calendarList.list, events.list). TEST ONLY: no
// sockets, no network. fetchImpl matches connectors/fetch.js
// _fetchWithTimeout: it resolves { ok, status, json } and never throws.
//
// The fake keeps a change counter. Every write (add / edit / cancel / move /
// delete) bumps it and stamps the row; a syncToken is "everything after
// counter N", so an incremental read returns exactly what changed, deleted
// rows included (as status 'cancelled'). expireSyncTokens() makes every token
// issued so far answer 410 Gone.
//
// Scripting: failNext(match, [{ status, json?, headers? }, ...]) queues responses for
// requests whose URL contains `match`; each queued response is used once.
//
//   const g = createFakeGoogle({ pageSize: 50 });
//   g.addCalendar('shows@group', { summary: 'Shows', timeZone: 'America/Chicago' });
//   g.addEvent('shows@group', { id, summary, start, end, location });
//   g.addWeekly('rehearsals@group', { id, summary, firstStart, durationMin, tz, count });
//     steps by the WALL clock in tz, as a real weekly series does: 6 pm stays
//     6 pm across a daylight-saving change.
//   g.cancelInstance(cal, eventId, originalStartIso) / g.moveInstance(cal, eventId, originalStartIso, { start, end })
//   g.editEvent(cal, id, patch) / g.deleteEvent(cal, id)
//   g.endSeries(cal, id, untilIso)  "end the series": instances from untilIso on
//     become deletion stubs.
//   g.splitSeries(cal, id, fromIso, { summary?, firstStart?, durationMin? })
//     "this and all following": ends the series at fromIso and starts a new
//     one, `${id}_R<compact fromIso>`, with the same number of instances.
//   g.revokeRefreshToken() / g.expireAccessTokens() / g.expireSyncTokens()
//   g.requests -> [{ method, path, query, auth }] (auth: 'bearer' | 'none'; never the token)
//
// STRICT, so documented Google behaviour is enforced, not assumed: a
// non-GET to the Calendar API is refused (405); a syncToken with
// timeMin / timeMax is a 400; a page token from before expireSyncTokens()
// answers 410; a windowed read filters timeMin by END time and timeMax by
// start time, as Google does.

const API = 'https://www.googleapis.com/calendar/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

function _compactUtc(iso) {
  return new Date(Date.parse(iso)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

// Local wall-clock parts of a UTC instant in tz.
function _wallParts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, mo: p.month, d: p.day, h: p.hour === 24 ? 0 : p.hour, mi: p.minute, s: p.second };
}
// The UTC instant of a wall time in tz (the earlier one in a repeated hour).
function _wallToUtc({ y, mo, d, h, mi, s }, tz) {
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = target;
  for (let i = 0; i < 3; i += 1) {
    const w = _wallParts(guess, tz);
    const off = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - guess;
    guess = target - off;
  }
  return guess;
}

function createFakeGoogle({ pageSize = 250, refreshToken = 'rt-good' } = {}) {
  let counter = 0;
  let tokenEpoch = 0; // sync tokens issued before this epoch answer 410
  let accessN = 0;
  const validAccess = new Set();
  let refreshValid = true;
  const calendars = new Map(); // id -> { summary, timeZone, rows: Map(id -> row) }
  const queued = [];
  const requests = [];
  const series = new Map(); // `${cal}|${id}` -> { summary, durationMin, tz, location }

  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: body });

  function _touch(row) {
    counter += 1;
    row._seq = counter;
    row.etag = `"e${counter}"`;
    row.updated = new Date(Date.UTC(2026, 9, 1, 0, 0, counter)).toISOString();
    return row;
  }

  function addCalendar(id, { summary = id, timeZone = 'America/Chicago', primary = false } = {}) {
    calendars.set(id, { summary, timeZone, primary, rows: new Map() });
  }
  function _cal(id) {
    const c = calendars.get(id);
    if (!c) throw new Error(`fake-google: no calendar ${id}`);
    return c;
  }
  function addEvent(calId, item) {
    const row = _touch({ status: 'confirmed', ...JSON.parse(JSON.stringify(item)) });
    _cal(calId).rows.set(row.id, row);
    return row;
  }
  /** A weekly series expanded as singleEvents=true returns it: one row per instance. */
  function addWeekly(calId, { id, summary, firstStart, durationMin = 60, tz, count, location = null }) {
    series.set(`${calId}|${id}`, { summary, durationMin, tz, location });
    const wall = _wallParts(Date.parse(firstStart), tz);
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const day = new Date(Date.UTC(wall.y, wall.mo - 1, wall.d + i * 7));
      const startMs = _wallToUtc({ ...wall, y: day.getUTCFullYear(), mo: day.getUTCMonth() + 1, d: day.getUTCDate() }, tz);
      const startIso = new Date(startMs).toISOString();
      out.push(addEvent(calId, {
        id: `${id}_${_compactUtc(startIso)}`,
        recurringEventId: id,
        originalStartTime: { dateTime: startIso, timeZone: tz },
        summary,
        location,
        start: { dateTime: startIso, timeZone: tz },
        end: { dateTime: new Date(startMs + durationMin * 60_000).toISOString(), timeZone: tz },
      }));
    }
    return out;
  }
  function _instance(calId, eventId, originalStartIso) {
    return _cal(calId).rows.get(`${eventId}_${_compactUtc(originalStartIso)}`);
  }
  function cancelInstance(calId, eventId, originalStartIso) {
    const row = _instance(calId, eventId, originalStartIso);
    row.status = 'cancelled';
    return _touch(row);
  }
  function moveInstance(calId, eventId, originalStartIso, { start, end }) {
    const row = _instance(calId, eventId, originalStartIso);
    row.start = { ...start };
    row.end = { ...end };
    return _touch(row);
  }
  function editEvent(calId, id, patch) {
    const row = _cal(calId).rows.get(id);
    Object.assign(row, JSON.parse(JSON.stringify(patch)));
    return _touch(row);
  }
  /** Deleted: Google keeps a stub ({ id, status: 'cancelled' }) for showDeleted reads. */
  function deleteEvent(calId, id) {
    const c = _cal(calId);
    const row = c.rows.get(id);
    const stub = _touch({ id: row.id, status: 'cancelled' });
    stub._start = row.start;
    stub._end = row.end;
    c.rows.set(id, stub);
    return stub;
  }

  // Live instances of a series whose original start is at or after fromMs.
  function _seriesFrom(calId, id, fromMs) {
    return [...(_cal(calId).rows.values())]
      .filter((r) => r.recurringEventId === id && r.status !== 'cancelled' && r.originalStartTime && Date.parse(r.originalStartTime.dateTime || `${r.originalStartTime.date}T00:00:00Z`) >= fromMs);
  }
  function endSeries(calId, id, untilIso) {
    const dropped = _seriesFrom(calId, id, Date.parse(untilIso));
    for (const r of dropped) deleteEvent(calId, r.id);
    return dropped.length;
  }
  function splitSeries(calId, id, fromIso, patch = {}) {
    const meta = series.get(`${calId}|${id}`);
    if (!meta) throw new Error(`fake-google: no series ${id}`);
    const count = endSeries(calId, id, fromIso);
    const newId = `${id}_R${_compactUtc(fromIso)}`;
    addWeekly(calId, {
      id: newId, summary: patch.summary || meta.summary, firstStart: patch.firstStart || fromIso,
      durationMin: patch.durationMin || meta.durationMin, tz: meta.tz, count, location: meta.location,
    });
    return newId;
  }

  function failNext(match, responses) {
    for (const r of responses) queued.push({ match, ...r });
  }

  function _token(body) {
    const p = new URLSearchParams(body || '');
    if (p.get('grant_type') !== 'refresh_token') return json(400, { error: 'unsupported_grant_type' });
    if (!refreshValid || p.get('refresh_token') !== refreshToken) {
      return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
    }
    accessN += 1;
    const at = `at-${accessN}`;
    validAccess.add(at);
    return json(200, { access_token: at, expires_in: 3599, token_type: 'Bearer' });
  }

  // Page tokens carry the token epoch: one issued before expireSyncTokens() is stale.
  function _pageOffset(pageToken) {
    if (!pageToken) return 0;
    const [, epoch, offset] = String(pageToken).split(':');
    return Number(epoch) < tokenEpoch ? -1 : Number(offset);
  }
  function _page(list, offset, extra) {
    const items = list.slice(offset, offset + pageSize);
    const more = offset + pageSize < list.length;
    return { kind: 'calendar#events', items, ...(more ? { nextPageToken: `p:${tokenEpoch}:${offset + pageSize}` } : extra) };
  }
  const _gone = () => json(410, { error: { code: 410, message: 'Sync token is no longer valid, a full sync is required.', errors: [{ reason: 'fullSyncRequired' }] } });

  function _ms(t) {
    if (!t) return NaN;
    return t.dateTime ? Date.parse(t.dateTime) : (t.date ? Date.parse(`${t.date}T00:00:00Z`) : NaN);
  }
  function _start(row) { return _ms(row.start || row._start); }
  function _end(row) { const e = _ms(row.end || row._end); return Number.isNaN(e) ? _start(row) : e; }

  function _public(row) {
    const out = {};
    for (const [k, v] of Object.entries(row)) if (!k.startsWith('_')) out[k] = v;
    return out;
  }

  function _events(calId, q) {
    const c = calendars.get(calId);
    if (!c) return json(404, { error: { code: 404, message: 'Not Found' } });
    if (q.get('singleEvents') !== 'true' || q.get('showDeleted') !== 'true') return json(400, { error: { code: 400, message: 'fake: expected singleEvents + showDeleted' } });
    const syncToken = q.get('syncToken');
    if (syncToken && (q.get('timeMin') || q.get('timeMax'))) return json(400, { error: { code: 400, message: 'syncToken with timeMin' } });
    const rows = [...c.rows.values()].sort((a, b) => a._seq - b._seq);
    const nextSyncToken = `st:${tokenEpoch}:${counter}`;
    const offset = _pageOffset(q.get('pageToken'));
    if (offset < 0) return _gone();
    if (syncToken) {
      const [, epoch, since] = syncToken.split(':');
      if (Number(epoch) < tokenEpoch) return _gone();
      const changed = rows.filter((r) => r._seq > Number(since)).map(_public);
      return json(200, { ..._page(changed, offset, { nextSyncToken }), timeZone: c.timeZone });
    }
    // Google: timeMin bounds the END, timeMax bounds the START.
    const lo = q.get('timeMin') ? Date.parse(q.get('timeMin')) : -Infinity;
    const hi = q.get('timeMax') ? Date.parse(q.get('timeMax')) : Infinity;
    const inWindow = rows.filter((r) => {
      const s = _start(r);
      if (Number.isNaN(s)) return true;
      return _end(r) > lo && s < hi;
    }).map(_public);
    return json(200, { ..._page(inWindow, offset, { nextSyncToken }), timeZone: c.timeZone });
  }

  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const auth = opts.headers && opts.headers.Authorization;
    const method = String(opts.method || 'GET').toUpperCase();
    requests.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), auth: auth ? 'bearer' : 'none' });
    if (url.startsWith(API) && method !== 'GET') return json(405, { error: { code: 405, message: 'fake: the calendar API is read-only here' } });
    const qi = queued.findIndex((r) => url.includes(r.match));
    if (qi >= 0) {
      const [r] = queued.splice(qi, 1);
      if (r.error) return { error: r.error, status: 0 };
      const out = json(r.status, r.json || { error: { code: r.status, message: 'scripted' } });
      return r.headers ? { ...out, headers: r.headers } : out;
    }
    if (url === TOKEN_URL) return _token(opts.body);
    if (!url.startsWith(API)) return { error: 'network', status: 0 };
    const at = typeof auth === 'string' ? auth.replace(/^Bearer /, '') : '';
    if (!validAccess.has(at)) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
    const path = u.pathname.replace('/calendar/v3', '');
    if (path === '/users/me/calendarList') {
      const items = [...calendars.entries()].map(([id, c]) => ({ id, summary: c.summary, timeZone: c.timeZone, primary: c.primary, accessRole: 'reader' }));
      const off = _pageOffset(u.searchParams.get('pageToken'));
      if (off < 0) return _gone();
      return json(200, _page(items, off, {}));
    }
    const m = /^\/calendars\/([^/]+)\/events$/.exec(path);
    if (m) return _events(decodeURIComponent(m[1]), u.searchParams);
    return json(404, { error: { code: 404, message: 'Not Found' } });
  }

  return {
    fetchImpl, requests, calendars,
    addCalendar, addEvent, addWeekly, cancelInstance, moveInstance, editEvent, deleteEvent, endSeries, splitSeries, failNext,
    revokeRefreshToken() { refreshValid = false; },
    restoreRefreshToken() { refreshValid = true; },
    expireAccessTokens() { validAccess.clear(); },
    expireSyncTokens() { tokenEpoch += 1; },
    refreshToken,
  };
}

module.exports = { createFakeGoogle };
