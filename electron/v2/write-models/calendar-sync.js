'use strict';

// Calendar sync write model (migration 068, PLAN-1.7 §4.3). 1.7 data
// foundation 2026-10-01. The Google engine (electron/calendar/**, phase 2)
// fetches; this file stores. It never talks to the network and never writes
// back to Google.
//
// PROVIDER ROWS (Google Calendar v3 `events.list`, singleEvents=true):
//   { id, status: 'confirmed'|'tentative'|'cancelled', etag, updated, summary,
//     location, description, start: { dateTime | date, timeZone },
//     end: { dateTime | date, timeZone }, recurringEventId?, originalStartTime? }
// Each recurring INSTANCE is its own row: provider_event_id = recurringEventId,
// instance_id = the CANONICAL original start (UTC ISO for a timed instance,
// the date for an all-day one), so the same instance written with an offset
// or in UTC is one row. resolveProviderRow places a row: (recurringEventId,
// originalStartTime) first, then Google's own row id (item_id: a deleted row
// is only guaranteed to carry `id`), then an instance id of the form
// '<event>_<YYYYMMDDTHHMMSSZ>' / '<event>_<YYYYMMDD>', then the plain id.
// A cancelled instance turns that one event to status 'cancelled' (gone from
// views). A cancelled row with no recurringEventId cancels that event AND
// every instance of it (a whole series removed). A malformed row is skipped
// and counted, never allowed to block the rest of the read (or the token).
// Provider text is cleaned (control characters from Word / Outlook become a
// line break or a space) instead of rejected.
//
// FULL READS. Google pages events.list. A paged full read is
//   beginFullSync -> applyProviderEvents({ runId }) per page -> finishFullSync
// and only finishFullSync cancels what the run never saw; an abandoned run
// cancels nothing. An incremental read applied while a run is open stamps
// that run (it is current), so the finish never sweeps it. fullSync: true on
// ONE call means "these items are the whole calendar" (it supersedes an open
// run) and is refused when a nextPageToken is passed with it.
//
// THE SOURCE OWNS THE LAYER. A calendar's kind (shows / press / travel /
// personal) and artist decide its events' type, layer and artist. Changing
// either re-projects every event of the calendar at once; the read models
// also take travel / personal from the source itself, so a stale row can
// never put a personal entry in a report. A type or artist the owner set by
// hand on one event is kept.
//
// ONE ARTIST DECISION. Each event's artist is artistFor(item, source): the
// title rules, then the calendar's artist, then (on an all-artists calendar)
// one artist named in the title (electron/calendar/artist-rules.js
// makeArtistFor). A re-map (setSourceArtist / setSourceKind / upsertSource /
// reapplyArtists) runs the SAME function over every stored raw row, so the
// next unrelated Google edit can never flip an artist back. Callers may pass
// their own artistFor (the engine's, with the owner's title rules); without
// one the default rules and the accounts table are used.
//
// RAW PAYLOADS stay parseable: an oversized Google row is stored without its
// bulky fields (attendees, conference data, ...) instead of being cut
// mid-JSON, so its title and times can always be read back. The description
// (the sheet's locked "Google notes") and htmlLink ("Open in Google") are core:
// kept, the description shortened, however large the invite. A row stored
// before that rule (description dropped, _trimmed: true) has no Google notes
// until Google edits the event again or a full read rewrites it: the sheet
// shows no locked block for it rather than a stale one.
//
// PROVIDER CONTENT. providerContent(db, eventId) is what the latest raw row
// says the title / venue / city / notes are, cleaned exactly as a read
// projects them (_content). events.js unmergeEvents uses it when a merge's
// owner pin comes off a Google row, so the field shows Google's copy at once.
//
// HOLDS. Google's status 'tentative' is a hold: projected as a live event
// with event_details.provider_hold = 1 (072), which the read models leave out
// of Next up, chart markers and report counts.
//
// ARTIST REASON. The artist decision's reason ('title_rule' / 'calendar' /
// 'title_name', artist-rules explainArtist) is stored in
// event_details.artist_reason, so the sheet can caption a guess.
//
// THE FULL-READ SWEEP decides from the PROJECTED event's current start / end
// (never the stored payload) and, as Google filters a windowed read
// (end > timeMin, start < timeMax), only sweeps a row that lies inside the
// window by more than a day on both sides. An unknown time is never swept.
//
// WHO WRITES A SOURCE. The engine only ever calls registerSource (insert-only:
// a found calendar starts 'personal' and unticked) and the provider-fact
// setters (setSourceTimeZone / setSourceDisplayName). The owner's choices go
// through upsertSource (a patch: only the keys passed change) or
// setSourceKind / setSourceArtist / setSourceEnabled. No engine refresh can
// re-tick, re-kind or re-map a calendar.
//
// API (args, ctx?) with ctx = { db?, now? }
//   registerSource({ accountEmail, calendarId, displayName?, timeZone? }) -> { ok, source, created }
//   upsertSource({ accountEmail, calendarId, displayName?, kind?, accountId?, timeZone?, enabled? })
//       -> { ok, source, reprojected, created }
//   setSourceEnabled / setSourceKind / setSourceArtist / setSourceTimeZone / setSourceDisplayName
//       ({ sourceId, ..., artistFor? }) -> { ok, reprojected? }
//   reapplyArtists({ sourceId?, artistFor? }) -> { ok, reprojected } (every Google calendar when no sourceId;
//       call after the title rules change)
//   syncPlan(sourceRow, stateRow) / getSyncPlan({ sourceId }) -> { mode: 'skip'|'reauth'|'full'|'incremental', ... }
//   beginFullSync({ sourceId }) -> { ok, runId }
//   applyProviderEvents({ sourceId, items, nextSyncToken, fullSync, runId, nextPageToken, artistFor? })
//       artistFor(item, sourceRow) -> accountId | null | undefined (undefined = the calendar's artist);
//       default: defaultArtistFor(db)
//       -> { ok, inserted, updated, cancelled, unchanged, skipped, errors, candidates }
//   finishFullSync({ sourceId, runId, nextSyncToken, window? }) -> { ok, cancelled }
//   recordSyncError({ sourceId, error, needsReauth }) / resetSyncToken({ sourceId }) / clearNeedsReauth({ sourceId })
//   resolveProviderRow(sourceId, item) -> { providerEventId, instanceId, known } | null
//   providerContent(db, eventId) -> { title, venue, city, notes } from the latest raw row | null
//   providerText(payload) -> the same projection of one parsed payload (getEvent.provider uses it)
//   sourceRefOf(calendarId, providerEventId, instanceId) -> string

const { resolveDb, tx, nowOf, newId, fail, optText, reqText, addDays } = require('./_local-tx');
const events = require('./events');
const { makeArtistFor } = require('../../calendar/artist-rules');

const MAX_PAYLOAD_CHARS = 100000;
const DAY_MS = 86_400_000;
// Dropped (in this order) from a raw payload that is too large to keep whole.
// The description is NOT bulky: it is the sheet's locked "Google notes" block.
const BULKY_KEYS = ['attendees', 'conferenceData', 'attachments', 'extendedProperties', 'reminders', 'gadget', 'source'];
// Kept even when everything else must go: enough to place, project and sweep
// the row, and to show it (Google notes, the link back to Google).
const CORE_KEYS = ['kind', 'id', 'status', 'etag', 'updated', 'summary', 'location', 'description', 'htmlLink', 'start', 'end', 'recurringEventId', 'originalStartTime', 'recurrence', 'transparency'];
const MAX_CORE_DESCRIPTION = 8000;

const KINDS = Object.freeze(['shows', 'press', 'travel', 'personal']);
const KIND_TO_EVENT = Object.freeze({
  shows: { type: 'show', layer: 'main' },
  press: { type: 'press', layer: 'main' },
  travel: { type: 'other', layer: 'travel' },
  personal: { type: 'other', layer: 'personal' },
});

function sourceRefOf(calendarId, providerEventId, instanceId) {
  return `${calendarId}|${providerEventId}|${instanceId || ''}`;
}

function _source(db, id) {
  return db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(id) || null;
}

/** The default artist decision: the built-in title rules over this DB's artists. */
function defaultArtistFor(db) {
  return makeArtistFor({ accounts: db.prepare('SELECT id, name FROM accounts').all() });
}

function _parsePayload(json) {
  try {
    const p = JSON.parse(json || 'null');
    return p && typeof p === 'object' ? p : null;
  } catch (_) { return null; }
}

function _owned(row) {
  try {
    const v = JSON.parse((row && row.owner_fields) || '[]');
    return new Set(Array.isArray(v) ? v : []);
  } catch (_) { return new Set(); }
}

/**
 * A raw row as stored JSON, always parseable and at most MAX_PAYLOAD_CHARS:
 * bulky fields are dropped first, then everything but the core keys, then
 * the core text fields are shortened.
 */
function payloadJson(item) {
  let s = JSON.stringify(item);
  if (s.length <= MAX_PAYLOAD_CHARS) return s;
  const slim = { ...item, _trimmed: true };
  for (const k of BULKY_KEYS) {
    delete slim[k];
    s = JSON.stringify(slim);
    if (s.length <= MAX_PAYLOAD_CHARS) return s;
  }
  const core = { _trimmed: true };
  for (const k of CORE_KEYS) if (item[k] !== undefined) core[k] = item[k];
  for (const k of ['summary', 'location', 'htmlLink']) if (typeof core[k] === 'string') core[k] = core[k].slice(0, 2000);
  if (typeof core.description === 'string') core.description = core.description.slice(0, MAX_CORE_DESCRIPTION);
  if (Array.isArray(core.recurrence)) core.recurrence = core.recurrence.slice(0, 20).map((r) => String(r).slice(0, 500));
  s = JSON.stringify(core);
  return s.length <= MAX_PAYLOAD_CHARS ? s : JSON.stringify({ _trimmed: true, id: String(item.id || '').slice(0, 1024) });
}

/**
 * Re-project every event of a calendar from its current kind, and its
 * artist through artistFor (the same decision a sync makes) applied to each
 * stored raw row. A type / artist the owner set by hand (owner_fields) is
 * kept. -> number of events changed
 */
function _reproject(db, src, now, artistFor) {
  const map = KIND_TO_EVENT[src.kind];
  const decide = typeof artistFor === 'function' ? artistFor : defaultArtistFor(db);
  const rows = db.prepare(`SELECT r.event_id, r.payload_json FROM calendar_raw_events r
                             JOIN events e ON e.id = r.event_id AND e.source = 'google'
                            WHERE r.source_id = ? ORDER BY r.event_id, r.provider_event_id, r.instance_id`).all(src.id);
  const get = db.prepare('SELECT * FROM events WHERE id = ?');
  const upd = db.prepare('UPDATE events SET type = ?, account_id = ?, layer = ?, dedupe_key = ?, updated_at = ? WHERE id = ?');
  const explain = _explainer(decide);
  const done = new Set();
  let n = 0;
  for (const r of rows) {
    if (done.has(r.event_id)) continue;
    done.add(r.event_id);
    const ev = get.get(r.event_id);
    const owned = _owned(ev);
    const p = _parsePayload(r.payload_json) || {};
    // A deletion stub has no title of its own: the event's stored title stands in.
    const item = typeof p.summary === 'string' ? p : { ...p, summary: ev.title };
    let artist = ev.account_id;
    if (!owned.has('account_id')) {
      const a = explain(item, src);
      artist = a.accountId;
      events.writeDetails(db, ev.id, { artist_reason: a.reason }, now);
    }
    const type = owned.has('type') ? ev.type : map.type;
    if (type === ev.type && artist === ev.account_id && map.layer === ev.layer) continue;
    // The artist is part of the duplicate key: keep it in step.
    upd.run(type, artist, map.layer, events.dedupeKey(artist, ev.central_day, ev.venue, ev.title), now, ev.id);
    n += 1;
  }
  return n;
}

/**
 * Run the artist decision again over stored rows (the title rules changed).
 * No sourceId: every Google calendar. -> { ok, reprojected }
 */
function reapplyArtists({ sourceId = null, artistFor = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const list = sourceId
      ? [_source(db, sourceId)].filter(Boolean)
      : db.prepare("SELECT * FROM calendar_sources WHERE provider = 'google'").all();
    if (sourceId && !list.length) fail('Calendar not found.');
    const decide = typeof artistFor === 'function' ? artistFor : defaultArtistFor(db);
    let reprojected = 0;
    for (const src of list) reprojected += _reproject(db, src, now, decide);
    return { ok: true, reprojected };
  });
}

function _tzOrNull(tz) {
  if (tz == null || tz === '') return null;
  return events.assertTz(String(tz));
}

// Only the keys present in `input` (and not undefined) count as a change.
const _has = (o, k) => Object.hasOwn(o, k) && o[k] !== undefined;

function _accountOrNull(db, accountId) {
  if (accountId == null || accountId === '') return null;
  const id = String(accountId);
  if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(id)) fail('Unknown artist.');
  return id;
}

function _findSource(db, email, calendarId) {
  return db.prepare("SELECT * FROM calendar_sources WHERE provider = 'google' AND account_email = ? AND calendar_id = ?")
    .get(email, calendarId) || null;
}

function _insertSource(db, { email, calendarId, displayName, kind, accountId, timeZone, enabled, now }) {
  const id = newId();
  db.prepare(`INSERT INTO calendar_sources (id, provider, account_email, calendar_id, display_name, kind, account_id, time_zone, enabled, created_at, updated_at)
              VALUES (?, 'google', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, email, calendarId, displayName, kind, accountId, timeZone, enabled ? 1 : 0, now, now);
  db.prepare('INSERT OR IGNORE INTO calendar_sync_state (source_id, updated_at) VALUES (?, ?)').run(id, now);
  return id;
}

/**
 * The calendar the ENGINE found (calendarList). Insert-only with safe
 * defaults: kind 'personal' and unticked, so a newly found calendar never
 * reaches a chart, Next up or a report until the owner ticks it and picks its
 * kind. An existing row is returned untouched: no engine refresh can undo a
 * choice the owner made. -> { ok, source, created }
 */
function registerSource(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const email = reqText(input.accountEmail, 320, 'Account email').toLowerCase();
  const calendarId = reqText(input.calendarId, 512, 'Calendar id');
  const displayName = optText(input.displayName, 200, 'Calendar name');
  const timeZone = _tzOrNull(input.timeZone);
  return tx(db, () => {
    const prev = _findSource(db, email, calendarId);
    if (prev) return { ok: true, source: prev, created: false };
    const id = _insertSource(db, { email, calendarId, displayName, kind: 'personal', accountId: null, timeZone, enabled: false, now });
    return { ok: true, source: _source(db, id), created: true };
  });
}

/**
 * The OWNER's calendar settings. A PATCH: on an existing row only the keys
 * present in the input change (a call with just { timeZone } changes only the
 * zone). On a new row a missing kind is 'personal' (never in reports) and a
 * missing enabled is ticked (he is adding it). A kind or artist change
 * re-projects the calendar's events. -> { ok, source, reprojected, created }
 */
function upsertSource(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const email = reqText(input.accountEmail, 320, 'Account email').toLowerCase();
  const calendarId = reqText(input.calendarId, 512, 'Calendar id');
  if (_has(input, 'kind') && !KINDS.includes(input.kind)) fail('Unknown calendar kind.');
  const displayName = _has(input, 'displayName') ? optText(input.displayName, 200, 'Calendar name') : undefined;
  const timeZone = _has(input, 'timeZone') ? _tzOrNull(input.timeZone) : undefined;
  return tx(db, () => {
    const accountId = _has(input, 'accountId') ? _accountOrNull(db, input.accountId) : undefined;
    const prev = _findSource(db, email, calendarId);
    if (!prev) {
      const id = _insertSource(db, {
        email, calendarId, now,
        displayName: displayName ?? null,
        kind: _has(input, 'kind') ? input.kind : 'personal',
        accountId: accountId ?? null,
        timeZone: timeZone ?? null,
        enabled: input.enabled !== false,
      });
      return { ok: true, source: _source(db, id), reprojected: 0, created: true };
    }
    const patch = {};
    if (displayName !== undefined) patch.display_name = displayName;
    if (_has(input, 'kind')) patch.kind = input.kind;
    if (accountId !== undefined) patch.account_id = accountId;
    if (timeZone !== undefined) patch.time_zone = timeZone;
    if (_has(input, 'enabled')) patch.enabled = input.enabled ? 1 : 0;
    const changed = Object.keys(patch).filter((k) => patch[k] !== prev[k]);
    if (!changed.length) return { ok: true, source: prev, reprojected: 0, created: false };
    db.prepare(`UPDATE calendar_sources SET ${changed.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...changed.map((k) => patch[k]), now, prev.id);
    const reprojected = changed.includes('kind') || changed.includes('account_id') ? _reproject(db, _source(db, prev.id), now, input.artistFor) : 0;
    return { ok: true, source: _source(db, prev.id), reprojected, created: false };
  });
}

function _patchSource(sourceId, patch, ctx, artistFor = null) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const prev = _source(db, sourceId);
    if (!prev) fail('Calendar not found.');
    const p = typeof patch === 'function' ? patch(db) : patch;
    const changed = Object.keys(p).filter((k) => p[k] !== prev[k]);
    if (!changed.length) return { ok: true, reprojected: 0 };
    db.prepare(`UPDATE calendar_sources SET ${changed.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...changed.map((k) => p[k]), now, sourceId);
    const reprojected = changed.includes('kind') || changed.includes('account_id') ? _reproject(db, _source(db, sourceId), now, artistFor) : 0;
    return { ok: true, reprojected };
  });
}

function setSourceEnabled({ sourceId, enabled } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => ({
    ok: db.prepare('UPDATE calendar_sources SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, nowOf(ctx), sourceId).changes === 1,
  }));
}

/** A new kind re-types the source's events (and moves them between layers). */
function setSourceKind({ sourceId, kind, artistFor = null } = {}, ctx = {}) {
  if (!KINDS.includes(kind)) fail('Unknown calendar kind.');
  return _patchSource(sourceId, { kind }, ctx, artistFor);
}

/** The artist the calendar belongs to (null = all artists); re-maps its events. */
function setSourceArtist({ sourceId, accountId = null, artistFor = null } = {}, ctx = {}) {
  return _patchSource(sourceId, (db) => ({ account_id: _accountOrNull(db, accountId) }), ctx, artistFor);
}

/** Provider facts the engine may refresh: they never move an event between layers. */
function setSourceTimeZone({ sourceId, timeZone } = {}, ctx = {}) {
  return _patchSource(sourceId, { time_zone: _tzOrNull(timeZone) }, ctx);
}
function setSourceDisplayName({ sourceId, displayName } = {}, ctx = {}) {
  return _patchSource(sourceId, { display_name: optText(displayName, 200, 'Calendar name') }, ctx);
}

/** needsReauth: Google refused the sign-in (revoked / expired); Status asks him to sign in again. */
function recordSyncError({ sourceId, error, needsReauth = false } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const msg = String((error && error.message) || error || 'Unknown error').slice(0, 500);
  return tx(db, () => {
    if (!_source(db, sourceId)) fail('Calendar not found.');
    db.prepare(`INSERT INTO calendar_sync_state (source_id, last_error, last_error_at, needs_reauth, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(source_id) DO UPDATE SET last_error = excluded.last_error, last_error_at = excluded.last_error_at,
                  needs_reauth = excluded.needs_reauth, updated_at = excluded.updated_at`)
      .run(sourceId, msg, now, needsReauth ? 1 : 0, now);
    return { ok: true };
  });
}

/** Google answered 410 Gone: the token expired; the next read must be a full read. */
function resetSyncToken({ sourceId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => ({
    ok: db.prepare('UPDATE calendar_sync_state SET sync_token = NULL, updated_at = ? WHERE source_id = ?')
      .run(nowOf(ctx), sourceId).changes === 1,
  }));
}

/** He signed in again: the calendar may be read again. Its token and events were never touched. */
function clearNeedsReauth({ sourceId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => ({
    ok: db.prepare('UPDATE calendar_sync_state SET needs_reauth = 0, last_error = NULL, last_error_at = NULL, updated_at = ? WHERE source_id = ?')
      .run(nowOf(ctx), sourceId).changes === 1,
  }));
}

// "Knuckleheads Saloon, 2715 Rochester St, Kansas City, MO 64120, USA"
//   -> venue "Knuckleheads Saloon", city "Kansas City"
function splitLocation(loc) {
  const parts = String(loc || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { venue: null, city: null };
  if (parts.length === 1) return { venue: parts[0].slice(0, 200), city: null };
  const rest = parts.slice(1).filter((p) => !/^\d/.test(p) && !/^(USA|United States|US)$/i.test(p) && !/^[A-Z]{2}( \d{5}(-\d{4})?)?$/.test(p));
  return { venue: parts[0].slice(0, 200), city: rest.length ? rest[0].slice(0, 120) : null };
}

/** A Google original start -> the canonical instance id (UTC ISO, or the date). */
function canonicalInstance(o) {
  if (!o || typeof o !== 'object') return null;
  if (typeof o.dateTime === 'string' && !Number.isNaN(Date.parse(o.dateTime))) return new Date(Date.parse(o.dateTime)).toISOString();
  if (typeof o.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.date)) return o.date;
  return null;
}

// 'radio_20261014T140000Z' -> ['radio', '2026-10-14T14:00:00.000Z']; 'fest_20261106' -> ['fest', '2026-11-06'].
function _splitInstanceId(id) {
  let m = /^(.+)_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(id);
  if (m) return [m[1], `${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}:${m[7]}.000Z`];
  m = /^(.+)_(\d{4})(\d{2})(\d{2})$/.exec(id);
  return m ? [m[1], `${m[2]}-${m[3]}-${m[4]}`] : null;
}

/**
 * Where a provider row lives in calendar_raw_events:
 * { providerEventId, instanceId, known } or null when it cannot be placed.
 */
function resolveProviderRow(sourceId, item, ctx = {}) {
  const db = resolveDb(ctx);
  if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 1024) return null;
  const known = (pe, inst) => !!db.prepare('SELECT 1 FROM calendar_raw_events WHERE source_id = ? AND provider_event_id = ? AND instance_id = ?')
    .get(sourceId, pe, inst);
  const rid = typeof item.recurringEventId === 'string' && item.recurringEventId ? item.recurringEventId.slice(0, 1024) : null;
  const inst = canonicalInstance(item.originalStartTime);
  if (rid && inst) return { providerEventId: rid, instanceId: inst, known: known(rid, inst) };
  const byItem = db.prepare('SELECT provider_event_id, instance_id FROM calendar_raw_events WHERE source_id = ? AND item_id = ?')
    .get(sourceId, item.id);
  if (byItem) return { providerEventId: byItem.provider_event_id, instanceId: byItem.instance_id, known: true };
  const split = _splitInstanceId(item.id);
  if (split && (!rid || rid === split[0]) && known(split[0], split[1])) return { providerEventId: split[0], instanceId: split[1], known: true };
  if (rid) return null; // an instance we cannot place
  return { providerEventId: item.id, instanceId: '', known: known(item.id, '') };
}

// eslint-disable-next-line no-control-regex
const PROVIDER_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
/** Provider text: control characters (Word / Outlook soft breaks) -> a line break or a space. */
function cleanProviderText(v, max, { multiline = false } = {}) {
  if (typeof v !== 'string') return null;
  let t = v.replace(/\r\n?/g, '\n').replace(PROVIDER_CONTROL_RE, multiline ? '\n' : ' ');
  if (!multiline) t = t.replace(/\s+/g, ' ');
  t = t.normalize('NFC').trim();
  return t ? t.slice(0, max) : null;
}

/**
 * (item, src) -> { accountId, reason } for any artistFor. makeArtistFor's own
 * function explains itself; a plain caller-supplied one is read as: undefined
 * = the calendar's artist ('calendar'), the calendar's own artist = 'calendar',
 * anything else = no known reason (never captioned as a guess).
 */
function _explainer(artistFor) {
  if (typeof artistFor === 'function' && typeof artistFor.explain === 'function') return artistFor.explain;
  return (item, src) => {
    const a = typeof artistFor === 'function' ? artistFor(item, src) : undefined;
    const accountId = a === undefined ? (src.account_id || null) : (a || null);
    return { accountId, reason: accountId && accountId === src.account_id ? 'calendar' : null };
  };
}

// The owner-editable text of a provider row, cleaned as a read projects it.
function _content(item) {
  const loc = splitLocation(cleanProviderText(item.location, 1000));
  return {
    title: cleanProviderText(item.summary, 300) || '(No title)',
    venue: loc.venue,
    city: loc.city,
    notes: cleanProviderText(item.description, 4000, { multiline: true }),
  };
}

/**
 * What Google says now about one event's text fields: its newest raw row,
 * projected like a read. null when there is no raw row or the stored row is a
 * stub (a deletion, or a payload trimmed to its id) that carries no title.
 */
/** A stored payload's text as a read shows it (the sheet compares with this, never the raw text). */
function providerText(payload) {
  return payload && typeof payload === 'object' ? _content(payload) : null;
}

function providerContent(db, eventId) {
  const r = db.prepare('SELECT payload_json FROM calendar_raw_events WHERE event_id = ? ORDER BY fetched_at DESC LIMIT 1').get(eventId);
  const p = r && _parsePayload(r.payload_json);
  if (!p || typeof p.summary !== 'string') return null;
  return _content(p);
}

function _eventInput(item, src, artistFor) {
  const map = KIND_TO_EVENT[src.kind];
  // The engine's artist rule (calendar mapping + title rules), with its reason.
  const decided = _explainer(artistFor)(item, src);
  const start = item.start || {};
  const end = item.end || {};
  const tz = start.timeZone || end.timeZone || src.time_zone || events.CENTRAL_TZ;
  const base = {
    ..._content(item),
    type: map.type,
    layer: map.layer,
    accountId: decided.accountId,
    artistReason: decided.reason,
    tz,
  };
  if (start.date) {
    // Google's all-day end date is exclusive.
    const endDay = end.date ? addDays(end.date, -1) : null;
    return { ...base, allDay: true, startDay: start.date, endDay: endDay && endDay > start.date ? endDay : null };
  }
  if (!start.dateTime) fail('A calendar row has no start.');
  return { ...base, allDay: false, startsAt: start.dateTime, endsAt: end.dateTime || null };
}

function _state(db, sourceId) {
  return db.prepare('SELECT * FROM calendar_sync_state WHERE source_id = ?').get(sourceId) || null;
}

/**
 * What the engine should do next for one calendar. Pure: (source row, sync
 * state row) -> { mode, ... }
 *   'skip'        unticked calendar: read nothing
 *   'reauth'      Google refused the sign-in: ask him to sign in, read nothing
 *   'full'        no token (first read, or resetSyncToken after a 410 Gone):
 *                 beginFullSync -> applyProviderEvents({ runId }) per page ->
 *                 finishFullSync({ runId, nextSyncToken }). staleRunId names a
 *                 run left open by a crash; page tokens are not stored, so it
 *                 is never resumed: beginFullSync replaces it.
 *   'incremental' applyProviderEvents({ nextSyncToken }) with the stored syncToken.
 */
function syncPlan(source, state) {
  if (!source || source.enabled !== 1) return { mode: 'skip' };
  if (state && state.needs_reauth === 1) return { mode: 'reauth' };
  if (!state || !state.sync_token) return { mode: 'full', staleRunId: (state && state.full_sync_run) || null };
  return { mode: 'incremental', syncToken: state.sync_token, openRunId: state.full_sync_run || null };
}

/** syncPlan for a stored calendar. */
function getSyncPlan({ sourceId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return syncPlan(_source(db, sourceId), _state(db, sourceId));
}

/** Start a (possibly paged) full read. A new run replaces an abandoned one. */
function beginFullSync({ sourceId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    if (!_source(db, sourceId)) fail('Calendar not found.');
    const runId = newId();
    db.prepare(`INSERT INTO calendar_sync_state (source_id, full_sync_run, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(source_id) DO UPDATE SET full_sync_run = excluded.full_sync_run, updated_at = excluded.updated_at`)
      .run(sourceId, runId, now);
    return { ok: true, runId };
  });
}

/**
 * May a windowed full read sweep this event? Google returns a row when its
 * end > timeMin and its start < timeMax; the sweep asks for a full day of
 * margin on both sides (an all-day event is filtered in the calendar's zone),
 * and an unknown time is never swept. Pure. lo / hi in ms (NaN = open).
 */
function sweepable(ev, lo, hi) {
  if (Number.isNaN(lo) && Number.isNaN(hi)) return true;
  if (!ev) return false;
  const start = Date.parse(ev.starts_at);
  const endIso = ev.ends_at || (ev.end_day ? `${addDays(ev.end_day, 1)}T00:00:00Z` : null) || ev.starts_at;
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  if (!Number.isNaN(lo) && !(end > lo + DAY_MS)) return false;
  if (!Number.isNaN(hi) && !(start < hi - DAY_MS)) return false;
  return true;
}

// Cancel every live row of the source the run did not see. -> count of events
// cancelled. With a window ({ timeMin, timeMax }, the range a windowed full
// read asked for), only rows whose PROJECTED event lies inside it are swept:
// an old gig must not vanish because the read only looked 90 days back.
function _sweep(db, src, runId, now, window = null) {
  const lo = window && window.timeMin ? Date.parse(window.timeMin) : NaN;
  const hi = window && window.timeMax ? Date.parse(window.timeMax) : NaN;
  const rows = db.prepare(`SELECT r.provider_event_id, r.instance_id, e.starts_at, e.ends_at, e.end_day, e.id AS eid
                             FROM calendar_raw_events r LEFT JOIN events e ON e.id = r.event_id
                            WHERE r.source_id = ? AND r.status <> 'cancelled' AND r.seen_run IS NOT ?`).all(src.id, runId)
    .filter((r) => sweepable(r.eid ? r : null, lo, hi));
  let n = 0;
  for (const r of rows) {
    db.prepare("UPDATE calendar_raw_events SET status = 'cancelled', fetched_at = ? WHERE source_id = ? AND provider_event_id = ? AND instance_id = ?")
      .run(now, src.id, r.provider_event_id, r.instance_id);
    const res = events.upsertFromProvider({ source: 'google', sourceRef: sourceRefOf(src.calendar_id, r.provider_event_id, r.instance_id), status: 'cancelled' }, { db, now });
    n += res.event && res.event.status === 'cancelled' ? 1 : 0;
  }
  return n;
}

function _markSynced(db, sourceId, { nextSyncToken, full, now }) {
  db.prepare(`INSERT INTO calendar_sync_state (source_id, sync_token, last_full_sync_at, last_sync_at, last_error, last_error_at, needs_reauth, updated_at)
              VALUES (?, ?, ?, ?, NULL, NULL, 0, ?)
              ON CONFLICT(source_id) DO UPDATE SET
                sync_token = COALESCE(excluded.sync_token, calendar_sync_state.sync_token),
                last_full_sync_at = COALESCE(excluded.last_full_sync_at, calendar_sync_state.last_full_sync_at),
                last_sync_at = excluded.last_sync_at, last_error = NULL, last_error_at = NULL, needs_reauth = 0,
                updated_at = excluded.updated_at`)
    .run(sourceId, nextSyncToken || null, full ? now : null, now, now);
}

/**
 * End a paged full read: cancel what the run never saw, store the token.
 * window ({ timeMin, timeMax }): the read covered only that range; rows
 * starting outside it are not swept.
 */
function finishFullSync({ sourceId, runId, nextSyncToken = null, window = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const src = _source(db, sourceId);
    if (!src) fail('Calendar not found.');
    const st = _state(db, sourceId);
    if (!runId || !st || st.full_sync_run !== runId) fail('This full calendar read is no longer current.');
    const cancelled = _sweep(db, src, runId, now, window);
    db.prepare('UPDATE calendar_sync_state SET full_sync_run = NULL WHERE source_id = ?').run(sourceId);
    _markSynced(db, sourceId, { nextSyncToken, full: true, now });
    return { ok: true, cancelled };
  });
}

function applyProviderEvents({ sourceId, items = [], nextSyncToken = null, fullSync = false, runId = null, nextPageToken = null, artistFor = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (!Array.isArray(items)) fail('Calendar rows must be a list.');
  if (fullSync && nextPageToken) fail('A paged full read must use beginFullSync and finishFullSync.');
  if (fullSync && runId) fail('Pass either fullSync or a runId, not both.');
  return tx(db, () => {
    const src = _source(db, sourceId);
    if (!src) fail('Calendar not found.');
    const st = _state(db, sourceId);
    if (runId && (!st || st.full_sync_run !== runId)) fail('This full calendar read is no longer current.');
    // One-shot full read: these items ARE the calendar. An incremental read
    // while a paged full read is open stamps that run: what Google reports
    // now is current, so finishFullSync must not sweep it.
    const run = runId || (fullSync ? newId() : ((st && st.full_sync_run) || null));
    // One artist decision for sync and re-map alike (see ONE ARTIST DECISION).
    const decide = typeof artistFor === 'function' ? artistFor : defaultArtistFor(db);
    const stats = { ok: true, inserted: 0, updated: 0, cancelled: 0, unchanged: 0, skipped: 0, errors: [], candidates: [] };
    const getRaw = db.prepare('SELECT * FROM calendar_raw_events WHERE source_id = ? AND provider_event_id = ? AND instance_id = ?');
    const putRaw = db.prepare(`INSERT INTO calendar_raw_events (source_id, provider_event_id, instance_id, item_id, etag, provider_updated, status, payload_json, event_id, seen_run, fetched_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id, provider_event_id, instance_id) DO UPDATE SET item_id = COALESCE(calendar_raw_events.item_id, excluded.item_id), etag = excluded.etag,
          provider_updated = excluded.provider_updated, status = excluded.status, payload_json = excluded.payload_json,
          event_id = COALESCE(excluded.event_id, calendar_raw_events.event_id),
          seen_run = COALESCE(excluded.seen_run, calendar_raw_events.seen_run), fetched_at = excluded.fetched_at`);
    const markSeen = db.prepare('UPDATE calendar_raw_events SET seen_run = ? WHERE source_id = ? AND provider_event_id = ? AND instance_id = ?');
    const cancelRef = (ref) => {
      const r = events.upsertFromProvider({ source: 'google', sourceRef: ref, status: 'cancelled' }, { db, now });
      return r.event && r.event.status === 'cancelled' ? 1 : 0;
    };
    for (const item of items) {
      const key = resolveProviderRow(sourceId, item, { db });
      if (!key) { stats.skipped += 1; stats.errors.push('A calendar row could not be placed.'); continue; }
      const { providerEventId, instanceId } = key;
      const status = ['confirmed', 'tentative', 'cancelled'].includes(item.status) ? item.status : 'confirmed';
      const prev = getRaw.get(sourceId, providerEventId, instanceId);
      if (prev && item.etag && prev.etag === item.etag && prev.status === status) {
        if (run) markSeen.run(run, sourceId, providerEventId, instanceId);
        stats.unchanged += 1;
        continue;
      }
      const ref = sourceRefOf(src.calendar_id, providerEventId, instanceId);
      let eventId = prev ? prev.event_id : null;
      // A recurring MASTER (singleEvents=false) is kept raw but never projected:
      // its instances are the events.
      const isMaster = !item.recurringEventId && Array.isArray(item.recurrence) && item.recurrence.length > 0;
      if (status === 'cancelled') {
        // A deletion for a row never seen: nothing to cancel, nothing to keep.
        if (!prev && !eventId && !db.prepare('SELECT 1 FROM calendar_raw_events WHERE source_id = ? AND provider_event_id = ?').get(sourceId, providerEventId)) {
          stats.unchanged += 1;
          continue;
        }
        stats.cancelled += cancelRef(ref);
        if (instanceId === '') {
          // The whole series (or a single event) is gone: every instance goes too.
          const inst = db.prepare(`SELECT instance_id FROM calendar_raw_events
                                    WHERE source_id = ? AND provider_event_id = ? AND instance_id <> '' AND status <> 'cancelled'`)
            .all(sourceId, providerEventId);
          for (const r of inst) {
            stats.cancelled += cancelRef(sourceRefOf(src.calendar_id, providerEventId, r.instance_id));
            db.prepare("UPDATE calendar_raw_events SET status = 'cancelled', seen_run = COALESCE(?, seen_run), fetched_at = ? WHERE source_id = ? AND provider_event_id = ? AND instance_id = ?")
              .run(run, now, sourceId, providerEventId, r.instance_id);
          }
        }
      } else if (isMaster) {
        stats.skipped += 1;
      } else {
        let res;
        try {
          res = events.upsertFromProvider({
            ..._eventInput(item, src, decide), source: 'google', sourceRef: ref, instanceId, status: 'confirmed',
            hold: status === 'tentative',
          }, { db, now });
        } catch (err) {
          stats.skipped += 1;
          stats.errors.push(String(err && err.message ? err.message : err).slice(0, 200));
          // Still on the calendar: a full read must not sweep the event it already made.
          if (prev && run) markSeen.run(run, sourceId, providerEventId, instanceId);
          continue;
        }
        eventId = res.event ? res.event.id : eventId;
        if (res.created) stats.inserted += 1; else stats.updated += 1;
        for (const c of res.candidates) stats.candidates.push({ eventId, candidate: c });
      }
      putRaw.run(sourceId, providerEventId, instanceId, item.id, item.etag || null, item.updated || null, status,
        payloadJson(item), eventId, run, now);
    }
    if (fullSync) {
      stats.cancelled += _sweep(db, src, run, now);
      // A one-shot full read supersedes any paged run still open.
      db.prepare('UPDATE calendar_sync_state SET full_sync_run = NULL WHERE source_id = ?').run(sourceId);
    }
    if (!runId) _markSynced(db, sourceId, { nextSyncToken, full: fullSync, now });
    else db.prepare('UPDATE calendar_sync_state SET last_sync_at = ?, updated_at = ? WHERE source_id = ?').run(now, now, sourceId);
    return stats;
  });
}

module.exports = {
  KINDS, KIND_TO_EVENT,
  registerSource, upsertSource, setSourceEnabled, setSourceKind, setSourceArtist, setSourceTimeZone, setSourceDisplayName,
  recordSyncError, resetSyncToken, clearNeedsReauth, syncPlan, getSyncPlan, reapplyArtists, defaultArtistFor,
  payloadJson, sweepable, MAX_PAYLOAD_CHARS,
  beginFullSync, applyProviderEvents, finishFullSync, resolveProviderRow, canonicalInstance, cleanProviderText,
  sourceRefOf, splitLocation, providerContent, providerText,
};
