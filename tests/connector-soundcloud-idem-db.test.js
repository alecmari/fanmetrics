'use strict';

// SC-IDEM-1 (DB layer) — end-to-end ingest idempotency for SoundCloud discography
//
// The auditor gap (SC-IDEM-1) noted that while buildReleasesFromResult MAX-pick
// and mirrorReleases DO NOTHING are each tested in isolation, NO test exercises
// the full ingestSoundcloudDiscography → mirrorReleases → upsertReleaseMetricPoint
// ON CONFLICT DO NOTHING path against a real SQLite DB with platform_key='soundcloud'.
//
// This file closes that gap.  Three assertions, all offline:
//   1) Two calls to ingestSoundcloudDiscography on the SAME capturedAt produce
//      exactly N release_metric_points (one per unique track title) — the second
//      write is a no-op (DO NOTHING).
//   2) A call on a DIFFERENT capturedAt appends a NEW metric point per track —
//      DO NOTHING is keyed on (release_id, platform_key, captured_at), so a new
//      day must produce a new row.
//   3) platform_key for every inserted metric point is 'soundcloud' (lowercase) —
//      not 'SoundCloud' or any other casing.
//
// ALL tests are OFFLINE — synthetic fixture JSON only; no live network/platform calls.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

// ─────────────────────────────────────────────────────────────────────────────
// Electron + electron-log stubs must be in place BEFORE any v2 module is loaded.
// ─────────────────────────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-idem-db-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id:       require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded:   true,
    exports:  { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* not installed — fine; mirror.js will handle it */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount }                   = require('../electron/v2/write-models/accounts');
const { ingestSoundcloudDiscography }     = require('../electron/v2/ingest/soundcloud-discography');

// ─────────────────────────────────────────────────────────────────────────────
// Fresh isolated DB per test (same pattern as connector-twitch-idem-db.test.js).
// ─────────────────────────────────────────────────────────────────────────────
let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `sc-idem-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ─────────────────────────────────────────────────────────────────────────────
// Synthetic scraper result — two tracks with known play counts (no null plays
// so both always produce a metric point), matching the shape that
// ingestSoundcloudDiscography / buildReleasesFromResult expects.
// ─────────────────────────────────────────────────────────────────────────────
function buildRawResult() {
  return {
    platform: 'SoundCloud',
    recent_posts: [
      { id: '2321029664', title: 'Hidden Gems', plays: 249220,
        url: 'https://soundcloud.com/octobersveryown/national-treasures-1' },
      { id: '2321029547', title: 'Rustic Intro',        plays:  48424,
        url: 'https://soundcloud.com/octobersveryown/rusty-intro-1' },
    ],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SC-IDEM-1 (DB): second ingest same capturedAt → release_metric_points DO NOTHING
// ─────────────────────────────────────────────────────────────────────────────
test('SC-IDEM-1 (DB): ingestSoundcloudDiscography twice same capturedAt → release_metric_points DO NOTHING (no duplicate rows)', async () => {
  freshDb();
  upsertAccount({ id: 'sc-idem-1', name: 'SoundCloud Idem Test 1' });

  const raw = buildRawResult();
  const CAPTURED_AT = '2026-06-11';

  // First ingest — inserts release rows + metric point rows.
  const r1 = await ingestSoundcloudDiscography('sc-idem-1', raw, { capturedAt: CAPTURED_AT });
  assert.ok(r1.ok, 'first ingest must succeed');
  assert.equal(r1.count, 2, 'first ingest should report 2 releases (one per unique track title)');

  const afterFirst = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM release_metric_points
      WHERE release_id IN (SELECT id FROM releases WHERE account_id = ?)
    `)
    .get('sc-idem-1');
  assert.equal(afterFirst.n, 2, `after first ingest: expected 2 release_metric_point rows, got ${afterFirst.n}`);

  // Second ingest — IDENTICAL raw result + SAME capturedAt → ON CONFLICT DO NOTHING.
  const r2 = await ingestSoundcloudDiscography('sc-idem-1', raw, { capturedAt: CAPTURED_AT });
  assert.ok(r2.ok, 'second ingest must succeed without throwing');

  const afterSecond = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM release_metric_points
      WHERE release_id IN (SELECT id FROM releases WHERE account_id = ?)
    `)
    .get('sc-idem-1');
  assert.equal(afterSecond.n, 2,
    `after second ingest same capturedAt: release_metric_points must NOT grow; ` +
    `expected 2, got ${afterSecond.n} — ON CONFLICT DO NOTHING must fire for platform_key='soundcloud'`);
});

// ─────────────────────────────────────────────────────────────────────────────
// SC-IDEM-1 (DB): new capturedAt appends new metric points (DO NOTHING is
// keyed on (release_id, platform_key, captured_at) — a new day is a new row).
// ─────────────────────────────────────────────────────────────────────────────
test('SC-IDEM-1 (DB): ingestSoundcloudDiscography on a different capturedAt → new release_metric_point rows appended', async () => {
  freshDb();
  upsertAccount({ id: 'sc-idem-2', name: 'SoundCloud Idem Test 2' });

  const raw = buildRawResult();

  await ingestSoundcloudDiscography('sc-idem-2', raw, { capturedAt: '2026-06-10' });
  await ingestSoundcloudDiscography('sc-idem-2', raw, { capturedAt: '2026-06-11' });

  const mpCount = getDb()
    .prepare(`
      SELECT COUNT(*) AS n FROM release_metric_points
      WHERE release_id IN (SELECT id FROM releases WHERE account_id = ?)
    `)
    .get('sc-idem-2');

  // 2 tracks × 2 distinct capturedAt → 4 metric point rows.
  assert.equal(mpCount.n, 4,
    `2 tracks × 2 distinct capturedAt days must produce 4 metric point rows; got ${mpCount.n}`);

  // Releases themselves must remain deduplicated (2 rows, not 4).
  const relCount = getDb()
    .prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?')
    .get('sc-idem-2');
  assert.equal(relCount.n, 2,
    `releases table must have exactly 2 rows (no cross-day duplicates); got ${relCount.n}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// SC-IDEM-1 (DB): platform_key column must be 'soundcloud' (lowercase)
// — not 'SoundCloud', 'SOUNDCLOUD', or any other casing.
// ─────────────────────────────────────────────────────────────────────────────
test('SC-IDEM-1 (DB): ingestSoundcloudDiscography writes platform_key="soundcloud" (lowercase) in release_metric_points', async () => {
  freshDb();
  upsertAccount({ id: 'sc-idem-3', name: 'SoundCloud Idem Test 3' });

  const raw = buildRawResult();
  await ingestSoundcloudDiscography('sc-idem-3', raw, { capturedAt: '2026-06-11' });

  const rows = getDb()
    .prepare(`
      SELECT DISTINCT rmp.platform_key
      FROM release_metric_points rmp
      JOIN releases r ON r.id = rmp.release_id
      WHERE r.account_id = ?
    `)
    .all('sc-idem-3');

  assert.ok(rows.length > 0, 'at least one release_metric_point row must exist after ingest');
  for (const row of rows) {
    assert.equal(row.platform_key, 'soundcloud',
      `platform_key must be lowercase 'soundcloud', got '${row.platform_key}'`);
  }
});
