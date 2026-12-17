'use strict';

// ACC-2 regression: pitching platforms must report 'synced' with real counts.
//
// The old sync-read-model queried MAX(created_at) on pitch_submissions, a column
// that does not exist (schema 007 only has date_pitched / date_resolved). The
// throw was swallowed by a bare catch, so EVERY pitch platform reported "never
// synced" despite hundreds of real rows. These tests pin the fixed behavior:
//   - a platform with rows → status 'synced', rowCount = number of pitches
//   - SubmitHub rows with NULL date_pitched still flip to 'synced' on count
//   - a platform with no rows → honest 'never'
//   - a non-ISO date string is not surfaced as lastSyncedAt

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-acc2-'));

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
const { loadSyncStatus } = require('../electron/v2/read-models/sync-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `acc2-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-00000000acc2';

function seedAccount(id) {
  getDb().prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, 'ACC2 Artist', null, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
}

function byKey(arr, key) {
  return arr.find((p) => p.platformKey === key);
}

test('ACC-2: submithub + dailyplaylists report synced with real counts', () => {
  freshDb();
  seedAccount(A1);

  // Daily Playlists: dated pitches.
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', curatorName: 'C1', playlistName: 'P1', trackTitle: 'Song A', datePitched: '2026-06-01', status: 'pending' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'dailyplaylists', curatorName: 'C2', playlistName: 'P2', trackTitle: 'Song A', datePitched: '2026-06-05', status: 'accepted' });
  // SubmitHub: NULL date_pitched (the real-world case that defeated the count).
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', curatorName: 'C3', trackTitle: 'Song B', datePitched: null, status: 'rejected' });
  upsertPitchSubmission({ accountId: A1, platformKey: 'submithub', curatorName: 'C4', trackTitle: null, datePitched: null, status: 'pending' });

  const vm = loadSyncStatus(A1);
  const dp = byKey(vm.pitchPlatforms, 'dailyplaylists');
  const sh = byKey(vm.pitchPlatforms, 'submithub');
  const gr = byKey(vm.pitchPlatforms, 'groover');

  assert.equal(dp.status, 'synced', 'dailyplaylists is synced');
  assert.equal(dp.rowCount, 2, 'dailyplaylists count = 2');
  assert.equal(dp.lastSyncedAt, '2026-06-05', 'dailyplaylists surfaces its latest ISO date');

  assert.equal(sh.status, 'synced', 'submithub is synced even with NULL date_pitched');
  assert.equal(sh.rowCount, 2, 'submithub count = 2');

  // Groover has no rows → honest 'never' (we never fabricate connectivity).
  assert.equal(gr.status, 'never', 'groover with no rows stays never');
  assert.equal(gr.rowCount, 0, 'groover count = 0');
});

test('SPS-2: a non-ISO date that sorts above ISO does not mask a real ISO date', () => {
  // A platform mixing formats: one real ISO date and one garbage relative
  // string ("Sep 25, 2025"). Lexicographically "Sep…" > "2026-…" ('S' > '2'),
  // so a plain MAX(COALESCE(...)) would return the garbage and the downstream
  // ISO guard would null it out — masking the genuine ISO date. The GLOB-guarded
  // MAX must pick the ISO value.
  freshDb();
  seedAccount(A1);
  const db = getDb();
  // Garbage relative date in date_resolved (sorts high lexicographically).
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, 'dailyplaylists', 'Cur', '', 'T1', '', 'Sep 25, 2025', 'rejected', 'import', '{}')
  `).run(A1);
  // Real ISO date.
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, 'dailyplaylists', 'Cur2', '', 'T2', '2026-06-05', NULL, 'accepted', 'import', '{}')
  `).run(A1);

  const vm = loadSyncStatus(A1);
  const dp = byKey(vm.pitchPlatforms, 'dailyplaylists');
  assert.equal(dp.status, 'synced', 'synced on row presence');
  assert.equal(dp.rowCount, 2, 'count spans both rows');
  assert.equal(dp.lastSyncedAt, '2026-06-05', 'ISO date wins over the lexicographically-larger garbage');
});

test('ACC-2: a non-ISO date string is not surfaced as lastSyncedAt', () => {
  freshDb();
  seedAccount(A1);
  // Legacy SubmitHub data stored relative strings in date columns.
  getDb().prepare(`
    INSERT INTO pitch_submissions
      (account_id, platform_key, curator_name, playlist_name, track_title,
       date_pitched, date_resolved, status, source, payload_json)
    VALUES (?, 'submithub', 'Cur', '', 'T', '', 'a year ago', 'rejected', 'import', '{}')
  `).run(A1);

  const vm = loadSyncStatus(A1);
  const sh = byKey(vm.pitchPlatforms, 'submithub');
  assert.equal(sh.status, 'synced', 'still synced on row presence');
  assert.equal(sh.rowCount, 1);
  assert.equal(sh.lastSyncedAt, null, 'garbage relative date is suppressed, not shown');
});
