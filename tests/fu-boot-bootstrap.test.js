'use strict';

// FU-BOOT rev1 (critic C9): the boot classification exercised through the real
// bootstrap path (electron/v2/db/index.js), not hand-made error objects.
//   · a non-SQLite file and a truncated database come out as 'damaged'
//   · the damaged advice does not offer the in-app Restore
// Own file: connection.js keeps one DB singleton per process.
// No network, no Electron, no live profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('fu-boot-bootstrap');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

function _loadMain() {
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function stub(request, ...rest) {
    if (request === 'electron') {
      return {
        app: { getVersion: () => '0.0.0', getPath: () => BASE, getName: () => 'fanmetrics', isPackaged: false, setPath() {}, setName() {}, setAppUserModelId() {},
          whenReady: () => ({ then: () => ({ catch: () => {} }) }), on() {}, quit() {}, requestSingleInstanceLock: () => true },
        BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
        shell: { openExternal() {} }, ipcMain: { handle() {} }, dialog: {},
      };
    }
    if (request === 'electron-log') return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
    if (request === 'electron-updater') return { autoUpdater: { on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {}, quitAndInstall() {}, logger: null } };
    return orig.call(this, request, ...rest);
  };
  try { return require('../electron/main'); } finally { Module._load = orig; }
}

const dbIndex = require('../electron/v2/db');

// Run bootstrap the way main does and classify the failure the way
// _handleDbBootError does (dbOpen = is the handle pinned).
function bootAndClassify(main, file) {
  let err = null;
  try { dbIndex.bootstrap(file); } catch (e) { err = e; }
  let dbOpen = false;
  try { dbOpen = !!dbIndex.getDb(); } catch (_) { dbOpen = false; }
  dbIndex.closeDatabase();
  assert.ok(err, `bootstrap should fail on ${path.basename(file)}`);
  return main.decideDbBootFailure(err, { dbOpen, dataFile: file, backupsDir: path.join(path.dirname(file), 'backups') });
}

test('C9: a non-SQLite file and a truncated database, opened by the real bootstrap, are "damaged" with no in-app Restore', () => {
  const main = _loadMain();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-boot-bs-'));
  try {
    // 1. Not a database at all.
    const junk = path.join(dir, 'junk.sqlite');
    fs.writeFileSync(junk, 'this is not a database '.repeat(400));
    const p1 = bootAndClassify(main, junk);
    assert.equal(p1.kind, 'damaged', p1.message);

    // 2. A real, fully migrated database cut short (a crash mid-write).
    const good = path.join(dir, 'fanmetrics.sqlite');
    dbIndex.bootstrap(good);
    dbIndex.checkpointDatabase('TRUNCATE');
    dbIndex.closeDatabase();
    for (const sfx of ['-wal', '-shm']) fs.rmSync(good + sfx, { force: true });
    const size = fs.statSync(good).size;
    assert.ok(size > 64 * 1024, 'the migrated fixture has many pages');
    fs.truncateSync(good, Math.floor(size / 3));
    const p2 = bootAndClassify(main, good);
    assert.equal(p2.kind, 'damaged', p2.message);

    for (const plan of [p1, p2]) {
      assert.match(plan.message, /Restore inside the app cannot fix it/);
      assert.match(plan.message, /-wal or -shm/);
      assert.doesNotMatch(plan.message, /Status, then Backups|copy made before this update/);
    }
  } finally {
    dbIndex.closeDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
