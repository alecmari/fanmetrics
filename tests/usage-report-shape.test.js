'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-report-'));

// Stub electron.app so usage-tracker can resolve a userData path.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Stub apify-client to avoid real network calls.
require.cache[require.resolve('apify-client')] = {
  id: require.resolve('apify-client'),
  filename: require.resolve('apify-client'),
  loaded: true,
  exports: {
    ApifyClient: class { user() { throw new Error('stub'); } },
  },
};

const usage = require('../electron/usage-tracker');

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function writeLog(entries) {
  fs.writeFileSync(
    path.join(TEST_BASE, 'usage-log.json'),
    JSON.stringify({ entries, monthlyResets: [] }),
  );
}

test('summarizeUsageLog folds entries per platform', () => {
  const now = Date.now();
  const entries = [
    { timestamp: new Date(now - 1000).toISOString(),           platform: 'instagram', status: 'success',   estimatedCostUsd: 0,    itemsScraped: 20 },
    { timestamp: new Date(now - 3600 * 1000).toISOString(),    platform: 'instagram', status: 'failed',    estimatedCostUsd: 0,    itemsScraped: 0 },
    { timestamp: new Date(now - 2 * 86400 * 1000).toISOString(), platform: 'spotify',  status: 'success', estimatedCostUsd: 0.01, itemsScraped: 100 },
    { timestamp: new Date(now - 9 * 86400 * 1000).toISOString(), platform: 'youtube',  status: 'success', estimatedCostUsd: 0,    itemsScraped: 10 },
    { timestamp: new Date(now - 500).toISOString(),            platform: 'instagram_2', status: 'cancelled', estimatedCostUsd: 0, itemsScraped: 0 },
  ];

  const out = usage.summarizeUsageLog(entries);

  assert.equal(out.totals.totalRuns, 5);
  assert.equal(out.totals.successRuns, 3);
  assert.equal(out.totals.failedRuns, 1);
  assert.equal(out.totals.cancelledRuns, 1);
  assert.equal(out.totals.runs24h, 3, 'within 24h: 2 instagram + 1 instagram_2');
  assert.equal(out.totals.runs7d, 4, 'within 7d: all except the 9-day-old youtube');
  assert.ok(out.totals.lastActivityAt, 'has a lastActivityAt');

  const ig = out.platforms.find((p) => p.platform === 'instagram');
  assert.ok(ig, 'instagram present');
  // instagram_2 folds into instagram via base-platform normalization.
  assert.equal(ig.totalRuns, 3);
  assert.equal(ig.successRuns, 1);
  assert.equal(ig.failedRuns, 1);
  assert.equal(ig.cancelledRuns, 1);

  const sp = out.platforms.find((p) => p.platform === 'spotify');
  assert.equal(sp.estimatedCostUsd, 0.01);
});

test('getFullUsageReport returns explicit named sections, never ambiguous bag', async () => {
  writeLog([
    { timestamp: new Date().toISOString(), platform: 'youtube',  status: 'success', estimatedCostUsd: 0, itemsScraped: 5 },
    { timestamp: new Date().toISOString(), platform: 'facebook', status: 'failed',  estimatedCostUsd: 0, itemsScraped: 0 },
  ]);

  const report = await usage.getFullUsageReport('', [
    { platforms: { youtube: { enabled: true } } },
    { platforms: { spotify: { enabled: true } } },
  ]);

  // Explicit keys, no "localLog" / "recentHistory" being mistaken for platform cards.
  assert.ok(report.generatedAt, 'generatedAt present');
  assert.equal(typeof report.apify, 'object');
  assert.equal(report.apify.configured, false, 'no token -> not configured');
  assert.equal(report.apify.ok, false);
  assert.equal(report.apify.snapshot, null);
  assert.match(report.apify.error || '', /token/i);

  assert.equal(typeof report.youtube, 'object');
  assert.equal(report.youtube.configured, true, 'detects enabled youtube platform');
  assert.ok(report.youtube.quota, 'quota object present');
  assert.ok('used' in report.youtube.quota);
  assert.ok('scrapesToday' in report.youtube.quota);

  assert.ok(report.runSummary, 'runSummary present');
  assert.ok(Array.isArray(report.runSummary.platforms));
  assert.equal(report.runSummary.totals.totalRuns, 2);

  assert.ok(report.costEstimate);
  assert.ok('perRun' in report.costEstimate);

  assert.ok(Array.isArray(report.recentHistory));
  assert.equal(report.recentHistory.length, 2);

  // Regression guard: keys the old broken renderer would render as fake
  // provider cards must not be top-level "object bag" platforms.
  // The renderer is expected to read explicit sections, not iterate keys.
  const explicitKeys = new Set(['generatedAt', 'apify', 'youtube', 'costEstimate', 'runSummary', 'recentHistory']);
  for (const k of Object.keys(report)) {
    assert.ok(explicitKeys.has(k), `unexpected top-level key "${k}"`);
  }
});

test('report persists across "process restarts" via usage-log.json', async () => {
  writeLog([
    { timestamp: new Date().toISOString(), platform: 'tiktok', status: 'success', estimatedCostUsd: 0, itemsScraped: 42 },
  ]);
  const first = await usage.getFullUsageReport('', [], { skipApify: true });
  assert.equal(first.runSummary.totals.totalRuns, 1);

  // Simulate restart by just invalidating the cached module.
  delete require.cache[require.resolve('../electron/usage-tracker')];
  const fresh = require('../electron/usage-tracker');
  const second = await fresh.getFullUsageReport('', [], { skipApify: true });
  assert.equal(second.runSummary.totals.totalRuns, 1, 'history survives restart');
  assert.equal(second.runSummary.platforms[0].platform, 'tiktok');
});
