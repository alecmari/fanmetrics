'use strict';

// Amazon Music streams-column semantics regression tests (Bug D, capture-accuracy).
//
// release_metric_points.streams is the CUMULATIVE lifetime total — the
// discography read model monotonic-clamps and differences it for weekly deltas.
// A 7-day windowed count is a DIFFERENT metric and must NEVER land in that
// column (the old `?? last7dStreams` fallback corrupted the cumulative series).
//
// Covers:
//   - allTimeStreams (lifetime) is the ONLY source for the streams column.
//   - a 7-day-only capture leaves streams NULL (honest; the count stays in
//     payload_json.last7dStreams, never the cumulative column).
//   - streamsBasis is 'lifetime' when set, absent otherwise.
//
// Deterministic: capturedAt values are hardcoded literals, never the wall clock.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-streams-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');
const { loadDiscography, loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');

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

const ARTIST_NAME = 'Amazon Test Artist';

function makeAccount(suffix) {
  const id = `acc-amz-${suffix}`;
  upsertAccount({ id, name: ARTIST_NAME });
  return id;
}

/** Build a minimal amazon streaming payload. */
function amazonPayload(capturedAt, releases) {
  return {
    platform:  'amazon',
    kind:      'streaming',
    artistRef: { id: 'ASIN123', name: ARTIST_NAME },
    capturedAt,
    period:    { label: 'last_7_days' },
    releases,
  };
}

function importPayload(accountId, payload) {
  const prev = buildSyncPreview(accountId, payload);
  assert.ok(prev.ok && prev.token, 'preview ok');
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok, 'commit ok');
}

function pointFor(db, accountId, title) {
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?')
    .get(accountId, title);
  assert.ok(rel, `release "${title}" landed`);
  return db.prepare(
    'SELECT streams, payload_json FROM release_metric_points WHERE release_id=? AND platform_key=?'
  ).get(rel.id, 'amazon');
}

// ── 1. 7-day-only capture → streams stays NULL (never the windowed count) ──────────────

test('amazon: a 7-day-only capture never writes the windowed count into the cumulative streams column', async () => {
  freshDb();
  const accountId = makeAccount('7d-only');

  importPayload(accountId, amazonPayload('2026-06-11', [
    { title: 'Song With Only 7d Data', isrc: null, allTimeStreams: null, last7dStreams: 7, signals: {} },
  ]));

  const point = pointFor(getDb(), accountId, 'Song With Only 7d Data');
  assert.ok(point, 'metric point exists');
  assert.equal(point.streams, null, 'cumulative column stays NULL — 7-day count is a different metric');

  const pj = JSON.parse(point.payload_json);
  assert.equal(pj.last7dStreams, 7, 'the 7-day count lives in payload_json only');
  assert.equal(Object.prototype.hasOwnProperty.call(pj, 'streamsBasis'), false,
    'no streamsBasis when no cumulative value landed');
});

// ── 2. allTimeStreams present → streams column = lifetime, basis='lifetime' ────────────

test('amazon: allTimeStreams is the only source for the streams column', async () => {
  freshDb();
  const accountId = makeAccount('lifetime');

  importPayload(accountId, amazonPayload('2026-06-11', [
    { title: 'Song With Lifetime Data', isrc: null, allTimeStreams: 9999, last7dStreams: 7, signals: {} },
  ]));

  const point = pointFor(getDb(), accountId, 'Song With Lifetime Data');
  assert.ok(point, 'metric point exists');
  assert.equal(point.streams, 9999, 'streams column carries the lifetime total');

  const pj = JSON.parse(point.payload_json);
  assert.equal(pj.streamsBasis, 'lifetime', 'streamsBasis = lifetime');
  assert.equal(pj.last7dStreams, 7, 'the 7-day count still preserved in payload_json');
});

// ── 3. both null → streams stays null, streamsBasis absent ─────────────────────────────

test('amazon: streams stays null when both allTimeStreams and last7dStreams are null', async () => {
  freshDb();
  const accountId = makeAccount('both-null');

  importPayload(accountId, amazonPayload('2026-06-11', [
    { title: 'Null Streams Song', isrc: null, allTimeStreams: null, last7dStreams: null, signals: {} },
  ]));

  const point = pointFor(getDb(), accountId, 'Null Streams Song');
  assert.ok(point, 'metric point exists');
  assert.equal(point.streams, null, 'streams stays null when both sources null');

  const pj = JSON.parse(point.payload_json);
  assert.equal(Object.prototype.hasOwnProperty.call(pj, 'streamsBasis'), false,
    'streamsBasis absent when no data available');
});

// ── 4. signals + last7dStreams preserved in payload_json ───────────────────────────────

test('amazon: last7dStreams + signals preserved in payload_json', async () => {
  freshDb();
  const accountId = makeAccount('payload-preserved');

  importPayload(accountId, amazonPayload('2026-06-11', [
    { title: 'Check Payload Song', isrc: null, allTimeStreams: null, last7dStreams: 42, signals: { asin: 'B01EXAMPLE' } },
  ]));

  const point = pointFor(getDb(), accountId, 'Check Payload Song');
  const pj = JSON.parse(point.payload_json);

  assert.equal(pj.last7dStreams, 42, 'last7dStreams preserved in payload_json');
  assert.deepEqual(pj.signals, { asin: 'B01EXAMPLE' }, 'signals preserved');
});

// ── 5. a later 7-day-only re-capture must not regress an existing lifetime total ───────

test('amazon: a 7-day-only re-capture does not clobber an earlier lifetime total', async () => {
  freshDb();
  const accountId = makeAccount('no-clobber');

  // Day 1: lifetime capture lands the cumulative total.
  importPayload(accountId, amazonPayload('2026-06-10', [
    { title: 'Paper Lanterns', isrc: null, allTimeStreams: 1583, last7dStreams: null, signals: {} },
  ]));
  // Day 2: the user only browsed the 7-day view — capture has no lifetime data.
  importPayload(accountId, amazonPayload('2026-06-11', [
    { title: 'Paper Lanterns', isrc: null, allTimeStreams: null, last7dStreams: 11, signals: {} },
  ]));

  const db = getDb();
  const rel = db.prepare('SELECT id FROM releases WHERE account_id=? AND title=?')
    .get(accountId, 'Paper Lanterns');
  const points = db.prepare(
    'SELECT streams, captured_at FROM release_metric_points WHERE release_id=? AND platform_key=? ORDER BY captured_at'
  ).all(rel.id, 'amazon');

  assert.equal(points.length, 2, 'both captures recorded as separate points');
  assert.equal(points[0].streams, 1583, 'day-1 lifetime total intact');
  assert.equal(points[1].streams, null, 'day-2 point stays NULL — never the 7-day count');

  // Read-model side: the carry-forward skips the null point, so the displayed
  // release total still reads the lifetime value (never regresses to 0).
  const disco = loadDiscography(accountId);
  const row = disco.releases.find((r) => r.title === 'Paper Lanterns');
  assert.ok(row, 'release surfaces in the discography read model');
  assert.equal(row.total, 1583, 'displayed total carries the lifetime value past the null capture');

  // Release-detail per-platform table: the amazon Total anchors on the latest
  // NON-NULL reading — never zeroed by the trailing null-streams capture, and
  // never a fake negative weekly delta (0 - 1583).
  const detail = loadReleaseDetail(accountId, rel.id);
  const amazonRow = detail.table.find((t) => t.platformKey === 'amazon');
  assert.ok(amazonRow, 'amazon row present in the platform table');
  assert.equal(amazonRow.total, 1583, 'platform Total carries the lifetime value past the null capture');
  assert.ok(amazonRow.week == null || amazonRow.week >= 0,
    'no fabricated negative weekly delta from a null reading');
});
