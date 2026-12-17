'use strict';

// fix16 sync-role revision 3: role transitions on realistic fixtures.
//   C1 (critic2/c1-collect.js)  every collected artist has a local run log
//        (scrape_runs, health_events, raw_scrape_results). That log is folded into
//        the artist content hash through the collection-status document, is
//        local to each Mac and never deleted by an apply, so it must not make a
//        former writer's received rows look "never published".
//   merge-move-r2-7  sharing off, an owner tool over received rows, sharing on:
//        the team's editions replace the local edit (full re-apply) once the
//        user chose it (sync-role2), they never resume over it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-sync-role-real');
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
const postIds = (db) => db.prepare('SELECT external_post_id AS e FROM posts ORDER BY id').all().map((r) => r.e);
const postsOf = (db, acct) => db.prepare('SELECT external_post_id AS e FROM posts WHERE account_id = ? ORDER BY external_post_id').all(acct).map((r) => r.e);

// A collection run as the sweep leaves it: the run, its raw result and a health event.
let runN = 0;
function collect(db, acct, at) {
  const id = `run-${++runN}`;
  db.prepare('INSERT INTO scrape_runs (id,account_id,platform_key,base_platform,run_type,status,started_at,finished_at,duration_ms,meta_json) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, acct, 'tiktok', 'tiktok', 'full', 'success', at, at, 10, '{}');
  db.prepare('INSERT INTO raw_scrape_results (run_id,account_id,platform_key,base_platform,raw_json,captured_at) VALUES (?,?,?,?,?,?)')
    .run(id, acct, 'tiktok', 'tiktok', JSON.stringify({ warnings: [`w-${id}`] }), at);
  db.prepare('INSERT INTO health_events (occurred_at,source,error_code,account_id,platform_key,detail_json) VALUES (?,?,?,?,?,?)')
    .run(at, 'scraper', 'E_SLOW', acct, 'tiktok', '{}');
}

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

// A (writer) and B (reader), both with a run log for every artist.
async function collectedPair(ud) {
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
  collect(A.db, 'acct-x', '2026-09-29T01:00:00Z'); collect(A.db, 'acct-y', '2026-09-29T01:00:00Z');
  const sA = service(relay, { install: 'install-A', keys: kA, ...A, ud: `${ud}-A` });
  const sB = service(relay, { install: 'install-B', keys: kB, ...B, ud: `${ud}-B` });
  await sA.start(); await sB.start();
  assert.equal((await sA.publishNow()).status, 'ok');
  assert.equal((await sB.checkNow()).status, 'ok');
  return { relay, kA, kB, A, B, sA, sB };
}

async function handOff(relay, sA, sB) {
  relay.devices.get('install-A').writer = false;
  relay.devices.get('install-B').writer = true;
  await sA.refreshRole(); await sB.refreshRole();
}

// critic2/c1-collect.js as a permanent test (fails on 1068da6b: held on artist:acct-y).
test('C1: a collected former writer that received the team\'s editions is not held after demotion.json is lost', async () => {
  const { relay, kA, A, B, sA, sB } = await collectedPair('cc');
  await handOff(relay, sA, sB);
  addPost(B.db, 'acct-y', 'y-late-B'); collect(B.db, 'acct-y', '2026-09-30T01:00:00Z');
  assert.equal((await sB.publishNow()).status, 'ok');
  const c = await sA.checkNow();
  assert.equal(c.status, 'ok', JSON.stringify(c));
  assert.equal(sA.status().demotionHold, null);
  assert.ok(postIds(A.db).includes('y-late-B'));
  await sA.stop();
  const dir = path.join(BASE, 'cc-A', 'editions');
  fs.rmSync(path.join(dir, 'demotion.json'), { force: true });
  collect(A.db, 'acct-x', '2026-09-30T02:00:00Z'); // A's own run log keeps moving
  const sA2 = service(relay, { install: 'install-A', keys: kA, ...A, ud: 'cc-A' });
  await sA2.start();
  addPost(B.db, 'acct-y', 'y-late-B2'); await sB.publishNow();
  const c2 = await sA2.checkNow();
  assert.notEqual(c2.reason, 'unpublished_local_changes', JSON.stringify(c2));
  assert.equal(sA2.status().demotionHold, null);
  assert.ok(postIds(A.db).includes('y-late-B2'), 'the team\'s new capture arrives');
  assert.equal(fs.existsSync(path.join(dir, 'demotion-backups')), false, 'no backup for a false alarm');
  await sA2.stop(); await sB.stop();
});

test('C1: a run that added only run-log rows after the last publish is not an unpublished capture', async () => {
  const { relay, A, sA, sB } = await collectedPair('runonly');
  collect(A.db, 'acct-x', '2026-09-30T03:00:00Z'); // a run that found nothing new
  await handOff(relay, sA, sB);
  // (The only heads on the relay are A's own, which the receiver refuses as
  // self heads; what matters is that nothing is held.)
  const c = await sA.checkNow();
  assert.notEqual(c.reason, 'unpublished_local_changes', JSON.stringify(c));
  assert.equal(sA.status().demotionHold, null);
  await sA.stop(); await sB.stop();
});

test('C1: a real unpublished capture on a collected former writer is still held, with a named backup and a diff log', async () => {
  const warns = [];
  const { relay, kA, A, B, sA, sB } = await collectedPair('real');
  await handOff(relay, sA, sB);
  addPost(B.db, 'acct-y', 'y-late-B'); collect(B.db, 'acct-y', '2026-09-30T01:00:00Z');
  await sB.publishNow();
  await sA.checkNow();
  await sA.stop();
  // A captures for acct-x while it believes it is still the writer (no publish),
  // and its demotion.json is lost before the next start.
  addPost(A.db, 'acct-x', 'x-late-A'); collect(A.db, 'acct-x', '2026-09-30T04:00:00Z');
  const dir = path.join(BASE, 'real-A', 'editions');
  fs.rmSync(path.join(dir, 'demotion.json'), { force: true });
  const sA2 = createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-A' }),
    getSigningKey: async () => kA.signPrivPkcs8,
    sourceDbPath: A.file, getDb: () => A.db, userDataDir: path.join(BASE, 'real-A'),
    getAccounts: () => ({ accounts: [] }), getSettings: () => ({}), applyOptions: APPLY,
    heartbeatMs: 864e5, pollMs: 864e5, quietMs: 6e5, minIntervalMs: 0,
    log: { warn: (m) => warns.push(String(m)), info: () => {} },
  });
  await sA2.start();
  addPost(B.db, 'acct-x', 'x-late-B'); await sB.publishNow();
  const c = await sA2.checkNow();
  assert.equal(c.reason, 'unpublished_local_changes', JSON.stringify(c));
  const hold = sA2.status().demotionHold;
  assert.deepEqual(hold.partitions, ['artist:acct-x']);
  assert.ok(postIds(A.db).includes('x-late-A'), 'the unpublished capture is kept');
  assert.match(path.basename(hold.backupPath), /^before-reader-.*-acct-x\.sqlite$/, 'the backup names the held artist');
  assert.ok(warns.some((w) => /demotion check artist:acct-x: vs published tables, vs received (tables|none)/.test(w)), warns.join('\n'));
  await sA2.stop(); await sB.stop();
});

test('C1: the backup of a hold is never pruned by later backups', async () => {
  const { relay, A, sA, sB } = await collectedPair('keep');
  addPost(A.db, 'acct-x', 'x-late-A');
  await handOff(relay, sA, sB);
  assert.equal((await sA.checkNow()).reason, 'unpublished_local_changes');
  const held = sA.status().demotionHold.backupPath;
  const dir = path.dirname(held);
  for (const d of ['2099-01-01', '2099-01-02', '2099-01-03', '2099-01-04']) {
    fs.writeFileSync(path.join(dir, `before-reader-${d}T00-00-00-000Z.sqlite`), 'later');
  }
  // Released, then held again: the next backup prunes, but never the released
  // hold's backup nor the current one.
  sA.releaseDemotionHold();
  addPost(A.db, 'acct-y', 'y-late-A');
  relay.devices.get('install-A').writer = true; relay.devices.get('install-B').writer = false;
  await sA.refreshRole(); await sB.refreshRole();
  await sA.publishNow();
  addPost(A.db, 'acct-y', 'y-later-A');
  await handOff(relay, sA, sB);
  assert.equal((await sA.checkNow()).reason, 'unpublished_local_changes');
  const left = fs.readdirSync(dir);
  assert.ok(left.includes(path.basename(held)), `released hold backup kept: ${left}`);
  assert.ok(left.includes(path.basename(sA.status().demotionHold.backupPath)), 'current hold backup kept');
  await sA.stop(); await sB.stop();
});

// merge-move-r2-7 end to end: sharing off, an owner tool (a merge of acct-x into
// acct-y: posts move, acct-x archived), sharing on, the writer publishes, and
// the reader matches the writer.
test('merge-move-r2-7: an owner tool run while sharing was off is replaced by the team\'s data on re-join', async () => {
  const { relay, kB, A, B, sA, sB } = await collectedPair('rejoin');
  assert.deepEqual(postsOf(B.db, 'acct-x'), ['x1']);
  await sB.stop(); // sharing switched off: the host stops the service
  // The Tools guard allowed the merge over received rows and recorded it.
  assert.equal(markLocalEditsOverReceived(path.join(BASE, 'rejoin-B')), true);
  B.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE account_id = 'acct-x'").run();
  B.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-x'").run(NOW);
  // Meanwhile the writer captures for both artists.
  addPost(A.db, 'acct-x', 'x2'); addPost(A.db, 'acct-y', 'y2');
  assert.equal((await sA.publishNow()).status, 'ok');
  // Sharing back on.
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'rejoin-B' });
  await sB2.start();
  // sync-role2: local edits cannot be received again, so they are replaced only
  // after a backup AND the user's choice (the receiver is held until then).
  const held = await sB2.checkNow();
  assert.equal(held.reason, 'local_edits_over_team_data', JSON.stringify(held));
  assert.deepEqual(postsOf(B.db, 'acct-x'), [], 'held: the local merge is untouched');
  assert.equal(sB2.releaseDemotionHold().ok, true);
  const c = await sB2.checkNow();
  assert.equal(c.status, 'ok', JSON.stringify(c));
  assert.deepEqual(postsOf(B.db, 'acct-x'), postsOf(A.db, 'acct-x'), 'acct-x matches the writer');
  assert.deepEqual(postsOf(B.db, 'acct-y'), postsOf(A.db, 'acct-y'), 'acct-y matches the writer');
  const arch = (db) => db.prepare("SELECT archived_at FROM accounts WHERE id = 'acct-x'").get();
  assert.deepEqual(arch(B.db), arch(A.db), 'the merge\'s archive is undone');
  assert.equal(fs.existsSync(path.join(BASE, 'rejoin-B', 'editions', 'local-edits.json')), false, 'marker consumed');
  assert.ok(fs.readdirSync(path.join(BASE, 'rejoin-B', 'editions', 'demotion-backups')).some((f) => f.startsWith('before-rejoin-')), 'a backup before the re-apply');
  await sA.stop(); await sB2.stop();
});

test('merge-move-r2-7: without an owner tool run, re-join resumes from the cursor (no full re-apply)', async () => {
  const { relay, kB, A, B, sA, sB } = await collectedPair('resume');
  await sB.stop();
  const before = B.db.prepare('SELECT partition, applied_at FROM edition_reader_state ORDER BY partition').all();
  addPost(A.db, 'acct-y', 'y2');
  await sA.publishNow();
  const sB2 = service(relay, { install: 'install-B', keys: kB, ...B, ud: 'resume-B' });
  await sB2.start();
  await sB2.checkNow();
  const after = B.db.prepare('SELECT partition, applied_at FROM edition_reader_state ORDER BY partition').all();
  assert.deepEqual(after.find((r) => r.partition === 'artist:acct-x'), before.find((r) => r.partition === 'artist:acct-x'), 'unchanged partition not re-applied');
  assert.ok(postIds(B.db).includes('y2'));
  assert.equal(fs.existsSync(path.join(BASE, 'resume-B', 'editions', 'demotion-backups')), false);
  await sA.stop(); await sB2.stop();
});
