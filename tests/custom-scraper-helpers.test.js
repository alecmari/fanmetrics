'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_MAX_POSTS,
  resolveMaxPosts,
  finalizeRecentPosts,
} = require('../src/scrapers/custom-scraper-helpers');

test('resolveMaxPosts defaults to enterprise 20-post window', () => {
  assert.equal(DEFAULT_MAX_POSTS, 20);
  assert.equal(resolveMaxPosts(undefined), 20);
  assert.equal(resolveMaxPosts(null), 20);
  assert.equal(resolveMaxPosts(''), 20);
});

test('resolveMaxPosts clamps invalid and oversized values', () => {
  assert.equal(resolveMaxPosts(-5), 20);
  assert.equal(resolveMaxPosts('7.9'), 7);
  assert.equal(resolveMaxPosts(999), 200);
});

test('finalizeRecentPosts deduplicates, merges richer metrics, and sorts newest first', () => {
  const posts = finalizeRecentPosts([
    {
      id: 'dupe',
      caption: 'short caption',
      date: '2026-04-10T12:00:00.000Z',
      likes: 10,
      comments: 1,
      views: 100,
      url: '',
      top_comments: [{ user: 'a', text: 'first', likes: 1 }],
    },
    {
      id: 'older',
      caption: 'older post',
      date: 'Apr 2, Public',
      likes: 5,
      comments: 0,
      views: 50,
      url: 'https://example.com/older',
    },
    {
      id: 'dupe',
      caption: 'a much longer caption for the same post',
      date: '2026-04-10T12:00:00.000Z',
      likes: 12,
      comments: 4,
      views: 150,
      url: 'https://example.com/dupe',
      top_comments: [{ user: 'b', text: 'second', likes: 2 }],
    },
    {
      id: 'newest',
      caption: 'newest post',
      date: '2026-04-12T09:00:00.000Z',
      likes: 1,
      comments: 1,
      views: 10,
      url: 'https://example.com/newest',
    },
  ], {
    maxPosts: 20,
    referenceDate: new Date('2026-04-15T12:00:00.000Z'),
  });

  assert.deepEqual(posts.map(post => post.id), ['newest', 'dupe', 'older']);
  assert.equal(posts[1].caption, 'a much longer caption for the same post');
  assert.equal(posts[1].likes, 12);
  assert.equal(posts[1].comments, 4);
  assert.equal(posts[1].views, 150);
  assert.equal(posts[1].url, 'https://example.com/dupe');
  assert.deepEqual(posts[1].top_comments, [
    { user: 'a', text: 'first', likes: 1 },
    { user: 'b', text: 'second', likes: 2 },
  ]);
});

test('finalizeRecentPosts returns the latest 20 posts by default', () => {
  const input = Array.from({ length: 25 }, (_, index) => ({
    id: `post-${index}`,
    caption: `post ${index}`,
    date: new Date(Date.UTC(2026, 3, 25 - index, 12, 0, 0)).toISOString(),
    likes: index,
  }));

  const posts = finalizeRecentPosts(input);

  assert.equal(posts.length, 20);
  assert.equal(posts[0].id, 'post-0');
  assert.equal(posts[19].id, 'post-19');
});
