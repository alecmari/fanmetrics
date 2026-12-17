/**
 * data-quality-scorecard.mjs
 *
 * Track A3 — READ-ONLY data-quality report against the live fanmetrics DB.
 * Opens the DB in read-only mode and prints a 6-dimension scorecard per platform.
 *
 * Dimensions:
 *   ACCURACY     — placeholder / fixture-based (flagged where data looks synthetic)
 *   COMPLETENESS — % non-null per key metric column per platform
 *   TIMELINESS   — days since last captured_at / snapshot_date per platform
 *   UNIQUENESS   — duplicate rate (metric_points per post per day; comment external id collisions)
 *   VALIDITY     — negative / zero-where-impossible values (monthly_listeners<=0, etc.)
 *   CONSISTENCY  — posts with no metric_points; posts with all-zero latest metrics (fabricated-0 candidates)
 *
 * Usage:
 *   node scripts/data-quality-scorecard.mjs
 *   node scripts/data-quality-scorecard.mjs --db=<path>
 *
 * DB path resolution: --db=<path> flag (if present) overrides the default
 * live app path. Added so this script can be pointed at a clone/fixture DB
 * (e.g. the FBJ investigation had to skip this script because it always
 * targeted the live path — this flag closes that gap without changing the
 * default for existing callers/cron jobs that invoke it with no args).
 *
 * Never writes to the DB.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openSafeDatabase } from './lib/safe-db-open.mjs';

// ── DB path ──────────────────────────────────────────────────────────────────
const _dbFlag = process.argv.slice(2).find((a) => a.startsWith('--db='));
const DB_PATH = _dbFlag
  ? _dbFlag.slice('--db='.length)
  : join(
      homedir(),
      'Library/Application Support/fanmetrics/fanmetrics.sqlite'
    );

if (!existsSync(DB_PATH)) {
  console.error(`[scorecard] DB not found at: ${DB_PATH}`);
  process.exit(1);
}

const db = openSafeDatabase(DB_PATH);

// ── helpers ──────────────────────────────────────────────────────────────────
function q(sql, params = []) {
  return db.prepare(sql).all(...params);
}

function scalar(sql, params = []) {
  const row = db.prepare(sql).get(...params);
  if (!row) return null;
  return Object.values(row)[0];
}

function pct(num, denom) {
  if (!denom) return 'N/A';
  return ((num / denom) * 100).toFixed(1) + '%';
}

function daysAgo(isoStr) {
  if (!isoStr) return 'N/A';
  const ms = Date.now() - new Date(isoStr).getTime();
  const days = ms / (1000 * 60 * 60 * 24);
  return days < 0 ? '0d' : days.toFixed(1) + 'd';
}

function bar(ratio, width = 20) {
  // ratio 0..1; returns a mini bar
  const filled = Math.round(Math.min(1, Math.max(0, ratio)) * width);
  return '[' + '█'.repeat(filled) + '░'.repeat(width - filled) + ']';
}

function pad(str, len, right = false) {
  const s = String(str ?? '');
  if (right) return s.padStart(len);
  return s.padEnd(len);
}

// ── today ──
const TODAY = new Date().toISOString().slice(0, 10);

// ── 1. Platform inventory ──────────────────────────────────────────────────
const platforms = q(`
  SELECT
    ap.platform_key,
    ap.base_platform,
    a.id   AS account_id,
    a.name AS account_name
  FROM account_platforms ap
  JOIN accounts a ON a.id = ap.account_id
  WHERE ap.enabled = 1
  ORDER BY ap.platform_key
`);

// ── 2. Collect per-platform scorecard data ─────────────────────────────────

const rows = [];

for (const { platform_key, base_platform, account_id, account_name } of platforms) {

  // ── COMPLETENESS: daily_snapshots key columns ──
  const snapTotal = scalar(
    `SELECT COUNT(*) FROM daily_snapshots WHERE account_id=? AND platform_key=?`,
    [account_id, platform_key]
  ) ?? 0;

  const snapFollowers = scalar(
    `SELECT COUNT(*) FROM daily_snapshots WHERE account_id=? AND platform_key=? AND followers IS NOT NULL`,
    [account_id, platform_key]
  ) ?? 0;

  const snapMonthly = scalar(
    `SELECT COUNT(*) FROM daily_snapshots WHERE account_id=? AND platform_key=? AND monthly_listeners IS NOT NULL`,
    [account_id, platform_key]
  ) ?? 0;

  // completeness for post_metric_points (likes, views)
  const metricTotal = scalar(
    `SELECT COUNT(*) FROM post_metric_points pmp JOIN posts p ON p.id=pmp.post_id WHERE p.account_id=? AND p.platform_key=?`,
    [account_id, platform_key]
  ) ?? 0;

  const metricLikes = scalar(
    `SELECT COUNT(*) FROM post_metric_points pmp JOIN posts p ON p.id=pmp.post_id WHERE p.account_id=? AND p.platform_key=? AND pmp.likes IS NOT NULL`,
    [account_id, platform_key]
  ) ?? 0;

  const metricViews = scalar(
    `SELECT COUNT(*) FROM post_metric_points pmp JOIN posts p ON p.id=pmp.post_id WHERE p.account_id=? AND p.platform_key=? AND pmp.views IS NOT NULL`,
    [account_id, platform_key]
  ) ?? 0;

  // ── TIMELINESS ──
  const lastSnap = scalar(
    `SELECT MAX(snapshot_date) FROM daily_snapshots WHERE account_id=? AND platform_key=?`,
    [account_id, platform_key]
  );
  const lastMetric = scalar(
    `SELECT MAX(pmp.captured_at) FROM post_metric_points pmp JOIN posts p ON p.id=pmp.post_id WHERE p.account_id=? AND p.platform_key=?`,
    [account_id, platform_key]
  );
  const lastComment = scalar(
    `SELECT MAX(captured_at) FROM comments WHERE account_id=? AND platform_key=?`,
    [account_id, platform_key]
  );

  // ── UNIQUENESS: metric_points rows per post per day (>1 = duplicate within same day) ──
  const dupMetricDays = scalar(
    `SELECT COUNT(*) FROM (
       SELECT post_id, DATE(captured_at) AS day, COUNT(*) AS c
       FROM post_metric_points pmp
       JOIN posts p ON p.id=pmp.post_id
       WHERE p.account_id=? AND p.platform_key=?
       GROUP BY post_id, day
       HAVING c > 1
     )`,
    [account_id, platform_key]
  ) ?? 0;

  // comments: distinct external_comment_id captured multiple times (>1 captured_at for same id)
  const dupCommentIds = scalar(
    `SELECT COUNT(DISTINCT external_comment_id) FROM comments
     WHERE account_id=? AND platform_key=?
     AND external_comment_id IN (
       SELECT external_comment_id FROM comments
       WHERE account_id=? AND platform_key=?
       GROUP BY external_comment_id HAVING COUNT(DISTINCT captured_at) > 1
     )`,
    [account_id, platform_key, account_id, platform_key]
  ) ?? 0;

  // ── VALIDITY: negative / impossible metric values ──
  const invalidLikes = scalar(
    `SELECT COUNT(*) FROM post_metric_points pmp JOIN posts p ON p.id=pmp.post_id
     WHERE p.account_id=? AND p.platform_key=? AND pmp.likes < 0`,
    [account_id, platform_key]
  ) ?? 0;

  const invalidViews = scalar(
    `SELECT COUNT(*) FROM post_metric_points pmp JOIN posts p ON p.id=pmp.post_id
     WHERE p.account_id=? AND p.platform_key=? AND pmp.views < 0`,
    [account_id, platform_key]
  ) ?? 0;

  // Snapshots: monthly_listeners <= 0 where it is expected (spotify, soundcloud, etc.)
  const streamingPlatforms = new Set(['spotify', 'soundcloud', 'pandora', 'applemusic', 'amazon', 'youtubemusic']);
  const invalidListeners = streamingPlatforms.has(base_platform)
    ? scalar(
        `SELECT COUNT(*) FROM daily_snapshots WHERE account_id=? AND platform_key=? AND monthly_listeners IS NOT NULL AND monthly_listeners <= 0`,
        [account_id, platform_key]
      ) ?? 0
    : 'N/A (social)';

  const negFollowers = scalar(
    `SELECT COUNT(*) FROM daily_snapshots WHERE account_id=? AND platform_key=? AND followers IS NOT NULL AND followers < 0`,
    [account_id, platform_key]
  ) ?? 0;

  // ── CONSISTENCY: posts with no metric_point rows ──
  const postCount = scalar(
    `SELECT COUNT(*) FROM posts WHERE account_id=? AND platform_key=?`,
    [account_id, platform_key]
  ) ?? 0;

  const postsWithMetrics = scalar(
    `SELECT COUNT(DISTINCT p.id) FROM posts p
     JOIN post_metric_points pmp ON pmp.post_id=p.id
     WHERE p.account_id=? AND p.platform_key=?`,
    [account_id, platform_key]
  ) ?? 0;

  const postsNoMetrics = postCount - postsWithMetrics;

  // fabricated-0 candidates: latest metric_point for a post has ALL key columns = 0
  const fabricatedZero = scalar(
    `SELECT COUNT(*) FROM (
       SELECT p.id,
         MAX(pmp.captured_at) AS last_cap
       FROM posts p
       JOIN post_metric_points pmp ON pmp.post_id=p.id
       WHERE p.account_id=? AND p.platform_key=?
       GROUP BY p.id
     ) latest
     JOIN post_metric_points pmp ON pmp.post_id=latest.id AND pmp.captured_at=latest.last_cap
     WHERE COALESCE(pmp.likes,0)=0 AND COALESCE(pmp.views,0)=0 AND COALESCE(pmp.comments,0)=0`,
    [account_id, platform_key]
  ) ?? 0;

  // ── ACCURACY: placeholder / fixture detection ──
  // If all posts share the exact same published_at date, likely fixture data
  const distinctPostDates = scalar(
    `SELECT COUNT(DISTINCT DATE(published_at)) FROM posts WHERE account_id=? AND platform_key=? AND published_at IS NOT NULL`,
    [account_id, platform_key]
  ) ?? 0;

  const accuracyFlag = (postCount > 0 && distinctPostDates <= 1 && postCount > 5)
    ? 'SUSPECT (all same date)'
    : (postCount === 0 ? 'NO POSTS' : 'OK');

  rows.push({
    platform_key,
    base_platform,
    account_name,
    // COMPLETENESS
    snapTotal, snapFollowers, snapMonthly,
    metricTotal, metricLikes, metricViews,
    // TIMELINESS
    lastSnap, lastMetric, lastComment,
    // UNIQUENESS
    dupMetricDays, dupCommentIds,
    // VALIDITY
    invalidLikes, invalidViews, invalidListeners, negFollowers,
    // CONSISTENCY
    postCount, postsNoMetrics, fabricatedZero,
    // ACCURACY
    accuracyFlag,
  });
}

// ── 3. Render ──────────────────────────────────────────────────────────────

const HR = '─'.repeat(120);
const HR2 = '═'.repeat(120);

function header(title) {
  console.log('\n' + HR);
  console.log(`  ${title}`);
  console.log(HR);
}

// ── BANNER ──
console.log('\n' + HR2);
console.log('  FANMETRICS — DATA QUALITY SCORECARD');
console.log(`  Generated: ${new Date().toISOString()}   DB: ${DB_PATH}`);
console.log(HR2);

// ── DIM 1: ACCURACY ──
header('DIMENSION 1: ACCURACY  (fixture / placeholder detection)');
console.log(pad('Platform', 22) + pad('Account', 26) + pad('Posts', 8) + 'Flag');
console.log(HR);
for (const r of rows) {
  const flag = r.accuracyFlag === 'OK' ? '✓ OK' : `⚠  ${r.accuracyFlag}`;
  console.log(
    pad(r.platform_key, 22) +
    pad(r.account_name.slice(0, 24), 26) +
    pad(r.postCount, 8, true) +
    '  ' + flag
  );
}

// ── DIM 2: COMPLETENESS ──
header('DIMENSION 2: COMPLETENESS  (non-null % per key column)');
console.log(
  pad('Platform', 22) +
  pad('Snap rows', 10, true) +
  pad('followers%', 12, true) +
  pad('listeners%', 12, true) +
  pad('Metric rows', 12, true) +
  pad('likes%', 10, true) +
  pad('views%', 10, true)
);
console.log(HR);
for (const r of rows) {
  console.log(
    pad(r.platform_key, 22) +
    pad(r.snapTotal, 10, true) +
    pad(pct(r.snapFollowers, r.snapTotal), 12, true) +
    pad(pct(r.snapMonthly, r.snapTotal), 12, true) +
    pad(r.metricTotal, 12, true) +
    pad(pct(r.metricLikes, r.metricTotal), 10, true) +
    pad(pct(r.metricViews, r.metricTotal), 10, true)
  );
}

// ── DIM 3: TIMELINESS ──
header('DIMENSION 3: TIMELINESS  (age of most-recent record; lower = fresher)');
console.log(
  pad('Platform', 22) +
  pad('Last snapshot', 22) +
  pad('Snap age', 12, true) +
  pad('Last metric', 26) +
  pad('Metric age', 12, true) +
  pad('Comment age', 12, true)
);
console.log(HR);
for (const r of rows) {
  const snapDate = r.lastSnap ?? 'none';
  const metricDate = r.lastMetric ? r.lastMetric.slice(0, 19) : 'none';
  const snapAge = r.lastSnap ? daysAgo(r.lastSnap + 'T00:00:00Z') : 'N/A';
  const metricAge = r.lastMetric ? daysAgo(r.lastMetric) : 'N/A';
  const commentAge = r.lastComment ? daysAgo(r.lastComment) : 'N/A';
  console.log(
    pad(r.platform_key, 22) +
    pad(snapDate, 22) +
    pad(snapAge, 12, true) +
    pad(metricDate, 26) +
    pad(metricAge, 12, true) +
    pad(commentAge, 12, true)
  );
}

// ── DIM 4: UNIQUENESS ──
header('DIMENSION 4: UNIQUENESS  (duplicate detection)');
console.log(
  pad('Platform', 22) +
  pad('Metric rows', 12, true) +
  pad('Dup post-days', 14, true) +
  pad('Dup rate', 12, true) +
  pad('Dup comment IDs', 16, true)
);
console.log(HR);
for (const r of rows) {
  const totalPostDays = r.metricTotal; // proxy denominator
  const dupRate = r.metricTotal > 0
    ? ((r.dupMetricDays / r.metricTotal) * 100).toFixed(2) + '%'
    : 'N/A';
  console.log(
    pad(r.platform_key, 22) +
    pad(r.metricTotal, 12, true) +
    pad(r.dupMetricDays, 14, true) +
    pad(dupRate, 12, true) +
    pad(r.dupCommentIds, 16, true)
  );
}

// ── DIM 5: VALIDITY ──
header('DIMENSION 5: VALIDITY  (negative / impossible values)');
console.log(
  pad('Platform', 22) +
  pad('neg likes', 12, true) +
  pad('neg views', 12, true) +
  pad('bad listeners', 14, true) +
  pad('neg followers', 14, true)
);
console.log(HR);
for (const r of rows) {
  const anyInvalid = r.invalidLikes > 0 || r.invalidViews > 0 ||
    (typeof r.invalidListeners === 'number' && r.invalidListeners > 0) ||
    r.negFollowers > 0;
  const marker = anyInvalid ? ' ⚠' : '';
  console.log(
    pad(r.platform_key, 22) +
    pad(r.invalidLikes, 12, true) +
    pad(r.invalidViews, 12, true) +
    pad(r.invalidListeners, 14, true) +
    pad(r.negFollowers, 14, true) +
    marker
  );
}

// ── DIM 6: CONSISTENCY ──
header('DIMENSION 6: CONSISTENCY  (structural gaps & fabricated-0 candidates)');
console.log(
  pad('Platform', 22) +
  pad('Posts', 8, true) +
  pad('No metrics', 12, true) +
  pad('Gap %', 10, true) +
  pad('All-zero (latest)', 20, true) +
  '  ' + pad('Bar (coverage)', 22)
);
console.log(HR);
for (const r of rows) {
  const coverageRatio = r.postCount > 0 ? (r.postCount - r.postsNoMetrics) / r.postCount : 0;
  const gapPct = r.postCount > 0 ? ((r.postsNoMetrics / r.postCount) * 100).toFixed(1) + '%' : 'N/A';
  console.log(
    pad(r.platform_key, 22) +
    pad(r.postCount, 8, true) +
    pad(r.postsNoMetrics, 12, true) +
    pad(gapPct, 10, true) +
    pad(r.fabricatedZero, 20, true) +
    '  ' + bar(coverageRatio)
  );
}

// ── SUMMARY ──
console.log('\n' + HR2);
console.log('  SUMMARY ROLL-UP');
console.log(HR2);

const totalPosts = rows.reduce((s, r) => s + r.postCount, 0);
const totalNoMetrics = rows.reduce((s, r) => s + r.postsNoMetrics, 0);
const totalDupDays = rows.reduce((s, r) => s + r.dupMetricDays, 0);
const totalInvalidLikes = rows.reduce((s, r) => s + r.invalidLikes, 0);
const totalInvalidViews = rows.reduce((s, r) => s + r.invalidViews, 0);
const totalFabZero = rows.reduce((s, r) => s + r.fabricatedZero, 0);
const totalDupComments = rows.reduce((s, r) => s + r.dupCommentIds, 0);

const staleSnap = rows.filter(r => {
  if (!r.lastSnap) return true;
  const ageDays = (Date.now() - new Date(r.lastSnap + 'T00:00:00Z').getTime()) / 86400000;
  return ageDays > 7;
});

console.log(`  Platforms tracked            : ${rows.length}`);
console.log(`  Total posts                  : ${totalPosts}`);
console.log(`  Posts with NO metric points  : ${totalNoMetrics}  (${pct(totalNoMetrics, totalPosts)} gap)`);
console.log(`  Posts w/ all-zero latest     : ${totalFabZero}  (fabricated-0 candidates)`);
console.log(`  Duplicate metric point-days  : ${totalDupDays}`);
console.log(`  Duplicate comment IDs        : ${totalDupComments}`);
console.log(`  Invalid (negative) likes     : ${totalInvalidLikes}`);
console.log(`  Invalid (negative) views     : ${totalInvalidViews}`);
console.log(`  Stale snapshot platforms (>7d): ${staleSnap.map(r => r.platform_key).join(', ') || 'none'}`);
console.log('\n' + HR2 + '\n');

db.close();
process.exit(0);
