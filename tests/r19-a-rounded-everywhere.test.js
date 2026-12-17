'use strict';

// Plan A fix wave, A11 (rule D14, rounded counts): ONE fixture with a service
// that rounds its counts (YouTube Music), run through every surface that
// prints a weekly streams figure. For each one:
//   (a) no weekly figure for the rounded service, bare or with ≈;
//   (b) its lifetime is present and never bare (always ≈);
//   (d) included rows sum to the headline.
// Surfaces: the weekly streams read model (and its weekly gain history), the
// weekly brief, the release page model and the rendered page, the deck slides
// (streaming, release, top songs), the menu bar figures, the Sheets streams
// rows (row builder only; Sheets is never called).
//
// The fixture's YouTube Music weekly changes are +1,000, +2,000 and +3,000
// and no other figure in it is 1,000, 2,000 or 3,000, so any of those
// figures printed anywhere is a YouTube Music weekly change.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19a-rounded-everywhere-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* not installed */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const DRM = require('../electron/v2/read-models/discography-read-model');
const WS = require('../electron/v2/read-models/presentation/weekly-streams');
const B = require('../electron/v2/read-models/weekly-brief-read-model');
const deck = require('../electron/v2/report/deck');
const deckStreaming = require('../electron/v2/report/deck-streaming');
const figures = require('../electron/menubar/figures');
const fmt = require('../electron/menubar/format');
const sheets = require('../electron/sheets-sync');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
process.on('exit', () => { try { closeDatabase(); } catch (_) {} try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

const NOW = '2026-10-12T15:00:00.000Z';
const END = '2026-10-12';
const ACC = 'r19a-rounded-acc';
const REL = 'r19a-rounded-rel';

// [platform, day, lifetime]. Spotify +500/+700/+800, Apple Music +60,
// YouTube Music +1,000/+2,000/+3,000 (its counts are rounded at the source);
// its last span is 9 days (Oct 3 -> Oct 12), so a per-7-day rate of it
// (2,333.3) would be scaled up from a longer span.
const FIXTURE = [
  ['spotify', '2026-09-21', 10000], ['spotify', '2026-09-28', 10500], ['spotify', '2026-10-05', 11200], ['spotify', '2026-10-12', 12000],
  ['applemusic', '2026-10-05', 300], ['applemusic', '2026-10-12', 360],
  ['youtubemusic', '2026-09-21', 40000], ['youtubemusic', '2026-09-28', 41000], ['youtubemusic', '2026-10-03', 43000], ['youtubemusic', '2026-10-12', 46000],
];
// A YouTube Music weekly figure (a gain or its per-7-day rate), bare or after ≈.
const YTM_WEEKLY = /(?<![\d,.])(?:[123],000|2,333(?:\.\d+)?|2333(?:\.\d+)?|[123]000)(?![\d,])/;
const YTM_LIFE = '46,000';
const LIFE_TOTAL = 12000 + 360 + 46000;

let dbReady = null;
function db() {
  if (dbReady) return dbReady;
  bootstrap(path.join(TEST_BASE, 'r19a.sqlite'));
  const d = getDb();
  d.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(ACC, 'Rounded Artist', NOW, NOW);
  d.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, 'Rounded Song', 'single', '2026-09-14', ?, '{}', ?, ?)`).run(REL, ACC, `title:${REL}`, NOW, NOW);
  for (const [pk, day, n] of FIXTURE) {
    d.prepare(`INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json)
      VALUES (?, ?, ?, ?, ?, 'api', '{}')`).run(REL, ACC, pk, `${day}T12:00:00.000Z`, n);
  }
  dbReady = d;
  return d;
}

// The release's lanes, folded and normalized exactly as the deck and the
// catalog read them.
function lanes() {
  const rows = DRM._aliasMetricPlatformKeys(db().prepare(`SELECT release_id, platform_key, captured_at, streams, source, payload_json
    FROM release_metric_points WHERE release_id = ? ORDER BY captured_at ASC`).all(REL));
  return WS.lanesFromPoints(DRM._normalizeStreams(rows, {}), REL);
}
const weekly = () => WS.weeklyStreamsChange(lanes(), { windowDays: 7, owners: [REL] });

// ≈ (with a space or a thin space, or the HTML entity) before every printed
// copy of the rounded lifetime.
function lifetimeNeverBare(text, label) {
  const s = String(text);
  assert.ok(s.includes(YTM_LIFE), `${label}: the rounded lifetime ${YTM_LIFE} is printed`);
  const bare = s.split(YTM_LIFE).slice(0, -1).filter((before) => !/≈(?:[\s  ]|&thinsp;|&#8201;)?$/.test(before));
  assert.equal(bare.length, 0, `${label}: ${YTM_LIFE} is printed without ≈`);
}
function noYtmWeekly(text, label) {
  const m = YTM_WEEKLY.exec(String(text));
  assert.equal(m, null, `${label}: a YouTube Music weekly figure is printed: …${m ? String(text).slice(Math.max(0, m.index - 80), m.index + 20) : ''}`);
}

test('A11 weekly streams read model: the rounded entry carries no gain at the source; the history too', () => {
  const w = weekly();
  const ytm = w.perPlatform.find((p) => p.platform === 'youtubemusic');
  assert.equal(ytm.gain, null);
  assert.equal(ytm.perWeek, null);
  assert.equal(ytm.noGainReason, 'rounded-counts');
  assert.equal(ytm.lifetime, 46000, 'its lifetime stays');
  assert.equal(ytm.dataThrough, END);
  assert.ok(ytm.tracks && ytm.tracks.read === 1, 'its tracks stay');
  const c = w.combined;
  assert.equal(c.gain, 800 + 60);
  assert.equal(c.gain, c.breakdown.filter((b) => b.included).reduce((a, b) => a + b.gain, 0), 'included rows sum to the headline');
  assert.deepEqual(c.excludedPlatforms.map((x) => [x.platform, x.reason]), [['youtubemusic', 'rounded-counts']]);
  assert.equal(c.lifetime.value, LIFE_TOTAL);
  for (const [b, row] of WS.weeklyGainHistory(lanes(), { windowDays: 7, endDay: END })) {
    const h = row.perPlatform.find((p) => p.platform === 'youtubemusic');
    if (!h) continue;
    assert.equal(h.gain, null, `bucket ${b}: no gain`);
    assert.equal(h.perWeek, null, `bucket ${b}: no per-week rate`);
    assert.equal(h.noGainReason, 'rounded-counts');
    if (row.combined.gain != null) {
      assert.equal(row.combined.gain, row.perPlatform.filter((p) => row.combined.includedPlatforms.includes(p.platform)).reduce((a, p) => a + p.gain, 0));
    }
  }
});

test('A11 weekly brief: no YouTube Music weekly figure; its lifetime carries ≈; the breakdown sums to the headline', () => {
  const b = B.loadWeeklyBrief(db(), { accountId: ACC, now: NOW });
  const rows = (b.ledger || []).filter((r) => r && (r.key === 'streams_total' || String(r.key).startsWith('cumulative:')));
  assert.ok(rows.length, 'the brief has streams rows');
  const text = JSON.stringify(rows);
  noYtmWeekly(text, 'weekly brief');
  const tot = rows.find((r) => r.key === 'streams_total');
  assert.equal(tot.gain.value, 860);
  assert.equal(tot.gain.value, tot.breakdown.filter((x) => x.included).reduce((a, x) => a + x.gain, 0));
  const bk = tot.breakdown.find((x) => x.platform === 'youtubemusic');
  assert.equal(bk.gain, null);
  assert.equal(bk.noGainReason, 'rounded-counts');
  lifetimeNeverBare(bk.lifetimeText, 'weekly brief breakdown');
  const own = rows.find((r) => r.key === 'cumulative:youtubemusic');
  assert.equal(own.gain.value, null);
  lifetimeNeverBare(own.latestText, 'weekly brief YouTube Music row');
});

test('A11 release page: model and whole rendered page print no YouTube Music weekly figure; its lifetime carries ≈', async () => {
  const raw = loadReleaseDetail(ACC, REL);
  globalThis.window = { api: { v2: { discography: { releaseDetail: async () => raw } } } };
  const { loadReleaseDetailVM } = await import(url('adapters/discography-adapter.js'));
  const vm = await loadReleaseDetailVM(ACC, REL);
  const PM = await import(url('screens/music/release/page-model.js'));
  const c = PM.buildCombined(vm);
  assert.equal(c.gain, 860);
  assert.equal(c.gain, c.rows.filter((r) => r.included).reduce((a, r) => a + r.gain, 0));
  const lane = PM.buildLanes(vm).find((l) => l.key === 'youtubemusic');
  assert.ok(lane, 'YouTube Music has a lane');
  assert.equal(lane.change, null, 'its lane has no weekly change');
  assert.equal(lane.status, 'rounded');
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, { activeArtistId: ACC, artistName: 'Rounded Artist', collectRole: 'writer', mediaCache: {}, discography: { today: END, releases: [], report: null, syncPlatforms: [] } });
  noYtmWeekly(html, 'release page');
  lifetimeNeverBare(html, 'release page');
  assert.match(html, /rounds its counts|counts are rounded/i, 'the page names the reason');
});

function streamingDoc() {
  return { sections: [{ sectionId: 'streaming.catalog-momentum', status: 'ok', blocks: [
    { kind: 'catalog-platform-splits', data: { weekly: weekly() } },
    { kind: 'table', data: [{ id: REL, title: 'Rounded Song', weekly: weekly() }] },
  ] }] };
}

test('A11 deck: the streaming, release and top-songs slides print no YouTube Music weekly figure; its lifetime carries ≈', () => {
  const s = deck.slideStreaming(streamingDoc());
  noYtmWeekly(JSON.stringify(s), 'deck streaming slide');
  assert.equal(s.combined.figure, s.rows.filter((r) => r.included).reduce((a, r) => a + r.gain, 0));
  lifetimeNeverBare(s.rows.find((r) => r.platform === 'youtubemusic').lifetimeText, 'deck streaming row');

  const r = deck.slideRelease(db(), { week: { from: '2026-10-06', to: END } }, { accountId: ACC }, {});
  assert.ok(!r.skip, 'the release slide is drawn: ' + r.skip);
  noYtmWeekly(JSON.stringify(r), 'deck release slide');
  const svc = r.services.find((x) => x.platform === 'youtubemusic');
  assert.ok(svc, 'YouTube Music keeps its panel');
  assert.ok(!(svc.bars || []).some((x) => x && x.gain != null), 'no weekly bars for a rounded service');
  assert.equal(svc.lastValueText, null);
  assert.match(svc.lastText, /rounds its counts/);
  lifetimeNeverBare(svc.lastText, 'deck release panel');
  assert.equal(r.combined.gain, r.combined.breakdown.filter((x) => x.included).reduce((a, x) => a + x.gain, 0));

  const top = deck.slidesTopSongs(streamingDoc());
  noYtmWeekly(JSON.stringify(top), 'deck top songs');
  assert.ok(!top.some((x) => x.platform === 'youtubemusic'), 'no YouTube Music ranking');
});

test('A11 deck weekly streams slide: the scaled share never counts a rounded service', () => {
  const s = deckStreaming.buildSpike({ lanes: lanes(), endDay: END });
  noYtmWeekly(JSON.stringify(s), 'deck weekly streams');
  for (const w of s.weeks) assert.ok(w.estShare === 0, `week to ${w.weekEnd}: estShare ${w.estShare} counts YouTube Music`);
});

test('A11 menu bar: no YouTube Music weekly line; the combined line sums its included services', () => {
  const services = figures.serviceWeeks(lanes());
  const lines = fmt.streamLines(services);
  noYtmWeekly(lines.join('\n'), 'menu bar');
  assert.ok(!services.some((x) => x.platform === 'youtubemusic'));
  const c = services.combined;
  assert.equal(c.gain, c.services.filter((x) => x.included).reduce((a, x) => a + x.gain, 0));
  assert.match(c.lifetimeLine, new RegExp('^≈[\\s\\u2009]?' + LIFE_TOTAL.toLocaleString('en-US') + ' streams'), 'the lifetime holds a rounded part: ≈');
});

test('A11 sheets streams rows: "Streams gained" is blank (never 0) for YouTube Music, with the reason', () => {
  const { rows } = sheets.buildStreamsRows(db(), { id: ACC, name: 'Rounded Artist' }, { today: END });
  const H = sheets.STREAMS_HEADER;
  const col = (name) => H.indexOf(name);
  const ytm = rows.filter((r) => r[col('Service key')] === 'youtubemusic');
  assert.equal(ytm.length, 4, 'YouTube Music has its four weeks');
  for (const r of ytm) {
    assert.equal(r[col('Streams gained')], '', `week ending ${r[col('Week ends')]}: Streams gained is blank`);
    assert.equal(r[col('Measured from')], '');
    assert.equal(r[col('Measured to')], '');
    assert.ok(r[col('Why blank')], 'a blank cell always says why');
  }
  // The three weeks with a reading on both sides name the rounded counts; the
  // first week is its first reading (a starting point), named as such.
  for (const end of ['2026-09-28', '2026-10-05', END]) {
    assert.match(ytm.find((r) => r[col('Week ends')] === end)[col('Why blank')], /rounds its counts/, `week ending ${end}`);
  }
  const newest = ytm.find((r) => r[col('Week ends')] === END);
  assert.equal(newest[col('Lifetime streams on this service')], 46000, 'its lifetime stays');
  noYtmWeekly(JSON.stringify(ytm), 'sheets rows');
  const sp = rows.find((r) => r[col('Service key')] === 'spotify' && r[col('Week ends')] === END);
  assert.equal(sp[col('Streams gained')], 800, 'a non-rounded service keeps its gain');
});
