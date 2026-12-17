// Unit tests for Facebook view-count extraction on creator PROFILES.
//
// Creator/professional-mode profiles (e.g. "Elias Thorne III" — 13K followers,
// Follow button, Reels/Photos tabs) render video metrics differently from
// classic Pages: the feed often omits a "N views" label, uses "N plays" or
// "Viewed N times" wordings, or only carries the count inside the
// data-video-tracking JSON. These tests cover the pure parsing helpers that
// back the DOM extraction (_matchViewPhrase) and the tracking-JSON harvest
// (_readVtViews), plus the overlay's DOM-views-preserving behaviour.

const { test } = require('node:test');
const assert = require('node:assert');

const {
  _matchViewPhrase,
  _readVtViews,
  _overlayGraphMetrics,
} = require('../src/scrapers/facebook');

// ── _matchViewPhrase ─────────────────────────────────────────────────────────

test('matchViewPhrase: classic "N views" wording', () => {
  assert.equal(_matchViewPhrase('1,234 views'), '1,234');
  assert.equal(_matchViewPhrase('12K views'), '12K');
});

test('matchViewPhrase: icon/separator prefix is tolerated', () => {
  assert.equal(_matchViewPhrase('· 12K views'), '12K');
  assert.equal(_matchViewPhrase('Reel · 1,234 views'), '1,234');
});

test('matchViewPhrase: creator-profile "N plays" wording', () => {
  assert.equal(_matchViewPhrase('45.2K plays'), '45.2K');
  assert.equal(_matchViewPhrase('903 plays'), '903');
});

test('matchViewPhrase: "Viewed N times" wording (number before keyword)', () => {
  assert.equal(_matchViewPhrase('Viewed 1,234 times'), '1,234');
  assert.equal(_matchViewPhrase('Viewed 12K times'), '12K');
});

test('matchViewPhrase: photo/text posts (no number) never fabricate', () => {
  assert.equal(_matchViewPhrase('See more views of this product'), '');
  assert.equal(_matchViewPhrase('Photos'), '');
  assert.equal(_matchViewPhrase(''), '');
  assert.equal(_matchViewPhrase(null), '');
});

// ── _readVtViews ──────────────────────────────────────────────────────────────

test('readVtViews: pulls play_count from tracking JSON', () => {
  assert.equal(_readVtViews({ video_id: '9', play_count: 4821 }), 4821);
});

test('readVtViews: supports alternate key names', () => {
  assert.equal(_readVtViews({ viewCount: 100 }), 100);
  assert.equal(_readVtViews({ video_view_count: 250 }), 250);
  assert.equal(_readVtViews({ plays: 7 }), 7);
});

test('readVtViews: parses comma-formatted string counts', () => {
  assert.equal(_readVtViews({ play_count: '12,345' }), 12345);
});

test('readVtViews: returns null when JSON only carries ids', () => {
  assert.equal(_readVtViews({ video_id: '9', top_level_post_id: '5', page_id: '7' }), null);
  assert.equal(_readVtViews({}), null);
  assert.equal(_readVtViews(null), null);
});

test('readVtViews: ignores non-finite / negative values', () => {
  assert.equal(_readVtViews({ play_count: 'NaN' }), null);
  assert.equal(_readVtViews({ play_count: -5 }), null);
});

// ── overlay preserves DOM views when Graph insights are unavailable ────────────

test('overlay: keeps DOM view count when Graph views is 0 (missing insights scope)', () => {
  const domPosts = [
    { id: 'fb_a', url: 'https://www.facebook.com/p/posts/pfbidAAA', likes: 10, comments: 1, shares: 0, views: 8200 },
  ];
  const graphPosts = [
    { id: '1_2', permalink_url: 'https://www.facebook.com/p/posts/pfbidAAA', likes: 12, comments: 2, shares: 1, views: 0 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal(out[0].likes, 12, 'exact engagement still overlaid');
  assert.equal(out[0].views, 8200, 'DOM view count preserved over Graph 0');
  assert.equal(out[0].engagement_source, 'graph');
});

test('overlay: Graph views wins when present', () => {
  const domPosts = [
    { id: 'fb_a', url: 'https://www.facebook.com/p/posts/pfbidBBB', likes: 10, comments: 1, shares: 0, views: 8200 },
  ];
  const graphPosts = [
    { id: '1_2', permalink_url: 'https://www.facebook.com/p/posts/pfbidBBB', likes: 12, comments: 2, shares: 1, views: 9000 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.equal(out[0].views, 9000, 'exact Graph views replace rounded DOM views');
});
