'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub apify-client and the logger BEFORE requiring the scraper. The scraper
// constructs `new ApifyClient(...)` and drives a fake actor run that returns
// whatever the current test wants the actor's first item to be.
// ---------------------------------------------------------------------------
const APIFY_PATH = require.resolve('apify-client', {
  paths: [path.join(__dirname, '..')],
});
const LOGGER_PATH = require.resolve('../src/utils/logger');
// The Spotify Web API client now loads cleanly in a bare node:test process
// (credentials live in the secret-store, required lazily — no settings-store at
// module top). The scraper's WU-B9 guard therefore calls isConfigured(); in a
// non-electron test the real secret-store is unreachable, so we stub the client
// with isConfigured()===true to exercise the Apify path these tests target.
const SPOTIFY_CLIENT_PATH = require.resolve('../electron/spotify/client');

let NEXT_ITEMS = [];

function makeFakeClient() {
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
  exports: { ApifyClient: function ApifyClient() { return makeFakeClient(); } },
};

require.cache[LOGGER_PATH] = {
  id: LOGGER_PATH,
  filename: LOGGER_PATH,
  loaded: true,
  exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
};

require.cache[SPOTIFY_CLIENT_PATH] = {
  id: SPOTIFY_CLIENT_PATH,
  filename: SPOTIFY_CLIENT_PATH,
  loaded: true,
  exports: { isConfigured: () => true, getArtistStats: async () => ({ error: 'not_used' }), invalidate: () => {} },
};

const { scrape } = require('../src/scrapers/spotify');

const BASE_CONFIG = {
  apifyToken: 'test-token',
  platform: { url: 'https://open.spotify.com/artist/abc123' },
};

test('spotify: absent monthlyListeners is NOT coerced to 0 (omitted → snapshot stores null)', async () => {
  // Actor item with NO monthlyListeners field — a failed/omitted reading.
  NEXT_ITEMS = [{ name: 'Ghost Artist', followers: 500, topTracks: [] }];
  const out = await scrape(BASE_CONFIG);
  // Must NOT fabricate a 0. The key is omitted so the snapshot write's
  // `?? null` persists null (skipped by trends), not a real 0 row.
  assert.equal(
    Object.prototype.hasOwnProperty.call(out, 'monthly_listeners'),
    false,
    'monthly_listeners should be omitted when the actor did not report it',
  );
  assert.notEqual(out.monthly_listeners, 0);
});

test('spotify: null monthlyListeners is NOT coerced to 0', async () => {
  NEXT_ITEMS = [{ name: 'Null Artist', followers: 500, monthlyListeners: null, topTracks: [] }];
  const out = await scrape(BASE_CONFIG);
  assert.equal(
    Object.prototype.hasOwnProperty.call(out, 'monthly_listeners'),
    false,
  );
});

test('spotify: a legitimately-present monthlyListeners value is preserved', async () => {
  NEXT_ITEMS = [{ name: 'Real Artist', followers: 500, monthlyListeners: 42000, topTracks: [] }];
  const out = await scrape(BASE_CONFIG);
  assert.equal(out.monthly_listeners, 42000);
});
