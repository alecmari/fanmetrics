'use strict';

// U1 (UI-17-BUILD-PLAN §1.1): events:* IPC handlers over a real migrated DB.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, NOW } = require('./fixtures/v17-ipc-calendar-harness');
const cal = require('../electron/v2/write-models/calendar-sync');

const OCT = { from: '2026-10-01', to: '2026-10-31' };
const C = (db) => ({ db, now: NOW });
const gig = (id, day, extra = {}) => ({
  id, status: 'confirmed', etag: `"${id}-1"`, summary: id,
  start: { dateTime: `${day}T20:00:00-05:00` }, end: { dateTime: `${day}T22:00:00-05:00` }, ...extra,
});
const show = (title, day, extra = {}) => ({
  accountId: 'acc-mel', type: 'show', title, venue: 'Knuckleheads', city: 'Kansas City', tz: 'America/Chicago',
  localStart: `${day}T20:00`, localEnd: `${day}T22:00`, ...extra,
});

test('U1 events: create -> list -> get -> merge -> unmerge round trip', async () => {
  const h = harness();
  const { EVENTS } = h.CHANNELS;
  const a = await h.invoke(EVENTS.CREATE, show('Elias at Knuckleheads', '2026-10-18'));
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(typeof a.event.id, 'string');
  assert.equal(a.event.centralDay, '2026-10-18', 'create answers the view, not the raw row');
  const b = await h.invoke(EVENTS.CREATE, show('Elias Thorne live', '2026-10-18'));
  assert.equal(b.ok, true);
  assert.ok(b.candidates.some((c) => c.id === a.event.id), 'same gig twice raises a candidate');

  const list = await h.invoke(EVENTS.LIST, OCT);
  assert.equal(list.available, true);
  assert.equal(list.events.length, 2);

  const dupes = await h.invoke(EVENTS.PENDING_DUPLICATES, OCT);
  assert.equal(dupes.pairs.length, 1);

  const got = await h.invoke(EVENTS.GET, { id: a.event.id });
  assert.equal(got.available, true);
  assert.equal(got.event.title, 'Elias at Knuckleheads');
  assert.ok(Array.isArray(got.event.listings));

  const m = await h.invoke(EVENTS.MERGE, { keepId: a.event.id, dropId: b.event.id });
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.equal((await h.invoke(EVENTS.LIST, OCT)).events.length, 1);
  assert.equal((await h.invoke(EVENTS.GET, { id: b.event.id })).event.id, a.event.id, 'a merged-away id opens its group');

  const u = await h.invoke(EVENTS.UNMERGE, { dropId: b.event.id });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal((await h.invoke(EVENTS.LIST, OCT)).events.length, 2);

  const kb = await h.invoke(EVENTS.KEEP_BOTH, { aId: a.event.id, bId: b.event.id });
  assert.equal(kb.ok, true);
  assert.equal((await h.invoke(EVENTS.PENDING_DUPLICATES, OCT)).pairs.length, 0, '"not the same" is not asked again');
  assert.equal((await h.invoke(EVENTS.UNDO_KEEP_BOTH, { aId: a.event.id, bId: b.event.id })).ok, true);

  const up = await h.invoke(EVENTS.UPDATE, { id: a.event.id, venue: 'Knuckleheads Saloon' });
  assert.equal(up.ok, true);
  assert.equal(up.event.venue, 'Knuckleheads Saloon');

  assert.equal((await h.invoke(EVENTS.HIDE, { id: a.event.id })).ok, true);
  assert.equal((await h.invoke(EVENTS.DELETED, {})).events.length, 1);
  assert.equal((await h.invoke(EVENTS.RESTORE, { id: a.event.id })).ok, true);
  assert.equal((await h.invoke(EVENTS.CANCEL, { id: b.event.id })).ok, true, 'a manual row can be cancelled');
  assert.equal((await h.invoke(EVENTS.UNCANCEL, { id: b.event.id })).ok, true);

  assert.equal((await h.invoke(EVENTS.SET_LISTING, { eventId: a.event.id, site: 'songkick', done: true })).ok, true);
  const c = await h.invoke(EVENTS.CONTACT_UPSERT, { name: 'Pat Booker', email: 'pat@example.com' });
  assert.equal(c.ok, true);
  assert.equal((await h.invoke(EVENTS.LINK, { eventId: a.event.id, targetType: 'contact', targetId: c.contact.id })).ok, true);
  const g2 = await h.invoke(EVENTS.GET, { id: a.event.id });
  assert.equal(g2.event.contacts.length, 1);
  assert.equal(g2.event.listings.find((l) => l.site === 'songkick').doneAt != null, true);
  assert.equal((await h.invoke(EVENTS.CONTACTS, { q: 'pat' })).contacts.length, 1);
  assert.equal((await h.invoke(EVENTS.UNLINK, { eventId: a.event.id, targetType: 'contact', targetId: c.contact.id })).ok, true);
});

test('U1 events: unmerge out of order answers E_UNDO_ORDER with undoFirst', async () => {
  const h = harness();
  const { EVENTS } = h.CHANNELS;
  const a = (await h.invoke(EVENTS.CREATE, show('A', '2026-10-18'))).event.id;
  const b = (await h.invoke(EVENTS.CREATE, show('B', '2026-10-18'))).event.id;
  const c = (await h.invoke(EVENTS.CREATE, show('C', '2026-10-18'))).event.id;
  assert.equal((await h.invoke(EVENTS.MERGE, { keepId: a, dropId: b })).ok, true);
  assert.equal((await h.invoke(EVENTS.MERGE, { keepId: a, dropId: c })).ok, true);
  const out = await h.invoke(EVENTS.UNMERGE, { dropId: b });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'E_UNDO_ORDER');
  assert.equal(out.undoFirst, c);
  assert.equal(typeof out.error, 'string');
});

test('U1 events: a Google row cannot be cancelled here (E_PROVIDER_STATUS)', async () => {
  const h = harness();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(h.db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(h.db));
  const [v] = (await h.invoke(h.CHANNELS.EVENTS.LIST, OCT)).events;
  const out = await h.invoke(h.CHANNELS.EVENTS.CANCEL, { id: v.id });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'E_PROVIDER_STATUS');
  assert.match(out.error, /Google Calendar/);
});

test('U1 events: a hold is listed as tentative but never Next up or a chart marker', async () => {
  const h = harness();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(h.db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('HOLD Knuckleheads', '2026-10-18', { status: 'tentative' })] }, C(h.db));
  const list = await h.invoke(h.CHANNELS.EVENTS.LIST, OCT);
  assert.deepEqual(list.events.map((x) => [x.title, x.tentative]), [['HOLD Knuckleheads', true]]);
  assert.equal((await h.invoke(h.CHANNELS.EVENTS.NEXT_UP, { accountId: 'acc-mel' })).event, null);
  assert.equal((await h.invoke(h.CHANNELS.EVENTS.CHART_MARKERS, { accountId: 'acc-mel', ...OCT })).markers.length, 0);
  // A confirmed manual show is both.
  await h.invoke(h.CHANNELS.EVENTS.CREATE, show('Elias at RecordBar', '2026-10-20', { venue: 'RecordBar' }));
  assert.equal((await h.invoke(h.CHANNELS.EVENTS.NEXT_UP, { accountId: 'acc-mel' })).event.title, 'Elias at RecordBar');
  assert.equal((await h.invoke(h.CHANNELS.EVENTS.CHART_MARKERS, { accountId: 'acc-mel', ...OCT })).markers.length, 1);
});

test('U1 events: a renderer cannot create a Google row or smuggle provider fields', async () => {
  const h = harness();
  const out = await h.invoke(h.CHANNELS.EVENTS.CREATE, { ...show('Fake', '2026-10-18'), source: 'google', sourceRef: 'x', hold: true, status: 'cancelled' });
  assert.equal(out.ok, true);
  const row = h.db.prepare('SELECT source, source_ref, status FROM events WHERE id = ?').get(out.event.id);
  assert.deepEqual({ ...row }, { source: 'manual', source_ref: null, status: 'confirmed' });
});

test('U1 events: bad arguments answer E_INVALID, engine refusals their message, never a throw', async () => {
  const h = harness();
  const { EVENTS } = h.CHANNELS;
  for (const [ch, p] of [
    [EVENTS.LIST, { from: '2026-02-30', to: '2026-03-01' }],
    [EVENTS.LIST, { from: '2026-10-31', to: '2026-10-01' }],
    [EVENTS.LIST, null],
    [EVENTS.GET, { id: 42 }],
    [EVENTS.MERGE, { keepId: 'x', dropId: 'x' }],
    [EVENTS.CREATE, 'nope'],
    [EVENTS.CREATE, { ...show('t', '2026-10-18'), localStart: '8pm' }],
    [EVENTS.SET_LISTING, { eventId: 'x', site: 'ticketmaster' }],
    [EVENTS.LIST, { ...OCT, accountIds: 'acc-mel' }],
  ]) {
    const out = await h.invoke(ch, p);
    assert.equal(out.ok, false, `${ch} ${JSON.stringify(p)}`);
    assert.equal(out.code, 'E_INVALID', `${ch} ${JSON.stringify(p)}`);
  }
  const nf = await h.invoke(EVENTS.UPDATE, { id: 'missing', title: 'x' });
  assert.deepEqual([nf.ok, nf.code, nf.error], [false, 'E_NOT_FOUND', 'Event not found.']);
  const unknownArtist = await h.invoke(EVENTS.CREATE, show('x', '2026-10-18', { accountId: 'acc-nobody' }));
  assert.equal(unknownArtist.ok, false);
});

test('U1 events: an unexpected engine error answers E_INTERNAL without its text', async () => {
  const h = harness({ deps: { db: { isTransaction: false, exec() {}, prepare() { throw Object.assign(new Error('SQLITE secret path /Users/x'), { code: 'ERR_SQLITE_ERROR' }); } } } });
  const out = await h.invoke(h.CHANNELS.EVENTS.MERGE, { keepId: 'a', dropId: 'b' });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'E_INTERNAL');
  assert.doesNotMatch(out.error, /SQLITE|Users/);
});

test('U1 events: reads on a DB before 066 answer available:false', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const h = harness({ db: new DatabaseSync(':memory:') });
  const out = await h.invoke(h.CHANNELS.EVENTS.LIST, OCT);
  assert.equal(out.available, false);
  assert.deepEqual(out.events, []);
  assert.equal((await h.invoke(h.CHANNELS.EVENTS.NEXT_UP, {})).available, false);
});

// Critic U1-R1-1 repro: toggles never answer a bare { ok:false }.
test('U1 events: hide / restore / cancel / unlink answer E_NOT_FOUND or changed:false, never a bare ok:false', async () => {
  const h = harness();
  const { EVENTS } = h.CHANNELS;
  for (const ch of [EVENTS.HIDE, EVENTS.RESTORE, EVENTS.CANCEL, EVENTS.UNCANCEL]) {
    assert.deepEqual(await h.invoke(ch, { id: 'nope' }), { ok: false, code: 'E_NOT_FOUND', error: 'Event not found.' }, ch);
  }
  const ev = (await h.invoke(EVENTS.CREATE, show('Elias at Knuckleheads', '2026-10-18'))).event;
  const first = await h.invoke(EVENTS.HIDE, { id: ev.id });
  assert.deepEqual([first.ok, first.changed], [true, true]);
  assert.deepEqual(await h.invoke(EVENTS.HIDE, { id: ev.id }), { ok: true, changed: false }, 'hide twice');
  assert.deepEqual([(await h.invoke(EVENTS.RESTORE, { id: ev.id })).changed], [true]);
  assert.deepEqual(await h.invoke(EVENTS.RESTORE, { id: ev.id }), { ok: true, changed: false }, 'Undo after a restore');
  assert.equal((await h.invoke(EVENTS.CANCEL, { id: ev.id })).changed, true);
  assert.deepEqual(await h.invoke(EVENTS.CANCEL, { id: ev.id }), { ok: true, changed: false }, 'cancel twice');
  assert.equal((await h.invoke(EVENTS.UNCANCEL, { id: ev.id })).changed, true);
  const unlink = await h.invoke(EVENTS.UNLINK, { eventId: ev.id, targetType: 'release', targetId: 'r-none' });
  assert.deepEqual(unlink, { ok: true, changed: false }, 'unlink with no link');
  const unlinkMissing = await h.invoke(EVENTS.UNLINK, { eventId: 'nope', targetType: 'release', targetId: 'r-none' });
  assert.deepEqual(unlinkMissing, { ok: false, code: 'E_NOT_FOUND', error: 'Event not found.' });
  const b = (await h.invoke(EVENTS.CREATE, show('Elias Thorne live', '2026-10-19'))).event;
  assert.deepEqual(await h.invoke(EVENTS.UNDO_KEEP_BOTH, { aId: ev.id, bId: b.id }), { ok: true, changed: false }, 'nothing to undo');
  assert.equal((await h.invoke(EVENTS.UNDO_KEEP_BOTH, { aId: 'nope', bId: b.id })).code, 'E_NOT_FOUND');
});

// Critic U1-R1-7 repro: engine 'not found' refusals share one code.
test('U1 events: not-found refusals answer E_NOT_FOUND on every channel', async () => {
  const h = harness();
  const { EVENTS, CALENDAR } = h.CHANNELS;
  for (const [ch, p] of [
    [EVENTS.UPDATE, { id: 'missing', title: 'x' }],
    [EVENTS.MERGE, { keepId: 'a', dropId: 'b' }],
    [EVENTS.SET_LISTING, { eventId: 'missing', site: 'songkick' }],
    [CALENDAR.SOURCE_SET, { sourceId: 'missing', enabled: true }],
  ]) {
    const out = await h.invoke(ch, p);
    assert.deepEqual([out.ok, out.code], [false, 'E_NOT_FOUND'], `${ch} ${JSON.stringify(out)}`);
  }
});

// Critic U1-R1-2 repro: 'All readings' spans years.
test('U1 events: chart-markers accepts a range of more than three years', async () => {
  const h = harness();
  const out = await h.invoke(h.CHANNELS.EVENTS.CHART_MARKERS, { accountId: 'acc-mel', from: '2023-06-01', to: '2026-10-01' });
  assert.notEqual(out.ok, false, JSON.stringify(out));
  assert.ok(Array.isArray(out.markers));
});

test('U1 events (rev1): link to a target that does not exist answers E_NOT_FOUND, no dangling row', async () => {
  const h = harness();
  const { EVENTS } = h.CHANNELS;
  const ev = (await h.invoke(EVENTS.CREATE, show('Linky', '2026-10-18'))).event.id;
  const count = () => h.db.prepare('SELECT COUNT(*) AS n FROM event_links WHERE event_id = ?').get(ev).n;
  for (const targetType of ['contact', 'task', 'file']) {
    const out = await h.invoke(EVENTS.LINK, { eventId: ev, targetType, targetId: 'nope' });
    assert.equal(out.ok, false, targetType);
    assert.equal(out.code, 'E_NOT_FOUND', targetType);
    assert.equal(typeof out.error, 'string');
  }
  assert.equal(count(), 0, 'no dangling link written');
  // A deleted contact is gone too.
  const c = await h.invoke(EVENTS.CONTACT_UPSERT, { name: 'Gone Contact', email: 'gone@example.com' });
  h.db.prepare('UPDATE event_contacts SET deleted_at = ? WHERE id = ?').run(NOW, c.contact.id);
  assert.equal((await h.invoke(EVENTS.LINK, { eventId: ev, targetType: 'contact', targetId: c.contact.id })).code, 'E_NOT_FOUND');
  // A real task links.
  h.db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, pinned, created_at, updated_at, payload_json, kind)
                VALUES ('t-1', 'acc-mel', 'artist', 'Advance the show', 0, ?, ?, '{}', 'task')`).run(NOW, NOW);
  assert.equal((await h.invoke(EVENTS.LINK, { eventId: ev, targetType: 'task', targetId: 't-1' })).ok, true);
  // An unknown event and an unknown type are refused, never thrown.
  assert.equal((await h.invoke(EVENTS.LINK, { eventId: 'nope', targetType: 'task', targetId: 't-1' })).code, 'E_NOT_FOUND');
  assert.equal((await h.invoke(EVENTS.LINK, { eventId: ev, targetType: 'release', targetId: 'r-1' })).code, 'E_INVALID');
  assert.equal(count(), 1);
});

test('U1 events (rev1): a time pick onto a Google group answers E_PROVIDER_TIME', async () => {
  const h = harness();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(h.db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(h.db));
  const g = (await h.invoke(h.CHANNELS.EVENTS.LIST, OCT)).events.find((e) => e.source === 'google');
  const m = (await h.invoke(h.CHANNELS.EVENTS.CREATE, show('Knuckleheads late', '2026-10-18', { localStart: '2026-10-18T21:00', localEnd: '2026-10-18T23:00' }))).event.id;
  const out = await h.invoke(h.CHANNELS.EVENTS.MERGE, { keepId: g.id, dropId: m, picks: { time: 'drop' } });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'E_PROVIDER_TIME');
  assert.match(out.error, /Google Calendar/);
});

// Critic U1-C1-M2 repro: time on a Google row stays Google's.
test('U1 events (rev2): events:update refuses a time change on a Google row (E_PROVIDER_TIME)', async () => {
  const h = harness();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(h.db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(h.db));
  const g = (await h.invoke(h.CHANNELS.EVENTS.LIST, OCT)).events.find((e) => e.source === 'google');
  const before = h.db.prepare('SELECT starts_at FROM events WHERE id = ?').get(g.id);
  for (const patch of [
    { localStart: '2026-10-18T10:00', localEnd: '2026-10-18T11:00' },
    { allDay: true, startDay: '2026-10-19' },
    { allDay: true, startDay: '2026-10-18' },
    { tz: 'America/New_York' },
  ]) {
    const out = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: g.id, ...patch });
    assert.deepEqual([out.ok, out.code], [false, 'E_PROVIDER_TIME'], JSON.stringify(patch));
    assert.match(out.error, /Google Calendar/);
  }
  assert.deepEqual({ ...h.db.prepare('SELECT starts_at FROM events WHERE id = ?').get(g.id) }, { ...before }, 'the time did not move');
  // startDay alone is ignored on a timed event (the engine reads it only with
  // allDay), so it moves nothing and is not refused (rev3, U1-C2-L1).
  const noop = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: g.id, startDay: '2026-10-19' });
  assert.equal(noop.ok, true, JSON.stringify(noop));
  assert.deepEqual({ ...h.db.prepare('SELECT starts_at FROM events WHERE id = ?').get(g.id) }, { ...before });
  // Owner fields on a Google row still save.
  const ok = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: g.id, notes: 'Load-in at 5' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  // A manual row's time moves as before.
  const m = (await h.invoke(h.CHANNELS.EVENTS.CREATE, show('Elias at RecordBar', '2026-10-20'))).event.id;
  const mv = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: m, localStart: '2026-10-20T21:00', localEnd: '2026-10-20T23:00' });
  assert.equal(mv.ok, true, JSON.stringify(mv));
});

// Critic U1-C2-M1 repro: a hand-entered row with a Google copy merged into it
// is timed by Google (same group test as merge's E_PROVIDER_TIME).
test('U1 events (rev3): a manual kept row with a merged Google member refuses a time move', async () => {
  const h = harness();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(h.db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(h.db));
  const g = (await h.invoke(h.CHANNELS.EVENTS.LIST, OCT)).events.find((e) => e.source === 'google');
  const m = (await h.invoke(h.CHANNELS.EVENTS.CREATE, show('Elias at Knuckleheads', '2026-10-18'))).event.id;
  const merged = await h.invoke(h.CHANNELS.EVENTS.MERGE, { keepId: m, dropId: g.id });
  assert.equal(merged.ok, true, JSON.stringify(merged));
  const before = { ...h.db.prepare('SELECT starts_at, ends_at FROM events WHERE id = ?').get(m) };
  for (const id of [m, g.id]) { // the kept id, and the merged-away id that opens the same group
    const out = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id, localStart: '2026-10-18T10:00', localEnd: '2026-10-18T11:00' });
    assert.deepEqual([out.ok, out.code], [false, 'E_PROVIDER_TIME'], JSON.stringify(out));
  }
  assert.deepEqual({ ...h.db.prepare('SELECT starts_at, ends_at FROM events WHERE id = ?').get(m) }, before, 'the time did not move');
  const ok = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: m, notes: 'Load-in at 5' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
});

// Critic U1-C2-L1 repro: a whole-form save sends back unchanged time fields.
test('U1 events (rev3): unchanged tz/allDay/times on a Google event save the other fields', async () => {
  const h = harness();
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(h.db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(h.db));
  const g = (await h.invoke(h.CHANNELS.EVENTS.LIST, OCT)).events.find((e) => e.source === 'google');
  const view = (await h.invoke(h.CHANNELS.EVENTS.GET, { id: g.id })).event;
  const before = { ...h.db.prepare('SELECT starts_at, ends_at, tz, all_day FROM events WHERE id = ?').get(g.id) };
  const out = await h.invoke(h.CHANNELS.EVENTS.UPDATE, {
    id: g.id, notes: 'x', tz: view.tz, allDay: view.allDay,
    localStart: '2026-10-18T20:00', localEnd: '2026-10-18T22:00',
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.db.prepare('SELECT notes FROM events WHERE id = ?').get(g.id).notes, 'x');
  assert.deepEqual({ ...h.db.prepare('SELECT starts_at, ends_at, tz, all_day FROM events WHERE id = ?').get(g.id) }, before);
  // A real change in the same shape is still refused, and nothing is saved.
  const moved = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: g.id, notes: 'y', tz: view.tz, allDay: view.allDay, localStart: '2026-10-18T19:00', localEnd: '2026-10-18T22:00' });
  assert.deepEqual([moved.ok, moved.code], [false, 'E_PROVIDER_TIME']);
  assert.equal(h.db.prepare('SELECT notes FROM events WHERE id = ?').get(g.id).notes, 'x', 'the dry run rolled back');
});

// Critic U1-C2-L2 repro: an email row is not Google's; its time stays editable
// (the engine keeps an owner-set time on it, and merge says "change the time after merging").
test('U1 events (rev3): an email event\'s time can be changed', async () => {
  const h = harness();
  const ev = require('../electron/v2/write-models/events');
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-1', ...show('Elias at Riot Room', '2026-10-22') }, C(h.db)).event;
  const out = await h.invoke(h.CHANNELS.EVENTS.UPDATE, { id: e.id, localStart: '2026-10-22T21:00', localEnd: '2026-10-22T23:00' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.notEqual(h.db.prepare('SELECT starts_at FROM events WHERE id = ?').get(e.id).starts_at, e.starts_at);
});

// Critic U1-C1-L2 repro: events:get on a gone id has a code.
test('U1 events (rev2): events:get on an unknown id answers E_NOT_FOUND', async () => {
  const h = harness();
  assert.deepEqual(await h.invoke(h.CHANNELS.EVENTS.GET, { id: 'nope' }), { ok: false, code: 'E_NOT_FOUND', error: 'Event not found.' });
});
