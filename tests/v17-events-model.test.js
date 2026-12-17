'use strict';

// 1.7 events + calendar sync data layer (066 / 068): write models, read
// models and the Google projection. PLAN-1.7 §4.3 / §4.5 / §4.6.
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

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `ev-${n}.sqlite`));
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

test('a 9 pm Central show on the DST weekend (Sat Oct 31 / Sun Nov 1 2026) stays on its day', () => {
  const db = freshDb();
  // Saturday Oct 31, 9 pm CDT (DST ends 2 am Sun Nov 1).
  const sat = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads Saloon',
    localStart: '2026-10-31T21:00', localEnd: '2026-10-31T23:30', tz: 'America/Chicago' }, C(db)).event;
  assert.equal(sat.starts_at, '2026-11-01T02:00:00.000Z');
  assert.equal(sat.central_day, '2026-10-31');
  // Sunday Nov 1, 9 pm CST: after fall-back the offset is -6.
  const sun = ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'recordBar', venue: 'recordBar',
    localStart: '2026-11-01T21:00', tz: 'America/Chicago' }, C(db)).event;
  assert.equal(sun.starts_at, '2026-11-02T03:00:00.000Z');
  assert.equal(sun.central_day, '2026-11-01');
  const v = rm.listEvents({ from: '2026-10-31', to: '2026-11-01' }, { db }).events;
  assert.deepEqual(v.map((x) => [x.title, x.centralDay, x.central.time]), [['Knuckleheads', '2026-10-31', '21:00'], ['recordBar', '2026-11-01', '21:00']]);
  assert.match(v[0].central.label, /^Sat, Oct 31 · 9:00 PM CDT$/);
  assert.match(v[1].central.label, /^Sun, Nov 1 · 9:00 PM CST$/);
  assert.equal(v[0].local, null, 'a Central event has no separate local line');
  // The ambiguous 1:30 am on Nov 1 resolves to the first (CDT) occurrence.
  assert.equal(ev.wallToUtc('2026-11-01T01:30', 'America/Chicago'), '2026-11-01T06:30:00.000Z');
});

test('a Europe/London event shows in Central with its local time', () => {
  const db = freshDb();
  const e = ev.createEvent({ accountId: 'acc-felix', type: 'show', title: 'The Jazz Cafe', venue: 'The Jazz Cafe', city: 'London',
    localStart: '2026-10-20T20:00', tz: 'Europe/London' }, C(db)).event;
  assert.equal(e.starts_at, '2026-10-20T19:00:00.000Z'); // BST = UTC+1
  const [v] = rm.listEvents({ from: '2026-10-20', to: '2026-10-20' }, { db }).events;
  assert.equal(v.startsAt, '2026-10-20T19:00:00.000Z');
  assert.equal(v.central.time, '14:00');
  assert.match(v.central.label, /Tue, Oct 20 · 2:00 PM CDT/);
  assert.ok(v.local, 'local display present');
  assert.equal(v.local.time, '20:00');
  assert.match(v.local.label, /8:00 PM (BST|GMT\+1) local$/);
  // 1 am in London is 7 pm Central the evening before: its Central day differs from its local day.
  const late = ev.createEvent({ type: 'show', title: 'Late set', localStart: '2026-10-22T01:00', tz: 'Europe/London' }, C(db)).event;
  assert.equal(late.start_day, '2026-10-22');
  assert.equal(late.central_day, '2026-10-21');
});

test('all-day events never shift a day, in any zone', () => {
  const db = freshDb();
  for (const tz of ['America/Chicago', 'Pacific/Auckland', 'America/Los_Angeles', 'Europe/London']) {
    const e = ev.createEvent({ type: 'release_milestone', title: `Release day ${tz}`, allDay: true, startDay: '2026-11-01', tz }, C(db)).event;
    assert.equal(e.start_day, '2026-11-01');
    assert.equal(e.central_day, '2026-11-01');
  }
  const res = rm.listEvents({ from: '2026-11-01', to: '2026-11-01' }, { db }).events;
  assert.equal(res.length, 4);
  for (const v of res) {
    assert.equal(v.centralDay, '2026-11-01');
    assert.equal(v.local, null);
    assert.match(v.central.label, /^Sun, Nov 1 · All day$/);
  }
  assert.equal(rm.listEvents({ from: '2026-10-31', to: '2026-10-31' }, { db }).events.length, 0);
  assert.equal(rm.listEvents({ from: '2026-11-02', to: '2026-11-02' }, { db }).events.length, 0);
  // Google all-day (end date exclusive) through the sync projection.
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [
    { id: 'fest', status: 'confirmed', etag: '"1"', summary: 'Festival', start: { date: '2026-11-06' }, end: { date: '2026-11-08' } },
  ] }, C(db));
  const cal1 = loadEventCalendar({ from: '2026-11-05', to: '2026-11-09' }, { db });
  assert.deepEqual(Object.keys(cal1.days).filter((d) => cal1.days[d].events.length).sort(), ['2026-11-06', '2026-11-07']);
});

test('a cancelled recurring instance disappears from every view', () => {
  const db = freshDb();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'press@group', kind: 'press', accountId: 'acc-mel' }, C(db)).source;
  const inst = (day, extra = {}) => ({
    id: `radio_${day.replace(/-/g, '')}T140000Z`, recurringEventId: 'radio', status: 'confirmed', etag: `"${day}"`,
    summary: 'KC Radio weekly', start: { dateTime: `${day}T09:00:00-05:00`, timeZone: 'America/Chicago' },
    end: { dateTime: `${day}T10:00:00-05:00`, timeZone: 'America/Chicago' },
    originalStartTime: { dateTime: `${day}T09:00:00-05:00` }, ...extra,
  });
  const first = cal.applyProviderEvents({ sourceId: src.id, items: [inst('2026-10-07'), inst('2026-10-14'), inst('2026-10-21')], nextSyncToken: 't1', fullSync: true }, C(db));
  assert.equal(first.inserted, 3);
  assert.equal(rm.listEvents({ from: '2026-10-01', to: '2026-10-31' }, { db }).events.length, 3);
  // Incremental read: the Oct 14 instance arrives bare (no originalStartTime).
  const bare = { id: 'radio_20261014T140000Z', recurringEventId: 'radio', status: 'cancelled' };
  const r = cal.applyProviderEvents({ sourceId: src.id, items: [bare], nextSyncToken: 't2' }, C(db));
  assert.equal(r.cancelled, 1);
  const days = rm.listEvents({ from: '2026-10-01', to: '2026-10-31' }, { db }).events.map((v) => v.centralDay);
  assert.deepEqual(days, ['2026-10-07', '2026-10-21']);
  const grid = loadEventCalendar({ from: '2026-10-01', to: '2026-10-31' }, { db });
  assert.equal((grid.days['2026-10-14'] || { events: [] }).events.length, 0);
  assert.equal(rm.chartMarkers({ accountId: 'acc-mel', from: '2026-10-14', to: '2026-10-14' }, { db }).markers.length, 0);
  assert.equal(rm.nextUp({ accountId: 'acc-mel', now: '2026-10-08T12:00:00Z' }, { db }).event.centralDay, '2026-10-21');
  // The whole series removed: every instance goes.
  cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'radio', status: 'cancelled' }] }, C(db));
  assert.equal(rm.listEvents({ from: '2026-10-01', to: '2026-10-31' }, { db }).events.length, 0);
  const st = db.prepare('SELECT sync_token, needs_reauth FROM calendar_sync_state WHERE source_id = ?').get(src.id);
  assert.equal(st.sync_token, 't2');
  assert.equal(st.needs_reauth, 0);
});

test('the same gig from email and calendar gives one candidate and is not auto-merged', () => {
  const db = freshDb();
  const mail = ev.upsertFromProvider({ source: 'email', sourceRef: '<msg-1@booking>', accountId: 'acc-mel', type: 'show',
    title: 'Elias — Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00', tz: 'America/Chicago' }, C(db));
  assert.equal(mail.created, true);
  assert.equal(mail.candidates.length, 0);
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const item = { id: 'gig1', status: 'confirmed', etag: '"1"', summary: 'Show: Knuckleheads Saloon',
    location: 'Knuckleheads Saloon, 2715 Rochester St, Kansas City, MO 64120, USA',
    start: { dateTime: '2026-10-18T21:00:00-05:00', timeZone: 'America/Chicago' }, end: { dateTime: '2026-10-18T23:00:00-05:00' } };
  const res = cal.applyProviderEvents({ sourceId: src.id, items: [item] }, C(db));
  assert.equal(res.inserted, 1);
  assert.equal(res.candidates.length, 1, 'exactly one candidate');
  assert.equal(res.candidates[0].candidate.id, mail.event.id);
  assert.equal(db.prepare('SELECT count(*) AS c FROM events WHERE merged_into IS NOT NULL').get().c, 0, 'not auto-merged');
  // Re-reading the same provider row updates in place (the only auto-merge).
  const again = cal.applyProviderEvents({ sourceId: src.id, items: [{ ...item, etag: '"2"', summary: 'Show: Knuckleheads Saloon (late)' }] }, C(db));
  assert.equal(again.inserted, 0);
  assert.equal(again.updated, 1);
  assert.equal(db.prepare("SELECT count(*) AS c FROM events WHERE source = 'google'").get().c, 1);
  // Another artist's gig at the same venue is not a candidate.
  const other = ev.createEvent({ accountId: 'acc-felix', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads Saloon',
    localStart: '2026-10-18T19:00' }, C(db));
  assert.equal(other.candidates.length, 0);
});

test('merge keeps all links, listings and passes later calendar changes to the kept event', () => {
  const db = freshDb();
  const keep = ev.upsertFromProvider({ source: 'email', sourceRef: '<msg-2@booking>', accountId: 'acc-mel', type: 'show',
    title: 'Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event;
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const item = { id: 'gig2', status: 'confirmed', etag: '"1"', summary: 'Knuckleheads Saloon', location: 'Knuckleheads Saloon, Kansas City',
    start: { dateTime: '2026-10-18T20:00:00-05:00' }, end: { dateTime: '2026-10-18T22:00:00-05:00' } };
  cal.applyProviderEvents({ sourceId: src.id, items: [item] }, C(db));
  const drop = db.prepare("SELECT * FROM events WHERE source = 'google'").get();
  const contact = ev.upsertContact({ name: 'Jane Doe', email: 'jane@knuckleheads.example', org: 'Knuckleheads' }, C(db)).contact;
  ev.linkEvent({ eventId: keep.id, targetType: 'file', targetId: 'file-booking' }, C(db));
  ev.linkEvent({ eventId: drop.id, targetType: 'contact', targetId: contact.id, role: 'booker' }, C(db));
  ev.linkEvent({ eventId: drop.id, targetType: 'task', targetId: 'task-rider' }, C(db));
  ev.linkEvent({ eventId: drop.id, targetType: 'file', targetId: 'file-booking' }, C(db)); // same file on both
  ev.setListing({ eventId: drop.id, site: 'songkick' }, C(db));
  ev.setListing({ eventId: keep.id, site: 'bandsintown' }, C(db));
  ev.mergeEvents({ keepId: keep.id, dropId: drop.id }, C(db));
  const d = rm.getEvent({ id: keep.id }, { db }).event;
  assert.deepEqual(d.links.map((l) => `${l.targetType}:${l.targetId}`).sort(), ['contact:' + contact.id, 'file:file-booking', 'task:task-rider'].sort());
  assert.equal(d.contacts[0].name, 'Jane Doe');
  assert.deepEqual(d.listings.filter((l) => l.doneAt).map((l) => l.site).sort(), ['bandsintown', 'songkick']);
  assert.equal(d.city, 'Kansas City', 'empty fields filled from the absorbed event');
  assert.equal(rm.getEvent({ id: drop.id }, { db }).event.id, keep.id, 'a merged id resolves to the kept event');
  assert.equal(rm.listEvents({ from: '2026-10-18', to: '2026-10-18' }, { db }).events.length, 1, 'nothing appears twice');
  // The calendar moves the gig a day: the kept event follows; then cancels it.
  cal.applyProviderEvents({ sourceId: src.id, items: [{ ...item, etag: '"2"', start: { dateTime: '2026-10-19T20:00:00-05:00' }, end: { dateTime: '2026-10-19T22:00:00-05:00' } }] }, C(db));
  const moved = rm.listEvents({ from: '2026-10-01', to: '2026-10-31' }, { db }).events;
  assert.deepEqual(moved.map((v) => [v.id, v.centralDay]), [[keep.id, '2026-10-19']]);
  cal.applyProviderEvents({ sourceId: src.id, items: [{ id: 'gig2', status: 'cancelled' }] }, C(db));
  assert.equal(rm.listEvents({ from: '2026-10-01', to: '2026-10-31' }, { db }).events.length, 0);
  assert.equal(ev.mergeEvents({ keepId: keep.id, dropId: drop.id }, C(db)).already, true, 'merging the same pair again is a no-op');
});

test('soft-deleted events are hidden but restorable; a re-read does not resurrect them', () => {
  const db = freshDb();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const item = { id: 'gig3', status: 'confirmed', etag: '"1"', summary: 'The Truman', start: { dateTime: '2026-10-24T20:00:00-05:00' } };
  cal.applyProviderEvents({ sourceId: src.id, items: [item] }, C(db));
  const id = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  assert.equal(ev.softDeleteEvent({ id }, C(db)).ok, true);
  assert.equal(rm.listEvents({ from: '2026-10-24', to: '2026-10-24' }, { db }).events.length, 0);
  assert.equal(rm.nextUp({ now: NOW }, { db }).event, null);
  assert.deepEqual(rm.listDeletedEvents({}, { db }).events.map((v) => v.id), [id]);
  cal.applyProviderEvents({ sourceId: src.id, items: [{ ...item, etag: '"2"', summary: 'The Truman (sold out)' }] }, C(db));
  assert.equal(rm.listEvents({ from: '2026-10-24', to: '2026-10-24' }, { db }).events.length, 0, 'stays deleted');
  assert.equal(ev.restoreEvent({ id }, C(db)).ok, true);
  const [v] = rm.listEvents({ from: '2026-10-24', to: '2026-10-24' }, { db }).events;
  assert.equal(v.title, 'The Truman (sold out)');
});

test('travel and personal layers never reach reports, markers or Next up; markers are labels only', () => {
  const db = freshDb();
  const travel = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'travel@group', kind: 'travel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: travel.id, items: [
    { id: 'flight', status: 'confirmed', etag: '"1"', summary: 'Flight MCI-LHR', start: { dateTime: '2026-10-17T18:00:00-05:00' } },
  ] }, C(db));
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db));
  ev.createEvent({ accountId: 'acc-mel', type: 'press', title: 'KCUR interview', localStart: '2026-10-16T10:00' }, C(db));
  const all = rm.listEvents({ from: '2026-10-01', to: '2026-10-31' }, { db }).events;
  assert.equal(all.find((v) => v.title === 'Flight MCI-LHR').neverInReports, true);
  assert.equal(all.find((v) => v.title === 'Knuckleheads').neverInReports, false);
  const m = rm.chartMarkers({ accountId: 'acc-mel', from: '2026-10-01', to: '2026-10-31' }, { db }).markers;
  assert.deepEqual(m.map((x) => x.label), ['Oct 16 · KCUR interview', 'Oct 18 · Knuckleheads show']);
  for (const x of m) assert.doesNotMatch(x.label, /because|caus|drove|due to|boost|lift|led to|spike/i);
  assert.equal(rm.nextUp({ accountId: 'acc-mel', now: '2026-10-17T00:00:00Z' }, { db }).event.title, 'Knuckleheads');
  assert.equal(rm.nextUp({ now: '2026-10-17T00:00:00Z' }, { db }).event.title, 'Knuckleheads', 'flight is never Next up');
  const grid = loadEventCalendar({ from: '2026-10-01', to: '2026-10-31' }, { db });
  assert.equal(grid.layers.find((l) => l.key === 'travel').on, false);
  assert.equal(grid.layers.find((l) => l.key === 'travel').count, 1);
  assert.equal(grid.layers.find((l) => l.key === 'travel').inReports, false);
  assert.equal((grid.days['2026-10-17'] || { events: [] }).events.length, 0, 'optional layer off by default');
  const withTravel = loadEventCalendar({ from: '2026-10-01', to: '2026-10-31', layers: ['shows', 'travel'] }, { db });
  assert.equal(withTravel.days['2026-10-17'].events[0].calendarLayer, 'travel');
  assert.equal(withTravel.days['2026-10-16'], undefined, 'press switched off');
  // Unticking a calendar hides its events.
  cal.setSourceEnabled({ sourceId: travel.id, enabled: false }, C(db));
  assert.equal(rm.listEvents({ from: '2026-10-17', to: '2026-10-17' }, { db }).events.length, 0);
});

test('event calendar layers: releases, posts (Central day), both artists', () => {
  const db = freshDb();
  const t = NOW;
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, created_at, updated_at)
              VALUES ('rel-1', 'acc-felix', 'Night Drive', 'single', '2026-10-09', 'night-drive', ?, ?)`).run(t, t);
  const post = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, published_at, indexed_at)
                           VALUES (?, 'instagram', 'instagram', ?, ?, ?, ?)`);
  post.run('acc-mel', 'p1', 'c1', '2026-10-10T03:30:00.000Z', t); // 10:30 pm Oct 9 Central
  post.run('acc-mel', 'p2', 'c2', '2026-10-10T15:00:00.000Z', t);
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Knuckleheads', localStart: '2026-10-09T20:00' }, C(db));
  // A post stamped after now is not a dot (AL-cal C7), so the clock is pinned after them.
  const LATER = { db, now: '2026-11-01T00:00:00.000Z' };
  const both = loadEventCalendar({ from: '2026-10-01', to: '2026-10-31', accountIds: ['acc-mel', 'acc-felix'] }, LATER);
  assert.equal(both.days['2026-10-09'].releases[0].title, 'Night Drive');
  assert.equal(both.days['2026-10-09'].posts.count, 1);
  assert.equal(both.days['2026-10-10'].posts.count, 1);
  assert.equal(both.days['2026-10-09'].events.length, 1);
  const felix = loadEventCalendar({ from: '2026-10-01', to: '2026-10-31', accountIds: ['acc-felix'] }, LATER);
  assert.equal(felix.days['2026-10-09'].events.length, 0);
  assert.equal(felix.days['2026-10-09'].posts.count, 0);
  assert.equal(felix.days['2026-10-09'].releases.length, 1);
});

test('validation: bad zone, end before start, unknown artist, needs_reauth', () => {
  const db = freshDb();
  assert.throws(() => ev.createEvent({ title: 'x', localStart: '2026-10-01T10:00', tz: 'Mars/Olympus' }, C(db)), /time zone/);
  assert.throws(() => ev.createEvent({ title: 'x', localStart: '2026-10-01T10:00', localEnd: '2026-10-01T09:00' }, C(db)), /ends before/);
  assert.throws(() => ev.createEvent({ title: 'x', accountId: 'nope', localStart: '2026-10-01T10:00' }, C(db)), /Unknown artist/);
  assert.throws(() => ev.createEvent({ title: 'x', allDay: true, startDay: '2026-02-30' }, C(db)), /real start day/);
  assert.equal(db.prepare('SELECT count(*) AS c FROM events').get().c, 0, 'failed writes leave nothing behind');
  const src = cal.upsertSource({ accountEmail: 'Boss@Example.com', calendarId: 'shows@group' }, C(db)).source;
  assert.equal(src.account_email, 'boss@example.com');
  cal.recordSyncError({ sourceId: src.id, error: new Error('invalid_grant'), needsReauth: true }, C(db));
  assert.equal(db.prepare('SELECT needs_reauth FROM calendar_sync_state WHERE source_id = ?').get(src.id).needs_reauth, 1);
  // A malformed row is skipped, the rest still land and the token is kept.
  const r = cal.applyProviderEvents({ sourceId: src.id, nextSyncToken: 'tok', items: [
    { id: 'bad', status: 'confirmed', summary: 'No start' },
    { id: 'ok', status: 'confirmed', summary: 'Fine', start: { dateTime: '2026-10-05T19:00:00-05:00' } },
  ] }, C(db));
  assert.equal(r.skipped, 1);
  assert.equal(r.inserted, 1);
  const st = db.prepare('SELECT sync_token, needs_reauth FROM calendar_sync_state WHERE source_id = ?').get(src.id);
  assert.deepEqual([st.sync_token, st.needs_reauth], ['tok', 0]);
});
