'use strict';

// ---------------------------------------------------------------------------
// Migration 042 (observations + import_runs + subject_tombstones) and its write
// model, as a CANDIDATE. ALIGN-1 is unsettled and is the Stage D entry blocker;
// nothing asserted here is an owner-ratified schema.
//
// Coverage map — breakdown v1.3 §2.6 step 11's named cases:
//   duplicate replay ................ §3 "duplicate replay"
//   distinct captures ............... §3 "distinct captures"
//   corrected rows .................. §3 "corrected rows"
//   deleted rows .................... §4 "deleted rows"
//   repeated import tuples .......... §3 "repeated import tuples"
//   immutability violations ......... §5
//   two-device skewed clock (D4) .... §6
//   tombstone-then-newer (D10) ...... §4
// plus §1 migration mechanics through the real migrate.js path and §2 the
// MAY-NOT conformance assertions this unit is bound by.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations, _extractDeclaredTables } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const {
  acceptObservation,
  recordSubjectTombstone,
  startImportRun,
  finishImportRun,
} = require('../electron/v2/write-models/observations');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const MIGRATION_042 = '042_observations_import_runs.sql';
const MIGRATION_042_PATH = path.join(SCHEMA_DIR, MIGRATION_042);
const WRITE_MODEL_PATH = path.join(__dirname, '..', 'electron', 'v2', 'write-models', 'observations.js');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'observations-042-'));
let dbCounter = 0;

function newDbPath() {
  dbCounter += 1;
  return path.join(TEST_BASE, `obs-${dbCounter}.sqlite`);
}

/** A fresh DB migrated through the REAL migrate.js path. */
function freshDb() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  runMigrations(db);
  return db;
}

/** A DB with 001..041 applied and 042 still pending. */
function dbAt041() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    )
  `);
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  const files = fs.readdirSync(SCHEMA_DIR)
    .filter((file) => file.endsWith('.sql') && Number(file.slice(0, 3)) <= 41)
    .sort();
  for (const file of files) {
    db.exec('BEGIN');
    db.exec(fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8'));
    record.run(file, '2026-08-02T00:00:00.000Z');
    db.exec('COMMIT');
  }
  return db;
}

const RECV = '2026-07-30T12:00:05Z';

function draft(over = {}) {
  return {
    dedup_key: 'obs1:CELL-A',
    subject_type: 'platform_account',
    subject_id: 'acct-local-1',
    subject_ref: 'acct:instagram:12345',
    platform_key: 'instagram_2',
    metric_key: 'followers',
    period_kind: 'day',
    period_bucket: '2026-07-30',
    value: 100,
    captured_at: '2026-07-30T12:00:00Z',
    collector_kind: 'dom_scrape',
    collector_id: 'ig-dom',
    quality_kind: 'exact',
    quality_detail: null,
    source_row_ref: 'scrape:profile',
    ...over,
  };
}

function accept(db, over = {}, options = {}) {
  return acceptObservation(draft(over), { db, receivedAt: RECV, ...options });
}

function rows(db, dedupKey) {
  return db.prepare(
    'SELECT * FROM observations WHERE dedup_key = ? ORDER BY capture_seq ASC',
  ).all(dedupKey);
}

function liveRows(db, dedupKey) {
  return rows(db, dedupKey).filter((row) => row.superseded_by === null);
}

/** Record every SQL string the write model prepares/execs during `fn`. */
function withStatementLog(db, fn) {
  const log = [];
  const realPrepare = db.prepare.bind(db);
  const realExec = db.exec.bind(db);
  db.prepare = (sql) => { log.push(sql); return realPrepare(sql); };
  db.exec = (sql) => { log.push(sql); return realExec(sql); };
  try {
    return { result: fn(), log };
  } finally {
    db.prepare = realPrepare;
    db.exec = realExec;
  }
}

// ===========================================================================
// 1. Migration mechanics — through the real migrate.js path
// ===========================================================================

test('042 is present on disk and no other file claims the 042 slot', () => {
  // This no longer asserts 042 is the highest-numbered migration on disk —
  // Stage 2.11 legitimately lands 043 after it. What stays load-bearing is
  // that exactly one file claims number 042, and it is MIGRATION_042.
  const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
  const numbers = files.map((f) => Number(f.slice(0, 3)));
  const claimants042 = numbers.filter((n) => n === 42);
  assert.deepEqual(claimants042, [42], 'exactly one migration file claims the 042 slot');
  assert.ok(files.includes(MIGRATION_042));
});

test('migration 042 applies on a FRESH db through the real migrate.js path', () => {
  const db = freshDb();
  const applied = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?')
    .get(MIGRATION_042).n;
  assert.equal(applied, 1);

  for (const table of ['import_runs', 'observations', 'subject_tombstones']) {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table);
    assert.ok(row, `${table} should exist after 042`);
  }
  db.close();
});

test('migration 042 applies FORWARD from an 041 database', () => {
  const db = dbAt041();
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION_042).n,
    0,
    '042 must still be pending at this point',
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='observations'").get().n,
    0,
  );

  runMigrations(db);

  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION_042).n,
    1,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='observations'").get().n,
    1,
  );
  db.close();
});

test('re-running migrations is idempotent — 042 is recorded exactly once', () => {
  const db = freshDb();
  runMigrations(db);
  runMigrations(db);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(MIGRATION_042).n,
    1,
  );
  // Belt-and-suspenders IF NOT EXISTS means a direct re-exec of the file is a
  // no-op too, matching 001-041's house behavior.
  db.exec(fs.readFileSync(MIGRATION_042_PATH, 'utf8'));
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='observations'").get().n,
    1,
  );
  db.close();
});

test('migrate.js declared-table validation sees EVERY table 042 declares', () => {
  // PIN UPDATED (W2). This used to record an observed limitation of the SHARED
  // runner: _extractDeclaredTables anchored on start-of-string or ';' and its
  // `\s*` could not step over an SQL comment, so a file's FIRST CREATE TABLE
  // after a leading comment block was silently skipped (import_runs here; the
  // same held for 041, and for the 037/049/050 table rebuilds, whose headers
  // nevertheless claimed the post-apply assertion covered them). The parser now
  // strips comments first, so the guard actually sees all three tables and
  // validates all three post-apply.
  const declared = _extractDeclaredTables(fs.readFileSync(MIGRATION_042_PATH, 'utf8'));
  assert.deepEqual(declared, ['import_runs', 'subject_tombstones', 'observations']);
});

// ===========================================================================
// 2. MAY-NOT conformance — the constraints this unit is bound by
// ===========================================================================

test('observations_live_cell is a PARTIAL UNIQUE index on dedup_key, not a full one', () => {
  const db = freshDb();
  const sql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name='observations_live_cell'",
  ).get().sql;
  assert.match(sql, /CREATE UNIQUE INDEX/i);
  assert.match(sql, /ON observations \(dedup_key\)/i);
  assert.match(sql, /WHERE superseded_by IS NULL/i);

  const meta = db.prepare('PRAGMA index_list(observations)').all()
    .find((row) => row.name === 'observations_live_cell');
  assert.equal(meta.unique, 1, 'must be UNIQUE');
  assert.equal(meta.partial, 1, 'must be PARTIAL — a full unique constraint is prohibited');

  // No OTHER unique index/constraint covers dedup_key without a predicate.
  const fullUnique = db.prepare('PRAGMA index_list(observations)').all()
    .filter((row) => row.unique === 1 && row.partial === 0)
    .filter((row) => db.prepare(`PRAGMA index_info(${JSON.stringify(row.name)})`).all()
      .some((col) => col.name === 'dedup_key'));
  assert.deepEqual(fullUnique, [], 'a FULL unique constraint over dedup_key is prohibited');
  db.close();
});

test('dedup_key is a stored opaque TEXT NOT NULL column — no derivation anywhere', () => {
  const migrationSql = fs.readFileSync(MIGRATION_042_PATH, 'utf8');
  const writeModelSrc = fs.readFileSync(WRITE_MODEL_PATH, 'utf8');

  const db = freshDb();
  const column = db.prepare('PRAGMA table_info(observations)').all()
    .find((col) => col.name === 'dedup_key');
  assert.equal(column.type, 'TEXT');
  assert.equal(column.notnull, 1);
  assert.equal(column.dflt_value, null, 'no DEFAULT may stand in for a derivation');

  // No digest recipe, no generated column, no separator pin.
  assert.equal(/GENERATED\s+ALWAYS/i.test(migrationSql), false);
  assert.equal(/sha256\s*\(|sha1\s*\(|md5\s*\(|hex\s*\(/i.test(migrationSql), false);
  // The write model may not derive the key either: no digest primitive, and no
  // assignment to `dedup_key` other than passing the caller's value through.
  assert.equal(/createHash|crypto\.hash|\bsha256\b/i.test(writeModelSrc), false);
  // The single place the row's key is populated is a pass-through of the input.
  assert.match(writeModelSrc, /dedup_key: draft\.dedup_key,/);
  const jsAssignments = writeModelSrc.split('\n')
    .filter((line) => /^\s*dedup_key\s*[:=][^=]/.test(line));
  assert.deepEqual(jsAssignments.map((l) => l.trim()), ['dedup_key: draft.dedup_key,']);

  // The key round-trips byte-identically, whatever it is.
  const opaque = 'anything-at-all::the schema does not care ¤ 42';
  accept(db, { dedup_key: opaque });
  assert.equal(rows(db, opaque).length, 1);
  assert.equal(rows(db, opaque)[0].dedup_key, opaque);
  db.close();
});

test('subject_type has NO domain constraint (Rider 2 is a ruling, not a fact)', () => {
  const db = freshDb();
  const result = accept(db, { subject_type: 'not-a-SubjectKind-at-all' });
  assert.equal(result.written, 1);
  assert.equal(rows(db, 'obs1:CELL-A')[0].subject_type, 'not-a-SubjectKind-at-all');
  assert.equal(/subject_type\s+IN\s*\(/i.test(fs.readFileSync(MIGRATION_042_PATH, 'utf8')), false);
  db.close();
});

test('period_bucket is nullable and NOTHING derives it from captured_at', () => {
  const db = freshDb();
  const d = draft({ captured_at: '2026-07-30T23:50:00Z' });
  delete d.period_bucket;
  delete d.period_kind;
  acceptObservation(d, { db, receivedAt: RECV });

  const row = rows(db, 'obs1:CELL-A')[0];
  assert.equal(row.period_bucket, null, 'no derivation may fill this in');
  assert.equal(row.period_kind, null);

  const column = db.prepare('PRAGMA table_info(observations)').all()
    .find((col) => col.name === 'period_bucket');
  assert.equal(column.notnull, 0, 'NOT NULL would force a derivation to exist');
  db.close();
});

test('042 creates no cloud mirror, outbox, or sync-queue table', () => {
  // Measures MIGRATION 042's OWN effect, not "everything applied after 041".
  // Applying `runMigrations` here would also run 043 (and any later file), so
  // this diffs across a direct apply of ONLY the 042 file's SQL — the same
  // manual-apply technique `dbAt041` already uses for 001-041 — rather than
  // widening the expected-table list to tolerate what later migrations add.
  // This would still fail if MIGRATION 042 ITSELF ever grew an outbox/mirror
  // table, exactly as strongly as the original assertion did.
  const before = dbAt041();
  const namesBefore = new Set(before.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'",
  ).all().map((row) => row.name));

  before.exec('BEGIN');
  before.exec(fs.readFileSync(MIGRATION_042_PATH, 'utf8'));
  before.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
    .run(MIGRATION_042, '2026-08-02T00:00:01.000Z');
  before.exec('COMMIT');

  const added = before.prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all().map((row) => row.name).filter((name) => !namesBefore.has(name));
  assert.deepEqual(
    added.sort(),
    ['import_runs', 'observations', 'subject_tombstones'],
    '042 itself adds exactly the three tables §2.6 names — no outbox, no mirror',
  );
  before.close();
});

test('quality ranking has exactly one source: the §2.7 kernel', () => {
  const src = fs.readFileSync(WRITE_MODEL_PATH, 'utf8');
  assert.match(src, /require\('\.\.\/\.\.\/\.\.\/src\/shared\/observation-quality'\)/);
  assert.match(src, /compareQuality/);
  // No second ranking table: none of the pinned quality kinds appears as a
  // numeric map entry in this module.
  assert.equal(/\b(exact|manual|proxy|rounded|unknown)\s*:\s*\d/.test(src), false);
});

// ===========================================================================
// 3. The conflict table — insert / replay / quality branches
// ===========================================================================

test('duplicate replay: identical value and provenance writes nothing and returns the original id', () => {
  const db = freshDb();
  const first = accept(db);
  assert.equal(first.written, 1);
  assert.equal(first.disposition, 'inserted_live');

  const replay = accept(db, {}, { receivedAt: '2026-07-31T09:00:00Z' });
  assert.equal(replay.written, 0);
  assert.equal(replay.branch, 3);
  assert.equal(replay.disposition, 'duplicate');
  assert.equal(replay.observation_id, first.observation_id, 'answer with the EXISTING row id');
  assert.equal(rows(db, 'obs1:CELL-A').length, 1);
  db.close();
});

test('duplicate replay holds across a 12h captured_at gap (D4: captured_at is an attribute)', () => {
  const db = freshDb();
  const first = accept(db, { captured_at: '2026-07-30T00:10:00Z' });
  const later = accept(db, { captured_at: '2026-07-30T12:10:00Z' });
  assert.equal(later.written, 0);
  assert.equal(later.observation_id, first.observation_id);
  assert.equal(rows(db, 'obs1:CELL-A').length, 1);
  db.close();
});

test('distinct captures: different dedup_key means different cells, both live', () => {
  const db = freshDb();
  accept(db, { dedup_key: 'obs1:CELL-A' });
  accept(db, { dedup_key: 'obs1:CELL-B', metric_key: 'plays', value: 7 });
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);
  assert.equal(liveRows(db, 'obs1:CELL-B').length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 2);
  db.close();
});

test('corrected rows: strictly higher quality supersedes, and the earlier row stays readable', () => {
  const db = freshDb();
  const rounded = accept(db, { quality_kind: 'rounded', value: 100 });
  const exact = accept(db, { quality_kind: 'exact', value: 103 });

  assert.equal(exact.branch, 4);
  assert.equal(exact.disposition, 'superseded');
  assert.equal(exact.superseded_observation_id, rounded.observation_id);

  const all = rows(db, 'obs1:CELL-A');
  assert.equal(all.length, 2, 'append-only: the incumbent is NOT overwritten');
  const incumbent = all.find((r) => r.id === rounded.observation_id);
  const winner = all.find((r) => r.id === exact.observation_id);
  assert.equal(incumbent.value, 100, 'the earlier capture keeps its own value');
  assert.equal(incumbent.quality_kind, 'rounded');
  assert.equal(incumbent.superseded_by, exact.observation_id);
  assert.equal(winner.superseded_by, null);
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);
  db.close();
});

test('supersede uses the load-bearing three-statement order (insert subordinate → repoint → clear), with outbox enqueues appended in the same transaction', () => {
  // Replaces the old brittle "exactly 3 write statements" count proxy — 2.11
  // legitimately appends sync_outbox enqueue writes after the three load-bearing
  // statements, so a raw count no longer distinguishes "order preserved" from
  // "order broken". This asserts the REAL invariant directly instead: the three
  // load-bearing statements occur, in relative order, with their original SQL
  // shapes, and nothing else interleaves between them. It then adds a stronger
  // assertion the old test could not make: the outbox writes happen inside the
  // SAME BEGIN IMMEDIATE ... COMMIT transaction as the three statements
  // (contract rule 1), strictly after all three, never between them.
  const db = freshDb();
  accept(db, { quality_kind: 'rounded', value: 100 });

  const { log } = withStatementLog(db, () => accept(db, { quality_kind: 'exact', value: 103 }));

  const isInsertObservation = (sql) => /^INSERT INTO observations/i.test(sql);
  const isRepoint = (sql) => /^UPDATE observations SET superseded_by = \? WHERE id = \?$/i.test(sql);
  const isClear = (sql) => /^UPDATE observations SET superseded_by = NULL WHERE id = \?$/i.test(sql);
  const isOutboxEnqueue = (sql) => /^\s*INSERT OR IGNORE INTO sync_outbox/i.test(sql);

  const insertIdx = log.findIndex(isInsertObservation);
  const repointIdx = log.findIndex(isRepoint);
  const clearIdx = log.findIndex(isClear);
  assert.ok(insertIdx !== -1, 'insert-subordinate statement must occur');
  assert.ok(repointIdx !== -1, 'repoint statement must occur');
  assert.ok(clearIdx !== -1, 'clear statement must occur');
  assert.ok(
    insertIdx < repointIdx && repointIdx < clearIdx,
    'the three load-bearing statements occur in relative order: insert-subordinate, then repoint, then clear',
  );

  // No outbox enqueue (or anything else) interleaves between the three.
  const between = log.slice(insertIdx, clearIdx + 1);
  const loadBearingBetween = between.filter((sql) => isInsertObservation(sql) || isRepoint(sql) || isClear(sql));
  assert.equal(
    loadBearingBetween.length,
    3,
    'nothing interleaves between the insert-subordinate, repoint, and clear statements',
  );
  assert.equal(
    between.some(isOutboxEnqueue),
    false,
    'outbox enqueues must not interleave between the three load-bearing statements',
  );

  // Stronger than the old test: the outbox enqueues occur, and only AFTER all
  // three load-bearing statements, inside the SAME transaction (BEGIN/COMMIT
  // straddle the whole `accept` call — see the caller in observations.js).
  const outboxIdxs = log
    .map((sql, i) => (isOutboxEnqueue(sql) ? i : -1))
    .filter((i) => i !== -1);
  assert.ok(outboxIdxs.length >= 1, 'at least one outbox enqueue must occur for a supersede');
  assert.ok(
    outboxIdxs.every((i) => i > clearIdx),
    'outbox enqueues occur strictly after the three load-bearing statements',
  );
  // DISCRIMINATING same-transaction check: the tautological "a BEGIN IMMEDIATE
  // occurs somewhere" / "a COMMIT occurs somewhere" pair holds for every
  // successful call regardless of where the enqueues sit relative to
  // transaction boundaries, so it cannot detect a transaction being split
  // between the three load-bearing statements and the outbox enqueues. Pin
  // the actual property instead: no COMMIT (and no BEGIN) appears anywhere
  // between the first load-bearing statement (insertIdx) and the last outbox
  // enqueue — i.e. the whole span runs inside ONE transaction.
  const lastOutboxIdx = outboxIdxs[outboxIdxs.length - 1];
  const span = log.slice(insertIdx, lastOutboxIdx + 1);
  assert.ok(
    span.every((sql) => !/^BEGIN(\s+IMMEDIATE)?$/i.test(sql.trim()) && !/^COMMIT$/i.test(sql.trim())),
    'no COMMIT or BEGIN appears between the first load-bearing statement and the last outbox enqueue — the whole supersede+enqueue span runs in one transaction',
  );

  db.close();
});

test('lower quality is stored SUBORDINATE and the incumbent stays live', () => {
  const db = freshDb();
  const exact = accept(db, { quality_kind: 'exact', value: 103 });
  const proxy = accept(db, { quality_kind: 'proxy', value: 90, collector_id: 'og-likes' });

  assert.equal(proxy.branch, 5);
  assert.equal(proxy.disposition, 'stored_subordinate');
  assert.equal(proxy.live_observation_id, exact.observation_id);

  const all = rows(db, 'obs1:CELL-A');
  assert.equal(all.length, 2);
  assert.equal(all.find((r) => r.id === proxy.observation_id).superseded_by, exact.observation_id);
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, exact.observation_id);
  db.close();
});

test('EQUAL quality with a differing value is the subordinate-insert FAIL-SAFE — no recency tie-break', () => {
  const db = freshDb();
  const first = accept(db, { quality_kind: 'exact', value: 100, captured_at: '2026-07-30T01:00:00Z' });
  // A STRICTLY LATER capture, same quality. Contract §8.2 would promote it;
  // v1.3's binding default (OC-1 open) does not. The incumbent stays live.
  const later = accept(db, { quality_kind: 'exact', value: 101, captured_at: '2026-07-30T23:00:00Z' });

  assert.equal(later.branch, 6);
  assert.equal(later.reason, 'equal_quality_fail_safe');
  assert.equal(later.disposition, 'stored_subordinate');
  assert.equal(later.live_observation_id, first.observation_id, 'the INCUMBENT stays live');

  const live = liveRows(db, 'obs1:CELL-A');
  assert.equal(live.length, 1);
  assert.equal(live[0].id, first.observation_id);
  assert.equal(live[0].value, 100);
  // The losing row is durably stored, not dropped.
  assert.equal(rows(db, 'obs1:CELL-A').length, 2);
  db.close();
});

test('equal-quality fail-safe is symmetric in capture order (it consults no clock)', () => {
  const db = freshDb();
  const first = accept(db, { quality_kind: 'exact', value: 100, captured_at: '2026-07-30T23:00:00Z' });
  const earlier = accept(db, { quality_kind: 'exact', value: 101, captured_at: '2026-07-30T01:00:00Z' });
  assert.equal(earlier.branch, 6);
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, first.observation_id);
  db.close();
});

test('repeated import tuples: one run emitting the same metric tuple twice yields one row', () => {
  const db = freshDb();
  const run = startImportRun(
    { source_kind: 'csv', source_ref: 'followers.csv', source_hash: 'sha:abc' },
    { db, startedAt: '2026-07-30T11:59:00Z' },
  );

  const tuple = { import_run_id: run.id, collector_kind: 'csv_export', quality_kind: 'exact',
    source_row_ref: 'sha:abc#row:7', value: 512 };
  const a = accept(db, tuple);
  const b = accept(db, tuple);
  const c = accept(db, tuple);

  assert.equal(a.written, 1);
  assert.equal(b.written, 0);
  assert.equal(c.written, 0);
  assert.equal(b.observation_id, a.observation_id);
  assert.equal(rows(db, 'obs1:CELL-A').length, 1);

  finishImportRun({ id: run.id, status: 'succeeded' }, { db, finishedAt: '2026-07-30T12:01:00Z' });
  const ledger = db.prepare('SELECT * FROM import_runs WHERE id = ?').get(run.id);
  assert.equal(ledger.status, 'succeeded');
  assert.equal(ledger.finished_at, '2026-07-30T12:01:00Z');
  db.close();
});

test('a re-import whose only change is the source-row locator is stored, never dropped', () => {
  const db = freshDb();
  const first = accept(db, { source_row_ref: 'sha:abc#row:7' });
  const relocated = accept(db, { source_row_ref: 'sha:def#row:9' });
  assert.equal(relocated.written, 1, 'differing provenance is evidence, not a duplicate');
  assert.equal(relocated.branch, 6, 'equal quality ⇒ the subordinate-insert fail-safe');
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, first.observation_id);
  db.close();
});

test('capture_seq is MAX+1 over the WHOLE chain, not the live row', () => {
  const db = freshDb();
  accept(db, { quality_kind: 'proxy', value: 1 });        // seq 1, live
  accept(db, { quality_kind: 'rounded', value: 2 });      // seq 2, subordinate
  accept(db, { quality_kind: 'exact', value: 3 });        // seq 3, supersedes
  assert.deepEqual(rows(db, 'obs1:CELL-A').map((r) => r.capture_seq), [1, 2, 3]);
  db.close();
});

// ===========================================================================
// 4. Tombstones — deleted rows (D10)
// ===========================================================================

test('deleted rows: a tombstone SUPPRESSES an older capture — accounted, never silent', () => {
  const db = freshDb();
  const tomb = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1', reason: 'account deleted' },
    { db, tombstoneAt: '2026-07-30T12:00:00Z' },
  );
  assert.equal(tomb.inserted, true);

  const suppressed = accept(db, { captured_at: '2026-07-30T11:00:00Z' });
  assert.equal(suppressed.written, 0);
  assert.equal(suppressed.branch, 1);
  assert.equal(suppressed.disposition, 'suppressed_by_tombstone');
  assert.equal(suppressed.code, 'E_SUBJECT_TOMBSTONED');
  assert.equal(suppressed.tombstone_id, tomb.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);
  db.close();
});

test('the tombstone boundary is INCLUSIVE — captured_at == tombstone_at is suppressed', () => {
  const db = freshDb();
  recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T12:00:00Z' },
  );
  const equal = accept(db, { captured_at: '2026-07-30T12:00:00Z' });
  assert.equal(equal.branch, 1);
  assert.equal(equal.written, 0);

  const oneMs = accept(db, { captured_at: '2026-07-30T12:00:00.001Z' });
  assert.equal(oneMs.branch, 2, 'strictly newer is NOT suppressed');
  db.close();
});

test('tombstone-then-newer-capture: a distinct row carrying supersedes_tombstone, not a resurrection', () => {
  const db = freshDb();
  const incumbent = accept(db, { captured_at: '2026-07-30T10:00:00Z', value: 100 });
  const tomb = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T11:00:00Z' },
  );

  const newer = accept(db, { captured_at: '2026-07-30T12:00:00Z', value: 140 });
  assert.equal(newer.branch, 2);
  assert.equal(newer.written, 1);
  assert.equal(newer.supersedes_tombstone, tomb.id);
  assert.notEqual(newer.observation_id, incumbent.observation_id, 'a DISTINCT row, not a resurrection');

  const all = rows(db, 'obs1:CELL-A');
  assert.equal(all.length, 2, 'not a silent drop');
  const oldRow = all.find((r) => r.id === incumbent.observation_id);
  const newRow = all.find((r) => r.id === newer.observation_id);
  assert.equal(oldRow.value, 100, 'the tombstoned incumbent keeps its own value');
  assert.equal(oldRow.superseded_by, newer.observation_id, 'the ORDINARY supersession path');
  assert.equal(newRow.superseded_by, null);
  assert.equal(newRow.supersedes_tombstone, tomb.id);
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);
  db.close();
});

test('the tombstone branch outranks quality — a LOWER-quality newer capture still takes the slot', () => {
  const db = freshDb();
  const incumbent = accept(db, { quality_kind: 'exact', captured_at: '2026-07-30T10:00:00Z' });
  recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T11:00:00Z' },
  );
  // §2.6 step 7: "quality rank does not enter this branch, and the equal-quality
  // fail-safe of step 5 does not apply to it."
  const newer = accept(db, { quality_kind: 'rounded', captured_at: '2026-07-30T12:00:00Z', value: 900 });
  assert.equal(newer.branch, 2);
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, newer.observation_id);
  assert.notEqual(liveRows(db, 'obs1:CELL-A')[0].id, incumbent.observation_id);
  db.close();
});

test('a tombstone suppresses even when the cell is empty (§8.5 applies §8.4 first)', () => {
  const db = freshDb();
  recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T12:00:00Z' },
  );
  const suppressed = accept(db, { dedup_key: 'obs1:NEVER-SEEN', captured_at: '2026-07-30T09:00:00Z' });
  assert.equal(suppressed.written, 0);
  assert.equal(suppressed.code, 'E_SUBJECT_TOMBSTONED');
  db.close();
});

test('the NEWEST tombstone governs, and re-recording one is idempotent', () => {
  const db = freshDb();
  recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T10:00:00Z' },
  );
  const second = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T14:00:00Z' },
  );
  const again = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T14:00:00Z' },
  );
  assert.equal(again.inserted, false);
  assert.equal(again.id, second.id);

  const between = accept(db, { captured_at: '2026-07-30T12:00:00Z' });
  assert.equal(between.branch, 1, 'the NEWEST tombstone (14:00) still suppresses a 12:00 capture');
  db.close();
});

// ===========================================================================
// 5. Immutability violations
// ===========================================================================

test('the write path NEVER updates value or provenance — only superseded_by', () => {
  const db = freshDb();
  accept(db, { quality_kind: 'rounded', value: 100 });

  const immutable = ['value', 'value_kind', 'absent_reason', 'captured_at', 'received_at',
    'collector_kind', 'collector_id', 'quality_kind', 'quality_claimed', 'quality_detail',
    'confidence', 'source_row_ref', 'dedup_key', 'capture_seq', 'subject_ref', 'period_bucket'];

  const { log } = withStatementLog(db, () => {
    accept(db, { quality_kind: 'exact', value: 103 });
    accept(db, { quality_kind: 'proxy', value: 55, collector_id: 'og-likes' });
  });
  const updates = log.filter((sql) => /^\s*UPDATE/i.test(sql));
  assert.ok(updates.length > 0, 'the supersede path does issue UPDATEs');
  for (const sql of updates) {
    for (const column of immutable) {
      assert.equal(
        new RegExp(`SET[^]*\\b${column}\\s*=`, 'i').test(sql), false,
        `UPDATE must not write ${column}: ${sql}`,
      );
    }
    assert.match(sql, /SET superseded_by =/i);
  }
  db.close();
});

test('a draft may not assert receiver-owned fields (reject-on-presence, not strip)', () => {
  const db = freshDb();
  for (const field of ['received_at', 'capture_seq', 'superseded_by', 'supersedes_tombstone', 'created_at']) {
    assert.throws(
      () => acceptObservation(draft({ [field]: 'x' }), { db, receivedAt: RECV }),
      (err) => err.code === 'E_OBS_RESERVED_FIELD',
      `${field} must be rejected`,
    );
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);
  db.close();
});

test('non-self supersession and the enum/timestamp checks are enforced by the schema', () => {
  const db = freshDb();
  const first = accept(db);
  assert.throws(
    () => db.prepare('UPDATE observations SET superseded_by = id WHERE id = ?').run(first.observation_id),
    /CHECK constraint failed/i,
  );
  assert.throws(
    () => acceptObservation(draft({ collector_kind: 'telepathy' }), { db, receivedAt: RECV }),
    (err) => err.code === 'E_COLLECTOR_KIND_INVALID',
  );
  assert.throws(
    () => acceptObservation(draft({ quality_kind: 'vibes' }), { db, receivedAt: RECV }),
    /E_QUALITY_KIND_INVALID/,
  );
  db.close();
});

test('captured_at must be a timezone-anchored instant (host-independent D10)', () => {
  const db = freshDb();
  for (const bad of ['2026-07-30T12:00:00', '2026-07-30', '2026-07-30T12:00Z', '2026-02-30T00:00:00Z']) {
    assert.throws(
      () => acceptObservation(draft({ captured_at: bad }), { db, receivedAt: RECV }),
      (err) => err.code === 'E_INSTANT_INVALID',
      `${bad} must be refused`,
    );
  }
  db.close();
});

// ===========================================================================
// 6. Receiver clock (the D4 fix) and the two-device skew case
// ===========================================================================

test('received_at comes from the caller-supplied receiver clock, never from the payload', () => {
  const db = freshDb();
  accept(db, { captured_at: '2026-07-30T00:00:00Z' }, { receivedAt: '2026-07-31T08:15:00Z' });
  const row = rows(db, 'obs1:CELL-A')[0];
  assert.equal(row.received_at, '2026-07-31T08:15:00Z');
  assert.equal(row.captured_at, '2026-07-30T00:00:00Z');
  assert.notEqual(row.received_at, row.captured_at);

  assert.throws(
    () => acceptObservation(draft(), { db }),
    (err) => err.code === 'E_RECEIVER_CLOCK_REQUIRED',
  );
  assert.throws(
    () => acceptObservation(draft({ dedup_key: 'obs1:OTHER' }), { db, receivedAt: '2026-07-31 08:15' }),
    (err) => err.code === 'E_INSTANT_INVALID',
  );
  db.close();
});

test('two devices, skewed clocks, ONE cell → exactly one live row, nothing rewritten in place (D4)', () => {
  const db = freshDb();
  // Same evidence cell (same dedup_key — captured_at is not identity), two
  // devices whose clocks differ by 90 seconds, both reporting the SAME fact.
  const deviceA = accept(db, { captured_at: '2026-07-30T12:00:00Z' }, { receivedAt: '2026-07-30T12:00:02Z' });
  const deviceB = accept(db, { captured_at: '2026-07-30T12:01:30Z' }, { receivedAt: '2026-07-30T12:01:31Z' });

  assert.equal(deviceB.written, 0, 'clock skew must NOT produce a duplicate row');
  assert.equal(deviceB.observation_id, deviceA.observation_id);
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);
  const row = rows(db, 'obs1:CELL-A')[0];
  assert.equal(row.captured_at, '2026-07-30T12:00:00Z', 'the stored capture is NOT rewritten in place');
  assert.equal(row.received_at, '2026-07-30T12:00:02Z');

  // Same cell, skewed clocks, DIFFERING values at equal quality: still exactly
  // one live row — reached by supersession links, never by two live rows.
  const deviceC = accept(db, { captured_at: '2026-07-30T12:02:00Z', value: 101 },
    { receivedAt: '2026-07-30T12:02:01Z' });
  assert.equal(deviceC.written, 1);
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1, 'the partial index permits exactly one live row');
  assert.equal(rows(db, 'obs1:CELL-A')[0].value, 100, 'no in-place rewrite of the stored value');
  db.close();
});

test('the partial index physically rejects a second live row for one cell', () => {
  const db = freshDb();
  const first = accept(db);
  const row = db.prepare('SELECT * FROM observations WHERE id = ?').get(first.observation_id);
  assert.throws(
    () => db.prepare(
      'INSERT INTO observations (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, ' +
      'platform_key, metric_key, value, captured_at, received_at, collector_kind, quality_kind, ' +
      'source_row_ref, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run('forced-second-live', row.dedup_key, 99, row.subject_type, row.subject_id, row.subject_ref,
      row.platform_key, row.metric_key, 1, row.captured_at, row.received_at, row.collector_kind,
      row.quality_kind, row.source_row_ref, row.created_at),
    /UNIQUE constraint failed/i,
  );
  // ...while a SUBORDINATE row for the same cell is accepted freely.
  db.prepare(
    'INSERT INTO observations (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, ' +
    'platform_key, metric_key, value, captured_at, received_at, collector_kind, quality_kind, ' +
    'source_row_ref, superseded_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('subordinate-ok', row.dedup_key, 99, row.subject_type, row.subject_id, row.subject_ref,
    row.platform_key, row.metric_key, 1, row.captured_at, row.received_at, row.collector_kind,
    row.quality_kind, row.source_row_ref, first.observation_id, row.created_at);
  assert.equal(rows(db, 'obs1:CELL-A').length, 2);
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);
  db.close();
});

// ===========================================================================
// 7. Round-1 cold-review regressions (S2-P6-R1-F1..F4)
// ===========================================================================

test('R1-F1: the tombstone branch fires ONCE per cell — a later replay disposes against the LIVE row', () => {
  const db = freshDb();
  // The reviewer's exact sequence: exact@09 → tombstone@10 → rounded@11 → replay@11.
  const exact = accept(db, { captured_at: '2026-07-30T09:00:00Z', quality_kind: 'exact', value: 100 });
  assert.equal(exact.branch, 0);
  const tomb = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T10:00:00Z' },
  );

  // The FIRST post-tombstone capture is the transition: branch 2, linked back.
  const crossing = accept(db, { captured_at: '2026-07-30T11:00:00Z', quality_kind: 'rounded', value: 101 });
  assert.equal(crossing.branch, 2);
  assert.equal(crossing.supersedes_tombstone, tomb.id);
  const afterCrossing = rows(db, 'obs1:CELL-A').length;
  assert.equal(afterCrossing, 2);

  // Its IDENTICAL replay is an ordinary replay against the now-live incumbent.
  const replay = accept(db, { captured_at: '2026-07-30T11:00:00Z', quality_kind: 'rounded', value: 101 });
  assert.equal(replay.branch, 3, 'the tombstone branch must not absorb the replay');
  assert.equal(replay.written, 0);
  assert.equal(replay.observation_id, crossing.observation_id);
  assert.equal(rows(db, 'obs1:CELL-A').length, afterCrossing, 'no third row');
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);

  // Quality disposition is reachable again too: lower quality goes subordinate,
  // and the equal-quality fail-safe applies — neither was reachable in round 1.
  const lower = accept(db, { captured_at: '2026-07-30T13:00:00Z', quality_kind: 'unknown', value: 900 });
  assert.equal(lower.branch, 5);
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, crossing.observation_id, 'the incumbent holds the slot');
  const equal = accept(db, { captured_at: '2026-07-30T14:00:00Z', quality_kind: 'rounded', value: 777 });
  assert.equal(equal.branch, 6, 'equal-quality fail-safe, not the tombstone branch');
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, crossing.observation_id);

  // A LATER tombstone is a different question and re-arms the transition once.
  const second = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T15:00:00Z' },
  );
  const afterSecond = accept(db, { captured_at: '2026-07-30T16:00:00Z', quality_kind: 'unknown', value: 5 });
  assert.equal(afterSecond.branch, 2);
  assert.equal(afterSecond.supersedes_tombstone, second.id);
  db.close();
});

test('R1-F2: the NEWEST tombstone is chosen by INSTANT, not by lexicographic text', () => {
  const db = freshDb();
  // '2026-07-30T23:00:00+14:00' IS '2026-07-30T09:00:00Z' — an hour EARLIER than
  // the 10:00Z tombstone, but it sorts ABOVE it as TEXT.
  const early = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T23:00:00+14:00' },
  );
  const newest = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T10:00:00Z' },
  );
  assert.ok(
    '2026-07-30T23:00:00+14:00' > '2026-07-30T10:00:00Z',
    'precondition: the earlier INSTANT is the later STRING',
  );

  const suppressed = accept(db, { captured_at: '2026-07-30T09:30:00Z' });
  assert.equal(suppressed.branch, 1, '09:30Z is older than the real newest tombstone (10:00Z)');
  assert.equal(suppressed.written, 0);
  assert.equal(suppressed.code, 'E_SUBJECT_TOMBSTONED');
  assert.equal(suppressed.tombstone_id, newest.id, 'the 10:00Z tombstone governs');
  assert.notEqual(suppressed.tombstone_id, early.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0);

  // The stored evidence is untouched: the offset-bearing text is still verbatim.
  assert.equal(
    db.prepare('SELECT tombstone_at FROM subject_tombstones WHERE id = ?').get(early.id).tombstone_at,
    '2026-07-30T23:00:00+14:00',
    'the ranking fix normalizes nothing — stored bytes remain the evidence',
  );

  // ...and a capture strictly newer than 10:00Z still crosses.
  const crossing = accept(db, { captured_at: '2026-07-30T10:30:00Z' });
  assert.equal(crossing.branch, 2);
  assert.equal(crossing.supersedes_tombstone, newest.id);
  db.close();
});

test('R1-F3: a BEGIN IMMEDIATE that meets SQLITE_BUSY retries once, then fails TYPED', () => {
  const real = freshDb();
  let begins = 0;
  const busyDb = {
    exec(sql) {
      if (/^\s*BEGIN/i.test(sql)) {
        begins += 1;
        throw new Error('SQLITE_BUSY: database is locked');
      }
      return real.exec(sql);
    },
    prepare: (sql) => real.prepare(sql),
    // FU-SY-6 verification round: outbox.enqueueOperation now enforces
    // contract rule 1 by reading `db.isTransaction`. A stand-in handle that
    // does not forward it reports "no transaction" while the REAL handle it
    // delegates to is inside one — a false refusal produced by the fixture,
    // not by the code under test. Forward it.
    get isTransaction() { return real.isTransaction; },
  };
  assert.throws(
    () => accept(busyDb, {}),
    (err) => err.code === 'E_OBS_WRITE_CONTENTION' && /SQLITE_BUSY/.test(err.message),
    'the raw SQLITE_BUSY must not escape untyped',
  );
  assert.equal(begins, 2, 'BEGIN is inside the guard: one attempt, one retry');
  assert.equal(real.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 0, 'no partial chain');

  // A BEGIN that succeeds on the retry completes normally.
  let flaky = 0;
  const flakyDb = {
    exec(sql) {
      if (/^\s*BEGIN/i.test(sql)) {
        flaky += 1;
        if (flaky === 1) throw new Error('SQLITE_BUSY: database is locked');
      }
      return real.exec(sql);
    },
    prepare: (sql) => real.prepare(sql),
    // FU-SY-6 verification round: outbox.enqueueOperation now enforces
    // contract rule 1 by reading `db.isTransaction`. A stand-in handle that
    // does not forward it reports "no transaction" while the REAL handle it
    // delegates to is inside one — a false refusal produced by the fixture,
    // not by the code under test. Forward it.
    get isTransaction() { return real.isTransaction; },
  };
  const ok = accept(flakyDb, {});
  assert.equal(ok.written, 1);
  assert.equal(flaky, 2);
  assert.equal(real.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 1);
  real.close();
});

test('R1-F4: deleting a referenced parent is REFUSED — provenance is never nulled out', () => {
  const db = freshDb();
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'precondition');

  startImportRun({ id: 'run-1', source_kind: 'csv' }, { db, startedAt: '2026-07-30T08:00:00Z' });
  const tomb = recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' },
    { db, tombstoneAt: '2026-07-30T09:00:00Z' },
  );
  const first = accept(db, {
    captured_at: '2026-07-30T10:00:00Z', import_run_id: 'run-1', quality_kind: 'rounded',
  });
  assert.equal(first.supersedes_tombstone, tomb.id);
  const second = accept(db, { captured_at: '2026-07-30T11:00:00Z', quality_kind: 'exact', value: 222 });
  assert.equal(second.branch, 4, 'precondition: a supersession link exists');

  // (a) import_runs — the reviewer's DELETE repro.
  assert.throws(
    () => db.exec("DELETE FROM import_runs WHERE id = 'run-1'"),
    /FOREIGN KEY constraint failed/i,
  );
  assert.equal(
    db.prepare('SELECT import_run_id FROM observations WHERE id = ?').get(first.observation_id).import_run_id,
    'run-1',
    'the immutable observation retains run-1',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM import_runs').get().n, 1);

  // (b) the self-reference: a superseded observation cannot be deleted out.
  assert.throws(
    () => db.prepare('DELETE FROM observations WHERE id = ?').run(second.observation_id),
    /FOREIGN KEY constraint failed/i,
  );
  assert.equal(
    db.prepare('SELECT superseded_by FROM observations WHERE id = ?').get(first.observation_id).superseded_by,
    second.observation_id,
  );

  // (c) a referenced tombstone cannot be deleted out from under its link.
  assert.throws(
    () => db.prepare('DELETE FROM subject_tombstones WHERE id = ?').run(tomb.id),
    /FOREIGN KEY constraint failed/i,
  );
  assert.equal(
    db.prepare('SELECT supersedes_tombstone FROM observations WHERE id = ?')
      .get(first.observation_id).supersedes_tombstone,
    tomb.id,
  );

  // The declared actions are RESTRICT, not SET NULL, in the migration's
  // EXECUTABLE bytes (prose recording the round-1 shape does not count).
  const executable = fs.readFileSync(MIGRATION_042_PATH, 'utf8')
    .split('\n').filter((line) => !/^\s*--/.test(line)).join('\n');
  assert.equal(/ON DELETE SET NULL/i.test(executable), false, 'no SET NULL on immutable provenance');
  assert.equal((executable.match(/ON DELETE RESTRICT/gi) || []).length, 3);
  db.close();
});

// ===========================================================================
// 8. Round-2 cold-review regressions (S2-P6-R2-F1)
// ===========================================================================

const TOMBSTONE_SUBJECT = { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1' };

function tombstoneAt(db, at) {
  return recordSubjectTombstone(TOMBSTONE_SUBJECT, { db, tombstoneAt: at });
}

test('R2-F1: equal-INSTANT tombstone spellings are ONE acknowledgement — no re-armed transition', () => {
  const db = freshDb();

  // The reviewer's exact sequence: tombstone@10:00Z → crossing capture@10:01Z →
  // a SECOND tombstone naming the SAME instant in a different offset spelling.
  const first = tombstoneAt(db, '2026-07-30T10:00:00Z');
  const crossing = accept(db, { captured_at: '2026-07-30T10:01:00Z' });
  assert.equal(crossing.branch, 2, 'precondition: the first post-deletion capture crosses');
  assert.equal(crossing.supersedes_tombstone, first.id);
  assert.equal(rows(db, 'obs1:CELL-A').length, 1, 'precondition: one live row after the crossing');

  const sameInstant = tombstoneAt(db, '2026-07-30T12:00:00+02:00');
  assert.notEqual(sameInstant.id, first.id, 'precondition: a different spelling is a different row');
  assert.ok(sameInstant.id > first.id, 'precondition: it is the tie-winner (newer-or-equal → higher id)');

  // The IDENTICAL capture replayed. Round 2 read the tie-winner as unacknowledged
  // because only the exact linked id counted, so this was branch 2 again and the
  // cell grew a second row on every replay.
  const replay = accept(db, { captured_at: '2026-07-30T10:01:00Z' });
  assert.equal(replay.branch, 3, 'an equal-instant tombstone must not re-arm the transition');
  assert.equal(replay.written, 0);
  assert.equal(replay.supersedes_tombstone, null);
  assert.equal(replay.observation_id, crossing.observation_id);
  assert.equal(replay.tombstone_id, sameInstant.id, 'the tie-winner is still the SELECTED tombstone');
  assert.equal(rows(db, 'obs1:CELL-A').length, 1, 'row count is stable across the replay');
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);

  // A THIRD spelling of the same instant is the same equivalence class again.
  const thirdSpelling = tombstoneAt(db, '2026-07-30T10:00:00+00:00');
  const replayAgain = accept(db, { captured_at: '2026-07-30T10:01:00Z' });
  assert.equal(replayAgain.branch, 3, 'Z, +02:00 and +00:00 are ONE acknowledged deletion');
  assert.equal(replayAgain.written, 0);
  assert.equal(replayAgain.tombstone_id, thirdSpelling.id);
  assert.equal(rows(db, 'obs1:CELL-A').length, 1, 'still one row — replays never multiply');

  // Acknowledgement is by instant, not by rewriting: all three spellings are
  // still stored VERBATIM (the fix normalizes nothing).
  assert.deepEqual(
    db.prepare('SELECT tombstone_at FROM subject_tombstones WHERE subject_ref = ? ORDER BY id ASC')
      .all('acct:instagram:12345').map((row) => row.tombstone_at),
    ['2026-07-30T10:00:00Z', '2026-07-30T12:00:00+02:00', '2026-07-30T10:00:00+00:00'],
  );

  // Ordinary disposition stays reachable behind the acknowledged deletion.
  const lower = accept(db, { captured_at: '2026-07-30T10:02:00Z', quality_kind: 'unknown', value: 900 });
  assert.equal(lower.branch, 5);
  assert.equal(liveRows(db, 'obs1:CELL-A')[0].id, crossing.observation_id);
  db.close();
});

test('R2-F1: a STRICTLY later tombstone still re-arms the transition — exactly once', () => {
  const db = freshDb();
  const first = tombstoneAt(db, '2026-07-30T10:00:00Z');
  const crossing = accept(db, { captured_at: '2026-07-30T10:01:00Z' });
  assert.equal(crossing.supersedes_tombstone, first.id);

  // An equal-instant spelling in between must not consume the re-arm.
  tombstoneAt(db, '2026-07-30T12:00:00+02:00');

  // A strictly LATER instant is a NEW deletion: it re-arms the branch once.
  const later = tombstoneAt(db, '2026-07-30T11:00:00Z');
  const recrossing = accept(db, { captured_at: '2026-07-30T11:30:00Z', value: 200 });
  assert.equal(recrossing.branch, 2, 'a strictly later deletion re-arms the transition');
  assert.equal(recrossing.supersedes_tombstone, later.id);
  assert.equal(rows(db, 'obs1:CELL-A').length, 2);
  assert.equal(liveRows(db, 'obs1:CELL-A').length, 1);

  // ...and exactly once: the identical replay disposes against the live row.
  const replay = accept(db, { captured_at: '2026-07-30T11:30:00Z', value: 200 });
  assert.equal(replay.branch, 3, 'the re-armed transition fires ONCE');
  assert.equal(replay.written, 0);
  assert.equal(rows(db, 'obs1:CELL-A').length, 2);

  // An equal-instant spelling of the LATER tombstone does not re-arm it either.
  const laterSpelling = tombstoneAt(db, '2026-07-30T13:00:00+02:00');
  const replayAfterSpelling = accept(db, { captured_at: '2026-07-30T11:30:00Z', value: 200 });
  assert.equal(replayAfterSpelling.branch, 3);
  assert.equal(replayAfterSpelling.written, 0);
  assert.equal(replayAfterSpelling.tombstone_id, laterSpelling.id);
  assert.equal(rows(db, 'obs1:CELL-A').length, 2);

  // An acknowledgement in ANOTHER cell answers a different question: a fresh
  // cell for the same subject has crossed nothing and still takes the branch.
  const otherCell = accept(db, {
    dedup_key: 'obs1:CELL-B', captured_at: '2026-07-30T11:30:00Z', value: 200,
  });
  assert.equal(otherCell.branch, 2, 'acknowledgement is per CELL, not global');
  assert.equal(otherCell.supersedes_tombstone, laterSpelling.id);
  db.close();
});
