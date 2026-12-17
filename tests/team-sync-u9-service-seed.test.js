'use strict';

// PLAN-TEAM-SYNC U9 (cutover / seed): the owner's Mac publishes the history it
// already holds as seq 1 of every artist x service partition the team server
// has no head for, under 0012 seed leases, on the REAL 0001-0014 migrations
// (tests/helpers/pglite-relay.js) with the real lease manager, receiver and
// publisher (tests/helpers/team-sync-owner-world.js).
//
// Pins:
//   * the dry run lists exactly the partitions with rows here and publishes nothing;
//   * a run publishes each missing partition once (seq 1), every lease is a
//     'seed' lease that is released, and a teammate (Mac mini) that only got
//     format-2 base editions ends with rows identical to the owner's;
//   * a second run is a no-op ("Nothing to publish ... already had history");
//   * a partition someone already shared is left alone and counted;
//   * a service held by a teammate is skipped in words, the rest goes, and a
//     re-run publishes only what is still missing;
//   * refusals: not the evidence writer (locally AND by the server), flags off,
//     not connected, signed out, server without 0012/0013, offline, concurrent run;
//   * the real edition-sync-service wiring (seedPlan / seedRun) on the owner's Mac.

const W = require('./helpers/team-sync-owner-world');
const { assert, path, world, ownerMac, teammate, capture, settleAll, totals, reg, ONE, TWO, KIT, BASE } = W;
const test = require('node:test');
const { createServiceSeed, resultText } = require('../electron/v2/sync/service-seed');
const { createPgliteServer, SEED_OWNER } = require('./helpers/pglite-relay');
const { generateDeviceKeys } = require('../electron/shared/device-crypto');
const { relayError } = require('../electron/v2/sync/edition-relay');

function seedDeps(w, o, extra = {}) {
  return {
    relay: o.relay,
    getContext: async () => ({ ...o.ctx, isWriter: true }),
    getDb: () => o.db,
    flagsOn: () => true,
    lease: () => o.mgr,
    catchUp: o.deps().catchUp,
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

const serviceHeads = async (w) => (await w.server.sql("SELECT partition_key, seq FROM public.edition_heads WHERE partition_key ~ '^artist:[^:]+:' ORDER BY partition_key"))
  .map((r) => `${r.partition_key}#${r.seq}`);
const logCount = async (w) => Number((await w.server.sql('SELECT count(*)::int AS n FROM public.edition_log'))[0].n);
const leaseLog = (w) => w.server.sql('SELECT service, kind, end_reason, committed_seqs, artist_id FROM public.capture_lease_log ORDER BY id');
const liveLeases = async (w) => (await w.server.sql("SELECT service FROM public.capture_leases WHERE state = 'live'")).map((r) => r.service);

async function publishAllBase(o) { for (const acc of [ONE, TWO, KIT]) await o.publishBase(acc); }

// The partitions the owner world holds rows for (helpers/team-sync-owner-world seedOwner).
const EXPECTED = (w) => [
  `artist:${w.aid[ONE]}:spotify`, `artist:${w.aid[TWO]}:apple`, `artist:${w.aid[TWO]}:pitches`, `artist:${w.aid[TWO]}:spotify`,
].sort();

test('dry run lists the partitions with history and sends nothing; a run publishes each once under released seed leases; the Mac mini ends identical', async () => {
  const w = await world();
  const o = ownerMac(w);
  const boss = teammate(w, 'boss');
  await publishAllBase(o);
  const seed = createServiceSeed(seedDeps(w, o));

  const before = await logCount(w);
  const p = await seed.plan();
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.deepEqual(p.items.map((i) => `artist:${w.aid[i.accountId]}:${i.service}`).sort(), EXPECTED(w));
  assert.ok(p.items.every((i) => i.state === 'missing' && i.rows > 0), JSON.stringify(p.items));
  assert.equal(p.missing, 4);
  assert.equal(p.shared, 0);
  assert.equal(p.items.some((i) => i.accountId === KIT), false, 'an artist with no service rows is not listed');
  assert.equal(await logCount(w), before, 'the dry run committed nothing');
  assert.deepEqual(await serviceHeads(w), []);
  assert.deepEqual(await liveLeases(w), [], 'the dry run took no lease');

  // Before the seed the Mac mini has the base (format 2) but no streaming or pitch rows.
  await boss.base.checkNow();
  assert.match(totals(boss.db), /^spotify=0\/0 apple=0\/0 .* pitches=0 /);

  const progress = [];
  const r = await seed.run({ onProgress: (s) => progress.push(`${s.state}:${s.done}/${s.total}`) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.published, r.already, r.failed.length, r.stopped], [4, 0, 0, false]);
  assert.equal(r.text, 'Published 4 histories to the team (one per artist and service).');
  assert.deepEqual(await serviceHeads(w), EXPECTED(w).map((pk) => `${pk}#1`));
  assert.ok(progress.includes('running:0/4') && progress.includes('running:4/4') && progress[progress.length - 1] === 'done:4/4', progress.join(' '));
  assert.equal(seed.progress().state, 'done');

  // Every lease was a seed lease, released, with exactly its seq 1 committed.
  const log = await leaseLog(w);
  assert.equal(log.length, 4);
  for (const l of log) {
    assert.equal(l.kind, 'seed');
    assert.equal(l.end_reason, 'released');
    assert.deepEqual(l.committed_seqs.map(Number), [1]);
  }
  assert.deepEqual(await liveLeases(w), []);
  assert.equal(o.mgr.current(), null, 'no lease held on the owner Mac');

  // The owner recorded each head as its own (no re-apply), and the mini receives
  // every partition: identical rows, references intact.
  for (const i of p.items) {
    const row = o.db.prepare('SELECT applied_seq FROM edition_reader_state WHERE partition = ?').get(reg.servicePartition(i.accountId, i.service));
    assert.equal(row && row.applied_seq, 1, `${i.accountId}:${i.service} recorded on the owner`);
  }
  await settleAll(o, [boss], null, 'the seed');
  assert.equal(totals(boss.db), totals(o.db));
  assert.match(totals(boss.db), /^spotify=222\/4 apple=3\/1 .* pitches=1 orphans=0$/);
});

test('idempotent: a second run is a no-op; a partition someone already shared is left alone and counted', async () => {
  const w = await world();
  const o = ownerMac(w);
  await publishAllBase(o);
  // The owner captured Spotify for ONE before the seed (a normal capture lease, seq 1).
  await capture(w, o, ONE, 'spotify');
  const heads0 = await serviceHeads(w);
  assert.deepEqual(heads0, [`artist:${w.aid[ONE]}:spotify#1`]);

  const seed = createServiceSeed(seedDeps(w, o));
  const p = await seed.plan();
  assert.deepEqual([p.missing, p.shared], [3, 1]);
  assert.equal(p.items.find((i) => i.accountId === ONE && i.service === 'spotify').state, 'shared');
  const r1 = await seed.run();
  assert.deepEqual([r1.published, r1.already, r1.failed.length], [3, 1, 0]);
  assert.equal(r1.text, 'Published 3 histories to the team (one per artist and service). 1 already had history on the team and was left alone.');
  assert.deepEqual(await serviceHeads(w), EXPECTED(w).map((pk) => `${pk}#1`), 'the shared one stays at its own seq 1');

  const logBefore = await logCount(w);
  const leasesBefore = (await leaseLog(w)).length;
  const r2 = await seed.run();
  assert.deepEqual([r2.ok, r2.published, r2.already, r2.failed.length], [true, 0, 4, 0]);
  assert.equal(r2.text, 'Nothing to publish: 4 already had history on the team and were left alone.');
  assert.equal(await logCount(w), logBefore, 'no commit on the second run');
  assert.equal((await leaseLog(w)).length, leasesBefore, 'no lease taken on the second run');
});

// Sync-wire fix round 1: a partition this Mac cannot read is never "no rows".
test('a partition the writer cannot read is listed and fails the run (never skipped as empty), so no cutover follows; readable again, it goes', async () => {
  const w = await world();
  const o = ownerMac(w);
  await publishAllBase(o);
  const seed = createServiceSeed(seedDeps(w, o));
  const real = W.svcBuild.servicePartitionHash;
  W.svcBuild.servicePartitionHash = (db, acc, service, ...rest) => {
    if (acc === TWO && service === 'apple') throw new Error('database disk image is malformed');
    return real(db, acc, service, ...rest);
  };
  let r;
  try {
    const p = await seed.plan();
    assert.equal(p.unreadable, 1);
    const bad = p.items.find((i) => i.accountId === TWO && i.service === 'apple');
    assert.deepEqual([bad.state, bad.rows], ['unreadable', null]);
    assert.equal(p.missing, 3, 'the readable ones are still offered');
    r = await seed.run();
  } finally { W.svcBuild.servicePartitionHash = real; }
  assert.equal(r.ok, true);
  assert.equal(r.published, 3);
  assert.deepEqual(r.failed.map((f) => `${f.service}:${f.code}`), ['apple:E_SEED_UNREADABLE']);
  assert.match(r.text, /1 wasn’t published: Elias Alias · Apple Music \(this Mac could not read its own history for it\)\. Run this again later; it only sends what is still missing\.$/);
  assert.equal((await serviceHeads(w)).some((h) => h.startsWith(`artist:${w.aid[TWO]}:apple#`)), false, 'no head for it');

  const again = await seed.run();
  assert.deepEqual([again.published, again.already, again.failed.length], [1, 3, 0]);
  assert.deepEqual(await serviceHeads(w), EXPECTED(w).map((pk) => `${pk}#1`));
});

test('a service a teammate holds is skipped in words, the rest goes, the teammate keeps the lock; a re-run sends only what is missing', async () => {
  const w = await world();
  const o = ownerMac(w);
  const boss = teammate(w, 'boss');
  await w.server.profile('44444444-4444-4444-8444-444444444444', 'Al');
  await publishAllBase(o);
  await boss.base.checkNow();
  const held = await boss.mgr.acquire({ service: 'spotify', accountId: TWO, artistId: w.aid[TWO] });
  assert.equal(held.ok, true, JSON.stringify(held));

  const seed = createServiceSeed(seedDeps(w, o));
  const r = await seed.run();
  assert.equal(r.ok, true);
  assert.deepEqual([r.published, r.already], [2, 0]);
  assert.deepEqual(r.failed.map((f) => `${f.service}:${f.code}`).sort(), ['spotify:E_LEASE_HELD', 'spotify:E_LEASE_HELD']);
  assert.match(r.text, /^Published 2 histories to the team \(one per artist and service\)\. 2 weren’t published: Elias · Spotify \(Al is using that login right now\); Elias Alias · Spotify \(Al is using that login right now\)\. Run this again later; it only sends what is still missing\.$/);
  assert.equal(/E_[A-Z_]+/.test(r.text), false, 'no raw code in the words');
  assert.deepEqual(await liveLeases(w), ['spotify'], 'the teammate still holds Spotify');
  assert.ok(boss.mgr.current(), 'the teammate run was not touched');
  await boss.mgr.release('released');

  const again = await seed.run();
  assert.deepEqual([again.published, again.already, again.failed.length], [2, 2, 0]);
  assert.deepEqual(await serviceHeads(w), EXPECTED(w).map((pk) => `${pk}#1`));
});

test('refusals: the server refuses a seed lease to a teammate; local refusals take no lease and send nothing', async () => {
  const w = await world();
  const o = ownerMac(w);
  const boss = teammate(w, 'boss');
  await publishAllBase(o);

  // The server's own rule (0012): a seed lease needs the evidence writer.
  const bossSeed = await boss.mgr.acquire({ service: 'apple', accountId: TWO, artistId: w.aid[TWO], kind: 'seed' });
  assert.deepEqual([bossSeed.ok, bossSeed.code], [false, 'E_LEASE_SEED_REFUSED']);

  let acquires = 0;
  const counted = { ...o.mgr, acquire: async (a) => { acquires += 1; return o.mgr.acquire(a); }, runCommit: o.mgr.runCommit, release: o.mgr.release };
  const cases = [
    ['E_SEED_NOT_WRITER', { getContext: async () => ({ ...o.ctx, isWriter: false }) }],
    ['E_SEED_NOT_WRITER', { getContext: async () => ({ ...o.ctx, isWriter: null }) }],
    ['E_SEED_FLAGS_OFF', { flagsOn: () => false }],
    ['E_SEED_NOT_CONNECTED', { lease: () => null }],
    ['E_SEED_SIGNED_OUT', { getContext: async () => ({ signedIn: false }) }],
  ];
  for (const [code, extra] of cases) {
    const seed = createServiceSeed(seedDeps(w, o, { lease: () => counted, ...extra }));
    for (const call of ['plan', 'run']) {
      const r = await seed[call]();
      assert.deepEqual([r.ok, r.code], [false, code], `${call} ${code}`);
      assert.ok(typeof r.message === 'string' && r.message && !/E_[A-Z_]+/.test(r.message), r.message);
    }
  }
  assert.equal(acquires, 0, 'no refusal took a lease');

  // Offline: the relay does not answer.
  w.server.failNext('capture_leases_status', { code: 'E_RELAY_OFFLINE', times: 2 });
  const off = createServiceSeed(seedDeps(w, o));
  assert.equal((await off.plan()).code, 'E_SEED_OFFLINE');
  assert.equal((await off.run()).code, 'E_SEED_OFFLINE');
  w.server.stopFailing('capture_leases_status');
  const thrower = createServiceSeed(seedDeps(w, o, { relay: { rpc: async () => { throw relayError('E_RELAY_OFFLINE', 'no network'); } } }));
  assert.equal((await thrower.run()).code, 'E_SEED_OFFLINE');

  assert.deepEqual(await serviceHeads(w), [], 'nothing was published by any refusal');
  assert.deepEqual(await liveLeases(w), []);

  // Concurrent: a second run while one is in flight is refused.
  const seed = createServiceSeed(seedDeps(w, o));
  const [a, b] = await Promise.all([seed.run(), seed.run()]);
  assert.deepEqual([a.ok, a.published], [true, 4]);
  assert.deepEqual([b.ok, b.code], [false, 'E_SEED_BUSY']);
});

test('refused when the team server has no 0012/0013 (migrations absent)', async () => {
  const stream = require('./helpers/pglite-relay').STREAM.slice(0, 11); // through 0011
  const server = await createPgliteServer({ stream });
  try {
    const org = await server.bootstrapOrg(SEED_OWNER, 'Org');
    const install = '27f58af6-a944-4e15-9894-2ab29c68ee43';
    const keys = generateDeviceKeys('owner');
    await server.enroll(SEED_OWNER, install, keys.signPub);
    const relay = server.relayFor({ userId: SEED_OWNER, installId: install });
    const seed = createServiceSeed({
      relay, getContext: async () => ({ signedIn: true, orgId: org, installId: install, isWriter: true }),
      getDb: () => { throw new Error('the plan must not read the database before the server is ready'); },
      flagsOn: () => true,
      lease: () => ({ acquire: async () => { throw new Error('no lease'); }, runCommit: async () => ({ ok: false }), release: async () => ({}) }),
      catchUp: async () => {}, publishNow: async () => ({ ok: false }), resolveArtistId: async () => null,
    });
    for (const call of ['plan', 'run']) {
      const r = await seed[call]();
      assert.deepEqual([r.ok, r.code], [false, 'E_SEED_SERVER_NOT_READY'], call);
      assert.match(r.message, /team server is not ready/);
    }
  } finally { await server.close(); }
});

test('the real edition-sync-service wiring: seedPlan / seedRun on the owner Mac (writer from device_touch)', async () => {
  const w = await world();
  const o = ownerMac(w);
  await publishAllBase(o);
  const { createEditionSyncService } = require('../electron/v2/sync/edition-sync-service');
  const ud = path.join(BASE, `u9-ud-${Date.now()}`);
  let cutovers = 0;
  const svc = createEditionSyncService({
    relay: o.relay,
    getIdentity: async () => ({ signedIn: true, orgId: w.org, installId: o.ctx.installId }),
    getSigningKey: async () => w.keys.owner.signPrivPkcs8,
    sourceDbPath: o.file,
    getDb: () => o.db,
    userDataDir: ud,
    workDir: path.join(ud, 'editions'),
    quietMs: 10 * 60 * 60 * 1000,
    minIntervalMs: 10 * 60 * 60 * 1000,
    env: { SA_SERVICE_EDITIONS: '1', SA_TEAM_CAPTURE: '1' },
    teamCapture: { teamCaptureFlags: () => ({ enabled: true }), teamConfig: () => ({ lease: o.mgr }) },
    seedPublishRetryMs: 0,
    // Release 18 sync-wire: the cutover record, in memory (never the real settings file).
    markCutover: async () => { cutovers += 1; return cutovers === 1 ? { ok: true, at: '2026-10-26T12:00:00.000Z' } : { ok: true, already: true, at: '2026-10-26T12:00:00.000Z' }; },
  });
  assert.ok(svc.serviceEditions && typeof svc.serviceEditions.seedRun === 'function');
  // Not started: refused as signed out, nothing read.
  assert.equal((await svc.serviceEditions.seedPlan()).code, 'E_SEED_SIGNED_OUT');
  await svc.start();
  try {
    assert.equal(await svc.role(), 'writer');
    const p = await svc.serviceEditions.seedPlan();
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.equal(p.missing, 4);
    const r = await svc.serviceEditions.seedRun();
    assert.deepEqual([r.ok, r.published, r.already], [true, 4, 0], JSON.stringify(r));
    assert.deepEqual(r.cutover, { done: true, already: false, at: '2026-10-26T12:00:00.000Z' }, 'zero failures: the cutover is recorded');
    assert.deepEqual(await serviceHeads(w), EXPECTED(w).map((pk) => `${pk}#1`));
    const again = await svc.serviceEditions.seedRun();
    assert.deepEqual([again.published, again.already], [0, 4]);
    assert.deepEqual([again.cutover.done, again.cutover.already], [true, true]);
    assert.equal(cutovers, 2);
    assert.equal(svc.serviceEditions.seedProgress().state, 'done');
  } finally { await svc.stop(); }

  // Flags off by the environment pair: the service has no serviceEditions at
  // all, so no seed. (Release 18 fix round 3: with no environment RECEIVE is
  // always on, so only the explicit env pair turns serviceEditions off.)
  const off = createEditionSyncService({
    relay: o.relay, getIdentity: async () => ({ signedIn: true, orgId: w.org, installId: o.ctx.installId }),
    getSigningKey: async () => w.keys.owner.signPrivPkcs8, sourceDbPath: o.file, getDb: () => o.db,
    userDataDir: `${ud}-off`, workDir: path.join(`${ud}-off`, 'editions'), env: { SA_TEAM_CAPTURE: '0', SA_SERVICE_EDITIONS: '0' },
  });
  assert.equal(off.serviceEditions, undefined);
});

test('result words: plural, singular, stopped offline, nothing at all', () => {
  assert.equal(resultText({}), 'Nothing to publish: this Mac holds no streaming or pitch history that the team is missing.');
  assert.equal(resultText({ published: 1 }), 'Published 1 history to the team (one per artist and service).');
  assert.equal(resultText({ published: 14, already: 3 }), 'Published 14 histories to the team (one per artist and service). 3 already had history on the team and were left alone.');
  assert.equal(resultText({ published: 2, stopped: true, remaining: 3 }),
    'Published 2 histories to the team (one per artist and service). Stopped early: the team server could not be reached, so 3 histories were not tried. Run this again later; it only sends what is still missing.');
  assert.equal(resultText({ failed: [{ artist: 'Elias', service: 'apple', reason: 'the team server refused it' }] }),
    '1 wasn’t published: Elias · Apple Music (the team server refused it). Run this again later; it only sends what is still missing.');
});
