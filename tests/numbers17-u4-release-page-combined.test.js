'use strict';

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

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u4-'));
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
const ctx = () => ({ activeArtistId: 'a', artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-10-12', releases: [], report: null, syncPlatforms: [] } });

test('U4 release: 9-day Spotify span + 7-day Apple + Amazon with no prior', async () => {
  const db = freshDb(); seedAccount(db); seedCooler(db);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  assert.equal(vm.combinedGain.gain, 1451);
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const { buildCombined } = await import(url('screens/music/release/page-model.js'));
  const c = buildCombined(vm);
  assert.equal(c.gain, 1324 + 127, 'one combined figure, not Spotify\'s own 880');
  assert.equal(c.headline, '+1,451 streams');
  assert.equal(c.thisWeek, false, 'a 9-day span is never "this week"');
  assert.equal(c.lifetime, 101324 + 9927 + 450);
  const html = renderReleasePage(vm, ctx());
  // 1.9 Plan D Releases, Task 8: the per-service rows are their own card (a
  // kit table) after the chart; the gain card and that table are read together.
  const svcAt = html.indexOf('id="rp-services"');
  const hero = html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week')) + html.slice(svcAt, html.indexOf('</table>', svcAt));
  assert.match(hero, /\+1,451 streams/);
  assert.match(hero, /across 2 of 3 services, over 7–9 days/);
  assert.doesNotMatch(hero, /Gained this week/);
  assert.match(hero, /111,701/, 'combined lifetime');
  assert.match(hero, /across 3 services/);
  // Breakdown: Spotify's own 9-day span with its per-7-day rate; Amazon has no gain, named.
  assert.match(hero, /\+1,324/);
  // VISUAL-FIRST-17: the cell shows the span; the range and the per-7-day rate ride in its title.
  assert.match(hero, /<span class="rp-when n" title="Sep 24 → Oct 3 · ≈ \+1,030 per 7 days">9 days<\/span>/);
  assert.match(hero, /\+127/);
  assert.match(hero, /first reading, nothing earlier to compare/);
  assert.match(hero, /Left out of the gained figure: Amazon Music/);
  assert.match(hero, /Spotify.{1,6}s own 7-day figure[^<]*: 880\. A cross-check only; it is not part of the sum/);
  assert.ok(html.indexOf('rp-combined') < html.indexOf('id="rp-services"'), 'breakdown follows the headline');
  closeDatabase();
});

test('U4 coverage counts: "n/m" beside GAINED counts services in the gained figure (as the list card does); the total shows no "m/m"', async () => {
  const db = freshDb(); seedAccount(db); seedCooler(db);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  const hero = html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week'));
  const gain = hero.match(/data-testid="rp-combined-gain">[\s\S]*?<\/p>/)[0];
  assert.match(gain, /data-testid="rp-gain-count"[^>]*>2\/3</, 'Amazon has no gain: 2 of 3 services in the gained figure');
  const life = hero.slice(hero.indexOf('rp-combined__life'));
  assert.doesNotMatch(life, /sv-cov-n[^>]*>3\/3</, 'all services in the total: no count beside it');
  closeDatabase();
});

test('U4 apple/applemusic mix: one Apple row, counted once', async () => {
  const db = freshDb(); seedAccount(db); seedCooler(db);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { buildCombined } = await import(url('screens/music/release/page-model.js'));
  const c = buildCombined(vm);
  assert.equal(c.rows.filter((r) => /apple/i.test(r.key)).length, 1);
  assert.equal(c.rows.find((r) => /apple/i.test(r.key)).lifetime, 9927, 'newest reading, not 9,927 + 9,700');
  assert.equal(c.rows.reduce((a, r) => a + (r.gain || 0), 0), c.gain, 'the breakdown adds up to the headline');
  closeDatabase();
});

test('U4 no service has a prior reading: no gain, the reason is said, never +0', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, COOLER, 'Paper Lanterns', '2026-10-01');
  seedPoint(db, COOLER, 'spotify', '2026-10-10', 500);
  const vm = await detailVm(loadReleaseDetail(MAX, COOLER));
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  const hero = html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week'));
  assert.doesNotMatch(hero, /data-testid="rp-combined-gain"/);
  assert.match(hero, /No service has an earlier reading to compare yet/);
  assert.match(hero, /500/, 'the lifetime is still the headline');
  assert.doesNotMatch(hero, /\+0\b/);
  closeDatabase();
});

test('U4 album with one track missing says "N of M tracks"', async () => {
  const db = freshDb(); seedAccount(db);
  seedRelease(db, M1, 'The Daydreamer', '2025-10-01');
  seedRelease(db, M2, 'Amber Signal', '2025-10-01');
  seedRelease(db, M3, 'Pantomime', '2025-10-01');
  seedPoint(db, M1, 'spotify', '2026-09-26', 40000);
  seedPoint(db, M1, 'spotify', '2026-10-03', 40700);
  seedPoint(db, M2, 'spotify', '2026-09-26', 20000);
  seedPoint(db, M2, 'spotify', '2026-10-03', 20008);
  const g = createReleaseGroup({ accountId: MAX, title: 'The Daydreamer', releaseType: 'album', memberReleaseIds: [M1, M2, M3] });
  const raw = loadReleaseDetail(MAX, g.id || g.releaseId || g);
  const vm = await detailVm(raw);
  assert.equal(vm.combinedGain.gain, 708);
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vm, ctx());
  assert.match(html, /\+708 streams/);
  assert.match(html, /2 of 3 tracks/);
  assert.match(html, /Covers 2 of 3 tracks/);
  assert.match(html, /60,708/, 'album lifetime = sum of the tracks that have a reading');
  closeDatabase();
});

test('U4 adapters: list rows read combinedGain, never a hand-made sum; null lifetime is a dash', async () => {
  const db = freshDb(); seedAccount(db); seedCooler(db);
  seedRelease(db, M3, 'Pantomime', '2025-10-01');
  const list = loadDiscography(MAX);
  globalThis.window = { api: { v2: { discography: { load: async () => list }, sync: { load: async () => ({ platforms: [] }) } } } };
  const { loadDiscographyVM } = await import(url('adapters/discography-adapter.js'));
  const vm = await loadDiscographyVM('acct');
  const cooler = vm.releases.find((r) => r.id === COOLER);
  assert.equal(cooler.weekAbs, 1451);
  assert.equal(cooler.weekAbsFormatted, '+1,451');
  assert.match(cooler.gainLine, /^\+1,451 streams across 2 of 3 services, over 7–9 days/);
  assert.match(cooler.lifetimeLine, /^111,701 streams across 3 services/);
  assert.equal(cooler.lifetimeByPlatform.length, 3);
  const bare = vm.releases.find((r) => r.id === M3);
  assert.equal(bare.total, '—');
  assert.equal(bare.totalNum, null);
  assert.equal(bare.weekAbs, null, 'no gain is null, never 0');
  const { buildMusicRailVM } = await import(url('adapters/music-adapter.js'));
  const rail = buildMusicRailVM(vm, { platforms: [] }, 'acct');
  const row = [...rail.rows, ...rail.empty].find((r) => r.id === COOLER);
  assert.equal(row.weekAbs, 1451);
  assert.equal(row.combinedGain.gain, 1451);
  closeDatabase();
});
