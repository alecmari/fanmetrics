'use strict';

// S2-P1 — local replay proof for the platform migration stream.
//
// Breakdown v1.3 §2.1 steps 7-10 call for replaying the platform stream from
// empty against a disposable database. No Postgres server is available in this
// environment, so the harness boots an in-memory PGlite (WASM PostgreSQL 18)
// instead, applies the frozen platform SQL VERBATIM (file bytes are read and
// executed; nothing is rewritten, stripped, or reordered), and interrogates the
// resulting catalog.
//
// AUTH SCHEMA STUB (documented, deliberate): `auth.users` is created and owned
// by Supabase's managed auth stack, not by this repository's migration stream.
// PGlite has no such stack, so the harness pre-creates a minimal `auth.users(id
// uuid primary key)` FIXTURE STUB purely to satisfy the foreign keys declared in
// the migration. The stub is NOT part of the migration, is NOT proposed as
// schema, and its shape is deliberately minimal — it proves the FK targets
// resolve, nothing more.
//
// STRUCTURAL GUARANTEE: this harness reads exactly one path,
// supabase/platform-migrations/0001_team_platform_foundation.sql. The frozen
// legacy mesh directory (supabase/legacy-mesh-migrations/) is never opened, and
// a post-apply catalog check asserts that no mesh relay object exists in the
// replayed database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const REPO_ROOT = path.resolve(__dirname, '..');
const PLATFORM_DIR = path.join(REPO_ROOT, 'supabase', 'platform-migrations');
const PLATFORM_0001 = path.join(PLATFORM_DIR, '0001_team_platform_foundation.sql');

// Fixture stub standing in for the Supabase-managed `auth` schema.
// NOT part of the migration stream.
const AUTH_SCHEMA_STUB = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
`;

const EXPOSED_PLATFORM_TABLES = [
  'activity_log',
  'artist_access',
  'artists',
  'devices',
  'error_reports',
  'journal_note_mentions',
  'journal_note_replies',
  'journal_note_shares',
  'journal_notes',
  'license_seats',
  'licenses',
  'org_members',
  'orgs',
  'profiles',
];

let db = null;

test.before(async () => {
  db = await PGlite.create();
  await db.exec(AUTH_SCHEMA_STUB);
  // Verbatim: the file's bytes are read and executed as-is.
  const migrationSql = fs.readFileSync(PLATFORM_0001, 'utf8');
  await db.exec(migrationSql);
});

test.after(async () => {
  if (db) await db.close();
});

test('replay: the harness reads only the platform stream, never the frozen legacy directory', () => {
  assert.equal(
    path.relative(REPO_ROOT, PLATFORM_0001),
    path.join('supabase', 'platform-migrations', '0001_team_platform_foundation.sql'),
    'the only SQL path this harness reads must live under supabase/platform-migrations/'
  );
  assert.ok(
    !PLATFORM_0001.includes('legacy-mesh-migrations'),
    'the replayed path must not resolve into the frozen legacy directory'
  );
});

test('replay: platform 0001 applies from empty against PGlite with no statement skipped', async () => {
  const version = await db.query('SELECT version() AS v');
  assert.match(String(version.rows[0].v), /PostgreSQL/);
  const tables = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
  );
  assert.deepEqual(
    tables.rows.map((r) => r.tablename),
    EXPOSED_PLATFORM_TABLES,
    'all 14 platform tables must exist after a from-empty replay'
  );
});

test('replay: enum type public.org_role exists with the five declared labels', async () => {
  const res = await db.query(`
    SELECT t.typname, e.enumlabel
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname = 'org_role' AND n.nspname = 'public'
    ORDER BY e.enumsortorder
  `);
  assert.ok(res.rows.length > 0, 'enum type public.org_role must exist');
  assert.deepEqual(
    res.rows.map((r) => r.enumlabel),
    ['owner', 'admin', 'manager', 'artist', 'viewer']
  );
});

test('replay: org_members.role is typed by the public.org_role enum', async () => {
  const res = await db.query(`
    SELECT udt_schema, udt_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'org_members' AND column_name = 'role'
  `);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].udt_schema, 'public');
  assert.equal(res.rows[0].udt_name, 'org_role');
});

// ---------------------------------------------------------------------------
// FINDING S2-P1-F2 (characterization, NOT a request to change the SQL):
//
// Breakdown v1.3 §2.1 step 9 asks the replay to "prove `public.orgs` contains
// `license_id`". The frozen platform 0001 does NOT declare that column. The
// org <-> license relationship is modelled in the OPPOSITE direction:
// `public.licenses.org_id` is the primary key and references `public.orgs(id)`
// ON DELETE CASCADE (one licence row per org). Editing the frozen platform SQL
// is out of scope for S2-P1, so this test records the schema as it actually is.
// If a later unit adds `orgs.license_id`, THIS TEST IS EXPECTED TO GO RED and
// must be updated deliberately — that is the point of pinning it.
// ---------------------------------------------------------------------------
test('replay: orgs <-> licenses linkage is licenses.org_id -> orgs.id (orgs has NO license_id)', async () => {
  const orgsCols = await db.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orgs'
    ORDER BY ordinal_position
  `);
  const names = orgsCols.rows.map((r) => r.column_name);
  assert.deepEqual(names, [
    'id',
    'name',
    'slug',
    'avatar_url',
    'settings',
    'owner_user_id',
    'created_at',
    'updated_at',
  ]);
  assert.equal(
    names.includes('license_id'),
    false,
    'frozen platform 0001 declares no orgs.license_id — see FINDING S2-P1-F2'
  );

  // The linkage that does exist, proven from the catalog.
  const licensePk = await db.query(`
    SELECT a.attname
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
    WHERE n.nspname = 'public' AND c.relname = 'licenses' AND i.indisprimary
  `);
  assert.deepEqual(licensePk.rows.map((r) => r.attname), ['org_id']);

  // Column-pinned FK identity. Checking `confrelid` alone would accept ANY
  // foreign key into public.orgs (e.g. licenses.org_id -> orgs.owner_user_id),
  // so conkey/confkey are joined back to pg_attribute to name both endpoints,
  // and the arities are asserted so a composite key cannot hide behind
  // element [1].
  const licenseFk = await db.query(`
    SELECT
      c.conname,
      src.attname AS source_column,
      c.confrelid::regclass::text AS referenced,
      tgt.attname AS target_column,
      array_length(c.conkey, 1) AS source_arity,
      array_length(c.confkey, 1) AS target_arity
    FROM pg_constraint c
    JOIN pg_attribute src ON src.attrelid = c.conrelid AND src.attnum = c.conkey[1]
    JOIN pg_attribute tgt ON tgt.attrelid = c.confrelid AND tgt.attnum = c.confkey[1]
    WHERE c.conrelid = 'public.licenses'::regclass AND c.contype = 'f'
    ORDER BY c.conname
  `);
  assert.deepEqual(
    licenseFk.rows.map((r) => ({
      source_column: r.source_column,
      referenced: r.referenced,
      target_column: r.target_column,
      source_arity: Number(r.source_arity),
      target_arity: Number(r.target_arity),
    })),
    [
      {
        source_column: 'org_id',
        referenced: 'orgs',
        target_column: 'id',
        source_arity: 1,
        target_arity: 1,
      },
    ],
    'licenses must carry exactly one FK: single-column licenses.org_id -> single-column orgs.id'
  );
});

test('replay: devices exists and install_id carries a UNIQUE constraint', async () => {
  const cols = await db.query(`
    SELECT column_name, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'devices' AND column_name = 'install_id'
  `);
  assert.equal(cols.rows.length, 1, 'devices.install_id must exist');
  assert.equal(cols.rows[0].is_nullable, 'NO');

  const uniques = await db.query(`
    SELECT c.conname, c.contype
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'public.devices'::regclass
      AND c.contype = 'u'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'install_id'
  `);
  assert.equal(uniques.rows.length, 1, 'devices.install_id must have a single-column UNIQUE constraint');
});

test('replay: RLS is ENABLED on every exposed platform table and ZERO policies exist', async () => {
  const rls = await db.query(`
    SELECT tablename, rowsecurity
    FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename
  `);
  assert.deepEqual(
    rls.rows.map((r) => r.tablename),
    EXPOSED_PLATFORM_TABLES
  );
  const notEnabled = rls.rows.filter((r) => r.rowsecurity !== true).map((r) => r.tablename);
  assert.deepEqual(notEnabled, [], 'every exposed platform table must have RLS ENABLED');

  const policies = await db.query(`
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
  `);
  assert.deepEqual(policies.rows, [], 'platform 0001 is default-deny: pg_policies must be empty (Law 4)');
});

test('replay: no mesh relay object from the frozen legacy stream leaks into the replayed database', async () => {
  // Table names unique to supabase/legacy-mesh-migrations/0001_mesh_coordination.sql.
  const meshOnly = ['org_peers', 'org_invites', 'org_join_requests', 'org_key_envelopes',
    'conn_freshness', 'sync_deltas', 'sync_acks', 'scrape_locks',
    'relay_system_heartbeat', 'org_heartbeat'];
  const res = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY ($1)",
    [meshOnly]
  );
  assert.deepEqual(res.rows, [], 'the legacy mesh stream must never be co-applied with the platform stream');

  const meshSchema = await db.query(
    "SELECT nspname FROM pg_namespace WHERE nspname = 'mesh_private'"
  );
  assert.deepEqual(meshSchema.rows, [], 'mesh_private schema belongs to the frozen legacy stream only');
});
