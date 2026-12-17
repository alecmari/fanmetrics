'use strict';

// B2 — per-number provenance for TikTok's two collection paths.
//
// TikTok has two independent transports for scrape():
//   1. Official Display API path  (_scrapeViaDisplayApi, src/scrapers/tiktok.js)
//   2. Legacy Playwright path     (_scrapeInner, src/scrapers/tiktok.js, backed
//                                  by tiktok-profile.js / tiktok-posts.js)
//
// Both paths can legitimately stamp envelope-level `followers_source: 'exact'`
// (Display API's follower_count; legacy's statsV2.followerCount when it has
// sub-thousand precision — see tiktok-profile.js _buildProfileResult). That
// means `followers_source` alone cannot tell you WHICH transport ran. This
// file pins the additional `followers_source_detail` field each path stamps
// ('tiktok_display_api' | 'tiktok_playwright') and the Display API path's
// per-post `engagement_source: 'api'` stamp (mirroring facebook.js's
// `engagement_source: 'graph'` role for Graph-overlaid posts, but naming it
// honestly since TikTok's official path is not Meta's Graph API).
//
// followers_source_detail is deliberately NOT added to
// electron/store/shared/analytics-entry.js SOURCE_RANK — it is informational
// only and never participates in no-clobber ranking (same non-ranked role as
// facebook.js's per-post `views_source: 'play_count'`).
//
// NO live platform/network/browser calls. Display API tests inject a fake
// client (same pattern as tests/connector-tiktok.test.js). Legacy-path tests
// stub the Playwright-adjacent modules via require.cache (same pattern as
// tests/connector-tiktok-transport-chain.test.js stubbing `electron`).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const fixtureDir = path.join(__dirname, 'fixtures', 'tiktok');
const FX_VIDEO_PAGE1 = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'video-list-page1.json'), 'utf8'));

const TEST_OPEN_ID = 'test_open_id_provenance';

function clearScraperCache() {
  const keys = Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}scrapers${path.sep}tiktok.js`));
  keys.forEach((k) => { delete require.cache[k]; });
}

// ─────────────────────────────────────────────────────────────────────────────
// Path 1: Display API — envelope + per-post stamps
// ─────────────────────────────────────────────────────────────────────────────

test('B2 (Display API): envelope stamps followers_source_detail="tiktok_display_api"', async () => {
  clearScraperCache();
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

  assert.equal(result.followers_source, 'exact', 'precondition: Display API path yields followers_source "exact"');
  assert.equal(result.followers_source_detail, 'tiktok_display_api',
    'B2: Display API envelope must stamp followers_source_detail="tiktok_display_api"');
});

test('B2 (Display API): every post carries engagement_source="api" (exact official-API metrics)', async () => {
  clearScraperCache();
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

  assert.ok(result.recent_posts.length > 0, 'precondition: at least one post must be present');
  for (const post of result.recent_posts) {
    assert.equal(post.engagement_source, 'api',
      `B2: every Display API post must carry engagement_source="api", got ${post.engagement_source} for post ${post.id}`);
  }
});

test('B2 (Display API): followers_source_detail present even when followers is null/unknown', async () => {
  clearScraperCache();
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

  assert.equal(result.followers_source, 'unknown', 'precondition: null follower_count → "unknown"');
  assert.equal(result.followers_source_detail, 'tiktok_display_api',
    'B2: transport detail is stamped regardless of follower-source quality — it labels WHICH PATH ran, not the number\'s quality');
});

// ─────────────────────────────────────────────────────────────────────────────
// Path 2: Legacy Playwright — envelope stamps a DIFFERENT detail value
// ─────────────────────────────────────────────────────────────────────────────
//
// _scrapeInner requires a Playwright page/context. We stub every
// Playwright-adjacent module via require.cache (same technique
// tests/connector-tiktok-transport-chain.test.js uses for `electron`) so the
// test stays fast, deterministic, and offline while still exercising the
// REAL _scrapeInner / _scrapeViaLegacy code path in tiktok.js.

function stubModule(modulePath, exportsObj) {
  const resolved = require.resolve(modulePath);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  };
  return resolved;
}

function makeStubPage() {
  const listeners = new Map();
  return {
    on(event, handler) { listeners.set(event, handler); },
    off(event) { listeners.delete(event); },
    url: () => 'https://www.tiktok.com/@legacyartist',
  };
}

test('B2 (legacy Playwright): envelope stamps followers_source_detail="tiktok_playwright"', async (t) => {
  const stubbedPaths = [];
  t.after(() => {
    stubbedPaths.forEach((p) => { delete require.cache[p]; });
    clearScraperCache();
  });

  clearScraperCache();

  // Force the legacy fallback branch (client.isConfigured → false).
  stubbedPaths.push(stubModule('../electron/tos-guard', {
    isLegacyCollectionAllowed: () => true,
  }));

  const stubPage = makeStubPage();
  stubbedPaths.push(stubModule('../electron/tiktok-browser', {
    createContext: async () => ({ context: { close: async () => {} }, page: stubPage }),
  }));

  stubbedPaths.push(stubModule('../src/scrapers/tiktok-profile', {
    scrapeProfile: async () => ({
      followers: 5000,
      following: 100,
      totalPosts: 2,
      secUid: 'sec123',
      followers_source: 'rounded',
      followers_displayed: 5000,
      avatar: null,
    }),
  }));

  stubbedPaths.push(stubModule('../src/scrapers/tiktok-posts', {
    scrapePosts: async () => ([]),
  }));

  stubbedPaths.push(stubModule('../src/scrapers/tiktok-client', {
    createResponseCapture: () => ({ onResponse: () => {}, getResults: async () => [] }),
    delay: async () => {}, // no real waiting in tests
  }));

  const { scrape } = require('../src/scrapers/tiktok');
  const fakeClientNotConfigured = { isConfigured: () => false };

  const result = await scrape(
    { platform: { username: 'legacyartist' }, maxPosts: 5 },
    { client: fakeClientNotConfigured, tosGuard: { isLegacyCollectionAllowed: () => true } }
  );

  assert.equal(result.followers_source, 'rounded', 'precondition: legacy path passed through followers_source');
  assert.equal(result.followers_source_detail, 'tiktok_playwright',
    'B2: legacy Playwright envelope must stamp followers_source_detail="tiktok_playwright" — ' +
    'distinguishing it from the Display API path even though BOTH paths can emit the same followers_source quality tier');
});

test('B2 (legacy Playwright): followers_source_detail omitted when no followers_source at all (never fabricate provenance)', async (t) => {
  const stubbedPaths = [];
  t.after(() => {
    stubbedPaths.forEach((p) => { delete require.cache[p]; });
    clearScraperCache();
  });

  clearScraperCache();

  stubbedPaths.push(stubModule('../electron/tos-guard', {
    isLegacyCollectionAllowed: () => true,
  }));

  const stubPage = makeStubPage();
  stubbedPaths.push(stubModule('../electron/tiktok-browser', {
    createContext: async () => ({ context: { close: async () => {} }, page: stubPage }),
  }));

  // profileData carries NO followers_source at all (undefined) — simulates a
  // profile scrape that never resolved a source label.
  stubbedPaths.push(stubModule('../src/scrapers/tiktok-profile', {
    scrapeProfile: async () => ({
      followers: null,
      following: 0,
      totalPosts: 0,
      secUid: 'sec456',
      avatar: null,
    }),
  }));

  stubbedPaths.push(stubModule('../src/scrapers/tiktok-posts', {
    scrapePosts: async () => ([]),
  }));

  stubbedPaths.push(stubModule('../src/scrapers/tiktok-client', {
    createResponseCapture: () => ({ onResponse: () => {}, getResults: async () => [] }),
    delay: async () => {},
  }));

  const { scrape } = require('../src/scrapers/tiktok');
  const fakeClientNotConfigured = { isConfigured: () => false };

  const result = await scrape(
    { platform: { username: 'legacyartist2' }, maxPosts: 5 },
    { client: fakeClientNotConfigured, tosGuard: { isLegacyCollectionAllowed: () => true } }
  );

  assert.equal(result.followers_source, undefined, 'precondition: no followers_source on this profileData');
  assert.equal(result.followers_source_detail, undefined,
    'B2: followers_source_detail must NOT be fabricated when followers_source itself is absent');
});
