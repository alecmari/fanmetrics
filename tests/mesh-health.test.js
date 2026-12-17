'use strict';

// Phase 7 §11 — Relay health & per-peer sync-error lane.
//
// Hermetic: a :memory: DB on the connection.js singleton with a hand-rolled
// mirror of the tables loadMeshHealth() touches (health_events, sync_peers,
// sync_local_identity), driving the REAL getDbSafe / loadRecentHealthEvents
// paths — same approach as tests/mesh-freshness.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');

const { initDatabase, getDb, closeDatabase } = require('../electron/v2/db/connection');
const { loadMeshHealth, isMeshHealthRow } = require('../electron/v2/read-models/mesh-health-read-model');

const NOW = '2026-06-28T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (d) => new Date(NOW_MS - d * DAY_MS).toISOString();

function freshDb() {
  closeDatabase();
  initDatabase(':memory:');
  const db = getDb();
  db.exec(`
    CREATE TABLE health_events (
      id              TEXT PRIMARY KEY,
      occurred_at     TEXT NOT NULL,
      source          TEXT,
      error_code      TEXT,
      account_id      TEXT,
      platform_key    TEXT,
      message         TEXT,
      detail_json     TEXT,
      acknowledged_at TEXT
    );
    CREATE TABLE sync_peers (
      peer_id           TEXT PRIMARY KEY,
      org_id            TEXT NOT NULL,
      device_label      TEXT NOT NULL DEFAULT '',
      schema_version    INTEGER,
      last_seen_at      TEXT,
      first_seen_at     TEXT NOT NULL,
      is_current_member INTEGER NOT NULL DEFAULT 1,
      revoked_at        TEXT
    );
    CREATE TABLE sync_local_identity (
      id           TEXT PRIMARY KEY CHECK (id = 'self'),
      peer_id      TEXT NOT NULL,
      org_id       TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      paired_at    TEXT NOT NULL
    );
  `);
  return db;
}

let _evt = 0;
function addEvent(db, { source, errorCode, message = 'm', occurredAt = NOW, acknowledgedAt = null }) {
  db.prepare(`
    INSERT INTO health_events (id, occurred_at, source, error_code, message, detail_json, acknowledged_at)
    VALUES (?, ?, ?, ?, ?, '{}', ?)
  `).run(`evt-${++_evt}`, occurredAt, source, errorCode, message, acknowledgedAt);
}
function addPeer(db, peerId, label, { revokedAt = null, isCurrentMember = 1 } = {}) {
  db.prepare(`
    INSERT INTO sync_peers (peer_id, org_id, device_label, first_seen_at, is_current_member, revoked_at)
    VALUES (?, 'org-1', ?, ?, ?, ?)
  `).run(peerId, label, NOW, isCurrentMember, revokedAt);
}
function setSelf(db, peerId) {
  db.prepare(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', ?, 'org-1', ?)
  `).run(peerId, NOW);
}
const peerById = (vm, id) => vm.peers.find((p) => p.peerId === id);

test('isMeshHealthRow matches mesh sources and E_MESH_* codes, rejects others', () => {
  assert.equal(isMeshHealthRow({ source: 'mesh-relay', errorCode: 'E_MESH_RELAY_UNREACHABLE' }), true);
  assert.equal(isMeshHealthRow({ source: 'mesh', errorCode: 'E_MESH_ORPHAN_CHILD' }), true);
  assert.equal(isMeshHealthRow({ source: 'scraper', errorCode: 'E_MESH_DECRYPT_FAIL' }), true); // code wins
  assert.equal(isMeshHealthRow({ source: 'scraper', errorCode: 'E_SCRAPE_TIMEOUT' }), false);
  assert.equal(isMeshHealthRow(null), false);
});

test('localErrors surfaces only mesh rows, newest-first, unacked only', () => {
  const db = freshDb();
  addEvent(db, { source: 'mesh-relay', errorCode: 'E_MESH_RELAY_UNREACHABLE', occurredAt: daysAgo(2) });
  addEvent(db, { source: 'mesh-merge', errorCode: 'E_MESH_DECRYPT_FAIL', occurredAt: daysAgo(1) });
  addEvent(db, { source: 'scraper', errorCode: 'E_SCRAPE_TIMEOUT', occurredAt: daysAgo(0.5) }); // not mesh
  addEvent(db, { source: 'mesh-clock', errorCode: 'E_MESH_CLOCK_DEGRADED', occurredAt: daysAgo(3), acknowledgedAt: NOW }); // acked

  const vm = loadMeshHealth({ nowSyncedIso: NOW });
  const codes = vm.localErrors.map((e) => e.errorCode);
  assert.deepEqual(codes, ['E_MESH_DECRYPT_FAIL', 'E_MESH_RELAY_UNREACHABLE']); // newest-first, mesh-only, unacked-only
});

test('peers roster excludes self and maps status ok/silent/degraded/revoked', () => {
  const db = freshDb();
  setSelf(db, 'peer-self');
  addPeer(db, 'peer-self', 'Me — MacBook');     // excluded (self)
  addPeer(db, 'peer-ok', 'Alec — Air');
  addPeer(db, 'peer-silent', 'Zoe — iMac');
  addPeer(db, 'peer-degraded', 'Al — Mini');
  addPeer(db, 'peer-rev', 'Old — Laptop', { revokedAt: daysAgo(10) });

  const vm = loadMeshHealth({
    nowSyncedIso: NOW,
    silentDays: 3,
    peerLiveness: [
      { peerId: 'peer-ok', online: true, lastPushSyncedAt: daysAgo(1), appVersion: '3.6.1' },
      { peerId: 'peer-silent', online: false, lastPushSyncedAt: daysAgo(9) },
      { peerId: 'peer-degraded', online: true, lastPushSyncedAt: daysAgo(1),
        lastError: { errorCode: 'E_MESH_DECRYPT_FAIL', at: daysAgo(1), message: 'bad blob' } },
    ],
  });

  assert.equal(peerById(vm, 'peer-self'), undefined, 'self excluded from cross-peer lane');
  assert.equal(peerById(vm, 'peer-ok').status, 'ok');
  assert.equal(peerById(vm, 'peer-ok').appVersion, '3.6.1');
  assert.equal(peerById(vm, 'peer-ok').online, true);
  assert.equal(peerById(vm, 'peer-silent').status, 'silent'); // last push 9d > 3d
  assert.equal(peerById(vm, 'peer-degraded').status, 'degraded'); // carries lastError
  assert.equal(peerById(vm, 'peer-rev').status, 'revoked');
  assert.equal(peerById(vm, 'peer-rev').peerLabel, 'Old — Laptop');
});

test('a peer with no liveness watermark is silent (never pushed)', () => {
  const db = freshDb();
  addPeer(db, 'peer-x', 'New — Box');
  const vm = loadMeshHealth({ nowSyncedIso: NOW, peerLiveness: [] });
  assert.equal(peerById(vm, 'peer-x').status, 'silent');
  assert.equal(peerById(vm, 'peer-x').lastPushSyncedAt, null);
});

test('revoked wins over a fresh push (ex-teammate is never ok)', () => {
  const db = freshDb();
  addPeer(db, 'peer-rev', 'Gone', { revokedAt: daysAgo(1) });
  const vm = loadMeshHealth({
    nowSyncedIso: NOW,
    peerLiveness: [{ peerId: 'peer-rev', online: true, lastPushSyncedAt: daysAgo(0.1) }],
  });
  assert.equal(peerById(vm, 'peer-rev').status, 'revoked');
});

test('relay defaults to offline/unknown with null budget; injected status passes through', () => {
  freshDb();
  const def = loadMeshHealth({ nowSyncedIso: NOW });
  assert.deepEqual(def.relay, { online: false, lastReachableSyncedAt: null, pausedSuspected: false, budget: null });

  const injected = loadMeshHealth({
    nowSyncedIso: NOW,
    relay: { online: true, lastReachableSyncedAt: daysAgo(0.01), budget: { egressPct: 12, storagePct: 4 } },
  });
  assert.equal(injected.relay.online, true);
  assert.deepEqual(injected.relay.budget, { egressPct: 12, storagePct: 4 });
  assert.equal(injected.relay.pausedSuspected, false); // default filled in
});

test('honest empty: no peers, no errors → empty arrays, generatedSyncedAt set', () => {
  freshDb();
  const vm = loadMeshHealth({ nowSyncedIso: NOW });
  assert.deepEqual(vm.peers, []);
  assert.deepEqual(vm.localErrors, []);
  assert.equal(vm.generatedSyncedAt, NOW);
});
