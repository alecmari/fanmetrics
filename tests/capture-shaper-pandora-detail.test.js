'use strict';

// Capture Window (3.6) — Pandora AMP shaper: catalog + per-track detail tests.
// Fixtures mirror the REAL response bodies captured via CAPTURE_DIAG on
// 2026-06-15 (artist Elias Thorne III, AR:57398084) — see the handoff Coverage
// Matrix. These pin the gap endpoints wired in this hardening pass: the full
// catalog grid (TR-keyed so same-title/different-album tracks stay distinct),
// per-track top-line metadata + metrics, per-track windowed metrics, the
// Pandora-exclusive Source Breakdown, and page-context Monthly Listeners.

const test = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/pandora');

const AR = 'AR:57398084';
const TR_CTM = 'TR:134260073'; // Paper Lanterns

// /rest/artist/<AR>/catalog?startDate&endDate — { tracks[], albums[], trackGroups[] }.
// metrics[].type ∈ STREAMS, RADIO_STREAMS, INTERACTIVE_STREAMS, THUMBS, STATIONADDS.
const CATALOG = {
  tracks: [
    { name: 'Paper Lanterns', trackId: TR_CTM, albumId: 'AL:1', imageUrl: 'img/ctm.jpg', duration: 170, releaseDate: '2025-12-05', explicit: false,
      metrics: [
        { type: 'STREAMS', lifetime: 337, thisPeriod: 19, lastPeriod: 13 },
        { type: 'RADIO_STREAMS', lifetime: 129, thisPeriod: null, lastPeriod: null },
        { type: 'INTERACTIVE_STREAMS', lifetime: 208, thisPeriod: null, lastPeriod: null },
        { type: 'THUMBS', lifetime: null, thisPeriod: null, lastPeriod: null },
        { type: 'STATIONADDS', lifetime: 6, thisPeriod: null, lastPeriod: null },
      ] },
    // Two DIFFERENT tracks both titled "Pantomime" — distinct trackId, distinct album.
    { name: 'Pantomime', trackId: 'TR:773722346', albumId: 'AL:2', duration: 202, releaseDate: '2025-02-28',
      metrics: [{ type: 'STREAMS', lifetime: 13, thisPeriod: null, lastPeriod: null }] },
    { name: 'Pantomime', trackId: 'TR:600951391', albumId: 'AL:3', duration: 202, releaseDate: '2025-01-08',
      metrics: [{ type: 'STREAMS', lifetime: 1, thisPeriod: null, lastPeriod: null }] },
    { name: null, trackId: 'TR:999' }, // no title → skipped (can't key a release)
    { trackId: null, name: 'x' },       // no track id → skipped
  ],
  albums: [
    { name: 'Paper Lanterns', albumId: 'AL:1' },
    { name: 'The Daydreamer', albumId: 'AL:2' },
    { name: 'Pantomime', albumId: 'AL:3' },
  ],
  trackGroups: [],
};
const CATALOG_STREAM_SUM = 337 + 13 + 1; // 351

// /rest/artists/<AR>/catalog/tracks/<TR>/top-line?all-versions=false
const TOP_LINE = {
  metadata: { trackTitle: 'Paper Lanterns', albumTitle: 'Paper Lanterns', releaseType: 'Single',
    releaseDate: '2025-12-05', label: 'Elias Thorne Music', rights: 'US', explicit: 'NONE', trackId: TR_CTM, artistId: AR },
  metrics: [
    { metric: 'lifetimeStreams', percentChange: null, total: 337 },
    { metric: 'lifetimeStationAdds', percentChange: null, total: 6 },
    { metric: 'thumbs28Day', percentChange: null, total: 0 },
    { metric: 'uniqueListeners28Day', percentChange: 0.01, total: 10 },
  ],
};

// /rest/artists/<AR>/catalog/tracks/<TR>/time-series?startDate&endDate (28d here)
const TRACK_TS = {
  metrics: [
    { metricType: 'interactive_streams', timeSeries: { '2026-06-13': 1 }, current: 18, previous: 12, percentChange: 50, lifetime: 208 },
    { metricType: 'streams', timeSeries: {}, current: 18, previous: 12, percentChange: 50, lifetime: 337 },
    { metricType: 'radio_streams', timeSeries: {}, current: 0, previous: 0, percentChange: null, lifetime: 129 },
    { metricType: 'thumbs', timeSeries: {}, current: null, previous: null, percentChange: null, lifetime: 0 },
    { metricType: 'stationadds', timeSeries: {}, current: null, previous: null, percentChange: null, lifetime: 6 },
  ],
  trackVersions: [],
};

// /rest/artists/<AR>/catalog/tracks/<TR>/sources?all-versions=false — window-keyed.
const TRACK_SOURCES = {
  sources: {
    LIFETIME: [
      { sourceCategory: 'ALGORITHMIC', percentage: 35.6, spinsTotal: 120, thumbsUpTotal: 1, uniqueListenersTotal: null,
        trackTopSources: [
          { sourceName: 'Setting Sail', sourceType: 'radio_song_algorithmic', uiSourceType: 'Song Station', spinsTotal: 32, thumbsUpTotal: 0, thumbsDownTotal: 0, uniqueListenersTotal: null, pandoraId: 'TR:82156082', shareableUrl: null },
        ] },
      { sourceCategory: 'ORGANIC', percentage: 64.1, spinsTotal: 216, thumbsUpTotal: 1, uniqueListenersTotal: null,
        trackTopSources: [
          { sourceName: 'Songs that are actually good', sourceType: 'pl_user_gen', uiSourceType: 'User Playlist', spinsTotal: 17, thumbsUpTotal: 0, uniqueListenersTotal: null, pandoraId: 'PL:1', shareableUrl: 'http://x' },
          // The artist's own station appears THREE times with different source types —
          // same name + same pandoraId; ref must disambiguate by source type.
          { sourceName: 'Elias Thorne III', sourceType: 'radio_artist_organic', uiSourceType: 'My Artist Station', spinsTotal: 15, thumbsUpTotal: 1, uniqueListenersTotal: null, pandoraId: AR },
          { sourceName: 'Elias Thorne III', sourceType: 'all_tracks2', uiSourceType: 'All Tracks', spinsTotal: 2, thumbsUpTotal: 0, uniqueListenersTotal: null, pandoraId: AR },
          { sourceName: 'Elias Thorne III', sourceType: 'top_tracks', uiSourceType: 'Top Tracks', spinsTotal: 1, thumbsUpTotal: 0, uniqueListenersTotal: null, pandoraId: AR },
        ] },
    ],
    LAST_28_DAYS: [
      { sourceCategory: 'ORGANIC', percentage: 100, spinsTotal: 18, thumbsUpTotal: 0, uniqueListenersTotal: 10,
        trackTopSources: [
          { sourceName: 'Songs that are actually good', sourceType: 'pl_user_gen', uiSourceType: 'User Playlist', spinsTotal: 8, thumbsUpTotal: 0, uniqueListenersTotal: 1, pandoraId: 'PL:1' },
        ] },
    ],
  },
};

const PAGE_CTX = { creatorName: 'Elias Thorne III', artistId: AR, monthlyListeners: 16, hasRadio: true };

function feedFullDetail() {
  const state = shaper.createState();
  shaper.shape({ url: `https://amp.pandora.com/rest/page-context/creator/${AR}`, json: PAGE_CTX }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/catalog?startDate=2026-05-17&endDate=2026-06-13`, json: CATALOG }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/top-line?all-versions=false`, json: TOP_LINE }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/time-series?startDate=2026-05-17&endDate=2026-06-13&all-versions=false`, json: TRACK_TS }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources?all-versions=false`, json: TRACK_SOURCES }, state);
  return state;
}

test('pandora: per-track endpoints classify to the right roles (singular vs plural)', () => {
  const m = (u) => shaper.matches(u);
  assert.equal(m(`https://amp.pandora.com/rest/artist/${AR}/catalog?startDate=a&endDate=b`), 'catalog');
  assert.equal(m(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources?all-versions=false`), 'track-sources');
  assert.equal(m(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/top-line?all-versions=false`), 'track-top-line');
  assert.equal(m(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/time-series?startDate=a&endDate=b`), 'track-time-series');
  assert.equal(m(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/milestones`), 'track-milestones');
  assert.equal(m(`https://amp.pandora.com/rest/page-context/creator/${AR}`), 'page-context');
  // The per-track time-series must NOT be mistaken for the artist insights one.
  assert.equal(m(`https://amp.pandora.com/rest/artist/${AR}/insights/time-series?startDate=a&endDate=b`), 'time-series');
  // AR id from the PLURAL /artists/ spelling + TR id extraction.
  assert.equal(shaper._arIdFromUrl(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources`), AR);
  assert.equal(shaper._trIdFromUrl(`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources`), TR_CTM);
});

test('pandora: catalog is the authoritative TR-keyed release set; artist lifetime == column sum', () => {
  const state = feedFullDetail();
  const p = shaper.buildPayload(state);

  // Two untitled/idless rows are skipped; the three real tracks become TWO
  // releases — the two same-title "Pantomime" entries aggregate into one.
  assert.equal(p.releases.length, 2);
  assert.equal(p.artistRef.id, AR);
  assert.equal(p.artistRef.name, 'Elias Thorne III');

  // Lifetime Streams headline == the catalog STREAMS column sum (the real 740 on
  // the live dashboard; 351 for this fixture). Monthly listeners from page-context.
  assert.equal(p.account.streams, CATALOG_STREAM_SUM);
  assert.equal(p.account.monthlyListeners, 16);
  // Pandora exposes NO follower count on any endpoint — must stay null.
  assert.equal(p.account.followers, null);

  // Same-title/different-album catalog entries are the SAME song (a single + its
  // album version), so they AGGREGATE into ONE title-keyed release with SUMMED
  // streams (13 + 1 = 14) — no track lost, no duplicate release. Both Pandora
  // track ids are retained for provenance.
  const pantomime = p.releases.filter((r) => r.title === 'Pantomime');
  assert.equal(pantomime.length, 1);
  assert.equal(pantomime[0].allTimeStreams, 14);
  assert.ok(!pantomime[0].canonicalKey, 'aggregated release is title-keyed (no pandora-track key)');
  assert.deepEqual(
    pantomime[0].signals.pandoraTrackIds.slice().sort(),
    ['TR:600951391', 'TR:773722346'],
  );
});

test('pandora: per-track signals are populated for display + storage', () => {
  const state = feedFullDetail();
  const p = shaper.buildPayload(state);
  const ctm = p.releases.find((r) => r.signals.pandoraTrackId === TR_CTM);

  assert.equal(ctm.allTimeStreams, 337);
  assert.equal(ctm.releaseType, 'Single');
  assert.equal(ctm.releaseDate, '2025-12-05');
  // SIGNAL_META-allowlisted keys that render on the release-detail signals card.
  assert.equal(ctm.signals.stationAdds, 6);
  assert.equal(ctm.signals.radioSpins, 129);
  assert.equal(ctm.signals.interactivePlays, 208);
  assert.equal(ctm.signals.listeners28d, 10);
  // This-month / last-month from the catalog grid.
  assert.equal(ctm.signals.thisMonthStreams, 19);
  assert.equal(ctm.signals.lastMonthStreams, 13);
  // Metadata from the per-track top-line.
  assert.equal(ctm.signals.metadata.label, 'Elias Thorne Music');
  assert.equal(ctm.signals.metadata.rights, 'US');
  // Per-window metrics from the per-track time-series (28d window).
  assert.equal(ctm.signals.windowMetrics.l28.interactivePlays, 18);
  assert.equal(ctm.signals.windowMetrics.l28.streams, 18);
});

test('pandora: Source Breakdown taxonomy + named top sources (the Pandora-exclusive gap)', () => {
  const state = feedFullDetail();
  const p = shaper.buildPayload(state);
  const ctm = p.releases.find((r) => r.signals.pandoraTrackId === TR_CTM);
  const sb = ctm.signals.sourceBreakdown;
  assert.ok(sb, 'sourceBreakdown present');

  // Lifetime: ALGORITHMIC + ORGANIC categories with percentage + spins.
  const lifeCats = Object.fromEntries(sb.lifetime.categories.map((c) => [c.category, c]));
  assert.equal(lifeCats.ALGORITHMIC.percentage, 35.6);
  assert.equal(lifeCats.ALGORITHMIC.spins, 120);
  assert.equal(lifeCats.ORGANIC.spins, 216);

  // Named top sources include the user playlist by name + the artist station 3×.
  const names = sb.lifetime.topSources.map((s) => `${s.name}|${s.uiSourceType}`);
  assert.ok(names.includes('Songs that are actually good|User Playlist'));
  assert.ok(names.includes('Elias Thorne III|My Artist Station'));
  assert.ok(names.includes('Elias Thorne III|All Tracks'));
  assert.ok(names.includes('Elias Thorne III|Top Tracks'));

  // 28-day window carries the unique-listeners that only the single-source view shows.
  assert.equal(sb.l28.categories[0].category, 'ORGANIC');
  assert.equal(sb.l28.categories[0].uniqueListeners, 10);
});

test('pandora: catalog-only capture (no insights windows) still builds a valid payload', () => {
  const state = shaper.createState();
  shaper.shape({ url: `https://amp.pandora.com/rest/page-context/creator/${AR}`, json: PAGE_CTX }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/catalog?startDate=a&endDate=b`, json: CATALOG }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.platform, 'pandora');
  assert.equal(p.releases.length, 2); // 3 tracks → 2 releases (Pantomime aggregated)
  assert.equal(p.account.streams, CATALOG_STREAM_SUM);
  assert.equal(p.account.monthlyListeners, 16);
  assert.deepEqual(p.geo, { countries: [], cities: [] });
});

test('pandora: empty / malformed gap-endpoint bodies never throw', () => {
  const state = shaper.createState();
  const bodies = [
    [`https://amp.pandora.com/rest/artist/${AR}/catalog?x=1`, {}],
    [`https://amp.pandora.com/rest/artist/${AR}/catalog?x=1`, { tracks: null }],
    [`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/top-line`, {}],
    [`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/time-series?startDate=a&endDate=b`, { metrics: null }],
    [`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources`, { sources: null }],
    [`https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/milestones`, []],
    [`https://amp.pandora.com/rest/page-context/creator/${AR}`, {}],
  ];
  for (const [u, json] of bodies) {
    assert.doesNotThrow(() => shaper.shape({ url: u, json }, state));
  }
  const p = shaper.buildPayload(state);
  assert.equal(p.platform, 'pandora');
  assert.deepEqual(p.releases, []);
});

test('pandora: zip3 metric guard — a non-streams map view never clobbers the streams geo', () => {
  const ZIP3_STREAMS = { points: [{ zip3: 941, total: 1200, pandoraZip3Total: 90000 }] };
  const ZIP3_STATIONADDS = { points: [{ zip3: 660, total: 5, pandoraZip3Total: 70000 }] };
  const z = (metric) => `https://amp.pandora.com/rest/artist/${AR}/insights/zip3?startDate=2026-05-17&endDate=2026-06-13&metric=${metric}`;
  const state = shaper.createState();
  // Streams loads first (the default), then the user toggles the map metric to
  // Station Adds — the same window. The Station-Adds response must NOT overwrite
  // the canonical Streams geo.
  shaper.shape({ url: z('streams'), json: ZIP3_STREAMS }, state);
  shaper.shape({ url: z('stationadds'), json: ZIP3_STATIONADDS }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.geo.countries.length, 1);
  assert.equal(p.geo.countries[0].code, '941');
  assert.equal(p.geo.countries[0].listeners, 1200);
  assert.equal(p.geo.countries[0].signals.pandoraZip3Total, 90000);
});

test('pandora: same-track re-fire of catalog/sources is idempotent (latest wins, no growth)', () => {
  const state = feedFullDetail();
  // Re-fire the same catalog + sources (user re-opens the tab).
  shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/catalog?x=1`, json: CATALOG }, state);
  shaper.shape({ url: `https://amp.pandora.com/rest/artists/${AR}/catalog/tracks/${TR_CTM}/sources`, json: TRACK_SOURCES }, state);
  const p = shaper.buildPayload(state);
  assert.equal(p.releases.length, 2); // 3 tracks → 2 releases (Pantomime aggregated)
  const ctm = p.releases.find((r) => r.signals.pandoraTrackId === TR_CTM);
  // sourceBreakdown lifetime still has exactly the 5 named sources (no duplication).
  assert.equal(ctm.signals.sourceBreakdown.lifetime.topSources.length, 5);
});

// Both same-title catalog entries carry additive scalar signals; the aggregated
// release must SUM them (not keep just the first entry's values), while the
// non-additive unique-listener count is never folded in via this path.
test('pandora: same-title aggregation SUMS additive scalar signals (not first-wins)', () => {
  const CAT = {
    tracks: [
      { name: 'Mirage', trackId: 'TR:1', albumId: 'AL:1', releaseDate: '2025-03-10',
        metrics: [
          { type: 'STREAMS', lifetime: 100, thisPeriod: 7, lastPeriod: 5 },
          { type: 'RADIO_STREAMS', lifetime: 40, thisPeriod: null, lastPeriod: null },
          { type: 'INTERACTIVE_STREAMS', lifetime: 60, thisPeriod: null, lastPeriod: null },
          { type: 'THUMBS', lifetime: 3, thisPeriod: null, lastPeriod: null },
          { type: 'STATIONADDS', lifetime: 2, thisPeriod: null, lastPeriod: null },
        ] },
      { name: 'Mirage', trackId: 'TR:2', albumId: 'AL:2', releaseDate: '2025-01-04',
        metrics: [
          { type: 'STREAMS', lifetime: 50, thisPeriod: 4, lastPeriod: 6 },
          { type: 'RADIO_STREAMS', lifetime: 20, thisPeriod: null, lastPeriod: null },
          { type: 'INTERACTIVE_STREAMS', lifetime: 30, thisPeriod: null, lastPeriod: null },
          { type: 'THUMBS', lifetime: 1, thisPeriod: null, lastPeriod: null },
          { type: 'STATIONADDS', lifetime: 5, thisPeriod: null, lastPeriod: null },
        ] },
    ],
    albums: [{ name: 'A', albumId: 'AL:1' }, { name: 'B', albumId: 'AL:2' }],
    trackGroups: [],
  };
  const state = shaper.createState();
  shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/catalog?x=1`, json: CAT }, state);
  const p = shaper.buildPayload(state);

  const mirage = p.releases.filter((r) => r.title === 'Mirage');
  assert.equal(mirage.length, 1, 'two same-title entries aggregate into one release');
  const r = mirage[0];

  // Streams: the existing summed contract still holds.
  assert.equal(r.allTimeStreams, 150);
  // Additive scalar signals are SUMMED across both entries (FINDING 2).
  assert.equal(r.signals.stationAdds, 2 + 5);          // 7
  assert.equal(r.signals.thumbsUp, 3 + 1);             // 4
  assert.equal(r.signals.radioSpins, 40 + 20);         // 60
  assert.equal(r.signals.interactivePlays, 60 + 30);   // 90
  assert.equal(r.signals.thisMonthStreams, 7 + 4);     // 11
  assert.equal(r.signals.lastMonthStreams, 5 + 6);     // 11
  // The merged release stays title-keyed; both ids retained.
  assert.ok(!r.canonicalKey, 'aggregated release is title-keyed (no pandora-track key)');
  assert.deepEqual(r.signals.pandoraTrackIds.slice().sort(), ['TR:1', 'TR:2']);
});

// FINDING 9: earliest-ISO date wins when both are bare ISO; a non-ISO value must
// not corrupt the pick (first non-null wins rather than a wrong lexical compare).
test('pandora: same-title aggregation picks earliest ISO releaseDate, non-ISO never corrupts', () => {
  // Aggregation merges same-title tracks WITHIN one catalog fire; first track in the
  // array becomes `prior`, the second is the merge challenger.
  function catalog(firstDate, secondDate) {
    return {
      tracks: [
        { name: 'Echo', trackId: 'TR:1', albumId: 'AL:1', releaseDate: firstDate,
          metrics: [{ type: 'STREAMS', lifetime: 1 }] },
        { name: 'Echo', trackId: 'TR:2', albumId: 'AL:2', releaseDate: secondDate,
          metrics: [{ type: 'STREAMS', lifetime: 1 }] },
      ],
      albums: [{ name: 'A', albumId: 'AL:1' }, { name: 'B', albumId: 'AL:2' }],
      trackGroups: [],
    };
  }
  function echoDate(cat) {
    const state = shaper.createState();
    shaper.shape({ url: `https://amp.pandora.com/rest/artist/${AR}/catalog?x=1`, json: cat }, state);
    return shaper.buildPayload(state).releases.find((r) => r.title === 'Echo').releaseDate;
  }
  // Case 1: both bare ISO — earliest (2025-01-04) wins regardless of order.
  assert.equal(echoDate(catalog('2025-09-30', '2025-01-04')), '2025-01-04');
  assert.equal(echoDate(catalog('2025-01-04', '2025-09-30')), '2025-01-04');
  // Case 2: prior is a non-ISO value; the ISO challenger must NOT lexically replace
  // it (first non-null wins) — a bare `<` could otherwise pick wrongly.
  assert.equal(echoDate(catalog('Spring 2025', '2025-01-04')), 'Spring 2025',
    'non-ISO prior kept; ISO challenger does not lexically override');
  // Case 3: prior is bare ISO, challenger is non-ISO → keep the ISO prior.
  assert.equal(echoDate(catalog('2025-06-01', 'unknown')), '2025-06-01');
});
