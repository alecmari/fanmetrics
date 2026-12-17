'use strict';

// ---------------------------------------------------------------------------
// GW-2 — A REVOKED TEAMMATE'S SYNC MUST NOT SAY "SYNCED".
//
// THE DEFECT, as measured in the GUI walkthrough
// (docs/alpha/verification/sync-rebuild/GUI-WALKTHROUGH-2026-08-10.md §GW-2):
// after the owner removed her, Zoe pressed *Sync now* and the app answered
//
//     SYNCED (ONE HALF SKIPPED)
//     Pull   0 received · 0 applied · 0 quarantined · 0 echoes skipped
//
// Every number in that receipt was true. The conclusion a reader draws from it
// was false. The pull is a PostgREST SELECT gated by row-level security, a
// suspended member is entitled to nothing, so the rows are filtered and the
// request succeeds with `[]` — byte-identical, to this engine, to "nothing new".
//
// The cloud has a purpose-built answer (`public.sync_identity_status`, migration
// 0007, SD-50) and the v2 sync path never called it. That is why the engine-level
// proof reported `membership_revoked` while the product did not: the proof used
// a probe the product did not use.
//
// WHAT THIS FILE PINS, END TO END:
//
//   §A  ONE mapping. `membership_revoked → revoked` is declared in exactly one
//       file in the repository. A second copy is a second definition of "removed
//       from the team", and the two would drift.
//   §B  The live caller. It POSTs the 0007 RPC with both arguments, carries no
//       secret into any message it emits, and turns every failure shape into a
//       plain-data fault that has no `state` — so a broken probe can never be
//       read as an answer.
//   §C  The driver. The eight server states, plus a ninth this build predates,
//       plus prototype keys, plus non-strings, plus three probe-failure shapes,
//       driven through the REAL composition. Only `membership_revoked` and
//       `device_revoked` refuse the cycle; everything else fails toward
//       "unresolved" and the cycle still runs.
//   §D  The renderer. A revoked cycle names the removal and shows NO counts. An
//       ACTIVE member's empty pull still says "Synced · 0 received" — proving
//       entitlement is not licence to alarm people. An unproven verdict may
//       never read as success and may never read as a removal.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { CODES, IDENTITY_VERDICT, makeSyncDriver } = require('../electron/v2/sync/sync-driver');
const {
  IDENTITY_STATE_VERDICTS,
  identityStateVerdict,
  identityStateOf,
} = require('../electron/team/identity-state');
const { makeCallIdentityStatus, IDENTITY_STATUS_RPC_NAME, isLiveCallFault } = require('../electron/v2/sync/live-callers');

const ROOT = path.resolve(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-2-'));
let dbCounter = 0;

const ORG_ID = 'org-green-door-0001';
const INSTALL_ID = '11111111-2222-3333-4444-555555555555';
const ADMIN_DEVICE = 'device-admin-writer-0001';
const URL_BASE = 'https://abcdefghijklmnopqrst.supabase.co';
const ANON_KEY = 'sb_publishable_GW2_0123456789';
const TOKEN = 'a-user-jwt-that-must-never-appear-in-a-message';

const OK_CONFIG = Object.freeze({
  ok: true, reason: 'ok', field: null, message: null,
  url: URL_BASE, anonKey: ANON_KEY, projectRef: 'abcdefghijklmnopqrst',
});

const PUSH_SUMMARY = Object.freeze({
  recovered: 0, batches: 1, reserved: 2, sent: 2, skipped: 0,
  acked: 2, retried: 0, deadLettered: 0, gatedByParent: 0, receipted: 2,
  watermark: 2, results: [],
});
// THE SHAPE AT THE HEART OF THE DEFECT: a pull that ran, succeeded, and applied
// nothing. For an entitled member this is "nothing new". For a revoked one it
// used to be the same sentence.
const EMPTY_PULL_SUMMARY = Object.freeze({
  batches: 1, received: 0, applied: 0, echoesSkipped: 0,
  quarantined: 0, noops: 0, outOfOrder: 0, newCursor: 4,
});

function freshDb() {
  dbCounter += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `gw2-${dbCounter}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  return db;
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

/**
 * A driver with all three seams scripted. `seen` records EVERY call, which is
 * how "no transport was touched" becomes an observation rather than a hope.
 *
 * `identity` is whatever the probe should answer: a 0007 body, a live-caller
 * fault, or a function (to throw).
 */
function driverWith(db, identity, over = {}) {
  const seen = { push: [], pull: [], identity: [], order: [] };
  const driver = makeSyncDriver({
    db,
    config: OK_CONFIG,
    getAccessToken: async () => TOKEN,
    settings: { teamSyncEnabled: false, teamAutoSyncEnabled: false },
    deviceId: ADMIN_DEVICE,
    adminWriterDeviceId: ADMIN_DEVICE,
    orgId: ORG_ID,
    installId: INSTALL_ID,
    now: () => '2026-08-10T08:05:00Z',
    drainImpl: async (handle, options) => {
      seen.push.push(options); seen.order.push('push'); return { ...PUSH_SUMMARY };
    },
    pullImpl: async (handle, options) => {
      seen.pull.push(options); seen.order.push('pull'); return { ...EMPTY_PULL_SUMMARY };
    },
    identityImpl: async (request) => {
      seen.identity.push(request); seen.order.push('identity');
      if (typeof identity === 'function') return identity(request);
      return identity;
    },
    ...over,
  });
  return { driver, seen };
}

async function runWith(identity, over = {}) {
  const db = freshDb();
  try {
    const { driver, seen } = driverWith(db, identity, over);
    const summary = await driver.runOnce();
    return { summary, seen };
  } finally {
    db.close();
  }
}

// ===========================================================================
// §A — ONE MAPPING, IN ONE FILE
// ===========================================================================

test('GW-2/A: the state→verdict mapping is declared in exactly ONE file', () => {
  // A structural claim, checked structurally. The rule this protects — only
  // `membership_revoked` and `device_revoked` mean revoked — is a statement
  // about the whole eight-state domain, and the first thing a second copy does
  // is disagree with the first about the ninth state.
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(path.join(ROOT, 'electron'));
  walk(path.join(ROOT, 'renderer'));

  const declarers = files.filter((f) => /membership_revoked\s*:\s*'revoked'/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(
    declarers.map((f) => path.relative(ROOT, f)),
    [path.join('electron', 'team', 'identity-state.js')],
    'the verdict table must live in exactly one file — a second copy is a second definition of "removed"',
  );
});

test('GW-2/A: both consumers read the shared table, and neither re-derives it', () => {
  const controller = fs.readFileSync(path.join(ROOT, 'electron', 'team', 'controller.js'), 'utf8');
  const driver = fs.readFileSync(path.join(ROOT, 'electron', 'v2', 'sync', 'sync-driver.js'), 'utf8');
  assert.match(controller, /require\('\.\/identity-state'\)/, 'the mesh controller must import the shared table');
  assert.match(driver, /require\('\.\.\/\.\.\/team\/identity-state'\)/, 'the v2 driver must import the shared table');
  for (const [name, src] of [['controller.js', controller], ['sync-driver.js', driver]]) {
    assert.doesNotMatch(src, /IDENTITY_STATE_VERDICTS\s*=\s*Object\.freeze\(\{/, `${name} re-declares the table`);
  }
});

test('GW-2/A: the shared table maps EXACTLY the two revoked states to revoked', () => {
  const revoked = Object.keys(IDENTITY_STATE_VERDICTS)
    .filter((state) => IDENTITY_STATE_VERDICTS[state] === 'revoked')
    .sort();
  assert.deepEqual(revoked, ['device_revoked', 'membership_revoked']);
  assert.equal(Object.keys(IDENTITY_STATE_VERDICTS).length, 8, '0007 answers with exactly eight states');
  assert.equal(identityStateVerdict('active'), IDENTITY_VERDICT.MEMBER);
  // Absence, garbage and prototype keys all fail toward unresolved.
  for (const bogus of ['org_dissolved', 'toString', 'constructor', '', 'REVOKED', 'membership_Revoked']) {
    assert.equal(identityStateVerdict(bogus), IDENTITY_VERDICT.UNRESOLVED, `state ${JSON.stringify(bogus)}`);
  }
  for (const notAString of [null, undefined, 42, {}, [], true, () => 'revoked']) {
    assert.equal(identityStateVerdict(notAString), IDENTITY_VERDICT.UNRESOLVED);
  }
});

test('GW-2/A: identityStateOf reads the scalar body AND the one-row array shape', () => {
  assert.equal(identityStateOf({ state: 'active' }), 'active');
  assert.equal(identityStateOf([{ state: 'membership_revoked' }]), 'membership_revoked');
  for (const nothing of [null, undefined, 'active', 42, [], {}, { state: '' }, { state: 7 }]) {
    assert.equal(identityStateOf(nothing), null, `${JSON.stringify(nothing)} carries no state`);
  }
});

// ===========================================================================
// §B — THE LIVE CALLER
// ===========================================================================

function fakeResponse({ status = 200, body = { state: 'active' }, text = null }) {
  return {
    status,
    json: async () => {
      if (text !== null) throw new Error('not json');
      return body;
    },
    text: async () => (text === null ? JSON.stringify(body) : text),
  };
}

function callerWith(fetchImpl, over = {}) {
  return makeCallIdentityStatus({
    config: OK_CONFIG,
    getAccessToken: async () => TOKEN,
    fetchImpl,
    ...over,
  });
}

test('GW-2/B: the probe POSTs the 0007 RPC with BOTH named arguments', async () => {
  const calls = [];
  const call = callerWith(async (url, init) => { calls.push({ url, init }); return fakeResponse({}); });

  const answer = await call({ orgId: ORG_ID, installId: INSTALL_ID });

  assert.deepEqual(answer, { state: 'active' }, 'the cloud body is handed back unreshaped');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${URL_BASE}/rest/v1/rpc/${IDENTITY_STATUS_RPC_NAME}`);
  assert.equal(IDENTITY_STATUS_RPC_NAME, 'sync_identity_status');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { p_org_id: ORG_ID, p_install_id: INSTALL_ID });
  assert.equal(calls[0].init.headers.apikey, ANON_KEY);
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
});

test('GW-2/B: a half-resolved identity is refused locally — no request is made', async () => {
  let requests = 0;
  const call = callerWith(async () => { requests += 1; return fakeResponse({}); });
  for (const request of [{ orgId: ORG_ID }, { installId: INSTALL_ID }, {}, null]) {
    const answer = await call(request);
    assert.equal(isLiveCallFault(answer), true, `${JSON.stringify(request)} must be a fault`);
    assert.equal(answer.code, 'E_LIVE_REQUEST_INVALID');
    assert.equal(answer.state, undefined, 'a fault must never carry a state');
  }
  assert.equal(requests, 0, 'a question the server cannot answer must not be asked');
});

test('GW-2/B: every failure shape becomes a stateless fault, never an answer', async () => {
  const cases = [
    ['network', async () => { throw new Error('ECONNRESET'); }, 'E_LIVE_NETWORK'],
    ['http 403 (E_IDENTITY_NO_SESSION)', async () => fakeResponse({ status: 403, body: { message: 'refused' } }), 'E_LIVE_HTTP_STATUS'],
    ['http 500', async () => fakeResponse({ status: 500, body: {} }), 'E_LIVE_HTTP_STATUS'],
    ['unparseable 2xx body', async () => fakeResponse({ status: 200, text: 'not json at all' }), 'E_LIVE_RESPONSE_UNREADABLE'],
  ];
  for (const [label, fetchImpl, code] of cases) {
    const answer = await callerWith(fetchImpl)({ orgId: ORG_ID, installId: INSTALL_ID });
    assert.equal(isLiveCallFault(answer), true, label);
    assert.equal(answer.code, code, label);
    // THE STRUCTURAL PART: a fault has no `state`, so the shared table reads it
    // as unresolved. There is no path from a broken probe to a verdict.
    assert.equal(identityStateOf(answer), null, `${label} must not look like an answer`);
    assert.equal(identityStateVerdict(identityStateOf(answer)), IDENTITY_VERDICT.UNRESOLVED, label);
  }
});

test('GW-2/B: no fault message carries the anon key or the access token', async () => {
  const leaky = async () => { throw new Error(`boom apikey=${ANON_KEY} bearer=${TOKEN}`); };
  const answer = await callerWith(leaky)({ orgId: ORG_ID, installId: INSTALL_ID });
  assert.equal(answer.code, 'E_LIVE_NETWORK');
  assert.ok(!answer.message.includes(ANON_KEY), 'the anon key leaked into a fault message');
  assert.ok(!answer.message.includes(TOKEN), 'the access token leaked into a fault message');
  assert.match(answer.message, /\[redacted\]/);

  // And a non-2xx body that echoes the credentials back at us.
  const echoing = async () => fakeResponse({ status: 401, text: `denied for ${TOKEN} with ${ANON_KEY}` });
  const httpFault = await callerWith(echoing)({ orgId: ORG_ID, installId: INSTALL_ID });
  assert.ok(!httpFault.message.includes(TOKEN));
  assert.ok(!httpFault.message.includes(ANON_KEY));
});

// ===========================================================================
// §C — THE DRIVER
// ===========================================================================

test('GW-2/C: THE DEFECT — a revoked member gets a refusal, not a receipt', async () => {
  const { summary, seen } = await runWith({ state: 'membership_revoked' });

  assert.equal(summary.identity.verdict, IDENTITY_VERDICT.REVOKED);
  assert.equal(summary.identity.state, 'membership_revoked');
  assert.equal(summary.identity.checked, true);

  // Both halves refused, with the code that names the reason.
  assert.equal(summary.push.outcome, 'skipped');
  assert.equal(summary.push.skipped, CODES.IDENTITY_REVOKED);
  assert.equal(summary.pull.outcome, 'skipped');
  assert.equal(summary.pull.skipped, CODES.IDENTITY_REVOKED);
  assert.match(summary.pull.detail, /revoked/);

  // AND NOTHING WAS ATTEMPTED. Not a push (which would spend retry budget
  // toward dead-lettering against a server that refuses every row), not a pull
  // (which would return the same empty page that started this defect).
  assert.deepEqual(seen.push, []);
  assert.deepEqual(seen.pull, []);
  assert.equal(seen.identity.length, 1);
});

test('GW-2/C: a revoked DEVICE is refused too, and says so in its own words', async () => {
  const { summary, seen } = await runWith({ state: 'device_revoked' });
  assert.equal(summary.identity.verdict, IDENTITY_VERDICT.REVOKED);
  assert.equal(summary.push.skipped, CODES.IDENTITY_REVOKED);
  assert.match(summary.pull.detail, /device_revoked/);
  assert.deepEqual(seen.order, ['identity'], 'no transport ran');
});

test('GW-2/C: an ACTIVE member\'s EMPTY pull still reports "nothing new"', async () => {
  // The counter-test, and the one that keeps this fix honest. If proving
  // entitlement turned every empty pull into a scare, the fix would be worse
  // than the defect.
  const { summary, seen } = await runWith({ state: 'active', device_id: 'dev-1', evidence_writer: true });

  assert.equal(summary.identity.verdict, IDENTITY_VERDICT.MEMBER);
  assert.equal(summary.identity.evidenceWriter, true);
  assert.equal(summary.push.outcome, undefined, 'the push half RAN');
  assert.equal(summary.pull.outcome, undefined, 'the pull half RAN');
  assert.equal(summary.pull.received, 0);
  assert.equal(summary.pull.applied, 0);
  assert.equal(seen.push.length, 1);
  assert.equal(seen.pull.length, 1);
});

test('GW-2/C: the probe runs FIRST, once, and is asked about this exact identity', async () => {
  const { summary, seen } = await runWith({ state: 'active' });
  assert.deepEqual(seen.order, ['identity', 'push', 'pull'], 'entitlement is established before either half');
  assert.equal(seen.identity.length, 1, 'exactly one probe per cycle');
  assert.deepEqual(seen.identity[0], { orgId: ORG_ID, installId: INSTALL_ID });
  assert.equal(summary.orgId, ORG_ID);
});

test('GW-2/C: all eight server states — only the two revoked ones refuse the cycle', async () => {
  const cases = [
    ['identity_unresolved', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['not_member', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['membership_revoked', IDENTITY_VERDICT.REVOKED, 'refused'],
    ['membership_inactive', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['seat_missing', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['device_not_enrolled', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['device_revoked', IDENTITY_VERDICT.REVOKED, 'refused'],
    ['active', IDENTITY_VERDICT.MEMBER, 'ran'],
    // A NINTH state, invented by a server migration this build predates.
    ['org_dissolved', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    // Prototype-inherited keys are not states.
    ['toString', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['constructor', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['valueOf', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    // Case games and near-misses are not the two revoked states.
    ['MEMBERSHIP_REVOKED', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
    ['membership_revoked ', IDENTITY_VERDICT.UNRESOLVED, 'ran'],
  ];

  const actual = {};
  for (const [state] of cases) {
    const { summary, seen } = await runWith({ state });
    actual[state] = [
      summary.identity.verdict,
      seen.pull.length === 0 && seen.push.length === 0 ? 'refused' : 'ran',
    ];
  }

  assert.deepEqual(
    actual,
    Object.fromEntries(cases.map(([state, verdict, disposition]) => [state, [verdict, disposition]])),
    'only explicit membership_revoked/device_revoked evidence may refuse a cycle as revoked',
  );
});

test('GW-2/C: a NON-STRING state is unresolved — never revoked, never member', async () => {
  for (const state of [null, undefined, 42, true, {}, ['membership_revoked']]) {
    const { summary, seen } = await runWith({ state });
    assert.equal(summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED, `state ${JSON.stringify(state)}`);
    assert.equal(summary.identity.state, null, 'an unreadable state is recorded as absent, not invented');
    assert.equal(summary.identity.code, CODES.IDENTITY_PROBE_FAILED);
    assert.equal(seen.pull.length, 1, 'an unreadable probe must not take a working device offline');
  }
});

test('GW-2/C: the three probe-FAILURE shapes all fail toward unresolved', async () => {
  // (1) the probe threw.
  const thrown = await runWith(() => { throw Object.assign(new Error('socket died'), { code: 'E_LIVE_NETWORK' }); });
  assert.equal(thrown.summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
  assert.equal(thrown.summary.identity.code, 'E_LIVE_NETWORK');
  assert.equal(thrown.summary.identity.checked, true);
  assert.equal(thrown.seen.pull.length, 1, 'a flaky probe must not be a self-inflicted outage');

  // (2) a plain-data live-caller fault (what the real caller returns).
  const fault = await runWith(Object.freeze({
    ok: false, liveCallFault: true, code: 'E_LIVE_HTTP_STATUS', message: 'the identity-status RPC answered HTTP 503', status: 503,
  }));
  assert.equal(fault.summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
  assert.equal(fault.summary.identity.code, 'E_LIVE_HTTP_STATUS');
  assert.equal(fault.summary.identity.state, null);

  // (3) a 2xx body with no state at all.
  const shapeless = await runWith({ ok: true });
  assert.equal(shapeless.summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
  assert.equal(shapeless.summary.identity.code, CODES.IDENTITY_PROBE_FAILED);

  // A HOSTILE body cannot smuggle a verdict past the table either.
  const hostile = await runWith({ state: 'active', verdict: 'member', revoked: false, evidence_writer: true });
  assert.equal(hostile.summary.identity.verdict, IDENTITY_VERDICT.MEMBER, 'a real active is still active');
  const forged = await runWith({ verdict: 'revoked', revoked: true });
  assert.equal(forged.summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED,
    'only the server\'s own `state` word decides; a body that asserts a verdict is not one');
});

test('GW-2/C: evidenceWriter is only ever true on active', async () => {
  for (const state of ['membership_revoked', 'device_revoked', 'not_member', 'seat_missing', 'org_dissolved']) {
    const { summary } = await runWith({ state, evidence_writer: true });
    assert.equal(summary.identity.evidenceWriter, false, `state ${state} must not carry a writer claim`);
  }
  const { summary } = await runWith({ state: 'active', evidence_writer: true });
  assert.equal(summary.identity.evidenceWriter, true);
});

test('GW-2/C: an unresolvable org/install is answered LOCALLY — no round trip', async () => {
  const { summary, seen } = await runWith({ state: 'active' }, { orgId: null });
  assert.deepEqual(seen.identity, [], 'a question whose answer the client already knows must not be asked');
  assert.equal(summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
  assert.equal(summary.identity.state, 'identity_unresolved');
  assert.equal(summary.identity.checked, false, 'the summary must not claim the server was asked');

  const noInstall = await runWith({ state: 'active' }, { installId: null });
  assert.deepEqual(noInstall.seen.identity, [], 'BOTH or NEITHER — a half identity is not a question');
  assert.equal(noInstall.summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
});

test('GW-2/C: EVERY runOnce return path carries an identity verdict', async () => {
  // The invariant that makes the renderer rule checkable. A consumer that has
  // to ask "did this summary come from a build that probes?" will guess, and
  // guessing green is the defect.
  const db = freshDb();
  try {
    const paths = {};

    // (a) no session — the earliest return in the function.
    const noSession = makeSyncDriver({
      db, config: OK_CONFIG, getAccessToken: async () => '', orgId: ORG_ID, installId: INSTALL_ID,
      drainImpl: async () => ({ ...PUSH_SUMMARY }), pullImpl: async () => ({ ...EMPTY_PULL_SUMMARY }),
      identityImpl: async () => ({ state: 'active' }),
    });
    paths.noSession = await noSession.runOnce();

    // (b) refused relay config — the second early return.
    const refused = makeSyncDriver({
      db, config: { ok: false, reason: 'missing', field: 'url' }, getAccessToken: async () => TOKEN,
      orgId: ORG_ID, installId: INSTALL_ID,
    });
    paths.configRefused = await refused.runOnce();

    // (c) + (d) the two full paths.
    const { driver: revoked } = driverWith(db, { state: 'device_revoked' });
    paths.revoked = await revoked.runOnce();
    const { driver: healthy } = driverWith(db, { state: 'active' });
    paths.healthy = await healthy.runOnce();

    for (const [name, summary] of Object.entries(paths)) {
      assert.ok(summary.identity && typeof summary.identity === 'object', `${name} carries no identity verdict`);
      assert.ok(
        [IDENTITY_VERDICT.MEMBER, IDENTITY_VERDICT.REVOKED, IDENTITY_VERDICT.UNRESOLVED].includes(summary.identity.verdict),
        `${name} verdict ${summary.identity.verdict}`,
      );
    }
    assert.equal(paths.noSession.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
    assert.equal(paths.noSession.identity.checked, false);
    assert.equal(paths.configRefused.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
    assert.equal(paths.configRefused.identity.checked, false);
    // The live caller's OWN refusal code, passed through unchanged — the driver
    // records why it could not ask rather than restating it in its own words.
    assert.equal(paths.configRefused.identity.code, 'E_LIVE_CONFIG_REFUSED');
    assert.equal(paths.revoked.identity.verdict, IDENTITY_VERDICT.REVOKED);
    assert.equal(paths.healthy.identity.verdict, IDENTITY_VERDICT.MEMBER);
  } finally {
    db.close();
  }
});

test('GW-2/C: a refused config asks nothing — the probe needs a cloud to ask', async () => {
  const db = freshDb();
  try {
    let asked = 0;
    const driver = makeSyncDriver({
      db,
      config: { ok: false, reason: 'placeholder', field: 'anonKey' },
      getAccessToken: async () => TOKEN,
      orgId: ORG_ID,
      installId: INSTALL_ID,
      // NOT scripted: the live caller is the one that must refuse to build.
      fetchImpl: () => { asked += 1; throw new Error('GW-2: a config-refused device must not reach the network'); },
    });
    const summary = await driver.runOnce();
    assert.equal(asked, 0);
    assert.equal(summary.push.skipped, 'E_LIVE_CONFIG_REFUSED');
    assert.equal(summary.identity.verdict, IDENTITY_VERDICT.UNRESOLVED);
    assert.equal(summary.identity.checked, false);
  } finally {
    db.close();
  }
});

// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/{engine-adapter,engine-view}.js (deleted runtime orphan)
