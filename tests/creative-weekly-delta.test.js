'use strict';

// CREATIVE EDGE-CASE — category 5: weekly-delta boundaries in the discography
// read model. The delta is anchored on the release's OWN latest capture instant
// and the closest capture >= 7 days earlier (UTC math, never wall-clock, never
// local-time so DST cannot shift it). Probes:
//   - single capture → NO delta (null), never a fabricated 0%
//   - exactly-7-days-apart → a real delta
//   - 2 captures < 7 days apart → no valid prior → null ("—"), never fabricated
//   - out-of-order INSERTION → read model sorts → correct latest-wins delta
//   - a capture pair spanning a DST boundary → exactly-7-days still resolves; a
//     6-day pair across the same boundary still yields null (no off-by-one)
//   - cumulative-monotonic clamp → a later FEWER-streams scrape can never make
//     the weekly delta go negative
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-delta-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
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

// Seed one release with metric points. `points` = [[capturedAt, streams], ...]
// inserted in the GIVEN order (so a test can insert out of chronological order).
function seedRelease(accountId, platformKey, points) {
  const rel = upsertRelease({ accountId, title: 'Aurora', isrc: 'USRC10000001' });
  for (const [capturedAt, streams] of points) {
    upsertReleaseMetricPoint({ releaseId: rel.id, platformKey, capturedAt, streams, source: 'extension' });
  }
  return rel.id;
}

test('delta: a single capture yields no delta (null), never a fabricated 0%', () => {
  freshDb();
  upsertAccount({ id: 'acc-d1', name: 'Artist' });
  const id = seedRelease('acc-d1', 'spotify', [['2026-06-08', 1000]]);

  const vm = loadReleaseDetail('acc-d1', id);
  assert.equal(vm.summary[0].label, 'Total streams', 'summary headline is total streams');
  assert.equal(vm.summary[0].value, 1000, 'total reflects the single capture');
  assert.equal(vm.summary[0].delta, null, 'no absolute weekly delta on one snapshot');
  assert.equal(vm.summary[0].deltaPct, null, 'no percent delta on one snapshot');
  assert.equal(vm.total.week, null, 'TOTAL row week delta is null (honest "—")');
  assert.equal(vm.history.length, 1, 'one weekly-history row for the lone capture');
});

test('delta: exactly 7 days apart produces a real delta', () => {
  freshDb();
  upsertAccount({ id: 'acc-d2', name: 'Artist' });
  // 2026-09-24 optimize-16 U26: the young guard now also needs EVIDENCE (a capture at or before anchor − 2·window), so the percent-renders fixture observes one earlier point.
  const id = seedRelease('acc-d2', 'spotify', [['2026-06-01', 900], ['2026-06-08', 1000], ['2026-06-15', 1700]]);

  const vm = loadReleaseDetail('acc-d2', id);
  assert.equal(vm.summary[0].value, 1700, 'total is the latest cumulative value');
  assert.equal(vm.summary[0].delta, 700, 'absolute weekly delta = 1700 − 1000');
  assert.equal(vm.summary[0].deltaPct, 70, 'percent delta = +70.0%');
  assert.equal(vm.total.week, 700, 'TOTAL row carries the +700 weekly gain');
});

test('delta: two captures less than 7 days apart yield no valid prior (null)', () => {
  freshDb();
  upsertAccount({ id: 'acc-d3', name: 'Artist' });
  // 3 days apart — the older capture is NOT >= 7 days before the latest, so there
  // is no valid weekly anchor. Honest null, never a fabricated 3-day "weekly" gain.
  const id = seedRelease('acc-d3', 'spotify', [['2026-06-12', 1500], ['2026-06-15', 1700]]);

  const vm = loadReleaseDetail('acc-d3', id);
  assert.equal(vm.summary[0].value, 1700, 'total still reflects the latest capture');
  assert.equal(vm.summary[0].delta, null, 'no weekly delta when the prior is < 7 days back');
  assert.equal(vm.total.week, null, 'TOTAL week is null');
});

test('delta: out-of-order INSERTION still resolves the correct latest-wins delta', () => {
  freshDb();
  upsertAccount({ id: 'acc-d4', name: 'Artist' });
  // Insert the NEWER capture first, then the older one. The read model orders by
  // captured_at ASC, so the delta must still be latest(1700) − prior(1000).
  const id = seedRelease('acc-d4', 'spotify', [['2026-06-15', 1700], ['2026-06-08', 1000]]);

  const vm = loadReleaseDetail('acc-d4', id);
  assert.equal(vm.summary[0].value, 1700, 'latest capture wins regardless of insert order');
  assert.equal(vm.summary[0].delta, 700, 'delta computed from chronological order, not insert order');
});

test('delta: a DST-spanning 7-day pair resolves; a 6-day pair across DST carries its real span', () => {
  // US spring-forward 2026 is 2026-03-08. captured_at are date-only ISO strings,
  // parsed as UTC midnight, so a 7 calendar-day gap is EXACTLY WEEK_MS regardless
  // of the local DST shift. Guards against any regression to local-time math.
  freshDb();
  upsertAccount({ id: 'acc-d5a', name: 'Artist' });
  // 2026-09-24 optimize-16 U26: the young guard now also needs EVIDENCE (a capture at or before anchor − 2·window), so the percent-renders fixture observes one earlier point.
  const idA = seedRelease('acc-d5a', 'spotify', [['2026-03-01', 900], ['2026-03-08', 1000], ['2026-03-15', 1700]]);
  const vmA = loadReleaseDetail('acc-d5a', idA);
  assert.equal(vmA.summary[0].delta, 700, 'a 7-day gap across DST resolves to +700');
  assert.equal(vmA.summary[0].deltaPct, 70, 'percent delta across DST = +70.0%');

  freshDb();
  upsertAccount({ id: 'acc-d5b', name: 'Artist' });
  const idB = seedRelease('acc-d5b', 'spotify', [['2026-03-09', 1200], ['2026-03-15', 1700]]);
  const vmB = loadReleaseDetail('acc-d5b', idB);
  // numbers-17 U2 (owner ruling 2026-10-12): a prior at least 4 days back is
  // used with its REAL span carried (never a silent "week"): +500 over 6 days.
  assert.equal(vmB.summary[0].delta, 500, 'a 6-day gap across DST is a 6-day gain');
  assert.deepEqual(vmB.summary[0].combinedGain.spanRange, { min: 6, max: 6 });
  assert.equal(vmB.summary[0].combinedGain.everySpanIsWindow, false, 'never called "this week"');
});

test('delta: a later FEWER-streams scrape never makes the weekly delta go negative', () => {
  freshDb();
  upsertAccount({ id: 'acc-d6', name: 'Artist' });
  // Bad/partial later scrape reports fewer cumulative streams than 7 days earlier.
  // The cumulative-monotonic clamp carries the running max forward, so the weekly
  // delta is 0 — never an impossible negative "stream" change.
  const id = seedRelease('acc-d6', 'spotify', [['2026-06-08', 2000], ['2026-06-15', 1500]]);

  const vm = loadReleaseDetail('acc-d6', id);
  assert.equal(vm.summary[0].value, 2000, 'total clamped up to the running max (never drops)');
  assert.ok(vm.summary[0].delta >= 0, 'weekly delta is never negative');
  assert.equal(vm.summary[0].delta, 0, 'clamped delta is exactly 0 (no growth, no fabricated drop)');
});
