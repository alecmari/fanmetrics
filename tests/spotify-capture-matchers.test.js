'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// tests/spotify-capture-matchers.test.js
// ─────────────────────────────────────────────────────────────────────────────
// URL classification tests for the capture shaper
//   electron/capture/shapers/spotify.js
//
// Covers:
//   1. New per-song / per-release matchers added 2026-06-15 hardening
//   2. Existing artist-level matchers (regression)
//   3. URL helper exports: _songIdFromUrl, _releaseIdFromUrl
//
// ALL tests are OFFLINE — no network, no DB, no Electron.
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/spotify');

// ─────────────────────────────────────────────────────────────────────────────
// Fixture helpers — canonical 22-char Spotify ids used throughout
// ─────────────────────────────────────────────────────────────────────────────
const ARTIST_ID  = '5VwbPHL6PkVk9LXCpQ2V9Z';   // 22 chars
const SONG_ID    = 'OrkcgpNhy2bRMl66uR4UdQ';    // 22 chars
const RELEASE_ID = '0GjEhVFGZW8afUYGChu3Rr';   // 22 chars
const BUILD_ID   = 'B7cJeKabcDefGhiJklMno'; // fake NextJS build id

const AEV  = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST_ID}`;
const S4X  = `https://generic.wg.spotify.com/s4x-insights-api/v1/artist/${ARTIST_ID}`;
const CAT1 = `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST_ID}`;
const CAT2 = `https://generic.wg.spotify.com/catalog-view/v2/artist/${ARTIST_ID}`;
const SSV  = `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST_ID}/recording/${SONG_ID}`;
const FRE  = `https://generic.wg.spotify.com/fanatic-release-engagement/v2/artist/${ARTIST_ID}`;
const NEXT = `https://artists.spotify.com/c/_next/data/${BUILD_ID}/en/artist/${ARTIST_ID}`;

// ─────────────────────────────────────────────────────────────────────────────
// 1. tracks-isrc
// ─────────────────────────────────────────────────────────────────────────────

test('matches: api.spotify.com/v1/tracks/<id> → tracks-isrc', () => {
  const url = `https://api.spotify.com/v1/tracks/${SONG_ID}`;
  assert.equal(shaper.matches(url), 'tracks-isrc');
});

test('matches: api.spotify.com/v1/tracks?ids=… batch → tracks-isrc', () => {
  const url = `https://api.spotify.com/v1/tracks?ids=${SONG_ID},4iV5W9uYEdYUVa79Axb7Rh`;
  assert.equal(shaper.matches(url), 'tracks-isrc');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. song-playlists
// ─────────────────────────────────────────────────────────────────────────────

test('matches: song-stats-view top-playlists?time-filter=1year → song-playlists', () => {
  const url = `${SSV}/top-playlists?time-filter=1year`;
  assert.equal(shaper.matches(url), 'song-playlists');
});

test('matches: song-stats-view recent-playlists?time-filter=7day → song-playlists', () => {
  const url = `${SSV}/recent-playlists?time-filter=7day`;
  assert.equal(shaper.matches(url), 'song-playlists');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. song-sources (per-song sos-* — must NOT match artist-level stream-sources)
// ─────────────────────────────────────────────────────────────────────────────

test('matches: song-stats-view sos-aggregates → song-sources', () => {
  const url = `${SSV}/sos-aggregates`;
  assert.equal(shaper.matches(url), 'song-sources', 'sos-aggregates must be song-sources');
});

test('matches: song-stats-view sos-breakdown → song-sources', () => {
  const url = `${SSV}/sos-breakdown`;
  assert.equal(shaper.matches(url), 'song-sources', 'sos-breakdown must be song-sources');
});

test('matches: song-stats-view sos-aggregates is NOT stream-sources (artist-level)', () => {
  const url = `${SSV}/sos-aggregates`;
  assert.notEqual(shaper.matches(url), 'stream-sources',
    'per-song sos URL must NEVER collapse into artist-level stream-sources');
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. release-engagement
// ─────────────────────────────────────────────────────────────────────────────

test('matches: audience/release-engagement/<id>?country= → release-engagement', () => {
  const url = `${AEV}/audience/release-engagement/${RELEASE_ID}?country=US`;
  assert.equal(shaper.matches(url), 'release-engagement');
});

test('matches: fanatic-release-engagement/v2/…/release/<id> → release-engagement', () => {
  const url = `${FRE}/release/${RELEASE_ID}`;
  assert.equal(shaper.matches(url), 'release-engagement');
});

test('matches: _next/data release-engagement.json → release-engagement', () => {
  const url = `${NEXT}/audience/release-engagement/${RELEASE_ID}.json`;
  assert.equal(shaper.matches(url), 'release-engagement');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. releases-v2
// ─────────────────────────────────────────────────────────────────────────────

test('matches: catalog-view/v2/artist/<id>/releases?time-filter=28day → releases-v2', () => {
  const url = `${CAT2}/releases?time-filter=28day`;
  assert.equal(shaper.matches(url), 'releases-v2');
});

test('matches: _next/data music/releases.json → releases-v2', () => {
  const url = `${NEXT}/music/releases.json`;
  assert.equal(shaper.matches(url), 'releases-v2');
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. audience-segments-next
// ─────────────────────────────────────────────────────────────────────────────

test('matches: _next/data /segments.json → audience-segments-next', () => {
  const url = `${NEXT}/audience/segments.json`;
  assert.equal(shaper.matches(url), 'audience-segments-next');
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Regression — existing artist-level classifications still hold
// ─────────────────────────────────────────────────────────────────────────────

test('REGRESSION: catalog-view/v1 /songs → songs', () => {
  const url = `${CAT1}/songs?time-filter=28day`;
  assert.equal(shaper.matches(url), 'songs', 'songs matcher not disturbed by new matchers');
});

test('REGRESSION: audience-engagement-view /stats → stats', () => {
  const url = `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`;
  assert.equal(shaper.matches(url), 'stats');
});

test('REGRESSION: audience-engagement-view /gender → gender', () => {
  const url = `${AEV}/gender?time_filter=28day`;
  assert.equal(shaper.matches(url), 'gender');
});

test('REGRESSION: audience-engagement-view /gender-by-age → gender-by-age', () => {
  const url = `${AEV}/gender-by-age?time_filter=28day`;
  assert.equal(shaper.matches(url), 'gender-by-age');
});

test('REGRESSION: audience-engagement-view /locations → locations', () => {
  const url = `${AEV}/locations?time_filter=28day`;
  assert.equal(shaper.matches(url), 'locations');
});

test('REGRESSION: audience-engagement-view /top-cities → top-cities', () => {
  const url = `${AEV}/top-cities?time_filter=28day`;
  assert.equal(shaper.matches(url), 'top-cities');
});

test('REGRESSION: stream-source URL → stream-sources', () => {
  const url = `https://generic.wg.spotify.com/stream-source-view/v1/artist/${ARTIST_ID}/stream-source`;
  assert.equal(shaper.matches(url), 'stream-sources');
});

test('REGRESSION: s4x-insights-api /streams-by-source → stream-sources', () => {
  const url = `${S4X}/streams-by-source`;
  assert.equal(shaper.matches(url), 'stream-sources');
});

test('REGRESSION: s4x-insights-api /source-breakdown → stream-sources', () => {
  const url = `${S4X}/source-breakdown`;
  assert.equal(shaper.matches(url), 'stream-sources');
});

test('REGRESSION: unrelated URL → null', () => {
  assert.equal(shaper.matches('https://artists.spotify.com/c/artist/ABC/music'), null);
  assert.equal(shaper.matches('https://accounts.spotify.com/login'), null);
  assert.equal(shaper.matches(''), null);
  assert.equal(shaper.matches(null), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Ordering: song-sources before stream-sources
//    A per-song sos URL that also contains 'source' must be classified as
//    song-sources and must NOT fall through to the stream-sources catch-all.
// ─────────────────────────────────────────────────────────────────────────────

test('Ordering: song-stats-view sos URL wins over stream-sources catch-all', () => {
  const url = `${SSV}/sos-aggregates`;
  const role = shaper.matches(url);
  assert.equal(role, 'song-sources', 'song-stats-view sos-aggregates must be song-sources not stream-sources');
  assert.notEqual(role, 'stream-sources');
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. _isSourceUrl
// ─────────────────────────────────────────────────────────────────────────────

test('_isSourceUrl: stream-source in URL → true', () => {
  assert.equal(shaper._isSourceUrl(`https://generic.wg.spotify.com/s4x/artist/X/stream-source`), true);
});

test('_isSourceUrl: source-breakdown in URL → true', () => {
  assert.equal(shaper._isSourceUrl(`https://generic.wg.spotify.com/s4x/artist/X/source-breakdown`), true);
});

test('_isSourceUrl: discovery-breakdown in URL → true', () => {
  assert.equal(shaper._isSourceUrl(`https://generic.wg.spotify.com/s4x/artist/X/discovery-breakdown`), true);
});

test('_isSourceUrl: streams-discovery in URL → true', () => {
  assert.equal(shaper._isSourceUrl(`https://generic.wg.spotify.com/s4x/artist/X/streams-discovery`), true);
});

test('_isSourceUrl: /stats URL → false', () => {
  assert.equal(shaper._isSourceUrl(`${AEV}/stats?from_date=a`), false);
});

test('_isSourceUrl: /gender URL → false', () => {
  assert.equal(shaper._isSourceUrl(`${AEV}/gender?time_filter=28day`), false);
});

test('_isSourceUrl: artists.spotify.com /music page → false', () => {
  assert.equal(shaper._isSourceUrl('https://artists.spotify.com/c/artist/X/music'), false);
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. _songIdFromUrl
// ─────────────────────────────────────────────────────────────────────────────

test('_songIdFromUrl: /recording/<22charId>/ extracts id', () => {
  const url = `${SSV}/top-playlists?time-filter=1year`;
  assert.equal(shaper._songIdFromUrl(url), SONG_ID);
});

test('_songIdFromUrl: /song/<22charId>/ extracts id from page route', () => {
  const url = `${NEXT}/song/${SONG_ID}/playlists`;
  assert.equal(shaper._songIdFromUrl(url), SONG_ID);
});

test('_songIdFromUrl: URL without a recording/song segment → null', () => {
  assert.equal(shaper._songIdFromUrl(`${AEV}/stats?from_date=2026-01-01`), null);
});

test('_songIdFromUrl: short id (< 16 chars) → null', () => {
  const url = `https://generic.wg.spotify.com/song-stats-view/v1/recording/short12/stats`;
  assert.equal(shaper._songIdFromUrl(url), null, 'short id rejected (not a valid Spotify id)');
});

test('_songIdFromUrl: null/empty input → null', () => {
  assert.equal(shaper._songIdFromUrl(null), null);
  assert.equal(shaper._songIdFromUrl(''), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 11. _releaseIdFromUrl
// ─────────────────────────────────────────────────────────────────────────────

test('_releaseIdFromUrl: /release-engagement/<22charId> extracts id', () => {
  const url = `${AEV}/audience/release-engagement/${RELEASE_ID}?country=US`;
  assert.equal(shaper._releaseIdFromUrl(url), RELEASE_ID);
});

test('_releaseIdFromUrl: /release/<22charId> extracts id from fanatic API', () => {
  const url = `${FRE}/release/${RELEASE_ID}`;
  assert.equal(shaper._releaseIdFromUrl(url), RELEASE_ID);
});

test('_releaseIdFromUrl: URL without release segment → null', () => {
  assert.equal(shaper._releaseIdFromUrl(`${AEV}/stats`), null);
});

test('_releaseIdFromUrl: null/empty input → null', () => {
  assert.equal(shaper._releaseIdFromUrl(null), null);
  assert.equal(shaper._releaseIdFromUrl(''), null);
});

test('_releaseIdFromUrl: short release id (< 16 chars) → null', () => {
  const url = `https://generic.wg.spotify.com/fanatic-release-engagement/v2/release/short12`;
  assert.equal(shaper._releaseIdFromUrl(url), null, 'short id rejected');
});

// ─────────────────────────────────────────────────────────────────────────────
// 12. Priority: releases-v2 vs songs
//     catalog-view/v2/releases must be releases-v2, not songs
// ─────────────────────────────────────────────────────────────────────────────

test('Priority: catalog-view/v2/releases → releases-v2, NOT songs', () => {
  const url = `${CAT2}/releases?time-filter=28day`;
  assert.equal(shaper.matches(url), 'releases-v2');
  assert.notEqual(shaper.matches(url), 'songs');
});

test('Priority: catalog-view/v1/songs → songs, NOT releases-v2', () => {
  const url = `${CAT1}/songs?time-filter=28day`;
  assert.equal(shaper.matches(url), 'songs');
  assert.notEqual(shaper.matches(url), 'releases-v2');
});

// ─────────────────────────────────────────────────────────────────────────────
// 13. Edge cases
// ─────────────────────────────────────────────────────────────────────────────

test('matches: undefined input → null, does not throw', () => {
  assert.doesNotThrow(() => shaper.matches(undefined));
  assert.equal(shaper.matches(undefined), null);
});

test('matches: numeric input → null, does not throw', () => {
  assert.doesNotThrow(() => shaper.matches(42));
  assert.equal(shaper.matches(42), null);
});
