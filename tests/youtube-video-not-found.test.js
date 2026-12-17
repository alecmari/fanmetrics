'use strict';

// Regression guard for `videoNotFound` — a per-video failure classification
// that MUST behave like `commentsDisabled`: log + skip comments for that
// video, keep scraping the rest of the channel. Unlike the companion
// `youtube-comments-disabled.test.js` (which covers commentsDisabled), this
// one pins videoNotFound separately because:
//
//   - Google returns `videoNotFound` for a different set of conditions
//     (unlisted → removed, copyright takedown mid-run, geo-blocked in the
//     caller region) and the reason string alone has historically triggered
//     accidental misclassification as a fatal error.
//   - `classifyByMessage()` also needs to catch the bare-message form —
//     some transport paths carry only "Video not found" in `e.message`.
//   - Quota/key errors must still terminate the run, so we re-exercise that
//     path here as a sanity check that the non-fatal list didn't grow a
//     fatal entry.
//
// Stub shape matches the existing youtube-comments-disabled test so both
// suites exercise the same contract.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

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
  if (req === '@googleapis/youtube') return 'googleapis-stub';
  return origResolve.call(this, req, ...rest);
};
require.cache['googleapis-stub'] = {
  id: 'googleapis-stub',
  filename: 'googleapis-stub',
  loaded: true,
  exports: { youtube: googleStub.youtube },
};

require.cache[require.resolve(path.join(__dirname, '..', 'src', 'utils', 'logger'))] = {
  id: 'logger-stub',
  filename: 'logger-stub',
  loaded: true,
  exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
};

const youtube = require('../src/scrapers/youtube');

function makeChannel() {
  return {
    data: {
      items: [{
        id: 'UC_test',
        statistics: { subscriberCount: '1000', videoCount: '10' },
        snippet: { customUrl: '@test' },
      }],
    },
  };
}

function makeSearch(ids) {
  return { data: { items: ids.map((id) => ({ id: { videoId: id } })) } };
}

function makeVideos(ids) {
  return {
    data: {
      items: ids.map((id) => ({
        id,
        statistics: { likeCount: '10', commentCount: '2', viewCount: '100' },
        snippet: { title: `Video ${id}`, description: 'desc', publishedAt: '2026-01-01T00:00:00Z' },
      })),
    },
  };
}

// Google API error as thrown by googleapis when a video ID no longer resolves
// (deleted/unlisted mid-run). Reason lives at the same deep path as the
// commentsDisabled shape — walking it is extractGoogleErrorReason's job.
function videoNotFoundError() {
  const err = new Error('The video identified by the videoId parameter could not be found.');
  err.code = 404;
  err.response = {
    data: {
      error: {
        code: 404,
        message: 'Video not found.',
        errors: [{ domain: 'youtube.video', reason: 'videoNotFound' }],
      },
    },
  };
  return err;
}

function keyInvalidError() {
  const err = new Error('API key not valid. Please pass a valid API key.');
  err.code = 400;
  err.response = {
    data: {
      error: {
        code: 400,
        message: 'API key not valid. Please pass a valid API key.',
        errors: [{ domain: 'usageLimits', reason: 'keyInvalid' }],
      },
    },
  };
  return err;
}

test('videoNotFound on one video does not abort the channel scrape', async () => {
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(['v1', 'v2', 'v3']);
  googleStub._videosList   = async () => makeVideos(['v1', 'v2', 'v3']);
  let callIndex = 0;
  googleStub._commentsList = async (args) => {
    callIndex++;
    if (args.videoId === 'v2') throw videoNotFoundError();
    return {
      data: {
        items: [{
          snippet: {
            topLevelComment: {
              snippet: { authorDisplayName: 'u', textDisplay: 't', likeCount: 1 },
            },
          },
        }],
      },
    };
  };

  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_test' },
    maxPosts: 3,
  });

  // All three comment calls attempted — v2's videoNotFound did not break the loop.
  assert.equal(callIndex, 3, 'all three videos attempted after v2 failed');
  assert.equal(result.recent_posts.length, 3, 'all three video rows still produced');
  const v2 = result.recent_posts.find((p) => p.id === 'v2');
  assert.deepEqual(v2.top_comments, [], 'v2 comments empty after videoNotFound');
  // The rest of the channel scrape still carries real comments.
  const v1 = result.recent_posts.find((p) => p.id === 'v1');
  const v3 = result.recent_posts.find((p) => p.id === 'v3');
  assert.equal(v1.top_comments.length, 1, 'v1 comments populated');
  assert.equal(v3.top_comments.length, 1, 'v3 comments populated');
});

test('message-only videoNotFound error is classified as non-fatal', async () => {
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(['v1']);
  googleStub._videosList   = async () => makeVideos(['v1']);
  googleStub._commentsList = async () => {
    // No structured reason — only the message carries "Video not found".
    const err = new Error('Video not found.');
    err.code = 404;
    throw err;
  };

  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_test' },
    maxPosts: 1,
  });
  assert.equal(result.recent_posts.length, 1, 'scrape did not abort on message-only error');
  assert.deepEqual(result.recent_posts[0].top_comments, [], 'comments empty');
});

test('keyInvalid is still fatal (regression: videoNotFound must not leak into FATAL set)', async () => {
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(['v1']);
  googleStub._videosList   = async () => makeVideos(['v1']);
  googleStub._commentsList = async () => { throw keyInvalidError(); };

  await assert.rejects(
    youtube.scrape({ youtubeApiKey: 'key', platform: { channelId: 'UC_test' }, maxPosts: 1 }),
    /API key not valid/,
  );
});

test('videoNotFound is in the NON_FATAL_COMMENT_REASONS set (pin the classifier contract)', () => {
  assert.ok(youtube.NON_FATAL_COMMENT_REASONS.has('videoNotFound'));
  assert.ok(!youtube.FATAL_REASONS.has('videoNotFound'),
    'videoNotFound must never be in the fatal set');
});

test('extractGoogleErrorReason pulls videoNotFound from the nested response shape', () => {
  assert.equal(youtube.extractGoogleErrorReason(videoNotFoundError()), 'videoNotFound');
});

test('classifyByMessage recognizes both spellings (space and camelCase)', () => {
  // The two variants the API surfaces in the wild:
  assert.equal(youtube.classifyByMessage('Video not found.'), 'videoNotFound');
  assert.equal(youtube.classifyByMessage('The videoNotFound error was returned.'), 'videoNotFound');
  // Unrelated messages stay unclassified.
  assert.equal(youtube.classifyByMessage('Something else entirely.'), '');
});
