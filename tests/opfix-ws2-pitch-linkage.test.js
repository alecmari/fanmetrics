'use strict';

// Through-line B — pitch ↔ release linkage. Covers:
//   1. forward-resolution in upsertPitchSubmission (cover/feat-aware), incl. the
//      husk-avoidance (prefer a release with metric points), and no-match → null
//   2. the migration-025 backfill of pre-existing NULL rows
//   3. placement-impact surfacing a cover-titled pitch that exact-title matching
//      would have dropped (the through-line B payoff)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-ws2-'));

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
const { upsertPitchSubmission } = require('../electron/v2/write-models/pitches');
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');

const MIGRATION_SQL = fs.readFileSync(
  path.join(__dirname, '../electron/v2/db/schema/025_backfill_pitch_release_id.sql'), 'utf8'
);

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `ws2-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-10T00:00:00Z';
const A1 = 'aaaaaaaa-0000-0000-0000-00000000ws02';

function seedAccount() {
  getDb().prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(A1, 'WS2 Artist', null, NOW, NOW);
}
function seedRelease(id, title, canonicalKey, createdAt) {
  getDb().prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
  `).run(id, A1, title, canonicalKey || `title:${id}`, createdAt || NOW, NOW);
}
function seedPoint(releaseId, platformKey, capturedAt, streams) {
  getDb().prepare(`
    INSERT OR IGNORE INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, ?, ?, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

test('forward-resolution: cover/feat title links to the right release', () => {
  freshDb();
  seedAccount();
  seedRelease('rel-lanterns', 'Paper Lanterns');
  seedRelease('rel-sept', 'September (feat. Ava Lindqvist)');
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', curatorName: 'C', trackTitle: 'Paper Lanterns (Old Band Cover)', status: 'pending' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', curatorName: 'D', playlistName: 'P', trackTitle: 'September', datePitched: '2026-06-01', status: 'pending' });
  const rows = getDb().prepare('SELECT track_title, release_id FROM pitch_submissions WHERE account_id=?').all(A1);
  const byTitle = Object.fromEntries(rows.map((r) => [r.track_title, r.release_id]));
  assert.equal(byTitle['Paper Lanterns (Old Band Cover)'], 'rel-lanterns', 'cover suffix stripped → matches base release');
  assert.equal(byTitle['September'], 'rel-sept', 'bare title matches the (feat.) release');
});

test('forward-resolution: prefers a populated release over a 0-stream husk', () => {
  freshDb();
  seedAccount();
  seedRelease('rel-real', 'Marlow', 'title:marlow', '2026-01-01T00:00:00Z');
  seedRelease('rel-husk', 'Marlow', 'pandora-track:TR:1', '2026-02-01T00:00:00Z');
  seedPoint('rel-real', 'spotify', '2026-06-01', 1000); // only the real one has data
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', curatorName: 'C', trackTitle: 'Marlow', status: 'pending' });
  const row = getDb().prepare('SELECT release_id FROM pitch_submissions WHERE account_id=?').get(A1);
  assert.equal(row.release_id, 'rel-real', 'links to the release carrying metric points, never the husk');
});

test('forward-resolution: an unmatched title leaves release_id NULL (honest)', () => {
  freshDb();
  seedAccount();
  seedRelease('rel-x', 'Alpha');
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', curatorName: 'C', trackTitle: 'Totally Different Song', status: 'pending' });
  const row = getDb().prepare('SELECT release_id FROM pitch_submissions WHERE account_id=?').get(A1);
  assert.equal(row.release_id, null, 'no fabricated link when nothing matches');
});

test('migration 025: backfills pre-existing NULL release_id rows idempotently', () => {
  freshDb();
  seedAccount();
  seedRelease('rel-green', 'Amber Signal');
  // Insert a raw NULL-release_id row (simulating a legacy capture).
  getDb().prepare(`
    INSERT INTO pitch_submissions
      (account_id, release_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status, source, payload_json)
    VALUES (?, NULL, 'dailyplaylists', 'Cur', 'PL', 'Amber Signal', '2026-05-01', 'accepted', 'import', '{}')
  `).run(A1);
  getDb().exec(MIGRATION_SQL);
  const after = getDb().prepare('SELECT release_id FROM pitch_submissions WHERE account_id=?').get(A1);
  assert.equal(after.release_id, 'rel-green', 'NULL row linked by title');
  // Idempotent: a second run changes nothing.
  getDb().exec(MIGRATION_SQL);
  const again = getDb().prepare('SELECT release_id FROM pitch_submissions WHERE account_id=?').get(A1);
  assert.equal(again.release_id, 'rel-green');
});

test('placement-impact: a cover-titled accepted pitch surfaces via release_id', () => {
  freshDb();
  seedAccount();
  seedRelease('rel-eob', 'Middle of Nowhere');
  // Daily snapshot anchor + a stream series spanning the placement window.
  getDb().prepare('INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, payload_json) VALUES (?,?,?,?,?,?)')
    .run(A1, 'spotify', 'spotify', '2026-06-10', NOW, '{}');
  for (const [d, s] of [['2026-05-20', 1000], ['2026-05-27', 1200], ['2026-06-03', 2000], ['2026-06-10', 2600]]) {
    seedPoint('rel-eob', 'spotify', d + 'T00:00:00Z', s);
  }
  // Accepted pitch with a COVER title that exact-title matching would drop.
  upsertPitchSubmission({
    accountId: A1, platformKey: 'submithub', curatorName: 'C', playlistName: 'Indie',
    trackTitle: 'Middle of Nowhere (Old Band Cover)', datePitched: '2026-05-25',
    dateResolved: '2026-05-27', status: 'accepted',
  });
  const hub = loadTrendsHub(A1, { rangeDays: 0 });
  const pi = hub.modules.placementImpact;
  assert.ok(pi && Array.isArray(pi.rows) && pi.rows.length >= 1,
    'cover-titled placement surfaces via the backfilled release_id');
  assert.equal(pi.rows[0].releaseTitle, 'Middle of Nowhere');
});
