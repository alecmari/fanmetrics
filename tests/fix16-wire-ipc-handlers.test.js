'use strict';

// fix16 wiring team w-ipc. Covers the cross-team IPC items:
//   1. writer-change hooks (identity orchestrator + TEAM_CLOUD.DEVICE_SET_WRITER)
//   2. sync:release-demotion-hold and sync:reset-partition (contract, preload, handler)
//   3. artist-tool Undo inside the ordered artist-pair quiesce (no opposite-order deadlock)
//   4. SAVE_UPDATE_TOKEN strips 'token ' / 'Bearer ' and refuses inner whitespace
//   5. settings:patch passes err.code through
//   7. owner-data writes refuse while a backup restore runs

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-wire-ipc-'));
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
// A restore that can be switched on and off by the test.
let RESTORING = false;
stub('./backup-service', {
  getBackupService: () => ({
    _state: () => ({ startedAt: null, running: false, restoring: RESTORING, checking: false }),
    list: () => ({ ok: true, backups: [] }),
    restore: async () => ({ ok: false, code: 'busy' }),
  }),
});
// The update-token handler tells main.js to drop its cached auth.
stub('./main', { _invalidateUpdaterAuth() {} });
const savedSecrets = [];
stub('./store/secret-store', {
  setEntry: async (ns, key, val) => { savedSecrets.push([ns, key, val.secret]); },
  deleteEntry: async () => {},
  getEntry: async () => null,
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
H.registerIpcHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const EV = { senderFrame: { url: new URL('file://' + path.join(ROOT, 'renderer', 'index.html')).href, isMainFrame: true }, sender: {} };
const BAD_EV = { senderFrame: { url: 'https://example.com/', isMainFrame: true }, sender: {} };
const A = '11111111-1111-4111-8111-111111111111';
const ipcSrc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');

// ─── 2. the two sync recovery channels ────────────────────────────────────────

test('contract names the two recovery channels exactly', () => {
  assert.equal(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD, 'sync:release-demotion-hold');
  assert.equal(CHANNELS.SYNC.RESET_PARTITION, 'sync:reset-partition');
  assert.ok(reg.has('sync:release-demotion-hold'));
  assert.ok(reg.has('sync:reset-partition'));
});

test('preload exposes window.api.sync.releaseDemotionHold / resetPartitionFromTeam on those channels', () => {
  const calls = [];
  let api = null;
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') {
      return {
        contextBridge: { exposeInMainWorld: (k, v) => { if (k === 'api') api = v; } },
        ipcRenderer: { invoke: (...a) => { calls.push(a); return Promise.resolve(null); }, on() {}, removeListener() {} },
      };
    }
    return orig.call(this, req, ...rest);
  };
  try {
    const p = require.resolve('../electron/preload');
    delete require.cache[p];
    require(p);
  } finally { Module._load = orig; }
  assert.ok(api && api.sync, 'preload exposed api.sync');
  api.sync.releaseDemotionHold();
  api.sync.resetPartitionFromTeam('org');
  assert.deepEqual(calls, [
    ['sync:release-demotion-hold'],
    ['sync:reset-partition', { partition: 'org' }],
  ]);
});

test('recovery channels answer { ok:false, error, backupPath:null } while edition sync is off', async () => {
  H._setEditionHostForTests(null);
  const rel = await reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(EV);
  assert.deepEqual(rel, { ok: false, error: 'edition_sync_off', backupPath: null });
  const rst = await reg.get(CHANNELS.SYNC.RESET_PARTITION)(EV, { partition: 'org' });
  assert.deepEqual(rst, { ok: false, error: 'edition_sync_off', backupPath: null });
});

test('recovery channels reject a foreign sender', async () => {
  await assert.rejects(async () => reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(BAD_EV));
  await assert.rejects(async () => reg.get(CHANNELS.SYNC.RESET_PARTITION)(BAD_EV, { partition: 'org' }));
});

test('sync:reset-partition validates its payload before the host is asked', async () => {
  const asked = [];
  H._setEditionHostForTests({ resetPartitionFromTeam: (p) => { asked.push(p); return { ok: true, backupPath: '/b.sqlite' }; } });
  try {
    for (const bad of [undefined, null, 'org', [], {}, { partition: '' }, { partition: 'artist:' }, { partition: 'artist:not-a-uuid' },
      { partition: '../org' }, { partition: 'org', extra: 1 }, { partition: 7 }, { partition: `artist:${A}/x` }]) {
      const r = await reg.get(CHANNELS.SYNC.RESET_PARTITION)(EV, bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(typeof r.error, 'string');
      assert.equal(r.backupPath, null);
    }
    assert.deepEqual(asked, [], 'no invalid payload reached the host');
    const ok = await reg.get(CHANNELS.SYNC.RESET_PARTITION)(EV, { partition: `artist:${A}` });
    assert.deepEqual(ok, { ok: true, error: null, backupPath: '/b.sqlite' });
    const org = await reg.get(CHANNELS.SYNC.RESET_PARTITION)(EV, { partition: 'org' });
    assert.equal(org.ok, true);
    assert.deepEqual(asked, [`artist:${A}`, 'org']);
  } finally { H._setEditionHostForTests(null); }
});

test('the host refusal (sweep or apply running) and a host throw come back as { ok:false } with the code', async () => {
  H._setEditionHostForTests({
    releaseDemotionHold: () => ({ ok: false, code: 'E_SYNC_BUSY', error: 'A sweep is running.', backupPath: null }),
    resetPartitionFromTeam: () => { const e = new Error('apply in progress'); e.code = 'E_SYNC_BUSY'; throw e; },
  });
  try {
    const rel = await reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(EV);
    assert.deepEqual(rel, { ok: false, error: 'A sweep is running.', backupPath: null, code: 'E_SYNC_BUSY' });
    const rst = await reg.get(CHANNELS.SYNC.RESET_PARTITION)(EV, { partition: 'org' });
    assert.deepEqual(rst, { ok: false, error: 'apply in progress', backupPath: null, code: 'E_SYNC_BUSY' });
  } finally { H._setEditionHostForTests(null); }
});

test('sync:release-demotion-hold passes the host result and backup path through, and takes no arguments', async () => {
  let n = 0;
  H._setEditionHostForTests({ releaseDemotionHold: async () => { n++; return { ok: true, released: true, backupPath: '/d/before-reader-1.sqlite' }; } });
  try {
    const r = await reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(EV);
    assert.deepEqual(r, { ok: true, error: null, backupPath: '/d/before-reader-1.sqlite', released: true });
    const bad = await reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(EV, { anything: 1 });
    assert.equal(bad.ok, false);
    assert.equal(n, 1, 'an unexpected argument never reaches the host');
  } finally { H._setEditionHostForTests(null); }
});

// ─── 1. writer-change hooks ───────────────────────────────────────────────────

test('the identity orchestrator is built with both writer-change hooks over the edition host', () => {
  assert.match(ipcSrc, /beforeWriterChange\s*:[^\n]*publishBeforeHandoff/);
  assert.match(ipcSrc, /afterWriterChange\s*:[^\n]*afterWriterChange[^\n]*refreshRole/);
  assert.match(ipcSrc, /CHANNELS\.TEAM_CLOUD\.DEVICE_SET_WRITER[\s\S]{0,300}_withWriterChangeHooks\(/);
});

test('edition hook helpers: publish before, afterWriterChange (or refreshRole) after, no-ops with no host', async () => {
  const seen = [];
  const host = { publishBeforeHandoff: () => seen.push('publish'), afterWriterChange: () => seen.push('after'), refreshRole: () => seen.push('refresh') };
  H._editionBeforeWriterChange(host);
  H._editionAfterWriterChange(host);
  H._editionAfterWriterChange({ refreshRole: () => seen.push('refresh') });
  assert.deepEqual(seen, ['publish', 'after', 'refresh']);
  assert.equal(H._editionBeforeWriterChange(null), null);
  assert.equal(H._editionAfterWriterChange(null), null);
});

test('DEVICE_SET_WRITER hooks: publish, then the move, then the role refresh; a failing or hung hook never blocks the move', async () => {
  const order = [];
  const out = await H._withWriterChangeHooks({ deviceRowId: 'd1', on: true }, async () => { order.push('move'); return { ok: 1 }; }, {
    before: () => { order.push('before'); return { status: 'published' }; }, after: () => order.push('after'), timeoutMs: 50,
  });
  assert.deepEqual(out, { res: { ok: 1 }, handoffPublish: { status: 'ok' } });
  assert.deepEqual(order, ['before', 'move', 'after']);

  order.length = 0;
  const t0 = Date.now();
  const hung = await H._withWriterChangeHooks({}, async () => { order.push('move'); }, {
    before: () => new Promise(() => {}), after: () => { throw new Error('boom'); }, timeoutMs: 30,
  });
  assert.deepEqual(order, ['move']);
  assert.ok(Date.now() - t0 < 2000, 'a hung hook is bounded');
  assert.deepEqual(hung.handoffPublish, { status: 'timeout' }, 'a hung publish is reported, not swallowed');

  order.length = 0;
  await assert.rejects(H._withWriterChangeHooks({}, async () => { throw new Error('rpc failed'); }, {
    before: () => order.push('before'), after: () => order.push('after'), timeoutMs: 30,
  }), /rpc failed/);
  assert.deepEqual(order, ['before'], 'no role refresh after a failed move');
});

test('orchestrator boundedWriterHook resolves on time, never throws, and reports the outcome', async () => {
  const { boundedWriterHook } = require('../electron/identity/orchestrator');
  let got = null;
  assert.deepEqual(await boundedWriterHook((a) => { got = a; }, { x: 1 }, 50), { status: 'ok' });
  assert.deepEqual(got, { x: 1 });
  assert.equal(await boundedWriterHook(null, null, 50), null, 'no hook, no outcome');
  assert.deepEqual(await boundedWriterHook(() => { throw new Error('x'); }, null, 50), { status: 'error', code: 'E_WRITER_HOOK_FAILED' });
  assert.deepEqual(await boundedWriterHook(async () => { throw Object.assign(new Error('relay down'), { code: 'E_RELAY' }); }, null, 50), { status: 'error', code: 'E_RELAY' });
  assert.deepEqual(await boundedWriterHook(() => ({ status: 'error', code: 'E_EDITION_PUBLISH' }), null, 50), { status: 'error', code: 'E_EDITION_PUBLISH' });
  assert.deepEqual(await boundedWriterHook(() => ({ status: 'skipped', reason: 'not_writer' }), null, 50), { status: 'skipped', reason: 'not_writer' });
  const t0 = Date.now();
  assert.deepEqual(await boundedWriterHook(() => new Promise(() => {}), null, 25), { status: 'timeout' });
  assert.ok(Date.now() - t0 < 2000);
  // A failure is logged as a warning, a success is not.
  const warned = [];
  const lg = { warn: (m) => warned.push(m) };
  await boundedWriterHook(() => ({ status: 'error', code: 'E_EDITION_PUBLISH' }), null, 50, { log: lg, label: 'publish before hand-off' });
  await boundedWriterHook(() => null, null, 50, { log: lg });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /publish before hand-off error \(E_EDITION_PUBLISH\)/);
});

// critic F2 repro, made permanent: a failed or thrown hand-off publish used to
// come back as a plain { ok:true } with nothing logged or returned.
test('DEVICE_SET_WRITER hooks: a failed or thrown publish is surfaced as handoffPublish; the move still happens', async () => {
  const order = [];
  const move = async () => { order.push('move'); return { deviceRowId: 'd2' }; };
  const errored = await H._withWriterChangeHooks({ deviceRowId: 'd2', on: true }, move, {
    before: () => ({ status: 'error', code: 'E_EDITION_PUBLISH' }), after: () => order.push('after'), timeoutMs: 50,
  });
  assert.deepEqual(errored, { res: { deviceRowId: 'd2' }, handoffPublish: { status: 'error', code: 'E_EDITION_PUBLISH' } });
  const thrown = await H._withWriterChangeHooks({ deviceRowId: 'd2', on: true }, move, {
    before: async () => { throw new Error('relay down'); }, after: () => order.push('after'), timeoutMs: 50,
  });
  assert.deepEqual(thrown.handoffPublish, { status: 'error', code: 'E_WRITER_HOOK_FAILED' });
  assert.deepEqual(order, ['move', 'after', 'move', 'after']);
  // Edition sync off: nothing to publish, said so.
  const off = await H._withWriterChangeHooks({}, move, { before: () => null, after: () => null, timeoutMs: 50 });
  assert.deepEqual(off.handoffPublish, { status: 'skipped', reason: 'edition_sync_off' });
  // The handler returns it to the renderer.
  assert.match(ipcSrc, /CHANNELS\.TEAM_CLOUD\.DEVICE_SET_WRITER[\s\S]{0,400}const \{ res, handoffPublish \} = await _withWriterChangeHooks\([\s\S]{0,600}handoffPublish,\n/);
});

// ─── 3. ordered quiesce + quiesced Undo ───────────────────────────────────────

test('_quiesceAccountsInOrder takes the two locks in sorted order whatever the call order', async () => {
  const taken = [];
  const gate = { withAccountQuiesced: async (id, fn) => { taken.push(id); return fn(); } };
  await H._quiesceAccountsInOrder('b-id', 'a-id', async () => {}, gate);
  await H._quiesceAccountsInOrder('a-id', 'b-id', async () => {}, gate);
  assert.deepEqual(taken, ['a-id', 'b-id', 'a-id', 'b-id']);
  taken.length = 0;
  assert.equal(await H._quiesceAccountsInOrder('a-id', 'a-id', async () => 7, gate), 7);
  assert.deepEqual(taken, ['a-id'], 'one lock for one artist');
});

test('opposite-direction merge and move started together both finish (no deadlock, real scrape gate)', async () => {
  const gate = require('../electron/scrape-gate');
  const B = '22222222-2222-4222-8222-222222222222';
  const hold = (ms) => new Promise((r) => setTimeout(r, ms));
  const done = [];
  const both = Promise.all([
    H._quiesceAccountsInOrder(A, B, async () => { await hold(20); done.push('merge'); }, gate),
    H._quiesceAccountsInOrder(B, A, async () => { await hold(20); done.push('move'); }, gate),
  ]);
  let timer;
  const outcome = await Promise.race([both.then(() => 'ok'), new Promise((r) => { timer = setTimeout(() => r('deadlock'), 3000); })]);
  clearTimeout(timer);
  assert.equal(outcome, 'ok');
  assert.deepEqual(done.sort(), ['merge', 'move']);
});

test('artist-tool Undo runs inside the quiesce of the two artists its token names', async () => {
  const log = [];
  const tools = {
    undoTargets: (tok) => (tok === 'abcdef12' ? { fromId: 'b', toId: 'a', kind: 'merge' } : null),
    undoArtistTool: async (c) => { log.push(['undo', c.undoToken, inside]); return { ok: true }; },
  };
  let inside = false;
  const pair = async (x, y, fn) => { log.push(['pair', x, y]); inside = true; try { return await fn(); } finally { inside = false; } };
  const undo = (tok) => H._undoArtistToolQuiesced(tok, tools.undoTargets, pair, () => tools.undoArtistTool({ undoToken: tok }));
  assert.deepEqual(await undo('abcdef12'), { ok: true });
  assert.deepEqual(log, [['pair', 'b', 'a'], ['undo', 'abcdef12', true]]);
  log.length = 0;
  await undo('ffffffff');
  assert.deepEqual(log, [['undo', 'ffffffff', false]], 'an unknown token is refused by the write model without a quiesce');
  log.length = 0;
  await H._undoArtistToolQuiesced('abcdef12', () => { throw new Error('db gone'); }, pair, () => tools.undoArtistTool({ undoToken: 'x' }));
  assert.deepEqual(log, [['undo', 'x', false]], 'a failed lookup leaves the refusal to the write model');
  assert.match(ipcSrc, /TOOLS_UNDO_ARTIST_TOOL, _toolHandler\([\s\S]{0,200}_undoArtistToolQuiesced\(c\.undoToken, \(tok\) => _artistTools\(\)\.undoTargets\(tok\), _quiescedPair,/);
});

test('the registered Undo handler answers a real unknown token through the write model', async () => {
  const r = await reg.get(CHANNELS.V2.TOOLS_UNDO_ARTIST_TOOL)(EV, { undoToken: 'deadbeef' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'not-found');
});

// ─── 4. update token ──────────────────────────────────────────────────────────

test('SAVE_UPDATE_TOKEN strips a leading "token " or "Bearer " and refuses inner whitespace', async () => {
  const save = (raw) => reg.get(CHANNELS.APP.SAVE_UPDATE_TOKEN)(EV, raw);
  savedSecrets.length = 0;
  assert.deepEqual(await save('token ghp_abc123'), { success: true });
  assert.deepEqual(await save('  Bearer   ghp_xyz  '), { success: true });
  assert.deepEqual(await save('BEARER ghp_q'), { success: true });
  assert.deepEqual(await save('ghp_plain'), { success: true });
  assert.deepEqual(savedSecrets.map((s) => s[2]), ['ghp_abc123', 'ghp_xyz', 'ghp_q', 'ghp_plain']);
  for (const bad of ['ghp_a b', 'token ghp_a\tb', 'Bearer a\nb', 'token token x']) {
    const r = await save(bad);
    assert.equal(r.success, false, JSON.stringify(bad));
  }
  assert.equal(savedSecrets.length, 4, 'nothing with whitespace was saved');
});

// ─── 5. settings:patch code passthrough ───────────────────────────────────────

test('settings:patch passes the store error code through', async () => {
  const store = require('../electron/store');
  const orig = store.savePartialSettings;
  store.savePartialSettings = async () => { const e = new Error('Not saved: the keychain is locked'); e.code = 'E_SECRETS_UNAVAILABLE'; throw e; };
  try {
    const r = await reg.get(CHANNELS.SETTINGS.PATCH)(EV, { patch: { theme: 'dusk' } });
    assert.equal(r.success, false);
    assert.equal(r.code, 'E_SECRETS_UNAVAILABLE');
    assert.match(r.error, /^Not saved: /);
    store.savePartialSettings = async () => { throw new Error('plain failure'); };
    const r2 = await reg.get(CHANNELS.SETTINGS.PATCH)(EV, { patch: { theme: 'dusk' } });
    assert.deepEqual(r2, { success: false, error: 'plain failure' });
  } finally { store.savePartialSettings = orig; }
});

// ─── 6. ACCOUNTS.ADD / SETUP.IMPORT reader gate (already present; pinned) ─────

test('ACCOUNTS.ADD and SETUP.IMPORT are reader-gated', () => {
  assert.ok(H.TRAVEL_WRITE_CHANNELS[CHANNELS.ACCOUNTS.ADD]);
  assert.ok(H.TRAVEL_WRITE_CHANNELS[CHANNELS.SETUP.IMPORT]);
  assert.match(ipcSrc, /CHANNELS\.ACCOUNTS\.ADD, async \(event, account\) => \{\n[^\n]*\n\s*const roRefusal = _ownerToolReaderRefusal\(\);/);
  assert.match(ipcSrc, /CHANNELS\.SETUP\.IMPORT, async \(event\) => \{\n[^\n]*\n\s*const roRefusal = _ownerToolReaderRefusal\(\);/);
});

// ─── 7. restore in progress ───────────────────────────────────────────────────

test('_restoreRefusal is null normally and a typed refusal while restoring', () => {
  assert.equal(H._restoreRefusal(() => ({ restoring: false })), null);
  assert.equal(H._restoreRefusal(() => { throw new Error('no service'); }), null);
  const r = H._restoreRefusal(() => ({ restoring: true }));
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_RESTORE_IN_PROGRESS');
});

test('while a restore runs, every gated owner-data write refuses before writing; reader-guarded ones too', async () => {
  const db = require('../electron/v2/db').getDb();
  const journalBefore = db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'journal_notes'").get().n
    ? db.prepare('SELECT COUNT(*) n FROM journal_notes').get().n : null;
  RESTORING = true;
  try {
    assert.ok(H.RESTORE_GATED_CHANNELS.length >= 15);
    for (const ch of H.RESTORE_GATED_CHANNELS) {
      assert.ok(reg.has(ch), `${ch} registered`);
      const r = await reg.get(ch)(EV, A, { title: 'x', body: 'y', name: 'n' }, 'z');
      assert.equal(r && r.code, 'E_RESTORE_IN_PROGRESS', `${ch} → ${JSON.stringify(r)}`);
    }
    // A reader-guarded travelling write refuses with the restore code, not reworded as a reader refusal.
    const pg = await reg.get(CHANNELS.POST_GROUPS.CREATE)(EV, A, { postIds: [1, 2] });
    assert.equal(pg.code, 'E_RESTORE_IN_PROGRESS');
    assert.doesNotMatch(pg.error, /writer Mac/);
    const g = H._ownerToolReaderRefusal(null, path.join(TEST_BASE, 'no-role.json'), { editionSync: false, received: false });
    assert.equal(g.code, 'E_RESTORE_IN_PROGRESS');
  } finally { RESTORING = false; }
  if (journalBefore !== null) assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_notes').get().n, journalBefore);
  // Restore over: the guard is back to its reader-only answer.
  assert.equal(H._ownerToolReaderRefusal(null, path.join(TEST_BASE, 'no-role.json'), { editionSync: false, received: false }), null);
});

// ─── critic F1: the recovery choices refuse while a sweep runs ───────────────

test('the edition host is built with isBusy over the scrape gate, restores and a read-only database', () => {
  assert.match(ipcSrc, /createEditionSyncHost\(\{[\s\S]{0,400}isBusy: \(\) => _editionRecoveryBusy\(\),/);
  assert.equal(H._editionRecoveryBusy(), false, 'idle app: not busy');
  assert.equal(H._editionRecoveryBusy({}), true, 'a gate without the check fails closed');
  assert.equal(H._editionRecoveryBusy({ isAnyScrapeActive: () => { throw new Error('x'); } }), true);
});

test('with a real scrape in flight, release and reset answer E_SYNC_BUSY and never reach the host', async () => {
  const scrapeGate = require('../electron/scrape-gate');
  let asked = 0;
  H._setEditionHostForTests({
    releaseDemotionHold: () => { asked++; return { ok: true, released: true, backupPath: '/b' }; },
    resetPartitionFromTeam: () => { asked++; return { ok: true, backupPath: '/b' }; },
  });
  scrapeGate.beginScrape('acct-sweeping');
  try {
    const rel = await reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(EV);
    assert.deepEqual(rel, { ok: false, error: 'E_SYNC_BUSY', backupPath: null, code: 'E_SYNC_BUSY' });
    const rst = await reg.get(CHANNELS.SYNC.RESET_PARTITION)(EV, { partition: 'org' });
    assert.equal(rst.code, 'E_SYNC_BUSY');
    assert.equal(asked, 0);
  } finally { scrapeGate.endScrape('acct-sweeping'); }
  try {
    const rel = await reg.get(CHANNELS.SYNC.RELEASE_DEMOTION_HOLD)(EV);
    assert.equal(rel.ok, true, 'the sweep finished: the choice goes through');
    assert.equal(asked, 1);
  } finally { H._setEditionHostForTests(null); }
});

test('the real edition host, given this isBusy, refuses release and reset mid-sweep', async () => {
  const scrapeGate = require('../electron/scrape-gate');
  const { createEditionSyncHost } = require('../electron/v2/sync/edition-sync-host');
  let released = 0;
  const service = {
    start: async () => {}, stop() {}, status: () => ({ role: 'reader' }), role: async () => 'reader',
    releaseDemotionHold: () => { released++; return { ok: true, released: true }; },
    resetPartitionFromTeam: async () => { released++; return { ok: true, backupPath: '/b' }; },
    notifyDataChanged() {},
  };
  const host = createEditionSyncHost({
    isBusy: () => H._editionRecoveryBusy(),
    loadSettings: () => ({ editionSync: true }),
    describeRelayConfig: () => ({ ok: true }),
    hasSession: () => true,
    buildService: () => service,
  });
  await host.reconcile();
  scrapeGate.beginScrape('acct-sweeping');
  try {
    assert.equal((await host.releaseDemotionHold()).error, 'E_SYNC_BUSY');
    assert.equal((await host.resetPartitionFromTeam('org')).error, 'E_SYNC_BUSY');
    assert.equal(released, 0);
  } finally { scrapeGate.endScrape('acct-sweeping'); }
  assert.equal((await host.releaseDemotionHold()).ok, true);
  assert.equal(released, 1);
  RESTORING = true;
  try { assert.equal((await host.resetPartitionFromTeam('org')).error, 'E_SYNC_BUSY', 'a restore counts as busy'); }
  finally { RESTORING = false; }
  await host.stop();
});

// ─── critic F3: a database left read-only refuses owner writes everywhere ────

test('after a failed update: owner writes (JSON stores too) refuse E_DB_READ_ONLY, edition sync stays off, status says so', async () => {
  const store = require('../electron/store');
  const before = JSON.stringify(store.loadAccounts());
  H.setDbBootFailure({ code: 'E_DB_BOOT_FAILED', kind: 'migration', at: '2026-10-01T00:00:00.000Z', message: 'secret detail' });
  try {
    const add = await reg.get(CHANNELS.ACCOUNTS.ADD)(EV, { name: 'New Artist', platforms: [] });
    assert.equal(add.ok, false);
    assert.equal(add.code, 'E_DB_READ_ONLY');
    assert.doesNotMatch(add.error, /writer Mac/, 'not reworded as a reader refusal');
    assert.equal(JSON.stringify(store.loadAccounts()), before, 'accounts.json untouched');
    for (const ch of H.RESTORE_GATED_CHANNELS) {
      const r = await reg.get(ch)(EV, A, { title: 'x', body: 'y', name: 'n' }, 'z');
      assert.equal(r && r.code, 'E_DB_READ_ONLY', `${ch} → ${JSON.stringify(r)}`);
    }
    assert.equal(await H.reconcileEditionSync(), false, 'edition sync never starts over a read-only database');
    assert.equal(H._editionRecoveryBusy(), true);
    assert.ok(ipcSrc.includes("if (_dbBootFailureState && res && typeof res === 'object' && !Array.isArray(res)) return { ...res, dbReadOnly: { ..._dbBootFailureState } };"), 'status:load carries dbReadOnly');
  } finally { H.setDbBootFailure(null); }
  assert.equal(H._dbReadOnlyRefusal(), null);
  assert.equal(H._restoreRefusal(() => ({ restoring: false })), null);
});

test('1.9 D Content Task 10: v2:postHistory:load passes removed:true through to the read; a non-boolean is refused', async () => {
  const { getDb } = require('../electron/v2/db/index');
  const db = getDb();
  const ACC = '22222222-2222-4222-8222-222222222222';
  const now = '2026-11-01T00:00:00.000Z';
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ACC, 'Removed wire', now, now);
  const ins = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
    caption, published_at, indexed_at, deleted_at, payload_json) VALUES (?, 'instagram', 'instagram', ?, ?, ?, ?, ?, ?, '{}')`);
  ins.run(ACC, 'w-live', 'instagram\x00w-live', 'Live', '2026-10-01T00:00:00.000Z', now, null);
  ins.run(ACC, 'w-gone', 'instagram\x00w-gone', 'Gone', '2026-10-02T00:00:00.000Z', now, '2026-10-20T00:00:00.000Z');
  const h = reg.get(CHANNELS.V2.POST_HISTORY_LOAD);
  const removed = await h(EV, ACC, { removed: true, limit: 50, offset: 0 });
  assert.equal(removed.total, 1);
  assert.deepEqual(removed.posts.map((p) => [p.caption, p.removedAt]), [['Gone', '2026-10-20T00:00:00.000Z']]);
  const live = await h(EV, ACC, { limit: 50 });
  assert.deepEqual(live.posts.map((p) => p.caption), ['Live']);
  assert.ok(!('removedAt' in live.posts[0]));
  await assert.rejects(async () => h(EV, ACC, { removed: 'yes' }), /Invalid postHistory removed/);
  await assert.rejects(async () => h(BAD_EV, ACC, { removed: true }));
});

test('main.js hands the read-only state to the IPC layer', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(mainSrc, /setDbBootFailure,\n\} = require\('\.\/ipc-handlers'\);/);
  assert.match(mainSrc, /function _enterDbReadOnly\(plan, err\) \{[\s\S]{0,600}setDbBootFailure\(_dbBootFailure\)/);
});
