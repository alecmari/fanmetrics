'use strict';

// loadHealth() unit tests — real relay reachability probe (controller.js
// _probeRelay), with a mock Supabase client for the online and offline paths.
// Keeps the existing MeshHealthVM return contract (relay/peers/localErrors/
// generatedSyncedAt) — see tests/mesh-health.test.js for the read-model's own
// coverage; this file only proves the CONTROLLER wires a REAL relay value in.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createTeamController } = require('../electron/team/controller');

function makeSecretStore(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    isAvailable: () => true,
    getEntry: (ns, name) => entries.get(`${ns}:${name}`) || null,
    setEntry: async (ns, name, value) => { entries.set(`${ns}:${name}`, JSON.parse(JSON.stringify(value))); },
    deleteEntry: async (ns, name) => { entries.delete(`${ns}:${name}`); },
  };
}

function makeDeviceKeyStore() {
  const deks = new Map();
  return {
    identity: { deviceId: 'dev-owner', deviceLabel: 'Owner Mac', signPub: 'sp', sealPub: 'zp' },
    activeEpoch: 1,
    isAvailable: () => true,
    getIdentity() { return this.identity; },
    setIdentity: async function setIdentity(identity) { this.identity = { ...identity }; },
    getDek: (epoch) => deks.get(Number(epoch)) || null,
    putDek: async (epoch, dek) => { deks.set(Number(epoch), Buffer.from(dek)); },
    getActiveEpoch() { return this.activeEpoch; },
    setActiveEpoch: async function setActiveEpoch(epoch) { this.activeEpoch = Number(epoch); },
    clearAll: async function clearAll() { this.identity = null; this.activeEpoch = null; deks.clear(); },
  };
}

function makeDb({ paired = true } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mesh_org (org_id TEXT PRIMARY KEY, owner_peer_id TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY CHECK (id = 'self'), peer_id TEXT NOT NULL, org_id TEXT NOT NULL, device_label TEXT NOT NULL DEFAULT '', paired_at TEXT NOT NULL);
    CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, device_label TEXT NOT NULL DEFAULT '', last_seen_at TEXT, first_seen_at TEXT NOT NULL, is_current_member INTEGER NOT NULL DEFAULT 1, revoked_at TEXT, payload_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE sync_oplog (id INTEGER PRIMARY KEY);
  `);
  if (paired) {
    db.exec(`INSERT INTO mesh_org (org_id, owner_peer_id, epoch, created_at, updated_at) VALUES ('org-1', 'dev-owner', 1, '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z')`);
    db.exec(`INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES ('self', 'dev-owner', 'org-1', 'Owner Mac', '2026-06-01T00:00:00.000Z')`);
  }
  return db;
}

function makeCtrl({ supabase, paired = true, signedIn = true } = {}) {
  const secretStore = makeSecretStore({
    ...(paired ? { 'team:session': { authState: 'paired', orgId: 'org-1', orgPeerId: 'peer-1', orgName: 'GreenDoorArtists', uid: 'owner-uid', deviceId: 'dev-owner', pairedAt: '2026-06-01T00:00:00.000Z', relayState: 'idle' } } : {}),
    ...(signedIn ? { 'team:authSession': { access_token: 'at', refresh_token: 'rt', email: 'ava@greendoor.example', userId: 'owner-uid', signedInAt: '2026-06-01T00:00:00.000Z' } } : {}),
  });
  const store = {
    loadSettings: () => ({ teamSyncEnabled: true, teamAutoSyncEnabled: true }),
    savePartialSettings: async () => ({ success: true, revision: 1 }),
  };
  const db = makeDb({ paired });
  return createTeamController({
    secretStore,
    deps: {
      store,
      getDbSafe: () => db,
      deviceKeyStore: makeDeviceKeyStore(),
      supabase,
      now: () => Date.parse('2026-06-28T12:00:00.000Z'),
    },
  });
}

test('loadHealth: relay ONLINE — a real authenticated query succeeds → online:true with a timestamp', async () => {
  const supabase = {
    auth: { setSession: async () => ({ data: {}, error: null }) },
    from(table) {
      assert.equal(table, 'orgs', 'probes the paired org, not an arbitrary table');
      return {
        select: () => ({
          eq: () => ({
            limit: async () => ({ data: [{ id: 'org-1', key_epoch: 1 }], error: null }),
          }),
        }),
      };
    },
  };
  const controller = makeCtrl({ supabase });
  const vm = await controller.loadHealth();
  assert.equal(vm.relay.online, true);
  assert.equal(vm.relay.configured, true);
  assert.ok(vm.relay.lastReachableSyncedAt, 'reachable timestamp set');
  assert.deepEqual(vm.peers, []);
  assert.deepEqual(vm.localErrors, []);
});

test('loadHealth: relay OFFLINE — the query errors → online:false, configured:true, no throw', async () => {
  const supabase = {
    auth: { setSession: async () => ({ data: {}, error: null }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: async () => ({ data: null, error: { message: 'fetch failed' } }),
        }),
      }),
    }),
  };
  const controller = makeCtrl({ supabase });
  const vm = await controller.loadHealth();
  assert.equal(vm.relay.online, false);
  assert.equal(vm.relay.configured, true);
  assert.equal(vm.relay.lastReachableSyncedAt, null);
});

test('loadHealth: relay OFFLINE — the query throws (network error) → online:false, configured:true, no throw', async () => {
  const supabase = {
    auth: { setSession: async () => ({ data: {}, error: null }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: async () => { throw new Error('ECONNREFUSED'); },
        }),
      }),
    }),
  };
  const controller = makeCtrl({ supabase });
  const vm = await controller.loadHealth();
  assert.equal(vm.relay.online, false);
  assert.equal(vm.relay.configured, true);
  assert.equal(vm.relay.lastReachableSyncedAt, null);
});

test('loadHealth: not paired → relay defaults to offline without calling the relay at all', async () => {
  let called = false;
  const supabase = {
    auth: { setSession: async () => ({ data: {}, error: null }) },
    from: () => { called = true; return { select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) }; },
  };
  const controller = makeCtrl({ supabase, paired: false });
  const vm = await controller.loadHealth();
  assert.equal(vm.relay.online, false);
  assert.equal(called, false, 'never queries the relay when not paired');
});

test('loadHealth: signed out → relay defaults to offline without calling the relay', async () => {
  let called = false;
  const supabase = {
    auth: { setSession: async () => ({ data: {}, error: null }) },
    from: () => { called = true; return { select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) }; },
  };
  const controller = makeCtrl({ supabase, signedIn: false });
  const vm = await controller.loadHealth();
  assert.equal(vm.relay.online, false);
  assert.equal(called, false, 'never queries the relay when signed out');
});

test('loadHealth: no supabase client configured at all → offline, never throws', async () => {
  const controller = makeCtrl({ supabase: null });
  const vm = await controller.loadHealth();
  assert.equal(vm.relay.online, false);
  assert.deepEqual(vm.peers, []);
});
