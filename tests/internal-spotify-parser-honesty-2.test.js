'use strict';

/**
 * tests/internal-spotify-parser-honesty-2.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Wave B3 — parser-honesty law (docs/alpha/CAPTURE-REDESIGN-SPEC.md §2.4, §7)
 * applied to the REMAINING confirmed CAP items in
 * electron/internal-tier/observer/shapers/spotify.js.
 *
 * Wave B2 covered CAP-26/27/28 in tests/internal-spotify-parser-honesty.test.js
 * (landed, untouched). This file covers:
 *
 *   CAP-21  _parseShortNum Math.round()ed EVERY result, including the no-suffix
 *           branch — every fractional metric integer-truncated at the parse
 *           boundary (the live streams_per_listener 7.442278… became 7).
 *   CAP-23  source-of-streams unit decided PER ROW (`pct <= 1 ? pct*100 : pct`),
 *           so a genuine 0.62% share was published as 62% while its neighbours
 *           were left alone. Now one array-level decision, or an honest null.
 *   CAP-24  the generic `data` envelope was handed to _normalizeSourceMap,
 *           fabricating "source" rows out of any object with numeric keys.
 *   CAP-25  _parseSongPlaylists short-circuited on a truthy owner OBJECT before
 *           its own `.name` accessors and String()'d it → "[object Object]".
 *   CAP-29  geo `num` read with a bare parseFloat, which stops at the thousands
 *           separator ("1,399" → 1); plus an inverted null guard.
 *   CAP-31  playlist `dateAdded` persisted as an unnormalised raw string.
 *
 * CAP-22 is NOT tested as a defect: it is REFUTED in
 * docs/alpha/1.0.2-BUG-CATALOG/KILLED.md and the recorded profile bodies carry
 * no followers field at all. What IS tested here is the separate, real
 * fabrication found in the same function while verifying it (a rendered
 * "1.2K" reaching parseFloat as 1.2) and the recorded profile body's own
 * behaviour, so the refutation stays pinned.
 *
 * §7 dual-emit: every legacy return shape stays byte-compatible; new honesty
 * bookkeeping rides on a NON-ENUMERABLE `detail`, following B2's precedent
 * (electron/sync-import/index.js demographicRows() turns enumerable keys into
 * DB dimensions).
 *
 * Expected values come from the owner's recorded capture-replay corpus
 * (tests/fixtures/capture-replay/spotify/**), never from the parser's output.
 */

const test   = require('node:test');
const assert = require('node:assert');

const parsers = require('../electron/internal-tier/observer/shapers/spotify');
const { replayFixtures } = require('./helpers/capture-replay-fixtures.js');

const {
  _parseShortNum,
  _parseStatsJson,
  _parseLocationJson,
  _parseStreamSources,
  _normalizeSourceArray,
  _normalizeSourceMap,
  _parseSongPlaylists,
  _extractProfile,
  _dayKey,
  _personName,
} = parsers;

// ─────────────────────────────────────────────────────────────────────────────
// Real recorded bodies (append-only ground truth — never edited to pass)
// ─────────────────────────────────────────────────────────────────────────────
const FIXTURES = replayFixtures('spotify');
const bodyOf = (prefix) => {
  const f = FIXTURES.find((x) => x.name.startsWith(prefix));
  assert.ok(f, `capture-replay corpus must contain a "${prefix}" fixture`);
  return f.envelope.body;
};

const STATS_28D      = bodyOf('stats--artist-5vwbadudh8ryktypdkpx06-stats-from-date-2026-07-19');
const LOCATIONS      = bodyOf('locations--');
const TOP_CITIES     = bodyOf('top-cities--');
const SONG_PLAYLISTS = bodyOf('song-playlists--');
const PROFILE_NAMED  = bodyOf('profile--v2-profile-5vwbadudh8ryktypdkpx06-application-s4a-fields-artisturi-autobiography');

// ─────────────────────────────────────────────────────────────────────────────
// CAP-21 — the parse boundary must not round
// ─────────────────────────────────────────────────────────────────────────────

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Restore `return Math.round(base);` in the no-suffix branch of _parseShortNum
// and this test fails: 7.442278091328887 collapses to 7, a 6% error published
// as an exact figure.
test('CAP-21 (headline): the live streams-per-listener rate survives the parser intact', () => {
  const recorded = STATS_28D.streams_per_listener.current_period_agg;
  assert.equal(typeof recorded, 'number', 'the recorded body sends a fractional rate');
  const out = _parseStatsJson(STATS_28D);
  assert.equal(out.streamsPerListener, recorded,
    'a rate must reach the payload as the platform reported it, not rounded to an integer');
  assert.ok(!Number.isInteger(out.streamsPerListener),
    'rounding this rate would fabricate a precision the platform never claimed');
  // The rate is corroborated by the two counts in the same recorded body.
  assert.ok(Math.abs(out.streamsPerListener - (out.streams / out.monthlyListeners)) < 1e-9,
    'streams / listeners from the same capture must agree with the reported rate');
});

test('CAP-21: whole counts in the same body are unchanged by the fix', () => {
  const out = _parseStatsJson(STATS_28D);
  assert.equal(out.streams, 14505);
  assert.equal(out.monthlyListeners, 1949);
  assert.equal(out.saves, 103);
  assert.equal(out.followers, 2048);
  assert.equal(out.monthlyActiveListeners, 1200);
});

test('CAP-21: shortened forms keep platform precision and gain no float noise', () => {
  assert.equal(_parseShortNum('1.2K'), 1200);
  assert.equal(_parseShortNum('2.8K'), 2800);
  assert.equal(_parseShortNum('19K'), 19000);
  assert.equal(_parseShortNum('1.5M'), 1_500_000);
  assert.equal(_parseShortNum('2.1B'), 2_100_000_000);
  // A shortened form that is genuinely fractional keeps its fraction rather
  // than being rounded to the nearest whole listener.
  assert.equal(_parseShortNum('1.2345K'), 1234.5);
  // Unsuffixed values pass through verbatim.
  assert.equal(_parseShortNum('1.91'), 1.91);
  assert.equal(_parseShortNum('0.62'), 0.62);
  assert.equal(_parseShortNum('5362'), 5362);
  assert.equal(_parseShortNum(null), null);
  assert.equal(_parseShortNum('not a number'), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-29 — thousands separators are not decimal points
// ─────────────────────────────────────────────────────────────────────────────

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Restore `parseFloat(c.num)` in _parseLocationJson and this test fails:
// "1,399" parses to 1 — a four-figure country reported as a single listener.
test('CAP-29 (headline): a locale-formatted geo count parses whole, not truncated', () => {
  const { countries, cities } = _parseLocationJson(
    { geography: [{ name: 'US', num: '1,399', activeListeners: '1,050', pctActiveListeners: 0.75 }] },
    { geography: [{ name: 'New York', num: '12,048', region: 'NY', country: 'US' }] },
  );
  assert.equal(countries[0].listeners, 1399, 'the separator must not end the number');
  assert.equal(countries[0].activeListeners, 1050);
  assert.equal(countries[0].activePct, 0.75, 'the reported share is not rounded away');
  assert.equal(cities[0].listeners, 12048, 'city counts take the same reader');
});

test('CAP-29: an ABSENT num reaches the fallback instead of short-circuiting to null', () => {
  // The old guard was `!isNaN(numVal)` and `isNaN(null)` is false, so an absent
  // `num` published null and the _dig fallback below it was unreachable.
  const { countries } = _parseLocationJson(
    { geography: [{ name: 'GB', totalListeners: '2,500' }] }, null,
  );
  assert.equal(countries[0].listeners, 2500,
    'a body that names the count differently must still be read, not zeroed out');
});

test('CAP-29: the recorded live locations body is unchanged by the fix', () => {
  const { countries } = _parseLocationJson(LOCATIONS, TOP_CITIES);
  const recordedUs = LOCATIONS.geography.find((g) => g.name === 'US');
  const us = countries.find((c) => c.name === 'US');
  assert.ok(us && recordedUs, 'the recorded corpus contains a US row');
  assert.equal(us.listeners, Number(recordedUs.num));
  assert.equal(us.activeListeners, Number(recordedUs.activeListeners));
  // The live pctActiveListeners is a full-precision fraction; it must survive.
  assert.equal(us.activePct, recordedUs.pctActiveListeners);
  assert.equal(us.code, null, 'S4A-VAL-1: Spotify /locations still carries no ISO code');
  // A real recorded zero stays a zero (IL: activeListeners "0").
  const il = countries.find((c) => c.name === 'IL');
  assert.equal(il.activeListeners, 0);
  assert.equal(il.activePct, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-23 — the unit of a distribution is a property of the RESPONSE
// ─────────────────────────────────────────────────────────────────────────────

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Restore the per-row `pct <= 1 ? pct * 100 : pct` and this test fails: the
// 0.62% row inflates to 62% while the 99.38% row is untouched, producing a
// "breakdown" that sums to 161.4%.
test('CAP-23 (headline): a genuine sub-1% share stays sub-1%', () => {
  const rows = _parseStreamSources({
    sources: [
      { sourceName: 'Editorial Playlist', percentage: 99.38 },
      { sourceName: 'Radio',              percentage: 0.62 },
    ],
  });
  assert.ok(Array.isArray(rows), 'a clean 100% distribution must be accepted');
  const radio = rows.find((r) => r.source === 'Radio');
  assert.equal(radio.percentage, 0.62,
    '0.62% is a share the platform reported — multiplying it by 100 fabricates 62%');
  const sum = rows.reduce((s, r) => s + r.percentage, 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `the breakdown must still sum to ~100 (got ${sum})`);
});

test('CAP-23: an all-fraction response is scaled once, as a whole', () => {
  const rows = _parseStreamSources({
    sources: [
      { sourceName: 'Editorial Playlist', percentage: 0.425 },
      { sourceName: 'Algorithmic',        percentage: 0.31 },
      { sourceName: 'Artist Profile',     percentage: 0.143 },
      { sourceName: 'Search',             percentage: 0.122 },
    ],
  });
  assert.deepEqual(rows, [
    { source: 'Editorial Playlist', percentage: 42.5 },
    { source: 'Algorithmic',        percentage: 31 },
    { source: 'Artist Profile',     percentage: 14.3 },
    { source: 'Search',             percentage: 12.2 },
  ], 'fractions summing to 1 are the fraction form of the same distribution');
});

test('CAP-23: a set of shares that is not a distribution is refused, not published', () => {
  // 40 / 55 / 60 — every value is in percentage range, but they sum to 155.
  assert.equal(_parseStreamSources({
    sources: [
      { sourceName: 'A', percentage: 40 },
      { sourceName: 'B', percentage: 55 },
      { sourceName: 'C', percentage: 60 },
    ],
  }), null, 'an unreadable body must produce no stream-sources role at all');
  // Values that are neither a 0-1 distribution nor a 0-100 one.
  assert.equal(_normalizeSourceArray([
    { source: 'A', percentage: 0.2 },
    { source: 'B', percentage: 0.2 },
  ]), null, 'fractions that do not sum to 1 are not a distribution either');
});

test('CAP-23: counts are still derived against their own total', () => {
  const rows = _parseStreamSources({
    sources: [
      { sourceName: 'Editorial Playlist', streams: 4250 },
      { sourceName: 'Algorithmic',        streams: 3100 },
      { sourceName: 'Artist Profile',     streams: 1430 },
      { sourceName: 'Search',             streams: 1220 },
    ],
  });
  assert.equal(rows[0].percentage, 42.5);
  const sum = rows.reduce((s, r) => s + r.percentage, 0);
  assert.ok(Math.abs(sum - 100) < 0.5, `derived shares sum to ~100 (got ${sum})`);
});

test('CAP-23: the platform\'s own percentages are passed through verbatim', () => {
  const rows = _parseStreamSources({
    streamSources: [
      { source: 'Playlists', percentage: 55.25 },
      { source: 'Radio',     percentage: 30 },
      { source: 'Other',     percentage: 14.75 },
    ],
  });
  assert.equal(rows[0].percentage, 55.25,
    're-rounding a number the platform published is the CAP-21 defect in another costume');
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-24 — parse only recognised shapes; degrade the rest
// ─────────────────────────────────────────────────────────────────────────────

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Put 'data' back into the map-probe list in _parseStreamSources and this test
// fails: a stats bag becomes a "source breakdown" whose rows are named after
// its own fields, with invented shares that sum to a tidy 100%.
test('CAP-24 (headline): a generic object with numeric keys is not a source breakdown', () => {
  assert.equal(_parseStreamSources({ data: { streams: 1000, listeners: 500 } }), null,
    'naming the rows "streams" and "listeners" and calling them sources is fabrication');
  assert.equal(_parseStreamSources({ data: { followers: 2048, saves: 103, playlistAdds: 200 } }), null);
  // The decisive case: a generic `data` bag whose numbers HAPPEN to form a
  // distribution. The sum guard cannot catch this one — only refusing to treat
  // an unnamed envelope as a source breakdown does.
  assert.equal(_parseStreamSources({ data: { editorialShare: 0.5, algorithmicShare: 0.5 } }), null,
    'a `data` envelope is not a declared source breakdown, whatever its numbers add up to');
  // The same guard at the map level: an explicitly-named breakdown key whose
  // numbers do not form a distribution is still refused.
  assert.equal(_parseStreamSources({ breakdown: { streams: 1000, listeners: 500, saves: 20 } }), null);
});

test('CAP-24: a mixed percentage/count array is unrecognised, never half-derived', () => {
  // The old code took the count branch for every row once ANY row had a count,
  // so the percentage rows divided `undefined` by the total and published NaN.
  const rows = _normalizeSourceArray([
    { source: 'A', percentage: 60 },
    { source: 'B', streams: 4000 },
  ]);
  assert.equal(rows, null);
});

test('CAP-24: a row with no readable value invalidates the distribution', () => {
  assert.equal(_normalizeSourceArray([
    { source: 'A', percentage: 60 },
    { source: 'B' },
    { source: 'C', percentage: 40 },
  ]), null, 'a dropped row leaves a denominator that no longer covers the population');
  assert.equal(_normalizeSourceArray([{ percentage: 100 }]), null, 'a nameless row is not a source');
  assert.equal(_normalizeSourceArray(['Editorial Playlist']), null);
  assert.equal(_normalizeSourceMap({}), null);
  assert.equal(_normalizeSourceMap({ Editorial: { note: 'no number here' } }), null);
});

test('CAP-24: the documented object-map shape still parses', () => {
  const rows = _parseStreamSources({
    chartData: {
      'Editorial Playlist': { percentage: 42.5 },
      'Algorithmic':        { percentage: 31.0 },
      'Artist Profile':     { percentage: 14.3 },
      'Search':             { percentage: 12.2 },
    },
  });
  assert.equal(rows.length, 4);
  assert.equal(rows.find((r) => r.source === 'Editorial Playlist').percentage, 42.5);
});

test('CAP-24: real recorded non-source bodies still yield null', () => {
  assert.equal(_parseStreamSources(STATS_28D), null);
  assert.equal(_parseStreamSources(LOCATIONS), null);
  assert.equal(_parseStreamSources(SONG_PLAYLISTS), null,
    'the playlists body carries a `data` ARRAY — it must not be read as sources');
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-25 — a curator name is extracted, never stringified
// ─────────────────────────────────────────────────────────────────────────────

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Restore `p.madeBy || p.owner || … || (p.owner && p.owner.name)` with a
// String() and this test fails: the truthy owner object short-circuits the
// chain and "[object Object]" is persisted as the curator.
test('CAP-25 (headline): an owner OBJECT yields its name, never "[object Object]"', () => {
  const r = _parseSongPlaylists({
    playlists: [
      { name: 'Fresh & Hot', owner: { name: 'Don\'s Tunes', id: 'x1' }, streams: '53' },
      { name: 'Late Drive',  madeBy: { displayName: 'Owl' }, streams: '20' },
    ],
  });
  assert.equal(r.playlists[0].curator, 'Don\'s Tunes');
  assert.equal(r.playlists[1].curator, 'Owl');
  assert.equal(JSON.stringify(r).includes('[object Object]'), false,
    'no stringified object may reach the persisted payload');
});

test('CAP-25: a present-but-unnameable curator degrades to null AND is counted', () => {
  const r = _parseSongPlaylists({
    playlists: [{ name: 'Mystery Mix', owner: { id: 'x1', uri: 'spotify:user:x1' }, streams: '9' }],
  });
  assert.equal(r.playlists[0].curator, null, 'an id is not a name');
  assert.equal(r.detail.unresolvedCurators, 1, 'the gap must be MARKED, not hidden');
  assert.equal(JSON.stringify(r).includes('[object Object]'), false);
});

test('CAP-25: an object-valued playlist title is read, not stringified', () => {
  const r = _parseSongPlaylists({ playlists: [{ name: { name: 'Wrapped' }, streams: '5' }] });
  assert.equal(r.playlists[0].name, 'Wrapped');
  assert.equal(_personName({ id: 7 }), null);
  assert.equal(_personName('  '), null);
  assert.equal(_personName(['a']), null);
});

test('CAP-25: the recorded live playlists body carries no fabricated names', () => {
  const r = _parseSongPlaylists(SONG_PLAYLISTS);
  assert.equal(r.playlists.length, SONG_PLAYLISTS.data.length);
  assert.equal(JSON.stringify(r).includes('[object Object]'), false);
  const radio = r.playlists.find((p) => p.name === 'Radio');
  assert.equal(radio.curator, 'Spotify', 'the recorded body names Spotify as the author');
  assert.equal(radio.streams, 162);
  const fresh = r.playlists.find((p) => p.name === 'Fresh & Hot');
  assert.equal(fresh.curator, null, 'the recorded body sends an EMPTY author for this row');
  assert.equal(r.detail.unresolvedCurators, 0,
    'an empty-string author is an absent curator, not an unresolved one');
  // "of M" comes from the platform's own total, never from the visible rows.
  assert.equal(r.total, Number(SONG_PLAYLISTS.playlistOverall));
  assert.ok(r.total > r.playlists.length, 'the dashboard shows N of a larger M');
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-31 — playlist dates are normalised or refused, never guessed
// ─────────────────────────────────────────────────────────────────────────────

// ── HEADLINE MUTATION TARGET ────────────────────────────────────────────────
// Restore `dateAdded != null ? String(dateAdded) : null` and this test fails:
// the ISO timestamp is stored whole, so the same calendar day arrives under two
// different keys depending on which body carried it.
test('CAP-31 (headline): dateAdded is normalised to a day key', () => {
  const r = _parseSongPlaylists({
    playlists: [
      { name: 'A', dateAdded: '2026-06-25T10:31:07.000Z' },
      { name: 'B', dateAdded: '2026-06-25' },
      { name: 'C', addedAt: 1782000000000 },
    ],
  });
  assert.equal(r.playlists[0].dateAdded, '2026-06-25');
  assert.equal(r.playlists[1].dateAdded, '2026-06-25');
  assert.equal(r.playlists[0].dateAdded, r.playlists[1].dateAdded,
    'the same day must produce the same key regardless of which form carried it');
  assert.equal(r.playlists[2].dateAdded, new Date(1782000000000).toISOString().slice(0, 10));
});

test('CAP-31: an ambiguous date is refused and its raw form preserved verbatim', () => {
  const r = _parseSongPlaylists({ playlists: [{ name: 'A', dateAdded: '06/07/2026' }] });
  assert.equal(r.playlists[0].dateAdded, null,
    'DD/MM and MM/DD are not distinguishable for this source — picking one invents a date');
  assert.equal(r.playlists[0].dateAddedRaw, '06/07/2026', 'nothing is discarded');
  assert.equal(r.detail.unparseableDates, 1);
  assert.equal(_dayKey('2026-13-01'), null, 'a month 13 is not a date');
  assert.equal(_dayKey('yesterday'), null);
  assert.equal(_dayKey(''), null);
  assert.equal(_dayKey(null), null);
});

test('CAP-31: an empty dateAdded is absence, not a bad date', () => {
  const r = _parseSongPlaylists(SONG_PLAYLISTS);
  const radio = r.playlists.find((p) => p.name === 'Radio');
  assert.equal(radio.dateAdded, null);
  assert.equal('dateAddedRaw' in radio, false, 'an empty string is nothing to preserve');
  const fresh = r.playlists.find((p) => p.name === 'Fresh & Hot');
  assert.equal(fresh.dateAdded, '2026-06-25', 'the recorded ISO date passes through unchanged');
  assert.equal(r.detail.unparseableDates, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// CAP-22 — the catalogued premise is refuted; the real defect beside it is not
// ─────────────────────────────────────────────────────────────────────────────

test('CAP-22 (refuted): the recorded profile shape is FLAT, exactly as the code assumed', () => {
  // docs/alpha/1.0.2-BUG-CATALOG/KILLED.md — the "documented shape requires
  // dotted followers.totalCount" premise is false. Pinned here so it stays
  // dead: the recorded body carries a FLAT numeric monthlyListeners and no
  // followers field of any depth.
  assert.equal('followers' in PROFILE_NAMED, false);
  assert.equal(typeof PROFILE_NAMED.monthlyListeners, 'number');
  const p = _extractProfile(PROFILE_NAMED);
  assert.equal(p.name, PROFILE_NAMED.name);
  assert.equal(p.monthlyListeners, PROFILE_NAMED.monthlyListeners,
    'the flat value the platform sent, verbatim');
  assert.equal(p.followers, null, 'absent is null — never a fabricated zero');
});

test('CAP-22-adjacent (headline): a rendered "1.2K" must not parse as 1.2', () => {
  // parseFloat('1.2K') is 1.2 — a 1200-listener artist recorded as one.
  const p = _extractProfile({ name: 'A', monthlyListenersFormatted: '1.2K' });
  assert.equal(p.monthlyListeners, 1200);
  // A numeric field still wins over the rendered one.
  assert.equal(
    _extractProfile({ monthlyListeners: 1949, monthlyListenersFormatted: '1.9K' }).monthlyListeners,
    1949, 'the exact number outranks the rendered one');
});

test('CAP-22-adjacent: a non-string name degrades to null instead of crashing the caller', () => {
  // electron/capture/shapers/spotify.js:749 calls `.trim()` on this value.
  assert.equal(_extractProfile({ name: { first: 'Elias' } }).name, null);
  assert.equal(_extractProfile({ name: '  Elias Thorne III  ' }).name, 'Elias Thorne III');
  assert.equal(_extractProfile(null).name, null);
  // Nested followers shapes are tolerated if one is ever observed (they are not
  // today — this is tolerance, not a fix for a fired defect).
  assert.equal(_extractProfile({ followers: { totalCount: 2048 } }).followers, 2048);
});

// ─────────────────────────────────────────────────────────────────────────────
// §7 dual-emit — the legacy payload shapes stay byte-compatible
// ─────────────────────────────────────────────────────────────────────────────

test('§7: _parseSongPlaylists detail is invisible to every serialising path', () => {
  const r = _parseSongPlaylists(SONG_PLAYLISTS);
  assert.deepEqual(Object.keys(r), ['total', 'playlists'],
    'the persisted object must carry exactly the two legacy keys');
  assert.equal(JSON.stringify(r).includes('detail'), false);
  assert.equal({ ...r }.detail, undefined, 'the spread must drop the companion record');
  assert.equal(r.detail.unresolvedCurators, 0, '…while staying readable by a test or read model');
});

test('§7: playlist rows keep their canonical key order and types', () => {
  const r = _parseSongPlaylists({ playlists: [{ name: 'A', streams: '10', dateAdded: '2026-06-25', author: 'S' }] });
  assert.deepEqual(Object.keys(r.playlists[0]),
    ['name', 'streams', 'dateAdded', 'curator', 'position']);
  assert.equal(r.playlists[0].position, 1);
});

test('§7: unrecognised bodies still degrade to the honest empty result', () => {
  for (const junk of [null, undefined, 42, 'string', { nothing: true }]) {
    const r = _parseSongPlaylists(junk);
    assert.deepEqual(Object.keys(r), ['total', 'playlists']);
    assert.equal(r.total, null);
    assert.deepEqual(r.playlists, []);
  }
  assert.equal(_parseStreamSources({ sources: [] }), null);
  assert.equal(_parseStreamSources(null), null);
  assert.deepEqual(_parseLocationJson(null, null), { countries: [], cities: [] });
});
