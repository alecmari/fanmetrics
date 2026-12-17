'use strict';

// Spotify capture shaper — artist-home endpoint + attribution fix tests.
//
// Covers:
//   1. Matcher: s4x-home-service /v1/artist-home is classified as 'artist-home'.
//   2. Matcher collision guard: /v1/artist-home-metrics is NOT classified as 'artist-home'.
//   3. Attribution fix: artistRef.name is non-null when the artist name is carried
//      by any observed response (profile endpoint or artist-home body).
//   4. Honest-null: artistRef.name stays null when no name source fires.
//   5. CAPTURE_DIAG gate: body dump is gated on process.env.CAPTURE_DIAG
//      (no throw; returns {roles:[]}).
//
// Parser, role emission, and checklist wiring are DEFERRED pending live body
// confirmation — this file tests ONLY the matcher and attribution pieces.

const test   = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/spotify');

const ARTIST_ID = 'dlcBTt8hKFL2r8D17YJlBf';
const AEV       = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST_ID}`;

// Minimal stats + meta so buildPayload's harvest-gate passes.
const STATS_28D = {
  streams:   { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
  monthly_active_listeners: { monthlyActiveListeners: { currentPeriodAgg: '1500' } },
};
const META = { latestDate: '2026-06-14' };
const SONGS_BODY = {
  songs: [{ trackName: 'Superimpose', numStreams: '1000', numListeners: '500', numSavers: '50' }],
};

// Realistic artist-home body shape (per spec, unconfirmed exact keys).
const ARTIST_HOME_BODY = {
  artistId: ARTIST_ID,
  artistName: 'Elias Thorne III',
  mostRecentSegmentCounts: {
    date: '2026-06-14',
    listeners: {
      active:          { total: '1602', super: '120', moderate: '800', light: '682' },
      programmed:      '43266',
      previouslyActive:'8547',
      reactivated:     '410',
      newActive:       '95',
      newListeners:    '320',
    },
  },
};

// Artist profile body (artist-identity-view /profile).
const PROFILE_BODY = {
  name: 'Elias Thorne III',
  followers: { totalCount: 12345 },
  monthlyListeners: 53415,
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. Matcher — artist-home URL is classified as 'artist-home'
// ─────────────────────────────────────────────────────────────────────────────
test('matcher: s4x-home-service /v1/artist-home matches "artist-home"', () => {
  const url = `https://s4x-home-service.spotify.com/v1/artist-home?artistId=${ARTIST_ID}`;
  assert.equal(shaper.matches(url), 'artist-home',
    'artist-home endpoint must be classified as "artist-home"');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Collision guard — artist-home-metrics must NOT match 'artist-home'
// ─────────────────────────────────────────────────────────────────────────────
test('matcher: artist-home-metrics URL is NOT classified as "artist-home"', () => {
  const url = `https://s4x-home-service.spotify.com/v1/artist-home-metrics?artistId=${ARTIST_ID}&dateRange=LAST_28_DAYS`;
  const id = shaper.matches(url);
  assert.notEqual(id, 'artist-home',
    'artist-home-metrics must not collide with the artist-home matcher');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Attribution fix: artistRef.name non-null via profile endpoint
// ─────────────────────────────────────────────────────────────────────────────
test('attribution: artistRef.name is non-null when artist-identity-view /profile fires', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-17&to_date=2026-06-14`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({
    url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST_ID}/songs?time-filter=28day`,
    json: SONGS_BODY,
  }, state);
  // Feed the profile response (artist-identity-view).
  shaper.shape({
    url: `https://generic.wg.spotify.com/artist-identity-view/v2/profile/${ARTIST_ID}`,
    json: PROFILE_BODY,
  }, state);

  const payload = shaper.buildPayload(state);
  assert.ok(payload.artistRef.name !== null,
    'artistRef.name must be non-null when profile fires');
  assert.equal(payload.artistRef.name, 'Elias Thorne III',
    'artistRef.name must equal the name from the profile response');
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Attribution fix: artistRef.name non-null via artist-home body
//    (when profile endpoint does not fire — the S4A _next/data migration case)
// ─────────────────────────────────────────────────────────────────────────────
test('attribution: artistRef.name non-null via artist-home body when profile never fires', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-17&to_date=2026-06-14`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({
    url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST_ID}/songs?time-filter=28day`,
    json: SONGS_BODY,
  }, state);
  // Feed the artist-home response (no profile response).
  shaper.shape({
    url: `https://s4x-home-service.spotify.com/v1/artist-home?artistId=${ARTIST_ID}`,
    json: ARTIST_HOME_BODY,
  }, state);

  const payload = shaper.buildPayload(state);
  assert.ok(payload.artistRef.name !== null,
    'artistRef.name must be non-null when artist-home carries the name');
  assert.equal(payload.artistRef.name, 'Elias Thorne III',
    'artistRef.name must equal artistName from artist-home body');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Honest-null: artistRef.name stays null when no name source fires
// ─────────────────────────────────────────────────────────────────────────────
test('attribution: artistRef.name stays null when no name source fires (no fabrication)', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-17&to_date=2026-06-14`, json: STATS_28D }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);
  shaper.shape({
    url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST_ID}/songs?time-filter=28day`,
    json: SONGS_BODY,
  }, state);
  // No profile, no artist-home → name must stay null.
  const payload = shaper.buildPayload(state);
  assert.equal(payload.artistRef.name, null,
    'artistRef.name must remain null when no name source fires (no fabrication)');
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. CAPTURE_DIAG gate: artist-home case does not throw; returns roles:[]
// ─────────────────────────────────────────────────────────────────────────────
test('artist-home case: returns {roles:[]} and does not throw (CAPTURE_DIAG off)', () => {
  const state = shaper.createState();
  const artistHomeUrl = `https://s4x-home-service.spotify.com/v1/artist-home?artistId=${ARTIST_ID}`;
  let result;
  assert.doesNotThrow(() => {
    result = shaper.shape({ url: artistHomeUrl, json: ARTIST_HOME_BODY }, state);
  }, 'artist-home case must not throw');
  assert.ok(result !== null, 'shape() must return non-null for a matched URL');
  assert.deepEqual(result.roles, [],
    'artist-home case must return roles:[] (role emission deferred pending live body)');
});

test('artist-home case: returns {roles:[]} with CAPTURE_DIAG set (body dump gated)', () => {
  // Temporarily set CAPTURE_DIAG and verify no throw + still roles:[].
  const prev = process.env.CAPTURE_DIAG;
  process.env.CAPTURE_DIAG = '1';
  try {
    const state = shaper.createState();
    const artistHomeUrl = `https://s4x-home-service.spotify.com/v1/artist-home?artistId=${ARTIST_ID}`;
    let result;
    assert.doesNotThrow(() => {
      result = shaper.shape({ url: artistHomeUrl, json: ARTIST_HOME_BODY }, state);
    }, 'artist-home case must not throw under CAPTURE_DIAG');
    assert.deepEqual(result.roles, [],
      'artist-home case must still return roles:[] under CAPTURE_DIAG');
  } finally {
    if (prev === undefined) delete process.env.CAPTURE_DIAG;
    else process.env.CAPTURE_DIAG = prev;
  }
});
