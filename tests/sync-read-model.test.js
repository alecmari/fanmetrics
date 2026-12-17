'use strict';

// Sync-status read model tests (S6 surfaces, CONTRACT 3).
// Exercises loadSyncStatus(accountId) from sync-read-model.js.
// Covers: empty DB / missing account / archived account, EMPTY singleton
// isolation, canonical 5-service presence, synced/stale/never status anchoring
// on account's own MAX(created_at) — NOT wall-clock.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-read-model-'));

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
const {
  insertStreamImport, upsertRelease, upsertReleaseMetricPoint,
} = require('../electron/v2/write-models/releases');
const { loadSyncStatus, EMPTY_SYNC } = require('../electron/v2/read-models/sync-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `sync-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = 'aaaaaaaa-0000-0000-0000-0000000sync1';
// HARD-034: soundcloud added to the canonical streaming set.
const CANONICAL_SERVICES = ['spotify', 'apple', 'amazon', 'pandora', 'youtube', 'soundcloud'];

// ---------------------------------------------------------------------------
// Empty / missing / archived states
// ---------------------------------------------------------------------------

test('sync: missing account returns EMPTY spread with all canonical services as never', () => {
  freshDb();
  const result = loadSyncStatus('aaaaaaaa-0000-0000-0000-00000000ffff');
  assert.ok(Array.isArray(result.platforms), 'platforms is an array');
  // HARD-034: canonical set is now 6 (soundcloud added).
  assert.equal(result.platforms.length, CANONICAL_SERVICES.length, 'all canonical services present');
  assert.deepEqual(
    result.platforms.map(p => p.platformKey),
    CANONICAL_SERVICES,
    'platforms ordered canonically'
  );
  for (const p of result.platforms) {
    assert.equal(p.status, 'never', `${p.platformKey} status is never`);
    assert.equal(p.lastSyncedAt, null);
    assert.equal(p.rowCount, 0);
    assert.equal(p.importCount, 0);
  }
  assert.equal(result.lastSyncedAt, null);
  assert.equal(result.totalImports, 0);
  assert.equal(result.syncedCount, 0);
  closeDatabase();
});

test('sync: archived account returns EMPTY spread', () => {
  freshDb();
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived', now, now, now);
  const result = loadSyncStatus(A1);
  assert.equal(result.totalImports, 0);
  assert.equal(result.syncedCount, 0);
  for (const p of result.platforms) {
    assert.equal(p.status, 'never');
  }
  closeDatabase();
});

test('sync: active account with no imports returns all-never EMPTY spread', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Fresh Artist' });
  const result = loadSyncStatus(A1);
  assert.equal(result.totalImports, 0);
  assert.equal(result.syncedCount, 0);
  assert.equal(result.lastSyncedAt, null);
  assert.equal(result.platforms.length, CANONICAL_SERVICES.length);
  for (const p of result.platforms) {
    assert.equal(p.status, 'never', `${p.platformKey} should be never`);
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// EMPTY singleton isolation — each call returns a fresh object
// ---------------------------------------------------------------------------

test('sync: returned spread is not the frozen singleton (mutation isolation)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  const r1 = loadSyncStatus(A1);
  const r2 = loadSyncStatus(A1);
  assert.ok(r1 !== EMPTY_SYNC, 'result is not the frozen singleton itself');
  assert.ok(r1 !== r2, 'each call returns a fresh object');
  // Mutating r1 must not bleed into r2 or the frozen constant.
  r1.totalImports = 9999;
  const r3 = loadSyncStatus(A1);
  assert.equal(r3.totalImports, 0, 'mutation of prior result does not affect subsequent calls');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Status anchoring: 'synced' when within 7 days of MAX(created_at), else 'stale'
// The anchor is the account's OWN latest import — NOT wall-clock.
// ---------------------------------------------------------------------------

test('sync: service within 7 days of account anchor → synced', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // anchor = apple's import (the latest across all services)
  // spotify imported 3 days before apple → within 7d → synced
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 100, createdAt: '2025-01-10T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'apple',   rowCount: 200, createdAt: '2025-01-13T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  const spotify = r.platforms.find(p => p.platformKey === 'spotify');
  const apple   = r.platforms.find(p => p.platformKey === 'apple');
  assert.equal(spotify.status, 'synced', 'spotify is 3 days before anchor → synced');
  assert.equal(apple.status,   'synced', 'apple IS the anchor → synced (diff=0)');
  assert.equal(r.syncedCount, 2, 'both spotify and apple count toward syncedCount');
  assert.equal(r.totalImports, 2);
  assert.equal(r.lastSyncedAt, '2025-01-13T00:00:00.000Z', 'lastSyncedAt = MAX across all services');
  closeDatabase();
});

test('sync: service more than 7 days before account anchor → stale', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // amazon imported 10 days before apple's anchor → stale
  insertStreamImport({ accountId: A1, service: 'amazon', rowCount: 50,  createdAt: '2025-01-01T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'apple',  rowCount: 200, createdAt: '2025-01-11T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  const amazon = r.platforms.find(p => p.platformKey === 'amazon');
  const apple  = r.platforms.find(p => p.platformKey === 'apple');
  assert.equal(amazon.status, 'stale', 'amazon is 10 days before anchor → stale');
  assert.equal(apple.status,  'synced', 'apple is the anchor → synced');
  closeDatabase();
});

test('sync: exactly 7 days before anchor → synced (boundary inclusive)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // pandora exactly 7 days before the anchor
  insertStreamImport({ accountId: A1, service: 'pandora', rowCount: 75, createdAt: '2025-03-01T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 200, createdAt: '2025-03-08T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  const pandora = r.platforms.find(p => p.platformKey === 'pandora');
  assert.equal(pandora.status, 'synced', 'exactly 7 days before anchor is within the 7-day window → synced');
  closeDatabase();
});

test('sync: anchor is own data, not wall-clock — old account stays consistent', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Old Artist' });
  // ALL imports from 2020 — if wall-clock were used, all would be stale.
  // With anchor=own MAX, the newest service (spotify) is 0 days from anchor → synced.
  // apple is 3 days before spotify → synced.
  // amazon is 30 days before spotify → stale.
  insertStreamImport({ accountId: A1, service: 'amazon',  rowCount: 100, createdAt: '2020-01-01T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'apple',   rowCount: 100, createdAt: '2020-01-28T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 100, createdAt: '2020-01-31T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  const spotify = r.platforms.find(p => p.platformKey === 'spotify');
  const apple   = r.platforms.find(p => p.platformKey === 'apple');
  const amazon  = r.platforms.find(p => p.platformKey === 'amazon');
  assert.equal(spotify.status, 'synced', 'spotify (the anchor) → synced regardless of calendar age');
  assert.equal(apple.status,   'synced', 'apple 3d before anchor → synced');
  assert.equal(amazon.status,  'stale',  'amazon 30d before anchor → stale');
  // pandora and youtube have no imports → never
  const pandora = r.platforms.find(p => p.platformKey === 'pandora');
  const youtube = r.platforms.find(p => p.platformKey === 'youtube');
  assert.equal(pandora.status, 'never');
  assert.equal(youtube.status, 'never');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// rowCount, importCount, lastSyncedAt per service
// ---------------------------------------------------------------------------

test('sync: latest rowCount surfaced; importCount counts all imports for service', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // Two spotify imports: rowCount should be from the LATEST one.
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 50,  createdAt: '2026-04-01T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 120, createdAt: '2026-04-05T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'apple',   rowCount: 80,  createdAt: '2026-04-05T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  const spotify = r.platforms.find(p => p.platformKey === 'spotify');
  assert.equal(spotify.rowCount,    120, 'rowCount = latest import\'s row_count');
  assert.equal(spotify.importCount, 2,   'importCount = total number of imports for service');
  assert.equal(spotify.lastSyncedAt, '2026-04-05T00:00:00.000Z');
  assert.equal(r.totalImports, 3, 'totalImports = total stream_imports rows for account');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Canonical ordering and never-status services appear in output
// ---------------------------------------------------------------------------

test('sync: all canonical services always present in canonical order even when only 1 has data', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  insertStreamImport({ accountId: A1, service: 'pandora', rowCount: 10, createdAt: '2026-03-01T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  assert.equal(r.platforms.length, CANONICAL_SERVICES.length);
  assert.deepEqual(
    r.platforms.map(p => p.platformKey),
    CANONICAL_SERVICES,
    'all canonical services in canonical order'
  );
  const pandora = r.platforms.find(p => p.platformKey === 'pandora');
  assert.equal(pandora.status, 'synced', 'pandora IS the anchor → synced');
  const neverServices = r.platforms.filter(p => p.platformKey !== 'pandora');
  for (const p of neverServices) {
    assert.equal(p.status, 'never', `${p.platformKey} has no imports → never`);
  }
  assert.equal(r.syncedCount, 1);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Account isolation: other account's imports not visible
// ---------------------------------------------------------------------------

test('sync: imports from another account are not visible', () => {
  freshDb();
  const A2 = 'aaaaaaaa-0000-0000-0000-0000000sync2';
  upsertAccount({ id: A1, name: 'Artist One' });
  upsertAccount({ id: A2, name: 'Artist Two' });
  insertStreamImport({ accountId: A2, service: 'spotify', rowCount: 500, createdAt: '2026-05-01T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  assert.equal(r.totalImports, 0, 'A1 sees none of A2\'s imports');
  for (const p of r.platforms) {
    assert.equal(p.status, 'never');
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// syncedCount: counts all services with status !== 'never'
// ---------------------------------------------------------------------------

test('sync: syncedCount = count of platforms with status synced or stale', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Artist' });
  // anchor = 2026-05-10 (youtube)
  // spotify: 2026-05-09 → 1 day before anchor → synced
  // apple: 2026-04-30 → 10 days before anchor → stale
  // amazon: no import → never
  // pandora: no import → never
  // youtube: 2026-05-10 → anchor → synced
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 100, createdAt: '2026-05-09T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'apple',   rowCount: 200, createdAt: '2026-04-30T00:00:00.000Z' });
  insertStreamImport({ accountId: A1, service: 'youtube', rowCount: 300, createdAt: '2026-05-10T00:00:00.000Z' });

  const r = loadSyncStatus(A1);
  assert.equal(r.syncedCount, 3, 'syncedCount = spotify(synced) + apple(stale) + youtube(synced) = 3');
  const apple = r.platforms.find(p => p.platformKey === 'apple');
  assert.equal(apple.status, 'stale', 'apple counted toward syncedCount even though stale');
  closeDatabase();
});

// ─────────────────────────────────────────────────────────────────────────────
// WU-B6: stream_imports.source_origin surfacing.
// NULL → 'imported' (migration 009 standing law); 'api' = auto-synced.
// ─────────────────────────────────────────────────────────────────────────────

test('sync WU-B6: NULL source_origin reads as imported (legacy sentinel)', () => {
  // All pre-migration-009 rows will have NULL source_origin. The read model must
  // return 'imported' for these rows (the implicit legacy origin).
  freshDb();
  upsertAccount({ id: A1, name: 'Legacy Import Artist' });
  // insertStreamImport without sourceOrigin → NULL in DB (backward-compat default).
  insertStreamImport({
    accountId: A1,
    service: 'spotify',
    rowCount: 100,
    createdAt: '2026-06-01T00:00:00.000Z',
    // sourceOrigin intentionally omitted → NULL
  });

  const r = loadSyncStatus(A1);
  const spotify = r.platforms.find(p => p.platformKey === 'spotify');
  assert.ok(spotify, 'spotify platform present');
  assert.equal(spotify.sourceOrigin, 'imported',
    'NULL source_origin reads as imported (migration 009 standing law)');
});

test('sync WU-B6: explicit api source_origin is returned as-is (auto-sync path)', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'API Sync Artist' });
  insertStreamImport({
    accountId: A1,
    service: 'youtube',
    rowCount: 300,
    createdAt: '2026-06-10T00:00:00.000Z',
    sourceOrigin: 'api',   // YouTube Reporting API bulk dump
  });

  const r = loadSyncStatus(A1);
  const youtube = r.platforms.find(p => p.platformKey === 'youtube');
  assert.ok(youtube, 'youtube platform present');
  assert.equal(youtube.sourceOrigin, 'api',
    'api source_origin distinguishes auto-sync from manual CSV import');
  assert.equal(youtube.status, 'synced', 'status still computed correctly');
});

test('sync WU-B6: never platforms have sourceOrigin=imported by default', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Partial Import Artist' });
  // Only import spotify — apple/amazon/pandora/youtube remain at never.
  insertStreamImport({
    accountId: A1,
    service: 'spotify',
    rowCount: 100,
    createdAt: '2026-06-01T00:00:00.000Z',
  });

  const r = loadSyncStatus(A1);
  const amazon = r.platforms.find(p => p.platformKey === 'amazon');
  assert.equal(amazon.status, 'never', 'amazon is never (no imports)');
  assert.equal(amazon.sourceOrigin, 'imported',
    'never platforms default to imported (no import history to distinguish)');
});

test('sync WU-B6: latest import wins for sourceOrigin when multiple imports exist', () => {
  // If a service has both a legacy CSV row and a newer API sync, the latest
  // created_at row wins (ordered DESC), so the newest source_origin is surfaced.
  freshDb();
  upsertAccount({ id: A1, name: 'Multi Import Artist' });
  // Older: CSV import (no sourceOrigin → null → imported)
  insertStreamImport({
    accountId: A1,
    service: 'spotify',
    rowCount: 100,
    createdAt: '2026-05-01T00:00:00.000Z',
    // sourceOrigin: null (legacy)
  });
  // Newer: API sync
  insertStreamImport({
    accountId: A1,
    service: 'spotify',
    rowCount: 200,
    createdAt: '2026-06-10T00:00:00.000Z',
    sourceOrigin: 'api',
  });

  const r = loadSyncStatus(A1);
  const spotify = r.platforms.find(p => p.platformKey === 'spotify');
  assert.equal(spotify.sourceOrigin, 'api',
    'latest import wins: newer API sync sourceOrigin takes precedence over older CSV');
  assert.equal(spotify.importCount, 2, 'both imports are counted');
});

// ─────────────────────────────────────────────────────────────────────────────
// HARD-033: non-canonical stream_imports services (workbook-backfill,
// listeners-backfill, etc.) must NOT inflate totalImports or skew the anchor.
// ─────────────────────────────────────────────────────────────────────────────

test('HARD-033: a workbook-backfill row leaves totalImports and syncedCount unchanged', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'Backfill Artist' });
  // One real canonical import → the legitimate baseline.
  insertStreamImport({ accountId: A1, service: 'spotify', rowCount: 100, createdAt: '2026-05-01T00:00:00.000Z' });

  const before = loadSyncStatus(A1);
  assert.equal(before.totalImports, 1, 'baseline: one canonical import');
  assert.equal(before.syncedCount, 1, 'baseline: spotify synced');

  // A non-canonical internal import service that never surfaces as a tile.
  insertStreamImport({ accountId: A1, service: 'workbook-backfill', rowCount: 9999, createdAt: '2026-05-20T00:00:00.000Z' });

  const after = loadSyncStatus(A1);
  assert.equal(after.totalImports, 1, 'workbook-backfill row does NOT inflate totalImports');
  assert.equal(after.syncedCount, 1, 'workbook-backfill row does NOT change syncedCount');
  // The non-canonical row is the latest created_at; if it leaked into the anchor
  // scan it would push spotify (2026-05-01) to >7 days behind the anchor and flip
  // it to 'stale'. It must stay 'synced'.
  const spotify = after.platforms.find(p => p.platformKey === 'spotify');
  assert.equal(spotify.status, 'synced', 'non-canonical row must not skew the stale/synced anchor');
  assert.equal(after.lastSyncedAt, '2026-05-01T00:00:00.000Z', 'anchor ignores non-canonical rows');
});

// ─────────────────────────────────────────────────────────────────────────────
// HARD-034: soundcloud is a canonical streaming service and surfaces catalog
// awareness (release_metric_points) via hasCatalog.
// ─────────────────────────────────────────────────────────────────────────────

test('HARD-034: soundcloud present as a canonical service with hasCatalog from catalog streams', () => {
  freshDb();
  upsertAccount({ id: A1, name: 'SoundCloud Artist' });
  const rel = upsertRelease({ accountId: A1, title: 'SC Single', canonicalKey: 'title:sc-single' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'soundcloud', capturedAt: '2026-06-01T00:00:00Z', streams: 21000 });

  const r = loadSyncStatus(A1);
  const sc = r.platforms.find(p => p.platformKey === 'soundcloud');
  assert.ok(sc, 'soundcloud is a canonical platform entry');
  assert.equal(sc.status, 'never', 'no stream_imports → never');
  assert.equal(sc.hasCatalog, true, 'soundcloud catalog streams light up hasCatalog');
});
