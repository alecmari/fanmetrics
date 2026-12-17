// tools/validate/tiktok-pinned.js
//
// Acceptance test for Bug 6.2 — "pinned TikTok videos pollute recent posts".
//
// Pass = intersection({scraped recent_posts ids}, {pinned ids observed in the
// browser}) is empty.
//
// Evidence layout: tools/validate/evidence/<iso>/tiktok-pinned/
//   page.png        — full-page screenshot showing pin indicators
//   scraped.json    — {ids: [...recent_posts ids]}
//   observed.json   — {pinnedIds: [...]}
//   diff.json       — {intersection: [...], pass: bool}
//
// Pin detection in DOM: an element matching [data-e2e*="pinned" i], or an
// SVG accessible name containing "Pinned", inside a post grid tile.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const TEST_USERNAME = process.env.TIKTOK_TEST_USERNAME || 'eliasthornemusic';
const EVIDENCE_ROOT = path.join(__dirname, 'evidence');

function nowUtcSlug() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function writeJson(p, obj) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

async function runScraper(username) {
  const { scrape } = require('../../src/scrapers/tiktok');
  const userData = path.join(os.homedir(), 'Library', 'Application Support', 'fanmetrics');
  return scrape({
    apifyToken: '',
    youtubeApiKey: '',
    userDataPath: userData,
    platform: { username, enabled: true },
    maxPosts: 20,
  });
}

async function fetchPinnedIds(username) {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({
    headless: false,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  });
  let context;
  try {
    context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
      locale: 'en-US',
    });
    const page = await context.newPage();
    await page.goto(`https://www.tiktok.com/@${username}?lang=en`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(3500);

    const pinnedIds = await page.$$eval('[data-e2e="user-post-item"]', (items) => {
      const out = [];
      for (const item of items) {
        const hasPinChip =
          !!item.querySelector('[data-e2e*="pinned" i]') ||
          !!item.querySelector('[aria-label*="Pinned" i]') ||
          !!item.querySelector('[class*="pin" i] svg');
        if (!hasPinChip) continue;
        const anchor = item.querySelector('a[href*="/video/"]');
        if (!anchor) continue;
        const href = anchor.getAttribute('href') || '';
        const m = href.match(/\/video\/(\d+)/);
        if (m) out.push(m[1]);
      }
      return out;
    });

    const screenshot = await page.screenshot({ fullPage: true });
    return { pinnedIds, screenshot };
  } finally {
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

async function runOnce({ runIndex }) {
  const slug = nowUtcSlug();
  const outDir = path.join(EVIDENCE_ROOT, slug, 'tiktok-pinned');
  ensureDir(outDir);

  let scraped = null;
  let scrapeError = null;
  try {
    scraped = await runScraper(TEST_USERNAME);
  } catch (err) {
    scrapeError = err.message;
  }
  const scrapedIds = scraped?.recent_posts?.map((p) => String(p.id)) || [];
  writeJson(path.join(outDir, 'scraped.json'), { ids: scrapedIds, error: scrapeError });

  let observed = null;
  let observeError = null;
  try {
    observed = await fetchPinnedIds(TEST_USERNAME);
    if (observed?.screenshot) {
      fs.writeFileSync(path.join(outDir, 'page.png'), observed.screenshot);
    }
  } catch (err) {
    observeError = err.message;
  }
  const pinnedIds = (observed?.pinnedIds || []).map(String);
  writeJson(path.join(outDir, 'observed.json'), { pinnedIds, error: observeError });

  const scrapedSet = new Set(scrapedIds);
  const intersection = pinnedIds.filter((id) => scrapedSet.has(id));
  const pass = !scrapeError && !observeError && intersection.length === 0;
  const diff = {
    runIndex,
    pass,
    scrapedCount: scrapedIds.length,
    pinnedCount: pinnedIds.length,
    intersection,
    reason: scrapeError || observeError || null,
    evidenceDir: outDir,
  };
  writeJson(path.join(outDir, 'diff.json'), diff);
  return diff;
}

async function runCycle(n) {
  const results = [];
  for (let i = 0; i < n; i += 1) {
    if (i > 0) await new Promise((res) => setTimeout(res, 30_000));
    results.push(await runOnce({ runIndex: i }));
  }
  const summary = {
    username: TEST_USERNAME,
    runs: results,
    cyclePass: results.every((r) => r.pass),
  };
  const cyclePath = path.join(EVIDENCE_ROOT, nowUtcSlug(), 'tiktok-pinned', 'cycle-summary.json');
  writeJson(cyclePath, summary);
  return summary;
}

if (require.main === module) {
  const arg = process.argv[2] || '--probe';
  const cycleArg = process.argv.indexOf('--cycle');
  const n = cycleArg >= 0 ? Number(process.argv[cycleArg + 1] || '3') : 1;
  (arg === '--cycle' ? runCycle(n) : runOnce({ runIndex: 0 }))
    .then((res) => {
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(res, null, 2));
      const ok = arg === '--cycle' ? res.cyclePass : res.pass;
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error('[validate/tiktok-pinned]', err && err.stack ? err.stack : err);
      process.exit(2);
    });
}

module.exports = { runOnce, runCycle };
