'use strict';

// 1.7 task recurrence, roles and templates (migration 069, tasks-recurrence.js).
// Backend only: real migrations on a scratch DB, real events.js write model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-tasks-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const T = require('../electron/v2/write-models/tasks-recurrence');
const events = require('../electron/v2/write-models/events');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;
function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run('a1', 'Artist', NOW, NOW);
  return db;
}
function task(db, id, body = 'Do it', due = null) {
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, payload_json, kind, due)
              VALUES (?, 'a1', 'artist', NULL, ?, 0, ?, ?, '{}', 'task', ?)`).run(id, body, NOW, NOW, due);
}
const show = (db, day = '2026-11-14') => events.createEvent(
  { accountId: 'a1', type: 'show', title: 'Knuckleheads', allDay: true, startDay: day }, { db, now: NOW }).event;
const due = (db, id) => db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due;

test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });

test('monthly on the 31st clamps to month end: Feb 28 2027 and Feb 29 2028', () => {
  const rule = { freq: 'monthly', byMonthDay: 31 };
  assert.deepEqual(T.nextOccurrences(rule, '2027-01-31', 3), ['2027-01-31', '2027-02-28', '2027-03-31']);
  assert.deepEqual(T.nextOccurrences(rule, '2028-01-31', 2), ['2028-01-31', '2028-02-29']);
  // Jan 31 does not drag later months: April stays the 30th, not "Feb 28 + 1 month".
  assert.deepEqual(T.nextOccurrences(rule, '2027-03-31', 3), ['2027-03-31', '2027-04-30', '2027-05-31']);
});

test('monthly: from after this month\'s day starts next month; year rolls over', () => {
  const rule = { freq: 'monthly', byMonthDay: 15 };
  assert.deepEqual(T.nextOccurrences(rule, '2026-12-16', 2), ['2027-01-15', '2027-02-15']);
});

test('weekly across US DST (Mar 8 and Nov 1 2026, Central) keeps the weekday and day count', () => {
  const sunday = { freq: 'weekly', byDay: 0 };
  // Mar 8 2026 (Sun) is the spring-forward day; Nov 1 2026 (Sun) the fall-back day.
  assert.deepEqual(T.nextOccurrences(sunday, '2026-03-01', 3), ['2026-03-01', '2026-03-08', '2026-03-15']);
  assert.deepEqual(T.nextOccurrences(sunday, '2026-10-25', 3), ['2026-10-25', '2026-11-01', '2026-11-08']);
  // 23:30 Central on Sat Mar 7 is already Mar 8 UTC; the day is read in Central, so Sunday is Mar 8.
  assert.deepEqual(T.nextOccurrences(sunday, '2026-03-08T05:30:00.000Z', 2), ['2026-03-08', '2026-03-15']);
  // 00:30 Central on Sun Mar 8 (CST, 06:30Z) vs 23:30 Sat Mar 7 CST (05:30Z): different local days.
  assert.deepEqual(T.nextOccurrences(sunday, '2026-03-08T04:30:00.000Z', 1), ['2026-03-08']);
  assert.deepEqual(T.nextOccurrences(sunday, '2026-11-01T06:30:00.000Z', 1), ['2026-11-01']);
  // Every result really is a Sunday and 7 days apart.
  const run = T.nextOccurrences({ freq: 'weekly', byDay: 3 }, '2026-02-01', 40);
  run.forEach((d, i) => { assert.equal(new Date(`${d}T00:00:00Z`).getUTCDay(), 3); if (i) assert.equal((Date.parse(d) - Date.parse(run[i - 1])) / 864e5, 7); });
});

test('nextOccurrences is pure and validates; offset rule needs an event day', () => {
  assert.throws(() => T.nextOccurrences({ freq: 'weekly', byDay: 9 }, '2026-01-01', 1), /weekday/);
  assert.throws(() => T.nextOccurrences({ freq: 'monthly', byMonthDay: 0 }, '2026-01-01', 1), /day of the month/);
  assert.throws(() => T.nextOccurrences({ freq: 'weekly', byDay: 1 }, '2026-01-01', 0), /how many/);
  assert.throws(() => T.nextOccurrences({ freq: 'event_offset', offsetDays: -3 }, '2026-01-01', 1), /needs an event/);
  assert.deepEqual(T.nextOccurrences({ freq: 'event_offset', offsetDays: -3 }, '2026-11-01', 1, { eventDay: '2026-11-14' }), ['2026-11-11']);
  assert.deepEqual(T.nextOccurrences({ freq: 'event_offset', offsetDays: -3 }, '2026-11-12', 1, { eventDay: '2026-11-14' }), []);
  assert.deepEqual(T.nextOccurrences(null, '2026-01-01', 3), []);
});

test('suggested show tasks are seeded but nothing is added until an explicit call', () => {
  const db = fresh();
  const names = T.listTemplates({ scope: 'show' }, { db }).map((t) => t.name);
  assert.ok(names.includes('Send rider') && names.includes('Confirm set time') && names.includes('Post the flyer'));
  assert.ok(T.listTemplates({ scope: 'assistant' }, { db }).length >= 2);
  const e = show(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM journal_notes WHERE kind = 'task'").get().c, 0);
  assert.deepEqual(T.listEventTasks({ eventId: e.id }, { db }), []);
});

test('createFromTemplate: only picked templates, due relative to the show, twice adds nothing', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  const r = T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer', 'builtin-show-rider'] }, { db, now: NOW });
  assert.equal(r.created.length, 2);
  const by = Object.fromEntries(T.listEventTasks({ eventId: e.id }, { db }).map((t) => [t.body, t]));
  assert.equal(by['Post the flyer'].due, '2026-11-11');
  assert.equal(by['Send rider'].due, '2026-10-31');
  assert.equal(by['Send rider'].assigneeRole, 'assistant');
  assert.equal(by['Post the flyer'].offsetDays, -3);
  assert.deepEqual(T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW }).created, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM journal_notes WHERE kind = 'task'").get().c, 2);
  assert.throws(() => T.applyTemplatesToEvent({ eventId: e.id, templateIds: [] }, { db }), /Pick the tasks/);
  assert.throws(() => T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['nope'] }, { db }), /Template not found/);
});

test('an offset task follows a moved event; a done one stays put', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer', 'builtin-show-rider'] }, { db, now: NOW });
  const tasks = T.listEventTasks({ eventId: e.id }, { db });
  const rider = tasks.find((t) => t.body === 'Send rider');
  const flyer = tasks.find((t) => t.body === 'Post the flyer');
  db.prepare("UPDATE journal_notes SET done_at = ? WHERE id = ?").run(NOW, rider.noteId);
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-21' }, { db, now: NOW });
  T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.equal(due(db, flyer.noteId), '2026-11-18');
  assert.equal(db.prepare('SELECT occurrence_day FROM journal_task_meta WHERE note_id = ?').get(flyer.noteId).occurrence_day, '2026-11-18');
  assert.equal(due(db, rider.noteId), '2026-10-31', 'done task keeps its day');
  // Moving back works, and an unrelated edit (title) changes nothing.
  events.updateEvent({ id: e.id, title: 'Knuckleheads late' }, { db, now: NOW });
  const same = T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.deepEqual([same.moved, same.detached], [0, 0], 'a title edit moves nothing');
  assert.equal(due(db, flyer.noteId), '2026-11-18');
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-14' }, { db, now: NOW });
  T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.equal(due(db, flyer.noteId), '2026-11-11');
});

test('reconcileEventTasks is idempotent and reports what it did', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW });
  assert.deepEqual(T.reconcileEventTasks({}, { db, now: NOW }), { ok: true, moved: 0, detached: 0, flagged: 0, unflagged: 0 });
  // events.js reconciles inside its own transaction: the task has moved already (N1).
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-15' }, { db, now: NOW });
  assert.equal(due(db, T.listEventTasks({ eventId: e.id }, { db })[0].noteId), '2026-11-12');
  assert.equal(T.reconcileEventTasks({}, { db, now: NOW }).moved, 0, 'nothing left to move');
  // The read-path self-heal still works when the event changed behind the model's back.
  db.prepare('UPDATE events SET start_day = ? WHERE id = ?').run('2026-11-20', e.id);
  assert.equal(T.listEventTasks({ eventId: e.id }, { db, now: NOW })[0].due, '2026-11-17');
});

test('a task on another event, or without an offset, is untouched by a move', () => {
  const db = fresh();
  const e1 = show(db, '2026-11-14');
  const e2 = events.createEvent({ accountId: 'a1', type: 'show', title: 'Other', allDay: true, startDay: '2026-12-01' }, { db, now: NOW }).event;
  T.applyTemplatesToEvent({ eventId: e2.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW });
  task(db, 'plain', 'Plain', '2026-11-10');
  T.setTaskMeta({ noteId: 'plain', eventId: e1.id }, { db, now: NOW });
  events.updateEvent({ id: e1.id, allDay: true, startDay: '2026-11-20' }, { db, now: NOW });
  T.reconcileEventTasks({ eventId: e1.id }, { db, now: NOW });
  T.reconcileEventTasks({}, { db, now: NOW });
  assert.equal(due(db, 'plain'), '2026-11-10');
  assert.equal(T.listEventTasks({ eventId: e2.id }, { db })[0].due, '2026-11-28');
});

test('setTaskMeta offsetDays pins the due day and the task then follows the event', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  task(db, 'm1', 'Call the venue', null);
  T.setTaskMeta({ noteId: 'm1', eventId: e.id, offsetDays: -2, assigneeRole: 'custom', assigneeLabel: 'Tour manager' }, { db, now: NOW });
  assert.equal(due(db, 'm1'), '2026-11-12');
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-16' }, { db, now: NOW });
  T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.equal(due(db, 'm1'), '2026-11-14');
  assert.throws(() => T.setTaskMeta({ noteId: 'm1', assigneeRole: 'custom' }, { db }), /Role name/);
  assert.throws(() => T.setTaskMeta({ noteId: 'm1', assigneeRole: 'boss' }, { db }), /Unknown role/);
  assert.throws(() => T.setTaskMeta({ noteId: 'nope' }, { db }), /Task not found/);
});

test('a deleted event flags its open tasks, never deletes them; restore unflags', () => {
  const db = fresh();
  const e = show(db);
  T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer', 'builtin-show-rider'] }, { db, now: NOW });
  const [a, b] = T.listEventTasks({ eventId: e.id }, { db });
  db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, a.noteId);
  db.prepare('UPDATE events SET deleted_at = ? WHERE id = ?').run(NOW, e.id); // the table is the contract, not events.js's function names
  const after = Object.fromEntries(T.listEventTasks({ eventId: e.id }, { db }).map((t) => [t.noteId, t]));
  assert.equal(Object.keys(after).length, 2, 'nothing deleted');
  assert.equal(after[b.noteId].flagged, true);
  assert.equal(after[b.noteId].flagReason, 'event_deleted');
  assert.equal(after[a.noteId].flagged, false, 'done tasks are not flagged');
  db.prepare('UPDATE events SET deleted_at = NULL WHERE id = ?').run(e.id);
  assert.equal(T.listEventTasks({ eventId: e.id }, { db }).every((t) => !t.flagged), true);
});

test('cancelling flags with its own reason; a hard delete flags and keeps the task', () => {
  const db = fresh();
  const e = show(db);
  T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW });
  const id = T.listEventTasks({ eventId: e.id }, { db })[0].noteId;
  db.prepare("UPDATE events SET status = 'cancelled' WHERE id = ?").run(e.id);
  assert.equal(T.listEventTasks({ eventId: e.id }, { db })[0].flagReason, 'event_cancelled');
  db.prepare("UPDATE events SET status = 'confirmed' WHERE id = ?").run(e.id);
  assert.equal(T.listEventTasks({ eventId: e.id }, { db })[0].flagged, false);
  db.prepare('DELETE FROM events WHERE id = ?').run(e.id);
  const m = db.prepare('SELECT event_id, flag_reason FROM journal_task_meta WHERE note_id = ?').get(id);
  assert.equal(m.event_id, null);
  assert.equal(m.flag_reason, 'event_deleted');
  assert.ok(db.prepare('SELECT 1 FROM journal_notes WHERE id = ? AND deleted_at IS NULL').get(id));
});

test('completing one occurrence does not complete the series; the series task is occurrence #1 (F5)', () => {
  const db = fresh();
  task(db, 'series', 'Weekly captures check', '2026-10-05');
  T.setTaskMeta({ noteId: 'series', assigneeRole: 'assistant', recurrence: { freq: 'weekly', byDay: 1 } }, { db, now: NOW });
  const g = T.generateOccurrences({ seriesNoteId: 'series', fromDay: '2026-10-05', throughDay: '2026-10-26' }, { db, now: NOW });
  assert.equal(g.created.length, 3, 'its own day (Oct 5) is not generated a second time');
  const days = (rows) => rows.map((r) => r.due);
  assert.deepEqual(days(T.listOpenTasks({ accountId: 'a1' }, { db })), ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']);
  // Completing the first occurrence (the series task itself) does not end the series.
  db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, 'series');
  assert.equal(T.listOpenTasks({ accountId: 'a1' }, { db }).length, 3);
  const more = T.generateOccurrences({ seriesNoteId: 'series', fromDay: '2026-10-05', throughDay: '2026-11-09' }, { db, now: NOW });
  assert.equal(more.created.length, 2, 'generation goes on after the series task is done');
  assert.deepEqual(T.generateOccurrences({ seriesNoteId: 'series', fromDay: '2026-10-05', throughDay: '2026-11-09' }, { db, now: NOW }).created, []);
  assert.equal(db.prepare('SELECT assignee_role FROM journal_task_meta WHERE note_id = ?').get(g.created[1]).assignee_role, 'assistant');
  // Only an explicit end stops it, and it leaves every task alone.
  assert.deepEqual(T.endSeries({ seriesNoteId: 'series', untilDay: '2026-11-09' }, { db, now: NOW }), { ok: true, ended: true, untilDay: '2026-11-09' });
  assert.deepEqual(T.generateOccurrences({ seriesNoteId: 'series', fromDay: '2026-11-10', throughDay: '2026-12-01' }, { db }).created, [], 'nothing after the end day');
  assert.equal(T.listOpenTasks({ accountId: 'a1' }, { db }).length, 5);
  // The rule survives the end, so the UI can say "ended Nov 9" and the series can restart.
  assert.ok(db.prepare('SELECT recurrence_json FROM journal_task_meta WHERE note_id = ?').get('series').recurrence_json);
  T.setTaskMeta({ noteId: 'series', untilDay: null }, { db, now: NOW });
  assert.equal(T.generateOccurrences({ seriesNoteId: 'series', fromDay: '2026-11-10', throughDay: '2026-11-24' }, { db, now: NOW }).created.length, 2);
  assert.throws(() => T.endSeries({ seriesNoteId: 'series', untilDay: '2026-02-30' }, { db }), /Invalid date/);
});

test('a repeating task with no due day is dated to its first occurrence, not left floating', () => {
  const db = fresh();
  task(db, 'floating', 'Monthly update', null);
  T.setTaskMeta({ noteId: 'floating', recurrence: { freq: 'monthly', byMonthDay: 31 } }, { db, now: '2027-02-10T12:00:00.000Z' });
  assert.equal(due(db, 'floating'), '2027-02-28');
  const g = T.generateOccurrences({ seriesNoteId: 'floating', fromDay: '2027-02-01', throughDay: '2027-04-30' }, { db, now: NOW });
  assert.equal(g.created.length, 2);
  assert.deepEqual(T.listOpenTasks({ accountId: 'a1' }, { db }).map((t) => t.due), ['2027-02-28', '2027-03-31', '2027-04-30']);
});

test('event-offset series: the series task is the one task; it follows the event; no second copy', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  task(db, 'off', 'Post the flyer', null);
  T.setTaskMeta({ noteId: 'off', eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -3 } }, { db, now: NOW });
  assert.equal(due(db, 'off'), '2026-11-11');
  const g = T.generateOccurrences({ seriesNoteId: 'off', fromDay: '2026-10-01', throughDay: '2026-12-31' }, { db, now: NOW });
  assert.deepEqual(g.created, [], 'the series task already is the offset task');
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-21' }, { db, now: NOW });
  T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.equal(due(db, 'off'), '2026-11-18');
  assert.throws(() => T.setTaskMeta({ noteId: 'plain-none' }, { db }), /Task not found/);
});

test('custom templates: create, list, soft-delete; built-ins survive a migration re-run', () => {
  const db = fresh();
  const { id } = T.createTemplate({ name: 'Load-in sheet', scope: 'show', assigneeRole: 'manager', recurrence: { freq: 'event_offset', offsetDays: -1 } }, { db, now: NOW });
  assert.ok(T.listTemplates({ scope: 'show' }, { db }).some((t) => t.id === id && t.assigneeRole === 'manager'));
  assert.equal(T.deleteTemplate({ id }, { db, now: NOW }).ok, true);
  assert.equal(T.deleteTemplate({ id }, { db, now: NOW }).ok, false);
  assert.ok(!T.listTemplates({}, { db }).some((t) => t.id === id));
  assert.throws(() => T.createTemplate({ name: '', scope: 'show' }, { db }), /required/);
  assert.throws(() => T.createTemplate({ name: 'x', scope: 'nope' }, { db }), /group/);
  // Re-running 069 (ghost-audit does) neither duplicates nor resurrects an edit.
  db.prepare("UPDATE task_templates SET name = 'Edited' WHERE id = 'builtin-show-flyer'").run();
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'electron/v2/db/schema/069_task_recurrence_roles.sql'), 'utf8'));
  assert.equal(db.prepare("SELECT name FROM task_templates WHERE id = 'builtin-show-flyer'").get().name, 'Edited');
  // 069's six + 072's four pre-save (milestone) templates.
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_templates WHERE builtin = 1').get().c, 10);
});

// ---- critic repros, 2026-10-01 (revision 1) -------------------------------------------

function flyerFor(db, day = '2026-11-14') {
  const e = show(db, day);
  T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW });
  return { e, id: T.listEventTasks({ eventId: e.id }, { db })[0].noteId };
}

test('F3/R1: a due day the owner edits by hand is kept; the task detaches from the show', () => {
  const db = fresh();
  const { e, id } = flyerFor(db);
  db.prepare('UPDATE journal_notes SET due = ? WHERE id = ?').run('2026-11-05', id); // what journal.updateNote does
  const r = T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.deepEqual([r.moved, r.detached], [0, 1]);
  assert.equal(due(db, id), '2026-11-05', 'viewing the event does not undo the edit');
  assert.equal(db.prepare('SELECT offset_days FROM journal_task_meta WHERE note_id = ?').get(id).offset_days, null);
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-28' }, { db, now: NOW });
  assert.equal(T.listEventTasks({ eventId: e.id }, { db, now: NOW })[0].due, '2026-11-05', 'a detached task no longer follows the event');
  assert.equal(T.listEventTasks({ eventId: e.id }, { db })[0].offsetDays, null);
});

test('F4/R2 + N1: event move, cancel, delete and restore reach the tasks through events.js, with no reconcile call and no list read', () => {
  const db = fresh();
  const { e, id } = flyerFor(db);
  const meta = () => db.prepare('SELECT flagged_at, flag_reason FROM journal_task_meta WHERE note_id = ?').get(id);
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-21' }, { db, now: NOW });
  assert.equal(due(db, id), '2026-11-18');
  events.cancelEvent({ id: e.id }, { db, now: NOW });
  assert.equal(meta().flag_reason, 'event_cancelled');
  events.uncancelEvent({ id: e.id }, { db, now: NOW });
  assert.equal(meta().flag_reason, null);
  events.softDeleteEvent({ id: e.id }, { db, now: NOW });
  assert.equal(meta().flag_reason, 'event_deleted');
  assert.deepEqual(T.listFlaggedTasks({ accountId: 'a1' }, { db }).map((x) => x.noteId), [id]);
  assert.equal(T.listFlaggedTasks({ accountId: 'a1' }, { db })[0].eventTitle, 'Knuckleheads');
  assert.deepEqual(T.listFlaggedTasks({ accountId: 'other' }, { db }), []);
  events.restoreEvent({ id: e.id }, { db, now: NOW });
  assert.equal(meta().flag_reason, null);
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-12-01' }, { db, now: NOW });
  assert.equal(due(db, id), '2026-11-28');
  assert.equal(T.onEventChanged(e.id, { db, now: NOW }).moved, 0, 'the hook is idempotent');
});

test('self-heal path: an edit made behind the events model is healed by listOpenTasks, and a clean read writes nothing', () => {
  const db = fresh();
  const { e, id } = flyerFor(db);
  db.prepare('UPDATE events SET start_day = ? WHERE id = ?').run('2026-11-21', e.id);
  assert.equal(due(db, id), '2026-11-11', 'stale until read');
  assert.equal(T.listOpenTasks({ accountId: 'a1' }, { db, now: NOW })[0].due, '2026-11-18');
  db.prepare("UPDATE events SET status = 'cancelled' WHERE id = ?").run(e.id);
  assert.equal(T.listOpenTasks({ accountId: 'a1' }, { db, now: NOW })[0].flagReason, 'event_cancelled');
  // A clean read does not write: the row's updated_at stays put even with a later clock.
  const before = db.prepare('SELECT updated_at FROM journal_task_meta WHERE note_id = ?').get(id).updated_at;
  T.listOpenTasks({ accountId: 'a1' }, { db, now: '2027-01-01T00:00:00.000Z' });
  T.listEventTasks({ eventId: e.id }, { db, now: '2027-01-01T00:00:00.000Z' });
  assert.equal(db.prepare('SELECT updated_at FROM journal_task_meta WHERE note_id = ?').get(id).updated_at, before);
  assert.equal(db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get('trg_task_meta_event_hard_delete') != null, true);
});

test('F4/R6: a hard-deleted show leaves a flagged task that is still listed, with the show name', () => {
  const db = fresh();
  const { e, id } = flyerFor(db);
  db.prepare('DELETE FROM events WHERE id = ?').run(e.id);
  const f = T.listFlaggedTasks({ accountId: 'a1' }, { db, now: NOW });
  assert.equal(f.length, 1);
  assert.equal(f[0].noteId, id);
  assert.equal(f[0].eventId, null);
  assert.equal(f[0].eventTitle, 'Knuckleheads');
  assert.equal(f[0].flagReason, 'event_deleted');
  // A DONE task whose show was hard-deleted is never shown as flagged.
  db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, id);
  assert.equal(T.listFlaggedTasks({ accountId: 'a1' }, { db }).length, 0);
  assert.equal(T.listOpenTasks({ accountId: 'a1' }, { db }).length, 0);
});

test('listOpenTasks: one list for plain and event tasks, window filter keeps flagged ones', () => {
  const db = fresh();
  task(db, 'p1', 'Plain early', '2026-10-02');
  task(db, 'p2', 'Plain late', '2026-12-30');
  task(db, 'p3', 'Undated', null);
  const { e } = flyerFor(db, '2026-11-14');
  const all = T.listOpenTasks({ accountId: 'a1' }, { db });
  assert.deepEqual(all.map((t) => t.body), ['Plain early', 'Post the flyer', 'Plain late', 'Undated']);
  assert.deepEqual(T.listOpenTasks({ accountId: 'a1', fromDay: '2026-11-01', throughDay: '2026-11-30' }, { db }).map((t) => t.body), ['Post the flyer']);
  events.cancelEvent({ id: e.id }, { db, now: NOW });
  assert.deepEqual(T.listOpenTasks({ accountId: 'a1', fromDay: '2026-12-01', throughDay: '2026-12-31' }, { db, now: NOW }).map((t) => t.body), ['Post the flyer', 'Plain late']);
  assert.throws(() => T.listOpenTasks({ fromDay: '2026-02-30' }, { db }), /Invalid date/);
});

test('F6/R4: duty templates become real repeating tasks; a show cannot take them', () => {
  const db = fresh();
  assert.throws(() => T.applyTemplatesToEvent({ eventId: show(db).id, templateIds: ['builtin-assistant-weekly'] }, { db, now: NOW }), /repeats on its own/);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM journal_notes WHERE kind = 'task'").get().c, 0, 'a refused apply adds nothing');
  const w = T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', startDay: '2026-10-02' }, { db, now: NOW });
  assert.equal(due(db, w.id), '2026-10-05', 'first Monday on or after the start');
  const meta = db.prepare('SELECT * FROM journal_task_meta WHERE note_id = ?').get(w.id);
  assert.deepEqual(JSON.parse(meta.recurrence_json), { freq: 'weekly', byDay: 1 });
  assert.equal(meta.assignee_role, 'assistant');
  assert.equal(meta.source_template_id, 'builtin-assistant-weekly');
  const g = T.generateOccurrences({ seriesNoteId: w.id, fromDay: '2026-10-02', throughDay: '2026-10-31' }, { db, now: NOW });
  assert.equal(g.created.length, 3);
  const m = T.createFromTemplate({ templateId: 'builtin-assistant-monthly', accountId: 'a1', startDay: '2026-10-02' }, { db, now: NOW });
  assert.equal(due(db, m.id), '2026-11-01');
  assert.equal(db.prepare('SELECT assignee_role FROM journal_task_meta WHERE note_id = ?').get(m.id).assignee_role, 'manager');
  // Offset templates need a show; with one they are the same as applying it.
  assert.throws(() => T.createFromTemplate({ templateId: 'builtin-show-flyer', accountId: 'a1' }, { db }), /Pick the show/);
  const e = show(db);
  assert.equal(T.createFromTemplate({ templateId: 'builtin-show-flyer', eventId: e.id }, { db, now: NOW }).created.length, 1);
  assert.throws(() => T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', eventId: e.id }, { db }), /not tied to one show/);
  assert.throws(() => T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'ghost' }, { db }), /Artist not found/);
  assert.throws(() => T.createFromTemplate({ templateId: 'nope', accountId: 'a1' }, { db }), /Template not found/);
  // A custom template with no rule is a one-off task.
  const { id } = T.createTemplate({ name: 'Pack merch', scope: 'general' }, { db, now: NOW });
  const one = T.createFromTemplate({ templateId: id, accountId: 'a1', startDay: '2026-10-20' }, { db, now: NOW });
  assert.equal(due(db, one.id), '2026-10-20');
  assert.equal(db.prepare('SELECT series_id FROM journal_task_meta WHERE note_id = ?').get(one.id).series_id, null);
});

test('F8/R5: after a merge, applying the same template to the kept show does not duplicate the task', () => {
  const db = fresh();
  const a = show(db, '2026-11-14');
  const b = events.createEvent({ accountId: 'a1', type: 'show', title: 'Same gig', allDay: true, startDay: '2026-11-14' }, { db, now: NOW }).event;
  T.applyTemplatesToEvent({ eventId: b.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW });
  events.mergeEvents({ keepId: a.id, dropId: b.id }, { db, now: NOW });
  assert.deepEqual(T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW }).created, []);
  assert.deepEqual(T.listEventTasks({ eventId: a.id }, { db }).map((t) => t.body), ['Post the flyer']);
  // A deleted task can be added again.
  db.prepare('UPDATE journal_notes SET deleted_at = ? WHERE id = ?').run(NOW, T.listEventTasks({ eventId: a.id }, { db })[0].noteId);
  assert.equal(T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW }).created.length, 1);
});

test('F9/R7: a task never moves to a deleted show\'s new day; it is flagged where it stood', () => {
  const db = fresh();
  const { e, id } = flyerFor(db);
  db.prepare('UPDATE events SET start_day = ?, deleted_at = ? WHERE id = ?').run('2026-12-24', NOW, e.id);
  const r = T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.deepEqual([r.moved, r.flagged], [0, 1]);
  assert.equal(due(db, id), '2026-11-11');
  // Restored on the new day: unflag, then the task follows it.
  db.prepare('UPDATE events SET deleted_at = NULL WHERE id = ?').run(e.id);
  const back = T.reconcileEventTasks({ eventId: e.id }, { db, now: NOW });
  assert.deepEqual([back.unflagged, back.moved], [1, 1]);
  assert.equal(due(db, id), '2026-12-21');
});

test('F10/R8: impossible days and bad instants are refused with a safe message; windows are capped', () => {
  const rule = { freq: 'weekly', byDay: 1 };
  assert.throws(() => T.nextOccurrences(rule, '2026-02-30', 1), /Invalid date/);
  assert.throws(() => T.nextOccurrences(rule, '2026-13-01', 1), /Invalid date/);
  assert.throws(() => T.nextOccurrences(rule, 'nope', 1), /^Error: Invalid date\.$/);
  assert.throws(() => T.nextOccurrences(rule, null, 1), /Invalid date/);
  assert.equal(T.nextOccurrences(rule, '2026-10-05T12:00:00Z', 1)[0], '2026-10-05');
  assert.equal(T.nextOccurrences(rule, '2026-10-05', 366).length, 366);
  assert.throws(() => T.nextOccurrences(rule, '2026-10-05', 367), /how many/);
  const db = fresh();
  task(db, 'w', 'Weekly', '2026-10-05');
  T.setTaskMeta({ noteId: 'w', recurrence: rule }, { db, now: NOW });
  assert.throws(() => T.generateOccurrences({ seriesNoteId: 'w', fromDay: '2026-10-05', throughDay: '2056-10-05' }, { db }), /shorter window/);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM journal_notes WHERE kind = 'task'").get().c, 1, 'nothing was created');
  assert.equal(T.generateOccurrences({ seriesNoteId: 'w', fromDay: '2026-10-05', throughDay: '2027-10-04' }, { db, now: NOW }).created.length, 52);
});

// A brute-force day-by-day walk, written independently of occurrenceDays.
function walk(rule, fromDay, count) {
  const out = [];
  let t = Date.parse(`${fromDay}T00:00:00Z`);
  while (out.length < count) {
    const d = new Date(t);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    const hit = rule.freq === 'weekly' ? d.getUTCDay() === rule.byDay : d.getUTCDate() === Math.min(rule.byMonthDay, last);
    if (hit) out.push(d.toISOString().slice(0, 10));
    t += 864e5;
  }
  return out;
}

test('property: nextOccurrences equals a brute-force day walk, 2026-2100, every weekday and month day', () => {
  const starts = ['2026-01-01', '2026-02-27', '2027-02-28', '2028-02-28', '2028-02-29', '2028-12-31', '2100-02-27', '2100-03-01', '2099-12-31'];
  for (const from of starts) {
    for (let byDay = 0; byDay <= 6; byDay += 1) {
      assert.deepEqual(T.nextOccurrences({ freq: 'weekly', byDay }, from, 12), walk({ freq: 'weekly', byDay }, from, 12), `weekly ${byDay} from ${from}`);
    }
    for (let byMonthDay = 1; byMonthDay <= 31; byMonthDay += 1) {
      assert.deepEqual(T.nextOccurrences({ freq: 'monthly', byMonthDay }, from, 14), walk({ freq: 'monthly', byMonthDay }, from, 14), `monthly ${byMonthDay} from ${from}`);
    }
  }
  assert.ok(T.nextOccurrences({ freq: 'monthly', byMonthDay: 29 }, '2100-01-01', 3).includes('2100-02-28'), '2100 is not a leap year');
});

test('property: instants within two hours of both 2026 Central DST changes read as the right local day', () => {
  const rule = { freq: 'weekly', byDay: 0 };
  // Spring forward: 2026-03-08 02:00 CST = 08:00Z. Fall back: 2026-11-01 02:00 CDT = 07:00Z.
  for (const [centerIso, expectedDay] of [['2026-03-08T08:00:00Z', '2026-03-08'], ['2026-11-01T07:00:00Z', '2026-11-01']]) {
    const c = Date.parse(centerIso);
    for (let m = -120; m <= 120; m += 15) {
      const iso = new Date(c + m * 60000).toISOString();
      const got = T.nextOccurrences(rule, iso, 1)[0];
      assert.equal(got, expectedDay, `${iso} is on ${expectedDay} in Central, so the next Sunday is that day`);
    }
  }
});

test('N2: a series that starts next month does not get occurrences before its first day', () => {
  const db = fresh();
  const id = T.createFromTemplate({ templateId: 'builtin-assistant-monthly', accountId: 'a1', startDay: '2026-11-01' }, { db, now: NOW }).id;
  const g = T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-12-31' }, { db, now: NOW });
  assert.deepEqual(g.created.map((c) => due(db, c)), ['2026-12-01']);
  assert.deepEqual(T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-09-01', throughDay: '2026-10-20' }, { db, now: NOW }).created, [], 'a window wholly before the start adds nothing');
});

test('N3: merging two shows that each had the template task flags the newer copy as a duplicate, and unmerge clears it', () => {
  const db = fresh();
  const a = show(db, '2026-11-14');
  const b = events.createEvent({ accountId: 'a1', type: 'show', title: 'Knuckleheads (email)', allDay: true, startDay: '2026-11-14' }, { db, now: NOW }).event;
  const ta = T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, { db, now: '2026-10-01T12:00:00.000Z' }).created[0];
  const tb = T.applyTemplatesToEvent({ eventId: b.id, templateIds: ['builtin-show-flyer'] }, { db, now: '2026-10-02T12:00:00.000Z' }).created[0];
  events.mergeEvents({ keepId: a.id, dropId: b.id }, { db, now: NOW });
  const flags = T.listEventTasks({ eventId: a.id }, { db }).map((t) => [t.noteId, t.flagReason]);
  assert.deepEqual(flags.sort(), [[ta, null], [tb, 'duplicate']].sort());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_notes WHERE deleted_at IS NULL').get().n, 2, 'nothing is deleted');
  assert.deepEqual(T.listFlaggedTasks({ accountId: 'a1' }, { db }).map((t) => t.noteId), [tb]);
  events.unmergeEvents({ dropId: b.id }, { db, now: NOW });
  assert.deepEqual(T.listFlaggedTasks({ accountId: 'a1' }, { db }), []);
  assert.equal(T.listEventTasks({ eventId: b.id }, { db }).length, 1);
});

test('N5: template tasks cannot be added to a cancelled or merged show', () => {
  const db = fresh();
  const e = show(db);
  events.cancelEvent({ id: e.id }, { db, now: NOW });
  assert.throws(() => T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, { db, now: NOW }), /cancelled\. Restore it first/);
  assert.throws(() => T.createFromTemplate({ templateId: 'builtin-show-flyer', eventId: e.id }, { db, now: NOW }), /cancelled/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_notes WHERE kind = 'task'").get().n, 0);
});

test('excellence: changing a series rule re-pins its first day; a hand-edited day is kept', () => {
  const db = fresh();
  task(db, 's', 'Weekly check', '2026-10-05'); // a Monday
  T.setTaskMeta({ noteId: 's', recurrence: { freq: 'weekly', byDay: 1 } }, { db, now: NOW });
  T.setTaskMeta({ noteId: 's', recurrence: { freq: 'weekly', byDay: 5 } }, { db, now: NOW });
  assert.equal(due(db, 's'), '2026-10-09', 'now the Friday after');
  assert.equal(db.prepare('SELECT occurrence_day FROM journal_task_meta WHERE note_id = ?').get('s').occurrence_day, '2026-10-09');
  db.prepare('UPDATE journal_notes SET due = ? WHERE id = ?').run('2026-10-13', 's'); // owner edit
  T.setTaskMeta({ noteId: 's', recurrence: { freq: 'weekly', byDay: 3 } }, { db, now: NOW });
  assert.equal(due(db, 's'), '2026-10-13', 'a day the owner chose is not rewritten');
});

test('excellence: 069 keeps its hard-delete trigger at head', () => {
  const db = fresh();
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_task_meta_event_hard_delete'").get());
});

test('M1: changing a weekly rule retires the old weekday copies; only the new weekday stays open', () => {
  const db = fresh();
  const id = T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', startDay: '2026-10-01' }, { db, now: NOW }).id;
  const ctx = { db, now: NOW };
  const opens = () => T.listOpenTasks({ accountId: 'a1' }, { db }).map((t) => t.due);
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-10-31' }, ctx);
  const before = opens();
  const oldDay = new Date(`${before[0]}T00:00:00Z`).getUTCDay();
  const newDay = (oldDay + 2) % 7;
  const doneOne = db.prepare("SELECT id FROM journal_notes WHERE due = ? AND id <> ?").get(before[2], id);
  db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, doneOne.id); // a copy the owner ticked
  T.setTaskMeta({ noteId: id, recurrence: { freq: 'weekly', byDay: newDay } }, ctx);
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-10-31' }, ctx);
  const days = opens();
  assert.ok(days.length > 0);
  for (const d of days) assert.equal(new Date(`${d}T00:00:00Z`).getUTCDay(), newDay, `${d} is on the new weekday`);
  assert.equal(db.prepare('SELECT done_at FROM journal_notes WHERE id = ?').get(doneOne.id).done_at, NOW, 'a done copy is kept');
  // Switching back does not skip days that were retired.
  T.setTaskMeta({ noteId: id, recurrence: { freq: 'weekly', byDay: oldDay } }, ctx);
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-10-31' }, ctx);
  // Back on the old weekday: its days are available again (the ticked 19th stays done).
  assert.deepEqual(opens(), ['2026-10-12', '2026-10-26']);
});

function twoShowsMerged(db) {
  const a = show(db, '2026-11-14');
  const b = events.createEvent({ accountId: 'a1', type: 'show', title: 'Knuckleheads (email)', allDay: true, startDay: '2026-11-14' }, { db, now: NOW }).event;
  const ta = T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, { db, now: '2026-10-01T12:00:00.000Z' }).created[0];
  const tb = T.applyTemplatesToEvent({ eventId: b.id, templateIds: ['builtin-show-flyer'] }, { db, now: '2026-10-02T12:00:00.000Z' }).created[0];
  events.mergeEvents({ keepId: a.id, dropId: b.id }, { db, now: NOW });
  return { a, b, ta, tb };
}
const flagOf = (db, id) => db.prepare('SELECT flag_reason FROM journal_task_meta WHERE note_id = ?').get(id).flag_reason;

test('L1: one reconcile is a fixpoint: cancelling a merged show whose kept copy is ticked', () => {
  const db = fresh();
  const { a, ta, tb } = twoShowsMerged(db);
  T.listEventTasks({ eventId: a.id }, { db });
  db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, ta);
  events.cancelEvent({ id: a.id }, { db, now: NOW });
  const first = T.reconcileEventTasks({ eventId: a.id }, { db, now: NOW });
  const second = T.reconcileEventTasks({ eventId: a.id }, { db, now: NOW });
  assert.deepEqual([second.moved, second.detached, second.flagged, second.unflagged], [0, 0, 0, 0], `second pass idle (first: ${JSON.stringify(first)})`);
  assert.ok(flagOf(db, tb), 'the open copy is flagged either way');
});

test('L2: ticking the kept copy does not turn the merged duplicate back into a live open task', () => {
  const db = fresh();
  const { a, ta, tb } = twoShowsMerged(db);
  T.listEventTasks({ eventId: a.id }, { db });
  assert.equal(flagOf(db, tb), 'duplicate');
  db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, ta);
  assert.deepEqual(T.listEventTasks({ eventId: a.id }, { db }).map((t) => [t.noteId === ta, t.done, t.flagReason]).sort(), [[false, false, 'duplicate'], [true, true, null]].sort());
});

test('L3: the day is read in Central, not UTC (Saturday rule on the evening before)', () => {
  const sat = { freq: 'weekly', byDay: 6 };
  assert.deepEqual(T.nextOccurrences(sat, '2026-03-08T05:30:00Z', 1), ['2026-03-07'], '23:30 CST Sat Mar 7');
  assert.deepEqual(T.nextOccurrences(sat, '2026-11-01T04:30:00Z', 1), ['2026-10-31'], '23:30 CDT Sat Oct 31');
  // Every half hour across the two UTC days around each change reads as one consistent Central day.
  for (const center of ['2026-03-08T00:00:00Z', '2026-11-01T00:00:00Z']) {
    for (let m = 0; m < 6 * 60; m += 30) {
      const iso = new Date(Date.parse(center) + m * 60000).toISOString();
      const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
      const wd = new Date(`${fmt}T00:00:00Z`).getUTCDay();
      const got = T.nextOccurrences({ freq: 'weekly', byDay: wd }, iso, 1)[0];
      assert.equal(got, fmt, `${iso} is ${fmt} in Central`);
    }
  }
});

test('property: random event and task edits never delete a task, and one reconcile is always a fixpoint', () => {
  const db = fresh();
  let seed = 20261001;
  const rnd = (k) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % k; };
  const evs = [];
  for (let i = 0; i < 4; i += 1) evs.push(events.createEvent({ accountId: 'a1', type: 'show', title: `Show ${i}`, allDay: true, startDay: `2026-11-${10 + i}` }, { db, now: NOW }).event.id);
  const tpls = ['builtin-show-flyer', 'builtin-show-rider', 'builtin-show-set-time'].filter((t) => db.prepare('SELECT 1 FROM task_templates WHERE id = ?').get(t));
  assert.ok(tpls.length >= 1);
  const ctx = { db, now: NOW };
  const total = () => db.prepare('SELECT total_changes() AS c').get().c;
  const pick = () => evs[rnd(evs.length)];
  const noteIds = () => db.prepare("SELECT id FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL").all().map((r) => r.id);
  let step = 0;
  for (; step < 150; step += 1) {
    try {
      switch (rnd(11)) {
        case 0: T.applyTemplatesToEvent({ eventId: pick(), templateIds: [tpls[rnd(tpls.length)]] }, ctx); break;
        case 1: events.updateEvent({ id: pick(), startDay: `2026-11-${10 + rnd(18)}` }, ctx); break;
        case 2: events.cancelEvent({ id: pick() }, ctx); break;
        case 3: events.uncancelEvent({ id: pick() }, ctx); break;
        case 4: events.softDeleteEvent({ id: pick() }, ctx); break;
        case 5: events.restoreEvent({ id: pick() }, ctx); break;
        case 6: events.mergeEvents({ keepId: pick(), dropId: pick() }, ctx); break;
        case 7: events.unmergeEvents({ dropId: pick() }, ctx); break;
        case 8: { const ids = noteIds(); if (ids.length) db.prepare('UPDATE journal_notes SET done_at = ? WHERE id = ?').run(NOW, ids[rnd(ids.length)]); break; }
        case 9: { const ids = noteIds(); if (ids.length) db.prepare('UPDATE journal_notes SET due = ? WHERE id = ?').run(`2026-11-${10 + rnd(18)}`, ids[rnd(ids.length)]); break; }
        default: db.prepare('UPDATE events SET start_day = ? WHERE id = ?').run(`2026-11-${10 + rnd(18)}`, pick()); // behind the model
      }
    } catch (e) { if (!/not found|cancelled|merged|already|deleted|Restore|itself|only|first|Pick|Cannot|cannot|differ/i.test(String(e.message))) throw e; }
    T.listOpenTasks({ accountId: 'a1' }, ctx);
    const r = T.reconcileEventTasks({}, ctx);
    assert.deepEqual([r.moved, r.detached, r.flagged, r.unflagged], [0, 0, 0, 0], `step ${step}: reconcile after a read is idle`);
    const t0 = total();
    T.listOpenTasks({ accountId: 'a1' }, ctx);
    assert.equal(total(), t0, `step ${step}: a clean read writes nothing`);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_notes WHERE deleted_at IS NOT NULL').get().n, 0, 'no task is ever deleted');
    const dup = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
                              WHERE n.done_at IS NULL AND n.deleted_at IS NULL AND m.flagged_at IS NULL AND m.series_id LIKE 'tpl:%'
                              GROUP BY m.source_template_id, m.event_id HAVING COUNT(*) > 1)`).get().n;
    assert.equal(dup, 0, `step ${step}: no two unflagged open copies of one template task on one show`);
  }
});
