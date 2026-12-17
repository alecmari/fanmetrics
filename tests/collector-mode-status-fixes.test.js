'use strict';

// 1.8.4 collector mode — Status fixes for the verifier's defects (2026-11-20):
// a stopped collector must never read as calm.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rm = require('../electron/v2/read-models/status-read-model');
const svc = require('../electron/status-service');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import('file://' + path.join(ROOT, rel));

const NOW = new Date(2026, 10, 20, 15, 0, 0).getTime();
const settings = { autoScrapeEnabled: true, autoScrapeHour: 11, collectorMode: true };
const artists = [{ id: 'kh', name: 'Delia Marsh', included: true, lastOkAt: new Date(NOW - 4 * 3600e3).toISOString() }];
const cf = (over = {}) => ({ source: 'setting', savedOn: true, writerRole: 'writer', artists, ...over });
const row = (o) => rm.buildScheduleRow({ settings, scheduledRuns: [], nowMs: NOW, ...o });

test('2: a writer role last confirmed over 10 days ago is a bad row with its own plain words', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-status-fixes-'));
  try {
    fs.writeFileSync(path.join(dir, 'edition-last-role.json'), JSON.stringify({ role: 'writer', at: new Date(Date.now() - 11 * 86400e3).toISOString() }));
    const f = svc.readCollectorFacts({ db: null, userDataDir: dir, settings, accounts: [], source: 'setting' });
    assert.equal(f.writerRole, null);
    assert.equal(f.roleStale, true);
    const r = row({ schedulerState: { nextScheduledAtMs: NOW + 3600e3 }, collectorFacts: f });
    assert.equal(r.state, 'bad');
    assert.equal(r.reason, 'collector_role_stale');
    assert.equal(r.problem.key, 'schedule:not_writer');
    const a = await imp('renderer/social/adapters/status-adapter.js');
    const vm = a.buildStatusVM({ raw: { rows: [r], notify: {} }, nowMs: NOW, scheduleRunsHere: true });
    const s = vm.rows.find((x) => x.key === 'schedule');
    assert.match(s.line, /has not heard from the team for over 10 days/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3a: on a setting collector, "Automatic collection" off or a manual cadence is a warning with plain words', async () => {
  const a = await imp('renderer/social/adapters/status-adapter.js');
  const vmRow = (r) => a.buildStatusVM({ raw: { rows: [r], notify: {} }, nowMs: NOW, scheduleRunsHere: true }).rows.find((x) => x.key === 'schedule');
  const off = rm.buildScheduleRow({ settings: { ...settings, autoScrapeEnabled: false }, scheduledRuns: [], nowMs: NOW, schedulerState: {}, collectorFacts: cf() });
  assert.equal(off.state, 'warn');
  assert.equal(off.reason, 'collector_switch_off');
  assert.match(vmRow(off).line, /Automatic collection is off on this collector Mac, so no sweeps run/);
  const manual = rm.buildScheduleRow({ settings: { ...settings, scrapingFrequency: 'manual' }, scheduledRuns: [], nowMs: NOW, schedulerState: {}, collectorFacts: cf() });
  assert.equal(manual.state, 'warn');
  assert.equal(manual.reason, 'collector_manual');
  assert.match(vmRow(manual).line, /set to manual, so no sweeps run on their own/);
  // The developer override keeps the old calm "Off".
  const dev = rm.buildScheduleRow({ settings: { ...settings, autoScrapeEnabled: false }, scheduledRuns: [], nowMs: NOW, schedulerState: {}, collectorFacts: cf({ source: 'env', savedOn: false }) });
  assert.equal(dev.state, 'off');
  assert.equal(dev.reason, 'switch_off');
});

test('1: a period whose time passed with no sweep, an artist owed and the target already moved on reads as missed', () => {
  const L = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
  const nowMs = L(2026, 11, 22, 14, 0);
  // The state the old empty-sweep close left behind (verifier's status-w1b).
  const state = { lastAutoScrape: { date: '2026-11-21', status: 'completed' }, lastRunDate: '2026-11-21', lastRunMs: L(2026, 11, 21, 23, 0), nextScheduledAtMs: L(2026, 11, 29, 9) };
  const settingsW = { autoScrapeEnabled: true, scrapingFrequency: 'weekly', scrapingDayOfWeek: 'sun', autoScrapeHour: 9, collectorMode: true };
  const sweepNow = { allowed: true, owed: ['A1'], periodSwept: false, periodStartAt: new Date(L(2026, 11, 22, 9)).toISOString() };
  const r = rm.buildScheduleRow({ settings: settingsW, scheduledRuns: [], nowMs, schedulerState: state, collectorFacts: cf({ sweepNow }) });
  assert.equal(r.state, 'bad');
  assert.equal(r.reason, 'missed');
  // Not a miss: within the late window, on a Mac that never swept, or once the period was swept.
  assert.equal(rm.buildScheduleRow({ settings: settingsW, scheduledRuns: [], nowMs: L(2026, 11, 22, 10), schedulerState: state, collectorFacts: cf({ sweepNow }) }).reason === 'missed', false);
  // (Round 4: "never swept" means no lastRunMs AND no scheduled success in the run ledger.)
  assert.notEqual(rm.buildScheduleRow({ settings: settingsW, scheduledRuns: [], nowMs, schedulerState: { ...state, lastRunMs: undefined }, collectorFacts: cf({ sweepNow, artists: [{ id: 'kh', name: 'Delia Marsh', included: true, lastOkAt: null }] }) }).reason, 'missed');
  assert.notEqual(rm.buildScheduleRow({ settings: settingsW, scheduledRuns: [], nowMs, schedulerState: state, collectorFacts: cf({ sweepNow: { ...sweepNow, periodSwept: true } }) }).reason, 'missed');
});

test('round 3 #1: "nothing owed" against a period that began more than one cadence ago is a warning, never OK', async () => {
  const L = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
  const settings = { autoScrapeEnabled: true, scrapingFrequency: 'daily', autoScrapeHour: 9 };
  const state = { lastRunDate: '2026-04-30', lastRunMs: L(2026, 4, 30, 9), lastAutoScrape: { date: '2026-04-30', status: 'completed' }, nextScheduledAtMs: L(2026, 5, 4, 9) };
  const cf = (periodStartMs) => ({ source: 'setting', savedOn: true, writerRole: 'writer', artists: [{ id: 'a1', name: 'A1', included: true }],
    sweepNow: { allowed: false, code: 'E_SWEEP_NOTHING_OWED', owed: [], periodSwept: true, periodStartAt: new Date(periodStartMs).toISOString() } });
  const nowMs = L(2026, 5, 3, 12);
  const bad = rm.buildScheduleRow({ settings, schedulerState: state, scheduledRuns: [], nowMs, collectorFacts: cf(L(2026, 4, 30, 9)) });
  assert.equal(bad.state, 'warn');
  assert.equal(bad.reason, 'period_stale');
  const fine = rm.buildScheduleRow({ settings, schedulerState: { ...state, nextScheduledAtMs: L(2026, 5, 4, 9) }, scheduledRuns: [], nowMs, collectorFacts: cf(L(2026, 5, 3, 9)) });
  assert.equal(fine.reason === 'period_stale', false);
  const weekly = rm.buildScheduleRow({ settings: { ...settings, scrapingFrequency: 'weekly', scrapingDayOfWeek: 'sun' }, schedulerState: state, scheduledRuns: [], nowMs, collectorFacts: cf(L(2026, 4, 30, 9)) });
  assert.notEqual(weekly.reason, 'period_stale', 'within a weekly period');
  const { COLLECTOR_STATUS_WORDS } = await imp('renderer/social/adapters/status-adapter.js');
  assert.match(COLLECTOR_STATUS_WORDS.period_stale, /may have skipped a sweep/);
});
