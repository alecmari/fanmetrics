'use strict';

// Release 18 safety net U4: the writer's shrink guard. Before a partition is
// shared, its row counts are compared with the last copy THIS Mac shared
// (<userData>/editions/published-fingerprints.json, outside the database).
//   warn (default): shared anyway, a journal entry + status().shrinkWarnings;
//   enforce: refused with E_EDITION_SHRINK_LOCAL unless "publish anyway" was chosen,
//   which shares it with fingerprint.shrink_ack in the signed manifest.
// Base publisher (restore-then-publish), service publisher, and the owner
// bundle (conservation across its artists). Fake relays, temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('sync-shrink-guard-writer');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const pub = require('../electron/v2/sync/edition-publisher');
const { createServicePublisher } = require('../electron/v2/sync/service-publisher');
const { createServiceReceiver, codeOf } = require('../electron/v2/sync/service-receiver');
const { createBundlePublisher } = require('../electron/v2/sync/bundle-publish');
const { createSyncJournal } = require('../electron/v2/sync/sync-journal');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');
const { createFakeServiceRelay } = require('./helpers/fake-service-relay');

const NOW = '2026-10-01T00:00:00Z';
const ACCT = 'acct-x';
const P = `artist:${ACCT}`;
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

let n = 0;
function freshFile(tag) {
  n += 1;
  const file = path.join(BASE, `${tag}-${n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  fs.chmodSync(file, 0o644);
  return file;
}
function withDb(file, fn) {
  const db = new DatabaseSync(file);
  try { return fn(db); } finally { db.close(); }
}
function addDays(db, acct, platform, from, count) {
  const ins = db.prepare('INSERT INTO daily_snapshots (account_id,platform_key,base_platform,snapshot_date,followers,scraped_at,payload_json) VALUES (?,?,?,?,?,?,?)');
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(2025, 0, 1) + (from + i) * 864e5).toISOString().slice(0, 10);
    ins.run(acct, platform, platform, d, 100 + i, `${d}T12:00:00Z`, '{}');
  }
}
function manifestOfBytes(bytes) {
  const tmp = path.join(BASE, `m-${(n += 1)}.sqlite`);
  fs.writeFileSync(tmp, zlib.gunzipSync(bytes));
  const db = new DatabaseSync(tmp, { readOnly: true });
  try { return JSON.parse(db.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get().json); } finally { db.close(); }
}
function journalOf(editionsDir) { return createSyncJournal({ dir: editionsDir }).tail(50); }

// ---- the base publisher ---------------------------------------------------------------
function writerSetup(tag, extra = {}) {
  const keys = generateDeviceKeys('W');
  const relay = createFakeEditionRelay({ devices: { 'install-W': { id: 'dev-W', publicKey: keys.signPub, writer: true } } });
  const file = freshFile(tag);
  withDb(file, (db) => {
    db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(ACCT, 'X', NOW, NOW);
    addDays(db, ACCT, 'tiktok', 0, 100);
  });
  const editionsDir = path.join(BASE, `${tag}-ud`, 'editions');
  const ctx = { signedIn: true, orgId: relay.orgId, installId: 'install-W', isWriter: true };
  const make = (more = {}) => pub.createEditionPublisher({
    relay,
    getContext: async () => ctx,
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: file,
    recordBuilt: (r) => withDb(file, (db) => build.recordBuiltEdition(db, r)),
    workDir: path.join(editionsDir, 'out'),
    getAccounts: () => ({ accounts: [{ id: ACCT, name: 'X', platforms: {} }] }),
    getSettings: () => ({}),
    listPartitions: () => [P],
    publishGate: null,
    quietMs: 0, minIntervalMs: 0,
    ...extra, ...more,
  });
  return { relay, file, editionsDir, make };
}
function headOf(relay) { return [...relay.heads.entries()].find(([k]) => k !== 'org')[1]; }
function committedManifest(relay) {
  const h = headOf(relay);
  return manifestOfBytes(relay.objects.get(`editions/${h.object_path}`));
}
// A Restore: the database goes back to an earlier copy (edition_writer_state with it).
function snapshot(file, tag) {
  const to = path.join(BASE, `${tag}-backup-${(n += 1)}.sqlite`);
  withDb(file, (db) => db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`));
  return to;
}
function restore(file, backup) {
  for (const s of ['', '-wal', '-shm']) fs.rmSync(file + s, { force: true });
  fs.copyFileSync(backup, file);
}
// 100 days shared (seq 1), a backup, 100 more shared (seq 2), then the backup restored.
async function restoredWriter(tag, extra) {
  const w = writerSetup(tag, extra);
  const p1 = w.make();
  const r1 = await p1.publishNow();
  assert.deepEqual(r1.committed, [P], JSON.stringify(r1));
  const fp1 = JSON.parse(fs.readFileSync(path.join(w.editionsDir, pub.FINGERPRINTS_FILE), 'utf8'));
  assert.equal(fp1[P].seq, 1);
  assert.equal(fp1[P].tables.daily_snapshots, 100);
  assert.equal(fp1[P].content_hash, committedManifest(w.relay).content_hash);
  const backup = snapshot(w.file, tag);
  withDb(w.file, (db) => addDays(db, ACCT, 'tiktok', 100, 100));
  const r2 = await p1.publishNow();
  assert.deepEqual(r2.committed, [P], JSON.stringify(r2));
  assert.deepEqual(p1.status().shrinkWarnings, {}, 'growth is not a shrink');
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.editionsDir, pub.FINGERPRINTS_FILE), 'utf8'))[P].tables.daily_snapshots, 200);
  restore(w.file, backup);
  return w;
}

test('warn (default): a restore-then-publish shrink is shared anyway, journalled and shown in status', async () => {
  const w = await restoredWriter('warn');
  const p = w.make();
  const r = await p.publishNow();
  assert.deepEqual(r.committed, [P], JSON.stringify(r));
  assert.deepEqual(r.resigned, [P], 'the restored copy is re-signed above the head');
  assert.equal(headOf(w.relay).seq, 3);
  const sw = p.status().shrinkWarnings[P];
  assert.ok(sw, JSON.stringify(p.status()));
  assert.equal(sw.code, pub.SHRINK_CODE);
  assert.equal(sw.mode, 'warn');
  assert.equal(sw.blocked, false);
  assert.equal(sw.lost, 100);
  assert.equal(sw.pct, 50);
  assert.deepEqual(sw.tables, [{ table: 'daily_snapshots', before: 200, after: 100 }]);
  const j = journalOf(w.editionsDir).filter((e) => e.kind === 'shrink');
  assert.equal(j.length, 1);
  assert.equal(j[0].code, pub.SHRINK_CODE);
  assert.equal(j[0].partition, P);
  assert.equal(j[0].seq, 3);
  assert.equal(j[0].detail.lost, 100);
  assert.equal(j[0].detail.pct, 50);
  assert.equal(j[0].detail.blocked, false);
  assert.equal(committedManifest(w.relay).fingerprint.shrink_ack, undefined, 'warn mode adds no ack');
  // The shared copy is now the baseline: the next publish does not warn again.
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.editionsDir, pub.FINGERPRINTS_FILE), 'utf8'))[P].tables.daily_snapshots, 100);
  withDb(w.file, (db) => addDays(db, ACCT, 'tiktok', 300, 1));
  const r2 = await p.publishNow();
  assert.deepEqual(r2.committed, [P]);
  assert.deepEqual(p.status().shrinkWarnings, {});
  // The server's manifest_meta stays the allow-list (no fingerprint).
  assert.deepEqual(Object.keys(headOf(w.relay).manifest_meta).sort(), ['as_of', 'built_at', 'format', 'writer_head']);
});

test('enforce: the shrink is refused (nothing shared); publish anyway shares it with shrink_ack in the signed manifest', async () => {
  const w = await restoredWriter('enforce', { shrinkPolicy: () => ({ mode: 'enforce' }) });
  const p = w.make();
  const r = await p.publishNow();
  assert.deepEqual(r.committed, []);
  assert.deepEqual(r.refused.map((x) => [x.partition, x.code]), [[P, pub.SHRINK_CODE]], JSON.stringify(r));
  assert.equal(headOf(w.relay).seq, 2, 'the team keeps its last good copy');
  assert.equal(p.status().shrinkWarnings[P].blocked, true);
  assert.equal(p.status().partitions[P].error, pub.SHRINK_CODE);
  assert.equal(p.status().pending.length, 0, 'nothing journalled for upload');
  // Again: still refused (the intent is one-shot and not set).
  assert.deepEqual((await p.publishNow()).committed, []);
  // The person chose "publish anyway" (the IPC lane's call).
  assert.equal(pub.setPublishAnyway(P), true);
  const r2 = await p.publishNow();
  assert.deepEqual(r2.committed, [P], JSON.stringify(r2));
  assert.equal(headOf(w.relay).seq, 3);
  const m = committedManifest(w.relay);
  assert.equal(m.fingerprint.shrink_ack.reason, 'publish_anyway');
  assert.ok(!Number.isNaN(Date.parse(m.fingerprint.shrink_ack.at)));
  assert.deepEqual(m.fingerprint.shrink_ack.tables, { daily_snapshots: { before: 200, after: 100 } });
  assert.equal(m.tables.daily_snapshots.rows, 100);
  assert.equal(p.status().shrinkWarnings[P].acked, true);
  const kinds = journalOf(w.editionsDir).filter((e) => e.kind === 'shrink').map((e) => [e.detail.blocked, e.detail.acked]);
  assert.deepEqual(kinds, [[true, false], [true, false], [false, true]]);
  assert.equal(pub.hasPublishAnyway(P), false, 'the intent was used up');
  // The instance exposes the same one-shot setter.
  assert.equal(typeof p.setPublishAnyway, 'function');
});

test('no earlier record: the first share is never checked; an ordinary edit that keeps the rows is not a shrink', async () => {
  const w = writerSetup('first', { shrinkPolicy: { mode: 'enforce' } });
  const p = w.make();
  assert.deepEqual((await p.publishNow()).committed, [P]);
  withDb(w.file, (db) => db.prepare("UPDATE daily_snapshots SET followers = followers + 1 WHERE platform_key = 'tiktok'").run());
  assert.deepEqual((await p.publishNow()).committed, [P]);
  // A small loss under the thresholds (one row) is not a shrink either.
  withDb(w.file, (db) => db.prepare('DELETE FROM daily_snapshots WHERE rowid = (SELECT MIN(rowid) FROM daily_snapshots)').run());
  assert.deepEqual((await p.publishNow()).committed, [P]);
  assert.deepEqual(p.status().shrinkWarnings, {});
});

// ---- the service publisher --------------------------------------------------------------
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
function svcTeam() {
  process.env.SA_SERVICE_EDITIONS = '1';
  process.env.SA_TEAM_CAPTURE = '1';
  const keys = { owner: generateDeviceKeys('owner'), zoe: generateDeviceKeys('zoe') };
  const devices = {};
  for (const [name, k] of Object.entries(keys)) devices[`inst-${name}`] = { id: k.deviceId, publicKey: k.signPub, writer: name === 'owner', revoked: false, streaming: true };
  return { relay: createFakeServiceRelay({ devices }), keys };
}
function seedMax(db) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(MAX, 'Elias', NOW, NOW);
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(DELIA, 'Delia', NOW, NOW);
}
function svcMac(t, name, artistId, extra = {}) {
  const file = freshFile(name);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  seedMax(db);
  const k = t.keys[name];
  const ctx = { signedIn: true, orgId: t.relay.orgId, installId: `inst-${name}`, deviceId: k.deviceId, isWriter: name === 'owner', role: name === 'owner' ? 'writer' : 'reader' };
  const editionsDir = path.join(BASE, `ud-${name}-${n}`, 'editions');
  const map = new Map([[artistId, MAX]]);
  const receiver = createServiceReceiver({
    relay: t.relay, getContext: async () => ctx, getDb: () => db, statePath: path.join(editionsDir, 'svc-reader.json'),
    resolveAccountId: async (aid, hint) => (map.has(aid) && map.get(aid) === hint ? hint : null),
  });
  const publisher = createServicePublisher({
    relay: t.relay, getContext: async () => ctx, getSigningKey: async () => k.signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: path.join(editionsDir, 'service-out'), receiver, ...extra,
  });
  return { file, db, ctx, receiver, publisher, editionsDir };
}
async function svcLease(t, m, artistId, service = 'spotify') {
  const a = await t.relay.rpc('capture_lease_acquire', { p_org_id: t.relay.orgId, p_install_id: m.ctx.installId, p_service: service, p_artist_id: artistId, p_kind: 'capture' });
  const l = { orgId: t.relay.orgId, service, artistId, accountId: MAX, leaseId: a.lease_id, fence: a.fence };
  return { ...l, current: () => l, async runCommit(fn) { try { return { ok: true, value: await fn(l) }; } catch (e) { return { ok: false, code: codeOf(e) || e.code, error: e.message }; } } };
}

test('service publisher: a shrink is warned (default) and refused under enforce until publish anyway, which carries the ack', async () => {
  const t = svcTeam();
  const aid = (await t.relay.rpc('edition_artist_ensure', { p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_local_ref: MAX, p_display_name: MAX })).artist_id;
  let mode = 'warn';
  const zoe = svcMac(t, 'zoe', aid, { shrinkPolicy: () => ({ mode }) });
  const SP = `artist:${MAX}:spotify`;
  try {
    const l = await svcLease(t, zoe, aid);
    assert.equal((await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l })).ok, true);
    addDays(zoe.db, MAX, 'spotify', 0, 100);
    const r1 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
    assert.equal(r1.status, 'committed', JSON.stringify(r1));
    const fp = JSON.parse(fs.readFileSync(path.join(zoe.editionsDir, pub.FINGERPRINTS_FILE), 'utf8'));
    assert.equal(fp[SP].tables.daily_snapshots, 100);

    // Half the captured history is gone locally, then one more day is captured.
    zoe.db.prepare("DELETE FROM daily_snapshots WHERE platform_key = 'spotify' AND snapshot_date < '2025-02-20'").run();
    addDays(zoe.db, MAX, 'spotify', 200, 1);
    const r2 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
    assert.equal(r2.status, 'committed', 'warn mode shares it');
    const w2 = zoe.publisher.status().shrinkWarnings[SP];
    assert.ok(w2 && w2.blocked === false && w2.lost > 20, JSON.stringify(zoe.publisher.status()));

    mode = 'enforce';
    zoe.db.prepare("DELETE FROM daily_snapshots WHERE platform_key = 'spotify' AND snapshot_date < '2025-03-20'").run();
    addDays(zoe.db, MAX, 'spotify', 201, 1);
    const refused = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, pub.SHRINK_CODE);
    assert.equal(zoe.publisher.status().shrinkWarnings[SP].blocked, true);
    const headBefore = t.relay.heads.get(`artist:${aid}:spotify`).seq;

    assert.equal(pub.setPublishAnyway(SP), true);
    const r3 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
    assert.equal(r3.status, 'committed', JSON.stringify(r3));
    const head = t.relay.heads.get(`artist:${aid}:spotify`);
    assert.equal(head.seq, headBefore + 1);
    const m = manifestOfBytes(t.relay.objects.get(`editions/${head.object_path}`));
    assert.equal(m.fingerprint.shrink_ack.reason, 'publish_anyway');
    assert.ok(m.fingerprint.shrink_ack.tables.daily_snapshots.before > m.fingerprint.shrink_ack.tables.daily_snapshots.after);
    assert.equal(zoe.publisher.status().shrinkWarnings[SP].acked, true);
    const j = journalOf(zoe.editionsDir).filter((e) => e.kind === 'shrink');
    assert.deepEqual(j.map((e) => [e.partition, e.detail.blocked, e.detail.acked]), [[SP, false, false], [SP, true, false], [SP, false, true]]);
  } finally {
    zoe.db.close();
    delete process.env.SA_SERVICE_EDITIONS; delete process.env.SA_TEAM_CAPTURE;
  }
});

// ---- the owner bundle: conservation ---------------------------------------------------------
test('bundle: rows moved between its artists are conserved (no shrink); rows lost across the bundle are a shrink', async () => {
  const t = svcTeam();
  const ensure = async (id) => (await t.relay.rpc('edition_artist_ensure', { p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_local_ref: id, p_display_name: id })).artist_id;
  const aMax = await ensure(MAX);
  const aKel = await ensure(DELIA);
  const file = freshFile('bundle');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  seedMax(db);
  addDays(db, MAX, 'tiktok', 0, 100);
  const editionsDir = path.join(BASE, 'ud-bundle', 'editions');
  let mode = 'warn';
  const k = t.keys.owner;
  const bp = createBundlePublisher({
    relay: t.relay,
    getContext: async () => ({ signedIn: true, orgId: t.relay.orgId, installId: 'inst-owner', deviceId: k.deviceId }),
    getSigningKey: async () => k.signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: path.join(editionsDir, 'bundle-out'),
    baseOpts: () => ({ accounts: { accounts: [] }, settings: {} }),
    shrinkPolicy: () => ({ mode }),
  });
  // What this Mac last shared: Elias 100 days, Delia nothing.
  const guard = pub.createShrinkGuard({ editionsDir });
  guard.remember(`artist:${MAX}`, { seq: 1, content_hash: 'x', tables: { daily_snapshots: 100, posts: 0 } });
  guard.remember(`artist:${DELIA}`, { seq: 1, content_hash: 'y', tables: { daily_snapshots: 0, posts: 0 } });
  const accounts = [{ accountId: MAX, artistId: aMax }, { accountId: DELIA, artistId: aKel }];
  try {
    // A merge moves every Elias day onto Delia: per artist Elias "lost" 100%, the bundle lost nothing.
    db.prepare('UPDATE daily_snapshots SET account_id = ? WHERE account_id = ?').run(DELIA, MAX);
    mode = 'enforce';
    const ok = await bp.build({ changeId: 'chg-move', accounts, services: [] });
    assert.equal(ok.shrink, undefined);
    assert.equal(bp.shrinkStatus(), null);
    assert.equal(ok.heads.length, 2);
    // recordLanded remembers what the bundle built as the last shared copies.
    await bp.recordLanded(ok.built);
    const fp = JSON.parse(fs.readFileSync(path.join(editionsDir, pub.FINGERPRINTS_FILE), 'utf8'));
    assert.equal(fp[`artist:${DELIA}`].tables.daily_snapshots, 100);
    assert.equal(fp[`artist:${MAX}`].tables.daily_snapshots, 0);

    // Now 60 of the 100 days are gone across the bundle.
    db.prepare("DELETE FROM daily_snapshots WHERE snapshot_date < '2025-03-02'").run();
    await assert.rejects(bp.build({ changeId: 'chg-loss', accounts, services: [] }), (e) => e.code === pub.SHRINK_CODE && e.lost === 60);
    assert.equal(bp.shrinkStatus().blocked, true);
    mode = 'warn';
    const warned = await bp.build({ changeId: 'chg-loss-2', accounts, services: [] });
    assert.equal(warned.shrink.blocked, false);
    assert.equal(warned.shrink.lost, 60);
    mode = 'enforce';
    assert.equal(pub.setPublishAnyway('bundle:chg-loss-3'), true);
    const acked = await bp.build({ changeId: 'chg-loss-3', accounts, services: [] });
    const base = acked.built.find((b) => b.partition === `artist:${DELIA}`);
    const m = manifestOfBytes(fs.readFileSync(base.file));
    assert.equal(m.fingerprint.shrink_ack.reason, 'publish_anyway');
    assert.deepEqual(m.fingerprint.shrink_ack.tables, { daily_snapshots: { before: 100, after: 40 } });
    const j = journalOf(editionsDir).filter((e) => e.kind === 'shrink');
    assert.deepEqual(j.map((e) => [e.partition, e.detail.bundle, e.detail.blocked, e.detail.acked]),
      [[null, 'chg-loss', true, false], [null, 'chg-loss-2', false, false], [null, 'chg-loss-3', false, true]]);
  } finally {
    db.close();
    delete process.env.SA_SERVICE_EDITIONS; delete process.env.SA_TEAM_CAPTURE;
  }
});

// ---- integrator (verifier): a fault in the shrink check never fails a publish ------------
// A guard whose check throws (an unreadable fingerprints file, a bug) shares the
// build as it is; one whose record/warning throws after a 'shrink' verdict in
// warn mode shares it too. Only the check's own refusal stops a publish.
const brokenCheck = () => ({
  check() { throw new Error('fingerprints unreadable'); },
  checkSum() { throw new Error('fingerprints unreadable'); },
  note() {}, warning() { return null; }, remember() {},
});
const brokenNote = () => ({
  check: () => ({ verdict: 'shrink', block: false, lost: 50, pct: 50, tables: {} }),
  checkSum: () => ({ verdict: 'shrink', block: false, lost: 50, pct: 50, tables: {} }),
  note() { throw new Error('journal full'); },
  warning() { throw new Error('journal full'); },
  remember() {},
});

test('a shrink check that throws never fails the base publish', async () => {
  for (const [label, g] of [['check', brokenCheck], ['note', brokenNote]]) {
    const w = writerSetup(`broken-${label}`, { shrinkGuard: g() });
    const r = await w.make().publishNow();
    assert.deepEqual(r.committed, [P], `${label}: ${JSON.stringify(r)}`);
  }
});

test('a shrink check that throws never fails the service publish', async () => {
  for (const [label, g] of [['check', brokenCheck], ['note', brokenNote]]) {
    const t = svcTeam();
    const aid = (await t.relay.rpc('edition_artist_ensure', { p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_local_ref: MAX, p_display_name: MAX })).artist_id;
    const zoe = svcMac(t, 'zoe', aid, { shrinkGuard: g() });
    try {
      const l = await svcLease(t, zoe, aid);
      assert.equal((await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l })).ok, true);
      addDays(zoe.db, MAX, 'spotify', 0, 10);
      const r = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
      assert.equal(r.status, 'committed', `${label}: ${JSON.stringify(r)}`);
    } finally {
      zoe.db.close();
      delete process.env.SA_SERVICE_EDITIONS; delete process.env.SA_TEAM_CAPTURE;
    }
  }
});

test('a conservation check that throws never fails the bundle publish', async () => {
  for (const [label, g] of [['check', brokenCheck], ['note', brokenNote]]) {
    const t = svcTeam();
    const ensure = async (id) => (await t.relay.rpc('edition_artist_ensure', { p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_local_ref: id, p_display_name: id })).artist_id;
    const accounts = [{ accountId: MAX, artistId: await ensure(MAX) }, { accountId: DELIA, artistId: await ensure(DELIA) }];
    const file = freshFile(`bundle-broken-${label}`);
    const db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys = ON');
    seedMax(db);
    addDays(db, MAX, 'tiktok', 0, 10);
    const k = t.keys.owner;
    const bp = createBundlePublisher({
      relay: t.relay,
      getContext: async () => ({ signedIn: true, orgId: t.relay.orgId, installId: 'inst-owner', deviceId: k.deviceId }),
      getSigningKey: async () => k.signPrivPkcs8,
      sourceDbPath: file, getDb: () => db, workDir: path.join(BASE, `ud-bundle-broken-${label}`, 'editions', 'bundle-out'),
      baseOpts: () => ({ accounts: { accounts: [] }, settings: {} }),
      shrinkGuard: g(),
    });
    try {
      const r = await bp.build({ changeId: `chg-broken-${label}`, accounts, services: [] });
      assert.equal(r.heads.length, 2, `${label}: ${JSON.stringify(r).slice(0, 300)}`);
    } finally {
      db.close();
      delete process.env.SA_SERVICE_EDITIONS; delete process.env.SA_TEAM_CAPTURE;
    }
  }
});
