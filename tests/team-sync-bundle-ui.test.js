'use strict';

// PLAN-TEAM-SYNC §5.3b UI/IPC: the owner's bundle settles on its own, so the
// resume / abandon buttons and the resolve channel are gone; the Connections
// page shows ONE plain row in words, teammates read the reorganise lock holder
// in words, and a bundle-held head names whose update it waits for. A reset
// never applies a claimed head alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-bundle-ui');
installElectronStub(BASE);
process.on('exit', () => cleanup(BASE));

const ROOT = path.join(__dirname, '..');
const adapter = () => import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/team-capture-adapter.js')).href);
const view = () => import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/connections/team-capture-view.js')).href);

test('contract, preload and handlers carry no resolve / structural resume / abandon channel', () => {
  for (const f of ['electron/ipc-contract.js', 'electron/preload.js', 'electron/ipc/team-capture-handlers.js',
    'renderer/social/screens/connections/team-capture-handlers.js', 'renderer/social/screens/connections/team-capture-view.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(src, /STRUCTURAL_RESUME|STRUCTURAL_ABANDON|finishStructural|undoStructural|structural-run|pending-republish/, f);
  }
  const contract = require('../electron/ipc-contract');
  const flat = JSON.stringify(contract);
  assert.doesNotMatch(flat, /structural|:resolve"/i);
  for (const f of ['structural-run', 'structural-relay', 'multi-lease-run', 'pending-republish', 'partition-delta']) {
    assert.equal(fs.existsSync(path.join(ROOT, 'electron/team', `${f}.js`)), false, f);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'electron/v2/sync/structural-gates.js')), false);
});

test('the reorganise row: four plain states, no buttons, escaped', async () => {
  const { buildReorganiseVM } = await adapter();
  const { renderTeamCapturePage } = await view();
  const id = '0f0e0d0c-0b0a-4908-8706-050403020100';
  const names = { 'acc-1': 'Elias', 'acc-2': '<b>Elias</b> (alias)' };
  const words = {
    sharing: 'Sharing Alec’s reorganisation of Elias and Elias (alias)…',
    unknown: 'Couldn’t confirm — checking when back online',
    shared: 'Shared',
    not_shared: 'Not shared — nothing changed',
  };
  for (const [state, w] of Object.entries(words)) {
    const vm = buildReorganiseVM({ changeId: id, label: 'Merging artists', state, words: w, artistIds: ['acc-1', 'acc-2'], since: null }, { artistNames: names });
    assert.equal(vm.state, state);
    assert.equal(vm.line, w);
    const html = renderTeamCapturePage({ enabled: true, scope: 'all', counts: { running: 0, free: 0 }, rows: [], notice: null, sync: { available: false, rows: [] }, offline: false, reorganise: vm }, {});
    assert.ok(html.includes(w.replace(/&/g, '&amp;')), `${state} words shown`);
    assert.doesNotMatch(html, /<b>Elias<\/b>/, 'artist names escaped');
    assert.doesNotMatch(html, /data-action="[^"]*(resume|abandon|resolve|structural)/i, `${state}: no buttons`);
    if (state === 'sharing' || state === 'unknown') assert.match(html, /role="status"/);
  }
  assert.equal(buildReorganiseVM(null), null);
  assert.equal(buildReorganiseVM({ corrupt: true }).state, 'corrupt');
});

test('teammates read the holder and the bundle wait in words', async () => {
  const { reorganiseWords, bundleWaitWords } = await adapter();
  assert.equal(reorganiseWords('Alec', 'Elias'), 'Alec is reorganising Elias');
  assert.equal(bundleWaitWords('Alec', 'Elias'), 'Waiting for the rest of Alec’s update to Elias');
  const wiring = require('../electron/team/team-capture-wiring');
  assert.equal(wiring.bundleWaitWords('Alec', 'Elias'), 'Waiting for the rest of Alec’s update to Elias');
  for (const code of ['E_SERVICE_BUNDLE_INCOMPLETE', 'E_SERVICE_BUNDLE_HELD']) {
    const w = wiring.bundleWait({ lastError: { code, byDeviceId: 'dev-1' } }, { 'dev-1': 'Alec’s MacBook Pro' });
    assert.equal(w.wait, 'bundle', code);
    assert.match(w.note, /^Waiting for the rest of /);
  }
  assert.equal(wiring.bundleWait({ lastError: { code: 'E_SERVICE_OTHER' } }), null);
  // Sync-wire fix round 1: a label with no possessive names nobody.
  assert.equal(wiring.bundleWait({ lastError: { code: 'E_SERVICE_BUNDLE_HELD', byDeviceId: 'dev-2' } }, { 'dev-2': 'Office iMac' }).waitBy, null);
  const tc = require('../electron/capture/team-capture');
  const msg = tc.leaseRefusalMessage('spotify', { ok: false, code: 'E_LEASE_HELD', holder: { kind: 'reorganise', user: 'Alec', artist: 'Elias' } });
  assert.match(msg, /reorganising/);
});

test('resetPartition never applies a head its bundle still claims', async () => {
  const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
  const pk = 'artist:11111111-1111-4111-8111-111111111111';
  const relay = { rpc: async () => [{ partition_key: pk, seq: 3, object_path: 'x', sha256: 'y' }], storage: { download: async () => { throw new Error('must not download'); } } };
  const r = createEditionReceiver({
    relay, getDb: () => { throw new Error('must not touch the db'); }, statePath: path.join(BASE, 'base.json'),
    getContext: async () => ({ signedIn: true, orgId: 'org', isWriter: false, role: 'reader' }),
    bundleClaims: async () => new Set([pk]),
  });
  const res = await r.resetPartition(pk);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'E_SERVICE_BUNDLE_HELD');
});
