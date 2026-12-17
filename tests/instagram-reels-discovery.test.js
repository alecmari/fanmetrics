'use strict';

// Reels-tab regression: the profile grid can omit a newly published Reel.
// Reels payloads use a compact mobile shape without username/taken_at, and can
// contain recommendation media. The collector must scope by the profile user
// id, merge complementary grid/Reels facts, then sort by hydrated timestamps
// before applying maxPosts.

const test = require('node:test');
const assert = require('node:assert/strict');

const { scrapeProfile, __test } = require('../src/scrapers/instagram-playwright-posts');
const { findOwnedReelNodes, dedupeAndFilterPosts, mediaNodeToPost, _isPinned } = __test;

function reel(code, ownerId, overrides = {}) {
  return {
    code,
    pk: code + '-pk',
    product_type: 'clips',
    media_type: 2,
    user: { pk: ownerId, id: ownerId },
    like_count: 10,
    comment_count: 2,
    ...overrides,
  };
}

test('Reels discovery scopes compact tab media to the profile user id', () => {
  const owned = reel('NCQIrbYqTR0', '69131776648', { play_count: 4215472 });
  const recommendation = reel('recommended', 'other-account', { play_count: 9999999 });
  const responses = [{ data: { feed: { items: [owned, recommendation] } } }];

  assert.deepEqual(
    findOwnedReelNodes(responses, '69131776648').map((node) => node.code),
    ['NCQIrbYqTR0'],
    'a recommendation without the profile owner id must never enter recent posts',
  );
  assert.deepEqual(findOwnedReelNodes(responses, null), [], 'ownerless Reels cannot be safely attributed');
});

test('combined grid and Reels candidates retain tab views and choose the newest hydrated Reel', () => {
  const gridCopy = reel('NCQIrbYqTR0', '69131776648', {
    taken_at: 1700000000,
    play_count: null,
  });
  const reelsCopy = reel('NCQIrbYqTR0', '69131776648', {
    // This stands in for the direct media-info timestamp hydration, which must
    // happen before dedupeAndFilterPosts sorts and the caller slices maxPosts.
    taken_at: 1757988390,
    play_count: 4215472,
  });
  const older = reel('older-reel', '69131776648', { taken_at: 1700000001, play_count: 15 });

  const selected = dedupeAndFilterPosts([gridCopy, older, reelsCopy], 'eliasthornemusic').slice(0, 1);
  assert.equal(selected[0].code, 'NCQIrbYqTR0');
  assert.equal(mediaNodeToPost(selected[0]).views, 4215472, 'a null direct/cache view must not erase the tab count');
});

test('a clips-tab pin remains excluded from the recent-post sample', () => {
  const pinned = reel('pinned-reel', '69131776648', { clips_tab_pinned_user_ids: ['69131776648'] });
  assert.equal(_isPinned(pinned), true);
  assert.deepEqual(dedupeAndFilterPosts([pinned], 'eliasthornemusic'), []);
});


function response(payload) {
  return {
    url: () => 'https://www.instagram.com/api/graphql',
    headers: () => ({ 'content-type': 'text/javascript' }),
    json: async () => payload,
  };
}

function withInstantTimers(work) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (cb, _ms, ...args) => real(cb, 0, ...args);
  return Promise.resolve().then(work).finally(() => { globalThis.setTimeout = real; });
}

function profileReelsPage({ reelsFailure = null, reelsAuth = false, reelsNoPayload = false, reelsEmpty = false, targetMissingDate = false } = {}) {
  const listeners = new Set();
  const owner = '69131776648';
  const grid = Array.from({ length: 20 }, (_, i) => ({
    code: 'grid' + i, pk: 'grid-pk-' + i, taken_at: 1700000000 - i,
    user: { username: 'eliasthornemusic' }, like_count: 1, comment_count: 1,
  }));
  const target = reel('NCQIrbYqTR0', owner, { play_count: 4215472 });
  const firstReels = [target, ...Array.from({ length: 11 }, (_, i) => reel('reel' + i, owner))];
  const secondReels = Array.from({ length: 8 }, (_, i) => reel('page2-' + i, owner));
  let navigation = 0;
  let currentUrl = 'https://www.instagram.com/eliasthornemusic/';
  let mediaCalls = 0;
  const emit = (payload) => { for (const fn of listeners) fn(response(payload)); };
  return {
    on(ev, fn) { if (ev === 'response') listeners.add(fn); },
    off(ev, fn) { listeners.delete(fn); },
    url: () => currentUrl,
    async goto(url) {
      navigation += 1;
      currentUrl = url;
      if (navigation === 1) {
        emit({ data: { user: {
          username: 'eliasthornemusic', pk: owner, id: owner, follower_count: 1,
          following_count: 2, media_count: 100, edge_owner_to_timeline_media: { edges: grid.map((node) => ({ node })) },
        } } });
      } else if (reelsFailure) {
        throw reelsFailure;
      } else if (reelsAuth) {
        currentUrl = 'https://www.instagram.com/accounts/login/';
      } else if (reelsNoPayload) {
        emit({ data: { user: { total_clips_count: 99 }, reels_tray: { items: [] }, fetch__XDTUserDict: { clips_connection: null } } });
      } else if (reelsEmpty) {
        emit({ data: { fetch__XDTUserDict: { clips_connection: { edges: [] } } } });
      } else {
        emit({ data: { fetch__XDTUserDict: { clips_connection: { edges: firstReels.map((node) => ({ node })) } } } });
      }
    },
    waitForResponse: () => new Promise(() => {}),
    async evaluate(fn) {
      const body = String(fn);
      if (body.includes('innerText')) return '';
      if (body.includes('/api/v1/media/')) {
        const isTarget = mediaCalls++ === 0;
        const isSecondPageNewest = mediaCalls === 13;
        return { items: [{
          like_count: isTarget ? 198464 : 1,
          comment_count: isTarget ? 661 : 1,
          play_count: isTarget ? 4215472 : 10,
          taken_at: isTarget ? (targetMissingDate ? null : 1757959590) : (isSecondPageNewest ? 1759000000 : 1690000000 - mediaCalls),
          media_type: 2, product_type: 'clips',
          caption: { text: isTarget ? 'Newest Reel caption' : (isSecondPageNewest ? 'Second page newest' : 'other reel') },
        }] };
      }
      if (body.includes('scrollTo') && !reelsEmpty) emit({ data: { fetch__XDTUserDict: { clips_connection: { edges: secondReels.map((node) => ({ node })) } } } });
      return undefined;
    },
  };
}

test('e2e scrapeProfile merges a paged Reels tab, hydrates it, and slices newest 20', async () => {
  const profile = await withInstantTimers(() => scrapeProfile(profileReelsPage(), 'eliasthornemusic', 20));
  assert.equal(profile.recentPosts.length, 20);
  assert.equal(profile.recentPosts[0].shortcode, 'page2-0', 'the second Reels page must be merged before newest-first slicing');
  const target = profile.recentPosts.find((post) => post.shortcode === 'NCQIrbYqTR0');
  assert.equal(target.caption, 'Newest Reel caption');
  assert.equal(target.views, 4215472);
  assert.equal(target.type, 'reel');
  assert.equal(new Set(profile.recentPosts.map((post) => post.shortcode)).size, 20);
  assert.equal(profile.reelsPartial, undefined, 'a complete Reels pass is not partial merely because it found more than maxPosts');
});

test('dedupeAndFilterPosts removes a prior duplicate when a later Reels copy marks it pinned', () => {
  const normal = reel('same-reel', '69131776648');
  const pinned = reel('same-reel', '69131776648', { clips_tab_pinned_user_ids: ['69131776648'] });
  assert.deepEqual(dedupeAndFilterPosts([normal, pinned], 'eliasthornemusic'), []);
});

test('e2e scrapeProfile reports an unresolved selected Reels date as partial', async () => {
  const profile = await withInstantTimers(() => scrapeProfile(profileReelsPage({ targetMissingDate: true }), 'eliasthornemusic', 20));
  assert.equal(profile.reelsPartial.unresolved_dates, 1);
});

test('findOwnedReelNodes excludes pins before the hydration/page target is counted', () => {
  const owner = '69131776648';
  const pinned = reel('pinned', owner, { clips_tab_pinned_user_ids: [owner] });
  const eligible = reel('eligible', owner);
  assert.deepEqual(findOwnedReelNodes([{ data: { clips: { items: [pinned, eligible] } } }], owner).map((node) => node.code), ['eligible']);
});

test('e2e scrapeProfile marks missing Reels payload partial while allowing a valid empty payload', async () => {
  const missing = await withInstantTimers(() => scrapeProfile(profileReelsPage({ reelsNoPayload: true }), 'eliasthornemusic', 20));
  assert.match(missing.reelsPartial.reason, /No Reels tab payload/);
  const empty = await withInstantTimers(() => scrapeProfile(profileReelsPage({ reelsEmpty: true }), 'eliasthornemusic', 20));
  assert.equal(empty.reelsPartial, undefined, 'an explicit empty clips_connection is a valid empty Reels tab');
});

test('e2e scrapeProfile marks a Reels navigation failure partial but keeps profile results', async () => {
  const profile = await withInstantTimers(() => scrapeProfile(
    profileReelsPage({ reelsFailure: new Error('reels unavailable') }), 'eliasthornemusic', 20,
  ));
  assert.match(profile.reelsPartial.reason, /reels unavailable/);
  assert.equal(profile.recentPosts.length, 20);
});

test('e2e scrapeProfile propagates Reels auth and cancellation', async () => {
  await assert.rejects(
    () => withInstantTimers(() => scrapeProfile(profileReelsPage({ reelsAuth: true }), 'eliasthornemusic', 20)),
    /INSTAGRAM_AUTH_REQUIRED/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => scrapeProfile(profileReelsPage(), 'eliasthornemusic', 20, controller.signal),
    (err) => err.code === 'CANCELLED',
  );
});
