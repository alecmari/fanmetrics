'use strict';

// fix16 wire w-sync revision 2 (critic findings, repros turned into tests):
//   C1  a former writer that dismisses a callout (reader-written columns) is not
//       held at commit; a genuine unpublished capture still is.
//   C2  the backup of a reset that cleared rows survives later resets (keep-N
//       prune), and the prune orders by the stamp inside the name.
//   C3  clearCollidingRows cascades per child column, not per child table.
//   C4  the reset backup is named after the local artist, not the server key.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-wire-sync-hold');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { _internal: applyInternal } = require('../electron/v2/sync/edition-apply');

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

function service(relay, { install, keys, file, db, ud }, extra = {}) {
  return createEditionSyncService({
    ...extra,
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

const backupsDir = (ud) => path.join(BASE, ud, 'editions', 'demotion-backups');
const holds = (svc) => svc.status().demotionHold;

async function handoff(t) {
  assert.equal((await t.sA.publishNow()).status, 'ok');
  await t.sB.checkNow();
  t.relay.devices.get('install-A').writer = false;
  t.relay.devices.get('install-B').writer = true;
  await t.sA.refreshRole();
  await t.sA.checkNow();
  assert.equal(holds(t.sA), null, 'no hold right after the handoff');
  await t.sB.refreshRole();
}
async function bPublishesPost(t, ext) {
  addPost(t.B.db, 'acct-x', ext);
  t.sB.notifyDataChanged();
  assert.equal((await t.sB.publishNow()).status, 'ok');
}
const ackSeed = (a) => {
  addAccount(a, 'acct-x'); addPost(a, 'acct-x', 'x1');
  a.prepare("INSERT INTO pitch_status_events (id,account_id,platform_key,new_status,occurred_at,seen) VALUES ('ev1','acct-x','groover','accepted',?,0)").run(NOW);
};

test('C1: a former writer that dismisses a callout is not held; the team\'s edition applies and the dismissal stays', async () => {
  const t = await team('ack', ackSeed);
  await handoff(t);
  // A, now a reader, dismisses the callout (reader-local columns).
  t.A.db.prepare("UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE id = 'ev1'").run(NOW);
  await bPublishesPost(t, 'x2-by-B');
  const r = await t.sA.checkNow();
  assert.ok(r.results.every((x) => x.status !== 'refused'), JSON.stringify(r.results));
  assert.equal(holds(t.sA), null);
  assert.deepEqual(posts(t.A.db, 'acct-x'), ['x1', 'x2-by-B']);
  const ev = t.A.db.prepare("SELECT seen, acknowledged_at a FROM pitch_status_events WHERE id = 'ev1'").get();
  assert.equal(ev.seen, 1, 'the dismissal is the reader\'s own');
  assert.equal(ev.a, NOW);
  // A second team edition after the dismissal: still not held (received baseline).
  await bPublishesPost(t, 'x3-by-B');
  await t.sA.checkNow();
  assert.equal(holds(t.sA), null);
  assert.deepEqual(posts(t.A.db, 'acct-x'), ['x1', 'x2-by-B', 'x3-by-B']);
  await t.sA.stop(); await t.sB.stop();
});

test('C1: the ack\'s date_resolved fill on a reader is not mistaken for a capture', async () => {
  const t = await team('dres', (a) => {
    ackSeed(a);
    a.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, status, date_pitched)
      VALUES ('acct-x','groover','Curator','List','Song','pending','2026-09-01')`).run();
  });
  await handoff(t);
  t.A.db.prepare("UPDATE pitch_submissions SET date_resolved = '2026-09-30' WHERE track_title = 'Song'").run();
  t.A.db.prepare("UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE id = 'ev1'").run(NOW);
  await bPublishesPost(t, 'x2-by-B');
  await t.sA.checkNow();
  assert.equal(holds(t.sA), null);
  assert.deepEqual(posts(t.A.db, 'acct-x'), ['x1', 'x2-by-B']);
  await t.sA.stop(); await t.sB.stop();
});

test('C1: ack, release, ack again is not re-held; a real unpublished capture still is', async () => {
  const t = await team('rel', ackSeed);
  await handoff(t);
  // A genuine capture A never published lands after the handoff check.
  addPost(t.A.db, 'acct-x', 'x-unpublished');
  await bPublishesPost(t, 'x2-by-B');
  const r = await t.sA.checkNow();
  const res = r.results.find((x) => x.status === 'refused');
  assert.equal(res && res.code, 'E_EDITION_HELD', JSON.stringify(r.results));
  assert.deepEqual(holds(t.sA).partitions, ['artist:acct-x']);
  assert.ok(posts(t.A.db, 'acct-x').includes('x-unpublished'), 'nothing replaced while held');
  // The user chooses the team's data.
  const rel = t.sA.releaseDemotionHold();
  assert.equal(rel.ok, true, JSON.stringify(rel));
  await t.sA.checkNow();
  assert.equal(holds(t.sA), null);
  assert.deepEqual(posts(t.A.db, 'acct-x'), ['x1', 'x2-by-B']);
  // Ack, then another team edition: not held again.
  t.A.db.prepare("UPDATE pitch_status_events SET seen = 1, acknowledged_at = ? WHERE id = 'ev1'").run(NOW);
  await bPublishesPost(t, 'x3-by-B');
  await t.sA.checkNow();
  assert.equal(holds(t.sA), null);
  assert.deepEqual(posts(t.A.db, 'acct-x'), ['x1', 'x2-by-B', 'x3-by-B']);
  await t.sA.stop(); await t.sB.stop();
});

test('C2 + C4: four resets keep the first backup (the only copy of the cleared row); it is named after the local artist', async () => {
  const t = await team('prune', (a, b) => {
    addAccount(a, 'acct-x'); addPost(a, 'acct-x', 'w-1');
    addAccount(b, 'acct-local'); addPost(b, 'acct-local', 'mine-1');
  });
  assert.equal((await t.sA.publishNow()).status, 'ok');
  await t.sB.checkNow();
  const key = [...t.relay.heads.values()].find((x) => x.partition_key !== 'org').partition_key;
  const first = await t.sB.resetPartitionFromTeam(key);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.match(path.basename(first.backupPath), /^before-rejoin-.*-acct-x\.sqlite$/, 'C4: the local artist, not the server key');
  const paths = [first.backupPath];
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 5));
    const r = await t.sB.resetPartitionFromTeam(key);
    assert.equal(r.ok, true, JSON.stringify(r));
    paths.push(r.backupPath);
  }
  assert.ok(fs.existsSync(first.backupPath), 'the first reset backup survives');
  const bk = new DatabaseSync(first.backupPath, { readOnly: true });
  assert.ok(bk.prepare("SELECT 1 FROM posts WHERE external_post_id = 'mine-1'").get(), 'it holds the cleared row');
  bk.close();

  // C2: the prune orders by the stamp inside the name. Three older-looking
  // copies; the oldest stamp goes first, whatever its prefix.
  const dir = backupsDir('prune-B');
  for (const f of fs.readdirSync(dir)) if (path.join(dir, f) !== first.backupPath) fs.rmSync(path.join(dir, f));
  const oldest = 'before-reader-2020-01-01T00-00-00-000Z-acct-x.sqlite';
  const older = 'before-reader-2020-02-01T00-00-00-000Z-acct-x.sqlite';
  const future = 'before-org-switch-2099-01-01T00-00-00-000Z.sqlite';
  for (const f of [oldest, older, future]) fs.writeFileSync(path.join(dir, f), '');
  const again = await t.sB.resetPartitionFromTeam(key);
  assert.equal(again.ok, true);
  const left = fs.readdirSync(dir);
  assert.ok(!left.includes(oldest), 'the oldest stamp was pruned');
  assert.ok(left.includes(future) && left.includes(older), JSON.stringify(left));
  assert.ok(left.includes(path.basename(again.backupPath)));
  assert.ok(left.includes(path.basename(first.backupPath)), 'protected reset copy is outside the keep-3 budget');
  await t.sA.stop(); await t.sB.stop();
});

test('C3: clearCollidingRows cascades into a child for each FK column, even when two parents share a value', () => {
  const M = freshDb('c3-main');
  const E = freshDb('c3-ed');
  for (const d of [M.db, E.db]) addAccount(d, 'acct-a');
  const rel = (d, id, ck) => d.prepare("INSERT INTO releases (id,account_id,title,canonical_key,created_at,updated_at) VALUES (?, 'acct-a', ?, ?, ?, ?)").run(id, id, ck, NOW, NOW);
  const post = (d, id, ext) => d.prepare("INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?, 'acct-a','tiktok','tiktok',?,?,?)").run(id, ext, `ck-${ext}`, NOW);
  const link = (d, id, postId, releaseId) => d.prepare("INSERT INTO post_release_links (id,account_id,post_id,release_id,match_type,linked_at) VALUES (?, 'acct-a', ?, ?, 'manual', ?)").run(id, postId, releaseId, NOW);
  post(M.db, 5, 'local-5'); post(M.db, 9, 'local-9');
  rel(M.db, '5', 'ck-r5'); rel(M.db, 'R', 'ck-rR');
  link(M.db, 1, 5, 'R'); // child of post 5
  link(M.db, 2, 9, '5'); // child of release '5' (same value as post 5)
  post(E.db, 5, 'team-5');
  rel(E.db, '5', 'ck-team-r5');
  E.db.close();
  M.db.exec(`ATTACH DATABASE '${E.file.replace(/'/g, "''")}' AS ed`);
  M.db.exec('PRAGMA foreign_keys = OFF'); // as applyEdition runs it
  M.db.exec('BEGIN');
  applyInternal.clearCollidingRows(M.db, ['posts', 'releases']);
  const left = M.db.prepare('SELECT id FROM post_release_links ORDER BY id').all().map((r) => r.id);
  M.db.exec('ROLLBACK');
  assert.deepEqual(left, [], 'both links went: post 5\'s and release 5\'s');
  M.db.close();
});
