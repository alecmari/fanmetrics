'use strict';

// CRITIC R1 REPRO (numbers-17 U4): the two asserted tests FAIL until fixed.
// numbers-17 U4 — the release page leads with the COMBINED streams (owner
// ruling 2026-10-12): one gained figure = Σ each service over its OWN window,
// the all-services lifetime, and the per-platform breakdown beside them.
// Data is fixture-shaped (Elias Thorne, Paper Lanterns: Spotify read over 9 days,
// Apple under both `apple` and `applemusic`, Amazon read once) and runs through
// the REAL read model, the detail adapter and the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u4c-'));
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
function freshDb() { closeDatabase(); _counter++; bootstrap(path.join(TEST_BASE, `u4-${_counter}.sqlite`)); return getDb(); }
process.on('exit', () => { try { closeDatabase(); } catch (_) {} try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

const NOW = '2026-10-12T00:00:00.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const COOLER = 'u4-cooler';
const M1 = 'u4-m1'; const M2 = 'u4-m2'; const M3 = 'u4-m3';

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
function seedCooler(db) {
  seedRelease(db, COOLER, 'Paper Lanterns', '2025-03-07');
  seedPoint(db, COOLER, 'spotify', '2026-09-15', 98100);
  seedPoint(db, COOLER, 'spotify', '2026-09-24', 100000);
  seedPoint(db, COOLER, 'spotify', '2026-10-03', 101324, { last7dStreams: 880 });
  seedPoint(db, COOLER, 'apple', '2026-09-19', 9700);
  seedPoint(db, COOLER, 'applemusic', '2026-09-26', 9800);
  seedPoint(db, COOLER, 'applemusic', '2026-10-03', 9927);
  seedPoint(db, COOLER, 'amazon', '2026-10-04', 450);
}

// Run the real detail through the real detail adapter (window.api stubbed).
async function detailVm(raw) {
  globalThis.window = { api: { v2: { discography: { releaseDetail: async () => raw } } } };
  const { loadReleaseDetailVM } = await import(url('adapters/discography-adapter.js'));
  return loadReleaseDetailVM('acct', raw.id);
}
const strip0 = (x) => x.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const ctx = () => ({ activeArtistId: 'a', artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-10-12', releases: [], report: null, syncPlatforms: [] } });

test('critic: album, each track Spotify span = 7 days but on different days', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, M1, 'A', '2025-10-01'); seedRelease(db, M2, 'B', '2025-10-01');
  seedPoint(db, M1, 'spotify', '2026-09-24', 1000); seedPoint(db, M1, 'spotify', '2026-10-01', 1100);
  seedPoint(db, M2, 'spotify', '2026-09-26', 2000); seedPoint(db, M2, 'spotify', '2026-10-03', 2200);
  const g = createReleaseGroup({ accountId: MAX, title: 'A', releaseType: 'album', memberReleaseIds: [M1, M2] });
  const vm = await detailVm(loadReleaseDetail(MAX, g.id || g.releaseId || g));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  // 1.9 Plan D Releases, Task 8: the breakdown is the per-service kit table.
  const bd = html.slice(html.indexOf('id="rp-services"'), html.indexOf('</table>', html.indexOf('id="rp-services"')));
  console.log('GAINLINE', vm.combinedGain && require('util').inspect({ gain: vm.combinedGain.gain, span: vm.combinedGain.spanRange, every: vm.combinedGain.everySpanIsWindow }));
  console.log('SPOTROW', JSON.stringify(vm.lifetimeByPlatform.map((p) => ({ p: p.platform, s: p.spanDays, mn: p.spanMinDays, mx: p.spanMaxDays, f: p.fromDate, t: p.toDate }))));
  console.log('BREAKDOWN', bd.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  const tr = html.slice(html.indexOf('rp-tracks'), html.indexOf('</table>', html.indexOf('rp-tracks')));
  assert.doesNotMatch(bd, /9 days/, 'every track span is 7 days; the breakdown must not say 9');
  assert.match(strip0(bd), /7 days/);
  assert.match(strip0(html.slice(html.indexOf('rp-tracks'))), /Gained over 7 days/, 'the track header carries the span; a row repeats it only when it differs');
  console.log('TRACKS', tr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  const hero = html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week'));
  console.log('HERO', hero.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300));
  closeDatabase();
});

test('critic: youtube + youtubemusic separate, 7-day everywhere', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, COOLER, 'C', '2025-03-07');
  seedPoint(db, COOLER, 'youtube', '2026-09-26', 500); seedPoint(db, COOLER, 'youtube', '2026-10-03', 600);
  seedPoint(db, COOLER, 'youtubemusic', '2026-09-26', 50); seedPoint(db, COOLER, 'youtubemusic', '2026-10-03', 70);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  const hero = html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week'));
  console.log('YT', hero.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  const life = html.slice(html.indexOf('rp-col--life'));
  assert.doesNotMatch(strip0(life), /YouTube Music 600/, 'YouTube video must not be labelled YouTube Music');
  console.log('LIFE', life.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 500));
  closeDatabase();
});

test('critic: cooler lanes + all time', async () => {
  const db = freshDb(); seedAccount(db); seedCooler(db);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const text = strip(html);
  const li = html.indexOf('id="rp-lanes"');
  assert.ok(li > 0, 'lanes section renders');
  const lanes = strip(html.slice(li, html.indexOf('</section>', li)));
  assert.match(lanes, /Spotify/);
  assert.match(lanes, /Apple Music/);
  assert.doesNotMatch(lanes, /adds? (those|these) lanes/i);
  assert.match(text, /101,324/, 'Spotify all-time (latest lifetime reading) is shown');
  assert.match(text, /9,927/, 'Apple Music all-time is shown');
  closeDatabase();
});

test('U4 r2: stale service is excluded by name; the page never calls a lone excluded set a gain', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, COOLER, 'C', '2025-03-07');
  seedPoint(db, COOLER, 'spotify', '2026-09-26', 1000); seedPoint(db, COOLER, 'spotify', '2026-10-03', 1100);
  seedPoint(db, COOLER, 'amazon', '2026-06-01', 100); seedPoint(db, COOLER, 'amazon', '2026-06-08', 150);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const rawPage = renderReleasePage(vm, ctx());
  const hero = strip0(rawPage);
  assert.match(rawPage, /Left out of the gained figure: Amazon Music \(not read in the last week\)/, 'in the panel ⓘ text');
  assert.match(hero, /\+100 streams/);
});

test('U4 r2: buildCombined negative gain uses U+2212 in headline and line', async () => {
  const { buildCombined } = await import(url('screens/music/release/page-model.js'));
  const { combinedLine } = await import(url('adapters/_shared/platform-registry.js'));
  const g = { gain: -40, everySpanIsWindow: true, spanRange: { min: 7, max: 7 }, coverage: { included: 1, total: 1 } };
  const c = buildCombined({ combinedGain: g, combinedLifetime: { value: 5000 }, lifetimeByPlatform: [] });
  assert.equal(c.headline, '\u221240 streams');
  assert.ok(String(combinedLine(g)).startsWith('\u221240'));
  assert.equal(c.thisWeek, true);
});
