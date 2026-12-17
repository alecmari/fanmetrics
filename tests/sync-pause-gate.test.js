'use strict';

// Release 18 lane F1: the team's switches reach the REAL EditionSyncService
// through deps.pauseGate (and safety-wiring's late-bound seam):
//   publish_paused   the writer publishes nothing (no edition_commit)
//   receive_paused   the reader applies nothing; clearing it lets the check apply
//   min_app_version  an older Mac pauses sharing with E_SYNC_APP_TOO_OLD
// Fake relay (0010 + 0015 semantics), temp databases, no network, no Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('sync-pause-gate');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createOrgFlags } = require('../electron/v2/sync/org-flags');
const wiring = require('../electron/v2/sync/safety-wiring');

const NOW = '2026-10-01T00:00:00Z';
let n = 0;
function freshDb(tag) {
  n += 1;
  const file = path.join(BASE, `${tag}-${n}.db`);
  bootstrap(file);
  closeDatabase();
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}
function svc(relay, { install, keys, file, db, ud }, extra = {}) {
  return createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: install }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    getDb: () => db,
    userDataDir: path.join(BASE, ud),
    getAccounts: () => ({ accounts: [] }),
    getSettings: () => ({}),
    applyOptions: { applyRoster: false, applySettings: false },
    heartbeatMs: 864e5, pollMs: 864e5, quietMs: 6e5, minIntervalMs: 0,
    ...extra,
  });
}
const posts = (db) => db.prepare('SELECT COUNT(*) n FROM posts').get().n;
const commits = (relay) => relay.calls.filter((c) => c === 'rpc:edition_commit').length;
const noTimers = { setInterval: () => ({ unref() {} }), clearInterval: () => {} };

function setup(tag) {
  const kW = generateDeviceKeys('W');
  const kR = generateDeviceKeys('R');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true },
    'install-R': { id: 'dev-R', publicKey: kR.signPub, writer: false },
  } });
  const W = freshDb(`${tag}-w`);
  const R = freshDb(`${tag}-r`);
  W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  const ins = W.db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 12; i += 1) ins.run('acct-x', 'tiktok', 'tiktok', `p${i}`, `ck-p${i}`, NOW);
  return { relay, kW, kR, W, R };
}
const flagsFor = (relay, install, ud, appVersion = '1.8.5') => createOrgFlags({
  relay, getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: install }),
  userDataDir: path.join(BASE, ud), appVersion, timers: noTimers,
});

test('publish_paused: the writer publishes nothing; clearing it publishes', async () => {
  const { relay, kW, W, R } = setup('pub');
  const fW = flagsFor(relay, 'install-W', 'pub-W');
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'pub-W' }, { pauseGate: () => fW.pauseGate() });
  try {
    relay.safety.flags.flags = { publish_paused: true };
    await fW.refresh();
    await sW.start();
    const r = await sW.publishNow();
    assert.equal(r.status, 'skipped');
    assert.equal(r.reason, 'paused');
    assert.equal(r.code, 'E_SYNC_PUBLISH_PAUSED');
    assert.equal(commits(relay), 0);
    relay.safety.flags.flags = {};
    await fW.refresh();
    assert.equal((await sW.publishNow()).status, 'ok');
    assert.ok(commits(relay) >= 1);
  } finally { await sW.stop(); W.db.close(); R.db.close(); }
});

test('receive_paused: the reader applies nothing until the switch clears', async () => {
  const { relay, kW, kR, W, R } = setup('recv');
  const fR = flagsFor(relay, 'install-R', 'recv-R');
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'recv-W' });
  const sR = svc(relay, { install: 'install-R', keys: kR, ...R, ud: 'recv-R' }, { pauseGate: () => fR.pauseGate() });
  try {
    await sW.start();
    assert.equal((await sW.publishNow()).status, 'ok');
    relay.safety.flags.flags = { receive_paused: true };
    await fR.refresh();
    await sR.start();
    await sR.checkNow();
    assert.equal(posts(R.db), 0, 'nothing applied while paused');
    relay.safety.flags.flags = { receive_paused: null };
    await fR.refresh();
    await sR.checkNow();
    assert.equal(posts(R.db), 12);
  } finally { await sW.stop(); await sR.stop(); W.db.close(); R.db.close(); }
});

test('min_app_version above this Mac pauses both directions with E_SYNC_APP_TOO_OLD (through the safety-wiring seam)', async () => {
  const { relay, kW, W, R } = setup('ver');
  // quietMs 5: a debounced publish fires during the test and must find sharing paused too.
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'ver-W' }, { pauseGate: () => wiring.pauseGate(), quietMs: 5 });
  const h = wiring.attach({
    relay, getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-W' }), service: sW,
    userDataDir: path.join(BASE, 'ver-W'), appVersion: '1.8.0', autoStart: false, journal: { record() {} }, timers: noTimers,
  });
  try {
    relay.safety.flags.flags = { min_app_version: '1.9' };
    await h.orgFlags.refresh();
    await sW.start();
    const r = await sW.publishNow();
    assert.equal(r.code, 'E_SYNC_APP_TOO_OLD');
    assert.equal(commits(relay), 0);
    sW.notifyDataChanged();
    await new Promise((r) => setTimeout(r, 120)); // the start's own scheduled publish has fired by now
    assert.equal(commits(relay), 0, 'a scheduled publish finds sharing paused as well');
    assert.equal(wiring.flags().versionBehind, true);
    relay.safety.flags.flags = { min_app_version: '1.7.9' };
    await h.orgFlags.refresh();
    assert.equal(wiring.pauseGate(), null);
    assert.equal((await sW.publishNow()).status, 'ok');
  } finally { h.detach(); await sW.stop(); W.db.close(); R.db.close(); }
});
