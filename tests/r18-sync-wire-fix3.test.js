'use strict';

// Release 18 sync-wire, BUILDER fix round 3 (real 0001-0014 migrations on
// PGlite, tests/helpers/team-sync-owner-world.js, the real edition-sync-service,
// lease manager and team-capture wiring).
//
// Pins:
//   1. (medium) An unleased write of the main computer that is still running
//      when the team cutover would be recorded is never left behind:
//      - a seed run refuses to start while one runs (E_SEED_WRITE_ACTIVE);
//      - one that starts during the run is waited for; it landed after the
//        run's own check, so the run plans again and does not cut over
//        ('changed'); the re-run sends it and cuts over;
//      - a write that starts while the cutover is being recorded waits for it
//        and then decides (unleased when no cutover was recorded, leased after);
//      - a write that does not finish in time leaves the team un-switched
//        ('write_active');
//      - the writer's own service receiver never deletes any of those rows.
//      Capture windows: an unleased window is counted while open, its import
//      is counted, and an import after the cutover is refused in words.
//   2. (low) With no server answer yet (cold boot, team server unreachable)
//      the last server-confirmed role counts: the main computer writes unleased.
//   3. (low) "No cutover record here" counts only once the team server was
//      asked on this Mac: a new main computer (fresh profile) whose team
//      already cut over (a teammate's service head, or a teammate's live
//      lease) keeps the lock, and sees cutoverLost.

const W = require('./helpers/team-sync-owner-world');
delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;

const { assert, fs, path, world, ownerMac, addPoint, ONE, TWO, BASE } = W;
const test = require('node:test');
const flags = require('../electron/v2/sync/team-flags');
const teamCapture = require('../electron/capture/team-capture');
const seedMod = require('../electron/v2/sync/service-seed');
const leaseRun = require('../electron/team/service-lease-run');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');

const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };
const serviceHeads = async (w) => (await w.server.sql("SELECT partition_key, seq FROM public.edition_heads WHERE partition_key ~ '^artist:[^:]+:' ORDER BY partition_key"))
  .map((r) => `${r.partition_key}#${r.seq}`);
const spotifyPoint = (db, day, rel = 'rel-one') => db.prepare("SELECT streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'spotify' AND captured_at LIKE ?").get(rel, `2026-10-${day}%`);
const streamsOn = (db, day, rel = 'rel-one') => { const r = spotifyPoint(db, day, rel); return r ? r.streams : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, ms = 20000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(5);
  }
}

// The main computer, the switch on, as main wires it (team-capture-wiring).
async function mainComputer(w, o, extra = {}) {
  const settings = { editionSync: true, teamCapture: true };
  flags._setSettingsLoaderForTests(() => settings);
  const markCutover = (opts) => flags.markTeamCutoverDone({ ...opts, save: async (patch) => { Object.assign(settings, patch); return { success: true }; } });
  const ud = path.join(BASE, `fix3-ud-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const workDir = path.join(ud, 'editions');
  let writerMgr = null;
  const svc = createEditionSyncService({
    relay: extra.relay || o.relay,
    getIdentity: async () => ({ signedIn: true, orgId: w.org, installId: o.ctx.installId }),
    getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: o.file, getDb: () => o.db, userDataDir: ud, workDir,
    quietMs: 10 * 60 * 60 * 1000, minIntervalMs: 10 * 60 * 60 * 1000,
    env: {},
    teamCapture: { teamCaptureFlags: () => ({ enabled: true }), teamConfig: () => ({ lease: writerMgr }) },
    seedPublishRetryMs: 0,
    markCutover,
    localWriteActive: () => !!(writerMgr && writerMgr.current()),
    ...(extra.svc || {}),
  });
  const se = svc.serviceEditions;
  writerMgr = createCaptureLeaseManager({ relay: o.relay, getContext: async () => o.ctx, timers: TIMERS, gate: (a) => se.captureGate(a) });
  teamCapture.configureTeamCapture({
    enabled: true, lease: writerMgr, unleasedNow: () => se.writerUnleased(),
    servicePublisher: { publishNow: (partition, lease) => se.publishNow(partition, lease), landed: (partition) => se.publishLanded(partition) },
    catchUp: (partition, lease, opts = {}) => se.catchUpPartition(partition, lease, opts),
    resolveArtistId: async (acc) => w.aid[acc] || null,
    getDb: () => o.db,
    publishRetryMs: 0,
  });
  return { svc, se, settings, ud, workDir, mgr: () => writerMgr };
}

function cleanup() {
  teamCapture.configureTeamCapture({ lease: null, unleasedNow: null, servicePublisher: null, catchUp: null, resolveArtistId: null, getDb: null, publishRetryMs: null });
  teamCapture.teamConfig().enabled = null;
  flags._resetForTests();
}

test('fix 1 (medium, the reported repro): a seed run refuses while an unleased sweep is running; the row is sent by the next run, the cutover follows, and the writer’s own receiver never deletes it', async () => {
  const w = await world();
  const o = ownerMac(w);
  const m = await mainComputer(w, o);
  const { svc, se } = m;
  await svc.start();
  try {
    assert.equal(se.writerUnleased(), true);
    // (2) a sweep commit that has started unleased and has not written yet.
    let letGo;
    const gate = new Promise((r) => { letGo = r; });
    const sweep = leaseRun.runUnderServiceLease({
      service: 'spotify', accountId: ONE, label: 'sweep',
      commit: async () => { await gate; addPoint(o.db, 'rel-one', 'spotify', '23', 4242); return 'swept'; },
    });
    await waitFor(() => teamCapture.unleasedWritesInFlight() === 1, 'the sweep to be counted');
    // (3) the seed run: before the fix it recorded the cutover under the sweep.
    const refused = await se.seedRun();
    assert.deepEqual([refused.ok, refused.code, refused.cutover.done], [false, 'E_SEED_WRITE_ACTIVE', false], JSON.stringify(refused));
    assert.match(refused.message, /still saving streaming or pitch numbers\. Let it finish/);
    assert.equal(flags.teamCutoverDone(), false, 'nothing switched');
    assert.deepEqual(await serviceHeads(w), [], 'nothing was sent');
    assert.equal(se.writerUnleased(), true);
    // (4) the sweep lands: still unleased, as it started.
    letGo();
    assert.deepEqual(await sweep, { ok: true, team: false, value: 'swept' });
    assert.equal(teamCapture.unleasedWritesInFlight(), 0);
    // The next run sends it (seq 1, the missing partition) and switches the team.
    const run = await se.seedRun();
    assert.deepEqual([run.ok, run.failed.length, run.cutover.done], [true, 0, true], JSON.stringify(run));
    assert.equal(teamCapture.teamLockApplies('spotify'), true);
    // (5) the writer's own service receiver: the day-23 point stays.
    for (let i = 0; i < 2; i += 1) await se.checkNow();
    assert.equal(streamsOn(o.db, '23'), 4242, 'before the fix: null, deleted by the writer’s own receiver');
  } finally {
    await svc.stop();
    cleanup();
  }
});

test('fix 1 (medium): a write that starts during the run is waited for and re-planned (no cutover); one that starts while the cutover is recorded waits, then decides; the re-run cuts over; later writes take the lease; nothing is deleted', async () => {
  const w = await world();
  const o = ownerMac(w);
  const m = await mainComputer(w, o);
  const { svc, se } = m;
  await svc.start();
  try {
    assert.equal(se.writerUnleased(), true);
    let second = null;
    let heldSeen = false;
    const runP = se.seedRun();
    // W1 starts unleased while the run goes and lands only once the cutover
    // is being recorded (after the run's own check: the old gap).
    const w1 = leaseRun.runUnderServiceLease({
      service: 'spotify', accountId: ONE, label: 'sweep',
      commit: async () => {
        await waitFor(() => teamCapture.unleasedHeld(), 'the cutover hold');
        heldSeen = true;
        assert.equal(teamCapture.teamLockApplies('spotify'), true, 'nothing new starts unleased while the switch is recorded');
        // W2 starts while the cutover is being recorded: it waits.
        second = leaseRun.runUnderServiceLease({
          service: 'spotify', accountId: ONE, label: 'sweep',
          commit: async () => { addPoint(o.db, 'rel-one', 'spotify', '24', 2424); return 'w2'; },
        });
        await sleep(20);
        assert.equal(streamsOn(o.db, '24'), null, 'W2 has not written: it waits for the hold');
        addPoint(o.db, 'rel-one', 'spotify', '23', 2323);
        return 'w1';
      },
    });
    const r = await runP;
    assert.equal(heldSeen, true);
    assert.deepEqual(await w1, { ok: true, team: false, value: 'w1' });
    assert.deepEqual([r.ok, r.failed.length, r.cutover.done, r.cutover.reason], [true, 0, false, 'changed'], JSON.stringify(r));
    assert.match(seedMod.cutoverText(r.cutover), /collected more while it was being published, so the team has not switched/);
    assert.equal(flags.teamCutoverDone(), false);
    // No cutover was recorded: W2 went on unleased, as before.
    assert.deepEqual(await second, { ok: true, team: false, value: 'w2' });
    assert.equal(se.writerUnleased(), true);
    for (let i = 0; i < 2; i += 1) await se.checkNow();
    assert.equal(streamsOn(o.db, '23'), 2323);
    assert.equal(streamsOn(o.db, '24'), 2424);

    // The re-run sends both and switches the team.
    const again = await se.seedRun();
    assert.deepEqual([again.ok, again.failed.length, again.cutover.done], [true, 0, true], JSON.stringify(again));
    const one = (await serviceHeads(w)).find((h) => h.startsWith(`artist:${w.aid[ONE]}:spotify#`));
    assert.ok(one, 'Elias · Spotify is on the team');
    assert.equal(se.writerUnleased(), false);

    // After the cutover a sweep takes the lease and is shared as the next seq.
    const w3 = await leaseRun.runUnderServiceLease({
      service: 'spotify', accountId: ONE, label: 'sweep',
      commit: async () => { addPoint(o.db, 'rel-one', 'spotify', '25', 2525); return 'w3'; },
    });
    assert.deepEqual([w3.ok, w3.team, w3.shared], [true, true, true], JSON.stringify(w3));
    const seqOf = (hs) => Number((hs.find((h) => h.startsWith(`artist:${w.aid[ONE]}:spotify#`)) || '#0').split('#')[1]);
    assert.equal(seqOf(await serviceHeads(w)), Number(one.split('#')[1]) + 1);
    for (let i = 0; i < 2; i += 1) await se.checkNow();
    assert.deepEqual([streamsOn(o.db, '23'), streamsOn(o.db, '24'), streamsOn(o.db, '25')], [2323, 2424, 2525]);
  } finally {
    await svc.stop();
    cleanup();
  }
});

test('fix 1 (medium): a write still running when the wait ends leaves the team un-switched (write_active), in words', async () => {
  const w = await world();
  const o = ownerMac(w);
  const m = await mainComputer(w, o, { svc: { cutoverDrainMs: 50 } });
  const { svc, se } = m;
  await svc.start();
  let letGo;
  try {
    const gate = new Promise((r) => { letGo = r; });
    const runP = se.seedRun();
    const slow = leaseRun.runUnderServiceLease({
      service: 'spotify', accountId: TWO, label: 'sweep',
      commit: async () => { await gate; addPoint(o.db, 'rel-two', 'spotify', '26', 26); return 'slow'; },
    });
    const r = await runP;
    assert.deepEqual([r.ok, r.failed.length, r.cutover.done, r.cutover.reason], [true, 0, false, 'write_active'], JSON.stringify(r));
    assert.match(seedMod.cutoverText(r.cutover), /still saving, so the team has not switched/);
    assert.equal(flags.teamCutoverDone(), false);
    assert.equal(teamCapture.unleasedHeld(), false, 'the hold is let go');
    letGo();
    assert.deepEqual(await slow, { ok: true, team: false, value: 'slow' });
    // fix 3: this Mac's own seed copies on the server are no evidence of a cutover.
    assert.ok((await serviceHeads(w)).length > 0);
    await svc.stop();
    await svc.start();
    assert.equal(se.writerUnleased(), true, 'own seed heads never count as a teammate’s');
    const again = await se.seedRun();
    assert.equal(again.cutover.done, true, JSON.stringify(again));
    for (let i = 0; i < 2; i += 1) await se.checkNow();
    assert.equal(streamsOn(o.db, '26', 'rel-two'), 26);
  } finally {
    if (letGo) letGo();
    await svc.stop();
    cleanup();
  }
});

test('fix 1: team-capture counts only unleased writes of a locked service; a hold makes the lock apply and releases waiters; drain resolves', async () => {
  try {
    let unleased = true;
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => unleased });
    assert.equal(teamCapture.beginUnleasedWrite('tiktok'), null, 'not a locked service');
    const rel = teamCapture.beginUnleasedWrite('spotify');
    assert.equal(typeof rel, 'function');
    assert.equal(teamCapture.unleasedWritesInFlight(), 1);
    rel(); rel();
    assert.equal(teamCapture.unleasedWritesInFlight(), 0, 'released once');
    // A synchronous write stays synchronous.
    assert.equal(teamCapture.runUnleasedWrite('groover', () => 7), 7);
    const serial = teamCapture.unleasedWriteSerial();
    let finish;
    const p = teamCapture.runUnleasedWrite('spotify', () => new Promise((r) => { finish = r; }));
    assert.equal(teamCapture.unleasedWritesInFlight(), 1);
    assert.equal(teamCapture.unleasedWriteSerial(), serial + 1);
    const release = teamCapture.holdUnleasedWrites();
    assert.equal(teamCapture.teamLockApplies('spotify'), true, 'held: the lock applies');
    assert.equal(teamCapture.beginUnleasedWrite('spotify'), null, 'held: nothing new is counted');
    assert.equal(await teamCapture.whenUnleasedWritesDrain(10), false, 'times out while one runs');
    const drained = teamCapture.whenUnleasedWritesDrain(5000);
    finish('x');
    assert.equal(await p, 'x');
    assert.equal(await drained, true);
    let settled = false;
    const s = teamCapture.whenUnleasedSettled().then(() => { settled = true; });
    await sleep(5);
    assert.equal(settled, false);
    release();
    await s;
    assert.equal(teamCapture.teamLockApplies('spotify'), false);
    unleased = false;
    assert.equal(teamCapture.beginUnleasedWrite('spotify'), null, 'a leased write is not counted');
    assert.equal(typeof teamCapture.beginUnleasedWrite('spotify', { force: true }), 'function');
  } finally {
    teamCapture._resetForTests();
  }
});

test('fix 1: capture windows: an unleased window is counted while open; its import after the cutover is refused in words; opening during the hold waits', async () => {
  const host = require('../electron/capture/capture-host');
  const cutoverRecord = {};
  flags._setSettingsLoaderForTests(() => cutoverRecord);
  try {
    let unleased = true;
    teamCapture.configureTeamCapture({ enabled: true, unleasedNow: () => unleased });
    // The window's count (taken in _openCaptureWindow) and an import of it.
    const winRelease = teamCapture.beginUnleasedWrite('spotify');
    const marks = [];
    host._setCurrentForTests({ run: { runId: 'r1', platform: 'spotify', markImported: (x) => marks.push(x) }, importing: false, team: null, unleasedRelease: winRelease });
    // The team switched while the window was open (fix round 4: the import
    // refuses on the cutover record, not on any change of unleasedNow).
    cutoverRecord.teamStreamingCutoverAt = '2026-10-26T12:00:00.000Z';
    unleased = false;
    const r = await host.importCurrentRun();
    assert.equal(r.code, 'E_CAPTURE_CUTOVER');
    assert.match(r.error, /not saved: the team switched to shared streaming history while this window was open/);
    assert.equal(marks.length, 1);
    winRelease();
    host._setCurrentForTests(null);
    // Opening while the cutover is recorded waits for it.
    unleased = true;
    const release = teamCapture.holdUnleasedWrites();
    const opened = host.openCapture('acc', 'spotify', null);
    assert.equal(typeof opened.then, 'function', 'a promise: it waits');
    unleased = false; // recorded: the window must take the lease
    release();
    const out = await opened;
    assert.ok(out && out.error, 'with no lease connected the leased open refuses (never an unleased window)');
  } finally {
    host._setCurrentForTests(null);
    teamCapture._resetForTests();
    flags._resetForTests();
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'capture', 'capture-host.js'), 'utf8');
  assert.match(src, /unleasedRelease: !leaseSnapshot && typeof teamCapture\.beginUnleasedWrite === 'function' \? teamCapture\.beginUnleasedWrite\(key\) : null/);
  assert.match(src, /current\.unleasedRelease\(\)/, 'released when the window closes');
  assert.match(src, /beginUnleasedWrite\(run\.platform, \{ force: true \}\)/, 'the import is counted until it lands');
});

test('fix 1: every direct unleased write path in main is counted', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /if \(!_serviceLeaseRequiredFor\(service\)\) return _unleasedWrite\(service, write\);/);
  assert.match(src, /if \(!_serviceLeaseRequiredFor\('pitches'\)\) return _unleasedWrite\('pitches', write\);/);
  assert.equal((src.match(/: await _unleasedWrite\('pitches', write\);/g) || []).length, 2, 'pitch add + status change');
  assert.match(src, /return _unleasedWrite\('pitches', \(\) => refreshPlaylistFollowers\(\{ accountId \}\)\);/);
  assert.match(src, /csvService \? _unleasedWrite\(csvService, direct\) : direct\(\)/);
});

test('fix 2 (low): with no server answer yet the last server-confirmed role counts; an unconfirmed profile or a remembered reader keeps the lock', async () => {
  const w = await world();
  const o = ownerMac(w);
  let offline = false;
  const relay = { ...o.relay, rpc: async (name, args) => {
    if (offline) { const e = new Error('offline'); e.code = 'E_RELAY_OFFLINE'; throw e; }
    return o.relay.rpc(name, args);
  } };
  // An earlier online session on this Mac asked the server (precutover-confirmed.json).
  const first = await mainComputer(w, o, { relay });
  await first.svc.start();
  assert.equal(first.se.writerUnleased(), true);
  assert.ok(fs.existsSync(path.join(first.workDir, 'precutover-confirmed.json')));
  await first.svc.stop();
  cleanup();

  // Cold boot with the team server unreachable: no standing.
  offline = true;
  let remembered = 'writer';
  const m = await mainComputer(w, o, { relay, svc: { workDir: first.workDir, rememberedRole: () => remembered } });
  await m.svc.start();
  try {
    assert.equal(await m.svc.role(), 'off', 'no server answer');
    assert.equal(m.se.writerUnleased(), true, 'before the fix: false, the sweep went to the lease path and was skipped');
    assert.equal(leaseRun.leaseRequiredFor('spotify'), false);
    const sweep = await leaseRun.runUnderServiceLease({ service: 'spotify', accountId: ONE, commit: async () => { addPoint(o.db, 'rel-one', 'spotify', '27', 27); return 'ok'; } });
    assert.deepEqual(sweep, { ok: true, team: false, value: 'ok' });
    remembered = 'reader';
    assert.equal(m.se.writerUnleased(), false, 'a remembered reader never writes unleased');
    remembered = null;
    assert.equal(m.se.writerUnleased(), false);
  } finally {
    await m.svc.stop();
    cleanup();
  }
  // A profile that never asked the server (fresh, offline) keeps the lock.
  const fresh = await mainComputer(w, o, { relay, svc: { rememberedRole: () => 'writer' } });
  await fresh.svc.start();
  try {
    assert.equal(fresh.se.writerUnleased(), false);
  } finally {
    await fresh.svc.stop();
    cleanup();
  }
});

test('fix 3 (low): a new main computer (fresh profile) whose team already cut over keeps the lock: a teammate’s service head or live lease is the proof', async () => {
  const w = await world();
  const o = ownerMac(w);
  const OTHER = '99999999-0000-4000-8000-000000000001';
  for (const kind of ['head', 'lease']) {
    let checks = 0;
    const relay = { ...o.relay, rpc: async (name, args) => {
      const r = await o.relay.rpc(name, args);
      if (name === 'edition_heads_since_v2') {
        checks += 1;
        return kind === 'head' ? [...(r || []), { partition_key: `artist:${w.aid[ONE]}:spotify`, kind: 'service', service: 'spotify', seq: 3, writer_device_id: OTHER }] : r;
      }
      if (name === 'capture_leases_status' && kind === 'lease') {
        return (r || []).map((l) => (l.service === 'spotify' ? { ...l, held: true, kind: 'capture', holder_is_me: false, holder_name: 'Al' } : l));
      }
      return r;
    } };
    const m = await mainComputer(w, o, { relay });
    await m.svc.start();
    try {
      assert.ok(checks >= 1, 'the server was asked at start');
      assert.equal(m.se.writerUnleased(), false, `${kind}: before the fix true (nothing on this Mac says the team cut over)`);
      assert.equal(teamCapture.teamLockApplies('spotify'), true);
      assert.ok(fs.existsSync(path.join(m.workDir, 'cutover-seen.json')), 'remembered for an offline boot');
      assert.equal(fs.existsSync(path.join(m.workDir, 'precutover-confirmed.json')), false);
      assert.equal(m.svc.status().serviceEditions.cutoverLost, true, 'the panel asks this Mac to record the switch');
    } finally {
      await m.svc.stop();
      cleanup();
    }
  }
  // The server unanswered on a fresh profile: the lock stays until it answers.
  let down = true;
  const relay = { ...o.relay, rpc: async (name, args) => {
    if (down && name === 'edition_heads_since_v2') { const e = new Error('offline'); e.code = 'E_RELAY_OFFLINE'; throw e; }
    return o.relay.rpc(name, args);
  } };
  const m = await mainComputer(w, o, { relay });
  await m.svc.start();
  try {
    assert.equal(await m.svc.role(), 'writer');
    assert.equal(m.se.writerUnleased(), false);
    down = false;
    // The next start (or beat) asks again.
    await m.svc.stop();
    await m.svc.start();
    assert.equal(m.se.writerUnleased(), true, 'answered, no cutover anywhere: unleased');
  } finally {
    await m.svc.stop();
    cleanup();
  }
});
