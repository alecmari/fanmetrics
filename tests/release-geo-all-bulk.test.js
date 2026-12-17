'use strict';

// PERF (§2): loadReleaseGeoAll was an N+1 (1 + per-release loadReleaseGeo). It is
// now a single bulk query grouped in memory. This test pins that the bulk path
// is EQUIVALENT to mapping the (unchanged) loadReleaseGeo over each release —
// the safest correctness guard for the rewrite — plus latest-window, ZIP3-strip,
// null-code round-trip, ordering, and honest-empty behavior.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'release-geo-all-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertReleaseGeo } = require('../electron/v2/write-models/releases');
const { loadReleaseGeo, loadReleaseGeoAll } = require('../electron/v2/read-models/audience-read-model');

const NOW = new Date().toISOString();
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `rg-all-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, null, NOW, NOW);
}
function seedRelease(db, id, accountId, title) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-04-01', ?, '{}', ?, ?)
  `).run(id, accountId, title, `title:${id}`, NOW, NOW);
}

const A = 'aaaaaaaa-0000-0000-0000-00000000ge01';
const R1 = 'rrrrrrrr-0000-0000-0000-00000000ge01';
const R2 = 'rrrrrrrr-0000-0000-0000-00000000ge02';

function seed() {
  freshDb();
  const db = getDb();
  seedAccount(db, A, 'Artist');
  seedRelease(db, R1, A, 'Bigger Song');
  seedRelease(db, R2, A, 'Smaller Song');

  // R1 / applemusic: an old window then a newer window (latest must win).
  upsertReleaseGeo({ accountId: A, releaseId: R1, platformKey: 'applemusic', capturedAt: '2026-04-01T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 100, source: 'passive' });
  upsertReleaseGeo({ accountId: A, releaseId: R1, platformKey: 'applemusic', capturedAt: '2026-04-15T00:00:00Z', scope: 'country', code: 'US', name: 'United States', listeners: 900, source: 'passive' });
  upsertReleaseGeo({ accountId: A, releaseId: R1, platformKey: 'applemusic', capturedAt: '2026-04-15T00:00:00Z', scope: 'country', code: null, name: 'Spotify-Style No Code', listeners: 50, source: 'passive' });
  // A ZIP3 pseudo-country row that must be stripped.
  upsertReleaseGeo({ accountId: A, releaseId: R1, platformKey: 'applemusic', capturedAt: '2026-04-15T00:00:00Z', scope: 'country', code: 'ZZ', name: 'ZIP3-902', listeners: 10, source: 'passive' });

  // R2 / applemusic: smaller magnitude → should sort after R1.
  upsertReleaseGeo({ accountId: A, releaseId: R2, platformKey: 'applemusic', capturedAt: '2026-04-10T00:00:00Z', scope: 'country', code: 'GB', name: 'United Kingdom', listeners: 40, source: 'passive' });
}

test('loadReleaseGeoAll bulk path equals per-release loadReleaseGeo for every song', () => {
  seed();
  const all = loadReleaseGeoAll(A);
  assert.equal(all.available, true);
  assert.ok(all.songs.length >= 2, 'both releases present');
  for (const song of all.songs) {
    const perRelease = loadReleaseGeo(A, song.releaseId);
    assert.deepEqual(song.geo, perRelease, `geo VM for ${song.releaseId} matches loadReleaseGeo`);
  }
});

test('loadReleaseGeoAll: latest window wins, ZIP3 stripped, null code round-trips', () => {
  seed();
  const all = loadReleaseGeoAll(A);
  const r1 = all.songs.find((s) => s.releaseId === R1);
  assert.ok(r1, 'R1 present');
  const country = r1.geo.platforms[0].scopes.find((s) => s.scope === 'country');
  // Latest window (900 + 50), ZIP3 row excluded.
  const names = country.entries.map((e) => e.name);
  assert.ok(!names.some((n) => /^ZIP3-/.test(n)), 'ZIP3 pseudo-country stripped');
  assert.ok(names.includes('United States'), 'US present from the latest window');
  const noCode = country.entries.find((e) => e.name === 'Spotify-Style No Code');
  assert.equal(noCode.code, null, 'null/"" code round-trips to null');
  // plays = sum of country listeners in the latest window (900 + 50), ZIP3 excluded.
  assert.equal(r1.plays, 950, 'plays sums latest-window country listeners (ZIP3 excluded)');
});

test('loadReleaseGeoAll: songs ordered by plays desc', () => {
  seed();
  const all = loadReleaseGeoAll(A);
  assert.equal(all.songs[0].releaseId, R1, 'higher-plays release first');
  assert.equal(all.songs[1].releaseId, R2);
});

test('loadReleaseGeoAll: empty account → available:false, songs []', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, 'acc-empty-geo', 'Empty');
  const all = loadReleaseGeoAll('acc-empty-geo');
  assert.equal(all.available, false);
  assert.deepEqual(all.songs, []);
});
