'use strict';

// 1.9 Plan A task 6: the demotion hold between two Macs on different hold
// versions. HOLD_VERSION 3 (1.9) adds the hand-set cover of a release only
// streaming rows point at to the hold hash; 1.8.3 hashes with version 2.
//
// The two Macs run the REAL EditionSyncService over their own database and
// user-data folder against the team-server migrations on an in-memory PGlite
// (the harness of r183-two-app-safety-e2e). A Mac "one version behind" hashes
// exactly as 1.8.3 did (edition-build _setHoldVersionForTests): the hold hash
// it stores, sends in its fingerprint and compares is the version-2 hash. The
// seam is set around each Mac's own steps, which run one after the other.
//
//   writer current, reader one behind: no hold from the version difference;
//     the older rule still holds a cover set by hand on a release base rows point at
//   writer one behind, reader current (the rollout: one Mac on 1.9, the other
//     on 1.8.3): the reader's version-2 baselines are compared by the older
//     rule (no hold), the next apply stores a version-3 baseline, and a cover
//     set by hand on a streaming-only release is held from then on
// and, on one version: the baseline re-stored when streaming rows first arrive
// (gap 4b) never takes in a hand edit that was waiting before them
// and the start-up upgrade (edition-sync-service upgradeV1Baselines): a
// version-2 baseline ('h2:') that still equals the rows by the version-2 rule
// becomes their version-3 hash ('h3:'), so a later cover set by hand on a
// streaming-only release is held; one that differs is retired ('retired:'):
// it matches nothing from then on, never becomes version 3 on a later start,
// and its hold still comes; a version-3 baseline is never touched. A check
// never compares a version-2 baseline by the version-2 rule (fix round 1).

const W = require('./helpers/team-sync-owner-world');
process.env.SA_SERVICE_EDITIONS = '1';
process.env.SA_TEAM_CAPTURE = '1';

const { assert, fs, path, world, ownerMac, teammate, BASE, ONE } = W;
const test = require('node:test');
const build = require('../electron/v2/sync/edition-build');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
const flagsMod = require('../electron/v2/sync/team-flags');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');

const CURRENT = build.HOLD_VERSION;
// A new process's copy of the sync service module (the cached copy stays for the other Mac).
function freshServiceModule() {
  const id = require.resolve('../electron/v2/sync/edition-sync-service');
  const cached = require.cache[id];
  delete require.cache[id];
  try { return require(id); } finally { require.cache[id] = cached; }
}
const NOW = '2026-10-19T12:00:00.000Z';
const P_ONE = `artist:${ONE}`;
const leaseTimers = { setTimeout: () => ({ unref() {} }), clearTimeout() {}, setInterval: () => ({ unref() {} }), clearInterval() {} };
let seqNo = 0;

const addPost = (db, acc, ext) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
  .run(acc, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);
const appliedOf = (checked, partition) => (checked.results || []).find((r) => r.localPartition === partition);
const coverOf = (db, relId) => JSON.parse(db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(relId).payload_json).artworkUrl;
const storedHold = (db) => JSON.parse(db.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(P_ONE).as_of_json).__hold;
const storedAsOf = (db) => db.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(P_ONE).as_of_json;
// The received baseline copy the service keeps beside the database (hold-baselines.json).
const baselinesFile = (m) => path.join(m.ud, 'editions', 'hold-baselines.json');
const jsonHold = (m) => JSON.parse(fs.readFileSync(baselinesFile(m), 'utf8'))[P_ONE].received;

// What one streaming capture does to the base releases table (as in r183-two-app-safety-e2e).
function streamingCapture(db, acc, relId, at) {
  const row = db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(relId);
  const payload = { ...JSON.parse(row.payload_json), source: 'extension', isrc: 'US1234567890', spotifyTrackId: 'trk1', adamIds: ['111'] };
  db.prepare('UPDATE releases SET title = ?, release_type = ?, release_date = ?, payload_json = ?, updated_at = ? WHERE id = ?')
    .run('ONE SONG', 'track', '2026-08-29', JSON.stringify(payload), at, relId);
  db.prepare("INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, 'spotify', ?, 500, 'imported', '{}')")
    .run(relId, acc, `${at.slice(0, 10)}T00:00:00.000Z`);
  db.prepare('INSERT INTO releases (id,account_id,title,release_type,release_date,canonical_key,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(`rel-new-${at}`, acc, `New ${at}`, null, null, `title:new ${at}`, JSON.stringify({ source: 'extension' }), at, at);
  db.prepare("INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES (?, ?, 'spotify', ?, 7, 'imported', '{}')")
    .run(`rel-new-${at}`, acc, `${at.slice(0, 10)}T00:00:00.000Z`);
}

function handSetCover(db, relId) {
  const p = JSON.parse(db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(relId).payload_json);
  db.prepare('UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify({ ...p, artworkUrl: 'https://example.invalid/mine.jpg', artworkSource: 'manual' }), '2026-10-22T10:00:00.000Z', relId);
}

/**
 * The two Macs, each hashing with its own hold version (`writer.holdVersion`,
 * `reader.holdVersion`, changeable between steps: an upgrade).
 *   writer.captureAndPublish(tag)  the writer's sweep (a new post) and publish
 *   reader.receive()               the reader's base check, then its streaming check
 *   shareServices()                the streaming seed reaches the reader, then one more sweep
 *   reader.relaunch()              the reader's app quits and starts again (a new process:
 *                                  a fresh copy of the service module, its module state empty)
 *   reader.rebuild()               the app's sync host builds a new service object in the
 *                                  SAME process (sign-out and in, sharing off and on)
 */
async function twoApps({ writerHoldVersion = CURRENT, readerHoldVersion = CURRENT } = {}) {
  seqNo += 1;
  const w = await world();
  const owner = ownerMac(w);
  const boss = teammate(w, 'boss');
  const settings = { editionSync: true, teamCapture: true };
  flagsMod._setSettingsLoaderForTests(() => settings);

  function mac(who, fixture, holdVersion) {
    const ud = path.join(BASE, `r19hold-${seqNo}-${who}`);
    const m = { who, fixture, ud, holdVersion, svc: null, lease: null };
    let mod = require('../electron/v2/sync/edition-sync-service');
    let create = createEditionSyncService;
    // over: another spelling of this Mac's data location (fix wave C3), or a closed database.
    const makeSvc = (over = {}) => create({
      relay: fixture.relay,
      getIdentity: async () => ({ signedIn: true, orgId: w.org, installId: fixture.ctx.installId }),
      getSigningKey: async () => w.keys[who].signPrivPkcs8,
      sourceDbPath: fixture.file, getDb: () => fixture.db, userDataDir: ud, workDir: path.join(ud, 'editions'),
      getAccounts: () => ({ accounts: [] }), getSettings: () => ({}),
      applyOptions: { applyRoster: false, applySettings: false },
      heartbeatMs: 864e5, pollMs: 864e5, quietMs: 6e5, minIntervalMs: 0,
      ...(who === 'owner' ? {
        teamCapture: { teamCaptureFlags: () => ({ enabled: true }), teamConfig: () => ({ lease: m.lease }) },
        seedPublishRetryMs: 0,
        markCutover: (opts) => flagsMod.markTeamCutoverDone({ ...opts, save: async (patch) => { Object.assign(settings, patch); return { success: true }; } }),
      } : {}),
      ...over,
    });
    m.svc = makeSvc();
    if (who === 'owner') {
      m.lease = createCaptureLeaseManager({ relay: fixture.relay, getContext: async () => fixture.ctx, timers: leaseTimers, gate: (a) => m.svc.serviceEditions.captureGate(a) });
    }
    // Every step of this Mac hashes with its own hold version.
    m.as = async (fn) => {
      build._setHoldVersionForTests(m.holdVersion);
      try { return await fn(); } finally { build._setHoldVersionForTests(null); }
    };
    // The app quits and starts again (with this Mac's current hold version): a new
    // process, modelled by a fresh copy of the service module (module state empty).
    m.relaunch = async () => {
      await m.svc.stop();
      mod = freshServiceModule();
      create = mod.createEditionSyncService;
      m.svc = makeSvc();
      await m.as(() => m.svc.start());
    };
    // The host's in-process rebuild (edition-sync-host reconcile): the old object is
    // stopped (unless the test already did), a new one is built from the SAME module.
    m.rebuild = async ({ alreadyStopped = false, over } = {}) => {
      if (!alreadyStopped) await m.svc.stop();
      m.svc = makeSvc(over);
      await m.as(() => m.svc.start());
    };
    // The locations this Mac's process has marked as judged (fix wave C3).
    m.judged = () => mod._judgedLocationsForTests();
    return m;
  }
  const writer = mac('owner', owner, writerHoldVersion);
  const reader = mac('boss', boss, readerHoldVersion);

  writer.captureAndPublish = (tag) => writer.as(async () => {
    addPost(owner.db, ONE, tag);
    writer.svc.notifyDataChanged();
    const pub = await writer.svc.publishNow();
    assert.equal(pub.status, 'ok', JSON.stringify(pub));
    return pub;
  });
  // The streaming check last: it also waits for the one a base apply starts by itself.
  reader.receive = () => reader.as(async () => {
    const chk = await reader.svc.checkNow();
    await reader.svc.serviceEditions.checkNow();
    return chk;
  });
  // The reader's own hold hash of P_ONE, as its hold version computes it.
  reader.localHold = () => reader.as(async () => build.partitionContentHash({ db: boss.db, schema: 'main', partition: P_ONE, format: build.EDITION_FORMAT_SERVICE }));

  async function start() {
    await writer.as(() => writer.svc.start());
    await reader.as(() => reader.svc.start());
  }
  async function stop() {
    build._setHoldVersionForTests(null);
    for (const m of [writer, reader]) { try { await m.svc.stop(); } catch (_) { /* ignore */ } }
    flagsMod._resetForTests();
    try { await w.server.close(); } catch (_) { /* ignore */ }
  }
  async function shareServices({ settle = true } = {}) {
    const seed = await writer.as(() => writer.svc.serviceEditions.seedRun());
    assert.equal(seed.ok, true, JSON.stringify(seed));
    assert.equal(seed.cutover.done, true, JSON.stringify(seed.cutover));
    for (let i = 0; i < 3; i += 1) {
      await writer.as(() => writer.svc.serviceEditions.checkNow());
      await reader.receive();
    }
    assert.match(W.totals(boss.db), /^spotify=222\/4 apple=3\/1 /, 'the reader holds the streaming rows');
    if (!settle) return;
    // The writer's next ordinary sweep reaches the reader before its first capture (the usual order).
    await writer.captureAndPublish('settle');
    const c = await reader.receive();
    assert.equal(appliedOf(c, P_ONE).status, 'applied', JSON.stringify(c.results));
  }
  /** The base reaches the reader once. */
  async function firstBase() {
    await start();
    await writer.captureAndPublish('first');
    const c = await reader.receive();
    assert.equal(appliedOf(c, P_ONE).status, 'applied', JSON.stringify(c.results));
  }
  /** The first sync: both Macs share the base, then the streaming history. */
  async function firstSync() {
    await firstBase();
    await shareServices();
  }
  return { w, owner, boss, writer, reader, firstBase, firstSync, shareServices, stop };
}

function assertNoHold(t, label) {
  const st = t.reader.svc.status();
  assert.equal(st.demotionHold, null, `${label}: no demotion hold`);
  assert.deepEqual(st.verifyFailures, [], `${label}: the post-apply verify passed`);
}
async function assertHeld(t, chk, label) {
  const x = appliedOf(chk, P_ONE);
  assert.ok(!x || x.status !== 'applied', `${label}: held, not applied: ${JSON.stringify(chk.results)}`);
  assert.notEqual(t.reader.svc.status().demotionHold, null, `${label}: a demotion hold`);
}

// ---------------------------------------------------------------------------------
test('a peer on the older hold version never causes a hold by version alone', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    // The reader stored the hold hash the older version computes.
    const h = await t.reader.localHold();
    assert.equal(storedHold(t.boss.db), h.hold_hash, 'the reader stored its own (older) hold hash');
    await t.writer.captureAndPublish('v-1');
    await t.reader.receive();
    assertNoHold(t, 'a plain sweep');
    // A streaming capture on the reader, then the writer's sweep: still no hold.
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-20T09:00:00.000Z');
    await t.writer.captureAndPublish('v-2');
    const chk = await t.reader.receive();
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    assertNoHold(t, 'a streaming capture');
  } finally { await t.stop(); }
});

test('writer current, reader one version behind: the older rule still holds a cover set by hand', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    // rel-twin-a: a release base rows point at, which the older rule hashes in full.
    handSetCover(t.boss.db, 'rel-twin-a');
    await t.writer.captureAndPublish('hand-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'a hand-set cover on a release base rows point at');
    assert.equal(coverOf(t.boss.db, 'rel-twin-a'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

test('writer one version behind, reader updated: older baselines are re-stored by the older rule; the next baseline is current and holds a streaming-only cover', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    const older = storedHold(t.boss.db);
    // The reader is updated; the writer stays one version behind.
    t.reader.holdVersion = CURRENT;
    const h = await t.reader.localHold();
    assert.notEqual(older, h.hold_hash, 'the stored baseline is the older version\'s hash');
    // Fix round 1 (V1): a check never compares it by the older rule; the reader's next
    // check (or start) re-stores it as the current hash of the same rows first.
    assert.equal(build.holdMatches(h, older), false, 'never compared by the older rule at check time');
    // A streaming capture on the reader, then the older writer's sweep: no hold.
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-20T09:00:00.000Z');
    await t.writer.captureAndPublish('u-1');
    const chk = await t.reader.receive();
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    assertNoHold(t, 'the first sweep after the update');
    const now = await t.reader.localHold();
    assert.equal(storedHold(t.boss.db), now.hold_hash, 'the apply stored a current-version baseline');
    // From here a cover set by hand on rel-one (only streaming rows point at it) is held,
    // whatever version the writer runs.
    handSetCover(t.boss.db, 'rel-one');
    await t.writer.captureAndPublish('u-2');
    const held = await t.reader.receive();
    await assertHeld(t, held, 'a hand-set cover on a streaming-only release');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

test('writer one version behind, reader updated with an older baseline still stored: a hand edit is held by the older rule', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    t.reader.holdVersion = CURRENT;
    handSetCover(t.boss.db, 'rel-twin-a');
    await t.writer.captureAndPublish('o-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'a hand-set cover, older baseline');
    assert.equal(coverOf(t.boss.db, 'rel-twin-a'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// Gap 4b's re-store (edition-sync-service restoreHoldAfterService) moves the base
// baseline forward only when the rows matched it before the streaming rows
// arrived: a hand edit waiting at that moment is never baked into the baseline.
test('the baseline re-stored when streaming rows first arrive never takes in a hand edit made before them', async () => {
  const t = await twoApps();
  try {
    await t.firstBase();
    const before = storedHold(t.boss.db);
    // rel-one gets streaming rows with the seed below; its cover is set by hand first.
    handSetCover(t.boss.db, 'rel-one');
    await t.shareServices({ settle: false });
    assert.equal(storedHold(t.boss.db), before, 'the baseline was not moved over the waiting edit');
    await t.writer.captureAndPublish('w-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'a hand edit made before the streaming rows');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// The start-up upgrade of version-2 baselines (the window after an update from 1.8.3).
test('start-up upgrade (a): a version-2 baseline becomes version 3, so a later cover set by hand on a streaming-only release is held', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    const older = storedHold(t.boss.db);
    assert.equal(jsonHold(t.reader), older, 'both stores hold the version-2 baseline');
    // The reader is updated to 1.9 and starts again; the writer stays on 1.8.3.
    t.reader.holdVersion = CURRENT;
    await t.reader.relaunch();
    const h = await t.reader.localHold();
    assert.notEqual(h.hold_hash, older);
    assert.equal(storedHold(t.boss.db), h.hold_hash, 'the database baseline is the version-3 hash now');
    assert.equal(jsonHold(t.reader), h.hold_hash, 'and the received copy');
    // Before any team update arrives, a cover is set by hand on rel-one (only streaming rows point at it).
    handSetCover(t.boss.db, 'rel-one');
    await t.writer.captureAndPublish('up-a');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'a hand-set cover after the update, before the first new apply');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

test('start-up upgrade (b): a version-2 baseline the rows already differ from is retired in both stores, and the hold still comes', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    // Still on 1.8.3: a cover set by hand on rel-twin-a (a release base rows point at; the version-2 rule sees it).
    handSetCover(t.boss.db, 'rel-twin-a');
    const asOf = storedAsOf(t.boss.db);
    // This artist's entry (the file holds every artist's; the others' rows still match and move on).
    const entry = () => JSON.parse(fs.readFileSync(baselinesFile(t.reader), 'utf8'))[P_ONE];
    const before = entry();
    t.reader.holdVersion = CURRENT;
    await t.reader.relaunch();
    // Fix round 1 (V1): retired, not kept (a kept one would match again by the
    // version-2 rule once the edit is undone, and hide a later streaming-only edit).
    const was = JSON.parse(asOf);
    assert.equal(storedAsOf(t.boss.db), JSON.stringify({ ...was, __hold: `${build.HOLD_RETIRED_PREFIX}${was.__hold}` }), 'the database baseline is retired, nothing else moved');
    assert.deepEqual(entry(), { ...before, received: `${build.HOLD_RETIRED_PREFIX}${before.received}` }, 'the received copy is retired too');
    await t.writer.captureAndPublish('up-b');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'the edit made before the update');
    assert.equal(coverOf(t.boss.db, 'rel-twin-a'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

test('start-up upgrade (c): a version-3 baseline is left byte for byte, and a second start changes nothing', async () => {
  const t = await twoApps();
  try {
    await t.firstSync();
    const asOf = storedAsOf(t.boss.db);
    const file = fs.readFileSync(baselinesFile(t.reader), 'utf8');
    assert.equal(storedHold(t.boss.db), (await t.reader.localHold()).hold_hash, 'a version-3 baseline');
    await t.reader.relaunch();
    assert.equal(storedAsOf(t.boss.db), asOf, 'first start: the database baseline is byte-identical');
    assert.equal(fs.readFileSync(baselinesFile(t.reader), 'utf8'), file, 'first start: the received copy is byte-identical');
    await t.reader.relaunch();
    assert.equal(storedAsOf(t.boss.db), asOf, 'second start: unchanged');
    assert.equal(fs.readFileSync(baselinesFile(t.reader), 'utf8'), file, 'second start: unchanged');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// Fix round 1 (verifier V2, V3).
const setPayload = (db, relId, fn) => {
  const p = JSON.parse(db.prepare('SELECT payload_json FROM releases WHERE id = ?').get(relId).payload_json);
  db.prepare('UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(fn(p)), '2026-10-24T10:00:00.000Z', relId);
};
// A real streaming capture on the writer, under its lease, shared as a service edition.
async function writerServiceCapture(t, day) {
  const se = t.writer.svc.serviceEditions;
  const artistId = await se.resolveArtistId(ONE);
  const lease = t.writer.lease;
  const a = await lease.acquire({ service: 'spotify', accountId: ONE, artistId });
  assert.equal(a.ok, true, JSON.stringify(a));
  try {
    const cu = await se.catchUp({ service: 'spotify', accountId: ONE, artistId, lease: lease.current() });
    assert.equal(cu.ok, true, JSON.stringify(cu));
    t.owner.db.prepare("INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json) VALUES ('rel-one', ?, 'spotify', ?, 999, 'imported', '{}')")
      .run(ONE, `2026-10-${day}T00:00:00.000Z`);
    return await se.publishServiceCapture({ service: 'spotify', accountId: ONE, lease });
  } finally { await lease.release('released'); }
}

// V3 (verifier Repro 3): a data: cover whose source is 'capture' (left by a hand
// upload over a capture cover before 1.8.3) IS a cover set by hand: only a
// person's upload stores a data: URL. The automatic chain no longer replaces
// it, and the hold counts it as hand-set: the reader's capture changes nothing.
test('fix 1 (V3): an old data: cover marked capture on a streaming-only release is kept by a capture, and raises no hold', async () => {
  const { applyCaptureArtwork } = require('../electron/covers/auto-cover');
  const t = await twoApps();
  try {
    await t.firstSync();
    setPayload(t.owner.db, 'rel-one', (p) => ({ ...p, artworkUrl: 'data:image/png;base64,AAAA', artworkSource: 'capture' }));
    await t.writer.captureAndPublish('c3-0');
    let chk = await t.reader.receive();
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-26T09:00:00.000Z');
    const r = applyCaptureArtwork({ accountId: ONE, releaseId: 'rel-one', artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg', db: t.boss.db });
    assert.equal(r && r.applied, false, 'the capture did not replace it');
    assert.equal(r && r.reason, 'manual cover is never overwritten');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'data:image/png;base64,AAAA', 'the uploaded cover is still there');
    await t.writer.captureAndPublish('c3-1');
    chk = await t.reader.receive();
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    assertNoHold(t, 'a capture over an old capture-marked data: cover');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'data:image/png;base64,AAAA', 'and after the team update');
  } finally { await t.stop(); }
});

// The seams that already worked must keep working (verifier C1, C2).
test('fix 1 (seams): the team\'s hand cover with a reader capture, the same value set again, and a hand removal', async () => {
  const { applyCaptureArtwork } = require('../electron/covers/auto-cover');
  const t = await twoApps();
  try {
    await t.firstSync();
    setPayload(t.owner.db, 'rel-one', (p) => ({ ...p, artworkUrl: 'https://example.invalid/team.jpg', artworkSource: 'manual' }));
    await t.writer.captureAndPublish('s-0');
    await t.reader.receive();
    assertNoHold(t, 'the team\'s hand cover arrives');
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-25T09:00:00.000Z');
    const r = applyCaptureArtwork({ accountId: ONE, releaseId: 'rel-one', artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg', db: t.boss.db });
    assert.equal(r && r.applied, false, 'a capture never overwrites a hand cover');
    await t.writer.captureAndPublish('s-1');
    await t.reader.receive();
    assertNoHold(t, 'a reader capture over the team\'s hand cover');
    setPayload(t.boss.db, 'rel-one', (p) => ({ ...p, artworkUrl: 'https://example.invalid/team.jpg', artworkSource: 'manual' }));
    await t.writer.captureAndPublish('s-2');
    await t.reader.receive();
    assertNoHold(t, 'the same value set again');
    setPayload(t.boss.db, 'rel-one', (p) => { delete p.artworkUrl; delete p.artworkSource; return p; });
    await t.writer.captureAndPublish('s-3');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'the team\'s hand cover removed by hand');
  } finally { await t.stop(); }
});

test('fix 1 (seams): only artworkSource dropped from a data: cover is still a change to a cover set by hand, and is held', async () => {
  const t = await twoApps();
  try {
    await t.firstSync();
    setPayload(t.owner.db, 'rel-one', (p) => ({ ...p, artworkUrl: 'data:image/png;base64,AAAA', artworkSource: 'manual' }));
    await t.writer.captureAndPublish('d-0');
    await t.reader.receive();
    assertNoHold(t, 'the team\'s data: cover arrives');
    setPayload(t.boss.db, 'rel-one', (p) => { delete p.artworkSource; return p; });
    await t.writer.captureAndPublish('d-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'the source dropped from a hand-set data: cover');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// Fix round 1 (verifier V1, V2): a version-2 baseline left over after the update is
// retired, never trusted. All of these start on 1.8.3 (the reader one version
// behind) with a hand edit the version-2 rule sees, still waiting, so the stored
// version-2 baseline differs from the rows when 1.9 first starts.
const RETIRED = build.HOLD_RETIRED_PREFIX;
// Remove a cover as setReleaseArtwork(null) does (the person undoes a hand cover).
const removeCover = (db, relId) => setPayload(db, relId, (p) => { delete p.artworkUrl; delete p.artworkSource; return p; });
// 1.8.3, a waiting hand edit, then the update to 1.9 and its first start.
async function updatedWithWaitingEdit(writerHoldVersion) {
  const t = await twoApps({ writerHoldVersion, readerHoldVersion: CURRENT - 1 });
  await t.firstSync();
  handSetCover(t.boss.db, 'rel-twin-a');
  const older = storedHold(t.boss.db);
  assert.ok(older.startsWith(build.HOLD_V2_PREFIX), 'a version-2 baseline');
  t.reader.holdVersion = CURRENT;
  await t.reader.relaunch();
  return { t, older };
}
// The rows' hash by the version-2 rule, as only the start-up upgrade computes it.
const rowsByV2Rule = (t) => t.reader.as(async () => build.partitionContentHash({ db: t.boss.db, schema: 'main', partition: P_ONE, format: build.EDITION_FORMAT_SERVICE, holdV2: true }).hold_hash_v2);

// Verifier Repro 1, both writer versions.
for (const writerV of [CURRENT - 1, CURRENT]) {
  test(`fix 1 (V1, Repro 1): the edit undone, then a streaming-only cover set by hand: still held (writer v${writerV}); resolving it stores version 3`, async () => {
    const { t, older } = await updatedWithWaitingEdit(writerV);
    try {
      assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'the leftover version-2 baseline is retired');
      assert.equal(jsonHold(t.reader), `${RETIRED}${older}`, 'and its received copy');
      // On 1.9 the person undoes the cover on rel-twin-a, then sets one by hand on rel-one.
      removeCover(t.boss.db, 'rel-twin-a');
      handSetCover(t.boss.db, 'rel-one');
      assert.equal(await rowsByV2Rule(t), older, 'by the version-2 rule the rows equal the old baseline again');
      assert.equal(build.holdMatches(await t.reader.localHold(), storedHold(t.boss.db)), false, 'the retired baseline matches nothing');
      await t.writer.captureAndPublish('r1-1');
      const chk = await t.reader.receive();
      await assertHeld(t, chk, 'a streaming-only cover set by hand after the undo');
      assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
      // The person chooses the team's data: the next apply stores a version-3 baseline.
      assert.equal(t.reader.svc.releaseDemotionHold().ok, true);
      await t.writer.captureAndPublish('r1-2');
      const next = await t.reader.receive();
      assert.equal(appliedOf(next, P_ONE).status, 'applied', JSON.stringify(next.results));
      const h = await t.reader.localHold();
      assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX), 'a version-3 baseline replaced the retired one');
      assert.equal(storedHold(t.boss.db), h.hold_hash, 'the rows\' current hash');
      assertNoHold(t, 'after the choice');
    } finally { await t.stop(); }
  });
}

// Verifier Scenario D: a later start never upgrades a retired baseline, even when
// the rows equal it by the version-2 rule again; it stays byte for byte.
test('fix 1 (V1, Scenario D): a restart after the undo and the cover leaves the retired baseline as it is, and the cover is held', async () => {
  const { t, older } = await updatedWithWaitingEdit(CURRENT);
  try {
    removeCover(t.boss.db, 'rel-twin-a');
    handSetCover(t.boss.db, 'rel-one');
    assert.equal(await rowsByV2Rule(t), older);
    const asOf = storedAsOf(t.boss.db);
    const file = fs.readFileSync(baselinesFile(t.reader), 'utf8');
    await t.reader.relaunch();
    assert.equal(storedAsOf(t.boss.db), asOf, 'the retired database baseline is byte-identical');
    assert.equal(fs.readFileSync(baselinesFile(t.reader), 'utf8'), file, 'and the received copy');
    await t.writer.captureAndPublish('d-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'a streaming-only cover set by hand, after a restart');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

// Verifier Repro 2: a streaming edition arriving in that state never moves the
// baseline over the hand cover (restoreHoldAfterService re-stores only on an exact
// match with the current hash; a retired baseline equals none).
test('fix 1 (V2, Repro 2): a streaming edition after the undo and the cover leaves the baseline, and the cover is held', async () => {
  const { t, older } = await updatedWithWaitingEdit(CURRENT);
  try {
    removeCover(t.boss.db, 'rel-twin-a');
    handSetCover(t.boss.db, 'rel-one');
    assert.equal(await rowsByV2Rule(t), older);
    const pub = await t.writer.as(() => writerServiceCapture(t, '25'));
    assert.ok(pub && (pub.ok === true || pub.status === 'ok'), JSON.stringify(pub));
    const sc = await t.reader.as(() => t.reader.svc.serviceEditions.checkNow());
    assert.ok((sc.results || []).some((r) => r.status === 'applied'), JSON.stringify(sc.results || sc));
    assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'the re-store did not move the baseline');
    await t.writer.captureAndPublish('b-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'a streaming-only cover set by hand, after a streaming edition');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

test('fix 1 (V1): starting twice changes nothing, for an upgraded and for a retired baseline', async () => {
  for (const waitingEdit of [false, true]) {
    const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
    try {
      await t.firstSync();
      if (waitingEdit) handSetCover(t.boss.db, 'rel-twin-a');
      t.reader.holdVersion = CURRENT;
      await t.reader.relaunch();
      const label = waitingEdit ? 'retired' : 'upgraded';
      assert.ok(storedHold(t.boss.db).startsWith(waitingEdit ? RETIRED : build.HOLD_V3_PREFIX), `${label}: ${storedHold(t.boss.db)}`);
      const asOf = storedAsOf(t.boss.db);
      const file = fs.readFileSync(baselinesFile(t.reader), 'utf8');
      await t.reader.relaunch();
      assert.equal(storedAsOf(t.boss.db), asOf, `${label}: the database baseline is byte-identical after a second start`);
      assert.equal(fs.readFileSync(baselinesFile(t.reader), 'utf8'), file, `${label}: and the received copy`);
    } finally { await t.stop(); }
  }
});

// The database copy decides; a JSON copy that would match by the version-2 rule
// by itself follows a retired database copy.
test('fix 1 (V1): a version-2 JSON copy is not upgraded when the database copy was retired', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    handSetCover(t.boss.db, 'rel-twin-a');
    const older = storedHold(t.boss.db);
    // The received copy holds the version-2 hash of the rows as they are now (edit included).
    const v2Now = await t.reader.localHold();
    assert.notEqual(v2Now.hold_hash, older);
    const doc = JSON.parse(fs.readFileSync(baselinesFile(t.reader), 'utf8'));
    doc[P_ONE] = { ...doc[P_ONE], received: v2Now.hold_hash };
    fs.writeFileSync(baselinesFile(t.reader), JSON.stringify(doc));
    t.reader.holdVersion = CURRENT;
    assert.equal(await rowsByV2Rule(t), v2Now.hold_hash, 'by itself, the JSON copy would match by the version-2 rule');
    await t.reader.relaunch();
    assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'the database copy is retired');
    assert.equal(jsonHold(t.reader), `${RETIRED}${v2Now.hold_hash}`, 'the JSON copy follows it: retired, not upgraded');
    await t.reader.relaunch();
    assert.equal(jsonHold(t.reader), `${RETIRED}${v2Now.hold_hash}`, 'still retired after another start');
    await t.writer.captureAndPublish('j-1');
    const chk = await t.reader.receive();
    await assertHeld(t, chk, 'the waiting edit');
    assert.equal(coverOf(t.boss.db, 'rel-twin-a'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

// Down to 1.8.3 and back: a version-2 baseline stored after a version-3 one existed
// is treated like any version-2 baseline seen for the first time.
test('fix 1 (V1): down to the older version and back, its version-2 baseline is upgraded or retired like any other', async () => {
  for (const waitingEdit of [false, true]) {
    const t = await twoApps();
    try {
      await t.firstSync();
      assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX), 'a version-3 baseline first');
      // Down to 1.8.3: its next apply stores a version-2 baseline.
      t.reader.holdVersion = CURRENT - 1;
      t.writer.holdVersion = CURRENT - 1;
      await t.reader.relaunch();
      await t.writer.captureAndPublish(`down-${waitingEdit}`);
      const c = await t.reader.receive();
      const x = appliedOf(c, P_ONE);
      if (x.status !== 'applied') {
        // 1.8.3 does not know a version-3 baseline: at most one hold; the person's choice settles it.
        assert.equal(t.reader.svc.releaseDemotionHold().ok, true);
        await t.writer.captureAndPublish(`down2-${waitingEdit}`);
        assert.equal(appliedOf(await t.reader.receive(), P_ONE).status, 'applied');
      }
      const older = storedHold(t.boss.db);
      assert.ok(older.startsWith(build.HOLD_V2_PREFIX), `the older version stored a version-2 baseline: ${older}`);
      if (waitingEdit) handSetCover(t.boss.db, 'rel-twin-a');
      // Back to 1.9.
      t.reader.holdVersion = CURRENT;
      await t.reader.relaunch();
      const h = await t.reader.localHold();
      if (!waitingEdit) {
        assert.equal(storedHold(t.boss.db), h.hold_hash, 'upgraded: the rows\' version-3 hash');
        handSetCover(t.boss.db, 'rel-one');
      } else {
        assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'retired');
        removeCover(t.boss.db, 'rel-twin-a');
        handSetCover(t.boss.db, 'rel-one');
      }
      await t.writer.captureAndPublish(`back-${waitingEdit}`);
      const chk = await t.reader.receive();
      await assertHeld(t, chk, `a streaming-only cover set by hand after the round trip (${waitingEdit ? 'retired' : 'upgraded'})`);
      assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
    } finally { await t.stop(); }
  }
});

// Q2 ruling: the streaming-edition apply copies a teammate's uploaded cover
// (service-edition-apply unionPayload: artworkUrl only, no source, into an empty
// slot). On the receiving Mac it is a cover set by hand: the reader's next capture
// does not replace it, and the next team update raises no hold.
test('fix 1 (V3): a sourceless data: cover that arrived through a streaming edition is kept by the reader\'s capture, and raises no hold', async () => {
  const { applyCaptureArtwork } = require('../electron/covers/auto-cover');
  const UPLOAD = 'data:image/png;base64,QUJD';
  const t = await twoApps();
  try {
    await t.firstSync();
    assert.equal(coverOf(t.boss.db, 'rel-one'), undefined, 'the reader has no cover on rel-one');
    // An upload made on the writer before uploads were marked: a data: URL, no source.
    setPayload(t.owner.db, 'rel-one', (p) => { delete p.artworkSource; return { ...p, artworkUrl: UPLOAD }; });
    const pub = await t.writer.as(() => writerServiceCapture(t, '27'));
    assert.ok(pub && (pub.ok === true || pub.status === 'ok'), JSON.stringify(pub));
    const sc = await t.reader.as(() => t.reader.svc.serviceEditions.checkNow());
    assert.ok((sc.results || []).some((r) => r.status === 'applied'), JSON.stringify(sc.results || sc));
    const arrived = JSON.parse(t.boss.db.prepare("SELECT payload_json FROM releases WHERE id = 'rel-one'").get().payload_json);
    assert.equal(arrived.artworkUrl, UPLOAD, 'the streaming edition filled the empty cover slot');
    assert.equal(arrived.artworkSource, undefined, 'with no source');
    // The reader's own streaming capture with an Apple cover.
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-28T09:00:00.000Z');
    const r = applyCaptureArtwork({ accountId: ONE, releaseId: 'rel-one', artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg', db: t.boss.db });
    assert.equal(r && r.applied, false, 'the capture did not replace it');
    assert.equal(coverOf(t.boss.db, 'rel-one'), UPLOAD);
    await t.writer.captureAndPublish('q2-1');
    const chk = await t.reader.receive();
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    assertNoHold(t, 'the next team update');
    assert.equal(coverOf(t.boss.db, 'rel-one'), UPLOAD, 'the copied upload is still there');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// Fix round 2 (re-review, verifier 2): a version-2 baseline is judged by the
// version-2 rule at most once, in the first pass after a start; a failure while
// deciding, or a copy left over after it, retires the value instead.
// Failures are injected from outside: the JSON rewrite by a directory on its
// temp path (as the verifier did), an unreadable hash by replacing
// build.partitionContentHash for one partition, a savepoint failure by
// replacing exec on the reader's open database for that savepoint only.
const otherArtistHolds = (db) => db.prepare("SELECT partition, as_of_json FROM edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%' AND partition != ?").all(P_ONE)
  .map((r) => ({ partition: r.partition, hold: JSON.parse(r.as_of_json).__hold })).filter((r) => typeof r.hold === 'string');
const tmpOf = (file) => `${file}.${process.pid}.tmp`;
// 1.8.3 state, then the first 1.9 start with `inject` active (undone by its return value).
async function updatedWith(inject) {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  await t.firstSync();
  const older = storedHold(t.boss.db);
  assert.ok(older.startsWith(build.HOLD_V2_PREFIX));
  assert.equal(jsonHold(t.reader), older);
  t.reader.holdVersion = CURRENT;
  const undo = inject ? inject(t) : null;
  try { await t.reader.relaunch(); } finally { if (undo) undo(); }
  return { t, older };
}
const blockJsonWrite = (t) => {
  const block = tmpOf(baselinesFile(t.reader));
  fs.mkdirSync(block);
  return () => fs.rmdirSync(block);
};
const unreadableHash = (t) => {
  const orig = build.partitionContentHash;
  build.partitionContentHash = (opts) => {
    if (opts && opts.holdV2 && opts.partition === P_ONE) throw Object.assign(new Error('unreadable (test)'), { code: 'E_TEST' });
    return orig(opts);
  };
  return () => { build.partitionContentHash = orig; };
};
const failSavepoint = (t) => {
  const db = t.boss.db;
  db.exec = function exec(sql) {
    if (sql === 'SAVEPOINT sa_hold_upgrade') throw Object.assign(new Error('database is locked (test)'), { code: 'ERR_SQLITE_ERROR' });
    return Object.getPrototypeOf(db).exec.call(db, sql);
  };
  return () => { delete db.exec; };
};
async function teamUpdate(t, tag) {
  await t.writer.captureAndPublish(tag);
  return t.reader.receive();
}

// The verifier's t2b and the re-review's failed-write: no restart before the update.
test('fix 2: the JSON rewrite fails at the first 1.9 start; a streaming-only cover set by hand is held at the next update (no restart); control: no failure, no edit, no hold', async () => {
  for (const [fail, edit] of [[true, true], [true, false], [false, false]]) {
    const { t, older } = await updatedWith(fail ? blockJsonWrite : null);
    const label = `fail=${fail} edit=${edit}`;
    try {
      const h = await t.reader.localHold();
      assert.equal(storedHold(t.boss.db), h.hold_hash, `${label}: the database copy was upgraded`);
      assert.equal(jsonHold(t.reader), fail ? older : h.hold_hash, `${label}: the JSON copy ${fail ? 'kept its version-2 value (the write failed)' : 'followed'}`);
      if (edit) handSetCover(t.boss.db, 'rel-one');
      const chk = await teamUpdate(t, `f2a-${fail}-${edit}`);
      if (edit) {
        await assertHeld(t, chk, label);
        assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', `${label}: the cover is kept`);
        assert.equal(jsonHold(t.reader), `${RETIRED}${older}`, `${label}: the leftover copy was retired, not judged again`);
      } else {
        assert.equal(appliedOf(chk, P_ONE).status, 'applied', `${label}: ${JSON.stringify(chk.results)}`);
        assertNoHold(t, label);
      }
    } finally { await t.stop(); }
  }
});

// The re-review's crash-json: the same with a restart before the update.
test('fix 2: the JSON rewrite fails at the first 1.9 start, then a restart: a streaming-only cover set by hand is held; control: no failure, no edit, no hold', async () => {
  for (const [fail, edit] of [[true, true], [false, false]]) {
    const { t, older } = await updatedWith(fail ? blockJsonWrite : null);
    const label = `fail=${fail} edit=${edit}`;
    try {
      if (fail) assert.equal(jsonHold(t.reader), older, `${label}: the write failed`);
      if (edit) handSetCover(t.boss.db, 'rel-one');
      await t.reader.relaunch();
      if (fail) assert.equal(jsonHold(t.reader), `${RETIRED}${older}`, `${label}: at the next start the leftover copy is retired, not judged`);
      const chk = await teamUpdate(t, `f2b-${fail}-${edit}`);
      if (edit) {
        await assertHeld(t, chk, label);
        assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', `${label}: the cover is kept`);
      } else {
        assert.equal(appliedOf(chk, P_ONE).status, 'applied', `${label}: ${JSON.stringify(chk.results)}`);
        assertNoHold(t, label);
      }
    } finally { await t.stop(); }
  }
});

test('fix 2: an unreadable hash at the first 1.9 start retires that value, the other artists upgrade, and a streaming-only cover set by hand is held; control: no failure, no edit, no hold', async () => {
  for (const [fail, edit] of [[true, true], [false, false]]) {
    let others = null;
    const { t, older } = await updatedWith(fail ? (x) => { others = otherArtistHolds(x.boss.db); return unreadableHash(x); } : null);
    const label = `fail=${fail} edit=${edit}`;
    try {
      if (fail) {
        assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, `${label}: retired without a hash`);
        assert.equal(jsonHold(t.reader), `${RETIRED}${older}`, `${label}: and its JSON copy`);
        const v2Others = others.filter((o) => o.hold.startsWith(build.HOLD_V2_PREFIX));
        assert.ok(v2Others.length > 0, 'another artist held a version-2 baseline');
        for (const o of otherArtistHolds(t.boss.db).filter((x) => v2Others.some((v) => v.partition === x.partition))) {
          assert.ok(o.hold.startsWith(build.HOLD_V3_PREFIX), `${o.partition} upgraded normally: ${o.hold}`);
        }
      }
      if (edit) handSetCover(t.boss.db, 'rel-one');
      const chk = await teamUpdate(t, `f2c-${fail}-${edit}`);
      if (edit) {
        await assertHeld(t, chk, label);
        assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', `${label}: the cover is kept`);
      } else {
        assert.equal(appliedOf(chk, P_ONE).status, 'applied', `${label}: ${JSON.stringify(chk.results)}`);
        assertNoHold(t, label);
      }
    } finally { await t.stop(); }
  }
});

test('fix 2: a savepoint failure at the first 1.9 start retires the value for the run (held with no restart), and a later write persists it; control: no failure, no edit, no hold', async () => {
  for (const [fail, edit] of [[true, true], [false, false]]) {
    let undoLater = null;
    // The failure lasts past the start, through the first team update.
    const { t, older } = await updatedWith(fail ? (x) => { undoLater = failSavepoint(x); return null; } : null);
    const label = `fail=${fail} edit=${edit}`;
    try {
      if (fail) {
        assert.equal(storedHold(t.boss.db), older, `${label}: the database copy could not be written`);
        assert.equal(jsonHold(t.reader), `${RETIRED}${older}`, `${label}: its JSON copy follows the failed decision: retired`);
      }
      if (edit) handSetCover(t.boss.db, 'rel-one');
      const chk = await teamUpdate(t, `f2d-${fail}-${edit}`);
      if (edit) {
        await assertHeld(t, chk, label);
        assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', `${label}: the cover is kept`);
        assert.equal(storedHold(t.boss.db), older, `${label}: still not written, still not trusted`);
        undoLater();
        await t.reader.as(() => t.reader.svc.checkNow());
        assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, `${label}: the next check wrote it as retired, never judged again`);
      } else {
        assert.equal(appliedOf(chk, P_ONE).status, 'applied', `${label}: ${JSON.stringify(chk.results)}`);
        assertNoHold(t, label);
      }
    } finally { if (undoLater) { try { undoLater(); } catch (_) { /* done */ } } await t.stop(); }
  }
});

test('fix 2: a value retired by a failure costs one hold; after the person chooses, later updates apply with no hold', async () => {
  const { t, older } = await updatedWith(unreadableHash);
  try {
    assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`);
    // A streaming capture (no hand edit): the rows differ from the last apply, and
    // a retired baseline cannot vouch for them.
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-28T09:00:00.000Z');
    const chk = await teamUpdate(t, 'f2e-1');
    await assertHeld(t, chk, 'the one hold a failure-retired baseline costs');
    assert.equal(t.reader.svc.releaseDemotionHold().ok, true);
    for (const tag of ['f2e-2', 'f2e-3']) {
      streamingCapture(t.boss.db, ONE, 'rel-one', `2026-10-${tag === 'f2e-2' ? '29' : '30'}T09:00:00.000Z`);
      const c = await teamUpdate(t, tag);
      assert.equal(appliedOf(c, P_ONE).status, 'applied', `${tag}: ${JSON.stringify(c.results)}`);
      assertNoHold(t, tag);
    }
    assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX), 'a version-3 baseline in the database');
    assert.ok(jsonHold(t.reader).startsWith(build.HOLD_V3_PREFIX), 'and in the received copy');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// Fix round 3 (re-review, verifier 3): the app's sync host builds a new service
// object in the same process (sign-out and in, sharing off and on). The judged-once
// mark belongs to the process and the data location, not to the service object, so
// a rebuilt object only retires what an earlier one left as 'h2:'.
// Steps: the first 1.9 start with a failure that lasts through the old object's
// stop() (its last retry fails too), a cover set by hand, the failure lifted, the
// host's in-process rebuild, a team update.
async function failThenRebuild(inject, { edit, spelling }) {
  let undo = null;
  const { t, older } = await updatedWith((x) => { undo = inject(x); return null; });
  try {
    if (edit) handSetCover(t.boss.db, 'rel-one');
    await t.reader.as(() => t.reader.svc.stop()); // the host stops it: its last retry fails too
  } finally { if (undo) { undo(); undo = null; } }
  await t.reader.rebuild({ alreadyStopped: true, over: spelling ? spelling(t.reader) : undefined });
  return { t, older };
}
const blockJsonDuring = (x) => {
  const block = tmpOf(baselinesFile(x.reader));
  fs.mkdirSync(block);
  return () => fs.rmdirSync(block);
};

test('fix 3: a savepoint failure through stop, a hand cover, then the in-process rebuild: held, cover kept, the database copy ends retired', async () => {
  const { t, older } = await failThenRebuild(failSavepoint, { edit: true });
  try {
    assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'the rebuilt service retired it (not the h3 of the rows with the cover)');
    assert.equal(jsonHold(t.reader), `${RETIRED}${older}`);
    const chk = await teamUpdate(t, 'f3a');
    await assertHeld(t, chk, 'a hand cover after the rebuild');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
    assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'still retired');
  } finally { await t.stop(); }
});

// A JSON copy of a partition with a database copy follows the database copy in
// every pass (fix round 2), so this one is safe on round 2's code as well.
test('fix 3: the JSON rewrite failing through stop, a hand cover, then the in-process rebuild: held, cover kept, the leftover copy retired', async () => {
  const { t, older } = await failThenRebuild(blockJsonDuring, { edit: true });
  try {
    assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX), 'the database copy was upgraded at the first start');
    assert.equal(jsonHold(t.reader), `${RETIRED}${older}`, 'the rebuilt service retired the leftover JSON copy');
    const chk = await teamUpdate(t, 'f3b');
    await assertHeld(t, chk, 'a hand cover after the rebuild');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

test('fix 3 (control): sign out and in on a healthy Mac (in-process rebuild, no failure, no hand edit): later updates apply with no hold', async () => {
  const { t } = await updatedWith(null);
  try {
    await t.reader.rebuild();
    for (const [tag, day] of [['f3c-1', '29'], ['f3c-2', '30']]) {
      streamingCapture(t.boss.db, ONE, 'rel-one', `2026-10-${day}T09:00:00.000Z`);
      const c = await teamUpdate(t, tag);
      assert.equal(appliedOf(c, P_ONE).status, 'applied', `${tag}: ${JSON.stringify(c.results)}`);
      assertNoHold(t, tag);
    }
    assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX), 'database: h3');
    assert.ok(jsonHold(t.reader).startsWith(build.HOLD_V3_PREFIX), 'received copy: h3');
  } finally { await t.stop(); }
});

test('fix 3 (control, cost): the savepoint failure through stop with no hand edit, then the rebuild: at most one hold, none after the choice', async () => {
  const { t, older } = await failThenRebuild(failSavepoint, { edit: false });
  try {
    assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`);
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-28T09:00:00.000Z');
    const first = await teamUpdate(t, 'f3d-1');
    const x = appliedOf(first, P_ONE);
    if (!x || x.status !== 'applied') {
      await assertHeld(t, first, 'the one hold');
      assert.equal(t.reader.svc.releaseDemotionHold().ok, true);
    }
    for (const [tag, day] of [['f3d-2', '29'], ['f3d-3', '30']]) {
      streamingCapture(t.boss.db, ONE, 'rel-one', `2026-10-${day}T09:00:00.000Z`);
      const c = await teamUpdate(t, tag);
      assert.equal(appliedOf(c, P_ONE).status, 'applied', `${tag}: ${JSON.stringify(c.results)}`);
      assertNoHold(t, tag);
    }
    assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX));
  } finally { await t.stop(); }
});

test('fix 3: an app relaunch (a new process) after a clean first pass judges and changes nothing, and raises no hold', async () => {
  const { t } = await updatedWith(null);
  try {
    const asOf = storedAsOf(t.boss.db);
    const file = fs.readFileSync(baselinesFile(t.reader), 'utf8');
    assert.ok(storedHold(t.boss.db).startsWith(build.HOLD_V3_PREFIX));
    await t.reader.relaunch();
    assert.equal(storedAsOf(t.boss.db), asOf, 'the database baseline is byte-identical');
    assert.equal(fs.readFileSync(baselinesFile(t.reader), 'utf8'), file, 'and the received copy');
    const c = await teamUpdate(t, 'f3e');
    assert.equal(appliedOf(c, P_ONE).status, 'applied', JSON.stringify(c.results));
    assertNoHold(t, 'after a relaunch');
  } finally { await t.stop(); }
});

// ---------------------------------------------------------------------------------
// Plan A fix wave C1-C3: the judged-once mark is keyed by the data location as the
// file system sees it. Another spelling of the same work folder and database (a
// symlink, or another letter case on the case-insensitive macOS volume) is the
// same location, so the rebuilt object never runs a second first pass over a
// hand edit; a closed database (no source path) never marks a location.
const symlinkSpelling = (m) => {
  const link = (target) => {
    const at = `${target}-c3link`;
    try { fs.symlinkSync(target, at, 'dir'); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    return at;
  };
  return {
    workDir: path.join(link(m.ud), 'editions'),
    sourceDbPath: path.join(link(path.dirname(m.fixture.file)), path.basename(m.fixture.file)),
  };
};
const caseSpelling = (m) => {
  const upper = (p) => path.join(path.dirname(p), path.basename(p).toUpperCase());
  const spelled = { workDir: path.join(upper(m.ud), 'editions'), sourceDbPath: upper(m.fixture.file) };
  assert.ok(fs.existsSync(spelled.workDir) && fs.existsSync(spelled.sourceDbPath), 'the macOS volume ignores letter case');
  assert.notEqual(spelled.workDir, path.join(m.ud, 'editions'), 'a different spelling');
  return spelled;
};

for (const [name, spelling] of [['a symlinked', symlinkSpelling], ['a differently-cased', caseSpelling]]) {
  test(`fix wave C3: ${name} spelling of the same folder and database is one location: a savepoint failure through stop, a hand cover, the rebuild: held, cover kept, retired`, { skip: spelling === caseSpelling && process.platform !== 'darwin' && 'needs a case-insensitive volume (macOS)' }, async () => {
    const { t, older } = await failThenRebuild(failSavepoint, { edit: true, spelling });
    try {
      assert.equal(storedHold(t.boss.db), `${RETIRED}${older}`, 'the rebuilt service retired it (no second first pass over the hand cover)');
      assert.equal(t.reader.judged().size, 1, `one judged location: ${JSON.stringify([...t.reader.judged()])}`);
      const chk = await teamUpdate(t, `c3-${name}`);
      await assertHeld(t, chk, 'a hand cover after the rebuild');
      assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
    } finally { await t.stop(); }
  });
}

// Plan E (fix round 2 ruling): with no database path the location key is the
// work folder alone, so a database-less service gets the same once-per-process
// first pass as any other location: its first check judges at once, and after
// that every older 'h2:' value there is only retired. (With no path no hold
// check runs at all: perArtistHold and unpublishedPartitions return early.)
test('fix wave C3 / Plan E: with no database path the first pass runs once, keyed by the work folder; a later older value is retired, never judged again', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();                                        // the rows still equal their version-2 baseline
    const older = storedHold(t.boss.db);
    assert.ok(older.startsWith(build.HOLD_V2_PREFIX), 'a version-2 baseline is stored');
    assert.equal(jsonHold(t.reader), older, 'in both stores');
    const editions = path.join(t.reader.ud, 'editions');
    const key = `${fs.realpathSync.native(editions)}\n`;         // the work folder alone
    assert.equal(t.reader.judged().has(key), false, 'not judged yet');
    t.reader.holdVersion = CURRENT;
    await t.reader.rebuild({ over: { sourceDbPath: null } });   // the update starts with the database closed
    // First check: judged at once (the rows still equal it by the version-2 rule).
    await t.reader.as(() => t.reader.svc.checkNow());
    const h = await t.reader.localHold();
    assert.ok(h.hold_hash.startsWith(build.HOLD_V3_PREFIX));
    assert.equal(storedHold(t.boss.db), h.hold_hash, 'the database copy is the rows\' version-3 hash');
    assert.equal(jsonHold(t.reader), h.hold_hash, 'and the received copy');
    // The original, still valid version-2 value put back in both stores by hand.
    const asOf = JSON.parse(storedAsOf(t.boss.db));
    t.boss.db.prepare('UPDATE edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify({ ...asOf, __hold: older }), P_ONE);
    const doc = JSON.parse(fs.readFileSync(baselinesFile(t.reader), 'utf8'));
    doc[P_ONE] = { ...doc[P_ONE], received: older };
    fs.writeFileSync(baselinesFile(t.reader), JSON.stringify(doc));
    // Second check: the first pass is done for this key, so it is retired, not judged.
    await t.reader.as(() => t.reader.svc.checkNow());
    assert.equal(storedHold(t.boss.db), `${build.HOLD_RETIRED_PREFIX}${older}`, 'the database copy is retired, not judged into version 3');
    assert.equal(jsonHold(t.reader), `${build.HOLD_RETIRED_PREFIX}${older}`, 'and the received copy');
    // Third check: nothing changes.
    const file = fs.readFileSync(baselinesFile(t.reader), 'utf8');
    const asOfText = storedAsOf(t.boss.db);
    await t.reader.as(() => t.reader.svc.checkNow());
    assert.equal(fs.readFileSync(baselinesFile(t.reader), 'utf8'), file, 'a third check leaves the received copy byte for byte');
    assert.equal(storedAsOf(t.boss.db), asOfText, 'and the database copy');
    // The location key: the work folder alone, marked as judged.
    assert.equal(t.reader.judged().has(key), true, 'the work-folder key is marked as judged');
    const { _dataLocationKey } = require('../electron/v2/sync/edition-sync-service');
    assert.equal(_dataLocationKey(editions, null), key, 'no database path: the work folder alone');
    assert.equal(_dataLocationKey(editions, ''), key);
  } finally { await t.stop(); }
});

// The fix round 1 verifier's reproduction: a check with no database path, then
// the database opens (the host rebuilds the service with its path). The first
// pass runs at the null-path check (keyed by the work folder); a person who
// changed nothing gets no hold from the update alone.
async function nullPathThenRealPath({ handCover }) {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  await t.firstSync();
  // Still on 1.8.3: a cover set by hand on rel-twin-a (a release base rows point at; the version-2 rule sees it).
  if (handCover) handSetCover(t.boss.db, 'rel-twin-a');
  t.reader.holdVersion = CURRENT;
  await t.reader.rebuild({ over: { sourceDbPath: null } });
  await t.reader.as(() => t.reader.svc.checkNow());
  await t.reader.rebuild();                                     // the database is open: the real path
  streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-20T09:00:00.000Z');
  return t;
}
test('Plan E: a check with no database path, then one with it: a streaming capture and no hand edit, the update applies with no hold', async () => {
  const t = await nullPathThenRealPath({ handCover: false });
  try {
    const chk = await teamUpdate(t, 'pe-plain');
    assert.ok(appliedOf(chk, P_ONE), `the artist was applied: ${JSON.stringify(chk.results)}`);
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    assertNoHold(t, 'no hand edit');
    const now = await t.reader.localHold();
    assert.ok(now.hold_hash.startsWith(build.HOLD_V3_PREFIX));
    assert.equal(storedHold(t.boss.db), now.hold_hash, 'the database copy is the version-3 hash');
    assert.equal(jsonHold(t.reader), now.hold_hash, 'and the received copy');
  } finally { await t.stop(); }
});
test('Plan E: a check with no database path, then one with it: a cover set by hand before the update is held and kept', async () => {
  const t = await nullPathThenRealPath({ handCover: true });
  try {
    const chk = await teamUpdate(t, 'pe-hand');
    await assertHeld(t, chk, 'the edit made before the update');
    assert.equal(coverOf(t.boss.db, 'rel-twin-a'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});
// The fix round 2 verifier's PROBE-2: a cover set by hand on rel-one (only
// streaming rows point at it; the version-2 rule cannot see it) after the
// null-path check and before the database opens. A first pass deferred to the
// real-path service would fold the edit into the new baseline.
test('Plan E: a cover set by hand on a streaming-only release between a check with no database path and one with it is held and kept', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    t.reader.holdVersion = CURRENT;
    await t.reader.rebuild({ over: { sourceDbPath: null } });
    await t.reader.as(() => t.reader.svc.checkNow());
    handSetCover(t.boss.db, 'rel-one');
    await t.reader.rebuild();                                   // the database is open: the real path
    const chk = await teamUpdate(t, 'pe-window');
    await assertHeld(t, chk, 'a hand cover set between the two checks');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});

// Fix round 3 (verifier PC, PE): the two keys of one work folder (with and
// without the database path) count each other's first pass as done, even when
// that pass failed to write: the later service only retires, it never judges
// late with the version-2 rule, which cannot see a streaming-only cover.
test('Plan E: a first pass with no database path that fails to write through stop, a streaming-only cover set by hand, then the real path: held and kept', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    t.reader.holdVersion = CURRENT;
    const undo = failSavepoint(t);
    try {
      await t.reader.rebuild({ over: { sourceDbPath: null } });
      handSetCover(t.boss.db, 'rel-one');
      await t.reader.as(() => t.reader.svc.stop());
    } finally { undo(); }
    await t.reader.rebuild({ alreadyStopped: true });           // the real path
    const chk = await teamUpdate(t, 'pe-pc');
    await assertHeld(t, chk, 'a hand cover after a failed null-path first pass');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});
test('Plan E: a first pass with the real path that fails to write through stop, a streaming-only cover set by hand, then no database path, then the real path: held and kept', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    t.reader.holdVersion = CURRENT;
    const undo = failSavepoint(t);
    try {
      await t.reader.rebuild();                                 // the real path
      handSetCover(t.boss.db, 'rel-one');
      await t.reader.as(() => t.reader.svc.stop());
    } finally { undo(); }
    await t.reader.rebuild({ alreadyStopped: true, over: { sourceDbPath: null } });
    await t.reader.rebuild();
    const chk = await teamUpdate(t, 'pe-pe');
    await assertHeld(t, chk, 'a hand cover after a failed real-path first pass');
    assert.equal(coverOf(t.boss.db, 'rel-one'), 'https://example.invalid/mine.jpg', 'the cover is kept');
  } finally { await t.stop(); }
});
// Fix round 3 (verifier PJ): the database is still closed when the database-less
// service starts (getDb throws), then opens. Nothing was judged at the start, so
// nothing is marked then: the first check with the database open judges once,
// and an update with no hand edit applies with no hold.
test('Plan E: no database path and the database closed at start, then open: no hand edit, the update applies with no hold', async () => {
  const t = await twoApps({ writerHoldVersion: CURRENT - 1, readerHoldVersion: CURRENT - 1 });
  try {
    await t.firstSync();
    t.reader.holdVersion = CURRENT;
    const db = t.boss.db;
    let closed = true;
    await t.reader.rebuild({ over: { sourceDbPath: null, getDb: () => { if (closed) throw new Error('[db] Database not initialized (test)'); return db; } } });
    closed = false;
    await t.reader.receive();
    await t.reader.rebuild();                                   // the real path
    streamingCapture(t.boss.db, ONE, 'rel-one', '2026-10-20T09:00:00.000Z');
    const chk = await teamUpdate(t, 'pe-pj');
    assert.ok(appliedOf(chk, P_ONE), `the artist was applied: ${JSON.stringify(chk.results)}`);
    assert.equal(appliedOf(chk, P_ONE).status, 'applied', JSON.stringify(chk.results));
    assertNoHold(t, 'the database opened after the start');
  } finally { await t.stop(); }
});

test('fix wave C1: the location key (unit): one key per real folder and file; a path that does not exist keeps its resolved spelling', () => {
  const { _dataLocationKey } = require('../electron/v2/sync/edition-sync-service');
  const dir = fs.mkdtempSync(path.join(BASE, 'c1key-'));
  fs.mkdirSync(path.join(dir, 'editions'));
  fs.writeFileSync(path.join(dir, 'db.sqlite'), '');
  const link = `${dir}-link`;
  fs.symlinkSync(dir, link, 'dir');
  const real = _dataLocationKey(path.join(dir, 'editions'), path.join(dir, 'db.sqlite'));
  assert.equal(_dataLocationKey(path.join(link, 'editions'), path.join(link, 'db.sqlite')), real, 'a symlinked spelling');
  assert.equal(_dataLocationKey(path.join(link, '.', 'editions'), path.join(link, 'x', '..', 'db.sqlite')), real, 'a dotted spelling');
  // A different database in the same work folder (the bundle-run sandbox) is another location.
  fs.writeFileSync(path.join(dir, 'other.sqlite'), '');
  assert.notEqual(_dataLocationKey(path.join(dir, 'editions'), path.join(dir, 'other.sqlite')), real);
  // Plan E: with no database path the key is the work folder alone, one key per real folder.
  const bare = _dataLocationKey(path.join(dir, 'editions'), null);
  assert.equal(bare, `${fs.realpathSync.native(path.join(dir, 'editions'))}\n`);
  assert.equal(_dataLocationKey(path.join(link, 'editions'), null), bare, 'a symlinked spelling of the work folder');
  assert.equal(_dataLocationKey(path.join(link, '.', 'editions'), ''), bare, 'a dotted spelling, an empty database path');
  assert.notEqual(bare, real, 'a database-less key is not the key with the database');
  // A path that does not exist yet falls back to path.resolve.
  const missing = path.join(dir, 'not-yet', 'editions');
  assert.equal(_dataLocationKey(missing, path.join(dir, 'not-yet.sqlite')), `${path.resolve(missing)}\n${path.resolve(path.join(dir, 'not-yet.sqlite'))}`);
});
