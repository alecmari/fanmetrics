'use strict';

// Per-video "comments disabled" must not kill the whole YouTube channel
// scrape. The real googleapis error surfaces the reason deeply nested at
// `e.response.data.error.errors[0].reason`, which the old code missed.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

// Stub `googleapis` before requiring the scraper so we can drive the
// youtube.* methods with canned responses/errors.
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

// Silence the scraper's logger (electron-log isn't wired in this test env).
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

// A Google API error shaped like what `googleapis` actually throws for
// commentsDisabled — reason lives at response.data.error.errors[0].reason
// and the human-readable message matches the YouTube API.
function commentsDisabledError() {
  const err = new Error(
    'The video identified by the <code>videoId</code> parameter has disabled comments.',
  );
  err.code = 403;
  err.response = {
    data: {
      error: {
        code: 403,
        message: 'The video identified by the videoId parameter has disabled comments.',
        errors: [{ domain: 'youtube.commentThread', reason: 'commentsDisabled' }],
      },
    },
  };
  return err;
}

function quotaExceededError() {
  const err = new Error('The request cannot be completed because you have exceeded your quota.');
  err.code = 403;
  err.response = {
    data: {
      error: {
        code: 403,
        message: 'quota exceeded',
        errors: [{ domain: 'youtube.quota', reason: 'quotaExceeded' }],
      },
    },
  };
  return err;
}

test('commentsDisabled on one video does not abort the channel scrape', async () => {
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(['v1', 'v2', 'v3']);
  googleStub._videosList   = async () => makeVideos(['v1', 'v2', 'v3']);
  let callIndex = 0;
  googleStub._commentsList = async (args) => {
    callIndex++;
    if (args.videoId === 'v2') throw commentsDisabledError();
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

  assert.equal(callIndex, 3, 'all three videos attempted');
  assert.equal(result.recent_posts.length, 3, 'all three videos yielded posts');
  const v2 = result.recent_posts.find((p) => p.id === 'v2');
  assert.deepEqual(v2.top_comments, [], 'v2 comments empty after commentsDisabled');
  const v1 = result.recent_posts.find((p) => p.id === 'v1');
  assert.equal(v1.top_comments.length, 1, 'v1 comments populated');
});

test('message-only commentsDisabled error is detected', async () => {
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(['v1']);
  googleStub._videosList   = async () => makeVideos(['v1']);
  googleStub._commentsList = async () => {
    // Nothing structured — only the message carries the reason.
    const err = new Error('The video identified by the videoId parameter has disabled comments.');
    err.code = 403;
    throw err;
  };

  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_test' },
    maxPosts: 1,
  });
  assert.equal(result.recent_posts.length, 1);
  assert.deepEqual(result.recent_posts[0].top_comments, []);
});

test('quotaExceeded is still fatal', async () => {
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(['v1']);
  googleStub._videosList   = async () => makeVideos(['v1']);
  googleStub._commentsList = async () => { throw quotaExceededError(); };

  await assert.rejects(
    youtube.scrape({ youtubeApiKey: 'key', platform: { channelId: 'UC_test' }, maxPosts: 1 }),
    /quota/i,
  );
});

test('extractGoogleErrorReason walks nested shapes', () => {
  assert.equal(youtube.extractGoogleErrorReason(commentsDisabledError()), 'commentsDisabled');
  assert.equal(youtube.extractGoogleErrorReason({ errors: [{ reason: 'keyInvalid' }] }), 'keyInvalid');
  assert.equal(youtube.extractGoogleErrorReason({ data: { error: { errors: [{ reason: 'forbidden' }] } } }), 'forbidden');
  assert.equal(youtube.extractGoogleErrorReason({}), '');
});
