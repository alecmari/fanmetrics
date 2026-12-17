'use strict';

// 1.7 events + calendar: the backend gaps an alignment critic found between
// the 2026-10-01 calendar / event-sheet mocks and the data layer (BG1-BG14).
// Each test is one gap's repro, kept as a permanent pin.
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
const T = require('../electron/v2/write-models/tasks-recurrence');
const rm = require('../electron/v2/read-models/events-read-model');
const { loadEventCalendar, dayPosts, calendarStatus } = require('../electron/v2/read-models/event-calendar-read-model');
const { makeArtistFor, explainArtist } = require('../electron/calendar/artist-rules');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-align-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `a-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-10-01T00:00:00.000Z';
  for (const [id, name] of [['acc-mel', 'Elias'], ['acc-delia', 'Delia Marsh']]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, t, t);
  }
  return db;
}
const NOW = '2026-10-01T15:00:00.000Z';
const C = (db, now = NOW) => ({ db, now });
const OCT = { from: '2026-10-01', to: '2026-10-31' };
const BOSS = { accountEmail: 'boss@example.com' };
const gig = (id, day, extra = {}) => ({
  id, status: 'confirmed', etag: `"${id}-1"`, summary: id, start: { dateTime: `${day}T20:00:00-05:00` }, end: { dateTime: `${day}T22:00:00-05:00` }, ...extra,
});
const row = (db, id) => db.prepare('SELECT * FROM events WHERE id = ?').get(id);

// A Google show (notes 'load in 6') and the same show by email (notes 'rider attached').
function googlePlusEmail(db) {
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', displayName: 'Shows', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', {
    location: 'Knuckleheads, Kansas City', description: 'load in 6', htmlLink: 'https://calendar.google.com/event?eid=abc',
  })] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-1', title: 'Knuckleheads w/ Elias (email)', type: 'show', accountId: 'acc-mel',
    notes: 'rider attached', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  return { src, g, e };
}

// ---- BG1 ----------------------------------------------------------------------
test('BG1: a picked title survives the next Google read and is restored by undo; notes are combined, never lost', () => {
  const db = freshDb();
  const { src, g, e } = googlePlusEmail(db);
  assert.throws(() => ev.mergeEvents({ keepId: g, dropId: e, picks: { time: 'drop' } }, C(db)), (err) => err.code === 'E_PROVIDER_TIME');
  assert.throws(() => ev.mergeEvents({ keepId: g, dropId: e, picks: { colour: 'drop' } }, C(db)), /merge choice/);
  ev.mergeEvents({ keepId: g, dropId: e, picks: { title: 'drop', venue: 'keep' } }, C(db));
  assert.equal(row(db, g).title, 'Knuckleheads w/ Elias (email)');
  assert.deepEqual(JSON.parse(row(db, g).owner_fields), ['title']);
  // The next incremental read (Google edited the event) keeps his pick.
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', { etag: '"2"', description: 'load in 6:30' })] }, C(db));
  const detail = rm.getEvent({ id: g }, { db }).event;
  assert.equal(detail.title, 'Knuckleheads w/ Elias (email)');
  assert.equal(detail.notes, 'load in 6:30');
  assert.deepEqual(detail.mergedNotes.map((m) => [m.eventId, m.source, m.notes]), [[e, 'email', 'rider attached']]);
  // Undo: Google's title is back and no longer pinned, so Google owns it again.
  ev.unmergeEvents({ dropId: e }, C(db));
  assert.equal(row(db, g).title, 'Elias @ Knuckleheads');
  assert.equal(row(db, g).owner_fields, null);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads (late)', '2026-10-18', { id: 'Elias @ Knuckleheads', etag: '"3"' })] }, C(db));
  assert.equal(row(db, g).title, 'Elias @ Knuckleheads (late)');
});

test('BG1: a time pick between two non-Google rows moves the kept event and undo moves it back', () => {
  const db = freshDb();
  const k = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'recordBar', venue: 'recordBar', localStart: '2026-10-20T20:00' }, C(db)).event;
  const d = ev.upsertFromProvider({ source: 'email', sourceRef: 'm-2', accountId: 'acc-mel', type: 'show', title: 'recordBar', venue: 'recordBar',
    localStart: '2026-10-20T21:30' }, C(db)).event;
  ev.mergeEvents({ keepId: k.id, dropId: d.id, picks: { time: 'drop', city: 'drop' } }, C(db));
  assert.equal(row(db, k.id).starts_at, d.starts_at);
  assert.equal(row(db, k.id).owner_fields, null, 'a manual row has no provider to pin against');
  ev.unmergeEvents({ dropId: d.id }, C(db));
  assert.equal(row(db, k.id).starts_at, k.starts_at);
});

// ---- BG2 ----------------------------------------------------------------------
test('BG2: getEvent shows Google\'s own title and notes after the owner renamed it and wrote his own notes', () => {
  const db = freshDb();
  const { g } = googlePlusEmail(db);
  ev.updateEvent({ id: g, title: 'Knuckleheads (Elias)', notes: 'my notes' }, C(db));
  const d = rm.getEvent({ id: g }, { db }).event;
  assert.equal(d.title, 'Knuckleheads (Elias)');
  assert.equal(d.notes, 'my notes');
  assert.equal(d.provider.title, 'Elias @ Knuckleheads');
  assert.equal(d.provider.notes, 'load in 6');
  assert.equal(d.provider.calendarName, 'Shows');
  assert.equal(d.provider.kind, 'shows');
  assert.equal(d.provider.htmlLink, 'https://calendar.google.com/event?eid=abc');
  assert.equal(d.provider.readAt, NOW);
  assert.deepEqual(d.provider.ownerFields, ['notes', 'title']);
  assert.equal(rm.getEvent({ id: ev.createEvent({ type: 'other', title: 'x', localStart: '2026-10-02T10:00' }, C(db)).event.id }, { db }).event.provider, null);
});

test('BG2: an oversized invite keeps its htmlLink and its (shortened) description', () => {
  const big = {
    ...gig('Fest', '2026-10-18'), htmlLink: 'https://calendar.google.com/x', description: 'd'.repeat(20000),
    attendees: Array.from({ length: 1500 }, (_, i) => ({ email: `p${i}@example.com`, displayName: `Person ${i}` })),
    conferenceData: { notes: 'c'.repeat(90000) },
  };
  const p = JSON.parse(cal.payloadJson(big));
  assert.equal(p.htmlLink, 'https://calendar.google.com/x');
  assert.ok(typeof p.description === 'string' && p.description.length >= 8000);
  const core = JSON.parse(cal.payloadJson({ ...big, summary: 's'.repeat(120000) }));
  assert.equal(core.htmlLink, 'https://calendar.google.com/x');
  assert.equal(core.description.length, 8000);
});

// ---- BG3 ----------------------------------------------------------------------
test('BG3: tasks applied and listed through a stand-in id reach the merged group', () => {
  const db = freshDb();
  const { src, g, e } = googlePlusEmail(db);
  ev.mergeEvents({ keepId: g, dropId: e }, C(db));
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  const shown = rm.listEvents(OCT, { db }).events[0];
  assert.deepEqual([shown.id, shown.groupId], [e, g], 'the group is shown through the emailed row');
  const r = T.applyTemplatesToEvent({ eventId: shown.id, templateIds: ['builtin-show-rider'] }, C(db));
  assert.equal(r.created.length, 1);
  assert.equal(T.listEventTasks({ eventId: shown.id }, C(db)).length, 1);
  assert.equal(T.listEventTasks({ eventId: g }, C(db)).length, 1);
  assert.equal(db.prepare('SELECT event_id FROM journal_task_meta').get().event_id, g);
  const note = db.prepare("INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, payload_json, kind) VALUES ('n1', 'acc-mel', 'artist', NULL, 'Call venue', 0, ?, ?, '{}', 'task')");
  note.run(NOW, NOW);
  assert.equal(T.setTaskMeta({ noteId: 'n1', eventId: shown.id }, C(db)).meta.event_id, g);
  assert.equal(ev.resolveEventId(db, e), g);
});

// ---- BG4 ----------------------------------------------------------------------
test('BG4: calendarStatus and layers[].connected tell "not connected" from 0', () => {
  const db = freshDb();
  let st = calendarStatus({ db });
  assert.deepEqual([st.available, st.connected, st.needsReauth, st.kindsTicked, st.lastReadAt], [true, false, false, [], null]);
  const conn = (grid, key) => grid.layers.find((l) => l.key === key).connected;
  let grid = loadEventCalendar(OCT, { db });
  assert.deepEqual(['shows', 'press', 'travel', 'releases', 'posts'].map((k) => conn(grid, k)), [false, false, false, true, true]);
  // A manual show connects the shows layer.
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'recordBar', localStart: '2026-10-20T20:00' }, C(db));
  assert.equal(conn(loadEventCalendar(OCT, { db }), 'shows'), true);
  const travel = cal.upsertSource({ ...BOSS, calendarId: 'travel@group', displayName: 'Travel', kind: 'travel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: travel.id, items: [] }, C(db, '2026-10-01T16:00:00.000Z'));
  cal.recordSyncError({ sourceId: travel.id, error: 'invalid_grant', needsReauth: true }, C(db));
  st = calendarStatus({ db });
  assert.deepEqual([st.connected, st.needsReauth, st.kindsTicked, st.lastReadAt], [true, true, ['travel'], '2026-10-01T16:00:00.000Z']);
  assert.deepEqual(st.sources.map((s) => [s.displayName, s.kind, s.enabled, s.needsReauth, s.lastError]), [['Travel', 'travel', true, true, 'invalid_grant']]);
  grid = loadEventCalendar(OCT, { db });
  assert.equal(conn(grid, 'travel'), true);
  cal.setSourceEnabled({ sourceId: travel.id, enabled: false }, C(db));
  assert.equal(calendarStatus({ db }).needsReauth, false, 'an unticked calendar never asks for a sign-in');
  assert.equal(conn(loadEventCalendar(OCT, { db }), 'travel'), false);
});

// ---- BG5 / BG6 / BG7 ----------------------------------------------------------
function releasesFixture(db) {
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, created_at, updated_at)
                          VALUES (?, 'acc-mel', ?, 'single', ?, ?, ?, ?)`);
  rel.run('rel-1', 'Night Drive', '2026-10-09', 'nd', NOW, NOW);
  rel.run('rel-2', 'Static', '2026-10-23', 'st', NOW, NOW);
  rel.run('rel-0', 'Before', '2026-09-29', 'bf', NOW, NOW);
  const win = db.prepare(`INSERT INTO release_windows (id, account_id, release_ref, release_title, start_day, end_day, created_at, updated_at)
                          VALUES (?, 'acc-mel', ?, ?, ?, ?, ?, ?)`);
  win.run('w-1', 'rel-1', 'Night Drive', '2026-09-20', '2026-10-18', NOW, NOW);
  win.run('w-2', 'rel-2', 'Static', '2026-10-16', '2026-11-12', NOW, NOW);
  ev.createEvent({ accountId: 'acc-mel', type: 'release_milestone', title: 'Pre-save opens', allDay: true, startDay: '2026-10-12', milestone: 'presave_opens' }, C(db));
}

test('BG5: "releases out this month" counts release days only; windows and milestones are detail', () => {
  const db = freshDb();
  releasesFixture(db);
  const r = loadEventCalendar(OCT, { db }).layers.find((l) => l.key === 'releases');
  assert.equal(r.count, 2);
  assert.deepEqual(r.detail, { windows: 2, milestones: 1 });
});

test('BG6: windows come once at the top level with clipping and their release day; a clipped edge is "continues"', () => {
  const db = freshDb();
  releasesFixture(db);
  const grid = loadEventCalendar(OCT, { db });
  assert.deepEqual(grid.windows.map((w) => [w.id, w.startDay, w.endDay, w.clippedStart, w.clippedEnd, w.releaseDay]),
    [['w-1', '2026-09-20', '2026-10-18', true, false, '2026-10-09'], ['w-2', '2026-10-16', '2026-11-12', false, true, '2026-10-23']]);
  assert.deepEqual(grid.days['2026-10-01'].windows.map((w) => [w.id, w.edge]), [['w-1', 'continues']]);
  assert.deepEqual(grid.days['2026-10-18'].windows.map((w) => [w.id, w.edge]), [['w-1', 'end']]);
  assert.deepEqual(grid.days['2026-10-16'].windows.map((w) => [w.id, w.edge]), [['w-2', 'start']]);
  assert.deepEqual(grid.days['2026-10-31'].windows.map((w) => [w.id, w.edge]), [['w-2', 'continues']]);
});

test('BG7: one call draws the 6-week grid and counts only the month', () => {
  const db = freshDb();
  releasesFixture(db);
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Early', localStart: '2026-09-30T20:00' }, C(db));
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Mid', localStart: '2026-10-15T20:00' }, C(db));
  const grid = loadEventCalendar({ from: '2026-09-27', to: '2026-11-07', countFrom: '2026-10-01', countTo: '2026-10-31' }, { db });
  assert.equal(grid.days['2026-09-29'].releases.length, 1, 'the grid still draws September\'s release');
  assert.equal(grid.days['2026-09-30'].events.length, 1);
  assert.equal(grid.layers.find((l) => l.key === 'releases').count, 2);
  assert.equal(grid.layers.find((l) => l.key === 'shows').count, 1);
  assert.deepEqual([grid.countFrom, grid.countTo], ['2026-10-01', '2026-10-31']);
  assert.equal(loadEventCalendar({ ...OCT, countFrom: '2026-10-31', countTo: '2026-10-01' }, { db }).error, 'bad-count-range');
});

// ---- BG8 ----------------------------------------------------------------------
test('BG8: dayPosts lists one Central day\'s posts, oldest first, never one after now', () => {
  const db = freshDb();
  const post = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, payload_json)
                           VALUES (?, 'instagram', 'instagram', ?, ?, ?, ?, ?, ?)`);
  post.run('acc-mel', 'p1', 'c1', 'Late one\nsecond line', '2026-10-10T03:30:00.000Z', NOW, '{"cover":"https://cdn.example/p1.jpg"}'); // 10:30 pm Oct 9 Central
  post.run('acc-mel', 'p2', 'c2', 'Morning', '2026-10-09T14:00:00.000Z', NOW, '{}');
  post.run('acc-delia', 'p3', 'c3', 'Next day', '2026-10-10T15:00:00.000Z', NOW, '{}');
  const r = dayPosts({ day: '2026-10-09' }, { db, now: '2026-10-20T00:00:00.000Z' });
  assert.deepEqual(r.posts.map((p) => [p.firstLine, p.centralTime, p.platform]), [['Morning', '9:00 AM', 'instagram'], ['Late one', '10:30 PM', 'instagram']]);
  assert.equal(r.posts[1].coverUrl, 'https://cdn.example/p1.jpg');
  assert.equal(r.more, false);
  assert.deepEqual(dayPosts({ day: '2026-10-09' }, { db, now: '2026-10-09T20:00:00.000Z' }).posts.map((p) => p.firstLine), ['Morning']);
  assert.equal(dayPosts({ day: '2026-10-10', accountIds: ['acc-mel'] }, { db, now: '2026-10-20T00:00:00.000Z' }).posts.length, 0);
});

// ---- BG9 ----------------------------------------------------------------------
test('BG9: billed-as and the milestone kind are stored, shown and carried through a merge', () => {
  const db = freshDb();
  const a = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Frost and Feathers at recordBar', venue: 'recordBar',
    billedAs: 'Frost and Feathers', localStart: '2026-10-20T20:00' }, C(db)).event;
  assert.equal(rm.getEvent({ id: a.id }, { db }).event.billedAs, 'Frost and Feathers');
  assert.throws(() => ev.createEvent({ type: 'release_milestone', title: 'x', allDay: true, startDay: '2026-10-02', milestone: 'launch' }, C(db)), /milestone/);
  const m = ev.createEvent({ type: 'release_milestone', title: 'Window opens', allDay: true, startDay: '2026-10-02', milestone: 'window_opens' }, C(db)).event;
  assert.equal(rm.listEvents(OCT, { db }).events.find((v) => v.id === m.id).milestone, 'window_opens');
  ev.updateEvent({ id: m.id, milestone: null }, C(db));
  assert.equal(rm.getEvent({ id: m.id }, { db }).event.milestone, null);
  const b = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'recordBar show', venue: 'recordBar', localStart: '2026-10-20T20:00' }, C(db)).event;
  ev.mergeEvents({ keepId: b.id, dropId: a.id }, C(db));
  assert.equal(rm.getEvent({ id: b.id }, { db }).event.billedAs, 'Frost and Feathers');
  ev.unmergeEvents({ dropId: a.id }, C(db));
  assert.equal(rm.getEvent({ id: b.id }, { db }).event.billedAs, null);
});

// ---- BG10 ---------------------------------------------------------------------
test('BG10: "keep both" is remembered, so the question never comes back after a restart; undo asks it again', () => {
  const db = freshDb();
  const a = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event;
  const b = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads late set', venue: 'Knuckleheads', localStart: '2026-10-18T23:00' }, C(db)).event;
  assert.equal(rm.pendingDuplicates(OCT, { db }).pairs.length, 1);
  assert.deepEqual(ev.keepBoth({ aId: b.id, bId: a.id }, C(db)).ok, true);
  assert.equal(rm.pendingDuplicates(OCT, { db }).pairs.length, 0);
  assert.equal(ev.keepBoth({ aId: a.id, bId: b.id }, C(db)).ok, true, 'answering twice is a no-op');
  assert.throws(() => ev.keepBoth({ aId: a.id, bId: a.id }, C(db)), /two different/);
  assert.equal(ev.undoKeepBoth({ aId: a.id, bId: b.id }, C(db)).ok, true);
  assert.equal(rm.pendingDuplicates(OCT, { db }).pairs.length, 1);
});

// ---- BG11 ---------------------------------------------------------------------
test('BG11: getEvent lists the merged members and which one can be split out now', () => {
  const db = freshDb();
  const k = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  const a = ev.upsertFromProvider({ source: 'email', sourceRef: 'm-a', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads (a)', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  const b = ev.upsertFromProvider({ source: 'email', sourceRef: 'm-b', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads (b)', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.mergeEvents({ keepId: k, dropId: a }, C(db, '2026-10-01T15:01:00.000Z'));
  ev.mergeEvents({ keepId: k, dropId: b }, C(db, '2026-10-01T15:02:00.000Z'));
  const members = rm.getEvent({ id: k }, { db }).event.members;
  assert.deepEqual(members.map((m) => [m.id, m.seq, m.undoable, m.undoFirst, m.mergedAt]), [
    [a, 1, false, b, '2026-10-01T15:01:00.000Z'],
    [b, 2, true, null, '2026-10-01T15:02:00.000Z'],
  ]);
  assert.throws(() => ev.unmergeEvents({ dropId: a }, C(db)), (err) => err.code === 'E_UNDO_ORDER' && err.undoFirst === b);
  ev.unmergeEvents({ dropId: b }, C(db));
  assert.deepEqual(rm.getEvent({ id: k }, { db }).event.members.map((m) => [m.id, m.undoable]), [[a, true]]);
});

// ---- BG12 ---------------------------------------------------------------------
test('BG12: the artist decision says why; only a title guess is captioned', () => {
  assert.deepEqual(explainArtist({ title: 'Delia Marsh at Knuckleheads', accounts: [{ id: 'k', name: 'Delia Marsh' }] }), { accountId: 'k', reason: 'title_name' });
  const decide = makeArtistFor({ accounts: [{ id: 'm', name: 'Elias' }], titleRules: [{ phrase: 'Frost and Feathers', accountId: 'm' }] });
  assert.deepEqual(decide.explain({ summary: 'Frost and Feathers live' }, { account_id: null }), { accountId: 'm', reason: 'title_rule' });
  assert.equal(decide({ summary: 'Frost and Feathers live' }, { account_id: null }), 'm');
  const db = freshDb();
  const all = cal.upsertSource({ ...BOSS, calendarId: 'all@group', kind: 'shows' }, C(db)).source;
  const maxCal = cal.upsertSource({ ...BOSS, calendarId: 'max@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: all.id, items: [gig('Delia Marsh at Knuckleheads', '2026-10-18')] }, C(db));
  cal.applyProviderEvents({ sourceId: maxCal.id, items: [gig('recordBar', '2026-10-20')] }, C(db));
  const byTitle = (t) => rm.getEvent({ id: db.prepare('SELECT id FROM events WHERE title = ?').get(t).id }, { db }).event;
  const k = byTitle('Delia Marsh at Knuckleheads');
  assert.deepEqual([k.accountId, k.provider.artistReason, k.provider.guessed], ['acc-delia', 'title_name', true]);
  const m = byTitle('recordBar');
  assert.deepEqual([m.accountId, m.provider.artistReason, m.provider.guessed], ['acc-mel', 'calendar', false]);
  // He sets the artist by hand: no reason is claimed for his choice any more.
  ev.updateEvent({ id: k.id, accountId: 'acc-mel' }, C(db));
  let mine = byTitle('Delia Marsh at Knuckleheads');
  assert.deepEqual([mine.provider.artistReason, mine.provider.guessed], ['owner', false], 'his own pick is never captioned as a title guess');
  assert.equal(db.prepare('SELECT artist_reason FROM event_details WHERE event_id = ?').get(k.id).artist_reason, null);
  cal.applyProviderEvents({ sourceId: all.id, items: [gig('Delia Marsh at Knuckleheads', '2026-10-18', { etag: '"2"' })] }, C(db));
  mine = byTitle('Delia Marsh at Knuckleheads');
  assert.deepEqual([mine.accountId, mine.provider.artistReason, mine.provider.guessed], ['acc-mel', 'owner', false]);
  // A calendar re-map recomputes the reason with the artist.
  cal.applyProviderEvents({ sourceId: all.id, items: [gig('Elias at the Truman', '2026-10-22')] }, C(db));
  assert.equal(byTitle('Elias at the Truman').provider.artistReason, 'title_name');
  cal.setSourceArtist({ sourceId: all.id, accountId: 'acc-delia' }, C(db));
  const t = byTitle('Elias at the Truman');
  assert.deepEqual([t.accountId, t.provider.artistReason, t.provider.guessed], ['acc-delia', 'calendar', false]);
});

// ---- BG13 ---------------------------------------------------------------------
test('BG13: pre-save templates for a milestone; the listings task is marked covered; past suggestions drop out', () => {
  const db = freshDb();
  const ms = T.listTemplates({ scope: 'milestone' }, { db });
  assert.deepEqual(ms.map((t) => t.id), ['builtin-milestone-presave-link', 'builtin-milestone-presave-share', 'builtin-milestone-presave-nudge', 'builtin-milestone-out-post']);
  assert.ok(ms.every((t) => t.scope === 'milestone'));
  assert.ok(!T.listTemplates({ scope: 'general' }, { db }).some((t) => t.scope === 'milestone'));
  const show = T.listTemplates({ scope: 'show' }, { db });
  assert.equal(show.find((t) => t.id === 'builtin-show-listings').coveredBy, 'listings');
  assert.equal(show.find((t) => t.id === 'builtin-show-rider').coveredBy, null);
  // A show on Oct 20, today Oct 1: the -21 day listing task (Sep 29) is past.
  const due = T.listTemplates({ scope: 'show', eventDay: '2026-10-20', today: '2026-10-01' }, { db });
  assert.deepEqual(due.map((t) => [t.id, t.dueDay]), [
    ['builtin-show-rider', '2026-10-06'], ['builtin-show-set-time', '2026-10-13'], ['builtin-show-flyer', '2026-10-17'],
  ]);
  const { id } = T.createTemplate({ name: 'Pitch playlists', scope: 'milestone', recurrence: { freq: 'event_offset', offsetDays: -14 } }, C(db));
  assert.ok(T.listTemplates({ scope: 'milestone' }, { db }).some((t) => t.id === id));
  assert.throws(() => T.createTemplate({ name: 'x', scope: 'milestone', recurrence: { freq: 'weekly', byDay: 1 } }, C(db)), /release day/);
  // Applying a milestone template to a milestone event works like a show's.
  const m = ev.createEvent({ accountId: 'acc-mel', type: 'release_milestone', title: 'Night Drive out', allDay: true, startDay: '2026-11-20', milestone: 'out' }, C(db)).event;
  const r = T.applyTemplatesToEvent({ eventId: m.id, templateIds: ['builtin-milestone-presave-link'] }, C(db));
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(r.created[0]).due, '2026-10-23');
});

// ---- BG14 ---------------------------------------------------------------------
test('BG14: a Google hold is shown as tentative but stays out of Next up, chart markers and counts', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('HOLD Knuckleheads', '2026-10-18', { status: 'tentative' })] }, C(db));
  const v = rm.listEvents(OCT, { db }).events;
  assert.deepEqual(v.map((x) => [x.title, x.tentative]), [['HOLD Knuckleheads', true]]);
  assert.equal(rm.nextUp({ accountId: 'acc-mel', now: NOW }, { db }).event, null);
  assert.equal(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.length, 0);
  assert.equal(rm.listEvents({ ...OCT, holds: false }, { db }).events.length, 0);
  const shows = loadEventCalendar(OCT, { db }).layers.find((l) => l.key === 'shows');
  assert.deepEqual([shows.count, shows.detail.holds], [0, 1]);
  assert.equal(rm.getEvent({ id: v[0].id }, { db }).event.provider.tentative, true);
  assert.deepEqual(rm.layerSafetyViolations({ db }), []);
  // Confirmed in Google: a booked gig everywhere.
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18', { id: 'HOLD Knuckleheads', etag: '"2"' })] }, C(db));
  assert.equal(rm.nextUp({ accountId: 'acc-mel', now: NOW }, { db }).event.title, 'Knuckleheads');
  assert.equal(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.length, 1);
});

// ---- revision 1: the critic's repros (AL-cal C1-C8) --------------------------
test('C1: a time pick is refused when an EARLIER merge put a Google row in either group', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 's@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const k = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  ev.mergeEvents({ keepId: k, dropId: g }, C(db));
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'm1', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads',
    localStart: '2026-10-18T21:30' }, C(db)).event.id;
  assert.throws(() => ev.mergeEvents({ keepId: k, dropId: e, picks: { time: 'drop' } }, C(db)), (err) => err.code === 'E_PROVIDER_TIME');
  assert.equal(row(db, e).merged_into, null, 'a refused merge changes nothing');
  // The Google row on the DROP side's group is caught the same way.
  const m = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads late', venue: 'Knuckleheads', localStart: '2026-10-18T23:00' }, C(db)).event.id;
  assert.throws(() => ev.mergeEvents({ keepId: m, dropId: k, picks: { time: 'drop' } }, C(db)), (err) => err.code === 'E_PROVIDER_TIME');
  // Without the time pick the merge goes through, and Google's next move still reaches the kept row.
  ev.mergeEvents({ keepId: k, dropId: e }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18', { etag: '"2"',
    start: { dateTime: '2026-10-18T19:00:00-05:00' }, end: { dateTime: '2026-10-18T22:00:00-05:00' } })] }, C(db));
  assert.equal(row(db, k).starts_at, '2026-10-19T00:00:00.000Z');
});

test('C3: undoing a picked-title merge gives the field back as Google has it NOW, and the pin comes off', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 's@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', { location: 'Knuckleheads, Kansas City' })] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'm1', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads email',
    venue: 'Knuckleheads Saloon', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.mergeEvents({ keepId: g, dropId: e, picks: { title: 'drop', venue: 'drop' } }, C(db));
  // Google renames and re-places the event while the pin holds the read off.
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', { etag: '"2"',
    summary: 'Elias @ Knuckleheads SOLD OUT', location: 'recordBar, Kansas City' })] }, C(db));
  assert.deepEqual([row(db, g).title, row(db, g).venue], ['Knuckleheads email', 'Knuckleheads Saloon'], 'the picks hold while merged');
  ev.unmergeEvents({ dropId: e }, C(db));
  const v = rm.getEvent({ id: g }, { db }).event;
  assert.deepEqual([v.title, v.venue, v.provider.title], ['Elias @ Knuckleheads SOLD OUT', 'recordBar', 'Elias @ Knuckleheads SOLD OUT']);
  assert.equal(row(db, g).owner_fields, null);
  assert.equal(row(db, g).dedupe_key, ev.dedupeKey('acc-mel', '2026-10-18', 'recordBar', 'Elias @ Knuckleheads SOLD OUT'));
  // A field he re-typed after the merge stays his (and keeps its pin).
  ev.mergeEvents({ keepId: g, dropId: e, picks: { title: 'drop' } }, C(db));
  ev.updateEvent({ id: g, title: 'Knuckleheads (his)' }, C(db));
  ev.unmergeEvents({ dropId: e }, C(db));
  assert.equal(row(db, g).title, 'Knuckleheads (his)');
  assert.deepEqual(JSON.parse(row(db, g).owner_fields), ['title']);
});

test('C4: pre-save tasks count from the release day the milestone names, not the milestone\'s own day', () => {
  const db = freshDb();
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, created_at, updated_at)
              VALUES ('rel-1', 'acc-mel', 'Night Drive', 'single', '2026-11-20', 'night-drive', ?, ?)`).run(NOW, NOW);
  const m = ev.createEvent({ accountId: 'acc-mel', type: 'release_milestone', title: 'Pre-save opens', allDay: true, startDay: '2026-10-23',
    releaseId: 'rel-1', milestone: 'presave_opens' }, C(db)).event;
  const r = T.applyTemplatesToEvent({ eventId: m.id, templateIds: ['builtin-milestone-presave-link', 'builtin-milestone-out-post'] }, C(db));
  const due = () => r.created.map((id) => db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due);
  assert.deepEqual(due(), ['2026-10-23', '2026-11-20']);
  // listTemplates({ eventId }) uses the same anchor (and drops what is already past).
  assert.deepEqual(T.listTemplates({ scope: 'milestone', eventId: m.id, today: '2026-10-01' }, { db }).map((t) => [t.id, t.dueDay]), [
    ['builtin-milestone-presave-link', '2026-10-23'], ['builtin-milestone-presave-share', '2026-10-30'],
    ['builtin-milestone-presave-nudge', '2026-11-13'], ['builtin-milestone-out-post', '2026-11-20'],
  ]);
  assert.equal(T.listTemplates({ scope: 'milestone', eventDay: '2026-10-23', releaseDay: '2026-11-20', today: '2026-10-01' }, { db })
    .find((t) => t.id === 'builtin-milestone-out-post').dueDay, '2026-11-20');
  // An unrelated edit (a reconcile) keeps the days.
  ev.updateEvent({ id: m.id, title: 'Pre-save is open' }, C(db));
  assert.deepEqual(due(), ['2026-10-23', '2026-11-20']);
  // No release named: the milestone's own day is the anchor.
  const bare = ev.createEvent({ accountId: 'acc-mel', type: 'release_milestone', title: 'Out', allDay: true, startDay: '2026-12-04', milestone: 'out' }, C(db)).event;
  const b = T.applyTemplatesToEvent({ eventId: bare.id, templateIds: ['builtin-milestone-out-post'] }, C(db));
  assert.equal(db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(b.created[0]).due, '2026-12-04');
});

test('C6: a count range outside the loaded range is refused, never silently undercounted', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Sep', localStart: '2026-09-15T20:00' }, C(db));
  assert.equal(loadEventCalendar({ ...OCT, countFrom: '2026-09-01', countTo: '2026-10-31' }, { db }).error, 'bad-count-range');
  assert.equal(loadEventCalendar({ ...OCT, countFrom: '2026-10-01', countTo: '2026-11-02' }, { db }).error, 'bad-count-range');
  assert.equal(loadEventCalendar({ ...OCT, countFrom: '2026-10-05', countTo: '2026-10-11' }, { db }).error, undefined);
});

test('C7: a post stamped after now is neither a month dot nor counted, as in dayPosts', () => {
  const db = freshDb();
  const post = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, payload_json)
                           VALUES ('acc-mel', 'instagram', 'instagram', ?, ?, 'x', ?, ?, '{}')`);
  post.run('p1', 'c1', '2026-10-01T14:00:00.000Z', NOW);
  post.run('p2', 'c2', '2026-10-01T20:00:00.000Z', NOW); // after NOW (15:00Z)
  const g = loadEventCalendar(OCT, { db, now: NOW });
  assert.equal(g.days['2026-10-01'].posts.count, 1);
  assert.equal(g.layers.find((l) => l.key === 'posts').count, 1);
  assert.equal(dayPosts({ day: '2026-10-01' }, { db, now: NOW }).posts.length, 1);
});

test('C8: a merged group is a hold or not as a GROUP, whichever row stands in for it', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 's@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const other = cal.upsertSource({ ...BOSS, calendarId: 'o@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18', { status: 'tentative' })] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const shown = () => rm.listEvents(OCT, { db }).events;
  const next = () => !!rm.nextUp({ accountId: 'acc-mel', now: NOW }, { db }).event;
  // A hold kept with a confirmed email copy: the email says it is booked.
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'm1', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads confirmed',
    localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.mergeEvents({ keepId: g, dropId: e }, C(db));
  assert.deepEqual([shown()[0].tentative, next()], [false, true]);
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  assert.deepEqual([shown()[0].id, shown()[0].tentative, next()], [e, false, true], 'the stand-in agrees with the kept row');
  cal.setSourceEnabled({ sourceId: src.id, enabled: true }, C(db));
  ev.unmergeEvents({ dropId: e }, C(db));
  ev.softDeleteEvent({ id: e }, C(db));
  // Two Google holds of one gig: still a hold. One of them confirmed in Google: booked.
  cal.applyProviderEvents({ sourceId: other.id, items: [gig('Knuckleheads 2', '2026-10-18', { status: 'tentative' })] }, C(db));
  const g2 = db.prepare("SELECT id FROM events WHERE title = 'Knuckleheads 2'").get().id;
  ev.mergeEvents({ keepId: g, dropId: g2 }, C(db));
  assert.deepEqual([shown().length, shown()[0].tentative, next()], [1, true, false]);
  assert.equal(loadEventCalendar(OCT, { db }).layers.find((l) => l.key === 'shows').detail.holds, 1);
  cal.applyProviderEvents({ sourceId: other.id, items: [gig('Knuckleheads 2', '2026-10-18', { etag: '"2"' })] }, C(db));
  assert.deepEqual([shown()[0].tentative, next()], [false, true]);
  assert.equal(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.length, 1);
  assert.deepEqual(rm.layerSafetyViolations({ db }), []);
});

// ---- property test: random merge / pick / undo / read sequences ----------------
// After every step: (a) a read never overwrites a pinned field, (b) no time pick
// is accepted into a group that holds a Google row, (c) guessed is true only
// when the artist is not his, (d) the hold flag is the group rule, for the kept
// row and any stand-in alike, and (e) getEvent.members[].undoable is exactly
// what unmergeEvents accepts. Rev 3 adds: (b) also refuses a time pick onto an
// email kept row (its re-read would undo it), (f) a "keep both" answer never
// comes back while the two groups it names still stand apart, and (g) every
// provider row's renamed flag is exactly "the shown title is not Google's".
function rng(seed) {
  let x = seed >>> 0;
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
}
for (const seed of [11, 42, 2026]) {
  test(`honesty rules hold over a random sequence (seed ${seed})`, () => {
    const db = freshDb();
    const rand = rng(seed);
    const pickOf = (a) => a[Math.floor(rand() * a.length)];
    const src = cal.upsertSource({ ...BOSS, calendarId: 'all@group', kind: 'shows' }, C(db)).source;
    const gstate = {};
    for (const id of ['ga', 'gb', 'gc']) gstate[id] = { summary: `Delia Marsh at Knuckleheads ${id}`, hour: 20, status: 'confirmed', etag: 1 };
    const item = (id) => {
      const s = gstate[id];
      return { id, status: s.status, etag: `"${s.etag}"`, summary: s.summary, location: `Knuckleheads ${id}, Kansas City`,
        start: { dateTime: `2026-10-18T${s.hour}:00:00-05:00` }, end: { dateTime: `2026-10-18T${s.hour + 1}:00:00-05:00` } };
    };
    cal.applyProviderEvents({ sourceId: src.id, items: Object.keys(gstate).map(item) }, C(db));
    let mails = 0;
    let manuals = 0;
    const mailHour = {};
    const answered = [];
    const seen = { merged: 0, timeRefused: 0, timePicked: 0, unmerged: 0, holds: 0, pinsHeld: 0, kept: 0, remail: 0 };
    const groupIds = () => [...new Set(rm.listEvents(OCT, { db }).events.map((v) => v.groupId))];
    const groupRows = (kid) => db.prepare('SELECT e.*, COALESCE(d.provider_hold, 0) AS hold FROM events e LEFT JOIN event_details d ON d.event_id = e.id WHERE e.id = ? OR e.merged_into = ?').all(kid, kid);
    for (let step = 0; step < 90; step += 1) {
      const op = pickOf(['read', 'read', 'mail', 'remail', 'manual', 'merge', 'merge', 'unmerge', 'edit', 'toggle', 'keepboth']);
      if (op === 'read') {
        const id = pickOf(Object.keys(gstate));
        const s = gstate[id];
        const what = pickOf(['rename', 'move', 'hold']);
        if (what === 'rename') s.summary = `${pickOf(['Delia Marsh', 'Elias', 'Show'])} at Knuckleheads ${id} ${step}`;
        if (what === 'move') s.hour = pickOf([18, 19, 20, 21]);
        if (what === 'hold') s.status = s.status === 'tentative' ? 'confirmed' : 'tentative';
        s.etag += 1;
        const pinned = db.prepare("SELECT id, title, venue, city, account_id, owner_fields FROM events WHERE source = 'google'").all();
        cal.applyProviderEvents({ sourceId: src.id, items: [item(id)] }, C(db));
        for (const p of pinned) {
          const owned = JSON.parse(p.owner_fields || '[]');
          const now = row(db, p.id);
          for (const c of ['title', 'venue', 'city', 'account_id']) {
            if (owned.includes(c)) { assert.equal(now[c], p[c], `(a) a read overwrote pinned ${c}`); seen.pinsHeld += 1; }
          }
        }
      } else if (op === 'mail' && mails < 3) {
        mails += 1;
        mailHour[mails] = pickOf(['19', '20', '22']);
        ev.upsertFromProvider({ source: 'email', sourceRef: `m${mails}`, accountId: 'acc-delia', type: 'show', title: `Knuckleheads mail ${mails}`,
          notes: `note ${mails}`, localStart: `2026-10-18T${mailHour[mails]}:30` }, C(db));
      } else if (op === 'remail' && mails) {
        // The same email read again, sometimes with a new time.
        const m = 1 + Math.floor(rand() * mails);
        if (rand() < 0.5) mailHour[m] = pickOf(['19', '20', '22']);
        ev.upsertFromProvider({ source: 'email', sourceRef: `m${m}`, accountId: 'acc-delia', type: 'show', title: `Knuckleheads mail ${m}`,
          notes: `note ${m}`, localStart: `2026-10-18T${mailHour[m]}:30` }, C(db));
        seen.remail += 1;
      } else if (op === 'manual' && manuals < 2) {
        manuals += 1;
        ev.createEvent({ type: 'show', title: `Knuckleheads mine ${manuals}`, venue: 'Knuckleheads', localStart: `2026-10-18T${pickOf(['18', '21'])}:00` }, C(db));
      } else if (op === 'keepboth') {
        const ids = groupIds();
        if (ids.length < 2) continue;
        const a = pickOf(ids);
        const r = ev.keepBoth({ aId: a, bId: pickOf(ids.filter((x) => x !== a)) }, C(db));
        answered.push([r.aId, r.bId]);
        seen.kept += 1;
      } else if (op === 'merge') {
        const ids = groupIds();
        if (ids.length < 2) continue;
        const keepId = pickOf(ids);
        const dropId = pickOf(ids.filter((x) => x !== keepId));
        const picks = { title: pickOf(['keep', 'drop', null]), venue: pickOf(['keep', 'drop', null]), time: pickOf(['keep', 'drop', null]) };
        const google = [...groupRows(keepId), ...groupRows(dropId)].some((r) => r.source === 'google');
        const provider = google || row(db, keepId).source !== 'manual';
        try {
          ev.mergeEvents({ keepId, dropId, picks }, C(db));
          seen.merged += 1;
          assert.ok(!(picks.time === 'drop' && provider), '(b) a time pick was accepted where a provider read would undo it');
          if (picks.time === 'drop') seen.timePicked += 1;
        } catch (err) {
          if (err.code === 'E_PROVIDER_TIME') { assert.ok(provider, 'E_PROVIDER_TIME onto a manual row with no Google row'); seen.timeRefused += 1; }
          else if (!/different artists|cancelled|already merged|layer|travel/.test(err.message)) throw err;
        }
      } else if (op === 'unmerge') {
        const kid = pickOf(groupIds() || []);
        if (!kid) continue;
        for (const m of rm.getEvent({ id: kid }, { db }).event.members) {
          // (e) the sheet's undoable flag is exactly what unmerge accepts. Probe in a savepoint.
          db.exec('SAVEPOINT probe');
          let ok = true;
          try { ev.unmergeEvents({ dropId: m.id }, C(db)); } catch (err) { ok = false; assert.equal(err.code, 'E_UNDO_ORDER'); assert.equal(err.undoFirst, m.undoFirst); }
          db.exec('ROLLBACK TO probe; RELEASE probe');
          assert.equal(ok, m.undoable, `(e) undoable mismatch for ${m.id}`);
        }
        const undoable = rm.getEvent({ id: kid }, { db }).event.members.filter((m) => m.undoable);
        if (undoable.length) { ev.unmergeEvents({ dropId: pickOf(undoable).id }, C(db)); seen.unmerged += 1; }
      } else if (op === 'edit') {
        const kid = pickOf(groupIds());
        if (!kid) continue;
        if (rand() < 0.5) ev.updateEvent({ id: kid, title: `His title ${step}` }, C(db));
        else ev.updateEvent({ id: kid, accountId: pickOf(['acc-mel', 'acc-delia']) }, C(db));
      } else if (op === 'toggle') {
        const s = db.prepare('SELECT enabled FROM calendar_sources WHERE id = ?').get(src.id);
        cal.setSourceEnabled({ sourceId: src.id, enabled: s.enabled !== 1 }, C(db));
      }
      // (c) and (d) over every shown group.
      for (const v of rm.listEvents(OCT, { db }).events) {
        const full = rm.getEvent({ id: v.groupId }, { db }).event;
        for (const p of full.providers) if (p.guessed) assert.ok(!p.ownerFields.includes('account_id'), '(c) his own artist captioned as a guess');
        for (const p of full.providers) {
          const raw = JSON.parse(db.prepare('SELECT payload_json FROM calendar_raw_events WHERE event_id = ? ORDER BY fetched_at DESC LIMIT 1').get(p.eventId).payload_json);
          assert.equal(p.renamed, cal.providerText(raw).title !== full.title, '(g) renamed is exactly "shown title is not Google\'s"');
        }
        const rows = groupRows(v.groupId);
        const hold = rows.some((r) => r.source === 'google' && r.hold === 1)
          && !rows.some((r) => r.source !== 'google' || (r.hold === 0 && (r.provider_status || r.status) !== 'cancelled'));
        assert.equal(v.tentative, hold, `(d) hold flag of group ${v.groupId} (shown as ${v.id})`);
        if (hold) seen.holds += 1;
      }
      // (f) an answered pair never comes back while both groups stand apart.
      const pending = new Set(rm.pendingDuplicates(OCT, { db }).pairs.map((q) => [q.a.groupId, q.b.groupId].sort().join('|')));
      for (const [a, b] of answered) {
        const ga = ev.resolveEventId(db, a);
        const gb = ev.resolveEventId(db, b);
        if (ga && gb && ga !== gb) assert.ok(!pending.has([ga, gb].sort().join('|')), `(f) answered pair ${a}/${b} asked again as ${ga}/${gb}`);
      }
    }
    if (process.env.SA_FUZZ_DEBUG) console.log(seed, seen);
    // The sequence must actually exercise the rules it checks.
    assert.ok(seen.merged >= 2 && seen.unmerged >= 1 && seen.pinsHeld >= 1 && seen.kept >= 1 && seen.remail >= 1, JSON.stringify(seen));
  });
}

// ---- revision 3: the critic's repro2 findings ---------------------------------
test('N1: provider title/notes are Google\'s text cleaned like the view, so an untouched event is never "renamed"', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', displayName: 'Shows', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const long = `Elias at Knuckleheads ${'x'.repeat(340)}`;
  cal.applyProviderEvents({ sourceId: src.id, items: [
    gig('a', '2026-10-18', { summary: 'Elias  @ Knuckleheads ', description: 'load in 6\r\n' }),
    gig('b', '2026-10-19', { summary: long }),
  ] }, C(db));
  const byRef = (ref) => db.prepare("SELECT e.id FROM events e JOIN calendar_raw_events r ON r.event_id = e.id WHERE r.payload_json LIKE ?").get(`%"id":"${ref}"%`).id;
  const a = rm.getEvent({ id: byRef('a') }, { db }).event;
  assert.equal(a.title, 'Elias @ Knuckleheads');
  assert.equal(a.provider.title, a.title);
  assert.equal(a.provider.notes, 'load in 6');
  assert.equal(a.provider.rawTitle, 'Elias  @ Knuckleheads ');
  assert.equal(a.provider.rawNotes, 'load in 6\r\n');
  assert.deepEqual([a.provider.renamed, a.provider.notesEdited], [false, false]);
  const b = rm.getEvent({ id: byRef('b') }, { db }).event;
  assert.equal(b.title.length, 300);
  assert.equal(b.provider.title, b.title);
  assert.equal(b.provider.renamed, false);
  // He renames it and writes his own notes: now both flags say so.
  ev.updateEvent({ id: a.id, title: 'Knuckleheads (Elias)', notes: 'my notes' }, C(db));
  const a2 = rm.getEvent({ id: a.id }, { db }).event;
  assert.deepEqual([a2.provider.title, a2.provider.renamed, a2.provider.notesEdited], ['Elias @ Knuckleheads', true, true]);
});

test('N2: a time pick onto an email kept row is refused (a re-read of that email would undo it); onto his own row it holds', () => {
  const db = freshDb();
  const mail = (time) => ev.upsertFromProvider({ source: 'email', sourceRef: 'm-1', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads',
    venue: 'Knuckleheads', localStart: `2026-10-18T${time}` }, C(db)).event;
  const e = mail('21:30');
  const m = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads (me)', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event;
  assert.throws(() => ev.mergeEvents({ keepId: e.id, dropId: m.id, picks: { time: 'drop', title: 'drop' } }, C(db)), (err) => err.code === 'E_PROVIDER_TIME');
  assert.equal(row(db, e.id).merged_into, null, 'nothing half-merged');
  // Kept the other way round, his time holds through a re-read of the same email.
  ev.mergeEvents({ keepId: m.id, dropId: e.id, picks: { time: 'keep' } }, C(db));
  mail('21:30');
  assert.equal(row(db, m.id).starts_at, m.starts_at);
});

test('N3: a pre-save task is the release\'s: a sibling milestone of the same release does not get a second one', () => {
  const db = freshDb();
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, created_at, updated_at)
              VALUES ('rel-1', 'acc-mel', 'Night Drive', 'single', '2026-11-20', 'night-drive', ?, ?)`).run(NOW, NOW);
  const ms = (title, day, milestone) => ev.createEvent({ accountId: 'acc-mel', type: 'release_milestone', title, allDay: true, startDay: day,
    releaseId: 'rel-1', milestone }, C(db)).event;
  const pre = ms('Pre-save opens', '2026-10-23', 'presave_opens');
  const out = ms('Out', '2026-11-20', 'out');
  assert.equal(T.applyTemplatesToEvent({ eventId: pre.id, templateIds: ['builtin-milestone-out-post'] }, C(db)).created.length, 1);
  const offered = T.listTemplates({ scope: 'milestone', eventId: out.id, today: '2026-10-01' }, { db });
  assert.equal(offered.find((t) => t.id === 'builtin-milestone-out-post').alreadyOn, pre.id);
  assert.equal(offered.find((t) => t.id === 'builtin-milestone-presave-link').alreadyOn, null);
  assert.deepEqual(T.applyTemplatesToEvent({ eventId: out.id, templateIds: ['builtin-milestone-out-post'] }, C(db)).created, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_task_meta WHERE source_template_id = 'builtin-milestone-out-post'").get().n, 1);
});

test('N4: pre-save tasks follow a release-date change, fall back to the milestone day when unlinked, and a hand-set day stays', () => {
  const db = freshDb();
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, created_at, updated_at)
              VALUES ('rel-1', 'acc-mel', 'Night Drive', 'single', '2026-11-20', 'night-drive', ?, ?)`).run(NOW, NOW);
  const m = ev.createEvent({ accountId: 'acc-mel', type: 'release_milestone', title: 'Pre-save opens', allDay: true, startDay: '2026-10-23',
    releaseId: 'rel-1', milestone: 'presave_opens' }, C(db)).event;
  const [post, link] = T.applyTemplatesToEvent({ eventId: m.id, templateIds: ['builtin-milestone-out-post', 'builtin-milestone-presave-link'] }, C(db)).created;
  const due = (id) => db.prepare('SELECT due FROM journal_notes WHERE id = ?').get(id).due;
  db.prepare("UPDATE releases SET release_date = '2026-12-04' WHERE id = 'rel-1'").run();
  // A plain read heals it (no write-model hook on releases is needed).
  const listed = T.listEventTasks({ eventId: m.id }, C(db));
  assert.ok(listed);
  assert.equal(due(post), '2026-12-04');
  assert.equal(due(link), '2026-11-06');
  T.reconcileEventTasks({}, C(db));
  assert.equal(due(post), '2026-12-04', 'idempotent');
  // Unlinked: counts from the milestone's own day.
  ev.updateEvent({ id: m.id, releaseId: null }, C(db));
  assert.equal(due(post), '2026-10-23');
  // He moves the task by hand: it is detached and keeps his day when the release comes back.
  ev.updateEvent({ id: m.id, releaseId: 'rel-1' }, C(db));
  assert.equal(due(post), '2026-12-04');
  db.prepare("UPDATE journal_notes SET due = '2026-12-01' WHERE id = ?").run(post);
  db.prepare("UPDATE releases SET release_date = '2026-12-11' WHERE id = 'rel-1'").run();
  T.reconcileEventTasks({}, C(db));
  assert.equal(due(post), '2026-12-01');
  assert.equal(due(link), '2026-11-13');
});

test('N5: a "keep both" answer follows a merge into a third row and goes back on undo', () => {
  const db = freshDb();
  const a = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event;
  const b = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads late set', venue: 'Knuckleheads', localStart: '2026-10-18T23:00' }, C(db)).event;
  ev.keepBoth({ aId: a.id, bId: b.id }, C(db));
  assert.equal(rm.pendingDuplicates(OCT, { db }).pairs.length, 0);
  const c = ev.upsertFromProvider({ source: 'email', sourceRef: 'm-1', accountId: 'acc-mel', type: 'show', title: 'Knuckleheads',
    venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event;
  ev.mergeEvents({ keepId: c.id, dropId: a.id }, C(db));
  assert.equal(rm.pendingDuplicates(OCT, { db }).pairs.length, 0, 'c holds a, which he said is not b');
  ev.unmergeEvents({ dropId: a.id }, C(db));
  const asked = rm.pendingDuplicates(OCT, { db }).pairs.map((p) => [p.a.id, p.b.id].sort().join('|'));
  assert.ok(!asked.includes([a.id, b.id].sort().join('|')), 'the original answer is back');
  assert.ok(asked.includes([a.id, c.id].sort().join('|')), 'a vs c (never answered) is asked again');
  // Merging the answered pair itself drops the answer; undo brings it back.
  ev.mergeEvents({ keepId: b.id, dropId: a.id }, C(db));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_dupe_dismissals WHERE ? IN (a_id, b_id)').get(a.id).n, 0);
  ev.unmergeEvents({ dropId: a.id }, C(db));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_dupe_dismissals WHERE a_id = ? AND b_id = ?').get(...[a.id, b.id].sort()).n, 1);
});
