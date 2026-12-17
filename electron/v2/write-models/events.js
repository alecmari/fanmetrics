'use strict';

// Events write model (migration 066, PLAN-1.7 §4.3 / §4.5 / §4.6). 1.7 data
// foundation 2026-10-01. Backend only: no IPC is wired yet.
//
// SAFETY RULES
//   * One transaction per operation (_local-tx.tx; a SAVEPOINT when nested).
//   * Soft delete + restore. Cancelled rows stay but leave every view.
//   * Time: starts_at/ends_at are UTC instants; tz is the event's IANA zone;
//     start_day is the local day in that zone, central_day the Central day.
//     An all-day event is a day: both are the day as written, never shifted.
//   * "Same gig twice": same Central day + same artist (or an all-artists row)
//     + similar venue or title -> a CANDIDATE. We ask, never auto-merge,
//     unless the source_ref matches (that is the same provider row, so it is
//     updated in place).
//   * A merge moves every link, listing, file item and task to the kept row
//     and records what it moved (merge_log) so unmergeEvents can undo it.
//     The absorbed row keeps its source_ref, so the next provider read still
//     finds it; its time changes are passed on to the kept row. The kept row
//     is cancelled only when EVERY calendar row in the group says cancelled
//     (provider_status), never by whichever read arrives last; an email row
//     is a snapshot and does not vote. Owner writes
//     sent with a merged-away id land on the kept row. A merge through a hop
//     (C into A, then A into B) keeps C's record pointing at B, so C's merge
//     can still be undone.
//   * Changing only an event's zone keeps its WALL time (8 PM in London, not
//     the old instant) and its length.
//   * An event runs for at most MAX_SPAN_DAYS (the read models bound their
//     range scans with it). dedupe_key is kept in step by every write.
//   * Owner edits to a calendar / email event's content fields are kept
//     (owner_fields); the provider still owns time and status.
//   * Every write that can move, cancel, delete or merge an event reconciles
//     069's event-linked tasks in the same transaction.
//
// API (every function takes (args, ctx?) where ctx = { db?, now? })
//   createEvent(input)                       -> { ok, event, candidates }
//   updateEvent({ id, ...patch })            -> { ok, event }
//   softDeleteEvent({ id }) / restoreEvent({ id }) -> { ok }
//   cancelEvent({ id }) / uncancelEvent({ id })     -> { ok } (refused on a Google row: E_PROVIDER_STATUS)
//   upsertFromProvider(input)                -> { ok, event, created, candidates }
//       (candidates on an update too, when it moved / renamed / re-mapped the event)
//   dedupeCandidates({ id } | eventLike)     -> [{ id, title, venue, centralDay, accountId, reason }]
//   mergeEvents({ keepId, dropId, picks? })  -> { ok, keepId, already? }
//       picks: { title?, venue?, city?, time?: 'keep'|'drop' } (the merge sheet's
//       per-row choice; 'time': 'drop' is refused while either GROUP holds a
//       Google row: E_PROVIDER_TIME). A picked calendar-row value is the owner's
//       (owner_fields), so the next Google read keeps it; undo gives the field
//       back (on a Google row: Google's current copy, calendar-sync
//       providerContent).
//   unmergeEvents({ dropId })                -> { ok, keepId, dropId } (last-in, first-out: E_UNDO_ORDER + undoFirst)
//   keepBoth({ aId, bId }) / undoKeepBoth({ aId, bId }) -> { ok } ("not the same": stored by group id,
//       072 event_dupe_dismissals; pendingDuplicates never asks again)
//   resolveEventId(db, id)                   -> the id of the row an action on `id` means (a
//       merged-away id resolves to its kept event), or null
//   writeDetails(db, id, patch, now)         -> 072 event_details upsert (billed_as, milestone,
//       artist_reason, provider_hold); a no-op before 072
//   setListing({ eventId, site, done })      -> { ok }
//   upsertContact({ name, email, org, phone }) -> { ok, contact, existing }
//   linkEvent({ eventId, targetType, targetId, role }) / unlinkEvent(...)
//   tz helpers: wallToUtc(wall, tz), localParts(iso, tz), localDay(iso, tz), assertTz(tz)
//
// input fields (camelCase): accountId, type, title, venue, city, notes,
// releaseId, layer, tz, allDay + startDay/endDay, or startsAt/endsAt (ISO with
// offset) or localStart/localEnd ('YYYY-MM-DDTHH:MM' wall time in tz);
// billedAs (an account id or a label) and milestone (MILESTONES) live in 072's
// event_details; provider rows add source ('google'|'email'), sourceRef,
// instanceId, status, hold (Google 'tentative') and artistReason.

const { resolveDb, tx, nowOf, newId, fail, optText, reqText, isRealDay, addDays } = require('./_local-tx');

const TYPES = Object.freeze(['show', 'press', 'radio_tv_sync', 'campaign', 'release_milestone', 'other']);
const SOURCES = Object.freeze(['manual', 'google', 'email']);
const LAYERS = Object.freeze(['main', 'travel', 'personal']);
const STATUSES = Object.freeze(['confirmed', 'cancelled']);
const LISTING_SITES = Object.freeze(['songkick', 'bandsintown', 'allevents']);
const LINK_TYPES = Object.freeze(['file', 'contact', 'task']);
const MILESTONES = Object.freeze(['out', 'presave_opens', 'window_opens', 'window_closes', 'other']);
const ARTIST_REASONS = Object.freeze(['title_rule', 'calendar', 'title_name']);
const CENTRAL_TZ = 'America/Chicago';
// The longest an event can run. The read models bound every range scan with
// it (central_day >= from - MAX_SPAN_DAYS), so the index does the work.
const MAX_SPAN_DAYS = 400;
const SPAN_MSG = 'An event can run for at most 400 days.';
const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

// ---- time zones --------------------------------------------------------------
const _fmtCache = new Map();
function _fmt(tz) {
  let f = _fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    _fmtCache.set(tz, f);
  }
  return f;
}

function assertTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) fail('Unknown time zone.');
  try { _fmt(tz); } catch (_) { fail('Unknown time zone.'); }
  return tz;
}

/** Wall-clock parts of a UTC instant in tz: { day:'YYYY-MM-DD', time:'HH:MM', wallMs } */
function localParts(iso, tz) {
  const ms = typeof iso === 'number' ? iso : Date.parse(iso);
  const p = Object.fromEntries(_fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    time: `${hour}:${p.minute}`,
    wallMs: Date.UTC(+p.year, +p.month - 1, +p.day, +hour, +p.minute, +p.second),
  };
}
function localDay(iso, tz) { return localParts(iso, tz).day; }
function _offsetMs(ms, tz) { return localParts(ms, tz).wallMs - Math.floor(ms / 1000) * 1000; }

/**
 * 'YYYY-MM-DDTHH:MM[:SS]' wall time in tz -> UTC ISO. A wall time that occurs
 * twice (DST fall-back) resolves to the FIRST; one that never occurs
 * (spring-forward gap) moves forward by the gap, like Calendar does.
 */
function wallToUtc(wall, tz) {
  const m = WALL_RE.exec(String(wall || ''));
  if (!m || !isRealDay(`${m[1]}-${m[2]}-${m[3]}`) || +m[4] > 23 || +m[5] > 59) fail('Invalid date or time.');
  assertTz(tz);
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const o1 = _offsetMs(guess - 12 * 3600e3, tz);
  const o2 = _offsetMs(guess + 12 * 3600e3, tz);
  // Earlier candidate first (first occurrence on fall-back).
  for (const o of (o1 >= o2 ? [o1, o2] : [o2, o1])) {
    const t = guess - o;
    if (localParts(t, tz).wallMs === guess) return new Date(t).toISOString();
  }
  // Gap: no instant shows this wall time; use the pre-transition offset.
  return new Date(guess - o1).toISOString();
}

function _instant(v, label) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(v) || Number.isNaN(Date.parse(v))) {
    fail(`${label} must be a date and time.`);
  }
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(v)) fail(`${label} needs a time zone offset.`);
  return new Date(Date.parse(v)).toISOString();
}

// ---- duplicate matching ------------------------------------------------------
const STOP = new Set(['the', 'a', 'an', 'at', 'and', 'of', 'live', 'show', 'concert', 'presents', 'w', 'with']);
function _tokens(s) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}
function normName(s) { return _tokens(s).join(' '); }
function similar(a, b) {
  const ta = _tokens(a);
  const tb = _tokens(b);
  if (!ta.length || !tb.length) return false;
  const ja = ta.join(' ');
  const jb = tb.join(' ');
  if (ja === jb) return true;
  if (Math.min(ja.length, jb.length) >= 5 && (ja.includes(jb) || jb.includes(ja))) return true;
  const A = new Set(ta);
  const B = new Set(tb);
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / (A.size + B.size - inter) >= 0.5;
}
function dedupeKey(accountId, centralDay, venue, title) {
  return `${accountId || '*'}|${centralDay}|${normName(venue || title).slice(0, 80)}`;
}

// ---- validation --------------------------------------------------------------
function _row(db, id) {
  if (typeof id !== 'string' || !id) return null;
  return db.prepare('SELECT * FROM events WHERE id = ?').get(id) || null;
}

function _accountOk(db, accountId) {
  if (accountId == null) return null;
  if (typeof accountId !== 'string' || !db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) {
    fail('Unknown artist.');
  }
  return accountId;
}

function _releaseOk(db, releaseId) {
  if (releaseId == null) return null;
  if (typeof releaseId !== 'string' || !db.prepare('SELECT 1 FROM releases WHERE id = ?').get(releaseId)) {
    fail('Unknown release.');
  }
  return releaseId;
}

function _dayDiff(a, b) { return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3); }

/**
 * Normalize the time fields of an input into the stored time columns. When
 * only the start moves, the end moves with it (the length is kept); an end is
 * cleared only when the input says so (endsAt / localEnd / endDay: null).
 */
function _times(input, prev) {
  const tz = assertTz(input.tz != null ? input.tz : (prev ? prev.tz : CENTRAL_TZ));
  const allDay = input.allDay != null ? !!input.allDay : (prev ? !!prev.all_day : false);
  const prevAllDay = !!(prev && prev.all_day === 1);
  if (allDay) {
    const startDay = input.startDay != null ? input.startDay : (prevAllDay ? prev.start_day : null);
    if (!isRealDay(startDay)) fail('An all-day event needs a real start day.');
    let endDay = null;
    if (input.endDay !== undefined) endDay = input.endDay;
    else if (prevAllDay && prev.end_day) endDay = addDays(prev.end_day, _dayDiff(prev.start_day, startDay));
    if (endDay != null && (!isRealDay(endDay) || endDay < startDay)) fail('The end day is before the start day.');
    if (endDay != null && _dayDiff(startDay, endDay) > MAX_SPAN_DAYS) fail(SPAN_MSG);
    const last = endDay && endDay !== startDay ? endDay : null;
    return {
      starts_at: wallToUtc(`${startDay}T00:00`, tz),
      ends_at: wallToUtc(`${addDays(endDay || startDay, 1)}T00:00`, tz),
      tz, all_day: 1, start_day: startDay, end_day: last,
      central_day: startDay, end_central_day: last || startDay,
    };
  }
  // Only the zone changed ("this show is in London"): the wall time he typed
  // is London's now, so the instant moves and the length is kept.
  const tzOnly = !!(prev && !prevAllDay && prev.tz !== tz && input.localStart == null && input.startsAt == null);
  const newStart = input.localStart != null || input.startsAt != null || tzOnly;
  let startsAt;
  if (input.localStart != null) startsAt = wallToUtc(input.localStart, tz);
  else if (input.startsAt != null) startsAt = _instant(input.startsAt, 'Start');
  else if (tzOnly) {
    const w = localParts(prev.starts_at, prev.tz);
    startsAt = wallToUtc(`${w.day}T${w.time}`, tz);
  } else if (prev && !prevAllDay) startsAt = prev.starts_at;
  else fail('Start is required.');
  let endsAt = null;
  if (input.localEnd != null) endsAt = wallToUtc(input.localEnd, tz);
  else if (input.endsAt != null) endsAt = _instant(input.endsAt, 'End');
  else if (input.localEnd === undefined && input.endsAt === undefined && prev && !prevAllDay && prev.ends_at) {
    endsAt = newStart
      ? new Date(Date.parse(startsAt) + (Date.parse(prev.ends_at) - Date.parse(prev.starts_at))).toISOString()
      : prev.ends_at;
  }
  if (endsAt && Date.parse(endsAt) < Date.parse(startsAt)) fail('The event ends before it starts.');
  if (endsAt && Date.parse(endsAt) - Date.parse(startsAt) > MAX_SPAN_DAYS * 86400e3) fail(SPAN_MSG);
  const centralDay = localDay(startsAt, CENTRAL_TZ);
  // The last Central day it covers: the end instant minus 1 ms (an 11 pm to
  // midnight set stays on its day).
  const endCentral = endsAt ? localDay(Math.max(Date.parse(startsAt), Date.parse(endsAt) - 1), CENTRAL_TZ) : centralDay;
  return {
    starts_at: startsAt, ends_at: endsAt, tz, all_day: 0, start_day: localDay(startsAt, tz), end_day: null,
    central_day: centralDay, end_central_day: endCentral,
  };
}

function _fields(db, input, prev) {
  const pick = (k, fallback) => (Object.hasOwn(input, k) ? input[k] : fallback);
  const type = pick('type', prev ? prev.type : 'other');
  if (!TYPES.includes(type)) fail('Unknown event type.');
  const layer = pick('layer', prev ? prev.layer : 'main');
  if (!LAYERS.includes(layer)) fail('Unknown calendar layer.');
  const out = {
    account_id: _accountOk(db, pick('accountId', prev ? prev.account_id : null)),
    type,
    title: reqText(pick('title', prev ? prev.title : null), 300, 'Title'),
    venue: optText(pick('venue', prev ? prev.venue : null), 200, 'Venue'),
    city: optText(pick('city', prev ? prev.city : null), 120, 'City'),
    notes: optText(pick('notes', prev ? prev.notes : null), 4000, 'Notes'),
    release_id: _releaseOk(db, pick('releaseId', prev ? prev.release_id : null)),
    layer,
    ..._times(input, prev),
  };
  out.dedupe_key = dedupeKey(out.account_id, out.central_day, out.venue, out.title);
  return out;
}

const COLS = ['account_id', 'type', 'title', 'starts_at', 'ends_at', 'tz', 'all_day', 'start_day', 'end_day',
  'central_day', 'end_central_day', 'venue', 'city', 'notes', 'release_id', 'layer', 'dedupe_key'];
const TIME_COLS = ['starts_at', 'ends_at', 'tz', 'all_day', 'start_day', 'end_day', 'central_day', 'end_central_day'];
// Fields the owner can make his own on a calendar/email event (input key -> column).
const OWNER_KEYS = Object.freeze({
  type: 'type', title: 'title', venue: 'venue', city: 'city', notes: 'notes', accountId: 'account_id', releaseId: 'release_id',
});

// owner_fields token for "he set the time" (all TIME_COLS). Never pins the
// time against a provider read (the provider owns time); it only tells the
// read models which value is his while it lasts.
const OWNER_TIME = 'time';

// owner_fields JSON for a set (NULL when empty).
function _ownerJson(owned) { return owned.size ? JSON.stringify([...owned].sort()) : null; }

function _ownerFields(row) {
  try {
    const v = JSON.parse((row && row.owner_fields) || '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch (_) { return new Set(); }
}

function _insert(db, f, { source, sourceRef, instanceId = null, status = 'confirmed', now }) {
  const id = newId();
  db.prepare(`INSERT INTO events (id, ${COLS.join(', ')}, source, source_ref, instance_id, status, created_at, updated_at)
              VALUES (?, ${COLS.map(() => '?').join(', ')}, ?, ?, ?, ?, ?, ?)`)
    .run(id, ...COLS.map((c) => f[c]), source, sourceRef, instanceId, status, now, now);
  return id;
}

function _update(db, id, f, now, extra = {}) {
  const sets = COLS.map((c) => `${c} = ?`);
  const vals = COLS.map((c) => f[c]);
  for (const [k, v] of Object.entries(extra)) { sets.push(`${k} = ?`); vals.push(v); }
  db.prepare(`UPDATE events SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now, id);
}

/** The visible row a merged row was folded into (follows merged_into, bounded). */
function _keeperOf(db, row) {
  let cur = row;
  for (let hop = 0; cur && cur.merged_into && hop < 8; hop += 1) cur = _row(db, cur.merged_into);
  return cur && cur.id !== row.id && !cur.merged_into ? cur : null;
}

/**
 * The row an owner action on `id` means: a merged-away id is the event he now
 * sees (getEvent resolves it the same way), so a link, listing or edit sent
 * with an old id lands on the kept event instead of vanishing.
 */
function _target(db, id) {
  const r = _row(db, id);
  if (!r || !r.merged_into) return r;
  return _keeperOf(db, r);
}

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/** The id an owner action on `id` lands on (see _target), or null. */
function resolveEventId(db, id) {
  const r = _target(db, id);
  return r ? r.id : null;
}

// ---- 072 event_details -------------------------------------------------------
const DETAIL_COLS = Object.freeze(['billed_as', 'milestone', 'artist_reason', 'provider_hold']);

function _details(db, id) {
  if (!_hasTable(db, 'event_details')) return null;
  return db.prepare('SELECT * FROM event_details WHERE event_id = ?').get(id) || null;
}

/** Upsert the given event_details columns of one event (unknown keys ignored; before 072 a no-op). */
function writeDetails(db, id, patch, now) {
  if (!_hasTable(db, 'event_details')) return;
  const keys = Object.keys(patch || {}).filter((k) => DETAIL_COLS.includes(k));
  if (!keys.length) return;
  db.prepare(`INSERT INTO event_details (event_id, ${keys.join(', ')}, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, ?)
              ON CONFLICT(event_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = excluded.updated_at`)
    .run(id, ...keys.map((k) => patch[k]), now);
}

// The owner's sheet fields kept in event_details (only the keys he sent).
function _detailInput(input) {
  const out = {};
  if (Object.hasOwn(input, 'billedAs')) out.billed_as = optText(input.billedAs, 200, 'Billed as');
  if (Object.hasOwn(input, 'milestone')) {
    if (input.milestone != null && !MILESTONES.includes(input.milestone)) fail('Unknown milestone.');
    out.milestone = input.milestone ?? null;
  }
  return out;
}

// What a provider read says about the row: a hold, and why it got its artist.
// A hold keeps events.status = 'confirmed' (the hold lives in
// event_details.provider_hold, 072), so a raw reader that filters on
// status = 'confirmed' must also leave out provider_hold = 1 if it must not
// treat a hold as booked; the read model's views already do (_groupHoldSql).
function _providerDetails(input, owned) {
  const out = {};
  if (input.hold !== undefined) out.provider_hold = input.hold ? 1 : 0;
  if (Object.hasOwn(input, 'artistReason') && !owned.has('account_id')) {
    out.artist_reason = ARTIST_REASONS.includes(input.artistReason) ? input.artistReason : null;
  }
  return out;
}

// Unticked-calendar rows are invisible everywhere, so never a duplicate candidate.
function _tickedSql(db, alias) {
  if (!_hasTable(db, 'calendar_raw_events') || !_hasTable(db, 'calendar_sources')) return '';
  return ` AND NOT EXISTS (SELECT 1 FROM calendar_raw_events r JOIN calendar_sources s ON s.id = r.source_id
                            WHERE r.event_id = ${alias}.id AND s.enabled = 0)`;
}

/**
 * Keep 069's event-linked tasks in step (move offset tasks, flag tasks of a
 * cancelled / deleted / merged-away event) inside the same transaction.
 * tasks-recurrence requires this file, so it is loaded lazily here.
 */
function _reconcileTasks(db, now, ids) {
  if (!_hasTable(db, 'journal_task_meta') || !_hasTable(db, 'journal_notes')) return;
  const { reconcileEventTasks } = require('./tasks-recurrence');
  for (const id of new Set(ids.filter(Boolean))) reconcileEventTasks({ eventId: id }, { db, now });
}

function _log(row) {
  if (!row || !row.merge_log) return null;
  try {
    const v = JSON.parse(row.merge_log);
    return v && typeof v === 'object' ? v : null;
  } catch (_) { return null; }
}
function _setLog(db, id, log) {
  db.prepare('UPDATE events SET merge_log = ? WHERE id = ?').run(JSON.stringify(log), id);
}

/** Recompute dedupe_key after a write outside _fields (merge fill, un-merge). */
function _rekey(db, id) {
  const r = _row(db, id);
  if (r) db.prepare('UPDATE events SET dedupe_key = ? WHERE id = ?').run(dedupeKey(r.account_id, r.central_day, r.venue, r.title), id);
}

/**
 * A kept event that absorbed calendar rows is cancelled only when EVERY
 * calendar row in its group says cancelled (the gig on two calendars, one of
 * them tidied up), and is back as soon as one says confirmed. Only live
 * calendar rows vote: an email is a one-time snapshot that never sends a
 * cancellation, and a manual row has no provider. -> 'confirmed' | 'cancelled'
 */
function _groupStatus(db, keeper) {
  const rows = db.prepare("SELECT status FROM events WHERE merged_into = ? AND source = 'google'").all(keeper.id);
  if (keeper.source === 'google') rows.push({ status: keeper.provider_status || 'confirmed' });
  return rows.length && rows.every((r) => r.status === 'cancelled') ? 'cancelled' : 'confirmed';
}

// The duplicate key's inputs, plus whether the row is live: an update that
// changes one of them can land an event on another gig's day.
const DEDUPE_COLS = Object.freeze(['central_day', 'account_id', 'venue', 'title', 'layer', 'status']);

/**
 * Candidates to ASK about after a provider UPDATE: only when the update
 * changed what the duplicate check looks at (moved onto another day,
 * renamed, re-mapped, back from cancelled). A merged-away row asks for the
 * row it was merged into. Never merges.
 */
function _movedCandidates(db, prev, after, keeper) {
  if (!after || !DEDUPE_COLS.some((c) => prev[c] !== after[c])) return [];
  const target = keeper ? _row(db, keeper.id) : after;
  if (!target || target.layer !== 'main' || target.status !== 'confirmed' || target.deleted_at || target.merged_into) return [];
  return dedupeCandidates({ id: target.id }, { db });
}

// ---- public API --------------------------------------------------------------
function dedupeCandidates(args = {}, ctx = {}) {
  const db = resolveDb(ctx);
  let ev = args;
  if (args.id) {
    const r = _row(db, args.id);
    if (!r) return [];
    ev = r;
  }
  const day = ev.central_day || ev.centralDay;
  if (!day) return [];
  const accountId = ev.account_id !== undefined ? ev.account_id : (ev.accountId ?? null);
  const rows = db.prepare(`
    SELECT id, account_id, title, venue, central_day FROM events
     WHERE central_day = ? AND deleted_at IS NULL AND merged_into IS NULL AND status = 'confirmed'
       AND layer = 'main' AND id <> ? AND (account_id IS ? OR account_id IS NULL OR ? IS NULL)${_tickedSql(db, 'events')}`)
    .all(day, ev.id || '', accountId, accountId);
  const out = [];
  for (const r of rows) {
    let reason = null;
    if (ev.venue && r.venue && similar(ev.venue, r.venue)) reason = 'same-day-similar-venue';
    else if (similar(ev.title, r.title)) reason = 'same-day-similar-title';
    else if ((ev.venue && similar(ev.venue, r.title)) || (r.venue && similar(ev.title, r.venue))) reason = 'same-day-similar-venue';
    if (reason) out.push({ id: r.id, title: r.title, venue: r.venue, centralDay: r.central_day, accountId: r.account_id, reason });
  }
  return out;
}

function createEvent(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const source = input.source || 'manual';
  if (!SOURCES.includes(source)) fail('Unknown event source.');
  const sourceRef = optText(input.sourceRef, 1600, 'Source reference');
  return tx(db, () => {
    const f = _fields(db, input, null);
    const id = _insert(db, f, { source, sourceRef, now });
    writeDetails(db, id, _detailInput(input), now);
    const ev = _row(db, id);
    return { ok: true, event: ev, candidates: ev.layer === 'main' ? dedupeCandidates({ id }, { db }) : [] };
  });
}

/**
 * The owner edits an event. On a calendar / email event the content fields he
 * changes become his (owner_fields): a later provider read keeps them. Time
 * and status still follow the calendar.
 */
function updateEvent(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const prev = _target(db, input.id);
    if (!prev) fail('Event not found.');
    const f = _fields(db, input, prev);
    const extra = {};
    if (prev.source !== 'manual') {
      const owned = _ownerFields(prev);
      for (const [k, col] of Object.entries(OWNER_KEYS)) if (Object.hasOwn(input, k) && f[col] !== prev[col]) owned.add(col);
      // A time he set is his until the provider next moves it ('time': the
      // read models' stand-in shows it; upsertFromProvider drops the mark).
      if (TIME_COLS.some((c) => f[c] !== prev[c])) owned.add(OWNER_TIME);
      if (owned.size) extra.owner_fields = JSON.stringify([...owned].sort());
    }
    _update(db, prev.id, f, now, extra);
    const det = _detailInput(input);
    // His own pick of the artist is no longer a guess from the title.
    if (prev.source !== 'manual' && Object.hasOwn(input, 'accountId') && f.account_id !== prev.account_id) det.artist_reason = null;
    writeDetails(db, prev.id, det, now);
    _reconcileTasks(db, now, [prev.id]);
    return { ok: true, event: _row(db, prev.id) };
  });
}

function softDeleteEvent({ id } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const row = _target(db, id);
    if (!row) return { ok: false };
    const r = db.prepare('UPDATE events SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, now, row.id);
    _reconcileTasks(db, now, [row.id]);
    return { ok: r.changes === 1 };
  });
}

function restoreEvent({ id } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const row = _target(db, id);
    if (!row) return { ok: false };
    const r = db.prepare('UPDATE events SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL').run(now, row.id);
    _reconcileTasks(db, now, [row.id]);
    return { ok: r.changes === 1 };
  });
}

function _setStatus(id, status, ctx) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const row = _target(db, id);
    if (!row) return { ok: false };
    // Google owns a calendar event's status: a cancel here would come undone
    // at the next calendar read, so it is refused instead of half-working.
    if (row.source === 'google') fail('This event comes from Google Calendar. Cancel or restore it there.', 'E_PROVIDER_STATUS');
    const r = db.prepare('UPDATE events SET status = ?, updated_at = ? WHERE id = ? AND status <> ?').run(status, now, row.id, status);
    _reconcileTasks(db, now, [row.id]);
    return { ok: r.changes === 1 };
  });
}
function cancelEvent({ id } = {}, ctx = {}) { return _setStatus(id, 'cancelled', ctx); }
function uncancelEvent({ id } = {}, ctx = {}) { return _setStatus(id, 'confirmed', ctx); }

/**
 * Create-or-update from a provider row (a Google instance / a saved email).
 * The (source, sourceRef) pair is the identity: a match is the same row and is
 * updated in place (the only automatic merge). A row the owner deleted stays
 * deleted. A row the owner merged away passes its new time and status to the
 * row it was merged into. A cancelled row with no match is not created. No
 * match -> a new event plus any duplicate candidates to ASK about.
 * A cancellation may carry only { source, sourceRef, status: 'cancelled' }.
 */
function upsertFromProvider(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const source = input.source;
  if (!SOURCES.includes(source) || source === 'manual') fail('Unknown event source.');
  const sourceRef = reqText(input.sourceRef, 1600, 'Source reference');
  const instanceId = input.instanceId == null ? null : String(input.instanceId).slice(0, 200);
  const status = input.status || 'confirmed';
  if (!STATUSES.includes(status)) fail('Unknown event status.');
  return tx(db, () => {
    const prev = db.prepare('SELECT * FROM events WHERE source = ? AND source_ref = ?').get(source, sourceRef);
    if (prev) {
      // The owner's own edits win over the provider's copy of those fields.
      const pinned = { ...input };
      const owned = _ownerFields(prev);
      for (const [k, col] of Object.entries(OWNER_KEYS)) if (owned.has(col)) delete pinned[k];
      const f = _fields(db, pinned, prev);
      const prevSaid = prev.provider_status || prev.status;
      // A kept row's visible status is its group's vote, not just its own.
      const absorbed = !prev.merged_into && !!db.prepare('SELECT 1 FROM events WHERE merged_into = ? LIMIT 1').get(prev.id);
      const extra = {
        status: absorbed && status === prevSaid ? prev.status : status,
        provider_status: status,
        instance_id: instanceId != null ? instanceId : prev.instance_id,
      };
      // The provider moved the time: it is no longer the one he set.
      if (owned.has(OWNER_TIME) && TIME_COLS.some((c) => f[c] !== prev[c])) {
        owned.delete(OWNER_TIME);
        extra.owner_fields = _ownerJson(owned);
      }
      _update(db, prev.id, f, now, extra);
      writeDetails(db, prev.id, _providerDetails(input, owned), now);
      if (absorbed && status !== prevSaid) {
        db.prepare('UPDATE events SET status = ? WHERE id = ?').run(_groupStatus(db, _row(db, prev.id)), prev.id);
      }
      const keeper = _keeperOf(db, prev);
      if (keeper) {
        const timeMoved = TIME_COLS.some((c) => f[c] !== prev[c]);
        if (timeMoved) {
          const kf = _fields(db, {}, keeper);
          for (const c of TIME_COLS) kf[c] = f[c];
          kf.dedupe_key = dedupeKey(kf.account_id, kf.central_day, kf.venue, kf.title);
          const kOwned = _ownerFields(keeper);
          const kExtra = {};
          if (kOwned.delete(OWNER_TIME)) kExtra.owner_fields = _ownerJson(kOwned);
          _update(db, keeper.id, kf, now, kExtra);
        }
        if (status !== prevSaid) {
          db.prepare('UPDATE events SET status = ?, updated_at = ? WHERE id = ?').run(_groupStatus(db, _row(db, keeper.id)), now, keeper.id);
        }
      }
      _reconcileTasks(db, now, [prev.id, keeper && keeper.id]);
      const after = _row(db, prev.id);
      return { ok: true, event: after, created: false, candidates: _movedCandidates(db, prev, after, keeper) };
    }
    if (status === 'cancelled') return { ok: true, event: null, created: false, candidates: [] };
    const f = _fields(db, input, null);
    const id = _insert(db, f, { source, sourceRef, instanceId, status, now });
    db.prepare('UPDATE events SET provider_status = ? WHERE id = ?').run(status, id);
    writeDetails(db, id, _providerDetails(input, new Set()), now);
    const ev = _row(db, id);
    return { ok: true, event: ev, created: true, candidates: ev.layer === 'main' ? dedupeCandidates({ id }, { db }) : [] };
  });
}

const PICK_FIELDS = Object.freeze(['title', 'venue', 'city', 'time']);

// The merge sheet's per-row choices -> { field: 'keep'|'drop' } (only fields sent).
function _picks(picks) {
  if (picks == null) return {};
  if (typeof picks !== 'object' || Array.isArray(picks)) fail('Unknown merge choice.');
  const out = {};
  for (const [k, v] of Object.entries(picks)) {
    if (v == null) continue;
    if (!PICK_FIELDS.includes(k) || !['keep', 'drop'].includes(v)) fail('Unknown merge choice.');
    out[k] = v;
  }
  return out;
}

/**
 * The owner said "same gig": fold dropId into keepId, keeping every
 * attachment. Refused across layers (a personal entry never absorbs a show)
 * and when only one side is cancelled. Merging an already-merged pair again is
 * a no-op. What moved is recorded on the absorbed row (merge_log) so
 * unmergeEvents can put it back.
 *
 * picks: the field he took from the absorbed row (title / venue / city / time
 * = 'drop') is written onto the kept row; on a calendar / email kept row it
 * becomes his (owner_fields), so a later read keeps it. A time pick is
 * refused while either side's group holds a Google row (its next read would
 * undo it: a merged-in Google row passes its time on to the kept row), and
 * onto an email kept row (its own re-read would undo it): E_PROVIDER_TIME.
 * A field he picked is never also filled. The absorbed row's notes are not
 * lost: the row stays, and getEvent lists them (mergedNotes).
 */
function mergeEvents({ keepId, dropId, picks = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (!keepId || !dropId || keepId === dropId) fail('Pick two different events.');
  const pick = _picks(picks);
  return tx(db, () => {
    const keep = _row(db, keepId);
    const drop = _row(db, dropId);
    if (!keep || !drop || keep.deleted_at || drop.deleted_at) fail('Event not found.');
    if (drop.merged_into === keepId) return { ok: true, keepId, already: true };
    if (keep.merged_into || drop.merged_into) fail('One of these events was already merged.');
    if (keep.account_id && drop.account_id && keep.account_id !== drop.account_id) fail('These events belong to different artists.');
    if (keep.layer !== drop.layer) fail('A travel or personal entry cannot be merged with a show or press event.');
    if (keep.status !== drop.status) fail('One of these events is cancelled. Restore it before merging.');
    // Either GROUP, not just either row: a Google row merged in earlier also
    // passes its time on to the kept row at every read.
    if (pick.time === 'drop' && (keep.source === 'google' || drop.source === 'google'
      || db.prepare("SELECT 1 FROM events WHERE merged_into IN (?, ?) AND source = 'google' LIMIT 1").get(keepId, dropId))) {
      fail('Google Calendar sets this event\'s time. Change the time there.', 'E_PROVIDER_TIME');
    }
    // A time picked onto an email row would be undone by the next read of that
    // email (time is never an owner field): keep his own row instead.
    if (pick.time === 'drop' && keep.source !== 'manual') {
      fail('This event\'s time comes from its email. Keep the other event, or change the time after merging.', 'E_PROVIDER_TIME');
    }
    // seq orders the merges into one keeper, so undo can insist on last-in, first-out.
    const seq = 1 + db.prepare('SELECT merge_log FROM events WHERE merged_into = ?').all(keepId)
      .reduce((m, r) => Math.max(m, Number((_log(r) || {}).seq) || 0), 0);
    const log = { keepId, at: now, seq, links: [], listings: [], keepListings: [], files: [], tasks: [], children: [], fill: {} };
    const addLink = db.prepare(`INSERT OR IGNORE INTO event_links (event_id, target_type, target_id, role, created_at)
                                VALUES (?, ?, ?, ?, ?)`);
    for (const l of db.prepare('SELECT target_type, target_id, role, created_at FROM event_links WHERE event_id = ? ORDER BY id').all(dropId)) {
      const moved = addLink.run(keepId, l.target_type, l.target_id, l.role, l.created_at).changes === 1;
      log.links.push({ ...l, moved });
    }
    db.prepare('DELETE FROM event_links WHERE event_id = ?').run(dropId);
    log.listings = db.prepare('SELECT site, done_at FROM event_listings WHERE event_id = ?').all(dropId);
    log.keepListings = db.prepare('SELECT site, done_at FROM event_listings WHERE event_id = ?').all(keepId);
    // A listing done on either row counts as done (earliest done_at wins).
    db.prepare(`INSERT INTO event_listings (event_id, site, done_at)
                SELECT ?, site, done_at FROM event_listings WHERE event_id = ? AND true
                ON CONFLICT(event_id, site) DO UPDATE SET done_at = CASE
                  WHEN event_listings.done_at IS NULL THEN excluded.done_at
                  WHEN excluded.done_at IS NULL THEN event_listings.done_at
                  ELSE min(event_listings.done_at, excluded.done_at) END`).run(keepId, dropId);
    db.prepare('DELETE FROM event_listings WHERE event_id = ?').run(dropId);
    if (_hasTable(db, 'file_items')) {
      log.files = db.prepare('SELECT id FROM file_items WHERE event_id = ?').all(dropId).map((r) => r.id);
      db.prepare('UPDATE file_items SET event_id = ? WHERE event_id = ?').run(keepId, dropId);
    }
    if (_hasTable(db, 'journal_task_meta')) {
      log.tasks = db.prepare('SELECT note_id FROM journal_task_meta WHERE event_id = ?').all(dropId).map((r) => r.note_id);
      db.prepare('UPDATE journal_task_meta SET event_id = ? WHERE event_id = ?').run(keepId, dropId);
    }
    // Re-point anything already merged into the absorbed row (chains stay one
    // hop). Its own merge record now names the new keeper and the hop it came
    // through (via), so that earlier merge can still be undone.
    log.children = db.prepare('SELECT id FROM events WHERE merged_into = ?').all(dropId).map((r) => r.id);
    for (const cid of log.children) {
      const cl = _log(_row(db, cid));
      if (cl) _setLog(db, cid, { ...cl, keepId, via: [...(cl.via || []), dropId] });
    }
    db.prepare('UPDATE events SET merged_into = ? WHERE merged_into = ?').run(keepId, dropId);
    // "Keep both" answers are stored by group id: one naming the absorbed row
    // now names the kept one (he said X is not the absorbed gig, so X is not
    // this group either). A keep/drop answer is simply dropped: he merged them.
    log.dismissals = _moveDismissals(db, dropId, keepId);
    // Picked values first (prev kept for undo), then fill what is still empty.
    log.picks = {};
    log.ownerAdded = [];
    const owned = _ownerFields(keep);
    for (const c of ['title', 'venue', 'city']) {
      if (pick[c] !== 'drop' || drop[c] === keep[c]) continue;
      log.picks[c] = { prev: keep[c], value: drop[c] };
      if (keep.source !== 'manual' && !owned.has(c)) { owned.add(c); log.ownerAdded.push(c); }
    }
    if (pick.time === 'drop' && TIME_COLS.some((c) => drop[c] !== keep[c])) {
      log.picks.time = {
        prev: Object.fromEntries(TIME_COLS.map((c) => [c, keep[c]])),
        value: Object.fromEntries(TIME_COLS.map((c) => [c, drop[c]])),
      };
    }
    for (const c of ['venue', 'city', 'notes', 'release_id']) {
      if (!Object.hasOwn(pick, c) && keep[c] == null && drop[c] != null) log.fill[c] = drop[c];
    }
    if (keep.account_id == null && drop.account_id != null) log.fill.account_id = drop.account_id;
    const apply = { ...log.fill };
    for (const [c, p] of Object.entries(log.picks)) {
      if (c === 'time') Object.assign(apply, p.value);
      else apply[c] = p.value;
    }
    if (log.ownerAdded.length) apply.owner_fields = JSON.stringify([...owned].sort());
    db.prepare(`UPDATE events SET ${Object.keys(apply).map((k) => `${k} = ?`).concat(['updated_at = ?']).join(', ')} WHERE id = ?`)
      .run(...Object.values(apply), now, keepId);
    // Sheet facts (072) fill the same way: only what the kept row lacks.
    const kd = _details(db, keepId) || {};
    const dd = _details(db, dropId) || {};
    log.detailFill = {};
    for (const c of ['billed_as', 'milestone']) if (kd[c] == null && dd[c] != null) log.detailFill[c] = dd[c];
    writeDetails(db, keepId, log.detailFill, now);
    _rekey(db, keepId);
    db.prepare('UPDATE events SET merged_into = ?, merge_log = ?, updated_at = ? WHERE id = ?')
      .run(keepId, JSON.stringify(log), now, dropId);
    _reconcileTasks(db, now, [keepId, dropId]);
    return { ok: true, keepId };
  });
}

/**
 * Undo a "same gig" merge: dropId comes back as its own event with what the
 * merge moved (links, listings, file items, tasks, re-pointed merges, filled
 * fields). Anything added to the kept event AFTER the merge stays there. Time
 * or status changes the calendar passed on while merged are not rewound. A
 * picked title / venue / city goes back only while it is still the picked
 * value; on a Google kept row whose pin the merge added, it goes back to what
 * Google says now (not the merge-time copy), and the pin comes off.
 *
 * Undo is last-in, first-out. A merge record describes the keeper as it was
 * at THAT merge, so it is only replayed against that keeper in that state:
 * refused (code 'E_UNDO_ORDER', err.undoFirst = the id to undo first) while
 * the row reached its keeper through a hop (C into A, then A into B: undo A
 * first) or while a later merge into the same keeper is still in place.
 */
function unmergeEvents({ dropId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const drop = _row(db, dropId);
    if (!drop || !drop.merged_into) fail('This event is not merged.');
    const log = _log(drop);
    if (!log || log.keepId !== drop.merged_into) fail('This merge cannot be undone.');
    const keepId = log.keepId;
    const order = (undoFirst) => {
      const err = new Error('Undo the later merge first.');
      err.code = 'E_UNDO_ORDER';
      err.undoFirst = undoFirst;
      throw err;
    };
    if (log.via && log.via.length) order(log.via[log.via.length - 1]);
    const later = db.prepare('SELECT id, merge_log FROM events WHERE merged_into = ? AND id <> ?').all(keepId, dropId)
      .map((r) => ({ id: r.id, l: _log(r) || {} }))
      .filter((r) => !(r.l.via && r.l.via.length) && (Number(r.l.seq) || 0) > (Number(log.seq) || 0))
      .sort((a, b) => b.l.seq - a.l.seq);
    if (later.length) order(later[0].id);
    const addLink = db.prepare(`INSERT OR IGNORE INTO event_links (event_id, target_type, target_id, role, created_at)
                                VALUES (?, ?, ?, ?, ?)`);
    const delLink = db.prepare('DELETE FROM event_links WHERE event_id = ? AND target_type = ? AND target_id = ?');
    for (const l of log.links || []) {
      addLink.run(dropId, l.target_type, l.target_id, l.role, l.created_at);
      if (l.moved) delLink.run(keepId, l.target_type, l.target_id);
    }
    const keepPrior = new Map((log.keepListings || []).map((l) => [l.site, l]));
    const curKeep = db.prepare('SELECT done_at FROM event_listings WHERE event_id = ? AND site = ?');
    for (const l of log.listings || []) {
      db.prepare(`INSERT INTO event_listings (event_id, site, done_at) VALUES (?, ?, ?)
                  ON CONFLICT(event_id, site) DO UPDATE SET done_at = excluded.done_at`).run(dropId, l.site, l.done_at);
      const cur = curKeep.get(keepId, l.site);
      const prior = keepPrior.get(l.site);
      // Only a value the merge brought over is taken back.
      if (cur && cur.done_at === l.done_at && (prior ? prior.done_at : null) !== l.done_at) {
        if (prior) db.prepare('UPDATE event_listings SET done_at = ? WHERE event_id = ? AND site = ?').run(prior.done_at, keepId, l.site);
        else db.prepare('DELETE FROM event_listings WHERE event_id = ? AND site = ?').run(keepId, l.site);
      }
    }
    const back = (table, col, ids) => {
      if (!ids || !ids.length || !_hasTable(db, table)) return;
      const st = db.prepare(`UPDATE ${table} SET event_id = ? WHERE event_id = ? AND ${col} = ?`);
      for (const id of ids) st.run(dropId, keepId, id);
    };
    back('file_items', 'id', log.files);
    back('journal_task_meta', 'note_id', log.tasks);
    const child = db.prepare('UPDATE events SET merged_into = ? WHERE merged_into = ? AND id = ?');
    for (const id of log.children || []) {
      if (child.run(dropId, keepId, id).changes !== 1) continue;
      const cl = _log(_row(db, id));
      if (cl) _setLog(db, id, { ...cl, keepId: dropId, via: (cl.via || []).filter((v) => v !== dropId) });
    }
    _restoreDismissals(db, log.dismissals);
    const FILLABLE = new Set(['venue', 'city', 'notes', 'release_id', 'account_id']);
    for (const [c, v] of Object.entries(log.fill || {})) {
      if (FILLABLE.has(c)) db.prepare(`UPDATE events SET ${c} = NULL WHERE id = ? AND ${c} IS ?`).run(keepId, v);
    }
    // A picked value goes back only while it is still the value the merge wrote.
    // On a Google kept row whose pin this merge added, "back" is what Google
    // says NOW (its latest raw row), not the copy from merge time: Google may
    // have renamed the event while the pin held its read off, and an
    // incremental read will not send it again until Google edits it.
    const picked = log.picks || {};
    const keepNow = _row(db, keepId);
    const added = new Set(log.ownerAdded || []);
    const fromGoogle = keepNow.source === 'google' && [...added].some((c) => picked[c])
      ? require('./calendar-sync').providerContent(db, keepId) : null;
    const released = new Set();
    for (const c of ['title', 'venue', 'city']) {
      if (!picked[c] || keepNow[c] !== picked[c].value) continue;
      const back = fromGoogle && added.has(c) ? fromGoogle[c] : picked[c].prev;
      db.prepare(`UPDATE events SET ${c} = ? WHERE id = ?`).run(c === 'title' && back == null ? picked[c].prev : back, keepId);
      released.add(c);
    }
    if (picked.time) {
      const cur = _row(db, keepId);
      if (TIME_COLS.every((c) => cur[c] === picked.time.value[c])) {
        db.prepare(`UPDATE events SET ${TIME_COLS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
          .run(...TIME_COLS.map((c) => picked.time.prev[c]), keepId);
      }
    }
    if ((log.ownerAdded || []).length) {
      const cur = _row(db, keepId);
      const owned = _ownerFields(cur);
      // A field he edited again after the merge stays his.
      for (const c of log.ownerAdded) if (!picked[c] || released.has(c)) owned.delete(c);
      db.prepare('UPDATE events SET owner_fields = ? WHERE id = ?').run(owned.size ? JSON.stringify([...owned].sort()) : null, keepId);
    }
    if (_hasTable(db, 'event_details')) {
      for (const [c, v] of Object.entries(log.detailFill || {})) {
        if (['billed_as', 'milestone'].includes(c)) db.prepare(`UPDATE event_details SET ${c} = NULL WHERE event_id = ? AND ${c} IS ?`).run(keepId, v);
      }
    }
    _rekey(db, keepId);
    db.prepare('UPDATE events SET updated_at = ? WHERE id = ?').run(now, keepId);
    db.prepare('UPDATE events SET merged_into = NULL, merge_log = NULL, updated_at = ? WHERE id = ?').run(now, dropId);
    _reconcileTasks(db, now, [keepId, dropId]);
    return { ok: true, keepId, dropId };
  });
}

// mergeEvents: re-key event_dupe_dismissals rows naming fromId onto toId; the
// returned record lets unmergeEvents put them back.
function _moveDismissals(db, fromId, toId) {
  if (!_hasTable(db, 'event_dupe_dismissals')) return [];
  const ins = db.prepare('INSERT OR IGNORE INTO event_dupe_dismissals (a_id, b_id, created_at) VALUES (?, ?, ?)');
  const out = [];
  for (const d of db.prepare('SELECT a_id, b_id, created_at FROM event_dupe_dismissals WHERE a_id = ? OR b_id = ?').all(fromId, fromId)) {
    const other = d.a_id === fromId ? d.b_id : d.a_id;
    const pair = other === toId ? null : (toId < other ? [toId, other] : [other, toId]);
    const added = !!pair && ins.run(pair[0], pair[1], d.created_at).changes === 1;
    out.push({ a: d.a_id, b: d.b_id, at: d.created_at, to: added ? pair : null });
  }
  db.prepare('DELETE FROM event_dupe_dismissals WHERE a_id = ? OR b_id = ?').run(fromId, fromId);
  return out;
}

// unmergeEvents: the answers go back to the rows they named. The re-keyed copy
// stays (the kept gig was the same as the absorbed one, so it is not the other
// gig either, and he may have answered it again himself while merged). A
// re-keyed answer he took back while merged (undoKeepBoth) stays taken back.
function _restoreDismissals(db, moved) {
  if (!Array.isArray(moved) || !moved.length || !_hasTable(db, 'event_dupe_dismissals')) return;
  const has = db.prepare('SELECT 1 FROM event_dupe_dismissals WHERE a_id = ? AND b_id = ?');
  const ins = db.prepare('INSERT OR IGNORE INTO event_dupe_dismissals (a_id, b_id, created_at) VALUES (?, ?, ?)');
  for (const d of moved) {
    if (d.to && !has.get(d.to[0], d.to[1])) continue;
    ins.run(d.a, d.b, d.at);
  }
}

/**
 * "Not the same" / "Keep both": the pair's question is answered for good
 * (stored by group id, smaller id first). undoKeepBoth asks it again.
 */
function _dupePair(db, aId, bId) {
  if (!_hasTable(db, 'event_dupe_dismissals')) fail('This needs a newer app database.');
  const a = _target(db, aId);
  const b = _target(db, bId);
  if (!a || !b) fail('Event not found.');
  if (a.id === b.id) fail('Pick two different events.');
  return a.id < b.id ? [a.id, b.id] : [b.id, a.id];
}
function keepBoth({ aId, bId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const [x, y] = _dupePair(db, aId, bId);
    db.prepare('INSERT OR IGNORE INTO event_dupe_dismissals (a_id, b_id, created_at) VALUES (?, ?, ?)').run(x, y, now);
    return { ok: true, aId: x, bId: y };
  });
}
function undoKeepBoth({ aId, bId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const [x, y] = _dupePair(db, aId, bId);
    return { ok: db.prepare('DELETE FROM event_dupe_dismissals WHERE a_id = ? AND b_id = ?').run(x, y).changes === 1 };
  });
}

function setListing({ eventId, site, done = true } = {}, ctx = {}) {
  if (!LISTING_SITES.includes(site)) fail('Unknown listing site.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const row = _target(db, eventId);
    if (!row) fail('Event not found.');
    db.prepare(`INSERT INTO event_listings (event_id, site, done_at) VALUES (?, ?, ?)
                ON CONFLICT(event_id, site) DO UPDATE SET done_at = excluded.done_at`)
      .run(row.id, site, done ? now : null);
    return { ok: true, eventId: row.id };
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function upsertContact({ name, email, org, phone } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const n = reqText(name, 200, 'Name');
  const e = optText(email, 320, 'Email');
  if (e && !EMAIL_RE.test(e)) fail('That email address does not look right.');
  const o = optText(org, 200, 'Organisation');
  const p = optText(phone, 60, 'Phone');
  return tx(db, () => {
    if (e) {
      const prev = db.prepare('SELECT * FROM event_contacts WHERE lower(email) = lower(?) AND deleted_at IS NULL').get(e);
      if (prev) {
        db.prepare('UPDATE event_contacts SET org = COALESCE(org, ?), phone = COALESCE(phone, ?), updated_at = ? WHERE id = ?')
          .run(o, p, now, prev.id);
        return { ok: true, existing: true, contact: db.prepare('SELECT * FROM event_contacts WHERE id = ?').get(prev.id) };
      }
    }
    const id = newId();
    db.prepare('INSERT INTO event_contacts (id, name, email, org, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, n, e, o, p, now, now);
    return { ok: true, existing: false, contact: db.prepare('SELECT * FROM event_contacts WHERE id = ?').get(id) };
  });
}

function linkEvent({ eventId, targetType, targetId, role = null } = {}, ctx = {}) {
  if (!LINK_TYPES.includes(targetType)) fail('Unknown link type.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const tid = reqText(targetId, 128, 'Link target');
  return tx(db, () => {
    const row = _target(db, eventId);
    if (!row) fail('Event not found.');
    db.prepare(`INSERT OR IGNORE INTO event_links (event_id, target_type, target_id, role, created_at)
                VALUES (?, ?, ?, ?, ?)`).run(row.id, targetType, tid, optText(role, 60, 'Role'), now);
    return { ok: true, eventId: row.id };
  });
}

function unlinkEvent({ eventId, targetType, targetId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const row = _target(db, eventId);
    return {
      ok: !!row && db.prepare('DELETE FROM event_links WHERE event_id = ? AND target_type = ? AND target_id = ?')
        .run(row.id, targetType, targetId).changes === 1,
    };
  });
}

module.exports = {
  TYPES, SOURCES, LAYERS, STATUSES, LISTING_SITES, LINK_TYPES, CENTRAL_TZ, MAX_SPAN_DAYS, MILESTONES, ARTIST_REASONS,
  createEvent, updateEvent, softDeleteEvent, restoreEvent, cancelEvent, uncancelEvent, upsertFromProvider,
  dedupeCandidates, mergeEvents, unmergeEvents, keepBoth, undoKeepBoth, setListing, upsertContact, linkEvent, unlinkEvent,
  resolveEventId, writeDetails,
  wallToUtc, localParts, localDay, assertTz, similar, normName, dedupeKey,
};
