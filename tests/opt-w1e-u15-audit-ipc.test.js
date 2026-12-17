// 2026-09-25 optimize-16 w1e (unit 1.5) — AUDIT FIXES, the IPC half. Runs the
// REAL registered handlers (the stub-electron harness of
// tests/workspace-transfer-ipc.test.js) instead of reading handler source:
//   L1  the seven release-window / hidden-span handlers refuse a malformed
//       artist id or payload with { error, code: 'E_INVALID' } — no throw
//       across the bridge;
//   L3  an oversized board never blocks the workspace export: the database
//       exports, board.json is left out, and `boardSkipped` says why;
//   M1  the import relaunch flushes local storage FIRST and relaunches 750 ms
//       later (never in the same tick) — scheduleImportRelaunch, driven with
//       fake timers, and the IMPORT handler end to end;
//   store L3  the optional safety backup carries THIS Mac's board.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w1e-u15-audit-ipc-'));

function stub(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* ignore */ }
}

stub('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registered = new Map();
// The dialog object ipc-handlers captured at require time; tests swap its
// methods per case.
const dialog = {
  showOpenDialog: async () => ({ canceled: true }),
  showSaveDialog: async () => ({ canceled: true }),
  showMessageBox: async () => ({ response: 0 }),
};
const appCalls = [];
stub('electron', {
  ipcMain: { handle: (channel, fn) => registered.set(channel, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: {
    getPath: () => TEST_BASE,
    getVersion: () => '0.0.0',
    isPackaged: false,
    relaunch: () => appCalls.push('relaunch'),
    exit: (code) => appCalls.push(`exit:${code}`),
  },
  dialog,
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});
stub('../electron/store', {
  loadSettings: () => ({}), loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}), loadHistory: () => [], getPostsByDate: () => ({ days: {} }),
  loadPostIndex: () => ({ posts: {} }), getBasePlatform: (p) => p,
  peekCorruptWarnings: () => [], drainCorruptWarnings: () => [], acknowledgeCorruptFile: () => {},
});
stub('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});
stub('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}), getYouTubeQuotaEstimate: () => 0,
  estimateMonthlyCost: () => ({}), getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});
stub('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

// The workspace's own database, at the name the export requires.
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
registerIpcHandlers();
const wt = require('../electron/workspace-transfer');

const RENDERER_URL = new URL('file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/')).href;
const flushes = [];
const EVENT = {
  senderFrame: { url: RENDERER_URL, isMainFrame: true },
  sender: { session: { flushStorageData: () => flushes.push(appCalls.length) } },
};
const OK_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SPAN_ID = 'bbbbbbbb-0000-4000-8000-000000000002';

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ── L1 ──────────────────────────────────────────────────────────────────────

test('L1: every release-window / hidden-span handler refuses a malformed artist id with { error, code: E_INVALID }, never a throw', async () => {
  const calls = [
    ['RELEASE_WINDOWS', 'LIST', []],
    ['RELEASE_WINDOWS', 'GET', ['rel-1']],
    ['RELEASE_WINDOWS', 'SET', [{ releaseRef: 'rel-1', startDay: '2026-05-08', endDay: '2026-06-04' }]],
    ['RELEASE_WINDOWS', 'CLEAR', ['rel-1']],
    ['HIDDEN_SPANS', 'LIST', []],
    ['HIDDEN_SPANS', 'HIDE', [{ platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20' }]],
    ['HIDDEN_SPANS', 'SHOW', [SPAN_ID]],
  ];
  for (const [ns, name, rest] of calls) {
    const handler = registered.get(CHANNELS[ns][name]);
    assert.equal(typeof handler, 'function', `${ns}.${name} registered`);
    for (const bad of ['not-a-uuid', null, 42, '../etc']) {
      let res;
      await assert.doesNotReject(async () => { res = await handler(EVENT, bad, ...rest); }, `${ns}.${name}(${JSON.stringify(bad)}) must not throw`);
      assert.deepEqual(res, { error: 'Invalid account ID', code: 'E_INVALID' }, `${ns}.${name}(${JSON.stringify(bad)})`);
    }
  }
});

test('L1: a malformed payload on a good artist id is E_INVALID too; a foreign sender still throws', async () => {
  const set = registered.get(CHANNELS.RELEASE_WINDOWS.SET);
  const r1 = await set(EVENT, OK_ID, { releaseRef: 'rel-1', startDay: '2026-06-04', endDay: '2026-05-08' });
  assert.equal(r1.code, 'E_INVALID');
  assert.match(r1.error, /before the first day/);
  const hide = registered.get(CHANNELS.HIDDEN_SPANS.HIDE);
  const r2 = await hide(EVENT, OK_ID, { platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', reason: 'x' });
  assert.equal(r2.code, 'E_INVALID', 'the renderer can never set a reason');
  const show = registered.get(CHANNELS.HIDDEN_SPANS.SHOW);
  assert.equal((await show(EVENT, OK_ID, 'nope')).code, 'E_INVALID');
  const get = registered.get(CHANNELS.RELEASE_WINDOWS.GET);
  assert.equal((await get(EVENT, OK_ID, 'has space')).code, 'E_INVALID');
  const foreign = { senderFrame: { url: 'https://example.com/', isMainFrame: true }, sender: {} };
  assert.throws(() => registered.get(CHANNELS.RELEASE_WINDOWS.LIST)(foreign, OK_ID));
});

// ── L3 ──────────────────────────────────────────────────────────────────────

test('L3: an oversized board never blocks the export — the database exports, board.json is left out, boardSkipped says why', async () => {
  const out = path.join(TEST_BASE, 'export-big.zip');
  let asked = 0;
  dialog.showSaveDialog = async () => { asked += 1; return { canceled: false, filePath: out }; };
  try {
    const exp = registered.get(CHANNELS.WORKSPACE_TRANSFER.EXPORT);
    const res = await exp(EVENT, { board: { storage: { 'today.boards.v1': 'x'.repeat(600 * 1024) } } });
    assert.equal(asked, 1, 'the save dialog still opens');
    assert.equal(res.ok, true);
    assert.match(res.boardSkipped, /too large/);
    assert.ok(fs.existsSync(out));
    const { entries } = wt.inspectBundle(out);
    assert.ok(entries.some((e) => e.name === 'fanmetrics.sqlite'), 'the database is in the bundle');
    assert.ok(!entries.some((e) => e.name === 'board.json'), 'no board.json');
    assert.equal(res.manifest.ownerObjects.board, null);

    // a readable board rides along and nothing is skipped
    const ok = await exp(EVENT, { board: { storage: { 'today.pins.v1': '{"v":1,"pins":[]}' } } });
    assert.equal(ok.ok, true);
    assert.equal(ok.boardSkipped, null);
    assert.ok(wt.inspectBundle(out).entries.some((e) => e.name === 'board.json'));

    // an unreadable board (not an object) is skipped the same way
    const odd = await exp(EVENT, { board: [1, 2] });
    assert.equal(odd.ok, true);
    assert.match(odd.boardSkipped, /could not be read/);
  } finally {
    dialog.showSaveDialog = async () => ({ canceled: true });
  }
});

// ── M1 ──────────────────────────────────────────────────────────────────────

function fakeTimers() {
  const pending = [];
  let clock = 0;
  const setTimer = (fn, ms) => { pending.push({ at: clock + ms, fn }); };
  const advance = (ms) => {
    const until = clock + ms;
    for (;;) {
      pending.sort((a, b) => a.at - b.at);
      const next = pending[0];
      if (!next || next.at > until) break;
      pending.shift();
      clock = next.at;
      next.fn();
    }
    clock = until;
  };
  return { setTimer, advance, now: () => clock, pending };
}

test('M1: scheduleImportRelaunch flushes at 3000 ms and relaunches 750 ms later — never in the same tick', () => {
  const t = fakeTimers();
  const log = [];
  const r = wt.scheduleImportRelaunch({
    setTimer: t.setTimer,
    flush: () => log.push(['flush', t.now()]),
    relaunch: () => log.push(['relaunch', t.now()]),
  });
  assert.deepEqual(r, { flushAt: 3000, exitAt: 3750 });
  t.advance(2999);
  assert.deepEqual(log, [], 'nothing before 3 s: the renderer is still writing the board');
  t.advance(1);
  assert.deepEqual(log, [['flush', 3000]], 'the flush runs alone');
  t.advance(749);
  assert.deepEqual(log, [['flush', 3000]], 'the relaunch waits for the flush to land');
  t.advance(1);
  assert.deepEqual(log, [['flush', 3000], ['relaunch', 3750]]);
  assert.equal(wt.RELAUNCH_FLUSH_DELAY_MS, 3000);
  assert.equal(wt.RELAUNCH_EXIT_DELAY_MS, 750);
});

test('M1: a flush that throws is reported and the app still relaunches; a missing flush is fine', () => {
  const t = fakeTimers();
  const errors = [];
  let relaunched = 0;
  wt.scheduleImportRelaunch({
    setTimer: t.setTimer,
    flush: () => { throw new Error('storage gone'); },
    relaunch: () => { relaunched += 1; },
    onError: (stage, err) => errors.push([stage, err.message]),
  });
  t.advance(3750);
  assert.deepEqual(errors, [['flush', 'storage gone']]);
  assert.equal(relaunched, 1);
  const t2 = fakeTimers();
  let r2 = 0;
  wt.scheduleImportRelaunch({ setTimer: t2.setTimer, relaunch: () => { r2 += 1; } });
  t2.advance(3750);
  assert.equal(r2, 1);
  assert.throws(() => wt.scheduleImportRelaunch({ flush() {} }), /relaunch is required/);
});

test('M1 + store L3, end to end: IMPORT keeps this Mac’s board in the safety backup, hands back the bundle’s board, then flushes before it relaunches', async (t) => {
  // A bundle from "another Mac" with its own board.
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'u15-audit-src-'));
  const zip = path.join(src, 'other-mac.zip');
  const backup = path.join(src, 'backup.zip');
  fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('SQLite format 3\0placeholder'));
  wt.exportWorkspace(src, zip, { board: { storage: { 'today.layout.v2': '{"other":true}' } } });

  const answers = [{ response: 1 } /* Replace workspace */, { response: 2 } /* Create safety backup */];
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [zip] });
  dialog.showMessageBox = async () => answers.shift() || { response: 0 };
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: backup });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const imp = registered.get(CHANNELS.WORKSPACE_TRANSFER.IMPORT);
    const mine = { storage: { 'today.pins.v1': '{"v":1,"pins":[{"id":"mine"}]}', 'not.a.board.key': 'x' } };
    const res = await imp(EVENT, { board: mine });
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(res.board.storage, { 'today.layout.v2': '{"other":true}' }, 'the bundle’s board comes back');

    // store L3: the safety backup carries THIS Mac's board (allow-listed keys only)
    const bk = wt.inspectBundle(backup);
    const bb = JSON.parse(bk.entries.find((e) => e.name === 'board.json').data.toString('utf8'));
    assert.deepEqual(bb.storage, { 'today.pins.v1': '{"v":1,"pins":[{"id":"mine"}]}' });
    assert.match(bk.manifest.ownerObjects.board, /board\.json/);

    // M1: nothing yet; flush at 3000 ms, relaunch + exit at 3750 ms
    assert.deepEqual([flushes.length, appCalls.length], [0, 0]);
    t.mock.timers.tick(3000);
    assert.deepEqual(flushes, [0], 'flushed while no relaunch had happened');
    assert.deepEqual(appCalls, []);
    t.mock.timers.tick(749);
    assert.deepEqual(appCalls, []);
    t.mock.timers.tick(1);
    assert.deepEqual(appCalls, ['relaunch', 'exit:0']);
  } finally {
    t.mock.timers.reset();
    dialog.showOpenDialog = async () => ({ canceled: true });
    dialog.showMessageBox = async () => ({ response: 0 });
    dialog.showSaveDialog = async () => ({ canceled: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
});
