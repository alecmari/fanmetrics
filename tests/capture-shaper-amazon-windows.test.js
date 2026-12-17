'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Wave B — Amazon Music for Artists window honesty (CAP-1, NC-20/22/23/24).
//
// Graded against the recorded capture-replay corpus
// (tests/fixtures/capture-replay/amazon/**, APPEND-ONLY ground truth). Every
// number asserted here is a number Amazon actually returned to the owner; the
// expected values live in this file, never inside a fixture.
//
// The census indicted a three-part mechanism:
//   1. the shaper looked up `fanTiersQueryV2` / `topCountriesQueryV2`, but the
//      live bag names are `fanTiersQuery`, `topCountriesForArtistListenersQuery`
//      and `topCountriesForEntityStreamsQuery` — every lookup missed;
//   2. `endTime` with no `startTime` is Amazon's ALL-TIME form, but the
//      both-required check returned null for it;
//   3. the fallthrough default was `'last_28_days'`, so Amazon LIFETIME totals
//      were filed as 28-day values.
//
// Each assertion below fails if its fix is reverted.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert');

const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const shaper = require('../electron/capture/shapers/amazon.js');

const REPORT_URL = 'https://reporting.artists.amazon.com/V1/web/report/-';

/** Replay the whole recorded Amazon session in file order. */
function replayAll() {
  const state = shaper.createState();
  const coverage = {};
  const degraded = new Set();
  let events = 0;
  for (const { envelope } of replayFixtures('amazon')) {
    const res = shaper.shape(toShaperEvent(envelope), state);
    events += 1;
    if (res && res.coverage) {
      for (const [role, cov] of Object.entries(res.coverage)) {
        coverage[role] = coverage[role] || new Set();
        for (const p of cov.parts || []) coverage[role].add(p);
      }
    }
    if (res && Array.isArray(res.degraded)) for (const d of res.degraded) degraded.add(d);
  }
  return { state, coverage, degraded, events, payload: shaper.buildPayload(state) };
}

// ── 1. endTime without startTime ⇒ lifetime, never last_28_days ──────────────

test('amazon/windows: a bag with endTime and NO startTime classifies as lifetime', () => {
  assert.equal(
    shaper._windowLabelFromQuery({ endTime: '2026-08-17T03:04:19.790Z', resultSize: 300, timeZone: 'UTC' }),
    'lifetime',
    'endTime-only is Amazon all-time form (CAP-1 part 2)'
  );
});

test('amazon/windows: a bag with BOTH bounds still classifies by span', () => {
  assert.equal(
    shaper._windowLabelFromQuery({
      startTime: '2026-08-11T00:00:00.000Z', endTime: '2026-08-17T03:04:10.889Z', timeZone: 'UTC',
    }),
    'last_7_days'
  );
  assert.equal(
    shaper._windowLabelFromQuery({
      startTime: '2026-08-16T04:00:00.000Z', endTime: '2026-08-17T03:04:15.569Z', timeZone: 'CDT',
    }),
    'last_24h'
  );
});

test('amazon/windows: an unresolvable window is `unknown`, never a 28-day default', () => {
  const state = shaper.createState();
  // A bag with no window-bearing query at all: the honest answer is unknown.
  const res = shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({ artistAsin: 'B000TEST' }),
    json: { trackStreamsInfo: { totalCount: 99 } },
  }, state);
  assert.ok(!('last_28_days' in state.windowData), 'no fabricated 28-day bucket');
  assert.deepEqual(Object.keys(state.windowData), ['unknown']);
  assert.equal(state.windowData.unknown.streams, 99, 'the VALUE still lands — only the label became honest');
  assert.ok(res.degraded.includes('unknown-window'), 'unknown window raises the degraded reason');
  assert.deepEqual(state._unknownWindows, ['trackStreamsInfo']);
});

test('amazon/windows: replaying the recorded session produces NO last_28_days label anywhere', () => {
  const { state, payload } = replayAll();
  // No 28-day-span bag was fed, so no 28-day label may appear (spec §6).
  assert.ok(!Object.keys(state.windowData).includes('last_28_days'),
    `windowData windows were ${Object.keys(state.windowData).join(',')}`);
  assert.ok(!Object.keys(state.topTracksByWindow).includes('last_28_days'));
  assert.ok(!payload.signals.windowSeries.some((w) => w.window === 'last_28_days'));
  assert.notEqual(payload.period.label, 'last_28_days');
});

// ── 2. Recorded expected values (census ground truth) ────────────────────────

test('amazon/windows: recorded corpus yields the exact three observed windows', () => {
  const { state, events } = replayAll();
  assert.equal(events, 14, 'the recorded Amazon corpus is 14 responses');
  assert.deepEqual(
    Object.keys(state.windowData).sort(),
    ['last_24h', 'last_7_days', 'lifetime']
  );
  // The lifetime figures the owner's dashboard actually showed.
  assert.equal(state.windowData.lifetime.streams, 2275);
  assert.equal(state.windowData.lifetime.listeners, 217);
  assert.equal(state.windowData.last_7_days.streams, 36);
  assert.equal(state.windowData.last_7_days.listeners, 14);
  assert.equal(state.windowData.last_24h.streams, 1);
  assert.equal(state.windowData.last_24h.listeners, 1);
});

test('amazon/windows: the 2275 lifetime streams are filed as lifetime, not as a 28-day value', () => {
  const { state } = replayAll();
  // The regression this pins: before the fix the all-time bag fell through to
  // bagLabel, whose default was last_28_days, so this number was a 28-day value.
  assert.equal(state.windowData.lifetime.streams, 2275);
  for (const [label, data] of Object.entries(state.windowData)) {
    if (data.streams === 2275) assert.equal(label, 'lifetime');
  }
});

test('amazon/windows: every block records which bag key resolved its window', () => {
  const { state } = replayAll();
  assert.deepEqual(state.blockWindows.trackStreamsInfo,
    { window: 'lifetime', source: 'query', key: 'trackStreamsQueryV2' });
  // The live, un-suffixed name the old exact-match lookup could never find.
  assert.deepEqual(state.blockWindows.topCountriesInfo,
    { window: 'lifetime', source: 'query', key: 'topCountriesForEntityStreamsQuery' });
  for (const [block, rec] of Object.entries(state.blockWindows)) {
    assert.notEqual(rec.window, 'unknown', `${block} window is knowable from the corpus`);
  }
});

// ── 3. Prefix resolution across all live spellings ──────────────────────────

test('amazon/windows: prefix lookup resolves the bare, V2 and ForEntity spellings alike', () => {
  const bare = { fanTiersQuery: { endTime: 'X' } };
  const v2 = { fanTiersQueryV2: { endTime: 'X' } };
  assert.equal(shaper._bagQueriesByPrefix(bare, 'fanTiers')[0].key, 'fanTiersQuery');
  assert.equal(shaper._bagQueriesByPrefix(v2, 'fanTiers')[0].key, 'fanTiersQueryV2');
  const artistCountries = {
    topCountriesForArtistListenersQuery: { endTime: 'X', startTime: 'W' },
  };
  assert.equal(
    shaper._bagQueriesByPrefix(artistCountries, 'topCountries')[0].key,
    'topCountriesForArtistListenersQuery'
  );
});

test('amazon/windows: each live topCountries bag name resolves its own window', () => {
  for (const key of ['topCountriesQueryV2', 'topCountriesForArtistListenersQuery']) {
    const state = shaper.createState();
    shaper.shape({
      url: REPORT_URL,
      postData: JSON.stringify({
        artistAsin: 'B000TEST',
        [key]: { endTime: '2026-08-17T00:00:00.000Z', timeZone: 'UTC' },
      }),
      json: { topCountriesInfo: { countryInfoList: [{ countryCode: 'US', listeners: 5 }] } },
    }, state);
    assert.equal(state.blockWindows.topCountriesInfo.window, 'lifetime', `${key} resolved`);
    assert.equal(state.countries.length, 1, `${key} is artist-scoped → artist geo`);
  }
});

test('amazon/windows: a prefix matching TWO keys is an error condition, not first-wins', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: 'B000TEST',
      topCountriesForArtistListenersQuery: { endTime: 'E', startTime: 'S' },
      topCountriesForEntityStreamsQuery: { endTime: 'E', entityType: 'TRACK', entityId: 'B0X' },
    }),
    json: { topCountriesInfo: { countryInfoList: [{ countryCode: 'US', listeners: 5 }] } },
  }, state);
  assert.equal(state.blockWindows.topCountriesInfo.source, 'ambiguous');
  assert.equal(state.blockWindows.topCountriesInfo.window, 'unknown');
  assert.equal(state._parseIssues[0].type, 'amazon_ambiguous_bag_key');
  assert.deepEqual(state._parseIssues[0].keys.sort(), [
    'topCountriesForArtistListenersQuery', 'topCountriesForEntityStreamsQuery',
  ]);
  assert.ok(res.degraded.includes('unknown-window'));
});

// ── 4. Entity-scoped countries never pollute artist geo (NC-23) ─────────────

test('amazon/windows: track-scoped topCountries land in entityGeo, NOT artist geo', () => {
  const { state, payload } = replayAll();
  // The only topCountries bag in the recording is entity-scoped
  // (topCountriesForEntityStreamsQuery, entityType TRACK). Artist geo must stay
  // honestly empty rather than inherit a single track's countries.
  assert.deepEqual(payload.geo.countries, [], 'artist geo is honestly empty');
  const key = 'TRACK:B0T5LVI3M6';
  assert.ok(state.entityGeo[key], 'per-entity bucket exists');
  assert.equal(state.entityGeo[key].window, 'lifetime');
  assert.equal(state.entityGeo[key].countries[0].code, 'US');
  assert.equal(state.entityGeo[key].countries[0].listeners, 1318);
  assert.equal(state.entityGeo[key].countries.length, 8);
});

test('amazon/windows: album-scoped countries key their own entity bucket', () => {
  const state = shaper.createState();
  shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: 'B000TEST',
      topCountriesForEntityStreamsQuery: {
        endTime: 'E', entityType: 'ALBUM', entityId: 'B0U3CAZIMJ', timeZone: 'UTC',
      },
    }),
    json: { topCountriesInfo: { countryInfoList: [{ countryCode: 'JP', listeners: 3 }] } },
  }, state);
  assert.deepEqual(state.countries, [], 'artist geo untouched');
  assert.equal(state.entityGeo['ALBUM:B0U3CAZIMJ'].countries[0].code, 'JP');
});

// ── 5. New reads: topAlbums, window-keyed sources, granularity ──────────────

test('amazon/windows: topAlbumsInfo.albumInfoList is parsed and window-keyed (NC-22)', () => {
  const { state } = replayAll();
  assert.deepEqual(Object.keys(state.albumsByWindow).sort(),
    ['last_24h', 'last_7_days', 'lifetime']);
  assert.equal(state.albumsByWindow.lifetime[0].globalAsin, 'B0FLUV9VQY');
  assert.equal(state.albumsByWindow.lifetime[0].streams, 2275);
  assert.equal(state.albumsByWindow.last_7_days[0].streams, 11);
});

test('amazon/windows: streamSources are window-keyed and no longer clobber each other (NC-20)', () => {
  const { state, payload } = replayAll();
  assert.deepEqual(Object.keys(state.streamSourcesByWindow).sort(),
    ['last_24h', 'last_7_days', 'lifetime']);
  const lifetime = Object.fromEntries(
    state.streamSourcesByWindow.lifetime.map((r) => [r.source, r.percentage])
  );
  assert.deepEqual(lifetime, { Browse: 48, Library: 49, Playlist: 1, Station: 2 });
  const week = Object.fromEntries(
    state.streamSourcesByWindow.last_7_days.map((r) => [r.source, r.percentage])
  );
  assert.deepEqual(week, { Playlist: 0, Library: 74, Browse: 23, Station: 3 });
  assert.notDeepEqual(lifetime, week, 'the two windows are genuinely different data');
  // Legacy field stays byte-compatible: a flat latest-wins list.
  assert.ok(Array.isArray(payload.sources.streamSources));
  assert.ok(payload.sources.streamSources.every((r) => 'source' in r && 'percentage' in r));
});

test('amazon/windows: granularity and timeZone ride into the window series (NC-24)', () => {
  const { payload } = replayAll();
  const by = Object.fromEntries(payload.signals.windowSeries.map((w) => [w.window, w]));
  assert.equal(by.lifetime.granularity, 'WEEK');
  assert.equal(by.lifetime.timeZone, 'UTC');
  assert.equal(by.last_7_days.granularity, 'DAY');
  assert.equal(by.last_24h.granularity, 'HOUR');
  assert.equal(by.last_24h.timeZone, 'CDT', 'the bag named a LOCAL zone; we record it, never guess it');
});

// ── 6. Coverage / role-state contract handed to the session (Wave A API) ────

test('amazon/windows: scalar roles report both `windowed` and `lifetime` coverage parts', () => {
  const { coverage } = replayAll();
  for (const role of ['streams', 'listeners', 'topTracks', 'streamSources']) {
    assert.deepEqual([...coverage[role]].sort(), ['lifetime', 'windowed'], `${role} coverage`);
  }
});

test('amazon/windows: a lifetime-only session reports ONLY the lifetime part (partial, not satisfied)', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({
      artistAsin: 'B000TEST',
      trackStreamsQueryV2: { endTime: '2026-08-17T00:00:00.000Z', timeZone: 'UTC' },
    }),
    json: { trackStreamsInfo: { totalCount: 2275 } },
  }, state);
  assert.deepEqual(res.coverage.streams.parts, ['lifetime']);
  assert.equal(res.coverage.streams.source, 'api');
  assert.ok(!res.degraded, 'a known window is not degraded');
});

test('amazon/windows: an unknown window contributes NO coverage part', () => {
  const state = shaper.createState();
  const res = shaper.shape({
    url: REPORT_URL,
    postData: JSON.stringify({ artistAsin: 'B000TEST' }),
    json: { trackStreamsInfo: { totalCount: 7 } },
  }, state);
  assert.ok(!res.coverage || !res.coverage.streams, 'an unknown window satisfies nothing');
  assert.ok(res.degraded.includes('unknown-window'));
});

// ── 7. §7 dual-emit — the legacy payload shape is unchanged ─────────────────

test('amazon/windows: legacy payload keys keep their shapes; new data rides under signals.tagged', () => {
  const { payload } = replayAll();
  assert.equal(payload.kind, 'streaming');
  assert.equal(payload.platform, 'amazon');
  for (const k of ['followers', 'monthlyListeners', 'streams', 'saves', 'playlistAdds']) {
    assert.ok(k in payload.account, `account.${k} still present`);
  }
  assert.ok(Array.isArray(payload.geo.countries) && Array.isArray(payload.geo.cities));
  assert.ok(Array.isArray(payload.sources.playlists));
  assert.ok(Array.isArray(payload.releases));
  // The extension block. Most keys here are still siblings today's sync-import
  // ignores; HARD-011 promoted `geoByWindow` specifically — sync-import now
  // reads it to stamp each geo row with its OWN window (see
  // capture-shaper-amazon-hard011.test.js and amazon-capture-roundtrip.test.js).
  const tagged = payload.signals.tagged;
  assert.ok(tagged, 'signals.tagged present');
  for (const k of ['blockWindows', 'windowMeta', 'topTracksByWindow', 'topAlbumsByWindow',
    'streamSourcesByWindow', 'geoByWindow', 'entityGeo', 'unknownWindows', 'parseIssues']) {
    assert.ok(k in tagged, `signals.tagged.${k}`);
  }
  assert.deepEqual(tagged.parseIssues, [], 'the recorded corpus parses cleanly');
  assert.deepEqual(tagged.unknownWindows, []);
});
