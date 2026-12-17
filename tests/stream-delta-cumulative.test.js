'use strict';

// GROUND-TRUTH §3 / TEST-STRATEGY §3: release_metric_points.streams is a
// CUMULATIVE running total on every platform. All "streams gained" math must
// DIFFERENCE consecutive cumulative points (last − prior) and must guard against
// negative deltas from platform restatements — NEVER SUM the points (that would
// double-count the running total). This pins that invariant against the existing
// discography delta logic, so a future stream-lift rebuild can't regress to a sum.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-delta-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');

const NOW = new Date().toISOString();
let _n = 0;
function freshDb() { closeDatabase(); bootstrap(path.join(TEST_BASE, `sd-${++_n}.sqlite`)); }
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A = 'aaaaaaaa-0000-0000-0000-0000000sd001';
const R = 'rrrrrrrr-0000-0000-0000-0000000sd001';
function seed(points) {
  freshDb();
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single','2026-03-01',?, '{}', ?, ?)`).run(R, A, 'Song', `title:${R}`, NOW, NOW);
  for (const p of points) {
    upsertReleaseMetricPoint({ releaseId: R, platformKey: 'spotify', capturedAt: p.at, streams: p.streams });
  }
  return loadReleaseDetail(A, R);
}

test('weekly delta DIFFERENCES cumulative points (never sums)', () => {
  // Cumulative spotify totals 14 days apart. SUM would be 2500; the difference
  // (1500 − 1000) is 500.
  const detail = seed([
    { at: '2026-04-01T00:00:00Z', streams: 1000 },
    { at: '2026-04-15T00:00:00Z', streams: 1500 },
  ]);
  const sp = detail.table.find((r) => r.platformKey === 'spotify');
  assert.equal(sp.total, 1500, 'total = latest cumulative reading (not a sum)');
  assert.equal(sp.week, 500, 'weekly delta = latest − prior (1500 − 1000)');
  assert.notEqual(sp.week, 2500, 'delta is NOT the sum of the points');
  // Catalog roll-up agrees.
  assert.equal(detail.total.total, 1500, 'catalog total is the latest reading');
  assert.equal(detail.total.week, 500, 'catalog weekly delta differences, not sums');
});

test('restatement down-step is monotonized: total never decreases, delta clamped ≥ 0', () => {
  // A platform restatement: the cumulative total drops 2000 → 1800. The reader
  // carries the running MAX forward, so the reported total stays 2000 and no
  // negative lift is shown.
  const detail = seed([
    { at: '2026-04-01T00:00:00Z', streams: 1000 },
    { at: '2026-04-08T00:00:00Z', streams: 2000 },
    { at: '2026-04-15T00:00:00Z', streams: 1800 }, // restatement (down-step)
  ]);
  const sp = detail.table.find((r) => r.platformKey === 'spotify');
  assert.equal(sp.total, 2000, 'total is the running MAX (restated-down value never lowers it)');
  assert.ok(sp.week == null || sp.week >= 0, 'weekly delta is never negative (clamped via monotonization)');
  assert.ok(detail.total.week == null || detail.total.week >= 0, 'catalog delta never negative');
});

test('a single cumulative point yields an honest null delta (no fabricated lift)', () => {
  const detail = seed([{ at: '2026-04-10T00:00:00Z', streams: 1234 }]);
  const sp = detail.table.find((r) => r.platformKey === 'spotify');
  assert.equal(sp.total, 1234, 'total present');
  assert.equal(sp.week, null, 'no prior point → null delta, not a fake 0 or a sum');
});
