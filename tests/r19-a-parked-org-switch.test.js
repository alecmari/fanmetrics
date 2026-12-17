'use strict';

// 1.9 Plan A task 7 (R8): records parked on this Mac stay with their
// organisation, and an artist the role list no longer names leaves no
// readable copy.
//
// A parked record is a re-link instruction: the reader's own row (a comment, a
// thumbnail, an analysis, a journal note) whose post left with its artist,
// waiting to be pointed at that post again when it comes back. On an org
// switch every parked record on this Mac is the previous org's. Before this
// task the receiver's own switch (edition-receiver cycle: the status file
// names one org, the server context another) parked them onto the old org row,
// and the new org's first artist apply re-linked the reader's rows onto ITS
// post with the same id and natural key. Now the switch removes every parked
// list in the same transaction as the drop; the reader's rows themselves are
// kept (and reported), never deleted.
//
// The real receiver, the real edition-sync-service and the real apply run
// against fake relays and temp databases. No network, no Electron, no live
// profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('r19-a-parked-org-switch');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const reg = require('../electron/v2/sync/edition-tables');
const { readOrgTeam, clearParkedFor, dropArtistPartitions, PARK_HOST } = require('../electron/v2/sync/edition-apply');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const NOW = '2026-11-12T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };
const DAY = 24 * 60 * 60 * 1000;
let n = 0;

function freshDb(name) {
  const file = path.join(BASE, `${name}-${++n}.db`);
  bootstrap(file);
  closeDatabase();
  return file;
}
function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}
const count = (db, sql, ...a) => db.prepare(sql).get(...a).n;

// A writer Mac publishing to one org. Its posts do not depend on the org, so
// two orgs fed from the same artist hold a post with the same id and natural
// key (the case that crossed).
function makeWriter(tag, relay, keys, ids) {
  const file = freshDb(`${tag}-w`);
  const db = open(file);
  for (const id of ids) {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
    db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'tiktok', 'tiktok', `${id}-p1`, `ck-${id}-p1`, NOW);
  }
  const accounts = { accounts: ids.map((id) => ({ id, name: id, platforms: {} })) };
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    recordBuilt: (r) => build.recordBuiltEdition(db, r),
    workDir: path.join(BASE, `${tag}-work-${n}`),
    getAccounts: () => accounts,
    getSettings: () => ({}),
  });
  return { db, pub, accounts };
}

function org(tag) {
  const keys = generateDeviceKeys(tag);
  const relay = createFakeEditionRelay({ devices: {
    'install-w': { id: `dev-w-${tag}`, publicKey: keys.signPub, writer: true },
    'install-r': { id: 'dev-r', publicKey: 'x', writer: false },
  } });
  return { keys, relay };
}

// Downloads held back: 'none' (nothing arrives), 'org' (only the org head), 'all'.
function gateDownloads(relay) {
  const real = relay.storage.download.bind(relay.storage);
  const g = { allow: 'all', block: new Set() };
  relay.storage.download = async (bucket, p) => {
    const isOrg = p.startsWith(`${relay.orgId}/org/`);
    if (g.allow === 'none' || (g.allow === 'org' && !isOrg) || g.block.has(p)) {
      throw Object.assign(new Error('network blip'), { code: 'E_NET' });
    }
    return real(bucket, p);
  };
  return g;
}

function mkRecv(relay, db, statePath) {
  return createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db,
    statePath,
    applyOptions: APPLY,
  });
}

// The reader's own rows on post p (LOCAL_ONLY: this Mac's, never the team's).
function addOwnRows(db, acct, p, ext) {
  db.prepare("INSERT INTO comments (account_id,platform_key,base_platform,post_id,external_comment_id,external_post_id,text,captured_at) VALUES (?,'tiktok','tiktok',?,'c1',?,'mine',?)").run(acct, p, ext, NOW);
  db.prepare("INSERT INTO post_visual_assets (post_id,asset_type,mime_type,byte_size,bytes,source) VALUES (?,'thumb','image/png',1,x'00','local')").run(p);
  db.prepare("INSERT INTO creative_post_analyses (id,post_id,account_id,provider,mode,status,created_at,updated_at) VALUES ('an1',?,?,'local','quick','done',?,?)").run(p, acct, NOW, NOW);
  db.prepare("INSERT INTO journal_notes (id,account_id,scope_type,scope_ref,body,created_at,updated_at) VALUES ('n1',?,'post',?,'about this post',?,?)").run(acct, String(p), NOW, NOW);
}
// The reader's own rows, by table (they must all survive every step).
function ownRows(db) {
  return {
    comments: db.prepare('SELECT text FROM comments ORDER BY id').all().map((r) => r.text),
    post_visual_assets: count(db, 'SELECT COUNT(*) AS n FROM post_visual_assets'),
    creative_post_analyses: db.prepare('SELECT id FROM creative_post_analyses ORDER BY id').all().map((r) => r.id),
    journal_notes: db.prepare('SELECT body FROM journal_notes ORDER BY id').all().map((r) => r.body),
  };
}
// How many of the reader's own rows point at post p (re-linked to it).
function linkedTo(db, p) {
  return count(db, 'SELECT COUNT(*) AS n FROM comments WHERE post_id = ?', p)
    + count(db, 'SELECT COUNT(*) AS n FROM post_visual_assets WHERE post_id = ?', p)
    + count(db, 'SELECT COUNT(*) AS n FROM creative_post_analyses WHERE post_id = ?', p)
    + count(db, "SELECT COUNT(*) AS n FROM journal_notes WHERE scope_type = 'post' AND scope_ref = ?", String(p));
}
// Every parked record on this Mac, wherever it waits (the shape readParked reads).
function readParked(db) {
  const out = [];
  for (const r of db.prepare('SELECT partition, as_of_json FROM edition_reader_state ORDER BY partition').all()) {
    let v = {};
    try { v = JSON.parse(r.as_of_json || '{}'); } catch (_) { v = {}; }
    if (v && Array.isArray(v.__parked)) for (const rec of v.__parked) out.push({ partition: r.partition, ...rec });
  }
  return out;
}
// The artists whose team rows this Mac can still read: every account id any
// travelling artist table holds, by the edition's own partition rules.
function readableArtistIds(db) {
  const ids = new Set();
  for (const t of reg.TRAVEL_ARTIST) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue;
    for (const r of db.prepare(`SELECT DISTINCT account_id FROM (${reg.partitionRule(t).sql}) WHERE account_id IS NOT NULL`).all()) ids.add(String(r.account_id));
  }
  return [...ids].sort();
}

// ---------------------------------------------------------------------------------
test('parked records from the old organisation are not adopted by the new one', async () => {
  const A = org('t1a');
  const B = org('t1b');
  const WA = makeWriter('t1a', A.relay, A.keys, ['acct-x']); await WA.pub.publishNow();
  const WB = makeWriter('t1b', B.relay, B.keys, ['acct-x']); await WB.pub.publishNow();
  const db = open(freshDb('t1-r'));
  const sp = path.join(BASE, 't1-state.json');
  await mkRecv(A.relay, db, sp).checkNow();
  const post = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  addOwnRows(db, 'acct-x', post.id, post.e);
  const mine = ownRows(db);
  assert.equal(linkedTo(db, post.id), 4, 'the reader\'s own rows sit on org A\'s post');

  // The same Mac now receives org B (its status file still names org A): the receiver's own switch.
  const gate = gateDownloads(B.relay);
  gate.allow = 'none';
  const recv = mkRecv(B.relay, db, sp);
  await recv.checkNow();
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM accounts WHERE id = 'acct-x'"), 0, 'org A\'s artist left with the switch');
  const parkedAfterSwitch = readParked(db);
  const prev = recv.status().previousOrg;

  gate.allow = 'org';
  await recv.checkNow();
  assert.equal(readOrgTeam(db).orgId, String(B.relay.orgId), 'org B\'s org edition applied');
  const linkedAfterOrg = linkedTo(db, post.id);

  gate.allow = 'all';
  await recv.checkNow();
  const bPost = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  assert.deepEqual({ ...bPost }, { ...post }, 'org B holds a post with the same id and natural key');

  // Not re-linked into the new organisation's rows, after its org apply nor after its first artist apply.
  assert.equal(linkedAfterOrg, 0, 'nothing re-linked by org B\'s org apply');
  assert.equal(linkedTo(db, bPost.id), 0, 'nothing re-linked onto org B\'s post by its first artist apply');
  // No parked record of org A remained at any point after the switch.
  assert.deepEqual(parkedAfterSwitch, [], 'the switch left no parked record of org A');
  assert.deepEqual(readParked(db), []);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition = ?', PARK_HOST), 0, 'no reserved parked row');
  // The person's own rows are never deleted, and the switch reports them.
  assert.deepEqual(ownRows(db), mine, 'every own row is still there');
  assert.deepEqual(prev.keptLocalRows, { comments: 1, creative_post_analyses: 1, journal_notes: 1 }, 'the switch reports the kept rows');
  WA.db.close(); WB.db.close(); db.close();
});

// A reader bound to org B, holding a parked record of org B: the writer moved
// post p from acct-x to acct-y and only acct-x's new edition has arrived.
async function parkedInOrgB(tag) {
  const B = org(tag);
  const W = makeWriter(tag, B.relay, B.keys, ['acct-x', 'acct-y']);
  await W.pub.publishNow();
  const gate = gateDownloads(B.relay);
  const r = { file: freshDb(`${tag}-r`) };
  r.db = open(r.file);
  const ud = path.join(BASE, `${tag}-ud-${n}`);
  const service = () => createEditionSyncService({
    relay: B.relay,
    getIdentity: async () => ({ signedIn: true, orgId: B.relay.orgId, installId: 'install-r' }),
    getSigningKey: async () => null,
    sourceDbPath: r.file, getDb: () => r.db, userDataDir: ud,
    getAccounts: () => ({ accounts: [] }), getSettings: () => ({}),
    applyOptions: APPLY, heartbeatMs: DAY, pollMs: DAY, quietMs: 10 * 60 * 1000, minIntervalMs: 0,
  });
  const s1 = service();
  await s1.start();
  await s1.checkNow();
  assert.deepEqual(readableArtistIds(r.db), ['acct-x', 'acct-y']);
  const post = r.db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  addOwnRows(r.db, 'acct-x', post.id, post.e);
  W.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE id = ?").run(post.id);
  await W.pub.publishNow();
  const yHead = B.relay.heads.get(Object.keys(s1.status().receiver.partitions || {}).find((k) => (s1.status().receiver.partitions[k] || {}).localPartition === 'artist:acct-y'));
  gate.block.add(yHead.object_path);
  await s1.checkNow();
  await s1.stop();
  return { B, W, r, post, gate, yHead, service };
}

test('switching organisation deletes nothing that belongs to the new one', async () => {
  const t = await parkedInOrgB('t2');
  const parked = readParked(t.r.db);
  assert.ok(parked.length > 0 && parked.every((x) => x.partition === 'artist:acct-x'), `org B's own parked records wait on acct-x: ${JSON.stringify(parked)}`);
  const mine = ownRows(t.r.db);

  // The real service binds the reader to org B again: the org it is already on.
  const s2 = t.service();
  await s2.start();
  await s2.checkNow();
  assert.deepEqual(readParked(t.r.db), parked, 'the binding to the same org removes no parked record');
  assert.deepEqual(ownRows(t.r.db), mine);
  // The same-org guard on clearParkedFor itself.
  assert.equal(clearParkedFor(t.r.db, String(t.B.relay.orgId)), 0, 'a call with the org the database is on removes nothing');
  assert.deepEqual(readParked(t.r.db), parked);

  // They are still org B's: acct-y's edition arrives and the rows re-link to the moved post.
  t.gate.block.clear();
  await s2.checkNow();
  assert.equal(t.r.db.prepare('SELECT account_id FROM posts WHERE id = ?').get(t.post.id).account_id, 'acct-y');
  assert.equal(linkedTo(t.r.db, t.post.id), 4, 'org B\'s parked rows re-linked inside org B');
  assert.deepEqual(readParked(t.r.db), []);
  assert.deepEqual(ownRows(t.r.db), mine);
  await s2.stop();
  t.W.db.close(); t.r.db.close();
});

test('the receiver\'s drop for a switch keeps every parked record when the database is already on that org', async () => {
  const t = await parkedInOrgB('t2b');
  const before = readParked(t.r.db).map(({ partition, ...rec }) => JSON.stringify(rec)).sort();
  assert.ok(before.length > 0);
  // A stale status file names another org while the database is on org B: the drop
  // runs, but the parked records are org B's and stay (moved to the org row).
  dropArtistPartitions(t.r.db, { setTeam: null, orgSwitch: String(t.B.relay.orgId) });
  const after = readParked(t.r.db);
  assert.deepEqual(after.map(({ partition, ...rec }) => JSON.stringify(rec)).sort(), before, 'no parked record lost');
  assert.ok(after.every((x) => x.partition === 'org'));
  t.W.db.close(); t.r.db.close();
});

// Test 1 covers the records the switch's own drop parks; this one, records
// already waiting on a row the switch keeps (the org row).
test('the receiver\'s drop for a switch to another org leaves no parked record already waiting', async () => {
  const t = await parkedInOrgB('t2c');
  // acct-x leaves inside org B (as a restriction would): its records move to the org row.
  assert.deepEqual(dropArtistPartitions(t.r.db, { only: ['artist:acct-x'] }), ['artist:acct-x']);
  const waiting = readParked(t.r.db);
  assert.ok(waiting.length > 0 && waiting.every((x) => x.partition === 'org'), JSON.stringify(waiting));
  assert.equal(readOrgTeam(t.r.db).orgId, String(t.B.relay.orgId));
  const mine = ownRows(t.r.db);
  const dropped = dropArtistPartitions(t.r.db, { setTeam: null, orgSwitch: 'another-org' });
  assert.deepEqual(dropped, ['artist:acct-y']);
  assert.deepEqual(readParked(t.r.db), [], 'none of the previous org\'s parked records remains');
  assert.equal(count(t.r.db, 'SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition = ?', PARK_HOST), 0);
  assert.equal(readOrgTeam(t.r.db), null, 'the team list was cleared in the same drop');
  assert.deepEqual(ownRows(t.r.db), mine, 'the person\'s own rows are kept');
  t.W.db.close(); t.r.db.close();
});

test('an artist the role list no longer names leaves no readable copy', async () => {
  const B = org('t3');
  const W = makeWriter('t3', B.relay, B.keys, ['acct-x', 'acct-y']);
  await W.pub.publishNow();
  const db = open(freshDb('t3-r'));
  const recv = mkRecv(B.relay, db, path.join(BASE, 't3-state.json'));
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  const yPost = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-y'").get();
  addOwnRows(db, 'acct-y', yPost.id, yPost.e);
  const mine = ownRows(db);

  // The server stops listing acct-y for this user (a restriction): every answer omits its heads.
  const yKey = Object.keys(recv.status().partitions).find((k) => recv.status().partitions[k].localPartition === 'artist:acct-y');
  const realRpc = B.relay.rpc.bind(B.relay);
  B.relay.rpc = async (name, p) => {
    const out = await realRpc(name, p);
    return name === 'edition_heads_since' ? out.filter((h) => h.partition_key !== yKey) : out;
  };
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x'], 'the restricted artist leaves no readable team row');
  assert.equal(recv.status().partitions[yKey].hidden, true);
  assert.deepEqual(ownRows(db), mine, 'the reader\'s own rows on it stay');
  W.db.close(); db.close();
});

test('an artist the org edition no longer names leaves no readable copy', async () => {
  const B = org('t3o');
  const W = makeWriter('t3o', B.relay, B.keys, ['acct-x', 'acct-y']);
  await W.pub.publishNow();
  const db = open(freshDb('t3o-r'));
  const recv = mkRecv(B.relay, db, path.join(BASE, 't3o-state.json'));
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  W.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-y'").run(NOW);
  W.accounts.accounts = W.accounts.accounts.filter((a) => a.id !== 'acct-y');
  await W.pub.publishNow();
  await recv.checkNow();
  assert.deepEqual(readOrgTeam(db).artists, ['artist:acct-x']);
  assert.deepEqual(readableArtistIds(db), ['acct-x']);
  W.db.close(); db.close();
});

test('an empty answer from the server removes nothing from this Mac', async () => {
  const B = org('t3e');
  const W = makeWriter('t3e', B.relay, B.keys, ['acct-x', 'acct-y']);
  await W.pub.publishNow();
  const db = open(freshDb('t3e-r'));
  const recv = mkRecv(B.relay, db, path.join(BASE, 't3e-state.json'));
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  // A rebuilt server (or a failed read) lists nothing at all.
  B.relay.rpc = async (name) => (name === 'edition_heads_since' ? [] : null);
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y'], 'an empty answer never empties this Mac');
  assert.ok(Object.values(recv.status().partitions).every((p) => !p.hidden));
  W.db.close(); db.close();
});

// ---- fix round 1 ------------------------------------------------------------------
// What the server shows this reader. `noOrg`: an artist-role reader (the server
// lists no org head for it, so this Mac has no 'org' row). `hide`: local artist
// ids the server stops listing (a restriction). Installed before the writer
// publishes, so the server's artist ids map back to the writer's local ones.
function serverView(relay, { noOrg = false } = {}) {
  const real = relay.rpc.bind(relay);
  const v = { noOrg, hide: new Set(), ids: new Map() };
  relay.rpc = async (name, p) => {
    const out = await real(name, p);
    if (name === 'edition_artist_ensure' && out) v.ids.set(String(out.artist_id), String(out.local_ref));
    if (name !== 'edition_heads_since' || !Array.isArray(out)) return out;
    return out.filter((h) => !(v.noOrg && h.partition_key === 'org') && !v.hide.has(v.ids.get(String(h.artist_id || '')) || ''));
  };
  return v;
}
// One org with artists x and y, seen by a reader of the given role.
async function orgFor(tag, role) {
  const o = org(tag);
  o.view = serverView(o.relay, { noOrg: role === 'artist' });
  o.W = makeWriter(tag, o.relay, o.keys, ['acct-x', 'acct-y']);
  await o.W.pub.publishNow();
  return o;
}
// The reader received both artists, wrote its own rows on x's post, then x was
// restricted: x's rows are parked (on y's row for an artist-role reader, which
// has no org row; on the org row for a manager).
async function parkedByRestriction(o, db, sp) {
  const recv = mkRecv(o.relay, db, sp);
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  const post = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  addOwnRows(db, 'acct-x', post.id, post.e);
  o.view.hide.add('acct-x');
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-y']);
  const parked = readParked(db);
  assert.equal(parked.filter((x) => x.kind === 'link').length, 4, JSON.stringify(parked));
  return post;
}
const hasOrgRow = (db) => count(db, "SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition = 'org'") > 0;

for (const role of ['manager', 'artist']) {
  test(`F1 (${role}): a stale status file that names another org keeps the current org's parked records, and they re-link`, async () => {
    const B = await orgFor(`f1s${role[0]}`, role);
    const db = open(freshDb(`f1s${role[0]}-r`));
    const sp = path.join(BASE, `f1s${role[0]}-state.json`);
    const post = await parkedByRestriction(B, db, sp);
    assert.equal(hasOrgRow(db), role === 'manager');
    const mine = ownRows(db);
    // The status file names another org; the database is on org B (not a switch).
    const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
    st.orgId = 'an-older-org';
    fs.writeFileSync(sp, JSON.stringify(st));
    const recv = mkRecv(B.relay, db, sp);
    await recv.checkNow();
    assert.equal(readParked(db).filter((x) => x.kind === 'link').length, 4, 'org B\'s parked records are kept');
    // The restriction lifts: org B's rows go back to org B's post.
    B.view.hide.clear();
    await recv.checkNow();
    await recv.checkNow();
    assert.equal(db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, post.id);
    assert.equal(linkedTo(db, post.id), 4, '4 of 4 re-linked inside org B');
    assert.deepEqual(ownRows(db), mine);
    B.W.db.close(); db.close();
  });
}

test('F1 (artist): clearParkedFor with the org the database is on removes nothing', async () => {
  const B = await orgFor('f1d', 'artist');
  const db = open(freshDb('f1d-r'));
  await parkedByRestriction(B, db, path.join(BASE, 'f1d-state.json'));
  assert.equal(hasOrgRow(db), false);
  const before = readParked(db);
  assert.equal(clearParkedFor(db, String(B.relay.orgId)), 0);
  assert.deepEqual(readParked(db), before);
  B.W.db.close(); db.close();
});

for (const status of ['kept', 'lost']) {
  test(`F1 (artist): a real switch still leaves no parked record of the previous org (status file ${status})`, async () => {
    const A = await orgFor(`f1r${status[0]}a`, 'artist');
    const B = await orgFor(`f1r${status[0]}b`, 'artist');
    const db = open(freshDb(`f1r${status[0]}-r`));
    const sp = path.join(BASE, `f1r${status[0]}-state.json`);
    const post = await parkedByRestriction(A, db, sp);
    assert.equal(hasOrgRow(db), false);
    const mine = ownRows(db);
    if (status === 'lost') fs.rmSync(sp, { force: true });
    const gate = gateDownloads(B.relay);
    gate.allow = 'none';
    const recv = mkRecv(B.relay, db, sp);
    await recv.checkNow();
    const afterSwitch = readParked(db);
    const prev = recv.status().previousOrg;
    gate.allow = 'all';
    await recv.checkNow();
    await recv.checkNow();
    assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y'], 'org B\'s artists arrived');
    assert.equal(db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, post.id, 'org B holds a post with the same id');
    assert.equal(linkedTo(db, post.id), 0, 'nothing re-linked into org B');
    assert.deepEqual(afterSwitch, [], 'no parked record of org A after the switch');
    assert.deepEqual(readParked(db), []);
    assert.equal(prev && prev.orgId, String(A.relay.orgId), 'the switch was detected');
    assert.deepEqual(ownRows(db), mine);
    A.W.db.close(); B.W.db.close(); db.close();
  });
}

test('F1: a Mac with no record of its data\'s org keeps its parked records on a stale status file, and they re-link', async () => {
  const B = await orgFor('f1n', 'artist');
  const db = open(freshDb('f1n-r'));
  const sp = path.join(BASE, 'f1n-state.json');
  const post = await parkedByRestriction(B, db, sp);
  // As a Mac upgraded from 1.8 (or from 476865eb) holds it: no org recorded on any row or record.
  stripOrg(db);
  assert.equal(clearParkedFor(db, 'some-other-org'), 0, 'with no record nothing is cleared');
  const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
  st.orgId = 'an-older-org';
  fs.writeFileSync(sp, JSON.stringify(st));
  const recv = mkRecv(B.relay, db, sp);
  await recv.checkNow();
  assert.equal(readParked(db).filter((x) => x.kind === 'link').length, 4, 'kept: the safe side');
  B.view.hide.clear();
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(linkedTo(db, post.id), 4, '4 of 4 re-linked');
  B.W.db.close(); db.close();
});

for (const role of ['manager', 'artist']) {
  test(`F2 (${role}): after the status file is lost, an artist the server no longer lists is not readable`, async () => {
    const B = await orgFor(`f2${role[0]}`, role);
    const db = open(freshDb(`f2${role[0]}-r`));
    const sp = path.join(BASE, `f2${role[0]}-state.json`);
    await mkRecv(B.relay, db, sp).checkNow();
    assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
    const yPost = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-y'").get();
    addOwnRows(db, 'acct-y', yPost.id, yPost.e);
    const mine = ownRows(db);
    fs.rmSync(sp, { force: true });
    B.view.hide.add('acct-y');
    const recv = mkRecv(B.relay, db, sp);
    await recv.checkNow();
    await recv.checkNow();
    assert.deepEqual(readableArtistIds(db), ['acct-x'], 'the restricted artist leaves no readable team row');
    assert.deepEqual(ownRows(db), mine, 'the reader\'s own rows stay');
    // The restriction lifts: the artist comes back.
    B.view.hide.clear();
    await recv.checkNow();
    await recv.checkNow();
    assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
    B.W.db.close(); db.close();
  });
}

test('F1: a real switch on a busy database changes nothing, and the retry clears the previous org\'s records', async () => {
  const A = await orgFor('f1b-a', 'manager');
  const B = await orgFor('f1b-b', 'manager');
  const file = freshDb('f1b-r');
  const db = open(file);
  const sp = path.join(BASE, 'f1b-state.json');
  await parkedByRestriction(A, db, sp);
  const before = { parked: JSON.stringify(readParked(db)), team: JSON.stringify(readOrgTeam(db)), parts: JSON.stringify(db.prepare('SELECT partition, as_of_json FROM edition_reader_state ORDER BY partition').all()) };
  const gate = gateDownloads(B.relay);
  gate.allow = 'none';
  const recv = mkRecv(B.relay, db, sp);
  const other = new DatabaseSync(file);
  other.exec('PRAGMA busy_timeout = 0');
  db.exec('PRAGMA busy_timeout = 0');
  other.exec('BEGIN IMMEDIATE');
  const r1 = await recv.checkNow();
  other.exec('ROLLBACK');
  other.close();
  assert.equal(r1.code, 'E_EDITION_BUSY', JSON.stringify(r1));
  assert.deepEqual({ parked: JSON.stringify(readParked(db)), team: JSON.stringify(readOrgTeam(db)), parts: JSON.stringify(db.prepare('SELECT partition, as_of_json FROM edition_reader_state ORDER BY partition').all()) }, before, 'nothing changed');
  await recv.checkNow();
  assert.deepEqual(readParked(db), [], 'the retry leaves no parked record of org A');
  assert.equal(readOrgTeam(db), null);
  A.W.db.close(); B.W.db.close(); db.close();
});

// ---- fix round 2 ------------------------------------------------------------------
// As a Mac upgraded from 1.8 (or from 476865eb) holds its data: no org recorded
// on any row, no org on any parked record; `team`: a team list without an org id.
function stripOrg(db, { team = false } = {}) {
  for (const r of db.prepare('SELECT partition, as_of_json FROM edition_reader_state').all()) {
    const v = JSON.parse(r.as_of_json || '{}');
    delete v.__org;
    if (Array.isArray(v.__parked)) v.__parked = v.__parked.map(({ o, ...rec }) => rec);
    if (team && v.__team) v.__team.org_id = null;
    db.prepare('UPDATE edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(v), r.partition);
  }
}
// partition -> the org its row records (or null), for every reader_state row.
function rowOrgs(db) {
  const out = {};
  for (const r of db.prepare('SELECT partition, as_of_json FROM edition_reader_state ORDER BY partition').all()) {
    const v = JSON.parse(r.as_of_json || '{}');
    out[r.partition] = typeof v.__org === 'string' ? v.__org : null;
  }
  return out;
}
const linkCount = (db) => readParked(db).filter((x) => x.kind === 'link').length;

// A manager in org A, then an artist-role reader in org B: the 'org' row from
// A stays (an artist-role reader receives no org edition to replace it), and
// B's restriction of x parks x's records on it.
async function parkedInBOnAsOrgRow(tag) {
  const A = await orgFor(`${tag}a`, 'manager');
  const B = await orgFor(`${tag}b`, 'artist');
  const db = open(freshDb(`${tag}-r`));
  const sp = path.join(BASE, `${tag}-state.json`);
  await mkRecv(A.relay, db, sp).checkNow();
  assert.equal(hasOrgRow(db), true);
  const recv = mkRecv(B.relay, db, sp);
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(recv.status().previousOrg.orgId, String(A.relay.orgId), 'the real switch A -> B');
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  assert.equal(rowOrgs(db).org, String(A.relay.orgId), 'the org row left from A records A');
  const post = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  addOwnRows(db, 'acct-x', post.id, post.e);
  B.view.hide.add('acct-x');
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-y']);
  const parked = readParked(db).filter((x) => x.kind === 'link');
  assert.equal(parked.length, 4, JSON.stringify(parked));
  assert.ok(parked.every((x) => x.partition === 'org'), 'B\'s records wait on the org row left from A');
  return { A, B, db, sp, post, close: () => { A.W.db.close(); B.W.db.close(); db.close(); } };
}

test('O1: a parked record keeps the org of the data it left, not the org of the row it waits on', async () => {
  const t = await parkedInBOnAsOrgRow('o1');
  const mine = ownRows(t.db);
  // A stale status file names another org: the receiver's switch path runs on org B's data.
  const st = JSON.parse(fs.readFileSync(t.sp, 'utf8'));
  st.orgId = 'an-older-org';
  fs.writeFileSync(t.sp, JSON.stringify(st));
  const recv = mkRecv(t.B.relay, t.db, t.sp);
  await recv.checkNow();
  assert.equal(linkCount(t.db), 4, 'org B\'s records are kept');
  t.B.view.hide.clear();
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(t.db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, t.post.id);
  assert.equal(linkedTo(t.db, t.post.id), 4, '4 of 4 re-linked inside org B');
  assert.deepEqual(ownRows(t.db), mine);
  t.close();
});

test('O1: a later real switch away from B leaves no record of B, whichever row it waits on', async () => {
  const t = await parkedInBOnAsOrgRow('o1r');
  const mine = ownRows(t.db);
  const C = await orgFor('o1rc', 'artist');
  const gate = gateDownloads(C.relay);
  gate.allow = 'none';
  const recv = mkRecv(C.relay, t.db, t.sp);
  await recv.checkNow();
  assert.equal(recv.status().previousOrg.orgId, String(t.B.relay.orgId), 'the switch B -> C was detected');
  assert.deepEqual(readParked(t.db), [], 'no parked record of B (nor of A) after the switch');
  gate.allow = 'all';
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(t.db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, t.post.id, 'org C holds a post with the same id');
  assert.equal(linkedTo(t.db, t.post.id), 0, 'nothing re-linked into org C');
  assert.deepEqual(ownRows(t.db), mine);
  C.W.db.close(); t.close();
});

test('O2: the org row left from another org is not a switch when the status file is lost', async () => {
  const t = await parkedInBOnAsOrgRow('o2');
  const mine = ownRows(t.db);
  fs.rmSync(t.sp, { force: true });
  const recv = mkRecv(t.B.relay, t.db, t.sp);
  await recv.checkNow();
  assert.equal(recv.status().previousOrg, undefined, 'no switch');
  assert.deepEqual(readableArtistIds(t.db), ['acct-y'], 'nothing was dropped');
  assert.equal(linkCount(t.db), 4);
  t.B.view.hide.clear();
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(recv.status().previousOrg, undefined, 'still no switch');
  assert.equal(linkedTo(t.db, t.post.id), 4, '4 of 4 re-linked inside org B');
  assert.deepEqual(ownRows(t.db), mine);
  t.close();
});

test('O3: a service edition never stores a sender\'s org record', () => {
  const { _internal } = require('../electron/v2/sync/service-edition-apply');
  const db = open(freshDb('o3w'));
  _internal.writeState(db, { partition: 'artist:acct-y:tiktok', seq: 1, writer_head: '0', content_hash: 'h', built_at: NOW, sender_device_id: 'dev-t', lease_id: 'l1', fence: 1,
    as_of: { tiktok: NOW, __org: 'org-from-a-sender' } }, { now: NOW }, 0);
  const v = JSON.parse(db.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition = 'artist:acct-y:tiktok'").get().as_of_json);
  assert.equal(Object.hasOwn(v, '__org'), false, JSON.stringify(v));
  assert.equal(v.tiktok, NOW, 'the rest of the as_of is kept');
  db.close();
});

// Plan A fix wave B1: a sender's parked records never enter this Mac. Only this
// Mac parks records (writeParked); a service edition's as_of loses every
// local-only reserved key, and the row keeps its own parked list, exactly as
// the base path does.
for (const had of ['none', 'its own']) {
  test(`B1: a service edition never stores a sender's parked records (row had ${had})`, () => {
    const { _internal } = require('../electron/v2/sync/service-edition-apply');
    const { _internal: ea } = require('../electron/v2/sync/edition-apply');
    const db = open(freshDb(`b1-${had === 'none' ? 'n' : 'o'}`));
    const part = 'artist:acct-y:tiktok';
    const own = [{ kind: 'cols', t: 'pitch_status_events', pk: 'own-1', k: 'own-k', v: { seen_at: NOW }, o: 'org-mine' }];
    if (had !== 'none') {
      db.prepare(`INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count)
        VALUES (?, 1, ?, '0', ?, 'h0', 0)`).run(part, NOW, JSON.stringify({ tiktok: NOW, __parked: own }));
    }
    const sent = [{ kind: 'cols', t: 'pitch_status_events', pk: 'sent-1', k: 'sent-k', v: { seen_at: NOW }, o: 'org-of-the-senders-choosing' },
      { kind: 'link', t: 'comments', c: 'post_id', p: 'posts', id: 'p1', k: 'k1', pk: 'c1', s: 'p1', o: 'org-of-the-senders-choosing' }];
    _internal.writeState(db, { partition: part, seq: 2, writer_head: '0', content_hash: 'h', built_at: NOW, sender_device_id: 'dev-t', lease_id: 'l1', fence: 1,
      as_of: { tiktok: NOW, __parked: sent, __org: 'org-of-the-senders-choosing' } }, { now: NOW }, 0);
    const v = JSON.parse(db.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(part).as_of_json);
    assert.equal(Object.hasOwn(v, '__org'), false, 'no sender org record');
    assert.equal(v.tiktok, NOW, 'the rest of the as_of is kept');
    const parked = ea.readParked(db);
    if (had === 'none') assert.equal(parked.has(part), false, 'nothing parked on this row: ' + JSON.stringify(v));
    else assert.deepEqual(parked.get(part), own, 'only what this Mac itself had on the row');
    assert.ok(![...parked.values()].flat().some((r) => /sent/.test(r.pk || '')), 'no sender record anywhere');
    db.close();
  });
}

test('O3: a service partition row that records another org is not a switch when the status file is lost', async () => {
  const B = await orgFor('o3', 'artist');
  const db = open(freshDb('o3-r'));
  const sp = path.join(BASE, 'o3-state.json');
  await mkRecv(B.relay, db, sp).checkNow();
  // A row as an older build's service apply could have stored it.
  const asOf = { tiktok: NOW, __org: 'org-from-a-sender', __sender: 'dev-t', __lease: 'l1', __fence: 1, __built_at: NOW };
  db.prepare("INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count) VALUES ('artist:acct-y:tiktok', 1, ?, '0', ?, 'h', 0)").run(NOW, JSON.stringify(asOf));
  fs.rmSync(sp, { force: true });
  const recv = mkRecv(B.relay, db, sp);
  await recv.checkNow();
  assert.equal(recv.status().previousOrg, undefined, 'no switch');
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  B.W.db.close(); db.close();
});

for (const v of [{ role: 'artist', team: false }, { role: 'manager', team: true }]) {
  const name = v.role === 'artist' ? 'artist' : 'manager, team list without an org id';
  test(`O4 (${name}): after one cycle that agrees on the org, an upgraded Mac's real switch leaves no previous-org record`, async () => {
    const tag = `o4${v.role[0]}`;
    const A = await orgFor(`${tag}a`, v.role);
    const B = await orgFor(`${tag}b`, v.role);
    const db = open(freshDb(`${tag}-r`));
    const sp = path.join(BASE, `${tag}-state.json`);
    const post = await parkedByRestriction(A, db, sp);
    stripOrg(db, { team: v.team });
    const mine = ownRows(db);
    // Before: nothing records an org.
    assert.ok(Object.values(rowOrgs(db)).every((o) => o === null));
    // One ordinary cycle where the status file and the server agree (org A).
    await mkRecv(A.relay, db, sp).checkNow();
    const recorded = rowOrgs(db);
    const want = {};
    for (const p of Object.keys(recorded)) want[p] = String(A.relay.orgId);
    assert.deepEqual(recorded, want, 'every received row now records org A');
    assert.equal(linkCount(db), 4, 'the agreeing cycle changed no parked record');
    // The real switch.
    const gate = gateDownloads(B.relay);
    gate.allow = 'none';
    const recv = mkRecv(B.relay, db, sp);
    await recv.checkNow();
    assert.equal(recv.status().previousOrg.orgId, String(A.relay.orgId));
    assert.deepEqual(readParked(db), [], 'no parked record of org A after the switch');
    gate.allow = 'all';
    await recv.checkNow();
    await recv.checkNow();
    assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
    assert.equal(db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, post.id);
    assert.equal(linkedTo(db, post.id), 0, 'nothing re-linked into org B');
    assert.deepEqual(ownRows(db), mine);
    A.W.db.close(); B.W.db.close(); db.close();
  });
}

test('O4 (sync service, reader-org.json lost, reader-state.json kept): after one agreeing cycle the switch leaves no previous-org record', async () => {
  const A = await orgFor('o4sa', 'artist');
  const B = await orgFor('o4sb', 'artist');
  const file = freshDb('o4s-r');
  const db = open(file);
  const ud = path.join(BASE, `o4s-ud-${n}`);
  const svc = (o) => createEditionSyncService({
    relay: o.relay,
    getIdentity: async () => ({ signedIn: true, orgId: o.relay.orgId, installId: 'install-r' }),
    getSigningKey: async () => null,
    sourceDbPath: file, getDb: () => db, userDataDir: ud,
    getAccounts: () => ({ accounts: [] }), getSettings: () => ({}),
    applyOptions: APPLY, heartbeatMs: DAY, pollMs: DAY, quietMs: 10 * 60 * 1000, minIntervalMs: 0,
  });
  const s1 = svc(A); await s1.start(); await s1.checkNow();
  const post = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  addOwnRows(db, 'acct-x', post.id, post.e);
  A.view.hide.add('acct-x');
  await s1.checkNow();
  await s1.stop();
  assert.equal(linkCount(db), 4);
  stripOrg(db);
  const mine = ownRows(db);
  const s2 = svc(A); await s2.start(); await s2.checkNow(); await s2.stop();
  assert.ok(Object.values(rowOrgs(db)).every((o) => o === String(A.relay.orgId)), JSON.stringify(rowOrgs(db)));
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
  walk(ud);
  const ro = files.find((f) => path.basename(f) === 'reader-org.json');
  assert.ok(ro && files.some((f) => path.basename(f) === 'reader-state.json'));
  fs.rmSync(ro);
  const s3 = svc(B); await s3.start(); await s3.checkNow(); await s3.checkNow(); await s3.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x', 'acct-y']);
  assert.equal(db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, post.id);
  assert.equal(linkedTo(db, post.id), 0, 'nothing re-linked into org B');
  assert.deepEqual(readParked(db), []);
  assert.deepEqual(ownRows(db), mine);
  await s3.stop();
  A.W.db.close(); B.W.db.close(); db.close();
});

test('O4: an upgraded Mac whose first cycle is the switch keeps its records (the safe side) and every own row', async () => {
  const A = await orgFor('o4fa', 'artist');
  const B = await orgFor('o4fb', 'artist');
  const db = open(freshDb('o4f-r'));
  const sp = path.join(BASE, 'o4f-state.json');
  await parkedByRestriction(A, db, sp);
  stripOrg(db);
  const mine = ownRows(db);
  const gate = gateDownloads(B.relay);
  gate.allow = 'none';
  const recv = mkRecv(B.relay, db, sp);
  await recv.checkNow();
  assert.equal(recv.status().previousOrg.orgId, String(A.relay.orgId), 'the switch was detected');
  // Nothing tells whose records they are: they are kept, never discarded.
  assert.equal(linkCount(db), 4, 'kept: no record of their org');
  assert.deepEqual(ownRows(db), mine, 'every own row is kept');
  A.W.db.close(); B.W.db.close(); db.close();
});

test('O4: the backfill writes the org only onto the named base artist and org rows that lack it, and changes nothing else', () => {
  const { recordOrgWhereMissing } = require('../electron/v2/sync/edition-apply');
  const db = open(freshDb('o4u'));
  const rows = {
    'artist:a': JSON.stringify({ __built_at: NOW, __parked: [{ kind: 'cols', t: 'posts', pk: { id: 1 }, k: {}, v: {}, o: 'org-x' }] }),
    'artist:b': JSON.stringify({ __org: 'org-x', __built_at: NOW }),
    'artist:c': JSON.stringify({ __built_at: NOW }),
    org: JSON.stringify({ __team: { artists: ['artist:a'], org_id: null } }),
    [PARK_HOST]: JSON.stringify({ __parked: [] }),
    'artist:a:tiktok': JSON.stringify({ tiktok: NOW }),
  };
  for (const [p, j] of Object.entries(rows)) {
    db.prepare("INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count) VALUES (?, 1, ?, '0', ?, 'h', 0)").run(p, NOW, j);
  }
  const n = recordOrgWhereMissing(db, 'org-y', ['artist:a', 'artist:b', 'org', PARK_HOST, 'artist:a:tiktok', 'artist:gone']);
  assert.equal(n, 2);
  const now = Object.fromEntries(db.prepare('SELECT partition, as_of_json FROM edition_reader_state').all().map((r) => [r.partition, r.as_of_json]));
  assert.deepEqual(JSON.parse(now['artist:a']), { ...JSON.parse(rows['artist:a']), __org: 'org-y' });
  assert.deepEqual(JSON.parse(now.org), { ...JSON.parse(rows.org), __org: 'org-y' });
  for (const p of ['artist:b', 'artist:c', PARK_HOST, 'artist:a:tiktok']) assert.equal(now[p], rows[p], `${p} unchanged`);
  assert.equal(recordOrgWhereMissing(db, 'org-y', ['artist:a', 'org']), 0, 'a row that has the record is not rewritten');
  db.close();
});

// ---- fix round 3 ------------------------------------------------------------------
// An artist-role reader in org A whose records wait on the reserved PARK_HOST
// row: x is restricted while y is listed but its download fails, so no
// artist row is left to hold them.
async function parkedOnParkHost(tag) {
  const A = await orgFor(`${tag}a`, 'artist');
  const db = open(freshDb(`${tag}-r`));
  const sp = path.join(BASE, `${tag}-state.json`);
  const gate = gateDownloads(A.relay);
  A.view.hide.add('acct-y');
  const recv = mkRecv(A.relay, db, sp);
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), ['acct-x']);
  const post = db.prepare("SELECT id, external_post_id AS e FROM posts WHERE account_id = 'acct-x'").get();
  addOwnRows(db, 'acct-x', post.id, post.e);
  A.view.hide.delete('acct-y');
  A.view.hide.add('acct-x');
  gate.allow = 'none';
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(db), []);
  const links = readParked(db).filter((x) => x.kind === 'link');
  assert.equal(links.length, 4, JSON.stringify(readParked(db)));
  assert.ok(links.every((x) => x.partition === PARK_HOST), 'the records wait on the reserved row');
  return { A, db, sp, post, gate };
}

test('D1: records of org A waiting on the reserved row are not re-linked into org B when the switch is not seen', async () => {
  const t = await parkedOnParkHost('d1');
  assert.ok(readParked(t.db).every((x) => x.o === String(t.A.relay.orgId)), 'fresh Mac: each record carries org A');
  const mine = ownRows(t.db);
  const B = await orgFor('d1b', 'artist');
  fs.rmSync(t.sp, { force: true });
  const recv = mkRecv(B.relay, t.db, t.sp);
  await recv.checkNow();
  await recv.checkNow();
  await recv.checkNow();
  assert.deepEqual(readableArtistIds(t.db), ['acct-x', 'acct-y'], 'org B\'s artists arrived');
  assert.equal(t.db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, t.post.id, 'org B holds a post with the same id');
  assert.equal(linkedTo(t.db, t.post.id), 0, 'nothing re-linked into org B');
  assert.equal(linkCount(t.db), 4, 'the records are not deleted by the guard');
  assert.deepEqual(ownRows(t.db), mine);
  t.A.W.db.close(); B.W.db.close(); t.db.close();
});

test('D1: the same Mac not switching (status file lost, still in A) re-links its records when the restriction lifts', async () => {
  const t = await parkedOnParkHost('d1n');
  const mine = ownRows(t.db);
  fs.rmSync(t.sp, { force: true });
  t.gate.allow = 'all';
  t.A.view.hide.clear();
  const recv = mkRecv(t.A.relay, t.db, t.sp);
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(recv.status().previousOrg, undefined, 'no switch');
  assert.deepEqual(readableArtistIds(t.db), ['acct-x', 'acct-y']);
  assert.equal(linkedTo(t.db, t.post.id), 4, '4 of 4 re-linked inside org A');
  assert.deepEqual(readParked(t.db), []);
  assert.deepEqual(ownRows(t.db), mine);
  t.A.W.db.close(); t.db.close();
});

test('R3-1: a record of another org is never applied and stays in its list; one with no org or the applying org is applied', async () => {
  const B = await orgFor('g1', 'artist');
  const db = open(freshDb('g1-r'));
  const post = await parkedByRestriction(B, db, path.join(BASE, 'g1-state.json'));
  const host = readParked(db)[0].partition;
  assert.equal(host, 'artist:acct-y');
  const row = db.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(host);
  const v = JSON.parse(row.as_of_json);
  let foreign = null;
  v.__parked = v.__parked.map((rec) => {
    if (rec.kind !== 'link') return rec;
    if (rec.t === 'comments') { foreign = { ...rec, o: 'some-other-org' }; return foreign; }
    if (rec.t === 'journal_notes') { const { o, ...rest } = rec; return rest; } // no org of its own: the host row's (B)
    return rec; // org B
  });
  assert.ok(foreign);
  db.prepare('UPDATE edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(v), host);
  B.view.hide.clear();
  const recv = mkRecv(B.relay, db, path.join(BASE, 'g1-state.json'));
  await recv.checkNow();
  await recv.checkNow();
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM comments WHERE post_id = ?', post.id), 0, 'the other org\'s record was not applied');
  assert.equal(linkedTo(db, post.id), 3, 'the record with no org and those of org B were applied');
  const left = readParked(db).filter((x) => x.kind === 'link');
  assert.deepEqual(left.map(({ partition, ...rec }) => rec), [foreign], 'the other org\'s record is still in a list');
  B.W.db.close(); db.close();
});

for (const cRole of ['artist', 'manager']) {
  for (const status of ['kept', 'lost']) {
    test(`P2/D3 (C ${cRole}, status file ${status}): an upgraded Mac's records on the org row left from A leave at a real switch B -> C after one agreeing cycle`, async () => {
      const tag = `p2${cRole[0]}${status[0]}`;
      const t = await parkedInBOnAsOrgRow(tag);
      stripOrg(t.db);
      const mine = ownRows(t.db);
      await mkRecv(t.B.relay, t.db, t.sp).checkNow();
      assert.deepEqual(rowOrgs(t.db), { 'artist:acct-y': String(t.B.relay.orgId), org: null }, 'the org row left from A is not given an org');
      assert.ok(readParked(t.db).every((x) => x.o === String(t.B.relay.orgId)), 'every record now carries org B');
      if (status === 'lost') fs.rmSync(t.sp, { force: true });
      const C = await orgFor(`${tag}c`, cRole);
      const gate = gateDownloads(C.relay);
      gate.allow = 'none';
      const recv = mkRecv(C.relay, t.db, t.sp);
      await recv.checkNow();
      assert.equal(recv.status().previousOrg.orgId, String(t.B.relay.orgId), 'the switch B -> C was detected');
      assert.deepEqual(readParked(t.db), [], 'no record of B after the switch');
      gate.allow = 'all';
      await recv.checkNow();
      await recv.checkNow();
      assert.equal(t.db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, t.post.id, 'org C holds a post with the same id');
      assert.equal(linkedTo(t.db, t.post.id), 0, 'nothing re-linked into org C');
      assert.deepEqual(ownRows(t.db), mine);
      C.W.db.close(); t.close();
    });
  }
}

for (const status of ['kept', 'lost']) {
  test(`D2 (status file ${status}): an upgraded Mac's records on the reserved row are not re-linked into org B after one agreeing cycle`, async () => {
    const t = await parkedOnParkHost(`d2${status[0]}`);
    stripOrg(t.db);
    const mine = ownRows(t.db);
    await mkRecv(t.A.relay, t.db, t.sp).checkNow();
    assert.ok(readParked(t.db).every((x) => x.o === String(t.A.relay.orgId)), 'every record now carries org A');
    assert.equal(rowOrgs(t.db)[PARK_HOST], null, 'the reserved row is not given an org');
    if (status === 'lost') fs.rmSync(t.sp, { force: true });
    const B = await orgFor(`d2${status[0]}b`, 'artist');
    const recv = mkRecv(B.relay, t.db, t.sp);
    await recv.checkNow();
    if (status === 'kept') assert.deepEqual(readParked(t.db), [], 'a detected switch leaves no record of A');
    await recv.checkNow();
    await recv.checkNow();
    assert.equal(t.db.prepare("SELECT id FROM posts WHERE account_id = 'acct-x'").get().id, t.post.id, 'org B holds a post with the same id');
    assert.equal(linkedTo(t.db, t.post.id), 0, 'nothing re-linked into org B');
    assert.deepEqual(ownRows(t.db), mine);
    t.A.W.db.close(); B.W.db.close(); t.db.close();
  });
}

test('R3-2: the agreeing cycle writes only `o` onto records that lack it, on every host row, and nothing else', () => {
  const { recordOrgWhereMissing } = require('../electron/v2/sync/edition-apply');
  const db = open(freshDb('r32'));
  const rec = (id, extra = {}) => ({ kind: 'link', t: 'comments', c: 'post_id', p: 'posts', id, k: { x: 1 }, pk: { id }, s: -id, ...extra });
  const rows = {
    'artist:a': { __built_at: NOW, __org: 'org-y', __parked: [rec(1), rec(2, { o: 'org-x' })] },
    org: { __team: null, __parked: [rec(3)] }, // left from another org, not named by the status file
    [PARK_HOST]: { __parked: [rec(4), rec(5, { o: 'org-x' })] },
    'artist:a:tiktok': { tiktok: NOW, __parked: [rec(6)] },
    'artist:b': { __org: 'org-x', __parked: [rec(7)] }, // its row records another org: its records are that org's already
  };
  for (const [p, v] of Object.entries(rows)) {
    db.prepare("INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count) VALUES (?, 1, ?, '0', ?, 'h', 0)").run(p, NOW, JSON.stringify(v));
  }
  const before = Object.fromEntries(db.prepare('SELECT * FROM edition_reader_state').all().map((r) => [r.partition, { ...r }]));
  recordOrgWhereMissing(db, 'org-y', ['artist:a']);
  const after = Object.fromEntries(db.prepare('SELECT * FROM edition_reader_state').all().map((r) => [r.partition, { ...r }]));
  const tagged = (v) => JSON.stringify({ ...v, __parked: v.__parked.map((r) => (r.o ? r : { ...r, o: 'org-y' })) });
  assert.equal(after['artist:a'].as_of_json, tagged(rows['artist:a']));
  assert.equal(after.org.as_of_json, tagged(rows.org), 'the org row: only its records gain `o`, no __org');
  assert.equal(after[PARK_HOST].as_of_json, tagged(rows[PARK_HOST]), 'the reserved row: only its records gain `o`');
  for (const p of ['artist:a:tiktok', 'artist:b']) assert.deepEqual(after[p], before[p], `${p} unchanged`);
  for (const p of Object.keys(rows)) {
    const { as_of_json: x, ...restA } = after[p];
    const { as_of_json: y, ...restB } = before[p];
    assert.deepEqual(restA, restB, `${p}: no other column changed`);
  }
  db.close();
});
