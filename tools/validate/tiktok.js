// tools/validate/tiktok.js
//
// Acceptance test for Bug 6.1 — "TikTok follower count is rounded".
//
// Reads:
//   - process.env.TIKTOK_TEST_USERNAME (default: 'eliasthornemusic')
// Writes evidence to:
//   tools/validate/evidence/<iso-utc>/tiktok/
//     page.png        — full-page screenshot of the public profile
//     scraped.json    — scraper's output {followers, followers_source, ...}
//     observed.json   — { displayedLabel, displayedInt, ariaLabels }
//     diff.json       — { drift, withinTolerance, trailingZeroSuspicious, pass }
//
// Pass rules per goal section 6.1:
//   1. |scraped - parse_displayed(displayed)| / displayed < 0.01 (within 1%)
//   2. Over 3 consecutive runs, at most 1 may end in two or more trailing zeros
//      AND that one cannot equal parse_displayed(displayed) exactly (which
//      would mean the scraper IS reading the rounded display value).
//
// The script supports two modes:
//   --probe       Run the scraper + browser check once; write a single
//                 evidence directory; return non-zero if drift > 1%.
//   --cycle 3     Run three back-to-back probes (60s apart) and emit a
//                 cycle-level summary. This is what the validator runs.
//
// This script is the live-platform half of the bug fix; the unit-test half
// is tests/tiktok-profile-rounding.test.js.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const { parseDisplayed, trailingZeroCount, relativeDrift } =
  require('./parse-displayed');

const TEST_USERNAME = process.env.TIKTOK_TEST_USERNAME || 'eliasthornemusic';
const EVIDENCE_ROOT = path.join(__dirname, 'evidence');
const TOLERANCE = 0.01; // 1%

function nowUtcSlug() {
  return new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .replace('Z', 'Z');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(filePath, obj) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2));
}

async function runScraperOnce(username) {
  // The scraper is a TikTok module that drives a Playwright session via
  // electron/tiktok-browser. Importing it lazily so the bare `node` runtime
  // doesn't try to resolve electron in non-electron CI contexts.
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

async function fetchDisplayed(username) {
  // playwright-core is in the project dep tree; chromium executable is
  // managed by electron/browser-launch.js / ensureChromium in the app, but
  // here we look it up via chromium.executablePath() the same way
  // facebook.js's anonymous context does.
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
    await page.waitForTimeout(3000);
    // Primary: the `[data-e2e="followers-count"]` element. Fallback: any
    // strong / span carrying a "K"/"M" digit pattern next to the word
    // "Followers".
    const displayed = await page.evaluate(() => {
      const out = { displayedLabel: null, ariaLabels: [] };
      const direct = document.querySelector('strong[data-e2e="followers-count"], [data-e2e="followers-count"]');
      if (direct) out.displayedLabel = direct.textContent.trim();
      const aria = Array.from(document.querySelectorAll('[aria-label]'))
        .map((el) => el.getAttribute('aria-label') || '')
        .filter((s) => /follow/i.test(s))
        .slice(0, 10);
      out.ariaLabels = aria;
      return out;
    });
    return { ...displayed, screenshot: await page.screenshot({ fullPage: true }) };
  } finally {
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

function classifyOne(scraped, displayedInt) {
  const drift = relativeDrift(scraped, displayedInt);
  const withinTolerance = drift < TOLERANCE;
  const tz = trailingZeroCount(scraped);
  const trailingZeroSuspicious = tz >= 2;
  const equalsDisplayedExactly = scraped === displayedInt;
  return { drift, withinTolerance, trailingZeroSuspicious, equalsDisplayedExactly, trailingZeros: tz };
}

async function runOnce({ runIndex }) {
  const slug = nowUtcSlug();
  const outDir = path.join(EVIDENCE_ROOT, slug, 'tiktok');
  ensureDir(outDir);

  let scraped = null;
  let scrapeError = null;
  try {
    scraped = await runScraperOnce(TEST_USERNAME);
  } catch (err) {
    scrapeError = err.message;
  }
  writeJson(path.join(outDir, 'scraped.json'), scraped || { error: scrapeError });

  let observed = null;
  let observeError = null;
  try {
    observed = await fetchDisplayed(TEST_USERNAME);
    if (observed && observed.screenshot) {
      fs.writeFileSync(path.join(outDir, 'page.png'), observed.screenshot);
    }
  } catch (err) {
    observeError = err.message;
  }
  const observedJson = observed
    ? { displayedLabel: observed.displayedLabel, ariaLabels: observed.ariaLabels }
    : { error: observeError };
  writeJson(path.join(outDir, 'observed.json'), observedJson);

  if (!scraped || !observed || observed.displayedLabel == null) {
    const diff = {
      runIndex,
      pass: false,
      reason: scrapeError || observeError || 'missing displayed label',
    };
    writeJson(path.join(outDir, 'diff.json'), diff);
    return diff;
  }

  const displayedInt = parseDisplayed(observed.displayedLabel);
  if (displayedInt == null) {
    const diff = {
      runIndex,
      pass: false,
      reason: `could not parse displayed label "${observed.displayedLabel}"`,
    };
    writeJson(path.join(outDir, 'diff.json'), diff);
    return diff;
  }

  const stats = classifyOne(scraped.followers, displayedInt);
  const diff = {
    runIndex,
    scrapedFollowers: scraped.followers,
    followersSource: scraped.followers_source || null,
    displayedLabel: observed.displayedLabel,
    displayedInt,
    ...stats,
    // Per-run pass means "within tolerance AND not exactly equal to displayed
    // unless source is labelled exact". An exact-source result that equals
    // the displayed value is fine (the page rounded a real integer back to
    // itself by coincidence). A rounded-source result that equals displayed
    // is a clear regression — the scraper read the rounded value.
    pass:
      stats.withinTolerance &&
      !(stats.equalsDisplayedExactly && scraped.followers_source !== 'exact'),
    evidenceDir: outDir,
  };
  writeJson(path.join(outDir, 'diff.json'), diff);
  return diff;
}

async function runCycle(n) {
  const results = [];
  for (let i = 0; i < n; i += 1) {
    // 60 s spacing between runs to avoid TikTok rate-limit + so the page can
    // tick its own internal numbers (catches scraper-caches-displayed bugs).
    if (i > 0) await new Promise((res) => setTimeout(res, 60_000));
    results.push(await runOnce({ runIndex: i }));
  }
  const trailingZeroCount_ = results.filter((r) => r.trailingZeroSuspicious).length;
  const allWithinTolerance = results.every((r) => r.withinTolerance);
  const cyclePass =
    allWithinTolerance &&
    trailingZeroCount_ <= 1 &&
    !results.some(
      (r) => r.equalsDisplayedExactly && r.followersSource !== 'exact'
    );
  const summary = {
    username: TEST_USERNAME,
    runs: results,
    cyclePass,
    allWithinTolerance,
    trailingZeroSuspiciousCount: trailingZeroCount_,
  };
  const cycleSlug = nowUtcSlug();
  const summaryPath = path.join(
    EVIDENCE_ROOT,
    cycleSlug,
    'tiktok',
    'cycle-summary.json'
  );
  writeJson(summaryPath, summary);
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
      console.error('[validate/tiktok]', err && err.stack ? err.stack : err);
      process.exit(2);
    });
}

module.exports = { runOnce, runCycle, classifyOne };
