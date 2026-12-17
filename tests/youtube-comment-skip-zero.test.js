'use strict';

// scraper-efficiency-14: the YouTube scraper must NOT issue a commentThreads.list
// round-trip for videos whose statistics.commentCount is 0 — there is nothing to
// fetch, so spending quota + a round-trip on them is pure waste. Remaining videos
// are fanned out concurrently, but ordering of recent_posts must stay channel-order
// and each post must still carry the correct top_comments.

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

// commentCounts: map of id -> commentCount string
function makeVideos(ids, commentCounts) {
  return {
    data: {
      items: ids.map((id) => ({
        id,
        statistics: { likeCount: '10', commentCount: commentCounts[id], viewCount: '100' },
        snippet: { title: `Video ${id}`, description: 'desc', publishedAt: '2026-01-01T00:00:00Z' },
      })),
    },
  };
}

function oneComment(text) {
  return {
    data: {
      items: [{
        snippet: {
          topLevelComment: { snippet: { authorDisplayName: 'u', textDisplay: text, likeCount: 1 } },
        },
      }],
    },
  };
}

test('videos with commentCount 0 skip the commentThreads.list call entirely', async () => {
  const ids = ['v1', 'v2', 'v3', 'v4'];
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(ids);
  googleStub._videosList   = async () => makeVideos(ids, { v1: '5', v2: '0', v3: '0', v4: '3' });

  const fetched = [];
  googleStub._commentsList = async (args) => {
    fetched.push(args.videoId);
    return oneComment(`c-${args.videoId}`);
  };

  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_test' },
    maxPosts: 4,
  });

  // Only the two non-zero-comment videos triggered a fetch.
  assert.deepEqual(fetched.sort(), ['v1', 'v4'], 'only commentCount>0 videos fetched');

  // All four posts still present, in channel order.
  assert.deepEqual(result.recent_posts.map((p) => p.id), ['v1', 'v2', 'v3', 'v4']);

  // Zero-comment videos carry an empty top_comments array (honest, not fabricated).
  const byId = Object.fromEntries(result.recent_posts.map((p) => [p.id, p]));
  assert.deepEqual(byId.v2.top_comments, []);
  assert.deepEqual(byId.v3.top_comments, []);
  // Fetched videos carry their comment.
  assert.equal(byId.v1.top_comments.length, 1);
  assert.equal(byId.v1.top_comments[0].text, 'c-v1');
  assert.equal(byId.v4.top_comments[0].text, 'c-v4');
});

test('all-zero-comment channel issues zero commentThreads.list calls', async () => {
  const ids = ['a', 'b'];
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(ids);
  googleStub._videosList   = async () => makeVideos(ids, { a: '0', b: '0' });

  let calls = 0;
  googleStub._commentsList = async () => { calls++; return oneComment('x'); };

  const result = await youtube.scrape({
    youtubeApiKey: 'key',
    platform: { channelId: 'UC_test' },
    maxPosts: 2,
  });

  assert.equal(calls, 0, 'no comment fetches when every video has 0 comments');
  assert.equal(result.recent_posts.length, 2);
  for (const p of result.recent_posts) assert.deepEqual(p.top_comments, []);
});

test('a fatal comment error still aborts the run under concurrent fan-out', async () => {
  const ids = ['v1', 'v2'];
  googleStub._channelsList = async () => makeChannel();
  googleStub._searchList   = async () => makeSearch(ids);
  googleStub._videosList   = async () => makeVideos(ids, { v1: '2', v2: '2' });
  googleStub._commentsList = async () => {
    const err = new Error('quota exceeded');
    err.response = { data: { error: { errors: [{ reason: 'quotaExceeded' }] } } };
    throw err;
  };

  await assert.rejects(
    youtube.scrape({ youtubeApiKey: 'key', platform: { channelId: 'UC_test' }, maxPosts: 2 }),
    /quota/i,
  );
});
