'use strict';

// Release 18 sync-wire, END TO END on the real 0001-0014 migrations (PGlite,
// tests/helpers/team-sync-owner-world.js), with NO environment flags: the
// writer's base format follows its cutover record (team-flags), exactly as a
// packaged app opened from Finder.
//
//   1. Before the cutover: the writer builds format-1 base editions; the
//      manager's Mac mini (Al) applies them; Al's Spotify lease is refused in
//      words naming Alec, and the writer's own capture lease is refused too
//      (self words); nothing reaches capture_leases.
//   2. A seed with a failed partition does NOT cut over (no record, format 1,
//      the gate stays shut) and says so; the re-run with zero failures records
//      the cutover; the next base build is format 2; a third run says the team
//      already uses shared history.
//   3. Al applies base v2 + the service seeds: rows identical to the writer's,
//      and Al's gate opens on the format-2 base alone.
//   4. Al takes the Spotify lease, captures (a new metric point), publishes a
//      service edition; the writer's service receiver (the real edition sync
//      service) applies it; rows identical on both Macs.
//   5. While Al holds Spotify, the writer's Spotify capture is refused with
//      the named-person message; the lease expiring frees it.
//   6. (fix round 1) The writer loses its cutover record: it sees it
//      (cutoverLost), Al refuses its format-1 bases and changes nothing, and a
//      seed re-run (nothing sent) records it again; format-2 bases apply.

const W = require('./helpers/team-sync-owner-world');
// The helper turns the env pair on for its own tests; this file runs without it.
delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const { assert, fs, path, world, ownerMac, teammate, totals, fingerprint, build, reg, addPoint, tiktok, tiktokRow, expireLeases, ONE, TWO, KIT, NOW, BASE } = W;
const test = require('node:test');
const flags = require('../electron/v2/sync/team-flags');
const teamCapture = require('../electron/capture/team-capture');
const seedMod = require('../electron/v2/sync/service-seed');
const { signEdition } = require('../electron/v2/sync/edition-signature');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const { createCaptureGate, appliedFormat2Base, GATE_CODE } = require('../electron/v2/sync/capture-gate');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const AL = '44444444-4444-4444-8444-444444444444';
const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };
const liveLeases = async (w) => (await w.server.sql("SELECT service FROM public.capture_leases WHERE state = 'live'")).map((r) => r.service);
const serviceHeads = async (w) => (await w.server.sql("SELECT partition_key, seq FROM public.edition_heads WHERE partition_key ~ '^artist:[^:]+:' ORDER BY partition_key"))
  .map((r) => `${r.partition_key}#${r.seq}`);

/** One base edition of `acc` built in the format THIS process decides (buildFormat, no override). */
async function publishBase(w, o, acc) {
  const pk = `artist:${w.aid[acc]}`;
  const heads = await o.relay.rpc('edition_heads_since_v2', { p_org_id: w.org, p_since: null });
  const h = heads.find((x) => x.partition_key === pk);
  const r = build.buildEdition({ sourceDbPath: o.file, partition: build.artistPartition(acc), outDir: path.join(BASE, `base-out-${Date.now()}-${acc}`), now: NOW, force: true, minSeq: (h ? Number(h.seq) : 0) + 1 });
  const bytes = fs.readFileSync(r.filePath);
  const objectPath = `${w.org}/${w.aid[acc]}/${r.seq}.sae`;
  await o.relay.storage.upload('editions', objectPath, bytes, { upsert: false });
  await o.relay.rpc('edition_commit', {
    p_org_id: w.org, p_install_id: o.ctx.installId, p_partition_key: pk, p_seq: r.seq, p_object_path: objectPath,
    p_sha256: r.sha256, p_size_bytes: r.sizeBytes, p_signature: signEdition(bytes, w.keys.owner.signPrivPkcs8),
    p_manifest_meta: { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} },
  });
  build.recordBuiltEdition(o.db, r);
  return r.manifest.format;
}
async function publishAllBase(w, o) {
  const formats = [];
  for (const acc of [ONE, TWO, KIT]) formats.push(await publishBase(w, o, acc));
  return formats;
}

test('seed -> cutover -> base v2 -> the manager captures under its own lease -> both Macs identical; the lease blocks the writer by name until it expires', async () => {
  // The writer's persisted settings (in memory): team sync on, the switch on.
  const settings = { editionSync: true, teamCapture: true };
  flags._setSettingsLoaderForTests(() => settings);
  const saves = [];
  const markCutover = (opts) => flags.markTeamCutoverDone({ ...opts, save: async (patch) => { saves.push(patch); Object.assign(settings, patch); return { success: true }; } });

  const w = await world();
  await w.server.profile(AL, 'Al');
  const o = ownerMac(w);
  const boss = teammate(w, 'boss');

  // The writer: the REAL edition sync service (role from device_touch), no env.
  const ud = path.join(BASE, `wire-ud-${Date.now()}`);
  let writerMgr = null;
  const svc = createEditionSyncService({
    relay: o.relay,
    getIdentity: async () => ({ signedIn: true, orgId: w.org, installId: o.ctx.installId }),
    getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: o.file, getDb: () => o.db, userDataDir: ud, workDir: path.join(ud, 'editions'),
    quietMs: 10 * 60 * 60 * 1000, minIntervalMs: 10 * 60 * 60 * 1000,
    env: {},
    teamCapture: { teamCaptureFlags: () => ({ enabled: true }), teamConfig: () => ({ lease: writerMgr }) },
    seedPublishRetryMs: 0,
    markCutover,
  });
  assert.ok(svc.serviceEditions, 'receiving is on with no environment (fix round 3)');
  writerMgr = createCaptureLeaseManager({ relay: o.relay, getContext: async () => o.ctx, timers: TIMERS, gate: (a) => svc.serviceEditions.captureGate(a) });

  // Al's Mac mini: its own gate over its own database (it never writes a cutover record).
  const bossGate = createCaptureGate({
    getDb: () => boss.db, getContext: async () => ({ isWriter: false }), cutoverDone: () => false,
    writerLabel: () => 'Alec’s MacBook Pro',
  });
  boss.mgr = createCaptureLeaseManager({ relay: boss.relay, getContext: async () => boss.ctx, timers: TIMERS, gate: (a) => bossGate.check(a) });

  await svc.start();
  try {
    assert.equal(await svc.role(), 'writer');

    // ── 1. before the cutover ────────────────────────────────────────────────
    assert.equal(flags.teamCutoverDone(), false);
    assert.equal(build.buildFormat({}), 1, 'format 1 until the cutover');
    assert.deepEqual(await publishAllBase(w, o), [1, 1, 1]);
    await boss.base.checkNow();
    assert.equal(totals(boss.db), totals(o.db), 'format-1 base editions carry the streaming rows');
    assert.equal(appliedFormat2Base(boss.db), false);

    const bossTry = await boss.mgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] });
    assert.deepEqual([bossTry.ok, bossTry.code, bossTry.self, bossTry.by], [false, GATE_CODE, false, 'Alec']);
    assert.equal(teamCapture.leaseRefusalMessage('spotify', bossTry), 'Streaming captures start after Alec publishes the team’s streaming history.');
    const writerTry = await writerMgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] });
    assert.deepEqual([writerTry.ok, writerTry.code, writerTry.self], [false, GATE_CODE, true]);
    assert.match(teamCapture.leaseRefusalMessage('spotify', writerTry), /^Streaming captures start after you publish the team’s streaming history \(Settings › Team › Streaming history\)\.$/);
    assert.deepEqual(await liveLeases(w), [], 'no refused capture reached the server');
    assert.deepEqual(await serviceHeads(w), [], 'nothing was published before the cutover');

    // ── 2. a seed with a failure does not cut over; the clean re-run does ───
    w.server.failNext('capture_lease_acquire', { code: 'E_LEASE_NOT_PERMITTED' });
    const partial = await svc.serviceEditions.seedRun();
    assert.equal(partial.ok, true, JSON.stringify(partial));
    assert.deepEqual([partial.published, partial.failed.length], [3, 1], JSON.stringify(partial));
    assert.deepEqual(partial.cutover, { done: false, reason: 'incomplete' });
    assert.equal(seedMod.cutoverText(partial.cutover), seedMod.CUTOVER_INCOMPLETE_WORDS);
    assert.match(partial.text, /1 wasn’t published: .+ \(the team server refused it\)\. Run this again later; it only sends what is still missing\.$/);
    assert.deepEqual(saves, [], 'no cutover record');
    assert.equal(flags.teamCutoverDone(), false);
    assert.equal(build.buildFormat({}), 1, 'still format 1');
    assert.equal(svc.serviceEditions.captureGateOpen(), false);
    assert.equal(svc.status().serviceEditions.cutoverLost, false, 'its own seed copies are no sign of a lost record');
    assert.equal((await writerMgr.acquire({ service: 'apple', accountId: TWO, artistId: w.aid[TWO] })).code, GATE_CODE);

    // Fix round 1 (medium): between a partial and a clean seed run, Al already
    // holds the seeded service partitions (seed copies of the writer's own
    // rows). The writer's next format-1 bases must still apply on his Mac:
    // nothing teammate-captured exists yet, so nothing can be wiped, and his
    // social numbers must not freeze until the re-run.
    for (let i = 0; i < 3; i += 1) await boss.svc.checkNow();
    const seededOnAl = boss.db.prepare("SELECT COUNT(*) AS n FROM edition_reader_state WHERE partition GLOB 'artist:*:*'").get().n;
    assert.equal(seededOnAl, 3, 'Al received the 3 published seeds');
    tiktok(o.db, TWO, 4242, '18'); // the writer's social sweep in the meantime
    assert.deepEqual(await publishAllBase(w, o), [1, 1, 1]);
    const mid = await boss.base.checkNow();
    const refusedMid = (mid.results || []).filter((x) => x.status === 'refused');
    assert.deepEqual(refusedMid, [], JSON.stringify(mid));
    assert.notEqual(mid.status, 'partial', JSON.stringify(mid));
    assert.equal(totals(boss.db), totals(o.db), 'Al keeps up with the writer between the runs');
    assert.equal(tiktokRow(boss.db, 4242) && tiktokRow(boss.db, 4242).account_id, TWO, 'the seeded artist’s social numbers keep arriving');
    assert.equal(appliedFormat2Base(boss.db), false, 'a format-1 base never opens Al’s gate');

    const clean = await svc.serviceEditions.seedRun();
    assert.deepEqual([clean.ok, clean.published, clean.already, clean.failed.length, clean.stopped], [true, 1, 3, 0, false], JSON.stringify(clean));
    assert.equal(clean.cutover.done, true);
    assert.equal(clean.cutover.already, false);
    assert.equal(seedMod.cutoverText(clean.cutover), seedMod.CUTOVER_DONE_WORDS);
    assert.equal(saves.length, 1);
    assert.ok(Number.isFinite(Date.parse(saves[0][flags.CUTOVER_KEY])), 'the record is an ISO time');
    assert.equal(flags.teamCutoverDone(), true);
    assert.equal(build.buildFormat({}), 2, 'the next base build is format 2');
    assert.equal(svc.serviceEditions.captureGateOpen(), true, 'the writer’s gate opened on its own record');
    assert.equal(svc.serviceEditions.seedProgress().state, 'done');

    const third = await svc.serviceEditions.seedRun();
    assert.deepEqual([third.published, third.cutover.done, third.cutover.already], [0, true, true]);
    assert.equal(saves.length, 1, 'idempotent: the first record is kept');

    // ── 3. base v2 reaches Al; his gate opens on it ──────────────────────────
    assert.equal(bossGate.isOpen(), false, 'service seeds alone never open a reader’s gate');
    assert.deepEqual(await publishAllBase(w, o), [2, 2, 2]);
    for (let i = 0; i < 3; i += 1) {
      await svc.serviceEditions.checkNow();
      await boss.base.checkNow();
      await boss.svc.checkNow();
    }
    assert.equal(appliedFormat2Base(boss.db), true);
    assert.deepEqual(fingerprint(boss.db), fingerprint(o.db), 'Al = Alec after the cutover');
    assert.equal(await bossGate.check({ service: 'spotify' }), null);

    // ── 4. Al captures Spotify for Elias under his own lease ───────────────────
    const held = await boss.mgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] });
    assert.equal(held.ok, true, JSON.stringify(held));
    const cu = await boss.svc.catchUp({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE], lease: boss.mgr.current() });
    assert.equal(cu.ok, true, JSON.stringify(cu));
    addPoint(boss.db, 'rel-one', 'spotify', '20', 140); // the capture (simulated): one new day of streams
    const shared = await boss.publisher.publishServiceCapture({ service: 'spotify', accountId: ONE, lease: boss.mgr });
    assert.equal(shared.status, 'committed', JSON.stringify(shared));
    assert.ok((await serviceHeads(w)).includes(`artist:${w.aid[ONE]}:spotify#2`), 'Al’s edition is seq 2 on top of the seed');

    // ── 5. the writer is blocked by name while Al holds Spotify ──────────────
    const blocked = await writerMgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] });
    assert.deepEqual([blocked.ok, blocked.code], [false, 'E_LEASE_HELD']);
    assert.equal(blocked.holder && blocked.holder.user, 'Al');
    assert.match(teamCapture.leaseRefusalMessage('spotify', blocked), /^Al is capturing Spotify( for [^.]+)? right now( \(since [^)]+\))?\. Only one person can use the Spotify login at a time, so try again when they finish\.$/);

    // The writer's service receiver (the real service) applies Al's edition.
    await svc.serviceEditions.checkNow();
    assert.equal(o.db.prepare("SELECT streams FROM release_metric_points WHERE release_id = 'rel-one' AND platform_key = 'spotify' AND captured_at LIKE '2026-10-20%'").get().streams, 140);
    assert.deepEqual(fingerprint(o.db), fingerprint(boss.db), 'rows identical on both Macs');
    assert.match(totals(o.db), /^spotify=362\/5 /);

    // Al's lease expires (no heartbeat for 6 minutes): Spotify is free again.
    await expireLeases(w);
    const freed = await writerMgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] });
    assert.equal(freed.ok, true, JSON.stringify(freed));
    await writerMgr.release('released');
    assert.equal(reg.servicePartition(ONE, 'spotify'), `artist:${ONE}:spotify`);
    assert.equal(svc.status().serviceEditions.cutoverLost, false);

    // ── 6. fix round 1: the writer loses its cutover record; recovery ────────
    delete settings[flags.CUTOVER_KEY]; // a settings reset on the main computer
    flags._setSettingsLoaderForTests(() => settings);
    assert.equal(build.buildFormat({}), 1, 'back to format 1');
    assert.equal(svc.status().serviceEditions.cutoverLost, true, 'the writer sees it: it holds Al’s Spotify edition and has no record');
    assert.deepEqual(await publishAllBase(w, o), [1, 1, 1]);
    const lost = await boss.base.checkNow();
    const refusedLost = (lost.results || []).filter((x) => x.status === 'refused').map((x) => x.code);
    assert.deepEqual(refusedLost, ['E_EDITION_FORMAT_DOWNGRADE', 'E_EDITION_FORMAT_DOWNGRADE'], JSON.stringify(lost));
    assert.deepEqual(fingerprint(boss.db), fingerprint(o.db), 'nothing on Al’s Mac changed (the streaming rows are the same)');
    // The re-run (everything already shared) sends nothing and records it again.
    const recover = await svc.serviceEditions.seedRun();
    assert.deepEqual([recover.ok, recover.published, recover.already, recover.failed.length], [true, 0, 4, 0], JSON.stringify(recover));
    assert.deepEqual([recover.cutover.done, recover.cutover.already], [true, false]);
    assert.equal(saves.length, 2, 'recorded again');
    assert.equal(build.buildFormat({}), 2);
    assert.equal(svc.status().serviceEditions.cutoverLost, false);
    assert.deepEqual(await publishAllBase(w, o), [2, 2, 2]);
    const back = await boss.base.checkNow();
    assert.deepEqual((back.results || []).filter((x) => x.status === 'refused'), [], JSON.stringify(back));
    assert.deepEqual(fingerprint(boss.db), fingerprint(o.db), 'Al = Alec again');
  } finally {
    await svc.stop();
    flags._resetForTests();
  }
});
