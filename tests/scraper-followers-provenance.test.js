'use strict';

// Stage 1 (hardening, fix #1) — end-to-end provenance for the three scrapers
// that previously coerced an unresolved follower count to a fake 0. Stubs
// apify-client + logger via require.cache (same harness as
// spotify-monthly-listeners.test.js) and drives the real scrape() functions.
//
// Contract under test:
//   - twitter/bluesky: a drifted meta shape (no recognized follower field) must
//     emit followers:null + followers_source:'unknown' — never a fake 0.
//   - a legitimately reported value, INCLUDING an explicit 0 for a new account,
//     is preserved with NO 'unknown' source.
//   - spotify: an absent follower count resolves to null but is deliberately NOT
//     tagged 'unknown' (it must keep its source tier so a real monthly_listeners
//     update is not frozen); a present value is preserved.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const APIFY_PATH = require.resolve('apify-client', { paths: [path.join(__dirname, '..')] });
const LOGGER_PATH = require.resolve('../src/utils/logger');

let NEXT_ITEMS = [];

function makeFakeClient() {
  return {
    actor() { return { call: async () => ({ id: 'run1', defaultDatasetId: 'ds1' }) }; },
    run() { return { get: async () => ({ status: 'SUCCEEDED' }), abort: async () => {} }; },
    dataset() { return { listItems: async () => ({ items: NEXT_ITEMS }) }; },
  };
}

require.cache[APIFY_PATH] = {
  id: APIFY_PATH, filename: APIFY_PATH, loaded: true,
  exports: { ApifyClient: function ApifyClient() { return makeFakeClient(); } },
};
require.cache[LOGGER_PATH] = {
  id: LOGGER_PATH, filename: LOGGER_PATH, loaded: true,
  exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
};

// Simulate "electron/spotify/client failed to load" so the scraper's
// `if (spotifyClient && !spotifyClient.isConfigured())` guard short-circuits
// (null client = Apify fallback path). This matches the pre-WU-B9 behaviour
// where the electron/ tree wasn't present in plain node:test contexts, and
// exactly replicates what loadScraperWith(null) does in connector-spotify-web.test.js.
const SPOTIFY_CLIENT_PATH = require.resolve('../electron/spotify/client');
require.cache[SPOTIFY_CLIENT_PATH] = {
  id: SPOTIFY_CLIENT_PATH, filename: SPOTIFY_CLIENT_PATH, loaded: true, exports: null,
};

const twitter = require('../src/scrapers/twitter');
const spotify = require('../src/scrapers/spotify');

// Mock fetch for bluesky before requiring it
const FETCH_STATE = { queue: [] };
const mockFetch = {
  DEFAULT_TIMEOUT_MS: 15_000,
  _fetchWithTimeout: async () => {
    if (FETCH_STATE.queue.length > 0) {
      return FETCH_STATE.queue.shift();
    }
    throw new Error('No more mock responses');
  },
  isTransient: () => false,
  backoffDelay: () => 100,
};

require.cache[require.resolve('../electron/connectors/fetch')] = {
  id: require.resolve('../electron/connectors/fetch'),
  filename: require.resolve('../electron/connectors/fetch'),
  loaded: true,
  exports: mockFetch,
};

const bluesky = require('../src/scrapers/bluesky');

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// --- twitter ---------------------------------------------------------------

test('twitter: drifted meta (no follower field) -> followers null + source unknown, NOT a fake 0', async () => {
  NEXT_ITEMS = [{ id_str: '1', text: 'a tweet with no user/follower meta' }];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'ghost' }, maxPosts: 20 });
  assert.equal(out.followers, null);
  assert.equal(out.followers_source, 'unknown');
  assert.notEqual(out.followers, 0);
});

test('twitter: a real follower_count is preserved with NO unknown source', async () => {
  NEXT_ITEMS = [{ user: { follower_count: 4800 }, id_str: '1', text: 'x' }];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'real' }, maxPosts: 20 });
  assert.equal(out.followers, 4800);
  assert.equal(has(out, 'followers_source'), false);
});

test('twitter: a legitimate explicit 0 (new account) is preserved, not turned into unknown', async () => {
  NEXT_ITEMS = [{ user: { follower_count: 0 }, id_str: '1', text: 'x' }];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'newbie' }, maxPosts: 20 });
  assert.equal(out.followers, 0);
  assert.equal(has(out, 'followers_source'), false);
});

test('HARD-052 twitter: a tweet missing all metric fields yields likes/comments/views/shares/saves===null', async () => {
  // Drifted actor shape: a tweet that carries an id + text but NONE of the
  // metric fields. The honest value for each absent metric is null, never a
  // fabricated 0 (which would dilute averages and could clobber a real prior
  // value via DO UPDATE).
  NEXT_ITEMS = [
    { user: { follower_count: 100 } },
    { id_str: '99', text: 'bare tweet, no metrics' },
  ];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'driftx' }, maxPosts: 20 });
  const post = out.recent_posts.find((p) => p.id === '99');
  assert.ok(post, 'the bare tweet must survive (has id_str + text)');
  assert.equal(post.likes, null, 'absent likes must be null');
  assert.equal(post.comments, null, 'absent comments must be null');
  assert.equal(post.views, null, 'absent views must be null');
  assert.equal(post.shares, null, 'absent shares must be null');
  assert.equal(post.saves, null, 'saves must be null (Twitter has no save metric)');
});

test('HARD-052 twitter: drifted meta missing following/total_posts yields following/total_posts===null', async () => {
  NEXT_ITEMS = [{ id_str: '1', text: 'a tweet with no user/follower meta' }];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'ghost2' }, maxPosts: 20 });
  assert.equal(out.following, null, 'absent following must be null, not a fabricated 0');
  assert.equal(out.total_posts, null, 'absent total_posts must be null, not a fabricated 0');
});

test('HARD-052 twitter: a real provided metric (incl. explicit 0) is preserved, not nulled', async () => {
  NEXT_ITEMS = [
    { user: { follower_count: 100, following_count: 50, tweet_count: 3 } },
    { id_str: '7', text: 'engaged tweet', favorite_count: 12, reply_count: 0, view_count: 900, retweet_count: 4 },
  ];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'realx' }, maxPosts: 20 });
  const post = out.recent_posts.find((p) => p.id === '7');
  assert.equal(post.likes, 12);
  assert.equal(post.comments, 0, 'an explicit 0 reply_count is a real value — preserved');
  assert.equal(post.views, 900);
  assert.equal(post.shares, 4);
  assert.equal(out.following, 50);
  assert.equal(out.total_posts, 3);
});

test('HARD-052 twitter: a video tweet emits type:"video"', async () => {
  NEXT_ITEMS = [
    { user: { follower_count: 100 } },
    { id_str: '8', text: 'a clip', media: [{ type: 'video' }] },
    { id_str: '9', text: 'plain text tweet' },
  ];
  const out = await twitter.scrape({ apifyToken: 't', platform: { username: 'vidx' }, maxPosts: 20 });
  const vid = out.recent_posts.find((p) => p.id === '8');
  const plain = out.recent_posts.find((p) => p.id === '9');
  assert.equal(vid.type, 'video', 'a media:video tweet must carry type:"video"');
  assert.equal(has(plain, 'type'), false, 'a plain tweet must not carry a type field');
});

// --- bluesky ---------------------------------------------------------------

test('bluesky: drifted meta (no profile/follower field) -> followers null + source unknown', async () => {
  const profileNoDrift = { followersCount: null, followsCount: 0, postsCount: 0, handle: 'ghost', displayName: '' };
  const feedEmpty = { feed: [] };
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileNoDrift },
    { ok: true, status: 200, json: feedEmpty },
  ];
  const out = await bluesky.scrape({ platform: { username: 'ghost' }, maxPosts: 20 });
  assert.equal(out.followers, null);
  assert.equal(out.followers_source, 'unknown');
});

test('bluesky: a real followersCount stamps followers_source exact (rank 4, PARITY-CRITERIA §0.1)', async () => {
  const profileReal = { followersCount: 1200, followsCount: 500, postsCount: 100, handle: 'real', displayName: 'Real User' };
  const feedWithPosts = { feed: [{ post: { uri: 'at://did:plc:test/app.bsky.feed.post/123', record: { text: 'hi', createdAt: '2026-01-01T00:00:00Z' }, likeCount: 0, replyCount: 0, repostCount: 0, quoteCount: 0 } }] };
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileReal },
    { ok: true, status: 200, json: feedWithPosts },
  ];
  const out = await bluesky.scrape({ platform: { username: 'real' }, maxPosts: 20 });
  assert.equal(out.followers, 1200);
  // Non-null Bluesky followers must carry 'exact' (rank 4) per PARITY-CRITERIA §0.1.
  assert.equal(out.followers_source, 'exact');
});

// --- spotify ---------------------------------------------------------------

test('spotify: absent followers -> followers null, but NOT tagged unknown (tier must survive)', async () => {
  NEXT_ITEMS = [{ name: 'Ghost', monthlyListeners: 51000, topTracks: [] }];
  const out = await spotify.scrape({ apifyToken: 't', platform: { url: 'https://open.spotify.com/artist/x' } });
  assert.equal(out.followers, null);
  assert.equal(has(out, 'followers_source'), false, 'spotify must not drop its source tier on a blank follower count');
  assert.equal(out.monthly_listeners, 51000);
});

test('spotify: a present follower count is preserved', async () => {
  NEXT_ITEMS = [{ name: 'Real', followers: 1200, monthlyListeners: 50000, topTracks: [] }];
  const out = await spotify.scrape({ apifyToken: 't', platform: { url: 'https://open.spotify.com/artist/x' } });
  assert.equal(out.followers, 1200);
  assert.equal(has(out, 'followers_source'), false);
});
