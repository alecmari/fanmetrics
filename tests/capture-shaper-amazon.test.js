'use strict';

// Capture Window (3.6) — Amazon Music for Artists shaper tests.
// Report-bag fixtures mirror the live-verified shapes from
// extension/collectors/amazon.js (2026-06-10): one POST response can carry
// several named *Info blocks → several checklist roles at once.

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/amazon');

const REPORT_URL = 'https://reporting.artists.amazon.com/V1/web/report/-';
const HYDRATE_URL = 'https://catalog.artists.amazon.com/V1/web/hydrate/titleSetTrack';
const ASIN = 'B0ARTIST123';

function body7d(extra = {}) {
  return JSON.stringify({
    artistAsin: ASIN,
    trackStreamsQueryV2: { startTime: '2026-06-02T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
    ...extra,
  });
}

const OVERVIEW_BAG = {
  trackStreamsInfo: { totalCount: 1234, dataPointList: [{ value: 600 }, { value: 634 }] },
  trackListenersInfo: { dataPointList: [{ value: 200 }, { value: 220 }] },
  topTracksInfo: {
    trackInfoList: [
      { globalAsin: 'B0TRACK1', streams: 700, listeners: 300, delta: 5 },
      { globalAsin: 'B0TRACK2', streams: 534, listeners: 220, delta: -2 },
    ],
  },
  streamSourcesInfo: {
    streamSourcesInfoList: [
      { source: 'Playlists', percentage: 44.5 },
      { source: 'Direct', percentage: 30.1 },
    ],
  },
};

const FANS_BAG = {
  fanTiersInfo: { fansInfoList: [{ type: 'FAN', latestCount: 89 }, { type: 'SUPER_FAN', latestCount: 7 }] },
  topCountriesInfo: { countryInfoList: [{ countryCode: 'US', listeners: 150 }, { countryCode: 'DE', listeners: 40 }] },
};

const VOICE_BAG = {
  alexaIndexInfo: { percentage: 12.5 },
  totalVoiceRequestsInfo: { totalCount: 55, dataPointList: [] },
  alexaStreamingDetailsInfo: { alexaStreamDetailsInfoList: [{ action: 'PLAY_ARTIST', count: 30 }] },
};

const PROGRAMMING_BAG = {
  featuredPlaylistsInfo: { programmingInfoList: [{ playlistName: 'Fresh Indie', streams: 88 }] },
  featuredStationsInfo: { programmingInfoList: [{ stationName: 'Indie Station', streams: 12 }] },
};

const HYDRATE = {
  data: {
    B0TRACK1: { title: 'Amber Signal', album: 'Singles' },
    B0TRACK2: { title: 'September', album: { title: 'Autumn EP' } },
  },
};

test('amazon: report URL matched, unrelated URLs ignored', () => {
  assert.equal(shaper.matches(REPORT_URL), 'report');
  assert.equal(shaper.matches(HYDRATE_URL), 'hydrate');
  assert.equal(shaper.matches('https://artists.amazon.com/reports/overview'), null);
});

test('amazon: one report bag satisfies multiple checklist roles at once', () => {
  const state = shaper.createState();
  const r = shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  assert.deepEqual([...r.roles].sort(), ['listeners', 'streamSources', 'streams', 'topTracks']);
  assert.equal(state.artistAsin, ASIN, 'artistAsin from the request postData');
});

test('amazon: window label classified from the request time span', () => {
  assert.equal(shaper._windowLabelFromBody(JSON.parse(body7d())), 'last_7_days');
  const lifetime = JSON.parse(JSON.stringify({
    artistAsin: ASIN,
    topTracksQueryV2: { startTime: '2015-01-01T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
  }));
  assert.equal(shaper._windowLabelFromBody(lifetime), 'lifetime');
});

test('amazon: buildPayload mirrors the extension field mapping (no demographics)', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  shaper.shape({ url: REPORT_URL, json: FANS_BAG, postData: body7d() }, state);
  shaper.shape({ url: REPORT_URL, json: VOICE_BAG, postData: body7d() }, state);
  shaper.shape({ url: REPORT_URL, json: PROGRAMMING_BAG, postData: body7d() }, state);
  shaper.shape({ url: HYDRATE_URL, json: HYDRATE, postData: null }, state);

  const p = shaper.buildPayload(state);
  assert.equal(p.platform, 'amazon');
  assert.equal(p.artistRef.id, ASIN);
  // Amazon has no gender/age data; demographics is only present when fan tiers
  // were captured (FANS_BAG is included above, so demographics.segments is present).
  // Verify there is NO gender or age dimension — only the fan-tier segments.
  if ('demographics' in p) {
    assert.ok(!('gender' in (p.demographics || {})), 'no gender dimension — Amazon has no gender data');
    assert.ok(!('age' in (p.demographics || {})), 'no age dimension — Amazon has no age data');
    assert.ok('segments' in p.demographics, 'only segments present when fans captured');
  }

  // Account: Fans→followers, listeners summed from dataPointList, scalar streams.
  assert.equal(p.account.followers, 89);
  assert.equal(p.account.superListeners, 7);
  assert.equal(p.account.streams, 1234, 'scalar totalCount preferred');
  assert.equal(p.account.monthlyListeners, 420, 'client-summed dataPointList');

  // Geo: countries only, code reused as name (API has no display name).
  assert.equal(p.geo.countries.length, 2);
  assert.equal(p.geo.countries[0].code, 'US');
  assert.equal(p.geo.countries[0].name, 'US');
  assert.deepEqual(p.geo.cities, []);

  // Releases joined through hydrate (title + album). Only the 7-day window was
  // observed → last7dStreams populated, allTimeStreams an honest null.
  assert.equal(p.releases[0].title, 'Amber Signal');
  assert.equal(p.releases[0].last7dStreams, 700);
  assert.equal(p.releases[0].allTimeStreams, null, 'no lifetime window observed → null');
  assert.equal(p.releases[0].signals.album, 'Singles');
  assert.equal(p.releases[1].title, 'September');
  assert.equal(p.releases[1].signals.album, 'Autumn EP');

  // Sources: the canonical {source, percentage} shape sync-import expects.
  assert.equal(p.sources.streamSources[0].source, 'Playlists');
  assert.equal(p.sources.streamSources[0].percentage, 44.5);
  assert.equal(p.sources.playlists.length, 2, 'featured playlists + stations merged');

  // Voice signals.
  assert.equal(p.signals.voiceIndexPct, 12.5);
  assert.equal(p.signals.voiceRequests, 55);
  assert.equal(p.signals.voiceActions[0].action, 'PLAY_ARTIST');

  // Per-window series present.
  assert.ok(Array.isArray(p.signals.windowSeries));
  assert.equal(p.signals.windowSeries[0].window, 'last_7_days');
});

// ─────────────────────────────────────────────────────────────────────────
// CAP-1 — the account-level "primary" window must be DETERMINISTIC, never
// "whichever window the dashboard loaded first" (Object.keys insertion
// order following network arrival timing).
// ─────────────────────────────────────────────────────────────────────────

function bodyWindow(startTime, endTime) {
  return JSON.stringify({
    artistAsin: ASIN,
    trackStreamsQueryV2: { startTime, endTime },
  });
}

const BODY_28D = bodyWindow('2026-05-01T00:00:00.000Z', '2026-05-29T00:00:00.000Z'); // 28 days
const BODY_LIFETIME = JSON.stringify({
  artistAsin: ASIN,
  trackStreamsQueryV2: { endTime: '2026-06-01T00:00:00.000Z' }, // no startTime → lifetime
});

function overviewBagStreams(total) {
  return { trackStreamsInfo: { totalCount: total } };
}

test('CAP-1: primary window is the SAME regardless of which window loaded first (28-day then 7-day)', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(5000), postData: BODY_28D }, state);
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(900), postData: body7d() }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.period.label, 'last_7_days', 'last_7_days always wins when observed, regardless of load order');
  assert.equal(p.account.streams, 900);
});

test('CAP-1: primary window is the SAME regardless of which window loaded first (7-day then 28-day)', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(900), postData: body7d() }, state);
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(5000), postData: BODY_28D }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.period.label, 'last_7_days', 'load order must not change which window is primary');
  assert.equal(p.account.streams, 900);
});

test('CAP-1: without last_7_days, precedence (not load order) picks last_28_days over lifetime', () => {
  const stateA = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(5000), postData: BODY_28D }, stateA);
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(50000), postData: BODY_LIFETIME }, stateA);
  const pA = shaper.buildPayload(stateA);

  // Same two windows, opposite load order — must resolve to the SAME primary.
  const stateB = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(50000), postData: BODY_LIFETIME }, stateB);
  shaper.shape({ url: REPORT_URL, json: overviewBagStreams(5000), postData: BODY_28D }, stateB);
  const pB = shaper.buildPayload(stateB);

  assert.equal(pA.period.label, 'last_28_days');
  assert.equal(pB.period.label, 'last_28_days');
  assert.equal(pA.account.streams, 5000);
  assert.equal(pB.account.streams, 5000);
});

test('amazon: untitled track falls back to its ASIN', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  // No hydrate observed → ASIN as the title.
  const p = shaper.buildPayload(state);
  assert.equal(p.releases[0].title, 'B0TRACK1');
});

// Bug C hazard (3.6 capture-accuracy): one report bag can carry SEVERAL named
// queries with DIFFERENT windows. Each *Info block must be classified by its
// OWN *QueryV2 window — never by whichever query enumerates first in the body.
test('amazon: mixed-window report bag classifies each block by its own query', () => {
  const state = shaper.createState();
  // trackStreamsQueryV2 is 7-day and enumerates FIRST; topTracksQueryV2 is
  // lifetime. The old bag-level label filed the lifetime top-tracks under
  // last_7_days, discarding the totals.
  const mixedBody = JSON.stringify({
    artistAsin: ASIN,
    trackStreamsQueryV2: { startTime: '2026-06-02T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
    topTracksQueryV2:    { startTime: '2023-06-09T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
  });
  shaper.shape({ url: REPORT_URL, json: {
    trackStreamsInfo: { totalCount: 25 },
    topTracksInfo: { trackInfoList: [{ globalAsin: 'B0TRACK1', streams: 1583 }] },
  }, postData: mixedBody }, state);

  assert.equal(state.windowData.last_7_days.streams, 25, 'scalar filed under ITS 7-day window');
  assert.ok(state.topTracksByWindow.lifetime, 'top tracks filed under THEIR lifetime window');
  assert.equal(state.topTracksByWindow.last_7_days, undefined, 'not misfiled under the first query');

  const p = shaper.buildPayload(state);
  assert.equal(p.releases[0].allTimeStreams, 1583, 'lifetime total survives the mixed bag');
  assert.equal(p.releases[0].last7dStreams, null, 'honest null — no 7-day top-tracks observed');
});

test('amazon: _windowLabelFromQuery classifies a single query object', () => {
  assert.equal(shaper._windowLabelFromQuery(
    { startTime: '2026-06-08T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' }), 'last_24h');
  assert.equal(shaper._windowLabelFromQuery({}), null);
  assert.equal(shaper._windowLabelFromQuery(null), null);
});

// Bug A regression (3.6 capture-accuracy): lifetime per-track totals must land
// in allTimeStreams even when a 7-day window was ALSO observed — each window's
// list is merged by ASIN, never gated on a single primary window label.
test('amazon: lifetime + 7-day windows merge per-track by ASIN', () => {
  const state = shaper.createState();
  const bodyLifetime = JSON.stringify({
    artistAsin: ASIN,
    topTracksQueryV2: { startTime: '2023-06-09T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
  });
  // The dashboard loads a "Last 3 Years" (lifetime) top-tracks list…
  shaper.shape({ url: REPORT_URL, json: {
    topTracksInfo: { trackInfoList: [
      { globalAsin: 'B0TRACK1', streams: 1583, listeners: 410 },
      { globalAsin: 'B0TRACK2', streams: 618, listeners: 230 },
    ] },
  }, postData: bodyLifetime }, state);
  // …and a 7-day list for an overlapping + a lifetime-only track.
  shaper.shape({ url: REPORT_URL, json: {
    topTracksInfo: { trackInfoList: [
      { globalAsin: 'B0TRACK1', streams: 11, listeners: 6 },
    ] },
  }, postData: body7d() }, state);
  shaper.shape({ url: HYDRATE_URL, json: HYDRATE, postData: null }, state);

  const p = shaper.buildPayload(state);
  assert.equal(p.releases.length, 2, 'tracks joined by ASIN, not duplicated per window');

  const t1 = p.releases.find((r) => r.signals.asin === 'B0TRACK1');
  assert.equal(t1.allTimeStreams, 1583, 'lifetime total from the lifetime window');
  assert.equal(t1.last7dStreams, 11, '7-day count from the 7-day window');
  assert.deepEqual([...t1.signals.windows].sort(), ['last_7_days', 'lifetime']);

  const t2 = p.releases.find((r) => r.signals.asin === 'B0TRACK2');
  assert.equal(t2.allTimeStreams, 618, 'lifetime-only track keeps its total');
  assert.equal(t2.last7dStreams, null, 'honest null — track absent from the 7-day list');

  // Lifetime ranking drives release order.
  assert.equal(p.releases[0].signals.asin, 'B0TRACK1');
});

// ─────────────────────────────────────────────────────────────────────────────
// Amazon audience segments (fan tiers → demographics.segments)
// ─────────────────────────────────────────────────────────────────────────────
test('amazon: demographics.segments emitted when fans + superFans both non-null', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  shaper.shape({ url: REPORT_URL, json: FANS_BAG, postData: body7d() }, state);

  const p = shaper.buildPayload(state);
  // FANS_BAG: fans=89, superFans=7
  assert.ok('demographics' in p, 'demographics block present when fan tiers captured');
  assert.ok(p.demographics.segments != null, 'segments dimension present');

  const segs = p.demographics.segments;
  assert.ok('Super fans' in segs, 'Super fans bucket present');
  assert.ok('Fans (other)' in segs, 'Fans (other) bucket present');

  // Both pct and listeners are emitted for each bucket.
  assert.ok(segs['Super fans'].pct != null, 'Super fans pct present');
  assert.ok(segs['Super fans'].listeners != null, 'Super fans listeners present');
  assert.equal(segs['Super fans'].listeners, 7, 'Super fans listeners = superFans');
  assert.equal(segs['Fans (other)'].listeners, 89 - 7, 'Fans (other) listeners = fans - superFans');

  // Percentages must sum to 100 (within rounding tolerance).
  const sumPct = segs['Super fans'].pct + segs['Fans (other)'].pct;
  assert.ok(Math.abs(sumPct - 100) <= 1, `pcts sum to ~100 (got ${sumPct})`);
});

test('amazon: demographics.segments honest null when fanTiers not observed', () => {
  const state = shaper.createState();
  // Only overview (no Fans tab response).
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);

  const p = shaper.buildPayload(state);
  assert.ok(!('demographics' in p), 'no demographics when fan tiers absent');
});

test('amazon: demographics.segments honest null when only fans observed (superFans missing)', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  // Fans bag with only FAN tier (no SUPER_FAN row).
  const partialFans = {
    fanTiersInfo: { fansInfoList: [{ type: 'FAN', latestCount: 50 }] },
  };
  shaper.shape({ url: REPORT_URL, json: partialFans, postData: body7d() }, state);

  const p = shaper.buildPayload(state);
  // superFans is null → block omitted honestly.
  assert.ok(!('demographics' in p), 'demographics omitted when superFans not observed');
});

test('amazon: segments composition is honest when superFans = 0', () => {
  const state = shaper.createState();
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  const zeroSuperFans = {
    fanTiersInfo: { fansInfoList: [
      { type: 'FAN', latestCount: 100 },
      { type: 'SUPER_FAN', latestCount: 0 },
    ] },
  };
  shaper.shape({ url: REPORT_URL, json: zeroSuperFans, postData: body7d() }, state);

  const p = shaper.buildPayload(state);
  assert.ok(p.demographics && p.demographics.segments, 'segments present');
  assert.equal(p.demographics.segments['Super fans'].listeners, 0, 'Super fans = 0');
  assert.equal(p.demographics.segments['Fans (other)'].listeners, 100, 'All fans are in other bucket');
  assert.equal(p.demographics.segments['Super fans'].pct, 0, 'Super fans pct = 0%');
  assert.equal(p.demographics.segments['Fans (other)'].pct, 100, 'Fans (other) pct = 100%');
});

// ─────────────────────────────────────────────────────────────────────────────
// Voice request breakdown (alexaStreamingDetailsInfo → voiceActions checklist role)
// The per-type Alexa breakdown was always parsed into state.voiceActions but never
// claimed a checklist role, so it silently dropped off the panel. It must now claim
// an (optional) role whenever the Voice Request Details block is observed.
// ─────────────────────────────────────────────────────────────────────────────
test('amazon: voiceActions role pushed when alexaStreamingDetailsInfo present', () => {
  const state = shaper.createState();
  const r = shaper.shape({ url: REPORT_URL, json: VOICE_BAG, postData: body7d() }, state);
  assert.ok(r.roles.includes('voiceActions'), 'voiceActions role claimed for the Voice detail block');
  assert.ok(r.roles.includes('alexaIndex') && r.roles.includes('voiceRequests'), 'co-arrives with the other voice roles');
  assert.ok(state.seenRoles.has('voiceActions'), 'voiceActions recorded in seenRoles');
  assert.equal(state.voiceActions[0].action, 'PLAY_ARTIST');
});

// ─────────────────────────────────────────────────────────────────────────────
// Album-pitch ledger (control.artists.amazon.com/.../artist/pitch/albums)
// PASSIVE read-matcher + tolerant parser. The live response SHAPE is unverified
// (no Pitch tab exists in the dashboard UI), so the parser probes common container
// shapes, resolves fields by alias, normalizes status, and preserves the raw record.
// ─────────────────────────────────────────────────────────────────────────────
const PITCH_URL = 'https://control.artists.amazon.com/V1/web/artist/pitch/albums';

test('amazon: matches() returns pitch for the control.artists pitch/albums URL', () => {
  assert.equal(shaper.matches(PITCH_URL), 'pitch');
  assert.equal(shaper.matches('https://control.artists.amazon.com/V1/web/artist/pitch/tracks'), 'pitch');
  // Unrelated control endpoints stay unmatched.
  assert.equal(shaper.matches('https://control.artists.amazon.com/V1/web/artist/profile'), null);
});

test('amazon: PITCH_BAG populates state.pitchAlbums and emits the pitchAlbums role', () => {
  const state = shaper.createState();
  const PITCH_BAG = {
    albums: [
      { albumAsin: 'B0ALBUM01', status: 'APPROVED', pitchDate: '2026-05-01', editorialNotes: 'Strong indie record' },
      { albumAsin: 'B0ALBUM02', status: 'IN_REVIEW', pitchDate: '2026-06-01' },
    ],
  };
  const r = shaper.shape({ url: PITCH_URL, json: PITCH_BAG, postData: null }, state);
  assert.deepEqual(r.roles, ['pitchAlbums']);
  assert.equal(Object.keys(state.pitchAlbums).length, 2, 'both pitch rows captured');
  assert.equal(state.pitchResponsesSeen, 1);
  assert.ok(state.seenRoles.has('pitchAlbums'));
});

test('amazon: buildPayload emits signals.pitchAlbums with normalized status + hydrated title', () => {
  const state = shaper.createState();
  // A catalog hydrate resolves the album title for B0ALBUM01 (keyed map shape).
  shaper.shape({ url: HYDRATE_URL, json: { data: { B0ALBUM01: { title: 'The Daydreamer', album: 'The Daydreamer' } } }, postData: null }, state);
  shaper.shape({ url: PITCH_URL, json: {
    pitchAlbumsInfo: { pitchList: [
      { albumAsin: 'B0ALBUM01', status: 'APPROVED', pitchDate: '2026-05-01', notes: 'Editorial loved it' },
      { albumAsin: 'B0ALBUM02', status: 'DECLINED', submittedAt: '2026-06-01' },
      { albumAsin: 'B0ALBUM03', pitchStatus: 'SUBMITTED' },
    ] },
  }, postData: null }, state);

  const p = shaper.buildPayload(state);
  const byAsin = Object.fromEntries(p.signals.pitchAlbums.map((x) => [x.albumAsin, x]));
  assert.equal(p.signals.pitchAlbums.length, 3);
  assert.equal(byAsin.B0ALBUM01.status, 'accepted', 'APPROVED → accepted');
  assert.equal(byAsin.B0ALBUM01.statusRaw, 'APPROVED', 'raw status preserved');
  assert.equal(byAsin.B0ALBUM01.albumTitle, 'The Daydreamer', 'title resolved from hydrate map');
  assert.equal(byAsin.B0ALBUM01.notes, 'Editorial loved it');
  assert.equal(byAsin.B0ALBUM02.status, 'rejected', 'DECLINED → rejected');
  assert.equal(byAsin.B0ALBUM02.pitchDate, '2026-06-01', 'submittedAt alias resolved to pitchDate');
  assert.equal(byAsin.B0ALBUM03.status, 'pending', 'unknown SUBMITTED → pending');
  assert.equal(byAsin.B0ALBUM03.albumTitle, null, 'honest null title when unresolved');
  assert.equal(p.signals.pitchResponsesSeen, 1);
});

test('amazon: pitch re-load merges by album+date (no duplication, latest wins)', () => {
  const state = shaper.createState();
  shaper.shape({ url: PITCH_URL, json: { albums: [{ albumAsin: 'B0ALBUM01', status: 'IN_REVIEW', pitchDate: '2026-05-01' }] }, postData: null }, state);
  // User re-opens the page; same pitch, status has since flipped to approved.
  shaper.shape({ url: PITCH_URL, json: { albums: [{ albumAsin: 'B0ALBUM01', status: 'APPROVED', pitchDate: '2026-05-01' }] }, postData: null }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.signals.pitchAlbums.length, 1, 'same album+date merged, not duplicated');
  assert.equal(p.signals.pitchAlbums[0].status, 'accepted', 'latest observation wins');
  assert.equal(p.signals.pitchResponsesSeen, 2, 'both responses counted');
});

test('amazon: pitch status normalization never mis-reads a negation as accepted', () => {
  // Honesty guard: a negated/embedded positive ("unselected", "disapproved",
  // "not live", "not_in_program") must NEVER normalize to 'accepted'. The raw
  // token is always preserved regardless.
  const cases = {
    APPROVED: 'accepted', SELECTED: 'accepted', in_program: 'accepted', placed: 'accepted',
    DECLINED: 'rejected', not_selected: 'rejected', unselected: 'rejected', deselected: 'rejected',
    disapproved: 'rejected', 'not live': 'rejected', not_in_program: 'rejected', passed: 'rejected', expired: 'rejected',
    SUBMITTED: 'pending', in_review: 'pending', preselected: 'pending',
  };
  for (const [raw, expected] of Object.entries(cases)) {
    const state = shaper.createState();
    shaper.shape({ url: PITCH_URL, json: { albums: [{ albumAsin: 'B0X', status: raw }] }, postData: null }, state);
    const rec = shaper.buildPayload(state).signals.pitchAlbums[0];
    assert.equal(rec.status, expected, `status "${raw}" → ${expected} (got ${rec.status})`);
    assert.equal(rec.statusRaw, raw, 'raw status token always preserved');
    assert.notEqual(rec.status === 'accepted' && /not|un|dis|de/.test(raw), true, `"${raw}" must not be accepted`);
  }
});

test('amazon: pitch parser is tolerant — unrecognized shape is an honest no-op (no role, no crash)', () => {
  const state = shaper.createState();
  // A pitch response with no recognizable container or no album identity.
  const r1 = shaper.shape({ url: PITCH_URL, json: { totalCount: 0, somethingElse: true }, postData: null }, state);
  const r2 = shaper.shape({ url: PITCH_URL, json: { albums: [{ foo: 'bar' }] }, postData: null }, state);
  assert.deepEqual(r1.roles, [], 'no role claimed for an empty/unknown pitch response');
  assert.deepEqual(r2.roles, [], 'a record with no album identity is skipped, never fabricated');
  assert.equal(Object.keys(state.pitchAlbums).length, 0, 'no husk pitch rows');
  assert.equal(state.pitchResponsesSeen, 2, 'responses still counted (seen-but-empty ≠ never-loaded)');
  const p = shaper.buildPayload(state);
  assert.deepEqual(p.signals.pitchAlbums, [], 'empty pitch ledger in payload');
});

// ─────────────────────────────────────────────────────────────────────────────
// 24-hour Fans window: the platform returns "Fan data is not available in a 24hr
// time period" (shots 008). fanTiers must stay OPTIONAL — demographics omitted
// (honest null), import never hard-blocked on the missing fan pull.
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Fix 2 — CLASS B attribution guard: artistRef.name must be emitted when the
// report-bag postData carries an artist name, so sync-import's payload-level
// guard (index.js:294-305) can fire for Amazon captures.
// ─────────────────────────────────────────────────────────────────────────────
test('amazon: buildPayload emits non-null artistRef.name when postData carries artistName', () => {
  const state = shaper.createState();
  const postWithName = JSON.stringify({
    artistAsin: ASIN,
    artistName: 'Test Artist',
    trackStreamsQueryV2: { startTime: '2026-06-02T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
  });
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: postWithName }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, 'Test Artist', 'artistRef.name populated from postData.artistName');
});

test('amazon: buildPayload emits non-null artistRef.name when postData carries artistDisplayName', () => {
  const state = shaper.createState();
  const postWithDisplayName = JSON.stringify({
    artistAsin: ASIN,
    artistDisplayName: 'Display Name Artist',
    trackStreamsQueryV2: { startTime: '2026-06-02T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
  });
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: postWithDisplayName }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, 'Display Name Artist', 'artistRef.name populated from postData.artistDisplayName');
});

test('amazon: buildPayload emits non-null artistRef.name when postData carries artist.name', () => {
  const state = shaper.createState();
  const postWithArtistObj = JSON.stringify({
    artistAsin: ASIN,
    artist: { name: 'Artist Object Name' },
    trackStreamsQueryV2: { startTime: '2026-06-02T00:00:00.000Z', endTime: '2026-06-09T00:00:00.000Z' },
  });
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: postWithArtistObj }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, 'Artist Object Name', 'artistRef.name populated from postData.artist.name');
});

test('amazon: buildPayload artistRef.name stays null when postData has no artist name (no fabrication, no regression)', () => {
  const state = shaper.createState();
  // The standard body7d() fixture has no artistName — simulates the common case
  // where the postData only carries artistAsin. The name must stay null and
  // sync-import's guard behaves exactly as before this fix (inert for Amazon when
  // name absent, since scope=artist already isolates the partition).
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body7d() }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, null, 'artistRef.name is null when postData carries no name (honest null, no fabrication)');
});

test('amazon: artistName whitespace-trimmed and first-seen wins (no overwrite)', () => {
  const state = shaper.createState();
  const firstPost = JSON.stringify({ artistAsin: ASIN, artistName: '  Trimmed Artist  ' });
  const secondPost = JSON.stringify({ artistAsin: ASIN, artistName: 'Second Name' });
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: firstPost }, state);
  shaper.shape({ url: REPORT_URL, json: FANS_BAG, postData: secondPost }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.artistRef.name, 'Trimmed Artist', 'name trimmed and first-seen wins');
});

test('amazon: 24h window with unavailable fan counts → demographics omitted, not hard-blocked', () => {
  const state = shaper.createState();
  const body24h = JSON.stringify({
    artistAsin: ASIN,
    trackStreamsQueryV2: { startTime: '2026-06-14T00:00:00.000Z', endTime: '2026-06-15T00:00:00.000Z' },
  });
  // Overview still loads streams/listeners/topTracks (the required roles).
  shaper.shape({ url: REPORT_URL, json: OVERVIEW_BAG, postData: body24h }, state);
  // Fans tab in the 24h window: fan tiers present but latestCount null (unavailable).
  const fans24h = { fanTiersInfo: { fansInfoList: [
    { type: 'FAN', latestCount: null }, { type: 'SUPER_FAN', latestCount: null },
  ] } };
  assert.doesNotThrow(() => shaper.shape({ url: REPORT_URL, json: fans24h, postData: body24h }, state));

  const p = shaper.buildPayload(state);
  assert.ok(!('demographics' in p), 'no demographics block when fan counts unavailable (honest null)');
  assert.equal(p.account.followers, null, 'followers honestly null, not zero-filled');
  assert.equal(p.account.streams, 1234, 'required Overview data still present → import not blocked');
});
