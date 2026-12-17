'use strict';

// Tests for S8 D1 (docs/v5-redesign/S8-ADMIN-DECISIONS.md):
//   loadWorkspace() gains machine-readable `role: resolveLocalRole(db)` on
//   ALL return branches (no-db, no-accounts, with-accounts).
//
// This is the ADVISORY UI-gating signal only (per _org-role.js's header) —
// the enforcement boundary stays server-side at _requireAdminOrForbidden in
// electron/team/ipc-handlers.js. These tests just prove the field is present,
// correctly wired to the shipped resolver, and correct under both the
// single-user rule and an explicit member/admin org_members row.
//
// Runs with node:test — no jest/mocha/vitest.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron + electron-log before any DB imports (standard harness).
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-role-d1-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
const { resolveLocalRole } = require('../electron/v2/read-models/_org-role');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `workspace-role-${_counter}.sqlite`);
  bootstrap(dbPath);
  return getDb();
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = new Date().toISOString();
const SETTINGS = { user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false, workspaceName: null, workspaceTimezone: null };

function seedOrganization(db, id, name, slug) {
  db.prepare(
    'INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, slug || null, NOW, NOW);
}

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedIdentity(db, peerId, orgId) {
  db.prepare(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, schema_version, paired_at)
    VALUES ('self', ?, ?, 'This Mac', 1, ?)
  `).run(peerId, orgId, NOW);
}

function seedMember(db, orgId, peerId, role) {
  db.prepare(`
    INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(org_id, peer_id) DO UPDATE SET role = excluded.role
  `).run(orgId, peerId, role, NOW);
}

// ===========================================================================
// role present on every return branch, single-user (empty org_members) rule
// ===========================================================================

test('D1: no-DB branch — role present and reads admin (resolveLocalRole(null) defensive rule)', () => {
  closeDatabase();
  const result = loadWorkspace({ settings: SETTINGS });
  assert.ok('role' in result, 'role key must be present on the no-db branch');
  assert.equal(result.role, 'admin');
  assert.deepEqual(result.artists, []);
});

test('D1: no-accounts branch — role present, single-user rule reads admin', () => {
  const db = freshDb();
  seedOrganization(db, 'org-empty', 'Empty Org', 'empty-org');
  // No sync_local_identity, no org_members rows — pre-mesh single-user mode.
  const result = loadWorkspace({ settings: SETTINGS });
  assert.deepEqual(result.artists, []);
  assert.ok('role' in result, 'role key must be present on the no-accounts branch');
  assert.equal(result.role, 'admin');
});

test('D1: with-accounts branch — role present, single-user rule reads admin', () => {
  const db = freshDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000001';
  seedAccount(db, A1, 'Solo Artist');
  const result = loadWorkspace({ settings: SETTINGS });
  assert.strictEqual(result.artists.length, 1);
  assert.ok('role' in result, 'role key must be present on the with-accounts branch');
  assert.equal(result.role, 'admin');
});

// ===========================================================================
// FU-SY-4 REPLACEMENT COVERAGE for the deleted 'D1 role-seeding race' test.
//
// That test (tests/team-ipc-wiring.test.js) drove the create-org pairing
// ceremony and asserted the owner's org_members ADMIN ROW had landed by the time
// confirmSas() resolved, so a renderer's refreshWorkspace() could never observe
// a roleless window. FU-SY-4 deleted the ceremony and the local writer that
// seeded that row (_insertOrgRows), so the row no longer exists to assert about.
//
// The GUARANTEE it defended — the owner never reads as anything but admin —
// survives through the other mechanism, and this pins it directly: a device that
// HAS a local identity (the post-pairing shape) but an EMPTY org_members table
// still resolves 'admin' via the single-user rule, on the resolver and on the
// loadWorkspace() branch the renderer actually reads. Without this, the deleted
// test's guarantee would have no executable owner.
// ===========================================================================

test('D1 / FU-SY-4: a device with a local identity and an EMPTY org_members reads admin (single-user rule)', () => {
  const db = freshDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-00000000000d';
  seedOrganization(db, 'org-solo', 'Solo Org', 'solo-org');
  seedAccount(db, A1, 'Solo Artist');
  // The post-excision shape: this device knows who it is, and NOTHING writes
  // org_members any more (the pairing-era writers went with the ceremony).
  seedIdentity(db, 'peer-owner-self', 'org-solo');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM org_members').get().n,
    0,
    'no surviving code path may seed org_members — that is the premise under test',
  );

  assert.equal(
    resolveLocalRole(db),
    'admin',
    'the owner must never be locked out of their own install by the excision',
  );
  const result = loadWorkspace({ settings: SETTINGS });
  assert.equal(result.role, 'admin', 'the branch the renderer reads must agree with the resolver');
});

// ===========================================================================
// role reflects a real org_members row once the mesh has members (not just
// the single-user fallback) — proves the wiring calls the real resolver,
// not a hardcoded literal.
// ===========================================================================

test('D1: with-accounts branch — self recorded as admin in a non-empty org_members table', () => {
  const db = freshDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000002';
  seedAccount(db, A1, 'Roster Artist');
  seedIdentity(db, 'peer-owner', 'org-1');
  seedMember(db, 'org-1', 'peer-owner', 'admin');
  seedMember(db, 'org-1', 'peer-teammate', 'member');

  const result = loadWorkspace({ settings: SETTINGS });
  assert.equal(result.role, 'admin');
  assert.equal(result.role, resolveLocalRole(db), 'loadWorkspace role must agree with the shared resolver');
});

test('D1: with-accounts branch — self recorded as member in a non-empty org_members table', () => {
  const db = freshDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000003';
  seedAccount(db, A1, 'Roster Artist');
  seedIdentity(db, 'peer-teammate', 'org-2');
  seedMember(db, 'org-2', 'peer-admin-other', 'admin');
  seedMember(db, 'org-2', 'peer-teammate', 'member');

  const result = loadWorkspace({ settings: SETTINGS });
  assert.equal(result.role, 'member');
  assert.equal(result.role, resolveLocalRole(db));
});

test('D1: no-accounts branch — self recorded as member also surfaces role correctly (org has zero artists but a real role)', () => {
  const db = freshDb();
  seedOrganization(db, 'org-3', 'No Artists Org', 'no-artists-org');
  seedIdentity(db, 'peer-teammate2', 'org-3');
  seedMember(db, 'org-3', 'peer-owner2', 'admin');
  seedMember(db, 'org-3', 'peer-teammate2', 'member');

  const result = loadWorkspace({ settings: SETTINGS });
  assert.deepEqual(result.artists, []);
  assert.equal(result.role, 'member');
});

// ===========================================================================
// role is machine-readable ('admin'|'member'), never the display-only
// s.user.role string ('Admin'/'Org Admin') D1 explicitly distinguishes from.
// ===========================================================================

test('D1: role is the machine-readable local-role token, distinct from the display-only user.role string', () => {
  const db = freshDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000004';
  seedAccount(db, A1, 'Artist');
  seedIdentity(db, 'peer-x', 'org-4');
  seedMember(db, 'org-4', 'peer-x', 'member');

  const result = loadWorkspace({ settings: { ...SETTINGS, orgMode: true, user: { name: 'You', role: 'Org Admin' } } });
  // The display string can say "Org Admin" (settings-derived, cosmetic) while
  // the machine-readable role correctly reads 'member' from org_members —
  // these two fields must never be conflated.
  assert.equal(result.user.role, 'Org Admin');
  assert.equal(result.role, 'member');
});
