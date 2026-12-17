'use strict';

// ---------------------------------------------------------------------------
// U4 — electron/v2/findings/runner.js, the post-scrape findings hook.
//
// The runner is the seam between three frozen pieces — the U3 adapter, the
// packaged engine, and the U2 findings write model — so what is worth proving
// here is the WIRING, not any of their internals:
//
//   1. a real legacy fixture replays end to end and lands in `findings`, in the
//      exact order publishRoster was handed, at generation 0 on a first run;
//   2. a second run advances the generation, keeps `first_seen_generation` on
//      the identities that persisted, and STAMPS the one that left rather than
//      deleting it;
//   3. two runners over byte-identical fixtures publish the identical
//      `findings_root` (the determinism the whole architecture rests on);
//   4. an empty account refuses — and a refusal STILL publishes its empty
//      roster and its REAL root, because withholding them would leave the last
//      generation standing as if it were current;
//   5. a `failed` evaluation publishes NOTHING and does not throw;
//   6. the entry point never throws on absent or malformed input;
//   7. it is NOT writer-gated — a device that is not the org's evidence writer
//      still publishes its own roster;
//   8. the generation still advances after a published EMPTY roster has
//      superseded the entire table (the case a live-rows-only read reports as
//      `null`).
//
// The fixture is deliberately the milestone ladder: a counter crossing a rung
// is the cheapest real finding to construct, and the crossing WINDOW is part of
// the identity fingerprint — which is what makes test 2's departing identity
// reachable by inserting one intermediate capture day.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const findingsWriteModel = require('../electron/v2/write-models/findings');
const { runFindingsEvaluation, ENGINE_PARAMS } = require('../electron/v2/findings/runner');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'findings-runner-'));
let dbCounter = 0;

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const STAMP = '2026-01-01T00:00:00.000Z';
const PUBLISHED_AT = '2026-08-25T12:00:00.000Z';

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `runner-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  return db;
}

function addAccount(db, accountId, name) {
  db.prepare(
    'INSERT INTO accounts (id, organization_id, name, revision, created_at, updated_at) VALUES (?, NULL, ?, 0, ?, ?)'
  ).run(accountId, name, STAMP, STAMP);
}

function addRelease(db, releaseId, accountId, title) {
  db.prepare(
    'INSERT INTO releases (id, account_id, persona_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)'
    + " VALUES (?, ?, NULL, ?, 'single', NULL, ?, '{}', ?, ?)"
  ).run(releaseId, accountId, title, `ck-${releaseId}`, STAMP, STAMP);
}

function addPoint(db, releaseId, day, streams, platform = 'spotify') {
  db.prepare(
    'INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(releaseId, platform, `${day}T12:00:00.000Z`, streams, 'test', '{}');
}

/**
 * The standard fixture: two releases, each crossing exactly one ladder rung
 * between 2026-01-01 and 2026-01-03.
 *
 * `alpha` crosses 1,000 and `beta` crosses 5,000. Both crossings carry the
 * window {2026-01-01, 2026-01-03}, so inserting a capture on 2026-01-02 moves
 * ONE of them onto a new window — and therefore onto a new identity — while
 * leaving the other exactly where it was.
 */
function seedStandard(db, accountId) {
  addAccount(db, accountId, `Fixture ${accountId}`);
  addRelease(db, `${accountId}-alpha`, accountId, 'Alpha');
  addRelease(db, `${accountId}-beta`, accountId, 'Beta');
  addPoint(db, `${accountId}-alpha`, '2026-01-01', 900);
  addPoint(db, `${accountId}-alpha`, '2026-01-03', 1200);
  addPoint(db, `${accountId}-beta`, '2026-01-01', 4900);
  addPoint(db, `${accountId}-beta`, '2026-01-03', 5200);
}

/** Run the runner, capturing the records exactly as publishRoster received them. */
function runCapturing(db, accountId, publishedAt = PUBLISHED_AT) {
  const seen = { records: null, input: null };
  const envelope = runFindingsEvaluation(
    { accountId, publishedAt, db, deviceId: 'test-device' },
    {
      _publishRoster: (input, options) => {
        seen.input = input;
        seen.records = input.records;
        return findingsWriteModel.publishRoster(input, options);
      },
    }
  );
  return { envelope, seen };
}

function rawFindings(db) {
  return db.prepare(
    'SELECT identity_fp, generation, first_seen_generation, superseded_at_generation, findings_root'
    + ' FROM findings ORDER BY order_key COLLATE BINARY, identity_fp COLLATE BINARY'
  ).all();
}

// ── 1. first run ────────────────────────────────────────────────────────────

test('U4: a legacy fixture replays end to end and publishes at generation 0', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-1');

  const { envelope, seen } = runCapturing(db, 'acct-u4-1');

  assert.equal(envelope.ok, true, `run must succeed; got ${JSON.stringify(envelope)}`);
  assert.equal(envelope.status, 'ok');
  assert.equal(envelope.generation, 0, 'a first publication takes generation 0');
  assert.ok(envelope.published > 0, 'the milestone fixture must produce findings');
  assert.match(envelope.findingsRoot, /^[0-9a-f]{64}$/, 'the root is published as the hex STRING');

  // The write model was handed the FULL R14 records, not the trimmed roster
  // items — the roster items carry no schemaVersion / status / rankInputs.
  assert.ok(Array.isArray(seen.records) && seen.records.length === envelope.published);
  for (const r of seen.records) {
    assert.equal(r.schemaVersion, 'findings-v1');
    assert.ok(typeof r.status === 'string' && r.status.length > 0);
    assert.ok(r.rankInputs && typeof r.rankInputs.preScoreMicros === 'string');
  }
  assert.equal(seen.input.publishedAt, PUBLISHED_AT, 'publishedAt is threaded through unchanged');

  const { rows, generation } = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-1' });
  assert.equal(generation, 0);
  assert.deepEqual(
    rows.map((r) => r.identityFp),
    seen.records.map((r) => r.identityFp),
    'the stored roster order must reproduce the order publishRoster was handed'
  );
  for (const row of rows) assert.equal(row.firstSeenGeneration, 0);
});

// ── 2. second run: advance, persist, supersede ──────────────────────────────

test('U4: a second run advances the generation, keeps first_seen_generation, and stamps the departed identity', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-2');

  const first = runCapturing(db, 'acct-u4-2');
  assert.equal(first.envelope.ok, true);
  const firstIds = first.seen.records.map((r) => r.identityFp);
  assert.equal(firstIds.length, 2, 'the fixture crosses exactly two rungs');

  // One intermediate capture day. `alpha`'s crossing window moves from
  // (01-01, 01-03) to (01-02, 01-03) — a NEW identity — while `beta` is
  // untouched and must keep the identity, and the first_seen_generation, it had.
  addPoint(db, 'acct-u4-2-alpha', '2026-01-02', 950);

  const second = runCapturing(db, 'acct-u4-2', '2026-08-25T13:00:00.000Z');
  assert.equal(second.envelope.ok, true, `second run must succeed; got ${JSON.stringify(second.envelope)}`);
  assert.equal(second.envelope.generation, 1, 'each publication is a new generation');

  const secondIds = second.seen.records.map((r) => r.identityFp);
  const persisted = secondIds.filter((id) => firstIds.includes(id));
  const departed = firstIds.filter((id) => !secondIds.includes(id));
  assert.equal(persisted.length, 1, 'beta\'s crossing must persist across the two runs');
  assert.equal(departed.length, 1, 'alpha\'s crossing must move to a new window identity');

  const all = rawFindings(db);
  const byId = new Map(all.map((r) => [r.identity_fp, r]));

  const kept = byId.get(persisted[0]);
  assert.equal(kept.first_seen_generation, 0, 'first_seen_generation (R21) is write-once');
  assert.equal(kept.generation, 1, 'the persisting row is republished at the new generation');
  assert.equal(kept.superseded_at_generation, null);

  const gone = byId.get(departed[0]);
  assert.ok(gone, 'a departed identity is KEPT, never deleted');
  assert.equal(gone.superseded_at_generation, 1, 'it is stamped at the generation that dropped it');
  assert.equal(gone.generation, 0, 'its payload still belongs to the generation that published it');

  const live = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-2' });
  assert.equal(live.generation, 1);
  assert.deepEqual(live.rows.map((r) => r.identityFp), secondIds);
});

// ── 3. determinism ──────────────────────────────────────────────────────────

test('U4: two runners over identical fixtures publish the identical findings_root', () => {
  const dbA = freshDb();
  const dbB = freshDb();
  // Different account IDS would change the ENTITY names, so both fixtures use
  // the same account id in two different files: identical evidence, two devices.
  seedStandard(dbA, 'acct-u4-det');
  seedStandard(dbB, 'acct-u4-det');

  const a = runFindingsEvaluation({ accountId: 'acct-u4-det', publishedAt: PUBLISHED_AT, db: dbA, deviceId: 'device-a' });
  const b = runFindingsEvaluation({ accountId: 'acct-u4-det', publishedAt: '2027-03-09T04:05:06.000Z', db: dbB, deviceId: 'device-b' });

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.findingsRoot, b.findingsRoot,
    'the root is a function of the evidence alone — not of the device id and not of the clock');
  assert.deepEqual(
    findingsWriteModel.readCurrentGeneration({ db: dbA, accountId: 'acct-u4-det' }).rows.map((r) => r.identityFp),
    findingsWriteModel.readCurrentGeneration({ db: dbB, accountId: 'acct-u4-det' }).rows.map((r) => r.identityFp)
  );
});

// ── 4. refusal still publishes ──────────────────────────────────────────────

test('U4: an empty account refuses — and the empty roster with its REAL root is still published', () => {
  const db = freshDb();
  addAccount(db, 'acct-u4-empty', 'Empty');

  const envelope = runFindingsEvaluation({
    accountId: 'acct-u4-empty', publishedAt: PUBLISHED_AT, db, deviceId: 'test-device',
  });

  assert.equal(envelope.ok, true, 'a refusal is a legitimate, convergent answer — not a failure');
  assert.equal(envelope.status, 'refused');
  assert.equal(envelope.refusalReason, 'no_active_rows');
  assert.equal(envelope.published, 0);
  assert.equal(envelope.generation, 0);
  assert.match(envelope.findingsRoot, /^[0-9a-f]{64}$/, 'the empty roster carries a REAL root');

  const live = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-empty' });
  assert.deepEqual(live.rows, []);

  // ── 053 · THE EMPTY PUBLICATION IS DURABLE ────────────────────────────────
  // This assertion used to read `live.generation === null`, and in doing so it
  // PINNED the ambiguity rather than the behaviour: an account that had been
  // evaluated and published nothing reported the identical value as one nobody
  // had ever evaluated. Two Today surfaces then said opposite things about it —
  // the grading pill "no findings pass has run", the digest "the pass ran and
  // published no finding". Migration 053 records the publication itself, so the
  // empty publication now reports ITS OWN generation and says who published it,
  // when, over which root, and how many findings (0 — a MEASURED zero).
  assert.equal(live.generation, 0,
    'a published empty roster reports the generation it was published at, not null');
  assert.deepEqual(live.publication, {
    generation: 0,
    findingsRoot: envelope.findingsRoot,
    findingCount: 0,
    publishedAt: PUBLISHED_AT,
  }, 'the durable record of a pass that ran and found nothing');
});

// ── 5. a failed pass publishes nothing ──────────────────────────────────────

test('U4: a failed evaluation publishes nothing, reports the refusal reason, and does not throw', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-failed');

  let published = false;
  const envelope = runFindingsEvaluation(
    { accountId: 'acct-u4-failed', publishedAt: PUBLISHED_AT, db, deviceId: 'test-device' },
    {
      _evaluate: () => ({
        roster: [], findingsRoot: null, refusals: [], records: [], identityTuples: [],
        admittedRoot: null, evaluatedOver: {}, generation: 3,
        status: 'failed', refusalReason: 'detector_error',
      }),
      _publishRoster: () => { published = true; return {}; },
    }
  );

  assert.equal(envelope.ok, false);
  assert.equal(envelope.reason, 'detector_error');
  assert.equal(envelope.status, 'failed');
  assert.equal(published, false, 'R22 forbids a partial publication');
  assert.equal(rawFindings(db).length, 0);
});

test('U4: a result whose records are not exposed is refused as a wiring defect, not published', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-norec');

  const envelope = runFindingsEvaluation(
    { accountId: 'acct-u4-norec', publishedAt: PUBLISHED_AT, db, deviceId: 'test-device' },
    {
      _evaluate: () => ({
        roster: [], findingsRoot: { root: 'a'.repeat(64), count: 0 }, refusals: [],
        admittedRoot: null, evaluatedOver: {}, generation: 0, status: 'ok',
      }),
    }
  );

  assert.equal(envelope.ok, false);
  assert.equal(envelope.reason, 'E_ENGINE_RECORDS_UNEXPOSED');
  assert.equal(rawFindings(db).length, 0);
});

// ── 6. never throws ─────────────────────────────────────────────────────────

test('U4: the entry point never throws on absent or malformed input', () => {
  assert.doesNotThrow(() => runFindingsEvaluation(undefined));
  assert.doesNotThrow(() => runFindingsEvaluation({}));
  assert.doesNotThrow(() => runFindingsEvaluation(null, null));

  assert.equal(runFindingsEvaluation(undefined).ok, false);
  assert.equal(runFindingsEvaluation({}).reason, 'account-required');
  assert.equal(runFindingsEvaluation({ accountId: 'x' }).reason, 'published-at-required');
  assert.equal(
    runFindingsEvaluation({ accountId: 'x', publishedAt: 'not-an-instant' }).reason,
    'published-at-required'
  );

  // A load that reports itself unavailable is REPORTED, not thrown.
  const db = freshDb();
  assert.equal(
    runFindingsEvaluation(
      { accountId: 'x', publishedAt: PUBLISHED_AT, db },
      { _loadObservations: () => ({ observations: [], stats: { ok: false, reason: 'db-unavailable' } }) }
    ).reason,
    'db-unavailable'
  );
  // And so is an engine that throws outright.
  assert.equal(
    runFindingsEvaluation(
      { accountId: 'x', publishedAt: PUBLISHED_AT, db },
      { _evaluate: () => { throw new Error('boom'); } }
    ).reason,
    'E_FINDINGS_RUN_FAILED'
  );
});

// ── 7. NOT writer-gated ─────────────────────────────────────────────────────

test('U4: the roster publishes on a device that is NOT the org evidence writer', () => {
  // Structural half: the module consults no role resolver at all. The writer
  // gate lives in the OBSERVATIONS path because evidence has one author; a role
  // check appearing here later would silently stop every non-writer Mac from
  // ever computing a root for R16 to compare.
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'findings', 'runner.js'), 'utf8'
  );
  for (const banned of ['resolveDeviceRole', 'ROLE_ADMIN_WRITER', 'outbox-preflight']) {
    assert.ok(
      !source.includes(banned),
      `runner.js must not consult ${banned} — findings are local recomputation, not evidence`
    );
  }

  // Behavioural half: run it as a pull-only device (no org, no writer id) and
  // require a full publication anyway.
  const db = freshDb();
  seedStandard(db, 'acct-u4-pull');
  const envelope = runFindingsEvaluation(
    { accountId: 'acct-u4-pull', publishedAt: PUBLISHED_AT, db },
    { _resolveDeviceId: () => 'pull-only-device' }
  );

  assert.equal(envelope.ok, true, 'a pull-only device still publishes its own roster');
  assert.ok(envelope.published > 0);
  assert.equal(
    findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-pull' }).rows.length,
    envelope.published,
  );
});

// ── 8. the generation survives a wholly-superseded table ────────────────────

test('U4: the generation still advances after an empty roster superseded the ACCOUNT\'s whole roster', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-gen');

  const first = runFindingsEvaluation({ accountId: 'acct-u4-gen', publishedAt: PUBLISHED_AT, db, deviceId: 'd' });
  assert.equal(first.generation, 0);
  assert.ok(first.published > 0);

  // THE SAME ACCOUNT publishes an EMPTY roster, which stamps every one of its
  // live rows. No live row remains, while rows at generation 0 are still
  // stored — and since 053 the read still reports the generation, off the
  // publication record rather than off a row.
  //
  // This used to be staged by running a DIFFERENT account and letting its empty
  // publication wipe this one's roster — the test encoded the cross-account
  // supersession defect as its own mechanism. An empty roster is now produced
  // the only way it honestly can be: by this account's own evaluation.
  const refused = runFindingsEvaluation(
    { accountId: 'acct-u4-gen', publishedAt: PUBLISHED_AT, db, deviceId: 'd' },
    {
      _evaluate: () => ({
        roster: [], findingsRoot: { root: 'b'.repeat(64), count: 0 }, refusals: [],
        records: [], identityTuples: [], admittedRoot: null, evaluatedOver: {},
        generation: 0, status: 'refused', refusalReason: 'no_active_rows',
      }),
    }
  );
  assert.equal(refused.ok, true);
  assert.equal(refused.generation, 1);
  const afterEmpty = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-gen' });
  assert.deepEqual(afterEmpty.rows, [],
    'no live row remains, while the rows at generation 0 are still stored and stamped');
  // 053: `generation` is no longer the ambiguous null it was here. The empty
  // publication is on record at generation 1, which is both the honest answer
  // and — usefully — the same number the high-water probe below had to go
  // looking for in the supersession stamps.
  assert.equal(afterEmpty.generation, 1,
    'the empty publication at generation 1 is on record, so the read reports it');
  assert.equal(afterEmpty.publication.generation, 1);
  assert.equal(afterEmpty.publication.findingCount, 0, 'a MEASURED zero');

  const third = runFindingsEvaluation({ accountId: 'acct-u4-gen', publishedAt: PUBLISHED_AT, db, deviceId: 'd' });
  assert.equal(third.ok, true, `the account must not be stuck; got ${JSON.stringify(third)}`);
  assert.equal(third.generation, 2, 'the stored high-water mark, not the live roster, bounds the next generation');
});

// ── 8b. one account's publication never touches another's ───────────────────

test('U4: scraping a second account leaves the first account\'s live roster standing', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-iso-a');
  addAccount(db, 'acct-u4-iso-b', 'Empty B');

  const a = runFindingsEvaluation({ accountId: 'acct-u4-iso-a', publishedAt: PUBLISHED_AT, db, deviceId: 'd' });
  assert.equal(a.ok, true);
  assert.ok(a.published > 0);

  // B has no history at all, so it publishes the empty roster a refusal
  // legitimately produces. Before account scoping this retired every finding A
  // had just published, and A's readCurrentGeneration returned generation null.
  const b = runFindingsEvaluation({ accountId: 'acct-u4-iso-b', publishedAt: PUBLISHED_AT, db, deviceId: 'd' });
  assert.equal(b.ok, true);
  assert.equal(b.published, 0);
  assert.equal(b.generation, 0, "B's generation counter is its own, not one A had already spent");

  const liveA = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-iso-a' });
  assert.equal(liveA.generation, 0, "A is still live at its own generation, not null");
  assert.equal(liveA.rows.length, a.published);
  assert.equal(
    db.prepare(
      "SELECT COUNT(*) AS n FROM findings WHERE account_id = 'acct-u4-iso-a'"
      + ' AND superseded_at_generation IS NOT NULL'
    ).get().n,
    0,
    "no row of A was stamped by a publication that was not A's",
  );
});

// ── the frozen parameters ───────────────────────────────────────────────────

test('U4: ENGINE_PARAMS are the frozen backtest values', () => {
  assert.deepEqual({ ...ENGINE_PARAMS }, { clampSlackDays: 2, maxRowsPerEntityDay: 50 });
  assert.ok(Object.isFrozen(ENGINE_PARAMS));
});

// ═══════════════════════════════════════════════════════════════════════════
// U6 — the notify lane runs in the SAME capture tick, strictly AFTER publish.
//
// What is worth proving here is again the WIRING, not the lane's internals
// (those are `tests/findings-notify-lane.test.js`):
//
//   9.  a successful run leaves one `finding_notifications` row per roster
//       identity, at most NOTIFY_BUDGET of them seated, stamped with the
//       runner's OWN publishedAt and addressed from the engine's tuples;
//  10.  a second run at a new generation demotes the identities that already
//       interrupted — they do not re-consume a seat;
//  11.  a notify lane that THROWS leaves the publication fully intact and is
//       reported additively as {ok: true, notifyOk: false};
//  12.  a refused/empty publication still calls the lane, and the call is
//       contained rather than thrown.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A NOTIFY-tier fixture. `milestone-ladder` only tiers a crossing as `notify`
 * when it is the top rung of its step, at least 1,000, and a decade rung (or
 * 10x a year-old level), so the standard fixture is all badge and would make
 * every seat assertion below vacuously true. Four releases each make one step
 * whose top rung is a decade — four notify candidates against four distinct
 * entities, which is one more than the lane's budget of three.
 *
 * 2026-09-24 optimize-16 U25: was 99k->110k / 240k->260k / 490k->510k /
 * 990k->1.01M under the fixed 100k notify floor; the size-relative cut made
 * three of those badges, so each step now tops out on a decade rung.
 */
function seedNotifyTier(db, accountId) {
  addAccount(db, accountId, `Notify ${accountId}`);
  const rungs = [
    ['r1', 50, 1_100],
    ['r2', 500, 12_000],
    ['r3', 5_000, 110_000],
    ['r4', 50_000, 1_010_000],
  ];
  for (const [slug, before, after] of rungs) {
    const releaseId = `${accountId}-${slug}`;
    addRelease(db, releaseId, accountId, slug.toUpperCase());
    addPoint(db, releaseId, '2026-01-01', before);
    addPoint(db, releaseId, '2026-01-03', after);
  }
}

function notifRows(db) {
  return db.prepare(
    'SELECT identity_fp, entity, detector_id, presented_tier, engine_tier, demotion_reason,'
    + ' first_notified_generation, decided_at_generation, decided_at'
    + ' FROM finding_notifications ORDER BY identity_fp COLLATE BINARY'
  ).all();
}

// ── 9. the lane runs and writes in the same tick ────────────────────────────

test('U6: a successful run decides notifications in the same tick', () => {
  const db = freshDb();
  seedNotifyTier(db, 'acct-u6-1');

  const { envelope, seen } = runCapturing(db, 'acct-u6-1');
  assert.equal(envelope.ok, true, `run must succeed; got ${JSON.stringify(envelope)}`);
  assert.equal(envelope.notifyOk, true, `the lane must decide; got ${JSON.stringify(envelope)}`);
  assert.equal(typeof envelope.notified, 'number');
  assert.equal(typeof envelope.demoted, 'number');

  const rows = notifRows(db);
  assert.equal(rows.length, envelope.published,
    'exactly one presentation row per published roster identity');
  assert.deepEqual(
    rows.map((r) => r.identity_fp).sort(),
    seen.records.map((r) => r.identityFp).slice().sort(),
    'the lane decides the roster the runner just published, and nothing else'
  );

  const seated = rows.filter((r) => r.presented_tier === 'notify');
  assert.ok(seated.length <= 3, `at most 3 findings may interrupt; got ${seated.length}`);
  assert.equal(seated.length, envelope.notified, 'the envelope reports what was stored');
  assert.equal(rows.filter((r) => r.demotion_reason !== null).length, envelope.demoted);

  for (const r of rows) {
    assert.equal(r.decided_at, PUBLISHED_AT,
      'decidedAt is the runner\'s OWN publishedAt — the lane reads no clock and neither does the runner');
    assert.equal(r.decided_at_generation, envelope.generation);
    assert.ok(typeof r.entity === 'string' && r.entity.length > 0,
      'the entity comes from the engine\'s index-aligned identityTuples');
    assert.ok(typeof r.detector_id === 'string' && r.detector_id.length > 0);
  }
});

// ── 10. a second generation does not re-seat an identity that already fired ─

test('U6: a second run records prior notify winners as already-notified and grants them no seat', () => {
  const db = freshDb();
  seedNotifyTier(db, 'acct-u6-2');

  const first = runCapturing(db, 'acct-u6-2');
  assert.equal(first.envelope.ok, true);
  assert.equal(first.envelope.notifyOk, true);
  const firstSeated = notifRows(db)
    .filter((r) => r.presented_tier === 'notify')
    .map((r) => r.identity_fp);
  assert.ok(firstSeated.length > 0, 'the fixture must seat at least one notify to make this test real');

  // One intermediate capture day, exactly as in test 2: r1's crossing window
  // moves to a NEW identity while the other three keep the identities — and
  // therefore the interruption history — they already had.
  // (2026-09-24 optimize-16 U25: 500 rather than 99_500 — see seedNotifyTier.)
  addPoint(db, 'acct-u6-2-r1', '2026-01-02', 500);

  const second = runCapturing(db, 'acct-u6-2', '2026-08-25T13:00:00.000Z');
  assert.equal(second.envelope.ok, true, `second run must succeed; got ${JSON.stringify(second.envelope)}`);
  assert.equal(second.envelope.generation, 1);
  assert.equal(second.envelope.notifyOk, true);

  const secondIds = second.seen.records.map((r) => r.identityFp);
  const carried = firstSeated.filter((fp) => secondIds.includes(fp));
  assert.ok(carried.length > 0, 'at least one already-notified identity must survive into generation 1');

  const byFp = new Map(notifRows(db).map((r) => [r.identity_fp, r]));
  for (const fp of carried) {
    const row = byFp.get(fp);
    assert.ok(row, 'the carried identity keeps its presentation row');
    assert.equal(row.presented_tier, 'badge', 'a finding that already interrupted must not interrupt again');
    assert.equal(row.demotion_reason, 'already-notified');
    assert.equal(row.decided_at_generation, 1, 're-decided at the new generation');
    assert.ok(row.first_notified_generation < 1,
      'first_notified_generation is write-once and still names the generation that fired');
  }

  // And the seat it vacated is not double-counted: the envelope's notified count
  // matches the stored seat count for the generation just decided.
  const seatedNow = notifRows(db).filter((r) => r.presented_tier === 'notify');
  assert.equal(seatedNow.length, second.envelope.notified);
});

// ── 11. a throwing lane cannot damage the publication ───────────────────────

test('U6: a notify lane that throws leaves the publication intact and reports notifyOk false', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u6-throw');

  let called = 0;
  const envelope = runFindingsEvaluation(
    { accountId: 'acct-u6-throw', publishedAt: PUBLISHED_AT, db, deviceId: 'test-device' },
    {
      _decideNotifications: () => { called += 1; throw new Error('notify boom'); },
    }
  );

  assert.equal(called, 1, 'the lane is called exactly once per publication');
  assert.equal(envelope.ok, true, 'a decoration failure must NEVER fail the runner envelope');
  assert.equal(envelope.notifyOk, false);
  assert.match(envelope.notifyReason, /notify boom/);
  assert.equal(envelope.status, 'ok');
  assert.ok(envelope.published > 0);

  // The publication itself is untouched.
  const live = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u6-throw' });
  assert.equal(live.generation, 0);
  assert.equal(live.rows.length, envelope.published);
  assert.equal(notifRows(db).length, 0, 'the throwing lane wrote nothing, and nothing was invented for it');
});

// ── 12. a refusal still reaches the lane ────────────────────────────────────

test('U6: a refused (empty) publication still calls the lane, and the call is contained', () => {
  const db = freshDb();
  addAccount(db, 'acct-u6-empty', 'Empty');

  const seenCalls = [];
  const envelope = runFindingsEvaluation(
    { accountId: 'acct-u6-empty', publishedAt: PUBLISHED_AT, db, deviceId: 'test-device' },
    {
      _decideNotifications: (arg) => {
        seenCalls.push(arg);
        return require('../electron/v2/findings/notify-lane').decideNotifications(arg);
      },
    }
  );

  assert.equal(envelope.ok, true, 'a refusal is still a publication');
  assert.equal(envelope.published, 0);
  assert.equal(seenCalls.length, 1, 'the lane runs for an empty roster too');
  assert.equal(seenCalls[0].generation, envelope.generation);
  assert.equal(seenCalls[0].decidedAt, PUBLISHED_AT);
  assert.deepEqual([...seenCalls[0].identityTuples], [], 'the engine exposes empty tuples, never absent ones');
  assert.equal(seenCalls[0].accountId, 'acct-u6-empty', 'the lane is told WHOSE roster it is deciding');

  // AN EMPTY ROSTER IS A SUCCESSFUL ZERO-DECISION PASS.
  //
  // This assertion used to read `typeof envelope.notifyOk === 'boolean'`, which
  // is true of `false` and therefore passed while the lane was DECLINING a
  // legitimate publication: with no live rows `readCurrentGeneration` reports
  // generation null, the lane compared that to the caller's number and refused.
  // A pin that accepts both outcomes pins nothing.
  assert.equal(envelope.notifyOk, true,
    'an empty roster is a successful zero-decision pass, not a declined one');
  assert.equal(envelope.notified, 0);
  assert.equal(envelope.demoted, 0);
  assert.equal('notifyReason' in envelope, false, 'a successful pass carries no refusal reason');
  assert.equal(notifRows(db).length, 0, 'an empty roster has nothing to present');
});

// ── 13. the engine's address tuple reaches disk ─────────────────────────────

test('U4: the runner persists the engine address tuple, window included', () => {
  const db = freshDb();
  seedStandard(db, 'acct-u4-addr');

  const { envelope, seen } = runCapturing(db, 'acct-u4-addr');
  assert.equal(envelope.ok, true);
  assert.ok(Array.isArray(seen.input.identityTuples) && seen.input.identityTuples.length === envelope.published,
    'the runner hands publishRoster the engine tuples index-aligned with the records');

  const rows = db.prepare(
    'SELECT identity_fp, detector_id, entity, platform, metric, direction, qualifier,'
    + ' window_start, window_end FROM findings WHERE account_id = ?'
  ).all('acct-u4-addr');
  assert.equal(rows.length, envelope.published);

  const tupleByFp = new Map(seen.input.identityTuples.map((t) => [t.identityFp, t]));
  for (const row of rows) {
    const t = tupleByFp.get(row.identity_fp);
    assert.ok(t, 'every stored row is addressed by the tuple the engine emitted for it');
    assert.equal(row.detector_id, t.detectorId);
    assert.equal(row.entity, t.entity);
    assert.equal(row.platform, t.platform);
    assert.equal(row.metric, t.metric);
    assert.equal(row.direction, t.direction);
    assert.equal(row.qualifier, t.qualifier === undefined || t.qualifier === null ? '' : t.qualifier);
    // 045 stored NULL here on EVERY row — the R14 record carries no window and
    // the tuple that does was being discarded. The parked Today widgets need it.
    assert.equal(row.window_start, t.window.start);
    assert.equal(row.window_end, t.window.end);
    assert.match(row.window_start, /^\d{4}-\d{2}-\d{2}$/);
  }

  // …and the read model hands it back as a structured address.
  const live = findingsWriteModel.readCurrentGeneration({ db, accountId: 'acct-u4-addr' });
  for (const r of live.rows) {
    assert.ok(r.address && typeof r.address.detectorId === 'string' && r.address.detectorId.length > 0);
    assert.ok(r.window && typeof r.window.start === 'string');
  }
});

// The real (uninjected) lane must be the one the runner reaches for.
test('U6: the runner wires the real notify lane by default', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'v2', 'findings', 'runner.js'), 'utf8'
  );
  assert.ok(source.includes("require('./notify-lane')"),
    'the default path must be the real U5 module, not a test seam');
});
