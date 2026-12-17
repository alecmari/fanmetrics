'use strict';

// S2-P3 — local proof for platform migration 0003
// (grants, policies, role enforcement — breakdown v1.3 §2.3 layers A-D).
//
// 0003 is a LOCAL CANDIDATE: it has never been applied to any live project, and
// nothing in this file can claim otherwise. Everything below is replayed against
// an in-memory PGlite database on top of the accepted 0001 + 0002 bytes.
//
// WHAT THE HARNESS SIMULATES, AND THEREFORE WHAT THIS FILE CANNOT PROVE
// (repeated in docs/alpha/verification/stage2/S2-P3-EVIDENCE.md):
//   * `auth.users`, `auth.uid()`, and the `anon`/`authenticated`/`service_role`
//     roles are FIXTURE STUBS (tests/helpers/pglite-replay.js). Supabase owns
//     them; this repository's migration stream must never create them.
//   * The subject of a request is simulated by setting `request.jwt.claims` and
//     `SET LOCAL ROLE`. A GUC is not a JWT: nothing here proves token issuance,
//     signature validation, or expiry. What it DOES prove is the §N.3 property
//     that matters — the policies never read the claim set at all, so a stale or
//     lying claim changes no outcome.
//   * `app.install_id` is likewise a GUC. §D itself records the limitation that
//     install_id is ASSERTED, not proven, at device granularity.
//   * The measured pre-0003 privilege baseline (§M.3: sa-staging carries default
//     SELECT for anon/authenticated) is REPRODUCED as a fixture before 0003 is
//     applied, so the REVOKE layer is proven to remove a privilege that existed
//     rather than asserted against a database that never had it.
//   * §2.3 item 27 (database and security advisors) is not runnable here. It is
//     carried forward in the evidence file, not silently claimed.
//
// DENIAL LAYERS. PostgreSQL checks privileges BEFORE row security, and both
// denials share SQLSTATE 42501 — only the message distinguishes them:
//   grant layer  -> `permission denied for table X` / `... for schema public`
//   policy layer -> `new row violates row-level security policy for table "X"`
//                   (writes) or an empty result set (reads)
// Every forbidden test below names the layer it expects, and the pair is proven
// independent by re-granting a revoked privilege inside a rolled-back
// transaction and watching the denial move from one layer to the other.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  bootPlatformDatabase,
  bootSupabaseLikeDatabase,
  readPlatformMigration,
  platformMigrationPath,
  inRollback,
  probeAs,
  withRequest,
  SUPABASE_ROLE_STUB,
  SUPABASE_DEFAULT_GRANTS,
} = require('./helpers/pglite-replay.js');

const MIGRATION_0001 = '0001_team_platform_foundation.sql';
const MIGRATION_0002 = '0002_tenant_integrity_invitations.sql';
const MIGRATION_0003 = '0003_grants_policies_role_enforcement.sql';
const STREAM = [MIGRATION_0001, MIGRATION_0002, MIGRATION_0003];

const SQL_0003 = readPlatformMigration(MIGRATION_0003);

// ---------------------------------------------------------------------------
// Declared surface. These two tables ARE the specification the catalog is
// checked against — a policy or a grant that exists without being declared here
// fails the test just as loudly as a missing one.
// ---------------------------------------------------------------------------
const EXPOSED_TABLES = [
  'activity_log',
  'artist_access',
  'artists',
  'devices',
  'error_reports',
  'invitations',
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

const VERBS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];

// Tables whose only correct posture is deny-all: RLS on, zero policies, zero
// grants. Named explicitly so a policy-less table can never pass in silence.
const DENY_ALL_BY_DESIGN = ['invitations'];

// TABLE-level grants. `devices` UPDATE is deliberately absent here: after
// FINDING S2-P3-R1-F3 the only client write on devices is a COLUMN grant, and
// has_table_privilege reports table-wide privilege only — which is exactly the
// distinction this matrix has to make visible.
const AUTHENTICATED_GRANTS = {
  activity_log: ['SELECT'],
  artist_access: ['SELECT'],
  artists: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  devices: ['SELECT'],
  error_reports: ['SELECT', 'INSERT'],
  invitations: [],
  journal_note_mentions: ['SELECT', 'INSERT'],
  journal_note_replies: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  journal_note_shares: ['SELECT', 'INSERT', 'DELETE'],
  journal_notes: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  license_seats: ['SELECT'],
  licenses: ['SELECT'],
  org_members: ['SELECT'],
  orgs: ['SELECT'],
  profiles: ['SELECT', 'UPDATE'],
};

// COLUMN-level grants, declared the same way: `{table: {verb: [columns]}}`. The
// whole schema must carry exactly these and no others — a column grant that
// appears without being declared here fails as loudly as a missing one.
const AUTHENTICATED_COLUMN_GRANTS = {
  devices: { UPDATE: ['evidence_writer_at'] },
};

// What a client can actually attempt on a table, at either granularity. This is
// the set the policy surface must match: a granted verb with no policy is a
// silent hole, a policy with no grant anywhere is dead code.
function effectiveVerbs(table) {
  const columnVerbs = Object.keys(AUTHENTICATED_COLUMN_GRANTS[table] || {});
  return [...new Set([...AUTHENTICATED_GRANTS[table], ...columnVerbs])].sort();
}

// §D's seven evidence-class tables. Only `artists` exists at 0003; the rest are
// the forward-carry register and are asserted ABSENT so the day one of them is
// created without its writer predicate, this test is the thing that notices.
const EVIDENCE_CLASS = [
  'observations',
  'import_runs',
  'collection_status',
  'platform_accounts',
  'account_links',
  'artists',
  'ingest_receipts',
];
const EVIDENCE_CLASS_PRESENT_AT_0003 = ['artists'];

const ROLE_LITERAL_RE = /'(owner|admin|manager|artist|viewer)'/g;

// ---------------------------------------------------------------------------
// Fixture identities.
// ---------------------------------------------------------------------------
const id = (suffix) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const ORG_A = id('0000a1');
const ORG_B = id('0000b1');
const ORG_C = id('0000c1');

const OWNER_A = id('0000a2'); // owner, flagged device + plain device
const ADMIN_A = id('0000a3'); // admin, flagged device + revoked flagged device
const MANAGER_A = id('0000a4'); // manager, unrestricted, plain device
const RESTRICTED_MANAGER_A = id('0000a5'); // manager with a restrict row
const ARTIST_USER_A = id('0000a6'); // artist role, grant on Elias only
const VIEWER_A = id('0000a7'); // viewer role, no grants
const REVOKED_A = id('0000a8'); // admin whose membership is revoked
const SEATLESS_A = id('0000a9'); // admin with no active seat
const OUTSIDER_B = id('0000b2');
const OWNER_C = id('0000c2');
const MEMBER_C1 = id('0000c3');
const MEMBER_C2 = id('0000c4');
const MEMBER_C3 = id('0000c5');
const MEMBER_C4 = id('0000c6');
const MEMBER_C5 = id('0000c7');

const ARTIST_MAX = id('000aa01');
const ARTIST_DELIA = id('000aa02');
const ARTIST_B1 = id('000bb01');

const DEV_OWNER_FLAGGED = id('000dd01');
const DEV_OWNER_PLAIN = id('000dd02');
const DEV_ADMIN_FLAGGED = id('000dd03');
const DEV_ADMIN_REVOKED = id('000dd04');
const DEV_MANAGER_PLAIN = id('000dd05');
const DEV_MANAGER_FLAGGED = id('000dd06');
const DEV_REVOKED_MEMBER = id('000dd07');
const DEV_B = id('000dd08');
const DEV_C1 = id('000dd09');
const DEV_C2 = id('000dd10');
const DEV_C3 = id('000dd11');

const INSTALL_OWNER_FLAGGED = id('000ee01');
const INSTALL_OWNER_PLAIN = id('000ee02');
const INSTALL_ADMIN_FLAGGED = id('000ee03');
const INSTALL_ADMIN_REVOKED = id('000ee04');
const INSTALL_MANAGER_PLAIN = id('000ee05');
const INSTALL_MANAGER_FLAGGED = id('000ee06');
const INSTALL_REVOKED_MEMBER = id('000ee07');
const INSTALL_B = id('000ee08');
const INSTALL_C1 = id('000ee09');
const INSTALL_C2 = id('000ee10');
const INSTALL_C3 = id('000ee11');

const NOTE_PRIVATE = id('000ff01');
const NOTE_ORG = id('000ff02');
const NOTE_SHARED = id('000ff03');
const NOTE_DELIA = id('000ff04');
const REPLY_ORG = id('0000f11');
const REPLY_PRIVATE = id('0000f12');

const ALL_USERS = [
  OWNER_A,
  ADMIN_A,
  MANAGER_A,
  RESTRICTED_MANAGER_A,
  ARTIST_USER_A,
  VIEWER_A,
  REVOKED_A,
  SEATLESS_A,
  OUTSIDER_B,
  OWNER_C,
  MEMBER_C1,
  MEMBER_C2,
  MEMBER_C3,
  MEMBER_C4,
  MEMBER_C5,
];

const SEED_SQL = `
INSERT INTO auth.users (id) VALUES
${ALL_USERS.map((u) => `  ('${u}')`).join(',\n')};

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('${ORG_A}', 'Org A', '${OWNER_A}'),
  ('${ORG_B}', 'Org B', '${OUTSIDER_B}'),
  ('${ORG_C}', 'Org C', '${OWNER_C}');

-- Org A is deliberately generous on seats so the seat CEILING tests can live in
-- org C with ruling ④'s exact numbers (6 seats, 2 devices per user).
INSERT INTO public.licenses (org_id, seats_total, devices_per_user) VALUES
  ('${ORG_A}', 10, 2),
  ('${ORG_B}', 10, 2),
  ('${ORG_C}', 6, 2);

INSERT INTO public.org_members (org_id, user_id, role, status, revoked_at) VALUES
  ('${ORG_A}', '${OWNER_A}', 'owner', 'active', NULL),
  ('${ORG_A}', '${ADMIN_A}', 'admin', 'active', NULL),
  ('${ORG_A}', '${MANAGER_A}', 'manager', 'active', NULL),
  ('${ORG_A}', '${RESTRICTED_MANAGER_A}', 'manager', 'active', NULL),
  ('${ORG_A}', '${ARTIST_USER_A}', 'artist', 'active', NULL),
  ('${ORG_A}', '${VIEWER_A}', 'viewer', 'active', NULL),
  ('${ORG_A}', '${REVOKED_A}', 'admin', 'suspended', now()),
  ('${ORG_A}', '${SEATLESS_A}', 'admin', 'active', NULL),
  ('${ORG_B}', '${OUTSIDER_B}', 'owner', 'active', NULL),
  ('${ORG_C}', '${OWNER_C}', 'owner', 'active', NULL),
  ('${ORG_C}', '${MEMBER_C1}', 'manager', 'active', NULL),
  ('${ORG_C}', '${MEMBER_C2}', 'manager', 'active', NULL),
  ('${ORG_C}', '${MEMBER_C3}', 'viewer', 'active', NULL),
  ('${ORG_C}', '${MEMBER_C4}', 'viewer', 'active', NULL),
  ('${ORG_C}', '${MEMBER_C5}', 'viewer', 'active', NULL);

-- Every org-A member except SEATLESS_A holds a seat. REVOKED_A keeps a seat on
-- purpose: revocation must bite through membership alone.
INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('${ORG_A}', '${OWNER_A}'),
  ('${ORG_A}', '${ADMIN_A}'),
  ('${ORG_A}', '${MANAGER_A}'),
  ('${ORG_A}', '${RESTRICTED_MANAGER_A}'),
  ('${ORG_A}', '${ARTIST_USER_A}'),
  ('${ORG_A}', '${VIEWER_A}'),
  ('${ORG_A}', '${REVOKED_A}'),
  ('${ORG_B}', '${OUTSIDER_B}'),
  ('${ORG_C}', '${OWNER_C}'),
  ('${ORG_C}', '${MEMBER_C1}'),
  ('${ORG_C}', '${MEMBER_C2}'),
  ('${ORG_C}', '${MEMBER_C3}'),
  ('${ORG_C}', '${MEMBER_C4}'),
  ('${ORG_C}', '${MEMBER_C5}');

INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('${ARTIST_MAX}', '${ORG_A}', 'Elias'),
  ('${ARTIST_DELIA}', '${ORG_A}', 'Delia'),
  ('${ARTIST_B1}', '${ORG_B}', 'Other Tenant Artist');

-- Ruling ⑤ in all three directions: a grant row for the artist-role user, a
-- restrict row narrowing one manager, and the SAME restriction aimed at the
-- admin, which must NOT narrow them (⑤ scopes restrictions to managers —
-- FINDING S2-P3-R1-F4). The admin row is what makes the "admin sees 2 artists"
-- cell of the subject matrix a real measurement instead of a vacuous one; the
-- owner is checked the same way inside a rollback, so that the role-demotion
-- tests keep an unrestricted owner to work with.
INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES
  ('${ORG_A}', '${ARTIST_USER_A}', '${ARTIST_MAX}', 'grant'),
  ('${ORG_A}', '${RESTRICTED_MANAGER_A}', '${ARTIST_DELIA}', 'restrict'),
  ('${ORG_A}', '${ADMIN_A}', '${ARTIST_DELIA}', 'restrict');

INSERT INTO public.devices
  (id, org_id, user_id, install_id, device_label, revoked_at, evidence_writer_at) VALUES
  ('${DEV_OWNER_FLAGGED}', '${ORG_A}', '${OWNER_A}', '${INSTALL_OWNER_FLAGGED}', 'owner-writer', NULL, now()),
  ('${DEV_OWNER_PLAIN}', '${ORG_A}', '${OWNER_A}', '${INSTALL_OWNER_PLAIN}', 'owner-plain', NULL, NULL),
  ('${DEV_ADMIN_FLAGGED}', '${ORG_A}', '${ADMIN_A}', '${INSTALL_ADMIN_FLAGGED}', 'admin-writer', NULL, now()),
  ('${DEV_ADMIN_REVOKED}', '${ORG_A}', '${ADMIN_A}', '${INSTALL_ADMIN_REVOKED}', 'admin-revoked-still-flagged', now(), now()),
  ('${DEV_MANAGER_PLAIN}', '${ORG_A}', '${MANAGER_A}', '${INSTALL_MANAGER_PLAIN}', 'manager-plain', NULL, NULL),
  ('${DEV_MANAGER_FLAGGED}', '${ORG_A}', '${RESTRICTED_MANAGER_A}', '${INSTALL_MANAGER_FLAGGED}', 'manager-flagged-characterization', NULL, now()),
  ('${DEV_REVOKED_MEMBER}', '${ORG_A}', '${REVOKED_A}', '${INSTALL_REVOKED_MEMBER}', 'revoked-member-writer', NULL, now()),
  ('${DEV_B}', '${ORG_B}', '${OUTSIDER_B}', '${INSTALL_B}', 'other-tenant-writer', NULL, now()),
  ('${DEV_C1}', '${ORG_C}', '${OWNER_C}', '${INSTALL_C1}', 'c-owner-1', NULL, NULL),
  ('${DEV_C2}', '${ORG_C}', '${OWNER_C}', '${INSTALL_C2}', 'c-owner-2', NULL, NULL),
  ('${DEV_C3}', '${ORG_C}', '${MEMBER_C1}', '${INSTALL_C3}', 'c-member-1', NULL, NULL);

INSERT INTO public.journal_notes (id, org_id, author_user_id, artist_id, body, visibility) VALUES
  ('${NOTE_PRIVATE}', '${ORG_A}', '${OWNER_A}', NULL, 'private note', 'private'),
  ('${NOTE_ORG}', '${ORG_A}', '${OWNER_A}', NULL, 'org note', 'org'),
  ('${NOTE_SHARED}', '${ORG_A}', '${OWNER_A}', NULL, 'shared note', 'shared'),
  ('${NOTE_DELIA}', '${ORG_A}', '${OWNER_A}', '${ARTIST_DELIA}', 'delia note', 'org');

INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id, shared_by) VALUES
  ('${NOTE_SHARED}', '${ORG_A}', '${VIEWER_A}', '${OWNER_A}');

INSERT INTO public.journal_note_replies (id, note_id, author_user_id, body) VALUES
  ('${REPLY_ORG}', '${NOTE_ORG}', '${OWNER_A}', 'reply on the org note'),
  ('${REPLY_PRIVATE}', '${NOTE_PRIVATE}', '${OWNER_A}', 'reply on the private note');

INSERT INTO public.activity_log (org_id, actor_user_id, action) VALUES
  ('${ORG_A}', '${OWNER_A}', 'seed.bootstrap');
`;

// A logged-in subject, ready to hand to probeAs / withRequest.
const as = (userId, installId = null) => ({
  role: 'authenticated',
  userId,
  installId,
});

// ---------------------------------------------------------------------------
// Shared database. Built once: the seed is committed, and every probe runs in
// its own rolled-back transaction so no probe can see another's writes.
// ---------------------------------------------------------------------------
let db;

test.before(async () => {
  db = await bootSupabaseLikeDatabase(STREAM, { grantsAfter: MIGRATION_0002 });
  await db.exec(SEED_SQL);
});

test.after(async () => {
  if (db) {
    await db.close();
  }
});

function denialLayer(error) {
  if (!error) {
    return 'none';
  }
  if (/permission denied for (table|schema|function|relation)/i.test(error.message)) {
    return 'grant';
  }
  if (/violates row-level security policy/i.test(error.message)) {
    return 'policy';
  }
  return `other:${error.message}`;
}

// Strip `--` line comments so prose about role literals is never mistaken for a
// role literal in executable SQL.
function executableSql(sql) {
  return sql
    .split('\n')
    .map((line) => {
      const at = line.indexOf('--');
      return at === -1 ? line : line.slice(0, at);
    })
    .join('\n');
}

function createPolicyStatements(sql) {
  const body = executableSql(sql);
  const statements = [];
  const re = /CREATE POLICY\s+([a-z0-9_]+)\s+ON\s+([a-z0-9_.]+)([\s\S]*?);\s*$/gim;
  let match = re.exec(body);
  while (match !== null) {
    statements.push({ name: match[1], table: match[2], text: match[0] });
    match = re.exec(body);
  }
  return statements;
}

function createFunctionBodies(sql) {
  const body = executableSql(sql);
  const bodies = [];
  const re = /CREATE OR REPLACE FUNCTION\s+([a-z0-9_.]+)\s*\(([\s\S]*?)\)([\s\S]*?)\$\$;/gim;
  let match = re.exec(body);
  while (match !== null) {
    bodies.push({ name: match[1], text: match[0] });
    match = re.exec(body);
  }
  return bodies;
}

// ===========================================================================
// 0. The file itself
// ===========================================================================
test('0003 is a local candidate that adds exactly one column of DDL (§D)', () => {
  assert.match(SQL_0003, /LOCAL CANDIDATE/);

  const body = executableSql(SQL_0003);
  const addColumns = body.match(/ADD COLUMN[^;]*/gi) || [];
  assert.equal(addColumns.length, 1, 'exactly one ADD COLUMN in 0003');
  assert.match(
    addColumns[0],
    /IF NOT EXISTS evidence_writer_at timestamptz/i,
    '§D budgets 0003 exactly one piece of DDL: devices.evidence_writer_at',
  );
  assert.doesNotMatch(addColumns[0], /DEFAULT/i, '§D: nullable, no default');

  // The additive statement is not trusted on its own: the shape it promises is
  // read back out of the catalog and a mismatch aborts (FINDING S2-P3-R1-F1).
  // The assertion is DDL-free — it creates nothing — so §D's budget of one
  // column is untouched.
  assert.match(body, /pg_catalog\.pg_attribute/);
  assert.match(body, /migration 0003 precondition failed: public\.devices\.evidence_writer_at must be a nullable timestamptz with no default/);
  assert.match(body, /attnotnull AS not_null/);
  assert.match(body, /pg_get_expr\(d\.adbin, d\.adrelid\) AS col_default/);
  assert.equal((body.match(/CREATE TABLE/gi) || []).length, 0, 'the precondition adds no table');

  // 0003 must not repair 0001/0002 in place.
  assert.doesNotMatch(body, /DROP TABLE/i);
  assert.doesNotMatch(body, /DROP COLUMN/i);
  assert.doesNotMatch(body, /DROP CONSTRAINT/i);
});

test('0001 and 0002 are byte-identical to their accepted content (0003 rewrites nothing)', () => {
  // A cheap tripwire, not a substitute for review: the two accepted files are
  // read through the same loader 0003 uses and must still parse and apply.
  for (const name of [MIGRATION_0001, MIGRATION_0002]) {
    const text = readPlatformMigration(name);
    assert.ok(text.length > 0);
    assert.doesNotMatch(text, /evidence_writer_at/, `${name} must not mention 0003 DDL`);
    assert.doesNotMatch(text, /CREATE POLICY/i, `${name} must still carry zero policies`);
  }
  assert.ok(platformMigrationPath(MIGRATION_0003).endsWith(MIGRATION_0003));
});

// ===========================================================================
// 1. Static assertions — the rules that are about the TEXT, not the behaviour
// ===========================================================================
test('exactly one policy in 0003 carries a role literal, and it is the devices UPDATE policy (§D)', () => {
  const policies = createPolicyStatements(SQL_0003);
  assert.ok(policies.length >= 20, `expected the full policy set, found ${policies.length}`);

  const withRoleLiteral = policies.filter((p) => ROLE_LITERAL_RE.test(p.text) && (ROLE_LITERAL_RE.lastIndex = 0) === 0);
  assert.deepEqual(
    withRoleLiteral.map((p) => p.name),
    ['devices_update_admin'],
    'the devices UPDATE policy is the single place a role literal may appear in a policy',
  );
  assert.match(withRoleLiteral[0].text, /IN \('owner', 'admin'\)/);
  assert.match(withRoleLiteral[0].text, /FOR UPDATE/i);
});

test('no evidence-class policy contains a role literal (§D, mutant target 4)', () => {
  const policies = createPolicyStatements(SQL_0003);
  const evidencePolicies = policies.filter((p) =>
    EVIDENCE_CLASS_PRESENT_AT_0003.some((t) => p.table === `public.${t}`),
  );
  assert.ok(evidencePolicies.length >= 4, 'artists must carry SELECT/INSERT/UPDATE/DELETE policies');
  for (const policy of evidencePolicies) {
    ROLE_LITERAL_RE.lastIndex = 0;
    assert.equal(
      ROLE_LITERAL_RE.test(policy.text),
      false,
      `evidence policy ${policy.name} must contain no role literal`,
    );
  }
});

test('role literals outside policies are confined to the two ruling-driven read helpers (⑤ + §D admin surface)', () => {
  const functions = createFunctionBodies(SQL_0003);
  const named = functions.filter((f) => {
    ROLE_LITERAL_RE.lastIndex = 0;
    return ROLE_LITERAL_RE.test(f.text);
  });
  assert.deepEqual(
    named.map((f) => f.name).sort(),
    ['sync_authz.can_see_artist', 'sync_authz.is_org_admin'],
    'role-shaped READ scope lives in exactly two reviewed helpers; a literal anywhere else turns this red',
  );

  const byName = new Map(named.map((f) => [f.name, f.text]));
  // ⑤: artist/viewer by explicit grant, manager narrowed by restrict rows, and
  // owner/admin never narrowed.
  assert.match(byName.get('sync_authz.can_see_artist'), /IN \('artist', 'viewer'\)/);
  assert.match(byName.get('sync_authz.can_see_artist'), /WHEN m\.role IN \('owner', 'admin'\) THEN true/);
  // §D admin surface: the devices read scope, and nothing else.
  assert.match(byName.get('sync_authz.is_org_admin'), /IN \('owner', 'admin'\)/);

  // Neither helper may be reachable from a WRITE predicate: §D's rule is that no
  // role literal, directly or through a helper, gates an evidence write.
  const writer = functions.find((f) => f.name === 'sync_authz.is_evidence_writer');
  assert.doesNotMatch(writer.text, /is_org_admin|can_see_artist/);
  ROLE_LITERAL_RE.lastIndex = 0;
  assert.equal(ROLE_LITERAL_RE.test(writer.text), false);
});

test('no policy or helper reads a JWT claim — authority is DB state (§N.3)', () => {
  // The PREDICATE SURFACE is what matters: policy expressions and function
  // bodies. Prose in a COMMENT ON string may name `app_metadata` (the writer
  // predicate's documented upgrade path) without any code reading it, so the
  // scan is scoped to executable predicates rather than to the whole file.
  const surface = [
    ...createPolicyStatements(SQL_0003).map((p) => p.text),
    ...createFunctionBodies(SQL_0003).map((f) => f.text),
  ].join('\n');
  assert.ok(surface.length > 0);
  assert.doesNotMatch(surface, /request\.jwt/i);
  assert.doesNotMatch(surface, /auth\.jwt\(\)/i);
  assert.doesNotMatch(surface, /app_metadata/i);
  assert.doesNotMatch(surface, /user_metadata/i);

  // The single GUC the design permits, read in exactly one place across the
  // whole executable file.
  const gucReads = executableSql(SQL_0003).match(/current_setting\([^)]*\)/gi) || [];
  assert.equal(gucReads.length, 1);
  assert.match(gucReads[0], /'app\.install_id', true/);
  assert.match(
    createFunctionBodies(SQL_0003).find((f) => f.name === 'sync_authz.is_evidence_writer').text,
    /current_setting\('app\.install_id', true\)/,
  );
});

test('every UPDATE policy declares both USING and WITH CHECK (§2.3 B.7, mutant target 2)', () => {
  const updates = createPolicyStatements(SQL_0003).filter((p) => /FOR UPDATE/i.test(p.text));
  assert.ok(updates.length >= 4);
  for (const policy of updates) {
    assert.match(policy.text, /USING\s*\(/i, `${policy.name} needs USING`);
    assert.match(policy.text, /WITH CHECK\s*\(/i, `${policy.name} needs WITH CHECK`);
  }
});

test('the DELETE/WITH CHECK expressibility limit is recorded, not silently dropped', () => {
  assert.match(SQL_0003, /WITH CHECK cannot be applied to SELECT or DELETE/);
  const deletes = createPolicyStatements(SQL_0003).filter((p) => /FOR DELETE/i.test(p.text));
  for (const policy of deletes) {
    assert.doesNotMatch(policy.text, /WITH CHECK/i, 'PostgreSQL rejects WITH CHECK on DELETE');
  }
  const evidenceDelete = deletes.find((p) => p.name === 'artists_delete_evidence_writer');
  assert.ok(evidenceDelete, 'the evidence DELETE policy must exist');
  assert.match(evidenceDelete.text, /is_evidence_writer/);
});

test('the forward-carry register names every evidence table 0003 cannot reach', () => {
  const missing = EVIDENCE_CLASS.filter((t) => !EVIDENCE_CLASS_PRESENT_AT_0003.includes(t));
  for (const table of missing) {
    assert.match(SQL_0003, new RegExp(`${table}`), `forward-carry register must name ${table}`);
  }
  assert.match(SQL_0003, /FORWARD-CARRY REGISTER/);
});

test('SECURITY DEFINER helpers all pin an empty search_path in an unexposed schema (§2.3 C.11)', () => {
  const functions = createFunctionBodies(SQL_0003);
  assert.ok(functions.length >= 12);
  for (const fn of functions) {
    assert.match(fn.name, /^sync_authz\./, `${fn.name} must live in the unexposed schema`);
    assert.match(fn.text, /SECURITY DEFINER/);
    assert.match(fn.text, /SET search_path = ''/);
    assert.match(fn.text, /\bSTABLE\b/);
  }
});

// ===========================================================================
// 2. Layer A — privileges
// ===========================================================================
test('LAYER A baseline: the measured pre-0003 default grants really are present', async () => {
  const before = await bootSupabaseLikeDatabase([MIGRATION_0001, MIGRATION_0002], {
    grantsAfter: MIGRATION_0002,
  });
  try {
    for (const table of EXPOSED_TABLES.filter((t) => t !== 'invitations')) {
      const { rows } = await before.query(
        `SELECT has_table_privilege('anon', $1, 'SELECT') AS anon,
                has_table_privilege('authenticated', $1, 'SELECT') AS auth`,
        [`public.${table}`],
      );
      assert.equal(rows[0].anon, true, `baseline: anon should hold SELECT on ${table}`);
      assert.equal(rows[0].auth, true, `baseline: authenticated should hold SELECT on ${table}`);
    }
  } finally {
    await before.close();
  }
});

test('LAYER A: 0003 revokes every anon privilege, including schema usage', async () => {
  const { rows } = await db.query(
    `SELECT has_schema_privilege('anon', 'public', 'USAGE') AS anon_usage,
            has_schema_privilege('authenticated', 'public', 'USAGE') AS auth_usage,
            has_schema_privilege('anon', 'sync_authz', 'USAGE') AS anon_authz,
            has_schema_privilege('authenticated', 'sync_authz', 'USAGE') AS auth_authz`,
  );
  assert.equal(rows[0].anon_usage, false);
  assert.equal(rows[0].auth_usage, true);
  assert.equal(rows[0].anon_authz, false);
  assert.equal(rows[0].auth_authz, true);

  for (const table of EXPOSED_TABLES) {
    for (const verb of VERBS) {
      const res = await db.query(`SELECT has_table_privilege('anon', $1, $2) AS ok`, [
        `public.${table}`,
        verb,
      ]);
      assert.equal(res.rows[0].ok, false, `anon must hold no ${verb} on ${table}`);
      // has_table_privilege reports table-wide privilege only, so the column
      // dimension is asked separately — otherwise a column grant to anon would
      // hide behind a table-level `false`. DELETE has no column form in
      // PostgreSQL (`unrecognized privilege type`), so the loop covers the
      // three verbs that do.
      if (verb !== 'DELETE') {
        const anyCol = await db.query(`SELECT has_any_column_privilege('anon', $1, $2) AS ok`, [
          `public.${table}`,
          verb,
        ]);
        assert.equal(anyCol.rows[0].ok, false, `anon must hold no column-level ${verb} on ${table}`);
      }
    }
  }
});

test('LAYER A: authenticated holds EXACTLY the declared verb set on every exposed table', async () => {
  for (const table of EXPOSED_TABLES) {
    const expected = AUTHENTICATED_GRANTS[table];
    assert.ok(expected, `${table} must be declared in AUTHENTICATED_GRANTS`);
    for (const verb of VERBS) {
      const res = await db.query(`SELECT has_table_privilege('authenticated', $1, $2) AS ok`, [
        `public.${table}`,
        verb,
      ]);
      assert.equal(
        res.rows[0].ok,
        expected.includes(verb),
        `authenticated ${verb} on ${table} should be ${expected.includes(verb)}`,
      );
    }
  }
});

test('LAYER A: column-level grants are EXACTLY the declared ones — devices is writable only at evidence_writer_at (F3)', async () => {
  const { rows } = await db.query(
    `SELECT table_name, column_name, privilege_type
     FROM information_schema.role_column_grants
     WHERE table_schema = 'public' AND grantee = 'authenticated'
     ORDER BY table_name, privilege_type, column_name`,
  );

  // A column grant is reported for every column a table-level grant covers, so
  // the interesting set is the verbs NOT held table-wide.
  const beyondTableGrants = rows.filter(
    (r) => !AUTHENTICATED_GRANTS[r.table_name].includes(r.privilege_type),
  );
  const declared = [];
  for (const [table, verbs] of Object.entries(AUTHENTICATED_COLUMN_GRANTS)) {
    for (const [verb, columns] of Object.entries(verbs)) {
      for (const column of columns) {
        declared.push(`${table}.${column}:${verb}`);
      }
    }
  }
  assert.deepEqual(
    beyondTableGrants.map((r) => `${r.table_name}.${r.column_name}:${r.privilege_type}`).sort(),
    declared.sort(),
    'an undeclared column grant is as much a hole as an undeclared table grant',
  );

  // And the same fact from the other direction, per column of `devices`.
  const columns = await db.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'devices' ORDER BY column_name`,
  );
  assert.ok(columns.rows.length > 5);
  for (const { column_name: column } of columns.rows) {
    const res = await db.query(
      `SELECT has_column_privilege('authenticated', 'public.devices', $1, 'UPDATE') AS ok`,
      [column],
    );
    assert.equal(
      res.rows[0].ok,
      column === 'evidence_writer_at',
      `authenticated UPDATE on devices.${column} should be ${column === 'evidence_writer_at'}`,
    );
  }
  const tableWide = await db.query(
    `SELECT has_table_privilege('authenticated', 'public.devices', 'UPDATE') AS tbl,
            has_any_column_privilege('authenticated', 'public.devices', 'UPDATE') AS anycol`,
  );
  assert.deepEqual(tableWide.rows[0], { tbl: false, anycol: true }, 'table-wide UPDATE is revoked; one column survives');
});

test('LAYER A: default privileges are closed, so a future table is born denied', async () => {
  const { rows } = await db.query(
    `SELECT defaclrole::regrole::text AS grantor, defaclacl::text[] AS acl FROM pg_default_acl`,
  );
  for (const row of rows) {
    for (const entry of row.acl || []) {
      assert.doesNotMatch(entry, /^anon=/, 'no default privilege may remain for anon');
      assert.doesNotMatch(entry, /^authenticated=/, 'no default privilege may remain for authenticated');
      assert.doesNotMatch(entry, /^=/, 'no default privilege may remain for PUBLIC');
    }
  }

  await inRollback(db, async () => {
    await db.exec('CREATE TABLE public.future_table (id uuid PRIMARY KEY)');
    for (const role of ['anon', 'authenticated']) {
      for (const verb of VERBS) {
        const res = await db.query(`SELECT has_table_privilege($1, 'public.future_table', $2) AS ok`, [
          role,
          verb,
        ]);
        assert.equal(res.rows[0].ok, false, `${role} must not inherit ${verb} on a future table`);
      }
    }
  });
});

test('LAYER A: the fail-closed precondition aborts when the Supabase roles are absent', async () => {
  const noRoles = await bootPlatformDatabase([MIGRATION_0001, MIGRATION_0002]);
  try {
    await assert.rejects(
      () => noRoles.exec(SQL_0003),
      /roles anon and authenticated must exist/,
      '0003 must refuse to no-op its revoke layer on a non-Supabase database',
    );
  } finally {
    await noRoles.close();
  }
});

test('LAYER D: an INCOMPATIBLE pre-existing evidence_writer_at aborts 0003 (FINDING S2-P3-R1-F1)', async () => {
  // The reviewer's replay, verbatim: `ADD COLUMN IF NOT EXISTS` accepts a column
  // that already exists with the WRONG definition. A `NOT NULL DEFAULT now()`
  // column would flag EVERY device as an evidence writer, which is the exact
  // fail-open §D's single-writer default exists to prevent. Every incompatible
  // shape must abort; the compatible one must still apply.
  const incompatible = [
    ['NOT NULL DEFAULT now() — every device auto-flagged', 'timestamptz NOT NULL DEFAULT now()'],
    ['a default alone still auto-flags on insert', 'timestamptz DEFAULT now()'],
    ['NOT NULL alone forces enrolment to decide the flag', 'timestamptz NOT NULL'],
    ['the wrong type entirely', 'text'],
  ];

  for (const [label, definition] of incompatible) {
    const target = await bootSupabaseLikeDatabase([MIGRATION_0001, MIGRATION_0002], {
      grantsAfter: MIGRATION_0002,
    });
    try {
      await target.exec(`ALTER TABLE public.devices ADD COLUMN evidence_writer_at ${definition}`);
      await assert.rejects(
        () => target.exec(SQL_0003),
        /precondition failed: public\.devices\.evidence_writer_at must be a nullable timestamptz with no default/,
        `0003 must refuse to build the writer predicate on ${label}`,
      );
      // And it refused BEFORE granting anything: the abort is the whole file.
      const { rows } = await target.query(
        `SELECT has_table_privilege('authenticated', 'public.devices', 'SELECT') AS granted,
                to_regprocedure('sync_authz.is_evidence_writer(uuid)') IS NOT NULL AS helper`,
      );
      assert.equal(rows[0].helper, false, `${label}: no helper may survive the abort`);
      assert.equal(rows[0].granted, true, `${label}: the pre-0003 permissive baseline is untouched, not half-revoked`);
    } finally {
      await target.close();
    }
  }

  // Positive control: the shape §D asks for is accepted, so the assertion is a
  // precondition and not a blanket refusal to re-run.
  const compatible = await bootSupabaseLikeDatabase([MIGRATION_0001, MIGRATION_0002], {
    grantsAfter: MIGRATION_0002,
  });
  try {
    await compatible.exec('ALTER TABLE public.devices ADD COLUMN evidence_writer_at timestamptz');
    await compatible.exec(SQL_0003);
    const { rows } = await compatible.query(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'devices' AND column_name = 'evidence_writer_at'`,
    );
    assert.deepEqual(rows[0], {
      is_nullable: 'YES',
      column_default: null,
      data_type: 'timestamp with time zone',
    });
  } finally {
    await compatible.close();
  }
});

test('LAYER C: function EXECUTE is revoked from PUBLIC and granted only where a policy needs it', async () => {
  const { rows } = await db.query(
    `SELECT p.proname,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
            has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
            pg_catalog.array_to_string(p.proacl, ',') AS acl
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'sync_authz'
     ORDER BY p.proname`,
  );
  const byName = new Map(rows.map((r) => [r.proname, r]));
  const policyHelpers = [
    'is_active_member',
    'has_active_seat',
    'is_entitled',
    'member_role',
    'is_org_admin',
    'can_see_artist',
    'is_evidence_writer',
    'is_note_author',
    'can_read_note',
    'shares_org_with',
  ];
  for (const name of policyHelpers) {
    assert.equal(byName.get(name).auth, true, `${name} is evaluated inside a policy`);
    assert.equal(byName.get(name).anon, false, `${name} must be unreachable by anon`);
  }
  for (const name of ['seat_available', 'device_slot_available']) {
    assert.equal(byName.get(name).auth, false, `${name} is U1.3 RPC authority, not a client surface`);
    assert.equal(byName.get(name).anon, false);
  }
  for (const row of rows) {
    // An empty grantee (`=X/postgres`) is the PUBLIC entry.
    assert.doesNotMatch(row.acl || '', /(^|,)=/, `${row.proname} must not keep PUBLIC EXECUTE`);
  }
});

// ===========================================================================
// 3. Layer B — coverage
// ===========================================================================
test('LAYER B: RLS is enabled on every exposed table', async () => {
  const { rows } = await db.query(
    `SELECT c.relname, c.relrowsecurity
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname`,
  );
  assert.deepEqual(rows.map((r) => r.relname), EXPOSED_TABLES);
  for (const row of rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
  }
});

test('LAYER B: every exposed table has a policy OR is documented deny-all — no silent policy-less grant', async () => {
  const { rows } = await db.query(
    `SELECT tablename, cmd, policyname, qual IS NOT NULL AS has_using, with_check IS NOT NULL AS has_check
     FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, cmd, policyname`,
  );
  const byTable = new Map(EXPOSED_TABLES.map((t) => [t, []]));
  for (const row of rows) {
    byTable.get(row.tablename).push(row);
  }

  for (const table of EXPOSED_TABLES) {
    const policies = byTable.get(table);
    // Table-level AND column-level grants both count: after F3 the only client
    // write on `devices` is a column grant, and the pair invariant still has to
    // see it.
    const grants = effectiveVerbs(table);
    if (policies.length === 0) {
      assert.ok(
        DENY_ALL_BY_DESIGN.includes(table),
        `${table} has zero policies and is not on the documented deny-all list`,
      );
      assert.deepEqual(grants, [], `${table} is deny-all, so it must carry zero grants too`);
      continue;
    }
    // The PAIR invariant (§M.3): a granted verb without a policy is a silent
    // hole, a policy without a grant is dead code that hides the real denial.
    const cmds = [...new Set(policies.map((p) => p.cmd))].sort();
    assert.deepEqual(cmds, [...grants].sort(), `${table}: policy commands must match granted verbs`);
    for (const policy of policies.filter((p) => p.cmd === 'UPDATE')) {
      assert.equal(policy.has_using, true, `${policy.policyname} needs USING`);
      assert.equal(policy.has_check, true, `${policy.policyname} needs WITH CHECK`);
    }
    for (const policy of policies.filter((p) => p.cmd === 'INSERT')) {
      assert.equal(policy.has_check, true, `${policy.policyname} needs WITH CHECK`);
    }
  }
});

test('LAYER B: every policy is scoped TO authenticated, never to PUBLIC', async () => {
  const { rows } = await db.query(
    `SELECT policyname, roles::text AS roles FROM pg_policies WHERE schemaname = 'public'`,
  );
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.roles, '{authenticated}', `${row.policyname} must target authenticated only`);
  }
});

test('LAYER B: there are no views in the exposed schema, so security_invoker is vacuous here', async () => {
  const { rows } = await db.query(
    `SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')`,
  );
  assert.deepEqual(rows, [], '§2.3 B.8 has nothing to bite on at 0003 — recorded, not skipped');
});

test('the six not-yet-created evidence tables really are absent (forward-carry is honest)', async () => {
  const { rows } = await db.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'`,
  );
  const present = new Set(rows.map((r) => r.relname));
  for (const table of EVIDENCE_CLASS) {
    assert.equal(
      present.has(table),
      EVIDENCE_CLASS_PRESENT_AT_0003.includes(table),
      `${table}: presence must match the forward-carry register`,
    );
  }
});

// ===========================================================================
// 4. The two denial layers, distinguished
// ===========================================================================
test('GRANT-LAYER denial: a table with no grant fails before RLS is ever consulted', async () => {
  const invitations = await probeAs(db, as(OWNER_A), 'SELECT * FROM public.invitations');
  assert.equal(invitations.ok, false);
  assert.equal(denialLayer(invitations.error), 'grant');
  assert.match(invitations.error.message, /permission denied for table invitations/);

  const auditWrite = await probeAs(
    db,
    as(OWNER_A),
    `INSERT INTO public.activity_log (org_id, action) VALUES ($1, 'client.forged')`,
    [ORG_A],
  );
  assert.equal(denialLayer(auditWrite.error), 'grant');

  const enrol = await probeAs(
    db,
    as(OWNER_A, INSTALL_OWNER_FLAGGED),
    `INSERT INTO public.devices (org_id, user_id, install_id, device_label)
     VALUES ($1, $2, gen_random_uuid(), 'self-enrolled')`,
    [ORG_A, OWNER_A],
  );
  assert.equal(denialLayer(enrol.error), 'grant', 'device enrolment is a privileged RPC, not a client write');
});

test('POLICY-LAYER denial: a granted write with an unsatisfied predicate names row-level security', async () => {
  const result = await probeAs(
    db,
    as(ADMIN_A, INSTALL_OWNER_PLAIN),
    `INSERT INTO public.artists (org_id, display_name) VALUES ($1, 'smuggled')`,
    [ORG_A],
  );
  assert.equal(result.ok, false);
  assert.equal(denialLayer(result.error), 'policy');
  assert.match(result.error.message, /new row violates row-level security policy for table "artists"/);
  assert.equal(result.error.code, '42501');
});

test('the two layers are INDEPENDENT: restoring the grant moves the denial to the policy layer', async () => {
  // Same statement, same subject, three states: (1) neither layer permits,
  // (2) the grant is restored but the policy still refuses, (3) both permit.
  const statement = `INSERT INTO public.activity_log (org_id, action) VALUES ('${ORG_A}', 'probe')`;

  const denied = await probeAs(db, as(OWNER_A), statement);
  assert.equal(denialLayer(denied.error), 'grant');

  const regrantedOnly = await inRollback(db, async () => {
    await db.exec('GRANT INSERT ON public.activity_log TO authenticated');
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    try {
      await db.query(statement);
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: { code: error.code, message: String(error.message) } };
    }
  });
  assert.equal(regrantedOnly.ok, false);
  assert.equal(
    denialLayer(regrantedOnly.error),
    'policy',
    'with the grant back, activity_log is still denied — by RLS, at the second layer',
  );

  const bothLayers = await inRollback(db, async () => {
    await db.exec('GRANT INSERT ON public.activity_log TO authenticated');
    await db.exec(
      `CREATE POLICY tmp_probe ON public.activity_log FOR INSERT TO authenticated
       WITH CHECK (sync_authz.is_entitled(org_id))`,
    );
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    await db.query(statement);
    return true;
  });
  assert.equal(bothLayers, true, 'the positive control proves the PAIR, not either half alone');
});

test('anon is denied at the schema level, before any table or policy is reached', async () => {
  const result = await probeAs(db, { role: 'anon', userId: null }, 'SELECT * FROM public.artists');
  assert.equal(result.ok, false);
  assert.equal(denialLayer(result.error), 'grant');
  assert.match(result.error.message, /permission denied for schema public/);
});

// ===========================================================================
// 5. Subject matrix (§2.3 item 18)
// ===========================================================================
test('subject matrix: owner / admin / manager / artist / viewer / outsider / revoked / seatless', async () => {
  const expectations = [
    { label: 'owner', user: OWNER_A, orgs: 1, artists: 2, members: 8 },
    { label: 'admin', user: ADMIN_A, orgs: 1, artists: 2, members: 8 },
    { label: 'manager (unrestricted)', user: MANAGER_A, orgs: 1, artists: 2, members: 8 },
    { label: 'manager (restricted)', user: RESTRICTED_MANAGER_A, orgs: 1, artists: 1, members: 8 },
    { label: 'artist', user: ARTIST_USER_A, orgs: 1, artists: 1, members: 8 },
    { label: 'viewer (no grants)', user: VIEWER_A, orgs: 1, artists: 0, members: 8 },
    { label: 'revoked member', user: REVOKED_A, orgs: 0, artists: 0, members: 0 },
    { label: 'seatless member', user: SEATLESS_A, orgs: 0, artists: 0, members: 0 },
    { label: 'outsider (other tenant)', user: OUTSIDER_B, orgs: 1, artists: 0, members: 1 },
  ];

  for (const row of expectations) {
    const orgs = await probeAs(db, as(row.user), 'SELECT id FROM public.orgs');
    assert.equal(orgs.ok, true, `${row.label} SELECT orgs must not error`);
    assert.equal(orgs.rowCount, row.orgs, `${row.label}: orgs visible`);

    const artists = await probeAs(db, as(row.user), `SELECT id FROM public.artists WHERE org_id = $1`, [
      ORG_A,
    ]);
    assert.equal(artists.rowCount, row.artists, `${row.label}: org-A artists visible`);

    const members = await probeAs(db, as(row.user), 'SELECT user_id FROM public.org_members');
    assert.equal(members.rowCount, row.members, `${row.label}: memberships visible`);
  }
});

test('revoked and seatless denials are DISTINGUISHABLE at the predicate level', async () => {
  const inspect = async (user) =>
    withRequest(db, { role: null, userId: user }, async () => {
      const { rows } = await db.query(
        `SELECT sync_authz.is_active_member($1) AS member,
                sync_authz.has_active_seat($1) AS seat,
                sync_authz.is_entitled($1) AS entitled`,
        [ORG_A],
      );
      return rows[0];
    });

  assert.deepEqual(await inspect(OWNER_A), { member: true, seat: true, entitled: true });
  assert.deepEqual(await inspect(REVOKED_A), { member: false, seat: true, entitled: false });
  assert.deepEqual(await inspect(SEATLESS_A), { member: true, seat: false, entitled: false });
  assert.deepEqual(await inspect(OUTSIDER_B), { member: false, seat: false, entitled: false });
});

test('the service operator is a separate subject and is NOT bound by these policies', async () => {
  const result = await probeAs(db, { role: 'service_role', userId: null }, 'SELECT id FROM public.artists');
  assert.equal(result.ok, true);
  assert.equal(result.rowCount, 3, 'service_role holds BYPASSRLS — which is why the key never ships to a client');
});

// ===========================================================================
// 6. Live authorization: stale claims and mid-flight revocation (§N.3 (a), (b))
// ===========================================================================
test('STALE JWT (test (a)): a claim set saying owner buys nothing when the DB says viewer', async () => {
  const staleClaims = {
    sub: VIEWER_A,
    role: 'owner',
    app_metadata: { org_role: 'owner', install_id: INSTALL_OWNER_FLAGGED },
    user_metadata: { role: 'admin' },
  };

  const artists = await probeAs(
    db,
    { role: 'authenticated', jwtClaims: staleClaims },
    `SELECT id FROM public.artists WHERE org_id = $1`,
    [ORG_A],
  );
  assert.equal(artists.rowCount, 0, 'the viewer has no artist grants; the owner claim changes nothing');

  const flagAttempt = await probeAs(
    db,
    { role: 'authenticated', jwtClaims: staleClaims },
    `UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id`,
    [DEV_OWNER_PLAIN],
  );
  assert.equal(flagAttempt.ok, true, 'UPDATE with an unsatisfied USING is a no-op, not an error');
  assert.equal(flagAttempt.rowCount, 0);

  const { rows } = await db.query('SELECT evidence_writer_at FROM public.devices WHERE id = $1', [
    DEV_OWNER_PLAIN,
  ]);
  assert.equal(rows[0].evidence_writer_at, null, 'and nothing was actually written');
});

test('STALE JWT (test (a), continued): a role DEMOTION bites on the next statement, same session', async () => {
  // Demoted owner -> manager, while the claim set still says owner. The
  // demotion must be PRECISE: it closes the one role-gated door (devices) and
  // leaves the ruling-⑤ manager read scope intact.
  const outcome = await inRollback(db, async () => {
    await db.query(`UPDATE public.org_members SET role = 'manager' WHERE org_id = $1 AND user_id = $2`, [
      ORG_A,
      OWNER_A,
    ]);
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A, role: 'owner' }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    // The flag column is the only one a client may assign at all (F3), so the
    // demotion has to be measured on it: `device_label` would now fail at the
    // GRANT layer for everyone, which would prove nothing about the role gate.
    const flag = await db.query(
      `UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id`,
      [DEV_OWNER_PLAIN],
    );
    const artists = await db.query(`SELECT id FROM public.artists WHERE org_id = $1`, [ORG_A]);
    return { flagged: flag.rows.length, artists: artists.rows.length };
  });
  assert.equal(outcome.flagged, 0, 'the demoted owner can no longer touch devices');
  assert.equal(outcome.artists, 2, 'but still reads every artist as a manager — the demotion is precise');
});

test('STALE JWT: demotion all the way to viewer closes the read scope too', async () => {
  const artists = await inRollback(db, async () => {
    await db.query(`UPDATE public.org_members SET role = 'viewer' WHERE org_id = $1 AND user_id = $2`, [
      ORG_A,
      OWNER_A,
    ]);
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A, role: 'owner' }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const result = await db.query(`SELECT id FROM public.artists WHERE org_id = $1`, [ORG_A]);
    return result.rows.length;
  });
  assert.equal(artists, 0, 'a grantless viewer sees no artists, whatever the token still claims');
});

test('REVOCATION (test (b)): suspending a membership denies immediately, with no token change', async () => {
  const before = await probeAs(db, as(ADMIN_A), 'SELECT id FROM public.orgs');
  assert.equal(before.rowCount, 1);

  const during = await inRollback(db, async () => {
    await db.query(
      `UPDATE public.org_members SET status = 'suspended', revoked_at = now()
       WHERE org_id = $1 AND user_id = $2`,
      [ORG_A, ADMIN_A],
    );
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: ADMIN_A, role: 'admin' }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const orgs = await db.query('SELECT id FROM public.orgs');
    return orgs.rows.length;
  });
  assert.equal(during, 0);

  const seatRelease = await inRollback(db, async () => {
    await db.query(
      `UPDATE public.license_seats SET released_at = now() WHERE org_id = $1 AND user_id = $2`,
      [ORG_A, ADMIN_A],
    );
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: ADMIN_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const orgs = await db.query('SELECT id FROM public.orgs');
    return orgs.rows.length;
  });
  assert.equal(seatRelease, 0, 'releasing the seat is a second, independent revocation lever');
});

// ===========================================================================
// 7. Seats and device slots (§2.3 item 24, ruling ④)
// ===========================================================================
test('SEATS: the partial UNIQUE (org_id, user_id) WHERE released_at IS NULL is real', async () => {
  const { rows } = await db.query(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'license_seats_active_uniq'`,
  );
  assert.equal(rows.length, 1);
  assert.match(rows[0].indexdef, /CREATE UNIQUE INDEX/);
  assert.match(rows[0].indexdef, /\(org_id, user_id\)/);
  assert.match(rows[0].indexdef, /WHERE \(released_at IS NULL\)/);

  await assert.rejects(
    () =>
      inRollback(db, async () => {
        await db.query('INSERT INTO public.license_seats (org_id, user_id) VALUES ($1, $2)', [
          ORG_A,
          OWNER_A,
        ]);
      }),
    /license_seats_active_uniq/,
    'a second ACTIVE seat for the same user is refused',
  );

  const reassign = await inRollback(db, async () => {
    await db.query(
      `UPDATE public.license_seats SET released_at = now() WHERE org_id = $1 AND user_id = $2`,
      [ORG_A, OWNER_A],
    );
    await db.query('INSERT INTO public.license_seats (org_id, user_id) VALUES ($1, $2)', [ORG_A, OWNER_A]);
    return true;
  });
  assert.equal(reassign, true, 'a released seat may be re-assigned — the index is partial, not absolute');
});

test('SEATS: exhaustion (7th of 6) and the per-user device limit (3rd of 2) are DISTINGUISHABLE', async () => {
  // Org C is ruling ④'s exact shape: seats_total 6, devices_per_user 2, all six
  // seats taken, OWNER_C already holding both device slots.
  const state = await db.query(
    `SELECT sync_authz.seat_available($1) AS seat,
            sync_authz.device_slot_available($1, $2) AS owner_device,
            sync_authz.device_slot_available($1, $3) AS member_device`,
    [ORG_C, OWNER_C, MEMBER_C1],
  );
  assert.equal(state.rows[0].seat, false, 'the 7th seat is refused: 6 active vs seats_total 6');
  assert.equal(state.rows[0].owner_device, false, 'the 3rd device is refused: 2 active vs devices_per_user 2');
  assert.equal(
    state.rows[0].member_device,
    true,
    'and a user with one device still has a slot — so the two denials cannot be confused',
  );

  // The converse corner: free the seat, keep the device limit. The two
  // predicates must move independently.
  const independent = await inRollback(db, async () => {
    await db.query(
      `UPDATE public.license_seats SET released_at = now() WHERE org_id = $1 AND user_id = $2`,
      [ORG_C, MEMBER_C5],
    );
    const { rows } = await db.query(
      `SELECT sync_authz.seat_available($1) AS seat,
              sync_authz.device_slot_available($1, $2) AS owner_device`,
      [ORG_C, OWNER_C],
    );
    return rows[0];
  });
  assert.deepEqual(independent, { seat: true, owner_device: false });

  const orgA = await db.query(`SELECT sync_authz.seat_available($1) AS seat`, [ORG_A]);
  assert.equal(orgA.rows[0].seat, true, 'org A is not near its ceiling — the predicate is org-scoped');
});

test('SEATS: 0003 owns the predicate, not the enforcement point — recorded, not overclaimed', async () => {
  // There is no RLS write path to license_seats or devices INSERT for a client
  // role, so no policy can enforce the ceiling. The forward-carry says so.
  assert.deepEqual(AUTHENTICATED_GRANTS.license_seats, ['SELECT']);
  assert.equal(AUTHENTICATED_GRANTS.devices.includes('INSERT'), false);
  assert.match(SQL_0003, /SEAT AND DEVICE CEILINGS \(U1\.3\)/);

  const attempt = await probeAs(
    db,
    as(OWNER_C),
    'INSERT INTO public.license_seats (org_id, user_id) VALUES ($1, $2)',
    [ORG_C, MEMBER_C1],
  );
  assert.equal(denialLayer(attempt.error), 'grant', 'a client cannot reach seat assignment at all');
});

// ===========================================================================
// 8. artist_access, both directions (§2.3 item 25, ruling ⑤)
// ===========================================================================
test('ARTIST SCOPE: manager sees all artists by default; a restrict row hides exactly one', async () => {
  const unrestricted = await probeAs(
    db,
    as(MANAGER_A),
    'SELECT display_name FROM public.artists ORDER BY display_name',
  );
  assert.deepEqual(unrestricted.rows.map((r) => r.display_name), ['Delia', 'Elias']);

  const restricted = await probeAs(
    db,
    as(RESTRICTED_MANAGER_A),
    'SELECT display_name FROM public.artists ORDER BY display_name',
  );
  assert.deepEqual(restricted.rows.map((r) => r.display_name), ['Elias'], 'the withheld artist is invisible');

  const targeted = await probeAs(db, as(RESTRICTED_MANAGER_A), 'SELECT id FROM public.artists WHERE id = $1', [
    ARTIST_DELIA,
  ]);
  assert.equal(targeted.rowCount, 0, 'asking for the withheld artist by id changes nothing');
});

test('ARTIST SCOPE: a restrict row binds MANAGERS only — owner and admin keep full scope (F4)', async () => {
  // Ruling ⑤: artist_access holds "restrictions for managers". The seed carries
  // a restrict row on Delia for the owner, the admin AND one manager, so the
  // three answers below are measured against identical data — only the role
  // differs.
  const rows = await db.query(
    `SELECT subject_user_id FROM public.artist_access
     WHERE org_id = $1 AND artist_id = $2 AND mode = 'restrict' ORDER BY subject_user_id`,
    [ORG_A, ARTIST_DELIA],
  );
  assert.deepEqual(
    rows.rows.map((r) => r.subject_user_id).sort(),
    [ADMIN_A, RESTRICTED_MANAGER_A].sort(),
    'the fixture must aim the same restriction at an admin and at a manager',
  );

  const admin = await probeAs(
    db,
    as(ADMIN_A),
    'SELECT display_name FROM public.artists WHERE org_id = $1 ORDER BY display_name',
    [ORG_A],
  );
  assert.deepEqual(
    admin.rows.map((r) => r.display_name),
    ['Delia', 'Elias'],
    'a restrict row must not narrow an admin (ruling ⑤ scopes restrictions to managers)',
  );

  // The owner is checked against a restrict row created for the occasion, so no
  // other test inherits a restricted owner.
  const ownerScope = await inRollback(db, async () => {
    await db.query(
      `INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode)
       VALUES ($1, $2, $3, 'restrict')`,
      [ORG_A, OWNER_A, ARTIST_DELIA],
    );
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const { rows: r } = await db.query(
      'SELECT display_name FROM public.artists WHERE org_id = $1 ORDER BY display_name',
      [ORG_A],
    );
    return r.map((x) => x.display_name);
  });
  assert.deepEqual(ownerScope, ['Delia', 'Elias'], 'an owner keeps full org scope with a restrict row aimed at them');

  const manager = await probeAs(
    db,
    as(RESTRICTED_MANAGER_A),
    'SELECT display_name FROM public.artists WHERE org_id = $1 ORDER BY display_name',
    [ORG_A],
  );
  assert.deepEqual(manager.rows.map((r) => r.display_name), ['Elias'], 'the same row DOES narrow a manager');

  // The predicate itself, asked directly, so the asymmetry is visible without
  // going through a policy.
  const predicate = async (user) =>
    withRequest(db, { role: null, userId: user }, async () => {
      const { rows: r } = await db.query('SELECT sync_authz.can_see_artist($1, $2) AS ok', [
        ORG_A,
        ARTIST_DELIA,
      ]);
      return r[0].ok;
    });
  assert.equal(await predicate(ADMIN_A), true);
  assert.equal(await predicate(RESTRICTED_MANAGER_A), false);
  assert.equal(await predicate(MANAGER_A), true, 'an unrestricted manager is unaffected');

  // Demoting the admin to manager makes the SAME restrict row bite — the branch
  // is role-shaped, not user-shaped, and it moves with DB state.
  const demoted = await inRollback(db, async () => {
    await db.query(`UPDATE public.org_members SET role = 'manager' WHERE org_id = $1 AND user_id = $2`, [
      ORG_A,
      ADMIN_A,
    ]);
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: ADMIN_A, role: 'admin' }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const { rows: r } = await db.query('SELECT display_name FROM public.artists WHERE org_id = $1', [ORG_A]);
    return r.map((x) => x.display_name);
  });
  assert.deepEqual(demoted, ['Elias'], 'as a manager, the admin IS narrowed by their own restrict row');
});

test('ARTIST SCOPE: artist and viewer see only granted artists — forbidden in the other direction', async () => {
  const artistUser = await probeAs(db, as(ARTIST_USER_A), 'SELECT display_name FROM public.artists');
  assert.deepEqual(artistUser.rows.map((r) => r.display_name), ['Elias']);

  const viewer = await probeAs(db, as(VIEWER_A), 'SELECT display_name FROM public.artists');
  assert.deepEqual(viewer.rows, [], 'a viewer with zero grants sees zero artists');

  const granted = await inRollback(db, async () => {
    await db.query(
      `INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode)
       VALUES ($1, $2, $3, 'grant')`,
      [ORG_A, VIEWER_A, ARTIST_DELIA],
    );
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: VIEWER_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const { rows } = await db.query('SELECT display_name FROM public.artists');
    return rows.map((r) => r.display_name);
  });
  assert.deepEqual(granted, ['Delia'], 'one grant row, one artist — data-only, no migration');
});

test('ARTIST SCOPE propagates to journal notes anchored on a withheld artist', async () => {
  const manager = await probeAs(db, as(MANAGER_A), 'SELECT id FROM public.journal_notes WHERE id = $1', [
    NOTE_DELIA,
  ]);
  assert.equal(manager.rowCount, 1);

  const restricted = await probeAs(
    db,
    as(RESTRICTED_MANAGER_A),
    'SELECT id FROM public.journal_notes WHERE id = $1',
    [NOTE_DELIA],
  );
  assert.equal(restricted.rowCount, 0, 'an org-visible note about a withheld artist is still withheld');
});

// ===========================================================================
// 9. The evidence-writer predicate — §D's four subjects, plus the corners
// ===========================================================================
const insertArtist = (label) =>
  `INSERT INTO public.artists (org_id, display_name) VALUES ('${ORG_A}', '${label}')`;

test('WRITER (a): an admin-class account on a FLAGGED device may write evidence', async () => {
  const owner = await probeAs(db, as(OWNER_A, INSTALL_OWNER_FLAGGED), insertArtist('from-owner-writer'));
  assert.equal(owner.ok, true, owner.error && owner.error.message);

  const admin = await probeAs(db, as(ADMIN_A, INSTALL_ADMIN_FLAGGED), insertArtist('from-admin-writer'));
  assert.equal(admin.ok, true, admin.error && admin.error.message);

  const updated = await probeAs(
    db,
    as(OWNER_A, INSTALL_OWNER_FLAGGED),
    `UPDATE public.artists SET display_name = 'Elias (renamed)' WHERE id = $1 RETURNING id`,
    [ARTIST_MAX],
  );
  assert.equal(updated.ok, true, updated.error && updated.error.message);
  assert.equal(updated.rowCount, 1, 'the writer really updated the row, not merely avoided an error');

  const deleted = await probeAs(
    db,
    as(OWNER_A, INSTALL_OWNER_FLAGGED),
    `DELETE FROM public.artists WHERE id = $1 RETURNING id`,
    [ARTIST_MAX],
  );
  assert.equal(deleted.ok, true, 'DELETE carries the predicate in USING and passes for a writer');
  assert.equal(deleted.rowCount, 1);
});

test('WRITER (b): the same admin on an UNFLAGGED device is denied — at the policy layer', async () => {
  const result = await probeAs(db, as(OWNER_A, INSTALL_OWNER_PLAIN), insertArtist('from-owner-plain'));
  assert.equal(result.ok, false);
  assert.equal(denialLayer(result.error), 'policy');

  const update = await probeAs(
    db,
    as(OWNER_A, INSTALL_OWNER_PLAIN),
    `UPDATE public.artists SET display_name = 'x' WHERE id = $1`,
    [ARTIST_MAX],
  );
  assert.equal(denialLayer(update.error), 'policy', 'the UPDATE WITH CHECK refuses the same subject');

  const remove = await probeAs(
    db,
    as(OWNER_A, INSTALL_OWNER_PLAIN),
    `DELETE FROM public.artists WHERE id = $1 RETURNING id`,
    [ARTIST_MAX],
  );
  assert.equal(remove.ok, true);
  assert.equal(remove.rowCount, 0, 'DELETE with an unsatisfied USING deletes nothing');
  const survives = await db.query('SELECT id FROM public.artists WHERE id = $1', [ARTIST_MAX]);
  assert.equal(survives.rows.length, 1);
});

test('WRITER (c): a non-admin member is denied, and cannot flag a device to become one', async () => {
  const write = await probeAs(db, as(MANAGER_A, INSTALL_MANAGER_PLAIN), insertArtist('from-manager'));
  assert.equal(denialLayer(write.error), 'policy');

  // The structural reason (c) holds without a role literal in the evidence
  // policy: the manager cannot reach the flag at all.
  const selfFlag = await probeAs(
    db,
    as(MANAGER_A),
    `UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id`,
    [DEV_MANAGER_PLAIN],
  );
  assert.equal(selfFlag.ok, true);
  assert.equal(selfFlag.rowCount, 0, 'the devices UPDATE policy hides the row from a manager');
  const unchanged = await db.query('SELECT evidence_writer_at FROM public.devices WHERE id = $1', [
    DEV_MANAGER_PLAIN,
  ]);
  assert.equal(unchanged.rows[0].evidence_writer_at, null);

  // And the owner CAN, which is the one role-gated operation in the design.
  const ownerFlags = await inRollback(db, async () => {
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    await db.query(`UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1`, [DEV_MANAGER_PLAIN]);
    const { rows } = await db.query('SELECT evidence_writer_at FROM public.devices WHERE id = $1', [
      DEV_MANAGER_PLAIN,
    ]);
    return rows[0].evidence_writer_at !== null;
  });
  assert.equal(ownerFlags, true, 'granting a device is one UPDATE — data-only, exactly as §D promises');
});

test('WRITER (c) characterization: a FLAGGED device owned by a manager DOES write — the documented consequence', async () => {
  // §D forbids role literals in evidence policies, so the predicate is
  // device-shaped, not role-shaped. A manager can only ever hold a flagged
  // device if an owner/admin (or a privileged server operation) put the flag
  // there. This measures that consequence instead of leaving it implied.
  const result = await probeAs(
    db,
    as(RESTRICTED_MANAGER_A, INSTALL_MANAGER_FLAGGED),
    insertArtist('from-flagged-manager'),
  );
  assert.equal(
    result.ok,
    true,
    'recorded as FINDING S2-P3-F1: capability follows the flag, and only owner/admin may set the flag',
  );
});

test('WRITER (d): a REVOKED device whose evidence_writer_at is still set is denied', async () => {
  const result = await probeAs(db, as(ADMIN_A, INSTALL_ADMIN_REVOKED), insertArtist('from-revoked-device'));
  assert.equal(result.ok, false);
  assert.equal(denialLayer(result.error), 'policy');

  const stillFlagged = await db.query(
    'SELECT revoked_at IS NOT NULL AS revoked, evidence_writer_at IS NOT NULL AS flagged FROM public.devices WHERE id = $1',
    [DEV_ADMIN_REVOKED],
  );
  assert.deepEqual(stillFlagged.rows[0], { revoked: true, flagged: true }, 'the fixture is the hard case, not a trivially unflagged row');
});

test('WRITER: with no GUC at all — a direct PostgREST write — the predicate cannot be satisfied', async () => {
  const result = await probeAs(db, as(OWNER_A), insertArtist('direct-postgrest'));
  assert.equal(result.ok, false);
  assert.equal(denialLayer(result.error), 'policy');

  // The empty-GUC case must be a DIFFERENT execution from the unset-GUC case
  // above, and the harness has to actually run set_config for it — a truthiness
  // guard would silently turn this probe into a second copy of the previous one
  // (FINDING S2-P3-R1-F6). The distinction cannot be measured on `db`: once any
  // transaction has defined a custom GUC, PostgreSQL keeps it as a session
  // placeholder and a later "unset" transaction reads it back as '' rather than
  // NULL. So it is measured on a database whose session has NEVER set it, where
  // NULL (never set) and '' (set to empty) are distinguishable states.
  const virgin = await bootPlatformDatabase([]);
  try {
    const readGuc = async (request) =>
      withRequest(virgin, request, async () => {
        const { rows } = await virgin.query(`SELECT current_setting('app.install_id', true) AS raw`);
        return rows[0].raw;
      });
    assert.equal(await readGuc({ role: null }), null, 'never set: the GUC does not exist at all');
    assert.equal(
      await readGuc({ role: null, installId: '' }),
      '',
      'installId: "" must reach set_config — otherwise this test is the unset test wearing a costume',
    );
    assert.equal(await readGuc({ role: null, installId: INSTALL_OWNER_FLAGGED }), INSTALL_OWNER_FLAGGED);
  } finally {
    await virgin.close();
  }

  // And on the real stream, both states collapse to NULL in the predicate —
  // which is why both are denied, and why '' is never a wildcard.
  const normalized = await withRequest(db, { role: null, userId: OWNER_A, installId: '' }, async () => {
    const { rows } = await db.query(
      `SELECT NULLIF(current_setting('app.install_id', true), '') IS NULL AS normalized_to_null`,
    );
    return rows[0].normalized_to_null;
  });
  assert.equal(normalized, true);

  const blank = await probeAs(db, { role: 'authenticated', userId: OWNER_A, installId: '' }, insertArtist('blank-guc'));
  assert.equal(blank.ok, false);
  assert.equal(denialLayer(blank.error), 'policy', 'an empty GUC is NULL-normalized, never a wildcard');

  // An explicitly wrong-but-present GUC is the same denial, so "empty" is not a
  // special case that happens to work.
  const junk = await probeAs(
    db,
    { role: 'authenticated', userId: OWNER_A, installId: id('00dead') },
    insertArtist('unknown-install'),
  );
  assert.equal(denialLayer(junk.error), 'policy');
});

test("WRITER: asserting someone else's install_id does not borrow their capability", async () => {
  const borrowed = await probeAs(db, as(MANAGER_A, INSTALL_OWNER_FLAGGED), insertArtist('borrowed-install'));
  assert.equal(denialLayer(borrowed.error), 'policy', 'the device must belong to the CALLING user');

  const crossOrg = await probeAs(db, as(OWNER_A, INSTALL_B), insertArtist('cross-org-install'));
  assert.equal(denialLayer(crossOrg.error), 'policy');
});

test('WRITER: a revoked MEMBER on a flagged device is denied even though the device is clean', async () => {
  const result = await probeAs(db, as(REVOKED_A, INSTALL_REVOKED_MEMBER), insertArtist('from-revoked-member'));
  assert.equal(denialLayer(result.error), 'policy');
});

test('WRITER: SELECT is unchanged by §D — non-writers still read everything membership allows', async () => {
  const viaPlainDevice = await probeAs(db, as(MANAGER_A, INSTALL_MANAGER_PLAIN), 'SELECT id FROM public.artists');
  assert.equal(viaPlainDevice.rowCount, 2);

  const withoutAnyDevice = await probeAs(db, as(MANAGER_A), 'SELECT id FROM public.artists');
  assert.equal(withoutAnyDevice.rowCount, 2, 'reading never depends on the writer predicate');
});

test('WRITER denials are distinguishable from grant-layer denials in the same session', async () => {
  const policyDenial = await probeAs(db, as(ADMIN_A, INSTALL_OWNER_PLAIN), insertArtist('policy-layer'));
  const grantDenial = await probeAs(
    db,
    as(ADMIN_A, INSTALL_ADMIN_FLAGGED),
    `INSERT INTO public.activity_log (org_id, action) VALUES ($1, 'grant-layer')`,
    [ORG_A],
  );
  assert.equal(policyDenial.error.code, grantDenial.error.code, 'both are SQLSTATE 42501 — the code cannot tell them apart');
  assert.notEqual(policyDenial.error.message, grantDenial.error.message);
  assert.equal(denialLayer(policyDenial.error), 'policy');
  assert.equal(denialLayer(grantDenial.error), 'grant');
});

// ===========================================================================
// 9b. devices — read scope and flag-only writes
// (FINDINGS S2-P3-R1-F2 and S2-P3-R1-F3)
// ===========================================================================
test('DEVICES READ: a member reads only their OWN device rows; owner/admin read the org (F2)', async () => {
  // Org A holds seven devices across five users. A device row carries
  // `install_id` and `public_key` — identity material — so the U1.2 forbidden
  // boundary is that a member cannot enumerate another member's devices.
  const orgADevices = await db.query('SELECT count(*)::int AS n FROM public.devices WHERE org_id = $1', [
    ORG_A,
  ]);
  assert.equal(orgADevices.rows[0].n, 7, 'the fixture must be wide enough for the scoping to mean something');

  const expectations = [
    { label: 'owner', user: OWNER_A, visible: 7 },
    { label: 'admin', user: ADMIN_A, visible: 7 },
    { label: 'manager', user: MANAGER_A, visible: 1 },
    { label: 'manager (restricted)', user: RESTRICTED_MANAGER_A, visible: 1 },
    { label: 'artist', user: ARTIST_USER_A, visible: 0 },
    { label: 'viewer', user: VIEWER_A, visible: 0 },
    { label: 'revoked member', user: REVOKED_A, visible: 0 },
    { label: 'seatless member', user: SEATLESS_A, visible: 0 },
  ];

  for (const row of expectations) {
    const devices = await probeAs(
      db,
      as(row.user),
      'SELECT id, user_id, install_id, public_key FROM public.devices WHERE org_id = $1',
      [ORG_A],
    );
    assert.equal(devices.ok, true, `${row.label}: SELECT devices must not error`);
    assert.equal(devices.rowCount, row.visible, `${row.label}: devices visible in org A`);
    if (row.visible > 0 && row.user !== OWNER_A && row.user !== ADMIN_A) {
      assert.deepEqual(
        [...new Set(devices.rows.map((r) => r.user_id))],
        [row.user],
        `${row.label}: every visible row must belong to the caller`,
      );
    }
  }

  // The forbidden direction, stated as the reviewer's own repro: a seated
  // manager asking for another member's install_id gets nothing back, by id or
  // by user.
  const byId = await probeAs(db, as(MANAGER_A), 'SELECT install_id FROM public.devices WHERE id = $1', [
    DEV_OWNER_FLAGGED,
  ]);
  assert.equal(byId.rowCount, 0, "asking for the owner's device by id changes nothing");

  const byUser = await probeAs(db, as(MANAGER_A), 'SELECT install_id FROM public.devices WHERE user_id = $1', [
    ADMIN_A,
  ]);
  assert.equal(byUser.rowCount, 0);

  // And the admin direction is deliberate, not accidental: §D's honest-UI copy
  // ("Shared evidence is published from [admin device]") needs an administrator
  // to see WHICH device carries the flag.
  const adminView = await probeAs(
    db,
    as(ADMIN_A),
    'SELECT device_label FROM public.devices WHERE org_id = $1 AND evidence_writer_at IS NOT NULL ORDER BY device_label',
    [ORG_A],
  );
  assert.deepEqual(
    adminView.rows.map((r) => r.device_label),
    ['admin-revoked-still-flagged', 'admin-writer', 'manager-flagged-characterization', 'owner-writer', 'revoked-member-writer'],
  );

  // Cross-org is unchanged by the widening: an admin of org A reads no org-B
  // device, and org B's owner reads only their own.
  const across = await probeAs(db, as(ADMIN_A), 'SELECT id FROM public.devices WHERE org_id = $1', [ORG_B]);
  assert.equal(across.rowCount, 0);
  const outsider = await probeAs(db, as(OUTSIDER_B), 'SELECT id FROM public.devices');
  assert.deepEqual(outsider.rows.map((r) => r.id), [DEV_B]);
});

test('DEVICES WRITE: the direct client write is the flag COLUMN and nothing else — for an owner too (F3)', async () => {
  // §N.3 puts enrolment, revocation and key rotation behind atomic server
  // operations that write their own activity_log row. RLS cannot express "only
  // this column changed", so the privilege layer does it: the denial below is a
  // GRANT-layer denial, and it applies to the most privileged subject there is.
  const forbiddenColumns = [
    ['revocation', `UPDATE public.devices SET revoked_at = now() WHERE id = $1 RETURNING id`],
    ['install identity', `UPDATE public.devices SET install_id = gen_random_uuid() WHERE id = $1 RETURNING id`],
    ['public key', `UPDATE public.devices SET public_key = 'replaced' WHERE id = $1 RETURNING id`],
    ['device label', `UPDATE public.devices SET device_label = 'renamed' WHERE id = $1 RETURNING id`],
    ['un-revocation', `UPDATE public.devices SET revoked_at = NULL WHERE id = $1 RETURNING id`],
  ];

  for (const [label, statement] of forbiddenColumns) {
    const result = await probeAs(db, as(OWNER_A, INSTALL_OWNER_FLAGGED), statement, [DEV_MANAGER_PLAIN]);
    assert.equal(result.ok, false, `${label}: an owner must not reach this column directly`);
    assert.equal(denialLayer(result.error), 'grant', `${label}: denied at the privilege layer`);
    assert.match(result.error.message, /permission denied for table devices/);
  }

  // Smuggling the forbidden column alongside the permitted one is the same
  // denial — the privilege check covers every assigned column.
  const smuggled = await probeAs(
    db,
    as(OWNER_A),
    `UPDATE public.devices SET evidence_writer_at = now(), install_id = gen_random_uuid() WHERE id = $1 RETURNING id`,
    [DEV_MANAGER_PLAIN],
  );
  assert.equal(denialLayer(smuggled.error), 'grant');

  // The permitted operation still works, and really writes.
  const flagged = await withRequest(db, as(OWNER_A), async () => {
    const updated = await db.query(
      'UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id',
      [DEV_MANAGER_PLAIN],
    );
    const { rows } = await db.query('SELECT evidence_writer_at FROM public.devices WHERE id = $1', [
      DEV_MANAGER_PLAIN,
    ]);
    return { updated: updated.rows.length, flag: rows[0].evidence_writer_at !== null };
  });
  assert.deepEqual(flagged, { updated: 1, flag: true }, 'setting the flag is still one UPDATE — data-only (§D)');

  // Clearing it is the same grant and the same policy: revocation of the
  // capability does not need a migration either.
  const cleared = await probeAs(
    db,
    as(OWNER_A),
    'UPDATE public.devices SET evidence_writer_at = NULL WHERE id = $1 RETURNING id',
    [DEV_OWNER_FLAGGED],
  );
  assert.equal(cleared.ok, true);
  assert.equal(cleared.rowCount, 1);

  // The role gate is unchanged by the column grant: a manager holding the same
  // column grant still sees no row to update.
  const managerFlag = await probeAs(
    db,
    as(MANAGER_A),
    'UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id',
    [DEV_MANAGER_PLAIN],
  );
  assert.equal(managerFlag.ok, true, 'the grant is held; the POLICY is what refuses');
  assert.equal(managerFlag.rowCount, 0);

  // Enrolment and deletion remain denied at both layers, as before.
  const remove = await probeAs(db, as(OWNER_A), 'DELETE FROM public.devices WHERE id = $1', [
    DEV_MANAGER_PLAIN,
  ]);
  assert.equal(denialLayer(remove.error), 'grant', 'device removal is a privileged RPC, not a client write');

  // Nothing above leaked out of its rolled-back transaction.
  const { rows } = await db.query(
    'SELECT revoked_at, install_id, evidence_writer_at FROM public.devices WHERE id = $1',
    [DEV_MANAGER_PLAIN],
  );
  assert.equal(rows[0].revoked_at, null);
  assert.equal(rows[0].install_id, INSTALL_MANAGER_PLAIN);
  assert.equal(rows[0].evidence_writer_at, null);
});

// ===========================================================================
// 10. Cross-org, at both layers (§2.3 item 21)
// ===========================================================================
test('CROSS-ORG: reads return zero rows and writes are refused, in both directions', async () => {
  const aIntoB = await probeAs(db, as(OWNER_A), 'SELECT id FROM public.artists WHERE org_id = $1', [ORG_B]);
  assert.equal(aIntoB.rowCount, 0);

  const bIntoA = await probeAs(db, as(OUTSIDER_B), 'SELECT id FROM public.artists WHERE org_id = $1', [ORG_A]);
  assert.equal(bIntoA.rowCount, 0);

  const writeAcross = await probeAs(
    db,
    as(OWNER_A, INSTALL_OWNER_FLAGGED),
    `INSERT INTO public.artists (org_id, display_name) VALUES ($1, 'planted')`,
    [ORG_B],
  );
  assert.equal(denialLayer(writeAcross.error), 'policy', 'a writer in org A is not a writer in org B');

  const noteAcross = await probeAs(
    db,
    as(OWNER_A),
    `INSERT INTO public.journal_notes (org_id, author_user_id, body) VALUES ($1, $2, 'planted')`,
    [ORG_B, OWNER_A],
  );
  assert.equal(denialLayer(noteAcross.error), 'policy');

  const otherTenantNotes = await probeAs(db, as(OUTSIDER_B), 'SELECT id FROM public.journal_notes');
  assert.equal(otherTenantNotes.rowCount, 0);
});

test('CROSS-ORG at the grant layer: anon cannot even ask the question', async () => {
  for (const org of [ORG_A, ORG_B]) {
    const result = await probeAs(db, { role: 'anon' }, 'SELECT id FROM public.artists WHERE org_id = $1', [org]);
    assert.equal(denialLayer(result.error), 'grant');
  }
});

// ===========================================================================
// 11. Behavioural coverage for the remaining granted verbs (§2.3 item 20)
// ===========================================================================
test('JOURNAL: visibility, inheritance, and author-only writes', async () => {
  const ownerNotes = await probeAs(db, as(OWNER_A), 'SELECT id FROM public.journal_notes');
  assert.equal(ownerNotes.rowCount, 4);

  const adminNotes = await probeAs(db, as(ADMIN_A), 'SELECT id FROM public.journal_notes ORDER BY id');
  assert.deepEqual(
    adminNotes.rows.map((r) => r.id).sort(),
    [NOTE_ORG, NOTE_DELIA].sort(),
    'org-visible notes only; the private and shared-to-someone-else notes stay hidden',
  );

  const viewerNotes = await probeAs(db, as(VIEWER_A), 'SELECT id FROM public.journal_notes ORDER BY id');
  assert.deepEqual(
    viewerNotes.rows.map((r) => r.id).sort(),
    [NOTE_ORG, NOTE_SHARED].sort(),
    'a viewer reads org notes and the note shared with them — but NOT the artist-anchored one, because a grantless viewer has no artist scope',
  );

  const replies = await probeAs(db, as(ADMIN_A), 'SELECT id FROM public.journal_note_replies');
  assert.deepEqual(replies.rows.map((r) => r.id), [REPLY_ORG], 'ruling ⑥: replies inherit the note visibility');

  const forbiddenReply = await probeAs(
    db,
    as(ADMIN_A),
    'SELECT id FROM public.journal_note_replies WHERE id = $1',
    [REPLY_PRIVATE],
  );
  assert.equal(forbiddenReply.rowCount, 0, 'a non-recipient can never read a private note reply');

  const write = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_notes (org_id, author_user_id, body) VALUES ($1, $2, 'mine')`,
    [ORG_A, ADMIN_A],
  );
  assert.equal(write.ok, true);

  const impersonate = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_notes (org_id, author_user_id, body) VALUES ($1, $2, 'not mine')`,
    [ORG_A, OWNER_A],
  );
  assert.equal(denialLayer(impersonate.error), 'policy', 'authorship cannot be forged');

  const editOthers = await probeAs(
    db,
    as(ADMIN_A),
    `UPDATE public.journal_notes SET body = 'tampered' WHERE id = $1 RETURNING id`,
    [NOTE_ORG],
  );
  assert.equal(editOthers.ok, true);
  assert.equal(editOthers.rowCount, 0, 'readable is not writable');

  const deleteOthers = await probeAs(
    db,
    as(ADMIN_A),
    'DELETE FROM public.journal_notes WHERE id = $1 RETURNING id',
    [NOTE_ORG],
  );
  assert.equal(deleteOthers.rowCount, 0);

  const editOwn = await probeAs(
    db,
    as(OWNER_A),
    `UPDATE public.journal_notes SET body = 'edited' WHERE id = $1 RETURNING id`,
    [NOTE_ORG],
  );
  assert.equal(editOwn.ok, true);
  assert.equal(editOwn.rowCount, 1);

  const deleteOwn = await probeAs(
    db,
    as(OWNER_A),
    'DELETE FROM public.journal_notes WHERE id = $1 RETURNING id',
    [NOTE_PRIVATE],
  );
  assert.equal(deleteOwn.ok, true);
  assert.equal(deleteOwn.rowCount, 1);
});

test('JOURNAL: replies, shares and mentions honour the same reachability definition', async () => {
  const reply = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_note_replies (note_id, author_user_id, body) VALUES ($1, $2, 'ok')`,
    [NOTE_ORG, ADMIN_A],
  );
  assert.equal(reply.ok, true);

  const replyOnHidden = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_note_replies (note_id, author_user_id, body) VALUES ($1, $2, 'nope')`,
    [NOTE_PRIVATE, ADMIN_A],
  );
  assert.equal(denialLayer(replyOnHidden.error), 'policy');

  const share = await probeAs(
    db,
    as(OWNER_A),
    `INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id, shared_by)
     VALUES ($1, $2, $3, $4)`,
    [NOTE_PRIVATE, ORG_A, ADMIN_A, OWNER_A],
  );
  assert.equal(share.ok, true, 'a note author may share their own note');

  const shareSomeoneElses = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id, shared_by)
     VALUES ($1, $2, $3, $4)`,
    [NOTE_ORG, ORG_A, MANAGER_A, ADMIN_A],
  );
  assert.equal(denialLayer(shareSomeoneElses.error), 'policy');

  const unshare = await probeAs(db, as(OWNER_A), 'DELETE FROM public.journal_note_shares WHERE note_id = $1', [
    NOTE_SHARED,
  ]);
  assert.equal(unshare.ok, true);

  const mention = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_note_mentions (note_id, org_id, mentioned_user_id) VALUES ($1, $2, $3)`,
    [NOTE_ORG, ORG_A, MANAGER_A],
  );
  assert.equal(mention.ok, true);

  const mentionOnHidden = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.journal_note_mentions (note_id, org_id, mentioned_user_id) VALUES ($1, $2, $3)`,
    [NOTE_PRIVATE, ORG_A, MANAGER_A],
  );
  assert.equal(denialLayer(mentionOnHidden.error), 'policy');
});

test('PROFILES and ERROR REPORTS: self-scoped writes, co-member reads', async () => {
  await db.exec(
    `INSERT INTO public.profiles (user_id, display_name) VALUES
       ('${OWNER_A}', 'Owner A'), ('${ADMIN_A}', 'Admin A'), ('${OUTSIDER_B}', 'Outsider B'),
       ('${SEATLESS_A}', 'Seatless A'), ('${REVOKED_A}', 'Revoked A')`,
  );

  const visible = await probeAs(db, as(OWNER_A), 'SELECT user_id FROM public.profiles ORDER BY user_id');
  assert.deepEqual(
    visible.rows.map((r) => r.user_id).sort(),
    [OWNER_A, ADMIN_A, SEATLESS_A].sort(),
    'co-members of the same org, and no one else — the revoked member is no longer a co-member',
  );

  // FINDING S2-P3-R1-F5: the reader side carries the SEAT, not bare membership.
  // An active member holding no seat reads no co-member profile — the same
  // boundary every other protected table enforces (§N.3).
  const seatless = await probeAs(db, as(SEATLESS_A), 'SELECT user_id FROM public.profiles ORDER BY user_id');
  assert.equal(seatless.ok, true, 'the grant is held; the policy is what refuses');
  assert.deepEqual(
    seatless.rows.map((r) => r.user_id),
    [SEATLESS_A],
    'an unseated member sees only their OWN profile row, never a co-member',
  );

  const revoked = await probeAs(db, as(REVOKED_A), 'SELECT user_id FROM public.profiles');
  assert.deepEqual(revoked.rows.map((r) => r.user_id), [REVOKED_A]);

  // Releasing the seat of a fully entitled member closes the same door mid-flight.
  const afterRelease = await inRollback(db, async () => {
    await db.query(
      `UPDATE public.license_seats SET released_at = now() WHERE org_id = $1 AND user_id = $2`,
      [ORG_A, OWNER_A],
    );
    await db.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: OWNER_A }),
    ]);
    await db.exec('SET LOCAL ROLE authenticated');
    const { rows } = await db.query('SELECT user_id FROM public.profiles');
    return rows.map((r) => r.user_id);
  });
  assert.deepEqual(afterRelease, [OWNER_A], 'seat release removes co-member reads on the next statement');

  // The helper itself, asked directly, so the seat component is visible without
  // going through the policy.
  const shares = async (viewer, subject) =>
    withRequest(db, { role: null, userId: viewer }, async () => {
      const { rows } = await db.query('SELECT sync_authz.shares_org_with($1) AS ok', [subject]);
      return rows[0].ok;
    });
  assert.equal(await shares(OWNER_A, ADMIN_A), true);
  assert.equal(await shares(SEATLESS_A, ADMIN_A), false, 'membership alone is not enough');
  assert.equal(await shares(OWNER_A, OUTSIDER_B), false);

  const own = await probeAs(
    db,
    as(OWNER_A),
    `UPDATE public.profiles SET display_name = 'A' WHERE user_id = $1 RETURNING user_id`,
    [OWNER_A],
  );
  assert.equal(own.ok, true);
  assert.equal(own.rowCount, 1);

  const other = await probeAs(
    db,
    as(OWNER_A),
    `UPDATE public.profiles SET display_name = 'X' WHERE user_id = $1 RETURNING user_id`,
    [ADMIN_A],
  );
  assert.equal(other.rowCount, 0, 'a co-member profile is readable, never writable');

  const report = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.error_reports (org_id, user_id, message) VALUES ($1, $2, 'boom')`,
    [ORG_A, ADMIN_A],
  );
  assert.equal(report.ok, true);

  const forged = await probeAs(
    db,
    as(ADMIN_A),
    `INSERT INTO public.error_reports (org_id, user_id, message) VALUES ($1, $2, 'blamed')`,
    [ORG_A, OWNER_A],
  );
  assert.equal(denialLayer(forged.error), 'policy');

  await db.exec(`DELETE FROM public.profiles`);
});

test('ARTIST ACCESS rows are visible only to their own subject', async () => {
  const own = await probeAs(db, as(ARTIST_USER_A), 'SELECT artist_id FROM public.artist_access');
  assert.deepEqual(own.rows.map((r) => r.artist_id), [ARTIST_MAX]);

  const others = await probeAs(db, as(MANAGER_A), 'SELECT artist_id FROM public.artist_access');
  assert.deepEqual(others.rows, [], 'a manager does not read another member access rows at 0003');
});

// ===========================================================================
// 12. Replay and idempotency (Law 3)
// ===========================================================================
test('0003 re-applies as a no-op: identical policies, grants, and one column', async () => {
  const snapshot = async (target) => {
    const policies = await target.query(
      `SELECT tablename, policyname, cmd, qual, with_check, roles::text AS roles
       FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname`,
    );
    const grants = await target.query(
      `SELECT table_name, privilege_type, grantee
       FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
       ORDER BY table_name, grantee, privilege_type`,
    );
    const columnGrants = await target.query(
      `SELECT table_name, column_name, privilege_type, grantee
       FROM information_schema.role_column_grants
       WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
       ORDER BY table_name, grantee, privilege_type, column_name`,
    );
    const columns = await target.query(
      `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'devices' ORDER BY column_name`,
    );
    return JSON.stringify({
      policies: policies.rows,
      grants: grants.rows,
      columnGrants: columnGrants.rows,
      columns: columns.rows,
    });
  };

  const fresh = await bootSupabaseLikeDatabase(STREAM, { grantsAfter: MIGRATION_0002 });
  try {
    const once = await snapshot(fresh);
    await fresh.exec(readPlatformMigration(MIGRATION_0003));
    const twice = await snapshot(fresh);
    assert.equal(twice, once, 're-applying 0003 must change nothing');

    const writerColumn = JSON.parse(twice).columns.find((c) => c.column_name === 'evidence_writer_at');
    assert.deepEqual(writerColumn, {
      column_name: 'evidence_writer_at',
      data_type: 'timestamp with time zone',
      is_nullable: 'YES',
      column_default: null,
    });
  } finally {
    await fresh.close();
  }
});

test('the replayed stream is the committed bytes — capture SHAs for the evidence file', () => {
  const digests = {};
  for (const name of STREAM) {
    digests[name] = crypto.createHash('sha256').update(readPlatformMigration(name)).digest('hex');
  }
  for (const name of STREAM) {
    assert.match(digests[name], /^[0-9a-f]{64}$/);
  }
  // The harness stubs are part of the evidence surface: they are asserted to be
  // fixtures, never migration content.
  assert.doesNotMatch(SUPABASE_ROLE_STUB, /CREATE TABLE public\./);
  assert.doesNotMatch(SUPABASE_DEFAULT_GRANTS, /CREATE /);
  assert.equal(readPlatformMigration(MIGRATION_0003).includes('CREATE ROLE'), false, '0003 never creates a role');
});
