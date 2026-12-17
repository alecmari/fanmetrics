'use strict';

// fix16 wire w-sync, builder and publisher side:
//   C5   edition-build.partitionContentHash is the hash-only twin of a build
//        (same content_hash, same table hashes, no file) and edition-apply
//        hands the verified manifest to opts.onBeforeCommit(db, manifest).
//   C7   every built manifest signs breaking_migrations; a writer one migration
//        ahead is refused or applied end to end by that list.
//   server note  the publisher's object paths are the ones the server's 0011
//        edition_commit accepts: <org>/org/<seq>.sae and <org>/<artist uuid>/<seq>.sae.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('fix16-wire-sync-build');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { DatabaseSync } = require('node:sqlite');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const compat = require('../electron/v2/sync/migration-compat');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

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
const out = (tag) => path.join(BASE, `out-${tag}-${++n}`);

test('C5: partitionContentHash equals the content hash a full build writes, for artist and org partitions', () => {
  const W = freshDb('hash');
  addAccount(W.db, 'acct-a'); addAccount(W.db, 'acct-b');
  addPost(W.db, 'acct-a', 'a1'); addPost(W.db, 'acct-a', 'a2'); addPost(W.db, 'acct-b', 'b1');
  W.db.prepare("INSERT INTO pitch_status_events (id,account_id,platform_key,new_status,occurred_at) VALUES ('ev1','acct-a','groover','accepted',?)").run(NOW);
  const accounts = { accounts: [{ id: 'acct-a', name: 'A', platforms: {} }, { id: 'acct-b', name: 'B', platforms: {} }] };
  const settings = { workspaceName: 'Team' };
  for (const partition of ['artist:acct-a', 'artist:acct-b', 'org']) {
    const full = build.buildEdition({ sourceDbPath: W.file, partition, outDir: out('h'), force: true, accounts, settings, now: NOW });
    const h = build.partitionContentHash({ sourceDbPath: W.file, partition, accounts, settings });
    assert.equal(h.content_hash, full.manifest.content_hash, partition);
    assert.deepEqual(h.tables, full.manifest.tables, partition);
    assert.equal(h.collection, full.manifest.collection ? full.manifest.collection.sha256 : null, partition);
  }
  // A change moves the hash; nothing was written next to the source.
  const before = build.partitionContentHash({ sourceDbPath: W.file, partition: 'artist:acct-a' }).content_hash;
  addPost(W.db, 'acct-a', 'a3');
  assert.notEqual(build.partitionContentHash({ sourceDbPath: W.file, partition: 'artist:acct-a' }).content_hash, before);
  assert.notEqual(build.partitionContentHash({ sourceDbPath: W.file, partition: 'artist:acct-b' }).content_hash, before);
  assert.throws(() => build.partitionContentHash({ sourceDbPath: W.file, partition: 'nope' }), (e) => e.code === 'E_EDITION_ARGS');
  W.db.close();
});

test('C5: onBeforeCommit receives (db, manifest) inside the transaction; a typed throw rolls back with its code', async () => {
  const W = freshDb('hook-w');
  addAccount(W.db, 'acct-a'); addPost(W.db, 'acct-a', 'a1');
  const e = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: out('hook'), force: true });
  const R = freshDb('hook-r');
  const seen = [];
  const refused = await applyEdition(R.db, e.filePath, { ...APPLY, onBeforeCommit: (db, m) => {
    seen.push({ inTx: db.isTransaction, partition: m.partition, seq: m.seq, hash: m.content_hash });
    const err = new Error('held'); err.code = 'E_EDITION_HELD'; throw err;
  } });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'E_EDITION_HELD');
  assert.deepEqual(seen, [{ inTx: true, partition: 'artist:acct-a', seq: e.seq, hash: e.manifest.content_hash }]);
  assert.equal(R.db.prepare('SELECT COUNT(*) n FROM posts').get().n, 0, 'rolled back');
  assert.equal(R.db.prepare('SELECT COUNT(*) n FROM edition_reader_state').get().n, 0, 'nothing recorded');
  const ok = await applyEdition(R.db, e.filePath, { ...APPLY, onBeforeCommit: () => {} });
  assert.equal(ok.status, 'applied');
  W.db.close(); R.db.close();
});

test('C7: the signed manifest carries this app\'s breaking migrations, outside the content hash', () => {
  const W = freshDb('c7-list');
  addAccount(W.db, 'acct-a');
  const e = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: out('c7'), force: true });
  const want = compat.FILES.filter((f) => compat.MIGRATIONS[f].kind === 'breaking');
  assert.ok(want.length > 0);
  assert.deepEqual(e.manifest.breaking_migrations, want);
  assert.deepEqual(build.breakingMigrations(), want);
  // The list rides in the manifest table inside the (signed) edition file.
  const raw = require('node:zlib').gunzipSync(fs.readFileSync(e.filePath));
  const tmp = path.join(BASE, `c7-peek-${++n}.sqlite`);
  fs.writeFileSync(tmp, raw);
  const peek = new DatabaseSync(tmp, { readOnly: true });
  assert.deepEqual(JSON.parse(peek.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json).breaking_migrations, want);
  peek.close();
  // Unchanged data never makes a new edition because of the list.
  const again = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: out('c7'), force: true, breakingMigrations: [...want, '099_x.sql'] });
  assert.equal(again.manifest.content_hash, e.manifest.content_hash);
  W.db.close();
});

test('C7 end to end: a writer one migration ahead is refused when its own list marks it breaking, applied when additive', async () => {
  const W = freshDb('c7-w');
  addAccount(W.db, 'acct-a'); addPost(W.db, 'acct-a', 'a1');
  const ahead = `${String(compat.NEWEST_KNOWN + 1).padStart(3, '0')}_next_migration.sql`;
  const mine = build.breakingMigrations();
  // The writer runs a newer app: its schema head and its registry know one more file.
  const breakingBuild = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: out('c7b'), force: true, writerHead: ahead, breakingMigrations: [...mine, ahead] });
  const R1 = freshDb('c7-r1');
  const r1 = await applyEdition(R1.db, breakingBuild.filePath, APPLY);
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'E_EDITION_COMPAT');
  assert.equal(r1.reason, 'reader_behind_breaking');
  assert.equal(r1.firstBreaking, ahead);
  assert.equal(R1.db.prepare('SELECT COUNT(*) n FROM posts').get().n, 0);

  const additiveBuild = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: out('c7a'), force: true, writerHead: ahead, breakingMigrations: mine });
  const R2 = freshDb('c7-r2');
  const r2 = await applyEdition(R2.db, additiveBuild.filePath, APPLY);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(R2.db.prepare("SELECT COUNT(*) n FROM posts WHERE external_post_id='a1'").get().n, 1);

  // A build from before C7 (no list at all) stays refused: unknown is breaking.
  const oldBuild = build.buildEdition({ sourceDbPath: W.file, partition: 'artist:acct-a', outDir: out('c7o'), force: true, writerHead: ahead, breakingMigrations: null });
  assert.equal(oldBuild.manifest.breaking_migrations, undefined);
  const r3 = await applyEdition(freshDb('c7-r3').db, oldBuild.filePath, APPLY);
  assert.equal(r3.code, 'E_EDITION_COMPAT');
  W.db.close(); R1.db.close(); R2.db.close();
});

test('server note: publisher object paths match 0011 edition_commit (<org>/org/<seq>.sae, <org>/<artist uuid>/<seq>.sae)', async () => {
  const sql11 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'platform-migrations', '0011_editions_fixes.sql'), 'utf8');
  assert.match(sql11, /v_prefix := p_org_id::text \|\| '\/' \|\| coalesce\(v_artist::text, 'org'\) \|\| '\/';/);
  assert.match(sql11, /IF p_object_path <> v_prefix \|\| p_seq::text \|\| '\.sae' THEN/);
  const sql10 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'platform-migrations', '0010_editions.sql'), 'utf8');
  assert.match(sql10, /artist_id := CASE WHEN parts\[2\] = 'org' THEN NULL ELSE parts\[2\]::uuid END;/, 'storage scope reads the org segment as the org partition');
  const pubSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'v2', 'sync', 'edition-publisher.js'), 'utf8');
  assert.match(pubSrc, /`\$\{ctx\.orgId\}\/\$\{isOrg \? 'org' : entry\.scopeId\}\/\$\{entry\.seq\}\.sae`/);

  // And end to end through the fake relay, which enforces the same rule.
  const k = generateDeviceKeys('W');
  const relay = createFakeEditionRelay({ devices: { 'install-w': { id: 'dev-w', publicKey: k.signPub, writer: true } } });
  const W = freshDb('paths');
  addAccount(W.db, 'acct-a'); addPost(W.db, 'acct-a', 'a1');
  const svc = createEditionSyncService({
    relay,
    getIdentity: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w' }),
    getSigningKey: async () => k.signPrivPkcs8,
    sourceDbPath: W.file,
    getDb: () => W.db,
    userDataDir: path.join(BASE, 'paths-ud'),
    getAccounts: () => ({ accounts: [{ id: 'acct-a', name: 'A', platforms: {} }] }),
    getSettings: () => ({}),
    applyOptions: APPLY,
    heartbeatMs: 24 * 60 * 60 * 1000,
    pollMs: 24 * 60 * 60 * 1000,
    quietMs: 10 * 60 * 1000,
    minIntervalMs: 0,
  });
  await svc.start();
  const r = await svc.publishNow();
  assert.equal(r.status, 'ok', JSON.stringify(r));
  const heads = await relay.rpc('edition_heads_since', { p_org_id: relay.orgId, p_since: null });
  const org = heads.find((h) => h.partition_key === 'org');
  const artist = heads.find((h) => h.partition_key !== 'org');
  assert.equal(org.object_path, `${relay.orgId}/org/${org.seq}.sae`);
  assert.equal(artist.object_path, `${relay.orgId}/${artist.artist_id}/${artist.seq}.sae`);
  assert.equal(artist.partition_key, `artist:${artist.artist_id}`);
  assert.ok(relay.objects.has(`editions/${org.object_path}`));
  await svc.stop();
  W.db.close();
});
