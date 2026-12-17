#!/usr/bin/env node
/**
 * tiktok-verify-stale.js
 *
 * Hypothesis test: are the video IDs stored in recent_posts for mrsynthman
 * and eliasthornemusic stale/purged, causing statusCode 10204 when the comment
 * runner navigates to them?
 *
 * Steps:
 *  1. Read accounts.json to find the account IDs
 *  2. Replicate loadLatestData() to get recent_posts[].id for tiktok / tiktok_2
 *  3. Navigate to each video URL in a headless Playwright context
 *  4. Read webapp.video-detail.statusCode from rehydration JSON
 *  5. Print a per-account summary table
 *
 * Read-only. Does NOT modify any production file.
 * Run: node scripts/tiktok-verify-stale.js
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// ---- paths ------------------------------------------------------------------
const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const accountsPath = path.join(userData, 'accounts.json');
const dataDir = path.join(userData, 'analytics-data');

// ---- helpers ----------------------------------------------------------------
function log(label, ...args) {
  const ts = new Date().toISOString().slice(11, 23);
  console.log(`[${ts}] [${label}]`, ...args);
}

/** Replicate analytics-store.loadLatestData() without requiring Electron */
function loadLatestData(accountId) {
  const dir = path.join(dataDir, accountId);
  if (!fs.existsSync(dir)) return {};
  const results = {};
  const allFiles = fs.readdirSync(dir);
  const platformSet = new Set();
  for (const f of allFiles) {
    const m = f.match(/^([a-z]+(?:_\d+)?)-\d{4}-\d{2}-\d{2}\.json$/);
    if (m) platformSet.add(m[1]);
  }
  for (const platform of platformSet) {
    const files = allFiles
      .filter(f => f.startsWith(platform + '-') && !f.includes('history') && f.endsWith('.json'))
      .sort()
      .reverse();
    for (const file of files) {
      try {
        results[platform] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        break;
      } catch (_) {}
    }
  }
  return results;
}

/** Extract cached posts exactly as comments-runner.js does */
function extractCachedPosts(accountId, platform) {
  const latestData = loadLatestData(accountId);
  const ttData = latestData[platform];
  if (!ttData?.recent_posts) return { posts: [], scrapedAt: null, snapshotFile: null };

  const posts = ttData.recent_posts.map(p => ({
    id: p.id || '',
    caption: (p.caption || '').slice(0, 60),
    date: p.date || '',
    likes: p.likes || 0,
    views: p.views || 0,
    comments: p.comments || 0,
    url: p.url || '',
  }));

  // Find which file was used (the newest one for this platform)
  const dir = path.join(dataDir, accountId);
  const allFiles = fs.readdirSync(dir);
  const files = allFiles
    .filter(f => f.startsWith(platform + '-') && !f.includes('history') && f.endsWith('.json'))
    .sort()
    .reverse();
  const snapshotFile = files[0] || null;

  return { posts, scrapedAt: ttData.scraped_at || null, snapshotFile };
}

/** Navigate to a video URL and read webapp.video-detail.statusCode */
async function checkVideoStatus(page, username, videoId) {
  const url = `https://www.tiktok.com/@${username}/video/${videoId}`;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(1500);

    const result = await page.evaluate(() => {
      try {
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (!el) return { error: 'no-rehydration-element', statusCode: null };
        const d = JSON.parse(el.textContent);
        const vd = (d.__DEFAULT_SCOPE__ || {})['webapp.video-detail'];
        return {
          statusCode: vd ? (vd.statusCode ?? null) : null,
          statusMsg: vd ? (vd.statusMsg || '') : '',
          hasItemInfo: !!(vd && vd.itemInfo),
          finalUrl: window.location.href,
        };
      } catch (e) {
        return { error: e.message, statusCode: null };
      }
    });

    return {
      videoId,
      url,
      finalUrl: result.finalUrl || page.url(),
      statusCode: result.statusCode,
      statusMsg: result.statusMsg || '',
      hasItemInfo: result.hasItemInfo || false,
      error: result.error || null,
    };
  } catch (e) {
    return {
      videoId,
      url,
      finalUrl: page.url(),
      statusCode: null,
      statusMsg: '',
      hasItemInfo: false,
      error: e.message.slice(0, 120),
    };
  }
}

// ---- main -------------------------------------------------------------------

const { createContext } = require('../electron/tiktok-browser');

// Platform key → username for TikTok URL construction
const PLATFORM_TO_USERNAME = {
  tiktok: 'eliasthornemusic',
  tiktok_2: 'mrsynthman',
};

(async () => {
  // 1. Load accounts
  const accountsData = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
  const tiktokAccounts = accountsData.accounts.filter(a =>
    a.platforms && Object.keys(a.platforms).some(k => k.startsWith('tiktok'))
  );

  console.log('\n=== TikTok Stale-ID Verification ===');
  console.log('userData:', userData);
  console.log('Accounts found with TikTok:', tiktokAccounts.length);
  tiktokAccounts.forEach(a => {
    const ttKeys = Object.keys(a.platforms).filter(k => k.startsWith('tiktok'));
    console.log(`  ${a.name} (${a.id}) — platforms: ${ttKeys.join(', ')}`);
  });
  console.log('');

  // We only expect one account — Elias Thorne (both mrsynthman and eliasthornemusic)
  const account = tiktokAccounts[0];
  if (!account) {
    console.error('No TikTok account found. Aborting.');
    process.exit(1);
  }
  const accountId = account.id;
  const platforms = Object.keys(account.platforms).filter(k => k.startsWith('tiktok'));

  // 2. Extract cached posts for each platform
  const platformData = {};
  for (const platform of platforms) {
    const { posts, scrapedAt, snapshotFile } = extractCachedPosts(accountId, platform);
    const username = PLATFORM_TO_USERNAME[platform] || platform;
    platformData[platform] = { username, posts, scrapedAt, snapshotFile };

    console.log(`--- ${username} (${platform}) ---`);
    console.log(`  Snapshot file: ${snapshotFile}`);
    console.log(`  scraped_at:    ${scrapedAt}`);
    console.log(`  recent_posts:  ${posts.length}`);
    posts.forEach((p, i) => {
      const age = p.date ? (() => {
        const ms = Date.now() - new Date(p.date).getTime();
        const days = Math.round(ms / 86400000);
        return `${days}d ago`;
      })() : 'no-date';
      console.log(`  [${String(i).padStart(2)}] id=${p.id}  date=${p.date ? p.date.slice(0, 10) : 'N/A'}  (${age})  views=${p.views}  comments=${p.comments}`);
    });
    console.log('');
  }

  // 3. Probe each video ID in a headless Playwright context
  console.log('Starting headless Playwright probes...\n');

  const summaryByPlatform = {};

  for (const [platform, { username, posts, scrapedAt, snapshotFile }] of Object.entries(platformData)) {
    console.log(`\n=== Probing ${username} (${platform}) — ${posts.length} video IDs ===`);

    let context, page;
    try {
      const ctx = await createContext(username, userData, { headless: true });
      context = ctx.context;
      page = ctx.page;
    } catch (e) {
      console.error(`  Failed to launch browser for ${username}: ${e.message}`);
      summaryByPlatform[platform] = { username, error: `Browser launch failed: ${e.message}` };
      continue;
    }

    const results = [];
    try {
      for (const post of posts) {
        if (!post.id) {
          results.push({ videoId: '(empty)', statusCode: null, statusMsg: 'empty-id', error: 'empty id' });
          continue;
        }
        log(username, `Checking video ${post.id} (date: ${post.date ? post.date.slice(0, 10) : 'N/A'})`);
        const check = await checkVideoStatus(page, username, post.id);
        log(username, `  → statusCode=${check.statusCode} hasItem=${check.hasItemInfo} finalUrl=${check.finalUrl.slice(0, 80)}`);
        results.push({ ...check, postDate: post.date, postViews: post.views, postComments: post.comments });
      }
    } finally {
      try { await context.close(); } catch (_) {}
    }

    const ok = results.filter(r => r.statusCode === 0).length;
    const stale = results.filter(r => r.statusCode === 10204).length;
    const other = results.filter(r => r.statusCode !== 0 && r.statusCode !== 10204).length;

    const dates = results.filter(r => r.postDate).map(r => r.postDate.slice(0, 10)).sort();
    const dateRange = dates.length ? `${dates[0]} → ${dates[dates.length - 1]}` : 'N/A';

    summaryByPlatform[platform] = {
      username,
      snapshotFile,
      scrapedAt,
      totalPosts: posts.length,
      ok,
      stale10204: stale,
      other,
      dateRange,
      results,
    };
  }

  // 4. Print summary table
  console.log('\n\n' + '='.repeat(80));
  console.log('RESULTS SUMMARY');
  console.log('='.repeat(80));

  for (const [platform, data] of Object.entries(summaryByPlatform)) {
    if (data.error) {
      console.log(`\n${data.username} (${platform}): ERROR — ${data.error}`);
      continue;
    }

    console.log(`\n@${data.username} (platform key: ${platform})`);
    console.log(`  Snapshot file:   ${data.snapshotFile}`);
    console.log(`  scraped_at:      ${data.scrapedAt}`);
    console.log(`  Post date range: ${data.dateRange}`);
    console.log(`  ┌─────────────────────────────────────────┐`);
    console.log(`  │ Total stored posts:    ${String(data.totalPosts).padEnd(5)}              │`);
    console.log(`  │ statusCode=0 (OK):     ${String(data.ok).padEnd(5)}              │`);
    console.log(`  │ statusCode=10204 (stale/purged): ${String(data.stale10204).padEnd(5)}   │`);
    console.log(`  │ statusCode=other:      ${String(data.other).padEnd(5)}              │`);
    console.log(`  └─────────────────────────────────────────┘`);

    console.log('\n  Per-ID detail:');
    console.log('  ' + ['ID'.padEnd(22), 'Post Date'.padEnd(12), 'Age'.padEnd(8), 'statusCode'.padEnd(12), 'hasItem', 'statusMsg'].join('  '));
    console.log('  ' + '-'.repeat(80));
    for (const r of data.results) {
      const age = r.postDate ? (() => {
        const ms = Date.now() - new Date(r.postDate).getTime();
        const days = Math.round(ms / 86400000);
        return `${days}d`;
      })() : '';
      const sc = r.statusCode === null ? 'null' : String(r.statusCode);
      const flag = r.statusCode === 10204 ? ' ← STALE' : r.statusCode === 0 ? ' ✓' : '';
      console.log('  ' + [
        r.videoId.padEnd(22),
        (r.postDate ? r.postDate.slice(0, 10) : 'N/A').padEnd(12),
        age.padEnd(8),
        sc.padEnd(12),
        String(r.hasItemInfo).padEnd(8),
        (r.statusMsg || r.error || ''),
      ].join('  ') + flag);
    }
  }

  // 5. Verdict
  console.log('\n' + '='.repeat(80));
  console.log('HYPOTHESIS VERDICT');
  console.log('='.repeat(80));

  let overallConfirmed = true;
  for (const [platform, data] of Object.entries(summaryByPlatform)) {
    if (data.error) { overallConfirmed = false; continue; }
    const majority = data.stale10204 > data.ok;
    const thresholdTrip = data.stale10204 >= 3;
    const confirmed = majority || thresholdTrip;
    overallConfirmed = overallConfirmed && confirmed;

    console.log(`\n@${data.username}: ${confirmed ? 'CONFIRMED (stale IDs)' : 'REFUTED (IDs are current)'}`);
    console.log(`  ${data.ok}/${data.totalPosts} IDs return statusCode=0 (OK)`);
    console.log(`  ${data.stale10204}/${data.totalPosts} IDs return statusCode=10204 (stale/purged)`);
    if (confirmed) {
      console.log(`  → Majority/threshold of IDs are stale. This IS the root cause of the "logged out" error.`);
    } else {
      console.log(`  → Stored IDs are mostly current. Root cause is NOT stale IDs — look elsewhere.`);
    }
  }

  console.log('\n' + '='.repeat(80));
  if (overallConfirmed) {
    console.log('OVERALL: CONFIRMED — stale cached video IDs are the root cause.');
    console.log('The comment runner navigates to these URLs, gets statusCode 10204');
    console.log('"item doesn\'t exist", and the scraper surfaces that as auth/signing failure.');
  } else {
    console.log('OVERALL: REFUTED (or inconclusive) — IDs appear current.');
    console.log('The real failure must be investigated via the full production path.');
  }
  console.log('='.repeat(80) + '\n');

})().catch(e => {
  console.error('FATAL:', e);
  process.exit(1);
});
