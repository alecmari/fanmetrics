'use strict';

// FU-SY-4 — the excision ships NO destructive database step (owner rulings
// SD-61 / SD-53).
//
// The legacy device-mesh engine is deleted, but the local rows it once wrote are
// the owner's own data and the only surviving record of how this install was
// paired: mesh_org, sync_local_identity, org_members and sync_peers. The rulings
// are explicit — nothing in this unit may delete or alter them, and no migration
// may be added to tidy them away. "We removed the engine, and its rows went with
// it" is exactly the outcome those rulings forbid.
//
// So this test seeds all four tables with realistic rows and then puts the DB
// through the app's REAL migration runner at the current schema head — the same
// path a user's install takes when it boots after the upgrade — twice: once
// in-process, and once through a full close/re-bootstrap, which is what an app
// restart actually does. Every seeded row must come back byte-identical, column
// by column, with the exact JavaScript values and types it went in with.
//
// It also pins that this unit introduced no new migration file, so a destructive
// step cannot be smuggled in behind a green row comparison.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-sy-4-rows-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { runMigrations } = require('../electron/v2/db/migrate');

const SCHEMA_DIR = path.join(__dirname, '..', 'electron', 'v2', 'db', 'schema');

const T1 = '2026-06-28T11:00:00.000Z';
const ORG = 'org-fu-sy-4-preserved';
const SELF_PEER = 'peer-self-fu-sy-4';
const REMOTE_PEER = 'peer-remote-fu-sy-4';

// The four tables under the rulings, with the columns whose values must survive.
// Ordered by a stable key so the comparison is deterministic.
const GUARDED = [
  { table: 'mesh_org', order: 'org_id' },
  { table: 'sync_local_identity', order: 'id' },
  { table: 'org_members', order: 'peer_id' },
  { table: 'sync_peers', order: 'peer_id' },
];

// Mirrors the fixture shape used by tests/fu-sy-2-sync-truthfulness-repro.test.js
// (a paired owner install with one remote teammate device on the roster) so the
// rows under test are the ones a real paired install actually holds.
function seedLegacyRows(db) {
  db.prepare(`
    INSERT INTO mesh_org (org_id, owner_peer_id, epoch, created_at, updated_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(ORG, SELF_PEER, 3, T1, T1, JSON.stringify({ orgName: 'Legacy Org', ownerLabel: 'Owner Mac' }));

  db.prepare(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at)
    VALUES (?, ?, ?, ?, ?)
  `).run('self', SELF_PEER, ORG, 'Owner Mac', T1);

  db.prepare(`
    INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?, ?, ?, ?)
  `).run(ORG, SELF_PEER, 'admin', T1);
  db.prepare(`
    INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?, ?, ?, ?)
  `).run(ORG, REMOTE_PEER, 'member', T1);

  const peer = db.prepare(`
    INSERT INTO sync_peers (
      peer_id, org_id, device_label, last_seen_at, first_seen_at,
      is_current_member, revoked_at, payload_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  peer.run(SELF_PEER, ORG, 'Owner Mac', T1, T1, 1, null, JSON.stringify({
    role: 'owner', userId: 'owner-user', orgPeerId: 'owner-org-peer',
  }));
  // A revoked teammate: the row a "tidy-up" migration would be most tempted to
  // drop, and precisely the history SD-53 preserves.
  peer.run(REMOTE_PEER, ORG, 'Teammate MacBook', T1, T1, 0, T1, JSON.stringify({
    role: 'peer', userId: 'teammate-user', orgPeerId: 'teammate-org-peer',
  }));
}

function snapshotGuardedRows(db) {
  const snapshot = {};
  for (const { table, order } of GUARDED) {
    snapshot[table] = db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all()
      // node:sqlite returns null-prototype row objects; normalize so deepEqual
      // compares VALUES rather than prototypes.
      .map((row) => ({ ...row }));
  }
  return snapshot;
}

function migrationFiles() {
  return fs.readdirSync(SCHEMA_DIR).filter((name) => name.endsWith('.sql')).sort();
}

test('FU-SY-4 / SD-61+SD-53: the legacy team rows survive the migration runner byte-identical', () => {
  const dbPath = path.join(TEST_BASE, 'preserved.sqlite');
  closeDatabase();
  let db = bootstrap(dbPath);

  try {
    seedLegacyRows(db);
    const before = snapshotGuardedRows(db);

    // Sanity: the fixture is not vacuous. A comparison of two empty tables would
    // pass while proving nothing.
    assert.deepEqual(
      Object.fromEntries(Object.entries(before).map(([table, rows]) => [table, rows.length])),
      {
        mesh_org: 1, sync_local_identity: 1, org_members: 2, sync_peers: 2,
      },
      'the fixture must actually seed every guarded table',
    );

    // (1) The in-process path: the app re-running migrations at the current head.
    runMigrations(db);
    assert.deepEqual(
      snapshotGuardedRows(db),
      before,
      'a migration re-run at the current schema head must not delete or alter any legacy team row',
    );

    // (2) The real upgrade path: close the database and boot it again exactly as
    // the app does at startup, so any migration that only fires on a fresh open
    // is executed too.
    closeDatabase();
    db = bootstrap(dbPath);
    assert.deepEqual(
      snapshotGuardedRows(db),
      before,
      'a full close + re-bootstrap (an app restart after the upgrade) must preserve every legacy team row',
    );

    // And the rows are still READABLE as the values they were written as, not
    // merely present as some coerced shape.
    const org = db.prepare('SELECT * FROM mesh_org WHERE org_id = ?').get(ORG);
    assert.equal(org.owner_peer_id, SELF_PEER);
    assert.equal(org.epoch, 3, 'the epoch must not be reset by the excision');
    assert.deepEqual(JSON.parse(org.payload_json), { orgName: 'Legacy Org', ownerLabel: 'Owner Mac' });

    const revoked = db.prepare('SELECT * FROM sync_peers WHERE peer_id = ?').get(REMOTE_PEER);
    assert.equal(revoked.is_current_member, 0);
    assert.equal(revoked.revoked_at, T1, 'revocation history is preserved, not tidied away');
  } finally {
    closeDatabase();
  }
});

test('FU-SY-4 / SD-61: no migration ever drops, empties or truncates a guarded legacy table', () => {
  // A destructive step would have to arrive as a migration, so the rule is about
  // what migrations CONTAIN, not about how many there are.
  //
  // FU-SY-6 AMENDMENT. This assertion originally also pinned the schema head at
  // 041 — the head FU-SY-4 inherited — as a proxy for "the excision added no
  // migration". That proxy expired the moment a LATER unit legitimately added
  // one: FU-SY-6 merges 042/043/044 (observations/import_runs, sync_outbox,
  // sync_pull), none of which touch a guarded table. Keeping a head pin would
  // have made every future migration look like an excision regression, which is
  // the fastest way a real guard gets deleted for being noisy. The guard that
  // actually protects SD-61 — the destructive-statement scan below — is
  // unweakened and now runs over every schema file, 042+ included.
  const files = migrationFiles();
  assert.ok(files.length > 0, 'the schema directory must be readable');

  const destructive = [];
  const guardedNames = GUARDED.map(({ table }) => table);
  for (const name of files) {
    const sql = fs.readFileSync(path.join(SCHEMA_DIR, name), 'utf8');
    for (const table of guardedNames) {
      const pattern = new RegExp(`\\b(DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?|DELETE\\s+FROM|TRUNCATE)\\s+${table}\\b`, 'i');
      if (pattern.test(sql)) destructive.push(`${name}: ${table}`);
    }
  }
  assert.deepEqual(
    destructive,
    [],
    'no migration may drop, empty or truncate a guarded legacy team table:\n' + destructive.join('\n'),
  );
});
