'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const { CHANNELS } = require('../electron/ipc-contract');
const { createTeamController } = require('../electron/team/controller');
const { registerTeamHandlers } = require('../electron/team/ipc-handlers');

const TEAM_CHANNELS = [
  'team:status',
  'team:enable',
  'team:disable',
  'team:signin',
  'team:signout',
  'team:pair:begin',
  'team:pair:sas:confirm',
  'team:invite:create',
  'team:join:requests',
  'team:join:approve',
  'team:join:poll',
  'team:unpair',
  'team:members:list',
  'team:member:revoke',
  'team:sync:now',
  'team:coord:load',
  'team:health:get',
  'team:event',
  'team:admin:fleet',
  'team:diag:local',
  'team:diag:request',
  'team:diag:list',
  'team:diag:get',
];

function makeController(secretStore = null) {
  const store = {
    loadSettings: () => ({ teamSyncEnabled: false, teamAutoSyncEnabled: true }),
    savePartialSettings: async () => ({ success: true, revision: 1 }),
  };
  return createTeamController({
    secretStore,
    deps: {
      store,
      getDbSafe: () => null,
      deviceKeyStore: null,
    },
  });
}

function registerWith(controller, validateSender = () => {}, extra = {}) {
  const handlers = new Map();
  const sent = [];
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const BrowserWindow = {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    }],
  };
  registerTeamHandlers({ ipcMain, CHANNELS, validateSender, teamController: controller, BrowserWindow, ...extra });
  return { handlers, sent };
}

function makeSecretStore() {
  const entries = new Map();
  const key = (ns, name) => `${ns}:${name}`;
  return {
    isAvailable: () => true,
    getEntry: (ns, name) => entries.get(key(ns, name)) || null,
    setEntry: async (ns, name, value) => { entries.set(key(ns, name), JSON.parse(JSON.stringify(value))); },
    deleteEntry: async (ns, name) => { entries.delete(key(ns, name)); },
    _entries: entries,
  };
}

function makeDeviceKeyStore() {
  const deks = new Map();
  return {
    identity: null,
    activeEpoch: null,
    isAvailable: () => true,
    getIdentity() { return this.identity; },
    setIdentity: async function setIdentity(identity) { this.identity = { ...identity }; },
    getDek: (epoch) => deks.get(Number(epoch)) || null,
    putDek: async (epoch, dek) => { deks.set(Number(epoch), Buffer.from(dek)); },
    getActiveEpoch() { return this.activeEpoch; },
    setActiveEpoch: async function setActiveEpoch(epoch) { this.activeEpoch = Number(epoch); },
  };
}

function makeMeshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE mesh_org (
      org_id TEXT PRIMARY KEY,
      owner_peer_id TEXT NOT NULL,
      epoch INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY CHECK (id = 'self'),
      peer_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      paired_at TEXT NOT NULL
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT,
      first_seen_at TEXT NOT NULL,
      is_current_member INTEGER NOT NULL DEFAULT 1,
      revoked_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE sync_oplog (id INTEGER PRIMARY KEY);
    CREATE TABLE org_members (
      org_id TEXT NOT NULL,
      peer_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
      added_at TEXT NOT NULL,
      PRIMARY KEY (org_id, peer_id)
    );
    INSERT INTO accounts (id, name, created_at, updated_at)
    VALUES ('acct-1', 'Artist One', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
  `);
  return db;
}

test('CHANNELS.TEAM declares the Team request surface plus push event', () => {
  const actual = Object.values(CHANNELS.TEAM);
  assert.deepEqual(actual, TEAM_CHANNELS);
});

test('registerTeamHandlers registers every request channel and leaves team:event push-only', () => {
  const { handlers } = registerWith(makeController());
  for (const ch of TEAM_CHANNELS.filter((ch) => ch !== 'team:event')) {
    assert.ok(handlers.has(ch), `${ch} not registered`);
  }
  assert.equal(handlers.has('team:event'), false);
});

test('team:status is safe before pairing and with no secret store', () => {
  const { handlers } = registerWith(makeController());
  const status = handlers.get(CHANNELS.TEAM.STATUS)({ senderFrame: { url: 'file:///renderer/index.html' } });
  assert.equal(status.paired, false);
  assert.equal(status.enabled, false);
  assert.equal(status.encryptionAvailable, false);
  assert.equal(status.authState, 'signed-out');
  assert.deepEqual(status.members, []);
});

test('mutating handlers surface E_TEAM_ENCRYPTION_UNAVAILABLE with null secretStore', async () => {
  const { handlers } = registerWith(makeController());
  const result = await handlers.get(CHANNELS.TEAM.ENABLE)({ senderFrame: { url: 'file:///renderer/index.html' } });
  assert.equal(result.error, 'E_TEAM_ENCRYPTION_UNAVAILABLE');
  assert.ok(result.message);
});

test('handlers validate sender before reading payload or calling controller', async () => {
  let called = false;
  const { handlers } = registerWith(makeController(), () => {
    called = true;
    throw new Error('blocked sender');
  });

  await assert.rejects(
    () => handlers.get(CHANNELS.TEAM.PAIR_BEGIN)({}, { email: 'bad' }),
    /blocked sender/,
  );
  assert.equal(called, true);
});

test('team controller event fan-out sends team:event to live windows', async () => {
  const secretStore = {
    isAvailable: () => true,
    getEntry: () => null,
  };
  const controller = makeController(secretStore);
  const { handlers, sent } = registerWith(controller);

  // FU-SY-4: this used to be triggered through PAIR_BEGIN, whose create-org
  // ceremony emitted a status event before finalizing. That ceremony is deleted,
  // so the fan-out is driven from TEAM.DISABLE — a surviving action that emits the
  // same { type: 'status' } event. The assertion (the controller's events reach
  // every live window over TEAM.EVENT) is unchanged.
  await handlers.get(CHANNELS.TEAM.DISABLE)(
    { senderFrame: { url: 'file:///renderer/index.html' } },
  );

  assert.ok(sent.some((evt) => evt.channel === CHANNELS.TEAM.EVENT && evt.payload.type === 'status'));
});

test('team:health:get returns the mesh health VM through IPC', async () => {
  const controller = makeController({
    isAvailable: () => true,
    getEntry: () => null,
  });
  const { handlers } = registerWith(controller);
  const vm = await handlers.get(CHANNELS.TEAM.HEALTH_GET)({ senderFrame: { url: 'file:///renderer/index.html' } });
  assert.equal(vm.relay.online, false);
  assert.deepEqual(vm.peers, []);
  assert.deepEqual(vm.localErrors, []);
});

test('team:coord:load returns an error DTO (not a rejection) when opts fail validation', async () => {
  const controller = makeController({
    isAvailable: () => true,
    getEntry: () => null,
  });
  const { handlers } = registerWith(controller);
  // A non-UUID accountId makes validateTeamCoordOpts throw; the handler must
  // catch it and return a plain DTO carrying .error rather than rejecting.
  const result = await handlers.get(CHANNELS.TEAM.COORD_LOAD)(
    { senderFrame: { url: 'file:///renderer/index.html' } },
    { accountId: 'not-a-uuid' },
  );
  assert.ok(result && typeof result === 'object', 'returns a DTO object');
  assert.ok(result.error, 'DTO carries an error code');
});

// FU-SY-4 — THREE DELETED TESTS, one deleted helper (makeSupabaseMock).
//
//   'create-org signs in, bootstraps the relay org, and stores the relay peer id'
//   'D1 role-seeding race: org_members admin row for the owner lands before
//    pairing resolves (no roleless window)'
//   'create-org without sign-in fails honestly (no fabricated local org)'
//
// All three drove the create-org pairing ceremony end to end:
// pairBegin({ mode: 'create-org' }) → SAS → confirmSas → bootstrapOrg writing
// orgs/org_members/org_peers to the retired relay. electron/team/org-bootstrap.js,
// the SAS crypto and _finalizePairing itself were deleted with the engine (owner
// rulings UF-OD-3/SD-56, SD-52), so there is no pairing ceremony left to assert
// about; every one of those entry points now refuses with E_SYNC_LEGACY_PROTOCOL.
//
// The D1 role-seeding guarantee they defended is not silently lost: with no
// pairing path, org_members stays empty, and the single-user rule (see 'B5
// single-user mode (empty org_members) reads as admin' below) is what
// resolveLocalRole() answers from — the same 'admin' verdict, from the only
// mechanism that can still fire.


// --- B5: admin fleet + diag-bundle channels (read-only v1, role-guarded) ---

function makeOrgMembersDb({ selfPeerId, selfRole, otherRole = 'admin' } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE account_platforms (id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL, base_platform TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE daily_snapshots (id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL, base_platform TEXT NOT NULL, snapshot_date TEXT NOT NULL, scraped_at TEXT NOT NULL, followers INTEGER, payload_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL);
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY CHECK (id = 'self'), peer_id TEXT NOT NULL, org_id TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '', paired_at TEXT NOT NULL
    );
    CREATE TABLE sync_peers (
      peer_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, device_label TEXT NOT NULL DEFAULT '',
      schema_version INTEGER, last_seen_at TEXT, first_seen_at TEXT NOT NULL,
      is_current_member INTEGER NOT NULL DEFAULT 1, revoked_at TEXT
    );
    CREATE TABLE connection_freshness (
      account_id TEXT NOT NULL, platform_key TEXT NOT NULL, peer_id TEXT NOT NULL,
      persona_id TEXT, base_platform TEXT NOT NULL, last_captured_synced_at TEXT NOT NULL,
      source_tier TEXT NOT NULL, source_origin TEXT NOT NULL, capture_outcome TEXT NOT NULL DEFAULT 'ok',
      row_count INTEGER NOT NULL DEFAULT 0, last_run_id TEXT, updated_synced_at TEXT NOT NULL,
      PRIMARY KEY (account_id, platform_key, peer_id)
    );
    CREATE TABLE org_members (
      org_id TEXT NOT NULL, peer_id TEXT NOT NULL, role TEXT NOT NULL, added_at TEXT NOT NULL,
      PRIMARY KEY (org_id, peer_id)
    );
  `);
  db.prepare(`INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES ('self', ?, 'org-1', 'This Mac', '2026-06-01T00:00:00.000Z')`).run(selfPeerId);
  db.prepare(`INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at) VALUES (?, 'org-1', 'This Mac', '2026-07-06T00:00:00.000Z', '2026-06-01T00:00:00.000Z')`).run(selfPeerId);
  db.prepare(`INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at) VALUES ('peer-other', 'org-1', 'Other Device', '2026-07-05T00:00:00.000Z', '2026-06-02T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES ('org-1', ?, ?, '2026-06-01T00:00:00.000Z')`).run(selfPeerId, selfRole);
  db.prepare(`INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES ('org-1', 'peer-other', ?, '2026-06-01T00:00:00.000Z')`).run(otherRole);
  return db;
}

const ADMIN_DIAG_CHANNELS = [
  CHANNELS.TEAM.ADMIN_FLEET,
  CHANNELS.TEAM.DIAG_LOCAL,
  CHANNELS.TEAM.DIAG_REQUEST,
  CHANNELS.TEAM.DIAG_LIST,
  CHANNELS.TEAM.DIAG_GET,
];

test('B5 admin/diag channels: a member caller gets { error: forbidden } from every handler', async () => {
  const db = makeOrgMembersDb({ selfPeerId: 'peer-self', selfRole: 'member' });
  const controller = makeController();
  const { handlers } = registerWith(controller, () => {}, { getDbSafe: () => db, app: { getVersion: () => '5.0.0' } });

  for (const channel of ADMIN_DIAG_CHANNELS) {
    const result = await handlers.get(channel)({ senderFrame: { url: 'file:///renderer/index.html' } });
    assert.deepEqual(result, { error: 'forbidden' }, `${channel} did not forbid a member caller`);
  }
});

test('B5 team:admin:fleet returns a fleet VM for an admin caller', async () => {
  const db = makeOrgMembersDb({ selfPeerId: 'peer-self', selfRole: 'admin' });
  const controller = makeController();
  const { handlers } = registerWith(controller, () => {}, { getDbSafe: () => db, app: { getVersion: () => '5.0.0' } });

  const result = await handlers.get(CHANNELS.TEAM.ADMIN_FLEET)({ senderFrame: { url: 'file:///renderer/index.html' } });
  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.devices));
  assert.ok(result.devices.some((d) => d.peerId === 'peer-self'));
  assert.ok(result.devices.some((d) => d.peerId === 'peer-other'));
});

test('B5 team:diag:local returns this device bundle for an admin caller', async () => {
  const db = makeOrgMembersDb({ selfPeerId: 'peer-self', selfRole: 'admin' });
  db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('acct-1', 'Elias Thorne', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z')`).run();
  const controller = makeController();
  const { handlers } = registerWith(controller, () => {}, { getDbSafe: () => db, app: { getVersion: () => '5.0.0' } });

  const result = await handlers.get(CHANNELS.TEAM.DIAG_LOCAL)({ senderFrame: { url: 'file:///renderer/index.html' } });
  assert.equal(result.ok, true);
  assert.match(result.bundle.summaryText, /=== Fanmetrics diagnostics ===/);
  assert.match(result.bundle.summaryText, /app_version=5\.0\.0/);
  assert.equal(result.bundle.peerId, 'peer-self');
});

test('B5 remote diag channels honestly defer (no fabricated transport)', async () => {
  const db = makeOrgMembersDb({ selfPeerId: 'peer-self', selfRole: 'admin' });
  const controller = makeController();
  const { handlers } = registerWith(controller, () => {}, { getDbSafe: () => db });

  for (const channel of [CHANNELS.TEAM.DIAG_REQUEST, CHANNELS.TEAM.DIAG_LIST, CHANNELS.TEAM.DIAG_GET]) {
    const result = await handlers.get(channel)({ senderFrame: { url: 'file:///renderer/index.html' } });
    assert.deepEqual(result, { error: 'relay-transport-pending' });
  }
});

test('B5 admin/diag handlers validate sender before the role gate', async () => {
  let called = false;
  const controller = makeController();
  const { handlers } = registerWith(controller, () => {
    called = true;
    throw new Error('blocked sender');
  }, { getDbSafe: () => { throw new Error('must not reach the DB before validateSender'); } });

  await assert.rejects(() => handlers.get(CHANNELS.TEAM.ADMIN_FLEET)({}), /blocked sender/);
  assert.equal(called, true);
});

test('B5 single-user mode (empty org_members) reads as admin, per the single-user rule', async () => {
  // No org_members rows at all — _org-role.js's single-user rule applies.
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY CHECK (id='self'), peer_id TEXT NOT NULL, org_id TEXT NOT NULL, device_label TEXT NOT NULL DEFAULT '', paired_at TEXT NOT NULL);
    CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, device_label TEXT NOT NULL DEFAULT '', schema_version INTEGER, last_seen_at TEXT, first_seen_at TEXT NOT NULL, is_current_member INTEGER NOT NULL DEFAULT 1, revoked_at TEXT);
    CREATE TABLE org_members (org_id TEXT NOT NULL, peer_id TEXT NOT NULL, role TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (org_id, peer_id));
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES ('self', 'peer-solo', 'org-1', 'Solo Mac', '2026-06-01T00:00:00.000Z');
    INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at) VALUES ('peer-solo', 'org-1', 'Solo Mac', '2026-07-06T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
  `);
  const controller = makeController();
  const { handlers } = registerWith(controller, () => {}, { getDbSafe: () => db, app: { getVersion: () => '5.0.0' } });
  const result = await handlers.get(CHANNELS.TEAM.ADMIN_FLEET)({ senderFrame: { url: 'file:///renderer/index.html' } });
  assert.equal(result.ok, true);
});
