#!/usr/bin/env node
// Try /api/post/item_list with explicit msToken, X-tt-params etc from page cookies.
const path = require('path');
const os = require('os');

const username = process.argv[2] || 'eliasthornemusic';
const userData = path.join(os.homedir(), 'Library/Application Support/fanmetrics');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const { createContext } = require('../electron/tiktok-browser');

(async () => {
  const { context, page } = await createContext(username, userData, { headless: true });
  try {
    await page.goto(`https://www.tiktok.com/@${username}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);

    const secUid = await page.evaluate(() => {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      const d = JSON.parse(el.textContent);
      return d.__DEFAULT_SCOPE__['webapp.user-detail'].userInfo.user.secUid;
    });
    console.log('secUid:', secUid);

    // Try variants
    const variants = [
      // Bare
      `/api/post/item_list/?secUid=${secUid}&cursor=0&count=30&aid=1988&app_name=tiktok_web`,
      // With msToken
      `/api/post/item_list/?secUid=${secUid}&cursor=0&count=30&aid=1988&app_name=tiktok_web&msToken=REPLACE`,
      // webapp endpoint
      `/api/post/item_list/?WebIdLastTime=1&aid=1988&app_language=en&app_name=tiktok_web&browser_language=en-US&browser_name=Mozilla&browser_online=true&browser_platform=MacIntel&count=30&cursor=0&coverFormat=2&device_platform=web_pc&history_len=1&os=mac&region=US&screen_height=900&screen_width=1440&secUid=${secUid}&tz_name=America%2FNew_York`,
    ];

    for (const v of variants) {
      const res = await page.evaluate(async (u) => {
        try {
          const r = await fetch(u, { credentials: 'include' });
          const txt = await r.text();
          return { status: r.status, len: txt.length, head: txt.slice(0, 150) };
        } catch (e) { return { err: e.message }; }
      }, v);
      console.log('---', v.slice(0, 100) + '...');
      console.log(res);
    }

    // Try the mobile m.tiktok.com variant
    const m = await page.evaluate(async () => {
      try {
        const r = await fetch('https://m.tiktok.com/node/share/user/@eliasthornemusic', { credentials: 'include' });
        return { status: r.status, len: (await r.text()).length };
      } catch (e) { return { err: e.message }; }
    });
    console.log('m.tiktok node/share/user:', m);
  } finally {
    try { await context.close(); } catch {}
  }
})().catch(e => { console.error(e); process.exit(1); });
