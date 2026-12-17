// Twitch connector via Helix API (Phase 2 OAuth migration).
//
// The Helix connector replaces the GQL hack for follower count; we read the
// exact total via GET /channels/followers with an app access token (no
// broadcaster OAuth needed). Tests are hermetic: no live network.
//
// Coverage:
//   1) GQL symbols removed (grep assertions).
//   2) followers_source='exact' stamp.
//   3) Scraper integration with Helix client.
//   4) Idempotent behavior.
//   5) Empty state honesty.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

const helixPath = path.resolve(__dirname, '..', 'electron', 'twitch', 'helix.js');
const scraperPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'twitch.js');

let helix;
let scraper;
let originalFetch;

before(() => {
  originalFetch = globalThis.fetch;
  // helix.js → settings-store → paths.js calls electron `app.getPath` at module
  // load. Stub the `electron` module in the require cache so the chain loads
  // headless (no Electron runtime in node:test).
  const os = require('os');
  const electronId = require.resolve('electron');
  require.cache[electronId] = {
    id: electronId,
    filename: electronId,
    loaded: true,
    exports: { app: { getPath: () => os.tmpdir() } },
  };
  delete require.cache[require.resolve(helixPath)];
  delete require.cache[require.resolve(scraperPath)];
  helix = require(helixPath);
  scraper = require(scraperPath);
});

after(() => {
  globalThis.fetch = originalFetch;
});

// =========================================================================
// PARITY-CRITERIA TW-COV-1: GQL symbols removed
// =========================================================================

test('TW-COV-1: GQL symbols are absent from helix.js', () => {
  const helixContent = fs.readFileSync(helixPath, 'utf8');

  // GQL URL must be removed
  assert(!helixContent.includes('gql.twitch.tv'),
    'helix.js contains GQL URL (gql.twitch.tv) — should use Helix API instead');

  // GQL public client ID must be removed
  assert(!helixContent.includes('kimne78kx3ncx6brgo4mv6wki5h1ko'),
    'helix.js contains GQL public client ID (kimne78kx3ncx6brgo4mv6wki5h1ko) — should be removed');

  // getFollowersViaGQL function must be gone
  assert(!helixContent.includes('getFollowersViaGQL'),
    'helix.js still exports getFollowersViaGQL — should use getChannelFollowers');

  // Confirm new function exists
  assert(helixContent.includes('getChannelFollowers'),
    'helix.js should export getChannelFollowers');

  // Confirm helixGetRaw is exported for raw response
  assert(helixContent.includes('helixGetRaw'),
    'helix.js should export helixGetRaw for non-array responses');

  // Confirm getFollowersViaGQL is NOT in module.exports
  assert(!helixContent.match(/module\.exports\s*=\s*\{[^}]*getFollowersViaGQL/),
    'getFollowersViaGQL should not be in module.exports');
});

// =========================================================================
// PARITY-CRITERIA TW-COV-1 (HTTP path): getChannelFollowers reads .total
// from the raw Helix /channels/followers response body — NOT from .data[].
// Stubs globalThis.fetch end-to-end so the real helixGetRaw → fetch →
// JSON-parse → res.total chain is exercised without any live network calls.
// =========================================================================

test('TW-COV-1 (HTTP): getChannelFollowers reads .total from Helix followers fixture', async () => {
  // Load a fresh copy of helix.js with a fake clientSecret so getAppToken()
  // proceeds through the token-grant flow and reaches the followers endpoint.
  const os = require('os');
  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsCache = require.cache[settingsStoreId];
  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'test-client-id',
        twitchClientSecret: 'test-client-secret',
      }),
    },
  };

  // Force a fresh helix module so it picks up the patched settings-store.
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  // Helix followers fixture: shape from Twitch docs — top-level .total, empty
  // .data array (first=1 optimisation), and a .pagination cursor.
  const followersFixture = { total: 42753, data: [], pagination: {} };

  // Token-endpoint fixture: minimal OAuth2 client-credentials response.
  const tokenFixture = { access_token: 'fake-app-token', expires_in: 3600, token_type: 'bearer' };

  let callCount = 0;
  globalThis.fetch = async (url) => {
    callCount++;
    if (String(url).includes('oauth2/token')) {
      // First call: token endpoint
      return {
        ok: true,
        status: 200,
        json: async () => tokenFixture,
      };
    }
    // Second call: /channels/followers endpoint
    assert(String(url).includes('/channels/followers'),
      `Unexpected fetch URL in TW-COV-1: ${url}`);
    return {
      ok: true,
      status: 200,
      json: async () => followersFixture,
    };
  };

  try {
    const result = await helixFresh.getChannelFollowers('broadcaster-id-99');
    assert.equal(result, 42753,
      `getChannelFollowers should return followersFixture.total (42753), got ${result}`);
    assert.equal(callCount, 2, 'should have made exactly 2 fetch calls (token + followers)');
  } finally {
    // Restore globalThis.fetch so subsequent tests get the clean slate they expect.
    globalThis.fetch = originalFetch;
    // Restore the settings-store cache entry so subsequent module loads are clean.
    if (origSettingsCache === undefined) {
      delete require.cache[settingsStoreId];
    } else {
      require.cache[settingsStoreId] = origSettingsCache;
    }
    // Evict helixFresh from the require cache. The outer `helix` variable still
    // holds the original exports object (loaded in before()). The already-loaded
    // scraper module also holds a reference to that same original object. Putting
    // the original back into the cache slot ensures any future require(helixPath)
    // call also gets the same object, keeping the monkeypatch target consistent.
    require.cache[require.resolve(helixPath)] = {
      id: require.resolve(helixPath),
      filename: require.resolve(helixPath),
      loaded: true,
      exports: helix,
    };
  }
});

// =========================================================================
// PARITY-CRITERIA TW-VAL-1,2: getChannelFollowers via Helix
// Test through scraper integration (monkeypatching works at export level)
// =========================================================================

test('TW-VAL-1: scraper uses getChannelFollowers (not GQL)', async () => {
  // Verify that scraper calls helix.getChannelFollowers, not getFollowersViaGQL
  const origGetChannelFollowers = helix.getChannelFollowers;
  let wasCalledWithUserId = null;

  helix.getChannelFollowers = async (userId) => {
    wasCalledWithUserId = userId;
    return 1000;
  };

  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: 'user-id-123',
    display_name: 'TestUser',
    profile_image_url: 'https://example.com/avatar.png',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'testuser' } });

  // Verify getChannelFollowers was called with the user ID
  assert.equal(wasCalledWithUserId, 'user-id-123', 'should call getChannelFollowers with user.id');
  assert.equal(out.followers, 1000);

  helix.getChannelFollowers = origGetChannelFollowers;
});

test('TW-VAL-2: getChannelFollowers handles errors gracefully', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;

  helix.getChannelFollowers = async () => null; // API error
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '123',
    display_name: 'User',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'user' } });
  assert.equal(out.followers, null, 'should handle API error gracefully');

  helix.getChannelFollowers = origGetChannelFollowers;
});

// =========================================================================
// PARITY-CRITERIA TW-VAL-3,4: follower count values
// =========================================================================

test('TW-VAL-3,4: handles zero and large follower counts', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  let testNum = 0;

  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: 'test-id',
    display_name: 'Test',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  // Test zero
  testNum++;
  helix.getChannelFollowers = async () => 0;
  let out = await scraper.scrape({ platform: { username: 'test' } });
  assert.equal(out.followers, 0, 'should handle zero followers');
  assert.equal(out.followers_source, 'exact');

  // Test large count
  testNum++;
  helix.getChannelFollowers = async () => 123456789;
  out = await scraper.scrape({ platform: { username: 'test' } });
  assert.equal(out.followers, 123456789, 'should handle large counts');
  assert.equal(out.followers_source, 'exact');

  helix.getChannelFollowers = origGetChannelFollowers;
});

// =========================================================================
// PARITY-CRITERIA TW-IDEM-1: Idempotency
// =========================================================================

test('TW-IDEM-1: identical re-polls return same result', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  let pollCount = 0;

  helix.getChannelFollowers = async () => {
    pollCount++;
    return 5000;
  };

  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: 'user-id',
    display_name: 'User',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out1 = await scraper.scrape({ platform: { username: 'user' } });
  const out2 = await scraper.scrape({ platform: { username: 'user' } });

  assert.equal(out1.followers, 5000);
  assert.equal(out2.followers, 5000);
  assert.equal(pollCount, 2, 'should make independent calls (not cached)');

  helix.getChannelFollowers = origGetChannelFollowers;
});

// =========================================================================
// PARITY-CRITERIA TW-PROV-1: followers_source stamp
// =========================================================================

test('TW-PROV-1: scraper stamps followers_source=exact for API count', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => 13659;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '42',
    display_name: 'TestUser',
    profile_image_url: 'https://example.com/avatar.png',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'testuser' } });

  assert.equal(out.followers, 13659);
  assert.equal(out.followers_source, 'exact', 'must stamp exact for API count');

  helix.getChannelFollowers = origGetChannelFollowers;
});

test('TW-PROV-1: scraper stamps followers_source=unknown when count unavailable', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => null;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '42',
    display_name: 'TestUser',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'testuser' } });

  assert.equal(out.followers, null);
  assert.equal(out.followers_source, 'unknown', 'must stamp unknown when null');

  helix.getChannelFollowers = origGetChannelFollowers;
});

// =========================================================================
// PARITY-CRITERIA TW-EMPTY-1: Empty state honesty
// =========================================================================

test('TW-EMPTY-1: empty post list with zero/null followers', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => null;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '42',
    display_name: 'Empty',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'empty' } });

  assert.equal(out.followers, null);
  assert.equal(out.followers_source, 'unknown');
  assert.equal(out.recent_posts.length, 0);
  assert.equal(out.is_live, false, 'offline channel must report is_live:false');
  assert.equal(out.viewers, null, 'offline channel must report viewers:null (not 0)');

  helix.getChannelFollowers = origGetChannelFollowers;
});

// =========================================================================
// Integration: Posts and metadata
// =========================================================================

test('scraper returns standard envelope with required fields', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => 500;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '99',
    display_name: 'TestStreamer',
    profile_image_url: 'https://example.com/pic.jpg',
    description: 'A test streamer',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'teststreamer' } });

  assert.equal(out.platform, 'Twitch');
  assert.equal(out.followers, 500);
  assert.equal(out.followers_source, 'exact');
  assert(Array.isArray(out.recent_posts));
  assert(out.profile_url.includes('teststreamer'));

  helix.getChannelFollowers = origGetChannelFollowers;
});

// =========================================================================
// PARITY-CRITERIA TW-COV-2: VOD→type:'video', clip→type:'clip'; viewCount→views
// Uses separate videos-only and clips-only fixtures to verify each mapping
// contract independently (fixture shape = recorded Helix API response shape).
// =========================================================================

test('TW-COV-2: videos fixture — VODs map to type:video with view_count→views', async () => {
  const videosFixture = require('./fixtures/twitch/videos.json');

  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => 2000;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: 'tw-vods-user',
    display_name: 'VODStreamer',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  // videos fixture only — no clips — isolates the VOD mapping contract
  helix.getVideos = async () => videosFixture;
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'vodstreamer' } });

  assert.equal(out.recent_posts.length, videosFixture.length,
    'post count must match fixture length');

  for (const post of out.recent_posts) {
    assert.equal(post.type, 'video', 'every item from videos fixture must have type:video');
  }

  // Spot-check first fixture entry: id preserved and viewCount mapped to views
  const first = videosFixture[0];
  const mapped = out.recent_posts.find(p => p.id === String(first.id));
  assert(mapped, 'mapped post must be findable by fixture id');
  assert.equal(mapped.views, first.viewCount,
    'viewCount from Helix must map to views field');
  assert.equal(mapped.type, 'video', 'VOD type must be video');

  helix.getChannelFollowers = origGetChannelFollowers;
});

test('TW-COV-2: clips fixture — clips map to type:clip with view_count→views', async () => {
  const clipsFixture = require('./fixtures/twitch/clips.json');

  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => 2000;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: 'tw-clips-user',
    display_name: 'ClipStreamer',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  // clips fixture only — no videos — isolates the clip mapping contract
  helix.getVideos = async () => [];
  helix.getClips = async () => clipsFixture;

  const out = await scraper.scrape({ platform: { username: 'clipstreamer' } });

  assert.equal(out.recent_posts.length, clipsFixture.length,
    'post count must match fixture length');

  for (const post of out.recent_posts) {
    assert.equal(post.type, 'clip', 'every item from clips fixture must have type:clip');
  }

  // Spot-check first fixture entry: id preserved and viewCount mapped to views
  const first = clipsFixture[0];
  const mapped = out.recent_posts.find(p => p.id === String(first.id));
  assert(mapped, 'mapped post must be findable by fixture id');
  assert.equal(mapped.views, first.viewCount,
    'viewCount from Helix must map to views field');
  assert.equal(mapped.type, 'clip', 'clip type must be clip');

  helix.getChannelFollowers = origGetChannelFollowers;
});

test('scraper includes VODs and clips in posts list', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => 1000;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '88',
    display_name: 'StreamerWithContent',
    profile_image_url: 'https://example.com/avatar.jpg',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: false,
    viewerCount: 0,
    gameName: '',
    title: '',
    startedAt: null,
    thumbnailUrl: '',
  });
  helix.getVideos = async () => [
    {
      id: 'vod-123',
      title: 'Epic Stream',
      url: 'https://twitch.tv/videos/123',
      durationSec: 7200,
      viewCount: 1500,
      createdAt: '2026-06-10T15:00:00Z',
      thumbnailUrl: 'https://example.com/vod.jpg',
    },
  ];
  helix.getClips = async () => [
    {
      id: 'clip-456',
      title: 'Best Moment',
      url: 'https://twitch.tv/clip-456',
      viewCount: 500,
      createdAt: '2026-06-10T16:00:00Z',
      thumbnailUrl: 'https://example.com/clip.jpg',
    },
  ];

  const out = await scraper.scrape({ platform: { username: 'streamerwithcontent' } });

  assert.equal(out.recent_posts.length, 2);

  const vod = out.recent_posts.find(p => p.type === 'video');
  assert(vod);
  assert.equal(vod.id, 'vod-123');
  assert.equal(vod.views, 1500);
  // HARD-018/007: Helix exposes no likes/comments for VODs — honest null
  // ("not measured"), never a fabricated 0 that renders a flat-zero series.
  assert.equal(vod.likes, null, 'VOD likes must be null (Helix has none)');
  assert.equal(vod.comments, null, 'VOD comments must be null (Helix has none)');

  const clip = out.recent_posts.find(p => p.type === 'clip');
  assert(clip);
  assert.equal(clip.id, 'clip-456');
  assert.equal(clip.views, 500);
  // HARD-018/007: Helix exposes no likes/comments for clips — honest null
  // ("not measured"), never a fabricated 0 that renders a flat-zero series.
  assert.equal(clip.likes, null, 'clip likes must be null (Helix has none)');
  assert.equal(clip.comments, null, 'clip comments must be null (Helix has none)');

  helix.getChannelFollowers = origGetChannelFollowers;
});

test('scraper: live status surfaces correctly', async () => {
  const origGetChannelFollowers = helix.getChannelFollowers;
  helix.getChannelFollowers = async () => 5000;
  helix.isConfigured = () => true;
  helix.getUserByLogin = async () => ({
    id: '77',
    display_name: 'LiveStreamer',
    profile_image_url: '',
    description: '',
  });
  helix.getStreams = async () => ({
    isLive: true,
    viewerCount: 1250,
    gameName: 'World of Warcraft',
    title: 'Raiding with the squad!',
    startedAt: '2026-06-11T14:00:00Z',
    thumbnailUrl: 'https://example.com/stream.jpg',
  });
  helix.getVideos = async () => [];
  helix.getClips = async () => [];

  const out = await scraper.scrape({ platform: { username: 'livestreamer' } });

  assert.equal(out.is_live, true);
  assert.equal(out.viewers, 1250);

  helix.getChannelFollowers = origGetChannelFollowers;
});

test('tos-guard: twitch is sanctioned', () => {
  const tosGuard = require('../electron/tos-guard');
  assert.doesNotThrow(() => {
    tosGuard.assertCollectionAllowed('twitch', 'scrape');
  }, 'twitch should be SANCTIONED');
});

// =========================================================================
// SHARED-2: isConfigured() returns false with empty creds →
//           scraper emits TWITCH_NOT_CONFIGURED (TRACK-B §8 shared criterion 2)
// =========================================================================

test('SHARED-2: isConfigured()=false → scraper throws TWITCH_NOT_CONFIGURED', async () => {
  const origIsConfigured = helix.isConfigured;

  helix.isConfigured = () => false;

  try {
    await assert.rejects(
      () => scraper.scrape({ platform: { username: 'anyuser' } }),
      (err) => {
        assert.ok(
          err.message.includes('TWITCH_NOT_CONFIGURED'),
          `Expected TWITCH_NOT_CONFIGURED in error message, got: ${err.message}`
        );
        return true;
      },
      'scraper must throw when isConfigured() returns false'
    );
  } finally {
    helix.isConfigured = origIsConfigured;
  }
});

// =========================================================================
// PARITY-CRITERIA TW-VAL-4: app-token-only fixture
// Assert that getChannelFollowers uses ONLY an app access token obtained via
// the client_credentials grant — no scope parameter, no broadcaster OAuth.
// The moderator:read:followers scope is NOT required to read .total (only
// needed for the full paginated follower list which we never request).
// =========================================================================

test('TW-VAL-4: getChannelFollowers uses app token only (client_credentials, no scope, no broadcaster OAuth)', async () => {
  const followersFixture = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, 'fixtures', 'twitch', 'followers-raw.json'),
      'utf8'
    )
  );

  const tokenRequests = [];    // Capture token request body params
  const followerRequests = []; // Capture /channels/followers request details

  // Reset the helix module so its in-memory token cache is cleared, ensuring
  // a real token-mint request fires (not a cache hit from a prior test).
  delete require.cache[require.resolve(helixPath)];

  // Inject a settings stub so isConfigured() returns true and getAppToken()
  // has real-looking credentials to work with (no live Electron store needed).
  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'test-client-id-val4',
        twitchClientSecret: 'test-client-secret-val4',
      }),
    },
  };

  const helixFresh = require(helixPath);

  // Intercept fetch entirely — this test must be hermetic (no live network).
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const urlStr = String(url);

    if (urlStr.includes('/oauth2/token')) {
      // Capture the token request body to assert grant_type + no scope
      const bodyStr = options.body ? String(options.body) : '';
      const params = new URLSearchParams(bodyStr);
      tokenRequests.push({
        grantType: params.get('grant_type'),
        scope: params.get('scope'),
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'tw-app-token-fixture-xyz',
          expires_in: 3600,
          token_type: 'bearer',
        }),
      };
    }

    if (urlStr.includes('/channels/followers')) {
      // Capture the Authorization header to confirm it carries the app token
      const authHeader =
        (options.headers &&
          (options.headers.Authorization || options.headers.authorization)) ||
        '';
      followerRequests.push({ authHeader, url: urlStr });
      return {
        ok: true,
        status: 200,
        json: async () => followersFixture,
      };
    }

    // Unexpected network call — fail loudly to enforce hermeticity
    throw new Error(
      `TW-VAL-4: unexpected fetch to ${urlStr} — tests must not hit live network`
    );
  };

  let result;
  let thrownError = null;
  try {
    result = await helixFresh.getChannelFollowers('broadcaster-id-val4');
  } catch (e) {
    thrownError = e;
  } finally {
    // Always restore state regardless of test outcome
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    // Restore shared helix reference for any tests that follow
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
  }

  assert.equal(thrownError, null,
    `getChannelFollowers must not throw: ${thrownError}`);

  // 1. Exactly one token request must have been made (cache was cleared)
  assert.equal(tokenRequests.length, 1,
    'should make exactly one token-mint request');

  // 2. The grant type MUST be client_credentials (app token, not broadcaster OAuth)
  assert.equal(tokenRequests[0].grantType, 'client_credentials',
    'token request grant_type must be client_credentials — not authorization_code or any user-level grant');

  // 3. No scope parameter in the token request — moderator:read:followers must NOT be present
  assert.equal(tokenRequests[0].scope, null,
    'token request must not include any scope — moderator:read:followers is only needed for the full follower list, not .total');

  // 4. The /channels/followers call must have been made exactly once
  assert.equal(followerRequests.length, 1,
    'should call /channels/followers exactly once');

  // 5. The Authorization header on the /channels/followers call carries the app token
  assert.equal(followerRequests[0].authHeader, 'Bearer tw-app-token-fixture-xyz',
    'Authorization header must carry the app (client_credentials) token, not a broadcaster token');

  // 6. The return value matches the fixture .total field
  assert.equal(result, followersFixture.total,
    'getChannelFollowers must return fixture .total value');
});

// =========================================================================
// SHARED-1: Client module NEVER throws — unit tests force 401, network
// timeout, and malformed JSON body at the globalThis.fetch layer and assert
// that helixGet / helixGetRaw resolve to { error: '<code>' } without
// throwing. (TRACK-B §8 shared criterion 1)
//
// Each sub-test loads a fresh helix module with a stubbed settings-store so
// getAppToken() succeeds (token cached), then the second fetch call (the
// actual Helix API request) is made to fail in the specific failure mode
// under test.
// =========================================================================

// Helper: boot a fresh helix module with a patched settings-store and a
// pre-cached app token, then invoke the provided `action` with the fresh
// module. Cleans up require cache and restores globalThis.fetch afterwards.
async function _withFreshHelixAndToken(tokenFixture, action) {
  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  // Patch settings-store so credentials are present.
  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'shared1-client-id',
        twitchClientSecret: 'shared1-client-secret',
      }),
    },
  };

  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  // First fetch call (token mint) always succeeds so the token is cached.
  let tokenMinted = false;
  globalThis.fetch = async (url, options) => {
    if (!tokenMinted && String(url).includes('/oauth2/token')) {
      tokenMinted = true;
      return {
        ok: true,
        status: 200,
        json: async () => tokenFixture,
      };
    }
    // All subsequent calls are handled by the action's own fetch stub.
    return action.__fetchStub(url, options);
  };

  // Prime the cache with one successful token mint.
  await helixFresh.getAppToken();

  // Now swap to the action's stub so all API calls go through it.
  globalThis.fetch = action.__fetchStub;

  let result = null;
  let thrownError = null;
  try {
    result = await action(helixFresh);
  } catch (e) {
    thrownError = e;
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    // Re-load the shared helix so subsequent tests keep working.
    helix = require(helixPath);
  }

  return { result, thrownError };
}

test('SHARED-1 (401): helixGet returns {error} on 401 — never throws', async () => {
  const tokenFixture = { access_token: 'sh1-token', expires_in: 3600, token_type: 'bearer' };

  async function action(h) {
    return h.helixGet('/users', { login: 'anyone' });
  }
  action.__fetchStub = async (url) => {
    // Simulate a 401 Unauthorized from the Helix API endpoint.
    return {
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized', status: 401, message: 'Invalid OAuth token' }),
    };
  };

  const { result, thrownError } = await _withFreshHelixAndToken(tokenFixture, action);

  assert.equal(thrownError, null,
    `helixGet must not throw on 401 — got: ${thrownError}`);
  assert(result && typeof result.error === 'string',
    `helixGet must return {error:...} on 401, got: ${JSON.stringify(result)}`);
  assert.equal(result.error, 'twitch_auth_failed',
    `helixGet must return {error:'twitch_auth_failed'} on 401, got: ${result.error}`);
});

test('SHARED-1 (401): helixGetRaw returns {error} on 401 — never throws', async () => {
  const tokenFixture = { access_token: 'sh1-raw-token', expires_in: 3600, token_type: 'bearer' };

  async function action(h) {
    return h.helixGetRaw('/channels/followers', { broadcaster_id: 'test-id' });
  }
  action.__fetchStub = async (url) => {
    return {
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized', status: 401, message: 'Invalid OAuth token' }),
    };
  };

  const { result, thrownError } = await _withFreshHelixAndToken(tokenFixture, action);

  assert.equal(thrownError, null,
    `helixGetRaw must not throw on 401 — got: ${thrownError}`);
  assert(result && typeof result.error === 'string',
    `helixGetRaw must return {error:...} on 401, got: ${JSON.stringify(result)}`);
  assert.equal(result.error, 'twitch_auth_failed',
    `helixGetRaw must return {error:'twitch_auth_failed'} on 401, got: ${result.error}`);
});

test('SHARED-1 (timeout): helixGet returns {error} on network timeout — never throws', async () => {
  const tokenFixture = { access_token: 'sh1-timeout-token', expires_in: 3600, token_type: 'bearer' };

  async function action(h) {
    return h.helixGet('/users', { login: 'timeoutuser' });
  }
  action.__fetchStub = async () => {
    // Simulate the AbortError that _fetchWithTimeout produces when the timer fires.
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  };

  const { result, thrownError } = await _withFreshHelixAndToken(tokenFixture, action);

  assert.equal(thrownError, null,
    `helixGet must not throw on timeout — got: ${thrownError}`);
  assert(result && typeof result.error === 'string',
    `helixGet must return {error:...} on timeout, got: ${JSON.stringify(result)}`);
  // The API layer classifies network/timeout errors as transient (TRACK-B §8 SHARED-10).
  // Acceptable codes: 'twitch_timeout' (passthrough from _fetchWithTimeout) or
  // 'twitch_transient_error' (classified transient at the helixGet level).
  assert(
    result.error === 'twitch_timeout' || result.error === 'twitch_transient_error',
    `helixGet must return a twitch_timeout or twitch_transient_error on AbortError, got: ${result.error}`
  );
});

test('SHARED-1 (timeout): helixGetRaw returns {error} on network timeout — never throws', async () => {
  const tokenFixture = { access_token: 'sh1-raw-timeout-token', expires_in: 3600, token_type: 'bearer' };

  async function action(h) {
    return h.helixGetRaw('/channels/followers', { broadcaster_id: 'timeout-id' });
  }
  action.__fetchStub = async () => {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    throw err;
  };

  const { result, thrownError } = await _withFreshHelixAndToken(tokenFixture, action);

  assert.equal(thrownError, null,
    `helixGetRaw must not throw on timeout — got: ${thrownError}`);
  assert(result && typeof result.error === 'string',
    `helixGetRaw must return {error:...} on timeout, got: ${JSON.stringify(result)}`);
  // The API layer classifies network/timeout errors as transient (TRACK-B §8 SHARED-10).
  // Acceptable codes: 'twitch_timeout' (passthrough from _fetchWithTimeout) or
  // 'twitch_transient_error' (classified transient at the helixGetRaw level).
  assert(
    result.error === 'twitch_timeout' || result.error === 'twitch_transient_error',
    `helixGetRaw must return a twitch_timeout or twitch_transient_error on AbortError, got: ${result.error}`
  );
});

test('SHARED-1 (malformed body): helixGet returns gracefully on unparseable JSON — never throws', async () => {
  const tokenFixture = { access_token: 'sh1-malform-token', expires_in: 3600, token_type: 'bearer' };

  async function action(h) {
    return h.helixGet('/users', { login: 'malformuser' });
  }
  action.__fetchStub = async () => {
    // Simulate a 200 response where the body is not valid JSON.
    return {
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); },
    };
  };

  const { result, thrownError } = await _withFreshHelixAndToken(tokenFixture, action);

  assert.equal(thrownError, null,
    `helixGet must not throw on malformed JSON — got: ${thrownError}`);
  // With null json, helixGet returns [] (the else branch at res.json.data check).
  // The key invariant is no throw — result must be an array or {error} shape.
  assert(
    Array.isArray(result) || (result && typeof result.error === 'string'),
    `helixGet must return [] or {error:...} on malformed JSON, got: ${JSON.stringify(result)}`
  );
});

test('SHARED-1 (malformed body): helixGetRaw returns gracefully on unparseable JSON — never throws', async () => {
  const tokenFixture = { access_token: 'sh1-raw-malform-token', expires_in: 3600, token_type: 'bearer' };

  async function action(h) {
    return h.helixGetRaw('/channels/followers', { broadcaster_id: 'malform-id' });
  }
  action.__fetchStub = async () => {
    return {
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); },
    };
  };

  const { result, thrownError } = await _withFreshHelixAndToken(tokenFixture, action);

  assert.equal(thrownError, null,
    `helixGetRaw must not throw on malformed JSON — got: ${thrownError}`);
  // helixGetRaw returns res.json || {} — with null json it returns {}.
  assert(
    result !== null && result !== undefined && typeof result === 'object' && !Array.isArray(result),
    `helixGetRaw must return {} (or {error:...}) on malformed JSON, got: ${JSON.stringify(result)}`
  );
});

// =========================================================================
// PARITY-CRITERIA TW-PROV-1 (ingest layer): normalizeResult pass-through
//
// The parity contract mandates base_platform='twitch' and platform_key='twitch'
// in daily_snapshots.  The scraper returns platform:'Twitch' (capital T) in
// the raw envelope; the DB columns are populated from the caller-supplied
// platform arg ('twitch', lowercase), not from rawResult.platform.  These
// tests exercise the normalizeResult('twitch', rawResult) path and confirm
// that followers_source survives the whitelist gate in normalize.js line 207.
// =========================================================================

test('TW-PROV-1 (normalize): followers_source=exact passes through normalizeResult', () => {
  const normalizeResult = require('../src/utils/normalize');

  const rawResult = {
    platform: 'Twitch',
    username: 'teststreamer',
    avatar: 'https://example.com/avatar.png',
    followers: 42753,
    followers_source: 'exact',
    viewers: null,
    is_live: false,
    profile_url: 'https://www.twitch.tv/teststreamer',
    recent_posts: [],
  };

  const normalized = normalizeResult('twitch', rawResult);

  assert.equal(normalized.followers_source, 'exact',
    'followers_source=exact must survive normalizeResult whitelist gate');
  assert.equal(normalized.followers, 42753,
    'followers must be preserved through normalizeResult');
});

test('TW-PROV-1 (normalize): followers_source=unknown passes through normalizeResult', () => {
  const normalizeResult = require('../src/utils/normalize');

  const rawResult = {
    platform: 'Twitch',
    username: 'teststreamer',
    avatar: '',
    followers: null,
    followers_source: 'unknown',
    viewers: null,
    is_live: false,
    profile_url: 'https://www.twitch.tv/teststreamer',
    recent_posts: [],
  };

  const normalized = normalizeResult('twitch', rawResult);

  assert.equal(normalized.followers_source, 'unknown',
    'followers_source=unknown must survive normalizeResult whitelist gate');
  // normalizeResult coerces null followers via safeInt — expect 0 (not null)
  assert.equal(normalized.followers, 0,
    'null followers coerced to 0 by safeInt in normalizeResult');
});

// =========================================================================
// SHARED-3: Token cache honors TOKEN_REFRESH_SKEW_MS; a stale token triggers
// exactly one refresh; a credential change (clientSecret rotation) invalidates
// the cache. helix.js-specific tests — exercises the shared token-cache module
// as wired by helix.js via getOrMint + makeKey('twitch', [clientId, clientSecret]).
// (TRACK-B §8 shared criterion 3 / §1.1 S1 "key on hash of FULL credential tuple")
// =========================================================================

test('SHARED-3 (skew): getAppToken re-mints when cached token is within TOKEN_REFRESH_SKEW_MS of expiry', async () => {
  const tokenCache = require('../electron/connectors/token-cache');
  tokenCache._clearAll();

  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'sh3-skew-client-id',
        twitchClientSecret: 'sh3-skew-client-secret',
      }),
    },
  };
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  let mintCount = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/oauth2/token')) {
      mintCount += 1;
      // First mint: token expires in 30s — well within the 60s skew window.
      // Second mint: token expires in 3600s — outside the skew window.
      const expiresIn = mintCount === 1 ? 30 : 3600;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: `sh3-token-${mintCount}`,
          expires_in: expiresIn,
          token_type: 'bearer',
        }),
      };
    }
    throw new Error(`SHARED-3 (skew): unexpected fetch to ${url}`);
  };

  try {
    const first = await helixFresh.getAppToken();
    assert.equal(first.error, undefined, 'first mint should succeed');
    assert.equal(first.accessToken, 'sh3-token-1');
    assert.equal(mintCount, 1);

    // Second call: cached token expires in 30s, skew is 60s → stale → re-mint.
    const second = await helixFresh.getAppToken();
    assert.equal(second.error, undefined, 'second call (re-mint) should succeed');
    assert.equal(second.accessToken, 'sh3-token-2', 'stale token must trigger a fresh mint');
    assert.equal(mintCount, 2, 'exactly one re-mint must fire for a within-skew token');

    // Third call: token now expires in 3600s → cache hit, no third mint.
    const third = await helixFresh.getAppToken();
    assert.equal(third.error, undefined);
    assert.equal(third.accessToken, 'sh3-token-2', 'fresh token must be reused from cache');
    assert.equal(mintCount, 2, 'no extra mint for a fresh token');
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});

test('SHARED-3 (credential rotation): rotating clientSecret invalidates cache and forces a new mint', async () => {
  const tokenCache = require('../electron/connectors/token-cache');
  tokenCache._clearAll();

  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  // Phase 1: original credentials.
  let currentSecret = 'sh3-rot-secret-OLD';
  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'sh3-rot-client-id',  // clientId NEVER changes
        twitchClientSecret: currentSecret,
      }),
    },
  };
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  let mintCount = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/oauth2/token')) {
      mintCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: `sh3-rot-token-${mintCount}`,
          expires_in: 3600,
          token_type: 'bearer',
        }),
      };
    }
    throw new Error(`SHARED-3 (rotation): unexpected fetch to ${url}`);
  };

  try {
    const first = await helixFresh.getAppToken();
    assert.equal(first.accessToken, 'sh3-rot-token-1', 'first mint with OLD secret');
    assert.equal(mintCount, 1);

    // Second call with same credentials → cache hit, no new mint.
    const cached = await helixFresh.getAppToken();
    assert.equal(cached.accessToken, 'sh3-rot-token-1', 'same credentials reuse cached token');
    assert.equal(mintCount, 1, 'no re-mint for same credentials');

    // Rotate clientSecret (clientId stays the same) — the old test used only
    // clientId for the cache key, which would silently reuse the stale token.
    currentSecret = 'sh3-rot-secret-NEW';

    // With the correct hash(clientId+clientSecret) key, this must mint anew.
    const rotated = await helixFresh.getAppToken();
    assert.equal(rotated.accessToken, 'sh3-rot-token-2', 'rotated secret must produce a new token');
    assert.equal(mintCount, 2, 'rotating clientSecret must trigger exactly one new mint');
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});

test('SHARED-3 (invalidate): helix.invalidate() drops the cached token, next call re-mints', async () => {
  const tokenCache = require('../electron/connectors/token-cache');
  tokenCache._clearAll();

  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'sh3-inv-client-id',
        twitchClientSecret: 'sh3-inv-client-secret',
      }),
    },
  };
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  let mintCount = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/oauth2/token')) {
      mintCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: `sh3-inv-token-${mintCount}`,
          expires_in: 3600,
          token_type: 'bearer',
        }),
      };
    }
    throw new Error(`SHARED-3 (invalidate): unexpected fetch to ${url}`);
  };

  try {
    // Prime the cache.
    const first = await helixFresh.getAppToken();
    assert.equal(first.accessToken, 'sh3-inv-token-1');
    assert.equal(mintCount, 1);

    // Confirm helix exports invalidate().
    assert.equal(typeof helixFresh.invalidate, 'function',
      'helix.js must export invalidate() for connections:disconnect (TRACK-B §1.1)');

    // Invalidate — simulates connections:disconnect.
    helixFresh.invalidate();

    // Next call must re-mint (not return the dropped cached token).
    const after = await helixFresh.getAppToken();
    assert.equal(after.accessToken, 'sh3-inv-token-2',
      'after invalidate(), the next getAppToken call must mint a fresh token');
    assert.equal(mintCount, 2, 'invalidate() must force exactly one new mint on the next call');
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});

// =========================================================================
// SHARED-10: Transient vs revocation split (TRACK-B §8 shared criterion 10 /
// §2.4 M6).
//
// Rule: 429 / 5xx / timeout on a Helix API call or on a token-mint MUST return
// a TRANSIENT typed code (result has transient:true) and MUST NOT drop the
// token cache. Only a 401 (invalid/revoked token) returns twitch_auth_failed
// and drops the cache.
// =========================================================================

test('SHARED-10 (429 on API call): helixGet returns transient error, does NOT drop cache', async () => {
  const tokenCache = require('../electron/connectors/token-cache');
  tokenCache._clearAll();

  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'sh10-client-id',
        twitchClientSecret: 'sh10-client-secret',
      }),
    },
  };
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  let tokenMintCount = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/oauth2/token')) {
      tokenMintCount++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'sh10-app-token',
          expires_in: 3600,
          token_type: 'bearer',
        }),
      };
    }
    // Simulate 429 Rate Limited from a Helix API endpoint.
    return {
      ok: false,
      status: 429,
      json: async () => ({ message: 'Rate Limit Exceeded' }),
    };
  };

  try {
    const result = await helixFresh.helixGet('/users', { login: 'testuser' });

    assert.equal(typeof result.error, 'string',
      'helixGet on 429 must return {error:...}, not throw');
    assert.equal(result.transient, true,
      'helixGet on 429 must return transient:true (TRACK-B §8 SHARED-10)');
    assert.notEqual(result.error, 'twitch_auth_failed',
      '429 must NOT return twitch_auth_failed — that code is reserved for actual revocation');

    // Token cache must NOT have been dropped (transient failures do not evict).
    const tokenAfter = await helixFresh.getAppToken();
    assert.equal(tokenAfter.accessToken, 'sh10-app-token',
      'token cache must survive a transient API error');
    assert.equal(tokenMintCount, 1,
      'transient API error must not trigger a token re-mint');
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});

test('SHARED-10 (503 on API call): helixGetRaw returns transient error, does NOT drop cache', async () => {
  const tokenCache = require('../electron/connectors/token-cache');
  tokenCache._clearAll();

  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'sh10-raw-client-id',
        twitchClientSecret: 'sh10-raw-client-secret',
      }),
    },
  };
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  let tokenMintCount = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/oauth2/token')) {
      tokenMintCount++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'sh10-raw-app-token',
          expires_in: 3600,
          token_type: 'bearer',
        }),
      };
    }
    // Simulate 503 Service Unavailable.
    return {
      ok: false,
      status: 503,
      json: async () => ({ message: 'Service Unavailable' }),
    };
  };

  try {
    const result = await helixFresh.helixGetRaw('/channels/followers', { broadcaster_id: 'test-id' });

    assert.equal(typeof result.error, 'string',
      'helixGetRaw on 503 must return {error:...}, not throw');
    assert.equal(result.transient, true,
      'helixGetRaw on 503 must return transient:true (TRACK-B §8 SHARED-10)');
    assert.notEqual(result.error, 'twitch_auth_failed',
      '503 must NOT return twitch_auth_failed — that code is reserved for actual revocation');

    // Cache must survive.
    const tokenAfter = await helixFresh.getAppToken();
    assert.equal(tokenAfter.accessToken, 'sh10-raw-app-token',
      'token cache must survive a transient 5xx API error');
    assert.equal(tokenMintCount, 1,
      '5xx API error must not trigger a token re-mint');
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});

test('SHARED-10 (429 on token mint): getAppToken returns transient error, does NOT cache anything', async () => {
  const tokenCache = require('../electron/connectors/token-cache');
  tokenCache._clearAll();

  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  require.cache[settingsStoreId] = {
    id: settingsStoreId,
    filename: settingsStoreId,
    loaded: true,
    exports: {
      loadSettings: () => ({
        twitchClientId: 'sh10-mint-client-id',
        twitchClientSecret: 'sh10-mint-client-secret',
      }),
    },
  };
  delete require.cache[require.resolve(helixPath)];
  const helixFresh = require(helixPath);

  let mintAttempts = 0;

  globalThis.fetch = async (url) => {
    if (String(url).includes('/oauth2/token')) {
      mintAttempts++;
      return {
        ok: false,
        status: 429,
        json: async () => ({ message: 'too many requests' }),
      };
    }
    throw new Error('SHARED-10 (429 mint): unexpected API call — token was not supposed to be available');
  };

  try {
    const result = await helixFresh.getAppToken();

    assert.equal(typeof result.error, 'string',
      'getAppToken on 429 mint must return {error:...}, not throw');
    assert.equal(result.transient, true,
      'getAppToken on 429 token-endpoint must return transient:true (TRACK-B §8 SHARED-10)');
    assert.notEqual(result.error, 'twitch_auth_failed',
      '429 on token endpoint must NOT be twitch_auth_failed — that is reserved for invalid credentials/revocation');

    assert.equal(mintAttempts, 1);
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});

test('SHARED-10 (401 vs 429 split): 401 returns twitch_auth_failed; 429 returns transient — the two outcomes MUST differ', async () => {
  // Mechanically asserts the key behavioral split from TRACK-B §8 SHARED-10.
  const tokenCache = require('../electron/connectors/token-cache');
  const settingsStoreId = require.resolve('../electron/store/settings-store');
  const origSettingsModule = require.cache[settingsStoreId];
  const savedFetch = globalThis.fetch;

  async function _makeHelixWithToken(suffix) {
    tokenCache._clearAll();
    require.cache[settingsStoreId] = {
      id: settingsStoreId,
      filename: settingsStoreId,
      loaded: true,
      exports: {
        loadSettings: () => ({
          twitchClientId: `sh10-split-${suffix}`,
          twitchClientSecret: `sh10-split-sec-${suffix}`,
        }),
      },
    };
    delete require.cache[require.resolve(helixPath)];
    const h = require(helixPath);
    globalThis.fetch = async (url) => {
      if (String(url).includes('/oauth2/token')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            access_token: `sh10-split-token-${suffix}`,
            expires_in: 3600,
            token_type: 'bearer',
          }),
        };
      }
      throw new Error(`SHARED-10 (split): unexpected call during token prime for ${suffix}`);
    };
    await h.getAppToken();
    return h;
  }

  try {
    // --- 401 path ---
    const h401 = await _makeHelixWithToken('a');
    globalThis.fetch = async () => ({
      ok: false, status: 401,
      json: async () => ({ error: 'Unauthorized' }),
    });
    const result401 = await h401.helixGet('/users', { login: 'anyone' });
    assert.equal(result401.error, 'twitch_auth_failed',
      '401 must return twitch_auth_failed');
    assert(!result401.transient,
      '401 must NOT carry transient:true');

    // --- 429 path ---
    const h429 = await _makeHelixWithToken('b');
    globalThis.fetch = async () => ({
      ok: false, status: 429,
      json: async () => ({ message: 'Rate Limit Exceeded' }),
    });
    const result429 = await h429.helixGet('/users', { login: 'anyone' });
    assert.equal(result429.transient, true,
      '429 must return transient:true');
    assert.notEqual(result429.error, 'twitch_auth_failed',
      '429 must not return twitch_auth_failed');

    // The two outcomes are DIFFERENT (the core of SHARED-10).
    assert.notEqual(result401.error, result429.error,
      '401 and 429 must produce DIFFERENT error codes (the split)');
  } finally {
    globalThis.fetch = savedFetch;
    if (origSettingsModule) {
      require.cache[settingsStoreId] = origSettingsModule;
    } else {
      delete require.cache[settingsStoreId];
    }
    delete require.cache[require.resolve(helixPath)];
    helix = require(helixPath);
    tokenCache._clearAll();
  }
});
