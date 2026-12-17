'use strict';

// ---------------------------------------------------------------------------
// Platform migration CHECK FILES, run against the real migration chain.
//
// supabase/platform-migration-checks/NNNN_*_checks.sql are the scripts the
// orchestrator runs on sa-staging right after applying migration NNNN (as
// postgres, via the Supabase MCP execute_sql). Each is ONE transaction that
// ends in ROLLBACK and SELECTs 'NNNN CHECKS PASSED' on success.
//
// This test replays the stream exactly as the staging apply plan does, on a
// fresh in-memory PGlite (same auth / storage / role stubs as the 0011-0014
// tests): apply 0001-0010, run the 0010 checks; apply 0011, run its checks;
// ... through 0015. After every check run it proves the script left nothing
// behind (row counts unchanged, no open transaction). It also pins:
//   * the negative order: 0012 refuses to apply on 0001-0010 (no 0011), and
//     leaves no lease table behind;
//   * every check file fails closed on a database WITHOUT its migration;
//   * which earlier check files stay valid on 0001-0015 (0012-0014) and which
//     are superseded (0010 by 0011, 0011 by 0013) -- the README says so;
//   * every check file is pure ASCII, opens one transaction and only ever
//     ROLLs it BACK (no COMMIT anywhere).
//
// No real Supabase project is contacted.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./helpers/pglite-replay.js');

const CHECK_DIR = path.join(H.REPO_ROOT, 'supabase', 'platform-migration-checks');
const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed

const MIGRATIONS = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
  '0012_capture_leases.sql', '0013_service_editions.sql', '0014_structural_changes.sql',
  '0015_sync_safety.sql',
];
const CHECKS = {
  '0010': '0010_editions_checks.sql',
  '0011': '0011_editions_fixes_checks.sql',
  '0012': '0012_capture_leases_checks.sql',
  '0013': '0013_service_editions_checks.sql',
  '0014': '0014_structural_changes_checks.sql',
  '0015': '0015_sync_safety_checks.sql',
};
const upTo = (nnnn) => MIGRATIONS.filter((f) => f.slice(0, 4) <= nnnn);

// Supabase owns auth.users / storage; these are fixture stubs with the columns
// the check files insert (id, email, email_confirmed_at, aud, role).
const AUTH_STUB = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, aud text, role text);
`;
const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;

async function bootEmpty() {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(AUTH_STUB);
  await db.exec(H.SUPABASE_ROLE_STUB);
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;');
  await db.query("INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, 'owner@example.invalid', now())", [OWNER]);
  await db.exec(STORAGE_STUB);
  return db;
}

async function applyMigration(db, file) {
  await db.exec(H.readPlatformMigration(file));
  if (file === '0002_tenant_integrity_invitations.sql') await db.exec(H.SUPABASE_DEFAULT_GRANTS);
  if (file === '0006_inapp_identity.sql') {
    await db.exec(fs.readFileSync(path.join(H.REPO_ROOT, 'supabase/provisioning/staging-owner-allowlist-seed.sql'), 'utf8'));
  }
}

async function boot(files) {
  const db = await bootEmpty();
  for (const f of files) await applyMigration(db, f);
  return db;
}

const readCheck = (nnnn) => fs.readFileSync(path.join(CHECK_DIR, CHECKS[nnnn]), 'utf8');

// Row counts of every table a check file seeds or a check RPC writes.
async function footprint(db) {
  const rels = ['auth.users', 'public.orgs', 'public.org_members', 'public.devices', 'public.artists',
    'public.edition_heads', 'public.edition_log', 'public.capture_leases', 'public.capture_lease_log',
    'public.bundle_commits', 'public.bundle_cancels', 'public.device_health', 'public.client_errors',
    'public.diag_bundles', 'public.sync_counts', 'public.org_sync_flags'];
  const out = {};
  for (const r of rels) {
    const exists = (await db.query('SELECT to_regclass($1) IS NOT NULL AS e', [r])).rows[0].e;
    out[r] = exists ? Number((await db.query(`SELECT count(*)::int AS n FROM ${r}`)).rows[0].n) : null;
  }
  return out;
}

// Run one check file the way execute_sql does (the whole text at once).
// Resolves { ok, error }. A failing script leaves the session in an aborted
// transaction, so ROLLBACK is issued exactly as the file headers instruct.
async function runCheck(db, nnnn) {
  const before = await footprint(db);
  let ok = false;
  let error = null;
  try {
    const results = await db.exec(readCheck(nnnn));
    ok = results.some((r) => (r.rows || []).some((row) => row.result === `${nnnn} CHECKS PASSED`));
    if (!ok) error = 'no PASSED row';
  } catch (e) {
    error = String(e.message);
    await db.exec('ROLLBACK').catch(() => {});
  }
  const after = await footprint(db);
  assert.deepEqual(after, before, `${CHECKS[nnnn]} left rows behind (it must roll back)`);
  // Not inside a transaction any more: a fresh BEGIN/ROLLBACK pair is clean.
  await db.exec('BEGIN; ROLLBACK;');
  return { ok, error };
}

test('every check file is pure ASCII, one BEGIN ... ROLLBACK transaction, and never COMMITs', () => {
  for (const nnnn of Object.keys(CHECKS)) {
    const sql = readCheck(nnnn);
    assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(sql), `${CHECKS[nnnn]} is not pure ASCII`);
    // Comments and string literals out, so only executable SQL is inspected.
    const code = sql.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''");
    assert.equal((code.match(/^\s*BEGIN\s*;/gim) || []).length, 1, `${CHECKS[nnnn]} must open exactly one transaction`);
    assert.ok(/ROLLBACK\s*;\s*$/.test(code), `${CHECKS[nnnn]} must end in ROLLBACK`);
    assert.ok(!/\bCOMMIT\b|\bEND\s+TRANSACTION\b|\bRELEASE\s+SAVEPOINT\b/i.test(code), `${CHECKS[nnnn]} must never commit`);
    assert.ok(sql.includes(`SELECT '${nnnn} CHECKS PASSED' AS result;`), `${CHECKS[nnnn]} must report '${nnnn} CHECKS PASSED'`);
  }
});

test('staging apply plan: 0001-0015 in order on a fresh database, each check file green right after its migration', async () => {
  const db = await bootEmpty();
  const plan = [];
  for (const file of MIGRATIONS) {
    await applyMigration(db, file);
    const nnnn = file.slice(0, 4);
    if (CHECKS[nnnn]) {
      const r = await runCheck(db, nnnn);
      assert.equal(r.ok, true, `${CHECKS[nnnn]} after ${file}: ${r.error}`);
      plan.push(`${file} -> ${CHECKS[nnnn]}`);
    }
  }
  assert.deepEqual(plan, [
    '0010_editions.sql -> 0010_editions_checks.sql',
    '0011_editions_fixes.sql -> 0011_editions_fixes_checks.sql',
    '0012_capture_leases.sql -> 0012_capture_leases_checks.sql',
    '0013_service_editions.sql -> 0013_service_editions_checks.sql',
    '0014_structural_changes.sql -> 0014_structural_changes_checks.sql',
    '0015_sync_safety.sql -> 0015_sync_safety_checks.sql',
  ]);

  // On the finished 0001-0015 database: the lease, service-edition, bundle and safety checks
  // stay valid (re-runnable any time); 0014 re-runs green.
  for (const nnnn of ['0012', '0013', '0014', '0015']) {
    const r = await runCheck(db, nnnn);
    assert.equal(r.ok, true, `${CHECKS[nnnn]} re-run on 0001-0015: ${r.error}`);
  }
  // Superseded, as the README records: 0010's script commits object paths and
  // hashes 0011 refuses; 0011's C05 expects writer_active=false after a
  // demotion, but 0013 judges a snapshotted head at commit time (review 5 F3).
  const c10 = await runCheck(db, '0010');
  assert.equal(c10.ok, false, '0010 checks are superseded after 0011');
  const c11 = await runCheck(db, '0011');
  assert.equal(c11.ok, false, '0011 checks are superseded after 0013');
  assert.match(c11.error, /C05 FAIL/);
});

test('negative order: 0012 refuses to apply without 0011 and leaves nothing behind', async () => {
  const db = await boot(upTo('0010'));
  await assert.rejects(db.exec(H.readPlatformMigration('0012_capture_leases.sql')),
    /0012 precondition failed: .*apply 0011 first/);
  const t = (await db.query("SELECT to_regclass('public.capture_leases') AS a, to_regclass('public.capture_lease_log') AS b")).rows[0];
  assert.equal(t.a, null);
  assert.equal(t.b, null);
  const f = (await db.query("SELECT to_regprocedure('sync_authz.is_streaming_role(public.org_role)') AS f")).rows[0];
  assert.equal(f.f, null);
  // ... and 0011 then 0012 applies cleanly on the same database.
  await applyMigration(db, '0011_editions_fixes.sql');
  await applyMigration(db, '0012_capture_leases.sql');
  const r = await runCheck(db, '0012');
  assert.equal(r.ok, true, r.error);
});

test('each check file fails closed on a database that lacks its migration', async () => {
  const cases = [['0012', '0011', /S01 FAIL/], ['0013', '0012', /S01 FAIL/], ['0014', '0013', /S01 FAIL/], ['0015', '0014', /S01 FAIL/]];
  for (const [nnnn, last, re] of cases) {
    const db = await boot(upTo(last));
    const r = await runCheck(db, nnnn);
    assert.equal(r.ok, false, `${CHECKS[nnnn]} passed on 0001-${last}`);
    assert.match(r.error, re, `${CHECKS[nnnn]} on 0001-${last}: ${r.error}`);
  }
});

// A check file is only worth running if it goes red when the migration
// regresses. Each mutation re-applies one migration (they are idempotent)
// with one rule broken, on a database that otherwise passes.
test('the check files catch regressions: viewer streaming, a longer lease cap, service heads in the v1 feed, bundles by a non-writer, no health throttle', async () => {
  const mutate = (file, from, to) => {
    const sql = H.readPlatformMigration(file);
    assert.ok(sql.includes(from), `mutation anchor missing in ${file}: ${from}`);
    return sql.split(from).join(to);
  };
  const cases = [
    ['0012', '0012_capture_leases.sql', "SELECT coalesce(p_role IN ('owner', 'admin', 'manager'), false);",
      "SELECT coalesce(p_role IN ('owner', 'admin', 'manager', 'viewer'), false);", /S05 FAIL/],
    ['0012', '0012_capture_leases.sql', "hard_expires_at = v_now + interval '45 minutes'",
      "hard_expires_at = v_now + interval '50 minutes'", /S07 FAIL/],
    ['0013', '0013_service_editions.sql',
      "    AND NOT sync_authz.edition_partition_is_suffixed(h.partition_key)\n    AND sync_authz.can_read_edition_scope(h.org_id, h.artist_id)\n  ORDER BY h.committed_at, h.partition_key;\nEND\n$$;\n\nCOMMENT ON FUNCTION public.edition_heads_since(",
      "    AND sync_authz.can_read_edition_scope(h.org_id, h.artist_id)\n  ORDER BY h.committed_at, h.partition_key;\nEND\n$$;\n\nCOMMENT ON FUNCTION public.edition_heads_since(", /C09 FAIL/],
    ['0014', '0014_structural_changes.sql', '    AND d.evidence_writer_at IS NOT NULL\n    AND d.public_key IS NOT NULL\n',
      '    AND d.public_key IS NOT NULL\n', /C04 FAIL/],
    ['0015', '0015_sync_safety.sql', "IF NOT v_event AND v_old.updated_at > v_now - interval '10 minutes' THEN",
      'IF false THEN', /C02 FAIL/],
  ];
  for (const [nnnn, file, from, to, re] of cases) {
    const db = await boot(upTo(nnnn));
    assert.equal((await runCheck(db, nnnn)).ok, true, `${CHECKS[nnnn]} must pass before the mutation`);
    await db.exec(mutate(file, from, to));
    const r = await runCheck(db, nnnn);
    assert.equal(r.ok, false, `${CHECKS[nnnn]} missed the mutation ${to.trim().slice(0, 60)}`);
    assert.match(r.error, re);
  }
});
