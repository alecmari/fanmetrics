'use strict';

// numbers-17 U6 — the report's streaming section, the deck and the menu bar
// print the owner's 2026-10-12 definition: ONE combined figure (each
// service's gain over its own dates, added) with the per-service breakdown
// beside it, the cumulative lifetime the same way, Spotify's own 7-day figure
// only as a labelled cross-check. Lanes are fixture-shaped (round numbers,
// the real cadences: a 9-day Spotify span, a first-reading-only service,
// apple/applemusic keys mixed, an album with an unread track).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WS = require('../electron/v2/read-models/presentation/weekly-streams');
const figures = require('../electron/menubar/figures');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u6-'));
test.after(() => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const lane = (platform, owner, readings, extra = {}) => ({
  id: `${owner}|${platform}`, owner, platform,
  readings: readings.map(([day, value, own7d]) => ({
    day, at: `${day}T12:00:00Z`, value, seg: 0, ...(own7d != null ? { own7d } : {}),
  })),
  ...extra,
});

// Track A: Spotify read Sep 26 then Oct 5 (a 9-day span), Apple Music (key
// "apple") a clean week, YouTube a single first reading.
// Track B: Spotify a clean week; Apple Music under the key "applemusic".
// Track C exists in the album but has no lane at all (an unread track).
const LANES = [
  lane('spotify', 'tA', [['2026-09-26', 1000], ['2026-10-05', 1900]]),
  lane('apple', 'tA', [['2026-09-28', 500], ['2026-10-05', 560]]),
  lane('youtube', 'tA', [['2026-10-05', 300]]),
  lane('spotify', 'tB', [['2026-09-28', 100], ['2026-10-05', 140]]),
  lane('applemusic', 'tB', [['2026-09-28', 50], ['2026-10-05', 70]]),
];
const OWNERS = ['tA', 'tB', 'tC'];

function weekly() { return WS.weeklyStreamsChange(LANES, { windowDays: 7, owners: OWNERS }); }

test('definition · the inputs give 940 + 80 over 7-9 days, YouTube excluded, apple folded', () => {
  const c = weekly().combined;
  assert.equal(c.gain, 940 + 80);
  assert.deepEqual(c.spanRange, { min: 7, max: 9 });
  assert.equal(c.everySpanIsWindow, false);
  assert.deepEqual(c.includedPlatforms.slice().sort(), ['applemusic', 'spotify']);
  assert.deepEqual(c.excludedPlatforms.map((e) => [e.platform, e.reason]), [['youtube', 'first-reading']]);
});

// ── report section ──────────────────────────────────────────────────────────

function stubDiscography(releases, summaryWeekly) {
  const p = require.resolve('../electron/v2/read-models/discography-read-model');
  require.cache[p] = {
    id: p, filename: p, loaded: true,
    exports: { loadDiscography: () => ({ releases, sourceMix: [], summary: [{ weekly: summaryWeekly }] }) },
  };
}
function momentum(releases, summaryWeekly) {
  stubDiscography(releases, summaryWeekly);
  const { serializeCatalogMomentum } = require('../electron/v2/report/sections/streaming');
  const entry = { id: 'streaming.catalog-momentum', group: 'streaming', arc: 'x', label: 'Catalog momentum', unit: 'release' };
  return serializeCatalogMomentum(entry, {
    accountId: 'a', params: { windowDays: 7 }, window: { days: 7, start: '2026-09-29', end: '2026-10-05' }, captureClock: '2026-10-05',
  });
}

test('section · releases rank by combined gain, never by weekAbs (Spotify-only) or lifetime', () => {
  const w = weekly();
  const small = WS.weeklyStreamsChange([lane('spotify', 'r2', [['2026-09-28', 5000], ['2026-10-05', 5100]])], { windowDays: 7 });
  const sec = momentum([
    { id: 'r2', title: 'Smaller Mover', weekAbs: 99999, total: 9e6, weekly: small, platformTotals: [] },
    { id: 'r1', title: 'Bigger Mover', weekAbs: 1, total: 10, weekly: w, platformTotals: [] },
  ], w);
  assert.equal(sec.status, 'ok');
  const bars = sec.blocks.find((b) => b.kind === 'ranked-bars');
  assert.deepEqual(bars.data.map((r) => r.title), ['Bigger Mover', 'Smaller Mover']);
  assert.deepEqual(bars.data.map((r) => r.combinedGain), [1020, 100]);
  assert.equal(sec.headline.figure, 1020);
  assert.equal(sec.headline.unit, 'streams gained');
  assert.match(sec.headline.sentence, /^Bigger Mover gained the most streams of any release: \+1,020 streams across 2 of 3 services, over 7–9 days/);
  assert.doesNotMatch(sec.headline.sentence, /this week/i);
  assert.notEqual(sec.headline.orientation, true);
});

test('section · the breakdown always travels with the combined figure', () => {
  const w = weekly();
  const sec = momentum([{ id: 'r1', title: 'Bigger Mover', weekly: w, platformTotals: [] }], w);
  const blocks = sec.blocks.filter((b) => b.kind === 'streams-combined');
  assert.equal(blocks.length, 2, 'catalog + leading release');
  const d = blocks[0].data;
  assert.equal(d.gain, 1020);
  assert.match(d.gainLine, /^\+1,020 streams across 2 of 3 services, over 7–9 days/);
  assert.match(d.gainLine, /of 3 tracks/, 'album with an unread track says N of M tracks');
  const byKey = Object.fromEntries(d.services.map((s) => [s.platform, s]));
  assert.deepEqual([byKey.spotify.gain, byKey.spotify.spanMinDays, byKey.spotify.spanMaxDays, byKey.spotify.dataThrough], [940, 7, 9, '2026-10-05']);
  assert.ok(Math.abs(byKey.spotify.perWeek - (900 * 7 / 9 + 40)) < 0.2, 'a 9-day span also carries its per-7-day rate');
  assert.deepEqual([byKey.applemusic.gain, byKey.applemusic.spanDays], [80, 7]);
  assert.equal(byKey.youtube.gain, null, 'no prior reading: no gain, never 0');
  assert.equal(byKey.youtube.included, false);
  assert.match(byKey.youtube.excludedWhy, /first reading/);
  assert.equal(byKey.youtube.lifetime, 300, 'still shows its cumulative figure');
  assert.equal(d.lifetime, 1900 + 140 + 560 + 70 + 300);
  assert.match(d.lifetimeLine, /^2,970 streams across 3 services/);
  assert.equal(d.services.filter((s) => s.included).reduce((n, s) => n + s.gain, 0), d.gain, 'the parts add to the headline');
});

test('section · Spotify’s own 7-day figure is a labelled cross-check, never the number', () => {
  const lanes = [
    lane('spotify', 'r1', [['2026-09-28', 1000, 70], ['2026-10-05', 1400, 410]]),
    lane('applemusic', 'r1', [['2026-09-28', 200], ['2026-10-05', 250]]),
  ];
  const w = WS.weeklyStreamsChange(lanes, { windowDays: 7 });
  const sec = momentum([{ id: 'r1', title: 'One', weekly: w, platformTotals: [] }], w);
  const d = sec.blocks.find((b) => b.kind === 'streams-combined').data;
  assert.equal(d.gain, 450, 'lifetime differences, not 410 + anything');
  if (d.spotifyOwn7d) {
    assert.match(d.spotifyOwn7d.label, /Spotify.s own 7-day figure/);
    assert.equal(d.spotifyOwn7d.value, 410);
  }
});

test('section · no release with a prior reading: no leader, no substituted figure', () => {
  const w = WS.weeklyStreamsChange([lane('spotify', 'r1', [['2026-10-05', 900]])], { windowDays: 7 });
  const sec = momentum([{ id: 'r1', title: 'Just Joined', weekly: w, platformTotals: [] }], w);
  assert.equal(sec.headline.figure, null);
  assert.match(sec.headline.sentence, /no release has a measurable change/i);
});

test('section · totals-trends headline is the COMBINED lifetime, apple ≡ applemusic, youtube ≠ youtubemusic', () => {
  const tp = require.resolve('../electron/v2/read-models/trends-read-model');
  const dp = require.resolve('../electron/v2/read-models/discography-read-model');
  require.cache[tp] = { id: tp, filename: tp, loaded: true, exports: { loadTrends: () => ({ platforms: [], rangeStart: null, rangeEnd: null, snapshotCount: 3 }) } };
  const pt = (d, v) => ({ date: d, value: v });
  require.cache[dp] = {
    id: dp, filename: dp, loaded: true,
    exports: {
      loadStreamsByService: () => ({
        platforms: [
          { platformKey: 'spotify', label: 'Spotify', currentValue: 1000, points: [pt('2026-10-05', 1000)] },
          { platformKey: 'apple', label: 'Apple Music', currentValue: 400, points: [pt('2026-10-04', 400)] },
          { platformKey: 'applemusic', label: 'Apple Music', currentValue: 380, points: [pt('2026-09-20', 380)] },
          { platformKey: 'youtube', label: 'YouTube', currentValue: 50, points: [pt('2026-05-25', 50)] },
          { platformKey: 'youtubemusic', label: 'YouTube Music', currentValue: 30, points: [pt('2026-10-03', 30)] },
        ],
      }),
    },
  };
  const { serializeTotalsTrends } = require('../electron/v2/report/sections/streaming');
  const sec = serializeTotalsTrends({ id: 'streaming.totals-trends', group: 'streaming', arc: 'x', label: 'T', unit: 'x' },
    { accountId: 'a', params: {}, window: { days: 0 } });
  assert.equal(sec.headline.figure, 1000 + 400 + 50 + 30, 'Apple counted once (its newer reading); YouTube and YouTube Music both counted');
  assert.equal(sec.headline.basis, 'lifetime');
  assert.match(sec.headline.sentence, /^≈\s?1,480 streams across 4 services, through Oct 3–5 \(YouTube through May 25\)/);
  const b = sec.blocks.find((x) => x.kind === 'streams-combined');
  assert.deepEqual(b.data.services.map((s) => s.platform), ['spotify', 'applemusic', 'youtube', 'youtubemusic']);
  assert.ok(b.data.services.every((s) => s.dataThrough), 'every service carries its data-through day');
});

// ── deck ────────────────────────────────────────────────────────────────────

function deckDoc() {
  const w = weekly();
  const small = WS.weeklyStreamsChange([lane('spotify', 'r2', [['2026-09-28', 5000], ['2026-10-05', 5100]])], { windowDays: 7 });
  const sec = momentum([
    { id: 'r2', title: 'Smaller Mover', weekAbs: 99999, weekly: small, platformTotals: [] },
    { id: 'r1', title: 'Bigger Mover', weekAbs: 1, weekly: w, platformTotals: [{ platformKey: 'spotify' }] },
  ], w);
  return { sections: [sec] };
}

test('deck · streaming slide leads with the combined total, lifetime and a dated per-service breakdown', () => {
  const D = require('../electron/v2/report/deck');
  const s = D.slideStreaming(deckDoc());
  assert.equal(s.kind, 'streaming-platforms');
  assert.equal(s.combined.figure, 1020);
  assert.equal(s.combined.valueText, '+1,020');
  assert.match(s.combined.line, /across 2 of 3 services, over 7–9 days/);
  assert.equal(s.combined.spanText, 'over 7–9 days');
  assert.match(s.lifetime.line, /^2,970 streams across 3 services/);
  const by = Object.fromEntries(s.rows.map((r) => [r.platform, r]));
  assert.equal(by.spotify.valueText, '+940');
  assert.equal(by.spotify.spanText, 'over 7–9 days', 'two tracks on one service span 7 and 9 days');
  assert.match(by.spotify.perWeekText, /^≈\s\+740 per 7 days$/);
  assert.equal(by.spotify.throughText, 'through Oct 5');
  assert.equal(by.spotify.lifetimeText, '2,040');
  assert.equal(by.applemusic.spanText, '7 days');
  assert.equal(by.applemusic.perWeekText, null, 'a 7-day span needs no rate');
  assert.equal(by.youtube.valueText, '—');
  assert.equal(by.youtube.statusText, 'First reading; no comparison yet');
  assert.equal(s.rows.filter((r) => r.platform === 'apple').length, 0, 'apple and applemusic are one row');
});

test('deck · combined top songs rank by combined gain, with each song’s breakdown; per-service slides keep their own gains', () => {
  const D = require('../electron/v2/report/deck');
  const doc = deckDoc();
  const all = D.slidesTopSongs(doc);
  assert.equal(all[0].key, 'top-songs');
  assert.equal(all[0].mode, 'combined');
  assert.deepEqual(all[0].rows.map((r) => [r.title, r.value]), [['Bigger Mover', 1020], ['Smaller Mover', 100]]);
  assert.match(all[0].rows[0].basisText, /across 2 of 3 services, over 7–9 days/);
  assert.deepEqual(all[0].rows[0].breakdown.map((b) => [b.platform, b.valueText]), [['spotify', '+940'], ['applemusic', '+80']]);
  assert.deepEqual(all.slice(1).map((s) => s.key), ['top-songs-spotify', 'top-songs-applemusic']);
  assert.deepEqual(all[1].rows.map((r) => [r.title, r.valueText]), [['Bigger Mover', '+940'], ['Smaller Mover', '+100']]);
  assert.doesNotMatch(JSON.stringify(all), /spotify.s own 7-day/i, 'the cross-check is never a rank key or a row');
});

// ── menu bar ────────────────────────────────────────────────────────────────

test('menu bar · services are the breakdown (apple folded, own window each) and combinedWeek is the headline', () => {
  const out = figures.serviceWeeks(LANES);
  assert.deepEqual(out.map((s) => s.platform).sort(), ['applemusic', 'spotify']);
  const sp = out.find((s) => s.platform === 'spotify');
  assert.deepEqual([sp.abs, sp.days, sp.fromDate, sp.toDate, sp.lifetime, sp.dataThrough], [940, 9, '2026-09-26', '2026-10-05', 2040, '2026-10-05']);
  assert.equal(out.find((s) => s.platform === 'applemusic').abs, 80);
  assert.ok(!out.some((s) => s.platform === 'youtube'), 'a first reading is absent, not +0');
  const c = out.combined;
  assert.equal(c.gain, 1020);
  assert.equal(c.gainText, '+1,020');
  assert.match(c.gainLine, /^\+1,020 streams across 2 of 3 services, over 7–9 days/);
  assert.match(c.lifetimeLine, /^2,970 streams across 3 services/);
  assert.equal(c.services.filter((x) => x.included).reduce((n, x) => n + x.gain, 0), c.gain);
  assert.deepEqual(c.excluded.map((e) => e.platform), ['youtube']);
  assert.equal(figures.combinedWeek([]), null);
});

// ── the real fixture ────────────────────────────────────────────────────────

const { CLONE_FIXTURE } = require('./_clone-fixture.cjs');
const HAVE = fs.existsSync(CLONE_FIXTURE);
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

test('fixture · Elias Thorne’s deck: the combined streams figure equals the sum of its printed rows', { skip: HAVE ? false : 'fixture absent' }, () => {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
    exports: { app: { getPath: () => TEST_BASE } },
  };
  for (const m of ['../electron/v2/read-models/discography-read-model', '../electron/v2/read-models/trends-read-model']) {
    delete require.cache[require.resolve(m)];
  }
  const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
  const { composeReport } = require('../electron/v2/report/compose');
  const { REPORT_PRESETS } = require('../electron/v2/report/presets');
  const copy = path.join(TEST_BASE, 'fx.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { src.close(); }
  closeDatabase();
  bootstrap(copy);
  const weeklyPreset = REPORT_PRESETS.find((p) => p.id === 'weekly');
  const doc = composeReport({ accountId: MAX, sections: weeklyPreset.sections.map((sectionId) => ({ sectionId, params: {} })), window: { days: 7 }, preset: 'weekly' });
  closeDatabase();
  const slide = doc.deck && doc.deck.slides.find((s) => s.kind === 'stream-total' || s.kind === 'streaming-platforms');
  assert.ok(slide, 'the deck has a streaming slide');
  const included = (slide.rows || slide.segments).filter((r) => r.included);
  assert.ok(included.length >= 2, 'several services measured');
  assert.equal(slide.combined.figure, included.reduce((n, r) => n + r.gain, 0));
  assert.ok(included.every((r) => r.spanText && (r.throughText || r.through)), 'every printed gain states its span and data-through date');
  assert.match(slide.combined.line || slide.coverage.text, /(across \d+( of \d+)? services|\d+ of \d+ services|All \d+ services?)/);
  // Same number on the Reports gain block (catalog) as on the deck hero.
  const catalog = doc.sections.flatMap((x) => x.blocks || []).find((b) => b.kind === 'streams-combined' && b.data && b.data.mode !== 'lifetime');
  if (catalog) assert.equal(catalog.data.gain, slide.combined.figure, 'deck hero and Reports block agree');
  if (slide.combined.spanText && /over/.test(slide.combined.spanText) && slide.combined.spanText.includes('–')) {
    assert.doesNotMatch(slide.combined.line || (slide.hero && slide.hero.label) || '', /this week/);
  }
});

// ── menu bar format: the combined line leads ────────────────────────────────

test('menu bar format · streamLines starts with the combined line, then each service', () => {
  const fmt = require('../electron/menubar/format');
  const services = figures.serviceWeeks(LANES);
  const lines = fmt.streamLines(services);
  assert.match(lines[0], /^\+1,020 streams across 2 of 3 services, over 7–9 days/);
  assert.equal(lines.length, 1 + services.length);
  assert.match(lines[1], /streams · /);
  assert.doesNotMatch(lines[0], /this week/);
  assert.match(fmt.headlineTooltip({ artistName: 'X', services }), /^X · \+1,020 streams across 2 of 3 services/);
  assert.deepEqual(fmt.streamLines([]), []);
});

test('menu bar format · ≈ leads the combined line when YouTube Music (display-rounded) is included', () => {
  const fmt = require('../electron/menubar/format');
  const svc = [];
  Object.defineProperty(svc, 'combined', { value: { gainLine: '+500 streams across 2 services, over 7 days', services: [{ platform: 'spotify', included: true }, { platform: 'youtubemusic', included: true }] } });
  assert.equal(fmt.streamLines(svc)[0], '≈\u2009+500 streams across 2 services, over 7 days');
});

// ── critic r1 repros, as permanent tests ────────────────────────────────────

const YTM_LANES = [
  lane('spotify', 't1', [['2026-09-28', 100], ['2026-10-05', 400]]),
  lane('youtubemusic', 't1', [['2026-09-28', 1000], ['2026-10-05', 1200]]),
];

test('menu bar · from real serviceWeeks output, YouTube Music (rounded counts) prints no weekly figure and adds no ≈', () => {
  const fmt = require('../electron/menubar/format');
  const services = figures.serviceWeeks(YTM_LANES);
  const lines = fmt.streamLines(services);
  // Spotify 400 - 100 = +300; YouTube Music's +200 is not measurable (D14).
  assert.equal(lines[0], '+300 streams across 1 of 2 services, over 7 days');
  assert.ok(lines.every((l) => !/≈/.test(l)), 'no line has a rounded part: ' + lines.join(' | '));
  assert.ok(lines.every((l) => !/YouTube Music/.test(l)), 'no weekly line for YouTube Music: ' + lines.join(' | '));
  assert.ok(lines.every((l) => !/\+200\b/.test(l)), 'its weekly change never prints');
  assert.deepEqual(services.map((s) => s.platform), ['spotify']);
  const tip = fmt.headlineTooltip({ artistName: 'X', services });
  assert.equal(tip, 'X · +300 streams across 1 of 2 services, over 7 days');
  // idempotent on an already-prefixed line
  const pre = [];
  Object.defineProperty(pre, 'combined', { value: { gainLine: '≈ +5 streams across 1 service, over 7 days', services: [{ platform: 'youtubemusic', included: true }] } });
  assert.equal(fmt.streamLines(pre)[0], '≈ +5 streams across 1 service, over 7 days');
});

test('menu bar · Spotify’s own 7-day figure is a separate labelled cross-check line', () => {
  const fmt = require('../electron/menubar/format');
  const svc = [];
  Object.defineProperty(svc, 'combined', { value: { gainLine: '+9 streams across 1 service, over 7 days', services: [], spotifyOwn7d: { value: 1234, day: '2026-10-05' } } });
  const lines = fmt.streamLines(svc);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^Spotify’s own 7-day figure: 1,234 \(through Oct 5\).*cross-check/);
});

function deckWith(weekly, extra = []) {
  const deck = require('../electron/v2/report/deck');
  return deck.slideStreaming({ sections: [{ sectionId: 'streaming.catalog-momentum', status: 'ok', blocks: [{ kind: 'catalog-platform-splits', data: { weekly } }, ...extra] }] });
}

test('deck · YouTube Music prints no weekly figure on the hero or its row; its lifetime and the lifetime total print ≈, never bare', () => {
  const weekly = WS.weeklyStreamsChange(YTM_LANES, { windowDays: 7, owners: ['t1'] });
  const s = deckWith(weekly);
  assert.equal(s.combined.figure, 300, 'Spotify 400 - 100; YouTube Music left out (rounded counts)');
  assert.equal(s.combined.valueText, '+300', 'no rounded part, so no ≈');
  assert.equal(s.combined.figure, s.rows.filter((r) => r.included).reduce((n, r) => n + r.gain, 0), 'included rows sum to the hero');
  const ytm = s.rows.find((r) => r.platform === 'youtubemusic');
  assert.equal(ytm.included, false);
  assert.equal(ytm.gain, null);
  assert.equal(ytm.valueText, '—');
  assert.equal(ytm.statusText, 'Rounded counts; no weekly change');
  assert.equal(ytm.lifetimeText, '≈\u20091,200');
  const sp = s.rows.find((r) => r.platform === 'spotify');
  assert.equal(sp.valueText, '+300');
  assert.equal(sp.lifetimeText, '400');
  assert.equal(s.lifetime.valueText, '≈\u20091,600', 'the lifetime total holds YouTube Music\u2019s rounded figure');
});

test('deck · top-songs ranking: no YouTube Music (rounded counts) ranking by weekly gain; ≈ on a combined gain with a rounded part; all-zero rankings are skipped', () => {
  const deck = require('../electron/v2/report/deck');
  const mk = (gain) => ({ id: 'a', title: 'A', weekly: { combined: { gain, breakdown: [{ platform: 'youtubemusic', included: true, gain }] }, perPlatform: [{ platform: 'youtubemusic', gain }] } });
  const doc = (g1, g2) => ({ sections: [{ sectionId: 'streaming.catalog-momentum', status: 'ok', blocks: [{ kind: 'table', data: [mk(g1), { ...mk(g2), id: 'b', title: 'B' }] }] }] });
  const one = deck.slideTopSongs(doc(200, 100), 'youtubemusic');
  assert.ok(one.skip, 'a rounded service has no weekly ranking');
  assert.match(one.skip, /rounds its counts/);
  assert.equal(one.rows, undefined);
  assert.match(deck.slideTopSongs(doc(200, 100), null).rows[0].valueText, /^≈\s\+200$/);
  assert.deepEqual(deck.slidesTopSongs(doc(200, 100)).map((x) => x.key), ['top-songs'], 'no YouTube Music top-songs slide');
  assert.ok(deck.slideTopSongs(doc(0, 0), null).skip);
  // The all-zero single-service guard, on a service that does not round its
  // counts (a YouTube Music request is skipped for that reason above).
  const mkS = (gain) => ({ id: 'a', title: 'A', weekly: { combined: { gain, breakdown: [{ platform: 'spotify', included: true, gain }] }, perPlatform: [{ platform: 'spotify', gain }] } });
  const docS = (g1, g2) => ({ sections: [{ sectionId: 'streaming.catalog-momentum', status: 'ok', blocks: [{ kind: 'table', data: [mkS(g1), { ...mkS(g2), id: 'b', title: 'B' }] }] }] });
  const zero = deck.slideTopSongs(docS(0, 0), 'spotify');
  assert.ok(zero.skip, 'an all-zero single-service ranking is skipped');
  assert.match(zero.skip, /no song gained streams on Spotify/);
  assert.equal(deck.slideTopSongs(docS(200, 100), 'spotify').rows[0].valueText, '+200', 'the same doc with gains ranks (the skip is the all-zero rule)');
});

test('report block · streams-combined prints Oct 4 style dates and the house number class', async () => {
  const { renderBlock } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'report', 'blocks.js'));
  const html = renderBlock({ kind: 'streams-combined', data: { mode: 'gain', gain: 10, services: [
    { platform: 'spotify', label: 'Spotify', gain: 10, included: true, spanMinDays: 7, spanMaxDays: 7, fromDate: '2026-09-28', toDate: '2026-10-05', lifetime: 99, dataThrough: '2026-10-05' },
  ] } });
  assert.match(html, /Sep 28 → Oct 5/);
  assert.doesNotMatch(html, /2026-\d\d-\d\d/);
  assert.match(html, /class="num"/);
});

// ── critic r2 repros, as permanent tests ────────────────────────────────────

function menuItemsFor(services) {
  const { createMenuBar } = require('../electron/menubar');
  const { saveNotified, notifiedPath } = require('../electron/menubar/notified-store');
  const trays = [];
  class Tray {
    constructor() { trays.push(this); }
    setTitle(t) { this.title = t; }
    setToolTip(t) { this.tip = t; }
    setContextMenu(m) { this.menu = m; }
    destroy() {}
  }
  class Notification { static isSupported() { return false; } on() {} show() {} }
  const dir = path.join(TEST_BASE, 'mb-' + trays.length + Math.random().toString(36).slice(2));
  fs.mkdirSync(dir, { recursive: true });
  saveNotified(notifiedPath(dir), new Set(), (p, d) => fs.writeFileSync(p, d));
  const win = {
    isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {},
    webContents: { executeJavaScript: async () => null, send() {}, isLoading: () => false, once() {} },
  };
  const bar = createMenuBar({
    electron: {
      Tray, Notification,
      Menu: { buildFromTemplate: (t) => ({ items: t }) },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, setTemplateImage() {} }) },
      app: { on() {}, removeListener() {}, focus() {}, quit() {} },
      BrowserWindow: { getFocusedWindow: () => null },
    },
    getMainWindow: () => win,
    openWindow: () => win,
    userDataDir: dir,
    loadSettings: () => ({ notificationsEnabled: false }),
    writer: (p, d) => fs.writeFileSync(p, d),
    log: { info() {}, warn() {}, debug() {} },
    timers: { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 2, clearInterval() {} },
    readers: {
      listArtists: () => [{ id: 'a', name: 'Test Artist' }],
      headline: () => ({ services, followerCards: [] }),
      loadFindings: () => ({ read: true, findings: [] }),
      signature: () => 'sig',
      captureQueue: () => null,
    },
  });
  return bar.refresh('test').then(() => trays[0].menu.items.map((i) => i.label).filter(Boolean));
}

test('menu bar · the VISIBLE menu shows the combined line first, then each service (index.js)', async () => {
  const services = figures.serviceWeeks(LANES);
  const labels = await menuItemsFor(services);
  const i = labels.findIndex((l) => /streams across/.test(l));
  assert.ok(i === 1, 'combined line directly under the artist row: ' + labels.join(' | '));
  assert.match(labels[1], /^ {3}\+1,020 streams across 2 of 3 services, over 7–9 days/);
  assert.match(labels[2], /^ {3}.* streams · /);
});

test('report block · lifetime mode does not repeat the headline sentence', async () => {
  const { renderBlock } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'report', 'blocks.js'));
  const html = renderBlock({ kind: 'streams-combined', data: { mode: 'lifetime', lifetime: 100, lifetimeLine: '100 streams across 2 services, through Oct 5', services: [
    { platform: 'spotify', label: 'Spotify', lifetime: 60, dataThrough: '2026-10-05' },
    { platform: 'youtube', label: 'YouTube', lifetime: null, dataThrough: null, excludedWhy: 'no lifetime reading' },
  ] } });
  assert.doesNotMatch(html, /100 streams across 2 services/);
  assert.match(html, /Oct 5/, 'Through column keeps the date');
  assert.doesNotMatch(html, /2026-\d\d-\d\d/);
  assert.match(html, /no lifetime reading/);
});

test('report block · Spotify cross-check note prints a house date', async () => {
  const { renderBlock } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'report', 'blocks.js'));
  const html = renderBlock({ kind: 'streams-combined', data: { mode: 'gain', gain: 10, spotifyOwn7d: { value: 321, day: '2026-10-05' }, services: [
    { platform: 'spotify', label: 'Spotify', gain: 10, included: true, spanMinDays: 7, spanMaxDays: 7, fromDate: '2026-09-28', toDate: '2026-10-05', lifetime: 99, dataThrough: '2026-10-05' },
  ] } });
  assert.match(html, /Spotify’s own 7-day figure: 321, through Oct 5/);
  assert.match(html, /not part of the combined figure/);
});

test('one ≈ spelling: menu bar, deck and registry all use ≈ + thin space', () => {
  const fmt = require('../electron/menubar/format');
  const deck = require('../electron/v2/report/deck');
  const svc = [];
  Object.defineProperty(svc, 'combined', { value: { gainLine: '+5 streams across 1 service, over 7 days', services: [{ platform: 'youtubemusic', included: true }] } });
  assert.ok(fmt.streamLines(svc)[0].startsWith('≈ '));
  const mk = (g) => ({ id: 'a', title: 'A', weekly: { combined: { gain: g, breakdown: [{ platform: 'youtubemusic', included: true, gain: g }] }, perPlatform: [{ platform: 'youtubemusic', gain: g }] } });
  const doc = { sections: [{ sectionId: 'streaming.catalog-momentum', status: 'ok', blocks: [{ kind: 'table', data: [mk(200)] }] }] };
  assert.ok(deck.slideTopSongs(doc, null).rows[0].valueText.startsWith('≈ '));
});

test('menu bar · a partly read service says "N of M tracks"', () => {
  const fmt = require('../electron/menubar/format');
  const line = fmt.streamLine({ platform: 'spotify', abs: 40, fromDate: '2026-09-28', toDate: '2026-10-05', days: 7, tracks: { read: 3, measured: 3, total: 4 } });
  assert.match(line, /3 of 4 tracks/);
  assert.doesNotMatch(fmt.streamLine({ platform: 'spotify', abs: 40, fromDate: '2026-09-28', toDate: '2026-10-05', days: 7, tracks: { measured: 4, total: 4 } }), /tracks/);
});
