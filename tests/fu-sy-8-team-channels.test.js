'use strict';

// ---------------------------------------------------------------------------
// FU-SY-8 — THE CLOUD TEAM SURFACE: contract, preload, handlers, transport,
// token law, and the renderer states.
//
// The unit's eight groups, adapted to the client half:
//
//   1  LOCKSTEP        contract ↔ preload ↔ handler, incl. the PRELOAD-SHAPE PIN
//                      (the FU-SY-6 lesson: a preload that says `v2.identity`
//                      and an adapter that reads `api.identity` is a dead
//                      surface no stub-shaped test can see)
//   2  OFF STATE       lives in tests/fu-sy-6-sync-off-state.test.js, where the
//                      module-reachability watch already stands; this file
//                      pins the shared refusal envelope
//   3  TOKEN LAW       the invitation token crosses ONCE, is never logged, is
//                      never persisted, is never echoed, and never appears in
//                      an error path
//   4  REPLAY          an idempotent accept surfaces E_INVITE_USED as canonical
//                      copy — and the 403 classification that makes that
//                      possible at all
//   5  OWNER-ONLY      SD-60's refusal is rendered honestly, not hidden
//   6  ESCAPING        hostile emails, labels and org names over every state
//   7  W1 SURVIVES     the FU-SY-5 states are byte-unchanged without a cloud VM
//   8  VOCABULARY      the role list is one list in three places, minus `owner`
// ---------------------------------------------------------------------------

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-8-'));
const ROOT = path.resolve(__dirname, '..');

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

// THE LOG IS A SUBJECT HERE, NOT A NUISANCE. Every line the main process emits
// during these tests is captured so the token-never-printed group can assert
// against the real thing rather than against a promise.
const logLines = [];
const _record = (level) => (...args) => {
  logLines.push(`${level} ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`);
};
stubCache('electron-log', {
  info: _record('info'), warn: _record('warn'), error: _record('error'), debug: _record('debug'),
});

const registeredHandlers = new Map();
stubCache('electron', {
  ipcMain: { handle: (channel, fn) => registeredHandlers.set(channel, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

let _settings = { aiEnabled: false, inappSyncEnabled: true };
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
  ALLOWED_PLATFORMS: [], withSharedSession: async (_, fn) => fn(),
});
stubCache('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [], COST_ESTIMATES: {},
});
stubCache('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});
stubCache('../electron/store/secret-store', {
  createSecretStore: () => ({ getNamespace: () => ({}), getEntry: () => null, listKeys: () => [] }),
});
stubCache(path.resolve(__dirname, '../electron/connections/ipc-handlers'), {
  registerConnectionsHandlers: () => {}, listAllStatuses: () => [],
});
stubCache(path.resolve(__dirname, '../electron/scrape-gate'), {
  withAccountQuiesced: async (_, fn) => fn(),
});

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'fu-sy-8.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const ipc = require('../electron/ipc-handlers');
const { _registerTeamCloudHandlers, TEAM_INVITABLE_ROLES } = ipc;
_registerTeamCloudHandlers(null);

const MOCK_EVENT = Object.freeze({
  senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true },
});

const contractSrc = fs.readFileSync(path.join(ROOT, 'electron/ipc-contract.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
const handlersSrc = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// The seven, in the order the 1.0.2 diagnosis §6.6 names them.
const SEVEN = Object.freeze([
  ['INVITE_ISSUE', 'team:cloud:invite:issue', 'inviteIssue'],
  ['INVITE_ACCEPT', 'team:cloud:invite:accept', 'inviteAccept'],
  ['INVITE_REVOKE', 'team:cloud:invite:revoke', 'inviteRevoke'],
  ['DEVICE_ENROLL', 'team:cloud:device:enroll', 'deviceEnroll'],
  ['DEVICE_SET_WRITER', 'team:cloud:device:set-writer', 'deviceSetWriter'],
  ['DEVICE_REVOKE', 'team:cloud:device:revoke', 'deviceRevoke'],
  ['MEMBER_REVOKE', 'team:cloud:member:revoke', 'memberRevoke'],
]);

// ---------------------------------------------------------------------------
// GROUP 1 — CONTRACT / PRELOAD / HANDLER LOCKSTEP
// ---------------------------------------------------------------------------

test('FU-SY-8 contract: all seven TEAM_CLOUD channels are declared with their exact strings', () => {
  for (const [name, channel] of SEVEN) {
    assert.strictEqual(CHANNELS.TEAM_CLOUD[name], channel, `TEAM_CLOUD.${name}`);
  }
  assert.equal(Object.keys(CHANNELS.TEAM_CLOUD).length, 7, 'the namespace holds exactly seven channels');
});

test('FU-SY-8 contract: no TEAM_CLOUD channel collides with the retired TEAM namespace, or any other', () => {
  const all = [];
  for (const group of Object.values(CHANNELS)) all.push(...Object.values(group));
  assert.strictEqual(new Set(all).size, all.length, 'a channel string is declared twice');
  // The specific collision this namespace exists to avoid.
  assert.notEqual(CHANNELS.TEAM_CLOUD.MEMBER_REVOKE, CHANNELS.TEAM.MEMBER_REVOKE);
  assert.notEqual(CHANNELS.TEAM_CLOUD.INVITE_ISSUE, CHANNELS.TEAM.INVITE_CREATE);
});

test('FU-SY-8 contract: the doc block records the token law and the SD-33 out-of-band ceremony', () => {
  const at = contractSrc.indexOf('TEAM_CLOUD: Object.freeze({');
  assert.ok(at > 0, 'the contract declares no TEAM_CLOUD namespace');
  const block = contractSrc.slice(Math.max(0, at - 4000), at);
  assert.match(block, /TOKEN LAW/, 'the contract does not document the token law');
  assert.match(block, /SD-33/, 'the contract does not document the SD-33 out-of-band ceremony');
  assert.match(block, /SD-52/, 'the contract does not record that the retired ceremony stays retired');
});

test('FU-SY-8 preload: the C table mirrors all seven channel strings', () => {
  for (const [, channel] of SEVEN) {
    assert.ok(preloadSrc.includes(`'${channel}'`), `preload C table is missing ${channel}`);
  }
});

// THE PRELOAD-SHAPE PIN. Mirrors the identity pin in tests/ipc-sync-channels.test.js
// and exists for the same defect: a namespace declared at one dotted path and
// read at another is a permanently dead surface, and an adapter test that stubs
// the shape the adapter expects will pass all the way through it.
test('FU-SY-8 preload: window.api.v2.team is declared INSIDE the v2 block with all seven methods', () => {
  const v2At = preloadSrc.indexOf('\n  v2: {');
  assert.ok(v2At > 0, 'preload no longer opens a top-level `v2: {` block');
  const identityAt = preloadSrc.indexOf('\n    identity: {', v2At);
  assert.ok(identityAt > v2At, 'the identity namespace moved out of the v2 block');
  const teamAt = preloadSrc.indexOf('\n    team: {', identityAt);
  assert.ok(teamAt > identityAt, 'the cloud team namespace is not declared inside the v2 block beside identity');

  for (const [name, , method] of SEVEN) {
    const at = preloadSrc.indexOf(`${method}:`, teamAt);
    assert.ok(at > teamAt, `preload does not expose v2.team.${method}`);
    assert.ok(
      preloadSrc.slice(at, at + 220).includes(`ipcRenderer.invoke(C.TEAM_CLOUD.${name}`),
      `v2.team.${method} does not invoke C.TEAM_CLOUD.${name}`,
    );
  }
});

test('FU-SY-8 preload: the cloud team bridge is NOT on the retired top-level window.api.team', () => {
  // The retired mesh surface keeps its own object; a cloud method appearing
  // there would be reachable through the disabled-transport namespace.
  const legacyAt = preloadSrc.indexOf('\n  team: {');
  assert.ok(legacyAt > 0, 'the retired top-level team namespace is gone — check this pin still means anything');
  const legacyBlock = preloadSrc.slice(legacyAt, legacyAt + 3000);
  for (const [name] of SEVEN) {
    assert.ok(
      !legacyBlock.includes(`C.TEAM_CLOUD.${name}`),
      `C.TEAM_CLOUD.${name} is exposed on the retired window.api.team`,
    );
  }
});

test('FU-SY-8: the cloud team ADAPTER reads the path the preload actually exposes', () => {
  const adapterSrc = fs.readFileSync(
    path.join(ROOT, 'renderer/social/screens/data/team/cloud-adapter.js'), 'utf8',
  );
  assert.match(
    adapterSrc,
    /api\s*&&\s*api\.v2\s*&&\s*api\.v2\.team/,
    'cloud-adapter must resolve window.api.v2.team, matching the preload',
  );
  assert.doesNotMatch(
    adapterSrc,
    /=\s*api\s*&&\s*api\.team\b/,
    'cloud-adapter must not read the retired top-level window.api.team',
  );
});

// FU-SY-8 VERIFICATION ROUND — THE METHOD-NAME HOLE.
//
// Everything above pins the CHANNEL strings and the preload path, and nothing
// pinned the METHOD names the adapter passes to `_call`. That gap is silent by
// construction: `_call` answers `_unavailable()` for a method the bridge does
// not expose, so a typo in `deviceSetWriter` degrades to a dead control that
// reports "not available in this build" rather than failing. Mutation-tested:
// 3 of the 7 were undetectable before this assertion.
test('FU-SY-8: every adapter command calls the preload method by its exact name', () => {
  const adapterSrc = fs.readFileSync(
    path.join(ROOT, 'renderer/social/screens/data/team/cloud-adapter.js'), 'utf8',
  );
  for (const [, , method] of SEVEN) {
    assert.ok(
      adapterSrc.includes(`_call('${method}'`),
      `cloud-adapter never calls the preload method ${method} — a rename here degrades to a silent dead control`,
    );
  }
});

test('FU-SY-8 handler: all seven channels are registered, through CHANNELS rather than literals', () => {
  for (const [name, channel] of SEVEN) {
    assert.ok(registeredHandlers.has(channel), `${channel} has no handler`);
    assert.ok(
      handlersSrc.includes(`ipcMain.handle(CHANNELS.TEAM_CLOUD.${name}`),
      `${name} is not wired through CHANNELS`,
    );
  }
});

test('FU-SY-8 handler: every channel calls validateSender through the shared chokepoint', () => {
  const at = handlersSrc.indexOf('function _registerTeamCloudHandlers(');
  assert.ok(at > 0);
  const block = handlersSrc.slice(at, at + 800);
  assert.match(block, /validateSender\(event\)/, 'the team-cloud chokepoint does not validate the sender');
  assert.match(block, /_inappSyncEnabled\(\)/, 'the team-cloud chokepoint does not read the master switch');
});

// ---------------------------------------------------------------------------
// GROUP 8 — THE ROLE VOCABULARY IS ONE LIST IN THREE PLACES
// ---------------------------------------------------------------------------

test('FU-SY-8: contract, orchestrator and renderer agree on the invitable roles — and none of them is owner', async () => {
  const { INVITABLE_ROLES: orchestratorRoles } = require('../electron/v2/team/orchestrator');
  const { INVITABLE_ROLES: rendererRoles } = await import(
    '../renderer/social/screens/data/team/cloud-adapter.js'
  );
  const rendererValues = rendererRoles.map((r) => r.value);
  assert.deepEqual([...orchestratorRoles], [...TEAM_INVITABLE_ROLES]);
  assert.deepEqual(rendererValues, [...TEAM_INVITABLE_ROLES]);
  assert.ok(!TEAM_INVITABLE_ROLES.includes('owner'), 'owner is minted by org_bootstrap and never invited');
  // 2026-09-24 optimize-16 C2: removed cases for screens/data/team/cloud-view.js (deleted runtime orphan)
});

// ---------------------------------------------------------------------------
// GROUP 1b — HANDLER INPUT VALIDATION (fail-closed, and never quoting a secret)
// ---------------------------------------------------------------------------

const HOSTILE_PAYLOADS = Object.freeze([
  undefined, null, 'string', 42, [], { }, { email: '', role: 'viewer' },
]);

test('FU-SY-8 handler: INVITE_ISSUE refuses every malformed payload with a typed envelope', async () => {
  _settings = { inappSyncEnabled: true };
  for (const payload of HOSTILE_PAYLOADS) {
    // eslint-disable-next-line no-await-in-loop
    const res = await registeredHandlers.get(CHANNELS.TEAM_CLOUD.INVITE_ISSUE)(MOCK_EVENT, payload);
    assert.notEqual(res.ok, true, `payload ${JSON.stringify(payload)} was accepted`);
    assert.equal(typeof res.error, 'string');
    assert.equal(typeof res.code, 'string');
    assert.deepEqual(Object.keys(res).sort(), ['code', 'error'], 'the refusal envelope carries only code + error');
  }
});

test('FU-SY-8 handler: INVITE_ISSUE refuses a role outside the live enum, and refuses owner explicitly', async () => {
  _settings = { inappSyncEnabled: true };
  for (const role of ['owner', 'root', 'Admin', '', 'viewer; drop table']) {
    // eslint-disable-next-line no-await-in-loop
    const res = await registeredHandlers.get(CHANNELS.TEAM_CLOUD.INVITE_ISSUE)(
      MOCK_EVENT, { email: 'teammate@example.invalid', role },
    );
    assert.notEqual(res.ok, true, `role "${role}" was accepted`);
    assert.match(res.error, /role/i);
  }
});

test('FU-SY-8 handler: the id-taking channels refuse a missing or oversized id', async () => {
  _settings = { inappSyncEnabled: true };
  const long = 'x'.repeat(200);
  const cases = [
    [CHANNELS.TEAM_CLOUD.INVITE_REVOKE, { invitationId: '' }],
    [CHANNELS.TEAM_CLOUD.INVITE_REVOKE, { invitationId: long }],
    [CHANNELS.TEAM_CLOUD.DEVICE_SET_WRITER, { deviceRowId: '' }],
    [CHANNELS.TEAM_CLOUD.DEVICE_SET_WRITER, { deviceRowId: long }],
    [CHANNELS.TEAM_CLOUD.DEVICE_REVOKE, { deviceRowId: null }],
    [CHANNELS.TEAM_CLOUD.MEMBER_REVOKE, { userId: '' }],
    [CHANNELS.TEAM_CLOUD.MEMBER_REVOKE, { userId: long }],
  ];
  for (const [channel, payload] of cases) {
    // eslint-disable-next-line no-await-in-loop
    const res = await registeredHandlers.get(channel)(MOCK_EVENT, payload);
    assert.notEqual(res.ok, true, `${channel} accepted ${JSON.stringify(payload)}`);
    assert.equal(typeof res.code, 'string');
  }
});

test('FU-SY-8 handler: INVITE_ACCEPT validates the token WITHOUT quoting it', async () => {
  _settings = { inappSyncEnabled: true };
  const oversized = 'S'.repeat(4096);
  const res = await registeredHandlers.get(CHANNELS.TEAM_CLOUD.INVITE_ACCEPT)(MOCK_EVENT, { token: oversized });
  assert.notEqual(res.ok, true);
  assert.ok(!res.error.includes(oversized.slice(0, 64)), 'the refusal quoted the rejected token back');
  const empty = await registeredHandlers.get(CHANNELS.TEAM_CLOUD.INVITE_ACCEPT)(MOCK_EVENT, { token: '   ' });
  assert.notEqual(empty.ok, true);
});

// ---------------------------------------------------------------------------
// GROUP 3 + 4 — THE TRANSPORT: 0008's 403 refusals, canonical prose, and the
// raw body that must never leave the main process.
// ---------------------------------------------------------------------------

const { TEAM_ERROR_CODES } = require('../electron/v2/team/errors');
const teamRpc = require('../electron/v2/team/cloud-rpc');

const CONFIG = Object.freeze({ ok: true, url: 'https://project.example.invalid', anonKey: 'anon-key-0123456789' });
const TOKEN = 'access-token-0123456789';

function fetchAnswering(status, body) {
  return async () => ({
    status,
    text: async () => (body === null ? '' : JSON.stringify(body)),
  });
}

test('FU-SY-8 transport: a 403 carrying E_INVITE_USED classifies as E_INVITE_USED, not as a lost session', async () => {
  // THE REGRESSION THIS EXISTS FOR. Every 0008 refusal is raised with
  // ERRCODE='insufficient_privilege' and therefore arrives as HTTP 403.
  // electron/identity/cloud-rpc.js turns an unrecognised 403 into
  // E_IDENTITY_NO_SESSION and DISCARDS the body — routed through it, an
  // already-accepted invitation would tell the teammate to sign in again.
  let thrown = null;
  try {
    await teamRpc.callInvitationAccept({
      config: CONFIG,
      token: TOKEN,
      inviteToken: 'invite-token-secret-value',
      fetchImpl: fetchAnswering(403, { message: 'invitation_accept: E_INVITE_USED' }),
    });
  } catch (err) { thrown = err; }
  assert.ok(thrown, 'a refusal must throw, never resolve');
  assert.equal(thrown.code, TEAM_ERROR_CODES.INVITE_USED);
  assert.notEqual(thrown.code, TEAM_ERROR_CODES.NO_SESSION);
});

test('FU-SY-8 transport: every 0008 token round-trips to its own code', async () => {
  const tokens = [
    'E_INVITE_FORBIDDEN', 'E_INVITE_ROLE_FORBIDDEN', 'E_INVITE_INVALID', 'E_INVITE_REVOKED',
    'E_INVITE_USED', 'E_SEAT_UNAVAILABLE', 'E_ORG_UNPROVISIONED', 'E_WRITER_FORBIDDEN',
    'E_DEVICE_NOT_ACTIVE', 'E_DEVICE_NOT_FOUND', 'E_DEVICE_REVOKE_FORBIDDEN',
    'E_MEMBER_REVOKE_FORBIDDEN', 'E_DEVICE_NOT_ENTITLED',
  ];
  for (const token of tokens) {
    let thrown = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      await teamRpc.callDeviceRevoke({
        config: CONFIG, token: TOKEN, orgId: 'org-1', deviceRowId: 'dev-1',
        fetchImpl: fetchAnswering(403, { message: `device_revoke: ${token}` }),
      });
    } catch (err) { thrown = err; }
    assert.ok(thrown, `${token} must throw`);
    assert.equal(thrown.code, token, `${token} was classified as ${thrown && thrown.code}`);
  }
});

test('FU-SY-8 transport: the tokens the AUTHORED 0008 draft added are classified too', async () => {
  // The draft (scratchpad 0008_team_invitation_lifecycle.sql) raises refusals the
  // §6.5 sketch had no equivalent for. Any of these landing as
  // E_IDENTITY_CLOUD_REFUSED would show "the cloud refused this request" — true,
  // and useless to the owner holding a live duplicate invitation.
  const tokens = [
    'E_INVITE_ACTIVE_EXISTS', 'E_INVITE_CONFLICT', 'E_INVITE_OWNER_IMMUTABLE',
    'E_IDENTITY_EMAIL_UNCONFIRMED', 'E_ADMIT_VERIFY_FAILED',
    'E_REVOKE_WRITER_REQUIRES_OWNER', 'E_WRITER_NOT_OWNER', 'E_WRITER_ALREADY_DESIGNATED',
    'E_DEVICE_INSTALL_TAKEN', 'E_DEVICE_LABEL_REQUIRED', 'E_DEVICE_SLOT_UNAVAILABLE',
  ];
  for (const token of tokens) {
    let thrown = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      await teamRpc.callDeviceSetWriter({
        config: CONFIG, token: TOKEN, orgId: 'org-1', deviceRowId: 'dev-1',
        fetchImpl: fetchAnswering(403, { message: `device_set_writer refused: ${token} — because` }),
      });
    } catch (err) { thrown = err; }
    assert.equal(thrown && thrown.code, token, `${token} was classified as ${thrown && thrown.code}`);
    // …and every one of them has authored prose, so none can fall through to a
    // generic message.
    assert.notEqual(thrown.message, 'The team operation failed.', `${token} has no canonical copy`);
  }
});

test('FU-SY-8 transport: the apply-time-only warnings are NOT runtime codes', () => {
  const { TEAM_CLOUD_TOKENS } = require('../electron/v2/team/errors');
  for (const warning of ['E_OWNER_PLURALITY_OBSERVED', 'E_STALE_WRITER_DESIGNATION']) {
    assert.ok(
      !TEAM_CLOUD_TOKENS.includes(warning),
      `${warning} is raised only while APPLYING 0008; classifying it would be a rule for a message that cannot arrive`,
    );
  }
});

test('FU-SY-8 transport: the draft return bodies are read by their real field names', async () => {
  // Aligned against the AUTHORED draft, which differs from the §6.5 sketch:
  // invitation_revoke now RETURNS a body, and the two revoke RPCs report whether
  // the writer election was skipped.
  const revoke = await teamRpc.callInvitationRevoke({
    config: CONFIG, token: TOKEN, invitationId: 'inv-1',
    fetchImpl: fetchAnswering(200, { invitation_id: 'inv-1', org_id: 'org-1', revoked: false, was_accepted: true }),
  });
  assert.deepEqual(revoke, { invitationId: 'inv-1', revoked: false, wasAccepted: true });

  const dev = await teamRpc.callDeviceRevoke({
    config: CONFIG, token: TOKEN, orgId: 'org-1', deviceRowId: 'dev-1',
    fetchImpl: fetchAnswering(200, {
      org_id: 'org-1', device_id: 'dev-1', was_evidence_writer: true,
      replacement_writer_device_id: null, writer_election_skipped: true,
    }),
  });
  assert.equal(dev.wasEvidenceWriter, true);
  assert.equal(dev.writerElectionSkipped, true, 'a writerless outcome must be carried, not inferred');

  const mem = await teamRpc.callMemberRevoke({
    config: CONFIG, token: TOKEN, orgId: 'org-1', userId: 'user-1',
    fetchImpl: fetchAnswering(200, {
      org_id: 'org-1', user_id: 'user-1', replayed: true, devices_revoked: 2,
      seats_released: 1, replacement_writer_device_id: null, writer_election_skipped: false,
    }),
  });
  assert.equal(mem.replayed, true, 'the server is idempotent and says so');
  assert.equal(mem.devicesRevoked, 2);
  assert.equal(mem.seatsReleased, 1);

  const writer = await teamRpc.callDeviceSetWriter({
    config: CONFIG, token: TOKEN, orgId: 'org-1', deviceRowId: 'dev-1',
    fetchImpl: fetchAnswering(200, {
      org_id: 'org-1', device_id: 'dev-1', install_id: 'install-1',
      evidence_writer: true, cleared_designations: 1,
    }),
  });
  assert.equal(writer.evidenceWriter, true);
  assert.equal(writer.clearedDesignations, 1);
});

test('FU-SY-8 transport: an UNRECOGNISED 403 still reads as a lost session', async () => {
  let thrown = null;
  try {
    await teamRpc.callMemberRevoke({
      config: CONFIG, token: TOKEN, orgId: 'org-1', userId: 'user-1',
      fetchImpl: fetchAnswering(403, { message: 'JWT expired' }),
    });
  } catch (err) { thrown = err; }
  assert.equal(thrown.code, TEAM_ERROR_CODES.NO_SESSION);
});

test('FU-SY-8 transport: the invitation_accept EXPIRY envelope is a typed throw, never a success', async () => {
  // 0008 RETURNS `{ ok:false, code:'E_INVITE_EXPIRED' }` for this one rather
  // than raising, so a caller that only checked for a thrown error would treat
  // an expired invitation as a join.
  let thrown = null;
  try {
    await teamRpc.callInvitationAccept({
      config: CONFIG, token: TOKEN, inviteToken: 'invite-token-secret-value',
      fetchImpl: fetchAnswering(200, { ok: false, code: 'E_INVITE_EXPIRED' }),
    });
  } catch (err) { thrown = err; }
  assert.ok(thrown, 'an expired invitation must not resolve');
  assert.equal(thrown.code, TEAM_ERROR_CODES.INVITE_EXPIRED);
});

test('FU-SY-8 transport: the MESSAGE is canonical prose and the raw body lives only in .detail', async () => {
  let thrown = null;
  const body = {
    message: 'device_set_writer: E_WRITER_FORBIDDEN',
    details: 'relation "public.devices" policy devices_update_admin denied',
    hint: 'function public.device_set_writer(uuid,uuid)',
  };
  try {
    await teamRpc.callDeviceSetWriter({
      config: CONFIG, token: TOKEN, orgId: 'org-1', deviceRowId: 'dev-1',
      fetchImpl: fetchAnswering(403, body),
    });
  } catch (err) { thrown = err; }
  assert.equal(thrown.code, TEAM_ERROR_CODES.WRITER_FORBIDDEN);
  assert.doesNotMatch(thrown.message, /devices_update_admin|relation|public\.device_set_writer/,
    'a service error reached the message a caller is allowed to show');
  assert.match(thrown.detail, /devices_update_admin/, 'the raw body must survive for the main-process log');
});

test('FU-SY-8 transport: neither the anon key, the access token nor the invitation token can appear in an error', async () => {
  const inviteToken = 'invitation-token-super-secret';
  let thrown = null;
  try {
    await teamRpc.callInvitationAccept({
      config: CONFIG, token: TOKEN, inviteToken,
      // A hostile service that echoes every secret it was handed.
      fetchImpl: fetchAnswering(400, {
        message: `boom ${CONFIG.anonKey} ${TOKEN} ${inviteToken}`,
      }),
    });
  } catch (err) { thrown = err; }
  const text = `${thrown.message} ${thrown.detail || ''}`;
  assert.ok(!text.includes(CONFIG.anonKey), 'the anon key leaked into an error');
  assert.ok(!text.includes(TOKEN), 'the access token leaked into an error');
  assert.ok(!text.includes(inviteToken), 'the invitation token leaked into an error');
});

test('FU-SY-8 transport: a transport failure before any response is typed, not thrown raw', async () => {
  let thrown = null;
  try {
    await teamRpc.callInvitationRevoke({
      config: CONFIG, token: TOKEN, invitationId: 'inv-1',
      fetchImpl: async () => { throw new Error(`connect ECONNREFUSED ${CONFIG.anonKey}`); },
    });
  } catch (err) { thrown = err; }
  assert.equal(thrown.code, TEAM_ERROR_CODES.CLOUD_UNREACHABLE);
  assert.ok(!`${thrown.message} ${thrown.detail || ''}`.includes(CONFIG.anonKey));
});

// ---------------------------------------------------------------------------
// GROUP 3 — TOKEN LAW, END TO END
// ---------------------------------------------------------------------------

const ISSUED_TOKEN = 'ZmFrZS1pbnZpdGF0aW9uLXRva2VuLXZhbHVlLTAwMQ==';

function makeOrchestrator(fetchImpl, { orgId = 'org-1' } = {}) {
  const { createTeamOrchestrator } = require('../electron/v2/team');
  return createTeamOrchestrator({
    secretStore: {
      getEntry: () => ({
        schemaVersion: 1, orgId, uid: 'user-1', email: 'owner@example.invalid',
        installId: 'install-1', deviceRowId: 'dev-1', signedInAt: null,
      }),
    },
    describeConfig: () => CONFIG,
    getAccessToken: async () => TOKEN,
    identityOrchestrator: {
      establishIdentity: async (opts) => ({ changed: true, reason: 'joined', device: { deviceRowId: 'dev-9' }, wiring: {}, identity: { secret: 'must not travel' }, opts }),
      refreshWriterDesignation: async () => ({ changed: true, isWriter: true, adminWriterDeviceId: 'dev-1', devices: [] }),
    },
    fetchImpl,
  });
}

test('FU-SY-8 token law: the token crosses ONCE and nothing on the main-process path logs it', async () => {
  logLines.length = 0;
  const team = makeOrchestrator(fetchAnswering(200, {
    invitation_id: 'inv-1', token: ISSUED_TOKEN, expires_at: '2026-08-10T00:00:00Z',
  }));
  const issued = await team.issueInvitation({ email: 'teammate@example.invalid', role: 'viewer' });
  assert.equal(issued.token, ISSUED_TOKEN, 'the one-time token is returned to its one caller');
  assert.equal(issued.email, 'teammate@example.invalid');
  assert.equal(issued.role, 'viewer');
  const logged = logLines.join('\n');
  assert.ok(!logged.includes(ISSUED_TOKEN), `the invitation token was written to a log line:\n${logged}`);
});

test('FU-SY-8 token law: a FAILED issue logs its service detail and still never logs a token', async () => {
  logLines.length = 0;
  _settings = { inappSyncEnabled: true };
  // Drive the real handler so `_teamErrorResponse`'s detail logging runs.
  const res = await registeredHandlers.get(CHANNELS.TEAM_CLOUD.INVITE_ISSUE)(
    MOCK_EVENT, { email: 'teammate@example.invalid', role: 'viewer' },
  );
  assert.notEqual(res.ok, true, 'no session/config in this process, so the call must refuse');
  assert.deepEqual(Object.keys(res).sort(), ['code', 'error']);
  assert.ok(!logLines.join('\n').includes(ISSUED_TOKEN));
});

test('FU-SY-8 token law: INVITE_ACCEPT never echoes the token it was given', async () => {
  const team = makeOrchestrator(fetchAnswering(200, {
    org_id: 'org-1', role: 'viewer', status: 'active', seat_id: 'seat-9', admit_verified: true,
  }));
  const res = await team.acceptInvitation({ token: ISSUED_TOKEN });
  const text = JSON.stringify(res);
  assert.ok(!text.includes(ISSUED_TOKEN), `accept echoed the token back: ${text}`);
  // The key set is pinned so a future widening is a DECISION, not a spread.
  // `admitVerified` and `seatId` were added deliberately (SYNC-21's read-back
  // and the seat the admission consumed); both are ids/booleans, and the token
  // is still the only secret on this path and still does not come back.
  assert.deepEqual(Object.keys(res).sort(), ['admitVerified', 'orgId', 'role', 'seatId', 'status']);
});

test('FU-SY-8 token law: no renderer module persists, logs or attributes the token', () => {
  // 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{cloud-view,cloud-handlers}.js (deleted runtime orphan)
  const adapterSource = fs.readFileSync(
    path.join(ROOT, 'renderer/social/screens/data/team/cloud-adapter.js'), 'utf8',
  );
  for (const [label, src] of [['adapter', adapterSource]]) {
    // Real USE, not the word: these files say "never written to localStorage" in
    // their own headers, and a substring match on the prose would pass forever
    // while proving nothing.
    assert.doesNotMatch(src, /localStorage\s*\.\s*\w/, `${label} must not persist anything from the invitation ceremony`);
    assert.doesNotMatch(src, /console\.(log|info|warn|error|debug)\s*\(/, `${label} must not log`);
  }
});

// 'FU-SY-8 token law: leaving the Devices SECTION drops the modal that holds
// the token' — RETIRED WITH THE TREE (U4.3/U1.1b): both in-Data leave paths
// it pinned (the client-side pill switch, the section-gated load) lived in
// screens/data/handlers.js, deleted outright (R3). The Data screen container
// they guarded no longer exists to leave from, so the guard is moot, not
// merely relocated. The route-leave guard below (router/index.js, the ONE
// path that mattered per the FU-SY-8 verification round's own note) is
// untouched and still fully covers the security-relevant invariant: the
// one-shot cloud-team token must not survive a navigation away.

// FU-SY-8 VERIFICATION ROUND — THE ROUTE-LEAVE HOLE.
//
// The occurrence-count assertion this replaces was satisfied by the two Data
// screen sites and proved nothing about the one that mattered: navigating to a
// DIFFERENT top-level route leaves `state.dataSection` as 'devices', so neither
// Data-screen path fires, and the router preamble — which runs before the
// destination screen's own load() — was the only thing standing between a
// route-nav and a re-rendered dialog with the one-shot token still in it.
test('FU-SY-8 token law: leaving the Data ROUTE drops the cloud team state in the router preamble', () => {
  const routerSrc = fs.readFileSync(path.join(ROOT, 'renderer/social/router/index.js'), 'utf8');
  const guardAt = routerSrc.indexOf("if (!(state.route === 'data' && state.dataSection === 'devices'))");
  assert.ok(guardAt > 0, 'the router preamble no longer carries the Data(devices) leave guard');
  const block = routerSrc.slice(guardAt, guardAt + 600);
  for (const field of ['state.teamPair = null', 'state.cloudTeam = null', 'state.cloudTeamModal = null']) {
    assert.ok(block.includes(field), `the route-leave guard does not clear ${field}`);
  }
  assert.match(block, /state\.cloudTeamBusy = false/, 'the route-leave guard leaves the busy flag set');
});

// The orchestrator copies the enrolment answer BY NAME, so a field the identity
// orchestrator returns and this channel has no business forwarding cannot ride
// across on a spread.
test('FU-SY-8: DEVICE_ENROLL forwards only named fields, never the whole identity record', async () => {
  const team = makeOrchestrator(fetchAnswering(200, {}));
  const res = await team.enrollDevice({ deviceLabel: 'Zoe’s MacBook' });
  assert.deepEqual(Object.keys(res).sort(), ['changed', 'device', 'reason', 'wiring']);
  assert.ok(!JSON.stringify(res).includes('must not travel'), 'an unnamed upstream field rode across');
});

// ---------------------------------------------------------------------------
// GROUP 4 — THE REPLAY, THROUGH THE RENDERER
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)
// — only the surviving cloud-adapter.js is loaded now.
async function loadRenderer() {
  const adapter = await import('../renderer/social/screens/data/team/cloud-adapter.js');
  return { adapter };
}

function installWindow(teamApi, identityApi = {}) {
  globalThis.window = { api: { v2: { team: teamApi, identity: identityApi } } };
}

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

test('FU-SY-8 SD-60: the writerless outcome survives into the VM the toast branches on', async () => {
  // SD-60 means the server refuses to elect a non-owner's device, so a revoke can
  // legitimately leave the org with NO writer and nothing publishing. The adapter
  // must carry that flag; a UI that only saw a null replacement would report a
  // plain success over a stopped pipeline.
  const { adapter } = await loadRenderer();
  installWindow({
    memberRevoke: async () => ({
      ok: true, userId: 'user-2', replayed: false,
      replacementWriterDeviceId: null, writerElectionSkipped: true,
      writerElectionSkippedReason: 'caller_not_owner', devicesRevoked: 2,
    }),
    deviceRevoke: async () => ({
      ok: true, deviceRowId: 'dev-2', wasEvidenceWriter: true,
      replacementWriterDeviceId: null, writerElectionSkipped: true,
      writerElectionSkippedReason: 'no_eligible_owner_device',
    }),
  });
  const member = await adapter.revokeMember({ userId: 'user-2' });
  assert.equal(member.writerElectionSkipped, true);
  assert.equal(member.writerElectionSkippedReason, 'caller_not_owner');
  assert.equal(member.devicesRevoked, 2);
  const device = await adapter.revokeDevice({ deviceRowId: 'dev-2' });
  assert.equal(device.wasEvidenceWriter, true);
  assert.equal(device.writerElectionSkipped, true);
  assert.equal(device.writerElectionSkippedReason, 'no_eligible_owner_device');

  // 2026-09-24 optimize-16 C2: removed cases for screens/data/team/cloud-handlers.js (deleted runtime orphan)

  // The copy itself: two reasons, two different recoveries, and neither is the
  // other's sentence. A single shared string here would be the defect this
  // fix exists to remove, so they are asserted DISTINCT.
  const forNotOwner = adapter.writerElectionSkipCopy('caller_not_owner');
  const forNoDevice = adapter.writerElectionSkipCopy('no_eligible_owner_device');
  assert.match(forNotOwner, /no evidence writer/i);
  assert.match(forNoDevice, /no evidence writer/i);
  assert.notEqual(forNotOwner, forNoDevice, 'the two reasons must not collapse into one sentence');
  assert.match(forNotOwner, /not the owner/i);
  assert.match(forNoDevice, /enrol/i);
  // An unknown token states the writerless FACT without inventing a cause.
  assert.equal(adapter.writerElectionSkipCopy('something_new'), adapter.WRITER_SKIP_FALLBACK_COPY);
  assert.equal(adapter.writerElectionSkipCopy(null), adapter.WRITER_SKIP_FALLBACK_COPY);

  delete globalThis.window;
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// THE NAVIGATION POINTER (the FU-SY-6 close-out gap)
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

test('FU-SY-8: `identity-open` is a registered action, so the pointer is not a dead control', () => {
  const settingsHandlers = fs.readFileSync(
    path.join(ROOT, 'renderer/social/screens/settings/handlers.js'), 'utf8',
  );
  assert.match(settingsHandlers, /'identity-open':/, 'the pointer action is not registered anywhere');
});

// 'FU-SY-8: the cloud actions are registered on the Data screen' — RETIRED
// WITH THE TREE (U4.3/U1.1b): screens/data/index.js is deleted outright
// (R3); there is no Data screen left to register cloudTeamActions or
// declare the cloudTeam*/ctxKeys onto.

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// THE ADAPTER'S HONEST STATES
// ---------------------------------------------------------------------------

test('FU-SY-8 adapter: every not-ready fact is its OWN state, never "the roster is empty"', async () => {
  const { adapter } = await loadRenderer();

  // No bridge at all.
  globalThis.window = { api: { v2: { identity: { describe: async () => ({ ok: true, identity: { signedIn: true, established: true } }) } } } };
  let vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.available, false);
  assert.equal(vm.active, false);

  // The master switch is off.
  installWindow({}, { describe: async () => ({ error: 'off', code: 'E_INAPP_SYNC_DISABLED' }) });
  vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.available, true);
  assert.equal(vm.enabled, false);
  assert.equal(vm.active, false);

  // Signed out.
  installWindow({}, { describe: async () => ({ ok: true, identity: { signedIn: false, established: false } }) });
  vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.enabled, true);
  assert.equal(vm.signedIn, false);
  assert.equal(vm.active, false);

  // Signed in, no org yet — the teammate's fresh device.
  installWindow({}, { describe: async () => ({ ok: true, identity: { signedIn: true, established: false } }) });
  vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.signedIn, true);
  assert.equal(vm.established, false);
  assert.equal(vm.active, false);

  delete globalThis.window;
});

test('FU-SY-8 adapter: an active org shapes members from the device roster, with the self row named', async () => {
  const { adapter } = await loadRenderer();
  installWindow({}, {
    describe: async () => ({
      ok: true,
      identity: {
        signedIn: true, established: true, orgId: 'org-1', uid: 'user-1',
        email: 'ava@greendoor.example', installId: 'install-1', deviceRowId: 'dev-1',
        adminWriterDeviceId: 'dev-1',
      },
    }),
    memberships: async () => ({ ok: true, memberships: [{ orgId: 'org-1', role: 'owner', orgName: 'Green Door Artists' }] }),
    devices: async () => ({
      ok: true,
      devices: [
        { deviceRowId: 'dev-1', userId: 'user-1', installId: 'install-1', deviceLabel: 'Alec’s MacBook', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: true },
        { deviceRowId: 'dev-2', userId: 'user-2', installId: 'install-2', deviceLabel: 'Zoe’s Mac mini', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: false },
        { deviceRowId: 'dev-3', userId: 'user-2', installId: 'install-3', deviceLabel: 'Old Mac', platform: 'darwin', lastSeenAt: null, revokedAt: '2026-01-01T00:00:00Z', isWriter: false },
      ],
    }),
  });

  const vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.active, true);
  assert.equal(vm.isOwner, true);
  assert.equal(vm.orgName, 'Green Door Artists');
  assert.equal(vm.counts.devices, 2);
  assert.equal(vm.counts.revokedDevices, 1);
  assert.equal(vm.counts.writers, 1);
  assert.equal(vm.members.length, 2);
  assert.equal(vm.members[0].isSelf, true);
  assert.equal(vm.members[0].label, 'ava@greendoor.example');
  assert.equal(vm.members[0].roleLabel, 'Owner');
  // The teammate is real but their identity is NOT readable here — an honest
  // gap with a reason, never a fabricated name.
  assert.equal(vm.members[1].isSelf, false);
  assert.equal(vm.members[1].label, null);
  assert.ok(vm.members[1].labelGapReason);
  assert.equal(vm.members[1].deviceCount, 2);
  assert.equal(vm.members[1].activeDeviceCount, 1);
  assert.equal(vm.rosterComplete, false, 'the member list is partial by construction and says so');
  assert.equal(vm.devices.find((d) => d.deviceRowId === 'dev-1').isSelf, true);

  delete globalThis.window;
});

test('FU-SY-8 adapter: an unknown role from the server is rendered, not dropped (SD-57 role-agnostic)', async () => {
  const { adapter } = await loadRenderer();
  installWindow({}, {
    describe: async () => ({ ok: true, identity: { signedIn: true, established: true, orgId: 'org-1', uid: 'user-1', email: 'a@b.test' } }),
    memberships: async () => ({ ok: true, memberships: [{ orgId: 'org-1', role: 'producer', orgName: 'Org' }] }),
    devices: async () => ({ ok: true, devices: [{ deviceRowId: 'dev-1', userId: 'user-1', deviceLabel: 'Mac', isWriter: false }] }),
  });
  const vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.role, 'producer');
  assert.equal(vm.roleLabel, 'Producer');
  assert.equal(vm.isOwner, false);
  delete globalThis.window;
});

test('FU-SY-8 adapter: a refused device roster is a typed load error, never a fake empty team', async () => {
  const { adapter } = await loadRenderer();
  installWindow({}, {
    describe: async () => ({ ok: true, identity: { signedIn: true, established: true, orgId: 'org-1', uid: 'user-1' } }),
    memberships: async () => ({ ok: true, memberships: [] }),
    devices: async () => ({ error: 'raw postgrest prose', code: 'E_IDENTITY_CLOUD_REFUSED' }),
  });
  const vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.active, false, 'a team we could not read is not an empty team');
  assert.equal(vm.loadError.code, 'E_IDENTITY_CLOUD_REFUSED');
  assert.doesNotMatch(vm.loadError.message, /raw postgrest prose/, 'canonical copy must replace the sent message');
  delete globalThis.window;
});

test('FU-SY-8 adapter: a thrown IPC error is a typed value, and the raw message never survives', async () => {
  const { adapter } = await loadRenderer();
  installWindow({
    inviteIssue: async () => { throw Object.assign(new Error('ECONNRESET at socket'), { code: 'E_IDENTITY_CLOUD_UNREACHABLE' }); },
  });
  const res = await adapter.issueInvitation({ email: 'a@b.test', role: 'viewer' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_IDENTITY_CLOUD_UNREACHABLE');
  assert.doesNotMatch(res.message, /ECONNRESET/);
  delete globalThis.window;
});

test('FU-SY-8 adapter: with no bridge, every command answers unavailable rather than throwing', async () => {
  const { adapter } = await loadRenderer();
  globalThis.window = { api: {} };
  for (const call of [
    () => adapter.issueInvitation({ email: 'a@b.test', role: 'viewer' }),
    () => adapter.acceptInvitation({ token: 'x' }),
    () => adapter.revokeInvitation({ invitationId: 'x' }),
    () => adapter.enrollDevice({}),
    () => adapter.setWriterDevice({ deviceRowId: 'x' }),
    () => adapter.revokeDevice({ deviceRowId: 'x' }),
    () => adapter.revokeMember({ userId: 'x' }),
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call();
    assert.equal(res.ok, false);
    assert.equal(res.code, 'E_TEAM_API_UNAVAILABLE');
  }
  delete globalThis.window;
});

// ---------------------------------------------------------------------------
// THE BACKDROP-DISMISS GUARD (FU-SY-8 verification round, blocking defect 1)
//
// app.js's guard was a two-name equality allowlist ('import-close' ||
// 'team-pair-close') while its own comment claimed the *-close SUFFIX shape was
// future-proof. Any NEW modal therefore had no guard at all: every click inside
// its dialog bubbled to the overlay and dismissed it. On the invitation dialog
// that was destructive — clicking the token to select it closed the modal, and
// the token is one-shot.
//
// These tests execute the REAL predicate, extracted from app.js source, against
// a DOM shaped like the real dialogs. A mutation to the guard changes the text
// this extracts, so it cannot pass against a copy that has drifted.
// ---------------------------------------------------------------------------

function backdropGuard() {
  // S9 final-QA P1-1 RETARGET. The guard used to be three hand-written special
  // cases keyed on CLASS + VERB names ('.modal-overlay' + a `*-close|done`
  // suffix, '.cpt-scrim' + 'compare-toggle', '.pal-overlay' +
  // 'palette-close'), and this helper extracted the first of those conditions
  // by its literal text. Each clause was blind to the next surface: the
  // Report's Edit-sections scrim matched none of them, and neither did the
  // Compare picker's own `.xc-scrim`, so a click on inert padding inside
  // either open panel would have dismissed it.
  //
  // The three clauses are replaced by the general rule the comment above the
  // function always stated — an event that ORIGINATED inside
  // `[data-modal-stop]` is not a backdrop dismiss — so there is no longer a
  // single condition to slice out. This extracts the WHOLE function instead,
  // which is a STRONGER anchor, not a looser one: every assertion below still
  // executes the real predicate, and any drift in it still changes the text
  // this reads. The cases below are unchanged and still pass, because the
  // general rule subsumes all three.
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const m = /function isBackdropEcho\(target, event\) \{[\s\S]*?\n  \}/.exec(src);
  assert.ok(m, 'app.js no longer carries the backdrop-dismiss guard');
  // eslint-disable-next-line no-new-func
  return new Function('target', 'event', `${m[0]}\nreturn !!isBackdropEcho(target, event);`);
}

// A DOM node with just the four capabilities the guard uses: dataset, classList
// .contains, closest, and a parent chain.
function domNode({ classes = [], action = null, modalStop = false, parent = null }) {
  const n = {
    dataset: action ? { action } : {},
    classList: { contains: (c) => classes.includes(c) },
    parentNode: parent,
    _classes: classes,
    _modalStop: modalStop,
  };
  // S9 final-QA P1-1: the guard now asks a STRUCTURAL question — "is the verb
  // I resolved an ANCESTOR of the modal the click started in?" — so the shim
  // owes it a real ancestor test. Node.contains() semantics: a node contains
  // itself, and containment walks the parent chain.
  n.contains = (other) => {
    let cur = other;
    while (cur) {
      if (cur === n) return true;
      cur = cur.parentNode;
    }
    return false;
  };
  n.closest = (selector) => {
    let cur = n;
    while (cur) {
      if (selector === '[data-modal-stop]' && cur._modalStop) return cur;
      if (selector === '[data-action]' && cur.dataset && cur.dataset.action) return cur;
      if (selector.startsWith('.') && cur._classes.includes(selector.slice(1))) return cur;
      cur = cur.parentNode;
    }
    return null;
  };
  return n;
}

// The real shape: overlay(.modal-overlay, data-action=<close verb>) →
// dialog(.modal[data-modal-stop]) → body → the token <code>.
function invitationDom(closeAction) {
  const overlay = domNode({ classes: ['modal-overlay', 'tm-pair-overlay', 'tmc-overlay'], action: closeAction });
  const dialog = domNode({ classes: ['modal', 'tm-pair-dialog'], modalStop: true, parent: overlay });
  const body = domNode({ classes: ['tm-pair-body'], parent: dialog });
  return {
    overlay,
    token: domNode({ classes: ['tm-pair-code', 'tmc-token'], parent: body }),
    input: domNode({ classes: ['tm-pair-input'], parent: body }),
  };
}

test('FU-SY-8 backdrop: clicking the TOKEN inside the dialog does not dismiss it', () => {
  const guard = backdropGuard();
  for (const closeAction of ['cloudteam-invite-done', 'cloudteam-invite-close', 'cloudteam-accept-close']) {
    const dom = invitationDom(closeAction);
    assert.equal(
      guard(dom.overlay, { target: dom.token }), true,
      `${closeAction}: clicking the one-shot token must be suppressed, not treated as a backdrop dismiss`,
    );
    assert.equal(
      guard(dom.overlay, { target: dom.input }), true,
      `${closeAction}: clicking an input inside the dialog must be suppressed`,
    );
  }
});

test('FU-SY-8 backdrop: clicking the bare overlay DOES dismiss', () => {
  const guard = backdropGuard();
  const dom = invitationDom('cloudteam-invite-close');
  assert.equal(
    guard(dom.overlay, { target: dom.overlay }), false,
    'a click on the bare backdrop must still close the dialog — the guard must not swallow every click',
  );
});

test('FU-SY-8 backdrop: the legacy import and pairing modals keep the behaviour they had', () => {
  // The two names the old equality allowlist covered both match the suffix, so
  // widening the guard cannot have narrowed it.
  const guard = backdropGuard();
  for (const closeAction of ['import-close', 'team-pair-close']) {
    const dom = invitationDom(closeAction);
    assert.equal(guard(dom.overlay, { target: dom.token }), true, `${closeAction} inside-click still suppressed`);
    assert.equal(guard(dom.overlay, { target: dom.overlay }), false, `${closeAction} backdrop click still closes`);
  }
});

test('FU-SY-8 backdrop: the guard cannot swallow an ordinary control that merely ends in -close', () => {
  const guard = backdropGuard();
  // A plain button — not a `.modal-overlay` — must dispatch normally even when
  // it sits inside a dialog.
  const overlay = domNode({ classes: ['modal-overlay'], action: 'cloudteam-invite-close' });
  const dialog = domNode({ classes: ['modal'], modalStop: true, parent: overlay });
  const button = domNode({ classes: ['btn'], action: 'cloudteam-invite-close', parent: dialog });
  assert.equal(guard(button, { target: button }), false, 'the dialog’s own Cancel button must still work');
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// GW-3 — A REVOKED TEAMMATE'S TEAM SCREEN IS NOT AN EMPTY TEAM
// (GUI walkthrough 2026-08-10, step 8)
//
// Live evidence: after an owner removed a teammate, her Data › Devices & Sync
// screen carried on rendering the healthy shape — a Members table with her own
// row, "Enrolled devices · 0 active", and the guided empty "No devices enrolled
// yet — Once a teammate signs in and enrols their Mac, it appears here". Every
// sentence describes a young organization waiting for people to join.
//
// `identity:memberships` is filtered `status=eq.active AND revoked_at IS NULL`
// server-side, so it answered OK with an EMPTY list while the local identity
// entry was still bound to the org. That pair is the evidence, and it needed no
// new server call.
// ---------------------------------------------------------------------------

test('GW-3 adapter: a successful membership read that omits the bound org is flagged', async () => {
  const { adapter } = await loadRenderer();
  installWindow({}, {
    describe: async () => ({ ok: true, identity: { signedIn: true, established: true, orgId: 'org-1', uid: 'user-1' } }),
    memberships: async () => ({ ok: true, memberships: [] }),
    devices: async () => ({ ok: true, devices: [] }),
  });
  const vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.membershipMissing, true, 'an answered membership read that omits the bound org is a removal');
  assert.equal(vm.active, true, 'the VM is still an established one — what changed is what it may claim');
  delete globalThis.window;
});

test('GW-3 adapter: an UNREAD membership list is never flagged as a removal', async () => {
  const { adapter } = await loadRenderer();
  installWindow({}, {
    describe: async () => ({ ok: true, identity: { signedIn: true, established: true, orgId: 'org-1', uid: 'user-1' } }),
    memberships: async () => ({ error: 'nope', code: 'E_IDENTITY_CLOUD_UNREACHABLE' }),
    devices: async () => ({ ok: true, devices: [] }),
  });
  const vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.membershipMissing, false, 'a read that never came back is not evidence of removal');
  assert.ok(vm.loadError, 'the failed read is still surfaced as its own state');
  delete globalThis.window;
});

test('GW-3 adapter: a live membership leaves the flag off', async () => {
  const { adapter } = await loadRenderer();
  installWindow({}, {
    describe: async () => ({ ok: true, identity: { signedIn: true, established: true, orgId: 'org-1', uid: 'user-1' } }),
    memberships: async () => ({ ok: true, memberships: [{ orgId: 'org-1', orgName: 'Live Org', role: 'manager', status: 'active' }] }),
    devices: async () => ({ ok: true, devices: [] }),
  });
  const vm = await adapter.loadCloudTeamVM();
  assert.equal(vm.membershipMissing, false);
  delete globalThis.window;
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// GW-4 — A MEMBER WHOSE MAC IS REVOKED HAS NO WAY TO ENROL IT AGAIN
//
// Reproduced live (GUI walkthrough 2026-08-10): after removal and re-invite,
// the teammate's membership came back and her Mac stayed revoked forever.
// `cloud-adapter.js`'s `enrollDevice` had existed since FU-SY-8 with NO caller,
// and the only two enrolment paths in the product — Settings › Account's org
// chooser and its bootstrap form — render only while the identity is NOT
// established, which hers still was.
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// GW-1 — THE GUARD HAS TO COVER `input` AND `change`, NOT ONLY `click`
// (GUI walkthrough 2026-08-10, tests/gui-team-walkthrough.cjs)
//
// The guard above was written for clicks and lived INSIDE the click listener.
// app.js delegates three event types through the same `closest('[data-action]')`
// walk, and `input`/`change` had no guard at all — so a keystroke in a dialog
// whose overlay owns the close verb resolved its delegated target to the
// OVERLAY and ran the close action.
//
// Observed in the live app, on both instances: typing into `#tmc-invite-email`
// or picking a role from `#tmc-invite-role` closed the invitation dialog before
// it could be submitted, and pasting into `#tmc-accept-token` closed the accept
// dialog. That is the whole in-app team ceremony — issue and redeem — dead from
// the UI while every engine-level proof stayed green.
//
// Two halves, both mutation-detectable: the PREDICATE must suppress a field
// event that originated inside the dialog, and each LISTENER must actually
// consult it before dispatching.
// ---------------------------------------------------------------------------

// The listener body, from its registration up to its own dispatch call. Reading
// the real source is what makes this fail when the guard call is deleted.
function delegatedListenerBody(type) {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const start = src.indexOf(`document.addEventListener('${type}', (event) => {`);
  assert.ok(start > 0, `app.js no longer registers a delegated '${type}' listener`);
  const end = src.indexOf(`dispatch(target, '${type}', event);`, start);
  assert.ok(end > start, `the delegated '${type}' listener no longer dispatches`);
  return src.slice(start, end);
}

test('GW-1: every delegated listener consults the backdrop guard before dispatching', () => {
  for (const type of ['click', 'input', 'change']) {
    const body = delegatedListenerBody(type);
    assert.match(
      body,
      /if \(isBackdropEcho\(target, event\)\) return;/,
      `the delegated '${type}' listener dispatches without the backdrop guard — a field event inside a dialog would close it`,
    );
  }
});

test('GW-1: the guard suppresses a field event that originated inside a cloud dialog', () => {
  const guard = backdropGuard();
  // The three dialogs a teammate ceremony actually passes through, and the
  // field each one is driven by.
  for (const closeAction of ['cloudteam-invite-close', 'cloudteam-accept-close', 'cloudteam-invite-done']) {
    const dom = invitationDom(closeAction);
    assert.equal(
      guard(dom.overlay, { target: dom.input }), true,
      `${closeAction}: an input/change from a field inside the dialog must never read as a backdrop dismiss`,
    );
  }
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// THE E_INVITE_ACTIVE_EXISTS DEAD END (verification round, product finding)
// ---------------------------------------------------------------------------

test('FU-SY-8: the blocking invitation id is lifted out of the refusal into a typed field', async () => {
  // Both accepted shapes: the stable `invitation_id=<uuid>` form 0008 is being
  // amended to carry in DETAIL, and the prose `(id <uuid>)` form the current
  // draft interpolates into its message.
  const uuid = '11111111-2222-4333-8444-555555555555';
  const bodies = [
    { label: 'stable DETAIL form', body: { message: 'invitation_issue refused: E_INVITE_ACTIVE_EXISTS', details: `invitation_id=${uuid}` } },
    { label: 'current draft prose', body: { message: `invitation_issue refused: E_INVITE_ACTIVE_EXISTS — a live invitation (id ${uuid}) for this address already exists` } },
  ];
  for (const { label, body } of bodies) {
    let thrown = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      await teamRpc.callInvitationIssue({
        config: CONFIG, token: TOKEN, orgId: 'org-1', email: 'a@b.test', role: 'viewer',
        fetchImpl: fetchAnswering(400, body),
      });
    } catch (err) { thrown = err; }
    assert.equal(thrown.code, TEAM_ERROR_CODES.INVITE_ACTIVE_EXISTS, label);
    assert.equal(thrown.blockingInvitationId, uuid, `${label}: the blocking id was not extracted`);
  }
});

test('FU-SY-8: a refusal that names no invitation carries no id, and no other refusal grows the field', async () => {
  let thrown = null;
  try {
    await teamRpc.callInvitationIssue({
      config: CONFIG, token: TOKEN, orgId: 'org-1', email: 'a@b.test', role: 'viewer',
      fetchImpl: fetchAnswering(400, { message: 'invitation_issue refused: E_INVITE_ACTIVE_EXISTS — a concurrent call issued one' }),
    });
  } catch (err) { thrown = err; }
  assert.equal(thrown.code, TEAM_ERROR_CODES.INVITE_ACTIVE_EXISTS);
  assert.equal(thrown.blockingInvitationId, undefined, 'no id in the body means no id on the error');

  let other = null;
  try {
    await teamRpc.callInvitationIssue({
      config: CONFIG, token: TOKEN, orgId: 'org-1', email: 'a@b.test', role: 'viewer',
      fetchImpl: fetchAnswering(403, { message: 'invitation_issue refused: E_INVITE_FORBIDDEN (id 11111111-2222-4333-8444-555555555555)' }),
    });
  } catch (err) { other = err; }
  assert.equal(other.code, TEAM_ERROR_CODES.INVITE_FORBIDDEN);
  assert.equal(other.blockingInvitationId, undefined, 'only ACTIVE_EXISTS may carry a blocking id');
});

test('FU-SY-8: the handler envelope carries the blocking id and NOTHING else extra', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');
  const at = src.indexOf('function _teamErrorResponse(');
  const block = src.slice(at, at + 1400);
  assert.match(block, /envelope\.blockingInvitationId = err\.blockingInvitationId/, 'the envelope never carries the blocking id');
  assert.match(block, /typeof err\.blockingInvitationId === 'string'/, 'the field must be added conditionally, not always');
  assert.doesNotMatch(block, /envelope\.detail/, 'the raw service detail must still never cross the boundary');
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// GW-5 — THE RECOVERY PATH ACROSS A REAL RE-RENDER
//
// The test above passes against BOTH the broken and the fixed code, and that is
// worth stating rather than quietly replacing: its DOM stub is a static
// id→value map, so a repaint cannot clear it. In the live app the invite
// dialog's fields are UNCONTROLLED and `_paint(ctx)` re-creates them empty —
// and `cloudteam-invite-revoke-retry` paints, awaits the revoke, then re-runs
// the submit, which read the emptied inputs and refused with "Enter your
// teammate's email address".
//
// Observed end to end (GUI walkthrough 2026-08-10, step 3): the blocking
// invitation was REVOKED, no replacement was issued, and the owner was left
// worse off than before pressing the button the refusal told them to press.
//
// The stub had become the specification. This test models the repaint instead:
// the DOM goes empty between the click and the re-run, exactly as the renderer
// makes it go.
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// THE LOW ADVISORIES
// ---------------------------------------------------------------------------

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

test('FU-SY-8: Escape closes the cloud team modal, and not while a call is in flight', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  const at = src.indexOf("state.cloudTeamModal && state.cloudTeamModal.open");
  assert.ok(at > 0, 'Escape has no branch for the cloud team modal');
  const block = src.slice(at, at + 320);
  assert.match(block, /if \(state\.cloudTeamModal\.submitting\) return;/, 'Escape must not fire mid-submit');
  assert.match(block, /state\.cloudTeamModal = null;/, 'Escape must null the modal — that is what drops the token');
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// GROUP 9 — THE TWO-USER PROOF'S CLIENT DEFECTS
// (docs/alpha/verification/sync-rebuild/TWO-USER-REFUSAL-PATHS-2026-08-10.md
//  §9.2, §9.3, §9.4)
//
// Three findings, all of the same shape: the SERVER said something and the
// CLIENT threw it away before anyone could read it. Each test below is written
// so that restoring the old narrowing FAILS it — a test that still passes with
// the field dropped would be worth nothing here, because the field being
// dropped is precisely the defect.
// ---------------------------------------------------------------------------

// ── §9.2 — `writer_election_skipped` IS TEXT, AND IT MUST REACH THE UI ──────

test('defect 2 transport: the writer-election reason is TEXT and survives verbatim', async () => {
  // 0008 sections 8/9 declare `v_skip_election text`: NULL, 'caller_not_owner'
  // or 'no_eligible_owner_device'. The client tested `=== true`. NO value the
  // server can produce is `=== true`, so the expression was constantly false
  // and the ONE signal that an org has stopped publishing was discarded here.
  for (const [rpcName, call] of [
    ['device_revoke', (fetchImpl) => teamRpc.callDeviceRevoke({
      config: CONFIG, token: TOKEN, orgId: 'org-1', deviceRowId: 'dev-1', fetchImpl,
    })],
    ['member_revoke', (fetchImpl) => teamRpc.callMemberRevoke({
      config: CONFIG, token: TOKEN, orgId: 'org-1', userId: 'user-1', fetchImpl,
    })],
  ]) {
    for (const reason of ['caller_not_owner', 'no_eligible_owner_device']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await call(fetchAnswering(200, {
        org_id: 'org-1', device_id: 'dev-1', user_id: 'user-1', replayed: false,
        was_evidence_writer: true, replacement_writer_device_id: null,
        writer_election_skipped: reason,
      }));
      assert.equal(
        res.writerElectionSkippedReason, reason,
        `${rpcName} dropped the reason the 0008 contract promises the body "names"`,
      );
      // THE MUTATION DETECTOR. `result.writer_election_skipped === true` is
      // false for every one of these strings, so the old expression fails here.
      assert.equal(
        res.writerElectionSkipped, true,
        `${rpcName} read a real writer-less outcome as "not skipped"`,
      );
    }

    // The negative control, so the fix cannot be "always true": a NULL field is
    // the ordinary case (an election happened, or none was needed).
    // eslint-disable-next-line no-await-in-loop
    const none = await call(fetchAnswering(200, {
      org_id: 'org-1', device_id: 'dev-1', user_id: 'user-1', replayed: false,
      was_evidence_writer: false, replacement_writer_device_id: 'dev-2',
      writer_election_skipped: null,
    }));
    assert.equal(none.writerElectionSkipped, false, `${rpcName} invented a writer-less outcome`);
    assert.equal(none.writerElectionSkippedReason, null);
  }
});

test('defect 2 orchestrator: the reason survives the layer above the transport', async () => {
  const team = makeOrchestrator(fetchAnswering(200, {
    org_id: 'org-1', device_id: 'dev-2', was_evidence_writer: true,
    replacement_writer_device_id: null, writer_election_skipped: 'no_eligible_owner_device',
  }));
  const device = await team.revokeDevice({ deviceRowId: 'dev-2' });
  assert.equal(device.writerElectionSkipped, true);
  assert.equal(device.writerElectionSkippedReason, 'no_eligible_owner_device');

  const memberTeam = makeOrchestrator(fetchAnswering(200, {
    org_id: 'org-1', user_id: 'user-2', replayed: true, devices_revoked: 1, seats_released: 1,
    replacement_writer_device_id: null, writer_election_skipped: 'caller_not_owner',
  }));
  const member = await memberTeam.revokeMember({ userId: 'user-2' });
  assert.equal(member.writerElectionSkipped, true);
  assert.equal(member.writerElectionSkippedReason, 'caller_not_owner');
});

test('defect 2 IPC: both revoke envelopes carry the reason across the boundary', () => {
  // The envelopes are built field by field on purpose, so a field that is not
  // named here does not cross however faithfully the orchestrator carried it.
  for (const channel of ['DEVICE_REVOKE', 'MEMBER_REVOKE']) {
    const at = handlersSrc.indexOf(`CHANNELS.TEAM_CLOUD.${channel}`);
    assert.ok(at > 0, `no handler for TEAM_CLOUD.${channel}`);
    const block = handlersSrc.slice(at, at + 1400);
    assert.match(
      block, /writerElectionSkippedReason: res\.writerElectionSkippedReason/,
      `${channel} drops the reason at the IPC boundary`,
    );
  }
  // …and the contract says what the field actually is, so the next reader does
  // not have to re-derive it from the migration.
  assert.match(contractSrc, /writerElectionSkippedReason/, 'the contract does not declare the field');
  assert.match(
    contractSrc, /caller_not_owner/,
    'the contract does not name the values 0008 can actually send',
  );
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ── §9.3 — THE ORCHESTRATOR NARROWED AWAY D-o's OWN EVIDENCE ───────────────

test('defect 3 transport + orchestrator: `reinvite` and `existing_role` survive the issue', async () => {
  const team = makeOrchestrator(fetchAnswering(200, {
    invitation_id: 'inv-2', org_id: 'org-1', role: 'admin', token: ISSUED_TOKEN,
    expires_at: '2026-08-11T00:00:00Z', reinvite: true, existing_role: 'manager',
  }));
  const issued = await team.issueInvitation({ email: 'zoe@example.invalid', role: 'admin' });
  assert.equal(issued.reinvite, true, 'D-o’s flag was dropped before anyone could act on it');
  assert.equal(issued.existingRole, 'manager');

  // And a genuine first invitation is NOT flagged, so the warning cannot become
  // wallpaper that appears on every issue.
  const fresh = makeOrchestrator(fetchAnswering(200, {
    invitation_id: 'inv-3', org_id: 'org-1', role: 'viewer', token: ISSUED_TOKEN,
    expires_at: '2026-08-11T00:00:00Z', reinvite: false, existing_role: null,
  }));
  const first = await fresh.issueInvitation({ email: 'new@example.invalid', role: 'viewer' });
  assert.equal(first.reinvite, false);
  assert.equal(first.existingRole, null);
});

test('defect 3 transport + orchestrator: `admit_verified` and `seat_id` survive the accept', async () => {
  const team = makeOrchestrator(fetchAnswering(200, {
    ok: true, org_id: 'org-1', user_id: 'user-2', role: 'manager', status: 'active',
    seat_id: 'f36d89cd-e869-4143-ba30-561259719598', admit_verified: true,
  }));
  const res = await team.acceptInvitation({ token: ISSUED_TOKEN });
  assert.equal(res.admitVerified, true, 'SYNC-21’s read-back was discarded');
  assert.equal(res.seatId, 'f36d89cd-e869-4143-ba30-561259719598');

  // An admission the server did NOT confirm must not read as a confirmed one.
  const unverified = makeOrchestrator(fetchAnswering(200, {
    ok: true, org_id: 'org-1', role: 'manager', status: 'active', seat_id: null,
  }));
  const weak = await unverified.acceptInvitation({ token: ISSUED_TOKEN });
  assert.equal(weak.admitVerified, false);
  assert.equal(weak.seatId, null);
});

test('defect 3 IPC: the invite envelopes name the new fields explicitly', () => {
  const issueAt = handlersSrc.indexOf('CHANNELS.TEAM_CLOUD.INVITE_ISSUE');
  const issueBlock = handlersSrc.slice(issueAt, issueAt + 1400);
  assert.match(issueBlock, /reinvite: invitation\.reinvite === true/, 'INVITE_ISSUE drops D-o’s flag');
  assert.match(issueBlock, /existingRole: invitation\.existingRole/, 'INVITE_ISSUE drops the prior role');
  assert.doesNotMatch(issueBlock, /existing_role/, 'the envelope must speak the client vocabulary, not SQL');

  const acceptAt = handlersSrc.indexOf('CHANNELS.TEAM_CLOUD.INVITE_ACCEPT');
  const acceptBlock = handlersSrc.slice(acceptAt, acceptAt + 1400);
  assert.match(acceptBlock, /admitVerified: res\.admitVerified === true/);
  assert.match(acceptBlock, /seatId: res\.seatId/);
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

// ── §9.4 — A TEAMMATE CANNOT SEE THE ORG'S WRITER ──────────────────────────

// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view,cloud-handlers}.js (deleted runtime orphan)

test('defect 4 adapter: the roster scope comes from the SERVER\'s answer, and visible evidence wins', async () => {
  const { adapter } = await loadRenderer();

  // The two facts the scope is derived from are the caller's own membership row
  // (the server's answer about this caller) and the roster it actually got.
  const cases = [
    { role: 'owner', devices: ['user-1'], scope: 'org', writerKnown: true },
    { role: 'admin', devices: ['user-1'], scope: 'org', writerKnown: true },
    { role: 'manager', devices: ['user-1'], scope: 'self', writerKnown: false },
    { role: 'viewer', devices: ['user-1'], scope: 'self', writerKnown: false },
    // A foreign device row can only have been returned to an owner or admin, so
    // it is direct PROOF of org scope whatever the role says.
    { role: 'manager', devices: ['user-1', 'user-7'], scope: 'org', writerKnown: true },
    // No membership row read at all: claim neither scope.
    { role: null, devices: ['user-1'], scope: 'unknown', writerKnown: false },
  ];

  for (const c of cases) {
    installWindow({}, {
      describe: async () => ({
        ok: true,
        identity: {
          signedIn: true, established: true, orgId: 'org-1', uid: 'user-1',
          email: 'me@example.invalid', deviceRowId: 'dev-1', installId: 'install-1',
          adminWriterDeviceId: null, isWriter: false, config: { ok: true, reason: 'ok' },
          wiring: { orgId: 'org-1', deviceId: 'dev-1', installId: 'install-1', adminWriterDeviceId: null },
        },
      }),
      memberships: async () => (c.role
        ? { ok: true, memberships: [{ orgId: 'org-1', role: c.role, status: 'active', orgName: 'Org' }] }
        : { error: 'no', code: 'E_IDENTITY_CLOUD_REFUSED' }),
      devices: async () => ({
        ok: true,
        devices: c.devices.map((uid, i) => ({
          deviceRowId: `dev-${i + 1}`, userId: uid, installId: `install-${i + 1}`,
          deviceLabel: `Mac ${i}`, platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: false,
        })),
      }),
    });
    // eslint-disable-next-line no-await-in-loop
    const vm = await adapter.loadCloudTeamVM();
    assert.equal(vm.rosterScope, c.scope, `role=${c.role} devices=${c.devices.join(',')}`);
    assert.equal(vm.writerKnown, c.writerKnown, `writerKnown for role=${c.role}`);
  }
  delete globalThis.window;
});

test('defect 4 adapter: an inactive VM never claims org-wide sight of a roster it did not read', async () => {
  const { adapter } = await loadRenderer();
  const vm = adapter.inactiveCloudTeamVM();
  assert.equal(vm.rosterScope, 'unknown');
  assert.equal(vm.writerKnown, false);
});
