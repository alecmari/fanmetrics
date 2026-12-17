'use strict';

// Track A4 — csv-reimport-idempotency hardening
// Pins: CSV import's file-hash backstop guarantees a second preview of the same
// file returns alreadyImported:true and a subsequent commitImport(token=null)
// is a no-op — no duplicate rows land in release_metric_points or daily_snapshots.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// ── Hermetic temp base ──────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-csv-reimport-'));

// Install the electron stub BEFORE requiring any module that touches electron.
// The pitching-ledger-store reads app.getPath('userData') at call time, so
// pointing it at TEST_BASE keeps everything hermetic.
require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  {
    app:          { getPath: () => TEST_BASE },
    BrowserWindow:{ getAllWindows: () => [] },
  },
};

const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');
const { upsertAccount, upsertPlatform }   = require('../../electron/v2/write-models/accounts');
const { buildPreview, commitImport }       = require('../../electron/csv-import/index');

// ── DB rotation helpers ─────────────────────────────────────────────────────
let _dbSeq = 0;
function freshDb() {
  closeDatabase();
  _dbSeq++;
  return bootstrap(path.join(TEST_BASE, `db-${_dbSeq}.sqlite`));
}

// ── Cleanup on process exit ─────────────────────────────────────────────────
process.on('exit', () => {
  try { closeDatabase(); }        catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── Spotify audience-timeline CSV (minimal valid format) ───────────────────
// Headers: date, listeners, monthly listeners, monthly active listeners,
//          super listeners, streams, playlist adds, saves, followers
const SPOTIFY_TIMELINE_CSV = [
  'date,listeners,monthly listeners,monthly active listeners,super listeners,streams,playlist adds,saves,followers',
  '2025-03-01,1200,18000,14000,42,2800,310,95,7400',
  '2025-03-02,1350,18200,14100,45,3100,320,102,7410',
  '2025-03-03,980,18100,13900,38,2200,290,78,7415',
].join('\n');

// ── Spotify songs (all-time) CSV ────────────────────────────────────────────
// Headers: song, release_date, streams, saves, listeners
const SPOTIFY_SONGS_CSV = [
  'song,release_date,streams,saves,listeners',
  'Track Alpha,2024-01-15,150000,,',
  'Track Beta,2024-03-22,98000,,',
].join('\n');

// ── Helper: write a temp CSV file ──────────────────────────────────────────
function writeTempCsv(name, content) {
  const csvPath = path.join(TEST_BASE, name);
  fs.writeFileSync(csvPath, content, 'utf8');
  return csvPath;
}

// ── Helper: count rows in a table ─────────────────────────────────────────
function countRows(tableName, accountId) {
  const db = getDb();
  if (accountId != null) {
    return db.prepare(`SELECT COUNT(*) as n FROM ${tableName} WHERE account_id = ?`).get(accountId).n;
  }
  return db.prepare(`SELECT COUNT(*) as n FROM ${tableName}`).get().n;
}

function countReleaseMetricPoints(accountId) {
  const db = getDb();
  return db.prepare(
    `SELECT COUNT(*) as n FROM release_metric_points rmp
     JOIN releases r ON r.id = rmp.release_id
     WHERE r.account_id = ?`
  ).get(accountId).n;
}

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: Spotify audience-timeline — full import then reimport is a no-op
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — Spotify audience-timeline: second buildPreview returns alreadyImported:true', () => {
  freshDb();
  const ACC_ID = 'acc-csv-01';
  upsertAccount({ id: ACC_ID, name: 'Test Artist' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'spotify', basePlatform: 'spotify' });

  const csvPath = writeTempCsv('spotify-timeline-01.csv', SPOTIFY_TIMELINE_CSV);

  // First preview + commit
  const preview1 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview1.ok, 'first buildPreview should succeed');
  assert.equal(preview1.preview.alreadyImported, false, 'first preview: not yet imported');
  assert.ok(preview1.token, 'first preview should produce a token');

  const commit1 = commitImport(ACC_ID, preview1.token);
  assert.ok(commit1.ok, 'first commitImport should succeed');
  assert.ok(commit1.imported > 0, `first commit should import rows, got imported=${commit1.imported}`);

  // Second preview of the SAME file — must detect the hash
  const preview2 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview2.ok, 'second buildPreview should succeed');
  assert.equal(preview2.preview.alreadyImported, true, 'second preview: alreadyImported must be true');
  assert.equal(preview2.token, null, 'second preview: token must be null for already-imported file');
});

test('GREEN — Spotify audience-timeline: commitImport(null) is a no-op, row counts unchanged', () => {
  freshDb();
  const ACC_ID = 'acc-csv-02';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 2' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'spotify', basePlatform: 'spotify' });

  const csvPath = writeTempCsv('spotify-timeline-02.csv', SPOTIFY_TIMELINE_CSV);

  // Import once
  const preview1 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview1.token, 'first preview must have a token');
  const commit1 = commitImport(ACC_ID, preview1.token);
  assert.ok(commit1.ok, 'first commitImport must succeed');

  // Capture snapshot counts after first import
  const snapshotCount1 = countRows('daily_snapshots', ACC_ID);
  assert.ok(snapshotCount1 > 0, `Expected snapshots after first import, got ${snapshotCount1}`);

  // Second preview returns null token, call commitImport(null)
  const preview2 = buildPreview(ACC_ID, csvPath);
  assert.equal(preview2.token, null, 'second preview token must be null');

  const commit2 = commitImport(ACC_ID, null);
  assert.ok(commit2.ok, 'commitImport(null) must return ok:true');
  assert.equal(commit2.imported, 0, 'commitImport(null) must import 0 rows');

  // Row counts must be unchanged
  const snapshotCount2 = countRows('daily_snapshots', ACC_ID);
  assert.equal(snapshotCount2, snapshotCount1,
    `daily_snapshots count must not grow on reimport: before=${snapshotCount1} after=${snapshotCount2}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: Spotify songs (all-time) — full import then reimport is a no-op
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — Spotify songs: second buildPreview returns alreadyImported:true', () => {
  freshDb();
  const ACC_ID = 'acc-csv-03';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 3' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'spotify', basePlatform: 'spotify' });

  const csvPath = writeTempCsv('spotify-songs-01.csv', SPOTIFY_SONGS_CSV);

  // First preview + commit
  const preview1 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview1.ok, 'first buildPreview ok');
  assert.equal(preview1.preview.alreadyImported, false, 'not yet imported');
  assert.ok(preview1.token, 'first preview has token');

  const commit1 = commitImport(ACC_ID, preview1.token);
  assert.ok(commit1.ok, 'first commit ok');
  assert.ok(commit1.imported > 0, `first commit should import rows, got ${commit1.imported}`);

  // Second preview
  const preview2 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview2.ok, 'second buildPreview ok');
  assert.equal(preview2.preview.alreadyImported, true, 'second preview: alreadyImported');
  assert.equal(preview2.token, null, 'second preview: token null');
});

test('GREEN — Spotify songs: no duplicate rows in release_metric_points on reimport', () => {
  freshDb();
  const ACC_ID = 'acc-csv-04';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 4' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'spotify', basePlatform: 'spotify' });

  const csvPath = writeTempCsv('spotify-songs-02.csv', SPOTIFY_SONGS_CSV);

  // First import
  const preview1 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview1.token);
  const commit1 = commitImport(ACC_ID, preview1.token);
  assert.ok(commit1.ok);

  const pointCount1 = countReleaseMetricPoints(ACC_ID);
  assert.ok(pointCount1 > 0, `Expected release_metric_points after first import, got ${pointCount1}`);

  // Second preview gives null token → commitImport(null)
  const preview2 = buildPreview(ACC_ID, csvPath);
  assert.equal(preview2.token, null);

  const commit2 = commitImport(ACC_ID, null);
  assert.ok(commit2.ok, 'null-token commit ok');
  assert.equal(commit2.imported, 0, 'null-token commit imports 0');

  const pointCount2 = countReleaseMetricPoints(ACC_ID);
  assert.equal(pointCount2, pointCount1,
    `release_metric_points must not grow on reimport: before=${pointCount1} after=${pointCount2}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: stream_imports ledger records exactly one entry per file
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — stream_imports ledger has exactly one row after import + reimport attempt', () => {
  freshDb();
  const ACC_ID = 'acc-csv-05';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 5' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'spotify', basePlatform: 'spotify' });

  const csvPath = writeTempCsv('spotify-songs-03.csv', SPOTIFY_SONGS_CSV);

  // First full import
  const preview1 = buildPreview(ACC_ID, csvPath);
  assert.ok(preview1.token);
  const commit1 = commitImport(ACC_ID, preview1.token);
  assert.ok(commit1.ok);

  const ledgerCount1 = getDb().prepare(
    'SELECT COUNT(*) as n FROM stream_imports WHERE account_id = ?'
  ).get(ACC_ID).n;
  assert.equal(ledgerCount1, 1, 'exactly one stream_imports row after first import');

  // Reimport attempt: preview gives null token, commitImport(null) is early-return
  const preview2 = buildPreview(ACC_ID, csvPath);
  assert.equal(preview2.token, null);
  const commit2 = commitImport(ACC_ID, null);
  assert.ok(commit2.ok);

  const ledgerCount2 = getDb().prepare(
    'SELECT COUNT(*) as n FROM stream_imports WHERE account_id = ?'
  ).get(ACC_ID).n;
  assert.equal(ledgerCount2, 1,
    `stream_imports must remain at 1 row after reimport, got ${ledgerCount2}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: two distinct files for the same account → two ledger entries (not deduped)
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — two distinct CSV files for same account produce two ledger rows', () => {
  freshDb();
  const ACC_ID = 'acc-csv-06';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 6' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'spotify', basePlatform: 'spotify' });

  // Two songs files with slightly different data
  const CSV_A = [
    'song,release_date,streams,saves,listeners',
    'Song A,2024-01-01,50000,,',
  ].join('\n');
  const CSV_B = [
    'song,release_date,streams,saves,listeners',
    'Song B,2024-06-01,75000,,',
  ].join('\n');

  const pathA = writeTempCsv('songs-a.csv', CSV_A);
  const pathB = writeTempCsv('songs-b.csv', CSV_B);

  const p1 = buildPreview(ACC_ID, pathA);
  assert.ok(p1.token);
  assert.ok(commitImport(ACC_ID, p1.token).ok);

  const p2 = buildPreview(ACC_ID, pathB);
  assert.ok(p2.token, 'distinct file should produce a new token');
  assert.equal(p2.preview.alreadyImported, false, 'distinct file should not be alreadyImported');
  assert.ok(commitImport(ACC_ID, p2.token).ok);

  const ledgerCount = getDb().prepare(
    'SELECT COUNT(*) as n FROM stream_imports WHERE account_id = ?'
  ).get(ACC_ID).n;
  assert.equal(ledgerCount, 2, `two distinct files → two ledger rows, got ${ledgerCount}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: alreadyImported is per-account — same file for a different account is fresh
// ═══════════════════════════════════════════════════════════════════════════
test('GREEN — same CSV file imported by account A does not block import by account B', () => {
  freshDb();
  const ACC_A = 'acc-csv-07a';
  const ACC_B = 'acc-csv-07b';
  upsertAccount({ id: ACC_A, name: 'Artist A' });
  upsertAccount({ id: ACC_B, name: 'Artist B' });
  upsertPlatform({ accountId: ACC_A, platformKey: 'spotify', basePlatform: 'spotify' });
  upsertPlatform({ accountId: ACC_B, platformKey: 'spotify', basePlatform: 'spotify' });

  const csvPath = writeTempCsv('spotify-shared.csv', SPOTIFY_SONGS_CSV);

  // Import for account A
  const pA = buildPreview(ACC_A, csvPath);
  assert.ok(pA.token);
  assert.ok(commitImport(ACC_A, pA.token).ok);

  // Preview the same file for account B — should NOT see alreadyImported:true
  const pB = buildPreview(ACC_B, csvPath);
  assert.ok(pB.ok);
  assert.equal(pB.preview.alreadyImported, false,
    'same file should be importable by a different account');
  assert.ok(pB.token, 'account B should receive a valid token for the same file');

  const commitB = commitImport(ACC_B, pB.token);
  assert.ok(commitB.ok, 'account B commit should succeed');
  assert.ok(commitB.imported > 0, `account B should import rows, got ${commitB.imported}`);
});
