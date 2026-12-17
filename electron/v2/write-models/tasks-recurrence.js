'use strict';

// Task roles, recurrence and templates (migration 069, PLAN-1.7 §4.6). 1.7
// data foundation 2026-10-01. A task is still a journal_notes row (kind
// 'task', 058); journal_task_meta holds the new facts 1:1 by note id.
//
// RRULE-lite (validateRecurrence):
//   { freq: 'weekly',  byDay: 0..6 }          0 = Sunday
//   { freq: 'monthly', byMonthDay: 1..31 }    clamped to the month's last day
//   { freq: 'event_offset', offsetDays: -365..365 }  relative to the event's day
// Each occurrence is its own task (due = that day); UNIQUE(series_id,
// occurrence_day) makes generating twice a no-op. Suggested tasks are never
// added without a click: applyTemplatesToEvent takes the template ids picked.
//
// The series task is occurrence #1 of its own series: setTaskMeta gives a task with a
// weekly/monthly/offset rule series_id = its id and occurrence_day = its due day.
// occurrence_day doubles as the PINNED day (what this code last wrote): an event move
// shifts an offset task only while its due day is still the pinned one; a day the
// owner edited by hand is kept and the task detaches from the event's schedule.
//
// API (args, ctx?) with ctx = { db?, now? }
//   validateRecurrence(rule)                        -> normalized rule
//   occurrenceDays(rule, { fromDay, throughDay, eventDay }) -> ['YYYY-MM-DD', ...] (pure)
//   nextOccurrences(rule, from, n, { eventDay, tz }) -> the next n days on/after `from` (pure)
//   reconcileEventTasks({ eventId? }) / onEventChanged(eventId) -> { ok, moved, detached, flagged, unflagged }
//   listEventTasks({ eventId }) / listOpenTasks({ accountId, fromDay, throughDay }) / listFlaggedTasks({ accountId })
//   setTaskMeta({ noteId, assigneeRole, assigneeLabel, recurrence, eventId, sourceTemplateId, offsetDays }) -> { ok, meta }
//   generateOccurrences({ seriesNoteId, fromDay, throughDay }) -> { ok, created: [noteId] }; endSeries({ seriesNoteId })
//   applyTemplatesToEvent({ eventId, templateIds }) / createFromTemplate({ templateId, accountId, startDay, eventId })
//   listTemplates({ scope, eventId?, eventDay?, releaseDay?, today? }) / createTemplate({ name, scope, assigneeRole, recurrence })
//     / deleteTemplate({ id })
//     scope 'milestone' = pre-save tasks for a release milestone (072 task_template_details: stored as
//     'general' + applies_to 'milestone'; 'general' never lists them). coveredBy 'listings' marks a
//     show template the sheet's listing checklist already covers. With eventDay each offset template
//     gets dueDay, and (with today, default the Central today) one already past is left out. A
//     milestone template's dueDay counts from releaseDay when given (applyTemplatesToEvent anchors the
//     same way, on the release the event names). eventId sets both days from the event itself,
//     and alreadyOn = the event that already has that task (pre-save tasks are one per release
//     across its milestones), else null. reconcileEventTasks keeps a pre-save task on its
//     release's CURRENT day (the milestone's own day once unlinked), same detach rule.
// Every eventId taken here may be a merged-away (stand-in) id: it resolves to the kept event
// (events.js resolveEventId), so a group shown through a stand-in reaches the same tasks.

const { localDay, resolveEventId } = require('./events');
const { resolveDb, tx, nowOf, newId, fail, reqText, isRealDay, addDays, DAY_RE } = require('./_local-tx');
const { centralDayKey } = require('../read-models/_date-utils');

const ROLES = Object.freeze(['assistant', 'manager', 'custom']);
const TEMPLATE_SCOPES = Object.freeze(['show', 'assistant', 'general', 'milestone']);
const MAX_OCCURRENCES = 366;
const MAX_WINDOW_DAYS = 400;

function validateRecurrence(rule) {
  if (rule == null) return null;
  if (typeof rule !== 'object' || Array.isArray(rule)) fail('Invalid repeat rule.');
  const int = (v) => Number.isInteger(v);
  switch (rule.freq) {
    case 'weekly':
      if (!int(rule.byDay) || rule.byDay < 0 || rule.byDay > 6) fail('Pick a weekday.');
      return { freq: 'weekly', byDay: rule.byDay };
    case 'monthly':
      if (!int(rule.byMonthDay) || rule.byMonthDay < 1 || rule.byMonthDay > 31) fail('Pick a day of the month.');
      return { freq: 'monthly', byMonthDay: rule.byMonthDay };
    case 'event_offset':
      if (!int(rule.offsetDays) || Math.abs(rule.offsetDays) > 365) fail('Pick how many days before or after.');
      return { freq: 'event_offset', offsetDays: rule.offsetDays };
    default:
      fail('Invalid repeat rule.');
  }
  return null;
}

function _dow(day) { return new Date(`${day}T00:00:00Z`).getUTCDay(); }
function _lastOfMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

/** Pure: the days a rule falls on within [fromDay, throughDay]. */
function occurrenceDays(rule, { fromDay, throughDay, eventDay } = {}) {
  const r = validateRecurrence(rule);
  if (!r) return [];
  if (r.freq === 'event_offset') {
    if (!isRealDay(eventDay)) fail('This repeat rule needs an event.');
    return [addDays(eventDay, r.offsetDays)];
  }
  if (!isRealDay(fromDay) || !isRealDay(throughDay) || throughDay < fromDay) fail('Invalid date range.');
  const out = [];
  if (r.freq === 'weekly') {
    let d = addDays(fromDay, (r.byDay - _dow(fromDay) + 7) % 7);
    while (d <= throughDay && out.length < MAX_OCCURRENCES) { out.push(d); d = addDays(d, 7); }
    return out;
  }
  let y = +fromDay.slice(0, 4);
  let m = +fromDay.slice(5, 7);
  while (out.length < MAX_OCCURRENCES) {
    const day = Math.min(r.byMonthDay, _lastOfMonth(y, m));
    const d = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (d > throughDay) break;
    if (d >= fromDay) out.push(d);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/**
 * Pure: the next `n` occurrence days of a rule on or after `from`.
 * `from` is a 'YYYY-MM-DD' day or an ISO instant (read as a day in `tz`, default
 * America/Chicago, so 23:30 on Mar 8 Central is still Mar 8). Days are calendar
 * days, so a DST change never shifts a weekly task off its weekday.
 * An event_offset rule has exactly one occurrence (needs `eventDay`) and is
 * returned only when it is not before `from`.
 */
function nextOccurrences(rule, from, n, { eventDay, tz = 'America/Chicago' } = {}) {
  const r = validateRecurrence(rule);
  if (!r) return [];
  if (!Number.isInteger(n) || n < 1 || n > MAX_OCCURRENCES) fail('Pick how many to show.');
  const fromDay = _fromDay(from, tz);
  if (r.freq === 'event_offset') {
    return occurrenceDays(r, { eventDay }).filter((d) => d >= fromDay);
  }
  // 31 monthly days a month for n months is a safe bound; occurrenceDays caps itself.
  const span = r.freq === 'weekly' ? 7 * n : 31 * (n + 1);
  return occurrenceDays(r, { fromDay, throughDay: addDays(fromDay, span) }).slice(0, n);
}

function _liveTask(db, noteId) {
  const n = db.prepare("SELECT * FROM journal_notes WHERE id = ? AND kind = 'task' AND deleted_at IS NULL").get(noteId);
  if (!n) fail('Task not found.');
  return n;
}

function _role(role, label) {
  if (role == null) return { role: null, label: null };
  if (!ROLES.includes(role)) fail('Unknown role.');
  if (role === 'custom') return { role, label: reqText(label, 60, 'Role name') };
  return { role, label: null };
}

// The event an id means: a merged-away (stand-in) id is its kept event.
function _event(db, eventId) {
  if (eventId == null) return null;
  const id = resolveEventId(db, eventId) || eventId;
  const e = db.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!e) fail('Event not found.');
  return e;
}

function _fromDay(from, tz) {
  if (typeof from === 'string' && DAY_RE.test(from)) {
    if (!isRealDay(from)) fail('Invalid date.');
    return from;
  }
  try { return localDay(from, tz); } catch (_) { return fail('Invalid date.'); }
}

function _today(ctx) { return localDay(nowOf(ctx), 'America/Chicago'); }

function _accountOk(db, accountId) {
  if (!accountId || !db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) fail('Artist not found.');
  return accountId;
}

/**
 * Link a task to an event, give it a role, a repeat rule, or an offset from its
 * event. A task that gets a weekly/monthly/offset rule becomes its OWN series'
 * first occurrence (series_id = its id, occurrence_day = its due day), so
 * generateOccurrences adds the later days and never a second copy of this one.
 * occurrence_day is also the "pinned day": the day this code last wrote.
 */
function setTaskMeta(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const note = _liveTask(db, input.noteId);
    const prev = db.prepare('SELECT * FROM journal_task_meta WHERE note_id = ?').get(input.noteId) || null;
    const has = (k) => Object.hasOwn(input, k);
    const r = has('assigneeRole') ? _role(input.assigneeRole, input.assigneeLabel)
      : { role: prev ? prev.assignee_role : null, label: prev ? prev.assignee_label : null };
    let rec = has('recurrence') ? validateRecurrence(input.recurrence) : (prev && prev.recurrence_json ? JSON.parse(prev.recurrence_json) : null);
    // A copy belongs to its series: a repeat rule is the main duty's alone. A rule on a copy
    // would start a parallel series (every week doubled) that a later rule change on the
    // main duty orphans. While the main duty is LIVE (repeating or not) a different rule on a
    // copy is refused: the main duty exists and is the place to set it. The rule the series
    // already has (or the copy already carries) is a no-op and leaves the copy rule-less.
    // Only when the main duty is deleted (or gone) is the copy on its own: it is promoted to
    // be the series' new main duty and every live sibling follows it (see below).
    let hasRec = has('recurrence');
    let detach = false;
    const prevRoot = _seriesRoot(prev && prev.series_id);
    if (hasRec && rec && prevRoot && prevRoot !== input.noteId) {
      const rootLive = db.prepare("SELECT 1 FROM journal_notes WHERE id = ? AND kind = 'task' AND deleted_at IS NULL").get(prevRoot);
      if (rootLive) {
        const mainRule = _ruleOf(db, prevRoot);
        const json = JSON.stringify(rec);
        if ((!mainRule || json !== JSON.stringify(mainRule)) && json !== prev.recurrence_json) {
          const rm = db.prepare('SELECT until_day FROM journal_task_meta WHERE note_id = ?').get(prevRoot);
          fail(mainRule && rm && rm.until_day && rm.until_day < _today(ctx)
            ? 'This series has ended. Restart it from the main duty.'
            : 'This task is a copy in a repeating series. Set the repeat on the main duty.', 'E_TASK_REPEATS');
        }
        hasRec = false;
        rec = prev.recurrence_json ? JSON.parse(prev.recurrence_json) : null;
      } else detach = true;
    }
    const eventId = has('eventId') ? ((_event(db, input.eventId) || {}).id || null) : (prev ? prev.event_id : null);
    const ev = eventId ? db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) : null;
    if (rec && rec.freq === 'event_offset' && !eventId) fail('This repeat rule needs an event.');
    let offset = prev ? prev.offset_days : null;
    if (has('offsetDays')) {
      if (input.offsetDays != null && (!Number.isInteger(input.offsetDays) || Math.abs(input.offsetDays) > 365)) fail('Pick how many days before or after.');
      offset = input.offsetDays;
      if (offset != null && !eventId) fail('An offset needs an event.');
    }
    if (hasRec && rec && rec.freq === 'event_offset') offset = rec.offsetDays;
    if (!eventId) offset = null;
    let tpl = prev ? prev.source_template_id : null;
    if (has('sourceTemplateId')) {
      tpl = input.sourceTemplateId;
      if (tpl != null && !db.prepare('SELECT 1 FROM task_templates WHERE id = ?').get(tpl)) fail('Template not found.');
    }
    let until = prev ? prev.until_day : null;
    if (has('untilDay')) {
      if (input.untilDay != null && !isRealDay(input.untilDay)) fail('Invalid date.');
      until = input.untilDay;
    }
    let seriesId = prev ? prev.series_id : null;
    let occ = prev ? prev.occurrence_day : null;
    let promoteRepin = false;
    let promotedNewRule = false;
    let copyStays = false;
    if (rec && !seriesId) seriesId = input.noteId;
    if (detach) {
      const oldRule = _ruleOf(db, prevRoot);
      // Promote the copy: the dead main duty's live siblings (and its own held day) move under
      // the copy's key, keeping their days, so the new series sees them and never doubles them.
      db.prepare(`UPDATE journal_task_meta SET series_id = ? || substr(series_id, ?), updated_at = ?
                   WHERE ${_inSeries('series_id')} AND note_id <> ?`)
        .run(input.noteId, prevRoot.length + 1, now, ..._inSeriesArgs(prevRoot), input.noteId);
      seriesId = input.noteId; occ = isRealDay(note.due) ? note.due : null;
      // A promotion with a DIFFERENT rule than the dead main duty's retires the old rule's open,
      // untouched copies like a rule change on a live main duty does (see the retire step below),
      // or every week would carry the old weekday and the new one.
      if (hasRec && rec && oldRule && JSON.stringify(oldRule) !== JSON.stringify(rec)) {
        promotedNewRule = true;
        // The promoted copy is itself an untouched open copy of the old rule: it restarts the
        // series from today at the new rule's first day, so the weeks before it are rebuilt.
        // A copy that is done or hand-edited keeps its own day under a weekly/monthly rule, and
        // the series starts there. An event-offset rule has no weeks to fill: every old-rule
        // copy from today on goes, whatever state the promoted copy is in.
        copyStays = rec.freq !== 'event_offset'
          && (note.done_at != null || !(prev && prev.occurrence_day && prev.occurrence_day === note.due));
        promoteRepin = note.done_at == null && rec.freq !== 'event_offset' && !!(prev && prev.occurrence_day && prev.occurrence_day === note.due);
      }
    }
    // A weekly or monthly duty (its series task or any copy of it) is not tied to one
    // show's day: an offset would pull one week out of its series, where the series
    // could add that week again or a show move could land it on another week's day.
    // Asking for one is refused; an offset left over from an old event-offset rule goes.
    const root = _seriesRoot(seriesId);
    const rootRule = root === input.noteId ? rec : (root ? _ruleOf(db, root) : null);
    if (rootRule && rootRule.freq !== 'event_offset') {
      if (has('offsetDays') && input.offsetDays != null) fail('A repeating duty is not tied to one show.', 'E_TASK_REPEATS');
      offset = null;
    }
    // The day this call fixes the task to, if any.
    let pin = null;
    if (offset != null && ev && (has('offsetDays') || (hasRec && rec && rec.freq === 'event_offset'))) pin = addDays(ev.start_day, offset);
    else if (rec && !note.due && !(prev && prev.occurrence_day)) pin = nextOccurrences(rec, _today(ctx), 1, { eventDay: ev ? ev.start_day : undefined })[0] || null;
    // A changed weekly/monthly rule re-pins the series task to the new rule's first day
    // on or after today (or after its own day when that is later): an overdue series
    // never moves to a new day that is already overdue. The series task itself JUMPS
    // FORWARD: its overdue day is not kept as a separate backlog item (its overdue
    // copies are; see the retire step below). A rule change restarts the duty.
    else if (note.done_at == null && rec && rec.freq !== 'event_offset' && hasRec && prev && prev.recurrence_json
      && prev.recurrence_json !== JSON.stringify(rec) && seriesId === input.noteId
      && (!prev.occurrence_day || note.due === prev.occurrence_day)) {
      const today = _today(ctx);
      pin = nextOccurrences(rec, isRealDay(note.due) && note.due > today ? note.due : today, 1)[0] || null;
    } else if (promoteRepin) {
      const today = _today(ctx);
      pin = nextOccurrences(rec, today, 1)[0] || null;
    }
    // A changed rule (to another weekly/monthly rule, to an event offset, or to no repeat)
    // retires the machine-made copies of the OLD rule that are still open and untouched
    // (due = the day generated) from today on; otherwise the old weekday would stay open
    // next to the new rule. Copies already overdue are the owner's backlog and stay, as do
    // done or hand-edited copies. Days held by DELETED copies of the old rule are freed
    // too: those skips belonged to the old rule. Runs before the upsert so the re-pinned
    // day is free.
    const ruleChanged = hasRec && prev && prev.recurrence_json
      && prev.recurrence_json !== JSON.stringify(rec) && seriesId === input.noteId;
    if (ruleChanged || promotedNewRule) {
      const today = _today(ctx);
      // A promoted copy that cannot move (done or hand-edited) starts the series on its own day:
      // old-rule copies before that day stay, or those weeks would have no task.
      const cutoff = promotedNewRule && copyStays && isRealDay(note.due) && note.due > today ? note.due : today;
      const retire = db.prepare(`SELECT n.id FROM journal_notes n JOIN journal_task_meta m ON m.note_id = n.id
                   WHERE n.kind = 'task' AND n.deleted_at IS NULL AND n.done_at IS NULL AND n.id <> ? AND n.due >= ?
                     AND ${_inSeries('m.series_id')} AND m.occurrence_day = n.due`)
        .all(input.noteId, cutoff, ..._inSeriesArgs(input.noteId)).map((x) => x.id);
      for (const rid of retire) {
        db.prepare('UPDATE journal_notes SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, rid);
        // (series_id, occurrence_day) is unique: free the day so a later rule can use it again.
        db.prepare('UPDATE journal_task_meta SET occurrence_day = NULL, updated_at = ? WHERE note_id = ?').run(now, rid);
      }
      _freeDeadSlots(db, input.noteId, now, { fromDay: cutoff, selfId: input.noteId });
      // A new first day still held by a copy the owner kept (ticked or edited) is that
      // copy's: the series task starts at the rule's next free day instead.
      // Root-aware: a copy kept under its own key (`${series}:${copy}`) still owns its day.
      for (let i = 0; pin && rec && rec.freq !== 'event_offset' && i < MAX_OCCURRENCES && _dayTaken(db, input.noteId, pin, input.noteId); i += 1) {
        pin = nextOccurrences(rec, addDays(pin, 1), 1)[0] || null;
      }
    }
    if (pin) occ = pin;
    else if (rec && seriesId === input.noteId && !occ && isRealDay(note.due)) occ = note.due;
    // A dead holder frees the day; a live one keeps it and this task takes its own key.
    if (seriesId && occ) seriesId = _claimSlot(db, input.noteId, seriesId, occ, now);
    db.prepare(`INSERT INTO journal_task_meta (note_id, assignee_role, assignee_label, recurrence_json, event_id, event_title, source_template_id,
                  offset_days, series_id, occurrence_day, until_day, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(note_id) DO UPDATE SET assignee_role = excluded.assignee_role, assignee_label = excluded.assignee_label,
                  recurrence_json = excluded.recurrence_json, event_id = excluded.event_id, event_title = excluded.event_title,
                  source_template_id = excluded.source_template_id, offset_days = excluded.offset_days,
                  series_id = excluded.series_id, occurrence_day = excluded.occurrence_day, until_day = excluded.until_day,
                  updated_at = excluded.updated_at`)
      .run(input.noteId, r.role, r.label, rec ? JSON.stringify(rec) : null, eventId, ev ? ev.title : (prev ? prev.event_title : null),
        tpl, offset, seriesId, occ, until, now, now);
    if (pin) db.prepare('UPDATE journal_notes SET due = ?, updated_at = ? WHERE id = ? AND done_at IS NULL').run(pin, now, input.noteId);
    // Moved to another show: bring it to that show's day now, through the same
    // slot-safe path every event edit uses (never a raw UNIQUE error).
    if (has('eventId') && eventId && eventId !== (prev ? prev.event_id : null)) reconcileEventTasks({ eventId }, { ...ctx, db, now });
    return { ok: true, meta: db.prepare('SELECT * FROM journal_task_meta WHERE note_id = ?').get(input.noteId) };
  });
}

// (series_id, occurrence_day) is UNIQUE, and a deleted task keeps its meta row (soft
// delete; an account purge or a hard delete can leave one with no note at all).
// _slotHolder: the OTHER task holding a series day, live or not.
function _slotHolder(db, seriesId, day, selfId) {
  if (!seriesId || !day) return null;
  return db.prepare(`SELECT m.note_id, (n.id IS NOT NULL) AS live FROM journal_task_meta m
                       LEFT JOIN journal_notes n ON n.id = m.note_id AND n.deleted_at IS NULL
                      WHERE m.series_id = ? AND m.occurrence_day = ? AND m.note_id IS NOT ?`).get(seriesId, day, selfId ?? null) || null;
}

// A day held only by a deleted (or vanished) task is given up: that row keeps
// everything else, only its claim on the day goes, so an explicit re-add can use it.
// One `day` frees that exact (series, day) slot; `fromDay` frees the whole series
// (root-aware, see _inSeries) from that day on, for a rule change.
function _freeDeadSlots(db, seriesId, now, { day = null, fromDay = null, selfId = null } = {}) {
  const [keyWhere, keyArgs] = day ? ['series_id = ? AND occurrence_day = ?', [seriesId, day]]
    : [`${_inSeries('series_id')} AND occurrence_day >= ?`, [..._inSeriesArgs(seriesId), fromDay]];
  return db.prepare(`UPDATE journal_task_meta SET occurrence_day = NULL, updated_at = ?
                      WHERE ${keyWhere} AND note_id IS NOT ?
                        AND note_id NOT IN (SELECT id FROM journal_notes WHERE deleted_at IS NULL)`)
    .run(now, ...keyArgs, selfId).changes;
}

// A weekly/monthly series is its own key plus the keys _claimSlot gave the copies it
// kept (`${root}:${copyId}`). The slot (UNIQUE) is per key, but "is this week of the
// series taken" is per root: generateOccurrences and a re-pin must see a kept copy
// under its own key, or they add a second task on its day (or bring a ticked week back).
function _seriesRoot(seriesId) {
  if (!seriesId || String(seriesId).startsWith('tpl:')) return null;
  return String(seriesId).split(':')[0];
}
function _inSeries(col) { return `(${col} = ? OR substr(${col}, 1, ?) = ?)`; }
function _inSeriesArgs(root) { return [root, root.length + 1, `${root}:`]; }

/** The rule of a series root (its meta row, live or not), or null. */
function _ruleOf(db, root) {
  const m = db.prepare('SELECT recurrence_json FROM journal_task_meta WHERE note_id = ?').get(root);
  if (!m || !m.recurrence_json) return null;
  try { return JSON.parse(m.recurrence_json); } catch (_) { return null; }
}

/** True when any task of the series root other than selfId (live, done or deleted) holds `day`. */
function _dayTaken(db, root, day, selfId = null) {
  return !!db.prepare(`SELECT 1 FROM journal_task_meta WHERE ${_inSeries('series_id')} AND occurrence_day = ? AND note_id IS NOT ?`)
    .get(..._inSeriesArgs(root), day, selfId);
}

// Make (series, day) free for noteId before it writes that occurrence_day; returns the
// series id it must write. A dead holder gives the day up. A LIVE holder keeps it and
// the mover takes its own key `${series}:${noteId}` (a 'tpl:%' key stays 'tpl:%', so
// the duplicate rule still sees it). The series' own task never leaves its series:
// the live holder (a copy the owner kept) is re-keyed the same way instead.
function _claimSlot(db, noteId, seriesId, day, now) {
  if (!seriesId || !day) return seriesId;
  _freeDeadSlots(db, seriesId, now, { day, selfId: noteId });
  const holder = _slotHolder(db, seriesId, day, noteId);
  if (!holder) return seriesId;
  if (seriesId === noteId) {
    db.prepare('UPDATE journal_task_meta SET series_id = ?, updated_at = ? WHERE note_id = ?')
      .run(`${seriesId}:${holder.note_id}`, now, holder.note_id);
    return seriesId;
  }
  return `${seriesId}:${noteId}`;
}

const _isUnique = (err) => !!err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
  || /UNIQUE constraint failed/.test(String(err.message)));

function _insertTask(db, { accountId, body, due, now, meta }) {
  const id = meta.id || newId();
  try {
    db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, payload_json, kind, due)
                VALUES (?, ?, 'artist', NULL, ?, 0, ?, ?, '{}', 'task', ?)`).run(id, accountId, body, now, now, due);
    db.prepare(`INSERT INTO journal_task_meta (note_id, assignee_role, assignee_label, recurrence_json, event_id, event_title, source_template_id,
                  offset_days, series_id, occurrence_day, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, meta.role, meta.label, meta.recurrence ? JSON.stringify(meta.recurrence) : null, meta.eventId ?? null, meta.eventTitle ?? null,
        meta.templateId ?? null, meta.offsetDays ?? null, meta.seriesId ?? null, meta.occurrenceDay ?? null, now, now);
  } catch (err) {
    // Never a raw SQLite error in front of the owner; the caller's transaction rolls back.
    if (_isUnique(err)) fail('That task is already on the list for that day.', 'E_TASK_EXISTS');
    throw err;
  }
  return id;
}

/**
 * Materialize a repeating task's later occurrences (each its own task), idempotent.
 * The series task itself is occurrence #1 (setTaskMeta pinned it), so its own day is
 * skipped. Completing the series task is completing one occurrence: the series goes
 * on until endSeries. The window is capped at about a year per call.
 */
function generateOccurrences({ seriesNoteId, fromDay, throughDay } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const note = _liveTask(db, seriesNoteId);
    const meta = db.prepare('SELECT * FROM journal_task_meta WHERE note_id = ?').get(seriesNoteId);
    if (!meta || !meta.recurrence_json) fail('This task does not repeat.');
    // A copy never generates: only the series' own task does (a rule left on a copy would build a parallel series).
    const genRoot = _seriesRoot(meta.series_id);
    if (genRoot && genRoot !== seriesNoteId) fail('This task is a copy in a repeating series. Change the repeat on the main duty.', 'E_TASK_REPEATS');
    const rule = JSON.parse(meta.recurrence_json);
    let eventDay = null;
    let eventTitle = meta.event_title;
    if (rule.freq === 'event_offset') {
      const e = _event(db, meta.event_id);
      if (!e || e.status === 'cancelled' || e.merged_into) return { ok: true, created: [] };
      eventDay = e.start_day;
      eventTitle = e.title;
    } else if (isRealDay(fromDay) && isRealDay(throughDay) && throughDay > addDays(fromDay, MAX_WINDOW_DAYS)) {
      fail('Pick a shorter window (about a year at most).');
    }
    if (meta.until_day && rule.freq === 'event_offset') return { ok: true, created: [] }; // an ended series adds nothing
    let from = fromDay;
    let through = throughDay;
    if (rule.freq !== 'event_offset') {
      // Never before the series' own first day, never after its end.
      if (meta.occurrence_day && isRealDay(from) && meta.occurrence_day > from) from = meta.occurrence_day;
      if (meta.until_day && isRealDay(through) && meta.until_day < through) through = meta.until_day;
      if (isRealDay(from) && isRealDay(through) && through < from && isRealDay(fromDay) && isRealDay(throughDay) && fromDay <= throughDay) return { ok: true, created: [] };
    }
    const days = occurrenceDays(rule, { fromDay: from, throughDay: through, eventDay });
    // An offset task moves with its event, so its occurrence_day may no longer be
    // the computed day: one task per (series, event) is the identity, not the day.
    if (rule.freq === 'event_offset' && db.prepare(`SELECT 1 FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
         WHERE m.series_id = ? AND n.deleted_at IS NULL`).get(seriesNoteId)) return { ok: true, created: [] };
    // A day is taken by ANY task holding it, deleted ones included: an occurrence the
    // owner deleted is a skipped week, so generating again never brings it back (and
    // never trips the UNIQUE slot). A rule change frees those days (setTaskMeta).
    // Root-aware: a kept copy re-keyed `${series}:${copy}` still holds its week.
    const created = [];
    for (const day of days) {
      if (_dayTaken(db, seriesNoteId, day)) continue;
      created.push(_insertTask(db, {
        accountId: note.account_id, body: note.body, due: day, now,
        meta: { role: meta.assignee_role, label: meta.assignee_label, eventId: meta.event_id, eventTitle,
          templateId: meta.source_template_id, seriesId: seriesNoteId, occurrenceDay: day,
          offsetDays: rule.freq === 'event_offset' ? rule.offsetDays : null },
      }));
    }
    return { ok: true, created };
  });
}

/**
 * Stop a series: no occurrence after `untilDay` (default today) is generated. The rule is
 * kept, so the UI can say "ended Oct 30" and setTaskMeta({ untilDay: null }) restarts it.
 * Existing tasks are untouched.
 */
function endSeries({ seriesNoteId, untilDay } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (untilDay != null && !isRealDay(untilDay)) fail('Invalid date.');
  return tx(db, () => {
    _liveTask(db, seriesNoteId);
    const day = untilDay || _today(ctx);
    const r = db.prepare('UPDATE journal_task_meta SET until_day = ?, updated_at = ? WHERE note_id = ? AND recurrence_json IS NOT NULL')
      .run(day, now, seriesNoteId);
    return { ok: true, ended: r.changes === 1, untilDay: r.changes === 1 ? day : null };
  });
}

function _template(db, id) {
  const t = db.prepare('SELECT * FROM task_templates WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!t) fail('Template not found.');
  return t;
}

function _isMilestoneTpl(db, templateId) {
  return _hasDetails(db)
    && !!db.prepare("SELECT 1 FROM task_template_details WHERE template_id = ? AND applies_to = 'milestone'").get(templateId);
}

/** The release day a milestone event names (Central day), or null. */
function _releaseDay(db, e) {
  if (!e || !e.release_id) return null;
  const r = db.prepare('SELECT release_date FROM releases WHERE id = ?').get(e.release_id);
  return (r && centralDayKey(r.release_date)) || null;
}

/**
 * The event that already holds a live task from this template, or null: this
 * event, or (pre-save templates) any live milestone naming the same release.
 */
function _alreadyOn(db, templateId, e, milestone) {
  const hit = milestone && e.release_id
    ? db.prepare(`SELECT m.event_id FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
                    JOIN events ev ON ev.id = m.event_id
                   WHERE m.source_template_id = ? AND n.deleted_at IS NULL AND ev.deleted_at IS NULL
                     AND ev.merged_into IS NULL AND (ev.id = ? OR ev.release_id = ?)
                   ORDER BY ev.id = ? DESC LIMIT 1`).get(templateId, e.id, e.release_id, e.id)
    : db.prepare(`SELECT m.event_id FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
                   WHERE m.source_template_id = ? AND m.event_id = ? AND n.deleted_at IS NULL`).get(templateId, e.id);
  return hit ? hit.event_id : null;
}

/**
 * Where a pre-save task belongs now: the release day its milestone names plus
 * the template's offset, or the milestone's own day when no release is named
 * (or it has no date). null for any other task (start_day + offset_days rules).
 */
function _milestoneDue(r) {
  if (!r.ms_rule) return null;
  let rule = null;
  try { rule = JSON.parse(r.ms_rule); } catch (_) { return null; }
  if (!rule || rule.freq !== 'event_offset' || !Number.isInteger(rule.offsetDays)) return null;
  const rel = r.release_date ? centralDayKey(r.release_date) : null;
  return addDays(rel || r.start_day, rule.offsetDays);
}

// The columns _milestoneDue reads, for a query over journal_task_meta m JOIN events e.
function _milestoneJoin(db) {
  if (!_hasDetails(db)) return { cols: ', NULL AS ms_rule, NULL AS release_date', join: '' };
  return {
    cols: ', CASE WHEN d.template_id IS NOT NULL THEN t.recurrence_json END AS ms_rule, rl.release_date',
    join: ` LEFT JOIN task_template_details d ON d.template_id = m.source_template_id AND d.applies_to = 'milestone'
            LEFT JOIN task_templates t ON t.id = d.template_id
            LEFT JOIN releases rl ON rl.id = e.release_id`,
  };
}

const _dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);

/**
 * The owner ticked these suggested tasks for a show: add them, due relative to its day.
 * A pre-save (milestone) template counts from the RELEASE day the event names
 * (a "Pre-save opens" milestone four weeks out still gets its release-day post
 * on release day); with no release it counts from the event's own day. The
 * stored offset is from the event's day (offset + release - event), so the
 * task keeps its day when reconcileEventTasks runs and moves with the event.
 */
function applyTemplatesToEvent({ eventId, templateIds } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (!Array.isArray(templateIds) || !templateIds.length) fail('Pick the tasks to add.');
  return tx(db, () => {
    const e = _event(db, eventId);
    if (e.status === 'cancelled') fail('This show is cancelled. Restore it first.');
    if (e.merged_into) fail('This show was merged into another. Add the task there.');
    if (!e.account_id) fail('Pick the artist for this event first.');
    const created = [];
    for (const tid of templateIds) {
      const t = _template(db, tid);
      const rule = t.recurrence_json ? JSON.parse(t.recurrence_json) : null;
      if (rule && rule.freq !== 'event_offset') fail('That task repeats on its own. Add it from the Journal, not from a show.');
      const anchor = (rule && _isMilestoneTpl(db, t.id) && _releaseDay(db, e)) || e.start_day;
      const due = rule ? addDays(anchor, rule.offsetDays) : e.start_day;
      const offsetDays = rule ? _dayDiff(e.start_day, due) : null;
      if (offsetDays != null && Math.abs(offsetDays) > 365) fail('That task would be due more than a year from this event.');
      // One live task per (template, event): applying twice adds nothing, even after a merge.
      // A pre-save task is the release's, so one per (template, release) across its milestones.
      if (_alreadyOn(db, t.id, e, _isMilestoneTpl(db, t.id))) continue;
      // The owner deleted the earlier copy and ticked it again: that copy gives up the
      // day. A LIVE holder (a copy since moved to another show) keeps it, and this one
      // gets its own series id (still 'tpl:%', so the duplicate rule sees it).
      const id = newId();
      const seriesId = _claimSlot(db, id, `tpl:${t.id}:event:${e.id}`, due, now);
      _insertTask(db, {
        accountId: e.account_id, body: t.name, due, now,
        meta: { id, role: t.assignee_role, label: null, eventId: e.id, eventTitle: e.title, templateId: t.id,
          seriesId, occurrenceDay: due, offsetDays },
      });
      db.prepare(`INSERT OR IGNORE INTO event_links (event_id, target_type, target_id, role, created_at)
                  VALUES (?, 'task', ?, NULL, ?)`).run(e.id, id, now);
      created.push(id);
    }
    return { ok: true, created };
  });
}

/**
 * The owner picked ONE template from the list (an explicit call; nothing is ever
 * added on its own).
 *   - weekly / monthly duty: creates the series task (recurrence copied), due on its
 *     first day on/after startDay (default today); generateOccurrences adds the rest.
 *   - offset template: needs eventId; same as applyTemplatesToEvent for that one.
 *   - template with no rule: one task due startDay (or on the event's day).
 */
function createFromTemplate({ templateId, accountId, startDay, eventId = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const t = _template(db, templateId);
    const rule = t.recurrence_json ? JSON.parse(t.recurrence_json) : null;
    if (rule && rule.freq === 'event_offset') {
      if (!eventId) fail('Pick the show for this task.');
      return applyTemplatesToEvent({ eventId, templateIds: [templateId] }, { ...ctx, db });
    }
    if (eventId && rule) fail('A repeating duty is not tied to one show.');
    const ev = eventId ? _event(db, eventId) : null;
    const acct = _accountOk(db, accountId || (ev && ev.account_id));
    if (startDay != null && !isRealDay(startDay)) fail('Invalid date.');
    const start = startDay || (ev ? ev.start_day : _today(ctx));
    const due = rule ? nextOccurrences(rule, start, 1)[0] : start;
    const id = newId();
    _insertTask(db, {
      accountId: acct, body: t.name, due, now,
      meta: { id, role: t.assignee_role, label: null, recurrence: rule, eventId: ev ? ev.id : null, eventTitle: ev ? ev.title : null,
        templateId: t.id, seriesId: rule ? id : null, occurrenceDay: rule ? due : null },
    });
    return { ok: true, created: [id], id };
  });
}

/**
 * Bring event-linked tasks in line with their events' CURRENT state (omit eventId
 * for all). Idempotent, so any caller may run it after any event edit
 * (onEventChanged is the name for the events write model):
 *   - flags clear when the event is live again
 *   - an open task whose event is deleted, merged away or cancelled is FLAGGED
 *     (event_deleted / event_cancelled), never deleted
 *   - an open task with an offset on a live event moves to start_day + offset,
 *     but ONLY while its due day is still the pinned day (occurrence_day, the day
 *     this code last wrote). If the owner changed the due day by hand the task is
 *     DETACHED (offset cleared) and keeps the owner's day. A copy flagged 'duplicate'
 *     is still that show's task and moves the same way (under its own series key
 *     when its twin holds the day), so it never shows a day unrelated to its show.
 * Done tasks keep their day. No triggers (see 069), pure reads and writes.
 */
function reconcileEventTasks({ eventId = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const args = eventId == null ? [] : [eventId];
    const byEvent = eventId == null ? '' : ' AND m.event_id = ?';
    const open = "n.kind = 'task' AND n.done_at IS NULL AND n.deleted_at IS NULL";
    const gone = "(e.deleted_at IS NOT NULL OR e.merged_into IS NOT NULL OR e.status = 'cancelled')";
    const unflagged = db.prepare(`UPDATE journal_task_meta SET flagged_at = NULL, flag_reason = NULL, updated_at = ?
       WHERE flagged_at IS NOT NULL AND flag_reason IN ('event_deleted', 'event_cancelled') AND event_id IS NOT NULL${eventId == null ? '' : ' AND event_id = ?'}
         AND EXISTS (SELECT 1 FROM events e WHERE e.id = journal_task_meta.event_id AND NOT ${gone})`)
      .run(now, ...args).changes;
    // The newer of two open copies of one template task on one show (a merge of two shows
    // that each had it) is flagged 'duplicate', never deleted; it clears when the twin is gone.
    const twin = `EXISTS (SELECT 1 FROM journal_task_meta m2 JOIN journal_notes n2 ON n2.id = m2.note_id
                            JOIN journal_notes n1 ON n1.id = journal_task_meta.note_id
                           WHERE m2.source_template_id = journal_task_meta.source_template_id AND m2.event_id = journal_task_meta.event_id AND m2.series_id LIKE 'tpl:%'
                             AND m2.note_id <> journal_task_meta.note_id AND n2.kind = 'task' AND n2.deleted_at IS NULL
                             AND (n2.done_at IS NOT NULL OR n2.created_at < n1.created_at OR (n2.created_at = n1.created_at AND n2.id < n1.id)))`;
    const scope = eventId == null ? '' : ' AND event_id = ?';
    const dupCleared = db.prepare(`UPDATE journal_task_meta SET flagged_at = NULL, flag_reason = NULL, updated_at = ?
       WHERE flag_reason = 'duplicate'${scope} AND NOT ${twin}`).run(now, ...args).changes;
    const flagged = db.prepare(`UPDATE journal_task_meta
         SET flagged_at = ?, updated_at = ?,
             flag_reason = (SELECT CASE WHEN e.status = 'cancelled' AND e.deleted_at IS NULL AND e.merged_into IS NULL
                                        THEN 'event_cancelled' ELSE 'event_deleted' END
                              FROM events e WHERE e.id = journal_task_meta.event_id)
       WHERE flagged_at IS NULL AND event_id IS NOT NULL${eventId == null ? '' : ' AND event_id = ?'}
         AND note_id IN (SELECT n.id FROM journal_notes n WHERE ${open})
         AND EXISTS (SELECT 1 FROM events e WHERE e.id = journal_task_meta.event_id AND ${gone})`)
      .run(now, now, ...args).changes;
    const dupFlagged = db.prepare(`UPDATE journal_task_meta SET flagged_at = ?, flag_reason = 'duplicate', updated_at = ?
       WHERE flagged_at IS NULL AND source_template_id IS NOT NULL AND event_id IS NOT NULL AND series_id LIKE 'tpl:%'${scope}
         AND note_id IN (SELECT n.id FROM journal_notes n WHERE ${open}) AND ${twin}`).run(now, now, ...args).changes;
    const ms = _milestoneJoin(db);
    const live = db.prepare(`SELECT m.note_id, m.offset_days, m.occurrence_day, n.due, e.start_day${ms.cols}
                               FROM journal_task_meta m JOIN events e ON e.id = m.event_id
                               JOIN journal_notes n ON n.id = m.note_id${ms.join}
                              WHERE ${open} AND m.offset_days IS NOT NULL AND (m.flagged_at IS NULL OR m.flag_reason = 'duplicate')
                                AND NOT ${gone}${byEvent}`).all(...args);
    const reoffset = db.prepare('UPDATE journal_task_meta SET offset_days = ?, updated_at = ? WHERE note_id = ?');
    const mv = db.prepare('UPDATE journal_notes SET due = ?, updated_at = ? WHERE id = ?');
    const mm = db.prepare('UPDATE journal_task_meta SET occurrence_day = ?, series_id = ?, updated_at = ? WHERE note_id = ?');
    // Read fresh: an earlier row of this loop may have re-keyed this one (_claimSlot).
    const seriesOf = db.prepare('SELECT series_id FROM journal_task_meta WHERE note_id = ?');
    const detach = db.prepare('UPDATE journal_task_meta SET offset_days = NULL, updated_at = ? WHERE note_id = ?');
    let moved = 0;
    let detached = 0;
    for (const r of live) {
      const pinned = r.occurrence_day || r.due;
      // A pre-save task follows its release's day (and the milestone's own day
      // once no release is named); its stored offset is kept in step.
      const msDue = _milestoneDue(r);
      const target = msDue || addDays(r.start_day, r.offset_days);
      if (r.due !== pinned) { detach.run(now, r.note_id); detached += 1; continue; }
      if (msDue && _dayDiff(r.start_day, msDue) !== r.offset_days) reoffset.run(_dayDiff(r.start_day, msDue), now, r.note_id);
      if (r.due !== target || r.occurrence_day !== target) {
        // (series_id, occurrence_day) is UNIQUE: a deleted copy gives the day up, a live
        // one keeps it and this task takes its own series key. This runs inside every
        // event edit and every list's self-heal, so it must never throw.
        const series = _claimSlot(db, r.note_id, (seriesOf.get(r.note_id) || {}).series_id || null, target, now);
        if (r.due !== target) { mv.run(target, now, r.note_id); moved += 1; }
        try { mm.run(target, series, now, r.note_id); } catch (err) {
          if (_isUnique(err)) fail('Another copy of this task is already on that day.', 'E_TASK_EXISTS');
          throw err;
        }
      }
    }
    // Keep the kept-title snapshot fresh while the event lives (a hard delete reads it).
    db.prepare(`UPDATE journal_task_meta SET event_title = (SELECT title FROM events e WHERE e.id = journal_task_meta.event_id)
                 WHERE event_id IS NOT NULL${eventId == null ? '' : ' AND event_id = ?'}
                   AND event_title IS NOT (SELECT title FROM events e WHERE e.id = journal_task_meta.event_id)`).run(...args);
    return { ok: true, moved, detached, flagged: flagged + dupFlagged, unflagged: unflagged + dupCleared };
  });
}

/** The hook for the events write model: call after any edit/delete/cancel/restore/merge. */
function onEventChanged(eventId, ctx = {}) {
  return reconcileEventTasks({ eventId: eventId || null }, ctx);
}

// True when some open task disagrees with its event or a twin, i.e. a reconcile would
// write. The read paths ask this first so a plain list is a pure read (no write lock).
function _staleTasks(db, eventId) {
  const ev = eventId == null ? '' : ' AND m.event_id = ?';
  const args = eventId == null ? [] : [eventId];
  const open = "n.kind = 'task' AND n.done_at IS NULL AND n.deleted_at IS NULL";
  const gone = "(e.deleted_at IS NOT NULL OR e.merged_into IS NOT NULL OR e.status = 'cancelled')";
  const q = (sql) => db.prepare(`SELECT EXISTS (${sql}) AS x`).get(...args).x === 1;
  // Pre-save tasks: their day follows the release, which SQL alone cannot place (Central day).
  if (_hasDetails(db)) {
    const ms = _milestoneJoin(db);
    const rows = db.prepare(`SELECT n.due, m.occurrence_day, m.offset_days, e.start_day${ms.cols}
                               FROM journal_task_meta m JOIN events e ON e.id = m.event_id JOIN journal_notes n ON n.id = m.note_id${ms.join}
                              WHERE ${open} AND m.offset_days IS NOT NULL AND (m.flagged_at IS NULL OR m.flag_reason = 'duplicate') AND NOT ${gone}
                                AND d.template_id IS NOT NULL${ev}`).all(...args);
    if (rows.some((r) => {
      const due = _milestoneDue(r);
      return due && (r.due !== due || r.occurrence_day !== due || _dayDiff(r.start_day, due) !== r.offset_days);
    })) return true;
  }
  return q(`SELECT 1 FROM journal_task_meta m JOIN events e ON e.id = m.event_id JOIN journal_notes n ON n.id = m.note_id
             WHERE ${open} AND m.offset_days IS NOT NULL AND (m.flagged_at IS NULL OR m.flag_reason = 'duplicate') AND NOT ${gone}${ev}
               AND (n.due IS NOT date(e.start_day, printf('%+d days', m.offset_days)) OR m.occurrence_day IS NOT date(e.start_day, printf('%+d days', m.offset_days)))`)
    || q(`SELECT 1 FROM journal_task_meta m JOIN events e ON e.id = m.event_id JOIN journal_notes n ON n.id = m.note_id
             WHERE ${open} AND m.flagged_at IS NULL AND ${gone}${ev}`)
    || q(`SELECT 1 FROM journal_task_meta m JOIN events e ON e.id = m.event_id
             WHERE m.flagged_at IS NOT NULL AND m.flag_reason IN ('event_deleted', 'event_cancelled') AND NOT ${gone}${ev}`)
    || q(`SELECT 1 FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
             WHERE m.source_template_id IS NOT NULL AND m.event_id IS NOT NULL AND m.series_id LIKE 'tpl:%'${ev}
               AND ((${open} AND m.flagged_at IS NULL) OR m.flag_reason = 'duplicate')
               AND (EXISTS (SELECT 1 FROM journal_task_meta m2 JOIN journal_notes n2 ON n2.id = m2.note_id
                             WHERE m2.source_template_id = m.source_template_id AND m2.event_id = m.event_id AND m2.series_id LIKE 'tpl:%' AND m2.note_id <> m.note_id
                               AND n2.kind = 'task' AND n2.deleted_at IS NULL
                               AND (n2.done_at IS NOT NULL OR n2.created_at < n.created_at OR (n2.created_at = n.created_at AND n2.id < n.id)))
                    <> coalesce(m.flag_reason = 'duplicate', 0))`);
}

function _heal(db, eventId, ctx) {
  if (_staleTasks(db, eventId)) reconcileEventTasks({ eventId }, { ...ctx, db });
}

function _taskView(r) {
  return {
    noteId: r.id, accountId: r.account_id, body: r.body, due: r.due, done: r.done_at != null,
    assigneeRole: r.assignee_role || null, assigneeLabel: r.assignee_label || null,
    eventId: r.event_id || null, eventTitle: r.event_title || null, offsetDays: r.offset_days ?? null,
    seriesId: r.series_id || null,
    flagged: r.flagged_at != null && r.done_at == null, flagReason: r.flagged_at != null && r.done_at == null ? r.flag_reason : null,
  };
}
const TASK_COLS = `n.id, n.account_id, n.body, n.due, n.done_at, m.assignee_role, m.assignee_label, m.event_id, m.event_title,
                   m.offset_days, m.series_id, m.flagged_at, m.flag_reason`;

/** Tasks tied to an event, one list (event page); flagged ones say why. Reconciles first. */
function listEventTasks({ eventId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  eventId = resolveEventId(db, eventId) || eventId;
  _heal(db, eventId, ctx); // self-heal only when something is stale: a clean list is a pure read
  return db.prepare(`SELECT ${TASK_COLS}
                       FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
                      WHERE m.event_id = ? AND n.kind = 'task' AND n.deleted_at IS NULL
                      ORDER BY n.due, n.created_at`).all(eventId).map(_taskView);
}

/**
 * The one read path for open tasks (Today, an artist's list, the Journal): reconciles
 * first, then returns every open task for the artist, with or without task meta.
 * Flagged tasks are always included, even when their event is hard-deleted (the
 * kept eventTitle says which show). Window filters (fromDay/throughDay) apply to
 * due days; undated tasks are included when no window is given.
 */
function listOpenTasks({ accountId = null, fromDay = null, throughDay = null, limit = 500 } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  if (fromDay != null && !isRealDay(fromDay)) fail('Invalid date.');
  if (throughDay != null && !isRealDay(throughDay)) fail('Invalid date.');
  _heal(db, null, ctx);
  const where = ["n.kind = 'task'", 'n.deleted_at IS NULL', 'n.done_at IS NULL'];
  const args = [];
  if (accountId) { where.push('n.account_id = ?'); args.push(accountId); }
  const win = [];
  if (fromDay) { win.push('n.due >= ?'); args.push(fromDay); }
  if (throughDay) { win.push('n.due <= ?'); args.push(throughDay); }
  if (win.length) where.push(`(${win.join(' AND ')} OR m.flagged_at IS NOT NULL)`);
  const n = Math.min(Math.max(Number.isInteger(limit) ? limit : 500, 1), 2000);
  return db.prepare(`SELECT ${TASK_COLS}
                       FROM journal_notes n LEFT JOIN journal_task_meta m ON m.note_id = n.id
                      WHERE ${where.join(' AND ')}
                      ORDER BY n.due IS NULL, n.due, n.created_at LIMIT ${n}`).all(...args).map(_taskView);
}

/** Today's "Needs you": open tasks whose event was deleted or cancelled (incl. hard-deleted). */
function listFlaggedTasks({ accountId = null } = {}, ctx = {}) {
  return listOpenTasks({ accountId, limit: 2000 }, ctx).filter((t) => t.flagged);
}


function _hasDetails(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_template_details'").get();
}

function listTemplates({ scope, eventId = null, eventDay = null, releaseDay = null, today = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  if (scope != null && !TEMPLATE_SCOPES.includes(scope)) fail('Unknown template group.');
  // eventId: the event decides both days (a stand-in id reaches its group).
  if (eventId != null) {
    const e = _event(db, eventId);
    eventDay = e.start_day;
    releaseDay = _releaseDay(db, e);
  }
  if (eventDay != null && !isRealDay(eventDay)) fail('Invalid date.');
  if (releaseDay != null && !isRealDay(releaseDay)) fail('Invalid date.');
  if (today != null && !isRealDay(today)) fail('Invalid date.');
  const det = _hasDetails(db);
  const cols = det ? 'd.applies_to, d.covered_by' : 'NULL AS applies_to, NULL AS covered_by';
  const join = det ? ' LEFT JOIN task_template_details d ON d.template_id = t.id' : '';
  const where = ['t.deleted_at IS NULL'];
  const args = [];
  if (scope === 'milestone') where.push("d.applies_to = 'milestone'");
  else if (scope) {
    where.push('t.scope = ?');
    args.push(scope);
    if (det) where.push("d.applies_to IS NOT 'milestone'");
  }
  if (scope === 'milestone' && !det) return [];
  const rows = db.prepare(`SELECT t.*, ${cols} FROM task_templates t${join} WHERE ${where.join(' AND ')}
                            ORDER BY t.sort_order, t.name`).all(...args);
  const from = today || _today(ctx);
  const ev = eventId != null ? _event(db, eventId) : null;
  const out = [];
  for (const r of rows) {
    const recurrence = r.recurrence_json ? JSON.parse(r.recurrence_json) : null;
    const v = {
      id: r.id, name: r.name, scope: r.applies_to === 'milestone' ? 'milestone' : r.scope, assigneeRole: r.assignee_role,
      builtin: !!r.builtin, recurrence, coveredBy: r.covered_by || null,
    };
    // eventId: the event (this one, or a sibling milestone of the same release)
    // that already has this task; applyTemplatesToEvent would add nothing.
    if (ev) v.alreadyOn = _alreadyOn(db, r.id, ev, r.applies_to === 'milestone');
    if (eventDay) {
      // The same anchor applyTemplatesToEvent uses: a pre-save task counts from the release day.
      const anchor = (r.applies_to === 'milestone' && releaseDay) || eventDay;
      v.dueDay = recurrence && recurrence.freq === 'event_offset' ? addDays(anchor, recurrence.offsetDays) : (recurrence ? null : eventDay);
      // A suggestion already past is not offered (the sheet's rule, kept here).
      if (v.dueDay && v.dueDay < from) continue;
    }
    out.push(v);
  }
  return out;
}

function createTemplate({ name, scope = 'general', assigneeRole = null, recurrence = null } = {}, ctx = {}) {
  if (!TEMPLATE_SCOPES.includes(scope)) fail('Unknown template group.');
  if (assigneeRole != null && !ROLES.includes(assigneeRole)) fail('Unknown role.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const rec = validateRecurrence(recurrence);
  const n = reqText(name, 200, 'Task');
  return tx(db, () => {
    const id = newId();
    const milestone = scope === 'milestone';
    if (milestone && !_hasDetails(db)) fail('This needs a newer app database.');
    if (milestone && rec && rec.freq !== 'event_offset') fail('A pre-save task is due relative to the release day.');
    db.prepare(`INSERT INTO task_templates (id, name, scope, assignee_role, recurrence_json, builtin, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 0, 100, ?, ?)`).run(id, n, milestone ? 'general' : scope, assigneeRole, rec ? JSON.stringify(rec) : null, now, now);
    if (milestone) {
      db.prepare("INSERT INTO task_template_details (template_id, applies_to, created_at) VALUES (?, 'milestone', ?)").run(id, now);
    }
    return { ok: true, id };
  });
}

function deleteTemplate({ id } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => ({
    ok: db.prepare('UPDATE task_templates SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, now, id).changes === 1,
  }));
}

module.exports = {
  ROLES, TEMPLATE_SCOPES,
  validateRecurrence, occurrenceDays, nextOccurrences, reconcileEventTasks, onEventChanged, listEventTasks, listOpenTasks, listFlaggedTasks,
  setTaskMeta, generateOccurrences, endSeries, applyTemplatesToEvent, createFromTemplate,
  listTemplates, createTemplate, deleteTemplate,
};
