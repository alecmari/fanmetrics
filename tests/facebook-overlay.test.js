// Unit tests for src/scrapers/facebook.js _overlayGraphMetrics (Bug 6.5).
//
// The DOM scrape produces posts with rounded aria-label engagement; the
// Graph API path returns exact integers. The overlay function matches by
// pfbid segment in the URL and copies exact metrics onto the DOM post,
// stamping `engagement_source: 'graph'` so downstream surfaces can label
// the row. Posts with no matching Graph entry must pass through untouched.

const { test } = require('node:test');
const assert = require('node:assert');

const { _overlayGraphMetrics } = require('../src/scrapers/facebook');

test('overlay: matches by pfbid segment in post URL', () => {
  const domPosts = [
    { id: 'fb_x', url: 'https://www.facebook.com/page/posts/pfbid0123abc', likes: 100, comments: 5, shares: 0, views: 0 },
  ];
  const graphPosts = [
    { id: '1_2', permalink_url: 'https://www.facebook.com/page/posts/pfbid0123abc?some=query', likes: 137, comments: 9, shares: 2, views: 1500 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal(out.length, 1);
  assert.equal(out[0].likes, 137);
  assert.equal(out[0].comments, 9);
  assert.equal(out[0].shares, 2);
  assert.equal(out[0].views, 1500);
  assert.equal(out[0].engagement_source, 'graph');
});

test('overlay: leaves unmatched DOM posts untouched (no engagement_source)', () => {
  const domPosts = [
    { id: 'fb_x', url: 'https://www.facebook.com/page/posts/pfbidAAA', likes: 100, comments: 5, shares: 0, views: 0 },
    { id: 'fb_y', url: 'https://www.facebook.com/page/posts/pfbidBBB', likes: 50, comments: 2, shares: 0, views: 0 },
  ];
  const graphPosts = [
    { id: '1_2', permalink_url: 'https://www.facebook.com/page/posts/pfbidAAA', likes: 137, comments: 9, shares: 2, views: 1500 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal(out[0].likes, 137);
  assert.equal(out[0].engagement_source, 'graph');
  // Second post — no match — must pass through with original values.
  assert.equal(out[1].likes, 50);
  assert.equal(out[1].engagement_source, undefined);
});

test('overlay: matches by id tail when pfbid URL is missing', () => {
  const domPosts = [
    { id: '99999', url: '', likes: 100, comments: 5, shares: 0, views: 0 },
  ];
  const graphPosts = [
    { id: '111_99999', permalink_url: '', likes: 42, comments: 0, shares: 0, views: 0 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal(out[0].likes, 42);
  assert.equal(out[0].engagement_source, 'graph');
});

test('overlay: does not mutate inputs', () => {
  const domPosts = [{ id: 'a', url: 'https://www.facebook.com/p/posts/pfbidA', likes: 1 }];
  const graphPosts = [{ id: '1_a', permalink_url: 'https://www.facebook.com/p/posts/pfbidA', likes: 99 }];
  _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal(domPosts[0].likes, 1, 'original DOM post must not be mutated');
});

test('overlay: empty inputs return empty array safely', () => {
  assert.deepEqual(_overlayGraphMetrics([], []), []);
  assert.deepEqual(_overlayGraphMetrics([], [{ id: '1_2', permalink_url: '' }]), []);
});

// D4 (DB-AUDIT §2): reaction-type breakdown (like/love/haha/wow/sad/angry)
// must be carried from the Graph post onto the DOM post so it survives into
// payload_json instead of being computed by facebook-graph.js then dropped.
test('overlay: carries gp.reactions onto the merged post when present', () => {
  const domPosts = [
    { id: 'fb_x', url: 'https://www.facebook.com/page/posts/pfbid0123abc', likes: 100, comments: 5, shares: 0, views: 0 },
  ];
  const graphPosts = [
    {
      id: '1_2',
      permalink_url: 'https://www.facebook.com/page/posts/pfbid0123abc',
      likes: 137, comments: 9, shares: 2, views: 1500,
      reactions: { like: 100, love: 30, haha: 5, wow: 1, sad: 0, angry: 1 },
    },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.deepEqual(out[0].reactions, { like: 100, love: 30, haha: 5, wow: 1, sad: 0, angry: 1 });
});

test('overlay: omits reactions key when Graph post carries none (never fabricate)', () => {
  const domPosts = [
    { id: 'fb_x', url: 'https://www.facebook.com/page/posts/pfbidNoReact', likes: 10, comments: 1, shares: 0, views: 0 },
  ];
  const graphPosts = [
    { id: '1_3', permalink_url: 'https://www.facebook.com/page/posts/pfbidNoReact', likes: 12, comments: 1, shares: 0, views: 0 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal('reactions' in out[0], false, 'reactions key must be absent, not an empty object');
});

test('overlay: unmatched DOM posts never gain a reactions key', () => {
  const domPosts = [
    { id: 'fb_y', url: 'https://www.facebook.com/page/posts/pfbidUnmatched', likes: 50, comments: 2, shares: 0, views: 0 },
  ];
  const graphPosts = [
    { id: '1_4', permalink_url: 'https://www.facebook.com/page/posts/pfbidOther', likes: 5, comments: 0, shares: 0, views: 0, reactions: { like: 5 } },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal('reactions' in out[0], false);
});
