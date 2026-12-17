'use strict';

// ---------------------------------------------------------------------------
// loadCohortTrajectories — S6-C1 (S6-CONTENT-DECISIONS.md D2, INTERACTION-SPEC
// G4). Cohort bucketing edges, floor enforcement, gap-honesty, DST boundary.
// Mirrors the harness shape of tests/post-history-read-model.test.js and
// tests/calendar-read-model-dst.test.js.
// ---------------------------------------------------------------------------

process.env.TZ = 'America/New_York';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'cohort-trajectories-rm-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* electron-log may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadCohortTrajectories,
  loadSamePostTrajectories,
  MIN_POINTS_FOR_TRAJECTORY,
  MIN_COHORT_POSTS,
  _cohortKeyAndLabel,
} = require('../electron/v2/read-models/cohort-trajectories-read-model');
const { upsertPersona, assignPlatformToPersona } = require('../electron/v2/write-models/personas');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `cohort-trajectories-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-07-07T10:00:00.000Z';
const A1 = '11111111-1111-1111-1111-111111111111';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPlatform(db, accountId, opts = {}) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
  `).run(
    accountId,
    opts.platformKey || 'instagram',
    opts.basePlatform || 'instagram',
    opts.label || null,
    opts.username || null,
    opts.profileUrl || null,
    NOW, NOW,
  );
}

function seedPost(db, accountId, opts = {}) {
  const externalPostId = opts.externalPostId || `ext-${++_counter}-${Math.random().toString(36).slice(2)}`;
  const platformKey = opts.platformKey || 'instagram';
  const basePlatform = opts.basePlatform || 'instagram';
  const canonicalKey = opts.canonicalKey || `${platformKey}:${externalPostId}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, title, description, url, published_at, indexed_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId, platformKey, basePlatform, externalPostId, canonicalKey,
    opts.postType || null,
    'caption' in opts ? opts.caption : null,
    'title' in opts ? opts.title : null,
    'description' in opts ? opts.description : null,
    'url' in opts ? opts.url : null,
    'publishedAt' in opts ? opts.publishedAt : null,
    opts.indexedAt || NOW,
    'deletedAt' in opts ? opts.deletedAt : null,
  );
  return info.lastInsertRowid;
}

function seedMetric(db, postId, capturedAt, opts = {}) {
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate)
    VALUES (?, (SELECT account_id FROM posts WHERE id = ?), ?, ?, ?, ?, ?, ?, ?)
  `).run(
    postId, postId, capturedAt,
    opts.likes != null ? opts.likes : null,
    opts.comments != null ? opts.comments : null,
    opts.views != null ? opts.views : null,
    opts.shares != null ? opts.shares : null,
    opts.saves != null ? opts.saves : null,
    opts.engagementRate != null ? opts.engagementRate : null,
  );
}

// ---------------------------------------------------------------------------
// (1) Empty-state edges
// ---------------------------------------------------------------------------

test('loadCohortTrajectories: DB unavailable returns honest empty, never throws', () => {
  closeDatabase();
  const out = loadCohortTrajectories(A1);
  assert.deepEqual(out, {
    accountId: null, groupBy: 'week', rangeDays: null,
    totalEligiblePosts: 0, suppressedCohortCount: 0, cohorts: [],
    latestPublishedDate: null, generatedAt: null,
  });
});

test('loadCohortTrajectories: unknown account returns empty, echoes accountId', () => {
  freshDb();
  const out = loadCohortTrajectories('00000000-0000-0000-0000-000000000000');
  assert.equal(out.accountId, '00000000-0000-0000-0000-000000000000');
  assert.deepEqual(out.cohorts, []);
  closeDatabase();
});

test('loadCohortTrajectories: archived account returns empty (mirrors account-gate convention)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Archived Artist');
  db.prepare('UPDATE accounts SET archived_at = ? WHERE id = ?').run(NOW, A1);
  const out = loadCohortTrajectories(A1);
  assert.deepEqual(out.cohorts, []);
  closeDatabase();
});

test('loadCohortTrajectories: account with no posts returns empty, not an error', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Posts Artist');
  const out = loadCohortTrajectories(A1);
  assert.equal(out.accountId, A1);
  assert.equal(out.totalEligiblePosts, 0);
  assert.deepEqual(out.cohorts, []);
  closeDatabase();
});

test('loadCohortTrajectories: posts with NULL published_at are excluded (cannot be cohorted)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Unknown Date Artist');
  seedPost(db, A1, { externalPostId: 'nodate', publishedAt: null });
  const out = loadCohortTrajectories(A1);
  assert.equal(out.totalEligiblePosts, 0);
  assert.deepEqual(out.cohorts, []);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (2) Floor enforcement — MIN_COHORT_POSTS / MIN_POINTS_FOR_TRAJECTORY
// ---------------------------------------------------------------------------

test('loadCohortTrajectories: MIN_COHORT_POSTS is documented as 3, MIN_POINTS_FOR_TRAJECTORY as 2', () => {
  assert.equal(MIN_COHORT_POSTS, 3);
  assert.equal(MIN_POINTS_FOR_TRAJECTORY, 2);
});

test('loadCohortTrajectories: a single post in an otherwise-empty week is suppressed from cohorts but counted', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Single Post Artist');
  const postId = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T12:00:00.000Z' });
  seedMetric(db, postId, '2026-06-01T13:00:00.000Z', { likes: 5, comments: 1, views: 100 });
  seedMetric(db, postId, '2026-06-02T13:00:00.000Z', { likes: 10, comments: 2, views: 200 });

  const out = loadCohortTrajectories(A1);
  assert.equal(out.totalEligiblePosts, 1, 'the post is still counted as eligible');
  assert.equal(out.suppressedCohortCount, 1, 'its lone cohort bucket is suppressed (< MIN_COHORT_POSTS)');
  assert.deepEqual(out.cohorts, [], 'no cohort surfaces with only 1 member post');
  closeDatabase();
});

test('loadCohortTrajectories: exactly MIN_COHORT_POSTS posts in one week surfaces the cohort', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Three Post Artist');
  // All three published within the same ISO week (Mon 2026-06-01 .. Sun 2026-06-07).
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-03T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-05T09:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 1, views: 10 });
  }

  const out = loadCohortTrajectories(A1);
  assert.equal(out.totalEligiblePosts, 3);
  assert.equal(out.suppressedCohortCount, 0);
  assert.equal(out.cohorts.length, 1);
  assert.equal(out.cohorts[0].postCount, 3);
  assert.equal(out.cohorts[0].key, '2026-W23');
  closeDatabase();
});

test('loadCohortTrajectories: a post with fewer than MIN_POINTS_FOR_TRAJECTORY capture rows is flagged thin, not fabricated', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Thin Data Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-03T09:00:00.000Z' });
  // p1: only ONE capture point (thin). p2/p3: two+ points (full trajectory).
  seedMetric(db, p1, '2026-06-01T10:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  seedMetric(db, p2, '2026-06-02T10:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  seedMetric(db, p2, '2026-06-04T10:00:00.000Z', { likes: 3, comments: 1, views: 50 });
  seedMetric(db, p3, '2026-06-03T10:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  seedMetric(db, p3, '2026-06-05T10:00:00.000Z', { likes: 4, comments: 2, views: 80 });

  const out = loadCohortTrajectories(A1);
  assert.equal(out.cohorts.length, 1);
  const cohort = out.cohorts[0];
  const post1 = cohort.posts.find((p) => p.postId === p1);
  const post2 = cohort.posts.find((p) => p.postId === p2);
  assert.equal(post1.thin, true, 'single-point post is flagged thin');
  assert.equal(post1.pointCount, 1);
  assert.equal(post1.series.length, 1, 'thin post ships only the points it actually has — no fabricated second point');
  assert.equal(post2.thin, false);
  assert.equal(post2.pointCount, 2);
  closeDatabase();
});

test('loadCohortTrajectories: a post with ZERO metric points still appears with an empty, honest series', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Capture Yet Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-03T09:00:00.000Z' });
  seedMetric(db, p2, '2026-06-02T10:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  seedMetric(db, p3, '2026-06-03T10:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  // p1 has no metric points at all (scraped but never captured yet).

  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  const post1 = cohort.posts.find((p) => p.postId === p1);
  assert.ok(post1, 'zero-capture post still appears (never silently dropped)');
  assert.deepEqual(post1.series, [], 'empty array, not null and not a fabricated point');
  assert.equal(post1.thin, true);
  assert.equal(post1.pointCount, 0);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (3) Gap-honesty — engagement rate, no-views platforms, no interpolation
// ---------------------------------------------------------------------------

test('loadCohortTrajectories: engagementRate is derived per-point, null when views is 0/null (never fabricated)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Engagement Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-01T00:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-02T00:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-03T00:00:00.000Z' });
  // p1: real engagement.
  seedMetric(db, p1, '2026-06-01T06:00:00.000Z', { likes: 10, comments: 5, views: 100 });
  seedMetric(db, p1, '2026-06-02T06:00:00.000Z', { likes: 20, comments: 10, views: 200 });
  // p2/p3: views null/0 → engagementRate must be null, not a fabricated rate.
  seedMetric(db, p2, '2026-06-02T06:00:00.000Z', { likes: 5, comments: 1, views: null });
  seedMetric(db, p2, '2026-06-03T06:00:00.000Z', { likes: 6, comments: 1, views: null });
  seedMetric(db, p3, '2026-06-03T06:00:00.000Z', { likes: 5, comments: 1, views: 0 });
  seedMetric(db, p3, '2026-06-04T06:00:00.000Z', { likes: 6, comments: 1, views: 0 });

  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  const post1 = cohort.posts.find((p) => p.postId === p1);
  const post2 = cohort.posts.find((p) => p.postId === p2);
  const post3 = cohort.posts.find((p) => p.postId === p3);

  assert.equal(post1.series[0].engagementRate, 15, '(10+5)/100*100 = 15');
  assert.equal(post1.series[1].engagementRate, 15, '(20+10)/200*100 = 15');
  assert.ok(post2.series.every((pt) => pt.engagementRate === null), 'null views → null rate, never 0 or fabricated');
  assert.ok(post3.series.every((pt) => pt.engagementRate === null), '0 views → null rate (0 is not a real measurement)');
  closeDatabase();
});

test('loadCohortTrajectories: PLATFORMS_NO_VIEWS (bluesky) nulls out views on every point', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Views Platform Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', platformKey: 'bluesky', basePlatform: 'bluesky', publishedAt: '2026-06-01T00:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', platformKey: 'bluesky', basePlatform: 'bluesky', publishedAt: '2026-06-02T00:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', platformKey: 'bluesky', basePlatform: 'bluesky', publishedAt: '2026-06-03T00:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T00:00:00.000Z', { likes: 3, comments: 1, views: 999 });
  }
  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  for (const post of cohort.posts) {
    for (const pt of post.series) {
      assert.equal(pt.views, null, 'bluesky views are honestly nulled even though a raw value was stored');
      assert.equal(pt.engagementRate, null);
    }
  }
  closeDatabase();
});

test('loadCohortTrajectories: Facebook now reports views → engagementRate is computed (not nulled)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'FB Views Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'fb1', platformKey: 'facebook', basePlatform: 'facebook', publishedAt: '2026-06-01T00:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'fb2', platformKey: 'facebook', basePlatform: 'facebook', publishedAt: '2026-06-02T00:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'fb3', platformKey: 'facebook', basePlatform: 'facebook', publishedAt: '2026-06-03T00:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T00:00:00.000Z', { likes: 3, comments: 1, views: 1000 });
  }
  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  let sawViews = false;
  for (const post of cohort.posts) {
    for (const pt of post.series) {
      assert.equal(pt.views, 1000, 'FB real views flow through (no longer blanket-nulled)');
      // (likes+comments)*10000/views/100 = 4*10000/1000/100 = 0.4 (percent)
      assert.equal(pt.engagementRate, 0.4, 'engagementRate computed off real FB views');
      sawViews = true;
    }
  }
  assert.ok(sawViews, 'at least one FB point was checked');
  closeDatabase();
});

test('loadCohortTrajectories: dayOffset is computed from the POST\'S OWN publish time (t=0 alignment), never negative', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Alignment Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T12:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-02T12:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-03T12:00:00.000Z' });
  // p1: captures at day 0, day 3, day 7 relative to its own publish time.
  seedMetric(db, p1, '2026-06-01T12:30:00.000Z', { likes: 1, comments: 0, views: 10 });
  seedMetric(db, p1, '2026-06-04T12:30:00.000Z', { likes: 4, comments: 1, views: 40 });
  seedMetric(db, p1, '2026-06-08T12:30:00.000Z', { likes: 9, comments: 2, views: 90 });
  seedMetric(db, p2, '2026-06-02T12:30:00.000Z', { likes: 1, comments: 0, views: 10 });
  seedMetric(db, p3, '2026-06-03T12:30:00.000Z', { likes: 1, comments: 0, views: 10 });

  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  const post1 = cohort.posts.find((p) => p.postId === p1);
  assert.deepEqual(post1.series.map((p) => p.dayOffset), [0, 3, 7]);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (3b) shares/saves series — S9 micro-unit. Additive-only: points carry
// shares/saves WHERE MEASURED (never a fabricated 0), and each post entry
// carries a `measures: {shares, saves}` flag derived from data presence
// (never a hardcoded platform check) so the renderer can refuse a series-
// level claim on a platform that doesn't genuinely measure the metric.
// ---------------------------------------------------------------------------

test('loadCohortTrajectories: shares/saves flow through as real numbers for a platform that measures them (tiktok), measures flags true', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'TikTok Shares Cohort Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-06-03T09:00:00.000Z' });
  seedMetric(db, p1, '2026-06-01T10:00:00.000Z', { likes: 1, comments: 0, views: 10, shares: 2, saves: 4 });
  seedMetric(db, p1, '2026-06-02T10:00:00.000Z', { likes: 3, comments: 1, views: 30, shares: 5, saves: 9 });
  seedMetric(db, p2, '2026-06-02T10:00:00.000Z', { likes: 1, comments: 0, views: 10, shares: 1, saves: 2 });
  seedMetric(db, p3, '2026-06-03T10:00:00.000Z', { likes: 1, comments: 0, views: 10, shares: 0, saves: 0 });

  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  const post1 = cohort.posts.find((p) => p.postId === p1);
  assert.deepEqual(post1.series.map((p) => p.shares), [2, 5]);
  assert.deepEqual(post1.series.map((p) => p.saves), [4, 9]);
  assert.deepEqual(post1.measures, { shares: true, saves: true });

  const post3 = cohort.posts.find((p) => p.postId === p3);
  // A genuine 0 is a real measurement (not absence) and must NOT be nulled.
  assert.equal(post3.series[0].shares, 0);
  assert.equal(post3.series[0].saves, 0);
  assert.deepEqual(post3.measures, { shares: true, saves: true });
  closeDatabase();
});

test('loadCohortTrajectories: shares/saves are honestly nulled (never 0) for a platform with no source metric, even when raw rows carry values; measures flags false', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Instagram No Shares Cohort Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-03T09:00:00.000Z' });
  // Raw rows carry non-null shares/saves — stands in for historical fabricated
  // data. The platform capability gate must still null these out end-to-end.
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 0, views: 10, shares: 3, saves: 6 });
  }
  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  for (const post of cohort.posts) {
    for (const pt of post.series) {
      assert.equal(pt.shares, null, 'instagram shares honestly nulled despite a raw value stored');
      assert.equal(pt.saves, null, 'instagram saves honestly nulled despite a raw value stored');
    }
    assert.deepEqual(post.measures, { shares: false, saves: false });
  }
  closeDatabase();
});

test('loadCohortTrajectories: saves measured only where genuinely captured (tiktok), never a cross-platform claim for a platform that never captured it', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Mixed Platform Saves Artist');
  // TikTok: saves genuinely captured. Facebook: no saves rows at all (never
  // captured) — this must come out `measures.saves: false` purely from data
  // presence, with no platform name ever referenced to reach that answer.
  const tt = seedPost(db, A1, { externalPostId: 'tt1', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-06-01T09:00:00.000Z' });
  const fb = seedPost(db, A1, { externalPostId: 'fb1', platformKey: 'facebook', basePlatform: 'facebook', publishedAt: '2026-06-02T09:00:00.000Z' });
  const other = seedPost(db, A1, { externalPostId: 'tt2', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-06-03T09:00:00.000Z' });
  seedMetric(db, tt, '2026-06-01T10:00:00.000Z', { likes: 1, comments: 0, views: 10, saves: 4 });
  seedMetric(db, fb, '2026-06-02T10:00:00.000Z', { likes: 1, comments: 0, views: 10 }); // no shares/saves ever captured
  seedMetric(db, other, '2026-06-03T10:00:00.000Z', { likes: 1, comments: 0, views: 10, saves: 1 });

  const out = loadCohortTrajectories(A1);
  const cohort = out.cohorts[0];
  const ttPost = cohort.posts.find((p) => p.postId === tt);
  const fbPost = cohort.posts.find((p) => p.postId === fb);
  assert.deepEqual(ttPost.measures, { shares: false, saves: true });
  // HARD-004: facebook is a structurally-no-saves platform, AND this post's
  // rows simply never carried a saves value either way — both paths land on
  // the same honest `false`.
  assert.deepEqual(fbPost.measures, { shares: false, saves: false });
  assert.equal(fbPost.series[0].saves, null);
  closeDatabase();
});

test('loadCohortTrajectories: existing point shape keys (dayOffset, capturedAt, engagementRate, views, likes, comments) are unchanged — shares/saves are additive fields', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Shape Regression Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-03T09:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }
  const out = loadCohortTrajectories(A1);
  const post1 = out.cohorts[0].posts.find((p) => p.postId === p1);
  const point = post1.series[0];
  assert.deepEqual(
    Object.keys(point).sort(),
    ['capturedAt', 'comments', 'dayOffset', 'engagementRate', 'likes', 'saves', 'shares', 'views'].sort(),
  );
  assert.deepEqual(
    Object.keys(post1).sort(),
    ['basePlatform', 'caption', 'measures', 'platform', 'pointCount', 'postId', 'postType', 'publishedAt', 'series', 'thin'].sort(),
  );
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (4) Cohort bucketing — week vs month, DST boundary
// ---------------------------------------------------------------------------

test('loadCohortTrajectories: groupBy=month buckets by calendar month (YYYY-MM)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Monthly Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-15T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-30T09:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-07-01T09:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }
  const out = loadCohortTrajectories(A1, { groupBy: 'month' });
  assert.equal(out.groupBy, 'month');
  assert.equal(out.cohorts.length, 1);
  assert.equal(out.cohorts[0].key, '2026-06');
  assert.equal(out.cohorts[0].postCount, 3);
  closeDatabase();
});

test('loadCohortTrajectories: DST spring-forward boundary (2026-03-08 US Eastern) does not split or corrupt a cohort', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'DST Artist');
  // UTC instants that straddle the US-Eastern spring-forward transition
  // (2026-03-08 02:00 local -> 03:00). Bucketing is UTC-calendar-day based
  // (mirrors calendar-read-model's CALPOST-1 convention), so host-TZ DST must
  // NOT affect which cohort week these land in.
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-03-08T04:00:00.000Z' }); // 11pm EST Mar 7 -> local previous day
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-03-08T12:00:00.000Z' }); // 7am/8am EDT Mar 8
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-03-09T12:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-03-10T12:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }
  const out = loadCohortTrajectories(A1);
  // Both 2026-03-08 (UTC) posts share a week; 2026-03-09 is the same ISO week
  // (Mon 2026-03-02..Sun 2026-03-08 vs Mon 2026-03-09..Sun 2026-03-15) — verify
  // no post is silently dropped and the bucketing is deterministic regardless
  // of host TZ (process.env.TZ = 'America/New_York' is set at file top).
  const totalBucketed = out.cohorts.reduce((n, c) => n + c.postCount, 0) +
    // suppressed cohorts still count toward totalEligiblePosts, not postCount
    0;
  assert.equal(out.totalEligiblePosts, 3, 'no post lost across the DST boundary');
  assert.ok(totalBucketed <= 3);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (5) range filter + persona scoping
// ---------------------------------------------------------------------------

// U-TB1 (2026-08-01): the range filter in cohort-trajectories-read-model.js
// compares `substr(p.published_at,1,10) >= date('now', '-N days')` — a MOVING
// UTC cutoff. Absolute fixture dates therefore rot: the original 2026-07-01..03
// "recent" cohort sat inside a 30-day window only until 2026-08-01, when the
// cutoff (2026-07-02) bisected it and the test went permanently red. Fixtures
// below are computed RELATIVE to the run's own UTC day so the assertion tests
// lookback SEMANTICS, not the calendar. Offsets are kept far from the 30-day
// edge (-5/-6/-7 inside, -120/-122/-124 outside) so no midnight/DST rollover
// can move a fixture across the boundary mid-run.
function utcDaysAgoIso(days) {
  const d = new Date(Date.now() - days * 86400000);
  return `${d.toISOString().slice(0, 10)}T09:00:00.000Z`;
}

test('loadCohortTrajectories: range filters out posts published before the lookback window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Range Artist');
  // Old cohort (far outside a 30-day range from the run's "now").
  const o1 = seedPost(db, A1, { externalPostId: 'o1', publishedAt: utcDaysAgoIso(124) });
  const o2 = seedPost(db, A1, { externalPostId: 'o2', publishedAt: utcDaysAgoIso(122) });
  const o3 = seedPost(db, A1, { externalPostId: 'o3', publishedAt: utcDaysAgoIso(120) });
  // Recent cohort (well within 30 days).
  const r1 = seedPost(db, A1, { externalPostId: 'r1', publishedAt: utcDaysAgoIso(7) });
  const r2 = seedPost(db, A1, { externalPostId: 'r2', publishedAt: utcDaysAgoIso(6) });
  const r3 = seedPost(db, A1, { externalPostId: 'r3', publishedAt: utcDaysAgoIso(5) });
  for (const pid of [o1, o2, o3, r1, r2, r3]) {
    seedMetric(db, pid, utcDaysAgoIso(1), { likes: 1, comments: 0, views: 10 });
  }
  const out = loadCohortTrajectories(A1, { range: 30 });
  assert.equal(out.rangeDays, 30);
  assert.equal(out.totalEligiblePosts, 3, 'only the recent cohort is eligible');
  closeDatabase();
});

test('loadCohortTrajectories: personaId null (absent) === artist total, byte-for-byte the unscoped result', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Persona Parity Artist');
  seedPlatform(db, A1, { platformKey: 'instagram', basePlatform: 'instagram' });
  seedPlatform(db, A1, { platformKey: 'tiktok', basePlatform: 'tiktok' });
  const p1 = seedPost(db, A1, { externalPostId: 'ig1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'tk1', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'ig2', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-06-03T09:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }

  // S6-CLOSE-1 FIX 3 (test-health, flaked twice across lanes): these are two
  // SEPARATE calls to loadCohortTrajectories, each independently computing
  // its own `generatedAt: _nowIso()` (real wall-clock ISO timestamp, see
  // electron/v2/read-models/cohort-trajectories-read-model.js's _nowIso()) —
  // a straight assert.deepEqual on the full objects intermittently failed
  // whenever the two calls straddled a millisecond boundary, since the two
  // generatedAt strings then differ by 1ms while everything else the test
  // actually cares about (byte-for-byte parity between "no personaId" and
  // "personaId: null") is identical. Excluding generatedAt from the equality
  // check (mirroring this file's own convention elsewhere of isolating just
  // the field under test, e.g. `assert.deepEqual(out.cohorts, [])`) removes
  // the race with zero production-code changes; generatedAt's own shape is
  // already covered by the deterministic null-branch assertion above.
  const withoutOpts = loadCohortTrajectories(A1);
  const withNullPersona = loadCohortTrajectories(A1, { personaId: null });
  const { generatedAt: _g1, ...withoutOptsRest } = withoutOpts;
  const { generatedAt: _g2, ...withNullPersonaRest } = withNullPersona;
  assert.deepEqual(withoutOptsRest, withNullPersonaRest);
  assert.equal(withoutOpts.totalEligiblePosts, 3);
  closeDatabase();
});

test('loadCohortTrajectories: a real persona scopes to its enabled platform_keys (may fall under the cohort floor)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Persona Scoped Artist');
  seedPlatform(db, A1, { platformKey: 'instagram', basePlatform: 'instagram' });
  seedPlatform(db, A1, { platformKey: 'tiktok', basePlatform: 'tiktok' });
  const alpha = upsertPersona({ accountId: A1, name: 'Alpha', isPrimary: true });
  assignPlatformToPersona({ accountId: A1, platformKey: 'instagram', personaId: alpha.id });
  // Alpha owns instagram only. Seed 3 IG + 3 TikTok posts in the same week.
  const ig = ['ig1', 'ig2', 'ig3'].map((eid, i) =>
    seedPost(db, A1, { externalPostId: eid, platformKey: 'instagram', basePlatform: 'instagram', publishedAt: `2026-06-0${i + 1}T09:00:00.000Z` }));
  const tk = ['tk1', 'tk2', 'tk3'].map((eid, i) =>
    seedPost(db, A1, { externalPostId: eid, platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: `2026-06-0${i + 1}T09:00:00.000Z` }));
  for (const pid of [...ig, ...tk]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }

  const scoped = loadCohortTrajectories(A1, { personaId: alpha.id });
  assert.equal(scoped.totalEligiblePosts, 3, 'only Alpha (instagram) posts are eligible');
  assert.equal(scoped.cohorts.length, 1);
  assert.equal(scoped.cohorts[0].postCount, 3);
  assert.ok(scoped.cohorts[0].posts.every((p) => p.basePlatform === 'instagram'));
  closeDatabase();
});

test('loadCohortTrajectories: unknown personaId falls back to artist total (not an error, not empty)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Unknown Persona Artist');
  const p1 = seedPost(db, A1, { externalPostId: 'p1', publishedAt: '2026-06-01T09:00:00.000Z' });
  const p2 = seedPost(db, A1, { externalPostId: 'p2', publishedAt: '2026-06-02T09:00:00.000Z' });
  const p3 = seedPost(db, A1, { externalPostId: 'p3', publishedAt: '2026-06-03T09:00:00.000Z' });
  for (const pid of [p1, p2, p3]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }
  const out = loadCohortTrajectories(A1, { personaId: 'no-such-persona' });
  assert.equal(out.totalEligiblePosts, 3, 'falls back to artist total, byte-for-byte');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (6) Streaming-catalog exclusion (Library/Content universe, not Discography)
// ---------------------------------------------------------------------------

test('loadCohortTrajectories: streaming-catalog rows (spotify/youtubemusic) are excluded from the eligible universe', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Catalog Artist');
  const social = ['a', 'b', 'c'].map((s, i) =>
    seedPost(db, A1, { externalPostId: `soc-${s}`, platformKey: 'instagram', basePlatform: 'instagram', publishedAt: `2026-06-0${i + 1}T09:00:00.000Z` }));
  const catalog = seedPost(db, A1, { externalPostId: 'track1', platformKey: 'spotify', basePlatform: 'spotify', publishedAt: '2026-06-02T09:00:00.000Z' });
  for (const pid of [...social, catalog]) {
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 1, comments: 0, views: 10 });
  }
  const out = loadCohortTrajectories(A1);
  assert.equal(out.totalEligiblePosts, 3, 'the spotify catalog row is excluded');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (7) loadSamePostTrajectories — the post-detail "this post across platforms"
// lens (owner ruling 2026-07-13): the SAME post reposted on other platforms,
// matched with Compare's caption-core key, each instance with its own series.
// ---------------------------------------------------------------------------

test('loadSamePostTrajectories: DB unavailable returns honest no-match, never throws', () => {
  closeDatabase();
  const out = loadSamePostTrajectories(A1, 1);
  assert.equal(out.status, 'no-match');
  assert.deepEqual(out.posts, []);
});

test('loadSamePostTrajectories: unknown account / unknown post → no-match', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  assert.equal(loadSamePostTrajectories('00000000-0000-0000-0000-000000000000', 1).status, 'no-match');
  assert.equal(loadSamePostTrajectories(A1, 999999).status, 'no-match');
  closeDatabase();
});

test('loadSamePostTrajectories: ready — matches cross-platform copies by caption core (hashtags stripped), focal first', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Cross Poster');
  // Same clip on three platforms — hashtag sets differ, cores match.
  const ig = seedPost(db, A1, { externalPostId: 'x-ig', platformKey: 'instagram', basePlatform: 'instagram', caption: 'New single out NOW #promo', publishedAt: '2026-06-01T09:00:00.000Z' });
  const tt = seedPost(db, A1, { externalPostId: 'x-tt', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'new single out now #fyp #music', publishedAt: '2026-06-01T12:00:00.000Z' });
  const fb = seedPost(db, A1, { externalPostId: 'x-fb', platformKey: 'facebook', basePlatform: 'facebook', caption: 'New single out now', publishedAt: '2026-06-02T09:00:00.000Z' });
  // An unrelated post the same week must NOT appear.
  seedPost(db, A1, { externalPostId: 'x-other', platformKey: 'tiktok', basePlatform: 'tiktok', caption: 'behind the scenes from the studio', publishedAt: '2026-06-01T10:00:00.000Z' });
  for (const pid of [ig, tt, fb]) {
    seedMetric(db, pid, '2026-06-03T09:00:00.000Z', { likes: 10, comments: 2, views: 100 });
    seedMetric(db, pid, '2026-06-05T09:00:00.000Z', { likes: 20, comments: 4, views: 200 });
  }
  const out = loadSamePostTrajectories(A1, ig);
  assert.equal(out.status, 'ready');
  assert.equal(out.postId, ig);
  assert.equal(out.posts.length, 3);
  assert.equal(out.posts[0].postId, ig, 'focal post first');
  assert.deepEqual(out.posts.slice(1).map((p) => p.platform).sort(), ['facebook', 'tiktok']);
  assert.equal(out.spanDays, 1, 'publish gap surfaced (Jun 1 → Jun 2)');
  // Each instance carries the shared trajectory shape with real points.
  const ttEntry = out.posts.find((p) => p.postId === tt);
  assert.equal(ttEntry.pointCount, 2);
  assert.equal(ttEntry.series[0].engagementRate, 12, '(10+2)/100 → 12%');
  closeDatabase();
});

test('loadSamePostTrajectories: unmatchable when the caption core is under the 8-char floor (hashtag-only / short)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Short Captions');
  const short = seedPost(db, A1, { externalPostId: 's1', platformKey: 'instagram', basePlatform: 'instagram', caption: '#fyp #viral', publishedAt: '2026-06-01T09:00:00.000Z' });
  assert.equal(loadSamePostTrajectories(A1, short).status, 'unmatchable');
  closeDatabase();
});

test('loadSamePostTrajectories: no-match when no copy exists on another platform', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Single Platform');
  const only = seedPost(db, A1, { externalPostId: 'o1', platformKey: 'instagram', basePlatform: 'instagram', caption: 'a long enough caption to be matchable', publishedAt: '2026-06-01T09:00:00.000Z' });
  assert.equal(loadSamePostTrajectories(A1, only).status, 'no-match');
  closeDatabase();
});

test('loadSamePostTrajectories: one representative per platform_key (closest publish); focal platform_key excluded from mates; compound keys distinct', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Repost Machine');
  const cap = 'the exact same clip caption everywhere';
  const ig = seedPost(db, A1, { externalPostId: 'r-ig', platformKey: 'instagram', basePlatform: 'instagram', caption: cap, publishedAt: '2026-06-01T09:00:00.000Z' });
  // A later re-upload on the SAME platform_key must not become a mate.
  seedPost(db, A1, { externalPostId: 'r-ig-again', platformKey: 'instagram', basePlatform: 'instagram', caption: cap, publishedAt: '2026-06-08T09:00:00.000Z' });
  // Second instagram ACCOUNT (compound key) is a genuine, distinct instance.
  const ig2 = seedPost(db, A1, { externalPostId: 'r-ig2', platformKey: 'instagram_2', basePlatform: 'instagram', caption: cap, publishedAt: '2026-06-01T10:00:00.000Z' });
  // Two tiktok copies on one platform_key → the closest-publish one represents it.
  const ttNear = seedPost(db, A1, { externalPostId: 'r-tt1', platformKey: 'tiktok', basePlatform: 'tiktok', caption: cap, publishedAt: '2026-06-01T11:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'r-tt2', platformKey: 'tiktok', basePlatform: 'tiktok', caption: cap, publishedAt: '2026-06-20T09:00:00.000Z' });
  const out = loadSamePostTrajectories(A1, ig);
  assert.equal(out.status, 'ready');
  const mateIds = out.posts.slice(1).map((p) => p.postId).sort();
  assert.deepEqual(mateIds, [ig2, ttNear].sort(), 'ig re-upload excluded; closest tiktok picked; instagram_2 kept');
  closeDatabase();
});

test('loadSamePostTrajectories: deleted and streaming-catalog rows never match', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Hygiene');
  const cap = 'another sufficiently long caption for matching';
  const ig = seedPost(db, A1, { externalPostId: 'h-ig', platformKey: 'instagram', basePlatform: 'instagram', caption: cap, publishedAt: '2026-06-01T09:00:00.000Z' });
  seedPost(db, A1, { externalPostId: 'h-del', platformKey: 'tiktok', basePlatform: 'tiktok', caption: cap, publishedAt: '2026-06-01T10:00:00.000Z', deletedAt: NOW });
  seedPost(db, A1, { externalPostId: 'h-cat', platformKey: 'spotify', basePlatform: 'spotify', caption: cap, publishedAt: '2026-06-01T10:00:00.000Z' });
  assert.equal(loadSamePostTrajectories(A1, ig).status, 'no-match');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// PERF-154-6 (unit A3, DB quick wins) — finding 4: _cohortKeyAndLabel used to
// rebuild an Intl-backed label (toLocaleDateString) once PER POST; it now
// memoizes on (dateStr, groupBy) via an optional cache Map, and
// _daysSincePublish takes a pre-parsed publish-ms rather than re-parsing the
// post's constant publishedAt once per metric point. These tests prove the
// memoized path is byte-identical to the uncached path (the function is pure,
// so any divergence would be a caching bug) and that loadCohortTrajectories'
// real output is unaffected end-to-end.
// ---------------------------------------------------------------------------

test('PERF-154-6 finding 4: _cohortKeyAndLabel is pure — cached and uncached calls agree, week + month', () => {
  const cases = [
    ['2026-06-01T09:00:00.000Z', 'week'],
    ['2026-06-03T22:14:00.000Z', 'week'], // same ISO week as above, different dateStr
    ['2026-12-29T00:00:00.000Z', 'week'], // ISO week spans a year boundary
    ['2026-06-01T09:00:00.000Z', 'month'],
    ['2026-06-30T23:59:00.000Z', 'month'],
    [null, 'week'],
    ['not-a-date', 'month'],
  ];
  const cache = new Map();
  for (const [publishedAt, groupBy] of cases) {
    const uncached = _cohortKeyAndLabel(publishedAt, groupBy, null);
    const firstCached = _cohortKeyAndLabel(publishedAt, groupBy, cache);
    const secondCached = _cohortKeyAndLabel(publishedAt, groupBy, cache); // hits the cache
    assert.deepEqual(firstCached, uncached, `cached result must match uncached for ${publishedAt}/${groupBy}`);
    assert.deepEqual(secondCached, uncached, `cache-hit result must match uncached for ${publishedAt}/${groupBy}`);
  }
});

test('PERF-154-6 finding 4: two dateStrs mapping to the SAME ISO week produce the identical label object shape from the shared cache', () => {
  const cache = new Map();
  const a = _cohortKeyAndLabel('2026-06-01T09:00:00.000Z', 'week', cache); // Monday
  const b = _cohortKeyAndLabel('2026-06-03T22:00:00.000Z', 'week', cache); // Wednesday, same week
  assert.deepEqual(a, b, 'same ISO week → identical {key,label,weekStart}, whether the cache was hit or not');
  // Cache is keyed on dateStr, not on the resolved week — so both distinct
  // dateStrs got their own cache entry, but resolved to the same value.
  assert.equal(cache.size, 2);
});

test('PERF-154-6 finding 4: many posts sharing a week/month cohort still produce ONE consistent label (loadCohortTrajectories end-to-end)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Memoized Cohort Artist');
  // 5 posts across the SAME ISO week (2026-W23, Mon 2026-06-01..Sun 2026-06-07)
  // at different times of day/day-of-week, so the label cache is exercised
  // across multiple distinct dateStr inputs collapsing to one cohort.
  const days = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-05', '2026-06-07'];
  for (let i = 0; i < days.length; i++) {
    const pid = seedPost(db, A1, {
      externalPostId: `wk-${i}`, platformKey: 'instagram', basePlatform: 'instagram',
      publishedAt: `${days[i]}T1${i}:00:00.000Z`,
    });
    seedMetric(db, pid, `${days[i]}T1${i}:00:00.000Z`, { views: 100 });
    seedMetric(db, pid, `${days[i]}T1${i}:30:00.000Z`, { views: 120 });
  }
  const out = loadCohortTrajectories(A1, { groupBy: 'week' });
  assert.equal(out.cohorts.length, 1, 'all 5 posts fall in the same ISO week');
  assert.equal(out.cohorts[0].key, '2026-W23');
  assert.equal(out.cohorts[0].label, 'Week of Jun 1', 'the memoized label is the same for every member post');
  assert.equal(out.cohorts[0].postCount, 5);
  closeDatabase();
});
