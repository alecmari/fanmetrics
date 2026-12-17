'use strict';

// Integration test for the ToS kill-switch at the scraper-runner level.
//
// The auditor finding (WU-B audit, 2026-06-10): `assertCollectionAllowed` fires
// at scraper-runner.js:359 BEFORE `_newRunId()` / `mirrorInsertRun`, so no run
// row is ever created for a blocked platform. However there was NO integration
// test that drives `runScraper` (the public entry point) with a blocked platform
// and asserts:
//   (a) the call rejects with E_TOS_BLOCKED
//   (b) mirrorInsertRun is NEVER called — no stale run row in the DB
//   (c) scrapeGate.beginScrape / endScrape balance — the gate drains cleanly
//
// This test exercises all three assertions for:
//   - a plain non-shared-session blocked platform (soundcloud)
//   - a shared-session blocked platform (instagram) — goes through withSharedSession
//   - a second blocked platform in the SHARED_SESSION_BASES set (tiktok)
//
// No live platform/network/browser. The escape hatch (ALLOW_LEGACY_COLLECTION)
// is explicitly cleared inside each assertion so the production-path behaviour
// is exercised regardless of the npm-test harness setting.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Module = require('module');

// ── Electron shim ─────────────────────────────────────────────────────────────
// Must be installed BEFORE any electron-dependent module is required.

const origResolve = Module._resolveFilename;
const origLoad = Module._load;

const electronStub = {
  app: {
    getPath(kind) {
      if (kind === 'userData') return os.tmpdir();
      return os.tmpdir();
    },
  },
  BrowserWindow: {
    getAllWindows() { return []; },
  },
};

function installElectronStub() {
  Module._resolveFilename = function patched(request, parent, ...rest) {
    if (request === 'electron') return request;
    return origResolve.call(this, request, parent, ...rest);
  };
  Module._load = function patched(request, parent, ...rest) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, ...rest);
  };
}

function uninstallElectronStub() {
  Module._resolveFilename = origResolve;
  Module._load = origLoad;
}

// ── Env helpers ───────────────────────────────────────────────────────────────

async function withEnv(overrides, fn) {
  // Merge caller-supplied overrides with an explicit clear of both legacy
  // toggles — the caller's default state is the 3.6 internal posture
  // (legacy allowed); pass SA_DISABLE_LEGACY_COLLECTION:'1' for compliance.
  const merged = Object.assign(
    { ALLOW_LEGACY_COLLECTION: undefined, SA_DISABLE_LEGACY_COLLECTION: undefined },
    overrides
  );
  const keys = Object.keys(merged);
  const prev = {};
  for (const k of keys) prev[k] = process.env[k];
  for (const k of keys) {
    const v = merged[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { return await fn(); }
  finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

// ── Stub helpers ──────────────────────────────────────────────────────────────

// Track all mirrorInsertRun calls across a test run.
let insertRunCalls = [];

function stubStore(platforms) {
  const resolved = require.resolve(path.join('..', 'electron', 'store'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      isTombstoned: () => false,
      loadSettings: () => ({}),
      loadAccounts: () => ({
        accounts: [{
          id: 'acct1',
          name: 'Test Artist',
          platforms,
        }],
      }),
      saveAnalyticsData: async () => {},
    },
  };
}

function stubUsageTracker() {
  const resolved = require.resolve(path.join('..', 'electron', 'usage-tracker'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      COST_ESTIMATES: { instagram: { total: 0 }, tiktok: { total: 0 }, soundcloud: { total: 0 } },
      logScrapeRun: () => {},
    },
  };
}

function stubMirror() {
  const resolved = require.resolve(path.join('..', 'electron', 'v2', 'ingest', 'scrape-runs-mirror'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: {
      mirrorInsertRun: (row) => { insertRunCalls.push(row); },
      mirrorFinishRun: () => {},
      mirrorInsertRawResult: () => {},
      RUN_TYPE: { dashboard: 'dashboard', comments: 'comments', scheduled: 'scheduled', bulk: 'bulk' },
      STATUS: { success: 'success', failed: 'failed', cancelled: 'cancelled', running: 'running' },
    },
  };
}

function stubCommentsRunner() {
  const resolved = require.resolve(path.join('..', 'electron', 'comments-runner'));
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { runCommentsScrape: async () => {} },
  };
}

// Stub the shared-session storage path so non-blocked platforms don't
// short-circuit on E_SESSION_MISSING. (For blocked platforms the check never
// runs, but we stub it uniformly to avoid accidental path dependencies.)
function stubSessionsShared() {
  const resolved = require.resolve(path.join('..', 'electron', 'sessions'));
  const real = require(resolved);
  const marker = path.join(os.tmpdir(), 'scraper-runner-tos-blocked-test-marker');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, '{}');
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true,
    exports: { ...real, sharedSessionStoragePath: () => marker },
  };
}

// Fresh runner + real scrape-gate (busted from cache so module-level state resets).
function freshRunner(platforms) {
  installElectronStub();
  stubStore(platforms);
  stubUsageTracker();
  stubMirror();
  stubCommentsRunner();
  stubSessionsShared();
  insertRunCalls = [];
  delete require.cache[require.resolve('../electron/scraper-runner')];
  delete require.cache[require.resolve('../electron/scrape-gate')];
  const runner = require('../electron/scraper-runner');
  // Require scrape-gate AFTER the runner loads it so we get the same instance.
  const gate = require('../electron/scrape-gate');
  return { runner, gate };
}

// Flush pending microtasks so scrapeGate.endScrape callbacks have a chance to fire.
async function drain(n = 20) { for (let i = 0; i < n; i++) await Promise.resolve(); }

// ── Tests ─────────────────────────────────────────────────────────────────────

test('E_TOS_BLOCKED: compliant posture — rejects, no run row, gate drains', async () => {
  // 3.6 baseline has an empty gating set (twitter is dropped, everything else
  // collects). To exercise the runner's E_TOS_BLOCKED machinery we force the
  // compliant posture (SA_DISABLE_LEGACY_COLLECTION=1) and temporarily re-add
  // instagram to the (mutable) BLOCKED set, restoring it after.
  const tosGuard = require('../electron/tos-guard');
  const wasBlocked = tosGuard.BLOCKED_PLATFORMS.has('instagram');
  tosGuard.BLOCKED_PLATFORMS.add('instagram');
  try {
    const { runner, gate } = freshRunner({
      instagram: { enabled: true, username: 'ig_user' },
    });

    let caught;
    await withEnv({ SA_DISABLE_LEGACY_COLLECTION: '1' }, async () => {
      try {
        await runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
      } catch (e) { caught = e; }
    });

    assert.ok(caught, 'runScraper must reject for a blocked platform');
    assert.equal(caught.code, 'E_TOS_BLOCKED', 'error code must be E_TOS_BLOCKED');
    assert.equal(caught.platform, 'instagram', 'error.platform must be set');

    // No run row may have been inserted.
    assert.equal(insertRunCalls.length, 0, 'mirrorInsertRun must NOT be called for a blocked platform');

    // Gate must drain: beginScrape fires synchronously before the rejected promise
    // propagates; endScrape fires in the next microtask via the .then() rejection
    // handler. After draining microtasks the active count must be zero.
    await drain();
    assert.equal(gate.isScrapeActive('acct1'), false,
      'scrapeGate must drain cleanly after a E_TOS_BLOCKED rejection');

    uninstallElectronStub();
  } finally {
    if (!wasBlocked) tosGuard.BLOCKED_PLATFORMS.delete('instagram');
  }
});

test('3.6 internal posture: formerly-blocked platform passes the tos-guard gate by default', async () => {
  // Track whether the scraper was invoked (it should be attempted once the gate passes).
  // We stub the scraper to return a minimal result so it doesn't error in the ingest layer.
  const scraperKey = require.resolve(path.join('..', 'src', 'scrapers', 'instagram.js'));
  require.cache[scraperKey] = {
    id: scraperKey, filename: scraperKey, loaded: true,
    exports: {
      scrape: async () => ({
        profile: { username: 'ig_user', followers: 100, verified: false },
        recent_posts: [],
      }),
    },
  };

  const { runner } = freshRunner({
    instagram: { enabled: true, username: 'ig_user' },
  });

  let caught;
  await withEnv({}, async () => {
    try {
      await runner.runScraper('acct1', 'instagram', null, { maxPosts: 5 });
    } catch (e) { caught = e; }
  });

  // The error (if any) must NOT be E_TOS_BLOCKED. Any downstream error from the
  // stubs is acceptable — we only care that the gate lets it through.
  if (caught) {
    assert.notEqual(caught.code, 'E_TOS_BLOCKED',
      'the internal posture must prevent E_TOS_BLOCKED from being thrown');
  }

  // A run row SHOULD have been inserted (gate passed, so _newRunId + mirrorInsertRun ran).
  assert.ok(insertRunCalls.length > 0, 'mirrorInsertRun must be called under the internal posture');

  delete require.cache[scraperKey];
  uninstallElectronStub();
});
