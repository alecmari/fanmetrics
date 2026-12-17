'use strict';

// fix16 sync-apply, revision 1: the critic's variants of the reader apply fixes.
// Each test failed on 21b8f86d (the first fix) and passes after the revision.
//   C1  swapped post ids with UNIQUE local children (post_visual_assets,
//       creative_post_analyses) remap instead of rolling back forever
//   C2  a NOT NULL child whose post is gone is removed, so a later edition that
//       reuses the id never adopts it; journal notes about a post or a release
//       follow it by natural key; a note whose post is gone becomes artist-wide
//   C2+ a post link the remap list forgets is refused (E_EDITION_FK), not mis-linked
//   C3  a retired (team-removed) artist is never reported as applied
//   C4  only a key clash is E_EDITION_COLLISION; NOT NULL / CHECK stay E_EDITION_APPLY
//   C5  org accent / avatar / name follow the app's own validators
//   C6  switching to an org with no org edition yet drops the previous org's artists
//   LOCAL_CHILD_REFS lists every LOCAL_ONLY -> artist-table foreign key
//   roles-welcome-r2-6 an org apply reports artists this Mac holds outside the team list
// No network, no Electron, no live profile: temp DBs and a fake relay only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-sync-apply-variants');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const reg = require('../electron/v2/sync/edition-tables');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { validateOrgIdentityPayload, MAX_ORG_NAME } = require('../electron/shared/validate');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };
const A = 'acct-aaaa';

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
function seedArtist(db, id, exts) {
  db.prepare('INSERT OR IGNORE INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
  for (const x of exts) {
    db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'tiktok', 'tiktok', x, `ck-${x}`, NOW);
  }
}
function seedRelease(db, id, ck) {
  db.prepare('INSERT INTO releases (id,account_id,title,canonical_key,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(id, A, ck, ck, NOW, NOW);
}
let n = 0;
function editionFrom(file, partition, extra = {}) {
  n += 1;
  return build.buildEdition({ sourceDbPath: file, partition, outDir: path.join(BASE, `out-${n}`), force: true, ...extra });
}
const pid = (db, x) => db.prepare('SELECT id FROM posts WHERE external_post_id = ?').get(x).id;
function addAsset(db, postId, tag) {
  db.prepare('INSERT INTO post_visual_assets (post_id,asset_type,mime_type,byte_size,bytes,source) VALUES (?,?,?,?,?,?)')
    .run(postId, 'thumb', 'image/png', 1, Buffer.from(tag), 't');
}
function addAnalysis(db, postId, tag) {
  db.prepare('INSERT INTO creative_post_analyses (id,post_id,account_id,provider,mode,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(`an-${tag}`, postId, A, 'local', 'quick', 'done', NOW, NOW);
}
function addNote(db, id, scopeType, scopeRef) {
  db.prepare('INSERT INTO journal_notes (id,account_id,scope_type,scope_ref,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, A, scopeType, scopeRef, `note ${id}`, NOW, NOW);
}

test('C1: swapped post ids with UNIQUE local children remap instead of rolling back', async () => {
  const wf = freshDb('c1-w.db');
  const w = open(wf); seedArtist(w, A, ['x', 'y']); w.close();
  const r = open(freshDb('c1-r.db'));
  seedArtist(r, A, ['y', 'x']); // reader: y = 1, x = 2; writer: x = 1, y = 2
  addAsset(r, pid(r, 'x'), 'X'); addAsset(r, pid(r, 'y'), 'Y');
  addAnalysis(r, pid(r, 'x'), 'x'); addAnalysis(r, pid(r, 'y'), 'y');
  const res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'applied');
  assert.equal(res.localRemap.remapped, 4);
  const assets = r.prepare('SELECT p.external_post_id AS e, CAST(a.bytes AS TEXT) AS b FROM post_visual_assets a JOIN posts p ON p.id = a.post_id ORDER BY e').all();
  assert.deepEqual(assets.map((x) => [x.e, x.b]), [['x', 'X'], ['y', 'Y']]);
  const an = r.prepare('SELECT p.external_post_id AS e, a.id FROM creative_post_analyses a JOIN posts p ON p.id = a.post_id ORDER BY e').all();
  assert.deepEqual(an.map((x) => [x.e, x.id]), [['x', 'an-x'], ['y', 'an-y']]);
  assert.deepEqual(r.prepare('PRAGMA foreign_key_check').all(), []);
  r.close();
});

test('C2: a NOT NULL orphan is removed and never adopted by a later post with its old id', async () => {
  const wf = freshDb('c2-w.db');
  const w = open(wf); seedArtist(w, A, ['x']);
  const r = open(freshDb('c2-r.db'));
  seedArtist(r, A, ['x', 'gone']);
  addAsset(r, pid(r, 'gone'), 'GONE');
  addAnalysis(r, pid(r, 'gone'), 'gone');
  let res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  assert.equal(res.ok, true, res.message);
  assert.equal(res.localRemap.removed, 2);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 0);
  assert.deepEqual(r.prepare('PRAGMA foreign_key_check(post_visual_assets)').all(), []);
  seedArtist(w, A, ['new-writer-post']); // takes id 2, the number 'gone' had on the reader
  res = await applyEdition(r, editionFrom(wf, `artist:${A}`, { force: false, lastState: { [`artist:${A}`]: { seq: 1, content_hash: 'x' } } }).filePath, APPLY);
  assert.equal(res.ok, true, res.message);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 0);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM creative_post_analyses').get().n, 0);
  w.close(); r.close();
});

test('C2: an orphan left dangling by an older apply is not adopted when its id is reused', async () => {
  const wf = freshDb('c2b-w.db');
  const w = open(wf); seedArtist(w, A, ['x', 'new-writer-post']); w.close();
  const r = open(freshDb('c2b-r.db'));
  seedArtist(r, A, ['x']);
  r.exec('PRAGMA foreign_keys = OFF');
  addAsset(r, 2, 'DANGLING'); // what the first fix left behind (post 2 no longer exists)
  addNote(r, 'n-dangling', 'post', '2');
  r.exec('PRAGMA foreign_keys = ON');
  const res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  assert.equal(res.ok, true, res.message);
  assert.equal(r.prepare('SELECT COUNT(*) AS n FROM post_visual_assets').get().n, 0);
  assert.deepEqual({ ...r.prepare("SELECT scope_type AS t, scope_ref AS ref FROM journal_notes WHERE id = 'n-dangling'").get() }, { t: 'artist', ref: null });
  r.close();
});

test('C2: journal notes about a post or a release follow it; a note whose post is gone becomes artist-wide', async () => {
  const wf = freshDb('c2j-w.db');
  const w = open(wf); seedArtist(w, A, ['x', 'y']); seedRelease(w, 'rel-writer', 'album-one'); w.close();
  const r = open(freshDb('c2j-r.db'));
  seedArtist(r, A, ['y', 'x', 'gone']); seedRelease(r, 'rel-reader', 'album-one');
  addNote(r, 'n-x', 'post', String(pid(r, 'x')));
  addNote(r, 'n-gone', 'post', String(pid(r, 'gone')));
  addNote(r, 'n-rel', 'release', 'rel-reader');
  addNote(r, 'n-date', 'date', '2026-09-01');
  const res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  assert.equal(res.ok, true, res.message);
  const note = (id) => r.prepare('SELECT scope_type AS t, scope_ref AS ref, body FROM journal_notes WHERE id = ?').get(id);
  assert.equal(note('n-x').t, 'post');
  assert.equal(note('n-x').ref, String(pid(r, 'x')));
  assert.deepEqual({ t: note('n-gone').t, ref: note('n-gone').ref, body: note('n-gone').body }, { t: 'artist', ref: null, body: 'note n-gone' });
  assert.deepEqual([note('n-rel').t, note('n-rel').ref], ['release', 'rel-writer']);
  assert.deepEqual([note('n-date').t, note('n-date').ref], ['date', '2026-09-01']);
  r.close();
});

test('C2+: a post link the remap list forgets is refused (E_EDITION_FK), never re-linked', async () => {
  const wf = freshDb('c2s-w.db');
  const w = open(wf); seedArtist(w, A, ['x', 'y']); w.close();
  const r = open(freshDb('c2s-r.db'));
  seedArtist(r, A, ['y', 'x']);
  r.prepare('INSERT INTO comments (account_id,platform_key,base_platform,post_id,external_comment_id,external_post_id,text,captured_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(A, 'tiktok', 'tiktok', pid(r, 'x'), 'c1', 'x', 'hi', NOW);
  const saved = reg.LOCAL_CHILD_REFS;
  reg.LOCAL_CHILD_REFS = saved.filter((l) => l.table !== 'comments');
  let res;
  try {
    res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
  } finally {
    reg.LOCAL_CHILD_REFS = saved;
  }
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_FK');
  assert.equal(r.prepare("SELECT p.external_post_id AS e FROM comments c JOIN posts p ON p.id = c.post_id").get().e, 'x'); // rolled back
  r.close();
});

test('LOCAL_CHILD_REFS lists every LOCAL_ONLY foreign key into a surrogate-keyed artist table', () => {
  const db = open(freshDb('refs.db'));
  const found = [];
  for (const t of reg.LOCAL_ONLY) {
    let fks;
    try { fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all(); } catch (_) { continue; }
    for (const fk of fks) {
      if (reg.classify(fk.table) !== 'TRAVEL_ARTIST') continue;
      if (reg.naturalKey(fk.table).includes(fk.to || 'id')) continue; // accounts.id is the natural key
      found.push(`${t}.${fk.from}->${fk.table}`);
    }
  }
  const declared = reg.LOCAL_CHILD_REFS.filter((l) => l.kind === 'fk').map((l) => `${l.table}.${l.column}->${l.parent}`);
  assert.deepEqual(found.sort(), declared.sort());
  db.close();
});

test('C4: a NOT NULL / CHECK failure is E_EDITION_APPLY, not a collision', async () => {
  const wf = freshDb('c4-w.db');
  const w = open(wf); seedArtist(w, A, ['x']); w.close();
  for (const msg of ['NOT NULL constraint failed: posts.fake', 'CHECK constraint failed: fake']) {
    const r = open(freshDb('c4-r.db'));
    r.exec(`CREATE TRIGGER t_fake BEFORE INSERT ON posts BEGIN SELECT RAISE(ABORT, '${msg}'); END`);
    const res = await applyEdition(r, editionFrom(wf, `artist:${A}`).filePath, APPLY);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'E_EDITION_APPLY', msg);
    r.close();
  }
});

test('C5: org accent, avatar and name follow the app validators', async () => {
  const cases = [
    { accent: '#12345', avatar: '../../../../etc/hosts', name: 'x'.repeat(150) },
    { accent: '#abc', avatar: 'data:image/png;base64,iVBORw0KGgo=', name: 'y'.repeat(250) },
    { accent: '#A1B2C3', avatar: 'avatars/org.png', name: 'Team' },
    { accent: '#a1b2c3d4', avatar: 'data:image/svg+xml;base64,PHN2Zz4=', name: 'Team' },
    { accent: 'red', avatar: '//evil.example/x.png', name: 'Team' },
    { accent: '#abcd', avatar: 'https://x/y.png', name: 'Team' },
  ];
  let i = 0;
  for (const c of cases) {
    i += 1;
    const wf = freshDb(`c5-w${i}.db`);
    const w = open(wf);
    w.exec('DELETE FROM org_members; DELETE FROM organizations;');
    w.prepare('INSERT INTO organizations (id,name,slug,created_at,updated_at,avatar_path,accent) VALUES (?,?,?,?,?,?,?)').run('o', c.name, 's', NOW, NOW, c.avatar, c.accent);
    w.close();
    const r = open(freshDb(`c5-r${i}.db`));
    const res = await applyEdition(r, editionFrom(wf, 'org').filePath, APPLY);
    assert.equal(res.ok, true, res.message);
    const row = r.prepare("SELECT name, avatar_path AS a, accent FROM organizations WHERE id = 'o'").get();
    let validAccent = true;
    try { validateOrgIdentityPayload({ accent: c.accent }); } catch (_) { validAccent = false; }
    assert.equal(row.accent, validAccent ? c.accent : null, `accent ${c.accent}`);
    assert.equal(row.a, c.avatar.startsWith('data:image/png') ? c.avatar : null, `avatar ${c.avatar}`);
    assert.equal(row.name, c.name.slice(0, MAX_ORG_NAME));
    r.close();
  }
});

// ── receiver variants ───────────────────────────────────────────────────────
function makeWriter(tag, relay, keys, ids) {
  const file = freshDb(`${tag}-w.db`);
  const db = open(file);
  for (const id of ids) {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
    db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
      .run(id, 'tiktok', 'tiktok', `${tag}-${id}`, `${tag}-ck-${id}`, NOW);
  }
  const accounts = { accounts: ids.map((id) => ({ id, name: id, platforms: {} })) };
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    recordBuilt: (r) => build.recordBuiltEdition(db, r),
    workDir: path.join(BASE, `${tag}-work`),
    getAccounts: () => accounts,
    getSettings: () => ({ workspaceName: tag }),
  });
  return { db, pub, accounts };
}
function devices(keys, writerId) {
  return { 'install-w': { id: writerId, publicKey: keys.signPub, writer: true }, 'install-r': { id: 'dev-r', publicKey: 'x', writer: false } };
}
function receiver(db, relay, statePath) {
  return createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => db,
    statePath,
    applyOptions: APPLY,
  });
}

test('C3: a team-removed artist is never reported as applied, on an old or a fresh reader', async () => {
  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: devices(keys, 'dev-w') });
  const W = makeWriter('c3', relay, keys, ['acct-a', 'acct-b']);
  await W.pub.publishNow();
  const oldDb = open(freshDb('c3-old.db'));
  const R = receiver(oldDb, relay, path.join(BASE, 'c3-old.json'));
  await R.checkNow();
  W.db.prepare("UPDATE accounts SET archived_at = ? WHERE id = 'acct-b'").run(NOW);
  W.accounts.accounts = W.accounts.accounts.filter((a) => a.id !== 'acct-b');
  await W.pub.publishNow();
  await R.checkNow(); await R.checkNow();
  const N = receiver(open(freshDb('c3-new.db')), relay, path.join(BASE, 'c3-new.json'));
  await N.checkNow(); await N.checkNow();
  for (const rr of [R, N]) {
    const st = rr.status();
    const b = Object.values(st.partitions).find((p) => p.localPartition === 'artist:acct-b');
    assert.ok(b && b.retired, 'acct-b is marked retired');
    assert.equal(b.appliedSeq, null, 'a retired artist carries no applied seq');
    assert.deepEqual(st.retired, ['artist:acct-b']);
    const a = Object.values(st.partitions).find((p) => p.localPartition === 'artist:acct-a');
    assert.ok(Number.isFinite(a.appliedSeq));
  }
  assert.equal(oldDb.prepare("SELECT COUNT(*) AS n FROM accounts WHERE id = 'acct-b'").get().n, 0);
});

test('C6: switching to an org with no org edition yet drops the previous org\'s artists', async () => {
  const kA = generateDeviceKeys('wa');
  const relayA = createFakeEditionRelay({ devices: devices(kA, 'dev-wa') });
  const W = makeWriter('c6', relayA, kA, ['acct-a1']);
  await W.pub.publishNow();
  const statePath = path.join(BASE, 'c6-state.json');
  const db = open(freshDb('c6-r.db'));
  await receiver(db, relayA, statePath).checkNow();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE id = 'acct-a1'").get().n, 1);
  const relayC = createFakeEditionRelay({ devices: devices(generateDeviceKeys('wc'), 'dev-wc') });
  assert.notEqual(relayC.orgId, relayA.orgId);
  const RC = receiver(db, relayC, statePath);
  const out = await RC.checkNow();
  assert.equal(out.status, 'ok');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE id = 'acct-a1'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = 'acct-a1'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition LIKE 'artist:%'").get().n, 0);
  assert.deepEqual(RC.status().previousOrg.dropped.length, 1);
  // Back to A: everything is offered again and applies.
  await receiver(db, relayA, statePath).checkNow();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE id = 'acct-a1'").get().n, 1);
});

test('roles-welcome-r2-6 (visibility): an org apply counts the artists this Mac holds that the team does not list', async () => {
  const wf = freshDb('lo-w.db');
  const w = open(wf); seedArtist(w, A, ['x']); w.close();
  const r = open(freshDb('lo-r.db'));
  seedArtist(r, 'acct-mine', ['m1']);
  const res = await applyEdition(r, editionFrom(wf, 'org').filePath, APPLY);
  assert.equal(res.ok, true, res.message);
  assert.equal(res.localOnlyArtists, 1);
  assert.equal(r.prepare("SELECT COUNT(*) AS n FROM accounts WHERE id = 'acct-mine'").get().n, 1); // counted, never deleted
  r.close();
});
