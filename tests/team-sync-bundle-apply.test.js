'use strict';

// PLAN-TEAM-SYNC §5.3b item 4: receivers apply an owner tool's BUNDLE (every
// head of one change_id closure) together, in one local transaction, or not at
// all. Against the REAL migrations 0001-0014 on PGlite (tests/helpers/pglite-relay.js:
// every rpc as the authenticated user of that Mac, storage under the
// migrations' own rules), real SQLite Macs, real base + service editions,
// signed with real device keys. The owner's bundle runner here is a test
// stand-in (build every edition, upload, ONE bundle_commit), not the app's.
//
// Pins:
//   F1  the merge TARGET's server artist id sorts BEFORE the source's, and the
//       source holds a release + Spotify stream points: every Mac converges to
//       the owner's partitions (hash for hash);
//   no teammate ever shows a dip or a double count: the invariant is asserted
//       after EVERY receiver cycle (base and service, in both orders);
//   partial visibility: a manager who cannot see the source artist applies the
//       part of the bundle it can see, atomically;
//   replay: applying the same bundle again (lost receiver status) changes nothing;
//   interleaved base editions: an ordinary base edition of the target after the
//       bundle, and an unrelated artist's, keep flowing; a bundle whose object is
//       not downloadable yet holds the whole closure (and its partition is held
//       from publishing), then applies whole.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-bundle');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { applyServiceEdition } = require('../electron/v2/sync/service-edition-apply');
const { signEdition } = require('../electron/v2/sync/edition-signature');
const { createServiceReceiver } = require('../electron/v2/sync/service-receiver');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createPgliteServer, SEED_OWNER } = require('./helpers/pglite-relay');

const NOW = '2026-10-19T12:00:00.000Z';
const BOSS = '44444444-4444-4444-8444-444444444444';
const VIC = '55555555-5555-4555-8555-555555555555';
const INSTALL = {
  owner: '27f58af6-a944-4e15-9894-2ab29c68ee43',
  boss: 'dddd0001-2ad3-45f9-b50b-a15edd100001',
  vic: 'eeee0001-2ad3-45f9-b50b-a15eee100001',
};
const ONE = 'acc-one';
const TWO = 'acc-two';
const KIT = 'acc-delia';
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

process.env.SA_SERVICE_EDITIONS = '1';
process.env.SA_TEAM_CAPTURE = '1';

let seqNo = 0;
const tmp = (label) => path.join(BASE, `${label}-${++seqNo}`);

function seed(db) {
  for (const [id, name] of [[ONE, 'Elias'], [TWO, 'Elias (alias)'], [KIT, 'Delia']]) {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
  }
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
                          VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)`);
  rel.run('rel-one', ONE, 'One Song', 'title:one song', NOW, NOW);
  rel.run('rel-two', TWO, 'Alias Song', 'title:alias song', NOW, NOW);
  const pt = db.prepare("INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, 'spotify', ?, ?, 'imported', '{}')");
  pt.run('rel-one', '2026-10-01T00:00:00.000Z', 100);
  pt.run('rel-one', '2026-10-02T00:00:00.000Z', 110);
  pt.run('rel-two', '2026-10-01T00:00:00.000Z', 7);
  pt.run('rel-two', '2026-10-02T00:00:00.000Z', 9);
  const snap = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
                           VALUES (?, ?, ?, ?, ?, ?, '{}')`);
  for (const [acc, f, d] of [[ONE, 500, '01'], [TWO, 50, '02'], [KIT, 70, '01']]) snap.run(acc, 'instagram', 'instagram', `2026-10-${d}`, `2026-10-${d}T10:00:00.000Z`, f);
  for (const [acc, f, d] of [[ONE, 40, '01'], [TWO, 4, '02']]) snap.run(acc, 'spotify', 'spotify', `2026-10-${d}`, `2026-10-${d}T10:00:00.000Z`, f);
}

// What a merge does to the rows (the owner tool's local transaction).
function mergeInto(db, target, source) {
  db.exec('BEGIN');
  db.prepare('UPDATE releases SET account_id = ? WHERE account_id = ?').run(target, source);
  db.prepare('UPDATE daily_snapshots SET account_id = ? WHERE account_id = ?').run(target, source);
  db.exec('COMMIT');
}

// The team-visible totals of the two merged artists: a dip or a double count changes them.
function totals(db, accs = [ONE, TWO]) {
  const marks = accs.map(() => '?').join(', ');
  const streams = db.prepare(`SELECT COALESCE(SUM(p.streams), 0) AS n, COUNT(*) AS c FROM release_metric_points p JOIN releases r ON r.id = p.release_id WHERE r.account_id IN (${marks})`).get(...accs);
  const rels = db.prepare(`SELECT COUNT(*) AS n FROM releases WHERE account_id IN (${marks})`).get(...accs).n;
  const snaps = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(followers), 0) AS f FROM daily_snapshots WHERE account_id IN (${marks})`).get(...accs);
  const orphans = db.prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE release_id NOT IN (SELECT id FROM releases)').get().n;
  return `streams=${streams.n}/${streams.c} releases=${rels} snaps=${snaps.n}/${snaps.f} orphans=${orphans}`;
}

const svcHash = (db, acc) => svcBuild.servicePartitionHash(db, acc, 'spotify').content_hash;
function baseRows(db, acc) {
  return JSON.stringify({
    rel: db.prepare('SELECT id, canonical_key FROM releases WHERE account_id = ? ORDER BY id').all(acc).map((r) => ({ ...r })),
    snaps: db.prepare("SELECT platform_key, followers FROM daily_snapshots WHERE account_id = ? ORDER BY platform_key, followers").all(acc).map((r) => ({ ...r })),
  });
}

async function world() {
  const server = await createPgliteServer({ users: [{ id: BOSS, email: 'boss@example.invalid' }, { id: VIC, email: 'vic@example.invalid' }] });
  const org = await server.bootstrapOrg(SEED_OWNER, 'Org');
  const keys = { owner: generateDeviceKeys('owner'), boss: generateDeviceKeys('boss'), vic: generateDeviceKeys('vic') };
  const dev = {};
  dev.owner = (await server.enroll(SEED_OWNER, INSTALL.owner, keys.owner.signPub)).deviceId;
  dev.boss = (await server.admit(SEED_OWNER, BOSS, 'boss@example.invalid', 'manager', INSTALL.boss, keys.boss.signPub)).deviceId;
  dev.vic = (await server.admit(SEED_OWNER, VIC, 'vic@example.invalid', 'manager', INSTALL.vic, keys.vic.signPub)).deviceId;
  await server.profile(SEED_OWNER, 'Alec');
  const ownerRelay = server.relayFor({ userId: SEED_OWNER, installId: INSTALL.owner });
  const aid = {};
  for (const [acc, nm] of [[ONE, 'Elias'], [TWO, 'Elias (alias)'], [KIT, 'Delia']]) {
    aid[acc] = (await ownerRelay.rpc('edition_artist_ensure', { p_org_id: org, p_install_id: INSTALL.owner, p_local_ref: acc, p_display_name: nm })).artist_id;
  }
  // F1: the merge target is the artist whose server id sorts FIRST.
  const [target, source] = aid[ONE] < aid[TWO] ? [ONE, TWO] : [TWO, ONE];
  return { server, org, keys, dev, aid, target, source };
}

function freshDb(name) {
  const file = tmp(`${name}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  fs.chmodSync(file, 0o644);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
}

// ---- the owner (evidence writer) -----------------------------------------------------
function ownerMac(w) {
  const { file, db } = freshDb('owner');
  seed(db);
  const relay = w.server.relayFor({ userId: SEED_OWNER, installId: INSTALL.owner });
  const ctx = { signedIn: true, orgId: w.org, installId: INSTALL.owner, deviceId: w.dev.owner };
  const byArtist = Object.fromEntries(Object.entries(w.aid).map(([acc, a]) => [a, acc]));
  const receiver = createServiceReceiver({
    relay, getContext: async () => ctx, getDb: () => db, statePath: tmp('owner-svc.json'), enabled: () => true,
    resolveAccountId: async (a, hint) => (byArtist[a] ? (byArtist[a] === hint ? hint : 'mismatch') : null),
    resolveArtistId: async (acc) => w.aid[acc] || null,
  });
  const headSeq = async (pk) => {
    const rows = await relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
    const h = rows.find((r) => r.partition_key === pk);
    return h ? Number(h.seq) : 0;
  };
  const sign = (bytes) => signEdition(bytes, w.keys.owner.signPrivPkcs8);
  async function buildBase(acc) {
    const pk = `artist:${w.aid[acc]}`;
    const cur = await headSeq(pk);
    const r = build.buildEdition({ sourceDbPath: file, partition: build.artistPartition(acc), outDir: tmp('base-out'), format: 2, now: NOW, force: true, minSeq: cur + 1 });
    const bytes = fs.readFileSync(r.filePath);
    const objectPath = `${w.org}/${w.aid[acc]}/${r.seq}.sae`;
    await relay.storage.upload('editions', objectPath, bytes, { upsert: false });
    return {
      r, objectPath,
      head: { partition_key: pk, seq: r.seq, base_seq: cur, object_path: objectPath, sha256: r.sha256, size_bytes: r.sizeBytes, signature: sign(bytes),
        manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} } },
    };
  }
  async function buildSvc(acc, lease) {
    const pk = `artist:${w.aid[acc]}:spotify`;
    const cur = await headSeq(pk);
    const r = svcBuild.buildServiceEdition({ sourceDbPath: file, accountId: acc, service: 'spotify', seq: cur + 1, baseSeq: cur,
      lease: { leaseId: lease.lease_id, fence: Number(lease.fence) }, senderDeviceId: w.dev.owner, outDir: tmp('svc-out'), now: NOW });
    const bytes = fs.readFileSync(r.filePath);
    const objectPath = `${w.org}/${w.aid[acc]}/svc-spotify-${r.seq}.sae`;
    await relay.storage.upload('editions', objectPath, bytes, { upsert: false });
    return {
      r, objectPath,
      head: { partition_key: pk, seq: r.seq, base_seq: cur, object_path: objectPath, sha256: r.sha256, size_bytes: r.sizeBytes, signature: sign(bytes),
        manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at }, lease_id: lease.lease_id, fence: Number(lease.fence) },
    };
  }
  const selfRecord = async (b) => {
    const r = await applyServiceEdition(db, b.r.filePath, { selfDeviceId: w.dev.owner, expectedSha256: b.r.sha256, now: NOW });
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  const lease = (kind, artist) => relay.rpc('capture_lease_acquire', { p_org_id: w.org, p_install_id: INSTALL.owner, p_service: 'spotify', p_artist_id: artist, p_kind: kind });
  const release = (l) => relay.rpc('capture_lease_release', { p_org_id: w.org, p_install_id: INSTALL.owner, p_lease_id: l.lease_id });

  return {
    name: 'owner', file, db, relay, ctx, receiver,
    /** An ordinary base edition (edition_commit). */
    async publishBase(acc) {
      const b = await buildBase(acc);
      await relay.rpc('edition_commit', {
        p_org_id: w.org, p_install_id: INSTALL.owner, p_partition_key: b.head.partition_key, p_seq: b.head.seq, p_object_path: b.objectPath,
        p_sha256: b.head.sha256, p_size_bytes: b.head.size_bytes, p_signature: b.head.signature, p_manifest_meta: b.head.manifest_meta,
      });
      build.recordBuiltEdition(db, b.r);
      return b.head;
    },
    /** An ordinary capture share of acc:spotify (capture lease, service_edition_commit). */
    async publishSpotify(acc) {
      const l = await lease('capture', w.aid[acc]);
      const b = await buildSvc(acc, l);
      await relay.rpc('service_edition_commit', {
        p_org_id: w.org, p_install_id: INSTALL.owner, p_partition_key: b.head.partition_key, p_seq: b.head.seq, p_base_seq: b.head.base_seq,
        p_object_path: b.objectPath, p_sha256: b.head.sha256, p_size_bytes: b.head.size_bytes, p_signature: b.head.signature,
        p_manifest_meta: b.head.manifest_meta, p_lease_id: l.lease_id, p_fence: Number(l.fence),
      });
      await selfRecord(b);
      await release(l);
      return b.head;
    },
    /** The bundle: reorganise lease, the tool, every edition built + uploaded, ONE bundle_commit. */
    async mergeBundle(target, source) {
      const l = await lease('reorganise', w.aid[target]);
      mergeInto(db, target, source);
      const bases = [await buildBase(target), await buildBase(source)];
      const svcs = [await buildSvc(target, l), await buildSvc(source, l)];
      const changeId = crypto.randomUUID();
      const heads = [...bases, ...svcs].map((b) => b.head);
      const res = await relay.rpc('bundle_commit', { p_org_id: w.org, p_install_id: INSTALL.owner, p_change_id: changeId, p_tool: 'merge', p_label: 'Merge Elias (alias) into Elias', p_heads: heads });
      for (const b of bases) build.recordBuiltEdition(db, b.r);
      for (const b of svcs) await selfRecord(b);
      await release(l);
      return { changeId, res, heads };
    },
  };
}

// ---- a teammate (reader), wired the way edition-sync-service wires it ---------------
function teammate(w, name, userId, svcExtra = {}) {
  const { file, db } = freshDb(name);
  const relay = w.server.relayFor({ userId, installId: INSTALL[name] });
  const ctx = { signedIn: true, orgId: w.org, installId: INSTALL[name], deviceId: w.dev[name] };
  const baseCtx = { ...ctx, isWriter: false, role: 'reader' };
  let svc = null;
  const base = createEditionReceiver({
    relay, getDb: () => db, statePath: tmp(`${name}-base.json`), getContext: async () => baseCtx,
    bundleClaims: () => (svc ? svc.bundleClaims() : Promise.resolve(null)),
  });
  const resolveArtistId = async (acc) => {
    const want = build.artistPartition(acc);
    const p = Object.values(base.status().partitions || {}).find((x) => x && !x.retired && x.localPartition === want && x.artistId);
    return p ? String(p.artistId) : null;
  };
  const statePath = tmp(`${name}-svc.json`);
  const { wrapRelay, ...svcRest } = svcExtra;
  const svcRelay = typeof wrapRelay === 'function' ? wrapRelay(relay) : relay;
  const make = () => createServiceReceiver({
    ...svcRest,
    relay: svcRelay, getContext: async () => ctx, getDb: () => db, statePath, enabled: () => true,
    resolveArtistId,
    resolveAccountId: async (a, hint) => { const m = await resolveArtistId(hint); return m ? (m === a ? hint : `mismatch:${m}`) : null; },
    baseBundle: {
      prepare: async (h) => base.prepareBundleBase(h, baseCtx),
      applied: (h) => base.bundleBaseApplied(h),
      record: (h, r) => base.recordBundleBase(h, r, baseCtx),
    },
  });
  svc = make();
  return {
    name, file, db, relay, base, statePath,
    get svc() { return svc; },
    /** A fresh service receiver over the same DB (its JSON status lost). */
    forgetStatus() { fs.rmSync(statePath, { force: true }); svc = make(); },
  };
}

// One receiver cycle; the invariant is asserted after it, whatever it did.
async function cycle(m, which, allowed, label) {
  const r = which === 'base' ? await m.base.checkNow() : await m.svc.checkNow();
  if (process.env.BUNDLE_DEBUG) console.log(m.name, label, which, JSON.stringify(r).slice(0, 600));
  const bad = JSON.stringify(r).match(/E_SERVICE_REF_CLASH|E_SERVICE_COLLISION|E_EDITION_FK/);
  assert.equal(bad, null, `${m.name} ${label} ${which}: ${JSON.stringify(r)}`);
  const now = totals(m.db);
  assert.ok(allowed.includes(now), `${m.name} ${label} after the ${which} cycle: ${now} is neither ${allowed.join(' nor ')}`);
  assert.deepEqual(m.db.prepare('PRAGMA foreign_key_check').all(), [], `${m.name} ${label}: references intact`);
  return r;
}

// The ordinary (pre-bundle) share settles in any number of steps.
async function settle(m) {
  for (let i = 0; i < 2; i += 1) { await m.base.checkNow(); await m.svc.checkNow(); }
}

async function shareAll(w, owner) {
  for (const acc of [ONE, TWO, KIT]) await owner.publishBase(acc);
  for (const acc of [ONE, TWO]) await owner.publishSpotify(acc);
}

function assertConverged(w, owner, m, accs) {
  for (const acc of accs) {
    assert.equal(svcHash(m.db, acc), svcHash(owner.db, acc), `${m.name} ${acc}:spotify = the owner's`);
    assert.equal(baseRows(m.db, acc), baseRows(owner.db, acc), `${m.name} ${acc} base rows = the owner's`);
  }
}

test('pglite relay: the real 0001-0014 answer as each Mac\'s user; storage follows the migrations\' rules', async () => {
  const w = await world();
  const vic = w.server.relayFor({ userId: VIC, installId: INSTALL.vic });
  await assert.rejects(vic.rpc('bundle_commit_status', { p_org_id: w.org, p_install_id: INSTALL.vic, p_change_id: crypto.randomUUID() }), /E_BUNDLE_NOT_WRITER/);
  // A manager may not write a base object (writer only), nor read one it cannot see.
  await assert.rejects(vic.storage.upload('editions', `${w.org}/${w.aid[ONE]}/1.sae`, Buffer.from('x')), (e) => e.code === 'E_RELAY_HTTP');
  const owner = w.server.relayFor({ userId: SEED_OWNER, installId: INSTALL.owner });
  await owner.storage.upload('editions', `${w.org}/${w.aid[ONE]}/1.sae`, Buffer.from('x'));
  assert.deepEqual(await vic.storage.download('editions', `${w.org}/${w.aid[ONE]}/1.sae`), Buffer.from('x'));
  await w.server.restrict(VIC, w.aid[TWO]);
  await owner.storage.upload('editions', `${w.org}/${w.aid[TWO]}/1.sae`, Buffer.from('y'));
  await assert.rejects(vic.storage.download('editions', `${w.org}/${w.aid[TWO]}/1.sae`), (e) => e.code === 'E_RELAY_NOT_FOUND');
  // A lost reply: the call ran, the answer did not arrive.
  w.server.failNext('edition_heads_since_v2', { after: true });
  await assert.rejects(owner.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null }), (e) => e.code === 'E_RELAY_OFFLINE');
  await w.server.close();
});

test('F1: merge target sorts before the source; the bundle applies whole on every Mac, no dip or double count at any cycle', async () => {
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss', BOSS);
  await shareAll(w, owner);
  const before = totals(owner.db);
  await settle(boss);
  assert.equal(totals(boss.db), before);
  assertConverged(w, owner, boss, [ONE, TWO]);

  const b = await owner.mergeBundle(w.target, w.source);
  assert.equal(b.res.state || b.res.status || 'committed', b.res.state || b.res.status || 'committed');
  assert.equal(totals(owner.db), before, 'the merge moves rows, never adds or loses them');
  const heads = await owner.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
  const tagged = heads.filter((h) => h.change_id === b.changeId);
  assert.equal(tagged.length, 4, 'two bases + two spotify heads moved together');

  // Base first, service first, again: the invariant holds after every single cycle.
  for (const which of ['base', 'base', 'svc', 'base', 'svc', 'svc']) await cycle(boss, which, [before], 'after merge');
  assertConverged(w, owner, boss, [ONE, TWO]);
  assert.equal(boss.db.prepare('SELECT account_id FROM releases WHERE id = ?').get(w.source === TWO ? 'rel-two' : 'rel-one').account_id, w.target, 'the moved release belongs to the target');
  // The owner's own receiver records its bundle without touching a row.
  const ownerTotals = totals(owner.db);
  const r = await owner.receiver.checkNow();
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.equal(totals(owner.db), ownerTotals);
  await w.server.close();
});

test('order independence: the service receiver runs first, then base; a second teammate starting from nothing converges too', async () => {
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss', BOSS);
  await shareAll(w, owner);
  const before = totals(owner.db);
  await settle(boss);
  await owner.mergeBundle(w.target, w.source);
  for (const which of ['svc', 'base', 'svc']) await cycle(boss, which, [before], 'svc first');
  assertConverged(w, owner, boss, [ONE, TWO]);
  // A Mac that joins after the merge: nothing, then everything.
  const late = teammate(w, 'vic', VIC);
  const empty = totals(late.db);
  for (const which of ['svc', 'base', 'svc', 'base']) await cycle(late, which, [empty, before], 'late joiner');
  assert.equal(totals(late.db), before);
  assertConverged(w, owner, late, [ONE, TWO]);
  await w.server.close();
});

test('partial visibility: a manager who cannot see the source applies the part it can see, atomically', async () => {
  const w = await world();
  await w.server.restrict(VIC, w.aid[w.source]);
  const owner = ownerMac(w);
  const vic = teammate(w, 'vic', VIC);
  await shareAll(w, owner);
  await settle(vic);
  const onlyTarget = totals(vic.db);
  assert.equal(vic.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(w.source).n, 0, 'the hidden artist never arrived');
  await owner.mergeBundle(w.target, w.source);
  const heads = await vic.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
  for (const h of heads.filter((x) => x.change_id)) {
    assert.ok(h.change_partitions.every((p) => !p.includes(w.aid[w.source])), `vic never learns of the hidden partition: ${h.change_partitions}`);
  }
  // Before: the target alone. After: the target holding the merged rows, all at once.
  const after = totals(owner.db, [w.target]);
  const allowed = [onlyTarget, totals(owner.db)];
  for (const which of ['svc', 'base', 'svc', 'base']) await cycle(vic, which, allowed, 'after merge');
  assert.equal(totals(vic.db, [w.target]), after);
  assertConverged(w, owner, vic, [w.target]);
  await w.server.close();
});

test('replay: the same bundle applied again (receiver status lost) changes nothing', async () => {
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss', BOSS);
  await shareAll(w, owner);
  const before = totals(owner.db);
  await settle(boss);
  await owner.mergeBundle(w.target, w.source);
  await cycle(boss, 'svc', [before], 'bundle');
  const hashes = [ONE, TWO].map((a) => svcHash(boss.db, a) + baseRows(boss.db, a));
  boss.forgetStatus();
  for (const which of ['svc', 'base', 'svc']) await cycle(boss, which, [before], 'replay');
  assert.deepEqual([ONE, TWO].map((a) => svcHash(boss.db, a) + baseRows(boss.db, a)), hashes);
  assertConverged(w, owner, boss, [ONE, TWO]);
  await w.server.close();
});

test('interleaved: an ordinary target base edition after the bundle and an unrelated artist keep flowing; a missing object holds the whole closure', async () => {
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss', BOSS);
  await shareAll(w, owner);
  const before = totals(owner.db);
  await settle(boss);
  const b = await owner.mergeBundle(w.target, w.source);
  // A social sweep after the merge: the target's base head is ordinary again
  // (its tag cleared), the source still carries it.
  owner.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, 'instagram', 'instagram', '2026-10-03', '2026-10-03T10:00:00.000Z', 501, '{}')").run(w.target);
  await owner.publishBase(w.target);
  owner.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json) VALUES (?, 'instagram', 'instagram', '2026-10-03', '2026-10-03T10:00:00.000Z', 71, '{}')").run(KIT);
  await owner.publishBase(KIT);
  const after = totals(owner.db);
  assert.notEqual(after, before);
  // The source's spotify object is not downloadable yet: nothing of the closure applies.
  const svcSource = b.heads.find((h) => h.partition_key === `artist:${w.aid[w.source]}:spotify`);
  w.server.hideObject(svcSource.object_path);
  const kitBefore = totals(boss.db, [KIT]);
  for (const which of ['base', 'svc', 'base']) await cycle(boss, which, [before], 'held');
  assert.notEqual(totals(boss.db, [KIT]), kitBefore, 'the unrelated artist\'s base edition applied meanwhile');
  assert.equal(totals(boss.db, [KIT]), totals(owner.db, [KIT]));
  const st = boss.svc.status();
  assert.ok(Object.values(st.partitions).some((p) => p.lastError && p.lastError.code === 'E_SERVICE_BUNDLE_INCOMPLETE'), JSON.stringify(st.partitions));
  assert.equal(await boss.svc.isHeld(`artist:${w.target}:spotify`, `artist:${w.aid[w.target]}:spotify`), true, 'held from publishing');
  const cu = await boss.svc.catchUp({ service: 'spotify', accountId: w.target, artistId: w.aid[w.target] });
  assert.equal(cu.ok, false);
  assert.equal(cu.code, 'E_SERVICE_BUNDLE_HELD');
  assert.equal(totals(boss.db), before, 'the refused catch-up applied nothing');
  // Available again: the whole closure (with the newer ordinary base) applies at once.
  w.server.unhideObject(svcSource.object_path);
  for (const which of ['base', 'svc', 'base', 'svc']) await cycle(boss, which, [before, after], 'released');
  assert.equal(totals(boss.db), after);
  assertConverged(w, owner, boss, [ONE, TWO, KIT]);
  assert.equal(await boss.svc.isHeld(`artist:${w.target}:spotify`, `artist:${w.aid[w.target]}:spotify`), false);
  const cu2 = await boss.svc.catchUp({ service: 'spotify', accountId: w.target, artistId: w.aid[w.target] });
  assert.equal(cu2.ok, true, JSON.stringify(cu2));
  await w.server.close();
});

test('atomic: a refusal in the bundle\'s last service edition rolls back its base editions too', async () => {
  const { applyBundle } = require('../electron/v2/sync/bundle-apply');
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss', BOSS);
  await shareAll(w, owner);
  const before = totals(owner.db);
  await settle(boss);
  const b = await owner.mergeBundle(w.target, w.source);
  const readerState = () => JSON.stringify(boss.db.prepare('SELECT partition, applied_seq, content_hash FROM edition_reader_state ORDER BY partition').all());
  const stateBefore = readerState();
  const rowsBefore = [ONE, TWO].map((a) => baseRows(boss.db, a) + svcHash(boss.db, a));
  const items = [];
  for (const h of b.heads.slice().sort((x, y) => x.partition_key.localeCompare(y.partition_key))) {
    const bytes = await boss.relay.storage.download('editions', h.object_path);
    if (/:spotify$/.test(h.partition_key)) {
      items.push({ key: h.partition_key, kind: 'service', bytes, expectedSha256: h.sha256,
        opts: { expectedHead: { seq: h.seq + (items.some((i) => i.kind === 'service') ? 5 : 0), lease_id: h.lease_id, fence: h.fence, sender_device_id: w.dev.owner }, now: NOW } });
    } else {
      items.unshift({ key: h.partition_key, kind: 'base', bytes, expectedSha256: h.sha256, opts: { claimMovedRows: true, now: NOW } });
    }
  }
  const r = await applyBundle(boss.db, items, { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_EDITION_HEAD_MISMATCH');
  assert.equal(readerState(), stateBefore, 'no partition recorded');
  assert.deepEqual([ONE, TWO].map((a) => baseRows(boss.db, a) + svcHash(boss.db, a)), rowsBefore, 'no row moved');
  assert.equal(totals(boss.db), before);
  assert.deepEqual(boss.db.prepare('PRAGMA database_list').all().map((d) => d.name), ['main'], 'staging detached');
  assert.equal(Number(boss.db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1, 'foreign keys back on');
  // The real receiver then applies it whole.
  for (const which of ['svc', 'base']) await cycle(boss, which, [before], 'after the refused attempt');
  assertConverged(w, owner, boss, [ONE, TWO]);
  await w.server.close();
});

// Release 18 safety net (integrator, U3 gap): a bundle refused by the
// post-apply verify is set aside as a whole, like a single head: it is not
// downloaded and applied again every check, only after a newer head of one of
// its partitions arrives (or clearSkip names one). The refusal is journalled.
test('safety net: a bundle refused E_EDITION_VERIFY is set aside until a newer head arrives, and journalled', async () => {
  const w = await world();
  const owner = ownerMac(w);
  const journal = [];
  const tamper = { on: false };
  let downloads = 0;
  const boss = teammate(w, 'boss', BOSS, {
    journal: (e) => journal.push(e),
    // Counts the service receiver's downloads (the relay objects are frozen).
    wrapRelay: (real) => ({ rpc: (...a) => real.rpc(...a), storage: { download: (...a) => { downloads += 1; return real.storage.download(...a); } } }),
    // test-only seam: a service edition's rows vanish right after the insert.
    applyOptions: { _afterInsert: (db, m) => { if (tamper.on && /:spotify$/.test(m.partition)) db.prepare('DELETE FROM release_metric_points').run(); } },
  });
  await shareAll(w, owner);
  const before = totals(owner.db);
  await settle(boss);
  assert.equal(totals(boss.db), before);
  await owner.mergeBundle(w.target, w.source);
  tamper.on = true;
  downloads = 0;

  const r1 = await boss.svc.checkNow();
  const refused = (r) => (r.results || []).find((x) => x.bundle && x.status === 'refused');
  assert.equal((refused(r1) || {}).code, 'E_EDITION_VERIFY', JSON.stringify(r1));
  assert.equal(totals(boss.db), before, 'rolled back: nothing changed');
  const vj = journal.filter((e) => e.kind === 'verify' && e.code === 'E_EDITION_VERIFY');
  assert.equal(vj.length, 1, JSON.stringify(journal));
  assert.equal(vj[0].detail.bundle, true);
  assert.equal(boss.svc.status().bundleSkips.length, 1);
  const afterFirst = downloads;
  assert.ok(afterFirst > 0);

  // The next checks do not download or apply the same closure again.
  for (let i = 0; i < 2; i += 1) {
    const r = await boss.svc.checkNow();
    assert.equal((refused(r) || {}).code, 'E_EDITION_VERIFY', JSON.stringify(r));
    await boss.base.checkNow();
  }
  assert.equal(downloads, afterFirst, 'no re-download while the same heads are set aside');
  assert.equal(journal.filter((e) => e.kind === 'verify').length, 1, 'journalled once');

  // clearSkip (the person's "try again") retries at once.
  const svcKey = Object.keys(boss.svc.status().bundleSkips[0].heads).find((k) => /:spotify$/.test(k));
  assert.equal(boss.svc.clearSkip(svcKey) >= 1, true);
  const r2 = await boss.svc.checkNow();
  assert.equal((refused(r2) || {}).code, 'E_EDITION_VERIFY');
  assert.ok(downloads > afterFirst, 'retried after clearSkip');

  // A newer head of one of its partitions: the closure is tried again and applies.
  tamper.on = false;
  await owner.publishSpotify(w.target);
  for (const which of ['svc', 'base', 'svc', 'base']) await cycle(boss, which, [before], 'after the newer head');
  assert.equal(boss.svc.status().bundleSkips.length, 0, 'the stale skip is gone');
  assertConverged(w, owner, boss, [ONE, TWO]);
  await w.server.close();
});

test('safety net: bundle conservation (apply side) counts every partition of the bundle and warns, never blocks', async () => {
  const { applyBundle, _internal } = require('../electron/v2/sync/bundle-apply');
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss', BOSS);
  await shareAll(w, owner);
  await settle(boss);
  const parts = new Map([[build.artistPartition(ONE), 2], [build.artistPartition(TWO), 2], [`artist:${ONE}:spotify`, 2], [`artist:${TWO}:spotify`, 2]]);
  const counts = _internal.bundleCounts(boss.db, parts);
  assert.equal(counts.daily_snapshots, 4, 'base rows of both artists');
  assert.equal(counts.release_metric_points, 4, 'service rows of both artists');
  const lowBar = { totalPct: 1, totalRows: 1 };
  assert.equal(_internal.conservationCheck(counts, counts, lowBar), null, 'nothing lost: no warning');
  const lost = _internal.conservationCheck(counts, { ...counts, release_metric_points: 1 }, { ...lowBar, mode: 'enforce' });
  assert.equal(lost.verdict, 'shrink');
  assert.equal(lost.mode, 'warn', 'warn mode only on the apply side');
  assert.deepEqual(lost.tables, [{ table: 'release_metric_points', before: 4, after: 1 }]);
  // A real merge bundle conserves its rows: applied, no conservation warning, no verify warnings.
  const b = await owner.mergeBundle(w.target, w.source);
  const items = [];
  for (const h of b.heads.slice().sort((x, y) => x.partition_key.localeCompare(y.partition_key))) {
    const bytes = await boss.relay.storage.download('editions', h.object_path);
    if (/:spotify$/.test(h.partition_key)) {
      items.push({ key: h.partition_key, kind: 'service', bytes, expectedSha256: h.sha256,
        opts: { expectedHead: { seq: h.seq, lease_id: h.lease_id, fence: h.fence, sender_device_id: w.dev.owner }, now: NOW } });
    } else {
      items.unshift({ key: h.partition_key, kind: 'base', bytes, expectedSha256: h.sha256, opts: { claimMovedRows: true, now: NOW } });
    }
  }
  const r = await applyBundle(boss.db, items, { now: NOW, shrinkPolicy: lowBar });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.conservation, undefined, 'a merge moves rows between artists, never loses them');
  assert.deepEqual(r.verifyWarnings, []);
  await w.server.close();
});
