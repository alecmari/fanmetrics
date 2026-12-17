'use strict';

// numbers-17 U2 — discography read model on the canonical streaming definition
// (owner rulings 2026-10-12):
//   • lifetime = each platform's newest reading, combined across services with
//     a per-platform breakdown (combinedLifetime + lifetimeByPlatform);
//   • gain = Σ each platform's gain over ITS OWN window (combinedGain), with
//     coverage ("N of M services"), the span range and every left-out service
//     named; Spotify's own 7-day figure is a cross-check, never in the sum;
//   • apple ≡ applemusic is counted once; albums say "N of M tracks".
// Fixture-shaped rows (Elias Thorne, Paper Lanterns, fixture-20261012 cadence:
// Spotify read Sep 24 → Oct 3, a 9-day span).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-u2-'));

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
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `u2-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-10-12T00:00:00.000Z';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const COOLER = 'u2-cooler-than-me';
const M1 = 'u2-daydreamer-1';
const M2 = 'u2-daydreamer-2';
const M3 = 'u2-daydreamer-3';

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(MAX, 'Elias Thorne', NOW, NOW);
}
function seedRelease(db, id, title, releaseDate) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, ?, '{}', ?, ?)
  `).run(id, MAX, title, releaseDate, `title:${id}`, NOW, NOW);
}
function seedPoint(db, releaseId, platformKey, day, streams, payload = {}) {
  db.prepare(`
    INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'api', ?)
  `).run(releaseId, platformKey, `${day}T12:00:00.000Z`, streams, JSON.stringify(payload));
}

// Paper Lanterns: Spotify over 9 days (+1,324) with Spotify's own 7-day figure
// on the newest reading; Apple read under BOTH keys (an old `apple` row and the
// canonical `applemusic` rows) over 7 days (+127); Amazon read once (no prior).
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

test('U2 release row: combined lifetime + combined gain over each platform\'s own window, with the breakdown', () => {
  const db = freshDb();
  seedAccount(db);
  seedCooler(db);
  const rel = loadDiscography(MAX).releases.find((r) => r.id === COOLER);

  // Lifetime: newest reading per service, Apple once (never 9,927 + 9,700).
  assert.equal(rel.combinedLifetime.value, 101324 + 9927 + 450);
  assert.equal(rel.total, rel.combinedLifetime.value, 'total is the combined lifetime');
  assert.deepEqual(rel.combinedLifetime.coverage, { n: 3, of: 3 });
  assert.equal(rel.combinedLifetime.dataThroughTo, '2026-10-04');
  assert.equal(rel.combinedLifetime.dataThroughFrom, '2026-10-03');

  // Gain: Spotify +1,324 over 9 days + Apple +127 over 7 days; Amazon has no prior.
  const g = rel.combinedGain;
  assert.equal(g.gain, 1324 + 127);
  assert.deepEqual(g.spanRange, { min: 7, max: 9 }, '"over 7–9 days"');
  assert.equal(g.everySpanIsWindow, false, 'never "this week"');
  assert.deepEqual(g.coverage, { n: 2, of: 3 }, '2 of 3 services');
  assert.deepEqual(g.excludedPlatforms.map((x) => [x.platform, x.reason]), [['amazon', 'first-reading']]);
  assert.notEqual(g.gain, 880, 'Spotify\'s own 7-day figure is never the headline');

  const by = Object.fromEntries(rel.lifetimeByPlatform.map((p) => [p.platform, p]));
  assert.deepEqual(Object.keys(by).sort(), ['amazon', 'applemusic', 'spotify'], 'apple folded into applemusic');
  assert.equal(by.spotify.lifetime, 101324);
  assert.equal(by.spotify.dataThrough, '2026-10-03');
  assert.equal(by.spotify.gain, 1324);
  assert.equal(by.spotify.spanDays, 9);
  assert.equal(by.spotify.perWeek, Math.round((1324 * 7 / 9) * 10) / 10, 'per-7-day rate for a 9-day span');
  assert.equal(by.spotify.hasPrior, true);
  assert.equal(by.spotify.spotifyOwn7d.value, 880, 'cross-check carried beside, not summed');
  assert.equal(by.spotify.spotifyOwn7d.label, "Spotify's own 7-day figure");
  assert.equal(by.applemusic.lifetime, 9927);
  assert.equal(by.applemusic.gain, 127);
  assert.equal(by.applemusic.spanDays, 7);
  assert.equal(by.amazon.lifetime, 450);
  assert.equal(by.amazon.gain, null, 'no prior reading → no gain, never 0');
  assert.equal(by.amazon.hasPrior, false);
  assert.equal(by.amazon.excludedReason, 'first-reading');
  const sum = rel.lifetimeByPlatform.reduce((a, p) => a + (p.gain || 0), 0);
  assert.equal(sum, g.gain, 'the breakdown adds up to the headline');

  // The old ambiguous fields are gone.
  for (const k of ['weekAbs', 'weekDelta', 'weekDeltaReason', 'weekAnchorDate']) {
    assert.equal(Object.prototype.hasOwnProperty.call(rel, k), false, `${k} removed`);
  }
  closeDatabase();
});

test('U2 release detail: header, service table and total agree with the catalog row', () => {
  const db = freshDb();
  seedAccount(db);
  seedCooler(db);
  const rel = loadDiscography(MAX).releases.find((r) => r.id === COOLER);
  const d = loadReleaseDetail(MAX, COOLER);
  const card = d.summary.find((s) => s.label === 'Total streams');
  assert.equal(card.value, rel.combinedLifetime.value);
  assert.equal(card.delta, rel.combinedGain.gain);
  assert.equal(d.total.week, rel.combinedGain.gain);
  assert.deepEqual(d.combinedGain.coverage, { n: 2, of: 3 });
  const t = Object.fromEntries(d.table.map((r) => [r.platformKey, r]));
  assert.equal(t.spotify.week, 1324);
  assert.equal(t.spotify.weekSpanDays, 9);
  assert.equal(t.spotify.dataThrough, '2026-10-03');
  assert.equal(t.amazon.week, null);
  assert.equal(t.amazon.weekStatus.kind, 'joined');
  const sumTable = d.table.reduce((a, r) => a + (r.week || 0), 0);
  assert.equal(sumTable, d.total.week, 'service rows add up to the header');
  closeDatabase();
});

test('U2 per-platform window end: a platform read later never shifts another platform\'s window', () => {
  const db = freshDb();
  seedAccount(db);
  seedRelease(db, COOLER, 'Paper Lanterns', '2025-03-07');
  // Spotify last read Oct 3; YouTube read through Oct 8. An artist-wide end
  // (Oct 8) would difference Spotify against Oct 1 (no reading near it) — each
  // platform must end on its own newest reading.
  seedPoint(db, COOLER, 'spotify', '2026-09-26', 100000);
  seedPoint(db, COOLER, 'spotify', '2026-10-03', 101324);
  seedPoint(db, COOLER, 'youtubemusic', '2026-10-01', 3900);
  seedPoint(db, COOLER, 'youtubemusic', '2026-10-08', 3950);
  const rel = loadDiscography(MAX).releases.find((r) => r.id === COOLER);
  const by = Object.fromEntries(rel.lifetimeByPlatform.map((p) => [p.platform, p]));
  assert.equal(by.spotify.gain, 1324);
  assert.equal(by.spotify.toDate, '2026-10-03');
  assert.equal(by.youtubemusic.lifetime, 3950, 'YouTube Music keeps its own key (rule 6)');
  assert.equal(by.youtubemusic.gain, null, 'rounded counts: no weekly change (D14)');
  assert.equal(by.youtubemusic.included, false);
  assert.equal(by.youtubemusic.excludedReason, 'rounded-counts');
  assert.equal(by.youtube, undefined, 'no YouTube (video) row was invented');
  assert.equal(rel.combinedGain.gain, 1324);
  // The gain's data-through follows the included services (Spotify only).
  assert.deepEqual(rel.combinedGain.dataThroughRange, { from: '2026-10-03', to: '2026-10-03' });
  assert.deepEqual(rel.combinedGain.spanRange, { min: 7, max: 7 });
  closeDatabase();
});

test('U2 album: "N of M tracks" when a member has no reading; catalog combined + breakdown', () => {
  const db = freshDb();
  seedAccount(db);
  seedCooler(db);
  seedRelease(db, M1, 'The Daydreamer', '2025-10-01');
  seedRelease(db, M2, 'Amber Signal', '2025-10-01');
  seedRelease(db, M3, 'Pantomime', '2025-10-01');
  seedPoint(db, M1, 'spotify', '2026-09-26', 40000);
  seedPoint(db, M1, 'spotify', '2026-10-03', 40700);
  seedPoint(db, M2, 'spotify', '2026-09-26', 20000);
  seedPoint(db, M2, 'spotify', '2026-10-03', 20008);
  // M3 (Pantomime) has no streams reading at all.
  const g = createReleaseGroup({ accountId: MAX, title: 'The Daydreamer', releaseType: 'album', memberReleaseIds: [M1, M2, M3] });

  const disco = loadDiscography(MAX);
  const album = disco.releases.find((r) => r.id === g.id);
  assert.deepEqual(album.tracksCoverage, { n: 2, of: 3 }, '2 of 3 tracks');
  assert.deepEqual(album.combinedLifetime.tracks, { withReading: 2, total: 3 });
  assert.equal(album.combinedLifetime.value, 40700 + 20008);
  assert.equal(album.combinedGain.gain, 708);
  assert.equal(album.combinedGain.tracks.total, 3);
  assert.equal(album.combinedGain.tracks.complete, false);

  const detail = loadReleaseDetail(MAX, g.id);
  assert.deepEqual(detail.tracksCoverage, { n: 2, of: 3 });
  assert.equal(detail.summary[0].delta, 708);
  const m3 = detail.members.find((m) => m.id === M3);
  assert.equal(m3.combinedGain.gain, null);
  assert.equal(m3.combinedLifetime, null, 'no reading → no lifetime, never 0');

  // Catalog: every real song (the album parent excluded) in "N of M".
  const card = disco.summary.find((s) => s.label === 'Catalog streams');
  assert.deepEqual(card.tracksCoverage, { n: 3, of: 4 });
  assert.equal(card.value, 101324 + 9927 + 450 + 40700 + 20008);
  assert.equal(card.combinedLifetime.value, card.value);
  assert.equal(card.delta, 1324 + 127 + 708);
  assert.equal(card.combinedGain.gain, card.delta);
  const sp = card.lifetimeByPlatform.find((p) => p.platform === 'spotify');
  assert.equal(sp.gain, 1324 + 708, 'Spotify\'s share sums every release on its own window');
  assert.deepEqual(sp.tracks, { read: 3, fresh: 3, measured: 3, total: 4 });
  const fastest = disco.summary.find((s) => s.key === 'fastest');
  assert.equal(fastest.releaseId, COOLER);
  assert.equal(fastest.value, 1451);
  closeDatabase();
});
