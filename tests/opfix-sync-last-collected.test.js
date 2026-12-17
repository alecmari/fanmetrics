'use strict';

// OPFIX polish — Sync "Last collected" for pitch platforms (G10 / sync-dp-stale,
// sync-submithub-no-last-collected). Consumed-layer test: drives loadSyncStatus
// directly and asserts the pitchPlatforms[].lastSyncedAt now surfaces the real
// capture-session timestamp from stream_imports, instead of NULL (SubmitHub,
// whose pitch_submissions dates are non-ISO relative strings) or a stale
// pitch-submission date (Daily Playlists).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-sync-lc-'));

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
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { insertStreamImport } = require('../electron/v2/write-models/releases');
const { loadSyncStatus } = require('../electron/v2/read-models/sync-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `opfix-sync-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-0000000lcol1';

function seedAccount() {
  upsertAccount({ id: A1, name: 'LC Artist' });
}

// Insert a pitch_submission with arbitrary (optionally non-ISO) date columns.
let _pitchSeq = 0;
function insertPitch({ accountId, platformKey, datePitched = null, dateResolved = null, status = 'pending' }) {
  const db = getDb();
  // id is INTEGER PRIMARY KEY → omit it so SQLite autoincrements. Unique track
  // titles avoid the (account, platform, …, track, date_pitched) UNIQUE clash.
  _pitchSeq++;
  db.prepare(`
    INSERT INTO pitch_submissions (account_id, platform_key, track_title, status, date_pitched, date_resolved)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(accountId, platformKey, `Track ${_pitchSeq}`, status, datePitched, dateResolved);
}

test('G10: SubmitHub last-collected falls back to stream_imports date when pitch dates are non-ISO', () => {
  freshDb();
  seedAccount();
  // SubmitHub pitches store relative human strings in the date columns — the read
  // model must NOT render those as a sync date.
  insertPitch({ accountId: A1, platformKey: 'submithub', dateResolved: 'Sep 22, 2025', status: 'accepted' });
  insertPitch({ accountId: A1, platformKey: 'submithub', dateResolved: 'a year ago', status: 'rejected' });
  // The capture session that collected SubmitHub ran with a real ISO timestamp.
  insertStreamImport({ accountId: A1, service: 'submithub', rowCount: 70, createdAt: '2026-06-16T04:15:51.445Z' });

  const r = loadSyncStatus(A1);
  const sh = r.pitchPlatforms.find((p) => p.platformKey === 'submithub');
  assert.ok(sh, 'submithub pitch platform present');
  assert.equal(sh.rowCount, 2, 'row count reflects the 2 pitch submissions');
  // BEFORE the fix this was null (non-ISO dates suppressed, no fallback) → the
  // view printed the bare word "Synced" in the date column.
  assert.equal(sh.lastSyncedAt, '2026-06-16T04:15:51.445Z',
    'last-collected surfaces the capture-session timestamp, not null');
});

test('G10: Daily Playlists last-collected prefers the newer stream_imports capture over a stale pitch date', () => {
  freshDb();
  seedAccount();
  // A pitch submitted 6 days ago (ISO) ...
  insertPitch({ accountId: A1, platformKey: 'dailyplaylists', datePitched: '2026-06-11', status: 'accepted' });
  // ... but the capture session ran ~22h ago (newer).
  insertStreamImport({ accountId: A1, service: 'dailyplaylists', rowCount: 176, createdAt: '2026-06-16T17:19:22.081Z' });

  const r = loadSyncStatus(A1);
  const dp = r.pitchPlatforms.find((p) => p.platformKey === 'dailyplaylists');
  assert.ok(dp, 'dailyplaylists pitch platform present');
  assert.equal(dp.lastSyncedAt, '2026-06-16T17:19:22.081Z',
    'the newer capture-session timestamp wins over the older pitch date');
});

test('G10: a pitch platform with neither an ISO pitch date nor an import stays null (honest)', () => {
  freshDb();
  seedAccount();
  insertPitch({ accountId: A1, platformKey: 'groover', dateResolved: 'two years ago', status: 'rejected' });
  // No stream_imports for groover.
  const r = loadSyncStatus(A1);
  const g = r.pitchPlatforms.find((p) => p.platformKey === 'groover');
  assert.ok(g, 'groover pitch platform present');
  assert.equal(g.lastSyncedAt, null, 'no ISO date and no capture import → honest null');
});
