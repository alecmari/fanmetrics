'use strict';

// ---------------------------------------------------------------------------
// THE BOOT-TIME FINDINGS PASS — electron/v2/findings/boot-pass.js.
//
// THE DEFECT: `runFindingsEvaluation` had exactly one caller, the post-scrape
// hook in scraper-runner.js. A workspace that had not captured since the
// 051/053 merge therefore held no live roster and no publication record, and
// every findings widget on Today rendered an absence over a dataset that, when
// evaluated, yields hundreds of findings.
//
// What is pinned here, against a REAL migrated SQLite database and the REAL
// runner (no engine stub — a stubbed engine would prove only that this file
// can call a function):
//
//   1. SEATING. An account with capture history and NO publication row is
//      evaluated, and its findings and its 053 publication row both land.
//   2. STALENESS. Evidence newer than the publication re-evaluates; evidence
//      that is not, does not.
//   3. IDEMPOTENCE. Running the pass twice back to back seats no second
//      generation and changes no row — the scrape hook and this pass must be
//      able to coexist without fighting over the generation counter.
//   4. THE CAPTURE-TIME CALL SITE SURVIVES. This pass complements the scrape
//      hook; a change that deleted the hook in favour of it would be a
//      regression, so the call site is asserted to still exist.
//   5. THE MIGRATION GATE. Without `findings_publications` (053) nothing can
//      record that a pass ran, so the pass refuses rather than re-evaluating
//      every account on every boot forever.
//   6. RE-ENTRANCY. An overlapping call is refused, not queued.
//   7. SCOPE. Archived accounts are not evaluated.
//   8. CONTAINMENT. One account that fails does not cost the others.
//
// Offline: no network, no Electron runtime, no browser.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const {
  runFindingsBootPass, decideAccount, evidenceWatermark, BOOT_REASONS, DECISIONS, _resetForTest,
} = require('../electron/v2/findings/boot-pass');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'findings-boot-'));
process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const STAMP = '2026-01-01T00:00:00.000Z';

let dbCounter = 0;
function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `boot-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  return db;
}

function addAccount(db, accountId, name, archivedAt = null) {
  db.prepare(
    'INSERT INTO accounts (id, organization_id, name, revision, archived_at, created_at, updated_at)'
    + ' VALUES (?, NULL, ?, 0, ?, ?, ?)'
  ).run(accountId, name, archivedAt, STAMP, STAMP);
}

function addRelease(db, releaseId, accountId, title) {
  db.prepare(
    'INSERT INTO releases (id, account_id, persona_id, title, release_type, release_date, canonical_key,'
    + " payload_json, created_at, updated_at) VALUES (?, ?, NULL, ?, 'single', NULL, ?, '{}', ?, ?)"
  ).run(releaseId, accountId, title, `ck-${releaseId}`, STAMP, STAMP);
}

function addPoint(db, releaseId, day, streams, platform = 'spotify', payload = '{}') {
  db.prepare(
    'INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)'
    + ' VALUES (?, ?, ?, ?, ?, ?)'
  ).run(releaseId, platform, `${day}T12:00:00.000Z`, streams, 'test', payload);
}

/** Two releases, each crossing exactly one ladder rung between 01-01 and 01-03. */
function seedCrossings(db, accountId, name = null) {
  addAccount(db, accountId, name || `Fixture ${accountId}`);
  addRelease(db, `${accountId}-alpha`, accountId, 'Alpha');
  addRelease(db, `${accountId}-beta`, accountId, 'Beta');
  addPoint(db, `${accountId}-alpha`, '2026-01-01', 900);
  addPoint(db, `${accountId}-alpha`, '2026-01-03', 1200);
  addPoint(db, `${accountId}-beta`, '2026-01-01', 4900);
  addPoint(db, `${accountId}-beta`, '2026-01-03', 5200);
}

function publications(db) {
  return db.prepare('SELECT * FROM findings_publications ORDER BY account_id').all();
}

function liveFindings(db, accountId) {
  return db.prepare(
    'SELECT identity_fp, generation, first_seen_generation FROM findings'
    + ' WHERE account_id = ? AND superseded_at_generation IS NULL'
    + ' ORDER BY order_key COLLATE BINARY, identity_fp COLLATE BINARY'
  ).all(accountId);
}

/** A deterministic clock for the pass, so `published_at` is assertable. */
function clockAt(instant) { return () => instant; }

// ── 1 · SEATING WITHOUT A CAPTURE ────────────────────────────────────────────

test('boot pass seats a roster for an account with NO publication on record', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-1');

  assert.deepEqual(publications(db), [], 'the fixture starts with no publication — the defect condition');
  assert.deepEqual(liveFindings(db, 'acct-boot-1'), [], 'and with no findings');

  const summary = await runFindingsBootPass({ db }, { _now: clockAt('2026-02-01T00:00:00.000Z') });

  assert.equal(summary.ok, true);
  assert.equal(summary.evaluated, 1, 'the one non-archived account is evaluated');
  assert.equal(summary.failed, 0);
  assert.equal(summary.accounts[0].decision, DECISIONS.NO_PUBLICATION);
  assert.ok(summary.accounts[0].published > 0,
    `the crossing fixture must seat findings; got ${JSON.stringify(summary.accounts[0])}`);

  const rows = liveFindings(db, 'acct-boot-1');
  assert.ok(rows.length > 0, 'findings are on disk, not merely reported');
  assert.equal(rows[0].generation, 0, 'a first publication takes generation 0');

  const pubs = publications(db);
  assert.equal(pubs.length, 1, '053 records that the pass ran');
  assert.equal(pubs[0].account_id, 'acct-boot-1');
  assert.equal(pubs[0].finding_count, rows.length);
  assert.equal(pubs[0].published_at, '2026-02-01T00:00:00.000Z',
    'the publication carries the instant the PASS minted, not one the engine read');
});

test('an account with no evidence at all still publishes the MEASURED empty roster', async () => {
  _resetForTest();
  const db = freshDb();
  addAccount(db, 'acct-boot-empty', 'Empty');

  const summary = await runFindingsBootPass({ db }, { _now: clockAt('2026-02-01T00:00:00.000Z') });

  assert.equal(summary.evaluated, 1);
  assert.equal(summary.accounts[0].published, 0);
  const pubs = publications(db);
  assert.equal(pubs.length, 1,
    'a pass that finds nothing is a real result — 053 is exactly where the measured zero lives');
  assert.equal(pubs[0].finding_count, 0);
});

// ── 2 · STALENESS ───────────────────────────────────────────────────────────

test('a publication already newer than the evidence is NOT re-evaluated', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-2');

  // 2026-09-24 optimize-16 U25: clocks moved past DETECTOR_RULES_EFFECTIVE_AT —
  // a publication stamped before the current rules took effect is now stale by
  // clause (c) and WOULD be re-evaluated (pinned in tests/opt-u25-*.test.js).
  await runFindingsBootPass({ db }, { _now: clockAt('2026-10-01T00:00:00.000Z') });
  const first = publications(db)[0];

  const second = await runFindingsBootPass({ db }, { _now: clockAt('2026-11-01T00:00:00.000Z') });
  assert.equal(second.evaluated, 0, 'nothing new landed, so nothing is recomputed');
  assert.equal(second.skipped, 1);
  assert.equal(second.accounts[0].decision, DECISIONS.CURRENT);
  assert.deepEqual(publications(db)[0], first, 'the publication row is untouched');
});

test('evidence newer than the publication RE-EVALUATES, at the next generation', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-3');

  await runFindingsBootPass({ db }, { _now: clockAt('2026-02-01T00:00:00.000Z') });
  const gen0 = publications(db)[0].generation;
  assert.equal(gen0, 0);

  // A capture that lands AFTER the publication instant.
  addPoint(db, 'acct-boot-3-alpha', '2026-02-05', 1500);

  const decision = decideAccount(db, 'acct-boot-3');
  assert.equal(decision.evaluate, true);
  assert.equal(decision.decision, DECISIONS.EVIDENCE_NEWER);

  const summary = await runFindingsBootPass({ db }, { _now: clockAt('2026-03-01T00:00:00.000Z') });
  assert.equal(summary.evaluated, 1);
  assert.equal(publications(db)[0].generation, 1, 'a re-evaluation advances the generation');
  assert.equal(publications(db)[0].published_at, '2026-03-01T00:00:00.000Z');
});

test('the watermark reads exactly the rows the engine consumes, and no others', () => {
  _resetForTest();
  const db = freshDb();
  addAccount(db, 'acct-boot-wm', 'Watermark');
  addRelease(db, 'acct-boot-wm-r', 'acct-boot-wm', 'R');
  addPoint(db, 'acct-boot-wm-r', '2026-01-03', 100);
  assert.equal(evidenceWatermark(db, 'acct-boot-wm'), '2026-01-03T12:00:00.000Z');

  // A ROLLING-WINDOW row. The findings adapter drops any point carrying a
  // `$.period` key, so a watermark that counted it would re-evaluate forever
  // over evidence the engine never sees.
  addPoint(db, 'acct-boot-wm-r', '2026-06-01', 500, 'spotify', '{"period":"l28"}');
  assert.equal(evidenceWatermark(db, 'acct-boot-wm'), '2026-01-03T12:00:00.000Z',
    'a period-scoped row is not evidence for this engine and must not move the watermark');

  // A streams-less row is likewise not consumed.
  db.prepare(
    'INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, saves, source, payload_json)'
    + " VALUES (?, 'spotify', '2026-07-01T00:00:00.000Z', NULL, 9, 'test', '{}')"
  ).run('acct-boot-wm-r');
  assert.equal(evidenceWatermark(db, 'acct-boot-wm'), '2026-01-03T12:00:00.000Z');

  // A daily snapshot IS consumed, through `scraped_at` — the column the
  // adapter maps to `capturedAt`, not `snapshot_date`.
  db.prepare(
    'INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at,'
    + " monthly_listeners, payload_json) VALUES (?, 'spotify', 'spotify', '2026-01-01',"
    + " '2026-09-09T00:00:00.000Z', 4321, '{}')"
  ).run('acct-boot-wm');
  assert.equal(evidenceWatermark(db, 'acct-boot-wm'), '2026-09-09T00:00:00.000Z',
    'the watermark is the max ACROSS both sources');
});

test('an account with no consumable evidence has a null watermark, not an empty string', () => {
  _resetForTest();
  const db = freshDb();
  addAccount(db, 'acct-boot-none', 'None');
  assert.equal(evidenceWatermark(db, 'acct-boot-none'), null);
});

// ── 3 · IDEMPOTENCE ─────────────────────────────────────────────────────────

test('running the pass twice back to back changes nothing', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-4');

  // 2026-09-24 optimize-16 U25: clocks moved past DETECTOR_RULES_EFFECTIVE_AT
  // (see the staleness test above).
  await runFindingsBootPass({ db }, { _now: clockAt('2026-10-01T00:00:00.000Z') });
  const rowsAfterFirst = liveFindings(db, 'acct-boot-4');
  const pubAfterFirst = publications(db)[0];

  const second = await runFindingsBootPass({ db }, { _now: clockAt('2026-10-01T00:00:01.000Z') });
  assert.equal(second.evaluated, 0, 'the second pass finds nothing stale');
  assert.deepEqual(liveFindings(db, 'acct-boot-4'), rowsAfterFirst, 'every row is byte-identical');
  assert.deepEqual(publications(db)[0], pubAfterFirst, 'and so is the publication record');
});

test('a FORCED double-run is still safe: membership holds and first_seen_generation is write-once', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-5');

  // Two evaluations over IDENTICAL evidence, which is what a boot pass racing
  // a capture-time hook would look like. The generation advances (a generation
  // records WHEN a roster was published) but membership and R21's write-once
  // first_seen_generation must not move.
  await runFindingsBootPass({ db }, { _now: clockAt('2026-02-01T00:00:00.000Z') });
  const first = liveFindings(db, 'acct-boot-5');
  // Rewind the publication instant so the staleness rule sees the evidence as
  // newer and the second pass actually runs the engine again.
  db.prepare("UPDATE findings_publications SET published_at = '2025-01-01T00:00:00.000Z' WHERE account_id = ?")
    .run('acct-boot-5');

  await runFindingsBootPass({ db }, { _now: clockAt('2026-02-02T00:00:00.000Z') });
  const second = liveFindings(db, 'acct-boot-5');

  assert.deepEqual(
    second.map((r) => r.identity_fp), first.map((r) => r.identity_fp),
    'identical evidence yields identical membership',
  );
  assert.deepEqual(
    second.map((r) => r.first_seen_generation), first.map((r) => r.first_seen_generation),
    'first_seen_generation is write-once (R21) and a re-run may not restamp it',
  );
  assert.equal(publications(db)[0].generation, 1, 'the publication generation advances, as it should');
});

// ── 4 · THE CAPTURE-TIME CALL SITE SURVIVES ─────────────────────────────────

test('the post-scrape findings hook is NOT replaced by the boot pass', () => {
  const runnerSrc = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'scraper-runner.js'), 'utf8');
  assert.match(runnerSrc, /runFindingsEvaluation\(\{/,
    'the capture-time refresh must stay: the boot pass complements it, it does not replace it');

  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(mainSrc, /runFindingsBootPass/,
    'main.js wires the boot pass');
  assert.match(mainSrc, /v2\/findings\/boot-pass/,
    'and reaches it through the module, not a second copy of the logic');
});

// ── 5 · THE MIGRATION GATE ──────────────────────────────────────────────────

test('without findings_publications (053) the pass refuses rather than looping every boot', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-6');
  db.exec('DROP TABLE findings_publications');

  const summary = await runFindingsBootPass({ db });
  assert.equal(summary.ok, false);
  assert.equal(summary.reason, BOOT_REASONS.PUBLICATIONS_TABLE_ABSENT);
  assert.equal(summary.evaluated, 0);
  assert.deepEqual(liveFindings(db, 'acct-boot-6'), [], 'and nothing was written');
});

test('no database handle is a reported condition, not a throw', async () => {
  _resetForTest();
  const summary = await runFindingsBootPass({ db: null }, {});
  assert.equal(summary.ok, false);
  // Either no singleton is initialised (db-unavailable) or one is; both are
  // reported, and neither throws. What is pinned is the never-throws posture.
  assert.equal(typeof summary.reason, 'string');
  assert.equal(summary.evaluated, 0);
});

// ── 6 · RE-ENTRANCY ─────────────────────────────────────────────────────────

test('an overlapping pass is refused, not queued', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-7');

  let inner = null;
  await runFindingsBootPass({ db }, {
    _now: clockAt('2026-02-01T00:00:00.000Z'),
    // The yield between accounts is where a second boot pass would realistically
    // land, so the re-entrant call is made from exactly there.
    _yield: async () => { inner = await runFindingsBootPass({ db }); },
  });

  assert.ok(inner, 'the re-entrant call resolved');
  assert.equal(inner.ok, false);
  assert.equal(inner.reason, BOOT_REASONS.ALREADY_RUNNING);
  assert.equal(publications(db).length, 1, 'exactly one publication, from the outer pass');
});

// ── 7 · SCOPE ───────────────────────────────────────────────────────────────

test('archived accounts are not evaluated', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-live');
  addAccount(db, 'acct-boot-archived', 'Archived', '2026-01-15T00:00:00.000Z');

  const summary = await runFindingsBootPass({ db }, { _now: clockAt('2026-02-01T00:00:00.000Z') });
  const seen = summary.accounts.map((a) => a.accountId);
  assert.deepEqual(seen, ['acct-boot-live'],
    'an archived account is reported on by no surface and must not spend the engine');
});

test('the pre-051 sentinel is never selected — it is not an accounts row', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-8');
  const summary = await runFindingsBootPass({ db }, { _now: clockAt('2026-02-01T00:00:00.000Z') });
  assert.ok(
    summary.accounts.every((a) => a.accountId !== 'unattributed:pre-051'),
    'the 051 sentinel is a findings.account_id, not an account, and cannot be evaluated',
  );
});

// ── 8 · CONTAINMENT ─────────────────────────────────────────────────────────

test('one account failing does not cost the others their roster', async () => {
  _resetForTest();
  const db = freshDb();
  seedCrossings(db, 'acct-boot-a');
  seedCrossings(db, 'acct-boot-b');

  const real = require('../electron/v2/findings/runner').runFindingsEvaluation;
  const summary = await runFindingsBootPass({ db }, {
    _now: clockAt('2026-02-01T00:00:00.000Z'),
    _runFindingsEvaluation: (input) => {
      if (input.accountId === 'acct-boot-a') throw new Error('deliberate seam failure');
      return real(input);
    },
  });

  assert.equal(summary.failed, 1);
  assert.equal(summary.evaluated, 1);
  assert.ok(liveFindings(db, 'acct-boot-b').length > 0, 'the healthy account still seated its roster');
  assert.deepEqual(liveFindings(db, 'acct-boot-a'), []);
});
