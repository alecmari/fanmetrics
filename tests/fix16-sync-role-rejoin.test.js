'use strict';

// fix16 sync-role2: the two items the revision-3 critic left open.
//   HIGH    the local-edits marker survived a spell as WRITER, and the later
//           re-join reset deleted artists (and the org roster) whose heads were
//           this Mac's own editions, which the receiver never applies
//           (E_EDITION_SELF_HEAD): data that could never be received again.
//   MEDIUM  a received artist merged into a LOCAL-ONLY artist while sharing was
//           off: the re-join reset left the moved rows in the local artist, so
//           the team's edition of the source artist collided with them and was
//           refused forever (the reader never matched the writer).
// Invariant: no role transition (writer <-> reader, re-join, org switch)
// deletes data that cannot be received again without a backup AND the user's
// explicit choice (releaseDemotionHold).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-sync-role-rejoin');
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
const postsOf = (db, acct) => db.prepare('SELECT external_post_id AS e FROM posts WHERE account_id = ? ORDER BY external_post_id').all(acct).map((r) => r.e);
const accountIds = (db) => db.prepare('SELECT id FROM accounts ORDER BY id').all().map((r) => r.id);
const markerPath = (ud) => path.join(BASE, ud, 'editions', 'local-edits.json');
const backups = (ud) => { try { return fs.readdirSync(path.join(BASE, ud, 'editions', 'demotion-backups')); } catch (_) { return []; } };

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

// A writes x/y/z, B receives them.
async function pair(ud, artists = ['acct-x', 'acct-y', 'acct-z']) {
  const kA = generateDeviceKeys('A');
  const kB = generateDeviceKeys('B');
  const relay = createFakeEditionRelay({ devices: {
    'install-A': { id: 'dev-A', publicKey: kA.signPub, writer: true },
    'install-B': { id: 'dev-B', publicKey: kB.signPub, writer: false },
  } });
  const A = freshDb('A');
  const B = freshDb('B');
  for (const id of artists) { addAccount(A.db, id); addPost(A.db, id, `${id.slice(-1)}1`); }
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${ud}-A` });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${ud}-B` });
  await sA.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  assert.equal((await sB.checkNow()).status, 'ok');
  return { relay, kA, kB, A, B, sA, sB };
}
const setWriter = (relay, install) => {
  for (const [id, d] of relay.devices) d.writer = id === install;
};

// critic3/rejoin-selfhead.js: the marker is written while sharing is off, then
// B serves a spell as writer and the role moves back to A.
test('HIGH: a local-edits marker does not outlive a full publish as writer; nothing only this Mac published is deleted', async () => {
  const { relay, kB, B, sA, sB } = await pair('selfhead');
  await sB.stop(); // sharing off on B
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'selfhead-B'), { db: B.db }), true);
  B.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE account_id = 'acct-x'").run();
  B.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-x'").run(NOW);
  // The writer moves to B while it is off; B comes back as the writer.
  setWriter(relay, 'install-B');
  await sA.refreshRole();
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'selfhead-B' });
  await sB2.start();
  assert.equal(await sB2.role(), 'writer');
  // rev 2 (critic C1): the marker outlives the start of the spell, and goes
  // only once a publish cycle succeeded in full.
  assert.equal(fs.existsSync(markerPath('selfhead-B')), true, 'becoming the writer alone keeps the marker');
  assert.equal((await sB2.publishNow()).status, 'ok');
  assert.equal(fs.existsSync(markerPath('selfhead-B')), false, 'a full publish drops the marker');
  // The writer moves back to A; A has nothing new.
  setWriter(relay, 'install-A');
  await sA.refreshRole();
  await sA.publishNow();
  await sB2.refreshRole();
  const before = { y: postsOf(B.db, 'acct-y'), z: postsOf(B.db, 'acct-z'), accounts: accountIds(B.db) };
  const c = await sB2.checkNow();
  assert.notEqual(c.reason, 'local_edits_over_team_data', JSON.stringify(c));
  for (const r of c.results || []) {
    if (r.status === 'refused') assert.equal(r.code, 'E_EDITION_SELF_HEAD', JSON.stringify(r));
  }
  assert.deepEqual(postsOf(B.db, 'acct-y'), before.y, 'acct-y kept');
  assert.deepEqual(postsOf(B.db, 'acct-z'), before.z, 'acct-z kept (only B published it)');
  assert.deepEqual(postsOf(B.db, 'acct-z'), ['z1']);
  assert.deepEqual(accountIds(B.db), before.accounts, 'no artist row deleted');
  await sA.stop(); await sB2.stop();
});

// The marker is written AFTER a writer spell (writer -> sharing off -> tool ->
// re-join as reader). Partitions this Mac published after it last applied them
// may have its own edition as their head: the reset keeps them and only gives
// the moved rows back, and only once the user chose.
test('HIGH: after a writer spell, the re-join reset never deletes partitions this Mac published, and waits for the user', async () => {
  const { relay, kB, B, sA, sB } = await pair('afterw');
  setWriter(relay, 'install-B');
  await sA.refreshRole(); await sB.refreshRole();
  assert.equal((await sB.publishNow()).status, 'ok');
  await sB.stop(); // sharing off; the role file is forgotten
  setWriter(relay, 'install-A');
  await sA.refreshRole();
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'afterw-B'), { db: B.db }), true);
  addAccount(B.db, 'acct-local');
  B.db.prepare("UPDATE posts SET account_id = 'acct-local' WHERE account_id = 'acct-z'").run();
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'afterw-B' });
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.status, 'skipped', JSON.stringify(c));
  assert.deepEqual(postsOf(B.db, 'acct-local'), ['z1'], 'nothing changed before the user chose');
  const hold = sB2.status().demotionHold;
  assert.ok(hold && hold.backupPath && fs.existsSync(hold.backupPath), 'held with a backup');
  const rel = sB2.releaseDemotionHold();
  assert.equal(rel.ok, true);
  await sB2.checkNow();
  assert.deepEqual(postsOf(B.db, 'acct-z'), ['z1'], 'acct-z (headed by B\'s own edition) is given its row back, not deleted');
  assert.deepEqual(postsOf(B.db, 'acct-local'), []);
  for (const id of ['acct-x', 'acct-y', 'acct-z']) assert.ok(accountIds(B.db).includes(id), `${id} kept`);
  assert.ok(B.db.prepare('SELECT COUNT(*) AS n FROM edition_reader_state').get().n > 0, 'kept partitions keep their applied state');
  assert.equal(fs.existsSync(markerPath('afterw-B')), false);
  await sA.stop(); await sB2.stop();
});

// critic3/rejoin-local-target.js, with the user's choice.
test('MEDIUM: a received artist merged into a local-only artist is held, then matches the writer once the user chooses', async () => {
  const { relay, kB, A, B, sA, sB } = await pair('local', ['acct-x', 'acct-y']);
  await sB.stop();
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'local-B'), { db: B.db }), true);
  addAccount(B.db, 'acct-local');
  // The local artist's own capture. Its id is set clear of the writer's: a
  // reader-local row whose surrogate id the writer later reuses collides on any
  // apply, role change or not (reported separately, not part of this fix).
  B.db.prepare('INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?,?)')
    .run(1000, 'acct-local', 'tiktok', 'tiktok', 'own-1', 'ck-own-1', NOW);
  B.db.prepare("UPDATE posts SET account_id = 'acct-local' WHERE account_id = 'acct-x'").run();
  B.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-x'").run(NOW);
  addPost(A.db, 'acct-x', 'x2');
  assert.equal((await sA.publishNow()).status, 'ok');
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'local-B' });
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.reason, 'local_edits_over_team_data', JSON.stringify(c));
  const hold = sB2.status().demotionHold;
  assert.equal(hold.kind, 'rejoin');
  assert.ok(hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  assert.ok(hold.backupPath && fs.existsSync(hold.backupPath), 'backup before anything is replaced');
  assert.ok(path.basename(hold.backupPath).startsWith('before-rejoin-'));
  assert.deepEqual(postsOf(B.db, 'acct-local'), ['own-1', 'x1'], 'held: nothing deleted yet');
  assert.ok(fs.existsSync(markerPath('local-B')), 'the marker waits for the choice');
  // The user chooses the team's data.
  assert.equal(sB2.releaseDemotionHold().ok, true);
  const c2 = await sB2.checkNow();
  assert.equal(c2.status, 'ok', JSON.stringify(c2));
  assert.deepEqual(postsOf(B.db, 'acct-x'), postsOf(A.db, 'acct-x'), 'acct-x matches the writer');
  assert.deepEqual(postsOf(B.db, 'acct-x'), ['x1', 'x2']);
  assert.deepEqual(postsOf(B.db, 'acct-y'), postsOf(A.db, 'acct-y'));
  assert.deepEqual(postsOf(B.db, 'acct-local'), ['own-1'], 'the local artist keeps its own capture');
  assert.equal(fs.existsSync(markerPath('local-B')), false, 'marker consumed');
  // Later checks stay clean (no refusal left behind).
  addPost(A.db, 'acct-x', 'x3'); await sA.publishNow();
  const c3 = await sB2.checkNow();
  assert.equal(c3.status, 'ok', JSON.stringify(c3));
  assert.deepEqual(postsOf(B.db, 'acct-x'), ['x1', 'x2', 'x3']);
  await sA.stop(); await sB2.stop();
});

test('a marker with no change to the team\'s rows (a preview, an undone tool) is dropped with no hold and no backup', async () => {
  const { relay, kB, A, B, sA, sB } = await pair('noop', ['acct-x', 'acct-y']);
  await sB.stop();
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'noop-B'), { db: B.db }), true);
  addPost(A.db, 'acct-y', 'y2'); await sA.publishNow();
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'noop-B' });
  await sB2.start();
  const c = await sB2.checkNow();
  assert.equal(c.status, 'ok', JSON.stringify(c));
  assert.equal(sB2.status().demotionHold, null);
  assert.deepEqual(postsOf(B.db, 'acct-y'), ['y1', 'y2']);
  assert.equal(fs.existsSync(markerPath('noop-B')), false);
  assert.deepEqual(backups('noop-B'), []);
  await sA.stop(); await sB2.stop();
});

test('the marker keeps the snapshot of the FIRST tool of a spell (it predates every local edit)', async () => {
  const { B, sA, sB } = await pair('snap', ['acct-x']);
  await sB.stop();
  const ud = path.join(BASE, 'snap-B');
  assert.equal(markLocalEditsOverReceived(ud, { db: B.db }), true);
  const first = JSON.parse(fs.readFileSync(markerPath('snap-B'), 'utf8'));
  const postId = B.db.prepare("SELECT id FROM posts WHERE external_post_id = 'x1'").get().id;
  assert.deepEqual(first.received['acct-x'].posts, [[postId, postId]]);
  addPost(B.db, 'acct-x', 'x-local'); // a later local edit
  assert.equal(markLocalEditsOverReceived(ud, { db: B.db, at: '2099-01-01T00:00:00Z' }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(markerPath('snap-B'), 'utf8')), first, 'unchanged by a later tool');
  // A snapshot that cannot be taken refuses (the guard then refuses the tool).
  fs.rmSync(markerPath('snap-B'));
  assert.equal(markLocalEditsOverReceived(ud, { db: { prepare() { throw new Error('locked'); } } }), false);
  assert.equal(fs.existsSync(markerPath('snap-B')), false);
  await sA.stop();

});
