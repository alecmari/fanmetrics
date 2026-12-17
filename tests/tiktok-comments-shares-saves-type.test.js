'use strict';

// Verifies that tiktok-comments _buildPostResult:
//  1. Derives `type` from post.type instead of hardcoding 'video'
//     (TikTok posts are tagged 'short' by the post scraper)
//  2. Carries shares/saves through from the cached post when present
//     (previously dropped because the cached-post mapping omitted them)
//
// Both behaviors caused the comment-scrape result envelope to disagree with
// the canonical post-history record.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

// Stub electron so the module can be required without a live app.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } },
};

// Load via __test export — _buildPostResult is re-exported there.
const tiktokComments = require('../src/scrapers/tiktok-comments');
const { _buildPostResult } = tiktokComments.__test;

test('_buildPostResult derives type from post.type, not hardcoded "video"', () => {
  const post = { id: 'abc', caption: 'test', date: '2026-01-01', type: 'short', likes: 100, comments: 5 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null);
  assert.equal(result.type, 'short', 'type should come from post.type, not hardcoded "video"');
});

test('_buildPostResult falls back to "video" when post.type is absent', () => {
  const post = { id: 'abc', caption: 'test', date: '2026-01-01', likes: 100, comments: 5 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null);
  assert.equal(result.type, 'video', 'should fall back to "video" when post has no type');
});

test('_buildPostResult carries shares when present on cached post', () => {
  const post = { id: 'abc', caption: '', date: '', type: 'short', likes: 10, comments: 2, shares: 7 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null);
  assert.equal(result.shares, 7, 'shares must be carried through from cached post');
});

test('_buildPostResult carries saves when present on cached post', () => {
  const post = { id: 'abc', caption: '', date: '', type: 'short', likes: 10, comments: 2, saves: 3 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null);
  assert.equal(result.saves, 3, 'saves must be carried through from cached post');
});

test('_buildPostResult omits shares/saves fields when absent on cached post (old behavior preserved)', () => {
  const post = { id: 'abc', caption: '', date: '', type: 'video', likes: 10, comments: 2 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null);
  assert.ok(!('shares' in result), 'shares must be absent when not on the cached post');
  assert.ok(!('saves' in result), 'saves must be absent when not on the cached post');
});

test('_buildPostResult stamps truncated:true when truncated arg is true', () => {
  const post = { id: 'abc', caption: '', date: '', type: 'video', likes: 10, comments: 200 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null, true);
  assert.equal(result.truncated, true, 'truncated flag must be set when cap is hit');
});

test('_buildPostResult does not include truncated when flag is false', () => {
  const post = { id: 'abc', caption: '', date: '', type: 'video', likes: 10, comments: 5 };
  const result = _buildPostResult(post, 'https://tiktok.com/@u/video/abc', [], null, false);
  assert.ok(!('truncated' in result), 'truncated must not be present when flag is false');
});

test('OLD behavior proof: hardcoded "video" type would disagree with post scraper "short" tag', () => {
  // Before the fix, _buildPostResult always emitted type:'video'.
  // The TikTok post scraper tags posts as 'short' (tiktok-posts.js).
  // This test documents the old disagreement.
  const typeFromPostScraper = 'short';
  const oldHardcodedType = 'video';
  assert.notEqual(typeFromPostScraper, oldHardcodedType,
    'old hardcoded type disagreed with post scraper — fix derives type from post.type');
});
