'use strict';

// U1 — the in-app cloud identity flow, proven against the app's OWN derivation.
//
// The brief's TEST section 2(a)-(f), and the builder-side half of its MUTANT
// set. Every coherence claim below is asserted THROUGH `resolveSyncWiring` and
// `resolveDeviceRole` — the two functions the running app actually uses — never
// by comparing strings this test file computed itself. A test that re-derives
// the rule it is checking proves only that it agrees with itself, and the exact
// trap this unit exists to close (writing the INSTALL id into
// `syncAdminWriterDeviceId`) passes such a test while the app resolves
// pull-only.

const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveSyncWiring } = require('../electron/v2/sync/sync-identity');
const { resolveDeviceRole } = require('../electron/v2/sync/outbox-preflight');
const { createIdentityOrchestrator } = require('../electron/identity/orchestrator');
const identityStore = require('../electron/identity/identity-store');
const { IDENTITY_ERROR_CODES } = require('../electron/identity/errors');
const { recordSyncOutcome } = require('../electron/identity/sync-verdict');
const {
  getSharedCloudSession,
  hasSharedCloudSession,
  makeAccessTokenSupplier,
} = require('../electron/cloud/session-instance');

// ---------------------------------------------------------------------------
// Fixtures — plain in-memory stands for the three impure sources.
// ---------------------------------------------------------------------------

const OWNER_UID = '00000000-0000-4000-8000-00000000a11c';
const REAL_ORG = 'aaaa1111-2222-4333-8444-555566667777';
const PROOF_ORG = 'e25de160-7655-4883-9774-04fb63ea5741';
// Mac A's real mesh device id and its hand-edited proof-org install id.
const MAC_A_MESH_DEVICE_ID = '0310b574-5fda-4f3c-8a89-eea34001ad8c';
const MAC_A_PROOF_INSTALL = '27f58af6-a944-4e15-9894-2ab29c68ee43';

// A GREEN `runOnce()` summary — the evidence `finalizeLegacyMigration` requires.
// Shaped like the driver's real return so the shared R15 verdict judges it for
// real rather than being handed a boolean.
function greenSummary(orgId = REAL_ORG) {
  return {
    startedAt: '2026-08-05T12:00:03.000Z',
    finishedAt: '2026-08-05T12:00:04.000Z',
    role: 'admin-writer',
    deviceId: 'device-1',
    orgId,
    push: { outcome: 'ran', acked: 1, sent: 1 },
    pull: { outcome: 'ran', applied: 0, received: 0 },
  };
}

// The OUTCOME RECORD the main process leaves behind for the latest
// `v2:sync:runOnce` attempt (terra r2). Built through the app's OWN recorder,
// over the app's OWN derived wiring — a hand-rolled record here would be a
// second definition of the binding the gate checks, which is the failure mode
// this whole file is written against.
function outcomeFor(orchestrator, summary) {
  return recordSyncOutcome({ summary, wiring: orchestrator.describeWiring() });
}

function greenOutcome(orchestrator, orgId = REAL_ORG) {
  return outcomeFor(orchestrator, greenSummary(orgId));
}

function makeSecretStore(initial = {}, { failSetEntryOnce = null } = {}) {
  const blob = JSON.parse(JSON.stringify(initial));
  const calls = { setEntry: [], deleteEntry: [] };
  let failedOnce = false;
  return {
    calls,
    isAvailable: () => true,
    getEntry(ns, key) {
      const entry = blob[ns] && blob[ns][key];
      return entry ? JSON.parse(JSON.stringify(entry)) : null;
    },
    async setEntry(ns, key, value) {
      // A store that rejects ONCE for a named entry. Not a contrivance: the
      // real `setEntry` awaits safeStorage under a lock and can reject on a
      // locked keychain, a full disk, or a chmod the user changed.
      if (failSetEntryOnce && !failedOnce && key === failSetEntryOnce) {
        failedOnce = true;
        const err = new Error('safeStorage refused the write');
        err.code = 'E_SECRETS_WRITE_FAILED';
        throw err;
      }
      calls.setEntry.push([ns, key]);
      blob[ns] = blob[ns] || {};
      blob[ns][key] = JSON.parse(JSON.stringify(value));
    },
    async deleteEntry(ns, key) {
      calls.deleteEntry.push([ns, key]);
      if (blob[ns]) delete blob[ns][key];
    },
    _blob: blob,
  };
}

function makeSettingsStore(initial = {}) {
  let current = { ...initial };
  const patches = [];
  return {
    patches,
    loadSettings: () => ({ ...current }),
    async savePartialSettings(patch) {
      patches.push({ ...patch });
      current = { ...current, ...patch };
      return { success: true, revision: patches.length };
    },
    _current: () => ({ ...current }),
  };
}

function makeDeviceKeyStore(identity = null) {
  let current = identity ? { ...identity } : null;
  const calls = { setIdentity: 0, clearAll: 0 };
  return {
    calls,
    isAvailable: () => true,
    getIdentity: () => (current ? { ...current } : null),
    async setIdentity(next) { calls.setIdentity += 1; current = { ...next }; },
    // Present ON PURPOSE: the migration must be observed NOT calling it. A stub
    // that omitted the method would make the assertion vacuous — a call would
    // throw rather than be counted.
    async clearAll() { calls.clearAll += 1; current = null; },
  };
}

function makeCloudSession({ uid = OWNER_UID, email = 'owner@example.test', signedInAt = '2026-08-05T12:00:00.000Z', hasSession = true } = {}) {
  return {
    describe: () => ({ hasSession, email, userId: uid, signedInAt, observing: false, disposed: false }),
    getClient: () => null,
    restore: async () => false,
  };
}

// A recording RPC double. Every method mirrors electron/identity/cloud-rpc.js's
// resolved shape, so the orchestrator is exercised through its real contract.
function makeRpc(overrides = {}) {
  const calls = [];
  const base = {
    async listMemberships() { calls.push(['listMemberships']); return []; },
    async callOrgBootstrap({ orgName, orgSlug }) {
      calls.push(['callOrgBootstrap', orgName]);
      return { orgId: REAL_ORG, name: orgName, slug: orgSlug || null, seatId: 'seat-1', role: 'owner' };
    },
    async callDeviceEnroll({ orgId, installId, deviceLabel }) {
      calls.push(['callDeviceEnroll', installId]);
      return {
        deviceId: 'device-row-1', orgId, installId, deviceLabel,
        evidenceWriter: true, evidenceWriterAt: '2026-08-05T12:00:01.000Z', created: true,
      };
    },
    async listDevices({ orgId }) { calls.push(['listDevices', orgId]); return []; },
    async callDeviceSetWriter({ orgId, deviceRowId }) {
      calls.push(['callDeviceSetWriter', orgId, deviceRowId]);
      return {
        orgId, deviceRowId, installId: null, evidenceWriter: true, clearedDesignations: 1,
      };
    },
    async clearEvidenceWriter({ deviceRowId }) {
      calls.push(['clearEvidenceWriter', deviceRowId]);
      return { deviceRowId, installId: null, evidenceWriterAt: null };
    },
  };
  return { calls, ...base, ...overrides };
}

function build({ secretStore, settingsStore, deviceKeyStore, rpc, cloudSession } = {}) {
  const stores = {
    secretStore: secretStore || makeSecretStore(),
    settingsStore: settingsStore || makeSettingsStore(),
    deviceKeyStore: deviceKeyStore === undefined ? makeDeviceKeyStore() : deviceKeyStore,
    rpc: rpc || makeRpc(),
    cloudSession: cloudSession || makeCloudSession(),
  };
  const orchestrator = createIdentityOrchestrator({
    ...stores,
    describeConfig: () => ({ ok: true, reason: 'ok', url: 'https://example.supabase.co', anonKey: 'sb_publishable_'.padEnd(40, 'x'), projectRef: 'example' }),
    getAccessToken: async () => 'test-access-token',
    randomUUID: (() => { let n = 0; return () => { n += 1; return `minted-install-${n}`; }; })(),
    generateDeviceKeys: (label) => ({
      deviceId: 'generator-random-id',
      deviceLabel: label,
      signPrivPkcs8: 'a', signPub: 'b', sealPrivPkcs8: 'c', sealPub: 'd',
    }),
    now: () => new Date('2026-08-05T12:00:00.000Z'),
  });
  return { orchestrator, ...stores };
}

// ---------------------------------------------------------------------------
// 2(a) — the NEW entry feeds a complete 4-tuple
// ---------------------------------------------------------------------------

test('2(a) resolveSyncWiring fed the new (team,cloudIdentity) entry yields a complete 4-tuple with no null', async () => {
  const { orchestrator, secretStore, settingsStore, deviceKeyStore } = build();
  const result = await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });
  assert.equal(result.changed, true);

  // Through the app's OWN pure derivation, over the app's OWN three sources.
  const wiring = resolveSyncWiring({
    settings: settingsStore.loadSettings(),
    session: secretStore.getEntry('team', 'cloudIdentity'),
    identity: deviceKeyStore.getIdentity(),
  });

  assert.equal(wiring.orgId, REAL_ORG);
  assert.ok(wiring.deviceId, 'deviceId must resolve');
  assert.ok(wiring.installId, 'installId must resolve');
  assert.ok(wiring.adminWriterDeviceId, 'the writer designation must resolve');
  for (const key of ['orgId', 'deviceId', 'installId', 'adminWriterDeviceId']) {
    assert.notEqual(wiring[key], null, `${key} must not be null`);
  }
});

test('2(a) mutant — the legacy (team,session) entry alone leaves orgId null, which is why R6 repoints the read', () => {
  const legacyOnly = resolveSyncWiring({
    settings: {},
    session: null,
    identity: { deviceId: MAC_A_MESH_DEVICE_ID },
  });
  assert.equal(legacyOnly.orgId, null);
  assert.equal(legacyOnly.adminWriterDeviceId, null);
});

// ---------------------------------------------------------------------------
// 2(b) — R5 coherence, BOTH cases, through resolveDeviceRole
// ---------------------------------------------------------------------------

test('2(b) R5 coherence — the MAC-A-shaped case (cloud writer, distinct mesh deviceId) resolves to admin-writer', async () => {
  const settingsStore = makeSettingsStore({ syncInstallId: MAC_A_PROOF_INSTALL });
  const deviceKeyStore = makeDeviceKeyStore({
    deviceId: MAC_A_MESH_DEVICE_ID,
    deviceLabel: 'Mac A',
    signPrivPkcs8: 'a', signPub: 'b', sealPrivPkcs8: 'c', sealPub: 'd',
  });
  // The cloud refuses the proof-org install id for the real org (R11), so the
  // orchestrator mints a fresh one and enrols THAT — the same path Mac A takes.
  let attempt = 0;
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active', joinedAt: null, orgName: 'Green Door Artists', orgSlug: null }]; },
    async callDeviceEnroll({ orgId, installId, deviceLabel }) {
      attempt += 1;
      if (installId === MAC_A_PROOF_INSTALL) {
        const err = new Error('device_enroll refused: E_DEVICE_INSTALL_TAKEN — ...');
        err.code = IDENTITY_ERROR_CODES.INSTALL_TAKEN;
        throw err;
      }
      return {
        deviceId: 'device-row-macA', orgId, installId, deviceLabel,
        evidenceWriter: true, evidenceWriterAt: '2026-08-05T12:00:01.000Z', created: true,
      };
    },
  });

  const { orchestrator, secretStore } = build({ settingsStore, deviceKeyStore, rpc });
  const result = await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });

  assert.equal(attempt, 2, 'the taken install id must be retried exactly once with a freshly minted one');
  assert.equal(result.device.reminted, true);
  assert.notEqual(result.device.installId, MAC_A_PROOF_INSTALL, 'the proof-org install id stays bound to the proof org');
  assert.equal(deviceKeyStore.calls.setIdentity, 0, 'an existing mesh identity is never regenerated');

  const settings = settingsStore.loadSettings();
  // THE TRAP, stated as an assertion: the designation names the MESH device id,
  // never the install id.
  assert.equal(settings.syncAdminWriterDeviceId, MAC_A_MESH_DEVICE_ID);
  assert.notEqual(settings.syncAdminWriterDeviceId, settings.syncInstallId);

  const wiring = resolveSyncWiring({
    settings,
    session: secretStore.getEntry('team', 'cloudIdentity'),
    identity: deviceKeyStore.getIdentity(),
  });
  const role = resolveDeviceRole(wiring);
  assert.equal(role.role, 'admin-writer', role.reason);
});

test('2(b) R5 coherence — the FRESH-INSTALL case (deviceId === installId) also resolves to admin-writer', async () => {
  const { orchestrator, secretStore, settingsStore, deviceKeyStore } = build();
  const result = await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Fresh Mac' });

  assert.equal(result.device.minted, true, 'a fresh install mints a mesh identity');
  const identity = deviceKeyStore.getIdentity();
  assert.equal(identity.deviceId, result.device.installId, 'R5: a freshly minted deviceId IS the install id');
  assert.notEqual(identity.deviceId, 'generator-random-id', 'the generator default must be overridden');

  const wiring = resolveSyncWiring({
    settings: settingsStore.loadSettings(),
    session: secretStore.getEntry('team', 'cloudIdentity'),
    identity,
  });
  assert.equal(resolveDeviceRole(wiring).role, 'admin-writer');
});

test('2(b) MUTANT — writing the INSTALL id into the designation makes the app resolve PULL-ONLY', () => {
  // If this ever passes as admin-writer, the two coherence tests above are
  // testing nothing: the trap is that the wrong value looks right by eye.
  const wiring = resolveSyncWiring({
    settings: {
      syncInstallId: MAC_A_PROOF_INSTALL,
      syncAdminWriterDeviceId: MAC_A_PROOF_INSTALL, // ← the intuitive, wrong value
    },
    session: { orgId: REAL_ORG },
    identity: { deviceId: MAC_A_MESH_DEVICE_ID },
  });
  assert.equal(resolveDeviceRole(wiring).role, 'pull-only');
});

test('2(b) MUTANT — a blank designation promotes nobody', () => {
  for (const blank of [null, '', undefined]) {
    const wiring = resolveSyncWiring({
      settings: { syncInstallId: 'i-1', syncAdminWriterDeviceId: blank },
      session: { orgId: REAL_ORG },
      identity: { deviceId: 'i-1' },
    });
    assert.equal(resolveDeviceRole(wiring).role, 'pull-only');
  }
});

test('R5 — a non-writer device caches a NULL designation, never somebody else\'s device id', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active', joinedAt: null, orgName: 'Green Door Artists', orgSlug: null }]; },
    async callDeviceEnroll({ orgId, installId, deviceLabel }) {
      return {
        deviceId: 'device-row-B', orgId, installId, deviceLabel,
        evidenceWriter: false, evidenceWriterAt: null, created: true,
      };
    },
  });
  const { orchestrator, settingsStore, secretStore, deviceKeyStore } = build({ rpc });
  await orchestrator.establishIdentity({ deviceLabel: 'Mac B' });

  assert.equal(settingsStore.loadSettings().syncAdminWriterDeviceId, null);
  const wiring = resolveSyncWiring({
    settings: settingsStore.loadSettings(),
    session: secretStore.getEntry('team', 'cloudIdentity'),
    identity: deviceKeyStore.getIdentity(),
  });
  assert.equal(resolveDeviceRole(wiring).role, 'pull-only');
});

// ---------------------------------------------------------------------------
// 2(c) — strict idempotence
// ---------------------------------------------------------------------------

test('2(c) running identity establishment twice over an already-migrated profile is a strict no-op', async () => {
  const { orchestrator, secretStore, settingsStore, rpc } = build();
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });

  const setsAfterFirst = secretStore.calls.setEntry.length;
  const patchesAfterFirst = settingsStore.patches.length;
  const rpcCallsAfterFirst = rpc.calls.length;
  const entryAfterFirst = secretStore.getEntry('team', 'cloudIdentity');

  const second = await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });

  assert.equal(second.changed, false);
  assert.equal(second.reason, 'already-established');
  assert.equal(secretStore.calls.setEntry.length, setsAfterFirst, 'no session rewrite');
  assert.equal(settingsStore.patches.length, patchesAfterFirst, 'no settings churn');
  assert.equal(rpc.calls.length, rpcCallsAfterFirst, 'no network call at all');
  assert.deepEqual(secretStore.getEntry('team', 'cloudIdentity'), entryAfterFirst);
});

test('2(c) the no-op is CONDITIONAL — an incoherent install id re-establishes rather than passing silently', async () => {
  let members = [];
  const rpc = makeRpc({
    async listMemberships() { this.calls.push(['listMemberships']); return members; },
  });
  const { orchestrator, settingsStore } = build({ rpc });
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });
  members = [{ orgId: REAL_ORG, role: 'owner', status: 'active' }];
  const before = rpc.calls.length;

  // Somebody (or something) moved the install id out from under the identity.
  await settingsStore.savePartialSettings({ syncInstallId: 'drifted' });

  const second = await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  assert.equal(second.changed, true, 'drift must be repaired, not ignored');
  assert.ok(rpc.calls.length > before);
});

// ---------------------------------------------------------------------------
// 2(d) — the Mac A migration
// ---------------------------------------------------------------------------

// terra r1 / F4 — the persistence ORDER, proven by a mid-flight failure.
//
// The identity entry is the authority; the settings are a derived cache. So a
// failure between them must never leave the cache ahead of the authority, and a
// re-run must land on the same end state rather than on a second install id.
test('2(c) F4: a setEntry rejection mid-establishment leaves NO half-written local state, and the re-run completes to the same end state', async () => {
  const secretStore = makeSecretStore({}, { failSetEntryOnce: 'cloudIdentity' });
  const settingsStore = makeSettingsStore();
  const deviceKeyStore = makeDeviceKeyStore();
  const rpc = makeRpc();
  const { orchestrator } = build({ secretStore, settingsStore, deviceKeyStore, rpc });

  await assert.rejects(
    () => orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' }),
    /safeStorage refused the write/,
  );

  // THE CACHE MUST NOT BE AHEAD OF THE AUTHORITY. Before the reorder this Mac
  // held a persisted install id AND promoted itself to admin-writer in
  // settings.json while owning no identity entry at all — a profile the app
  // cannot see and cannot repair, because the no-op check reads the entry that
  // is not there.
  const halfway = settingsStore.loadSettings();
  assert.equal(halfway.syncInstallId, undefined, 'no install id may be cached before the identity exists');
  assert.equal(halfway.syncAdminWriterDeviceId, undefined, 'no designation may be cached before the identity exists');
  assert.equal(identityStore.readIdentity(secretStore), null);
  assert.equal(settingsStore.patches.length, 0, 'the derived cache was never written at all');

  // AND IT IS RE-RUNNABLE. The store recovers; the second attempt completes.
  const again = await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });
  assert.equal(again.changed, true);
  const entry = secretStore.getEntry('team', 'cloudIdentity');
  assert.ok(identityStore.isComplete(entry));
  const settings = settingsStore.loadSettings();
  assert.equal(settings.syncInstallId, entry.installId, 'the cache now agrees with the authority');
  assert.equal(
    resolveDeviceRole(resolveSyncWiring({ settings, session: entry, identity: deviceKeyStore.getIdentity() })).role,
    'admin-writer',
  );

  // A third run is the strict no-op again — the recovery did not leave the
  // profile in a state that re-establishes forever.
  const third = await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });
  assert.equal(third.changed, false);
  assert.equal(third.reason, 'already-established');
});

test('2(c) F4: an entry that landed and a cache that did not is repaired by reusing the SAME install id, never by minting a second', async () => {
  // The other side of the reorder: the entry write succeeded and the settings
  // write failed. The identity is authoritative, so the repair must adopt its
  // install id — minting a fresh one would enrol a SECOND device row for this
  // same Mac and quietly consume a device slot.
  const secretStore = makeSecretStore();
  const settingsStore = makeSettingsStore();
  const deviceKeyStore = makeDeviceKeyStore();
  let members = [];
  const rpc = makeRpc({
    async listMemberships() { this.calls.push(['listMemberships']); return members; },
  });
  const { orchestrator } = build({ secretStore, settingsStore, deviceKeyStore, rpc });

  await orchestrator.establishIdentity({ orgName: 'Green Door Artists', deviceLabel: 'Mac A' });
  members = [{ orgId: REAL_ORG, role: 'owner', status: 'active' }];
  const entry = secretStore.getEntry('team', 'cloudIdentity');

  // Simulate the failed cache write by clearing exactly what it would have set.
  await settingsStore.savePartialSettings({ syncInstallId: null, syncAdminWriterDeviceId: null });
  const enrolsBefore = rpc.calls.filter((c) => c[0] === 'callDeviceEnroll').length;

  const repaired = await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  assert.equal(repaired.changed, true, 'a missing cache is drift, and drift is repaired');
  assert.equal(settingsStore.loadSettings().syncInstallId, entry.installId, 'the entry\'s install id was reused');
  const enrols = rpc.calls.filter((c) => c[0] === 'callDeviceEnroll');
  assert.equal(enrols.length, enrolsBefore + 1);
  assert.equal(enrols[enrols.length - 1][1], entry.installId, 'the re-enrol names the SAME install id, so it is idempotent cloud-side');
});

test('2(d) migration over a Mac-A-shaped legacy profile: new entry written, stale designation rewritten, legacy entry deleted, clearAll NEVER called', async () => {
  // The exact legacy payload `_finalizePairing` writes, with the retired-relay
  // orgId and the stale mesh designation Mac A actually carries today.
  const secretStore = makeSecretStore({
    team: {
      session: {
        authState: 'paired',
        sessionId: 'legacy-session-id',
        orgId: 'd07ee89e-0000-4000-8000-000000000000',
        orgPeerId: 'retired-org-peer',
        orgName: 'GreenDoorArtists',
        uid: OWNER_UID,
        email: 'owner@example.test',
        mode: 'create-org',
        deviceId: MAC_A_MESH_DEVICE_ID,
        pairedAt: '2026-07-01T00:00:00.000Z',
        relayState: 'idle',
      },
    },
  });
  const settingsStore = makeSettingsStore({
    // The stale designation: a MESH id that names no devices row anywhere.
    syncAdminWriterDeviceId: MAC_A_MESH_DEVICE_ID,
  });
  const deviceKeyStore = makeDeviceKeyStore({
    deviceId: MAC_A_MESH_DEVICE_ID,
    deviceLabel: 'Mac A',
    signPrivPkcs8: 'a', signPub: 'b', sealPrivPkcs8: 'c', sealPub: 'd',
  });
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active', joinedAt: null, orgName: 'Green Door Artists', orgSlug: null }]; },
  });

  const { orchestrator } = build({ secretStore, settingsStore, deviceKeyStore, rpc });
  const result = await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });

  // The new entry exists and is complete.
  const entry = secretStore.getEntry('team', 'cloudIdentity');
  assert.ok(identityStore.isComplete(entry));
  assert.equal(entry.orgId, REAL_ORG);
  assert.notEqual(entry.orgId, 'd07ee89e-0000-4000-8000-000000000000');

  // The stale designation was REWRITTEN coherently rather than left in place.
  const settings = settingsStore.loadSettings();
  assert.equal(settings.syncAdminWriterDeviceId, MAC_A_MESH_DEVICE_ID);
  assert.ok(settings.syncInstallId, 'an install id was minted and persisted');
  assert.equal(
    resolveDeviceRole(resolveSyncWiring({ settings, session: entry, identity: deviceKeyStore.getIdentity() })).role,
    'admin-writer',
  );

  // terra r1 / F1 — ESTABLISHMENT DOES NOT DELETE. The legacy entry is still
  // here, and it must be: nothing has yet demonstrated that this identity can
  // actually sync. Deletion is irreversible from inside the app, and every one
  // of "the org was deleted server-side", "this device was revoked", "the token
  // is expired" and "the config points at another project" passes the local
  // coherence check that used to be the whole gate.
  assert.equal(result.legacy.legacyDeleted, false, 'establishment never deletes the legacy entry');
  assert.equal(result.legacy.legacyPresent, true);
  assert.equal(result.legacy.reason, 'awaiting-green-sync');
  assert.ok(secretStore.getEntry('team', 'session'), 'the legacy entry survives establishment');
  assert.equal(secretStore.calls.deleteEntry.length, 0, 'nothing was deleted at all');

  // It goes only against a green run summary — and then it is gone.
  const swept = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator) });
  assert.equal(swept.legacyDeleted, true);
  assert.equal(swept.verified, true);
  assert.equal(secretStore.getEntry('team', 'session'), null);
  assert.deepEqual(secretStore.calls.deleteEntry, [['team', 'session']]);

  // AND THE MESH IDENTITY SURVIVED. `unpair()` is not the migration primitive.
  assert.equal(deviceKeyStore.calls.clearAll, 0, 'deviceKeyStore.clearAll must NEVER be called by the migration');
  assert.equal(deviceKeyStore.getIdentity().deviceId, MAC_A_MESH_DEVICE_ID);
});

test('2(d) the legacy entry is NOT deleted while the new identity is unverified', async () => {
  const secretStore = makeSecretStore({ team: { session: { authState: 'paired', orgId: 'legacy' } } });
  const { orchestrator } = build({ secretStore });
  const swept = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator) });
  assert.equal(swept.legacyPresent, true);
  assert.equal(swept.legacyDeleted, false);
  assert.equal(swept.verified, false);
  assert.equal(secretStore.getEntry('team', 'session').orgId, 'legacy');
});

// terra r1 / F1 — THE EVIDENCE IS THE SUMMARY, and the three typed skips are the
// exact shape a completely unwired device produces. A gate that accepted "a
// summary came back" would accept every one of these.
test('2(d) finalization refuses a SKIP-ONLY summary and deletes nothing — the silent-pass trap, closed', async () => {
  const legacy = { team: { session: { authState: 'paired', orgId: 'legacy' } } };
  const cases = [
    ['E_SYNC_ORG_UNRESOLVED', { role: 'admin-writer', orgId: REAL_ORG, push: { outcome: 'skipped', skipped: 'E_SYNC_ORG_UNRESOLVED' }, pull: { outcome: 'skipped', skipped: 'E_SYNC_ORG_UNRESOLVED' } }],
    ['E_SYNC_INSTALL_UNRESOLVED', { role: 'admin-writer', orgId: REAL_ORG, push: { outcome: 'skipped', skipped: 'E_SYNC_INSTALL_UNRESOLVED' }, pull: { outcome: 'ran', applied: 0, received: 0 } }],
    ['E_SYNC_CONFIG_REFUSED', { role: 'pull-only', orgId: REAL_ORG, push: { outcome: 'skipped', skipped: 'E_SYNC_CONFIG_REFUSED' }, pull: { outcome: 'skipped', skipped: 'E_SYNC_CONFIG_REFUSED' } }],
    // A writer whose push ran but acked NOTHING: "it ran" is not "it worked".
    ['acked 0', { role: 'admin-writer', orgId: REAL_ORG, push: { outcome: 'ran', acked: 0, sent: 0 }, pull: { outcome: 'ran', applied: 0, received: 0 } }],
    // A pull-only device that applied and received nothing.
    ['pull 0', { role: 'pull-only', orgId: REAL_ORG, push: { outcome: 'skipped', skipped: 'E_SYNC_DEVICE_PULL_ONLY' }, pull: { outcome: 'ran', applied: 0, received: 0 } }],
    // A failed half.
    ['failed', { role: 'admin-writer', orgId: REAL_ORG, push: { outcome: 'failed', failed: 'E_LIVE_HTTP_401' }, pull: { outcome: 'ran', applied: 3 } }],
  ];

  for (const [label, summary] of cases) {
    const secretStore = makeSecretStore(legacy);
    const { orchestrator } = build({ secretStore });
    await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });

    const refused = await orchestrator.finalizeLegacyMigration({ syncOutcome: outcomeFor(orchestrator, summary) });
    assert.equal(refused.legacyDeleted, false, `${label}: nothing may be deleted`);
    assert.equal(refused.verified, false, `${label}: and it must say so`);
    assert.ok(refused.syncReasons.length > 0, `${label}: with a reason naming what was missing`);
    assert.ok(secretStore.getEntry('team', 'session'), `${label}: the legacy entry survives`);
    assert.equal(secretStore.calls.deleteEntry.length, 0, `${label}: deleteEntry was never called`);
  }
});

test('2(d) finalization with NO evidence at all refuses — absence of evidence is not evidence', async () => {
  const secretStore = makeSecretStore({ team: { session: { authState: 'paired', orgId: 'legacy' } } });
  const { orchestrator } = build({ secretStore });
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });

  const cases = [
    undefined,
    {},
    { syncOutcome: null },
    { syncOutcome: {} },
    // terra r2 — A FAILURE RECORD REFUSES EXACTLY AS AN ABSENT ONE DOES. This is
    // the whole point of recording every attempt: "the last thing that happened
    // was a failure" and "nothing has happened" are the same amount of proof.
    { syncOutcome: recordSyncOutcome({ error: Object.assign(new Error('the sync cycle failed'), { code: 'E_LIVE_HTTP_401' }), wiring: orchestrator.describeWiring() }) },
    // And an untyped rejection is no better than a typed one.
    { syncOutcome: recordSyncOutcome({ error: new Error('boom'), wiring: orchestrator.describeWiring() }) },
    // A record the caller forgot to bind cannot be attributed to this profile.
    { syncOutcome: recordSyncOutcome({ summary: greenSummary(), wiring: null }) },
  ];

  for (const opts of cases) {
    const refused = await orchestrator.finalizeLegacyMigration(opts);
    assert.equal(refused.legacyDeleted, false);
    assert.equal(refused.verified, false);
    assert.ok(Array.isArray(refused.syncReasons) && refused.syncReasons.length > 0, 'every refusal names what was missing');
  }
  assert.ok(secretStore.getEntry('team', 'session'));
  assert.equal(secretStore.calls.deleteEntry.length, 0);
});

// ---------------------------------------------------------------------------
// terra r2 (d) — THE IDENTITY BINDING.
//
// A proof is earned by an identity, not by a profile. Re-enrolment mints a FRESH
// install id against the SAME org (R11: `install_id` is globally unique, so
// Mac A's taken id forces exactly this path), and `install_id` is the key the
// cloud's writer authority is on. An org-only check therefore waves through a
// proof that belongs to the previous enrolment — which is why the record carries
// `{orgId, installId}` and the gate compares BOTH.
// ---------------------------------------------------------------------------

test('terra r2 (d) an identity RE-ESTABLISHED between the green run and the migrate invalidates the proof', async () => {
  const secretStore = makeSecretStore({ team: { session: { authState: 'paired', orgId: 'legacy' } } });
  // The org never changes; only the enrolment does. That is deliberate — if the
  // org changed, the pre-existing org-match gate would refuse and this test
  // would prove nothing about the binding.
  let refuseInstall = null;
  const rpc = makeRpc({
    async listMemberships() {
      return [{ orgId: REAL_ORG, role: 'owner', status: 'active', joinedAt: null, orgName: 'Green Door Artists', orgSlug: null }];
    },
    async callDeviceEnroll({ orgId, installId, deviceLabel }) {
      if (refuseInstall && installId === refuseInstall) {
        const err = new Error('device_enroll refused: E_DEVICE_INSTALL_TAKEN');
        err.code = IDENTITY_ERROR_CODES.INSTALL_TAKEN;
        throw err;
      }
      return {
        deviceId: `device-row-${installId}`, orgId, installId, deviceLabel,
        evidenceWriter: true, evidenceWriterAt: '2026-08-05T12:00:01.000Z', created: true,
      };
    },
  });
  const { orchestrator, settingsStore } = build({ secretStore, rpc });

  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  const firstInstall = settingsStore.loadSettings().syncInstallId;
  assert.ok(firstInstall, 'the first enrolment persisted an install id');

  // The green run happens HERE, under the first enrolment.
  const proof = greenOutcome(orchestrator);
  assert.equal(proof.boundTo.installId, firstInstall, 'the record binds to the identity that ran it');
  assert.equal(proof.boundTo.orgId, REAL_ORG);

  // Now the identity is re-established: the cloud refuses the old install id, so
  // the orchestrator mints a fresh one and enrols THAT. Same org, same account,
  // new devices row.
  refuseInstall = firstInstall;
  const again = await orchestrator.establishIdentity({ deviceLabel: 'Mac A', force: true });
  assert.equal(again.device.reminted, true, 'the re-establishment must have minted a new install id');
  const secondInstall = settingsStore.loadSettings().syncInstallId;
  assert.notEqual(secondInstall, firstInstall);

  // The old proof is now foreign. The org still matches, so ONLY the binding can
  // catch this — and it must.
  const refused = await orchestrator.finalizeLegacyMigration({ syncOutcome: proof });
  assert.equal(refused.legacyDeleted, false, 'a proof earned by the previous enrolment may not be spent by this one');
  assert.equal(refused.verified, false);
  assert.match(
    (refused.syncReasons || []).join(' | '),
    /different identity/i,
    'the refusal must name the identity mismatch, not the org',
  );
  assert.ok(secretStore.getEntry('team', 'session'), 'the legacy entry survives');
  assert.equal(secretStore.calls.deleteEntry.length, 0);

  // A run under the NEW enrolment is spendable, so the gate is freshness, not a
  // permanent lockout.
  const accepted = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator) });
  assert.equal(accepted.legacyDeleted, true);
  assert.equal(secretStore.getEntry('team', 'session'), null);
});

test('2(d) a green summary belonging to ANOTHER org proves nothing about this profile', async () => {
  const secretStore = makeSecretStore({ team: { session: { authState: 'paired', orgId: 'legacy' } } });
  const { orchestrator } = build({ secretStore });
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });

  const refused = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator, PROOF_ORG) });
  assert.equal(refused.legacyDeleted, false);
  assert.ok(secretStore.getEntry('team', 'session'));

  const accepted = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator, REAL_ORG) });
  assert.equal(accepted.legacyDeleted, true);
});

test('2(d) the whole sequence is idempotent — establish, establish, finalize, finalize', async () => {
  const secretStore = makeSecretStore({ team: { session: { authState: 'paired', orgId: 'legacy' } } });
  const { orchestrator, settingsStore } = build({ secretStore });

  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  const setsAfterFirst = secretStore.calls.setEntry.length;
  const patchesAfterFirst = settingsStore.patches.length;

  // A second establishment over an unfinalized profile is still a strict no-op,
  // and still leaves the legacy entry alone.
  const second = await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  assert.equal(second.changed, false);
  assert.equal(secretStore.calls.setEntry.length, setsAfterFirst);
  assert.equal(settingsStore.patches.length, patchesAfterFirst);
  assert.ok(secretStore.getEntry('team', 'session'));

  const first = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator) });
  assert.equal(first.legacyDeleted, true);

  // And finalizing again is a no-op, not a second delete and not an error.
  const again = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator) });
  assert.equal(again.legacyPresent, false);
  assert.equal(again.legacyDeleted, false);
  assert.equal(again.reason, 'nothing-to-migrate');
  assert.equal(secretStore.calls.deleteEntry.length, 1, 'exactly one deletion, ever');
});

test('2(d) the sweep is idempotent — a profile with no legacy entry finds nothing to migrate', async () => {
  const { orchestrator, secretStore } = build();
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  const again = await orchestrator.finalizeLegacyMigration({ syncOutcome: greenOutcome(orchestrator) });
  assert.equal(again.legacyPresent, false);
  assert.equal(again.legacyDeleted, false);
  assert.equal(secretStore.calls.deleteEntry.length, 0);
});

// ---------------------------------------------------------------------------
// 2(e) — no tokens, ever
// ---------------------------------------------------------------------------

test('2(e) the persisted identity entry contains no access_token / refresh_token', async () => {
  const { orchestrator, secretStore } = build();
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  const entry = secretStore.getEntry('team', 'cloudIdentity');

  assert.deepEqual(Object.keys(entry).sort(), identityStore.IDENTITY_FIELDS.slice().sort());
  const serialized = JSON.stringify(entry);
  assert.ok(!/access_token/i.test(serialized));
  assert.ok(!/refresh_token/i.test(serialized));
  assert.ok(!/\btoken\b/i.test(serialized));
});

test('2(e) the store REFUSES a token-shaped field rather than persisting it', async () => {
  const secretStore = makeSecretStore();
  await assert.rejects(
    () => identityStore.writeIdentity(secretStore, {
      orgId: REAL_ORG, uid: OWNER_UID, installId: 'i', deviceRowId: 'd',
      access_token: 'leaked',
    }),
    (err) => err.code === 'E_IDENTITY_TOKEN_LEAK',
  );
  assert.equal(secretStore.calls.setEntry.length, 0, 'a refused write must touch nothing');
});

test('2(e) the refusal is recursive — a nested credential cannot ride in', () => {
  assert.throws(
    () => identityStore.assertNoTokens({ orgId: 'x', extra: { nested: { refresh_token: 'nope' } } }),
    (err) => err.code === 'E_IDENTITY_TOKEN_LEAK',
  );
});

test('2(e) the identity VM crossing IPC is token-free', async () => {
  const { orchestrator } = build();
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  const vm = orchestrator.describe();
  assert.ok(!/token/i.test(JSON.stringify(vm)));
  assert.equal(vm.established, true);
  assert.equal(vm.isWriter, true);
});

// ---------------------------------------------------------------------------
// 2(f) — R7 single-writer regression
// ---------------------------------------------------------------------------

test('2(f) one cloud session per secret store — the controller and the token supplier share it', () => {
  const store = makeSecretStore();
  assert.equal(hasSharedCloudSession(store), false);
  const first = getSharedCloudSession({ secretStore: store, describeConfig: () => null });
  assert.equal(hasSharedCloudSession(store), true);
  const second = getSharedCloudSession({ secretStore: store, describeConfig: () => null });
  assert.strictEqual(second, first, 'a second consumer must receive the SAME instance, not a second authority');

  // And the property is per-store, which is what makes it a real guarantee
  // rather than a process-wide accident: a different store is a different app.
  const other = getSharedCloudSession({ secretStore: makeSecretStore(), describeConfig: () => null });
  assert.notStrictEqual(other, first);
});

test('2(f) the team controller accepts an injected cloud session and mints none of its own', () => {
  const { createTeamController } = require('../electron/team/controller');
  const store = makeSecretStore();
  const injected = getSharedCloudSession({ secretStore: store, describeConfig: () => null });
  // Constructing with the injection must not create a second instance for this
  // store — if the controller minted its own, the WeakMap entry would still hold
  // `injected` and the controller would be talking to a different object.
  const controller = createTeamController({
    secretStore: store,
    deps: {
      cloudSession: injected,
      store: { loadSettings: () => ({}), savePartialSettings: async () => ({ success: true }) },
      getDbSafe: () => null,
      deviceKeyStore: null,
    },
  });
  assert.ok(controller && typeof controller.signIn === 'function');
  assert.strictEqual(getSharedCloudSession({ secretStore: store }), injected);
});

test('2(f) the shared supplier returns the LIVE token, and falls back to the stored one', async () => {
  const store = makeSecretStore({ team: { authSession: { access_token: 'stored-token', refresh_token: 'r' } } });

  let restores = 0;
  const live = {
    getClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: 'live-token' } } }) } }),
    restore: async () => { restores += 1; return true; },
    describe: () => ({ hasSession: true }),
  };
  const supplier = makeAccessTokenSupplier(live, { secretStore: store });
  assert.equal(await supplier(), 'live-token');
  assert.equal(await supplier(), 'live-token');
  assert.equal(restores, 1, 'restore runs once per session instance, not once per call');

  const noClient = { getClient: () => null, restore: async () => false };
  assert.equal(await makeAccessTokenSupplier(noClient, { secretStore: store })(), 'stored-token');

  const empty = makeSecretStore();
  await assert.rejects(
    () => makeAccessTokenSupplier(noClient, { secretStore: empty })(),
    /no stored cloud session/,
  );
});

test('2(f) the main process wires ONE session into the controller and the sync token supplier', () => {
  // Read the composition root as text: requiring electron/ipc-handlers.js needs
  // an Electron runtime, and the property being pinned is a wiring decision that
  // is visible in the source and would be silently undone by an edit.
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');

  const supplier = src.slice(src.indexOf('function _syncTokenSupplier'), src.indexOf('function _resolveSyncIdentity'));
  assert.ok(supplier.includes('makeAccessTokenSupplier(_getSharedCloudSession()'),
    'the sync token supplier must read through the shared session');
  assert.match(src, /createTeamController\(\{[\s\S]{0,300}deps:\s*\{\s*cloudSession:\s*_getSharedCloudSession\(\)/,
    'the controller must receive the shared session');
  assert.equal(
    (src.match(/createCloudSession\(/g) || []).length, 0,
    'ipc-handlers.js must never construct a cloud session directly — that is a second authority',
  );
});

// ---------------------------------------------------------------------------
// R6 — the repointed read, and the failure modes that used to be silent
// ---------------------------------------------------------------------------

test('R6 the handler reads (team,cloudIdentity), not the legacy (team,session)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const fn = src.slice(src.indexOf('function _resolveSyncIdentity'), src.indexOf('function _getSyncDriver'));
  assert.ok(fn.includes('IDENTITY_NAMESPACE, IDENTITY_ENTRY'), 'the read must go through the identity store constants');
  assert.ok(!/getEntry\(\s*['"]team['"]\s*,\s*['"]session['"]\s*\)/.test(fn),
    'the legacy entry must no longer feed the sync wiring');
});

test('R6 a stale legacy entry can no longer outrank a valid cloud identity', () => {
  // Both entries present, disagreeing. The derivation must follow the new one,
  // because that is the only source it is handed.
  const identity = { schemaVersion: 1, orgId: REAL_ORG, uid: OWNER_UID, installId: 'i-1', deviceRowId: 'd-1' };
  const wiring = resolveSyncWiring({
    settings: { syncInstallId: 'i-1', syncAdminWriterDeviceId: 'i-1' },
    session: identity,
    identity: { deviceId: 'i-1' },
  });
  assert.equal(wiring.orgId, REAL_ORG);
  assert.notEqual(wiring.orgId, PROOF_ORG);
});

// ---------------------------------------------------------------------------
// R10 / R11 — the designation surface and the org chooser
// ---------------------------------------------------------------------------

test('R10 syncInstallId and syncAdminWriterDeviceId are NOT settings the renderer can patch', () => {
  const { validateSettingsPatch } = require('../electron/shared/validate');
  for (const key of ['syncInstallId', 'syncAdminWriterDeviceId']) {
    assert.throws(
      () => validateSettingsPatch({ [key]: 'anything' }),
      /Unknown settings key/,
      `${key} must stay outside ALLOWED_SETTINGS_KEYS — the absence is a privilege boundary`,
    );
  }
});

test('R10 a writer change validates its target against the CLOUD roster first', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
    async listDevices() {
      return [
        { deviceRowId: 'device-row-1', installId: 'minted-install-1', isWriter: true, revokedAt: null },
        { deviceRowId: 'device-row-2', installId: 'other-install', isWriter: false, revokedAt: null },
      ];
    },
  });
  const { orchestrator } = build({ rpc });
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });

  await assert.rejects(
    () => orchestrator.setWriterDevice({ deviceRowId: 'not-in-this-org' }),
    (err) => err.code === IDENTITY_ERROR_CODES.DEVICE_UNRESOLVED,
  );

  await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });

  // ── THE HAND-OVER IS ONE CALL, AND THAT IS THE POINT ──────────────────────
  //
  // This used to assert a two-step PATCH — clear the incumbent, then set the
  // successor — and the two-instance proof showed what that shape actually
  // does in front of 0007: promote-while-held collides with the SD-44 partial
  // unique index and returns an untyped HTTP 400, and the stand-down-first
  // workaround leaves the ORG WITH NO WRITER between the two round trips.
  // 0008's `device_set_writer` clears and sets inside ONE transaction.
  //
  // Asserting the WHOLE call list, not just the presence of the RPC: a
  // reintroduced clear-then-set (or a belt-and-braces PATCH left beside the
  // RPC) has to fail here, and a bare `assert.ok(includes RPC)` would not
  // notice either.
  assert.deepEqual(
    rpc.calls.filter((c) => c[0] === 'callDeviceSetWriter' || c[0] === 'clearEvidenceWriter'),
    [['callDeviceSetWriter', REAL_ORG, 'device-row-2']],
    'designating a writer must be exactly one atomic server call',
  );
});

test('R10 CLEARING a designation keeps the raw column write, because 0008 has no clear-only RPC', async () => {
  // `device_set_writer(org, device)` always ends with a designated writer, so
  // "this device no longer publishes evidence" — the `on:false` arm of the
  // Account section's toggle — has no RPC to route through. It stays on 0003's
  // column-level GRANT, under the same 0007 owner-only policy and guard.
  //
  // Mutation proof: routing the clear through the RPC would DESIGNATE the very
  // device the owner asked to stand down, so the call list is pinned both ways.
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
    async listDevices() {
      return [{ deviceRowId: 'device-row-1', installId: 'minted-install-1', isWriter: true, revokedAt: null }];
    },
  });
  const { orchestrator } = build({ rpc });
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });

  await orchestrator.setWriterDevice({ deviceRowId: 'device-row-1', on: false });
  assert.deepEqual(
    rpc.calls.filter((c) => c[0] === 'callDeviceSetWriter' || c[0] === 'clearEvidenceWriter'),
    [['clearEvidenceWriter', 'device-row-1']],
    'a stand-down must not be routed through an RPC whose only outcome is a designation',
  );
});

test('R10 refreshWriterDesignation caches the CLOUD answer, including the demotion', async () => {
  let writer = true;
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
    async listDevices() {
      return [{ deviceRowId: 'device-row-1', installId: 'minted-install-1', isWriter: writer, revokedAt: null }];
    },
  });
  const { orchestrator, settingsStore, deviceKeyStore } = build({ rpc });
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  assert.equal(settingsStore.loadSettings().syncAdminWriterDeviceId, deviceKeyStore.getIdentity().deviceId);

  writer = false;
  const refreshed = await orchestrator.refreshWriterDesignation();
  assert.equal(refreshed.changed, true);
  assert.equal(refreshed.isWriter, false);
  assert.equal(settingsStore.loadSettings().syncAdminWriterDeviceId, null,
    'losing the flag in the cloud must fall back to pull-only locally');
});

test('R11 multiple memberships refuse to guess — the chooser is a typed refusal, not a silent pick', async () => {
  const rpc = makeRpc({
    async listMemberships() {
      return [
        { orgId: PROOF_ORG, role: 'owner', status: 'active', orgName: 'Two-Instance Proof Org' },
        { orgId: REAL_ORG, role: 'owner', status: 'active', orgName: 'Green Door Artists' },
      ];
    },
  });
  const { orchestrator } = build({ rpc });
  await assert.rejects(
    () => orchestrator.establishIdentity({ deviceLabel: 'Mac A' }),
    (err) => {
      assert.equal(err.code, IDENTITY_ERROR_CODES.ORG_UNRESOLVED);
      assert.equal(err.detail.memberships.length, 2);
      return true;
    },
  );

  // Pinning the org resolves it, and it binds to the REAL org rather than the proof org.
  const picked = await orchestrator.establishIdentity({ orgId: REAL_ORG, deviceLabel: 'Mac A' });
  assert.equal(picked.identity.orgId, REAL_ORG);
});

test('R11 an org the caller is not a member of is a refusal, never an implicit bootstrap', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
  });
  const { orchestrator } = build({ rpc });
  await assert.rejects(
    () => orchestrator.establishIdentity({ orgId: PROOF_ORG }),
    (err) => err.code === IDENTITY_ERROR_CODES.NO_MEMBERSHIP,
  );
  assert.equal(rpc.calls.filter((c) => c[0] === 'callOrgBootstrap').length, 0);
});

test('R11 bootstrap runs ONLY when the account has no membership at all', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
  });
  const { orchestrator } = build({ rpc });
  const result = await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  assert.equal(result.reason, 'joined');
  assert.equal(rpc.calls.filter((c) => c[0] === 'callOrgBootstrap').length, 0);
});

// ---------------------------------------------------------------------------
// EXPLICIT "create a new organization" intent (`createNew`).
//
// The pin directly above is CONSCIOUSLY SUPERSEDED for the flagged path only.
// It stays green because the default — `createNew` absent — must keep behaving
// exactly as it did: an `orgName` alone is still NOT a bootstrap instruction,
// because that inference is what turns a typo into a duplicate tenant. What
// changes is that an operator can now SAY they want a second org.
// ---------------------------------------------------------------------------

test('createNew:true bootstraps a NEW org even when the account already has memberships', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
  });
  const { orchestrator } = build({ rpc });
  const result = await orchestrator.establishIdentity({
    orgName: 'Second Label', createNew: true, deviceLabel: 'Mac A',
  });
  assert.deepEqual(
    rpc.calls.filter((c) => c[0] === 'callOrgBootstrap'),
    [['callOrgBootstrap', 'Second Label']],
    'the explicit intent must reach org_bootstrap exactly once',
  );
  assert.equal(result.changed, true);
});

test('createNew:true without an org name is a typed refusal before any RPC', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
  });
  const { orchestrator } = build({ rpc });
  await assert.rejects(
    () => orchestrator.establishIdentity({ createNew: true }),
    (err) => err.code === IDENTITY_ERROR_CODES.INVALID_REQUEST,
  );
  assert.equal(rpc.calls.filter((c) => c[0] === 'callOrgBootstrap').length, 0);
});

test('createNew:true with a pinned orgId is contradictory — refused, never a silent join or a silent create', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
  });
  const { orchestrator } = build({ rpc });
  await assert.rejects(
    () => orchestrator.establishIdentity({ orgId: REAL_ORG, orgName: 'Second Label', createNew: true }),
    (err) => err.code === IDENTITY_ERROR_CODES.INVALID_REQUEST,
  );
  assert.equal(rpc.calls.filter((c) => c[0] === 'callOrgBootstrap').length, 0);
});

test('createNew:false is byte-identical to omitting it — an orgName alone still joins, never creates', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
  });
  const { orchestrator } = build({ rpc });
  const result = await orchestrator.establishIdentity({ orgName: 'Green Door Artists', createNew: false });
  assert.equal(result.reason, 'joined');
  assert.equal(result.identity.orgId, REAL_ORG);
  assert.equal(rpc.calls.filter((c) => c[0] === 'callOrgBootstrap').length, 0);
});

test('createNew:false still refuses to guess between multiple memberships', async () => {
  const rpc = makeRpc({
    async listMemberships() {
      return [
        { orgId: PROOF_ORG, role: 'owner', status: 'active' },
        { orgId: REAL_ORG, role: 'owner', status: 'active' },
      ];
    },
  });
  const { orchestrator } = build({ rpc });
  await assert.rejects(
    () => orchestrator.establishIdentity({ orgName: 'Anything', createNew: false }),
    (err) => err.code === IDENTITY_ERROR_CODES.ORG_UNRESOLVED,
  );
});

test('createNew surfaces the server\'s duplicate-name refusal typed, rather than reporting success', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
    async callOrgBootstrap({ orgName }) {
      this.calls.push(['callOrgBootstrap', orgName]);
      const err = new Error('org_bootstrap refused: E_ORG_ALREADY_BOOTSTRAPPED');
      err.code = IDENTITY_ERROR_CODES.ALREADY_BOOTSTRAPPED;
      throw err;
    },
  });
  const { orchestrator } = build({ rpc });
  await assert.rejects(
    () => orchestrator.establishIdentity({ orgName: 'Green Door Artists', createNew: true }),
    (err) => err.code === IDENTITY_ERROR_CODES.ALREADY_BOOTSTRAPPED,
  );
  // GATE 4 is the idempotency authority; the local flow must not enrol a device
  // against an org the server refused to create.
  assert.equal(rpc.calls.filter((c) => c[0] === 'callDeviceEnroll').length, 0);
});

test('R11 an install id taken a SECOND time is a hard refusal, not an infinite re-mint', async () => {
  const rpc = makeRpc({
    async listMemberships() { return [{ orgId: REAL_ORG, role: 'owner', status: 'active' }]; },
    async callDeviceEnroll({ installId }) {
      this.calls.push(['callDeviceEnroll', installId]);
      const err = new Error('device_enroll refused: E_DEVICE_INSTALL_TAKEN');
      err.code = IDENTITY_ERROR_CODES.INSTALL_TAKEN;
      throw err;
    },
  });
  const settingsStore = makeSettingsStore({ syncInstallId: MAC_A_PROOF_INSTALL });
  const { orchestrator } = build({ rpc, settingsStore });
  await assert.rejects(
    () => orchestrator.establishIdentity({ deviceLabel: 'Mac A' }),
    (err) => err.code === IDENTITY_ERROR_CODES.INSTALL_TAKEN,
  );
  assert.equal(rpc.calls.filter((c) => c[0] === 'callDeviceEnroll').length, 2);
});

// ---------------------------------------------------------------------------
// Fail-closed preconditions
// ---------------------------------------------------------------------------

test('a refused config never reaches the network and never writes anything', async () => {
  const secretStore = makeSecretStore();
  const settingsStore = makeSettingsStore();
  const rpc = makeRpc();
  const orchestrator = createIdentityOrchestrator({
    secretStore,
    settingsStore,
    deviceKeyStore: makeDeviceKeyStore(),
    cloudSession: makeCloudSession(),
    describeConfig: () => ({ ok: false, reason: 'missing', field: 'SUPABASE_PROJECT_REF' }),
    getAccessToken: async () => 'token',
    rpc,
  });
  await assert.rejects(
    () => orchestrator.establishIdentity({ orgName: 'Green Door Artists' }),
    (err) => err.code === IDENTITY_ERROR_CODES.CONFIG_REFUSED,
  );
  assert.equal(rpc.calls.length, 0);
  assert.equal(secretStore.calls.setEntry.length, 0);
  assert.equal(settingsStore.patches.length, 0);
});

test('no signed-in account is a typed refusal, not a half-written identity', async () => {
  const { orchestrator, secretStore } = build({ cloudSession: makeCloudSession({ hasSession: false }) });
  await assert.rejects(
    () => orchestrator.establishIdentity({ orgName: 'Green Door Artists' }),
    (err) => err.code === IDENTITY_ERROR_CODES.NO_SESSION,
  );
  assert.equal(secretStore.getEntry('team', 'cloudIdentity'), null);
});

test('describe() is honest before anything is established', () => {
  const { orchestrator } = build({ cloudSession: makeCloudSession({ hasSession: false }) });
  const vm = orchestrator.describe();
  assert.equal(vm.signedIn, false);
  assert.equal(vm.established, false);
  assert.equal(vm.orgId, null);
  assert.equal(vm.isWriter, false);
  assert.deepEqual(vm.wiring, { orgId: null, deviceId: null, installId: null, adminWriterDeviceId: null });
});

test('sign-out clears the identity entry and the derived designation', async () => {
  const { orchestrator, secretStore, settingsStore } = build();
  await orchestrator.establishIdentity({ orgName: 'Green Door Artists' });
  assert.ok(secretStore.getEntry('team', 'cloudIdentity'));

  await orchestrator.signOut();
  assert.equal(secretStore.getEntry('team', 'cloudIdentity'), null);
  assert.equal(settingsStore.loadSettings().syncAdminWriterDeviceId, null);
});

test('sign-in routes through the sanctioned controller chain and never writes the auth entry itself', async () => {
  const secretStore = makeSecretStore();
  const seen = [];
  const teamController = { async signIn(creds) { seen.push(creds.email); return {}; } };
  const orchestrator = createIdentityOrchestrator({
    secretStore,
    settingsStore: makeSettingsStore(),
    deviceKeyStore: makeDeviceKeyStore(),
    cloudSession: makeCloudSession(),
    describeConfig: () => ({ ok: true, url: 'https://x.supabase.co', anonKey: 'k'.repeat(40) }),
    getAccessToken: async () => 'token',
    teamController,
  });
  await orchestrator.signIn({ email: 'owner@example.test', password: 'not-logged' });
  assert.deepEqual(seen, ['owner@example.test']);
  assert.equal(secretStore.calls.setEntry.length, 0, 'the orchestrator must never write ANY entry during sign-in');
});

test('the identity tree never writes (team,authSession) and never clears mesh keys — statically, not by hope', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  // COMMENTS ARE STRIPPED FIRST. Both prohibitions are DISCUSSED at length in
  // this tree's prose (that is the point of the prose), so a naive text match
  // would fire on the explanation rather than on the deed.
  // LINE comments first, THEN block comments. The other order is a real bug:
  // prose containing a glob like `electron/identity/**` opens a block comment
  // that swallows the file up to the next `*/`, and every assertion below then
  // passes for the wrong reason.
  const stripComments = (src) => src
    .split('\n')
    .map((line) => line.replace(/(^|[^:])\/\/.*$/, '$1'))
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  const dir = path.resolve(__dirname, '..', 'electron', 'identity');
  const names = fs.readdirSync(dir).filter((n) => n.endsWith('.js'));
  assert.ok(names.length >= 4, 'the identity tree must actually be there to be checked');

  for (const name of names) {
    const code = stripComments(fs.readFileSync(path.join(dir, name), 'utf8'));
    assert.ok(!/setEntry\(\s*['"]team['"]\s*,\s*['"]authSession['"]/.test(code),
      `${name} must never write the auth entry — that is cloud-session's single-writer chain`);
    assert.ok(!/\bclearAll\s*\(/.test(code),
      `${name} must never call deviceKeyStore.clearAll — unpair() is not the migration primitive`);
  }

  // And the check is not vacuous: the stripper must leave real code behind.
  const orchestrator = stripComments(fs.readFileSync(path.join(dir, 'orchestrator.js'), 'utf8'));
  assert.ok(orchestrator.includes('deleteEntry(LEGACY_NAMESPACE, LEGACY_ENTRY)'),
    'the legacy delete must survive comment stripping, or this test proves nothing');
});

// ---------------------------------------------------------------------------
// TWO-INSTANCE PROOF, DEFECT 1 — THE WRITER HAND-OVER IS ATOMIC, AND ITS
// REFUSALS ARE TYPED.
//
// Evidence: docs/alpha/verification/sync-rebuild/TWO-INSTANCE-EVIDENCE-2026-08-09.md
// §7 and its DIRECTOR CORRECTION. The client issued a raw PATCH to
// /rest/v1/devices; promoting B while A held the designation collided with
// 0007's SD-44 partial unique index and returned an UNTYPED HTTP 400, and the
// stand-down-then-promote workaround left the org writer-less in between.
// 0008 shipped `public.device_set_writer` for exactly this operation.
// ---------------------------------------------------------------------------

const identityRpc = require('../electron/identity/cloud-rpc');
const { classifyCloudRefusal } = require('../electron/identity/errors');

const RPC_CONFIG = Object.freeze({
  ok: true, url: 'https://project.example.invalid', anonKey: 'anon-key-0123456789',
});
const RPC_TOKEN = 'access-token-0123456789';

function recordingFetch(status, body) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, method: (init && init.method) || 'GET', body: init && init.body ? JSON.parse(init.body) : null });
    return { status, text: async () => (body === null ? '' : JSON.stringify(body)) };
  };
  return { seen, fetchImpl };
}

test('defect 1: designating a writer calls the device_set_writer RPC, not a PATCH of the devices table', async () => {
  const { seen, fetchImpl } = recordingFetch(200, {
    org_id: REAL_ORG, device_id: 'device-row-2', install_id: 'other-install',
    evidence_writer: true, cleared_designations: 1,
  });
  const res = await identityRpc.callDeviceSetWriter({
    config: RPC_CONFIG, token: RPC_TOKEN, orgId: REAL_ORG, deviceRowId: 'device-row-2', fetchImpl,
  });

  assert.equal(seen.length, 1, 'the hand-over is ONE round trip, or it is not atomic');
  assert.equal(seen[0].method, 'POST');
  assert.match(seen[0].url, /\/rest\/v1\/rpc\/device_set_writer$/,
    'a raw PATCH of /rest/v1/devices is the defect: it cannot clear and set in one transaction');
  assert.doesNotMatch(seen[0].url, /\/rest\/v1\/devices\?/);
  assert.deepEqual(seen[0].body, { p_org_id: REAL_ORG, p_device_id: 'device-row-2' });
  // `cleared_designations` is the server reporting that it swept the incumbent
  // inside the same transaction — the fact the two-step client could not have.
  assert.equal(res.clearedDesignations, 1);
  assert.equal(res.evidenceWriter, true);
});

test('defect 1: device_set_writer answering 2xx with no device_id is a refusal, never a success', async () => {
  const { fetchImpl } = recordingFetch(200, { org_id: REAL_ORG });
  await assert.rejects(
    () => identityRpc.callDeviceSetWriter({
      config: RPC_CONFIG, token: RPC_TOKEN, orgId: REAL_ORG, deviceRowId: 'device-row-2', fetchImpl,
    }),
    (err) => err.code === IDENTITY_ERROR_CODES.CLOUD_REFUSED,
  );
});

test('defect 1: the RPC\'s three typed refusals reach the caller as themselves, not as "sign in again"', async () => {
  // 0008 raises all three with ERRCODE='insufficient_privilege', so they arrive
  // as HTTP 403 — and this transport turns an UNRECOGNISED 403 into
  // E_IDENTITY_NO_SESSION and discards the body. Without a classification entry
  // each of these would tell the owner their session expired.
  for (const token of ['E_WRITER_FORBIDDEN', 'E_DEVICE_NOT_ACTIVE', 'E_ORG_UNPROVISIONED']) {
    assert.equal(
      classifyCloudRefusal({ message: `device_set_writer refused: ${token} — because` }), token,
      `${token} is not classified by the identity surface`,
    );
    const { fetchImpl } = recordingFetch(403, { message: `device_set_writer refused: ${token} — because` });
    let thrown = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      await identityRpc.callDeviceSetWriter({
        config: RPC_CONFIG, token: RPC_TOKEN, orgId: REAL_ORG, deviceRowId: 'device-row-2', fetchImpl,
      });
    } catch (err) { thrown = err; }
    assert.equal(thrown && thrown.code, token, `${token} arrived as ${thrown && thrown.code}`);
    assert.notEqual(thrown.code, IDENTITY_ERROR_CODES.NO_SESSION);
  }
});

test('defect 1: every device_set_writer refusal has canonical renderer copy of its own', async () => {
  // The main process's message for these is generic prose keyed to the code;
  // the renderer's REFUSAL_COPY is what turns the code into a sentence the
  // owner can act on. A code with no entry falls through to "the cloud refused
  // the request", which is true and useless.
  const { refusalCopy } = await import('../renderer/social/adapters/identity-adapter.js');
  const generic = refusalCopy('E_IDENTITY_CLOUD_REFUSED', 'x');
  for (const token of ['E_WRITER_FORBIDDEN', 'E_DEVICE_NOT_ACTIVE', 'E_ORG_UNPROVISIONED']) {
    const copy = refusalCopy(token, 'the cloud refused the request (HTTP 403)');
    assert.notEqual(copy, generic, `${token} has no copy of its own`);
    assert.doesNotMatch(copy, /HTTP 403/, `${token} shows the raw transport message`);
  }
  assert.match(refusalCopy('E_WRITER_FORBIDDEN', ''), /owner/i, 'SD-60 is the server rule and the copy must say so');

  // ONE FACT, ONE SENTENCE, WHEREVER THE OWNER MEETS IT. The Account section's
  // writer toggle and the Team surface reach the same three 0008 refusals, and
  // identity-adapter.js says in a comment that its copy is worded identically
  // to the team adapter's. That claim was FALSE for E_ORG_UNPROVISIONED — the
  // Account copy said "…so the evidence writer cannot be changed" while the
  // team copy said "…so team changes cannot be made", which is one server fact
  // (the org has no licenses row) described two ways depending on which screen
  // you were standing on, the narrower version also being the less true one.
  // Asserting it here is what stops the comment from drifting back into fiction.
  const { teamRefusalCopy } = await import('../renderer/social/screens/data/team/cloud-adapter.js');
  for (const token of ['E_WRITER_FORBIDDEN', 'E_DEVICE_NOT_ACTIVE', 'E_ORG_UNPROVISIONED']) {
    assert.equal(
      refusalCopy(token, 'ignored'), teamRefusalCopy(token, 'ignored'),
      `${token} is worded differently on the Account surface than on the Team surface`,
    );
  }
});

// ---------------------------------------------------------------------------
// TWO-USER PROOF, DEFECT 4 — A NULL DESIGNATION IS A FACT ABOUT THIS MAC.
//
// Evidence: TWO-USER-REFUSAL-PATHS-2026-08-10.md §9.4. Zoe's enrolment reported
// "no designated admin-writer device" while alec's Mac B demonstrably held
// `evidence_writer_at`. `syncAdminWriterDeviceId` is two-valued by construction
// (this Mac's own id, or null), and 0003's `devices_select_member` hides other
// members' device rows from a non-admin — so a null cache can NEVER be evidence
// that the organization has no writer.
// ---------------------------------------------------------------------------

test('defect 4: an absent designation is reported as a fact about THIS device, not about the org', () => {
  const role = resolveDeviceRole({ deviceId: 'device-abc', adminWriterDeviceId: null });
  assert.equal(role.role, 'pull-only', 'the refusal direction is unchanged — this is about the REASON');
  assert.doesNotMatch(
    role.reason, /no designated admin-writer device/,
    'this claims the ORGANIZATION has no writer, which a null local cache cannot establish',
  );
  assert.match(role.reason, /this device/i, 'the reason must name the thing it actually knows');
  // The other three reasons are untouched: they are already claims about this
  // device's own identity or its comparison with a designation it CAN see.
  assert.equal(
    resolveDeviceRole({ deviceId: 'device-abc', adminWriterDeviceId: 'device-xyz' }).reason,
    'device is not the designated admin-writer',
  );
  assert.equal(
    resolveDeviceRole({ deviceId: 'device-abc', adminWriterDeviceId: 'device-abc' }).reason,
    'device matches the designated admin-writer',
  );
  assert.equal(resolveDeviceRole({ deviceId: '', adminWriterDeviceId: null }).reason, 'device identity unresolved');
});
