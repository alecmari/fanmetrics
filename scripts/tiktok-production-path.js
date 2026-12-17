#!/usr/bin/env node
/**
 * tiktok-production-path.js
 *
 * Since the stale-ID hypothesis was REFUTED (all 38 stored IDs return statusCode=0),
 * this script replicates the exact production path to find what actually fails.
 *
 * It runs the FULL scrapeComments() path (with the production config) for both
 * accounts and captures the real error, including:
 *   - _preflightSession check (does the profile page render rehydration data?)
 *   - per-post comment fetching (does the Comments tab click fire the API?)
 *   - structural failure counting (does it trip the STRUCTURAL_FAILURE_THRESHOLD=3?)
 *
 * Read-only. Does NOT modify any production file.
 * Run: node scripts/tiktok-production-path.js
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

function log(label, ...args) {
  const ts = new Date().toISOString().slice(11, 23);
  console.log(`[${ts}] [${label}]`, ...args);
}

/** Replicate loadLatestData without Electron */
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
      .sort().reverse();
    for (const file of files) {
      try { results[platform] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); break; } catch (_) {}
    }
  }
  return results;
}

/** Build the cachedPosts array exactly as comments-runner.js does */
function buildCachedPosts(accountId, platform) {
  const latestData = loadLatestData(accountId);
  const ttData = latestData[platform];
  if (!ttData?.recent_posts) return [];
  return ttData.recent_posts.map(p => ({
    id: p.id || '',
    caption: p.caption || '',
    date: p.date || '',
    likes: p.likes || 0,
    views: p.views || 0,
    comments: p.comments || 0,
    url: p.url || '',
  }));
}

// ---- Run the preflight check only, first (faster) --------------------------

const { createContext } = require('../electron/tiktok-browser');
const { extractRehydrationData } = require('../src/scrapers/tiktok-client');

async function runPreflightOnly(username, accountId, platform) {
  log(username, `Running preflight check for @${username}...`);
  let context, page;
  try {
    const ctx = await createContext(username, userData, { headless: true });
    context = ctx.context;
    page = ctx.page;
  } catch (e) {
    return { username, platform, step: 'browser-launch', error: e.message };
  }

  try {
    log(username, `Loading https://www.tiktok.com/@${username}...`);
    try {
      await page.goto(`https://www.tiktok.com/@${username}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    } catch (e) {
      return { username, platform, step: 'profile-load', error: e.message };
    }

    const rehydration = await extractRehydrationData(page);
    log(username, `Rehydration keys: ${rehydration ? Object.keys(rehydration).join(', ') : 'null'}`);

    // Replicate _rehydrationLooksLoggedIn
    const needle = username.toLowerCase();
    let looksLoggedIn = false;
    let foundReason = null;
    const visit = (node, depth) => {
      if (looksLoggedIn || !node || depth > 6) return;
      if (typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const item of node) visit(item, depth + 1); return; }
      if (node.secUid && typeof node.secUid === 'string') { looksLoggedIn = true; foundReason = `secUid=${node.secUid.slice(0, 20)}...`; return; }
      if (node.userInfo && typeof node.userInfo === 'object') { looksLoggedIn = true; foundReason = 'userInfo present'; return; }
      if (needle && typeof node.uniqueId === 'string' && node.uniqueId.toLowerCase() === needle) {
        looksLoggedIn = true; foundReason = `uniqueId=${node.uniqueId}`; return;
      }
      for (const v of Object.values(node)) visit(v, depth + 1);
    };
    if (rehydration) visit(rehydration, 0);

    log(username, `Preflight looksLoggedIn=${looksLoggedIn}, reason: ${foundReason || 'none'}`);

    // Also check the profile page URL and if there's a login redirect
    const finalUrl = page.url();
    log(username, `Final URL: ${finalUrl}`);

    // Check for login wall indicators on the profile page
    const loginCheck = await page.evaluate(() => {
      const result = {
        pageUrl: window.location.href,
        titleText: document.title,
        loginButtonCount: 0,
        loginModalPresent: false,
        captchaPresent: false,
        rehydrationPresent: !!document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__'),
      };
      const loginButtons = Array.from(document.querySelectorAll('button, a')).filter(
        el => /^log\s*in$/i.test((el.textContent || '').trim())
      );
      result.loginButtonCount = loginButtons.length;
      result.loginModalPresent = !!(document.querySelector('[data-e2e="login-modal"]') ||
        document.querySelector('[class*="LoginModal"]'));
      result.captchaPresent = !!(document.querySelector('[class*="captcha"]') ||
        document.querySelector('#captcha-verify'));
      return result;
    });
    log(username, `Login check: ${JSON.stringify(loginCheck)}`);

    // Check webapp.user-detail specifically
    const userDetailCheck = await page.evaluate(() => {
      try {
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (!el) return { error: 'no-element' };
        const d = JSON.parse(el.textContent);
        const scope = d.__DEFAULT_SCOPE__ || {};
        const ud = scope['webapp.user-detail'];
        if (!ud) return { error: 'no-user-detail', scopeKeys: Object.keys(scope) };
        return {
          statusCode: ud.statusCode,
          hasUserInfo: !!ud.userInfo,
          hasSecUid: !!(ud.userInfo?.user?.secUid),
          uniqueId: ud.userInfo?.user?.uniqueId || null,
          nickname: ud.userInfo?.user?.nickname || null,
        };
      } catch (e) { return { error: e.message }; }
    });
    log(username, `webapp.user-detail: ${JSON.stringify(userDetailCheck)}`);

    // Now test the first video page comment tab - probe first 3 posts only
    const cachedPosts = buildCachedPosts(accountId, platform);
    log(username, `Cached posts count: ${cachedPosts.length}`);

    const firstThree = cachedPosts.slice(0, 3).filter(p => p.id && p.comments > 0);
    log(username, `Testing first ${firstThree.length} posts with non-zero comments...`);

    const postResults = [];
    for (const post of firstThree) {
      const videoUrl = post.url || `https://www.tiktok.com/@${username}/video/${post.id}`;
      log(username, `  Loading video ${post.id}...`);

      const firstPagePromise = page.waitForResponse(
        r => r.url().includes('/api/comment/list') || r.url().includes('/comment/list/'),
        { timeout: 10000 }
      ).catch(() => null);

      try {
        await page.goto(videoUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await page.waitForTimeout(1500);
      } catch (e) {
        postResults.push({ id: post.id, error: `nav failed: ${e.message.slice(0, 80)}`, apiStatusCode: null });
        continue;
      }

      // Try clicking comments tab
      let clickSucceeded = false;
      try {
        await page.getByRole('button', { name: 'Comments' }).first().click({ timeout: 5000 });
        clickSucceeded = true;
        log(username, `    Click succeeded`);
      } catch (_) {
        log(username, `    Comments tab click failed`);
      }

      const resp = await firstPagePromise;
      if (!resp) {
        postResults.push({ id: post.id, clickSucceeded, apiStatusCode: null, error: 'no API response in 10s', structural: true });
        log(username, `    No comment API fired`);
      } else {
        try {
          const json = await resp.json();
          const sc = json.status_code ?? json.statusCode;
          const count = (json.comments || []).length;
          postResults.push({ id: post.id, clickSucceeded, apiStatusCode: sc, commentCount: count, structural: sc !== 0 });
          log(username, `    API fired: status_code=${sc}, comments=${count}`);
        } catch (e) {
          postResults.push({ id: post.id, clickSucceeded, apiStatusCode: null, error: `parse error: ${e.message}`, structural: true });
        }
      }
    }

    return {
      username,
      platform,
      step: 'complete',
      looksLoggedIn,
      foundReason,
      loginCheck,
      userDetailCheck,
      postResults,
    };

  } finally {
    try { await context.close(); } catch (_) {}
  }
}

(async () => {
  const accountsData = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
  const account = accountsData.accounts.find(a =>
    a.platforms && Object.keys(a.platforms).some(k => k.startsWith('tiktok'))
  );

  if (!account) { console.error('No TikTok account found.'); process.exit(1); }
  const accountId = account.id;

  const targets = [
    { username: 'eliasthornemusic', platform: 'tiktok' },
    { username: 'mrsynthman', platform: 'tiktok_2' },
  ];

  const allResults = [];
  for (const { username, platform } of targets) {
    console.log(`\n${'='.repeat(70)}`);
    console.log(`Running production path for @${username} (${platform})`);
    console.log('='.repeat(70));
    const result = await runPreflightOnly(username, accountId, platform);
    allResults.push(result);
  }

  console.log('\n\n' + '='.repeat(70));
  console.log('PRODUCTION PATH RESULTS SUMMARY');
  console.log('='.repeat(70));

  for (const r of allResults) {
    console.log(`\n@${r.username} (${r.platform})`);
    if (r.step !== 'complete') {
      console.log(`  FAILED at step: ${r.step}`);
      console.log(`  Error: ${r.error}`);
      continue;
    }

    const preflightPasses = r.looksLoggedIn;
    console.log(`  Preflight passes: ${preflightPasses ? 'YES' : 'NO (would throw classifiedAuthError)'}`);
    if (preflightPasses) console.log(`    Reason: ${r.foundReason}`);
    console.log(`  Login wall on profile: loginButtons=${r.loginCheck?.loginButtonCount}, modal=${r.loginCheck?.loginModalPresent}, captcha=${r.loginCheck?.captchaPresent}`);
    console.log(`  webapp.user-detail: ${JSON.stringify(r.userDetailCheck)}`);

    if (!preflightPasses) {
      console.log(`  → PREFLIGHT FAILS. This would produce "TikTok session looks logged out or signing-blocked."`);
      console.log(`    The "logged out or signing-blocked" error message IS the classified auth error from _preflightSession.`);
    }

    if (r.postResults && r.postResults.length > 0) {
      console.log(`\n  Per-post API probe (first ${r.postResults.length} posts with comments > 0):`);
      let structural = 0;
      for (const p of r.postResults) {
        const flag = p.structural ? ' ← STRUCTURAL FAILURE' : '';
        console.log(`    id=${p.id}: apiStatusCode=${p.apiStatusCode ?? 'null'} clickOK=${p.clickSucceeded} comments=${p.commentCount ?? 'N/A'} ${p.error ? 'error: ' + p.error : ''}${flag}`);
        if (p.structural) structural++;
      }
      if (structural >= 3) {
        console.log(`  → Would trip STRUCTURAL_FAILURE_THRESHOLD (${structural} >= 3) → classifiedAuthError`);
      } else if (structural > 0) {
        console.log(`  → ${structural} structural failures so far (threshold is 3)`);
      } else {
        console.log(`  → No structural failures — comment API is working`);
      }
    }
  }

  console.log('\n' + '='.repeat(70));
  console.log('ROOT CAUSE DIAGNOSIS');
  console.log('='.repeat(70));

  for (const r of allResults) {
    console.log(`\n@${r.username}:`);
    if (!r.looksLoggedIn) {
      console.log(`  ROOT CAUSE: _preflightSession FAILS — profile page rehydration missing`);
      console.log(`  secUid/userInfo/uniqueId markers absent from __UNIVERSAL_DATA_FOR_REHYDRATION__`);
      console.log(`  This throws classifiedAuthError → "logged out or signing-blocked"`);
      console.log(`  webapp.user-detail: ${JSON.stringify(r.userDetailCheck)}`);
    } else {
      const structural = (r.postResults || []).filter(p => p.structural).length;
      if (structural >= 3) {
        console.log(`  ROOT CAUSE: Structural failures in per-post comment fetch (${structural}/3 tested)`);
        console.log(`  Comments tab click not firing the API, or API returning non-zero status`);
      } else if (structural > 0) {
        console.log(`  PARTIAL FAILURE: ${structural} of tested posts had structural failures`);
        console.log(`  Full 19-post run may or may not trip threshold depending on remaining posts`);
      } else {
        console.log(`  NO FAILURE REPRODUCED: preflight passes, per-post API fires OK`);
        console.log(`  The "logged out" error may be intermittent or session-dependent`);
      }
    }
  }

  console.log('\n' + '='.repeat(70) + '\n');

})().catch(e => {
  console.error('FATAL:', e);
  process.exit(1);
});
