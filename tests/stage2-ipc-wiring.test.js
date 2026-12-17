'use strict';

// Stage 2 (3.5 rewrite) three-point wiring test for the new channels:
//   PERSONAS.{LIST,CREATE,UPDATE,DELETE,ASSIGN_PLATFORM}
//   DISCOGRAPHY.{LOAD,RELEASE_DETAIL}
//   CSV_IMPORT.{PICK_AND_PREVIEW,PREVIEW_PATH,COMMIT}
//
// Strategy mirrors tests/v2-ipc-wiring.test.js: stub Electron + heavy deps via
// require.cache, bootstrap a temp SQLite DB, register handlers with a mock
// ipcMain, then drive each handler and assert the contract/shape. Personas are
// SQLite-native, so we insert a real account row and round-trip a persona.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'stage2-ipc-wiring-'));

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

// A canned open-dialog result the PICK_AND_PREVIEW handler will see.
let _nextOpenDialog = { canceled: true };

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => _nextOpenDialog, showSaveDialog: async () => ({ canceled: true }) },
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

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'stage2-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');

registerIpcHandlers();

// registerIpcHandlers() calls setRendererUrl(<file://…/renderer/index.html>),
// so validateSender now enforces an exact-match. Build a matching event URL.
const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

const ACCOUNT_ID = 'aaaaaaaa-0000-0000-0000-00000000a001';

// Seed a real account so the persona FK (account_id REFERENCES accounts) holds.
{
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(ACCOUNT_ID, 'Elias Thorne III', now, now);
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?)`).run(ACCOUNT_ID, 'tiktok', 'tiktok', 1, '@eliasthorneiii', now, now);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

test('all Stage-2 channels are registered on ipcMain', () => {
  for (const ch of [
    'personas:list', 'personas:create', 'personas:update', 'personas:delete', 'personas:assign-platform',
    'discography:load', 'discography:release-detail',
    'csv:pick-and-preview', 'csv:preview-path', 'csv:commit',
  ]) {
    assert.ok(registeredHandlers.has(ch), `${ch} not registered`);
  }
});

// ---------------------------------------------------------------------------
// Personas CRUD round-trip (SQLite-native)
// ---------------------------------------------------------------------------

test('personas:list returns frozen-EMPTY-shaped { personas } for a fresh account', () => {
  const result = registeredHandlers.get('personas:list')(MOCK_EVENT, ACCOUNT_ID);
  assert.ok(Array.isArray(result.personas));
});

test('personas:create then personas:list round-trips a persona', async () => {
  const created = await registeredHandlers.get('personas:create')(MOCK_EVENT, ACCOUNT_ID, { name: 'Mr. Synth Man' });
  assert.strictEqual(created.ok, true);
  assert.ok(created.persona && typeof created.persona.id === 'string');
  assert.strictEqual(created.persona.name, 'Mr. Synth Man');

  const listed = registeredHandlers.get('personas:list')(MOCK_EVENT, ACCOUNT_ID);
  const names = listed.personas.map(p => p.name);
  assert.ok(names.includes('Mr. Synth Man'), 'created persona should appear in list');
});

test('personas:create rejects an invalid payload with { error }', async () => {
  const r = await registeredHandlers.get('personas:create')(MOCK_EVENT, ACCOUNT_ID, { name: '' });
  assert.ok(r.error, 'expected an error for empty name');
  assert.strictEqual(r.ok, undefined);
});

test('personas:create rejects invalid accountId (validateAccountId)', () => {
  assert.rejects(
    () => Promise.resolve(registeredHandlers.get('personas:create')(MOCK_EVENT, 'not-a-uuid', { name: 'X' })),
    /Invalid account ID/,
  );
});

test('personas:assign-platform assigns an existing platform to a persona', async () => {
  const created = await registeredHandlers.get('personas:create')(MOCK_EVENT, ACCOUNT_ID, { name: 'Assignable' });
  const r = await registeredHandlers.get('personas:assign-platform')(
    MOCK_EVENT, ACCOUNT_ID, { platformKey: 'tiktok', personaId: created.persona.id },
  );
  assert.strictEqual(r.ok, true);
  assert.ok(r.changed >= 1);

  // The platform should now surface under the persona in the read model.
  const listed = registeredHandlers.get('personas:list')(MOCK_EVENT, ACCOUNT_ID);
  const persona = listed.personas.find(p => p.id === created.persona.id);
  assert.ok(persona, 'persona present');
  assert.ok(persona.platforms.some(pl => pl.platformKey === 'tiktok'), 'tiktok assigned to persona');
});

test('personas:assign-platform reports a missing platform with { error }', async () => {
  const created = await registeredHandlers.get('personas:create')(MOCK_EVENT, ACCOUNT_ID, { name: 'NoPlat' });
  const r = await registeredHandlers.get('personas:assign-platform')(
    MOCK_EVENT, ACCOUNT_ID, { platformKey: 'spotify', personaId: created.persona.id },
  );
  assert.ok(r.error, 'expected error for a platform that does not exist on the account');
});

test('personas:delete removes the persona', async () => {
  const created = await registeredHandlers.get('personas:create')(MOCK_EVENT, ACCOUNT_ID, { name: 'Deletable' });
  const r = await registeredHandlers.get('personas:delete')(MOCK_EVENT, ACCOUNT_ID, created.persona.id);
  assert.strictEqual(r.ok, true);
  assert.ok(r.removed >= 1);
  const listed = registeredHandlers.get('personas:list')(MOCK_EVENT, ACCOUNT_ID);
  assert.ok(!listed.personas.some(p => p.id === created.persona.id), 'deleted persona gone');
});

// ---------------------------------------------------------------------------
// Discography reads (Stage-3 stub — assert the contract shape now)
// ---------------------------------------------------------------------------

test('discography:load returns { summary, sourceMix, releases } arrays', () => {
  const r = registeredHandlers.get('discography:load')(MOCK_EVENT, ACCOUNT_ID);
  assert.ok(Array.isArray(r.summary));
  assert.ok(Array.isArray(r.sourceMix));
  assert.ok(Array.isArray(r.releases));
});

test('discography:release-detail returns the release-detail shape', () => {
  const r = registeredHandlers.get('discography:release-detail')(MOCK_EVENT, ACCOUNT_ID, 'ambersignal');
  // The read model returns raw releaseType/releaseDate; the Stage-5 adapter
  // composes the display `meta` string ("Single · Released Mar 2024 · …").
  assert.ok('id' in r && 'title' in r && 'releaseType' in r && 'releaseDate' in r);
  assert.ok(Array.isArray(r.summary));
  assert.ok(r.chart && Array.isArray(r.chart.series));
  assert.ok(Array.isArray(r.table));
  assert.ok(r.total && typeof r.total === 'object');
  assert.ok(Array.isArray(r.history));
});

test('discography:release-detail rejects a bad releaseId with { error }', () => {
  const r = registeredHandlers.get('discography:release-detail')(MOCK_EVENT, ACCOUNT_ID, '../etc');
  assert.ok(r.error);
});

// ---------------------------------------------------------------------------
// CSV import (file dialog + stub orchestrator)
// ---------------------------------------------------------------------------

test('csv:pick-and-preview returns { ok:false, canceled } when the dialog is dismissed', async () => {
  _nextOpenDialog = { canceled: true };
  const r = await registeredHandlers.get('csv:pick-and-preview')(MOCK_EVENT, ACCOUNT_ID);
  assert.deepStrictEqual(r, { ok: false, canceled: true });
});

// S4 fleshed out the importer: buildPreview now actually reads + parses the
// file and returns COUNTS (numbers), not the empty arrays the S2 stub returned.
// These assertions track the real S4 contract; the exhaustive parse/dedup/
// idempotency coverage lives in tests/csv-import.test.js.
const _SONGS_CSV = path.join(TEST_BASE, 'songs.csv');
fs.writeFileSync(_SONGS_CSV, [
  'song,listeners,streams,saves,release_date',
  '"Release and Be Still",0,1497647,0,2014-05-20',
  '"Long Way Round",0,274083,0,2009-07-21',
].join('\n'));

test('csv:pick-and-preview returns a preview when a file is chosen', async () => {
  _nextOpenDialog = { canceled: false, filePaths: [_SONGS_CSV] };
  const r = await registeredHandlers.get('csv:pick-and-preview')(MOCK_EVENT, ACCOUNT_ID, { service: 'spotify' });
  assert.strictEqual(r.ok, true);
  assert.ok(r.detected && 'service' in r.detected && 'format' in r.detected);
  assert.strictEqual(r.detected.service, 'spotify');
  // S4 contract: counts are numbers; errors stays an array.
  assert.ok(r.preview && typeof r.preview.newReleases === 'number' && Array.isArray(r.preview.errors));
  assert.ok('token' in r);
});

test('csv:preview-path previews a known path directly', () => {
  // With an explicit service that isn't fully supported yet, the importer still
  // returns a well-formed ok preview (with a "not yet supported" error entry).
  const r = registeredHandlers.get('csv:preview-path')(MOCK_EVENT, ACCOUNT_ID, _SONGS_CSV, { service: 'apple' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.detected.service, 'apple');
});

test('csv:preview-path rejects a bad options object with { error }', () => {
  const r = registeredHandlers.get('csv:preview-path')(MOCK_EVENT, ACCOUNT_ID, _SONGS_CSV, { service: 'tidal' });
  assert.ok(r.error);
});

test('csv:commit returns the import-result shape', async () => {
  const r = await registeredHandlers.get('csv:commit')(MOCK_EVENT, ACCOUNT_ID, null, { service: 'spotify' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.imported, 0);
  assert.strictEqual(r.skipped, 0);
  assert.ok(Array.isArray(r.errors));
});

// ---------------------------------------------------------------------------
// W3 — milestones + export-history list handlers must return CAMELCASE.
// Regression guard: the handlers must read through the read models, not the
// write-models' raw snake_case rows (which made rangeLabel/filePath blank).
// ---------------------------------------------------------------------------

test('milestones:list returns camelCase { id, date, label } via the read model', async () => {
  const created = await registeredHandlers.get('milestones:create')(
    MOCK_EVENT, ACCOUNT_ID, { date: '2026-03-15', label: 'Album drop' },
  );
  assert.ok(created.ok, 'create succeeded');
  const listed = registeredHandlers.get('milestones:list')(MOCK_EVENT, ACCOUNT_ID);
  assert.ok(Array.isArray(listed.milestones), 'milestones is an array');
  const hit = listed.milestones.find((m) => m.label === 'Album drop');
  assert.ok(hit, 'created milestone is listed');
  // The read model maps milestone_date → date (camelCase). A snake_case leak
  // (the bug) would leave `date` undefined and expose `milestone_date` instead.
  assert.equal(hit.date, '2026-03-15', 'date is the bare YYYY-MM-DD (camelCase key)');
  assert.equal(hit.milestone_date, undefined, 'no snake_case milestone_date leaks to the renderer');
  assert.ok(typeof hit.id === 'string' && hit.id, 'id present');
});

test('exportHistory:list returns camelCase rangeLabel/filePath via the read model', () => {
  // Seed an export_history row with the raw snake_case columns the write path uses.
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO export_history (id, account_id, kind, format, range_label, file_path, created_at)
              VALUES (?,?,?,?,?,?,?)`)
    .run('eeeeeeee-0000-0000-0000-0000000000e1', ACCOUNT_ID, 'report', 'pdf',
         'Jan–Mar 2026', '/tmp/report.pdf', now);

  const listed = registeredHandlers.get('exportHistory:list')(MOCK_EVENT, { accountId: ACCOUNT_ID });
  assert.ok(Array.isArray(listed.exports), 'exports is an array');
  const hit = listed.exports.find((e) => e.id === 'eeeeeeee-0000-0000-0000-0000000000e1');
  assert.ok(hit, 'seeded export is listed');
  // The whole point of the fix: real values arrive camelCase, NOT blank.
  assert.equal(hit.rangeLabel, 'Jan–Mar 2026', 'rangeLabel populated (camelCase)');
  assert.equal(hit.filePath, '/tmp/report.pdf', 'filePath populated (camelCase)');
  assert.equal(hit.range_label, undefined, 'no snake_case range_label leaks');
  assert.equal(hit.file_path, undefined, 'no snake_case file_path leaks');
  assert.equal(hit.format, 'pdf');
  assert.equal(hit.kind, 'report');
});
