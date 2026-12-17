'use strict';

// TRACK-B §8 criterion 8 — "zero posts → recent_posts: [], averages 0, no
// fabricated followers (null stays null with unknown)" — combined path coverage
// for the Spotify scraper.
//
// The Spotify Web API connector (WU-B9) is SUPPLEMENTARY: when configured and
// an artist ID is present it OVERRIDES the Apify-sourced follower count.  The
// §8 criterion requires that when the Web API returns an error AND Apify also
// returns no follower count, the result's `followers` stays null — no fabricated
// value is introduced.
//
// Prior tests in scraper-followers-provenance.test.js and
// spotify-monthly-listeners.test.js cover the no-client / unconfigured client
// path.  This file covers the NEW case: client IS configured, Web API call is
// attempted, Web API returns an error, Apify payload has no followers field.
//
// Harness: stub apify-client, logger, AND electron/spotify/client in
// require.cache BEFORE loading src/scrapers/spotify so that each module
// isolates cleanly.  No live network calls.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ---------------------------------------------------------------------------
// Resolve paths before any require so stubs land before the real module loads.
// ---------------------------------------------------------------------------
const APIFY_PATH = require.resolve('apify-client', {
  paths: [path.join(__dirname, '..')],
});
const LOGGER_PATH = require.resolve('../src/utils/logger');
const SPOTIFY_CLIENT_PATH = require.resolve('../electron/spotify/client');

// ---------------------------------------------------------------------------
// Mutable state shared across tests.
// ---------------------------------------------------------------------------
let NEXT_ITEMS = [];
// Controls what getArtistStats returns during each test.
let MOCK_WEB_API_RESULT = { error: 'spotify_api_error' };

// ---------------------------------------------------------------------------
// Stubs — installed BEFORE requiring the scraper.
// ---------------------------------------------------------------------------
function makeFakeApifyClient() {
  return {
    actor() {
      return { call: async () => ({ id: 'run1', defaultDatasetId: 'ds1' }) };
    },
    run() {
      return {
        get: async () => ({ status: 'SUCCEEDED' }),
        abort: async () => {},
      };
    },
    dataset() {
      return { listItems: async () => ({ items: NEXT_ITEMS }) };
    },
  };
}

require.cache[APIFY_PATH] = {
  id: APIFY_PATH,
  filename: APIFY_PATH,
  loaded: true,
  exports: { ApifyClient: function ApifyClient() { return makeFakeApifyClient(); } },
};

require.cache[LOGGER_PATH] = {
  id: LOGGER_PATH,
  filename: LOGGER_PATH,
  loaded: true,
  exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
};

// The mock Spotify Web API client: CONFIGURED + artistStats returns whatever
// MOCK_WEB_API_RESULT holds.  This simulates a fully-wired connector where
// the Web API call is attempted but fails.
require.cache[SPOTIFY_CLIENT_PATH] = {
  id: SPOTIFY_CLIENT_PATH,
  filename: SPOTIFY_CLIENT_PATH,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getArtistStats: async () => MOCK_WEB_API_RESULT,
    invalidate: () => 0,
  },
};

// Now load the scraper — it will pick up all three stubs above.
const { scrape } = require('../src/scrapers/spotify');

const BASE_CONFIG = {
  apifyToken: 'test-token',
  // Use a URL form so the scraper extracts no bare artistId from the config.
  // The artistId must come from the Apify actor response (artist.id/artistId).
  platform: { url: 'https://open.spotify.com/artist/abc123' },
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('SP §8 #8 combined path: Web API error + Apify null followers → followers stays null, not fabricated', async () => {
  // Apify returns an artist with NO followers field — resolveFollowerCount → null.
  // The mock client IS configured and DOES have an artistId available (actor.id field).
  // Web API call is attempted but returns an error.
  NEXT_ITEMS = [{
    name: 'Ghost Artist',
    id: 'abc123',               // artistId present → Web API path is triggered
    monthlyListeners: 51000,
    topTracks: [],
    // No `followers` field — absent means null from resolveFollowerCount
  }];
  MOCK_WEB_API_RESULT = { error: 'spotify_api_error' };

  const out = await scrape(BASE_CONFIG);

  // The critical assertion: null must not be replaced with a fabricated number.
  assert.strictEqual(out.followers, null, 'followers must remain null when both Apify and Web API provide no count');

  // followers_source must NOT be stamped (that requires a successful Web API response)
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(out, 'followers_source'),
    false,
    'followers_source must be absent when Web API failed (no override occurred)',
  );

  // Sanity: monthly_listeners and recent_posts are still correctly populated.
  assert.strictEqual(out.monthly_listeners, 51000);
  assert.deepStrictEqual(out.recent_posts, []);
});

test('SP §8 #8 combined path: Web API network timeout + Apify null followers → followers stays null', async () => {
  NEXT_ITEMS = [{
    name: 'Timeout Artist',
    id: 'abc123',
    monthlyListeners: 80000,
    topTracks: [],
  }];
  MOCK_WEB_API_RESULT = { error: 'spotify_timeout' };

  const out = await scrape(BASE_CONFIG);

  assert.strictEqual(out.followers, null, 'followers must remain null on a Web API timeout');
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(out, 'followers_source'),
    false,
    'followers_source must be absent on timeout fallback',
  );
});

test('SP §8 #8 combined path: Web API auth error + Apify null followers → followers stays null', async () => {
  NEXT_ITEMS = [{
    name: 'Auth Error Artist',
    id: 'abc123',
    monthlyListeners: 30000,
    topTracks: [],
  }];
  MOCK_WEB_API_RESULT = { error: 'spotify_auth_required' };

  const out = await scrape(BASE_CONFIG);

  assert.strictEqual(out.followers, null, 'followers must remain null on a Web API auth error');
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(out, 'followers_source'),
    false,
    'followers_source must be absent when auth error prevented override',
  );
});

test('SP §8 #8 combined path: Web API success overrides null Apify followers (positive control)', async () => {
  // Confirm the positive path: when Web API succeeds, null is correctly replaced.
  NEXT_ITEMS = [{
    name: 'Override Artist',
    id: 'abc123',
    monthlyListeners: 120000,
    topTracks: [],
    // No `followers` field in Apify — null to start
  }];
  MOCK_WEB_API_RESULT = { followers: 95000, popularity: 72, followers_source: 'exact' };

  const out = await scrape(BASE_CONFIG);

  assert.strictEqual(out.followers, 95000, 'Web API success must override null Apify followers');
  assert.strictEqual(out.followers_source, 'exact', 'followers_source must be exact on successful Web API override');
});

test('SP §8 #8 combined path: no artistId → Web API path skipped, null stays null without fabrication', async () => {
  // When no artistId is available from the Apify response, the Web API path is
  // never entered regardless of isConfigured().  Null must still propagate safely.
  NEXT_ITEMS = [{
    name: 'No-ID Artist',
    // No `id` or `artistId` field
    monthlyListeners: 20000,
    topTracks: [],
  }];
  // If the path were entered incorrectly, it would call getArtistStats — ensure
  // we don't trip over a success fixture by setting it to a value that would be
  // obviously wrong if accidentally used.
  MOCK_WEB_API_RESULT = { followers: 99999999, popularity: 99, followers_source: 'exact' };

  const out = await scrape(BASE_CONFIG);

  // Without an artistId, the Web API block condition (artistId truthy) is false.
  // Followers must still be null (from Apify with no followers field).
  assert.strictEqual(out.followers, null, 'no artistId → Web API skipped → null preserved');
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(out, 'followers_source'),
    false,
    'followers_source must be absent when Web API path was not entered',
  );
  assert.strictEqual(out.monthly_listeners, 20000);
});

// ---------------------------------------------------------------------------
// Cache cleanup — remove the stubs and the scraper from require.cache so that
// test files loaded later in the same process (e.g. scraper-followers-provenance
// .test.js) start with a clean slate and do not inherit the mock client.
// This prevents the "isConfigured:true stub poisons later loads" interference.
// ---------------------------------------------------------------------------
const SCRAPER_PATH = require.resolve('../src/scrapers/spotify');
delete require.cache[SPOTIFY_CLIENT_PATH];
delete require.cache[SCRAPER_PATH];
