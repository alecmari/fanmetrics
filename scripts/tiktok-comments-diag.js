#!/usr/bin/env node
/**
 * tiktok-comments-diag.js
 *
 * Focused diagnostic for TikTok comment scraping failures.
 * Does NOT modify any production file — read-only browser probing + artifact dumps.
 *
 * For each username (mrsynthman, eliasthornemusic):
 *   1. Discover a recent video ID from rehydration JSON
 *   2. Navigate to the video page (headless)
 *   3. Check for login wall / captcha
 *   4. Probe ALL comment-tab selectors and report which match
 *   5. Attempt click, wait for /api/comment/list/
 *   6. Capture HTTP status, status_code, body preview
 *   7. Dump screenshot.png + content.html + report.json → /tmp/tiktok-diag/<username>/
 *
 * Additionally runs eliasthornemusic in headed mode if headless shows a wall,
 * to test whether headless is specifically being challenged.
 *
 * Usage:
 *   node scripts/tiktok-comments-diag.js
 *   node scripts/tiktok-comments-diag.js mrsynthman eliasthornemusic
 */

'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const { openSafeDatabase } = require('./lib/safe-db-open.cjs');

// ---- Setup ----------------------------------------------------------------
const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const { createContext } = require('../electron/tiktok-browser');

const USERNAMES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['mrsynthman', 'eliasthornemusic'];

// Username → platform_key mapping as stored in SQLite
// tiktok_2 = mrsynthman, tiktok = eliasthornemusic
const USERNAME_TO_PLATFORM_KEY = {
  mrsynthman: 'tiktok_2',
  eliasthornemusic: 'tiktok',
};

// Fallback video IDs from existing probe scripts if all discovery fails
const FALLBACK_VIDEO_IDS = {
  mrsynthman: '7649194394078283401',   // recent from SQLite (2026-06-09)
  eliasthornemusic: '7647336233854933984', // recent from SQLite (2026-06-04)
};

const ARTIFACTS_BASE = '/tmp/tiktok-diag';

// ---- Helpers ---------------------------------------------------------------

function log(label, ...args) {
  const ts = new Date().toISOString().slice(11, 23);
  console.log(`[${ts}] [${label}]`, ...args);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Look up the most recent video IDs for this username from the local SQLite DB.
 * This is the preferred discovery method because it returns IDs that are already
 * known-good and current (whereas rehydration JSON on a profile page may return
 * ancient pinned/featured videos that TikTok has since purged, causing statusCode
 * 10204 "item doesn't exist" when we navigate to them).
 *
 * Returns an array of video IDs (most-recent first), or [] if DB is unavailable.
 */
function discoverVideoIdsFromDb(username) {
  const platformKey = USERNAME_TO_PLATFORM_KEY[username];
  if (!platformKey) return [];
  const dbPath = path.join(userData, 'fanmetrics.sqlite');
  if (!fs.existsSync(dbPath)) return [];
  try {
    const db = openSafeDatabase(dbPath);
    const rows = db.prepare(
      'SELECT external_post_id FROM posts WHERE platform_key = ? ORDER BY published_at DESC LIMIT 5'
    ).all(platformKey);
    db.close();
    return rows.map((r) => String(r.external_post_id)).filter(Boolean);
  } catch (e) {
    log('discover-db', `SQLite lookup failed: ${e.message}`);
    return [];
  }
}

/**
 * Try to extract a video ID from the profile page rehydration JSON.
 * IMPORTANT: Profile-page rehydration may return very old (pinned/featured) video IDs
 * that TikTok has since purged. Prefer discoverVideoIdsFromDb() for current IDs.
 * Returns the first video ID found, or null.
 */
async function discoverVideoId(page, username) {
  try {
    await page.goto(`https://www.tiktok.com/@${username}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(3000);

    const result = await page.evaluate(() => {
      try {
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (!el) return { error: 'no-rehydration-element' };
        const d = JSON.parse(el.textContent);
        // Try to find item list in common scope locations
        const scope = d.__DEFAULT_SCOPE__ || {};
        // webapp.user-detail has the user's posts sometimes
        const itemList = scope['webapp.video-detail'] ||
          scope['webapp.user-detail'] ||
          scope;
        // Walk for aweme_id / video id
        const ids = [];
        const visitNode = (node, depth) => {
          if (!node || depth > 8 || ids.length >= 5) return;
          if (typeof node !== 'object') return;
          if (Array.isArray(node)) {
            for (const item of node) visitNode(item, depth + 1);
            return;
          }
          // TikTok uses aweme_id for video IDs
          if (node.aweme_id && typeof node.aweme_id === 'string' && /^\d{15,20}$/.test(node.aweme_id)) {
            ids.push(node.aweme_id);
          }
          if (node.id && typeof node.id === 'string' && /^\d{15,20}$/.test(node.id)) {
            ids.push(node.id);
          }
          for (const v of Object.values(node)) visitNode(v, depth + 1);
        };
        visitNode(d, 0);
        return { ids: [...new Set(ids)], scopeKeys: Object.keys(scope) };
      } catch (e) {
        return { error: e.message };
      }
    });

    if (result && result.ids && result.ids.length > 0) {
      log('discover', `Found video IDs from rehydration: ${result.ids.join(', ')}`);
      return result.ids[0];
    }
    log('discover', `No IDs from rehydration. scopeKeys: ${(result && result.scopeKeys || []).join(', ')}, error: ${result && result.error}`);

    // Fallback: try to grab from the page links for this user's videos
    const videoId = await page.evaluate((uname) => {
      // Look for links like /@username/video/<id>
      const links = Array.from(document.querySelectorAll('a[href]'));
      for (const a of links) {
        const m = a.href.match(/\/@[^/]+\/video\/(\d{15,20})/);
        if (m) return m[1];
      }
      return null;
    }, username);

    if (videoId) {
      log('discover', `Found video ID from page links: ${videoId}`);
      return videoId;
    }

    return null;
  } catch (e) {
    log('discover', `Error during video discovery: ${e.message}`);
    return null;
  }
}

/**
 * Probe a video page for comment tab presence and API behavior.
 * Returns a detailed report object.
 */
async function probeVideoPage(page, username, videoId, headless) {
  const videoUrl = `https://www.tiktok.com/@${username}/video/${videoId}`;
  const report = {
    username,
    videoId,
    videoUrl,
    headless,
    timestamp: new Date().toISOString(),
    // Results filled below
    finalUrl: null,
    videoDetailStatusCode: null,
    videoDetailStatusMsg: null,
    videoDetailHasItem: null,
    loginWallPresent: false,
    loginWallDetails: {},
    captchaPresent: false,
    selectorResults: {},
    commentTabFound: false,
    clickAttempted: false,
    clickSucceeded: false,
    clickSelector: null,
    apiFired: false,
    apiHttpStatus: null,
    apiStatusCode: null,
    apiBodyLength: null,
    apiBodyPreview: null,
    apiUrl: null,
    error: null,
  };

  try {
    // Register comment-list response listener BEFORE navigation
    let capturedResponse = null;
    const responsePromise = page.waitForResponse(
      (r) => r.url().includes('/api/comment/list') || r.url().includes('/comment/list/'),
      { timeout: 15000 }
    ).then((r) => { capturedResponse = r; return r; }).catch(() => null);

    log(username, `Navigating to ${videoUrl} (headless=${headless})`);
    await page.goto(videoUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);

    // 1. Final URL after navigation
    report.finalUrl = page.url();
    log(username, `Final URL: ${report.finalUrl}`);

    // 1b. Check video-detail statusCode from rehydration (10204 = video deleted/not found)
    const videoDetailCheck = await page.evaluate(() => {
      try {
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (!el) return { error: 'no-rehydration-element' };
        const d = JSON.parse(el.textContent);
        const vd = (d.__DEFAULT_SCOPE__ || {})['webapp.video-detail'];
        return {
          statusCode: vd ? (vd.statusCode ?? null) : null,
          statusMsg: vd ? (vd.statusMsg || '') : '',
          hasItemInfo: !!(vd && vd.itemInfo),
        };
      } catch (e) {
        return { error: e.message };
      }
    });
    report.videoDetailStatusCode = videoDetailCheck.statusCode;
    report.videoDetailStatusMsg = videoDetailCheck.statusMsg;
    report.videoDetailHasItem = videoDetailCheck.hasItemInfo;
    log(username, `video-detail: statusCode=${videoDetailCheck.statusCode}, statusMsg="${videoDetailCheck.statusMsg}", hasItem=${videoDetailCheck.hasItemInfo}`);

    if (videoDetailCheck.statusCode === 10204) {
      log(username, 'WARNING: video not found (10204) — this video ID is stale/purged. Comment API will not fire.');
      report.error = `Video ID ${videoId} not found on TikTok (statusCode 10204 "item doesn't exist") — use a current video ID`;
    }

    // 2. Check for login wall / captcha
    const wallCheck = await page.evaluate(() => {
      const result = {
        loginModal: false,
        loginModalSelector: null,
        loginUrl: false,
        captchaIframe: false,
        captchaSelectors: [],
        loginDataE2E: [],
        loginTextPresent: false,
        loginButtonCount: 0,
      };

      // Check URL
      result.loginUrl = window.location.href.includes('/login');

      // Common login modal selectors
      const loginSelectors = [
        '[data-e2e="login-modal"]',
        '[data-e2e="modal-login"]',
        '[class*="LoginModal"]',
        '[class*="login-modal"]',
        '#loginModal',
      ];
      for (const sel of loginSelectors) {
        if (document.querySelector(sel)) {
          result.loginModal = true;
          result.loginModalSelector = sel;
          break;
        }
      }

      // data-e2e attributes starting with "login-"
      const allDataE2E = Array.from(document.querySelectorAll('[data-e2e]'))
        .map((el) => el.getAttribute('data-e2e'))
        .filter((v) => v && v.toLowerCase().includes('login'));
      result.loginDataE2E = [...new Set(allDataE2E)].slice(0, 20);

      // Captcha iframes
      const captchaIframes = Array.from(document.querySelectorAll('iframe[src*="captcha"], iframe[id*="captcha"], iframe[class*="captcha"]'));
      result.captchaIframe = captchaIframes.length > 0;
      result.captchaSelectors = captchaIframes.map((f) => f.src || f.id || f.className).slice(0, 5);

      // Also check for TikTok's captcha container
      const captchaContainers = [
        '[class*="captcha"]',
        '#captcha-verify',
        '[data-e2e*="captcha"]',
      ];
      for (const sel of captchaContainers) {
        if (document.querySelector(sel)) {
          result.captchaIframe = true;
          result.captchaSelectors.push(sel);
        }
      }

      // Count "Log in" buttons visible on page
      const loginButtons = Array.from(document.querySelectorAll('button, a')).filter(
        (el) => /^log\s*in$/i.test((el.textContent || '').trim())
      );
      result.loginButtonCount = loginButtons.length;
      result.loginTextPresent = loginButtons.length > 0;

      return result;
    });

    report.loginWallPresent =
      wallCheck.loginModal ||
      wallCheck.loginUrl ||
      wallCheck.captchaIframe ||
      wallCheck.loginButtonCount >= 2; // 2+ because one might be in nav
    report.loginWallDetails = wallCheck;
    report.captchaPresent = wallCheck.captchaIframe;

    log(username, `Login wall: ${report.loginWallPresent}, captcha: ${report.captchaPresent}`);
    log(username, `Login wall details: ${JSON.stringify(wallCheck)}`);

    // 3. Probe ALL comment-tab selectors
    const selectorProbe = await page.evaluate(() => {
      const results = {};

      // A) Role-based selector
      const roleButtons = Array.from(document.querySelectorAll('button'));
      const commentRoleMatches = roleButtons.filter((b) => {
        const name = b.getAttribute('aria-label') || b.textContent || '';
        return /^comments?$/i.test(name.trim());
      });
      results['getByRole_button_Comments'] = {
        count: commentRoleMatches.length,
        texts: commentRoleMatches.map((b) => (b.textContent || '').trim().slice(0, 80)),
        ariaLabels: commentRoleMatches.map((b) => b.getAttribute('aria-label') || ''),
        visible: commentRoleMatches.filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }).length,
      };

      // B) Specific data-e2e selectors
      for (const sel of [
        '[data-e2e="comment-icon"]',
        '[data-e2e="browse-comment"]',
        '[data-e2e="comment-count"]',
        '[data-e2e="video-comment"]',
        '[data-e2e="comment-tab"]',
      ]) {
        const els = Array.from(document.querySelectorAll(sel));
        results[sel] = {
          count: els.length,
          texts: els.map((e) => (e.textContent || '').trim().slice(0, 80)),
          visible: els.filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }).length,
        };
      }

      // C) Wildcard data-e2e*="comment"
      const commentDataE2E = Array.from(document.querySelectorAll('[data-e2e*="comment"]'));
      results['data-e2e*=comment'] = {
        count: commentDataE2E.length,
        entries: commentDataE2E.map((el) => ({
          e2e: el.getAttribute('data-e2e'),
          tag: el.tagName,
          text: (el.textContent || '').trim().slice(0, 60),
          visible: (() => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })(),
        })).slice(0, 30),
      };

      // D) Any element with text matching /comment/i
      const allEls = Array.from(document.querySelectorAll('*'));
      const commentTextMatches = allEls.filter((el) => {
        if (el.children.length > 0) return false; // leaf nodes only
        return /comment/i.test((el.textContent || '').trim());
      }).slice(0, 20);
      results['text_matches_comment'] = {
        count: commentTextMatches.length,
        entries: commentTextMatches.map((el) => ({
          tag: el.tagName,
          class: (el.className || '').slice(0, 80),
          e2e: el.getAttribute('data-e2e') || '',
          text: (el.textContent || '').trim().slice(0, 80),
          visible: (() => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })(),
        })),
      };

      return results;
    });

    report.selectorResults = selectorProbe;

    // Determine if any comment tab selector matched
    const roleCount = selectorProbe['getByRole_button_Comments']?.count || 0;
    const e2eCount = Object.entries(selectorProbe)
      .filter(([k]) => k.startsWith('[data-e2e=') || k === 'data-e2e*=comment')
      .reduce((sum, [, v]) => sum + (v.count || 0), 0);
    report.commentTabFound = roleCount > 0 || e2eCount > 0;

    log(username, `Selector probe: role-button-Comments=${roleCount}, data-e2e*=comment entries=${selectorProbe['data-e2e*=comment']?.count || 0}`);
    log(username, `All data-e2e*=comment entries: ${JSON.stringify((selectorProbe['data-e2e*=comment']?.entries || []).map(e => e.e2e + '|' + e.text))}`);

    // 4. Attempt click — try role selector, then data-e2e fallbacks
    report.clickAttempted = true;
    const clickSelectors = [
      { type: 'role', name: 'getByRole(button, Comments)' },
      { type: 'css', selector: '[data-e2e="comment-icon"]', name: 'data-e2e=comment-icon' },
      { type: 'css', selector: '[data-e2e="browse-comment"]', name: 'data-e2e=browse-comment' },
      { type: 'css', selector: '[data-e2e="comment-count"]', name: 'data-e2e=comment-count' },
      { type: 'css', selector: '[data-e2e="video-comment"]', name: 'data-e2e=video-comment' },
    ];

    for (const cs of clickSelectors) {
      try {
        if (cs.type === 'role') {
          await page.getByRole('button', { name: 'Comments' }).first().click({ timeout: 4000 });
        } else {
          const el = page.locator(cs.selector).first();
          await el.click({ timeout: 4000 });
        }
        report.clickSucceeded = true;
        report.clickSelector = cs.name;
        log(username, `Click SUCCEEDED via: ${cs.name}`);
        break;
      } catch (e) {
        log(username, `Click FAILED for ${cs.name}: ${e.message.slice(0, 100)}`);
      }
    }

    if (!report.clickSucceeded) {
      log(username, 'All click attempts failed — waiting for API response anyway');
    }

    // 5. Wait for comment API response
    const resp = await responsePromise;
    if (resp) {
      report.apiFired = true;
      report.apiHttpStatus = resp.status();
      report.apiUrl = resp.url().slice(0, 200);

      let bodyText = '';
      try {
        bodyText = await resp.text();
      } catch (_) {}

      report.apiBodyLength = bodyText.length;
      report.apiBodyPreview = bodyText.slice(0, 300);

      try {
        const json = JSON.parse(bodyText);
        report.apiStatusCode = json.status_code ?? json.statusCode ?? null;
        report.apiCommentCount = (json.comments || []).length;
        report.apiHasMore = json.has_more;
        report.apiCursor = json.cursor;
        if ((json.comments || []).length > 0) {
          report.apiSampleComments = json.comments.slice(0, 2).map((c) => ({
            user: c.user?.unique_id || c.user?.nickname || '',
            text: (c.text || '').slice(0, 80),
            likes: c.digg_count,
          }));
        }
      } catch (parseErr) {
        report.apiParseError = parseErr.message;
      }

      log(username, `API fired! HTTP ${report.apiHttpStatus}, status_code=${report.apiStatusCode}, body_len=${report.apiBodyLength}`);
      log(username, `API URL: ${report.apiUrl}`);
      log(username, `API body preview: ${report.apiBodyPreview.slice(0, 150)}`);
    } else {
      report.apiFired = false;
      log(username, 'API did NOT fire within 15s after click attempts');
    }

  } catch (e) {
    report.error = e.message;
    log(username, `Probe error: ${e.message}`);
  }

  return report;
}

/**
 * Run the full diagnostic for one username, one headless mode.
 * Creates a browser context, runs the probe, saves artifacts.
 */
async function runDiag(username, headless) {
  const label = `${username}:${headless ? 'headless' : 'headed'}`;
  log(label, 'Starting diagnostic...');

  const artifactDir = path.join(ARTIFACTS_BASE, username, headless ? 'headless' : 'headed');
  ensureDir(artifactDir);

  let context, page;
  try {
    const ctx = await createContext(username, userData, { headless });
    context = ctx.context;
    page = ctx.page;
  } catch (e) {
    const errorReport = {
      username,
      headless,
      error: `Browser launch failed: ${e.message}`,
      timestamp: new Date().toISOString(),
    };
    log(label, `Browser launch FAILED: ${e.message}`);
    fs.writeFileSync(
      path.join(artifactDir, 'report.json'),
      JSON.stringify(errorReport, null, 2)
    );
    return errorReport;
  }

  try {
    // Discover a recent video ID — prefer SQLite (current, verified IDs) over
    // profile-page rehydration (may return ancient/purged videos).
    log(label, 'Discovering recent video ID...');
    let videoId = null;

    const dbIds = discoverVideoIdsFromDb(username);
    if (dbIds.length > 0) {
      videoId = dbIds[0];
      log(label, `Using most recent video ID from SQLite: ${videoId} (of ${dbIds.length} available)`);
    } else {
      log(label, 'No DB IDs — falling back to profile-page rehydration discovery...');
      videoId = await discoverVideoId(page, username);
    }

    if (!videoId) {
      videoId = FALLBACK_VIDEO_IDS[username];
      log(label, `Using hardcoded fallback video ID: ${videoId}`);
    }

    if (!videoId) {
      const errorReport = {
        username,
        headless,
        error: 'No video ID found — discovery failed and no fallback available',
        timestamp: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(artifactDir, 'report.json'), JSON.stringify(errorReport, null, 2));
      return errorReport;
    }

    log(label, `Using video ID: ${videoId}`);

    // Run the video page probe
    const report = await probeVideoPage(page, username, videoId, headless);

    // Dump artifacts
    try {
      await page.screenshot({ path: path.join(artifactDir, 'screenshot.png'), fullPage: true });
      log(label, `Screenshot saved`);
    } catch (e) {
      log(label, `Screenshot failed: ${e.message}`);
    }

    try {
      const html = await page.content();
      fs.writeFileSync(path.join(artifactDir, 'content.html'), html);
      log(label, `HTML content saved (${html.length} chars)`);
    } catch (e) {
      log(label, `HTML dump failed: ${e.message}`);
    }

    fs.writeFileSync(
      path.join(artifactDir, 'report.json'),
      JSON.stringify(report, null, 2)
    );
    log(label, `Report saved to ${artifactDir}/report.json`);

    return report;
  } finally {
    try { await context.close(); } catch (_) {}
  }
}

/**
 * Print a human-readable summary of results from all runs.
 */
function printSummary(results) {
  console.log('\n');
  console.log('='.repeat(80));
  console.log('TIKTOK COMMENTS DIAGNOSTIC SUMMARY');
  console.log('='.repeat(80));

  for (const r of results) {
    const mode = r.headless ? 'headless' : 'headed';
    console.log(`\n--- @${r.username} [${mode}] ---`);

    if (r.error && !r.finalUrl) {
      console.log(`  FATAL ERROR: ${r.error}`);
      continue;
    }

    console.log(`  Final URL:       ${r.finalUrl || 'N/A'}`);
    console.log(`  Login wall:      ${r.loginWallPresent ? 'YES' : 'no'}`);
    if (r.loginWallDetails) {
      if (r.loginWallDetails.loginModal) console.log(`    Login modal selector: ${r.loginWallDetails.loginModalSelector}`);
      if (r.loginWallDetails.loginDataE2E?.length) console.log(`    Login data-e2e attrs: ${r.loginWallDetails.loginDataE2E.join(', ')}`);
      if (r.loginWallDetails.loginButtonCount) console.log(`    "Log in" buttons visible: ${r.loginWallDetails.loginButtonCount}`);
    }
    console.log(`  Captcha present: ${r.captchaPresent ? 'YES' : 'no'}`);
    console.log(`  Comment tab found: ${r.commentTabFound ? 'yes' : 'NO'}`);

    // Selector summary
    const sel = r.selectorResults || {};
    console.log(`  Selector details:`);
    console.log(`    getByRole(button,Comments): count=${sel['getByRole_button_Comments']?.count || 0}, visible=${sel['getByRole_button_Comments']?.visible || 0}`);
    for (const k of ['[data-e2e="comment-icon"]', '[data-e2e="browse-comment"]', '[data-e2e="comment-count"]']) {
      if (sel[k]) console.log(`    ${k}: count=${sel[k].count}, visible=${sel[k].visible}`);
    }
    const wildcard = sel['data-e2e*=comment'];
    if (wildcard) {
      console.log(`    data-e2e*=comment: ${wildcard.count} elements`);
      (wildcard.entries || []).slice(0, 10).forEach((e) => {
        console.log(`      [${e.e2e}] <${e.tag}> "${e.text}" visible=${e.visible}`);
      });
    }

    console.log(`  Click attempted: ${r.clickAttempted ? 'yes' : 'no'}`);
    console.log(`  Click succeeded: ${r.clickSucceeded ? 'YES via ' + r.clickSelector : 'no'}`);
    console.log(`  API fired:       ${r.apiFired ? 'YES' : 'NO'}`);

    if (r.apiFired) {
      console.log(`  API HTTP status: ${r.apiHttpStatus}`);
      console.log(`  API status_code: ${r.apiStatusCode}`);
      console.log(`  API body length: ${r.apiBodyLength}`);
      console.log(`  API URL:         ${r.apiUrl}`);
      console.log(`  API body preview:`);
      console.log(`    ${(r.apiBodyPreview || '').slice(0, 250)}`);
      if (r.apiSampleComments) {
        console.log(`  Sample comments: ${JSON.stringify(r.apiSampleComments)}`);
      }
    } else {
      console.log(`  API body preview: (none — API did not fire)`);
    }

    if (r.error) console.log(`  Probe error: ${r.error}`);
  }

  console.log('\n' + '='.repeat(80));
  console.log('ROOT CAUSE ASSESSMENT');
  console.log('='.repeat(80));

  // Assess root cause per username
  for (const r of results) {
    if (!r.finalUrl) continue;
    const mode = r.headless ? 'headless' : 'headed';

    let rootCause = 'unknown';
    let evidence = '';

    if (r.loginWallPresent || (r.finalUrl && r.finalUrl.includes('/login'))) {
      rootCause = 'login-wall';
      evidence = `Final URL: ${r.finalUrl}, loginModal: ${r.loginWallDetails?.loginModal}, loginButtons: ${r.loginWallDetails?.loginButtonCount}`;
    } else if (r.captchaPresent) {
      rootCause = 'captcha-challenge';
      evidence = `Captcha selectors: ${(r.loginWallDetails?.captchaSelectors || []).join(', ')}`;
    } else if (!r.apiFired) {
      // API didn't fire — check if it's because the tab was missing or not clicked
      if (!r.commentTabFound) {
        rootCause = 'stale-comments-tab-selector';
        evidence = `No known comment-tab selector matched. data-e2e*=comment count: ${r.selectorResults?.['data-e2e*=comment']?.count || 0}`;
      } else if (!r.clickSucceeded) {
        rootCause = 'stale-comments-tab-selector';
        evidence = `Tab element present (${r.commentTabFound}) but click failed. No API fired.`;
      } else {
        rootCause = 'api-fires-but-empty'; // click succeeded but API still silent
        evidence = `Click via ${r.clickSelector} but no API response in 15s`;
      }
    } else if (r.apiStatusCode !== 0) {
      rootCause = 'signing-blocked-status';
      evidence = `API status_code=${r.apiStatusCode}, HTTP=${r.apiHttpStatus}, body: ${(r.apiBodyPreview || '').slice(0, 100)}`;
    } else if (r.apiFired && r.apiStatusCode === 0 && (r.apiCommentCount || 0) === 0) {
      rootCause = 'api-fires-but-empty';
      evidence = `API fired with status_code=0 but 0 comments returned. has_more=${r.apiHasMore}`;
    } else if (r.apiFired && r.apiStatusCode === 0 && (r.apiCommentCount || 0) > 0) {
      rootCause = 'WORKING — no failure';
      evidence = `${r.apiCommentCount} comments on first page, has_more=${r.apiHasMore}`;
    }

    console.log(`\n@${r.username} [${mode}]: ${rootCause}`);
    console.log(`  Evidence: ${evidence}`);
  }

  console.log('\nArtifacts at: ' + ARTIFACTS_BASE);
  console.log('='.repeat(80));
}

// ---- Main ------------------------------------------------------------------

(async () => {
  console.log('TikTok Comments Diagnostic');
  console.log(`Usernames: ${USERNAMES.join(', ')}`);
  console.log(`userData: ${userData}`);
  console.log(`Artifacts: ${ARTIFACTS_BASE}`);
  console.log('');

  const results = [];

  for (const username of USERNAMES) {
    // Run headless first
    const headlessResult = await runDiag(username, true);
    results.push(headlessResult);

    // For eliasthornemusic: if headless shows a login wall or API didn't fire,
    // also run headed to check if headless is specifically being challenged.
    if (username === 'eliasthornemusic') {
      const headlessBlocked = headlessResult.loginWallPresent ||
        !headlessResult.apiFired ||
        headlessResult.captchaPresent;
      if (headlessBlocked) {
        console.log(`\n[eliasthornemusic] Headless shows wall/block — running headed mode for comparison...`);
        const headedResult = await runDiag(username, false);
        results.push(headedResult);
      } else {
        console.log(`\n[eliasthornemusic] Headless looks OK — skipping headed run.`);
      }
    }
  }

  printSummary(results);
})().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
