'use strict';

// 1.7 events + calendar, follow-through (night 2, FT-EVENTS):
//   S1-S3  a stand-in row shows the OWNER's edits to the kept event (title,
//          venue, time, artist, type, sheet facts), everywhere the views read.
//   R1-R4  connectors/fetch.js passes allow-listed response headers on
//          (retry-after only), and the Google client honours Retry-After
//          end to end through the real helper (seconds and HTTP-date, capped).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const ev = require('../electron/v2/write-models/events');
const cal = require('../electron/v2/write-models/calendar-sync');
const rm = require('../electron/v2/read-models/events-read-model');
const ecal = require('../electron/v2/read-models/event-calendar-read-model');
const fetchHelper = require('../electron/connectors/fetch');
const gc = require('../electron/calendar/google-client');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-ft-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `ft-${n}.sqlite`));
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

// A Google gig (kept) with a booking email merged into it.
function keptGoogleWithEmail(db) {
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', displayName: 'Shows', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', { location: 'Knuckleheads, Kansas City' })] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-1', title: 'Knuckleheads w/ Elias (email)', type: 'show', accountId: 'acc-mel',
    venue: 'Knuckleheads Saloon', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.updateEvent({ id: e, billedAs: 'Elias (from the email)' }, C(db));
  ev.mergeEvents({ keepId: g, dropId: e }, C(db));
  return { src, g, e };
}

const view = (db) => {
  const v = rm.listEvents(OCT, { db }).events;
  assert.equal(v.length, 1, 'one merged group, one row');
  return v[0];
};
const facts = (v) => ({ title: v.title, venue: v.venue, startsAt: v.startsAt, accountId: v.accountId, type: v.type, billedAs: v.billedAs, centralDay: v.centralDay });

test('S1: the owner\'s edits to a kept calendar event win in its stand-in (title, venue, time, artist, type, billed as)', () => {
  const db = freshDb();
  const { src, g, e } = keptGoogleWithEmail(db);
  ev.updateEvent({ id: g, title: 'Elias — Knuckleheads late set', venue: 'Knuckleheads Garage', localStart: '2026-10-18T21:30',
    accountId: 'acc-delia', type: 'press', billedAs: 'Elias Trio' }, C(db));
  assert.deepEqual(JSON.parse(row(db, g).owner_fields), ['account_id', 'time', 'title', 'type', 'venue']);
  const kept = view(db);
  assert.equal(kept.id, g);
  // The calendar is unticked: the email row stands in for the group.
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  const standIn = view(db);
  assert.deepEqual([standIn.id, standIn.groupId], [e, g], 'the email row stands in');
  const want = {
    title: 'Elias — Knuckleheads late set', venue: 'Knuckleheads Garage', startsAt: '2026-10-19T02:30:00.000Z',
    accountId: 'acc-delia', type: 'press', billedAs: 'Elias Trio', centralDay: '2026-10-18',
  };
  assert.deepEqual(facts(kept), want);
  assert.deepEqual(facts(standIn), want, 'the stand-in shows what he wrote, not the email\'s copy');
  // getEvent, the artist filter, chart markers and Next up read the same values.
  assert.deepEqual(facts(rm.getEvent({ id: g }, { db }).event), want);
  assert.deepEqual(facts(rm.getEvent({ id: e }, { db }).event), want);
  assert.equal(rm.listEvents({ ...OCT, accountIds: ['acc-mel'] }, { db }).events.length, 0, 'no longer Elias\'s');
  assert.equal(rm.listEvents({ ...OCT, accountIds: ['acc-delia'] }, { db }).events.length, 1);
  assert.equal(rm.getEvent({ id: g }, { db }).event.provider.artistReason, 'owner');
  const nu = rm.nextUp({ now: new Date('2026-10-02T00:00:00Z') }, { db }).event;
  assert.deepEqual([nu && nu.id, nu && nu.title, nu && nu.startsAt], [e, want.title, want.startsAt], 'Next up');
  const mk = rm.chartMarkers(OCT, { db }).markers;
  assert.equal(mk.length, 1);
  assert.equal(mk[0].label, `Oct 18 · ${want.title}`, 'chart marker label uses his title');
  const day = ecal.loadEventCalendar(OCT, { db }).days[want.centralDay];
  assert.deepEqual(day.events.map((x) => [x.id, x.title, x.venue, x.startsAt]), [[e, want.title, want.venue, want.startsAt]], 'calendar day');
  assert.deepEqual(rm.layerSafetyViolations({ db, deep: true }), []);
});

test('S2: fields he never touched still come from the stand-in; artist "all artists" set by him stays all artists', () => {
  const db = freshDb();
  const { src, g, e } = keptGoogleWithEmail(db);
  ev.updateEvent({ id: g, accountId: null }, C(db));
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  const v = view(db);
  assert.equal(v.id, e);
  assert.equal(v.accountId, null, 'his "all artists" wins over the email\'s artist');
  assert.equal(v.title, 'Knuckleheads w/ Elias (email)', 'title untouched: the stand-in\'s own');
  assert.equal(v.venue, 'Knuckleheads Saloon');
  assert.equal(v.startsAt, '2026-10-19T01:00:00.000Z');
  assert.equal(v.billedAs, 'Elias (from the email)', 'no group value: the stand-in\'s own sheet fact');
});

test('S3: a later Google read that moves the time ends his time mark; his content edits stay his', () => {
  const db = freshDb();
  const { src, g, e } = keptGoogleWithEmail(db);
  ev.updateEvent({ id: g, title: 'Owner title', localStart: '2026-10-18T21:30' }, C(db));
  assert.deepEqual(JSON.parse(row(db, g).owner_fields), ['time', 'title']);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', {
    etag: '"2"', start: { dateTime: '2026-10-18T19:00:00-05:00' }, end: { dateTime: '2026-10-18T22:00:00-05:00' },
  })] }, C(db));
  assert.deepEqual(JSON.parse(row(db, g).owner_fields), ['title'], 'the calendar owns the time again');
  assert.equal(view(db).startsAt, '2026-10-19T00:00:00.000Z');
  assert.equal(view(db).title, 'Owner title');
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  const v = view(db);
  assert.deepEqual([v.id, v.title], [e, 'Owner title']);
  // A provider read with the same time leaves a fresh time mark alone.
  cal.setSourceEnabled({ sourceId: src.id, enabled: true }, C(db));
  ev.updateEvent({ id: g, localStart: '2026-10-18T19:00' }, C(db));
  assert.deepEqual(JSON.parse(row(db, g).owner_fields), ['title'], 'no change of time, no mark');
});

test('S4: a time moved onto the kept row by a merged-in Google row also ends his time mark', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const em = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-9', title: 'Booked', type: 'show', accountId: 'acc-mel',
    localStart: '2026-10-18T20:00' }, C(db)).event.id;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18')] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  ev.mergeEvents({ keepId: em, dropId: g }, C(db));
  ev.updateEvent({ id: em, localStart: '2026-10-18T21:00' }, C(db));
  assert.deepEqual(JSON.parse(row(db, em).owner_fields), ['time']);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', {
    etag: '"2"', start: { dateTime: '2026-10-18T19:30:00-05:00' }, end: { dateTime: '2026-10-18T22:00:00-05:00' },
  })] }, C(db));
  assert.equal(row(db, em).owner_fields, null);
  assert.equal(row(db, em).starts_at, '2026-10-19T00:30:00.000Z');
});

test('S5: billed-as he cleared on the group stays cleared in the stand-in', () => {
  const db = freshDb();
  const { src, g, e } = keptGoogleWithEmail(db);
  assert.equal(view(db).billedAs, 'Elias (from the email)', 'the merge filled the group');
  ev.updateEvent({ id: g, billedAs: null }, C(db));
  assert.equal(view(db).billedAs, null, 'kept view: cleared');
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  const v = view(db);
  assert.equal(v.id, e);
  assert.equal(v.billedAs, null, 'the member\'s old copy does not come back');
  assert.equal(rm.getEvent({ id: e }, { db }).event.billedAs, null);
});

test('S6: a milestone he cleared on the group stays cleared in the stand-in', () => {
  // The member carries a milestone before the merge.
  const db2 = freshDb();
  const s2 = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db2)).source;
  cal.applyProviderEvents({ sourceId: s2.id, items: [gig('Presave', '2026-10-18')] }, C(db2));
  const g2 = db2.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const e2 = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-2', title: 'Presave email', type: 'show', accountId: 'acc-mel',
    localStart: '2026-10-18T20:00' }, C(db2)).event.id;
  ev.updateEvent({ id: e2, milestone: 'presave_opens' }, C(db2));
  ev.mergeEvents({ keepId: g2, dropId: e2 }, C(db2));
  assert.equal(view(db2).milestone, 'presave_opens', 'the merge filled the group');
  ev.updateEvent({ id: g2, milestone: null }, C(db2));
  assert.equal(view(db2).milestone, null);
  cal.setSourceEnabled({ sourceId: s2.id, enabled: false }, C(db2));
  const v = view(db2);
  assert.equal(v.id, e2);
  assert.equal(v.milestone, null, 'the member\'s old milestone does not come back');
});

test('S7: calendar re-marked personal, Google renames, the email is read again: his title and venue stay everywhere', () => {
  const db = freshDb();
  const { src, g, e } = keptGoogleWithEmail(db);
  ev.updateEvent({ id: g, title: 'Owner title', venue: 'Owner venue' }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', { etag: '"2"', summary: 'Google renamed', location: 'Elsewhere' })] }, C(db));
  assert.equal(view(db).title, 'Owner title');
  cal.setSourceKind({ sourceId: src.id, kind: 'personal' }, C(db));
  ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-1', title: 'Email v2', type: 'show', accountId: 'acc-mel',
    venue: 'Email venue 2', localStart: '2026-10-18T20:00' }, C(db));
  const v = rm.listEvents({ ...OCT, layers: ['main'] }, { db }).events;
  assert.deepEqual(v.map((x) => [x.id, x.title, x.venue]), [[e, 'Owner title', 'Owner venue']]);
  assert.equal(rm.nextUp({ now: new Date('2026-10-02T00:00:00Z') }, { db }).event.title, 'Owner title');
  const mk = rm.chartMarkers(OCT, { db }).markers;
  assert.equal(mk.length, 1);
  assert.match(mk[0].label, /Owner venue/);
  assert.equal(rm.getEvent({ id: e }, { db }).event.title, 'Owner title');
  const evs = Object.values(ecal.loadEventCalendar(OCT, { db }).days).flatMap((d) => d.events);
  assert.deepEqual(evs.filter((x) => x.layer === 'main').map((x) => x.title), ['Owner title']);
  assert.deepEqual(rm.layerSafetyViolations({ db, deep: true }), []);
});

test('H1: a hold on a travel or personal calendar is never counted in that layer; it shows as detail.holds', () => {
  for (const kind of ['travel', 'personal']) {
    const db = freshDb();
    const src = cal.upsertSource({ ...BOSS, calendarId: `${kind}@group`, kind, accountId: 'acc-mel' }, C(db)).source;
    cal.applyProviderEvents({ sourceId: src.id, items: [gig('T', '2026-10-20', { status: 'tentative' })] }, C(db));
    const c = ecal.loadEventCalendar({ ...OCT, layers: [kind] }, { db });
    const layer = c.layers.find((l) => l.key === kind);
    assert.deepEqual([layer.count, layer.detail && layer.detail.holds], [0, 1], kind);
    assert.equal(c.days['2026-10-20'].events[0].tentative, true, `${kind}: still drawn, as a hold`);
    cal.applyProviderEvents({ sourceId: src.id, items: [gig('T', '2026-10-20', { etag: '"T-2"', status: 'confirmed' })] }, C(db));
    const c2 = ecal.loadEventCalendar({ ...OCT, layers: [kind] }, { db }).layers.find((l) => l.key === kind);
    assert.deepEqual([c2.count, c2.detail.holds], [1, 0], `${kind}: confirmed counts`);
  }
});

// ---- Retry-After ---------------------------------------------------------------

async function withServer(handler, fn) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}

test('R1: the fetch helper passes Retry-After on, and only allow-listed headers', async () => {
  assert.deepEqual([...fetchHelper.PASSED_HEADERS], ['retry-after']);
  await withServer((req, res) => {
    res.statusCode = 429;
    res.setHeader('Retry-After', '7');
    res.setHeader('Set-Cookie', 'sid=secret');
    res.setHeader('X-Debug', 'nope');
    res.setHeader('Content-Type', 'application/json');
    res.end('{"error":"slow down"}');
  }, async (base) => {
    const r = await fetchHelper._fetchWithTimeout(`${base}/x`, { timeoutMs: 2000 });
    assert.deepEqual([r.ok, r.status, r.json], [false, 429, { error: 'slow down' }]);
    assert.deepEqual(r.headers, { 'retry-after': '7' });
    assert.ok(Object.isFrozen(r.headers));
  });
  await withServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('{"a":1}'); }, async (base) => {
    const r = await fetchHelper._fetchWithTimeout(`${base}/x`, { timeoutMs: 2000 });
    assert.deepEqual(r, { ok: true, status: 200, json: { a: 1 }, headers: {} }, 'no Retry-After: an empty object');
  });
  // A transport failure keeps its typed shape (no headers key).
  const dead = await fetchHelper._fetchWithTimeout('http://127.0.0.1:0/never', { timeoutMs: 500 });
  assert.deepEqual(Object.keys(dead).sort(), ['error', 'status']);
});

test('R2: the Google client honours a server\'s Retry-After through the real fetch helper, capped', async () => {
  let hits = 0;
  const waits = ['3', '600'];
  await withServer((req, res) => {
    hits += 1;
    res.setHeader('Content-Type', 'application/json');
    if (hits <= waits.length) {
      res.statusCode = 429;
      res.setHeader('Retry-After', waits[hits - 1]);
      res.end('{}');
      return;
    }
    res.end(JSON.stringify({ items: [{ id: 'cal@g', summary: 'Shows' }] }));
  }, async (base) => {
    const sleeps = [];
    const client = gc.createGoogleCalendarClient({
      tokenProvider: { getAccessToken: async () => ({ accessToken: 'test-token' }) },
      fetchImpl: (url, opts) => fetchHelper._fetchWithTimeout(url.replace(gc.API_BASE, base), { ...opts, timeoutMs: 2000 }),
      sleep: async (ms) => { sleeps.push(ms); },
      rng: () => 0,
    });
    const r = await client.listCalendars();
    assert.equal(r.ok, true);
    assert.deepEqual(r.items.map((c) => c.id), ['cal@g']);
    assert.deepEqual(sleeps, [3000, 16000], 'Retry-After raises the wait, still capped at 16 s');
  });
});

test('R3: a 503 with an HTTP-date Retry-After waits until that time (capped)', async () => {
  const now = Date.parse('2026-10-01T15:00:00Z');
  assert.equal(gc.retryAfterMs({ headers: { 'retry-after': 'Thu, 01 Oct 2026 15:00:05 GMT' } }, () => now), 5000);
  assert.equal(gc.retryAfterMs({ headers: { 'retry-after': 'Thu, 01 Oct 2026 14:59:00 GMT' } }, () => now), 0, 'a past date: no extra wait');
  assert.equal(gc.retryAfterMs({ headers: { 'retry-after': 'soon' } }, () => now), 0);
  assert.equal(gc.retryAfterMs({ headers: { 'retry-after': '-4' } }, () => now), 0);
  assert.equal(gc.retryAfterMs({ headers: {} }, () => now), 0);
  assert.equal(gc.retryAfterMs({}, () => now), 0);
  assert.equal(gc.retryAfterMs({ headers: new Headers({ 'Retry-After': '2' }) }, () => now), 2000);
  let hits = 0;
  await withServer((req, res) => {
    hits += 1;
    res.setHeader('Content-Type', 'application/json');
    if (hits === 1) {
      res.statusCode = 503;
      res.setHeader('Retry-After', new Date(now + 4000).toUTCString());
      res.end('{}');
      return;
    }
    res.end('{"items":[]}');
  }, async (base) => {
    const sleeps = [];
    const client = gc.createGoogleCalendarClient({
      tokenProvider: { getAccessToken: async () => ({ accessToken: 'test-token' }) },
      fetchImpl: (url, opts) => fetchHelper._fetchWithTimeout(url.replace(gc.API_BASE, base), { ...opts, timeoutMs: 2000 }),
      sleep: async (ms) => { sleeps.push(ms); },
      rng: () => 0,
      now: () => now,
    });
    assert.equal((await client.listCalendars()).ok, true);
    assert.deepEqual(sleeps, [4000]);
  });
});
