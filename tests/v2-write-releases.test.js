'use strict';

// Releases / discography write-model: upsert idempotency, insert-only metric
// points, tracks, stream-import batch + idempotent re-import detection.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-releases-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const {
  buildReleaseKey,
  upsertRelease,
  upsertReleaseMetricPoint,
  setReleaseArtwork,
  upsertReleaseTrack,
  insertStreamImport,
  findStreamImportByHash,
} = require('../electron/v2/write-models/releases');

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

test('buildReleaseKey: prefers UPC > ISRC > normalized title', () => {
  assert.equal(buildReleaseKey({ upc: '00602', title: 'EP' }), 'upc:00602');
  assert.equal(buildReleaseKey({ isrc: 'USX1', title: 'EP' }), 'isrc:USX1');
  assert.equal(buildReleaseKey({ title: 'Amber Signal!' }), 'title:amber signal');
});

test('upsertRelease: same (account, canonical_key) upserts, never duplicates', () => {
  freshDb();
  upsertAccount({ id: 'acc-1', name: 'Artist' });
  const r1 = upsertRelease({ accountId: 'acc-1', title: 'EP', releaseType: 'ep', canonicalKey: 'title:ep' });
  const r2 = upsertRelease({ accountId: 'acc-1', title: 'EP (Deluxe)', releaseType: 'ep', canonicalKey: 'title:ep' });
  assert.equal(r2.id, r1.id);
  const rows = getDb().prepare('SELECT * FROM releases WHERE account_id=?').all('acc-1');
  assert.equal(rows.length, 1, 'no duplicate release');
  assert.equal(rows[0].title, 'EP (Deluxe)', 'title updated on upsert');
});

test('upsertRelease: a sparse re-import preserves a manually-set cover (artworkUrl)', () => {
  freshDb();
  upsertAccount({ id: 'acc-cover', name: 'Artist' });
  // First import (e.g. Spotify) creates the release with a real release_date.
  const r1 = upsertRelease({ accountId: 'acc-cover', title: 'EP', releaseType: 'ep',
    releaseDate: '2026-04-01', canonicalKey: 'title:ep' });
  // User uploads a manual cover → stored in payload_json.artworkUrl.
  setReleaseArtwork({ accountId: 'acc-cover', releaseId: r1.id, artworkUrl: 'file:///cover.png' });

  // A subsequent CSV import passes no payload (defaults to {}) and a null
  // release_date (as Apple does). Neither should wipe what's already stored.
  upsertRelease({ accountId: 'acc-cover', title: 'EP', releaseType: 'ep',
    releaseDate: null, canonicalKey: 'title:ep' });

  const row = getDb().prepare('SELECT * FROM releases WHERE id=?').get(r1.id);
  const payload = JSON.parse(row.payload_json || '{}');
  assert.equal(payload.artworkUrl, 'file:///cover.png', 'manual cover survives CSV re-import');
  assert.equal(row.release_date, '2026-04-01', 'null incoming release_date must not clobber a known one');
});

test('upsertRelease: Apple (null release_date) does not erase a Spotify-provided one', () => {
  freshDb();
  upsertAccount({ id: 'acc-rd', name: 'Artist' });
  // Spotify import provides the release_date.
  upsertRelease({ accountId: 'acc-rd', title: 'Single', releaseDate: '2026-03-15', canonicalKey: 'title:single' });
  // Apple import for the same release always emits a null release_date.
  upsertRelease({ accountId: 'acc-rd', title: 'Single', releaseDate: null, canonicalKey: 'title:single' });
  const row = getDb().prepare('SELECT * FROM releases WHERE account_id=? AND canonical_key=?').get('acc-rd', 'title:single');
  assert.equal(row.release_date, '2026-03-15', 'Spotify release_date survives a later Apple import');
});

test('upsertRelease: a non-null incoming release_date still updates the stored one', () => {
  freshDb();
  upsertAccount({ id: 'acc-rd2', name: 'Artist' });
  upsertRelease({ accountId: 'acc-rd2', title: 'Single', releaseDate: null, canonicalKey: 'title:single' });
  upsertRelease({ accountId: 'acc-rd2', title: 'Single', releaseDate: '2026-03-15', canonicalKey: 'title:single' });
  const row = getDb().prepare('SELECT * FROM releases WHERE account_id=? AND canonical_key=?').get('acc-rd2', 'title:single');
  assert.equal(row.release_date, '2026-03-15', 'a real release_date fills in a previously-null one');
});

test('upsertRelease: incoming payload keys win but untouched keys survive (merge)', () => {
  freshDb();
  upsertAccount({ id: 'acc-merge', name: 'Artist' });
  const r = upsertRelease({ accountId: 'acc-merge', title: 'EP', canonicalKey: 'title:ep',
    payload: { artworkUrl: 'file:///a.png', label: 'Indie' } });
  // Re-import touches only `label`; artworkUrl must persist.
  upsertRelease({ accountId: 'acc-merge', title: 'EP', canonicalKey: 'title:ep',
    payload: { label: 'Major' } });
  const row = getDb().prepare('SELECT * FROM releases WHERE id=?').get(r.id);
  const payload = JSON.parse(row.payload_json || '{}');
  assert.equal(payload.artworkUrl, 'file:///a.png', 'untouched payload key survives');
  assert.equal(payload.label, 'Major', 'incoming key wins on conflict');
});

test('upsertRelease: same title for two accounts does NOT collide', () => {
  freshDb();
  upsertAccount({ id: 'acc-a', name: 'A' });
  upsertAccount({ id: 'acc-b', name: 'B' });
  upsertRelease({ accountId: 'acc-a', title: 'September' });
  upsertRelease({ accountId: 'acc-b', title: 'September' });
  assert.equal(getDb().prepare('SELECT COUNT(*) n FROM releases').get().n, 2,
    'UNIQUE is per-account, so two artists can both own "September"');
});

test('upsertReleaseMetricPoint: insert-only, same captured_at is a no-op', () => {
  freshDb();
  upsertAccount({ id: 'acc-2', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-2', title: 'EP', canonicalKey: 'title:ep' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'spotify', capturedAt: '2026-05-18T00:00:00.000Z', streams: 100, source: 'imported' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'spotify', capturedAt: '2026-05-18T00:00:00.000Z', streams: 999, source: 'imported' });
  const rows = getDb().prepare('SELECT * FROM release_metric_points WHERE release_id=?').all(rel.id);
  assert.equal(rows.length, 1, 'same captured_at must not double-count');
  assert.equal(rows[0].streams, 100, 'first write wins (DO NOTHING)');
});

test('upsertReleaseMetricPoint: a new captured_at adds a second time-series point', () => {
  freshDb();
  upsertAccount({ id: 'acc-3', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-3', title: 'EP', canonicalKey: 'title:ep' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'spotify', capturedAt: '2026-05-11T00:00:00.000Z', streams: 90 });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'spotify', capturedAt: '2026-05-18T00:00:00.000Z', streams: 100 });
  const rows = getDb().prepare('SELECT * FROM release_metric_points WHERE release_id=? ORDER BY captured_at').all(rel.id);
  assert.equal(rows.length, 2, 'two snapshots = two points for weekly differencing');
});

test('upsertReleaseTrack: identity by (release_id, isrc), upserts in place', () => {
  freshDb();
  upsertAccount({ id: 'acc-4', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-4', title: 'EP', canonicalKey: 'title:ep' });
  const t1 = upsertReleaseTrack({ releaseId: rel.id, title: 'Track 1', isrc: 'ISRC1', trackNumber: 1 });
  const t2 = upsertReleaseTrack({ releaseId: rel.id, title: 'Track 1 (remaster)', isrc: 'ISRC1', trackNumber: 1 });
  assert.equal(t2.id, t1.id);
  const rows = getDb().prepare('SELECT * FROM release_tracks WHERE release_id=?').all(rel.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Track 1 (remaster)');
});

test('insertStreamImport + findStreamImportByHash: idempotent re-import detection', () => {
  freshDb();
  upsertAccount({ id: 'acc-5', name: 'Artist' });
  const before = findStreamImportByHash({ accountId: 'acc-5', fileHash: 'deadbeef' });
  assert.equal(before, null, 'no batch yet');
  const imp = insertStreamImport({ accountId: 'acc-5', service: 'spotify', sourceFile: 'songs.csv', fileHash: 'deadbeef', rowCount: 6 });
  assert.ok(imp.id);
  const found = findStreamImportByHash({ accountId: 'acc-5', fileHash: 'deadbeef' });
  assert.ok(found, 'importer can detect the same file was already imported');
  assert.equal(found.row_count, 6);
});
