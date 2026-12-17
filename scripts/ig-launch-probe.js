#!/usr/bin/env node
// 2026-09-27 optimize-16: renamed from test-ig-launch.js so a bare `node --test` never launches a browser.
/**
 * Standalone launcher test for Instagram browser context.
 * Runs launchPersistentContext + basic profile navigation in a loop so we can
 * reproduce the arm64 Chrome-for-Testing crash and iterate on fixes.
 *
 * Usage:
 *   node scripts/ig-launch-probe.js [username] [iterations]
 */

const path = require('path');
const os = require('os');

const username = process.argv[2] || 'themrsynthman';
const iterations = parseInt(process.argv[3] || '3', 10);
const userData = path.join(os.homedir(), 'Library/Application Support/Fanmetrics');

process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(userData, 'playwright-browsers');

const { createContext } = require('../electron/instagram-browser');

async function onePass(i) {
  const t0 = Date.now();
  let ctxResult;
  try {
    ctxResult = await createContext(username, userData, { headless: true });
  } catch (err) {
    console.error(`[iter ${i}] createContext FAILED: ${err.message}`);
    throw err;
  }
  const { context, page } = ctxResult;
  const t1 = Date.now();
  console.log(`[iter ${i}] context launched in ${t1 - t0}ms`);

  try {
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
    const title = await page.title();
    const t2 = Date.now();
    console.log(`[iter ${i}] loaded profile in ${t2 - t1}ms — title="${title}"`);
    const cookies = await context.cookies('https://www.instagram.com');
    const hasSession = cookies.some(c => c.name === 'sessionid' && c.value);
    console.log(`[iter ${i}] sessionid cookie present: ${hasSession}`);
  } finally {
    try { await context.close(); } catch (_) {}
  }
}

(async () => {
  console.log(`test-ig-launch: user=${username} iterations=${iterations} userData=${userData}`);
  let fails = 0;
  for (let i = 1; i <= iterations; i++) {
    try {
      await onePass(i);
    } catch (err) {
      fails++;
      console.error(`[iter ${i}] FAILED: ${err.message}`);
    }
    await new Promise(r => setTimeout(r, 500));
  }
  console.log(`RESULT: ${iterations - fails}/${iterations} passed`);
  process.exit(fails > 0 ? 1 : 0);
})();
