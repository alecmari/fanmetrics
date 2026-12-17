'use strict';

// B12 (DEEP-030): syncNow() coalescing.
//
// A manual "Sync now" click and the ambient scheduled tick can both call
// syncNow() at nearly the same instant, racing two independent push/pull
// cycles onto the same relay/oplog. The controller now holds an in-flight
// promise (s3-iso's design, mirrored from connectors/token-cache.js
// getOrMint): a second concurrent syncNow() call joins the FIRST call's
// promise instead of starting its own cycle.
//
// Contract under test:
//   - two concurrent calls -> the underlying cycle runs exactly ONCE, and
//     BOTH callers resolve to the exact same result object.
//   - sequential calls (awaited one after another) each run their own cycle.
//   - a rejected in-flight cycle clears the in-flight slot so the NEXT call
//     (after settling) starts a fresh cycle rather than replaying the failure.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const { createTeamController } = require('../electron/team/controller');
// FU-SY-4: the retired snapshot engine is deleted; the controller takes its
// transport as an injected seam no production path can supply. These hermetic
// controllers inject the test stand-in so the surviving orchestration stays
// exercised. Assertions are unchanged.
const { createLegacySyncTransport } = require('./helpers/legacy-sync-transport');
const legacySyncTransport = createLegacySyncTransport();


const T1 = '2026-06-28T11:00:00.000Z';

function seedDb(orgId, peerId, label) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (name TEXT PRIMARY KEY);
    INSERT INTO schema_migrations (name) VALUES ('034_mesh_freshness.sql');
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE mesh_org (org_id TEXT PRIMARY KEY, owner_peer_id TEXT, epoch INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT, org_id TEXT, device_label TEXT, paired_at TEXT);
    CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, org_id TEXT, device_label TEXT, last_seen_at TEXT, first_seen_at TEXT, is_current_member INTEGER, revoked_at TEXT, payload_json TEXT);
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL, base_platform TEXT NOT NULL,
      external_post_id TEXT NOT NULL, canonical_key TEXT NOT NULL, caption TEXT, indexed_at TEXT NOT NULL, deleted_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}', origin_peer_id TEXT, sync_updated_at TEXT, sync_synced_at TEXT,
      UNIQUE(account_id, platform_key, external_post_id), UNIQUE(canonical_key)
    );
  `);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)').run('acct-1', 'Artist');
  db.prepare('INSERT INTO mesh_org (org_id, owner_peer_id, epoch, created_at, updated_at, payload_json) VALUES (?, ?, 1, ?, ?, ?)')
    .run(orgId, peerId, T1, T1, JSON.stringify({ orgName: 'GreenDoorArtists' }));
  db.prepare('INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES (?, ?, ?, ?, ?)')
    .run('self', peerId, orgId, label, T1);
  db.prepare('INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at) VALUES (?, ?, ?, ?, ?, 1, NULL)')
    .run(peerId, orgId, label, T1, T1);
  return db;
}

// A relay mock whose publishDelta() call count is observable and whose
// resolution can be held open (deferred) to force real overlap between two
// concurrent syncNow() calls.
function createControllableRelay() {
  let publishCalls = 0;
  let deferred = null; // { promise, resolve }
  return {
    relay: {
      async publishDelta({ rowCount = 0 }) {
        publishCalls += 1;
        if (deferred) await deferred.promise;
        return { deltaId: `d-${publishCalls}`, storagePath: `p-${publishCalls}` };
      },
      async listPendingDeltas() { return []; },
      async downloadDelta() { return null; },
      async ackDelta() {},
    },
    get publishCalls() { return publishCalls; },
    hold() {
      let resolve;
      const promise = new Promise((res) => { resolve = res; });
      deferred = { promise, resolve };
      return () => { deferred = null; resolve(); };
    },
  };
}

function makeController({ orgId, peerId, label, dek, relay, db }) {
  const settings = { teamSyncEnabled: true };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ({ deviceId: peerId, deviceLabel: label, signPub: 'sp-' + peerId, sealPub: 'kp-' + peerId }),
    getActiveEpoch: () => 1,
    getDek: () => dek,
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry: (ns, k) => (ns === 'team' && k === 'session' ? { orgId, authState: 'local-paired' } : null),
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const store = { loadSettings: () => settings, savePartialSettings: async (p) => { Object.assign(settings, p); } };
  return createTeamController({ secretStore, deps: { store, getDbSafe: () => db, deviceKeyStore, relay, legacySyncTransport, now: () => Date.parse(T1) } });
}

test('B12: two concurrent syncNow() calls coalesce onto ONE in-flight cycle and share the result', async () => {
  const orgId = 'org-coalesce-1';
  const dek = crypto.randomBytes(32);
  const mock = createControllableRelay();
  const db = seedDb(orgId, 'peer-A', 'Mac A');
  try {
    const ctrl = makeController({ orgId, peerId: 'peer-A', label: 'Mac A', dek, relay: mock.relay, db });

    const release = mock.hold(); // publishDelta will hang until we release it
    const p1 = ctrl.syncNow();
    const p2 = ctrl.syncNow(); // fires WHILE p1 is still mid-flight

    // Give the relay call a chance to actually start before releasing it.
    await Promise.resolve();
    await Promise.resolve();
    release();

    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(mock.publishCalls, 1, 'only ONE push/pull cycle should have run for two concurrent calls');
    assert.strictEqual(r1, r2, 'both callers must receive the exact same result object (shared promise)');
    assert.ok(r1 && r1.pushed, 'the shared result carries the real sync outcome');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('B12: sequential (non-overlapping) syncNow() calls each run their own cycle', async () => {
  const orgId = 'org-coalesce-2';
  const dek = crypto.randomBytes(32);
  const mock = createControllableRelay();
  const db = seedDb(orgId, 'peer-A', 'Mac A');
  try {
    const ctrl = makeController({ orgId, peerId: 'peer-A', label: 'Mac A', dek, relay: mock.relay, db });

    await ctrl.syncNow();
    await ctrl.syncNow();

    assert.equal(mock.publishCalls, 2, 'two awaited, non-overlapping calls must each trigger their own cycle');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('B12: a rejected in-flight cycle clears the slot — the next call after settling starts fresh', async () => {
  const orgId = 'org-coalesce-3';
  const dek = crypto.randomBytes(32);
  const db = seedDb(orgId, 'peer-A', 'Mac A');
  let attempt = 0;
  const relay = {
    async publishDelta() {
      attempt += 1;
      if (attempt === 1) throw new Error('transient relay failure');
      return { deltaId: 'd-2', storagePath: 'p-2' };
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeController({ orgId, peerId: 'peer-A', label: 'Mac A', dek, relay, db });

    await assert.rejects(() => ctrl.syncNow(), /transient relay failure/);
    // The in-flight slot must be clear now — a fresh call should run its own
    // (successful) cycle rather than replaying the failed promise.
    const r2 = await ctrl.syncNow();
    assert.equal(attempt, 2, 'the second call after settling must trigger a NEW attempt');
    assert.ok(r2 && r2.pushed, 'the fresh cycle succeeds independently of the earlier failure');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('B12: two concurrent calls where the shared cycle rejects — BOTH callers see the same rejection', async () => {
  const orgId = 'org-coalesce-4';
  const dek = crypto.randomBytes(32);
  const db = seedDb(orgId, 'peer-A', 'Mac A');
  let publishCalls = 0;
  let deferred = null;
  const relay = {
    async publishDelta() {
      publishCalls += 1;
      if (deferred) await deferred.promise;
      throw new Error('shared failure');
    },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeController({ orgId, peerId: 'peer-A', label: 'Mac A', dek, relay, db });

    let resolveHold;
    deferred = { promise: new Promise((res) => { resolveHold = res; }) };

    const p1 = ctrl.syncNow().catch((e) => e);
    const p2 = ctrl.syncNow().catch((e) => e);

    await Promise.resolve();
    await Promise.resolve();
    resolveHold();

    const [e1, e2] = await Promise.all([p1, p2]);
    assert.equal(publishCalls, 1, 'only one cycle attempted for two concurrent callers');
    assert.strictEqual(e1, e2, 'both callers observe the identical rejection reason');
    assert.match(e1.message, /shared failure/);
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});
