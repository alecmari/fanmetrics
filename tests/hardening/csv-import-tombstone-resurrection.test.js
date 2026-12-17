'use strict';

// DEEP-013 resurrection (CSV path) — pins the fix that gives commitImport's
// release-creation loop a tombstone gate, mirroring sync-import's existing
// guard (electron/sync-import/index.js:670-675).
//
// BUG (pre-fix): commitImport's per-release loop (electron/csv-import/index.js
// commitImport, ~line 869) called upsertRelease() unconditionally for every row
// in a CSV/Apple Music import, with no isReleaseTombstoned() check. A release
// the user had deliberately DELETED via the Health data-fix flow (tombstoned in
// deleted_releases) would therefore be RESURRECTED the next time the same CSV
// (or any CSV naming that title) was re-imported.
//
// FIX: the release-creation loop now consults isReleaseTombstoned({ accountId,
// title, platformKey }) — using the SAME canonical metric platform key
// ('applemusic' for Apple) the metric points are keyed on — before calling
// upsertRelease, and skips the corresponding release_metric_points writes too.
//
// Harness pattern follows tests/hardening/csv-reimport-idempotency.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// ── Hermetic temp base ──────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'harden-csv-tombstone-'));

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
const {
  tombstoneRelease,
  isReleaseTombstoned,
} = require('../../electron/v2/write-models/releases');

// ── DB rotation helpers ─────────────────────────────────────────────────────
let _dbSeq = 0;
function freshDb() {
  closeDatabase();
  _dbSeq++;
  return bootstrap(path.join(TEST_BASE, `db-${_dbSeq}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); }        catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// Apple Music for Artists "songs" catalog CSV (headers: song, plays, avg.
// daily listeners, shazam count, purchases, radio spins).
function appleSongsCsv(rows) {
  const lines = ['song,plays,avg. daily listeners,shazam count,purchases,radio spins'];
  for (const r of rows) {
    lines.push(`${r.title},${r.plays},,,,`);
  }
  return lines.join('\n');
}

function writeTempCsv(name, content) {
  const csvPath = path.join(TEST_BASE, name);
  fs.writeFileSync(csvPath, content, 'utf8');
  return csvPath;
}

function releaseTitles(accountId) {
  return getDb().prepare('SELECT title FROM releases WHERE account_id=? ORDER BY title').all(accountId)
    .map((r) => r.title);
}

function countReleaseMetricPoints(accountId, title) {
  const db = getDb();
  return db.prepare(
    `SELECT COUNT(*) as n FROM release_metric_points rmp
     JOIN releases r ON r.id = rmp.release_id
     WHERE r.account_id = ? AND r.title = ?`
  ).get(accountId, title).n;
}

// ═══════════════════════════════════════════════════════════════════════════
// RED→GREEN: a tombstoned release is NOT resurrected by a CSV re-import
// ═══════════════════════════════════════════════════════════════════════════
test('commitImport: a deleted Apple release is NOT resurrected by a later CSV import', () => {
  freshDb();
  const ACC_ID = 'acc-csv-tomb-01';
  upsertAccount({ id: ACC_ID, name: 'Test Artist' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'applemusic', basePlatform: 'apple' });

  // 1. Tombstone "Waiting For Tonight" for this account on the applemusic
  // platform key — exactly what the Health data-fix flow records when the
  // user deletes a mis-attributed release that carried Apple Music data.
  const tomb = tombstoneRelease({ accountId: ACC_ID, title: 'Waiting For Tonight', platformKey: 'applemusic' });
  assert.equal(tomb.ok, true);
  assert.equal(isReleaseTombstoned({ accountId: ACC_ID, title: 'Waiting For Tonight', platformKey: 'applemusic' }), true);

  // 2. Import an Apple Music songs CSV that includes the tombstoned title AND
  // a legitimate new title.
  const csvPath = writeTempCsv('apple-tombstone-01.csv', appleSongsCsv([
    { title: 'Waiting For Tonight', plays: 5000 },
    { title: 'Real Song', plays: 1200 },
  ]));

  const preview = buildPreview(ACC_ID, csvPath, { service: 'apple' });
  assert.ok(preview.ok, 'buildPreview should succeed');
  assert.ok(preview.token, 'buildPreview should produce a token');
  // NOTE: buildPreview's diff (previewReleaseImport) is unaware of tombstones —
  // it only diffs against existing releases. Both titles look "new" at preview
  // time; the resurrection guard lives in commitImport, asserted below.
  assert.equal(preview.preview.newReleases, 2);

  const commit = commitImport(ACC_ID, preview.token);
  assert.ok(commit.ok, 'commitImport should succeed');
  assert.equal(commit.tombstoneSkipped, 1, 'commit must report exactly one tombstone-skipped release');

  // 3. The discography has "Real Song" but NEVER resurrects "Waiting For Tonight".
  assert.deepEqual(releaseTitles(ACC_ID), ['Real Song'],
    'tombstoned title must not be recreated; non-tombstoned title must still import');

  // 4. No metric points were written for the tombstoned title either — the
  // resurrection guard must skip ALL writes for that release, not just the
  // release row.
  assert.equal(countReleaseMetricPoints(ACC_ID, 'Waiting For Tonight'), 0,
    'no release_metric_points should exist for a tombstoned title');
  assert.equal(countReleaseMetricPoints(ACC_ID, 'Real Song'), 1,
    'the legitimate title should still get its metric point');
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: the guard is targeted — an unrelated tombstone does not block imports
// ═══════════════════════════════════════════════════════════════════════════
test('commitImport: a non-tombstoned title imports normally even when other tombstones exist', () => {
  freshDb();
  const ACC_ID = 'acc-csv-tomb-02';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 2' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'applemusic', basePlatform: 'apple' });

  // Tombstone an unrelated title so the table is non-empty.
  tombstoneRelease({ accountId: ACC_ID, title: 'Some Banned Title', platformKey: 'applemusic' });

  const csvPath = writeTempCsv('apple-tombstone-02.csv', appleSongsCsv([
    { title: 'A Perfectly Good Song', plays: 800 },
  ]));

  const preview = buildPreview(ACC_ID, csvPath, { service: 'apple' });
  assert.ok(preview.ok && preview.token);
  assert.equal(preview.preview.newReleases, 1);

  const commit = commitImport(ACC_ID, preview.token);
  assert.ok(commit.ok);
  assert.equal(commit.tombstoneSkipped, 0, 'no tombstone match → 0 skipped');
  assert.deepEqual(releaseTitles(ACC_ID), ['A Perfectly Good Song']);
});

// ═══════════════════════════════════════════════════════════════════════════
// GREEN: a wildcard ('*') tombstone also blocks a CSV re-import
// ═══════════════════════════════════════════════════════════════════════════
test('commitImport: a wildcard-platform tombstone blocks a CSV import on any platform', () => {
  freshDb();
  const ACC_ID = 'acc-csv-tomb-03';
  upsertAccount({ id: ACC_ID, name: 'Test Artist 3' });
  upsertPlatform({ accountId: ACC_ID, platformKey: 'applemusic', basePlatform: 'apple' });

  tombstoneRelease({ accountId: ACC_ID, title: 'Wildcard Blocked', platformKey: '*' });

  const csvPath = writeTempCsv('apple-tombstone-03.csv', appleSongsCsv([
    { title: 'Wildcard Blocked', plays: 300 },
  ]));

  const preview = buildPreview(ACC_ID, csvPath, { service: 'apple' });
  assert.ok(preview.ok && preview.token);
  // See note above: preview's diff doesn't consult tombstones; the guard is
  // enforced at commit time.
  assert.equal(preview.preview.newReleases, 1);

  const commit = commitImport(ACC_ID, preview.token);
  assert.ok(commit.ok);
  assert.equal(commit.tombstoneSkipped, 1);
  assert.deepEqual(releaseTitles(ACC_ID), []);
});
