#!/usr/bin/env node
/**
 * End-to-end live validation for TikTok comments:
 *   1. Load recent TikTok posts from the SQLite DB for a given account
 *   2. Invoke scrapeComments with cached posts (bypasses the blocked
 *      /api/post/item_list/ discovery step)
 *   3. Print per-post comment counts and a sample
 *
 * Usage: node scripts/tiktok-comments-live.js <platform_key> [accountId]
 *   platform_key: e.g. "tiktok" or "tiktok_2"
 */
const path = require('path');
const os = require('os');
const { openSafeDatabase } = require('./lib/safe-db-open.cjs');

const platformKey = process.argv[2] || 'tiktok_2';
const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const db = openSafeDatabase(path.join(userData, 'fanmetrics.sqlite'));

const accountRow = db.prepare(`
  SELECT DISTINCT a.id, a.name, ap.platform_key
  FROM accounts a
  JOIN account_platforms ap ON ap.account_id = a.id
  WHERE ap.platform_key = ? AND ap.enabled = 1
  LIMIT 1
`).get(platformKey);
if (!accountRow) { console.error('No account with platform_key=' + platformKey); process.exit(2); }

const accountsFile = require('fs').readFileSync(path.join(userData, 'accounts.json'), 'utf8');
const account = JSON.parse(accountsFile).accounts.find((a) => a.id === accountRow.id);
const platformCfg = account.platforms[platformKey];
const username = platformCfg.username;

const postRows = db.prepare(`
  SELECT external_post_id AS id, url, caption, published_at AS date,
         COALESCE((SELECT mp.comments FROM post_metric_points mp WHERE mp.post_id = p.id ORDER BY mp.captured_at DESC LIMIT 1), 0) AS comments,
         COALESCE((SELECT mp.likes FROM post_metric_points mp WHERE mp.post_id = p.id ORDER BY mp.captured_at DESC LIMIT 1), 0) AS likes
  FROM posts p
  WHERE p.account_id = ? AND p.platform_key = ?
  ORDER BY p.published_at DESC LIMIT 10
`).all(accountRow.id, platformKey);

console.log(`[tiktok-comments-live] account=${account.name} platform=${platformKey} username=${username} posts=${postRows.length}`);

(async () => {
  const { scrapeComments } = require('../src/scrapers/tiktok-comments');
  const t0 = Date.now();
  const result = await scrapeComments(
    {
      platform: platformCfg,
      userDataPath: userData,
      maxPosts: 5,
      posts: postRows,
    },
    (msg) => console.log('[progress]', msg),
  );
  const dt = Date.now() - t0;
  console.log(`\n[done] ${dt}ms — totalComments=${result.totalComments} posts=${result.postCount}`);
  for (const p of result.posts) {
    console.log(`  ${p.shortcode}: ${p.comments.length} comments${p.error ? ' [' + p.error + ']' : ''}`);
    for (const c of (p.comments || []).slice(0, 2)) {
      console.log(`    • ${c.user}: "${(c.text || '').slice(0, 60)}"  (${c.likes} likes)`);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
