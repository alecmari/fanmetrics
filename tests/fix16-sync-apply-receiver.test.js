'use strict';

// fix16 sync-apply: regressions for the reader receive path, from the 1.6
// adversarial break-it sweep. Each test failed on 2089409e.
//   edition-read-r1-1 / edition-write-r2-1  a removed/archived artist never comes back
//   edition-read-r2-2                       switching orgs offers the new org from the start
//   edition-read-r2-4                       a new writer lineage (seq restart) applies
//   edition-read-r1-6 / r2-5                a failed org sidecar is retried, not marked done
// No network, no Electron, no live profile: fake relays and temp DBs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-sync-apply-recv');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };

function freshDb(name) {
  const file = path.join(BASE, name);
  for (const s of ['', '-wal', '-shm']) fs.rmSync(file + s, { force: true });
  bootstrap(file);
  closeDatabase();
  return file;
}
function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function makeWriter(tag, relay, keys, ids) {
  const file = freshDb(`${tag}-w.db`);
  const db = open(file);
  let n = 0;
  const post = (id) => {
    n += 1;
    db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'tiktok', 'tiktok', `${tag}-p${n}`, `${tag}-ck${n}`, NOW);
  };
  for (const id of ids) {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
    post(id);
  }
  const settings = { workspaceName: tag };
  const accounts = { accounts: ids.map((id) => ({ id, name: id, platforms: {} })) };
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    recordBuilt: (r) => build.recordBuiltEdition(db, r),
    workDir: path.join(BASE, `${tag}-work`),
    getAccounts: () => accounts,
    getSettings: () => settings,
  });
  return { db, pub, post, accounts, settings };
}

function devices(keys, writerId) {
  return { 'install-w': { id: writerId, publicKey: keys.signPub, writer: true }, 'install-r': { id: 'dev-r', publicKey: 'x', writer: false } };
}

function makeReader(name, relayRef, extra = {}) {
  const db = open(freshDb(`${name}.db`));
  const recv = createEditionReceiver({
    relay: extra.relay || relayRef,
    getContext: async () => ({ signedIn: true, orgId: (extra.relay || relayRef).orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db,
    statePath: extra.statePath || path.join(BASE, `${name}-state.json`),
    applyOptions: extra.applyOptions || APPLY,
  });
  return { db, recv };
}

const count = (db, sql, ...a) => db.prepare(sql).get(...a).n;

test('edition-read-r1-1: an archived artist stays gone across polls, an org change and a fresh reader', async () => {
  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: devices(keys, 'dev-w') });
  const W = makeWriter('arch', relay, keys, ['acct-a', 'acct-b']);
  await W.pub.publishNow();
  const R = makeReader('arch-r', relay);
  await R.recv.checkNow();
  assert.equal(count(R.db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 1);

  W.db.prepare("UPDATE accounts SET archived_at=? WHERE id='acct-b'").run(NOW);
  W.accounts.accounts = W.accounts.accounts.filter((a) => a.id !== 'acct-b');
  await W.pub.publishNow();
  for (let i = 0; i < 3; i++) {
    await R.recv.checkNow();
    assert.equal(count(R.db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 0, `poll ${i}`);
    assert.equal(count(R.db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-b'"), 0, `poll ${i}`);
  }
  W.settings.workspaceName = 'renamed'; // an org change after the archive
  await W.pub.publishNow();
  await R.recv.checkNow();
  await R.recv.checkNow();
  assert.equal(count(R.db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-b'"), 0, 'no flap after an org change');
  assert.equal(count(R.db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1, 'the kept artist is untouched');

  const N = makeReader('arch-new', relay);
  await N.recv.checkNow();
  assert.equal(count(N.db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-b'"), 0, 'a fresh reader never receives it');
  assert.equal(count(N.db, "SELECT COUNT(*) n FROM edition_reader_state WHERE partition='artist:acct-b'"), 0);
  assert.equal(count(N.db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1);

  // Unarchived: the artist comes back to the org list, and its unchanged head is offered again.
  W.db.prepare("UPDATE accounts SET archived_at=NULL WHERE id='acct-b'").run();
  W.accounts.accounts.push({ id: 'acct-b', name: 'acct-b', platforms: {} });
  await W.pub.publishNow();
  await R.recv.checkNow();
  await R.recv.checkNow();
  assert.equal(count(R.db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 1, 'restored artist returns');
});

test('edition-read-r2-2: after switching orgs the new org applies and the old org artists go', async () => {
  const kA = generateDeviceKeys('wa');
  const kB = generateDeviceKeys('wb');
  const relayB = createFakeEditionRelay({ devices: devices(kB, 'dev-wb'), startAt: '2026-09-29T08:00:00.000Z' });
  const B = makeWriter('orgB', relayB, kB, ['acct-b1']);
  await B.pub.publishNow();
  const relayA = createFakeEditionRelay({ devices: devices(kA, 'dev-wa'), startAt: '2026-09-30T12:00:00.000Z' });
  const A = makeWriter('orgA', relayA, kA, ['acct-a1']);
  for (let i = 0; i < 3; i++) { A.settings.workspaceName = `A${i}`; await A.pub.publishNow(); }
  assert.notEqual(relayA.orgId, relayB.orgId);

  const statePath = path.join(BASE, 'switch-state.json');
  const db = open(freshDb('switch-r.db'));
  const mk = (relay) => createEditionReceiver({
    relay, getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db, statePath, applyOptions: APPLY,
  });
  await mk(relayA).checkNow();
  assert.equal(count(db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-a1'"), 1);

  const res = await mk(relayB).checkNow();
  assert.equal(res.status, 'ok', JSON.stringify(res));
  assert.equal(count(db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-b1'"), 1, 'org B data arrives on the first check');
  assert.equal(count(db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-a1'"), 0, 'org A artists are not shown as B');
});

test('edition-read-r2-4: a new writer lineage whose seqs restart lower still applies', async () => {
  const k1 = generateDeviceKeys('w1');
  const k2 = generateDeviceKeys('w2');
  const relay1 = createFakeEditionRelay({ devices: devices(k1, 'dev-w1'), startAt: '2026-09-01T00:00:00.000Z' });
  const W1 = makeWriter('old', relay1, k1, ['acct-x']);
  const statePath = path.join(BASE, 'lineage-state.json');
  const db = open(freshDb('lineage-r.db'));
  const mk = (relay) => createEditionReceiver({
    relay, getContext: async () => ({ signedIn: true, orgId: relay1.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db, statePath, applyOptions: APPLY,
  });
  const r1 = mk(relay1);
  for (let d = 0; d < 4; d++) { W1.post('acct-x'); await W1.pub.publishNow(); await r1.checkNow(); }
  assert.equal(db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition='artist:acct-x'").get().applied_seq, 4);

  // Same org, the writer rebuilt on a fresh profile against a fresh server: seqs restart at 1.
  const relay2 = createFakeEditionRelay({ devices: devices(k2, 'dev-w2'), startAt: '2026-10-01T00:00:00.000Z', orgId: relay1.orgId });
  const W2 = makeWriter('new', relay2, k2, ['acct-x']);
  for (let i = 0; i < 7; i++) W2.post('acct-x');
  await W2.pub.publishNow();
  const res = await mk(relay2).checkNow();
  const artist = res.results.find((q) => q.partition !== 'org');
  assert.equal(artist && artist.status, 'applied', JSON.stringify(res.results));
  assert.equal(count(db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-x'"), 8);
});

test('edition-read-r1-6 / r2-5: an org sidecar that fails is retried on the next check', async () => {
  const keys = generateDeviceKeys('ws');
  const relay = createFakeEditionRelay({ devices: devices(keys, 'dev-ws') });
  const W = makeWriter('side', relay, keys, ['acct-s']);
  await W.pub.publishNow();
  let calls = 0;
  let mode = 'throw';
  const applyOptions = {
    applySettings: false,
    applyRoster: async () => {
      calls += 1;
      if (mode === 'throw') throw new Error('EBUSY: accounts.json locked');
      if (mode === 'blocked') return { ok: false, count: 0 };
      return { ok: true, count: 1 };
    },
  };
  const R = makeReader('side-r', relay, { applyOptions });
  const first = await R.recv.checkNow();
  assert.equal(first.results.find((q) => q.partition === 'org').code, 'E_EDITION_SIDECAR');
  assert.ok(R.recv.status().lastError, 'status does not read up to date');

  mode = 'blocked'; // accounts.json pending corruption acknowledgment: ok:false, no throw
  const second = await R.recv.checkNow();
  assert.equal(second.results.find((q) => q.partition === 'org').code, 'E_EDITION_SIDECAR');

  mode = 'ok';
  const third = await R.recv.checkNow();
  assert.equal(third.results.find((q) => q.partition === 'org').status, 'applied');
  assert.equal(calls, 3, 'the roster sidecar ran on every check until it succeeded');
  assert.equal(R.recv.status().lastError, null);
  const row = R.db.prepare("SELECT content_hash FROM edition_reader_state WHERE partition='org'").get();
  assert.doesNotMatch(row.content_hash, /^pending:/);

  await R.recv.checkNow();
  assert.equal(calls, 3, 'once done, it is not re-run');
});
