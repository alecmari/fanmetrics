'use strict';

// Events read model (migration 066, PLAN-1.7 §4.3). 1.7 data foundation
// 2026-10-01. Backend only: no IPC is wired yet.
//
// READ-ONLY. What every view shows of an event:
//   · UTC (startsAt / endsAt as stored), a Central display (the app's ONE day
//     basis, D13) and the event's own local display when its wall clock
//     differs from Central's (an out-of-town gig: "Tue, Oct 20 · 2:00 PM CDT"
//     and "Tue, Oct 20 · 8:00 PM BST local"). The zone is its abbreviation
//     when one exists (CDT, BST, CEST), else the city ("9:00 AM Tokyo time"). An all-day event is a day: shown as written, never shifted, no
//     local line.
//   · Hidden from every view: cancelled rows, rows merged into another, rows
//     from a calendar he unticked. Soft-deleted rows only through
//     listDeletedEvents (so they can be restored). A merged group is ONE row
//     (groupId = the kept event): when a calendar setting hides the kept row,
//     the group's newest show that arrived another way stands in for it.
//   · neverInReports: travel and personal layers (§4.3 table). They are left
//     out of chartMarkers and nextUp, and a report must drop them. For a
//     calendar event the layer is read from its calendar's CURRENT kind (a
//     calendar re-marked personal is personal at once, whatever the stored
//     projection says).
//   · An event sits on every Central day it covers (centralDay ..
//     centralEndDay): a multi-day all-day event, or a timed one that runs
//     past midnight Central.
//   · chartMarkers are a day and a LABEL only ("Oct 18 · Knuckleheads show").
//     Never causal wording; nothing here compares the event with a number. A
//     marker never sits outside the asked range: an event that began earlier
//     is placed on `from` and says so ("Oct 1 · Tour (since Sep 28)").
//   · layerSafetyViolations(db) is the invariant check behind all of the
//     above: no travel / personal event reaches chartMarkers, nextUp or a
//     main-layer list. One query by default (diagnostics); { deep: true }
//     replays the views (tests fuzz that).
//
// API (args, ctx?) with ctx = { db? }; a missing DB -> null, a DB before 066
// -> { available: false, ... } with empty lists.
//   · A Google hold (status 'tentative', 072 provider_hold) is shown
//     (view.tentative) but never reaches chartMarkers, nextUp or a report.
//     It is the GROUP's fact (_groupHoldSql): the kept row and a stand-in
//     always agree.
//   · Cost of the 072 joins + group hold, measured 2026-10-01 on a VACUUM INTO
//     copy of the frozen fixture plus 3,000 events (1 in 7 a hold, 300
//     merges), 6-week range, 168 shown: listEvents 3.5 -> 3.9 ms, nextUp
//     2.4 -> 2.2 ms (start bound added), layerSafetyViolations 6.2 -> 6.4 ms,
//     loadEventCalendar 5.5 ms.
//   listEvents({ from, to, accountIds?, layers?, types?, holds? })  -> { available, from, to, events: [view] }
//     holds: false leaves Google holds out (what a report or a count reads)
//   getEvent({ id })                                     -> { available, event: view + { links, listings, contacts,
//       provider, providers, members, mergedNotes } } | null
//     provider: the group's Google row as Google has it (title, notes = its
//       description, calendar, kind, htmlLink, readAt, ownerFields,
//       artistReason, guessed); null when no member came from Google.
//       artistReason is 'owner' (and guessed false) once he set the artist.
//       providers: every Google row in the group.
//     members: the rows merged into it [{ id, source, title, mergedAt, seq,
//       undoable, undoFirst }] (undoable = unmergeEvents would accept it now).
//     mergedNotes: [{ eventId, source, title, notes }] the members' own notes
//       (live), so a merge never hides what an email said.
//   listContacts({ q, limit? })                          -> { available, contacts: [{ id, name, email, org }] }
//   listDeletedEvents({ accountIds? })                   -> { available, events: [view] }
//   nextUp({ accountId, now })                           -> { available, event: view | null }
//   chartMarkers({ accountId, from, to })                -> { available, markers: [{ day, label, eventId, type }] }
//   layerSafetyViolations({ db?, deep? })                -> [{ where, eventId }]
//   mainVisibleSql()                                     -> the shared WHERE over the shown table
//   pendingDuplicates({ from, to, accountIds?, dismissed? }) -> { available, pairs: [{ day, reason, a: view, b: view }] }
//     The "Same gig?" questions still open in a range, recomputed from the
//     rows (write-models/events.js dedupeCandidates), so a question is never
//     lost because the read that raised it had no dialog open. A merged pair
//     is one group and drops out by itself. Pairs he answered "not the same"
//     (events.js keepBoth, 072 event_dupe_dismissals) are read here; a
//     dismissed: [[idA, idB], ...] argument is merged in.
//   eventView(row)                                       -> view (pure)
// from / to are Central days 'YYYY-MM-DD', inclusive. accountIds: a list
// (one or both artists); all-artists events (account_id NULL) are always in.

const { tryDb } = require('../db/helpers/db-safe');

const CENTRAL_TZ = 'America/Chicago';
const MAX_SPAN_DAYS = 400; // = write-models/events.js MAX_SPAN_DAYS (pinned by a test)
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const REPORT_LAYERS = new Set(['main']);
const SHOW_WORD = { show: 'show', press: '', radio_tv_sync: '', campaign: '', release_milestone: '', other: '' };

function _db(ctx) { return (ctx && ctx.db) || tryDb(); }

function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

const _fmts = new Map();
function _fmt(tz, kind) {
  const k = `${tz}|${kind}`;
  let f = _fmts.get(k);
  if (!f) {
    const opts = kind === 'time'
      ? { timeZone: tz, hour: 'numeric', minute: '2-digit' }
      : kind === 'parts'
        ? { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
        : { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' };
    f = new Intl.DateTimeFormat('en-US', opts);
    _fmts.set(k, f);
  }
  return f;
}

function _wall(iso, tz) {
  const p = Object.fromEntries(_fmt(tz, 'parts').formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}` };
}

/** 'Sat, Oct 31' for a calendar day (formatted in UTC so the day never moves). */
function dayLabel(day) {
  return _fmt('UTC', 'day').format(new Date(`${day}T12:00:00Z`));
}
function _shortDay(day) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
    .format(new Date(`${day}T12:00:00Z`));
}

// The zone's short name at that instant: en-US knows the American ones
// (CDT), en-GB the European ones (BST, CEST); a bare offset ("GMT+9") becomes
// the city ("Tokyo time").
const _zoneFmts = new Map();
function _zoneName(iso, tz) {
  for (const loc of ['en-US', 'en-GB']) {
    const k = `${loc}|${tz}`;
    let f = _zoneFmts.get(k);
    if (!f) { f = new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: 'short' }); _zoneFmts.set(k, f); }
    const name = (f.formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName') || {}).value || '';
    if (name && !/^(GMT|UTC)[+\-−]/.test(name)) return name;
  }
  const city = String(tz).split('/').pop().replace(/_/g, ' ');
  return `${city} time`;
}

function _display(iso, tz) {
  const w = _wall(iso, tz);
  const time = `${_fmt(tz, 'time').format(new Date(iso)).replace(/\s/g, ' ')} ${_zoneName(iso, tz)}`;
  return { day: w.day, time: w.time, label: `${dayLabel(w.day)} · ${time}`, timeLabel: time, tz };
}

/** One event row -> the shape every view uses. Pure. */
function eventView(r) {
  const allDay = r.all_day === 1;
  const layer = r.eff_layer || r.layer;
  let central;
  let local = null;
  if (allDay) {
    const span = r.end_day && r.end_day !== r.start_day ? ` – ${dayLabel(r.end_day)}` : '';
    central = { day: r.start_day, endDay: r.end_day || r.start_day, time: null, label: `${dayLabel(r.start_day)}${span} · All day`, tz: CENTRAL_TZ };
  } else {
    central = _display(r.starts_at, CENTRAL_TZ);
    if (r.tz !== CENTRAL_TZ) {
      const l = _display(r.starts_at, r.tz);
      // "8:00 PM BST local"; a city name already says where ("9:00 AM Tokyo time").
      if (l.day !== central.day || l.time !== central.time) local = { ...l, label: / time$/.test(l.timeLabel) ? l.label : `${l.label} local` };
    }
  }
  return {
    id: r.id,
    groupId: r.group_id || r.merged_into || r.id,
    accountId: r.account_id,
    type: r.type,
    title: r.title,
    venue: r.venue,
    city: r.city,
    notes: r.notes,
    releaseId: r.release_id,
    source: r.source,
    layer,
    status: r.status,
    allDay,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    tz: r.tz,
    localDay: r.start_day,
    centralDay: allDay ? r.start_day : r.central_day,
    centralEndDay: allDay ? (r.end_day || r.start_day) : (r.end_central_day || r.central_day),
    central,
    local,
    neverInReports: !REPORT_LAYERS.has(layer),
    billedAs: r.billed_as || null,
    milestone: r.milestone || null,
    tentative: r.provider_hold === 1,
    deleted: r.deleted_at != null,
    deletedAt: r.deleted_at,
    updatedAt: r.updated_at,
  };
}

const _hasCal = (db) => _hasTable(db, 'calendar_raw_events') && _hasTable(db, 'calendar_sources');
// The layer a row is in now: travel / personal taken live from its calendar's kind.
function _effLayerSql(db, a) {
  if (!_hasCal(db)) return `${a}.layer`;
  return `COALESCE((SELECT s.kind FROM calendar_raw_events r JOIN calendar_sources s ON s.id = r.source_id
                     WHERE r.event_id = ${a}.id AND s.kind IN ('travel', 'personal')
                     ORDER BY s.kind = 'personal' DESC LIMIT 1), ${a}.layer)`;
}
// 1 when the row came from a calendar he unticked.
function _untickedSql(db, a) {
  if (!_hasCal(db)) return '0';
  return `EXISTS (SELECT 1 FROM calendar_raw_events r JOIN calendar_sources s ON s.id = r.source_id
                   WHERE r.event_id = ${a}.id AND s.enabled = 0)`;
}

// A GROUP is a hold (provider_hold = 1) only when some Google row in it is a
// hold and nothing in it says the gig is on: no Google row that is confirmed
// (cancelled rows do not vote) and no email / manual row (he or a booking
// email said it is booked). The same answer for the kept row and for any
// stand-in, so unticking a calendar never turns a hold into a booked gig or
// the other way round. Each probe is an index lookup (event id / merged_into);
// the NOT EXISTS half only runs for a group that has a hold at all.
function _groupHoldSql(g) {
  const hold = `(SELECT 1 FROM event_details hd WHERE hd.event_id = ${g} AND hd.provider_hold = 1)
             OR EXISTS (SELECT 1 FROM events hm JOIN event_details hd ON hd.event_id = hm.id
                         WHERE hm.merged_into = ${g} AND hd.provider_hold = 1)`;
  const on = (x) => `(${x}.source <> 'google' OR (COALESCE(od.provider_hold, 0) = 0 AND COALESCE(${x}.provider_status, ${x}.status) <> 'cancelled'))`;
  const booked = `EXISTS (SELECT 1 FROM events ok LEFT JOIN event_details od ON od.event_id = ok.id WHERE ok.id = ${g} AND ${on('ok')})
               OR EXISTS (SELECT 1 FROM events ok LEFT JOIN event_details od ON od.event_id = ok.id WHERE ok.merged_into = ${g} AND ${on('ok')})`;
  return `CASE WHEN EXISTS ${hold} THEN (CASE WHEN ${booked} THEN 0 ELSE 1 END) ELSE 0 END`;
}

// 072 event_details columns over a row set u (id, group_id): the hold is the
// group's (_groupHoldSql). Sheet facts (billed as, milestone) are only ever
// the owner's, and he edits the GROUP through its kept row, so in the views
// (standIn) a stand-in shows the kept row's whenever the kept row has a
// details row at all, so a value he cleared stays cleared (a merge copies the
// member's facts onto the kept row and unmerge takes them back, so the
// member's own copy is never newer); only with no kept details row does it
// fall back to its own. Its
// artist reason is the kept row's when the artist came from there
// (u.k_artist = 1, _shownSql). Elsewhere a row's own facts come first.
function _withDetails(db, inner, { standIn = false } = {}) {
  if (!_hasTable(db, 'event_details')) {
    return `(SELECT u.*, 0 AS provider_hold, NULL AS billed_as, NULL AS milestone, NULL AS artist_reason FROM ${inner} u) e`;
  }
  const facts = standIn
    ? `CASE WHEN dk.event_id IS NOT NULL THEN dk.billed_as ELSE d.billed_as END AS billed_as,
                  CASE WHEN dk.event_id IS NOT NULL THEN dk.milestone ELSE d.milestone END AS milestone,
                  CASE WHEN u.k_artist = 1 THEN dk.artist_reason ELSE d.artist_reason END AS artist_reason`
    : `COALESCE(d.billed_as, dk.billed_as) AS billed_as, COALESCE(d.milestone, dk.milestone) AS milestone,
                  d.artist_reason AS artist_reason`;
  return `(SELECT u.*, ${_groupHoldSql('u.group_id')} AS provider_hold, ${facts}
             FROM ${inner} u LEFT JOIN event_details d ON d.event_id = u.id
             LEFT JOIN event_details dk ON dk.event_id = u.group_id AND u.group_id <> u.id) e`;
}

// Every row, as stored, plus eff_layer / unticked / group_id. getEvent and
// listDeletedEvents read this; the views read _shownSql.
function _fromSql(db) {
  return _withDetails(db, `(SELECT ev.*, ${_effLayerSql(db, 'ev')} AS eff_layer, ${_untickedSql(db, 'ev')} AS unticked,
                  COALESCE(ev.merged_into, ev.id) AS group_id FROM events ev)`);
}

const _colCache = new WeakMap();
function _eventCols(db) {
  let cols = _colCache.get(db);
  if (!cols) { cols = db.prepare('PRAGMA table_info(events)').all().map((c) => c.name); _colCache.set(db, cols); }
  return cols;
}

// Columns the owner can make his own on the kept row -> the owner_fields token
// that marks them (write-models/events.js OWNER_KEYS; 'time' = TIME_COLS).
const OWNER_COL_TOKEN = Object.freeze({
  type: 'type', title: 'title', venue: 'venue', city: 'city', notes: 'notes', account_id: 'account_id', release_id: 'release_id',
  starts_at: 'time', ends_at: 'time', tz: 'time', all_day: 'time', start_day: 'time', end_day: 'time', central_day: 'time', end_central_day: 'time',
});
// 1 when the kept row k holds the owner's value for that token: a manual row
// is all his; a calendar / email row only for what owner_fields lists.
function _keptOwnsSql(k, token) {
  return `(${k}.source = 'manual' OR instr(COALESCE(${k}.owner_fields, ''), '"${token}"') > 0)`;
}

/**
 * What the views show: one row per merged group (group_id = the kept event).
 * Normally the kept event itself. When the kept event's calendar is unticked,
 * or re-marked travel / personal while the group also holds a show he got
 * another way (an email, a manual entry, a ticked calendar), the group is
 * shown through its newest such member instead (a stand-in), so a calendar
 * setting never hides a gig that arrived by email. A stand-in carries the
 * group's status and deletion and fills its empty fields from the kept event.
 * The OWNER's edits to the group live on the kept row and win in a stand-in
 * too (_keptOwnsSql): every field of a manual kept row, and on a calendar /
 * email kept row the fields in its owner_fields ('time' covers TIME_COLS).
 */
function _shownSql(db) {
  const cols = _eventCols(db);
  // Member m may stand in for kept event k.
  const may = (m, k) => `${m}.deleted_at IS NULL AND ${m}.status = 'confirmed' AND NOT ${_untickedSql(db, m)}
      AND (${_untickedSql(db, k)} OR (${_effLayerSql(db, k)} <> 'main' AND ${_effLayerSql(db, m)} = 'main'))`;
  const FROM_K = new Set(['status', 'deleted_at']);
  const FILL = new Set(['venue', 'city', 'notes', 'release_id', 'account_id']);
  const standIn = cols.map((c) => {
    if (FROM_K.has(c)) return `k.${c} AS ${c}`;
    const own = OWNER_COL_TOKEN[c];
    const base = FILL.has(c) ? `COALESCE(m.${c}, k.${c})` : `m.${c}`;
    if (own) return `CASE WHEN ${_keptOwnsSql('k', own)} THEN k.${c} ELSE ${base} END AS ${c}`;
    return `${base} AS ${c}`;
  }).join(', ');
  return _withDetails(db, `(SELECT k.*, ${_effLayerSql(db, 'k')} AS eff_layer, k.id AS group_id, 0 AS k_artist FROM events k
            WHERE k.merged_into IS NULL AND NOT ${_untickedSql(db, 'k')}
              AND NOT EXISTS (SELECT 1 FROM events m WHERE m.merged_into = k.id AND ${may('m', 'k')})
           UNION ALL
           SELECT ${standIn}, ${_effLayerSql(db, 'm')} AS eff_layer, k.id AS group_id,
                  CASE WHEN ${_keptOwnsSql('k', 'account_id')} THEN 1 ELSE 0 END AS k_artist
             FROM events m JOIN events k ON k.id = m.merged_into
            WHERE m.merged_into IS NOT NULL AND k.merged_into IS NULL
              AND m.id = (SELECT x.id FROM events x WHERE x.merged_into = k.id AND ${may('x', 'k')}
                           ORDER BY x.updated_at DESC, x.id DESC LIMIT 1))`, { standIn: true });
}

/**
 * The ONE predicate behind chartMarkers, nextUp and every main-layer list:
 * shown, not deleted, confirmed, main layer, not a Google hold.
 * layerSafetyViolations checks it.
 */
function mainVisibleSql() {
  return "e.deleted_at IS NULL AND e.status = 'confirmed' AND e.eff_layer = 'main' AND e.provider_hold = 0";
}

function _accountClause(accountIds, binds) {
  if (accountIds == null) return '';
  const ids = (Array.isArray(accountIds) ? accountIds : [accountIds]).filter((x) => typeof x === 'string' && x);
  if (!ids.length) return ' AND e.account_id IS NULL';
  binds.push(...ids);
  return ` AND (e.account_id IS NULL OR e.account_id IN (${ids.map(() => '?').join(', ')}))`;
}

function _inClause(col, list, allowed, binds) {
  if (list == null) return '';
  const vals = (Array.isArray(list) ? list : [list]).filter((x) => allowed.includes(x));
  if (!vals.length) return ' AND 0';
  binds.push(...vals);
  return ` AND ${col} IN (${vals.map(() => '?').join(', ')})`;
}

const LAYERS = ['main', 'travel', 'personal'];
const TYPES = ['show', 'press', 'radio_tv_sync', 'campaign', 'release_milestone', 'other'];

function listEvents({ from, to, accountIds = null, layers = null, types = null, holds = true } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!DAY_RE.test(String(from || '')) || !DAY_RE.test(String(to || '')) || from > to) {
    return { available: true, from, to, events: [], error: 'bad-range' };
  }
  if (!_hasTable(db, 'events')) return { available: false, from, to, events: [] };
  const binds = [from, to, from];
  // An event shows on every Central day it covers. No event runs longer than
  // MAX_SPAN_DAYS, so the start bound keeps the scan on the index.
  let sql = `SELECT e.* FROM ${_shownSql(db)}
              WHERE e.deleted_at IS NULL AND e.status = 'confirmed'
                AND e.central_day >= date(?, '-${MAX_SPAN_DAYS} days') AND e.central_day <= ?
                AND COALESCE(e.end_central_day, e.end_day, e.central_day) >= ?`;
  sql += _accountClause(accountIds, binds);
  sql += _inClause('e.eff_layer', layers, LAYERS, binds);
  sql += _inClause('e.type', types, TYPES, binds);
  if (holds === false) sql += ' AND e.provider_hold = 0';
  sql += ' ORDER BY e.central_day, e.all_day DESC, e.starts_at, e.title';
  return { available: true, from, to, events: db.prepare(sql).all(...binds).map(eventView) };
}

function listDeletedEvents({ accountIds = null } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!_hasTable(db, 'events')) return { available: false, events: [] };
  const binds = [];
  const sql = `SELECT e.* FROM ${_fromSql(db)} WHERE e.deleted_at IS NOT NULL AND e.merged_into IS NULL${_accountClause(accountIds, binds)}
               ORDER BY e.deleted_at DESC`;
  return { available: true, events: db.prepare(sql).all(...binds).map(eventView) };
}

function getEvent({ id } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!_hasTable(db, 'events')) return { available: false, event: null };
  const one = db.prepare(`SELECT e.* FROM ${_fromSql(db)} WHERE e.id = ?`);
  let row = one.get(String(id || ''));
  // A merged-away id resolves to the row it was merged into.
  for (let hop = 0; row && row.merged_into && hop < 8; hop += 1) row = one.get(row.merged_into);
  if (!row) return { available: true, event: null };
  // The group as the views show it (a stand-in when the kept row is hidden by
  // a calendar setting); links and listings always live on the kept row.
  const shown = db.prepare(`SELECT e.* FROM ${_shownSql(db)} WHERE e.group_id = ?`).get(row.id);
  const view = eventView(shown || row);
  const links = db.prepare('SELECT target_type, target_id, role, created_at FROM event_links WHERE event_id = ? ORDER BY id')
    .all(row.id).map((l) => ({ targetType: l.target_type, targetId: l.target_id, role: l.role, createdAt: l.created_at }));
  const listed = new Map(db.prepare('SELECT site, done_at FROM event_listings WHERE event_id = ?').all(row.id).map((l) => [l.site, l.done_at]));
  const listings = ['songkick', 'bandsintown', 'allevents'].map((site) => ({ site, doneAt: listed.get(site) || null }));
  const contactIds = links.filter((l) => l.targetType === 'contact').map((l) => l.targetId);
  const contacts = contactIds.length
    ? db.prepare(`SELECT id, name, email, org, phone FROM event_contacts
                   WHERE deleted_at IS NULL AND id IN (${contactIds.map(() => '?').join(', ')})`).all(...contactIds)
    : [];
  const members = _members(db, row.id);
  const providers = _providers(db, row.id, view);
  const provider = providers.find((p) => p.eventId === row.id) || providers[0] || null;
  const mergedNotes = db.prepare('SELECT id, source, title, notes FROM events WHERE merged_into = ? AND notes IS NOT NULL ORDER BY id').all(row.id)
    .filter((m) => m.notes !== view.notes)
    .map((m) => ({ eventId: m.id, source: m.source, title: m.title, notes: m.notes }));
  return { available: true, event: { ...view, links, listings, contacts, provider, providers, members, mergedNotes } };
}

function _json(s) {
  try {
    const v = JSON.parse(s || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch (_) { return null; }
}

/**
 * The rows merged into a kept event, in merge order, and which one the
 * owner can split back out now. Mirrors events.js unmergeEvents' rule: a row
 * that arrived through a hop needs that hop undone first; otherwise only the
 * latest direct merge can be undone.
 */
function _members(db, keptId) {
  const rows = db.prepare('SELECT id, source, title, merge_log FROM events WHERE merged_into = ? ORDER BY id').all(keptId)
    .map((r) => ({ r, l: _json(r.merge_log) || {} }));
  const direct = rows.filter((x) => !(x.l.via && x.l.via.length) && x.l.keepId === keptId);
  const latest = direct.reduce((m, x) => ((Number(x.l.seq) || 0) > (Number(m && m.l.seq) || 0) ? x : m), null);
  return rows.map(({ r, l }) => {
    const via = Array.isArray(l.via) && l.via.length ? l.via[l.via.length - 1] : null;
    const ok = l.keepId === keptId && !via;
    const undoFirst = via || (ok && latest && latest.r.id !== r.id ? latest.r.id : null);
    return {
      id: r.id, source: r.source, title: r.title, mergedAt: l.at || null, seq: Number(l.seq) || null,
      undoable: ok && !undoFirst, undoFirst,
    };
  }).sort((a, b) => (a.seq || 0) - (b.seq || 0) || (a.id < b.id ? -1 : 1));
}

const ARTIST_GUESS = new Set(['title_rule', 'title_name']);

/**
 * Every Google row in the group, as Google has it (the sheet's locked block).
 * title / notes are Google's text CLEANED the way a read cleans it (calendar-
 * sync providerText: whitespace folded, 300 / 4000 cap), so an event he never
 * touched shows the same title here and in the view. renamed / notesEdited
 * say the shown value differs from Google's, so the renderer never compares
 * strings itself; rawTitle / rawNotes are Google's text untouched.
 */
function _providers(db, keptId, view = {}) {
  if (!_hasCal(db)) return [];
  const { providerText } = require('../write-models/calendar-sync');
  const det = _hasTable(db, 'event_details');
  const rows = db.prepare(`SELECT ev.id AS event_id, ev.owner_fields, r.payload_json, r.fetched_at, r.status AS raw_status,
                                  s.calendar_id, s.display_name, s.kind, s.enabled${det ? ', d.artist_reason' : ', NULL AS artist_reason'}
                             FROM events ev JOIN calendar_raw_events r ON r.event_id = ev.id
                             JOIN calendar_sources s ON s.id = r.source_id
                             ${det ? 'LEFT JOIN event_details d ON d.event_id = ev.id' : ''}
                            WHERE ev.source = 'google' AND (ev.id = ? OR ev.merged_into = ?)
                            ORDER BY ev.id = ? DESC, r.fetched_at DESC`).all(keptId, keptId, keptId);
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (seen.has(r.event_id)) continue;
    seen.add(r.event_id);
    const p = _json(r.payload_json) || {};
    const owned = _json(r.owner_fields);
    const ownerFields = Array.isArray(owned) ? owned.filter((x) => typeof x === 'string') : [];
    // An artist he set by hand is his, never a guess (whatever reason is stored).
    const hisArtist = ownerFields.includes('account_id');
    const c = providerText(p) || {};
    const title = typeof p.summary === 'string' ? c.title : null;
    const notes = c.notes || null;
    out.push({
      eventId: r.event_id,
      title,
      notes,
      rawTitle: typeof p.summary === 'string' ? p.summary : null,
      rawNotes: typeof p.description === 'string' ? p.description : null,
      renamed: title != null && view.title != null && view.title !== title,
      notesEdited: (view.notes || null) !== notes,
      calendarId: r.calendar_id,
      calendarName: r.display_name || null,
      kind: r.kind,
      calendarTicked: r.enabled === 1,
      htmlLink: typeof p.htmlLink === 'string' ? p.htmlLink : null,
      readAt: r.fetched_at,
      tentative: r.raw_status === 'tentative',
      ownerFields,
      artistReason: hisArtist ? 'owner' : (r.artist_reason || null),
      guessed: !hisArtist && ARTIST_GUESS.has(r.artist_reason),
    });
  }
  return out;
}

/** Today's "Next up": the next main-layer event that has not ended yet. */
function nextUp({ accountId = null, now = new Date() } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!_hasTable(db, 'events')) return { available: false, event: null };
  let nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (Number.isNaN(nowMs)) nowMs = Date.now(); // a bad clock value is "now", never a throw
  const nowIso = new Date(nowMs).toISOString();
  const today = _wall(nowIso, CENTRAL_TZ).day;
  const binds = [today, today, nowIso];
  // All-day: still "up" through its last Central day. Timed: until it ends
  // (or, with no end, until it starts). No event runs longer than
  // MAX_SPAN_DAYS, so the start bound skips the past (and the per-group hold
  // check of every past row); the time test runs before mainVisibleSql.
  let sql = `SELECT e.* FROM ${_shownSql(db)}
              WHERE e.central_day >= date(?, '-${MAX_SPAN_DAYS + 1} days')
                AND ((e.all_day = 1 AND COALESCE(e.end_day, e.start_day) >= ?)
                  OR (e.all_day = 0 AND COALESCE(e.ends_at, e.starts_at) >= ?))
                AND ${mainVisibleSql()}`;
  sql += _accountClause(accountId == null ? null : [accountId], binds);
  sql += ' ORDER BY e.central_day, e.all_day DESC, e.starts_at LIMIT 1';
  const row = db.prepare(sql).get(...binds);
  return { available: true, event: row ? eventView(row) : null };
}

/** "Oct 18 · Knuckleheads show". A label, never a claim about the numbers. */
function markerLabel(v, from = null) {
  const word = SHOW_WORD[v.type] || '';
  const name = v.type === 'show' ? (v.venue || v.title) : v.title;
  const text = word && !new RegExp(`\\b${word}\\b`, 'i').test(name) ? `${name} ${word}` : name;
  if (from && v.centralDay < from) return `${_shortDay(from)} · ${text} (since ${_shortDay(v.centralDay)})`;
  return `${_shortDay(v.centralDay)} · ${text}`;
}

function chartMarkers({ accountId = null, from, to } = {}, ctx = {}) {
  const res = listEvents({ from, to, accountIds: accountId == null ? null : [accountId], layers: ['main'], holds: false }, ctx);
  if (!res) return null;
  if (!res.available) return { available: false, markers: [] };
  return {
    available: true,
    markers: res.events.map((v) => ({
      day: v.centralDay < from ? from : v.centralDay, label: markerLabel(v, from), eventId: v.id, type: v.type,
    })),
  };
}

/**
 * The layer invariant: travel / personal (by the stored layer OR the
 * calendar's current kind) and unticked-calendar rows never reach
 * chartMarkers, nextUp or a main-layer list. -> [{ where, eventId }] (empty =
 * safe). Read-only. The default is ONE query over the same shown table and
 * mainVisibleSql() those views read, cheap enough for Diagnostics. { deep:
 * true } replays the views themselves over the whole span (tests only: it
 * runs one nextUp per distinct start, seconds on thousands of rows).
 */
function layerSafetyViolations(ctx = {}) {
  const db = _db(ctx);
  if (!db || !_hasTable(db, 'events')) return [];
  const calBad = _hasCal(db)
    ? ` OR EXISTS (SELECT 1 FROM calendar_raw_events r JOIN calendar_sources s ON s.id = r.source_id
                    WHERE r.event_id = e.id AND (s.kind IN ('travel', 'personal') OR s.enabled = 0))`
    : '';
  const out = db.prepare(`SELECT e.id FROM ${_shownSql(db)} WHERE (e.layer <> 'main'${calBad}) AND ${mainVisibleSql()}`)
    .all().map((r) => ({ where: 'mainVisible', eventId: r.id }));
  if (!ctx.deep) return out;
  const unsafe = new Set(db.prepare(`SELECT e.id FROM ${_fromSql(db)} WHERE e.eff_layer <> 'main' OR e.layer <> 'main'`)
    .all().map((r) => r.id));
  if (!unsafe.size) return out;
  const span = db.prepare('SELECT min(central_day) AS lo, max(COALESCE(end_central_day, central_day)) AS hi FROM events').get();
  const accounts = [null, ...db.prepare('SELECT DISTINCT account_id FROM events WHERE account_id IS NOT NULL').all().map((r) => r.account_id)];
  for (const acc of accounts) {
    for (const m of chartMarkers({ accountId: acc, from: span.lo, to: span.hi }, { db }).markers) {
      if (unsafe.has(m.eventId)) out.push({ where: 'chartMarkers', eventId: m.eventId });
    }
    for (const v of listEvents({ from: span.lo, to: span.hi, accountIds: acc == null ? null : [acc], layers: ['main'], holds: false }, { db }).events) {
      if (unsafe.has(v.id)) out.push({ where: 'listEvents', eventId: v.id });
    }
    // Next up from just before every event's start.
    for (const r of db.prepare('SELECT DISTINCT starts_at FROM events').all()) {
      const n = nextUp({ accountId: acc, now: new Date(Date.parse(r.starts_at) - 60e3) }, { db }).event;
      if (n && unsafe.has(n.id)) out.push({ where: 'nextUp', eventId: n.id });
    }
  }
  return out;
}

const _pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function pendingDuplicates({ from, to, accountIds = null, dismissed = [] } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  const list = listEvents({ from, to, accountIds, layers: ['main'] }, { db });
  if (!list || !list.available || list.error) return { available: !!(list && list.available), pairs: [], error: list && list.error };
  // Lazy: the read model only borrows the write model's read-only duplicate check.
  const { dedupeCandidates } = require('../write-models/events');
  const shown = new Map(list.events.map((v) => [v.groupId, v]));
  const skip = new Set((Array.isArray(dismissed) ? dismissed : [])
    .filter((p) => Array.isArray(p) && p.length === 2).map(([a, b]) => _pairKey(String(a), String(b))));
  if (_hasTable(db, 'event_dupe_dismissals')) {
    for (const r of db.prepare('SELECT a_id, b_id FROM event_dupe_dismissals').all()) skip.add(_pairKey(r.a_id, r.b_id));
  }
  const seen = new Set();
  const pairs = [];
  for (const v of list.events) {
    for (const c of dedupeCandidates({ id: v.groupId }, { db })) {
      const other = shown.get(c.id);
      if (!other || other.groupId === v.groupId) continue;
      const k = _pairKey(v.groupId, other.groupId);
      if (seen.has(k) || skip.has(k)) continue;
      seen.add(k);
      pairs.push({ day: c.centralDay, reason: c.reason, a: v, b: other });
    }
  }
  return { available: true, pairs };
}

// Accent- and case-insensitive folding (SQLite only folds plain A-Z).
function _foldText(v) {
  return String(v == null ? '' : v).normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}
const CONTACT_QUERY_MAX = 200; // same ceiling as the events:contacts validator

/**
 * Contact search for the event sheet's contact field. Matches name, email or
 * org ignoring case and accents ("emile" finds "Emile"), skips removed
 * contacts. Ranking: name starts with the query, then a word in the name
 * starts with it, then any other match; ties go to the most recently updated,
 * then name. A blank query lists the newest few so the field has something to
 * offer before typing. Matching is plain substring (no wildcards).
 * -> { available, contacts: [{ id, name, email, org }] }
 */
function listContacts({ q = '', limit = 8 } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return null;
  if (!_hasTable(db, 'event_contacts')) return { available: false, contacts: [] };
  const lim = Number(limit);
  const n = Number.isFinite(lim) ? Math.max(1, Math.min(50, Math.floor(lim))) : 8;
  const term = _foldText(String(q == null ? '' : q).trim().slice(0, CONTACT_QUERY_MAX));
  const rows = db.prepare('SELECT id, name, email, org, updated_at FROM event_contacts WHERE deleted_at IS NULL').all();
  const byNewest = (a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
  const byName = (a, b) => _foldText(a.name).localeCompare(_foldText(b.name));
  let picked;
  if (!term) {
    picked = rows.sort((a, b) => byNewest(a, b) || byName(a, b));
  } else {
    const scored = [];
    for (const r of rows) {
      const name = _foldText(r.name);
      let rank = 3;
      if (name.startsWith(term)) rank = 0;
      else if (name.includes(` ${term}`)) rank = 1;
      else if (name.includes(term) || _foldText(r.email).includes(term) || _foldText(r.org).includes(term)) rank = 2;
      if (rank < 3) scored.push({ r, rank });
    }
    scored.sort((x, y) => x.rank - y.rank || byNewest(x.r, y.r) || byName(x.r, y.r));
    picked = scored.map((x) => x.r);
  }
  return { available: true, contacts: picked.slice(0, n).map((r) => ({ id: r.id, name: r.name, email: r.email || null, org: r.org || null })) };
}

module.exports = {
  listEvents, listDeletedEvents, getEvent, nextUp, chartMarkers, eventView, markerLabel, dayLabel, layerSafetyViolations,
  mainVisibleSql, pendingDuplicates, listContacts,
  MAX_SPAN_DAYS,
};
