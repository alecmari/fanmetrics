'use strict';

// fix16 FU-APPLY: the E_EDITION_COLLISION class after integration.
//  - merge-move-r2-5: the writer moves a row from artist A to B; the reader gets
//    B's edition while A's applied copy still holds the row. An edition from the
//    active writer (claimMovedRows) takes the row from the OLDER team copy in the
//    same transaction and marks A 'moved:'; never a row of an artist this Mac
//    only holds itself, never from a newer copy, never from a team copy this Mac
//    changed since its last apply (critic H1). A clash held only by another
//    artist's team copy waits for that artist's update (no reset, critic M1).
//  - edition-read-r1-3 / roles-welcome-r2-4: a clash with this Mac's own rows is
//    refused before any insert (nothing deleted); the refusal names the
//    partition and the row counts; after "Replace this Mac's data with the
//    team's" the other heads waiting on this Mac's rows are retried at once.
//    (edition-read-r1-5, a reader row INSIDE the incoming artist, is caught by
//    the service's per-artist hold: tests/fix16-fu-apply-service.test.js.)
// No network, no Electron, no live profile: a fake relay and temp DBs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-fu-apply');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');

const NOW = '2026-09-30T00:00:00Z';
const APPLY = { applyRoster: false, applySettings: false };
const CLAIM = { ...APPLY, claimMovedRows: true };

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
const count = (db, sql, ...a) => db.prepare(sql).get(...a).n;
function artist(db, id) {
  db.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run(id, id, NOW, NOW);
}
function post(db, acct, ext, id) {
  const cols = id ? 'id,' : '';
  const marks = id ? '?,' : '';
  const args = id ? [id] : [];
  return Number(db.prepare(`INSERT INTO posts (${cols}account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (${marks}?,?,?,?,?,?)`)
    .run(...args, acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW).lastInsertRowid);
}
function point(db, postId, acct, id) {
  db.prepare("INSERT INTO post_metric_points (id, post_id, account_id, captured_at, views, payload_json) VALUES (?,?,?,?,?,'{}')")
    .run(id, postId, acct, NOW, 10);
}
let n = 0;
function editionFrom(file, partition, extra = {}) {
  n += 1;
  return build.buildEdition({ sourceDbPath: file, partition, outDir: path.join(BASE, `out-${n}`), force: true, ...extra });
}
const T1 = '2026-09-30T01:00:00.000Z';
const T2 = '2026-09-30T02:00:00.000Z';
const T3 = '2026-09-30T03:00:00.000Z';

test('merge-move-r2-5: the new owner\'s edition takes a moved row from the older team copy, in one transaction', async () => {
  const wf = freshDb('mm-w.db');
  const w = open(wf);
  artist(w, 'acct-a'); artist(w, 'acct-b');
  const moving = post(w, 'acct-a', 'p-moving');
  point(w, moving, 'acct-a', 501);
  post(w, 'acct-b', 'p-stays');
  const r = open(freshDb('mm-r.db'));
  const a1 = editionFrom(wf, 'artist:acct-a', { now: T1 });
  const b1 = editionFrom(wf, 'artist:acct-b', { now: T1 });
  assert.equal((await applyEdition(r, a1.filePath, CLAIM)).ok, true);
  assert.equal((await applyEdition(r, b1.filePath, CLAIM)).ok, true);

  // The writer moves the post (ids kept, as a merge or an Undo does). Only B's
  // new edition reaches the reader for now.
  w.prepare("UPDATE posts SET account_id = 'acct-b' WHERE id = ?").run(moving);
  w.prepare("UPDATE post_metric_points SET account_id = 'acct-b' WHERE post_id = ?").run(moving);
  const b2 = editionFrom(wf, 'artist:acct-b', { now: T2, minSeq: 2 });

  const plain = await applyEdition(r, b2.filePath, APPLY);
  assert.equal(plain.code, 'E_EDITION_COLLISION', 'without the writer check nothing moves');
  assert.equal(plain.collision.partition, 'artist:acct-b');
  assert.deepEqual(plain.collision.heldBy, ['artist:acct-a']);
  assert.ok(plain.collision.rows >= 1);
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1, 'refusal changes nothing');

  const res = await applyEdition(r, b2.filePath, CLAIM);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(res.movedRows, { 'artist:acct-a': { posts: 1, post_metric_points: 1 } });
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 2, 'the moved post is with its new artist');
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 0);
  assert.equal(count(r, 'SELECT COUNT(*) n FROM post_metric_points WHERE post_id = ?', moving), 1, 'its metric point came with B\'s edition');
  assert.deepEqual(r.prepare('PRAGMA foreign_key_check').all(), []);
  const aState = r.prepare("SELECT content_hash FROM edition_reader_state WHERE partition='artist:acct-a'").get();
  assert.equal(aState.content_hash, `moved:${a1.manifest.content_hash}`, 'A is marked until its own next edition');

  // A's old edition offered again: unchanged (it never takes the row back).
  const again = await applyEdition(r, a1.filePath, CLAIM);
  assert.equal(again.ok, true);
  assert.equal(again.status, 'unchanged');
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 2);

  // A's own next edition clears the mark.
  const a2 = editionFrom(wf, 'artist:acct-a', { now: T3, minSeq: 2 });
  const resA = await applyEdition(r, a2.filePath, CLAIM);
  assert.equal(resA.ok, true, JSON.stringify(resA));
  assert.equal(r.prepare("SELECT content_hash FROM edition_reader_state WHERE partition='artist:acct-a'").get().content_hash, a2.manifest.content_hash);
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 2);
  w.close(); r.close();
});

test('merge-move-r2-5: an OLDER edition never takes a row from a newer team copy', async () => {
  const wf = freshDb('old-w.db');
  const w = open(wf);
  artist(w, 'acct-a'); artist(w, 'acct-b');
  const id = post(w, 'acct-b', 'p-x');
  const bOld = editionFrom(wf, 'artist:acct-b', { now: T1 });
  w.prepare("UPDATE posts SET account_id = 'acct-a' WHERE id = ?").run(id);
  const aNew = editionFrom(wf, 'artist:acct-a', { now: T2 });
  const r = open(freshDb('old-r.db'));
  assert.equal((await applyEdition(r, aNew.filePath, CLAIM)).ok, true);
  const res = await applyEdition(r, bOld.filePath, CLAIM);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_COLLISION');
  assert.deepEqual(res.collision.heldBy, ['artist:acct-a']);
  // critic M1: nothing of this Mac's own is in the way: it waits, no reset offered.
  assert.equal(res.collision.localRows, 0);
  assert.deepEqual(res.collision.waitingFor, ['artist:acct-a']);
  assert.match(res.message, /waits for the team's next artist:acct-a update/);
  assert.doesNotMatch(res.message, /Replace this Mac/);
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1, 'the newer copy keeps its row');
  assert.equal(r.prepare("SELECT content_hash FROM edition_reader_state WHERE partition='artist:acct-a'").get().content_hash, aNew.manifest.content_hash);
  w.close(); r.close();
});

test('edition-read-r1-3 / r2-4: rows of an artist only this Mac holds are never claimed; the refusal names the partition and counts', async () => {
  const wf = freshDb('own-w.db');
  const w = open(wf);
  artist(w, 'acct-a');
  const pid = post(w, 'acct-a', 'w-1', 1);
  point(w, pid, 'acct-a', 1);
  const r = open(freshDb('own-r.db'));
  artist(r, 'acct-local');
  const mine = post(r, 'acct-local', 'mine-1', 1);
  point(r, mine, 'acct-local', 1);
  const res = await applyEdition(r, editionFrom(wf, 'artist:acct-a', { now: T2 }).filePath, CLAIM);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_EDITION_COLLISION');
  assert.deepEqual(res.collision, { partition: 'artist:acct-a', rows: 2, localRows: 2, tables: { posts: 1, post_metric_points: 1 }, heldBy: ['artist:acct-local'], waitingFor: [] });
  assert.match(res.message, /Replace this Mac's copy with the team's/);
  assert.match(res.message, /artist:acct-a/);
  assert.match(res.message, /2 rows/);
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-local'"), 1, 'nothing of this Mac\'s is deleted');
  assert.equal(count(r, "SELECT COUNT(*) n FROM post_metric_points WHERE account_id='acct-local'"), 1);
  assert.equal(count(r, 'SELECT COUNT(*) n FROM edition_reader_state'), 0);
  w.close(); r.close();
});

test('critic H1: rows this Mac added to a team artist are never claimed on an id coincidence', async () => {
  const wf = freshDb('h1-w.db');
  const w = open(wf);
  artist(w, 'acct-a'); artist(w, 'acct-b');
  const r = open(freshDb('h1-r.db'));
  // Pinned to format 1: this pins the id-coincidence claim rule, which only
  // exists where daily_snapshots ids travel (format 1). Under format 2 the
  // table is service-split, carries no id and is not claimed (PLAN-TEAM-SYNC §1.5).
  assert.equal((await applyEdition(r, editionFrom(wf, 'artist:acct-a', { now: T1, format: 1 }).filePath, CLAIM)).status, 'applied');
  // This Mac's own rows in team artist A (id 1 here) ...
  r.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source) VALUES ('acct-a','instagram','instagram','2026-09-29','2026-09-29T10:00:00Z',1111,'exact')").run();
  r.prepare("INSERT INTO corrections (kind, account_id, metric, created_at, reason) VALUES ('value','acct-a','followers',?, 'reader own')").run(NOW);
  // ... and the writer's own, for artist B, with the same ids and day.
  w.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source) VALUES ('acct-b','instagram','instagram','2026-09-29','2026-09-29T11:00:00Z',2222,'exact')").run();
  w.prepare("INSERT INTO corrections (kind, account_id, metric, created_at, reason) VALUES ('value','acct-b','views',?, 'writer B')").run(NOW);
  const aBefore = r.prepare("SELECT content_hash, as_of_json FROM edition_reader_state WHERE partition='artist:acct-a'").get();
  const res = await applyEdition(r, editionFrom(wf, 'artist:acct-b', { now: T2, format: 1 }).filePath, CLAIM);
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.code, 'E_EDITION_COLLISION');
  assert.deepEqual(res.collision.heldBy, ['artist:acct-a']);
  assert.equal(res.collision.localRows, 2, 'they are this Mac\'s own rows');
  assert.deepEqual(res.collision.waitingFor, []);
  assert.match(res.message, /Replace this Mac's copy/);
  assert.equal(count(r, "SELECT COUNT(*) n FROM daily_snapshots WHERE account_id='acct-a' AND followers = 1111"), 1, 'kept');
  assert.equal(count(r, "SELECT COUNT(*) n FROM corrections WHERE account_id='acct-a' AND reason = 'reader own'"), 1, 'kept');
  assert.deepEqual({ ...r.prepare("SELECT content_hash, as_of_json FROM edition_reader_state WHERE partition='artist:acct-a'").get() }, { ...aBefore }, 'A is not marked moved');
  w.close(); r.close();
});

// FU-APPLY rev 2 (critic N1): a copy applied before the hold hash was stored is
// claimed from only when it is PROVEN an exact team copy (its rows still match
// the applied edition's full content hash, or the service's received baseline);
// one this Mac changed is never claimed from (fail closed, H1).
async function preFixScenario(tag, readerChange) {
  const wf = freshDb(`${tag}-w.db`);
  const w = open(wf);
  artist(w, 'acct-a'); artist(w, 'acct-b');
  const id = post(w, 'acct-a', 'p-m');
  const r = open(freshDb(`${tag}-r.db`));
  assert.equal((await applyEdition(r, editionFrom(wf, 'artist:acct-a', { now: T1 }).filePath, CLAIM)).status, 'applied');
  const asOf = JSON.parse(r.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition='artist:acct-a'").get().as_of_json);
  assert.equal(typeof asOf.__hold, 'string', 'an apply now keeps the hold hash of what it committed');
  delete asOf.__hold;
  r.prepare("UPDATE edition_reader_state SET as_of_json = ? WHERE partition='artist:acct-a'").run(JSON.stringify(asOf));
  if (readerChange) readerChange(r);
  w.prepare("UPDATE posts SET account_id = 'acct-b' WHERE id = ?").run(id);
  const res = await applyEdition(r, editionFrom(wf, 'artist:acct-b', { now: T2 }).filePath, CLAIM);
  return { w, r, res };
}

test('critic H1 / N1: a pre-fix team copy (no stored hold hash) this Mac changed is never claimed from', async () => {
  const { w, r, res } = await preFixScenario('h1b', (db) => {
    db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source) VALUES ('acct-a','instagram','instagram','2026-09-29','2026-09-29T10:00:00Z',1111,'exact')").run();
  });
  assert.equal(res.code, 'E_EDITION_COLLISION', 'fail closed');
  assert.equal(res.collision.localRows, 1);
  assert.deepEqual(res.collision.waitingFor, []);
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1);
  assert.equal(count(r, "SELECT COUNT(*) n FROM daily_snapshots WHERE account_id='acct-a' AND followers = 1111"), 1, 'kept');
  const asOf = JSON.parse(r.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition='artist:acct-a'").get().as_of_json);
  assert.equal(asOf.__hold, undefined, 'nothing is backfilled for a changed copy (rolled back)');
  w.close(); r.close();
});

test('N1: a pre-fix team copy proven exact by its full content hash gives the moved row up', async () => {
  const { w, r, res } = await preFixScenario('n1x');
  assert.equal(res.status, 'applied', JSON.stringify(res));
  assert.deepEqual(res.movedRows, { 'artist:acct-a': { posts: 1 } });
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 0);
  assert.equal(count(r, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-b'"), 1);
  const a = r.prepare("SELECT content_hash, as_of_json FROM edition_reader_state WHERE partition='artist:acct-a'").get();
  assert.match(a.content_hash, /^moved:/);
  assert.equal(JSON.parse(a.as_of_json).__hold, build.partitionContentHash({ db: r, schema: 'main', partition: 'artist:acct-a' }).hold_hash, 'the hold hash of what A holds now');
  w.close(); r.close();
});

async function resetScenario(tag, byLocalKey) {
  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: {
    'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true },
    'install-r': { id: 'dev-r', publicKey: 'x', writer: false },
  } });
  const wfile = freshDb(`${tag}-w.db`);
  const W = open(wfile);
  artist(W, 'acct-a'); artist(W, 'acct-z');
  post(W, 'acct-a', 'a-1', 1); // clashes with this Mac's post 1
  const zp = post(W, 'acct-z', 'z-1', 2);
  point(W, zp, 'acct-z', 1); // clashes with this Mac's metric point 1 (a child of its post 1)
  const accounts = { accounts: ['acct-a', 'acct-z'].map((id) => ({ id, name: id, platforms: {} })) };
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: wfile,
    recordBuilt: (res) => build.recordBuiltEdition(W, res),
    workDir: path.join(BASE, `${tag}-work`),
    getAccounts: () => accounts,
    getSettings: () => ({ workspaceName: 't' }),
  });
  await pub.publishNow();

  const R = open(freshDb(`${tag}-r.db`));
  artist(R, 'acct-local');
  const mine = post(R, 'acct-local', 'mine-1', 1);
  point(R, mine, 'acct-local', 1);
  let appliedCalls = 0;
  const recv = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => R,
    statePath: path.join(BASE, `${tag}-state.json`),
    applyOptions: APPLY,
    onApplied: () => { appliedCalls += 1; },
  });
  const first = await recv.checkNow();
  assert.equal(first.status, 'partial', JSON.stringify(first));
  const st = recv.status();
  const byLocal = (lp) => Object.values(st.partitions).find((p) => p.localPartition === lp || (p.lastError && p.lastError.collision && p.lastError.collision.partition === lp));
  const a = byLocal('artist:acct-a');
  const z = byLocal('artist:acct-z');
  assert.equal(a.lastError.code, 'E_EDITION_COLLISION');
  assert.deepEqual(a.lastError.collision.tables, { posts: 1 });
  assert.equal(z.lastError.code, 'E_EDITION_COLLISION');
  assert.deepEqual(z.lastError.collision.tables, { post_metric_points: 1 });
  assert.equal(count(R, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-local'"), 1, 'nothing deleted by the failed applies');

  // The Status screen passes the server key it shows for the refused partition;
  // critic L2: the local partition works too, although A never applied here.
  const aKey = Object.keys(st.partitions).find((k) => st.partitions[k] === a);
  assert.equal(a.localPartition, undefined);
  const reset = await recv.resetPartition(byLocalKey ? 'artist:acct-a' : aKey);
  assert.equal(reset.ok, true, JSON.stringify(reset));
  assert.equal(reset.status, 'applied');
  assert.ok(reset.retried.some((x) => x.status === 'applied'), JSON.stringify(reset.retried));
  assert.equal(count(R, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-a'"), 1);
  assert.equal(count(R, "SELECT COUNT(*) n FROM posts WHERE account_id='acct-z'"), 1, 'Z applied without waiting for the next poll');
  assert.equal(count(R, "SELECT COUNT(*) n FROM post_metric_points WHERE account_id='acct-z'"), 1);
  assert.deepEqual(R.prepare('PRAGMA foreign_key_check').all(), []);
  const after = recv.status();
  assert.ok(Object.values(after.partitions).every((p) => !p.lastError), JSON.stringify(after.partitions));
  assert.equal(after.lastError, null);
  assert.ok(appliedCalls >= 1);
  W.close(); R.close();
}

test('edition-read-r1-3: after "Replace this Mac\'s data" the other heads waiting on this Mac\'s rows are retried at once', async () => {
  await resetScenario('rs', false);
});

test('critic L2: the reset finds a never-applied partition by its local key', async () => {
  await resetScenario('rsl', true);
});

test('FU-APPLY: Status names the clashing artist and how many rows, before that artist ever applied', async () => {
  const { editionAttentionFrom } = await import('../renderer/social/adapters/edition-sync-adapter.js');
  const status = {
    role: 'reader',
    receiver: { partitions: {
      'artist:srv-1': { lastError: { code: 'E_EDITION_COLLISION', collision: { partition: 'artist:acct-a', rows: 3, tables: { posts: 3 }, heldBy: ['artist:acct-local'] } } },
      'artist:srv-2': { localPartition: 'artist:acct-z', lastError: { code: 'E_EDITION_APPLY' } },
    } },
  };
  const att = editionAttentionFrom(status);
  assert.deepEqual(att.problems, [
    { partition: 'artist:srv-1', localPartition: 'artist:acct-a', code: 'E_EDITION_COLLISION', rows: 3 },
    { partition: 'artist:srv-2', localPartition: 'artist:acct-z', code: 'E_EDITION_APPLY' },
  ]);
});

test('critic M1: a clash held only by another artist\'s team copy waits for its update; no reset is offered', async () => {
  const { editionAttentionFrom } = await import('../renderer/social/adapters/edition-sync-adapter.js');
  const { syncNoticesFrom } = await import('../renderer/social/adapters/status-adapter.js');
  const raw = {
    role: 'reader',
    receiver: { partitions: {
      'artist:srv-b': { localPartition: 'artist:acct-b', lastError: { code: 'E_EDITION_COLLISION', collision: { partition: 'artist:acct-b', rows: 3, localRows: 0, tables: { posts: 3 }, heldBy: ['artist:acct-a'], waitingFor: ['artist:acct-a'] } } },
      'artist:srv-c': { localPartition: 'artist:acct-c', lastError: { code: 'E_EDITION_COLLISION', collision: { partition: 'artist:acct-c', rows: 1, localRows: 1, tables: { posts: 1 }, heldBy: ['this-mac'], waitingFor: [] } } },
    } },
  };
  const att = editionAttentionFrom(raw);
  assert.deepEqual(att.problems, [
    { partition: 'artist:srv-b', localPartition: 'artist:acct-b', code: 'E_EDITION_COLLISION', rows: 3, waitingFor: ['artist:acct-a'] },
    { partition: 'artist:srv-c', localPartition: 'artist:acct-c', code: 'E_EDITION_COLLISION', rows: 1 },
  ]);
  const notices = syncNoticesFrom({
    edition: raw, raw: {},
    artists: [{ id: 'acct-a', name: 'Alpha' }, { id: 'acct-b', name: 'Bravo' }, { id: 'acct-c', name: 'Charlie' }],
    confirm: null, busy: null,
  });
  const b = notices.find((x) => x.key === 'problem:artist:srv-b');
  const c = notices.find((x) => x.key === 'problem:artist:srv-c');
  assert.ok(b && c, JSON.stringify(notices));
  assert.equal(b.figure, 'Bravo');
  assert.match(b.line, /Waiting for Alpha/);
  assert.equal(b.tone, 'warn');
  assert.deepEqual(b.action, { run: 'edition-check', label: 'Check now' });
  assert.equal(c.action.action, 'status-sync-reset', 'this Mac\'s own rows still offer the reset');
});
