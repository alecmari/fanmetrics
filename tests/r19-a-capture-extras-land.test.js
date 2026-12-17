'use strict';

// 1.9 Plan A, Task 11 (R17) — a capture that carries extras writes rows to all
// five extras tables when it goes through the real import entry
// (electron/sync-import/index.js: buildSyncPreview → commitSyncImport), into a
// temporary database of this test's own. Nothing here opens the owner's data
// folder or contacts a server: `electron.app.getPath` points at a temp folder
// and every input is a RECORDED response body already used by
// tests/opt-u22-capture-extras.test.js.
//
// The extras span two platforms (Apple carries milestones, placements, Shazam
// and album figures; Spotify carries the per-song window stats), and one
// capture payload is one platform, so "the payload with extras" is the pair
// the U22 test builds: the Apple replay plus its recorded station breakouts,
// and the Spotify replay.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-a-extras-land-'));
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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, log: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const apple = require('../electron/capture/shapers/apple');
const spotify = require('../electron/capture/shapers/spotify');
const { replayFixtures, toShaperEvent } = require('./helpers/capture-replay-fixtures.js');
const STATIONS = require('./fixtures/opt-u22-apple-stations.json');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ARTIST = 'Sample Artist B'; // the scrubbed identity the replay fixtures carry
const ACCOUNT = 'acc-r19-a-extras';

// Same construction as tests/opt-u22-capture-extras.test.js `payloadFor`.
function payloadFor(shaper, platform, extra = []) {
  const st = shaper.createState();
  for (const { envelope } of replayFixtures(platform)) shaper.shape(toShaperEvent(envelope), st);
  for (const e of extra) shaper.shape(e, st);
  const p = shaper.buildPayload(st);
  p.source_origin = 'passive';
  return p;
}
const stationEvents = () => STATIONS.events.map((e) => ({ url: e.url, json: e.json }));
const PAYLOAD_WITH_EXTRAS = [
  payloadFor(apple, 'apple', stationEvents()),
  payloadFor(spotify, 'spotify'),
];

function importFixture(payloads) {
  closeDatabase();
  const dbFile = path.join(TEST_BASE, 'extras.sqlite');
  assert.ok(dbFile.startsWith(TEST_BASE), 'the database is this test\'s own temp file');
  bootstrap(dbFile);
  upsertAccount({ id: ACCOUNT, name: ARTIST });
  for (const payload of payloads) {
    const pv = buildSyncPreview(ACCOUNT, payload);
    assert.ok(!pv.error, pv.error);
    const res = commitSyncImport(ACCOUNT, pv.token);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
  }
  return getDb();
}

function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id = ?`).get(ACCOUNT).n;
}

test('a capture payload with extras writes rows to all five extras tables', () => {
  const db = importFixture(PAYLOAD_WITH_EXTRAS);
  for (const t of ['release_window_stats', 'platform_milestones', 'platform_placements', 'shazam_counts', 'catalog_album_stats'])
    assert.ok(count(db, t) > 0, t);
});
