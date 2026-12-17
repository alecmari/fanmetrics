'use strict';

// Forward-fill display honesty (read-model side of the "perfectly straight line").
//
// The discography read model carries each platform's last cumulative value forward
// across the union of capture dates so the chart line is continuous. That is fine —
// but the carried-forward values must be DISTINGUISHABLE from real measurements, or
// a flat run of identical totals reads as fresh weekly data when it is really "no
// new capture". This pins:
//   - chart.series[].measured[] — true only where THIS platform had a real
//     (non-null) reading at that capture instant; false where carried forward.
//   - history[].measured — false when a whole 7-day window only carried prior
//     values (e.g. a windowed-only null capture); true when something refreshed.
//   - history[].delta — change vs the next-older row (null for the oldest), so an
//     unchanged carried week shows +0 instead of masquerading as growth.
//
// Scenario mirrors "Release and Be Still": Spotify measured on May 31 and Jun 24,
// with a windowed-only NULL capture on Jun 10 that must NOT count as measured.

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fwdfill-honesty-'));

require.cache[require.resolve('electron')] = {
  id:       require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded:   true,
  exports:  { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');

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

function seed() {
  freshDb();
  const accountId = 'acc-fwdfill';
  upsertAccount({ id: accountId, name: 'Forward Fill Artist' });
  const releaseId = 'rel-fwdfill';
  upsertRelease({ id: releaseId, accountId, title: 'Release and Be Still' });
  const mp = (capturedAt, streams) => upsertReleaseMetricPoint({
    releaseId, platformKey: 'spotify', capturedAt, streams, source: 'extension', mode: 'ignore',
  });
  mp('2026-05-31', 1497647); // measured (imported lifetime)
  mp('2026-06-10', null);    // windowed-only NULL capture → NOT measured
  mp('2026-06-24', 1510987); // measured (lifetime)
  return { accountId, releaseId };
}

test('chart series: measured[] is true only at real readings, false where carried forward', () => {
  const { accountId, releaseId } = seed();
  const detail = loadReleaseDetail(accountId, releaseId);

  assert.deepEqual(detail.chart.xLabels, ['2026-05-31', '2026-06-10', '2026-06-24'],
    'three capture instants in the union');
  const spotify = detail.chart.series.find((s) => s.platformKey === 'spotify');
  assert.ok(spotify, 'spotify series present');
  assert.deepEqual(spotify.points, [1497647, 1497647, 1510987],
    'value carries forward across the Jun-10 NULL capture');
  assert.deepEqual(spotify.measured, [true, false, true],
    'Jun 10 is carried (measured=false); the two real readings are measured=true');
});

test('weekly history: a windowed-only week is measured=false with a +0 delta', () => {
  const { accountId, releaseId } = seed();
  const detail = loadReleaseDetail(accountId, releaseId);

  // Newest-first; one row per 7-day window anchored on the latest capture.
  const byWeek = new Map(detail.history.map((h) => [String(h.week).slice(0, 10), h]));

  const jun24 = byWeek.get('2026-06-24');
  assert.ok(jun24, 'Jun 24 week present');
  assert.equal(jun24.value, 1510987, 'latest week reflects the real Jun-24 reading');
  assert.equal(jun24.measured, true, 'Jun 24 had a real measurement');
  assert.equal(jun24.delta, 13340, 'delta vs the next-older week = 1510987 - 1497647');

  const jun10 = byWeek.get('2026-06-10');
  assert.ok(jun10, 'Jun 10 week present');
  assert.equal(jun10.value, 1497647, 'carried-forward total (Spotify never refreshed)');
  assert.equal(jun10.measured, false, 'windowed-only NULL week is NOT a measurement');
  // 2026-09-25 optimize-16 w0: history deltas are like-for-like lane gains; a
  // week in which NO platform was read has no measured gain → null (absent ≠
  // 0), never a fabricated +0. measured=false above still marks the row.
  assert.equal(jun10.delta, null, 'unread carried week has no measured gain (null), not fabricated growth');

  const may31 = byWeek.get('2026-05-31');
  assert.ok(may31, 'May 31 week present');
  assert.equal(may31.measured, true, 'the first real reading is measured');
  assert.equal(may31.delta, null, 'oldest row has no prior to difference against');
});
