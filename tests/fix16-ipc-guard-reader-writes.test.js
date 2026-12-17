'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// fix16 ipc-guard (break-it sweep roles-welcome-r2-1, high): on a confirmed
// reader Mac the main process must refuse EVERY write to a travelling table
// (edition-tables TRAVEL_ARTIST / TRAVEL_ORG), not only the 7 owner-tool
// channels. Before the fix POST_GROUPS / RELEASE_WINDOWS / ATTRIBUTION /
// ACCOUNTS.ADD / SETUP.IMPORT were all accepted on a reader, and the next
// edition silently wiped (or orphaned) what they wrote.
//
//   1. the guarded list (ipc-handlers TRAVEL_WRITE_CHANNELS) names real
//      channels and real travelling tables;
//   2. as a reader, every listed channel answers E_READER_READ_ONLY, writes
//      nothing and opens no dialog;
//   3. a writer / solo Mac is unaffected (control: the same call writes);
//   4. coverage: any handler that loads a module writing a travelling table
//      (derived from edition-tables, so a new table or channel is covered) is
//      either guarded or named below as reader-local with a reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-ipc-guard-'));
const setupFile = path.join(TEST_BASE, 'setup.json');
const reg = new Map();
let dialogsOpened = 0;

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
  dialog: {
    showOpenDialog: async () => { dialogsOpened++; return { canceled: false, filePaths: [setupFile] }; },
    showSaveDialog: async () => { dialogsOpened++; return { canceled: true }; },
  },
  contextBridge: { exposeInMainWorld() {} },
  ipcRenderer: { invoke() {}, on() {} },
  powerSaveBlocker: null,
});

// The collection paths never reach a real browser here; the stubs record calls.
const runnerCalls = [];
stub('./scraper-runner', {
  runScraper: async (a, p) => { runnerCalls.push(['runScraper', a, p]); return { success: true }; },
  runAllScrapers: async (a) => { runnerCalls.push(['runAll', a]); return { success: true }; },
  makeWindowEmitter: () => () => {},
  withSharedSession: async (_k, fn) => fn(),
  cancelAllScrapes() {}, cancelScrapesForAccount() {},
});
stub('../src/scrapers/post-refresh', { refreshPost: async () => { runnerCalls.push(['refreshPost']); return {}; } });
// The capture window never opens here; the stub records whether it was asked to.
const captureCalls = [];
stub('./capture/capture-host', {
  openCapture: (a, p) => { captureCalls.push(['open', a, p]); return { ok: true }; },
  importCurrentRun: async () => { captureCalls.push(['import']); return { ok: true }; },
  closeCapture: () => ({ ok: true }),
  getCaptureStatus: () => null,
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
const { TRAVEL_ARTIST, TRAVEL_ORG } = require('../electron/v2/sync/edition-tables');
H.registerIpcHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const TRAVEL = new Set([...TRAVEL_ARTIST, ...TRAVEL_ORG]);
const ROLE_FILE = path.join(TEST_BASE, 'edition-last-role.json');
const EV = { senderFrame: { url: new URL('file://' + path.join(ROOT, 'renderer', 'index.html')).href, isMainFrame: true }, sender: {} };
const A = '11111111-1111-4111-8111-111111111111';

const { upsertAccount } = require('../electron/v2/write-models/accounts');
upsertAccount({ id: A, name: 'Elias Thorne' });
const db = getDb();
const now = new Date().toISOString();
for (let i = 1; i <= 3; i++) {
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at) VALUES (?, 'tiktok', 'tiktok', ?, ?, ?)`).run(A, 'p' + i, 'ck' + i, now);
}
const pids = db.prepare('SELECT id FROM posts ORDER BY id').all().map((r) => r.id);
db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at) VALUES ('rel1', ?, 'Song', 'song', ?, ?)`).run(A, now, now);
fs.writeFileSync(setupFile, JSON.stringify({ schema: 'fanmetrics-setup-profile', version: 1, accounts: [{ _sourceId: 'x', name: 'Local Imported Artist', platforms: {} }], settings: {} }));

// Plausible arguments, so a missing guard would actually reach the write.
const ARGS = {
  [CHANNELS.ACCOUNTS.ADD]: [{ name: 'Reader Added', platforms: {} }],
  [CHANNELS.ACCOUNTS.UPDATE]: [{ id: A, name: 'Renamed', platforms: {} }],
  [CHANNELS.ACCOUNTS.REMOVE]: [A],
  [CHANNELS.ACCOUNTS.DELETE_PLATFORM]: [A, 'tiktok'],
  [CHANNELS.POST_GROUPS.CREATE]: [A, { postIds: [pids[0], pids[1]] }],
  [CHANNELS.POST_GROUPS.SPLIT]: [A, { postId: pids[2] }],
  [CHANNELS.POST_GROUPS.UNDO]: [A, { postIds: [pids[0]] }],
  [CHANNELS.POST_GROUPS.RESTORE]: [A, { postIds: [pids[0]], undoneAt: '2026-09-01T00:00:00.000Z' }],
  [CHANNELS.RELEASE_WINDOWS.SET]: [A, { releaseRef: 'rel1', startDay: '2026-09-01', endDay: '2026-09-20' }],
  [CHANNELS.RELEASE_WINDOWS.CLEAR]: [A, 'rel1'],
  [CHANNELS.HIDDEN_SPANS.HIDE]: [A, { platformKey: 'tiktok', fromDay: '2026-09-01', toDay: '2026-09-02' }],
  [CHANNELS.HIDDEN_SPANS.SHOW]: [A, 1],
  [CHANNELS.ATTRIBUTION.SCAN]: [A, { releaseId: 'rel1' }],
  [CHANNELS.ATTRIBUTION.LINK]: [A, { postId: pids[0], releaseId: 'rel1' }],
  [CHANNELS.ATTRIBUTION.UNDO]: [A, 1],
  [CHANNELS.MILESTONES.CREATE]: [A, { title: 'x', date: '2026-09-01' }],
  [CHANNELS.MILESTONES.DELETE]: [A, 1],
  [CHANNELS.PERSONAS.CREATE]: [A, { name: 'Alias' }],
  [CHANNELS.V2.PLAYLISTING_ADD_PITCH]: [{ accountId: A, platformKey: 'groover', status: 'pending', trackTitle: 't', playlistName: 'p', curatorName: 'c', datePitched: '2026-09-01' }],
  [CHANNELS.V2.RELEASE_GROUP_CREATE]: [A, { title: 'EP', memberIds: ['rel1'] }],
  [CHANNELS.V2.COVER_REJECT]: [A, 'rel1'],
  [CHANNELS.V2.COVER_APPLY_SUGGESTED]: [A, 'rel1'],
  [CHANNELS.V2.FIXES_DELETE_RELEASES]: [{ accountId: A, releaseIds: ['rel1'] }],
  [CHANNELS.SCRAPE.REFRESH]: [A, 'tiktok'],
  [CHANNELS.SCRAPE.RUN_ALL]: [A],
  [CHANNELS.V2.POST_DETAIL_REFRESH]: [A, pids[0]],
  [CHANNELS.CAPTURE.OPEN]: [A, 'spotify'],
  [CHANNELS.CAPTURE.IMPORT]: [{ runId: 'r1' }],
  [CHANNELS.CAPTURE.HELD_SAVE]: [{ accountId: A, platform: 'spotify' }],
  [CHANNELS.CAPTURE.HELD_DISCARD]: [{ accountId: A, platform: 'spotify' }],
};

const counts = () => Object.fromEntries([...TRAVEL].map((t) => {
  try { return [t, db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n]; } catch (_) { return [t, null]; }
}));
const call = async (ch) => {
  try { return await reg.get(ch)(EV, ...(ARGS[ch] || [])); } catch (err) { return { thrown: err.message }; }
};
const accountsJson = () => {
  try { return fs.readFileSync(path.join(TEST_BASE, 'accounts.json'), 'utf8'); } catch (_) { return null; }
};

test('the guarded list names registered channels and real travelling tables', () => {
  const entries = Object.entries(H.TRAVEL_WRITE_CHANNELS);
  assert.ok(entries.length >= 40, `expected the full write surface, got ${entries.length}`);
  for (const [ch, tables] of entries) {
    assert.ok(reg.has(ch), `${ch} is a registered handler`);
    assert.ok(Array.isArray(tables) && tables.length, `${ch} names its tables`);
    for (const t of tables) assert.ok(TRAVEL.has(t), `${ch}: ${t} is a travelling table`);
  }
});

test('as a reader, every travelling-table write channel refuses with E_READER_READ_ONLY and writes nothing', async () => {
  fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'reader', at: now }));
  const before = counts();
  const rosterBefore = accountsJson();
  dialogsOpened = 0;
  for (const ch of Object.keys(H.TRAVEL_WRITE_CHANNELS)) {
    const r = await call(ch);
    assert.equal(r && r.code, 'E_READER_READ_ONLY', `${ch} → ${JSON.stringify(r).slice(0, 160)}`);
    assert.equal(r.ok, false);
  }
  assert.deepEqual(counts(), before, 'no travelling table changed');
  assert.equal(accountsJson(), rosterBefore, 'accounts.json untouched');
  assert.equal(dialogsOpened, 0, 'no file dialog opened on a reader');
  fs.rmSync(ROLE_FILE, { force: true });
});

test('control: with no reader role the same calls still write (solo / writer Mac unchanged)', async () => {
  fs.rmSync(ROLE_FILE, { force: true });
  const r = await call(CHANNELS.POST_GROUPS.CREATE);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(db.prepare('SELECT COUNT(*) n FROM post_group_overrides').get().n > 0);
  const link = await call(CHANNELS.ATTRIBUTION.LINK);
  assert.equal(link.ok, true, JSON.stringify(link));
});

// Handlers the scan sees reaching a travelling-table writer that are allowed on
// a reader, each with the reason.
const READER_LOCAL = {
  // Readers keep acknowledged_at (edition-tables READER_LOCAL_COLUMNS). The ack
  // also sets pitch_status_events.seen and fills pitch_submissions.date_resolved,
  // which the next edition replaces, so the bell can re-light after an update
  // (sync-apply owns READER_LOCAL_COLUMNS). Dismissing a callout must still work.
  [CHANNELS.V2.NOTIFICATIONS_ACK]: 'acknowledged_at is reader-local; seen/date_resolved revert at the next edition (sync-apply)',
  [CHANNELS.V2.NOTIFICATIONS_ACK_ALL]: 'acknowledged_at is reader-local; seen/date_resolved revert at the next edition (sync-apply)',
  [CHANNELS.V2.TOOLS_LIST_CORRECTIONS]: 'read-only list',
  [CHANNELS.RELEASE_WINDOWS.LIST]: 'read-only',
  [CHANNELS.RELEASE_WINDOWS.GET]: 'read-only',
  [CHANNELS.HIDDEN_SPANS.LIST]: 'read-only',
  [CHANNELS.V2.NOTIFICATIONS_LIST]: 'read-only',
  [CHANNELS.V2.NOTIFICATIONS_LOAD_CALLOUTS]: 'read-only',
  [CHANNELS.SCRAPE.CANCEL_ACCOUNT]: 'only stops a run; collection is refused on a reader already',
  [CHANNELS.CSV_IMPORT.PICK_AND_PREVIEW]: 'preview only; the write is CSV_IMPORT.COMMIT',
  [CHANNELS.CSV_IMPORT.PREVIEW_PATH]: 'preview only; the write is CSV_IMPORT.COMMIT',
  [CHANNELS.CAPTURE.CLOSE]: 'closes the capture window',
  [CHANNELS.CAPTURE.STATUS_GET]: 'read-only status',
  [CHANNELS.CAPTURE.HELD_LIST]: 'read-only list of local held-run files',
  [CHANNELS.V2.IMPORT_BOOTSTRAP_STATUS]: 'read-only status',
  [CHANNELS.V2.POST_DETAIL_LOAD]: 'reads the post\'s group overrides only',
};

// Writes the module-level scan cannot see, because they go through accounts.json,
// a file swap or a dynamic table name. Named here so the scan knows them.
const INDIRECT_WRITE_CALLS = [
  /\bstore\.(?:addAccount|updateAccount|removeAccount|saveAccounts)\b/,
  /\bsetupProfile\.applyBundle\(/,
  /\bworkspaceTransfer\.importWorkspace\(/,
  /_artistTools\(\)\.(?:mergeArtists|moveAccount|undoArtistTool)\(/,
  // 1.8.4: "Run sweep now" runs the scheduled sweep through electron/main.js,
  // which the scan does not follow.
  /require\('\.\/main'\)\.requestSweepNow\(/,
];

// The channels the break-it sweep and its critic named. A floor: emptying or
// trimming TRAVEL_WRITE_CHANNELS fails here, on an assertion.
const FLOOR = [
  'ACCOUNTS.ADD', 'ACCOUNTS.UPDATE', 'ACCOUNTS.REMOVE', 'ACCOUNTS.DELETE_PLATFORM', 'SETUP.IMPORT',
  'WORKSPACE_TRANSFER.IMPORT', 'CSV_IMPORT.COMMIT', 'CAPTURE.IMPORT', 'POST_GROUPS.CREATE', 'POST_GROUPS.SPLIT',
  'POST_GROUPS.UNDO', 'POST_GROUPS.RESTORE', 'ATTRIBUTION.SCAN', 'ATTRIBUTION.LINK', 'ATTRIBUTION.UNDO', 'RELEASE_WINDOWS.SET',
  'RELEASE_WINDOWS.CLEAR', 'HIDDEN_SPANS.HIDE', 'HIDDEN_SPANS.SHOW', 'MILESTONES.CREATE', 'MILESTONES.DELETE',
  'PERSONAS.CREATE', 'V2.RELEASE_GROUP_CREATE', 'V2.PLAYLISTING_ADD_PITCH', 'V2.FIXES_DELETE_RELEASES',
  'V2.TOOLS_MERGE_ARTISTS', 'V2.TOOLS_MOVE_ACCOUNT', 'SCRAPE.REFRESH', 'SCRAPE.RUN_ALL', 'V2.POST_DETAIL_REFRESH',
  'CAPTURE.OPEN',
];
const chOf = (dotted) => dotted.split('.').reduce((o, k) => (o ? o[k] : undefined), CHANNELS);

test('floor: every channel the sweep named is in TRAVEL_WRITE_CHANNELS', () => {
  for (const name of FLOOR) {
    const ch = chOf(name);
    assert.equal(typeof ch, 'string', `${name} is a channel`);
    assert.ok(Object.prototype.hasOwnProperty.call(H.TRAVEL_WRITE_CHANNELS, ch), `${name} must be reader-guarded`);
  }
});

// The module graph under electron/, followed two requires deep from a handler.
// Infrastructure that touches every table (schema/migrations, the stores, the
// read models, main and this file itself) is not followed: a handler reaching
// those is not thereby a writer. Store writes are INDIRECT_WRITE_CALLS above.
const WRITE_RE = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+["`]?(\w+)/gi;
const NOT_FOLLOWED = [/[\\/]electron[\\/]v2[\\/]db[\\/]/, /[\\/]electron[\\/]main\.js$/, /[\\/]electron[\\/]ipc-handlers\.js$/,
  /[\\/]electron[\\/]store\.js$/, /[\\/]electron[\\/]store[\\/]/, /[\\/]electron[\\/]v2[\\/]read-models[\\/]/, /[\\/]electron[\\/]status-service\.js$/];
const resolveFrom = (dir, spec) => { try { return require.resolve(path.resolve(dir, spec)); } catch (_) { return null; } };
const relRequires = (text, dir) => [...text.matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)].map((m) => resolveFrom(dir, m[1])).filter(Boolean);
const _memo = new Map();
function reachesTravelWrite(file, depth) {
  if (NOT_FOLLOWED.some((r) => r.test(file))) return false;
  const key = `${file}@${depth}`;
  if (_memo.has(key)) return _memo.get(key);
  _memo.set(key, false);
  const text = fs.readFileSync(file, 'utf8');
  let m; let hit = false;
  const re = new RegExp(WRITE_RE.source, 'gi');
  while ((m = re.exec(text))) if (TRAVEL.has(m[1])) { hit = true; break; }
  if (!hit && depth > 0) hit = relRequires(text, path.dirname(file)).some((dep) => reachesTravelWrite(dep, depth - 1));
  _memo.set(key, hit);
  return hit;
}

const HANDLER_FILES = ['electron/ipc-handlers.js', 'electron/connections/ipc-handlers.js', 'electron/team/ipc-handlers.js'];
function scanHandlers() {
  const out = [];
  for (const rel of HANDLER_FILES) {
    const file = path.join(ROOT, rel);
    const src = fs.readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    // `const x = require('./y')` / `const { a, b } = require('./y')` anywhere in the file.
    const bound = new Map();
    for (const m of src.matchAll(/\bconst\s+(\{[^}]*\}|\w+)\s*=\s*require\('(\.{1,2}\/[^']+)'\)/g)) {
      const f = resolveFrom(dir, m[2]);
      if (!f) continue;
      const ids = m[1].startsWith('{') ? m[1].slice(1, -1).split(',').map((x) => x.split(':').pop().trim()).filter(Boolean) : [m[1]];
      for (const id of ids) bound.set(id, f);
    }
    for (const part of src.split(/ipcMain\.handle\(\s*/).slice(1)) {
      const m = /^(CHANNELS\.[\w.]+)/.exec(part);
      if (!m) continue;
      const ch = chOf(m[1].slice('CHANNELS.'.length));
      if (typeof ch !== 'string') continue;
      const body = part.split(/\n(?: {2})?\S/)[0];
      const files = new Set(relRequires(body, dir));
      for (const [id, f] of bound) if (new RegExp(`\\b${id}\\s*[.(]`).test(body)) files.add(f);
      // Helpers defined in this file and called from the body (one level).
      for (const h of new Set([...body.matchAll(/\b(_\w+)\s*\(/g)].map((x) => x[1]))) {
        const d = new RegExp(`(?:^|\\n)([ \\t]*)(?:async\\s+)?(?:function\\s+${h}\\s*\\(|const\\s+${h}\\s*=)`).exec(src);
        if (!d) continue;
        // The definition runs to the closing brace at its own indentation
        // (a one-line arrow ends at its line).
        const start = d.index + (d[0].startsWith('\n') ? 1 : 0);
        const firstLine = src.slice(start, src.indexOf('\n', start));
        const end = /[{(]\s*$/.test(firstLine) ? src.indexOf(`\n${d[1]}}`, start) : src.indexOf('\n', start);
        for (const f of relRequires(src.slice(start, end < 0 ? undefined : end), dir)) files.add(f);
      }
      const writes = [...files].some((f) => reachesTravelWrite(f, 2)) || INDIRECT_WRITE_CALLS.some((re) => re.test(body));
      out.push({ rel, ch, body, writes });
    }
  }
  return out;
}

test('coverage: every handler that reaches a travelling-table writer is guarded or named reader-local', () => {
  const handlers = scanHandlers();
  const writing = handlers.filter((h) => h.writes);
  assert.ok(handlers.filter((h) => h.rel !== HANDLER_FILES[0]).length >= 20, 'the connections and team handlers were scanned');
  // The scan must see the whole known write surface, or it is blind somewhere.
  const seen = new Set(writing.map((h) => h.ch));
  const blind = Object.keys(H.TRAVEL_WRITE_CHANNELS).filter((ch) => !seen.has(ch));
  assert.deepEqual(blind, [], 'the scan cannot see these known writers; teach it (INDIRECT_WRITE_CALLS) rather than dropping them');
  const unguarded = writing.filter((h) => !H.TRAVEL_WRITE_CHANNELS[h.ch] && !READER_LOCAL[h.ch]).map((h) => `${h.rel}: ${h.ch}`);
  assert.deepEqual(unguarded, [], 'add these to TRAVEL_WRITE_CHANNELS (and guard them) or to READER_LOCAL with a reason');
});

test('the list and the guards cannot drift: guarded ⇔ listed, and each refusal names its own channel', () => {
  const handlers = scanHandlers().filter((h) => h.rel === HANDLER_FILES[0]);
  const listed = new Set(Object.keys(H.TRAVEL_WRITE_CHANNELS));
  for (const h of handlers) {
    const guarded = /_ownerToolReaderRefusal\(\)/.test(h.body) || /\{[^}]*\b(?:write|guard): true/.test(h.body);
    const previewOnly = /\bguard: true\b/.test(h.body) && !/\bwrite: true\b/.test(h.body);
    if (listed.has(h.ch)) assert.ok(guarded, `${h.ch} is listed but its handler does not call the guard`);
    else if (guarded) assert.ok(previewOnly, `${h.ch} calls the guard but is not in TRAVEL_WRITE_CHANNELS`);
    const named = [...h.body.matchAll(/(?:_readerRefusalFor\(|\bchannel: )(CHANNELS\.[\w.]+)/g)].map((m) => chOf(m[1].slice('CHANNELS.'.length)));
    for (const c of named) assert.equal(c, h.ch, `${h.ch} words its refusal as another channel`);
    if (listed.has(h.ch)) assert.ok(named.length > 0, `${h.ch} returns the bare refusal; word it with _readerRefusalFor`);
  }
});

test('collection on a reader: refresh, run-all and post refresh refuse before any runner starts', async () => {
  fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'reader', at: now }));
  runnerCalls.length = 0;
  const r1 = await call(CHANNELS.SCRAPE.REFRESH);
  const r2 = await call(CHANNELS.SCRAPE.RUN_ALL);
  const r3 = await call(CHANNELS.V2.POST_DETAIL_REFRESH);
  for (const r of [r1, r2]) {
    assert.equal(r.code, 'E_READER_READ_ONLY');
    assert.equal(r.success, false, 'the scrape callers read { success }');
    assert.match(r.error, /Collecting happens on the writer Mac/);
  }
  assert.equal(r3.code, 'E_READER_READ_ONLY');
  assert.deepEqual(runnerCalls, [], 'no scraper ran');
  fs.rmSync(ROLE_FILE, { force: true });
  // Control: a writer / solo Mac still reaches the runner.
  const ok = await call(CHANNELS.SCRAPE.REFRESH);
  assert.equal(ok.success, true, JSON.stringify(ok));
  assert.deepEqual(runnerCalls, [['runScraper', A, 'tiktok']]);
});

test('refusals use the action\'s own words; an unworded channel keeps the generic sentence', () => {
  const base = { ok: false, code: 'E_READER_READ_ONLY', error: 'generic' };
  assert.match(H._readerRefusalFor(CHANNELS.POST_GROUPS.CREATE, base).error, /Posts are grouped on the writer Mac\.$/);
  assert.match(H._readerRefusalFor(CHANNELS.POST_GROUPS.RESTORE, base).error, /Posts are grouped on the writer Mac\.$/);
  assert.match(H._readerRefusalFor(CHANNELS.SETUP.IMPORT, base).error, /Imports happen on the writer Mac\.$/);
  assert.match(H._readerRefusalFor(CHANNELS.CAPTURE.OPEN, base).error, /Captures are made on the writer Mac\.$/);
  assert.equal(H._readerRefusalFor(CHANNELS.V2.TOOLS_PREVIEW_MERGE, base), base);
  assert.equal(H._readerRefusalFor(CHANNELS.POST_GROUPS.CREATE, null), null);
});

// Critic excellence: the wording is a contract. Every guarded channel says what
// moved to the writer Mac in its own sentence, not the generic one.
test('every guarded channel has its own refusal sentence', () => {
  const base = { ok: false, code: 'E_READER_READ_ONLY', error: 'generic' };
  const unworded = Object.keys(H.TRAVEL_WRITE_CHANNELS).filter((ch) => H._readerRefusalFor(ch, base) === base);
  assert.deepEqual(unworded, [], 'add these to _READER_REFUSAL_SAYS');
  for (const ch of Object.keys(H.TRAVEL_WRITE_CHANNELS)) {
    assert.match(H._readerRefusalFor(ch, base).error, /on the writer Mac\.$/, ch);
  }
});

// Round-2 critic R2-1: the capture window's own panel imports through
// capture-host PANEL.IMPORT (ipcMain.on), past the guarded CAPTURE.IMPORT. A
// reader therefore never gets the window.
test('as a reader, the capture window does not open (its panel would import)', async () => {
  fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'reader', at: now }));
  captureCalls.length = 0;
  const r = await call(CHANNELS.CAPTURE.OPEN);
  assert.equal(r.code, 'E_READER_READ_ONLY', JSON.stringify(r));
  assert.match(r.error, /Captures are made on the writer Mac\./);
  const i = await call(CHANNELS.CAPTURE.IMPORT);
  assert.equal(i.code, 'E_READER_READ_ONLY');
  assert.deepEqual(captureCalls, [], 'openCapture / importCurrentRun never called');
  fs.rmSync(ROLE_FILE, { force: true });
  const ok = await call(CHANNELS.CAPTURE.OPEN);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(captureCalls, [['open', A, 'spotify']], 'a writer / solo Mac still opens it');
});

// PLAN-TEAM-SYNC: with the team capture lock live (flags + a lease manager), a
// reader Mac may open a for-Artists STREAMING capture: it runs under a server
// lease only a streaming-capturer role can take. Pitching captures and
// CAPTURE.IMPORT (pending the owner's decision) keep the reader refusal.
test('as a reader with the team capture lock live, streaming and pitching captures open (owner 2026-10-19); CAPTURE.IMPORT stays refused without a run', async () => {
  const tc = require('../electron/capture/team-capture');
  fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'reader', at: now }));
  captureCalls.length = 0;
  try {
    tc.configureTeamCapture({ enabled: true, lease: { status: () => ({}), current: () => null } });
    const ok = await call(CHANNELS.CAPTURE.OPEN);
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.deepEqual(captureCalls, [['open', A, 'spotify']]);
    // Pitches are TEAM work: a pitching portal capture opens too (it holds the
    // one 'pitches' lease in capture-host).
    const pitch = await reg.get(CHANNELS.CAPTURE.OPEN)(EV, A, 'groover');
    assert.equal(pitch.ok, true, JSON.stringify(pitch));
    assert.deepEqual(captureCalls[1], ['open', A, 'groover']);
    const i = await call(CHANNELS.CAPTURE.IMPORT);
    assert.equal(i.code, 'E_READER_READ_ONLY');
    assert.equal(H._captureOpenReaderAllowed('spotify'), true);
    assert.equal(H._captureOpenReaderAllowed('groover'), true);
    assert.equal(H._captureOpenReaderAllowed('instagram'), false);
    // A manual pitch passes the reader guard but must hold the 'pitches' lease:
    // this stub manager cannot acquire, so nothing is written (offline refusal).
    assert.equal(H._pitchWriteLeased(), true);
    const add = await reg.get(CHANNELS.V2.PLAYLISTING_ADD_PITCH)(EV, { accountId: A, platformKey: 'groover', trackTitle: 'T' });
    assert.equal(add.code, 'E_LEASE_OFFLINE', JSON.stringify(add));
    // No lease manager connected (signed out): refused again.
    tc.configureTeamCapture({ lease: null });
    const off = await call(CHANNELS.CAPTURE.OPEN);
    assert.equal(off.code, 'E_READER_READ_ONLY');
    assert.equal(captureCalls.length, 2);
    // Review F3: the flags are on, so the pitch write still needs the lock and is
    // refused in words (sign in), never written unleased.
    const addOff = await reg.get(CHANNELS.V2.PLAYLISTING_ADD_PITCH)(EV, { accountId: A, platformKey: 'groover', trackTitle: 'T' });
    assert.equal(addOff.code, 'E_LEASE_OFFLINE', JSON.stringify(addOff));
  } finally {
    tc._resetForTests();
    fs.rmSync(ROLE_FILE, { force: true });
  }
});

// Every other ipcMain registration under electron/**. A module whose code
// reaches a travelling-table writer must have each registration named here
// with the guarded channel that gates it, so a new side channel cannot bypass
// the reader guard unseen.
const EXTERNAL_IPC = {
  'electron/capture/capture-host.js': {
    // The panel exists only inside the capture window, which CAPTURE.OPEN refuses on a reader.
    gate: CHANNELS.CAPTURE.OPEN,
    // PLAN-TEAM-SYNC U7: the countdown overlay lives in the same window (OVERLAY.SUBMIT imports).
    channels: ['READY', 'IMPORT', 'AUTOFILL', 'CREDS_SAVE', 'AUTOFILL_SHARED', 'CREDS_ARM', 'CREDS_DISMISS', 'CREDS_FORGET', 'CLOSE', 'RESUME', 'SCREENSHOT',
      'OVERLAY.READY', 'OVERLAY.KEEP', 'OVERLAY.SUBMIT'],
  },
};
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out);
    else if (e.name.endsWith('.js')) out.push(f);
  }
  return out;
}
test('coverage: every ipcMain registration outside the handler files is gated by a guarded channel', () => {
  const found = {};
  for (const file of walk(path.join(ROOT, 'electron'))) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (HANDLER_FILES.includes(rel)) continue;
    const src = fs.readFileSync(file, 'utf8');
    const regs = [...src.matchAll(/ipcMain\.(?:handle|handleOnce|on|once)\(\s*([\w.'":-]+)/g)].map((m) => m[1]);
    if (!regs.length) continue;
    _memo.clear();
    const reaches = reachesTravelWrite(file, 2);
    if (!reaches && !EXTERNAL_IPC[rel]) continue;
    found[rel] = regs.map((r) => r.replace(/^PANEL\./, ''));
    if (rel === 'electron/capture/capture-host.js') assert.ok(reaches, 'the scan sees the capture panel reach a travelling-table writer');
  }
  assert.ok(found['electron/capture/capture-host.js'], 'the scan found the capture panel channels');
  for (const [rel, regs] of Object.entries(found)) {
    const known = EXTERNAL_IPC[rel];
    assert.ok(known, `${rel} registers IPC and reaches a travelling-table writer; gate it and name it in EXTERNAL_IPC`);
    assert.deepEqual([...regs].sort(), [...known.channels].sort(), `${rel}: a registration changed; check it is gated`);
    assert.ok(H.TRAVEL_WRITE_CHANNELS[known.gate], `${rel}: its gate ${known.gate} is reader-guarded`);
  }
});

// Critic excellence: the remembered role fails closed. The file exists only
// after the server confirmed a role, so a damaged one is "role unknown".
test('a damaged remembered-role file counts as reader; a writer heals it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-role-'));
  const file = path.join(dir, 'edition-last-role.json');
  const host = (role) => ({ status: () => ({ role }) });
  for (const [name, body] of [['corrupt', '{'], ['empty', ''], ['BOM reader', '﻿' + JSON.stringify({ role: 'reader' })], ['unknown role', '{"role":"admin"}']]) {
    fs.writeFileSync(file, body);
    assert.equal((H._ownerToolReaderRefusal(host('off'), file) || {}).code, 'E_READER_READ_ONLY', name);
    assert.equal((H._ownerToolReaderRefusal(null, file) || {}).code, 'E_READER_READ_ONLY', `${name} (no host)`);
  }
  fs.writeFileSync(file, '﻿' + JSON.stringify({ role: 'writer' }));
  assert.equal(H._ownerToolReaderRefusal(host('off'), file), null, 'a BOM-prefixed writer stays a writer');
  fs.writeFileSync(file, '{');
  assert.equal(H._ownerToolReaderRefusal(host('writer'), file), null, 'the server says writer');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).role, 'writer', 'and the file is healed');
  assert.equal(H._ownerToolReaderRefusal(host('off'), file), null);
  fs.rmSync(file, { force: true });
  assert.equal(H._ownerToolReaderRefusal(host('off'), file), null, 'no file: solo Mac unchanged');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── Coordinator follow-up 2026-10-19: owner tools under the team lock ─────────
// Owner-only tools that write service or pitch rows run under the affected
// partition's lease (catch-up first, publish after; a held lock refuses with
// the holder's name). One transaction over several partitions runs under every
// affected lease, all-or-nothing (review F4). Flag off: unchanged.
test('owner tools: a pitch delete runs under the pitches lease; a held lock names the holder and writes nothing', async () => {
  const tc = require('../electron/capture/team-capture');
  const B = '22222222-2222-4222-8222-222222222222';
  upsertAccount({ id: B, name: 'Delia' });
  const ins = db.prepare("INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status) VALUES (?, 'groover', 'C', 'L', ?, '2026-09-01', 'pending')");
  const pid = Number(ins.run(A, 'Owner tool song').lastInsertRowid);
  const pidLeft = () => db.prepare('SELECT COUNT(*) n FROM pitch_submissions WHERE id = ?').get(pid).n;
  const log = [];
  let held = true;
  const lease = {
    status: () => ({}), current: () => null,
    acquire: async (a) => { log.push(['acquire', a.service, a.accountId]); return held ? { ok: false, code: 'E_LEASE_HELD', holder: { user: 'Zoe', artist: 'Elias' } } : { ok: true, lease: { leaseId: 'L', fence: 1, artistId: a.artistId } }; },
    // Review F4: a multi-partition tool takes every affected lease, all-or-nothing.
    acquireSet: async (items) => { log.push(['acquireSet', items.map((i) => i.service)]); return held ? { ok: false, code: 'E_LEASE_HELD', service: 'pitches', holder: { user: 'Zoe', artist: 'Elias' } } : { ok: false, code: 'E_LEASE_OFFLINE' }; },
    runCommit: async (fn) => ({ ok: true, value: await fn({ leaseId: 'L', fence: 1 }) }),
    release: async () => { log.push(['release']); return { ok: true }; },
  };
  try {
    tc.configureTeamCapture({
      enabled: true, lease,
      catchUp: async (p) => { log.push(['catchUp', p]); },
      servicePublisher: { publishNow: async (p) => { log.push(['publish', p]); return { ok: true }; } },
      // §5.3b: a multi-partition owner tool shares as one bundle (never reached here: the lock is held).
      bundle: { build: async () => { throw new Error('not reached'); }, commit: async () => ({ ok: false, code: 'E_BUNDLE_STALE' }) },
    });
    const refused = await reg.get(CHANNELS.V2.FIXES_DELETE_PITCH_ROWS)(EV, { accountId: A, pitchIds: [pid] });
    assert.equal(refused.code, 'E_LEASE_HELD', JSON.stringify(refused));
    assert.match(refused.error, /Zoe is working on pitches for Elias/);
    assert.equal(pidLeft(), 1, 'nothing deleted');
    assert.deepEqual(log[0], ['acquire', 'pitches', A]);
    // Two artists' pitch partitions in one step (review F4): under both
    // artists' pitches lease; held -> refused naming the holder, nothing moved.
    log.length = 0;
    const multi = await reg.get(CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS)(EV, { fromAccountId: A, toAccountId: B, pitchIds: [pid] });
    assert.equal(multi.code, 'E_LEASE_HELD', JSON.stringify(multi));
    assert.match(multi.error, /Zoe is working on pitches for Elias/);
    assert.deepEqual(log[0], ['acquireSet', ['pitches']]);
    assert.equal(db.prepare('SELECT account_id a FROM pitch_submissions WHERE id = ?').get(pid).a, A);
    // Lock free: catch-up, delete, publish, release - in that order.
    held = false;
    log.length = 0;
    const ok = await reg.get(CHANNELS.V2.FIXES_DELETE_PITCH_ROWS)(EV, { accountId: A, pitchIds: [pid] });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.shared, true);
    assert.equal(pidLeft(), 0);
    assert.deepEqual(log.map((x) => x[0]), ['acquire', 'catchUp', 'publish', 'release']);
    assert.equal(log[1][1], `artist:${A}:pitches`);
  } finally {
    tc._resetForTests();
  }
});

// Item 1 of the follow-up (shared-login hole): a pitch capture never opens a
// streaming portal. Every pitching platform is a separate site with its own
// login, all three under the one 'pitches' lock; no streaming capture writes
// a pitch table (sync-import's pitching branch needs kind 'pitching', which the
// contract gives only to these portals). If a pitching portal ever shares a
// streaming service's site, this fails and the capture must take both locks.
test('shared logins: every pitching portal is its own site under the pitches lock; no pitching portal shares a streaming login', () => {
  const tc = require('../electron/capture/team-capture');
  const { PLATFORMS } = require('../electron/capture/contract');
  const streamingHosts = new Set(Object.values(PLATFORMS).filter((p) => p.kind === 'streaming').map((p) => String(p.host || '').replace(/^www\./, '')));
  const pitching = Object.values(PLATFORMS).filter((p) => p.kind === 'pitching');
  assert.deepEqual(pitching.map((p) => p.key).sort(), [...tc.PITCH_PORTALS].sort());
  for (const p of pitching) {
    assert.equal(tc.leaseServiceFor(p.key), 'pitches', p.key);
    const host = String(p.host || '').replace(/^www\./, '');
    assert.ok(host && ![...streamingHosts].some((h) => h && (host === h || host.endsWith(`.${h}`) || h.endsWith(`.${host}`))), `${p.key} shares a streaming login (${host})`);
  }
  for (const p of Object.values(PLATFORMS).filter((x) => x.kind === 'streaming')) assert.equal(tc.leaseServiceFor(p.key), p.key);
});
