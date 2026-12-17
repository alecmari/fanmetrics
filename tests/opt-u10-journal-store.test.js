'use strict';

// optimize-16 U10 (2026-09-24) — the Journal store: migration 056, its
// write/read models, the boundary validators, and the four journal:* IPC
// handlers.
//
// What this pins, beyond "the CRUD works":
//  1 · the migration is additive + idempotent, lands in sqlite_master once,
//      and its CHECKs refuse what the store must never hold (unknown scope, an
//      artist note with a ref, a scoped note without one, an empty/oversized
//      body) — and NO column holds a figure;
//  2 · notes never cross artists: a list is one artist's; a release/post from
//      another artist is refused at write; a note about a release that was
//      later removed reports `scopeMissing` instead of widening silently;
//  3 · soft delete: a deleted note leaves every read and cannot be edited;
//  4 · the handlers run validateSender → validateAccountId → validators and
//      turn a validation failure into `{ error }`, and every write returns the
//      row RE-READ from the store.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u10-journal-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep not installed */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
const registeredHandlers = new Map();
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});
stubCacheEntry('../electron/store', {
  loadSettings: () => ({ aiEnabled: false, organizationMode: false }),
  loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  getBasePlatform: (p) => p.split('_')[0],
  peekCorruptWarnings: () => [],
  drainCorruptWarnings: () => [],
  acknowledgeCorruptFile: () => {},
});
stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [], withSharedSession: async (_b, fn) => fn(),
});
stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [], COST_ESTIMATES: {},
});
stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const journal = require('../electron/v2/write-models/journal');
const { loadJournalNotes, loadJournalNote, EMPTY } = require('../electron/v2/read-models/journal-read-model');

const MIGRATION = '056_journal_notes.sql';
const MIGRATION_PATH = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema', MIGRATION);

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter += 1;
  bootstrap(path.join(TEST_BASE, `t-${_counter}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function seedAccount(db, id = uid()) {
  const ts = now();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', ts, ts);
  return id;
}
function seedRelease(db, accountId, title = 'Aurora', id = uid()) {
  const ts = now();
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
              VALUES (?,?,?,?,?,?)`).run(id, accountId, title, `k-${id}`, ts, ts);
  return id;
}
function seedPost(db, accountId, caption = 'A caption') {
  const ext = uid();
  const info = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id,
      canonical_key, caption, indexed_at) VALUES (?,?,?,?,?,?,?)`)
    .run(accountId, 'instagram', 'instagram', ext, `ck-${ext}`, caption, now());
  return Number(info.lastInsertRowid);
}

// ── 1 · migration ──────────────────────────────────────────────────────────

test('056: the migration is additive and leaves transaction control to the runner', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS journal_notes/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_journal_notes_account/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_journal_notes_scope/);
  assert.ok(!/DROP\s+TABLE/i.test(sql));
  const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.ok(!/\bBEGIN\b/i.test(code) && !/\bCOMMIT\b/i.test(code));
});

test('056: bootstrap lands the table once; a re-bootstrap does not re-apply it', () => {
  const file = path.join(TEST_BASE, 'reboot.sqlite');
  closeDatabase();
  bootstrap(file);
  const db = getDb();
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='journal_notes'").get());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
  closeDatabase();
  bootstrap(file);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
});

test('056: NO column holds a figure — a note is words, never data', () => {
  const db = freshDb();
  const cols = db.prepare('PRAGMA table_info(journal_notes)').all().map((c) => c.name);
  // 2026-09-25 optimize-16 w1a: migration 058 adds kind/done_at/due (tasks) —
  // still words and days, never a figure.
  assert.deepEqual(cols.sort(), [
    'account_id', 'body', 'created_at', 'deleted_at', 'done_at', 'due', 'id', 'kind', 'payload_json', 'pinned', 'scope_ref', 'scope_type', 'updated_at',
  ]);
});

test('056: the CHECKs refuse rows the store must never hold', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const ins = (scopeType, scopeRef, body) => db.prepare(`INSERT INTO journal_notes
      (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at) VALUES (?,?,?,?,?,0,?,?)`)
    .run(uid(), a, scopeType, scopeRef, body, now(), now());
  assert.throws(() => ins('persona', null, 'x'), /CHECK/);
  assert.throws(() => ins('artist', 'ref', 'x'), /CHECK/, 'an artist note points at nothing');
  assert.throws(() => ins('release', null, 'x'), /CHECK/, 'a release note must name its release');
  assert.throws(() => ins('artist', null, ''), /CHECK/, 'no empty body');
  assert.throws(() => ins('artist', null, 'x'.repeat(4001)), /CHECK/, 'no body over 4000');
  ins('artist', null, 'x'.repeat(4000));
});

test('056: removing an artist removes their notes (FK CASCADE)', () => {
  const db = freshDb();
  const a = seedAccount(db);
  journal.createNote({ accountId: a, body: 'x' });
  db.prepare('DELETE FROM accounts WHERE id = ?').run(a);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_notes').get().n, 0);
});

// ── 2/3 · models ───────────────────────────────────────────────────────────

test('models: list is one artist\'s live notes, pinned first then newest first', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  journal.createNote({ accountId: a, body: 'old', createdAt: '2026-07-01T00:00:00.000Z' });
  journal.createNote({ accountId: a, body: 'new', createdAt: '2026-07-10T00:00:00.000Z' });
  journal.createNote({ accountId: a, body: 'pinned-old', pinned: true, createdAt: '2026-06-01T00:00:00.000Z' });
  journal.createNote({ accountId: b, body: 'other artist' });
  const res = loadJournalNotes(a);
  assert.ok(res.generatedAt, 'a real read carries generatedAt');
  assert.deepEqual(res.notes.map((n) => n.body), ['pinned-old', 'new', 'old']);
  assert.ok(res.notes.every((n) => n.accountId === a), 'never mixes artists');
  assert.equal(res.notes[0].pinned, true);
});

test('models: an unknown/archived account or no DB reads as the frozen EMPTY (generatedAt null)', () => {
  freshDb();
  const res = loadJournalNotes(uid());
  assert.equal(res.generatedAt, null);
  assert.deepEqual(res.notes, []);
  assert.notEqual(res, EMPTY, 'a fresh spread, never the frozen object');
});

test('models: release/post scopes resolve labels for THIS artist and are refused across artists', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const b = seedAccount(db);
  const relA = seedRelease(db, a, 'Aurora');
  const relB = seedRelease(db, b, 'Not yours');
  const postA = seedPost(db, a, 'Studio day');
  const postB = seedPost(db, b, 'Other');

  const r1 = journal.createNote({ accountId: a, body: 'about the single', scopeType: 'release', scopeRef: relA });
  assert.equal(r1.ok, true);
  const r2 = journal.createNote({ accountId: a, body: 'x', scopeType: 'release', scopeRef: relB });
  assert.match(r2.error, /does not belong to this artist/);
  const p1 = journal.createNote({ accountId: a, body: 'about a post', scopeType: 'post', scopeRef: String(postA) });
  assert.equal(p1.ok, true);
  const p2 = journal.createNote({ accountId: a, body: 'x', scopeType: 'post', scopeRef: String(postB) });
  assert.match(p2.error, /post does not belong/);

  const rel = loadJournalNote(a, r1.id);
  assert.equal(rel.scopeLabel, 'Aurora');
  assert.equal(rel.scopeMissing, false);
  const post = loadJournalNote(a, p1.id);
  // 2026-09-25 optimize-16 w1a: the platform is named as the product writes it.
  assert.equal(post.scopeLabel, 'Instagram post · Studio day');

  // The release is removed later: the note stays, and says what it was about is gone.
  db.prepare('DELETE FROM releases WHERE id = ?').run(relA);
  const after = loadJournalNote(a, r1.id);
  assert.equal(after.scopeMissing, true);
  assert.equal(after.scopeType, 'release', 'never silently re-scoped to the artist');
  assert.equal(after.scopeLabel, 'A removed release');
});

test('models: date scope + range read returns only dated notes inside the inclusive range', () => {
  const db = freshDb();
  const a = seedAccount(db);
  journal.createNote({ accountId: a, body: 'in-1', scopeType: 'date', scopeRef: '2026-07-01' });
  journal.createNote({ accountId: a, body: 'in-2', scopeType: 'date', scopeRef: '2026-07-31' });
  journal.createNote({ accountId: a, body: 'out', scopeType: 'date', scopeRef: '2026-08-01' });
  journal.createNote({ accountId: a, body: 'artist' });
  const res = loadJournalNotes(a, journal.validateJournalListOpts({ from: '2026-07-01', to: '2026-07-31' }));
  assert.deepEqual(res.notes.map((n) => n.body).sort(), ['in-1', 'in-2']);
  const one = loadJournalNotes(a, journal.validateJournalListOpts({ scopeType: 'date', scopeRef: '2026-08-01' }));
  assert.deepEqual(one.notes.map((n) => n.body), ['out']);
});

test('models: update edits a live note only; soft delete hides it from every read and is idempotent', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const { id } = journal.createNote({ accountId: a, body: 'first' });
  assert.equal(journal.updateNote({ accountId: a, id, patch: { body: 'second', pinned: true } }).updated, 1);
  const n = loadJournalNote(a, id);
  assert.equal(n.body, 'second');
  assert.equal(n.pinned, true);
  assert.equal(journal.updateNote({ accountId: seedAccount(db), id, patch: { body: 'hijack' } }).updated, 0,
    'another artist cannot edit this note');
  assert.equal(journal.deleteNote({ accountId: a, id }).removed, 1);
  assert.equal(journal.deleteNote({ accountId: a, id }).removed, 0, 'idempotent');
  assert.equal(loadJournalNote(a, id), null);
  assert.deepEqual(loadJournalNotes(a).notes, []);
  assert.equal(journal.updateNote({ accountId: a, id, patch: { body: 'zombie' } }).updated, 0, 'a deleted note stays deleted');
  const row = db.prepare('SELECT deleted_at, body FROM journal_notes WHERE id = ?').get(id);
  assert.ok(row.deleted_at, 'the row is kept (soft delete)');
  assert.equal(row.body, 'second');
});

// ── validators ─────────────────────────────────────────────────────────────

test('validators: body is trimmed, NFC-normalized, capped at 4000 and free of control characters', () => {
  assert.equal(journal.validateJournalBody('  hi\r\nthere  '), 'hi\nthere');
  assert.equal(journal.validateJournalBody('é'), 'é');
  assert.throws(() => journal.validateJournalBody('   '), /needs some text/);
  assert.throws(() => journal.validateJournalBody(42), /needs some text/);
  assert.throws(() => journal.validateJournalBody('x'.repeat(4001)), /at most 4000/);
  assert.equal(journal.validateJournalBody('😀'.repeat(4000)).length, 8000, 'the cap counts characters, not UTF-16 units');
  assert.throws(() => journal.validateJournalBody('a\u0000b'), /control characters/);
  assert.equal(journal.validateJournalBody('tab\there'), 'tab\there');
});

test('validators: scope enum and per-scope ref shapes', () => {
  assert.deepEqual(journal.validateJournalScope(undefined, undefined), { scopeType: 'artist', scopeRef: null });
  assert.throws(() => journal.validateJournalScope('persona', 'x'), /Unknown note scope/);
  assert.throws(() => journal.validateJournalScope('artist', 'x'), /does not point/);
  assert.throws(() => journal.validateJournalScope('release', '../../etc'), /Invalid release/);
  assert.throws(() => journal.validateJournalScope('release', ''), /missing/);
  assert.deepEqual(journal.validateJournalScope('post', 12), { scopeType: 'post', scopeRef: '12' });
  assert.throws(() => journal.validateJournalScope('post', '0'), /Invalid post/);
  assert.throws(() => journal.validateJournalScope('date', '2026-02-30'), /real calendar date/);
  assert.deepEqual(journal.validateJournalScope('date', '2024-02-29'), { scopeType: 'date', scopeRef: '2024-02-29' });
});

test('validators: create/patch/list refuse unknown fields and malformed shapes', () => {
  assert.throws(() => journal.validateJournalCreate(null), /Invalid note/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', accountId: 'y' }), /Unknown note field/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', pinned: 'yes' }), /true or false/);
  // 2026-09-25 optimize-16 w1a: the create shape gains the 058 task fields.
  assert.deepEqual(journal.validateJournalCreate({ body: 'x' }), {
    body: 'x', scopeType: 'artist', scopeRef: null, pinned: false, kind: 'note', due: null, done: false, origin: null, legacyId: null,
  });
  assert.throws(() => journal.validateJournalPatch({}), /Nothing to change/);
  assert.throws(() => journal.validateJournalPatch({ scopeRef: 'x' }), /scope type too/);
  assert.deepEqual(journal.validateJournalPatch({ pinned: true }), { pinned: true });
  assert.deepEqual(journal.validateJournalListOpts(null), {});
  assert.throws(() => journal.validateJournalListOpts({ from: '2026-02-01', to: '2026-01-01' }), /start before/);
  assert.throws(() => journal.validateJournalListOpts({ scopeType: 'release', from: '2026-01-01', to: '2026-01-02' }), /only applies to dated/);
  assert.throws(() => journal.validateJournalListOpts({ scopeRef: 'x' }), /needs its scope type/);
  assert.throws(() => journal.validateJournalListOpts({ limit: 5 }), /Unknown journal query/);
  assert.throws(() => journal.validateJournalNoteId('../x'), /Invalid note id/);
});

// ── 4 · handlers ───────────────────────────────────────────────────────────

const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();
const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });
const call = (ch, ...args) => registeredHandlers.get(ch)(EVENT, ...args);

test('handlers: the four JOURNAL channels are declared and registered', () => {
  assert.deepEqual(CHANNELS.JOURNAL, {
    LIST: 'journal:list', CREATE: 'journal:create', UPDATE: 'journal:update', DELETE: 'journal:delete',
  });
  for (const ch of Object.values(CHANNELS.JOURNAL)) assert.equal(typeof registeredHandlers.get(ch), 'function', ch);
});

test('handlers: a bad account id or a non-app sender is refused before anything runs', async () => {
  freshDb();
  await assert.rejects(async () => call(CHANNELS.JOURNAL.LIST, '../../etc'), /account/i);
  await assert.rejects(
    async () => registeredHandlers.get(CHANNELS.JOURNAL.LIST)({ senderFrame: { url: 'https://evil.example', isMainFrame: true } }, uid()),
  );
});

test('handlers: create → list → update → delete round trip returns rows re-read from the store', async () => {
  const db = freshDb();
  const a = seedAccount(db);
  const rel = seedRelease(db, a, 'Aurora');

  const bad = await call(CHANNELS.JOURNAL.CREATE, a, { body: '', scopeType: 'artist' });
  assert.match(bad.error, /needs some text/);
  const badScope = await call(CHANNELS.JOURNAL.CREATE, a, { body: 'x', scopeType: 'release', scopeRef: uid() });
  assert.match(badScope.error, /does not belong/);

  const created = await call(CHANNELS.JOURNAL.CREATE, a, { body: '  About the single  ', scopeType: 'release', scopeRef: rel });
  assert.equal(created.ok, true);
  assert.equal(created.note.body, 'About the single');
  assert.equal(created.note.scopeLabel, 'Aurora');

  const listed = await call(CHANNELS.JOURNAL.LIST, a, null);
  assert.equal(listed.notes.length, 1);
  assert.ok(listed.generatedAt);
  const badList = await call(CHANNELS.JOURNAL.LIST, a, { scopeType: 'nope' });
  assert.match(badList.error, /Unknown note scope/);

  const upd = await call(CHANNELS.JOURNAL.UPDATE, a, created.note.id, { pinned: true });
  assert.equal(upd.ok, true);
  assert.equal(upd.note.pinned, true);
  const badPatch = await call(CHANNELS.JOURNAL.UPDATE, a, created.note.id, { body: 'x'.repeat(4001) });
  assert.match(badPatch.error, /at most 4000/);
  const gone = await call(CHANNELS.JOURNAL.UPDATE, a, uid(), { pinned: true });
  assert.equal(gone.error, 'That note no longer exists.');

  const del = await call(CHANNELS.JOURNAL.DELETE, a, created.note.id);
  assert.deepEqual(del, { ok: true, removed: 1 });
  const badDel = await call(CHANNELS.JOURNAL.DELETE, a, 'not-a-uuid');
  assert.match(badDel.error, /Invalid note id/);
  assert.deepEqual((await call(CHANNELS.JOURNAL.LIST, a)).notes, []);
});
