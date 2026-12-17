'use strict';

// FU-ROLE: role-transition data safety.
//
// The invariant: NO sequence of role transitions, re-joins, org switches,
// merges/moves and resets deletes data that cannot be received again, unless
// there is a kept backup AND the user explicitly chose it (releaseDemotionHold
// or resetPartitionFromTeam).
//
// Part 1 pins the four findings this unit closed:
//   high    (sync-role2 critic) captures made in a writer spell that never
//           published were deleted by the next apply as a reader, no hold, no backup
//   medium  (sync-role2) the reclaim fingerprint hashed platform_key, which the
//           move tool renames when the target's slot is taken
//   medium  (w-sync) a second per-artist hold in one cycle replaced the first
//   medium  (w-sync) a reset that cleared no collisions left a prunable backup
// Part 1b (rev 1) pins the critic's repros: rows captured into a held artist
// after its backup (C1), a plain signed-out capture before an org switch (C2),
// an upgraded reader with no hold baselines (C3), a release with no backup (L1),
// a second writer spell (C4) and released copies under keep-N = 1 (C5).
// Part 1c (rev 2) pins the second critic's repros: a release lets go only of
// artists the hold showed (M1, S1 to S3), the hashes a release records are the
// kept copy's (L1), and a reset that clears a clashing row in another artist
// keeps its copy before COMMIT (L3).
// Part 2 walks every sequence (up to length 4) of the steps below for one Mac
// (B) in a team whose other writer is A, and checks the invariant after every
// step: rows AND in-place values only B wrote, that any copy holding what an
// explicit choice let go is one the service keeps for good, and that the
// choice let go only of artists it showed (rev 2).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-sync-role-sequences');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService, markLocalEditsOverReceived } = require('../electron/v2/sync/edition-sync-service');

const NOW = '2026-10-01T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };

// One migrated template, copied per Mac (bootstrapping each one is slow).
const TEMPLATE = path.join(BASE, 'template.db');
bootstrap(TEMPLATE); closeDatabase();
let n = 0;
function freshDb(tag) {
  const f = path.join(BASE, `${tag}-${++n}.db`);
  fs.copyFileSync(TEMPLATE, f);
  const db = new DatabaseSync(f);
  db.exec('PRAGMA foreign_keys = ON');
  return { file: f, db };
}
const addAccount = (db, id) => db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
const addPost = (db, acct, ext, platform = 'tiktok') => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acct, platform, 'tiktok', ext, `ck-${platform}-${ext}`, NOW);
const postIds = (db) => new Set(db.prepare('SELECT external_post_id AS e FROM posts').all().map((r) => r.e));
const postsOf = (db, acct) => db.prepare('SELECT external_post_id AS e FROM posts WHERE account_id = ? ORDER BY e').all(acct).map((r) => r.e);
const backupDir = (ud) => path.join(BASE, ud, 'editions', 'demotion-backups');
const backupFiles = (ud) => { try { return fs.readdirSync(backupDir(ud)).filter((f) => f.endsWith('.sqlite')).map((f) => path.join(backupDir(ud), f)); } catch (_) { return []; } };
const setWriter = (relay, install) => { for (const [id, d] of relay.devices) d.writer = id === install; };
// A publish that committed every artist. The org partition may be refused with
// E_EDITION_HEAD_NEWER after a writer swap (publisher behaviour, not this unit).
// An unchanged artist whose head another writer moved is refused the same way.
function artistsPublished(r, need = null) {
  const ok = r && (r.status === 'ok' || (r.status === 'partial' && !(r.failed || []).length
    && (r.refused || []).every((x) => x.code === 'E_EDITION_HEAD_NEWER')));
  assert.ok(ok, JSON.stringify(r));
  for (const p of need || []) assert.ok((r.committed || []).includes(p) || (r.unchanged || []).includes(p), `${p}: ${JSON.stringify(r)}`);
}
// The server key of a received artist, from the receiver's status.
function serverKeyOf(svc, acct) {
  const parts = (svc.status().receiver || {}).partitions || {};
  return Object.keys(parts).find((k) => parts[k] && parts[k].localPartition === `artist:${acct}`) || null;
}
function backupHas(file, ext) {
  let db = null;
  try { db = new DatabaseSync(file, { readOnly: true }); return !!db.prepare('SELECT 1 FROM posts WHERE external_post_id = ?').get(ext); } catch (_) { return false; } finally { if (db) db.close(); }
}

function service(relay, { install, keys, file, db, ud, identity }, extra = {}) {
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
    ...extra,
  });
}

// A (writer) publishes acct-x / acct-y; B receives them.
async function pair(tag, extraB = {}) {
  const kA = generateDeviceKeys('A'); const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: {
    'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true },
    'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false },
  } });
  const A = freshDb('A'); const B = freshDb('B');
  for (const id of ['acct-x', 'acct-y']) { addAccount(A.db, id); addPost(A.db, id, `${id.slice(-1)}1`); }
  const optsB = { install: 'install-B', keys: kB, ...B, ud: `${tag}-B` };
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${tag}-A` });
  const sB = service(relay, optsB, extraB);
  await sA.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  assert.equal((await sB.checkNow()).status, 'ok');
  return { relay, kA, kB, A, B, sA, sB, optsB };
}

// ---- Part 1: the four findings -------------------------------------------------

for (const variant of ['capture', 'merge']) {
  test(`high: a writer spell that never published is held, not overwritten, on the way back to reader (${variant})`, async () => {
    const t = await pair(`spell-${variant}`);
    setWriter(t.relay, 'install-B'); await t.sA.refreshRole(); await t.sB.refreshRole();
    assert.equal(await t.sB.role(), 'writer');
    if (variant === 'capture') addPost(t.B.db, 'acct-y', 'yB-capture');
    else { // a merge x -> y as writer
      t.B.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE account_id = 'acct-x'").run();
      t.B.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-x'").run(NOW);
    }
    t.sB.notifyDataChanged(); // debounced: nothing is published
    const before = postIds(t.B.db);
    setWriter(t.relay, 'install-A'); await t.sA.refreshRole();
    addPost(t.A.db, 'acct-y', 'y2'); assert.equal((await t.sA.publishNow()).status, 'ok');
    await t.sB.refreshRole();
    const c = await t.sB.checkNow();
    assert.equal(c.status, 'skipped', JSON.stringify(c));
    const hold = t.sB.status().demotionHold;
    assert.ok(hold && hold.partitions.includes('artist:acct-y'), JSON.stringify(hold));
    assert.ok(hold.backupPath && fs.existsSync(hold.backupPath), 'with a backup');
    assert.deepEqual(postIds(t.B.db), before, 'nothing deleted before the user chose');
    await t.sA.stop(); await t.sB.stop();
  });
}

test('high: rows a capture added while signed out to a received artist are held at commit time', async () => {
  const t = await pair('signedout');
  await t.sB.stop(); // signed out: captures are allowed, the role is forgotten
  addPost(t.B.db, 'acct-x', 'x-offline');
  const sB2 = service(t.relay, t.optsB);
  await sB2.start();
  addPost(t.A.db, 'acct-x', 'x2'); assert.equal((await t.sA.publishNow()).status, 'ok');
  await sB2.checkNow();
  assert.ok(postIds(t.B.db).has('x-offline'), 'the offline capture is still here');
  const hold = sB2.status().demotionHold;
  assert.ok(hold && hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  await t.sA.stop(); await sB2.stop();
});

test('medium: a received post moved into a taken slot (platform_key renamed) is reclaimed on re-join, so the artist applies again', async () => {
  const t = await pair('slot');
  await t.sB.stop(); // sharing off: an owner tool runs over received rows
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'slot-B'), { db: t.B.db }), true);
  const doc = JSON.parse(fs.readFileSync(path.join(BASE, 'slot-B', 'editions', 'local-edits.json'), 'utf8'));
  assert.equal(doc.fpv, 2, 'the marker names its fingerprint version');
  addAccount(t.B.db, 'acct-local');
  // An id no team row uses: a plain local id clash is edition-read-r1-3 (another unit).
  t.B.db.prepare("INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (1000,'acct-local','tiktok','tiktok','L1','ck-L1',?)").run(NOW);
  // The move tool: the target already has a tiktok slot, so the row's slot is renamed.
  t.B.db.prepare("UPDATE posts SET account_id = 'acct-local', platform_key = 'tiktok_2', canonical_key = 'ck-moved' WHERE external_post_id = 'x1'").run();
  const sB2 = service(t.relay, t.optsB);
  await sB2.start();
  addPost(t.A.db, 'acct-x', 'x2'); assert.equal((await t.sA.publishNow()).status, 'ok');
  await sB2.checkNow();
  const hold = sB2.status().demotionHold;
  assert.ok(hold, 'held until the user chooses');
  assert.deepEqual(hold.moved, ['artist:acct-local'], JSON.stringify(hold));
  assert.equal(sB2.releaseDemotionHold().ok, true);
  const c = await sB2.checkNow();
  assert.ok(c.status === 'ok' || c.status === 'unchanged', JSON.stringify(c));
  assert.deepEqual(postsOf(t.B.db, 'acct-local'), ['L1'], 'the moved row went back to the team');
  assert.deepEqual(postsOf(t.B.db, 'acct-x'), ['x1', 'x2'], 'and the received artist applies (no collision)');
  await t.sA.stop(); await sB2.stop();
});

test('medium: two held artists in one cycle are both shown; releasing them keeps both backups', async () => {
  const t = await pair('two');
  setWriter(t.relay, 'install-B'); await t.sA.refreshRole(); await t.sB.refreshRole();
  artistsPublished(await t.sB.publishNow());
  await t.sA.checkNow();
  setWriter(t.relay, 'install-A'); await t.sB.refreshRole(); await t.sB.checkNow(); await t.sA.refreshRole();
  assert.equal(t.sB.status().demotionHold, null, 'no hold right after the handoff');
  // Captures that land after the handoff check (a sweep in flight), in both artists.
  addPost(t.B.db, 'acct-x', 'x-unpub'); addPost(t.B.db, 'acct-y', 'y-unpub');
  addPost(t.A.db, 'acct-x', 'x2-by-A'); addPost(t.A.db, 'acct-y', 'y2-by-A');
  t.sA.notifyDataChanged(); artistsPublished(await t.sA.publishNow(), ['artist:acct-x', 'artist:acct-y']);
  await t.sB.checkNow();
  const hold = t.sB.status().demotionHold;
  assert.deepEqual(hold.partitions, ['artist:acct-x', 'artist:acct-y'], JSON.stringify(hold));
  assert.equal(hold.backups.length, 2);
  for (const b of hold.backups) assert.ok(fs.existsSync(b));
  assert.ok(postIds(t.B.db).has('x-unpub') && postIds(t.B.db).has('y-unpub'));
  const rel = t.sB.releaseDemotionHold();
  assert.equal(rel.ok, true);
  await t.sB.checkNow();
  assert.deepEqual(postsOf(t.B.db, 'acct-x'), postsOf(t.A.db, 'acct-x'));
  const demotion = JSON.parse(fs.readFileSync(path.join(BASE, 'two-B', 'editions', 'demotion.json'), 'utf8'));
  assert.deepEqual(demotion.released.backups.slice().sort(), hold.backups.slice().sort(), 'both copies stay protected');
  await t.sA.stop(); await t.sB.stop();
});

test('medium: a release lets go only of the artists it showed; another artist with unpublished rows is held on its own later', async () => {
  const t = await pair('shown');
  setWriter(t.relay, 'install-B'); await t.sA.refreshRole(); await t.sB.refreshRole();
  artistsPublished(await t.sB.publishNow());
  await t.sA.checkNow();
  setWriter(t.relay, 'install-A'); await t.sB.refreshRole(); await t.sB.checkNow(); await t.sA.refreshRole();
  addPost(t.B.db, 'acct-x', 'x-unpub'); addPost(t.B.db, 'acct-y', 'y-unpub');
  addPost(t.A.db, 'acct-x', 'x2-by-A'); // only acct-x comes this cycle
  artistsPublished(await t.sA.publishNow(), ['artist:acct-x']);
  await t.sB.checkNow();
  assert.deepEqual(t.sB.status().demotionHold.partitions, ['artist:acct-x']);
  assert.equal(t.sB.releaseDemotionHold().ok, true);
  await t.sB.checkNow();
  addPost(t.A.db, 'acct-y', 'y2-by-A');
  artistsPublished(await t.sA.publishNow(), ['artist:acct-y']);
  await t.sB.checkNow();
  assert.ok(postIds(t.B.db).has('y-unpub'), 'y-unpub was never shown, so it is not let go');
  assert.deepEqual(t.sB.status().demotionHold.partitions, ['artist:acct-y']);
  await t.sA.stop(); await t.sB.stop();
});

test('medium: a reset that clears no collisions but drops unpublished rows keeps its backup for good', async () => {
  const t = await pair('rst', { demotionBackupsKept: 1 });
  setWriter(t.relay, 'install-B'); await t.sA.refreshRole(); await t.sB.refreshRole();
  artistsPublished(await t.sB.publishNow());
  await t.sA.checkNow();
  setWriter(t.relay, 'install-A'); await t.sB.refreshRole(); await t.sB.checkNow(); await t.sA.refreshRole();
  addPost(t.B.db, 'acct-x', 'x-unpub');
  addPost(t.A.db, 'acct-x', 'x2-by-A'); artistsPublished(await t.sA.publishNow(), ['artist:acct-x']);
  const serverKey = serverKeyOf(t.sB, 'acct-x');
  assert.ok(serverKey, 'the receiver knows the server key');
  const r = await t.sB.resetPartitionFromTeam(serverKey);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!postIds(t.B.db).has('x-unpub'), 'the reset replaced the local rows (the user chose it)');
  assert.ok(backupHas(r.backupPath, 'x-unpub'), 'the backup holds them');
  const kept = JSON.parse(fs.readFileSync(path.join(BASE, 'rst-B', 'editions', 'reset-backups.json'), 'utf8'));
  assert.ok(kept.backups.some((b) => b.backupPath === r.backupPath), 'recorded as kept');
  for (let i = 0; i < 3; i += 1) { await new Promise((s) => setTimeout(s, 3)); assert.equal((await t.sB.resetPartitionFromTeam(serverKey)).ok, true); }
  assert.ok(fs.existsSync(r.backupPath), 'never pruned');
  await t.sA.stop(); await t.sB.stop();
});


// ---- Shared: a three-Mac world --------------------------------------------------
// A is the writer of org 1 (acct-x, acct-y), W the writer of org 2 (acct-w), and
// B, the Mac under test, a reader of org 1 that can sign into org 2. B keeps
// one demotion backup (keep-N = 1) so every prune that can happen does.

async function world(tag) {
  const kA = generateDeviceKeys('A'); const kB = generateDeviceKeys('B'); const kW = generateDeviceKeys('W');
  const r1 = createFakeEditionRelay({ devices: { 'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true }, 'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false } } });
  const r2 = createFakeEditionRelay({ devices: { 'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true }, 'install-B': { id: 'dev-B2', publicKey: kB.signPub, writer: false } } });
  const router = {
    rpc: (name, p) => ((p && p.p_org_id) === r2.orgId ? r2 : r1).rpc(name, p),
    storage: { ...r1.storage, download: (bucket, p) => (String(p).startsWith(r2.orgId) ? r2 : r1).storage.download(bucket, p) },
  };
  for (const k of Object.keys(r1)) if (!(k in router)) router[k] = r1[k];
  const A = freshDb('A'); const B = freshDb('B'); const W = freshDb('W');
  for (const id of ['acct-x', 'acct-y']) { addAccount(A.db, id); addPost(A.db, id, `${id.slice(-1)}1`); }
  addAccount(W.db, 'acct-w'); addPost(W.db, 'acct-w', 'w1');
  const ident = { orgId: r1.orgId };
  const optsB = { install: 'install-B', keys: kB, ...B, ud: `${tag}-B`, identity: () => ({ signedIn: true, orgId: ident.orgId, installId: 'install-B' }) };
  const sA = service(r1, { install: 'install-A', keys: kA, ...A, ud: `${tag}-A` });
  const sW = service(r2, { install: 'install-W', keys: kW, ...W, ud: `${tag}-W` });
  const extraB = { demotionBackupsKept: 1 }; // prune as hard as possible
  let sB = service(router, optsB, extraB);
  await sA.start(); await sW.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  assert.equal((await sW.publishNow()).status, 'ok');
  assert.equal((await sB.checkNow()).status, 'ok');
  let uid = 0;
  const w = {
    tag, r1, r2, A, B, W, sA, sW, ident, optsB, router,
    st: { role: 'reader', org: 1, held: false, n: 0 },
    facts: new Map(), // key -> { ext, caption? }: what only B ever wrote
    lost: new Map(), // key -> backup files that hold it (let go on an explicit choice)
    get sB() { return sB; },
    async ensureB() { if (!sB) { sB = service(router, optsB, extraB); await sB.start(); } return sB; },
    async stopB() { if (sB) { await sB.stop(); sB = null; } },
    capture(acct) {
      // After an org switch the artist may be gone: the capture recreates it.
      if (!B.db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(acct)) addAccount(B.db, acct);
      const id = `${tag}-b${++uid}`;
      // Ids far from the team's, so a plain id clash (edition-read-r1-3) never hides the invariant.
      B.db.prepare('INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?,?)')
        .run(100000 + uid, acct, 'tiktok', 'tiktok', id, `ck-${id}`, NOW);
      w.facts.set(id, { ext: id, acct }); return id;
    },
    // An in-place change to a row B received (a capture refreshing a value).
    // A later change to the same row supersedes the earlier one (the user's own).
    editReceived(acct) {
      const row = B.db.prepare('SELECT external_post_id AS e FROM posts WHERE account_id = ? AND id < 100000 ORDER BY id LIMIT 1').get(acct);
      if (!row) return null;
      const caption = `${tag}-edit${++uid}`;
      B.db.prepare('UPDATE posts SET caption = ? WHERE external_post_id = ?').run(caption, row.e);
      for (const k of [...w.facts.keys()]) if (k.startsWith(`cap:${row.e}:`)) { w.facts.delete(k); w.lost.delete(k); }
      w.facts.set(`cap:${row.e}:${caption}`, { ext: row.e, caption, acct });
      return caption;
    },
    // The team adds to both artists, so every receive applies over acct-x (where
    // B's signed-out captures and in-place changes land) as well as acct-y.
    teamCapture() { for (const acct of ['acct-x', 'acct-y']) addPost(A.db, acct, `${tag}-a${++uid}`); },
    async stopAll() { await sA.stop(); await sW.stop(); if (sB) await sB.stop(); },
  };
  return w;
}

const ud = (w) => path.join(BASE, w.optsB.ud);
function factIn(db, f) {
  return f.caption === undefined
    ? !!db.prepare('SELECT 1 FROM posts WHERE external_post_id = ?').get(f.ext)
    : !!db.prepare('SELECT 1 FROM posts WHERE external_post_id = ? AND caption = ?').get(f.ext, f.caption);
}
function backupHolds(file, f) {
  let db = null;
  try { db = new DatabaseSync(file, { readOnly: true }); return factIn(db, f); } catch (_) { return false; } finally { if (db) db.close(); }
}
// The backups the service promises never to prune: every copy of the waiting
// hold and of the released ones (demotion.json), and the kept reset copies.
function protectedBackupNames(w) {
  const dir = path.join(ud(w), 'editions');
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { return {}; } };
  const dem = read('demotion.json');
  const names = new Set();
  for (const h of [dem.hold, dem.released]) {
    if (!h) continue;
    for (const b of [h.backupPath, ...(Array.isArray(h.backups) ? h.backups : [])]) if (b) names.add(path.basename(b));
  }
  for (const r of (read('reset-backups.json').backups || [])) if (r && r.backupPath) names.add(path.basename(r.backupPath));
  return names;
}
// Facts B wrote that are neither on B nor with the team.
function lostFacts(w) {
  const out = [];
  for (const [k, f] of w.facts) if (!factIn(w.B.db, f) && !factIn(w.A.db, f) && !factIn(w.W.db, f)) out.push([k, f]);
  return out;
}

// ---- Part 1b: the critic's repros (rev 1) ------------------------------------------

test('high (critic C1): rows captured into a held artist after its backup are copied again before a release lets them go', async () => {
  const w = await world('c1');
  w.capture('acct-y'); // c1-early
  w.teamCapture(); await w.sA.publishNow();
  await w.sB.checkNow();
  const hold = w.sB.status().demotionHold;
  assert.ok(hold && hold.partitions.includes('artist:acct-y'), JSON.stringify(hold));
  await w.stopB(); // signed out: another capture into the SAME held artist
  w.capture('acct-y'); // c1-late
  const s = await w.ensureB();
  assert.ok(s.status().demotionHold, 'still held');
  const rel = s.releaseDemotionHold();
  assert.equal(rel.ok, true, JSON.stringify(rel));
  await s.checkNow();
  const kept = protectedBackupNames(w);
  for (const [k, f] of lostFacts(w)) {
    const holders = backupFiles(w.optsB.ud).filter((b) => backupHolds(b, f));
    assert.ok(holders.some((b) => kept.has(path.basename(b))), `${k} was let go with no kept backup holding it`);
  }
  assert.equal(lostFacts(w).length, 2, 'the team\'s data replaced both rows (the user chose it)');
  await w.stopAll();
});

test('high (critic C2): a plain signed-out capture into a received artist holds the org switch', async () => {
  const w = await world('c2');
  await w.stopB();
  const id = w.capture('acct-x'); // no owner tool, no marker
  w.ident.orgId = w.r2.orgId;
  const s = await w.ensureB(); await s.refreshRole();
  const c = await s.checkNow();
  assert.equal(c.status, 'skipped', JSON.stringify(c));
  const hold = s.status().demotionHold;
  assert.ok(hold && hold.kind === 'org_switch' && hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  assert.ok(postIds(w.B.db).has(id), 'nothing was removed before the user chose');
  assert.ok(protectedBackupNames(w).has(path.basename(hold.backupPath)), 'the hold\'s copy is kept');
  await w.stopAll();
});

test('medium (critic C3): an upgraded reader with no hold baselines holds a signed-out capture at its first apply', async () => {
  const w = await world('c3');
  await w.stopB();
  fs.rmSync(path.join(ud(w), 'editions', 'hold-baselines.json'), { force: true }); // a reader from before the baselines
  const id = w.capture('acct-x');
  const s = await w.ensureB();
  addPost(w.A.db, 'acct-x', 'c3-a2'); await w.sA.publishNow();
  await s.checkNow();
  assert.ok(postIds(w.B.db).has(id), 'the capture is still here');
  const hold = s.status().demotionHold;
  assert.ok(hold && hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  await w.stopAll();
});

test('low (critic L1): a hold whose backup is gone is not released without a new one', async () => {
  const w = await world('l1');
  w.capture('acct-y');
  w.teamCapture(); await w.sA.publishNow();
  await w.sB.checkNow();
  const hold = w.sB.status().demotionHold;
  assert.ok(hold, 'held');
  const dir = backupDir(w.optsB.ud);
  for (const b of hold.backups) fs.rmSync(b, { force: true });
  fs.chmodSync(dir, 0o500); // no new copy can be written
  let rel;
  try { rel = w.sB.releaseDemotionHold(); } finally { fs.chmodSync(dir, 0o700); }
  assert.equal(rel.ok, false, JSON.stringify(rel));
  assert.equal(rel.error, 'E_BACKUP');
  assert.ok(w.sB.status().demotionHold, 'still held');
  const ok = w.sB.releaseDemotionHold(); // a copy can be made again
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const kept = protectedBackupNames(w);
  assert.ok([...kept].some((n) => fs.existsSync(path.join(dir, n))), 'the new copy is kept');
  await w.stopAll();
});

test('high (critic C4): a second writer spell after a release is held again (W R L W R)', async () => {
  const w = await world('c4');
  const toWriter = async () => { setWriter(w.r1, 'install-B'); await w.sA.refreshRole(); await w.sB.refreshRole(); };
  const toReader = async () => {
    setWriter(w.r1, 'install-A'); await w.sB.refreshRole(); await w.sA.refreshRole();
    w.teamCapture(); w.sA.notifyDataChanged(); await w.sA.publishNow(); await w.sB.checkNow();
  };
  await toWriter(); w.capture('acct-y');
  await toReader();
  assert.ok(w.sB.status().demotionHold, 'first spell held');
  assert.equal(w.sB.releaseDemotionHold().ok, true); await w.sB.checkNow();
  await toWriter(); const second = w.capture('acct-y');
  await toReader();
  assert.ok(postIds(w.B.db).has(second), 'the second spell\'s capture is still here');
  assert.ok(w.sB.status().demotionHold, 'and held');
  await w.stopAll();
});

test('medium (critic C5): released copies survive later holds and releases with keep-N = 1', async () => {
  const w = await world('c5');
  w.capture('acct-x'); w.capture('acct-y');
  addPost(w.A.db, 'acct-x', 'c5-ax'); w.teamCapture(); await w.sA.publishNow();
  await w.sB.checkNow();
  assert.deepEqual(w.sB.status().demotionHold.partitions, ['artist:acct-x', 'artist:acct-y']);
  assert.equal(w.sB.releaseDemotionHold().ok, true); await w.sB.checkNow();
  for (let i = 0; i < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
    w.capture('acct-x'); addPost(w.A.db, 'acct-x', `c5-ac${i}`); await w.sA.publishNow(); await w.sB.checkNow();
    assert.ok(w.sB.status().demotionHold, `churn ${i} held`);
    assert.equal(w.sB.releaseDemotionHold().ok, true); await w.sB.checkNow();
  }
  const lost = lostFacts(w);
  assert.equal(lost.length, 5, 'each release let its rows go (the user chose it)');
  for (const [k, f] of lost) assert.ok(backupFiles(w.optsB.ud).some((b) => backupHolds(b, f)), `the copy of ${k} was pruned`);
  await w.stopAll();
});

// ---- Part 1c: the second critic's repros (rev 2) ---------------------------------

// Every fact only B wrote that this choice let go (gone everywhere, and not
// let go by an earlier choice) belongs to an artist the user was shown
// (`shown`, null = an unknown hold), and a copy the service keeps for good
// holds it. Earlier choices' copies must still exist.
function assertChosen(w, shown, label) {
  const files = backupFiles(w.optsB.ud);
  const kept = protectedBackupNames(w);
  for (const [k, f] of lostFacts(w)) {
    if (w.lost.has(k)) { assert.ok(w.lost.get(k).some((b) => fs.existsSync(b)), `${label}: the kept copy of ${k} was pruned`); continue; }
    assert.ok(!shown || shown.includes(`artist:${f.acct}`), `${label}: ${k} (${f.acct}) was let go, but the user was shown only ${shown && shown.join(', ')}`);
    const holders = files.filter((b) => backupHolds(b, f) && kept.has(path.basename(b)));
    assert.ok(holders.length, `${label}: ${k} was let go with no kept copy holding it`);
    w.lost.set(k, holders);
  }
}
// The release as the UI runs it: a refusal because more artists changed adds
// them to the hold (nothing let go); the user is shown the longer list and
// chooses again. -> the artists shown when the choice went through.
function releaseAsShown(s, expectAdded) {
  const asShown = (h) => [...h.partitions, ...h.kept, ...h.moved];
  let shown = asShown(s.status().demotionHold); // what the user sees when choosing
  const first = s.releaseDemotionHold();
  if (!expectAdded) { assert.equal(first.ok, true, JSON.stringify(first)); return shown; }
  assert.equal(first.ok, false, JSON.stringify(first));
  assert.equal(first.error, 'E_HOLD_CHANGED');
  assert.deepEqual(first.added, expectAdded);
  const h = s.status().demotionHold;
  for (const p of expectAdded) assert.ok(h.partitions.includes(p), `${p} is on the hold now: ${JSON.stringify(h)}`);
  for (const b of h.backups) assert.ok(fs.existsSync(b), `the hold's copy ${b} exists`);
  shown = asShown(h);
  const r = s.releaseDemotionHold();
  assert.equal(r.ok, true, JSON.stringify(r));
  return shown;
}

test('medium (critic2 M1, S2): an org-switch release with a capture in an artist the hold never showed adds it to the hold first', async () => {
  const w = await world('s2');
  await w.stopB(); w.capture('acct-x');
  w.ident.orgId = w.r2.orgId;
  const s = await w.ensureB(); await s.refreshRole(); await s.checkNow();
  assert.deepEqual(s.status().demotionHold.partitions, ['artist:acct-x']);
  const late = w.capture('acct-y'); // a sweep while the hold waits, into an artist the hold does not name
  const shown = releaseAsShown(s, ['artist:acct-y']);
  assert.ok(shown.includes('artist:acct-y'));
  await s.checkNow();
  assert.ok(!postIds(w.B.db).has(late), 'the second choice let it go (the user was shown it)');
  assertChosen(w, shown, 'S2');
  await w.stopAll();
});

test('medium (critic2 M1, S3): a demotion release that runs the re-join reset first shows the artists the reset would clear', async () => {
  const w = await world('s3');
  w.capture('acct-y'); w.teamCapture(); await w.sA.publishNow(); await w.sB.checkNow();
  assert.deepEqual(w.sB.status().demotionHold.partitions, ['artist:acct-y']);
  await w.stopB();
  w.capture('acct-x');
  assert.equal(markLocalEditsOverReceived(ud(w), { db: w.B.db }), true);
  w.B.db.prepare("UPDATE posts SET caption = 'tool-edit' WHERE external_post_id = 'x1'").run();
  w.facts.set('cap:x1', { ext: 'x1', caption: 'tool-edit', acct: 'acct-x' });
  const s = await w.ensureB();
  const shown = releaseAsShown(s, ['artist:acct-x']);
  await s.checkNow();
  assertChosen(w, shown, 'S3');
  await w.stopAll();
});

test('medium (critic2 S1): C J L C R keeps the second signed-out capture (past the walk\'s length)', async () => {
  const w = await world('s1');
  await w.stopB(); w.capture('acct-x');
  w.ident.orgId = w.r2.orgId;
  let s = await w.ensureB(); await s.refreshRole(); await s.checkNow();
  assert.deepEqual(s.status().demotionHold.partitions, ['artist:acct-x']);
  const shown = releaseAsShown(s, null); await s.checkNow();
  assertChosen(w, shown, 'S1 L');
  await w.stopB(); const late = w.capture('acct-x');
  w.ident.orgId = w.r1.orgId; setWriter(w.r1, 'install-A');
  s = await w.ensureB(); await s.refreshRole(); await w.sA.refreshRole();
  w.teamCapture(); w.sA.notifyDataChanged(); await w.sA.publishNow(); await s.checkNow();
  assert.ok(postIds(w.B.db).has(late), 'the late capture is still here');
  assert.ok(s.status().demotionHold, 'and held');
  await w.stopAll();
});

test('medium (critic2 S4): two holds add up; five releases with keep-N = 1 prune no copy', async () => {
  const w = await world('s4');
  setWriter(w.r1, 'install-B'); await w.sA.refreshRole(); await w.sB.refreshRole();
  w.capture('acct-x'); w.capture('acct-y');
  setWriter(w.r1, 'install-A'); await w.sB.refreshRole(); await w.sA.refreshRole();
  w.teamCapture(); w.sA.notifyDataChanged(); await w.sA.publishNow(); await w.sB.checkNow();
  assert.deepEqual(w.sB.status().demotionHold.partitions, ['artist:acct-x', 'artist:acct-y']);
  const first = releaseAsShown(w.sB, null); await w.sB.checkNow();
  assertChosen(w, first, 'S4 L');
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
    w.capture(i % 2 ? 'acct-x' : 'acct-y'); w.teamCapture(); await w.sA.publishNow(); await w.sB.checkNow();
    assert.ok(w.sB.status().demotionHold, `held ${i}`);
    const shown = releaseAsShown(w.sB, null); await w.sB.checkNow();
    assertChosen(w, shown, `S4 L${i}`);
  }
  assert.ok(lostFacts(w).length >= 4, 'each release let its rows go (the user chose it)');
  await w.stopAll();
});

test('low (critic2 L1): a release records the hash its kept copy holds, so a row written after the copy is checked again', async () => {
  const w = await world('l1b');
  w.capture('acct-y'); w.teamCapture(); await w.sA.publishNow(); await w.sB.checkNow();
  assert.ok(w.sB.status().demotionHold, 'held');
  await w.stopB(); w.capture('acct-y'); // the hold's copy is stale: the release takes a fresh one
  const s = await w.ensureB();
  // A capture lands from another connection after the fresh copy and before the
  // release records its choice (the fresh copy's hold record is the hook).
  let late = null;
  const rename = fs.renameSync;
  fs.renameSync = function (from, to) {
    const r = rename.apply(this, arguments);
    if (!late && String(to).endsWith(path.join('editions', 'demotion.json')) && (JSON.parse(fs.readFileSync(to, 'utf8')).hold || {}).backups) {
      const h = JSON.parse(fs.readFileSync(to, 'utf8')).hold;
      if (h.backups.length > 1) late = w.capture('acct-y');
    }
    return r;
  };
  let rel;
  try { rel = s.releaseDemotionHold(); } finally { fs.renameSync = rename; }
  assert.equal(rel.ok, true, JSON.stringify(rel));
  assert.ok(late, 'the hook ran after the fresh copy');
  w.teamCapture(); await w.sA.publishNow(); await s.checkNow();
  assert.ok(postIds(w.B.db).has(late), 'the row no copy holds was not let go');
  assert.ok(s.status().demotionHold && s.status().demotionHold.partitions.includes('artist:acct-y'), 'its artist is held again');
  await w.stopAll();
});

test('low (critic2 L3): a reset that clears a clashing row in another artist records its copy as kept before COMMIT', async () => {
  const seen = [];
  const t = await pair('l3', {
    demotionBackupsKept: 1,
    applyOptions: {
      ...APPLY,
      onBeforeCommit: (db, manifest, info) => {
        if (!info || !info.collisions || !Object.keys(info.collisions).length) return;
        let doc = {};
        try { doc = JSON.parse(fs.readFileSync(path.join(BASE, 'l3-B', 'editions', 'reset-backups.json'), 'utf8')); } catch (_) { /* none yet */ }
        seen.push({ collisions: info.collisions, kept: (doc.backups || []).map((b) => b.backupPath) });
      },
    },
  });
  // A new artist on the team whose post id B already uses for its own artist.
  addAccount(t.A.db, 'acct-z'); addPost(t.A.db, 'acct-z', 'z1');
  const zid = t.A.db.prepare("SELECT id FROM posts WHERE external_post_id = 'z1'").get().id;
  addAccount(t.B.db, 'acct-local');
  t.B.db.prepare('INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?,?)')
    .run(zid, 'acct-local', 'tiktok', 'tiktok', 'mine-z', 'ck-mine-z', NOW);
  artistsPublished(await t.sA.publishNow(), ['artist:acct-z']);
  await t.sB.checkNow();
  const key = serverKeyOf(t.sB, 'acct-z') || Object.keys(t.sB.status().receiver.partitions).find((k) => {
    const p = t.sB.status().receiver.partitions[k]; return p && p.lastError && p.lastError.code === 'E_EDITION_COLLISION';
  });
  assert.ok(key, JSON.stringify(t.sB.status().receiver.partitions));
  const r = await t.sB.resetPartitionFromTeam(key);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!postIds(t.B.db).has('mine-z'), 'the clashing row was cleared (the user chose it)');
  assert.ok(backupHas(r.backupPath, 'mine-z'), 'the copy holds it');
  assert.equal(seen.length, 1, JSON.stringify(seen));
  assert.ok(seen[0].kept.includes(r.backupPath), `recorded as kept before COMMIT: ${JSON.stringify(seen)}`);
  await t.sA.stop(); await t.sB.stop();
});

test('M1 wiring: the Status toast says the hold grew (E_HOLD_CHANGED) and claims nothing when it could not check (E_HOLD_CHECK)', async () => {
  const { pathToFileURL } = require('node:url');
  const SA = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', 'adapters', 'status-adapter.js')).href);
  assert.match(SA.recoveryMessage('hold', { ok: false, error: 'E_HOLD_CHANGED' }), /on the list now\. Nothing was changed/);
  const check = SA.recoveryMessage('hold', { ok: false, error: 'E_HOLD_CHECK' });
  assert.match(check, /Nothing was changed/);
  assert.doesNotMatch(check, /on the list/);
});

// ---- Part 2: every sequence up to length 4 ---------------------------------------
//   U  (first step only) an upgrade from before the hold baselines: B restarts
//      without hold-baselines.json
//   W  B becomes the writer of org 1 and captures into acct-y (not published yet)
//   P  B (writer) publishes; A receives
//   R  B becomes a reader of org 1; A captures, publishes; B receives
//   C  B signs out: a plain capture into acct-x and an in-place change to a
//      received acct-x row (no owner tool, so no marker)
//   O  B signs out: a capture, and an owner tool moves a received post into a
//      local artist (slot renamed) under the Tools guard's marker
//   J  B joins org 2 as a reader
//   H  while held: a capture into a held artist AND one into a received artist
//      the hold does not name (a sweep while the hold waits)
//   L  the user chooses the team's data (releaseDemotionHold)       explicit
//   X  the user resets acct-y from the team (resetPartitionFromTeam) explicit
// A step that cannot run in the current state (P while not writer, L with no
// hold, ...) ends the sequence there: it equals a shorter one. The invariant is
// checked after EVERY step, so only maximal sequences are run: each prefix is
// checked inside a longer run (a prefix is run on its own only when no longer
// sequence extends it).

const STEPS = ['U', 'W', 'P', 'R', 'C', 'O', 'J', 'H', 'L', 'X'];
const EXPLICIT = new Set(['L', 'X']);
const MAX_LEN = Number(process.env.FU_ROLE_SEQ_LEN) || 4;

function applicable(st, step) {
  switch (step) {
    case 'U': return st.n === 0;
    case 'W': return !(st.role === 'writer' && st.org === 1);
    case 'P': return st.role === 'writer';
    case 'R': return !(st.role === 'reader' && st.org === 1);
    case 'C': case 'O': return st.role !== 'off';
    case 'J': return st.org !== 2;
    case 'H': case 'L': return st.held;
    case 'X': return st.role === 'reader' && st.org === 1 && !st.held;
    default: return false;
  }
}

async function runStep(w, step) {
  const { r1 } = w;
  switch (step) {
    case 'U': {
      await w.stopB();
      fs.rmSync(path.join(ud(w), 'editions', 'hold-baselines.json'), { force: true });
      await w.ensureB();
      break;
    }
    case 'W': {
      w.ident.orgId = r1.orgId;
      setWriter(r1, 'install-B');
      await w.sA.refreshRole();
      const s = await w.ensureB(); await s.refreshRole();
      assert.equal(await s.role(), 'writer');
      w.capture('acct-y');
      s.notifyDataChanged();
      w.st = { ...w.st, role: 'writer', org: 1 };
      break;
    }
    case 'P': {
      const r = await w.sB.publishNow();
      assert.ok(['ok', 'partial'].includes(r.status), JSON.stringify(r));
      await w.sA.checkNow();
      break;
    }
    case 'R': {
      w.ident.orgId = r1.orgId;
      setWriter(r1, 'install-A');
      const s = await w.ensureB(); await s.refreshRole();
      await w.sA.refreshRole();
      w.teamCapture();
      w.sA.notifyDataChanged();
      await w.sA.publishNow();
      await s.checkNow();
      w.st = { ...w.st, role: 'reader', org: 1 };
      break;
    }
    case 'C': {
      await w.stopB();
      w.capture('acct-x');
      w.editReceived('acct-x');
      w.st = { ...w.st, role: 'off' };
      break;
    }
    case 'O': {
      await w.stopB();
      w.capture('acct-x');
      // The Tools guard records the edit (the received snapshot) before it runs.
      assert.equal(markLocalEditsOverReceived(ud(w), { db: w.B.db }), true);
      if (!w.B.db.prepare("SELECT 1 FROM accounts WHERE id = 'acct-local'").get()) addAccount(w.B.db, 'acct-local');
      if (!w.B.db.prepare("SELECT 1 FROM accounts WHERE id = 'acct-x'").get()) addAccount(w.B.db, 'acct-x');
      const moved = w.B.db.prepare("SELECT id FROM posts WHERE account_id IN ('acct-x', 'acct-y') ORDER BY id LIMIT 1").get();
      if (moved) w.B.db.prepare("UPDATE posts SET account_id = 'acct-local', platform_key = 'tiktok_2' WHERE id = ?").run(moved.id);
      w.st = { ...w.st, role: 'off' };
      break;
    }
    case 'J': {
      w.ident.orgId = w.r2.orgId;
      const s = await w.ensureB(); await s.refreshRole();
      await s.checkNow();
      w.st = { ...w.st, role: 'reader', org: 2 };
      break;
    }
    case 'H': {
      const h = w.sB.status().demotionHold;
      const has = (a) => !!w.B.db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(a);
      const named = (h.partitions || []).map((p) => p.replace(/^artist:/, ''));
      w.capture(named.find(has) || 'acct-y');
      // rev 2 (critic M1): an artist this Mac received that the hold never showed.
      const other = ['acct-x', 'acct-y', 'acct-w'].find((a) => has(a) && !named.includes(a));
      if (other) w.capture(other);
      break;
    }
    case 'L': {
      const s = w.sB;
      // What the user is shown when choosing (read BEFORE the release).
      const asShown = (h) => (h.unknown ? null : new Set([...h.partitions, ...h.kept, ...h.moved]));
      w.shown = asShown(s.status().demotionHold);
      let r = s.releaseDemotionHold();
      if (r.error === 'E_HOLD_CHANGED') {
        // More artists changed since the hold was shown: they were added to it,
        // nothing was let go; the user sees the longer list and chooses again.
        const h = s.status().demotionHold;
        assert.ok(r.added.length && r.added.every((p) => h.partitions.includes(p)), JSON.stringify({ r, h }));
        w.shown = asShown(h);
        r = s.releaseDemotionHold();
      }
      assert.equal(r.ok, true, JSON.stringify(r));
      if (w.st.role === 'reader') await s.checkNow();
      break;
    }
    case 'X': {
      w.shown = new Set(['artist:acct-y']);
      const key = serverKeyOf(w.sB, 'acct-y');
      if (key) await w.sB.resetPartitionFromTeam(key);
      break;
    }
    default: throw new Error(step);
  }
  w.st.n += 1;
  w.st.held = !!(w.sB && w.sB.status().demotionHold);
}

// After each step: everything only B wrote (rows and in-place values) is on B,
// or with the team (it can be received again), or, only after an explicit
// choice, in a backup the service keeps for good; and that backup stays.
function checkInvariant(w, seq, step) {
  const files = backupFiles(w.optsB.ud);
  let kept = null;
  for (const [k, f] of w.facts) {
    if (factIn(w.B.db, f) || factIn(w.A.db, f) || factIn(w.W.db, f)) { w.lost.delete(k); continue; }
    if (w.lost.has(k)) {
      assert.ok(w.lost.get(k).some((b) => fs.existsSync(b)), `${seq}: the only backup of ${k} was pruned at ${step}`);
      continue;
    }
    assert.ok(EXPLICIT.has(step), `${seq}: ${k} was deleted at ${step} without the user's choice`);
    // rev 2 (critic M1): the choice covers only the artists it showed.
    assert.ok(!w.shown || w.shown.has(`artist:${f.acct}`), `${seq}: ${k} (${f.acct}) was let go at ${step}, but the user was shown only ${[...w.shown].join(', ')}`);
    const holders = files.filter((b) => backupHolds(b, f));
    assert.ok(holders.length > 0, `${seq}: ${k} was deleted at ${step} with no backup`);
    kept = kept || protectedBackupNames(w);
    const keptHolders = holders.filter((b) => kept.has(path.basename(b)));
    assert.ok(keptHolders.length > 0, `${seq}: ${k} was deleted at ${step}; its backup can be pruned`);
    w.lost.set(k, keptHolders);
  }
}

// The walk is a depth-first search over the sequence tree, driven by the real
// states: each run starts a fresh world and follows the leftmost branch not yet
// explored, choosing at each step the first applicable step (in the CURRENT
// state) whose subtree is not done. A prefix is done when it is MAX_LEN long,
// or when every step applicable after it is done. One run per leaf.
// `first` (a list of steps): walk only the subtrees that start with them.
async function walk(first) {
  const allowed = (p, s) => p !== '' || !first || first.includes(s);
  const stAfter = new Map(); // prefix -> state after it
  const done = new Set();
  const checked = new Set();
  const childrenDone = (p) => stAfter.has(p) && STEPS.every((s) => !allowed(p, s) || !applicable(stAfter.get(p), s) || done.has(p + s));
  let ran = 0;
  while (!done.has('')) {
    const w = await world(`q${ran}`);
    if (!ran) assert.deepEqual({ ...w.st }, INITIAL, 'the shards pick their first steps from INITIAL');
    stAfter.set('', { ...w.st });
    let p = '';
    try {
      while (p.length < MAX_LEN) {
        const step = STEPS.find((s) => allowed(p, s) && applicable(w.st, s) && !done.has(p + s));
        if (!step) break;
        await runStep(w, step);
        p += step;
        checkInvariant(w, p, step);
        checked.add(p);
        stAfter.set(p, { ...w.st });
      }
    } finally {
      await w.stopAll();
      for (const d of [w.A, w.B, w.W]) { try { d.db.close(); } catch (_) { /* closed */ } }
    }
    ran += 1;
    // Mark the leaf, then every prefix whose subtree is now explored.
    done.add(p);
    for (let i = p.length - 1; i >= 0; i -= 1) if (childrenDone(p.slice(0, i))) done.add(p.slice(0, i)); else break;
  }
  const byLen = [0, 0, 0, 0, 0];
  for (const q of checked) byLen[Math.min(q.length, 4)] += 1;
  return { byLen, ran };
}

// FU-ROLE rev 2 (critic L2): the length-4 walk is about 2,000 real builds and
// applies, minutes of CPU. It is split by first step across child processes
// (FU_ROLE_SHARDS, default up to 4), each walking whole subtrees, so the same
// sequences are checked in a fraction of the wall time. FU_ROLE_FIRST marks a
// child: it walks only its subtrees and prints its counts.
const SHARD_OF = process.env.FU_ROLE_FIRST ? process.env.FU_ROLE_FIRST.split('') : null;
const SHARDS = Number(process.env.FU_ROLE_SHARDS) || Math.max(1, Math.min(4, os.availableParallelism() - 1));
const INITIAL = { role: 'reader', org: 1, held: false, n: 0 }; // world()'s state

function runShard(first) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test-name-pattern=^invariant', __filename], {
      // NODE_TEST_CONTEXT is dropped: the child reports as a plain run, not to this runner.
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), FU_ROLE_FIRST: first.join(''), FU_ROLE_SEQ_LEN: String(MAX_LEN) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ first, code, out }));
  });
}

test(`invariant: every transition sequence up to length ${MAX_LEN}`, { timeout: 60 * 60 * 1000 }, async () => {
  let byLen = [0, 0, 0, 0, 0];
  let ran = 0;
  const firsts = STEPS.filter((s) => applicable(INITIAL, s));
  if (SHARD_OF || SHARDS <= 1 || MAX_LEN < 3) {
    ({ byLen, ran } = await walk(SHARD_OF));
    if (SHARD_OF) console.log(`[fu-role-shard] ${SHARD_OF.join('')} ${byLen.join(',')} ${ran}`);
  } else {
    const groups = Array.from({ length: Math.min(SHARDS, firsts.length) }, () => []);
    firsts.forEach((s, i) => groups[i % groups.length].push(s));
    for (const r of await Promise.all(groups.map(runShard))) {
      const m = /\[fu-role-shard\] (\w+) ([\d,]+) (\d+)/.exec(r.out);
      assert.ok(r.code === 0 && m && m[1] === r.first.join(''), `walk shard ${r.first.join('')} failed (exit ${r.code}):\n${r.out.split('\n').filter((l) => /AssertionError|Error|\u2716|at /.test(l)).slice(0, 30).join('\n')}`);
      m[2].split(',').forEach((n, i) => { byLen[i] += Number(n); });
      ran += Number(m[3]);
    }
  }
  const total = byLen.reduce((a, b) => a + b, 0);
  console.log(`[fu-role] checked ${total} sequences (by length ${byLen.slice(1).join('/')}) in ${ran} runs${SHARD_OF ? ` (shard ${SHARD_OF.join('')})` : ''}`);
  if (!SHARD_OF) assert.ok(byLen[Math.min(MAX_LEN, 4)] >= [0, 5, 20, 90, 300][Math.min(MAX_LEN, 4)], `checked ${total} sequences in ${ran} runs (${byLen.join('/')})`);
});
