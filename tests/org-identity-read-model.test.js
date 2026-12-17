'use strict';

// Hermetic unit tests for electron/v2/read-models/org-identity-read-model.js
// (S8 D2) — resolveCurrentOrgId's 3-tier resolution order and
// loadOrgIdentity's honest-empty / shape contract, in isolation from the IPC
// layer (see tests/org-identity-ipc-wiring.test.js for the end-to-end path).

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const { loadOrgIdentity, resolveCurrentOrgId } = require('../electron/v2/read-models/org-identity-read-model');

const NOW = '2026-07-07T00:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT,
      avatar_path TEXT, accent TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY, organization_id TEXT, name TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE sync_local_identity (
      id TEXT PRIMARY KEY CHECK (id = 'self'), peer_id TEXT NOT NULL, org_id TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT '', paired_at TEXT NOT NULL
    );
  `);
  return db;
}

test('resolveCurrentOrgId returns null with no db', () => {
  assert.equal(resolveCurrentOrgId(null), null);
});

test('resolveCurrentOrgId returns null when no tables have any org signal (fresh, never-paired DB)', () => {
  const db = makeDb();
  assert.equal(resolveCurrentOrgId(db), null);
});

test('resolveCurrentOrgId tier 1: sync_local_identity.org_id wins when present', () => {
  const db = makeDb();
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-a', 'Org A', NOW, NOW);
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-b', 'Org B', NOW, NOW);
  db.prepare('INSERT INTO accounts (id, organization_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('acct-1', 'org-b', 'Artist', NOW, NOW);
  db.prepare(`INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', 'peer-1', 'org-a', ?)`).run(NOW);

  assert.equal(resolveCurrentOrgId(db), 'org-a', 'mesh identity org_id takes priority over accounts linkage');
});

test('resolveCurrentOrgId tier 2: accounts.organization_id when no local identity exists', () => {
  const db = makeDb();
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-c', 'Org C', NOW, NOW);
  db.prepare('INSERT INTO accounts (id, organization_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('acct-2', 'org-c', 'Artist', NOW, NOW);
  // No sync_local_identity row at all.

  assert.equal(resolveCurrentOrgId(db), 'org-c');
});

test('resolveCurrentOrgId tier 2 skips accounts with a NULL organization_id', () => {
  const db = makeDb();
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-d', 'Org D', NOW, NOW);
  db.prepare('INSERT INTO accounts (id, organization_id, name, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)').run('acct-unassigned', 'Unassigned Artist', NOW, NOW);
  db.prepare('INSERT INTO accounts (id, organization_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('acct-assigned', 'org-d', 'Assigned Artist', NOW, NOW);

  assert.equal(resolveCurrentOrgId(db), 'org-d');
});

test('resolveCurrentOrgId tier 3: falls back to the first organizations row when nothing else points to one', () => {
  const db = makeDb();
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-e', 'Org E', '2026-01-01T00:00:00.000Z', NOW);
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-f', 'Org F', '2026-02-01T00:00:00.000Z', NOW);
  // No accounts, no sync_local_identity — org rows exist but nothing links to one.

  assert.equal(resolveCurrentOrgId(db), 'org-e', 'earliest-created org row wins the last-resort fallback');
});

test('resolveCurrentOrgId defends against pre-040 schema (organizations table itself missing)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, organization_id TEXT, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  assert.equal(resolveCurrentOrgId(db), null);
});

// ---------------------------------------------------------------------------
// loadOrgIdentity: honest empty + shape
// ---------------------------------------------------------------------------

test('loadOrgIdentity({ db }) returns { ok:true, org:null } for a fresh DB with no org signal', () => {
  const db = makeDb();
  const result = loadOrgIdentity({ db });
  assert.deepEqual(result, { ok: true, org: null });
});

test('loadOrgIdentity({ db }) returns the full identity shape once an org resolves', () => {
  const db = makeDb();
  db.prepare('INSERT INTO organizations (id, name, avatar_path, accent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('org-g', 'Green Door Artists', '/avatars/g.png', '#112233', NOW, NOW);
  db.prepare(`INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', 'peer-g', 'org-g', ?)`).run(NOW);

  const result = loadOrgIdentity({ db });
  assert.deepEqual(result, {
    ok: true,
    org: { id: 'org-g', name: 'Green Door Artists', avatarPath: '/avatars/g.png', accent: '#112233' },
  });
});

test('loadOrgIdentity({ db }) surfaces null avatarPath/accent honestly (never fabricates a placeholder)', () => {
  const db = makeDb();
  db.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('org-h', 'No Avatar Org', NOW, NOW);
  db.prepare(`INSERT INTO sync_local_identity (id, peer_id, org_id, paired_at) VALUES ('self', 'peer-h', 'org-h', ?)`).run(NOW);

  const result = loadOrgIdentity({ db });
  assert.equal(result.org.avatarPath, null);
  assert.equal(result.org.accent, null);
});

test('loadOrgIdentity() with no injected db and no singleton available returns { ok:true, org:null } (never throws)', () => {
  // No db injected and no real getDbSafe() singleton bootstrapped in this
  // hermetic unit test — must degrade honestly, matching the workspace read
  // model's own no-db branch convention.
  const result = loadOrgIdentity({});
  assert.deepEqual(result, { ok: true, org: null });
});
