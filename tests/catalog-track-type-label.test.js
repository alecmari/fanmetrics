'use strict';

// P6-D — catalog-track "Track" type-label parity.
//
// Spotify/YouTube Music streaming-catalog rows (old Apify-era catalog tracks:
// post_type NULL, streams stored as 'views') are structurally excluded from
// every LIST read model — post-history-read-model.js's
// STREAMING_CATALOG_BASE_PLATFORMS clause (post-history-read-model.test.js
// pins this: "spotify catalog rows excluded; only social post counted"), and
// the same exclusion in calendar/timeline read models. Content Library's
// list/grid modes can therefore never render one.
//
// post-detail-read-model.js does NOT apply that exclusion, so a catalog row
// is still reachable via a direct-by-id load (deep link/promo pill/legacy
// URL). This test asserts BOTH postTypeLabel implementations (library's list/
// grid twin, and post-detail's single-post twin) label an untyped
// spotify/youtubemusic row "Track" — not the generic "Post" fallback a
// streaming platform would otherwise fall into — so the label agrees
// wherever such a row could ever actually render.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadLibraryAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'library', 'adapter.js')
  );
}
async function loadPostAdapter() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'post', 'adapter.js')
  );
}

function installLibraryStub(post) {
  globalThis.window = {
    api: {
      v2: {
        postHistory: {
          load: async (accountId) => ({ accountId, total: 1, posts: [post] }),
        },
      },
    },
  };
}

function installPostDetailStub(post) {
  globalThis.window = {
    api: {
      v2: {
        postDetail: {
          load: async (accountId, postId) => ({
            post: {
              id: postId,
              platform: post.basePlatform,
              basePlatform: post.basePlatform,
              externalPostId: 'cat1',
              caption: post.caption,
              postType: post.postType || null,
              publishedAt: post.publishedAt || null,
              url: null,
              latest: { likes: 0, comments: 0, views: 128000, shares: null, saves: null, engagementRate: null, capturedAt: null },
            },
            chart: { xLabels: [], series: [], hasData: false },
            comments: [],
          }),
        },
      },
    },
  };
}

test('library adapter (Content Library list/grid): untyped spotify row labels "Track", not "Post"', async () => {
  const { loadPostsPageVM } = await loadLibraryAdapter();
  installLibraryStub({
    id: 1, platform: 'spotify', basePlatform: 'spotify', externalPostId: 'sp1',
    caption: 'catalog track', publishedAt: '2026-05-08T12:00:00Z', url: null,
    likes: 0, comments: 0, views: 128000, engagementRate: 0,
  });
  const vm = await loadPostsPageVM('artist-1', {});
  assert.equal(vm.posts[0].typeLabel, 'Track', 'untyped spotify catalog row → "Track"');
});

test('library adapter: untyped youtubemusic row labels "Track"', async () => {
  const { loadPostsPageVM } = await loadLibraryAdapter();
  installLibraryStub({
    id: 2, platform: 'youtubemusic', basePlatform: 'youtubemusic', externalPostId: 'ytm1',
    caption: 'catalog track', publishedAt: '2026-05-08T12:00:00Z', url: null,
    likes: 0, comments: 0, views: 40000, engagementRate: 0,
  });
  const vm = await loadPostsPageVM('artist-1', {});
  assert.equal(vm.posts[0].typeLabel, 'Track', 'untyped youtubemusic catalog row → "Track"');
});

test('library adapter: an untyped social platform (facebook) is unaffected — still "Post"', async () => {
  const { loadPostsPageVM } = await loadLibraryAdapter();
  installLibraryStub({
    id: 3, platform: 'facebook', basePlatform: 'facebook', externalPostId: 'fb1',
    caption: 'a real social post', publishedAt: '2026-05-08T12:00:00Z', url: null,
    likes: 4, comments: 1, views: null, engagementRate: 0,
  });
  const vm = await loadPostsPageVM('artist-1', {});
  assert.equal(vm.posts[0].typeLabel, 'Post', 'non-catalog untyped platform keeps the generic "Post" fallback');
});

test('post-detail adapter: untyped spotify catalog row (reachable via direct-id load, bypassing the list exclusion) labels "Track"', async () => {
  const { loadPostDetailVM } = await loadPostAdapter();
  installPostDetailStub({ basePlatform: 'spotify', caption: 'catalog track', postType: null });
  const vm = await loadPostDetailVM('artist-1', 999, {});
  assert.equal(vm.typeLabel, 'Track', 'post-detail direct-id load of a catalog row → "Track"');
});

test('post-detail adapter: untyped youtubemusic catalog row labels "Track"', async () => {
  const { loadPostDetailVM } = await loadPostAdapter();
  installPostDetailStub({ basePlatform: 'youtubemusic', caption: 'catalog track', postType: null });
  const vm = await loadPostDetailVM('artist-1', 1000, {});
  assert.equal(vm.typeLabel, 'Track', 'post-detail direct-id load of a YTM catalog row → "Track"');
});

test('post-detail adapter: an EXPLICIT post_type still wins over the catalog fallback (no regression)', async () => {
  const { loadPostDetailVM } = await loadPostAdapter();
  installPostDetailStub({ basePlatform: 'spotify', caption: 'a reel-tagged spotify row (hypothetical)', postType: 'reel' });
  const vm = await loadPostDetailVM('artist-1', 1001, {});
  assert.equal(vm.typeLabel, 'Reel', 'explicit post_type token still takes precedence over the base-platform fallback');
});
