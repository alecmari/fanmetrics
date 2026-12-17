'use strict';

// 1.7 B6 — Status: a Calendar row from calendarStatus().needsReauth, and the
// disk figure carries appDataTruncated so the adapter prefixes ≈.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const rm = require('../electron/v2/read-models/status-read-model');
const svc = require('../electron/status-service');

const GB = 1024 * 1024 * 1024;
let A;
test.before(async () => {
  A = await import(pathToFileURL(path.join(__dirname, '..', 'renderer/social/adapters/status-adapter.js')).href);
});

const NOW = Date.parse('2026-10-01T12:00:00Z');
const connected = (over = {}) => ({ available: true, connected: true, sources: [{ id: 's1', enabled: true }], needsReauth: false, lastReadAt: '2026-10-01T11:55:00Z', ...over });

test('no calendar row until a calendar is connected', () => {
  for (const c of [undefined, null, { available: false, connected: false }, { available: true, connected: false, sources: [] }]) {
    const s = rm.buildStatus({ nowMs: NOW, calendar: c });
    assert.equal(s.rows.some((r) => r.key === 'calendar'), false);
  }
});

test('connected calendar: ok; needsReauth: warn (never bad, no notification)', () => {
  const ok = rm.buildCalendarRow({ calendar: connected() });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.reason, null);
  const re = rm.buildCalendarRow({ calendar: connected({ needsReauth: true }) });
  assert.equal(re.state, 'warn');
  assert.equal(re.reason, 'needs_reauth');
  assert.equal(re.problem, null);
  const s = rm.buildStatus({ nowMs: NOW, calendar: connected({ needsReauth: true }) });
  assert.deepEqual(rm.problemsOf(s), []);
  const keys = s.rows.map((r) => r.key);
  assert.ok(keys.indexOf('calendar') > keys.indexOf('sheets') && keys.indexOf('calendar') < keys.indexOf('backups'));
});

test('disk row passes appDataTruncated; adapter prefixes ≈ only then', () => {
  const t = rm.buildDiskRow({ disk: { freeBytes: 50 * GB, totalBytes: 500 * GB, appDataBytes: 10 * GB, appDataTruncated: true } });
  assert.equal(t.appDataTruncated, true);
  const f = rm.buildDiskRow({ disk: { freeBytes: 50 * GB, totalBytes: 500 * GB, appDataBytes: 10 * GB } });
  assert.equal(f.appDataTruncated, false);
  const vm = (row) => A.buildStatusVM({ raw: { rows: [row], generatedAt: '2026-10-01T12:00:00Z' }, nowMs: NOW }).rows.find((r) => r.key === 'disk');
  assert.match(vm(t).fig.appLabel, /^≈/);
  assert.doesNotMatch(vm(f).fig.appLabel, /≈/);
});

test('adapter draws the Calendar row with a sign-in-again fix to the calendar route', () => {
  const raw = { generatedAt: '2026-10-01T12:00:00Z', rows: [rm.buildCalendarRow({ calendar: connected({ needsReauth: true }) })] };
  const row = A.buildStatusVM({ raw, nowMs: NOW }).rows.find((r) => r.key === 'calendar');
  assert.equal(row.name, 'Google Calendar');
  assert.equal(row.state, 'warn');
  assert.equal(row.note, 'Google Calendar needs you to sign in again');
  assert.equal(row.fix.route, 'settings');
  assert.equal(row.line, 'Needs you to sign in again · read 5 minutes ago');
  const absent = A.buildStatusVM({ raw: { generatedAt: raw.generatedAt, rows: [] }, nowMs: NOW }).rows;
  assert.equal(absent.some((r) => r.key === 'calendar'), false);
});

test('status-service reads calendarStatus through its dep; a throwing dep never fails the screen', async () => {
  const base = {
    now: () => NOW, userDataDir: () => null, version: () => '1.7.0', settings: () => ({}), db: () => ({}), dbPath: () => null,
    updater: () => ({ state: 'idle', currentVersion: '1.7.0' }), sheetsLast: () => null,
    collector: () => { throw new Error('x'); }, statfs: async () => ({ bavail: 100, bsize: GB, blocks: 500 }),
    census: async () => null, backupManual: async () => ({ ok: true }), openPath: async () => '',
  };
  const a = await svc.createStatusService({ ...base, calendar: () => connected({ needsReauth: true }) }).loadStatus({});
  assert.equal(a.rows.find((r) => r.key === 'calendar').reason, 'needs_reauth');
  const b = await svc.createStatusService({ ...base, calendar: () => { throw new Error('boom'); } }).loadStatus({});
  assert.equal(b.rows.some((r) => r.key === 'calendar'), false);
});

test('B6-M1: an enabled source with lastError is amber read_failed; a read older than 2 days stays ok (reason stale)', () => {
  const failed = rm.buildCalendarRow({ nowMs: NOW, calendar: connected({ sources: [{ id: 'a', enabled: true, lastError: 'Network failed' }] }) });
  assert.equal(failed.state, 'warn');
  assert.equal(failed.reason, 'read_failed');
  assert.equal(failed.problem, null);
  const stale = rm.buildCalendarRow({ nowMs: NOW, calendar: connected({ lastReadAt: '2026-09-28T12:00:00Z' }) });
  assert.equal(stale.state, 'ok'); // B6-M2: calendar reads on open, so an old read is not a fault
  assert.equal(stale.reason, 'stale');
  assert.equal(rm.problemsOf(rm.buildStatus({ nowMs: NOW, calendar: connected({ lastReadAt: '2026-09-28T12:00:00Z' }) })).length, 0);
  const fresh = rm.buildCalendarRow({ nowMs: NOW, calendar: connected({ lastReadAt: '2026-09-30T13:00:00Z' }) });
  assert.equal(fresh.state, 'ok');
  const vm = (row) => A.buildStatusVM({ raw: { rows: [row], generatedAt: '2026-10-01T12:00:00Z' }, nowMs: NOW }).rows.find((r) => r.key === 'calendar');
  assert.equal(vm(failed).note, 'Couldn\u2019t read Google Calendar');
  assert.match(vm(stale).note, /^Last read 3 days ago$/);
  // B6-M1: one line, age said once
  assert.equal(vm(stale).line, 'Last read 3 days ago');
  assert.equal(vm(failed).line, 'Couldn\u2019t read \u00b7 5 minutes ago');
  assert.equal(vm(rm.buildCalendarRow({ nowMs: NOW, calendar: connected() })).line, 'Read 5 minutes ago');
});

test('B6-L1: connected with no calendar ticked says so and points to Settings', () => {
  const r = rm.buildCalendarRow({ nowMs: NOW, calendar: connected({ sources: [{ id: 'a', enabled: false }], lastReadAt: null }) });
  assert.equal(r.reason, 'none_ticked');
  assert.equal(r.calendars, 0);
  assert.equal(A.buildStatusVM({ raw: { rows: [r], generatedAt: '2026-10-01T12:00:00Z' }, nowMs: NOW }).rows.find((x) => x.key === 'calendar').line, 'No calendars ticked');
  const row = A.buildStatusVM({ raw: { rows: [r], generatedAt: '2026-10-01T12:00:00Z' }, nowMs: NOW }).rows.find((x) => x.key === 'calendar');
  assert.equal(row.note, 'No calendars ticked');
  assert.equal(row.fix.route, 'settings');
});

test('B6-L2/L5: reauth figure carries the last-read age; ok path; adapter order; note parity with the sync engine', () => {
  const vm = (calendar) => A.buildStatusVM({ raw: { rows: rm.buildStatus({ nowMs: NOW, calendar }).rows, generatedAt: '2026-10-01T12:00:00Z' }, nowMs: NOW }).rows;
  const re = vm(connected({ needsReauth: true })).find((r) => r.key === 'calendar');
  assert.equal(re.fig.text, 'Read 5 minutes ago');
  assert.equal(re.fix.label, 'Sign in again');
  const ok = vm(connected()).find((r) => r.key === 'calendar');
  assert.equal(ok.fig.text, 'Connected');
  assert.equal(ok.when, '5 minutes ago');
  assert.equal(ok.fix.label, 'Open Calendar');
  assert.equal(vm(connected({ sources: [{ enabled: true }, { enabled: true }] })).find((r) => r.key === 'calendar').fig.text, '2 calendars');
  const keys = vm(connected()).map((r) => r.key);
  assert.ok(keys.indexOf('calendar') > keys.indexOf('sheets') && keys.indexOf('calendar') < keys.indexOf('backups'));
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron/calendar/sync-engine.js'), 'utf8');
  const m = src.match(/NEEDS_REAUTH_MESSAGE = '([^']+)'/);
  assert.equal(`${re.note}.`, m[1]);
});

test('B6-L2: read_failed has its own figure; the calendar count is said once', () => {
  const vm = (calendar) => A.buildStatusVM({ raw: { rows: rm.buildStatus({ nowMs: NOW, calendar }).rows, generatedAt: '2026-10-01T12:00:00Z' }, nowMs: NOW }).rows.find((r) => r.key === 'calendar');
  assert.equal(vm(connected({ sources: [{ id: 'a', enabled: true, lastError: 'x' }] })).fig.text, 'Read failed');
  const two = vm(connected({ sources: [{ enabled: true }, { enabled: true }] }));
  assert.equal(two.fig.text, '2 calendars');
  assert.equal(two.line, 'Read 5 minutes ago');
});

// B6-M1 (critic): Status, the Calendar header and Settings answer "sign in again?" from the same
// calendarStatus() payload, ticked sources only, on a real migrated database.
test('B6-M1: reauth parity on a real database, ticked and unticked', async () => {
  const { freshDb } = require('./fixtures/v17-ipc-calendar-harness');
  const E = await import(pathToFileURL(path.join(__dirname, '..', 'renderer/social/adapters/event-calendar-adapter.js')).href);
  const { calendarStatus } = require('../electron/v2/read-models/event-calendar-read-model');
  const db = freshDb();
  const t = '2026-10-01T10:00:00.000Z';
  db.prepare(`INSERT INTO calendar_sources (id, account_email, calendar_id, display_name, kind, enabled, created_at, updated_at)
              VALUES ('s1', 'a@b.co', 'cal1', 'Shows', 'shows', 1, ?, ?)`).run(t, t);
  db.prepare(`INSERT INTO calendar_sync_state (source_id, last_sync_at, last_error, needs_reauth, updated_at) VALUES ('s1', ?, 'invalid_grant', 1, ?)`).run(t, t);
  const service = () => svc.createStatusService({
    now: () => NOW, userDataDir: () => '/tmp/ud', version: () => '1.7.0', settings: () => ({}), db: () => db, dbPath: () => null,
    updater: () => ({ state: 'idle', currentVersion: '1.7.0' }), sheetsLast: () => null,
    calendar: (d) => calendarStatus({ db: d }),
    collector: () => { throw new Error('x'); }, statfs: async () => ({ bavail: 100, bsize: GB, blocks: 500 }),
    census: async () => null, backupManual: async () => ({ ok: true }), openPath: async () => '',
  });
  const both = async () => {
    const row = (await service().loadStatus({})).rows.find((r) => r.key === 'calendar');
    const header = E.readStatusVM(calendarStatus({ db }), { nowMs: NOW });
    return { row, header };
  };
  let r = await both();
  assert.equal(r.row.reason, 'needs_reauth');
  assert.equal(r.header.state, 'reauth');
  db.prepare("UPDATE calendar_sources SET enabled = 0 WHERE id = 's1'").run();
  r = await both();
  assert.notEqual(r.row.reason, 'needs_reauth', 'unticked: Status agrees with the Calendar header');
  assert.notEqual(r.header.state, 'reauth');
  try { db.close(); } catch (_) { /* best effort */ }
});

test('B6-L1: the walk-budget flag reaches the disk row, and the adapter prefixes the size with ≈', async () => {
  const s = svc.createStatusService({
    now: () => NOW, userDataDir: () => '/tmp/ud', version: () => '1.7.0', settings: () => ({}), db: () => null, dbPath: () => null,
    updater: () => ({ state: 'idle', currentVersion: '1.7.0' }), sheetsLast: () => null,
    collector: () => { throw new Error('x'); }, statfs: async () => ({ bavail: 100, bsize: GB, blocks: 500 }),
    lastAppBytes: () => ({ bytes: 3 * GB, atMs: NOW, truncated: true }),
    census: async () => null, backupManual: async () => ({ ok: true }), openPath: async () => '',
  });
  const raw = await s.loadStatus({});
  assert.equal(raw.rows.find((r) => r.key === 'disk').appDataTruncated, true);
  const disk = A.buildStatusVM({ raw, nowMs: NOW }).rows.find((r) => r.key === 'disk');
  assert.match(JSON.stringify(disk), /≈/);
});

// B6-M1: Status decides "connected" like calendar:status does (a signed-in Google account),
// not by the mere presence of calendar rows (a sign-out keeps them, unticked).
const cs = (over = {}) => () => ({ available: true, connected: true, sources: [{ id: 's1', enabled: false }], needsReauth: false, lastReadAt: null, ...over });
const fakeSvc = (accounts, configured = true) => () => ({ connectedAccounts: () => accounts, configured: () => configured });

test('B6-M1: signed out (rows kept, no account) -> no Status calendar row', () => {
  const facts = svc.calendarFacts({ db: {}, calendarStatus: cs(), getService: fakeSvc([]) });
  assert.equal(facts.connected, false);
  assert.equal(rm.buildStatus({ nowMs: NOW, calendar: facts }).rows.some((r) => r.key === 'calendar'), false);
});

test('B6-M1: token lost but sources still ticked -> no row either (header says not connected)', () => {
  const facts = svc.calendarFacts({ db: {}, calendarStatus: cs({ sources: [{ id: 's1', enabled: true }], lastReadAt: '2026-10-01T11:55:00Z' }), getService: fakeSvc([]) });
  assert.equal(rm.buildStatus({ nowMs: NOW, calendar: facts }).rows.some((r) => r.key === 'calendar'), false);
});

test('B6-M1: a signed-in account shows the row; a missing service never throws and hides it', () => {
  const on = svc.calendarFacts({ db: {}, calendarStatus: cs(), getService: fakeSvc(['a@x.com']) });
  assert.equal(rm.buildStatus({ nowMs: NOW, calendar: on }).rows.find((r) => r.key === 'calendar').reason, 'none_ticked');
  const none = svc.calendarFacts({ db: {}, calendarStatus: cs(), getService: () => { throw new Error('no service'); } });
  assert.equal(none.connected, false);
  assert.equal(none.configured, false);
});

test('B6-L1: unconfigured build offers Open Calendar settings, not a primary sign-in', () => {
  const facts = svc.calendarFacts({ db: {}, calendarStatus: cs({ needsReauth: true, sources: [{ id: 's', enabled: true }] }), getService: fakeSvc(['a@x.com'], false) });
  const vm = (f) => A.buildStatusVM({ raw: { generatedAt: '2026-10-01T12:00:00Z', rows: rm.buildStatus({ nowMs: NOW, calendar: f }).rows }, nowMs: NOW }).rows.find((r) => r.key === 'calendar');
  const row = vm(facts);
  assert.equal(row.fix.label, 'Open Calendar settings');
  assert.notEqual(row.fix.tone, 'primary');
  const cfg = vm({ ...facts, configured: true });
  assert.equal(cfg.fix.label, 'Sign in again');
});
