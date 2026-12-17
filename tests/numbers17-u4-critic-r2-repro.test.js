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

// CRITIC R2 REPRO (numbers-17 U4). Rule 5: album figures say "N of M tracks".
test('critic r2: album breakdown row for a service that read only 1 of 2 tracks says so', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, M1, 'A', '2025-10-01'); seedRelease(db, M2, 'B', '2025-10-01');
  seedPoint(db, M1, 'spotify', '2026-09-26', 1000); seedPoint(db, M1, 'spotify', '2026-10-03', 1100);
  seedPoint(db, M2, 'spotify', '2026-09-26', 2000); seedPoint(db, M2, 'spotify', '2026-10-03', 2200);
  seedPoint(db, M1, 'applemusic', '2026-09-26', 500); seedPoint(db, M1, 'applemusic', '2026-10-03', 560);
  const g = createReleaseGroup({ accountId: MAX, title: 'A', releaseType: 'album', memberReleaseIds: [M1, M2] });
  const vm = await detailVm(loadReleaseDetail(MAX, g.id || g.releaseId || g));
  const apple = vm.lifetimeByPlatform.find((p) => p.platform === 'applemusic');
  console.log('APPLE TRACKS', JSON.stringify(apple && apple.tracks));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  // 1.9 Plan D Releases, Task 8: the breakdown is the per-service kit table.
  const s = html.indexOf('id="rp-services"');
  const bd = strip0(html.slice(s, html.indexOf('</table>', s)));
  console.log('BREAKDOWN', bd);
  const appleRow = bd.slice(bd.indexOf('Apple Music'));
  assert.match(appleRow.slice(0, 120), /1 of 2 tracks/, 'Apple Music lifetime/gain cover 1 of 2 tracks; the row must say so');
  closeDatabase();
});

test('critic r2: plays footnote when a plays service is only in the lifetime total', async () => {
  const { buildCombined } = await import(url('screens/music/release/page-model.js'));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const c = buildCombined({ combinedGain: null, combinedLifetime: { value: 600, coverage: { n: 2, of: 2 } },
    lifetimeByPlatform: [{ platform: 'spotify', lifetime: 500, included: false, excludedReason: 'first-reading' }, { platform: 'applemusic', lifetime: 100, included: false, excludedReason: 'first-reading' }] });
  assert.ok(c.rows.some((r) => r.noun === 'plays'));
  const db = freshDb(); seedAccount(db);
  seedRelease(db, COOLER, 'C', '2025-03-07');
  seedPoint(db, COOLER, 'spotify', '2026-10-03', 500); seedPoint(db, COOLER, 'applemusic', '2026-10-03', 100);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const rawPage = renderReleasePage(vm, ctx());
  const hero = strip0(rawPage);
  assert.match(hero, /600/);
  assert.match(rawPage, /counts? plays/, 'the 600 "streams" total adds Apple plays; the footnote must still say so');
  closeDatabase();
});

test('U4 r3: a first Spotify reading on Oct 3 is dated, never "this week" on Oct 12', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, COOLER, 'C', '2025-03-07');
  seedPoint(db, COOLER, 'spotify', '2026-10-03', 500);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const text = strip0(renderReleasePage(vm, ctx()));
  assert.doesNotMatch(text, /first reading came this week/);
  closeDatabase();
});

test('U4 r3: whenPhrase says "this week" only inside 7 days', async () => {
  const { whenPhrase } = await import(url('screens/music/release/page-model.js'));
  assert.equal(whenPhrase('2026-10-10', '2026-10-12'), 'this week');
  assert.equal(whenPhrase('2026-10-03', '2026-10-12'), 'on Oct 3');
});

test('U4 r3: rail momentum band uses the per-7-day rate of a multi-span gain', async () => {
  const { perSevenGain, momentumBand } = await import(url('adapters/music-adapter.js'));
  const same = { gain: 320, spanRange: { min: 7, max: 7 } };
  const long = { gain: 320, spanRange: { min: 14, max: 14 } };
  assert.equal(momentumBand(perSevenGain(same)), 'surge');
  assert.equal(perSevenGain(long), 160);
  assert.notEqual(momentumBand(perSevenGain(long)), 'surge', '320 over 14 days is about 160 per 7 days');
});
