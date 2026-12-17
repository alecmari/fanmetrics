'use strict';

// fix16 sync-apply revision 2: the team's artist list lives in the reader's DATABASE
// (critic N1), so a removed artist stays gone even when the JSON status file is
// old, lost or out of step. Each test failed at b3e01d20.
//   X15  a reader that brought a removed artist back under an older app heals
//   X13  a lost status file plus one failed org download never re-admits it
//   (c)  with no known list, artist heads wait for a refused org head
//   org  a lost status file does not hide an org switch; kept reader rows are reported
//   C7   contract: a writer one migration ahead applies when its signed list clears it
// No network, no Electron, no live profile: fake relays and temp DBs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-sync-apply-orglist');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition, readOrgTeam } = require('../electron/v2/sync/edition-apply');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { NEWEST_KNOWN } = require('../electron/v2/sync/migration-compat');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };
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

function makeWriter(tag, relay, keys, ids) {
  const file = freshDb(`${tag}-w.db`);
  const db = open(file);
  let n = 0;
  const post = (id) => {
    n += 1;
    db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'tiktok', 'tiktok', `${tag}-p${n}`, `${tag}-ck${n}`, NOW);
  };
  for (const id of ids) {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
    post(id);
  }
  const settings = { workspaceName: tag };
  const accounts = { accounts: ids.map((id) => ({ id, name: id, platforms: {} })) };
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    recordBuilt: (r) => build.recordBuiltEdition(db, r),
    workDir: path.join(BASE, `${tag}-work`),
    getAccounts: () => accounts,
    getSettings: () => settings,
  });
  return { db, pub, post, accounts, settings };
}

function devices(keys, writerId) {
  return { 'install-w': { id: writerId, publicKey: keys.signPub, writer: true }, 'install-r': { id: 'dev-r', publicKey: 'x', writer: false } };
}

function makeReader(name, relayRef, extra = {}) {
  const db = open(freshDb(`${name}.db`));
  const recv = createEditionReceiver({
    relay: extra.relay || relayRef,
    getContext: async () => ({ signedIn: true, orgId: (extra.relay || relayRef).orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db,
    statePath: extra.statePath || path.join(BASE, `${name}-state.json`),
    applyOptions: extra.applyOptions || APPLY,
  });
  return { db, recv };
}

const count = (db, sql, ...a) => db.prepare(sql).get(...a).n;
const bPosts = (db) => count(db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'");
function mkRecv(relay, db, statePath) {
  return createEditionReceiver({
    relay, getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db, statePath, applyOptions: APPLY,
  });
}
// Writer with artists A and B; B is then archived and the org edition stops listing it.
async function archivedB(tag) {
  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: devices(keys, 'dev-w') });
  const W = makeWriter(tag, relay, keys, ['acct-a', 'acct-b']);
  await W.pub.publishNow();
  const archive = async () => {
    W.db.prepare("UPDATE accounts SET archived_at=? WHERE id='acct-b'").run(NOW);
    W.accounts.accounts = W.accounts.accounts.filter((a) => a.id !== 'acct-b');
    await W.pub.publishNow();
  };
  return { relay, W, archive };
}
async function headFiles(relay, dir) {
  const heads = await relay.rpc('edition_heads_since', { p_org_id: relay.orgId, p_since: null });
  fs.mkdirSync(dir, { recursive: true });
  return heads.map((h, i) => ({ head: h, file: path.join(dir, `${i}.sae`) }));
}

test('X15: a reader that resurrected a removed artist under an older app heals on the next check', async () => {
  const { relay, W, archive } = await archivedB('x15');
  const db = open(freshDb('x15-r.db'));
  const sp = path.join(BASE, 'x15-state.json');
  await mkRecv(relay, db, sp).checkNow();
  await archive();
  await mkRecv(relay, db, sp).checkNow();
  assert.equal(bPosts(db), 0);

  // Recreate what the 2089409e receiver left behind: B's old head applied again with
  // no list gate, no team list in the DB, no orgArtists in the status file.
  for (const { head, file } of await headFiles(relay, path.join(BASE, 'x15-heads'))) {
    if (head.partition_key === 'org') continue;
    fs.writeFileSync(file, await relay.storage.download('editions', head.object_path));
    const r = await applyEdition(db, file, APPLY);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  db.prepare("UPDATE edition_reader_state SET as_of_json = '{}' WHERE partition = 'org'").run();
  const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
  delete st.orgArtists;
  for (const p of Object.values(st.partitions)) {
    if (p.retired) Object.assign(p, { retired: false, appliedSeq: p.retiredSeq, sha256: p.retiredSha, retiredSeq: null, retiredSha: null });
  }
  fs.writeFileSync(sp, JSON.stringify(st));
  assert.equal(bPosts(db), 1, 'the old app state shows the removed artist');

  for (let i = 0; i < 3; i++) {
    await mkRecv(relay, db, sp).checkNow();
    assert.equal(bPosts(db), 0, `cycle ${i}`);
    assert.equal(count(db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-b'"), 0, `cycle ${i}`);
  }
  assert.deepEqual(readOrgTeam(db).artists, ['artist:acct-a']);
  W.settings.workspaceName = W.settings.workspaceName; // nothing changed
  await W.pub.publishNow();
  const recv = mkRecv(relay, db, sp);
  await recv.checkNow();
  assert.equal(bPosts(db), 0, 'after a writer cycle with nothing changed');
  assert.deepEqual(recv.status().retired, ['artist:acct-b']);
  assert.equal(count(db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1, 'the kept artist is untouched');
});

test('X13: a lost status file plus one failed org download never re-admits a removed artist', async () => {
  const { relay, archive } = await archivedB('x13');
  const db = open(freshDb('x13-r.db'));
  const sp = path.join(BASE, 'x13-state.json');
  await mkRecv(relay, db, sp).checkNow();
  await archive();
  await mkRecv(relay, db, sp).checkNow();
  assert.equal(bPosts(db), 0);

  fs.rmSync(sp, { force: true });
  const realDl = relay.storage.download.bind(relay.storage);
  const orgPath = (await relay.rpc('edition_heads_since', { p_org_id: relay.orgId, p_since: null })).find((h) => h.partition_key === 'org').object_path;
  let block = true;
  relay.storage.download = async (b, p) => {
    if (block && p === orgPath) throw Object.assign(new Error('network blip'), { code: 'E_NET' });
    return realDl(b, p);
  };
  const r = await mkRecv(relay, db, sp).checkNow();
  assert.equal(r.results.find((x) => x.partition === 'org').status, 'refused');
  assert.equal(bPosts(db), 0, 'B never applies while the org head is refused');
  block = false;
  for (let i = 0; i < 2; i++) {
    await mkRecv(relay, db, sp).checkNow();
    assert.equal(bPosts(db), 0, `cycle ${i}`);
  }
  assert.equal(count(db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1);
});

test('(c) with no known artist list, artist heads wait while the org head is refused', async () => {
  const { relay, archive } = await archivedB('defer');
  await archive();
  const db = open(freshDb('defer-r.db'));
  const sp = path.join(BASE, 'defer-state.json');
  const realDl = relay.storage.download.bind(relay.storage);
  const orgPath = (await relay.rpc('edition_heads_since', { p_org_id: relay.orgId, p_since: null })).find((h) => h.partition_key === 'org').object_path;
  let block = true;
  relay.storage.download = async (b, p) => {
    if (block && p === orgPath) throw Object.assign(new Error('network blip'), { code: 'E_NET' });
    return realDl(b, p);
  };
  const r = await mkRecv(relay, db, sp).checkNow();
  assert.ok(r.results.filter((x) => x.partition !== 'org').every((x) => x.status === 'refused' && x.code === 'E_EDITION_ORG_PENDING'), JSON.stringify(r.results));
  assert.equal(count(db, "SELECT COUNT(*) n FROM posts"), 0, 'no artist data before the list');
  block = false;
  const r2 = await mkRecv(relay, db, sp).checkNow();
  assert.equal(r2.status, 'ok', JSON.stringify(r2));
  assert.equal(count(db, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1, 'the deferred head applies once the list is known');
  assert.equal(bPosts(db), 0);
});

test('a lost status file does not hide an org switch; reader rows left behind are reported', async () => {
  const kA = generateDeviceKeys('wa');
  const kB = generateDeviceKeys('wb');
  const relayA = createFakeEditionRelay({ devices: devices(kA, 'dev-wa') });
  const relayB = createFakeEditionRelay({ devices: devices(kB, 'dev-wb') });
  const A = makeWriter('swA', relayA, kA, ['acct-a1']); await A.pub.publishNow();
  const B = makeWriter('swB', relayB, kB, ['acct-b1']); await B.pub.publishNow();
  const db = open(freshDb('sw-r.db'));
  const sp = path.join(BASE, 'sw-state.json');
  await mkRecv(relayA, db, sp).checkNow();
  assert.equal(readOrgTeam(db).orgId, String(relayA.orgId), 'the DB knows which org its list came from');
  const p = db.prepare("SELECT id, external_post_id e FROM posts WHERE account_id='acct-a1'").get();
  db.prepare('INSERT INTO comments (account_id,platform_key,base_platform,post_id,external_comment_id,external_post_id,text,captured_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('acct-a1', 'tiktok', 'tiktok', p.id, 'c1', p.e, 'reader comment', NOW);

  fs.rmSync(sp, { force: true });
  // Org B's download fails once: without the switch, A's artists would linger as B's.
  const realDl = relayB.storage.download.bind(relayB.storage);
  let block = true;
  relayB.storage.download = async (b, pth) => {
    if (block) throw Object.assign(new Error('network blip'), { code: 'E_NET' });
    return realDl(b, pth);
  };
  const recv = mkRecv(relayB, db, sp);
  await recv.checkNow();
  assert.equal(count(db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-a1'"), 0, 'org A artists leave with the switch');
  const prev = recv.status().previousOrg;
  assert.equal(prev.orgId, String(relayA.orgId));
  assert.deepEqual(prev.dropped, ['artist:acct-a1']);
  assert.deepEqual(prev.keptLocalRows, { comments: 1 }, 'the reader\'s own comment is kept and counted');
  assert.equal(readOrgTeam(db), null, 'the old org list no longer gates org B');
  block = false;
  await recv.checkNow();
  assert.equal(count(db, "SELECT COUNT(*) n FROM accounts WHERE id='acct-b1'"), 1);
  assert.equal(readOrgTeam(db).orgId, String(relayB.orgId));
});

function patchManifest(file, fn) {
  const tmp = `${file}.sqlite`;
  fs.writeFileSync(tmp, zlib.gunzipSync(fs.readFileSync(file)));
  const d = new DatabaseSync(tmp);
  const m = JSON.parse(d.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json);
  fn(m);
  d.prepare(`UPDATE ${build.MANIFEST_TABLE} SET json = ?`).run(JSON.stringify(m));
  d.close();
  fs.writeFileSync(file, zlib.gzipSync(fs.readFileSync(tmp)));
  fs.rmSync(tmp, { force: true });
}

test('C7 contract: a writer one migration ahead applies when its signed list clears it, refuses when it lists it', async () => {
  const wf = freshDb('c7-w.db');
  const w = open(wf);
  w.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-c', 'c', NOW, NOW);
  w.close();
  // The first migration this app does not know (tracks the newest known file).
  const AHEAD = `${String(NEWEST_KNOWN + 1).padStart(3, '0')}_next_additive.sql`;
  const mk = (n, extra = {}) => build.buildEdition({ sourceDbPath: wf, partition: 'artist:acct-c', outDir: path.join(BASE, `c7-${n}`), force: true, writerHead: AHEAD, ...extra });
  const ok = mk(1);
  patchManifest(ok.filePath, (m) => { m.breaking_migrations = []; });
  const r1 = await applyEdition(open(freshDb('c7-r1.db')), ok.filePath, APPLY);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const bad = mk(2);
  patchManifest(bad.filePath, (m) => { m.breaking_migrations = [AHEAD]; });
  const r2 = await applyEdition(open(freshDb('c7-r2.db')), bad.filePath, APPLY);
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'E_EDITION_COMPAT');
  assert.equal(r2.reason, 'reader_behind_breaking');
  const none = mk(3, { breakingMigrations: null }); // no list at all (a build from before C7): refused
  const r3 = await applyEdition(open(freshDb('c7-r3.db')), none.filePath, APPLY);
  assert.equal(r3.code, 'E_EDITION_COMPAT');
});
