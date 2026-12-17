'use strict';

// optimize-16 w1ai integrator A (2026-09-25) — two journal model fixes the
// w1a verifier found.
//
//  1 · The chart-marker feed has its OWN query. It used to read through the
//      panel list, whose 500-row cap is ordered open tasks first, then pinned,
//      then newest — so older dated notes could drop off a chart with no sign
//      the list was cut. `{ feed: 'markers' }` reads notes only (never tasks),
//      every dated note (inside from–to when given) plus the chart's own
//      release/post notes, newest first, with its own cap and an honest
//      `truncated`.
//  2 · A moved task that already exists takes a later "done" from the old
//      Today list (the board can write its list back after a move), but only
//      onto a LIVE, OPEN task: never a resurrection, never a reopen, never a
//      second done moment, never onto a task the owner turned into a note.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1ai-a-journal-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep not installed */ }
}
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', {
  ipcMain: { handle: () => {}, on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const journal = require('../electron/v2/write-models/journal');
const rm = require('../electron/v2/read-models/journal-read-model');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `m-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});
const uid = () => crypto.randomUUID();
function seedAccount(db) {
  const id = uid();
  const ts = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', ts, ts);
  return id;
}
function seedRelease(db, accountId) {
  const id = uid();
  const ts = new Date().toISOString();
  db.prepare('INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run(id, accountId, 'September', `k-${id}`, ts, ts);
  return id;
}
const mk = (a, o, at) => journal.createNote({ accountId: a, ...journal.validateJournalCreate(o), createdAt: at });
const markers = (a, o = {}) => rm.loadJournalNotes(a, journal.validateJournalListOpts({ feed: 'markers', ...o }));

// ── 1 · the marker feed ────────────────────────────────────────────────────

test('validator: the marker feed takes an optional range and an optional release/post chart scope', () => {
  assert.deepEqual(journal.validateJournalListOpts({ feed: 'markers' }), { feed: 'markers' });
  assert.deepEqual(journal.validateJournalListOpts({ feed: 'markers', from: '2026-07-01', to: '2026-09-30' }),
    { feed: 'markers', from: '2026-07-01', to: '2026-09-30' });
  assert.deepEqual(journal.validateJournalListOpts({ feed: 'markers', scopeType: 'post', scopeRef: 42 }),
    { feed: 'markers', scopeType: 'post', scopeRef: '42' });
  assert.throws(() => journal.validateJournalListOpts({ feed: 'everything' }), /Unknown journal feed/);
  assert.throws(() => journal.validateJournalListOpts({ feed: 'markers', kind: 'task' }), /never tasks/);
  assert.throws(() => journal.validateJournalListOpts({ feed: 'markers', scopeType: 'date', scopeRef: '2026-09-01' }), /release or a post/);
  assert.throws(() => journal.validateJournalListOpts({ feed: 'markers', from: '2026-09-30', to: '2026-09-01' }), /start before/);
  assert.throws(() => journal.validateJournalListOpts({ feed: 'markers', from: '2026-09-01' }), /real calendar dates/);
  // The plain list is unchanged.
  assert.deepEqual(journal.validateJournalListOpts({ from: '2026-07-01', to: '2026-07-31' }),
    { scopeType: 'date', from: '2026-07-01', to: '2026-07-31' });
});

test('markers: notes only, dated notes plus the chart\'s own release notes, newest first; tasks and other scopes never', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const rel = seedRelease(db, a);
  const other = seedRelease(db, a);
  mk(a, { body: 'dated old', scopeType: 'date', scopeRef: '2026-06-01' }, '2026-06-01T12:00:00.000Z');
  mk(a, { body: 'dated new', scopeType: 'date', scopeRef: '2026-09-21' }, '2026-09-21T12:00:00.000Z');
  mk(a, { body: 'a dated task', kind: 'task', scopeType: 'date', scopeRef: '2026-09-22' }, '2026-09-22T12:00:00.000Z');
  mk(a, { body: 'artist note', pinned: true }, '2026-09-23T12:00:00.000Z');
  mk(a, { body: 'release note', scopeType: 'release', scopeRef: rel }, '2026-08-10T12:00:00.000Z');
  mk(a, { body: 'other release note', scopeType: 'release', scopeRef: other }, '2026-08-11T12:00:00.000Z');
  const gone = mk(a, { body: 'deleted dated', scopeType: 'date', scopeRef: '2026-09-01' }, '2026-09-01T12:00:00.000Z');
  journal.deleteNote({ accountId: a, id: gone.id });

  const all = markers(a);
  assert.deepEqual(all.notes.map((n) => n.body), ['dated new', 'dated old']);
  assert.equal(all.truncated, false);
  assert.ok(all.generatedAt, 'a real read carries generatedAt');

  assert.deepEqual(markers(a, { scopeType: 'release', scopeRef: rel }).notes.map((n) => n.body),
    ['dated new', 'release note', 'dated old']);
  assert.deepEqual(markers(a, { from: '2026-09-01', to: '2026-09-30' }).notes.map((n) => n.body), ['dated new']);
  assert.deepEqual(markers(a, { from: '2026-08-01', to: '2026-08-31', scopeType: 'release', scopeRef: rel }).notes.map((n) => n.body),
    ['release note']);
});

test('markers: 600 dated notes are all there even when open tasks and pinned notes fill the panel list', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const ins = db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, kind, due)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const day = (i) => new Date(Date.UTC(2024, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  db.exec('BEGIN');
  for (let i = 0; i < 600; i += 1) ins.run(uid(), a, 'date', day(i), `dated ${i}`, 0, `${day(i)}T12:00:00.000Z`, `${day(i)}T12:00:00.000Z`, 'note', null);
  for (let i = 0; i < 300; i += 1) ins.run(uid(), a, 'artist', null, `task ${i}`, 0, '2026-09-24T12:00:00.000Z', '2026-09-24T12:00:00.000Z', 'task', null);
  for (let i = 0; i < 300; i += 1) ins.run(uid(), a, 'artist', null, `pinned ${i}`, 1, '2026-09-24T12:00:00.000Z', '2026-09-24T12:00:00.000Z', 'note', null);
  db.exec('COMMIT');

  const list = rm.loadJournalNotes(a);
  assert.equal(list.truncated, true, 'the panel list is cut at 500 …');
  assert.equal(list.notes.filter((n) => n.scopeType === 'date').length, 0, '… and holds no dated note at all');

  const feed = markers(a);
  assert.equal(feed.truncated, false);
  assert.equal(feed.notes.length, 600, 'every dated note reaches the chart');
  assert.equal(feed.notes[0].scopeRef, day(599), 'newest first');
  assert.equal(feed.notes[599].scopeRef, day(0));
});

test('markers: past its own cap the feed keeps the newest and says it was cut', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const ins = db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?)`);
  const n = rm.MARKER_MAX_ROWS + 5;
  const day = (i) => new Date(Date.UTC(2015, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  db.exec('BEGIN');
  for (let i = 0; i < n; i += 1) ins.run(uid(), a, 'date', day(i), `d${i}`, 0, 't', 't');
  db.exec('COMMIT');
  const feed = markers(a);
  assert.equal(feed.truncated, true);
  assert.equal(feed.notes.length, rm.MARKER_MAX_ROWS);
  assert.equal(feed.notes[0].scopeRef, day(n - 1));
});

test('markers: an unknown artist or no DB reads as the frozen EMPTY (generatedAt null)', () => {
  freshDb();
  const res = markers(uid());
  assert.deepEqual(res, { notes: [], truncated: false, generatedAt: null });
});

// ── 2 · done carries over onto an existing moved task ──────────────────────

const MOVE = (done, legacyId = 't7:feed') => journal.validateJournalCreate({
  body: 'book the van', kind: 'task', done, origin: 'today-tasks', legacyId,
});

test('carryover: a later "done" from the old list reaches the open Journal task, as a "done by" moment', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const first = journal.createNote({ accountId: a, ...MOVE(false), createdAt: '2026-09-20T10:00:00.000Z' });
  assert.equal(rm.loadJournalNote(a, first.id).doneAt, null);
  const again = journal.createNote({ accountId: a, ...MOVE(true), createdAt: '2026-09-24T10:00:00.000Z' });
  assert.deepEqual([again.id, again.existed, again.doneCarried], [first.id, true, true]);
  const n = rm.loadJournalNote(a, first.id);
  assert.equal(n.doneAt, '2026-09-24T10:00:00.000Z');
  assert.equal(n.doneAtBasis, 'moved', 'the app did not see the tick, so the date is a "by" date');
  assert.deepEqual([n.origin, n.legacyId], ['today-tasks', 't7:feed'], 'provenance kept');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_notes WHERE account_id = ?').get(a).n, 1, 'still one row');
  // A reopen by the owner then a tick is the app's own moment again.
  journal.updateNote({ accountId: a, id: first.id, patch: { done: false } });
  journal.updateNote({ accountId: a, id: first.id, patch: { done: true }, updatedAt: '2026-09-25T09:00:00.000Z' });
  assert.equal(rm.loadJournalNote(a, first.id).doneAtBasis, 'marked');
});

test('carryover: never reopens, never re-stamps, never resurrects, never touches a task turned into a note', () => {
  const db = freshDb();
  const a = seedAccount(db);
  // Done in the Journal, stale "not done" in the old list → stays done.
  const t1 = journal.createNote({ accountId: a, ...MOVE(false, 'a:1') });
  journal.updateNote({ accountId: a, id: t1.id, patch: { done: true }, updatedAt: '2026-09-21T10:00:00.000Z' });
  const r1 = journal.createNote({ accountId: a, ...MOVE(false, 'a:1') });
  assert.equal(r1.doneCarried, false);
  assert.equal(rm.loadJournalNote(a, t1.id).doneAt, '2026-09-21T10:00:00.000Z');
  // Already done → the repeat's done keeps the first moment and basis.
  const r1b = journal.createNote({ accountId: a, ...MOVE(true, 'a:1'), createdAt: '2026-09-29T10:00:00.000Z' });
  assert.equal(r1b.doneCarried, false);
  assert.deepEqual([rm.loadJournalNote(a, t1.id).doneAt, rm.loadJournalNote(a, t1.id).doneAtBasis], ['2026-09-21T10:00:00.000Z', 'marked']);
  // Deleted → never resurrected, never ticked.
  const t2 = journal.createNote({ accountId: a, ...MOVE(false, 'a:2') });
  journal.deleteNote({ accountId: a, id: t2.id });
  const r2 = journal.createNote({ accountId: a, ...MOVE(true, 'a:2') });
  assert.deepEqual([r2.id, r2.doneCarried], [t2.id, false]);
  assert.equal(rm.loadJournalNote(a, t2.id), null);
  assert.equal(db.prepare('SELECT done_at FROM journal_notes WHERE id = ?').get(t2.id).done_at, null);
  // Turned into a note → stays a note.
  const t3 = journal.createNote({ accountId: a, ...MOVE(false, 'a:3') });
  journal.updateNote({ accountId: a, id: t3.id, patch: { kind: 'note' } });
  const r3 = journal.createNote({ accountId: a, ...MOVE(true, 'a:3') });
  assert.equal(r3.doneCarried, false);
  assert.deepEqual([rm.loadJournalNote(a, t3.id).kind, rm.loadJournalNote(a, t3.id).doneAt], ['note', null]);
});

test('carryover: a hand-damaged payload elsewhere never fails the move lookup', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const t = journal.createNote({ accountId: a, ...MOVE(false, 'b:1') });
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, payload_json)
      VALUES (?,?, 'artist', NULL, 'damaged', 0, 't', 't', 'not json')`).run(uid(), a);
  const again = journal.createNote({ accountId: a, ...MOVE(true, 'b:1') });
  assert.deepEqual([again.id, again.existed, again.doneCarried], [t.id, true, true]);
});


// 2026-09-25 optimize-16 store audit (058): a reopened task stays open when
// the old Today list repeats done:true; a no-op patch is a success.
test('store audit: a stale done:true repeat never re-closes a task the owner reopened', () => {
  const db = freshDb(); const a = seedAccount(db);
  const first = journal.createNote({ accountId: a, ...MOVE(true), createdAt: '2026-09-20T10:00:00.000Z' });
  journal.updateNote({ accountId: a, id: first.id, patch: { done: false } });
  const again = journal.createNote({ accountId: a, ...MOVE(true), createdAt: '2026-09-24T10:00:00.000Z' });
  assert.equal(again.existed, true);
  assert.equal(again.doneCarried, false);
  const row = db.prepare('SELECT done_at, payload_json FROM journal_notes WHERE id = ?').get(first.id);
  assert.equal(row.done_at, null);
  assert.ok(JSON.parse(row.payload_json).reopenedAt, 'reopen is stamped');
});

test('store audit: a patch that changes nothing on a live note is a no-op success', () => {
  const db = freshDb(); const a = seedAccount(db);
  const n = mk(a, { body: 'plain note' }, '2026-09-22T12:00:00.000Z');
  const res = journal.updateNote({ accountId: a, id: n.id, patch: journal.validateJournalPatch({ due: null }) });
  assert.equal(res.ok, true);
  assert.equal(res.updated, 1);
});
