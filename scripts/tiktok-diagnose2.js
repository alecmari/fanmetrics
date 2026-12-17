#!/usr/bin/env node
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
    const data = await page.evaluate(() => {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (!el) return null;
      try {
        const d = JSON.parse(el.textContent);
        const scope = d.__DEFAULT_SCOPE__ || {};
        return {
          seoAbtest: scope['seo.abtest'],
          userDetail: scope['webapp.user-detail'],
        };
      } catch { return null; }
    });
    console.log('seoAbtest:', JSON.stringify(data.seoAbtest, null, 2));
    console.log('userDetail.userInfo.user keys:', Object.keys((data.userDetail?.userInfo?.user) || {}));
    console.log('userDetail.userInfo.stats:', data.userDetail?.userInfo?.stats);
    console.log('userDetail.userInfo.user.secUid:', data.userDetail?.userInfo?.user?.secUid);
  } finally {
    try { await context.close(); } catch {}
  }
})().catch(e => { console.error(e); process.exit(1); });
