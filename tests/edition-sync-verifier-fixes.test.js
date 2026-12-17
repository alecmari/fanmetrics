'use strict';

// Regression tests for the sync verifier's findings on the published-editions
// sync (PLAN-SYNC-1.7, 2026-09-30). Every test here failed on the code before
// the fix. No network, no Electron, no live profile: fake relays and temp DBs.
//
//   D1  role comes from the server (device_touch), unknown = off, a writer never
//       applies its own head, a role flip swaps the running components
//   D2  after a writer Restore the next seq is above the server head and the
//       committed object is never overwritten
//   R1  a busy database leaves foreign keys ON on the app handle
//   R2  a restored reader DB with older applied seqs re-applies (DB is the truth)
//   R3  covers are written only when their bytes match the signed manifest hash

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('edition-verifier-fixes');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { createEditionSyncService, resetAfterRestore } = require('../electron/v2/sync/edition-sync-service');
const covers = require('../electron/v2/sync/edition-covers');
const coverProtocol = require('../electron/cover-protocol');

const APPLY_OPTS = { applyRoster: false, applySettings: false };
const ACCOUNTS = { accounts: [] };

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

// A writer DB whose org edition changes whenever the settings sidecar does.
function makeWriter(name, keys, relay, extra = {}) {
  const file = freshDb(name);
  const settings = { workspaceName: 'A' };
  const db = open(file);
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    recordBuilt: (r) => build.recordBuiltEdition(db, r),
    workDir: path.join(BASE, `${name}-work`),
    listPartitions: () => [build.ORG_PARTITION],
    getAccounts: () => ACCOUNTS,
    getSettings: () => settings,
    ...extra,
  });
  return { file, db, settings, pub };
}

// ---- D1 ------------------------------------------------------------------------

test('D1: a signed-in Mac whose standing is unknown neither receives nor publishes', async () => {
  const dir = path.join(BASE, 'd1-unknown');
  const calls = [];
  const relay = {
    // device_touch answers without evidence_writer: the standing stays unknown
    rpc: async (name) => { calls.push(name); return name === 'device_touch' ? {} : []; },
    storage: { download: async () => { calls.push('download'); return Buffer.alloc(0); }, list: async () => [], upload: async () => { calls.push('upload'); }, remove: async () => [] },
  };
  const svc = createEditionSyncService({
    relay,
    // the old wiring's controller-derived isWriter:false must NOT make it a reader
    getIdentity: async () => ({ signedIn: true, orgId: 'o', installId: 'i', isWriter: false }),
    getDb: () => null,
    userDataDir: dir,
    sourceDbPath: path.join(dir, 'x.sqlite'),
    recordBuilt: () => {},
  });
  try {
    await svc.start();
    assert.equal(await svc.role(), 'off');
    const r = await svc.checkNow();
    assert.equal(r.status, 'skipped');
    assert.equal(r.reason, 'role_unknown');
    svc.notifyDataChanged();
    await new Promise((res) => setTimeout(res, 20));
    assert.ok(!calls.includes('edition_heads_since'), 'never asked for heads');
    assert.ok(!calls.includes('download') && !calls.includes('upload'));
    assert.equal(svc.status().role, 'off');
  } finally {
    svc.stop();
  }
});

test('D1: the designated writer never applies its own head (selfapply)', async () => {
  const keys = generateDeviceKeys('owner mac');
  const relay = createFakeEditionRelay({ devices: { 'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true } } });
  const w = makeWriter('d1-self.sqlite', keys, relay);
  const pub = await w.pub.publishNow();
  assert.equal(pub.committed.length, 1, JSON.stringify(pub));
  // After the publish a sweep lands locally (not yet published).
  w.db.exec("INSERT INTO edition_writer_state (partition, seq, content_hash, file_sha256, size_bytes, writer_head, built_at) VALUES ('probe', 1, 'x', 'y', 1, 'z', 'now')");
  const downloadsBefore = relay.calls.filter((c) => c === 'download:editions').length;

  // Through the service: the server says writer -> the receiver never runs.
  const svc = createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: false }),
    getSigningKey: async () => keys.signPrivPkcs8,
    getDb: () => w.db,
    userDataDir: path.join(BASE, 'd1-self-ud'),
    sourceDbPath: w.file,
    recordBuilt: () => {},
    listPartitions: () => [],
    applyOptions: APPLY_OPTS,
  });
  try {
    await svc.start();
    assert.equal(await svc.role(), 'writer');
    assert.equal((await svc.checkNow()).reason, 'is_writer');
  } finally { svc.stop(); }

  // Belt and braces: even a receiver told it is a reader refuses a head that
  // this device signed (writer_device_id === this device's server id).
  const recv = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-w' }),
    getDb: () => w.db,
    statePath: path.join(BASE, 'd1-self-state.json'),
    applyOptions: APPLY_OPTS,
  });
  const r = await recv.checkNow();
  assert.equal(r.results[0].code, 'E_EDITION_SELF_HEAD', JSON.stringify(r));
  // ...and one whose context says it is the writer does nothing at all.
  const recv2 = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: true }),
    getDb: () => w.db,
    statePath: path.join(BASE, 'd1-self-state2.json'),
  });
  assert.equal((await recv2.checkNow()).reason, 'is_writer');
  assert.equal(relay.calls.filter((c) => c === 'download:editions').length, downloadsBefore, 'nothing downloaded');
  assert.ok(w.db.prepare("SELECT 1 FROM edition_writer_state WHERE partition = 'probe'").get(), 'local row survives');
  w.db.close();
});

test('D1: a role flip on the heartbeat swaps receiver and publisher', async () => {
  const keys = generateDeviceKeys('mini');
  const relay = createFakeEditionRelay({ devices: { 'install-m': { id: 'dev-m', publicKey: keys.signPub, writer: false } } });
  const timers = [];
  const clock = {
    now: () => Date.now(),
    setInterval: (fn, ms) => { const h = { fn, ms, cleared: false, unref() {} }; timers.push(h); return h; },
    clearInterval: (h) => { if (h) h.cleared = true; },
    setTimeout: (fn, ms) => { const h = { fn, ms, cleared: false, unref() {} }; timers.push(h); return h; },
    clearTimeout: (h) => { if (h) h.cleared = true; },
  };
  const file = freshDb('d1-flip.sqlite');
  const db = open(file);
  const svc = createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-m' }),
    getSigningKey: async () => keys.signPrivPkcs8,
    getDb: () => db,
    userDataDir: path.join(BASE, 'd1-flip-ud'),
    sourceDbPath: file,
    recordBuilt: () => {},
    applyOptions: APPLY_OPTS,
    clock,
    pollMs: 1000,
    heartbeatMs: 5000,
  });
  try {
    await svc.start();
    assert.equal(svc.status().role, 'reader');
    const receiverTimer = timers.find((t) => t.ms === 1000);
    const heartbeatTimer = timers.find((t) => t.ms === 5000);
    assert.ok(receiverTimer && !receiverTimer.cleared, 'receiver polling');
    // The owner makes this Mac the writer; the next beat learns it.
    relay.devices.get('install-m').writer = true;
    heartbeatTimer.fn();
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(svc.status().role, 'writer');
    assert.ok(receiverTimer.cleared, 'receiver stopped');
    assert.equal(svc.status().publisher.state, 'scheduled', 'publisher armed');
    // And back: the publisher is stopped, the receiver restarts.
    relay.devices.get('install-m').writer = false;
    heartbeatTimer.fn();
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(svc.status().role, 'reader');
    const debounce = timers.filter((t) => t.ms !== 1000 && t.ms !== 5000).pop();
    assert.ok(debounce.cleared, 'publisher debounce cancelled');
    assert.ok(timers.filter((t) => t.ms === 1000 && !t.cleared).length >= 1, 'receiver polling again');
  } finally {
    svc.stop();
    db.close();
  }
});

// ---- D2 ------------------------------------------------------------------------

test('D2: after a writer Restore the next seq is above the server head; the head object is intact', async () => {
  const keys = generateDeviceKeys('owner mac');
  const relay = createFakeEditionRelay({ devices: { 'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true } } });
  const w = makeWriter('d2.sqlite', keys, relay);
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  w.settings.workspaceName = 'one';
  assert.equal((await w.pub.publishNow()).committed.length, 1);
  const backup = w.db.prepare('SELECT * FROM edition_writer_state').all(); // nightly backup at seq 1
  w.settings.workspaceName = 'two';
  assert.equal((await w.pub.publishNow()).committed.length, 1);
  const head2 = { ...relay.heads.get('org') };
  assert.equal(head2.seq, 2);

  // Restore the writer DB's edition state from the backup (seq 1).
  w.db.exec('DELETE FROM edition_writer_state');
  for (const r of backup) {
    w.db.prepare(`INSERT INTO edition_writer_state (${Object.keys(r).join(',')}) VALUES (${Object.keys(r).map(() => '?').join(',')})`).run(...Object.values(r));
  }
  w.settings.workspaceName = 'three';
  const r1 = await w.pub.publishNow();
  assert.deepEqual(r1.failed, [], JSON.stringify(r1));
  assert.equal(relay.heads.get('org').seq, 3, 'committed above the server head');
  assert.equal(sha(relay.objects.get(`editions/${head2.object_path}`)), head2.sha256, 'seq 2 object never overwritten');
  assert.equal(sha(relay.objects.get(`editions/${relay.heads.get('org').object_path}`)), relay.heads.get('org').sha256);
  assert.deepEqual(fs.readdirSync(path.join(BASE, 'd2.sqlite-work', 'pending')).filter((n) => n.endsWith('.json')), [], 'no doomed journal entry left');
  w.settings.workspaceName = 'four';
  const r2 = await w.pub.publishNow();
  assert.deepEqual(r2.failed, []);
  assert.equal(relay.heads.get('org').seq, 4);
  w.db.close();
});

// ---- R1 ------------------------------------------------------------------------

test('R1: a busy database refuses the apply and leaves foreign keys ON', async () => {
  const src = freshDb('r1-src.sqlite');
  const ed = build.buildEdition({ sourceDbPath: src, partition: 'org', outDir: path.join(BASE, 'r1-out'), force: true, accounts: ACCOUNTS, settings: {} });
  const rd = freshDb('r1-reader.sqlite');
  const db = open(rd);
  const other = new DatabaseSync(rd);
  other.exec('BEGIN IMMEDIATE'); // another handle holds the write lock
  try {
    const res = await applyEdition(db, ed.filePath, APPLY_OPTS);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'E_EDITION_BUSY');
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
  } finally {
    other.exec('ROLLBACK');
    other.close();
    db.close();
  }
});

// ---- R2 ------------------------------------------------------------------------

test('R2: a reader restored to older applied seqs re-applies the current heads', async () => {
  const keys = generateDeviceKeys('owner mac');
  const relay = createFakeEditionRelay({ devices: { 'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true } } });
  const w = makeWriter('r2-writer.sqlite', keys, relay);
  const rfile = freshDb('r2-reader.sqlite');
  let rdb = open(rfile);
  const statePath = path.join(BASE, 'r2-ud', 'editions', 'reader-state.json');
  const mkRecv = () => createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => rdb,
    statePath,
    applyOptions: APPLY_OPTS,
  });
  const applied = () => rdb.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'org'").get().applied_seq;

  w.settings.workspaceName = 'one';
  await w.pub.publishNow();
  assert.equal((await mkRecv().checkNow()).status, 'ok');
  assert.equal(applied(), 1);
  rdb.close();
  fs.copyFileSync(rfile, `${rfile}.bak`); // the reader's nightly backup (seq 1)
  rdb = open(rfile);
  w.settings.workspaceName = 'two';
  await w.pub.publishNow();
  await mkRecv().checkNow();
  assert.equal(applied(), 2);

  // Restore the reader DB; the JSON status file still claims seq 2 (no hook ran).
  rdb.close();
  for (const s of ['-wal', '-shm']) fs.rmSync(rfile + s, { force: true });
  fs.copyFileSync(`${rfile}.bak`, rfile);
  rdb = open(rfile);
  assert.equal(applied(), 1);
  const r = await mkRecv().checkNow();
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.equal(applied(), 2, 'the DB, not the JSON cache, decides what is applied');

  // The restore hook also drops the JSON cache.
  assert.ok(fs.existsSync(statePath));
  assert.equal(resetAfterRestore(path.join(BASE, 'r2-ud')), true);
  assert.equal(fs.existsSync(statePath), false);
  rdb.close();
  w.db.close();
});

test('R2: backup restore calls the onRestored hook after the swap', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'backup-service.js'), 'utf8');
  assert.match(src, /onRestored: \(\) => lazy\(\(\) => require\('\.\/v2\/sync\/edition-sync-service'\)[\s\S]{0,80}\.resetAfterRestore\(/);
  assert.match(src, /fs\.renameSync\(staging, dbFile\);[\s\S]{0,400}deps\.onRestored\(\)/);
});

// ---- R3 ------------------------------------------------------------------------

test('R3: covers are written only when their bytes match the signed manifest', async () => {
  const ud = path.join(BASE, 'r3-ud');
  const urls = ['https://x.test/a.jpg', 'https://x.test/b.jpg', 'https://x.test/c.jpg'];
  const [ka, kb, kc] = urls.map((u) => coverProtocol.coverKey(u));
  const good = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(64)]);
  const evil = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(64)]);
  const sha = crypto.createHash('sha256').update(good).digest('hex');
  const stored = { [ka]: good, [kb]: evil, [kc]: good };
  const db = { prepare: () => ({ all: () => urls.map((u) => ({ payload_json: JSON.stringify({ artworkUrl: u }) })) }) };
  const relay = {
    storage: {
      list: async () => Object.keys(stored).map((k) => ({ name: `${k}-${sha.slice(0, 16)}.jpg` })),
      download: async (_b, p) => stored[p.split('/').pop().slice(0, 40)],
    },
  };
  const r = await covers.receiveCovers({
    relay, db, userDataDir: ud, orgId: 'o', scopeId: 's', accountId: 'acc',
    expected: { [ka]: { sha256: sha, ext: 'jpg' }, [kb]: { sha256: sha, ext: 'jpg' } }, // kc not signed
  });
  assert.deepEqual(r.downloaded, [ka]);
  assert.deepEqual(r.mismatched, [kb]);
  assert.deepEqual(r.unverified, [kc]);
  assert.ok(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(ka), ud));
  assert.equal(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(kb), ud), null);
  assert.equal(coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(kc), ud), null);
});

test('R3: cover sha256s ride in the signed manifest, not in the data content hash', () => {
  const { contentHash, artistExtras } = build._internal;
  const tables = { t: { sha256_canonical: 'x', rows: 1 } };
  const a = contentHash('artist:1', tables, artistExtras(null, { ['a'.repeat(40)]: { sha256: '1'.repeat(64), ext: 'jpg' } }));
  const b = contentHash('artist:1', tables, artistExtras(null, { ['a'.repeat(40)]: { sha256: '2'.repeat(64), ext: 'jpg' } }));
  assert.equal(a, b, 'cover hashes do not change the data content hash');
  assert.equal(a, contentHash('artist:1', tables, null));
});
