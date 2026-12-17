#!/usr/bin/env node
// Connect to the running Electron's CDP endpoint via Playwright.
// Usage: node scripts/cdp-probe.js '<expression>'
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const contexts = browser.contexts();
  let page = null;
  for (const ctx of contexts) {
    for (const p of ctx.pages()) {
      if (!p.url().startsWith('devtools://')) { page = p; break; }
    }
    if (page) break;
  }
  if (!page) { console.error('no page'); process.exit(1); }
  const expr = process.argv[2] || 'location.href';
  const result = await page.evaluate(`(() => { try { return (${expr}); } catch (e) { return { __err: String(e) }; } })()`);
  console.log(JSON.stringify(result, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
