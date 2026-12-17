'use strict';

// Phase D: source-of-streams end-to-end test.
// Verifies: ingest sources -> audience_sources rows -> loadSources segments
// -> re-import idempotent (no dup rows).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-sync-sources-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import/index');
const { loadSources } = require('../electron/v2/read-models/sources-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const STREAMING_PAYLOAD = {
  platform: 'amazon',
  capturedAt: '2026-06-08',
  releases: [
    { title: 'Test Track', isrc: 'USABC1234567', allTimeStreams: 50000, last7dStreams: 1200 },
  ],
  sources: {
    streamSources: [
      { source: 'Library',  percentage: 44 },
      { source: 'Browse',   percentage: 28 },
      { source: 'Playlist', percentage: 18 },
      { source: 'Station',  percentage: 10 },
    ],
  },
};

test('ingest sources: audience_sources rows are inserted correctly', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-1', name: 'Artist' });

  const preview = buildSyncPreview('acc-src-1', STREAMING_PAYLOAD);
  assert.ok(preview.ok, 'buildSyncPreview returns ok');
  assert.ok(preview.token, 'token is returned');
  assert.equal(preview.preview.newSources, 4, 'preview counts 4 source rows');

  const result = commitSyncImport('acc-src-1', preview.token);
  assert.ok(result.ok, 'commitSyncImport returns ok');

  const freshness = getDb().prepare(`
    SELECT account_id, platform_key, peer_id, source_tier, source_origin, capture_outcome, row_count
      FROM connection_freshness
     WHERE account_id = ? AND platform_key = ?
  `).get('acc-src-1', 'amazon');
  assert.equal(freshness.account_id, 'acc-src-1');
  assert.equal(freshness.peer_id, 'local-self');
  assert.equal(freshness.source_tier, 'streaming');
  assert.equal(freshness.source_origin, 'imported');
  assert.equal(freshness.capture_outcome, 'ok');
  assert.ok(freshness.row_count > 0, 'freshness heartbeat records rows captured');

  const rows = getDb().prepare(
    'SELECT source, percentage FROM audience_sources WHERE account_id=? ORDER BY percentage DESC'
  ).all('acc-src-1');
  assert.equal(rows.length, 4, 'exactly 4 audience_sources rows inserted');
  assert.equal(rows[0].source, 'Library', 'Library is first (highest pct)');
  assert.equal(rows[0].percentage, 44, 'Library percentage is 44');
});

test('loadSources: returns segments grouped by platform', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-2', name: 'Artist' });

  const preview = buildSyncPreview('acc-src-2', STREAMING_PAYLOAD);
  commitSyncImport('acc-src-2', preview.token);

  const vm = loadSources('acc-src-2');
  assert.ok(Array.isArray(vm.platforms), 'platforms is an array');
  assert.equal(vm.platforms.length, 1, 'one platform returned');

  const [plat] = vm.platforms;
  assert.equal(plat.platformKey, 'amazon', 'platformKey is amazon');
  assert.ok(Array.isArray(plat.segments), 'segments is an array');
  assert.equal(plat.segments.length, 4, '4 segments returned');
  assert.equal(plat.segments[0].source, 'Library', 'first segment is Library (highest pct)');
  assert.equal(plat.segments[0].pct, 44, 'Library pct is 44');
});

test('re-import is idempotent: no duplicate audience_sources rows', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-3', name: 'Artist' });

  const preview1 = buildSyncPreview('acc-src-3', STREAMING_PAYLOAD);
  commitSyncImport('acc-src-3', preview1.token);

  // Second import: different payload hash needed for token (update a value)
  const payload2 = {
    ...STREAMING_PAYLOAD,
    sources: {
      streamSources: [
        { source: 'Library',  percentage: 46 },
        { source: 'Browse',   percentage: 26 },
        { source: 'Playlist', percentage: 18 },
        { source: 'Station',  percentage: 10 },
      ],
    },
    capturedAt: '2026-06-08', // same capturedAt — tests upsert, not insert
    releases: [{ title: 'Test Track', isrc: 'USABC1234567', allTimeStreams: 51000 }],
  };
  const preview2 = buildSyncPreview('acc-src-3', payload2);
  commitSyncImport('acc-src-3', preview2.token);

  const rows = getDb().prepare(
    'SELECT source, percentage FROM audience_sources WHERE account_id=? ORDER BY source'
  ).all('acc-src-3');
  assert.equal(rows.length, 4, 'still exactly 4 rows after re-import (no duplicates)');

  const lib = rows.find((r) => r.source === 'Library');
  assert.ok(lib, 'Library row exists');
  assert.equal(lib.percentage, 46, 'latest-wins: Library updated to 46');
});

test('loadSources: returns empty platforms when no rows exist', () => {
  freshDb();
  upsertAccount({ id: 'acc-src-4', name: 'Artist' });

  const vm = loadSources('acc-src-4');
  assert.ok(Array.isArray(vm.platforms), 'platforms is an array');
  assert.equal(vm.platforms.length, 0, 'empty platforms when no rows');
});
