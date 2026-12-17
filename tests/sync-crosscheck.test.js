'use strict';

// Release 18 lane H2: electron/v2/sync/crosscheck.js + crosscheck-worker.js.
// Two devices (writer W, reader R) on the fake relay (0015 sync_counts_report /
// sync_crosscheck semantics) with REAL edition sync services and databases:
//   - the counts and hashes are computed in a worker thread (threadId != main);
//   - match after a clean apply; then injected drift gives each verdict:
//     behind, local_change, count_drift, hash_drift, missing;
//   - only counts / hashes / codes are posted (no row values);
//   - the result is cached for SYNC.CROSSCHECK; { force:true } runs it now;
//   - signed out / standing off: nothing is computed or posted.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { threadId } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('sync-crosscheck');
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
const { createCrosscheck, localDay } = require('../electron/v2/sync/crosscheck');
const wiring = require('../electron/v2/sync/safety-wiring');
const { registerSyncHealthHandlers } = require('../electron/ipc/sync-health-handlers');
const { CHANNELS } = require('../electron/ipc-contract');

const NOW = '2026-10-01T00:00:00Z';
const DEV_W = '0000000a-0000-4000-8000-00000000000a';
const DEV_R = '0000000b-0000-4000-8000-00000000000b';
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
function svc(relay, { install, keys, file, db, ud }) {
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
  });
}
const insPost = (db, acct, id) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acct, 'tiktok', 'tiktok', id, `ck-${id}`, NOW);

async function world(tag) {
  const kW = generateDeviceKeys('W');
  const kR = generateDeviceKeys('R');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: DEV_W, publicKey: kW.signPub, writer: true, label: 'MacBook' },
    'install-R': { id: DEV_R, publicKey: kR.signPub, writer: false, label: 'Mac mini' },
  } });
  const W = freshDb(`${tag}-w`);
  const R = freshDb(`${tag}-r`);
  for (const [id, name] of [['acct-x', 'X'], ['acct-y', 'Y']]) W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, name, NOW, NOW);
  for (let i = 0; i < 20; i += 1) insPost(W.db, 'acct-x', `x${i}`);
  for (let i = 0; i < 6; i += 1) insPost(W.db, 'acct-y', `y${i}`);
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: `${tag}-W` });
  const sR = svc(relay, { install: 'install-R', keys: kR, ...R, ud: `${tag}-R` });
  await sW.start(); await sR.start();
  assert.equal((await sW.publishNow()).status, 'ok');
  await sR.checkNow();
  const workerRuns = [];
  const runWorker = async (data) => {
    const r = await require('../electron/v2/sync/crosscheck').runCrosscheckWorker(data);
    workerRuns.push({ role: data.role, threadId: r && r.threadId });
    return r;
  };
  const cc = (install, s, ud, file) => createCrosscheck({
    relay, getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: install }),
    service: s, userDataDir: path.join(BASE, ud), dbPath: file, runWorker,
  });
  const cW = cc('install-W', sW, `${tag}-W`, W.file);
  const cR = cc('install-R', sR, `${tag}-R`, R.file);
  const both = async () => { await cW.run({ force: true }); return cR.run({ force: true }); };
  const close = async () => { await sW.stop(); await sR.stop(); W.db.close(); R.db.close(); };
  return { relay, W, R, sW, sR, cW, cR, both, close, workerRuns, tag };
}
const byLocal = (res, local) => res.partitions.find((p) => p.partition === local);

test('clean apply: every partition matches; the counts were computed in a worker thread', async () => {
  const w = await world('clean');
  try {
    const res = await w.both();
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.role, 'reader');
    assert.ok(res.partitions.length >= 2, JSON.stringify(res.partitions));
    for (const p of res.partitions) assert.equal(p.verdict, 'match', JSON.stringify(p));
    assert.equal(res.verdict, 'match');
    const x = byLocal(res, 'artist:acct-x');
    assert.ok(x && /^artist:[0-9a-f-]{36}$/.test(x.serverKey), 'named by the server key');
    assert.equal(x.local.rows, x.team.rows);
    assert.ok(x.local.rows >= 20);
    // The worker proved: both runs answered from a thread that is not this one.
    assert.equal(w.workerRuns.length, 2);
    for (const r of w.workerRuns) { assert.ok(Number.isInteger(r.threadId)); assert.notEqual(r.threadId, threadId); }
    assert.notEqual(res.worker.threadId, threadId);
    // Posted: allow-listed keys only; counts are integers; hashes are hex; no row value.
    const stored = [...w.relay.safety.counts.values()];
    assert.ok(stored.some((c) => c.device_id === DEV_W && c.role === 'writer'));
    assert.ok(stored.some((c) => c.device_id === DEV_R && c.role === 'reader'));
    for (const c of stored) {
      for (const v of Object.values(c.counts)) assert.ok(Number.isInteger(v));
      for (const k of ['content_hash', 'hold_at_apply', 'hold_now']) if (c[k] !== null) assert.match(c[k], /^[0-9a-f]{64}$/);
    }
    assert.equal(JSON.stringify(stored).includes('x1'), false, 'no post id leaves the Mac');
    // Cached for SYNC.CROSSCHECK.
    const cached = w.cR.cached();
    assert.equal(cached.cached, true);
    assert.equal(cached.day, localDay(Date.now()));
    assert.equal(w.cR.maybeDaily(), null, 'once per local day');
  } finally { await w.close(); }
});

test('injected drift: behind, local_change, count_drift, hash_drift, missing', async () => {
  const w = await world('drift');
  try {
    // local_change: the reader edits artist x itself (its hold hash moves).
    insPost(w.R.db, 'acct-x', 'r-local-1');
    // count_drift on y: the writer's record of what it published says more rows (no local change on R).
    const fpFile = path.join(BASE, 'drift-W', 'editions', 'published-fingerprints.json');
    const fp = JSON.parse(fs.readFileSync(fpFile, 'utf8'));
    fp['artist:acct-y'].tables.posts = (fp['artist:acct-y'].tables.posts || 0) + 3;
    fs.writeFileSync(fpFile, JSON.stringify(fp));
    // hash_drift on org: same seq and counts, other content hash on the writer's record.
    w.W.db.prepare("UPDATE edition_writer_state SET content_hash = ? WHERE partition = 'org'").run('f'.repeat(64));
    let res = await w.both();
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(byLocal(res, 'artist:acct-x').verdict, 'local_change');
    assert.equal(byLocal(res, 'artist:acct-y').verdict, 'count_drift');
    assert.equal(byLocal(res, 'org').verdict, 'hash_drift');
    assert.equal(res.verdict, 'count_drift', 'the worst verdict leads');

    // behind + missing: the writer publishes x again and a new artist z; the reader has not checked.
    w.W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-z', 'Z', NOW, NOW);
    insPost(w.W.db, 'acct-z', 'z1');
    insPost(w.W.db, 'acct-x', 'x-new');
    w.sW.notifyDataChanged();
    assert.equal((await w.sW.publishNow()).status, 'ok');
    res = await w.both();
    assert.equal(byLocal(res, 'artist:acct-x').verdict, 'behind');
    const z = res.partitions.find((p) => p.writer && p.readers.some((r) => r.verdict === 'missing') && p.verdict === 'missing');
    assert.ok(z, JSON.stringify(res.partitions.map((p) => [p.partition, p.verdict])));
    assert.equal(z.local, null, 'the reader has no row for it');
  } finally { await w.close(); }
});

test('SYNC.CROSSCHECK answers the cache; force runs now; signed out / off posts nothing', async () => {
  const w = await world('ipc');
  const h = wiring.attach({ relay: w.relay, getIdentity: async () => ({ signedIn: true, orgId: w.relay.orgId, installId: 'install-R' }), service: w.sR,
    userDataDir: path.join(BASE, 'ipc-R'), dbPath: w.R.file, autoStart: false, journal: { record() {} } });
  const handlers = new Map();
  registerSyncHealthHandlers({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, CHANNELS, validateSender: () => {}, deps: {} });
  const ev = { senderFrame: { url: 'file:///x' } };
  try {
    assert.equal((await handlers.get(CHANNELS.SYNC.CROSSCHECK)(ev)).code, 'E_XCHECK_NOT_RUN');
    const forced = await handlers.get(CHANNELS.SYNC.CROSSCHECK)(ev, { force: true });
    assert.equal(forced.ok, true, JSON.stringify(forced));
    const again = await handlers.get(CHANNELS.SYNC.CROSSCHECK)(ev, {});
    assert.equal(again.cached, true);
    assert.equal(again.partitions.length, forced.partitions.length);
    assert.equal(fs.existsSync(path.join(BASE, 'ipc-R', 'editions', 'crosscheck.json')), true);
  } finally { h.detach(); }
  assert.equal((await handlers.get(CHANNELS.SYNC.CROSSCHECK)(ev, { force: true })).code, 'E_NOT_READY');

  const before = w.relay.calls.length;
  const out = createCrosscheck({ relay: w.relay, getIdentity: async () => ({ signedIn: false }), service: w.sR, userDataDir: path.join(BASE, 'ipc-R2'), dbPath: w.R.file });
  assert.equal((await out.run({ force: true })).code, 'E_IDENTITY_NO_SESSION');
  const off = createCrosscheck({ relay: w.relay, getIdentity: async () => ({ signedIn: true, orgId: w.relay.orgId, installId: 'install-R' }), service: { status: () => ({ role: 'off' }) }, userDataDir: path.join(BASE, 'ipc-R3'), dbPath: w.R.file });
  assert.equal((await off.run({ force: true })).code, 'E_XCHECK_NO_ROLE');
  assert.equal(w.relay.calls.length, before, 'nothing reached the relay');
  await w.close();
});
