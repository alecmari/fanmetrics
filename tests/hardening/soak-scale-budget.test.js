'use strict';

// Track B3 — soak-scale-budget
// Seeds a large synthetic dataset (~20 accounts × 1000 posts × 3 metric points
// = ~60k post_metric_points) and measures read-model latency.
// GREEN = result shape OK AND within budget.
// EXECUTABLE BACKLOG red = asserts CORRECT behaviour for a known-unfixed bug
//   pinned as DEEP-010 (no account_id index → cross-account full scans).

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

// ── Hermetic temp base ──────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden2-soak-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  {
    app:           { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

const { bootstrap, getDb, closeDatabase, withTransaction } =
  require('../../electron/v2/db/index');

// ── DB rotation helper ──────────────────────────────────────────────────────
let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, `db-${_n}.sqlite`));
}

// ── Read-model imports (after electron stub is installed) ───────────────────
const { upsertAccount, upsertPlatform } =
  require('../../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } =
  require('../../electron/v2/write-models/posts');
const { upsertDailySnapshot } =
  require('../../electron/v2/write-models/snapshots');
const { loadDashboard } =
  require('../../electron/v2/read-models/dashboard-read-model');
const { loadPostHistory } =
  require('../../electron/v2/read-models/post-history-read-model');
const { loadCompare } =
  require('../../electron/v2/read-models/compare-read-model');

// ── Seed constants ──────────────────────────────────────────────────────────
const NUM_ACCOUNTS   = 20;
const POSTS_PER_ACCT = 1000;
const METRICS_PER_POST = 3;
const PLATFORM_KEY   = 'instagram';
const BASE_PLATFORM  = 'instagram';

// Performance budgets (ms). These are generous — the purpose is to detect
// catastrophic regressions (cross-account full scans, missing indexes) not to
// enforce sub-millisecond SLAs. Adjust if hardware is consistently slower.
const BUDGET_MS = {
  loadDashboard:    3000,
  loadPostHistory:  3000,
  loadCompare:      3000,
};

// ── Cleanup on process exit ─────────────────────────────────────────────────
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Seed helper ─────────────────────────────────────────────────────────────
// Returns the accountId of account 0 (the one we'll query against).
function seedLargeDataset() {
  // One DB for the whole soak test.
  freshDb();

  // Pre-compile all the raw INSERT statements for speed (bypassing the
  // write-model layer for bulk inserts avoids per-call overhead).
  const db = getDb();

  // We use the write-model for accounts/platforms (few rows) then raw SQL for
  // the bulk data to keep seeding fast (withTransaction wraps all of it).
  let firstAccountId = null;

  withTransaction(() => {
    for (let a = 0; a < NUM_ACCOUNTS; a++) {
      const accountId = `soak-acct-${String(a).padStart(3, '0')}`;
      if (a === 0) firstAccountId = accountId;

      // account row
      db.prepare(`
        INSERT INTO accounts (id, name, created_at, updated_at)
        VALUES (?, ?, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z')
        ON CONFLICT(id) DO NOTHING
      `).run(accountId, `Soak Artist ${a}`);

      // platform row
      db.prepare(`
        INSERT INTO account_platforms
          (account_id, platform_key, base_platform, enabled, created_at, updated_at)
        VALUES (?, ?, ?, 1, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z')
        ON CONFLICT(account_id, platform_key) DO NOTHING
      `).run(accountId, PLATFORM_KEY, BASE_PLATFORM);

      // daily_snapshots — 30 days, one per day
      for (let d = 0; d < 30; d++) {
        const date = new Date(Date.UTC(2024, 0, d + 1)).toISOString().slice(0, 10);
        const scrapedAt = `${date}T12:00:00.000Z`;
        db.prepare(`
          INSERT INTO daily_snapshots
            (account_id, platform_key, base_platform, snapshot_date, scraped_at,
             followers, payload_json)
          VALUES (?, ?, ?, ?, ?, ?, '{}')
          ON CONFLICT(account_id, platform_key, snapshot_date) DO NOTHING
        `).run(accountId, PLATFORM_KEY, BASE_PLATFORM, date, scrapedAt,
          10000 + a * 100 + d);
      }

      // posts + metric points (bulk via raw prepared statements)
      const insertPost = db.prepare(`
        INSERT INTO posts
          (account_id, platform_key, base_platform, external_post_id, canonical_key,
           post_type, caption, published_at, indexed_at, payload_json)
        VALUES (?, ?, ?, ?, ?, 'image', ?, ?, ?, '{}')
        ON CONFLICT(account_id, platform_key, external_post_id) DO NOTHING
      `);
      const insertMetric = db.prepare(`
        INSERT INTO post_metric_points
          (post_id, account_id, captured_at, likes, comments, views, payload_json)
        VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
        ON CONFLICT(post_id, captured_at) DO NOTHING
      `);

      for (let p = 0; p < POSTS_PER_ACCT; p++) {
        const extId = `post-${a}-${p}`;
        const canonKey = `${PLATFORM_KEY}:${extId}`;
        // Spread posts across 2024
        const dayOffset = p % 365;
        const pubDate = new Date(Date.UTC(2024, 0, 1 + dayOffset)).toISOString().slice(0, 10);
        const pubAt   = `${pubDate}T10:00:00.000Z`;
        const idxAt   = `${pubDate}T10:05:00.000Z`;
        const caption = `Post caption ${a}-${p} #tag${p % 10} #tag${(p + 3) % 10}`;

        insertPost.run(accountId, PLATFORM_KEY, BASE_PLATFORM,
          extId, canonKey, caption, pubAt, idxAt);

        // Get the inserted post's integer id
        const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonKey);
        if (!row) continue;
        const postId = row.id;

        // METRICS_PER_POST metric points at different captured_at timestamps
        for (let m = 0; m < METRICS_PER_POST; m++) {
          const capturedAt = `${pubDate}T${10 + m}:30:00.000Z`;
          insertMetric.run(
            postId, capturedAt,
            100 + p + m * 10,   // likes
            5  + m,              // comments
            500 + p * 2 + m,     // views
          );
        }
      }
    }
  });

  return firstAccountId;
}

// ── Seed once for all timing tests ─────────────────────────────────────────
let TARGET_ACCOUNT_ID;

// We run seeding inside a test so node:test can time it and report failures.
test('SETUP — seed large synthetic dataset (~20 accounts × 1000 posts × 3 metric points)', (t) => {
  const start = Date.now();
  TARGET_ACCOUNT_ID = seedLargeDataset();
  const elapsed = Date.now() - start;
  t.diagnostic(`Seed complete in ${elapsed}ms. Target account: ${TARGET_ACCOUNT_ID}`);
  assert.ok(TARGET_ACCOUNT_ID, 'firstAccountId must be non-null');

  // Sanity: verify approximate row counts.
  const db = getDb();
  const postCount = db.prepare(
    'SELECT COUNT(*) AS n FROM posts WHERE account_id = ?'
  ).get(TARGET_ACCOUNT_ID);
  const metricCount = db.prepare(`
    SELECT COUNT(*) AS n FROM post_metric_points
    WHERE post_id IN (SELECT id FROM posts WHERE account_id = ?)
  `).get(TARGET_ACCOUNT_ID);
  const totalMetrics = db.prepare('SELECT COUNT(*) AS n FROM post_metric_points').get();

  t.diagnostic(`Posts for target account: ${postCount.n}`);
  t.diagnostic(`Metric points for target account: ${metricCount.n}`);
  t.diagnostic(`Total metric points across all accounts: ${totalMetrics.n}`);

  assert.equal(postCount.n, POSTS_PER_ACCT,
    `Expected ${POSTS_PER_ACCT} posts, got ${postCount.n}`);
  assert.ok(metricCount.n >= POSTS_PER_ACCT * METRICS_PER_POST * 0.95,
    `Expected ~${POSTS_PER_ACCT * METRICS_PER_POST} metric points, got ${metricCount.n}`);
});

// ── loadDashboard performance + shape ──────────────────────────────────────
test('GREEN — loadDashboard returns correct shape', (t) => {
  const start  = Date.now();
  const result = loadDashboard(TARGET_ACCOUNT_ID);
  const elapsed = Date.now() - start;

  t.diagnostic(`loadDashboard elapsed: ${elapsed}ms (budget: ${BUDGET_MS.loadDashboard}ms)`);

  // Shape assertions
  assert.ok(result, 'result must be truthy');
  assert.ok(result.artist, 'result.artist must exist');
  assert.equal(result.artist.id, TARGET_ACCOUNT_ID, 'artist.id must match');
  assert.ok(Array.isArray(result.platformCards), 'platformCards must be an array');
  assert.ok(result.platformCards.length >= 1, 'must have at least one platform card');
  assert.ok(Array.isArray(result.recentPostGroups), 'recentPostGroups must be an array');
  assert.ok(typeof result.artist.totalReach === 'number', 'totalReach must be a number');
  assert.ok(result.postsIndexed >= 0, 'postsIndexed must be >= 0');

  if (elapsed > BUDGET_MS.loadDashboard) {
    // EXECUTABLE BACKLOG: DEEP-010 — no account_id index → cross-account full scans
    assert.fail(
      `loadDashboard took ${elapsed}ms, budget is ${BUDGET_MS.loadDashboard}ms. ` +
      'DEEP-010: missing index on post_metric_points(post_id) or posts(account_id) ' +
      'causes cross-account full scans at scale.'
    );
  }

  assert.ok(elapsed <= BUDGET_MS.loadDashboard,
    `loadDashboard must complete within ${BUDGET_MS.loadDashboard}ms, took ${elapsed}ms`);
});

// ── loadPostHistory performance + shape ────────────────────────────────────
test('GREEN — loadPostHistory(limit 30) returns correct shape', (t) => {
  const start  = Date.now();
  const result = loadPostHistory(TARGET_ACCOUNT_ID, { limit: 30 });
  const elapsed = Date.now() - start;

  t.diagnostic(`loadPostHistory elapsed: ${elapsed}ms (budget: ${BUDGET_MS.loadPostHistory}ms)`);

  // Shape assertions
  assert.ok(result, 'result must be truthy');
  assert.ok(Array.isArray(result.posts), 'result.posts must be an array');
  assert.ok(result.posts.length <= 30, `must return at most 30 posts, got ${result.posts.length}`);
  assert.ok(result.posts.length >= 1, 'must return at least 1 post');

  // Each post should have required fields
  const first = result.posts[0];
  assert.ok(first, 'first post must exist');
  assert.ok(typeof first.id === 'number', 'post.id must be a number');
  assert.ok(typeof first.platform === 'string', 'post.platform must be a string');

  if (elapsed > BUDGET_MS.loadPostHistory) {
    // EXECUTABLE BACKLOG: DEEP-010 — no account_id index → cross-account full scans
    assert.fail(
      `loadPostHistory took ${elapsed}ms, budget is ${BUDGET_MS.loadPostHistory}ms. ` +
      'DEEP-010: missing index on post_metric_points(post_id) or posts(account_id) ' +
      'causes cross-account full scans at scale.'
    );
  }

  assert.ok(elapsed <= BUDGET_MS.loadPostHistory,
    `loadPostHistory must complete within ${BUDGET_MS.loadPostHistory}ms, took ${elapsed}ms`);
});

// ── loadCompare performance + shape ────────────────────────────────────────
test('GREEN — loadCompare returns correct shape', (t) => {
  const db     = getDb();
  const start  = Date.now();
  const result = loadCompare(db, TARGET_ACCOUNT_ID, {});
  const elapsed = Date.now() - start;

  t.diagnostic(`loadCompare elapsed: ${elapsed}ms (budget: ${BUDGET_MS.loadCompare}ms)`);

  // Shape assertions
  assert.ok(result, 'result must be truthy');
  assert.equal(result.ok, true, 'result.ok must be true');
  assert.ok(Array.isArray(result.groups), 'result.groups must be an array');
  assert.ok(result.ledger, 'result.ledger must exist');
  assert.ok(typeof result.ledger.totalSocial === 'number',
    'ledger.totalSocial must be a number');
  // totalSocial should be > 0 since we seeded instagram posts
  assert.ok(result.ledger.totalSocial > 0,
    `ledger.totalSocial should be > 0, got ${result.ledger.totalSocial}`);

  if (elapsed > BUDGET_MS.loadCompare) {
    // EXECUTABLE BACKLOG: DEEP-010 — no account_id index → cross-account full scans
    assert.fail(
      `loadCompare took ${elapsed}ms, budget is ${BUDGET_MS.loadCompare}ms. ` +
      'DEEP-010: missing index on post_metric_points(post_id) or posts(account_id) ' +
      'causes cross-account full scans at scale.'
    );
  }

  assert.ok(elapsed <= BUDGET_MS.loadCompare,
    `loadCompare must complete within ${BUDGET_MS.loadCompare}ms, took ${elapsed}ms`);
});

// ── Cross-account isolation correctness ────────────────────────────────────
test('GREEN — loadDashboard is correctly scoped to the target account only', () => {
  // Query a different account — must not bleed target account's data
  const otherAccountId = 'soak-acct-001'; // account index 1
  const result = loadDashboard(otherAccountId);
  assert.ok(result, 'result for other account must be truthy');
  assert.ok(result.artist, 'other account must have artist data');
  assert.equal(result.artist.id, otherAccountId, 'artist.id must match the queried account');
  assert.notEqual(result.artist.id, TARGET_ACCOUNT_ID,
    'other account must not return target account data');
  // Its own post count should equal POSTS_PER_ACCT
  assert.equal(result.postsIndexed, POSTS_PER_ACCT,
    `account 1 should also have ${POSTS_PER_ACCT} posts`);
});

// ── Repeated call stability (warm path) ─────────────────────────────────────
test('GREEN — repeated loadDashboard calls are stable and fast (warm SQLite cache)', (t) => {
  const RUNS = 5;
  const times = [];
  for (let i = 0; i < RUNS; i++) {
    const start = Date.now();
    loadDashboard(TARGET_ACCOUNT_ID);
    times.push(Date.now() - start);
  }
  const max  = Math.max(...times);
  const avg  = Math.round(times.reduce((s, v) => s + v, 0) / RUNS);
  t.diagnostic(`Repeated loadDashboard (${RUNS}x): times=[${times.join(',')}]ms avg=${avg}ms max=${max}ms`);
  assert.ok(max <= BUDGET_MS.loadDashboard,
    `Max repeated call ${max}ms must be <= budget ${BUDGET_MS.loadDashboard}ms`);
});
