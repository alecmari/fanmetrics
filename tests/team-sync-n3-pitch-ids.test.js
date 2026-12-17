'use strict';

// Pitch identity across Macs (team-sync review after N3, migration 091).
//
// Commit 190dfa0b carried pitch_submissions.id across Macs. Catch-up runs per
// partition, so one org-wide 'pitches' lease cannot keep integer ids unique:
// the owner adds a pitch for Delia while Lilly adds one for Elias, and the two
// Macs hand out the same ids in opposite order. Now every pitch carries
// pitch_uid (minted by the creating Mac, backfilled deterministically on
// upgrade), integer ids are local-only, and everything that names a pitch on
// another Mac (pitch_twin_merge_log, the reassign correction) uses the uid.
//
// Pins:
//   - the reviewer's interleaving: owner Delia pitch + Lilly Elias pitch -> the
//     same uid <-> content on all three Macs, equal partition hashes, equal
//     Playlisting read models (ids mapped to uids; ids themselves differ);
//   - twin merge + undo on a teammate Mac touches the right pitches;
//   - the upgrade backfill is deterministic across Macs and idempotent.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-pitch-uid');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');
const reg = require('../electron/v2/sync/edition-tables');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { applyServiceEdition } = require('../electron/v2/sync/service-edition-apply');
const sfh = require('../electron/v2/sync/service-hash');
const pu = require('../electron/v2/db/repairs/pitch-uid');
const twin = require('../electron/v2/db/repairs/pitch-twin-merge');

const NOW = '2026-10-19T12:00:00.000Z';
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let n = 0;
function newMac(name) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  for (const [id, nm] of [[MAX, 'Elias'], [DELIA, 'Delia']]) {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, nm, NOW, NOW);
  }
  return { file, db };
}
// A pitch created on THIS Mac (what write-models/pitches.js does: a fresh uid).
function create(db, { account, curator, date, platform = 'submithub', playlist = 'PL', track = 'Song A', status = 'pending', uid = crypto.randomUUID() }) {
  db.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status, pitch_uid)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(account, platform, curator, playlist, track, date, status, uid);
  return uid;
}
// uid -> content (local id left out), for one account.
function byUid(db, account) {
  const out = {};
  for (const r of db.prepare('SELECT * FROM pitch_submissions WHERE account_id = ? ORDER BY pitch_uid').all(account)) {
    const { id: _id, ...rest } = r;
    out[r.pitch_uid] = { ...rest };
  }
  return out;
}
function idOf(db, uid) { return db.prepare('SELECT id FROM pitch_submissions WHERE pitch_uid = ?').get(uid).id; }

function publish(mac, account, seq = 1, device = 'dev') {
  return svcBuild.buildServiceEdition({ sourceDbPath: mac.file, accountId: account, service: 'pitches', seq, baseSeq: seq - 1,
    lease: { leaseId: `L-${device}-${seq}`, fence: seq }, senderDeviceId: device, outDir: path.join(BASE, 'out', String(++n)), now: NOW });
}
async function apply(mac, ed) {
  const res = await applyServiceEdition(mac.db, ed.filePath, { expectedSha256: ed.sha256, now: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  return res;
}

// Playlisting read model with every pitch id replaced by its uid.
function playlistingByUid(file, account) {
  closeDatabase();
  const db = bootstrap(file);
  try {
    const idToUid = new Map(db.prepare('SELECT id, pitch_uid FROM pitch_submissions').all().map((r) => [r.id, r.pitch_uid]));
    const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');
    const vm = loadPlaylisting(account, {});
    return {
      ...vm,
      submissions: vm.submissions.map((s) => ({ ...s, id: idToUid.get(s.id), twinIds: s.twinIds.map((i) => idToUid.get(i)) })),
    };
  } finally { closeDatabase(); }
}

test('registry + schema: no service table carries its integer id; pitch_uid is hashed', () => {
  assert.equal(typeof reg.carriesId, 'undefined');
  assert.equal(typeof sfh.copyColumns, 'undefined');
  const { db } = newMac('reg');
  const { cols } = sfh.sfColumns(db, 'main', 'pitch_submissions');
  assert.ok(!cols.includes('id'));
  assert.ok(cols.includes('pitch_uid'));
  const idx = db.prepare('PRAGMA index_list(pitch_submissions)').all().find((i) => i.name === 'idx_pitch_submissions_uid');
  assert.ok(idx && idx.unique && idx.partial);
  const logCols = db.prepare('PRAGMA table_info(pitch_twin_merge_log)').all().map((c) => c.name);
  assert.ok(logCols.includes('group_base_uid') && logCols.includes('original_uid'));
  db.close();
});

test('the write model mints a uid for a new pitch and keeps it on re-capture', () => {
  closeDatabase();
  const file = path.join(BASE, `wm-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  const db = bootstrap(file);
  try {
    db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(MAX, 'Elias', NOW, NOW);
    const { upsertPitchSubmission } = require('../electron/v2/write-models/pitches');
    const args = { accountId: MAX, platformKey: 'submithub', curatorName: 'c', playlistName: 'p', trackTitle: 't', datePitched: '2026-09-01', status: 'pending' };
    assert.equal(upsertPitchSubmission(args).inserted, true);
    const uid = getDb().prepare('SELECT pitch_uid FROM pitch_submissions').get().pitch_uid;
    assert.match(uid, UUID_RE);
    assert.equal(upsertPitchSubmission({ ...args, status: 'accepted' }).inserted, false);
    assert.deepEqual(getDb().prepare('SELECT pitch_uid, status FROM pitch_submissions').all().map((r) => ({ ...r })), [{ pitch_uid: uid, status: 'accepted' }]);
  } finally { closeDatabase(); }
});

test('reviewer interleaving: owner adds a Delia pitch, Lilly a Elias pitch -> same uid<->content and read models on all three Macs', async () => {
  const owner = newMac('owner');
  const boss = newMac('boss');
  const lilly = newMac('lilly');
  // Shared history: three pitches every Mac already holds (same uids, ids 1-3).
  const seeded = [
    { account: MAX, curator: 'a', date: '2026-09-01' },
    { account: DELIA, curator: 'b', date: '2026-09-02' },
    { account: MAX, curator: 'c', date: '2026-09-03' },
  ].map((p) => ({ ...p, uid: crypto.randomUUID() }));
  for (const mac of [owner, boss, lilly]) for (const p of seeded) create(mac.db, p);

  // Concurrently, under per-partition catch-up: the next local id is 4 on both.
  const kUid = create(owner.db, { account: DELIA, curator: 'owner-k', date: '2026-10-01' });
  const mUid = create(lilly.db, { account: MAX, curator: 'lilly-m', date: '2026-10-02' });
  assert.equal(idOf(owner.db, kUid), 4);
  assert.equal(idOf(lilly.db, mUid), 4);

  const kEd = publish(owner, DELIA, 1, 'dev-owner');
  const mEd = publish(lilly, MAX, 1, 'dev-lilly');
  await apply(owner, mEd);
  await apply(lilly, kEd);
  await apply(boss, mEd); // the boss sees them in the other order
  await apply(boss, kEd);

  // Integer ids are local (they disagree), the uids name the same pitches.
  assert.notEqual(idOf(owner.db, mUid), idOf(lilly.db, mUid));
  assert.notEqual(idOf(owner.db, kUid), idOf(lilly.db, kUid));
  for (const acc of [MAX, DELIA]) {
    const ref = byUid(owner.db, acc);
    assert.deepEqual(byUid(lilly.db, acc), ref, `lilly ${acc}`);
    assert.deepEqual(byUid(boss.db, acc), ref, `boss ${acc}`);
    const h = svcBuild.servicePartitionHash(owner.db, acc, 'pitches').content_hash;
    assert.equal(svcBuild.servicePartitionHash(lilly.db, acc, 'pitches').content_hash, h);
    assert.equal(svcBuild.servicePartitionHash(boss.db, acc, 'pitches').content_hash, h);
  }
  assert.ok(byUid(owner.db, DELIA)[kUid] && byUid(owner.db, MAX)[mUid]);
  for (const m of [owner, boss, lilly]) m.db.close();

  for (const acc of [MAX, DELIA]) {
    const ref = playlistingByUid(owner.file, acc);
    assert.ok(ref.submissions.length > 0);
    assert.deepStrictEqual(playlistingByUid(lilly.file, acc), ref, `lilly playlisting ${acc}`);
    assert.deepStrictEqual(playlistingByUid(boss.file, acc), ref, `boss playlisting ${acc}`);
  }
});

test('partition hash includes pitch_uid: same content under another uid hashes differently', () => {
  const a = newMac('h1');
  const b = newMac('h2');
  create(a.db, { account: MAX, curator: 'x', date: '2026-09-01' });
  create(b.db, { account: MAX, curator: 'x', date: '2026-09-01' });
  assert.notEqual(svcBuild.servicePartitionHash(a.db, MAX, 'pitches').content_hash, svcBuild.servicePartitionHash(b.db, MAX, 'pitches').content_hash);
  a.db.close(); b.db.close();
});

// Daily Playlists tier-line twins: "Curator\nStandard" (table path) vs "Curator" (API path).
function seedTwins(db) {
  create(db, { account: MAX, platform: 'dailyplaylists', curator: 'Cur\nStandard', playlist: 'Chill', track: 'Song A', date: '2026-09-05', status: 'pending' });
  create(db, { account: MAX, platform: 'dailyplaylists', curator: 'Cur', playlist: 'Chill', track: 'Song A', date: '2026-09-05', status: 'accepted' });
}

test('twin merge + undo on a teammate Mac touches the right pitches (log names pitches by uid)', async () => {
  const owner = newMac('owner-tm');
  const lilly = newMac('lilly-tm');
  // Owner: an unrelated Delia pitch first, then Elias's twins (ids 2, 3).
  create(owner.db, { account: DELIA, curator: 'k0', date: '2026-08-01' });
  seedTwins(owner.db);
  // Lilly: her own Delia pitches take ids 1-3, so the owner's ids mean other pitches here.
  for (const c of ['l1', 'l2', 'l3']) create(lilly.db, { account: DELIA, curator: c, date: '2026-08-02' });
  const lillyDeliaBefore = byUid(lilly.db, DELIA);

  owner.db.exec('BEGIN');
  const sum = twin.applyPitchTwinMerge(owner.db, { now: NOW });
  owner.db.exec('COMMIT');
  assert.equal(sum.twinsRemoved, 1);
  const log = owner.db.prepare('SELECT * FROM pitch_twin_merge_log ORDER BY id').all();
  assert.equal(log.length, 2);
  for (const r of log) { assert.match(r.original_uid, UUID_RE); assert.match(r.group_base_uid, UUID_RE); }
  const baseUid = log.find((r) => r.role === 'base').original_uid;
  assert.equal(log.find((r) => r.role === 'twin').group_base_uid, baseUid);

  // Lilly receives the merged Max partition and (base edition) the log verbatim.
  await apply(lilly, publish(owner, MAX, 1, 'dev-owner'));
  const cols = Object.keys(log[0]);
  for (const r of log) lilly.db.prepare(`INSERT INTO pitch_twin_merge_log (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => r[c]));
  assert.deepEqual(byUid(lilly.db, MAX), byUid(owner.db, MAX));
  // The logged base id names one of Lilly's own Delia pitches here.
  const loggedBaseId = log.find((r) => r.role === 'base').group_base_id;
  assert.equal(lilly.db.prepare('SELECT account_id FROM pitch_submissions WHERE id = ?').get(loggedBaseId).account_id, DELIA);

  lilly.db.exec('BEGIN');
  const rev = twin.reversePitchTwinMerge(lilly.db);
  lilly.db.exec('COMMIT');
  owner.db.exec('BEGIN');
  twin.reversePitchTwinMerge(owner.db);
  owner.db.exec('COMMIT');
  assert.deepEqual(rev, { restored: 1, basesReset: 1 });
  assert.deepEqual(byUid(lilly.db, DELIA), lillyDeliaBefore, 'Lilly\'s own pitches untouched');
  assert.deepEqual(byUid(lilly.db, MAX), byUid(owner.db, MAX), 'undo restores the same pitches by uid');
  assert.equal(Object.keys(byUid(lilly.db, MAX)).length, 2);
  owner.db.close(); lilly.db.close();
});

test('upgrade backfill: deterministic across Macs whatever their ids, duplicates distinct, idempotent', () => {
  const a = newMac('bf-a');
  const b = newMac('bf-b');
  const rows = [
    { account: MAX, curator: 'a', date: '2026-09-01' },
    { account: MAX, curator: 'b', date: '2026-09-02' },
    // natural-key duplicates (NULL key columns are distinct in UNIQUE)
    { account: DELIA, curator: null, date: '2026-09-03', status: 'pending' },
    { account: DELIA, curator: null, date: '2026-09-03', status: 'accepted' },
  ];
  const ins = (db, p) => db.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status)
                                     VALUES (?, 'groover', ?, 'PL', 'Song', ?, ?)`).run(p.account, p.curator, p.date, p.status || 'pending');
  for (const p of rows) ins(a.db, p);
  ins(b.db, { account: DELIA, curator: 'pad', date: '2026-01-01' }); // shifts b's ids
  for (const p of rows.slice().reverse()) ins(b.db, p);

  const fa = pu.fillPitchUids(a.db);
  const fb = pu.fillPitchUids(b.db);
  assert.equal(fa.pitches, 4);
  assert.equal(fb.pitches, 5);
  const content = (db) => db.prepare("SELECT pitch_uid, account_id, curator_name, date_pitched, status FROM pitch_submissions WHERE curator_name IS NOT 'pad' ORDER BY pitch_uid").all().map((r) => ({ ...r }));
  assert.deepEqual(content(b.db), content(a.db));
  assert.equal(new Set(content(a.db).map((r) => r.pitch_uid)).size, 4);
  for (const r of content(a.db)) assert.match(r.pitch_uid, UUID_RE);
  assert.equal(a.db.prepare("SELECT pitch_uid FROM pitch_submissions WHERE curator_name = 'a'").get().pitch_uid,
    pu.backfillPitchUid({ account_id: MAX, platform_key: 'groover', curator_name: 'a', playlist_name: 'PL', track_title: 'Song', date_pitched: '2026-09-01' }));

  const before = content(a.db);
  assert.deepEqual(pu.fillPitchUids(a.db), { pitches: 0, log: 0 });
  assert.deepEqual(content(a.db), before);
  a.db.close(); b.db.close();
});

test('upgrade backfill of a pre-091 twin-merge log: twin uid derived, base resolved through this Mac\'s row', () => {
  const { db } = newMac('bf-log');
  const ins = db.prepare(`INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched, status)
                          VALUES (?, 'dailyplaylists', ?, 'Chill', 'Song A', '2026-09-05', ?)`);
  ins.run(MAX, 'Cur\nStandard', 'pending');
  ins.run(MAX, 'Cur', 'accepted');
  db.prepare("UPDATE pitch_submissions SET pitch_uid = NULL").run();
  // A merge logged before 091 (no uid columns filled, no pitch_uid in row_json).
  db.exec('BEGIN');
  twin.applyPitchTwinMerge(db, { now: NOW });
  db.exec('COMMIT');
  db.prepare('UPDATE pitch_twin_merge_log SET original_uid = NULL, group_base_uid = NULL').run();
  const r1 = pu.fillPitchUids(db);
  assert.equal(r1.pitches, 1);
  const log = db.prepare('SELECT role, repair, original_id, original_uid, group_base_uid FROM pitch_twin_merge_log ORDER BY id').all();
  const live = db.prepare('SELECT pitch_uid FROM pitch_submissions').get().pitch_uid;
  const base = log.find((r) => r.role === 'base');
  const tw = log.find((r) => r.role === 'twin');
  assert.equal(base.original_uid, live);
  assert.equal(base.group_base_uid, live);
  assert.equal(tw.group_base_uid, live);
  assert.equal(tw.original_uid, pu.uuidv5(JSON.stringify(['twin-log', tw.repair, tw.original_id])));
  assert.deepEqual(pu.fillPitchUids(db), { pitches: 0, log: 0 });
  db.close();
});
