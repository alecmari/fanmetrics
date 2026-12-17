'use strict';

// Release 18 sync safety net (integrator follow-up 5): electron/v2/sync/safety-wiring.js
//   - beforeApply makes at most ONE "Before team update" copy per receive cycle
//     (the base and the service receiver both call it; the second call within
//     the window merges its heads into the copy's sidecar);
//   - a skipped / failed / throwing copy is journalled E_SNAPSHOT_SKIPPED and
//     never blocks the apply;
//   - isDeclined reads backup-service's declined heads; APPLY_DECLINED clears
//     one, forgets the receivers' skip and starts a check;
//   - SHRINK_ACCEPT / SHRINK_KEEP / PUBLISH_ANYWAY reach the service / publisher;
//   - acceptShrink on the real EditionSyncService checks right after.
// No network, no Electron, temp folders and DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('sync-safety-wiring');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const wiring = require('../electron/v2/sync/safety-wiring');
const bk = require('../electron/v2/db/backup');
const backupService = require('../electron/backup-service');
const publisherMod = require('../electron/v2/sync/edition-publisher');
const { registerSyncRestoreHandlers } = require('../electron/ipc/sync-restore-handlers');
const { CHANNELS } = require('../electron/ipc-contract');

let n = 0;
const dirOf = (tag) => { n += 1; const d = path.join(BASE, `${tag}-${n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const tick = () => new Promise((r) => setImmediate(r));

function memJournal() {
  const entries = [];
  return { entries, record: (e) => { entries.push(e); return { ok: true }; } };
}
// A backup service whose copies are real files with real sidecars (what
// backup-service writes), so the sidecar merge is checked on disk.
function fakeBackup(dir, answer = null) {
  const calls = [];
  return {
    calls,
    takePreApplySnapshot: async (arg) => {
      calls.push(arg);
      if (answer) return typeof answer === 'function' ? answer(arg) : answer;
      const p = path.join(dir, `20261027-1200${calls.length}0-pre-apply.sqlite`);
      fs.writeFileSync(p, 'copy');
      fs.writeFileSync(bk.preApplySidecarPath(p), JSON.stringify({ heads: arg.heads, role: arg.role, appVersion: arg.appVersion, at: '2026-10-27T12:00:00.000Z' }));
      return { ok: true, path: p, name: path.basename(p) };
    },
  };
}
const H = (pk, seq, sha = `sha-${pk}-${seq}`) => ({ partition_key: pk, seq, sha256: sha });

test('beforeApply: one copy per receive cycle; the second receiver\'s heads are merged into its sidecar', async () => {
  const dir = dirOf('snap');
  const b = fakeBackup(dir);
  let t = 1000;
  const j = memJournal();
  const h = wiring.attach({ service: { status: () => ({ role: 'reader' }) }, backupService: () => b, journal: j, now: () => t, appVersion: '1.8.5' });
  try {
    await wiring.beforeApply({ heads: [H('artist:a', 3)] }); // base receiver
    t += 1200;
    await wiring.beforeApply({ heads: [H('artist:a:spotify', 7), H('artist:a', 3)] }); // service receiver, same cycle
    assert.equal(b.calls.length, 1, 'one copy for the cycle');
    assert.deepEqual(b.calls[0].heads, [{ serverKey: 'artist:a', seq: 3, sha256: 'sha-artist:a-3' }]);
    assert.equal(b.calls[0].role, 'reader');
    assert.equal(b.calls[0].appVersion, '1.8.5');
    const copy = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.sqlite')));
    const side = bk.readPreApplySidecar(copy);
    assert.deepEqual(side.heads.map((x) => `${x.serverKey}@${x.seq}`).sort(), ['artist:a:spotify@7', 'artist:a@3'], 'restoring it declines both');
    // The next cycle (outside the window) makes its own copy.
    t += wiring.SNAPSHOT_WINDOW_MS + 1;
    await wiring.beforeApply({ heads: [H('artist:a', 4)] });
    assert.equal(b.calls.length, 2);
    assert.equal(j.entries.filter((e) => e.kind === 'pre-apply' && e.code === null).length, 2);
    // Concurrent calls of one cycle still make one copy.
    t += wiring.SNAPSHOT_WINDOW_MS + 1;
    await Promise.all([wiring.beforeApply({ heads: [H('artist:b', 1)] }), wiring.beforeApply({ heads: [H('artist:b:apple', 1)] })]);
    assert.equal(b.calls.length, 3);
  } finally { h.detach(); }
});

test('beforeApply: a skipped, failed or throwing copy is journalled E_SNAPSHOT_SKIPPED and never blocks', async () => {
  for (const answer of [{ ok: false, code: 'E_SNAPSHOT_SKIPPED', reason: 'low-disk' }, { ok: false, code: 'E_SNAPSHOT_FAILED', reason: 'backup-failed' }, () => { throw new Error('disk gone'); }]) {
    const j = memJournal();
    let t = 0;
    const b = fakeBackup(dirOf('fail'), answer);
    const h = wiring.attach({ service: {}, backupService: () => b, journal: j, now: () => t });
    try {
      await wiring.beforeApply({ heads: [H('artist:a', 1)] });
      await wiring.beforeApply({ heads: [H('artist:a:spotify', 1)] });
      assert.equal(b.calls.length, 1, 'not retried within the same cycle');
      const e = j.entries.filter((x) => x.code === 'E_SNAPSHOT_SKIPPED');
      assert.equal(e.length, 1, JSON.stringify(j.entries));
      assert.equal(e[0].kind, 'pre-apply');
    } finally { h.detach(); }
  }
  // No backup service at all, or no handle: still resolves.
  const j = memJournal();
  const h = wiring.attach({ service: {}, backupService: () => null, journal: j });
  await wiring.beforeApply({ heads: [H('org', 1)] });
  assert.equal(j.entries[0].code, 'E_SNAPSHOT_SKIPPED');
  h.detach();
  await wiring.beforeApply({ heads: [H('org', 1)] });
  assert.equal(wiring.isDeclined('org', 1, 'x'), false);
});

test('declined heads: isDeclined reads them; APPLY_DECLINED clears one, forgets the skip and checks', async () => {
  const userDataDir = dirOf('ud');
  assert.equal(backupService.recordDeclinedHeads(userDataDir, [{ serverKey: 'artist:srv-1', seq: 9, sha256: 'abc' }, { serverKey: 'artist:srv-2', seq: 2, sha256: 'def' }], { snapshot: 'x.sqlite' }), true);
  const calls = { clearSkip: [], checkNow: 0 };
  const service = {
    status: () => ({ role: 'reader', receiver: { partitions: { 'artist:srv-1': { localPartition: 'artist:acc-1' } } } }),
    clearSkip: (k) => { calls.clearSkip.push(k); return 0; },
    checkNow: async () => { calls.checkNow += 1; return { status: 'ok' }; },
  };
  const j = memJournal();
  const h = wiring.attach({ service, userDataDir, journal: j, backupService: () => null });
  try {
    assert.equal(wiring.isDeclined('artist:srv-1', 9, 'abc'), true);
    assert.equal(wiring.isDeclined('artist:srv-1', 10, 'abc'), false, 'a newer head is not declined');
    assert.equal(wiring.isDeclined('artist:srv-1', 9, 'zzz'), false);
    // By the local partition the person sees.
    const r = wiring.restoreImpl().applyDeclined({ partition: 'artist:acc-1' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.cleared, 1);
    await tick();
    assert.equal(calls.checkNow, 1, 'a check starts at once');
    assert.ok(calls.clearSkip.includes('artist:srv-1') && calls.clearSkip.includes('artist:acc-1'));
    assert.equal(wiring.isDeclined('artist:srv-1', 9, 'abc'), false);
    assert.equal(wiring.isDeclined('artist:srv-2', 2, 'def'), true, 'the other stays declined');
    assert.equal(wiring.restoreImpl().applyDeclined({ partition: 'artist:acc-1' }).code, 'E_NOT_FOUND');
    assert.equal(wiring.restoreImpl().applyDeclined({}).code, 'E_BAD_ARGUMENT');
    assert.equal(wiring.restoreImpl().applyDeclined({ serverKey: 'artist:srv-2' }).ok, true);
    assert.deepEqual(backupService.readDeclinedHeads(userDataDir), {});
  } finally { h.detach(); }
  assert.equal(wiring.restoreImpl().applyDeclined({ partition: 'artist:acc-1' }).code, 'E_NO_SYNC');
});

test('SHRINK_ACCEPT / SHRINK_KEEP / PUBLISH_ANYWAY through the restore handlers', async () => {
  const seen = { accept: [], keep: [], publish: 0 };
  const service = {
    acceptShrink: (p) => { seen.accept.push(p); return p === 'artist:x' ? { ok: true, error: null, partition: p, seq: 4 } : { ok: false, error: 'E_NOT_FOUND', partition: p }; },
    keepCurrent: (p) => { seen.keep.push(p); return { ok: true, error: null, partition: p }; },
    publishNow: async () => { seen.publish += 1; return { status: 'ok' }; },
  };
  const h = wiring.attach({ service, journal: memJournal(), backupService: () => null });
  const handlers = new Map();
  registerSyncRestoreHandlers({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, CHANNELS, validateSender: () => {}, deps: { writeRefusal: () => null, ...wiring.restoreImpl() } });
  const ev = { senderFrame: { url: 'file:///x' } };
  try {
    const a = await handlers.get(CHANNELS.SYNC.SHRINK_ACCEPT)(ev, { partition: 'artist:x' });
    assert.deepEqual(a, { ok: true, partition: 'artist:x', seq: 4, checking: true });
    assert.equal((await handlers.get(CHANNELS.SYNC.SHRINK_ACCEPT)(ev, { partition: 'artist:y' })).code, 'E_NOT_FOUND');
    assert.equal((await handlers.get(CHANNELS.SYNC.SHRINK_ACCEPT)(ev, { partition: 'not a partition!' })).code, 'E_BAD_ARGUMENT');
    assert.deepEqual(await handlers.get(CHANNELS.SYNC.SHRINK_KEEP)(ev, { partition: 'artist:x' }), { ok: true, partition: 'artist:x', kept: true });
    const p = await handlers.get(CHANNELS.SYNC.PUBLISH_ANYWAY)(ev, { partition: 'artist:x:spotify' });
    assert.deepEqual(p, { ok: true, partition: 'artist:x:spotify', queued: true });
    assert.equal(publisherMod.hasPublishAnyway('artist:x:spotify'), true, 'the next share carries the intent');
    await tick();
    assert.equal(seen.publish, 1, 'a share starts at once');
    publisherMod.takePublishAnyway('artist:x:spotify');
    assert.deepEqual(seen.accept, ['artist:x', 'artist:y']);
  } finally { h.detach(); }
  // With no service attached every channel answers, never throws.
  for (const ch of [CHANNELS.SYNC.SHRINK_ACCEPT, CHANNELS.SYNC.SHRINK_KEEP, CHANNELS.SYNC.APPLY_DECLINED]) {
    assert.equal((await handlers.get(ch)(ev, { partition: 'artist:x' })).code, 'E_NO_SYNC', ch);
  }
});

// ---- the real EditionSyncService: acceptShrink checks right after -------------
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const NOW = '2026-10-01T00:00:00Z';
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

test('EditionSyncService.acceptShrink: the team\'s smaller copy applies right after, with no further check call', async () => {
  const kW = generateDeviceKeys('W');
  const kR = generateDeviceKeys('R');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true },
    'install-R': { id: 'dev-R', publicKey: kR.signPub, writer: false },
  } });
  const W = freshDb('w');
  const R = freshDb('r');
  W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  const ins = W.db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 80; i += 1) ins.run('acct-x', 'tiktok', 'tiktok', `p${i}`, `ck-p${i}`, NOW);
  const sW = svc(relay, { install: 'install-W', keys: kW, ...W, ud: 'W' });
  const sR = svc(relay, { install: 'install-R', keys: kR, ...R, ud: 'R' }, { shrinkPolicy: { mode: 'enforce' } });
  try {
    await sW.start(); await sR.start();
    assert.equal((await sW.publishNow()).status, 'ok');
    await sR.checkNow();
    assert.equal(posts(R.db), 80);
    W.db.prepare("DELETE FROM posts WHERE external_post_id NOT IN ('p0','p1','p2','p3','p4')").run();
    sW.notifyDataChanged();
    assert.equal((await sW.publishNow()).status, 'ok');
    await sR.checkNow();
    assert.equal(posts(R.db), 80, 'held back by the reader shrink check');
    const blocks = sR.status().shrinkBlocks;
    assert.equal(blocks.length, 1, JSON.stringify(sR.status().shrinkBlocks));
    assert.equal(sR.acceptShrink(blocks[0].partition).ok, true);
    for (let i = 0; i < 200 && posts(R.db) !== 5; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(posts(R.db), 5, 'applied by the check acceptShrink started');
  } finally {
    await sW.stop(); await sR.stop();
    W.db.close(); R.db.close();
  }
});

test('beforeApply: a copy that hangs past the timeout is journalled E_SNAPSHOT_SKIPPED (timeout) and never blocks the apply', async () => {
  assert.equal(wiring.SNAPSHOT_TIMEOUT_MS, 20000);
  const j = memJournal();
  const hanging = { calls: 0, takePreApplySnapshot: () => { hanging.calls += 1; return new Promise(() => {}); } };
  let t = 1000;
  const h = wiring.attach({ service: { status: () => ({ role: 'reader' }) }, backupService: () => hanging, journal: j, now: () => t, snapshotTimeoutMs: 30 });
  try {
    const started = Date.now();
    await wiring.beforeApply({ heads: [H('artist:a', 3)] });
    assert.ok(Date.now() - started < 2000, 'the apply went on');
    assert.equal(hanging.calls, 1);
    const e = j.entries.find((x) => x.code === 'E_SNAPSHOT_SKIPPED');
    assert.ok(e, JSON.stringify(j.entries));
    assert.equal(e.detail.reason, 'timeout');
    // The next cycle tries again rather than waiting on the first copy.
    t += 60000;
    await wiring.beforeApply({ heads: [H('artist:a', 4)] });
    assert.equal(hanging.calls, 2);
  } finally { h.detach(); }
});
