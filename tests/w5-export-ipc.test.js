'use strict';

// W5 — EXPORT channel three-point wiring + validator tests.
//
// Exercises:
//   1. validateExportSavePayload (pure, no Electron)
//   2. CSV path: handler writes a non-empty file with csvCell escaping for
//      formula-injection cells (e.g. '=cmd')
//   3. SpreadsheetML (excel) path: handler writes a non-empty .xlsx with
//      the correct XML header + sheet name
//   4. Web path: handler writes the raw HTML
//   5. EXPORT.OPEN resolves a recorded export-history path (round-trip)
//   6. EXPORT.COPY_LINK (csv): generates a tmp file and copies to clipboard
//   7. All three channels are registered
//
// Strategy:
//   - Stub Electron + electron-log in require.cache before any DB/handler import
//   - Bootstrap a temp SQLite DB (same pattern as stage2-ipc-wiring.test.js)
//   - Mock showSaveDialog to return a canned path inside TEST_BASE
//   - Mock BrowserWindow.fromWebContents → null (PDF offscreen window guarded separately)
//   - assert file contents on disk after each handler call

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'w5-export-ipc-'));

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

// Track what the clipboard received.
let _clipboardValue = null;
// Track what dialog.showSaveDialog last returned.
let _nextSaveDialog = { filePath: path.join(TEST_BASE, 'default.csv'), canceled: false };
// Track HOW it was called — one entry per presentation, holding the raw args.
const _saveDialogCalls = [];

stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registeredHandlers.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: {
    getAllWindows: () => [],
    // fromWebContents null → safe guard in COPY_LINK/SAVE (no real GUI).
    fromWebContents: () => null,
  },
  shell: { openExternal: async () => {}, openPath: async (p) => { lastOpenedPath = p; return ''; } },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: {
    // B-1 pin: record HOW the dialog was presented (parented or not), so the
    // "never attach a sheet to a window the reader cannot see" rule is testable.
    showSaveDialog: async (...args) => { _saveDialogCalls.push(args); return _nextSaveDialog; },
    showOpenDialog: async () => ({ canceled: true }),
  },
  clipboard: {
    writeText: (v) => { _clipboardValue = v; },
    readText: () => _clipboardValue || '',
  },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

stubCacheEntry('../electron/store', {
  loadSettings: () => ({
    aiEnabled: false,
    organizationMode: false,
    sheetsServiceAccountJsonPath: '',
    sheetsSpreadsheetId: '',
  }),
  loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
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

// ---------------------------------------------------------------------------
// Bootstrap DB + handlers
// ---------------------------------------------------------------------------

const registeredHandlers = new Map();
let lastOpenedPath = null;

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'w5-export.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');

registerIpcHandlers();

// Build the renderer event URL that validateSender expects.
const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

const ACCOUNT_ID = 'dddddddd-0000-0000-0000-000000000dd1';

// Seed an account row so FK constraints hold for export_history writes.
{
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)')
    .run(ACCOUNT_ID, 'Test Artist W5', now, now);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. validateExportSavePayload — pure validator (no Electron)
// ---------------------------------------------------------------------------

const { validateExportSavePayload } = require('../electron/shared/validate');

test('validateExportSavePayload: accepts valid csv payload', () => {
  const out = validateExportSavePayload({
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'my-report',
    sheets: [{ name: 'Socials', rows: [['Platform', 'Followers'], ['TikTok', 964700]] }],
  });
  assert.equal(out.kind, 'spreadsheet');
  assert.equal(out.format, 'csv');
  assert.equal(out.filename, 'my-report');
  assert.equal(out.sheets.length, 1);
  assert.equal(out.sheets[0].name, 'Socials');
});

test('validateExportSavePayload: accepts valid web payload (html required)', () => {
  const out = validateExportSavePayload({
    kind: 'report',
    format: 'web',
    filename: 'weekly-report',
    html: '<!DOCTYPE html><html><body>Hello</body></html>',
  });
  assert.equal(out.format, 'web');
  assert.ok(out.html.includes('Hello'));
});

test('validateExportSavePayload: rejects bad kind', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'blog', format: 'csv', filename: 'f' }),
    /kind must be one of/,
  );
});

test('validateExportSavePayload: rejects format not valid for kind', () => {
  // 'csv' is only valid for spreadsheet, not report
  assert.throws(
    () => validateExportSavePayload({ kind: 'report', format: 'csv', filename: 'f', html: '<h1/>' }),
    /not valid for kind/,
  );
});

test('validateExportSavePayload: rejects unknown format', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'spreadsheet', format: 'docx', filename: 'f' }),
    /not a known format/,
  );
});

test('validateExportSavePayload: rejects path traversal filename', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'spreadsheet', format: 'csv', filename: '../etc/passwd',
      sheets: [{ name: 'S', rows: [] }] }),
    /path separators/,
  );
});

test('validateExportSavePayload: rejects filename starting with dot', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'spreadsheet', format: 'csv', filename: '.hidden',
      sheets: [{ name: 'S', rows: [] }] }),
    /may not start with a dot/,
  );
});

test('validateExportSavePayload: rejects missing html for pdf format', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'report', format: 'pdf', filename: 'r' }),
    /html is required/,
  );
});

test('validateExportSavePayload: rejects missing sheets for csv format', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'spreadsheet', format: 'csv', filename: 'f' }),
    /sheets is required/,
  );
});

test('validateExportSavePayload: rejects non-array sheets', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'spreadsheet', format: 'csv', filename: 'f', sheets: 'bad' }),
    /sheets must be an array/,
  );
});

test('validateExportSavePayload: rejects cell that is an object', () => {
  assert.throws(
    () => validateExportSavePayload({
      kind: 'spreadsheet', format: 'csv', filename: 'f',
      sheets: [{ name: 'S', rows: [[{ nested: true }]] }],
    }),
    /must be string, number, boolean, or null/,
  );
});

test('validateExportSavePayload: accepts numeric and boolean cells', () => {
  const out = validateExportSavePayload({
    kind: 'spreadsheet', format: 'csv', filename: 'nums',
    sheets: [{ name: 'S', rows: [[42, 3.14, true, null, 'hello']] }],
  });
  assert.deepEqual(out.sheets[0].rows[0], [42, 3.14, 'true', '', 'hello']);
});

test('validateExportSavePayload: strips NaN/Infinity from numeric cells', () => {
  const out = validateExportSavePayload({
    kind: 'spreadsheet', format: 'csv', filename: 'nums',
    sheets: [{ name: 'S', rows: [[Infinity, NaN]] }],
  });
  assert.deepEqual(out.sheets[0].rows[0], ['', '']);
});

test('validateExportSavePayload: trims and caps sheet name to 31 chars', () => {
  const longName = 'A'.repeat(40);
  const out = validateExportSavePayload({
    kind: 'spreadsheet', format: 'csv', filename: 'f',
    sheets: [{ name: longName, rows: [] }],
  });
  assert.equal(out.sheets[0].name.length, 31);
});

// ---------------------------------------------------------------------------
// 2. EXPORT.SAVE — CSV path (formula-injection guard)
// ---------------------------------------------------------------------------

test('export:save CSV writes a non-empty file with formula-injection escaping', async () => {
  const outPath = path.join(TEST_BASE, 'export-csv-test.csv');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  const result = await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'export-csv-test',
    rangeLabel: 'May 12–18, 2026',
    sheets: [
      {
        name: 'Socials',
        rows: [
          ['Platform', 'Followers', 'Formula'],
          ['TikTok', 964700, '=cmd|"/C calc"!A0'],  // formula-injection attempt
          ['Spotify', 1992, '+1+1'],                 // + prefix injection
        ],
      },
    ],
  });

  assert.equal(result.success, true, 'save should succeed');
  assert.equal(result.filePath, outPath);
  assert.ok(fs.existsSync(outPath), 'file should exist on disk');

  const content = fs.readFileSync(outPath, 'utf8');
  assert.ok(content.length > 0, 'file must be non-empty');
  // Formula-injection cells must be prefixed with a ' so Excel treats as text.
  assert.ok(content.includes("'=cmd"), `expected formula-injection cell to be escaped; got: ${content}`);
  assert.ok(content.includes("'+1+1"), `expected + prefix cell to be escaped; got: ${content}`);
  // Plain values must be present.
  assert.ok(content.includes('TikTok'), 'TikTok should appear');
  assert.ok(content.includes('964700'), 'follower count should appear');
});

// ---------------------------------------------------------------------------
// 3. EXPORT.SAVE — excel (OOXML .xlsx ZIP) path (item 2: real .xlsx, no SpreadsheetML)
// ---------------------------------------------------------------------------

test('export:save excel writes a real OOXML .xlsx (ZIP magic bytes, required parts, cell values)', async () => {
  const outPath = path.join(TEST_BASE, 'export-excel-test.xlsx');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  const result = await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'excel',
    filename: 'export-excel-test',
    sheets: [
      { name: 'Socials', rows: [['Platform', 'Followers'], ['TikTok', 964700]] },
      { name: 'Listeners', rows: [['Service', 'Listeners'], ['Spotify', 1992]] },
    ],
  });

  assert.equal(result.success, true, 'save should succeed');
  assert.ok(fs.existsSync(outPath), 'xlsx file must exist');

  // item 2: ZIP magic bytes PK\x03\x04
  const buf = fs.readFileSync(outPath);
  assert.ok(buf[0] === 0x50 && buf[1] === 0x4B && buf[2] === 0x03 && buf[3] === 0x04,
    'must start with ZIP magic bytes (PK\\x03\\x04) — real OOXML, not SpreadsheetML');

  // The ZIP contains UTF-8 XML files; stringify the buffer to check content.
  const content = buf.toString('utf8');
  assert.ok(content.includes('[Content_Types].xml') || content.includes('xl/workbook.xml'),
    'ZIP must contain OOXML part names');
  assert.ok(content.includes('Socials'), 'Socials sheet name must appear');
  assert.ok(content.includes('Listeners'), 'Listeners sheet name must appear');
  assert.ok(content.includes('964700'), 'follower count cell value must appear');
  assert.ok(content.includes('1992'), 'listeners count cell value must appear');
});

test('export:save excel escapes XML special chars in cells (OOXML)', async () => {
  const outPath = path.join(TEST_BASE, 'export-excel-xss.xlsx');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'excel',
    filename: 'export-excel-xss',
    sheets: [{ name: 'Sheet1', rows: [['<script>alert("xss")</script>', '&amp;']] }],
  });

  const content = fs.readFileSync(outPath).toString('utf8');
  // Raw <script> tag must not appear — it must be XML-escaped.
  // Note: the ZIP binary contains the XML files UTF-8 encoded; toString covers them.
  assert.ok(!content.includes('<script>alert'), 'raw <script> must not appear in OOXML output');
  assert.ok(content.includes('&lt;script&gt;'), 'script tag must be XML-escaped in OOXML');
});

// ---------------------------------------------------------------------------
// 4. EXPORT.SAVE — web path (HTML write)
// ---------------------------------------------------------------------------

test('export:save web writes the html as-is to disk', async () => {
  const outPath = path.join(TEST_BASE, 'export-web-test.html');
  _nextSaveDialog = { filePath: outPath, canceled: false };
  const html = '<!DOCTYPE html><html><head><title>Report</title></head><body><h1>Elias Thorne III</h1></body></html>';

  const result = await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'report',
    format: 'web',
    filename: 'export-web-test',
    html,
  });

  assert.equal(result.success, true);
  assert.ok(fs.existsSync(outPath), 'html file must exist');
  const written = fs.readFileSync(outPath, 'utf8');
  assert.equal(written, html, 'html must be written verbatim');
});

// ---------------------------------------------------------------------------
// 5. EXPORT.SAVE — canceled dialog returns { success:false, reason:'canceled' }
// ---------------------------------------------------------------------------

test('export:save returns canceled when dialog is dismissed', async () => {
  _nextSaveDialog = { canceled: true };

  const result = await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'never-written',
    sheets: [{ name: 'S', rows: [] }],
  });

  assert.equal(result.success, false);
  assert.equal(result.reason, 'canceled');
});

// ---------------------------------------------------------------------------
// 6. EXPORT.SAVE records in export_history after a successful local save
// ---------------------------------------------------------------------------

test('export:save records an export_history row after CSV save', async () => {
  const outPath = path.join(TEST_BASE, 'export-ledger-test.csv');
  _nextSaveDialog = { filePath: outPath, canceled: false };

  await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'export-ledger-test',
    rangeLabel: 'Jun 1–7, 2026',
    sheets: [{ name: 'Data', rows: [['A', 'B']] }],
  });

  // Read back via the export-history read model.
  const { loadExportHistory } = require('../electron/v2/read-models/export-history-read-model');
  const { exports: rows } = loadExportHistory({ accountId: ACCOUNT_ID, limit: 10 });
  assert.ok(rows.length >= 1, 'at least one export-history row must be present');
  const row = rows.find(r => r.format === 'csv' && r.filePath === outPath);
  assert.ok(row, `expected a csv export row for ${outPath}; got: ${JSON.stringify(rows)}`);
  assert.equal(row.kind, 'spreadsheet');
  assert.equal(row.rangeLabel, 'Jun 1–7, 2026');
});

// ---------------------------------------------------------------------------
// 7. EXPORT.OPEN resolves a recorded export-history id to a path
// ---------------------------------------------------------------------------

test('export:open resolves a recorded export id and calls shell.openPath', async () => {
  // First record an export.
  const outPath = path.join(TEST_BASE, 'export-open-test.csv');
  _nextSaveDialog = { filePath: outPath, canceled: false };
  // Ensure the file exists so shell.openPath doesn't return an error.
  fs.writeFileSync(outPath, 'col1\nval1', 'utf8');

  await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'export-open-test',
    sheets: [{ name: 'S', rows: [['col1'], ['val1']] }],
  });

  // Find the recorded id.
  const { loadExportHistory } = require('../electron/v2/read-models/export-history-read-model');
  const { exports: rows } = loadExportHistory({ accountId: ACCOUNT_ID, limit: 20 });
  const row = rows.find(r => r.filePath === outPath);
  assert.ok(row, 'export must be in the ledger');

  // Now open by id.
  lastOpenedPath = null;
  const openResult = await registeredHandlers.get('export:open')(MOCK_EVENT, row.id);
  assert.equal(openResult.success, true, 'open should succeed');
  assert.equal(lastOpenedPath, outPath, 'shell.openPath must receive the recorded file path');
});

test('export:open returns error for a non-existent file path', async () => {
  const result = await registeredHandlers.get('export:open')(MOCK_EVENT, '/nonexistent/path/file.csv');
  assert.ok(result.error, 'should return an error for a missing file');
});

// ---------------------------------------------------------------------------
// 8. EXPORT.COPY_LINK (CSV) — generates a tmp file + writes to clipboard
// ---------------------------------------------------------------------------

test('export:copy-link csv generates a file and copies file:// URL to clipboard', async () => {
  _clipboardValue = null;

  const result = await registeredHandlers.get('export:copy-link')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet',
    format: 'csv',
    filename: 'copy-link-test',
    sheets: [{ name: 'Sheet', rows: [['Header'], ['Value']] }],
  });

  assert.equal(result.success, true);
  assert.ok(typeof result.value === 'string' && result.value.startsWith('file://'),
    `expected file:// URL; got: ${result.value}`);
  assert.equal(_clipboardValue, result.value, 'clipboard must contain the file:// URL');

  // The temp file must exist and be non-empty.
  const tmpPath = result.value.replace('file://', '');
  assert.ok(fs.existsSync(tmpPath), 'tmp file must exist');
  const content = fs.readFileSync(tmpPath, 'utf8');
  assert.ok(content.includes('Header'), 'tmp file must contain data');
});

// ---------------------------------------------------------------------------
// 9. All three EXPORT channels are registered
// ---------------------------------------------------------------------------

test('all EXPORT channels are registered on ipcMain', () => {
  for (const ch of ['export:save', 'export:copy-link', 'export:open']) {
    assert.ok(registeredHandlers.has(ch), `${ch} not registered`);
  }
});

// ---------------------------------------------------------------------------
// FIX 1: validator rejects report+excel without sheets; accepts it WITH sheets
// ---------------------------------------------------------------------------

test('FIX1: validateExportSavePayload rejects report+excel with no sheets', () => {
  assert.throws(
    () => validateExportSavePayload({
      kind: 'report',
      format: 'excel',
      filename: 'my-report',
      // intentionally no sheets — this was the silent empty-workbook bug
    }),
    /sheets is required/,
    'report+excel without sheets must be rejected',
  );
});

test('FIX1: validateExportSavePayload accepts report+excel WITH sheets', () => {
  const out = validateExportSavePayload({
    kind: 'report',
    format: 'excel',
    filename: 'my-report',
    sheets: [
      { name: 'Key Metrics', rows: [['Metric', 'Value'], ['Total reach', '1.37M']] },
      { name: 'Audience', rows: [['Platform', 'Followers'], ['TikTok', '964,700']] },
    ],
    rangeLabel: 'May 12–18, 2026',
  });
  assert.equal(out.kind, 'report');
  assert.equal(out.format, 'excel');
  assert.equal(out.sheets.length, 2);
  assert.equal(out.sheets[0].name, 'Key Metrics');
  assert.ok(out.sheets[0].rows.some((r) => r.includes('1.37M')), 'KPI value preserved');
});

test('FIX1: validateExportSavePayload rejects pdf without html', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'report', format: 'pdf', filename: 'r' }),
    /html is required/,
  );
});

test('FIX1: validateExportSavePayload rejects web without html', () => {
  assert.throws(
    () => validateExportSavePayload({ kind: 'report', format: 'web', filename: 'r' }),
    /html is required/,
  );
});

// ---------------------------------------------------------------------------
// FIX 4: export:copy-link clipboard failure → honest result (not success:true)
// ---------------------------------------------------------------------------

test('FIX4: export:copy-link returns success:true copied:false when clipboard.writeText throws', async () => {
  // Override the clipboard stub so writeText throws for this test.
  let _clipboardThrows = false;
  const electronStub = require.cache[require.resolve('electron')];
  const origWriteText = electronStub.exports.clipboard.writeText;
  electronStub.exports.clipboard.writeText = (v) => {
    if (_clipboardThrows) throw new Error('No clipboard access in CI');
    origWriteText(v);
  };
  _clipboardThrows = true;

  let result;
  try {
    result = await registeredHandlers.get('export:copy-link')(MOCK_EVENT, ACCOUNT_ID, {
      kind: 'spreadsheet',
      format: 'csv',
      filename: 'copy-link-clipboard-fail',
      sheets: [{ name: 'Sheet', rows: [['Header'], ['Value']] }],
    });
  } finally {
    _clipboardThrows = false;
    electronStub.exports.clipboard.writeText = origWriteText;
  }

  // Must return success:true (the file WAS generated) but copied:false (clipboard failed).
  // Must NOT claim success without acknowledging the clipboard failure.
  assert.equal(result.success, true, 'file was generated — success:true');
  assert.equal(result.copied, false, 'clipboard failed — copied must be false');
  assert.ok(typeof result.value === 'string' && result.value.startsWith('file://'),
    'file:// URL still returned so user can find the artifact');
  assert.ok(result.clipboardError || result.copied === false,
    'result must signal that clipboard copy did not succeed');
});

// ---------------------------------------------------------------------------
// B-1 (cold usability audit, 2026-08-28): A SAVE DIALOG THE READER CAN SEE
//
// `dialog.showSaveDialog(win, …)` attaches a WINDOW-MODAL SHEET to `win` on
// macOS, and the promise does not settle until a human dismisses that sheet. So
// a sheet presented on a window nobody is looking at — hidden, minimised, on
// another Space — is not a slow export but a PERMANENT one: the renderer waits
// forever on the IPC call, its busy latch never releases, and no file, error or
// toast is ever produced. That is exactly the silence the audit hit on
// Explore → Report → Export PDF, reproduced live against the real app.
//
// `_showSaveDialogVisible` is the repair: restore/show/focus a real window
// before attaching a sheet to it, and present the dialog UNPARENTED (app-modal,
// its own window) when there is no usable window at all. These pin both halves.
// The renderer half is pinned in tests/report-export-latch.test.js.
// ---------------------------------------------------------------------------

test('B-1: with no usable window the save dialog is presented UNPARENTED, never as a sheet on nothing', async () => {
  _saveDialogCalls.length = 0;
  _nextSaveDialog = { filePath: path.join(TEST_BASE, 'b1-unparented.csv'), canceled: false };
  // The suite's BrowserWindow.fromWebContents already returns null.
  const result = await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
    kind: 'spreadsheet', format: 'csv', filename: 'b1-unparented',
    sheets: [{ name: 'S', rows: [['a'], ['b']] }],
  });

  assert.equal(result.success, true);
  assert.equal(_saveDialogCalls.length, 1, 'the dialog was presented exactly once');
  const args = _saveDialogCalls[0];
  assert.equal(args.length, 1, 'presented with ONE argument — the options, no parent window');
  assert.equal(typeof args[0], 'object');
  assert.ok(args[0] && args[0].defaultPath, 'and it still carries the options it needs');
});

test('B-1: a real parent window is restored, shown and focused BEFORE the sheet is attached', async () => {
  _saveDialogCalls.length = 0;
  _nextSaveDialog = { filePath: path.join(TEST_BASE, 'b1-parented.csv'), canceled: false };

  const calls = [];
  const fakeWin = {
    isDestroyed: () => false,
    isMinimized: () => true,
    isVisible: () => false,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
  };
  const electronStub = require.cache[require.resolve('electron')];
  const orig = electronStub.exports.BrowserWindow.fromWebContents;
  electronStub.exports.BrowserWindow.fromWebContents = () => fakeWin;
  try {
    await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
      kind: 'spreadsheet', format: 'csv', filename: 'b1-parented',
      sheets: [{ name: 'S', rows: [['a']] }],
    });
  } finally {
    electronStub.exports.BrowserWindow.fromWebContents = orig;
  }

  assert.deepEqual(calls, ['restore', 'show', 'focus'],
    'a minimised/hidden window is brought forward before the sheet lands on it');
  assert.equal(_saveDialogCalls.length, 1);
  assert.equal(_saveDialogCalls[0].length, 2, 'presented WITH the (now visible) parent window');
  assert.equal(_saveDialogCalls[0][0], fakeWin);
});

test('B-1: a window that refuses to come forward still gets its dialog — surfacing is best-effort', async () => {
  _saveDialogCalls.length = 0;
  _nextSaveDialog = { filePath: path.join(TEST_BASE, 'b1-stubborn.csv'), canceled: false };

  const fakeWin = {
    isDestroyed: () => false,
    isMinimized: () => { throw new Error('window is wedged'); },
  };
  const electronStub = require.cache[require.resolve('electron')];
  const orig = electronStub.exports.BrowserWindow.fromWebContents;
  electronStub.exports.BrowserWindow.fromWebContents = () => fakeWin;
  let result;
  try {
    result = await registeredHandlers.get('export:save')(MOCK_EVENT, ACCOUNT_ID, {
      kind: 'spreadsheet', format: 'csv', filename: 'b1-stubborn',
      sheets: [{ name: 'S', rows: [['a']] }],
    });
  } finally {
    electronStub.exports.BrowserWindow.fromWebContents = orig;
  }

  assert.equal(result.success, true, 'a failed focus must never fail the export');
  assert.equal(_saveDialogCalls.length, 1, 'the dialog was still presented');
});

test('B-1: every save dialog in the main process goes through the visible-window helper', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  // Comment lines are prose about the rule, not calls; blank them before counting.
  const src = raw.split('\n').map((l) => (/^\s*\/\//.test(l) ? '' : l)).join('\n');
  // The helper itself is the only place allowed to call dialog.showSaveDialog.
  const calls = src.match(/dialog\.showSaveDialog\(/g) || [];
  assert.equal(calls.length, 2,
    'only _showSaveDialogVisible calls dialog.showSaveDialog directly (parented + unparented)');
  const helperAt = src.indexOf('function _showSaveDialogVisible');
  assert.ok(helperAt > 0, 'the helper exists');
  for (const m of src.matchAll(/dialog\.showSaveDialog\(/g)) {
    assert.ok(m.index > helperAt && m.index < helperAt + 900,
      'every direct call sits inside the helper, not in a handler');
  }
  // Was >= 5 until 2026-08-31, when the consumer-less `export:ical` handler —
  // one of the five callers — was reaped. The rule itself is unchanged and is
  // asserted above: every direct dialog.showSaveDialog call sits in the helper.
  assert.ok((src.match(/_showSaveDialogVisible\(win, \{/g) || []).length >= 4,
    'every save-dialog CALLER was converted, not only the report export');
});
