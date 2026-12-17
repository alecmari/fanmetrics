'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// tests/spotify-insights-parsers.test.js
// ─────────────────────────────────────────────────────────────────────────────
// Pure-parser unit tests for the NEW parsers added in the 2026-06-15 Spotify
// capture hardening pass.  All tests are OFFLINE — synthetic fixtures only,
// no network, no DB, no Electron.
//
// Parsers under test (exported from
//   electron/internal-tier/observer/shapers/spotify.js):
//
//   _parseSongPlaylists(json)     → { total, playlists: [{…}] }
//   _parseReleaseEngagement(json) → { title, mal, intentional, intentionalPct }
//   _parseTrackIsrc(json)         → { [trackId]: isrc }
//   _parseReleasesV2(json)        → [{ albumId, title, releaseType, … }]
//   _parseAudienceChange(json)    → { reactivated, newActive, newListeners }
//   _parseReleasesJson(json)      → canvas/spotifyId sub-contract
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');

const parsers = require('../electron/internal-tier/observer/shapers/spotify');
const {
  _parseSongPlaylists,
  _parseReleaseEngagement,
  _parseTrackIsrc,
  _parseReleasesV2,
  _parseAudienceChange,
  _parseReleasesJson,
} = parsers;

// ─────────────────────────────────────────────────────────────────────────────
// 1.  _parseSongPlaylists
// ─────────────────────────────────────────────────────────────────────────────

test('_parseSongPlaylists: Shape A — totalCount field, playlists array, unicode/comma/apostrophe names', () => {
  const json = {
    totalCount: 33,
    playlists: [
      { name: 'Radio', streams: 246 },
      { name: "Funky,Jazzy ✦ by Don's Tunes", streams: 68, dateAdded: '2026-05-18', madeBy: "Don's Tunes" },
    ],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.total, 33, 'total comes from totalCount');
  assert.equal(r.playlists.length, 2, 'two rows');
  assert.equal(r.playlists[0].position, 1, 'first position is 1');
  assert.equal(r.playlists[1].position, 2, 'second position is 2');
  assert.equal(r.playlists[0].name, 'Radio', 'plain name preserved');
  assert.equal(r.playlists[1].name, "Funky,Jazzy ✦ by Don's Tunes", 'unicode/comma/apostrophe name preserved verbatim');
  assert.equal(r.playlists[0].streams, 246, 'first streams value');
  assert.equal(r.playlists[1].streams, 68, 'second streams value');
  assert.equal(r.playlists[1].dateAdded, '2026-05-18', 'dateAdded captured');
  assert.equal(r.playlists[1].curator, "Don's Tunes", 'madeBy captured as curator');
});

test('_parseSongPlaylists: Shape B — total field, data array', () => {
  const json = {
    total: 14,
    data: [
      { name: 'Chill Vibes', streams: 1000, dateAdded: '2026-04-01', madeBy: 'SpotifyTeam' },
      { name: 'Morning Boost', streams: 500 },
    ],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.total, 14, 'total field used when playlists is absent');
  assert.equal(r.playlists.length, 2, 'data array rows parsed');
  assert.equal(r.playlists[0].position, 1);
  assert.equal(r.playlists[0].curator, 'SpotifyTeam');
  assert.equal(r.playlists[1].curator, null, 'missing curator is null');
});

test('_parseSongPlaylists: bare-array shape', () => {
  const json = [
    { name: 'Discover Weekly', streams: 2000 },
    { name: 'Release Radar', streams: 800 },
    { name: 'Daily Mix 1', streams: 1200 },
  ];
  const r = _parseSongPlaylists(json);
  // No total field in the array itself — total must be null
  assert.equal(r.total, null, 'total is null when input is a bare array (no total field)');
  assert.equal(r.playlists.length, 3, 'all three rows parsed from bare array');
  assert.equal(r.playlists[2].position, 3, 'positions assigned 1-N');
});

test('_parseSongPlaylists: total comes ONLY from a total field, never from row count', () => {
  // 5 rows but NO totalCount/total/count field — total must stay null
  const json = {
    playlists: [
      { name: 'A', streams: 100 },
      { name: 'B', streams: 200 },
      { name: 'C', streams: 300 },
      { name: 'D', streams: 400 },
      { name: 'E', streams: 500 },
    ],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.total, null, 'total must be null when no total field exists — never fabricated from row count');
  assert.equal(r.playlists.length, 5, 'all 5 rows still parsed');
});

test('_parseSongPlaylists: rows missing a name are skipped', () => {
  const json = {
    total: 5,
    playlists: [
      { name: 'Good Playlist', streams: 100 },
      { streams: 200 }, // no name — skip
      { playlistName: null, streams: 300 }, // null name — skip
      { name: 'Another Good One', streams: 400 },
    ],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.playlists.length, 2, 'rows without a name are skipped');
  assert.equal(r.playlists[0].name, 'Good Playlist');
  assert.equal(r.playlists[1].name, 'Another Good One');
});

test('_parseSongPlaylists: streams missing → null (not 0)', () => {
  const json = {
    total: 2,
    playlists: [
      { name: 'NoStreamsHere' },
      { name: 'ZeroStreams', streams: 0 },
    ],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.playlists[0].streams, null, 'absent streams field → null, not 0');
  assert.equal(r.playlists[1].streams, 0, 'explicit 0 streams stays 0');
});

test('_parseSongPlaylists: null input → { total:null, playlists:[] }, never throws', () => {
  const r = _parseSongPlaylists(null);
  assert.equal(r.total, null);
  assert.deepEqual(r.playlists, []);
});

test('_parseSongPlaylists: empty object input → { total:null, playlists:[] }', () => {
  const r = _parseSongPlaylists({});
  assert.equal(r.total, null);
  assert.deepEqual(r.playlists, []);
});

test('_parseSongPlaylists: non-object inputs never throw', () => {
  assert.doesNotThrow(() => _parseSongPlaylists('string'));
  assert.doesNotThrow(() => _parseSongPlaylists(42));
  assert.doesNotThrow(() => _parseSongPlaylists(false));
  assert.doesNotThrow(() => _parseSongPlaylists(undefined));
  const r = _parseSongPlaylists(42);
  assert.equal(r.total, null);
  assert.deepEqual(r.playlists, []);
});

test('_parseSongPlaylists: playlistCount field accepted as total', () => {
  const json = {
    playlistCount: 77,
    playlists: [{ name: 'Radio Hits', streams: 900 }],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.total, 77, 'playlistCount accepted as total');
});

test('_parseSongPlaylists: count field accepted as total', () => {
  const json = {
    count: 12,
    playlists: [{ name: 'Ambient Focus', streams: 55 }],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.total, 12, 'count field accepted as total');
});

test('_parseSongPlaylists: short-form stream numbers parsed (K suffix)', () => {
  const json = {
    total: 1,
    playlists: [{ name: 'Big Playlist', streams: '2.5K' }],
  };
  const r = _parseSongPlaylists(json);
  assert.equal(r.playlists[0].streams, 2500, '"2.5K" parsed to 2500');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2.  _parseReleaseEngagement
// ─────────────────────────────────────────────────────────────────────────────

test('_parseReleaseEngagement: direct flat shape — intentionalPct COMPUTED from counts', () => {
  const json = {
    releaseName: 'September',
    monthlyActiveListeners: 1537,
    intentionalStreamers: 168,
  };
  const r = _parseReleaseEngagement(json);
  assert.equal(r.title, 'September', 'title from releaseName');
  assert.equal(r.mal, 1537, 'mal parsed');
  assert.equal(r.intentional, 168, 'intentional parsed');
  // Exact: round(168/1537*1000)/10 = round(109.3)/10 = 109/10 = 10.9
  const expected = Math.round((168 / 1537) * 1000) / 10;
  assert.equal(r.intentionalPct, expected, `intentionalPct must be ${expected} (computed from counts, not reported field)`);
});

test('_parseReleaseEngagement: pageProps nesting is drilled', () => {
  const json = {
    pageProps: {
      release: {
        name: 'X',
        mal: 100,
        intentional: 25,
      },
    },
  };
  const r = _parseReleaseEngagement(json);
  assert.equal(r.title, 'X', 'title from pageProps.release.name');
  assert.equal(r.mal, 100);
  assert.equal(r.intentional, 25);
  // 25/100*1000/10 = 25.0
  assert.equal(r.intentionalPct, 25.0, 'pct computed from counts inside pageProps');
});

test('_parseReleaseEngagement: when only a reported pct field exists, fraction 0.25 normalises to 25', () => {
  const json = {
    releaseName: 'Fractions',
    intentionalPercentage: 0.25,
    // No counts — fallback to reported pct
  };
  const r = _parseReleaseEngagement(json);
  assert.equal(r.title, 'Fractions');
  assert.equal(r.mal, null, 'no counts — mal stays null');
  assert.equal(r.intentional, null, 'no counts — intentional stays null');
  // 0.25 ≤ 1 → treated as fraction → normalized to 25
  assert.equal(r.intentionalPct, 25, 'fraction 0.25 normalised to 25');
});

test('_parseReleaseEngagement: reported pct of 25 (percent) stays 25', () => {
  const json = {
    releaseName: 'PercentField',
    intentionalPercentage: 25,
    // No counts
  };
  const r = _parseReleaseEngagement(json);
  assert.equal(r.intentionalPct, 25, 'already-percent value 25 stays 25');
});

test('_parseReleaseEngagement: counts take precedence over reported pct field', () => {
  const json = {
    releaseName: 'Priority Test',
    monthlyActiveListeners: 1000,
    intentionalStreamers: 200,
    intentionalPercentage: 99, // should be IGNORED — counts present
  };
  const r = _parseReleaseEngagement(json);
  // Must compute 200/1000 = 20.0, NOT use 99
  assert.equal(r.intentionalPct, 20.0, 'counts beat reported pct field');
});

test('_parseReleaseEngagement: null → all null, never throws', () => {
  const r = _parseReleaseEngagement(null);
  assert.equal(r.title, null);
  assert.equal(r.mal, null);
  assert.equal(r.intentional, null);
  assert.equal(r.intentionalPct, null);
});

test('_parseReleaseEngagement: garbage input → all null, never throws', () => {
  assert.doesNotThrow(() => _parseReleaseEngagement('garbage'));
  assert.doesNotThrow(() => _parseReleaseEngagement(42));
  const r = _parseReleaseEngagement({});
  assert.equal(r.title, null);
  assert.equal(r.mal, null);
  assert.equal(r.intentional, null);
  assert.equal(r.intentionalPct, null);
});

test('_parseReleaseEngagement: mal=0 edge — intentionalPct stays null when MAL is 0', () => {
  const json = { releaseName: 'Zero MAL', monthlyActiveListeners: 0, intentionalStreamers: 5 };
  const r = _parseReleaseEngagement(json);
  assert.equal(r.mal, 0);
  // Division by zero: pct must NOT be Infinity or NaN
  assert.ok(r.intentionalPct == null || isFinite(r.intentionalPct),
    'intentionalPct must be null or finite when MAL is 0');
});

test('_parseReleaseEngagement: comma-number in mal parses correctly', () => {
  const json = {
    releaseName: 'CommaMAL',
    monthlyActiveListeners: '1,537',
    intentionalStreamers: 168,
  };
  const r = _parseReleaseEngagement(json);
  assert.equal(r.mal, 1537, '"1,537" parsed to 1537');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3.  _parseTrackIsrc
// ─────────────────────────────────────────────────────────────────────────────

test('_parseTrackIsrc: single track object → { [id]: isrc }', () => {
  const json = { id: 'T', external_ids: { isrc: 'USABC2600123' } };
  const r = _parseTrackIsrc(json);
  assert.deepEqual(r, { T: 'USABC2600123' });
});

test('_parseTrackIsrc: batch shape { tracks: [...] }', () => {
  const json = {
    tracks: [
      { id: 'T1', external_ids: { isrc: 'USABC2600001' } },
      { id: 'T2', external_ids: { isrc: 'GBDEF2600002' } },
      { id: 'T3', external_ids: { isrc: 'DEGH1260003' } },
    ],
  };
  const r = _parseTrackIsrc(json);
  assert.equal(Object.keys(r).length, 3);
  assert.equal(r['T1'], 'USABC2600001');
  assert.equal(r['T2'], 'GBDEF2600002');
  assert.equal(r['T3'], 'DEGH1260003');
});

test('_parseTrackIsrc: uri-only id — spotify:track:T2 extracts T2', () => {
  const json = { uri: 'spotify:track:T2', external_ids: { isrc: 'XYZTEST001' } };
  const r = _parseTrackIsrc(json);
  assert.ok('T2' in r, 'track id must be extracted from URI when id field absent');
  assert.equal(r['T2'], 'XYZTEST001');
});

test('_parseTrackIsrc: missing isrc field → that track omitted from result', () => {
  const json = {
    tracks: [
      { id: 'T1', external_ids: { isrc: 'USABC001' } },
      { id: 'T2', external_ids: {} }, // no isrc
      { id: 'T3' }, // no external_ids
    ],
  };
  const r = _parseTrackIsrc(json);
  assert.ok('T1' in r, 'T1 with isrc present');
  assert.ok(!('T2' in r), 'T2 with empty external_ids omitted');
  assert.ok(!('T3' in r), 'T3 with no external_ids omitted');
});

test('_parseTrackIsrc: null → empty object {}', () => {
  const r = _parseTrackIsrc(null);
  assert.deepEqual(r, {});
});

test('_parseTrackIsrc: non-object input → empty object, never throws', () => {
  assert.doesNotThrow(() => _parseTrackIsrc('string'));
  assert.deepEqual(_parseTrackIsrc('string'), {});
  assert.deepEqual(_parseTrackIsrc(42), {});
  assert.deepEqual(_parseTrackIsrc([]), {});
});

test('_parseTrackIsrc: ISRC in uppercase key (external_ids.ISRC) also accepted', () => {
  const json = { id: 'T9', external_ids: { ISRC: 'UPPER0001234' } };
  const r = _parseTrackIsrc(json);
  assert.ok('T9' in r, 'uppercase ISRC key accepted');
  assert.equal(r['T9'], 'UPPER0001234');
});

test('_parseTrackIsrc: top-level isrc field accepted when external_ids absent', () => {
  const json = { id: 'T7', isrc: 'DIRECT001234' };
  const r = _parseTrackIsrc(json);
  assert.ok('T7' in r);
  assert.equal(r['T7'], 'DIRECT001234');
});

// ─────────────────────────────────────────────────────────────────────────────
// 4.  _parseReleasesV2
// ─────────────────────────────────────────────────────────────────────────────

test('_parseReleasesV2: releases array shape — albumId, title, releaseType, firstReleased, trackIds', () => {
  const json = {
    releases: [
      {
        id: 'A',
        name: 'September',
        releaseType: 'Single',
        firstReleased: '2026-05-08',
        songs: [{ id: 'T1' }, { id: 'T2' }],
      },
    ],
  };
  const r = _parseReleasesV2(json);
  assert.equal(r.length, 1);
  assert.equal(r[0].albumId, 'A');
  assert.equal(r[0].title, 'September');
  assert.equal(r[0].releaseType, 'Single');
  assert.equal(r[0].firstReleased, '2026-05-08');
  assert.deepEqual(r[0].trackIds, ['T1', 'T2']);
});

test('_parseReleasesV2: data array shape', () => {
  const json = {
    data: [
      { id: 'B', name: 'Oscillations', releaseType: 'Album', tracks: [{ id: 'T3' }, { id: 'T4' }] },
    ],
  };
  const r = _parseReleasesV2(json);
  assert.equal(r.length, 1);
  assert.equal(r[0].albumId, 'B');
  assert.deepEqual(r[0].trackIds, ['T3', 'T4']);
});

test('_parseReleasesV2: bare-array shape', () => {
  const json = [
    { id: 'C', name: 'Cerulean', releaseType: 'EP', firstReleased: '2025-01-01', songs: [] },
  ];
  const r = _parseReleasesV2(json);
  assert.equal(r.length, 1);
  assert.equal(r[0].albumId, 'C');
  assert.deepEqual(r[0].trackIds, []);
});

test('_parseReleasesV2: rows missing a title are skipped', () => {
  const json = {
    releases: [
      { id: 'D', releaseType: 'Single', songs: [] }, // no name — skip
      { id: 'E', name: 'Valid Track', songs: [{ id: 'T5' }] },
    ],
  };
  const r = _parseReleasesV2(json);
  assert.equal(r.length, 1, 'row with no title skipped');
  assert.equal(r[0].albumId, 'E');
});

test('_parseReleasesV2: null → []', () => {
  const r = _parseReleasesV2(null);
  assert.deepEqual(r, []);
});

test('_parseReleasesV2: non-object → []', () => {
  assert.deepEqual(_parseReleasesV2('string'), []);
  assert.deepEqual(_parseReleasesV2(42), []);
  assert.deepEqual(_parseReleasesV2(undefined), []);
});

test('_parseReleasesV2: trackUri extraction when id absent', () => {
  const json = {
    releases: [
      {
        id: 'F',
        name: 'Penrose',
        songs: [
          { trackUri: 'spotify:track:TrackABC123456789' },
        ],
      },
    ],
  };
  const r = _parseReleasesV2(json);
  assert.equal(r[0].trackIds[0], 'TrackABC123456789', 'track id extracted from trackUri');
});

test('_parseReleasesV2: numStreams, numListeners, numSavers parsed', () => {
  const json = {
    releases: [
      {
        id: 'G', name: 'Metrics Test',
        numStreams: '128000', numListeners: '45000', numSavers: '3200',
        songs: [],
      },
    ],
  };
  const r = _parseReleasesV2(json);
  assert.equal(r[0].streams, 128000);
  assert.equal(r[0].listeners, 45000);
  assert.equal(r[0].saves, 3200);
});

test('_parseReleasesV2: canvasViews field captured', () => {
  const json = {
    releases: [
      { id: 'H', name: 'Canvas Test', numCanvasViews: '84', songs: [] },
    ],
  };
  const r = _parseReleasesV2(json);
  assert.equal(r[0].canvasViews, 84, 'numCanvasViews parsed to canvasViews');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5.  _parseAudienceChange
// ─────────────────────────────────────────────────────────────────────────────

test('_parseAudienceChange: direct flat shape', () => {
  const json = { reactivated: 579, newActive: 263, newListeners: 1357 };
  const r = _parseAudienceChange(json);
  assert.equal(r.reactivated, 579);
  assert.equal(r.newActive, 263);
  assert.equal(r.newListeners, 1357);
});

test('_parseAudienceChange: pageProps nesting with comma-number parses to 1357', () => {
  const json = {
    pageProps: {
      audienceChange: { reactivated: '1,357', newActive: 263, newListeners: null },
    },
  };
  const r = _parseAudienceChange(json);
  assert.equal(r.reactivated, 1357, '"1,357" parsed to 1357 via pageProps nesting');
  assert.equal(r.newActive, 263);
  assert.equal(r.newListeners, null);
});

test('_parseAudienceChange: snake_case keys', () => {
  const json = { new_active_listeners: 263, new_listeners: 800, reactivated_listeners: 400 };
  const r = _parseAudienceChange(json);
  assert.equal(r.newActive, 263, 'new_active_listeners → newActive');
  assert.equal(r.newListeners, 800, 'new_listeners → newListeners');
  assert.equal(r.reactivated, 400, 'reactivated_listeners → reactivated');
});

test('_parseAudienceChange: null → all null, never throws', () => {
  const r = _parseAudienceChange(null);
  assert.equal(r.reactivated, null);
  assert.equal(r.newActive, null);
  assert.equal(r.newListeners, null);
});

test('_parseAudienceChange: empty object → all null', () => {
  const r = _parseAudienceChange({});
  assert.equal(r.reactivated, null);
  assert.equal(r.newActive, null);
  assert.equal(r.newListeners, null);
});

test('_parseAudienceChange: non-object inputs never throw', () => {
  assert.doesNotThrow(() => _parseAudienceChange('string'));
  assert.doesNotThrow(() => _parseAudienceChange(42));
});

test('_parseAudienceChange: audienceChange nested key supported', () => {
  const json = { audienceChange: { reactivated: 100, newActive: 50 } };
  const r = _parseAudienceChange(json);
  assert.equal(r.reactivated, 100);
  assert.equal(r.newActive, 50);
});

// ─────────────────────────────────────────────────────────────────────────────
// 6.  _parseReleasesJson — canvas/spotifyId sub-contract
// ─────────────────────────────────────────────────────────────────────────────

test('_parseReleasesJson: song with numCanvasViews → signals.canvasViews present', () => {
  const json = {
    songs: [
      { id: 'T', trackName: 'Pantomime', numStreams: '2692', numSavers: '4', numCanvasViews: '84' },
    ],
  };
  const releases = _parseReleasesJson(json);
  assert.equal(releases.length, 1);
  const r = releases[0];
  assert.equal(r.spotifyId, 'T', 'spotifyId extracted from id field');
  assert.ok('canvasViews' in r.signals, 'canvasViews key must be present when numCanvasViews exists');
  assert.equal(r.signals.canvasViews, 84, 'canvasViews = 84');
});

test('_parseReleasesJson: song WITHOUT any canvas field → signals has NO canvasViews key (honest omission, not 0/null)', () => {
  const json = {
    songs: [
      { id: 'T2', trackName: 'No Canvas', numStreams: '1000', numSavers: '10' },
    ],
  };
  const releases = _parseReleasesJson(json);
  assert.equal(releases.length, 1);
  assert.ok(!('canvasViews' in releases[0].signals),
    'canvasViews must be ABSENT (not 0, not null) when no canvas field exists — honest omission');
});

test('_parseReleasesJson: canvasViews alt field name — canvasViews field', () => {
  const json = {
    songs: [
      { id: 'T3', trackName: 'AltCanvas', numStreams: '500', canvasViews: '42' },
    ],
  };
  const releases = _parseReleasesJson(json);
  assert.ok('canvasViews' in releases[0].signals, 'canvasViews alt field accepted');
  assert.equal(releases[0].signals.canvasViews, 42);
});

test('_parseReleasesJson: canvasViews alt field name — numCanvas field', () => {
  const json = {
    songs: [
      { id: 'T4', trackName: 'NumCanvas', numStreams: '750', numCanvas: '17' },
    ],
  };
  const releases = _parseReleasesJson(json);
  assert.ok('canvasViews' in releases[0].signals, 'numCanvas alt field accepted');
  assert.equal(releases[0].signals.canvasViews, 17);
});

test('_parseReleasesJson: spotifyId from trackUri when id field absent', () => {
  const json = {
    songs: [
      { trackUri: 'spotify:track:UriId12345678901', trackName: 'Via URI', numStreams: '300' },
    ],
  };
  const releases = _parseReleasesJson(json);
  assert.equal(releases[0].spotifyId, 'UriId12345678901', 'spotifyId extracted from trackUri');
});

test('_parseReleasesJson: multiple songs — each has independent canvasViews presence', () => {
  const json = {
    songs: [
      { id: 'S1', trackName: 'With Canvas', numStreams: '100', numCanvasViews: '10' },
      { id: 'S2', trackName: 'No Canvas',   numStreams: '200' },
      { id: 'S3', trackName: 'Zero Canvas', numStreams: '50',  numCanvasViews: '0' },
    ],
  };
  const releases = _parseReleasesJson(json);
  assert.equal(releases.length, 3);
  assert.ok('canvasViews' in releases[0].signals, 'S1 has canvasViews');
  assert.ok(!('canvasViews' in releases[1].signals), 'S2 has NO canvasViews key');
  // numCanvasViews:'0' → parsed to 0, which is falsy but not null — the source code
  // does: canvasRaw != null ? _parseShortNum(String(canvasRaw)) : null
  // '0' is not null, so canvas = 0 which is not null → canvasViews IS included
  assert.ok('canvasViews' in releases[2].signals, 'S3 with explicit 0 numCanvasViews gets key');
  assert.equal(releases[2].signals.canvasViews, 0, 'canvasViews 0 is stored honestly');
});
