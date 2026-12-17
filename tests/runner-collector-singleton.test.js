'use strict';

// U5 — "one collector at a time", recorded as a tested invariant.
//
// ROUND-1 CORRECTION. The first version of this file counted BOOTS, not living
// browsers: its ledger incremented when `chromium.launch()` was entered and
// decremented when it RESOLVED, and no test ever closed the browser it got
// back. `peakLaunches === 1` therefore only ever proved "two Chromium processes
// never boot at the same instant" while three fully-booted collector browsers
// sat alive side by side, and the file's prose claimed the stronger property.
// The ledger below tracks LIVE instances — born when a launch resolves, buried
// when the caller closes — so the assertions mean what they say.
//
// The invariant, stated precisely (see the correction at the end of this
// header for what is NOT true):
//
//   1. BOOT SOLITUDE — process-wide, at most one Chromium boot is ever in
//      flight. electron/browser-launch.js wraps every boot (ephemeral and
//      persistent, scrape and Connect-flow alike) in one global launch mutex
//      (withLock(GLOBAL_LAUNCH_KEY)) plus a minimum inter-launch gap. Two forks
//      racing on macOS ARM64 is the exact failure that file was written to
//      stop (crashpad Mach rendezvous races).
//
//   2. PER-BASE SOLITUDE — at most one collector browser is ALIVE per browser
//      base at a time. Instagram, Facebook and TikTok each drive a single
//      profile and a single shared storage.json; two live browsers on one base
//      is how a storage.json gets truncated and a session silently lost.
//      scraper-runner.js's `withSharedSession(base, fn)` is what enforces it,
//      by chaining each unit of work behind the previous one on that base —
//      launch, work AND teardown inside the lock.
//
// Both are driven here through the REAL production code: the real
// browser-launch mutex and the real `withSharedSession`, with playwright-core
// stubbed so a "browser" is an instrumented, measurable object rather than a
// real Chromium.
//
// CORRECTION — what is NOT an invariant: "exactly one collector browser alive
// process-wide". scraper-runner deliberately runs up to
// MAX_CONCURRENT_BROWSER_BASES (3) browser bases in parallel, each owning its
// own profile dir and storage.json, so three live collector browsers is the
// designed steady state of a bulk run, not a defect. The last two tests pin
// that on purpose, so nobody re-derives the stronger claim from the weaker
// evidence the way round 1 did. The cap itself is proven behaviourally in
// tests/runner-browser-base-cap.test.js.
//
// ROUND-2 CORRECTION. Round 1 claimed "swap the global mutex for a per-profile
// lock -> red". That held for the EPHEMERAL path only. Mutating the persistent
// path alone (browser-launch.js:309, withLock(GLOBAL_LAUNCH_KEY) ->
// withLock(profileDir)) survived all six tests, because every persistent launch
// here was wrapped in withSharedSession(...), whose per-base chaining serializes
// the callers before browser-launch is reached — the wrapper, not the mutex, was
// doing the work. The unwrapped two-profile persistent race below closes that
// hole; it is the only test in this file that reaches browser-launch with no
// scraper-runner serializer in front of it.
//
// Adversarial properties:
//   - remove withLock from either launch path        -> boots overlap -> red
//   - swap EPHEMERAL withLock for a per-profile lock -> mixed-path test red
//   - swap PERSISTENT withLock for a per-profile
//     lock (profileDir)                              -> the unwrapped
//                                                       two-profile persistent
//                                                       race is red, and it
//                                                       alone
//   - let a failed launch escape the mutex           -> the throwing test red
//   - break withSharedSession's chaining             -> two browsers alive on
//                                                       one base -> red
//   - leak a browser past its own unit of work       -> same, red

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-singleton-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

function stubModule(relPath, exports) {
  const resolved = require.resolve(path.join('..', relPath));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

// ---------------------------------------------------------------------------
// Instrumented fake Chromium.
//
// TWO ledgers, deliberately separate — conflating them is the round-1 defect:
//
//   boot ledger  — a boot is in flight from entry to `chromium.launch()` until
//                  it resolves. Records start/end so overlap is provable from
//                  the log itself, not inferred from a counter.
//   live ledger  — an instance is ALIVE from the moment a launch resolves
//                  until the caller closes it. This is the one that matters
//                  for profile and storage.json corruption.
// ---------------------------------------------------------------------------
const bootLog = [];
let bootLive = 0;
let bootPeak = 0;
let bootSeq = 0;

const liveInstances = new Map();   // id -> { id, kind, key }
const overlaps = [];               // every moment a birth found incumbents alive
let liveNow = 0;
let livePeak = 0;
let liveSeq = 0;
const livePeakByKey = new Map();
const liveNowByKey = new Map();

let bootMs = 40;
let failNextLaunch = false;

function noteBootStart(kind, key) {
  const rec = { kind, key, seq: bootSeq++, start: Date.now(), end: null, overlapAtStart: bootLive };
  bootLog.push(rec);
  bootLive += 1;
  bootPeak = Math.max(bootPeak, bootLive);
  return rec;
}
function noteBootEnd(rec) {
  bootLive -= 1;
  rec.end = Date.now();
}

function bornAlive(kind, key) {
  const id = liveSeq++;
  if (liveNow > 0) {
    overlaps.push({
      newborn: `#${id} (${kind}, ${key})`,
      incumbents: Array.from(liveInstances.values()).map(i => `#${i.id} (${i.kind}, ${i.key})`),
    });
  }
  liveInstances.set(id, { id, kind, key });
  liveNow += 1;
  livePeak = Math.max(livePeak, liveNow);
  const byKey = (liveNowByKey.get(key) || 0) + 1;
  liveNowByKey.set(key, byKey);
  livePeakByKey.set(key, Math.max(livePeakByKey.get(key) || 0, byKey));
  return id;
}
function died(id, key) {
  if (!liveInstances.has(id)) return;   // a double close is a no-op, as in Playwright
  liveInstances.delete(id);
  liveNow -= 1;
  liveNowByKey.set(key, (liveNowByKey.get(key) || 1) - 1);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function fakePage() {
  return { close: async () => {} };
}

function fakeContext(onClose) {
  const pages = [fakePage()];
  return {
    pages: () => pages,
    newPage: async () => fakePage(),
    storageState: async () => ({ cookies: [], origins: [] }),
    close: async () => { if (onClose) onClose(); },
  };
}

stubCacheEntry('playwright-core', {
  chromium: {
    executablePath: () => path.join(TEST_BASE, 'fake-chromium'),
    launch: async () => {
      const rec = noteBootStart('ephemeral', 'launch');
      try {
        if (failNextLaunch) {
          failNextLaunch = false;
          await sleep(bootMs);
          throw new Error('simulated non-crash launch failure');
        }
        await sleep(bootMs);
        // The instance exists from HERE on — this is what the round-1 ledger
        // never recorded, because it decremented at exactly this point instead.
        let id = null;
        let key = 'ephemeral:no-storage';
        return {
          // launchEphemeralContext calls newContext(opts); the storageState in
          // those opts identifies the session this browser owns.
          newContext: async (opts) => {
            key = (opts && opts.storageState) || key;
            id = bornAlive('ephemeral', key);
            return fakeContext(null);
          },
          close: async () => { if (id !== null) died(id, key); },
        };
      } finally {
        noteBootEnd(rec);
      }
    },
    launchPersistentContext: async (profileDir) => {
      const rec = noteBootStart('persistent', profileDir);
      try {
        await sleep(bootMs);
        const id = bornAlive('persistent', profileDir);
        return fakeContext(() => died(id, profileDir));
      } finally {
        noteBootEnd(rec);
      }
    },
  },
});

// ---------------------------------------------------------------------------
// Enough of the app to load the REAL scraper-runner, whose withSharedSession is
// the per-base serializer under test. Reimplementing it here would make the
// file prove nothing about production.
// ---------------------------------------------------------------------------
const origResolve = Module._resolveFilename;
const origLoad = Module._load;
const electronStub = {
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0' },
  BrowserWindow: { getAllWindows: () => [] },
};
Module._resolveFilename = function patched(request, parent, ...rest) {
  if (request === 'electron') return request;
  return origResolve.call(this, request, parent, ...rest);
};
Module._load = function patched(request, parent, ...rest) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, ...rest);
};
stubModule('electron/store', {
  isTombstoned: () => false,
  loadSettings: () => ({}),
  loadAccounts: () => ({ accounts: [] }),
  getBasePlatform: (p) => String(p || '').replace(/_\d+$/, ''),
  loadLatestData: () => ({}),
  saveAnalyticsData: async () => {},
});
stubModule('electron/usage-tracker', { COST_ESTIMATES: {}, logScrapeRun: () => {} });
stubModule('electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
  STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
});

const browserLaunch = require('../electron/browser-launch');
const { withSharedSession } = require('../electron/scraper-runner');

Module._resolveFilename = origResolve;
Module._load = origLoad;

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function reset() {
  bootLog.length = 0;
  bootLive = 0;
  bootPeak = 0;
  bootSeq = 0;
  overlaps.length = 0;
  liveInstances.clear();
  liveNow = 0;
  livePeak = 0;
  liveSeq = 0;
  livePeakByKey.clear();
  liveNowByKey.clear();
  failNextLaunch = false;
}

// Independent of the counters: prove no two recorded BOOTS overlap in time.
function assertNoBootOverlap() {
  const ordered = bootLog.slice().sort((a, b) => a.start - b.start);
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    assert.ok(
      prev.end !== null && cur.start >= prev.end,
      `collector boot #${cur.seq} (${cur.kind}) started at ${cur.start} before boot ` +
      `#${prev.seq} (${prev.kind}) finished at ${prev.end} — two collector processes booting at once`
    );
  }
  for (const rec of bootLog) {
    assert.equal(rec.overlapAtStart, 0, `boot #${rec.seq} began while another was already booting`);
  }
}

function describeOverlaps() {
  return overlaps
    .map(o => `${o.newborn} was born while ${o.incumbents.join(' + ')} was still alive`)
    .join('; ');
}

// The strong assertion: never two live collector browsers, anywhere, at once.
function assertNeverTwoAlive() {
  assert.equal(
    overlaps.length, 0,
    `two collector browsers were alive at the same time — ${describeOverlaps()}`
  );
  assert.equal(livePeak, 1, `peak live collector browsers must be 1 (was ${livePeak})`);
  assert.equal(liveNow, 0, `every collector browser must be closed by the end (still alive: ${liveNow})`);
}

function assertSoloPerBase() {
  for (const [key, peak] of livePeakByKey) {
    assert.equal(peak, 1, `base/profile ${key} had ${peak} collector browsers alive at once`);
  }
}

// A connected base has a storage.json on disk, which is what
// launchEphemeralContext passes to newContext as `storageState` — and what
// identifies, in the ledger, WHICH session a live browser is holding open.
function storagePathFor(name) {
  const p = path.join(TEST_BASE, 'sessions', name, 'storage.json');
  if (!fs.existsSync(p)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ cookies: [], origins: [] }));
  }
  return p;
}

// One unit of collector work: boot, hold the browser for a beat, tear it down.
// Teardown happens INSIDE the unit, which is the contract withSharedSession
// serializes — a unit that leaks its browser past its own lock is exactly what
// breaks per-base solitude.
async function ephemeralUnit(name, holdMs = 15) {
  const { context } = await browserLaunch.launchEphemeralContext({
    storagePath: storagePathFor(name), executablePath: 'x', persistOnClose: false,
  });
  await sleep(holdMs);
  await context.close();
}

async function persistentUnit(profileName, holdMs = 15) {
  const { context } = await browserLaunch.launchPersistentContext({
    profileDir: path.join(TEST_BASE, 'profiles', profileName), executablePath: 'x',
  });
  await sleep(holdMs);
  await context.close();
}

// ---------------------------------------------------------------------------

test('three racing scrapes of one base keep exactly ONE collector browser alive', async () => {
  reset();
  bootMs = 40;

  // instagram, instagram_2 and a post-index refresh all land at once on the
  // same base. withSharedSession is the production serializer for exactly this.
  await Promise.all([
    withSharedSession('instagram', () => ephemeralUnit('instagram')),
    withSharedSession('instagram', () => ephemeralUnit('instagram')),
    withSharedSession('instagram', () => ephemeralUnit('instagram')),
  ]);

  assert.equal(liveSeq, 3, 'all three units really did boot a browser');
  assertNeverTwoAlive();
  assertSoloPerBase();
  assertNoBootOverlap();
});

test('a scrape racing a Connect flow on the same base never overlaps (ephemeral + persistent)', async () => {
  reset();
  bootMs = 30;

  // The real-world mixed case: a scrape (ephemeral, shared storage.json) and a
  // Connect login (persistent profile dir) on the SAME base. A serializer that
  // only covered scrapes would let them be ALIVE together.
  //
  // ROUND-2 LIMIT, stated so nobody over-reads this test: both arms sit inside
  // withSharedSession('instagram', ...), so scraper-runner has already chained
  // them before browser-launch sees either. This test therefore says NOTHING
  // about whether the persistent path's launch mutex is global or per-profile —
  // the next test is the one that does.
  await Promise.all([
    withSharedSession('instagram', () => ephemeralUnit('instagram')),
    withSharedSession('instagram', () => persistentUnit('ig-connect')),
  ]);

  assert.equal(new Set(bootLog.map(r => r.kind)).size, 2, 'both launch paths were exercised');
  assertNeverTwoAlive();
  assertSoloPerBase();
  assertNoBootOverlap();
});

test('two persistent launches on DIFFERENT profiles boot one at a time — the launch mutex is GLOBAL, not per-profile', async () => {
  reset();
  bootMs = 40;

  // The gap round 1 left open. Every other persistent launch in this file goes
  // through withSharedSession(...), whose per-base chaining serializes the
  // callers before browser-launch is ever entered — so swapping ONLY the
  // persistent path's withLock(GLOBAL_LAUNCH_KEY, ...) for
  // withLock(profileDir, ...) left all six earlier tests green.
  //
  // This is the unwrapped race: two Connect logins on two different bases
  // (instagram + tiktok), started together, held alive together, driven through
  // the REAL browser-launch with no scraper-runner serializer in front of them.
  //
  // Two live persistent browsers on two profile dirs is LEGAL — that is the
  // 3-base parallel design, and per-base solitude still holds. What must never
  // happen is two concurrent BOOTS: that is the macOS ARM64 crashpad/Mach
  // rendezvous race this mutex exists to stop. Under a per-profile lock each
  // caller gets its own uncontended chain, both clear the shared inter-launch
  // gap on the same tick, and the boot ledger records the overlap by name.
  const launches = await Promise.all([
    browserLaunch.launchPersistentContext({
      profileDir: path.join(TEST_BASE, 'profiles', 'ig-connect-race'), executablePath: 'x',
    }),
    browserLaunch.launchPersistentContext({
      profileDir: path.join(TEST_BASE, 'profiles', 'tt-connect-race'), executablePath: 'x',
    }),
  ]);

  assert.equal(bootLog.length, 2, 'both persistent launches really ran');
  assert.ok(bootLog.every(r => r.kind === 'persistent'), 'both boots took the persistent path');
  assert.equal(new Set(bootLog.map(r => r.key)).size, 2, 'and they were on two DIFFERENT profile dirs');

  assert.equal(bootPeak, 1, `persistent boots must not overlap (peak was ${bootPeak})`);
  assertNoBootOverlap();
  assertSoloPerBase();

  // Aliveness is deliberately NOT asserted down to 1 here: both browsers are
  // held open at once on purpose, which is the legal steady state.
  assert.equal(livePeak, 2, 'both Connect profiles were held alive together, by design');

  for (const l of launches) await l.context.close();
  assert.equal(liveNow, 0, 'both profiles are closed by the end');
});

test('a failing launch leaves nothing alive and does not strand the mutex', async () => {
  reset();
  bootMs = 20;
  failNextLaunch = true;

  const results = await Promise.allSettled([
    withSharedSession('instagram', () => ephemeralUnit('instagram')),
    withSharedSession('facebook', () => ephemeralUnit('facebook')),
  ]);

  assert.equal(results.filter(r => r.status === 'rejected').length, 1, 'the seeded failure surfaced');
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'the mutex was not left held');
  // A launch that never produced a browser must not leave a phantom alive, and
  // the survivor must still have run solo.
  assertNeverTwoAlive();
  assertNoBootOverlap();
});

test('a unit that outlives the inter-launch gap still never overlaps its base sibling', async () => {
  reset();
  bootMs = 60;

  // browser-launch's MIN_INTER_LAUNCH_MS is 1500ms, so a short unit is kept
  // solo by the gap alone and proves nothing about the per-base serializer.
  // This unit HOLDS its browser open past that gap: the second unit becomes
  // eligible to boot while the first browser is still alive, and the only thing
  // left standing between them is withSharedSession's chaining. Break that
  // chaining and the two are alive together — red, naming the overlap.
  const HOLD_PAST_GAP_MS = 1900;

  const first = withSharedSession('tiktok', () => ephemeralUnit('tiktok', HOLD_PAST_GAP_MS));
  // Arrive mid-run — the window where an unserialized second unit would fork.
  await sleep(20);
  const second = withSharedSession('tiktok', () => ephemeralUnit('tiktok', 10));

  await Promise.all([first, second]);

  assert.equal(liveSeq, 2);
  assertNeverTwoAlive();
  assertSoloPerBase();
  assertNoBootOverlap();
});

test('BOOT solitude is weaker than LIVE solitude — holding browsers open proves only the former', async () => {
  reset();
  bootMs = 40;

  // This is the round-1 schedule: three concurrent launches, nothing closed.
  // The launch mutex still serializes the BOOTS, but it constrains aliveness
  // not at all. Asserting a live singleton HERE would assert something
  // production does not promise — which is how the original file came to claim
  // more than it proved.
  const held = await Promise.all([
    browserLaunch.launchEphemeralContext({ storagePath: storagePathFor('instagram'), executablePath: 'x', persistOnClose: false }),
    browserLaunch.launchEphemeralContext({ storagePath: storagePathFor('facebook'), executablePath: 'x', persistOnClose: false }),
    browserLaunch.launchEphemeralContext({ storagePath: storagePathFor('tiktok'), executablePath: 'x', persistOnClose: false }),
  ]);

  assert.equal(bootPeak, 1, `boots must not overlap (peak was ${bootPeak})`);
  assertNoBootOverlap();
  assert.equal(livePeak, 3, 'un-serialized callers that never close DO hold three browsers alive');
  assert.equal(overlaps.length, 2, 'and the ledger names each overlap instead of hiding it');

  for (const h of held) await h.context.close();
  assert.equal(liveNow, 0, 'closing every context buries every instance');
});

test('different browser bases run in parallel BY DESIGN — capped, and still solo per base', async () => {
  reset();
  bootMs = 30;

  // Three bases held open simultaneously by a barrier, so the concurrency is
  // deterministic rather than a timing accident. This is the designed steady
  // state of a bulk run (MAX_CONCURRENT_BROWSER_BASES = 3): the invariant is
  // per-base solitude, NOT a process-wide live singleton.
  let arrived = 0;
  let release;
  const allArrived = new Promise(r => { release = r; });
  const barrierUnit = async (name) => {
    const { context } = await browserLaunch.launchEphemeralContext({
      storagePath: storagePathFor(name), executablePath: 'x', persistOnClose: false,
    });
    if (++arrived === 3) release();
    await allArrived;
    await context.close();
  };

  await Promise.all([
    withSharedSession('instagram', () => barrierUnit('instagram')),
    withSharedSession('facebook', () => barrierUnit('facebook')),
    withSharedSession('tiktok', () => barrierUnit('tiktok')),
  ]);

  assertNoBootOverlap();
  assertSoloPerBase();
  assert.equal(livePeak, 3, 'three bases in parallel is the documented, capped design');
  assert.equal(liveNow, 0);
});
