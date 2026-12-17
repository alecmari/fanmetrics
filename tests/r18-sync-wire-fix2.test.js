'use strict';

// Release 18 sync-wire, BUILDER fix round 2 (on the real 0001-0014 migrations,
// PGlite, tests/helpers/team-sync-owner-world.js).
//
// Pins:
//   1. (medium) Before the team cutover the main computer's own streaming and
//      pitch writes run UNLEASED, exactly as with the switch off: the Spotify
//      sweep (runUnderServiceLease) runs and writes, nothing reaches
//      capture_leases or the service heads. After the cutover they take the
//      lock again. A sweep that is still skipped says so (scraper-runner).
//   2. (low) The seed compares the team's head with this Mac's rows: a
//      partition the main computer changed after its own seed copy is
//      'changed' and the run sends it as the next seq, under a capture lease
//      that passes the pre-cutover gate; a write that lands while a run goes
//      fails that run (no cutover) instead of being left behind.
//   3. (low) A main computer that lost its cutover record sees it even when no
//      teammate has published yet (cutover-seen.json), and keeps its lock.
//   4. (low) E_SEED_FLAGS_OFF names "Streaming captures on this Mac" and the restart.

const W = require('./helpers/team-sync-owner-world');
// The helper turns the env pair on for its own tests; the real-service test runs without it.
delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const { assert, fs, path, world, ownerMac, teammate, settleAll, totals, reg, addPoint, ONE, TWO, KIT, BASE } = W;
const test = require('node:test');
const flags = require('../electron/v2/sync/team-flags');
const teamCapture = require('../electron/capture/team-capture');
const seedMod = require('../electron/v2/sync/service-seed');
const leaseRun = require('../electron/team/service-lease-run');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const { GATE_CODE } = require('../electron/v2/sync/capture-gate');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };
const liveLeases = async (w) => (await w.server.sql("SELECT service FROM public.capture_leases WHERE state = 'live'")).map((r) => r.service);
const serviceHeads = async (w) => (await w.server.sql("SELECT partition_key, seq FROM public.edition_heads WHERE partition_key ~ '^artist:[^:]+:' ORDER BY partition_key"))
  .map((r) => `${r.partition_key}#${r.seq}`);
const leaseLog = (w) => w.server.sql('SELECT service, kind, end_reason, committed_seqs FROM public.capture_lease_log ORDER BY id');
const spotifyPoint = (db, day, rel = 'rel-one') => db.prepare("SELECT streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify' AND captured_at LIKE ?").get(rel, `2026-10-${day}%`);

function seedDeps(w, o, extra = {}) {
  return {
    relay: o.relay,
    getContext: async () => ({ ...o.ctx, isWriter: true }),
    getDb: () => o.db,
    flagsOn: () => true,
    lease: () => o.mgr,
    // As serviceEditions.catchUpPartition: the seed's keepOwnNewer goes through.
    catchUp: async (partition, lease, opts = {}) => {
      const sp = reg.parseServicePartition(partition);
      const r = await o.svc.catchUp({ service: sp.service, accountId: sp.accountId, artistId: opts.artistId, lease, ...(opts.keepOwnNewer ? { keepOwnNewer: true } : {}) });
      if (!r.ok) { const e = new Error(r.message || r.code); e.code = r.code; throw e; }
    },
    publishNow: async (partition, ctx) => {
      const sp = reg.parseServicePartition(partition);
      const r = await o.publisher.publishServiceCapture({ service: sp.service, accountId: sp.accountId, lease: ctx, inCommit: true });
      return r && r.ok === false ? { ...r, error: r.message || r.code } : r;
    },
    landed: (partition) => {
      const sp = reg.parseServicePartition(partition);
      return o.publisher.checkLanded({ service: sp.service, accountId: sp.accountId });
    },
    resolveArtistId: async (acc) => w.aid[acc] || null,
    publishRetryMs: 0,
    sleep: async () => {},
    ...extra,
  };
}

test('fix 1 + 3: before the cutover the main computer’s sweep runs unleased; after it the lock applies; a lost record is seen with no teammate partition and keeps the lock', async () => {
  const settings = { editionSync: true, teamCapture: true };
  flags._setSettingsLoaderForTests(() => settings);
  const saves = [];
  const markCutover = (opts) => flags.markTeamCutoverDone({ ...opts, save: async (patch) => { saves.push(patch); Object.assign(settings, patch); return { success: true }; } });

  const w = await world();
  const o = ownerMac(w);
  const ud = path.join(BASE, `fix2-ud-${Date.now()}`);
  const workDir = path.join(ud, 'editions');
  let writerMgr = null;
  const svc = createEditionSyncService({
    relay: o.relay,
    getIdentity: async () => ({ signedIn: true, orgId: w.org, installId: o.ctx.installId }),
    getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: o.file, getDb: () => o.db, userDataDir: ud, workDir,
    quietMs: 10 * 60 * 60 * 1000, minIntervalMs: 10 * 60 * 60 * 1000,
    env: {},
    teamCapture: { teamCaptureFlags: () => ({ enabled: true }), teamConfig: () => ({ lease: writerMgr }) },
    seedPublishRetryMs: 0,
    markCutover,
    // As main wires it: no bundle journal, no live lease -> no local write active.
    localWriteActive: () => !!(writerMgr && writerMgr.current()),
  });
  const se = svc.serviceEditions;
  writerMgr = createCaptureLeaseManager({ relay: o.relay, getContext: async () => o.ctx, timers: TIMERS, gate: (a) => se.captureGate(a) });
  // What team-capture-wiring does on the main computer (the switch on).
  teamCapture.configureTeamCapture({ enabled: true, lease: writerMgr, unleasedNow: () => se.writerUnleased() });
  assert.equal(se.writerUnleased(), false, 'not started: never unleased');

  await svc.start();
  try {
    assert.equal(await svc.role(), 'writer');
    assert.equal(flags.teamCutoverDone(), false);

    // ── a partial seed: some seed copies on the server, no cutover ───────────
    w.server.failNext('capture_lease_acquire', { code: 'E_LEASE_NOT_PERMITTED' });
    const partial = await se.seedRun();
    assert.deepEqual([partial.ok, partial.published, partial.failed.length, partial.cutover.done], [true, 3, 1, false], JSON.stringify(partial));
    // The refused acquire is the first partition (Elias · Spotify); Elias Alias's Spotify got its copy.
    assert.equal((await serviceHeads(w)).includes(`artist:${w.aid[TWO]}:spotify#1`), true);
    assert.equal((await serviceHeads(w)).some((h) => h.startsWith(`artist:${w.aid[ONE]}:spotify#`)), false);

    // ── before the cutover: the writer writes unleased ───────────────────────
    assert.equal(se.writerUnleased(), true);
    assert.equal(teamCapture.teamLockApplies('spotify'), false, 'the Spotify sweep needs no lock yet');
    assert.equal(teamCapture.teamLockApplies('groover'), false, 'nor a pitch write');
    assert.equal(leaseRun.leaseRequiredFor('spotify'), false);
    let wrote = 0;
    const headsBefore = await serviceHeads(w);
    const sweep = await leaseRun.runUnderServiceLease({
      service: 'spotify', accountId: TWO, label: 'sweep',
      commit: async () => { wrote += 1; addPoint(o.db, 'rel-two', 'spotify', '19', 99); return 'swept'; },
    });
    assert.deepEqual(sweep, { ok: true, team: false, value: 'swept' }, 'the daily sweep runs and writes (before: E_LEASE_PRE_CUTOVER, skipped)');
    assert.equal(wrote, 1);
    assert.equal(spotifyPoint(o.db, '19', 'rel-two').streams, 99);
    assert.deepEqual(await liveLeases(w), [], 'no lease taken');
    assert.deepEqual(await serviceHeads(w), headsBefore, 'nothing published: format-1 bases carry the row');
    // The lease manager itself still refuses a non-seed lease (anyone asking directly).
    assert.equal((await writerMgr.acquire({ service: 'spotify', accountId: ONE, artistId: w.aid[ONE] })).code, GATE_CODE);
    // The writer's own service receiver never puts its seed copy back over the
    // newer rows (equal seq, drifted hash, no lease: re-applied before the fix).
    for (let i = 0; i < 2; i += 1) await se.checkNow();
    assert.equal(spotifyPoint(o.db, '19', 'rel-two') && spotifyPoint(o.db, '19', 'rel-two').streams, 99, 'the unleased sweep survives the receiver');

    // ── the clean seed sends the newer rows and records the cutover ──────────
    const run = await se.seedRun();
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.deepEqual([run.published, run.updated, run.failed.length, run.cutover.done], [2, 1, 0, true], JSON.stringify(run));
    const heads = await serviceHeads(w);
    assert.ok(heads.includes(`artist:${w.aid[TWO]}:spotify#2`), 'the team head holds the sweep');
    assert.ok(heads.includes(`artist:${w.aid[ONE]}:spotify#1`), 'the missing one went as seq 1');
    assert.equal(spotifyPoint(o.db, '19', 'rel-two').streams, 99);
    assert.ok(fs.existsSync(path.join(workDir, 'cutover-seen.json')), 'the cutover is remembered apart from settings');
    assert.equal(se.writerUnleased(), false);
    assert.equal(teamCapture.teamLockApplies('spotify'), true, 'after the cutover every write takes the lock');
    assert.equal(leaseRun.leaseRequiredFor('spotify'), true);
    assert.equal(svc.status().serviceEditions.cutoverLost, false);

    // ── fix 3: the record is lost before any teammate published ──────────────
    delete settings[flags.CUTOVER_KEY]; // a settings reset on the main computer
    flags._setSettingsLoaderForTests(() => settings);
    assert.equal(flags.teamCutoverDone(), false);
    const senders = o.db.prepare("SELECT as_of_json FROM edition_reader_state WHERE partition GLOB 'artist:*:*'").all()
      .map((r) => JSON.parse(r.as_of_json).__sender);
    assert.ok(senders.length > 0 && senders.every((s) => s === w.dev.owner), 'only the writer’s own seed copies: the round-1 evidence is absent');
    assert.equal(svc.status().serviceEditions.cutoverLost, true, 'readers may hold format-2 bases: the writer is warned');
    assert.equal(se.writerUnleased(), false, 'a lost record never makes the writer write unleased');
    assert.equal(teamCapture.teamLockApplies('spotify'), true);
    // The re-run records it again; the warning goes.
    const again = await se.seedRun();
    assert.deepEqual([again.ok, again.published, again.failed.length, again.cutover.done], [true, 0, 0, true], JSON.stringify(again));
    assert.equal(svc.status().serviceEditions.cutoverLost, false);
  } finally {
    await svc.stop();
    teamCapture.configureTeamCapture({ lease: null, unleasedNow: null });
    teamCapture.teamConfig().enabled = null;
    flags._resetForTests();
  }
});

test('fix 2: a partition changed after its seed copy is re-sent as the next seq (through the shut gate); the Mac mini ends identical', async () => {
  const w = await world();
  const o = ownerMac(w);
  const boss = teammate(w, 'boss');
  for (const acc of [ONE, TWO, KIT]) await o.publishBase(acc);
  // The main computer before the cutover: its gate refuses every non-seed lease.
  const asked = [];
  o.mgr = createCaptureLeaseManager({ relay: o.relay, getContext: async () => o.ctx, timers: TIMERS, gate: async (a) => { asked.push(a.kind); return { code: GATE_CODE, self: true }; } });
  const seed = seedMod.createServiceSeed(seedDeps(w, o));
  const first = await seed.run();
  assert.deepEqual([first.ok, first.published, first.failed.length], [true, 4, 0], JSON.stringify(first));
  assert.ok(first.items.every((i) => i.outcome === 'published'));

  // The writer captures unleased (switch off and on, or fix 1) after its copy.
  addPoint(o.db, 'rel-one', 'spotify', '21', 77);
  const p = await seed.plan();
  assert.equal(p.ok, true, JSON.stringify(p));
  const one = p.items.find((i) => i.accountId === ONE && i.service === 'spotify');
  assert.equal(one.state, 'changed', 'the head is this Mac’s own seq 1 and the rows changed since (before: shared)');
  assert.deepEqual([p.missing, p.changed, p.shared], [0, 1, 3]);

  const r = await seed.run();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.published, r.updated, r.already, r.failed.length, r.unverified], [1, 1, 3, 0, undefined], JSON.stringify(r));
  assert.equal(r.text, 'Updated 1 history the team already had with what this Mac collected after its first copy. 3 already had history on the team and were left alone.');
  assert.ok((await serviceHeads(w)).includes(`artist:${w.aid[ONE]}:spotify#2`), 'the newer rows are the team’s head');
  const last = (await leaseLog(w)).slice(-1)[0];
  assert.deepEqual([last.service, last.kind, last.end_reason, last.committed_seqs.map(Number)], ['spotify', 'capture', 'released', [2]]);
  assert.deepEqual(asked, [], 'the seed’s own leases never ask the gate');
  assert.deepEqual(await liveLeases(w), []);
  const after = await seed.plan();
  assert.ok(after.items.every((i) => i.state === 'shared'), JSON.stringify(after.items));

  await settleAll(o, [boss], null, 'the update');
  assert.equal(totals(boss.db), totals(o.db), 'a Mac that resets to the head loses nothing');
  assert.equal(spotifyPoint(boss.db, '21').streams, 77);
});

test('fix 2: a write that lands while a run goes fails that run (no cutover), and the re-run sends it', async () => {
  const w = await world();
  const o = ownerMac(w);
  for (const acc of [ONE, TWO, KIT]) await o.publishBase(acc);
  let wroteDuring = false;
  const base = seedDeps(w, o);
  const seed = seedMod.createServiceSeed({
    ...base,
    publishNow: async (partition, ctx) => {
      const out = await base.publishNow(partition, ctx);
      // The writer's unleased sweep lands right after Elias's Spotify copy went.
      if (!wroteDuring && partition === reg.servicePartition(ONE, 'spotify')) { wroteDuring = true; addPoint(o.db, 'rel-one', 'spotify', '22', 55); }
      return out;
    },
  });
  const r = await seed.run();
  assert.equal(wroteDuring, true);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.published, 4);
  assert.deepEqual(r.failed.map((f) => [f.service, f.code]), [['spotify', 'E_SEED_CHANGED']], 'the run checks again before it reports success');
  assert.match(r.text, /1 wasn’t published: .+ · Spotify \(this Mac collected more while it was being published\)\. Run this again later/);

  const again = await seed.run();
  assert.deepEqual([again.published, again.updated, again.failed.length], [1, 1, 0], JSON.stringify(again));
  assert.ok((await serviceHeads(w)).includes(`artist:${w.aid[ONE]}:spotify#2`));

  // A run whose check afterwards cannot be made is unverified: never a cutover.
  let heads = 0;
  const flaky = seedMod.createServiceSeed({
    ...base,
    relay: { ...o.relay, rpc: async (name, args) => {
      if (name === 'edition_heads_since_v2' && ++heads > 1) { const e = new Error('offline'); e.code = 'E_RELAY_OFFLINE'; throw e; }
      return o.relay.rpc(name, args);
    } },
  });
  const unverified = await flaky.run();
  assert.deepEqual([unverified.ok, unverified.failed.length, unverified.unverified], [true, 0, true], JSON.stringify(unverified));
  assert.match(unverified.text, /This Mac could not check afterwards that the team has everything\. Run this again later/);
});

test('fix 2: seedUpdate passes the pre-cutover gate; every other capture lease is still refused before the server', async () => {
  const calls = [];
  const transport = {
    acquire: async (a) => { calls.push(['acquire', a.service, a.kind]); return { lease_id: `L-${a.service}`, fence: 1, server_now: new Date().toISOString() }; },
    heartbeat: async () => ({ ok: true }),
    release: async () => ({ ok: true }),
    status: async () => [],
  };
  const mgr = createCaptureLeaseManager({
    transport, timers: TIMERS, getContext: async () => ({ signedIn: true, orgId: 'o', installId: 'i' }),
    gate: async () => ({ code: GATE_CODE, self: true }),
  });
  const shut = await mgr.acquire({ service: 'spotify', accountId: 'acc', artistId: 'art' });
  assert.equal(shut.code, GATE_CODE);
  assert.deepEqual(calls, []);
  const upd = await mgr.acquire({ service: 'spotify', accountId: 'acc', artistId: 'art', kind: 'capture', seedUpdate: true });
  assert.equal(upd.ok, true);
  assert.deepEqual(calls, [['acquire', 'spotify', 'capture']]);
  await mgr.release('released');
});

test('fix 1: team-capture asks the unleased hook only with the flag on and for a locked service; a throwing hook keeps the lock', () => {
  try {
    let hook = true;
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => { if (hook instanceof Error) throw hook; return hook; } });
    assert.equal(teamCapture.teamLockApplies('spotify'), false);
    assert.equal(teamCapture.teamLockApplies('submithub'), false);
    hook = false;
    assert.equal(teamCapture.teamLockApplies('spotify'), true);
    hook = new Error('closed');
    assert.equal(teamCapture.teamLockApplies('spotify'), true, 'fails closed');
    hook = 'yes';
    assert.equal(teamCapture.teamLockApplies('spotify'), true, 'only a strict true unlocks');
    teamCapture.configureTeamCapture({ unleasedNow: null });
    assert.equal(teamCapture.teamLockApplies('spotify'), true);
    assert.equal(teamCapture.teamLockApplies('tiktok'), false);
  } finally {
    teamCapture.configureTeamCapture({ unleasedNow: null });
    teamCapture.teamConfig().enabled = null;
  }
});

test('fix 1: wiring hands the edition service’s writerUnleased to team-capture and clears it on disconnect', async () => {
  const { createTeamCaptureWiring } = require('../electron/team/team-capture-wiring');
  const configured = [];
  const tc = {
    teamCaptureFlags: () => ({ enabled: true }),
    configureTeamCapture: (o) => configured.push(o),
    connectLeaseRelay: () => ({ on: () => () => {}, status: () => ({}) }),
    disconnectLeaseRelay: async () => true,
  };
  const handlers = { setTeamCaptureLeaseManager() {}, setTeamCapturePartitionSource() {} };
  let unleased = true;
  const se = { publishNow() {}, catchUpPartition() {}, resolveArtistId() {}, status: () => ({}), writerUnleased: () => unleased };
  const wiring = createTeamCaptureWiring({ teamCapture: tc, handlers, settleEveryMs: 0 });
  assert.ok(wiring.connect({ serviceEditions: se, status: () => ({}) }, {}));
  const hook = configured[0].unleasedNow;
  assert.equal(typeof hook, 'function');
  assert.equal(hook(), true);
  unleased = false;
  assert.equal(hook(), false, 'read live, never captured');
  await wiring.disconnect();
  assert.deepEqual(configured[configured.length - 1], { unleasedNow: null });
});

test('fix 1: a sweep that is still skipped is told to the user in the refusal’s words, and logged as a warning', async () => {
  const runner = require('../electron/scraper-runner');
  const orig = leaseRun.runUnderServiceLease;
  const events = [];
  try {
    leaseRun.runUnderServiceLease = async () => ({ ok: false, team: true, code: 'E_LEASE_HELD', error: 'Al is capturing Spotify right now. Only one person can use the Spotify login at a time, so try again when they finish.' });
    const r = await runner.__test._runUnderServiceLeaseOrSkip('spotify', 'acc', async () => 'never', { emit: (ch, p) => events.push([ch, p]), platform: 'spotify' });
    assert.equal(r, null);
    assert.equal(events.length, 1);
    assert.equal(events[0][0], 'scrape:progress');
    assert.deepEqual([events[0][1].accountId, events[0][1].platform, events[0][1].skipped, events[0][1].code], ['acc', 'spotify', true, 'E_LEASE_HELD']);
    assert.equal(events[0][1].message, 'The Spotify sweep was skipped: Al is capturing Spotify right now. Only one person can use the Spotify login at a time, so try again when they finish.');
    // Without a sink (older callers) it still returns the skip.
    assert.equal(await runner.__test._runUnderServiceLeaseOrSkip('spotify', 'acc', async () => 'never'), null);
  } finally {
    leaseRun.runUnderServiceLease = orig;
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'scraper-runner.js'), 'utf8');
  assert.match(src, /_runUnderServiceLeaseOrSkip\(basePlatform, accountId,[\s\S]{0,700}\{ emit: emitEvent, platform \}\)/, 'the runner passes its sink');
});

test('fix 4: the flags-off refusal names the switch to turn on and the restart', () => {
  const words = seedMod.refusalWords('E_SEED_FLAGS_OFF');
  assert.ok(words.includes('“Streaming captures on this Mac”'), words);
  assert.match(words, /Settings › Team/);
  assert.match(words, /restart Fanmetrics/);
  assert.doesNotMatch(words, /E_SEED/);
});

test('fix 3: the plan carries cutoverDone through main to the panel', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'v2', 'sync', 'edition-sync-host.js'), 'utf8');
  assert.match(src, /cutoverDone: p\.cutoverDone === true/);
  assert.match(src, /changed: p\.changed \|\| 0/);
});
