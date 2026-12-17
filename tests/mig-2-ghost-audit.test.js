'use strict';

// MIG-2 GHOST AUDIT (deep) — electron/v2/db/migrate.js
//
// The shallow half of MIG-2 warns when schema_migrations names a file that is
// not on disk. This upgrade adds the complementary — and far more dangerous —
// half: a ledger row whose file IS on disk. The runner SKIPS those files, so an
// on-disk file that is NOT the file that actually built the live schema diverges
// silently and never self-heals.
//
// The audit reconstructs the schema the already-applied on-disk files claim to
// produce (by replaying them into a throwaway in-memory database, so SQLite
// itself does the DDL canonicalization) and compares object by object against
// the live sqlite_master.
//
// It stays WARN-ONLY. These tests pin exactly that: a mismatch must produce a
// LOUD, structured warning naming file / object / expected / actual, and
// runMigrations must still return normally.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mig2-ghost-'));

// migrate.js picks its logger at load time: electron-log under Electron, a
// silent stub otherwise. Present as Electron and inject a CAPTURING logger so
// the "loud warning" assertion is about the real production log path.
process.versions.electron = process.versions.electron || '99.0.0-test';

const LOG = { info: [], warn: [], error: [] };
const capturing = {
  info: (...args) => LOG.info.push(args),
  warn: (...args) => LOG.warn.push(args),
  error: (...args) => LOG.error.push(args),
};
require.cache[require.resolve('electron-log')] = {
  id: require.resolve('electron-log'),
  filename: require.resolve('electron-log'),
  loaded: true,
  exports: capturing,
};
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const {
  runMigrations,
  _normalizeDdl,
  _expectedCatalogFromFiles,
  _auditAppliedMigrationShapes,
  _extractDeclaredTables,
} = require('../electron/v2/db/migrate');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const readSchemaFile = (file) => fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
const schemaFiles = () => fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function resetLog() {
  LOG.info.length = 0;
  LOG.warn.length = 0;
  LOG.error.length = 0;
}

function flat(entries) {
  return entries.map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
}

function mismatchWarnings() {
  return flat(LOG.warn).filter((line) => line.includes('MIG-2 GHOST AUDIT'));
}

// A tiny synthetic "schema dir": a name → SQL map with an injected reader, so
// the audit can be exercised without touching the real migration files.
function fakeReader(map) {
  return (file) => {
    if (!Object.prototype.hasOwnProperty.call(map, file)) {
      const err = new Error(`ENOENT: ${file}`);
      err.code = 'ENOENT';
      throw err;
    }
    return map[file];
  };
}

function liveDbFrom(sqlChunks) {
  const db = new DatabaseSync(':memory:');
  for (const sql of sqlChunks) db.exec(sql);
  return db;
}

// ── W2: _extractDeclaredTables / MIG-SAFETY §2 table materialization ───────
// The post-apply assertion "every table this file declares actually exists"
// only runs over the tables _extractDeclaredTables finds. Its statement-boundary
// match — `(?:^|;)\s*CREATE TABLE` — could not see past the SQL comments these
// migrations carry between statements, so it found nothing in almost every
// file. 037/049/050's headers each claim migrate.js verifies their rebuilt
// table materialized; before this fix that claim was false for all three, since
// their CREATE sits behind a `-- n. …` comment after the RENAME's semicolon.
// The fix strips comments first — which must NOT then start matching the prose
// "CREATE TABLE" that 049's and 050's own headers contain.

test('W2: a CREATE TABLE preceded by a comment block IS found (the 037/049/050 rebuild shape)', () => {
  const sql = [
    '-- Migration 0xx: rebuild.',
    'ALTER TABLE comments RENAME TO comments_old;',
    '',
    '-- 2. Create the rebuilt table with the FINAL name.',
    '--    (the only declared CREATE TABLE, so the assertion is satisfied)',
    'CREATE TABLE comments (id INTEGER PRIMARY KEY);',
    'DROP TABLE comments_old;',
  ].join('\n');
  assert.deepEqual(_extractDeclaredTables(sql), ['comments']);
});

test('W2: the FIRST statement in a file with a header comment is found too', () => {
  const sql = '-- header\n-- more header\nCREATE TABLE IF NOT EXISTS obs (id INTEGER);';
  assert.deepEqual(_extractDeclaredTables(sql), ['obs']);
});

test('W2: prose "CREATE TABLE" inside a comment is NOT mistaken for a declaration', () => {
  const sql = [
    '-- Recreate with the FINAL name (the only declared CREATE TABLE goals_ghost,',
    '-- so migrate.js\'s post-apply table-materialization assertion is satisfied).',
    '/* CREATE TABLE block_comment_ghost (x INTEGER); */',
    'CREATE TABLE goals (id INTEGER PRIMARY KEY);',
  ].join('\n');
  assert.deepEqual(_extractDeclaredTables(sql), ['goals']);
});

test('W2: a `--` inside a string literal does not truncate the statement after it', () => {
  const sql = "INSERT INTO t (note) VALUES ('a -- not a comment');\nCREATE TABLE later (id INTEGER);";
  assert.deepEqual(_extractDeclaredTables(sql), ['later']);
});

test('W2: CREATE VIRTUAL / TEMP TABLE are still never matched (conservative by design)', () => {
  assert.deepEqual(_extractDeclaredTables('-- x\nCREATE VIRTUAL TABLE v USING fts5(a);'), []);
  assert.deepEqual(_extractDeclaredTables('-- x\nCREATE TEMP TABLE t (id INTEGER);'), []);
});

test('W2: every table the SHIPPED migration files declare really does materialize (no false positives)', () => {
  // The strongest form of the no-false-positive check: replay the real tree
  // through the real runner, which calls _validateMigrationTables after each
  // file and throws if a declared table is missing.
  const db = new DatabaseSync(':memory:');
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));

  const declared = new Set();
  for (const f of schemaFiles()) for (const t of _extractDeclaredTables(readSchemaFile(f))) declared.add(t);
  assert.ok(declared.size >= 55, `the guard must actually see the tree's tables (saw ${declared.size})`);

  const live = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  const missing = [...declared].filter((t) => !live.has(t));
  assert.deepEqual(missing, [], 'every declared table must exist after a full replay');

  // The three rebuild files specifically — the ones whose headers claim this
  // coverage — must each declare their rebuilt table.
  assert.deepEqual(_extractDeclaredTables(readSchemaFile('037_comments_dedup_post_scoped.sql')), ['comments']);
  assert.deepEqual(_extractDeclaredTables(readSchemaFile('049_comments_dedup_account_scoped.sql')), ['comments']);
  assert.deepEqual(_extractDeclaredTables(readSchemaFile('050_goals_unique_live_only.sql')), ['goals']);
  db.close();
});

// ── _normalizeDdl ──────────────────────────────────────────────────────────

test('_normalizeDdl: forgives comments, whitespace, case, IF NOT EXISTS, trailing ;', () => {
  const fromFile = `CREATE TABLE IF NOT EXISTS obs (
      id   INTEGER PRIMARY KEY,   -- the surrogate key
      body TEXT    NOT NULL
    );`;
  const fromSqliteMaster = 'CREATE table obs (id integer primary key, body text not null)';
  assert.equal(_normalizeDdl(fromFile), _normalizeDdl(fromSqliteMaster));
});

test('_normalizeDdl: a genuinely different shape stays different', () => {
  const a = 'CREATE TABLE obs (id INTEGER PRIMARY KEY, body TEXT NOT NULL)';
  const b = 'CREATE TABLE obs (id INTEGER PRIMARY KEY, body TEXT NOT NULL, extra TEXT)';
  const c = 'CREATE TABLE obs (id INTEGER PRIMARY KEY, body TEXT)';
  assert.notEqual(_normalizeDdl(a), _normalizeDdl(b));
  assert.notEqual(_normalizeDdl(a), _normalizeDdl(c));
});

test('_normalizeDdl: non-strings normalize to empty rather than throwing', () => {
  assert.equal(_normalizeDdl(null), '');
  assert.equal(_normalizeDdl(undefined), '');
  assert.equal(_normalizeDdl(42), '');
});

// ── _expectedCatalogFromFiles ──────────────────────────────────────────────

test('_expectedCatalogFromFiles: replays the SET, attributing each object to the file that last shaped it', () => {
  const files = ['001_a.sql', '002_b.sql', '003_alter.sql'];
  const catalog = _expectedCatalogFromFiles(files, fakeReader({
    '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);',
    '002_b.sql': 'CREATE TABLE b (id INTEGER PRIMARY KEY);\nCREATE INDEX idx_b ON b (id);',
    '003_alter.sql': 'ALTER TABLE a ADD COLUMN note TEXT;',
  }));
  const byName = new Map(catalog.objects.map((o) => [o.name, o]));
  assert.deepEqual(catalog.replayed, files);
  // `a` was CREATEd by 001 but RESHAPED by 003 — the later file owns the shape.
  assert.equal(byName.get('a').file, '003_alter.sql');
  assert.equal(byName.get('b').file, '002_b.sql');
  assert.equal(byName.get('idx_b').file, '002_b.sql');
  assert.match(byName.get('a').sql, /note TEXT/);
});

test('_expectedCatalogFromFiles: a statement that cannot replay does not abort the audit', () => {
  // A data-fix statement against a table that only exists on real installs.
  const catalog = _expectedCatalogFromFiles(['001_a.sql', '002_datafix.sql', '003_c.sql'], fakeReader({
    '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);',
    '002_datafix.sql': "UPDATE table_that_does_not_exist SET x = 1;",
    '003_c.sql': 'CREATE TABLE c (id INTEGER PRIMARY KEY);',
  }));
  const names = catalog.objects.map((o) => o.name).sort();
  assert.deepEqual(names, ['a', 'c']);
});

test('_expectedCatalogFromFiles: schema_migrations is excluded from the compared catalog', () => {
  const catalog = _expectedCatalogFromFiles(['001_a.sql'], fakeReader({
    '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);',
  }));
  assert.ok(!catalog.objects.some((o) => o.name === 'schema_migrations'));
});

// ── _auditAppliedMigrationShapes: matched / mismatched / missing ───────────

test('matched shapes produce NO findings (cosmetic differences are forgiven)', () => {
  const files = ['001_a.sql', '002_b.sql'];
  const map = {
    '001_a.sql': `CREATE TABLE IF NOT EXISTS a (
        id   INTEGER PRIMARY KEY,  -- comment the live DB also carries
        name TEXT NOT NULL
      );`,
    // Live DB will be built from a case/whitespace-different but IDENTICAL shape.
    '002_b.sql': 'CREATE TABLE IF NOT EXISTS b (id INTEGER PRIMARY KEY);\nCREATE INDEX IF NOT EXISTS idx_b ON b (id);',
  };
  const db = liveDbFrom([
    map['001_a.sql'],
    'CREATE TABLE b(id integer primary key);',
    'CREATE   INDEX   idx_b   ON   b(id);',
  ]);
  const findings = _auditAppliedMigrationShapes(db, files, fakeReader(map));
  assert.deepEqual(findings, []);
  db.close();
});

test('a MISMATCHED shape produces a structured finding naming file, object, expected and actual', () => {
  const files = ['001_a.sql'];
  const map = { '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT NOT NULL);' };
  // The live database carries an EXTRA column the on-disk file never declares —
  // exactly the identical-name / divergent-shape ghost this audit exists for.
  const db = liveDbFrom(['CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT NOT NULL, secret TEXT);']);
  const findings = _auditAppliedMigrationShapes(db, files, fakeReader(map));
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, '001_a.sql');
  assert.equal(findings[0].object, 'a');
  assert.equal(findings[0].objectType, 'table');
  assert.equal(findings[0].reason, 'ddl-mismatch');
  assert.ok(!findings[0].expected.includes('secret'));
  assert.ok(findings[0].actual.includes('secret'));
  db.close();
});

test('an object the applied file declares but the live schema lacks is reported as missing', () => {
  const files = ['001_a.sql'];
  const map = { '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);\nCREATE INDEX idx_a ON a (id);' };
  const db = liveDbFrom(['CREATE TABLE a (id INTEGER PRIMARY KEY);']);
  const findings = _auditAppliedMigrationShapes(db, files, fakeReader(map));
  assert.equal(findings.length, 1);
  assert.equal(findings[0].object, 'idx_a');
  assert.equal(findings[0].objectType, 'index');
  assert.equal(findings[0].reason, 'missing-in-live-schema');
  assert.equal(findings[0].actual, null);
  db.close();
});

test('EXTRA live objects the applied files never declare are NOT reported (pending migrations are not divergence)', () => {
  const files = ['001_a.sql'];
  const map = { '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);' };
  const db = liveDbFrom([
    'CREATE TABLE a (id INTEGER PRIMARY KEY);',
    'CREATE TABLE not_yet_recorded (id INTEGER PRIMARY KEY);',
  ]);
  assert.deepEqual(_auditAppliedMigrationShapes(db, files, fakeReader(map)), []);
  db.close();
});

test('a ledger row with NO file on disk is unchanged behaviour: the deep audit skips it', () => {
  // The caller only ever hands the audit files that exist; a missing file must
  // still be survivable if it slips through, and must not fabricate a finding.
  const db = liveDbFrom(['CREATE TABLE a (id INTEGER PRIMARY KEY);']);
  const findings = _auditAppliedMigrationShapes(db, ['999_vanished.sql'], fakeReader({}));
  assert.deepEqual(findings, []);
  db.close();
});

// ── The real schema dir, through the real runMigrations ────────────────────

test('the shipped migration files agree with the schema they produce (zero findings)', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  const files = schemaFiles();
  assert.ok(files.length > 0);
  const findings = _auditAppliedMigrationShapes(db, files, readSchemaFile);
  assert.deepEqual(
    findings.map((f) => `${f.file}:${f.objectType}:${f.object}:${f.reason}`),
    []
  );
  db.close();
});

test('a clean re-run logs the silent/info audit line and NO mismatch warning', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  resetLog();
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  assert.deepEqual(mismatchWarnings(), []);
  assert.ok(
    flat(LOG.info).some((line) => line.includes('MIG-2 ghost audit') && line.includes('match the live schema')),
    'expected an info-level "matches the live schema" audit line'
  );
  db.close();
});

test('a divergent already-applied migration warns LOUDLY through runMigrations — and does NOT throw', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  // Simulate the ghost: the live database carries a shape the on-disk file that
  // is recorded as applied does not declare. The runner will SKIP that file
  // forever, so nothing but this audit can surface the divergence.
  db.exec('ALTER TABLE goals ADD COLUMN mig2_ghost_probe TEXT');
  db.exec('DROP INDEX idx_goals_account_status');

  resetLog();
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));

  const warnings = mismatchWarnings();
  const headline = warnings.find((line) => line.includes('already-applied migration object(s) do not match'));
  assert.ok(headline, 'expected a headline MIG-2 GHOST AUDIT warning');

  // The warning must name the file that LAST shaped the object — that is the
  // file an owner has to open, and it is not necessarily the CREATE TABLE file.
  const goalsOwner = _expectedCatalogFromFiles(schemaFiles(), readSchemaFile)
    .objects.find((o) => o.type === 'table' && o.name === 'goals').file;
  assert.match(goalsOwner, /\.sql$/);

  const tableWarning = warnings.find((line) => line.includes('object=table "goals"'));
  assert.ok(tableWarning, 'expected a mismatch warning naming the goals table');
  assert.ok(tableWarning.includes(goalsOwner), 'the warning must name the on-disk file');
  assert.ok(tableWarning.includes('reason=ddl-mismatch'));
  assert.ok(tableWarning.includes('expected (on-disk migration):'));
  assert.ok(tableWarning.includes('actual   (live sqlite_master):'));
  assert.ok(tableWarning.includes('mig2_ghost_probe'), 'the ACTUAL live shape must be spelled out');

  const indexWarning = warnings.find((line) => line.includes('object=index "idx_goals_account_status"'));
  assert.ok(indexWarning, 'expected a mismatch warning for the dropped index');
  assert.ok(indexWarning.includes('reason=missing-in-live-schema'));

  // The structured payload rides alongside the human-readable line.
  const structured = LOG.warn
    .map((args) => args[1])
    .filter((payload) => payload && payload.audit === 'MIG-2');
  assert.ok(structured.some((p) => p.object === 'goals' && p.file === goalsOwner && p.reason === 'ddl-mismatch'));
  assert.ok(structured.some((p) => p.object === 'idx_goals_account_status' && p.actual === null));

  db.close();
});

test('the deep audit never blocks a legitimate pending migration from applying', () => {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  // Forget the last file, corrupt an unrelated applied object, and re-run: the
  // forgotten file must still apply cleanly despite the audit finding noise.
  const files = schemaFiles();
  const last = files[files.length - 1];
  db.exec(`DELETE FROM schema_migrations WHERE name = '${last}'`);
  db.exec('ALTER TABLE goals ADD COLUMN mig2_ghost_probe2 TEXT');
  resetLog();
  assert.doesNotThrow(() => runMigrations(db, { settings: { teamAutoSyncEnabled: false } }));
  const applied = db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE name = ?').get(last);
  assert.ok(applied && applied.ok === 1, `${last} must re-apply cleanly`);
  assert.ok(mismatchWarnings().length > 0, 'the audit still reported the injected divergence');
  db.close();
});
