'use strict';

// Verifies the IG and FB symmetric all-zero comment-snapshot guards in
// comments-runner.js — mirrors the TikTok guard tested in
// comments-runner-tiktok-allzero.test.js.
//
// When 3+ posts have a non-zero platform commentCount but 0 comments were
// fetched, the runner must refuse to overwrite prior good data.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'comments-runner-ig-fb-allzero-'));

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

const PRIOR_IG_SNAPSHOT = Object.freeze({
  platform: 'instagram',
  totalComments: 30,
  posts: [
    { shortcode: 'ig1', commentCount: 10, comments: [{ id: 'c1', user: 'u', text: 't', likes: 0, date: '' }] },
  ],
  scraped_at: '2026-04-25T00:00:00.000Z',
});
const PRIOR_FB_SNAPSHOT = Object.freeze({
  platform: 'facebook',
  totalComments: 20,
  posts: [
    { shortcode: 'fb1', commentCount: 10, comments: [{ id: 'd1', user: 'u', text: 't', likes: 0, date: '' }] },
  ],
  scraped_at: '2026-04-25T00:00:00.000Z',
});

const igSaveCalls = [];
const fbSaveCalls = [];
const latestCommentsByAccountPlatform = {
  'acc-ig:instagram': PRIOR_IG_SNAPSHOT,
  'acc-fb:facebook': PRIOR_FB_SNAPSHOT,
};

const storePath = path.resolve(__dirname, '..', 'electron', 'store.js');
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    loadAccounts: () => ({
      accounts: [
        { id: 'acc-ig', name: 'IG Test', platforms: { instagram: { enabled: true, username: 'iguser' } } },
        { id: 'acc-fb', name: 'FB Test', platforms: { facebook: { enabled: true, username: 'fbpage' } } },
      ],
    }),
    getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
    loadLatestData: () => ({ instagram: { recent_posts: [] }, facebook: { recent_posts: [] } }),
    saveCommentData: async (accountId, platform, result) => {
      if (platform === 'instagram') igSaveCalls.push({ accountId, platform, result });
      else fbSaveCalls.push({ accountId, platform, result });
      latestCommentsByAccountPlatform[`${accountId}:${platform}`] = result;
    },
    loadCommentsData: (accountId, platform) => latestCommentsByAccountPlatform[`${accountId}:${platform}`],
  },
};

// Build a result with N posts all having nonzero commentCount but zero fetched comments.
function makeAllZeroIgResult(n = 5) {
  return {
    platform: 'instagram',
    username: 'iguser',
    postCount: n,
    totalComments: 0,
    posts: Array.from({ length: n }, (_, i) => ({
      shortcode: `ig${i + 1}`,
      caption: '',
      date: '',
      type: 'post',
      likes: 10,
      commentCount: 5 + i,
      url: '',
      comments: [],
    })),
    scraped_at: new Date().toISOString(),
  };
}

function makeAllZeroFbResult(n = 5) {
  return {
    platform: 'facebook',
    username: 'fbpage',
    postCount: n,
    totalComments: 0,
    posts: Array.from({ length: n }, (_, i) => ({
      shortcode: `fb${i + 1}`,
      caption: '',
      date: '',
      type: 'post',
      likes: 5,
      commentCount: 3 + i,
      url: '',
      comments: [],
    })),
    scraped_at: new Date().toISOString(),
  };
}

// Result where posts genuinely have commentCount===0 (should NOT trip guard).
function makeZeroCommentCountIgResult() {
  return {
    platform: 'instagram',
    username: 'iguser',
    postCount: 5,
    totalComments: 0,
    posts: Array.from({ length: 5 }, (_, i) => ({
      shortcode: `q${i + 1}`,
      caption: '',
      date: '',
      type: 'post',
      likes: 10,
      commentCount: 0,
      url: '',
      comments: [],
    })),
    scraped_at: new Date().toISOString(),
  };
}

const igCommentsPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'instagram-comments.js');
require.cache[igCommentsPath] = {
  id: igCommentsPath,
  filename: igCommentsPath,
  loaded: true,
  exports: { scrapeComments: async () => makeAllZeroIgResult() },
};

const fbCommentsPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook-comments.js');
require.cache[fbCommentsPath] = {
  id: fbCommentsPath,
  filename: fbCommentsPath,
  loaded: true,
  exports: { scrapeComments: async () => makeAllZeroFbResult() },
};

// Bootstrap the SQLite DB.
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'ig-fb-allzero.sqlite'));
const { upsertAccount } = require('../electron/v2/write-models/accounts');
upsertAccount({ id: 'acc-ig', name: 'IG Test' });
upsertAccount({ id: 'acc-fb', name: 'FB Test' });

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

// ── Instagram guard ──────────────────────────────────────────────────────────

test('IG all-zero result throws, does not call saveCommentData, preserves prior snapshot', async () => {
  clearRuns();
  igSaveCalls.length = 0;
  require.cache[igCommentsPath].exports.scrapeComments = async () => makeAllZeroIgResult();

  let caught;
  try {
    await runCommentsScrape('acc-ig', 'instagram', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.ok(caught, 'expected runCommentsScrape to reject');
  assert.match(caught.message, /Refusing to save/);
  assert.equal(igSaveCalls.length, 0, 'saveCommentData must not be called for an all-zero IG snapshot');
  assert.equal(latestCommentsByAccountPlatform['acc-ig:instagram'], PRIOR_IG_SNAPSHOT,
    'prior IG snapshot must not be overwritten');
});

test('IG all-zero guard emits IG_SESSION_OR_SELECTOR_FAILURE classification', async () => {
  clearRuns();
  igSaveCalls.length = 0;
  require.cache[igCommentsPath].exports.scrapeComments = async () => makeAllZeroIgResult();

  let caught;
  try {
    await runCommentsScrape('acc-ig', 'instagram', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.equal(caught && caught.code, 'IG_SESSION_OR_SELECTOR_FAILURE');
  assert.ok(typeof caught.userMessage === 'string' && caught.userMessage.length > 0);

  const row = latestCommentsRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_message, caught.userMessage);
});

test('IG guard does NOT fire when posts have genuine commentCount===0', async () => {
  clearRuns();
  igSaveCalls.length = 0;
  require.cache[igCommentsPath].exports.scrapeComments = async () => makeZeroCommentCountIgResult();

  let caught;
  try {
    await runCommentsScrape('acc-ig', 'instagram', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.ok(!caught, `guard must not fire for zero-commentCount posts, but threw: ${caught && caught.message}`);
  assert.equal(igSaveCalls.length, 1, 'saveCommentData must be called when guard does not fire');
});

test('IG guard does NOT fire when only 2 nonzero-commentCount posts have 0 fetched', async () => {
  clearRuns();
  igSaveCalls.length = 0;
  require.cache[igCommentsPath].exports.scrapeComments = async () => makeAllZeroIgResult(2);

  let caught;
  try {
    await runCommentsScrape('acc-ig', 'instagram', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.ok(!caught, 'guard threshold is 3; 2 posts must not trigger it');
  assert.equal(igSaveCalls.length, 1);
});

// ── Facebook guard ───────────────────────────────────────────────────────────

test('FB all-zero result throws, does not call saveCommentData, preserves prior snapshot', async () => {
  clearRuns();
  fbSaveCalls.length = 0;
  require.cache[fbCommentsPath].exports.scrapeComments = async () => makeAllZeroFbResult();

  let caught;
  try {
    await runCommentsScrape('acc-fb', 'facebook', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.ok(caught, 'expected runCommentsScrape to reject for FB');
  assert.match(caught.message, /Refusing to save/);
  assert.equal(fbSaveCalls.length, 0, 'saveCommentData must not be called for an all-zero FB snapshot');
  assert.equal(latestCommentsByAccountPlatform['acc-fb:facebook'], PRIOR_FB_SNAPSHOT,
    'prior FB snapshot must not be overwritten');
});

test('FB all-zero guard emits FB_SESSION_OR_SELECTOR_FAILURE classification', async () => {
  clearRuns();
  fbSaveCalls.length = 0;
  require.cache[fbCommentsPath].exports.scrapeComments = async () => makeAllZeroFbResult();

  let caught;
  try {
    await runCommentsScrape('acc-fb', 'facebook', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.equal(caught && caught.code, 'FB_SESSION_OR_SELECTOR_FAILURE');
  assert.ok(typeof caught.userMessage === 'string' && caught.userMessage.length > 0);

  const row = latestCommentsRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_message, caught.userMessage);
});

test('FB guard does NOT fire when only 2 nonzero-commentCount posts have 0 fetched', async () => {
  clearRuns();
  fbSaveCalls.length = 0;
  require.cache[fbCommentsPath].exports.scrapeComments = async () => makeAllZeroFbResult(2);

  let caught;
  try {
    await runCommentsScrape('acc-fb', 'facebook', null, { parentRunId: null });
  } catch (e) { caught = e; }

  assert.ok(!caught, 'guard threshold is 3; 2 posts must not trigger it');
  assert.equal(fbSaveCalls.length, 1);
});
