'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// PLAN-TEAM-SYNC (owner answers 2026-10-19): window-less writes of a streaming
// service partition run under that service's team lock.
//   - runUnderServiceLease: flag off = today's path; on = resolve artist ->
//     acquire -> catch-up -> runCommit(write, publish) -> release; any refusal
//     before the write writes nothing;
//   - the Spotify Web API sweep (scraper-runner) skips (null, never written)
//     when a teammate holds Spotify, and publishes when it gets the lease;
//   - CSV_IMPORT.COMMIT routes streaming tokens through the lease, keeps the
//     reader refusal for base-row imports; CAPTURE.IMPORT on a reader only for a
//     leased capture run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const BASE = makeTempBase('ts-lease-run');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));
const realTc = require('../electron/capture/team-capture');
const { runUnderServiceLease, leaseRequiredFor } = require('../electron/team/service-lease-run');

function fakeTeam({ enabled = true, acquire = null, catchUp = null, publish = null, resolve = 'uuid-1' } = {}) {
  const log = [];
  const lease = {
    acquire: async (a) => {
      log.push(['acquire', a.service, a.accountId, a.artistId]);
      if (acquire) return acquire(a);
      return { ok: true, lease: { leaseId: 'L', fence: 3, artistId: a.artistId, service: a.service } };
    },
    runCommit: async (fn) => {
      log.push(['runCommit']);
      try { return { ok: true, value: await fn({ orgId: 'o', service: 'spotify', artistId: 'uuid-1', leaseId: 'L', fence: 3 }) }; } catch (e) { return { ok: false, code: 'E_LEASE_COMMIT_FAILED', error: e.message }; }
    },
    release: async (why) => { log.push(['release', why]); return { ok: true }; },
  };
  const cfg = {
    lease,
    resolveArtistId: async (acc) => { log.push(['resolve', acc]); return resolve; },
    catchUp: async (partition, l) => { log.push(['catchUp', partition, l.leaseId]); if (catchUp) return catchUp(); return { ok: true }; },
    servicePublisher: { publishNow: async (partition, ctx) => { log.push(['publish', partition, ctx.leaseId, ctx.accountId]); return publish ? publish() : { ok: true, seq: 2 }; } },
    // Review F1: the rollback snapshot reads this (empty: no service tables); no retry wait.
    getDb: () => new (require('node:sqlite').DatabaseSync)(':memory:'),
    publishRetryMs: 0,
  };
  const tc = { ...realTc, teamLockApplies: (s) => enabled && realTc.STREAMING_SERVICES.includes(s), teamConfig: () => cfg };
  return { tc, log };
}

test('flag off / not a streaming service: commit runs as today, no lease call', async () => {
  const { tc, log } = fakeTeam({ enabled: false });
  const r = await runUnderServiceLease({ service: 'spotify', accountId: 'acc', commit: async () => 7 }, { teamCapture: tc });
  assert.deepEqual(r, { ok: true, team: false, value: 7 });
  assert.deepEqual(log, []);
  const on = fakeTeam();
  assert.equal(leaseRequiredFor('youtube', { teamCapture: on.tc }), false);
  assert.equal(leaseRequiredFor('spotify', { teamCapture: on.tc }), true);
  assert.equal(leaseRequiredFor('spotify'), false, 'real flags default off');
});

test('lease path: resolve -> acquire -> catch-up -> write -> publish (inside runCommit) -> release', async () => {
  const { tc, log } = fakeTeam();
  const order = [];
  const r = await runUnderServiceLease({ service: 'spotify', accountId: 'acc', commit: async () => { order.push(log.length); log.push(['write']); return { ok: true, imported: 3 }; } }, { teamCapture: tc });
  assert.equal(r.ok, true);
  assert.equal(r.team, true);
  assert.equal(r.shared, true);
  assert.deepEqual(r.value, { ok: true, imported: 3 });
  assert.deepEqual(log.map((x) => x[0]), ['resolve', 'acquire', 'catchUp', 'runCommit', 'write', 'publish', 'release']);
  assert.deepEqual(log[1], ['acquire', 'spotify', 'acc', 'uuid-1']);
  assert.deepEqual(log[5], ['publish', 'artist:acc:spotify', 'L', 'acc']);
});

test('refusals before the write write nothing: held, no artist, catch-up refused (lease released)', async () => {
  for (const [opts, code] of [
    [{ acquire: () => ({ ok: false, code: 'E_LEASE_HELD', holder: { user: 'Zoe' } }) }, 'E_LEASE_HELD'],
    [{ resolve: null }, 'E_SERVICE_NO_ARTIST'],
    [{ catchUp: () => { const e = new Error('x'); e.code = 'E_SERVICE_REF_CLASH'; throw e; } }, 'E_SERVICE_REF_CLASH'],
  ]) {
    const { tc, log } = fakeTeam(opts);
    let wrote = 0;
    const r = await runUnderServiceLease({ service: 'spotify', accountId: 'acc', commit: async () => { wrote += 1; } }, { teamCapture: tc });
    assert.equal(r.ok, false, code);
    assert.equal(r.code, code);
    assert.equal(wrote, 0, `${code}: nothing written`);
    assert.ok(typeof r.error === 'string' && !/E_[A-Z_]+/.test(r.error), r.error);
    const acquired = log.some((x) => x[0] === 'acquire' && !opts.acquire);
    if (acquired) assert.deepEqual(log[log.length - 1], ['release', 'released'], `${code}: released`);
  }
});

test('review F1: a publish failure undoes the write and says nothing was saved; a throwing write keeps its words', async () => {
  const { tc, log } = fakeTeam({ publish: () => ({ ok: false, code: 'E_RELAY_OFFLINE', error: 'the team did not answer' }) });
  const r = await runUnderServiceLease({ service: 'apple', accountId: 'acc', commit: async () => 'done' }, { teamCapture: tc });
  assert.equal(r.ok, false);
  assert.equal(r.rolledBack, true);
  assert.equal(r.error, 'Couldn\u2019t reach the team server \u2014 nothing was saved. Try again.');
  assert.deepEqual(log[log.length - 1], ['release', 'released']);
  const t2 = fakeTeam();
  const r2 = await runUnderServiceLease({ service: 'apple', accountId: 'acc', commit: async () => { throw new Error('bad csv row 4'); } }, { teamCapture: t2.tc });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, 'bad csv row 4');
  assert.deepEqual(t2.log[t2.log.length - 1], ['release', 'released']);
});

// ── Spotify Web API sweep ───────────────────────────────────────────────────

test('Spotify sweep: held by a teammate -> skipped (null), the scraper never runs; leased -> runs and publishes', async () => {
  const runner = require('../electron/scraper-runner');
  const leaseRun = require('../electron/team/service-lease-run');
  const orig = leaseRun.runUnderServiceLease;
  try {
    let ran = 0;
    leaseRun.runUnderServiceLease = async ({ service, commit }) => {
      assert.equal(service, 'spotify');
      return { ok: false, team: true, code: 'E_LEASE_HELD', error: 'Zoe is capturing Spotify' };
    };
    const skipped = await runner.__test._runUnderServiceLeaseOrSkip('spotify', 'acc', async () => { ran += 1; return { ok: true }; });
    assert.equal(skipped, null);
    assert.equal(ran, 0, 'never written');
    leaseRun.runUnderServiceLease = async ({ commit }) => ({ ok: true, team: true, value: await commit(), shared: true });
    const done = await runner.__test._runUnderServiceLeaseOrSkip('spotify', 'acc', async () => { ran += 1; return { ok: true, n: 1 }; });
    assert.deepEqual(done, { ok: true, n: 1 });
    assert.equal(ran, 1);
    // A write the lease refused mid-commit is an error, not a quiet skip.
    leaseRun.runUnderServiceLease = async () => ({ ok: false, team: true, code: 'E_LEASE_LOST', committed: false, error: 'lost' });
    await assert.rejects(runner.__test._runUnderServiceLeaseOrSkip('spotify', 'acc', async () => null), (e) => e.code === 'E_LEASE_LOST');
  } finally {
    leaseRun.runUnderServiceLease = orig;
  }
});

test('wiring pins: the Spotify sweep, CSV commit and CAPTURE.IMPORT use the lease path', () => {
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'electron/scraper-runner.js'), 'utf8');
  // Sync-wire fix round 4: the unleased pre-cutover sweep takes the same route (counted).
  assert.match(runnerSrc, /basePlatform === 'spotify' && \(_serviceLeaseRequired\(basePlatform\) \|\| _unleasedTeamWrite\(basePlatform\)\)[\s\S]{0,200}_runUnderServiceLeaseOrSkip\(/);
  const h = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');
  assert.match(h, /CSV_IMPORT\.COMMIT[\s\S]{0,900}tokenService\(token\)[\s\S]{0,1500}runUnderServiceLease\(/);
  assert.match(h, /CAPTURE\.IMPORT[\s\S]{0,700}_captureImportUnderLease\(\)/);
  const csv = require('../electron/csv-import');
  assert.equal(csv.tokenService('nope'), null);
});

// Owner ruling 2026-10-19: pitches are team work under ONE 'pitches' lease.
test('pitches: a pitching portal key or a manual pitch maps to the one pitches lease and partition', async () => {
  assert.equal(realTc.leaseServiceFor('groover'), 'pitches');
  assert.equal(realTc.leaseServiceFor('submithub'), 'pitches');
  assert.equal(realTc.leaseServiceFor('dailyplaylists'), 'pitches');
  assert.equal(realTc.leaseServiceFor('pitches'), 'pitches');
  assert.equal(realTc.leaseServiceFor('spotify'), 'spotify');
  assert.equal(realTc.leaseServiceFor('instagram'), null);
  const { tc, log } = fakeTeam();
  tc.teamLockApplies = (s) => !!realTc.leaseServiceFor(s);
  const r = await runUnderServiceLease({ service: 'submithub', accountId: 'acc', label: 'pitch', commit: async () => ({ ok: true }) }, { teamCapture: tc });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(log[1], ['acquire', 'pitches', 'acc', 'uuid-1']);
  assert.ok(log.some((x) => x[0] === 'catchUp' && x[1] === 'artist:acc:pitches'));
  assert.ok(log.some((x) => x[0] === 'publish' && x[1] === 'artist:acc:pitches'));
  assert.match(realTc.leaseRefusalMessage('pitches', { code: 'E_LEASE_HELD', holder: { user: 'Zoe' } }), /^Zoe is working on pitches right now\. Only one person can use the pitching logins at a time/);
});

// Review F5: every platform key the edition registry routes to a service
// partition maps to that service's lease (no unlocked alias writes).
test('F5: every SERVICE_PLATFORM_KEYS key maps to its service lease', () => {
  const reg = require('../electron/v2/sync/edition-tables');
  for (const [svc, keys] of Object.entries(reg.SERVICE_PLATFORM_KEYS)) {
    for (const k of keys) assert.equal(realTc.leaseServiceFor(k), svc, k);
  }
  assert.equal(realTc.leaseServiceFor('applemusic'), 'apple');
  assert.equal(realTc.leaseServiceFor('amazonmusic'), 'amazon');
  assert.equal(realTc.leaseServiceFor('spotify_2'), null, 'a suffixed key stays base, as in the registry');
});

// Review F3: both flags or neither; flags on but no lease manager = refused.
test('F3: service editions alone are treated as OFF; flags on without a connected lock refuse every service write', async () => {
  const build = require('../electron/v2/sync/edition-build');
  const f = realTc.teamCaptureFlags({ SA_SERVICE_EDITIONS: '1' });
  assert.deepEqual([f.enabled, f.serviceEditions, f.inconsistent], [false, false, true]);
  assert.match(f.reason, /needs SA_TEAM_CAPTURE=1/);
  assert.equal(build.serviceEditionsEnabled({ SA_SERVICE_EDITIONS: '1' }), false, 'format 1');
  assert.equal(build.serviceEditionsEnabled({ SA_TEAM_CAPTURE: '1' }), false);
  assert.equal(build.serviceEditionsEnabled({ SA_SERVICE_EDITIONS: '1', SA_TEAM_CAPTURE: '1' }), true);
  // Flags on, no lease manager (signed out / start failure): refused, nothing written.
  const tc = { ...realTc, teamLockApplies: (s) => !!realTc.leaseServiceFor(s), teamConfig: () => ({ lease: null }) };
  let wrote = false;
  const r = await runUnderServiceLease({ service: 'spotify', accountId: 'acc', commit: async () => { wrote = true; } }, { teamCapture: tc });
  assert.deepEqual([r.ok, r.code, wrote], [false, 'E_LEASE_OFFLINE', false]);
  assert.match(r.error, /Sign in to your team/);
  realTc.configureTeamCapture({ enabled: true, lease: null });
  try {
    assert.equal(realTc.teamLockApplies('spotify'), true, 'the lock applies even while not connected');
    assert.equal(leaseRequiredFor('groover'), true);
  } finally { realTc._resetForTests(); }
});
