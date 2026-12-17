'use strict';

// 1.7 events + calendar sync (066 / 068), revision 2: the round-2 critic's
// repros as permanent tests (N1-N8), explicit calendar-source writes, the
// syncPlan helper, calendar-group cancel voting, the bounded range scan, and
// a fuzzed layer-safety invariant.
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

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-events-rev2-'));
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
const C = (db) => ({ db, now: NOW });
const OCT = { from: '2026-10-01', to: '2026-10-31' };
const titles = (db, range = OCT) => rm.listEvents(range, { db }).events.map((v) => v.title).sort();
const gig = (id, day, extra = {}) => ({
  id, status: 'confirmed', etag: `"${id}-1"`, summary: id, start: { dateTime: `${day}T20:00:00-05:00` }, end: { dateTime: `${day}T22:00:00-05:00` }, ...extra,
});
const BOSS = { accountEmail: 'boss@example.com' };

// ---- N1 ----------------------------------------------------------------------
test('N1: a partial upsertSource (engine refresh with only timeZone) keeps kind, artist, ticked state and name', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'me@group', displayName: 'Me', kind: 'personal', accountId: 'acc-mel', enabled: true }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('Dentist', '2026-10-18')] }, C(db));
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers, []);
  const r = cal.upsertSource({ ...BOSS, calendarId: 'me@group', timeZone: 'America/Chicago' }, C(db));
  assert.deepEqual([r.source.kind, r.source.account_id, r.source.enabled, r.source.display_name, r.source.time_zone, r.reprojected],
    ['personal', 'acc-mel', 1, 'Me', 'America/Chicago', 0]);
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers, []);
  assert.equal(rm.nextUp({ accountId: 'acc-mel', now: NOW }, { db }).event, null);
  // An explicit enabled:false is a change; an unticked calendar is not re-ticked by a later partial call.
  cal.upsertSource({ ...BOSS, calendarId: 'me@group', enabled: false }, C(db));
  assert.equal(cal.upsertSource({ ...BOSS, calendarId: 'me@group', displayName: 'Me' }, C(db)).source.enabled, 0);
  // Re-running the same full input re-projects nothing.
  const full = { ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' };
  cal.upsertSource(full, C(db));
  assert.equal(cal.upsertSource(full, C(db)).reprojected, 0);
  // A new calendar with no kind is personal (never in reports), not shows.
  assert.equal(cal.upsertSource({ ...BOSS, calendarId: 'new@group' }, C(db)).source.kind, 'personal');
  assert.throws(() => cal.upsertSource({ ...BOSS, calendarId: 'me@group', kind: 'gigs' }, C(db)), /calendar kind/);
});

test('registerSource is insert-only with safe defaults; provider-fact setters never move events', () => {
  const db = freshDb();
  const r1 = cal.registerSource({ ...BOSS, calendarId: 'found@group', displayName: 'Found', timeZone: 'Europe/London' }, C(db));
  assert.equal(r1.created, true);
  assert.deepEqual([r1.source.kind, r1.source.enabled, r1.source.account_id], ['personal', 0, null]);
  // The owner ticks it and makes it a shows calendar for Elias.
  cal.setSourceKind({ sourceId: r1.source.id, kind: 'shows' }, C(db));
  cal.setSourceArtist({ sourceId: r1.source.id, accountId: 'acc-mel' }, C(db));
  cal.setSourceEnabled({ sourceId: r1.source.id, enabled: true }, C(db));
  cal.applyProviderEvents({ sourceId: r1.source.id, items: [gig('Knuckleheads', '2026-10-18')] }, C(db));
  // The engine finds it again: nothing the owner chose changes.
  const r2 = cal.registerSource({ ...BOSS, calendarId: 'found@group', displayName: 'Renamed', timeZone: 'America/Chicago' }, C(db));
  assert.equal(r2.created, false);
  assert.deepEqual([r2.source.kind, r2.source.enabled, r2.source.account_id, r2.source.display_name], ['shows', 1, 'acc-mel', 'Found']);
  assert.equal(cal.setSourceTimeZone({ sourceId: r1.source.id, timeZone: 'America/Chicago' }, C(db)).reprojected, 0);
  assert.equal(cal.setSourceDisplayName({ sourceId: r1.source.id, displayName: 'Shows' }, C(db)).reprojected, 0);
  assert.deepEqual(rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers.map((m) => m.label), ['Oct 18 · Knuckleheads show']);
  // Re-mapping the artist moves the event and keeps its duplicate key in step (N6).
  assert.equal(cal.setSourceArtist({ sourceId: r1.source.id, accountId: 'acc-felix' }, C(db)).reprojected, 1);
  const row = db.prepare("SELECT account_id, dedupe_key FROM events WHERE source = 'google'").get();
  assert.equal(row.account_id, 'acc-felix');
  assert.ok(row.dedupe_key.startsWith('acc-felix|2026-10-18|'), row.dedupe_key);
  assert.throws(() => cal.setSourceArtist({ sourceId: r1.source.id, accountId: 'nope' }, C(db)), /Unknown artist/);
  assert.throws(() => cal.setSourceTimeZone({ sourceId: r1.source.id, timeZone: 'Mars/Olympus' }, C(db)), /time zone/);
});

// ---- N2 ----------------------------------------------------------------------
test('N2: an incremental read during an open paged full read is not swept by the finish', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('a', '2026-10-10'), gig('b', '2026-10-11')] }, C(db));
  const { runId } = cal.beginFullSync({ sourceId: src.id }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, runId, items: [gig('a', '2026-10-10')], nextPageToken: 'p2' }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, items: [gig('c', '2026-10-12')], nextSyncToken: 'inc' }, C(db));
  cal.applyProviderEvents({ sourceId: src.id, runId, items: [gig('b', '2026-10-11')] }, C(db));
  assert.equal(cal.finishFullSync({ sourceId: src.id, runId, nextSyncToken: 'full' }, C(db)).cancelled, 0);
  assert.deepEqual(titles(db), ['a', 'b', 'c']);
  // A one-shot full read supersedes an open paged run: its finish is refused.
  const r2 = cal.beginFullSync({ sourceId: src.id }, C(db)).runId;
  cal.applyProviderEvents({ sourceId: src.id, fullSync: true, items: [gig('a', '2026-10-10'), gig('b', '2026-10-11'), gig('c', '2026-10-12')] }, C(db));
  assert.throws(() => cal.finishFullSync({ sourceId: src.id, runId: r2 }, C(db)), /no longer current/);
  assert.deepEqual(titles(db), ['a', 'b', 'c']);
});

test('syncPlan: skip / reauth / full / incremental', () => {
  const db = freshDb();
  const src = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows' }, C(db)).source;
  assert.deepEqual(cal.getSyncPlan({ sourceId: src.id }, C(db)), { mode: 'full', staleRunId: null });
  const { runId } = cal.beginFullSync({ sourceId: src.id }, C(db));
  assert.deepEqual(cal.getSyncPlan({ sourceId: src.id }, C(db)), { mode: 'full', staleRunId: runId });
  cal.finishFullSync({ sourceId: src.id, runId, nextSyncToken: 'tok' }, C(db));
  assert.deepEqual(cal.getSyncPlan({ sourceId: src.id }, C(db)), { mode: 'incremental', syncToken: 'tok', openRunId: null });
  cal.resetSyncToken({ sourceId: src.id }, C(db)); // Google said 410 Gone
  assert.equal(cal.getSyncPlan({ sourceId: src.id }, C(db)).mode, 'full');
  cal.recordSyncError({ sourceId: src.id, error: 'invalid_grant', needsReauth: true }, C(db));
  assert.equal(cal.getSyncPlan({ sourceId: src.id }, C(db)).mode, 'reauth');
  cal.setSourceEnabled({ sourceId: src.id, enabled: false }, C(db));
  assert.equal(cal.getSyncPlan({ sourceId: src.id }, C(db)).mode, 'skip');
  assert.equal(cal.syncPlan(null, null).mode, 'skip');
  assert.equal(cal.getSyncPlan({ sourceId: 'nope' }, C(db)).mode, 'skip');
});

// ---- N3 ----------------------------------------------------------------------
test('N3: a marker for an event that began before the range sits on `from` and says since when', () => {
  const db = freshDb();
  ev.createEvent({ title: 'Tour', type: 'campaign', accountId: 'acc-mel', allDay: true, startDay: '2026-09-28', endDay: '2026-10-03' }, C(db));
  ev.createEvent({ title: 'Knuckleheads', type: 'show', accountId: 'acc-mel', localStart: '2026-10-18T20:00' }, C(db));
  const m = rm.chartMarkers({ accountId: 'acc-mel', ...OCT }, { db }).markers;
  assert.deepEqual(m.map((x) => [x.day, x.label]), [['2026-10-01', 'Oct 1 · Tour (since Sep 28)'], ['2026-10-18', 'Oct 18 · Knuckleheads show']]);
  for (const x of m) assert.ok(x.day >= OCT.from && x.day <= OCT.to);
});

// ---- N4 ----------------------------------------------------------------------
test('N4: changing only the zone keeps the wall time and the length', () => {
  const db = freshDb();
  const e = ev.createEvent({ title: 'London gig', type: 'show', localStart: '2026-10-20T20:00', localEnd: '2026-10-20T22:30' }, C(db)).event;
  const u = ev.updateEvent({ id: e.id, tz: 'Europe/London' }, C(db)).event;
  assert.equal(u.starts_at, '2026-10-20T19:00:00.000Z');
  assert.equal(u.ends_at, '2026-10-20T21:30:00.000Z');
  const v = rm.getEvent({ id: e.id }, { db }).event;
  assert.equal(v.central.label, 'Tue, Oct 20 · 2:00 PM CDT');
  assert.equal(v.local.label, 'Tue, Oct 20 · 8:00 PM BST local');
  // A zone change WITH a new start uses the start as given.
  const w = ev.updateEvent({ id: e.id, tz: 'America/Chicago', startsAt: '2026-10-20T19:00:00Z' }, C(db)).event;
  assert.equal(w.starts_at, '2026-10-20T19:00:00.000Z');
});

// ---- N5 (rev4: undo is last-in, first-out, G1) -------------------------------
test('N5: an earlier merge under a re-merged keeper is undone in order (outer first), without doubling anything', () => {
  const db = freshDb();
  const mk = (title) => ev.createEvent({ title, type: 'show', accountId: 'acc-mel', venue: 'Knuckleheads', localStart: '2026-10-18T20:00' }, C(db)).event.id;
  const A = mk('A'); const B = mk('B'); const Cc = mk('C');
  ev.linkEvent({ eventId: Cc, targetType: 'contact', targetId: 'c-jane' }, C(db));
  ev.linkEvent({ eventId: A, targetType: 'file', targetId: 'f-rider' }, C(db));
  ev.mergeEvents({ keepId: A, dropId: Cc }, C(db));
  ev.mergeEvents({ keepId: B, dropId: A }, C(db));
  assert.equal(db.prepare('SELECT merged_into FROM events WHERE id = ?').get(Cc).merged_into, B);
  // C came through A: A must be undone first, and the refusal names it.
  assert.throws(() => ev.unmergeEvents({ dropId: Cc }, C(db)), (e) => e.code === 'E_UNDO_ORDER' && e.undoFirst === A && /later merge first/.test(e.message));
  const links = (id) => db.prepare('SELECT target_type || \':\' || target_id AS k FROM event_links WHERE event_id = ? ORDER BY k').all(id).map((r) => r.k);
  assert.deepEqual(links(B), ['contact:c-jane', 'file:f-rider'], 'the refused undo changed nothing');
  ev.unmergeEvents({ dropId: A }, C(db));
  assert.equal(db.prepare('SELECT merged_into FROM events WHERE id = ?').get(Cc).merged_into, A);
  assert.deepEqual(links(A), ['contact:c-jane', 'file:f-rider']);
  assert.deepEqual(links(B), []);
  assert.deepEqual(ev.unmergeEvents({ dropId: Cc }, C(db)).keepId, A);
  assert.deepEqual(links(Cc), ['contact:c-jane']);
  assert.deepEqual(links(A), ['file:f-rider']);
  assert.deepEqual(titles(db).sort(), ['A', 'B', 'C']);
});

// ---- N6 ----------------------------------------------------------------------
test('N6: a merge fill keeps the kept event\'s duplicate key in step', () => {
  const db = freshDb();
  const keep = ev.createEvent({ title: 'Knuckleheads', type: 'show', localStart: '2026-10-18T20:00' }, C(db)).event;
  const drop = ev.createEvent({ title: 'Knuckleheads', type: 'show', accountId: 'acc-mel', venue: 'Knuckleheads Saloon', localStart: '2026-10-18T20:00' }, C(db)).event;
  ev.mergeEvents({ keepId: keep.id, dropId: drop.id }, C(db));
  const k = db.prepare('SELECT account_id, venue, dedupe_key FROM events WHERE id = ?').get(keep.id);
  assert.equal(k.dedupe_key, ev.dedupeKey(k.account_id, '2026-10-18', k.venue, 'Knuckleheads'));
  assert.ok(k.dedupe_key.startsWith('acc-mel|'));
  ev.unmergeEvents({ dropId: drop.id }, C(db));
  assert.ok(db.prepare('SELECT dedupe_key FROM events WHERE id = ?').get(keep.id).dedupe_key.startsWith('*|'));
});

// ---- N7 ----------------------------------------------------------------------
test('N7: the local line names the zone (BST, CEST) or the city when there is no abbreviation', () => {
  const db = freshDb();
  const mk = (tz, wall) => rm.getEvent({ id: ev.createEvent({ title: tz, localStart: wall, tz }, C(db)).event.id }, { db }).event.local.label;
  assert.equal(mk('Europe/London', '2026-10-20T20:00'), 'Tue, Oct 20 · 8:00 PM BST local');
  assert.equal(mk('Europe/London', '2026-11-20T20:00'), 'Fri, Nov 20 · 8:00 PM GMT local');
  assert.equal(mk('Europe/Paris', '2026-10-20T20:00'), 'Tue, Oct 20 · 8:00 PM CEST local');
  assert.equal(mk('Asia/Tokyo', '2026-10-21T09:00'), 'Wed, Oct 21 · 9:00 AM Tokyo time');
  assert.equal(mk('America/New_York', '2026-10-20T20:00'), 'Tue, Oct 20 · 8:00 PM EDT local');
});

// ---- calendar group voting -----------------------------------------------------
test('a merged gig on two calendars is cancelled only when both calendars drop it; an email does not vote', () => {
  const db = freshDb();
  const s1 = cal.upsertSource({ ...BOSS, calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  const s2 = cal.upsertSource({ ...BOSS, calendarId: 'tour@group', kind: 'shows', accountId: 'acc-mel' }, C(db)).source;
  cal.applyProviderEvents({ sourceId: s1.id, items: [gig('g1', '2026-10-18', { summary: 'Knuckleheads' })] }, C(db));
  cal.applyProviderEvents({ sourceId: s2.id, items: [gig('g2', '2026-10-18', { summary: 'Knuckleheads' })] }, C(db));
  const [a, b] = db.prepare("SELECT id FROM events WHERE source = 'google' ORDER BY source_ref").all().map((r) => r.id);
  ev.mergeEvents({ keepId: a, dropId: b }, C(db));
  // The absorbed calendar drops it: the kept one still says confirmed.
  cal.applyProviderEvents({ sourceId: s2.id, items: [{ id: 'g2', status: 'cancelled' }] }, C(db));
  assert.deepEqual(titles(db), ['Knuckleheads']);
  // Now the kept row's own calendar drops it too: gone.
  cal.applyProviderEvents({ sourceId: s1.id, items: [{ id: 'g1', status: 'cancelled' }] }, C(db));
  assert.deepEqual(titles(db), []);
  // One comes back: so does the gig.
  cal.applyProviderEvents({ sourceId: s2.id, items: [gig('g2', '2026-10-18', { summary: 'Knuckleheads', etag: '"g2-2"' })] }, C(db));
  assert.deepEqual(titles(db), ['Knuckleheads']);
});

// ---- bounded range scan ------------------------------------------------------
test('range reads are bounded on the central_day index; events longer than the bound are refused', () => {
  const db = freshDb();
  assert.equal(rm.MAX_SPAN_DAYS, ev.MAX_SPAN_DAYS);
  assert.throws(() => ev.createEvent({ title: 'Forever', allDay: true, startDay: '2026-01-01', endDay: '2027-03-01' }, C(db)), /at most 400 days/);
  assert.throws(() => ev.createEvent({ title: 'Forever', localStart: '2026-01-01T10:00', localEnd: '2027-03-01T10:00' }, C(db)), /at most 400 days/);
  ev.createEvent({ title: 'Year campaign', type: 'campaign', allDay: true, startDay: '2025-11-01', endDay: '2026-10-31' }, C(db));
  assert.deepEqual(titles(db), ['Year campaign'], 'a long event that began 11 months earlier is still in range');
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM events WHERE central_day >= date('2026-10-01', '-400 days') AND central_day <= '2026-10-31'`).all()
    .map((r) => r.detail).join(' ');
  assert.match(plan, /idx_events_central_day \(central_day>\? AND central_day<\?\)/);
});

// ---- fuzzed layer invariant ----------------------------------------------------
test('layer safety: 200 random sequences never put a travel / personal event in markers, Next up or the main list', () => {
  const db = freshDb();
  let seed = 17;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const KINDS = ['shows', 'press', 'travel', 'personal'];
  const ACCS = ['acc-mel', 'acc-felix', null];
  const cals = ['a@group', 'b@group', 'c@group'];
  const days = ['2026-10-05', '2026-10-06', '2026-10-07'];
  let checked = 0;
  for (let s = 0; s < 200; s += 1) {
    db.exec('BEGIN');
    try {
      const srcIds = cals.map((c) => cal.upsertSource({ ...BOSS, calendarId: c, kind: pick(KINDS), accountId: pick(ACCS) }, C(db)).source.id);
      ev.createEvent({ title: 'Manual gig', type: 'show', accountId: 'acc-mel', venue: 'Knuckleheads', localStart: '2026-10-06T20:00' }, C(db));
      for (let op = 0; op < 8; op += 1) {
        const sid = pick(srcIds);
        const r = rnd();
        try {
          if (r < 0.35) {
            const id = `g${Math.floor(rnd() * 4)}`;
            const item = rnd() < 0.2 ? { id, status: 'cancelled' } : gig(id, pick(days), { summary: 'Knuckleheads', etag: `"${s}-${op}"` });
            cal.applyProviderEvents({ sourceId: sid, items: [item] }, C(db));
          } else if (r < 0.5) cal.upsertSource({ ...BOSS, calendarId: pick(cals), ...(rnd() < 0.5 ? { kind: pick(KINDS) } : { timeZone: 'America/Chicago' }) }, C(db));
          else if (r < 0.6) cal.setSourceKind({ sourceId: sid, kind: pick(KINDS) }, C(db));
          else if (r < 0.65) cal.setSourceArtist({ sourceId: sid, accountId: pick(ACCS) }, C(db));
          else if (r < 0.7) cal.registerSource({ ...BOSS, calendarId: pick(cals), timeZone: 'Europe/London' }, C(db));
          else if (r < 0.88) {
            const ids = db.prepare('SELECT id FROM events WHERE merged_into IS NULL AND deleted_at IS NULL').all().map((x) => x.id);
            if (ids.length > 1) ev.mergeEvents({ keepId: pick(ids), dropId: pick(ids) }, C(db));
          } else {
            const m = db.prepare('SELECT id FROM events WHERE merged_into IS NOT NULL').all().map((x) => x.id);
            if (m.length) ev.unmergeEvents({ dropId: pick(m) }, C(db));
          }
        } catch (err) {
          // Refusals (cross-layer merge, chained undo, ...) are fine; anything else is a bug.
          if (!err || err.code !== 'E_INVALID') {
            if (!/merge|merged|cancelled|artists|events|Pick two/i.test(String(err && err.message))) throw err;
          }
        }
        assert.deepEqual(rm.layerSafetyViolations({ db, deep: true }), [], `sequence ${s} op ${op}`);
        checked += 1;
      }
    } finally {
      db.exec('ROLLBACK');
    }
  }
  assert.equal(checked, 1600);
});
