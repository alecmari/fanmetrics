'use strict';

// Verifies the TikTok all-zero comment-snapshot guard in comments-runner.js:
//   - When the scraper returns 0 comments across many posts that have non-zero
//     commentCount, the runner refuses to call saveCommentData and rejects.
//   - The rejected error preserves its TIKTOK_AUTH_OR_SIGNING classification
//     and userMessage so upstream callers / the renderer can branch on it.
//   - Classified userMessage lands in the scrape_runs.error_message row
//     instead of raw stderr-shaped text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-runner-tt-allzero-'));

// Stub electron BEFORE any electron-dependent modules load.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => TEST_BASE },
    BrowserWindow: { getAllWindows: () => [] },
  },
};

// Track saveCommentData invocations and the latestData snapshot to prove
// previous good comments aren't overwritten by a refused all-zero run.
const PRIOR_SNAPSHOT = Object.freeze({
  platform: 'tiktok',
  totalComments: 42,
  posts: [
    { shortcode: 'p1', commentCount: 12, comments: [{ id: 'c1', user: 'u', text: 't', likes: 0, date: '', replies: 0 }] },
  ],
  scraped_at: '2026-04-25T00:00:00.000Z',
});
const saveCalls = [];
const latestData = { tiktok: { recent_posts: [] } };
const latestCommentsByAccountPlatform = {
  'acc-tt:tiktok': PRIOR_SNAPSHOT,
};

const storePath = path.resolve(__dirname, '..', 'electron', 'store.js');
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    loadAccounts: () => ({
      accounts: [{
        id: 'acc-tt',
        name: 'TT Test',
        platforms: { tiktok: { enabled: true, username: 'someone' } },
      }],
    }),
    getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    loadLatestData: () => latestData,
    saveCommentData: async (accountId, platform, result) => {
      saveCalls.push({ accountId, platform, result });
      latestCommentsByAccountPlatform[`${accountId}:${platform}`] = result;
    },
    loadCommentsData: () => latestCommentsByAccountPlatform['acc-tt:tiktok'],
  },
};

// Stub the TikTok comments scraper. Default: return 19 posts with non-zero
// commentCount but zero fetched comments — exactly the structural-failure
// shape the runner is built to refuse.
const ttCommentsPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'tiktok-comments.js');
function makeAllZeroResult() {
  return {
    platform: 'tiktok',
    username: 'someone',
    postCount: 19,
    totalComments: 0,
    posts: Array.from({ length: 19 }, (_, i) => ({
      shortcode: `p${i + 1}`,
      caption: '',
      date: '',
      type: 'video',
      likes: 0,
      commentCount: 5 + i,
      url: '',
      comments: [],
    })),
    scraped_at: '2026-04-26T00:00:00.000Z',
  };
}

// TTC-EMPTY-1: posts that genuinely have commentCount===0 must not trip the guard.
// The all-zero guard fires ONLY when 3+ posts have non-zero commentCount but 0
// comments were returned. A post with commentCount===0 is excluded from that count
// (expectedNonZero = posts.filter(p => p.commentCount > 0).length), so the guard
// condition (expectedNonZero >= 3) is false and the run must succeed cleanly.
function makeZeroCommentCountResult() {
  return {
    platform: 'tiktok',
    username: 'someone',
    postCount: 5,
    totalComments: 0,
    posts: Array.from({ length: 5 }, (_, i) => ({
      shortcode: `q${i + 1}`,
      caption: '',
      date: '',
      type: 'video',
      likes: 10 + i,
      commentCount: 0,  // genuinely 0 — no comments declared by the platform
      url: '',
      comments: [],    // empty array, correctly reflects commentCount===0
    })),
    scraped_at: '2026-04-26T00:00:00.000Z',
  };
}

require.cache[ttCommentsPath] = {
  id: ttCommentsPath,
  filename: ttCommentsPath,
  loaded: true,
  exports: { scrapeComments: async () => makeAllZeroResult() },
};

// Bootstrap the SQLite DB so mirror.insertRun / finishRun land in a real row.
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'comments-runner-tt-allzero.sqlite'));
const { upsertAccount } = require('../electron/v2/write-models/accounts');
upsertAccount({ id: 'acc-tt', name: 'TT Test' });

const { runCommentsScrape } = require('../electron/comments-runner');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function clearRuns() {
  getDb().prepare('DELETE FROM scrape_runs').run();
}

function latestCommentsRow() {
  return getDb().prepare(
    "SELECT status, error_message FROM scrape_runs WHERE run_type = 'comments' ORDER BY rowid DESC LIMIT 1"
  ).get();
}

test('TikTok all-zero result throws, does not call saveCommentData, and does not overwrite prior snapshot', async () => {
  clearRuns();
  saveCalls.length = 0;
  // Reset the scraper stub to the default all-zero result
  require.cache[ttCommentsPath].exports.scrapeComments = async () => makeAllZeroResult();

  let caught;
  try {
    await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
  } catch (e) {
    caught = e;
  }

  assert.ok(caught, 'expected runCommentsScrape to reject');
  assert.match(caught.message, /Refusing to save/);
  assert.equal(saveCalls.length, 0, 'saveCommentData must not be called for an all-zero snapshot');

  // Prior good snapshot is untouched
  const prior = latestCommentsByAccountPlatform['acc-tt:tiktok'];
  assert.equal(prior, PRIOR_SNAPSHOT, 'prior snapshot identity should be preserved');
  assert.equal(prior.totalComments, 42);
});

test('TikTok all-zero guard emits TIKTOK_AUTH_OR_SIGNING classification', async () => {
  clearRuns();
  saveCalls.length = 0;
  require.cache[ttCommentsPath].exports.scrapeComments = async () => makeAllZeroResult();

  let caught;
  try {
    await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
  } catch (e) {
    caught = e;
  }

  assert.equal(caught && caught.code, 'TIKTOK_AUTH_OR_SIGNING');
  assert.ok(typeof caught.userMessage === 'string' && caught.userMessage.length > 0);

  const row = latestCommentsRow();
  assert.equal(row.status, 'failed');
  // The mirror row carries the classified userMessage, not raw text.
  assert.equal(row.error_message, caught.userMessage);
});

test('Scraper-thrown TIKTOK_AUTH_OR_SIGNING error propagates with code and userMessage', async () => {
  clearRuns();
  saveCalls.length = 0;
  require.cache[ttCommentsPath].exports.scrapeComments = async () => {
    const err = new Error(
      'TikTok preflight: profile shell missing rehydration data — likely logged out, region-blocked, or signing-blocked.'
    );
    err.code = 'TIKTOK_AUTH_OR_SIGNING';
    err.userMessage = 'TikTok session looks logged out or signing-blocked. Reconnect TikTok and retry.';
    throw err;
  };

  let caught;
  try {
    await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
  } catch (e) {
    caught = e;
  }

  assert.ok(caught);
  assert.equal(caught.code, 'TIKTOK_AUTH_OR_SIGNING');
  assert.match(caught.userMessage, /Reconnect TikTok/);
  assert.equal(saveCalls.length, 0);

  const row = latestCommentsRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_message, caught.userMessage);
});

test('A non-classified scraper error surfaces e.message in the mirror row', async () => {
  clearRuns();
  saveCalls.length = 0;
  require.cache[ttCommentsPath].exports.scrapeComments = async () => {
    throw new Error('something else broke');
  };

  await assert.rejects(
    runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null }),
    /something else broke/
  );

  const row = latestCommentsRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_message, 'something else broke');
  assert.equal(saveCalls.length, 0);
});

// TTC-EMPTY-1: post with genuine commentCount===0 → empty array, no error,
// all-zero guard not tripped, saveCommentData IS called.
//
// The all-zero guard activates ONLY when expectedNonZero >= 3 AND actualNonZero === 0,
// where expectedNonZero = posts.filter(p => p.commentCount > 0).length.
// A post with commentCount===0 is excluded from expectedNonZero entirely (it is NOT > 0),
// so the guard condition is false and the run must complete successfully.
test('TikTok post with commentCount===0 → empty array, no error, all-zero guard not tripped, saveCommentData called', async () => {
  clearRuns();
  saveCalls.length = 0;
  require.cache[ttCommentsPath].exports.scrapeComments = async () => makeZeroCommentCountResult();

  let result;
  let caught;
  try {
    result = await runCommentsScrape('acc-tt', 'tiktok', null, { parentRunId: null });
  } catch (e) {
    caught = e;
  }

  assert.ok(!caught, `runCommentsScrape should not throw for zero-commentCount posts, but threw: ${caught && caught.message}`);
  assert.ok(result, 'expected a result object');
  assert.equal(result.posts.length, 5, 'all 5 posts should be in the result');
  result.posts.forEach((p, i) => {
    assert.equal(p.commentCount, 0, `post ${i} commentCount should be 0`);
    assert.deepEqual(p.comments, [], `post ${i} comments should be empty array`);
  });

  // saveCommentData must have been called (run succeeded)
  assert.equal(saveCalls.length, 1, 'saveCommentData must be called exactly once');
  assert.equal(saveCalls[0].accountId, 'acc-tt');
  assert.equal(saveCalls[0].platform, 'tiktok');

  // The scrape_runs row should be 'success'
  const row = latestCommentsRow();
  assert.equal(row.status, 'success', 'run should be recorded as success');
  assert.ok(!row.error_message, 'no error_message for a successful run');
});
