'use strict';

// fix16 ipc-guard (break-it sweep ipc-surface-r1-3, -r1-4).
//   r1-3  ACCOUNTS.DELETE_PLATFORM answered ok while the history purge threw
//         (or the DB was closed): the platform left the roster but every post
//         stayed in SQLite. Now the purge runs first; a failed purge changes
//         nothing and says so.
//   r1-4  EXPORT.OPEN took a raw path from the renderer and handed any file
//         under Downloads/Desktop/tmp (an executable .command, a symlink) to
//         shell.openPath; CSV preview-path followed symlinks out of the user
//         roots. Now: ledger ids only, export file types only, and the CSV
//         containment is checked on the resolved path.
// Each assertion failed on the pre-fix code.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-ipc-del-'));
function stub(spec, exports) {
  const r = require.resolve(spec);
  require.cache[r] = { id: r, filename: r, loaded: true, exports };
}
const H = new Map();
const opened = [];
stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });
stub('electron', {
  ipcMain: { handle: (c, f) => H.set(c, f), on() {}, removeAllListeners() {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openPath: async (p) => { opened.push(p); return ''; }, openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showSaveDialog: async () => ({ canceled: true }), showOpenDialog: async () => ({ canceled: true }) },
  clipboard: { writeText() {}, readText: () => '' },
});
const ACCT = 'aaaaaaaa-0000-4000-8000-000000000001';
const accounts = { accounts: [{ id: ACCT, name: 'A', platforms: { tiktok: { username: 'x', enabled: true } } }], revision: 0 };
const updated = [];
stub('../electron/store', {
  loadSettings: () => ({ aiEnabled: false }), loadAccounts: () => accounts, loadLatestData: () => ({}), loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }), loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  peekCorruptWarnings: () => [], drainCorruptWarnings: () => [], acknowledgeCorruptFile() {},
  updateAccount: async (a) => { updated.push(a); },
});
stub('../electron/scrape-gate', { withAccountQuiesced: async (_, fn) => fn() });

const wm = require('../electron/v2/write-models/accounts');
const realPurge = wm.purgePlatformData;
const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
require('../electron/ipc-handlers').registerIpcHandlers();
const { CHANNELS } = require('../electron/ipc-contract');
const EV = { senderFrame: { url: new URL('file://' + path.join(__dirname, '..', 'renderer', 'index.html')).href, isMainFrame: true } };
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('r1-3: a purge that throws leaves the account as it was and reports the failure', async () => {
  wm.purgePlatformData = () => { throw new Error('database is locked'); };
  try {
    updated.length = 0;
    const res = await H.get(CHANNELS.ACCOUNTS.DELETE_PLATFORM)(EV, ACCT, 'tiktok');
    assert.notEqual(res.ok, true, JSON.stringify(res));
    assert.match(res.error, /nothing changed/);
    assert.equal(updated.length, 0, 'the roster was not rewritten');
  } finally { wm.purgePlatformData = realPurge; }
});

test('r1-3: a closed database (purge → null) is a failure too', async () => {
  wm.purgePlatformData = () => null;
  try {
    updated.length = 0;
    const res = await H.get(CHANNELS.ACCOUNTS.DELETE_PLATFORM)(EV, ACCT, 'tiktok');
    assert.ok(res.error, JSON.stringify(res));
    assert.equal(updated.length, 0);
  } finally { wm.purgePlatformData = realPurge; }
});

test('r1-3: a purge that works drops the platform from the roster and answers ok', async () => {
  updated.length = 0;
  const res = await H.get(CHANNELS.ACCOUNTS.DELETE_PLATFORM)(EV, ACCT, 'tiktok');
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.purge.ok, true);
  assert.equal(updated.length, 1);
  assert.deepEqual(updated[0].platforms, {});
});

test('r1-3: history purged but the roster write fails → an honest "still listed" answer, not the raw error', async () => {
  const store = require('../electron/store');
  const realUpdate = store.updateAccount;
  store.updateAccount = async () => { throw new Error('EACCES: permission denied, open accounts.json'); };
  try {
    const res = await H.get(CHANNELS.ACCOUNTS.DELETE_PLATFORM)(EV, ACCT, 'tiktok');
    assert.notEqual(res.ok, true, JSON.stringify(res));
    assert.equal(res.code, 'E_PLATFORM_STILL_LISTED');
    assert.match(res.error, /history was removed, but the platform is still listed/);
    assert.doesNotMatch(res.error, /EACCES/);
    assert.equal(res.purge.ok, true);
  } finally { store.updateAccount = realUpdate; }
});

test('r1-4: export:open refuses a raw path (executable under tmp)', async () => {
  const p = path.join(TEST_BASE, 'evil.command');
  fs.writeFileSync(p, '#!/bin/sh\necho hi\n');
  fs.chmodSync(p, 0o755);
  opened.length = 0;
  const res = await H.get(CHANNELS.EXPORT.OPEN)(EV, p);
  assert.ok(res.error, JSON.stringify(res));
  assert.deepEqual(opened, []);
});

test('r1-4: export:open refuses a ledger row whose file is not an export type, or a symlink to one', async () => {
  const { recordExport } = require('../electron/v2/write-models/export-history');
  const app = path.join(TEST_BASE, 'payload.command');
  fs.writeFileSync(app, '#!/bin/sh\n');
  const link = path.join(TEST_BASE, 'looks-like.csv');
  fs.symlinkSync(app, link);
  const bad = recordExport({ kind: 'spreadsheet', format: 'csv', filePath: app });
  const sneaky = recordExport({ kind: 'spreadsheet', format: 'csv', filePath: link });
  opened.length = 0;
  for (const row of [bad, sneaky]) {
    const id = row && (row.id || (row.row && row.row.id));
    assert.ok(id, `recordExport returned an id: ${JSON.stringify(row)}`);
    const res = await H.get(CHANNELS.EXPORT.OPEN)(EV, id);
    assert.ok(res.error, JSON.stringify(res));
  }
  assert.deepEqual(opened, []);
  // control: a real .csv export opens.
  const good = path.join(TEST_BASE, 'export.csv');
  fs.writeFileSync(good, 'a\n1\n');
  const ok = recordExport({ kind: 'spreadsheet', format: 'csv', filePath: good });
  const res = await H.get(CHANNELS.EXPORT.OPEN)(EV, ok.id || ok.row.id);
  assert.equal(res.success, true, JSON.stringify(res));
  assert.deepEqual(opened, [good]);
});

test('r1-4: CSV preview-path refuses a symlink under tmp that points outside the user roots', async () => {
  const link = path.join(TEST_BASE, 'hosts.csv');
  fs.symlinkSync('/etc/hosts', link);
  const res = await H.get(CHANNELS.CSV_IMPORT.PREVIEW_PATH)(EV, ACCT, link, null);
  assert.equal(res.error, 'File path not allowed', JSON.stringify(res).slice(0, 200));
  // control: a real file under tmp still previews (macOS tmp is behind /private).
  const real = path.join(TEST_BASE, 'real.csv');
  fs.writeFileSync(real, 'date,streams\n2026-09-01,1\n');
  const ok = await H.get(CHANNELS.CSV_IMPORT.PREVIEW_PATH)(EV, ACCT, real, null);
  assert.notEqual(ok.error, 'File path not allowed', JSON.stringify(ok).slice(0, 200));
  assert.ok(getDb());
});
