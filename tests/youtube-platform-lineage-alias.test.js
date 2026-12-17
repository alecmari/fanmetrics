'use strict';

// youtube + youtubemusic → single "youtube" platform row regression tests.
//
// Background:
//   - YouTube Studio CSV importer writes platform_key='youtube', source='imported'.
//   - YouTube Music scraper (youtubemusic-discography.js) writes
//     platform_key='youtubemusic', source='api'.
//   - YouTube Analytics API (analytics-client.js ingestAnalyticsForChannel) also
//     writes platform_key='youtube', source='api'.
//
// All three measure the SAME cumulative view count — they form one growth curve
// (e.g. 3,800 stale CSV → 3,900 → 4,000 daily API points). Showing them as two
// separate rows in the platform table double-counts the total.
//
// numbers-17 U2 (critic r1, rule 6): the merged lineage is now keyed
// 'youtubemusic' (YouTube Music — the live API counter), not 'youtube'. A
// release read ONLY under 'youtube' stays 'youtube' (test 5); a release with
// both keys is ONE counter keyed 'youtubemusic' (no double count).
//
// Fix (read-time aliasing in discography-read-model.js):
//   _aliasMetricPlatformKeys() normalizes 'youtubemusic' → 'youtube' before
//   aggregation in loadReleaseDetail, loadDiscography, and loadStreamsByService.
//   DB rows are NOT rewritten — the alias is applied at read time only.
//
// These tests verify:
//   1. One "youtube" platform row (not two) when both keys are present.
//   2. The stitched series uses the monotonic carry-forward (CSV 3,800 →
//      API 3,900 → 4,000) so the total = 4,000 and the weekly delta is correct.
//   3. Totals count once (not 3,800 + 4,000 = 7,800).
//   4. CSV-only and API-only fixtures still work.
//   5. loadDiscography sourceMix shows one 'youtube' entry.
//   6. loadStreamsByService shows one 'youtube' platform.
//
// Deterministic: capturedAt values are hardcoded literals, never wall-clock.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-alias-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const {
  loadDiscography,
  loadReleaseDetail,
  loadStreamsByService,
}  = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-12T00:00:00.000Z';

// ── Helpers ──────────────────────────────────────────────────────────────────

function seedAccount(db, accountId) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(accountId, 'YouTube Alias Test Artist', NOW, NOW);
}

function seedRelease(db, accountId, releaseId, title) {
  db.prepare(`
    INSERT OR IGNORE INTO releases
      (id, account_id, title, release_type, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', ?, '{}', ?, ?)
  `).run(releaseId, accountId, title, `title:${title.toLowerCase().replace(/\s+/g, '-')}`, NOW, NOW);
}

function seedPoint(db, releaseId, platformKey, capturedAt, streams, source) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, ?, '{}')
  `).run(releaseId, platformKey, capturedAt, streams, source || 'imported');
}

// ── Test 1: both keys → one 'youtube' row, total = MAX(stitched) ─────────────

test('release-detail: youtubemusic + youtube → one youtube platform row, total = latest (stitched monotonic)', () => {
  const db = freshDb();
  const accountId = 'acc-yt-alias-1';
  seedAccount(db, accountId);

  const releaseId = 'rel-yt-alias-1';
  seedRelease(db, accountId, releaseId, 'Paper Lanterns');

  // CSV history: old stale value from May 25.
  seedPoint(db, releaseId, 'youtube',     '2026-05-25', 3800, 'imported');
  // Scraper API points: daily from Jun 2.
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-02', 3900, 'api');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-12', 4000, 'api');

  const detail = loadReleaseDetail(accountId, releaseId);

  // Only ONE platform row for YouTube — not two separate rows.
  const ytRows = detail.table.filter((r) => r.platformKey === 'youtubemusic');
  assert.equal(ytRows.length, 1, 'exactly one youtube platform row (no double-count)');

  // The alias should have eliminated the separate 'youtubemusic' row.
  const ymRows = detail.table.filter((r) => r.platformKey === 'youtube');
  assert.equal(ymRows.length, 0, 'no separate youtubemusic row (aliased at read time)');

  // The total should be 4,000 (latest API value), not 3,800 + 4,000 = 7,800.
  assert.equal(ytRows[0].total, 4000, 'total = 4,000 (latest stitched, not sum of both keys)');

  // Summary total streams should also be 4,000 (one platform).
  const summaryTotal = detail.summary.find((s) => /total streams/i.test(s.label));
  assert.ok(summaryTotal, 'total streams summary card present');
  assert.equal(summaryTotal.value, 4000, 'summary total = 4,000 (not double-counted 7,800)');
});

// ── Test 2: chart series has one 'youtube' line (not two separate lines) ────

test('release-detail: chart series has one youtube line when both keys written', () => {
  const db = freshDb();
  const accountId = 'acc-yt-alias-2';
  seedAccount(db, accountId);

  const releaseId = 'rel-yt-alias-2';
  seedRelease(db, accountId, releaseId, 'Marlow');

  seedPoint(db, releaseId, 'youtube',      '2026-05-01', 2000, 'imported');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-01', 2500, 'api');

  const detail = loadReleaseDetail(accountId, releaseId);
  const ytSeries = detail.chart.series.filter((s) => s.platformKey === 'youtubemusic');
  const ymSeries = detail.chart.series.filter((s) => s.platformKey === 'youtube');

  assert.equal(ytSeries.length, 1, 'one youtube chart series');
  assert.equal(ymSeries.length, 0, 'no separate youtubemusic chart series');

  // The stitched series should contain both capture points.
  assert.ok(ytSeries[0].points.length >= 2, 'stitched series has both capture points');
});

// ── Test 3: loadDiscography sourceMix shows one 'youtube' entry ─────────────

test('loadDiscography: sourceMix has one youtube entry (not youtube + youtubemusic)', () => {
  const db = freshDb();
  const accountId = 'acc-yt-alias-3';
  seedAccount(db, accountId);

  const releaseId = 'rel-yt-alias-3';
  seedRelease(db, accountId, releaseId, 'Rooms I Outgrew');

  seedPoint(db, releaseId, 'youtube',      '2026-05-25', 5000, 'imported');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-12', 5500, 'api');

  // Also add Spotify so we have a multi-platform scenario.
  seedPoint(db, releaseId, 'spotify', '2026-06-12', 12000, 'imported');

  const disco = loadDiscography(accountId);

  const ytEntries = disco.sourceMix.filter((m) => m.platformKey === 'youtubemusic');
  const ymEntries = disco.sourceMix.filter((m) => m.platformKey === 'youtube');

  assert.equal(ytEntries.length, 1, 'exactly one youtube entry in sourceMix');
  assert.equal(ymEntries.length, 0, 'no separate youtubemusic entry in sourceMix');
  assert.equal(ytEntries[0].total, 5500, 'youtube total = 5,500 (latest, not 5,000 + 5,500)');

  // The release row total should be spotify + youtube = 12,000 + 5,500 = 17,500.
  const rel = disco.releases.find((r) => r.id === releaseId);
  assert.ok(rel, 'release present');
  assert.equal(rel.total, 17500, 'release total = 12,000 spotify + 5,500 youtube (not double-counted)');
});

// ── Test 4: loadStreamsByService shows one 'youtube' platform ────────────────

test('loadStreamsByService: one youtube platform when both keys written', () => {
  const db = freshDb();
  const accountId = 'acc-yt-alias-4';
  seedAccount(db, accountId);

  const releaseId = 'rel-yt-alias-4';
  seedRelease(db, accountId, releaseId, 'Ambersignal');

  seedPoint(db, releaseId, 'youtube',      '2026-05-01', 1000, 'imported');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-01', 1200, 'api');

  const streams = loadStreamsByService(accountId);

  const ytPlatforms = streams.platforms.filter((p) => p.platformKey === 'youtubemusic');
  const ymPlatforms = streams.platforms.filter((p) => p.platformKey === 'youtube');

  assert.equal(ytPlatforms.length, 1, 'one youtube platform in loadStreamsByService');
  assert.equal(ymPlatforms.length, 0, 'no separate youtubemusic platform');
  assert.equal(ytPlatforms[0].currentValue, 1200, 'youtube currentValue = 1,200 (latest)');
  assert.ok(ytPlatforms[0].points.length >= 2, 'both capture instants in the stitched series');
});

// ── Test 5: CSV-only fixture (youtube only) still works ──────────────────────

test('release-detail: youtube-only (CSV) fixture unaffected', () => {
  const db = freshDb();
  const accountId = 'acc-yt-csv-only';
  seedAccount(db, accountId);

  const releaseId = 'rel-yt-csv-only';
  seedRelease(db, accountId, releaseId, 'My Track');

  seedPoint(db, releaseId, 'youtube', '2026-05-01', 3800, 'imported');
  seedPoint(db, releaseId, 'youtube', '2026-05-08', 3900, 'imported');

  const detail = loadReleaseDetail(accountId, releaseId);
  const ytRows = detail.table.filter((r) => r.platformKey === 'youtube');
  assert.equal(ytRows.length, 1, 'one youtube row from CSV-only data');
  assert.equal(ytRows[0].total, 3900, 'total = latest CSV value');
});

// ── Test 6: API-only fixture (youtubemusic) aliases to youtube ───────────────

test('release-detail: youtubemusic-only fixture aliases to youtube row', () => {
  const db = freshDb();
  const accountId = 'acc-ym-api-only';
  seedAccount(db, accountId);

  const releaseId = 'rel-ym-api-only';
  seedRelease(db, accountId, releaseId, 'Some Song');

  seedPoint(db, releaseId, 'youtubemusic', '2026-06-02', 3900, 'api');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-12', 4000, 'api');

  const detail = loadReleaseDetail(accountId, releaseId);
  const ytRows = detail.table.filter((r) => r.platformKey === 'youtubemusic');
  const ymRows = detail.table.filter((r) => r.platformKey === 'youtube');
  assert.equal(ytRows.length, 1, 'youtubemusic keeps its own key in the table (rule 6)');
  assert.equal(ymRows.length, 0, 'no YouTube (video) row invented');
  assert.equal(ytRows[0].total, 4000, 'total = latest API value');
});

// ── Test 7: monotonic clamp handles CSV 3,800 → API 3,900 overlap ───────────

test('release-detail: monotonic clamp stitches CSV 3,800 + API 3,900 correctly (no backward step)', () => {
  const db = freshDb();
  const accountId = 'acc-yt-stitch';
  seedAccount(db, accountId);

  const releaseId = 'rel-yt-stitch';
  seedRelease(db, accountId, releaseId, 'Paper Lanterns Stitched');

  // Simulate the actual live DB scenario: stale CSV from May, then daily API
  // points from June.
  seedPoint(db, releaseId, 'youtube',      '2026-05-25', 3800, 'imported');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-02', 3900, 'api');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-05', 3950, 'api');
  seedPoint(db, releaseId, 'youtubemusic', '2026-06-12', 4000, 'api');

  const detail = loadReleaseDetail(accountId, releaseId);
  const ytRow = detail.table.find((r) => r.platformKey === 'youtubemusic');
  assert.ok(ytRow, 'youtube row present');
  assert.equal(ytRow.total, 4000, 'total = latest API value after stitching');

  // The chart series should be monotonically non-decreasing.
  const ytSeries = detail.chart.series.find((s) => s.platformKey === 'youtubemusic');
  assert.ok(ytSeries, 'youtube chart series present');
  const pts = ytSeries.points.filter((v) => v > 0);
  for (let i = 1; i < pts.length; i++) {
    assert.ok(pts[i] >= pts[i - 1], `series point[${i}]=${pts[i]} >= point[${i-1}]=${pts[i-1]} (monotonic)`);
  }
});

// ── Test 8: multi-release discography total counts YouTube once ──────────────

test('loadDiscography: catalog total counts YouTube once across two releases', () => {
  const db = freshDb();
  const accountId = 'acc-yt-catalog';
  seedAccount(db, accountId);

  const rel1 = 'rel-yt-cat-1';
  const rel2 = 'rel-yt-cat-2';
  seedRelease(db, accountId, rel1, 'Track One');
  seedRelease(db, accountId, rel2, 'Track Two');

  // Track 1: CSV + scraper API
  seedPoint(db, rel1, 'youtube',      '2026-05-25', 3800, 'imported');
  seedPoint(db, rel1, 'youtubemusic', '2026-06-12', 4000, 'api');

  // Track 2: scraper API only
  seedPoint(db, rel2, 'youtubemusic', '2026-06-12', 1200, 'api');

  const disco = loadDiscography(accountId);

  // The sourceMix youtube total should be 4,000 + 1,200 = 5,200.
  const ytEntry = disco.sourceMix.find((m) => m.platformKey === 'youtubemusic');
  assert.ok(ytEntry, 'youtube entry in sourceMix');
  assert.equal(ytEntry.total, 5200, 'catalog youtube total = 4,000 + 1,200 (not double-counted)');

  // The overall catalog total = 5,200 (no other platform).
  const summaryTotal = disco.summary.find((s) => /catalog streams/i.test(s.label));
  assert.ok(summaryTotal, 'catalog streams summary card present');
  assert.equal(summaryTotal.value, 5200, 'catalog total = 5,200 (counted once)');
});
