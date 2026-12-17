'use strict';

// Tests for accounts.purgePlatformData — the destructive half of the Settings →
// Personas per-account "Remove account" (D11). The user chose a HARD delete
// (account + all its history), so the safety contract this pins is:
//   1. EVERY per-platform-account row for (accountId, platformKey) is deleted
//      (account_platforms + snapshots + posts + post_metric_points + comments).
//   2. The artist's OTHER platform accounts and their data are UNTOUCHED — the
//      purge must be scoped by platform_key, never nuke the whole artist.
//   3. The delete is atomic + cascade-independent (explicit child→parent order).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-purge-platform-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform, purgePlatformData } =
  require('../electron/v2/write-models/accounts');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// Seed one account with two platforms, each carrying a snapshot, a post (with a
// metric point), and a comment. Returns the two posts' ids.
function seedTwoPlatforms(accountId) {
  const db = getDb();
  upsertAccount({ id: accountId, name: 'Artist' });
  upsertPlatform({ accountId, platformKey: 'instagram', basePlatform: 'instagram', username: 'ig' });
  upsertPlatform({ accountId, platformKey: 'tiktok', basePlatform: 'tiktok', username: 'tt' });

  const insertSnap = db.prepare(`INSERT INTO daily_snapshots
    (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers)
    VALUES (?, ?, ?, ?, ?, ?)`);
  insertSnap.run(accountId, 'instagram', 'instagram', '2026-05-01', '2026-05-01T00:00:00.000Z', 100);
  insertSnap.run(accountId, 'instagram', 'instagram', '2026-05-08', '2026-05-08T00:00:00.000Z', 110);
  insertSnap.run(accountId, 'tiktok', 'tiktok', '2026-05-01', '2026-05-01T00:00:00.000Z', 200);

  const insertPost = db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const igPost = insertPost.run(accountId, 'instagram', 'instagram', 'ig-1', `${accountId}:instagram:ig-1`, '2026-05-02T00:00:00.000Z').lastInsertRowid;
  const ttPost = insertPost.run(accountId, 'tiktok', 'tiktok', 'tt-1', `${accountId}:tiktok:tt-1`, '2026-05-02T00:00:00.000Z').lastInsertRowid;

  const insertMp = db.prepare('INSERT INTO post_metric_points (post_id, captured_at, likes) VALUES (?, ?, ?)');
  insertMp.run(igPost, '2026-05-03T00:00:00.000Z', 5);
  insertMp.run(ttPost, '2026-05-03T00:00:00.000Z', 9);

  const insertComment = db.prepare(`INSERT INTO comments
    (account_id, platform_key, base_platform, post_id, external_comment_id, captured_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  insertComment.run(accountId, 'instagram', 'instagram', igPost, 'ig-c1', '2026-05-03T00:00:00.000Z');
  insertComment.run(accountId, 'tiktok', 'tiktok', ttPost, 'tt-c1', '2026-05-03T00:00:00.000Z');

  // Post-derived rows (purged via the post subquery): visual assets + creative analyses/jobs.
  const insertAsset = db.prepare(`INSERT INTO post_visual_assets
    (post_id, asset_type, mime_type, byte_size, bytes, source) VALUES (?, ?, ?, ?, ?, ?)`);
  insertAsset.run(igPost, 'thumb', 'image/jpeg', 3, Buffer.from('ig'), 'scrape');
  insertAsset.run(ttPost, 'thumb', 'image/jpeg', 3, Buffer.from('tt'), 'scrape');

  const insertAnalysis = db.prepare(`INSERT INTO creative_post_analyses
    (id, post_id, provider, mode, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  insertAnalysis.run('an-ig', igPost, 'mock', 'fast', 'done', '2026-05-03T00:00:00.000Z', '2026-05-03T00:00:00.000Z');
  insertAnalysis.run('an-tt', ttPost, 'mock', 'fast', 'done', '2026-05-03T00:00:00.000Z', '2026-05-03T00:00:00.000Z');

  const insertJob = db.prepare(`INSERT INTO creative_analysis_jobs
    (id, account_id, post_id, provider, mode, status, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  insertJob.run('job-ig', accountId, igPost, 'mock', 'fast', 'done', '2026-05-03T00:00:00.000Z');
  insertJob.run('job-tt', accountId, ttPost, 'mock', 'fast', 'done', '2026-05-03T00:00:00.000Z');

  // Scrape cache + run log (account_id + platform_key keyed; raw rows FK to a run).
  const insertRun = db.prepare(`INSERT INTO scrape_runs
    (id, account_id, platform_key, base_platform, run_type, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  insertRun.run('run-ig', accountId, 'instagram', 'instagram', 'profile', 'ok', '2026-05-03T00:00:00.000Z');
  insertRun.run('run-tt', accountId, 'tiktok', 'tiktok', 'profile', 'ok', '2026-05-03T00:00:00.000Z');

  const insertRaw = db.prepare(`INSERT INTO raw_scrape_results
    (run_id, account_id, platform_key, base_platform, raw_json, captured_at) VALUES (?, ?, ?, ?, ?, ?)`);
  insertRaw.run('run-ig', accountId, 'instagram', 'instagram', '{}', '2026-05-03T00:00:00.000Z');
  insertRaw.run('run-tt', accountId, 'tiktok', 'tiktok', '{}', '2026-05-03T00:00:00.000Z');

  return { igPost, ttPost };
}

// Count rows of a post-derived table whose post belongs to (accountId, platformKey).
function countByPost(table, accountId, platformKey) {
  return getDb().prepare(
    `SELECT COUNT(*) AS n FROM ${table} WHERE post_id IN
       (SELECT id FROM posts WHERE account_id = ? AND platform_key = ?)`
  ).get(accountId, platformKey).n;
}

function countWhere(table, accountId, platformKey) {
  return getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id = ? AND platform_key = ?`)
    .get(accountId, platformKey).n;
}

test('purgePlatformData: deletes ALL data for the target platform', () => {
  freshDb();
  seedTwoPlatforms('acc-1');
  const result = purgePlatformData({ accountId: 'acc-1', platformKey: 'instagram' });

  assert.equal(result.ok, true);
  assert.equal(result.platforms, 1, 'one account_platforms row removed');
  assert.equal(result.snapshots, 2, 'both instagram snapshots removed');
  assert.equal(result.posts, 1, 'the instagram post removed');
  assert.equal(result.metricPoints, 1, 'the instagram post metric point removed');
  assert.equal(result.comments, 1, 'the instagram comment removed');

  assert.equal(countWhere('account_platforms', 'acc-1', 'instagram'), 0);
  assert.equal(countWhere('daily_snapshots', 'acc-1', 'instagram'), 0);
  assert.equal(countWhere('posts', 'acc-1', 'instagram'), 0);
  assert.equal(countWhere('comments', 'acc-1', 'instagram'), 0);
  // The instagram post's metric points are gone (the post was deleted).
  const orphanMp = getDb().prepare(
    'SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id NOT IN (SELECT id FROM posts)'
  ).get().n;
  assert.equal(orphanMp, 0, 'no orphaned metric points remain');

  // Post-derived + scrape-cache tables for the target platform are fully purged...
  assert.equal(countWhere('raw_scrape_results', 'acc-1', 'instagram'), 0);
  assert.equal(countWhere('scrape_runs', 'acc-1', 'instagram'), 0);
  // ...and no orphaned post-derived rows remain anywhere (only tiktok's survive).
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 1, 'only tiktok visual asset remains');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM creative_post_analyses').get().n, 1, 'only tiktok analysis remains');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM creative_analysis_jobs').get().n, 1, 'only tiktok job remains');
});

test('purgePlatformData: leaves the artist\'s OTHER platform fully intact', () => {
  freshDb();
  seedTwoPlatforms('acc-2');
  purgePlatformData({ accountId: 'acc-2', platformKey: 'instagram' });

  assert.equal(countWhere('account_platforms', 'acc-2', 'tiktok'), 1, 'tiktok platform preserved');
  assert.equal(countWhere('daily_snapshots', 'acc-2', 'tiktok'), 1, 'tiktok snapshot preserved');
  assert.equal(countWhere('posts', 'acc-2', 'tiktok'), 1, 'tiktok post preserved');
  assert.equal(countWhere('comments', 'acc-2', 'tiktok'), 1, 'tiktok comment preserved');
  assert.equal(countByPost('post_metric_points', 'acc-2', 'tiktok'), 1, 'tiktok post metric point preserved');
  assert.equal(countByPost('post_visual_assets', 'acc-2', 'tiktok'), 1, 'tiktok visual asset preserved');
  assert.equal(countByPost('creative_post_analyses', 'acc-2', 'tiktok'), 1, 'tiktok analysis preserved');
  assert.equal(countByPost('creative_analysis_jobs', 'acc-2', 'tiktok'), 1, 'tiktok job preserved');
  assert.equal(countWhere('raw_scrape_results', 'acc-2', 'tiktok'), 1, 'tiktok raw scrape preserved');
  assert.equal(countWhere('scrape_runs', 'acc-2', 'tiktok'), 1, 'tiktok scrape run preserved');
  // The artist account row itself is never touched by a platform purge.
  assert.ok(getDb().prepare('SELECT id FROM accounts WHERE id = ?').get('acc-2'), 'artist row preserved');
});

test('purgePlatformData: missing args is a safe no-op', () => {
  freshDb();
  seedTwoPlatforms('acc-3');
  const r1 = purgePlatformData({ accountId: 'acc-3', platformKey: '' });
  assert.equal(r1.ok, false);
  // Nothing was deleted.
  assert.equal(countWhere('account_platforms', 'acc-3', 'instagram'), 1);
  assert.equal(countWhere('account_platforms', 'acc-3', 'tiktok'), 1);
});

test('purgePlatformData: unknown platform deletes nothing', () => {
  freshDb();
  seedTwoPlatforms('acc-4');
  const r = purgePlatformData({ accountId: 'acc-4', platformKey: 'youtube' });
  assert.equal(r.ok, true);
  assert.equal(r.platforms, 0);
  assert.equal(r.posts, 0);
  assert.equal(countWhere('account_platforms', 'acc-4', 'instagram'), 1);
  assert.equal(countWhere('account_platforms', 'acc-4', 'tiktok'), 1);
});

// 2026-09-25 optimize-16 (unit 1.5 audits: IPC L2 / store L1): migration 059's
// chart_hidden_spans row is keyed to the exact account (account_id,
// platform_key). nextCompoundKey reuses the lowest free `_N`, so a hide left
// behind by "Remove account" would silently apply to the next account added
// under that key. The purge removes it; the artist's other account keeps its own.
test('purgePlatformData: removes the platform\'s chart hidden spans (live and shown), not the sibling\'s', () => {
  freshDb();
  seedTwoPlatforms('acc-5');
  const db = getDb();
  const ins = db.prepare(`INSERT INTO chart_hidden_spans
    (id, account_id, platform_key, from_day, to_day, created_at, updated_at, shown_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run('hs-ig-live', 'acc-5', 'instagram', '2025-04-11', '2026-04-20', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', null);
  ins.run('hs-ig-shown', 'acc-5', 'instagram', '2025-01-01', '2025-02-01', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', '2026-05-02T00:00:00.000Z');
  ins.run('hs-tt-live', 'acc-5', 'tiktok', '2025-04-11', '2026-04-20', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', null);

  const r = purgePlatformData({ accountId: 'acc-5', platformKey: 'instagram' });
  assert.equal(r.hiddenSpans, 2, 'both instagram rows removed');
  assert.equal(countWhere('chart_hidden_spans', 'acc-5', 'instagram'), 0);
  assert.equal(countWhere('chart_hidden_spans', 'acc-5', 'tiktok'), 1, 'the tiktok hide is untouched');

  // A new account re-added under the same key starts with no hide.
  upsertPlatform({ accountId: 'acc-5', platformKey: 'instagram', basePlatform: 'instagram', username: 'ig-new' });
  assert.equal(countWhere('chart_hidden_spans', 'acc-5', 'instagram'), 0);
});
