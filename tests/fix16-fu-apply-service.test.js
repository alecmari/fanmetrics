'use strict';

// fix16 FU-APPLY (critic C1 / M2 / L1), through the REAL EditionSyncService and
// the fake relay:
//  - C1: the writer moves a post from artist X to Y; a plain reader gets Y's
//    head before X's (in one poll, and across two polls). Y's apply takes the
//    row from X's team copy (claimMovedRows); X's next edition must then apply
//    with no demotion hold, no backup, and every later check still runs.
//  - M2 (edition-read-r1-5): a row this Mac put in a team artist itself (a
//    capture while signed out) is never silently replaced by that artist's next
//    edition: the service holds it (E_EDITION_HELD), backs it up, and keeps it.
// No network, no Electron, no live profile: temp DBs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-fu-apply-svc');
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
const posts = (db) => db.prepare('SELECT account_id a, external_post_id e FROM posts ORDER BY id').all().map((r) => ({ ...r }));

async function setup(tag) {
  const kW = generateDeviceKeys('W');
  const kR = generateDeviceKeys('R');
  const relay = createFakeEditionRelay({ devices: {
    'install-W': { id: 'dev-W', publicKey: kW.signPub, writer: true },
    'install-R': { id: 'dev-R', publicKey: kR.signPub, writer: false },
  } });
  const W = freshDb(`${tag}-w`);
  const R = freshDb(`${tag}-r`);
  for (const id of ['acct-x', 'acct-y']) W.db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
  addPost(W.db, 'acct-x', 'moving');
  addPost(W.db, 'acct-x', 'x-stays');
  addPost(W.db, 'acct-y', 'y-stays');
  const sW = service(relay, { install: 'install-W', keys: kW, ...W, ud: `${tag}-W` });
  const sR = service(relay, { install: 'install-R', keys: kR, ...R, ud: `${tag}-R` });
  await sW.start();
  await sR.start();
  assert.equal((await sW.publishNow()).status, 'ok');
  const c1 = await sR.checkNow();
  assert.equal(c1.status, 'ok', JSON.stringify(c1));
  const parts = sR.status().receiver.partitions;
  const keyOf = (lp) => Object.keys(parts).find((k) => parts[k].localPartition === lp);
  return { relay, W, R, sW, sR, kx: keyOf('artist:acct-x'), ky: keyOf('artist:acct-y'), udR: path.join(BASE, `${tag}-R`) };
}
function backups(ud) {
  const dir = path.join(ud, 'editions', 'demotion-backups');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

test('C1: Y before X in ONE poll: the claim never puts a plain reader on a demotion hold', async () => {
  const t = await setup('one');
  t.W.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE external_post_id = 'moving'").run();
  t.sW.notifyDataChanged();
  assert.equal((await t.sW.publishNow()).status, 'ok');
  // Y committed before X: both heads arrive in one poll, Y first.
  const hx = t.relay.heads.get(t.kx);
  t.relay.clock += 1000;
  t.relay.heads.set(t.kx, { ...hx, committed_at: new Date(t.relay.clock).toISOString() });
  const c2 = await t.sR.checkNow();
  assert.equal(c2.status, 'ok', JSON.stringify(c2));
  const y = c2.results.find((r) => r.localPartition === 'artist:acct-y');
  const x = c2.results.find((r) => r.localPartition === 'artist:acct-x');
  assert.deepEqual(y.movedRows, { 'artist:acct-x': { posts: 1 } });
  assert.equal(x.status, 'applied', JSON.stringify(x));
  assert.equal(t.sR.status().demotionHold, null);
  assert.deepEqual(backups(t.udR), []);
  assert.notEqual((await t.sR.checkNow()).status, 'skipped', 'later checks still run');
  assert.deepEqual(posts(t.R.db), posts(t.W.db));
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});

test('C1: Y in one poll, X in the next: no hold, and X\'s edition applies', async () => {
  const t = await setup('two');
  t.W.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE external_post_id = 'moving'").run();
  const before = t.relay.heads.get(t.kx);
  t.sW.notifyDataChanged();
  assert.equal((await t.sW.publishNow()).status, 'ok');
  // Only Y's NEW head is visible for the first poll: X's server head is still
  // its previous one (r11: a head never vanishes from the server; an artist
  // whose heads all vanish is one this user can no longer see).
  const hx = t.relay.heads.get(t.kx);
  t.relay.heads.set(t.kx, before);
  const c2 = await t.sR.checkNow();
  assert.equal(c2.status, 'ok', JSON.stringify(c2));
  assert.deepEqual(c2.results.map((r) => r.status), ['applied']);
  t.relay.clock += 1000;
  t.relay.heads.set(t.kx, { ...hx, committed_at: new Date(t.relay.clock).toISOString() });
  const c3 = await t.sR.checkNow();
  assert.equal(c3.status, 'ok', JSON.stringify(c3));
  assert.deepEqual(c3.results.map((r) => r.status), ['applied']);
  assert.equal(t.sR.status().demotionHold, null);
  assert.deepEqual(backups(t.udR), []);
  assert.deepEqual(posts(t.R.db), posts(t.W.db));
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});

test('M2 (edition-read-r1-5): a row this Mac added to a team artist is held and backed up, never silently replaced', async () => {
  const t = await setup('r6');
  addPost(t.R.db, 'acct-x', 'reader-own-capture'); // a capture on this Mac while signed out
  addPost(t.W.db, 'acct-x', 'writer-2');
  t.sW.notifyDataChanged();
  assert.equal((await t.sW.publishNow()).status, 'ok');
  const c2 = await t.sR.checkNow();
  const x = c2.results.find((r) => r.partition === t.kx);
  assert.equal(x.status, 'refused', JSON.stringify(c2));
  assert.equal(x.code, 'E_EDITION_HELD');
  const hold = t.sR.status().demotionHold;
  assert.ok(hold && hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  assert.ok(backups(t.udR).length >= 1, 'a backup of this Mac\'s data was taken');
  assert.ok(posts(t.R.db).some((p) => p.e === 'reader-own-capture'), 'the reader\'s own row is still there');
  assert.ok(!posts(t.R.db).some((p) => p.e === 'writer-2'), 'nothing of that edition was applied');
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});

// ---- FU-APPLY rev 2 (critic N1 / N2) ----------------------------------------

// A reader updated from a build before the hold hash was stored: X's applied
// copy has no __hold (and, with `built`, a chosen __built_at).
function preFixCopy(db, partition, built) {
  const r = db.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(partition);
  const j = JSON.parse(r.as_of_json);
  delete j.__hold;
  delete j.__built_at;
  if (built) j.__built_at = built;
  db.prepare('UPDATE edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify(j), partition);
}
function dropBaseline(ud, partition) {
  const f = path.join(ud, 'editions', 'hold-baselines.json');
  const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
  delete doc[partition];
  fs.writeFileSync(f, JSON.stringify(doc));
}
function storedHold(db, partition) {
  return JSON.parse(db.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(partition).as_of_json).__hold || null;
}
async function moveAndPublishYOnly(t) {
  t.W.db.prepare("UPDATE posts SET account_id = 'acct-y' WHERE external_post_id = 'moving'").run();
  const before = t.relay.heads.get(t.kx);
  t.sW.notifyDataChanged();
  assert.equal((await t.sW.publishNow()).status, 'ok');
  // X's server head stays its previous one until showX() (r11: heads never vanish).
  const hx = t.relay.heads.get(t.kx);
  t.relay.heads.set(t.kx, before);
  return () => {
    t.relay.clock += 1000;
    t.relay.heads.set(t.kx, { ...hx, committed_at: new Date(t.relay.clock).toISOString() });
    return hx;
  };
}

for (const variant of ['received baseline', 'full content hash']) {
  test(`N1: a pre-fix team copy (no __hold) proven exact by its ${variant} gives up the moved row; no hold after`, async () => {
    const t = await setup(`n1-${variant === 'received baseline' ? 'b' : 'h'}`);
    preFixCopy(t.R.db, 'artist:acct-x');
    if (variant === 'full content hash') dropBaseline(t.udR, 'artist:acct-x');
    const showX = await moveAndPublishYOnly(t);
    const c2 = await t.sR.checkNow();
    const y = c2.results.find((r) => r.localPartition === 'artist:acct-y');
    assert.equal(y && y.status, 'applied', JSON.stringify(c2));
    assert.deepEqual(y.movedRows, { 'artist:acct-x': { posts: 1 } });
    assert.ok(storedHold(t.R.db, 'artist:acct-x'), 'the backfilled hold hash is stored');
    const hx = showX();
    const c3 = await t.sR.checkNow();
    assert.equal(c3.status, 'ok', JSON.stringify(c3));
    assert.equal(t.sR.status().demotionHold, null);
    assert.deepEqual(backups(t.udR), []);
    assert.equal(t.R.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acct-x'").get().applied_seq, hx.seq);
    assert.deepEqual(posts(t.R.db), posts(t.W.db));
    await t.sW.stop(); await t.sR.stop();
    t.W.db.close(); t.R.db.close();
  });
}

test('N1: a pre-fix copy that cannot give the row up waits (no reset offered); a reset taken anyway leaves no false hold', async () => {
  const t = await setup('n1-reset');
  // X's copy is not older than Y's edition (a clock ahead): nothing is claimed.
  preFixCopy(t.R.db, 'artist:acct-x', '9999-12-31T00:00:00.000Z');
  const showX = await moveAndPublishYOnly(t);
  const c2 = await t.sR.checkNow();
  const y = c2.results.find((r) => r.partition === t.ky);
  assert.equal(y.code, 'E_EDITION_COLLISION', JSON.stringify(c2));
  const col = t.sR.status().receiver.partitions[t.ky].lastError.collision;
  assert.equal(col.partition, 'artist:acct-y');
  assert.equal(col.rows, 1);
  assert.equal(col.localRows, 0, 'the row is the team\'s copy of X, never "this Mac\'s own data"');
  assert.deepEqual(col.waitingFor, ['artist:acct-x']);
  // The user resets Y anyway: the row leaves X's team copy with a claim's bookkeeping.
  const rs = await t.sR.resetPartitionFromTeam('artist:acct-y');
  assert.equal(rs.ok, true, JSON.stringify(rs));
  assert.ok(String(t.R.db.prepare("SELECT content_hash FROM edition_reader_state WHERE partition = 'artist:acct-x'").get().content_hash).startsWith('moved:'));
  const before = backups(t.udR).length;
  const hx = showX();
  const c3 = await t.sR.checkNow();
  assert.equal(c3.status, 'ok', JSON.stringify(c3));
  assert.equal(t.sR.status().demotionHold, null, 'X\'s next edition is not read as this Mac\'s own change');
  assert.equal(backups(t.udR).length, before, 'no before-reader backup');
  assert.equal(t.R.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acct-x'").get().applied_seq, hx.seq);
  assert.deepEqual(posts(t.R.db), posts(t.W.db));
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});

test('N2: a quit after a claim commits but before the check ends leaves no false hold on restart', async () => {
  const t = await setup('n2');
  const bl = path.join(t.udR, 'editions', 'hold-baselines.json');
  const saved = fs.readFileSync(bl, 'utf8');
  const showX = await moveAndPublishYOnly(t);
  const c2 = await t.sR.checkNow();
  const y = c2.results.find((r) => r.localPartition === 'artist:acct-y');
  assert.deepEqual(y && y.movedRows, { 'artist:acct-x': { posts: 1 } }, JSON.stringify(c2));
  // The DB committed; the JSON baselines were never written (quit before onApplied).
  fs.writeFileSync(bl, saved);
  await t.sR.stop();
  const hx = showX();
  await t.sR.start();
  const c3 = await t.sR.checkNow();
  assert.notEqual(c3.status, 'skipped', JSON.stringify(c3));
  assert.equal(t.sR.status().demotionHold, null);
  assert.deepEqual(backups(t.udR), []);
  assert.equal(t.R.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acct-x'").get().applied_seq, hx.seq);
  assert.deepEqual(posts(t.R.db), posts(t.W.db));
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});

test('reset: only the chosen partition skips the per-artist hold; a head it retries is checked as usual (r1-5 under a reset)', async () => {
  const t = await setup('rs-scope');
  const R = t.R.db;
  const W = t.W.db;
  // This Mac's own artist Z: a post and its metric point that clash with the team's new rows.
  R.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-z', 'acct-z', NOW, NOW);
  R.prepare("INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (100,'acct-z','tiktok','tiktok','z-own','ck-z-own',?)").run(NOW);
  R.prepare("INSERT INTO post_metric_points (id, post_id, account_id, captured_at, views, payload_json) VALUES (500,100,'acct-z',?,10,'{}')").run(NOW);
  // ... and a capture this Mac made in team artist X (never published).
  R.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source) VALUES ('acct-x','instagram','instagram','2026-09-29','2026-09-29T10:00:00Z',1111,'exact')").run();
  W.prepare("INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (100,'acct-y','tiktok','tiktok','y-new','ck-y-new',?)").run(NOW);
  W.prepare("INSERT INTO posts (id,account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (101,'acct-x','tiktok','tiktok','x-new','ck-x-new',?)").run(NOW);
  W.prepare("INSERT INTO post_metric_points (id, post_id, account_id, captured_at, views, payload_json) VALUES (500,101,'acct-x',?,10,'{}')").run(NOW);
  t.sW.notifyDataChanged();
  assert.equal((await t.sW.publishNow()).status, 'ok');
  const c2 = await t.sR.checkNow();
  for (const k of [t.kx, t.ky]) assert.equal(c2.results.find((r) => r.partition === k).code, 'E_EDITION_COLLISION', JSON.stringify(c2));
  assert.equal(t.sR.status().demotionHold, null);
  // The user resets Y: Z's clashing rows go (backup first); X is retried at once.
  const rs = await t.sR.resetPartitionFromTeam('artist:acct-y');
  assert.equal(rs.ok, true, JSON.stringify(rs));
  const x = t.sR.status().receiver.partitions[t.kx];
  assert.equal(x.lastError && x.lastError.code, 'E_EDITION_HELD', JSON.stringify(x));
  const hold = t.sR.status().demotionHold;
  assert.ok(hold && hold.partitions.includes('artist:acct-x'), JSON.stringify(hold));
  assert.equal(R.prepare("SELECT COUNT(*) n FROM daily_snapshots WHERE account_id='acct-x' AND followers = 1111").get().n, 1, 'this Mac\'s capture in X is kept');
  assert.ok(!posts(R).some((p) => p.e === 'x-new'), 'X was not applied');
  await t.sW.stop(); await t.sR.stop();
  t.W.db.close(); t.R.db.close();
});
