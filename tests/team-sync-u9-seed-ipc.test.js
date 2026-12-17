'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient run cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// PLAN-TEAM-SYNC U9: the "Publish streaming history to the team" channel.
//   1. contract + preload mirror: sync:seed-service-history, api.sync.seedServiceHistory(mode);
//   2. handler: sender check, strict { mode } payload (no config from the renderer),
//      edition sync off -> E_SEED_SYNC_OFF in words, never rejects;
//   3. host: plan / run / progress, ids of server artists and partitions never
//      leave main, a run refused while a sweep or restore runs (E_SYNC_BUSY).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-seed-ipc-'));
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
stub('./main', { _invalidateUpdaterAuth() {} });

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const { CHANNELS } = require('../electron/ipc-contract');
const H = require('../electron/ipc-handlers');
const { createEditionSyncHost } = require('../electron/v2/sync/edition-sync-host');
H.registerIpcHandlers();

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const EV = { senderFrame: { url: new URL('file://' + path.join(ROOT, 'renderer', 'index.html')).href, isMainFrame: true }, sender: {} };
const BAD_EV = { senderFrame: { url: 'https://example.com/', isMainFrame: true }, sender: {} };
const CH = 'sync:seed-service-history';

test('contract and preload: one channel, the renderer passes only the mode', () => {
  assert.equal(CHANNELS.SYNC.SEED_SERVICE_HISTORY, CH);
  assert.ok(reg.has(CH));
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
  api.sync.seedServiceHistory('plan');
  api.sync.seedServiceHistory('run');
  assert.deepEqual(calls, [[CH, { mode: 'plan' }], [CH, { mode: 'run' }]]);
});

test('handler: foreign sender rejected; bad payloads refused before the host is asked; off -> E_SEED_SYNC_OFF in words', async () => {
  await assert.rejects(async () => reg.get(CH)(BAD_EV, { mode: 'plan' }));
  const asked = [];
  H._setEditionHostForTests({ seedServiceHistory: async (a) => { asked.push(a); return { ok: true, items: [] }; } });
  try {
    for (const bad of [undefined, null, 'plan', [], {}, { mode: 'nope' }, { mode: 'run', orgId: 'x' }, { mode: 7 },
      { mode: 'run', relay: 'https://evil.example' }, { confirm: true }]) {
      const r = await reg.get(CH)(EV, bad);
      assert.deepEqual([r.ok, r.code], [false, 'E_SEED_ARGS'], JSON.stringify(bad));
    }
    assert.deepEqual(asked, [], 'no invalid payload reached the host');
    for (const mode of ['plan', 'run', 'progress']) {
      const r = await reg.get(CH)(EV, { mode });
      assert.equal(r.ok, true);
    }
    assert.deepEqual(asked, [{ mode: 'plan' }, { mode: 'run' }, { mode: 'progress' }]);
  } finally { H._setEditionHostForTests(null); }

  const off = await reg.get(CH)(EV, { mode: 'run' });
  assert.deepEqual([off.ok, off.code], [false, 'E_SEED_SYNC_OFF']);
  assert.match(off.message, /Share numbers with the team/);

  H._setEditionHostForTests({ seedServiceHistory: async () => { const e = new Error('boom'); e.code = 'E_X'; throw e; } });
  try {
    const r = await reg.get(CH)(EV, { mode: 'run' });
    assert.deepEqual([r.ok, r.code], [false, 'E_X']);
    assert.ok(r.message && !/boom/.test(r.message), 'never the raw error text');
  } finally { H._setEditionHostForTests(null); }
});

function hostWith(serviceEditions, { busy = false } = {}) {
  const calls = [];
  const service = {
    start: async () => {}, stop: () => {}, status: () => ({ role: 'writer' }),
    ...(serviceEditions ? { serviceEditions } : {}),
  };
  const host = createEditionSyncHost({
    loadSettings: () => ({ editionSync: true }),
    describeRelayConfig: () => ({ ok: true }),
    hasSession: () => true,
    buildService: () => service,
    isBusy: () => busy,
    broadcast: () => calls.push('changed'),
  });
  return { host, calls };
}

test('host: plan strips server ids; run refused while busy; progress; no service editions -> E_SEED_FLAGS_OFF', async () => {
  const runs = [];
  const se = {
    seedPlan: async () => ({
      ok: true, missing: 1, shared: 1, noArtist: 0, rows: 12,
      items: [
        { accountId: 'acc-1', artist: 'Elias', service: 'spotify', rows: 12, state: 'missing', artistId: 'uuid-secret', partition: 'artist:acc-1:spotify' },
        { accountId: 'acc-1', artist: 'Elias', service: 'apple', rows: 3, state: 'shared', artistId: 'uuid-secret', partition: 'artist:acc-1:apple' },
      ],
    }),
    seedRun: async ({ onProgress }) => {
      runs.push(1);
      onProgress({ state: 'running', done: 0, total: 1 });
      return { ok: true, published: 1, already: 1, empty: 0, failed: [], stopped: false, text: 'Published 1 history to the team (one per artist and service).', items: [{ artistId: 'uuid-secret' }] };
    },
    seedProgress: () => ({ state: 'done', done: 1, total: 1, current: null, result: null }),
  };
  const { host, calls } = hostWith(se);
  assert.equal((await host.seedServiceHistory({ mode: 'plan' })).code, 'E_SEED_SYNC_OFF', 'not reconciled yet: no service');
  await host.reconcile();
  const p = await host.seedServiceHistory({ mode: 'plan' });
  assert.equal(p.ok, true);
  assert.deepEqual(p.items, [
    { accountId: 'acc-1', artist: 'Elias', service: 'spotify', rows: 12, state: 'missing' },
    { accountId: 'acc-1', artist: 'Elias', service: 'apple', rows: 3, state: 'shared' },
  ]);
  assert.equal(JSON.stringify(p).includes('uuid-secret'), false);
  const r = await host.seedServiceHistory({ mode: 'run' });
  assert.deepEqual([r.ok, r.published, r.already, r.text], [true, 1, 1, 'Published 1 history to the team (one per artist and service).']);
  assert.equal(JSON.stringify(r).includes('uuid-secret'), false);
  assert.ok(calls.length >= 2, 'progress and the end are broadcast');
  assert.deepEqual(await host.seedServiceHistory({ mode: 'progress' }), { ok: true, progress: { state: 'done', done: 1, total: 1, current: null, result: null } });

  const busy = hostWith(se, { busy: true });
  await busy.host.reconcile();
  runs.length = 0;
  const b = await busy.host.seedServiceHistory({ mode: 'run' });
  assert.deepEqual([b.ok, b.code], [false, 'E_SYNC_BUSY']);
  assert.equal(runs.length, 0, 'never started while busy');

  const flagsOff = hostWith(null);
  await flagsOff.host.reconcile();
  const f = await flagsOff.host.seedServiceHistory({ mode: 'plan' });
  assert.deepEqual([f.ok, f.code], [false, 'E_SEED_FLAGS_OFF']);
  assert.match(f.message, /switched off on this Mac/);

  const refused = hostWith({ ...se, seedPlan: async () => ({ ok: false, code: 'E_SEED_NOT_WRITER', message: 'Only the team’s main computer …' }) });
  await refused.host.reconcile();
  assert.deepEqual(await refused.host.seedServiceHistory({ mode: 'plan' }), { ok: false, code: 'E_SEED_NOT_WRITER', message: 'Only the team’s main computer …' });
});

test('host (release 18 sync-wire): a run passes the cutover and its sentence; no cutover field reads as null', async () => {
  const seed = require('../electron/v2/sync/service-seed');
  const base = { ok: true, published: 2, already: 0, empty: 0, failed: [], stopped: false, text: 'Published 2 histories to the team (one per artist and service).' };
  const mk = (extra) => ({ seedPlan: async () => ({ ok: true, items: [] }), seedProgress: () => ({ state: 'done' }), seedRun: async () => ({ ...base, ...extra }) });
  const done = hostWith(mk({ cutover: { done: true, already: false, at: '2026-10-26T12:00:00.000Z' } }));
  await done.host.reconcile();
  const r = await done.host.seedServiceHistory({ mode: 'run' });
  assert.deepEqual(r.cutover, { done: true, already: false, reason: null });
  assert.equal(r.cutoverText, seed.CUTOVER_DONE_WORDS);
  const part = hostWith(mk({ failed: [{ artist: 'Elias', service: 'spotify', code: 'E_X', reason: 'the team server refused it' }], cutover: { done: false, reason: 'incomplete' } }));
  await part.host.reconcile();
  const p = await part.host.seedServiceHistory({ mode: 'run' });
  assert.deepEqual(p.cutover, { done: false, already: false, reason: 'incomplete' });
  assert.equal(p.cutoverText, seed.CUTOVER_INCOMPLETE_WORDS);
  const old = hostWith(mk({}));
  await old.host.reconcile();
  const o = await old.host.seedServiceHistory({ mode: 'run' });
  assert.deepEqual([o.cutover, o.cutoverText], [null, null]);
});
