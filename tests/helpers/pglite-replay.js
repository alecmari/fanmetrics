'use strict';

// Shared PGlite replay harness for the platform migration stream.
//
// Extracted for S2-P2 so the 0002 tests do not duplicate the boot sequence.
// The accepted S2-P1 file (tests/platform-migration-replay.test.js) is NOT
// edited and keeps its own inline copy — this helper is additive.
//
// No Postgres server exists in this environment, so migrations are replayed
// against an in-memory PGlite (WASM PostgreSQL). Migration files are read and
// executed VERBATIM: bytes are never rewritten, stripped, or reordered.
//
// AUTH SCHEMA STUB (documented, deliberate): `auth.users` is created and owned
// by Supabase's managed auth stack, not by this repository's migration stream.
// PGlite has no such stack, so a minimal `auth.users(id uuid primary key)`
// FIXTURE STUB is pre-created purely to satisfy the foreign keys declared in
// the migrations. The stub is NOT part of the migration stream and is NOT
// proposed as schema.
//
// STRUCTURAL GUARANTEE: only files under supabase/platform-migrations/ can be
// loaded through here. The frozen legacy mesh directory
// (supabase/legacy-mesh-migrations/) is never opened.

const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PLATFORM_DIR = path.join(REPO_ROOT, 'supabase', 'platform-migrations');

const AUTH_SCHEMA_STUB = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
`;

// Resolve a migration basename inside the platform stream, refusing anything
// that escapes the directory.
function platformMigrationPath(basename) {
  const resolved = path.resolve(PLATFORM_DIR, basename);
  if (path.dirname(resolved) !== PLATFORM_DIR) {
    throw new Error(`refusing to read outside the platform stream: ${basename}`);
  }
  if (!resolved.endsWith('.sql')) {
    throw new Error(`not a migration file: ${basename}`);
  }
  return resolved;
}

function readPlatformMigration(basename) {
  return fs.readFileSync(platformMigrationPath(basename), 'utf8');
}

// Boot a fresh in-memory database, install the auth stub, and apply the named
// platform migrations in the order given.
async function bootPlatformDatabase(basenames) {
  const db = await PGlite.create();
  await db.exec(AUTH_SCHEMA_STUB);
  for (const basename of basenames) {
    await db.exec(readPlatformMigration(basename));
  }
  return db;
}

// Run `fn` inside a transaction that is always rolled back, so probe inserts
// never leak into later assertions.
async function inRollback(db, fn) {
  await db.exec('BEGIN');
  try {
    return await fn();
  } finally {
    await db.exec('ROLLBACK');
  }
}

// ---------------------------------------------------------------------------
// S2-P3 ADDITIONS (purely additive — every export above keeps its exact
// behaviour, and tests/platform-migration-0002.test.js is unmodified).
//
// Migration 0003 is the first file in this stream that touches PRIVILEGES and
// POLICIES, so replaying it needs two things PGlite does not have and the
// migration stream must never create:
//
//   1. THE SUPABASE API ROLES. `anon`, `authenticated` and `service_role` are
//      created by the Supabase platform, not by this repository. They are
//      FIXTURE STUBS here, created with the shapes that matter to 0003:
//      NOLOGIN, and BYPASSRLS on service_role (the platform grants it that).
//   2. THE AUTH HELPER FUNCTIONS. `auth.uid()` is owned by Supabase's managed
//      auth stack. The stub below reads the subject out of the standard
//      `request.jwt.claims` GUC, which is exactly the contract Supabase's own
//      implementation exposes — but it is a FIXTURE, not proposed schema.
//
// CAVEAT, stated once and repeated in the evidence file: a GUC is not a JWT.
// These tests prove that policies resolve authority from DATABASE STATE, and
// they simulate "who is asking" with a setting. They cannot prove anything
// about real token issuance, signature validation, or expiry.
// ---------------------------------------------------------------------------

const SUPABASE_ROLE_STUB = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(
    NULLIF(current_setting('request.jwt.claims', true), '')::json ->> 'sub',
    ''
  )::uuid;
$$;
`;

// The permissive baseline this project was MEASURED to carry before 0003
// (BUILD-PLAN-AMENDMENTS §M.3: the 2026-07-09 sa-staging probe found default
// SELECT grants for anon and authenticated on the public schema). Applying it
// before 0003 is what turns "0003 contains REVOKE statements" into "0003
// actually removes a privilege that was there" — without it the revoke layer
// would be proven against a database that never had the grants.
const SUPABASE_DEFAULT_GRANTS = `
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
`;

// Boot a database that looks like a Supabase project: auth stub + API roles,
// then the named migrations, with the measured permissive grant baseline
// injected at a chosen point in the sequence.
//
// `grantsAfter` names the migration the baseline is applied after (default: the
// last one before 0003). Pass `defaultGrants: false` to skip it entirely.
async function bootSupabaseLikeDatabase(basenames, options = {}) {
  const { defaultGrants = true, grantsAfter = null, roles = true } = options;
  const db = await PGlite.create();
  await db.exec(AUTH_SCHEMA_STUB);
  if (roles) {
    await db.exec(SUPABASE_ROLE_STUB);
  }
  const applyGrantsAfter =
    grantsAfter === null ? basenames[basenames.length - 2] : grantsAfter;
  for (const basename of basenames) {
    await db.exec(readPlatformMigration(basename));
    if (defaultGrants && roles && basename === applyGrantsAfter) {
      await db.exec(SUPABASE_DEFAULT_GRANTS);
    }
  }
  return db;
}

// Run `fn` as a simulated API request: a rolled-back transaction carrying the
// request-scoped settings first (they must be set before SET LOCAL ROLE, since
// a non-superuser role may not be permitted to define them) and then the role.
//
// `jwtClaims` exists so a test can hand the database a STALE claim set — the
// point of the §N.3 test (a) is that no policy reads it.
async function withRequest(db, request, fn) {
  const { role = 'authenticated', userId = null, installId = null, jwtClaims = null } =
    request || {};
  const claims = jwtClaims || (userId ? { sub: userId } : null);
  await db.exec('BEGIN');
  try {
    if (claims) {
      await db.query('SELECT set_config($1, $2, true)', [
        'request.jwt.claims',
        JSON.stringify(claims),
      ]);
    }
    // `installId: ''` must actually reach set_config — an empty GUC is the case
    // the writer predicate's NULLIF normalization exists for, and a truthiness
    // guard here would silently downgrade that probe into the unset-GUC probe
    // it is supposed to be distinguishable from (FINDING S2-P3-R1-F6). Only
    // null/undefined mean "leave the setting unset".
    if (installId !== null && installId !== undefined) {
      await db.query('SELECT set_config($1, $2, true)', ['app.install_id', installId]);
    }
    if (role) {
      await db.query(`SET LOCAL ROLE ${role}`);
    }
    return await fn();
  } finally {
    await db.exec('ROLLBACK');
  }
}

// Execute one statement as a simulated API request and report the outcome
// structurally, so a caller can assert on WHICH layer denied rather than only
// on the fact of a denial. Every probe is its own transaction: a failed
// statement poisons the surrounding transaction in PostgreSQL, so probes may
// never share one.
async function probeAs(db, request, sql, params = []) {
  return withRequest(db, request, async () => {
    try {
      const result = await db.query(sql, params);
      return { ok: true, rows: result.rows, rowCount: result.rows.length, error: null };
    } catch (error) {
      return {
        ok: false,
        rows: [],
        rowCount: 0,
        error: {
          code: error.code ?? null,
          message: String(error.message ?? error),
        },
      };
    }
  });
}

module.exports = {
  REPO_ROOT,
  PLATFORM_DIR,
  AUTH_SCHEMA_STUB,
  platformMigrationPath,
  readPlatformMigration,
  bootPlatformDatabase,
  inRollback,
  SUPABASE_ROLE_STUB,
  SUPABASE_DEFAULT_GRANTS,
  bootSupabaseLikeDatabase,
  withRequest,
  probeAs,
};
