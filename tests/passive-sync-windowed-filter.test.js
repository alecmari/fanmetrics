'use strict';

// Passive-sync windowed-filter hardening (capture-accuracy).
//
// Root cause this locks in: a passive capture taken while the platform dashboard
// is showing a LIMITED TIME RANGE ("Last 28 days") instead of "Lifetime" carries
// no cumulative total, so the metric point's `streams` column is NULL. Two failure
// modes had to be closed:
//
//   1. CLOBBER (was CRITICAL, latent): replace-mode upsert did a blind
//      `streams = excluded.streams`, so a same-day NULL/partial re-capture could
//      permanently erase a good lifetime total. Fix: COALESCE(excluded.X, X) —
//      an incoming NULL can never overwrite a stored non-null value.
//
//   2. SILENT FAILURE: a windowed-only capture recorded a NULL point and reported
//      a clean success, never telling the user the filter was wrong. Fix: split the
//      captured points into withStreams vs nullStreams counters and surface an
//      actionable "switch to Lifetime" warning.
//
// Also verifies provenance: Capture Window payloads (source_origin='passive') stamp
// the point source so the read model's provenance badge is accurate.
//
// Deterministic: every capturedAt is a hardcoded literal, never the wall clock.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'passive-windowed-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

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

const ARTIST_NAME = 'Windowed Filter Artist';

function makeAccount(suffix) {
  const id = `acc-win-${suffix}`;
  upsertAccount({ id, name: ARTIST_NAME });
  return id;
}

/** Build a minimal streaming payload (amazon shape — the loop is platform-agnostic). */
function streamingPayload(capturedAt, releases, extra = {}) {
  return {
    platform:  'amazon',
    kind:      'streaming',
    artistRef: { id: 'ASIN123', name: ARTIST_NAME },
    capturedAt,
    period:    { label: 'last_28_days' },
    releases,
    ...extra,
  };
}

function importPayload(accountId, payload) {
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, 'preview ok');
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');
  return commit;
}

function pointsFor(db, accountId, title, platformKey = 'amazon') {
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?')
    .get(accountId, title);
  assert.ok(rel, `release "${title}" landed`);
  return db.prepare(
    'SELECT streams, saves, source, captured_at FROM release_metric_points WHERE release_id=? AND platform_key=? ORDER BY captured_at'
  ).all(rel.id, platformKey);
}

// ── 1. DIRECT: replace-mode COALESCE never lets a NULL clobber a stored value ──────────

test('write-model: replace-mode upsert COALESCEs — an incoming NULL never erases a stored non-null', () => {
  freshDb();
  const accountId = makeAccount('coalesce');
  const releaseId = 'rel-coalesce-1';
  upsertRelease({ id: releaseId, accountId, title: 'COALESCE Song' });

  // Day's first capture lands a real lifetime total + saves.
  upsertReleaseMetricPoint({ releaseId, platformKey: 'spotify', capturedAt: '2026-06-24', streams: 1510987, saves: 42, source: 'extension', mode: 'replace' });
  // SAME-DAY windowed re-capture: streams + saves both NULL. Must NOT clobber.
  upsertReleaseMetricPoint({ releaseId, platformKey: 'spotify', capturedAt: '2026-06-24', streams: null, saves: null, source: 'extension', mode: 'replace' });

  const db = getDb();
  let row = db.prepare(
    'SELECT streams, saves FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
  ).get(releaseId, 'spotify', '2026-06-24');
  assert.equal(row.streams, 1510987, 'NULL streams did not clobber the stored lifetime total');
  assert.equal(row.saves, 42, 'NULL saves did not clobber the stored value either');

  // A later same-day capture with a REAL higher value DOES update (correction wins).
  upsertReleaseMetricPoint({ releaseId, platformKey: 'spotify', capturedAt: '2026-06-24', streams: 1520000, source: 'extension', mode: 'replace' });
  row = db.prepare(
    'SELECT streams, saves FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
  ).get(releaseId, 'spotify', '2026-06-24');
  assert.equal(row.streams, 1520000, 'a real non-null value still overwrites (corrections work)');
  assert.equal(row.saves, 42, 'untouched column (saves) preserved across the streams correction');

  // Exactly one row for the (release, platform, day) — differencing invariant holds.
  const count = db.prepare(
    'SELECT COUNT(*) c FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
  ).get(releaseId, 'spotify', '2026-06-24');
  assert.equal(count.c, 1, 'still exactly one point per release/platform/day');
});

// ── 2. INTEGRATION: a same-day windowed re-capture through sync-import can't clobber ────

test('sync-import: a same-day windowed re-capture does not clobber an earlier same-day lifetime total', () => {
  freshDb();
  const accountId = makeAccount('same-day-noclobber');

  // First capture this day: Lifetime view → real cumulative total.
  importPayload(accountId, streamingPayload('2026-06-24', [
    { title: 'Same Day Song', isrc: null, allTimeStreams: 1583, last7dStreams: null, signals: {} },
  ]));
  // Second capture SAME day: user switched to "Last 28 days" → no lifetime total.
  importPayload(accountId, streamingPayload('2026-06-24', [
    { title: 'Same Day Song', isrc: null, allTimeStreams: null, last7dStreams: 11, signals: {} },
  ]));

  const points = pointsFor(getDb(), accountId, 'Same Day Song');
  assert.equal(points.length, 1, 'same captured_at collapses to one point (differencing invariant)');
  assert.equal(points[0].streams, 1583, 'the good lifetime total survived the windowed re-capture');
});

// ── 3. all-windowed capture → no cumulative streams → "switch to Lifetime" warning ─────

test('sync-import: an all-windowed capture warns the user to switch the filter to Lifetime', () => {
  freshDb();
  const accountId = makeAccount('all-windowed');

  const commit = importPayload(accountId, streamingPayload('2026-06-24', [
    { title: 'Windowed Only A', isrc: null, allTimeStreams: null, last7dStreams: 7, signals: {} },
    { title: 'Windowed Only B', isrc: null, allTimeStreams: null, last7dStreams: 3, signals: {} },
  ]));

  assert.equal(commit.detail.metricPointsWithStreams || 0, 0, 'no point carried a lifetime total');
  assert.equal(commit.detail.metricPointsNullStreams, 2, 'both points were windowed-only (null streams)');
  assert.ok(Array.isArray(commit.warnings) && commit.warnings.length === 1, 'a warning was surfaced');
  assert.match(commit.warnings[0], /Lifetime/, 'warning tells the user to switch to Lifetime');
  assert.match(commit.warnings[0], /Last 28 days|limited time range/, 'warning names the windowed-filter cause');
});

// ── 4. partial capture (some lifetime, some windowed) → partial warning ────────────────

test('sync-import: a partial capture warns about the releases that were windowed-only', () => {
  freshDb();
  const accountId = makeAccount('partial');

  const commit = importPayload(accountId, streamingPayload('2026-06-24', [
    { title: 'Has Lifetime', isrc: null, allTimeStreams: 9999, last7dStreams: 5, signals: {} },
    { title: 'Windowed Only', isrc: null, allTimeStreams: null, last7dStreams: 2, signals: {} },
  ]));

  assert.equal(commit.detail.metricPointsWithStreams, 1, 'one point carried a lifetime total');
  assert.equal(commit.detail.metricPointsNullStreams, 1, 'one point was windowed-only');
  assert.ok(Array.isArray(commit.warnings) && commit.warnings.length === 1, 'a partial warning was surfaced');
  assert.match(commit.warnings[0], /1 release was showing/, 'warning counts the windowed releases');
  assert.match(commit.warnings[0], /Lifetime/, 'warning still points the user to Lifetime');
});

// ── 5. healthy all-lifetime capture → no warning ───────────────────────────────────────

test('sync-import: a healthy all-lifetime capture produces no windowed-filter warning', () => {
  freshDb();
  const accountId = makeAccount('healthy');

  const commit = importPayload(accountId, streamingPayload('2026-06-24', [
    { title: 'Healthy Song', isrc: null, allTimeStreams: 123456, last7dStreams: 50, signals: {} },
  ]));

  assert.equal(commit.detail.metricPointsWithStreams, 1, 'the lifetime total was recorded');
  assert.equal(commit.detail.metricPointsNullStreams || 0, 0, 'no windowed-only points');
  assert.equal(commit.warnings, undefined, 'no warning on a clean capture');
});

// ── 6. provenance: Capture Window (source_origin='passive') stamps the point source ────

test('sync-import: source_origin threads onto the metric point provenance (explicit passive vs fallback)', () => {
  // Passive Capture Window payload → source='passive'.
  freshDb();
  const passiveAcc = makeAccount('passive-prov');
  importPayload(passiveAcc, streamingPayload('2026-06-24', [
    { title: 'Passive Song', isrc: null, allTimeStreams: 777, last7dStreams: null, signals: {} },
  ], { source_origin: 'passive' }));
  let points = pointsFor(getDb(), passiveAcc, 'Passive Song');
  assert.equal(points[0].source, 'passive', 'source_origin=passive lands as the point source');

  // No source_origin → fallback also 'passive' (DB-AUDIT C5/D3, migration 039).
  // release_metric_points.source enum law (009_provenance_origins.sql:17-18) is
  // imported|api|manual|passive — 'extension' was never a legal value for this
  // table. Every caller into this ingest path is passive/browser-capture in
  // origin, so the fallback (electron/sync-import/index.js:750) now stamps
  // 'passive' explicitly instead of the illegal legacy 'extension' sentinel.
  freshDb();
  const legacyAcc = makeAccount('legacy-prov');
  importPayload(legacyAcc, streamingPayload('2026-06-24', [
    { title: 'Legacy Song', isrc: null, allTimeStreams: 888, last7dStreams: null, signals: {} },
  ]));
  points = pointsFor(getDb(), legacyAcc, 'Legacy Song');
  assert.equal(points[0].source, 'passive', 'absent source_origin falls back to passive, not the illegal extension sentinel');
});
