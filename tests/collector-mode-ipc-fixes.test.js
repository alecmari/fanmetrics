'use strict';
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// 1.8.4 collector mode — IPC-side fixes for the verifier's defects (2026-11-20).
//   2  the remembered edition role is re-stamped while the server keeps
//      confirming it, and the live role is noted for the collector gate;
//  R6  (round 2) only a real server answer (heartbeat lastOkAt) stamps or
//      notes the role; an offline / paused / failing beat does neither;
//   5  on a collector switched on by the SETTING the manual scrape paths stay
//      refused (only the schedule and Run sweep now collect), and turning the
//      switch on needs an owner / admin / manager role in main (fails closed);
//  11  Run sweep now on a setting collector with no role file, or a reader
//      role, refuses.
//
// Harness follows tests/fix16-ipc-guard-reader-writes.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-ipc-fixes-'));
const ROLE_FILE = path.join(TEST_BASE, 'edition-last-role.json');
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
const runnerCalls = [];
stub('./scraper-runner', {
  runScraper: async (a, p) => { runnerCalls.push(['runScraper', a, p]); return { success: true }; },
  runAllScrapers: async (a) => { runnerCalls.push(['runAll', a]); return { success: true }; },
  makeWindowEmitter: () => () => {},
  withSharedSession: async (_k, fn) => fn(),
  cancelAllScrapes() {}, cancelScrapesForAccount() {},
});
stub('../src/scrapers/post-refresh', { refreshPost: async () => { runnerCalls.push(['refreshPost']); return {}; } });

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
const role = require('../electron/shared/edition-confirmed-role');
const collectionSwitch = require('../electron/collection-switch');
H.registerIpcHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const EV = { senderFrame: { url: new URL('file://' + path.join(ROOT, 'renderer', 'index.html')).href, isMainFrame: true }, sender: {} };
const call = (ch, ...args) => reg.get(ch)(EV, ...args);

async function asSettingCollector(fn) {
  const savedEnv = process.env.SA_ENABLE_COLLECTION;
  delete process.env.SA_ENABLE_COLLECTION;
  collectionSwitch._setSettingReaderForTests(() => true);
  role._resetLiveRoleForTests();
  try { await fn(); } finally {
    try { fs.unlinkSync(ROLE_FILE); } catch (_) {}
    role._resetLiveRoleForTests();
    collectionSwitch._resetForTests();
    if (savedEnv === undefined) delete process.env.SA_ENABLE_COLLECTION; else process.env.SA_ENABLE_COLLECTION = savedEnv;
  }
}

test('2: an unchanged server role re-stamps `at` from a server answer at least 6 hours newer, and notes the live role', () => {
  role._resetLiveRoleForTests();
  const file = path.join(TEST_BASE, 'role-stamp.json');
  const old = new Date(Date.now() - 12 * 86400000).toISOString();
  fs.writeFileSync(file, JSON.stringify({ role: 'writer', at: old }));
  const answeredAtMs = Date.now() - 1000;
  H._rememberConfirmedRole('writer', file, { answeredAtMs });
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(after.role, 'writer');
  assert.equal(Date.parse(after.at), answeredAtMs, 'the stamp is the server answer time');
  assert.equal(role.liveRole(), 'writer');
  // A fresh stamp is not rewritten on every heartbeat.
  const fresh = new Date(Date.now() - 3600000).toISOString();
  fs.writeFileSync(file, JSON.stringify({ role: 'writer', at: fresh }));
  H._rememberConfirmedRole('writer', file, { answeredAtMs: Date.now() });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at, fresh);
  role._resetLiveRoleForTests();
});

test('R6: an offline, paused or failing heartbeat neither re-stamps the role file nor notes a live writer', () => {
  role._resetLiveRoleForTests();
  const file = path.join(TEST_BASE, 'role-r6.json');
  const nearlyStale = new Date(Date.now() - (10 * 86400000 - 60000)).toISOString();
  const lastOkAt = nearlyStale;
  // The host keeps its 'writer' standing while offline; the heartbeat's lastOkAt
  // stays at the last real answer.
  const host = (state, ok) => ({ status: () => ({ role: 'writer', heartbeat: { state, at: new Date().toISOString(), lastOkAt: ok } }) });
  for (const state of ['offline', 'paused', 'error']) {
    fs.writeFileSync(file, JSON.stringify({ role: 'writer', at: nearlyStale }));
    assert.equal(H._ownerToolReaderRefusal(host(state, lastOkAt), file), null);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at, nearlyStale, `${state}: no re-stamp`);
    // No server answer at all yet (lastOkAt null): nothing noted, nothing stamped.
    assert.equal(H._ownerToolReaderRefusal(host(state, null), file), null);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at, nearlyStale, `${state}: no re-stamp without an answer`);
  }
  // The old answer may be noted, but it is the answer's time, so 30 days on
  // the collector gate refuses both from the live note and from the file.
  const later = Date.now() + 30 * 86400000;
  assert.equal(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: later }).ok, false);
  const v = role.collectorWriterVerdict({ userDataDir: path.dirname(file), nowMs: later, live: 'writer', liveAtMs: Date.parse(lastOkAt) });
  assert.equal(v.ok, false, 'a live writer note older than the limit is stale');
  // A role CHANGE with no answer time is remembered for the reader guard but unstamped.
  fs.writeFileSync(file, JSON.stringify({ role: 'reader', at: new Date().toISOString() }));
  assert.equal(H._ownerToolReaderRefusal({ status: () => ({ role: 'writer', heartbeat: { state: 'offline', lastOkAt: null } }) }, file), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { role: 'writer' });
  // A real 'ok' answer stamps and notes.
  const okAt = new Date(Date.now() - 500).toISOString();
  H._ownerToolReaderRefusal(host('ok', okAt), file);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at, okAt);
  assert.equal(role.collectorWriterVerdict({ userDataDir: TEST_BASE, nowMs: Date.now() }).why, 'live');
  role._resetLiveRoleForTests();
});

test('5: on a setting collector the manual scrape IPCs refuse before any collection', async () => {
  await asSettingCollector(async () => {
    fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'writer', at: new Date().toISOString() }));
    runnerCalls.length = 0;
    const a = await call(CHANNELS.SCRAPE.REFRESH, 'acct-1', 'instagram');
    assert.equal(a.code, 'E_COLLECTOR_MANUAL_OFF');
    assert.match(a.error, /only on the schedule/);
    const b = await call(CHANNELS.SCRAPE.RUN_ALL, 'acct-1');
    assert.equal(b.code, 'E_COLLECTOR_MANUAL_OFF');
    const c = await call(CHANNELS.V2.POST_DETAIL_REFRESH, 'acct-1', 'post-1');
    assert.equal(c.code, 'E_COLLECTOR_MANUAL_OFF');
    assert.deepEqual(runnerCalls, [], 'no runner or post-refresh call');
  });
  // The developer override keeps today's manual paths.
  assert.equal(collectionSwitch.collectionSource(), 'env');
  assert.equal(H._collectorManualRefusal(), null);
});

test('5: switching collector mode ON needs an owner, admin or manager role in main; OFF is always allowed', async () => {
  H._resetMembershipRolesForTests();
  const patch = (on) => call(CHANNELS.SETTINGS.PATCH, { patch: { collectorMode: on } });
  let r = await patch(true);
  assert.equal(r.code, 'E_COLLECTOR_ROLE', 'unknown role fails closed');
  assert.match(r.error, /could not read your team role\. Open Settings › Account/);
  H._noteMembershipRoles([{ orgId: 'o', role: 'viewer' }], 'o');
  r = await patch(true);
  assert.equal(r.code, 'E_COLLECTOR_ROLE');
  assert.match(r.error, /Only an owner, admin or manager/);
  H._noteMembershipRoles([{ orgId: 'o', role: 'Manager' }], 'o');
  r = await patch(true);
  assert.notEqual(r.code, 'E_COLLECTOR_ROLE', 'a manager may turn it on');
  // Item 7 (round 2): only the role in the ACTIVE team counts.
  await patch(false);
  H._noteMembershipRoles([{ orgId: 'other', role: 'owner' }, { orgId: 'o', role: 'viewer' }], 'o');
  r = await patch(true);
  assert.equal(r.code, 'E_COLLECTOR_ROLE', 'an owner of another team is not enough');
  H._noteMembershipRoles([{ orgId: 'other', role: 'owner' }], null);
  r = await patch(true);
  assert.equal(r.code, 'E_COLLECTOR_ROLE', 'with no active team no role counts');
  assert.match(r.error, /could not read your team role\. Open Settings › Account/);
  H._resetMembershipRolesForTests();
  r = await patch(false);
  assert.notEqual(r.code, 'E_COLLECTOR_ROLE', 'turning it off is always allowed');
  // Pure helper: an already-on value is not a change.
  assert.equal(H._collectorModeRoleRefusal({ collectorMode: true }, () => ({ collectorMode: true })), null);
});

test('11: Run sweep now on a setting collector with a reader role is refused at the IPC, before main', async () => {
  // (No role file at all is refused by main's collector gate: tests/collector-mode-fixes.test.js.)
  await asSettingCollector(async () => {
    fs.writeFileSync(ROLE_FILE, JSON.stringify({ role: 'reader', at: new Date().toISOString() }));
    const reader = await call(CHANNELS.SCRAPE.RUN_SWEEP_NOW);
    assert.equal(reader.success, false);
    assert.equal(reader.code, 'E_READER_READ_ONLY');
  });
});

test('round 3 #2: sign-out, revocation or sharing off forgets the live writer note too, so the collector gate refuses at once', () => {
  for (const forget of [
    (f) => H._onTeamStatusForRole({ authState: 'signed-out' }, f),
    (f) => H._onTeamStatusForRole({ identityState: 'membership_revoked' }, f),
    (f) => H._onSettingsPatchForRole({ editionSync: false }, f),
  ]) {
    role._resetLiveRoleForTests();
    const dir = fs.mkdtempSync(path.join(TEST_BASE, 'forget-'));
    const file = path.join(dir, 'edition-last-role.json');
    H._rememberConfirmedRole('writer', file, { answeredAtMs: Date.now() - 60000 });
    assert.equal(role.collectorWriterVerdict({ userDataDir: dir }).why, 'live');
    assert.equal(forget(file), true);
    assert.equal(fs.existsSync(file), false);
    assert.equal(role.liveRole(), null, 'the live note is gone');
    assert.equal(role.collectorWriterVerdict({ userDataDir: dir, nowMs: Date.now() + 5 * 86400000 }).ok, false);
    assert.equal(role.collectorWriterVerdict({ userDataDir: dir }).ok, false);
  }
  role._resetLiveRoleForTests();
});
