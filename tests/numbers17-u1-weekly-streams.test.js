'use strict';

// numbers-17 U1 — the CANONICAL STREAMING DEFINITION (owner ruling
// 2026-10-12: "it didn't do cumulative and instead depended on the spotify 7
// day streaming numbers"). presentation/weekly-streams.js computes every
// figure PER PLATFORM, each platform's window ending on its OWN newest
// reading, the headline being cumulative lifetime and the gain carrying its
// real span. The COMBINED figure (owner ruling 2026-10-12, second message:
// "gains should be added and shown as a cumulative … and then also showing us
// the breakdown per platform") is the sum of those per-platform results,
// always with its breakdown, coverage and span range.
//
// Every reading below is REAL, copied from .sa-work/fixtures/fixture-20261012.sqlite
// (read-only; owner's data as of 2026-10-08):
//   • Elias Thorne · Paper Lanterns (a5d9e8ea-…), every platform, Sep 12 – Oct 5;
//   • Delia Marsh · Ashen Bell / Alder Lane Song / Back In the Harbor (Live),
//     Spotify Sep 13 – Oct 4 and Apple Music Sep 12 – Oct 4.

const test = require('node:test');
const assert = require('node:assert/strict');

const ws = require('../electron/v2/read-models/presentation/weekly-streams');

const SP = (own7d) => JSON.stringify({ period: 'last_28_days', last7dStreams: own7d, signals: { streamsByWindow: own7d == null ? {} : { '7d': own7d } }, streamsBasis: 'lifetime' });
const AM = JSON.stringify({ period: 'l28', streamsBasis: 'lifetime' });
const AMZ = JSON.stringify({ period: 'last_7_days', streamsBasis: 'lifetime' });
const PAN = JSON.stringify({ period: 'l365', streamsBasis: 'lifetime' });
const YTM = JSON.stringify({ source: 'scraped' });

const pt = (platform_key, captured_at, streams, source, payload_json) => ({ platform_key, captured_at, streams, source, payload_json });
const asc = (rows) => rows.slice().sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));

// Elias Thorne · Paper Lanterns — fixture-20261012, release a5d9e8ea-b200-4c31-bb1b-4686176d515c.
const COOLER = asc([
  pt('spotify', '2026-09-12', 67939, 'passive', SP(635)),
  pt('spotify', '2026-09-20', 69263, 'passive', SP(1238)),
  pt('spotify', '2026-09-26', 70323, 'passive', SP(1201)),
  pt('spotify', '2026-09-29', 70817, 'passive', SP(null)),
  pt('spotify', '2026-10-03', 71387, 'passive', SP(null)),
  pt('applemusic', '2026-09-12', 9693, 'passive', AM),
  pt('applemusic', '2026-09-19', 9927, 'passive', AM),
  pt('applemusic', '2026-10-03', 10272, 'passive', AM),
  pt('amazon', '2026-09-13', 1783, 'passive', AMZ),
  pt('amazon', '2026-09-20', 1805, 'passive', AMZ),
  pt('amazon', '2026-09-27', 1815, 'passive', AMZ),
  pt('amazon', '2026-09-30', 1823, 'passive', AMZ),
  pt('amazon', '2026-10-04', 1837, 'passive', AMZ),
  pt('pandora', '2026-09-13', 356, 'passive', PAN),
  pt('pandora', '2026-09-20', 357, 'passive', PAN),
  pt('pandora', '2026-09-27', 360, 'passive', PAN),
  pt('pandora', '2026-09-30', 360, 'passive', PAN),
  pt('pandora', '2026-10-04', 360, 'passive', PAN),
  pt('youtubemusic', '2026-09-14', 5300, 'api', YTM),
  pt('youtubemusic', '2026-09-21', 5600, 'api', YTM),
  pt('youtubemusic', '2026-09-28', 5800, 'api', YTM),
  pt('youtubemusic', '2026-09-30', 5800, 'api', YTM),
  pt('youtubemusic', '2026-10-05', 5900, 'api', YTM),
  // The YouTube VIDEO counter (imported workbook), last read May 25.
  pt('youtube', '2026-05-18', 3700, 'imported', '{"source":"workbook-backfill"}'),
  pt('youtube', '2026-05-25', 3800, 'imported', '{"source":"workbook-backfill"}'),
]);

// Delia Marsh — fixture-20261012. [day, streams].
const DELIA_SPOTIFY = {
  '5f3a3d00-8a01-4a8b-8841-0f8f56f6d234': [['2026-09-13', 1995], ['2026-09-20', 1996], ['2026-09-26', 1997], ['2026-09-29', 1997], ['2026-10-03', 1998], ['2026-10-04', 1998]],
  '249ad207-6d9a-43ec-aeb3-581a8d912688': [['2026-09-13', 1867], ['2026-09-20', 1869], ['2026-09-26', 1870], ['2026-09-29', 1871], ['2026-10-03', 1872], ['2026-10-04', 1873]],
  'c44a7172-e53d-4d97-88df-10ff6d4bbc35': [['2026-09-13', 22046], ['2026-09-20', 22080], ['2026-09-26', 22111], ['2026-09-29', 22127], ['2026-10-03', 22150], ['2026-10-04', 22154]],
};
const DELIA_APPLE_ANCIENT_BELL = [['2026-09-12', 573], ['2026-09-19', 574], ['2026-10-03', 575], ['2026-10-04', 575]];

function deliaSpotifyLanes(filter) {
  const lanes = [];
  for (const [id, rows] of Object.entries(DELIA_SPOTIFY)) {
    const kept = rows.filter(([day]) => !filter || filter(id, day));
    const pts = kept.map(([day, s]) => pt('spotify', day, s, 'passive', SP(null)));
    lanes.push(...ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), id));
  }
  return lanes;
}

const coolerLanes = () => ws.lanesFromPoints(ws.normalizeCumulativeStreams(COOLER));

// ── the headline is cumulative; each platform ends on its own newest reading ──

test('Paper Lanterns: lifetime per platform with its own data-through day; gains per platform, each on its own window', () => {
  const w = ws.weeklyStreamsChange(coolerLanes());
  for (const gone of ['abs', 'current', 'prior', 'pct', 'fromDate', 'toDate', 'anchorAt', 'windowStart', 'windowEnd']) {
    assert.equal(Object.prototype.hasOwnProperty.call(w, gone), false, `no cross-platform ${gone}`);
  }
  const by = Object.fromEntries(w.perPlatform.map((p) => [p.platform, p]));
  // Headline = lifetime, each with its own data-through day (never one artist end day).
  assert.deepEqual(
    w.perPlatform.map((p) => [p.platform, p.lifetime, p.dataThrough]),
    [
      ['spotify', 71387, '2026-10-03'],
      ['applemusic', 10272, '2026-10-03'],
      ['youtubemusic', 5900, '2026-10-05'],
      ['youtube', 3800, '2026-05-25'],
      ['amazon', 1837, '2026-10-04'],
      ['pandora', 360, '2026-10-04'],
    ],
    'ordered by lifetime',
  );
  assert.deepEqual([by.spotify.gain, by.spotify.fromDate, by.spotify.toDate, by.spotify.spanDays, by.spotify.perWeek],
    [1064, '2026-09-26', '2026-10-03', 7, 1064], 'Spotify Sep 26 → Oct 3');
  assert.deepEqual([by.amazon.gain, by.amazon.fromDate, by.amazon.spanDays], [22, '2026-09-27', 7], 'Amazon ends on ITS Oct 4');
  // D14 (fix wave A1): a rounded service has no weekly change at the source; the
  // reading pair is still found per lane (never a join), the platform gain is not.
  assert.deepEqual([by.youtubemusic.gain, by.youtubemusic.fromDate, by.youtubemusic.toDate, by.youtubemusic.perWeek, by.youtubemusic.noGainReason],
    [null, null, null, null, 'rounded-counts']);
  assert.deepEqual([by.youtubemusic.lanes[0].priorDay, by.youtubemusic.lanes[0].latestDay, by.youtubemusic.lanes[0].gain], ['2026-09-28', '2026-10-05', 100]);
  assert.deepEqual([by.pandora.gain, by.pandora.spanDays], [0, 7], 'a measured flat week is a real 0');
  assert.equal(w.artistEnd, '2026-10-05');
  assert.deepEqual(w.tracks, { withReading: 1, measured: 1, total: 1 });
});

test('Apple Music: only a 14-day prior exists → "+345 over 14 days", per-7-day rate ≈172.5', () => {
  const apple = ws.platformWeek(ws.weeklyStreamsChange(coolerLanes()), 'apple');
  assert.equal(apple.platform, 'applemusic', 'apple alias finds applemusic');
  assert.equal(apple.label, 'Apple Music');
  assert.deepEqual([apple.gain, apple.fromDate, apple.toDate, apple.spanDays, apple.perWeek],
    [345, '2026-09-19', '2026-10-03', 14, 172.5]);
});

test('9-day span: Delia Spotify as of Sep 29 → prior Sep 20 (Sep 26 is too recent), +50 over 9 days ≈38.9/7 days', () => {
  const w = ws.weeklyStreamsChange(deliaSpotifyLanes(), { endDay: '2026-09-29' });
  const sp = ws.platformWeek(w, 'spotify');
  assert.equal(sp.dataThrough, '2026-09-29');
  assert.equal(sp.gain, 1 + 2 + 47, 'Ashen Bell +1, Alder Lane Song +2, Back In the Harbor +47');
  assert.deepEqual([sp.fromDate, sp.toDate, sp.spanDays], ['2026-09-20', '2026-09-29', 9]);
  assert.equal(sp.perWeek, 38.9);
  assert.equal(sp.lifetime, 1997 + 1871 + 22127);
  assert.deepEqual(sp.tracks, { read: 3, fresh: 3, measured: 3, total: 3 });
  assert.deepEqual(sp.lanes.map((l) => l.spanDays), [9, 9, 9]);
});

test('nearest to 7 days back: Delia Spotify Oct 4 → Sep 26 (8 days) beats Sep 29 (5 days)', () => {
  const sp = ws.platformWeek(ws.weeklyStreamsChange(deliaSpotifyLanes()), 'spotify');
  assert.deepEqual([sp.gain, sp.fromDate, sp.spanDays], [1 + 3 + 43, '2026-09-26', 8]);
  assert.equal(sp.perWeek, Math.round((47 * 7 / 8) * 10) / 10);
});

test('no prior reading → no gain (named, never 0); the lifetime is still the headline', () => {
  const lanes = ws.lanesFromPoints([pt('spotify', '2026-10-04', 22154, 'passive', SP(null))], 'c44a7172-e53d-4d97-88df-10ff6d4bbc35');
  const w = ws.weeklyStreamsChange(lanes);
  const sp = ws.platformWeek(w, 'spotify');
  assert.equal(sp.lifetime, 22154);
  assert.equal(sp.gain, null);
  assert.equal(sp.perWeek, null);
  assert.equal(sp.spanDays, null);
  assert.equal(sp.noGainReason, 'first-reading');
  assert.deepEqual(w.joined.map((j) => [j.platform, j.date, j.baseline, j.reason]), [['spotify', '2026-10-04', 22154, 'first-reading']]);
  // Two readings 1 day apart are too short to state a week.
  const short = ws.weeklyStreamsChange(ws.lanesFromPoints([
    pt('spotify', '2026-10-03', 22150, 'passive', SP(null)), pt('spotify', '2026-10-04', 22154, 'passive', SP(null)),
  ]));
  assert.equal(ws.platformWeek(short, 'spotify').gain, null);
  assert.equal(ws.platformWeek(short, 'spotify').noGainReason, 'too-recent');
});

test('apple + applemusic for one release are ONE platform (one lane, one lifetime, one gain)', () => {
  const OWNER = '5f3a3d00-8a01-4a8b-8841-0f8f56f6d234';
  const [older, newer] = [DELIA_APPLE_ANCIENT_BELL.slice(0, 2), DELIA_APPLE_ANCIENT_BELL.slice(2)];
  // Two provenances, as a caller that kept the raw keys apart would pass them.
  const laneA = ws.lanesFromPoints(ws.normalizeCumulativeStreams(older.map(([d, s]) => pt('apple', d, s, 'passive', AM))), OWNER);
  const laneB = ws.lanesFromPoints(ws.normalizeCumulativeStreams(newer.map(([d, s]) => pt('applemusic', d, s, 'passive', AM))), OWNER);
  assert.equal(laneA[0].platform, 'applemusic', 'lanesFromPoints folds the alias');
  // A legacy lane still labelled 'apple' folds too.
  const legacy = { ...laneA[0], platform: 'apple' };
  const w = ws.weeklyStreamsChange([legacy, ...laneB]);
  assert.equal(w.perPlatform.length, 1);
  const am = w.perPlatform[0];
  assert.equal(am.platform, 'applemusic');
  assert.equal(am.lifetime, 575, 'never 574 + 575');
  assert.deepEqual([am.gain, am.fromDate, am.toDate, am.spanDays], [1, '2026-09-19', '2026-10-04', 15]);
  assert.deepEqual(am.tracks, { read: 1, fresh: 1, measured: 1, total: 1 });
});

test('youtube (video) and youtubemusic stay separate; a stale platform is flagged, never folded in', () => {
  const w = ws.weeklyStreamsChange(coolerLanes());
  const yt = ws.platformWeek(w, 'youtube');
  const ytm = ws.platformWeek(w, 'youtubemusic');
  assert.equal(yt.lifetime, 3800);
  assert.equal(ytm.lifetime, 5900);
  assert.equal(yt.stale, true);
  assert.equal(ytm.stale, false);
  assert.deepEqual(w.notCaptured, [{ platform: 'youtube', lastCapture: '2026-05-25' }]);
});

test('album with one track missing: "3 of 4 tracks" read, the stale track named and still in lifetime (rule 1), only 2 measured', () => {
  // Back In the Harbor (Live) stops after Sep 20; a 4th member has no reading at all.
  const lanes = deliaSpotifyLanes((id, day) => id !== 'c44a7172-e53d-4d97-88df-10ff6d4bbc35' || day <= '2026-09-20');
  const w = ws.weeklyStreamsChange(lanes, { owners: [...Object.keys(DELIA_SPOTIFY), 'delia-member-without-readings'] });
  const sp = ws.platformWeek(w, 'spotify');
  assert.deepEqual(sp.tracks, { read: 3, fresh: 2, measured: 2, total: 4 });
  assert.equal(sp.lifetime, 1998 + 1873 + 22080, 'its latest reading, however old, is still lifetime');
  assert.equal(sp.lifetimeFrom, '2026-09-20');
  assert.equal(sp.gain, 1 + 3);
  assert.deepEqual(sp.staleLanes, [{ owner: 'c44a7172-e53d-4d97-88df-10ff6d4bbc35', lastCapture: '2026-09-20', value: 22080 }]);
  assert.deepEqual(w.tracks, { withReading: 3, measured: 2, total: 4 });
  assert.deepEqual(w.lifetimeTotal.tracks, { withReading: 3, total: 4 });
});

test("Spotify's own 7-day figure is a labelled cross-check only — never the gain, never the rank", () => {
  const w = ws.weeklyStreamsChange(coolerLanes(), { endDay: '2026-09-26' });
  const sp = ws.platformWeek(w, 'spotify');
  assert.deepEqual(sp.spotifyOwn7d, {
    value: 1201, day: '2026-09-26', fromDay: '2026-09-26', sameDay: true, lanes: 1,
    perLane: [{ owner: null, day: '2026-09-26', value: 1201 }], label: "Spotify's own 7-day figure",
  });
  assert.equal(sp.gain, 70323 - 69263, 'the gain is lifetime minus lifetime (Sep 20 → 26)');
  assert.notEqual(sp.gain, 1201);
  assert.deepEqual([sp.spanDays, sp.perWeek], [6, 1236.7]);
  for (const p of w.perPlatform) if (p.platform !== 'spotify') assert.equal(p.spotifyOwn7d, null);
  // Order follows lifetime, not any 7-day figure.
  const lifetimes = w.perPlatform.map((p) => p.lifetime || 0);
  assert.deepEqual(lifetimes, lifetimes.slice().sort((a, b) => b - a));
});

test('lifetime across services is labelled with its service count and its parts are reachable', () => {
  const w = ws.weeklyStreamsChange(coolerLanes());
  assert.equal(w.lifetimeTotal.services, 6);
  assert.equal(w.lifetimeTotal.value, w.perPlatform.reduce((a, p) => a + p.lifetime, 0));
  assert.deepEqual(w.lifetimeTotal.platforms, w.perPlatform.map((p) => p.platform));
  assert.deepEqual([w.lifetimeTotal.dataThroughFrom, w.lifetimeTotal.dataThroughTo], ['2026-05-25', '2026-10-05']);
});

test('history (grid platform): each platform has its own bucket grid, no row-level gain, spans stated', () => {
  const hist = ws.weeklyGainHistory(coolerLanes(), { grid: 'platform' });
  const b0 = hist.get(0);
  assert.equal(Object.prototype.hasOwnProperty.call(b0, 'gain'), false, 'no cross-platform row gain');
  const by = Object.fromEntries(b0.perPlatform.map((p) => [p.platform, p]));
  assert.deepEqual([by.spotify.windowStart, by.spotify.windowEnd, by.spotify.gain, by.spotify.spanDays], ['2026-09-26', '2026-10-03', 1064, 7]);
  // D14 (fix wave A1): the rounded bucket keeps its window, carries no gain, names the reason.
  assert.deepEqual([by.youtubemusic.windowEnd, by.youtubemusic.gain, by.youtubemusic.perWeek, by.youtubemusic.noGainReason], ['2026-10-05', null, null, 'rounded-counts']);
  assert.deepEqual([by.applemusic.gain, by.applemusic.spanDays, by.applemusic.weeks, by.applemusic.perWeek], [345, 14, 2, 172.5]);
  // On a weekly cadence bucket 0 equals the headline gain per platform.
  const w = ws.weeklyStreamsChange(coolerLanes());
  for (const p of ['spotify', 'applemusic', 'youtubemusic', 'amazon', 'pandora']) {
    assert.equal(by[p].gain, ws.platformWeek(w, p).gain, p);
  }
});

test('empty input: nothing to say, no zeros', () => {
  const w = ws.weeklyStreamsChange([], {});
  assert.deepEqual(w.perPlatform, []);
  assert.equal(w.lifetimeTotal, null);
  assert.equal(w.artistEnd, null);
  assert.equal(ws.weeklyGainHistory([], {}).size, 0);
});

test('a lane first read 4+ days before its newest reading: header and history both measure it (same span), never a join', () => {
  // Paper Lanterns YouTube Music, first two real readings in this fixture slice.
  const lanes = ws.lanesFromPoints([
    pt('youtubemusic', '2026-09-14', 5300, 'api', YTM), pt('youtubemusic', '2026-09-21', 5600, 'api', YTM),
  ].slice(0, 2).map((p, i) => (i === 0 ? { ...p, captured_at: '2026-09-16' } : p)), 'cooler');
  const head = ws.platformWeek(ws.weeklyStreamsChange(lanes), 'youtubemusic');
  const row = ws.weeklyGainHistory(lanes).get(0).perPlatform.find((p) => p.platform === 'youtubemusic');
  // D14 (fix wave A1): YouTube Music rounds its counts, so neither surface states a gain;
  // the measured pair (same 5-day span on both surfaces) is still found, never a join.
  assert.deepEqual([head.gain, head.spanDays, head.perWeek, head.noGainReason], [null, null, null, 'rounded-counts']);
  assert.deepEqual([head.lanes[0].gain, head.lanes[0].spanDays], [300, 5]);
  assert.deepEqual([row.gain, row.spanDays, row.perWeek, row.weeks, row.noGainReason], [null, 5, null, 1, 'rounded-counts']);
  assert.equal(ws.weeklyGainHistory(lanes).get(0).joined.length, 0);
});

// ── rule 4: ONE combined gain + the per-platform breakdown (owner, 2026-10-12:
// "gains should be added and shown as a cumulative 'this is how many streams
// we got' and then also showing us the breakdown per platform") ──

test('combined: Paper Lanterns gain = sum of each platform over its own window, breakdown adds up, stale platform excluded and named', () => {
  const w = ws.weeklyStreamsChange(coolerLanes());
  const c = w.combined;
  // r19-a (D14): YouTube Music rounds its counts, so its +100 is left out.
  assert.equal(c.gain, 1064 + 345 + 22 + 0);
  assert.deepEqual(c.includedPlatforms.slice().sort(), ['amazon', 'applemusic', 'pandora', 'spotify']);
  assert.deepEqual(c.excludedPlatforms, [
    { platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts', dataThrough: '2026-10-05', dataThroughBasis: 'read-day' },
    // YouTube (video) has no data-through rule: its basis is unknown, null (1.9 N2).
    { platform: 'youtube', label: 'YouTube', reason: 'not-read-recently', dataThrough: '2026-05-25', dataThroughBasis: null },
  ]);
  assert.deepEqual(c.coverage, { n: 4, of: 6 }, '"4 of 6 services"');
  assert.deepEqual(c.spanRange, { min: 7, max: 14 }, 'Apple only has a 14-day prior');
  assert.equal(c.everySpanIsWindow, false, 'never "this week" when a span is not 7');
  assert.equal(c.perWeek, 1064 + 172.5 + 22 + 0);
  assert.deepEqual(c.dataThroughRange, { from: '2026-10-03', to: '2026-10-04' });
  assert.deepEqual([c.fromDate, c.toDate], ['2026-09-19', '2026-10-04']);
  // The breakdown is always there and adds up to the headline.
  const inc = c.breakdown.filter((b) => b.included);
  assert.equal(inc.reduce((a, b) => a + b.gain, 0), c.gain);
  assert.deepEqual(inc.map((b) => [b.platform, b.gain, b.spanDays, b.dataThrough]), [
    ['spotify', 1064, 7, '2026-10-03'],
    ['applemusic', 345, 14, '2026-10-03'],
    ['amazon', 22, 7, '2026-10-04'],
    ['pandora', 0, 7, '2026-10-04'],
  ]);
  const yt = c.breakdown.find((b) => b.platform === 'youtube');
  assert.deepEqual([yt.included, yt.gain, yt.excludedReason, yt.lifetime], [false, null, 'not-read-recently', 3800]);
  // Lifetime has the same shape: all-services cumulative + coverage.
  assert.equal(c.lifetime, w.lifetimeTotal);
  assert.equal(c.lifetime.value, 71387 + 10272 + 5900 + 3800 + 1837 + 360);
  assert.deepEqual(c.lifetime.coverage, { n: 6, of: 6 });
});

test('combined: 9-day Spotify span + a platform with no prior reading → "1 of 2 services", span stated, the joiner named', () => {
  const OWNER = '5f3a3d00-8a01-4a8b-8841-0f8f56f6d234';
  const apple = ws.lanesFromPoints(ws.normalizeCumulativeStreams([pt('applemusic', '2026-09-29', 574, 'passive', AM)]), OWNER);
  const w = ws.weeklyStreamsChange([...deliaSpotifyLanes(), ...apple], { endDay: '2026-09-29' });
  const c = w.combined;
  assert.equal(c.gain, 50, 'only Spotify is measured; Apple is never a 0');
  assert.deepEqual(c.includedPlatforms, ['spotify']);
  assert.deepEqual(c.excludedPlatforms.map((x) => [x.platform, x.reason]), [['applemusic', 'first-reading']]);
  assert.deepEqual(c.coverage, { n: 1, of: 2 });
  assert.deepEqual(c.spanRange, { min: 9, max: 9 });
  assert.equal(c.everySpanIsWindow, false);
  assert.equal(c.perWeek, 38.9);
  assert.equal(c.lifetime.value, 1997 + 1871 + 22127 + 574, 'the joiner still counts in lifetime');
  assert.deepEqual(c.lifetime.coverage, { n: 2, of: 2 });
});

test('combined: an all-7-day week may be called "this week"; no measured platform → gain null, never 0', () => {
  const w = ws.weeklyStreamsChange(coolerLanes(), { endDay: '2026-09-20' });
  // As of Sep 20: Spotify Sep 12 → 20 (8 days), Amazon/Pandora Sep 13 → 20 (7).
  assert.equal(w.combined.everySpanIsWindow, false);
  const only7 = ws.weeklyStreamsChange(coolerLanes().filter((l) => ['amazon', 'pandora'].includes(l.platform)));
  assert.equal(only7.combined.everySpanIsWindow, true);
  assert.equal(only7.combined.perWeek, only7.combined.gain);
  assert.equal(only7.combined.gain, 22 + 0);
  const none = ws.weeklyStreamsChange(ws.lanesFromPoints([pt('spotify', '2026-10-04', 22154, 'passive', SP(900))]));
  assert.equal(none.combined.gain, null);
  assert.equal(none.combined.perWeek, null);
  assert.equal(none.combined.spanRange, null);
  assert.deepEqual(none.combined.coverage, { n: 0, of: 1 });
  assert.equal(ws.weeklyStreamsChange([]).combined.gain, null);
});

test("combined: Spotify's own 7-day figure is never part of the sum", () => {
  const w = ws.weeklyStreamsChange(coolerLanes(), { endDay: '2026-09-26' });
  const sp = ws.platformWeek(w, 'spotify');
  assert.equal(sp.spotifyOwn7d.value, 1201);
  const parts = w.combined.breakdown.filter((b) => b.included).reduce((a, b) => a + b.gain, 0);
  assert.equal(w.combined.gain, parts);
  assert.equal(w.combined.breakdown.find((b) => b.platform === 'spotify').gain, 70323 - 69263);
});

test('combined: apple + applemusic counted once in the combined gain and lifetime', () => {
  const OWNER = '5f3a3d00-8a01-4a8b-8841-0f8f56f6d234';
  const laneA = ws.lanesFromPoints(ws.normalizeCumulativeStreams(DELIA_APPLE_ANCIENT_BELL.slice(0, 2).map(([d, s]) => pt('apple', d, s, 'passive', AM))), OWNER);
  const laneB = ws.lanesFromPoints(ws.normalizeCumulativeStreams(DELIA_APPLE_ANCIENT_BELL.slice(2).map(([d, s]) => pt('applemusic', d, s, 'passive', AM))), OWNER);
  const w = ws.weeklyStreamsChange([{ ...laneA[0], platform: 'apple' }, ...laneB]);
  assert.equal(w.combined.gain, 1);
  assert.deepEqual(w.combined.coverage, { n: 1, of: 1 });
  assert.equal(w.combined.lifetime.value, 575);
});

test('combined: album with one track missing reports N of M tracks measured', () => {
  const lanes = deliaSpotifyLanes((id, day) => id !== 'c44a7172-e53d-4d97-88df-10ff6d4bbc35' || day <= '2026-09-20');
  const w = ws.weeklyStreamsChange(lanes, { owners: [...Object.keys(DELIA_SPOTIFY), 'delia-member-without-readings'] });
  assert.deepEqual(w.tracks, { withReading: 3, measured: 2, total: 4 });
  assert.equal(w.combined.gain, 1 + 3);
  assert.deepEqual(w.combined.breakdown[0].tracks, { read: 3, fresh: 2, measured: 2, total: 4 });
});

test('history (grid platform): each bucket carries a combined gain = sum of its per-platform gains, with coverage', () => {
  const b0 = ws.weeklyGainHistory(coolerLanes(), { grid: 'platform' }).get(0);
  const fresh = b0.perPlatform.filter((p) => p.platform !== 'youtube' && p.platform !== 'youtubemusic');
  assert.equal(b0.combined.gain, fresh.reduce((a, p) => a + p.gain, 0));
  assert.equal(b0.combined.gain, 1064 + 345 + 22 + 0, "YouTube video's own bucket 0 is May: excluded, never summed; YouTube Music rounds its counts (r19-a)");
  assert.equal(b0.combined.gain, ws.weeklyStreamsChange(coolerLanes()).combined.gain, 'bucket 0 = the headline on a weekly cadence');
  assert.deepEqual(b0.combined.spanRange, { min: 7, max: 14 });
  assert.deepEqual(b0.combined.coverage, { n: 4, of: 6 });
  assert.deepEqual(b0.combined.excludedPlatforms.map((x) => [x.platform, x.reason]), [['youtubemusic', 'rounded-counts'], ['youtube', 'not-read-recently']]);
});
