#!/usr/bin/env node
/**
 * TikTok diagnostic: loads a profile page and dumps what's actually available —
 * rehydration modules, scroll-triggered API captures, msToken presence.
 *
 * Usage: node scripts/tiktok-diagnose.js <username>
 */
const path = require('path');
const os = require('os');

const username = process.argv[2] || 'eliasthornemusic';
const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const { createContext } = require('../electron/tiktok-browser');

(async () => {
  const { context, page } = await createContext(username, userData, { headless: true });
  try {
    // Capture all network responses to tiktok.com/api/
    const captured = [];
    page.on('response', (resp) => {
      const url = resp.url();
      if (!url.includes('tiktok.com/api')) return;
      resp.text().then((body) => {
        captured.push({ url, status: resp.status(), len: body.length, preview: body.slice(0, 200) });
      }).catch(() => {});
    });

    await page.goto(`https://www.tiktok.com/@${username}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3500);

    // Scroll 10 times with waits so lazy-load has a chance
    for (let i = 0; i < 10; i += 1) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
      await page.waitForTimeout(1500);
    }

    // Dump rehydration keys
    const rehy = await page.evaluate(() => {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (!el) return null;
      try {
        const data = JSON.parse(el.textContent);
        const scope = data.__DEFAULT_SCOPE__ || {};
        const keys = Object.keys(scope);
        const res = {};
        for (const k of keys) {
          const v = scope[k];
          res[k] = { size: JSON.stringify(v).length, keys: typeof v === 'object' && v ? Object.keys(v).slice(0, 5) : null };
        }
        return { scopeKeys: keys, summary: res };
      } catch { return null; }
    });

    console.log('=== Rehydration scope ===');
    console.log(JSON.stringify(rehy, null, 2));

    // Any grid links on the page?
    const videoLinks = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href*="/video/"]'))
        .map((a) => a.getAttribute('href'))
        .filter(Boolean)
        .slice(0, 30)
    );
    console.log('=== Video grid links found on page ===', videoLinks.length);
    videoLinks.forEach((h) => console.log(' -', h));

    // Print captured API calls
    await new Promise((r) => setTimeout(r, 500));
    console.log('=== Captured API calls ===', captured.length);
    for (const c of captured) {
      const path = c.url.replace('https://www.tiktok.com', '').split('?')[0];
      console.log(`  ${c.status} len=${c.len} path=${path}`);
    }
  } finally {
    try { await context.close(); } catch {}
  }
})().catch((e) => { console.error(e); process.exit(1); });
