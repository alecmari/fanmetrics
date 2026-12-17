'use strict';

// 1.6 B5 — the Status read model: every row in every state (green, amber, red,
// unknown, off), missing-is-never-zero, problem keys, reader filtering.

const test = require('node:test');
const assert = require('node:assert/strict');
const rm = require('../electron/v2/read-models/status-read-model');

const GB = 1024 * 1024 * 1024;
const NOW = Date.parse('2026-09-30T18:00:00Z');
const DAY = 86400000;

const conn = (over = {}) => ({
  key: 'auto:instagram', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true,
  handle: '@max', persona: null, grade: 'current', latestRun: { outcome: 'full', cause: null },
  lastCollected: { at: '2026-09-30T16:00:00Z' }, ...over,
});
const collector = (...conns) => ({ artists: [{ accountId: 'a1', name: 'Elias Thorne', connections: conns }] });

// ── captures ────────────────────────────────────────────────────────────────

test('captures: green when every connection is current', () => {
  const r = rm.buildCapturesRow(collector(conn(), conn({ key: 'auto:tiktok', platformKey: 'tiktok', base: 'tiktok' })));
  assert.equal(r.state, 'ok');
  assert.equal(r.problem, null);
  assert.equal(r.accounts[0].connections.length, 2);
  assert.equal(r.lastRunAt, '2026-09-30T16:00:00.000Z');
});

test('captures: amber for an overdue (incomplete) capture and for a sign-in', () => {
  const due = rm.buildCapturesRow(collector(conn(), conn({ key: 'auto:facebook', platformKey: 'facebook', base: 'facebook', grade: 'incomplete' })));
  assert.equal(due.state, 'warn');
  assert.equal(due.reason, 'due');
  assert.equal(due.dueCount, 1);
  const signIn = rm.buildCapturesRow(collector(conn({ grade: 'current', latestRun: { outcome: 'failed', cause: { fix: 'sign_in' } } })));
  assert.equal(signIn.state, 'warn');
  assert.equal(signIn.signInCount, 1);
  assert.equal(signIn.accounts[0].connections[0].signIn, true);
});

test('captures: red when a connection is missing, with a stable problem key', () => {
  const r = rm.buildCapturesRow(collector(conn({ grade: 'missing' }), conn({ key: 'auto:tiktok', platformKey: 'tiktok', base: 'tiktok', grade: 'missing' })));
  assert.equal(r.state, 'bad');
  assert.equal(r.missingCount, 2);
  assert.deepEqual(r.problem, { key: 'captures:missing', line: '2 accounts have stopped collecting' });
});

test('captures: unknown (never green) with no artists, no connections or an unreadable read; stopped is neutral', () => {
  assert.equal(rm.buildCapturesRow(null).state, 'unknown');
  assert.equal(rm.buildCapturesRow({ artists: [] }).state, 'unknown');
  assert.equal(rm.buildCapturesRow({ artists: [] }).reason, 'no_accounts');
  const stopped = rm.buildCapturesRow(collector(conn({ grade: 'stopped' }), conn({ key: 'auto:x', platformKey: 'x', base: 'x' })));
  assert.equal(stopped.state, 'ok');
  assert.equal(stopped.accounts[0].connections[0].state, 'off');
});

test('captures: import lanes and disabled connections are left out', () => {
  const r = rm.buildCapturesRow(collector(conn({ lane: 'import', key: 'import:files', platformKey: null }), conn({ enabled: false, grade: 'missing' }), conn()));
  assert.equal(r.accounts[0].connections.length, 1);
  assert.equal(r.state, 'ok');
});

// ── schedule ────────────────────────────────────────────────────────────────

const sched = (over = {}) => ({
  settings: { autoScrapeEnabled: true, autoScrapeHour: 6, workspaceTimezone: 'UTC' },
  schedulerState: { nextScheduledAtMs: Date.parse('2026-10-01T06:00:00Z'), timezone: 'UTC' },
  scheduledRuns: [],
  nowMs: NOW,
  ...over,
});

test('schedule: off when the switch is off', () => {
  const r = rm.buildScheduleRow(sched({ settings: { autoScrapeEnabled: false, autoScrapeHour: 6, workspaceTimezone: 'UTC' } }));
  assert.equal(r.state, 'off');
  assert.equal(r.nextAt, null, 'the stored next time is not a promise while the switch is off');
});

test('schedule: green with runs collapsed into sweeps on today\'s strip (machine form, no sentences)', () => {
  const runs = ['2026-09-30T06:04:00Z', '2026-09-30T06:07:00Z', '2026-09-30T12:03:00Z', '2026-09-29T06:04:00Z']
    .map((startedAt) => ({ startedAt, status: 'success' }));
  const r = rm.buildScheduleRow(sched({ scheduledRuns: runs }));
  assert.equal(r.state, 'ok');
  assert.deepEqual(r.runs, [{ minutes: 6 * 60 + 4, ok: true }, { minutes: 12 * 60 + 3, ok: true }]);
  assert.equal(r.nowMinutes, 18 * 60);
  assert.equal(r.nextAt, '2026-10-01T06:00:00.000Z');
  assert.equal(r.nextIsToday, false);
  assert.equal(r.nextMinutes, 360);
});

test('schedule: amber when today\'s run is late or partly failed; red when all of today failed', () => {
  assert.equal(rm.buildScheduleRow(sched()).state, 'warn');
  assert.equal(rm.buildScheduleRow(sched()).reason, 'late');
  const partial = rm.buildScheduleRow(sched({ scheduledRuns: [{ startedAt: '2026-09-30T06:00:00Z', status: 'success' }, { startedAt: '2026-09-30T12:00:00Z', status: 'failed' }] }));
  assert.equal(partial.state, 'warn');
  const failed = rm.buildScheduleRow(sched({ scheduledRuns: [{ startedAt: '2026-09-30T06:00:00Z', status: 'failed' }] }));
  assert.equal(failed.state, 'bad');
  assert.equal(failed.problem.key, 'schedule:failed');
});

test('schedule: not late before the configured hour; unknown without settings', () => {
  assert.equal(rm.buildScheduleRow(sched({ nowMs: Date.parse('2026-09-30T05:00:00Z') })).state, 'ok');
  const r = rm.buildScheduleRow({ settings: null, nowMs: NOW });
  assert.equal(r.state, 'unknown');
  assert.deepEqual(r.runs, []);
});

test('tzParts reads the wall clock of the schedule timezone, and survives a bad one', () => {
  const t = Date.parse('2026-09-30T02:30:00Z');
  assert.deepEqual(rm.tzParts(t, 'America/Chicago'), { day: '2026-09-29', minutes: 21 * 60 + 30 });
  assert.equal(typeof rm.tzParts(t, 'Not/AZone').day, 'string');
});

// ── sheets ──────────────────────────────────────────────────────────────────

const sheetsSettings = { sheetsServiceAccountJsonPath: '/k.json', sheetsSpreadsheetId: 'abc', sheetsAutoSyncEnabled: true };

test('sheets: off when not connected; unknown when connected but never synced', () => {
  assert.equal(rm.buildSheetsRow({ settings: {}, last: null, nowMs: NOW }).state, 'off');
  const never = rm.buildSheetsRow({ settings: sheetsSettings, last: null, nowMs: NOW });
  assert.equal(never.state, 'unknown');
  assert.equal(never.reason, 'never_synced');
  assert.equal(rm.buildSheetsRow({ settings: null, last: null, nowMs: NOW }).state, 'unknown');
});

test('sheets: green after a good push, amber when old while auto-syncing, red when the last push failed', () => {
  const ok = rm.buildSheetsRow({ settings: sheetsSettings, last: { at: '2026-09-30T10:00:00Z', ok: true, failedCount: 0 }, nowMs: NOW });
  assert.equal(ok.state, 'ok');
  const stale = rm.buildSheetsRow({ settings: sheetsSettings, last: { at: new Date(NOW - 9 * DAY).toISOString(), ok: true }, nowMs: NOW });
  assert.equal(stale.state, 'warn');
  const bad = rm.buildSheetsRow({ settings: sheetsSettings, last: { at: '2026-09-29T10:00:00Z', ok: false, failedCount: 1, error: 'key rejected' }, nowMs: NOW });
  assert.equal(bad.state, 'bad');
  assert.equal(bad.last.error, 'key rejected');
  assert.deepEqual(bad.problem, { key: 'sheets:failed', line: 'Google Sheets stopped updating' });
});

// ── backups ─────────────────────────────────────────────────────────────────

test('backups: green for a recent copy, amber for none or an old one, unknown when the folder cannot be read', () => {
  const at = new Date(NOW - 2 * DAY).toISOString();
  const ok = rm.buildBackupsRow({ backups: { newest: { at, bytes: 123, tag: 'manual' }, count: 3 }, nowMs: NOW });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.newest.tag, 'manual');
  assert.equal(rm.buildBackupsRow({ backups: { newest: null, count: 0 }, nowMs: NOW }).state, 'warn');
  assert.equal(rm.buildBackupsRow({ backups: { newest: null, count: 0 }, nowMs: NOW }).reason, 'none');
  // The 30-day placeholder is gone: without nightly facts an old copy is just the newest copy.
  const old = rm.buildBackupsRow({ backups: { newest: { at: new Date(NOW - 45 * DAY).toISOString(), bytes: 1, tag: null }, count: 1 }, nowMs: NOW });
  assert.equal(old.state, 'ok');
  const unk = rm.buildBackupsRow({ backups: null, nowMs: NOW });
  assert.equal(unk.state, 'unknown');
  assert.equal(unk.count, null, 'unread is null, never 0');
});

// ── disk ────────────────────────────────────────────────────────────────────

test('disk: green above 20 GB, amber under 20, red under 5, unknown (null, not 0) when unreadable', () => {
  assert.equal(rm.buildDiskRow({ disk: { freeBytes: 500 * GB, totalBytes: 1000 * GB, appDataBytes: 14 * GB } }).state, 'ok');
  assert.equal(rm.buildDiskRow({ disk: { freeBytes: 12 * GB, totalBytes: 1000 * GB } }).state, 'warn');
  const red = rm.buildDiskRow({ disk: { freeBytes: 2 * GB, totalBytes: 1000 * GB } });
  assert.equal(red.state, 'bad');
  assert.equal(red.problem.key, 'disk:low');
  const unk = rm.buildDiskRow({ disk: { freeBytes: null, totalBytes: null, appDataBytes: null } });
  assert.equal(unk.state, 'unknown');
  assert.equal(unk.freeBytes, null);
  assert.equal(unk.appDataBytes, null);
  assert.equal(rm.buildDiskRow({ disk: null }).state, 'unknown');
});

// ── app version ─────────────────────────────────────────────────────────────

test('app: updater states map to ok / amber / off / unknown', () => {
  const u = (state, extra = {}) => rm.buildAppRow({ updater: { state, currentVersion: '1.6.0', latestVersion: '1.6.1', ...extra }, version: '1.6.0' });
  assert.equal(u('idle').state, 'ok');
  assert.equal(u('not-available').state, 'ok');
  assert.equal(u('checking').state, 'ok');
  assert.equal(u('downloading').state, 'ok');
  assert.equal(u('downloaded').state, 'warn');
  assert.equal(u('downloaded').reason, 'update_ready');
  assert.equal(u('available').reason, 'update_available');
  assert.equal(u('error').reason, 'check_failed');
  assert.equal(u('idle', { updatesDisabled: true }).state, 'off');
  assert.equal(u('disabled').state, 'off');
  assert.equal(rm.buildAppRow({ updater: null, version: '1.6.0' }).state, 'unknown');
  assert.equal(rm.buildAppRow({ updater: null, version: null }).version, null);
});

// ── assembly ────────────────────────────────────────────────────────────────

test('buildStatus returns the six machine rows in order; problemsOf lists only red rows and drops writer-only rows for a reader', () => {
  const s = rm.buildStatus({
    nowMs: NOW,
    collector: collector(conn({ grade: 'missing' })),
    settings: { ...sheetsSettings, autoScrapeEnabled: true, autoScrapeHour: 6, workspaceTimezone: 'UTC' },
    schedulerState: null,
    scheduledRuns: [{ startedAt: '2026-09-30T06:00:00Z', status: 'failed' }],
    sheetsLast: { at: '2026-09-29T10:00:00Z', ok: false, error: 'x' },
    backups: { newest: { at: new Date(NOW - DAY).toISOString(), bytes: 5 }, count: 1 },
    disk: { freeBytes: 400 * GB, totalBytes: 500 * GB },
    updater: { state: 'idle', currentVersion: '1.6.0' },
  });
  assert.deepEqual(s.rows.map((r) => r.key), rm.ROW_ORDER);
  assert.deepEqual(problemsOf(s, 'writer'), ['captures:missing', 'schedule:failed', 'sheets:failed']);
  assert.deepEqual(problemsOf(s, 'reader'), ['sheets:failed']);
  for (const r of s.rows) if (r.state !== 'bad') assert.equal(r.problem, null, `${r.key}: only a red row carries a problem`);

  function problemsOf(status, role) { return rm.problemsOf(status, { role }).map((p) => p.key); }
});

test('buildStatus with no facts at all: every row is unknown or off, none green or zero', () => {
  const s = rm.buildStatus({ nowMs: NOW });
  for (const r of s.rows) assert.ok(['unknown', 'off', 'warn'].includes(r.state), `${r.key} is ${r.state}`);
  assert.equal(s.rows.find((r) => r.key === 'captures').state, 'unknown');
  assert.equal(s.rows.find((r) => r.key === 'disk').state, 'unknown');
});
