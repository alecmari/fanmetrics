// Unit tests for the Facebook Videos-tab view-count overlay (V5).
//
// Live-probe evidence (July 2026): the desktop Videos tab
// (facebook.com/<pageId>/videos/) embeds an SSR JSON payload with, per video,
// "canonical_uri_with_fallback" (carrying the video/reel id) followed within
// the same object by exact "play_count" / "post_play_count" integers — the
// numbers FB renders as "N views". The mobile surface the scraper reads never
// exposes them. These tests cover the pure helpers behind that overlay:
// _extractVideoPlayCounts (raw-HTML harvest), _deriveFbVideoId (permalink →
// video id), and _overlayVideoPlayCounts (fill semantics + provenance).
//
// Fixture snippets are trimmed captures from the live probe against
// DeliaMarshMusic (2026-07-05), with surrounding JSON structure preserved
// (escaped slashes, uri-before-count ordering, unicode escapes in slugs).

const { test } = require('node:test');
const assert = require('node:assert');

const {
  _extractVideoPlayCounts,
  _deriveFbVideoId,
  _overlayVideoPlayCounts,
} = require('../src/scrapers/facebook');

// ── fixtures ─────────────────────────────────────────────────────────────────

// Logged-in shape: canonical uri uses /reel/<id>/ (captured 2026-07-05).
const REEL_SHAPE_HTML = String.raw`{"cix_screen":null,"owner":{"__typename":"User","id":"100058241612540","delegate_page_id":"150871691625985"},"canonical_uri_with_fallback":"https:\/\/www.facebook.com\/reel\/1696549588213963\/","ChannelTabVideoLinkChannelId":{"__typename":"VirtualVideosChannel"},"publish_time":1783197438,"container_story":{"sponsor_tags":[],"id":"UzpfSTEwMDA1ODI0MTYxMjU0MDoxNDI2ODQyODk1OTMzNzUx"},"play_count":2545,"total_posts":1,"post_play_count":1030,"should_show_play_count":false,"savable_title":{"text":"Tonight! It’s ON!"}}`;

// Anonymous shape: canonical uri uses /<page>/videos/<slug>/<id>/ with unicode
// escapes in the slug (captured 2026-07-05, no cookies).
const VIDEOS_SLUG_SHAPE_HTML = String.raw`{"canonical_uri_with_fallback":"https:\/\/www.facebook.com\/DeliaMarshMusic\/videos\/tonight-its-on-happy-fourth-of-july-%EF%B8%8F\/1696549588213963\/","publish_time":1783197438,"play_count":2547,"total_posts":1,"post_play_count":1031,"should_show_play_count":false}` +
  String.raw`{"canonical_uri_with_fallback":"https:\/\/www.facebook.com\/DeliaMarshMusic\/videos\/upcoming-performances-events-yall\/990200700589419\/","publish_time":1781821312,"play_count":2181,"post_play_count":908}`;

// ── _extractVideoPlayCounts ──────────────────────────────────────────────────

test('extractVideoPlayCounts: /reel/<id>/ shape yields exact play_count + post_play_count', () => {
  const map = _extractVideoPlayCounts(REEL_SHAPE_HTML);
  assert.equal(map.size, 1);
  assert.deepEqual(map.get('1696549588213963'), { plays: 2545, postPlays: 1030 });
});

test('extractVideoPlayCounts: /videos/<slug>/<id>/ shape (anonymous capture) with multiple videos', () => {
  const map = _extractVideoPlayCounts(VIDEOS_SLUG_SHAPE_HTML);
  assert.equal(map.size, 2);
  assert.deepEqual(map.get('1696549588213963'), { plays: 2547, postPlays: 1031 });
  assert.deepEqual(map.get('990200700589419'), { plays: 2181, postPlays: 908 });
});

test('extractVideoPlayCounts: duplicate video objects keep the first count', () => {
  const map = _extractVideoPlayCounts(REEL_SHAPE_HTML + REEL_SHAPE_HTML.replace('2545', '9999'));
  assert.equal(map.size, 1);
  assert.equal(map.get('1696549588213963').plays, 2545);
});

test('extractVideoPlayCounts: uri without a following play_count contributes nothing', () => {
  const html = String.raw`{"canonical_uri_with_fallback":"https:\/\/www.facebook.com\/reel\/123\/","publish_time":1}`;
  assert.equal(_extractVideoPlayCounts(html).size, 0);
});

test('extractVideoPlayCounts: play_count outside the forward window is not matched', () => {
  const html =
    String.raw`{"canonical_uri_with_fallback":"https:\/\/www.facebook.com\/reel\/123\/"` +
    'x'.repeat(2500) + '"play_count":777}';
  assert.equal(_extractVideoPlayCounts(html).size, 0);
});

test('extractVideoPlayCounts: non-string / empty input returns empty map', () => {
  assert.equal(_extractVideoPlayCounts(null).size, 0);
  assert.equal(_extractVideoPlayCounts(undefined).size, 0);
  assert.equal(_extractVideoPlayCounts('').size, 0);
  assert.equal(_extractVideoPlayCounts(42).size, 0);
});

// ── _deriveFbVideoId ─────────────────────────────────────────────────────────

test('deriveFbVideoId: /videos/<id> permalink (scraper-built URL, no trailing slash)', () => {
  assert.equal(
    _deriveFbVideoId({ url: 'https://www.facebook.com/DeliaMarshMusic/videos/1706756413827174' }),
    '1706756413827174'
  );
});

test('deriveFbVideoId: /reel/<id>/ permalink with query string', () => {
  assert.equal(
    _deriveFbVideoId({ url: 'https://www.facebook.com/reel/1706756413827174/?surface_type=tab' }),
    '1706756413827174'
  );
});

test('deriveFbVideoId: /videos/<slug>/<id>/ canonical form', () => {
  assert.equal(
    _deriveFbVideoId({ url: 'https://www.facebook.com/DeliaMarshMusic/videos/tonight-its-on/1696549588213963/' }),
    '1696549588213963'
  );
});

test('deriveFbVideoId: non-video permalinks and missing URLs return null', () => {
  assert.equal(_deriveFbVideoId({ url: 'https://www.facebook.com/eliasthornemusic/posts/pfbid02EBZ' }), null);
  assert.equal(_deriveFbVideoId({ url: '' }), null);
  assert.equal(_deriveFbVideoId({}), null);
  assert.equal(_deriveFbVideoId(null), null);
});

// ── _overlayVideoPlayCounts ──────────────────────────────────────────────────

function mkPosts() {
  return [
    { id: 'v1', type: 'video', url: 'https://www.facebook.com/Delia/videos/111', views: null, likes: 5 },
    { id: 'r1', type: 'reel', url: 'https://www.facebook.com/reel/222/', views: 0, likes: 2 },
    { id: 'p1', type: 'post', url: 'https://www.facebook.com/Delia/posts/pfbid0xyz', views: null, likes: 9 },
    { id: 'g1', type: 'video', url: 'https://www.facebook.com/Delia/videos/333', views: 5000, engagement_source: 'graph' },
  ];
}

test('overlayVideoPlayCounts: fills null/0-view video posts, sets provenance', () => {
  const posts = mkPosts();
  const map = new Map([
    ['111', { plays: 2545, postPlays: 1030 }],
    ['222', { plays: 828, postPlays: null }],
  ]);
  const applied = _overlayVideoPlayCounts(posts, map);
  assert.equal(applied, 2);
  assert.equal(posts[0].views, 2545);
  assert.equal(posts[0].views_source, 'play_count');
  assert.equal(posts[0].views_post_plays, 1030);
  assert.equal(posts[1].views, 828);
  assert.equal(posts[1].views_source, 'play_count');
  assert.ok(!('views_post_plays' in posts[1]), 'null post_play_count must not fabricate a field');
});

test('overlayVideoPlayCounts: never touches non-video posts', () => {
  const posts = mkPosts();
  _overlayVideoPlayCounts(posts, new Map([['111', { plays: 1, postPlays: null }]]));
  assert.equal(posts[2].views, null);
  assert.ok(!('views_source' in posts[2]));
});

test('overlayVideoPlayCounts: an existing exact (Graph) view figure is never clobbered', () => {
  const posts = mkPosts();
  const applied = _overlayVideoPlayCounts(posts, new Map([['333', { plays: 10, postPlays: 3 }]]));
  assert.equal(applied, 0);
  assert.equal(posts[3].views, 5000);
  assert.ok(!('views_source' in posts[3]));
});

test('overlayVideoPlayCounts: empty map / bad inputs are no-ops returning 0', () => {
  assert.equal(_overlayVideoPlayCounts(mkPosts(), new Map()), 0);
  assert.equal(_overlayVideoPlayCounts(mkPosts(), null), 0);
  assert.equal(_overlayVideoPlayCounts(null, new Map([['1', { plays: 1, postPlays: null }]])), 0);
});
