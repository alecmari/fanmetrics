'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture shaper — Spotify source-of-streams tests (release 3.6).
//
// Covers:
//   1. URL classification: source-of-streams URLs match 'stream-sources';
//      existing non-source URLs are not mis-classified.
//   2. Parser: _parseStreamSources routes percentage-array, count-array,
//      object-map, discovery-array and contract-shape responses.
//   3. Shaper round-trip: shape() → buildPayload() emits
//      sources.streamSources = [{source, percentage}].
//   4. Honest null: unrecognised response → [] (never fabricated).
//   5. Last-wins accumulation: multiple source responses; last non-null wins.
//
// ALL tests are OFFLINE — synthetic fixture JSON only.
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');

const shaper  = require('../electron/capture/shapers/spotify');
const parsers = require('../electron/internal-tier/observer/shapers/spotify');

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV    = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;

// ── Minimal fixture helpers ───────────────────────────────────────────────────

const STATS_28D = {
  streams: { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
  monthly_active_listeners: { monthlyActiveListeners: { currentPeriodAgg: '1500' } },
};
const META = { latestDate: '2026-06-08' };

// Source-of-streams fixture: percentage array (the most likely real Spotify shape)
const SOURCE_PCT_ARRAY = {
  sources: [
    { sourceName: 'Editorial Playlist', percentage: 42.5 },
    { sourceName: 'Algorithmic',        percentage: 31.0 },
    { sourceName: 'Artist Profile',     percentage: 14.3 },
    { sourceName: 'Search',             percentage: 12.2 },
  ],
};

// Source-of-streams fixture: count array (fallback — percent derived from total)
const SOURCE_COUNT_ARRAY = {
  sources: [
    { sourceName: 'Editorial Playlist', streams: 4250 },
    { sourceName: 'Algorithmic',        streams: 3100 },
    { sourceName: 'Artist Profile',     streams: 1430 },
    { sourceName: 'Search',             streams: 1220 },
  ],
};

// Source-of-streams fixture: object map (chartData shape)
const SOURCE_CHART_DATA = {
  chartData: {
    'Editorial Playlist': { percentage: 42.5 },
    'Algorithmic':        { percentage: 31.0 },
    'Artist Profile':     { percentage: 14.3 },
    'Search':             { percentage: 12.2 },
  },
};

// Source-of-streams fixture: contract shape (passthrough)
const SOURCE_CONTRACT = {
  streamSources: [
    { source: 'Playlists', percentage: 55.0 },
    { source: 'Radio',     percentage: 30.0 },
    { source: 'Other',     percentage: 15.0 },
  ],
};

// ── 1. URL classification ─────────────────────────────────────────────────────

test('spotify sources: stream-source URLs classified as stream-sources', () => {
  const urls = [
    'https://generic.wg.spotify.com/stream-source-view/v1/artist/X/stream-source',
    'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/streams-by-source',
    'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/source-breakdown',
    'https://artists.spotify.com/c/api/s4x-insights-api/v1/artist/X/source-of-streams',
    'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/discovery-breakdown',
    'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/streams-discovery',
    // audience-engagement-view + "source" in path
    `${AEV}/stream-source-breakdown`,
  ];
  for (const url of urls) {
    assert.equal(
      shaper.matches(url), 'stream-sources',
      `expected stream-sources for ${url}`
    );
  }
});

test('spotify sources: _isSourceUrl correctly identifies source URLs', () => {
  assert.equal(shaper._isSourceUrl('https://generic.wg.spotify.com/s4x/artist/X/stream-source'), true);
  assert.equal(shaper._isSourceUrl('https://generic.wg.spotify.com/s4x/artist/X/source-breakdown'), true);
  assert.equal(shaper._isSourceUrl('https://generic.wg.spotify.com/s4x/artist/X/discovery-breakdown'), true);
  assert.equal(shaper._isSourceUrl('https://generic.wg.spotify.com/s4x/artist/X/streams-discovery'), true);
  // Non-source URLs must return false
  assert.equal(shaper._isSourceUrl(`${AEV}/stats?from_date=a`), false);
  assert.equal(shaper._isSourceUrl(`${AEV}/gender?time_filter=28day`), false);
  assert.equal(shaper._isSourceUrl('https://artists.spotify.com/c/artist/X/music'), false);
});

test('spotify sources: source-of-streams URL does not shadow other matchers', () => {
  // Regular stats / gender / locations / songs URLs must still classify correctly
  assert.equal(shaper.matches(`${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`), 'stats');
  assert.equal(shaper.matches(`${AEV}/gender?time_filter=28day`), 'gender');
  assert.equal(shaper.matches(`${AEV}/locations?time_filter=28day`), 'locations');
  assert.equal(shaper.matches('https://generic.wg.spotify.com/catalog-view/v1/artist/X/songs'), 'songs');
});

// ── 2. Parser: _parseStreamSources (internal-tier) ───────────────────────────

test('spotify sources: _parseStreamSources — percentage array', () => {
  const result = parsers._parseStreamSources(SOURCE_PCT_ARRAY);
  assert.ok(Array.isArray(result), 'should be array');
  assert.equal(result.length, 4);
  assert.deepEqual(result[0], { source: 'Editorial Playlist', percentage: 42.5 });
  assert.deepEqual(result[3], { source: 'Search', percentage: 12.2 });
  // Every entry has the canonical {source, percentage} shape
  for (const r of result) {
    assert.ok('source' in r && 'percentage' in r, 'canonical shape');
    assert.equal(typeof r.source, 'string');
    assert.equal(typeof r.percentage, 'number');
  }
});

test('spotify sources: _parseStreamSources — count array derives percentages', () => {
  const result = parsers._parseStreamSources(SOURCE_COUNT_ARRAY);
  assert.ok(Array.isArray(result));
  assert.equal(result.length, 4);
  const total = 4250 + 3100 + 1430 + 1220; // 10000
  assert.equal(result[0].source, 'Editorial Playlist');
  assert.equal(result[0].percentage, Math.round((4250 / total) * 1000) / 10);
  // percentages sum to 100
  const sum = result.reduce((s, r) => s + r.percentage, 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `sum should be ~100, got ${sum}`);
});

test('spotify sources: _parseStreamSources — object map (chartData)', () => {
  const result = parsers._parseStreamSources(SOURCE_CHART_DATA);
  assert.ok(Array.isArray(result));
  assert.equal(result.length, 4);
  const editorial = result.find(r => r.source === 'Editorial Playlist');
  assert.ok(editorial);
  assert.equal(editorial.percentage, 42.5);
});

test('spotify sources: _parseStreamSources — contract shape passthrough', () => {
  const result = parsers._parseStreamSources(SOURCE_CONTRACT);
  assert.ok(Array.isArray(result));
  assert.equal(result.length, 3);
  assert.deepEqual(result[0], { source: 'Playlists', percentage: 55.0 });
});

test('spotify sources: _parseStreamSources — null for stats response (no source keys)', () => {
  assert.equal(parsers._parseStreamSources(STATS_28D), null);
});

test('spotify sources: _parseStreamSources — null for demographics response', () => {
  const genderData = { female: '1128', male: '1547', nonbinary: '28', unknown: '113' };
  assert.equal(parsers._parseStreamSources(genderData), null);
});

test('spotify sources: _parseStreamSources — null for geography response', () => {
  const geoData = { geography: [{ name: 'United States', num: '1252' }] };
  // geography[] has no "source" or "discovery" keys → null
  assert.equal(parsers._parseStreamSources(geoData), null);
});

test('spotify sources: _parseStreamSources — null for null/non-object input', () => {
  assert.equal(parsers._parseStreamSources(null), null);
  assert.equal(parsers._parseStreamSources('string'), null);
  assert.equal(parsers._parseStreamSources(42), null);
  assert.equal(parsers._parseStreamSources({ sources: [] }), null);
});

// ── 3. Shaper round-trip: shape() → buildPayload() ───────────────────────────

test('spotify sources: shape() classifies stream-source URL and accumulates candidate', () => {
  const state = shaper.createState();
  const r = shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/stream-source',
    json: SOURCE_PCT_ARRAY,
  }, state);
  assert.ok(r, 'shape returned a result');
  assert.ok(r.roles.includes('stream-sources'), 'stream-sources role emitted');
  assert.equal(state.streamSourceCandidates.length, 1);
  assert.ok(state.streamSourceCandidates[0].parsed !== null);
  assert.equal(state.streamSourceCandidates[0].parsed.length, 4);
});

test('spotify sources: buildPayload emits {source, percentage} in sources.streamSources', () => {
  const state = shaper.createState();

  // Feed a source-of-streams response
  shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/stream-source',
    json: SOURCE_PCT_ARRAY,
  }, state);

  // Feed minimal stats so payload assembly doesn't blow up
  shaper.shape({
    url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`,
    json: STATS_28D,
  }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);

  const p = shaper.buildPayload(state);
  assert.equal(p.platform, 'spotify');
  assert.ok(Array.isArray(p.sources.streamSources));
  assert.equal(p.sources.streamSources.length, 4);

  // Canonical shape — every entry must be {source, percentage}
  for (const s of p.sources.streamSources) {
    assert.ok('source' in s, 'source field present');
    assert.ok('percentage' in s, 'percentage field present');
    assert.equal(typeof s.source, 'string');
    assert.equal(typeof s.percentage, 'number');
  }

  assert.equal(p.sources.streamSources[0].source, 'Editorial Playlist');
  assert.equal(p.sources.streamSources[0].percentage, 42.5);
});

test('spotify sources: buildPayload emits empty streamSources when no source URL observed', () => {
  const state = shaper.createState();
  shaper.shape({
    url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`,
    json: STATS_28D,
  }, state);
  shaper.shape({ url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/meta/latest-date', json: META }, state);

  const p = shaper.buildPayload(state);
  assert.deepEqual(p.sources.streamSources, [], 'honest empty array when no source observed');
});

test('spotify sources: unrecognised source response → [] in buildPayload (never fabricated)', () => {
  const state = shaper.createState();

  // Feed a response that matches a source URL but has an unrecognised shape
  shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x-insights-api/v1/artist/X/stream-source',
    json: { unrecognised: true, foo: 'bar' },
  }, state);

  const p = shaper.buildPayload(state);
  assert.deepEqual(p.sources.streamSources, [],
    'unrecognised shape must yield empty array, not fabricated data');
});

test('spotify sources: last-wins accumulation — latest parseable response used', () => {
  const state = shaper.createState();

  // First source response (older — 3 entries)
  const FIRST = { sources: [
    { sourceName: 'Playlists', percentage: 70.0 },
    { sourceName: 'Search',    percentage: 20.0 },
    { sourceName: 'Other',     percentage: 10.0 },
  ] };
  shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x/artist/X/stream-source',
    json: FIRST,
  }, state);

  // Second source response (newer — 4 entries, different percentages)
  const SECOND = { sources: [
    { sourceName: 'Editorial Playlist', percentage: 42.5 },
    { sourceName: 'Algorithmic',        percentage: 31.0 },
    { sourceName: 'Artist Profile',     percentage: 14.3 },
    { sourceName: 'Search',             percentage: 12.2 },
  ] };
  shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x/artist/X/streams-by-source',
    json: SECOND,
  }, state);

  const p = shaper.buildPayload(state);
  // Must use the LAST successfully parsed result (SECOND, 4 entries)
  assert.equal(p.sources.streamSources.length, 4, 'last-wins: 4 entries from second response');
  assert.equal(p.sources.streamSources[0].source, 'Editorial Playlist');
});

test('spotify sources: count-array shape → percentage derived, not null', () => {
  const state = shaper.createState();
  shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x/artist/X/stream-source',
    json: SOURCE_COUNT_ARRAY,
  }, state);

  const p = shaper.buildPayload(state);
  assert.ok(p.sources.streamSources.length > 0);
  for (const s of p.sources.streamSources) {
    assert.ok(s.percentage != null, `percentage must be non-null, got ${s.percentage}`);
    assert.ok(!('_count' in s), 'internal _count must not leak into payload');
  }
  const sum = p.sources.streamSources.reduce((acc, s) => acc + s.percentage, 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `percentages must sum to ~100, got ${sum}`);
});

test('spotify sources: sources.playlists is always an empty array (Spotify has no playlist reporting via passive capture)', () => {
  const state = shaper.createState();
  shaper.shape({
    url: 'https://generic.wg.spotify.com/s4x/artist/X/stream-source',
    json: SOURCE_PCT_ARRAY,
  }, state);
  const p = shaper.buildPayload(state);
  assert.deepEqual(p.sources.playlists, []);
});
