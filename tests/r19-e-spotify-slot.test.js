'use strict';

// 1.9 Plan E, task 1 (B11): a Mac that cannot sweep never asks for the team's
// Spotify slot.
//
// With team capture on, a Spotify Web API sweep runs under the team's Spotify
// lease (scraper-runner _runUnderServiceLeaseOrSkip -> service-lease-run
// runUnderServiceLease). The two checks that stop an installed app (the
// collection switch and the ToS guard) and the "no Spotify credentials" skip
// used to run only inside the leased work, so an installed app held the team's
// lease while it caught up and then failed, and could refuse the Mac that
// should sweep (E_LEASE_HELD). These tests drive the REAL runScraper and the
// REAL lease manager over one fake relay (tests/helpers/fake-service-relay.js)
// and pin that the cheap local checks run before the lease is asked for.
//
// Test worlds. Each "Mac" is a world with its own scraper-runner instance (its
// own in-flight map, so two Macs never coalesce into one run), its own lease
// manager and install id on the shared relay, and its own counters. team-capture
// is one module per process, so its lease and catch-up seams route to the world
// that is running through AsyncLocalStorage. The collection switch reads
// SA_ENABLE_COLLECTION at call time; it follows the Mac being driven: sweep()
// and resume() set it to that Mac's value, and afterEach restores it.

delete process.env.SA_TEAM_CAPTURE;
delete process.env.SA_SERVICE_EDITIONS;
const ORIGINAL_COLLECTION = process.env.SA_ENABLE_COLLECTION;

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('r19-e-spotify-slot');
installElectronStub(BASE);
{
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
}
process.on('exit', () => cleanup(BASE));

const { COLLECTION_DISABLED, COLLECTION_DISABLED_MESSAGE } = require('../electron/collection-switch');
const teamCapture = require('../electron/capture/team-capture');
const flags = require('../electron/v2/sync/team-flags');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
const { createFakeServiceRelay } = require('./helpers/fake-service-relay');

const ACCOUNT = 'acct1';
const ARTIST = '11111111-2222-4333-8444-555555555555';
const noop = () => ({ unref() {} });
const TIMERS = { setTimeout: noop, clearTimeout() {}, setInterval: noop, clearInterval() {} };

// The world (Mac) whose work is running right now.
const als = new AsyncLocalStorage();
const here = () => {
  const w = als.getStore();
  if (!w) throw new Error('test world: no Mac is running this call');
  return w;
};

// ── the runner's collaborators (as tests/r18-sync-wire-fix4.test.js stubs them)

function stub(rel, exportsObj) {
  const resolved = require.resolve(rel);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
}

stub('../electron/store', {
  isTombstoned: () => false,
  loadSettings: () => ({ youtubeApiKey: '', apifyToken: '', autoScrapePerArtist: {} }),
  loadAccounts: () => ({ accounts: [{ id: ACCOUNT, name: 'Test Artist', platforms: { spotify: { enabled: true, url: 'https://open.spotify.com/artist/abc' } } }] }),
  loadLatestData: () => null,
  saveAnalyticsData: async () => {},
  updateAccount: async () => {},
});
stub('../electron/usage-tracker', { COST_ESTIMATES: { spotify: { total: 0 } }, logScrapeRun: () => {} });
stub('../electron/comments-runner', { runCommentsScrape: async () => {} });
stub('../src/utils/normalize', (base, raw) => raw);
stub('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
  STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
});
stub('../electron/sheets-sync', { runSheetsSync: async () => ({}), buildSnapshotForArtist: () => ({}) });
stub('../electron/sheets-sync-state', { recordSheetsSync: () => {} });
// The Spotify scraper module the runner asks (isConfigured) and runs (scrape),
// answering for the Mac that is running.
stub('../src/scrapers/spotify.js', {
  isConfigured: () => here().spotifyConfigured,
  scrape: async () => {
    here().scraperRuns += 1;
    return { profile: { username: 'artist', followers: 1000 }, recent_posts: [] };
  },
});

function freshRunner() {
  delete require.cache[require.resolve('../electron/scraper-runner')];
  delete require.cache[require.resolve('../electron/scrape-gate')];
  return require('../electron/scraper-runner');
}

function setCollection(on) {
  if (on) process.env.SA_ENABLE_COLLECTION = '1';
  else delete process.env.SA_ENABLE_COLLECTION;
}

// team-capture with the lock on, its seams routed to the running Mac.
function configureTeam() {
  teamCapture._resetForTests();
  flags._resetForTests();
  const routedLease = {
    acquire: (a) => here().lease.acquire(a),
    runCommit: (fn) => here().lease.runCommit(fn),
    release: (why) => here().lease.release(why),
    current: () => here().lease.current(),
  };
  teamCapture.configureTeamCapture({
    enabled: true,
    unleasedNow: null,
    lease: routedLease,
    resolveArtistId: async () => ARTIST,
    catchUp: (partition, lease) => here().catchUp(partition, lease),
    servicePublisher: { publishNow: async () => ({ ok: true, seq: 1 }) },
    getDb: () => new DatabaseSync(':memory:'),
    publishRetryMs: 0,
  });
  assert.equal(teamCapture.teamLockApplies('spotify'), true, 'the world takes the team lock for Spotify');
}

function device() {
  return { id: crypto.randomUUID(), publicKey: 'pk', writer: false, revoked: false, streaming: true };
}

const worlds = [];

function makeMac({ relay, installId, collection, spotifyConfigured = true }) {
  const runner = freshRunner();
  const manager = createCaptureLeaseManager({
    relay, timers: TIMERS,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId }),
  });
  let park = null; // { promise, resolve } while pauseInsideCatchUp is armed
  let parkedSignal;
  const parked = new Promise((r) => { parkedSignal = r; });
  const w = {
    installId,
    collection,
    spotifyConfigured,
    scraperRuns: 0,
    catchUpCalls: 0,
    lastRefusal: null,
    events: [],
    parked,
    lastSweep: null,
    lease: {
      acquireCalls: 0,
      acquire(a) { this.acquireCalls += 1; return manager.acquire(a); },
      runCommit: (fn) => manager.runCommit(fn),
      release: (why) => manager.release(why),
      current: () => manager.current(),
    },
    async catchUp() {
      w.catchUpCalls += 1;
      if (park) {
        parkedSignal(true);
        await park.promise;
      }
    },
    sweep(platform) {
      setCollection(w.collection);
      const emit = (channel, payload) => {
        w.events.push([channel, payload]);
        if (channel === 'scrape:progress' && payload && payload.skipped === true) w.lastRefusal = payload.code || 'skipped';
      };
      const run = als.run(w, () => runner.runScraper(ACCOUNT, platform, emit, { parentRunId: `r19-e-${installId}` }));
      w.lastSweep = run;
      return run;
    },
    // Hold this Mac inside the catch-up, the step it ran under the lease before the fix.
    pauseInsideCatchUp() {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      park = { promise, resolve };
    },
    resume() {
      setCollection(w.collection);
      if (park) { const p = park; park = null; p.resolve(); }
    },
    async dispose() {
      if (park) w.resume();
      try { await manager.release('released'); } catch (_) { /* best effort */ }
    },
  };
  worlds.push(w);
  return w;
}

async function teamWorld({ collection, spotifyConfigured = true } = {}) {
  configureTeam();
  const installId = 'inst-mac';
  const relay = createFakeServiceRelay({ devices: { [installId]: device() } });
  return makeMac({ relay, installId, collection, spotifyConfigured });
}

// Two Macs on one relay: an installed app (collection off, Spotify configured)
// and the sweeping Mac. The sweeper starts only once the installed app is
// either parked inside its catch-up or has already settled, so the order the
// two reach the relay is fixed.
async function twoMacsOneRelay() {
  configureTeam();
  const relay = createFakeServiceRelay({ devices: { 'inst-installed': device(), 'inst-sweeper': device() } });
  const installed = makeMac({ relay, installId: 'inst-installed', collection: false, spotifyConfigured: true });
  const sweeper = makeMac({ relay, installId: 'inst-sweeper', collection: true, spotifyConfigured: true });
  const sweep = sweeper.sweep;
  sweeper.sweep = async (platform) => {
    if (installed.lastSweep) await Promise.race([installed.parked, installed.lastSweep.then(() => null, () => null)]);
    return sweep(platform);
  };
  return { relay, installed, sweeper };
}

afterEach(async () => {
  for (const w of worlds.splice(0)) await w.dispose();
  teamCapture._resetForTests();
  teamCapture.configureTeamCapture({ unleasedNow: null });
  flags._resetForTests();
  if (ORIGINAL_COLLECTION === undefined) delete process.env.SA_ENABLE_COLLECTION;
  else process.env.SA_ENABLE_COLLECTION = ORIGINAL_COLLECTION;
});

// ── the brief's tests ──────────────────────────────────────────────────────────

test('collection off: a Spotify sweep never asks for the team lease', async () => {
  const w = await teamWorld({ collection: false });
  await assert.rejects(() => w.sweep('spotify'), { code: COLLECTION_DISABLED });
  assert.equal(w.lease.acquireCalls, 0);
  assert.equal(w.catchUpCalls, 0);
});

test('no Spotify credentials: skipped as before, and the lease is never asked for', async () => {
  const w = await teamWorld({ collection: true, spotifyConfigured: false });
  assert.equal(await w.sweep('spotify'), null);
  assert.equal(w.lease.acquireCalls, 0);
});

test('a Mac that can sweep asks once and runs', async () => {
  const w = await teamWorld({ collection: true, spotifyConfigured: true });
  await w.sweep('spotify');
  assert.equal(w.lease.acquireCalls, 1);
  assert.equal(w.scraperRuns, 1);
});

test('the sweeping Mac is not refused while an installed app is trying', async () => {
  const { installed, sweeper } = await twoMacsOneRelay();
  installed.pauseInsideCatchUp();
  const failing = installed.sweep('spotify').catch((e) => e);
  await sweeper.sweep('spotify');
  assert.equal(sweeper.lastRefusal, null);
  assert.equal(sweeper.scraperRuns, 1);
  installed.resume();
  assert.equal((await failing).code, COLLECTION_DISABLED);
});

test('the refusal is the collection switch\'s own sentence', async () => {
  const w = await teamWorld({ collection: false });
  await assert.rejects(() => w.sweep('spotify'), { message: COLLECTION_DISABLED_MESSAGE });
});
