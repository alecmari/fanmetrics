'use strict';

// Settings › Data & storage — IPC wiring for storage:census and
// storage:pruneBackups.
//
// Strategy mirrors tests/org-identity-ipc-wiring.test.js: stub Electron and the
// heavy ipc-handlers dependencies via require.cache, bootstrap a real temp
// SQLite DB, call the real registerIpcHandlers(), then drive the handlers.
// app.getPath('userData') is stubbed to the temp fixture, so the census never
// walks the real userData directory.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-census-ipc-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

stubCacheEntry('../electron/store', {
  loadSettings: () => ({ aiEnabled: false, organizationMode: false }),
  loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  getBasePlatform: (p) => p.split('_')[0],
  peekCorruptWarnings: () => [],
  drainCorruptWarnings: () => [],
  acknowledgeCorruptFile: () => {},
});

stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});

stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const DB_FILE = path.join(TEST_BASE, 'storage-census-ipc.sqlite');
const BACKUP_DIR = path.join(TEST_BASE, 'backups');

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(DB_FILE);

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
const { MAX_PRE_MIGRATION_BACKUPS } = require('../electron/v2/db/backup');

registerIpcHandlers();

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });
const FOREIGN_EVENT = Object.freeze({ senderFrame: { url: 'https://evil.example/x', isMainFrame: true } });

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// SQLite files begin with this magic; retention only counts snapshots that
// pass a header check, so fixtures must carry it to be treated as real.
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

function writeSnapshot(name, valid = true) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const body = valid
    ? Buffer.concat([SQLITE_HEADER, Buffer.alloc(16, 0x61)])
    : Buffer.from('truncated garbage');
  fs.writeFileSync(path.join(BACKUP_DIR, name), body);
}

function resetBackupDir() {
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function backupNames() {
  return fs.readdirSync(BACKUP_DIR).sort();
}

// ---------------------------------------------------------------------------
// Three-point wiring presence
// ---------------------------------------------------------------------------

test('CHANNELS.STORAGE declares census and pruneBackups', () => {
  assert.strictEqual(CHANNELS.STORAGE.CENSUS, 'storage:census');
  assert.strictEqual(CHANNELS.STORAGE.PRUNE_BACKUPS, 'storage:pruneBackups');
});

test('registerIpcHandlers registers both storage channels', () => {
  assert.ok(registeredHandlers.has('storage:census'), 'storage:census not registered');
  assert.ok(registeredHandlers.has('storage:pruneBackups'), 'storage:pruneBackups not registered');
});

test('preload mirrors both channels and exposes them under api.storage', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(src, /CENSUS:\s*'storage:census'/);
  assert.match(src, /PRUNE_BACKUPS:\s*'storage:pruneBackups'/);
  assert.match(src, /census:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\(C\.STORAGE\.CENSUS/);
  assert.match(src, /pruneBackups:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(C\.STORAGE\.PRUNE_BACKUPS/);
});

// ---------------------------------------------------------------------------
// storage:census
// ---------------------------------------------------------------------------

test('storage:census rejects a sender that is not the app renderer', () => {
  const handler = registeredHandlers.get('storage:census');
  assert.throws(() => handler(FOREIGN_EVENT, null));
});

// The census walk is asynchronous (it must not block the main process), so the
// handler resolves a promise — ipcMain.handle awaits it for the renderer, and
// these direct-drive tests await it themselves. The synchronous { error }
// rejection paths below still return plain objects.
test('storage:census returns a category breakdown of the userData dir', async () => {
  fs.writeFileSync(path.join(TEST_BASE, 'owner-snapshot.bak'), Buffer.alloc(1234, 0x61));
  fs.mkdirSync(path.join(TEST_BASE, 'models'), { recursive: true });
  fs.writeFileSync(path.join(TEST_BASE, 'models', 'm.bin'), Buffer.alloc(77, 0x62));

  const res = await registeredHandlers.get('storage:census')(MOCK_EVENT, null);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.root, TEST_BASE);
  assert.ok(Array.isArray(res.categories));

  const cats = Object.create(null);
  for (const c of res.categories) cats[c.key] = c;

  // The live DB is bootstrapped inside TEST_BASE, so it is attributed.
  assert.ok(cats.database.bytes > 0, 'live database should be attributed to the database category');
  assert.strictEqual(cats.models.bytes, 77);

  const bak = cats.other.entries.find((e) => e.name === 'owner-snapshot.bak');
  assert.ok(bak, 'the owner\'s .bak file must be surfaced');
  assert.strictEqual(bak.notManagedByApp, true);
  assert.strictEqual(bak.bytes, 1234);
});

test('storage:census accepts a null/absent opts argument', async () => {
  const handler = registeredHandlers.get('storage:census');
  assert.strictEqual((await handler(MOCK_EVENT)).ok, true);
  assert.strictEqual((await handler(MOCK_EVENT, null)).ok, true);
  assert.strictEqual((await handler(MOCK_EVENT, {})).ok, true);
});

test('storage:census rejects malformed opts with { error }, not a throw', () => {
  const handler = registeredHandlers.get('storage:census');
  assert.ok(handler(MOCK_EVENT, 'nope').error);
  assert.ok(handler(MOCK_EVENT, []).error);
  assert.ok(handler(MOCK_EVENT, { includeOther: 'yes' }).error);
});

test('storage:census takes no path from the renderer', async () => {
  // A caller-supplied path must be ignored entirely — the census always walks
  // app.getPath('userData'). This is the boundary that keeps an on-demand disk
  // report from becoming an arbitrary-filesystem reader.
  const res = await registeredHandlers.get('storage:census')(MOCK_EVENT, { userDataPath: os.homedir() });
  assert.strictEqual(res.root, TEST_BASE);
});

// ---------------------------------------------------------------------------
// storage:pruneBackups — delegates to the existing retention seam
// ---------------------------------------------------------------------------

test('storage:pruneBackups rejects a sender that is not the app renderer', () => {
  const handler = registeredHandlers.get('storage:pruneBackups');
  assert.throws(() => handler(FOREIGN_EVENT));
});

test('storage:pruneBackups keeps the newest MAX_PRE_MIGRATION_BACKUPS snapshots', () => {
  resetBackupDir();
  for (let i = 1; i <= 6; i++) {
    writeSnapshot(`2026010${i}-010101-pre-migration.sqlite`);
  }

  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.scanned, 6);
  assert.strictEqual(res.kept, MAX_PRE_MIGRATION_BACKUPS);
  assert.strictEqual(res.deleted, 6 - MAX_PRE_MIGRATION_BACKUPS);
  assert.strictEqual(res.failed, 0);
  assert.strictEqual(res.invalid, 0);

  // The three that survive are the NEWEST three, by stamp.
  assert.deepStrictEqual(backupNames(), [
    '20260104-010101-pre-migration.sqlite',
    '20260105-010101-pre-migration.sqlite',
    '20260106-010101-pre-migration.sqlite',
  ]);
});

test('storage:pruneBackups never touches files outside the pre-migration pattern', () => {
  resetBackupDir();
  for (let i = 1; i <= 5; i++) writeSnapshot(`2026020${i}-010101-pre-migration.sqlite`);
  // The owner's own files and non-matching backups share the directory.
  writeSnapshot('20260201-010101-manual.sqlite');
  fs.writeFileSync(path.join(BACKUP_DIR, 'my-own-copy.bak'), Buffer.alloc(9, 0x61));
  fs.writeFileSync(path.join(BACKUP_DIR, 'pre-migration.sqlite'), Buffer.alloc(9, 0x61));
  fs.writeFileSync(path.join(BACKUP_DIR, 'notes.txt'), 'hi');

  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.scanned, 5, 'only pattern-matching files are candidates');

  const names = backupNames();
  assert.ok(names.includes('my-own-copy.bak'), 'the owner\'s .bak must survive');
  assert.ok(names.includes('20260201-010101-manual.sqlite'), 'manual backups must survive');
  assert.ok(names.includes('pre-migration.sqlite'), 'an unstamped name is not our pattern');
  assert.ok(names.includes('notes.txt'));
});

test('storage:pruneBackups leaves a snapshot that fails the SQLite header check in place', () => {
  resetBackupDir();
  writeSnapshot('20260301-010101-pre-migration.sqlite', /* valid */ false);
  for (let i = 2; i <= 5; i++) writeSnapshot(`2026030${i}-010101-pre-migration.sqlite`);

  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.invalid, 1);
  assert.ok(
    backupNames().includes('20260301-010101-pre-migration.sqlite'),
    'an unprovable snapshot is left alone, never deleted',
  );
});

test('storage:pruneBackups skips symlinks rather than following them', () => {
  resetBackupDir();
  const outside = path.join(TEST_BASE, 'precious-outside.sqlite');
  fs.writeFileSync(outside, Buffer.concat([SQLITE_HEADER, Buffer.alloc(8, 0x61)]));
  // A symlink whose NAME matches the pattern and whose stamp is the oldest.
  fs.symlinkSync(outside, path.join(BACKUP_DIR, '20260401-010101-pre-migration.sqlite'));
  for (let i = 2; i <= 6; i++) writeSnapshot(`2026040${i}-010101-pre-migration.sqlite`);

  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT);
  assert.strictEqual(res.ok, true);
  assert.ok(fs.existsSync(outside), 'symlink target outside the backups dir must be untouched');
  assert.ok(
    fs.lstatSync(path.join(BACKUP_DIR, '20260401-010101-pre-migration.sqlite')).isSymbolicLink(),
    'the symlink itself must be skipped, not deleted or followed',
  );
});

test('storage:pruneBackups is a no-op when there is nothing to prune', () => {
  resetBackupDir();
  writeSnapshot('20260501-010101-pre-migration.sqlite');
  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT);
  assert.deepStrictEqual(
    { ok: res.ok, scanned: res.scanned, kept: res.kept, deleted: res.deleted },
    { ok: true, scanned: 1, kept: 1, deleted: 0 },
  );
  assert.deepStrictEqual(backupNames(), ['20260501-010101-pre-migration.sqlite']);
});

test('storage:pruneBackups refuses caller-supplied options — retention is not parameterizable', () => {
  resetBackupDir();
  for (let i = 1; i <= 5; i++) writeSnapshot(`2026060${i}-010101-pre-migration.sqlite`);

  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT, { keep: 0 });
  assert.ok(res.error, 'a keep argument from the renderer must be rejected');
  assert.strictEqual(backupNames().length, 5, 'nothing may be deleted on a rejected call');
});

test('the prune handler owns no deletion policy of its own', () => {
  // Guard against a future edit reimplementing retention inline: the handler
  // must delegate, so it must not contain its own unlink.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const start = src.indexOf('CHANNELS.STORAGE.PRUNE_BACKUPS');
  assert.ok(start > -1);
  const body = src.slice(start, start + 2000);
  assert.match(body, /_applyPreMigrationRetention/, 'must delegate to backup.js retention seam');
  assert.doesNotMatch(body, /unlinkSync|rmSync|rmdirSync/, 'must not delete files itself');
});

// ---------------------------------------------------------------------------
// Review 1.5.2 finding A3 (correctness): electron/ipc-handlers.js:868 → :877.
//
// The census handler used to swallow a getDatabasePath() failure and walk with
// dbPath:null, which files the live database.sqlite (and its -wal/-shm
// sidecars) under `other` — the app reporting its own open database as a loose
// file it disowns. An inventory that cannot attribute the database must say so.
// ---------------------------------------------------------------------------

test('storage:census fails honestly when the live database path cannot be resolved', () => {
  const dbModule = require('../electron/v2/db');
  const realGetDatabasePath = dbModule.getDatabasePath;
  dbModule.getDatabasePath = () => { throw new Error('db path unavailable'); };

  let res;
  try {
    res = registeredHandlers.get('storage:census')(MOCK_EVENT, null);
  } finally {
    dbModule.getDatabasePath = realGetDatabasePath;
  }

  assert.ok(res && res.error, 'an unattributable census must report { error }');
  assert.match(res.error, /db path unavailable/);
  assert.strictEqual(res.ok, undefined, 'no partial census payload is returned');
  assert.strictEqual(res.categories, undefined, 'the walk never ran');
});

test('storage:census still works once the database path resolves again', async () => {
  // Guards the restore above: the honest-failure path must not be sticky.
  const res = await registeredHandlers.get('storage:census')(MOCK_EVENT, null);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.root, TEST_BASE);
});

// ---------------------------------------------------------------------------
// Review 1.5.2 finding A1 (data loss): electron/ipc-handlers.js:919 → :929.
//
// The on-demand prune passes justWrittenPath = null, which opted it out of the
// backwards-clock guard. Driven end-to-end through the real handler here; the
// unit-level guarantee is pinned in tests/backup-pre-migration-retention.test.js.
// ---------------------------------------------------------------------------

test('storage:pruneBackups never deletes the newest snapshot on disk after a backwards clock step', () => {
  resetBackupDir();
  const staged = ['20260701-014000', '20260701-015000', '20260701-015500']
    .map((s) => `${s}-pre-migration.sqlite`);
  for (const n of staged) writeSnapshot(n);
  // Written last — newest on disk — but the clock had stepped back, so its
  // name-stamp ranks oldest of the four.
  const trulyNewest = '20260701-013500-pre-migration.sqlite';
  writeSnapshot(trulyNewest);

  const base = Math.floor(Date.now() / 1000) - 10_000;
  [...staged, trulyNewest].forEach((n, i) => {
    fs.utimesSync(path.join(BACKUP_DIR, n), base + i, base + i);
  });

  const res = registeredHandlers.get('storage:pruneBackups')(MOCK_EVENT);
  assert.strictEqual(res.ok, true);
  assert.ok(
    backupNames().includes(trulyNewest),
    'the mtime-newest snapshot survives an on-demand prune',
  );
  assert.strictEqual(res.deleted, 0);
  assert.strictEqual(backupNames().length, 4, 'exempting it can leave keep+1 files');
});
