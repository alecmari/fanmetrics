'use strict';

// PLAN-TEAM-SYNC open item 3: a false demotion hold right after
// SA_SERVICE_EDITIONS flips on. A reader that applied a FORMAT-1 edition holds
// that artist's rows with format-1 baselines (content hash, hold hash). The
// demotion checks (edition-sync-service perArtistHold at commit time and
// unpublishedPartitions on a role change) hashed the local rows in the
// ENVIRONMENT's format, so after the flip every local copy "differed" from its
// format-1 baseline and the first format-2 edition was refused E_EDITION_HELD
// on every reader. Pinned here through the REAL EditionSyncService and the fake
// relay. No network, no Electron, no live profile: temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('team-sync-flag-flip');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const NOW = '2026-10-01T00:00:00Z';
const ENV = 'SA_SERVICE_EDITIONS';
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
function addDay(db, acct, platform, day, followers) {
  db.prepare('INSERT INTO daily_snapshots (account_id,platform_key,base_platform,snapshot_date,followers,scraped_at) VALUES (?,?,?,?,?,?)')
    .run(acct, platform, platform, day, followers, `${day}T12:00:00Z`);
}
function addPitch(db, acct, title) {
  db.prepare("INSERT INTO pitch_submissions (account_id,platform_key,curator_name,playlist_name,track_title,date_pitched,status) VALUES (?,?,?,?,?,?,'pending')")
    .run(acct, 'groover', 'Cur', 'List', title, '2026-09-30');
}
const ids = (db, sql) => db.prepare(sql).all().map((r) => ({ ...r }));

async function flipScenario(tag) {
  const saved = process.env[ENV];
  delete process.env[ENV];
  const kW = generateDeviceKeys('W');
  const kR = generateDeviceKeys('R');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true },
    'install-R': { id: 'dev-R', publicKey: kR.signPub, writer: false },
  } });
  const W = freshDb(`${tag}-w`);
  const R = freshDb(`${tag}-r`);
  W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  addPost(W.db, 'acct-x', 'p1');
  addDay(W.db, 'acct-x', 'spotify', '2026-09-30', 100);
  addDay(W.db, 'acct-x', 'tiktok', '2026-09-30', 7);
  addPitch(W.db, 'acct-x', 'Song A');
  const sW = service(relay, { install: 'install-W', keys: kW, ...W, ud: `${tag}-W` });
  const sR = service(relay, { install: 'install-R', keys: kR, ...R, ud: `${tag}-R` });
  try {
    await sW.start();
    await sR.start();
    // 1. format 1 (flag off): the reader holds a full team copy of acct-x.
    assert.equal((await sW.publishNow()).status, 'ok');
    const c1 = await sR.checkNow();
    assert.equal(c1.status, 'ok', JSON.stringify(c1));
    assert.equal(ids(R.db, 'SELECT COUNT(*) n FROM daily_snapshots')[0].n, 2);
    // 2. the flag flips on both Macs; the writer changes a BASE row and publishes format 2.
    process.env[ENV] = '1';
    addPost(W.db, 'acct-x', 'p2');
    sW.notifyDataChanged();
    assert.equal((await sW.publishNow()).status, 'ok');
    const c2 = await sR.checkNow();
    return { relay, W, R, sW, sR, c2, udR: path.join(BASE, `${tag}-R`) };
  } finally {
    if (saved === undefined) delete process.env[ENV]; else process.env[ENV] = saved;
  }
}

test('flag flip: the first format-2 base edition applies on a reader that holds a format-1 copy (no false demotion hold)', async () => {
  const t = await flipScenario('apply');
  const x = (t.c2.results || []).find((r) => r.localPartition === 'artist:acct-x');
  assert.equal(t.c2.status, 'ok', JSON.stringify(t.c2));
  assert.ok(x && x.status === 'applied', JSON.stringify(t.c2.results));
  assert.equal(t.sR.status().demotionHold, null, 'no demotion hold');
  const dir = path.join(t.udR, 'editions', 'demotion-backups');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'no backup taken');
  assert.deepEqual(ids(t.R.db, 'SELECT external_post_id e FROM posts ORDER BY e'), [{ e: 'p1' }, { e: 'p2' }]);
  // The format-2 base apply left the service rows (spotify day, pitch) in place.
  assert.deepEqual(ids(t.R.db, 'SELECT platform_key p FROM daily_snapshots ORDER BY p'), [{ p: 'spotify' }, { p: 'tiktok' }]);
  assert.equal(ids(t.R.db, 'SELECT COUNT(*) n FROM pitch_submissions')[0].n, 1, 'base apply never deletes the pitch rows');
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});

test('flag flip: a real local change on the reader is still held (the fix compares like with like, it does not wave rows through)', async () => {
  const saved = process.env[ENV];
  delete process.env[ENV];
  const kW = generateDeviceKeys('W');
  const kR = generateDeviceKeys('R');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true },
    'install-R': { id: 'dev-R', publicKey: kR.signPub, writer: false },
  } });
  const W = freshDb('held-w');
  const R = freshDb('held-r');
  W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-x', 'X', NOW, NOW);
  addPost(W.db, 'acct-x', 'p1');
  const sW = service(relay, { install: 'install-W', keys: kW, ...W, ud: 'held-W' });
  const sR = service(relay, { install: 'install-R', keys: kR, ...R, ud: 'held-R' });
  try {
    await sW.start(); await sR.start();
    assert.equal((await sW.publishNow()).status, 'ok');
    assert.equal((await sR.checkNow()).status, 'ok');
    // A base row only this reader has (a capture while signed out).
    addPost(R.db, 'acct-x', 'reader-only');
    process.env[ENV] = '1';
    addPost(W.db, 'acct-x', 'p2');
    sW.notifyDataChanged();
    assert.equal((await sW.publishNow()).status, 'ok');
    const c2 = await sR.checkNow();
    const x = (c2.results || []).find((r) => r.localPartition === 'artist:acct-x');
    assert.ok(!x || x.status !== 'applied', JSON.stringify(c2));
    assert.notEqual(sR.status().demotionHold, null, 'the reader-only row is held');
    assert.ok(ids(R.db, "SELECT COUNT(*) n FROM posts WHERE external_post_id = 'reader-only'")[0].n === 1, 'and kept');
  } finally {
    if (saved === undefined) delete process.env[ENV]; else process.env[ENV] = saved;
    await sW.stop(); await sR.stop();
    W.db.close(); R.db.close();
  }
});
