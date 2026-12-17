'use strict';

// 1.7 events (066 / 068), revision 4: the round-3 critic's repros as
// permanent tests. G1 undo is last-in, first-out and exact even when the
// kept event already held the same venue / listing / contact; G2 a calendar
// setting never hides a gig that also arrived by email; G3 a Google event's
// status is Google's; G4 the default layer check is one cheap query; G5 a
// merge / un-merge round trip restores every event exactly.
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

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-rev4-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `r-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-10-01T00:00:00.000Z';
  for (const [id, name] of [['acc-mel', 'Elias'], ['acc-felix', 'Frost and Feathers']]) {
    db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, t, t);
  }
  return db;
}
const NOW = '2026-10-01T15:00:00.000Z';
const SEP1 = '2026-09-01T12:00:00.000Z';
const C = (db, now = NOW) => ({ db, now });
const OCT = { from: '2026-10-01', to: '2026-10-31' };
const titles = (db) => rm.listEvents(OCT, { db }).events.map((v) => v.title).sort();
const BOSS = { accountEmail: 'boss@example.com' };
const gig = (id, day, extra = {}) => ({
  id, status: 'confirmed', etag: `"${id}-1"`, summary: id, start: { dateTime: `${day}T20:00:00-05:00` }, end: { dateTime: `${day}T22:00:00-05:00` }, ...extra,
});
const links = (db, id) => db.prepare("SELECT target_type || ':' || target_id AS k FROM event_links WHERE event_id = ? ORDER BY k").all(id).map((r) => r.k);
const songkick = (db, id) => (db.prepare("SELECT done_at FROM event_listings WHERE event_id = ? AND site = 'songkick'").get(id) || {}).done_at || null;
const venue = (db, id) => db.prepare('SELECT venue FROM events WHERE id = ?').get(id).venue;

// B (manual, venue, songkick done, booker link), A (an email copy, no venue),
// C (venue, songkick done earlier, the same booker link).
function threeCopies(db) {
  const B = ev.createEvent({ title: 'Elias @ Knuckleheads', type: 'show', accountId: 'acc-mel', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.setListing({ eventId: B, site: 'songkick' }, C(db));
  ev.linkEvent({ eventId: B, targetType: 'contact', targetId: 'booker-1' }, C(db));
  const A = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-1', title: 'Elias @ Knuckleheads (email)', type: 'show', accountId: 'acc-mel', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  const Cc = ev.createEvent({ title: 'Knuckleheads gig', type: 'show', accountId: 'acc-mel', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.setListing({ eventId: Cc, site: 'songkick' }, C(db, SEP1));
  ev.linkEvent({ eventId: Cc, targetType: 'contact', targetId: 'booker-1' }, C(db));
  return { A, B, Cc };
}

// ---- G1 ----------------------------------------------------------------------
test('G1 (r1): undoing through a hop is refused; in order it keeps the kept event\'s own venue, listing and link', () => {
  const db = freshDb();
  const { A, B, Cc } = threeCopies(db);
  ev.mergeEvents({ keepId: A, dropId: Cc }, C(db));
  ev.mergeEvents({ keepId: B, dropId: A }, C(db));
  assert.deepEqual([venue(db, B), songkick(db, B), links(db, B)], ['Knuckleheads', SEP1, ['contact:booker-1']]);
  assert.throws(() => ev.unmergeEvents({ dropId: Cc }, C(db)), (e) => e.code === 'E_UNDO_ORDER' && e.undoFirst === A);
  assert.deepEqual([venue(db, B), songkick(db, B), links(db, B)], ['Knuckleheads', SEP1, ['contact:booker-1']], 'refusal changed nothing');
  ev.unmergeEvents({ dropId: A }, C(db));
  assert.deepEqual([venue(db, B), songkick(db, B), links(db, B)], ['Knuckleheads', NOW, ['contact:booker-1']], 'B is exactly as before');
  ev.unmergeEvents({ dropId: Cc }, C(db));
  assert.deepEqual([venue(db, A), songkick(db, A), links(db, A)], [null, null, []], 'A is exactly as before');
  assert.deepEqual([venue(db, Cc), songkick(db, Cc), links(db, Cc)], ['Knuckleheads', SEP1, ['contact:booker-1']]);
  assert.deepEqual([venue(db, B), songkick(db, B), links(db, B)], ['Knuckleheads', NOW, ['contact:booker-1']]);
});

test('G1 (r6): a listing never comes back onto the middle event', () => {
  const db = freshDb();
  const mk = (title) => ev.createEvent({ title, type: 'show', accountId: 'acc-mel', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  const A = mk('A'); const B = mk('B'); const Cc = mk('C');
  ev.setListing({ eventId: Cc, site: 'songkick' }, C(db));
  ev.mergeEvents({ keepId: A, dropId: Cc }, C(db));
  ev.mergeEvents({ keepId: B, dropId: A }, C(db));
  assert.throws(() => ev.unmergeEvents({ dropId: Cc }, C(db)), /later merge first/);
  ev.unmergeEvents({ dropId: A }, C(db));
  ev.unmergeEvents({ dropId: Cc }, C(db));
  assert.deepEqual([songkick(db, A), songkick(db, B), songkick(db, Cc)], [null, null, NOW]);
});

test('G1: two merges into one keeper are undone newest first', () => {
  const db = freshDb();
  const mk = (title) => ev.createEvent({ title, type: 'show', accountId: 'acc-mel', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  const K = mk('K'); const X = mk('X'); const Y = mk('Y');
  ev.linkEvent({ eventId: X, targetType: 'contact', targetId: 'c-1' }, C(db));
  ev.linkEvent({ eventId: Y, targetType: 'contact', targetId: 'c-1' }, C(db));
  ev.mergeEvents({ keepId: K, dropId: X }, C(db));
  ev.mergeEvents({ keepId: K, dropId: Y }, C(db));
  assert.throws(() => ev.unmergeEvents({ dropId: X }, C(db)), (e) => e.code === 'E_UNDO_ORDER' && e.undoFirst === Y);
  ev.unmergeEvents({ dropId: Y }, C(db));
  assert.deepEqual(links(db, K), ['contact:c-1'], 'X\'s link is still on K while X is merged');
  ev.unmergeEvents({ dropId: X }, C(db));
  assert.deepEqual([links(db, K), links(db, X), links(db, Y)], [[], ['contact:c-1'], ['contact:c-1']]);
});

// ---- G5: round-trip property -------------------------------------------------
test('G5: random merges, then undoing everything, restore every event exactly', () => {
  const db = freshDb();
  db.exec('PRAGMA foreign_keys = OFF');
  let seed = 4242;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
  const snap = (ids) => Object.fromEntries(ids.map((id) => [id, JSON.stringify({
    row: db.prepare('SELECT venue, city, notes, release_id, account_id FROM events WHERE id = ?').get(id),
    listings: db.prepare('SELECT site, done_at FROM event_listings WHERE event_id = ? ORDER BY site').all(id),
    links: db.prepare('SELECT target_type, target_id, role FROM event_links WHERE event_id = ? ORDER BY target_type, target_id').all(id),
    files: db.prepare('SELECT id FROM file_items WHERE event_id = ? ORDER BY id').all(id).map((r) => r.id),
    tasks: db.prepare('SELECT note_id FROM journal_task_meta WHERE event_id = ? ORDER BY note_id').all(id).map((r) => r.note_id),
  })]));
  const VENUES = ['Knuckleheads', null, 'Truman'];
  const SITES = ['songkick', 'bandsintown', 'allevents'];
  const STAMPS = [NOW, SEP1, '2026-09-15T00:00:00.000Z'];
  let rounds = 0;
  for (let round = 0; round < 60; round += 1) {
    db.exec('BEGIN');
    try {
      const ids = [];
      for (let i = 0; i < 3 + rnd(3); i += 1) {
        const id = ev.createEvent({
          title: `Copy ${i}`, type: 'show', accountId: rnd(3) ? 'acc-mel' : null, venue: VENUES[rnd(3)],
          city: rnd(2) ? 'Kansas City' : null, notes: rnd(3) ? null : `note ${rnd(2)}`, localStart: '2026-10-18T20:00',
        }, C(db)).event.id;
        ids.push(id);
        for (const site of SITES) if (rnd(3) === 0) ev.setListing({ eventId: id, site }, C(db, STAMPS[rnd(3)]));
        for (let l = 0; l < rnd(3); l += 1) ev.linkEvent({ eventId: id, targetType: ['contact', 'file', 'task'][rnd(3)], targetId: `t-${rnd(3)}` }, C(db));
        if (rnd(2)) db.prepare("INSERT INTO file_items (id, file_sha, display_name, event_id, created_at, updated_at) VALUES (?, 'sha', 'f.pdf', ?, ?, ?)").run(`fi-${round}-${i}`, id, NOW, NOW);
        if (rnd(2)) {
          const note = `task-${round}-${i}`;
          db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, body, pinned, created_at, updated_at, payload_json, kind, due)
                      VALUES (?, 'acc-mel', 'artist', 'Send rider', 0, ?, ?, '{}', 'task', '2026-10-15')`).run(note, NOW, NOW);
          db.prepare(`INSERT INTO journal_task_meta (note_id, event_id, offset_days, occurrence_day, created_at, updated_at)
                      VALUES (?, ?, -3, '2026-10-15', ?, ?)`).run(note, id, NOW, NOW);
        }
      }
      const before = snap(ids);
      // Random merges and (possibly refused) undos.
      for (let op = 0; op < 10; op += 1) {
        const live = ids.filter((id) => !db.prepare('SELECT merged_into FROM events WHERE id = ?').get(id).merged_into);
        const merged = ids.filter((id) => !live.includes(id));
        try {
          if (merged.length && rnd(3) === 0) ev.unmergeEvents({ dropId: merged[rnd(merged.length)] }, C(db));
          else if (live.length > 1) ev.mergeEvents({ keepId: live[rnd(live.length)], dropId: live[rnd(live.length)] }, C(db));
        } catch (e) {
          if (e.code !== 'E_UNDO_ORDER' && !/different|Pick two|artists/.test(e.message)) throw e;
        }
      }
      // Undo everything, following undoFirst.
      for (let guard = 0; guard < 50; guard += 1) {
        const m = ids.find((id) => db.prepare('SELECT merged_into FROM events WHERE id = ?').get(id).merged_into);
        if (!m) break;
        let target = m;
        for (;;) {
          try { ev.unmergeEvents({ dropId: target }, C(db)); break; } catch (e) {
            assert.equal(e.code, 'E_UNDO_ORDER', e.message);
            target = e.undoFirst;
          }
        }
      }
      assert.deepEqual(snap(ids), before, `round ${round}`);
      rounds += 1;
    } finally {
      db.exec('ROLLBACK');
    }
  }
  assert.equal(rounds, 60);
});

// ---- G2 ----------------------------------------------------------------------
function calendarPlusEmail(db) {
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Elias @ Knuckleheads', '2026-10-18', { location: 'Knuckleheads, Kansas City' })] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  const e = ev.upsertFromProvider({ source: 'email', sourceRef: 'msg-9', title: 'Elias live (email)', type: 'show', accountId: 'acc-mel', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  ev.mergeEvents({ keepId: g, dropId: e }, C(db));
  ev.linkEvent({ eventId: g, targetType: 'contact', targetId: 'booker-1' }, C(db));
  return { src, g, e };
}

test('G2: unticking the kept event\'s calendar leaves the emailed gig visible, once', () => {
  const db = freshDb();
  const { src, g, e } = calendarPlusEmail(db);
  assert.deepEqual(titles(db), ['Elias @ Knuckleheads']);
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  assert.deepEqual(titles(db), ['Elias live (email)']);
  const shown = rm.listEvents(OCT, { db }).events[0];
  assert.deepEqual([shown.id, shown.groupId, shown.layer, shown.venue], [e, g, 'main', 'Knuckleheads']);
  assert.equal(rm.nextUp({ accountId: 'acc-mel', now: NOW }, { db }).event.id, e);
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.map((m) => m.label), ['Oct 18 · Knuckleheads show']);
  const detail = rm.getEvent({ id: e }, { db }).event;
  assert.deepEqual([detail.id, detail.title, detail.links.map((l) => l.targetId)], [e, 'Elias live (email)', ['booker-1']]);
  assert.deepEqual(rm.layerSafetyViolations({ db }), []);
  // Ticked again: the calendar row is shown, still once.
  cal.setSourceEnabled({ sourceId: src.id, enabled: true }, C(db));
  assert.deepEqual(titles(db), ['Elias @ Knuckleheads']);
});

test('G2: re-marking the kept event\'s calendar personal keeps the emailed show in reports, with no personal double', () => {
  const db = freshDb();
  const { src, e } = calendarPlusEmail(db);
  cal.setSourceKind({ sourceId: src.id, kind: 'personal' }, C(db));
  const all = rm.listEvents(OCT, { db }).events;
  assert.deepEqual(all.map((v) => [v.id, v.layer, v.neverInReports]), [[e, 'main', false]]);
  assert.equal(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.length, 1);
  assert.deepEqual(rm.layerSafetyViolations({ db }), []);
  assert.deepEqual(rm.layerSafetyViolations({ db, deep: true }), []);
  // A soft-deleted or cancelled group stays hidden through its stand-in too.
  ev.softDeleteEvent({ id: e }, C(db));
  assert.deepEqual(titles(db), []);
  ev.restoreEvent({ id: e }, C(db));
  assert.deepEqual(titles(db), ['Elias live (email)']);
});

test('G2: a personal calendar entry with no other source stays out of reports when its calendar is unticked', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'me@group', kind: 'personal', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Dentist', '2026-10-18')] }, C(db));
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  assert.deepEqual(titles(db), []);
});

// ---- G3 ----------------------------------------------------------------------
test('G3: cancelling a Google event here is refused (Google owns its status); a manual one cancels', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'press@group', kind: 'press', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Press day', '2026-10-18')] }, C(db));
  const g = db.prepare("SELECT id FROM events WHERE source = 'google'").get().id;
  assert.throws(() => ev.cancelEvent({ id: g }, C(db)), (err) => err.code === 'E_PROVIDER_STATUS' && /Google Calendar/.test(err.message));
  assert.throws(() => ev.uncancelEvent({ id: g }, C(db)), /Google Calendar/);
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Press day', '2026-10-18', { etag: '"2"', description: 'new' })] }, C(db));
  assert.deepEqual(titles(db), ['Press day']);
  const m = ev.createEvent({ title: 'Radio', type: 'press', localStart: '2026-10-19T09:00' }, C(db)).event.id;
  assert.equal(ev.cancelEvent({ id: m }, C(db)).ok, true);
  assert.deepEqual(titles(db), ['Press day']);
});

// ---- G4 ----------------------------------------------------------------------
test('G4: the default layer check is one query: 3,000 events in well under a second or two', () => {
  const db = freshDb();
  db.exec('BEGIN');
  const ins = db.prepare(`INSERT INTO events (id, account_id, type, title, starts_at, ends_at, tz, all_day, start_day, central_day, layer, source, status, created_at, updated_at)
                          VALUES (?, 'acc-mel', ?, ?, ?, NULL, 'America/Chicago', 0, ?, ?, ?, 'manual', 'confirmed', ?, ?)`);
  for (let i = 0; i < 3000; i += 1) {
    const day = new Date(Date.UTC(2026, 0, 1) + (i % 700) * 86400e3).toISOString().slice(0, 10);
    ins.run(`e-${i}`, i % 2 ? 'show' : 'other', `E ${i}`, `${day}T20:00:00.000Z`, day, day, i % 2 ? 'main' : 'personal', NOW, NOW);
  }
  db.exec('COMMIT');
  const t0 = Date.now();
  assert.deepEqual(rm.layerSafetyViolations({ db }), []);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  // 072: a Google hold (provider_hold) never reaches a main-layer view either.
  assert.deepEqual(rm.mainVisibleSql(), "e.deleted_at IS NULL AND e.status = 'confirmed' AND e.eff_layer = 'main' AND e.provider_hold = 0");
});

// ---- local label polish ------------------------------------------------------
test('local line: an abbreviation says "local", a city name stands alone (Tokyo, Sydney, Berlin)', () => {
  const db = freshDb();
  const mk = (tz, wall) => rm.getEvent({ id: ev.createEvent({ title: tz, localStart: wall, tz }, C(db)).event.id }, { db }).event.local.label;
  assert.equal(mk('Asia/Tokyo', '2026-10-21T09:00'), 'Wed, Oct 21 · 9:00 AM Tokyo time');
  assert.equal(mk('Australia/Sydney', '2026-10-21T19:00'), 'Wed, Oct 21 · 7:00 PM Sydney time');
  assert.equal(mk('Europe/Berlin', '2026-10-21T20:00'), 'Wed, Oct 21 · 8:00 PM CEST local');
});
