'use strict';

// 1.9 Plan E, Task 11 — a manual trim for the run log (main-process half).
//
// Real temp SQLite database (every migration applied, foreign keys on), real
// backup module, real registerIpcHandlers(). Electron and the heavy handler
// dependencies are stubbed the way tests/storage-census-ipc.test.js does it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-manual-trim-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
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

const DB_FILE = path.join(TEST_BASE, 'trim.sqlite');
const BACKUP_DIR = path.join(TEST_BASE, 'backups');

const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');
bootstrap(DB_FILE);

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
const { previewTrim, runTrim, referencesTo } = require('../electron/v2/write-models/retention');

registerIpcHandlers();

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });
const FOREIGN_EVENT = Object.freeze({ senderFrame: { url: 'https://evil.example/x', isMainFrame: true } });

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});


// ── Fixture ─────────────────────────────────────────────────────────────────

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const agoFrom = (base, days) => new Date(base - days * DAY).toISOString();
const ago = (days) => agoFrom(NOW, days);
const CUTOFF_30 = ago(30);

const realDateNow = Date.now;

// Runs with no account belong to no connection, so only has-results and the
// age/status rules apply to them.
function seed(base = NOW) {
  const db = getDb();
  // Every table a test in this file writes, so no test depends on another's leftovers.
  db.exec(`DELETE FROM comment_capture_outcomes; DELETE FROM connection_freshness;
           DELETE FROM raw_scrape_results; DELETE FROM scrape_runs; DELETE FROM health_events;
           DELETE FROM accounts WHERE id IN ('trim-acc', 'swap-acc');`);
  const at = (d) => agoFrom(base, d);
  const run = db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
                          VALUES (?, NULL, 'twitch', 'twitch', 'dashboard', ?, ?)`);
  run.run('old-plain', 'success', at(60));           // removed
  run.run('old-failed', 'failed', at(45));           // removed
  run.run('old-with-results', 'success', at(90));    // kept: results hang off it
  run.run('old-running', 'running', at(100));        // kept: still running
  run.run('young', 'success', at(10));               // kept: younger than the cutoff
  run.run('at-cutoff', 'success', agoFrom(base, 30)); // kept: not older than the cutoff
  const raw = db.prepare(`INSERT INTO raw_scrape_results (run_id, account_id, platform_key, base_platform, raw_json, normalized_json, captured_at)
                          VALUES (?, NULL, 'twitch', 'twitch', '{}', '{"viewers":12}', ?)`);
  raw.run('old-with-results', at(90));
  raw.run('old-with-results', at(90));
  raw.run('young', at(10));
  const ev = db.prepare(`INSERT INTO health_events (id, occurred_at, source, error_code) VALUES (?, ?, 'test', 'E_TEST')`);
  ev.run('ev-old-1', at(40));                        // removed
  ev.run('ev-old-2', at(400));                       // removed
  ev.run('ev-young', at(5));                         // kept
  ev.run('ev-at-cutoff', agoFrom(base, 30));         // kept
}

// One connection (trim-acc, twitch) whose runs are all old.
function seedConnection() {
  const db = getDb();
  db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('trim-acc', 'Trim test', ?, ?)`).run(ago(400), ago(400));
  const run = db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
                          VALUES (?, 'trim-acc', 'twitch', 'twitch', ?, ?, ?, ?)`);
  run.run('c-success-300', 'dashboard', 'success', ago(300), '{}');   // removed
  run.run('c-success-200', 'dashboard', 'success', ago(200), '{}');   // kept: newest-success
  run.run('c-parent-150', 'dashboard', 'failed', ago(150), '{}');     // kept: parent-run
  run.run('c-failed-100', 'dashboard', 'failed', ago(100), '{}');     // kept: newest-run
  run.run('c-child-50', 'comments', 'success', ago(50), '{"parentRunId":"c-parent-150"}'); // removed: comment runs are not the connection's
  run.run('c-unknown-status', 'dashboard', 'paused', ago(300), '{}'); // kept: a status nobody thought of
  run.run('c-bad-meta', 'comments', 'failed', ago(250), 'not json');  // removed; bad meta does not break the trim
}

function allTableCounts() {
  const db = getDb();
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const out = {};
  for (const n of names) out[n] = db.prepare(`SELECT COUNT(*) AS n FROM "${n.replace(/"/g, '""')}"`).get().n;
  return out;
}

const ids = (table) => getDb().prepare(`SELECT id FROM ${table} ORDER BY id`).all().map((r) => r.id);

function resetBackupDir() {
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
}

function backupCount() {
  try { return fs.readdirSync(BACKUP_DIR).length; } catch (_) { return 0; }
}

// Preview, then run with the preview's own values.
async function trim(days = 30, nowMs = NOW) {
  const p = previewTrim({ olderThanDays: days, nowMs });
  const r = await runTrim({ olderThanDays: days, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs });
  return { p, r };
}

const preview = (opts) => registeredHandlers.get('storage:trimPreview')(MOCK_EVENT, opts);
const run = (opts) => registeredHandlers.get('storage:trimRun')(MOCK_EVENT, opts);

// ── The write model ─────────────────────────────────────────────────────────

test('the only key that points at either table is raw_scrape_results.run_id (ON DELETE CASCADE)', () => {
  const db = getDb();
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.deepEqual(referencesTo(db, 'scrape_runs').map((r) => ({ ...r, columns: r.columns.map((c) => ({ ...c })) })), [
    { table: 'raw_scrape_results', columns: [{ from: 'run_id', to: 'id' }], onDelete: 'CASCADE' },
  ]);
  assert.deepEqual(referencesTo(db, 'health_events'), []);
});

test('a key that names its parent in another letter case is still found', () => {
  const { DatabaseSync } = require('node:sqlite');
  const mem = new DatabaseSync(':memory:');
  try {
    mem.exec(`CREATE TABLE scrape_runs (id TEXT PRIMARY KEY);
              CREATE TABLE child_a (run_id TEXT REFERENCES Scrape_Runs(id) ON DELETE SET NULL);
              CREATE TABLE child_b (run_id TEXT REFERENCES SCRAPE_RUNS ON DELETE CASCADE);`);
    const refs = referencesTo(mem, 'scrape_runs').map((r) => ({ table: r.table, columns: r.columns.map((c) => ({ ...c })), onDelete: r.onDelete }));
    assert.deepEqual(refs, [
      { table: 'child_a', columns: [{ from: 'run_id', to: 'id' }], onDelete: 'SET NULL' },
      { table: 'child_b', columns: [{ from: 'run_id', to: 'id' }], onDelete: 'CASCADE' },
    ]);
  } finally {
    mem.close();
  }
});

test('preview counts and removes nothing', () => {
  seed();
  const before = allTableCounts();
  const res = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.match(res.digest, /^[0-9a-f]{64}$/);
  const { digest, ...rest } = res;
  assert.ok(digest);
  assert.deepEqual(rest, {
    ok: true,
    olderThanDays: 30,
    cutoff: CUTOFF_30,
    tables: [{ table: 'scrape_runs', rows: 2 }, { table: 'health_events', rows: 2 }],
    expected: { scrape_runs: 2, health_events: 2 },
    kept: [
      { table: 'scrape_runs', rows: 1, reason: 'has-results' },
      { table: 'scrape_runs', rows: 0, reason: 'referenced' },
      { table: 'scrape_runs', rows: 0, reason: 'newest-run' },
      { table: 'scrape_runs', rows: 0, reason: 'newest-success' },
      { table: 'scrape_runs', rows: 0, reason: 'parent-run' },
      { table: 'scrape_runs', rows: 0, reason: 'unreadable-id' },
    ],
  });
  assert.deepEqual(allTableCounts(), before, 'a preview writes nothing');
});

test('run removes only rows older than the cutoff, from the two tables only', async () => {
  seed();
  resetBackupDir();
  const before = allTableCounts();
  const { p, r: res } = await trim();

  assert.equal(res.ok, true);
  assert.deepEqual(res.removed, { scrape_runs: 2, health_events: 2 });
  assert.deepEqual(res.removed, p.expected, 'the run removes exactly what the preview counted');
  assert.ok(res.backupPath && fs.existsSync(res.backupPath), 'a backup was written first');

  assert.equal(getDb().prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'foreign keys stayed on');
  assert.deepEqual(ids('scrape_runs'), ['at-cutoff', 'old-running', 'old-with-results', 'young']);
  assert.deepEqual(ids('health_events'), ['ev-at-cutoff', 'ev-young']);
  const rawOld = getDb().prepare("SELECT COUNT(*) AS n FROM raw_scrape_results WHERE run_id = 'old-with-results'").get().n;
  assert.equal(rawOld, 2, 'the results of an old run survive, and so does the run');

  const after = allTableCounts();
  assert.equal(after.scrape_runs, before.scrape_runs - 2);
  assert.equal(after.health_events, before.health_events - 2);
  for (const t of Object.keys(before)) {
    if (t === 'scrape_runs' || t === 'health_events') continue;
    assert.equal(after[t], before[t], `${t} must be unchanged`);
  }
  assert.deepEqual(Object.keys(after), Object.keys(before));

  // A second preview finds nothing more to remove.
  assert.deepEqual(previewTrim({ olderThanDays: 30, nowMs: NOW }).tables,
    [{ table: 'scrape_runs', rows: 0 }, { table: 'health_events', rows: 0 }]);
});

test('a running run older than the cutoff is kept', async () => {
  seed();
  resetBackupDir();
  getDb().exec("UPDATE scrape_runs SET started_at = '2020-01-01T00:00:00.000Z' WHERE id = 'old-running'");
  const { r } = await trim();
  assert.equal(r.ok, true);
  assert.ok(ids('scrape_runs').includes('old-running'));
});

test('a run whose status is not a known end state is kept, however old', async () => {
  seed();
  seedConnection();
  resetBackupDir();
  const { r } = await trim();
  assert.equal(r.ok, true);
  assert.ok(ids('scrape_runs').includes('c-unknown-status'));
});

test("each connection's newest run, newest successful run, and every named parent run are kept", async () => {
  seed();
  seedConnection();
  resetBackupDir();
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.deepEqual(p.kept, [
    { table: 'scrape_runs', rows: 1, reason: 'has-results' },
    { table: 'scrape_runs', rows: 0, reason: 'referenced' },
    { table: 'scrape_runs', rows: 1, reason: 'newest-run' },
    { table: 'scrape_runs', rows: 1, reason: 'newest-success' },
    { table: 'scrape_runs', rows: 1, reason: 'parent-run' },
    { table: 'scrape_runs', rows: 0, reason: 'unreadable-id' },
  ]);
  // old-plain, old-failed, c-success-300, c-child-50, c-bad-meta
  assert.deepEqual(p.expected, { scrape_runs: 5, health_events: 2 });
  const r = await runTrim({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs: NOW });
  assert.deepEqual(r.removed, p.expected);
  const left = ids('scrape_runs');
  for (const id of ['c-failed-100', 'c-success-200', 'c-parent-150', 'c-unknown-status', 'old-with-results']) {
    assert.ok(left.includes(id), `${id} must be kept`);
  }
  for (const id of ['c-success-300', 'c-child-50', 'c-bad-meta', 'old-plain', 'old-failed']) {
    assert.ok(!left.includes(id), `${id} must be removed`);
  }
});

test('a kept run is counted once, under its first reason', () => {
  seed();
  seedConnection();
  // c-failed-100 is the newest run AND now has results AND is named as a parent.
  getDb().exec(`INSERT INTO raw_scrape_results (run_id, account_id, platform_key, base_platform, raw_json, captured_at)
                VALUES ('c-failed-100', 'trim-acc', 'twitch', 'twitch', '{}', '${ago(100)}');
                UPDATE scrape_runs SET meta_json = '{"parentRunId":"c-failed-100"}' WHERE id = 'c-child-50';`);
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.deepEqual(p.kept.map((k) => [k.reason, k.rows]), [
    ['has-results', 2], ['referenced', 0], ['newest-run', 0], ['newest-success', 1], ['parent-run', 0], ['unreadable-id', 0],
  ]);
});

test('a failed backup removes nothing', async () => {
  seed();
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  // A plain file where the backups folder should be: the backup module's
  // mkdir fails for real and it reports backup-failed.
  resetBackupDir();
  fs.writeFileSync(BACKUP_DIR, 'not a folder');
  try {
    const before = allTableCounts();
    const res = await runTrim({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs: NOW });
    assert.deepEqual(res, { ok: false, reason: 'backup-failed' });
    assert.deepEqual(allTableCounts(), before);
  } finally {
    fs.rmSync(BACKUP_DIR, { force: true });
  }
});

test('a backup step that returns no file path removes nothing', async () => {
  seed();
  resetBackupDir();
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  const before = allTableCounts();
  // The real seam that makes backupDatabase answer { ok:true, path:null }:
  // a tool-sandbox context with skipBackup (bundle-run's working copy).
  const sandbox = require('../electron/team/tool-sandbox');
  const res = await sandbox.run({ skipBackup: true },
    () => runTrim({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs: NOW }));
  assert.deepEqual(res, { ok: false, reason: 'backup-failed' });
  assert.deepEqual(allTableCounts(), before);
});

test('a run named only by comment_capture_outcomes.run_id is kept and listed', async () => {
  seed();
  seedConnection();
  resetBackupDir();
  getDb().prepare(`INSERT INTO comment_capture_outcomes (account_id, platform_key, base_platform, external_post_id, captured_at, run_id, source, created_at)
                   VALUES ('trim-acc', 'twitch', 'twitch', 'post-1', ?, 'c-child-50', 'comments_mirror', ?)`).run(ago(50), ago(50));
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.deepEqual(p.kept.find((k) => k.reason === 'referenced'), { table: 'scrape_runs', rows: 1, reason: 'referenced' });
  assert.deepEqual(p.expected, { scrape_runs: 4, health_events: 2 });
  const { r } = await trim();
  assert.equal(r.ok, true);
  assert.ok(ids('scrape_runs').includes('c-child-50'));
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM comment_capture_outcomes WHERE run_id = 'c-child-50'").get().n, 1);
});

test('a run named only by connection_freshness.last_run_id is kept and listed', async () => {
  seed();
  seedConnection();
  resetBackupDir();
  getDb().prepare(`INSERT INTO connection_freshness (account_id, platform_key, peer_id, base_platform, last_captured_synced_at,
                     source_tier, source_origin, last_run_id, updated_synced_at)
                   VALUES ('trim-acc', 'twitch', 'peer-1', 'twitch', ?, 'social', 'scrape', 'c-success-300', ?)`).run(ago(300), ago(300));
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.deepEqual(p.kept.find((k) => k.reason === 'referenced'), { table: 'scrape_runs', rows: 1, reason: 'referenced' });
  assert.deepEqual(p.expected, { scrape_runs: 4, health_events: 2 });
  const { r } = await trim();
  assert.equal(r.ok, true);
  assert.ok(ids('scrape_runs').includes('c-success-300'));
});

test('schema guard: every column that looks like a run id is honoured by the trim or excused here by name', () => {
  const { NAMED_RUN_REFERENCES } = require('../electron/v2/write-models/retention');
  const db = getDb();
  const honoured = new Set(NAMED_RUN_REFERENCES.map((r) => `${r.table}.${r.column}`));
  for (const ref of referencesTo(db, 'scrape_runs')) for (const c of ref.columns) honoured.add(`${ref.table}.${c.from}`);
  // Columns that look like a run id but name something other than a scrape run.
  const EXCUSED = new Map([
    ['observations.import_run_id', 'names import_runs(id) (declared foreign key, 042), not a scrape run'],
  ]);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const unknown = [];
  for (const t of tables) {
    for (const c of db.prepare(`PRAGMA table_info("${t.replace(/"/g, '""')}")`).all()) {
      const name = String(c.name).toLowerCase();
      if (name !== 'run_id' && !name.endsWith('_run_id')) continue;
      const key = `${t}.${c.name}`;
      if (!honoured.has(key) && !EXCUSED.has(key)) unknown.push(key);
    }
  }
  assert.deepEqual(unknown, [], `add these to NAMED_RUN_REFERENCES in retention.js, or excuse them here by name: ${unknown.join(', ')}`);
  for (const key of EXCUSED.keys()) {
    const [t, c] = key.split('.');
    assert.ok(db.prepare(`PRAGMA table_info("${t}")`).all().some((x) => x.name === c), `excused ${key} no longer exists; drop it from the list`);
  }
});

test('a run whose id is not text is never removed, and a young run whose id spells it the same way survives', async () => {
  seed();
  resetBackupDir();
  const db = getDb();
  // NULL id (old) vs text 'null' (young); BLOB X'35' (old) vs text '53' (young):
  // the pairs String() would have made equal.
  db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
              VALUES (NULL, NULL, 'twitch', 'twitch', 'dashboard', 'success', ?)`).run(ago(60));
  db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
              VALUES (X'35', NULL, 'twitch', 'twitch', 'dashboard', 'failed', ?)`).run(ago(60));
  const young = db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
                            VALUES (?, NULL, 'twitch', 'twitch', 'dashboard', 'success', ?)`);
  young.run('null', ago(2));
  young.run('53', ago(2));

  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.deepEqual(p.expected, { scrape_runs: 2, health_events: 2 }, 'only the text-id plan: old-plain, old-failed');
  assert.deepEqual(p.kept.find((k) => k.reason === 'unreadable-id'), { table: 'scrape_runs', rows: 2, reason: 'unreadable-id' });

  const r = await runTrim({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, { scrape_runs: 2, health_events: 2 });
  const textIds = ids('scrape_runs');
  assert.ok(textIds.includes('null'), "the young 'null' run survives");
  assert.ok(textIds.includes('53'), "the young '53' run survives");
  assert.ok(!textIds.includes('old-plain') && !textIds.includes('old-failed'), 'the rest of the plan is removed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM scrape_runs WHERE id IS NULL').get().n, 1, 'the NULL-id run is kept');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM scrape_runs WHERE typeof(id) = 'blob'").get().n, 1, 'the BLOB-id run is kept');
});

test('a NULL-id health event no longer blocks a run, and is kept and listed', async () => {
  seed();
  resetBackupDir();
  getDb().prepare(`INSERT INTO health_events (id, occurred_at, source, error_code) VALUES (NULL, ?, 'test', 'E_TEST')`).run(ago(90));
  const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
  assert.deepEqual(p.kept.find((k) => k.table === 'health_events'), { table: 'health_events', rows: 1, reason: 'unreadable-id' });
  const r = await runTrim({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, { scrape_runs: 2, health_events: 2 });
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM health_events WHERE id IS NULL').get().n, 1);
});

test('a backup step that names a missing path, a folder or an empty file removes nothing', async () => {
  const backupModule = require('../electron/v2/db/backup');
  const realBackup = backupModule.backupDatabase;
  const stand = path.join(TEST_BASE, 'stand-in');
  fs.mkdirSync(stand, { recursive: true });
  const empty = path.join(stand, 'empty.sqlite');
  fs.writeFileSync(empty, '');
  const cases = {
    'missing path': path.join(stand, 'does-not-exist.sqlite'),
    folder: stand,
    'zero-byte file': empty,
  };
  try {
    for (const [name, p0] of Object.entries(cases)) {
      seed();
      const p = previewTrim({ olderThanDays: 30, nowMs: NOW });
      const before = allTableCounts();
      backupModule.backupDatabase = async () => ({ ok: true, path: p0 });
      const r = await runTrim({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest, nowMs: NOW });
      backupModule.backupDatabase = realBackup;
      assert.deepEqual(r, { ok: false, reason: 'backup-failed' }, name);
      assert.deepEqual(allTableCounts(), before, name);
    }
  } finally {
    backupModule.backupDatabase = realBackup;
    fs.rmSync(stand, { recursive: true, force: true });
  }
});

test('the delete is one transaction: when the second table fails, the first is untouched', async () => {
  seed();
  resetBackupDir();
  const db = getDb();
  db.exec("CREATE TEMP TRIGGER trim_test_block BEFORE DELETE ON health_events BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
  try {
    const before = allTableCounts();
    const { r } = await trim();
    assert.deepEqual(r, { ok: false, reason: 'trim-failed' });
    assert.deepEqual(allTableCounts(), before, 'scrape_runs rolled back with health_events');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS trim_test_block');
  }
});

test('fewer than 30 days is refused', async () => {
  seed();
  const before = allTableCounts();
  for (const bad of [29, 0, -30, 30.5, NaN, Infinity, null, undefined, '30', 36501]) {
    assert.deepEqual(previewTrim({ olderThanDays: bad, nowMs: NOW }), { ok: false, code: 'invalid-days' }, `preview ${String(bad)}`);
    assert.deepEqual(await runTrim({ olderThanDays: bad, cutoff: CUTOFF_30, expected: { scrape_runs: 2, health_events: 2 }, nowMs: NOW }),
      { ok: false, code: 'invalid-days' }, `run ${String(bad)}`);
  }
  assert.deepEqual(previewTrim(), { ok: false, code: 'invalid-days' });
  assert.deepEqual(allTableCounts(), before);
  assert.equal(previewTrim({ olderThanDays: 30, nowMs: NOW }).ok, true);
});

test('by default nothing is pruned at start-up', () => {
  // No settings.json in this userData folder: the default settings carry no
  // analyticsRetentionDays.
  assert.equal(fs.existsSync(path.join(TEST_BASE, 'settings.json')), false);
  const settings = require('../electron/store/settings-store').loadSettings();
  assert.equal(settings.analyticsRetentionDays, undefined);

  // The start-up prune in main.js runs only behind this guard. Take the guard
  // from the source and evaluate it against the default value.
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const m = /const retentionDays = retentionSettings && retentionSettings\.analyticsRetentionDays;\s*if \(([^{]*)\) \{([\s\S]*?)\n\s{4}\} catch/.exec(src);
  assert.ok(m, 'start-up retention block not found');
  const guard = new Function('retentionDays', `return (${m[1]});`);
  assert.equal(guard(settings.analyticsRetentionDays), false, 'unset → no prune');
  assert.equal(guard(30), true, 'sanity: a set value would prune');
  assert.match(m[2], /pruneOldRuns\(/, 'the prune calls sit inside the guard');
  assert.match(m[2], /pruneOldHealthEvents\(/);
});

// ── The channels ────────────────────────────────────────────────────────────

test('the contract, preload and handlers carry storage:trimPreview and storage:trimRun', () => {
  assert.equal(CHANNELS.STORAGE.TRIM_PREVIEW, 'storage:trimPreview');
  assert.equal(CHANNELS.STORAGE.TRIM_RUN, 'storage:trimRun');
  assert.ok(registeredHandlers.has('storage:trimPreview'));
  assert.ok(registeredHandlers.has('storage:trimRun'));
  const pre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(pre, /TRIM_PREVIEW:\s*'storage:trimPreview'/);
  assert.match(pre, /TRIM_RUN:\s*'storage:trimRun'/);
  assert.match(pre, /trimPreview:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\(C\.STORAGE\.TRIM_PREVIEW,\s*opts\)/);
  assert.match(pre, /trimRun:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\(C\.STORAGE\.TRIM_RUN,\s*opts\)/);
});

test('the trim channels refuse a sender that is not the app renderer', async () => {
  assert.throws(() => registeredHandlers.get('storage:trimPreview')(FOREIGN_EVENT, { olderThanDays: 30 }));
  await assert.rejects(async () => registeredHandlers.get('storage:trimRun')(FOREIGN_EVENT, { olderThanDays: 30 }));
});

test('the trim channels answer a refusal as { error, code } and remove nothing', async () => {
  seed();
  const before = allTableCounts();
  for (const opts of [{ olderThanDays: 29 }, { olderThanDays: '90' }, null, undefined, [], 'x']) {
    for (const res of [preview(opts), await run(opts)]) {
      assert.equal(typeof res.error, 'string');
      assert.ok(res.error.length > 0);
      assert.equal(typeof res.code, 'string');
      assert.equal(res.ok, undefined);
    }
  }
  assert.deepEqual(allTableCounts(), before);
});

test('channel: preview at T, run later with its values: removed equals the preview, rows that crossed the line meanwhile stay', async () => {
  const T = realDateNow();
  seed(T);
  // Younger than 30 days at preview time, older than 30 days two days later.
  getDb().prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at)
                   VALUES ('crossing', NULL, 'twitch', 'twitch', 'dashboard', 'success', ?)`).run(agoFrom(T, 29));
  getDb().prepare(`INSERT INTO health_events (id, occurred_at, source, error_code) VALUES ('ev-crossing', ?, 'test', 'E_TEST')`).run(agoFrom(T, 29));
  resetBackupDir();
  const p = preview({ olderThanDays: 30, nowMs: 0 }); // a renderer-sent clock is ignored
  assert.equal(p.ok, true);
  assert.ok(Math.abs(Date.parse(p.cutoff) - (T - 30 * DAY)) < 60 * 1000);
  Date.now = () => T + 2 * DAY;
  let r;
  try {
    r = await run({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest });
  } finally {
    Date.now = realDateNow;
  }
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, p.expected);
  // 2 or 3 each: the seed's "at the cutoff" rows sit at T - 30d exactly, and
  // the preview's own clock reads a few ms after T.
  assert.ok(r.removed.scrape_runs >= 2 && r.removed.health_events >= 2);
  assert.ok(r.backupPath);
  assert.ok(ids('scrape_runs').includes('crossing'), 'a run that crossed the line after the preview stays');
  assert.ok(ids('health_events').includes('ev-crossing'), 'an event that crossed the line after the preview stays');
});

test('channel: a row added or changed between preview and run gives changed, and the tables are untouched', async () => {
  const changes = [
    (T) => getDb().prepare(`INSERT INTO health_events (id, occurred_at, source, error_code) VALUES ('ev-late', ?, 'test', 'E_TEST')`).run(agoFrom(T, 90)),
    () => getDb().exec("UPDATE scrape_runs SET status = 'running' WHERE id = 'old-plain'"),
  ];
  for (const change of changes) {
    const T = realDateNow();
    seed(T);
    resetBackupDir();
    const p = preview({ olderThanDays: 30 });
    change(T);
    const before = allTableCounts();
    const r = await run({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest });
    assert.deepEqual(r, { ok: false, reason: 'changed' });
    assert.deepEqual(allTableCounts(), before);
    assert.equal(backupCount(), 0, 'a refused run leaves no new backup behind');
  }
});

function snapshotRows() {
  return {
    counts: allTableCounts(),
    runs: ids('scrape_runs'),
    events: ids('health_events'),
  };
}

test('channel: a swap of runs with the same count (a new run names a previewed run as its parent) gives changed, and nothing is touched', async (t) => {
  const T = realDateNow();
  seed(T);
  const db = getDb();
  t.after(() => db.exec("DELETE FROM scrape_runs WHERE account_id = 'swap-acc'; DELETE FROM accounts WHERE id = 'swap-acc';"));
  db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('swap-acc', 'Swap test', ?, ?)`).run(agoFrom(T, 400), agoFrom(T, 400));
  const ins = db.prepare(`INSERT INTO scrape_runs (id, account_id, platform_key, base_platform, run_type, status, started_at, meta_json)
                          VALUES (?, 'swap-acc', 'twitch', 'twitch', 'dashboard', ?, ?, ?)`);
  ins.run('X-success-old', 'success', agoFrom(T, 300), '{}'); // newest success: kept
  ins.run('X-failed-A', 'failed', agoFrom(T, 200), '{}');     // removable at preview
  ins.run('X-failed-B', 'failed', agoFrom(T, 100), '{}');     // newest run at preview: kept
  resetBackupDir();
  const p = preview({ olderThanDays: 30 });
  // Between preview and run: a new run for the connection names X-failed-A as
  // its parent. X-failed-A becomes kept, X-failed-B stops being the newest:
  // same count, different rows.
  ins.run('X-new', 'running', new Date(T).toISOString(), '{"parentRunId":"X-failed-A"}');
  const before = snapshotRows();
  const r = await run({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest });
  assert.deepEqual(r, { ok: false, reason: 'changed' });
  assert.deepEqual(snapshotRows(), before, 'every table untouched');
  assert.ok(ids('scrape_runs').includes('X-failed-B'));
  assert.equal(backupCount(), 0);
});

test('channel: a swap of health events with the same count gives changed, and nothing is touched', async () => {
  const T = realDateNow();
  seed(T);
  resetBackupDir();
  const p = preview({ olderThanDays: 30 });
  getDb().exec("DELETE FROM health_events WHERE id = 'ev-old-1'");
  getDb().prepare(`INSERT INTO health_events (id, occurred_at, source, error_code) VALUES ('ev-never-previewed', ?, 'test', 'E_TEST')`).run(agoFrom(T, 400));
  const before = snapshotRows();
  const r = await run({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest });
  assert.deepEqual(r, { ok: false, reason: 'changed' });
  assert.deepEqual(snapshotRows(), before);
  assert.ok(ids('health_events').includes('ev-never-previewed'));
});

test('channel: a previewed row edited but still matched is removed normally', async () => {
  const T = realDateNow();
  seed(T);
  resetBackupDir();
  const p = preview({ olderThanDays: 30 });
  getDb().exec(`UPDATE scrape_runs SET acknowledged_at = '2026-11-13T00:00:00.000Z', error_message = 'edited after preview' WHERE id = 'old-failed';
                UPDATE health_events SET message = 'edited after preview', acknowledged_at = '2026-11-13T00:00:00.000Z' WHERE id = 'ev-old-1';`);
  const r = await run({ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest });
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, p.expected);
  assert.ok(!ids('scrape_runs').includes('old-failed'));
  assert.ok(!ids('health_events').includes('ev-old-1'));
});

test('channel: a run without the preview values, or with a cutoff too recent, is refused and removes nothing', async () => {
  const T = realDateNow();
  seed(T);
  resetBackupDir();
  const p = preview({ olderThanDays: 30 });
  const before = allTableCounts();
  const cases = [
    [{ olderThanDays: 30 }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: '' }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: 'abc' }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest.toUpperCase() }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: p.digest + '0' }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: p.expected, digest: 42 }, 'not-previewed'],
    [{ olderThanDays: 30, expected: p.expected, digest: p.digest }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: 'yesterday', expected: p.expected, digest: p.digest }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff.slice(0, 10), expected: p.expected, digest: p.digest }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: { scrape_runs: 2 } }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: p.cutoff, expected: { scrape_runs: -1, health_events: 2 } }, 'not-previewed'],
    [{ olderThanDays: 30, cutoff: agoFrom(T, 10), expected: p.expected, digest: p.digest }, 'cutoff-too-recent'],
    [{ olderThanDays: 60, cutoff: p.cutoff, expected: p.expected, digest: p.digest }, 'cutoff-too-recent'],
  ];
  for (const [opts, reason] of cases) {
    assert.deepEqual(await run(opts), { ok: false, reason }, JSON.stringify(opts));
  }
  assert.deepEqual(allTableCounts(), before);
  assert.equal(backupCount(), 0);
});

test('the trim handlers open no window and start no capture', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  for (const ch of ['CHANNELS.STORAGE.TRIM_PREVIEW', 'CHANNELS.STORAGE.TRIM_RUN']) {
    const start = src.indexOf(`ipcMain.handle(${ch}`);
    assert.ok(start > -1, `${ch} handler not found`);
    const end = src.indexOf('ipcMain.handle(', start + 10);
    const body = src.slice(start, end);
    assert.doesNotMatch(body, /BrowserWindow|runScraper|runAll|capture|loadURL|openExternal/);
  }
});
