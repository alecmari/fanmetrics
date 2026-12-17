'use strict';

// optimize-16 w1a (2026-09-25) · unit 1.4 — migration 058 (journal tasks) and
// the task half of the Journal's write/read models and IPC round trip.
//
// Pins:
//  1 · 058 is a re-runnable rebuild (every row copied, no transaction
//      control; 2026-09-25 w1ai-a, was bare ADD COLUMN), runs once, and a
//      failed apply rolls back whole so a re-run starts clean;
//  2 · its CHECKs: kind is note|task; only a task has a due day or a done
//      moment; a due day has the YYYY-MM-DD shape; existing notes read back as
//      notes;
//  3 · on a COPY of the real clone database: applied once, every existing row
//      untouched, re-bootstrap a no-op;
//  4 · task semantics in the write model (done stamps once, reopen, task →
//      note drops due/done, the one-time move is idempotent by origin +
//      legacyId even after a delete) and the read model's order (open tasks
//      first, due day ascending);
//  5 · the existing journal:* channels carry kind/due/done — no new channel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1a-u14-journal-'));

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
const { loadJournalNotes, loadJournalNote } = require('../electron/v2/read-models/journal-read-model');
const { DatabaseSync, backup: sqliteBackup } = require('node:sqlite');

const MIGRATION = '058_journal_tasks.sql';
const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const SQL_058 = fs.readFileSync(path.join(SCHEMA_DIR, MIGRATION), 'utf8');
const SQL_056 = fs.readFileSync(path.join(SCHEMA_DIR, '056_journal_notes.sql'), 'utf8');
const { CLONE_DB, CLONE_FIXTURE_PRE_058 } = require('./_clone-fixture.cjs');
const CLONE_PATH = CLONE_DB;

// 2026-09-25 optimize-16 w1d: the audit app booted the worktree on the clone
// profile, which applied 058 to the clone itself (its own pre-migration backup
// sits in profile/backups). The upgrade-path test needs a PRE-058 copy that
// still HAS journal_notes (i.e. ran 056/057), so it uses the clone when it
// still predates 058, otherwise the newest pre-migration backup that both
// predates 058 AND already carries journal_notes.
//
// 2026-09-27 optimize-16 post-reboot: the only backup left without 058
// (profile/backups/*-pre-migration.sqlite) turned out to predate 056 too —
// it has no journal_notes table at all, which this test needs regardless of
// branch (`before.notes` reads it unconditionally). Same for the frozen
// CLONE_FIXTURE_PRE_058 (see .sa-work/README.md: it predates 056/057/058/059).
// Neither fixture alone represents "ran 056/057, not yet 058" any more, so
// when no real candidate qualifies this synthesizes that state from the
// frozen pre-058 fixture: copy it (never write the frozen file itself), then
// apply 056+057's own additive DDL and record them in schema_migrations,
// exactly what migrate.js would have done applying those two files.
function _hasTable(p, table) {
  try {
    const d = new (require('node:sqlite').DatabaseSync)(p, { readOnly: true });
    try { return d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name = ?").get(table).n > 0; }
    finally { d.close(); }
  } catch (_) { return false; }
}
function _pre058Clone(clonePath) {
  const has058 = (p) => {
    try {
      const d = new (require('node:sqlite').DatabaseSync)(p, { readOnly: true });
      try { return d.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get('058_journal_tasks.sql').n > 0; }
      finally { d.close(); }
    } catch (_) { return true; }
  };
  // A qualifying candidate must predate 058 but already have journal_notes
  // (i.e. ran 056), or the test's unconditional `before.notes` read fails.
  const qualifies = (p) => require('fs').existsSync(p) && !has058(p) && _hasTable(p, 'journal_notes');
  if (qualifies(clonePath)) return clonePath;
  const dir = require('path').join(require('path').dirname(clonePath), 'backups');
  let list = [];
  try { list = require('fs').readdirSync(dir).filter((f) => /pre-migration\.sqlite$/.test(f)).sort().reverse(); } catch (_) { /* none */ }
  for (const f of list) { const p = require('path').join(dir, f); if (qualifies(p)) return p; }
  if (require('fs').existsSync(CLONE_FIXTURE_PRE_058)) {
    return _buildSyntheticPre058(CLONE_FIXTURE_PRE_058);
  }
  return clonePath;
}
function _buildSyntheticPre058(baseFixture) {
  const dest = path.join(TEST_BASE, 'synthetic-pre058-base.sqlite');
  fs.copyFileSync(baseFixture, dest);
  const d = new DatabaseSync(dest);
  try {
    d.exec(SQL_056);
    d.exec(fs.readFileSync(path.join(SCHEMA_DIR, '057_capture_extras.sql'), 'utf8'));
    const stampedAt = new Date().toISOString();
    const ins = d.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
    ins.run('056_journal_notes.sql', stampedAt);
    ins.run('057_capture_extras.sql', stampedAt);
  } finally {
    d.close();
  }
  return dest;
}
const CLONE = _pre058Clone(CLONE_PATH);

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
const code = (sql) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

// ── 1 · shape ───────────────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w1ai-a: 058 is now the house REBUILD idiom (rename
// aside, CREATE, copy every row, drop, recreate indexes) so a re-run is safe —
// bare ADD COLUMN threw "duplicate column name" in mig-2-ghost-audit. The
// re-run itself is pinned in tests/opt-w1ai-a-journal-058-rerun.test.js.
test('058: a re-runnable rebuild — every 056 column carried, three new ones, three indexes, no txn control', () => {
  const c = code(SQL_058);
  assert.ok(!/ADD COLUMN/i.test(c), 'no bare ADD COLUMN (it cannot be re-run)');
  assert.match(c, /ALTER TABLE journal_notes RENAME TO journal_notes_pre058;/);
  assert.match(c, /CREATE TABLE journal_notes \(/);
  assert.match(c, /kind\s+TEXT NOT NULL DEFAULT 'note'/);
  assert.match(c, /done_at\s+TEXT/);
  assert.match(c, /due\s+TEXT/);
  assert.match(c, /DROP TABLE journal_notes_pre058;/);
  for (const idx of ['idx_journal_notes_account', 'idx_journal_notes_scope', 'idx_journal_notes_open_tasks']) {
    assert.match(c, new RegExp(`CREATE INDEX IF NOT EXISTS ${idx}`));
  }
  assert.ok(!/(^|;)\s*UPDATE\b|\bDELETE\s+FROM\b/im.test(c), 'no row is rewritten or removed — every row is copied across');
  assert.ok(!/\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b/i.test(c), 'the runner owns the transaction');
});

test('058: a failed apply rolls back whole, and the clean re-run then succeeds', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE accounts (id TEXT PRIMARY KEY)');
  db.exec(SQL_056);
  db.exec("INSERT INTO accounts VALUES ('a')");
  db.exec("INSERT INTO journal_notes (id, account_id, body, created_at, updated_at) VALUES ('n1','a','kept','t','t')");
  db.exec('BEGIN');
  assert.throws(() => db.exec(`${SQL_058}\nSELECT * FROM a_table_that_does_not_exist;`));
  db.exec('ROLLBACK');
  const cols = () => db.prepare('PRAGMA table_info(journal_notes)').all().map((c) => c.name);
  assert.ok(!cols().includes('kind') && !cols().includes('done_at') && !cols().includes('due'), 'no half-added column survives');
  db.exec('BEGIN');
  db.exec(SQL_058);
  db.exec('COMMIT');
  assert.ok(cols().includes('kind') && cols().includes('done_at') && cols().includes('due'));
  const row = db.prepare("SELECT kind, done_at, due, body FROM journal_notes WHERE id = 'n1'").get();
  assert.deepEqual({ ...row }, { kind: 'note', done_at: null, due: null, body: 'kept' }, 'an existing note reads back as a note');
  db.close();
});

test('058: bootstrap applies it once; a re-bootstrap does not re-apply it', () => {
  const file = path.join(TEST_BASE, 'reboot-058.sqlite');
  closeDatabase();
  bootstrap(file);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
  closeDatabase();
  bootstrap(file);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
});

// ── 2 · CHECKs ─────────────────────────────────────────────────────────────

test('058: the CHECKs refuse what only a task may hold, and malformed days', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const ins = (kind, due, doneAt) => db.prepare(`INSERT INTO journal_notes
      (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, kind, due, done_at)
      VALUES (?,?, 'artist', NULL, 'x', 0, ?, ?, ?, ?, ?)`).run(uid(), a, now(), now(), kind, due, doneAt);
  assert.throws(() => ins('reminder', null, null), /CHECK/, 'kind is note|task');
  assert.throws(() => ins('note', '2026-09-30', null), /CHECK/, 'a note has no due day');
  assert.throws(() => ins('note', null, now()), /CHECK/, 'a note is never done');
  assert.throws(() => ins('task', '2026-9-30', null), /CHECK/, 'a due day is YYYY-MM-DD');
  assert.throws(() => ins('task', 'soon', null), /CHECK/);
  ins('task', '2026-09-30', null);
  ins('task', null, now());
  ins('note', null, null);
});

// ── 3 · the real clone, on a copy ──────────────────────────────────────────

test('058 on a COPY of the real clone database: applied once, existing rows untouched', { skip: !fs.existsSync(CLONE) && 'clone database not present' }, async (t) => {
  const dest = path.join(TEST_BASE, 'clone-copy.sqlite');
  const src = new DatabaseSync(CLONE, { readOnly: true });
  const before = {
    notes: src.prepare('SELECT COUNT(*) AS n FROM journal_notes').get().n,
    accounts: src.prepare('SELECT COUNT(*) AS n FROM accounts').get().n,
    snapshots: src.prepare('SELECT COUNT(*) AS n FROM daily_snapshots').get().n,
    had058: src.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?").get(MIGRATION).n,
  };
  await sqliteBackup(src, dest);
  src.close();
  // 2026-09-25 optimize-16 w1c: the audit app booted the worktree on the clone
  // profile (the glass perf gate), which applied 058 to the clone itself. The
  // upgrade path is then already taken; the hermetic upgrade tests above still
  // cover it. What must still hold on an already-migrated clone: recorded once,
  // columns present, and a re-bootstrap is a no-op.
  if (before.had058) {
    closeDatabase();
    bootstrap(dest);
    const db0 = getDb();
    assert.equal(db0.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1, 're-bootstrap is a no-op');
    const cols0 = db0.prepare('PRAGMA table_info(journal_notes)').all().map((c) => c.name);
    for (const c of ['kind', 'done_at', 'due']) assert.ok(cols0.includes(c), c);
    assert.equal(db0.prepare('SELECT COUNT(*) AS n FROM daily_snapshots').get().n, before.snapshots, 'no other table touched');
    closeDatabase();
    t.diagnostic('clone already carries 058; upgrade-path assertions covered by the hermetic tests');
    return;
  }
  closeDatabase();
  bootstrap(dest);
  let db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
  const cols = db.prepare('PRAGMA table_info(journal_notes)').all().map((c) => c.name);
  for (const c of ['kind', 'done_at', 'due']) assert.ok(cols.includes(c), c);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_notes').get().n, before.notes);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_notes WHERE kind <> 'note' OR due IS NOT NULL OR done_at IS NOT NULL").get().n, 0,
    'every row that existed is still a plain note');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, before.accounts);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots').get().n, before.snapshots, 'no other table touched');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check(journal_notes)').all(), []);
  // Real accounts accept tasks.
  const max = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
  if (db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(max)) {
    const r = journal.createNote({ accountId: max, ...journal.validateJournalCreate({ body: 'clone task', kind: 'task', due: '2026-10-01' }) });
    assert.equal(r.ok, true);
    assert.equal(loadJournalNote(max, r.id).due, '2026-10-01');
  }
  closeDatabase();
  bootstrap(dest);
  db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1, 're-bootstrap is a no-op');
  closeDatabase();
});

// ── 4 · models ─────────────────────────────────────────────────────────────

test('validators: kind, due and done belong to tasks; origin/legacyId are the move\'s provenance', () => {
  assert.equal(journal.validateJournalCreate({ body: 'x' }).kind, 'note');
  assert.throws(() => journal.validateJournalCreate({ body: 'x', kind: 'goal' }), /note or a task/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', due: '2026-09-30' }), /Only a task/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', done: true }), /Only a task/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', kind: 'task', due: '2026-02-30' }), /real calendar date/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', kind: 'task', done: 'yes' }), /true or false/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', kind: 'task', origin: 'elsewhere' }), /Unknown entry origin/);
  assert.throws(() => journal.validateJournalCreate({ body: 'x', kind: 'task', legacyId: 't1' }), /needs its origin/);
  assert.deepEqual(journal.validateJournalPatch({ done: true }), { done: true });
  assert.deepEqual(journal.validateJournalPatch({ due: '' }), { due: null });
  assert.throws(() => journal.validateJournalPatch({ kind: 'note', due: '2026-09-30' }), /Only a task/);
  assert.deepEqual(journal.validateJournalListOpts({ kind: 'task' }), { kind: 'task' });
});

test('models: done stamps once and keeps its first moment; reopen clears it; task → note drops due/done', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const { id } = journal.createNote({ accountId: a, ...journal.validateJournalCreate({ body: 'call the venue', kind: 'task', due: '2026-09-30' }) });
  let n = loadJournalNote(a, id);
  assert.deepEqual([n.kind, n.due, n.doneAt, n.doneAtBasis], ['task', '2026-09-30', null, null]);
  journal.updateNote({ accountId: a, id, patch: { done: true }, updatedAt: '2026-09-25T10:00:00.000Z' });
  journal.updateNote({ accountId: a, id, patch: { done: true }, updatedAt: '2026-09-26T10:00:00.000Z' });
  n = loadJournalNote(a, id);
  assert.equal(n.doneAt, '2026-09-25T10:00:00.000Z', 'a second "done" keeps the first moment');
  assert.equal(n.doneAtBasis, 'marked');
  journal.updateNote({ accountId: a, id, patch: { done: false } });
  assert.equal(loadJournalNote(a, id).doneAt, null);
  journal.updateNote({ accountId: a, id, patch: { done: true } });
  journal.updateNote({ accountId: a, id, patch: { kind: 'note' } });
  n = loadJournalNote(a, id);
  assert.deepEqual([n.kind, n.due, n.doneAt], ['note', null, null]);
  const note = journal.createNote({ accountId: a, body: 'just words' });
  assert.match(journal.updateNote({ accountId: a, id: note.id, patch: { done: true } }).error, /Only a task/);
  assert.equal(journal.updateNote({ accountId: a, id: uid(), patch: { done: true } }).updated, 0, 'a missing entry is reported, not invented');
});

test('models: the move is idempotent by origin + legacyId, even after the owner deletes the moved task', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const payload = journal.validateJournalCreate({ body: 'old task', kind: 'task', done: true, origin: 'today-tasks', legacyId: 't1:0badf00d' });
  const first = journal.createNote({ accountId: a, ...payload });
  const again = journal.createNote({ accountId: a, ...payload });
  assert.equal(again.id, first.id);
  assert.equal(again.existed, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_notes WHERE account_id = ?').get(a).n, 1);
  const n = loadJournalNote(a, first.id);
  assert.equal(n.doneAtBasis, 'moved', 'a moved done task says its done date is the move');
  assert.equal(n.origin, 'today-tasks');
  journal.deleteNote({ accountId: a, id: first.id });
  const third = journal.createNote({ accountId: a, ...payload });
  assert.equal(third.id, first.id, 'a deleted moved task is never resurrected');
  assert.equal(loadJournalNote(a, first.id), null);
  const b = seedAccount(db);
  assert.notEqual(journal.createNote({ accountId: b, ...payload }).id, first.id, 'the key is per artist');
});

test('models: open tasks list first by due day (undated last), then notes pinned-first newest-first, then done', () => {
  const db = freshDb();
  const a = seedAccount(db);
  const mk = (o, at) => journal.createNote({ accountId: a, ...journal.validateJournalCreate(o), createdAt: at }).id;
  mk({ body: 'note old' }, '2026-09-01T00:00:00.000Z');
  mk({ body: 'note new' }, '2026-09-20T00:00:00.000Z');
  mk({ body: 'task undated', kind: 'task' }, '2026-09-21T00:00:00.000Z');
  mk({ body: 'task late', kind: 'task', due: '2026-10-09' }, '2026-09-02T00:00:00.000Z');
  mk({ body: 'task soon', kind: 'task', due: '2026-09-26' }, '2026-09-03T00:00:00.000Z');
  const doneId = mk({ body: 'task done', kind: 'task', due: '2026-09-01' }, '2026-09-04T00:00:00.000Z');
  journal.updateNote({ accountId: a, id: doneId, patch: { done: true } });
  assert.deepEqual(loadJournalNotes(a).notes.map((n) => n.body),
    ['task soon', 'task late', 'task undated', 'note new', 'task done', 'note old']);
  assert.deepEqual(loadJournalNotes(a, { kind: 'task' }).notes.map((n) => n.body),
    ['task soon', 'task late', 'task undated', 'task done']);
});

// ── 5 · the existing channels carry tasks ──────────────────────────────────

const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();
const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });
const call = (ch, ...args) => registeredHandlers.get(ch)(EVENT, ...args);

test('IPC: journal:create/update/list carry kind, due and done — no new channel', async () => {
  assert.deepEqual(Object.keys(CHANNELS.JOURNAL).sort(), ['CREATE', 'DELETE', 'LIST', 'UPDATE']);
  const db = freshDb();
  const a = seedAccount(db);
  const rel = seedRelease(db, a, 'September');
  const created = await call(CHANNELS.JOURNAL.CREATE, a, { body: 'Ask for the export', kind: 'task', due: '2026-09-26', scopeType: 'release', scopeRef: rel });
  assert.equal(created.ok, true);
  assert.deepEqual([created.note.kind, created.note.due, created.note.scopeLabel], ['task', '2026-09-26', 'September']);
  const bad = await call(CHANNELS.JOURNAL.CREATE, a, { body: 'x', due: '2026-09-26' });
  assert.match(bad.error, /Only a task/);
  const done = await call(CHANNELS.JOURNAL.UPDATE, a, created.note.id, { done: true });
  assert.equal(done.ok, true);
  assert.ok(done.note.doneAt);
  const listed = await call(CHANNELS.JOURNAL.LIST, a, { kind: 'task' });
  assert.equal(listed.notes.length, 1);
  const cleared = await call(CHANNELS.JOURNAL.UPDATE, a, created.note.id, { done: false, due: null });
  assert.deepEqual([cleared.note.doneAt, cleared.note.due], [null, null]);
});
