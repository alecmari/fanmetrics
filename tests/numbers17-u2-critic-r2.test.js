'use strict';

// numbers-17 U2 revision 2 — critic r2 repros as permanent tests:
//   (1) The YouTube lineage fold needs a real HANDOFF: a `youtube` (video)
//       counter read at the same time as a `youtubemusic` counter is a second
//       service (rule 6), never folded (no invented gain, no lost lifetime).
//   (2) A subject with no lifetime reading is `total: null`, never 0 streams.
//   (3) historyMayDifferFromHeadline flags when the weekly ledger's newest row
//       is not the headline combined gain.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u2-r2-'));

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
const {
  loadDiscography, loadReleaseDetail, _aliasMetricPlatformKeys,
} = require('../electron/v2/read-models/discography-read-model');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `r2-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-10-12T00:00:00.000Z';
const ACC = 'u2r2-artist';

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(ACC, 'Test Artist', NOW, NOW);
}
function seedRelease(db, id, title, releaseDate = '2024-01-01') {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, ACC, title, releaseDate, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, day, streams, source = 'api') {
  db.prepare(`
    INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, ?, '{}')
  `).run(releaseId, platformKey, `${day}T12:00:00.000Z`, streams, source);
}
const byPlatform = (rows) => Object.fromEntries((rows || []).map((p) => [p.platform, p]));
const catalogCard = (d) => d.summary.find((s) => s.key === 'catalog');
const fastestCard = (d) => d.summary.find((s) => s.key === 'fastest');

test('critic r2 (1): concurrent youtube + youtubemusic counters stay two services', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r1', 'Both counters');
  seedPoint(db, 'r1', 'youtube', '2026-10-01', 5000);
  seedPoint(db, 'r1', 'youtube', '2026-10-08', 5600);
  seedPoint(db, 'r1', 'youtubemusic', '2026-10-01', 300);
  seedPoint(db, 'r1', 'youtubemusic', '2026-10-08', 340);
  const rel = loadDiscography(ACC).releases[0];
  assert.equal(rel.total, 5940);
  assert.equal(rel.combinedGain.gain, 600, '600 YouTube; YouTube Music is left out of the gain (rounded counts)');
  const by = byPlatform(rel.lifetimeByPlatform);
  assert.equal(by.youtube.lifetime, 5600);
  assert.equal(by.youtube.gain, 600);
  assert.equal(by.youtubemusic.lifetime, 340);
  // Rounded counts (D14): YouTube Music has no weekly change of its own; its lifetime stays.
  assert.equal(by.youtubemusic.gain, null);
  assert.equal(by.youtubemusic.included, false);
  assert.equal(by.youtubemusic.excludedReason, 'rounded-counts');
  const detail = loadReleaseDetail(ACC, 'r1');
  assert.deepEqual(detail.table.map((r) => r.platformKey).sort(), ['youtube', 'youtubemusic']);
  assert.equal(detail.total.total, 5940);
  assert.equal(detail.total.week, 600);
  closeDatabase();
});

test('critic r2 (1): overlap of even one reading blocks the fold; a clean handoff still folds', () => {
  const overlap = _aliasMetricPlatformKeys([
    { release_id: 'a', platform_key: 'youtube', captured_at: '2026-06-01T12:00:00.000Z', streams: 10 },
    { release_id: 'a', platform_key: 'youtubemusic', captured_at: '2026-06-01T12:00:00.000Z', streams: 11 },
  ]);
  assert.deepEqual(overlap.map((r) => r.platform_key), ['youtube', 'youtubemusic']);
  const handoff = _aliasMetricPlatformKeys([
    { release_id: 'a', platform_key: 'youtube', captured_at: '2026-05-25T12:00:00.000Z', streams: 10 },
    { release_id: 'a', platform_key: 'youtubemusic', captured_at: '2026-06-01T12:00:00.000Z', streams: 11 },
  ]);
  assert.deepEqual(handoff.map((r) => r.platform_key), ['youtubemusic', 'youtubemusic']);
  // No stream reading on the youtube side: no evidence of a handoff.
  const noEvidence = _aliasMetricPlatformKeys([
    { release_id: 'a', platform_key: 'youtube', captured_at: '2026-05-25T12:00:00.000Z', streams: null },
    { release_id: 'a', platform_key: 'youtubemusic', captured_at: '2026-06-01T12:00:00.000Z', streams: 11 },
  ]);
  assert.deepEqual(noEvidence.map((r) => r.platform_key), ['youtube', 'youtubemusic']);
});

test('critic r2 (2): no lifetime reading → total null (release list, group list, members)', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'a', 'Read');
  seedRelease(db, 'z', 'Never read');
  seedRelease(db, 'y', 'Never read either');
  seedPoint(db, 'a', 'spotify', '2026-09-26', 1000);
  seedPoint(db, 'a', 'spotify', '2026-10-03', 1100);
  seedPoint(db, 'z', 'spotify', '2026-10-03', null);
  seedPoint(db, 'y', 'spotify', '2026-10-03', null);
  let d = loadDiscography(ACC);
  assert.equal(d.releases.find((r) => r.id === 'z').total, null);
  assert.equal(d.releases.find((r) => r.id === 'a').total, 1100);
  assert.equal(d.summary.find((s) => s.key === 'catalog').value, 1100);
  const g = createReleaseGroup({ accountId: ACC, title: 'Unread EP', releaseType: 'ep', memberReleaseIds: ['z', 'y'] });
  d = loadDiscography(ACC);
  const gRow = d.releases.find((r) => r.id === g.id);
  assert.ok(gRow, 'group row present');
  assert.equal(gRow.total, null);
  assert.deepEqual(gRow.tracksCoverage, { n: 0, of: 2 });
  const detail = loadReleaseDetail(ACC, g.id);
  for (const m of detail.members) {
    assert.equal(m.total, null);
    assert.deepEqual(m.tracksCoverage, { n: 0, of: 1 });
  }
  closeDatabase();
});

test('critic r2 (3): historyMayDifferFromHeadline flags a ledger row that is not the headline gain', () => {
  // Apple's prior reading is 66 days old: the headline excludes it
  // ('priorTooOld', gain 500 = Spotify only) while the ledger's newest row
  // differences Apple across the whole gap (560) — two different numbers.
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'r', 'Old Apple prior');
  seedPoint(db, 'r', 'spotify', '2026-09-24', 1000);
  seedPoint(db, 'r', 'spotify', '2026-10-01', 1500);
  seedPoint(db, 'r', 'spotify', '2026-10-08', 2000);
  seedPoint(db, 'r', 'applemusic', '2026-08-01', 100);
  seedPoint(db, 'r', 'applemusic', '2026-10-06', 160);
  const detail = loadReleaseDetail(ACC, 'r');
  assert.equal(detail.combinedGain.gain, 500);
  assert.equal(detail.total.week, 500);
  assert.notEqual(detail.history[0].delta, 500);
  assert.equal(detail.historyMayDifferFromHeadline, true);
  // Same-cadence lanes: ledger and headline agree → false.
  const db2 = freshDb();
  seedAccount(db2);
  seedRelease(db2, 's', 'Same cadence');
  seedPoint(db2, 's', 'spotify', '2026-09-24', 1000);
  seedPoint(db2, 's', 'spotify', '2026-10-01', 1500);
  seedPoint(db2, 's', 'spotify', '2026-10-08', 2000);
  seedPoint(db2, 's', 'applemusic', '2026-09-28', 100);
  seedPoint(db2, 's', 'applemusic', '2026-10-05', 160);
  const d2 = loadReleaseDetail(ACC, 's');
  assert.equal(d2.combinedGain.gain, 560);
  assert.equal(d2.history[0].delta, 560);
  assert.equal(d2.historyMayDifferFromHeadline, false);
  closeDatabase();
});

test('critic r2 (3): group detail carries historyMayDifferFromHeadline too', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, 'm1', 'Track one');
  seedRelease(db, 'm2', 'Track two');
  seedPoint(db, 'm1', 'spotify', '2026-08-01', 1000);
  seedPoint(db, 'm1', 'spotify', '2026-10-08', 2000);
  seedPoint(db, 'm2', 'spotify', '2026-10-01', 10);
  seedPoint(db, 'm2', 'spotify', '2026-10-08', 20);
  const g = createReleaseGroup({ accountId: ACC, title: 'EP', releaseType: 'ep', memberReleaseIds: ['m1', 'm2'] });
  const detail = loadReleaseDetail(ACC, g.id);
  assert.equal(typeof detail.historyMayDifferFromHeadline, 'boolean');
  const d0 = detail.history.length ? detail.history[0].delta : null;
  assert.equal(detail.historyMayDifferFromHeadline, !(d0 === detail.combinedGain.gain || (d0 == null && detail.combinedGain.gain == null)));
  closeDatabase();
});
