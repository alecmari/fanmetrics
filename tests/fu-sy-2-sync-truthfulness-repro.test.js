'use strict';

// FU-SY-2 — failing reproductions only.
//
// These cases pin the observable distinctions the legacy relay currently
// erases: an authenticated empty result is not revocation evidence, answered
// schema-contract failures are terminal rather than offline, and automatic
// sync must suspend (without becoming permanently wedged) after a terminal or
// hung attempt.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const { CHANNELS } = require('../electron/ipc-contract');
const { createTeamController } = require('../electron/team/controller');
const { createAmbientSync } = require('../electron/team/ambient-sync');
const { registerTeamHandlers } = require('../electron/team/ipc-handlers');
const { encryptBlob, generateDeviceKeys } = require('../electron/shared/device-crypto');
// FU-SY-4: the retired snapshot engine is deleted, so the controller now takes
// its transport as an injected seam that no production path can supply. Every
// controller below that must actually RUN a sync cycle — to exercise the
// surviving orchestration these tests pin (coalescing, the ambient watchdog,
// abandonment fencing, the FIFO settings tail) — injects this hermetic stand-in.
// The behavioural assertions are unchanged; only the plumbing beneath them is.
const { createLegacySyncTransport } = require('./helpers/legacy-sync-transport');
const legacySyncTransport = createLegacySyncTransport();

const T1 = '2026-06-28T11:00:00.000Z';
const TERMINAL_PROTOCOL = 'E_SYNC_LEGACY_PROTOCOL';
const TERMINAL_PROTOCOL_COPY = 'Legacy team sync is unavailable because its retired transport is not supported by this build.';
const IDENTITY_UNRESOLVED = 'E_TEAM_IDENTITY_UNRESOLVED';
const REVOKED = 'E_TEAM_REVOKED';

function seedPairedDb({ orgId, ownerKeys, includeRemote = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (name TEXT PRIMARY KEY);
    INSERT INTO schema_migrations (name) VALUES ('034_mesh_freshness.sql');
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY, owner_peer_id TEXT, epoch INTEGER,
      created_at TEXT, updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY, peer_id TEXT, org_id TEXT,
      device_label TEXT, paired_at TEXT
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY, org_id TEXT, device_label TEXT,
      last_seen_at TEXT, first_seen_at TEXT, is_current_member INTEGER,
      revoked_at TEXT, payload_json TEXT
    );
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL,
      platform_key TEXT NOT NULL, base_platform TEXT NOT NULL,
      external_post_id TEXT NOT NULL, canonical_key TEXT NOT NULL,
      caption TEXT, indexed_at TEXT NOT NULL, deleted_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}', origin_peer_id TEXT,
      sync_updated_at TEXT, sync_synced_at TEXT,
      UNIQUE(account_id, platform_key, external_post_id), UNIQUE(canonical_key)
    );
  `);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)').run('acct-1', 'Artist');
  db.prepare(`
    INSERT INTO mesh_org
      (org_id, owner_peer_id, epoch, created_at, updated_at, payload_json)
    VALUES (?, ?, 1, ?, ?, ?)
  `).run(orgId, ownerKeys.deviceId, T1, T1, JSON.stringify({ orgName: 'Fixture org' }));
  db.prepare(`
    INSERT INTO sync_local_identity
      (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', ?, ?, 'Owner Mac', ?)
  `).run(ownerKeys.deviceId, orgId, T1);
  db.prepare(`
    INSERT INTO sync_peers
      (peer_id, org_id, device_label, last_seen_at, first_seen_at,
       is_current_member, revoked_at, payload_json)
    VALUES (?, ?, 'Owner Mac', ?, ?, 1, NULL, ?)
  `).run(ownerKeys.deviceId, orgId, T1, T1, JSON.stringify({ role: 'owner' }));
  if (includeRemote) {
    db.prepare(`
      INSERT INTO sync_peers
        (peer_id, org_id, device_label, last_seen_at, first_seen_at,
         is_current_member, revoked_at, payload_json)
      VALUES ('remote-device', ?, 'Remote Mac', ?, ?, 1, NULL, ?)
    `).run(orgId, T1, T1, JSON.stringify({
      role: 'peer',
      userId: 'remote-user',
      orgPeerId: 'remote-org-peer',
    }));
  }
  return db;
}

function makeController({
  orgId = 'org-fu-sy-2',
  ownerKeys = generateDeviceKeys('Owner Mac'),
  db = seedPairedDb({ orgId, ownerKeys }),
  relay,
  supabase,
  app = null,
  // FU-SY-7 / FC-9. ('team','cloudIdentity') is the NEW-schema entry the in-app
  // identity flow writes and the ONLY source `resolveSyncWiring` takes `orgId`
  // from. Absent by default, which is exactly the un-enrolled state every
  // pre-existing case in this file runs in — so those cases still exercise the
  // zero-argument fallback, unchanged.
  cloudIdentity = null,
  settingsPatch = null,
} = {}) {
  const settings = { teamSyncEnabled: true, teamAutoSyncEnabled: true, ...(settingsPatch || {}) };
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace !== 'team') return null;
      if (key === 'session') {
        return { orgId, orgPeerId: 'owner-org-peer', authState: 'signed-in' };
      }
      if (key === 'cloudIdentity') return cloudIdentity;
      if (key === 'authSession') {
        return {
          userId: 'owner-user',
          access_token: 'fixture-access',
          refresh_token: 'fixture-refresh',
        };
      }
      return null;
    },
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ownerKeys,
    getActiveEpoch: () => 1,
    getDek: () => Buffer.alloc(32, 7),
    putDek: async () => {},
    setActiveEpoch: async () => {},
    // FU-SY-7: present so `unpair()` clears its capability preflight and can
    // reach the code under test. Nothing else in this file calls unpair.
    clearAll: () => {},
  };
  const controller = createTeamController({
    app,
    secretStore,
    deps: {
      store: {
        loadSettings: () => ({ ...settings }),
        savePartialSettings: async (patch) => Object.assign(settings, patch),
      },
      getDbSafe: () => db,
      deviceKeyStore,
      relay,
      legacySyncTransport,
      supabase,
      now: () => Date.parse(T1),
    },
  });
  return { controller, db, ownerKeys };
}

function failingRelay(error) {
  return {
    async publishDelta() { throw error; },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
}

// `rpcHandler(callIndex, args)` — when supplied, it decides each answer and may
// THROW to model a transport failure (ECONNRESET) rather than an `{ error }`
// response. The two are different code paths in the controller and are pinned
// separately below.
function identitySupabase({ state, orgRows, payload = null, rpcCalls = null, rpcHandler = null }) {
  const session = {
    user: { id: 'owner-user' },
    access_token: 'fixture-access',
    refresh_token: 'fixture-refresh',
  };
  return {
    auth: {
      setSession: async () => ({ data: { session }, error: null }),
      getSession: async () => ({ data: { session }, error: null }),
    },
    // The resolved contract is sync_identity_status. A successful-but-empty
    // legacy org probe still has to fail closed as identity-unresolved; it may
    // never manufacture a revoked verdict.
    //
    // FU-SY-7: the fixture now also RECORDS the arguments, because "which
    // identity did the client ask about" is itself part of the contract (FC-9).
    rpc: async (name, args) => {
      assert.equal(name, 'sync_identity_status');
      const callIndex = rpcCalls ? rpcCalls.length : 0;
      if (rpcCalls) rpcCalls.push(args);
      if (rpcHandler) return rpcHandler(callIndex, args);
      return { data: payload || { state }, error: null };
    },
    from: (table) => ({
      select: () => ({
        eq: () => ({
          limit: async () => (table === 'orgs'
            ? { data: orgRows, error: null }
            : { data: [], error: null }),
        }),
      }),
    }),
  };
}

async function captureError(run) {
  try {
    await run();
    return null;
  } catch (err) {
    return err;
  }
}

test('FU-SY-2: authenticated successful empty membership is identity-unresolved, never revoked', async () => {
  const storageFailure = Object.assign(
    new Error('legacy mesh storage object is unavailable'),
    { code: 'PGRST205' },
  );
  const { controller, db } = makeController({
    relay: failingRelay(storageFailure),
    supabase: identitySupabase({ state: 'identity_unresolved', orgRows: [] }),
  });
  try {
    const err = await captureError(() => controller.syncNow());
    assert.deepEqual(
      {
        code: err && err.code,
        revoked: err && err.code === REVOKED,
        originalFailurePreserved: !!(err && err.cause === storageFailure),
      },
      {
        code: IDENTITY_UNRESOLVED,
        revoked: false,
        originalFailurePreserved: true,
      },
      'HTTP 200 plus [] is absence, not explicit revocation evidence',
    );
  } finally {
    db.close();
  }
});

// FU-SY-7 widens this case list from the six states the client could observe
// before migration 0007 to the EIGHT the server now returns, plus a ninth
// synthetic case for a state this build has never heard of. Nothing is relaxed:
// every pre-existing row keeps its exact expected code, and the two additions to
// the REVOKED column ('revoked device') are the second of the two states the
// server documents as explicit revocation evidence.
test('FU-SY-7: eight identity states reserve E_TEAM_REVOKED for explicit revoked or suspended evidence', async () => {
  const cases = [
    ['stale org', 'identity_unresolved', [], IDENTITY_UNRESOLVED],
    ['not member', 'not_member', [], IDENTITY_UNRESOLVED],
    ['suspended membership', 'membership_revoked', [], REVOKED],
    ['revoked membership', 'membership_revoked', [], REVOKED],
    ['inactive membership', 'membership_inactive', [], IDENTITY_UNRESOLVED],
    ['missing seat', 'seat_missing', [], IDENTITY_UNRESOLVED],
    ['unenrolled device', 'device_not_enrolled', [], IDENTITY_UNRESOLVED],
    ['revoked device', 'device_revoked', [], REVOKED],
    ['active identity', 'active', [{ id: 'org-fu-sy-2' }], TERMINAL_PROTOCOL],
    // A NINTH state, invented by a future server migration this build predates.
    // Unknown must fail toward unresolved — the user is asked to reconnect, not
    // told they were removed from a team they may still belong to.
    ['unknown future state', 'org_dissolved', [], IDENTITY_UNRESOLVED],
    // Prototype-inherited keys are not states. `toString` resolves to a truthy
    // function on a plain object, so a lookup without an own-property guard
    // would compare a Function against 'revoked' — safe by accident, not by
    // construction. Pinned so it stays safe by construction.
    ['prototype key as state', 'toString', [], IDENTITY_UNRESOLVED],
    ['constructor as state', 'constructor', [], IDENTITY_UNRESOLVED],
  ];
  const actual = {};

  for (const [label, state, orgRows] of cases) {
    const protocolFailure = Object.assign(
      new Error(`legacy protocol failed for ${label}`),
      { code: 'PGRST205' },
    );
    const { controller, db } = makeController({
      relay: failingRelay(protocolFailure),
      supabase: identitySupabase({ state, orgRows }),
    });
    try {
      const err = await captureError(() => controller.syncNow());
      actual[label] = err && err.code || null;
    } finally {
      db.close();
    }
  }

  assert.deepEqual(
    actual,
    Object.fromEntries(cases.map(([label, , , expected]) => [label, expected])),
    'only explicit membership_revoked/device_revoked evidence may become E_TEAM_REVOKED',
  );
});

// ── FU-SY-7 / FC-9 — WHICH identity the client asks about ────────────────────

async function probeIdentity(options) {
  const rpcCalls = [];
  const protocolFailure = Object.assign(
    new Error('legacy protocol failed'),
    { code: 'PGRST205' },
  );
  const { controller, db, ownerKeys } = makeController({
    ...options,
    relay: failingRelay(protocolFailure),
    supabase: identitySupabase({
      state: options && options.state || 'identity_unresolved',
      payload: options && options.payload || null,
      orgRows: [],
      rpcCalls,
    }),
  });
  try {
    const err = await captureError(() => controller.syncNow());
    return { rpcCalls, err, status: controller.getStatus(), ownerKeys };
  } finally {
    db.close();
  }
}

test('FU-SY-7: an un-enrolled device still calls sync_identity_status safely, with no identity arguments', async () => {
  // No ('team','cloudIdentity') entry, so the sync wiring resolves no org. The
  // call must still HAPPEN — 0007 gives both parameters DEFAULT NULL precisely
  // so this request is answerable rather than PGRST202 — and it must carry the
  // empty argument object, which is byte-identical to the zero-argument call
  // supabase-js has always sent.
  const { rpcCalls, err } = await probeIdentity({ state: 'identity_unresolved' });
  assert.equal(rpcCalls.length, 1, 'the zero-argument fallback must still ask the server');
  assert.deepEqual(rpcCalls[0], {}, 'no resolvable identity means no invented arguments');
  assert.equal(err && err.code, IDENTITY_UNRESOLVED);
  assert.notEqual(err && err.code, REVOKED, 'an unresolved identity is never a removal');
});

test('FU-SY-7: an enrolled device passes the sync engine\'s own org id and install id', async () => {
  const { rpcCalls, ownerKeys } = await probeIdentity({
    state: 'active',
    cloudIdentity: { orgId: 'org-cloud-1', uid: 'owner-user', installId: 'ignored-by-derivation' },
  });
  assert.deepEqual(
    rpcCalls[0],
    { p_org_id: 'org-cloud-1', p_install_id: ownerKeys.deviceId },
    'the args come from resolveSyncWiring — org from cloudIdentity, install id defaulting to the mesh device id',
  );
});

test('FU-SY-7: a pinned syncInstallId is the install id asked about, matching the sync engine', async () => {
  // resolveSyncWiring lets an owner pin an install id distinct from the mesh
  // device id. If this probe used the device id anyway it would be asking about
  // a DIFFERENT devices row than the one the sync engine publishes under, and
  // could report device_not_enrolled for a perfectly enrolled device.
  const { rpcCalls } = await probeIdentity({
    state: 'active',
    cloudIdentity: { orgId: 'org-cloud-1', uid: 'owner-user' },
    settingsPatch: { syncInstallId: 'install-pinned-7' },
  });
  assert.deepEqual(rpcCalls[0], { p_org_id: 'org-cloud-1', p_install_id: 'install-pinned-7' });
});

test('FU-SY-7: a stale legacy pairing org id is never sent as the identity being asked about', async () => {
  // ('team','session').orgId is 'org-fu-sy-2' in this fixture — the RETIRED
  // relay entry. Sending it would ask about an org id that means nothing to
  // public.org_members, and the honest answer to a wrong key (`not_member`)
  // would read as a removal-shaped state for a device that never left.
  const { rpcCalls } = await probeIdentity({ state: 'identity_unresolved' });
  assert.deepEqual(rpcCalls[0], {});
  assert.ok(
    !JSON.stringify(rpcCalls[0]).includes('org-fu-sy-2'),
    'the legacy pairing org id must not leak into the identity question',
  );
});

test('FU-SY-7: evidence_writer from an active identity is surfaced in the reported status', async () => {
  const { status } = await probeIdentity({
    cloudIdentity: { orgId: 'org-cloud-1', uid: 'owner-user' },
    payload: { state: 'active', device_id: 'device-row-1', evidence_writer: true },
  });
  assert.deepEqual(
    { state: status.identityState, deviceId: status.identityDeviceId, writer: status.evidenceWriter },
    { state: 'active', deviceId: 'device-row-1', writer: true },
  );
});

test('FU-SY-7: a non-writer active identity reports evidenceWriter false, not absent-and-hopeful', async () => {
  const { status } = await probeIdentity({
    cloudIdentity: { orgId: 'org-cloud-1', uid: 'owner-user' },
    payload: { state: 'active', device_id: 'device-row-2', evidence_writer: false },
  });
  assert.deepEqual(
    { state: status.identityState, deviceId: status.identityDeviceId, writer: status.evidenceWriter },
    { state: 'active', deviceId: 'device-row-2', writer: false },
  );
});

test('FU-SY-7: a non-active state carries no writer claim and no device id', async () => {
  // 0007 returns device_id/evidence_writer on `active` and on no other state, so
  // a client that read them optimistically would be reading absence as a value.
  const { status } = await probeIdentity({
    cloudIdentity: { orgId: 'org-cloud-1', uid: 'owner-user' },
    payload: { state: 'seat_missing' },
  });
  assert.deepEqual(
    { state: status.identityState, deviceId: status.identityDeviceId, writer: status.evidenceWriter },
    { state: 'seat_missing', deviceId: null, writer: false },
  );
});

// ── FU-SY-7 fix round — the recorded observation must not outlive its truth ──
//
// `lastIdentityStatus` is the ONLY field in the status snapshot that is a cached
// remote answer rather than a local read, so it is the only one that can go
// stale without anything else changing. There are four ways it must be dropped,
// they are four separate lines in the controller, and each of the tests below
// fails if ITS line alone is deleted — verified by deleting each one in turn.
// Without that, a deleted clear is silent: the whole suite stayed green when the
// unpair clear and the error-response clear were each removed on their own.

const ACTIVE_WRITER = Object.freeze({ state: 'active', device_id: 'device-row-1', evidence_writer: true });
const ENROLLED_IDENTITY = Object.freeze({ orgId: 'org-cloud-1', uid: 'owner-user' });

// A controller that has ALREADY observed itself as the live evidence writer.
// Every test below starts from that state and then tries to make it a lie.
function writerObservingController({ rpcHandler = null } = {}) {
  const rpcCalls = [];
  const protocolFailure = Object.assign(
    new Error('legacy protocol failed'),
    { code: 'PGRST205' },
  );
  const { controller, db } = makeController({
    cloudIdentity: ENROLLED_IDENTITY,
    relay: failingRelay(protocolFailure),
    supabase: identitySupabase({
      state: 'active',
      orgRows: [],
      rpcCalls,
      rpcHandler: rpcHandler || (() => ({ data: { ...ACTIVE_WRITER }, error: null })),
    }),
  });
  return { controller, db, rpcCalls };
}

function writerClaim(status) {
  return { state: status.identityState, writer: status.evidenceWriter };
}

async function observeAsWriter(controller) {
  const err = await captureError(() => controller.syncNow());
  assert.deepEqual(
    writerClaim(controller.getStatus()),
    { state: 'active', writer: true },
    'precondition: the controller must actually hold a live writer claim before we try to invalidate it',
  );
  return err;
}

test('FU-SY-7: unpair drops the recorded writer claim — a departed device claims nothing', async () => {
  const { controller, db } = writerObservingController();
  try {
    await observeAsWriter(controller);
    // May end in E_TEAM_UNPAIR_PARTIAL depending on which fixture store gives
    // out; the clear happens before any of that, which is the point.
    await captureError(() => controller.unpair());
    assert.deepEqual(
      writerClaim(controller.getStatus()),
      { state: null, writer: false },
      'a device that left the team must not keep reporting itself as its org\'s live evidence writer',
    );
  } finally {
    db.close();
  }
});

test('FU-SY-7: signOut drops the recorded writer claim, in the status it emits', async () => {
  const { controller, db } = writerObservingController();
  try {
    await observeAsWriter(controller);
    // Asserted on the RETURNED status, which is the EMITTED one. That pins the
    // placement as well as the presence: a clear that ran after the snapshot
    // would still hand the renderer `authState:'signed-out'` next to
    // `evidenceWriter:true`.
    // (`authState` is deliberately NOT asserted: this file's secretStore fake is
    // static and keeps answering with an authSession after `clear()`, so it
    // would be a statement about the fixture. The writer claim is real state
    // held by the controller itself, which is what this pins.)
    const emitted = await controller.signOut();
    assert.deepEqual(
      writerClaim(emitted),
      { state: null, writer: false },
      'the observation was made AS the account that just signed out; it dies with the session',
    );
    assert.deepEqual(writerClaim(controller.getStatus()), { state: null, writer: false });
  } finally {
    db.close();
  }
});

test('FU-SY-7: an {error} response from the probe drops the recorded writer claim', async () => {
  const { controller, db } = writerObservingController({
    rpcHandler: (callIndex) => (callIndex === 0
      ? { data: { ...ACTIVE_WRITER }, error: null }
      : { data: null, error: { message: 'the relay refused the status call', code: 'PGRST301' } }),
  });
  try {
    await observeAsWriter(controller);
    const err = await captureError(() => controller.syncNow());
    // The `{ error }` branch — distinct from the throw path below, and asserted
    // by its OWN verdict so this test cannot pass by accidentally exercising it.
    assert.equal(err && err.code, IDENTITY_UNRESOLVED);
    assert.deepEqual(
      writerClaim(controller.getStatus()),
      { state: null, writer: false },
      'a refused probe is not a confirmation of the previous answer',
    );
  } finally {
    db.close();
  }
});

test('FU-SY-7: a THROWING probe (transport failure) drops the recorded writer claim too', async () => {
  const { controller, db } = writerObservingController({
    rpcHandler: (callIndex) => {
      if (callIndex === 0) return { data: { ...ACTIVE_WRITER }, error: null };
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    },
  });
  try {
    await observeAsWriter(controller);
    const err = await captureError(() => controller.syncNow());
    // A throw lands in the catch, whose verdict is 'unknown' — so the ORIGINAL
    // relay failure is classified and surfaces as terminal, NOT as
    // identity-unresolved. Asserting that here proves this case really did take
    // the throw path and not the `{ error }` path pinned above.
    assert.equal(err && err.code, TERMINAL_PROTOCOL);
    assert.deepEqual(
      writerClaim(controller.getStatus()),
      { state: null, writer: false },
      'a probe that never completed cannot vouch for a writer claim it did not re-verify',
    );
  } finally {
    db.close();
  }
});

test('FU-SY-7: a never-probed controller reports no identity state and no writer claim', async () => {
  const { controller, db } = makeController({ supabase: identitySupabase({ state: 'active', orgRows: [] }) });
  try {
    const status = controller.getStatus();
    assert.deepEqual(
      { state: status.identityState, deviceId: status.identityDeviceId, writer: status.evidenceWriter },
      { state: null, deviceId: null, writer: false },
      'an unobserved identity is null, never inferred from local pairing state',
    );
  } finally {
    db.close();
  }
});

function resultChain(result) {
  const chain = {
    insert: () => chain,
    update: () => chain,
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    single: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

function schemaError(code) {
  return {
    message: `legacy relay schema contract missing (${code})`,
    details: 'fixture schema mismatch',
    hint: null,
    code,
  };
}

function schemaFailureClient(code, { approvalJoiner = null } = {}) {
  const error = schemaError(code);
  const auth = {
    setSession: async () => ({ data: {}, error: null }),
    getSession: async () => ({ data: { session: null }, error: null }),
  };
  return {
    auth,
    from(table) {
      if (approvalJoiner && table === 'org_join_requests') {
        return resultChain({
          data: [{
            id: 'join-request-1',
            requester_uid: 'joiner-user',
            requester_pubkey: JSON.stringify({
              deviceId: approvalJoiner.deviceId,
              signPub: approvalJoiner.signPub,
              sealPub: approvalJoiner.sealPub,
            }),
            device_label: 'Joiner Mac',
            status: 'pending',
          }],
          error: null,
        });
      }
      return resultChain({ data: null, error });
    },
    rpc: () => resultChain({ data: null, error }),
  };
}

// A relay that answers every request successfully and refuses nothing. Before
// FU-SY-4 this client would have carried the owner ceremony all the way through;
// see the test below for why it now matters.
function healthyClient({ approvalJoiner = null } = {}) {
  const auth = {
    setSession: async () => ({ data: {}, error: null }),
    getSession: async () => ({ data: { session: { user: { id: 'owner-user' } } }, error: null }),
  };
  return {
    auth,
    from(table) {
      if (approvalJoiner && table === 'org_join_requests') {
        return resultChain({
          data: [{
            id: 'join-request-1',
            requester_uid: 'joiner-user',
            requester_pubkey: JSON.stringify({
              deviceId: approvalJoiner.deviceId,
              signPub: approvalJoiner.signPub,
              sealPub: approvalJoiner.sealPub,
            }),
            device_label: 'Joiner Mac',
            status: 'pending',
          }],
          error: null,
        });
      }
      return resultChain({ data: [], error: null });
    },
    rpc: () => resultChain({ data: [], error: null }),
  };
}

// `relayHealth` is either 'healthy' or a PostgREST/Postgres error code.
async function errorAtOwnerSite(site, relayHealth) {
  const ownerKeys = generateDeviceKeys(`Owner ${site}`);
  const joinerKeys = generateDeviceKeys(`Joiner ${site}`);
  const orgId = `org-${site}-${relayHealth}`;
  let db = null;
  if (site === 'revokeMember') {
    db = seedPairedDb({ orgId, ownerKeys, includeRemote: true });
  }
  const approvalJoiner = site === 'approveJoin' ? joinerKeys : null;
  const { controller } = makeController({
    orgId,
    ownerKeys,
    db,
    relay: {},
    supabase: relayHealth === 'healthy'
      ? healthyClient({ approvalJoiner })
      : schemaFailureClient(relayHealth, { approvalJoiner }),
  });
  try {
    let err;
    if (site === 'createInvite') err = await captureError(() => controller.createInvite());
    if (site === 'listJoinRequests') err = await captureError(() => controller.listJoinRequests());
    if (site === 'approveJoin') {
      err = await captureError(() => controller.approveJoin({ joinRequestId: 'join-request-1' }));
    }
    if (site === 'revokeMember') {
      err = await captureError(() => controller.revokeMember('remote-device'));
    }
    return err && err.code || null;
  } finally {
    if (db) db.close();
  }
}

// FU-SY-4 REWROTE THIS TEST (see the unit report). It was
// 'every owner relay entry maps PostgREST schema-contract errors to a terminal
// protocol code', and it swept only FAILING relays. Once the excision made all
// four entries throw before touching a relay at all, that sweep stopped
// discriminating: the assertion passed identically with a perfectly healthy
// relay, so it could no longer tell the terminal refusal apart from a ceremony
// that had been quietly restored.
//
// The replacement asserts the strictly STRONGER post-excision truth: these four
// entries are terminal REGARDLESS OF RELAY HEALTH. The healthy column is the
// discriminating one — if any entry ever reaches a relay and succeeds again, it
// returns null there and this fails. The failing columns are retained unchanged
// so W1's original guarantee (an answered schema mismatch is never E_TEAM_OFFLINE)
// is still pinned by the same test.
test('FU-SY-2 / FU-SY-4: every owner relay entry is terminal regardless of relay health', async () => {
  const sites = ['revokeMember', 'createInvite', 'listJoinRequests', 'approveJoin'];
  const relayStates = ['healthy', 'PGRST204', 'PGRST205', '42P01', '42501'];
  const actual = {};

  for (const site of sites) {
    actual[site] = {};
    for (const relayHealth of relayStates) {
      actual[site][relayHealth] = await errorAtOwnerSite(site, relayHealth);
    }
  }

  const expectedByState = Object.fromEntries(relayStates.map((state) => [state, TERMINAL_PROTOCOL]));
  assert.deepEqual(
    actual,
    Object.fromEntries(sites.map((site) => [site, expectedByState])),
    'the retired owner ceremony is deleted: every entry raises E_SYNC_LEGACY_PROTOCOL whether the relay '
    + 'answers cleanly or refuses with a schema-contract error — never E_TEAM_OFFLINE, and never success',
  );
});

function makeVirtualClock() {
  let now = 0;
  let id = 0;
  const timers = new Map();

  function handleFor(timerId) {
    return { id: timerId, unref() {} };
  }

  function setTimeoutFn(fn, delay = 0) {
    const timerId = ++id;
    timers.set(timerId, {
      fn,
      due: now + Math.max(0, Number(delay) || 0),
      period: null,
    });
    return handleFor(timerId);
  }

  function clearTimeoutFn(handle) {
    if (handle && handle.id) timers.delete(handle.id);
  }

  function setIntervalFn(fn, delay = 0) {
    const timerId = ++id;
    const period = Math.max(1, Number(delay) || 1);
    timers.set(timerId, { fn, due: now + period, period });
    return handleFor(timerId);
  }

  function clearIntervalFn(handle) {
    if (handle && handle.id) timers.delete(handle.id);
  }

  async function drain() {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  }

  async function advanceBy(durationMs) {
    const target = now + durationMs;
    let fired = 0;
    while (true) {
      let nextId = null;
      let nextDue = Infinity;
      for (const [timerId, timer] of timers) {
        if (timer.due < nextDue) {
          nextId = timerId;
          nextDue = timer.due;
        }
      }
      if (nextId === null || nextDue > target) break;
      if (++fired > 20_000) throw new Error('virtual timer runaway');
      now = nextDue;
      const timer = timers.get(nextId);
      if (!timer) continue;
      if (timer.period === null) timers.delete(nextId);
      else timer.due += timer.period;
      timer.fn();
      await drain();
    }
    now = target;
    await drain();
  }

  return {
    setTimeoutFn,
    clearTimeoutFn,
    setIntervalFn,
    clearIntervalFn,
    advanceBy,
  };
}

function terminalController({ generation = 1 } = {}) {
  let attempts = 0;
  let identityGeneration = generation;
  let mode = 'terminal';
  const listeners = new Set();

  function emit(event) {
    for (const listener of listeners) listener(event);
  }

  async function syncNow() {
    attempts += 1;
    if (mode === 'terminal') {
      const err = Object.assign(new Error('retired legacy protocol'), {
        code: TERMINAL_PROTOCOL,
      });
      emit({ type: 'error', code: err.code });
      throw err;
    }
    emit({ type: 'sync' });
    return { pushed: {}, pulled: {} };
  }

  return {
    controller: {
      getStatus: () => ({
        enabled: true,
        authState: 'signed-in',
        identityGeneration,
      }),
      syncNow,
      onEvent(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    syncNow,
    attempts: () => attempts,
    setGeneration: (value) => { identityGeneration = value; },
    setMode: (value) => { mode = value; },
  };
}

test('FU-SY-2: terminal ambient suspension survives a fake 50 hours with one attempt and one surfaced event', async () => {
  const clock = makeVirtualClock();
  const ctrl = terminalController();
  const surfaced = [];
  const logs = { info: [], warn: [] };
  ctrl.controller.onEvent((event) => surfaced.push(event));
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 60_000,
    intervalMs: 30 * 60_000,
    captureDebounceMs: 20_000,
    logger: {
      debug() {},
      info: (...args) => logs.info.push(args),
      warn: (...args) => logs.warn.push(args),
      error() {},
    },
    ...clock,
  });

  ambient.start();
  await clock.advanceBy(50 * 60 * 60_000);
  ambient.stop();

  assert.deepEqual(
    {
      attempts: ctrl.attempts(),
      surfacedTerminalEvents: surfaced.filter(
        (event) => event.type === 'error' && event.code === TERMINAL_PROTOCOL,
      ).length,
      infoLogs: logs.info.length,
      warningLogs: logs.warn.length,
    },
    {
      attempts: 1,
      surfacedTerminalEvents: 1,
      infoLogs: 0,
      warningLogs: 1,
    },
    'a terminal code must latch automatic boot/interval/capture sync for this identity generation',
  );
});

test('FU-SY-2: terminal latch releases on identity-generation change, not elapsed time', async () => {
  const clock = makeVirtualClock();
  const ctrl = terminalController({ generation: 11 });
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 30 * 60_000,
    ...clock,
  });

  ambient.start();
  await clock.advanceBy(1);
  await clock.advanceBy(30 * 60_000);
  ctrl.setGeneration(12);
  await clock.advanceBy(30 * 60_000);
  await clock.advanceBy(30 * 60_000);
  ambient.stop();

  assert.equal(
    ctrl.attempts(),
    2,
    'time alone stays suspended; one identity-generation change permits one new terminal attempt',
  );
});

test('FU-SY-2: an explicit successful manual retry releases the terminal ambient latch', async () => {
  const clock = makeVirtualClock();
  const ctrl = terminalController();
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 30 * 60_000,
    ...clock,
  });

  ambient.start();
  await clock.advanceBy(1);
  await clock.advanceBy(30 * 60_000);
  ctrl.setMode('success');
  await ctrl.syncNow(); // explicit UI/manual path, outside ambient-sync
  await clock.advanceBy(30 * 60_000);
  ambient.stop();

  assert.equal(
    ctrl.attempts(),
    3,
    'one terminal auto attempt + one explicit manual retry + one released automatic attempt',
  );
});

test('FU-SY-2 ONB-3: a watchdog releases a hung in-flight request so later ambient work can run', async () => {
  const clock = makeVirtualClock();
  let attempts = 0;
  const controller = {
    getStatus: () => ({ enabled: true, authState: 'signed-in', identityGeneration: 1 }),
    syncNow: () => {
      attempts += 1;
      return new Promise(() => {});
    },
  };
  const ambient = createAmbientSync({
    controller,
    bootDelayMs: 1,
    intervalMs: 30 * 60_000,
    ...clock,
  });

  ambient.start();
  await clock.advanceBy(2 * 60 * 60_000);
  ambient.stop();

  assert.ok(
    attempts >= 2,
    `a watchdog must clear the hung _inFlight latch before later intervals; attempts=${attempts}`,
  );
});

test('FU-SY-2 ONB-3: the ambient watchdog starts new real controller work instead of rejoining its hung coalesced promise', async () => {
  const clock = makeVirtualClock();
  let publishAttempts = 0;
  const relay = {
    publishDelta() {
      publishAttempts += 1;
      return new Promise(() => {});
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const { controller, db } = makeController({ relay });
  const ambient = createAmbientSync({
    controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 10,
    ...clock,
  });

  try {
    ambient.start();
    await clock.advanceBy(250);
    ambient.stop();

    assert.ok(
      publishAttempts >= 2,
      `after the watchdog releases ambient work, a later interval must start a new underlying controller publish; publishAttempts=${publishAttempts}`,
    );
  } finally {
    ambient.stop();
    db.close();
  }
});

function makeMutableIdentityController() {
  const state = {
    orgId: 'org-fu-sy-2-identity-a',
    ownerKeys: generateDeviceKeys('Owner identity A'),
    epoch: 1,
  };
  const db = seedPairedDb({ orgId: state.orgId, ownerKeys: state.ownerKeys });
  const settings = { teamSyncEnabled: true, teamAutoSyncEnabled: true };
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace !== 'team') return null;
      if (key === 'session') {
        return {
          orgId: state.orgId,
          orgPeerId: 'owner-org-peer',
          authState: 'signed-in',
        };
      }
      if (key === 'authSession') {
        return {
          userId: 'owner-user',
          access_token: 'fixture-access',
          refresh_token: 'fixture-refresh',
        };
      }
      return null;
    },
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => state.ownerKeys,
    getActiveEpoch: () => state.epoch,
    getDek: () => Buffer.alloc(32, 7),
    putDek: async () => {},
    setActiveEpoch: async () => {},
  };
  let publishAttempts = 0;
  const protocolFailure = Object.assign(
    new Error('retired relay schema is unavailable'),
    { code: 'PGRST205' },
  );
  const relay = {
    async publishDelta() {
      publishAttempts += 1;
      throw protocolFailure;
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const controller = createTeamController({
    app: null,
    secretStore,
    deps: {
      store: {
        loadSettings: () => ({ ...settings }),
        savePartialSettings: async (patch) => Object.assign(settings, patch),
      },
      getDbSafe: () => db,
      deviceKeyStore,
      relay,
      legacySyncTransport,
      supabase: identitySupabase({ state: 'active', orgRows: [{ id: state.orgId }] }),
      now: () => Date.parse(T1),
    },
  });

  return {
    controller,
    db,
    publishAttempts: () => publishAttempts,
    changeOrg(nextOrgId) {
      db.prepare('UPDATE mesh_org SET org_id = ?').run(nextOrgId);
      db.prepare('UPDATE sync_local_identity SET org_id = ?').run(nextOrgId);
      db.prepare('UPDATE sync_peers SET org_id = ?').run(nextOrgId);
      state.orgId = nextOrgId;
    },
    changeDevice() {
      const nextKeys = generateDeviceKeys('Owner identity B');
      db.prepare('UPDATE mesh_org SET owner_peer_id = ?').run(nextKeys.deviceId);
      db.prepare('UPDATE sync_local_identity SET peer_id = ?').run(nextKeys.deviceId);
      db.prepare('UPDATE sync_peers SET peer_id = ?').run(nextKeys.deviceId);
      state.ownerKeys = nextKeys;
    },
    changeEpoch(nextEpoch) {
      db.prepare('UPDATE mesh_org SET epoch = ?').run(nextEpoch);
      state.epoch = nextEpoch;
    },
  };
}

test('FU-SY-2: terminal latch keys the real controller org, device, and epoch identity instead of a nonexistent generation field', async () => {
  const clock = makeVirtualClock();
  const ctrl = makeMutableIdentityController();
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 25,
    ...clock,
  });
  const checkpoints = {};

  try {
    const initialStatus = ctrl.controller.getStatus();
    assert.equal(
      Object.prototype.hasOwnProperty.call(initialStatus, 'identityGeneration'),
      false,
      'this reproduction must use the production controller status shape',
    );

    ambient.start();
    await clock.advanceBy(1);
    checkpoints.initialTerminalAttempt = ctrl.publishAttempts();

    await clock.advanceBy(100);
    checkpoints.elapsedTimeOnly = ctrl.publishAttempts();

    ctrl.changeOrg('org-fu-sy-2-identity-b');
    await clock.advanceBy(100);
    checkpoints.afterOrgChange = ctrl.publishAttempts();
    await clock.advanceBy(100);
    checkpoints.afterOrgRelatch = ctrl.publishAttempts();

    ctrl.changeDevice();
    await clock.advanceBy(100);
    checkpoints.afterDeviceChange = ctrl.publishAttempts();
    await clock.advanceBy(100);
    checkpoints.afterDeviceRelatch = ctrl.publishAttempts();

    ctrl.changeEpoch(2);
    await clock.advanceBy(100);
    checkpoints.afterEpochChange = ctrl.publishAttempts();
    await clock.advanceBy(100);
    checkpoints.afterEpochRelatch = ctrl.publishAttempts();

    assert.deepEqual(
      checkpoints,
      {
        initialTerminalAttempt: 1,
        elapsedTimeOnly: 1,
        afterOrgChange: 2,
        afterOrgRelatch: 2,
        afterDeviceChange: 3,
        afterDeviceRelatch: 3,
        afterEpochChange: 4,
        afterEpochRelatch: 4,
      },
      'each real controller identity change must release exactly one automatic retry before the terminal latch closes again',
    );
  } finally {
    ambient.stop();
    ctrl.db.close();
  }
});

test('FU-SY-2 ONB-3: a stale real-controller settlement surfaces one terminal event after the watchdog admits a later caller', async () => {
  const clock = makeVirtualClock();
  let publishAttempts = 0;
  const pendingPublishes = [];
  const relay = {
    publishDelta() {
      publishAttempts += 1;
      return new Promise((resolve, reject) => {
        pendingPublishes.push({ resolve, reject });
      });
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const { controller, db } = makeController({
    relay,
    supabase: identitySupabase({ state: 'active', orgRows: [{ id: 'org-fu-sy-2' }] }),
  });
  const surfaced = [];
  const unsubscribe = controller.onEvent((event) => surfaced.push(event));
  const ambient = createAmbientSync({
    controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 10,
    ...clock,
  });

  try {
    ambient.start();
    await clock.advanceBy(100);
    assert.equal(
      publishAttempts,
      2,
      'the watchdog must admit a genuinely new underlying controller publish while the original work is still pending',
    );

    pendingPublishes[1].reject(Object.assign(
      new Error('current relay schema attempt failed'),
      { code: 'PGRST205' },
    ));
    await clock.advanceBy(0);

    const currentTerminalEvents = surfaced.filter(
      (event) => event.type === 'error' && event.code === TERMINAL_PROTOCOL,
    ).length;
    assert.equal(
      currentTerminalEvents,
      1,
      'the current controller attempt must surface its terminal result exactly once',
    );

    pendingPublishes[0].reject(Object.assign(
      new Error('retired relay schema settled late'),
      { code: 'PGRST205' },
    ));
    await clock.advanceBy(0);

    const afterStaleTerminalEvents = surfaced.filter(
      (event) => event.type === 'error' && event.code === TERMINAL_PROTOCOL,
    ).length;
    assert.deepEqual(
      { publishAttempts, terminalEvents: afterStaleTerminalEvents },
      { publishAttempts: 2, terminalEvents: 1 },
      'a stale controller settlement must not add a second terminal event after the current attempt has surfaced and latched',
    );
  } finally {
    ambient.stop();
    unsubscribe();
    db.close();
  }
});

function makeTrackedSuccessController(relay) {
  const orgId = 'org-fu-sy-2-stale-success';
  const ownerKeys = generateDeviceKeys('Owner stale success');
  const db = seedPairedDb({ orgId, ownerKeys });
  const settings = { teamSyncEnabled: true, teamAutoSyncEnabled: true };
  let teamLastSyncSaves = 0;
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace !== 'team') return null;
      if (key === 'session') {
        return { orgId, orgPeerId: 'owner-org-peer', authState: 'signed-in' };
      }
      if (key === 'authSession') {
        return {
          userId: 'owner-user',
          access_token: 'fixture-access',
          refresh_token: 'fixture-refresh',
        };
      }
      return null;
    },
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ownerKeys,
    getActiveEpoch: () => 1,
    getDek: () => Buffer.alloc(32, 7),
    putDek: async () => {},
    setActiveEpoch: async () => {},
  };
  const controller = createTeamController({
    app: null,
    secretStore,
    deps: {
      store: {
        loadSettings: () => ({ ...settings }),
        savePartialSettings: async (patch) => {
          if (Object.prototype.hasOwnProperty.call(patch, 'teamLastSyncAt')) {
            teamLastSyncSaves += 1;
          }
          Object.assign(settings, patch);
        },
      },
      getDbSafe: () => db,
      deviceKeyStore,
      relay,
      legacySyncTransport,
      now: () => Date.parse(T1),
    },
  });
  return {
    controller,
    db,
    teamLastSyncSaves: () => teamLastSyncSaves,
  };
}

test('FU-SY-2 ONB-3: an abandoned real-controller success cannot stamp settings or emit after its replacement succeeds', async () => {
  const clock = makeVirtualClock();
  const pendingPublishes = [];
  let publishAttempts = 0;
  const relay = {
    publishDelta() {
      publishAttempts += 1;
      return new Promise((resolve, reject) => {
        pendingPublishes.push({ resolve, reject });
      });
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const ctrl = makeTrackedSuccessController(relay);
  const surfaced = [];
  const unsubscribe = ctrl.controller.onEvent((event) => surfaced.push(event));
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 10,
    ...clock,
  });

  try {
    ambient.start();
    await clock.advanceBy(100);
    assert.equal(
      publishAttempts,
      2,
      'the watchdog must replace the still-pending first controller publish',
    );

    pendingPublishes[1].resolve({ id: 'current-publish' });
    await clock.advanceBy(0);
    assert.deepEqual(
      {
        teamLastSyncSaves: ctrl.teamLastSyncSaves(),
        syncEvents: surfaced.filter((event) => event.type === 'sync').length,
      },
      { teamLastSyncSaves: 1, syncEvents: 1 },
      'the current replacement success establishes the single legitimate settings stamp and sync event',
    );

    pendingPublishes[0].resolve({ id: 'stale-publish' });
    await clock.advanceBy(0);

    assert.deepEqual(
      {
        teamLastSyncSaves: ctrl.teamLastSyncSaves(),
        syncEvents: surfaced.filter((event) => event.type === 'sync').length,
      },
      { teamLastSyncSaves: 1, syncEvents: 1 },
      'a stale raw success must not mutate settings or emit a sync event after its replacement completed',
    );
  } finally {
    ambient.stop();
    unsubscribe();
    ctrl.db.close();
  }
});

test('FU-SY-2 ONB-3: an abandoned pull cannot apply or acknowledge remote rows after a replacement succeeds', async () => {
  const clock = makeVirtualClock();
  const orgId = 'org-fu-sy-2-stale-success';
  const dek = Buffer.alloc(32, 7);
  const remotePath = 'remote/stale-after-watchdog.enc';
  const remoteRecords = [{
    table: 'posts',
    row: {
      account_id: 'acct-1',
      platform_key: 'instagram-artist',
      base_platform: 'instagram',
      external_post_id: 'remote-after-watchdog',
      canonical_key: 'instagram-artist\0remote-after-watchdog',
      caption: 'stale pull must not land',
      indexed_at: T1,
      deleted_at: null,
      payload_json: '{}',
      origin_peer_id: 'remote-device',
      sync_updated_at: T1,
      sync_synced_at: T1,
    },
  }];
  const remoteCiphertext = encryptBlob(
    Buffer.from(JSON.stringify(remoteRecords), 'utf8'),
    dek,
    1,
    {
      orgId,
      schemaVersion: 34,
      producerPeerId: 'remote-device',
      blobKind: 'snapshot',
      producedAt: T1,
    },
  );
  let publishAttempts = 0;
  let listAttempts = 0;
  let resolveAbandonedList;
  let acknowledgements = 0;
  const relay = {
    async publishDelta() {
      publishAttempts += 1;
      return { deltaId: `local-${publishAttempts}` };
    },
    listPendingDeltas() {
      listAttempts += 1;
      if (listAttempts === 1) {
        return new Promise((resolve) => {
          resolveAbandonedList = resolve;
        });
      }
      return Promise.resolve([]);
    },
    async downloadDelta(path) {
      assert.equal(path, remotePath);
      return remoteCiphertext;
    },
    async ackDelta() {
      acknowledgements += 1;
    },
  };
  const ctrl = makeTrackedSuccessController(relay);
  const surfaced = [];
  const unsubscribe = ctrl.controller.onEvent((event) => surfaced.push(event));
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 10,
    ...clock,
  });

  try {
    ambient.start();
    await clock.advanceBy(100);
    assert.deepEqual(
      {
        publishAttempts,
        listAttempts,
        localPosts: ctrl.db.prepare('SELECT COUNT(*) AS n FROM posts').get().n,
        acknowledgements,
        syncEvents: surfaced.filter((event) => event.type === 'sync').length,
      },
      {
        publishAttempts: 2,
        listAttempts: 2,
        localPosts: 0,
        acknowledgements: 0,
        syncEvents: 1,
      },
      'replacement attempt #2 must complete while attempt #1 remains abandoned inside its pending pull',
    );

    resolveAbandonedList([{
      id: 'remote-delta-after-watchdog',
      storage_path: remotePath,
      origin_peer_id: 'remote-device',
      created_at: T1,
    }]);
    await clock.advanceBy(0);

    assert.deepEqual(
      {
        localPosts: ctrl.db.prepare('SELECT COUNT(*) AS n FROM posts').get().n,
        acknowledgements,
        syncEvents: surfaced.filter((event) => event.type === 'sync').length,
      },
      { localPosts: 0, acknowledgements: 0, syncEvents: 1 },
      'an abandoned pull must check ownership before applying or acknowledging a remote snapshot',
    );
  } finally {
    ambient.stop();
    unsubscribe();
    ctrl.db.close();
  }
});

test('FU-SY-2: every owner Team IPC handler preserves the terminal protocol code with stable redacted copy', async () => {
  const handlers = new Map();
  const terminalFailure = Object.assign(
    new Error('PGRST205 at https://private.invalid/rest/v1/orgs?token=do-not-expose'),
    { code: TERMINAL_PROTOCOL },
  );
  const rejectTerminal = async () => { throw terminalFailure; };
  const teamController = {
    createInvite: rejectTerminal,
    listJoinRequests: rejectTerminal,
    approveJoin: rejectTerminal,
    revokeMember: rejectTerminal,
  };
  registerTeamHandlers({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    CHANNELS,
    validateSender: () => {},
    teamController,
    BrowserWindow: { getAllWindows: () => [] },
  });
  const event = { senderFrame: { url: 'file:///renderer/index.html' } };
  const cases = [
    ['INVITE_CREATE', undefined],
    ['JOIN_REQUESTS', undefined],
    ['JOIN_APPROVE', { joinRequestId: '11111111-1111-4111-8111-111111111111' }],
    ['MEMBER_REVOKE', { deviceId: '22222222-2222-4222-8222-222222222222' }],
  ];
  const actual = {};

  for (const [name, payload] of cases) {
    actual[name] = await handlers.get(CHANNELS.TEAM[name])(event, payload);
  }

  const expectedEnvelope = {
    error: TERMINAL_PROTOCOL,
    message: TERMINAL_PROTOCOL_COPY,
  };
  assert.deepEqual(
    actual,
    Object.fromEntries(cases.map(([name]) => [name, expectedEnvelope])),
    'terminal owner-action failures must cross Team IPC without becoming team_internal_error or exposing raw relay detail',
  );
});

function makeFifoSettingsController(relay) {
  const orgId = 'org-fu-sy-2-fifo-settings';
  const ownerKeys = generateDeviceKeys('Owner FIFO settings');
  const db = seedPairedDb({ orgId, ownerKeys });
  const settings = { teamSyncEnabled: true, teamAutoSyncEnabled: true };
  let releasePrecedingSettingsWrite;
  let settingsTail = new Promise((resolve) => {
    releasePrecedingSettingsWrite = resolve;
  });
  const secretStore = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      if (namespace !== 'team') return null;
      if (key === 'session') {
        return { orgId, orgPeerId: 'owner-org-peer', authState: 'signed-in' };
      }
      if (key === 'authSession') {
        return {
          userId: 'owner-user',
          access_token: 'fixture-access',
          refresh_token: 'fixture-refresh',
        };
      }
      return null;
    },
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ownerKeys,
    getActiveEpoch: () => 1,
    getDek: () => Buffer.alloc(32, 7),
    putDek: async () => {},
    setActiveEpoch: async () => {},
  };
  const controller = createTeamController({
    app: null,
    secretStore,
    deps: {
      store: {
        loadSettings: () => ({ ...settings }),
        savePartialSettings: (patch) => {
          const next = settingsTail.then(() => {
            Object.assign(settings, patch);
            return { success: true };
          });
          settingsTail = next.then(() => {}, () => {});
          return next;
        },
      },
      getDbSafe: () => db,
      deviceKeyStore,
      relay,
      legacySyncTransport,
      now: () => Date.parse(T1),
    },
  });
  return {
    controller,
    db,
    releaseSettingsLock: () => releasePrecedingSettingsWrite(),
  };
}

test('FU-SY-2 ONB-3: a FIFO settings commit cannot become a false success after its relay attempt is abandoned', async () => {
  const clock = makeVirtualClock();
  let publishAttempts = 0;
  const relay = {
    async publishDelta() {
      publishAttempts += 1;
      if (publishAttempts === 1) return { deltaId: 'first-publish' };
      throw Object.assign(new Error('replacement relay failed'), { code: 'E_TEAM_OFFLINE' });
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const ctrl = makeFifoSettingsController(relay);
  const surfaced = [];
  const unsubscribe = ctrl.controller.onEvent((event) => surfaced.push(event));
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 10,
    ...clock,
  });

  try {
    ambient.start();
    await clock.advanceBy(100);
    const replacementStartedBeforeCommit = publishAttempts > 1;
    assert.equal(
      ctrl.controller.getStatus().lastSyncAt,
      null,
      'the FIFO settings save must still be queued behind the preceding lock holder',
    );

    ctrl.releaseSettingsLock();
    await clock.advanceBy(0);

    const finalState = {
      storedSuccess: ctrl.controller.getStatus().lastSyncAt !== null,
      syncEvents: surfaced.filter((event) => event.type === 'sync').length,
    };
    if (replacementStartedBeforeCommit) {
      assert.deepEqual(
        finalState,
        { storedSuccess: false, syncEvents: 0 },
        'once a replacement relay attempt starts, its abandoned predecessor must never persist a success timestamp',
      );
    } else {
      assert.deepEqual(
        finalState,
        { storedSuccess: true, syncEvents: 1 },
        'a watchdog disarmed after relay completion may let the one genuine FIFO commit finish and emit once',
      );
    }
  } finally {
    ambient.stop();
    unsubscribe();
    ctrl.db.close();
  }
});

test('FU-SY-2 ONB-3: ambient watchdog ownership invalidates a manual-first coalesced attempt and fences its late success', async () => {
  const clock = makeVirtualClock();
  const pendingPublishes = [];
  let publishAttempts = 0;
  const relay = {
    publishDelta() {
      publishAttempts += 1;
      return new Promise((resolve, reject) => {
        pendingPublishes.push({ resolve, reject });
      });
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const ctrl = makeTrackedSuccessController(relay);
  const surfaced = [];
  const warnings = [];
  const unsubscribe = ctrl.controller.onEvent((event) => surfaced.push(event));
  const manualOutcome = ctrl.controller.syncNow().then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  const ambient = createAmbientSync({
    controller: ctrl.controller,
    bootDelayMs: 1,
    intervalMs: 100,
    requestTimeoutMs: 10,
    logger: {
      debug() {},
      info() {},
      warn: (...args) => warnings.push(args),
      error() {},
    },
    ...clock,
  });

  try {
    await clock.advanceBy(0);
    assert.equal(publishAttempts, 1, 'manual sync owns the first pending controller publish');

    ambient.start();
    await clock.advanceBy(100);
    if (pendingPublishes[1]) {
      pendingPublishes[1].resolve({ id: 'ambient-replacement' });
      await clock.advanceBy(0);
    }
    await clock.advanceBy(50);

    assert.deepEqual(
      {
        publishAttempts,
        watchdogWarnings: warnings.filter(
          (args) => String(args[0] || '').includes('watchdog released'),
        ).length,
      },
      { publishAttempts: 2, watchdogWarnings: 1 },
      'the ambient signal joining a manual-first attempt must let one watchdog invalidate shared work and admit one fresh publish',
    );

    pendingPublishes[0].resolve({ id: 'late-manual-publish' });
    await clock.advanceBy(0);
    await manualOutcome;

    assert.deepEqual(
      {
        teamLastSyncSaves: ctrl.teamLastSyncSaves(),
        syncEvents: surfaced.filter((event) => event.type === 'sync').length,
      },
      { teamLastSyncSaves: 1, syncEvents: 1 },
      'late raw settlement from the invalidated manual-first attempt must not mutate or emit after the ambient replacement',
    );
  } finally {
    ambient.stop();
    if (pendingPublishes[0]) pendingPublishes[0].resolve({ id: 'cleanup-manual-publish' });
    await clock.advanceBy(0);
    await manualOutcome;
    unsubscribe();
    ctrl.db.close();
  }
});

test('FU-SY-2 ONB-3: an already-aborted joining signal rejects typed without synchronously corrupting shared attempt state', async () => {
  const clock = makeVirtualClock();
  const pendingPublishes = [];
  let publishAttempts = 0;
  const relay = {
    publishDelta() {
      publishAttempts += 1;
      return new Promise((resolve, reject) => {
        pendingPublishes.push({ resolve, reject });
      });
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  const ctrl = makeTrackedSuccessController(relay);
  const surfaced = [];
  const unsubscribe = ctrl.controller.onEvent((event) => surfaced.push(event));
  const manualOutcome = ctrl.controller.syncNow().then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  let joinPromise = null;
  let laterOutcome = null;

  try {
    await clock.advanceBy(0);
    assert.equal(publishAttempts, 1, 'manual caller owns the first pending raw publish');

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    assert.doesNotThrow(
      () => {
        joinPromise = ctrl.controller.syncNow({ signal: alreadyAborted.signal });
      },
      'joining with an already-aborted signal must return a typed rejected promise instead of dereferencing cleared shared state',
    );

    const joinError = await captureError(() => joinPromise);
    assert.deepEqual(
      {
        code: joinError && joinError.code,
        aborted: joinError && joinError.syncAttemptAborted === true,
      },
      { code: 'E_TEAM_SYNC_ATTEMPT_ABORTED', aborted: true },
      'the joiner and shared owner must observe the bounded typed-abort outcome',
    );

    laterOutcome = ctrl.controller.syncNow().then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
    await clock.advanceBy(0);
    assert.equal(publishAttempts, 2, 'a later caller must start fresh after the typed abort clears ownership');

    pendingPublishes[1].resolve({ id: 'fresh-after-pre-abort' });
    await clock.advanceBy(0);
    assert.equal((await laterOutcome).ok, true, 'fresh replacement attempt succeeds');

    pendingPublishes[0].resolve({ id: 'stale-manual-after-pre-abort' });
    await clock.advanceBy(0);
    const manual = await manualOutcome;
    assert.deepEqual(
      {
        manualCode: manual.ok ? null : manual.error && manual.error.code,
        teamLastSyncSaves: ctrl.teamLastSyncSaves(),
        syncEvents: surfaced.filter((event) => event.type === 'sync').length,
      },
      {
        manualCode: 'E_TEAM_SYNC_ATTEMPT_ABORTED',
        teamLastSyncSaves: 1,
        syncEvents: 1,
      },
      'the old raw work remains observed and fenced after the fresh replacement completes',
    );
  } finally {
    for (const pending of pendingPublishes) pending.resolve({ id: 'cleanup-pre-abort' });
    await clock.advanceBy(0);
    await manualOutcome;
    if (laterOutcome) await laterOutcome;
    unsubscribe();
    ctrl.db.close();
  }
});
