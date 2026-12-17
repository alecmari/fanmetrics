'use strict';

// ---------------------------------------------------------------------------
// OBS-RM — the observations READ MODEL
// (electron/v2/read-models/observations-read-model.js).
//
// EVERY ROW THIS FILE READS WAS WRITTEN BY A REAL PRODUCTION WRITER. The three
// projections (Phases 1-3) and the write model's own `acceptObservation` seed
// the scratch database; nothing is hand-INSERTed into `observations`, because a
// hand-built row can satisfy a read model that would fail on the shape the app
// actually produces. (Two rows ARE hand-built: the `import_runs` ledger row the
// device-attribution test needs — it is a ledger, not evidence, and
// `startImportRun` is its own production writer — and the `sync_pull_quarantine`
// refusal row, whose production writer lives inside the pull transport's private
// batch transaction and cannot be called without a network seam.)
//
// WHAT IS PINNED
//   1. EMPTY — readable and holding nothing is `read:true, cells:0`, NEVER
//      `read:false`. The common state today.
//   2. UNREADABLE — a handle-less read is `read:false` with a reason, and it is
//      NOT the same object as (1).
//   3. THE TRAP — two captures in ONE cell at EQUAL quality with different
//      values: the write model's fail-safe keeps the OLDER row in the live slot
//      (`superseded_by IS NULL`) and stores the NEWER one subordinate. The read
//      model must report the NEWER one. This test computes BOTH readings and
//      asserts they DISAGREE, so it fails if the trap is ever re-introduced and
//      also fails if the fixture stops exercising the trap at all.
//   4. PHASES — snapshots / postMetrics / comments are separated by the
//      projections' own `metric_key` prefixes.
//   5. LANES — a locally-authored row reads `local` (its outbox op proves it);
//      a row with no authorship ledger reads `received`.
//   6. LOCAL-ONLY — a CSV/manual capture reads `local` on the local_only stamp
//      alone, with no outbox row anywhere.
//   7. SCOPE — a per-account read excludes another account's cells.
//   8. DEVICES / QUARANTINE — attribution only where a run recorded one, and the
//      refusal ledger is reported.
//
// All offline. No network, no Electron runtime, no browser.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { deriveDedupKey, derivePeriodBucket } = require('../src/shared/dedup-key');
const { deriveIdentity } = require('../src/shared/identity-census');
const { projectScrapeObservations } = require('../electron/v2/ingest/scrape-observations');
const {
  acceptObservation,
  startImportRun,
} = require('../electron/v2/write-models/observations');
const {
  loadObservationsEvidence,
  classifyPhase,
  PHASE_SNAPSHOTS,
  PHASE_POST_METRICS,
  PHASE_COMMENTS,
  LANE_LOCAL,
  LANE_RECEIVED,
  SYNC_ELIGIBILITY_LOCAL_ONLY,
  DEFAULT_SUBJECT_LIMIT,
  MAX_SUBJECT_LIMIT,
} = require('../electron/v2/read-models/observations-read-model');

// ── Harness (tests/scrape-observations-projection.test.js:44-56) ─────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'observations-read-model-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `obs-rm-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ── Fixtures ────────────────────────────────────────────────────────────────

const ACCOUNT_ID = 'acc-obsrm-0001';
const OTHER_ACCOUNT_ID = 'acc-obsrm-0002';
const SLOT = 'instagram_2';
const ORG_ID = 'org-obsrm-0001';
const DEVICE_ID = 'device-obsrm-writer';
const CAPTURED_AT = '2026-08-03T12:00:00.000Z';
const PERIOD_BUCKET = derivePeriodBucket(CAPTURED_AT);

const ACCOUNT = Object.freeze({
  id: ACCOUNT_ID,
  name: 'Green Door Artists',
  platforms: { [SLOT]: { enabled: true, username: 'greendoor' } },
});
const OTHER_ACCOUNT = Object.freeze({
  id: OTHER_ACCOUNT_ID,
  name: 'Second Artist',
  platforms: { [SLOT]: { enabled: true, username: 'secondartist' } },
});

const SUBJECT_REF = deriveIdentity(
  ACCOUNT_ID, ACCOUNT.name, SLOT, ACCOUNT.platforms[SLOT],
).subject_ref;

function writerWiring() {
  return () => ({
    settings: {},
    orgId: ORG_ID,
    deviceId: DEVICE_ID,
    installId: DEVICE_ID,
    adminWriterDeviceId: DEVICE_ID,
  });
}

/** Seed Phase 1 through the REAL projection writer. */
function projectSnapshots(db, account = ACCOUNT, over = {}) {
  return projectScrapeObservations({
    accountId: account.id,
    platform: SLOT,
    basePlatform: 'instagram',
    account,
    persistedEntry: {
      scraped_at: CAPTURED_AT,
      followers: 45230,
      followers_source: 'graph',
      following: 0,          // zero is not evidence — mints nothing
      total_posts: 312,
      monthly_listeners: 5000,
      ...over,
    },
    runId: 'run-obsrm-0001',
  }, { db, _resolveWiring: writerWiring() });
}

/**
 * A draft in the EXACT shape the projections build, for the metric key the
 * caller names. Used where a test needs a Phase 2 / Phase 3 key or a specific
 * quality without standing up the whole scraper fixture those projections read.
 * Every field spelling is copied from the projection that owns that phase.
 */
function draftFor(metricKey, over = {}) {
  return {
    dedup_key: deriveDedupKey({
      subject_kind: 'platform_account',
      subject_ref: over.subject_ref || SUBJECT_REF,
      metric: metricKey,
      period_kind: 'day',
      period_bucket: PERIOD_BUCKET,
      collector_id: 'scrape',
    }),
    subject_type: 'platform_account',
    subject_id: ACCOUNT_ID,
    subject_ref: SUBJECT_REF,
    platform_key: SLOT,
    metric_key: metricKey,
    org_id: ORG_ID,
    period_kind: 'day',
    period_bucket: PERIOD_BUCKET,
    value: 12,
    value_kind: 'count',
    captured_at: CAPTURED_AT,
    collector_kind: 'dom_scrape',
    collector_id: 'scrape',
    quality_kind: 'rounded',
    source_row_ref: `post_metric_points:${ACCOUNT_ID}:${SLOT}:p1:utcday:${PERIOD_BUCKET}`,
    sync_eligibility: 'eligible',
    ...over,
  };
}

/** The naive WRONG read, computed here so test 3 can prove the two disagree. */
function liveSlotValue(db, dedupKey) {
  const row = db.prepare(
    'SELECT value, capture_seq FROM observations WHERE dedup_key = ? AND superseded_by IS NULL',
  ).get(dedupKey);
  return row || null;
}

// ── 1. Honest empty ─────────────────────────────────────────────────────────

test('OBS-RM empty: a readable table holding nothing is read:true with 0 cells', () => {
  const db = freshDb();
  const vm = loadObservationsEvidence(null, { db });

  assert.equal(vm.read, true, 'the table WAS read — "nothing crossed" is a real answer');
  assert.equal(vm.reason, null);
  assert.deepEqual(vm.totals, { cells: 0, rows: 0, supersededRows: 0, subjects: 0 });
  assert.deepEqual(vm.lanes, []);
  assert.deepEqual(vm.devices, []);
  assert.deepEqual(vm.subjects, []);
  assert.equal(vm.latestArrival, null);
  for (const phase of [PHASE_SNAPSHOTS, PHASE_POST_METRICS, PHASE_COMMENTS]) {
    assert.equal(vm.phases[phase].cells, 0, `${phase} must report 0, not be absent`);
    assert.equal(vm.phases[phase].latestReceivedAt, null);
  }
  // 044 exists on a migrated DB, so the ledger is REPORTED (and empty) rather
  // than null — "no refusals" and "we did not look" are different claims.
  assert.ok(vm.quarantine, 'the quarantine ledger is reported on a 044-migrated DB');
  assert.equal(vm.quarantine.rows, 0);
});

test('OBS-RM empty: the empty VM is a FRESH object, never a shared literal', () => {
  const db = freshDb();
  const a = loadObservationsEvidence(null, { db });
  const b = loadObservationsEvidence(null, { db });
  assert.notEqual(a, b);
  assert.notEqual(a.phases, b.phases);
  a.totals.cells = 99;
  assert.equal(b.totals.cells, 0, 'one caller mutating its VM must not move another\'s');
});

// ── 2. Unreadable is NOT empty ──────────────────────────────────────────────

test('OBS-RM unreadable: no database is read:false, distinct from an empty table', () => {
  // `db: null` falls through to the singleton, which is not bootstrapped in
  // this process — so the read model takes its own no-database branch.
  const vm = loadObservationsEvidence(null, {});
  assert.equal(vm.read, false, 'a failed read must NEVER present as "no evidence"');
  assert.ok(typeof vm.reason === 'string' && vm.reason.length > 0);
  assert.equal(vm.totals.cells, 0);
});

// ===========================================================================
// 3. THE TRAP — MAX(capture_seq), NEVER `superseded_by IS NULL`
// ===========================================================================

test('OBS-RM trap: within a cell the NEWEST capture_seq wins, not the live slot', () => {
  const db = freshDb();

  // Capture A — the incumbent. Quality `rounded`.
  const first = acceptObservation(draftFor('followers', { value: 100 }), {
    db, receivedAt: '2026-08-03T12:05:00.000Z',
  });
  assert.equal(first.disposition, 'inserted_live');
  assert.equal(first.capture_seq, 1);

  // Capture B — SAME cell, EQUAL quality, DIFFERENT value. This is write-model
  // branch 6, the OC-1 equal-quality FAIL-SAFE: the incumbent stays live and
  // the newer capture is stored SUBORDINATE.
  const second = acceptObservation(draftFor('followers', { value: 175 }), {
    db, receivedAt: '2026-08-03T18:00:00.000Z',
  });
  assert.equal(second.disposition, 'stored_subordinate',
    'the fixture must actually exercise the fail-safe, or this test proves nothing');
  assert.equal(second.branch, 6);
  assert.equal(second.capture_seq, 2);

  const dedupKey = draftFor('followers').dedup_key;

  // The NAIVE reading, computed here. It returns the OLDER capture.
  const naive = liveSlotValue(db, dedupKey);
  assert.equal(naive.value, 100, '`superseded_by IS NULL` hands back capture A');
  assert.equal(naive.capture_seq, 1);

  // The READ MODEL's reading. One cell, and its facts are capture B's.
  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.read, true);
  assert.equal(vm.totals.cells, 1, 'two rows, ONE evidence cell');
  assert.equal(vm.totals.rows, 2, 'the losing row is still stored — append-only');
  assert.equal(vm.totals.supersededRows, 1);
  assert.equal(vm.phases[PHASE_SNAPSHOTS].cells, 1);

  // The arrival the read model reports is capture B's receiver clock, which is
  // the whole point: the naive read would have reported capture A's.
  assert.equal(vm.latestArrival.receivedAt, '2026-08-03T18:00:00.000Z',
    'the read model must report the NEWEST capture in the cell (capture_seq 2), '
    + 'not the row that happens to own the uniqueness slot');
  assert.equal(vm.phases[PHASE_SNAPSHOTS].latestReceivedAt, '2026-08-03T18:00:00.000Z');

  // And the two readings genuinely DISAGREE — so a regression to
  // `superseded_by IS NULL` cannot pass this file.
  assert.notEqual(
    naive.capture_seq,
    second.capture_seq,
    'the fixture must leave the live slot and the newest capture on DIFFERENT rows',
  );
});

test('OBS-RM trap: the read model source contains no `superseded_by IS NULL` predicate', () => {
  // A source read, deliberately. The behavioural test above is the real guard,
  // but a future edit could add a SECOND query with the wrong predicate that the
  // fixture above does not happen to route through.
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'read-models', 'observations-read-model.js'),
    'utf8',
  );
  // Strip block and line comments — the header DESCRIBES the trap at length and
  // must be allowed to name it.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/superseded_by\s+IS\s+NULL/i.test(code),
    'the read side must never SELECT on the live-cell predicate — see the header');
  assert.ok(/MAX\(capture_seq\)/i.test(code),
    'the live-cell CTE must select MAX(capture_seq)');
});

// ── 4. Phases ───────────────────────────────────────────────────────────────

test('OBS-RM phases: classifyPhase maps the projections\' own metric-key spellings', () => {
  assert.equal(classifyPhase('followers'), PHASE_SNAPSHOTS);
  assert.equal(classifyPhase('monthly_listeners'), PHASE_SNAPSHOTS);
  assert.equal(classifyPhase('post:abc123:likes'), PHASE_POST_METRICS);
  assert.equal(classifyPhase('comment:abc123:c9'), PHASE_COMMENTS);
  // Defensive, not a claim about a real key: an unknown shape counts somewhere
  // visible rather than being dropped.
  assert.equal(classifyPhase(''), PHASE_SNAPSHOTS);
  assert.equal(classifyPhase(null), PHASE_SNAPSHOTS);
});

test('OBS-RM phases: real projection rows land in the three phase buckets', () => {
  const db = freshDb();

  // Phase 1 — through the REAL projection writer.
  const projected = projectSnapshots(db);
  assert.equal(projected.ok, true);
  assert.equal(projected.minted, 3, 'followers + total_posts + monthly_listeners (0 following)');

  // Phases 2 and 3 — through the write model, in the projections' own key shape.
  acceptObservation(draftFor('post:p1:likes', { value: 41 }), {
    db, receivedAt: '2026-08-03T12:10:00.000Z',
  });
  acceptObservation(draftFor('post:p1:comments', { value: 3 }), {
    db, receivedAt: '2026-08-03T12:10:01.000Z',
  });
  acceptObservation(draftFor('comment:p1:c9', {
    value: 1, value_kind: 'presence', quality_detail: '{"a":"someone"}',
  }), { db, receivedAt: '2026-08-03T12:10:02.000Z' });

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.read, true);
  assert.equal(vm.phases[PHASE_SNAPSHOTS].cells, 3);
  assert.equal(vm.phases[PHASE_POST_METRICS].cells, 2);
  assert.equal(vm.phases[PHASE_COMMENTS].cells, 1);
  assert.equal(vm.totals.cells, 6);
  assert.equal(vm.totals.supersededRows, 0, 'six distinct cells supersede nothing');

  // Per-phase arrival stamps are that phase's own, not the set's.
  assert.equal(vm.phases[PHASE_COMMENTS].latestReceivedAt, '2026-08-03T12:10:02.000Z');
  assert.equal(vm.phases[PHASE_COMMENTS].latestCapturedAt, CAPTURED_AT);
});

// ── 5 / 6. Lanes ────────────────────────────────────────────────────────────

test('OBS-RM lanes: a locally-authored row reads `local` — its outbox op proves it', () => {
  const db = freshDb();
  projectSnapshots(db);

  const outboxRows = db.prepare(
    "SELECT COUNT(*) AS n FROM sync_outbox WHERE table_name = 'observations'",
  ).get().n;
  assert.ok(outboxRows > 0, 'the fixture must actually have enqueued, or the lane proves nothing');

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.lanes.length, 1);
  assert.equal(vm.lanes[0].lane, LANE_LOCAL);
  assert.equal(vm.lanes[0].cells, 3);
  assert.deepEqual(vm.lanes[0].collectorIds, ['scrape']);
  assert.equal(vm.latestArrival.lane, LANE_LOCAL);
});

test('OBS-RM lanes: a row with no authorship ledger reads `received`', () => {
  const db = freshDb();
  projectSnapshots(db);

  // Simulate what the pull transport leaves behind: the observation is here,
  // but NOTHING in this workspace's ledgers claims authorship of it. Deleting
  // the outbox ops (a ledger, not evidence) reproduces exactly that state
  // without reaching into the pull transport's network seam.
  db.exec("DELETE FROM sync_outbox WHERE table_name = 'observations'");

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.lanes.length, 1);
  assert.equal(vm.lanes[0].lane, LANE_RECEIVED);
  assert.equal(vm.lanes[0].cells, 3);
  assert.equal(vm.latestArrival.lane, LANE_RECEIVED);
  assert.equal(vm.subjects[0].lane, LANE_RECEIVED);
});

test('OBS-RM lanes: a CSV/manual capture reads `local` on the local_only stamp alone', () => {
  const db = freshDb();

  // Owner ruling §1.3: a csv_export capture is stamped local_only at BUILD time
  // and enqueues NOTHING. The lane must still name it as this workspace's own.
  const res = acceptObservation(draftFor('followers', {
    value: 900, collector_kind: 'csv_export', quality_kind: 'manual',
  }), { db, receivedAt: '2026-08-03T12:30:00.000Z' });
  assert.equal(res.written, 1);

  const stored = db.prepare('SELECT sync_eligibility FROM observations LIMIT 1').get();
  assert.equal(stored.sync_eligibility, SYNC_ELIGIBILITY_LOCAL_ONLY,
    'the read model\'s local_only spelling must match the write model\'s stamp');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE table_name='observations'").get().n,
    0,
    'a local_only row enqueues nothing — so the outbox cannot be what names it local',
  );

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.lanes.length, 1);
  assert.equal(vm.lanes[0].lane, LANE_LOCAL);
});

test('OBS-RM lanes: both lanes coexist and `received` is reported first', () => {
  const db = freshDb();
  projectSnapshots(db);
  // Strip authorship from the three projected cells → they read `received`.
  db.exec("DELETE FROM sync_outbox WHERE table_name = 'observations'");
  // Then author one more, locally.
  acceptObservation(draftFor('post:p1:likes', { value: 41 }), {
    db, receivedAt: '2026-08-04T09:00:00.000Z',
  });

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.lanes.length, 2);
  assert.equal(vm.lanes[0].lane, LANE_RECEIVED, 'received sorts first — it is the answer this surface exists for');
  assert.equal(vm.lanes[0].cells, 3);
  assert.equal(vm.lanes[1].lane, LANE_LOCAL);
  assert.equal(vm.lanes[1].cells, 1);
  // One subject, cells on both lanes → `mixed`, never whichever row read last.
  assert.equal(vm.subjects.length, 1);
  assert.equal(vm.subjects[0].lane, 'mixed');
  assert.equal(vm.subjects[0].subjectRef, SUBJECT_REF);
});

// ── 7. Scope ────────────────────────────────────────────────────────────────

test('OBS-RM scope: a per-account read excludes another account\'s cells', () => {
  const db = freshDb();
  projectSnapshots(db, ACCOUNT);
  projectSnapshots(db, OTHER_ACCOUNT, { followers: 700, total_posts: 12, monthly_listeners: 90 });

  const deviceWide = loadObservationsEvidence(null, { db });
  assert.equal(deviceWide.totals.cells, 6, 'device-wide sees both accounts');
  assert.equal(deviceWide.totals.subjects, 2);
  assert.equal(deviceWide.subjects.length, 2);

  const scoped = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(scoped.accountId, ACCOUNT_ID);
  assert.equal(scoped.totals.cells, 3);
  assert.equal(scoped.totals.subjects, 1);
  assert.equal(scoped.subjects.length, 1);
  assert.equal(scoped.subjects[0].subjectId, ACCOUNT_ID);
});

test('OBS-RM scope: an account with no rows is read:true with 0 cells, not read:false', () => {
  const db = freshDb();
  projectSnapshots(db, ACCOUNT);
  const vm = loadObservationsEvidence(OTHER_ACCOUNT_ID, { db });
  assert.equal(vm.read, true);
  assert.equal(vm.accountId, OTHER_ACCOUNT_ID);
  assert.equal(vm.totals.cells, 0);
});

// ── 8. Devices, roster cap, quarantine ──────────────────────────────────────

test('OBS-RM devices: no run recorded ⇒ ONE null-device bucket that says why', () => {
  const db = freshDb();
  projectSnapshots(db);

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.devices.length, 1);
  assert.equal(vm.devices[0].deviceId, null,
    'observations carries no origin-device column — the projections open no import run');
  assert.equal(vm.devices[0].basis, 'not-recorded');
  assert.equal(vm.devices[0].cells, 3);
});

test('OBS-RM devices: a row joined to an import run reports that run\'s device_id', () => {
  const db = freshDb();
  // `startImportRun` is the production writer for the ledger.
  const run = startImportRun(
    { source_kind: 'csv', device_id: 'device-obsrm-partner', org_id: ORG_ID },
    { db, startedAt: '2026-08-03T11:00:00.000Z' },
  );
  assert.ok(run && run.ok);

  acceptObservation(draftFor('followers', { value: 500, import_run_id: run.id }), {
    db, receivedAt: '2026-08-03T12:00:00.000Z',
  });

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(vm.devices.length, 1);
  assert.equal(vm.devices[0].deviceId, 'device-obsrm-partner');
  assert.equal(vm.devices[0].basis, 'import-run');
});

test('OBS-RM devices: cells split across BOTH lanes report `mixed`, symmetrically regardless of order (N1)', () => {
  const db = freshDb();

  // Two devices, each holding one LOCAL cell and one RECEIVED cell, built in
  // MIRROR-IMAGE order: device A sees its local cell first and its received
  // cell second; device B sees the exact reverse. Before the fix, the device
  // bucket's `lane` was set once at creation and never revisited, so it
  // silently kept whichever lane happened to be recorded FIRST forever and
  // could never become `mixed` — an order-dependent, asymmetric label. Both
  // of these logically-equivalent devices (same lane SET, different arrival
  // order) must classify identically as `mixed`.
  const runA = startImportRun(
    { source_kind: 'csv', device_id: 'device-obsrm-mixed-a', org_id: ORG_ID },
    { db, startedAt: '2026-08-03T10:00:00.000Z' },
  );
  assert.ok(runA && runA.ok);
  const runB = startImportRun(
    { source_kind: 'csv', device_id: 'device-obsrm-mixed-b', org_id: ORG_ID },
    { db, startedAt: '2026-08-03T10:00:01.000Z' },
  );
  assert.ok(runB && runB.ok);

  const stripOutbox = (metricKey, runId) => {
    db.prepare(
      "DELETE FROM sync_outbox WHERE table_name='observations' AND row_id IN "
      + '(SELECT id FROM observations WHERE metric_key = ? AND import_run_id = ?)',
    ).run(metricKey, runId);
  };

  // Device A: LOCAL cell ('followers') first, RECEIVED cell ('total_posts') second.
  const a1 = acceptObservation(draftFor('followers', { import_run_id: runA.id, subject_ref: `${SUBJECT_REF}-a` }), {
    db, receivedAt: '2026-08-03T11:00:00.000Z',
  });
  assert.equal(a1.written, 1);
  const a2 = acceptObservation(draftFor('total_posts', { import_run_id: runA.id, subject_ref: `${SUBJECT_REF}-a` }), {
    db, receivedAt: '2026-08-03T11:00:01.000Z',
  });
  assert.equal(a2.written, 1);
  stripOutbox('total_posts', runA.id);

  // Device B: the MIRROR IMAGE — RECEIVED cell ('followers') first, LOCAL cell
  // ('total_posts') second.
  const b1 = acceptObservation(draftFor('followers', { import_run_id: runB.id, subject_ref: `${SUBJECT_REF}-b` }), {
    db, receivedAt: '2026-08-03T11:00:02.000Z',
  });
  assert.equal(b1.written, 1);
  const b2 = acceptObservation(draftFor('total_posts', { import_run_id: runB.id, subject_ref: `${SUBJECT_REF}-b` }), {
    db, receivedAt: '2026-08-03T11:00:03.000Z',
  });
  assert.equal(b2.written, 1);
  stripOutbox('followers', runB.id);

  const vm = loadObservationsEvidence(ACCOUNT_ID, { db });
  const byId = new Map(vm.devices.map((d) => [d.deviceId, d]));
  assert.equal(
    byId.get('device-obsrm-mixed-a').lane, 'mixed',
    'local-then-received must not lock onto whichever lane was recorded first',
  );
  assert.equal(
    byId.get('device-obsrm-mixed-b').lane, 'mixed',
    'the mirror-image order (received-then-local) must classify equivalently, not as a single lane',
  );
});

test('OBS-RM roster: the subject list is capped, ordered newest-arrival-first, and says so', () => {
  const db = freshDb();
  // Three subjects, arriving in a known order.
  const stamps = ['2026-08-03T01:00:00.000Z', '2026-08-03T03:00:00.000Z', '2026-08-03T02:00:00.000Z'];
  stamps.forEach((receivedAt, i) => {
    const ref = `${SUBJECT_REF}-s${i}`;
    acceptObservation(draftFor('followers', {
      subject_ref: ref, dedup_key: deriveDedupKey({
        subject_kind: 'platform_account',
        subject_ref: ref,
        metric: 'followers',
        period_kind: 'day',
        period_bucket: PERIOD_BUCKET,
        collector_id: 'scrape',
      }),
      value: 10 + i,
    }), { db, receivedAt });
  });
  assert.equal(
    db.prepare('SELECT COUNT(DISTINCT subject_ref) AS n FROM observations').get().n, 3,
    'the fixture must actually produce three subjects, or the cap proves nothing',
  );

  const all = loadObservationsEvidence(ACCOUNT_ID, { db });
  assert.equal(all.subjectsTruncated, false);
  assert.equal(all.subjects[0].latestReceivedAt, '2026-08-03T03:00:00.000Z',
    'newest arrival first');

  const capped = loadObservationsEvidence(ACCOUNT_ID, { db, subjectLimit: 1 });
  assert.equal(capped.subjects.length, 1);
  assert.equal(capped.subjectsTruncated, true, 'a truncated roster must SAY it was truncated');
  assert.equal(capped.totals.subjects, all.totals.subjects,
    'the TOTAL is not capped — only the roster is');
  // The clamp is the read model's own, independent of the boundary validator.
  assert.ok(DEFAULT_SUBJECT_LIMIT > 0 && MAX_SUBJECT_LIMIT >= DEFAULT_SUBJECT_LIMIT);
});

test('OBS-RM quarantine: a refused arrival is reported, not silently absent', () => {
  const db = freshDb();
  projectSnapshots(db);
  // The pull transport writes this row inside its own batch transaction, which
  // cannot be reached without a network seam — so the ledger row is built here.
  db.prepare(`
    INSERT INTO sync_pull_quarantine
      (org_key, server_rev, reason_code, reason_detail, payload_json, quarantined_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(ORG_ID, 42, 'ROW_INCOMPLETE', 'missing metric_key', '{}', '2026-08-05T00:00:00.000Z');

  const vm = loadObservationsEvidence(null, { db });
  assert.equal(vm.quarantine.rows, 1);
  assert.equal(vm.quarantine.latestAt, '2026-08-05T00:00:00.000Z');
  assert.deepEqual(vm.quarantine.reasons, [{ code: 'ROW_INCOMPLETE', count: 1 }]);
});

test('OBS-RM quarantine: it is reported on an EMPTY evidence table too', () => {
  // The case that matters most: nothing landed AND something was refused. A
  // panel that only reported what landed would be silent about exactly the rows
  // a person needs to see.
  const db = freshDb();
  db.prepare(`
    INSERT INTO sync_pull_quarantine
      (org_key, server_rev, reason_code, reason_detail, payload_json, quarantined_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(ORG_ID, 7, 'SUBJECT_UNRESOLVED', 'no local subject', '{}', '2026-08-05T01:00:00.000Z');

  const vm = loadObservationsEvidence(null, { db });
  assert.equal(vm.read, true);
  assert.equal(vm.totals.cells, 0);
  assert.equal(vm.quarantine.rows, 1);
});
