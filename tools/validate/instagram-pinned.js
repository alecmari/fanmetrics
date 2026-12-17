// tools/validate/instagram-pinned.js
//
// Acceptance test for Bug 6.3 — "pinned Instagram posts pollute recent posts".
//
// Reads `process.env.INSTAGRAM_TEST_USERNAME` (default 'eliasthornemusic').
// Reuses the app's saved IG session blob at
// `~/Library/Application Support/fanmetrics/ig-sessions/<username>/storage.json`
// so the page renders the same way the in-app scraper sees it.
//
// Pass = intersection({scraped recent_posts ids/shortcodes}, {pinned shortcodes
// observed in the browser}) is empty.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const TEST_USERNAME = process.env.INSTAGRAM_TEST_USERNAME || 'eliasthornemusic';
const EVIDENCE_ROOT = path.join(__dirname, 'evidence');

function nowUtcSlug() { return new Date().toISOString().replace(/[:.]/g, '-'); }
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function writeJson(p, obj) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

function igStoragePath() {
  return path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'fanmetrics',
    'ig-sessions',
    'storage.json'
  );
}

async function runScraper(username) {
  const { scrape } = require('../../src/scrapers/instagram');
  const userData = path.join(os.homedir(), 'Library', 'Application Support', 'fanmetrics');
  return scrape({
    apifyToken: '',
    youtubeApiKey: '',
    userDataPath: userData,
    platform: { username, enabled: true },
    maxPosts: 20,
  });
}

async function fetchPinnedShortcodes(username) {
  const { chromium } = require('playwright-core');
  const storagePath = igStoragePath();
  const hasSession = fs.existsSync(storagePath);
  const browser = await chromium.launch({
    headless: false,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  });
  let context;
  try {
    context = await browser.newContext({
      ...(hasSession ? { storageState: storagePath } : {}),
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
      locale: 'en-US',
    });
    const page = await context.newPage();
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(3500);

    // Pinned detection: scan the first ~6 grid tiles for an overlay span
    // whose text is exactly "Pinned" OR an svg[aria-label="Pinned post icon"].
    // Extract the shortcode from the closest anchor href (/p/<sc>/ or /reel/<sc>/).
    const pinnedShortcodes = await page.evaluate(() => {
      const out = [];
      const anchors = Array.from(document.querySelectorAll('article a[href*="/p/"], article a[href*="/reel/"]')).slice(0, 12);
      for (const a of anchors) {
        const pinnedSpan = Array.from(a.querySelectorAll('span'))
          .find((s) => (s.textContent || '').trim() === 'Pinned');
        const pinnedSvg = a.querySelector('svg[aria-label*="Pinned" i]');
        if (!pinnedSpan && !pinnedSvg) continue;
        const href = a.getAttribute('href') || '';
        const m = href.match(/\/(?:p|reel)\/([^/]+)/);
        if (m) out.push(m[1]);
      }
      return out;
    });

    const screenshot = await page.screenshot({ fullPage: true });
    return { pinnedShortcodes, hasSession, screenshot };
  } finally {
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

async function runOnce({ runIndex }) {
  const slug = nowUtcSlug();
  const outDir = path.join(EVIDENCE_ROOT, slug, 'instagram-pinned');
  ensureDir(outDir);

  let scraped = null;
  let scrapeError = null;
  try {
    scraped = await runScraper(TEST_USERNAME);
  } catch (err) {
    scrapeError = err.message;
  }
  const scrapedIds = (scraped?.recent_posts || []).map((p) => String(p.id || p.shortcode || ''));
  writeJson(path.join(outDir, 'scraped.json'), { ids: scrapedIds, error: scrapeError });

  let observed = null;
  let observeError = null;
  try {
    observed = await fetchPinnedShortcodes(TEST_USERNAME);
    if (observed?.screenshot) {
      fs.writeFileSync(path.join(outDir, 'page.png'), observed.screenshot);
    }
  } catch (err) {
    observeError = err.message;
  }
  const pinned = (observed?.pinnedShortcodes || []).map(String);
  writeJson(path.join(outDir, 'observed.json'), {
    pinnedShortcodes: pinned,
    hasSession: !!observed?.hasSession,
    error: observeError,
  });

  const scrapedSet = new Set(scrapedIds);
  const intersection = pinned.filter((id) => scrapedSet.has(id));
  const pass = !scrapeError && !observeError && intersection.length === 0;
  const diff = {
    runIndex,
    pass,
    scrapedCount: scrapedIds.length,
    pinnedCount: pinned.length,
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
  const cyclePath = path.join(EVIDENCE_ROOT, nowUtcSlug(), 'instagram-pinned', 'cycle-summary.json');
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
      console.error('[validate/instagram-pinned]', err && err.stack ? err.stack : err);
      process.exit(2);
    });
}

module.exports = { runOnce, runCycle };
