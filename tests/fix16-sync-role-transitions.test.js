'use strict';

// fix16 sync-role2, revision 2: the three paths the rev-1 critic reproduced.
//   C1 (high)    the local-edits marker was dropped the moment the role turned
//                writer; a spell that ended before its first publish erased the
//                only record of the local edits, and the next receive overwrote
//                them with no hold and no backup.
//   C2 (high)    an org switch wiped the previous org's received partitions
//                (local edits, and partitions this Mac published as its writer)
//                with no backup and no choice, and dropped the marker silently.
//   C3 (medium)  the reclaim snapshot named rows by bare rowid: a rowid freed by
//                a tool's delete and reused by a local-only row made the re-join
//                reset delete that local row.
// Invariant: no role transition (writer <-> reader, re-join, org switch)
// deletes data that cannot be received again without a backup AND the user's
// explicit choice (releaseDemotionHold).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-sync-role-transitions');
installElectronStub(BASE);

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService, markLocalEditsOverReceived } = require('../electron/v2/sync/edition-sync-service');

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
const posts = (db) => db.prepare('SELECT account_id AS a, external_post_id AS e FROM posts ORDER BY e').all().map((r) => `${r.a}:${r.e}`);
const postsOf = (db, acct) => db.prepare('SELECT external_post_id AS e FROM posts WHERE account_id = ? ORDER BY e').all(acct).map((r) => r.e);
const markerPath = (ud) => path.join(BASE, ud, 'editions', 'local-edits.json');
const backups = (ud) => { try { return fs.readdirSync(path.join(BASE, ud, 'editions', 'demotion-backups')).sort(); } catch (_) { return []; } };
const setWriter = (relay, install) => { for (const [id, d] of relay.devices) d.writer = id === install; };

function service(relay, { install, keys, file, db, ud, identity }) {
  return createEditionSyncService({
    relay,
    getIdentity: async () => (identity ? identity() : { signedIn: true, orgId: relay.orgId, installId: install }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    getDb: () => db,
    userDataDir: path.join(BASE, ud),
    getAccounts: () => ({ accounts: [] }),
    getSettings: () => ({}),
    applyOptions: APPLY,
    heartbeatMs: 24 * 60 * 60 * 1000,
    pollMs: 24 * 60 * 60 * 1000,
    quietMs: 10 * 60 * 1000, // no debounced publish fires during a test
    minIntervalMs: 0,
  });
}

// A writes x/y, B receives them.
async function pair(tag) {
  const kA = generateDeviceKeys('A');
  const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: {
    'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true },
    'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false },
  } });
  const A = freshDb('A');
  const B = freshDb('B');
  for (const id of ['acct-x', 'acct-y']) { addAccount(A.db, id); addPost(A.db, id, `${id.slice(-1)}1`); }
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${tag}-A` });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${tag}-B` });
  await sA.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  assert.equal((await sB.checkNow()).status, 'ok');
  return { relay, kA, kB, A, B, sA, sB };
}

// ---- C1: a writer spell that ends before its first publish --------------------
// critic scratch2/brief-writer.js, both variants.
for (const priorWriter of [false, true]) {
  test(`C1: a writer spell with no publish keeps the local-edits record; the edits are held, not overwritten (${priorWriter ? 'after an earlier writer spell' : 'never a writer before'})`, async () => {
    const tag = priorWriter ? 'bw2' : 'bw1';
    const { relay, kB, A, B, sA, sB } = await pair(tag);
    if (priorWriter) { // B served an earlier writer spell and published once
      setWriter(relay, 'install-B'); await sA.refreshRole(); await sB.refreshRole();
      assert.equal((await sB.publishNow()).status, 'ok');
      setWriter(relay, 'install-A'); await sA.refreshRole(); await sA.publishNow(); await sB.refreshRole(); await sB.checkNow();
    }
    await sB.stop(); // sharing off
    assert.equal(markLocalEditsOverReceived(path.join(BASE, `${tag}-B`), { db: B.db }), true);
    B.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE account_id = 'acct-x'").run(); // local merge x -> y
    B.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-x'").run(NOW);
    const before = posts(B.db);
    // B starts as the writer; nothing is published (the quiet period).
    setWriter(relay, 'install-B'); await sA.refreshRole();
    const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${tag}-B` });
    await sB2.start();
    assert.equal(await sB2.role(), 'writer');
    assert.equal(fs.existsSync(markerPath(`${tag}-B`)), true, 'becoming the writer keeps the record');
    // The designation moves back to A before B ever publishes.
    setWriter(relay, 'install-A'); await sA.refreshRole();
    addPost(A.db, 'acct-y', 'y2'); await sA.publishNow();
    await sB2.refreshRole();
    assert.equal(await sB2.role(), 'reader');
    const c = await sB2.checkNow();
    assert.equal(c.status, 'skipped', JSON.stringify(c));
    const hold = sB2.status().demotionHold;
    assert.ok(hold, 'held');
    assert.ok(hold.backupPath && fs.existsSync(hold.backupPath), 'with a backup');
    assert.deepEqual(posts(B.db), before, 'nothing changed before the user chose');
    assert.ok(posts(B.db).includes('acct-y:x1'), 'x1 is still on this Mac');
    // The user chooses the team's data: no row is lost from both artists.
    // FU-ROLE rev 2 (critic M1): the release runs the re-join reset (the marker
    // waits), which also clears acct-x, changed by the merge but not on the
    // hold. It joins the hold first (nothing let go); the user chooses again.
    const first = sB2.releaseDemotionHold();
    assert.equal(first.error, 'E_HOLD_CHANGED', JSON.stringify(first));
    assert.deepEqual(first.added, ['artist:acct-x']);
    assert.ok(sB2.status().demotionHold.partitions.includes('artist:acct-x'), 'shown now');
    assert.deepEqual(posts(B.db), before, 'nothing changed by the refused release');
    assert.equal(sB2.releaseDemotionHold().ok, true);
    await sB2.checkNow();
    const after = posts(B.db);
    assert.ok(after.some((p) => p.endsWith(':x1')), `x1 kept somewhere: ${after}`);
    assert.ok(after.includes('acct-y:y1'));
    if (!priorWriter) {
      assert.deepEqual(postsOf(B.db, 'acct-x'), postsOf(A.db, 'acct-x'), 'acct-x matches the writer');
      assert.deepEqual(postsOf(B.db, 'acct-y'), postsOf(A.db, 'acct-y'), 'acct-y matches the writer');
    }
    await sA.stop(); await sB2.stop();
  });
}

test('C1: a full publish as writer drops the record; a partial one keeps it', async () => {
  const { relay, kB, B, sA, sB } = await pair('fullpub');
  await sB.stop();
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'fullpub-B'), { db: B.db }), true);
  setWriter(relay, 'install-B'); await sA.refreshRole();
  // A publish that fails part-way keeps the marker.
  const realUpload = relay.storage.upload;
  let failOnce = true;
  relay.storage.upload = async (...args) => {
    if (failOnce) { failOnce = false; const e = new Error('offline'); e.code = 'E_NET'; throw e; }
    return realUpload(...args);
  };
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'fullpub-B' });
  await sB2.start();
  const r1 = await sB2.publishNow();
  assert.notEqual(r1.status, 'ok', JSON.stringify(r1));
  assert.equal(fs.existsSync(markerPath('fullpub-B')), true, 'a partial cycle keeps the record');
  relay.storage.upload = realUpload;
  const r2 = await sB2.publishNow();
  assert.equal(r2.status, 'ok', JSON.stringify(r2));
  assert.equal(fs.existsSync(markerPath('fullpub-B')), false, 'a full cycle: this Mac\'s data is the team\'s');
  await sA.stop(); await sB2.stop();
});

// ---- C2: org switch -------------------------------------------------------------
// critic scratch2/orgswitch.js. B is in org1 (writer A), then joins org2 (writer W).
async function orgPair(tag) {
  const kA = generateDeviceKeys('A'); const kB = generateDeviceKeys('B'); const kW = generateDeviceKeys('W');
  const r1 = createFakeEditionRelay({ devices: { 'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true }, 'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false } } });
  const r2 = createFakeEditionRelay({ devices: { 'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true }, 'install-B': { id: 'dev-B2', publicKey: kB.signPub, writer: false } } });
  // One relay object for B that routes by org.
  const router = {
    rpc: (name, p) => ((p && p.p_org_id) === r2.orgId ? r2 : r1).rpc(name, p),
    // B only ever writes to org1 here; reads follow the object path's org.
    storage: { ...r1.storage, download: (bucket, p) => (String(p).startsWith(r2.orgId) ? r2 : r1).storage.download(bucket, p) },
  };
  for (const k of Object.keys(r1)) if (!(k in router)) router[k] = r1[k];
  const A = freshDb('A'); const B = freshDb('B'); const W = freshDb('W');
  for (const id of ['acct-x', 'acct-y']) { addAccount(A.db, id); addPost(A.db, id, `${id.slice(-1)}1`); }
  addAccount(W.db, 'acct-w'); addPost(W.db, 'acct-w', 'w1');
  const sA = service(r1, { install: 'install-A', keys: kA, ...A, ud: `${tag}-A` });
  const sW = service(r2, { install: 'install-W', keys: kW, ...W, ud: `${tag}-W` });
  const ident = { orgId: r1.orgId };
  const optsB = { install: 'install-B', keys: kB, ...B, ud: `${tag}-B`, identity: () => ({ signedIn: true, orgId: ident.orgId, installId: 'install-B' }) };
  const sB = service(router, optsB);
  await sA.start(); await sW.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  assert.equal((await sW.publishNow()).status, 'ok');
  assert.equal((await sB.checkNow()).status, 'ok');
  assert.deepEqual(posts(B.db), ['acct-x:x1', 'acct-y:y1']);
  return { r1, r2, router, A, B, W, sA, sW, sB, ident, optsB };
}

test('C2: an org switch over local edits is held with a backup; the previous org\'s data goes only on the user\'s choice', async () => {
  const o = await orgPair('osm');
  await o.sB.stop(); // signed out / sharing off
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'osm-B'), { db: o.B.db }), true);
  o.B.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE account_id = 'acct-x'").run(); // local merge
  const before = posts(o.B.db);
  o.ident.orgId = o.r2.orgId; // B joins org2 as a reader
  const sB2 = service(o.router, o.optsB);
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.status, 'skipped', JSON.stringify(c));
  assert.equal(c.reason, 'org_switch_over_local_data');
  const hold = sB2.status().demotionHold;
  assert.equal(hold.kind, 'org_switch');
  assert.equal(hold.fromOrg, o.r1.orgId);
  assert.equal(hold.toOrg, o.r2.orgId);
  assert.ok(hold.partitions.includes('artist:acct-x') && hold.partitions.includes('artist:acct-y'), JSON.stringify(hold));
  assert.ok(hold.backupPath && fs.existsSync(hold.backupPath) && path.basename(hold.backupPath).startsWith('before-org-switch-'));
  assert.deepEqual(posts(o.B.db), before, 'nothing removed before the choice');
  assert.equal(fs.existsSync(markerPath('osm-B')), true, 'the record stays');
  // The backup holds the local edits.
  const bk = new DatabaseSync(hold.backupPath, { readOnly: true });
  assert.deepEqual(posts(bk), before); bk.close();
  // The user chooses to join org2.
  const rel = sB2.releaseDemotionHold();
  assert.equal(rel.ok, true, JSON.stringify(rel));
  const c2 = await sB2.checkNow();
  assert.equal(c2.status, 'ok', JSON.stringify(c2));
  assert.deepEqual(posts(o.B.db), ['acct-w:w1']);
  assert.equal(fs.existsSync(markerPath('osm-B')), false);
  assert.ok(fs.existsSync(hold.backupPath), 'the backup is kept');
  await o.sA.stop(); await o.sW.stop(); await sB2.stop();
});

test('C2: an org switch after a writer spell in the previous org keeps what only this Mac published until the user chooses', async () => {
  const o = await orgPair('osw');
  setWriter(o.r1, 'install-B');
  await o.sA.refreshRole(); await o.sB.refreshRole();
  assert.equal((await o.sB.publishNow()).status, 'ok');
  addPost(o.B.db, 'acct-x', 'x-only-B'); // captured as org1's writer
  assert.equal((await o.sB.publishNow()).status, 'ok');
  await o.sB.stop();
  const before = posts(o.B.db);
  assert.ok(before.includes('acct-x:x-only-B'));
  o.ident.orgId = o.r2.orgId;
  const sB2 = service(o.router, o.optsB);
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.reason, 'org_switch_over_local_data', JSON.stringify(c));
  const hold = sB2.status().demotionHold;
  assert.equal(hold.kind, 'org_switch');
  assert.ok(hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  assert.ok(hold.backupPath && fs.existsSync(hold.backupPath));
  assert.deepEqual(posts(o.B.db), before, 'x-only-B is still here');
  assert.equal(sB2.releaseDemotionHold().ok, true);
  assert.equal((await sB2.checkNow()).status, 'ok');
  assert.deepEqual(posts(o.B.db), ['acct-w:w1']);
  const bk = new DatabaseSync(hold.backupPath, { readOnly: true });
  assert.ok(posts(bk).includes('acct-x:x-only-B'), 'the backup has what only this Mac published'); bk.close();
  await o.sA.stop(); await o.sW.stop(); await sB2.stop();
});

test('C2: a plain org switch (nothing local at stake) is not held, but a backup is made before the previous org\'s data goes', async () => {
  const o = await orgPair('osp');
  await o.sB.stop();
  o.ident.orgId = o.r2.orgId;
  const sB2 = service(o.router, o.optsB);
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.status, 'ok', JSON.stringify(c));
  assert.equal(sB2.status().demotionHold, null);
  assert.deepEqual(posts(o.B.db), ['acct-w:w1']);
  const files = backups('osp-B');
  assert.equal(files.length, 1, JSON.stringify(files));
  assert.ok(files[0].startsWith('before-org-switch-'));
  const bk = new DatabaseSync(path.join(BASE, 'osp-B', 'editions', 'demotion-backups', files[0]), { readOnly: true });
  assert.deepEqual(posts(bk), ['acct-x:x1', 'acct-y:y1']); bk.close();
  await o.sA.stop(); await o.sW.stop(); await sB2.stop();
});

test('C2: returning to the bound org while an org-switch hold waits lifts it with nothing removed', async () => {
  const o = await orgPair('osb');
  await o.sB.stop();
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'osb-B'), { db: o.B.db }), true);
  o.B.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE account_id = 'acct-x'").run();
  const before = posts(o.B.db);
  o.ident.orgId = o.r2.orgId;
  const sB2 = service(o.router, o.optsB);
  await sB2.start();
  assert.equal((await sB2.checkNow()).reason, 'org_switch_over_local_data');
  await sB2.stop();
  o.ident.orgId = o.r1.orgId; // back to org1
  const sB3 = service(o.router, o.optsB);
  await sB3.start();
  const c = await sB3.checkNow();
  // Back in org1, the local edits are a plain re-join: held as such, not wiped.
  assert.notEqual(c.reason, 'org_switch_over_local_data', JSON.stringify(c));
  assert.deepEqual(posts(o.B.db), before);
  const hold = sB3.status().demotionHold;
  assert.ok(!hold || hold.kind === 'rejoin', JSON.stringify(hold));
  await o.sA.stop(); await o.sW.stop(); await sB3.stop();
});

// ---- C3: a rowid freed by a delete and reused by a local-only row ------------------
// critic scratch2/rowid-reuse.js.
test('C3: the re-join reset never deletes a local-only row that reused a received row\'s rowid', async () => {
  const kA = generateDeviceKeys('A'); const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: { 'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true }, 'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false } } });
  const A = freshDb('A'); const B = freshDb('B');
  addAccount(A.db, 'acct-x'); addPost(A.db, 'acct-x', 'x1'); addPost(A.db, 'acct-x', 'x2');
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: 'rr-A' });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'rr-B' });
  await sA.start(); await sB.start(); await sA.publishNow(); await sB.checkNow();
  await sB.stop(); // sharing off
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'rr-B'), { db: B.db }), true);
  const doc = JSON.parse(fs.readFileSync(markerPath('rr-B'), 'utf8'));
  assert.equal(typeof doc.fingerprints['acct-x'].posts, 'string', 'each snapshot row carries an identity');
  const maxId = B.db.prepare('SELECT max(id) AS m FROM posts').get().m;
  B.db.prepare('DELETE FROM posts WHERE id = ?').run(maxId); // a delete tool over a received row
  addAccount(B.db, 'acct-local'); addPost(B.db, 'acct-local', 'L1'); // the user's own artist
  assert.equal(B.db.prepare("SELECT id FROM posts WHERE external_post_id = 'L1'").get().id, maxId, 'the rowid was reused');
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'rr-B' });
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.reason, 'local_edits_over_team_data', JSON.stringify(c));
  const hold = sB2.status().demotionHold;
  assert.deepEqual(hold.moved, [], 'the local artist is not touched');
  assert.equal(sB2.releaseDemotionHold().ok, true);
  await sB2.checkNow();
  assert.deepEqual(postsOf(B.db, 'acct-local'), ['L1'], 'the local-only row survives');
  // The received rows are in the backup. (Re-applying acct-x then meets L1's
  // id: the separate reader-local surrogate-id collision, not a role transition.)
  const bk = new DatabaseSync(hold.backupPath, { readOnly: true });
  assert.deepEqual(postsOf(bk, 'acct-x'), ['x1']); bk.close();
  await sA.stop(); await sB2.stop();
});

test('C3: a moved row whose identity still matches is reclaimed, while a reused rowid in the same run is left', async () => {
  const kA = generateDeviceKeys('A'); const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: { 'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true }, 'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false } } });
  const A = freshDb('A'); const B = freshDb('B');
  addAccount(A.db, 'acct-x'); addPost(A.db, 'acct-x', 'x1'); addPost(A.db, 'acct-x', 'x2'); addPost(A.db, 'acct-x', 'x3');
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: 'rr2-A' });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'rr2-B' });
  await sA.start(); await sB.start(); await sA.publishNow(); await sB.checkNow();
  await sB.stop();
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'rr2-B'), { db: B.db }), true);
  addAccount(B.db, 'acct-local');
  // x1 is moved into the local artist (a move tool); x3 is deleted and its id reused.
  B.db.prepare("UPDATE posts SET account_id = 'acct-local' WHERE external_post_id = 'x1'").run();
  const x3 = B.db.prepare("SELECT id FROM posts WHERE external_post_id = 'x3'").get().id;
  B.db.prepare('DELETE FROM posts WHERE id = ?').run(x3);
  addPost(B.db, 'acct-local', 'L1');
  assert.equal(B.db.prepare("SELECT id FROM posts WHERE external_post_id = 'L1'").get().id, x3);
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'rr2-B' });
  await sB2.start();
  await sB2.checkNow();
  const hold = sB2.status().demotionHold;
  assert.deepEqual(hold.moved, ['artist:acct-local'], JSON.stringify(hold));
  assert.equal(sB2.releaseDemotionHold().ok, true);
  assert.deepEqual(postsOf(B.db, 'acct-local'), ['L1'], 'x1 reclaimed, L1 left');
  await sA.stop(); await sB2.stop();
});
