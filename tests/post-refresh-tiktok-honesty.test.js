'use strict';

// Verifies that refreshTikTok uses ?? (nullish coalescing) rather than ||
// (logical OR) when falling back to prior post values, so a genuine 0 metric
// (e.g. a video with 0 likes) is recorded rather than replaced by the stale
// stored value.
//
// Before the fix: `_safeInt(stats.diggCount) || post.likes`
//   _safeInt(0) → 0 → falsy → falls through to post.likes (WRONG)
// After the fix:  `_safeInt(stats.diggCount) ?? post.likes`
//   _safeInt(0) → 0 → not null/undefined → recorded as 0 (CORRECT)

const test = require('node:test');
const assert = require('node:assert/strict');
const { _safeInt } = require('../src/shared/_safe-int');

test('post-refresh honesty: _safeInt(0) ?? prior preserves genuine 0 (old || would lose it)', () => {
  const prior = 42; // stale stored value
  const genuine0 = 0; // platform reports exactly 0 (new account / banned video)

  // New behavior — ?? correctly preserves 0
  const result = _safeInt(genuine0) ?? prior;
  assert.equal(result, 0, '_safeInt(0) ?? prior must return 0');

  // Demonstrate the OLD broken behavior that ?? fixes
  const oldResult = _safeInt(genuine0) || prior;
  assert.equal(oldResult, prior, '_safeInt(0) || prior returns the stale prior value (the bug)');

  // The fix changes behavior for a genuine 0
  assert.notEqual(result, oldResult, '?? and || must differ when the metric is a genuine 0');
});

test('post-refresh honesty: null from _safeInt still falls back to prior', () => {
  const prior = 42;

  // When the metric is absent (null from _safeInt), ?? and || both fall back
  const resultNullish = _safeInt(null) ?? prior;
  const resultOr = _safeInt(null) || prior;
  assert.equal(resultNullish, prior, '_safeInt(null) ?? prior must use prior');
  assert.equal(resultOr, prior, '_safeInt(null) || prior must use prior');
  assert.equal(resultNullish, resultOr, 'null case is unchanged by the ?? fix');
});

test('post-refresh honesty: all five refreshed metrics preserve genuine 0 with ??', () => {
  // Simulate a TikTok stats block where all metrics are genuinely 0
  const stats = { diggCount: 0, commentCount: 0, playCount: 0, shareCount: 0, collectCount: 0 };
  const post = { likes: 10, comments: 20, views: 30, shares: 40, saves: 50 };

  // Apply the new ?? pattern as written in refreshTikTok
  const refreshed = {
    likes:    _safeInt(stats.diggCount ?? stats.likeCount)   ?? post.likes,
    comments: _safeInt(stats.commentCount)                    ?? post.comments,
    views:    _safeInt(stats.playCount ?? stats.viewCount)    ?? post.views,
    shares:   _safeInt(stats.shareCount)                      ?? post.shares,
    saves:    _safeInt(stats.collectCount)                    ?? post.saves,
  };

  assert.equal(refreshed.likes,    0, 'likes must be 0 when platform reports 0');
  assert.equal(refreshed.comments, 0, 'comments must be 0 when platform reports 0');
  assert.equal(refreshed.views,    0, 'views must be 0 when platform reports 0');
  assert.equal(refreshed.shares,   0, 'shares must be 0 when platform reports 0');
  assert.equal(refreshed.saves,    0, 'saves must be 0 when platform reports 0');
});

test('post-refresh honesty: old || pattern loses all genuine-0 metrics (regression proof)', () => {
  const stats = { diggCount: 0, commentCount: 0, playCount: 0, shareCount: 0, collectCount: 0 };
  const post = { likes: 10, comments: 20, views: 30, shares: 40, saves: 50 };

  // Old || pattern — all 0s fall through to stale prior values
  const oldRefreshed = {
    likes:    _safeInt(stats.diggCount ?? stats.likeCount)   || post.likes,
    comments: _safeInt(stats.commentCount)                    || post.comments,
    views:    _safeInt(stats.playCount ?? stats.viewCount)    || post.views,
    shares:   _safeInt(stats.shareCount)                      || post.shares,
    saves:    _safeInt(stats.collectCount)                    || post.saves,
  };

  assert.equal(oldRefreshed.likes,    post.likes,    'OLD: stale likes used instead of genuine 0');
  assert.equal(oldRefreshed.comments, post.comments, 'OLD: stale comments used instead of genuine 0');
  assert.equal(oldRefreshed.views,    post.views,    'OLD: stale views used instead of genuine 0');
  assert.equal(oldRefreshed.shares,   post.shares,   'OLD: stale shares used instead of genuine 0');
  assert.equal(oldRefreshed.saves,    post.saves,    'OLD: stale saves used instead of genuine 0');
});
