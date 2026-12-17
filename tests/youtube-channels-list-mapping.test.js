'use strict';

// YT-COV-1: youtube.js channels.list → followers / total_posts field-mapping.
//
// The auditor flagged that connector-youtube.test.js test 'YT-COV-1..4' only
// exercises fetchAnalytics (the Analytics-API client path) — it never stubs
// channels.list and asserts the Data-API field mappings at scraper.js:275/277.
// This file closes that gap.
//
// No live network: googleapis is intercepted via Module._resolveFilename before
// requiring the scraper, mirroring the pattern in youtube-comments-disabled.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

// ── googleapis stub ──────────────────────────────────────────────────────────
const googleStub = {
  _channelsList: null,
  _searchList: null,
  _videosList: null,
  _commentsList: null,
  youtube() {
    return {
      channels:       { list: (...args) => googleStub._channelsList(...args) },
      search:         { list: (...args) => googleStub._searchList(...args) },
      videos:         { list: (...args) => googleStub._videosList(...args) },
      commentThreads: { list: (...args) => googleStub._commentsList(...args) },
    };
  },
};

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === '@googleapis/youtube') return 'googleapis-stub-channels';
  return origResolve.call(this, req, ...rest);
};
require.cache['googleapis-stub-channels'] = {
  id: 'googleapis-stub-channels',
  filename: 'googleapis-stub-channels',
  loaded: true,
  exports: { youtube: googleStub.youtube },
};

// Silence the scraper's logger (electron-log is absent in the test env).
const loggerKey = require.resolve(path.join(__dirname, '..', 'src', 'utils', 'logger'));
if (!require.cache[loggerKey]) {
  require.cache[loggerKey] = {
    id: loggerKey,
    filename: loggerKey,
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
}

const youtube = require('../src/scrapers/youtube');

// ── Shared helpers ───────────────────────────────────────────────────────────

function makeChannelStats({ subscriberCount, videoCount }) {
  return {
    data: {
      items: [{
        id: 'UC_mapping_test',
        statistics: { subscriberCount, videoCount },
        snippet: { customUrl: '@mapping' },
      }],
    },
  };
}

// Minimal no-video channel: search returns nothing so we get clean avg values.
function setupNoVideos(channelStats) {
  googleStub._channelsList = async () => channelStats;
  googleStub._searchList   = async () => ({ data: { items: [] } });
  googleStub._videosList   = async () => ({ data: { items: [] } });
  googleStub._commentsList = async () => ({ data: { items: [] } });
}

// ── Tests ────────────────────────────────────────────────────────────────────

test('YT-COV-1: channels.list subscriberCount maps to result.followers as integer', async () => {
  setupNoVideos(makeChannelStats({ subscriberCount: '48500', videoCount: '200' }));
  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_mapping_test' },
    maxPosts: 0,
    // Disable Analytics provenance stamp — it needs the electron runtime.
    __analyticsClient: { isConfigured: () => false },
  });
  assert.equal(result.followers, 48500,
    'followers must be parseInt(subscriberCount) from channels.list statistics');
  assert.equal(typeof result.followers, 'number', 'followers must be a number, not a string');
});

test('YT-COV-1: channels.list videoCount maps to result.total_posts as integer', async () => {
  setupNoVideos(makeChannelStats({ subscriberCount: '100', videoCount: '312' }));
  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_mapping_test' },
    maxPosts: 0,
    __analyticsClient: { isConfigured: () => false },
  });
  assert.equal(result.total_posts, 312,
    'total_posts must be parseInt(videoCount) from channels.list statistics');
  assert.equal(typeof result.total_posts, 'number', 'total_posts must be a number, not a string');
});

test('YT-COV-1: missing subscriberCount/videoCount default to 0, not NaN', async () => {
  // The scraper guards with `|| "0"` — verify that protection is exercised.
  setupNoVideos(makeChannelStats({ subscriberCount: undefined, videoCount: undefined }));
  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_mapping_test' },
    maxPosts: 0,
    __analyticsClient: { isConfigured: () => false },
  });
  assert.equal(result.followers, 0, 'missing subscriberCount must yield followers=0, not NaN');
  assert.equal(result.total_posts, 0, 'missing videoCount must yield total_posts=0, not NaN');
  assert.ok(!Number.isNaN(result.followers), 'followers must not be NaN');
  assert.ok(!Number.isNaN(result.total_posts), 'total_posts must not be NaN');
});

test('YT-COV-1: platform is always "YouTube" regardless of channel stats', async () => {
  setupNoVideos(makeChannelStats({ subscriberCount: '1', videoCount: '1' }));
  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_mapping_test' },
    maxPosts: 0,
    __analyticsClient: { isConfigured: () => false },
  });
  assert.equal(result.platform, 'YouTube');
});
