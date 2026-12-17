'use strict';

// optimize-16 w1ai integrator A (2026-09-25) — migration 058 is safe to re-run.
//
// The first 058 draft used bare `ALTER TABLE … ADD COLUMN`, which throws
// "duplicate column name: kind" when its ledger row is forgotten and the file
// runs again (tests/mig-2-ghost-audit.test.js does exactly that to the newest
// file). 058 is now the house rebuild idiom, and its copy reads BOTH shapes of
// the old table through correlated-subquery scoping. Pins:
//   1 · in memory: apply, forget the ledger row, re-run — no throw, and every
//       note AND task keeps kind / due / done_at / payload;
//   2 · a DB that ran the first ADD COLUMN draft upgrades to the same DDL with
//       every task intact;
//   3 · the MIG-2 deep audit finds nothing to report for journal_notes or its
//       three indexes after either path;
//   4 · on a COPY of the real clone (never the original): a fresh apply leaves
//       every row and every other table as it was, a forced re-run keeps the
//       tasks written after it, and an already-migrated DB is a no-op.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1ai-a-058-'));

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

const { DatabaseSync, backup: sqliteBackup } = require('node:sqlite');
const { runMigrations, _auditAppliedMigrationShapes } = require('../electron/v2/db/migrate');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const journal = require('../electron/v2/write-models/journal');
const { loadJournalNotes } = require('../electron/v2/read-models/journal-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const MIGRATION = '058_journal_tasks.sql';
const { CLONE_FIXTURE_PRE_058 } = require('./_clone-fixture.cjs');

// 2026-09-25 optimize-16 w1d: the audit app booted the worktree on the clone
// profile, which applied 058 to the clone itself (its own pre-migration backup
// sits in profile/backups). The upgrade-path test needs a PRE-058 copy.
//
// 2026-09-27 optimize-16 held-writes: the live clone's backup retention has
// since rotated every pre-058 backup out (only post-058 backups remain), so
// this now reads the frozen tests/_clone-fixture.cjs pre-058 fixture — a copy
// taken before migration 058 ever ran, frozen separately from the live clone
// so it can never drift forward again.
// 2026-09-27 optimize-16 post-reboot: the frozen CLONE_FIXTURE_PRE_058 turned
// out to predate 056/057 too (see .sa-work/README.md), so it has no
// journal_notes table — but this test's clone case seeds rows straight into
// journal_notes on a copy (line ~216) before ever calling bootstrap, so the
// table must already exist. Neither the fixture nor (after retention rotated
// pre-058 backups out) the live profile's own backups represent "ran
// 056/057, not yet 058" any more. When no real candidate qualifies, this
// synthesizes that state from the frozen pre-058 fixture: copy it (never
// write the frozen file itself), then apply 056+057's own additive DDL and
// record them in schema_migrations, exactly what migrate.js would have done
// applying those two files.
function _hasTable(p, table) {
  try {
    const d = new (require('node:sqlite').DatabaseSync)(p, { readOnly: true });
    try { return d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name = ?").get(table).n > 0; }
    finally { d.close(); }
  } catch (_) { return false; }
}
function _buildSyntheticPre058(baseFixture) {
  const dest = path.join(TEST_BASE, 'synthetic-pre058-base.sqlite');
  fs.copyFileSync(baseFixture, dest);
  const d = new DatabaseSync(dest);
  try {
    d.exec(fs.readFileSync(path.join(SCHEMA_DIR, '056_journal_notes.sql'), 'utf8'));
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
function _pre058Clone(clonePath) {
  const has058 = (p) => {
    try {
      const d = new (require('node:sqlite').DatabaseSync)(p, { readOnly: true });
      try { return d.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get('058_journal_tasks.sql').n > 0; }
      finally { d.close(); }
    } catch (_) { return true; }
  };
  const qualifies = (p) => require('fs').existsSync(p) && !has058(p) && _hasTable(p, 'journal_notes');
  if (qualifies(clonePath)) return clonePath;
  if (qualifies(CLONE_FIXTURE_PRE_058)) return CLONE_FIXTURE_PRE_058;
  if (require('fs').existsSync(CLONE_FIXTURE_PRE_058)) return _buildSyntheticPre058(CLONE_FIXTURE_PRE_058);
  return clonePath;
}
const CLONE = _pre058Clone(CLONE_FIXTURE_PRE_058);
const schemaFiles = () => fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
const readSchemaFile = (f) => fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8');
const JOURNAL_OBJECTS = new Set(['journal_notes', 'idx_journal_notes_account', 'idx_journal_notes_scope', 'idx_journal_notes_open_tasks']);

const uid = () => crypto.randomUUID();
function seedAccount(db, id = uid()) {
  const ts = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, 'Artist', ts, ts);
  return id;
}
// Rows written straight into the table so the test does not depend on the
// write model's connection (the in-memory DBs are not the app singleton).
function seedEntries(db, a) {
  const ins = db.prepare(`INSERT INTO journal_notes
      (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, deleted_at, payload_json, kind, done_at, due)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  ins.run('n-note', a, 'date', '2026-09-21', 'launch day', 1, '2026-09-21T10:00:00.000Z', '2026-09-21T10:00:00.000Z', null, '{}', 'note', null, null);
  ins.run('n-open', a, 'artist', null, 'call the venue', 0, '2026-09-22T10:00:00.000Z', '2026-09-22T10:00:00.000Z', null, '{}', 'task', null, '2026-10-01');
  ins.run('n-done', a, 'artist', null, 'send stems', 0, '2026-09-20T10:00:00.000Z', '2026-09-23T10:00:00.000Z', null,
    '{"origin":"today-tasks","legacyId":"t1:abc","doneAtBasis":"moved"}', 'task', '2026-09-23T10:00:00.000Z', null);
  ins.run('n-gone', a, 'artist', null, 'deleted task', 0, '2026-09-19T10:00:00.000Z', '2026-09-24T10:00:00.000Z',
    '2026-09-24T10:00:00.000Z', '{}', 'task', null, '2026-09-30');
}
const snapshot = (db) => db.prepare(`SELECT id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at,
    deleted_at, payload_json, kind, done_at, due FROM journal_notes ORDER BY id`).all().map((r) => ({ ...r }));
const journalDdl = (db) => db.prepare(`SELECT type, name, sql FROM sqlite_master
    WHERE tbl_name = 'journal_notes' AND sql IS NOT NULL ORDER BY type, name`).all().map((r) => ({ ...r }));
const journalFindings = (db) => {
  const applied = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name));
  return _auditAppliedMigrationShapes(db, schemaFiles().filter((f) => applied.has(f)), readSchemaFile)
    .filter((f) => JOURNAL_OBJECTS.has(f.object));
};

test('in memory: forget 058\'s ledger row and re-run — no throw, every note and task intact', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  const a = seedAccount(db);
  seedEntries(db, a);
  const before = snapshot(db);
  const ddlBefore = journalDdl(db);

  db.exec(`DELETE FROM schema_migrations WHERE name = '${MIGRATION}'`);
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
  assert.deepEqual(snapshot(db), before, 'kind, due, done_at, payload and soft deletes all survive the re-run');
  assert.deepEqual(journalDdl(db), ddlBefore, 'same table and the same three indexes');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check(journal_notes)').all(), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'journal_notes_pre058'").get().n, 0, 'the aside table is gone');
  assert.deepEqual(journalFindings(db), [], 'the MIG-2 audit has nothing to say about the journal');

  // A third run (forgotten again) is still clean.
  db.exec(`DELETE FROM schema_migrations WHERE name = '${MIGRATION}'`);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  assert.deepEqual(snapshot(db), before);
  db.close();
});

test('first apply turns every 056 row into a plain note, nothing else changed', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  // Rewind to the 056 shape: drop 058's work by rebuilding the 056 table, then forget 058.
  db.exec('DROP TABLE journal_notes');
  db.exec(readSchemaFile('056_journal_notes.sql'));
  db.exec(`DELETE FROM schema_migrations WHERE name = '${MIGRATION}'`);
  const a = seedAccount(db);
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, deleted_at, payload_json)
      VALUES ('old-1', ?, 'date', '2026-08-01', 'kept word for word', 1, 't1', 't2', NULL, '{"x":1}')`).run(a);
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, deleted_at, payload_json)
      VALUES ('old-2', ?, 'artist', NULL, 'soft-deleted', 0, 't3', 't4', 't5', '{}')`).run(a);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  assert.deepEqual(snapshot(db), [
    { id: 'old-1', account_id: a, scope_type: 'date', scope_ref: '2026-08-01', body: 'kept word for word', pinned: 1,
      created_at: 't1', updated_at: 't2', deleted_at: null, payload_json: '{"x":1}', kind: 'note', done_at: null, due: null },
    { id: 'old-2', account_id: a, scope_type: 'artist', scope_ref: null, body: 'soft-deleted', pinned: 0,
      created_at: 't3', updated_at: 't4', deleted_at: 't5', payload_json: '{}', kind: 'note', done_at: null, due: null },
  ]);
  assert.deepEqual(journalFindings(db), []);
  db.close();
});

test('a DB that ran the first ADD COLUMN draft of 058 re-runs to the same DDL with every task intact', () => {
  const fresh = new DatabaseSync(':memory:');
  runMigrations(fresh, { settings: { teamAutoSyncEnabled: false } });
  const freshDdl = journalDdl(fresh);
  fresh.close();

  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  db.exec('DROP TABLE journal_notes');
  db.exec(readSchemaFile('056_journal_notes.sql'));
  // The first draft's statements, verbatim in effect.
  db.exec(`ALTER TABLE journal_notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'task'));
    ALTER TABLE journal_notes ADD COLUMN done_at TEXT CHECK (done_at IS NULL OR kind = 'task');
    ALTER TABLE journal_notes ADD COLUMN due TEXT CHECK (due IS NULL OR (kind = 'task' AND due GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'));
    CREATE INDEX IF NOT EXISTS idx_journal_notes_open_tasks ON journal_notes (account_id, kind, done_at, due);`);
  const a = seedAccount(db);
  seedEntries(db, a);
  const before = snapshot(db);
  db.exec(`DELETE FROM schema_migrations WHERE name = '${MIGRATION}'`);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  assert.deepEqual(snapshot(db), before);
  assert.deepEqual(journalDdl(db), freshDdl, 'converges on the rebuild\'s DDL');
  assert.deepEqual(journalFindings(db), []);
  db.close();
});

test('the whole mig-2 ghost-audit suite passes (it forgets the NEWEST file\'s ledger row and re-runs)', async () => {
  const { spawnSync } = require('child_process');
  // A child `node --test` that inherits NODE_TEST_CONTEXT reports to a parent
  // runner that is not listening and exits 0 having run nothing — drop it.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=spec', path.join(__dirname, 'mig-2-ghost-audit.test.js')], {
    env, encoding: 'utf8',
  });
  assert.equal(res.status, 0, `mig-2-ghost-audit failed:\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /the deep audit never blocks a legitimate pending migration from applying/);
  assert.match(res.stdout, /ℹ fail 0/);
  assert.doesNotMatch(res.stdout, /ℹ pass 0\b/);
});

test('on a COPY of the real clone: fresh apply, forced re-run, already migrated', { skip: !fs.existsSync(CLONE) && 'clone database not present' }, async () => {
  const dest = path.join(TEST_BASE, 'clone-copy.sqlite');
  const src = new DatabaseSync(CLONE, { readOnly: true });
  const count = (d, t) => d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const before = {
    accounts: count(src, 'accounts'), posts: count(src, 'posts'), snapshots: count(src, 'daily_snapshots'),
    had058: src.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n,
  };
  await sqliteBackup(src, dest);
  src.close();
  assert.equal(before.had058, 0, 'the clone predates 058');
  // The real clone's journal is empty; seed two 056-shaped notes into the COPY
  // so "every existing row carried across" proves something.
  {
    const copy = new DatabaseSync(dest);
    const acct = copy.prepare('SELECT id FROM accounts ORDER BY id LIMIT 1').get().id;
    const ins = copy.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, deleted_at, payload_json)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
    ins.run(uid(), acct, 'date', '2026-09-14', 'Voice clip went out', 1, '2026-09-14T15:00:00.000Z', '2026-09-14T15:00:00.000Z', null, '{}');
    ins.run(uid(), acct, 'artist', null, 'an old thought', 0, '2026-08-01T15:00:00.000Z', '2026-08-02T15:00:00.000Z', '2026-08-03T15:00:00.000Z', '{"k":"v"}');
    before.notes = snapshot0(copy);
    copy.close();
  }
  assert.equal(before.notes.length, 2);

  // 1 · fresh apply.
  closeDatabase();
  bootstrap(dest);
  let db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
  assert.deepEqual(snapshot0(db), before.notes, 'every existing row carried across word for word');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_notes WHERE kind <> 'note' OR due IS NOT NULL OR done_at IS NOT NULL").get().n, 0);
  assert.deepEqual([count(db, 'accounts'), count(db, 'posts'), count(db, 'daily_snapshots')],
    [before.accounts, before.posts, before.snapshots], 'no other table touched');
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check(journal_notes)').all(), []);
  assert.deepEqual(journalFindings(db), []);

  // Write through the real models on the real accounts.
  const max = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
  const hasMax = !!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(max);
  let ids = [];
  if (hasMax) {
    const t1 = journal.createNote({ accountId: max, ...journal.validateJournalCreate({ body: 'clone task', kind: 'task', due: '2026-10-01' }) });
    const t2 = journal.createNote({ accountId: max, ...journal.validateJournalCreate({ body: 'moved', kind: 'task', done: true, origin: 'today-tasks', legacyId: 'x:1' }) });
    const n1 = journal.createNote({ accountId: max, ...journal.validateJournalCreate({ body: 'clone note', scopeType: 'date', scopeRef: '2026-09-21' }) });
    ids = [t1.id, t2.id, n1.id];
  }
  const written = snapshot(db);

  // 2 · forced re-run (the ledger row forgotten, as mig-2 does).
  db.exec(`DELETE FROM schema_migrations WHERE name = '${MIGRATION}'`);
  closeDatabase();
  bootstrap(dest);
  db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION).n, 1);
  assert.deepEqual(snapshot(db), written, 'the re-run keeps every task and note written after the first apply');
  if (hasMax) {
    const listed = loadJournalNotes(max).notes;
    assert.deepEqual(ids.map((id) => listed.find((n) => n.id === id)).map((n) => [n.kind, n.due, n.doneAtBasis]),
      [['task', '2026-10-01', null], ['task', null, 'moved'], ['note', null, null]]);
  }
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(journalFindings(db), []);

  // 3 · already migrated: a plain re-bootstrap applies nothing and changes nothing.
  const appliedAt = db.prepare('SELECT applied_at FROM schema_migrations WHERE name = ?').get(MIGRATION).applied_at;
  closeDatabase();
  bootstrap(dest);
  db = getDb();
  assert.equal(db.prepare('SELECT applied_at FROM schema_migrations WHERE name = ?').get(MIGRATION).applied_at, appliedAt, 'not re-applied');
  assert.deepEqual(snapshot(db), written);
  closeDatabase();
});

// The clone predates 058, so its rows have only 056's columns.
function snapshot0(db) {
  return db.prepare(`SELECT id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, deleted_at, payload_json
      FROM journal_notes ORDER BY id`).all().map((r) => ({ ...r }));
}
