'use strict';

// Google Calendar engine, revision 1 (PLAN-1.7 §4.3). Each critic repro from
// the first review is pinned here so the bug cannot come back:
//   M2  an oversized raw payload and a moved-early instance survive a later
//       windowed re-read; the sweep decides from the projected event.
//   M3  an update that moves a Google event onto a hand-entered gig asks
//       "Same gig?"; pendingDuplicates keeps every open question.
//   L1  a series ended or split ("this and all following"); the fake keeps
//       6 pm across a clock change and filters timeMin by end time.
//   L2  backoff never retries at once, a daily quota is not retried,
//       Retry-After is honoured.
//   L4  authorize() checks the granted scope; discoverCalendars learns the
//       account email from the primary calendar.
//   L5  a runaway incremental read falls back to one full read.
// Plus a seeded random sequence test (edits, cancels, moves, deletes, 410s,
// page sizes) that compares the projection with the fake after every step.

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
const gc = require('../electron/calendar/google-client');
const engine = require('../electron/calendar/sync-engine');
const { createFakeGoogle } = require('./fixtures/fake-google');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-cal-rev1-'));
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

function clientAt(g, nowMs, extra = {}) {
  const sleeps = [];
  const tokenProvider = gc.makeRefreshTokenProvider({ clientId: 'cid', getRefreshToken: () => g.refreshToken, fetchImpl: g.fetchImpl, now: () => nowMs });
  const client = gc.createGoogleCalendarClient({
    tokenProvider, fetchImpl: g.fetchImpl, now: () => nowMs, rng: () => 0.5,
    sleep: async (ms) => { sleeps.push(ms); }, ...extra,
  });
  return { client, sleeps };
}

function harness({ pageSize = 250, rng } = {}) {
  const db = freshDb();
  const g = createFakeGoogle({ pageSize });
  const { client, sleeps } = clientAt(g, NOW_MS, rng ? { rng } : {});
  return { db, g, client, sleeps, deps: { client, db, now: NOW } };
}

async function connect(h, choices) {
  const found = await engine.discoverCalendars({ accountEmail: EMAIL }, h.deps);
  assert.equal(found.ok, true);
  const ids = {};
  for (const s of found.sources) {
    const c = choices[s.calendar_id];
    if (c) cal.upsertSource({ accountEmail: EMAIL, calendarId: s.calendar_id, enabled: true, ...c }, { db: h.db, now: NOW });
    ids[s.calendar_id] = s.id;
  }
  return ids;
}

const titles = (h, range = OCT) => rm.listEvents(range, { db: h.db }).events.map((x) => x.title);
const eventRequests = (g) => g.requests.filter((x) => x.path.endsWith('/events'));

// ---- M2 ------------------------------------------------------------------------

test('M2: an old gig with a huge guest list survives a 410 re-read months later; its payload stays parseable', async () => {
  const h = harness();
  h.g.addCalendar('s@g');
  h.g.addEvent('s@g', {
    id: 'old', summary: 'Summer gig', description: 'x'.repeat(10),
    attendees: Array.from({ length: 1500 }, (_, i) => ({ email: `person${i}@example.com`, responseStatus: 'accepted', displayName: `Person number ${i}` })),
    start: { dateTime: '2026-08-15T20:00:00-05:00' }, end: { dateTime: '2026-08-15T22:00:00-05:00' },
  });
  const ids = await connect(h, { 's@g': { kind: 'shows', accountId: 'acc-mel' } });
  await engine.syncSource(ids['s@g'], h.deps);
  const raw = h.db.prepare('SELECT payload_json FROM calendar_raw_events').get().payload_json;
  assert.ok(raw.length <= cal.MAX_PAYLOAD_CHARS);
  const p = JSON.parse(raw);
  assert.equal(p.summary, 'Summer gig');
  assert.equal(p.start.dateTime, '2026-08-15T20:00:00-05:00');
  assert.equal(p.attendees, undefined, 'the bulky field went, not the JSON');

  const later = Date.parse('2027-02-01T15:00:00.000Z');
  h.g.expireSyncTokens();
  const r = await engine.syncSource(ids['s@g'], { client: clientAt(h.g, later).client, db: h.db, now: '2027-02-01T15:00:00.000Z' });
  assert.equal(r.ok, true);
  assert.equal(r.resynced, true);
  assert.equal(r.cancelled, 0);
  assert.deepEqual(titles(h, { from: '2026-08-01', to: '2026-08-31' }), ['Summer gig']);
});

test('M2: an instance moved to before the window is kept by the next windowed re-read', async () => {
  const h = harness();
  h.g.addCalendar('s@g');
  h.g.addEvent('s@g', { id: 'gig', summary: 'Moved gig', start: { dateTime: '2026-10-20T20:00:00-05:00' }, end: { dateTime: '2026-10-20T22:00:00-05:00' } });
  const ids = await connect(h, { 's@g': { kind: 'shows', accountId: 'acc-mel' } });
  await engine.syncSource(ids['s@g'], h.deps);
  // Moved back to May (a correction): the incremental read picks the move up.
  h.g.editEvent('s@g', 'gig', { start: { dateTime: '2026-05-20T20:00:00-05:00' }, end: { dateTime: '2026-05-20T22:00:00-05:00' } });
  assert.equal((await engine.syncSource(ids['s@g'], h.deps)).updated, 1);
  // A 410 re-read (90 days back = July) does not return it: it must not be swept.
  h.g.expireSyncTokens();
  const r = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(r.resynced, true);
  assert.equal(r.cancelled, 0);
  assert.deepEqual(titles(h, { from: '2026-05-01', to: '2026-05-31' }), ['Moved gig']);
});

test('M2: sweepable decides from the projected times with a day of margin; unknown is never swept', () => {
  const lo = Date.parse('2026-07-03T15:00:00.000Z');
  const hi = Date.parse('2027-10-01T15:00:00.000Z');
  const at = (s, e) => ({ starts_at: s, ends_at: e, end_day: null });
  assert.equal(cal.sweepable(at('2026-10-10T01:00:00.000Z', '2026-10-10T03:00:00.000Z'), lo, hi), true);
  assert.equal(cal.sweepable(at('2026-06-10T01:00:00.000Z', '2026-06-10T03:00:00.000Z'), lo, hi), false, 'before the window');
  assert.equal(cal.sweepable(at('2026-07-03T10:00:00.000Z', '2026-07-03T20:00:00.000Z'), lo, hi), false, 'within a day of timeMin');
  assert.equal(cal.sweepable(at('2027-09-30T20:00:00.000Z', null), lo, hi), false, 'within a day of timeMax');
  assert.equal(cal.sweepable(at('garbage', null), lo, hi), false, 'unknown start');
  assert.equal(cal.sweepable(null, lo, hi), false, 'no projected event');
  assert.equal(cal.sweepable(null, NaN, NaN), true, 'a one-shot full read (no window) sweeps everything unseen');
  assert.equal(cal.sweepable({ starts_at: '2026-06-28T05:00:00.000Z', ends_at: null, end_day: '2026-07-10' }, lo, hi), true, 'an all-day run ending inside the window');
});

test('M2: payloadJson trims in stages and always returns parseable JSON', () => {
  const huge = { id: 'x', summary: 's'.repeat(5000), start: { date: '2026-10-01' }, location: 'l'.repeat(300000) };
  const s = cal.payloadJson(huge);
  assert.ok(s.length <= cal.MAX_PAYLOAD_CHARS);
  const p = JSON.parse(s);
  assert.equal(p.id, 'x');
  assert.equal(p.start.date, '2026-10-01');
  assert.equal(p._trimmed, true);
  assert.equal(cal.payloadJson({ id: 'small' }), '{"id":"small"}');
});

// ---- M3 ------------------------------------------------------------------------

test('M3: an update that moves a Google gig onto a hand-entered gig asks "Same gig?"; the question persists until merged', async () => {
  const h = harness();
  h.g.addCalendar('s@g');
  h.g.addEvent('s@g', { id: 'x', summary: 'Delia Marsh at Knuckleheads', location: 'Knuckleheads Saloon, KC', start: { dateTime: '2026-10-23T20:00:00-05:00' }, end: { dateTime: '2026-10-23T22:00:00-05:00' } });
  const manual = ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads Saloon', localStart: '2026-10-24T20:00', tz: 'America/Chicago' }, { db: h.db, now: NOW }).event;
  const ids = await connect(h, { 's@g': { kind: 'shows', accountId: null } });
  const a = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(a.candidates.length, 0, 'different days: nothing to ask');
  assert.deepEqual(rm.pendingDuplicates(OCT, { db: h.db }).pairs, []);

  h.g.editEvent('s@g', 'x', { start: { dateTime: '2026-10-24T20:00:00-05:00' }, end: { dateTime: '2026-10-24T22:00:00-05:00' } });
  const b = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(b.candidates.length, 1, 'the move raised the question');
  assert.equal(b.candidates[0].candidate.id, manual.id);
  assert.equal(titles(h).length, 2, 'asked, never merged');

  // A notes-only edit changes nothing the check looks at: no new question from the write...
  h.g.editEvent('s@g', 'x', { description: 'doors 7' });
  assert.equal((await engine.syncSource(ids['s@g'], h.deps)).candidates.length, 0);
  // ...but the open question is still there for whoever opens the view.
  const open = rm.pendingDuplicates(OCT, { db: h.db }).pairs;
  assert.equal(open.length, 1);
  assert.equal(open[0].day, '2026-10-24');
  assert.deepEqual(new Set([open[0].a.id, open[0].b.id]), new Set([manual.id, b.candidates[0].eventId]));
  // He answered "not the same": the caller passes it back as dismissed.
  assert.deepEqual(rm.pendingDuplicates({ ...OCT, dismissed: [[open[0].b.id, open[0].a.id]] }, { db: h.db }).pairs, []);
  // Merged: one group, the question is gone.
  ev.mergeEvents({ keepId: manual.id, dropId: b.candidates[0].eventId }, { db: h.db, now: NOW });
  assert.deepEqual(rm.pendingDuplicates(OCT, { db: h.db }).pairs, []);
  assert.deepEqual(titles(h), ['Knuckleheads']);
});

test('M3: personal / travel rows and unticked calendars never raise a pending question', async () => {
  const h = harness();
  h.g.addCalendar('p@g');
  h.g.addEvent('p@g', { id: 'p', summary: 'Knuckleheads', start: { dateTime: '2026-10-24T20:00:00-05:00' }, end: { dateTime: '2026-10-24T22:00:00-05:00' } });
  ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads Saloon', localStart: '2026-10-24T20:00', tz: 'America/Chicago' }, { db: h.db, now: NOW });
  const ids = await connect(h, { 'p@g': { kind: 'personal' } });
  const r = await engine.syncSource(ids['p@g'], h.deps);
  assert.equal(r.candidates.length, 0);
  assert.deepEqual(rm.pendingDuplicates(OCT, { db: h.db }).pairs, []);
  cal.setSourceKind({ sourceId: ids['p@g'], kind: 'shows' }, { db: h.db, now: NOW });
  assert.equal(rm.pendingDuplicates(OCT, { db: h.db }).pairs.length, 1, 'once it is a shows calendar, he is asked');
  cal.setSourceEnabled({ sourceId: ids['p@g'], enabled: false }, { db: h.db, now: NOW });
  assert.deepEqual(rm.pendingDuplicates(OCT, { db: h.db }).pairs, [], 'unticked: hidden, nothing to ask');
});

// ---- L1 ------------------------------------------------------------------------

test('L1: ending a series and splitting it ("this and all following") land without duplicates', async () => {
  const h = harness();
  h.g.addCalendar('s@g');
  h.g.addWeekly('s@g', { id: 'reh', summary: 'Rehearsal', firstStart: '2026-10-06T23:00:00.000Z', durationMin: 60, tz: 'America/Chicago', count: 4 });
  const ids = await connect(h, { 's@g': { kind: 'shows', accountId: 'acc-mel' } });
  await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(titles(h).length, 4);

  // From Oct 20 on: 7 pm instead of 6 pm, renamed.
  const newId = h.g.splitSeries('s@g', 'reh', '2026-10-20T23:00:00.000Z', { summary: 'Rehearsal (late)', firstStart: '2026-10-21T00:00:00.000Z' });
  assert.equal(newId, 'reh_R20261020T230000Z');
  const r = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(r.cancelled, 2);
  assert.equal(r.inserted, 2);
  const list = rm.listEvents(OCT, { db: h.db }).events.map((x) => `${x.title}@${x.centralDay} ${x.central.time}`);
  assert.deepEqual(list, [
    'Rehearsal@2026-10-06 18:00', 'Rehearsal@2026-10-13 18:00',
    'Rehearsal (late)@2026-10-20 19:00', 'Rehearsal (late)@2026-10-27 19:00',
  ]);

  // End the new series after its first instance.
  assert.equal(h.g.endSeries('s@g', newId, '2026-10-27T00:00:00.000Z'), 1);
  const e = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(e.cancelled, 1);
  assert.equal(titles(h).length, 3);
  // A 410 re-read lands on the same rows.
  h.g.expireSyncTokens();
  const again = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(again.inserted, 0);
  assert.equal(titles(h).length, 3);
  assert.equal(h.db.prepare("SELECT count(*) c FROM (SELECT source_ref FROM events WHERE source = 'google' GROUP BY source_ref HAVING count(*) > 1)").get().c, 0);
});

test('L1: the fake keeps a weekly 6 pm at 6 pm across the November clock change, and filters timeMin by end', async () => {
  const g = createFakeGoogle();
  g.addCalendar('s@g');
  const rows = g.addWeekly('s@g', { id: 'reh', summary: 'R', firstStart: '2026-10-27T23:00:00.000Z', durationMin: 120, tz: 'America/Chicago', count: 2 });
  assert.equal(rows[0].start.dateTime, '2026-10-27T23:00:00.000Z', 'CDT: 6 pm = 23:00Z');
  assert.equal(rows[1].start.dateTime, '2026-11-04T00:00:00.000Z', 'CST: 6 pm = 00:00Z next day');
  assert.equal(rows[1].id, 'reh_20261104T000000Z');
  // An event that started before timeMin but ends after it is returned.
  g.addEvent('s@g', { id: 'long', summary: 'Long', start: { dateTime: '2026-09-30T22:00:00Z' }, end: { dateTime: '2026-10-01T02:00:00Z' } });
  const { client } = clientAt(g, NOW_MS);
  const r = await client.listEvents({ calendarId: 's@g', timeMin: '2026-10-01T00:00:00Z', timeMax: '2026-10-28T00:00:00Z' });
  assert.deepEqual(r.items.map((x) => x.id), ['reh_20261027T230000Z', 'long']);
});

test('L1: the fake answers 410 for a page token issued before the tokens expired', async () => {
  const h = harness({ pageSize: 1 });
  h.g.addCalendar('s@g');
  for (const d of ['05', '06']) h.g.addEvent('s@g', { id: `g${d}`, summary: `Gig ${d}`, start: { dateTime: `2026-10-${d}T20:00:00-05:00` }, end: { dateTime: `2026-10-${d}T22:00:00-05:00` } });
  const first = await h.client.listEvents({ calendarId: 's@g' });
  assert.ok(first.nextPageToken);
  h.g.expireSyncTokens();
  const stale = await h.client.listEvents({ calendarId: 's@g', pageToken: first.nextPageToken });
  assert.equal(stale.error, 'gcal_sync_token_expired');
});

// ---- L2 ------------------------------------------------------------------------

test('L2: backoff never retries at once, a daily quota is not retried, Retry-After is honoured', async () => {
  const h = harness({ rng: () => 0 });
  h.g.addCalendar('s@g');
  for (let i = 0; i < 20; i += 1) h.g.failNext('/events', [{ status: 429 }]);
  const r = await h.client.listEvents({ calendarId: 's@g' });
  assert.equal(r.error, 'gcal_rate_limited');
  assert.equal(eventRequests(h.g).length, gc.RATE_LIMIT_RETRIES + 1);
  assert.deepEqual(h.sleeps, [250, 500, 1000, 2000, 4000], 'rng 0 still waits half a step');
  assert.ok(h.sleeps.every((ms) => ms > 0));

  for (const reason of ['quotaExceeded', 'dailyLimitExceeded']) {
    const q = harness();
    q.g.addCalendar('s@g');
    q.g.failNext('/events', [{ status: 403, json: { error: { code: 403, errors: [{ reason }] } } }]);
    const res = await q.client.listEvents({ calendarId: 's@g' });
    assert.equal(res.error, 'gcal_rate_limited', reason);
    assert.equal(eventRequests(q.g).length, 1, `${reason}: one request, no retry`);
    assert.deepEqual(q.sleeps, []);
  }

  const ra = harness();
  ra.g.addCalendar('s@g');
  ra.g.failNext('/events', [{ status: 429, headers: { 'retry-after': '7' } }, { status: 429, headers: { 'retry-after': '600' } }]);
  assert.equal((await ra.client.listEvents({ calendarId: 's@g' })).ok, true);
  assert.deepEqual(ra.sleeps, [7000, 16000], 'Retry-After raises the wait, still capped at 16 s');

  assert.equal(gc.retryDelay(10, { rng: () => 1 }), 16000);
  assert.equal(gc.retryDelay(0, { rng: () => 0 }), 250);
});

// ---- L4 ------------------------------------------------------------------------

function hitCallback(redirectUri, query) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, String(v));
  return new Promise((resolve, reject) => {
    http.get(u, (res) => { res.resume(); res.on('end', resolve); }).on('error', reject);
  });
}

async function authorizeWith(scope) {
  const seen = {};
  const fetchImpl = async (url, opts) => {
    seen.tokenUrl = url;
    seen.body = String(opts.body || '');
    return { ok: true, status: 200, json: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3599, scope } };
  };
  const openBrowser = async (authUrl) => {
    const u = new URL(authUrl);
    seen.scope = u.searchParams.get('scope');
    await hitCallback(u.searchParams.get('redirect_uri'), { code: 'CODE', state: u.searchParams.get('state') });
  };
  const res = await gc.authorize({ clientId: 'cid', openBrowser, fetchImpl, timeoutMs: 5000 });
  return { res, seen };
}

test('L4: authorize asks only for calendar.readonly and refuses a grant without it or with a write scope', async () => {
  const ok = await authorizeWith(`openid ${gc.CALENDAR_SCOPE}`);
  assert.equal(ok.seen.scope, gc.CALENDAR_SCOPE);
  assert.equal(ok.res.refreshToken, 'rt-1');
  assert.equal(ok.seen.tokenUrl, gc.TOKEN_URL);

  const write = await authorizeWith(`${gc.CALENDAR_SCOPE} https://www.googleapis.com/auth/calendar.events`);
  assert.deepEqual(write.res, { error: 'gcal_scope_mismatch' }, 'no tokens handed back');
  const missing = await authorizeWith('https://www.googleapis.com/auth/yt-analytics.readonly');
  assert.deepEqual(missing.res, { error: 'gcal_scope_mismatch' });
  assert.equal(gc.checkGrantedScope(undefined), 'gcal_scope_mismatch');
});

test('L4: discoverCalendars learns the account email from the primary calendar', async () => {
  const h = harness();
  h.g.addCalendar('Boss@GreenDoor.Example', { summary: 'Boss', primary: true });
  h.g.addCalendar('shows@group', { summary: 'Shows' });
  const r = await engine.discoverCalendars({}, h.deps);
  assert.equal(r.ok, true);
  assert.equal(r.accountEmail, 'boss@greendoor.example');
  assert.ok(r.sources.every((s) => s.account_email === 'boss@greendoor.example'));
  const none = harness();
  none.g.addCalendar('shows@group');
  assert.equal((await engine.discoverCalendars({}, none.deps)).error, 'gcal_no_account_email');
});

// ---- L5 ------------------------------------------------------------------------

test('L5: an incremental read past MAX_PAGES drops the token and reads in full once', async () => {
  const h = harness();
  h.g.addCalendar('s@g');
  h.g.addEvent('s@g', { id: 'a', summary: 'Gig A', start: { dateTime: '2026-10-09T20:00:00-05:00' }, end: { dateTime: '2026-10-09T22:00:00-05:00' } });
  const ids = await connect(h, { 's@g': { kind: 'shows', accountId: 'acc-mel' } });
  await engine.syncSource(ids['s@g'], h.deps);
  h.g.addEvent('s@g', { id: 'b', summary: 'Gig B', start: { dateTime: '2026-10-10T20:00:00-05:00' }, end: { dateTime: '2026-10-10T22:00:00-05:00' } });
  const runaway = Array.from({ length: gc.MAX_PAGES }, () => ({ status: 200, json: { items: [], nextPageToken: 'loop' } }));
  h.g.failNext('/events', runaway);
  const r = await engine.syncSource(ids['s@g'], h.deps);
  assert.equal(r.ok, true);
  assert.equal(r.resynced, true);
  assert.equal(r.mode, 'full');
  assert.deepEqual(titles(h), ['Gig A', 'Gig B']);
  assert.equal(cal.getSyncPlan({ sourceId: ids['s@g'] }, { db: h.db }).mode, 'incremental', 'a fresh token: the next call is cheap');
});

// ---- read-only, enforced -------------------------------------------------------

test('every Calendar request is a GET; only the token endpoint is POSTed', async () => {
  const h = harness({ pageSize: 2 });
  h.g.addCalendar('s@g');
  h.g.addWeekly('s@g', { id: 'reh', summary: 'Rehearsal', firstStart: '2026-10-06T23:00:00.000Z', tz: 'America/Chicago', count: 5 });
  const ids = await connect(h, { 's@g': { kind: 'shows', accountId: 'acc-mel' } });
  await engine.syncSource(ids['s@g'], h.deps);
  h.g.expireAccessTokens();
  h.g.expireSyncTokens();
  await engine.syncSource(ids['s@g'], h.deps);
  assert.ok(h.g.requests.length > 5);
  for (const r of h.g.requests) {
    if (r.path === '/token') assert.equal(r.method, 'POST');
    else assert.equal(r.method, 'GET', r.path);
  }
});

// ---- seeded random sequences ---------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('seeded random sequences: after every step the projection matches the fake, with no duplicate rows', async () => {
  for (const seed of [1, 7, 42, 2026]) {
    const rnd = mulberry32(seed);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const pageSize = pick([1, 2, 3, 250]);
    const h = harness({ pageSize });
    h.g.addCalendar('s@g');
    h.g.addWeekly('s@g', { id: 'reh', summary: 'Rehearsal', firstStart: '2026-10-06T23:00:00.000Z', durationMin: 60, tz: 'America/Chicago', count: 6 });
    let nextId = 0;
    const addGig = () => {
      nextId += 1;
      const day = 1 + Math.floor(rnd() * 27);
      const hh = 17 + Math.floor(rnd() * 5);
      const start = `2026-10-${String(day).padStart(2, '0')}T${hh}:00:00-05:00`;
      h.g.addEvent('s@g', { id: `gig${nextId}`, summary: `Gig ${nextId}`, start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + 7200e3).toISOString() } });
    };
    for (let i = 0; i < 4; i += 1) addGig();
    const ids = await connect(h, { 's@g': { kind: 'shows', accountId: 'acc-mel' } });
    const sid = ids['s@g'];
    const live = () => [...h.g.calendars.get('s@g').rows.values()].filter((r) => r.status !== 'cancelled');
    const ops = {
      add: () => addGig(),
      edit: () => { const r = pick(live()); if (r) h.g.editEvent('s@g', r.id, { summary: `${r.summary.replace(/ v\d+$/, '')} v${nextId += 1}` }); },
      move: () => {
        const r = pick(live());
        if (!r) return;
        const s = Date.parse(r.start.dateTime) + (Math.floor(rnd() * 5) - 2) * 86_400e3;
        h.g.editEvent('s@g', r.id, { start: { dateTime: new Date(s).toISOString() }, end: { dateTime: new Date(s + 3600e3).toISOString() } });
      },
      cancelInstance: () => { const r = pick(live().filter((x) => x.recurringEventId)); if (r) h.g.cancelInstance('s@g', 'reh', r.originalStartTime.dateTime); },
      delete: () => { const r = pick(live().filter((x) => !x.recurringEventId)); if (r) h.g.deleteEvent('s@g', r.id); },
      expire: () => h.g.expireSyncTokens(),
      reset: () => cal.resetSyncToken({ sourceId: sid }, { db: h.db, now: NOW }),
      noop: () => {},
    };
    const names = Object.keys(ops);
    const trail = [];
    for (let step = 0; step < 14; step += 1) {
      const op = step === 0 ? 'noop' : pick(names);
      trail.push(op);
      ops[op]();
      const r = await engine.syncSource(sid, h.deps);
      const where = `seed ${seed} pageSize ${pageSize} after ${trail.join(',')}`;
      assert.equal(r.ok, true, `${where}: ${r.error}`);
      const want = live().map((x) => `${x.summary}|${new Date(Date.parse(x.start.dateTime)).toISOString()}`).sort();
      const got = h.db.prepare("SELECT title, starts_at FROM events WHERE source = 'google' AND status = 'confirmed' AND deleted_at IS NULL").all()
        .map((x) => `${x.title}|${new Date(Date.parse(x.starts_at)).toISOString()}`).sort();
      assert.deepEqual(got, want, where);
      assert.equal(h.db.prepare("SELECT count(*) c FROM (SELECT source_ref FROM events WHERE source = 'google' GROUP BY source_ref HAVING count(*) > 1)").get().c, 0, where);
      assert.ok(h.db.prepare('SELECT payload_json FROM calendar_raw_events').all().every((x) => { try { JSON.parse(x.payload_json); return true; } catch (_) { return false; } }), where);
    }
  }
});
