'use strict';

// 1.8.3: the recurring "Use the team's data" hold on the Manager Mac.
//
// The Manager receives the BASE partition of an artist from the writer but
// captures streaming services itself. A streaming capture writes the base
// `releases` table (write-models/releases.js upsertRelease rewrites title,
// release_type, release_date, payload_json and updated_at; it inserts releases
// it has not seen; addReleaseAdamIds merges payload.adamIds). The writer never
// gets those column values back, so the Manager's v1 hold hash differed from
// every base edition it applied, and the commit-time check (edition-sync-service
// perArtistHold) put it on a demotion hold after every writer sweep.
//
// Pinned through the REAL EditionSyncService and the fake relay, plus the hash
// itself (edition-build hold v2). No network, no Electron, temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('sync-hold-service-releases');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const build = require('../electron/v2/sync/edition-build');

const NOW = '2026-10-01T00:00:00Z';
const ENVS = ['SA_SERVICE_EDITIONS', 'SA_TEAM_CAPTURE'];
const P = 'artist:acct-x';
let n = 0;
function freshDb(tag) {
  n += 1;
  const file = path.join(BASE, `${tag}-${n}.db`);
  bootstrap(file);
  closeDatabase();
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  return { file, db };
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
    applyOptions: { applyRoster: false, applySettings: false },
    heartbeatMs: 864e5, pollMs: 864e5, quietMs: 6e5, minIntervalMs: 0,
  });
}
function addPost(db, acct, ext) {
  db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
}
function addRelease(db, acct, id, title, payload = {}) {
  db.prepare('INSERT INTO releases (id,account_id,title,release_type,release_date,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, acct, title, 'single', '2026-09-01', `title:${title.toLowerCase()}`, JSON.stringify(payload), NOW, NOW);
}
function addPoint(db, acct, releaseId, platform, day, streams) {
  db.prepare('INSERT INTO release_metric_points (release_id,account_id,platform_key,captured_at,streams,payload_json) VALUES (?,?,?,?,?,?)')
    .run(releaseId, acct, platform, `${day}T00:00:00Z`, streams, '{}');
}
// What one streaming capture does to the base releases table (sync-import
// commitSyncImport -> upsertRelease + addReleaseAdamIds), plus its own
// service-owned rows: an existing release rewritten, a new one inserted.
function streamingCapture(db, acct, at) {
  const row = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get('rel-1');
  const payload = { ...JSON.parse(row.payload_json), source: 'extension', isrc: 'US1234567890', spotifyTrackId: 'trk1', adamIds: ['111'] };
  db.prepare('UPDATE releases SET title = ?, release_type = ?, release_date = ?, payload_json = ?, updated_at = ? WHERE id = ?')
    .run('SONG ONE', 'track', '2026-08-29', JSON.stringify(payload), at, 'rel-1');
  addPoint(db, acct, 'rel-1', 'spotify', at.slice(0, 10), 500);
  db.prepare('INSERT INTO releases (id,account_id,title,release_type,release_date,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(`rel-new-${at}`, acct, `New ${at}`, null, null, `title:new ${at}`, JSON.stringify({ source: 'extension' }), at, at);
  addPoint(db, acct, `rel-new-${at}`, 'spotify', at.slice(0, 10), 7);
}
const one = (db, sql, ...a) => db.prepare(sql).get(...a);

function team(tag) {
  const kW = generateDeviceKeys('W');
  const kM = generateDeviceKeys('M');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true },
    'install-M': { id: 'dev-M', publicKey: kM.signPub, writer: false },
  } });
  const W = freshDb(`${tag}-w`);
  const M = freshDb(`${tag}-m`);
  W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  addPost(W.db, 'acct-x', 'p1');
  addRelease(W.db, 'acct-x', 'rel-1', 'Song One', { artworkUrl: 'https://example.invalid/a.jpg' });
  addPoint(W.db, 'acct-x', 'rel-1', 'youtube', '2026-09-20', 40); // a base row points at it
  const sW = service(relay, { install: 'install-W', keys: kW, ...W, ud: `${tag}-W` });
  const sM = service(relay, { install: 'install-M', keys: kM, ...M, ud: `${tag}-M` });
  // restartM: a fresh service on the Manager's files (an app update relaunches it).
  const restartM = () => service(relay, { install: 'install-M', keys: kM, ...M, ud: `${tag}-M` });
  return { relay, W, M, sW, sM, restartM, udM: path.join(BASE, `${tag}-M`) };
}

// Both team flags '1': this Mac builds and reads format-2 base editions (team-flags baseEditionFormat).
async function withFormat2(fn) {
  const saved = ENVS.map((k) => process.env[k]);
  for (const k of ENVS) process.env[k] = '1';
  try { return await fn(); } finally { ENVS.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }); }
}

test('Manager: streaming captures that rewrite base releases do not hold the next base edition (two sweeps)', async () => withFormat2(async () => {
  const t = team('sweep');
  try {
    await t.sW.start(); await t.sM.start();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    const c1 = await t.sM.checkNow();
    assert.equal(c1.status, 'ok', JSON.stringify(c1));
    assert.equal(one(t.M.db, 'SELECT COUNT(*) n FROM posts').n, 1);
    for (const [i, at] of [[2, '2026-10-02T09:00:00Z'], [3, '2026-10-03T09:00:00Z']]) {
      streamingCapture(t.M.db, 'acct-x', at);
      addPost(t.W.db, 'acct-x', `p${i}`); // the writer's sweep
      t.sW.notifyDataChanged();
      assert.equal((await t.sW.publishNow()).status, 'ok');
      const c = await t.sM.checkNow();
      const x = (c.results || []).find((r) => r.localPartition === P);
      assert.ok(x && x.status === 'applied', `sweep ${i}: ${JSON.stringify(c.results || c)}`);
      assert.equal(t.sM.status().demotionHold, null, `sweep ${i}: no demotion hold`);
      assert.equal(one(t.M.db, 'SELECT COUNT(*) n FROM posts').n, i, `sweep ${i}: the writer's posts arrived`);
      // The capture's own release (only service rows point at it) survives the base apply.
      assert.equal(one(t.M.db, 'SELECT COUNT(*) n FROM releases WHERE id = ?', `rel-new-${at}`).n, 1);
    }
    const dir = path.join(t.udM, 'editions', 'demotion-backups');
    assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'no backup taken');
  } finally {
    await t.sW.stop(); await t.sM.stop();
    t.W.db.close(); t.M.db.close();
  }
}));

test('Manager: a genuine local change to base data is still held', async () => withFormat2(async () => {
  for (const [label, edit] of [
    ['a post only this Mac has', (db) => addPost(db, 'acct-x', 'manager-only')],
    // Desktop's own upload (write-models/releases setReleaseArtwork) stores a data: URL.
    ['a release cover changed by hand', (db) => {
      const p = JSON.parse(one(db, 'SELECT payload_json FROM releases WHERE id = ?', 'rel-1').payload_json);
      db.prepare('UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...p, artworkUrl: 'data:image/png;base64,AAAA' }), '2026-10-02T10:00:00Z', 'rel-1');
    }],
    ['a cover marked as set by hand', (db) => {
      const p = JSON.parse(one(db, 'SELECT payload_json FROM releases WHERE id = ?', 'rel-1').payload_json);
      db.prepare('UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...p, artworkUrl: 'https://example.invalid/mine.jpg', artworkSource: 'manual' }), '2026-10-02T10:00:00Z', 'rel-1');
    }],
    ['a release only base rows point at, added here', (db) => { addRelease(db, 'acct-x', 'rel-local', 'Local Only'); addPoint(db, 'acct-x', 'rel-local', 'youtube', '2026-10-01', 3); }],
  ]) {
    const t = team(`held-${label.length}`);
    try {
      await t.sW.start(); await t.sM.start();
      assert.equal((await t.sW.publishNow()).status, 'ok');
      assert.equal((await t.sM.checkNow()).status, 'ok');
      streamingCapture(t.M.db, 'acct-x', '2026-10-02T09:00:00Z');
      edit(t.M.db);
      addPost(t.W.db, 'acct-x', 'p2');
      t.sW.notifyDataChanged();
      assert.equal((await t.sW.publishNow()).status, 'ok');
      const c = await t.sM.checkNow();
      const x = (c.results || []).find((r) => r.localPartition === P);
      assert.ok(!x || x.status !== 'applied', `${label}: ${JSON.stringify(c.results || c)}`);
      assert.notEqual(t.sM.status().demotionHold, null, `${label}: held`);
    } finally {
      await t.sW.stop(); await t.sM.stop();
      t.W.db.close(); t.M.db.close();
    }
  }
}));

test('hold v2: only a format-2 base partition changes; v1 is kept beside it; holdMatches reads both', () => {
  const { file, db } = freshDb('hash');
  try {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
    addPost(db, 'acct-x', 'p1');
    addRelease(db, 'acct-x', 'rel-1', 'Song One');
    addPoint(db, 'acct-x', 'rel-1', 'youtube', '2026-09-20', 40);
    const f2 = () => build.partitionContentHash({ sourceDbPath: file, partition: P, format: 2 });
    const f1 = () => build.partitionContentHash({ sourceDbPath: file, partition: P, format: 1 });
    const a2 = f2();
    const a1 = f1();
    assert.ok(a2.hold_hash.startsWith(build.HOLD_V3_PREFIX), 'format 2 base: tagged (1.9: the v3 tag)');
    assert.ok(/^[0-9a-f]{64}$/.test(a2.hold_hash_v1), 'and the v1 hash beside it');
    assert.equal(a1.hold_hash, a1.hold_hash_v1, 'format 1: v1 only, unchanged');
    assert.ok(/^[0-9a-f]{64}$/.test(a1.hold_hash));
    const org = build.partitionContentHash({ sourceDbPath: file, partition: 'org', format: 2 });
    assert.equal(org.hold_hash, org.hold_hash_v1, 'org: v1 only');

    streamingCapture(db, 'acct-x', '2026-10-02T09:00:00Z');
    const b2 = f2();
    assert.equal(b2.hold_hash, a2.hold_hash, 'the capture footprint leaves the v2 hold hash as it was');
    assert.notEqual(b2.hold_hash_v1, a2.hold_hash_v1, 'v1 still sees it (the bug)');
    assert.notEqual(b2.content_hash, a2.content_hash, 'the content hash is untouched by the fix: it still sees the rows');
    // The upgrade: a v1 baseline matches the local rows' v1 hash, a v2 baseline the v2 hash.
    assert.equal(build.holdMatches(b2, a2.hold_hash), true);
    assert.equal(build.holdMatches(a2, a2.hold_hash_v1), true, 'a pre-1.8.3 baseline of the same rows matches');
    assert.equal(build.holdMatches(b2, a2.hold_hash_v1), false, 'a v1 baseline is never more permissive than before');
    assert.equal(build.holdMatches(b2, null), false);
    assert.equal(build.holdMatches(b2, `${build.HOLD_V2_PREFIX}${a2.hold_hash_v1}`), false, 'a v2 tag is never compared with v1');

    db.prepare("UPDATE posts SET canonical_key = 'edited' WHERE external_post_id = 'p1'").run();
    assert.notEqual(f2().hold_hash, a2.hold_hash, 'a post edit changes it');
  } finally { db.close(); }
});

test('hold v2: buildEdition returns the same hold hash as partitionContentHash (parity)', () => {
  const { file, db } = freshDb('parity');
  try {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
    addRelease(db, 'acct-x', 'rel-1', 'Song One');
    streamingCapture(db, 'acct-x', '2026-10-02T09:00:00Z');
    const h = build.partitionContentHash({ sourceDbPath: file, partition: P, format: 2 });
    const r = build.buildEdition({ sourceDbPath: file, partition: P, outDir: path.join(BASE, 'parity-out'), format: 2, force: true, now: NOW });
    assert.equal(r.holdHash, h.hold_hash);
    assert.equal(r.holdHashV1, h.hold_hash_v1);
    assert.equal(r.manifest.content_hash, h.content_hash);
  } finally { db.close(); }
});

// Integrator follow-up 1: a Mac upgraded from before 1.8.3 has only v1
// (untagged) hold baselines stored: the hold hash edition-apply kept in
// edition_reader_state.as_of_json (__hold) and editions/hold-baselines.json.
// Its local rows now hash as v2 (tagged), so every baseline is compared
// version-aware (build.holdMatches): the upgrade itself raises no hold, and the
// next apply stores a v2 baseline.
test('upgrade: pre-1.8.3 untagged hold baselines do not raise a hold on the first sweep after the upgrade', async () => withFormat2(async () => {
  const t = team('upgrade');
  try {
    await t.sW.start(); await t.sM.start();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    assert.equal((await t.sM.checkNow()).status, 'ok');
    // Rewrite this Mac's stored baselines as an app before 1.8.3 left them (v1).
    const h = build.partitionContentHash({ sourceDbPath: t.M.file, partition: P, format: 2 });
    assert.ok(h.hold_hash.startsWith(build.HOLD_V3_PREFIX));
    const row = one(t.M.db, 'SELECT as_of_json FROM edition_reader_state WHERE partition = ?', P);
    const asOf = JSON.parse(row.as_of_json);
    assert.equal(asOf.__hold, h.hold_hash, 'the apply stored the v2 hold');
    asOf.__hold = h.hold_hash_v1;
    t.M.db.prepare('UPDATE edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(asOf), P);
    const basePath = path.join(t.udM, 'editions', 'hold-baselines.json');
    const doc = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')) : {};
    doc[P] = { received: h.hold_hash_v1, at: NOW };
    fs.writeFileSync(basePath, JSON.stringify(doc));
    addPost(t.W.db, 'acct-x', 'p2');
    t.sW.notifyDataChanged();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    const c = await t.sM.checkNow();
    const x = (c.results || []).find((r) => r.localPartition === P);
    assert.ok(x && x.status === 'applied', JSON.stringify(c.results || c));
    assert.equal(t.sM.status().demotionHold, null, 'no hold from a v1 baseline');
    assert.equal(one(t.M.db, 'SELECT COUNT(*) n FROM posts').n, 2);
    const after = JSON.parse(one(t.M.db, 'SELECT as_of_json FROM edition_reader_state WHERE partition = ?', P).as_of_json);
    assert.ok(after.__hold.startsWith(build.HOLD_V3_PREFIX), 'the next apply stores a tagged (1.9: v3) baseline');
    // Then a streaming capture and a writer sweep: no hold (v2 from here on).
    streamingCapture(t.M.db, 'acct-x', '2026-10-04T09:00:00Z');
    addPost(t.W.db, 'acct-x', 'p3');
    t.sW.notifyDataChanged();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    await t.sM.checkNow();
    assert.equal(t.sM.status().demotionHold, null, 'no hold after a capture');
    assert.equal(one(t.M.db, 'SELECT COUNT(*) n FROM posts').n, 3);
  } finally {
    await t.sW.stop(); await t.sM.stop();
    t.W.db.close(); t.M.db.close();
  }
}));

// The stored-hold compares edition-apply makes itself (no content-hash
// fallback there): an exact team copy (teamCopies.isExact, the move-claim
// rule) and the post-apply verify (U3 check b) read a v1 baseline too.
test('upgrade: edition-apply reads a v1 stored hold and a v1 fingerprint version-aware', () => {
  const apply = require('../electron/v2/sync/edition-apply');
  const { db } = freshDb('apply-v1');
  try {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
    addPost(db, 'acct-x', 'p1');
    addRelease(db, 'acct-x', 'rel-1', 'Song One');
    addPoint(db, 'acct-x', 'rel-1', 'youtube', '2026-09-20', 40);
    const h = build.partitionContentHash({ db, schema: 'main', partition: P, format: 2 });
    assert.ok(h.hold_hash.startsWith(build.HOLD_V3_PREFIX));
    const put = (hold) => db.prepare(`INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, as_of_json, content_hash, row_count)
      VALUES (?, 1, ?, 'w', ?, 'c', 1) ON CONFLICT(partition) DO UPDATE SET as_of_json = excluded.as_of_json`)
      .run(P, NOW, JSON.stringify({ __hold: hold, __format: 2, __built_at: NOW }));
    const other = `${build.HOLD_V2_PREFIX}${'0'.repeat(64)}`;
    put(h.hold_hash_v1);
    assert.equal(apply._internal.teamCopies(db).isExact(P), true, 'a v1 stored hold proves the copy exact');
    put(h.hold_hash);
    assert.equal(apply._internal.teamCopies(db).isExact(P), true, 'a v2 stored hold too');
    put(other);
    assert.equal(apply._internal.teamCopies(db).isExact(P), false, 'a different hold is not');
    const manifest = (hold) => ({ partition: P, format: 2, tables: {}, fingerprint: { v: 1, hold_hash: hold, tables: {} } });
    const modes = { containment: 'off', hold: 'enforce' };
    assert.doesNotThrow(() => apply._internal.verifyApplied(db, manifest(h.hold_hash_v1), [], { isOrg: false, clean: true, holdResult: h, modes }));
    assert.doesNotThrow(() => apply._internal.verifyApplied(db, manifest(h.hold_hash), [], { isOrg: false, clean: true, holdResult: h, modes }));
    assert.throws(() => apply._internal.verifyApplied(db, manifest(other), [], { isOrg: false, clean: true, holdResult: h, modes }), (e) => e.code === 'E_EDITION_VERIFY');
    // The verify's own read (no hash given) is version-aware as well.
    assert.doesNotThrow(() => apply._internal.verifyApplied(db, manifest(h.hold_hash_v1), [], { isOrg: false, clean: true, modes }));
  } finally { db.close(); }
});

// Verifier D2 (1.8.5): an Apple capture on the Manager stores the release's
// artwork (capture-extras -> covers/auto-cover applyCaptureArtwork) in the base
// release payload. The writer never gets it back, so it must not hold the next
// base edition; a cover set by hand on top of it still does.
test('Manager: Apple capture artwork on a base release does not hold the next base edition (two sweeps)', async () => withFormat2(async () => {
  const t = team('artwork');
  const { applyCaptureArtwork } = require('../electron/covers/auto-cover');
  try {
    await t.sW.start(); await t.sM.start();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    assert.equal((await t.sM.checkNow()).status, 'ok');
    for (const [i, at] of [[2, '2026-10-02T09:00:00Z'], [3, '2026-10-03T09:00:00Z']]) {
      streamingCapture(t.M.db, 'acct-x', at);
      const r = applyCaptureArtwork({ accountId: 'acct-x', releaseId: 'rel-1', artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg', match: { title: 'Song One' }, db: t.M.db });
      assert.equal(r && r.applied, true, `sweep ${i}: the capture cover was stored`);
      addPost(t.W.db, 'acct-x', `p${i}`);
      t.sW.notifyDataChanged();
      assert.equal((await t.sW.publishNow()).status, 'ok');
      const c = await t.sM.checkNow();
      const x = (c.results || []).find((r2) => r2.localPartition === P);
      assert.ok(x && x.status === 'applied', `sweep ${i}: ${JSON.stringify(c.results || c)}`);
      assert.equal(t.sM.status().demotionHold, null, `sweep ${i}: no demotion hold`);
    }
  } finally {
    await t.sW.stop(); await t.sM.stop();
    t.W.db.close(); t.M.db.close();
  }
}));

test('hold v2: an automatic cover is left out, a cover set by hand is not', () => {
  const { file, db } = freshDb('cover-hash');
  try {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
    addRelease(db, 'acct-x', 'rel-1', 'Song One', { artworkUrl: 'https://example.invalid/a.jpg', artworkSource: 'lookup', artworkSuggestion: { url: 'https://example.invalid/s.jpg' }, odesli: { x: 1 } });
    addPoint(db, 'acct-x', 'rel-1', 'youtube', '2026-09-20', 40);
    const h = () => build.partitionContentHash({ sourceDbPath: file, partition: P, format: 2 });
    const setPayload = (p) => db.prepare('UPDATE releases SET payload_json = ? WHERE id = ?').run(JSON.stringify(p), 'rel-1');
    const a = h();
    // The capture: url, source, time, match set; suggestion and rejection cleared.
    setPayload({ artworkUrl: 'https://is1-ssl.mzstatic.com/x.jpg', artworkSource: 'capture', artworkAt: NOW, artworkMatch: { title: 'Song One' }, odesli: { x: 1 } });
    const b = h();
    assert.equal(b.hold_hash, a.hold_hash, 'a capture cover leaves the v2 hold hash as it was');
    assert.notEqual(b.hold_hash_v1, a.hold_hash_v1, 'v1 sees it');
    setPayload({ artworkUrl: 'https://is1-ssl.mzstatic.com/x.jpg', artworkSource: 'capture', artworkAt: NOW, odesli: { x: 2 } });
    assert.notEqual(h().hold_hash, a.hold_hash, 'any other payload key is still held');
    setPayload({ artworkUrl: 'data:image/png;base64,AAAA', artworkSource: 'capture', artworkAt: NOW, odesli: { x: 1 } });
    assert.notEqual(h().hold_hash, a.hold_hash, 'a hand upload (data: URL) over it is held');
    setPayload({ artworkUrl: 'https://example.invalid/m.jpg', artworkSource: 'manual', odesli: { x: 1 } });
    assert.notEqual(h().hold_hash, a.hold_hash, "a cover with the chain's manual source is held");
  } finally { db.close(); }
});

// Verifier D1 (1.8.5): the version-aware compare alone still held once when a
// streaming capture ran AFTER the upgrade but before the first new apply (the
// capture changes the v1 hash the stored v1 baseline is compared with). At
// start, every stored v1 baseline that still equals this Mac's rows is
// re-stored as their v2 hash, in every store.
function toV1Baselines(t, v1) {
  const row = one(t.M.db, 'SELECT as_of_json FROM edition_reader_state WHERE partition = ?', P);
  const asOf = JSON.parse(row.as_of_json);
  asOf.__hold = v1;
  t.M.db.prepare('UPDATE edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(asOf), P);
  const dir = path.join(t.udM, 'editions');
  const write = (f, doc) => fs.writeFileSync(path.join(dir, f), JSON.stringify(doc));
  write('hold-baselines.json', { [P]: { received: v1, at: NOW } });
  write('published-collection.json', { [P]: [{ content_hash: 'c-old', collection: null, hold: v1 }] });
  write('demotion.json', { released: { backupPath: null, at: NOW, partitions: [P], holdHashes: { [P]: v1 } } });
}
function storedHolds(t) {
  const dir = path.join(t.udM, 'editions');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  return [
    JSON.parse(one(t.M.db, 'SELECT as_of_json FROM edition_reader_state WHERE partition = ?', P).as_of_json).__hold,
    read('hold-baselines.json')[P].received,
    read('published-collection.json')[P][0].hold,
    read('demotion.json').released.holdHashes[P],
  ];
}

test('upgrade: a streaming capture after the upgrade (before the first new apply) raises no hold', async () => withFormat2(async () => {
  const t = team('upcap');
  let sM2 = null;
  try {
    await t.sW.start(); await t.sM.start();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    assert.equal((await t.sM.checkNow()).status, 'ok');
    await t.sM.stop();
    // What 1.8.2 stored at that apply: v1 everywhere.
    const h = build.partitionContentHash({ sourceDbPath: t.M.file, partition: P, format: 2 });
    toV1Baselines(t, h.hold_hash_v1);
    // The update relaunches the app: start re-stores them as v2.
    sM2 = t.restartM();
    await sM2.start();
    assert.deepEqual(storedHolds(t), [h.hold_hash, h.hold_hash, h.hold_hash, h.hold_hash], 'every store holds the v2 hash now');
    // A capture on the new version, then the writer's sweep.
    streamingCapture(t.M.db, 'acct-x', '2026-10-02T09:00:00Z');
    addPost(t.W.db, 'acct-x', 'p2');
    t.sW.notifyDataChanged();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    const c = await sM2.checkNow();
    const x = (c.results || []).find((r) => r.localPartition === P);
    assert.ok(x && x.status === 'applied', JSON.stringify(c.results || c));
    assert.equal(sM2.status().demotionHold, null, 'no hold');
    assert.equal(one(t.M.db, 'SELECT COUNT(*) n FROM posts').n, 2);
  } finally {
    await t.sW.stop(); if (sM2) await sM2.stop();
    t.W.db.close(); t.M.db.close();
  }
}));

test('upgrade: a v1 baseline that no longer equals the rows is left as it was (a capture before the upgrade is held once)', async () => withFormat2(async () => {
  const t = team('upold');
  let sM2 = null;
  try {
    await t.sW.start(); await t.sM.start();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    assert.equal((await t.sM.checkNow()).status, 'ok');
    await t.sM.stop();
    const h = build.partitionContentHash({ sourceDbPath: t.M.file, partition: P, format: 2 });
    toV1Baselines(t, h.hold_hash_v1);
    streamingCapture(t.M.db, 'acct-x', '2026-10-02T09:00:00Z'); // still on the old version
    sM2 = t.restartM();
    await sM2.start();
    assert.deepEqual(storedHolds(t), [h.hold_hash_v1, h.hold_hash_v1, h.hold_hash_v1, h.hold_hash_v1], 'nothing is released that was not');
    addPost(t.W.db, 'acct-x', 'p2');
    t.sW.notifyDataChanged();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    await sM2.checkNow();
    assert.notEqual(sM2.status().demotionHold, null, 'held once (accepted: it cannot be told apart from a local change)');
  } finally {
    await t.sW.stop(); if (sM2) await sM2.stop();
    t.W.db.close(); t.M.db.close();
  }
}));

// Verifier D4 (1.8.5): the post-apply verify compared the WRITER's v2 hold
// hash (its releases left out the ones only ITS service rows point at) with
// the reader's (no such rows here): a false "didn't check out" warning on every
// apply with real data. A v2 fingerprint is now compared table by table with
// its releases entry left out.
function verifyJournal(t) {
  const f = path.join(t.udM, 'editions', 'sync-journal.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === 'verify');
}
test('verify: a release only the writer\'s service rows point at does not warn after the apply', async () => withFormat2(async () => {
  const t = team('verify-svc');
  try {
    addRelease(t.W.db, 'acct-x', 'rel-svc', 'Streamed Only');
    addPoint(t.W.db, 'acct-x', 'rel-svc', 'spotify', '2026-09-21', 900); // a service row: not in the base copy
    await t.sW.start(); await t.sM.start();
    assert.equal((await t.sW.publishNow()).status, 'ok');
    const c = await t.sM.checkNow();
    assert.equal(c.status, 'ok', JSON.stringify(c));
    assert.deepEqual(verifyJournal(t), [], 'no verify warning');
    // A genuine difference in another table after the apply still warns (naming it).
    const apply = require('../electron/v2/sync/edition-apply');
    const h = build.partitionContentHash({ db: t.M.db, schema: 'main', partition: P, format: 2 });
    const fp = { v: 1, hold_hash: `${build.HOLD_V2_PREFIX}${'1'.repeat(64)}`, tables: JSON.parse(JSON.stringify(h.hold_tables)) };
    fp.tables.releases = { rows: 99, sha256_hold: 'x' };
    const manifest = { partition: P, format: 2, tables: {}, fingerprint: fp };
    const modes = { containment: 'off', hold: 'warn' };
    assert.deepEqual(apply._internal.verifyApplied(t.M.db, manifest, [], { isOrg: false, clean: true, holdResult: h, modes }).warnings, [], 'releases left out');
    fp.tables.posts = { rows: 5, sha256_hold: 'y' };
    const w = apply._internal.verifyApplied(t.M.db, manifest, [], { isOrg: false, clean: true, holdResult: h, modes }).warnings;
    assert.equal(w.length, 1);
    assert.equal(w[0].check, 'hold');
    assert.equal(w[0].table, 'posts');
    assert.throws(() => apply._internal.verifyApplied(t.M.db, manifest, [], { isOrg: false, clean: true, holdResult: h, modes: { containment: 'off', hold: 'enforce' } }), (e) => e.code === 'E_EDITION_VERIFY');
  } finally {
    await t.sW.stop(); await t.sM.stop();
    t.W.db.close(); t.M.db.close();
  }
}));
