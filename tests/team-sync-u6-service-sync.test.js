'use strict';

// PLAN-TEAM-SYNC U6: service publisher + receiver + host wiring, against a fake
// relay (0010-0013 semantics) and real SQLite copies of one migrated template.
// Pins: catch-up gate (review F2), publish + retries, stale resume (plan pin 4),
// receiver verification (sha, RECORDED sender signature, head match; review F2:
// a revoked sender's committed head stays valid),
// artist ordering, two senders on one reader (pin 10), self heads, the writer
// Mac receiving (finding 2), format-1 refusal after cutover, pin 16, flag off.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('ts-u6');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const build = require('../electron/v2/sync/edition-build');
const svcBuild = require('../electron/v2/sync/service-edition-build');
const { signEdition } = require('../electron/v2/sync/edition-signature');
const { createServiceReceiver, codeOf } = require('../electron/v2/sync/service-receiver');
const { createServicePublisher } = require('../electron/v2/sync/service-publisher');
const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { createFakeServiceRelay } = require('./helpers/fake-service-relay');

const NOW = '2026-10-19T12:00:00.000Z';
const MAX = 'acc-mel';
const DELIA = 'acc-delia';
const J = '{}';
const TEMPLATE = path.join(BASE, 'template.sqlite');
bootstrap(TEMPLATE);
closeDatabase();

// ---- seeding (same shapes as the U4 tests) ------------------------------------------
function seedArtist(db, id, name) {
  db.prepare('INSERT OR IGNORE INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(id, name, NOW, NOW);
}
function seedRelease(db, { id, account, title, key }) {
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, account, title, key || `title:${title.toLowerCase()}`, J, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
}
function point(db, { release, account, platform, at, streams }) {
  db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, payload_json, account_id)
              VALUES (?, ?, ?, ?, ?, ?)`).run(release, platform, at, streams, J, account);
}
function snap(db, { account, platform, date, followers }) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform, date, `${date}T10:00:00.000Z`, followers, J);
}
function post(db, { account, platform, ext }) {
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(account, platform, platform, ext, `${account}:${platform}:${ext}`, NOW, J);
}
function seedTeam(db, { artists = true } = {}) {
  if (!artists) return;
  seedArtist(db, MAX, 'Elias');
  seedArtist(db, DELIA, 'Delia');
  seedRelease(db, { id: 'rel-mel-1', account: MAX, title: 'Song A' });
  post(db, { account: MAX, platform: 'instagram', ext: 'p1' });
  snap(db, { account: MAX, platform: 'instagram', date: '2026-10-01', followers: 500 });
  snap(db, { account: MAX, platform: 'spotify', date: '2026-10-01', followers: 50 });
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: '2026-10-01', streams: 100 });
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'applemusic', at: '2026-10-01', streams: 40 });
}
function captureSpotify(db, { day, streams, newRelease = null }) {
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'spotify', at: day, streams });
  snap(db, { account: MAX, platform: 'spotify', date: day, followers: streams });
  if (newRelease) {
    seedRelease(db, { id: newRelease, account: MAX, title: `New ${newRelease}` });
    point(db, { release: newRelease, account: MAX, platform: 'spotify', at: day, streams: 7 });
  }
}
function captureApple(db, { day, streams }) {
  point(db, { release: 'rel-mel-1', account: MAX, platform: 'applemusic', at: day, streams });
}

// ---- the team ----------------------------------------------------------------------
let n = 0;
function team({ withEnv = true } = {}) {
  // Review F3: service editions need both flags.
  if (withEnv) { process.env.SA_SERVICE_EDITIONS = '1'; process.env.SA_TEAM_CAPTURE = '1'; }
  const keys = { owner: generateDeviceKeys('owner'), zoe: generateDeviceKeys('zoe'), boss: generateDeviceKeys('boss') };
  const devices = {};
  for (const [name, k] of Object.entries(keys)) devices[`inst-${name}`] = { id: k.deviceId, publicKey: k.signPub, writer: name === 'owner', revoked: false, streaming: true };
  const relay = createFakeServiceRelay({ devices });
  return { relay, keys };
}
async function serverArtist(t, accountId = MAX) {
  const r = await t.relay.rpc('edition_artist_ensure', { p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_local_ref: accountId, p_display_name: accountId });
  return r.artist_id;
}

function mac(t, name, artistId, { artists = true } = {}) {
  const file = path.join(BASE, `${name}-${++n}.sqlite`);
  fs.copyFileSync(TEMPLATE, file);
  fs.chmodSync(file, 0o644);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  seedTeam(db, { artists });
  const k = t.keys[name];
  const ctx = { signedIn: true, orgId: t.relay.orgId, installId: `inst-${name}`, deviceId: k.deviceId, isWriter: name === 'owner', role: name === 'owner' ? 'writer' : 'reader' };
  const work = path.join(BASE, `work-${name}-${n}`);
  const map = new Map([[artistId, MAX]]);
  const receiver = createServiceReceiver({
    relay: t.relay, getContext: async () => ctx, getDb: () => db, statePath: path.join(work, 'svc-reader.json'),
    resolveAccountId: async (aid, hint) => {
      if (!map.has(aid)) return null;
      // An artist row only counts once the base edition put it on this Mac.
      if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(map.get(aid))) return null;
      return map.get(aid) === hint ? hint : 'mismatch';
    },
  });
  const publisher = createServicePublisher({
    relay: t.relay, getContext: async () => ctx, getSigningKey: async () => k.signPrivPkcs8,
    sourceDbPath: file, getDb: () => db, workDir: path.join(work, 'svc-out'), receiver,
  });
  return { name, file, db, ctx, receiver, publisher, work, map };
}

// A minimal lease object with the U5 manager's runCommit contract.
async function lease(t, m, artistId, service = 'spotify') {
  const a = await t.relay.rpc('capture_lease_acquire', { p_org_id: t.relay.orgId, p_install_id: m.ctx.installId, p_service: service, p_artist_id: artistId, p_kind: 'capture' });
  const l = { orgId: t.relay.orgId, service, artistId, accountId: MAX, leaseId: a.lease_id, fence: a.fence };
  return {
    ...l,
    current: () => l,
    async runCommit(fn) {
      try { return { ok: true, value: await fn(l) }; } catch (e) { return { ok: false, code: codeOf(e) || e.code, error: e.message }; }
    },
  };
}

function partHash(m, service = 'spotify') { return svcBuild.servicePartitionHash(m.db, MAX, service).content_hash; }
function socialRows(db) {
  return JSON.stringify({
    posts: db.prepare('SELECT * FROM posts ORDER BY rowid').all(),
    snaps: db.prepare("SELECT * FROM daily_snapshots WHERE platform_key NOT IN ('spotify') ORDER BY rowid").all(),
    releases: db.prepare('SELECT id, canonical_key FROM releases ORDER BY id').all(),
  });
}
function svcCommits(t) { return t.relay.log.filter((l) => /:spotify$|:apple$/.test(l.partition_key)); }

// ---------------------------------------------------------------------------------------
test('publish: catch-up, commit under the lease, every Mac (writer included) applies; the sender records self', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const owner = mac(t, 'owner', aid);
  const zoe = mac(t, 'zoe', aid);
  const boss = mac(t, 'boss', aid);
  const ownerSocial = socialRows(owner.db);

  const l = await lease(t, zoe, aid);
  const cu = await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l });
  assert.deepEqual([cu.ok, cu.status, cu.seq], [true, 'no_head', 0]);
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 130, newRelease: 'rel-zoe-new' });
  const r = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.status, 'committed');
  assert.equal(r.seq, 1);
  assert.equal(r.selfRecord, 'self');
  const head = t.relay.heads.get(`artist:${aid}:spotify`);
  assert.equal(head.lease_id, l.leaseId);
  assert.equal(head.fence, l.fence);
  assert.equal(head.object_path, `${t.relay.orgId}/${aid}/svc-spotify-1.sae`);
  assert.equal(zoe.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get().applied_seq, 1);

  // The OWNER (evidence writer) receives it too (finding 2), and so does the boss.
  const ro = await owner.receiver.checkNow();
  assert.equal(ro.status, 'ok', JSON.stringify(ro));
  assert.deepEqual(ro.results.map((x) => x.status), ['applied']);
  const rb = await boss.receiver.checkNow();
  assert.deepEqual(rb.results.map((x) => x.status), ['applied']);
  assert.equal(partHash(owner), partHash(zoe));
  assert.equal(partHash(boss), partHash(zoe));
  // Social rows and the Apple partition of the owner are untouched (new release ensured by ref).
  assert.equal(socialRows(owner.db).replace(/,\{"id":"rel-zoe-new"[^}]*\}/, ''), ownerSocial);
  // UI state per partition.
  const st = owner.receiver.status().byPartition['artist:acc-mel:spotify'];
  assert.equal(st.appliedSeq, 1);
  assert.equal(st.senderDeviceId, t.keys.zoe.deviceId);
  assert.ok(st.capturedAt && st.committedAt && st.appliedAt);
  assert.equal(st.lastError, null);
  // The sender's own receiver: a no-op on its own head.
  const rz = await zoe.receiver.checkNow();
  assert.ok(['unchanged', 'self'].includes(rz.results[0].status), JSON.stringify(rz));
  assert.equal(partHash(zoe), partHash(owner));
  // Nothing new -> no second commit.
  const again = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(again.status, 'unchanged');
  assert.equal(svcCommits(t).length, 1);
});

test('gates: no lease, flag off, and no catch-up each refuse before any relay call', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const before = t.relay.calls.length;
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX })).code, 'E_SERVICE_NO_LEASE');
  const l = await lease(t, zoe, aid);
  const afterLease = t.relay.calls.length;
  const r = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(r.code, 'E_SERVICE_NOT_CAUGHT_UP');
  assert.equal(t.relay.calls.length, afterLease, 'no relay call without a catch-up');
  // A lease on another artist than this account's server artist: refused.
  const rx = createServiceReceiver({ relay: t.relay, getContext: async () => zoe.ctx, getDb: () => zoe.db, statePath: path.join(zoe.work, 'rx.json'),
    resolveAccountId: async () => MAX, resolveArtistId: async () => aid });
  assert.equal((await rx.catchUp({ service: 'spotify', accountId: MAX, artistId: '00000000-0000-4000-8000-000000000000', lease: l })).code, 'E_SERVICE_LEASE_MISMATCH');
  // A catch-up under ANOTHER lease does not count.
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: { leaseId: 'other', fence: 99 } });
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l })).code, 'E_SERVICE_NOT_CAUGHT_UP');
  process.env.SA_SERVICE_EDITIONS = '0';
  try {
    const mark = t.relay.calls.length;
    assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l })).code, 'E_SERVICE_EDITIONS_OFF');
    assert.equal((await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l })).code, 'E_SERVICE_EDITIONS_OFF');
    assert.equal((await zoe.receiver.checkNow()).reason, 'service_editions_off');
    assert.equal(t.relay.calls.length, mark, 'flag off: no relay call at all');
  } finally { process.env.SA_SERVICE_EDITIONS = '1'; }
  assert.ok(before <= afterLease);
  assert.equal(svcCommits(t).length, 0);
});

test('F2: a refused catch-up apply refuses the publish; N+1 is never overwritten by N+2', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const boss = mac(t, 'boss', aid);
  // Zoe shares seq 1, which brings a NEW release 'rel-new'.
  const lz = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lz });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 130, newRelease: 'rel-new' });
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lz })).status, 'committed');
  t.relay.expireLease('spotify');
  const head1 = { ...t.relay.heads.get(`artist:${aid}:spotify`) };

  // On the boss's Mac 'rel-new' is a DIFFERENT release: the catch-up apply clashes.
  seedRelease(boss.db, { id: 'rel-new', account: MAX, title: 'Something else', key: 'upc:123' });
  const lb = await lease(t, boss, aid);
  const cu = await boss.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lb });
  assert.equal(cu.ok, false);
  assert.equal(cu.code, 'E_SERVICE_REF_CLASH');
  captureSpotify(boss.db, { day: '2026-10-03', streams: 999 });
  const r = await boss.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lb });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_SERVICE_NOT_CAUGHT_UP');
  assert.match(r.message, /E_SERVICE_REF_CLASH/);
  assert.deepEqual(t.relay.heads.get(`artist:${aid}:spotify`), head1, 'the head is untouched');
  assert.equal(svcCommits(t).length, 1);
  assert.equal(boss.receiver.status().catchUps['artist:acc-mel:spotify'].code, 'E_SERVICE_REF_CLASH');

  // No artist on this Mac: the catch-up waits (E_SERVICE_NO_ARTIST) and the publish is refused too.
  const lone = mac(t, 'boss', aid, { artists: false });
  t.relay.expireLease('spotify');
  const ll = await lease(t, lone, aid);
  const cu2 = await lone.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: ll });
  assert.equal(cu2.code, 'E_SERVICE_NO_ARTIST');
  assert.equal((await lone.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: ll })).code, 'E_SERVICE_NOT_CAUGHT_UP');
});

test('pin 4 stale resume: the lost holder is refused, the log has one N+1, its receiver converges to N+1', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const a = mac(t, 'zoe', aid);
  const b = mac(t, 'boss', aid);
  // Head N = 1 from A, applied on B.
  let la = await lease(t, a, aid);
  await a.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: la });
  captureSpotify(a.db, { day: '2026-10-02', streams: 110 });
  assert.equal((await a.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: la })).seq, 1);
  t.relay.expireLease('spotify');
  la = await lease(t, a, aid);
  await a.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: la });
  // A imports locally, then sleeps 7 min: the server lets the lease die.
  captureSpotify(a.db, { day: '2026-10-03', streams: 555 });
  t.relay.expireLease('spotify');

  // Variant 1: nobody else committed yet. The server refuses the commit: E_LEASE_LOST.
  const r1 = await a.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: la });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'E_LEASE_LOST');
  assert.equal(fs.existsSync(path.join(a.work, 'svc-out', 'pending', 'artist_acc-mel_spotify.json')), false, 'no journal survives a lost lease');

  // B acquires (fence + 1), catches up to N, captures and commits N+1.
  const lb = await lease(t, b, aid);
  assert.ok(lb.fence > la.fence);
  assert.equal((await b.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lb })).status, 'applied');
  captureSpotify(b.db, { day: '2026-10-03', streams: 777 });
  const rb = await b.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lb });
  assert.equal(rb.seq, 2, JSON.stringify(rb));

  // Variant 2: A wakes and tries again with base N: refused, never recorded twice.
  const r2 = await a.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: la });
  assert.equal(r2.ok, false);
  assert.ok(['E_SERVICE_BASE_STALE', 'E_LEASE_LOST'].includes(r2.code), r2.code);
  assert.equal(t.relay.log.filter((x) => x.partition_key === `artist:${aid}:spotify` && x.seq === 2).length, 1);
  // A's receiver applies N+1, which REPLACES A's stale local rows.
  assert.notEqual(partHash(a), partHash(b));
  const ra = await a.receiver.checkNow();
  assert.ok(ra.results.some((x) => x.status === 'applied'), JSON.stringify(ra));
  assert.equal(partHash(a), partHash(b));
  assert.equal(a.db.prepare("SELECT COUNT(*) AS n FROM release_metric_points WHERE streams = 555").get().n, 0);
});

test('retries: a lost commit reply replays; a failed upload resumes the same bytes; another lease drops the journal', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const owner = mac(t, 'owner', aid);
  const l = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 120 });
  t.relay.dropReplyOnce = 'service_edition_commit';
  const r1 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(r1.code, 'E_RELAY_OFFLINE');
  assert.equal(zoe.publisher.status().partitions['artist:acc-mel:spotify'].pending, true);
  const r2 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(r2.status, 'replayed', JSON.stringify(r2));
  assert.equal(r2.seq, 1);
  assert.equal(svcCommits(t).length, 1);

  // An upload failure: journal kept; the next call (same lease) commits it.
  captureSpotify(zoe.db, { day: '2026-10-03', streams: 140 });
  t.relay.failNext('upload:editions', 'E_RELAY_OFFLINE');
  const r3 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(r3.code, 'E_RELAY_OFFLINE');
  const pend = JSON.parse(fs.readFileSync(path.join(zoe.work, 'svc-out', 'pending', 'artist_acc-mel_spotify.json'), 'utf8'));
  const r4 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  assert.equal(r4.status, 'committed');
  assert.equal(r4.seq, 2);
  assert.equal(r4.sha256, pend.sha256, 'the journalled bytes, not a rebuild');

  // A commit that failed in transit under lease 1 is dropped once a NEW lease publishes.
  captureSpotify(zoe.db, { day: '2026-10-04', streams: 150 });
  t.relay.failOnce = { service_edition_commit: 'E_RELAY_OFFLINE' };
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l })).code, 'E_RELAY_OFFLINE');
  const stale = JSON.parse(fs.readFileSync(path.join(zoe.work, 'svc-out', 'pending', 'artist_acc-mel_spotify.json'), 'utf8'));
  t.relay.expireLease('spotify');
  const l2 = await lease(t, zoe, aid);
  // The catch-up drops the unshared local rows (§3.6: capture again).
  assert.equal((await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l2 })).status, 'applied');
  assert.equal(zoe.db.prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE streams = 150').get().n, 0);
  captureSpotify(zoe.db, { day: '2026-10-05', streams: 160 });
  const r5 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l2 });
  assert.equal(r5.status, 'committed');
  assert.equal(r5.seq, 3);
  assert.notEqual(r5.sha256, stale.sha256);
  assert.equal(t.relay.heads.get(`artist:${aid}:spotify`).fence, l2.fence);
  await owner.receiver.checkNow();
  assert.equal(partHash(owner), partHash(zoe));
});

test('receiver refusals: sha, recorded sender signature, head mismatch; nothing applied, offered again', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const owner = mac(t, 'owner', aid);
  const l = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 120 });
  await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  const pk = `artist:${aid}:spotify`;
  const before = partHash(owner);
  const head = t.relay.heads.get(pk);
  const once = async (mutate, code) => {
    const undo = mutate();
    const r = await owner.receiver.checkNow();
    assert.equal(r.results[0].status, 'refused');
    assert.equal(r.results[0].code, code);
    assert.equal(partHash(owner), before);
    assert.equal(owner.receiver.status().cursor, null, 'the cursor stays before a refused head');
    undo();
  };
  const key = `editions/${head.object_path}`;
  const bytes = t.relay.objects.get(key);
  await once(() => { t.relay.objects.set(key, Buffer.concat([bytes, Buffer.from([0])])); return () => t.relay.objects.set(key, bytes); }, 'E_EDITION_HASH');
  // Signed by the owner's key while the head names Zoe's device: refused.
  await once(() => { const sig = head.signature; head.signature = signEdition(bytes, t.keys.owner.signPrivPkcs8); return () => { head.signature = sig; }; }, 'E_EDITION_SIGNATURE');
  // The key recorded on the head at commit is the one checked.
  await once(() => { const pub = head.sender_public_key; head.sender_public_key = t.keys.boss.signPub; return () => { head.sender_public_key = pub; }; }, 'E_EDITION_SIGNATURE');
  // Tampered object whose head sha was ALSO swapped: hash passes, recorded key refuses it.
  await once(() => {
    const sha0 = head.sha256;
    const evil = Buffer.concat([bytes, Buffer.from([1])]);
    t.relay.objects.set(key, evil);
    head.sha256 = require('crypto').createHash('sha256').update(evil).digest('hex');
    return () => { t.relay.objects.set(key, bytes); head.sha256 = sha0; };
  }, 'E_EDITION_SIGNATURE');
  await once(() => { const f = head.fence; head.fence = f + 5; return () => { head.fence = f; }; }, 'E_EDITION_HEAD_MISMATCH');
  // The manifest's artist is not the head's artist on this Mac.
  await once(() => { owner.map.set(aid, DELIA); return () => owner.map.set(aid, MAX); }, 'E_EDITION_HEAD_MISMATCH');
  const ok = await owner.receiver.checkNow();
  assert.equal(ok.results[0].status, 'applied');
  assert.equal(partHash(owner), partHash(zoe));
});

test('review F2: a revoked sender\'s committed head stays valid; teammates catch up to it and publish N+1; the revoked device commits nothing', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const lilly = mac(t, 'zoe', aid);
  const owner = mac(t, 'owner', aid);
  const boss = mac(t, 'boss', aid);
  const pk = `artist:${aid}:spotify`;
  // Lilly captures Elias x Spotify seq 1, then her lease ends.
  const ll = await lease(t, lilly, aid);
  assert.equal((await lilly.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: ll })).ok, true);
  captureSpotify(lilly.db, { day: '2026-10-02', streams: 120 });
  const r1 = await lilly.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: ll });
  assert.equal(r1.status, 'committed');
  assert.equal(r1.seq, 1);
  await t.relay.rpc('capture_lease_release', { p_org_id: t.relay.orgId, p_install_id: 'inst-zoe', p_lease_id: ll.leaseId, p_reason: 'done' });

  // Lilly leaves the team: device revoked, no longer streaming, key rotated.
  const dev = t.relay.devices.get('inst-zoe');
  dev.revoked = true; dev.streaming = false; dev.publicKey = t.keys.boss.signPub;

  // The boss catches up to Lilly's seq 1, then captures and publishes seq 2.
  const lb = await lease(t, boss, aid);
  const cb = await boss.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lb });
  assert.equal(cb.ok, true, JSON.stringify(cb));
  assert.equal(cb.seq, 1);
  assert.equal(partHash(boss), partHash(lilly));
  captureSpotify(boss.db, { day: '2026-10-03', streams: 140 });
  const r2 = await boss.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lb });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.seq, 2);
  await t.relay.rpc('capture_lease_release', { p_org_id: t.relay.orgId, p_install_id: 'inst-boss', p_lease_id: lb.leaseId, p_reason: 'done' });

  // The owner's receiver applies both without E_EDITION_WRITER_INACTIVE, then
  // the owner captures seq 3 over them.
  const ro = await owner.receiver.checkNow();
  assert.equal(ro.status, 'ok', JSON.stringify(ro));
  assert.equal(partHash(owner), partHash(boss));
  const lo = await lease(t, owner, aid);
  const co = await owner.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lo });
  assert.equal(co.ok, true, JSON.stringify(co));
  assert.equal(co.seq, 2);
  captureSpotify(owner.db, { day: '2026-10-04', streams: 160 });
  const r3 = await owner.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lo });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.equal(r3.seq, 3);
  assert.equal(t.relay.heads.get(pk).sender_device_id, t.keys.owner.deviceId);

  // Revoked Lilly can neither lock nor commit anything new.
  await assert.rejects(t.relay.rpc('capture_lease_acquire', { p_org_id: t.relay.orgId, p_install_id: 'inst-zoe', p_service: 'spotify', p_artist_id: aid, p_kind: 'capture' }), /E_LEASE_NOT_PERMITTED/);
  captureSpotify(lilly.db, { day: '2026-10-05', streams: 999 });
  const rl = await lilly.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: ll });
  assert.equal(rl.ok, false, JSON.stringify(rl));
  assert.equal(t.relay.heads.get(pk).seq, 3);
  assert.equal(svcCommits(t).length, 3);
});

test('ordering: a service head waits for its artist (E_SERVICE_NO_ARTIST) and applies once the base lands', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const fresh = mac(t, 'boss', aid, { artists: false });
  const l = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 120 });
  await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });
  const r1 = await fresh.receiver.checkNow();
  assert.equal(r1.results[0].code, 'E_SERVICE_NO_ARTIST');
  const st = fresh.receiver.status().partitions[`artist:${aid}:spotify`];
  assert.equal(st.waiting, 'artist');
  assert.equal(fresh.db.prepare('SELECT COUNT(*) AS n FROM release_metric_points').get().n, 0);
  seedTeam(fresh.db); // the owner's base edition arrived
  const r2 = await fresh.receiver.checkNow();
  assert.equal(r2.results[0].status, 'applied');
  assert.equal(partHash(fresh), partHash(zoe));
  assert.equal(fresh.receiver.status().partitions[`artist:${aid}:spotify`].waiting, null);
});

test('pin 10: one reader merges Elias x Spotify from Zoe and Elias x Apple from the owner', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const owner = mac(t, 'owner', aid);
  const boss = mac(t, 'boss', aid);
  const lz = await lease(t, zoe, aid, 'spotify');
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lz });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 321 });
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lz })).status, 'committed');
  const lo = await lease(t, owner, aid, 'apple');
  await owner.receiver.catchUp({ service: 'apple', accountId: MAX, artistId: aid, lease: lo });
  captureApple(owner.db, { day: '2026-10-02', streams: 77 });
  const ro = await owner.publisher.publishServiceCapture({ service: 'apple', accountId: MAX, lease: lo });
  assert.equal(ro.status, 'committed', JSON.stringify(ro));
  const rb = await boss.receiver.checkNow();
  assert.deepEqual(rb.results.map((x) => x.status).sort(), ['applied', 'applied']);
  assert.equal(partHash(boss, 'spotify'), partHash(zoe, 'spotify'));
  assert.equal(partHash(boss, 'apple'), partHash(owner, 'apple'));
  // Each sender then receives the other's partition.
  await zoe.receiver.checkNow();
  await owner.receiver.checkNow();
  assert.equal(partHash(zoe, 'apple'), partHash(owner, 'apple'));
  assert.equal(partHash(owner, 'spotify'), partHash(zoe, 'spotify'));
  const sum = (db) => db.prepare("SELECT SUM(streams) AS s FROM release_metric_points WHERE account_id = 'acc-mel'").get().s;
  assert.equal(sum(boss.db), sum(zoe.db));
  assert.equal(sum(owner.db), sum(zoe.db));
});

// ---- base receiver: format-1 after cutover, pin 16 ---------------------------------------
async function publishBase(t, owner, aid, format) {
  const r = build.buildEdition({ sourceDbPath: owner.file, partition: build.artistPartition(MAX), outDir: path.join(owner.work, `base-${format}-${++n}`), format, now: NOW });
  const bytes = fs.readFileSync(r.filePath);
  const seq = r.seq;
  build.recordBuiltEdition(owner.db, r);
  const objectPath = `${t.relay.orgId}/${aid}/${seq}.sae`;
  await t.relay.storage.upload('editions', objectPath, bytes, { upsert: false });
  await t.relay.rpc('edition_commit', {
    p_org_id: t.relay.orgId, p_install_id: 'inst-owner', p_partition_key: `artist:${aid}`, p_seq: seq, p_object_path: objectPath,
    p_sha256: r.sha256, p_size_bytes: r.sizeBytes, p_signature: signEdition(bytes, t.keys.owner.signPrivPkcs8),
    p_manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} },
  });
}
function baseReceiver(t, m) {
  return createEditionReceiver({
    relay: t.relay, getDb: () => m.db, statePath: path.join(m.work, `base-reader-${++n}.json`),
    getContext: async () => ({ signedIn: true, orgId: t.relay.orgId, deviceId: m.ctx.deviceId, isWriter: false, role: 'reader' }),
  });
}

test('after cutover a format-1 base edition is refused (it would wipe service rows); pin 16; flag off unchanged', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const owner = mac(t, 'owner', aid);
  const zoe = mac(t, 'zoe', aid);
  const boss = mac(t, 'boss', aid);
  const lz = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lz });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 4321 });
  await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lz });
  await boss.receiver.checkNow();
  const svcBefore = partHash(boss);
  // A stale owner build publishes format 1.
  await publishBase(t, owner, aid, 1);
  const br = baseReceiver(t, boss);
  const r = await br.checkNow();
  // Pin 16: the format-1 feed never offers the service head.
  assert.ok(r.results.every((x) => !/:spotify$/.test(x.partition)), JSON.stringify(r.results));
  const artist = r.results.find((x) => x.partition === `artist:${aid}`);
  assert.equal(artist.status, 'refused');
  assert.equal(artist.code, 'E_EDITION_FORMAT_DOWNGRADE');
  assert.equal(partHash(boss), svcBefore, 'service rows untouched');
  assert.equal(boss.db.prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE streams = 4321').get().n, 1);

  // A format-2 base applies and keeps the service rows.
  await publishBase(t, owner, aid, 2);
  const r2 = await br.checkNow();
  assert.equal(r2.results.find((x) => x.partition === `artist:${aid}`).status, 'applied', JSON.stringify(r2));
  assert.equal(partHash(boss), svcBefore);

  // Flag off: the guard never runs (pre-U6 behaviour: format 1 applies).
  process.env.SA_SERVICE_EDITIONS = '0';
  try {
    const t2 = team({ withEnv: false });
    const aid2 = await serverArtist(t2);
    const o2 = mac(t2, 'owner', aid2);
    const b2 = mac(t2, 'boss', aid2);
    b2.db.prepare("INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, content_hash) VALUES ('artist:acc-mel:spotify', 1, ?, 'x', 'x')").run(NOW);
    await publishBase(t2, o2, aid2, 1);
    const r3 = await baseReceiver(t2, b2).checkNow();
    assert.equal(r3.results.find((x) => x.partition === `artist:${aid2}`).status, 'applied');
  } finally { process.env.SA_SERVICE_EDITIONS = '1'; }
});

// Release 18 sync-wire fix 1: before the team cutover the only service partitions
// anywhere are the writer's own seed copies. A format-1 base from that same writer
// applies over them (a partial seed run must not freeze the artist's social numbers
// on every reader); once this Mac applied a format-2 base of the artist, a format-1
// base is refused again (the writer lost its cutover record), in words that say how
// to recover.
test('fix 1: a format-1 base over the writer’s own seed copies applies; after a format-2 base it is refused, naming the recovery', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const owner = mac(t, 'owner', aid);
  const boss = mac(t, 'boss', aid);
  const lo = await lease(t, owner, aid);
  await owner.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: lo });
  captureSpotify(owner.db, { day: '2026-10-02', streams: 4321 });
  const pub = await owner.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: lo });
  assert.equal(pub.status, 'committed', JSON.stringify(pub));
  await boss.receiver.checkNow();
  assert.equal(partHash(boss), partHash(owner), 'the seed copy arrived');
  const svcBefore = partHash(boss);
  const sender = JSON.parse(boss.db.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get().as_of_json).__sender;
  assert.equal(sender, owner.ctx.deviceId, 'sent by the writer itself');

  // The writer's social sweep, then a format-1 base (it has not cut over yet).
  snap(owner.db, { account: MAX, platform: 'instagram', date: '2026-10-03', followers: 777 });
  await publishBase(t, owner, aid, 1);
  const br = baseReceiver(t, boss);
  const r1 = await br.checkNow();
  const a1 = r1.results.find((x) => x.partition === `artist:${aid}`);
  assert.equal(a1.status, 'applied', JSON.stringify(r1));
  assert.equal(boss.db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE followers = 777').get().n, 1, 'social numbers keep arriving');
  assert.equal(partHash(boss), svcBefore, 'the seed copy and the format-1 rows are the same rows');

  // Cut over: a format-2 base applies.
  await publishBase(t, owner, aid, 2);
  const r2 = await br.checkNow();
  assert.equal(r2.results.find((x) => x.partition === `artist:${aid}`).status, 'applied', JSON.stringify(r2));

  // The writer loses its record and builds format 1 again: refused, nothing changes.
  snap(owner.db, { account: MAX, platform: 'instagram', date: '2026-10-04', followers: 888 });
  await publishBase(t, owner, aid, 1);
  const r3 = await br.checkNow();
  const a3 = r3.results.find((x) => x.partition === `artist:${aid}`);
  assert.equal(a3.status, 'refused', JSON.stringify(r3));
  assert.equal(a3.code, 'E_EDITION_FORMAT_DOWNGRADE');
  assert.equal(boss.db.prepare('SELECT COUNT(*) AS n FROM daily_snapshots WHERE followers = 888').get().n, 0);
  assert.equal(partHash(boss), svcBefore);
  const err = br.status().partitions[`artist:${aid}`].lastError;
  const words = typeof err === 'string' ? err : JSON.stringify(err);
  assert.match(words, /update Fanmetrics and run Settings › Team › Streaming history › Publish again/);
  assert.doesNotMatch(words, /writer Mac needs updating/);
});

// ---- the real U5 lease manager -----------------------------------------------------------
test('publishServiceCapture runs inside the U5 manager\'s runCommit; a locally lost lease never reaches the relay', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  let mono = 0;
  const noop = () => ({ unref() {} });
  const mgr = createCaptureLeaseManager({
    relay: t.relay, getContext: async () => zoe.ctx,
    clock: { now: () => Date.parse(NOW) + mono, monotonic: () => mono },
    timers: { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} },
  });
  const a = await mgr.acquire({ service: 'spotify', accountId: MAX, artistId: aid });
  assert.equal(a.ok, true, JSON.stringify(a));
  const cur = mgr.current();
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: cur });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 120 });
  const r = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: mgr });
  assert.equal(r.status, 'committed', JSON.stringify(r));
  // 7 minutes without an OK beat: lost locally; no relay call for the publish.
  captureSpotify(zoe.db, { day: '2026-10-03', streams: 130 });
  mono += 7 * 60 * 1000;
  const mark = t.relay.calls.filter((c) => /service_edition_commit|heads_since_v2/.test(c)).length;
  const r2 = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: mgr });
  assert.equal(r2.ok, false);
  assert.ok(['E_LEASE_LOST', 'E_LEASE_NONE'].includes(r2.code), r2.code);
  assert.equal(t.relay.calls.filter((c) => /service_edition_commit|heads_since_v2/.test(c)).length, mark);
  assert.equal(svcCommits(t).length, 1);
  mgr.dispose && mgr.dispose();
});

// ---- host wiring ---------------------------------------------------------------------------
function syncService(t, m, env) {
  return createEditionSyncService({
    relay: t.relay,
    getIdentity: async () => ({ signedIn: true, orgId: t.relay.orgId, installId: m.ctx.installId }),
    getSigningKey: async () => t.keys[m.name].signPrivPkcs8,
    sourceDbPath: m.file,
    getDb: () => m.db,
    userDataDir: path.join(m.work, `ud-${++n}`),
    workDir: path.join(m.work, `editions-${n}`),
    quietMs: 10 * 60 * 60 * 1000,
    minIntervalMs: 10 * 60 * 60 * 1000,
    env,
  });
}

test('host: the WRITER Mac runs the service receiver; with the environment pair off nothing is added', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const owner = mac(t, 'owner', aid);
  const zoe = mac(t, 'zoe', aid);
  const l = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 222 });
  await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l });

  const svc = syncService(t, owner, { SA_SERVICE_EDITIONS: '1', SA_TEAM_CAPTURE: '1' });
  assert.ok(svc.serviceEditions);
  await svc.start();
  try {
    assert.equal(await svc.role(), 'writer');
    assert.equal(await svc.serviceEditions.resolveArtistId(MAX), aid);
    const r = await svc.serviceEditions.checkNow();
    assert.ok(r.results.some((x) => x.status === 'applied'), JSON.stringify(r));
    assert.equal(partHash(owner), partHash(zoe));
    const st = svc.status();
    assert.equal(st.serviceEditions.receiver.byPartition['artist:acc-mel:spotify'].appliedSeq, 1);
  } finally { await svc.stop(); }

  // Release 18 fix round 3: with no environment the receive side is always
  // there (whatever the capture switch says); only the explicit environment
  // pair turns it off (dev and tests).
  const noEnv = syncService(t, mac(t, 'owner', aid), {});
  assert.ok(noEnv.serviceEditions, 'no environment: the service receiver exists');
  const off = syncService(t, mac(t, 'owner', aid), { SA_SERVICE_EDITIONS: '0', SA_TEAM_CAPTURE: '0' });
  assert.equal(off.serviceEditions, undefined);
  assert.equal(Object.hasOwn(off.status(), 'serviceEditions'), false);
});

test('U7 seams: publishNow(partition, commit ctx) and catchUpPartition(partition, lease) via the host', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const owner = mac(t, 'owner', aid);
  const svc = syncService(t, zoe, { SA_SERVICE_EDITIONS: '1', SA_TEAM_CAPTURE: '1' });
  await svc.start();
  try {
    const l = await lease(t, zoe, aid);
    const ctxLease = { orgId: t.relay.orgId, service: 'spotify', artistId: aid, leaseId: l.leaseId, fence: l.fence, accountId: MAX };
    // Not caught up yet: refused.
    const r0 = await svc.serviceEditions.publishNow('artist:acc-mel:spotify', ctxLease);
    assert.equal(r0.ok, false);
    assert.equal(r0.code, 'E_SERVICE_NOT_CAUGHT_UP');
    assert.ok(r0.error);
    const cu = await svc.serviceEditions.catchUpPartition('artist:acc-mel:spotify', ctxLease);
    assert.equal(cu.status, 'no_head');
    captureSpotify(zoe.db, { day: '2026-10-02', streams: 999 });
    const r = await svc.serviceEditions.publishNow('artist:acc-mel:spotify', ctxLease);
    assert.equal(r.status, 'committed', JSON.stringify(r));
    await assert.rejects(svc.serviceEditions.catchUpPartition('artist:acc-mel', ctxLease), (e) => e.code === 'E_EDITION_ARGS');
    assert.equal((await svc.serviceEditions.publishNow('nonsense', ctxLease)).code, 'E_EDITION_ARGS');
  } finally { await svc.stop(); }
  await owner.receiver.checkNow();
  assert.equal(partHash(owner), partHash(zoe));
});

// ---- recovery: a freshly rebuilt (empty) team server ---------------------------------
// Local applied seq > 0 but the server has no head. Never automatic: the capture
// refuses (E_SERVICE_SERVER_RESET), the explicit resetForEmptyServer({ confirm })
// checks the server is empty and clears only service bookkeeping, then the next
// holder publishes seq 1 from the local rows.
test('rebuilt server: catch-up refuses, the explicit reset clears only service bookkeeping, seq 1 is published from local rows', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const l1 = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l1 });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 130 });
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l1 })).seq, 1);
  t.relay.expireLease('spotify');
  // A base-format reader row that must survive the reset.
  zoe.db.prepare(`INSERT INTO edition_reader_state (partition, applied_seq, applied_at, writer_head, content_hash, row_count)
                  VALUES ('artist:acc-mel', 4, ?, 'h', 'c', 0)`).run(NOW);
  const rowsBefore = partHash(zoe);
  const pointsBefore = zoe.db.prepare('SELECT COUNT(*) AS c FROM release_metric_points').get().c;

  // The server is rebuilt: no heads at all.
  t.relay.heads.clear();
  const l2 = await lease(t, zoe, aid);
  const cu = await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l2 });
  assert.equal(cu.ok, false);
  assert.equal(cu.code, 'E_SERVICE_SERVER_RESET');
  assert.equal(cu.localSeq, 1);
  // Nothing was forgotten automatically.
  assert.equal(zoe.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get().applied_seq, 1);
  assert.equal((await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l2 })).code, 'E_SERVICE_NOT_CAUGHT_UP');

  // Unconfirmed: refused, nothing changes.
  const r0 = await zoe.receiver.resetForEmptyServer();
  assert.equal(r0.code, 'E_SERVICE_RESET_UNCONFIRMED');
  assert.ok(zoe.db.prepare("SELECT 1 FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get());

  // Confirmed on an empty server: only service rows of edition_reader_state go.
  const r = await zoe.receiver.resetForEmptyServer({ confirm: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.cleared, [{ partition: 'artist:acc-mel:spotify', appliedSeq: 1 }]);
  assert.equal(zoe.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acc-mel'").get().applied_seq, 4, 'base row kept');
  assert.equal(zoe.db.prepare('SELECT COUNT(*) AS c FROM release_metric_points').get().c, pointsBefore, 'no data row deleted');
  assert.equal(partHash(zoe), rowsBefore, 'the streaming rows are exactly as before');

  // The next holder publishes seq 1 from the local rows; another Mac receives it.
  t.relay.expireLease('spotify');
  const l3 = await lease(t, zoe, aid);
  const cu3 = await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l3 });
  assert.deepEqual([cu3.ok, cu3.status], [true, 'no_head']);
  const pub = await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l3 });
  assert.equal(pub.status, 'committed', JSON.stringify(pub));
  assert.equal(pub.seq, 1);
  const owner = mac(t, 'owner', aid);
  await owner.receiver.checkNow();
  assert.equal(partHash(owner), partHash(zoe));
});

test('rebuilt server reset: refused while the server still holds any service head, or when the server cannot answer', async () => {
  const t = team();
  const aid = await serverArtist(t);
  const zoe = mac(t, 'zoe', aid);
  const l1 = await lease(t, zoe, aid);
  await zoe.receiver.catchUp({ service: 'spotify', accountId: MAX, artistId: aid, lease: l1 });
  captureSpotify(zoe.db, { day: '2026-10-02', streams: 130 });
  await zoe.publisher.publishServiceCapture({ service: 'spotify', accountId: MAX, lease: l1 });
  const r = await zoe.receiver.resetForEmptyServer({ confirm: true });
  assert.equal(r.code, 'E_SERVICE_SERVER_NOT_EMPTY');
  assert.equal(zoe.db.prepare("SELECT applied_seq FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get().applied_seq, 1);
  // A failed read is never "empty".
  const orig = t.relay.rpc;
  t.relay.rpc = async (name, p) => { if (name === 'edition_heads_since_v2') { const e = new Error('offline'); e.code = 'E_RELAY_OFFLINE'; throw e; } return orig(name, p); };
  try {
    t.relay.heads.clear();
    const r2 = await zoe.receiver.resetForEmptyServer({ confirm: true });
    assert.equal(r2.code, 'E_RELAY_OFFLINE');
    assert.ok(zoe.db.prepare("SELECT 1 FROM edition_reader_state WHERE partition = 'artist:acc-mel:spotify'").get());
  } finally { t.relay.rpc = orig; }
});
