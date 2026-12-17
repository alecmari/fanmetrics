'use strict';

// 1.8.3 review D4: publish_paused and receive_paused are independent.
//   publish_paused   stops publishing only: readers still receive the last good copy
//   receive_paused   stops receiving only: the main computer still publishes
//   min_app_version  still pauses both directions
// Fake relay (0010 + 0015 semantics), temp databases, no network, no Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('r183-pause-directions');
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

test('org-flags pauseGate names the direction each switch pauses', async () => {
  const { relay } = setup('dir');
  const f = flagsFor(relay, 'install-R', 'dir-R', '1.8.0');
  relay.safety.flags.flags = { publish_paused: true };
  await f.refresh();
  assert.equal(f.pauseGate().code, 'E_SYNC_PUBLISH_PAUSED');
  assert.equal(f.pauseGate().publish, true);
  assert.equal(f.pauseGate().receive, false);
  relay.safety.flags.flags = { receive_paused: true };
  await f.refresh();
  assert.equal(f.pauseGate().code, 'E_SYNC_RECEIVE_PAUSED');
  assert.equal(f.pauseGate().publish, false);
  assert.equal(f.pauseGate().receive, true);
  relay.safety.flags.flags = { publish_paused: true, receive_paused: true };
  await f.refresh();
  assert.deepEqual([f.pauseGate().publish, f.pauseGate().receive], [true, true]);
  relay.safety.flags.flags = { min_app_version: '1.9' };
  await f.refresh();
  assert.equal(f.pauseGate().code, 'E_SYNC_APP_TOO_OLD');
  assert.deepEqual([f.pauseGate().publish, f.pauseGate().receive], [true, true]);
});

test('publish_paused on the team: readers still receive the last good copy', async () => {
  const { relay, kW, kR, W, R } = setup('pubrecv');
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'pubrecv-W' });
  const fR = flagsFor(relay, 'install-R', 'pubrecv-R');
  const sR = svc(relay, { install: 'install-R', keys: kR, ...R, ud: 'pubrecv-R' }, { pauseGate: () => fR.pauseGate() });
  try {
    await sW.start();
    assert.equal((await sW.publishNow()).status, 'ok');
    relay.safety.flags.flags = { publish_paused: true };
    await fR.refresh();
    await sR.start();
    await sR.checkNow();
    assert.equal(posts(R.db), 12, 'a publish pause never stops a reader receiving');
  } finally { await sW.stop(); await sR.stop(); W.db.close(); R.db.close(); }
});

test('receive_paused on the team: the main computer still publishes', async () => {
  const { relay, kW, W, R } = setup('recvpub');
  const fW = flagsFor(relay, 'install-W', 'recvpub-W');
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'recvpub-W' }, { pauseGate: () => fW.pauseGate() });
  try {
    relay.safety.flags.flags = { receive_paused: true };
    await fW.refresh();
    await sW.start();
    const r = await sW.publishNow();
    assert.equal(r.status, 'ok', JSON.stringify(r));
    assert.ok(commits(relay) >= 1, 'a receive pause never stops the main computer publishing');
  } finally { await sW.stop(); W.db.close(); R.db.close(); }
});

test('a gate without direction fields (older wiring) still pauses both directions', async () => {
  const { relay, kW, kR, W, R } = setup('legacy');
  const gate = () => ({ code: 'E_SYNC_PAUSED', reason: 'legacy' });
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'legacy-W' }, { pauseGate: gate });
  const sR = svc(relay, { install: 'install-R', keys: kR, ...R, ud: 'legacy-R' }, { pauseGate: gate });
  try {
    await sW.start();
    assert.equal((await sW.publishNow()).status, 'skipped');
    assert.equal(commits(relay), 0);
    await sR.start();
    await sR.checkNow();
    assert.equal(posts(R.db), 0);
  } finally { await sW.stop(); await sR.stop(); W.db.close(); R.db.close(); }
});
