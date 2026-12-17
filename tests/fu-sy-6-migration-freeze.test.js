'use strict';

// ---------------------------------------------------------------------------
// FU-SY-6 — 042 / 043 / 044 ARE FROZEN, AND THE ENVELOPE STAYS HONEST.
//
// THE FACT THIS FILE IS BUILT ON. An IDENTICAL-SHAPE ghost of 042/043/044 was
// already applied to the owner device: the `schema_migrations` rows are there
// and the objects are there, verified read-only on 2026-08-09. The runner
// therefore SKIPS these three files on that machine, permanently. An in-place
// edit to any of them would land in the tree and never in that database, and
// nothing would tell anyone.
//
// So this file pins four things:
//
//   FREEZE      the three files' bytes. A change to any of the eight tables
//               must arrive as a NEW 045+ migration, which is the only form a
//               device carrying the ledger rows can actually apply.
//   SUPERSET    a database that already has the rows AND the objects runs
//               migrate.js and executes ZERO DDL, logging exactly three
//               "already applied" skips — the owner-device shape, asserted as
//               the EXPECTED outcome rather than discovered as a surprise.
//   FRESH-041   a database migrated through 041 only applies all three, and the
//               catalog it ends up with is IDENTICAL to the superset device's —
//               the 23-object identity check. Two very different histories, one
//               schema, proven rather than assumed.
//   DENYLIST +  the twelve never-publish tables can never enter an outbox
//   TOMBSTONE   envelope, and the delete/supersession semantics the envelope
//               carries are the ones the write-model actually produces.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const {
  acceptObservation,
  applyCloudObservation,
  recordSubjectTombstone,
} = require('../electron/v2/write-models/observations');
const outbox = require('../electron/v2/sync/outbox');
const neverPublish = require('../electron/v2/sync/never-publish');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-6-freeze-'));
let dbCounter = 0;
const newDbPath = () => path.join(TEST_BASE, `freeze-${(dbCounter += 1)}.sqlite`);

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// The three frozen files and the eight tables they own.
const FROZEN = Object.freeze([
  '042_observations_import_runs.sql',
  '043_sync_outbox.sql',
  '044_sync_pull.sql',
]);
const FROZEN_TABLES = Object.freeze([
  'observations', 'import_runs', 'subject_tombstones',
  'sync_outbox', 'sync_outbox_watermark',
  'sync_pull_cursor', 'sync_local_receipts', 'sync_pull_quarantine',
]);

const sha256 = (file) =>
  crypto.createHash('sha256').update(fs.readFileSync(path.join(SCHEMA_DIR, file))).digest('hex');

// ── FREEZE GUARD ────────────────────────────────────────────────────────────

// The bytes AS MERGED. If you are reading this because the test failed, the fix
// is almost never to update the hash: it is to move your change into a new 045+
// file. Update a hash here ONLY when the edit is provably inert on a database
// that already has the migration applied — a comment, or nothing at all — and
// say which in the commit message.
const FROZEN_SHA256 = Object.freeze({
  '042_observations_import_runs.sql': '95da19187f67e5a0ad4b0ab7223403c57994483de3e6ea718982d8befde561f8',
  '043_sync_outbox.sql': 'c020a68d31545dd49c9341cbad26fa651d1f717aee927d7462e820e349d89e4c',
  '044_sync_pull.sql': '179f3bca7d949715a985c5b727c5d7c24d31d31ad160a0aaeb81ded3efda8071',
});

test('FREEZE: 042/043/044 are byte-identical to the frozen merge state', () => {
  const actual = {};
  for (const file of FROZEN) actual[file] = sha256(file);
  assert.deepEqual(
    actual,
    FROZEN_SHA256,
    'A frozen migration changed. The owner device already carries these ledger rows, so the '
    + 'runner SKIPS these files there and your edit would never reach that database. Put the '
    + 'change in a NEW 045+ migration instead.',
  );
});

test('FREEZE: the eight frozen tables are declared ONLY by 042/043/044', () => {
  // The complement of the byte pin: nothing else in the schema directory may
  // CREATE one of these tables, or the freeze would be trivially routed around.
  const offenders = [];
  for (const file of fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql'))) {
    if (FROZEN.includes(file)) continue;
    const sql = fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8');
    for (const table of FROZEN_TABLES) {
      const re = new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${table}\\b`, 'i');
      if (re.test(sql)) offenders.push(`${file}: ${table}`);
    }
  }
  assert.deepEqual(offenders, [], `a non-frozen migration declares a frozen table:\n${offenders.join('\n')}`);
});

// ── The two histories ───────────────────────────────────────────────────────

function migrationFiles() {
  return fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();
}

/** Every sqlite_master object belonging to the eight frozen tables. */
function frozenCatalog(db) {
  const rows = db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
  ).all();
  return rows
    .filter((r) => FROZEN_TABLES.includes(r.tbl_name))
    .map((r) => ({ type: r.type, name: r.name, tbl_name: r.tbl_name, sql: r.sql }));
}

/**
 * The OWNER-DEVICE shape: a database whose 042/043/044 objects already exist and
 * whose ledger already names them — the identical-shape ghost, reconstructed.
 * Built by applying every file up to 041 through the real runner, then applying
 * the three frozen files BY HAND and inserting their ledger rows, so the runner
 * has never seen them and cannot have recorded anything about them itself.
 */
function supersetLedgerDb() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  const all = migrationFiles();
  const upTo041 = all.filter((f) => !FROZEN.includes(f));
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
    )
  `);
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  for (const f of upTo041) {
    db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
    record.run(f, '2026-08-01T00:00:00.000Z');
  }
  for (const f of FROZEN) {
    db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
    record.run(f, '2026-08-01T00:00:00.000Z');
  }
  return db;
}

/** The FRESH-041 shape: migrated to 041 only, with 042/043/044 still pending. */
function fresh041Db() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL
    )
  `);
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  for (const f of migrationFiles().filter((x) => !FROZEN.includes(x))) {
    db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
    record.run(f, '2026-08-01T00:00:00.000Z');
  }
  return db;
}

/** Run migrations while recording every statement the runner executes. */
function runRecordingDdl(db) {
  const realExec = db.exec.bind(db);
  const realPrepare = db.prepare.bind(db);
  const executed = [];
  db.exec = (sql) => { executed.push(String(sql)); return realExec(sql); };
  db.prepare = (sql) => { executed.push(String(sql)); return realPrepare(sql); };
  try {
    runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  } finally {
    db.exec = realExec;
    db.prepare = realPrepare;
  }
  return executed;
}

const isDdl = (sql) => /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|TRIGGER|VIEW|UNIQUE)/i.test(sql);

// ── THE INDEPENDENT ANCHOR (FU-SY-6 verification round, adversarial claim 4) ──
//
// The two fixtures below both build their schema FROM THE ON-DISK FILES, so on
// their own they compare the tree against itself: a coordinated edit to all
// three files would keep them green while the owner device — which skips those
// files forever — diverged. Only the SHA pin above catches that, and a single
// mechanism is a single point of failure.
//
// This is the second, independent one: the object catalog those files produced
// AT THIS COMMIT, captured as literals. Normalized the same way the MIG-2 audit
// normalizes (comments, whitespace and case folded), so a purely cosmetic edit
// does not churn it while any real shape change does. Both fixtures are asserted
// against THIS, not merely against each other.
//
// If this fails, do not regenerate it. A frozen migration changed shape, and the
// change belongs in a new 045+ file.
const EXPECTED_CATALOG = Object.freeze([
  ["index", "idx_import_runs_started", "create index idx_import_runs_started on import_runs(started_at desc)"],
  ["index", "idx_observations_dedup_seq", "create index idx_observations_dedup_seq on observations(dedup_key,capture_seq desc)"],
  ["index", "idx_observations_run", "create index idx_observations_run on observations(import_run_id)"],
  ["index", "idx_observations_subject_metric_time", "create index idx_observations_subject_metric_time on observations(subject_type,subject_id,metric_key,captured_at desc)"],
  ["index", "idx_observations_subject_ref_metric_time", "create index idx_observations_subject_ref_metric_time on observations(subject_ref,metric_key,captured_at desc)"],
  ["index", "idx_observations_superseded_by", "create index idx_observations_superseded_by on observations(superseded_by)"],
  ["index", "idx_observations_unsynced", "create index idx_observations_unsynced on observations(received_at)where synced_at is null"],
  ["index", "idx_subject_tombstones_ref", "create index idx_subject_tombstones_ref on subject_tombstones(subject_ref,tombstone_at desc)"],
  ["index", "idx_sync_local_receipts_org_rev", "create index idx_sync_local_receipts_org_rev on sync_local_receipts(org_key,server_rev)"],
  ["index", "idx_sync_outbox_dead_letter", "create index idx_sync_outbox_dead_letter on sync_outbox(dead_lettered_at)where status = 'dead_letter'"],
  ["index", "idx_sync_outbox_operation_id", "create unique index idx_sync_outbox_operation_id on sync_outbox(operation_id)"],
  ["index", "idx_sync_outbox_status_seq", "create index idx_sync_outbox_status_seq on sync_outbox(status,seq)"],
  ["index", "idx_sync_pull_quarantine_org_at", "create index idx_sync_pull_quarantine_org_at on sync_pull_quarantine(org_key,quarantined_at)"],
  ["index", "idx_sync_pull_quarantine_org_rev", "create index idx_sync_pull_quarantine_org_rev on sync_pull_quarantine(org_key,server_rev)"],
  ["index", "observations_live_cell", "create unique index observations_live_cell on observations(dedup_key)where superseded_by is null"],
  ["table", "import_runs", "create table import_runs(id text primary key,org_id text,started_at text not null,finished_at text,status text not null,source_kind text not null,source_ref text,source_hash text,agent text,device_id text,stats_json text not null default '{}',facets_json text not null default '{}',created_at text not null,check(started_at glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]t*'),check(finished_at is null or finished_at glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]t*'))"],
  ["table", "observations", "create table observations(id text primary key,dedup_key text not null,capture_seq integer not null,org_id text,subject_type text not null,subject_id text not null,subject_ref text not null,platform_key text not null,metric_key text not null,period_kind text,period_bucket text,value integer,value_kind text,absent_reason text,captured_at text not null,received_at text not null,collector_kind text not null,collector_id text,quality_kind text not null,quality_claimed text,quality_detail text,confidence real,import_run_id text references import_runs(id)on delete restrict,source_row_ref text not null,superseded_by text references observations(id)on delete restrict,supersedes_tombstone integer references subject_tombstones(id)on delete restrict,sync_eligibility text,synced_at text,created_at text not null,check(collector_kind in('api','dom_scrape','csv_export','manual')),check(quality_kind in('exact','manual','proxy','rounded','unknown')),check(quality_claimed is null or quality_claimed in('exact','manual','proxy','rounded','unknown')),check(captured_at glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]t*'),check(received_at glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]t*'),check(superseded_by is null or superseded_by <> id),check(absent_reason is null or value is null),check(capture_seq >= 1))"],
  ["table", "subject_tombstones", "create table subject_tombstones(id integer primary key,subject_ref text not null,tombstone_at text not null,account_id text not null,reason text,created_at text not null,unique(subject_ref,tombstone_at),check(tombstone_at glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]t*'))"],
  ["table", "sync_local_receipts", "create table sync_local_receipts(op_id text not null primary key,org_key text not null,server_rev integer,row_id text,acked_at text not null,check(length(op_id)> 0),check(length(org_key)> 0),check(server_rev is null or server_rev >= 0))"],
  ["table", "sync_outbox", "create table sync_outbox(seq integer primary key autoincrement,operation_id text not null,table_name text not null,row_id text not null,op_kind text not null,payload_json text not null,parent_operation_id text,status text not null default 'pending',attempt_count integer not null default 0,last_error text,first_attempt_at text,last_attempt_at text,reserved_at text,reserved_by text,acked_at text,dead_lettered_at text,recovery_count integer not null default 0,created_at text not null,check(status in('pending','in_flight','acked','dead_letter')),check(length(operation_id)> 0),check(length(table_name)> 0))"],
  ["table", "sync_outbox_watermark", "create table sync_outbox_watermark(id integer primary key check(id = 1),last_drained_seq integer not null default 0,updated_at text)"],
  ["table", "sync_pull_cursor", "create table sync_pull_cursor(org_key text not null primary key,last_seen_rev integer not null default 0,updated_at text,check(length(org_key)> 0),check(last_seen_rev >= 0))"],
  ["table", "sync_pull_quarantine", "create table sync_pull_quarantine(id integer primary key autoincrement,org_key text not null,server_rev integer,reason_code text not null,reason_detail text,payload_json text not null,quarantined_at text not null,check(length(org_key)> 0),check(length(reason_code)> 0),check(server_rev is null or server_rev >= 0))"],
].map((row) => Object.freeze({ type: row[0], name: row[1], ddl: row[2] })));

/** Normalize a stored DDL string the same way electron/v2/db/migrate.js does. */
function normalizeDdl(sql) {
  return String(sql)
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),])\s*/g, '$1')
    .trim()
    .toLowerCase();
}

/** The frozen catalog of a live database, in the anchor's own shape. */
function anchorShape(db) {
  return frozenCatalog(db).map((o) => ({ type: o.type, name: o.name, ddl: normalizeDdl(o.sql) }));
}

test('ANCHOR: the pinned catalog is the 23 objects the eight frozen tables own', () => {
  assert.equal(EXPECTED_CATALOG.length, 23);
  const tables = EXPECTED_CATALOG.filter((o) => o.type === 'table').map((o) => o.name).sort();
  assert.deepEqual(tables, [...FROZEN_TABLES].sort(), 'every frozen table, and only those');
});

test('SUPERSET LEDGER: the owner-device shape executes ZERO DDL and skips exactly the three frozen files', () => {
  const db = supersetLedgerDb();
  const before = frozenCatalog(db);
  assert.equal(before.length, 23, 'precondition: the fixture carries the full 042/043/044 catalog');
  // Anchored, not merely self-consistent: this fixture's catalog is the one
  // pinned at this commit, so a coordinated edit to all three files is caught
  // here as well as by the SHA pin.
  assert.deepEqual(anchorShape(db), [...EXPECTED_CATALOG], 'the superset fixture must match the pinned anchor');

  const executed = runRecordingDdl(db);

  // ZERO DDL. Not "no new tables" — no CREATE/ALTER/DROP statement at all, apart
  // from the runner's own idempotent schema_migrations bootstrap.
  const ddl = executed
    .filter(isDdl)
    .filter((s) => !/schema_migrations/.test(s));
  assert.deepEqual(ddl, [], `the runner executed DDL on an already-migrated device:\n${ddl.join('\n---\n')}`);

  // The three frozen files are recorded exactly once each, by the fixture, and
  // the runner added nothing.
  const recorded = db.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map((r) => r.name);
  for (const f of FROZEN) {
    assert.equal(recorded.filter((n) => n === f).length, 1, `${f} must be recorded exactly once`);
  }
  assert.deepEqual(recorded, migrationFiles(), 'the ledger names every file on disk, once');

  // And the catalog is untouched.
  assert.deepEqual(frozenCatalog(db), before, 'a skipped migration must change nothing');
  db.close();
});

test('FRESH-041: the three frozen files apply, and produce the SUPERSET device catalog exactly', () => {
  const fresh = fresh041Db();
  const pendingBefore = fresh.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name);
  for (const f of FROZEN) assert.ok(!pendingBefore.includes(f), `precondition: ${f} is pending`);
  assert.equal(frozenCatalog(fresh).length, 0, 'precondition: none of the eight tables exists yet');

  runMigrations(fresh, { settings: { teamAutoSyncEnabled: false } });

  const applied = fresh.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map((r) => r.name);
  for (const f of FROZEN) assert.ok(applied.includes(f), `${f} must have applied`);

  // THE 23-OBJECT IDENTITY CHECK. Two histories — one that received the ghost
  // and skipped, one that applied from 041 — must end at the same schema, down
  // to every index name and every stored DDL string.
  const superset = supersetLedgerDb();
  const a = frozenCatalog(fresh);
  const b = frozenCatalog(superset);
  assert.equal(a.length, 23);
  assert.equal(b.length, 23);
  assert.deepEqual(
    a.map((o) => `${o.type}:${o.name}`),
    b.map((o) => `${o.type}:${o.name}`),
    'the two histories must name the same objects',
  );
  assert.deepEqual(a, b, 'the two histories must produce byte-identical DDL for every object');

  // AND both are checked against the independent anchor, so "identical to each
  // other" can never be the whole claim — two fixtures reading the same three
  // edited files would agree perfectly while both diverged from the device.
  assert.deepEqual(anchorShape(fresh), [...EXPECTED_CATALOG], 'the fresh-041 history must match the pinned anchor');
  assert.deepEqual(anchorShape(superset), [...EXPECTED_CATALOG], 'the superset history must match the pinned anchor');

  fresh.close();
  superset.close();
});

// ── DENYLIST ────────────────────────────────────────────────────────────────

const NEVER_PUBLISH = Object.freeze([
  'account_platforms', 'accounts', 'comments', 'creative_analysis',
  'creative_asset_annotations', 'export_history', 'health_events',
  'post_visual_assets', 'raw_scrape_results', 'scrape_runs',
  'sync_outbox', 'sync_outbox_watermark',
]);

function freshDb() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  return db;
}

test('DENYLIST: the permit allowlist is exactly ["observations"], and the denylist is the twelve', () => {
  assert.deepEqual([...neverPublish.PUBLISHABLE_TABLES], ['observations']);
  assert.deepEqual([...neverPublish.NEVER_PUBLISH_TABLES].sort(), [...NEVER_PUBLISH].sort());
});

test('DENYLIST: none of the twelve can enter an outbox envelope, through either door', () => {
  const db = freshDb();
  for (const table of NEVER_PUBLISH) {
    // Door 1 — the assertion itself.
    assert.throws(
      () => neverPublish.assertPublishable(table),
      (err) => err.code === neverPublish.CODES.NEVER_PUBLISH,
      `${table} must be refused by assertPublishable`,
    );
    assert.equal(neverPublish.isPublishable(table), false, `${table} must not be publishable`);

    // Door 2 — the real enqueue path, driven end to end.
    assert.throws(
      () => outbox.enqueueOperation(db, {
        origin: 'local',
        tableName: table,
        rowId: 'row-1',
        opKind: 'insert',
        payload: { smuggled: true },
      }),
      (err) => err.code === neverPublish.CODES.NEVER_PUBLISH,
      `${table} must be refused by enqueueOperation`,
    );
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 0,
    'not one denied table may have left a row behind');
  db.close();
});

test('TRANSACTION: enqueueOperation refuses OUTSIDE a transaction — contract rule 1, enforced', () => {
  // FU-SY-6 verification round (store F1). Rule 1 says the local mutation and
  // its outbox operation commit together, and this function has always been
  // documented as running inside the caller's transaction — but nothing checked
  // it. Called bare, SQLite autocommits the INSERT: the two stop being atomic,
  // and a mutation that fails afterwards leaves a published operation for a row
  // that does not exist. Silently.
  const db = freshDb();
  assert.equal(db.isTransaction, false, 'precondition: no transaction');
  assert.throws(
    () => outbox.enqueueOperation(db, {
      origin: 'local', tableName: 'observations', rowId: 'row-1',
      opKind: 'insert', payload: { id: 'row-1' },
      identityParts: ['observations', 'insert', 'row-1'], now: RECV,
    }),
    (err) => err.code === outbox.CODES.TRANSACTION_REQUIRED,
    'a bare enqueue must be refused, typed',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 0,
    'and it must have written nothing on the way to refusing');

  // The same call INSIDE a transaction is accepted — the guard is the gate, not
  // a blanket refusal.
  db.exec('BEGIN IMMEDIATE');
  const res = outbox.enqueueOperation(db, {
    origin: 'local', tableName: 'observations', rowId: 'row-1',
    opKind: 'insert', payload: { id: 'row-1' },
    identityParts: ['observations', 'insert', 'row-1'], now: RECV,
  });
  db.exec('COMMIT');
  assert.equal(res.enqueued, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n, 1);
  db.close();
});

test('TRANSACTION: the denylist still answers FIRST — a forbidden table outside a transaction says so', () => {
  // Ordering matters. The never-publish consult writes nothing and therefore
  // needs no transaction, so it must keep answering first: re-typing a denylist
  // violation as a transaction complaint would turn the loudest refusal in this
  // module into the quietest.
  const db = freshDb();
  assert.equal(db.isTransaction, false);
  assert.throws(
    () => outbox.enqueueOperation(db, {
      origin: 'local', tableName: 'accounts', rowId: 'r', opKind: 'insert', payload: {},
      identityParts: ['x'], now: RECV,
    }),
    (err) => err.code === neverPublish.CODES.NEVER_PUBLISH,
    'the denylist must not be shadowed by the transaction guard',
  );
  // And a cloud-origin row, which also writes nothing, still short-circuits.
  const skipped = outbox.enqueueOperation(db, {
    origin: 'cloud', tableName: 'observations', rowId: 'r', opKind: 'insert', payload: {},
    identityParts: ['x'], now: RECV,
  });
  assert.equal(skipped.enqueued, false);
  assert.equal(skipped.reason, 'cloud_origin');
  db.close();
});

test('DENYLIST: default-deny holds for a table on NEITHER list', () => {
  const db = freshDb();
  for (const table of ['posts', 'daily_snapshots', 'subject_tombstones', 'import_runs', 'not_a_table']) {
    assert.throws(
      () => outbox.enqueueOperation(db, {
        origin: 'local', tableName: table, rowId: 'r', opKind: 'insert', payload: {},
      }),
      (err) => err.code === neverPublish.CODES.NOT_PERMITTED,
      `${table} is not permitted and must be refused by DEFAULT, not by omission`,
    );
  }
  db.close();
});

// ── TOMBSTONE / SUPERSESSION ────────────────────────────────────────────────

const RECV = '2026-08-03T12:00:00Z';

function draft(over = {}) {
  return {
    dedup_key: 'obs1:CELL-A',
    subject_type: 'platform_account',
    subject_id: 'acct-local-1',
    subject_ref: 'acct:instagram:12345',
    platform_key: 'instagram_2',
    metric_key: 'followers',
    period_kind: 'day',
    period_bucket: '2026-08-03',
    value: 100,
    captured_at: '2026-08-03T12:00:00Z',
    collector_kind: 'dom_scrape',
    collector_id: 'ig-dom',
    quality_kind: 'exact',
    quality_detail: null,
    source_row_ref: 'scrape:profile',
    ...over,
  };
}

const outboxRows = (db) => db.prepare('SELECT * FROM sync_outbox ORDER BY seq ASC').all();

test('TOMBSTONE: a supersession publishes BOTH the new row and an explicit update_superseded_by', () => {
  const db = freshDb();

  // The first observation of a cell: one insert operation.
  const first = acceptObservation(
    draft({ quality_kind: 'proxy', captured_at: '2026-08-03T12:00:00Z' }),
    { db, receivedAt: RECV },
  );
  let ops = outboxRows(db);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].table_name, 'observations');
  assert.equal(ops[0].op_kind, 'insert');

  // A strictly higher-quality capture of the SAME cell supersedes the first.
  const second = acceptObservation(
    draft({ quality_kind: 'exact', captured_at: '2026-08-03T13:00:00Z' }),
    { db, receivedAt: '2026-08-03T13:00:00Z' },
  );
  assert.equal(second.branch, 4, 'strictly higher quality supersedes');
  assert.notEqual(second.observation_id, first.observation_id);

  ops = outboxRows(db);
  const kinds = ops.map((o) => o.op_kind);
  assert.ok(kinds.includes('update_superseded_by'),
    `the supersession must be published EXPLICITLY, got ${JSON.stringify(kinds)}`);
  assert.deepEqual([...new Set(ops.map((o) => o.table_name))], ['observations'],
    'only observations may ever appear in the envelope');

  // The delete semantics are carried as DATA, not implied by absence: the
  // superseded row is still there, and it names its successor. A consumer that
  // never receives the update would keep TWO live rows for one cell — which is
  // why the supersession is its own operation rather than an inference.
  const superseded = db.prepare(
    'SELECT id, dedup_key, superseded_by FROM observations WHERE superseded_by IS NOT NULL'
  ).all();
  assert.equal(superseded.length, 1, 'the old row is superseded, never deleted');
  assert.equal(String(superseded[0].id), String(first.observation_id));

  const insertB = ops.find((o) => o.op_kind === 'insert' && String(o.row_id) === String(second.observation_id));
  const carrier = ops.find((o) => o.op_kind === 'update_superseded_by');
  assert.ok(insertB, 'the successor must be published before anything can point at it');
  assert.equal(String(carrier.row_id), String(first.observation_id),
    'the operation must name the row it supersedes');
  assert.ok(carrier.seq > insertB.seq, 'parent insert must precede the dependent update');
  assert.equal(carrier.parent_operation_id, insertB.operation_id,
    'the dependency is explicit, not positional');
  assert.ok(JSON.parse(carrier.payload_json), 'the supersession operation must carry a payload');
  db.close();
});

test('TOMBSTONE: subject_tombstones itself NEVER publishes — recording one enqueues nothing', () => {
  const db = freshDb();
  recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1', reason: 'account removed' },
    { db, tombstoneAt: RECV },
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subject_tombstones').get().n, 1,
    'the tombstone is recorded locally');
  assert.deepEqual(outboxRows(db), [], 'and it publishes nothing — the table is not on the permit list');

  // Idempotent: the same tombstone twice is one row and still zero operations.
  recordSubjectTombstone(
    { subject_ref: 'acct:instagram:12345', account_id: 'acct-local-1', reason: 'account removed' },
    { db, tombstoneAt: RECV },
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subject_tombstones').get().n, 1);
  assert.deepEqual(outboxRows(db), []);
  db.close();
});

test('TOMBSTONE: a CLOUD-origin observation never echoes back into the envelope', () => {
  const db = freshDb();
  applyCloudObservation(draft({ dedup_key: 'obs1:FROM-CLOUD' }), { db, receivedAt: RECV });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 1,
    'the row is applied locally');
  assert.deepEqual(outboxRows(db), [], 'and nothing is queued to publish it back');
  db.close();
});
