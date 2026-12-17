'use strict';

// B5 — admin fleet composition (electron/v2/read-models/fleet-health-read-model.js).
//
// Hermetic: a :memory: DB via the connection.js singleton with a hand-rolled
// mirror of sync_peers/sync_local_identity/connection_freshency — same
// approach as tests/mesh-health.test.js and tests/mesh-freshness.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');

const { initDatabase, getDb, closeDatabase } = require('../electron/v2/db/connection');
const { loadFleetHealth, EMPTY_FLEET } = require('../electron/v2/read-models/fleet-health-read-model');

function freshDb() {
  closeDatabase();
  initDatabase(':memory:');
  const db = getDb();
  db.exec(`
    CREATE TABLE sync_local_identity (
      id           TEXT PRIMARY KEY CHECK (id = 'self'),
      peer_id      TEXT NOT NULL,
      org_id       TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '',
      paired_at    TEXT NOT NULL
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
    CREATE TABLE connection_freshness (
      account_id              TEXT NOT NULL,
      platform_key            TEXT NOT NULL,
      peer_id                 TEXT NOT NULL,
      persona_id              TEXT,
      base_platform           TEXT NOT NULL,
      last_captured_synced_at TEXT NOT NULL,
      source_tier             TEXT NOT NULL,
      source_origin           TEXT NOT NULL,
      capture_outcome         TEXT NOT NULL DEFAULT 'ok',
      row_count               INTEGER NOT NULL DEFAULT 0,
      last_run_id             TEXT,
      updated_synced_at       TEXT NOT NULL,
      PRIMARY KEY (account_id, platform_key, peer_id)
    );
  `);
  return db;
}

test('loadFleetHealth returns EMPTY_FLEET-shaped result with no DB / no peers', () => {
  closeDatabase();
  const result = loadFleetHealth({ db: null });
  assert.deepEqual(result, { devices: [] });
  assert.deepEqual(EMPTY_FLEET, { devices: [] });
});

test('loadFleetHealth composes sync_peers x connection_freshness x meshHealth into per-device rows', () => {
  const db = freshDb();
  db.exec(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', 'peer-self', 'org-1', 'This Mac', '2026-06-01T00:00:00.000Z');

    INSERT INTO sync_peers (peer_id, org_id, device_label, schema_version, last_seen_at, first_seen_at, is_current_member, revoked_at)
    VALUES
      ('peer-self', 'org-1', 'This Mac', 40, '2026-07-06T12:00:00.000Z', '2026-06-01T00:00:00.000Z', 1, NULL),
      ('peer-b',    'org-1', 'Studio iMac', 40, '2026-07-05T09:00:00.000Z', '2026-06-02T00:00:00.000Z', 1, NULL),
      ('peer-revoked', 'org-1', 'Old Laptop', 38, '2026-05-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z', 0, '2026-05-15T00:00:00.000Z');

    INSERT INTO connection_freshness (account_id, platform_key, peer_id, base_platform, last_captured_synced_at, source_tier, source_origin, updated_synced_at)
    VALUES
      ('acct-1', 'instagram', 'peer-b', 'instagram', '2026-07-05T09:00:00.000Z', 'social', 'scrape', '2026-07-05T09:00:00.000Z'),
      ('acct-2', 'instagram', 'peer-b', 'instagram', '2026-07-05T09:05:00.000Z', 'social', 'scrape', '2026-07-05T09:05:00.000Z'),
      ('acct-1', 'spotify',   'peer-b', 'spotify',   '2026-07-05T09:10:00.000Z', 'streaming', 'scrape', '2026-07-05T09:10:00.000Z');
  `);

  const meshHealth = {
    relay: { online: true },
    peers: [
      { peerId: 'peer-b', status: 'ok' },
    ],
    localErrors: [],
  };

  const { devices } = loadFleetHealth({ db, meshHealth });
  assert.equal(devices.length, 3);

  const self = devices.find((d) => d.peerId === 'peer-self');
  assert.ok(self, 'self peer present');
  assert.equal(self.isSelf, true);
  assert.equal(self.status, 'ok');
  assert.equal(self.revoked, false);

  const peerB = devices.find((d) => d.peerId === 'peer-b');
  assert.equal(peerB.isSelf, false);
  assert.equal(peerB.status, 'ok');
  assert.equal(peerB.schemaVersion, 40);
  assert.deepEqual(peerB.platformCoverage, { instagram: 2, spotify: 1 });

  const revoked = devices.find((d) => d.peerId === 'peer-revoked');
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.status, 'revoked');

  // Self sorts first regardless of last_seen_at ordering.
  assert.equal(devices[0].peerId, 'peer-self');
});

test('loadFleetHealth marks a peer with no meshHealth entry as silent (never overstates liveness)', () => {
  const db = freshDb();
  db.exec(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES ('self', 'peer-self', 'org-1', 'This Mac', '2026-06-01T00:00:00.000Z');
    INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at)
    VALUES ('peer-unseen', 'org-1', 'Ghost Device', NULL, '2026-06-02T00:00:00.000Z', 1, NULL);
  `);
  const { devices } = loadFleetHealth({ db, meshHealth: { peers: [] } });
  const unseen = devices.find((d) => d.peerId === 'peer-unseen');
  assert.equal(unseen.status, 'silent');
  assert.deepEqual(unseen.platformCoverage, {});
});
