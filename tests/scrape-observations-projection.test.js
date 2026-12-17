'use strict';

// ---------------------------------------------------------------------------
// P1a — the scrape→observations projection (electron/v2/ingest/scrape-observations.js).
//
// This is the first production producer of `observations` rows. What is pinned:
//
//   1. WRITER GATE — a pull-only device mints 0 rows and enqueues 0 outbox ops.
//   2. HAPPY PATH — exactly the strictly-positive metrics are minted, each with
//      a `dedup_key` equal to an INDEPENDENTLY computed deriveDedupKey, and a
//      `period_bucket` byte-identical to the component that was hashed.
//   3. REPLAY — a second identical call leaves COUNT(observations) and
//      COUNT(sync_outbox) unchanged (the write model's duplicate branch), and
//      that holds ACROSS LOCAL MIDNIGHT within one UTC day: `source_row_ref` is
//      a REPLAY_TUPLE member and must never depend on the host timezone.
//   4. UNRESOLVED SUBJECT — nothing minted, one structured warn.
//   5. THROWING WRITE MODEL — a non-throwing {ok:false} envelope, plus a
//      runner-level proof that the scrape itself still resolves.
//   6. MINT CAP — enforced, and reported as `capped > 0`.
//   7. RECEIVER CLOCK — `received_at` is a Z-anchored instant DISTINCT from
//      `captured_at` (D4: the payload's clock never sets it).
//   8. ZEROS ARE NOT EVIDENCE — `following: 0` mints no `following` row.
//
// All offline. No network, no Electron runtime, no browser.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { deriveDedupKey, derivePeriodBucket } = require('../src/shared/dedup-key');
const { deriveIdentity } = require('../src/shared/identity-census');
const {
  projectScrapeObservations,
  MINT_CAP_PER_RUN,
  COLLECTOR_ID,
} = require('../electron/v2/ingest/scrape-observations');

// ── Harness (tests/observations-042.test.js:44-56) ────────────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'scrape-observations-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `proj-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const ACCOUNT_ID = 'acc-p1a-0001';
const SLOT = 'instagram_2';
const HANDLE = 'greendoor';
const ORG_ID = 'org-p1a-0001';
const DEVICE_ID = 'device-p1a-writer';
const CAPTURED_AT = '2026-08-03T12:00:00.000Z';
const PERIOD_BUCKET = derivePeriodBucket(CAPTURED_AT);

const ACCOUNT = Object.freeze({
  id: ACCOUNT_ID,
  name: 'Green Door Artists',
  platforms: { [SLOT]: { enabled: true, username: HANDLE } },
});

const SUBJECT_REF = deriveIdentity(ACCOUNT_ID, ACCOUNT.name, SLOT, ACCOUNT.platforms[SLOT]).subject_ref;

/** The snapshot `saveAnalyticsData` persisted. `following: 0` is deliberate. */
function persistedEntry(over = {}) {
  return {
    scraped_at: CAPTURED_AT,
    followers: 45230,
    followers_source: 'graph',
    following: 0,
    total_posts: 312,
    monthly_listeners: 5000,
    ...over,
  };
}

/** The three metrics the fixture above should mint (`following: 0` is not one). */
const EXPECTED_METRICS = ['followers', 'total_posts', 'monthly_listeners'];

function writerWiring() {
  return () => ({
    settings: {},
    orgId: ORG_ID,
    deviceId: DEVICE_ID,
    installId: DEVICE_ID,
    adminWriterDeviceId: DEVICE_ID,
  });
}

function pullOnlyWiring() {
  return () => ({
    settings: {},
    orgId: ORG_ID,
    deviceId: DEVICE_ID,
    installId: DEVICE_ID,
    // No designation: absent promotes nobody.
    adminWriterDeviceId: null,
  });
}

function project(db, over = {}, opts = {}) {
  return projectScrapeObservations({
    accountId: ACCOUNT_ID,
    platform: SLOT,
    basePlatform: 'instagram',
    account: ACCOUNT,
    persistedEntry: persistedEntry(over),
    runId: 'run-p1a-0001',
  }, { db, _resolveWiring: writerWiring(), ...opts });
}

function counts(db) {
  return {
    observations: db.prepare('SELECT COUNT(*) AS n FROM observations').get().n,
    outbox: db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n,
  };
}

// ── 1. Writer gate ────────────────────────────────────────────────────────────

test('P1a gate: a pull-only device mints 0 observations and 0 outbox operations', () => {
  const db = freshDb();
  const res = projectScrapeObservations({
    accountId: ACCOUNT_ID,
    platform: SLOT,
    basePlatform: 'instagram',
    account: ACCOUNT,
    persistedEntry: persistedEntry(),
    runId: 'run-pull-only',
  }, { db, _resolveWiring: pullOnlyWiring() });

  assert.equal(res.ok, true, 'a refusal is a no-op, not a failure');
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'E_PROJ_NOT_WRITER');
  assert.equal(res.minted, 0);
  assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
  db.close();
});

test('P1a gate: an unresolvable wiring and an empty org both refuse', () => {
  for (const wiring of [() => null, () => ({ orgId: '', deviceId: DEVICE_ID, adminWriterDeviceId: DEVICE_ID })]) {
    const db = freshDb();
    const res = project(db, {}, { _resolveWiring: wiring });
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'E_PROJ_NOT_WRITER');
    assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
    db.close();
  }
});

// ── 2. Happy path ─────────────────────────────────────────────────────────────

test('P1a happy path: exactly the strictly-positive metrics are minted, with independently-derived dedup keys', () => {
  const db = freshDb();
  const res = project(db);

  assert.equal(res.ok, true);
  assert.equal(res.minted, EXPECTED_METRICS.length);
  assert.equal(res.duplicate, 0);
  assert.equal(res.skippedSubjects, 0);
  assert.equal(res.capped, 0);

  const rows = db.prepare('SELECT * FROM observations ORDER BY metric_key').all();
  assert.deepEqual(rows.map(r => r.metric_key), [...EXPECTED_METRICS].sort());

  for (const row of rows) {
    // The dedup key is recomputed here from the six Option-A components, with
    // no reference to what the module produced.
    const expectedKey = deriveDedupKey({
      subject_kind: 'platform_account',
      subject_ref: SUBJECT_REF,
      metric: row.metric_key,
      period_kind: 'day',
      period_bucket: PERIOD_BUCKET,
      collector_id: COLLECTOR_ID,
    });
    assert.equal(row.dedup_key, expectedKey, `${row.metric_key} dedup_key must match the independent derivation`);
    // The stored bucket must be BYTE-IDENTICAL to the component that was hashed.
    assert.equal(row.period_bucket, PERIOD_BUCKET);
    assert.equal(row.period_kind, 'day');
    assert.equal(row.subject_type, 'platform_account');
    assert.equal(row.subject_id, ACCOUNT_ID);
    assert.equal(row.subject_ref, SUBJECT_REF);
    assert.equal(row.platform_key, SLOT, 'platform_key is the SLOT, not the base platform');
    assert.equal(row.org_id, ORG_ID);
    assert.equal(row.value_kind, 'count');
    assert.equal(row.collector_id, COLLECTOR_ID);
    assert.equal(row.captured_at, CAPTURED_AT);
    assert.equal(row.absent_reason, null, 'Phase 1 mints no absent_reason rows');
    assert.equal(row.sync_eligibility, 'eligible');
    // source_row_ref names the source table, the subject, and the UTC EVIDENCE
    // DAY — the same `period_bucket` string that was hashed. It is a
    // REPLAY_TUPLE member, so it may never depend on the host timezone.
    assert.equal(row.source_row_ref, `daily_snapshots:${ACCOUNT_ID}:${SLOT}:utcday:${PERIOD_BUCKET}`);
    assert.ok(Number.isInteger(row.value) && row.value > 0, 'only strictly-positive integers are minted');
  }

  // Provenance: `followers_source: 'graph'` is a pinned table row (api/exact);
  // the unlabeled metrics take the sanctioned legacy fallback (dom_scrape/rounded).
  const byMetric = Object.fromEntries(rows.map(r => [r.metric_key, r]));
  assert.equal(byMetric.followers.collector_kind, 'api');
  assert.equal(byMetric.followers.quality_kind, 'exact');
  assert.equal(byMetric.total_posts.collector_kind, 'dom_scrape');
  assert.equal(byMetric.total_posts.quality_kind, 'rounded');
  assert.equal(byMetric.monthly_listeners.collector_kind, 'dom_scrape');
  assert.equal(byMetric.monthly_listeners.quality_kind, 'rounded');

  // Every minted row produced exactly one outbox insert operation.
  assert.equal(counts(db).outbox, EXPECTED_METRICS.length);
  db.close();
});

// ── 8. Zeros are not evidence ─────────────────────────────────────────────────

test('P1a: following: 0 mints no following row (and neither do nulls or floats)', () => {
  const db = freshDb();
  project(db, { following: 0, monthly_listeners: null, total_posts: 3.5 });

  const metrics = db.prepare('SELECT metric_key FROM observations ORDER BY metric_key').all().map(r => r.metric_key);
  assert.deepEqual(metrics, ['followers'], 'zero, null and non-integer values are never minted');
  db.close();
});

// ── 3. Replay ─────────────────────────────────────────────────────────────────

test('P1a replay: a second identical projection writes nothing and enqueues nothing', () => {
  const db = freshDb();
  const first = project(db);
  const after = counts(db);
  assert.equal(first.minted, EXPECTED_METRICS.length);

  const second = project(db);
  assert.equal(second.ok, true);
  assert.equal(second.minted, 0, 'a replay mints nothing');
  assert.equal(second.duplicate, EXPECTED_METRICS.length, 'a replay takes the duplicate branch');
  assert.deepEqual(counts(db), after, 'observations and sync_outbox are both unchanged');
  db.close();
});

// ── 3b. Replay ACROSS LOCAL MIDNIGHT (same UTC day) ───────────────────────────
// The defect this pins: `source_row_ref` used to carry the LOCAL date key, so on
// a host west of UTC two identical captures on the same UTC day that straddle
// local midnight produced the SAME dedup_key with DIFFERENT provenance — the
// write model's REPLAY_TUPLE disagreed, the duplicate branch was missed, and a
// redundant observation row plus a redundant outbox op were written. With the
// UTC-day locator no local-date function is involved at all, so this holds in
// every host timezone.

test('P1a replay: two captures on the same UTC day straddling LOCAL midnight are one cell', () => {
  const db = freshDb();
  // 01:00Z Aug 3 is Aug 2 local in America/New_York; 15:00Z Aug 3 is Aug 3 local.
  const EARLY = '2026-08-03T01:00:00.000Z';
  const LATE = '2026-08-03T15:00:00.000Z';
  assert.equal(derivePeriodBucket(EARLY), derivePeriodBucket(LATE), 'both instants are the same UTC day');

  const seenRefs = [];
  const { acceptObservation } = require('../electron/v2/write-models/observations');
  const spy = (draft, options) => {
    seenRefs.push(draft.source_row_ref);
    return acceptObservation(draft, options);
  };

  const first = project(db, { scraped_at: EARLY }, { _acceptObservation: spy });
  assert.equal(first.minted, EXPECTED_METRICS.length);
  const after = counts(db);

  const second = project(db, { scraped_at: LATE }, { _acceptObservation: spy });
  assert.equal(second.ok, true);
  assert.equal(second.minted, 0, 'the later capture mints nothing');
  assert.equal(second.duplicate, EXPECTED_METRICS.length, 'it takes the duplicate branch');
  assert.deepEqual(counts(db), after, 'observations and sync_outbox are both unchanged');

  // Every draft in both calls composed the SAME byte-identical locator, and it
  // names the UTC evidence day rather than either capture's local date.
  assert.equal(seenRefs.length, EXPECTED_METRICS.length * 2);
  const unique = [...new Set(seenRefs)];
  assert.equal(unique.length, 1, `source_row_ref must be byte-identical across the pair: ${unique.join(' | ')}`);
  assert.equal(unique[0], `daily_snapshots:${ACCOUNT_ID}:${SLOT}:utcday:2026-08-03`);
  db.close();
});

// ── 4. Unresolved subject ─────────────────────────────────────────────────────

test('P1a: an unresolved subject mints nothing and logs exactly once', () => {
  const db = freshDb();
  const warnings = [];
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = (...args) => { warnings.push(args); };
  try {
    const res = projectScrapeObservations({
      accountId: ACCOUNT_ID,
      platform: SLOT,
      basePlatform: 'instagram',
      // No username, no externalId, no URL: nothing to derive an identity from.
      account: { id: ACCOUNT_ID, name: 'Green Door Artists', platforms: { [SLOT]: { enabled: true } } },
      persistedEntry: persistedEntry(),
      runId: 'run-unresolved',
    }, { db, _resolveWiring: writerWiring() });

    assert.equal(res.ok, true);
    assert.equal(res.minted, 0);
    assert.equal(res.skippedSubjects, 1);
    assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
    assert.equal(warnings.length, 1, 'exactly one structured warn per call, not one per metric');
    assert.equal(warnings[0][1].accountId, ACCOUNT_ID);
    assert.equal(warnings[0][1].platformKey, SLOT);
    assert.equal(typeof warnings[0][1].unresolved_reason, 'string');
    assert.ok(Array.isArray(warnings[0][1].candidate_fields));
  } finally {
    log.warn = origWarn;
    db.close();
  }
});

// ── 5. Throwing write model ───────────────────────────────────────────────────

test('P1a: a throwing acceptObservation yields a non-throwing ok:false envelope', () => {
  const db = freshDb();
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = () => {};
  let res;
  try {
    res = project(db, {}, {
      _acceptObservation: () => { throw new Error('Simulated write-model failure'); },
    });
  } finally {
    log.warn = origWarn;
  }
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'E_PROJ_ACCEPT_FAILED');
  assert.equal(res.minted, 0);
  // Envelope honesty: the metrics that were attempted and threw are counted.
  assert.equal(res.failed, EXPECTED_METRICS.length, 'every attempted metric failed');
  assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
  db.close();
});

test('P1a envelope: `failed` counts the metrics whose accept threw, and is 0 on a clean run', () => {
  const clean = freshDb();
  assert.equal(project(clean).failed, 0, 'a clean projection reports failed: 0');
  clean.close();

  const db = freshDb();
  const { acceptObservation } = require('../electron/v2/write-models/observations');
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = () => {};
  let res;
  try {
    let calls = 0;
    res = project(db, {}, {
      _acceptObservation: (draft, options) => {
        calls += 1;
        if (calls === 2) throw new Error('Simulated mid-loop write-model failure');
        return acceptObservation(draft, options);
      },
    });
  } finally {
    log.warn = origWarn;
  }
  assert.equal(res.ok, false);
  assert.ok(res.failed > 0, 'a partial failure is reported, not swallowed');
  assert.equal(res.failed, 1, 'exactly the one throwing metric is counted');
  assert.equal(res.minted, EXPECTED_METRICS.length - 1, 'the surviving metrics still minted');
  db.close();
});

// ── 6. Mint cap ───────────────────────────────────────────────────────────────

test('P1a: the mint cap is enforced and reported', () => {
  assert.equal(MINT_CAP_PER_RUN, 200, 'the ratified per-run cap');

  const db = freshDb();
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = () => {};
  let res;
  try {
    res = project(db, {}, { _cap: 1 });
  } finally {
    log.warn = origWarn;
  }
  assert.equal(res.ok, true);
  assert.equal(res.minted, 1);
  assert.equal(res.capped, EXPECTED_METRICS.length - 1);
  assert.equal(counts(db).observations, 1);
  db.close();
});

// ── 7. Receiver clock ─────────────────────────────────────────────────────────

test('P1a: received_at is a Z-anchored receiver instant, distinct from captured_at', () => {
  const db = freshDb();
  project(db);
  const rows = db.prepare('SELECT received_at, captured_at FROM observations').all();
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.match(row.received_at, /Z$/, 'received_at is Z-anchored');
    assert.notEqual(row.received_at, row.captured_at, 'the receiver clock is never the payload clock');
    assert.ok(new Date(row.received_at).getTime() > new Date(CAPTURED_AT).getTime());
  }
  db.close();
});

// ── Degenerate inputs never throw ─────────────────────────────────────────────

test('P1a: a missing persisted entry no-ops (the ~15 test doubles that stub saveAnalyticsData)', () => {
  for (const entry of [undefined, null, {}]) {
    const res = projectScrapeObservations({
      accountId: ACCOUNT_ID,
      platform: SLOT,
      account: ACCOUNT,
      persistedEntry: entry,
    }, { _resolveWiring: writerWiring() });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
    assert.equal(res.minted, 0);
  }
  assert.doesNotThrow(() => projectScrapeObservations(undefined));
  assert.doesNotThrow(() => projectScrapeObservations({}, {}));
});

// ── Runner-level failure tolerance ────────────────────────────────────────────
// Style: tests/scraper-runner-demographics-ingest.test.js:345 — stub the ingest
// module to throw and assert the run still RESOLVES (the snapshot persisted).

test('P1a runner-level: a throwing projection does not fail the scrape', async () => {
  const origResolve = Module._resolveFilename;
  const origLoad = Module._load;
  const electronStub = {
    app: { getPath: () => os.tmpdir() },
    BrowserWindow: { getAllWindows: () => [] },
  };
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };

  const stub = (relative, exports) => {
    const resolved = require.resolve(path.join('..', relative));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
    return resolved;
  };

  let snapshotSaved = false;
  const touched = [];
  touched.push(stub('electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({ accounts: [{ ...ACCOUNT }] }),
    // The new receipt shape — filePath plus the entry actually persisted.
    saveAnalyticsData: async () => {
      snapshotSaved = true;
      return { filePath: '/tmp/does-not-matter.json', entry: persistedEntry() };
    },
    loadLatestData: () => null,
    updateAccount: async () => {},
  }));
  touched.push(stub('electron/usage-tracker', {
    COST_ESTIMATES: { instagram: { total: 0 } },
    logScrapeRun: () => {},
  }));
  touched.push(stub('electron/v2/ingest/scrape-runs-mirror', {
    mirrorInsertRun: () => {},
    mirrorFinishRun: () => {},
    mirrorInsertRawResult: () => {},
    RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
    STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
  }));
  touched.push(stub('electron/comments-runner', { runCommentsScrape: async () => {} }));
  touched.push(stub('electron/v2/ingest/scrape-observations', {
    projectScrapeObservations: () => { throw new Error('Simulated projection failure'); },
    MINT_CAP_PER_RUN: 200,
    COLLECTOR_ID: 'scrape',
  }));
  touched.push(stub('src/scrapers/instagram.js', {
    scrape: async () => ({
      platform: 'Instagram', followers: 45230, following: 0, total_posts: 312, recent_posts: [],
    }),
  }));

  const sessionsResolved = require.resolve(path.join('..', 'electron', 'sessions'));
  const realSessions = require(sessionsResolved);
  const marker = path.join(TEST_BASE, 'sessions-marker.json');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '{}');
  require.cache[sessionsResolved] = {
    id: sessionsResolved,
    filename: sessionsResolved,
    loaded: true,
    exports: { ...realSessions, sharedSessionStoragePath: () => marker },
  };
  touched.push(sessionsResolved);

  delete require.cache[require.resolve('../electron/scraper-runner')];
  const runner = require('../electron/scraper-runner');

  let threw = null;
  try {
    await runner.runScraper(ACCOUNT_ID, SLOT, null, { maxPosts: 5, skipComments: true });
  } catch (err) {
    threw = err;
  } finally {
    for (const resolved of touched) delete require.cache[resolved];
    delete require.cache[require.resolve('../electron/scraper-runner')];
    Module._resolveFilename = origResolve;
    Module._load = origLoad;
  }

  assert.equal(threw, null, 'a projection failure must never fail the scrape');
  assert.equal(snapshotSaved, true, 'the snapshot persisted before the projection ran');
});
