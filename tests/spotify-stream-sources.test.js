/**
 * tests/spotify-stream-sources.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Unit tests for the Spotify source-of-streams passive capture and mapping:
 *   - _parseStreamSources: recognized shapes → [{source, percentage}]
 *   - _parseStreamSources: unrecognized shape → null (caller emits diagnostic)
 *   - _storeSourceCapture: cap enforcement (≤10 entries, ≤64 KB each)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// Browser-API stubs — same pattern as existing collector tests
// ---------------------------------------------------------------------------

const _loc = { pathname: '/', hostname: 'artists.spotify.com', search: '' };
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    location: _loc,
    fetch: async () => ({ ok: false, status: 503, json: async () => null }),
    XMLHttpRequest: class {},
    addEventListener: () => {},
    removeEventListener: () => {},
    postMessage: () => {},
  };
} else {
  globalThis.window.location = _loc;
}
if (typeof globalThis.fetch === 'undefined') {
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => null });
}
if (typeof globalThis.XMLHttpRequest === 'undefined') {
  globalThis.XMLHttpRequest = class {};
}
if (typeof globalThis.location === 'undefined') globalThis.location = _loc;
else Object.assign(globalThis.location, _loc);

// ---------------------------------------------------------------------------
// Import the relocated pure-parser module (CJS). These functions were extracted
// from extension/collectors/spotify.js into electron/capture/shapers/spotify-parsers.js
// when the extension was decommissioned. The CJS module has no browser deps,
// so the stubs above are kept only for forward-compatibility.
// ---------------------------------------------------------------------------

import { createRequire } from 'node:module';
const _require = createRequire(import.meta.url);
const {
  _parseStreamSources,
  _storeSourceCapture,
  _getSourceCaptures,
  _clearSourceCaptures,
} = _require('../electron/capture/shapers/spotify-parsers');

// ---------------------------------------------------------------------------
// Shape A – percentage array (top-level `sources` array with `percentage`)
// ---------------------------------------------------------------------------

describe('_parseStreamSources: Shape A — percentage array', () => {
  it('maps {sourceName, percentage} rows to canonical shape', () => {
    const json = {
      sources: [
        { sourceName: 'Playlists',    percentage: 45.2 },
        { sourceName: 'Artist Page',  percentage: 22.1 },
        { sourceName: 'Search',       percentage: 32.7 },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result), 'result should be an array');
    assert.equal(result.length, 3);
    assert.deepEqual(result[0], { source: 'Playlists',   percentage: 45.2 });
    assert.deepEqual(result[1], { source: 'Artist Page', percentage: 22.1 });
    assert.deepEqual(result[2], { source: 'Search',      percentage: 32.7 });
  });

  it('accepts {source, pct} field aliases', () => {
    const json = {
      sources: [
        { source: 'Radio',   pct: 0.55 },   // fraction → normalize to 55
        { source: 'Library', pct: 0.45 },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 2);
    assert.equal(result[0].source, 'Radio');
    assert.ok(result[0].percentage > 1, 'fraction should be normalized to 0-100 range');
  });

  it('accepts {name, share} field aliases', () => {
    const json = {
      sources: [
        { name: 'Playlist',    share: 70 },
        { name: 'Browse',      share: 30 },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result[0].source, 'Playlist');
    assert.equal(result[0].percentage, 70);
  });
});

// ---------------------------------------------------------------------------
// Shape B – count array (top-level `sources` array with absolute stream counts)
// ---------------------------------------------------------------------------

describe('_parseStreamSources: Shape B — absolute count array', () => {
  it('normalizes absolute stream counts to percentages and preserves streamsRaw', () => {
    const json = {
      sources: [
        { sourceName: 'Playlist',    streams: 800 },
        { sourceName: 'Artist Page', streams: 150 },
        { sourceName: 'Search',      streams: 50  },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 3);

    const total = 1000;
    assert.equal(result[0].source,      'Playlist');
    assert.equal(result[0].percentage,  Math.round((800 / total) * 1000) / 10);
    assert.equal(result[0].streamsRaw,  800);

    assert.equal(result[1].source,      'Artist Page');
    assert.equal(result[1].percentage,  Math.round((150 / total) * 1000) / 10);

    assert.equal(result[2].source,      'Search');
    assert.equal(result[2].percentage,  Math.round((50 / total) * 1000) / 10);
  });

  it('accepts {name, count} and {name, plays} field aliases', () => {
    const json = {
      sources: [
        { name: 'Radio',   count: 600 },
        { name: 'Browse',  plays: 400 },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 2);
    assert.equal(result[0].percentage + result[1].percentage, 100);
  });
});

// ---------------------------------------------------------------------------
// Shape C – object map {sourceName: {percentage|streams}}
// ---------------------------------------------------------------------------

describe('_parseStreamSources: Shape C — object map', () => {
  it('maps chartData object with percentage values', () => {
    const json = {
      chartData: {
        Playlists:   { percentage: 60.0 },
        'Artist Page': { percentage: 25.0 },
        Search:      { percentage: 15.0 },
      },
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 3);
    const playlist = result.find(r => r.source === 'Playlists');
    assert.ok(playlist, 'Playlists entry should exist');
    assert.equal(playlist.percentage, 60.0);
  });

  it('maps breakdown object with stream counts', () => {
    const json = {
      breakdown: {
        Playlists: { streams: 500 },
        Search:    { streams: 300 },
        Other:     { streams: 200 },
      },
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 3);
    const playlists = result.find(r => r.source === 'Playlists');
    assert.ok(playlists);
    assert.equal(playlists.percentage, 50);
    assert.equal(playlists.streamsRaw, 500);
  });
});

// ---------------------------------------------------------------------------
// Shape D – discovery array
// ---------------------------------------------------------------------------

describe('_parseStreamSources: Shape D — discovery array', () => {
  it('maps discovery[] with {source, streams} rows', () => {
    const json = {
      discovery: [
        { source: 'Playlist',   streams: 700 },
        { source: 'Search',     streams: 200 },
        { source: 'Radio',      streams: 100 },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 3);
    assert.equal(result[0].source, 'Playlist');
    assert.equal(result[0].percentage, 70);
  });
});

// ---------------------------------------------------------------------------
// Shape E – streamSources array (matches our own contract shape)
// ---------------------------------------------------------------------------

describe('_parseStreamSources: Shape E — top-level streamSources array', () => {
  it('passes through {source, percentage} rows directly', () => {
    const json = {
      streamSources: [
        { source: 'Playlists',  percentage: 55.0 },
        { source: 'Radio',      percentage: 30.0 },
        { source: 'Other',      percentage: 15.0 },
      ],
    };
    const result = _parseStreamSources(json);
    assert.ok(Array.isArray(result));
    assert.equal(result.length, 3);
    assert.deepEqual(result[0], { source: 'Playlists', percentage: 55.0 });
  });
});

// ---------------------------------------------------------------------------
// Unrecognized shapes — _parseStreamSources must return null
// ---------------------------------------------------------------------------

describe('_parseStreamSources: unrecognized shapes → null', () => {
  it('returns null for a stats response with no source data', () => {
    const json = {
      streams: { current_period_agg: '50000', previous_period_agg: '40000' },
      listeners: { current_period_agg: '10000' },
    };
    assert.equal(_parseStreamSources(json), null);
  });

  it('returns null for a demographics response', () => {
    const json = {
      female: '1128', male: '987', nonbinary: '22', unknown: '63',
    };
    assert.equal(_parseStreamSources(json), null);
  });

  it('returns null for an empty sources array', () => {
    const json = { sources: [] };
    assert.equal(_parseStreamSources(json), null);
  });

  it('returns null for null input', () => {
    assert.equal(_parseStreamSources(null), null);
  });

  it('returns null for non-object input', () => {
    assert.equal(_parseStreamSources('string'), null);
    assert.equal(_parseStreamSources(42), null);
  });

  it('returns null for a geography/locations response', () => {
    const json = {
      geography: [
        { name: 'United States', num: '5000', pctActiveListeners: '62' },
        { name: 'Germany',       num: '1200', pctActiveListeners: '55' },
      ],
    };
    // geography has no 'source' or 'discovery' keys → should return null
    assert.equal(_parseStreamSources(json), null);
  });
});

// ---------------------------------------------------------------------------
// _storeSourceCapture: cap enforcement
// ---------------------------------------------------------------------------

describe('_storeSourceCapture: cap enforcement', () => {
  it('respects the ≤10 entry cap', () => {
    _clearSourceCaptures();
    for (let i = 0; i < 15; i++) {
      _storeSourceCapture(`https://example.com/source-${i}`, { sources: [{ sourceName: `S${i}`, percentage: 10 }] });
    }
    const caps = _getSourceCaptures();
    assert.ok(caps.length <= 10, `should cap at 10 entries, got ${caps.length}`);
    _clearSourceCaptures();
  });

  it('drops payloads larger than 64 KB', () => {
    _clearSourceCaptures();
    // Build a JSON object that serializes to > 64 KB
    const bigSources = Array.from({ length: 2000 }, (_, i) => ({
      sourceName: `Very Long Source Name Number ${i} with extra padding to ensure it is big`,
      percentage: (i % 100),
    }));
    _storeSourceCapture('https://example.com/big', { sources: bigSources });
    const caps = _getSourceCaptures();
    assert.equal(caps.length, 0, 'oversized payload should be dropped');
    _clearSourceCaptures();
  });

  it('stores valid small payloads', () => {
    _clearSourceCaptures();
    _storeSourceCapture('https://generic.wg.spotify.com/source-view/v1/artist/abc/streams-by-source', {
      sources: [
        { sourceName: 'Playlists', percentage: 60 },
        { sourceName: 'Search',    percentage: 40 },
      ],
    });
    const caps = _getSourceCaptures();
    assert.equal(caps.length, 1);
    assert.ok(caps[0].url.includes('streams-by-source'));
    _clearSourceCaptures();
  });
});
