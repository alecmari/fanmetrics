// HARD-001 regression: the Facebook scraper's in-page accumulator used to
// seed likes/comments/shares/views to the NUMBER 0, and extraction only ever
// ASSIGNED on a match — so a metric whose aria-label the scanner missed
// stayed at the seeded 0 forever, indistinguishable from a genuine zero.
// The Node-side normalizer then accepted that 0 via `Number.isFinite(0)`,
// which made the documented `else { views = null }` branch unreachable and
// fabricated "0 views" on photo/text posts (a metric that does not exist for
// them) and on ~77% of video rows whose label the DOM scan missed.
//
// The fix: seed the accumulator to null, and route every "have we already
// found this metric" guard through an explicit `== null` check so absence
// stays absent and a genuine 0 (e.g. "0 reacted") is never re-scanned over.
//
// extractPostsFromPage's extraction loop runs inside page.evaluate() (real
// browser context) and can't be unit-tested against a synthetic DOM without
// duplicating ~250 lines of extraction logic — this file follows the
// project's established pattern for that exact constraint (see
// facebook-32-fixes.test.js, facebook-artifact-caption-filter.test.js) and
// asserts against the source text. _overlayGraphMetrics runs in plain Node
// and is exported, so its null-preservation is covered behaviorally below.

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

const { _overlayGraphMetrics } = require('../src/scrapers/facebook');

const FB_SRC = fs.readFileSync(
  path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook.js'),
  'utf8'
);

// ── Accumulator seed ─────────────────────────────────────────────────────────

test('HARD-001: the in-page accumulator seeds all four metrics to null, not 0', () => {
  assert.ok(
    FB_SRC.includes(
      "cur = { dateLabel: label, dateEl: el, likes: null, comments: null, shares: null, views: null, url: '', postId: '', cover: '' };"
    ),
    'expected the per-post accumulator literal to seed likes/comments/shares/views to null'
  );
  // Guard against a partial fix that nulls some fields but leaves others at 0.
  assert.ok(
    !/cur = \{[^}]*:\s*0/.test(FB_SRC.match(/cur = \{[^}]*\};/)[0]),
    'no field in the accumulator seed literal may be a fabricated 0'
  );
});

// ── "already found" guards route through == null, not falsy ────────────────

test('HARD-001: the views-already-found guards check `== null`, not bare falsy', () => {
  assert.ok(
    FB_SRC.includes('if (cur.views == null) {'),
    'expected the aria-label view scan to guard on cur.views == null'
  );
  assert.ok(
    FB_SRC.includes('if (post.views == null) {'),
    'expected the span-text view fallback to guard on post.views == null'
  );
  assert.ok(
    FB_SRC.includes('if (posts[i].views == null) {'),
    'expected the video-tracking-JSON view backfill to guard on posts[i].views == null'
  );
});

// ── Graph overlay must not re-fabricate a 0 for a null DOM view count ──────

test('HARD-001: _overlayGraphMetrics preserves a null DOM view count when Graph reports nothing', () => {
  const domPosts = [
    // A photo/text post: the DOM scan correctly found no view count (null,
    // post-fix) — not the old fabricated 0.
    { id: 'fb_a', url: 'https://www.facebook.com/p/posts/pfbidCCC', likes: 10, comments: 1, shares: 0, views: null },
  ];
  const graphPosts = [
    // Graph insights also returned nothing usable (0 = missing read_insights scope).
    { id: '1_2', permalink_url: 'https://www.facebook.com/p/posts/pfbidCCC', likes: 12, comments: 2, shares: 1, views: 0 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.strictEqual(out[0].views, null, 'both sources absent → views stays null, never fabricated to 0');
});

test('HARD-001: _overlayGraphMetrics still lets a real Graph view count win over a null DOM value', () => {
  const domPosts = [
    { id: 'fb_a', url: 'https://www.facebook.com/p/posts/pfbidDDD', likes: 10, comments: 1, shares: 0, views: null },
  ];
  const graphPosts = [
    { id: '1_2', permalink_url: 'https://www.facebook.com/p/posts/pfbidDDD', likes: 12, comments: 2, shares: 1, views: 5000 },
  ];
  const out = _overlayGraphMetrics(domPosts, graphPosts);
  assert.strictEqual(out[0].views, 5000, 'a real Graph view count still overlays a null DOM value');
});

// ── Node-side normalizer's null branch is reachable (typing check itself is
// pure and doesn't require page.evaluate — verified by source, since the
// unexported extractPostsFromPage return-mapping isn't independently callable) ─

test('HARD-001: the normalizer\'s else branch (views = null) is the only path left once the seed is null', () => {
  assert.ok(
    /else\s*\{\s*\n\s*views = null;\s*\n\s*\}/.test(FB_SRC),
    'expected the typeof-string / typeof-finite-number / else-null branch to still assign null in the else arm'
  );
});
