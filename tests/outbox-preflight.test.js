'use strict';

// ---------------------------------------------------------------------------
// S2-P9 A.1 — mesh-disable / oplog-trigger preflight.
//
// The gate this file exists to satisfy (ledger "ALIGN-1 materialization
// (2026-08-03)", subsection "S2-P9 A.1 — updated brief", acceptance gate (b)):
// "an explicit executable check that the preflight/disable logic reads
// `dedup_key` identity and the admin-writer denylist rather than any
// provisional or inferred identity shape".
//
// §1 identity surface is exactly ALIGN-1 Option A's dedup_key
// §2 Rider 1 — source_row_ref is never identity, and register M2 is untouched
// §3 the existing sync denylist is preserved without exception
// §4 oplog triggers are gated on the designated admin-writer device identity
// §5 legacy mesh sync is disabled and stays disabled
// §6 no tombstone-transition / UTC-day assumption is made anywhere
// §7 round-2 audit closure: the six findings, each as a regression
// §8 round-3 audit closure: snapshot-once inputs, a pass that is intent rather
//    than authority, and trigger classification by generator equality
// §9 final-round-at-cap closure — see §9's own header for its findings
// §10 S2-P9-A1-F1 follow-up closure — comment-blind predicate extraction,
//    unqualified-pragma schema shadowing, quote-stripped identifier
//    normalization, and caller-object freezing
// §11 S2-P9-A1-F1 round-two closure — token-structure where-extraction,
//    case-folded catalog-name comparison, and token-boundary-preserving
//    trigger normalization
// §12 S2-P9-A1-F1 final-round (r3) closure — token-sequence predicate
//    equality, and ASCII-confined case folding in both modules
// §13 S2-P9-A1-F2 closure — whitespace collapse in both fold paths is
//    confined to SQLite's own six-code-point whitespace set, never the
//    runtime's broader `\s` class or a plain `.trim()`
// §14 S2-P9-A1-F2 r2 closure — SQLite's own whitespace set is exactly FIVE
//    code points, not six: vertical tab (U+000B) is illegal to SQLite's
//    tokenizer, not whitespace, and must never collapse or fold
//
// Databases are built through the REAL migrate.js path so the identity surface
// under test is migration 042's own bytes, not a fixture restatement.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
// FU-SY-6: electron/mesh/** is gone. The denylist DATA and the read-only
// trigger generator/classifier were relocated verbatim to
// electron/v2/sync/oplog-shape.js — which is the module the preflight itself
// now reads, so this file still imports exactly what production uses. The two
// WRITERS (ensureOplogTables / installOplogTriggers) exist only in
// tests/helpers/legacy-oplog-writer.js, because nothing in the product may
// create a legacy oplog trigger ever again; this suite still needs to MAKE one
// in order to prove the preflight recognizes it.
const { LEGACY_SYNC_DENYLIST: NEVER_SYNC_TABLES } = require('../electron/v2/sync/oplog-shape');
const {
  classifyOplogTrigger,
  expectedOplogTriggerSql,
  normalizeTriggerSql,
  oplogTriggerNameFor,
} = require('../electron/v2/sync/oplog-shape');
const { installOplogTriggers } = require('./helpers/legacy-oplog-writer');
const {
  CODES,
  CSV_MANUAL_COLLECTOR_KINDS,
  IDENTITY_COLUMN,
  LIVE_CELL_INDEX,
  NON_IDENTITY_COLUMNS,
  PUBLISH_GATED_TABLES,
  REQUIRED_SYNC_DENYLIST,
  LIVE_CELL_PREDICATE,
  MESH_SETTING_FLAGS,
  ROLE_ADMIN_WRITER,
  ROLE_PULL_ONLY,
  assertOutboxPreflight,
  enforceOutboxPreflight,
  evaluateOutboxPreflight,
  readIdentitySurface,
  readPublishCandidateIdentity,
  readTriggers,
  resolveDeviceRole,
  revalidatePreflightPass,
  verifyPreflightPass,
} = require('../electron/v2/sync/outbox-preflight');

const PREFLIGHT_PATH = path.join(__dirname, '..', 'electron', 'v2', 'sync', 'outbox-preflight.js');

const ADMIN_DEVICE = 'device-admin-writer-0001';
const CANARY_DEVICE = 'device-pull-only-canary-02';

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-preflight-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `preflight-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

/** Settings shape with legacy mesh sync OFF (the resting state). */
function meshOff() {
  return { teamSyncEnabled: false, teamAutoSyncEnabled: false };
}

function pullOnlyInput(db, extra = {}) {
  return {
    db,
    settings: meshOff(),
    deviceId: CANARY_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    ...extra,
  };
}

function adminInput(db, extra = {}) {
  return {
    db,
    settings: meshOff(),
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    ...extra,
  };
}

function codes(result) {
  return result.blockers.map((blocker) => blocker.code);
}

/** Records every SQL string the preflight prepares, for the §2 spy assertions. */
function spyDb(db) {
  const sql = [];
  return {
    sql,
    handle: {
      prepare(text) {
        sql.push(text);
        return db.prepare(text);
      },
      exec(text) {
        sql.push(text);
        return db.exec(text);
      },
    },
  };
}

// ===========================================================================
// §1 — identity surface is exactly ALIGN-1 Option A's dedup_key
// ===========================================================================

test('§1 a migrated database passes preflight on a pull-only device, keyed on dedup_key', () => {
  const db = freshDb();
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, true, JSON.stringify(result.blockers, null, 2));
  assert.equal(result.role, ROLE_PULL_ONLY);
  assert.equal(result.identityColumn, 'dedup_key');
  assert.equal(IDENTITY_COLUMN, 'dedup_key');
});

test('§1 the identity surface read is the live-cell partial unique index over dedup_key alone', () => {
  const db = freshDb();
  const surface = readIdentitySurface(db);
  assert.equal(surface.present, true);
  assert.deepEqual(surface.indexColumns, ['dedup_key'],
    `${LIVE_CELL_INDEX} must cover exactly [dedup_key] — ALIGN-1 Option A identity`);
  assert.equal(surface.partial, true, 'the live-cell index must stay partial on superseded_by IS NULL');
  assert.ok(surface.columns.includes('dedup_key'));
});

test('§1 an absent observations table blocks the outbox instead of inferring an identity', () => {
  const db = new DatabaseSync(':memory:');
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes(CODES.IDENTITY_MISSING));
});

test('§1 a caller may not substitute another identity column', () => {
  const db = freshDb();
  assert.throws(
    () => evaluateOutboxPreflight(pullOnlyInput(db, { identityColumn: 'source_row_ref' })),
    (err) => err.code === CODES.IDENTITY_OVERRIDE && /dedup_key/.test(err.message),
  );
  assert.throws(
    () => evaluateOutboxPreflight(pullOnlyInput(db, { identityColumn: 'subject_ref' })),
    (err) => err.code === CODES.IDENTITY_OVERRIDE,
  );
  // The ruled column is accepted when stated explicitly.
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db, { identityColumn: 'dedup_key' })).ok, true);
});

// ===========================================================================
// §2 — Rider 1: source_row_ref is NOT identity; register M2 stays untouched
// ===========================================================================

test('§2 a live-cell index built over source_row_ref is refused (Rider 1)', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (source_row_ref) WHERE superseded_by IS NULL`);
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  const shape = result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SHAPE);
  assert.ok(shape, 'a source_row_ref-keyed live cell must be an IDENTITY_SHAPE blocker');
  assert.match(shape.detail, /source_row_ref/);
  assert.match(shape.detail, /Rider 1/);
});

test('§2 a composite dedup_key+captured_at live cell is refused (captured_at is an attribute)', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key, captured_at) WHERE superseded_by IS NULL`);
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes(CODES.IDENTITY_SHAPE));
  assert.ok(NON_IDENTITY_COLUMNS.includes('captured_at'));
  assert.ok(NON_IDENTITY_COLUMNS.includes('source_row_ref'));
});

test('§2 a non-partial unique index over dedup_key is refused', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX} ON observations (dedup_key)`);
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  const shape = result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SHAPE);
  assert.match(shape.detail, /partial/);
});

test('§2 every statement the preflight runs reads dedup_key and none reads source_row_ref', () => {
  const db = freshDb();
  const spy = spyDb(db);
  const result = evaluateOutboxPreflight(pullOnlyInput(spy.handle));
  assert.equal(result.ok, true);

  const all = spy.sql.join('\n');
  assert.ok(spy.sql.length > 0, 'the preflight must actually query the database');
  assert.match(all, /observations_live_cell/,
    'the preflight must read the live-cell index that carries dedup_key identity');
  assert.equal(/source_row_ref/.test(all), false,
    'register M2 is UNPINNED: the preflight may never read source_row_ref');

  // The identity read the preflight performs resolves to dedup_key and only it.
  assert.deepEqual(result.identity.indexColumns, ['dedup_key']);
});

test('§2 the publish-candidate identity read selects dedup_key and never source_row_ref', () => {
  const db = freshDb();
  const spy = spyDb(db);
  readPublishCandidateIdentity({
    db: spy.handle,
    settings: meshOff(),
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
  });
  const all = spy.sql.join('\n');
  assert.match(all, /dedup_key/);
  assert.equal(/source_row_ref/.test(all), false);
});

// ===========================================================================
// §3 — the existing sync denylist is preserved without exception
// ===========================================================================

test('§3 the preflight reads the live NEVER_SYNC_TABLES denylist', () => {
  const db = freshDb();
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.deepEqual(result.denylist, Object.keys(NEVER_SYNC_TABLES).sort());
  for (const table of REQUIRED_SYNC_DENYLIST) {
    assert.ok(result.denylist.includes(table), `${table} must stay on the sync denylist`);
  }
});

test('§3 removing any table from the denylist blocks the outbox', () => {
  const db = freshDb();
  const weakened = { ...NEVER_SYNC_TABLES };
  delete weakened.comments;
  const result = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: weakened }));
  assert.equal(result.ok, false);
  const blocker = result.blockers.find((entry) => entry.code === CODES.DENYLIST_WEAKENED);
  assert.ok(blocker);
  assert.match(blocker.detail, /comments/);
  assert.match(blocker.detail, /without exceptions/);
});

test('§3 a trigger on a denylisted table blocks even the admin-writer device', () => {
  const db = freshDb();
  db.exec(`CREATE TRIGGER trg_sync_oplog_comments_ins AFTER INSERT ON comments
           BEGIN SELECT 1; END`);
  for (const input of [pullOnlyInput(db), adminInput(db)]) {
    const result = evaluateOutboxPreflight(input);
    assert.equal(result.ok, false);
    const blocker = result.blockers.find((entry) => entry.code === CODES.DENYLIST_TRIGGER);
    assert.ok(blocker, `denylist trigger must block a ${result.role} device`);
    assert.match(blocker.detail, /comments/);
  }
});

test('§3 the publish-gated tables are absent from the legacy mesh sync allowlist', () => {
  const db = freshDb();
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(codes(result).includes(CODES.GATED_TABLE_ALLOWLISTED), false);
  assert.deepEqual([...PUBLISH_GATED_TABLES], ['observations', 'import_runs', 'subject_tombstones']);
});

// ===========================================================================
// §4 — oplog triggers gated on the designated admin-writer device identity
// ===========================================================================

test('§4 device-role resolution is fail-closed on every unresolved input', () => {
  assert.equal(resolveDeviceRole({}).role, ROLE_PULL_ONLY);
  assert.equal(resolveDeviceRole({ deviceId: ADMIN_DEVICE }).role, ROLE_PULL_ONLY,
    'an absent designation promotes nobody');
  assert.equal(resolveDeviceRole({ deviceId: '  ', adminWriterDeviceId: '  ' }).role, ROLE_PULL_ONLY);
  assert.equal(resolveDeviceRole({ deviceId: CANARY_DEVICE, adminWriterDeviceId: ADMIN_DEVICE }).role, ROLE_PULL_ONLY);
  assert.equal(resolveDeviceRole({ deviceId: ADMIN_DEVICE, adminWriterDeviceId: ADMIN_DEVICE }).role, ROLE_ADMIN_WRITER);
  assert.equal(resolveDeviceRole({ deviceId: ` ${ADMIN_DEVICE} `, adminWriterDeviceId: ADMIN_DEVICE }).role, ROLE_ADMIN_WRITER);
});

test('§4 an observations publish trigger blocks a pull-only device on the publish gate', () => {
  const db = freshDb();
  db.exec(`CREATE TRIGGER trg_sync_oplog_observations_ins AFTER INSERT ON observations
           BEGIN SELECT 1; END`);

  const blocked = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(blocked.ok, false);
  const blocker = blocked.blockers.find((entry) => entry.code === CODES.PUBLISH_TRIGGER);
  assert.ok(blocker);
  assert.match(blocker.detail, /only the designated admin-writer device may publish/);

  // r3: the trigger bears the installer's naming convention but NOT its
  // generated body, so it is not enforceable — it is an adjudication item.
  assert.deepEqual(blocked.offendingTriggers, []);
  assert.deepEqual(blocked.unadjudicatedTriggers.map((t) => t.name), ['trg_sync_oplog_observations_ins']);

  // The admin-writer is past the PUBLISH gate — the publish-trigger blocker is
  // gone — but an unrecognized trigger on a gated table still requires owner
  // adjudication, so the preflight stays refusing there too.
  const onAdmin = evaluateOutboxPreflight(adminInput(db));
  assert.equal(onAdmin.role, ROLE_ADMIN_WRITER);
  assert.equal(codes(onAdmin).includes(CODES.PUBLISH_TRIGGER), false);
  assert.equal(onAdmin.ok, false);
  assert.ok(codes(onAdmin).includes(CODES.UNCLASSIFIED_TRIGGER));
  assert.deepEqual(onAdmin.offendingTriggers, []);

  // With no trigger at all, the admin-writer passes cleanly.
  db.exec('DROP TRIGGER trg_sync_oplog_observations_ins');
  const clean = evaluateOutboxPreflight(adminInput(db));
  assert.equal(clean.ok, true, JSON.stringify(clean.blockers, null, 2));
});

test('§4 a differently-named trigger on a gated table is caught by table, not by name', () => {
  const db = freshDb();
  db.exec(`CREATE TRIGGER anything_at_all AFTER INSERT ON import_runs BEGIN SELECT 1; END`);
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes(CODES.PUBLISH_TRIGGER));
});

test('§4 a pull-only device may never read publish candidates; the admin-writer reads them by dedup_key', () => {
  const db = freshDb();
  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 1, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'csv_export', 'exact', 'row:1', '2026-08-01T00:00:01Z')`)
    .run('obs-csv-1', 'obs1:csv-cell');
  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 1, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'dom_scrape', 'exact', 'row:2', '2026-08-01T00:00:01Z')`)
    .run('obs-scrape-1', 'obs1:scrape-cell');

  assert.throws(
    () => readPublishCandidateIdentity({
      db, settings: meshOff(), deviceId: CANARY_DEVICE, adminWriterDeviceId: ADMIN_DEVICE,
    }),
    (err) => err.code === CODES.NOT_ADMIN_WRITER && /never|only the designated/.test(err.message),
  );

  const rows = readPublishCandidateIdentity({
    db, settings: meshOff(), deviceId: ADMIN_DEVICE, adminWriterDeviceId: ADMIN_DEVICE,
  });
  assert.deepEqual(rows, [{ dedupKey: 'obs1:csv-cell', captureSeq: 1 }],
    'only csv_export/manual observations are publish candidates, identified by dedup_key');
  assert.deepEqual([...CSV_MANUAL_COLLECTOR_KINDS], ['csv_export', 'manual']);
});

// ===========================================================================
// §5 — legacy mesh sync is disabled and stays disabled
// ===========================================================================

test('§5 legacy mesh sync enabled on a pull-only device blocks the outbox', () => {
  const db = freshDb();
  const result = evaluateOutboxPreflight(
    pullOnlyInput(db, { settings: { teamSyncEnabled: true, teamAutoSyncEnabled: true } }),
  );
  assert.equal(result.ok, false);
  const blocker = result.blockers.find((entry) => entry.code === CODES.MESH_ENABLED);
  assert.ok(blocker);
  assert.match(blocker.detail, /teamSyncEnabled/);
  assert.deepEqual(blocker.settingsPatch, { teamSyncEnabled: false, teamAutoSyncEnabled: false });
});

test('§5 ambient auto-sync alone is enough to block', () => {
  const db = freshDb();
  const result = evaluateOutboxPreflight(
    pullOnlyInput(db, { settings: { teamSyncEnabled: false, teamAutoSyncEnabled: true } }),
  );
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes(CODES.MESH_ENABLED));
});

test('§5 assertOutboxPreflight throws the first blocker and carries the full result', () => {
  const db = freshDb();
  assert.throws(
    () => assertOutboxPreflight(pullOnlyInput(db, { settings: { teamSyncEnabled: true } })),
    (err) => err.code === CODES.MESH_ENABLED && err.result && err.result.ok === false,
  );
  assert.equal(assertOutboxPreflight(pullOnlyInput(db)).ok, true);
});

test('§5 enforce drops the generated oplog triggers and returns the mesh-disable patch', () => {
  const db = freshDb();
  // GENUINE installer-generated triggers — the only thing enforcement may drop.
  const installed = installOplogTriggers(db, {
    localPeerId: null,
    tables: ['posts', 'daily_snapshots'],
    preflight: assertOutboxPreflight(adminInput(db)),
  });
  assert.equal(installed.length, 6);

  // Those tables are then treated as denylisted, which is what puts the
  // generated publish surface in enforcement scope.
  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist', daily_snapshots: 'test denylist' };
  const outcome = enforceOutboxPreflight(pullOnlyInput(db, {
    settings: { teamSyncEnabled: true, teamAutoSyncEnabled: true },
    syncDenylist: denylist,
  }));
  assert.equal(outcome.before.ok, false);
  assert.ok(codes(outcome.before).includes(CODES.DENYLIST_TRIGGER));
  assert.deepEqual(outcome.settingsPatch, { teamSyncEnabled: false, teamAutoSyncEnabled: false });
  assert.deepEqual(outcome.droppedTriggers.slice().sort(), installed.slice().sort());
  assert.equal(outcome.after.ok, true, JSON.stringify(outcome.after.blockers, null, 2));

  assert.deepEqual(triggerNames(db), []);
});

test('§5 enforce never disables local collection — the observations table stays writable', () => {
  const db = freshDb();
  enforceOutboxPreflight(pullOnlyInput(db, { settings: { teamSyncEnabled: true } }));
  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 1, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'manual', 'manual', 'row:1', '2026-08-01T00:00:01Z')`)
    .run('obs-local-1', 'obs1:local-cell');
  const count = db.prepare('SELECT COUNT(*) AS n FROM observations').get();
  assert.equal(count.n, 1, 'migration 042 §D: local SQLite stays fully writable on every device');
});

// ===========================================================================
// §6 — no tombstone-transition and no UTC-day bucket assumption
// ===========================================================================

test('§6 the preflight makes no tombstone-transition determination and buckets no day', () => {
  const source = fs.readFileSync(PREFLIGHT_PATH, 'utf8');
  // Tripwire (stated limitation): a literal scan for the day-bucketing and
  // tombstone-transition constructs. It cannot catch a construct assembled at
  // runtime; it is a regression tripwire, not a proof of absence.
  const FORBIDDEN = [
    'strftime(',
    'julianday(',
    "'start of day'",
    'setUTCHours',
    'toISOString().slice',
    'supersedesTombstone',
    'isSuppressedByTombstone',
    'tombstone_at',
  ];
  const hits = FORBIDDEN.filter((needle) => source.includes(needle));
  assert.deepEqual(hits, [],
    'the preflight must not derive a UTC-day bucket or decide a tombstone transition');

  const db = freshDb();
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'tombstoneTransition'), false);
});

test('§6 the preflight derives no dedup_key — it reads the stored column only', () => {
  const source = fs.readFileSync(PREFLIGHT_PATH, 'utf8');
  for (const needle of ['sha256', 'createHash', "'obs1:'", 'F-SEP joiner']) {
    assert.equal(source.includes(needle), false,
      `dedup_key derivation belongs to 2.10's envelope module, not to the preflight (${needle})`);
  }
});

// ===========================================================================
// §7 — ROUND-2 AUDIT CLOSURE
//
// One regression per finding, each built from the auditor's own repro shape.
// §7.1 BLOCKER — readPublishCandidateIdentity bypassed the preflight
// §7.2 BLOCKER — installOplogTriggers was not structurally interposed
// §7.3 HIGH    — the identity-shape check was a substring predicate test
// §7.4 HIGH    — unresolved mesh settings passed as "disabled"
// §7.5 HIGH    — TEMP triggers were invisible to the trigger read
// §7.6 MAJOR   — enforcement dropped triggers it had not classified
// ===========================================================================

// 2026-10-01: migrations 067, 069 and 073 install six LOCAL guard triggers
// (collections nest once, org-scoped files, flag tasks when their event is
// deleted) on 1.7 LOCAL_ONLY tables. Every freshly migrated database has them,
// so "this call installed no trigger" is asserted against that reviewed
// baseline rather than an empty schema. The baseline is pinned by exact name
// AND stored SQL: a same-named trigger with any other body is not baseline and
// shows up in every assertion here. A new migration trigger fails the
// "migration baseline" test below until it is reviewed and listed.
const MIGRATION_GUARD_TRIGGERS = Object.freeze({
  trg_collections_nest_once_ins: 'collections',
  trg_collections_nest_once_upd: 'collections',
  trg_task_meta_event_hard_delete: 'events',
  trg_file_item_details_org_ins: 'file_item_details',
  trg_file_item_details_org_upd: 'file_item_details',
  trg_file_items_artist_ends_org: 'file_items',
});

const BASELINE_TRIGGER_SQL = (() => {
  const db = freshDb();
  const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all();
  db.close();
  return new Map(rows.map((row) => [row.name, row.sql]));
})();

function isBaselineTrigger(name, sql) {
  return Object.hasOwn(MIGRATION_GUARD_TRIGGERS, name) && BASELINE_TRIGGER_SQL.get(name) === sql;
}

function triggerNames(db) {
  return db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name ASC")
    .all().filter((row) => !isBaselineTrigger(row.name, row.sql)).map((row) => row.name);
}

/** readTriggers() output minus the reviewed migration baseline (persistent schema only). */
function nonBaseline(triggers) {
  return triggers.filter((trigger) => !(trigger.origin === 'main' && isBaselineTrigger(trigger.name, trigger.sql)));
}

test('migration baseline: exactly the reviewed local guard triggers, none oplog-shaped, none on a sync table', () => {
  const { classify } = require('../electron/v2/sync/edition-tables');
  const db = freshDb();
  const all = readTriggers(db);
  assert.deepEqual(all.map((trigger) => trigger.name).sort(), Object.keys(MIGRATION_GUARD_TRIGGERS).sort(),
    'a migration added or removed a trigger: review it, then list it in MIGRATION_GUARD_TRIGGERS');
  for (const trigger of all) {
    assert.equal(trigger.origin, 'main', `${trigger.name} must be persistent, never TEMP`);
    assert.equal(trigger.table, MIGRATION_GUARD_TRIGGERS[trigger.name], `${trigger.name} moved tables`);
    assert.equal(trigger.isOplogTrigger, false, `${trigger.name} must not be oplog generator output`);
    assert.equal(classify(trigger.table), 'LOCAL_ONLY', `${trigger.name} sits on a table that travels`);
    assert.ok(!PUBLISH_GATED_TABLES.includes(trigger.table), `${trigger.name} sits on a publish-gated table`);
    assert.ok(!REQUIRED_SYNC_DENYLIST.includes(trigger.table), `${trigger.name} sits on a denylisted table`);
  }
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true, 'the baseline must not block a pull-only device');
  assert.equal(evaluateOutboxPreflight(adminInput(db)).ok, true, 'the baseline must not block the admin-writer');
});

test('migration baseline: a same-named trigger with a different body is not treated as baseline', () => {
  const db = freshDb();
  db.exec('DROP TRIGGER trg_collections_nest_once_ins');
  db.exec('CREATE TRIGGER trg_collections_nest_once_ins AFTER INSERT ON collections BEGIN SELECT 1; END');
  assert.deepEqual(triggerNames(db), ['trg_collections_nest_once_ins']);
  assert.deepEqual(nonBaseline(readTriggers(db)).map((trigger) => trigger.name), ['trg_collections_nest_once_ins']);
});

/**
 * A handle that COUNTS every `exec` (i.e. every DDL/DML statement). Used to
 * prove that a refused installOplogTriggers call executed nothing at all —
 * not `ensureOplogTables`, not a single `CREATE TRIGGER`.
 */
function execCountingDb(db) {
  const state = { execCalls: [] };
  state.handle = {
    prepare: (text) => db.prepare(text),
    exec(text) {
      state.execCalls.push(text);
      return db.exec(text);
    },
  };
  return state;
}

// ---------------------------------------------------------------------------
// §7.1 — the publish-candidate read runs the FULL preflight internally
// ---------------------------------------------------------------------------

/** The auditor's repro db: a readable candidate row and nothing else. */
function candidateOnlyDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE observations (
      id TEXT PRIMARY KEY,
      dedup_key TEXT NOT NULL,
      capture_seq INTEGER NOT NULL,
      collector_kind TEXT NOT NULL,
      superseded_by TEXT,
      synced_at TEXT
    );
  `);
  db.prepare(`INSERT INTO observations (id, dedup_key, capture_seq, collector_kind)
              VALUES (?, ?, ?, ?)`).run('obs-1', 'obs1:csv-cell', 1, 'csv_export');
  return db;
}

test('§7.1 matching device identifiers alone never unlock publish candidates', () => {
  const db = candidateOnlyDb();

  // The row IS there and IS selectable — the refusal below is the preflight's,
  // not an empty table's.
  const raw = db.prepare(`SELECT dedup_key FROM observations
                           WHERE collector_kind IN ('csv_export', 'manual')
                             AND superseded_by IS NULL AND synced_at IS NULL`).all();
  assert.equal(raw.length, 1);
  assert.equal(raw[0].dedup_key, 'obs1:csv-cell');

  assert.throws(
    () => readPublishCandidateIdentity({
      db,
      settings: meshOff(),
      deviceId: ADMIN_DEVICE,
      adminWriterDeviceId: ADMIN_DEVICE,
      syncDenylist: {},
    }),
    (err) => {
      assert.equal(err.code, CODES.CANDIDATE_REFUSED);
      const seen = err.result.blockers.map((blocker) => blocker.code);
      assert.ok(seen.includes(CODES.IDENTITY_SHAPE), 'the live-cell index is absent here');
      assert.ok(seen.includes(CODES.DENYLIST_WEAKENED), 'an empty denylist is a weakened denylist');
      return true;
    },
  );
});

test('§7.1 the publish-candidate read still refuses when only the denylist is weakened', () => {
  const db = freshDb();
  assert.throws(
    () => readPublishCandidateIdentity({
      db, settings: meshOff(), deviceId: ADMIN_DEVICE, adminWriterDeviceId: ADMIN_DEVICE, syncDenylist: {},
    }),
    (err) => err.code === CODES.CANDIDATE_REFUSED,
  );
  // …and passes once the same call is made against an unweakened database.
  assert.deepEqual(
    readPublishCandidateIdentity({ db, settings: meshOff(), deviceId: ADMIN_DEVICE, adminWriterDeviceId: ADMIN_DEVICE }),
    [],
  );
});

// ---------------------------------------------------------------------------
// §7.2 — installOplogTriggers is structurally interposed
// ---------------------------------------------------------------------------

test('§7.2 installOplogTriggers refuses fail-closed without a preflight pass', () => {
  const db = freshDb();
  const spy = execCountingDb(db);
  assert.throws(
    () => installOplogTriggers(spy.handle, { localPeerId: 'peer-a', tables: ['posts'] }),
    (err) => err.code === CODES.PREFLIGHT_REQUIRED,
  );
  assert.deepEqual(spy.execCalls, [],
    'the refusal must land BEFORE ensureOplogTables — not one statement may execute');
  assert.deepEqual(triggerNames(db), [], 'no trigger may be installed by a refused call');
});

test('§7.2 a fabricated or copied preflight pass is rejected', () => {
  const db = freshDb();
  const genuine = assertOutboxPreflight(adminInput(db));

  for (const forged of [
    { ok: true, role: ROLE_ADMIN_WRITER, blockers: [] },
    { ...genuine },
    JSON.parse(JSON.stringify(genuine)),
    true,
    'admin-writer',
  ]) {
    assert.throws(
      () => installOplogTriggers(db, { localPeerId: 'peer-a', tables: ['posts'], preflight: forged }),
      (err) => err.code === CODES.TOKEN_INVALID,
      `a pass must not be constructible: ${typeof forged}`,
    );
  }
  assert.deepEqual(triggerNames(db), []);

  // A pass is bound to the database it was evaluated against.
  const other = freshDb();
  assert.throws(
    () => installOplogTriggers(other, { localPeerId: 'peer-a', tables: ['posts'], preflight: genuine }),
    (err) => err.code === CODES.TOKEN_INVALID,
  );
  assert.deepEqual(triggerNames(other), []);
});

test('§7.2 a pull-only device is refused BEFORE any trigger installs', () => {
  const db = freshDb();
  const spy = execCountingDb(db);
  const pullOnlyPass = assertOutboxPreflight(pullOnlyInput(spy.handle));
  assert.equal(pullOnlyPass.role, ROLE_PULL_ONLY);

  assert.throws(
    () => installOplogTriggers(spy.handle, { localPeerId: 'peer-a', tables: ['posts'], preflight: pullOnlyPass }),
    (err) => err.code === CODES.NOT_ADMIN_WRITER,
  );
  assert.deepEqual(spy.execCalls, [], 'a pull-only device must never gain a publish surface');
  assert.deepEqual(triggerNames(db), []);

  // verifyPreflightPass is the same gate, callable on its own.
  assert.throws(
    () => verifyPreflightPass(pullOnlyPass, { db: spy.handle, requireAdminWriter: true }),
    (err) => err.code === CODES.NOT_ADMIN_WRITER,
  );
  assert.equal(verifyPreflightPass(pullOnlyPass, { db: spy.handle }).role, ROLE_PULL_ONLY);
});

test('§7.2 the designated admin-writer installs triggers behind a real passing preflight', () => {
  const db = freshDb();
  const installed = installOplogTriggers(db, {
    localPeerId: 'peer-a',
    tables: ['posts'],
    preflight: assertOutboxPreflight(adminInput(db)),
  });
  assert.ok(installed.includes(oplogTriggerNameFor('posts', 'insert')));
  assert.ok(triggerNames(db).includes(oplogTriggerNameFor('posts', 'insert')));
});

test('§7.2 the classifier recognizes a trigger only by equality with the generator\'s output', () => {
  const db = freshDb();
  installOplogTriggers(db, {
    localPeerId: 'peer-a',
    tables: ['posts'],
    preflight: assertOutboxPreflight(adminInput(db)),
  });
  const row = db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND name = ?")
    .get(oplogTriggerNameFor('posts', 'insert'));
  assert.ok(row && row.sql, 'the generated trigger body must be readable from sqlite_master');

  // The stored statement EQUALS the generator's output for that table/position.
  assert.equal(
    normalizeTriggerSql(row.sql),
    normalizeTriggerSql(expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: 'peer-a' })),
  );
  const genuine = classifyOplogTrigger({ db, table: row.tbl_name, sql: row.sql, localPeerId: 'peer-a' });
  assert.equal(genuine.isOplogTrigger, true);
  assert.equal(genuine.matchedOp, 'insert');

  // A local audit trigger is not generator output, so it is NOT classified.
  assert.equal(
    classifyOplogTrigger({
      db,
      table: 'observations',
      sql: "CREATE TRIGGER local_audit_trigger AFTER INSERT ON observations BEGIN INSERT INTO local_audit_log (note) VALUES ('x'); END",
    }).isOplogTrigger,
    false,
  );

  // Neither is the SAME body under a different name: a renamed statement is a
  // different statement, and enforcement acts only on exact generator output.
  assert.equal(
    classifyOplogTrigger({
      db,
      table: 'posts',
      sql: row.sql.replace(oplogTriggerNameFor('posts', 'insert'), 'totally_unrelated_name'),
      localPeerId: 'peer-a',
    }).isOplogTrigger,
    false,
  );
});

// ---------------------------------------------------------------------------
// §7.3 — the identity-shape check is structural, not a substring test
// ---------------------------------------------------------------------------

test('§7.3 a BROADENED live-cell predicate is refused (equality, not containment)', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL OR 1=1`);

  const surface = readIdentitySurface(db);
  assert.equal(surface.partial, true, 'sqlite still calls it partial — the flag alone proves nothing');
  assert.equal(surface.predicate, 'superseded_by is null or 1=1');

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  const shape = result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SHAPE);
  assert.ok(shape, 'a broadened predicate must be E_PREFLIGHT_IDENTITY_SHAPE');
  assert.match(shape.detail, /superseded_by is null or 1=1/);
});

test('§7.3 the identity check verifies uniqueness, partiality, columns and ownership structurally', () => {
  const db = freshDb();
  const surface = readIdentitySurface(db);
  assert.equal(surface.indexPresent, true);
  assert.equal(surface.unique, true);
  assert.equal(surface.partial, true);
  assert.equal(surface.predicate, LIVE_CELL_PREDICATE);
  assert.deepEqual(surface.indexColumns, [IDENTITY_COLUMN]);

  // A merely-cosmetic predicate rewrite (case, whitespace, parens) still passes.
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE (   superseded_by   is   null   )`);
  assert.equal(readIdentitySurface(db).predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);

  // A NON-UNIQUE index over the right column and predicate is refused.
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL`);
  const nonUnique = readIdentitySurface(db);
  assert.equal(nonUnique.unique, false);
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  assert.match(
    result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SHAPE).detail,
    /UNIQUE/,
  );
});

test('§7.3 a same-named index on a DIFFERENT table does not satisfy the identity check', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec('CREATE TABLE decoy_cells (dedup_key TEXT, superseded_by TEXT)');
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON decoy_cells (dedup_key) WHERE superseded_by IS NULL`);
  const surface = readIdentitySurface(db);
  assert.equal(surface.indexPresent, false, 'the index must belong to observations');
  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes(CODES.IDENTITY_SHAPE));
});

// ---------------------------------------------------------------------------
// §7.4 — unresolved mesh settings REFUSE; only an explicit false passes
// ---------------------------------------------------------------------------

test('§7.4 omitted mesh settings refuse with a named error instead of passing as disabled', () => {
  const db = freshDb();
  const result = evaluateOutboxPreflight({
    db, deviceId: CANARY_DEVICE, adminWriterDeviceId: ADMIN_DEVICE,
  });
  assert.equal(result.ok, false);
  const blocker = result.blockers.find((entry) => entry.code === CODES.MESH_UNRESOLVED);
  assert.ok(blocker, 'settings omitted entirely must be E_PREFLIGHT_MESH_UNRESOLVED');
  assert.match(blocker.detail, /not supplied/);
  assert.deepEqual(blocker.settingsPatch, { teamSyncEnabled: false, teamAutoSyncEnabled: false });

  assert.throws(
    () => assertOutboxPreflight({ db, deviceId: CANARY_DEVICE, adminWriterDeviceId: ADMIN_DEVICE }),
    (err) => err.code === CODES.MESH_UNRESOLVED,
  );
});

test('§7.4 a missing or non-boolean mesh flag is unresolved, not disabled', () => {
  const db = freshDb();
  assert.deepEqual([...MESH_SETTING_FLAGS], ['teamSyncEnabled', 'teamAutoSyncEnabled']);

  const unresolvedSettings = [
    { teamSyncEnabled: false },
    { teamAutoSyncEnabled: false },
    { teamSyncEnabled: false, teamAutoSyncEnabled: undefined },
    { teamSyncEnabled: false, teamAutoSyncEnabled: null },
    { teamSyncEnabled: 0, teamAutoSyncEnabled: 0 },
    { teamSyncEnabled: 'false', teamAutoSyncEnabled: 'false' },
  ];
  for (const settings of unresolvedSettings) {
    const result = evaluateOutboxPreflight(pullOnlyInput(db, { settings }));
    assert.equal(result.ok, false, `${JSON.stringify(settings)} must not pass`);
    assert.ok(codes(result).includes(CODES.MESH_UNRESOLVED), JSON.stringify(settings));
  }

  // Only the authoritative explicit false passes.
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db, {
    settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
  })).ok, true);
});

test('§7.4 enforce returns the disable patch for an unresolved settings store too', () => {
  const db = freshDb();
  const outcome = enforceOutboxPreflight({
    db, deviceId: CANARY_DEVICE, adminWriterDeviceId: ADMIN_DEVICE,
  });
  assert.equal(outcome.before.ok, false);
  assert.deepEqual(outcome.settingsPatch, { teamSyncEnabled: false, teamAutoSyncEnabled: false });
  assert.equal(outcome.after.ok, true, JSON.stringify(outcome.after.blockers, null, 2));
});

// ---------------------------------------------------------------------------
// §7.5 — TEMP triggers are read and enforced
// ---------------------------------------------------------------------------

test('§7.5 a TEMP trigger on a gated table is seen by the preflight', () => {
  const db = freshDb();
  db.exec(`CREATE TEMP TRIGGER ${oplogTriggerNameFor('observations', 'insert')}
           AFTER INSERT ON observations BEGIN SELECT 1; END`);

  assert.deepEqual(triggerNames(db), [], 'sqlite_master alone cannot see a TEMP trigger');
  const seen = readTriggers(db).find((trigger) => trigger.origin === 'temp');
  assert.ok(seen, 'the preflight must consult sqlite_temp_master as well');
  assert.equal(seen.table, 'observations');

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false);
  const blocker = result.blockers.find((entry) => entry.code === CODES.PUBLISH_TRIGGER);
  assert.ok(blocker, 'a TEMP publish trigger blocks exactly like a persistent one');
  assert.match(blocker.detail, /TEMP/);
});

test('§7.5 enforce drops a classified TEMP oplog trigger', () => {
  const db = freshDb();
  // The generator's own statement, installed into the TEMP schema. Byte
  // normalization folds the CREATE-header variance, so a TEMP copy of a
  // generated trigger is still recognized as generator output.
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  db.exec(generated.replace('CREATE TRIGGER IF NOT EXISTS', 'CREATE TEMP TRIGGER IF NOT EXISTS'));

  const seen = readTriggers(db).find((trigger) => trigger.origin === 'temp');
  assert.ok(seen && seen.isOplogTrigger, 'a TEMP copy of generator output is still generator output');

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, {
    syncDenylist: { ...NEVER_SYNC_TABLES, posts: 'test denylist' },
  }));
  assert.deepEqual(outcome.droppedTriggers, [oplogTriggerNameFor('posts', 'insert')]);
  assert.equal(outcome.after.ok, true, JSON.stringify(outcome.after.blockers, null, 2));
  assert.deepEqual(nonBaseline(readTriggers(db)), []);
});

// ---------------------------------------------------------------------------
// §7.6 — enforcement drops only affirmatively classified oplog triggers
// ---------------------------------------------------------------------------

test('§7.6 an unclassified local audit trigger survives enforce and keeps the preflight red', () => {
  const db = freshDb();
  db.exec('CREATE TABLE local_audit_log (id INTEGER PRIMARY KEY, note TEXT)');
  db.exec(`CREATE TRIGGER local_audit_trigger AFTER INSERT ON observations
           BEGIN INSERT INTO local_audit_log (note) VALUES ('observation recorded'); END`);
  db.exec(`CREATE TRIGGER ${oplogTriggerNameFor('observations', 'update')}
           AFTER UPDATE ON observations BEGIN SELECT 1; END`);

  const before = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(before.ok, false);
  assert.ok(codes(before).includes(CODES.UNCLASSIFIED_TRIGGER));
  // r3: NEITHER is generator output — the second merely wears the installer's
  // naming convention — so neither is enforceable and both are adjudication items.
  assert.deepEqual(before.unadjudicatedTriggers.map((t) => t.name),
    ['local_audit_trigger', oplogTriggerNameFor('observations', 'update')]);
  assert.deepEqual(before.offendingTriggers, []);

  const outcome = enforceOutboxPreflight(pullOnlyInput(db));
  assert.deepEqual(outcome.droppedTriggers, [],
    'nothing but exact generator output may ever be dropped');
  assert.deepEqual(triggerNames(db), ['local_audit_trigger', oplogTriggerNameFor('observations', 'update')],
    'the unrelated local audit trigger must survive enforcement intact');

  assert.equal(outcome.after.ok, false,
    'an unadjudicated trigger on a gated table keeps the preflight refusing');
  const blocker = outcome.after.blockers.find((entry) => entry.code === CODES.UNCLASSIFIED_TRIGGER);
  assert.ok(blocker);
  assert.match(blocker.detail, /adjudication/);
  assert.match(blocker.detail, /local_audit_trigger/);

  // The audit trigger still works: enforcement disabled no local behavior.
  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 1, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'manual', 'manual', 'row:1', '2026-08-01T00:00:01Z')`)
    .run('obs-audit-1', 'obs1:audit-cell');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM local_audit_log').get().n, 1);
});

test('§7.6 an unclassified trigger on a denylisted table also blocks the admin-writer', () => {
  const db = freshDb();
  db.exec('CREATE TABLE local_audit_log (id INTEGER PRIMARY KEY, note TEXT)');
  db.exec(`CREATE TRIGGER comments_audit AFTER INSERT ON comments
           BEGIN INSERT INTO local_audit_log (note) VALUES ('comment'); END`);

  const outcome = enforceOutboxPreflight(adminInput(db));
  assert.deepEqual(outcome.droppedTriggers, []);
  assert.deepEqual(triggerNames(db), ['comments_audit']);
  assert.equal(outcome.after.ok, false);
  assert.ok(codes(outcome.after).includes(CODES.UNCLASSIFIED_TRIGGER));
  assert.ok(codes(outcome.after).includes(CODES.DENYLIST_TRIGGER));
});

// ===========================================================================
// §8 — ROUND-3 AUDIT CLOSURE
//
// The four round-two findings share ONE root cause: caller-controlled inputs
// were read more than once (property-getter TOCTOU), and trigger classification
// was lexical. §8 closes the CLASS, with the auditor's four repros.
//
// §8.1 snapshot-once + a pass that is intent, not authority
// §8.2 snapshot-once on the publish-candidate read
// §8.3 an accessor-backed mesh flag is not a literal false
// §8.4 classification is generator equality, and nothing else
// ===========================================================================

/** A migrated database whose live-cell predicate has been BROADENED to nothing. */
function broadenedDb() {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL OR 1=1`);
  return db;
}

test('§8.1 a db accessor that rebinds between reads can never authorize an install', () => {
  const safe = freshDb();
  const red = broadenedDb();

  let reads = 0;
  const input = {
    settings: meshOff(),
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    get db() {
      reads += 1;
      return reads === 1 ? safe : red;
    },
  };

  const pass = assertOutboxPreflight(input);
  assert.equal(reads, 1, 'every property of the input is read EXACTLY once');
  assert.equal(pass.ok, true);

  // The next read hands out the broadened-index handle. The pass is bound to
  // the handle that was actually evaluated, so it authorizes nothing here.
  const rebound = input.db;
  assert.equal(rebound, red);
  assert.throws(
    () => installOplogTriggers(rebound, { localPeerId: null, tables: ['posts'], preflight: pass }),
    (err) => err.code === CODES.TOKEN_INVALID,
  );
  assert.deepEqual(triggerNames(red), [], 'the rebound handle must gain no publish surface');
});

test('§8.1 a genuine pass authorizes nothing once its own database has gone red', () => {
  const db = freshDb();
  const pass = assertOutboxPreflight(adminInput(db));
  assert.equal(pass.ok, true);

  // The very database the pass was issued for is broadened AFTERWARDS.
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL OR 1=1`);

  assert.throws(
    () => installOplogTriggers(db, { localPeerId: null, tables: ['posts'], preflight: pass }),
    (err) => err.code === CODES.PASS_STALE
      && err.blockerCode === CODES.IDENTITY_SHAPE
      && err.result.ok === false,
  );
  assert.deepEqual(triggerNames(db), [], 'a stale pass must install nothing');

  // The authoritative check is callable on its own and refuses identically.
  assert.throws(
    () => revalidatePreflightPass(pass, { db, requireAdminWriter: true }),
    (err) => err.code === CODES.PASS_STALE,
  );
  // …while provenance alone still "verifies": a pass is intent, not authority.
  assert.equal(verifyPreflightPass(pass, { db, requireAdminWriter: true }).role, ROLE_ADMIN_WRITER);
});

test('§8.2 a db accessor cannot show a clean database to the check and a red one to the query', () => {
  const red = candidateOnlyDb();
  const clean = freshDb();

  // The red handle is read first, is the ONLY handle read, and refuses.
  let redReads = 0;
  assert.throws(
    () => readPublishCandidateIdentity({
      settings: meshOff(),
      deviceId: ADMIN_DEVICE,
      adminWriterDeviceId: ADMIN_DEVICE,
      get db() {
        redReads += 1;
        return redReads === 1 ? red : clean;
      },
    }),
    (err) => err.code === CODES.CANDIDATE_REFUSED && err.result.ok === false,
  );
  assert.equal(redReads, 1);

  // Ordered the other way, the SELECT still runs on the same handle the
  // preflight cleared, so the red row is unreachable either way.
  let cleanReads = 0;
  const rows = readPublishCandidateIdentity({
    settings: meshOff(),
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    get db() {
      cleanReads += 1;
      return cleanReads === 1 ? clean : red;
    },
  });
  assert.equal(cleanReads, 1);
  assert.deepEqual(rows, [], 'the red database\'s candidate row must never be returned');
});

test('§8.3 an accessor-backed mesh flag is unresolved, whatever it would answer', () => {
  const db = freshDb();
  let reads = 0;
  const settings = { teamAutoSyncEnabled: false };
  Object.defineProperty(settings, 'teamSyncEnabled', {
    enumerable: true,
    configurable: true,
    get() {
      reads += 1;
      return reads === 1 ? false : true;
    },
  });

  const result = evaluateOutboxPreflight(pullOnlyInput(db, { settings }));
  assert.equal(result.ok, false);
  const blocker = result.blockers.find((entry) => entry.code === CODES.MESH_UNRESOLVED);
  assert.ok(blocker, 'a getter-backed flag is never an authoritative explicit false');
  assert.match(blocker.detail, /teamSyncEnabled=<accessor>/);
  assert.equal(reads, 0, 'the getter is not invoked at all — it is not a literal value');

  // enforce still names the disable patch, and the disabled snapshot passes.
  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { settings }));
  assert.deepEqual(outcome.settingsPatch, { teamSyncEnabled: false, teamAutoSyncEnabled: false });
  assert.equal(outcome.after.ok, true, JSON.stringify(outcome.after.blockers, null, 2));
  assert.equal(reads, 0);
});

test('§8.4 decoy triggers stay intact and unclassified while generator output is dropped', () => {
  const db = freshDb();
  const installed = installOplogTriggers(db, {
    localPeerId: null,
    tables: ['posts'],
    preflight: assertOutboxPreflight(adminInput(db)),
  });
  assert.ok(installed.includes(oplogTriggerNameFor('posts', 'insert')));
  db.exec(`DROP TRIGGER ${oplogTriggerNameFor('posts', 'update')}`);
  db.exec(`DROP TRIGGER ${oplogTriggerNameFor('posts', 'delete')}`);
  db.exec('CREATE TABLE local_audit_log (id INTEGER PRIMARY KEY, note TEXT)');

  // (a) a body that merely CONTAINS oplog-like text inside a string literal.
  db.exec(`CREATE TRIGGER posts_literal_decoy AFTER INSERT ON posts
           BEGIN INSERT INTO local_audit_log (note)
             VALUES ('INSERT INTO sync_oplog (table_name, natural_key, op) -- not an oplog write'); END`);
  // (b) the installer's exact naming convention over an arbitrary body.
  db.exec(`CREATE TRIGGER ${oplogTriggerNameFor('posts', 'update')} AFTER UPDATE ON posts
           BEGIN INSERT INTO local_audit_log (note) VALUES ('impostor'); END`);

  const decoys = ['posts_literal_decoy', oplogTriggerNameFor('posts', 'update')].sort();
  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };

  const before = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(before.offendingTriggers, [oplogTriggerNameFor('posts', 'insert')],
    'only exact generator output is enforceable');
  assert.deepEqual(before.unadjudicatedTriggers.map((t) => t.name).sort(), decoys);

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [oplogTriggerNameFor('posts', 'insert')]);
  assert.deepEqual(triggerNames(db).sort(), decoys,
    'neither decoy may be dropped: they require owner adjudication');
  assert.equal(outcome.after.ok, false);
  assert.ok(codes(outcome.after).includes(CODES.UNCLASSIFIED_TRIGGER));
});

// ===========================================================================
// §9 — ROUND-3 AMENDMENT CLOSURE
//
// Three director-confirmed defects in the round-three candidate. Each is a
// mutation window that survived §8's snapshot-once discipline.
//
// §9.1 the pass RECORD itself was mutable — a holder could re-point the
//      snapshot or the handle binding between verification and revalidation
// §9.2 a caller-supplied array was captured BY REFERENCE, so element accessors
//      could run after revalidation and before CREATE TRIGGER
// §9.3 normalization reached INSIDE string literals, conflating two triggers
//      that write different data — and classification authorizes dropping
// ===========================================================================

// ---------------------------------------------------------------------------
// §9.1 — the pass record and its snapshot are frozen
// ---------------------------------------------------------------------------

test('§9.1 a pass record cannot be re-pointed at another snapshot or another handle', () => {
  const db = freshDb();
  const other = freshDb();
  const otherPass = assertOutboxPreflight(adminInput(other));
  const otherMeta = verifyPreflightPass(otherPass, { db: other });

  const pass = assertOutboxPreflight(adminInput(db));
  const meta = verifyPreflightPass(pass, { db });
  assert.equal(Object.isFrozen(meta), true, 'the registry record must be frozen at issue time');
  assert.equal(Object.isFrozen(meta.snapshot), true, 'the snapshot must be frozen when the assertion takes it');
  assert.equal(Object.isFrozen(meta.snapshot.denylist), true,
    'every nested structure the snapshot carries must be frozen too');
  assert.equal(Object.isFrozen(meta.snapshot.mesh), true);
  assert.equal(Object.isFrozen(meta.snapshot.mesh.flags), true);

  // Both attempted subversions throw here: this file is strict mode.
  assert.throws(() => { meta.snapshot = otherMeta.snapshot; }, TypeError);
  assert.throws(() => { meta.db = other; }, TypeError);
  assert.throws(() => { meta.role = ROLE_ADMIN_WRITER; }, TypeError);
  // …and the snapshot's own fields are equally inert.
  assert.throws(() => { meta.snapshot.db = other; }, TypeError);
  assert.throws(() => { meta.snapshot.denylist.push('comments'); }, TypeError);

  // Nothing moved: revalidation still evaluates the ORIGINAL snapshot, on the
  // original handle, and still refuses a handle it was not issued for.
  assert.equal(meta.db, db);
  assert.equal(meta.snapshot.db, db);
  const revalidated = revalidatePreflightPass(pass, { db, requireAdminWriter: true });
  assert.equal(revalidated.db, db);
  assert.equal(revalidated.result.ok, true);
  assert.equal(Object.isFrozen(revalidated), true);
  assert.throws(
    () => verifyPreflightPass(pass, { db: other }),
    (err) => err.code === CODES.TOKEN_INVALID,
  );

  // The original snapshot is still the one that decides: break the ORIGINAL
  // database and revalidation goes stale, proving no other snapshot took over.
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL OR 1=1`);
  assert.throws(
    () => revalidatePreflightPass(pass, { db, requireAdminWriter: true }),
    (err) => err.code === CODES.PASS_STALE && err.blockerCode === CODES.IDENTITY_SHAPE,
  );
  // The untouched other database's pass is unaffected — the records are separate.
  assert.equal(revalidatePreflightPass(otherPass, { db: other }).result.ok, true);
});

// ---------------------------------------------------------------------------
// §9.2 — caller-supplied arrays are materialized at snapshot time
// ---------------------------------------------------------------------------

test('§9.2 a tables array with an element accessor fires it once, at snapshot time', () => {
  const db = freshDb();
  let getterCalls = 0;
  const tables = ['placeholder'];
  Object.defineProperty(tables, 0, {
    enumerable: true,
    configurable: true,
    get() {
      getterCalls += 1;
      // Mutation attempted from INSIDE the accessor: the widest window there is.
      tables.push('daily_snapshots');
      return 'posts';
    },
  });

  const installed = installOplogTriggers(db, {
    localPeerId: 'peer-a',
    tables,
    preflight: assertOutboxPreflight(adminInput(db)),
  });

  assert.equal(getterCalls, 1, 'the element accessor must run at most once, at snapshot time');
  assert.deepEqual(installed.slice().sort(), [
    oplogTriggerNameFor('posts', 'delete'),
    oplogTriggerNameFor('posts', 'insert'),
    oplogTriggerNameFor('posts', 'update'),
  ].sort(), 'only the materialized element may select a table');
  assert.equal(
    triggerNames(db).some((name) => name.includes('daily_snapshots')),
    false,
    'an array grown during the call must not widen the installed publish surface',
  );
});

test('§9.2 mutating the caller array after the call starts changes nothing', () => {
  const db = freshDb();
  const tables = ['posts'];
  const pass = assertOutboxPreflight(adminInput(db));
  const installed = installOplogTriggers(db, { localPeerId: null, tables, preflight: pass });

  // The array is mutated AFTER the call; the frozen copy is what was used.
  tables.length = 0;
  tables.push('daily_snapshots', 'comments');
  assert.deepEqual(installed.slice().sort(), [
    oplogTriggerNameFor('posts', 'delete'),
    oplogTriggerNameFor('posts', 'insert'),
    oplogTriggerNameFor('posts', 'update'),
  ].sort());
  assert.deepEqual(
    triggerNames(db).filter((name) => !name.startsWith('trg_sync_oplog_posts_')),
    [],
    'no trigger outside the materialized table list may exist',
  );
});

// ---------------------------------------------------------------------------
// §9.3 — normalization preserves string literals byte-exact
// ---------------------------------------------------------------------------

test('§9.3 a case difference INSIDE a string literal is not installer-generated output', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: 'peer-a' });
  assert.ok(generated.includes("'posts'"), 'the generated body carries the table name as a literal');

  // ONE character of case, INSIDE a single-quoted literal: the trigger writes a
  // different table_name value into sync_oplog than the generator's does.
  const tampered = generated.replace("'posts'", "'Posts'");
  assert.notEqual(tampered, generated);
  assert.notEqual(normalizeTriggerSql(tampered), normalizeTriggerSql(generated),
    'normalization must not fold case inside a quoted literal');
  assert.equal(
    classifyOplogTrigger({ db, table: 'posts', sql: tampered, localPeerId: 'peer-a' }).isOplogTrigger,
    false,
    'a literal-tampered trigger is UNCLASSIFIED and may never be dropped',
  );

  // The genuine generated statement still classifies, and case/whitespace
  // OUTSIDE literals is still folded.
  assert.equal(
    classifyOplogTrigger({ db, table: 'posts', sql: generated, localPeerId: 'peer-a' }).isOplogTrigger,
    true,
  );
  assert.equal(
    classifyOplogTrigger({
      db,
      table: 'posts',
      sql: generated.replace(/AFTER INSERT/i, 'after    insert'),
      localPeerId: 'peer-a',
    }).isOplogTrigger,
    true,
    'outside literals, case and whitespace remain normalized away',
  );

  // Doubled-quote escapes are literal content, not literal boundaries.
  assert.equal(
    normalizeTriggerSql("SELECT 'A''B' FROM T"),
    normalizeTriggerSql("select   'A''B'   from t"),
  );
  assert.notEqual(
    normalizeTriggerSql("SELECT 'A''B' FROM T"),
    normalizeTriggerSql("SELECT 'a''b' FROM T"),
  );
});

test('§9.3 a literal-tampered trigger survives enforcement as an adjudication blocker', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  db.exec(generated.replace("'posts'", "'Posts'"));

  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };
  const before = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.equal(before.ok, false);
  assert.deepEqual(before.offendingTriggers, [], 'a literal-tampered trigger is not enforceable');
  assert.deepEqual(before.unadjudicatedTriggers.map((t) => t.name), [oplogTriggerNameFor('posts', 'insert')]);
  assert.ok(codes(before).includes(CODES.UNCLASSIFIED_TRIGGER));

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, []);
  assert.deepEqual(triggerNames(db), [oplogTriggerNameFor('posts', 'insert')],
    'it must be left intact for owner adjudication');
  assert.equal(outcome.after.ok, false);
});

// ===========================================================================
// §10 — S2-P9-A1-F1 FOLLOW-UP CLOSURE
//
// Four director-reproduced findings from the frozen-at-cap final round (ledger
// "S2-P9 A.1 final-round verdict: REVISE at cap; unit FROZEN; follow-up
// dispatched (2026-08-03)"), each closed structurally rather than by
// pattern-patching the reported case:
//
// §10.1 CONTENT/HIGH  — a trailing SQL comment could spell a fake predicate,
//        letting `lastIndexOf(' where ')` extract the comment's text instead
//        of the index's ACTUAL (tautological) predicate
// §10.2 CONTENT/HIGH  — unqualified pragma reads resolved against a same-named
//        TEMP shadow table while the `sqlite_master` read stayed pinned to
//        main, letting a TEMP index lend its uniqueness/partiality/columns to
//        an unrelated main-schema index
// §10.3 CHECKER/MAJOR — the trigger normalizer stripped quote bytes instead of
//        decoding SQL identifier-quoting escapes, so a doubled-quote-escaped
//        identifier and a differently-quoted distinct identifier normalized
//        equal and could classify as (and be dropped as) generator output
// §10.4 HYGIENE/MINOR — deep-freezing the snapshot reached a caller-owned
//        object retained by reference inside a mesh-flag value, irreversibly
//        freezing it from a read-only evaluation
// ===========================================================================

// ---------------------------------------------------------------------------
// §10.1 — a commented-out tautology cannot pass identity verification
// ---------------------------------------------------------------------------

test('§10.1 a trailing comment spelling the ruled predicate does not disguise a tautological one', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  // The index's REAL predicate is the tautology `1=1` — it enforces no
  // live-cell uniqueness at all. A trailing line comment spells the exact
  // ruled predicate text, which a comment-blind `lastIndexOf(' where ')`
  // would extract as though it were the enforced predicate.
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE 1=1 -- WHERE superseded_by IS NULL`);

  const surface = readIdentitySurface(db);
  assert.equal(surface.predicate, '1=1',
    'the extracted predicate must be the ACTUAL where-clause, never text from a trailing comment');
  assert.notEqual(surface.predicate, LIVE_CELL_PREDICATE);

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false, 'a commented-out tautology must never pass identity verification');
  const shape = result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SHAPE);
  assert.ok(shape, 'the tautological predicate must be an IDENTITY_SHAPE blocker');
  assert.match(shape.detail, /1=1/);
});

test('§10.1 a block comment hiding the real predicate is also stripped before extraction', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE 1=1 /* WHERE superseded_by IS NULL */`);
  const surface = readIdentitySurface(db);
  assert.equal(surface.predicate, '1=1');
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, false);
});

test('§10.1 a genuine, uncommented predicate still passes cleanly', () => {
  const db = freshDb();
  assert.equal(readIdentitySurface(db).predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

// ---------------------------------------------------------------------------
// §10.2 — a same-named TEMP shadow table is refused, not trusted
// ---------------------------------------------------------------------------

test('§10.2 a same-named TEMP shadow with a unique partial index cannot lend its shape to a non-unique main index', () => {
  const db = freshDb();
  // The MAIN index is broken: non-unique, non-partial.
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE INDEX ${LIVE_CELL_INDEX} ON observations (dedup_key)`);
  // A same-named TEMP table shadows `observations`, carrying a GENUINELY
  // unique, partial, correctly-column-scoped index of the same index name.
  // Unqualified pragma reads resolve against this TEMP table FIRST.
  db.exec('CREATE TEMP TABLE observations (dedup_key TEXT, superseded_by TEXT)');
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL`);

  const surface = readIdentitySurface(db);
  assert.equal(surface.schemaShadowed, true, 'the TEMP shadow must be detected');
  // The read must NOT report the TEMP index's uniqueness/partiality/columns —
  // a shadowed read is refused outright rather than answering from either
  // schema.
  assert.equal(surface.unique, false);
  assert.equal(surface.partial, false);
  assert.deepEqual(surface.indexColumns, []);

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false, 'a TEMP shadow of observations must refuse the outbox, not authorize it');
  const shadowed = result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SCHEMA_SHADOWED);
  assert.ok(shadowed, 'the schema-shadow condition must be its own named blocker');
  assert.match(shadowed.detail, /TEMP/);
});

test('§10.2 every identity pragma read is pinned to the main schema explicitly', () => {
  const db = freshDb();
  const spy = spyDb(db);
  const result = evaluateOutboxPreflight(pullOnlyInput(spy.handle));
  assert.equal(result.ok, true);
  const pragmaCalls = spy.sql.filter((sql) => /pragma_(table_info|index_list|index_info)/i.test(sql));
  assert.ok(pragmaCalls.length > 0, 'the preflight must actually call the identity pragmas');
  for (const sql of pragmaCalls) {
    assert.match(sql, /'main'/, `every identity pragma call must be schema-pinned to main: ${sql}`);
  }
});

test('§10.2 no TEMP shadow present, no shadow blocker — the resting state still passes', () => {
  const db = freshDb();
  assert.equal(readIdentitySurface(db).schemaShadowed, false);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

// ---------------------------------------------------------------------------
// §10.3 — identifier-robust trigger normalization
// ---------------------------------------------------------------------------

test('§10.3 a doubled-quote-escaped identifier does not normalize equal to a distinct bare identifier', () => {
  // Generator output for a real trigger name, double-quoted per `qIdent`.
  const generated = `CREATE TRIGGER IF NOT EXISTS "trg_sync_oplog_posts_ins" AFTER INSERT ON "posts" BEGIN SELECT 1; END;`;
  // A DIFFERENT identifier — it embeds a literal double-quote character via
  // SQL's doubled-quote escape, so its real spelling is
  // `trg_sync_oplog_posts_ins"x`, not `trg_sync_oplog_posts_insx`.
  const distinct = `CREATE TRIGGER IF NOT EXISTS "trg_sync_oplog_posts_ins""x" AFTER INSERT ON "posts" BEGIN SELECT 1; END;`;

  assert.notEqual(
    normalizeTriggerSql(generated),
    normalizeTriggerSql(distinct),
    'a quote-doubling escape must be DECODED, not stripped, so two different identifiers stay different',
  );
});

test('§10.3 a decoy trigger using an identifier-escape distinct from the generator survives enforcement', () => {
  const db = freshDb();
  const installed = installOplogTriggers(db, {
    localPeerId: null,
    tables: ['posts'],
    preflight: assertOutboxPreflight(adminInput(db)),
  });
  assert.ok(installed.includes(oplogTriggerNameFor('posts', 'insert')));
  // Isolate to a single genuine trigger — the point under test is ins-vs-decoy.
  db.exec(`DROP TRIGGER ${oplogTriggerNameFor('posts', 'update')}`);
  db.exec(`DROP TRIGGER ${oplogTriggerNameFor('posts', 'delete')}`);

  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  // Replace the quoted trigger-name identifier with one that embeds a
  // doubled-quote escape (`""` decodes to one literal `"`) immediately after
  // the installer's own name — a DIFFERENT identifier from what the
  // installer generates. Source-text spelling carries TWO quote bytes;
  // the DECODED identifier SQLite actually stores carries ONE.
  const decodedDecoyName = `${oplogTriggerNameFor('posts', 'insert')}"x`;
  const decoySql = generated.replace(
    `"${oplogTriggerNameFor('posts', 'insert')}"`,
    `"${oplogTriggerNameFor('posts', 'insert')}""x"`,
  );
  assert.notEqual(decoySql, generated);
  db.exec(decoySql);

  const storedRow = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name != ?")
    .all(oplogTriggerNameFor('posts', 'insert')).find((row) => !isBaselineTrigger(row.name, row.sql));
  assert.equal(storedRow.name, decodedDecoyName,
    'sqlite itself must decode the doubled-quote escape into one literal quote character');

  const decoyClassification = classifyOplogTrigger({
    db, table: 'posts', sql: decoySql, localPeerId: null,
  });
  assert.equal(decoyClassification.isOplogTrigger, false,
    'a distinct, escape-quoted identifier must never classify as generator output');

  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };
  const before = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(before.offendingTriggers, [oplogTriggerNameFor('posts', 'insert')],
    'only the genuine generator-output trigger is enforceable');
  assert.ok(
    before.unadjudicatedTriggers.some((t) => t.name === decodedDecoyName),
    'the distinct-identifier decoy must be reported for adjudication, not silently matched',
  );

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [oplogTriggerNameFor('posts', 'insert')],
    'the decoy must never be dropped alongside the genuine trigger');
  assert.deepEqual(triggerNames(db), [decodedDecoyName],
    'the distinct-identifier decoy must survive enforcement intact for owner adjudication');
});

test('§10.3 an unterminated quoted identifier is ambiguous and fails closed to unclassified', () => {
  const malformed = 'CREATE TRIGGER IF NOT EXISTS "trg_sync_oplog_posts_ins AFTER INSERT ON "posts" BEGIN SELECT 1; END;';
  assert.equal(normalizeTriggerSql(malformed), null,
    'an unterminated quoted identifier must normalize to null, never to a value that could equal generator output');

  const db = freshDb();
  const classification = classifyOplogTrigger({ db, table: 'posts', sql: malformed, localPeerId: null });
  assert.equal(classification.isOplogTrigger, false,
    'ambiguous input must fail closed: never classified, never a drop target');
});

test('§10.3 quoted identifiers still normalize equal to their bare-identifier spelling (no behavior regression)', () => {
  const bare = 'CREATE TRIGGER IF NOT EXISTS trg_x AFTER INSERT ON posts BEGIN SELECT 1; END;';
  const doubleQuoted = 'CREATE TRIGGER IF NOT EXISTS "trg_x" AFTER INSERT ON "posts" BEGIN SELECT 1; END;';
  const backtickQuoted = 'CREATE TRIGGER IF NOT EXISTS `trg_x` AFTER INSERT ON `posts` BEGIN SELECT 1; END;';
  const bracketQuoted = 'CREATE TRIGGER IF NOT EXISTS [trg_x] AFTER INSERT ON [posts] BEGIN SELECT 1; END;';
  const normalizedBare = normalizeTriggerSql(bare);
  assert.equal(normalizeTriggerSql(doubleQuoted), normalizedBare);
  assert.equal(normalizeTriggerSql(backtickQuoted), normalizedBare);
  assert.equal(normalizeTriggerSql(bracketQuoted), normalizedBare);
});

// ---------------------------------------------------------------------------
// §10.4 — snapshot freezing never reaches a caller-owned object
// ---------------------------------------------------------------------------

test('§10.4 a non-primitive mesh-flag value is never frozen by a read-only evaluation', () => {
  const db = freshDb();
  const callerOwned = { note: 'the caller still owns this and must be free to mutate it' };
  const settings = { teamSyncEnabled: callerOwned, teamAutoSyncEnabled: false };

  const result = evaluateOutboxPreflight(pullOnlyInput(db, { settings }));
  assert.equal(result.ok, false, 'a non-boolean flag value is unresolved, not disabled');
  assert.ok(codes(result).includes(CODES.MESH_UNRESOLVED));

  assert.equal(Object.isFrozen(callerOwned), false,
    'a read-only preflight evaluation must never freeze an object the caller owns');
  callerOwned.note = 'mutated after evaluation';
  assert.equal(callerOwned.note, 'mutated after evaluation',
    'the caller must still be able to mutate its own object after the evaluation returns');
});

test('§10.4 the same non-primitive mesh-flag value is left unfrozen through assertOutboxPreflight and enforceOutboxPreflight', () => {
  const db = freshDb();
  const callerOwned = [1, 2, 3];
  const settings = { teamSyncEnabled: false, teamAutoSyncEnabled: callerOwned };

  assert.throws(
    () => assertOutboxPreflight(pullOnlyInput(db, { settings })),
    (err) => err.code === CODES.MESH_UNRESOLVED,
  );
  assert.equal(Object.isFrozen(callerOwned), false);

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { settings }));
  assert.equal(outcome.after.ok, true, JSON.stringify(outcome.after.blockers, null, 2));
  assert.equal(Object.isFrozen(callerOwned), false,
    'enforcement — which internally re-evaluates a mesh-disabled snapshot — must not freeze the caller array either');
  callerOwned.push(4);
  assert.deepEqual(callerOwned, [1, 2, 3, 4]);
});

// ===========================================================================
// §11 — S2-P9-A1-F1 ROUND-TWO CLOSURE
//
// Three director-reproduced findings from the round-one Codex audit of this
// same follow-up unit (ledger "S2-P9-A1-F1 round-one verdict: REVISE, three
// findings; round two dispatched (2026-08-03)"), each closed STRUCTURALLY —
// against the folding set SQLite's own identifier rules define, not by
// patching the reported case:
//
// §11.1 CONTENT/HIGH — a quoted column name whose CONTENT spells a where-
//        clause disguised an always-false predicate, because predicate
//        extraction still searched TEXT after quote bytes were stripped
//        rather than TOKEN STRUCTURE that treats a quoted identifier's
//        content as opaque
// §11.2 CONTENT/HIGH — temporary-shadow catalog-name comparison was exact-
//        case while SQLite resolves unqualified table names case-
//        insensitively, so a case-variant TEMP shadow went undetected
// §11.3 CHECKER/MAJOR — trigger normalization discarded token boundaries, so
//        a dotted reference spelled as one quoted identifier normalized
//        equal to the generator's genuine two-token alias.column spelling
// ===========================================================================

// ---------------------------------------------------------------------------
// §11.1 — quoted-identifier content can never satisfy where-extraction
// ---------------------------------------------------------------------------

test('§11.1 a quoted column whose content spells a fake WHERE clause cannot disguise a tautological predicate', () => {
  const db = freshDb();
  // A real column, quoted, whose NAME happens to spell a fake where-clause.
  db.exec('ALTER TABLE observations ADD COLUMN " WHERE superseded_by IS NULL" INTEGER');
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  // The index's REAL predicate is the tautology `0=1 AND <that column>` — it
  // enforces no live-cell uniqueness at all. A textual `lastIndexOf(' where
  // ')` search over quote-stripped text would land INSIDE the quoted
  // identifier's content and extract the disguised text as though it were
  // the enforced predicate.
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE 0=1 AND " WHERE superseded_by IS NULL"`);

  const surface = readIdentitySurface(db);
  assert.notEqual(surface.predicate, LIVE_CELL_PREDICATE,
    'the disguised text inside the quoted identifier must never be read as the enforced predicate');
  assert.match(surface.predicate, /0=1/,
    'the extracted predicate must include the ACTUAL tautological condition');

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false, 'a tautology disguised by a quoted identifier must never pass identity verification');
  const shape = result.blockers.find((blocker) => blocker.code === CODES.IDENTITY_SHAPE);
  assert.ok(shape, 'the disguised tautological predicate must be an IDENTITY_SHAPE blocker');
});

test('§11.1 a where-word embedded inside a quoted identifier elsewhere in the statement is also inert', () => {
  const db = freshDb();
  db.exec('ALTER TABLE observations ADD COLUMN "col_where_lookalike" INTEGER');
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by IS NULL AND "col_where_lookalike" IS NULL`);
  const surface = readIdentitySurface(db);
  // The genuine WHERE keyword is found correctly; the quoted identifier's
  // "where"-containing NAME never registers as a second occurrence because
  // it is scanned only as opaque identifier content, never as text.
  assert.match(surface.predicate, /superseded_by is null/);
});

test('§11.1 a genuine, unquoted predicate still passes cleanly (no behavior regression)', () => {
  const db = freshDb();
  assert.equal(readIdentitySurface(db).predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

// ---------------------------------------------------------------------------
// §11.2 — a case-variant TEMP shadow table is refused, not missed
// ---------------------------------------------------------------------------

test('§11.2 a case-variant TEMP shadow table (Observations vs observations) is detected and refused', () => {
  const db = freshDb();
  // A TEMP table whose name differs from `observations` ONLY by case. SQLite
  // itself resolves an unqualified `observations` reference to this table
  // first (temp-shadows-main, case-insensitively) — an exact-case comparison
  // would miss it entirely.
  db.exec('CREATE TEMP TABLE Observations (dedup_key TEXT, capture_seq INTEGER, collector_kind TEXT, superseded_by TEXT, synced_at TEXT)');
  db.exec("INSERT INTO Observations VALUES ('temp-fake', 777, 'manual', NULL, NULL)");

  const surface = readIdentitySurface(db);
  assert.equal(surface.schemaShadowed, true,
    'a case-variant TEMP shadow must be detected exactly like a same-case one');

  const result = evaluateOutboxPreflight(adminInput(db));
  assert.equal(result.ok, false, 'a case-variant TEMP shadow must refuse the outbox, not authorize it');
  assert.ok(codes(result).includes(CODES.IDENTITY_SCHEMA_SHADOWED));

  assert.throws(
    () => readPublishCandidateIdentity(adminInput(db)),
    (err) => err.code === CODES.CANDIDATE_REFUSED && err.blockerCode === CODES.IDENTITY_SCHEMA_SHADOWED,
    'no publish candidate may ever be read from a database with an undetected case-variant shadow',
  );
});

test('§11.2 no TEMP shadow of any case still passes cleanly (no behavior regression)', () => {
  const db = freshDb();
  assert.equal(readIdentitySurface(db).schemaShadowed, false);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

// ---------------------------------------------------------------------------
// §11.3 — token-boundary-preserving trigger normalization
// ---------------------------------------------------------------------------

test('§11.3 a dotted alias.column reference does not normalize equal to one quoted identifier spelling the same text', () => {
  const twoTokens = `CREATE TRIGGER IF NOT EXISTS "trg_x" AFTER INSERT ON "posts" BEGIN SELECT COALESCE(NEW."account_id", ''); END;`;
  // The SAME text, but `NEW.account_id` is now ONE quoted identifier rather
  // than a bare alias reference followed by a distinct quoted column.
  const oneToken = `CREATE TRIGGER IF NOT EXISTS "trg_x" AFTER INSERT ON "posts" BEGIN SELECT COALESCE("NEW.account_id", ''); END;`;
  assert.notEqual(twoTokens, oneToken, 'the two source statements must be textually distinct to begin with');
  assert.notEqual(
    normalizeTriggerSql(twoTokens),
    normalizeTriggerSql(oneToken),
    'a genuine two-token alias.column reference must never normalize equal to a single quoted identifier spelling the same characters',
  );
});

test('§11.3 a tampered single-token spelling of a generated column reference is never classified as generator output', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  const tampered = generated.replace('NEW."account_id"', '"NEW.account_id"');
  assert.notEqual(tampered, generated, 'the fixture must actually differ from the genuine generator output');
  db.exec(tampered);

  const classification = classifyOplogTrigger({ db, table: 'posts', sql: tampered, localPeerId: null });
  assert.equal(classification.isOplogTrigger, false,
    'a tampered single-token spelling of a dotted reference must never classify as generator output');

  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };
  const before = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(before.offendingTriggers, [],
    'the tampered trigger must never be affirmatively classified as enforceable');
  assert.ok(
    before.unadjudicatedTriggers.some((t) => t.name === oplogTriggerNameFor('posts', 'insert')),
    'the tampered trigger must be reported for owner adjudication instead',
  );

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [],
    'enforcement must never drop a trigger it could not affirmatively classify');
  assert.deepEqual(triggerNames(db), [oplogTriggerNameFor('posts', 'insert')],
    'the tampered trigger must survive enforcement intact for owner adjudication, not be destroyed');
});

test('§11.3 the genuine generator output for posts still classifies and enforces correctly (no behavior regression)', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  db.exec(generated);
  const classification = classifyOplogTrigger({ db, table: 'posts', sql: generated, localPeerId: null });
  assert.equal(classification.isOplogTrigger, true);

  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };
  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [oplogTriggerNameFor('posts', 'insert')]);
  assert.deepEqual(triggerNames(db), []);
});

// ---------------------------------------------------------------------------
// §12 — S2-P9-A1-F1 final-round (r3) closure: token-sequence predicate
// equality, and ASCII-confined case folding in both modules
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// §12.1 — the ruled predicate is a token STRUCTURE, not text a quoted
// identifier can spell its way into
// ---------------------------------------------------------------------------

test('§12.1 a live-cell predicate that is ENTIRELY one quoted identifier spelling the ruled words is refused', () => {
  const db = freshDb();
  // A real, quoted column whose NAME is itself the ruled predicate's exact
  // text. The prior check folded every token — `ident` included — into one
  // string before comparing, so this single identifier compared EQUAL to
  // the three-word bare-word ruled predicate despite enforcing nothing.
  db.exec('ALTER TABLE observations ADD COLUMN "superseded_by is null" INTEGER NOT NULL DEFAULT 0');
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE ("superseded_by is null")`);

  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, false,
    'a single quoted identifier can never structurally equal the ruled multi-token predicate');

  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 1, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'csv_export', 'exact', 'row:1', '2026-08-01T00:00:01Z')`)
    .run('obs-dup-1', 'dup');
  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 2, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'csv_export', 'exact', 'row:2', '2026-08-01T00:00:01Z')`)
    .run('obs-dup-2', 'dup');
  const liveRows = db.prepare(
    'SELECT count(*) AS n FROM observations WHERE dedup_key = ? AND superseded_by IS NULL',
  ).get('dup').n;
  assert.equal(liveRows, 2,
    'the disguised index must actually fail to enforce live-cell uniqueness underneath the check');

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false,
    'the identity-shape blocker must fire instead of a textual coincidence passing as identity verification');
  assert.ok(codes(result).includes(CODES.IDENTITY_SHAPE));
});

test('§12.1 a genuine, unquoted predicate still structurally matches the ruled predicate (no behavior regression)', () => {
  const db = freshDb();
  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, true);
  assert.equal(surface.predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

// ---------------------------------------------------------------------------
// §12.2 — case folding is confined to the ASCII range SQLite itself folds
// ---------------------------------------------------------------------------

// The Kelvin sign, U+212A — spelled with an explicit escape so the source
// bytes are unambiguous and this test can never silently degrade to the
// ASCII look-alike `K` (U+004B) it is testing against.
const KELVIN_SIGN = '\u212A';

test('§12.2 the Kelvin sign is a genuinely distinct code point from ASCII K, not a paste artifact', () => {
  assert.equal(KELVIN_SIGN.codePointAt(0), 0x212a);
  assert.notEqual(KELVIN_SIGN, 'K');
  assert.notEqual(KELVIN_SIGN, 'k');
});

test('§12.2 a trigger identifier spelled with the Kelvin sign never normalizes equal to its ASCII-k spelling', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  // `platform_key` -> `platform_${KELVIN_SIGN}ey`, a byte-for-byte distinct
  // identifier under SQLite's own ASCII-only identifier folding, but one
  // `String.prototype.toLowerCase()` folds down to ASCII `k`.
  const tampered = generated.replaceAll('platform_key', `platform_${KELVIN_SIGN}ey`);
  assert.notEqual(tampered, generated, 'the fixture must actually differ from the genuine generator output');
  assert.ok(tampered.includes(KELVIN_SIGN), 'the fixture must carry the Kelvin sign code point, not a look-alike');
  db.exec(tampered);

  assert.notEqual(
    normalizeTriggerSql(tampered),
    normalizeTriggerSql(generated),
    'ASCII-confined folding must leave the Kelvin sign distinct from ASCII k, so the two never normalize equal',
  );

  const classification = classifyOplogTrigger({ db, table: 'posts', sql: tampered, localPeerId: null });
  assert.equal(classification.isOplogTrigger, false,
    'a Kelvin-sign-bearing identifier must never classify as the generator\'s ASCII-k output');

  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };
  const before = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(before.offendingTriggers, [],
    'the Kelvin-sign trigger must never be affirmatively classified as enforceable');
  assert.ok(
    before.unadjudicatedTriggers.some((t) => t.name === oplogTriggerNameFor('posts', 'insert')),
    'the Kelvin-sign trigger must be reported for owner adjudication instead',
  );

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [],
    'enforcement must never drop a trigger it could not affirmatively classify');
  assert.deepEqual(triggerNames(db), [oplogTriggerNameFor('posts', 'insert')],
    'the Kelvin-sign trigger must survive enforcement intact for owner adjudication, not be destroyed');
});

test('§12.2 the genuine ASCII-only generator output for posts still classifies and enforces correctly (no behavior regression)', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  db.exec(generated);
  const classification = classifyOplogTrigger({ db, table: 'posts', sql: generated, localPeerId: null });
  assert.equal(classification.isOplogTrigger, true);

  const denylist = { ...NEVER_SYNC_TABLES, posts: 'test denylist' };
  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [oplogTriggerNameFor('posts', 'insert')]);
  assert.deepEqual(triggerNames(db), []);
});

test('§12.2 ordinary ASCII case differences in a trigger identifier still normalize equal (no behavior regression)', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'posts', op: 'insert', localPeerId: null });
  const upper = generated.replaceAll('platform_key', 'PLATFORM_KEY');
  assert.notEqual(upper, generated);
  assert.equal(
    normalizeTriggerSql(upper),
    normalizeTriggerSql(generated),
    'plain ASCII-case identifier differences must still fold equal — SQLite itself folds this range',
  );
});

// ---------------------------------------------------------------------------
// §13 — S2-P9-A1-F2 closure: whitespace collapse confined to SQLite's own
// six-code-point whitespace set in both fold paths
// ---------------------------------------------------------------------------
//
// Ledger "S2-P9-A1-F1 final-round: audit INCONCLUSIVE; director-verified
// content finding; unit FROZEN at cap; F2 dispatched (2026-08-03)": both the
// predicate fold (this module) and the trigger normalizer fold
// (`electron/mesh/oplog.js`) collapsed whitespace with the runtime's `\s`
// class, which matches code points SQLite does NOT treat as whitespace —
// every code point at or above the high-ASCII boundary, the non-breaking
// space U+00A0 among them — and instead lexes as an identifier character. A
// live-cell partial index whose predicate joins the ruled words with a
// non-breaking space therefore tokenized, to SQLite, as one all-text bareword
// COLUMN REFERENCE distinct from `superseded_by IS NULL`, yet folded (under
// the runtime's broader whitespace class) to the ruled predicate's exact
// string and passed the identity-shape check with two live duplicate rows
// underneath. §13.1 is the director's replay; §13.2 confirms no behavior
// regression for ordinary ASCII space/tab-separated predicates; §13.3 is the
// analogous trigger-normalizer-path regression.
//
// The non-breaking space is built from an explicit `\u00A0` escape in every
// fixture below — never a pasted glyph — so the test itself cannot silently
// degrade to the ASCII space it is testing against.
// ---------------------------------------------------------------------------

const NON_BREAKING_SPACE = '\u00A0';

test('§13.0 the non-breaking space fixture is a genuinely distinct code point from ASCII space', () => {
  assert.equal(NON_BREAKING_SPACE.codePointAt(0), 0x00a0);
  assert.notEqual(NON_BREAKING_SPACE, ' ');
});

// ---------------------------------------------------------------------------
// §13.1 — the director's replay: a non-breaking-space-joined live-cell
// predicate is a distinct column reference to SQLite, never the ruled
// predicate, and must be refused
// ---------------------------------------------------------------------------

test('§13.1 a live-cell predicate joining the ruled words with a non-breaking space is refused, with two live duplicate rows underneath', () => {
  const db = freshDb();
  // As SQLite lexes it, this is the single bareword column reference
  // `superseded_by\u00A0is\u00A0null` — an identifier, not the three-word
  // ruled predicate `superseded_by IS NULL` — because SQLite does not treat
  // U+00A0 as a whitespace separator.
  const colName = `superseded_by${NON_BREAKING_SPACE}is${NON_BREAKING_SPACE}null`;
  assert.equal(colName.codePointAt('superseded_by'.length), 0x00a0,
    'the fixture must carry a genuine non-breaking space, not an ASCII look-alike');
  db.exec(`ALTER TABLE observations ADD COLUMN "${colName}" INTEGER NOT NULL DEFAULT 0`);
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX} ON observations(dedup_key) WHERE ${colName}`);

  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, false,
    'a non-breaking-space-joined bareword column reference must never fold equal to the ruled predicate');

  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 1, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'csv_export', 'exact', 'row:1', '2026-08-01T00:00:01Z')`)
    .run('obs-dup-1', 'dup');
  db.prepare(`INSERT INTO observations
      (id, dedup_key, capture_seq, subject_type, subject_id, subject_ref, platform_key, metric_key,
       captured_at, received_at, collector_kind, quality_kind, source_row_ref, created_at)
     VALUES (?, ?, 2, 'account', 'a1', 'ref:a1', 'instagram_1', 'followers',
       '2026-08-01T00:00:00Z', '2026-08-01T00:00:01Z', 'csv_export', 'exact', 'row:2', '2026-08-01T00:00:01Z')`)
    .run('obs-dup-2', 'dup');
  const liveRows = db.prepare(
    'SELECT count(*) AS n FROM observations WHERE dedup_key = ? AND superseded_by IS NULL',
  ).get('dup').n;
  assert.equal(liveRows, 2,
    'the disguised index must actually fail to enforce live-cell uniqueness underneath the check');

  const result = evaluateOutboxPreflight(pullOnlyInput(db));
  assert.equal(result.ok, false,
    'the identity-shape blocker must fire instead of a whitespace-class coincidence passing as identity verification');
  assert.ok(codes(result).includes(CODES.IDENTITY_SHAPE));
});

// ---------------------------------------------------------------------------
// §13.2 — no behavior regression: ordinary ASCII space/tab-separated ruled
// predicates still match
// ---------------------------------------------------------------------------

test('§13.2 an ordinary ASCII-space-separated ruled predicate still matches (no behavior regression)', () => {
  const db = freshDb();
  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, true);
  assert.equal(surface.predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

test('§13.2 an ASCII-tab-separated ruled predicate still matches (no behavior regression)', () => {
  const db = freshDb();
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX}
             ON observations (dedup_key) WHERE superseded_by\tis\tnull`);

  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, true,
    'a real SQLite whitespace character (tab) must still collapse and fold equal to the ruled predicate');
  assert.equal(surface.predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

// ---------------------------------------------------------------------------
// §13.3 — trigger-path regression: a non-breaking space inside an otherwise-
// ruled unquoted identifier position must never normalize equal to the
// generator
// ---------------------------------------------------------------------------
//
// `post_metric_points`'s generated insert trigger is the one generator output
// carrying a genuinely UNQUOTED identifier reference: `FROM posts p WHERE
// p.id = NEW."post_id"` — the join alias `p` and its bareword `.id`/`.account_id`
// etc. references are never quoted, unlike every other identifier this
// generator emits. Splicing a non-breaking space into the real ASCII space
// between `posts` and its alias `p` glues them, to SQLite's own lexer, into
// the single bareword table reference `posts\u00A0p` — a genuinely
// installable trigger (CREATE TRIGGER does not resolve FROM-clause table
// names at creation time) that differs from the generator by exactly one
// non-breaking space, and must never normalize equal, classify, or be
// dropped.
// ---------------------------------------------------------------------------

test('§13.3 a non-breaking space spliced into the generator\'s one unquoted identifier position never normalizes equal to the generator', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'post_metric_points', op: 'insert', localPeerId: null });
  assert.ok(generated.includes('FROM posts p WHERE p.id = NEW."post_id"'),
    'the fixture assumption (an unquoted alias/column reference) must hold against the real generator output');

  const tampered = generated.replace('FROM posts p WHERE', `FROM posts${NON_BREAKING_SPACE}p WHERE`);
  assert.notEqual(tampered, generated, 'the fixture must actually differ from the genuine generator output');
  assert.equal(tampered.codePointAt(tampered.indexOf('posts') + 'posts'.length), 0x00a0,
    'the fixture must carry a genuine non-breaking space at the splice point, not an ASCII look-alike');

  assert.notEqual(
    normalizeTriggerSql(tampered),
    normalizeTriggerSql(generated),
    'the non-breaking space must never collapse/fold to the ordinary space separating the generator\'s alias reference',
  );

  db.exec(`DROP TRIGGER IF EXISTS ${oplogTriggerNameFor('post_metric_points', 'insert')}`);
  db.exec(tampered); // genuinely installs — CREATE TRIGGER does not resolve FROM-clause names eagerly

  const classification = classifyOplogTrigger({ db, table: 'post_metric_points', sql: tampered, localPeerId: null });
  assert.equal(classification.isOplogTrigger, false,
    'a non-breaking-space-spliced identifier reference must never classify as the generator\'s output');

  const denylist = { ...NEVER_SYNC_TABLES, post_metric_points: 'test denylist' };
  const before = evaluateOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(before.offendingTriggers, [],
    'the non-breaking-space trigger must never be affirmatively classified as enforceable');
  assert.ok(
    before.unadjudicatedTriggers.some((t) => t.name === oplogTriggerNameFor('post_metric_points', 'insert')),
    'the non-breaking-space trigger must be reported for owner adjudication instead',
  );

  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [],
    'enforcement must never drop a trigger it could not affirmatively classify');
  assert.deepEqual(triggerNames(db), [oplogTriggerNameFor('post_metric_points', 'insert')],
    'the non-breaking-space trigger must survive enforcement intact for owner adjudication, not be destroyed');
});

test('§13.3 the genuine generator output for post_metric_points still classifies and enforces correctly (no behavior regression)', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'post_metric_points', op: 'insert', localPeerId: null });
  db.exec(`DROP TRIGGER IF EXISTS ${oplogTriggerNameFor('post_metric_points', 'insert')}`);
  db.exec(generated);
  const classification = classifyOplogTrigger({ db, table: 'post_metric_points', sql: generated, localPeerId: null });
  assert.equal(classification.isOplogTrigger, true);

  const denylist = { ...NEVER_SYNC_TABLES, post_metric_points: 'test denylist' };
  const outcome = enforceOutboxPreflight(pullOnlyInput(db, { syncDenylist: denylist }));
  assert.deepEqual(outcome.droppedTriggers, [oplogTriggerNameFor('post_metric_points', 'insert')]);
  assert.deepEqual(triggerNames(db), []);
});

test('§13.3 the trigger normalizer never folds a non-breaking space to an ordinary space (direct unit assertion)', () => {
  assert.notEqual(
    normalizeTriggerSql(`CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1${NON_BREAKING_SPACE}WHERE 1=1; END;`),
    normalizeTriggerSql('CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1 WHERE 1=1; END;'),
    'a non-breaking space must never collapse/fold to an ordinary ASCII space in the trigger normalizer',
  );
});

// ---------------------------------------------------------------------------
// §14 — S2-P9-A1-F2 r2 closure: SQLite's own whitespace set is exactly FIVE
// code points, not six
// ---------------------------------------------------------------------------
//
// Commit 6acaf199 introduced the SQLite-whitespace character classes this
// suite's §13 exercises, but enumerated SIX code points — space, tab,
// newline, VERTICAL TAB (U+000B), form feed and carriage return — wrongly
// including vertical tab. The director adjudicated this empirically across
// two independent SQLite builds (node:sqlite 3.53.1, the sqlite3 CLI 3.51.0)
// and four syntactic positions: a bare U+000B is rejected by SQLite's own
// tokenizer every time with "unrecognized token". SQLite's tokenizer (the
// `aiClass` table in tokenize.c) classifies 0x0B as CC_ILLEGAL, not
// CC_SPACE — the confusion the prior enumeration made was with
// `sqlite3Isspace()`, the ctype map used in NON-tokenizer contexts, which is
// not what governs what the tokenizer accepts as a separator.
//
// Because a bare vertical tab is illegal to SQLite's own parser, it can
// never appear in a REAL `CREATE INDEX`/`CREATE TRIGGER` statement that
// SQLite itself accepted — unlike §13's non-breaking space, which SQLite
// happily lexes as an ordinary identifier character. §14.2/§14.3 therefore
// exercise `normalizeTriggerSql`/`classifyOplogTrigger` directly on a
// fabricated SQL string (exactly as the module receives an untrusted
// stored-trigger body — never through `db.exec`, which would legitimately
// throw). §14.4 exercises the predicate fold path the same way, through a
// db handle whose `sqlite_master` index-SQL read is overridden to return
// the vertical-tab-joined text a compromised or corrupted stored schema
// could carry, while every other pragma read continues to answer from a
// real, validly-installed index — because a genuinely-created index can
// never itself carry the illegal byte in the first place.
// ---------------------------------------------------------------------------

const VERTICAL_TAB = '\u000B';

test('§14.0 the vertical-tab fixture is a genuinely distinct code point from ASCII space', () => {
  assert.equal(VERTICAL_TAB.codePointAt(0), 0x000b);
  assert.notEqual(VERTICAL_TAB, ' ');
});

// ---------------------------------------------------------------------------
// §14.1 — TRIGGER PATH: a vertical-tab-separated trigger body never
// normalizes equal to its ASCII-space-separated counterpart
// ---------------------------------------------------------------------------

test('§14.1 the trigger normalizer never folds a vertical tab to an ordinary space (direct unit assertion)', () => {
  assert.notEqual(
    normalizeTriggerSql(`CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1${VERTICAL_TAB}WHERE 1=1; END;`),
    normalizeTriggerSql('CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1 WHERE 1=1; END;'),
    'a vertical tab must never collapse/fold to an ordinary ASCII space in the trigger normalizer',
  );
});

test('§14.1 a vertical-tab-separated generated trigger body never normalizes equal to the generator output', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'post_metric_points', op: 'insert', localPeerId: null });
  assert.ok(generated.includes('FROM posts p WHERE p.id = NEW."post_id"'),
    'the fixture assumption (an unquoted alias/column reference) must hold against the real generator output');

  const tampered = generated.replace('FROM posts p WHERE', `FROM posts${VERTICAL_TAB}p WHERE`);
  assert.notEqual(tampered, generated, 'the fixture must actually differ from the genuine generator output');
  assert.equal(tampered.codePointAt(tampered.indexOf('posts') + 'posts'.length), 0x000b,
    'the fixture must carry a genuine vertical tab at the splice point, not an ASCII look-alike');

  assert.notEqual(
    normalizeTriggerSql(tampered),
    normalizeTriggerSql(generated),
    'the vertical tab must never collapse/fold to the ordinary space separating the generator\'s alias reference',
  );
});

// ---------------------------------------------------------------------------
// §14.2 — TRIGGER PATH companion: classifyOplogTrigger must refuse a
// vertical-tab-separated variant
// ---------------------------------------------------------------------------

test('§14.2 classifyOplogTrigger refuses a vertical-tab-spliced identifier reference (never classifies as the generator\'s output)', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'post_metric_points', op: 'insert', localPeerId: null });
  const tampered = generated.replace('FROM posts p WHERE', `FROM posts${VERTICAL_TAB}p WHERE`);

  // Deliberately NOT installed via db.exec(tampered): a bare vertical tab is
  // illegal to SQLite's own tokenizer, so this string could never be the SQL
  // text of a trigger SQLite itself accepted. classifyOplogTrigger is
  // exercised directly on the string, exactly as it would receive an
  // untrusted/corrupted stored-trigger body.
  const classification = classifyOplogTrigger({ db, table: 'post_metric_points', sql: tampered, localPeerId: null });
  assert.equal(classification.isOplogTrigger, false,
    'a vertical-tab-spliced identifier reference must never classify as the generator\'s output');
});

test('§14.2 the genuine generator output for post_metric_points still classifies correctly (no behavior regression)', () => {
  const db = freshDb();
  const generated = expectedOplogTriggerSql(db, { table: 'post_metric_points', op: 'insert', localPeerId: null });
  const classification = classifyOplogTrigger({ db, table: 'post_metric_points', sql: generated, localPeerId: null });
  assert.equal(classification.isOplogTrigger, true);
});

// ---------------------------------------------------------------------------
// §14.3 — PREDICATE PATH: a predicate whose tokens are joined by a bare
// vertical tab must never fold to the ruled LIVE_CELL_PREDICATE, and the
// identity-shape check must refuse it
// ---------------------------------------------------------------------------
//
// A bare vertical tab is illegal to SQLite's own tokenizer, so no `CREATE
// INDEX` statement carrying one as a bareword separator can ever be the SQL
// text of an index SQLite itself created — `db.exec` of such a statement
// throws "unrecognized token", proven by §14.3.0 below. The fold path is
// therefore exercised through a db handle whose `sqlite_master` index-SQL
// read is overridden to answer with the vertical-tab-joined text, exactly
// mirroring what `readIdentitySurface` would see if a stored schema were
// corrupted or forged to carry it — every OTHER pragma read (existence,
// uniqueness, partiality, column list) still answers from a real, validly-
// installed ruled index, because that structural surface can never itself
// carry the illegal byte.
// ---------------------------------------------------------------------------

test('§14.3.0 SQLite itself rejects a bare vertical tab as a token separator (illegal, not whitespace)', () => {
  const db = freshDb();
  assert.throws(() => {
    db.exec(`CREATE INDEX vt_probe ON observations (id) WHERE superseded_by${VERTICAL_TAB}is${VERTICAL_TAB}null`);
  }, /unrecognized token|syntax error/i);
});

/**
 * A db handle whose `sqlite_master` index-SQL read for `LIVE_CELL_INDEX` is
 * overridden to answer with `overrideSql`; every other prepared statement
 * (pragma reads, table existence, everything else) delegates to the real
 * db, which carries a real, validly-installed ruled index underneath.
 */
function indexSqlOverrideDb(db, overrideSql) {
  return {
    prepare(text) {
      if (/FROM sqlite_master WHERE type = 'index' AND name = \?/.test(text)) {
        return { get: () => ({ sql: overrideSql }) };
      }
      return db.prepare(text);
    },
    exec(text) {
      return db.exec(text);
    },
  };
}

test('§14.3 a live-cell predicate joining the ruled words with a bare vertical tab never folds to the ruled predicate and is refused', () => {
  const db = freshDb();
  const realSurface = readIdentitySurface(db);
  assert.equal(realSurface.predicateMatchesRuled, true,
    'the fixture must start from a genuinely installed, correctly-ruled live-cell index');

  const forgedSql = realSurface.indexSql.replace(
    /superseded_by\s+is\s+null/i,
    `superseded_by${VERTICAL_TAB}is${VERTICAL_TAB}null`,
  );
  assert.notEqual(forgedSql, realSurface.indexSql,
    'the fixture must actually differ from the genuine index SQL');
  assert.ok(forgedSql.includes(VERTICAL_TAB),
    'the fixture must carry a genuine vertical tab, not an ASCII look-alike');

  const forged = indexSqlOverrideDb(db, forgedSql);
  const surface = readIdentitySurface(forged);
  assert.equal(surface.predicateMatchesRuled, false,
    'a vertical-tab-joined bareword predicate must never fold equal to the ruled predicate');

  const result = evaluateOutboxPreflight(pullOnlyInput(forged));
  assert.equal(result.ok, false,
    'the identity-shape blocker must fire instead of a whitespace-class coincidence passing as identity verification');
  assert.ok(codes(result).includes(CODES.IDENTITY_SHAPE));
});

// ---------------------------------------------------------------------------
// §14.4 — ENUMERATION PIN: of the six historical candidates, exactly five
// collapse and 0x0B does not
// ---------------------------------------------------------------------------
//
// This is the regression that actually stops a future edit from silently
// re-adding a sixth member: it loops over every candidate code point,
// including the five genuine members, and asserts through OBSERVABLE MODULE
// BEHAVIOR (never by reading the regex source) which ones collapse.
// ---------------------------------------------------------------------------

test('§14.4 of the six candidate code points, exactly the five genuine members collapse — 0x0B does not', () => {
  const candidates = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20];
  const shouldCollapse = { 0x09: true, 0x0a: true, 0x0b: false, 0x0c: true, 0x0d: true, 0x20: true };
  assert.deepEqual(candidates.map((c) => shouldCollapse[c]), [true, true, false, true, true, true],
    'the enumeration pin itself must cover exactly the five ruled members plus the one excluded candidate');

  for (const code of candidates) {
    const ch = String.fromCodePoint(code);
    const spaced = 'CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1 WHERE 1=1; END;';
    const candidate = `CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1${ch}WHERE 1=1; END;`;
    const foldsEqual = normalizeTriggerSql(candidate) === normalizeTriggerSql(spaced);
    assert.equal(foldsEqual, shouldCollapse[code],
      `code point 0x${code.toString(16)} must ${shouldCollapse[code] ? '' : 'NOT '}collapse/fold to an ordinary space`);
  }
});

// ---------------------------------------------------------------------------
// §14.5 — NO-REGRESSION companions: ordinary whitespace still normalizes as
// before, and the §13 non-breaking-space closures still hold
// ---------------------------------------------------------------------------

test('§14.5 ordinary space/tab/newline/form-feed/carriage-return text still normalizes as before (no behavior regression)', () => {
  const spaced = 'CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1 WHERE 1=1; END;';
  for (const ch of [' ', '\t', '\n', '\f', '\r']) {
    const candidate = `CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1${ch}WHERE 1=1; END;`;
    assert.equal(normalizeTriggerSql(candidate), normalizeTriggerSql(spaced),
      `ordinary SQLite whitespace 0x${ch.codePointAt(0).toString(16)} must still collapse/fold to an ordinary space`);
  }
});

test('§14.5 an ordinary ASCII-space-separated ruled predicate still matches (no behavior regression)', () => {
  const db = freshDb();
  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, true);
  assert.equal(surface.predicate, LIVE_CELL_PREDICATE);
  assert.equal(evaluateOutboxPreflight(pullOnlyInput(db)).ok, true);
});

test('§14.5 the §13 non-breaking-space closures still hold: NBSP is still NOT SQLite whitespace and is still refused', () => {
  assert.notEqual(
    normalizeTriggerSql(`CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1${NON_BREAKING_SPACE}WHERE 1=1; END;`),
    normalizeTriggerSql('CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1 WHERE 1=1; END;'),
    'the §13 non-breaking-space regression closure must still hold after the §14 fix',
  );

  const db = freshDb();
  const colName = `superseded_by${NON_BREAKING_SPACE}is${NON_BREAKING_SPACE}null`;
  db.exec(`ALTER TABLE observations ADD COLUMN "${colName}" INTEGER NOT NULL DEFAULT 0`);
  db.exec(`DROP INDEX ${LIVE_CELL_INDEX}`);
  db.exec(`CREATE UNIQUE INDEX ${LIVE_CELL_INDEX} ON observations(dedup_key) WHERE ${colName}`);
  const surface = readIdentitySurface(db);
  assert.equal(surface.predicateMatchesRuled, false,
    'a non-breaking-space-joined bareword predicate must still never fold equal to the ruled predicate');
});
