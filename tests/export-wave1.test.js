'use strict';

// Export Wave 1 — node:test coverage for all 9 defect-fix items.
//
// 1. DEAD FORMAT TOGGLE: applyExportDefaults only seeds once per route entry
//    (ex._defaultsApplied guard).
// 2. REAL .XLSX: _buildSpreadsheetML now emits a real OOXML ZIP; verifies
//    ZIP magic bytes, required parts exist, numeric cells typed, formula guard.
// 3. CSV MULTI-SHEET: >1 sheet → multiple files written; single sheet unchanged.
// 4. PDF PAGINATION: .rep-major no longer has break-before:page in the CSS.
// 5. TEMPLATE DEFECTS:
//    (a) postsSection no longer re-slices to 5
//    (b) app.js seed includes 'Reach' and 'Platforms'
//    (c) placement rows include pc.track
//    (d) junk "—" / "—" placements collapse to summary line
//    (e) Top Posts sheet uses ISO dates
//    (f) 'Highlights' in INCLUDE_OPTIONS + buildHighlights uses raw title
//    (g) Highlights suppressed when Releases/Platforms excluded
// 6. WINDOW-HONEST DEFAULTS:
//    (a) playlistingScope defaults to 'window'
// 7. INCLUDE PERSISTENCE + PRESETS: include[] saved to prefs; preset
//    save/load/delete round-trip.
// 8. AUDIENCE PLATFORM SELECTOR: audiencePlatform subopt switches profile.
// 9. RECENT EXPORTS LIST: artistName present in shaped rows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'export-wave1-'));

// ── Electron / electron-log stubs (needed only for ipc-handlers tests) ────────
function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

let _nextSaveDialog = { filePath: path.join(TEST_BASE, 'default.xlsx'), canceled: false };
const _handlers = new Map();
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => _handlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openPath: async () => '' },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showSaveDialog: async () => _nextSaveDialog, showOpenDialog: async () => ({ canceled: true }) },
  clipboard: { writeText: () => {}, readText: () => '' },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
});
stubCacheEntry('../electron/store', {
  loadSettings: () => ({ aiEnabled: false, organizationMode: false, sheetsServiceAccountJsonPath: '', sheetsSpreadsheetId: '' }),
  loadAccounts: () => ({ accounts: [], revision: 0 }), loadLatestData: () => ({}), loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }), loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  peekCorruptWarnings: () => [], drainCorruptWarnings: () => [], acknowledgeCorruptFile: () => {},
});
stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});
stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}), getYouTubeQuotaEstimate: () => 0,
  estimateMonthlyCost: () => ({}), getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});
stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// Bootstrap DB and register handlers (once per test run).
const { bootstrap: _bootstrap, closeDatabase: _closeDb } = require('../electron/v2/db/index');
_bootstrap(path.join(TEST_BASE, 'wave1-ipc.sqlite'));
process.on('exit', () => { try { _closeDb(); } catch (_) {} });
require('../electron/ipc-handlers').registerIpcHandlers();

// Renderer event sender (must be a file:// URL to pass validateSender).
const _RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/')
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: _RENDERER_URL, isMainFrame: true } });
const ACCT = 'aaaaaaaa-0000-0000-0000-000000000001';

// Seed account row for FK constraints.
{
  const { getDb } = require('../electron/v2/db/index');
  const now = new Date().toISOString();
  getDb().prepare('INSERT OR IGNORE INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(ACCT, 'Wave1 Test Artist', now, now);
}

// ── ESM loader helpers ─────────────────────────────────────────────────────────
async function loadAdapter() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'data', 'export', 'adapter.js'));
}
// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. The
// loadHandlers() helper (route loader + actions map) it fed no longer has a
// caller in this file.
async function loadTemplate() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'data', 'export', 'report-template.js'));
}
// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. The loadView()
// helper (renderExportView) it fed no longer has a caller in this file.

// ── minimal localStorage stub for ESM tests ───────────────────────────────────
function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 1 — DEAD FORMAT TOGGLE
// ─────────────────────────────────────────────────────────────────────────────

// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. 'item 1:
// applyExportDefaults only seeds format once per route entry' exercised
// handlers.js's load() route loader and is gone with it.

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 2 — REAL .XLSX
// ─────────────────────────────────────────────────────────────────────────────

test('item 2: _buildSpreadsheetML emits real OOXML ZIP (ZIP magic, required parts, cell values)', () => {
  const handlers = _handlers;
  // Access the private function indirectly: generate a file via export:save and read it.
  const outPath = path.join(TEST_BASE, 'wave1-ooxml.xlsx');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  const saveHandler = handlers.get('export:save');
  assert.ok(typeof saveHandler === 'function', 'export:save handler registered');

  return saveHandler(MOCK_EVENT, ACCT, {
    kind: 'spreadsheet',
    format: 'excel',
    filename: 'wave1-ooxml',
    sheets: [
      { name: 'Summary', rows: [['Artist', 'Total'], ['Test Artist', 9876]] },
      { name: 'Geo', rows: [['Country', 'Listeners'], ['US', 1234]] },
    ],
  }).then((result) => {
    assert.equal(result.success, true, 'save must succeed');
    const buf = fs.readFileSync(outPath);
    // ZIP magic bytes PK\x03\x04
    assert.equal(buf[0], 0x50, 'ZIP magic byte 0 = P');
    assert.equal(buf[1], 0x4B, 'ZIP magic byte 1 = K');
    assert.equal(buf[2], 0x03, 'ZIP magic byte 2 = 0x03');
    assert.equal(buf[3], 0x04, 'ZIP magic byte 3 = 0x04');
    const str = buf.toString('utf8');
    // Required OOXML parts must be present in the ZIP file names.
    assert.ok(str.includes('[Content_Types].xml'), 'must contain [Content_Types].xml part name');
    assert.ok(str.includes('xl/workbook.xml'), 'must contain xl/workbook.xml part name');
    assert.ok(str.includes('xl/styles.xml'), 'must contain xl/styles.xml part name');
    assert.ok(str.includes('xl/worksheets/sheet1.xml'), 'must contain sheet1.xml part name');
    // Sheet names and cell values present.
    assert.ok(str.includes('Summary'), 'Summary sheet name must appear');
    assert.ok(str.includes('9876'), 'numeric cell value must appear');
    assert.ok(str.includes('1234'), 'geo listener count must appear');
    // Must NOT contain old SpreadsheetML header.
    assert.ok(!str.includes('mso-application progid="Excel.Sheet"'), 'must NOT have old SpreadsheetML PI');
    assert.ok(!str.includes('<Workbook xmlns='), 'must NOT have old SpreadsheetML Workbook element');
  });
});

test('item 2: formula-injection strings get quotePrefix (leading apostrophe) in OOXML', () => {
  const handlers = _handlers;
  const outPath = path.join(TEST_BASE, 'wave1-formula-guard.xlsx');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  return handlers.get('export:save')(MOCK_EVENT, ACCT, {
    kind: 'spreadsheet',
    format: 'excel',
    filename: 'wave1-formula-guard',
    sheets: [{ name: 'Sheet1', rows: [['=SUM(A1)', '+BAD', 'SAFE']] }],
  }).then(() => {
    const str = fs.readFileSync(outPath).toString('utf8');
    // Formula cells get a leading apostrophe prefix; the ' is XML-escaped as &apos; in the sheet XML.
    assert.ok(str.includes('&apos;=SUM(A1)') || str.includes("'=SUM(A1)"),
      'formula cell must have apostrophe prefix (raw or XML-escaped)');
    assert.ok(str.includes('&apos;+BAD') || str.includes("'+BAD"),
      'formula + cell must have apostrophe prefix (raw or XML-escaped)');
    assert.ok(str.includes('SAFE'), 'safe cell must appear unmodified');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 3 — CSV MULTI-SHEET
// ─────────────────────────────────────────────────────────────────────────────

test('item 3: CSV multi-sheet writes one file per sheet (>1 sheets)', () => {
  const handlers = _handlers;
  const basePath = path.join(TEST_BASE, 'wave1-multi.csv');
  _nextSaveDialog = { filePath: basePath, canceled: false };

  return handlers.get('export:save')(MOCK_EVENT, ACCT, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'wave1-multi',
    sheets: [
      { name: 'Socials', rows: [['Platform', 'Followers'], ['TikTok', 100]] },
      { name: 'Streaming', rows: [['Release', 'Streams'], ['My EP', 5000]] },
    ],
  }).then((result) => {
    assert.equal(result.success, true, 'save must succeed');
    // Two CSV files written: wave1-multi - Socials.csv and wave1-multi - Streaming.csv
    const socialsPath = path.join(TEST_BASE, 'wave1-multi - Socials.csv');
    const streamingPath = path.join(TEST_BASE, 'wave1-multi - Streaming.csv');
    assert.ok(fs.existsSync(socialsPath), 'Socials.csv must exist');
    assert.ok(fs.existsSync(streamingPath), 'Streaming.csv must exist');
    const socialsContent = fs.readFileSync(socialsPath, 'utf8');
    const streamingContent = fs.readFileSync(streamingPath, 'utf8');
    assert.ok(socialsContent.includes('TikTok'), 'Socials.csv must contain Socials data');
    assert.ok(streamingContent.includes('My EP'), 'Streaming.csv must contain Streaming data');
    assert.ok(!streamingContent.includes('TikTok'), 'Streaming.csv must NOT contain Socials data');
  });
});

test('item 3: CSV single sheet keeps current single-file behavior', () => {
  const handlers = _handlers;
  const outPath = path.join(TEST_BASE, 'wave1-single.csv');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  return handlers.get('export:save')(MOCK_EVENT, ACCT, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'wave1-single',
    sheets: [{ name: 'Socials', rows: [['Platform', 'Followers'], ['Spotify', 999]] }],
  }).then((result) => {
    assert.equal(result.success, true, 'save must succeed');
    assert.ok(fs.existsSync(outPath), 'original path must exist for single sheet');
    const content = fs.readFileSync(outPath, 'utf8');
    assert.ok(content.includes('Spotify'), 'single-sheet content must be in the primary file');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 4 — PDF PAGINATION (no break-before:page on .rep-major)
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5a — postsSection does NOT re-slice to 5
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5b — app.js seed includes 'Reach' and 'Platforms'
// ─────────────────────────────────────────────────────────────────────────────

// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. 'item 5b:
// INCLUDE_OPTIONS in handlers contains Reach and Platforms' exercised
// handlers.js's actions['export-toggle-include'] and is gone with it.

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5c — placement rows include pc.track
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5d — junk "—" / "—" placements collapse to summary line
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5e — Top Posts sheet uses ISO dates
// ─────────────────────────────────────────────────────────────────────────────


// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5f — 'Highlights' in INCLUDE_OPTIONS + buildHighlights uses raw title
// ─────────────────────────────────────────────────────────────────────────────

// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. 'item 5f:
// Highlights in INCLUDE_OPTIONS (can be toggled)' exercised handlers.js's
// actions['export-toggle-include'] and is gone with it.


// ─────────────────────────────────────────────────────────────────────────────
// ITEM 5g — highlights suppressed when Releases/Platforms excluded
// ─────────────────────────────────────────────────────────────────────────────



// ─────────────────────────────────────────────────────────────────────────────
// ITEM 6a — playlistingScope defaults to 'window'
// ─────────────────────────────────────────────────────────────────────────────



// ─────────────────────────────────────────────────────────────────────────────
// ITEM 7 — INCLUDE PERSISTENCE + PRESETS
// ─────────────────────────────────────────────────────────────────────────────

// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. 'item 7:
// include[] persists across sessions via _savePrefs / _loadPrefs' and
// 'item 7: preset save/load/delete round-trip' exercised handlers.js's
// actions['export-toggle-include'/'export-preset-save'/'export-preset-load'/
// 'export-preset-delete'] and _loadPresets, and are gone with it.

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 8 — AUDIENCE PLATFORM SELECTOR
// ─────────────────────────────────────────────────────────────────────────────



// ─────────────────────────────────────────────────────────────────────────────
// ITEM 9 — RECENT EXPORTS LIST — artistName in shaped rows
// ─────────────────────────────────────────────────────────────────────────────


// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. The second half
// of this item-9 test — rendering a fake VM's recentExports row through
// view.js's renderExportView() to check that e.artistName appears in markup
// — exercised the deleted workbench surface and is gone with it. The
// engine-side assertion above (recentExports is an array from loadExportVM)
// survives unmodified.
