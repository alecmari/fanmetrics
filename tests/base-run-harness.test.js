'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const baseRun = require('../scripts/base-run.cjs');
const { ALLOWED_PLATFORMS, getBasePlatform } = require('../src/shared/platforms');

function account(platforms) {
  return { id: 'acct-1', name: 'Harness Artist', platforms };
}

function safeRuntime(extra = {}) {
  return {
    runtimeIdentity: { readRunningBuildMarker: () => null },
    processIsAlive: () => false,
    now: () => new Date('2026-08-31T12:00:00.000Z'),
    log: () => {},
    ...extra,
  };
}

function cacheStub(moduleId, exports, saved) {
  const resolved = require.resolve(moduleId);
  saved.set(resolved, require.cache[resolved]);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  return resolved;
}

function restoreCache(saved) {
  for (const [resolved, original] of saved) {
    if (original) require.cache[resolved] = original;
    else delete require.cache[resolved];
  }
}

test('dry run plans targets and calls no scraper or profile writer', async () => {
  const calls = [];
  const store = {
    loadAccounts: () => ({
      accounts: [account({ youtube: { enabled: true, username: 'channel-id' } })],
    }),
    saveAnalyticsData: async () => calls.push('analytics'),
    mergePostsIntoIndex: async () => calls.push('post-index'),
    saveCommentData: async () => calls.push('comments'),
  };
  const runner = {
    runScraper: async () => {
      calls.push('scraper');
      throw new Error('dry run must not invoke scraper-runner');
    },
  };

  const report = await baseRun.runHarness(
    { account: 'all', platform: 'all', dryRun: true, userDataPath: '/tmp/base-run-dry' },
    safeRuntime({ store, runner, getBasePlatform }),
  );

  assert.equal(report.ok, true);
  assert.equal(report.targets.length, 1);
  assert.equal(report.targets[0].status, 'dry-run');
  assert.deepEqual(calls, []);
});

test('every allowed platform key resolves to its computed scraper entry', () => {
  for (const platform of ALLOWED_PLATFORMS) {
    const resolved = baseRun.resolveScraperPath(platform, getBasePlatform);
    assert.equal(resolved.basePlatform, platform);
    assert.equal(resolved.scraperPath, path.join(process.cwd(), 'src', 'scrapers', `${platform}.js`));
  }

  const compound = baseRun.resolveScraperPath('instagram_2', getBasePlatform);
  assert.equal(compound.basePlatform, 'instagram');
  assert.equal(compound.scraperPath, path.join(process.cwd(), 'src', 'scrapers', 'instagram.js'));
});

test('Electron path shim gives store modules the selected profile without booting the app', () => {
  const selectedProfile = '/tmp/base-run-selected-profile';
  const restore = baseRun.installElectronUserDataShim(selectedProfile);
  try {
    const electron = require('electron');
    assert.equal(electron.app.getPath('userData'), selectedProfile);
    assert.equal(electron.safeStorage.isEncryptionAvailable(), false);
  } finally {
    restore();
  }
});

test('a stubbed scraper output reaches normal analytics, post-index, and comments writers', async () => {
  const calls = [];
  let commentsSnapshot = null;
  const store = {
    loadAccounts: () => ({
      accounts: [account({ tiktok: { enabled: true, username: 'artist' } })],
    }),
    // These three functions model the existing runner's committed writer route:
    // saveAnalyticsData owns dated snapshots/history and calls post-index merge;
    // saveCommentData owns comments plus its v2 mirror.
    saveAnalyticsData: async (accountId, platform, result) => {
      calls.push(['analytics', accountId, platform, result.recent_posts.length]);
      await store.mergePostsIntoIndex(accountId, platform, result.recent_posts);
      return { entry: result };
    },
    mergePostsIntoIndex: async (accountId, platform, posts) => {
      calls.push(['post-index', accountId, platform, posts.length]);
    },
    saveCommentData: async (accountId, platform, snapshot) => {
      calls.push(['comments', accountId, platform, snapshot.comments.length]);
      commentsSnapshot = snapshot;
      return { snapshot };
    },
    loadCommentData: () => commentsSnapshot,
    loadSettings: () => ({}),
    loadLatestData: () => ({}),
    isTombstoned: () => false,
    updateAccount: async () => {},
  };
  const saved = new Map();
  const restoreElectron = baseRun.installElectronUserDataShim('/tmp/base-run-commit');
  const previousCollection = process.env.SA_ENABLE_COLLECTION;
  process.env.SA_ENABLE_COLLECTION = '1';
  try {
    cacheStub('../electron/store', store, saved);
    cacheStub('electron-log', { info() {}, warn() {}, error() {} }, saved);
    cacheStub('../electron/usage-tracker', { COST_ESTIMATES: { tiktok: { total: 0 } }, logScrapeRun() {} }, saved);
    cacheStub('../electron/scraper-drift-canary', { runDriftCanary() {} }, saved);
    cacheStub('../electron/shared/activity-broadcast', { broadcastActivityUpdate() {} }, saved);
    cacheStub('../electron/connections/api-identity', { resolveApiIdentity: () => null }, saved);
    cacheStub('../electron/v2/ingest/scrape-runs-mirror', {
      mirrorInsertRun() {}, mirrorFinishRun() {}, mirrorInsertRawResult() {},
      RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
      STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled' },
    }, saved);
    cacheStub('../electron/v2/ingest/youtubemusic-discography', { ingestYoutubeMusicDiscography() {} }, saved);
    cacheStub('../electron/v2/ingest/soundcloud-discography', { ingestSoundcloudDiscography() {} }, saved);
    cacheStub('../electron/v2/ingest/instagram-demographics', { ingestInstagramDemographics() {} }, saved);
    cacheStub('../electron/v2/ingest/scrape-observations', { projectScrapeObservations() {} }, saved);
    cacheStub('../electron/v2/ingest/post-metric-observations', { projectPostMetricObservations() {} }, saved);
    cacheStub('../electron/v2/ingest/comment-observations', { projectCommentObservations() {} }, saved);
    cacheStub('../electron/v2/findings/runner', { runFindingsEvaluation() {} }, saved);
    cacheStub('../electron/v2/write-models/connection-freshness', { recordConnectionCapture() {} }, saved);
    cacheStub('../electron/v2/write-models/identity-writeback', {
      ACTION: { WRITE: 'write', REFUSE: 'refuse', NOOP: 'noop' },
      planIdentityWriteBack: () => ({ action: 'noop' }),
      applyIdentityWriteBack: () => false,
      recordIdentityRefusal() {},
    }, saved);
    cacheStub('../electron/creative-analysis', { service: { autoEnqueueAfterScrape() {} } }, saved);
    cacheStub('../electron/comments-runner', {
      runCommentsScrape: async (accountId, platform) => ({
        commentsSaved: await store.saveCommentData(accountId, platform, { comments: [{ id: 'comment-1' }] }),
      }),
    }, saved);
    cacheStub('../src/scrapers/tiktok', {
      scrape: async () => ({
        followers: 42,
        recent_posts: [{ id: 'post-1', date: '2026-08-31', likes: 3, comments: 1, views: 10 }],
      }),
    }, saved);

    const runnerPath = require.resolve('../electron/scraper-runner');
    saved.set(runnerPath, require.cache[runnerPath]);
    delete require.cache[runnerPath];
    const runner = require('../electron/scraper-runner');
    const report = await baseRun.runHarness(
      { account: 'acct-1', platform: 'tiktok', dryRun: false, userDataPath: '/tmp/base-run-commit' },
      safeRuntime({ store, runner, getBasePlatform }),
    );

    assert.equal(report.ok, true);
    assert.equal(report.targets[0].status, 'ok');
    assert.equal(report.targets[0].followers, 42);
    assert.equal(report.targets[0].posts, 1);
    assert.equal(report.targets[0].comments, 1);
    assert.deepEqual(calls, [
      ['analytics', 'acct-1', 'tiktok', 1],
      ['post-index', 'acct-1', 'tiktok', 1],
      ['comments', 'acct-1', 'tiktok', 1],
    ]);
  } finally {
    if (previousCollection === undefined) delete process.env.SA_ENABLE_COLLECTION;
    else process.env.SA_ENABLE_COLLECTION = previousCollection;
    restoreCache(saved);
    restoreElectron();
  }
});

test('running app marker refuses the same profile before any store access', async () => {
  let loadAccountsCalled = false;
  const marker = { pid: 4242 };
  await assert.rejects(
    () => baseRun.runHarness(
      { account: 'all', platform: 'all', dryRun: true, userDataPath: '/tmp/base-run-live' },
      safeRuntime({
        runtimeIdentity: { readRunningBuildMarker: () => marker },
        processIsAlive: (pid) => pid === marker.pid,
        store: { loadAccounts: () => { loadAccountsCalled = true; return { accounts: [] }; } },
        runner: { runScraper: async () => null },
        getBasePlatform,
      }),
    ),
    (error) => error.code === 'E_APP_RUNNING' && /PID 4242/.test(error.message),
  );
  assert.equal(loadAccountsCalled, false);
});
