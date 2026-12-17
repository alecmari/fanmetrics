'use strict';

// 1.7 events + calendar sync (066 / 068), revision 1: the critic's repros as
// permanent tests (F1-F12), the provider-row resolver on every Google row
// shape, a paged full read, un-merge, and a DST property sweep.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const ev = require('../electron/v2/write-models/events');
const cal = require('../electron/v2/write-models/calendar-sync');
const rm = require('../electron/v2/read-models/events-read-model');
const { loadEventCalendar } = require('../electron/v2/read-models/event-calendar-read-model');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-hard-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `h-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-10-01T00:00:00.000Z';
  for (const [id, name] of [['acc-mel', 'Elias'], ['acc-felix', 'Frost and Feathers']]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, t, t);
  }
  return db;
}
const NOW = '2026-10-01T15:00:00.000Z';
const C = (db) => ({ db, now: NOW });
const OCT = { from: '2026-10-01', to: '2026-10-31' };
const titles = (db, range = OCT) => rm.listEvents(range, { db }).events.map((v) => v.title).sort();
const source = (db, extra = {}) => cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel', ...extra }, C(db)).source;
const gig = (id, day, extra = {}) => ({
  id, status: 'confirmed', etag: `"${id}-1"`, summary: id, start: { dateTime: `${day}T20:00:00-05:00` }, end: { dateTime: `${day}T22:00:00-05:00` }, ...extra,
});
function addTask(db, eventId, offsetDays, due) {
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, pinned, created_at, updated_at, payload_json, kind, due)
              VALUES (?, 'acc-mel', 'artist', 'Send rider', 0, ?, ?, '{}', 'task', ?)`).run(`task-${eventId}`, NOW, NOW, due);
  db.prepare(`INSERT INTO journal_task_meta (note_id, event_id, offset_days, occurrence_day, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)`).run(`task-${eventId}`, eventId, offsetDays, due, NOW, NOW);
  return `task-${eventId}`;
}

// ---- F1 ----------------------------------------------------------------------
test('F1: re-marking a calendar personal (or re-mapping its artist) moves its events at once', () => {
  const db = freshDb();
  const src = source(db);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Vocal lesson', '2026-10-18')] }, C(db));
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.map((m) => m.label), ['Oct 18 · Vocal lesson show']);
  const r = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'personal', accountId: 'acc-felix' }, C(db));
  assert.equal(r.reprojected, 1);
  const again = cal.applyProviderEvents({ sourceId: src.id, items: [gig('Vocal lesson', '2026-10-18')] }, C(db));
  assert.equal(again.unchanged, 1, 'same etag: no re-read needed for the move');
  const row = db.prepare("SELECT layer, type, account_id FROM events WHERE source = 'google'").get();
  assert.deepEqual({ ...row }, { layer: 'personal', type: 'other', account_id: 'acc-felix' });
  for (const acc of ['acc-mel', 'acc-felix']) {
    assert.equal(rm.chartMarkers({ accountId: acc, ...OCT }, { db }).markers.length, 0);
    assert.equal(rm.nextUp({ accountId: acc, now: NOW }, { db }).event, null);
  }
  assert.equal(rm.listEvents(OCT, { db }).events[0].neverInReports, true);
  // Defence in depth: even a stale projection cannot leak a personal entry.
  db.prepare("UPDATE events SET layer = 'main', type = 'show' WHERE source = 'google'").run();
  assert.equal(rm.chartMarkers({ ...OCT }, { db }).markers.length, 0);
  assert.equal(rm.nextUp({ now: NOW }, { db }).event, null);
  assert.equal(rm.listEvents({ ...OCT, layers: ['main'] }, { db }).events.length, 0);
  // setSourceKind re-maps too, and back to shows puts it on the main layer again.
  cal.setSourceKind({ sourceId: src.id, kind: 'shows' }, C(db));
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-felix', ...OCT }, { db }).markers.map((m) => m.label), ['Oct 18 · Vocal lesson show']);
});

// ---- F2 ----------------------------------------------------------------------
test('F2: control characters in calendar text are cleaned, never drop the event', () => {
  const db = freshDb();
  const src = source(db);
  const r = cal.applyProviderEvents({ sourceId: src.id, items: [
    gig('ff', '2026-10-21', { summary: 'Show\u000Bat\u0007the Truman', description: 'line1\u000Bline2\fline3', location: 'The Truman\u000B, Kansas City' }),
  ] }, C(db));
  assert.deepEqual([r.inserted, r.skipped, r.errors], [1, 0, []]);
  const row = db.prepare("SELECT title, notes, venue FROM events WHERE source = 'google'").get();
  assert.equal(row.title, 'Show at the Truman');
  assert.equal(row.notes, 'line1\nline2\nline3');
  assert.equal(row.venue, 'The Truman');
  // Manual input stays strict.
  assert.throws(() => ev.createEvent({ title: 'x\u000By', localStart: '2026-10-01T10:00' }, C(db)), /invalid characters/);
});

// ---- F3 + resolver -----------------------------------------------------------
test('F3: a cancelled instance is found by id alone or by a UTC-form original start', () => {
  const db = freshDb();
  const src = source(db, { kind: 'press' });
  const inst = (day) => ({
    id: `radio_${day.replace(/-/g, '')}T140000Z`, recurringEventId: 'radio', status: 'confirmed', etag: `"${day}"`,
    summary: 'KC Radio weekly', start: { dateTime: `${day}T09:00:00-05:00`, timeZone: 'America/Chicago' },
    end: { dateTime: `${day}T10:00:00-05:00` }, originalStartTime: { dateTime: `${day}T09:00:00-05:00` },
  });
  cal.applyProviderEvents({ sourceId: src.id, items: ['2026-10-07', '2026-10-14', '2026-10-21'].map(inst) }, C(db));
  const raw = db.prepare('SELECT instance_id FROM calendar_raw_events ORDER BY instance_id').all().map((r) => r.instance_id);
  assert.deepEqual(raw, ['2026-10-07T14:00:00.000Z', '2026-10-14T14:00:00.000Z', '2026-10-21T14:00:00.000Z'], 'canonical UTC instance ids');
  // (a) Google only guarantees `id` on a deleted row.
  const a = cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'radio_20261014T140000Z', status: 'cancelled' }] }, C(db));
  assert.equal(a.cancelled, 1);
  // (b) the same instant written in UTC.
  const b = cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'x', recurringEventId: 'radio', status: 'cancelled', originalStartTime: { dateTime: '2026-10-07T14:00:00Z' } }] }, C(db));
  assert.equal(b.cancelled, 1);
  assert.deepEqual(rm.listEvents(OCT, { db }).events.map((v) => v.centralDay), ['2026-10-21']);
  assert.equal(db.prepare('SELECT count(*) AS c FROM calendar_raw_events').get().c, 3, 'no junk raw rows');
  // A deletion for a row never seen leaves nothing behind.
  cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'never-seen', status: 'cancelled' }] }, C(db));
  assert.equal(db.prepare('SELECT count(*) AS c FROM calendar_raw_events').get().c, 3);
});

test('resolveProviderRow places every Google row shape', () => {
  const db = freshDb();
  const src = source(db);
  cal.applyProviderEvents({ sourceId: src.id, items: [
    gig('single', '2026-10-05'),
    { id: 'wk_20261006T010000Z', recurringEventId: 'wk', status: 'confirmed', etag: '"w"', summary: 'Weekly', start: { dateTime: '2026-10-05T20:00:00-05:00' }, originalStartTime: { dateTime: '2026-10-05T20:00:00-05:00' } },
    { id: 'ad_20261010', recurringEventId: 'ad', status: 'confirmed', etag: '"a"', summary: 'All-day series', start: { date: '2026-10-10' }, end: { date: '2026-10-11' }, originalStartTime: { date: '2026-10-10' } },
  ] }, C(db));
  const R = (item) => { const r = cal.resolveProviderRow(src.id, item, { db }); return r && [r.providerEventId, r.instanceId, r.known]; };
  assert.deepEqual(R({ id: 'single' }), ['single', '', true], 'single event');
  assert.deepEqual(R({ id: 'brand-new' }), ['brand-new', '', false], 'new single event');
  assert.deepEqual(R({ id: 'wk_x', recurringEventId: 'wk', originalStartTime: { dateTime: '2026-10-06T01:00:00Z' } }), ['wk', '2026-10-06T01:00:00.000Z', true], 'instance, UTC start');
  assert.deepEqual(R({ id: 'wk_20261006T010000Z' }), ['wk', '2026-10-06T01:00:00.000Z', true], 'bare deleted instance by item id');
  assert.deepEqual(R({ id: 'ad_20261010', recurringEventId: 'ad' }), ['ad', '2026-10-10', true], 'all-day instance, no original start');
  assert.deepEqual(R({ id: 'ad_20261017', recurringEventId: 'ad' }), null, 'unknown instance with no start cannot be placed');
  assert.deepEqual(R({ id: 'wk_20261013T010000Z', recurringEventId: 'wk', originalStartTime: { dateTime: '2026-10-12T20:00:00-05:00' } }), ['wk', '2026-10-13T01:00:00.000Z', false], 'a new instance');
  assert.equal(R({ id: '' }), null);
  assert.equal(R(null), null);
  assert.equal(cal.canonicalInstance({ dateTime: '2026-10-05T20:00:00-05:00' }), '2026-10-06T01:00:00.000Z');
  assert.equal(cal.canonicalInstance({ date: '2026-10-10' }), '2026-10-10');
});

// ---- F4 ----------------------------------------------------------------------
test('F4: a paged full read only sweeps at the end, and an abandoned run sweeps nothing', () => {
  const db = freshDb();
  const src = source(db);
  const items = ['a', 'b', 'c'].map((id, i) => gig(id, `2026-10-1${i}`));
  // A manual event merged with calendar row "a": a page split must never cancel it.
  const keep = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'a (from email)', localStart: '2026-10-10T20:00' }, C(db)).event;
  let run = cal.beginFullSync({ sourceId: src.id }, C(db)).runId;
  cal.applyProviderEvents({ sourceId: src.id, runId: run, items: items.slice(0, 2) }, C(db));
  ev.mergeEvents({ keepId: keep.id, dropId: db.prepare("SELECT id FROM events WHERE title = 'a'").get().id }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, runId: run, items: items.slice(2) }, C(db));
  assert.equal(db.prepare('SELECT sync_token FROM calendar_sync_state WHERE source_id = ?').get(src.id).sync_token, null, 'no token mid-run');
  assert.equal(cal.finishFullSync({ sourceId: src.id, runId: run, nextSyncToken: 'tok1' }, C(db)).cancelled, 0);
  assert.deepEqual(titles(db), ['a (from email)', 'b', 'c']);
  assert.equal(db.prepare('SELECT sync_token FROM calendar_sync_state WHERE source_id = ?').get(src.id).sync_token, 'tok1');
  // An abandoned run (page 1 only, never finished) cancels nothing.
  run = cal.beginFullSync({ sourceId: src.id }, C(db)).runId;
  cal.applyProviderEvents({ sourceId: src.id, runId: run, items: [items[2]] }, C(db));
  assert.deepEqual(titles(db), ['a (from email)', 'b', 'c']);
  // A superseded run cannot finish.
  const run2 = cal.beginFullSync({ sourceId: src.id }, C(db)).runId;
  assert.throws(() => cal.finishFullSync({ sourceId: src.id, runId: run }, C(db)), /no longer current/);
  assert.throws(() => cal.applyProviderEvents({ sourceId: src.id, runId: run, items: [] }, C(db)), /no longer current/);
  // A finished run that really lacks "a" and "b" removes them (and the merged keeper follows).
  cal.applyProviderEvents({ sourceId: src.id, runId: run2, items: [items[2]] }, C(db));
  assert.equal(cal.finishFullSync({ sourceId: src.id, runId: run2 }, C(db)).cancelled, 2);
  assert.deepEqual(titles(db), ['c']);
  // fullSync on one call is the whole calendar; with a page token it is refused.
  assert.throws(() => cal.applyProviderEvents({ sourceId: src.id, items: [items[2]], fullSync: true, nextPageToken: 'p2' }, C(db)), /paged full read/);
});

test('F4: a malformed row in a full read does not sweep the event it already made', () => {
  const db = freshDb();
  const src = source(db);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('a', '2026-10-10'), gig('b', '2026-10-11')], fullSync: true }, C(db));
  const r = cal.applyProviderEvents({ sourceId: src.id, fullSync: true, items: [gig('a', '2026-10-10'), { ...gig('b', '2026-10-11'), etag: '"b-2"', start: {} }] }, C(db));
  assert.equal(r.skipped, 1);
  assert.equal(r.cancelled, 0);
  assert.deepEqual(titles(db), ['a', 'b']);
});

// ---- F5 ----------------------------------------------------------------------
test('F5: moving only the start keeps the length; an end is cleared only on request', () => {
  const db = freshDb();
  const e = ev.createEvent({ title: 'Set', localStart: '2026-10-18T20:00', localEnd: '2026-10-18T23:00' }, C(db)).event;
  const moved = ev.updateEvent({ id: e.id, localStart: '2026-10-18T21:00' }, C(db)).event;
  assert.equal(moved.ends_at, '2026-10-19T05:00:00.000Z', 'still three hours (midnight Central)');
  assert.equal(ev.updateEvent({ id: e.id, title: 'Set (late)' }, C(db)).event.ends_at, '2026-10-19T05:00:00.000Z');
  assert.equal(ev.updateEvent({ id: e.id, localEnd: null }, C(db)).event.ends_at, null);
  const fest = ev.createEvent({ title: 'A Fest', allDay: true, startDay: '2026-10-20', endDay: '2026-10-22' }, C(db)).event;
  const f2 = ev.updateEvent({ id: fest.id, startDay: '2026-10-21' }, C(db)).event;
  assert.deepEqual([f2.start_day, f2.end_day], ['2026-10-21', '2026-10-23']);
  assert.deepEqual(rm.listEvents({ from: '2026-10-23', to: '2026-10-23' }, { db }).events.map((v) => v.title), ['A Fest']);
  assert.equal(ev.updateEvent({ id: fest.id, endDay: null }, C(db)).event.end_day, null);
  // The schema refuses an end before the start even if JS is bypassed.
  assert.throws(() => db.prepare("UPDATE events SET ends_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(e.id), /CHECK/);
});

// ---- F6 ----------------------------------------------------------------------
test('F6: merge guards, idempotence, and writes to a merged-away id', () => {
  const db = freshDb();
  const show = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Truman', localStart: '2026-10-18T20:00' }, C(db)).event;
  const personal = ev.createEvent({ accountId: 'acc-mel', title: 'Truman (dinner)', layer: 'personal', localStart: '2026-10-18T18:00' }, C(db)).event;
  assert.throws(() => ev.mergeEvents({ keepId: personal.id, dropId: show.id }, C(db)), /cannot be merged/);
  const cancelled = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Truman', localStart: '2026-10-18T20:00' }, C(db)).event;
  ev.cancelEvent({ id: cancelled.id }, C(db));
  assert.throws(() => ev.mergeEvents({ keepId: cancelled.id, dropId: show.id }, C(db)), /cancelled/);
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.map((m) => m.label), ['Oct 18 · Truman show']);
  const dup = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Truman', localStart: '2026-10-18T20:00' }, C(db)).event;
  assert.equal(ev.mergeEvents({ keepId: show.id, dropId: dup.id }, C(db)).ok, true);
  assert.deepEqual(ev.mergeEvents({ keepId: show.id, dropId: dup.id }, C(db)), { ok: true, keepId: show.id, already: true });
  // A link / listing / edit sent with the old id lands on the kept event.
  assert.equal(ev.linkEvent({ eventId: dup.id, targetType: 'file', targetId: 'file-1' }, C(db)).eventId, show.id);
  ev.setListing({ eventId: dup.id, site: 'songkick' }, C(db));
  ev.updateEvent({ id: dup.id, venue: 'The Truman' }, C(db));
  const d = rm.getEvent({ id: dup.id }, { db }).event;
  assert.equal(d.id, show.id);
  assert.deepEqual(d.links.map((l) => l.targetId), ['file-1']);
  assert.equal(d.listings.find((l) => l.site === 'songkick').doneAt, NOW);
  assert.equal(d.venue, 'The Truman');
});

// ---- F7 ----------------------------------------------------------------------
test('F7: cancel, delete, move and merge reconcile event-linked tasks at once', () => {
  const db = freshDb();
  const a = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'A', venue: 'Truman', localStart: '2026-10-18T20:00' }, C(db)).event;
  const b = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'B', venue: 'Truman', localStart: '2026-10-18T20:00' }, C(db)).event;
  const task = addTask(db, b.id, -3, '2026-10-15');
  ev.mergeEvents({ keepId: a.id, dropId: b.id }, C(db));
  const meta = () => db.prepare('SELECT event_id, flagged_at, flag_reason FROM journal_task_meta WHERE note_id = ?').get(task);
  assert.equal(meta().event_id, a.id);
  assert.equal(meta().flagged_at, null);
  ev.updateEvent({ id: a.id, localStart: '2026-10-20T20:00' }, C(db));
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(task).due, '2026-10-17', 'offset task follows the move');
  ev.cancelEvent({ id: a.id }, C(db));
  assert.equal(meta().flag_reason, 'event_cancelled');
  ev.uncancelEvent({ id: a.id }, C(db));
  assert.equal(meta().flagged_at, null);
  ev.softDeleteEvent({ id: a.id }, C(db));
  assert.equal(meta().flag_reason, 'event_deleted');
  ev.restoreEvent({ id: a.id }, C(db));
  assert.equal(meta().flagged_at, null);
  // A calendar cancellation reaches the task too.
  const src = source(db);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('g', '2026-10-25')] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const t2 = addTask(db, g, -1, '2026-10-24');
  cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'g', status: 'cancelled' }] }, C(db));
  assert.equal(db.prepare('SELECT flag_reason FROM journal_task_meta WHERE note_id = ?').get(t2).flag_reason, 'event_cancelled');
});

// ---- merge move + chains + un-merge ------------------------------------------
test('merge moves file items and tasks, re-points chains, and un-merge puts everything back', () => {
  const db = freshDb();
  const mk = (title) => ev.createEvent({ accountId: 'acc-mel', type: 'show', title, localStart: '2026-10-18T20:00' }, C(db)).event;
  const a = mk('A');
  const b = mk('B');
  const c = mk('C');
  ev.updateEvent({ id: b.id, city: 'Kansas City' }, C(db));
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare("INSERT INTO file_items (id, file_sha, display_name, event_id, created_at, updated_at) VALUES ('fi1', 'sha', 'rider.pdf', ?, ?, ?)").run(b.id, NOW, NOW);
  db.exec('PRAGMA foreign_keys = ON');
  const task = addTask(db, b.id, -3, '2026-10-15');
  ev.linkEvent({ eventId: b.id, targetType: 'contact', targetId: 'ct-1' }, C(db));
  ev.linkEvent({ eventId: a.id, targetType: 'file', targetId: 'shared' }, C(db));
  ev.linkEvent({ eventId: b.id, targetType: 'file', targetId: 'shared' }, C(db));
  ev.setListing({ eventId: b.id, site: 'bandsintown' }, C(db));
  ev.mergeEvents({ keepId: a.id, dropId: b.id }, C(db));
  assert.equal(db.prepare('SELECT event_id FROM file_items').get().event_id, a.id);
  assert.equal(db.prepare('SELECT event_id FROM journal_task_meta').get().event_id, a.id);
  // Chain: A <- B, then C <- A: B now points straight at C.
  ev.mergeEvents({ keepId: c.id, dropId: a.id }, C(db));
  assert.equal(db.prepare('SELECT merged_into FROM events WHERE id = ?').get(b.id).merged_into, c.id);
  assert.equal(rm.getEvent({ id: b.id }, { db }).event.id, c.id);
  assert.equal(db.prepare('SELECT event_id FROM file_items').get().event_id, c.id);
  // Undo C <- A: A comes back with B still folded into it.
  ev.linkEvent({ eventId: c.id, targetType: 'file', targetId: 'after-merge' }, C(db));
  assert.equal(ev.unmergeEvents({ dropId: a.id }, C(db)).ok, true);
  assert.equal(db.prepare('SELECT merged_into FROM events WHERE id = ?').get(b.id).merged_into, a.id);
  const ga = rm.getEvent({ id: a.id }, { db }).event;
  assert.equal(ga.id, a.id);
  assert.deepEqual(ga.links.map((l) => `${l.targetType}:${l.targetId}`).sort(), ['contact:ct-1', 'file:shared']);
  assert.deepEqual(rm.getEvent({ id: c.id }, { db }).event.links.map((l) => l.targetId), ['after-merge'], 'added after the merge: stays');
  assert.equal(db.prepare('SELECT event_id FROM file_items').get().event_id, a.id);
  // Undo A <- B: B is its own event again with its own things.
  ev.unmergeEvents({ dropId: b.id }, C(db));
  const gb = rm.getEvent({ id: b.id }, { db }).event;
  assert.equal(gb.id, b.id);
  assert.deepEqual(gb.links.map((l) => `${l.targetType}:${l.targetId}`).sort(), ['contact:ct-1', 'file:shared']);
  assert.equal(gb.listings.find((l) => l.site === 'bandsintown').doneAt, NOW);
  const ga2 = rm.getEvent({ id: a.id }, { db }).event;
  assert.deepEqual(ga2.links.map((l) => `${l.targetType}:${l.targetId}`), ['file:shared'], 'A keeps the link it had before');
  assert.equal(ga2.listings.find((l) => l.site === 'bandsintown').doneAt, null);
  assert.equal(ga2.city, null, 'the field the merge filled is emptied again');
  assert.equal(db.prepare('SELECT event_id FROM file_items').get().event_id, b.id);
  assert.equal(db.prepare('SELECT event_id FROM journal_task_meta WHERE note_id = ?').get(task).event_id, b.id);
  assert.deepEqual(titles(db), ['A', 'B', 'C']);
  assert.throws(() => ev.unmergeEvents({ dropId: b.id }, C(db)), /not merged/);
});

// ---- F9 / F10 / F11 / F12 ----------------------------------------------------
test('F9: a timed multi-day event shows on every Central day it covers', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-mel', type: 'campaign', title: 'Tour', localStart: '2026-10-10T09:00', localEnd: '2026-10-14T09:00' }, C(db));
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Late set', localStart: '2026-10-20T23:00', localEnd: '2026-10-21T00:00' }, C(db));
  assert.deepEqual(titles(db, { from: '2026-10-12', to: '2026-10-12' }), ['Tour']);
  assert.deepEqual(titles(db, { from: '2026-10-21', to: '2026-10-21' }), [], 'ending at midnight is not the next day');
  const grid = loadEventCalendar(OCT, { db });
  assert.deepEqual(Object.keys(grid.days).filter((d) => grid.days[d].events.some((e) => e.title === 'Tour')).sort(),
    ['2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14']);
});

test('F10: a Google row without timeZone uses its calendar\'s zone for the local line', () => {
  const db = freshDb();
  const src = source(db, { calendarId: 'uk@group', timeZone: 'Europe/London', accountId: 'acc-felix' });
  cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'lon', status: 'confirmed', etag: '"1"', summary: 'Jazz Cafe', start: { dateTime: '2026-10-20T20:00:00+01:00' } }] }, C(db));
  const [v] = rm.listEvents({ from: '2026-10-20', to: '2026-10-20' }, { db }).events;
  assert.equal(v.tz, 'Europe/London');
  assert.equal(v.local.time, '20:00');
  assert.throws(() => source(db, { calendarId: 'bad@group', timeZone: 'Mars/Olympus' }), /time zone/);
});

test('F11: the owner\'s edits to a calendar event survive the next read; time still follows the calendar', () => {
  const db = freshDb();
  const src = source(db);
  const item = gig('Jazz Cafe', '2026-10-20');
  cal.applyProviderEvents({ sourceId: src.id, items: [item] }, C(db));
  const id = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  ev.updateEvent({ id, type: 'radio_tv_sync', title: 'Owner title' }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, items: [{ ...item, etag: '"2"', summary: 'Jazz Cafe (moved)', start: { dateTime: '2026-10-21T20:00:00-05:00' }, end: { dateTime: '2026-10-21T22:00:00-05:00' } }] }, C(db));
  const row = db.prepare('SELECT type, title, central_day FROM events WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { type: 'radio_tv_sync', title: 'Owner title', central_day: '2026-10-21' });
  cal.setSourceKind({ sourceId: src.id, kind: 'press' }, C(db));
  assert.equal(db.prepare('SELECT type FROM events WHERE id = ?').get(id).type, 'radio_tv_sync', 'a re-kind keeps the owner\'s type');
});

test('F12: bad clock value, unticked duplicates, nothing throws', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Truman', localStart: '2099-10-18T20:00' }, C(db));
  assert.equal(rm.nextUp({ now: 'garbage' }, { db }).event.title, 'Truman');
  const src = source(db);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(db));
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  const r = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db));
  assert.equal(r.candidates.length, 0, 'a hidden calendar row is never offered as a duplicate');
});

// ---- replay: the documented Google row shapes in one month --------------------
test('replay: a month of Google rows (moved, cancelled, deleted series, all-day span, London) lands as expected', () => {
  const db = freshDb();
  const src = source(db, { timeZone: 'America/Chicago' });
  const wk = (day, extra = {}) => ({
    id: `wk_${day.replace(/-/g, '')}T010000Z`, recurringEventId: 'wk', status: 'confirmed', etag: `"wk${day}"`, summary: 'Residency',
    start: { dateTime: `${day}T20:00:00-05:00`, timeZone: 'America/Chicago' }, end: { dateTime: `${day}T23:00:00-05:00`, timeZone: 'America/Chicago' },
    originalStartTime: { dateTime: `${day}T20:00:00-05:00`, timeZone: 'America/Chicago' }, ...extra,
  });
  const page1 = [
    { id: 'master', status: 'confirmed', etag: '"m"', summary: 'Residency', recurrence: ['RRULE:FREQ=WEEKLY'], start: { dateTime: '2026-10-05T20:00:00-05:00' } },
    wk('2026-10-05'), wk('2026-10-12'),
    { id: 'fest', status: 'confirmed', etag: '"f"', summary: 'Boulevardia', start: { date: '2026-10-23' }, end: { date: '2026-10-26' } },
  ];
  const page2 = [
    wk('2026-10-19'),
    { id: 'lon', status: 'tentative', etag: '"l"', summary: 'Jazz Cafe', location: 'The Jazz Cafe, 5 Parkway, London NW1 7PG, UK', start: { dateTime: '2026-10-28T20:00:00Z', timeZone: 'Europe/London' } },
    { id: 'gone', status: 'confirmed', etag: '"g"', summary: 'Old gig', start: { dateTime: '2026-10-30T20:00:00-05:00' } },
  ];
  const run = cal.beginFullSync({ sourceId: src.id }, C(db)).runId;
  cal.applyProviderEvents({ sourceId: src.id, runId: run, items: page1 }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, runId: run, items: page2 }, C(db));
  cal.finishFullSync({ sourceId: src.id, runId: run, nextSyncToken: 't1' }, C(db));
  assert.deepEqual(titles(db), ['Boulevardia', 'Jazz Cafe', 'Old gig', 'Residency', 'Residency', 'Residency']);
  // Incremental: one instance moved a day (an exception), one cancelled bare, a single event deleted.
  cal.applyProviderEvents({ sourceId: src.id, nextSyncToken: 't2', items: [
    wk('2026-10-12', { etag: '"moved"', start: { dateTime: '2026-10-13T20:00:00-05:00' }, end: { dateTime: '2026-10-13T23:00:00-05:00' } }),
    { id: 'wk_20261020T010000Z', status: 'cancelled' },
    { id: 'gone', status: 'cancelled' },
  ] }, C(db));
  const v = rm.listEvents(OCT, { db }).events;
  assert.deepEqual(v.filter((x) => x.title === 'Residency').map((x) => x.centralDay), ['2026-10-05', '2026-10-13']);
  assert.equal(v.find((x) => x.title === 'Jazz Cafe').local.label.endsWith('local'), true);
  assert.equal(v.find((x) => x.title === 'Jazz Cafe').venue, 'The Jazz Cafe');
  const grid = loadEventCalendar(OCT, { db });
  assert.deepEqual(['2026-10-23', '2026-10-24', '2026-10-25'].map((d) => grid.days[d].events.length), [1, 1, 1]);
  assert.equal((grid.days['2026-10-26'] || { events: [] }).events.length, 0, 'Google end date is exclusive');
  // The whole series deleted.
  cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'wk', status: 'cancelled' }] }, C(db));
  assert.deepEqual(titles(db), ['Boulevardia', 'Jazz Cafe']);
});

// ---- DST property sweep -------------------------------------------------------
test('DST sweep: every 2026 day x 4 zones x 4 wall times round-trips (gaps move forward by the gap)', () => {
  const zones = ['America/Chicago', 'Europe/London', 'Australia/Lord_Howe', 'Asia/Kolkata'];
  const times = ['00:00', '01:30', '02:30', '21:00'];
  let gaps = 0;
  for (let d = new Date(Date.UTC(2026, 0, 1)); d.getUTCFullYear() === 2026; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    for (const tz of zones) {
      for (const t of times) {
        const wall = `${day}T${t}`;
        const iso = ev.wallToUtc(wall, tz);
        const back = ev.localParts(iso, tz);
        const want = Date.parse(`${wall}:00Z`);
        const shift = back.wallMs - want;
        if (shift !== 0) {
          gaps += 1;
          assert.ok(shift === 3600e3 || shift === 1800e3, `${wall} ${tz}: moved ${shift / 60e3} min`);
        }
        assert.equal(ev.localDay(iso, 'America/Chicago'), ev.localParts(iso, 'America/Chicago').day);
      }
    }
  }
  // Only Chicago 02:30 on Mar 8 and London 01:30 on Mar 29 fall in a gap (Lord Howe's
  // Oct 4 gap is 02:00-02:30, checked with 02:15 below; Kolkata has none).
  assert.equal(gaps, 2);
  assert.equal(ev.wallToUtc('2026-03-08T02:30', 'America/Chicago'), '2026-03-08T08:30:00.000Z', 'spring-forward gap -> 3:30 CDT');
  const db = freshDb();
  for (const [wall, tz] of [['2026-03-08T02:30', 'America/Chicago'], ['2026-11-01T01:30', 'America/Chicago'], ['2026-03-29T01:30', 'Europe/London'], ['2026-10-04T02:15', 'Australia/Lord_Howe']]) {
    const e = ev.createEvent({ title: wall, localStart: wall, tz }, C(db)).event;
    assert.equal(e.central_day, ev.localDay(e.starts_at, 'America/Chicago'));
    assert.equal(e.start_day, ev.localDay(e.starts_at, tz));
  }
});
