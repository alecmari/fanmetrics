'use strict';

// fix16 wire w-sync, reader side:
//   server-0010-r2-2   the receiver applies a head only when the signed manifest
//                      names the head's seq and the partition the head maps to;
//                      seq and as_of are recorded from the signed manifest.
//   edition-read-r1-3  resetPartitionFromTeam: backup, clear the clashing local
//                      rows, re-apply the team's edition (E_EDITION_COLLISION).
//   sync-role C5       a published artist whose rows changed after the demotion
//                      check is held at commit time, alone, with a backup.
//   ipc-guard note     pitch_status_events.seen is reader-local.
//   roles-welcome-r2-6 applyReaderRoster keeps the artists SQLite still holds.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-wire-sync-reader');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { createEditionSyncHost } = require('../electron/v2/sync/edition-sync-host');

const NOW = '2026-10-01T00:00:00Z';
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
const posts = (db, acct) => db.prepare('SELECT external_post_id e FROM posts WHERE account_id = ? ORDER BY id').all(acct).map((r) => r.e);
const applied = (db) => db.prepare('SELECT partition FROM edition_reader_state ORDER BY partition').all().map((r) => r.partition);

function service(relay, { install, keys, file, db, ud }) {
  return createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: install }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    getDb: () => db,
    userDataDir: path.join(BASE, ud),
    getAccounts: () => ({ accounts: [] }),
    getSettings: () => ({}),
    applyOptions: APPLY,
    heartbeatMs: 24 * 60 * 60 * 1000,
    pollMs: 24 * 60 * 60 * 1000,
    quietMs: 10 * 60 * 1000,
    minIntervalMs: 0,
  });
}

async function team(tag, seed) {
  const kA = generateDeviceKeys('A');
  const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: {
    'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true },
    'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false },
  } });
  const A = freshDb(`${tag}-A`);
  const B = freshDb(`${tag}-B`);
  seed(A.db, B.db);
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${tag}-A` });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${tag}-B` });
  await sA.start(); await sB.start();
  await sB.checkNow(); // joins the launch check, so nothing runs in the background later
  return { relay, A, B, sA, sB, kA, kB };
}
test('server-0010-r2-2: a head whose seq differs from the signed manifest is refused and records nothing', async () => {
  const t = await team('seq', (a) => { addAccount(a, 'acct-x'); addPost(a, 'acct-x', 'x1'); });
  assert.equal((await t.sA.publishNow()).status, 'ok');
  const h = [...t.relay.heads.values()].find((x) => x.partition_key !== 'org');
  h.seq = Number(h.seq) + 5; // the server label lies about the seq; the bytes and signature are genuine
  const r = await t.sB.checkNow();
  const res = r.results.find((x) => x.partition === h.partition_key);
  assert.equal(res.status, 'refused');
  assert.equal(res.code, 'E_EDITION_PARTITION_MISMATCH');
  assert.deepEqual(applied(t.B.db), ['org'], 'the artist partition was not recorded');
  assert.deepEqual(posts(t.B.db, 'acct-x'), []);
  assert.equal(t.sB.status().receiver.partitions[h.partition_key].lastError.code, 'E_EDITION_PARTITION_MISMATCH');
  await t.sA.stop(); await t.sB.stop();
});

test('server-0010-r2-2: artist A\'s edition replayed under artist B\'s head is refused; B keeps its rows and seq', async () => {
  const t = await team('swap', (a) => {
    addAccount(a, 'acct-x'); addAccount(a, 'acct-y');
    addPost(a, 'acct-x', 'x1'); addPost(a, 'acct-y', 'y1');
  });
  assert.equal((await t.sA.publishNow()).status, 'ok');
  await t.sB.checkNow();
  assert.deepEqual(applied(t.B.db), ['artist:acct-x', 'artist:acct-y', 'org']);
  const heads = [...t.relay.heads.values()].filter((x) => x.partition_key !== 'org');
  const recv = t.sB.status().receiver.partitions;
  const yKey = heads.find((x) => recv[x.partition_key].localPartition === 'artist:acct-y').partition_key;
  const xKey = heads.find((x) => recv[x.partition_key].localPartition === 'artist:acct-x').partition_key;
  addPost(t.A.db, 'acct-x', 'x2');
  t.sA.notifyDataChanged();
  assert.equal((await t.sA.publishNow()).status, 'ok');
  const x2 = t.relay.heads.get(xKey);
  assert.equal(Number(x2.seq), 2);
  const y = t.relay.heads.get(yKey);
  Object.assign(y, { seq: x2.seq, object_path: x2.object_path, sha256: x2.sha256, signature: x2.signature, size_bytes: x2.size_bytes,
    committed_at: new Date(Date.parse(x2.committed_at) + 1000).toISOString() });
  const r = await t.sB.checkNow();
  const res = r.results.find((x) => x.partition === yKey);
  assert.equal(res.code, 'E_EDITION_PARTITION_MISMATCH');
  assert.deepEqual(posts(t.B.db, 'acct-y'), ['y1'], 'artist B rows untouched');
  assert.deepEqual(posts(t.B.db, 'acct-x'), ['x1', 'x2'], 'the genuine head still applied');
  const st = t.sB.status().receiver.partitions[yKey];
  assert.equal(st.appliedSeq, 1);
  assert.equal(st.localPartition, 'artist:acct-y');
  assert.equal(t.B.db.prepare("SELECT applied_seq s FROM edition_reader_state WHERE partition='artist:acct-y'").get().s, 1);
  await t.sA.stop(); await t.sB.stop();
});

test('server-0010-r2-2: appliedSeq and asOf come from the signed manifest, not the unsigned manifest_meta', async () => {
  const t = await team('asof', (a) => { addAccount(a, 'acct-x'); addPost(a, 'acct-x', 'x1'); });
  assert.equal((await t.sA.publishNow()).status, 'ok');
  const h = [...t.relay.heads.values()].find((x) => x.partition_key !== 'org');
  const signed = h.manifest_meta.as_of;
  h.manifest_meta = { ...h.manifest_meta, as_of: { tiktok: '2099-01-01T00:00:00Z' } };
  await t.sB.checkNow();
  const st = t.sB.status().receiver.partitions[h.partition_key];
  assert.equal(st.appliedSeq, 1);
  assert.deepEqual(st.asOf, signed);
  await t.sA.stop(); await t.sB.stop();
});

test('edition-read-r1-3: resetPartitionFromTeam backs up, clears the clashing local rows and applies the team\'s edition', async () => {
  const t = await team('reset', (a, b) => {
    addAccount(a, 'acct-x'); addPost(a, 'acct-x', 'w-1');
    addAccount(b, 'acct-local'); addPost(b, 'acct-local', 'mine-1'); // B's own post holds posts.id 1
  });
  assert.equal((await t.sA.publishNow()).status, 'ok');
  await t.sB.checkNow();
  const key = [...t.relay.heads.values()].find((x) => x.partition_key !== 'org').partition_key;
  assert.equal(t.sB.status().receiver.partitions[key].lastError.code, 'E_EDITION_COLLISION');
  assert.deepEqual(posts(t.B.db, 'acct-x'), []);

  assert.equal((await t.sB.resetPartitionFromTeam('bogus')).error, 'E_BAD_PARTITION');
  assert.equal((await t.sA.resetPartitionFromTeam(key)).error, 'E_NOT_READER');
  const r = await t.sB.resetPartitionFromTeam(key);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.error, null);
  assert.ok(r.backupPath && fs.existsSync(r.backupPath));
  assert.match(path.basename(r.backupPath), /^before-rejoin-.*\.sqlite$/, 'listed by the Restore sheet');
  const bk = new DatabaseSync(r.backupPath, { readOnly: true });
  assert.ok(bk.prepare("SELECT 1 FROM posts WHERE external_post_id = 'mine-1'").get(), 'the backup holds the replaced row');
  bk.close();
  assert.deepEqual(posts(t.B.db, 'acct-x'), ['w-1']);
  assert.deepEqual(posts(t.B.db, 'acct-local'), [], 'the clashing local row was replaced');
  assert.ok(applied(t.B.db).includes('artist:acct-x'));
  assert.equal(t.sB.status().receiver.partitions[key].lastError, null);
  await t.sA.stop(); await t.sB.stop();
});

test('host: release and reset answer { ok, error, backupPath } and refuse while a sweep runs', async () => {
  const calls = [];
  const fake = {
    start: async () => {}, stop: () => Promise.resolve(), status: () => ({}), notifyDataChanged() {},
    role: async () => 'reader', refreshRole: async () => 'reader',
    releaseDemotionHold: () => { calls.push('release'); return { ok: true, released: true, backupPath: '/x.sqlite' }; },
    resetPartitionFromTeam: async (p) => { calls.push(['reset', p]); return { ok: true, error: null, backupPath: '/y.sqlite' }; },
  };
  let busy = false;
  const host = createEditionSyncHost({
    loadSettings: () => ({ editionSync: true }), describeRelayConfig: () => ({ ok: true }), hasSession: async () => true,
    buildService: () => fake, isBusy: () => busy,
  });
  assert.deepEqual(await host.resetPartitionFromTeam('org'), { ok: false, error: 'edition_sync_off', backupPath: null });
  assert.equal((await host.releaseDemotionHold()).error, 'edition_sync_off');
  await host.reconcile();
  assert.equal(typeof host.afterWriterChange, 'function');
  assert.equal(await host.afterWriterChange(), 'reader');
  busy = true;
  assert.deepEqual(await host.resetPartitionFromTeam('org'), { ok: false, error: 'E_SYNC_BUSY', backupPath: null });
  assert.equal((await host.releaseDemotionHold()).error, 'E_SYNC_BUSY');
  assert.deepEqual(calls, []);
  busy = false;
  assert.deepEqual(await host.resetPartitionFromTeam('org'), { ok: true, error: null, backupPath: '/y.sqlite' });
  const rel = await host.releaseDemotionHold();
  assert.equal(rel.ok, true); assert.equal(rel.error, null); assert.equal(rel.backupPath, '/x.sqlite');
  await host.stop();
});

test('sync-role C5: a published artist that changed after the demotion check is held at commit, alone, with a backup', async () => {
  const t = await team('late', (a) => {
    addAccount(a, 'acct-x'); addAccount(a, 'acct-y');
    addPost(a, 'acct-x', 'x1'); addPost(a, 'acct-y', 'y1');
  });
  assert.equal((await t.sA.publishNow()).status, 'ok');
  await t.sB.checkNow();
  // The owner moves the writer to B; A has everything published, so no hold.
  t.relay.devices.get('install-A').writer = false;
  t.relay.devices.get('install-B').writer = true;
  await t.sA.refreshRole();
  await t.sA.checkNow();
  assert.equal(t.sA.status().demotionHold, null);
  // A sweep that was already running lands a capture on A after the check.
  addPost(t.A.db, 'acct-x', 'x-late-A');
  await t.sB.refreshRole();
  // B, the new writer, changes y only (no new row ids, so nothing clashes with A's late row).
  t.B.db.prepare("UPDATE posts SET canonical_key = 'ck-y1-by-B' WHERE external_post_id = 'y1'").run();
  t.sB.notifyDataChanged();
  assert.equal((await t.sB.publishNow()).status, 'ok');
  const r = await t.sA.checkNow();
  const held = r.results.filter((x) => x.code === 'E_EDITION_HELD');
  assert.equal(held.length, 1, JSON.stringify(r));
  assert.ok(posts(t.A.db, 'acct-x').includes('x-late-A'), 'the late capture survives');
  assert.equal(t.A.db.prepare("SELECT canonical_key c FROM posts WHERE external_post_id = 'y1'").get().c, 'ck-y1-by-B', 'the other artist still applied');
  const hold = t.sA.status().demotionHold;
  assert.ok(hold, JSON.stringify(r));
  assert.deepEqual(hold.partitions, ['artist:acct-x']);
  assert.ok(hold.backupPath && fs.existsSync(hold.backupPath));
  const bk = new DatabaseSync(hold.backupPath, { readOnly: true });
  assert.ok(bk.prepare("SELECT 1 FROM posts WHERE external_post_id = 'x-late-A'").get());
  bk.close();
  // Releasing it is the user's choice: the team's data then applies and is not held again.
  assert.equal(t.sA.releaseDemotionHold().ok, true);
  await t.sA.checkNow();
  assert.equal(t.sA.status().demotionHold, null);
  await t.sA.stop(); await t.sB.stop();
});

test('ipc-guard note: pitch_status_events.seen is reader-local, so a dismissed badge stays dismissed', async () => {
  const W = freshDb('seen-w');
  addAccount(W.db, 'acct-a');
  W.db.prepare("INSERT INTO pitch_status_events (id,account_id,platform_key,new_status,occurred_at,seen) VALUES ('ev1','acct-a','groover','accepted',?,0)").run(NOW);
  // Format 1 (base path): under format 2 the event travels in the 'pitches'
  // partition; that path is pinned in team-sync-pitches-partition.test.js.
  const e = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: path.join(BASE, `seen-${++n}`), force: true, format: 1 });
  const R = freshDb('seen-r');
  assert.equal((await applyEdition(R.db, e.filePath, APPLY)).ok, true);
  R.db.prepare("UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE id = 'ev1'").run(NOW);
  assert.equal((await applyEdition(R.db, e.filePath, { ...APPLY, force: true })).ok, true);
  assert.deepEqual({ ...R.db.prepare("SELECT seen, acknowledged_at FROM pitch_status_events WHERE id='ev1'").get() }, { seen: 1, acknowledged_at: NOW });
  W.db.close(); R.db.close();
});

test('roles-welcome-r2-6: the org apply hands the roster the artists SQLite still holds; applyReaderRoster keeps exactly those', async () => {
  const W = freshDb('roster-w');
  addAccount(W.db, 'acct-t');
  const e = build.buildEdition({ sourceDbPath: W.file, partition: 'org', outDir: path.join(BASE, `roster-${++n}`), force: true,
    accounts: { accounts: [{ id: 'acct-t', name: 'Team', platforms: {} }] }, settings: {} });
  const R = freshDb('roster-r');
  addAccount(R.db, 'acct-local');
  const got = [];
  const r = await applyEdition(R.db, e.filePath, { applySettings: false, applyRoster: async (roster, opts) => { got.push({ roster, opts }); return { ok: true }; } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(got[0].opts, { localIds: ['acct-local'] });
  assert.deepEqual(got[0].roster.accounts.map((a) => a.id), ['acct-t']);

  const store = require('../electron/store/accounts-store');
  const { accountsPath } = require('../electron/store/shared/paths');
  fs.mkdirSync(path.dirname(accountsPath), { recursive: true });
  fs.writeFileSync(accountsPath, JSON.stringify({ revision: 1, accounts: [
    { id: 'acct-local', name: 'Mine', platforms: {}, notes: 'kept' },
    { id: 'acct-gone', name: 'Left the team', platforms: {}, fromTeam: true },
    { id: 'acct-t', name: 'Old name', platforms: {}, local: true, color: '#123456' },
  ] }));
  const res = await store.applyReaderRoster(got[0].roster, got[0].opts);
  assert.equal(res.ok, true);
  assert.equal(res.localKept, 1);
  const after = JSON.parse(fs.readFileSync(accountsPath, 'utf8')).accounts;
  assert.deepEqual(after.map((a) => a.id), ['acct-t', 'acct-local']);
  assert.equal(after[0].name, 'Team'); assert.equal(after[0].fromTeam, true); assert.equal(after[0].local, undefined); assert.equal(after[0].color, '#123456');
  assert.equal(after[1].local, true); assert.equal(after[1].notes, 'kept'); assert.equal(after[1].fromTeam, undefined);
  // Without the applier's list: kept unless an earlier roster brought it.
  fs.writeFileSync(accountsPath, JSON.stringify({ revision: 1, accounts: [
    { id: 'acct-local', name: 'Mine', platforms: {} },
    { id: 'acct-gone', name: 'Left the team', platforms: {}, fromTeam: true },
  ] }));
  await store.applyReaderRoster({ accounts: [{ id: 'acct-t', name: 'Team', platforms: {} }] });
  assert.deepEqual(JSON.parse(fs.readFileSync(accountsPath, 'utf8')).accounts.map((a) => [a.id, !!a.local]), [['acct-t', false], ['acct-local', true]]);
  W.db.close(); R.db.close();
});
