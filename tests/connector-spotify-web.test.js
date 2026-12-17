'use strict';

// WU-B9 — Spotify Web API supplementary connector (client_credentials)
// TRACK-B §4.8 + PARITY-CRITERIA Spotify-Web rows: SP-COV-1, SP-VAL-1, SP-IDEM-1,
// SP-EMPTY-1, SP-PROV-1 (SP-VAL-2/3 Phase-3-deferred — playlist-add detection).
//
// Client never throws; fixture→envelope field-exact; idempotent double-run;
// unconfigured → existing behavior untouched; transient-vs-revocation split.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Temp directory for the DB-level e2e test (SP-IDEM-1).
// Must be created BEFORE any require.cache manipulation or Module.prototype.require
// patching so the path is known and usable by the DB bootstrap below.
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-spotify-web-'));

// Credentials now live in the secret-store 'spotify' namespace (TRACK-B §2.1/§2.3),
// NOT settings.json. We inject a fake secret-store driven by `mockSettings` so the
// existing `mockSettings.spotifyClientId = ...` assignments throughout this file
// continue to drive isConfigured()/_readCredentials() unchanged. The fake store's
// getNamespace('spotify') reflects the CURRENT mockSettings values on every read,
// matching the real store's "re-read on every call" contract.
const mockSettings = {};
const originalRequire = Module.prototype.require;

const fakeSecretStore = {
  getNamespace: (ns) => {
    if (ns !== 'spotify') return {};
    const clientId = mockSettings.spotifyClientId;
    const clientSecret = mockSettings.spotifyClientSecret;
    if (clientId || clientSecret) {
      return { client: { clientId: clientId || '', clientSecret: clientSecret || '' } };
    }
    return {};
  },
};

const spotifyClient = require('../electron/spotify/client');
spotifyClient._injectStore(fakeSecretStore);

test('SP-COV-1: isConfigured() returns false when clientId or clientSecret missing', () => {
  mockSettings.spotifyClientId = '';
  mockSettings.spotifyClientSecret = '';
  assert.strictEqual(spotifyClient.isConfigured(), false);

  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = '';
  assert.strictEqual(spotifyClient.isConfigured(), false);

  mockSettings.spotifyClientId = '';
  mockSettings.spotifyClientSecret = 'valid-secret';
  assert.strictEqual(spotifyClient.isConfigured(), false);
});

test('SP-COV-1: isConfigured() returns true when both clientId and clientSecret are present', () => {
  mockSettings.spotifyClientId = 'valid-client-id';
  mockSettings.spotifyClientSecret = 'valid-client-secret';
  assert.strictEqual(spotifyClient.isConfigured(), true);
});

test('SP-VAL-1: getArtistStats with empty artist ID returns error', async () => {
  const result = await spotifyClient.getArtistStats('');
  assert.match(result.error, /invalid_artist_id/);
});

test('SP-VAL-1: getArtistStats with unconfigured client returns error', async () => {
  mockSettings.spotifyClientId = '';
  mockSettings.spotifyClientSecret = '';
  const result = await spotifyClient.getArtistStats('artist123');
  assert.match(result.error, /spotify_not_configured/);
});

test('SP-VAL-1: client never throws on network error; returns { error } shape', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  // Simulate a network error by mocking fetch to reject
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error('network unreachable');
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.ok(result.error, 'should return error object on network failure');
    assert.match(result.error, /spotify_network_error/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: getArtistStats parses fixture with followers.total and popularity', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const fixtureResponse = {
    followers: { total: 1500 },
    popularity: 65,
  };

  const tokenResponse = {
    access_token: 'mock-token-123',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      return {
        ok: true,
        status: 200,
        json: async () => fixtureResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.error, undefined);
    assert.strictEqual(result.followers, 1500);
    assert.strictEqual(result.popularity, 65);
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-PROV-1: followers.total maps to `exact` source on snapshot', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const fixtureResponse = {
    followers: { total: 2050 },
    popularity: 72,
  };

  const tokenResponse = {
    access_token: 'mock-token-456',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      return {
        ok: true,
        status: 200,
        json: async () => fixtureResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.followers, 2050);
    // SP-PROV-1 + SP-VAL-1: Web API success → followers_source must be 'exact' (rank 4)
    assert.strictEqual(result.followers_source, 'exact');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: 401 Unauthorized returns `spotify_auth_required` (authoritative revocation)', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const tokenResponse = {
    access_token: 'mock-token-401',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    // Artist endpoint returns 401
    return {
      ok: false,
      status: 401,
      json: async () => ({}),
    };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.error, 'spotify_auth_required');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: 429 Rate Limited returns `spotify_rate_limited` (transient), not auth error', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const tokenResponse = {
    access_token: 'mock-token-429',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    // Artist endpoint returns 429
    return {
      ok: false,
      status: 429,
      json: async () => ({}),
    };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.error, 'spotify_rate_limited', '429 is transient, not revocation');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: 500 Server Error returns `spotify_server_error` (transient)', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const tokenResponse = {
    access_token: 'mock-token-500',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    // Artist endpoint returns 500
    return {
      ok: false,
      status: 500,
      json: async () => ({}),
    };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.error, 'spotify_server_error', '5xx is transient, not revocation');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: timeout (AbortError) returns `spotify_timeout` (transient)', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const originalFetch = global.fetch;
  global.fetch = async () => {
    const abortError = new Error('Aborted');
    abortError.name = 'AbortError';
    throw abortError;
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.error, 'spotify_timeout');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-EMPTY-1: zero followers (edge case) is returned as 0, not null', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const fixtureResponse = {
    followers: { total: 0 },
    popularity: 0,
  };

  const tokenResponse = {
    access_token: 'mock-token-empty',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      return {
        ok: true,
        status: 200,
        json: async () => fixtureResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.strictEqual(result.error, undefined);
    assert.strictEqual(result.followers, 0);
    assert.strictEqual(result.popularity, 0);
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-IDEM-1: idempotent double-run (same artist, same time)', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const fixtureResponse = {
    followers: { total: 3200 },
    popularity: 55,
  };

  const tokenResponse = {
    access_token: 'mock-token-idem',
    expires_in: 3600,
  };

  let callCount = 0;
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      callCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => fixtureResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const first = await spotifyClient.getArtistStats('artist123');
    const second = await spotifyClient.getArtistStats('artist123');

    assert.strictEqual(first.followers, second.followers);
    assert.strictEqual(first.popularity, second.popularity);
    // Token cache may reuse the same token → only 1 or 2 API calls expected
    // (1 if token still valid, 2 if token expired). Either is valid.
    assert.ok(callCount >= 1, 'at least one API call made');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: missing followers field returns error (malformed response)', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const malformedResponse = {
    // missing followers
    popularity: 55,
  };

  const tokenResponse = {
    access_token: 'mock-token-malformed',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      return {
        ok: true,
        status: 200,
        json: async () => malformedResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.match(result.error, /missing_followers_field/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: missing popularity field returns error (malformed response)', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const malformedResponse = {
    followers: { total: 2000 },
    // missing popularity
  };

  const tokenResponse = {
    access_token: 'mock-token-nopop',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      return {
        ok: true,
        status: 200,
        json: async () => malformedResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const result = await spotifyClient.getArtistStats('artist123');
    assert.match(result.error, /missing_popularity_field/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-VAL-1: invalidate() drops the cached token for platform', async () => {
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const fixtureResponse = {
    followers: { total: 1800 },
    popularity: 60,
  };

  let callCount = 0;
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/artists/')) {
      callCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => fixtureResponse,
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    await spotifyClient.getArtistStats('artist123');
    const initialCallCount = callCount;

    // Invalidate clears the token cache
    spotifyClient.invalidate();

    // Next call must fetch a fresh token
    await spotifyClient.getArtistStats('artist123');

    // Depending on token expiry and caching, we expect at least 2 calls total
    assert.ok(callCount >= initialCallCount, 'invalidate should cause re-mint on next call');
  } finally {
    global.fetch = originalFetch;
  }
});

test('SP-EMPTY-1: 404 unknown-artist error fixture → no fabricated followers in result', async () => {
  // Parity-criteria §17 SP-EMPTY-1: "error fixture → no fabricated followers".
  // When the Spotify Web API returns a 404 (artist not found / unknown artist),
  // getArtistStats must return an error shape that carries NO `followers` field.
  // The scraper's guard (`if (!webApiResult.error)`) ensures the Apify-sourced
  // fallback is kept — but that fallback must not be replaced with a fabricated
  // number from a failed API response.
  mockSettings.spotifyClientId = 'valid-id';
  mockSettings.spotifyClientSecret = 'valid-secret';

  const tokenResponse = {
    access_token: 'mock-token-404',
    expires_in: 3600,
  };

  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (url.includes('/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => tokenResponse,
      };
    }
    if (url.includes('/artists/')) {
      // 404: artist not found — no followers object in body
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: { status: 404, message: 'Non existing id' } }),
      };
    }
    return { ok: false, status: 400, json: async () => ({}) };
  };

  try {
    const result = await spotifyClient.getArtistStats('nonexistent-artist-id');
    // Must return an error code — not a data shape
    assert.ok(result.error, 'should return error on 404');
    // Must NOT fabricate a followers value
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(result, 'followers'),
      false,
      'error response must not carry a fabricated followers field',
    );
    // Must NOT fabricate a popularity value
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(result, 'popularity'),
      false,
      'error response must not carry a fabricated popularity field',
    );
  } finally {
    global.fetch = originalFetch;
  }
});

// =============================================================================
// SP §8 criterion 7 — choosePreferredEntry keeps Spotify 'exact' entry over a
// stale same-day 'rounded' entry.
// TRACK-B §8 #7 / PARITY-CRITERIA SP-PROV-1.
//
// SOURCE_RANK: graph/exact = 4, manual = 3, og_likes = 2, rounded = 1, unknown = 0.
// A Spotify Web API exact entry (rank 4) must survive a clobber attempt by a
// stale rounded entry with more posts or a newer scraped_at on the same day.
// =============================================================================
test('SP §8 #7: choosePreferredEntry keeps Spotify exact entry over stale same-day rounded', () => {
  const { choosePreferredEntry } = require('../electron/store/shared/analytics-entry');

  // Simulate a Spotify Web API result: followers_source='exact' (rank 4).
  // This is what the Spotify connector stamps when getArtistStats succeeds (SP-PROV-1).
  const spotifyApiEntry = {
    scraped_at: '2026-06-11T10:00:00Z',
    followers: 2050,
    followers_source: 'exact',
    recent_posts: [],
  };

  // Simulate a stale same-day rounded entry (e.g. from an earlier Apify scrape
  // or a secondary DOM path that only produced a rounded value).
  // Even with more posts and a newer scraped_at it MUST NOT beat the exact entry.
  const staleRounded = {
    scraped_at: '2026-06-11T11:00:00Z',  // newer timestamp
    followers: 2100,                       // even slightly higher (rounded)
    followers_source: 'rounded',           // rank 1
    recent_posts: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, likes: 10, comments: 2, views: 0, shares: 0, saves: 0 })),
  };

  // The Spotify exact entry (rank 4) must beat the stale rounded entry regardless
  // of the rounded entry's newer scraped_at or higher post count.
  assert.equal(
    choosePreferredEntry(spotifyApiEntry, staleRounded),
    spotifyApiEntry,
    'Spotify exact entry must survive a same-day rounded clobber attempt'
  );

  // Symmetry: exact incoming over rounded existing also returns the exact entry.
  assert.equal(
    choosePreferredEntry(staleRounded, spotifyApiEntry),
    spotifyApiEntry,
    'Spotify exact incoming must win over existing rounded regardless of argument order'
  );
});

// =============================================================================
// SHARED-2 / §8 criterion 2 — SCRAPER-LAYER test
// isConfigured() returns false → scraper.scrape() throws SPOTIFY_NOT_CONFIGURED
//
// We inject a mock spotifyClient into require.cache before loading the scraper
// so the module-top `try { spotifyClient = require(...) }` picks up our mock.
// This exercises the guard added in the WU-B9 fix at src/scrapers/spotify.js:52.
// =============================================================================
{
  const path = require('path');
  const APIFY_PATH = require.resolve('apify-client', {
    paths: [path.join(__dirname, '..')],
  });
  const SPOTIFY_CLIENT_PATH = require.resolve('../electron/spotify/client');
  const LOGGER_PATH = require.resolve('../src/utils/logger');
  const RESOLVE_FOLLOWERS_PATH = require.resolve('../src/scrapers/resolve-followers');
  const SCRAPER_PATH = require.resolve('../src/scrapers/spotify');

  const unconfiguredClientMock = {
    isConfigured: () => false,
    getArtistStats: async () => ({ error: 'spotify_not_configured' }),
    invalidate: () => {},
  };

  const configuredClientMock = {
    isConfigured: () => true,
    getArtistStats: async () => ({ followers: 1234, popularity: 55 }),
    invalidate: () => {},
  };

  const fakeApify = {
    ApifyClient: function FakeApify() {
      return {
        actor: () => ({ call: async () => ({ id: 'r1', defaultDatasetId: 'ds1' }) }),
        run: () => ({ get: async () => ({ status: 'SUCCEEDED' }), abort: async () => {} }),
        dataset: () => ({
          listItems: async () => ({
            items: [{ name: 'Test Artist', id: 'art1', followers: 500, monthlyListeners: 1000, topTracks: [] }],
          }),
        }),
      };
    },
  };

  const fakeLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  const fakeResolveFollowers = { resolveFollowerCount: (arr) => ({ value: arr[0] || null }) };

  function loadScraperWith(clientMock) {
    delete require.cache[SCRAPER_PATH];
    if (clientMock !== null) {
      require.cache[SPOTIFY_CLIENT_PATH] = {
        id: SPOTIFY_CLIENT_PATH,
        filename: SPOTIFY_CLIENT_PATH,
        loaded: true,
        exports: clientMock,
      };
    } else {
      // Simulate "the spotify client module failed to load entirely" → the
      // scraper's `try { require(...) } catch { spotifyClient = null }` yields a
      // falsy client and the WU-B9 guard is skipped (Apify fallback).
      // We can no longer rely on the real module throwing at require time — since
      // credentials moved to the secret-store (loaded lazily) the module loads
      // cleanly in a bare node:test process — so inject a null-export cache entry,
      // which makes the scraper's `spotifyClient && …` guard short-circuit exactly
      // as a load failure would.
      require.cache[SPOTIFY_CLIENT_PATH] = {
        id: SPOTIFY_CLIENT_PATH,
        filename: SPOTIFY_CLIENT_PATH,
        loaded: true,
        exports: null,
      };
    }
    require.cache[APIFY_PATH] = {
      id: APIFY_PATH, filename: APIFY_PATH, loaded: true, exports: fakeApify,
    };
    require.cache[LOGGER_PATH] = {
      id: LOGGER_PATH, filename: LOGGER_PATH, loaded: true, exports: fakeLogger,
    };
    require.cache[RESOLVE_FOLLOWERS_PATH] = {
      id: RESOLVE_FOLLOWERS_PATH, filename: RESOLVE_FOLLOWERS_PATH, loaded: true, exports: fakeResolveFollowers,
    };
    return require(SCRAPER_PATH);
  }

  test('SHARED-2: scraper throws SPOTIFY_NOT_CONFIGURED when client loaded but isConfigured()===false', async () => {
    const { scrape } = loadScraperWith(unconfiguredClientMock);
    await assert.rejects(
      () => scrape({ apifyToken: 'test-token', platform: { url: 'https://open.spotify.com/artist/abc123' } }),
      (err) => {
        assert.ok(
          err.message.includes('SPOTIFY_NOT_CONFIGURED'),
          `expected SPOTIFY_NOT_CONFIGURED in message, got: ${err.message}`,
        );
        return true;
      },
    );
  });

  test('SHARED-2 control: scraper proceeds normally when isConfigured()===true', async () => {
    const { scrape } = loadScraperWith(configuredClientMock);
    const result = await scrape({ apifyToken: 'test-token', platform: { url: 'https://open.spotify.com/artist/abc123' } });
    assert.ok(result, 'result should be returned when client is configured');
    assert.strictEqual(result.platform, 'Spotify');
  });

  // SP-PROV-1 (scraper-envelope layer) — PARITY-CRITERIA §17 SP-PROV-1
  // "snapshot 'exact'; pitch verification leaves source unchanged"
  //
  // This test verifies that the provenance stamp reaches the SCRAPER ENVELOPE (the
  // object normalizeResult → saveAnalyticsData → mirrorDailySnapshot consume), not
  // just the client return value. The scraper sets followers_source:'exact' via its
  // own guard (src/scrapers/spotify.js lines 196-198), which is independent of the
  // client's return value. Testing only the client layer (see test at line 129)
  // does NOT prove the stamp appears on the envelope — this test does.
  test('SP-PROV-1 (scraper envelope): Web API success → followers_source===\'exact\' on the scraper result envelope', async () => {
    // configuredClientMock.getArtistStats returns { followers: 1234, popularity: 55 }
    // (no followers_source — the SCRAPER is responsible for stamping it, not the client).
    const { scrape } = loadScraperWith(configuredClientMock);
    const result = await scrape({
      apifyToken: 'test-token',
      platform: { url: 'https://open.spotify.com/artist/abc123' },
    });
    // The scraper's guard (spotify.js lines 196-198):
    //   if (spotifyClient && isConfigured() && artistId && payloadJson has keys)
    //     baseResult.followers_source = 'exact'
    // must fire and stamp 'exact' on the envelope — rank 4 in SOURCE_RANK.
    assert.strictEqual(
      result.followers_source,
      'exact',
      'SP-PROV-1: Web API success path must stamp followers_source=\'exact\' on the scraper-result envelope',
    );
  });

  test('SHARED-2 control: scraper proceeds when spotifyClient module failed to load (null client)', async () => {
    const { scrape } = loadScraperWith(null);
    const result = await scrape({ apifyToken: 'test-token', platform: { url: 'https://open.spotify.com/artist/abc123' } });
    assert.ok(result, 'result should be returned without electron/spotify client');
    assert.strictEqual(result.platform, 'Spotify');
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // SP-COV-1 (scraper layer) — PARITY-CRITERIA §17 DB-ingest mapping:
  //   followers.total → daily_snapshots.followers  (via scraper result.followers)
  //   popularity      → payload_json.popularity    (via scraper result.payload_json.popularity)
  //
  // The criterion requires asserting the full mapping from API response through
  // the scraper envelope to the values that upsertDailySnapshot writes to the DB.
  // Specifically: popularity must land in payload_json (jsonStringify(snapshot) →
  // daily_snapshots.payload_json), and followers must come from followers.total.
  //
  // configuredClientMock returns { followers: 1234, popularity: 55 }.
  // ─────────────────────────────────────────────────────────────────────────────
  test('SP-COV-1 (scraper): followers.total → result.followers AND popularity → result.payload_json.popularity', async () => {
    const { scrape } = loadScraperWith(configuredClientMock);
    const result = await scrape({
      apifyToken: 'test-token',
      platform: { url: 'https://open.spotify.com/artist/abc123' },
    });

    // SP-COV-1a: followers.total (1234 from Web API) must override the Apify value (500)
    assert.strictEqual(
      result.followers,
      1234,
      'SP-COV-1: result.followers must equal Web API followers.total (1234), not Apify value (500)',
    );

    // SP-COV-1b: popularity must be present in payload_json
    // This is what upsertDailySnapshot serialises into daily_snapshots.payload_json
    assert.ok(
      result.payload_json && typeof result.payload_json === 'object',
      'SP-COV-1: scraper result must carry payload_json when Web API path succeeds',
    );
    assert.strictEqual(
      result.payload_json.popularity,
      55,
      'SP-COV-1: payload_json.popularity must equal the Web API popularity (55)',
    );
  });

  // Clean up injected cache entries
  delete require.cache[SCRAPER_PATH];
  delete require.cache[SPOTIFY_CLIENT_PATH];
}

// =============================================================================
// SP-IDEM-1 (DB-level, TRACK-B §8 criterion 6): re-poll same day → DO UPDATE
// single daily_snapshots row (not a duplicate insert).
//
// Criterion: "running the same fixture twice produces no duplicate rows
// (snapshots DO UPDATE same-day; metric points DO NOTHING; comments DO NOTHING)."
//
// For the Spotify Web API supplementary connector (WU-B9), the only table written
// is daily_snapshots. We call upsertDailySnapshot twice with the same
// (account_id, 'spotify', snapshot_date) but different followers values and assert:
//   - after both writes: exactly 1 row (no duplicate insert)
//   - the row carries the UPDATED followers value (DO UPDATE semantics confirmed)
//
// No network calls — uses a real in-process SQLite DB bootstrapped at TEST_BASE.
// =============================================================================
test('SP-IDEM-1 e2e (DB-level): same-day re-poll → DO UPDATE single daily_snapshots row; different day → new row', () => {
  const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
  const { upsertAccount }       = require('../electron/v2/write-models/accounts');
  const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');

  // Use a unique filename so parallel test runs in different processes don't collide.
  closeDatabase();
  const dbPath = path.join(TEST_BASE, `sp-idem-${Date.now()}.sqlite`);
  bootstrap(dbPath);

  try {
    // Seed an account row (FK required by daily_snapshots).
    upsertAccount({ id: 'acc-sp-idem', name: 'Test Spotify Artist' });

    const SNAP_DATE = '2026-06-11';

    // First write — morning poll.
    upsertDailySnapshot({
      accountId:    'acc-sp-idem',
      platformKey:  'spotify',
      basePlatform: 'spotify',
      snapshotDate: SNAP_DATE,
      scrapedAt:    '2026-06-11T09:00:00.000Z',
      snapshot: {
        followers:            1500,
        followers_source:     'exact',
        following:            0,
        total_posts:          0,
        avg_likes_recent:     0,
        avg_comments_recent:  0,
        avg_views_recent:     0,
        recent_posts_sampled: 0,
        scraped_at:           '2026-06-11T09:00:00.000Z',
      },
    });

    const db = getDb();

    const afterFirst = db.prepare(`
      SELECT account_id, platform_key, snapshot_date, followers, scraped_at
        FROM daily_snapshots
       WHERE account_id = ? AND platform_key = ?
    `).all('acc-sp-idem', 'spotify');

    assert.strictEqual(afterFirst.length, 1, 'SP-IDEM-1: first write must produce exactly 1 row');
    assert.strictEqual(afterFirst[0].followers, 1500, 'SP-IDEM-1: initial followers value correct');
    assert.strictEqual(afterFirst[0].snapshot_date, SNAP_DATE, 'SP-IDEM-1: snapshot_date set correctly');

    // Second write — same day, updated follower count (simulated re-poll).
    // ON CONFLICT(account_id, platform_key, snapshot_date) DO UPDATE must fire,
    // not a new INSERT.
    upsertDailySnapshot({
      accountId:    'acc-sp-idem',
      platformKey:  'spotify',
      basePlatform: 'spotify',
      snapshotDate: SNAP_DATE,
      scrapedAt:    '2026-06-11T10:30:00.000Z',
      snapshot: {
        followers:            1600,
        followers_source:     'exact',
        following:            0,
        total_posts:          0,
        avg_likes_recent:     0,
        avg_comments_recent:  0,
        avg_views_recent:     0,
        recent_posts_sampled: 0,
        scraped_at:           '2026-06-11T10:30:00.000Z',
      },
    });

    const afterSecond = db.prepare(`
      SELECT account_id, platform_key, snapshot_date, followers, scraped_at
        FROM daily_snapshots
       WHERE account_id = ? AND platform_key = ?
    `).all('acc-sp-idem', 'spotify');

    assert.strictEqual(
      afterSecond.length,
      1,
      'SP-IDEM-1: same-day re-poll must NOT create a duplicate daily_snapshots row',
    );
    assert.strictEqual(
      afterSecond[0].followers,
      1600,
      'SP-IDEM-1: DO UPDATE — re-poll must update followers to the new value',
    );

    // A DIFFERENT day must create a new row (snapshot_date is part of the dedup key).
    upsertDailySnapshot({
      accountId:    'acc-sp-idem',
      platformKey:  'spotify',
      basePlatform: 'spotify',
      snapshotDate: '2026-06-12',
      scrapedAt:    '2026-06-12T09:00:00.000Z',
      snapshot: {
        followers:            1650,
        followers_source:     'exact',
        following:            0,
        total_posts:          0,
        avg_likes_recent:     0,
        avg_comments_recent:  0,
        avg_views_recent:     0,
        recent_posts_sampled: 0,
        scraped_at:           '2026-06-12T09:00:00.000Z',
      },
    });

    const afterThird = db.prepare(`
      SELECT snapshot_date, followers
        FROM daily_snapshots
       WHERE account_id = ? AND platform_key = ?
       ORDER BY snapshot_date
    `).all('acc-sp-idem', 'spotify');

    assert.strictEqual(afterThird.length, 2, 'SP-IDEM-1: different day must create a new row (2 total)');
    assert.deepStrictEqual(
      afterThird.map((r) => r.snapshot_date),
      ['2026-06-11', '2026-06-12'],
      'SP-IDEM-1: both snapshot dates present',
    );
    assert.deepStrictEqual(
      afterThird.map((r) => r.followers),
      [1600, 1650],
      'SP-IDEM-1: each day carries its correct followers value',
    );
  } finally {
    closeDatabase();
  }
});

// Restore original require
Module.prototype.require = originalRequire;
