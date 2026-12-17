'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// fix16 wiring w-capture, items 1 and 2.
//   1. capture-host importCurrentRun (and so the PANEL.IMPORT handler, which
//      calls it) refuses on a CONFIRMED edition reader, and refuses a run whose
//      accountId is tombstoned (merge-move-r2-1). An unknown role (no role
//      file, or a damaged one) imports exactly as before.
//   2. sync-import commitSyncImport refuses a tombstoned account id, naming the
//      artist it was merged into.
// Harness follows tests/fix16-secrets-capture-origin.test.js: Electron stubbed,
// a real capture window object graph, a real bootstrapped database.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EE = require('events');

process.env.ALLOW_LEGACY_COLLECTION = '1';
process.env.SA_ENABLE_COLLECTION = '1';

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wire-capture-import-'));

const handlers = {};
const allWcs = [];
let wcId = 1;
class WC extends EE {
  constructor() { super(); this.id = wcId++; this.mainFrame = { url: '', framesInSubtree: [] }; allWcs.push(this); }
  getURL() { return 'https://artists.spotify.com/'; }
  isDestroyed() { return false; }
  send() {}
  setAudioMuted() {}
  setWindowOpenHandler() {}
  setUserAgent() {}
  loadFile() { return Promise.resolve(); }
  loadURL() { return Promise.resolve(); }
  executeJavaScript() { return Promise.resolve({ hasForm: false, hasUser: false, username: '', password: '' }); }
  get debugger() { return { attach() {}, on() {}, sendCommand() { return Promise.resolve(); }, isAttached() { return false; } }; }
}
class View { constructor() { this.webContents = new WC(); } setBounds() {} }
class Win extends EE {
  constructor() { super(); this.contentView = { addChildView() {} }; }
  getContentSize() { return [1652, 900]; }
  close() {} isDestroyed() { return false; } destroy() {}
}
const ses = {
  setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, getUserAgent: () => 'Mozilla Electron/41', setUserAgent() {},
  cookies: { flushStore: async () => {} }, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
  clearStorageData: async () => {}, getStoragePath: () => UD,
};
const electron = {
  BaseWindow: Win, WebContentsView: View, BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { on: (c, f) => { handlers[c] = f; }, handle: (c, f) => { handlers[c] = f; }, removeHandler() {} },
  session: { fromPartition: () => ses },
  app: { getPath: () => UD, getName: () => 'Fanmetrics', isPackaged: false, getVersion: () => '1.6.0' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + s),
    decryptString: (b) => b.toString().slice(4),
    getSelectedStorageBackend: () => 'keychain',
  },
  crashReporter: { start() {} },
  shell: { openExternal: () => Promise.resolve() },
};
const noop = () => {};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron;
  if (request === 'electron-log') return { info: noop, warn: noop, error: noop, debug: noop, transports: { file: {} } };
  if (request === '../ipc-handlers' && parent && /capture-host\.js$/.test(parent.filename)) {
    return { _isAllowedExternalUrl: () => false };
  }
  return origLoad.apply(this, arguments);
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const host = require('../electron/capture/capture-host');
const { buildSyncPreview, commitSyncImport, tombstonedImportRefusal } = require('../electron/sync-import');

process.on('exit', () => {
  try { host.closeCapture(); } catch (_) {}
  try { closeDatabase(); } catch (_) {}
  Module._load = origLoad;
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch (_) {}
});

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROLE_FILE = path.join(UD, 'edition-last-role.json');
const TOMB_FILE = path.join(UD, 'tombstones.json');
const NOW = '2026-09-01T00:00:00.000Z';

let n = 0;
function fresh() {
  closeDatabase();
  n++;
  bootstrap(path.join(UD, `w-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(A, 'Elias Thorne III', NOW, NOW);
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(B, 'Real Artist', NOW, NOW);
  fs.rmSync(ROLE_FILE, { force: true });
  fs.rmSync(TOMB_FILE, { force: true });
  return db;
}
const role = (r) => fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: r, at: NOW }));
const mergeAway = (from, to) => fs.writeFileSync(TOMB_FILE, JSON.stringify({ accountIds: [from], mergedInto: { [from]: to }, updatedAt: Date.now() }));
const removed = (id) => fs.writeFileSync(TOMB_FILE, JSON.stringify({ accountIds: [id], updatedAt: Date.now() }));

const STREAMING = {
  platform: 'spotify',
  kind: 'streaming',
  artistRef: { id: '5Vwb', name: 'Elias Thorne III' },
  capturedAt: '2026-06-08',
  period: { label: 'last_28_days' },
  account: { followers: 2030, monthlyListeners: 2803, saves: 170, playlistAdds: 364 },
  releases: [
    { title: 'September', isrc: 'USZZ97891058', releaseType: 'single', releaseDate: '2026-05-07',
      allTimeStreams: 5362, last7dStreams: 1116, signals: { saves: 170, playlistAdds: 364 } },
  ],
};

// ── 2. commitSyncImport ─────────────────────────────────────────────────────

test('commitSyncImport refuses a merged-away (tombstoned) artist id and writes nothing', () => {
  const db = fresh();
  const prev = buildSyncPreview(A, STREAMING);
  assert.ok(prev.ok && prev.token, 'premise: the preview staged a token');
  mergeAway(A, B);
  const res = commitSyncImport(A, prev.token);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_IMPORT_TOMBSTONED');
  assert.match(res.errors[0], /merged into "Real Artist"/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM releases').get().n, 0, 'nothing landed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n, 0);

  // Control: the same token commits once the id is no longer tombstoned.
  fs.rmSync(TOMB_FILE, { force: true });
  const ok = commitSyncImport(A, prev.token);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id = ?').get(A).n, 1);
});

test('commitSyncImport refuses a removed (tombstoned, not merged) artist id', () => {
  fresh();
  const prev = buildSyncPreview(A, STREAMING);
  removed(A);
  const res = commitSyncImport(A, prev.token);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_IMPORT_TOMBSTONED');
  assert.equal(tombstonedImportRefusal(B), null, 'other artists are untouched');
});

// ── 1. capture-host ─────────────────────────────────────────────────────────

test('_importRefusal: confirmed reader and tombstoned id refuse; unknown role imports as today', () => {
  fresh();
  const run = { accountId: A };
  assert.equal(host._importRefusal(run), null, 'no role file: today\'s behaviour');
  role('writer');
  assert.equal(host._importRefusal(run), null, 'confirmed writer');
  fs.writeFileSync(ROLE_FILE, '{"role":"rea');
  assert.equal(host._importRefusal(run), null, 'a damaged role file is not a confirmed reader');
  fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'viewer' }));
  assert.equal(host._importRefusal(run), null, 'an unknown role is not a confirmed reader');
  role('reader');
  const r = host._importRefusal(run);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_READER_READ_ONLY');
  fs.rmSync(ROLE_FILE, { force: true });
  mergeAway(A, B);
  const t = host._importRefusal(run);
  assert.equal(t.code, 'E_IMPORT_TOMBSTONED');
  assert.match(t.error, /Real Artist/);
});

test('importCurrentRun and the PANEL.IMPORT handler refuse a reader and a tombstoned run before building anything', async (t) => {
  fresh();
  const opened = host.openCapture(A, 'spotify', null);
  assert.ok(opened && !opened.error, `capture opened: ${JSON.stringify(opened)}`);
  t.after(() => { try { host.closeCapture(); } catch (_) {} });

  // Control: no role, not tombstoned -> today's path, which reaches the
  // ingest and reports the empty capture (no refusal code).
  const control = await host.importCurrentRun();
  assert.equal(control.code, undefined, JSON.stringify(control));
  assert.match(control.error, /nothing was captured|Nothing captured/i);

  // A window opened before this Mac became a confirmed reader.
  role('reader');
  const r1 = await host.importCurrentRun();
  assert.equal(r1.code, 'E_READER_READ_ONLY');
  assert.match(host.getCaptureStatus().importResult.error, /writer Mac/);

  // The panel's own button goes through the same refusal. The handler only
  // answers the current panel view, so every view is offered as the sender.
  const senders = allWcs.map((w) => ({ sender: w }));
  fs.rmSync(ROLE_FILE, { force: true });
  mergeAway(A, B);
  for (const ev of senders) await handlers['capture-panel:import'](ev);
  const st = host.getCaptureStatus();
  assert.ok(st.importResult && /merged into "Real Artist"/.test(st.importResult.error),
    `the panel shows the tombstone refusal: ${JSON.stringify(st.importResult)}`);

  const r2 = await host.importCurrentRun();
  assert.equal(r2.code, 'E_IMPORT_TOMBSTONED');
});
