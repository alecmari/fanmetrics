'use strict';

// 2026-09-24 optimize-16 U2a item 22: Apple "X - Single" / "X - EP" phantom
// releases fold READ-SIDE into their same-account namesake "X". Their platform
// presence merges; a platform the base already reads keeps ONLY the base's
// reading (never summed); the DB is never written.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u2a-fold-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `fold-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-00000000f001';

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A1, 'Artist', NOW, NOW);
}
function seedRelease(db, id, title, releaseType, releaseDate = '2026-01-01T00:00:00Z') {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)
  `).run(id, A1, title, releaseType, releaseDate, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, capturedAt, streams) {
  db.prepare(`
    INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

function allIds(vm) {
  const out = [];
  for (const r of vm.releases) { out.push(r.id); for (const m of r.members || []) out.push(m.id); }
  return out;
}

test('phantom "- Single" with only presence folds away; totals, count and base row unchanged', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db, 'base', 'Amber Signal', 'Single');
  seedPoint(db, 'base', 'spotify', '2026-09-01', 1000);
  seedPoint(db, 'base', 'spotify', '2026-09-10', 1500);
  seedPoint(db, 'base', 'applemusic', '2026-09-10', 200);
  seedRelease(db, 'ph', 'Amber Signal - Single', null);
  seedPoint(db, 'ph', 'applemusic', '2026-09-06', null);
  seedPoint(db, 'ph', 'applemusic', '2026-09-19', null);

  const vm = loadDiscography(A1);
  assert.equal(vm.foldedDuplicates, 1);
  assert.deepEqual(allIds(vm), ['base'], 'the phantom row is gone');
  assert.equal(vm.summary.find((c) => c.label === 'Releases').value, 1, 'KPI counts the song once');
  assert.equal(vm.summary.find((c) => c.label === 'Catalog streams').value, 1700, 'catalog total unchanged');
  const base = vm.releases[0];
  assert.equal(base.total, 1700);
  assert.deepEqual(base.sources, ['applemusic', 'spotify']);
  assert.deepEqual(vm.sourceMix.map((m) => [m.platformKey, m.total]), [['spotify', 1500], ['applemusic', 200]]);
  // DB untouched.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM releases').get().n, 2);
});

test('a phantom reading on a platform the base LACKS merges in; one the base reads is never summed', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db, 'base', 'The Daydreamer', 'Single');
  seedPoint(db, 'base', 'spotify', '2026-09-10', 5000);
  seedRelease(db, 'ph', 'The Daydreamer - EP', null);
  seedPoint(db, 'ph', 'spotify', '2026-09-10', 4000);   // base reads spotify → dropped
  seedPoint(db, 'ph', 'applemusic', '2026-09-10', 300); // base lacks apple → merged

  const vm = loadDiscography(A1);
  assert.equal(vm.foldedDuplicates, 1);
  assert.equal(vm.releases.length, 1);
  assert.equal(vm.releases[0].total, 5300, 'base spotify 5,000 + phantom-only apple 300, never 9,300');
  const pt = Object.fromEntries(vm.releases[0].platformTotals.map((p) => [p.platformKey, p.total]));
  assert.deepEqual(pt, { spotify: 5000, applemusic: 300 });

  const detail = loadReleaseDetail(A1, 'base');
  const table = Object.fromEntries(detail.table.map((r) => [r.platformKey, r.total]));
  assert.equal(table.spotify, 5000, 'detail keeps the base reading');
  assert.equal(table.applemusic, 300, 'detail carries the same merged presence as the card');
});

test('a suffixed title with no namesake is a real release and stays', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db, 'solo', 'Lonely - Single', null);
  seedPoint(db, 'solo', 'applemusic', '2026-09-10', 50);
  const vm = loadDiscography(A1);
  assert.equal(vm.foldedDuplicates, 0);
  assert.deepEqual(allIds(vm), ['solo']);
});

test('feature credits normalize: "September (feat. X) - Single" folds into "September"', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedRelease(db, 'base', 'September (feat. Ava Lindqvist)', 'Single');
  seedPoint(db, 'base', 'spotify', '2026-09-10', 10);
  seedRelease(db, 'ph', 'September (feat. Ava Lindqvist) - Single', null);
  seedPoint(db, 'ph', 'applemusic', '2026-09-10', null);
  const vm = loadDiscography(A1);
  assert.equal(vm.foldedDuplicates, 1);
  assert.deepEqual(allIds(vm), ['base']);
});
