'use strict';
require('../electron/calendar/artist-rules').DEFAULT_TITLE_RULES.push({ phrase: 'Frost and Feathers', artistName: 'Elias Thorne' });

// 1.7 Google Calendar read engine (electron/calendar/**), PLAN-1.7 §4.3,
// driven end to end against the in-process fake (tests/fixtures/fake-google):
// google-client -> sync-engine -> calendar-sync write model -> read models.
// No network: every request goes to the fake's fetchImpl.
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
const gc = require('../electron/calendar/google-client');
const engine = require('../electron/calendar/sync-engine');
const { createFakeGoogle } = require('./fixtures/fake-google');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-cal-engine-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `cal-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-10-01T00:00:00.000Z';
  for (const [id, name] of [['acc-mel', 'Elias Thorne'], ['acc-delia', 'Delia Marsh']]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, t, t);
  }
  return db;
}
const NOW = '2026-10-01T15:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const EMAIL = 'boss@greendoor.example';
const OCT = { from: '2026-10-01', to: '2026-10-31' };

function harness({ pageSize = 250 } = {}) {
  const db = freshDb();
  const g = createFakeGoogle({ pageSize });
  const sleeps = [];
  const tokenProvider = gc.makeRefreshTokenProvider({ clientId: 'cid', getRefreshToken: () => g.refreshToken, fetchImpl: g.fetchImpl, now: () => NOW_MS });
  const client = gc.createGoogleCalendarClient({
    tokenProvider, fetchImpl: g.fetchImpl, now: () => NOW_MS, rng: () => 0.5,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const deps = { client, db, now: NOW };
  return { db, g, client, deps, sleeps };
}

// The owner ticks a calendar and says what kind it is (Settings › Calendars).
async function connect(h, choices) {
  const found = await engine.discoverCalendars({ accountEmail: EMAIL }, h.deps);
  assert.equal(found.ok, true);
  const ids = {};
  for (const s of found.sources) {
    assert.equal(s.enabled, 0, 'a found calendar starts unticked');
    assert.equal(s.kind, 'personal', 'and personal');
    const c = choices[s.calendar_id];
    if (c) cal.upsertSource({ accountEmail: EMAIL, calendarId: s.calendar_id, enabled: true, ...c }, { db: h.db, now: NOW });
    ids[s.calendar_id] = s.id;
  }
  return ids;
}

// A real-shaped month: shows (all artists), a personal rehearsal series.
function seedMonth(g) {
  g.addCalendar('shows@group', { summary: 'Shows', timeZone: 'America/Chicago' });
  g.addCalendar('personal@group', { summary: 'Personal', timeZone: 'America/Chicago' });
  g.addEvent('shows@group', {
    id: 'gig-la', summary: 'Elias Thorne — The Echo',
    location: 'The Echo, 1822 Sunset Blvd, Los Angeles, CA 90026, USA',
    start: { dateTime: '2026-10-10T21:00:00-07:00', timeZone: 'America/Los_Angeles' },
    end: { dateTime: '2026-10-10T23:00:00-07:00', timeZone: 'America/Los_Angeles' },
  });
  g.addEvent('shows@group', {
    id: 'fest', summary: 'Frost and Feathers at Riverfest',
    start: { date: '2026-10-17' }, end: { date: '2026-10-19' },
  });
  g.addEvent('shows@group', {
    id: 'gig-kh', summary: 'Delia Marsh at Knuckleheads',
    location: 'Knuckleheads Saloon, 2715 Rochester St, Kansas City, MO 64120, USA',
    start: { dateTime: '2026-10-24T20:00:00-05:00' }, end: { dateTime: '2026-10-24T22:00:00-05:00' },
  });
  // Weekly rehearsal, Tuesdays 6 pm Central from Oct 6, four weeks.
  g.addWeekly('personal@group', { id: 'reh', summary: 'Band rehearsal', firstStart: '2026-10-06T23:00:00.000Z', durationMin: 120, tz: 'America/Chicago', count: 4 });
  g.cancelInstance('personal@group', 'reh', '2026-10-13T23:00:00.000Z');
  g.moveInstance('personal@group', 'reh', '2026-10-20T23:00:00.000Z', {
    start: { dateTime: '2026-10-22T00:00:00.000Z', timeZone: 'America/Chicago' },
    end: { dateTime: '2026-10-22T02:00:00.000Z', timeZone: 'America/Chicago' },
  });
}

const CHOICES = {
  'shows@group': { kind: 'shows', accountId: null },
  'personal@group': { kind: 'personal' },
};

function eventCount(db) {
  return db.prepare("SELECT count(*) AS c FROM events WHERE source = 'google'").get().c;
}

test('first full sync of a month: rehearsal series, cancelled + moved instance, LA gig, all-day festival, a duplicate to ask about', async () => {
  const h = harness();
  seedMonth(h.g);
  // He typed the Knuckleheads gig in by hand before connecting.
  const manual = ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads Saloon',
    localStart: '2026-10-24T20:00', tz: 'America/Chicago' }, { db: h.db, now: NOW }).event;
  const ids = await connect(h, CHOICES);

  const shows = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(shows.ok, true);
  assert.equal(shows.mode, 'full');
  assert.equal(shows.inserted, 3);
  // The first full read asks for 90 days back to 365 ahead, every instance, deletions included.
  const q = h.g.requests.find((r) => r.path.endsWith('/events')).query;
  assert.equal(q.singleEvents, 'true');
  assert.equal(q.showDeleted, 'true');
  assert.equal(q.timeMin, new Date(NOW_MS - 90 * 86400e3).toISOString());
  assert.equal(q.timeMax, new Date(NOW_MS + 365 * 86400e3).toISOString());

  // The duplicate is a candidate to ASK about: nothing merged.
  assert.equal(shows.candidates.length, 1);
  assert.equal(shows.candidates[0].candidate.id, manual.id);
  assert.equal(h.db.prepare('SELECT count(*) AS c FROM events WHERE merged_into IS NOT NULL').get().c, 0);

  const v = rm.listEvents(OCT, { db: h.db }).events;
  const by = (t) => v.find((x) => x.title === t);
  // Out-of-town gig: Central day and time, with its own local line.
  const la = by('Elias Thorne — The Echo');
  assert.equal(la.accountId, 'acc-mel', 'artist name in the title, all-artists calendar');
  assert.equal(la.type, 'show');
  assert.equal(la.tz, 'America/Los_Angeles');
  assert.equal(la.centralDay, '2026-10-10');
  assert.equal(la.central.time, '23:00');
  assert.match(la.local.label, /9:00 PM PDT local$/);
  assert.equal(la.venue, 'The Echo');
  assert.equal(la.city, 'Los Angeles');
  // All-day festival stays two dates; Frost and Feathers counts as Elias Thorne.
  const fest = by('Frost and Feathers at Riverfest');
  assert.equal(fest.allDay, true);
  assert.equal(fest.accountId, 'acc-mel');
  assert.equal(fest.centralDay, '2026-10-17');
  assert.equal(fest.centralEndDay, '2026-10-18');
  assert.equal(fest.local, null);
  assert.equal(by('Delia Marsh at Knuckleheads').accountId, 'acc-delia');
  assert.equal(v.filter((x) => x.centralDay === '2026-10-24').length, 2, 'both rows shown until he says "same gig"');

  const personal = await engine.syncSource(ids['personal@group'], h.deps);
  assert.equal(personal.ok, true);
  assert.equal(personal.inserted, 3, 'the cancelled instance is never created');
  const reh = rm.listEvents({ ...OCT, layers: ['personal'] }, { db: h.db }).events;
  assert.deepEqual(reh.map((x) => [x.centralDay, x.central.time]), [['2026-10-06', '18:00'], ['2026-10-21', '19:00'], ['2026-10-27', '18:00']]);
  assert.ok(reh.every((x) => x.neverInReports && x.type === 'other'));
  // The moved exception is the same instance row, not a new one.
  assert.equal(h.db.prepare("SELECT count(*) AS c FROM calendar_raw_events WHERE provider_event_id = 'reh'").get().c, 4);

  const st = h.db.prepare('SELECT sync_token, needs_reauth, full_sync_run FROM calendar_sync_state WHERE source_id = ?').get(ids['shows@group']);
  assert.ok(st.sync_token);
  assert.equal(st.full_sync_run, null);
  assert.deepEqual(rm.layerSafetyViolations({ db: h.db, deep: true }), []);
});

test('incremental sync: one event changed, one deleted', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  await engine.syncSource(ids['shows@group'], h.deps);
  const before = eventCount(h.db);
  h.g.requests.length = 0;

  h.g.editEvent('shows@group', 'gig-la', {
    summary: 'Elias Thorne — The Echo (late set)',
    start: { dateTime: '2026-10-10T22:30:00-07:00', timeZone: 'America/Los_Angeles' },
    end: { dateTime: '2026-10-11T00:30:00-07:00', timeZone: 'America/Los_Angeles' },
  });
  h.g.deleteEvent('shows@group', 'fest');
  const r = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'incremental');
  assert.equal(r.updated, 1);
  assert.equal(r.cancelled, 1);
  const q = h.g.requests.find((x) => x.path.endsWith('/events')).query;
  assert.ok(q.syncToken, 'an incremental read sends the token');
  assert.equal(q.timeMin, undefined, 'and never a window with it');
  const titles = rm.listEvents(OCT, { db: h.db }).events.map((x) => x.title).sort();
  assert.deepEqual(titles, ['Delia Marsh at Knuckleheads', 'Elias Thorne — The Echo (late set)']);
  const la = rm.listEvents(OCT, { db: h.db }).events.find((x) => x.title.startsWith('Elias'));
  assert.equal(la.central.time, '00:30');
  assert.equal(la.centralDay, '2026-10-11', 'the moved gig moves day in Central');
  assert.equal(eventCount(h.db), before, 'the deleted row is cancelled, not removed');
  // Nothing changed since: a quiet read.
  const quiet = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(quiet.inserted + quiet.updated + quiet.cancelled, 0);
});

test('410 Gone: the token is dropped, the calendar is read in full again, nothing twice', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  await engine.syncSource(ids['shows@group'], h.deps);
  await engine.syncSource(ids['personal@group'], h.deps);
  const events = eventCount(h.db);
  const raws = h.db.prepare('SELECT count(*) AS c FROM calendar_raw_events').get().c;

  h.g.expireSyncTokens();
  h.g.editEvent('shows@group', 'gig-kh', { summary: 'Delia Marsh at Knuckleheads (sold out)' });
  for (const id of [ids['shows@group'], ids['personal@group']]) {
    const r = await engine.syncSource(id, h.deps);
    assert.equal(r.ok, true);
    assert.equal(r.resynced, true);
    assert.equal(r.mode, 'full');
    assert.equal(r.inserted, 0, 'the full re-read lands on the same rows');
  }
  assert.equal(eventCount(h.db), events);
  assert.equal(h.db.prepare('SELECT count(*) AS c FROM calendar_raw_events').get().c, raws);
  const titles = rm.listEvents(OCT, { db: h.db }).events.map((x) => x.title);
  assert.equal(titles.filter((t) => t.startsWith('Delia Marsh')).length, 1);
  assert.ok(titles.includes('Delia Marsh at Knuckleheads (sold out)'));
  assert.equal(rm.listEvents({ ...OCT, layers: ['personal'] }, { db: h.db }).events.length, 3, 'the cancelled instance stays gone');
  // A fresh token was stored: the next read is incremental again.
  assert.equal(cal.getSyncPlan({ sourceId: ids['shows@group'] }, { db: h.db }).mode, 'incremental');
});

test('invalid_grant: needs sign-in, nothing lost, nothing read until he signs in again', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  await engine.syncSource(ids['shows@group'], h.deps);
  const token = h.db.prepare('SELECT sync_token FROM calendar_sync_state WHERE source_id = ?').get(ids['shows@group']).sync_token;
  const before = rm.listEvents(OCT, { db: h.db }).events.map((x) => x.title).sort();

  h.g.expireAccessTokens();
  h.g.revokeRefreshToken();
  const r = await engine.syncAccount({ accountEmail: EMAIL }, h.deps);
  assert.equal(r.ok, false);
  assert.ok(r.results.every((x) => x.needsReauth), 'one sign-in serves every calendar of the account');
  assert.equal(r.results[0].message, 'Google Calendar needs you to sign in again.');
  for (const id of Object.values(ids)) {
    const st = h.db.prepare('SELECT needs_reauth, last_error FROM calendar_sync_state WHERE source_id = ?').get(id);
    assert.equal(st.needs_reauth, 1);
    assert.equal(st.last_error, 'Google Calendar needs you to sign in again.');
  }
  const st = h.db.prepare('SELECT sync_token FROM calendar_sync_state WHERE source_id = ?').get(ids['shows@group']);
  assert.equal(st.sync_token, token, 'the token is kept');
  assert.deepEqual(rm.listEvents(OCT, { db: h.db }).events.map((x) => x.title).sort(), before, 'no data lost');

  // Asked again before signing in: no request at all.
  h.g.requests.length = 0;
  const again = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(again.mode, 'reauth');
  assert.equal(h.g.requests.length, 0);

  // He signs in again: the next read carries on from the kept token.
  h.g.restoreRefreshToken();
  engine.markSignedIn({ accountEmail: EMAIL }, h.deps);
  const back = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(back.ok, true);
  assert.equal(back.mode, 'incremental');
});

test('429 twice, then success: capped backoff with jitter, one read', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  h.g.failNext('/events', [{ status: 429 }, { status: 429 }]);
  const r = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(r.ok, true);
  assert.equal(r.inserted, 3);
  assert.equal(h.sleeps.length, 2);
  assert.deepEqual(h.sleeps, [375, 750], 'base 500 ms doubling, equal jitter (rng 0.5): never under half a step');
  assert.equal(h.g.requests.filter((x) => x.path.endsWith('/events')).length, 3);
});

test('the client: 403 rate limit backs off, 5xx retries 3 times, 401 refreshes once, tokens never logged', async () => {
  const h = harness();
  h.g.addCalendar('c@group');
  h.g.addEvent('c@group', { id: 'a', summary: 'A', start: { dateTime: '2026-10-05T20:00:00-05:00' }, end: { dateTime: '2026-10-05T21:00:00-05:00' } });
  const logged = [];
  const orig = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    orig[k] = console[k];
    console[k] = (...a) => { logged.push(a.map(String).join(' ')); };
  }
  try {
    h.g.failNext('/events', [{ status: 403, json: { error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }] } } }]);
    assert.equal((await h.client.listEvents({ calendarId: 'c@group' })).items.length, 1);
    assert.equal(h.sleeps.length, 1);

    h.g.failNext('/events', [{ status: 503 }, { status: 502 }, { status: 500 }, { status: 503 }]);
    const down = await h.client.listEvents({ calendarId: 'c@group' });
    assert.equal(down.error, 'gcal_unavailable');
    assert.equal(h.sleeps.length, 4, 'three retries after the first failure');

    h.g.failNext('/events', [{ status: 500 }, { error: 'timeout' }, { status: 502 }]);
    assert.equal((await h.client.listEvents({ calendarId: 'c@group' })).ok, true, 'recovers on the fourth try');

    h.g.failNext('/events', [{ status: 403, json: { error: { code: 403, errors: [{ reason: 'forbidden' }] } } }]);
    assert.equal((await h.client.listEvents({ calendarId: 'c@group' })).error, 'gcal_request_failed', 'a plain 403 is not retried');

    for (let i = 0; i < 6; i += 1) h.g.failNext('/events', [{ status: 429 }]);
    assert.equal((await h.client.listEvents({ calendarId: 'c@group' })).error, 'gcal_rate_limited');
    assert.ok(h.sleeps.every((ms) => ms <= 16000), 'backoff is capped');

    const tokenCalls = () => h.g.requests.filter((x) => x.path === '/token').length;
    const t0 = tokenCalls();
    h.g.expireAccessTokens();
    assert.equal((await h.client.listEvents({ calendarId: 'c@group' })).ok, true);
    assert.equal(tokenCalls(), t0 + 1, 'one refresh, then the retry');

    h.g.failNext('/events', [{ status: 401 }, { status: 401 }]);
    assert.equal((await h.client.listEvents({ calendarId: 'c@group' })).error, 'gcal_reauth_required', 'a second 401 is not retried');

    h.g.failNext('/events', [{ status: 410 }]);
    assert.equal((await h.client.listEvents({ calendarId: 'c@group', syncToken: 'st:0:1' })).error, 'gcal_sync_token_expired');
  } finally {
    for (const k of Object.keys(orig)) console[k] = orig[k];
  }
  assert.ok(!logged.some((l) => /at-\d|rt-good/.test(l)), 'no token in any log line');
  assert.equal(gc.CALENDAR_SCOPE, 'https://www.googleapis.com/auth/calendar.readonly');
});

test('3 pages: one full read across pages, the token stored with the last page only', async () => {
  const h = harness({ pageSize: 2 });
  h.g.addCalendar('shows@group');
  for (let d = 1; d <= 5; d += 1) {
    const day = `2026-10-${String(d * 4).padStart(2, '0')}`;
    h.g.addEvent('shows@group', { id: `g${d}`, summary: `Gig ${d}`, start: { dateTime: `${day}T20:00:00-05:00` }, end: { dateTime: `${day}T22:00:00-05:00` } });
  }
  const ids = await connect(h, { 'shows@group': { kind: 'shows', accountId: 'acc-mel' } });
  // Page 2 fails once (503 -> retried) and the read still completes.
  h.g.failNext('pageToken=p%3A0%3A2', [{ status: 503 }]);
  const r = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(r.ok, true);
  assert.equal(r.pages, 3);
  assert.equal(r.inserted, 5);
  assert.equal(rm.listEvents(OCT, { db: h.db }).events.length, 5);
  assert.ok(rm.listEvents(OCT, { db: h.db }).events.every((x) => x.accountId === 'acc-mel'));

  // A full read that dies on page 3 sweeps nothing and keeps no half token.
  cal.resetSyncToken({ sourceId: ids['shows@group'] }, { db: h.db, now: NOW });
  h.g.deleteEvent('shows@group', 'g1');
  h.g.failNext('pageToken=p%3A0%3A4', [{ status: 404 }]);
  const broken = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(broken.ok, false);
  assert.equal(rm.listEvents(OCT, { db: h.db }).events.length, 5, 'no sweep from a broken run');
  assert.equal(cal.getSyncPlan({ sourceId: ids['shows@group'] }, { db: h.db }).mode, 'full');
  const fixed = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(fixed.ok, true);
  assert.equal(rm.listEvents(OCT, { db: h.db }).events.length, 4);
});

test('an unticked calendar: its events are hidden, not deleted, and it is not read', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  await engine.syncSource(ids['shows@group'], h.deps);
  const count = eventCount(h.db);
  cal.setSourceEnabled({ sourceId: ids['shows@group'], enabled: false }, { db: h.db, now: NOW });
  assert.equal(rm.listEvents(OCT, { db: h.db }).events.length, 0);
  assert.equal(rm.chartMarkers({ ...OCT }, { db: h.db }).markers.length, 0);
  assert.equal(eventCount(h.db), count, 'hidden, not deleted');
  h.g.requests.length = 0;
  const r = await engine.syncSource(ids['shows@group'], h.deps);
  assert.equal(r.mode, 'skip');
  assert.equal(h.g.requests.length, 0);
  // A calendar he never ticked is never read either.
  const other = await engine.syncAccount({ accountEmail: EMAIL }, h.deps);
  assert.deepEqual(other.results.map((x) => x.sourceId), [ids['personal@group']]);
  cal.setSourceEnabled({ sourceId: ids['shows@group'], enabled: true }, { db: h.db, now: NOW });
  assert.equal(rm.listEvents({ ...OCT, layers: ['main'] }, { db: h.db }).events.length, 3, 'ticked again: back as they were');
});

test('personal and travel events never appear in report or marker queries', async () => {
  const h = harness();
  seedMonth(h.g);
  h.g.addCalendar('travel@group', { summary: 'Flights' });
  h.g.addEvent('travel@group', { id: 'fl', summary: 'Flight MCI → LAX (Elias Thorne)', start: { dateTime: '2026-10-09T14:00:00-05:00' }, end: { dateTime: '2026-10-09T16:00:00-07:00' } });
  // A personal entry that looks exactly like a show.
  h.g.addEvent('personal@group', { id: 'p-gig', summary: 'Elias Thorne at Knuckleheads', location: 'Knuckleheads Saloon', start: { dateTime: '2026-10-30T20:00:00-05:00' }, end: { dateTime: '2026-10-30T22:00:00-05:00' } });
  const ids = await connect(h, { ...CHOICES, 'travel@group': { kind: 'travel', accountId: 'acc-mel' } });
  const r = await engine.syncAccount({ accountEmail: EMAIL }, h.deps);
  assert.equal(r.ok, true);
  assert.equal(r.results.length, 3);
  const unsafe = new Set(h.db.prepare(`SELECT r.event_id FROM calendar_raw_events r JOIN calendar_sources s ON s.id = r.source_id
                                         WHERE s.kind IN ('travel', 'personal') AND r.event_id IS NOT NULL`).all().map((x) => x.event_id));
  assert.equal(unsafe.size, 5, 'three rehearsals, the personal look-alike, the flight');
  for (const acc of [null, 'acc-mel', 'acc-delia']) {
    for (const m of rm.chartMarkers({ accountId: acc, ...OCT }, { db: h.db }).markers) assert.ok(!unsafe.has(m.eventId));
    for (const v of rm.listEvents({ ...OCT, accountIds: acc ? [acc] : null, layers: ['main'] }, { db: h.db }).events) assert.ok(!unsafe.has(v.id));
    for (const at of ['2026-10-01T12:00:00Z', '2026-10-09T12:00:00Z', '2026-10-25T12:00:00Z']) {
      const nx = rm.nextUp({ accountId: acc, now: at }, { db: h.db }).event;
      assert.ok(!nx || !unsafe.has(nx.id));
    }
  }
  // The look-alike is never offered as a duplicate of a show either.
  assert.ok(!r.results.some((x) => (x.candidates || []).some((c) => unsafe.has(c.eventId) || unsafe.has(c.candidate.id))));
  assert.deepEqual(rm.layerSafetyViolations({ db: h.db, deep: true }), []);
  assert.deepEqual(rm.layerSafetyViolations({ db: h.db }), []);
  // They are on their own layers in the calendar view.
  assert.equal(rm.listEvents({ ...OCT, layers: ['travel'] }, { db: h.db }).events.length, 1);
  assert.equal(rm.listEvents({ ...OCT, layers: ['personal'] }, { db: h.db }).events.length, 4);
});

test('discoverCalendars never re-ticks or re-kinds a calendar; it refreshes the name and zone', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  h.g.calendars.get('shows@group').summary = 'Shows 2026';
  h.g.calendars.get('shows@group').timeZone = 'America/New_York';
  const again = await engine.discoverCalendars({ accountEmail: EMAIL }, h.deps);
  assert.equal(again.created, 0);
  const s = again.sources.find((x) => x.id === ids['shows@group']);
  assert.equal(s.kind, 'shows');
  assert.equal(s.enabled, 1);
  assert.equal(s.display_name, 'Shows 2026');
  assert.equal(s.time_zone, 'America/New_York');
});

test('a title rule survives re-mapping the calendar artist; calendar-artist events follow it', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, { 'shows@group': { kind: 'shows', accountId: 'acc-delia' } });
  await engine.syncSource(ids['shows@group'], h.deps);
  const acc = () => Object.fromEntries(rm.listEvents(OCT, { db: h.db }).events.map((x) => [x.title, x.accountId]));
  assert.deepEqual(acc(), {
    'Elias Thorne — The Echo': 'acc-delia', // the calendar's artist wins over a name in the title
    'Frost and Feathers at Riverfest': 'acc-mel', // an explicit title rule wins over the calendar
    'Delia Marsh at Knuckleheads': 'acc-delia',
  });
  cal.setSourceArtist({ sourceId: ids['shows@group'], accountId: null }, { db: h.db, now: NOW });
  // All artists now: the same decision a sync makes (a name in the title counts).
  const allArtists = {
    'Elias Thorne — The Echo': 'acc-mel',
    'Frost and Feathers at Riverfest': 'acc-mel',
    'Delia Marsh at Knuckleheads': 'acc-delia',
  };
  assert.deepEqual(acc(), allArtists);
  // An unrelated Google edit (notes only) changes no artist.
  for (const id of ['gig-la', 'fest', 'gig-kh']) h.g.editEvent('shows@group', id, { description: 'load-in 5pm' });
  assert.equal((await engine.syncSource(ids['shows@group'], h.deps)).updated, 3);
  assert.deepEqual(acc(), allArtists);
});

// Critic repro r1-artist-flip: re-map, then an unrelated edit, must not flip the artist.
test('re-mapping a calendar agrees with the title rules, and a later notes-only edit never flips it back', async () => {
  const h = harness();
  h.g.addCalendar('shows@group');
  h.g.addEvent('shows@group', { id: 'echo', summary: 'Elias Thorne — The Echo', start: { dateTime: '2026-10-10T21:00:00-07:00' }, end: { dateTime: '2026-10-10T23:00:00-07:00' } });
  h.g.addEvent('shows@group', { id: 'felix', summary: 'Frost and Feathers live', start: { dateTime: '2026-10-12T21:00:00-05:00' }, end: { dateTime: '2026-10-12T23:00:00-05:00' } });
  const ids = await connect(h, { 'shows@group': { kind: 'shows', accountId: 'acc-mel' } });
  await engine.syncSource(ids['shows@group'], h.deps);
  const acc = () => Object.fromEntries(rm.listEvents(OCT, { db: h.db }).events.map((x) => [x.title, x.accountId]));
  const notesEdit = async (tag) => {
    for (const id of ['echo', 'felix']) h.g.editEvent('shows@group', id, { description: tag });
    await engine.syncSource(ids['shows@group'], h.deps);
  };
  cal.setSourceArtist({ sourceId: ids['shows@group'], accountId: 'acc-delia' }, { db: h.db, now: NOW });
  const delia = { 'Elias Thorne — The Echo': 'acc-delia', 'Frost and Feathers live': 'acc-mel' };
  assert.deepEqual(acc(), delia, 'the title rule keeps Frost and Feathers with Elias');
  await notesEdit('a');
  assert.deepEqual(acc(), delia);
  cal.setSourceArtist({ sourceId: ids['shows@group'], accountId: null }, { db: h.db, now: NOW });
  const all = { 'Elias Thorne — The Echo': 'acc-mel', 'Frost and Feathers live': 'acc-mel' };
  assert.deepEqual(acc(), all);
  await notesEdit('b');
  assert.deepEqual(acc(), all);
  // A hand-set artist survives every re-map and edit.
  const echo = rm.listEvents(OCT, { db: h.db }).events.find((x) => x.title === 'Elias Thorne — The Echo');
  ev.updateEvent({ id: echo.id, accountId: 'acc-delia' }, { db: h.db, now: NOW });
  cal.setSourceArtist({ sourceId: ids['shows@group'], accountId: 'acc-mel' }, { db: h.db, now: NOW });
  await notesEdit('c');
  assert.equal(acc()['Elias Thorne — The Echo'], 'acc-delia');
  // Changed title rules: reapplyArtists runs the new decision over stored rows.
  const { makeArtistFor } = require('../electron/calendar/artist-rules');
  const accounts = h.db.prepare('SELECT id, name FROM accounts').all();
  const r = cal.reapplyArtists({ artistFor: makeArtistFor({ accounts, titleRules: [{ phrase: 'Frost and Feathers', artistName: 'Delia Marsh' }] }) }, { db: h.db, now: NOW });
  assert.equal(r.reprojected, 1);
  assert.equal(acc()['Frost and Feathers live'], 'acc-delia');
});

test('two reads of one calendar at once share one read', async () => {
  const h = harness();
  seedMonth(h.g);
  const ids = await connect(h, CHOICES);
  const [a, b] = await Promise.all([engine.syncSource(ids['shows@group'], h.deps), engine.syncSource(ids['shows@group'], h.deps)]);
  assert.equal(a, b);
  assert.equal(h.g.requests.filter((x) => x.path.endsWith('/events')).length, 1);
});

test('a full re-read months later keeps gigs older than its 90-day window', async () => {
  const h = harness();
  h.g.addCalendar('shows@group');
  h.g.addEvent('shows@group', { id: 'old', summary: 'Summer gig', start: { dateTime: '2026-08-15T20:00:00-05:00' }, end: { dateTime: '2026-08-15T22:00:00-05:00' } });
  h.g.addEvent('shows@group', { id: 'new', summary: 'Winter gig', start: { dateTime: '2027-01-15T20:00:00-06:00' }, end: { dateTime: '2027-01-15T22:00:00-06:00' } });
  const ids = await connect(h, { 'shows@group': { kind: 'shows', accountId: 'acc-mel' } });
  assert.equal((await engine.syncSource(ids['shows@group'], h.deps)).inserted, 2);
  // Four months on, the token expires: the re-read window no longer reaches August.
  const later = Date.parse('2027-02-01T15:00:00.000Z');
  const tokenProvider = gc.makeRefreshTokenProvider({ clientId: 'cid', getRefreshToken: () => h.g.refreshToken, fetchImpl: h.g.fetchImpl, now: () => later });
  const client = gc.createGoogleCalendarClient({ tokenProvider, fetchImpl: h.g.fetchImpl, now: () => later, sleep: async () => {} });
  h.g.expireSyncTokens();
  h.g.deleteEvent('shows@group', 'new');
  const r = await engine.syncSource(ids['shows@group'], { client, db: h.db, now: '2027-02-01T15:00:00.000Z' });
  assert.equal(r.ok, true);
  assert.equal(r.resynced, true);
  const titles = rm.listEvents({ from: '2026-08-01', to: '2027-01-31' }, { db: h.db }).events.map((x) => x.title);
  assert.deepEqual(titles, ['Summer gig'], 'the August gig stays; the deleted January one is gone');
});
