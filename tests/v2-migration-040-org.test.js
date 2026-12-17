'use strict';

// Migration 040 — org identity columns + org_members roles.
// Covers: fresh + seeded apply, idempotency, the single-user admin rule,
// self-seeding when mesh identity already exists, partial-update never
// clobbering unset fields, and the role CHECK rejecting garbage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-migration-040-org-'));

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
const { setOrgIdentity, setMemberRole } = require('../electron/v2/write-models/orgs');
const { resolveLocalRole, ROLE_ADMIN, ROLE_MEMBER } = require('../electron/v2/read-models/_org-role');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();

function seedOrganization(db, id, name, slug) {
  db.prepare(
    'INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, slug || null, NOW, NOW);
}

function seedIdentity(db, { peerId, orgId, pairedAt }) {
  db.prepare(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, schema_version, paired_at)
    VALUES ('self', ?, ?, '', 1, ?)
  `).run(peerId, orgId, pairedAt || NOW);
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

// ---------------------------------------------------------------------------
// Fresh + seeded apply: schema shape
// ---------------------------------------------------------------------------

test('040: organizations gains avatar_path and accent columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'organizations');
  assert.ok(cols.includes('avatar_path'), 'organizations should have avatar_path');
  assert.ok(cols.includes('accent'), 'organizations should have accent');
});

test('040: org_members table exists with expected columns', () => {
  freshDb();
  const cols = tableColumns(getDb(), 'org_members');
  for (const c of ['org_id', 'peer_id', 'role', 'added_at']) {
    assert.ok(cols.includes(c), `org_members should have column ${c}`);
  }
});

test('040: org_members index on (org_id, role) exists', () => {
  freshDb();
  const idxs = db_indexes(getDb(), 'org_members');
  assert.ok(idxs.includes('idx_org_members_org_role'), 'org role index must exist');
});

function db_indexes(db, table) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = ?").all(table).map((r) => r.name);
}

test('040: applying against a DB seeded with prior-migration data does not error', () => {
  // "seeded apply" — bootstrap a fresh DB (which runs 001..040 in order against
  // a DB that already has organizations/accounts/sync tables created by the
  // earlier files in the SAME boot), then confirm 040's own tables/columns
  // landed correctly alongside them.
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-seeded', 'Seeded Org', 'seeded-org');
  const row = db.prepare('SELECT * FROM organizations WHERE id = ?').get('org-seeded');
  assert.ok(row, 'organizations row insertable after migration 040');
  assert.equal(row.avatar_path, null);
  assert.equal(row.accent, null);
});

// ---------------------------------------------------------------------------
// Idempotency (file-level: runs once, never re-applied)
// ---------------------------------------------------------------------------

test('040: migration recorded once; re-bootstrap on same file does not re-apply', () => {
  closeDatabase();
  _counter++;
  const dbFile = path.join(TEST_BASE, `reapply-${_counter}.sqlite`);
  bootstrap(dbFile);
  let rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('040_org_identity_roles.sql');
  assert.equal(rows.n, 1, 'migration recorded once on first boot');
  closeDatabase();
  bootstrap(dbFile); // re-open same DB file
  rows = getDb().prepare("SELECT COUNT(*) n FROM schema_migrations WHERE name = ?")
    .get('040_org_identity_roles.sql');
  assert.equal(rows.n, 1, 're-bootstrap must NOT re-apply (idempotent at file level)');
});

// ---------------------------------------------------------------------------
// The single-user rule
// ---------------------------------------------------------------------------

test('040: resolveLocalRole returns admin when org_members is empty (single-user mode)', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-1', 'Org', 'org-1');
  // No sync_local_identity row, no org_members rows at all.
  assert.equal(resolveLocalRole(db), ROLE_ADMIN);
});

test('040: resolveLocalRole returns admin when identity exists but no mesh members seeded', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-2', 'Org', 'org-2');
  seedIdentity(db, { peerId: 'peer-lonely', orgId: 'org-2' });
  // org_members intentionally left empty for this test (simulates a DB where
  // migration 040 ran BEFORE 032 ever created an identity row — impossible in
  // practice since 040 runs after 032 in the same boot and its INSERT SELECT
  // would have matched, but this isolates the "empty table" branch itself).
  db.prepare('DELETE FROM org_members').run();
  assert.equal(resolveLocalRole(db), ROLE_ADMIN, 'empty table always reads as admin');
});

// ---------------------------------------------------------------------------
// Self-seed when identity exists (the 040 migration's own INSERT ... SELECT)
// ---------------------------------------------------------------------------

test('040: seeds org_members admin row from sync_local_identity when self already existed', () => {
  // Simulate: a DB that already had mesh identity paired BEFORE migration 040
  // was ever applied. We can't literally re-run 040 on a partial DB (the
  // runner applies files strictly in order on first boot), so instead we
  // verify the same invariant the migration's INSERT ... SELECT encodes by
  // re-running that exact statement against a hand-seeded identity row and
  // confirming it seeds the admin row idempotently.
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-3', 'Org', 'org-3');
  seedIdentity(db, { peerId: 'peer-owner', orgId: 'org-3', pairedAt: '2026-01-01T00:00:00.000Z' });

  const seedSql = `
    INSERT OR IGNORE INTO org_members (org_id, peer_id, role, added_at)
    SELECT si.org_id, si.peer_id, 'admin', si.paired_at
      FROM sync_local_identity si
     WHERE si.id = 'self'
  `;
  db.exec(seedSql);

  const row = db.prepare('SELECT * FROM org_members WHERE org_id = ? AND peer_id = ?').get('org-3', 'peer-owner');
  assert.ok(row, 'seed row created for the self peer');
  assert.equal(row.role, 'admin');
  assert.equal(row.added_at, '2026-01-01T00:00:00.000Z', 'added_at derived from paired_at');

  assert.equal(resolveLocalRole(db), ROLE_ADMIN, 'seeded self admin resolves to admin');

  // Re-running the same seed statement must be a no-op (INSERT OR IGNORE +
  // the (org_id, peer_id) primary key).
  db.exec(seedSql);
  const count = db.prepare('SELECT COUNT(*) n FROM org_members WHERE org_id = ? AND peer_id = ?').get('org-3', 'peer-owner').n;
  assert.equal(count, 1, 're-running the seed is idempotent');
});

test('040: resolveLocalRole returns member for a device recorded as member', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-4', 'Org', 'org-4');
  seedIdentity(db, { peerId: 'peer-teammate', orgId: 'org-4' });
  setMemberRole({ orgId: 'org-4', peerId: 'peer-admin-other', role: 'admin' });
  setMemberRole({ orgId: 'org-4', peerId: 'peer-teammate', role: 'member' });
  assert.equal(resolveLocalRole(db), ROLE_MEMBER);
});

test('040: resolveLocalRole falls back to member when self peer_id has no row in a non-empty table', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-5', 'Org', 'org-5');
  seedIdentity(db, { peerId: 'peer-unlisted', orgId: 'org-5' });
  setMemberRole({ orgId: 'org-5', peerId: 'peer-someone-else', role: 'admin' });
  assert.equal(resolveLocalRole(db), ROLE_MEMBER, 'least-privileged fallback, never invents admin');
});

test('040: resolveLocalRole defends against pre-040 schema (tables absent) by returning admin', () => {
  freshDb();
  const db = getDb();
  db.exec('DROP TABLE org_members');
  db.exec('DROP TABLE sync_local_identity');
  assert.equal(resolveLocalRole(db), ROLE_ADMIN, 'missing tables never lock out the only user');
});

test('040: resolveLocalRole returns admin defensively when db is null/falsy', () => {
  assert.equal(resolveLocalRole(null), ROLE_ADMIN);
});

// ---------------------------------------------------------------------------
// setOrgIdentity: additive partial update never clobbers unset fields
// ---------------------------------------------------------------------------

test('setOrgIdentity: sets name/avatarPath/accent on first call', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-id-1', 'Original Name', 'org-id-1');
  const result = setOrgIdentity({ orgId: 'org-id-1', name: 'New Name', avatarPath: '/avatars/a.png', accent: '#ff0000' });
  assert.equal(result.ok, true);
  const row = db.prepare('SELECT * FROM organizations WHERE id = ?').get('org-id-1');
  assert.equal(row.name, 'New Name');
  assert.equal(row.avatar_path, '/avatars/a.png');
  assert.equal(row.accent, '#ff0000');
});

test('setOrgIdentity: partial update (name only) leaves avatarPath/accent untouched', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-id-2', 'Original', 'org-id-2');
  setOrgIdentity({ orgId: 'org-id-2', avatarPath: '/avatars/b.png', accent: '#00ff00' });
  setOrgIdentity({ orgId: 'org-id-2', name: 'Renamed Only' });
  const row = db.prepare('SELECT * FROM organizations WHERE id = ?').get('org-id-2');
  assert.equal(row.name, 'Renamed Only');
  assert.equal(row.avatar_path, '/avatars/b.png', 'unset field must not be clobbered');
  assert.equal(row.accent, '#00ff00', 'unset field must not be clobbered');
});

test('setOrgIdentity: explicit null clears a field (distinct from omission)', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-id-3', 'Original', 'org-id-3');
  setOrgIdentity({ orgId: 'org-id-3', avatarPath: '/avatars/c.png' });
  setOrgIdentity({ orgId: 'org-id-3', avatarPath: null });
  const row = db.prepare('SELECT * FROM organizations WHERE id = ?').get('org-id-3');
  assert.equal(row.avatar_path, null, 'explicit null clears the field');
});

test('setOrgIdentity: returns not-found for an unknown org id', () => {
  freshDb();
  const result = setOrgIdentity({ orgId: 'does-not-exist', name: 'X' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not-found');
});

test('setOrgIdentity: returns missing-org-id when orgId omitted', () => {
  freshDb();
  const result = setOrgIdentity({ name: 'X' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'missing-org-id');
});

// ---------------------------------------------------------------------------
// setMemberRole: CHECK-mirrored validation + upsert semantics
// ---------------------------------------------------------------------------

test('setMemberRole: inserts a new member row', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-m1', 'Org', 'org-m1');
  const result = setMemberRole({ orgId: 'org-m1', peerId: 'peer-1', role: 'member' });
  assert.equal(result.ok, true);
  const row = db.prepare('SELECT * FROM org_members WHERE org_id = ? AND peer_id = ?').get('org-m1', 'peer-1');
  assert.equal(row.role, 'member');
});

test('setMemberRole: changing role preserves original added_at', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-m2', 'Org', 'org-m2');
  setMemberRole({ orgId: 'org-m2', peerId: 'peer-2', role: 'member', addedAt: '2026-01-01T00:00:00.000Z' });
  setMemberRole({ orgId: 'org-m2', peerId: 'peer-2', role: 'admin', addedAt: '2026-06-01T00:00:00.000Z' });
  const row = db.prepare('SELECT * FROM org_members WHERE org_id = ? AND peer_id = ?').get('org-m2', 'peer-2');
  assert.equal(row.role, 'admin', 'role updated');
  assert.equal(row.added_at, '2026-01-01T00:00:00.000Z', 'added_at preserved across a role change');
});

test('setMemberRole: rejects an invalid role before touching SQLite', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-m3', 'Org', 'org-m3');
  const result = setMemberRole({ orgId: 'org-m3', peerId: 'peer-3', role: 'superadmin' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-role');
  const row = db.prepare('SELECT * FROM org_members WHERE org_id = ? AND peer_id = ?').get('org-m3', 'peer-3');
  assert.equal(row, undefined, 'no row inserted for a rejected role');
});

test('040: org_members CHECK constraint rejects a garbage role written directly via SQL', () => {
  freshDb();
  const db = getDb();
  seedOrganization(db, 'org-m4', 'Org', 'org-m4');
  assert.throws(() => {
    db.prepare(
      "INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?, ?, ?, ?)"
    ).run('org-m4', 'peer-4', 'superadmin', NOW);
  }, /CHECK constraint failed/, 'DB-level CHECK is the real backstop');
});

test('setMemberRole: missing orgId/peerId returns missing-args', () => {
  freshDb();
  assert.deepEqual(setMemberRole({ peerId: 'p', role: 'admin' }), { ok: false, reason: 'missing-args' });
  assert.deepEqual(setMemberRole({ orgId: 'o', role: 'admin' }), { ok: false, reason: 'missing-args' });
});

// ---------------------------------------------------------------------------
// 005/006 tables still present alongside 040 (no regression)
// ---------------------------------------------------------------------------

test('040: earlier-migration tables still exist alongside 040 tables', () => {
  freshDb();
  const names = getDb().prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['personas', 'releases', 'milestones', 'export_history', 'org_members', 'organizations']) {
    assert.ok(names.includes(t), `expected table ${t}`);
  }
});
