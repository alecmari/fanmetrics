'use strict';

// S9 · B4 — Spotify super listeners read model.
//
// Pins the honesty contract of electron/v2/read-models/spotify-super-listeners-read-model.js:
//   - missing days are GAPS, never zeros (S9 §8 H-2/H-3);
//   - three-state empty (unavailable / not-connected / connected-but-empty)
//     matching the saved-investigations generatedAt semantics;
//   - malformed payload_json rows are skipped and counted, never crash;
//   - compound Spotify connections are never summed;
//   - the VM shape is single-platform by construction.
//
// No Electron runtime (stubbed via require.cache), fresh SQLite per test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 's9-b4-'));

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
} catch (_) { /* electron-log not installed — fine */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertDailySnapshot } = require('../electron/v2/write-models/snapshots');
const {
  loadSpotifySuperListeners,
} = require('../electron/v2/read-models/spotify-super-listeners-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `s9-b4-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACC = 'b4-account';

function seedSnapshot(date, payload, platformKey = 'spotify') {
  upsertDailySnapshot({
    accountId: ACC,
    platformKey,
    basePlatform: 'spotify',
    snapshotDate: date,
    scrapedAt: `${date}T12:00:00.000Z`,
    snapshot: payload,
  });
}

test('B4: dated series with honest gaps — absent days are gaps, never zeros', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });

  // 2026-01-01, 2026-01-02, then a four-day hole, then 2026-01-07.
  seedSnapshot('2026-01-01', { super_listeners: 10, source: 'imported' });
  seedSnapshot('2026-01-02', { super_listeners: 12, source: 'imported' });
  seedSnapshot('2026-01-07', { super_listeners: 20 });

  const vm = loadSpotifySuperListeners(ACC);

  assert.equal(vm.platform, 'spotify');
  assert.equal(vm.metric, 'superListeners');
  assert.equal(vm.connected, true);
  assert.equal(vm.connectionKey, 'spotify');
  assert.deepEqual(vm.points.map((p) => [p.date, p.value]), [
    ['2026-01-01', 10],
    ['2026-01-02', 12],
    ['2026-01-07', 20],
  ]);
  // The hole is a REPORTED gap, and no zero-valued day was invented for it.
  assert.deepEqual(vm.gaps, [
    { afterDate: '2026-01-02', beforeDate: '2026-01-07', missingDays: 4 },
  ]);
  assert.equal(vm.points.some((p) => p.value === 0), false,
    'a missing day must never appear as a 0 reading');
  assert.equal(vm.coverage.observedDays, 3);
  assert.equal(vm.coverage.spanDays, 7, 'Jan 1..Jan 7 inclusive');
  assert.equal(vm.coverage.firstDate, '2026-01-01');
  assert.equal(vm.coverage.lastDate, '2026-01-07');
  assert.deepEqual(vm.latest, { date: '2026-01-07', value: 20, source: 'observed' });
  assert.ok(vm.generatedAt, 'a read that ran carries a real generatedAt');
});

test('B4: per-point provenance — imported rows keep source, live captures read observed', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });
  seedSnapshot('2026-02-01', { super_listeners: 5, source: 'imported' });
  seedSnapshot('2026-02-02', { super_listeners: 6 });

  const vm = loadSpotifySuperListeners(ACC);
  assert.deepEqual(vm.points.map((p) => p.source), ['imported', 'observed']);
  assert.equal(vm.points[0].capturedAt, '2026-02-01T12:00:00.000Z');
});

test('B4: malformed payload_json rows are skipped and counted, never crash', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });
  seedSnapshot('2026-03-01', { super_listeners: 9 });
  // A non-numeric value is not a reading.
  seedSnapshot('2026-03-02', { super_listeners: 'lots' });
  // A negative value is not a reading either.
  seedSnapshot('2026-03-03', { super_listeners: -4 });
  // An absent key is plain absence, NOT malformation.
  seedSnapshot('2026-03-04', { followers: 100 });
  // A payload blob that will not parse at all.
  seedSnapshot('2026-03-05', { super_listeners: 11 });
  getDb().prepare(
    "UPDATE daily_snapshots SET payload_json = '{not json' WHERE snapshot_date = ?"
  ).run('2026-03-05');

  const vm = loadSpotifySuperListeners(ACC);
  assert.deepEqual(vm.points.map((p) => p.date), ['2026-03-01']);
  assert.equal(vm.coverage.malformedRows, 3,
    'non-numeric + negative + unparseable = 3; a simply-absent key is not malformed');
});

test('B4: three-state empty — unavailable vs not-connected vs connected-but-empty', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });

  // (a) The account has no Spotify rows at all → the read RAN, nothing connected.
  const notConnected = loadSpotifySuperListeners(ACC);
  assert.equal(notConnected.connected, false);
  assert.deepEqual(notConnected.points, []);
  assert.ok(notConnected.generatedAt, 'a ran-and-found-nothing read still has generatedAt');

  // (b) Spotify rows exist but none carries the metric → connected, empty series.
  seedSnapshot('2026-04-01', { followers: 3 });
  const connectedEmpty = loadSpotifySuperListeners(ACC);
  assert.equal(connectedEmpty.connected, true);
  assert.deepEqual(connectedEmpty.points, []);
  assert.equal(connectedEmpty.latest, null);
  assert.ok(connectedEmpty.generatedAt);

  // (c) Unknown account → the read could NOT run.
  const unavailable = loadSpotifySuperListeners('00000000-0000-4000-8000-000000000000');
  assert.equal(unavailable.generatedAt, null,
    'generatedAt null is the "could not run" state — distinct from an empty answer');
  assert.equal(unavailable.connected, false);
});

test('B4: compound Spotify connections are read one at a time, never summed', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });
  seedSnapshot('2026-05-01', { super_listeners: 100 }, 'spotify');
  seedSnapshot('2026-05-02', { super_listeners: 110 }, 'spotify');
  seedSnapshot('2026-05-01', { super_listeners: 7 }, 'spotify_2');

  const vm = loadSpotifySuperListeners(ACC);
  assert.equal(vm.connectionKey, 'spotify', 'default = the connection with the most observations');
  assert.deepEqual(vm.otherConnectionKeys, ['spotify_2']);
  assert.deepEqual(vm.points.map((p) => p.value), [100, 110]);
  const total = vm.points.reduce((s, p) => s + p.value, 0);
  assert.equal(total, 210, 'the second connection is absent from this series — never summed in');

  const other = loadSpotifySuperListeners(ACC, { connectionKey: 'spotify_2' });
  assert.equal(other.connectionKey, 'spotify_2');
  assert.deepEqual(other.points.map((p) => p.value), [7]);
});

test('B4: the VM is single-platform by construction — no poolable platform dimension', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });
  seedSnapshot('2026-06-01', { super_listeners: 4 });

  const vm = loadSpotifySuperListeners(ACC);
  assert.equal(typeof vm.platform, 'string', 'platform is a literal, not a map of platforms');
  assert.equal(vm.platform, 'spotify');
  assert.equal(Array.isArray(vm.platforms), false, 'there is no platforms[] to pool over');
  for (const p of vm.points) {
    assert.equal('platform' in p, false, 'points carry no platform field to concatenate on');
    assert.equal('platformKey' in p, false);
  }
  // And there is no total to sum against.
  assert.equal('total' in vm, false);
});

test('B4: rangeDays lower-bounds the series without inventing days', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });
  const today = new Date();
  const iso = (d) => new Date(today.getTime() - d * 86400000).toISOString().slice(0, 10);
  seedSnapshot(iso(400), { super_listeners: 1 });
  seedSnapshot(iso(5), { super_listeners: 2 });

  const all = loadSpotifySuperListeners(ACC, { rangeDays: 0 });
  assert.equal(all.points.length, 2);

  const recent = loadSpotifySuperListeners(ACC, { rangeDays: 30 });
  assert.deepEqual(recent.points.map((p) => p.value), [2]);
  assert.deepEqual(recent.gaps, [], 'a single point cannot bound a gap');
});

// Item 3.5 (Codex cold-audit, LOW): explicit startDate/asOfDate bounds must
// anchor on the REPORT's own dates, not today's wall clock — and must
// supersede rangeDays when both are supplied. A point dated one day before
// the window's start is the exact boundary the audit flagged as wrongly
// admitted.
test('item 3.5: explicit startDate/asOfDate bound the series by the report window, not the wall clock', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B4 Artist' });

  seedSnapshot('2026-05-31', { super_listeners: 40 }); // one day before the window start
  seedSnapshot('2026-06-01', { super_listeners: 41 }); // window start (inclusive)
  seedSnapshot('2026-06-15', { super_listeners: 45 }); // inside the window
  seedSnapshot('2026-06-30', { super_listeners: 50 }); // window end (inclusive)
  seedSnapshot('2026-07-01', { super_listeners: 51 }); // one day after the window end

  const vm = loadSpotifySuperListeners(ACC, { startDate: '2026-06-01', asOfDate: '2026-06-30' });
  assert.deepEqual(vm.points.map((p) => p.date), ['2026-06-01', '2026-06-15', '2026-06-30']);
  assert.deepEqual(vm.points.map((p) => p.value), [41, 45, 50]);

  // startDate supersedes a wall-clock-relative rangeDays when both are passed
  // — the explicit report window always wins.
  const superseded = loadSpotifySuperListeners(ACC, { rangeDays: 3650, startDate: '2026-06-01', asOfDate: '2026-06-30' });
  assert.deepEqual(superseded.points.map((p) => p.date), ['2026-06-01', '2026-06-15', '2026-06-30']);
});
