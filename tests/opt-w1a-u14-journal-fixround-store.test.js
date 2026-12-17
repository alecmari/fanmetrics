'use strict';

// optimize-16 w1a (2026-09-25) · unit 1.4 fix round — the write model's
// honesty about a moved task's done moment.
//
// A task moved from the old Today list already ticked has no recorded done
// moment, so the move stamps the move time with payload.doneAtBasis = 'moved'
// and the view says "Done by {date}". The verifier found that basis survived
// a reopen + re-tick: the owner's own later tick then read "Done by Oct 1"
// for a moment the app DID record. Pins:
//   1 · re-ticking a task that is still done keeps its first moment AND basis;
//   2 · reopening clears done_at and the basis; the next tick is 'marked';
//   3 · turning a moved done task into a note drops the basis with done_at;
//   4 · other payload keys (origin, legacyId) are never touched;
//   5 · a hand-damaged payload_json never fails the owner's edit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1a-u14-fixround-'));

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
const { loadJournalNote } = require('../electron/v2/read-models/journal-read-model');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n += 1;
  bootstrap(path.join(TEST_BASE, `f-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedAccount(db) {
  const id = crypto.randomUUID();
  const ts = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', ts, ts);
  return id;
}
function moveDone(accountId, legacyId = 't1:abcd') {
  const v = journal.validateJournalCreate({ body: 'Old list item', kind: 'task', done: true, origin: 'today-tasks', legacyId });
  const r = journal.createNote({ accountId, ...v, createdAt: '2026-09-25T08:00:00.000Z' });
  assert.ok(r && r.ok, JSON.stringify(r));
  return r.id;
}
const payloadOf = (db, id) => JSON.parse(db.prepare('SELECT payload_json p FROM journal_notes WHERE id = ?').get(id).p);
const rowOf = (db, id) => db.prepare('SELECT kind, done_at, due, payload_json FROM journal_notes WHERE id = ?').get(id);

test('a moved done task reads "moved" until the owner reopens it', () => {
  const db = freshDb();
  const acct = seedAccount(db);
  const id = moveDone(acct);
  assert.equal(payloadOf(db, id).doneAtBasis, 'moved');
  assert.equal(loadJournalNote(acct, id).doneAtBasis, 'moved');

  // 1 · a re-tick while still done keeps the first moment AND its basis.
  journal.updateNote({ accountId: acct, id, patch: { done: true }, updatedAt: '2026-09-30T10:00:00.000Z' });
  assert.equal(rowOf(db, id).done_at, '2026-09-25T08:00:00.000Z');
  assert.equal(payloadOf(db, id).doneAtBasis, 'moved');
});

test('reopen clears the moment and its basis; the next tick is a moment the app recorded', () => {
  const db = freshDb();
  const acct = seedAccount(db);
  const id = moveDone(acct);
  journal.updateNote({ accountId: acct, id, patch: { done: false }, updatedAt: '2026-10-01T10:00:00.000Z' });
  assert.equal(rowOf(db, id).done_at, null);
  assert.equal('doneAtBasis' in payloadOf(db, id), false);
  journal.updateNote({ accountId: acct, id, patch: { done: true }, updatedAt: '2026-10-01T15:00:00.000Z' });
  assert.equal(rowOf(db, id).done_at, '2026-10-01T15:00:00.000Z');
  const p = payloadOf(db, id);
  assert.equal('doneAtBasis' in p, false);
  // 4 · the provenance of the move is kept.
  assert.equal(p.origin, 'today-tasks');
  assert.equal(p.legacyId, 't1:abcd');
  const read = loadJournalNote(acct, id);
  assert.equal(read.doneAt, '2026-10-01T15:00:00.000Z');
  assert.equal(read.doneAtBasis, 'marked', 'the view now says "Done Oct 1", not "Done by"');
});

test('a moved task turned into a note drops the basis with done_at', () => {
  const db = freshDb();
  const acct = seedAccount(db);
  const id = moveDone(acct);
  journal.updateNote({ accountId: acct, id, patch: { kind: 'note' } });
  const r = rowOf(db, id);
  assert.equal(r.kind, 'note');
  assert.equal(r.done_at, null);
  assert.equal('doneAtBasis' in payloadOf(db, id), false);
  assert.equal(payloadOf(db, id).origin, 'today-tasks');
});

test('a task the owner created and ticked never carries a basis at all', () => {
  const db = freshDb();
  const acct = seedAccount(db);
  const r = journal.createNote({ accountId: acct, ...journal.validateJournalCreate({ body: 'Do it', kind: 'task' }) });
  journal.updateNote({ accountId: acct, id: r.id, patch: { done: true } });
  assert.equal('doneAtBasis' in payloadOf(db, r.id), false);
  assert.equal(loadJournalNote(acct, r.id).doneAtBasis, 'marked');
});

test('a hand-damaged payload_json never fails the owner\'s edit (left as it is)', () => {
  const db = freshDb();
  const acct = seedAccount(db);
  const id = moveDone(acct);
  db.prepare("UPDATE journal_notes SET payload_json = 'not json' WHERE id = ?").run(id);
  const res = journal.updateNote({ accountId: acct, id, patch: { done: false } });
  assert.deepEqual(res, { ok: true, updated: 1 });
  assert.equal(rowOf(db, id).done_at, null);
  assert.equal(rowOf(db, id).payload_json, 'not json');
});
