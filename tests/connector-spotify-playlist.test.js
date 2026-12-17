'use strict';

// Spotify Web API — playlist follower stats + URL id parsing (migration 041).
// getPlaylistStats mirrors getArtistStats (never throws; fixture-exact mapping;
// transient-vs-revocation split inherited from spotifyGet). parsePlaylistId is
// tested against the three shapers' stored playlist_url shapes.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const mockSettings = {};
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

function configure() {
  mockSettings.spotifyClientId = 'valid-client-id';
  mockSettings.spotifyClientSecret = 'valid-client-secret';
}

// ---------------------------------------------------------------------------
// parsePlaylistId
// ---------------------------------------------------------------------------

test('parsePlaylistId: bare open.spotify.com URL (groover / submithub / dailyplaylists shape)', () => {
  assert.equal(
    spotifyClient.parsePlaylistId('https://open.spotify.com/playlist/ANqLAv7fp6meW31LGo7iwJ'),
    'ANqLAv7fp6meW31LGo7iwJ'
  );
});

test('parsePlaylistId: tolerates ?si= query strings (groover share links)', () => {
  assert.equal(
    spotifyClient.parsePlaylistId('https://open.spotify.com/playlist/ANqLAv7fp6meW31LGo7iwJ?si=abc123&pt=xyz'),
    'ANqLAv7fp6meW31LGo7iwJ'
  );
});

test('parsePlaylistId: tolerates international/locale prefixes (/intl-pt/)', () => {
  assert.equal(
    spotifyClient.parsePlaylistId('https://open.spotify.com/intl-pt/playlist/4cLW7GMW4bEXMqjjdmJmP3'),
    '4cLW7GMW4bEXMqjjdmJmP3'
  );
});

test('parsePlaylistId: returns null for non-playlist / non-Spotify URLs', () => {
  assert.equal(spotifyClient.parsePlaylistId('https://open.spotify.com/artist/4abc'), null);
  assert.equal(spotifyClient.parsePlaylistId('https://soundcloud.com/some/set'), null);
  assert.equal(spotifyClient.parsePlaylistId(''), null);
  assert.equal(spotifyClient.parsePlaylistId(null), null);
  assert.equal(spotifyClient.parsePlaylistId(undefined), null);
});

// ---------------------------------------------------------------------------
// getPlaylistStats
// ---------------------------------------------------------------------------

test('getPlaylistStats: empty id returns error, never throws', async () => {
  const r = await spotifyClient.getPlaylistStats('');
  assert.match(r.error, /invalid_playlist_id/);
});

test('getPlaylistStats: unconfigured client returns spotify_not_configured', async () => {
  mockSettings.spotifyClientId = '';
  mockSettings.spotifyClientSecret = '';
  const r = await spotifyClient.getPlaylistStats('pl123');
  assert.match(r.error, /spotify_not_configured/);
});

test('getPlaylistStats: parses followers.total + name from fixture', async () => {
  configure();
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (String(url).includes('/api/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    }
    // Should request the playlists endpoint with the fields filter.
    assert.match(String(url), /\/playlists\/pl123\?fields=followers\.total,name/);
    return { ok: true, status: 200, json: async () => ({ followers: { total: 8421 }, name: 'Chill Vibes' }) };
  };
  try {
    const r = await spotifyClient.getPlaylistStats('pl123');
    assert.equal(r.followers, 8421);
    assert.equal(r.name, 'Chill Vibes');
    assert.equal(r.error, undefined);
  } finally {
    global.fetch = originalFetch;
  }
});

test('getPlaylistStats: missing followers field → honest error', async () => {
  configure();
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/api/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    }
    return { ok: true, status: 200, json: async () => ({ name: 'No Followers Field' }) };
  };
  try {
    const r = await spotifyClient.getPlaylistStats('pl123');
    assert.match(r.error, /spotify_missing_followers_field/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('getPlaylistStats: 404 → spotify_api_error (transient/revocation split inherited from spotifyGet)', async () => {
  configure();
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/api/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    }
    return { ok: false, status: 404, json: async () => ({ error: { status: 404 } }) };
  };
  try {
    const r = await spotifyClient.getPlaylistStats('pl123');
    assert.match(r.error, /spotify_api_error/);
  } finally {
    global.fetch = originalFetch;
  }
});
