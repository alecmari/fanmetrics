'use strict';

// numbers-17 F-U4 (music renderer): YouTube Music is rounded (≈) and a scrape
// day ("read Oct 8"); lagging tracks are named; the Gained column is headed
// with its span; the card delta states its span; scraped sources are
// "From capture". Data is fixture-shaped and runs through the REAL read model,
// the detail adapter and the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-fu4-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
let _counter = 0;
function freshDb() { closeDatabase(); _counter++; bootstrap(path.join(TEST_BASE, `fu4-${_counter}.sqlite`)); return getDb(); }
process.on('exit', () => { try { closeDatabase(); } catch (_) {} try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

const NOW = '2026-10-12T00:00:00.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const COOLER = 'fu4-cooler';
const M1 = 'fu4-m1'; const M2 = 'fu4-m2'; const M3 = 'fu4-m3';

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(MAX, 'Elias Thorne', NOW, NOW);
}
function seedRelease(db, id, title, date) {
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)`).run(id, MAX, title, date, `title:${id}`, NOW, NOW);
}
function seedPoint(db, id, pk, day, streams, payload = {}) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'api', ?)`).run(id, pk, `${day}T12:00:00.000Z`, streams, JSON.stringify(payload));
}
function seedCoolerWithYtm(db) {
  seedRelease(db, COOLER, 'Paper Lanterns', '2025-03-07');
  seedPoint(db, COOLER, 'spotify', '2026-09-24', 100000);
  seedPoint(db, COOLER, 'spotify', '2026-10-03', 101324);       // 9-day span
  seedPoint(db, COOLER, 'apple', '2026-09-26', 9800);
  seedPoint(db, COOLER, 'applemusic', '2026-10-03', 9927);      // apple + applemusic mix
  seedPoint(db, COOLER, 'amazon', '2026-10-04', 450);           // no prior reading
  seedPoint(db, COOLER, 'youtubemusic', '2026-10-01', 4200);
  seedPoint(db, COOLER, 'youtubemusic', '2026-10-08', 4300);    // rounded, scrape day
}
async function detailVm(raw) {
  globalThis.window = { api: { v2: { discography: { releaseDetail: async () => raw } } } };
  const { loadReleaseDetailVM } = await import(url('adapters/discography-adapter.js'));
  return loadReleaseDetailVM('acct', raw.id);
}
const ctx = () => ({ activeArtistId: 'a', artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-10-12', releases: [], report: null, syncPlatforms: [] } });

test('F-U4 release page: YouTube Music has no weekly cell or weekly sum; its lifetime and the lifetime sum carry ≈; scrape days read "read"', async () => {
  const db = freshDb(); seedAccount(db); seedCoolerWithYtm(db);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { buildCombined } = await import(url('screens/music/release/page-model.js'));
  const c = buildCombined(vm);
  // Rounded counts (D14): YouTube Music is left out of the weekly gain, so the
  // gain is the exact sum Spotify 1,324 + Apple Music 127 and carries no ≈.
  assert.equal(c.gain, 1324 + 127);
  assert.equal(c.gain, c.rows.filter((r) => r.included).reduce((a, r) => a + r.gain, 0), 'included rows sum to the headline');
  assert.equal(c.gainApprox, false, 'the combined gain has no rounded part');
  assert.equal(c.headline, '+1,451 streams');
  // The lifetime still holds YouTube Music's rounded 4,300: ≈.
  assert.equal(c.lifetime, 101324 + 9927 + 450 + 4300);
  assert.equal(c.lifeApprox, true);
  assert.equal(c.lifetimeText, '≈\u2009116,001');
  const ytm = c.rows.find((r) => r.key === 'youtubemusic');
  assert.equal(ytm.rounded, true, 'its lifetime is a rounded figure');
  assert.equal(ytm.scrapeDay, true);
  assert.equal(ytm.included, false);
  assert.equal(ytm.gain, null);
  assert.equal(ytm.why, 'counts are rounded, so a weekly change is not measurable');
  assert.equal(c.rows.find((r) => r.key === 'spotify').rounded, false);
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  // 1.9 Plan D Releases, Task 8: the per-service rows are their own card (a kit
  // table); the gain card and that table are read together here.
  const svcAt = html.indexOf('id="rp-services"');
  const hero = html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week')) + html.slice(svcAt, html.indexOf('</table>', svcAt));
  assert.doesNotMatch(hero, /\+100\b/, 'no YouTube Music weekly figure, bare or with ≈');
  // R1b Task 3: the cell is a number-menu host; with source facts its figure is
  // drawn inside the source trigger, so the ≈ figure is read from the host.
  assert.match(hero, /data-num="release:[^"]*:youtubemusic:total" data-num-value="≈\s[\d,]+"/, 'YouTube Music total cell');
  assert.match(hero, />≈\s4,300</, 'YouTube Music lifetime cell carries ≈');
  assert.doesNotMatch(hero, /(?<!≈\s)4,300/, 'YouTube Music lifetime never bare');
  assert.match(hero, /read Oct 8/, 'a scrape-day service reads "read <day>"');
  assert.doesNotMatch(hero, /Spotify[^≈]{0,40}≈ \+1,324/, 'Spotify is not approximate');
  assert.equal(c.rows.filter((r) => /apple/i.test(r.key)).length, 1, 'apple/applemusic is one row');
  // Plan A fix wave A2: the WHOLE page, the "Against a usual week" lanes panel
  // included: no YouTube Music weekly change (4,200 -> 4,300 is +100), bare or
  // with ≈; its lane names the reason instead.
  assert.doesNotMatch(html, /(?<![\d,])\+100(?![\d,])/, 'no YouTube Music weekly figure anywhere on the page');
  assert.doesNotMatch(html, /≈[\s ]?\+?100(?![\d,])/, 'not with ≈ either');
  const lanes = html.slice(html.indexOf('id="rp-lanes"'));
  assert.ok(html.includes('id="rp-lanes"'), 'the lanes panel is drawn');
  const ytmLane = (lanes.match(/<tr class="rp-lane[^"]*" title="YouTube Music:[^"]*">[\s\S]*?<\/tr>/) || [])[0];
  assert.ok(ytmLane, 'YouTube Music has its lane row');
  assert.match(ytmLane, /YouTube Music rounds its counts, so a weekly change is not measurable/);
  assert.doesNotMatch(ytmLane, /rp-diff/, 'no signed change on its lane');
  closeDatabase();
});

test('F-U4 album tracks: the Gained column is headed with the span and a missing track is counted', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, M1, 'The Daydreamer', '2025-10-01');
  seedRelease(db, M2, 'Amber Signal', '2025-10-01');
  seedRelease(db, M3, 'Pantomime', '2025-10-01');
  seedPoint(db, M1, 'spotify', '2026-09-24', 40000);
  seedPoint(db, M1, 'spotify', '2026-10-03', 40700);   // 9 days
  seedPoint(db, M2, 'spotify', '2026-09-26', 20000);
  seedPoint(db, M2, 'spotify', '2026-10-03', 20008);   // 7 days
  const g = createReleaseGroup({ accountId: MAX, title: 'The Daydreamer', releaseType: 'album', memberReleaseIds: [M1, M2, M3] });
  const vm = await detailVm(loadReleaseDetail(MAX, g.id || g.releaseId || g));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  // 1.9 Plan D Releases, Task 8: the Tracks list is a kit table; its Gained header carries the span.
  assert.match(html, /<span class="kit-table__lbl">Gained over 7–9 days<\/span>/);
  assert.match(html, /2 of 3 tracks have a reading/);
  closeDatabase();
});

test('F-U4 report model: lagging tracks, rounded sums, scrape days and the catalog minimum day', async () => {
  const rm = await import(url('screens/music/catalog/report-model.js'));
  const svc = (platform, label, o = {}) => ({ platform, label, lifetime: 1000, dataThrough: '2026-10-08', lifetimeFrom: '2026-10-08', gain: 100, spanDays: 7, spanMinDays: 7, spanMaxDays: 7, perWeek: 100, included: true, tracks: { read: 1, measured: 1, total: 1 }, ...o });
  const rel = {
    combinedGain: { gain: 300, coverage: { n: 3, of: 3 }, spanRange: { min: 7, max: 9 }, everySpanIsWindow: false, perWeek: 300, includedPlatforms: ['spotify', 'applemusic', 'youtubemusic'] },
    combinedLifetime: { value: 3000, coverage: { n: 3, of: 3 }, dataThroughFrom: '2026-10-08', dataThroughTo: '2026-10-08', dataThroughByPlatform: [] },
    lifetimeByPlatform: [
      svc('spotify', 'Spotify', { spanDays: 9, spanMinDays: 9, spanMaxDays: 9 }),
      svc('applemusic', 'Apple Music'),
      svc('youtubemusic', 'YouTube Music', { lifetimeFrom: '2026-09-28' }),
    ],
  };
  const f = rm.streamsFacts(rel);
  const t = rm.factsText(f);
  // Plan D Releases Task 1 (D14): a rounded service is never in the weekly
  // gain, even when an older writer sent it counted. The sum drops to the two
  // other services and is no longer approximate; the lifetime keeps its ≈.
  assert.equal(f.gainApprox, false);
  assert.equal(f.gain, 200);
  assert.equal(t.gain, '+200');
  assert.match(t.lifetime, /^≈ /);
  const yt = f.platforms.find((p) => p.platform === 'youtubemusic');
  assert.equal(yt.rounded, true);
  assert.equal(f.platforms.find((p) => p.platform === 'spotify').rounded, false);
  const chips = rm.breakdownChips(f);
  const ytChip = chips.find((c) => c.platform === 'youtubemusic');
  assert.equal(ytChip.value, null, 'no weekly figure for the rounded service');
  assert.equal(ytChip.reason, 'rounded counts');
  assert.match(ytChip.title, /^YouTube Music: no gain yet, rounded counts\. ≈/);
  assert.ok(!/^≈/.test(chips.find((c) => c.platform === 'spotify').value));
  // One service: scrape day reads "read", and the lagging tracks are named.
  const one = rm.factsText(rm.factsFor(f, 'youtubemusic'));
  assert.equal(one.lifeThrough, 'read Oct 8 (some tracks through Sep 28)');
  assert.equal(rm.factsText(rm.factsFor(f, 'spotify')).lifeThrough, 'through Oct 8');
  // Catalog: carries the minimum day and the same flags.
  const cs = rm.catalogStreams([{ id: 'a', streams: f }, { id: 'b', streams: f }]);
  assert.equal(cs.gainApprox, false);
  assert.equal(cs.lifeApprox, true);
  const ytRow = cs.byService.find((s) => s.platform === 'youtubemusic');
  assert.equal(ytRow.lifetimeFrom, '2026-09-28');
  assert.equal(ytRow.rounded, true);
  assert.equal(ytRow.scrapeDay, true);
  assert.equal(cs.byService.find((s) => s.platform === 'spotify').rounded, false);
  assert.match(cs.lifeLine, /^≈ /, 'the shared lifetime line carries the ≈ too');
  const scoped = rm.catalogStreams([{ id: 'a', streams: f }], 'youtubemusic');
  assert.equal(scoped.lifeSomeFrom, '2026-09-28');
  assert.equal(scoped.lifeScrape, true);
});

test('F-U4 card delta states its span, "this week" only for exactly 7 days', async () => {
  globalThis.window = { api: {} };
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/adapters/discography-adapter.js'), 'utf8');
  assert.ok(!/_WEEK_SPAN_TOLERANCE_DAYS/.test(src), 'the 8-day "this week" tolerance is gone');
  assert.match(src, /if \(days === 7\) return 'this week';/);
  // Owner rule: a known anchor date is printed ("since May 31"); only an unknown one says "the earlier reading".
  assert.match(src, /return `since \$\{md\}`;/);
  assert.match(src, /return 'since the earlier reading'/);
});

test('F-U4 scraped sources are "From capture", never "From API"; the coverage strip uses the registry fold', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/adapters/discography-adapter.js'), 'utf8');
  assert.match(src, /sourceIsCapture\(platformKey, src, label\)\) return 'From capture'/);
  const reg = await import(url('adapters/_shared/platform-registry.js'));
  assert.equal(reg.sourceIsCapture('youtubemusic', 'api'), true);
  assert.equal(reg.sourceIsCapture('soundcloud', 'api'), true);
  assert.equal(reg.sourceIsCapture('spotify', 'api'), false);
  assert.equal(reg.isScrapeDayPlatform('youtubemusic'), true);
  assert.equal(reg.isScrapeDayPlatform('amazon'), false);
  const adapter = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/screens/music/catalog/adapter.js'), 'utf8');
  assert.match(adapter, /baseStreamingPlatform\(platformKey\)/);
  assert.ok(!/k === 'youtubemusic'\) return 'youtube'/.test(adapter), 'YouTube and YouTube Music are not merged any more');
});
