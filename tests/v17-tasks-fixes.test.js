'use strict';

// FT-TASKS (2026-10-01 night 2): the findings that blocked F-TK, plus re-checks
// of the earlier F-TK critic highs. Real migrations on a scratch DB, real
// journal.js / events.js / accounts.js write models.
//   HIGH   deleting one task made regeneration and template re-adds throw a raw UNIQUE error
//   MEDIUM a weekly duty changed to monthly left the old weekly copies open until the new first day
//   F-FI   ACCOUNT_PURGE_PLAN never deleted journal_task_meta for the removed artist's notes
// Invariants: nothing is auto-added without a click; completing one occurrence never
// completes the series; no user action ever surfaces a raw SQLite error.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-tasks-fix-'));
test.after(() => { closeDatabase(); fs.rmSync(TEST_BASE, { recursive: true, force: true }); });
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
const journal = require('../electron/v2/write-models/journal');
const accounts = require('../electron/v2/write-models/accounts');

const NOW = '2026-10-01T12:00:00.000Z';
let n = 0;
function fresh() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `t-${n}.sqlite`));
  const db = getDb();
  for (const id of ['a1', 'a2']) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, `Artist ${id}`, NOW, NOW);
  }
  return db;
}
const ctx = (db) => ({ db, now: NOW });
const show = (db, day = '2026-11-14', title = 'Knuckleheads') => events.createEvent(
  { accountId: 'a1', type: 'show', title, allDay: true, startDay: day }, ctx(db)).event;
const openDays = (db, acct = 'a1') => T.listOpenTasks({ accountId: acct }, { db }).map((t) => t.due);
const liveCount = (db) => db.prepare("SELECT COUNT(*) AS n FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL").get().n;
const RAW = /SQLITE|constraint failed|no such|syntax error/i;
function noRaw(fn) {
  try { return fn(); } catch (e) {
    assert.doesNotMatch(String(e && e.message), RAW, `raw SQLite error surfaced: ${e && e.message}`);
    return e;
  }
}

function weeklyDuty(db) {
  // The "Weekly captures check" duty (Mondays), started on Thu Oct 1: series task due Mon Oct 5.
  const id = T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', startDay: '2026-10-01' }, ctx(db)).id;
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-10-31' }, ctx(db));
  return id;
}
const taskOn = (db, day, notId) => db.prepare("SELECT id FROM journal_notes WHERE kind = 'task' AND due = ? AND deleted_at IS NULL AND id <> ?").get(day, notId || '').id;
// Two live, untouched (due = the generated day), open copies of ONE weekly/monthly series
// on one day, whatever key each holds (a kept copy may sit under `${root}:${copy}`).
// UNIQUE(series_id, occurrence_day) cannot catch this; this check can.
const rootDups = (db) => {
  const seen = new Map();
  for (const r of db.prepare(`SELECT m.series_id, n.due FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
                               WHERE n.kind = 'task' AND n.deleted_at IS NULL AND n.done_at IS NULL AND m.series_id IS NOT NULL
                                 AND m.series_id NOT LIKE 'tpl:%' AND n.due = m.occurrence_day`).all()) {
    const k = `${r.series_id.split(':')[0]}|${r.due}`;
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  return [...seen].filter(([, c]) => c > 1).map(([k]) => k);
};

// ---------------------------------------------------------------- HIGH

test('HIGH: deleting one occurrence, then generating again, never throws and never brings it back', () => {
  const db = fresh();
  const id = weeklyDuty(db);
  assert.deepEqual(openDays(db), ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']);
  const gone = taskOn(db, '2026-10-12', id);
  assert.deepEqual(journal.deleteNote({ accountId: 'a1', id: gone }), { ok: true, removed: 1 });
  const again = noRaw(() => T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db)));
  assert.equal(again.ok, true);
  const days = openDays(db);
  assert.equal(days.includes('2026-10-12'), false, 'the deleted week stays skipped (nothing comes back on its own)');
  assert.deepEqual(days, ['2026-10-05', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
  assert.deepEqual(T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db)).created, [], 'idempotent');
});

test('HIGH: a template task deleted from a show can be added again with one click', () => {
  const db = fresh();
  const e = show(db);
  const first = T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, ctx(db)).created[0];
  journal.deleteNote({ accountId: 'a1', id: first });
  assert.equal(T.listEventTasks({ eventId: e.id }, { db }).length, 0);
  const re = noRaw(() => T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, ctx(db)));
  assert.equal(re.created.length, 1);
  assert.deepEqual(T.listEventTasks({ eventId: e.id }, { db }).map((t) => t.due), ['2026-11-11']);
  // createFromTemplate is the same click from the template list.
  journal.deleteNote({ accountId: 'a1', id: re.created[0] });
  const viaList = noRaw(() => T.createFromTemplate({ templateId: 'builtin-show-flyer', eventId: e.id }, ctx(db)));
  assert.equal(viaList.created.length, 1);
  // A third click with a live copy adds nothing (one live task per template and show).
  assert.deepEqual(T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, ctx(db)).created, []);
  assert.equal(liveCount(db), 1);
  // The deleted copies stay deleted (never resurrected) and keep their own rows.
  assert.equal(db.prepare('SELECT deleted_at IS NOT NULL AS d FROM journal_notes WHERE id = ?').get(first).d, 1);
});

test('HIGH: a template copy moved to another show still lets the first show take the template again', () => {
  const db = fresh();
  const a = show(db, '2026-11-14', 'Knuckleheads');
  const b = show(db, '2026-11-14', 'Record Bar');
  const t1 = T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, ctx(db)).created[0];
  T.setTaskMeta({ noteId: t1, eventId: b.id }, ctx(db)); // same day, so it still holds its (series, day) slot
  const re = noRaw(() => T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, ctx(db)));
  assert.equal(re.created.length, 1);
  assert.equal(T.listEventTasks({ eventId: a.id }, { db }).length, 1);
  assert.equal(T.listEventTasks({ eventId: b.id }, { db }).length, 1);
  assert.equal(T.reconcileEventTasks({}, ctx(db)).flagged, 0, 'two shows, one copy each: not a duplicate');
});

test('HIGH: an orphan meta row (its note hard-deleted or purged) never blocks a regenerate or a re-add', () => {
  const db = fresh();
  const id = weeklyDuty(db);
  const gone = taskOn(db, '2026-10-19', id);
  db.prepare('DELETE FROM journal_notes WHERE id = ?').run(gone);
  noRaw(() => T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-10-31' }, ctx(db)));
  const e = show(db);
  const t = T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-rider'] }, ctx(db)).created[0];
  db.prepare('DELETE FROM journal_notes WHERE id = ?').run(t);
  const re = noRaw(() => T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-rider'] }, ctx(db)));
  assert.equal(re.created.length, 1);
});

test('HIGH: a rule change whose new first day is a copy the owner ticked starts on the next free day', () => {
  const db = fresh();
  const id = weeklyDuty(db); // Mondays: Oct 5 (series), 12, 19, 26
  const ticked = taskOn(db, '2026-10-12', id);
  journal.updateNote({ accountId: 'a1', id: ticked, patch: { done: true } });
  const r = noRaw(() => T.setTaskMeta({ noteId: id, recurrence: { freq: 'monthly', byMonthDay: 12 } }, ctx(db)));
  assert.equal(r.ok, true);
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due, '2026-11-12', 'Oct 12 is the ticked copy\'s');
  assert.ok(db.prepare('SELECT done_at FROM journal_notes WHERE id = ?').get(ticked).done_at, 'the ticked copy is kept as done');
  assert.deepEqual(openDays(db), ['2026-11-12']);
});

// ---------------------------------------------------------------- MEDIUM

test('MEDIUM: weekly changed to monthly retires the old weekly copies now, not from the new first day', () => {
  const db = fresh();
  const id = weeklyDuty(db);
  const ticked = taskOn(db, '2026-10-19', id);
  journal.updateNote({ accountId: 'a1', id: ticked, patch: { done: true } });
  const edited = taskOn(db, '2026-10-26', id);
  journal.updateNote({ accountId: 'a1', id: edited, patch: { due: '2026-10-27' } }); // owner moved it by hand
  T.setTaskMeta({ noteId: id, recurrence: { freq: 'monthly', byMonthDay: 1 } }, ctx(db));
  assert.deepEqual(openDays(db), ['2026-10-27', '2026-11-01'], 'only the hand-moved copy and the new monthly day stay open');
  assert.ok(db.prepare('SELECT done_at FROM journal_notes WHERE id = ?').get(ticked).done_at, 'a ticked copy is kept');
  const g = T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2027-01-31' }, ctx(db));
  assert.equal(g.created.length, 2, 'Dec 1 and Jan 1 (Nov 1 is the series task)');
  assert.deepEqual(openDays(db), ['2026-10-27', '2026-11-01', '2026-12-01', '2027-01-01']);
});

test('MEDIUM: a week the owner deleted under the old rule does not block the new rule\'s day', () => {
  const db = fresh();
  const id = weeklyDuty(db); // Mondays from Oct 5
  journal.deleteNote({ accountId: 'a1', id: taskOn(db, '2026-10-12', id) });
  T.setTaskMeta({ noteId: id, recurrence: { freq: 'monthly', byMonthDay: 12 } }, ctx(db));
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due, '2026-10-12', 'the old rule\'s skip is not the new rule\'s');
  noRaw(() => T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db)));
  assert.deepEqual(openDays(db), ['2026-10-12', '2026-11-12', '2026-12-12']);
});

// ---------------------------------------------------------------- invariants

test('invariant: completing one occurrence (or the series task) never completes the series', () => {
  const db = fresh();
  const id = weeklyDuty(db);
  journal.updateNote({ accountId: 'a1', id, patch: { done: true } });
  journal.updateNote({ accountId: 'a1', id: taskOn(db, '2026-10-12', id), patch: { done: true } });
  assert.deepEqual(openDays(db), ['2026-10-19', '2026-10-26']);
  const more = T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2026-11-09' }, ctx(db));
  assert.equal(more.created.length, 2);
  assert.equal(db.prepare('SELECT until_day FROM journal_task_meta WHERE note_id = ?').get(id).until_day, null);
});

test('invariant: listing templates and tasks adds nothing; only an explicit call does', () => {
  const db = fresh();
  const e = show(db);
  T.listTemplates({ scope: 'show', eventId: e.id }, { db });
  T.listTemplates({ scope: 'assistant' }, { db });
  T.listOpenTasks({ accountId: 'a1' }, { db });
  T.listEventTasks({ eventId: e.id }, { db });
  T.reconcileEventTasks({}, ctx(db));
  assert.equal(liveCount(db), 0);
});

test('invariant: random deletes, re-adds, regenerations and rule changes never surface a raw SQLite error', () => {
  const db = fresh();
  let seed = 7;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  const ids = [weeklyDuty(db)];
  const e = show(db);
  const tpls = ['builtin-show-flyer', 'builtin-show-rider', 'builtin-show-set-time'];
  for (let i = 0; i < 300; i += 1) {
    const live = db.prepare("SELECT id FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL ORDER BY id").all().map((r) => r.id);
    const pick = live.length ? live[rnd(live.length)] : null;
    const op = rnd(7);
    noRaw(() => {
      if (op === 0 && pick) journal.deleteNote({ accountId: 'a1', id: pick });
      else if (op === 1) T.applyTemplatesToEvent({ eventId: e.id, templateIds: [tpls[rnd(3)]] }, ctx(db));
      else if (op === 2) T.generateOccurrences({ seriesNoteId: ids[rnd(ids.length)], fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db));
      else if (op === 3) T.setTaskMeta({ noteId: ids[rnd(ids.length)], recurrence: rnd(2) ? { freq: 'weekly', byDay: rnd(7) } : { freq: 'monthly', byMonthDay: 1 + rnd(28) } }, ctx(db));
      else if (op === 4 && pick) journal.updateNote({ accountId: 'a1', id: pick, patch: { done: !!rnd(2) } });
      else if (op === 5) ids.push(T.createFromTemplate({ templateId: 'builtin-assistant-monthly', accountId: 'a1', startDay: '2026-10-01' }, ctx(db)).id);
      else if (op === 6 && pick) T.setTaskMeta({ noteId: pick, eventId: e.id, offsetDays: -rnd(20) }, ctx(db));
    });
  }
  assert.deepEqual(rootDups(db), [], 'no two untouched open copies of one repeating series on one day');
});

// ---------------------------------------------------------------- critic rev 1 (C1, H1, M1, M2, L1)

const metaOf = (db, id) => db.prepare('SELECT * FROM journal_task_meta WHERE note_id = ?').get(id);
const dueOf = (db, id) => db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due;

// N1 (critic rev 2): the two copies get distinct created_at instants. With one shared
// NOW the duplicate rule broke the tie on random UUIDs and the test flaked 8 of 10 runs.
function copyMovedAndBack(db, { t1At, reAt }) {
  const a = show(db, '2026-11-14', 'A');
  const b = show(db, '2026-11-21', 'B');
  const t1 = T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, { db, now: t1At }).created[0];
  noRaw(() => T.setTaskMeta({ noteId: t1, eventId: b.id }, ctx(db)));
  assert.equal(dueOf(db, t1), '2026-11-18', 'it follows show B now');
  T.listOpenTasks({ accountId: 'a1' }, { db });
  const re = T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer'] }, { db, now: reAt }).created[0];
  assert.equal(dueOf(db, re), '2026-11-11');
  assert.equal(noRaw(() => T.setTaskMeta({ noteId: t1, eventId: a.id }, ctx(db))).ok, true);
  for (let i = 0; i < 2; i += 1) assert.ok(Array.isArray(noRaw(() => T.listOpenTasks({ accountId: 'a1' }, { db }))), `list #${i + 1} works`);
  return { a, t1, re };
}

test('C1: a copy moved to another show and back after a re-add never wedges the Today or event list (re-add newer)', () => {
  const db = fresh();
  const { a, t1, re } = copyMovedAndBack(db, { t1At: '2026-10-01T10:00:00.000Z', reAt: '2026-10-01T12:00:00.000Z' });
  const onA = noRaw(() => T.listEventTasks({ eventId: a.id }, { db }));
  assert.equal(onA.length, 2, 'both copies are on show A, none lost');
  assert.deepEqual(onA.map((t) => t.due), ['2026-11-11', '2026-11-11']);
  assert.equal(onA.find((t) => t.noteId === re).flagReason, 'duplicate', 'the newer copy is flagged, never deleted');
  assert.equal(onA.find((t) => t.noteId === t1).flagged, false);
  assert.match(metaOf(db, t1).series_id, /^tpl:/, 'the re-keyed copy stays inside the duplicate rule');
});

test('C1/X1: the same sequence with the re-add OLDER: the moved-back copy is the flagged one, and it still follows its show', () => {
  const db = fresh();
  const { a, t1, re } = copyMovedAndBack(db, { t1At: '2026-10-01T12:00:00.000Z', reAt: '2026-09-01T00:00:00.000Z' });
  let onA = T.listEventTasks({ eventId: a.id }, { db });
  assert.equal(onA.find((t) => t.noteId === t1).flagReason, 'duplicate', 'the newer copy (t1) is flagged');
  assert.equal(onA.find((t) => t.noteId === re).flagged, false);
  assert.deepEqual(onA.map((t) => t.due), ['2026-11-11', '2026-11-11'], 'a flagged duplicate is still the show\'s task and sits on its day');
  assert.match(metaOf(db, t1).series_id, /^tpl:/);
  // N5: the show moves; the flagged copy moves with it (it never shows a day unrelated to its show).
  noRaw(() => events.updateEvent({ id: a.id, allDay: true, startDay: '2026-12-05' }, ctx(db)));
  onA = T.listEventTasks({ eventId: a.id }, { db });
  assert.deepEqual(onA.map((t) => [t.noteId === t1 ? 't1' : 're', t.due, t.flagReason]).sort(),
    [['re', '2026-12-02', null], ['t1', '2026-12-02', 'duplicate']]);
  // Its twin deleted, the flag clears and the copy is plain again, still on the show's day.
  journal.deleteNote({ accountId: 'a1', id: re });
  onA = T.listEventTasks({ eventId: a.id }, { db });
  assert.deepEqual(onA.map((t) => [t.noteId, t.due, t.flagged]), [[t1, '2026-12-02', false]]);
  noRaw(() => events.updateEvent({ id: a.id, allDay: true, startDay: '2026-12-12' }, ctx(db)));
  assert.equal(dueOf(db, t1), '2026-12-09');
});

test('H1: delete a show task, move the show, re-add, move the show back: the move works', () => {
  const db = fresh();
  const e = show(db);
  const first = T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, ctx(db)).created[0];
  journal.deleteNote({ accountId: 'a1', id: first });
  events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-21' }, ctx(db));
  const re = T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, ctx(db)).created[0];
  assert.equal(dueOf(db, re), '2026-11-18');
  noRaw(() => events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-14' }, ctx(db)));
  assert.equal(db.prepare('SELECT start_day FROM events WHERE id = ?').get(e.id).start_day, '2026-11-14', 'the show moved');
  assert.equal(dueOf(db, re), '2026-11-11', 'its task moved with it');
  assert.equal(liveCount(db), 1, 'the deleted copy stays deleted');
});

// N2 (critic rev 2, X2): an offset on a weekly series task pulled it onto a copy's day,
// the copy was re-keyed out of the series' sight, and after a show move the series added
// that week again. A weekly/monthly duty is not tied to one show: the offset is refused.
test('N2/X2: an event offset on a weekly duty (its series task or a copy) is refused, and nothing changes', () => {
  const db = fresh();
  const e = show(db, '2026-10-22'); // offset -10 would land on Mon Oct 12, a live copy's day
  const s = weeklyDuty(db);
  const copy = taskOn(db, '2026-10-19', s);
  const snap = () => db.prepare('SELECT n.id, n.due, m.series_id, m.occurrence_day, m.offset_days, m.event_id FROM journal_notes n JOIN journal_task_meta m ON m.note_id = n.id ORDER BY n.id').all();
  const before = snap();
  for (const id of [s, copy]) {
    const err = noRaw(() => T.setTaskMeta({ noteId: id, eventId: e.id, offsetDays: -10 }, ctx(db)));
    assert.ok(err instanceof Error, 'refused');
    assert.equal(err.code, 'E_TASK_REPEATS');
    assert.equal(err.message, 'A repeating duty is not tied to one show.');
  }
  assert.deepEqual(snap(), before, 'a refused call changes nothing');
  // The critic's X2 sequence goes on: the show moves earlier, the series generates again.
  noRaw(() => events.updateEvent({ id: e.id, allDay: true, startDay: '2026-10-08' }, ctx(db)));
  assert.deepEqual(T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-09-01', throughDay: '2026-10-31' }, ctx(db)).created, []);
  assert.deepEqual(openDays(db), ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']);
  assert.deepEqual(rootDups(db), []);
  // Linking a duty to a show WITHOUT an offset is still fine (no day change).
  assert.equal(noRaw(() => T.setTaskMeta({ noteId: copy, eventId: e.id }, ctx(db))).ok, true);
  assert.equal(dueOf(db, copy), '2026-10-19');
});

// N2/X2b: the same class through the rule path, which stays allowed: weekly -> event offset
// pins the series task onto a day a TICKED copy holds (that copy is re-keyed and kept), the
// show moves, the duty goes back to weekly. The ticked week must not come back open.
test('N2/X2b: a ticked week re-keyed by a series move is never brought back open by a regenerate', () => {
  const db = fresh();
  const e = show(db, '2026-10-22');
  const s = weeklyDuty(db); // Mon Oct 5 (series), 12, 19, 26
  const kept = taskOn(db, '2026-10-12', s);
  journal.updateNote({ accountId: 'a1', id: kept, patch: { done: true } });
  noRaw(() => T.setTaskMeta({ noteId: s, eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -10 } }, ctx(db)));
  assert.equal(dueOf(db, s), '2026-10-12', 'the series task sits on the ticked copy\'s day');
  assert.equal(metaOf(db, s).series_id, s, 'the series task keeps its own series');
  assert.equal(metaOf(db, kept).series_id, `${s}:${kept}`, 'the ticked copy is re-keyed, not lost');
  noRaw(() => events.updateEvent({ id: e.id, allDay: true, startDay: '2026-10-08' }, ctx(db)));
  assert.equal(dueOf(db, s), '2026-09-28', 'the series task followed the show');
  noRaw(() => T.setTaskMeta({ noteId: s, recurrence: { freq: 'weekly', byDay: 1 } }, ctx(db)));
  assert.equal(metaOf(db, s).offset_days, null, 'a weekly duty keeps no offset from its old rule');
  noRaw(() => T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-09-01', throughDay: '2026-10-31' }, ctx(db)));
  const oct12 = db.prepare("SELECT done_at IS NOT NULL AS done FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND due = '2026-10-12'").all().map((r) => r.done);
  assert.deepEqual(oct12, [1], 'Oct 12 is the ticked copy alone');
  assert.deepEqual(openDays(db), ['2026-10-05', '2026-10-19', '2026-10-26']);
  assert.deepEqual(rootDups(db), []);
  // The show moving again no longer touches a weekly duty.
  noRaw(() => events.updateEvent({ id: e.id, allDay: true, startDay: '2026-10-29' }, ctx(db)));
  assert.equal(dueOf(db, s), '2026-10-05');
});

test('M1: weekly changed to an event offset retires the old weekly copies', () => {
  const db = fresh();
  const e = show(db);
  const id = weeklyDuty(db);
  const ticked = taskOn(db, '2026-10-19', id);
  journal.updateNote({ accountId: 'a1', id: ticked, patch: { done: true } });
  noRaw(() => T.setTaskMeta({ noteId: id, eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -3 } }, ctx(db)));
  assert.deepEqual(openDays(db), ['2026-11-11']);
  assert.ok(db.prepare('SELECT done_at FROM journal_notes WHERE id = ?').get(ticked).done_at, 'a ticked copy is kept');
});

test('M1: monthly changed to an event offset, then to no repeat, leaves one open task', () => {
  const db = fresh();
  const e = show(db);
  const id = T.createFromTemplate({ templateId: 'builtin-assistant-monthly', accountId: 'a1', startDay: '2026-10-01' }, ctx(db)).id;
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2027-01-31' }, ctx(db));
  assert.equal(openDays(db).length, 4);
  noRaw(() => T.setTaskMeta({ noteId: id, eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -14 } }, ctx(db)));
  assert.deepEqual(openDays(db), ['2026-10-31']);
  noRaw(() => T.setTaskMeta({ noteId: id, recurrence: null }, ctx(db)));
  assert.deepEqual(openDays(db), ['2026-10-31']);
});

test('M1: weekly changed to no repeat retires the old copies from today on and keeps the hand-edited one', () => {
  const db = fresh();
  const id = weeklyDuty(db);
  const edited = taskOn(db, '2026-10-26', id);
  journal.updateNote({ accountId: 'a1', id: edited, patch: { due: '2026-10-27' } });
  noRaw(() => T.setTaskMeta({ noteId: id, recurrence: null }, ctx(db)));
  assert.deepEqual(openDays(db), ['2026-10-05', '2026-10-27']);
  assert.equal(metaOf(db, id).recurrence_json, null);
  assert.deepEqual(T.listOpenTasks({ accountId: 'a1' }, { db }).length, 2, 'nothing comes back on a list');
});

test('M2: a rule change on an overdue series keeps the overdue backlog and never re-pins into the past', () => {
  const db = fresh();
  const sept = { db, now: '2026-09-01T12:00:00.000Z' };
  const id = T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', startDay: '2026-09-01' }, sept).id;
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-09-01', throughDay: '2026-10-31' }, sept);
  assert.equal(dueOf(db, id), '2026-09-07');
  noRaw(() => T.setTaskMeta({ noteId: id, recurrence: { freq: 'monthly', byMonthDay: 15 } }, ctx(db))); // today Oct 1
  assert.equal(dueOf(db, id), '2026-10-15', 'the series task moves to the new rule\'s first day on or after today');
  assert.deepEqual(openDays(db), ['2026-09-14', '2026-09-21', '2026-09-28', '2026-10-15'], 'overdue copies stay; future weekly copies retire');
});

test('L1: random event moves, show changes, hand edits, lists, deletes and re-adds: no raw error, no lost task', () => {
  for (let s = 1; s <= 8; s += 1) {
    const db = fresh();
    let seed = s * 7919;
    const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
    const shows = [show(db, '2026-11-14', 'A'), show(db, '2026-11-21', 'B')];
    const ids = [weeklyDuty(db)];
    const tpls = ['builtin-show-flyer', 'builtin-show-rider'];
    for (let i = 0; i < 200; i += 1) {
      const live = db.prepare("SELECT id FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL ORDER BY id").all().map((r) => r.id);
      const pick = live.length ? live[rnd(live.length)] : null;
      const op = rnd(12);
      const e = shows[rnd(2)];
      const before = liveCount(db);
      let added = 0;
      const out = noRaw(() => {
        if (op === 0 && pick) return journal.deleteNote({ accountId: 'a1', id: pick });
        if (op === 1) { added = T.applyTemplatesToEvent({ eventId: e.id, templateIds: [tpls[rnd(2)]] }, ctx(db)).created.length; return null; }
        if (op === 2) { added = T.generateOccurrences({ seriesNoteId: ids[rnd(ids.length)], fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db)).created.length; return null; }
        if (op === 3) return T.setTaskMeta({ noteId: ids[rnd(ids.length)], recurrence: rnd(2) ? { freq: 'weekly', byDay: rnd(7) } : { freq: 'monthly', byMonthDay: 1 + rnd(31) } }, ctx(db));
        if (op === 4 && pick) return journal.updateNote({ accountId: 'a1', id: pick, patch: { done: !!rnd(2) } });
        if (op === 5) return events.updateEvent({ id: e.id, allDay: true, startDay: ['2026-11-14', '2026-11-21', '2026-11-28'][rnd(3)] }, ctx(db));
        if (op === 6 && pick) return T.setTaskMeta({ noteId: pick, eventId: e.id }, ctx(db));
        if (op === 7 && pick) return journal.updateNote({ accountId: 'a1', id: pick, patch: { due: ['2026-11-07', '2026-11-14', '2026-10-12'][rnd(3)] } });
        if (op === 8) return T.listOpenTasks({ accountId: 'a1' }, { db });
        if (op === 9 && pick) return T.setTaskMeta({ noteId: pick, eventId: e.id, offsetDays: -rnd(20) }, ctx(db));
        // A duty turned into a show task (pins onto a day a kept copy may hold), or ended.
        if (op === 10) return T.setTaskMeta({ noteId: ids[rnd(ids.length)], eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -rnd(14) } }, ctx(db));
        if (op === 11) return T.endSeries({ seriesNoteId: ids[rnd(ids.length)], untilDay: ['2026-10-20', '2026-12-31'][rnd(2)] }, ctx(db));
        return null;
      });
      const after = liveCount(db);
      const failed = out instanceof Error;
      // The model: only a delete or a rule change (retire) lowers the count; only an add raises it.
      if (failed) assert.equal(after, before, `seed ${s} step ${i}: a refused call changes nothing`);
      else if (op === 0 && pick) assert.equal(after, before - 1, `seed ${s} step ${i}: delete removes one`);
      else if (op === 1 || op === 2) assert.equal(after, before + added, `seed ${s} step ${i}: adds exactly what it says`);
      else if (op === 3 || op === 10) assert.ok(after <= before, `seed ${s} step ${i}: a rule change only retires`);
      else assert.equal(after, before, `seed ${s} step ${i}: op ${op} never adds or loses a task`);
      assert.deepEqual(rootDups(db), [], `seed ${s} step ${i} op ${op}: no two untouched open copies of one series on one day`);
    }
    assert.deepEqual(rootDups(db), [], `seed ${s}: no two untouched open copies of one repeating series on one day`);
    // After a list (self-heal), each template sits on each show at most once unflagged.
    T.listOpenTasks({ accountId: 'a1' }, { db });
    assert.deepEqual(db.prepare(`SELECT m.source_template_id, m.event_id, COUNT(*) c FROM journal_task_meta m JOIN journal_notes n ON n.id = m.note_id
                                  WHERE n.deleted_at IS NULL AND n.done_at IS NULL AND m.series_id LIKE 'tpl:%' AND m.flagged_at IS NULL
                                  GROUP BY 1, 2 HAVING c > 1`).all(), [], `seed ${s}: no unflagged duplicate on a show`);
  }
});

// Critic rev 2 fuzzer (X8), kept: 17 ops incl. merge/unmerge, cancel/uncancel, endSeries,
// offset and event moves. After every step: no raw SQLite error (from the op or a list),
// no done task deleted by anything but a delete, no same-series duplicate day.
test('X8: a wide random op mix never surfaces a raw error, never deletes a done task, never doubles a series day', () => {
  const RAW_X = /SQLITE|constraint failed|no such|syntax error|Cannot read|undefined/i;
  const msg = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.code || ''} ${e.message}`; } };
  const viol = [];
  for (let seed = 1; seed <= 12; seed += 1) {
    const db = fresh();
    let st = seed >>> 0;
    const R = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 2 ** 32; };
    const pick = (a) => a[Math.floor(R() * a.length)];
    const shows = [show(db, '2026-11-14', 'A'), show(db, '2026-11-21', 'B'), show(db, '2026-10-20', 'C')];
    const days = ['2026-10-05', '2026-10-12', '2026-10-20', '2026-11-03', '2026-11-14', '2026-11-21', '2026-12-01'];
    const series = [];
    for (let step = 0; step < 150; step += 1) {
      const live = db.prepare("SELECT id FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL").all();
      const any = live.length ? pick(live).id : null;
      const doneBefore = db.prepare("SELECT id FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NOT NULL").all().map((r) => r.id);
      const ops = [
        ['tpl', () => T.applyTemplatesToEvent({ eventId: pick(shows).id, templateIds: [pick(['builtin-show-flyer', 'builtin-show-rider'])] }, ctx(db))],
        ['series', () => series.push(T.createFromTemplate({ templateId: pick(['builtin-assistant-weekly', 'builtin-assistant-monthly']), accountId: 'a1', startDay: pick(days) }, ctx(db)).id)],
        ['gen', () => series.length && T.generateOccurrences({ seriesNoteId: pick(series), fromDay: '2026-09-20', throughDay: '2026-12-31' }, ctx(db))],
        ['rule', () => series.length && T.setTaskMeta({ noteId: pick(series), recurrence: pick([{ freq: 'weekly', byDay: Math.floor(R() * 7) }, { freq: 'monthly', byMonthDay: pick([1, 15, 31]) }, null]) }, ctx(db))],
        ['ruleOff', () => series.length && T.setTaskMeta({ noteId: pick(series), eventId: pick(shows).id, recurrence: { freq: 'event_offset', offsetDays: pick([-3, -7, 0]) } }, ctx(db))],
        ['evMove', () => events.updateEvent({ id: pick(shows).id, allDay: true, startDay: pick(days) }, ctx(db))],
        ['evId', () => any && T.setTaskMeta({ noteId: any, eventId: pick(shows).id }, ctx(db))],
        ['offset', () => any && T.setTaskMeta({ noteId: any, eventId: pick(shows).id, offsetDays: pick([-3, -10, 2]) }, ctx(db))],
        ['del', () => any && journal.deleteNote({ accountId: 'a1', id: any })],
        ['done', () => any && journal.updateNote({ accountId: 'a1', id: any, patch: { done: R() < 0.7 } })],
        ['hand', () => any && journal.updateNote({ accountId: 'a1', id: any, patch: { due: pick(days) } })],
        ['cancel', () => events.cancelEvent({ id: pick(shows).id }, ctx(db))],
        ['uncancel', () => events.uncancelEvent({ id: pick(shows).id }, ctx(db))],
        ['merge', () => { const [x, y] = [pick(shows), pick(shows)]; if (x.id !== y.id) events.mergeEvents({ keepId: x.id, dropId: y.id }, ctx(db)); }],
        ['unmerge', () => { const m = db.prepare('SELECT id FROM events WHERE merged_into IS NOT NULL').all(); if (m.length) events.unmergeEvents({ dropId: pick(m).id }, ctx(db)); }],
        ['end', () => series.length && T.endSeries({ seriesNoteId: pick(series), untilDay: pick(days) }, ctx(db))],
        ['list', () => { T.listOpenTasks({ accountId: 'a1' }, { db }); T.listEventTasks({ eventId: pick(shows).id }, { db }); }],
      ];
      const [name, fn] = pick(ops);
      const m = msg(fn);
      if (RAW_X.test(m)) viol.push(`${seed}/${step} ${name}: raw ${m}`);
      const lm = msg(() => T.listOpenTasks({ accountId: 'a1' }, { db }));
      if (lm !== 'ok') viol.push(`${seed}/${step} after ${name}: list ${lm}`);
      if (name !== 'del') {
        for (const id of doneBefore) {
          if (db.prepare('SELECT deleted_at FROM journal_notes WHERE id = ?').get(id).deleted_at) viol.push(`${seed}/${step} ${name} deleted a done task`);
        }
      }
      for (const k of rootDups(db)) viol.push(`${seed}/${step} ${name} dup ${k}`);
    }
  }
  assert.deepEqual(viol.slice(0, 10), []);
});

// ---------------------------------------------------------------- F-FI need

test('F-FI: removing an artist deletes the task facts of its notes, and nothing of another artist', () => {
  const db = fresh();
  const mine = T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', startDay: '2026-10-01' }, ctx(db)).id;
  T.generateOccurrences({ seriesNoteId: mine, fromDay: '2026-10-01', throughDay: '2026-10-31' }, ctx(db));
  journal.deleteNote({ accountId: 'a1', id: taskOn(db, '2026-10-12', mine) }); // a soft-deleted task's facts go too
  const theirs = T.createFromTemplate({ templateId: 'builtin-assistant-monthly', accountId: 'a2', startDay: '2026-10-01' }, ctx(db)).id;
  const metaOf = (acct) => db.prepare(`SELECT COUNT(*) AS n FROM journal_task_meta WHERE note_id IN (SELECT id FROM journal_notes WHERE account_id = ?)`).get(acct).n;
  assert.equal(metaOf('a1'), 4);
  const p = accounts.previewAccountRemoval({ accountId: 'a1' });
  assert.equal(p.tables.taskMeta, 4, 'the preview counts what the purge deletes');
  const res = accounts.purgeAccountData({ accountId: 'a1' });
  assert.equal(res.ok, true);
  assert.equal(res.taskMeta, 4);
  assert.equal(res.notes, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_task_meta WHERE note_id NOT IN (SELECT id FROM journal_notes)').get().n, 0, 'no orphan task facts');
  assert.equal(metaOf('a2'), 1);
  assert.ok(db.prepare('SELECT 1 FROM journal_task_meta WHERE note_id = ?').get(theirs));
  const idx = accounts.ACCOUNT_PURGE_PLAN.findIndex((s) => s.table === 'journal_task_meta');
  assert.ok(idx >= 0 && idx < accounts.ACCOUNT_PURGE_PLAN.findIndex((s) => s.table === 'journal_notes'), 'task facts go before the notes they name');
});

// ---------------------------------------------------------------- earlier F-TK critic highs, re-checked

test('re-check: undoing a merge never deletes a task, and a copy deleted while merged stays deleted', () => {
  const db = fresh();
  const a = show(db, '2026-11-14', 'Knuckleheads');
  const b = show(db, '2026-11-14', 'Knuckleheads (email)');
  const ta = T.applyTemplatesToEvent({ eventId: a.id, templateIds: ['builtin-show-flyer', 'builtin-show-rider'] }, { db, now: '2026-10-01T12:00:00.000Z' }).created;
  const tb = T.applyTemplatesToEvent({ eventId: b.id, templateIds: ['builtin-show-flyer', 'builtin-show-set-time'] }, { db, now: '2026-10-02T12:00:00.000Z' }).created;
  const before = liveCount(db);
  events.mergeEvents({ keepId: a.id, dropId: b.id }, ctx(db));
  assert.equal(liveCount(db), before, 'merging deletes nothing');
  const dup = T.listEventTasks({ eventId: a.id }, { db }).find((t) => t.flagReason === 'duplicate');
  assert.equal(dup.noteId, tb[0]);
  journal.deleteNote({ accountId: 'a1', id: dup.noteId }); // the owner clears the flagged duplicate
  noRaw(() => events.unmergeEvents({ dropId: b.id }, ctx(db)));
  assert.equal(liveCount(db), before - 1, 'undo deletes nothing and does not resurrect the deleted copy');
  assert.deepEqual(T.listEventTasks({ eventId: a.id }, { db }).map((t) => t.noteId).sort(), [...ta].sort());
  assert.deepEqual(T.listEventTasks({ eventId: b.id }, { db }).map((t) => t.noteId), [tb[1]]);
  assert.deepEqual(T.listFlaggedTasks({ accountId: 'a1' }, { db }), []);
  // B can take its flyer again with one click after the undo.
  assert.equal(noRaw(() => T.applyTemplatesToEvent({ eventId: b.id, templateIds: ['builtin-show-flyer'] }, ctx(db))).created.length, 1);
});

test('re-check: reconcile runs inside the events.js transaction (a failed reconcile rolls the event edit back)', () => {
  const db = fresh();
  const e = show(db);
  const id = T.applyTemplatesToEvent({ eventId: e.id, templateIds: ['builtin-show-flyer'] }, ctx(db)).created[0];
  const real = T.reconcileEventTasks;
  let sawTx = null;
  T.reconcileEventTasks = (args, c) => { sawTx = c.db.isTransaction; return real(args, c); };
  try {
    events.updateEvent({ id: e.id, allDay: true, startDay: '2026-11-21' }, ctx(db));
  } finally { T.reconcileEventTasks = real; }
  assert.equal(sawTx, true, 'reconcile is called while the event write is still open');
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due, '2026-11-18', 'the task moved in the same call');
  T.reconcileEventTasks = () => { throw new Error('reconcile failed'); };
  try {
    assert.throws(() => events.updateEvent({ id: e.id, allDay: true, startDay: '2026-12-05' }, ctx(db)), /reconcile failed/);
  } finally { T.reconcileEventTasks = real; }
  assert.equal(db.isTransaction, false);
  assert.equal(db.prepare('SELECT start_day FROM events WHERE id = ?').get(e.id).start_day, '2026-11-21', 'the event edit rolled back with it');
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due, '2026-11-18', 'the task never drifted from its show');
});

// FT-TASKS open medium: a repeat rule on a copy of a weekly duty started a parallel series
// (every week doubled), orphaned by a later rule change on the main duty. A copy belongs to
// its series: while the main duty is live and repeats, the rule is its alone.
const WK = { freq: 'weekly', byDay: 1 };
const snapAll = (db) => db.prepare('SELECT n.id, n.due, m.series_id, m.occurrence_day, m.recurrence_json, m.assignee_role FROM journal_notes n JOIN journal_task_meta m ON m.note_id = n.id ORDER BY n.id').all();
// No live task but the series task holds a rule of its own, and no day has two open tasks.
const noParallel = (db, root) => {
  assert.deepEqual(db.prepare(`SELECT n.id FROM journal_notes n JOIN journal_task_meta m ON m.note_id = n.id
    WHERE n.deleted_at IS NULL AND m.recurrence_json IS NOT NULL AND n.id <> ?`).all(root), [], 'no copy holds a rule');
  assert.deepEqual(db.prepare(`SELECT n.due, COUNT(*) c FROM journal_notes n WHERE n.kind = 'task' AND n.deleted_at IS NULL AND n.done_at IS NULL
    GROUP BY n.account_id, n.body, n.due HAVING c > 1`).all(), [], 'no day has two open copies');
};

test('copy of a weekly duty cannot take its own repeat rule; the main duty path still works', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  const copy = taskOn(db, '2026-10-19', s);
  const before = snapAll(db);
  const err = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'weekly', byDay: 3 } }, ctx(db)));
  assert.ok(err instanceof Error, 'refused');
  assert.equal(err.code, 'E_TASK_REPEATS');
  assert.deepEqual(snapAll(db), before, 'a refused call changes nothing');
  // A multi-field call is refused whole.
  const err2 = noRaw(() => T.setTaskMeta({ noteId: copy, assigneeRole: 'assistant', recurrence: { freq: 'weekly', byDay: 3 } }, ctx(db)));
  assert.equal(err2.code, 'E_TASK_REPEATS');
  assert.deepEqual(snapAll(db), before, 'the assignee did not slip through');
  // An event_offset rule on a copy is refused the same way.
  const ev = events.createEvent({ accountId: 'a1', title: 'Show', allDay: true, startDay: '2026-11-20' }, ctx(db));
  const err3 = noRaw(() => T.setTaskMeta({ noteId: copy, eventId: ev.id, recurrence: { freq: 'event_offset', offsetDays: -2 } }, ctx(db)));
  assert.equal(err3.code, 'E_TASK_REPEATS');
  // Other edits on a copy (no rule) are fine.
  assert.equal(noRaw(() => T.setTaskMeta({ noteId: copy, assigneeRole: 'assistant' }, ctx(db))).ok, true);
  // Posting the series' own rule back (a form that submits every field) is a no-op: the copy stays rule-less.
  assert.equal(noRaw(() => T.setTaskMeta({ noteId: copy, assigneeRole: 'assistant', recurrence: WK }, ctx(db))).ok, true);
  assert.equal(db.prepare('SELECT recurrence_json FROM journal_task_meta WHERE note_id = ?').get(copy).recurrence_json, null);
  // The main duty path: a rule change there still works, follows the new weekday, leaves no orphan.
  const r = noRaw(() => T.setTaskMeta({ noteId: s, recurrence: { freq: 'weekly', byDay: 3 } }, ctx(db)));
  assert.equal(r.ok, true);
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-11-15' }, ctx(db));
  assert.deepEqual(rootDups(db), []);
  noParallel(db, s);
  const openDays = db.prepare("SELECT due FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NULL AND id <> ? AND due > '2026-10-19'").all(s);
  assert.ok(openDays.length > 0 && openDays.every((d) => new Date(d.due + 'T00:00:00Z').getUTCDay() === 3), 'new copies follow the new weekday');
});

test('copy of a monthly duty is refused a rule too, also when re-keyed under its own key', () => {
  const db = fresh();
  const id = T.createFromTemplate({ templateId: 'builtin-assistant-weekly', accountId: 'a1', startDay: '2026-10-01' }, ctx(db)).id;
  T.setTaskMeta({ noteId: id, recurrence: { freq: 'monthly', byMonthDay: 12 } }, ctx(db));
  T.generateOccurrences({ seriesNoteId: id, fromDay: '2026-10-01', throughDay: '2027-03-31' }, ctx(db));
  const copy = db.prepare("SELECT n.id FROM journal_notes n JOIN journal_task_meta m ON m.note_id = n.id WHERE n.deleted_at IS NULL AND n.id <> ? AND m.series_id = ? LIMIT 1").get(id, id).id;
  const err = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'monthly', byMonthDay: 20 } }, ctx(db)));
  assert.equal(err.code, 'E_TASK_REPEATS');
  // Re-keyed copy (the owner kept it by hand-editing its day).
  const m = db.prepare('SELECT occurrence_day FROM journal_task_meta WHERE note_id = ?').get(copy);
  db.prepare('UPDATE journal_task_meta SET series_id = ? WHERE note_id = ?').run(`${id}:${copy}`, copy);
  assert.equal(m.occurrence_day != null, true);
  const err2 = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'monthly', byMonthDay: 20 } }, ctx(db)));
  assert.equal(err2.code, 'E_TASK_REPEATS');
  noParallel(db, id);
});

const dayDups = (db) => db.prepare(`SELECT n.due, COUNT(*) c FROM journal_notes n WHERE n.kind = 'task' AND n.deleted_at IS NULL AND n.done_at IS NULL
  GROUP BY n.account_id, n.body, n.due HAVING c > 1`).all();
const WK_ALL = { freq: 'weekly', byDay: 1 };

test('D1: main duty set to no repeat, a copy given a rule, main duty given the rule again: refused, never doubled', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  const copy = taskOn(db, '2026-10-19', s);
  journal.updateNote({ accountId: 'a1', id: copy, patch: { due: '2026-10-20' } });
  T.setTaskMeta({ noteId: s, recurrence: null }, ctx(db));
  const before = snapAll(db);
  const e = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: WK_ALL }, ctx(db)));
  assert.equal(e.code, 'E_TASK_REPEATS', 'the main duty is live: the rule goes there');
  assert.match(e.message, /main duty/);
  assert.deepEqual(snapAll(db), before);
  T.setTaskMeta({ noteId: s, recurrence: WK_ALL }, ctx(db));
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db));
  assert.deepEqual(dayDups(db), []);
  assert.deepEqual(rootDups(db), []);
});

test('D2: main duty deleted, a copy takes the rule: it is promoted, siblings follow it, no week is doubled', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db));
  const copy = taskOn(db, '2026-10-12', s);
  const sib = taskOn(db, '2026-10-19', s);
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: WK_ALL }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  assert.equal(db.prepare('SELECT series_id FROM journal_task_meta WHERE note_id = ?').get(copy).series_id, copy);
  assert.ok(db.prepare('SELECT series_id FROM journal_task_meta WHERE note_id = ?').get(sib).series_id.startsWith(copy), 'the sibling follows the new main duty');
  const g = noRaw(() => T.generateOccurrences({ seriesNoteId: copy, fromDay: '2026-10-12', throughDay: '2027-03-31' }, ctx(db)));
  assert.ok(!(g instanceof Error) && g.created.length > 0, 'it generates the weeks after the existing ones');
  assert.deepEqual(dayDups(db), [], 'no week doubled against the old copies');
  assert.deepEqual(rootDups(db), []);
  // A second sibling now refuses a rule: the promoted copy is a live repeating main duty.
  const sib2 = taskOn(db, '2026-10-26', copy);
  assert.equal(noRaw(() => T.setTaskMeta({ noteId: sib2, recurrence: { freq: 'weekly', byDay: 2 } }, ctx(db))).code, 'E_TASK_REPEATS');
  assert.deepEqual(dayDups(db), []);
});

test('D2b: promoting a copy with a DIFFERENT rule retires the old rule\'s open copies, keeps done ones', () => {
  const db = fresh();
  const s = weeklyDuty(db); // Mondays
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db));
  const copy = taskOn(db, '2026-10-12', s);
  const open1 = taskOn(db, '2026-10-19', s);
  const open2 = taskOn(db, '2026-10-26', s);
  const done = taskOn(db, '2026-11-02', s);
  journal.updateNote({ accountId: 'a1', id: done, patch: { done: true } });
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'weekly', byDay: 2 } }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  const live = (id) => db.prepare('SELECT deleted_at, done_at FROM journal_notes WHERE id = ?').get(id);
  assert.ok(live(open1).deleted_at, 'old-rule open copy is closed');
  assert.ok(live(open2).deleted_at, 'old-rule open copy is closed');
  const d = live(done);
  assert.ok(!d.deleted_at && d.done_at, 'the done copy is untouched');
  assert.ok(!live(copy).deleted_at, 'the promoted copy stays');
  T.generateOccurrences({ seriesNoteId: copy, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db));
  const open = db.prepare("SELECT due FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NULL AND due >= '2026-10-01' ORDER BY due").all();
  const weeks = open.map((x) => x.due);
  const wk = (d2) => { const t = new Date(`${d2}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const byWeek = {};
  for (const d2 of weeks) byWeek[wk(d2)] = (byWeek[wk(d2)] || 0) + 1;
  assert.ok(Object.values(byWeek).every((c) => c === 1), `one open task per week (${JSON.stringify(byWeek)})`);
  assert.deepEqual(dayDups(db), []);
  assert.ok(!weeks.includes('2026-10-12'), 'the promoted copy left the old rule\'s Monday');
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(copy).due, '2026-10-06', 'the promoted copy restarts the series on the new rule\'s first Tuesday from today');
});

test('D2c: promoting a copy to a monthly rule moves the copy to the 15th and closes the weekly copies', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db));
  const copy = taskOn(db, '2026-10-12', s);
  const open1 = taskOn(db, '2026-10-19', s);
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'monthly', byMonthDay: 15 } }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  assert.ok(db.prepare('SELECT deleted_at FROM journal_notes WHERE id = ?').get(open1).deleted_at, 'old weekly copy closed');
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(copy).due, '2026-10-15');
  assert.deepEqual(dayDups(db), []);
});

test('D2d: promoting a LATER copy with a different rule leaves one open task per week from today', () => {
  const db = fresh();
  const s = weeklyDuty(db); // Mondays
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db));
  const copy = taskOn(db, '2026-10-26', s);
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'weekly', byDay: 2 } }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  T.generateOccurrences({ seriesNoteId: copy, fromDay: '2026-10-01', throughDay: '2026-11-30' }, ctx(db));
  const weeks = db.prepare("SELECT due FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NULL AND due >= '2026-10-01' ORDER BY due").all().map((x) => x.due);
  const wk = (d2) => { const t = new Date(`${d2}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const byWeek = {};
  for (const d2 of weeks) byWeek[wk(d2)] = (byWeek[wk(d2)] || 0) + 1;
  for (const w of ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02']) assert.equal(byWeek[w], 1, `week of ${w} has one open task (${JSON.stringify(byWeek)})`);
  assert.ok(Object.values(byWeek).every((c) => c === 1), `one open task per week (${JSON.stringify(byWeek)})`);
  assert.deepEqual(dayDups(db), []);
});

test('D2e: promoting a LATER copy to an event-offset rule leaves only the event-day task open, done copies untouched', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  const s = weeklyDuty(db); // Mondays
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db));
  const done = taskOn(db, '2026-10-12', s);
  journal.updateNote({ accountId: 'a1', id: done, patch: { done: true } });
  const copy = taskOn(db, '2026-10-26', s);
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -2 } }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  const open = db.prepare("SELECT due FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NULL AND due >= '2026-10-01' ORDER BY due").all().map((x) => x.due);
  assert.deepEqual(open, ['2026-11-12'], 'only the event-day task is open');
  const d = db.prepare('SELECT deleted_at, done_at FROM journal_notes WHERE id = ?').get(done);
  assert.ok(!d.deleted_at && d.done_at, 'the done copy is untouched');
});

test('D2f: a HAND-EDITED later copy promoted to an event-offset rule closes the old Mondays from today (F4 remnant)', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  const s = weeklyDuty(db); // Mondays
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db));
  const done = taskOn(db, '2026-10-12', s);
  journal.updateNote({ accountId: 'a1', id: done, patch: { done: true } });
  const copy = taskOn(db, '2026-10-26', s);
  journal.updateNote({ accountId: 'a1', id: copy, patch: { due: '2026-10-27' } }); // hand-moved
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -2 } }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  const open = db.prepare("SELECT due FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NULL AND due >= '2026-10-01' ORDER BY due").all().map((x) => x.due);
  assert.deepEqual(open, ['2026-11-12'], 'only the event-day task is open; no old Monday before the copy\'s hand-edited day');
  const d = db.prepare('SELECT deleted_at, done_at FROM journal_notes WHERE id = ?').get(done);
  assert.ok(!d.deleted_at && d.done_at, 'the done copy is untouched');
  assert.deepEqual(dayDups(db), []);
});

test('D2g: a DONE later copy promoted to an event-offset rule closes the old Mondays from today, stays done', () => {
  const db = fresh();
  const e = show(db, '2026-11-14');
  const s = weeklyDuty(db); // Mondays
  T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db));
  const copy = taskOn(db, '2026-10-26', s);
  journal.updateNote({ accountId: 'a1', id: copy, patch: { done: true } });
  journal.deleteNote({ accountId: 'a1', id: s });
  const r = noRaw(() => T.setTaskMeta({ noteId: copy, eventId: e.id, recurrence: { freq: 'event_offset', offsetDays: -2 } }, ctx(db)));
  assert.ok(!(r instanceof Error), `accepted (${r && r.message})`);
  const open = db.prepare("SELECT due FROM journal_notes WHERE kind = 'task' AND deleted_at IS NULL AND done_at IS NULL AND due >= '2026-10-01' ORDER BY due").all().map((x) => x.due);
  assert.ok(open.every((d2) => new Date(`${d2}T00:00:00Z`).getUTCDay() !== 1), `no old-rule Monday left open (${JSON.stringify(open)})`);
  const c = db.prepare('SELECT deleted_at, done_at FROM journal_notes WHERE id = ?').get(copy);
  assert.ok(!c.deleted_at && c.done_at, 'the done copy stays done');
  assert.deepEqual(dayDups(db), []);
});

test('D2/R3: two kept copies of a rule-less main duty each take a rule: both refused, no parallel series', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  const c1 = taskOn(db, '2026-10-12', s);
  const c2 = taskOn(db, '2026-10-19', s);
  journal.updateNote({ accountId: 'a1', id: c1, patch: { due: '2026-10-13' } }); // hand-moved: kept when the rule goes
  journal.updateNote({ accountId: 'a1', id: c2, patch: { due: '2026-10-20' } });
  T.setTaskMeta({ noteId: s, recurrence: null }, ctx(db));
  for (const c of [c1, c2]) {
    assert.equal(noRaw(() => T.setTaskMeta({ noteId: c, recurrence: { freq: 'weekly', byDay: 2 } }, ctx(db))).code, 'E_TASK_REPEATS');
  }
  assert.deepEqual(dayDups(db), []);
});

test('D4: after the series ended, a copy rule is refused with a message that says so', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  const copy = taskOn(db, '2026-10-12', s);
  T.endSeries({ seriesNoteId: s, untilDay: '2026-09-30' }, ctx(db));
  const e = noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: { freq: 'weekly', byDay: 3 } }, ctx(db)));
  assert.equal(e.code, 'E_TASK_REPEATS');
  assert.match(e.message, /ended/);
});

test('generateOccurrences refuses a copy that carries its own rule (legacy row): no parallel series', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  const copy = taskOn(db, '2026-10-19', s);
  db.prepare('UPDATE journal_task_meta SET recurrence_json = ? WHERE note_id = ?').run(JSON.stringify(WK), copy);
  const before = snapAll(db);
  const err = noRaw(() => T.generateOccurrences({ seriesNoteId: copy, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db)));
  assert.equal(err.code, 'E_TASK_REPEATS');
  assert.deepEqual(snapAll(db), before);
  // Resending that rule on the copy stays a no-op.
  assert.equal(noRaw(() => T.setTaskMeta({ noteId: copy, recurrence: WK }, ctx(db))).ok, true);
});

test('rule churn on the main duty never doubles a week, and every copy refuses a rule at each step', () => {
  const db = fresh();
  const s = weeklyDuty(db);
  const rules = [{ freq: 'weekly', byDay: 2 }, { freq: 'weekly', byDay: 4 }, { freq: 'monthly', byMonthDay: 9 }, null, { freq: 'weekly', byDay: 5 }];
  for (const rule of rules) {
    T.setTaskMeta({ noteId: s, recurrence: rule }, ctx(db));
    if (rule) T.generateOccurrences({ seriesNoteId: s, fromDay: '2026-10-01', throughDay: '2026-12-31' }, ctx(db));
    for (const c of db.prepare("SELECT n.id, m.series_id FROM journal_notes n JOIN journal_task_meta m ON m.note_id = n.id WHERE n.deleted_at IS NULL AND n.id <> ?").all(s)) {
      if (!String(c.series_id).startsWith(s)) continue;
      if (!rule) continue; // main duty no longer repeats: copies may detach (covered above)
      const e = noRaw(() => T.setTaskMeta({ noteId: c.id, recurrence: { freq: 'weekly', byDay: 6 } }, ctx(db)));
      assert.equal(e.code, 'E_TASK_REPEATS');
    }
    assert.deepEqual(rootDups(db), []);
    noParallel(db, s);
  }
});
