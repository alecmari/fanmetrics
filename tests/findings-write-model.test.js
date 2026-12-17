'use strict';

// ---------------------------------------------------------------------------
// U2 — migration 045 (`findings`, account-scoped by 051) and its write model.
//
// What this file proves, in the order the unit's definition of done states it:
//   1. 045/051 apply idempotently — a second runMigrations executes no DDL.
//   2. STRICT + CHECK actually refuse bad rows, including the REAL-into-micros
//      case (which STRICT alone would ACCEPT — see the note on that test).
//   3. A fixture roster round-trips: ORDER BY order_key COLLATE BINARY,
//      identity_fp COLLATE BINARY reproduces published roster order EXACTLY.
//   4. Micros beyond MAX_SAFE_INTEGER survive write→read as the identical
//      decimal STRING.
//   5. The table is structurally unpublishable, with no edit to the sync layer.
//   6. first_seen_generation (R21) survives a republish, and a finding that
//      leaves the roster is stamped rather than deleted.
//   7. ACCOUNT SCOPE (051): publishing one account — including publishing its
//      EMPTY roster — leaves every other account's live roster untouched, and
//      two accounts may hold the SAME identity fingerprint at once.
//   8. The engine's address tuple reaches disk instead of being discarded, and
//      the window it was fingerprinted with lands with it.
//   9. The day-key domain is the ENGINE's calendar-valid one, not a shape regex.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const findings = require('../electron/v2/write-models/findings');
const neverPublish = require('../electron/v2/sync/never-publish');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'findings-045-'));
let dbCounter = 0;
const newDbPath = () => path.join(TEST_BASE, `findings-${(dbCounter += 1)}.sqlite`);

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

function freshDb() {
  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  return db;
}

// ── fixture helpers ─────────────────────────────────────────────────────────

// The engine's ordering-key formula, restated for the fixture only: a fixed
// 20-digit COMPLEMENTED score, ':', then the identity fingerprint.
const ORDER_KEY_DIGITS = 20;
const ORDER_KEY_MAX = 10n ** BigInt(ORDER_KEY_DIGITS) - 1n;
const buildOrderKey = (scoreMicros, identityFp) =>
  `${(ORDER_KEY_MAX - BigInt(scoreMicros)).toString().padStart(ORDER_KEY_DIGITS, '0')}:${identityFp}`;

function record(identityFp, scoreMicros, overrides = {}) {
  return Object.assign({
    schemaVersion: 'findings-v1',
    identityFp,
    tier: 'badge',
    status: 'active',
    evidenceUnit: 'micros',
    evidence: [{ k: 'delta', vMicros: '1500000' }],
    rankInputs: {
      tierMicros: '1000000',
      recencyMicros: '500000',
      magnitudeMicros: '250000',
      preScoreMicros: '1750000',
      diversityK: 0,
      diversityNum: '1',
      diversityDen: '1',
      diversifiedMicros: '1750000',
    },
    rankScoreMicros: String(scoreMicros),
    orderKey: buildOrderKey(scoreMicros, identityFp),
  }, overrides);
}

const PUBLISHED_AT = '2026-08-25T12:00:00.000Z';

/** The account every single-account fixture in this file publishes for. */
const ACCT = 'acct-fixture';

/** One engine identity tuple, the shape `buildRoster` publishes beside records. */
const tuple = (identityFp, overrides = {}) => Object.assign({
  identityFp,
  detectorId: 'milestone-ladder',
  entity: 'Alpha',
  platform: 'spotify',
  metric: 'streams',
  window: { start: '2026-08-01', end: '2026-08-07' },
  direction: 'up',
  qualifier: '1000000000',
}, overrides);

function publish(db, records, generation, publishedAt = PUBLISHED_AT, accountId = ACCT, extra = {}) {
  return findings.publishRoster(Object.assign({
    accountId,
    records,
    findingsRoot: 'root-' + generation,
    generation,
    evaluatedOver: { u: ['obs-1', 'obs-2'], generation },
    publishedAt,
  }, extra), { db });
}

const readCurrent = (db, accountId = ACCT) => findings.readCurrentGeneration({ db, accountId });
const readAt = (db, generation, accountId = ACCT) =>
  findings.readRosterAtGeneration(generation, { db, accountId });

/** Raw insert that bypasses the write model, for constraint probes. */
function rawInsert(db, overrides = {}) {
  const row = Object.assign({
    account_id: ACCT,
    identity_fp: 'fp-raw',
    tier: 'badge',
    status: 'active',
    schema_version: 'findings-v1',
    evidence_unit: 'micros',
    evidence_json: '[]',
    rank_inputs_json: '{}',
    rank_score_micros: '1000000',
    order_key: buildOrderKey(1000000, 'fp-raw'),
    window_start: null,
    window_end: null,
    first_seen_generation: 1,
    evaluated_over_json: '{}',
    findings_root: 'root-1',
    generation: 1,
    superseded_at_generation: null,
    created_at: PUBLISHED_AT,
    updated_at: PUBLISHED_AT,
  }, overrides);
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO findings (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  ).run(...cols.map((c) => row[c]));
}

// ── 1. migration idempotency ────────────────────────────────────────────────

test('045 applies once and is idempotent — a second run executes no DDL', () => {
  const db = freshDb();

  const applied = db.prepare('SELECT name FROM schema_migrations WHERE name = ?')
    .all('045_findings.sql');
  assert.equal(applied.length, 1, '045 must be recorded exactly once');

  const catalogBefore = db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'findings' ORDER BY type, name"
  ).all();
  assert.ok(catalogBefore.some((o) => o.type === 'table' && o.name === 'findings'), 'table materialized');
  assert.ok(
    catalogBefore.some((o) => o.type === 'index' && o.name === 'findings_roster_order'),
    'the roster-order unique index materialized',
  );
  assert.match(catalogBefore.find((o) => o.type === 'table').sql, /STRICT/i, 'the table is STRICT');

  // Second pass, recording every statement the runner executes.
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

  const ddl = executed
    .filter((s) => /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|TRIGGER|VIEW|UNIQUE)/i.test(s))
    .filter((s) => !/schema_migrations/.test(s));
  assert.deepEqual(ddl, [], `the second run executed DDL:\n${ddl.join('\n---\n')}`);

  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get('045_findings.sql').n,
    1,
    '045 must still be recorded exactly once',
  );
  assert.deepEqual(
    db.prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'findings' ORDER BY type, name").all(),
    catalogBefore,
    'a skipped migration must change nothing',
  );
  db.close();
});

test('045 declares no frozen table', () => {
  const FROZEN_TABLES = [
    'observations', 'import_runs', 'subject_tombstones',
    'sync_outbox', 'sync_outbox_watermark',
    'sync_pull_cursor', 'sync_local_receipts', 'sync_pull_quarantine',
  ];
  const sql = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema', '045_findings.sql'),
    'utf8',
  );
  for (const table of FROZEN_TABLES) {
    assert.ok(
      !new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${table}\\b`, 'i').test(sql),
      `045 must not declare the frozen table ${table}`,
    );
  }
});

// ── 2. STRICT + CHECK enforcement ───────────────────────────────────────────

test('STRICT + CHECK: an out-of-domain tier is refused', () => {
  const db = freshDb();
  assert.throws(
    () => rawInsert(db, { tier: 'urgent' }),
    /CHECK constraint failed/,
    "tier='urgent' must be refused — the domain is exactly the engine's TIERS",
  );
  assert.throws(() => rawInsert(db, { status: 'archived' }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { evidence_unit: 'units' }), /CHECK constraint failed/);
  db.close();
});

test('STRICT + CHECK: a REAL cannot become a micros value', () => {
  const db = freshDb();
  // WHY THIS IS A CHECK AND NOT STRICT. SQLite's STRICT mode still applies TEXT
  // affinity and converts a REAL to text when the conversion is lossless, so
  // STRICT ALONE WOULD ACCEPT 1.5 as '1.5'. The digits-only GLOB pair in 045 is
  // the mechanism that actually refuses it — proven here by the error text.
  assert.throws(
    () => rawInsert(db, { rank_score_micros: 1.5 }),
    (err) => /CHECK constraint failed/.test(err.message) && /rank_score_micros/.test(err.message),
    'a REAL bound to rank_score_micros must be refused by the decimal-digit CHECK',
  );
  // A JS number that LOOKS integral is refused too: node:sqlite binds every JS
  // number as a double, so 2.0 arrives as the REAL 2.0 and converts to '2.0'.
  assert.throws(() => rawInsert(db, { rank_score_micros: 2.0 }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { rank_score_micros: 7 }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { rank_score_micros: '-5' }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { rank_score_micros: '' }), /CHECK constraint failed/);
  // Only the decimal string gets in, and it lands as TEXT.
  rawInsert(db, { identity_fp: 'fp-int', order_key: buildOrderKey(7, 'fp-int'), rank_score_micros: '7' });
  const stored = db.prepare("SELECT typeof(rank_score_micros) AS tp FROM findings WHERE identity_fp = 'fp-int'").get();
  assert.equal(stored.tp, 'text', 'micros are stored as TEXT, never as a numeric type');
  db.close();
});

test('STRICT + CHECK: NULL into a NOT NULL column is refused', () => {
  const db = freshDb();
  for (const col of ['tier', 'status', 'schema_version', 'evidence_unit', 'evidence_json',
    'rank_inputs_json', 'rank_score_micros', 'order_key', 'first_seen_generation',
    'evaluated_over_json', 'findings_root', 'generation', 'created_at', 'updated_at']) {
    assert.throws(
      () => rawInsert(db, { [col]: null }),
      /NOT NULL constraint failed/,
      `${col} must be NOT NULL`,
    );
  }
  db.close();
});

test('STRICT + CHECK: malformed order keys, day keys and instants are refused', () => {
  const db = freshDb();
  assert.throws(() => rawInsert(db, { order_key: '123:fp-raw' }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { evidence_json: '{}' }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { rank_inputs_json: '[]' }), /CHECK constraint failed/);
  assert.throws(() => rawInsert(db, { window_start: '2026-08-01' }), /CHECK constraint failed/);
  assert.throws(
    () => rawInsert(db, { window_start: '2026-8-1', window_end: '2026-08-02' }),
    /CHECK constraint failed/,
  );
  assert.throws(() => rawInsert(db, { created_at: '2026-08-25' }), /CHECK constraint failed/);
  assert.throws(
    () => rawInsert(db, { generation: 3, first_seen_generation: 4 }),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => rawInsert(db, { generation: 3, superseded_at_generation: 3 }),
    /CHECK constraint failed/,
  );
  db.close();
});

// ── 3. order fidelity ───────────────────────────────────────────────────────

test('ORDER FIDELITY: ORDER BY order_key reproduces the published roster order exactly', () => {
  const db = freshDb();

  // Roster order = rank score DESCENDING, then identityFp ASCENDING. The last
  // two are the suppressed / negative-band items: the engine's two-tier offset
  // compresses them BELOW every positive-band item, so the ordering key has to
  // carry that separation without anyone comparing bands by hand.
  const roster = [
    record('fp-alpha', '1000000004000000', { tier: 'notify' }),
    record('fp-bravo', '1000000002000000'),
    // exact score tie — broken by identityFp ascending ('fp-charlie' < 'fp-delta')
    record('fp-charlie', '1000000001000000'),
    record('fp-delta', '1000000001000000', { tier: 'log' }),
    record('fp-echo', '900', { status: 'suppressed', tier: 'log' }),
    record('fp-foxtrot', '0', { status: 'suppressed', tier: 'log' }),
  ];
  const expected = roster.map((r) => r.identityFp);

  const result = publish(db, roster, 1);
  assert.deepEqual(result, { accountId: ACCT, inserted: 6, updated: 0, superseded: 0, generation: 1 });

  const bySql = db.prepare(
    'SELECT identity_fp FROM findings ORDER BY order_key COLLATE BINARY, identity_fp COLLATE BINARY'
  ).all().map((r) => r.identity_fp);
  assert.deepEqual(bySql, expected, 'SQL ordering must reproduce roster order exactly');

  // Publishing the roster SHUFFLED must not change the stored order: order comes
  // from the key, not from insertion sequence.
  const db2 = freshDb();
  const shuffled = [roster[3], roster[5], roster[0], roster[4], roster[2], roster[1]];
  publish(db2, shuffled, 1);
  assert.deepEqual(
    db2.prepare('SELECT identity_fp FROM findings ORDER BY order_key COLLATE BINARY, identity_fp COLLATE BINARY')
      .all().map((r) => r.identity_fp),
    expected,
    'insertion order must be irrelevant',
  );

  // And the read helper returns the same order, with its generation.
  const read = readCurrent(db2);
  assert.deepEqual(read.rows.map((r) => r.identityFp), expected);
  assert.equal(read.generation, 1);
  assert.deepEqual(
    readAt(db2, 1).rows.map((r) => r.identityFp),
    expected,
  );

  db.close();
  db2.close();
});

// ── 4. micros round-trip ────────────────────────────────────────────────────

test('MICROS: a value far beyond MAX_SAFE_INTEGER survives as the identical string', () => {
  const db = freshDb();
  const huge = '1000000009007199254740993';
  assert.ok(Number(huge) > Number.MAX_SAFE_INTEGER, 'precondition: beyond double exactness');

  const rec = record('fp-huge', '1000000000000000');
  rec.rankScoreMicros = huge;
  rec.rankInputs.diversifiedMicros = huge;
  rec.evidence = [{ k: 'delta', vMicros: huge }];

  publish(db, [rec], 1);

  const raw = db.prepare('SELECT rank_score_micros AS s FROM findings WHERE identity_fp = ?').get('fp-huge');
  assert.equal(typeof raw.s, 'string');
  assert.equal(raw.s === huge, true, 'the stored micros string must be identical, character for character');

  const { rows } = readCurrent(db);
  assert.equal(rows[0].rankScoreMicros === huge, true);
  assert.equal(rows[0].rankInputs.diversifiedMicros === huge, true);
  assert.equal(rows[0].evidence[0].vMicros === huge, true);

  // BigInt round-trip: the value is not merely a matching string, it is the
  // same number — which Number() could not have told us.
  assert.equal(BigInt(rows[0].rankScoreMicros), BigInt(huge));
  assert.notEqual(String(Number(huge)), huge, 'and a double would have lost it');

  db.close();
});

// ── 5. structurally unpublishable ───────────────────────────────────────────

test('UNPUBLISHABLE: findings can never enter a sync envelope, with no sync-layer edit', () => {
  assert.deepEqual([...neverPublish.PUBLISHABLE_TABLES], ['observations'],
    'the permit list is unchanged, and findings is not on it');
  assert.equal(neverPublish.PUBLISHABLE_TABLES.includes('findings'), false);
  assert.equal(neverPublish.isPublishable('findings'), false);
  assert.throws(
    () => neverPublish.assertPublishable('findings'),
    (err) => err.code === neverPublish.CODES.NOT_PERMITTED,
    'assertPublishable must refuse findings on the fail-closed permit list',
  );

  // The complement: the write model has no door to the sync layer at all.
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'write-models', 'findings.js'),
    'utf8',
  );
  const requires = [...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert.deepEqual(requires, ['../db/helpers/db-safe', '../engine/calendar'],
    'the findings write model requires exactly two modules: the db helper and the engine calendar '
    + '(the ONE definition of a calendar-valid day key). No outbox, no never-publish, no sync anything.');
  for (const r of requires) {
    assert.ok(!/sync/i.test(r), `the write model must have no door to the sync layer; found ${r}`);
  }
});

// ── 6. generation bookkeeping ───────────────────────────────────────────────

test('R21: first_seen_generation survives a republish, and a departing finding is stamped not deleted', () => {
  const db = freshDb();

  const stay = record('fp-stay', '1000000005000000');
  const leave = record('fp-leave', '1000000003000000');
  assert.deepEqual(publish(db, [stay, leave], 7),
    { accountId: ACCT, inserted: 2, updated: 0, superseded: 0, generation: 7 });

  // Republish at 8: fp-stay comes back with a DIFFERENT score, fp-leave is gone.
  const stayAgain = record('fp-stay', '1000000009000000', { tier: 'notify' });
  assert.deepEqual(publish(db, [stayAgain], 8, '2026-08-26T09:00:00.000Z'),
    { accountId: ACCT, inserted: 0, updated: 1, superseded: 1, generation: 8 });

  const stayRow = db.prepare('SELECT * FROM findings WHERE identity_fp = ?').get('fp-stay');
  assert.equal(stayRow.first_seen_generation, 7, 'first_seen_generation is written once and never overwritten');
  assert.equal(stayRow.generation, 8);
  assert.equal(stayRow.superseded_at_generation, null);
  assert.equal(stayRow.rank_score_micros, '1000000009000000', 'the payload was replaced');
  assert.equal(stayRow.tier, 'notify');

  const leaveRow = db.prepare('SELECT * FROM findings WHERE identity_fp = ?').get('fp-leave');
  assert.ok(leaveRow, 'a finding that leaves the roster KEEPS its row — nothing is ever deleted');
  assert.equal(leaveRow.superseded_at_generation, 8, 'it is stamped with the generation at which it left');
  assert.equal(leaveRow.generation, 7, 'and its payload still belongs to the generation that published it');
  assert.equal(leaveRow.first_seen_generation, 7);

  // Reads agree.
  const current = readCurrent(db);
  assert.deepEqual(current.rows.map((r) => r.identityFp), ['fp-stay']);
  assert.equal(current.generation, 8);
  assert.deepEqual(
    readAt(db, 7).rows.map((r) => r.identityFp).sort(),
    ['fp-leave', 'fp-stay'],
    'generation 7 still had both',
  );

  // A returning identity is un-superseded and keeps its original first_seen.
  assert.deepEqual(publish(db, [stayAgain, record('fp-leave', '1000000001000000')], 9,
    '2026-08-27T09:00:00.000Z'),
  { accountId: ACCT, inserted: 0, updated: 2, superseded: 0, generation: 9 });
  const returned = db.prepare('SELECT * FROM findings WHERE identity_fp = ?').get('fp-leave');
  assert.equal(returned.superseded_at_generation, null);
  assert.equal(returned.first_seen_generation, 7, 'R21 survives a departure and a return');
  assert.equal(returned.generation, 9);

  db.close();
});

test('LOCAL-ONLY: seen_at and suppressed_until are never touched by a republish', () => {
  const db = freshDb();
  publish(db, [record('fp-local', '1000000002000000')], 1);
  db.prepare('UPDATE findings SET seen_at = ?, suppressed_until = ? WHERE identity_fp = ?')
    .run('2026-08-25T13:00:00.000Z', '2026-09-01T00:00:00.000Z', 'fp-local');

  publish(db, [record('fp-local', '1000000006000000')], 2, '2026-08-26T09:00:00.000Z');

  const row = db.prepare('SELECT * FROM findings WHERE identity_fp = ?').get('fp-local');
  assert.equal(row.seen_at, '2026-08-25T13:00:00.000Z', 'local-only state survives a republish (R-P1/R32)');
  assert.equal(row.suppressed_until, '2026-09-01T00:00:00.000Z');
  assert.equal(row.rank_score_micros, '1000000006000000');
  db.close();
});

test('PUBLISH GUARDS: the roster is refused wholesale rather than half-written', () => {
  const db = freshDb();
  publish(db, [record('fp-a', '1000000005000000')], 3);

  // A generation that does not advance.
  assert.throws(
    () => publish(db, [record('fp-b', '1000000004000000')], 3),
    (err) => err.code === findings.ERROR_CODES.GENERATION,
  );
  assert.throws(
    () => publish(db, [record('fp-b', '1000000004000000')], 2),
    (err) => err.code === findings.ERROR_CODES.GENERATION,
  );

  // A bad record anywhere in the batch.
  assert.throws(
    () => publish(db, [record('fp-a', '1000000005000000'), record('fp-c', '1000000001000000', { tier: 'urgent' })], 4),
    (err) => err.code === findings.ERROR_CODES.RECORD,
  );
  assert.throws(
    () => publish(db, [record('fp-a', '1000000005000000'), record('fp-a', '1000000001000000')], 4),
    (err) => err.code === findings.ERROR_CODES.DUPLICATE,
  );
  // Micros supplied as a NUMBER instead of a decimal string.
  const numeric = record('fp-d', '1000000001000000');
  numeric.rankScoreMicros = 1000000001000000;
  assert.throws(() => publish(db, [numeric], 4), (err) => err.code === findings.ERROR_CODES.RECORD);
  // A clock the caller did not supply.
  assert.throws(
    () => findings.publishRoster({
      accountId: ACCT, records: [], findingsRoot: 'r', generation: 4, evaluatedOver: {}, publishedAt: undefined,
    }, { db }),
    (err) => err.code === findings.ERROR_CODES.INPUT,
  );

  // Nothing above moved the table off generation 3.
  const state = db.prepare('SELECT identity_fp, generation, superseded_at_generation FROM findings')
    .all()
    .map((r) => ({ identityFp: r.identity_fp, generation: r.generation, superseded: r.superseded_at_generation }));
  assert.deepEqual(state, [{ identityFp: 'fp-a', generation: 3, superseded: null }]);
  assert.equal(db.isTransaction, false, 'no transaction was left open');
  db.close();
});

test('EMPTY ROSTER: publishing nothing supersedes everything and deletes nothing', () => {
  const db = freshDb();
  publish(db, [record('fp-x', '1000000002000000'), record('fp-y', '1000000001000000')], 1);
  assert.deepEqual(publish(db, [], 2, '2026-08-26T09:00:00.000Z'),
    { accountId: ACCT, inserted: 0, updated: 0, superseded: 2, generation: 2 });

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, 2, 'both rows survive');
  const current = readCurrent(db);
  assert.deepEqual(current.rows, []);
  // ── 053 · "RAN AND FOUND NOTHING" IS NOT "NEVER RAN" ──────────────────────
  // This line used to assert `generation === null`, which PINNED an ambiguity
  // instead of a behaviour: an account whose pass ran and published nothing
  // read exactly like an account nobody had ever evaluated, and the Today
  // grading pill and the Digest widget contradicted each other over the same
  // account as a direct result. Migration 053 stores the publication itself.
  assert.equal(current.generation, 2,
    'the empty publication is on record at generation 2 — that a pass RAN is durable now');
  assert.deepEqual(current.publication, {
    generation: 2,
    findingsRoot: 'root-2',
    findingCount: 0,
    publishedAt: '2026-08-26T09:00:00.000Z',
  });
  assert.deepEqual(
    readAt(db, 1).rows.map((r) => r.identityFp),
    ['fp-x', 'fp-y'],
  );
  db.close();
});

test('053: an account that has NEVER published is distinguishable from one that published NOTHING', () => {
  const db = freshDb();
  // Never evaluated: no rows, no publication record, and the read says so with
  // an absence rather than with a number.
  const never = readCurrent(db, 'acct-never');
  assert.deepEqual(never.rows, []);
  assert.equal(never.generation, null);
  assert.equal(never.publication, null,
    'null means NOT RECORDED — never a claim that a pass ran and found nothing');

  // Evaluated, published nothing: the same empty roster, a completely different
  // answer about whether anything looked at it.
  publish(db, [], 0, PUBLISHED_AT, 'acct-empty');
  const empty = readCurrent(db, 'acct-empty');
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.generation, 0, 'generation 0 is a REAL generation, not a coerced null');
  assert.equal(empty.publication.findingCount, 0, 'a MEASURED zero');
  assert.equal(empty.publication.publishedAt, PUBLISHED_AT);
  db.close();
});

test('053: the publication record is per ACCOUNT and latest-wins, exactly like the roster', () => {
  const db = freshDb();
  publish(db, [record('fp-a', '1000000005000000')], 0, PUBLISHED_AT, 'acct-A');
  publish(db, [], 0, '2026-08-26T09:00:00.000Z', 'acct-B');

  assert.equal(readCurrent(db, 'acct-A').publication.findingCount, 1);
  assert.equal(readCurrent(db, 'acct-B').publication.findingCount, 0,
    "B's empty publication is B's own — it neither creates nor clears A's record");

  // A republishes: one row per account, rewritten, never appended.
  publish(db, [], 1, '2026-08-27T09:00:00.000Z', 'acct-A');
  assert.deepEqual(readCurrent(db, 'acct-A').publication, {
    generation: 1,
    findingsRoot: 'root-1',
    findingCount: 0,
    publishedAt: '2026-08-27T09:00:00.000Z',
  });
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM findings_publications').get().n, 2,
    'one row per account, not one per publication',
  );
  db.close();
});

test('053: a live row ALWAYS wins the generation — a pre-053 roster keeps reporting its own', () => {
  const db = freshDb();
  publish(db, [record('fp-a', '1000000005000000')], 3, PUBLISHED_AT);
  // Simulate the pre-053 database 053 deliberately does not backfill: rows on
  // disk, no publication record. The roster must be unaffected.
  db.exec('DELETE FROM findings_publications');
  const current = readCurrent(db);
  assert.deepEqual(current.rows.map((r) => r.identityFp), ['fp-a']);
  assert.equal(current.generation, 3, 'read off the live row, exactly as before 053');
  assert.equal(current.publication, null, 'and the missing record is reported as missing');
  db.close();
});

// ── 7. account scope (051) ──────────────────────────────────────────────────

test('ACCOUNT SCOPE: publishing account B — even an EMPTY roster — leaves account A live', () => {
  const db = freshDb();

  // A has a live roster.
  publish(db, [record('fp-a1', '1000000005000000'), record('fp-a2', '1000000004000000')], 0,
    PUBLISHED_AT, 'acct-A');
  const aBefore = readCurrent(db, 'acct-A');
  assert.deepEqual(aBefore.rows.map((r) => r.identityFp), ['fp-a1', 'fp-a2']);
  assert.equal(aBefore.generation, 0);

  // B publishes the EMPTY roster an account with no history legitimately
  // produces. THIS IS THE REGRESSION: before 051 the supersession stamp ran over
  // every live row on the device, so this call retired A's entire roster and
  // A's readCurrentGeneration then returned generation null.
  const bEmpty = publish(db, [], 0, '2026-08-26T09:00:00.000Z', 'acct-B');
  assert.deepEqual(bEmpty, { accountId: 'acct-B', inserted: 0, updated: 0, superseded: 0, generation: 0 });

  const aAfter = readCurrent(db, 'acct-A');
  assert.deepEqual(aAfter.rows.map((r) => r.identityFp), ['fp-a1', 'fp-a2'],
    "account B's publication must not touch account A's roster");
  assert.equal(aAfter.generation, 0, 'and A is still on its own generation, not null');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM findings WHERE account_id = 'acct-A' AND superseded_at_generation IS NOT NULL").get().n,
    0,
    'no row of A was stamped by a publication that was not A\'s',
  );

  // A non-empty B roster is equally inert against A.
  publish(db, [record('fp-b1', '1000000009000000')], 1, '2026-08-27T09:00:00.000Z', 'acct-B');
  assert.deepEqual(readCurrent(db, 'acct-A').rows.map((r) => r.identityFp), ['fp-a1', 'fp-a2']);
  assert.deepEqual(readCurrent(db, 'acct-B').rows.map((r) => r.identityFp), ['fp-b1']);
  db.close();
});

test('ACCOUNT SCOPE: two accounts may hold the SAME identity fingerprint at once', () => {
  // The engine's fingerprint hashes detector/entity/platform/metric/window/
  // direction/qualifier and NO account. The findings adapter addresses
  // account-level series as `account:<platform>`, so two accounts on one
  // platform genuinely produce equal fingerprints for the same window. With
  // identity_fp as the whole primary key, B's row UPSERTED over A's.
  const db = freshDb();
  const shared = 'fp-shared-identity';

  publish(db, [record(shared, '1000000005000000', { tier: 'notify' })], 0, PUBLISHED_AT, 'acct-A');
  publish(db, [record(shared, '1000000001000000', { tier: 'log' })], 0, '2026-08-26T09:00:00.000Z', 'acct-B');

  const rows = db.prepare(
    'SELECT account_id, tier, rank_score_micros FROM findings WHERE identity_fp = ? ORDER BY account_id'
  ).all(shared);
  assert.equal(rows.length, 2, 'both accounts keep their own row for the shared identity');
  assert.deepEqual(rows.map((r) => r.account_id), ['acct-A', 'acct-B']);
  assert.equal(rows[0].tier, 'notify', "account A's payload is intact");
  assert.equal(rows[1].tier, 'log', "account B's payload is its own");
  db.close();
});

test('ACCOUNT SCOPE: generations are per account, and reads refuse to run unscoped', () => {
  const db = freshDb();
  publish(db, [record('fp-a', '1000000005000000')], 0, PUBLISHED_AT, 'acct-A');
  publish(db, [record('fp-a', '1000000005000000')], 1, '2026-08-26T09:00:00.000Z', 'acct-A');
  publish(db, [record('fp-a', '1000000005000000')], 2, '2026-08-27T09:00:00.000Z', 'acct-A');

  // B has published nothing, so B's first generation is still 0 — A's three
  // publications did not advance a counter that is not A's.
  assert.doesNotThrow(() => publish(db, [record('fp-b', '1000000002000000')], 0, PUBLISHED_AT, 'acct-B'));
  assert.equal(readCurrent(db, 'acct-B').generation, 0);
  assert.equal(readCurrent(db, 'acct-A').generation, 2);

  // And A's own counter still has to advance.
  assert.throws(
    () => publish(db, [record('fp-a', '1000000005000000')], 2, PUBLISHED_AT, 'acct-A'),
    (err) => err.code === findings.ERROR_CODES.GENERATION,
  );

  for (const bad of [undefined, null, '', '   ', 42]) {
    assert.throws(
      () => findings.readCurrentGeneration({ db, accountId: bad }),
      (err) => err.code === findings.ERROR_CODES.ACCOUNT,
      `readCurrentGeneration must refuse accountId ${JSON.stringify(bad)}`,
    );
    assert.throws(
      () => findings.readRosterAtGeneration(0, { db, accountId: bad }),
      (err) => err.code === findings.ERROR_CODES.ACCOUNT,
    );
    assert.throws(
      // publishRoster directly: `publish()`'s default parameter would silently
      // substitute a valid id for `undefined` and prove nothing.
      () => findings.publishRoster({
        accountId: bad, records: [], findingsRoot: 'r', generation: 9,
        evaluatedOver: {}, publishedAt: PUBLISHED_AT,
      }, { db }),
      (err) => err.code === findings.ERROR_CODES.ACCOUNT,
    );
  }
  db.close();
});

test('ACCOUNT SCOPE: 051 parks unattributable rows in a sentinel nothing may publish into', () => {
  const db = freshDb();
  assert.equal(findings.FINDINGS_UNATTRIBUTED_ACCOUNT_ID, 'unattributed:pre-051');
  assert.throws(
    () => publish(db, [record('fp-x', '1000000001000000')], 0, PUBLISHED_AT,
      findings.FINDINGS_UNATTRIBUTED_ACCOUNT_ID),
    (err) => err.code === findings.ERROR_CODES.ACCOUNT,
    'the sentinel names rows whose account was never recorded; publishing into it would merge '
    + 'an unattributable history with a real account\'s',
  );
  // It stays READABLE, so a diagnostic can look at what 051 parked.
  assert.deepEqual(readCurrent(db, findings.FINDINGS_UNATTRIBUTED_ACCOUNT_ID).rows, []);
  db.close();
});

// ── 8. the address tuple reaches disk ───────────────────────────────────────

test('ADDRESS: the engine identity tuple is persisted, window included', () => {
  const db = freshDb();
  const rec = record('fp-addr', '1000000003000000');
  publish(db, [rec], 0, PUBLISHED_AT, ACCT, { identityTuples: [tuple('fp-addr')] });

  const row = Object.assign({}, db.prepare(
    'SELECT detector_id, entity, platform, metric, direction, qualifier, window_start, window_end'
    + ' FROM findings WHERE account_id = ? AND identity_fp = ?'
  ).get(ACCT, 'fp-addr'));
  assert.deepEqual(row, {
    detector_id: 'milestone-ladder',
    entity: 'Alpha',
    platform: 'spotify',
    metric: 'streams',
    direction: 'up',
    qualifier: '1000000000',
    // 045 stored NULL here on EVERY row: the R14 record carries no window, and
    // the tuple that does carry one was being discarded.
    window_start: '2026-08-01',
    window_end: '2026-08-07',
  });

  const read = readCurrent(db).rows[0];
  assert.deepEqual(read.address, {
    detectorId: 'milestone-ladder',
    entity: 'Alpha',
    platform: 'spotify',
    metric: 'streams',
    direction: 'up',
    qualifier: '1000000000',
  });
  assert.deepEqual(read.window, { start: '2026-08-01', end: '2026-08-07' });
  db.close();
});

test('ADDRESS: no tuples means NULL columns, never an invented address', () => {
  const db = freshDb();
  publish(db, [record('fp-bare', '1000000003000000')], 0);
  const row = db.prepare('SELECT * FROM findings WHERE identity_fp = ?').get('fp-bare');
  for (const col of ['detector_id', 'entity', 'platform', 'metric', 'direction', 'qualifier',
    'window_start', 'window_end']) {
    assert.equal(row[col], null, `${col} must stay NULL rather than be fabricated`);
  }
  assert.equal(readCurrent(db).rows[0].address, null);
  db.close();
});

test('ADDRESS: a half-supplied tuple set is refused, and a disagreeing window is refused', () => {
  const db = freshDb();
  // Two records, one tuple: the engine emits one tuple per record on every
  // non-throwing path, so this is a wiring defect and not a state of the data.
  assert.throws(
    () => publish(db, [record('fp-1', '1000000003000000'), record('fp-2', '1000000002000000')], 0,
      PUBLISHED_AT, ACCT, { identityTuples: [tuple('fp-1')] }),
    (err) => err.code === findings.ERROR_CODES.TUPLE,
  );
  // A caller-supplied window that disagrees with the fingerprinted one.
  const rec = record('fp-3', '1000000003000000', { window: { start: '2026-01-01', end: '2026-01-02' } });
  assert.throws(
    () => publish(db, [rec], 0, PUBLISHED_AT, ACCT, { identityTuples: [tuple('fp-3')] }),
    (err) => err.code === findings.ERROR_CODES.TUPLE,
  );
  // An out-of-domain direction.
  assert.throws(
    () => publish(db, [record('fp-4', '1000000003000000')], 0, PUBLISHED_AT, ACCT,
      { identityTuples: [tuple('fp-4', { direction: 'sideways' })] }),
    (err) => err.code === findings.ERROR_CODES.TUPLE,
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, 0, 'nothing was half-written');
  db.close();
});

test("ADDRESS: a missing qualifier is stored as '', the engine's one spelling of \"none\"", () => {
  const db = freshDb();
  publish(db, [record('fp-q', '1000000003000000')], 0, PUBLISHED_AT, ACCT,
    { identityTuples: [tuple('fp-q', { qualifier: null })] });
  const row = db.prepare('SELECT qualifier FROM findings WHERE identity_fp = ?').get('fp-q');
  assert.equal(row.qualifier, '',
    "a detector with no qualifier and one that set '' must not be two addresses for one claim");
  db.close();
});

// ── 9. the day-key domain is the engine's ───────────────────────────────────

test('DAY KEYS: an impossible date is refused — the domain is the engine\'s calendar, not a regex', () => {
  const db = freshDb();
  // Every one of these matches /^\d{4}-\d{2}-\d{2}$/ and NONE of them is a day.
  // The engine admits a window only when dayKey(v) === v, so a write model that
  // accepted them was strictly more permissive than the engine that produced
  // the value it was storing.
  for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2025-02-29']) {
    assert.throws(
      () => publish(db, [record('fp-day', '1000000003000000', { window: { start: bad, end: '2026-12-31' } })], 0),
      (err) => err.code === findings.ERROR_CODES.RECORD,
      `${bad} is not a calendar day and must be refused`,
    );
    assert.throws(
      () => publish(db, [record('fp-day', '1000000003000000')], 0, PUBLISHED_AT, ACCT,
        { identityTuples: [tuple('fp-day', { window: { start: bad, end: '2026-12-31' } })] }),
      (err) => err.code === findings.ERROR_CODES.TUPLE,
    );
  }
  // A leap day that IS real still gets in.
  assert.doesNotThrow(
    () => publish(db, [record('fp-leap', '1000000003000000',
      { window: { start: '2028-02-29', end: '2028-03-01' } })], 0),
  );
  db.close();
});
