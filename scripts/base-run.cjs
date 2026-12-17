#!/usr/bin/env node
'use strict';
/* eslint-env node */

/*
 * Standalone Fanmetrics scraper harness.
 *
 * Launch (Electron runs as Node; the shim below maps app.getPath('userData')
 * to the selected live profile without launching the app UI):
 *
 *   SA_ENABLE_COLLECTION=1 ELECTRON_RUN_AS_NODE=1 \
 *     SA_USER_DATA_DIR="$HOME/Library/Application Support/fanmetrics" \
 *     ./node_modules/.bin/electron scripts/base-run.cjs --account all --platform all --commit --out ./base-run-reports
 *
 * `--commit` is required before this harness invokes the normal scraper runner
 * or changes the profile. A dry run only writes its report beneath --out.
 * Do not run it while Fanmetrics is using the same profile.
 *
 * The shim deliberately exposes safeStorage as unavailable, so a connector
 * whose only credential is encrypted in secrets.enc fails closed and is shown
 * as FAILED. Browser-session scrapers use their existing session files.
 *
 * This deliberately calls electron/scraper-runner's public runScraper entry
 * point rather than duplicating its dispatch or persistence logic. That is the
 * one normal path which applies the collection and ToS guards, uses the
 * computed src/scrapers/<base>.js path, chases comments, writes snapshots and
 * history, merges post-index metrics, and runs all SQLite ingest projections.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PROFILE = path.join(os.homedir(), 'Library', 'Application Support', 'fanmetrics');
const DEFAULT_OUT = path.join(REPO_ROOT, 'base-run-reports');

function usage() {
  return [
    'Usage: electron scripts/base-run.cjs [options]',
    '',
    '  --account <id|all>       Account to run (default: all)',
    '  --platform <key|all>     Concrete platform key or base platform (default: all)',
    '  --dry-run                Plan only; never invokes a scraper (default)',
    '  --commit                 Invoke the normal scraper runner and persist results',
    '  --out <dir>              Directory for the JSON run report',
    '  --help                   Show this help',
  ].join('\n');
}

function parseArgs(argv) {
  const args = { account: 'all', platform: 'all', dryRun: true, out: DEFAULT_OUT, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help') {
      args.help = true;
    } else if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg === '--commit') {
      args.dryRun = false;
    } else if (arg === '--account' || arg === '--platform' || arg === '--out') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      args[arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function profilePath(env = process.env) {
  return path.resolve(env.SA_USER_DATA_DIR || DEFAULT_PROFILE);
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function assertAppNotRunning(userDataPath, deps = {}) {
  const runtimeIdentity = deps.runtimeIdentity || require(path.join(REPO_ROOT, 'electron', 'runtime-identity'));
  const isAlive = deps.processIsAlive || processIsAlive;
  const marker = runtimeIdentity.readRunningBuildMarker(userDataPath);
  if (marker && isAlive(Number(marker.pid))) {
    const error = new Error(
      `Refusing to run against ${userDataPath}: Fanmetrics appears to be running `
      + `(running-build.json reports PID ${marker.pid}). Quit it and try again.`,
    );
    error.code = 'E_APP_RUNNING';
    error.marker = marker;
    throw error;
  }
  return marker;
}

function resolveScraperPath(platformKey, getBasePlatform) {
  const basePlatform = getBasePlatform(platformKey);
  if (!basePlatform) throw new Error(`Cannot resolve scraper for platform: ${platformKey}`);
  const scraperPath = path.join(REPO_ROOT, 'src', 'scrapers', `${basePlatform}.js`);
  if (!fs.existsSync(scraperPath)) throw new Error(`No scraper module exists for ${platformKey} (${scraperPath})`);
  return { basePlatform, scraperPath };
}

function enabledTargets(accounts, selection, getBasePlatform) {
  const selectedAccounts = selection.account === 'all'
    ? accounts
    : accounts.filter((account) => account.id === selection.account);
  if (selection.account !== 'all' && selectedAccounts.length === 0) {
    throw new Error(`Account not found: ${selection.account}`);
  }

  const targets = [];
  for (const account of selectedAccounts) {
    for (const [platform, config] of Object.entries(account.platforms || {})) {
      if (!config || config.enabled !== true) continue;
      const basePlatform = getBasePlatform(platform);
      if (selection.platform !== 'all' && selection.platform !== platform && selection.platform !== basePlatform) continue;
      const resolved = resolveScraperPath(platform, getBasePlatform);
      targets.push({ account, platform, config, ...resolved });
    }
  }
  if (targets.length === 0) {
    throw new Error(`No enabled platforms matched --account ${selection.account} --platform ${selection.platform}`);
  }
  return targets;
}

function countComments(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return 0;
  if (Array.isArray(snapshot.comments)) return snapshot.comments.length;
  if (Array.isArray(snapshot.posts)) {
    return snapshot.posts.reduce((total, post) => total + (Array.isArray(post && post.comments) ? post.comments.length : 0), 0);
  }
  return 0;
}

function positiveMetricCount(value, key = '') {
  if (value == null) return 0;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? 1 : 0;
  if (Array.isArray(value)) return value.reduce((total, entry) => total + positiveMetricCount(entry, key), 0);
  if (typeof value !== 'object') return 0;
  return Object.entries(value).reduce((total, [childKey, child]) => {
    if (/^(id|url|username|artist_id|scraped_at|saved_at|date|timestamp)$/i.test(childKey)) return total;
    return total + positiveMetricCount(child, childKey);
  }, 0);
}

function zeroish(result, comments) {
  if (!result || typeof result !== 'object') return true;
  const postCount = Array.isArray(result.recent_posts) ? result.recent_posts.length : 0;
  return postCount === 0 && comments === 0 && positiveMetricCount(result) === 0;
}

function resultSummary(result, comments) {
  const followers = Number(result && result.followers);
  return {
    followers: Number.isFinite(followers) ? followers : null,
    posts: Array.isArray(result && result.recent_posts) ? result.recent_posts.length : 0,
    comments,
  };
}

function platformLine(item) {
  const counts = `followers=${item.followers ?? 'n/a'} posts=${item.posts} comments=${item.comments}`;
  return `${item.status === 'ok' || item.status === 'dry-run' ? 'OK' : 'FAILED'} ${item.accountId}/${item.platform} ${counts}${item.error ? ` error=${item.error}` : ''}`;
}

async function runHarness(options, deps) {
  const runtime = deps || {};
  const userDataPath = options.userDataPath || profilePath();
  assertAppNotRunning(userDataPath, runtime);

  const store = runtime.store;
  const runner = runtime.runner;
  const getBasePlatform = runtime.getBasePlatform;
  if (!store || !runner || typeof getBasePlatform !== 'function') {
    throw new Error('runHarness requires store, runner, and getBasePlatform dependencies');
  }

  const loaded = store.loadAccounts();
  const targets = enabledTargets((loaded && loaded.accounts) || [], options, getBasePlatform);
  const report = {
    startedAt: (runtime.now || (() => new Date()))().toISOString(),
    mode: options.dryRun ? 'dry-run' : 'commit',
    userDataPath,
    targets: [],
    ok: true,
  };

  for (const target of targets) {
    const item = {
      accountId: target.account.id,
      accountName: target.account.name || null,
      platform: target.platform,
      basePlatform: target.basePlatform,
      scraperPath: target.scraperPath,
      followers: null,
      posts: 0,
      comments: 0,
      status: options.dryRun ? 'dry-run' : 'failed',
      error: null,
    };
    if (!options.dryRun) {
      try {
        // This is intentionally the normal runner entry point: it owns guards,
        // configured scrape depth, writes (including post-index), comments, and v2 ingest.
        const result = await runner.runScraper(target.account.id, target.platform, null);
        const comments = typeof store.loadCommentData === 'function'
          ? countComments(store.loadCommentData(target.account.id, target.platform))
          : 0;
        Object.assign(item, resultSummary(result, comments));
        if (zeroish(result, comments)) {
          item.status = 'failed';
          item.error = 'scraper returned null or no positive metrics/posts/comments';
          report.ok = false;
        } else {
          item.status = 'ok';
        }
      } catch (error) {
        item.error = error && error.message ? error.message : String(error);
        report.ok = false;
      }
    }
    report.targets.push(item);
    (runtime.log || console.log)(platformLine(item));
  }

  report.finishedAt = (runtime.now || (() => new Date()))().toISOString();
  return report;
}

function installElectronUserDataShim(userDataPath) {
  const Module = require('node:module');
  const originalLoad = Module._load;
  const electronStub = {
    app: {
      getPath(kind) {
        if (kind === 'userData') return userDataPath;
        return path.join(os.tmpdir(), 'fanmetrics-base-run');
      },
    },
    // This runner never writes credentials. Returning unavailable preserves
    // existing fail-closed behavior when an API secret exists only in secrets.enc.
    safeStorage: { isEncryptionAvailable: () => false },
  };
  Module._load = function baseRunElectronShim(request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  return () => { Module._load = originalLoad; };
}

function writeReport(outDir, report) {
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, '-');
  const filePath = path.join(outDir, `base-run-${stamp}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  return filePath;
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(usage());
    return 0;
  }
  const userDataPath = profilePath();
  assertAppNotRunning(userDataPath);
  if (process.env.ELECTRON_RUN_AS_NODE !== '1') {
    throw new Error('Set ELECTRON_RUN_AS_NODE=1 and launch with ./node_modules/.bin/electron as shown in this file header.');
  }
  const restoreElectron = installElectronUserDataShim(userDataPath);
  let db = null;
  try {
    const store = require(path.join(REPO_ROOT, 'electron', 'store'));
    const runner = require(path.join(REPO_ROOT, 'electron', 'scraper-runner'));
    const { getBasePlatform } = require(path.join(REPO_ROOT, 'src', 'shared', 'platforms'));
    // The scraper runner records every run in the SQLite scrape_runs ledger and
    // mirrors results through the v2 write models, so the database must be open
    // before any lane starts — exactly as electron/main.js bootstraps it at boot.
    // Without this the ledger INSERT fails and every lane aborts before scraping.
    if (!options.dryRun) {
      db = require(path.join(REPO_ROOT, 'electron', 'v2', 'db', 'index'));
      db.bootstrap(path.join(userDataPath, 'fanmetrics.sqlite'));
    }
    const report = await runHarness({ ...options, userDataPath }, { store, runner, getBasePlatform });
    const reportPath = writeReport(path.resolve(options.out), report);
    console.log(`Run report: ${reportPath}`);
    if (!report.ok) process.exitCode = 1;
    return report.ok ? 0 : 1;
  } finally {
    try { if (db && typeof db.closeDatabase === 'function') db.closeDatabase(); } catch (_) { /* closing is best-effort */ }
    restoreElectron();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`FAILED base-run: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_OUT,
  DEFAULT_PROFILE,
  assertAppNotRunning,
  countComments,
  enabledTargets,
  installElectronUserDataShim,
  parseArgs,
  platformLine,
  positiveMetricCount,
  profilePath,
  resolveScraperPath,
  runHarness,
  writeReport,
  zeroish,
};
