'use strict';

// S9 · B2 — Twitch viewers / is_live read model.
//
// Pins the honesty contract of electron/v2/read-models/twitch-presence-read-model.js:
//   - current state + raw dated points only; NO derived averages, trends or
//     benchmarks (S9 §8: 55 single-service captures cannot carry a benchmark);
//   - an OFFLINE capture is viewers:null (absence), never 0;
//   - the two lanes (instant captures vs daily live flags) stay separate;
//   - three-state empty matching the saved-investigations generatedAt semantics;
//   - malformed JSON rows are skipped and counted, never crash.
//
// No Electron runtime (stubbed via require.cache), fresh SQLite per test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 's9-b2-'));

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
const { loadTwitchPresence } = require('../electron/v2/read-models/twitch-presence-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `s9-b2-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const ACC = 'b2-account';
let _runSeq = 0;

// raw_scrape_results.run_id is an FK to scrape_runs — one run row per capture,
// exactly as the scrape runner writes it.
function seedCapture(capturedAt, normalized, platformKey = 'twitch') {
  const db = getDb();
  _runSeq++;
  const runId = `b2-run-${_runSeq}`;
  db.prepare(`
    INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
    VALUES (?, ?, ?, 'twitch', 'manual', 'success', ?)
  `).run(runId, ACC, platformKey, capturedAt);
  db.prepare(`
    INSERT INTO raw_scrape_results (run_id, account_id, platform_key, base_platform, raw_json, normalized_json, captured_at)
    VALUES (?, ?, ?, 'twitch', '{}', ?, ?)
  `).run(runId, ACC, platformKey, normalized === null ? '{not json' : JSON.stringify(normalized), capturedAt);
}

function seedDay(date, payload, platformKey = 'twitch') {
  upsertDailySnapshot({
    accountId: ACC,
    platformKey,
    basePlatform: 'twitch',
    snapshotDate: date,
    scrapedAt: `${date}T20:00:00.000Z`,
    snapshot: payload,
  });
}

test('B2: raw viewer captures and daily live flags are promoted as two separate lanes', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });

  // Two captures on the SAME day — the raw lane keeps both; the daily lane
  // holds one flag for that day. Collapsing either into the other would invent
  // precision (or coverage) that was never captured.
  seedCapture('2026-06-01T18:00:00.000Z', { is_live: true, viewers: 120 });
  seedCapture('2026-06-01T19:30:00.000Z', { is_live: true, viewers: 143 });
  seedDay('2026-06-01', { is_live: true, viewers: 143 });
  seedDay('2026-06-02', { is_live: false, viewers: null });

  const vm = loadTwitchPresence(ACC);

  assert.equal(vm.platform, 'twitch');
  assert.equal(vm.connected, true);
  assert.equal(vm.connectionKey, 'twitch');
  assert.deepEqual(vm.viewerPoints.map((p) => p.viewers), [120, 143],
    'both same-day captures survive in the instant lane');
  assert.deepEqual(vm.liveDays.map((d) => [d.date, d.isLive]), [
    ['2026-06-01', true],
    ['2026-06-02', false],
  ]);
  assert.equal(vm.counts.viewerCaptures, 2);
  assert.equal(vm.counts.liveDayCount, 1, 'one of the two recorded days was live');
  assert.ok(vm.generatedAt);
});

test('B2: an offline capture is viewers:null — absence, never a zero-viewer reading', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });
  seedCapture('2026-06-03T10:00:00.000Z', { is_live: false, viewers: null });
  seedCapture('2026-06-03T22:00:00.000Z', { is_live: true, viewers: 88 });

  const vm = loadTwitchPresence(ACC);
  assert.equal(vm.viewerPoints[0].viewers, null, 'offline is not 0 viewers');
  assert.equal(vm.viewerPoints[0].isLive, false);
  assert.equal(vm.viewerPoints[1].viewers, 88);
  assert.equal(vm.counts.liveObservations, 2, 'both captures are observations');
  assert.equal(vm.counts.viewerCaptures, 1, 'only one carried an actual viewer reading');
  assert.equal(vm.viewerPoints.some((p) => p.viewers === 0), false);
});

test('B2: current state is the most recent observation, labelled with its lane', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });
  seedDay('2026-06-05', { is_live: false });                       // scraped_at 20:00Z
  seedCapture('2026-06-05T23:00:00.000Z', { is_live: true, viewers: 51 });

  const vm = loadTwitchPresence(ACC);
  assert.equal(vm.current.lane, 'capture');
  assert.equal(vm.current.isLive, true);
  assert.equal(vm.current.viewers, 51);
  assert.equal(vm.current.capturedAt, '2026-06-05T23:00:00.000Z');
});

test('B2: no derived averages, trends or benchmarks are returned (S9 §8 no-go)', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });
  seedCapture('2026-06-06T10:00:00.000Z', { is_live: true, viewers: 100 });
  seedCapture('2026-06-07T10:00:00.000Z', { is_live: true, viewers: 200 });

  const vm = loadTwitchPresence(ACC);
  for (const banned of ['average', 'averageViewers', 'avgViewers', 'peak', 'trend', 'growth', 'benchmark', 'median']) {
    assert.equal(banned in vm, false, `${banned} must not be derived from a 55-capture single-service set`);
  }
  assert.equal(vm.basis.services, 1);
  assert.equal(vm.basis.benchmarkable, false,
    'the §8 limit travels on the wire so a surface prints it instead of guessing');
  assert.equal(typeof vm.basis.reason, 'string');
});

test('B2: malformed JSON rows are skipped and counted, never crash', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });
  seedCapture('2026-06-08T10:00:00.000Z', { is_live: true, viewers: 12 });
  seedCapture('2026-06-08T11:00:00.000Z', null);            // unparseable normalized_json
  seedCapture('2026-06-08T12:00:00.000Z', { followers: 5 }); // neither field — not a presence observation
  seedDay('2026-06-08', { is_live: true });
  seedDay('2026-06-09', { is_live: true });
  getDb().prepare(
    "UPDATE daily_snapshots SET payload_json = '{nope' WHERE snapshot_date = ?"
  ).run('2026-06-09');

  const vm = loadTwitchPresence(ACC);
  assert.deepEqual(vm.viewerPoints.map((p) => p.viewers), [12]);
  assert.deepEqual(vm.liveDays.map((d) => d.date), ['2026-06-08']);
  assert.equal(vm.counts.malformedRows, 2, 'one bad capture blob + one bad day blob');
});

test('B2: three-state empty — unavailable vs not-connected vs connected-but-empty', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });

  const notConnected = loadTwitchPresence(ACC);
  assert.equal(notConnected.connected, false);
  assert.deepEqual(notConnected.viewerPoints, []);
  assert.deepEqual(notConnected.liveDays, []);
  assert.ok(notConnected.generatedAt, 'a ran-and-found-nothing read still has generatedAt');

  // A Twitch row exists but carries neither field → connected, empty lanes.
  seedDay('2026-06-10', { followers: 9 });
  const connectedEmpty = loadTwitchPresence(ACC);
  assert.equal(connectedEmpty.connected, true);
  assert.deepEqual(connectedEmpty.liveDays, []);
  assert.equal(connectedEmpty.current, null);
  assert.ok(connectedEmpty.generatedAt);

  const unavailable = loadTwitchPresence('00000000-0000-4000-8000-000000000000');
  assert.equal(unavailable.generatedAt, null,
    'generatedAt null is the "could not run" state — distinct from an empty answer');
});

test('B2: compound Twitch connections are read one at a time, never merged', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });
  seedCapture('2026-06-11T10:00:00.000Z', { is_live: true, viewers: 30 }, 'twitch');
  seedCapture('2026-06-11T11:00:00.000Z', { is_live: true, viewers: 35 }, 'twitch');
  seedCapture('2026-06-11T12:00:00.000Z', { is_live: true, viewers: 900 }, 'twitch_2');

  const vm = loadTwitchPresence(ACC);
  assert.equal(vm.connectionKey, 'twitch');
  assert.deepEqual(vm.otherConnectionKeys, ['twitch_2']);
  assert.deepEqual(vm.viewerPoints.map((p) => p.viewers), [30, 35],
    'the second channel never leaks into this channel’s series');

  const other = loadTwitchPresence(ACC, { connectionKey: 'twitch_2' });
  assert.deepEqual(other.viewerPoints.map((p) => p.viewers), [900]);
});

test('B2: the VM is single-service by construction — no poolable platform dimension', () => {
  freshDb();
  upsertAccount({ id: ACC, name: 'B2 Streamer' });
  seedCapture('2026-06-12T10:00:00.000Z', { is_live: true, viewers: 7 });

  const vm = loadTwitchPresence(ACC);
  assert.equal(vm.platform, 'twitch');
  assert.equal(Array.isArray(vm.platforms), false);
  for (const p of vm.viewerPoints) {
    assert.equal('platform' in p, false, 'points carry no platform field to concatenate on');
    assert.equal('platformKey' in p, false);
  }
});
