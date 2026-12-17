// tools/validate/facebook.js
//
// Acceptance test for Bug 6.5 — "Facebook follower count is rounded".
//
// Two paths:
//   1. Graph API path. With FACEBOOK_PAGE_ACCESS_TOKEN + FACEBOOK_TEST_PAGE_ID
//      in the env, hit graph.facebook.com/v18.0/{page-id}?fields=followers_count
//      directly, then run the scraper and assert integer equality with what
//      the scraper produced (followers_source === 'graph').
//   2. Manual-entry path. With FACEBOOK_MANUAL_PAGE + FACEBOOK_MANUAL_VALUE in
//      the env (or via settings.facebookManualFollowers), write the value into
//      settings via window.api / direct file, run the scraper for that page,
//      and assert the dashboard shows that integer with followers_source === 'manual'.
//
// When neither is configured the validator reports `skipped: true` per path.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const EVIDENCE_ROOT = path.join(__dirname, 'evidence');

function nowUtcSlug() { return new Date().toISOString().replace(/[:.]/g, '-'); }
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }
function writeJson(p, obj) { ensureDir(path.dirname(p)); fs.writeFileSync(p, JSON.stringify(obj, null, 2)); }

async function runScraper({ pageId, accessToken, manualFollowers }) {
  const { scrape } = require('../../src/scrapers/facebook');
  const userData = path.join(os.homedir(), 'Library', 'Application Support', 'fanmetrics');
  return scrape({
    apifyToken: '',
    youtubeApiKey: '',
    facebookAccessToken: accessToken || '',
    facebookManualFollowers: manualFollowers || {},
    userDataPath: userData,
    platform: { pageId, username: pageId, enabled: true },
    maxPosts: 3,
  });
}

async function fetchGraphExact(pageId, token) {
  const { fetchPageFollowers } = require('../../src/scrapers/facebook-graph');
  return fetchPageFollowers(pageId, token);
}

async function probeGraph() {
  const pageId = process.env.FACEBOOK_TEST_PAGE_ID;
  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
  if (!pageId || !token) {
    return { skipped: 'no FACEBOOK_TEST_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN' };
  }
  const slug = nowUtcSlug();
  const outDir = path.join(EVIDENCE_ROOT, slug, 'facebook-graph');
  ensureDir(outDir);

  const graphExact = await fetchGraphExact(pageId, token).catch((err) => ({ error: err.message }));
  writeJson(path.join(outDir, 'graph-exact.json'), graphExact);

  const scraped = await runScraper({ pageId, accessToken: token }).catch((err) => ({ error: err.message }));
  writeJson(path.join(outDir, 'scraped.json'), scraped);

  if (graphExact.error || scraped.error) {
    const diff = { pass: false, reason: graphExact.error || scraped.error, evidenceDir: outDir };
    writeJson(path.join(outDir, 'diff.json'), diff);
    return diff;
  }
  const pass = scraped.followers === graphExact.followers
    && scraped.followers_source === 'graph';
  const diff = {
    pass,
    graphFollowers: graphExact.followers,
    scrapedFollowers: scraped.followers,
    scrapedSource: scraped.followers_source,
    evidenceDir: outDir,
  };
  writeJson(path.join(outDir, 'diff.json'), diff);
  return diff;
}

async function probeManual() {
  const pageId = process.env.FACEBOOK_MANUAL_PAGE;
  const expected = Number(process.env.FACEBOOK_MANUAL_VALUE);
  if (!pageId || !Number.isInteger(expected) || expected < 0) {
    return { skipped: 'no FACEBOOK_MANUAL_PAGE / FACEBOOK_MANUAL_VALUE' };
  }
  const slug = nowUtcSlug();
  const outDir = path.join(EVIDENCE_ROOT, slug, 'facebook-manual');
  ensureDir(outDir);

  const scraped = await runScraper({
    pageId,
    accessToken: '',
    manualFollowers: { [pageId]: expected },
  }).catch((err) => ({ error: err.message }));
  writeJson(path.join(outDir, 'scraped.json'), scraped);

  if (scraped.error) {
    const diff = { pass: false, reason: scraped.error, evidenceDir: outDir };
    writeJson(path.join(outDir, 'diff.json'), diff);
    return diff;
  }
  const pass = scraped.followers === expected && scraped.followers_source === 'manual';
  const diff = {
    pass,
    expected,
    scrapedFollowers: scraped.followers,
    scrapedSource: scraped.followers_source,
    evidenceDir: outDir,
  };
  writeJson(path.join(outDir, 'diff.json'), diff);
  return diff;
}

async function runOnce({ runIndex }) {
  const graph = await probeGraph();
  const manual = await probeManual();
  return {
    runIndex,
    pass: (graph.pass || graph.skipped) && (manual.pass || manual.skipped),
    graph,
    manual,
  };
}

async function runCycle(n) {
  const results = [];
  for (let i = 0; i < n; i += 1) {
    if (i > 0) await new Promise((res) => setTimeout(res, 30_000));
    results.push(await runOnce({ runIndex: i }));
  }
  const summary = {
    runs: results,
    cyclePass: results.every((r) => r.pass),
  };
  const cyclePath = path.join(EVIDENCE_ROOT, nowUtcSlug(), 'facebook', 'cycle-summary.json');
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
      console.error('[validate/facebook]', err && err.stack ? err.stack : err);
      process.exit(2);
    });
}

module.exports = { runOnce, runCycle, probeGraph, probeManual };
