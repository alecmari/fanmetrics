// electron/sheets-writer.js
//
// Google Sheets writer: a thin Sheets-API wrapper. Every row it writes is
// built by electron/sheets-sync.js from the app's database; this module only
// lays the rows out, formats them and writes them.
//
// Auth: a Google service-account JSON file on disk. The user pastes the
// service-account JSON path + the target spreadsheet ID into Settings. The
// service account email needs Editor access on the sheet.
//
// 1.6 rebuild (optimize-16 w2pre, unit 2.12, decision 17, 2026-09-25):
//   · syncMirror writes the shared tabs ("Audience by week", "Streams by
//     week", "Read me") as whole-tab ATOMIC replaces: one padded values.update
//     per tab, so a failure leaves the previous content intact and a tab is
//     never blank mid-write.
//   · syncArtistSnapshot writes one artist's "<Artist> · Posts" view and a
//     Run Log line.
//   · Retired: the Followers tab (legacy JSON source, absent written as 0,
//     persona accounts summed into one cell, a cross-platform "Total"), the
//     Listeners tab (a "Total" of listeners + subscribers + plays), the flat
//     Streams and Posts tabs and the Elias-only per-release stream tables (each
//     ended in a cross-platform "Total"). _safeInt, the zero-filling cell
//     rule, is gone. The writer never writes a Total and never writes 0 for
//     a missing value. Old tabs already in a spreadsheet are never deleted
//     ("never destroy"): each sync renames them "… (retired, not updated)"
//     and greys them, so the stale Totals and 0s are labelled on their own
//     tab; the Read me tab says which tabs this app writes.
//   · Text cells written with USER_ENTERED (the posts view, for its dates)
//     are neutralised: a caption beginning with = + - or @ is written as
//     text, never evaluated as a formula.

'use strict';

const fs = require('fs');

// Lazy require — the generated Sheets client is heavy. Loading on first use
// keeps `electron/main.js` boot fast for users who never sync.
let _sheetsApi;
function _getSheetsApi() {
  if (_sheetsApi) return _sheetsApi;
  _sheetsApi = require('@googleapis/sheets');
  return _sheetsApi;
}

const RUN_LOG_TAB = 'Run Log';
const RUN_LOG_HEADERS = ['Timestamp (UTC)', 'Artist', 'What was written', 'OK', 'Message', 'Artist ID'];

// Platform brand hex (matches the app's components/platform.js): tints each
// post table's title banner. Hex → {r,g,b} 0..1 for the Sheets API.
const BRAND_HEX = {
  tiktok: '#111111', instagram: '#E1306C', youtube: '#FF0000', youtubemusic: '#FF0000',
  spotify: '#1DB954', facebook: '#1877F2', facebook_alt: '#1877F2', pandora: '#3668FF',
  soundcloud: '#FF5500', twitter: '#111111', bluesky: '#0085FF', applemusic: '#FC3C44',
  amazon: '#25D1DA', twitch: '#9146FF',
};
function _rgb(hex) {
  const h = String(hex).replace('#', '');
  return { red: parseInt(h.slice(0, 2), 16) / 255, green: parseInt(h.slice(2, 4), 16) / 255, blue: parseInt(h.slice(4, 6), 16) / 255 };
}

// ─── Connection + connectivity test ─────────────────────────────────────────

async function _client(serviceAccountJsonPath) {
  if (!serviceAccountJsonPath || typeof serviceAccountJsonPath !== 'string') {
    throw new Error('sheets-writer: serviceAccountJsonPath is required');
  }
  if (!fs.existsSync(serviceAccountJsonPath)) {
    throw new Error(`sheets-writer: service-account JSON not found at ${serviceAccountJsonPath}`);
  }
  const { auth: sheetsAuth, sheets } = _getSheetsApi();
  const auth = new sheetsAuth.GoogleAuth({
    keyFile: serviceAccountJsonPath,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const authClient = await auth.getClient();
  return sheets({ version: 'v4', auth: authClient });
}

/**
 * Verify the configured credentials can reach the configured sheet. Returns
 * spreadsheet metadata on success; throws on auth, network, or permission
 * problems so the renderer's "Test connection" button shows a real error.
 */
async function testConnection({ serviceAccountJsonPath, spreadsheetId }) {
  if (!spreadsheetId || typeof spreadsheetId !== 'string') {
    throw new Error('sheets-writer: spreadsheetId is required');
  }
  const sheets = await _client(serviceAccountJsonPath);
  const res = await sheets.spreadsheets.get({ spreadsheetId });
  const tabs = (res.data.sheets || []).map((s) => s.properties && s.properties.title).filter(Boolean);
  return {
    ok: true,
    title: res.data.properties && res.data.properties.title,
    spreadsheetId,
    tabs,
    serviceAccountEmail: await _getServiceAccountEmail(serviceAccountJsonPath),
  };
}

async function _getServiceAccountEmail(jsonPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    return parsed.client_email || null;
  } catch (_) {
    return null;
  }
}

// ─── Tabs + headers bootstrap ────────────────────────────────────────────────

// `knownTitles` (optional): the tab titles the caller has just read, so the
// sync does not spend a second metadata request.
async function _ensureTabs(sheets, spreadsheetId, requiredTabs, knownTitles = null) {
  let titles = knownTitles;
  if (!Array.isArray(titles)) {
    const meta = await sheets.spreadsheets.get({ spreadsheetId });
    titles = (meta.data.sheets || []).map((s) => s.properties && s.properties.title);
  }
  const existing = new Set(titles.filter(Boolean));
  const toAdd = requiredTabs.filter((t) => !existing.has(t));
  if (toAdd.length === 0) return;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: toAdd.map((title) => ({ addSheet: { properties: { title } } })),
    },
  });
}


const _HEADER_BG = _rgb('#1F2A37');
const _WHITE = { red: 1, green: 1, blue: 1 };
const _BLOCK_GAP = 3; // blank spacer columns between post tables

// Sanitize an artist/label into a named-range-safe token (letters/digits/_, leading letter).
function _nrToken(s) {
  const t = String(s || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[A-Za-z]/.test(t) ? t : `R_${t}`;
}

// YYYY-MM-DD → M/D/YYYY (the workbook's US date style).
function _usDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : String(iso || '');
}

// Honest numeric cell: a null / absent / non-finite value is a BLANK cell
// (the sheet's em-dash), never a fabricated 0. A genuine measured 0 is kept.
function _numOrBlank(v) {
  if (v == null || v === '') return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return Math.round(n);
}

// A text cell written with USER_ENTERED must never be evaluated: a value
// beginning with = + - or @ (a caption like "=IMPORTXML(...)") is prefixed with
// an apostrophe so Sheets stores it as text.
function _textCell(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@]/.test(s) ? `'${s}` : s;
}

// Per-artist readable Posts VIEW: a "<Artist> · Posts" tab with ONE discrete bordered
// table per platform ACCOUNT (persona×platform), laid out horizontally with spacer
// columns — mirroring the workbook's per-platform post tables (MPM TT, Elias Thorne FB,
// FB PAGE III…). Newest post on top; the table grows DOWNWARD as new posts land. No
// caption column (by request); metrics match-or-exceed the workbook. Each table is a
// named cell range; the whole grid is rewritten each sync so a new post appears at the
// top and a new/removed account adds/drops its table. One tab per account.
//
// `postTables` = sheets-sync.buildPostTablesForArtist output (views, shares and saves
// already passed through the app capability rules; null = blank):
//   [{ platformKey, basePlatform, persona, label, posts: [{posted_at, updated_at, type,
//      views, likes, comments, shares, saves, caption, url}] }]  (newest post first)
const _POST_BLOCK_HEADERS = ['Posted', 'Updated', 'Type', 'Caption', '👁 Views', '❤ Likes', '💬 Comments', '🔁 Shares', '🔖 Saves', 'URL'];
const _POST_BLOCK_W = _POST_BLOCK_HEADERS.length; // 10 columns per post table
const _POST_NUM_COLS = [4, 5, 6, 7, 8]; // views..saves (relative to block start)
const _POST_CAPTION_COL = 3;
const _POST_URL_COL = 9;

// A short, defining caption preview — collapse whitespace, cut at a word boundary
// near ~72 chars, add an ellipsis. Enough to identify the post without a wall of text.
function _captionPreview(s) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (t.length <= 72) return t;
  return `${t.slice(0, 72).replace(/\s+\S*$/, '')}…`;
}

async function _ensureArtistPostsView(sheets, spreadsheetId, artistName, postTables) {
  const name = String(artistName || '').trim();
  if (!name) return;
  const blocks = (Array.isArray(postTables) ? postTables : []).filter((t) => t && Array.isArray(t.posts) && t.posts.length);
  if (!blocks.length) return; // nothing configured → leave any prior tab untouched

  const tab = `${name} · Posts`;
  await _ensureTabs(sheets, spreadsheetId, [tab]);

  let sheetId = null; let merges = []; let bands = []; let namedToDelete = []; let grid0 = {};
  const _nrPrefix = `Posts_${_nrToken(name)}__`;
  try {
    const meta = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'namedRanges(namedRangeId,name),sheets(properties(sheetId,title,gridProperties),merges,bandedRanges(bandedRangeId))',
    });
    const s = (meta.data.sheets || []).find((sh) => sh.properties && sh.properties.title === tab);
    if (s) { sheetId = s.properties.sheetId; merges = s.merges || []; bands = s.bandedRanges || []; grid0 = s.properties.gridProperties || {}; }
    namedToDelete = (meta.data.namedRanges || []).filter((nr) => nr.name && nr.name.startsWith(_nrPrefix)).map((nr) => nr.namedRangeId).filter(Boolean);
  } catch (_) { /* fall through */ }
  if (sheetId == null) return;

  const maxRows = blocks.reduce((m, b) => Math.max(m, b.posts.length), 0);
  const totalRows = 2 + maxRows;
  const totalCols = blocks.length * (_POST_BLOCK_W + _BLOCK_GAP) - _BLOCK_GAP;

  // Build the rectangular grid.
  const grid = Array.from({ length: totalRows }, () => Array(totalCols).fill(''));
  blocks.forEach((b, i) => {
    const c0 = i * (_POST_BLOCK_W + _BLOCK_GAP);
    grid[0][c0] = _textCell(b.label);
    for (let h = 0; h < _POST_BLOCK_W; h += 1) grid[1][c0 + h] = _POST_BLOCK_HEADERS[h];
    b.posts.forEach((p, ri) => {
      const r = 2 + ri;
      grid[r][c0] = _usDate(p.posted_at);
      grid[r][c0 + 1] = _usDate(p.updated_at); // each post's OWN last-refresh date (not the sync date)
      grid[r][c0 + 2] = _textCell(p.type || '');
      grid[r][c0 + 3] = _textCell(_captionPreview(p.caption));
      grid[r][c0 + 4] = _numOrBlank(p.views);
      grid[r][c0 + 5] = _numOrBlank(p.likes);
      grid[r][c0 + 6] = _numOrBlank(p.comments);
      grid[r][c0 + 7] = _numOrBlank(p.shares);
      grid[r][c0 + 8] = _numOrBlank(p.saves);
      grid[r][c0 + 9] = _textCell(p.url || '');
    });
  });

  // Pre-pass: size, reset merges/bands/named-ranges/formatting, freeze.
  const pre = [];
  // Grow-only: a rowCount below the tab's current grid would DELETE rows
  // before the atomic write below has replaced them.
  pre.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 2, frozenColumnCount: 0, columnCount: Math.max(totalCols, 26, Number(grid0.columnCount) || 0), rowCount: Math.max(totalRows + 20, 100, Number(grid0.rowCount) || 0) } }, fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount,gridProperties.columnCount,gridProperties.rowCount' } });
  if (merges.length) pre.push({ unmergeCells: { range: { sheetId, startRowIndex: 0, endRowIndex: Math.max(totalRows + 20, 100), startColumnIndex: 0, endColumnIndex: Math.max(totalCols, 26) } } });
  for (const bd of bands) if (bd.bandedRangeId != null) pre.push({ deleteBanding: { bandedRangeId: bd.bandedRangeId } });
  for (const nrId of namedToDelete) pre.push({ deleteNamedRange: { namedRangeId: nrId } });
  pre.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: Math.max(totalRows + 20, 100), startColumnIndex: 0, endColumnIndex: Math.max(totalCols, 26) }, cell: { userEnteredFormat: {} }, fields: 'userEnteredFormat' } });
  try { await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: pre } }); } catch (_) { /* best-effort */ }

  // ── Write values — atomic replace (Stage 3 pattern; never blank the tab) ──
  await _atomicReplaceValues(sheets, spreadsheetId, tab, grid, 'USER_ENTERED');

  // Style pass.
  const reqs = [];
  const _border = { style: 'SOLID', color: _rgb('#9CA3AF') };
  const _innerBorder = { style: 'SOLID', color: _rgb('#E5E7EB') };
  blocks.forEach((b, i) => {
    const c0 = i * (_POST_BLOCK_W + _BLOCK_GAP);
    const rowsN = b.posts.length;
    const lastRow = 2 + rowsN;
    const brand = BRAND_HEX[b.basePlatform] || '#1F2A37';
    // Title banner tinted with the platform's brand color.
    reqs.push({ mergeCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: c0, endColumnIndex: c0 + _POST_BLOCK_W }, mergeType: 'MERGE_ALL' } });
    reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: c0, endColumnIndex: c0 + _POST_BLOCK_W }, cell: { userEnteredFormat: { backgroundColor: _rgb(brand), horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', textFormat: { bold: true, foregroundColor: _WHITE, fontSize: 11 } } }, fields: 'userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,textFormat)' } });
    // Header row.
    reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: c0, endColumnIndex: c0 + _POST_BLOCK_W }, cell: { userEnteredFormat: { backgroundColor: _rgb('#374151'), horizontalAlignment: 'CENTER', wrapStrategy: 'WRAP', textFormat: { bold: true, foregroundColor: _WHITE } } }, fields: 'userEnteredFormat(backgroundColor,horizontalAlignment,wrapStrategy,textFormat)' } });
    if (rowsN > 0) {
      for (const nc of _POST_NUM_COLS) {
        reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 2, endRowIndex: lastRow, startColumnIndex: c0 + nc, endColumnIndex: c0 + nc + 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0' }, horizontalAlignment: 'RIGHT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } });
      }
      // Posted/Updated/Type centered.
      reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 2, endRowIndex: lastRow, startColumnIndex: c0, endColumnIndex: c0 + 3 }, cell: { userEnteredFormat: { horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat.horizontalAlignment' } });
      // Caption left-aligned, clipped (single-line preview).
      reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 2, endRowIndex: lastRow, startColumnIndex: c0 + _POST_CAPTION_COL, endColumnIndex: c0 + _POST_CAPTION_COL + 1 }, cell: { userEnteredFormat: { horizontalAlignment: 'LEFT', wrapStrategy: 'CLIP' } }, fields: 'userEnteredFormat(horizontalAlignment,wrapStrategy)' } });
      // URL clipped (no wrap) + small gray.
      reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 2, endRowIndex: lastRow, startColumnIndex: c0 + _POST_URL_COL, endColumnIndex: c0 + _POST_URL_COL + 1 }, cell: { userEnteredFormat: { wrapStrategy: 'CLIP', textFormat: { foregroundColor: _rgb('#6B7280') } } }, fields: 'userEnteredFormat(wrapStrategy,textFormat)' } });
      reqs.push({ addBanding: { bandedRange: { range: { sheetId, startRowIndex: 2, endRowIndex: lastRow, startColumnIndex: c0, endColumnIndex: c0 + _POST_BLOCK_W }, rowProperties: { firstBandColor: _WHITE, secondBandColor: _rgb('#F3F4F6') } } } });
    }
    reqs.push({ updateBorders: { range: { sheetId, startRowIndex: 0, endRowIndex: lastRow, startColumnIndex: c0, endColumnIndex: c0 + _POST_BLOCK_W }, top: _border, bottom: _border, left: _border, right: _border, innerHorizontal: _innerBorder, innerVertical: _innerBorder } });
    reqs.push({ addNamedRange: { namedRange: { name: `${_nrPrefix}${_nrToken(b.label)}_${i}`, range: { sheetId, startRowIndex: 0, endRowIndex: lastRow, startColumnIndex: c0, endColumnIndex: c0 + _POST_BLOCK_W } } } });
    // Widths: Posted/Updated 92, Type 80, Caption 280, metrics 92, URL 240; 3 gap cols 40.
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c0, endIndex: c0 + 2 }, properties: { pixelSize: 92 }, fields: 'pixelSize' } });
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c0 + 2, endIndex: c0 + 3 }, properties: { pixelSize: 80 }, fields: 'pixelSize' } });
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c0 + _POST_CAPTION_COL, endIndex: c0 + _POST_CAPTION_COL + 1 }, properties: { pixelSize: 280 }, fields: 'pixelSize' } });
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c0 + 4, endIndex: c0 + _POST_URL_COL }, properties: { pixelSize: 92 }, fields: 'pixelSize' } });
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c0 + _POST_URL_COL, endIndex: c0 + _POST_URL_COL + 1 }, properties: { pixelSize: 240 }, fields: 'pixelSize' } });
    if (i < blocks.length - 1) reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c0 + _POST_BLOCK_W, endIndex: c0 + _POST_BLOCK_W + _BLOCK_GAP }, properties: { pixelSize: 40 }, fields: 'pixelSize' } });
  });
  try { await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: reqs } }); } catch (_) { /* best-effort formatting */ }
}

// Atomically replace a tab's value grid with NO transient "blank tab" window.
//
// The legacy pattern — values.clear(A1:ZZ) immediately followed by
// values.update(A1, grid) — left the tab EMPTY if the process died, the OAuth
// token expired, or the network dropped between the two calls. The coworker
// would then see a blanked Followers/Listeners tab until the next successful
// sync. Instead we read the previous used extent and PAD the new grid with
// blank cells out to that extent, then issue a SINGLE values.update (one atomic
// server mutation): the tab goes straight from old content to new, never
// through empty. A failure leaves the previous content fully intact.
async function _atomicReplaceValues(sheets, spreadsheetId, tabName, grid, valueInputOption) {
  // Discover the previous used extent so we overwrite any rows/cols the new grid
  // is shorter than — otherwise stale trailing data would survive (the job the
  // old clear() did). values.get returns only the USED range, so this stays
  // proportional to real data, not the allocated 1000-row grid.
  let prevRows = 0;
  let prevCols = 0;
  try {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${tabName}!A1:ZZ` });
    const vals = (res && res.data && res.data.values) || [];
    prevRows = vals.length;
    for (const r of vals) if (Array.isArray(r) && r.length > prevCols) prevCols = r.length;
  } catch (_) { /* no prior values (fresh tab) — nothing to overwrite */ }

  const newRows = grid.length;
  const newCols = grid.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0);
  const outRows = Math.max(newRows, prevRows);
  const outCols = Math.max(newCols, prevCols);

  // Pad to a full rectangle so EVERY previously-occupied cell is written; the
  // blanks clear the cells the new grid doesn't reach.
  const padded = [];
  for (let r = 0; r < outRows; r += 1) {
    const src = Array.isArray(grid[r]) ? grid[r] : [];
    const row = new Array(outCols);
    for (let c = 0; c < outCols; c += 1) row[c] = c < src.length ? src[c] : '';
    padded.push(row);
  }

  // Single atomic write — replaces the clear()+update() pair entirely.
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${tabName}!A1`,
    valueInputOption,
    requestBody: { values: padded },
  });
}

function _colLetter(n) {
  // 1 → A, 26 → Z, 27 → AA, …
  let s = '';
  let v = n;
  while (v > 0) {
    const m = (v - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    v = Math.floor((v - 1) / 26);
  }
  return s;
}

// ─── Run Log ────────────────────────────────────────────────────────────────

// Older writers named the 'What was written' column 'Kind' (2026-09-25
// optimize-16 w2pre: the team's existing Run Log keeps its header).
const RUN_LOG_ALIASES = { Kind: 'What was written' };

// runLogRowsFor(existingHeader, rows) → rows laid out under the header the tab
// ALREADY has, matched by column name, so a Run Log started by an older writer
// (['Timestamp (UTC)', 'Artist ID', 'Artist', 'Kind', 'OK', 'Message']) never
// gets values under the wrong heading. A column this writer does not know is
// left blank; with no existing header, rows keep RUN_LOG_HEADERS order.
function runLogRowsFor(existingHeader, rows) {
  const head = Array.isArray(existingHeader) ? existingHeader.map((h) => String(h == null ? '' : h).trim()) : [];
  if (!head.length || head.every((h, i) => h === RUN_LOG_HEADERS[i]) && head.length === RUN_LOG_HEADERS.length) return rows;
  const idx = head.map((h) => RUN_LOG_HEADERS.indexOf(RUN_LOG_ALIASES[h] || h));
  return rows.map((r) => idx.map((i) => (i >= 0 && r[i] !== undefined ? r[i] : '')));
}

// Append-only. The header is written once when the tab is new or empty; an
// existing header is kept and rows are laid out under it (runLogRowsFor).
async function _appendRunLog(sheets, spreadsheetId, rows) {
  await _ensureTabs(sheets, spreadsheetId, [RUN_LOG_TAB]);
  let header = null;
  try {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `${RUN_LOG_TAB}!A1:Z1` });
    header = res && res.data && res.data.values && res.data.values.length ? res.data.values[0] : null;
  } catch (_) { header = null; }
  if (!header || !header.length) {
    await sheets.spreadsheets.values.update({
      spreadsheetId, range: `${RUN_LOG_TAB}!A1`, valueInputOption: 'RAW', requestBody: { values: [RUN_LOG_HEADERS] },
    });
  }
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${RUN_LOG_TAB}!A2`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: runLogRowsFor(header, rows) },
  });
}

// ─── The shared tabs (the mirror) ────────────────────────────────────────────

// The last line of defence: a tab carrying a Total column, or a row that does
// not fit its header, is refused before anything is written.
function _assertHonestTab(tab) {
  if (tab.header) {
    if (tab.header.some((h) => /\btotals?\b/i.test(String(h)))) {
      throw new Error(`sheets-writer: refusing to write "${tab.name}": it has a Total column`);
    }
    tab.rows.forEach((r, i) => {
      if (!Array.isArray(r) || r.length !== tab.header.length) {
        throw new Error(`sheets-writer: refusing to write "${tab.name}": row ${i + 2} does not match its header`);
      }
    });
  }
}

/** The value grid of one mirror tab: its header row (when it has one) then its rows. Pure. */
function mirrorGrid(tab) {
  const rows = (tab.rows || []).map((r) => r.map((c) => (c == null ? '' : c)));
  return tab.header ? [tab.header.slice(), ...rows] : rows;
}

const _MIRROR_WIDTH = {
  Week: 170, 'Week ends': 96, Artist: 116, Persona: 130, Account: 180, Platform: 120, Service: 120,
  Measure: 130, 'Exact?': 200, 'As of': 96, Source: 220, 'Change measured from': 110,
  'About the change': 360, 'Why blank': 320, Note: 420, 'Measured from': 104, 'Measured to': 104,
  'Weeks covered': 80, 'Lifetime as of': 104,
};

// ─── Retired tabs from the old writer ───────────────────────────────────────
//
// The pre-1.6 writer made Followers, Listeners, Streams and Posts tabs and one
// "<Artist> · Streams" tab per artist. They carry cross-platform Total columns
// and 0 written for missing readings, and nothing updates them any more. They
// are never deleted ("never destroy"); each sync RENAMES any still under its
// old name so the tab itself says it is retired (2026-09-25 optimize-16 w2pre
// fix round). A tab greyed out and renamed keeps all its content.
const RETIRED_TAB_NAMES = Object.freeze(['Followers', 'Listeners', 'Streams', 'Posts']);
const RETIRED_SUFFIX = ' (retired, not updated)';
const _RETIRED_ARTIST_STREAMS_RE = /^.+ · Streams$/;

function isRetiredTabName(title) {
  const t = String(title || '');
  return RETIRED_TAB_NAMES.includes(t) || _RETIRED_ARTIST_STREAMS_RE.test(t);
}

/**
 * Pure: the rename plan for a spreadsheet's tab titles. Returns
 * [{ from, to }] for every old-writer tab still under its old name. The new
 * name is "<old>(retired, not updated)", numbered when that name is taken (a
 * teammate on an older app version can re-create "Followers" after a rename).
 */
function retiredRenamePlan(titles) {
  const taken = new Set((titles || []).map(String));
  const plan = [];
  for (const title of (titles || []).map(String)) {
    if (!isRetiredTabName(title)) continue;
    let to = `${title}${RETIRED_SUFFIX}`;
    for (let n = 2; taken.has(to); n += 1) to = `${title} (retired ${n}, not updated)`;
    taken.add(to);
    plan.push({ from: title, to });
  }
  return plan;
}

// Returns { plan, titles }: the renames made and the tab titles after them.
async function _labelRetiredTabs(sheets, spreadsheetId) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets(properties(sheetId,title))' });
  const props = ((meta && meta.data && meta.data.sheets) || []).map((s) => s.properties).filter(Boolean);
  const plan = retiredRenamePlan(props.map((p) => p.title));
  const renamed = new Map(plan.map((p) => [p.from, p.to]));
  const titles = props.map((p) => renamed.get(p.title) || p.title);
  if (!plan.length) return { plan, titles };
  const idOf = new Map(props.map((p) => [p.title, p.sheetId]));
  const requests = plan.map(({ from, to }) => ({
    updateSheetProperties: {
      properties: { sheetId: idOf.get(from), title: to, tabColor: _rgb('#9CA3AF') },
      fields: 'title,tabColor',
    },
  }));
  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
  return { plan, titles };
}

// The grid a mirror tab needs before any range request touches it: at least
// the rows the format pass addresses and at least 26 columns. Only ever
// GROWS the grid (a smaller rowCount would delete rows). Pure.
function mirrorGridSize(tab, current = {}) {
  const W = tab.header ? tab.header.length : 1;
  const N = (tab.rows ? tab.rows.length : 0) + (tab.header ? 1 : 0);
  const needRows = tab.header ? Math.max(N + 10, 60) : Math.max(N, 1);
  const needCols = tab.header ? Math.max(W, 26) : 1;
  return {
    rowCount: Math.max(Number(current.rowCount) || 0, needRows),
    columnCount: Math.max(Number(current.columnCount) || 0, needCols),
  };
}

async function _formatMirror(sheets, spreadsheetId, tabs) {
  let meta;
  try {
    meta = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),bandedRanges(bandedRangeId,range(sheetId)))' });
  } catch (err) { return [`reading the tab list: ${err.message}`]; } // best-effort; never fail a sync over it
  const byTitle = new Map();
  for (const s of ((meta && meta.data && meta.data.sheets) || [])) {
    if (s.properties) byTitle.set(s.properties.title, s);
  }
  const errors = [];
  // Size the grids FIRST, in their own request (sent only when a grid must
  // grow): a range past a grid's last row fails the whole batch it is in
  // ("exceeds grid limits"), and the Audience tab alone is past the default
  // 1,000 rows.
  const sizing = [];
  for (const t of tabs) {
    const s = byTitle.get(t.name);
    if (!s) continue;
    const cur = s.properties.gridProperties || {};
    const size = mirrorGridSize(t, cur);
    if (size.rowCount !== cur.rowCount || size.columnCount !== cur.columnCount) {
      sizing.push({ updateSheetProperties: { properties: { sheetId: s.properties.sheetId, gridProperties: size }, fields: 'gridProperties.rowCount,gridProperties.columnCount' } });
    }
  }
  if (sizing.length) {
    try { await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: sizing } }); } catch (err) {
      return [`sizing the grids: ${err.message}`]; // formatting would fail past the grid; leave it for the next sync
    }
  }
  for (const t of tabs) {
    const s = byTitle.get(t.name);
    if (!s) continue;
    const sheetId = s.properties.sheetId;
    // One batch per tab, so one tab's failure never costs the others their formatting.
    const reqs = _mirrorFormatRequests(t, s, sheetId);
    if (!reqs.length) continue;
    try { await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: reqs } }); } catch (err) { errors.push(`${t.name}: formatting: ${err.message}`); }
  }
  return errors;
}

function _mirrorFormatRequests(t, s, sheetId) {
  const reqs = [];
  if (!t.header) {
    // Read me: one wide wrapped column, section titles bold.
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 900 }, fields: 'pixelSize' } });
    reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: t.rows.length, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP', textFormat: { bold: false } } }, fields: 'userEnteredFormat(wrapStrategy,verticalAlignment,textFormat.bold)' } });
    t.rows.forEach((r, i) => {
      if (/^[^.]{1,40}$/.test(String(r[0] || ''))) {
        reqs.push({ repeatCell: { range: { sheetId, startRowIndex: i, endRowIndex: i + 1, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: i === 0 ? 14 : 11 } } }, fields: 'userEnteredFormat.textFormat' } });
      }
    });
    return reqs;
  }
  const W = t.header.length;
  const N = t.rows.length + 1;
  reqs.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1, frozenColumnCount: 3 } }, fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount' } });
  for (const b of (s.bandedRanges || [])) if (b.bandedRangeId != null) reqs.push({ deleteBanding: { bandedRangeId: b.bandedRangeId } });
  reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: Math.max(N + 10, 60), startColumnIndex: 0, endColumnIndex: Math.max(W, 26) }, cell: { userEnteredFormat: {} }, fields: 'userEnteredFormat' } });
  reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: W }, cell: { userEnteredFormat: { backgroundColor: _HEADER_BG, verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP', textFormat: { bold: true, foregroundColor: _WHITE } } }, fields: 'userEnteredFormat(backgroundColor,verticalAlignment,wrapStrategy,textFormat)' } });
  for (const col of (t.numericCols || [])) {
    const signed = (t.signedCols || []).includes(col);
    reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: N, startColumnIndex: col, endColumnIndex: col + 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: signed ? '+#,##0;−#,##0;0' : '#,##0' }, horizontalAlignment: 'RIGHT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } });
  }
  reqs.push({ repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: N, startColumnIndex: 0, endColumnIndex: W }, cell: { userEnteredFormat: { wrapStrategy: 'CLIP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat(wrapStrategy,verticalAlignment)' } });
  if (N > 1) reqs.push({ addBanding: { bandedRange: { range: { sheetId, startRowIndex: 1, endRowIndex: N, startColumnIndex: 0, endColumnIndex: W }, rowProperties: { firstBandColor: _WHITE, secondBandColor: _rgb('#F3F4F6') } } } });
  const hidden = new Set(t.hideCols || []);
  for (let c = 0; c < W; c += 1) {
    if (hidden.has(c)) {
      reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } });
      continue;
    }
    const w = _MIRROR_WIDTH[t.header[c]] || ((t.numericCols || []).includes(c) ? 120 : 132);
    reqs.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: w, hiddenByUser: false }, fields: 'pixelSize,hiddenByUser' } });
  }
  return reqs;
}

/**
 * Write the shared mirror tabs. Each tab is replaced whole and atomically
 * (see _atomicReplaceValues); values are written RAW, so no text is ever
 * evaluated. `tabs` = sheets-sync.buildSheetsMirror(...).tabs:
 *   [{ name, header | null, rows, numericCols, signedCols, hideCols }]
 * Before the new tabs are written, every old-writer tab (Followers,
 * Listeners, Streams, Posts, "<Artist> · Streams") still under its old name
 * is renamed "… (retired, not updated)" and greyed: its Totals and written 0s
 * stay, but the tab says it is stale. Nothing is deleted.
 * Returns { ok, tabs: [{ name, rows }], retiredLabelled: [{ from, to }],
 *   retiredError?, formatErrors: string[], runLog: { tsUtc } }.
 * A retiredError is returned (not thrown) so the new tabs are still written;
 * sheets-sync reports it as a failed sync. Formatting stays best-effort, but
 * its errors are returned and logged, never swallowed.
 */
async function syncMirror({ serviceAccountJsonPath, spreadsheetId, tabs }) {
  const list = (Array.isArray(tabs) ? tabs : []).filter((t) => t && t.name && Array.isArray(t.rows));
  for (const t of list) _assertHonestTab(t);
  if (list.some((t) => isRetiredTabName(t.name))) {
    throw new Error('sheets-writer: refusing to write a tab under a retired name');
  }
  if (!list.length) return { ok: true, tabs: [] };
  const sheets = await _client(serviceAccountJsonPath);
  let retiredLabelled = [];
  let retiredError = null;
  let titles = null;
  try {
    const r = await _labelRetiredTabs(sheets, spreadsheetId);
    retiredLabelled = r.plan;
    titles = r.titles;
  } catch (err) { retiredError = err.message; }
  await _ensureTabs(sheets, spreadsheetId, list.map((t) => t.name), titles);
  const out = [];
  for (const t of list) {
    await _atomicReplaceValues(sheets, spreadsheetId, t.name, mirrorGrid(t), 'RAW');
    out.push({ name: t.name, rows: t.rows.length });
  }
  const formatErrors = await _formatMirror(sheets, spreadsheetId, list);
  const tsUtc = new Date().toISOString();
  const notes = [out.map((t) => `${t.name}: ${t.rows} rows`).join('; ')];
  if (retiredLabelled.length) notes.push(`renamed as retired: ${retiredLabelled.map((p) => p.from).join(', ')}`);
  if (retiredError) notes.push(`old tabs NOT labelled as retired: ${retiredError}`);
  if (formatErrors.length) notes.push(`formatting skipped: ${formatErrors.join('; ')}`);
  await _appendRunLog(sheets, spreadsheetId, [[
    tsUtc, '(all artists)', 'shared tabs', !retiredError, notes.join(' | '), '',
  ]]);
  return {
    ok: true, tabs: out, retiredLabelled, ...(retiredError ? { retiredError } : {}), formatErrors, runLog: { tsUtc },
  };
}

/**
 * Write one artist's "<Artist> · Posts" view and a Run Log line.
 *
 * @param {object} opts
 *   @prop {string} serviceAccountJsonPath
 *   @prop {string} spreadsheetId
 *   @prop {object} snapshot  { artistId, artistName, postTables }
 * @returns {Promise<{ ok: true, artistName, postTables, posts, runLog }>}
 */
async function syncArtistSnapshot({ serviceAccountJsonPath, spreadsheetId, snapshot }) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('sheets-writer: snapshot is required');
  }
  if (!snapshot.artistId || !snapshot.artistName) {
    throw new Error('sheets-writer: snapshot.artistId and artistName are required');
  }
  const tables = (Array.isArray(snapshot.postTables) ? snapshot.postTables : []).filter((t) => t && Array.isArray(t.posts) && t.posts.length);
  const posts = tables.reduce((s, t) => s + t.posts.length, 0);
  const sheets = await _client(serviceAccountJsonPath);
  await _ensureArtistPostsView(sheets, spreadsheetId, snapshot.artistName, tables);
  const tsUtc = new Date().toISOString();
  await _appendRunLog(sheets, spreadsheetId, [[
    tsUtc, snapshot.artistName, 'posts view', true,
    tables.length ? `${tables.length} account tables, ${posts} posts` : 'no posts stored; the tab was left as it was',
    snapshot.artistId,
  ]]);
  return { ok: true, artistName: snapshot.artistName, postTables: tables.length, posts, runLog: { tsUtc } };
}

module.exports = {
  testConnection,
  syncMirror,
  syncArtistSnapshot,
  mirrorGrid,
  mirrorGridSize,
  retiredRenamePlan,
  isRetiredTabName,
  RETIRED_TAB_NAMES,
  RETIRED_SUFFIX,
  RUN_LOG_TAB,
  RUN_LOG_HEADERS,
  runLogRowsFor,
  // Exported for unit tests; not part of the public API.
  __test: {
    _colLetter,
    _numOrBlank,
    _textCell,
    _atomicReplaceValues,
    _assertHonestTab,
    _labelRetiredTabs,
    _formatMirror,
    RUN_LOG_HEADERS,
  },
};
