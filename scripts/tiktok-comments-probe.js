#!/usr/bin/env node
/**
 * Probe TikTok comment scraping against a known video ID.
 * Bypasses the profile post-listing step entirely so we can isolate
 * the comment path from the post-list blocker.
 *
 * Usage: node scripts/tiktok-comments-probe.js <username> <videoId>
 */
const path = require('path');
const os = require('os');

const username = process.argv[2] || 'mrsynthman';
const videoId = process.argv[3] || '7630585737802013605';

const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const { createContext } = require('../electron/tiktok-browser');

(async () => {
  const { context, page } = await createContext(username, userData, { headless: true });
  try {
    const videoUrl = `https://www.tiktok.com/@${username}/video/${videoId}`;
    console.log('Navigating to', videoUrl);

    // Register listener BEFORE navigate so we catch the signed comment request
    const firstPagePromise = page.waitForResponse(
      (r) => r.url().includes('/api/comment/list'),
      { timeout: 15000 }
    ).catch(() => null);

    await page.goto(videoUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);

    // Click Comments tab
    let clicked = false;
    try {
      await page.getByRole('button', { name: 'Comments' }).first().click({ timeout: 5000 });
      clicked = true;
      console.log('Clicked Comments button');
    } catch (e) {
      console.log('Comments button click failed:', e.message);
    }

    const firstResp = await firstPagePromise;
    if (!firstResp) {
      console.log('BLOCKED: no /api/comment/list response captured within 15s');
      console.log('clicked tab:', clicked);
    } else {
      const json = await firstResp.json().catch(() => null);
      console.log('Status:', firstResp.status(), 'url:', firstResp.url().slice(0, 120));
      console.log('has_more:', json?.has_more, 'cursor:', json?.cursor, 'comments:', (json?.comments || []).length);
      if ((json?.comments || []).length > 0) {
        const sample = json.comments.slice(0, 3).map((c) => ({
          user: c.user?.unique_id || c.user?.nickname,
          text: (c.text || '').slice(0, 80),
          likes: c.digg_count,
        }));
        console.log('sample:', JSON.stringify(sample, null, 2));
      }
    }
  } finally {
    try { await context.close(); } catch {}
  }
})().catch((e) => { console.error(e); process.exit(1); });
