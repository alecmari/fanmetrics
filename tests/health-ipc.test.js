'use strict';

// health-ipc.test.js
//
// B3 triple-pin tests for the Health IPC channels:
//   1  Contract channel strings match expected values (ipc-contract.js)
//   2  Preload C table mirrors contract exactly (preload.js source text)
//   3  window.api surface matches declared channel strings (preload.js source text)
//   4  Validator unit tests (validate.js)
//   5  Handler-level test: v2:health:load returns contract shape (temp DB)
//   6  Handler-level test: health:check:run returns probe result shape
//   7  Handler-level test: v2:health:ackEvents validates bad payload
//   8  Handler-level test: v2:health:ackAll sums changed correctly
//   9  Handler-level test: v2:fixes:deleteReleases validates bad payload
//  10  Handler-level test: v2:fixes:deletePitchRows validates bad payload
//  11  Handler-level test: v2:fixes:reassignPitchRows validates bad payload

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'health-ipc-'));

// ---------------------------------------------------------------------------
// Stubs — must run before any require of a stubbed module
// ---------------------------------------------------------------------------

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

// electron-log
stubCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

// electron: provide the minimal shape ipc-handlers.js needs at module scope
const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on:     () => {},
  removeAllListeners: () => {},
};

stubCache('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: {
    getPath: () => TEST_BASE,
    getVersion: () => '0.0.0-test',
    isPackaged: false,
  },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    invoke: () => Promise.resolve(),
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  },
});

// Stub heavy deps so ipc-handlers.js loads clean without scraper / usage deps
stubCache('../electron/store', {
  loadSettings: () => ({ aiEnabled: false }),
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

// Stub secret-store so createSecretStore() returns a minimal no-op store
stubCache('../electron/store/secret-store', {
  createSecretStore: () => ({
    getNamespace: () => ({}),
    getEntry:     () => null,
    listKeys:     () => [],
  }),
});

// Stub connections ipc-handlers so listAllStatuses returns empty array
stubCache(
  path.resolve(__dirname, '../electron/connections/ipc-handlers'),
  {
    registerConnectionsHandlers: () => {},
    listAllStatuses: () => [],
  }
);

// Stub scrape-gate withAccountQuiesced (just calls fn directly in tests)
stubCache(
  path.resolve(__dirname, '../electron/scrape-gate'),
  { withAccountQuiesced: async (_, fn) => fn() }
);

// ---------------------------------------------------------------------------
// Bootstrap DB + register handlers
// ---------------------------------------------------------------------------

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'health-ipc-test.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { _registerV2Handlers } = require('../electron/ipc-handlers');
_registerV2Handlers();

const MOCK_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// 1  CONTRACT: channel string values
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: v2:health:ackAll had zero renderer callers and was removed from contract+preload+handlers.
test('CHANNELS.V2.HEALTH_ACK_ALL is retired', () => {
  assert.strictEqual(CHANNELS.V2.HEALTH_ACK_ALL, undefined);
});

test('CHANNELS.V2.HEALTH_LOAD equals v2:health:load', () => {
  assert.strictEqual(CHANNELS.V2.HEALTH_LOAD, 'v2:health:load');
});

test('CHANNELS.V2.FIXES_DELETE_RELEASES equals v2:fixes:deleteReleases', () => {
  assert.strictEqual(CHANNELS.V2.FIXES_DELETE_RELEASES, 'v2:fixes:deleteReleases');
});

test('CHANNELS.V2.FIXES_DELETE_PITCH_ROWS equals v2:fixes:deletePitchRows', () => {
  assert.strictEqual(CHANNELS.V2.FIXES_DELETE_PITCH_ROWS, 'v2:fixes:deletePitchRows');
});

test('CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS equals v2:fixes:reassignPitchRows', () => {
  assert.strictEqual(CHANNELS.V2.FIXES_REASSIGN_PITCH_ROWS, 'v2:fixes:reassignPitchRows');
});

// ---------------------------------------------------------------------------
// 2  PRELOAD: C table mirrors contract (source-text pin)
// ---------------------------------------------------------------------------

const preloadSrc = fs.readFileSync(
  path.resolve(__dirname, '../electron/preload.js'), 'utf8'
);

test('preload C table contains HEALTH_LOAD channel string', () => {
  assert.ok(preloadSrc.includes("HEALTH_LOAD:            'v2:health:load'"),
    'preload missing HEALTH_LOAD entry');
});

test('preload C table contains FIXES_DELETE_RELEASES channel string', () => {
  assert.ok(preloadSrc.includes("FIXES_DELETE_RELEASES:      'v2:fixes:deleteReleases'"),
    'preload missing FIXES_DELETE_RELEASES entry');
});

test('preload C table contains FIXES_DELETE_PITCH_ROWS channel string', () => {
  assert.ok(preloadSrc.includes("FIXES_DELETE_PITCH_ROWS:    'v2:fixes:deletePitchRows'"),
    'preload missing FIXES_DELETE_PITCH_ROWS entry');
});

test('preload C table contains FIXES_REASSIGN_PITCH_ROWS channel string', () => {
  assert.ok(preloadSrc.includes("FIXES_REASSIGN_PITCH_ROWS:  'v2:fixes:reassignPitchRows'"),
    'preload missing FIXES_REASSIGN_PITCH_ROWS entry');
});

// ---------------------------------------------------------------------------
// 3  PRELOAD: window.api surface declared
// ---------------------------------------------------------------------------

test('preload exposes window.api.v2.health.load', () => {
  assert.ok(preloadSrc.includes('health:'),
    'preload missing v2.health namespace');
  assert.ok(preloadSrc.includes("ipcRenderer.invoke(C.V2.HEALTH_LOAD"),
    'preload v2.health.load does not invoke correct channel');
});

test('preload exposes window.api.v2.fixes.deleteReleases', () => {
  assert.ok(preloadSrc.includes("ipcRenderer.invoke(C.V2.FIXES_DELETE_RELEASES"),
    'preload v2.fixes.deleteReleases does not invoke correct channel');
});

test('preload exposes window.api.v2.fixes.deletePitchRows', () => {
  assert.ok(preloadSrc.includes("ipcRenderer.invoke(C.V2.FIXES_DELETE_PITCH_ROWS"),
    'preload v2.fixes.deletePitchRows does not invoke correct channel');
});

test('preload exposes window.api.v2.fixes.reassignPitchRows', () => {
  assert.ok(preloadSrc.includes("ipcRenderer.invoke(C.V2.FIXES_REASSIGN_PITCH_ROWS"),
    'preload v2.fixes.reassignPitchRows does not invoke correct channel');
});

// ---------------------------------------------------------------------------
// 4  VALIDATORS
// ---------------------------------------------------------------------------

const {
  validateHealthLoadOpts,
  validateHealthAckEventsPayload,
  validateHealthAckAllOpts,
  validateDeleteReleasesPayload,
  validateDeletePitchRowsPayload,
  validateReassignPitchRowsPayload,
} = require('../electron/shared/validate');

// validateHealthLoadOpts
test('validateHealthLoadOpts: null returns {}', () => {
  assert.deepEqual(validateHealthLoadOpts(null), {});
});

test('validateHealthLoadOpts: valid filter passes', () => {
  const out = validateHealthLoadOpts({ filter: 'failures' });
  assert.strictEqual(out.filter, 'failures');
});

test('validateHealthLoadOpts: invalid filter throws', () => {
  assert.throws(() => validateHealthLoadOpts({ filter: 'bad' }), /health filter must be/);
});

test('validateHealthLoadOpts: valid limit passes', () => {
  const out = validateHealthLoadOpts({ limit: 50 });
  assert.strictEqual(out.limit, 50);
});

test('validateHealthLoadOpts: limit out of range throws', () => {
  assert.throws(() => validateHealthLoadOpts({ limit: 0 }), /health limit/);
  assert.throws(() => validateHealthLoadOpts({ limit: 501 }), /health limit/);
});

test('validateHealthLoadOpts: valid accountId passes', () => {
  const id = 'aaaaaaaa-0000-0000-0000-000000000001';
  const out = validateHealthLoadOpts({ accountId: id });
  assert.strictEqual(out.accountId, id);
});

test('validateHealthLoadOpts: invalid accountId throws', () => {
  assert.throws(() => validateHealthLoadOpts({ accountId: 'bad' }), /Invalid account ID/);
});

// validateHealthAckEventsPayload
test('validateHealthAckEventsPayload: valid ids array passes', () => {
  const out = validateHealthAckEventsPayload({ ids: ['he_abc', 'he_def'] });
  assert.deepEqual(out.ids, ['he_abc', 'he_def']);
});

test('validateHealthAckEventsPayload: empty ids throws', () => {
  assert.throws(() => validateHealthAckEventsPayload({ ids: [] }), /non-empty/);
});

test('validateHealthAckEventsPayload: exceeding cap throws', () => {
  const ids = Array.from({ length: 201 }, (_, i) => `he_${i}`);
  assert.throws(() => validateHealthAckEventsPayload({ ids }), /at most 200/);
});

test('validateHealthAckEventsPayload: non-array ids throws', () => {
  assert.throws(() => validateHealthAckEventsPayload({ ids: 'bad' }), /non-empty/);
});

// validateHealthAckAllOpts
test('validateHealthAckAllOpts: null returns {}', () => {
  assert.deepEqual(validateHealthAckAllOpts(null), {});
});

test('validateHealthAckAllOpts: valid ISO before passes', () => {
  const out = validateHealthAckAllOpts({ before: '2026-01-01T00:00:00.000Z' });
  assert.strictEqual(out.before, '2026-01-01T00:00:00.000Z');
});

test('validateHealthAckAllOpts: invalid before throws', () => {
  assert.throws(() => validateHealthAckAllOpts({ before: 'not-a-date' }), /ISO timestamp/);
});

// HLTH-02: accountId is an additive, optional scope for "Dismiss all".
test('validateHealthAckAllOpts: valid accountId passes', () => {
  const id = 'aaaaaaaa-0000-0000-0000-000000000001';
  const out = validateHealthAckAllOpts({ accountId: id });
  assert.strictEqual(out.accountId, id);
});

test('validateHealthAckAllOpts: invalid accountId throws', () => {
  assert.throws(() => validateHealthAckAllOpts({ accountId: 'bad' }), /Invalid account ID/);
});

test('validateHealthAckAllOpts: accountId omitted keeps {} (backward compat)', () => {
  assert.deepEqual(validateHealthAckAllOpts({ before: undefined }), {});
});

// validateDeleteReleasesPayload
test('validateDeleteReleasesPayload: valid payload passes', () => {
  const out = validateDeleteReleasesPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    releaseIds: ['rel_abc', 'rel_def'],
  });
  assert.strictEqual(out.accountId, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.deepEqual(out.releaseIds, ['rel_abc', 'rel_def']);
});

test('validateDeleteReleasesPayload: empty releaseIds throws', () => {
  assert.throws(() => validateDeleteReleasesPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    releaseIds: [],
  }), /non-empty/);
});

test('validateDeleteReleasesPayload: exceeds cap throws', () => {
  const ids = Array.from({ length: 101 }, (_, i) => `rel_${i}`);
  assert.throws(() => validateDeleteReleasesPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    releaseIds: ids,
  }), /at most 100/);
});

test('validateDeleteReleasesPayload: bad accountId throws', () => {
  assert.throws(() => validateDeleteReleasesPayload({
    accountId: 'not-a-uuid',
    releaseIds: ['rel_abc'],
  }), /Invalid account ID/);
});

// validateDeletePitchRowsPayload
test('validateDeletePitchRowsPayload: valid payload passes', () => {
  const out = validateDeletePitchRowsPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    pitchIds: [1, 2, 3],
  });
  assert.deepEqual(out.pitchIds, [1, 2, 3]);
});

test('validateDeletePitchRowsPayload: string numeric ids coerced', () => {
  const out = validateDeletePitchRowsPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    pitchIds: ['5', '10'],
  });
  assert.deepEqual(out.pitchIds, [5, 10]);
});

test('validateDeletePitchRowsPayload: non-positive pitch id throws', () => {
  assert.throws(() => validateDeletePitchRowsPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    pitchIds: [0],
  }), /positive integer/);
});

test('validateDeletePitchRowsPayload: exceeds cap throws', () => {
  const ids = Array.from({ length: 101 }, (_, i) => i + 1);
  assert.throws(() => validateDeletePitchRowsPayload({
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    pitchIds: ids,
  }), /at most 100/);
});

// validateReassignPitchRowsPayload
test('validateReassignPitchRowsPayload: valid payload passes', () => {
  const out = validateReassignPitchRowsPayload({
    fromAccountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    toAccountId:   'bbbbbbbb-0000-0000-0000-000000000002',
    pitchIds: [7, 8],
  });
  assert.strictEqual(out.fromAccountId, 'aaaaaaaa-0000-0000-0000-000000000001');
  assert.strictEqual(out.toAccountId,   'bbbbbbbb-0000-0000-0000-000000000002');
  assert.deepEqual(out.pitchIds, [7, 8]);
});

test('validateReassignPitchRowsPayload: bad fromAccountId throws', () => {
  assert.throws(() => validateReassignPitchRowsPayload({
    fromAccountId: 'bad',
    toAccountId:   'aaaaaaaa-0000-0000-0000-000000000001',
    pitchIds: [1],
  }), /Invalid account ID/);
});

// ---------------------------------------------------------------------------
// 5  HANDLER: v2:health:load returns HealthVM shape
// ---------------------------------------------------------------------------

test('v2:health:load handler is registered', () => {
  assert.ok(registeredHandlers.has('v2:health:load'), 'v2:health:load not registered');
});

test('v2:health:load handler returns HealthVM shape', () => {
  const handler = registeredHandlers.get('v2:health:load');
  assert.ok(typeof handler === 'function');
  const result = handler(MOCK_EVENT, null);
  // Top-level contract keys
  assert.ok(Array.isArray(result.attention),    'attention must be an array');
  assert.ok(Array.isArray(result.timeline),     'timeline must be an array');
  assert.ok(result.counts && typeof result.counts === 'object', 'counts must be an object');
  assert.ok(typeof result.counts.attention   === 'number', 'counts.attention must be number');
  assert.ok(typeof result.counts.failed24h   === 'number', 'counts.failed24h must be number');
  assert.ok(typeof result.counts.imports7d   === 'number', 'counts.imports7d must be number');
  assert.ok(typeof result.counts.system7d    === 'number', 'counts.system7d must be number');
  // sessions is either null or an object with checkedAt + platforms
  assert.ok(result.sessions === null || typeof result.sessions === 'object',
    'sessions must be null or object');
  // connections is either null or an object with total/ok/worst
  assert.ok(result.connections === null || typeof result.connections === 'object',
    'connections must be null or object');
  // lastCollection is null when DB is empty
  assert.ok(result.lastCollection === null || typeof result.lastCollection === 'object',
    'lastCollection must be null or object');
});

test('v2:health:load handler rejects bad filter', () => {
  const handler = registeredHandlers.get('v2:health:load');
  const result = handler(MOCK_EVENT, { filter: 'unknown-filter' });
  assert.ok(result.error && typeof result.error === 'string', 'bad filter should return error');
});

test('v2:health:load handler returns sessions shape when runSessionProbes succeeds', () => {
  // sessions will be an object (even if probes all fail — they return probes, not throw)
  const handler = registeredHandlers.get('v2:health:load');
  const result = handler(MOCK_EVENT, null);
  // In the test env userData has no session dirs so probes run but return fail probes.
  // The important thing is sessions is an object (not null — probes ran).
  if (result.sessions !== null) {
    assert.ok(typeof result.sessions.checkedAt === 'string', 'sessions.checkedAt must be a string');
    assert.ok(Array.isArray(result.sessions.platforms),       'sessions.platforms must be an array');
    for (const p of result.sessions.platforms) {
      assert.ok(typeof p.platform === 'string', 'platform.platform must be string');
      assert.ok(typeof p.ok === 'boolean',       'platform.ok must be boolean');
    }
  }
  // connections stub returns [] so total/ok are both 0
  if (result.connections !== null) {
    assert.ok(typeof result.connections.total === 'number', 'connections.total must be number');
    assert.ok(typeof result.connections.ok    === 'number', 'connections.ok must be number');
  }
});

// ---------------------------------------------------------------------------
// 6  HANDLER: health:check:run returns probe result shape
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 7  HANDLER: v2:health:ackEvents validates bad payload
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 8  HANDLER: v2:health:ackAll sums changed correctly
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: v2:health:ackAll had zero renderer callers and was removed from contract+preload+handlers.
test('v2:health:ackAll handler is no longer registered', () => {
  assert.ok(!registeredHandlers.has('v2:health:ackAll'));
  assert.ok(!preloadSrc.includes('v2:health:ackAll'), 'preload no longer mirrors the channel');
});

// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: retargeted from the removed handler to the write
// model it wrapped — the account-scoping rule still lives there.
test('acknowledgeAllHealthEvents({ accountId }) scopes dismiss-all to one artist (HLTH-02)', () => {
  const { recordHealthEvent, loadRecentHealthEvents } = require('../electron/v2/write-models/health-events');
  const { upsertAccount } = require('../electron/v2/write-models/accounts');

  const ACCOUNT_A = 'aaaaaaaa-1111-1111-1111-111111111111';
  const ACCOUNT_B = 'bbbbbbbb-2222-2222-2222-222222222222';
  upsertAccount({ id: ACCOUNT_A, name: 'Artist A' });
  upsertAccount({ id: ACCOUNT_B, name: 'Artist B' });

  const evtA = recordHealthEvent({
    source: 'sessions', errorCode: 'E_STORAGE_SAVE_FAILED', accountId: ACCOUNT_A, message: 'A failure',
  });
  const evtB = recordHealthEvent({
    source: 'sessions', errorCode: 'E_STORAGE_SAVE_FAILED', accountId: ACCOUNT_B, message: 'B failure',
  });
  assert.equal(evtA.ok, true);
  assert.equal(evtB.ok, true);

  const { acknowledgeAllHealthEvents } = require('../electron/v2/write-models/health-events');
  const result = acknowledgeAllHealthEvents({ before: null, accountId: ACCOUNT_A });
  assert.ok(result && !result.error, `ackAll should not error: ${result && result.error}`);
  assert.equal(result.changed, 1, 'only account A\'s event should be acknowledged');

  const rows = loadRecentHealthEvents({ includeAcknowledged: true });
  const rowA = rows.find((r) => r.id === evtA.id);
  const rowB = rows.find((r) => r.id === evtB.id);
  assert.ok(rowA && rowA.acknowledgedAt, 'account A event should now be acknowledged');
  assert.equal(rowB && rowB.acknowledgedAt, null, 'account B event must remain unacknowledged — cross-account isolation');
});

// ---------------------------------------------------------------------------
// 9–11  HANDLER: data-fix handlers validate bad payloads
// ---------------------------------------------------------------------------

test('v2:fixes:deleteReleases handler is registered', () => {
  assert.ok(registeredHandlers.has('v2:fixes:deleteReleases'), 'v2:fixes:deleteReleases not registered');
});

test('v2:fixes:deleteReleases handler returns error for invalid accountId', async () => {
  const handler = registeredHandlers.get('v2:fixes:deleteReleases');
  const result = await handler(MOCK_EVENT, { accountId: 'bad-id', releaseIds: ['r1'] });
  assert.ok(result.error && typeof result.error === 'string', 'bad accountId should return error');
});

test('v2:fixes:deleteReleases handler returns error for empty releaseIds', async () => {
  const handler = registeredHandlers.get('v2:fixes:deleteReleases');
  const result = await handler(MOCK_EVENT, {
    accountId: 'aaaaaaaa-0000-0000-0000-000000000001',
    releaseIds: [],
  });
  assert.ok(result.error, 'empty releaseIds should return error');
});

test('v2:fixes:deletePitchRows handler is registered', () => {
  assert.ok(registeredHandlers.has('v2:fixes:deletePitchRows'), 'v2:fixes:deletePitchRows not registered');
});

test('v2:fixes:deletePitchRows handler returns error for invalid accountId', async () => {
  const handler = registeredHandlers.get('v2:fixes:deletePitchRows');
  const result = await handler(MOCK_EVENT, { accountId: 'bad', pitchIds: [1] });
  assert.ok(result.error, 'bad accountId should return error');
});

test('v2:fixes:reassignPitchRows handler is registered', () => {
  assert.ok(registeredHandlers.has('v2:fixes:reassignPitchRows'), 'v2:fixes:reassignPitchRows not registered');
});

test('v2:fixes:reassignPitchRows handler returns error for invalid fromAccountId', async () => {
  const handler = registeredHandlers.get('v2:fixes:reassignPitchRows');
  const result = await handler(MOCK_EVENT, {
    fromAccountId: 'bad',
    toAccountId:   'aaaaaaaa-0000-0000-0000-000000000001',
    pitchIds: [1],
  });
  assert.ok(result.error, 'bad fromAccountId should return error');
});


// health:check:run KEPT at the 2026-08-31 reaping (deliberate deferral, see the
// contract note); its five tests are restored below verbatim.
// REMOVED 2026-08-31 (IPC reaping): the seven tests that pinned
// `v2:health:ackEvents` — census-verified zero renderer callers, no deferral
// note, deleted with its handler and preload mirror. The surviving health
// surface (v2:health:load, v2:health:ackAll) is still fully covered above.

test('CHANNELS.HEALTH.CHECK_RUN equals health:check:run', () => {
  assert.strictEqual(CHANNELS.HEALTH.CHECK_RUN, 'health:check:run');
});

test('preload C table contains HEALTH.CHECK_RUN channel string', () => {
  assert.ok(preloadSrc.includes("CHECK_RUN: 'health:check:run'"),
    'preload missing HEALTH.CHECK_RUN entry');
});

test('preload exposes window.api.health.runCheck', () => {
  assert.ok(preloadSrc.includes('runCheck:'),
    'preload missing window.api.health.runCheck');
  assert.ok(preloadSrc.includes("ipcRenderer.invoke(C.HEALTH.CHECK_RUN)"),
    'preload health.runCheck does not invoke correct channel');
});

test('health:check:run handler is registered', () => {
  assert.ok(registeredHandlers.has('health:check:run'), 'health:check:run not registered');
});

test('health:check:run handler returns probe result shape', async () => {
  const handler = registeredHandlers.get('health:check:run');
  assert.ok(typeof handler === 'function');
  const result = await handler(MOCK_EVENT);
  assert.ok(!result.error, `health:check:run returned error: ${result && result.error}`);
  assert.ok(typeof result.startedAt === 'string',  'startedAt must be a string');
  assert.ok(typeof result.finishedAt === 'string', 'finishedAt must be a string');
  assert.ok(Array.isArray(result.probes),          'probes must be an array');
  assert.ok(result.probes.length > 0,              'probes must be non-empty');
  for (const p of result.probes) {
    assert.ok(typeof p.id === 'string',    `probe.id must be string (got ${p.id})`);
    assert.ok(typeof p.label === 'string', `probe.label must be string`);
    assert.ok(['pass', 'warn', 'fail', 'skip'].includes(p.status),
      `probe.status must be pass/warn/fail/skip (got ${p.status})`);
    assert.ok(Array.isArray(p.codes),      `probe.codes must be an array`);
    assert.ok(typeof p.message === 'string', `probe.message must be string`);
  }
});
