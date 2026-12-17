'use strict';

// ---------------------------------------------------------------------------
// FU-SY-6 — THE OFF STATE, PROVEN.
//
// The v2 sync client, the cloud session and the in-app identity surface sit
// behind one settings key, `inappSyncEnabled`. A kill switch nobody drove is a
// claim, so this file drives the REAL registered IPC handlers with the real
// settings reader and pins four things:
//
//   (a) on every OFF shape of the key, no module under electron/v2/sync/,
//       electron/identity/ or electron/cloud/ is even REACHED from any
//       production IPC entry — so none of them can perform a network call or a
//       database write, because none of them runs at all;
//   (b) v2:sync:runOnce and all NINE identity channels answer with the typed
//       disabled envelope — never a fake success, never 'synced';
//   (c) the after-scrape completion seam does not touch the sync gate, and it
//       does not so much as READ the default-ON `syncAutoAfterScrape` key;
//   (d) with the key explicitly TRUE the driver constructs — so the flag is the
//       actual gate, and (a)–(c) are not passing because the wiring is missing.
//
// Assertion (d) is what makes the other three mean something.
//
// ── 1.0.2: THE ABSENT KEY MOVED SIDES ───────────────────────────────────────
//
// Owner ruling, FU-SY-9 step 6 ENABLE GATE, 2026-08-10 (ops/plan-102/
// EXECUTION-LOG.md): "PASS, SCOPED TO 1.0.2. Team sync is ENABLED in the 1.0.2
// build." So an ABSENT key — an install that never expressed a preference — is
// no longer an OFF fixture here; it is the DEFAULT-ON fixture, and it is driven
// through the same real handlers further down (`DEFAULT-ON` block) so the flip
// is proven rather than assumed.
//
// WHAT DID NOT MOVE, and this file is where that is enforced: an explicit
// `false` still turns everything off, and every non-boolean shape of the key
// still reads OFF. The off-state census below is unchanged in strength — it
// lost the absent fixture and gained two more malformed ones.
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-6-off-'));

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

stubCache('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

// THE SETTINGS FIXTURE IS THE SUBJECT. Every test below swaps it and then drives
// the real handlers; nothing here stubs the flag reader itself.
let _settings = { aiEnabled: false };
stubCache('../electron/store', {
  loadSettings: () => _settings,
  savePartialSettings: async () => ({ success: true }),
  loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  getBasePlatform: (p) => p.split('_')[0],
  peekCorruptWarnings: () => [],
  drainCorruptWarnings: () => [],
  acknowledgeCorruptFile: () => {},
});

stubCache('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
  withSharedSession: async (_, fn) => fn(),
});
stubCache('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});
stubCache('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});
stubCache('../electron/store/secret-store', {
  createSecretStore: () => ({ getNamespace: () => ({}), getEntry: () => null, listKeys: () => [] }),
});
stubCache(
  path.resolve(__dirname, '../electron/connections/ipc-handlers'),
  { registerConnectionsHandlers: () => {}, listAllStatuses: () => [] },
);
stubCache(
  path.resolve(__dirname, '../electron/scrape-gate'),
  { withAccountQuiesced: async (_, fn) => fn() },
);

// ── NETWORK POISON ──────────────────────────────────────────────────────────
// Anything that reaches the wire from a disabled device must be LOUD, not
// merely undetected. Both the global fetch and the Supabase client factory
// throw on contact, and the throws are recorded rather than swallowed.
const networkAttempts = [];
globalThis.fetch = (...args) => {
  networkAttempts.push(String(args[0]));
  throw new Error('FU-SY-6: a disabled device must not reach the network');
};
stubCache('@supabase/supabase-js', {
  createClient: (url) => {
    networkAttempts.push(`createClient(${url})`);
    throw new Error('FU-SY-6: a disabled device must not mint a Supabase client');
  },
});

// ── THE REACHABILITY WATCH ──────────────────────────────────────────────────
//
// `Module._load` runs on EVERY `require()`, cache hit included, so recording it
// catches an already-loaded module being reached — not merely one being loaded
// for the first time. If nothing under the three gated trees is reached, then
// no network call and no database write can have come from them: the code did
// not run.
const GATED_TREES = [
  path.join('electron', 'v2', 'sync') + path.sep,
  path.join('electron', 'identity') + path.sep,
  path.join('electron', 'cloud') + path.sep,
  // FU-SY-8: the cloud TEAM lifecycle joins the gated set. It mints invitations
  // and revokes members, so "switched off means it never runs" has to cover it
  // by the same measure as the other three, not by assertion.
  path.join('electron', 'v2', 'team') + path.sep,
];
const ROOT = path.resolve(__dirname, '..');

const _origLoad = Module._load;
let _watching = null;
Module._load = function watchedLoad(request, parent, isMain) {
  if (_watching) {
    let resolved = null;
    try { resolved = Module._resolveFilename(request, parent, isMain); } catch (_) { resolved = null; }
    if (resolved && resolved.startsWith(ROOT)) {
      const rel = path.relative(ROOT, resolved);
      if (GATED_TREES.some((dir) => rel.startsWith(dir))) _watching.push(rel);
    }
  }
  return _origLoad.apply(this, arguments);
};

/**
 * Every module under the three gated trees currently sitting in `require.cache`.
 *
 * FU-SY-6 verification round — THE SECOND, INDEPENDENT MEASURE. The watch above
 * only sees requires that happen INSIDE `reachedWhile`, and the adversarial pass
 * proved that is not the same as "nothing ran": the watch was originally
 * installed AFTER this file required electron/ipc-handlers, so every hoisted
 * top-level require in the production tree loaded before it was looking. It is
 * hoisted now, and this census is the belt to that braces — a whole-process
 * fact that cannot be evaded by WHEN a module was loaded.
 */
function gatedModulesInCache() {
  const out = [];
  for (const key of Object.keys(require.cache)) {
    if (!key.startsWith(ROOT)) continue;
    const rel = path.relative(ROOT, key);
    if (GATED_TREES.some((dir) => rel.startsWith(dir))) out.push(rel);
  }
  return out.sort();
}

async function reachedWhile(fn) {
  const seen = [];
  _watching = seen;
  try {
    return { value: await fn(), reached: [...new Set(seen)].sort() };
  } finally {
    _watching = null;
  }
}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fu-sy-6-off.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const ipc = require('../electron/ipc-handlers');
const {
  _registerV2Handlers,
  _registerIdentityHandlers,
  _registerTeamCloudHandlers,
  _triggerSyncAfterScrapeCompletion,
  _getSyncDriver,
  _inappSyncEnabled,
  _syncRunGate,
  INAPP_SYNC_SETTING_KEY,
  INAPP_SYNC_DISABLED_CODE,
  INAPP_SYNC_DISABLED_MESSAGE,
} = ipc;

_registerV2Handlers();
// `null` deliberately: the identity chokepoint must refuse BEFORE it needs a
// controller, so a disabled device never has to have one.
_registerIdentityHandlers(null);
// FU-SY-8: same argument, same reason — the team-cloud chokepoint must refuse
// BEFORE it needs a controller or an orchestrator.
_registerTeamCloudHandlers(null);

// The gated-tree modules that are loaded by REGISTRATION ITSELF, captured the
// instant registration finishes and before any test runs. Registration builds
// the shared cloud session (verified inert: electron/cloud/cloud-session.js's
// factory is closures only — no I/O, no client, no store read), so a non-empty
// census here is expected. What must be empty is the sync engine and the
// identity surface: nothing under electron/v2/sync/ or electron/identity/ may
// be present, and the off-state must add nothing to this list at all.
const BOOT_CENSUS = gatedModulesInCache();

// The sync tables' row counts the instant registration finishes. NOT asserted
// as zero: migration 043 seeds the `sync_outbox_watermark` singleton row
// (043_sync_outbox.sql:154, `INSERT OR IGNORE`), so zero would be a false
// expectation about a schema, not a fact about the off state. The claim is
// UNCHANGED — the off state may not add, remove or alter a single row.
const MOCK_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

function syncTableCounts() {
  const db = getDb();
  const out = {};
  for (const t of ['sync_outbox', 'sync_outbox_watermark', 'sync_pull_cursor', 'sync_local_receipts', 'sync_pull_quarantine', 'observations']) {
    out[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n || 0);
  }
  return out;
}

// The sync tables' row counts the instant registration finishes, taken here
// because `syncTableCounts` has to be defined first. NOT asserted as zero:
// migration 043 seeds the `sync_outbox_watermark` singleton row
// (043_sync_outbox.sql:154, `INSERT OR IGNORE`), so zero would be a false
// expectation about a schema rather than a fact about the off state. The claim
// is UNCHANGED — the off state may not add, remove or alter a single row.
const BOOT_TABLE_COUNTS = syncTableCounts();

const IDENTITY_CHANNELS = [
  ['DESCRIBE', undefined],
  ['SIGN_IN', { email: 'owner@example.invalid', password: 'hunter2hunter2' }],
  ['SIGN_OUT', undefined],
  ['MEMBERSHIPS', undefined],
  ['ESTABLISH', { orgName: 'Test Org' }],
  ['DEVICES', undefined],
  ['WRITER_SET', { deviceRowId: 'dev-1', on: true }],
  ['WRITER_REFRESH', undefined],
  ['MIGRATE', undefined],
];

// FU-SY-8 — the seven cloud team channels, each with a payload that WOULD be
// valid if the switch were on, so a refusal cannot be mistaken for a validation
// failure.
const TEAM_CLOUD_CHANNELS = [
  ['INVITE_ISSUE', { email: 'teammate@example.invalid', role: 'viewer' }],
  ['INVITE_ACCEPT', { token: 'an-invitation-token-value' }],
  ['INVITE_REVOKE', { invitationId: 'inv-1' }],
  ['DEVICE_ENROLL', { deviceLabel: 'This Mac' }],
  ['DEVICE_SET_WRITER', { deviceRowId: 'dev-1' }],
  ['DEVICE_REVOKE', { deviceRowId: 'dev-1' }],
  ['MEMBER_REVOKE', { userId: 'user-1' }],
];

// EVERY SHAPE THAT IS STILL OFF AFTER THE 1.0.2 DEFAULT FLIP. The absent key
// left this list (it is the DEFAULT-ON fixture now); `null` and `0` joined it,
// because "present but not a boolean" is its own rule and deserves more than
// one witness on each side of truthiness.
const OFF_FIXTURES = [
  ['the key is explicitly FALSE', { aiEnabled: false, inappSyncEnabled: false }],
  ['the key is a TRUTHY NON-BOOLEAN (only a boolean counts)', { inappSyncEnabled: 'true' }],
  ['the key is 1 (only a boolean counts)', { inappSyncEnabled: 1 }],
  ['the key is 0 (only a boolean counts)', { inappSyncEnabled: 0 }],
  ['the key is NULL (only a boolean counts)', { inappSyncEnabled: null }],
];

// The DEFAULT-ON fixture: an install that has never expressed a preference.
// Deliberately the SAME object shape the absent-key OFF fixture used to be, so
// the diff of this file is exactly "this fixture changed sides".
const ABSENT_KEY_FIXTURE = Object.freeze({ aiEnabled: false, observationDrain: true }); // 1.7: the old push is opt-in

// ── The flag reader itself ──────────────────────────────────────────────────

test('the settings key is the one this unit documents', () => {
  assert.equal(INAPP_SYNC_SETTING_KEY, 'inappSyncEnabled');
  assert.equal(INAPP_SYNC_DISABLED_CODE, 'E_INAPP_SYNC_DISABLED');
  assert.equal(typeof INAPP_SYNC_DISABLED_MESSAGE, 'string');
  assert.ok(INAPP_SYNC_DISABLED_MESSAGE.length > 0);
  // The message must not claim a state that isn't true.
  assert.doesNotMatch(INAPP_SYNC_DISABLED_MESSAGE, /synced|up to date|success/i);
});

test('1.0.2: an ABSENT key reads as ON — the owner ruling, pinned against the shipped constant', () => {
  // The pin is against the EXPORTED constant, not against a literal `true`
  // restated here: a hand-written `assert.equal(_inappSyncEnabled(), true)`
  // would keep passing if somebody flipped the constant back and the reader
  // with it. This assertion fails the moment the two disagree, in EITHER
  // direction, which is what makes it the default's real witness.
  assert.equal(typeof ipc.INAPP_SYNC_DEFAULT_ENABLED, 'boolean');
  assert.equal(ipc.INAPP_SYNC_DEFAULT_ENABLED, true, '1.0.2 ships the switch defaulted ON (owner ruling 2026-08-10)');
  _settings = { ...ABSENT_KEY_FIXTURE };
  assert.equal(
    _inappSyncEnabled(),
    ipc.INAPP_SYNC_DEFAULT_ENABLED,
    'an install that never set the key gets the build default, whatever it is',
  );
});

test('ONLY a boolean decides — a broken store is OFF, and an explicit false is OFF', () => {
  for (const [label, fixture] of OFF_FIXTURES) {
    _settings = fixture;
    assert.equal(_inappSyncEnabled(), false, label);
  }
  _settings = null;
  assert.equal(_inappSyncEnabled(), false, 'a null settings object is OFF');
  // THE SHAPE THE DEFAULT FLIP MADE DANGEROUS. A settings object that throws on
  // property access must still be OFF — but "absent" is now ON, so a reader
  // that probed with hasOwnProperty (which does NOT trip a Proxy `get` trap)
  // would see "not present", return the ON default, and hand a broken store the
  // whole feature. The reader reads the property FIRST for exactly this reason.
  _settings = new Proxy({}, { get() { throw new Error('disk read failed'); } });
  assert.equal(_inappSyncEnabled(), false, 'a settings store that throws is OFF');
  assert.throws(
    () => ipc._inappSyncEnabledFrom(_settings),
    /disk read failed/,
    'the pure predicate must propagate the throw — it is the caller\'s catch that makes it OFF',
  );
  _settings = { inappSyncEnabled: true, observationDrain: true };
  assert.equal(_inappSyncEnabled(), true, 'and true is true — the reader is not stuck off');
});

// ── (a) + (b) — the gated channels, on every OFF fixture ────────────────────

for (const [label, fixture] of OFF_FIXTURES) {
  test(`OFF (${label}): v2:sync:runOnce answers the disabled envelope and reaches NO gated module`, async () => {
    _settings = fixture;
    networkAttempts.length = 0;
    const before = syncTableCounts();

    const { value, reached } = await reachedWhile(
      () => registeredHandlers.get(CHANNELS.V2.SYNC_RUN_ONCE)(MOCK_EVENT)
    );

    assert.deepEqual(reached, [], `a gated module was reached: ${JSON.stringify(reached)}`);
    assert.deepEqual(networkAttempts, []);
    assert.deepEqual(syncTableCounts(), before, 'a disabled run must write nothing');

    assert.equal(value.code, INAPP_SYNC_DISABLED_CODE);
    assert.equal(value.error, INAPP_SYNC_DISABLED_MESSAGE);
    assert.equal(value.enabled, false);
    // Never a fake success: no summary shape may be present.
    assert.equal(value.push, undefined);
    assert.equal(value.pull, undefined);
    assert.equal(value.ok, undefined);
  });

  test(`OFF (${label}): v2:sync:status answers honestly — zeroed, typed, and never 'synced'`, async () => {
    _settings = fixture;
    const { value, reached } = await reachedWhile(
      () => registeredHandlers.get(CHANNELS.V2.SYNC_STATUS)(MOCK_EVENT)
    );
    assert.deepEqual(reached, [], `a gated module was reached: ${JSON.stringify(reached)}`);
    assert.equal(value.enabled, false);
    assert.equal(value.error.code, INAPP_SYNC_DISABLED_CODE);
    assert.equal(value.role, null);
    assert.equal(value.lastRun, null);
    assert.deepEqual(value.outbox, { pending: 0, in_flight: 0, acked: 0, dead_letter: 0 });
    assert.equal(value.receipts, 0);
    assert.equal(value.quarantined, 0);
    // FU-SY-9's status-honesty rule: a switched-off engine is not a healthy one.
    assert.doesNotMatch(JSON.stringify(value), /"synced"/);
  });

  test(`OFF (${label}): all NINE identity channels refuse, and reach NO gated module`, async () => {
    _settings = fixture;
    networkAttempts.length = 0;
    for (const [name, payload] of IDENTITY_CHANNELS) {
      const channel = CHANNELS.IDENTITY[name];
      assert.ok(registeredHandlers.has(channel), `${name} must be registered even when disabled`);
      const { value, reached } = await reachedWhile(
        () => registeredHandlers.get(channel)(MOCK_EVENT, payload)
      );
      assert.deepEqual(reached, [], `${name} reached a gated module: ${JSON.stringify(reached)}`);
      assert.equal(value.code, INAPP_SYNC_DISABLED_CODE, `${name} envelope code`);
      assert.equal(value.error, INAPP_SYNC_DISABLED_MESSAGE, `${name} envelope message`);
      assert.notEqual(value.ok, true, `${name} must not report success`);
    }
    assert.deepEqual(networkAttempts, []);
  });

  test(`OFF (${label}): all SEVEN cloud team channels refuse, and reach NO gated module`, async () => {
    _settings = fixture;
    networkAttempts.length = 0;
    for (const [name, payload] of TEAM_CLOUD_CHANNELS) {
      const channel = CHANNELS.TEAM_CLOUD[name];
      assert.ok(registeredHandlers.has(channel), `${name} must be registered even when disabled`);
      const { value, reached } = await reachedWhile(
        () => registeredHandlers.get(channel)(MOCK_EVENT, payload)
      );
      assert.deepEqual(reached, [], `${name} reached a gated module: ${JSON.stringify(reached)}`);
      assert.equal(value.code, INAPP_SYNC_DISABLED_CODE, `${name} envelope code`);
      assert.equal(value.error, INAPP_SYNC_DISABLED_MESSAGE, `${name} envelope message`);
      assert.notEqual(value.ok, true, `${name} must not report success`);
      // Never a half-answer: no invitation, no token, no roster may appear on a
      // refusal, and INVITE_ISSUE in particular must not mint anything.
      assert.equal(value.invitation, undefined, `${name} returned an invitation while disabled`);
      assert.equal(value.devices, undefined, `${name} returned a roster while disabled`);
      assert.ok(
        !JSON.stringify(value).includes('an-invitation-token-value'),
        `${name} echoed the token it was handed`,
      );
    }
    assert.deepEqual(networkAttempts, []);
  });

  test(`OFF (${label}): the team orchestrator refuses to construct`, () => {
    _settings = fixture;
    assert.throws(() => ipc._getTeamOrchestrator(null), (err) => err && err.code === INAPP_SYNC_DISABLED_CODE);
  });

  // REMOVED 2026-08-31 (IPC reaping): the `v2:outbox:deadLetters` sync-off
  // gating case. The channel itself was deleted (census-verified zero renderer
  // callers), so there is no longer an ungated read path to guard here. Every
  // other OFF-state case in this loop is unchanged.

  test(`OFF (${label}): the sync driver refuses to construct`, () => {
    _settings = fixture;
    assert.equal(_getSyncDriver(null), null);
  });
}

// ── THE WHOLE-PROCESS CENSUS (verification round, adversarial 1-B) ──────────

test('BOOT: registration loads NOTHING under electron/v2/sync/ or electron/identity/', () => {
  const engineOrIdentity = BOOT_CENSUS.filter((rel) =>
    rel.startsWith(path.join('electron', 'v2', 'sync') + path.sep)
    || rel.startsWith(path.join('electron', 'identity') + path.sep)
    || rel.startsWith(path.join('electron', 'v2', 'team') + path.sep));
  assert.deepEqual(
    engineOrIdentity,
    [],
    `registering the handlers loaded the sync engine, the identity surface or the cloud team: ${JSON.stringify(engineOrIdentity)}`,
  );
  // What IS loaded at registration is the cloud-session authority, and only it.
  // Its construction is verified inert (closures; no client, no I/O, no store
  // read), and the throwing `fetch`/`createClient` poison above is what enforces
  // that it stays inert — a boot that reached the wire would have thrown here,
  // not in a test.
  for (const rel of BOOT_CENSUS) {
    assert.ok(
      rel.startsWith(path.join('electron', 'cloud') + path.sep),
      `unexpected gated module loaded at registration: ${rel}`,
    );
  }
  assert.deepEqual(networkAttempts, [], 'registration must not touch the network');
});

test('OFF: after every off-state fixture, the process has loaded NOTHING new', () => {
  // The decisive claim, and the one the hoisted watch alone could not make: not
  // "no gated module was required during that call" but "this process, having
  // driven every gated channel on every off fixture, holds exactly the modules
  // registration alone loaded". Placed here deliberately — it must run after
  // the OFF loop above and BEFORE the ON tests below, which legitimately load
  // the engine.
  assert.deepEqual(
    gatedModulesInCache(),
    BOOT_CENSUS,
    'an off-state code path loaded a gated module',
  );
  assert.deepEqual(networkAttempts, [], 'no off-state path may reach the network');
  // And nothing was written through what WAS loaded — the cloud-session module
  // is in the process; the claim is that driving the off state never made it do
  // anything. Compared against the boot snapshot, not against zero, so the
  // seeded watermark singleton cannot be mistaken for an off-state write.
  assert.deepEqual(
    syncTableCounts(),
    BOOT_TABLE_COUNTS,
    'an off-state code path wrote to a sync table',
  );
});

test('OFF: the GW-2 entitlement probe is INSIDE the gated tree and was never reached', () => {
  // GW-2 added a THIRD network call to the sync cycle: the driver now asks
  // `public.sync_identity_status` whether this device is still entitled to sync,
  // because a revoked member's pull succeeds with `[]` and used to read as
  // "SYNCED · 0 received". A switched-off device must not make that call either
  // — an identity probe is a request to a cloud, and it would tell that cloud
  // this install exists.
  //
  // Named explicitly rather than left to the directory prefix: the prefix would
  // keep passing if the probe were moved to a module outside the gated trees,
  // which is exactly the refactor this assertion exists to catch.
  const probe = path.join('electron', 'v2', 'sync', 'live-callers.js');
  assert.ok(
    GATED_TREES.some((dir) => probe.startsWith(dir)),
    'the module that performs the identity-status call must live inside a gated tree',
  );
  const src = fs.readFileSync(path.join(ROOT, probe), 'utf8');
  assert.match(src, /sync_identity_status/, 'this test is bound to the wrong module');
  assert.ok(!BOOT_CENSUS.includes(probe), 'registration must not load the probe');
  assert.ok(!gatedModulesInCache().includes(probe), 'an off-state code path loaded the identity probe');
  assert.deepEqual(networkAttempts, [], 'no off-state path may reach the network');
});

// ── (c) — the after-scrape seam ─────────────────────────────────────────────

test('OFF: the after-scrape seam does not touch the sync gate', async () => {
  _settings = { aiEnabled: false, inappSyncEnabled: false };
  const before = _syncRunGate.stats();
  const { reached } = await reachedWhile(async () => _triggerSyncAfterScrapeCompletion());
  assert.deepEqual(reached, [], `the cadence reached a gated module: ${JSON.stringify(reached)}`);
  assert.deepEqual(_syncRunGate.stats(), before, 'no trigger, no run, no coalesce');
  assert.equal(_syncRunGate.isRunning(), false);
  assert.equal(_syncRunGate.isPending(), false);
});

test('OFF: `syncAutoAfterScrape` is never even READ — the default-ON key is unreachable', async () => {
  // The trap: `syncAutoAfterScrape` is absent on a fresh install and its own
  // idiom reads absent as ON. If the cadence consulted it before the master
  // switch, every scrape completion on a machine that never enabled sync would
  // fire a cycle. This settings object detonates if that property is touched.
  let touched = 0;
  _settings = new Proxy({ aiEnabled: false, inappSyncEnabled: false }, {
    get(target, prop, recv) {
      if (prop === 'syncAutoAfterScrape') {
        touched += 1;
        throw new Error('FU-SY-6: syncAutoAfterScrape was read while the master switch was off');
      }
      return Reflect.get(target, prop, recv);
    },
  });
  const before = _syncRunGate.stats();
  assert.doesNotThrow(() => _triggerSyncAfterScrapeCompletion());
  assert.equal(touched, 0, 'the master switch must short-circuit BEFORE the cadence key');
  assert.deepEqual(_syncRunGate.stats(), before);
});

test('every production caller is a scrape-completion seam, and they are ALL the gated one', () => {
  // WHAT THIS CENSUS IS FOR: `_triggerSyncAfterScrapeCompletion` owns the whole
  // off-state gate for the cadence, so this file's OFF proofs only cover the
  // product if EVERY production path goes through that one function. The census
  // therefore counts call sites and pins where they live.
  //
  // P1b widened the seam set from one to three: SCRAPE.RUN_ALL's finally,
  // SCRAPE.REFRESH's finally, and — the point of that unit — main.js's
  // scheduled daily-sweep completion, which is the only path the collector Mac
  // ever takes. The earlier version of this test asserted "exactly one call
  // site, and main.js must not carry it"; that was a SCOPE FENCE for the
  // earlier unit, not a safety property, and it is superseded. The safety
  // property is unchanged and still asserted: nobody calls `_syncRunGate` or
  // `_performSyncRunOnce` from a scrape path directly, so the gate cannot be
  // bypassed.
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const calls = (src.match(/^\s*_triggerSyncAfterScrapeCompletion\(\);/gm) || []).length;
  assert.equal(calls, 2, 'exactly two in-file production call sites: RUN_ALL and REFRESH');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const mainCalls = (mainSrc.match(/^\s*_triggerSyncAfterScrapeCompletion\(\);/gm) || []).length;
  assert.equal(mainCalls, 1, 'exactly one production call site in main.js: the scheduled sweep');

  // The bypass check: main.js may reach the cadence ONLY through the gated
  // trigger — never the raw gate or the cycle body.
  assert.doesNotMatch(mainSrc, /_syncRunGate|_performSyncRunOnce/,
    'main.js must reach the cadence only through the gated trigger');
});

// ── 1.0.2 DEFAULT-ON — the absent key, driven through the real handlers ─────
//
// Placed AFTER the whole-process census above, which must observe only the off
// state, and before the explicitly-true block below. Everything here is the
// MIRROR of the off-state loop: the same handlers, the same fixture object the
// absent-key OFF fixture used to be, and the opposite outcome.

test('DEFAULT-ON: with the key ABSENT the sync driver CONSTRUCTS and the engine tree is reached', async () => {
  _settings = { ...ABSENT_KEY_FIXTURE };
  const { value, reached } = await reachedWhile(async () => _getSyncDriver(null));
  assert.ok(value, 'an install that never set the key must get a driver in 1.0.2');
  assert.ok(
    reached.some((f) => f.includes(path.join('electron', 'v2', 'sync'))),
    `expected the sync tree to be reached on the default, got ${JSON.stringify(reached)}`,
  );
});

test('DEFAULT-ON: with the key ABSENT the identity channels ANSWER instead of refusing', async () => {
  _settings = { ...ABSENT_KEY_FIXTURE };
  // DESCRIBE is the channel the Account surface calls on entry, and it is the
  // one whose refusal used to render "In-app sync is turned off". A default
  // that did not reach this channel would be a default nobody could see.
  const value = await registeredHandlers.get(CHANNELS.IDENTITY.DESCRIBE)(MOCK_EVENT);
  assert.notEqual(value.code, INAPP_SYNC_DISABLED_CODE, 'the default must not answer the disabled envelope');
  assert.notEqual(value.error, INAPP_SYNC_DISABLED_MESSAGE);
});

test('DEFAULT-ON is not a sync: a fresh install with no cloud session still exchanges NOTHING', async () => {
  // THE CLAIM THE DEFAULT FLIP RESTS ON. Enabling the surface is not enabling
  // an exchange — the session gate is what keeps a fresh install inert, and it
  // is a different gate from the one that was flipped. A machine that has
  // never signed in skips BOTH halves, by name, and writes nothing.
  _settings = { ...ABSENT_KEY_FIXTURE };
  networkAttempts.length = 0;
  const before = syncTableCounts();

  const summary = await registeredHandlers.get(CHANNELS.V2.SYNC_RUN_ONCE)(MOCK_EVENT);

  assert.equal(summary.code, undefined, 'the switch is on — this is not a disabled refusal');
  assert.equal(summary.push.outcome, 'skipped');
  assert.equal(summary.pull.outcome, 'skipped');
  const skipped = [summary.push.skipped, summary.pull.skipped];
  for (const code of skipped) {
    assert.ok(
      code === 'E_SYNC_NO_SESSION' || code === 'E_SYNC_CONFIG_REFUSED',
      `a signed-out fresh install must skip for a NAMED reason, got ${code}`,
    );
  }
  assert.deepEqual(syncTableCounts(), before, 'a session-less cycle must write nothing');

  // THE WIRE, AND NOW ALSO THE CLIENT MINT. Since GW-2 the entitlement probe
  // runs before either half, and a device with no resolved org/install identity
  // short-circuits to identity_unresolved without minting a Supabase client —
  // so a session-less cycle now records ZERO attempts of any kind, client mint
  // included. The old precondition (`networkAttempts.length > 0`, the client
  // mint as the on-state witness) is impossible by design after that ordering
  // change. On-ness is witnessed instead by the non-disabled envelope asserted
  // above (`summary.code === undefined` — the OFF state answers the disabled
  // envelope) and by the two DEFAULT-ON tests preceding this one.
  assert.deepEqual(
    networkAttempts, [],
    'a session-less cycle must attempt nothing — no wire request, and since GW-2 not even a client mint',
  );
});

test('THE KILL SWITCH SURVIVED THE DEFAULT: absent → ON, then explicit false → OFF, in one process', async () => {
  // The whole point of keeping the key a real boolean rather than deleting it.
  // Driven back to back so no ordering, memoization or cache can hide a switch
  // that only works on a cold start.
  _settings = { ...ABSENT_KEY_FIXTURE };
  assert.ok(_getSyncDriver(null), 'precondition: the default opens the gate');

  _settings = { ...ABSENT_KEY_FIXTURE, inappSyncEnabled: false };
  assert.equal(_getSyncDriver(null), null, 'an explicit false must close it again');

  const runOnce = await registeredHandlers.get(CHANNELS.V2.SYNC_RUN_ONCE)(MOCK_EVENT);
  assert.equal(runOnce.code, INAPP_SYNC_DISABLED_CODE);
  assert.equal(runOnce.enabled, false);
  const status = registeredHandlers.get(CHANNELS.V2.SYNC_STATUS)(MOCK_EVENT);
  assert.equal(status.enabled, false);
  const describe = await registeredHandlers.get(CHANNELS.IDENTITY.DESCRIBE)(MOCK_EVENT);
  assert.equal(describe.code, INAPP_SYNC_DISABLED_CODE);
  const team = await registeredHandlers.get(CHANNELS.TEAM_CLOUD.INVITE_ISSUE)(
    MOCK_EVENT, { email: 'teammate@example.invalid', role: 'viewer' },
  );
  assert.equal(team.code, INAPP_SYNC_DISABLED_CODE);
  assert.equal(team.invitation, undefined);
});

// ── (d) — the flag is the gate, not dead code ───────────────────────────────

test('ON (test-only): with the key explicitly true the driver CONSTRUCTS', () => {
  _settings = { aiEnabled: false, inappSyncEnabled: true, observationDrain: true };
  const driver = _getSyncDriver(null);
  assert.ok(driver, 'the driver must construct once the switch is on');
  assert.equal(typeof driver.runOnce, 'function');
  assert.equal(typeof driver.getStatus, 'function');
  // And the disabled short-circuits are genuinely gone: a real status comes back.
  const status = registeredHandlers.get(CHANNELS.V2.SYNC_STATUS)(MOCK_EVENT);
  assert.notEqual(status.enabled, false);
  assert.equal(status.error, null);
});

test('ON (test-only): the gated modules ARE reached once the switch is on', async () => {
  // The mirror image of (a). If nothing were wired, (a) would pass for the
  // wrong reason — this is what rules that out.
  _settings = { aiEnabled: false, inappSyncEnabled: true, observationDrain: true };
  const { reached } = await reachedWhile(async () => _getSyncDriver(null));
  assert.ok(reached.some((f) => f.includes(path.join('electron', 'v2', 'sync'))),
    `expected the sync tree to be reached, got ${JSON.stringify(reached)}`);
  // GW-2's mirror image, measured against the WHOLE-PROCESS census rather than
  // this one call's watch: `_getSyncDriver` memoizes, so a second construction
  // legitimately re-requires nothing. What must be true is that turning the
  // switch on has put the identity-status caller into this process — otherwise
  // the off-state assertion above would be passing because the probe does not
  // exist rather than because it is gated.
  assert.ok(
    gatedModulesInCache().includes(path.join('electron', 'v2', 'sync', 'live-callers.js')),
    'the identity-status caller must be loaded once the switch is on',
  );
});

test('OFF: a disabled run leaves NO spendable green proof for identity:migrate', async () => {
  // `identity:migrate` deletes the legacy pairing secret permanently, and the
  // only evidence it accepts is the outcome THIS process recorded for the last
  // runOnce attempt. A disabled run must therefore INVALIDATE that record, not
  // merely decline to add to it — otherwise a green cycle recorded before the
  // switch was turned off would still be sitting there, spendable.
  _settings = { aiEnabled: false, inappSyncEnabled: true, observationDrain: true };
  await registeredHandlers.get(CHANNELS.V2.SYNC_RUN_ONCE)(MOCK_EVENT);
  assert.notEqual(ipc._lastSyncOutcomeForTests(), null, 'precondition: an enabled run records something');

  _settings = { aiEnabled: false, inappSyncEnabled: false };
  await registeredHandlers.get(CHANNELS.V2.SYNC_RUN_ONCE)(MOCK_EVENT);
  assert.equal(ipc._lastSyncOutcomeForTests(), null, 'the disabled run must invalidate the record');
});

test('ON (test-only): the cloud team tree IS reached once the switch is on', async () => {
  // The mirror image of the seven refusals above. Without this, those tests
  // would pass just as well if the team surface had never been wired at all.
  _settings = { aiEnabled: false, inappSyncEnabled: true, observationDrain: true };
  ipc._resetTeamOrchestratorForTests();
  const { value, reached } = await reachedWhile(async () => ipc._getTeamOrchestrator(null));
  assert.ok(value, 'the orchestrator must construct once the switch is on');
  assert.equal(typeof value.issueInvitation, 'function');
  assert.ok(reached.some((f) => f.includes(path.join('electron', 'v2', 'team'))),
    `expected the cloud team tree to be reached, got ${JSON.stringify(reached)}`);
  ipc._resetTeamOrchestratorForTests();
});

test('ON→OFF: flipping the key back off re-closes the gate within the same process', () => {
  _settings = { inappSyncEnabled: true, observationDrain: true };
  assert.ok(_getSyncDriver(null), 'precondition: open');
  _settings = { inappSyncEnabled: false };
  assert.equal(_getSyncDriver(null), null, 'the memoized driver must not outlive the switch');
  const status = registeredHandlers.get(CHANNELS.V2.SYNC_STATUS)(MOCK_EVENT);
  assert.equal(status.enabled, false);
});
