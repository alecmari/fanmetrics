'use strict';

// fix16 sync-role: role transitions in the edition sync service.
//   edition-read-r2-1   a demoted writer never loses captures it did not publish
//                       (hold + backup), and a not_writer publish answer swaps the
//                       role at once instead of after the 6 h beat.
//   roles-welcome-r2-5  a reader that changes org drops the old org's received
//                       data and cursor before receiving the new org's editions.
//   edition-read-r2-3   a stopped service applies nothing more; the host waits for
//                       the in-flight receive before building the next service.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-sync-role');
installElectronStub(BASE);

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { createEditionSyncHost } = require('../electron/v2/sync/edition-sync-host');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };
let n = 0;
function freshDb(tag) {
  const f = path.join(BASE, `${tag}-${++n}.db`);
  bootstrap(f); closeDatabase();
  const db = new DatabaseSync(f);
  db.exec('PRAGMA foreign_keys = ON');
  return { file: f, db };
}
const addAccount = (db, id) => db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
const addPost = (db, acct, ext) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
const postIds = (db) => db.prepare('SELECT external_post_id AS e FROM posts ORDER BY id').all().map((r) => r.e);

function service(relay, { install, keys, file, db, ud, identity, extra }) {
  return createEditionSyncService({
    ...(extra || {}),
    relay,
    getIdentity: async () => (identity ? identity() : { signedIn: true, orgId: relay.orgId, installId: install }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    getDb: () => db,
    userDataDir: path.join(BASE, ud),
    getAccounts: () => ({ accounts: [] }),
    getSettings: () => ({}),
    applyOptions: APPLY,
    heartbeatMs: 24 * 60 * 60 * 1000, // no beat during the test: the role must move without one
    pollMs: 24 * 60 * 60 * 1000,
    quietMs: 10 * 60 * 1000,
    minIntervalMs: 0,
  });
}

async function handoffPair(ud) {
  const kA = generateDeviceKeys('A');
  const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: {
    'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true },
    'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false },
  } });
  const A = freshDb('A');
  const B = freshDb('B');
  for (const id of ['acct-x', 'acct-y']) addAccount(A.db, id);
  addPost(A.db, 'acct-x', 'x1'); addPost(A.db, 'acct-y', 'y1');
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${ud}-A` });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${ud}-B` });
  await sA.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  await sB.checkNow();
  return { relay, A, B, sA, sB };
}

test('edition-read-r2-1: a demoted writer keeps its unpublished captures (hold + backup) until released', async () => {
  const { relay, A, sA, sB } = await handoffPair('ho');
  // The owner moves the writer to B; A captures before it hears about it.
  relay.devices.get('install-A').writer = false;
  relay.devices.get('install-B').writer = true;
  addPost(A.db, 'acct-x', 'x-late-A');
  // A's next publish meets device_touch's not_writer: the role moves now, not in 6 h.
  const pa = await sA.publishNow();
  assert.equal(pa.reason, 'not_writer');
  assert.equal(await sA.role(), 'reader');
  await sB.refreshRole();
  assert.equal(await sB.role(), 'writer');
  assert.equal((await sB.publishNow()).status, 'ok');

  const c = await sA.checkNow();
  assert.deepEqual(c, { status: 'skipped', reason: 'unpublished_local_changes' });
  assert.ok(postIds(A.db).includes('x-late-A'), 'the unpublished capture is still there');
  const hold = sA.status().demotionHold;
  assert.ok(hold, 'status shows the hold');
  assert.deepEqual(hold.partitions, ['artist:acct-x']);
  assert.ok(hold.backupPath && fs.existsSync(hold.backupPath), 'a backup of the database was written');
  const bk = new DatabaseSync(hold.backupPath, { readOnly: true });
  assert.ok(bk.prepare("SELECT 1 FROM posts WHERE external_post_id = 'x-late-A'").get(), 'the backup holds the capture');
  bk.close();

  // The user chooses the team's data: the receiver runs, the backup stays.
  const rel = sA.releaseDemotionHold();
  assert.equal(rel.released, true);
  const c2 = await sA.checkNow();
  assert.notEqual(c2.reason, 'unpublished_local_changes');
  assert.equal(sA.status().demotionHold, null);
  assert.ok(fs.existsSync(hold.backupPath));
  sA.stop(); sB.stop();
});

test('edition-read-r2-1: a writer with everything published becomes a reader without a hold', async () => {
  const { relay, A, sA, sB } = await handoffPair('clean');
  relay.devices.get('install-A').writer = false;
  relay.devices.get('install-B').writer = true;
  await sA.refreshRole();
  await sB.refreshRole();
  await sB.publishNow();
  const c = await sA.checkNow();
  assert.notEqual(c.reason, 'unpublished_local_changes');
  assert.equal(sA.status().demotionHold, null);
  assert.deepEqual(postIds(A.db), ['x1', 'y1']);
  sA.stop(); sB.stop();
});

async function orgWithEdition(tag, acct, startAt) {
  const k = generateDeviceKeys(tag);
  const relay = createFakeEditionRelay({ startAt, devices: {
    'install-w': { id: `dev-w-${tag}`, publicKey: k.signPub, writer: true },
    'install-r': { id: `dev-r-${tag}`, publicKey: 'x', writer: false },
  } });
  const w = freshDb(`${tag}-w`);
  addAccount(w.db, acct);
  addPost(w.db, acct, `p-${acct}`);
  const pub = createEditionPublisher({
    relay, getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => k.signPrivPkcs8, sourceDbPath: w.file, recordBuilt: (r) => build.recordBuiltEdition(w.db, r),
    workDir: path.join(BASE, `${tag}-wwork-${n}`), getAccounts: () => ({ accounts: [{ id: acct, name: acct, platforms: {} }] }), getSettings: () => ({}),
  });
  await pub.publishNow();
  return relay;
}

test('roles-welcome-r2-5: switching org drops the old org\'s received data and cursor', async () => {
  const A = await orgWithEdition('A', 'acct-a', '2026-09-30T10:00:00.000Z');
  const B = await orgWithEdition('B', 'acct-b', '2026-09-29T10:00:00.000Z'); // B's heads are OLDER than A's cursor
  const ident = { orgId: A.orgId };
  const router = {
    rpc: (name, p) => (p.p_org_id === A.orgId ? A : B).rpc(name, p),
    storage: { download: (bucket, p) => (p.startsWith(A.orgId) ? A : B).storage.download(bucket, p) },
  };
  const r = freshDb('reader');
  const opts = { install: 'install-r', keys: { signPrivPkcs8: null }, ...r, ud: 'orgswitch', identity: () => ({ signedIn: true, orgId: ident.orgId, installId: 'install-r' }) };
  const s1 = service(router, opts);
  await s1.start();
  await s1.checkNow();
  assert.deepEqual(r.db.prepare('SELECT id FROM accounts').all().map((x) => x.id), ['acct-a']);
  await s1.stop();

  ident.orgId = B.orgId; // the boss redeems the invite for the right org
  const s2 = service(router, opts);
  await s2.start();
  const c = await s2.checkNow();
  assert.ok(['ok', 'partial'].includes(c.status), JSON.stringify(c));
  assert.deepEqual(r.db.prepare('SELECT id FROM accounts').all().map((x) => x.id), ['acct-b'], 'only the new org\'s artists');
  assert.deepEqual(postIds(r.db), ['p-acct-b']);
  const parts = r.db.prepare('SELECT partition FROM edition_reader_state ORDER BY partition').all().map((x) => x.partition);
  assert.deepEqual(parts, ['artist:acct-b', 'org']);
  await s2.stop();
});

test('edition-read-r2-3: sign-out during a download applies nothing more and the host waits for it', async () => {
  const A = await orgWithEdition('A2', 'acct-a2', '2026-09-30T10:00:00.000Z');
  let release = null;
  let slow = true;
  const router = {
    rpc: (name, p) => A.rpc(name, p),
    storage: { download: async (bucket, p) => {
      if (slow && !p.includes(`${A.orgId}/org/`)) await new Promise((res) => { release = res; });
      return A.storage.download(bucket, p);
    } },
  };
  let signedIn = true;
  const r = freshDb('race');
  const ud = path.join(BASE, 'race-ud');
  const host = createEditionSyncHost({
    loadSettings: () => ({ editionSync: true }),
    describeRelayConfig: () => ({ ok: true }),
    hasSession: async () => signedIn,
    buildService: (hooks) => createEditionSyncService({
      relay: router, getIdentity: async () => ({ signedIn, orgId: A.orgId, installId: 'install-r' }),
      getDb: () => r.db, userDataDir: ud, sourceDbPath: r.file, getAccounts: () => ({ accounts: [] }), getSettings: () => ({}), applyOptions: APPLY, ...hooks,
    }),
  });
  await host.reconcile();
  for (let i = 0; i < 50 && !release; i++) await new Promise((res) => setTimeout(res, 10));
  assert.ok(release, 'the artist download is in flight');
  signedIn = false;
  let settled = false;
  const stopping = host.reconcile().then(() => { settled = true; });
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(settled, false, 'the host waits for the receive in flight');
  slow = false;
  release();
  await stopping;
  assert.equal(host.isRunning(), false);
  const applied = r.db.prepare('SELECT partition FROM edition_reader_state ORDER BY partition').all().map((x) => x.partition);
  assert.deepEqual(applied, ['org'], 'the artist edition downloaded after sign-out was not applied');
  assert.deepEqual(postIds(r.db), []);
});

// critic C1: rows this Mac RECEIVED from the team are not "never published".
test('C1: a former writer that already received the team\'s editions is not held after demotion.json is lost', async () => {
  const { relay, A, B, sA, sB } = await handoffPair('upg');
  relay.devices.get('install-A').writer = false;
  relay.devices.get('install-B').writer = true;
  await sA.refreshRole(); await sB.refreshRole();
  addPost(B.db, 'acct-y', 'y-late-B');
  assert.equal((await sB.publishNow()).status, 'ok');
  await sA.checkNow();
  assert.ok(postIds(A.db).includes('y-late-B'));
  await sA.stop();
  // A pre-fix 1.6 install (or a lost / corrupt sidecar): no demotion.json.
  fs.rmSync(path.join(BASE, 'upg-A', 'editions', 'demotion.json'), { force: true });
  const sA2 = service(relay, { install: 'install-A', keys: { signPrivPkcs8: null }, ...A, ud: 'upg-A' });
  await sA2.start();
  addPost(B.db, 'acct-y', 'y-late-B2');
  await sB.publishNow();
  const c = await sA2.checkNow();
  assert.notEqual(c.reason, 'unpublished_local_changes', JSON.stringify(c));
  assert.equal(sA2.status().demotionHold, null);
  assert.ok(postIds(A.db).includes('y-late-B2'), 'the team\'s new capture arrives');
  assert.equal(fs.existsSync(path.join(BASE, 'upg-A', 'editions', 'demotion-backups')), false, 'no backup for a false alarm');
  await sA2.stop(); await sB.stop();
});

// critic C4: a failed demotion.json write never re-runs the check and backup
// every cycle, and old demotion backups are pruned to the newest few.
test('C4: a held reader backs up once even when demotion.json cannot be written; backups are pruned', async () => {
  const { relay, A, sA, sB } = await handoffPair('c4');
  const dir = path.join(BASE, 'c4-A', 'editions');
  const backups = path.join(dir, 'demotion-backups');
  fs.mkdirSync(backups, { recursive: true });
  for (const d of ['2000-01-01', '2000-01-02', '2000-01-03', '2000-01-04']) fs.writeFileSync(path.join(backups, `before-reader-${d}T00-00-00-000Z.sqlite`), 'old');
  relay.devices.get('install-A').writer = false;
  relay.devices.get('install-B').writer = true;
  addPost(A.db, 'acct-x', 'x-late-A');
  await sB.refreshRole();
  fs.rmSync(path.join(dir, 'demotion.json'), { force: true });
  fs.mkdirSync(path.join(dir, 'demotion.json')); // the sidecar cannot be written
  await sA.refreshRole();
  assert.equal(await sA.role(), 'reader');
  for (let i = 0; i < 3; i += 1) assert.equal((await sA.checkNow()).reason, 'unpublished_local_changes');
  const left = fs.readdirSync(backups).sort();
  assert.equal(left.length, 3, `newest 3 kept: ${left}`);
  assert.equal(left.filter((f) => !f.startsWith('before-reader-2000-')).length, 1, 'exactly one new backup across three cycles');
  assert.ok(postIds(A.db).includes('x-late-A'));
  await sA.stop(); await sB.stop();
});
