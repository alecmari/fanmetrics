#!/usr/bin/env node
/**
 * Standalone live-scrape harness.
 *
 * Runs the real scrapers against the user's configured session(s) WITHOUT
 * going through Electron's IPC/store layer. Prints profile + sample post
 * output so we can verify the scrape shape end-to-end.
 *
 *   node scripts/live-scrape-validate.js <platform> <handle> [maxPosts]
 *
 *   platform ∈ { instagram, tiktok, facebook }
 */

const path = require('path');
const os = require('os');

const platform = (process.argv[2] || '').toLowerCase();
const handle = process.argv[3];
const maxPosts = parseInt(process.argv[4] || '20', 10);

if (!['instagram', 'tiktok', 'facebook'].includes(platform) || !handle) {
  console.error('usage: live-scrape-validate.js <instagram|tiktok|facebook> <handle> [maxPosts]');
  process.exit(2);
}

const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

function progress(p) {
  if (!p || typeof p !== 'object') return;
  if (Number.isFinite(p.current) && Number.isFinite(p.total)) {
    process.stdout.write(`\r[progress] ${p.phase || 'step'} ${p.current}/${p.total}    `);
    if (p.current === p.total) process.stdout.write('\n');
  }
}

async function main() {
  const scraper = require(`../src/scrapers/${platform}.js`);
  const config = {
    userDataPath: userData,
    maxPosts,
    platform: {},
    onProgress: progress,
  };
  if (platform === 'instagram') config.platform.username = handle;
  if (platform === 'tiktok') config.platform.username = handle;
  if (platform === 'facebook') config.platform.pageId = handle;

  console.log(`[live-scrape-validate] platform=${platform} handle=${handle} maxPosts=${maxPosts}`);
  const t0 = Date.now();
  try {
    const result = await scraper.scrape(config);
    const dt = Date.now() - t0;
    const posts = result.recent_posts || [];
    console.log(`\n[ok] ${platform}@${handle} in ${dt}ms`);
    console.log(JSON.stringify({
      platform: result.platform,
      followers: result.followers,
      following: result.following,
      total_posts: result.total_posts,
      recent_posts_sampled: result.recent_posts_sampled || posts.length,
      avg_likes_recent: result.avg_likes_recent,
      avg_comments_recent: result.avg_comments_recent,
      avg_views_recent: result.avg_views_recent,
      firstPost: posts[0] && { id: posts[0].id, date: posts[0].date, likes: posts[0].likes, comments: posts[0].comments, views: posts[0].views, url: posts[0].url },
      lastPost: posts[posts.length - 1] && { id: posts[posts.length - 1].id, date: posts[posts.length - 1].date, likes: posts[posts.length - 1].likes, comments: posts[posts.length - 1].comments, views: posts[posts.length - 1].views, url: posts[posts.length - 1].url },
      postCount: posts.length,
    }, null, 2));
  } catch (err) {
    const dt = Date.now() - t0;
    console.log(`\n[fail] ${platform}@${handle} in ${dt}ms — ${err.message}`);
    console.log(err.stack);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
