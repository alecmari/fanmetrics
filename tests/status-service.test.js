'use strict';

// 1.6 B5 — status-service: fact gathering with fakes, backups folder read,
// the two actions, and the IPC / settings wiring pins.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const svc = require('../electron/status-service');

const GB = 1024 * 1024 * 1024;
const NOW = Date.parse('2026-09-30T18:00:00Z');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function fakes(over = {}) {
  return {
    now: () => NOW,
    userDataDir: () => null,
    version: () => '1.6.0',
    settings: () => ({ autoScrapeEnabled: false }),
    db: () => null,
    dbPath: () => null,
    updater: () => ({ state: 'idle', currentVersion: '1.6.0' }),
    sheetsLast: () => null,
    collector: () => { throw new Error('unused'); },
    statfs: async () => ({ bavail: 100, bsize: GB, blocks: 500 }),
    census: async () => ({ totalBytes: 14 * GB }),
    backupManual: async () => ({ ok: true, path: '/x' }),
    openPath: async () => '',
    ...over,
  };
}

test('loadStatus composes every row from injected facts; an unavailable source makes ONE row unknown, never a failure', async () => {
  const s = svc.createStatusService(fakes());
  const out = await s.loadStatus({ role: 'writer' });
  assert.deepEqual(out.rows.map((r) => r.key), ['captures', 'schedule', 'sheets', 'backups', 'disk', 'app']);
  const by = Object.fromEntries(out.rows.map((r) => [r.key, r]));
  assert.equal(by.captures.state, 'unknown', 'no database → unknown, not green');
  assert.equal(by.schedule.state, 'off');
  assert.equal(by.backups.state, 'unknown');
  assert.equal(by.disk.freeBytes, 100 * GB);
  assert.equal(by.disk.appDataBytes, null, 'no userData dir → the size is unknown');
  assert.equal(by.app.version, '1.6.0');
  assert.deepEqual(out.notify, { enabled: true, nextReminderAt: null });
});

test('disk: statfs failure is unknown (null), the app-data size comes from the census, and "light" never walks', async () => {
  let walks = 0;
  const s = svc.createStatusService(fakes({
    userDataDir: () => '/tmp/ud',
    statfs: async () => { throw new Error('nope'); },
    census: async () => { walks += 1; return { totalBytes: 14 * GB }; },
  }));
  const light = await s.loadStatus({ light: true });
  assert.equal(walks, 0, 'light never starts the walk');
  assert.equal(light.rows.find((r) => r.key === 'disk').state, 'unknown');
  assert.equal(light.rows.find((r) => r.key === 'disk').freeBytes, null);
  const full = await s.loadStatus({});
  assert.equal(walks, 1);
  assert.equal(full.rows.find((r) => r.key === 'disk').appDataBytes, 14 * GB);
  await s.loadStatus({});
  assert.equal(walks, 1, 'cached for ten minutes');
});

test('the settings switch reaches the payload (default ON; false → off, no reminder)', async () => {
  const off = await svc.createStatusService(fakes({ settings: () => ({ statusNotifyEnabled: false }) })).loadStatus({});
  assert.deepEqual(off.notify, { enabled: false, nextReminderAt: null });
});

test('readBackupsSummary: newest regular .sqlite file, tag parsed, symlinks and empty files ignored, missing dir = none, unreadable = null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-backups-'));
  try {
    assert.deepEqual(svc.readBackupsSummary(path.join(dir, 'nope')), { newest: null, count: 0 });
    assert.equal(svc.readBackupsSummary(null), null);
    const old = path.join(dir, '20260901-120000-pre-migration.sqlite');
    const fresh = path.join(dir, '20260929-101500-manual.sqlite');
    fs.writeFileSync(old, 'x'.repeat(10));
    fs.writeFileSync(fresh, 'y'.repeat(20));
    fs.writeFileSync(path.join(dir, 'empty.sqlite'), '');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hi');
    fs.symlinkSync(old, path.join(dir, '20260930-000000-link.sqlite'));
    fs.utimesSync(old, new Date('2026-09-01T12:00:00Z'), new Date('2026-09-01T12:00:00Z'));
    fs.utimesSync(fresh, new Date('2026-09-29T10:15:00Z'), new Date('2026-09-29T10:15:00Z'));
    const r = svc.readBackupsSummary(dir);
    assert.equal(r.count, 2);
    assert.equal(r.newest.name, '20260929-101500-manual.sqlite');
    assert.equal(r.newest.tag, 'manual');
    assert.equal(r.newest.bytes, 20);
    assert.equal(r.newest.at, Date.parse('2026-09-29T10:15:00Z'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backupNow uses the existing manual backup and never throws; showStorage opens the data folder', async () => {
  const ok = await svc.createStatusService(fakes()).backupNow();
  assert.deepEqual(ok, { ok: true, at: new Date(NOW).toISOString() });
  assert.deepEqual(await svc.createStatusService(fakes({ backupManual: async () => ({ ok: false, code: 'no-db' }) })).backupNow(), { ok: false, code: 'no-db' });
  assert.deepEqual(await svc.createStatusService(fakes({ backupManual: async () => { throw new Error('x'); } })).backupNow(), { ok: false, code: 'backup-failed' });
  const opened = [];
  const sh = svc.createStatusService(fakes({ userDataDir: () => '/tmp/ud', openPath: async (p) => { opened.push(p); return ''; } }));
  assert.deepEqual(await sh.showStorage(), { ok: true });
  assert.deepEqual(opened, ['/tmp/ud']);
  assert.equal((await svc.createStatusService(fakes({ userDataDir: () => '/tmp/ud', openPath: async () => 'denied' })).showStorage()).ok, false);
  assert.equal((await svc.createStatusService(fakes()).showStorage()).ok, false);
});

test('readScheduledRuns reads only scheduled runs from a fake db and survives a broken one', () => {
  const db = { prepare: (sql) => { assert.match(sql, /run_type = 'scheduled'/); return { all: (since) => { assert.match(since, /^2026-09-29/); return [{ startedAt: 'a', status: 'success' }]; } }; } };
  assert.deepEqual(svc.readScheduledRuns(db, NOW), [{ startedAt: 'a', status: 'success' }]);
  assert.deepEqual(svc.readScheduledRuns({ prepare: () => { throw new Error('x'); } }, NOW), []);
  assert.deepEqual(svc.readScheduledRuns(null, NOW), []);
});

// ── wiring pins ─────────────────────────────────────────────────────────────

test('IPC: status:load / backup-now / show-storage are in contract, preload mirror and handlers', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  const want = { LOAD: 'status:load', BACKUP_NOW: 'status:backup-now', SHOW_STORAGE: 'status:show-storage' };
  const preload = read('electron/preload.js');
  const handlers = read('electron/ipc-handlers.js');
  for (const [k, v] of Object.entries(want)) {
    assert.equal(CHANNELS.STATUS[k], v);
    assert.ok(preload.includes(`'${v}'`), `preload mirrors ${v}`);
    assert.match(handlers, new RegExp(`CHANNELS\\.STATUS\\.${k}`), `handler for ${k}`);
  }
  for (const m of ['load:', 'backupNow:', 'showStorage:']) assert.match(preload, new RegExp(`status: \\{[\\s\\S]*${m}`));
  assert.match(handlers, /validateSender\(event\);\s*let role = 'writer'/, 'status:load validates its sender before anything else');
});

test('the status settings key is allowlisted and strictly boolean', () => {
  const { ALLOWED_SETTINGS_KEYS, validateSettingsPatch } = require('../electron/shared/validate');
  assert.ok(ALLOWED_SETTINGS_KEYS.has('statusNotifyEnabled'));
  assert.deepEqual(validateSettingsPatch({ statusNotifyEnabled: true }), { statusNotifyEnabled: true });
  assert.deepEqual(validateSettingsPatch({ statusNotifyEnabled: false }), { statusNotifyEnabled: false });
  for (const bad of ['true', 'false', 1, 0, null, {}, []]) {
    assert.throws(() => validateSettingsPatch({ statusNotifyEnabled: bad }), /statusNotifyEnabled must be a boolean/, JSON.stringify(bad));
  }
});

test('the nightly backup job lives in main-process code, never in the read model or the status service', () => {
  const pure = read('electron/status-service.js') + read('electron/v2/read-models/status-read-model.js');
  assert.doesNotMatch(pure, /setInterval|node-cron/);
  assert.doesNotMatch(read('electron/v2/read-models/status-read-model.js'), /TODO\(owner decision pending\)/);
  assert.match(read('electron/backup-service.js'), /setInterval/);
  assert.match(read('electron/main.js'), /require\('\.\/backup-service'\)\.getBackupService\(\)\.start\(\)/);
  for (const f of ['renderer/social/adapters/status-adapter.js', 'renderer/social/screens/status/handlers.js']) {
    assert.doesNotMatch(read(f), /setInterval|nightly-state/, `${f}: no scheduling in the renderer`);
  }
});
