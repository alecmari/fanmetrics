'use strict';

// CREATIVE EDGE-CASE — category 1: re-sync idempotency / dedup across ALL domains.
//
// Probes what smoke can't: importing the SAME normalized sync payload twice must
// be a no-op (file-hash ledger short-circuit), and re-importing a CHANGED payload
// (new content hash, same conflict keys) must UPSERT in place — never duplicate.
// Covers all four streaming write surfaces in one payload (releases + metric
// points + demographics + geo + sources) plus the separate pitching payload.
//
// REAL CONTRACTS encoded here:
//  - stream_imports.file_hash is the idempotency key: an exact re-import adds 0
//    rows anywhere and commitSyncImport reports alreadyImported.
//  - audience_demographics UNIQUE(account,platform,captured_at,dimension,bucket),
//    audience_geo UNIQUE(account,platform,captured_at,scope,code,name),
//    audience_sources UNIQUE(account,platform,captured_at,source),
//    pitch_submissions UNIQUE(account,platform,curator,playlist,track,date) all
//    hold under a changed-value re-import (latest-wins, no dup).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-resync-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import/index');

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

function counts(accountId) {
  const db = getDb();
  const one = (sql) => db.prepare(sql).get(accountId).n;
  return {
    releases: one('SELECT COUNT(*) n FROM releases WHERE account_id=?'),
    points: db.prepare(
      'SELECT COUNT(*) n FROM release_metric_points rmp JOIN releases r ON r.id=rmp.release_id WHERE r.account_id=?'
    ).get(accountId).n,
    demographics: one('SELECT COUNT(*) n FROM audience_demographics WHERE account_id=?'),
    geo: one('SELECT COUNT(*) n FROM audience_geo WHERE account_id=?'),
    sources: one('SELECT COUNT(*) n FROM audience_sources WHERE account_id=?'),
    pitches: one('SELECT COUNT(*) n FROM pitch_submissions WHERE account_id=?'),
    imports: one('SELECT COUNT(*) n FROM stream_imports WHERE account_id=?'),
  };
}

function streamingPayload() {
  return {
    platform: 'spotify',
    capturedAt: '2026-06-08',
    releases: [{ title: 'Aurora', isrc: 'USRC10000001', allTimeStreams: 18998, last7dStreams: 372 }],
    demographics: {
      gender: { male: 55, female: 40, nonbinary: 5 },
      age: { '18-24': 24, '25-34': 37, '35-44': 13 },
    },
    geo: {
      countries: [
        { code: 'US', name: 'United States', listeners: 1252, activeListeners: 784, activePct: 63 },
        { code: 'GB', name: 'United Kingdom', listeners: 168 },
      ],
      cities: [{ name: 'New York', region: 'NY', listeners: 420 }],
    },
    sources: {
      streamSources: [
        { source: 'Library', percentage: 44 },
        { source: 'Browse', percentage: 41 },
        { source: 'Playlist', percentage: 15 },
      ],
    },
  };
}

function importPayload(accountId, payload) {
  const preview = buildSyncPreview(accountId, payload);
  return { preview, result: commitSyncImport(accountId, preview.token) };
}

test('re-sync: full streaming payload lands the expected rows in every table', () => {
  freshDb();
  upsertAccount({ id: 'acc-r1', name: 'Artist' });

  const { preview, result } = importPayload('acc-r1', streamingPayload());
  assert.ok(preview.ok && preview.token, 'preview ok with a token');
  assert.equal(preview.preview.newSources, 3, 'preview counts 3 source rows');
  assert.equal(preview.preview.newDemographics, 6, 'preview counts 6 demographic rows (3 gender + 3 age)');
  assert.equal(preview.preview.newGeo, 3, 'preview counts 3 geo rows (2 countries + 1 city)');
  assert.ok(result.ok, 'commit ok');

  const c = counts('acc-r1');
  assert.equal(c.releases, 1, '1 release');
  assert.equal(c.points, 1, '1 metric point');
  assert.equal(c.demographics, 6, '6 demographic rows');
  assert.equal(c.geo, 3, '3 geo rows');
  assert.equal(c.sources, 3, '3 source rows');
  assert.equal(c.imports, 1, '1 ledger row');
});

test('re-sync: an EXACT re-import is a no-op (file-hash ledger short-circuit)', () => {
  freshDb();
  upsertAccount({ id: 'acc-r2', name: 'Artist' });

  importPayload('acc-r2', streamingPayload());
  const before = counts('acc-r2');

  // Same bytes → same content hash → buildSyncPreview reports alreadyImported,
  // token is null, and commit is a no-op.
  const preview2 = buildSyncPreview('acc-r2', streamingPayload());
  assert.ok(preview2.ok, 'second preview still ok');
  assert.equal(preview2.token, null, 'no token issued for an already-imported payload');
  assert.equal(preview2.preview.alreadyImported, true, 'preview flags alreadyImported');

  const result2 = commitSyncImport('acc-r2', preview2.token);
  assert.ok(result2.ok, 'no-op commit returns ok');
  assert.equal(result2.imported, 0, 'no rows imported on the no-op commit');

  const after = counts('acc-r2');
  assert.deepEqual(after, before, 'no row counts changed anywhere on exact re-import');
});

test('re-sync: a CHANGED payload upserts in place (latest-wins, no duplicate rows)', () => {
  freshDb();
  upsertAccount({ id: 'acc-r3', name: 'Artist' });

  importPayload('acc-r3', streamingPayload());

  // Same conflict keys (same capturedAt/platform/buckets/sources/geo), changed
  // VALUES → new content hash → recommit → every upsert overwrites in place.
  const changed = streamingPayload();
  changed.releases[0].allTimeStreams = 19500;
  changed.demographics.gender.male = 53;
  changed.geo.countries[0].listeners = 1300;
  changed.sources.streamSources[0].percentage = 46;

  const { preview, result } = importPayload('acc-r3', changed);
  assert.ok(preview.token, 'changed payload issues a new token (different hash)');
  assert.ok(result.ok, 'changed commit ok');

  const c = counts('acc-r3');
  assert.equal(c.releases, 1, 'still 1 release (same canonical key)');
  assert.equal(c.points, 1, 'still 1 metric point (same captured_at, replace mode)');
  assert.equal(c.demographics, 6, 'still 6 demographic rows (upsert, no dup)');
  assert.equal(c.geo, 3, 'still 3 geo rows (upsert, no dup)');
  assert.equal(c.sources, 3, 'still 3 source rows (upsert, no dup)');
  assert.equal(c.imports, 2, 'two ledger rows: the audit log records both distinct imports');

  // Latest value won where it changed.
  const lib = getDb().prepare(
    "SELECT percentage FROM audience_sources WHERE account_id=? AND source='Library'"
  ).get('acc-r3');
  assert.equal(lib.percentage, 46, 'Library source updated to the latest percentage');
  const male = getDb().prepare(
    "SELECT pct FROM audience_demographics WHERE account_id=? AND dimension='gender' AND bucket='male'"
  ).get('acc-r3');
  assert.equal(male.pct, 53, 'male gender pct updated to the latest value');
});

test('re-sync: pitching payload is idempotent and resolves status in place', () => {
  freshDb();
  upsertAccount({ id: 'acc-r4', name: 'Artist' });

  const pitching = {
    platform: 'groover',
    kind: 'pitching',
    capturedAt: '2026-06-08',
    submissions: [
      { curatorName: 'Jane Curator', playlistName: 'Indie Picks', trackTitle: 'Aurora', datePitched: '2026-05-01', status: 'pending', credits: 2 },
    ],
  };

  importPayload('acc-r4', pitching);
  assert.equal(counts('acc-r4').pitches, 1, '1 pitch row after first import');

  // Exact re-import → ledger short-circuit, no dup.
  const p2 = buildSyncPreview('acc-r4', pitching);
  assert.equal(p2.token, null, 'exact pitching re-import issues no token');
  commitSyncImport('acc-r4', p2.token);
  assert.equal(counts('acc-r4').pitches, 1, 'still 1 pitch row after exact re-import');

  // Same natural key, resolved status → new hash → upsert updates in place.
  const resolved = JSON.parse(JSON.stringify(pitching));
  resolved.submissions[0].status = 'accepted';
  resolved.submissions[0].feedback = 'Added to the playlist!';
  resolved.submissions[0].dateResolved = '2026-05-09';
  const { result } = importPayload('acc-r4', resolved);
  assert.ok(result.ok, 'resolved pitching commit ok');

  assert.equal(counts('acc-r4').pitches, 1, 'still 1 pitch row after resolution (no dup)');
  const row = getDb().prepare('SELECT status, feedback FROM pitch_submissions WHERE account_id=?').get('acc-r4');
  assert.equal(row.status, 'accepted', 'status resolved to accepted in place');
  assert.equal(row.feedback, 'Added to the playlist!', 'feedback stored on resolution');
});
