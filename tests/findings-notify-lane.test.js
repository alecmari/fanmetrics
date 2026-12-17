'use strict';

// ---------------------------------------------------------------------------
// U5 — migration 046 (`finding_notifications`) and the read-side notify lane.
//
// What this file proves:
//   1. 046 applies idempotently.
//   2. 046 applies on the FRESH-041 fixture (no FK to 042/043/044, no FK at all).
//   3. BUDGET: at most 3 notify presentations per decide, taken in PUBLISHED order.
//   4. DETERMINISM: the publish-call order cannot change the winners.
//   5. PER-ENTITY: at most one notify seat per entity; a lower-scoring finding
//      for a DIFFERENT entity seats ahead of a second same-entity one.
//   6. RE-NOTIFY SUPPRESSION: an identity that already interrupted never
//      interrupts again, keeps its original first_notified_generation, and
//      consumes no seat.
//   7. R16 GUARD: `findings` is byte-identical before and after a decide, and
//      `findings_root` is unchanged.
//   8. The lane source reads no clock and sorts nothing.
//   9. decideNotifications NEVER THROWS.
//  10. `finding_notifications` is structurally unpublishable with no sync edit.
//  11. An unresolvable-entity notify row is demoted honestly, not seated.
//  12. A generation mismatch refuses and writes nothing.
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
const notifyLane = require('../electron/v2/findings/notify-lane');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'findings-046-'));
let dbCounter = 0;
const newDbPath = () => path.join(TEST_BASE, `notify-${(dbCounter += 1)}.sqlite`);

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
// 20-digit COMPLEMENTED score, ':', then the identity fingerprint. BigInt
// throughout — a micros score routinely exceeds 2^53.
const ORDER_KEY_DIGITS = 20;
const ORDER_KEY_MAX = 10n ** BigInt(ORDER_KEY_DIGITS) - 1n;
const buildOrderKey = (scoreMicros, identityFp) =>
  `${(ORDER_KEY_MAX - BigInt(scoreMicros)).toString().padStart(ORDER_KEY_DIGITS, '0')}:${identityFp}`;

function record(identityFp, scoreMicros, overrides = {}) {
  return Object.assign({
    schemaVersion: 'findings-v1',
    identityFp,
    tier: 'notify',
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
const DECIDED_AT = '2026-08-25T12:00:01.000Z';

/** The account every single-account fixture in this file publishes for. */
const ACCT = 'acct-notify';

function publish(db, records, generation, accountId = ACCT) {
  return findings.publishRoster({
    accountId,
    records,
    findingsRoot: 'root-' + generation,
    generation,
    evaluatedOver: { u: ['obs-1'], generation },
    publishedAt: PUBLISHED_AT,
  }, { db });
}

/** decideNotifications, with the account every fixture here decides for. */
function decide(input) {
  return notifyLane.decideNotifications(Object.assign({ accountId: ACCT }, input));
}

const tuple = (identityFp, entity, detectorId = 'det-delta') => ({
  identityFp,
  detectorId,
  entity,
  platform: 'spotify',
  metric: 'followers',
  window: { start: '2026-08-01', end: '2026-08-07' },
  direction: 'up',
  qualifier: null,
});

/** Scores are BASE - i so array index i is exactly published rank i. */
const BASE_SCORE = 9007199254740993n * 1000n; // deliberately beyond 2^53
const scoreAt = (i) => (BASE_SCORE - BigInt(i)).toString();

function notificationRows(db, accountId = ACCT) {
  return db.prepare(
    `SELECT identity_fp, entity, detector_id, presented_tier, engine_tier,
            demotion_reason, first_notified_generation, decided_at_generation, decided_at
       FROM finding_notifications
      WHERE account_id = ?
      ORDER BY identity_fp COLLATE BINARY`
  ).all(accountId);
}

const byFp = (rows) => new Map(rows.map((r) => [r.identity_fp, r]));

// ── 1. migration idempotency ────────────────────────────────────────────────

test('046 applies once and is idempotent — a second run changes nothing', () => {
  const dbPath = newDbPath();
  const db = new DatabaseSync(dbPath);
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });

  const shape = () => db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'finding_notifications' ORDER BY type, name"
  ).all();
  const first = shape();
  assert.ok(first.some((o) => o.type === 'table' && o.name === 'finding_notifications'),
    '046 must materialize finding_notifications');

  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  assert.deepEqual(shape(), first, 'a second migration run must not alter the 046 objects');

  const ledger = db.prepare(
    "SELECT COUNT(*) AS n FROM schema_migrations WHERE name = '046_finding_notifications.sql'"
  ).get();
  assert.equal(ledger.n, 1, '046 must be recorded exactly once');
  db.close();
});

// ── 2. FRESH-041 ────────────────────────────────────────────────────────────

test('046 applies on a FRESH-041 database (no foreign keys to 042/043/044 — or anything)', () => {
  // The FRESH-041 shape from tests/fu-sy-6-migration-freeze.test.js: every
  // migration EXCEPT the three frozen sync files, applied by hand.
  const FROZEN = ['042_observations_import_runs.sql', '043_sync_outbox.sql', '044_sync_pull.sql'];
  const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');
  const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();

  const db = new DatabaseSync(newDbPath());
  applyPragmas(db);
  for (const f of files) {
    if (FROZEN.includes(f)) continue;
    db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
  }
  const row = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='finding_notifications'"
  ).get();
  assert.ok(row && row.ok === 1, '046 must materialize without 042/043/044 present');

  const fks = db.prepare("SELECT * FROM pragma_foreign_key_list('finding_notifications')").all();
  assert.deepEqual(fks, [], '046 must declare NO foreign keys');
  db.close();
});

// ── 3. budget ───────────────────────────────────────────────────────────────

test('BUDGET: exactly the first three notify findings in PUBLISHED order are seated', () => {
  const db = freshDb();
  const records = [];
  const tuples = [];
  for (let i = 0; i < 10; i += 1) {
    records.push(record(`fp-${i}`, scoreAt(i)));
    tuples.push(tuple(`fp-${i}`, `entity-${i}`));
  }
  publish(db, records, 1);

  const out = decide({
    generation: 1, decidedAt: DECIDED_AT, identityTuples: tuples, db,
  });
  assert.equal(out.ok, true);
  assert.equal(notifyLane.NOTIFY_BUDGET, 3);
  assert.equal(out.notified, 3);
  assert.equal(out.demoted, 7);

  const rows = byFp(notificationRows(db));
  for (let i = 0; i < 10; i += 1) {
    const r = rows.get(`fp-${i}`);
    assert.equal(r.engine_tier, 'notify');
    if (i < 3) {
      assert.equal(r.presented_tier, 'notify', `fp-${i} must be seated`);
      assert.equal(r.demotion_reason, null);
      assert.equal(r.first_notified_generation, 1);
    } else {
      assert.equal(r.presented_tier, 'badge', `fp-${i} must be demoted`);
      assert.equal(r.demotion_reason, 'budget');
      assert.equal(r.first_notified_generation, null);
    }
    assert.equal(r.entity, `entity-${i}`);
    assert.equal(r.detector_id, 'det-delta');
    assert.equal(r.decided_at_generation, 1);
    assert.equal(r.decided_at, DECIDED_AT);
  }

  // Re-deciding the SAME generation is idempotent: identical rows, no new seats.
  const before = notificationRows(db);
  const again = decide({
    generation: 1, decidedAt: DECIDED_AT, identityTuples: tuples, db,
  });
  assert.equal(again.ok, true);
  assert.equal(again.notified, 3, 'a re-decide grants no new seats');
  assert.deepEqual(notificationRows(db), before, 'a re-decide must be byte-identical');
  db.close();
});

// ── 4. determinism ──────────────────────────────────────────────────────────

test('DETERMINISM: shuffling the publish input cannot change the three winners', () => {
  const mk = (order) => {
    const db = freshDb();
    const records = order.map((i) => record(`fp-${i}`, scoreAt(i)));
    const tuples = order.map((i) => tuple(`fp-${i}`, `entity-${i}`));
    publish(db, records, 1);
    const out = decide({
      generation: 1, decidedAt: DECIDED_AT, identityTuples: tuples, db,
    });
    assert.equal(out.ok, true);
    // Winners are read back in the STORED order, not the call order.
    const winners = db.prepare(
      `SELECT n.identity_fp AS fp, f.rank_score_micros AS score
         FROM findings f JOIN finding_notifications n ON n.account_id = f.account_id AND n.identity_fp = f.identity_fp
        WHERE n.presented_tier = 'notify'
        ORDER BY f.order_key COLLATE BINARY, f.identity_fp COLLATE BINARY`
    ).all();
    db.close();
    return winners;
  };

  const sorted = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const shuffled = [7, 2, 9, 0, 5, 1, 8, 3, 6, 4];
  const a = mk(sorted);
  const b = mk(shuffled);
  assert.deepEqual(a.map((r) => r.fp), ['fp-0', 'fp-1', 'fp-2']);
  assert.deepEqual(a, b, 'publish-call order must not affect the seating');
  // Scores compared as BigInt — they exceed 2^53 and are decimal STRINGS.
  assert.equal(BigInt(a[0].score) > BigInt(a[1].score), true);
  assert.equal(BigInt(a[1].score) > BigInt(a[2].score), true);
});

// ── 5. per-entity seats ─────────────────────────────────────────────────────

test('PER-ENTITY: one seat per entity, and a different entity seats ahead of a second same-entity finding', () => {
  const db = freshDb();
  const records = [];
  const tuples = [];
  for (let i = 0; i < 5; i += 1) {
    records.push(record(`fp-${i}`, scoreAt(i)));
    tuples.push(tuple(`fp-${i}`, 'entity-solo'));
  }
  publish(db, records, 1);
  const out = decide({
    generation: 1, decidedAt: DECIDED_AT, identityTuples: tuples, db,
  });
  assert.equal(out.ok, true);
  assert.equal(notifyLane.PER_ENTITY_NOTIFY_SEATS, 1);
  assert.equal(out.notified, 1, 'one entity may take only one seat');

  const rows = byFp(notificationRows(db));
  assert.equal(rows.get('fp-0').presented_tier, 'notify');
  for (let i = 1; i < 5; i += 1) {
    assert.equal(rows.get(`fp-${i}`).presented_tier, 'badge');
    assert.equal(rows.get(`fp-${i}`).demotion_reason, 'entity-seat');
  }
  db.close();

  // A LOWER-scoring finding for a different entity seats ahead of the second
  // same-entity one: order is consumed, but the entity seat is what blocks.
  const db2 = freshDb();
  publish(db2, [
    record('fp-a1', scoreAt(0)),
    record('fp-a2', scoreAt(1)),
    record('fp-b1', scoreAt(2)),
  ], 1);
  const out2 = decide({
    generation: 1,
    decidedAt: DECIDED_AT,
    identityTuples: [
      tuple('fp-a1', 'entity-a'), tuple('fp-a2', 'entity-a'), tuple('fp-b1', 'entity-b'),
    ],
    db: db2,
  });
  assert.equal(out2.ok, true);
  const rows2 = byFp(notificationRows(db2));
  assert.equal(rows2.get('fp-a1').presented_tier, 'notify');
  assert.equal(rows2.get('fp-a2').presented_tier, 'badge');
  assert.equal(rows2.get('fp-a2').demotion_reason, 'entity-seat');
  assert.equal(rows2.get('fp-b1').presented_tier, 'notify',
    'the lower-scoring different-entity finding takes the second seat');
  assert.equal(BigInt(scoreAt(1)) > BigInt(scoreAt(2)), true, 'fp-a2 really did outrank fp-b1');
  db2.close();
});

// ── 6. re-notify suppression ────────────────────────────────────────────────

test('RE-NOTIFY: an identity that already interrupted never interrupts again and consumes no seat', () => {
  const db = freshDb();
  const gen0Records = [];
  const gen0Tuples = [];
  for (let i = 0; i < 3; i += 1) {
    gen0Records.push(record(`old-${i}`, scoreAt(i)));
    gen0Tuples.push(tuple(`old-${i}`, `entity-old-${i}`));
  }
  publish(db, gen0Records, 0);
  const first = decide({
    generation: 0, decidedAt: DECIDED_AT, identityTuples: gen0Tuples, db,
  });
  assert.equal(first.ok, true);
  assert.equal(first.notified, 3);

  const gen1Records = gen0Records.slice();
  const gen1Tuples = gen0Tuples.slice();
  for (let i = 0; i < 3; i += 1) {
    gen1Records.push(record(`new-${i}`, scoreAt(10 + i)));
    gen1Tuples.push(tuple(`new-${i}`, `entity-new-${i}`));
  }
  publish(db, gen1Records, 1);
  const second = decide({
    generation: 1, decidedAt: '2026-08-26T09:00:00.000Z', identityTuples: gen1Tuples, db,
  });
  assert.equal(second.ok, true);
  assert.equal(second.notified, 3, 'the three NEW findings take the three seats');

  const rows = byFp(notificationRows(db));
  for (let i = 0; i < 3; i += 1) {
    const old = rows.get(`old-${i}`);
    assert.equal(old.presented_tier, 'badge');
    assert.equal(old.demotion_reason, 'already-notified');
    assert.equal(old.first_notified_generation, 0, 'first_notified_generation is write-once');
    assert.equal(old.decided_at_generation, 1);

    const fresh = rows.get(`new-${i}`);
    assert.equal(fresh.presented_tier, 'notify');
    assert.equal(fresh.demotion_reason, null);
    assert.equal(fresh.first_notified_generation, 1);
  }
  db.close();
});

// ── 7. R16 guard: findings is untouched ─────────────────────────────────────

test('R16 GUARD: a decide leaves findings byte-identical — tier, status and findings_root included', () => {
  const db = freshDb();
  const records = [];
  const tuples = [];
  for (let i = 0; i < 6; i += 1) {
    records.push(record(`fp-${i}`, scoreAt(i), {
      tier: i % 3 === 0 ? 'notify' : (i % 3 === 1 ? 'badge' : 'log'),
      status: i === 5 ? 'suppressed' : 'active',
    }));
    tuples.push(tuple(`fp-${i}`, `entity-${i}`));
  }
  publish(db, records, 1);

  const snapshot = () => db.prepare('SELECT * FROM findings ORDER BY identity_fp COLLATE BINARY').all();
  const before = snapshot();
  const rootBefore = db.prepare(
    'SELECT findings_root FROM findings ORDER BY identity_fp COLLATE BINARY LIMIT 1'
  ).get().findings_root;

  const out = decide({
    generation: 1, decidedAt: DECIDED_AT, identityTuples: tuples, db,
  });
  assert.equal(out.ok, true);

  assert.deepEqual(snapshot(), before,
    'the notify lane must never write findings — tier is a member of the hashed R14 record');
  assert.equal(
    db.prepare('SELECT findings_root FROM findings ORDER BY identity_fp COLLATE BINARY LIMIT 1').get().findings_root,
    rootBefore,
    'findings_root must be unchanged',
  );

  // …and the presentation of non-notify tiers is a straight passthrough,
  // with a suppressed finding presented as log.
  const rows = byFp(notificationRows(db));
  assert.equal(rows.get('fp-1').presented_tier, 'badge');
  assert.equal(rows.get('fp-1').demotion_reason, null);
  assert.equal(rows.get('fp-2').presented_tier, 'log');
  assert.equal(rows.get('fp-5').engine_tier, 'log');
  assert.equal(rows.get('fp-5').presented_tier, 'log', 'a suppressed finding is presented as log');
  db.close();
});

// ── 8. clock-free / sort-free source ────────────────────────────────────────

test('the lane source reads no clock, rolls no dice, and sorts nothing', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'findings', 'notify-lane.js'), 'utf8'
  );
  const code = source
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');

  for (const banned of ['Date.now', 'new Date(', 'Math.random', 'localeCompare', 'toLocale']) {
    assert.equal(code.includes(banned), false, `notify-lane.js must not use ${banned}`);
  }
  assert.equal(/\.sort\(\s*\)/.test(code), false, 'no comparatorless .sort()');
  assert.equal(/\.sort\(/.test(code), false, 'the lane consumes the stored order and sorts nothing');
  // and it never issues an UPDATE against findings.
  assert.equal(/UPDATE\s+findings/i.test(code), false, 'the lane must never UPDATE findings');
});

// ── 9. never throws ─────────────────────────────────────────────────────────

test('decideNotifications NEVER THROWS', () => {
  assert.equal(notifyLane.decideNotifications(undefined).ok, false);
  assert.equal(notifyLane.decideNotifications({}).ok, false);
  assert.equal(notifyLane.decideNotifications({ accountId: ACCT, generation: 0 }).ok, false);
  assert.equal(notifyLane.decideNotifications({
    accountId: ACCT, generation: 0, decidedAt: 'nope',
  }).ok, false);
  // The account is not optional: a notify budget and an entity seat belong to
  // exactly one account, so a decide that does not name one is not a decide.
  assert.equal(notifyLane.decideNotifications({ generation: 0, decidedAt: DECIDED_AT }).ok, false);
  assert.equal(notifyLane.decideNotifications({
    accountId: '   ', generation: 0, decidedAt: DECIDED_AT,
  }).ok, false);

  const db = freshDb();

  // a broken handle is reported, not thrown.
  const broken = decide({
    generation: 0,
    decidedAt: DECIDED_AT,
    db: { prepare() { throw new Error('boom'); }, exec() { throw new Error('boom'); } },
  });
  assert.equal(broken.ok, false);
  assert.match(broken.reason, /boom/);

  assert.equal(decide({
    generation: 0, decidedAt: DECIDED_AT, identityTuples: 'not-an-array', db,
  }).ok, false);
  db.close();
});

// ── 10. structurally unpublishable ──────────────────────────────────────────

test('finding_notifications is unpublishable with NO edit to the sync layer', () => {
  assert.deepEqual([...neverPublish.PUBLISHABLE_TABLES], ['observations'],
    'the permit list is exactly observations — 046 adds nothing to it');
  assert.equal(neverPublish.isPublishable('finding_notifications'), false);
  assert.throws(
    () => neverPublish.assertPublishable('finding_notifications'),
    (err) => err.code === neverPublish.CODES.NOT_PERMITTED,
    'assertPublishable must refuse finding_notifications on the fail-closed permit list',
  );

  const laneSource = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'findings', 'notify-lane.js'), 'utf8'
  );
  assert.equal(/require\(['"]\.\.\/sync\//.test(laneSource), false,
    'the lane requires nothing from the sync layer');
});

// ── 11. entity-unresolved ───────────────────────────────────────────────────

test('a notify finding with no tuple and no stored entity is demoted to badge/entity-unresolved', () => {
  const db = freshDb();
  publish(db, [record('fp-known', scoreAt(0)), record('fp-orphan', scoreAt(1))], 1);

  const out = decide({
    generation: 1,
    decidedAt: DECIDED_AT,
    identityTuples: [tuple('fp-known', 'entity-known')],
    db,
  });
  assert.equal(out.ok, true);
  assert.equal(out.notified, 1);

  const rows = byFp(notificationRows(db));
  assert.equal(rows.get('fp-known').presented_tier, 'notify');
  const orphan = rows.get('fp-orphan');
  assert.equal(orphan.presented_tier, 'badge');
  assert.equal(orphan.demotion_reason, 'entity-unresolved');
  assert.equal(orphan.entity, null, 'no entity is ever invented to satisfy the seat');
  assert.equal(orphan.first_notified_generation, null);

  // 046 refuses a seated notify row that has no entity, so the rule is not just
  // a code convention.
  assert.throws(() => db.prepare(
    `INSERT INTO finding_notifications
       (account_id, identity_fp, entity, detector_id, presented_tier, engine_tier, demotion_reason,
        first_notified_generation, decided_at_generation, decided_at)
     VALUES ('acct-notify', 'fp-bad', NULL, NULL, 'notify', 'notify', NULL, 1, 1, ?)`
  ).run(DECIDED_AT));
  db.close();
});

// ── 12. generation mismatch ─────────────────────────────────────────────────

test('a generation mismatch refuses and writes nothing', () => {
  const db = freshDb();
  publish(db, [record('fp-0', scoreAt(0))], 4);

  const out = decide({
    generation: 3, decidedAt: DECIDED_AT, identityTuples: [tuple('fp-0', 'entity-0')], db,
  });
  assert.equal(out.ok, false);
  assert.match(out.reason, /generation mismatch/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM finding_notifications').get().n, 0,
    'a refused decide writes no rows');
  db.close();
});

// ── 13. an EMPTY roster is a successful zero-decision pass ──────────────────

test('EMPTY ROSTER: no live rows is ok:true with zero decisions — not a refusal', () => {
  const db = freshDb();

  // (a) nothing ever published for this account. `readCurrentGeneration` reports
  //     generation null, which the lane used to compare against the caller's 0
  //     and DECLINE — reporting notifyOk:false for a publication that had
  //     happened exactly as it should. An empty roster is a real, correct,
  //     zero-decision outcome; the generation check exists to stop the lane
  //     pairing ROWS from one generation with a NUMBER from another, and with no
  //     rows there is nothing to pair.
  const never = decide({ generation: 0, decidedAt: DECIDED_AT, db });
  assert.equal(never.ok, true, 'an empty roster is a successful zero-decision pass');
  assert.equal(never.notified, 0);
  assert.equal(never.demoted, 0);
  assert.deepEqual(never.decisions, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM finding_notifications').get().n, 0,
    'nothing to decide means nothing written — no row is invented for an absent finding');

  // (b) a roster that was published and then superseded by a published EMPTY
  //     roster. Rows still exist at generation 0; none is live; the generation
  //     being decided is 1.
  publish(db, [record('fp-0', scoreAt(0))], 0);
  assert.equal(decide({
    generation: 0, decidedAt: DECIDED_AT, identityTuples: [tuple('fp-0', 'entity-0')], db,
  }).notified, 1);
  publish(db, [], 1);
  const afterEmpty = decide({ generation: 1, decidedAt: '2026-08-26T09:00:00.000Z', db });
  assert.equal(afterEmpty.ok, true);
  assert.equal(afterEmpty.notified, 0);
  assert.equal(afterEmpty.demoted, 0);

  // The earlier decision row is untouched: presentation history outlives roster
  // churn, and an empty pass restates nothing.
  const rows = notificationRows(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].presented_tier, 'notify');
  assert.equal(rows[0].first_notified_generation, 0);
  assert.equal(rows[0].decided_at_generation, 0, 'an empty pass rewrites no decision');
  db.close();
});

// ── 14. seats are per account ───────────────────────────────────────────────

test("ACCOUNT SCOPE: one account cannot spend another's notify budget or entity seat", () => {
  const db = freshDb();
  const recs = [];
  const tuples = [];
  for (let i = 0; i < 4; i += 1) {
    recs.push(record(`fp-${i}`, scoreAt(i)));
    // The real adapter addresses every account-level series as
    // `account:<platform>`, so this collision is what actually happens in the
    // field once a second account exists.
    tuples.push(tuple(`fp-${i}`, 'account:spotify'));
  }

  publish(db, recs, 0, 'acct-A');
  publish(db, recs, 0, 'acct-B');

  const a = notifyLane.decideNotifications({
    accountId: 'acct-A', generation: 0, decidedAt: DECIDED_AT, identityTuples: tuples, db,
  });
  const b = notifyLane.decideNotifications({
    accountId: 'acct-B', generation: 0, decidedAt: DECIDED_AT, identityTuples: tuples, db,
  });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.notified, 1, 'one entity seat per account per decide');
  assert.equal(b.notified, 1, "account B's seat is its own, not one A already spent");

  const seats = db.prepare(
    "SELECT account_id, identity_fp FROM finding_notifications WHERE presented_tier = 'notify'"
    + ' ORDER BY account_id COLLATE BINARY'
  ).all();
  assert.deepEqual(seats.map((r) => r.account_id), ['acct-A', 'acct-B']);
  assert.equal(seats[0].identity_fp, 'fp-0');
  assert.equal(seats[1].identity_fp, 'fp-0',
    'the SAME identity fingerprint is seated independently for each account');
  db.close();
});
