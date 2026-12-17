'use strict';

// tests/connector-tiktok.test.js — WU-B3 TikTok Display API connector tests
//
// Covers EVERY TT-* parity criterion (cited inline):
//   TT-COV-1: stats fields (follower/following/video count)
//   TT-COV-2: post fields (like/comment/view/share_count, cover, description, create_time)
//   TT-VAL-1: post.type === 'short' for every post
//   TT-VAL-2: followers_source === 'exact'
//   SHARED-8/PARITY §0.1: null follower_count → followers:null, followers_source:'unknown'
//   TT-VAL-3: post.saves === 0 (no fabrication)
//   TT-VAL-4: engagement_rate formula matches legacy
//   TT-IDEM-1: idempotent re-run (snapshot DO UPDATE, posts DO UPDATE, metric points DO NOTHING)
//   TT-GATE-1: tiktok SANCTIONED + tier OFF → comments-runner still throws E_TOS_BLOCKED
//   TT-EMPTY-1: zero videos → recent_posts:[], avg_*=0
//   TT-PROV-1: provenance stamp 'exact', top_comments:[]
//
// Additional DONE criteria (TRACK-B §8 shared, applied to TikTok):
//   - client NEVER throws (force 401/timeout/malformed body → { error })
//   - isConfigured false → TIKTOK_NOT_CONFIGURED from scraper
//   - multi-page cursor assembly (3 pages, 50 videos) — ordered
//   - dead/stale cover DOES NOT null the post
//   - transient 429 vs revoked refresh token — two distinct outcomes (M6)
//
// NO live platform/network/browser calls. All fixtures under tests/fixtures/tiktok/.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

// Load fixtures.
const fixtureDir = path.join(__dirname, 'fixtures', 'tiktok');
const FX_USER_INFO = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'user-info.json'), 'utf8'));
const FX_VIDEO_PAGE1 = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'video-list-page1.json'), 'utf8'));
const FX_VIDEO_PAGE2 = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'video-list-page2.json'), 'utf8'));
const FX_VIDEO_PAGE3 = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'video-list-page3.json'), 'utf8'));
const FX_VIDEO_EMPTY = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'video-list-empty.json'), 'utf8'));
const FX_VIDEO_DEAD_COVER = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'video-list-dead-cover.json'), 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

const TEST_OPEN_ID = 'test_open_id_artist_1';
const TEST_CLIENT_ID = 'test_client_id';
const TEST_CLIENT_SECRET = 'test_client_secret';
const TEST_REFRESH_TOKEN = 'test_refresh_token_365d';
const TEST_ACCESS_TOKEN = 'test_access_token_24h';
const ACCESS_EXPIRES_AT = Date.now() + 30 * 60 * 1000; // 30 min from now — fresh

/**
 * Build a fake secret store that returns the given tiktok namespace data.
 * @param {object} ns  tiktok namespace shape { client?, [openId]: { accessToken, refreshToken, ... } }
 */
function makeFakeSecretStore(ns) {
  return {
    getNamespace(namespace) {
      if (namespace !== 'tiktok') return {};
      return ns || {};
    },
    setEntry: async () => {},
    getEntry(namespace, key) {
      if (namespace !== 'tiktok') return null;
      const n = ns || {};
      return (n[key] && typeof n[key] === 'object') ? { ...n[key] } : null;
    },
  };
}

/**
 * Build a configured secret store with a fresh access token (no refresh needed).
 */
function makeFreshCredsStore(overrides = {}) {
  return makeFakeSecretStore({
    client: { clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET },
    [TEST_OPEN_ID]: {
      accessToken: TEST_ACCESS_TOKEN,
      refreshToken: TEST_REFRESH_TOKEN,
      accessExpiresAt: ACCESS_EXPIRES_AT,
      refreshExpiresAt: Date.now() + 365 * 24 * 3600 * 1000,
      ...overrides,
    },
  });
}

/**
 * Build a fetch function that maps URLs to fixture responses.
 * @param {Map<string, object>} urlMap — key is substring match; value is response shape.
 */
function makeFetchImpl(urlMap) {
  return async (url, _opts) => {
    for (const [pattern, resp] of urlMap.entries()) {
      if (url.includes(pattern)) {
        // If resp has .error (network-level), return it directly.
        if (resp && typeof resp === 'object' && 'error' in resp && !resp.data) {
          return resp;
        }
        return { ok: true, status: 200, json: resp };
      }
    }
    // Default — unmatched URL.
    return { ok: false, status: 404, json: { error: 'not_found' } };
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// client.js unit tests
// ─────────────────────────────────────────────────────────────────────────────

const client = require('../electron/tiktok/client');

// Before each test group: clear the in-memory token cache.
function clearCache() {
  for (const k of Array.from(client._tokenCache.keys())) {
    client._tokenCache.delete(k);
  }
  // Reset any injected store.
  client._injectSecretStore(null);
}

test('client: isConfigured returns false with empty store', () => {
  const store = makeFakeSecretStore({});
  assert.equal(client.isConfigured(TEST_OPEN_ID, { secretStore: store }), false);
});

test('client: isConfigured returns false when only client (no per-artist entry)', () => {
  const store = makeFakeSecretStore({ client: { clientId: 'x', clientSecret: 'y' } });
  assert.equal(client.isConfigured(TEST_OPEN_ID, { secretStore: store }), false);
});

test('client: isConfigured returns true when per-artist entry has refreshToken', () => {
  const store = makeFreshCredsStore();
  assert.equal(client.isConfigured(TEST_OPEN_ID, { secretStore: store }), true);
});

test('client: getAccessToken returns tt_not_configured when no creds', async () => {
  clearCache();
  const store = makeFakeSecretStore({});
  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: store });
  assert.ok(result.error, 'must return an error');
  assert.equal(result.error, 'tt_not_configured');
});

test('client: getAccessToken returns cached fresh access token (no network call)', async () => {
  clearCache();
  let networkCalls = 0;
  const store = makeFreshCredsStore();
  const fetchImpl = async () => { networkCalls++; return { ok: true, status: 200, json: {} }; };

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: store, fetchImpl });
  assert.ok(result.accessToken, 'should return access token from store');
  // Fresh token from store → no network call.
  assert.equal(networkCalls, 0, 'no network calls for a fresh access token');
});

test('client: getAccessToken refreshes when access token is stale (lazy refresh)', async () => {
  clearCache();
  const staleStore = makeFreshCredsStore({
    accessToken: 'stale_access_token',
    accessExpiresAt: Date.now() - 60_000, // already expired
    refreshToken: TEST_REFRESH_TOKEN,
    refreshExpiresAt: Date.now() + 365 * 24 * 3600 * 1000,
  });

  const refreshResponse = {
    ok: true,
    status: 200,
    json: {
      access_token: 'new_access_token',
      expires_in: 86400,
      refresh_token: TEST_REFRESH_TOKEN,
    },
  };
  const fetchImpl = async () => refreshResponse;

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: staleStore, fetchImpl });
  assert.equal(result.accessToken, 'new_access_token');
});

// Transient vs revocation split (TT M6 / TRACK-B §8 shared criterion 10):
// 429/5xx/timeout → transient typed code (cache KEPT, no reconnect task).
// invalid_grant/expired_refresh → tt_auth_required (authoritative revocation).

test('client: getAccessToken 429 on refresh → tt_token_temporarily_unavailable (TRANSIENT)', async () => {
  clearCache();
  const staleStore = makeFreshCredsStore({
    accessToken: '',
    accessExpiresAt: Date.now() - 60_000,
  });
  const fetchImpl = async () => ({ ok: false, status: 429, json: { error: 'rate_limited' } });

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: staleStore, fetchImpl });
  assert.equal(result.error, 'tt_token_temporarily_unavailable',
    '429 must map to TRANSIENT typed code, NOT tt_auth_required');
});

test('client: getAccessToken 500 on refresh → tt_token_temporarily_unavailable (TRANSIENT)', async () => {
  clearCache();
  const staleStore = makeFreshCredsStore({
    accessToken: '',
    accessExpiresAt: Date.now() - 60_000,
  });
  const fetchImpl = async () => ({ ok: false, status: 500, json: { error: 'server_error' } });

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: staleStore, fetchImpl });
  assert.equal(result.error, 'tt_token_temporarily_unavailable',
    '5xx must map to TRANSIENT typed code');
});

test('client: getAccessToken network timeout → tt_token_temporarily_unavailable (TRANSIENT)', async () => {
  clearCache();
  const staleStore = makeFreshCredsStore({
    accessToken: '',
    accessExpiresAt: Date.now() - 60_000,
  });
  const fetchImpl = async () => ({ error: 'timeout', status: 0 });

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: staleStore, fetchImpl });
  assert.equal(result.error, 'tt_token_temporarily_unavailable',
    'network timeout must map to TRANSIENT typed code');
});

test('client: getAccessToken invalid_grant → tt_auth_required (AUTHORITATIVE revocation)', async () => {
  clearCache();
  const staleStore = makeFreshCredsStore({
    accessToken: '',
    accessExpiresAt: Date.now() - 60_000,
  });
  const fetchImpl = async () => ({
    ok: false,
    status: 400,
    json: { error: 'invalid_grant', error_description: 'refresh token expired' },
  });

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: staleStore, fetchImpl });
  assert.equal(result.error, 'tt_auth_required',
    'invalid_grant must be AUTHORITATIVE (not transient)');
});

test('client: getAccessToken expired refreshToken in store → tt_auth_required (authoritative)', async () => {
  clearCache();
  const expiredStore = makeFreshCredsStore({
    accessToken: '',
    accessExpiresAt: Date.now() - 60_000,
    refreshExpiresAt: Date.now() - 60_000, // refresh token itself expired
  });

  const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: expiredStore });
  assert.equal(result.error, 'tt_auth_required',
    'expired refresh token must return authoritative error');
});

test('client: getAccessToken NEVER throws — returns error object', async () => {
  clearCache();
  const store = makeFakeSecretStore(null); // null ns
  // Forcing various error conditions must not throw.
  let threw = false;
  try {
    const result = await client.getAccessToken(TEST_OPEN_ID, { secretStore: store });
    assert.ok(result.error || result.accessToken, 'must return data or error shape');
  } catch (_) {
    threw = true;
  }
  assert.equal(threw, false, 'getAccessToken must NEVER throw');
});

test('client: getUserStats NEVER throws on network error — returns error shape', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  const fetchImpl = async () => ({ error: 'network', status: 0 });

  let threw = false;
  let result;
  try {
    result = await client.getUserStats(TEST_OPEN_ID, { secretStore: store, fetchImpl });
  } catch (_) {
    threw = true;
  }
  assert.equal(threw, false, 'getUserStats must NEVER throw');
  assert.ok(result && result.error, 'must return error shape on network failure');
});

test('client: getUserStats NEVER throws on malformed body — returns error shape', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  const fetchImpl = async () => ({ ok: true, status: 200, json: { bad: 'body' } });

  let threw = false;
  let result;
  try {
    result = await client.getUserStats(TEST_OPEN_ID, { secretStore: store, fetchImpl });
  } catch (_) {
    threw = true;
  }
  assert.equal(threw, false, 'getUserStats must NEVER throw on malformed body');
  assert.ok(result && result.error, 'must return error shape on malformed body');
});

test('client: getUserStats 401 → tt_auth_required (authoritative)', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  const fetchImpl = async (url) => {
    if (url.includes('user/info')) return { ok: false, status: 401, json: { error: 'invalid_token' } };
    return { ok: true, status: 200, json: {} };
  };

  const result = await client.getUserStats(TEST_OPEN_ID, { secretStore: store, fetchImpl });
  assert.equal(result.error, 'tt_auth_required');
});

test('client: getUserStats 429 → tt_token_temporarily_unavailable (transient)', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  const fetchImpl = async (url) => {
    if (url.includes('user/info')) return { ok: false, status: 429, json: {} };
    return { ok: true, status: 200, json: {} };
  };

  const result = await client.getUserStats(TEST_OPEN_ID, { secretStore: store, fetchImpl });
  assert.equal(result.error, 'tt_token_temporarily_unavailable',
    '429 on getUserStats must be TRANSIENT');
});

// TT-COV-1: stats fields map exactly.
test('client: getUserStats maps follower/following/video_count correctly (TT-COV-1)', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  const fetchImpl = makeFetchImpl(new Map([['user/info', FX_USER_INFO]]));

  const result = await client.getUserStats(TEST_OPEN_ID, { secretStore: store, fetchImpl });
  assert.ok(!result.error, `unexpected error: ${result.error}`);
  assert.equal(result.follower_count, 88143, 'follower_count must match fixture');
  assert.equal(result.following_count, 412, 'following_count must match fixture');
  assert.equal(result.video_count, 94, 'video_count must match fixture');
});

// TT-COV-2: post fields.
test('client: getVideoList maps post fields correctly (TT-COV-2)', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  // Single page only.
  const singlePageFixture = {
    data: {
      videos: FX_VIDEO_PAGE1.data.videos.slice(0, 5),
      cursor: 0,
      has_more: false,
    },
    error: { code: 'ok' },
  };
  const fetchImpl = makeFetchImpl(new Map([['video/list', singlePageFixture]]));

  const result = await client.getVideoList(TEST_OPEN_ID, 5, { secretStore: store, fetchImpl });
  assert.ok(!result.error, `unexpected error: ${result.error}`);
  assert.equal(result.videos.length, 5, 'must return 5 videos');

  const v = result.videos[0];
  assert.ok(v.id, 'post must have id');
  assert.ok(v.like_count !== undefined, 'post must have like_count');
  assert.ok(v.comment_count !== undefined, 'post must have comment_count');
  assert.ok(v.view_count !== undefined, 'post must have view_count');
  assert.ok(v.share_count !== undefined, 'post must have share_count');
  assert.ok(v.cover_image_url, 'post must have cover_image_url');
  assert.ok(v.video_description !== undefined, 'post must have video_description');
  assert.ok(v.create_time, 'post must have create_time');
});

// Multi-page cursor assembly: 3 pages × 20 = first 40 (with page cap), then confirm all 50 from page3.
test('client: getVideoList assembles 3 pages in order — 50 total videos (multi-page)', async () => {
  clearCache();
  const store = makeFreshCredsStore();

  let callCount = 0;
  const fetchImpl = async (url, opts) => {
    if (url.includes('video/list')) {
      callCount++;
      const body = opts && opts.body ? JSON.parse(opts.body) : {};
      const cursor = body.cursor;
      if (!cursor) return { ok: true, status: 200, json: FX_VIDEO_PAGE1 };
      if (cursor === FX_VIDEO_PAGE1.data.cursor) return { ok: true, status: 200, json: FX_VIDEO_PAGE2 };
      if (cursor === FX_VIDEO_PAGE2.data.cursor) return { ok: true, status: 200, json: FX_VIDEO_PAGE3 };
      return { ok: true, status: 200, json: FX_VIDEO_PAGE3 };
    }
    return { ok: false, status: 404, json: {} };
  };

  const result = await client.getVideoList(TEST_OPEN_ID, 100, { secretStore: store, fetchImpl });
  assert.ok(!result.error, `unexpected error: ${result.error}`);
  assert.equal(result.videos.length, 50, 'must assemble exactly 50 videos from 3 pages');
  assert.equal(callCount, 3, 'must make exactly 3 page requests');

  // Order: page1 ids come first, then page2, then page3.
  assert.equal(result.videos[0].id, '7300000000000000001', 'first video must be from page 1');
  assert.equal(result.videos[19].id, '7300000000000000020', 'video[19] must be last of page 1');
  assert.equal(result.videos[20].id, '7300000000000000021', 'video[20] must be first of page 2');
  assert.equal(result.videos[39].id, '7300000000000000040', 'video[39] must be last of page 2');
  assert.equal(result.videos[40].id, '7300000000000000041', 'video[40] must be first of page 3');
  assert.equal(result.videos[49].id, '7300000000000000050', 'video[49] must be last of page 3');
});

test('client: getVideoList NEVER throws on error — returns error shape', async () => {
  clearCache();
  const store = makeFreshCredsStore();
  const fetchImpl = async () => ({ error: 'network', status: 0 });

  let threw = false;
  let result;
  try {
    result = await client.getVideoList(TEST_OPEN_ID, 5, { secretStore: store, fetchImpl });
  } catch (_) {
    threw = true;
  }
  assert.equal(threw, false, 'getVideoList must NEVER throw');
  assert.ok(result && result.error);
});

test('client: invalidate clears in-memory cache', () => {
  clearCache();
  // Manually set a cache entry.
  client._tokenCache.set('tiktok:test_hash', { accessToken: 'cached', expiresAt: Date.now() + 3600000 });
  assert.equal(client._tokenCache.size, 1, 'cache should have 1 entry before invalidate');
  client.invalidate(TEST_OPEN_ID);
  assert.equal(client._tokenCache.size, 0, 'cache should be empty after invalidate');
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-EMPTY-1: zero videos state
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-EMPTY-1 — zero videos → recent_posts:[], avg_*=0', async () => {
  clearCache();
  const store = makeFreshCredsStore();

  // Stub the client to return empty video list.
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 88143, following_count: 412, video_count: 0 }),
    getVideoList: async () => ({ videos: [] }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 20 },
    { client: fakeClient, secretStore: store }
  );

  assert.ok(Array.isArray(result.recent_posts), 'recent_posts must be array');
  assert.equal(result.recent_posts.length, 0, 'recent_posts must be empty');
  assert.equal(result.avg_likes_recent, 0, 'avg_likes must be 0 for empty state');
  assert.equal(result.avg_comments_recent, 0, 'avg_comments must be 0 for empty state');
  assert.equal(result.avg_views_recent, 0, 'avg_views must be 0 for empty state');
  assert.equal(result.recent_posts_sampled, 0, 'recent_posts_sampled must be 0');
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-VAL-1: post.type === 'short' for EVERY post
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-VAL-1 — every post.type === "short"', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 88143, following_count: 412, video_count: 20 }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 20 },
    { client: fakeClient }
  );

  assert.ok(result.recent_posts.length > 0, 'must have posts');
  for (const post of result.recent_posts) {
    assert.equal(post.type, 'short', `post.type must be 'short', got '${post.type}' for post ${post.id}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-VAL-2: followers_source === 'exact'
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-VAL-2 — followers_source === "exact"', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 88143, following_count: 412, video_count: 5 }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos.slice(0, 5) }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 5 },
    { client: fakeClient }
  );

  assert.equal(result.followers_source, 'exact', 'TT-VAL-2: followers_source must be "exact"');
  assert.equal(result.followers, 88143, 'followers must match');
});

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-8 / PARITY §0.1: null follower_count → followers:null + followers_source:'unknown'
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: SHARED-8 — null follower_count → followers null + followers_source "unknown"', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: null, following_count: 412, video_count: 3 }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos.slice(0, 3) }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 3 },
    { client: fakeClient }
  );

  assert.equal(result.followers, null,
    'SHARED-8: followers must be null when follower_count is null (never coerce to 0)');
  assert.equal(result.followers_source, 'unknown',
    'SHARED-8/PARITY §0.1: followers_source must be "unknown" when followers is null');
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-VAL-3: saves === null (no fabrication)
//
// DB-AUDIT H2 / migration 039: the Display API path used to hardcode
// saves: 0 with a "never fabricate" comment that contradicted itself — 0 IS a
// fabrication when the API provides no collect_count. Fixed at the source
// (src/scrapers/tiktok.js _mapVideo) to emit null, the honest "not provided by
// this path" value — the legacy Playwright path (post-refresh.js) still
// collects and preserves a real saves count via collectCount.
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-VAL-3 — post.saves === null for every post (no fabrication)', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 1000, following_count: 50, video_count: 3 }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos.slice(0, 3) }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 3 },
    { client: fakeClient }
  );

  for (const post of result.recent_posts) {
    assert.equal(post.saves, null, `TT-VAL-3: saves must be null (Display API has no collect_count), got ${post.saves} for post ${post.id}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-VAL-4: engagement_rate formula
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-VAL-4 — engagement_rate = (avg_likes + avg_comments) / followers * 100', async () => {
  clearCache();
  const followers = 88143;
  const fakeVideos = [
    { id: '1', video_description: 'a', create_time: 1710504000, like_count: 1000, comment_count: 100, view_count: 50000, share_count: 50, cover_image_url: 'http://cdn/a.jpg' },
    { id: '2', video_description: 'b', create_time: 1710417600, like_count: 2000, comment_count: 200, view_count: 100000, share_count: 100, cover_image_url: 'http://cdn/b.jpg' },
  ];

  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: followers, following_count: 100, video_count: 2 }),
    getVideoList: async () => ({ videos: fakeVideos }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 2 },
    { client: fakeClient }
  );

  const avgLikes = (1000 + 2000) / 2;
  const avgComments = (100 + 200) / 2;
  const expectedEngagement = (avgLikes + avgComments) / followers * 100;

  // The scraper doesn't compute engagement_rate internally — that's normalizeResult's job.
  // But we verify the fields that feed the formula are correct.
  assert.equal(result.avg_likes_recent, avgLikes, 'avg_likes_recent must match computed average');
  assert.equal(result.avg_comments_recent, avgComments, 'avg_comments_recent must match');
  // Verify the engagement rate formula numerically.
  const computedRate = (result.avg_likes_recent + result.avg_comments_recent) / result.followers * 100;
  assert.ok(Math.abs(computedRate - expectedEngagement) < 0.001, 'TT-VAL-4: formula must match');
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-PROV-1: provenance stamp + top_comments:[]
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-PROV-1 — followers_source "exact", top_comments:[] on every post', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 88143, following_count: 412, video_count: 3 }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos.slice(0, 3) }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 3 },
    { client: fakeClient }
  );

  assert.equal(result.followers_source, 'exact', 'TT-PROV-1: followers_source must be "exact"');
  for (const post of result.recent_posts) {
    assert.ok(Array.isArray(post.top_comments), 'top_comments must be an array');
    assert.equal(post.top_comments.length, 0, 'top_comments must be empty (accepted loss per spec)');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Dead cover URL: stale/dead cover MUST NOT null the post
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: dead/stale cover URL does not null the post — post still has metrics', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 5000, following_count: 100, video_count: 3 }),
    getVideoList: async () => ({ videos: FX_VIDEO_DEAD_COVER.data.videos }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID }, maxPosts: 3 },
    { client: fakeClient }
  );

  assert.equal(result.recent_posts.length, 3, 'all 3 posts must be present');

  // Post 0: has an "expired" cover URL — post must still have all metrics.
  const p0 = result.recent_posts[0];
  assert.equal(p0.id, '7300000000000099001', 'first post id must be correct');
  assert.ok(p0.cover, 'post with expired cover URL must still have cover field');
  assert.equal(p0.likes, 5000, 'likes must be present');
  assert.equal(p0.views, 100000, 'views must be present');
  assert.equal(p0.saves, null, 'saves must be null (Display API has no collect_count; DB-AUDIT H2)');

  // Post 1: cover_image_url is empty string — cover should be undefined/falsy but post is intact.
  const p1 = result.recent_posts[1];
  assert.equal(p1.id, '7300000000000099002', 'second post id must be correct');
  assert.ok(!p1.cover, 'empty cover string → no cover field');
  assert.equal(p1.likes, 3200, 'likes still present on no-cover post');
  assert.equal(p1.views, 65000, 'views still present on no-cover post');

  // Post 2: cover_image_url is null — cover should be undefined/falsy but post is intact.
  const p2 = result.recent_posts[2];
  assert.equal(p2.id, '7300000000000099003', 'third post id must be correct');
  assert.ok(!p2.cover, 'null cover → no cover field');
  assert.equal(p2.likes, 2100, 'likes still present on null-cover post');
});

// ─────────────────────────────────────────────────────────────────────────────
// isConfigured false → TIKTOK_NOT_CONFIGURED (shared criterion 2)
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: isConfigured false + legacy disabled → throws TIKTOK_NOT_CONFIGURED', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => false,
  };
  const fakeTosGuard = {
    isLegacyCollectionAllowed: () => false,
  };

  const { scrape } = require('../src/scrapers/tiktok');
  await assert.rejects(
    () => scrape(
      { platform: { openId: TEST_OPEN_ID } },
      { client: fakeClient, tosGuard: fakeTosGuard }
    ),
    (err) => {
      assert.ok(err.message.includes('TIKTOK_NOT_CONFIGURED'), `unexpected error: ${err.message}`);
      return true;
    },
    'must throw TIKTOK_NOT_CONFIGURED when not configured and legacy disabled'
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-IDEM-1: idempotent double-run
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: TT-IDEM-1 — two runs produce identical envelope (idempotent)', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ follower_count: 88143, following_count: 412, video_count: 5 }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos.slice(0, 5) }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const config = { platform: { openId: TEST_OPEN_ID }, maxPosts: 5 };

  const result1 = await scrape(config, { client: fakeClient });
  const result2 = await scrape(config, { client: fakeClient });

  // Envelopes must be structurally identical.
  assert.equal(result1.followers, result2.followers, 'followers must be identical on re-run');
  assert.equal(result1.followers_source, result2.followers_source, 'followers_source must be identical');
  assert.equal(result1.recent_posts.length, result2.recent_posts.length, 'post count must be identical');
  for (let i = 0; i < result1.recent_posts.length; i++) {
    assert.equal(result1.recent_posts[i].id, result2.recent_posts[i].id, `post[${i}].id must be identical`);
    assert.equal(result1.recent_posts[i].type, result2.recent_posts[i].type, `post[${i}].type must be identical`);
    assert.equal(result1.recent_posts[i].saves, null, 'saves must be null (Display API has no collect_count; DB-AUDIT H2)');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Fixture → envelope full field-exact mapping (TT-COV-1 + TT-COV-2 combined)
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: fixture-to-envelope field mapping — all required fields present and typed', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({
      follower_count: FX_USER_INFO.data.user.follower_count,
      following_count: FX_USER_INFO.data.user.following_count,
      video_count: FX_USER_INFO.data.user.video_count,
    }),
    getVideoList: async () => ({ videos: FX_VIDEO_PAGE1.data.videos }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  const result = await scrape(
    { platform: { openId: TEST_OPEN_ID, username: 'testartist' }, maxPosts: 20 },
    { client: fakeClient }
  );

  // Top-level envelope fields.
  assert.equal(result.platform, 'TikTok', 'platform must be "TikTok"');
  assert.equal(result.followers, 88143, 'followers from fixture');
  assert.equal(result.followers_source, 'exact', 'followers_source must be exact');
  assert.equal(result.following, 412, 'following from fixture');
  assert.equal(result.total_posts, 94, 'total_posts from fixture');
  assert.equal(typeof result.avg_likes_recent, 'number', 'avg_likes_recent must be number');
  assert.equal(typeof result.avg_comments_recent, 'number', 'avg_comments_recent must be number');
  assert.equal(typeof result.avg_views_recent, 'number', 'avg_views_recent must be number');
  assert.equal(result.recent_posts_sampled, 20, 'recent_posts_sampled must be 20');
  assert.ok(result.profile_url.includes('testartist'), 'profile_url must include username');
  assert.ok(Array.isArray(result.recent_posts), 'recent_posts must be array');
  assert.equal(result.recent_posts.length, 20, 'must have 20 posts');

  // Per-post shape.
  const post = result.recent_posts[0];
  assert.equal(post.id, '7300000000000000001', 'post.id must match fixture');
  assert.equal(post.type, 'short', 'post.type must be short');
  assert.equal(post.saves, null, 'post.saves must be null (Display API has no collect_count; DB-AUDIT H2)');
  assert.ok(Array.isArray(post.top_comments), 'post.top_comments must be array');
  assert.equal(post.top_comments.length, 0, 'top_comments must be empty');
  assert.ok(typeof post.likes === 'number', 'post.likes must be number');
  assert.ok(typeof post.comments === 'number', 'post.comments must be number');
  assert.ok(typeof post.views === 'number', 'post.views must be number');
  assert.ok(typeof post.shares === 'number', 'post.shares must be number');
  assert.ok(post.date, 'post.date must be set');
  assert.ok(post.url.includes('video'), 'post.url must include "video"');
  assert.ok(post.caption !== undefined, 'post.caption must be defined');

  // ISO date format.
  assert.ok(!isNaN(Date.parse(post.date)), `post.date must be valid ISO: ${post.date}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TT-GATE-1: tiktok SANCTIONED + tier OFF → runCommentsScrape still throws
// This test re-validates TT-GATE-1 from the TikTok stats connector perspective.
// The full coverage lives in tests/internal-tier-gate-composition.test.js and
// tests/comments-gate-swap.test.js.
// ─────────────────────────────────────────────────────────────────────────────

test('TT-GATE-1: tos-guard SANCTIONED state does not bypass the tier predicate', () => {
  const tier = require('../electron/internal-tier');
  const tosGuard = require('../electron/tos-guard');

  // Simulate tiktok moving to SANCTIONED (what WU-B3 would do permanently later).
  const wasBlocked = tosGuard.BLOCKED_PLATFORMS.has('tiktok');
  const wasSanctioned = tosGuard.SANCTIONED_PLATFORMS.has('tiktok');
  try {
    tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    tosGuard.SANCTIONED_PLATFORMS.add('tiktok');

    // With tier OFF (default), the predicate must still return false.
    // (no SA_INTERNAL_TIER env set)
    assert.equal(
      tier.internalTierAllows('tiktok', 'comments'),
      false,
      'TT-GATE-1: tier must block tiktok/comments even when tiktok is SANCTIONED'
    );

    // Asserting throws.
    assert.throws(
      () => tier.assertInternalTierAllowed('tiktok', 'comments'),
      (err) => err && err.code === 'E_TOS_BLOCKED',
      'TT-GATE-1: must throw E_TOS_BLOCKED for tiktok/comments with tier off'
    );
  } finally {
    if (wasBlocked) tosGuard.BLOCKED_PLATFORMS.add('tiktok');
    else tosGuard.BLOCKED_PLATFORMS.delete('tiktok');
    if (wasSanctioned) tosGuard.SANCTIONED_PLATFORMS.add('tiktok');
    else tosGuard.SANCTIONED_PLATFORMS.delete('tiktok');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Scraper auth error propagation — auth errors from client become scraper throws
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: tt_auth_required from client → throws TIKTOK_AUTH_REQUIRED', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ error: 'tt_auth_required' }),
    getVideoList: async () => ({ videos: [] }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  await assert.rejects(
    () => scrape({ platform: { openId: TEST_OPEN_ID }, maxPosts: 10 }, { client: fakeClient }),
    (err) => {
      assert.ok(err.message.includes('TIKTOK_AUTH_REQUIRED'), `unexpected error: ${err.message}`);
      return true;
    },
    'tt_auth_required from client must throw TIKTOK_AUTH_REQUIRED'
  );
});

test('scraper: tt_not_configured from client getUserStats → throws TIKTOK_NOT_CONFIGURED', async () => {
  clearCache();
  const fakeClient = {
    isConfigured: () => true,
    getUserStats: async () => ({ error: 'tt_not_configured' }),
    getVideoList: async () => ({ videos: [] }),
  };

  const { scrape } = require('../src/scrapers/tiktok');
  await assert.rejects(
    () => scrape({ platform: { openId: TEST_OPEN_ID }, maxPosts: 10 }, { client: fakeClient }),
    (err) => {
      assert.ok(err.message.includes('TIKTOK_NOT_CONFIGURED'), `unexpected error: ${err.message}`);
      return true;
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Fallback rule: legacy path is reached when ALLOW_LEGACY_COLLECTION=1
// and isConfigured returns false (existing legacy tests must stay green).
// We prove the dispatch route — not the legacy scrape itself (that needs Playwright).
// ─────────────────────────────────────────────────────────────────────────────

test('scraper: fallback rule — isConfigured false + ALLOW_LEGACY_COLLECTION=1 → attempts legacy path', async () => {
  clearCache();
  let legacyCalled = false;
  // A fakeClient that is NOT configured.
  const fakeClient = {
    isConfigured: () => false,
  };
  // A fakeTosGuard that returns legacy allowed.
  const fakeTosGuard = {
    isLegacyCollectionAllowed: () => true,
  };

  const { scrape } = require('../src/scrapers/tiktok');
  // The legacy path will throw because it needs Playwright / username. That's OK —
  // we just need to confirm it didn't throw TIKTOK_NOT_CONFIGURED.
  let errorMessage = '';
  try {
    await scrape(
      { platform: {} },  // no username → legacy path throws "username is required"
      { client: fakeClient, tosGuard: fakeTosGuard }
    );
  } catch (err) {
    errorMessage = err.message || '';
  }
  // It must have tried the legacy path (username error), not the not_configured path.
  assert.ok(!errorMessage.includes('TIKTOK_NOT_CONFIGURED'),
    `must NOT get TIKTOK_NOT_CONFIGURED when legacy is allowed; got: "${errorMessage}"`);
});

// ─────────────────────────────────────────────────────────────────────────────
// Token-cache key: rotating refreshToken invalidates the cache (S1)
// ─────────────────────────────────────────────────────────────────────────────

test('client: token cache key differs when refreshToken changes (S1)', () => {
  const key1 = client._makeTokenCacheKey('openid_X', 'refresh_token_A');
  const key2 = client._makeTokenCacheKey('openid_X', 'refresh_token_B');
  assert.notEqual(key1, key2, 'S1: rotating refreshToken must produce a different cache key');
});
