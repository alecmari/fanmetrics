// PERF-152 (2): apify-client is NOT required here.
//
// This module is reached at boot through the scraper graph, but the ONLY thing
// in it that needs the Apify SDK is fetchApifyUsage — a call that happens when
// someone opens the usage report with a token configured, and never on a
// viewer boot. Requiring the SDK at top of file made every launch pay for
// parsing a network client it would not use. It is required inside that one
// function instead; Node caches it, so a second usage-report fetch is a cache
// hit and the behaviour of the call itself is unchanged.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { atomicWriteSync } = require('./atomic-write');
const { withLock } = require('./file-lock');
const { getBasePlatform } = require('../src/shared/platforms');

const usageLogPath = path.join(app.getPath('userData'), 'usage-log.json');

// ============================================
// Local Usage Log — append-only history
// ============================================

function loadUsageLog() {
  try {
    if (fs.existsSync(usageLogPath)) {
      return JSON.parse(fs.readFileSync(usageLogPath, 'utf8'));
    }
  } catch (e) {
    const log = require('electron-log');
    log.error('[usage-tracker] Failed to parse usage log:', e.message);
    try { fs.copyFileSync(usageLogPath, `${usageLogPath}.bak-${Date.now()}`); }
    catch (backupErr) { log.warn('[usage-tracker] backup of corrupt usage log failed:', backupErr.message); }
  }
  return { entries: [], monthlyResets: [] };
}

function saveUsageLog(log) {
  atomicWriteSync(usageLogPath, JSON.stringify(log, null, 2));
}

const MAX_LOG_ENTRIES = 5000;

async function logScrapeRun(entry) {
  // Tombstone gate: if the account was just deleted, drop the log entry.
  // accountId is optional for backward compatibility — when absent we skip the
  // check (can't look up a tombstone without an id).
  if (entry && entry.accountId) {
    try {
      const { isTombstoned } = require('./store');
      if (isTombstoned(entry.accountId)) {
        return null;
      }
    } catch (_) {
      // store.js not loadable in this context — degrade to logging.
    }
  }
  return withLock(usageLogPath, () => {
    const log = loadUsageLog();
    log.entries.push({
      timestamp: new Date().toISOString(),
      accountId: entry.accountId || null,
      accountName: entry.accountName || 'unknown',
      platform: entry.platform || 'unknown',
      status: entry.status || 'unknown',
      actorId: entry.actorId || '',
      durationMs: entry.durationMs || 0,
      estimatedCostUsd: entry.estimatedCostUsd || 0,
      itemsScraped: entry.itemsScraped || 0,
      runId: entry.runId || null,
    });
    if (log.entries.length > MAX_LOG_ENTRIES) {
      log.entries = log.entries.slice(-MAX_LOG_ENTRIES);
    }
    saveUsageLog(log);
    return log;
  });
}

// ============================================
// Apify API — real usage data
// ============================================

async function fetchApifyUsage(apifyToken) {
  if (!apifyToken) {
    return { error: 'No Apify token configured' };
  }

  const { ApifyClient } = require('apify-client'); // PERF-152: lazy — see header
  const client = new ApifyClient({ token: apifyToken });

  try {
    // Fetch limits (includes current usage + plan caps)
    const limits = await client.user('me').limits();

    // Fetch monthly usage breakdown
    const monthly = await client.user('me').monthlyUsage();

    // Fetch account info for plan details
    const user = await client.user('me').get();

    const planLimit = limits.limits?.maxMonthlyUsageUsd || 5.0;
    const currentUsage = limits.current?.monthlyUsageUsd || 0;
    const usagePercent = planLimit > 0 ? Math.round((currentUsage / planLimit) * 100) : 0;

    // Daily breakdown for the chart/history
    const dailyUsage = (monthly.dailyServiceUsages || []).map(day => ({
      date: day.date,
      costUsd: day.totalUsageCreditsUsd || 0,
    }));

    // Cycle info
    const cycleStart = monthly.usageCycle?.startAt || null;
    const cycleEnd = monthly.usageCycle?.endAt || null;

    // Days remaining in cycle
    let daysRemaining = 0;
    if (cycleEnd) {
      const endDate = new Date(cycleEnd);
      const now = new Date();
      daysRemaining = Math.max(0, Math.ceil((endDate - now) / (1000 * 60 * 60 * 24)));
    }

    // Compute units
    const computeUnitsUsed = limits.current?.monthlyActorComputeUnits || 0;
    const computeUnitsLimit = limits.limits?.maxMonthlyActorComputeUnits || 0;

    return {
      success: true,
      plan: {
        name: user.plan?.id || 'free',
        isPaying: user.isPaying || false,
      },
      usage: {
        currentUsd: Math.round(currentUsage * 10000) / 10000,
        limitUsd: planLimit,
        percent: usagePercent,
        remainingUsd: Math.round((planLimit - currentUsage) * 10000) / 10000,
      },
      compute: {
        used: Math.round(computeUnitsUsed * 1000) / 1000,
        limit: computeUnitsLimit,
      },
      cycle: {
        start: cycleStart,
        end: cycleEnd,
        daysRemaining,
      },
      daily: dailyUsage,
      totalAfterDiscount: monthly.totalUsageCreditsUsdAfterVolumeDiscount || 0,
      fetchedAt: new Date().toISOString(),
    };
  } catch (e) {
    return {
      error: e.message || 'Failed to fetch Apify usage',
      success: false,
    };
  }
}

// ============================================
// YouTube Quota Tracking (estimated)
// ============================================

function getYouTubeQuotaEstimate() {
  const log = loadUsageLog();
  const today = new Date().toISOString().split('T')[0];

  // Count YouTube scrapes today
  const todayYouTube = log.entries.filter(
    e => getBasePlatform(e.platform) === 'youtube' && e.timestamp.startsWith(today) && e.status === 'success'
  ).length;

  // Each YouTube scrape uses ~202 quota units (1 channels.list + 100 search.list + 1 videos.list + ~100 commentThreads)
  const unitsPerScrape = 202;
  const dailyLimit = 10000;
  const used = todayYouTube * unitsPerScrape;

  return {
    used,
    limit: dailyLimit,
    percent: Math.round((used / dailyLimit) * 100),
    remaining: dailyLimit - used,
    scrapesToday: todayYouTube,
  };
}

// ============================================
// Cost Estimator
// ============================================

// Real costs per platform scrape (measured from actual Apify runs)
// Instagram uses browser-based scraping (no Apify), so cost is 0
const COST_ESTIMATES = {
  instagram: { total: 0 },
  tiktok: { total: 0 },
  youtube: { total: 0 },
  facebook: { total: 0 },
  twitter: { total: 0.01 },
  spotify: { total: 0.010 },
  soundcloud: { total: 0.005 },
  bluesky: { total: 0.003 },
};

function estimateMonthlyCost(accounts) {
  let perRun = 0;
  for (const account of accounts) {
    for (const [platform, config] of Object.entries(account.platforms || {})) {
      const base = getBasePlatform(platform);
      if (config.enabled && COST_ESTIMATES[base]) {
        perRun += COST_ESTIMATES[base].total;
      }
    }
  }

  return {
    perRun: Math.round(perRun * 10000) / 10000,
    daily: Math.round(perRun * 10000) / 10000, // assuming 1 run/day
    monthly: Math.round(perRun * 30 * 10000) / 10000,
    runsBeforeLimit: perRun > 0 ? Math.floor(5.0 / perRun) : Infinity,
  };
}

// ============================================
// Persistent local usage summary (from usage-log.json)
// ============================================

// Fold the append-only log into per-platform counters the UI can render
// without doing ad-hoc aggregation on the renderer side. `entries` is
// expected to be the raw log slice — we don't read it back from disk here so
// the summary stays deterministic for tests.
function summarizeUsageLog(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const byPlatform = {};

  const now = Date.now();
  const H24 = 24 * 3600 * 1000;
  const D7  = 7  * 24 * 3600 * 1000;

  let totalRuns = 0;
  let totalEstimatedCost = 0;
  let totalItems = 0;
  let successCount = 0;
  let failCount = 0;
  let cancelCount = 0;
  let runs24h = 0;
  let runs7d = 0;
  let lastActivityAt = null;

  for (const raw of list) {
    const entry = raw || {};
    const base = getBasePlatform(entry.platform || '') || 'unknown';
    const ts = entry.timestamp ? Date.parse(entry.timestamp) : NaN;
    const cost = Number(entry.estimatedCostUsd) || 0;
    const items = Number(entry.itemsScraped) || 0;
    const status = entry.status || 'unknown';

    totalRuns++;
    totalEstimatedCost += cost;
    totalItems += items;
    if (status === 'success') successCount++;
    else if (status === 'failed' || status === 'error') failCount++;
    else if (status === 'cancelled' || status === 'canceled') cancelCount++;

    if (Number.isFinite(ts)) {
      if (!lastActivityAt || ts > Date.parse(lastActivityAt)) {
        lastActivityAt = new Date(ts).toISOString();
      }
      if (now - ts <= H24) runs24h++;
      if (now - ts <= D7)  runs7d++;
    }

    let row = byPlatform[base];
    if (!row) {
      row = byPlatform[base] = {
        platform: base,
        totalRuns: 0,
        successRuns: 0,
        failedRuns: 0,
        cancelledRuns: 0,
        otherRuns: 0,
        itemsScraped: 0,
        estimatedCostUsd: 0,
        runs24h: 0,
        runs7d: 0,
        lastRunAt: null,
        lastStatus: null,
      };
    }
    row.totalRuns++;
    if (status === 'success') row.successRuns++;
    else if (status === 'failed' || status === 'error') row.failedRuns++;
    else if (status === 'cancelled' || status === 'canceled') row.cancelledRuns++;
    else row.otherRuns++;
    row.itemsScraped += items;
    row.estimatedCostUsd += cost;
    if (Number.isFinite(ts)) {
      if (now - ts <= H24) row.runs24h++;
      if (now - ts <= D7)  row.runs7d++;
      if (!row.lastRunAt || ts > Date.parse(row.lastRunAt)) {
        row.lastRunAt = new Date(ts).toISOString();
        row.lastStatus = status;
      }
    }
  }

  const platforms = Object.values(byPlatform)
    .map((row) => ({
      ...row,
      estimatedCostUsd: Math.round(row.estimatedCostUsd * 10000) / 10000,
    }))
    .sort((a, b) => b.totalRuns - a.totalRuns || a.platform.localeCompare(b.platform));

  return {
    totals: {
      totalRuns,
      successRuns: successCount,
      failedRuns: failCount,
      cancelledRuns: cancelCount,
      itemsScraped: totalItems,
      estimatedCostUsd: Math.round(totalEstimatedCost * 10000) / 10000,
      runs24h,
      runs7d,
      lastActivityAt,
    },
    platforms,
  };
}

// ============================================
// Combined overview — explicit schema
// ============================================
//
// Returned shape (stable, renderer-friendly):
//
// {
//   generatedAt: ISO,
//   apify: {
//     configured: boolean,
//     ok: boolean,
//     error: string | null,
//     snapshot: {                   // present iff ok === true
//       plan: { name, isPaying },
//       usage: { currentUsd, limitUsd, percent, remainingUsd },
//       compute: { used, limit },
//       cycle: { start, end, daysRemaining },
//       daily: [{ date, costUsd }],
//       fetchedAt,
//     } | null,
//   },
//   youtube: {
//     configured: boolean,
//     quota: { used, limit, percent, remaining, scrapesToday, unitsPerScrape },
//   },
//   costEstimate: { perRun, daily, monthly, runsBeforeLimit },
//   runSummary: {                   // from persistent usage-log.json
//     totals: { totalRuns, successRuns, failedRuns, cancelledRuns, itemsScraped,
//               estimatedCostUsd, runs24h, runs7d, lastActivityAt },
//     platforms: [{ platform, totalRuns, successRuns, failedRuns, cancelledRuns,
//                   otherRuns, itemsScraped, estimatedCostUsd, runs24h, runs7d,
//                   lastRunAt, lastStatus }]
//   },
//   recentHistory: [ logEntry, ... ],   // newest first, last 50
// }
async function getFullUsageReport(apifyToken, accounts, { skipApify = false } = {}) {
  const localLog = loadUsageLog();
  const apifyResult = skipApify || !apifyToken
    ? null
    : await fetchApifyUsage(apifyToken);

  const youtubeConfigured = Boolean(accounts && accounts.some((a) => {
    const p = a && a.platforms;
    if (!p) return false;
    for (const key of Object.keys(p)) {
      if (getBasePlatform(key) === 'youtube' && p[key] && p[key].enabled) return true;
    }
    return false;
  }));

  const youtubeQuota = getYouTubeQuotaEstimate();

  const apifyBlock = !apifyToken
    ? { configured: false, ok: false, error: 'No Apify token configured', snapshot: null }
    : apifyResult && apifyResult.success
      ? {
          configured: true,
          ok: true,
          error: null,
          snapshot: {
            plan: apifyResult.plan,
            usage: apifyResult.usage,
            compute: apifyResult.compute,
            cycle: apifyResult.cycle,
            daily: apifyResult.daily,
            fetchedAt: apifyResult.fetchedAt,
          },
        }
      : {
          configured: true,
          ok: false,
          error: (apifyResult && apifyResult.error) || 'Unknown Apify error',
          snapshot: null,
        };

  const costEstimate = estimateMonthlyCost(accounts || []);
  const runSummary = summarizeUsageLog(localLog.entries || []);
  const recentHistory = (localLog.entries || []).slice(-50).reverse();

  return {
    generatedAt: new Date().toISOString(),
    apify: apifyBlock,
    youtube: {
      configured: youtubeConfigured,
      quota: {
        used: youtubeQuota.used,
        limit: youtubeQuota.limit,
        percent: youtubeQuota.percent,
        remaining: youtubeQuota.remaining,
        scrapesToday: youtubeQuota.scrapesToday,
        unitsPerScrape: 202,
      },
    },
    costEstimate,
    runSummary,
    recentHistory,
  };
}

module.exports = {
  logScrapeRun,
  fetchApifyUsage,
  getYouTubeQuotaEstimate,
  estimateMonthlyCost,
  summarizeUsageLog,
  getFullUsageReport,
  loadUsageLog,
  COST_ESTIMATES,
};
