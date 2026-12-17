'use strict';

// ---------------------------------------------------------------------------
// PHASE 2 — the post-metrics→observations projection
// (electron/v2/ingest/post-metric-observations.js).
//
// What is pinned here:
//
//   1. WRITER GATE — a pull-only device mints 0 rows and enqueues 0 outbox ops;
//      an unresolvable wiring and an empty org both refuse.
//   2. HAPPY PATH — the subject is the ACCOUNT's `acct:` ref, the post lives in
//      `metric_key` as `post:<external_post_id>:<metric>`, and every row's
//      `dedup_key` equals an INDEPENDENTLY computed `deriveDedupKey`.
//   3. ZERO vs NULL — `likes: 0` mints a row with `value = 0`; `views: NULL`
//      mints NOTHING (no row, no `absent_reason` row).
//   4. FLOATS — a non-integer column value mints nothing.
//   5. SCRAPE ISOLATION — a metric row from a DIFFERENT `captured_at` is not
//      projected by this run.
//   6. REPLAY — a second identical call writes nothing and enqueues nothing.
//   7. MINT CAP — enforced, reported as `capped`, and still `ok: true`.
//   8. UNRESOLVED SUBJECT — nothing minted, one structured warn.
//   9. THROWING WRITE MODEL — a non-throwing {ok:false} envelope.
//  10. RUNNER LEVEL — a throwing projection never fails the scrape, AND the U4
//      findings hook still runs AFTER it.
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
  projectPostMetricObservations,
  MINT_CAP_PER_RUN,
  COLLECTOR_ID,
} = require('../electron/v2/ingest/post-metric-observations');

// ── Harness (tests/scrape-observations-projection.test.js:45-56) ──────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'post-metric-observations-'));
let dbCounter = 0;

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `proj-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  seedAccount(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const ACCOUNT_ID = 'acc-p2-0001';
const SLOT = 'instagram_2';
const BASE = 'instagram';
const HANDLE = 'greendoor';
const ORG_ID = 'org-p2-0001';
const DEVICE_ID = 'device-p2-writer';
const CAPTURED_AT = '2026-08-03T12:00:00.000Z';
const OTHER_CAPTURE = '2026-08-01T09:00:00.000Z';
const PERIOD_BUCKET = derivePeriodBucket(CAPTURED_AT);

const ACCOUNT = Object.freeze({
  id: ACCOUNT_ID,
  name: 'Green Door Artists',
  platforms: { [SLOT]: { enabled: true, username: HANDLE } },
});

const SUBJECT_REF = deriveIdentity(ACCOUNT_ID, ACCOUNT.name, SLOT, ACCOUNT.platforms[SLOT]).subject_ref;

const POST_A = 'ig-post-a';
const POST_B = 'ig-post-b';

function seedAccount(db) {
  db.prepare(
    'INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
  ).run(ACCOUNT_ID, ACCOUNT.name, CAPTURED_AT, CAPTURED_AT);
}

/** Insert one post plus one `post_metric_points` row for it. */
function seedPost(db, externalPostId, metrics, capturedAt = CAPTURED_AT, over = {}) {
  const accountId = over.accountId || ACCOUNT_ID;
  const platformKey = over.platformKey || SLOT;
  const existing = db.prepare(
    'SELECT id FROM posts WHERE account_id = ? AND platform_key = ? AND external_post_id = ?',
  ).get(accountId, platformKey, externalPostId);
  let postId = existing ? existing.id : null;
  if (postId === null) {
    db.prepare(`
      INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(accountId, platformKey, BASE, externalPostId,
      `${platformKey}:${externalPostId}`, capturedAt);
    postId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  }
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, shares, saves)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(postId, accountId, capturedAt,
    metrics.likes ?? null, metrics.comments ?? null, metrics.views ?? null,
    metrics.shares ?? null, metrics.saves ?? null);
  return postId;
}

/**
 * The default capture: a genuine 0 on each post, a genuine NULL on each post.
 * 7 integer values across the two posts; 3 NULLs.
 */
function seedDefaultCapture(db) {
  seedPost(db, POST_A, { likes: 0, comments: 4, views: null, shares: 2, saves: 7 });
  seedPost(db, POST_B, { likes: 10, comments: 0, views: 100, shares: null, saves: null });
}

const EXPECTED_KEYS = [
  `post:${POST_A}:likes`,
  `post:${POST_A}:comments`,
  `post:${POST_A}:shares`,
  `post:${POST_A}:saves`,
  `post:${POST_B}:likes`,
  `post:${POST_B}:comments`,
  `post:${POST_B}:views`,
].sort();

function persistedEntry(over = {}) {
  return { scraped_at: CAPTURED_AT, followers: 45230, ...over };
}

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

function project(db, opts = {}, inputOver = {}) {
  return projectPostMetricObservations({
    accountId: ACCOUNT_ID,
    platform: SLOT,
    basePlatform: BASE,
    account: ACCOUNT,
    persistedEntry: persistedEntry(),
    runId: 'run-p2-0001',
    ...inputOver,
  }, { db, _resolveWiring: writerWiring(), ...opts });
}

function counts(db) {
  return {
    observations: db.prepare('SELECT COUNT(*) AS n FROM observations').get().n,
    outbox: db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get().n,
  };
}

function silenceWarn(fn) {
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = () => {};
  try { return fn(); } finally { log.warn = origWarn; }
}

// ── 1. Writer gate ────────────────────────────────────────────────────────────

test('P2 gate: a pull-only device mints 0 observations and 0 outbox operations', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const res = project(db, { _resolveWiring: pullOnlyWiring() });

  assert.equal(res.ok, true, 'a refusal is a no-op, not a failure');
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'E_PROJ_NOT_WRITER');
  assert.equal(res.minted, 0);
  assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
  db.close();
});

test('P2 gate: an unresolvable wiring and an empty org both refuse', () => {
  for (const wiring of [() => null, () => ({ orgId: '', deviceId: DEVICE_ID, adminWriterDeviceId: DEVICE_ID })]) {
    const db = freshDb();
    seedDefaultCapture(db);
    const res = project(db, { _resolveWiring: wiring });
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'E_PROJ_NOT_WRITER');
    assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
    db.close();
  }
});

// ── 2. Happy path ─────────────────────────────────────────────────────────────

test('P2 happy path: the account is the subject, the post lives in metric_key, keys re-derive', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const res = project(db);

  assert.equal(res.ok, true);
  assert.equal(res.minted, EXPECTED_KEYS.length);
  assert.equal(res.duplicate, 0);
  assert.equal(res.skippedSubjects, 0);
  assert.equal(res.skippedPosts, 0);
  assert.equal(res.capped, 0);
  assert.equal(res.failed, 0);

  const rows = db.prepare('SELECT * FROM observations ORDER BY metric_key').all();
  assert.deepEqual(rows.map(r => r.metric_key), EXPECTED_KEYS);

  for (const row of rows) {
    // Recomputed from the six Option-A components with no reference to what the
    // module produced.
    const expectedKey = deriveDedupKey({
      subject_kind: 'platform_account',
      subject_ref: SUBJECT_REF,
      metric: row.metric_key,
      period_kind: 'day',
      period_bucket: PERIOD_BUCKET,
      collector_id: COLLECTOR_ID,
    });
    assert.equal(row.dedup_key, expectedKey, `${row.metric_key} dedup_key must match the independent derivation`);
    assert.equal(row.period_bucket, PERIOD_BUCKET);
    assert.equal(row.period_kind, 'day');
    assert.equal(row.subject_type, 'platform_account');
    assert.equal(row.subject_id, ACCOUNT_ID);
    assert.equal(row.subject_ref, SUBJECT_REF, 'the subject is the ACCOUNT ref, never a per-post subject');
    assert.ok(SUBJECT_REF.startsWith('acct:'), 'the account ref is the resolved acct: form');
    assert.equal(row.platform_key, SLOT, 'platform_key is the SLOT, not the base platform');
    assert.equal(row.org_id, ORG_ID);
    assert.equal(row.value_kind, 'count');
    assert.equal(row.collector_id, COLLECTOR_ID);
    assert.equal(row.captured_at, CAPTURED_AT);
    assert.equal(row.absent_reason, null, 'Phase 2 mints no absent_reason rows');
    assert.equal(row.sync_eligibility, 'eligible');
    // Uniform quality: every post metric is an unlabeled DOM reading.
    assert.equal(row.collector_kind, 'dom_scrape');
    assert.equal(row.quality_kind, 'rounded');
    assert.ok(Number.isInteger(row.value), 'only integers are minted');
    // The locator names the source table, the subject, THE POST, and the UTC
    // evidence day — derived from the same `period_bucket` string that was hashed.
    const externalPostId = row.metric_key.split(':')[1];
    assert.equal(
      row.source_row_ref,
      `post_metric_points:${ACCOUNT_ID}:${SLOT}:${externalPostId}:utcday:${PERIOD_BUCKET}`,
    );
    assert.ok([POST_A, POST_B].includes(externalPostId), 'the post component is the external_post_id');
  }

  // canonical_key is `<platform_key>:<external_post_id>` in this fixture, so a
  // module that used it would produce `post:instagram_2:ig-post-a:likes`.
  const keys = rows.map(r => r.metric_key);
  assert.ok(!keys.some(k => k.includes(`${SLOT}:`)), 'no metric_key carries the canonical_key composite');

  // Every minted row produced exactly one outbox insert operation.
  assert.equal(counts(db).outbox, EXPECTED_KEYS.length);
  db.close();
});

// ── 3. Zero vs null ───────────────────────────────────────────────────────────

test('P2 honesty: likes: 0 mints value = 0; views: NULL mints nothing at all', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  project(db);

  const zero = db.prepare('SELECT value, absent_reason FROM observations WHERE metric_key = ?')
    .get(`post:${POST_A}:likes`);
  assert.ok(zero, 'a genuine zero IS evidence and mints a row');
  assert.equal(zero.value, 0);
  assert.equal(zero.absent_reason, null);

  const zeroB = db.prepare('SELECT value FROM observations WHERE metric_key = ?')
    .get(`post:${POST_B}:comments`);
  assert.equal(zeroB.value, 0);

  for (const missing of [`post:${POST_A}:views`, `post:${POST_B}:shares`, `post:${POST_B}:saves`]) {
    const row = db.prepare('SELECT id FROM observations WHERE metric_key = ?').get(missing);
    assert.equal(row, undefined, `${missing} is NULL at source and mints NOTHING (not even an absent row)`);
  }
  db.close();
});

// ── 4. Floats ─────────────────────────────────────────────────────────────────

test('P2: a non-integer column value mints nothing', () => {
  const db = freshDb();
  seedPost(db, POST_A, { likes: 3.5, comments: 4 });
  const res = project(db);

  assert.equal(res.ok, true);
  assert.equal(res.minted, 1);
  const keys = db.prepare('SELECT metric_key FROM observations').all().map(r => r.metric_key);
  assert.deepEqual(keys, [`post:${POST_A}:comments`], 'the float is not minted');
  db.close();
});

// ── 5. Scrape isolation ───────────────────────────────────────────────────────

test('P2: a metric row from a DIFFERENT captured_at is not projected by this run', () => {
  const db = freshDb();
  seedPost(db, POST_A, { likes: 1, comments: 2 }, CAPTURED_AT);
  // The same post, an EARLIER capture, with values that would be obvious if leaked.
  seedPost(db, POST_A, { likes: 999, comments: 888, views: 777 }, OTHER_CAPTURE);

  const res = project(db);
  assert.equal(res.minted, 2, 'only this capture\'s two integer metrics');

  const rows = db.prepare('SELECT metric_key, value, captured_at FROM observations ORDER BY metric_key').all();
  assert.deepEqual(rows.map(r => r.value).sort((a, b) => a - b), [1, 2]);
  for (const row of rows) {
    assert.equal(row.captured_at, CAPTURED_AT, 'every minted row belongs to THIS capture');
  }
  assert.equal(rows.length, 2, 'the earlier capture\'s 999/888/777 were never projected');
  db.close();
});

// ── 6. Replay ─────────────────────────────────────────────────────────────────

test('P2 replay: a second identical projection writes nothing and enqueues nothing', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const first = project(db);
  assert.equal(first.minted, EXPECTED_KEYS.length);
  const after = counts(db);

  const second = project(db);
  assert.equal(second.ok, true);
  assert.equal(second.minted, 0, 'a replay mints nothing');
  assert.equal(second.duplicate, EXPECTED_KEYS.length, 'a replay takes the duplicate branch');
  assert.deepEqual(counts(db), after, 'observations and sync_outbox are both unchanged');
  db.close();
});

// ── 7. Mint cap ───────────────────────────────────────────────────────────────

test('P2: the mint cap is its own constant, enforced, and reported', () => {
  // 1000 = the runner's own clamp ceiling (200 posts) × 5 metrics — the largest
  // row count one legitimate capture can ever produce. The cap sits ABOVE that
  // ceiling as a defensive bound, not inside normal volume; see the header note
  // "THE CAP IS A BUDGET, NOT A FILTER" in post-metric-observations.js.
  assert.equal(MINT_CAP_PER_RUN, 1000, 'Phase 2 carries its OWN per-run budget, sized above the runner clamp ceiling');
  // It is deliberately NOT Phase 1's constant.
  const phase1 = require('../electron/v2/ingest/scrape-observations');
  assert.notEqual(MINT_CAP_PER_RUN, phase1.MINT_CAP_PER_RUN, 'the two lanes are tuned independently');

  const db = freshDb();
  seedDefaultCapture(db);
  const res = silenceWarn(() => project(db, { _cap: 2 }));

  assert.equal(res.ok, true, 'reaching the budget is not a failure');
  assert.equal(res.minted, 2);
  assert.equal(res.capped, EXPECTED_KEYS.length - 2);
  assert.equal(counts(db).observations, 2);

  // Cap-survivor identity is deterministic, not incidental: METRIC_ROWS_SQL now
  // orders by `published_at DESC, external_post_id` (both test posts share a
  // NULL published_at, so the external_post_id tie-break alone decides), and
  // POST_METRICS iterates likes/comments/views/shares/saves in a fixed order
  // with POST_A's `views` NULL (mints nothing, doesn't count against the cap).
  // So the two survivors of a cap:2 run are always POST_A's likes and comments
  // — recomputed here independently of the module, so a change to either
  // ordering silently breaks this assertion instead of passing by coincidence.
  const survivingKeys = db.prepare('SELECT metric_key FROM observations ORDER BY metric_key').all()
    .map(r => r.metric_key);
  assert.deepEqual(survivingKeys, [`post:${POST_A}:comments`, `post:${POST_A}:likes`].sort(),
    'the cap-2 survivors are deterministic: POST_A (published_at ties, external_post_id sorts first) likes+comments');
  db.close();
});

// ── 8. Unresolved subject ─────────────────────────────────────────────────────

test('P2: an unresolved subject mints nothing and logs exactly once', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const warnings = [];
  const log = require('electron-log');
  const origWarn = log.warn;
  log.warn = (...args) => { warnings.push(args); };
  try {
    const res = project(db, {}, {
      // No username, no externalId, no URL: nothing to derive an identity from.
      account: { id: ACCOUNT_ID, name: 'Green Door Artists', platforms: { [SLOT]: { enabled: true } } },
    });

    assert.equal(res.ok, true);
    assert.equal(res.minted, 0);
    assert.equal(res.skippedSubjects, 1);
    assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
    assert.equal(warnings.length, 1, 'exactly one structured warn per call, not one per post or metric');
    assert.equal(warnings[0][1].accountId, ACCOUNT_ID);
    assert.equal(warnings[0][1].platformKey, SLOT);
    assert.equal(typeof warnings[0][1].unresolved_reason, 'string');
    assert.ok(Array.isArray(warnings[0][1].candidate_fields));
  } finally {
    log.warn = origWarn;
    db.close();
  }
});

// ── 9. Throwing write model ───────────────────────────────────────────────────

test('P2: a throwing acceptObservation yields a non-throwing ok:false envelope', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const res = silenceWarn(() => project(db, {
    _acceptObservation: () => { throw new Error('Simulated write-model failure'); },
  }));

  assert.equal(res.ok, false);
  assert.equal(res.reason, 'E_PROJ_ACCEPT_FAILED');
  assert.equal(res.minted, 0);
  assert.equal(res.failed, EXPECTED_KEYS.length, 'every attempted metric failed');
  assert.deepEqual(counts(db), { observations: 0, outbox: 0 });
  db.close();
});

test('P2 envelope: a mid-loop failure is reported, not swallowed', () => {
  const db = freshDb();
  seedDefaultCapture(db);
  const { acceptObservation } = require('../electron/v2/write-models/observations');
  let calls = 0;
  const res = silenceWarn(() => project(db, {
    _acceptObservation: (draft, options) => {
      calls += 1;
      if (calls === 2) throw new Error('Simulated mid-loop write-model failure');
      return acceptObservation(draft, options);
    },
  }));

  assert.equal(res.ok, false);
  assert.equal(res.failed, 1, 'exactly the one throwing metric is counted');
  assert.equal(res.minted, EXPECTED_KEYS.length - 1, 'the surviving metrics still minted');
  db.close();
});

// ── Degenerate inputs never throw ─────────────────────────────────────────────

test('P2: degenerate inputs no-op rather than throw', () => {
  for (const entry of [undefined, null, {}]) {
    const res = projectPostMetricObservations({
      accountId: ACCOUNT_ID,
      platform: SLOT,
      account: ACCOUNT,
      persistedEntry: entry,
    }, { _resolveWiring: writerWiring() });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
    assert.equal(res.minted, 0);
  }
  assert.doesNotThrow(() => projectPostMetricObservations(undefined));
  assert.doesNotThrow(() => projectPostMetricObservations({}, {}));

  // A capture with no post-metric rows at all is a skip, not a failure.
  const db = freshDb();
  const res = project(db);
  assert.equal(res.ok, true);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'no_post_metrics');
  db.close();
});

// ── 10. Runner-level failure tolerance + hook ORDER ───────────────────────────
// Style: tests/scrape-observations-projection.test.js:445 — stub the ingest
// module to throw and assert the run still RESOLVES (the snapshot persisted).
// This one additionally pins that the U4 findings hook runs AFTER this lane.

test('P2 runner-level: a throwing projection does not fail the scrape, and findings still run after it', async () => {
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

  const order = [];
  let snapshotSaved = false;
  const touched = [];
  touched.push(stub('electron/store', {
    isTombstoned: () => false,
    loadSettings: () => ({}),
    loadAccounts: () => ({ accounts: [{ ...ACCOUNT }] }),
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
    projectScrapeObservations: () => { order.push('p1a'); return { ok: true, minted: 0, duplicate: 0 }; },
    MINT_CAP_PER_RUN: 200,
    COLLECTOR_ID: 'scrape',
  }));
  touched.push(stub('electron/v2/ingest/post-metric-observations', {
    projectPostMetricObservations: () => {
      order.push('post-metrics');
      throw new Error('Simulated post-metric projection failure');
    },
    MINT_CAP_PER_RUN: 500,
    COLLECTOR_ID: 'scrape',
  }));
  touched.push(stub('electron/v2/findings/runner', {
    runFindingsEvaluation: () => { order.push('findings'); return { ok: true }; },
    ENGINE_PARAMS: {},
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

  assert.equal(threw, null, 'a post-metric projection failure must never fail the scrape');
  assert.equal(snapshotSaved, true, 'the snapshot persisted before the projection ran');
  assert.deepEqual(order, ['p1a', 'post-metrics', 'findings'],
    'the post-metric lane sits between the P1a projection and the U4 findings hook, and findings still runs',
  );
});
