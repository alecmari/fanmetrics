'use strict';

// 1.8.4 (owner ruling 2026-11-20, collector mode) item 7 — Status says whether
// sweeping is healthy: the schedule row on the collector Mac (last successful
// sweep per artist, next sweep, missed / failed / waiting-offline with plain
// causes, artists left out) and a calm row on every other Mac. Without the
// collector facts the row is exactly as before.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const rm = require('../electron/v2/read-models/status-read-model');
const svc = require('../electron/status-service');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import('file://' + path.join(ROOT, rel));

const NOW = new Date(2026, 10, 20, 15, 0, 0).getTime();
const today = '2026-11-20';
const settings = { autoScrapeEnabled: true, autoScrapeHour: 11, collectorMode: true };
const artists = [
  { id: 'kh', name: 'Delia Marsh', included: true, lastOkAt: new Date(NOW - 4 * 3600e3).toISOString() },
  { id: 'mc', name: 'Elias Thorne', included: true, lastOkAt: null },
];
const cf = (over = {}) => ({ source: 'setting', savedOn: true, writerRole: 'writer', artists, ...over });
const row = (o) => rm.buildScheduleRow({ settings, scheduledRuns: [], nowMs: NOW, ...o });

test('no collector facts: unchanged behaviour', () => {
  const r = row({ schedulerState: { nextScheduledAtMs: NOW + 3600e3 } });
  assert.equal(r.collector, undefined);
  // 15:00 with an 11:00 schedule and no run today: the pre-1.8.4 'late' warning.
  assert.equal(r.state, 'warn');
  assert.equal(r.reason, 'late');
});

test('a Mac that is not the collector is calm (off), even with automatic collection saved on', () => {
  const r = row({ schedulerState: {}, collectorFacts: cf({ source: 'off', savedOn: false }) });
  assert.equal(r.state, 'off');
  assert.equal(r.reason, 'not_collector');
  assert.equal(r.problem, null);
});

test('a changed switch waits for a restart (warn)', () => {
  assert.equal(row({ schedulerState: {}, collectorFacts: cf({ source: 'off', savedOn: true }) }).reason, 'restart_pending');
  assert.equal(row({ schedulerState: {}, collectorFacts: cf({ source: 'setting', savedOn: false }) }).reason, 'restart_pending');
  assert.notEqual(row({ schedulerState: {}, collectorFacts: cf({ source: 'env', savedOn: false }) }).reason, 'restart_pending', 'the dev override is not a pending change');
});

test('a collector that is not the confirmed writer is bad, with a notification line', () => {
  const r = row({ schedulerState: { nextScheduledAtMs: NOW + 3600e3 }, collectorFacts: cf({ writerRole: null }) });
  assert.equal(r.state, 'bad');
  assert.equal(r.reason, 'collector_not_writer');
  assert.equal(r.problem.key, 'schedule:not_writer');
});

test('missed: the target passed by more than SCHEDULE_LATE_MS with no sweep; the skip cause rides along', () => {
  const st = { nextScheduledAtMs: NOW - 4 * 3600e3, lastSkippedRun: { date: today, code: 'E_SCHED_BUSY' } };
  const r = row({ schedulerState: st, collectorFacts: cf() });
  assert.equal(r.state, 'bad');
  assert.equal(r.reason, 'missed');
  assert.equal(r.problem.line, 'A scheduled sweep was missed');
  assert.equal(r.collector.skipCause, 'busy');
  const fine = row({ schedulerState: { nextScheduledAtMs: NOW - 3600e3 }, collectorFacts: cf() });
  assert.notEqual(fine.reason, 'missed', 'under the late threshold is not missed');
});

test('failed today (not the network) is bad; a network failure or offline skip waits (warn)', () => {
  const failed = row({ schedulerState: { nextScheduledAtMs: NOW - 4 * 3600e3, lastAutoScrape: { date: today, status: 'failed', failedAtMs: NOW - 600e3 } }, collectorFacts: cf() });
  assert.equal(failed.state, 'bad');
  assert.equal(failed.reason, 'failed');
  const net = row({ schedulerState: { nextScheduledAtMs: NOW - 4 * 3600e3, lastAutoScrape: { date: today, status: 'failed', failedAtMs: NOW - 600e3, network: true } }, collectorFacts: cf() });
  assert.equal(net.state, 'warn');
  assert.equal(net.reason, 'waiting_offline');
  const off = row({ schedulerState: { nextScheduledAtMs: NOW - 4 * 3600e3, lastSkippedRun: { date: today, code: 'E_SCHED_OFFLINE' } }, collectorFacts: cf() });
  assert.equal(off.reason, 'waiting_offline');
});

test('an artist left out of the sweep is a warning; all in and on time is ok', () => {
  const st = { nextScheduledAtMs: NOW + 20 * 3600e3, lastRunMs: NOW - 4 * 3600e3, lastAutoScrape: { date: today, status: 'completed' } };
  const out = row({ schedulerState: st, collectorFacts: cf({ artists: [artists[0], { ...artists[1], included: false }] }) });
  assert.equal(out.state, 'warn');
  assert.equal(out.reason, 'artist_excluded');
  const ok = row({ schedulerState: st, collectorFacts: cf() });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.collector.artists.length, 2);
  assert.ok(ok.collector.lastOkAt);
});

test('status-service reads the last successful scheduled sweep per artist and who is included', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE scrape_runs (id TEXT PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT,
    run_type TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER,
    error_message TEXT, meta_json TEXT NOT NULL DEFAULT '{}')`);
  const ins = db.prepare('INSERT INTO scrape_runs (id, account_id, platform_key, run_type, status, started_at, finished_at) VALUES (?,?,?,?,?,?,?)');
  ins.run('1', 'kh', 'instagram', 'scheduled', 'success', '2026-11-19T11:00:00Z', '2026-11-19T11:03:00Z');
  ins.run('2', 'kh', 'instagram', 'scheduled', 'failed', '2026-11-20T11:00:00Z', '2026-11-20T11:03:00Z');
  ins.run('3', 'mc', 'instagram', 'dashboard', 'success', '2026-11-20T09:00:00Z', '2026-11-20T09:01:00Z');
  ins.run('4', null, null, 'scheduled', 'success', '2026-11-20T11:00:00Z', '2026-11-20T11:30:00Z');
  const f = svc.readCollectorFacts({
    db, userDataDir: null,
    settings: { collectorMode: true, autoScrapePerArtist: { mc: false } },
    accounts: [{ id: 'kh', name: 'Delia Marsh' }, { id: 'mc', name: 'Elias Thorne' }],
    source: 'setting',
  });
  assert.deepEqual(f, {
    source: 'setting', savedOn: true, writerRole: null, roleStale: false,
    artists: [
      { id: 'kh', name: 'Delia Marsh', included: true, lastOkAt: '2026-11-19T11:03:00Z' },
      { id: 'mc', name: 'Elias Thorne', included: false, lastOkAt: null },
    ],
    sweepNow: null,
  });
});

test('adapter: plain words, per-artist lines, calm non-collector row', async () => {
  const a = await imp('renderer/social/adapters/status-adapter.js');
  const raw = (r) => ({ rows: [r], notify: {} });
  const calm = a.buildStatusVM({ raw: raw(row({ schedulerState: {}, collectorFacts: cf({ source: 'off', savedOn: false }) })), nowMs: NOW, scheduleRunsHere: false });
  const s1 = calm.rows.find((r) => r.key === 'schedule');
  assert.equal(s1.state, 'off');
  assert.match(s1.line, /Sweeps run on the team’s collector Mac/);

  const missed = row({ schedulerState: { nextScheduledAtMs: NOW - 4 * 3600e3, lastSkippedRun: { date: today, code: 'E_SCHED_OFFLINE' } }, collectorFacts: cf() });
  // offline skip reads as waiting, not missed
  assert.equal(missed.reason, 'waiting_offline');
  const vm = a.buildStatusVM({ raw: raw(missed), nowMs: NOW });
  const s2 = vm.rows.find((r) => r.key === 'schedule');
  assert.match(s2.line, /waiting for this Mac to be back online/);
  assert.match(s2.tip, /Delia Marsh: last swept/);
  assert.match(s2.tip, /Elias Thorne: not swept yet/);

  const busy = row({ schedulerState: { nextScheduledAtMs: NOW - 4 * 3600e3, lastSkippedRun: { date: today, code: 'E_SCHED_BUSY' } }, collectorFacts: cf() });
  const s3 = a.buildStatusVM({ raw: raw(busy), nowMs: NOW }).rows.find((r) => r.key === 'schedule');
  assert.match(s3.line, /did not run: another collection was running/);

  const excl = row({ schedulerState: { nextScheduledAtMs: NOW + 3600e3 }, collectorFacts: cf({ artists: [artists[0], { ...artists[1], included: false }] }) });
  const s4 = a.buildStatusVM({ raw: raw(excl), nowMs: NOW }).rows.find((r) => r.key === 'schedule');
  assert.match(s4.line, /Elias Thorne is left out of the sweep/);
  assert.equal(s4.fix.label, 'Choose artists');
});

test('adapter: a non-collector Mac never blames stale captures on its own schedule', async () => {
  const a = await imp('renderer/social/adapters/status-adapter.js');
  const sched = row({ settings: { ...settings, autoScrapeEnabled: false }, schedulerState: {}, collectorFacts: cf({ source: 'off', savedOn: false }) });
  assert.equal(sched.enabled, false);
  const captures = { key: 'captures', state: 'bad', reason: 'stopped', lastRunAt: new Date(NOW - 5 * 86400e3).toISOString(),
    groups: [{ key: 'stopped', items: [{ label: 'Instagram', manual: false }] }] };
  const vm = a.buildStatusVM({ raw: { rows: [captures, sched], notify: {} }, nowMs: NOW, scheduleRunsHere: false });
  const s = vm.rows.find((r) => r.key === 'schedule');
  assert.equal(s.state, 'off', 'calm');
  assert.doesNotMatch(s.line, /Schedule is off/);
});

test('owed this period: warn with the reconnect words and a Run sweep now fix, only when allowed', async () => {
  const a = await imp('renderer/social/adapters/status-adapter.js');
  const st = { nextScheduledAtMs: NOW + 5 * 86400e3, lastRunMs: NOW - 2 * 86400e3, lastAutoScrape: { date: '2026-11-18', status: 'completed' } };
  const owed = row({ schedulerState: st, collectorFacts: cf({ sweepNow: { allowed: true, owed: ['Delia Marsh'], periodSwept: true } }) });
  assert.equal(owed.state, 'warn');
  assert.equal(owed.reason, 'owed');
  const s = a.buildStatusVM({ raw: { rows: [owed], notify: {} }, nowMs: NOW }).rows.find((r) => r.key === 'schedule');
  assert.match(s.line, /Delia Marsh was not fully swept this period\. Reconnect in Connections, then Run sweep now/);
  assert.equal(s.fix.run, 'sweep-now');
  assert.ok(a.STATUS_RUNS.includes('sweep-now'));
  // Not allowed (e.g. within the hour): the warning stays, the action does not.
  const held = row({ schedulerState: st, collectorFacts: cf({ sweepNow: { allowed: false, owed: ['Delia Marsh'], periodSwept: true } }) });
  const s2 = a.buildStatusVM({ raw: { rows: [held], notify: {} }, nowMs: NOW }).rows.find((r) => r.key === 'schedule');
  assert.notEqual(s2.fix.run, 'sweep-now');
  // Missed + allowed: offered next to the warning.
  const missed = row({ schedulerState: { nextScheduledAtMs: NOW - 4 * 3600e3 }, collectorFacts: cf({ sweepNow: { allowed: true, owed: ['Delia Marsh', 'Elias Thorne'], periodSwept: false } }) });
  assert.equal(missed.reason, 'missed');
  assert.equal(a.buildStatusVM({ raw: { rows: [missed], notify: {} }, nowMs: NOW }).rows.find((r) => r.key === 'schedule').fix.run, 'sweep-now');
  // Never on a Mac that is not the collector.
  const calm = row({ schedulerState: {}, collectorFacts: cf({ source: 'off', savedOn: false, sweepNow: { allowed: true, owed: ['x'], periodSwept: true } }) });
  assert.notEqual(a.buildStatusVM({ raw: { rows: [calm], notify: {} }, nowMs: NOW }).rows.find((r) => r.key === 'schedule').fix.run, 'sweep-now');
});

test('runStatusFix sweep-now calls the one IPC and passes main’s words through', async () => {
  const a = await imp('renderer/social/adapters/status-adapter.js');
  const prior = globalThis.window;
  try {
    globalThis.window = { api: { scrape: { runSweepNow: async () => ({ ok: false, code: 'E_SWEEP_NOTHING_OWED', error: 'Every artist has already been swept this period. The next sweep is Sun 22 Nov, 11:00.' }) } } };
    const r = await a.runStatusFix('sweep-now');
    assert.equal(r.ok, false);
    assert.match(r.message, /next sweep is Sun 22 Nov/);
    globalThis.window = { api: { scrape: { runSweepNow: async () => ({ ok: true, started: true }) } } };
    assert.equal((await a.runStatusFix('sweep-now')).ok, true);
  } finally {
    if (prior === undefined) delete globalThis.window; else globalThis.window = prior;
  }
});

test('round 4 #5: with scheduler-state.json lost (no lastRunMs), a missed period still shows — "ever swept" reads the run ledger', () => {
  // The state file was reset: a fresh target for tomorrow, no lastRunMs. The
  // ledger still knows Delia Marsh was swept yesterday; today's 11:00 period
  // has no sweep and nothing will run in it.
  const periodStartAt = new Date(2026, 10, 20, 11, 0).toISOString();
  const lost = { nextScheduledAtMs: NOW + 20 * 3600e3 };
  const facts = (lastOkAt) => cf({ artists: [{ id: 'kh', name: 'Delia Marsh', included: true, lastOkAt }],
    sweepNow: { allowed: true, owed: ['Delia Marsh'], periodSwept: false, periodStartAt } });
  const r = row({ schedulerState: lost, collectorFacts: facts(new Date(NOW - 28 * 3600e3).toISOString()) });
  assert.equal(r.state, 'bad');
  assert.equal(r.reason, 'missed');
  // A Mac that never swept at all (no state, no ledger) is still a first enable, not a miss.
  const first = row({ schedulerState: lost, collectorFacts: facts(null) });
  assert.notEqual(first.reason, 'missed');
  // Nothing owed and the ledger's success is in this period: calm, not "unconfirmed".
  const ok = row({ schedulerState: lost, collectorFacts: cf({ artists: [{ id: 'kh', name: 'Delia Marsh', included: true, lastOkAt: new Date(NOW - 3 * 3600e3).toISOString() }],
    sweepNow: { allowed: false, owed: [], periodSwept: false, periodStartAt } }) });
  assert.equal(ok.state, 'ok');
});

test('round 4 #5: main\'s merged success record (sweepNow.lastOkAt) also counts as "ever swept" with no lastRunMs', () => {
  const periodStartAt = new Date(2026, 10, 20, 11, 0).toISOString();
  const r = row({ schedulerState: { nextScheduledAtMs: NOW + 20 * 3600e3 }, collectorFacts: cf({ artists: [{ id: 'kh', name: 'Delia Marsh', included: true, lastOkAt: null }],
    sweepNow: { allowed: true, owed: ['Delia Marsh'], periodSwept: false, periodStartAt, lastOkAt: new Date(NOW - 28 * 3600e3).toISOString() } }) });
  assert.equal(r.reason, 'missed');
});

test('round 5 D2: an offline skip is judged by its time in the schedule\'s zone, not the Mac\'s date (zone a day ahead)', () => {
  // The Mac (host zone) is on Nov 20 at 15:00; the workspace zone is already
  // on Nov 21. The skip was recorded a minute ago with the Mac's date.
  const zone = 'Pacific/Kiritimati'; // UTC+14: a calendar day ahead of every US zone
  const skip = { date: today, at: new Date(NOW - 60e3).toISOString(), code: 'E_SCHED_OFFLINE' };
  const st = { nextScheduledAtMs: NOW - 30 * 60e3, lastSkippedRun: skip };
  const r = rm.buildScheduleRow({ settings: { ...settings, workspaceTimezone: zone }, scheduledRuns: [], nowMs: NOW, schedulerState: st, collectorFacts: cf() });
  assert.equal(r.reason, 'waiting_offline', 'the owed sweep waits for the network: never OK');
  // A skip from an earlier zone day still does not count.
  const old = { ...st, lastSkippedRun: { ...skip, date: '2026-11-18', at: new Date(NOW - 50 * 3600e3).toISOString() } };
  const r2 = rm.buildScheduleRow({ settings: { ...settings, workspaceTimezone: zone }, scheduledRuns: [], nowMs: NOW, schedulerState: old, collectorFacts: cf() });
  assert.notEqual(r2.reason, 'waiting_offline');
});

test('round 5 (minor): "waiting for the network" clears once a later success is recorded (Run sweep now)', () => {
  const skip = { date: today, at: new Date(NOW - 2 * 3600e3).toISOString(), code: 'E_SCHED_OFFLINE' };
  const base = { nextScheduledAtMs: NOW + 20 * 3600e3, lastRunMs: NOW - 26 * 3600e3, lastAutoScrape: { date: '2026-11-19', status: 'completed' }, lastSkippedRun: skip };
  assert.equal(row({ schedulerState: base, collectorFacts: cf() }).reason, 'waiting_offline');
  const after = { ...base, lastManualSweep: { at: new Date(NOW - 3600e3).toISOString(), status: 'completed' } };
  assert.notEqual(row({ schedulerState: after, collectorFacts: cf() }).reason, 'waiting_offline', 'a success after the skip');
  const net = { nextScheduledAtMs: NOW + 20 * 3600e3, lastAutoScrape: { date: today, status: 'failed', failedAtMs: NOW - 2 * 3600e3, network: true } };
  assert.equal(row({ schedulerState: net, collectorFacts: cf() }).reason, 'waiting_offline');
  const netAfter = { ...net, lastManualSweep: { at: new Date(NOW - 3600e3).toISOString(), status: 'completed' } };
  const r = row({ schedulerState: netAfter, collectorFacts: cf() });
  assert.notEqual(r.reason, 'waiting_offline');
  assert.notEqual(r.reason, 'failed', 'a network failure followed by a success is not "failed"');
});
