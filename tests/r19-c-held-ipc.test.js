'use strict';
// 1.9 Plan C Task 8, fix round 4 (R83): the held-run IPC handlers
// (capture:held:list, capture:held:save, capture:held:discard) never return an
// exception's text. A throw is answered with plain words and a code; a key
// that does not validate is "no unsaved run". Same stubbing as
// tests/fix16-ipc-guard-reader-writes.test.js; the capture host is a stub
// whose held functions throw with internal detail in their messages.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-held-ipc-'));
const reg = new Map();

function stub(spec, exports) {
  const r = require.resolve(spec, { paths: [path.join(ROOT, 'electron'), ROOT] });
  require.cache[r] = { id: r, filename: r, loaded: true, exports };
}
stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });
stub('electron', {
  ipcMain: { handle: (c, f) => reg.set(c, f), on() {}, removeAllListeners() {}, removeHandler() {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {}, openPath: async () => '' },
  app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false, on() {}, whenReady: () => Promise.resolve() },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld() {} },
  ipcRenderer: { invoke() {}, on() {} },
  powerSaveBlocker: null,
});
stub('./scraper-runner', {
  runScraper: async () => ({ success: true }),
  runAllScrapers: async () => ({ success: true }),
  makeWindowEmitter: () => () => {},
  withSharedSession: async (_k, fn) => fn(),
  cancelAllScrapes() {}, cancelScrapesForAccount() {},
});
stub('../src/scrapers/post-refresh', { refreshPost: async () => ({}) });

const SECRET = 'SQLITE_ERROR: no such table: internal_detail at /Users/someone/secret.sqlite';
const HELD_WORDS = Object.freeze({
  E_HELD_NONE: 'There is no unsaved run for this artist and site.',
  E_HELD_SAVE_FAILED: 'This run couldn’t be saved right now. Nothing was saved. Try again.',
  DISCARD_FAILED: 'This unsaved run couldn’t be discarded right now. Try again in a moment.',
});
const calls = [];
stub('./capture/capture-host', {
  HELD_WORDS,
  listHeld: () => { calls.push('list'); throw new Error(SECRET); },
  saveHeldRun: async () => { calls.push('save'); throw Object.assign(new Error(SECRET), { code: 'ERR_SQLITE_ERROR' }); },
  discardHeld: () => { calls.push('discard'); throw Object.assign(new Error(SECRET), { code: 'EACCES' }); },
  openCapture: () => ({ ok: true }),
  importCurrentRun: async () => ({ ok: true }),
  closeCapture: () => ({ ok: true }),
  getCaptureStatus: () => null,
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
H.registerIpcHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* already gone */ }
});

const EV = { senderFrame: { url: new URL('file://' + path.join(ROOT, 'renderer', 'index.html')).href, isMainFrame: true }, sender: {} };
const A = '11111111-1111-4111-8111-111111111111';
const call = (ch, ...args) => reg.get(ch)(EV, ...args);
const leaks = (r) => /internal_detail|SQLITE|secret|ERR_SQLITE_ERROR|EACCES/i.test(JSON.stringify(r));

test('R83: a throw in a held save, discard or list never reaches the renderer as text', async () => {
  const save = await call(CHANNELS.CAPTURE.HELD_SAVE, { accountId: A, platform: 'spotify' });
  assert.deepEqual(save, { ok: false, code: 'E_HELD_SAVE_FAILED', error: HELD_WORDS.E_HELD_SAVE_FAILED });
  const discard = await call(CHANNELS.CAPTURE.HELD_DISCARD, { accountId: A, platform: 'spotify' });
  assert.deepEqual(discard, { ok: false, code: 'E_HELD_BUSY', error: HELD_WORDS.DISCARD_FAILED });
  const list = await call(CHANNELS.CAPTURE.HELD_LIST);
  assert.deepEqual(list, []);
  for (const r of [save, discard, list]) assert.equal(leaks(r), false, JSON.stringify(r));
  assert.deepEqual(calls, ['save', 'discard', 'list'], 'each handler reached the host');
});

test('R83: a key that does not validate is "no unsaved run", in plain words; the host is not asked', async () => {
  calls.length = 0;
  for (const payload of [{ accountId: '../x', platform: 'spotify' }, { accountId: A, platform: 'nowhere' }, {}, null]) {
    for (const ch of [CHANNELS.CAPTURE.HELD_SAVE, CHANNELS.CAPTURE.HELD_DISCARD]) {
      const r = await call(ch, payload);
      assert.deepEqual(r, { ok: false, code: 'E_HELD_NONE', error: HELD_WORDS.E_HELD_NONE }, `${ch} ${JSON.stringify(payload)}`);
    }
  }
  assert.deepEqual(calls, []);
});
