'use strict';

// Migration 0006 — in-app cloud identity, REPLAYED rather than read.
//
// No Postgres server exists in this environment, so 0001-0006 are applied to an
// in-memory PGlite through the shared harness and the two RPCs are then CALLED
// as simulated API requests. Everything below is executed behaviour, not a
// static assertion about SQL text: the difference matters most for exactly this
// file, because a SECURITY DEFINER function that writes tables no client may
// touch is the one shape where "it looks right" and "it is right" come apart.
//
// THE HARNESS CAVEAT, repeated from tests/helpers/pglite-replay.js: `auth.users`
// and `auth.uid()` are FIXTURE STUBS, and a GUC is not a JWT. These tests prove
// that the RPCs resolve authority from DATABASE STATE; they cannot prove
// anything about token issuance, signature validation or expiry.
//
// Coverage map to the brief:
//   R2   guard order, the allowlist, the atomic ceremony incl. license_seats,
//        the default-writer rule, idempotent same-key re-enrol
//   R11  install_id is globally unique; a cross-org claim is a TYPED refusal
//   R14  two new activity_log actions, written in the same transaction
//   R15  mutants (c) taken install_id and (d) non-allowlisted bootstrap
//   TEST/4 the RLS / authorization probe set, run locally before the director
//        runs the same shapes against staging

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  bootSupabaseLikeDatabase,
  readPlatformMigration,
  probeAs,
} = require('./helpers/pglite-replay.js');

const MIGRATION_0001 = '0001_team_platform_foundation.sql';
const MIGRATION_0002 = '0002_tenant_integrity_invitations.sql';
const MIGRATION_0003 = '0003_grants_policies_role_enforcement.sql';
const MIGRATION_0004 = '0004_sync_envelope_observations.sql';
const MIGRATION_0005 = '0005_ingest_receipts_push.sql';
const MIGRATION_0006 = '0006_inapp_identity.sql';
const STREAM_0005 = [MIGRATION_0001, MIGRATION_0002, MIGRATION_0003, MIGRATION_0004, MIGRATION_0005];

// The seeded owner uid — the ONE row the PROVISIONING STEP puts in the
// allowlist. Since 2026-08-09 (SD-21/SD-49, FU-SY-7) the seed is NOT part of
// 0006: it was extracted to supabase/provisioning/staging-owner-allowlist-seed.sql
// and is applied as a distinct director-performed step after 0006. This harness
// mirrors that two-step reality in boot().
const OWNER = '00000000-0000-4000-8000-00000000a11c';
const PROVISIONING_SEED_PATH = require('node:path').join(
  __dirname, '..', 'supabase', 'provisioning', 'staging-owner-allowlist-seed.sql'
);
function readProvisioningSeed() {
  return require('node:fs').readFileSync(PROVISIONING_SEED_PATH, 'utf8');
}
// A self-signed-up stranger. Public signup is ENABLED on the target project, so
// this account is not hypothetical: it is what the allowlist exists to refuse.
const STRANGER = 'f281575d-1772-4942-b7d6-6451e49c26a9';

const INSTALL_A = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_B = 'c187774f-2ad3-45f9-b50b-a15eaa1008e9';
const INSTALL_C = 'aaaaaaaa-2ad3-45f9-b50b-a15eaa1008e9';

async function boot({ users = [OWNER, STRANGER], apply0006 = true } = {}) {
  const db = await bootSupabaseLikeDatabase(STREAM_0005, { grantsAfter: MIGRATION_0002 });
  for (const id of users) {
    await db.query('INSERT INTO auth.users (id) VALUES ($1)', [id]);
  }
  if (apply0006) {
    await db.exec(readPlatformMigration(MIGRATION_0006));
    // The real apply sequence is 0006 THEN the one-time provisioning seed
    // (see the SEED EXTRACTED note in 0006). Tests that need the pre-seed
    // fail-closed state boot with apply0006:false and apply 0006 by hand.
    await db.exec(readProvisioningSeed());
  }
  return db;
}

// Call an RPC as a real API request and COMMIT, so a later call in a new
// transaction sees the committed state. `SET ROLE` is reset explicitly.
async function callCommitted(db, { userId, sql, params = [] }) {
  await db.query('SELECT set_config($1, $2, false)', ['request.jwt.claims', JSON.stringify({ sub: userId })]);
  await db.exec('SET ROLE authenticated');
  try {
    const res = await db.query(sql, params);
    return res.rows[0] ? res.rows[0].r : null;
  } finally {
    await db.exec('RESET ROLE');
    await db.query('SELECT set_config($1, $2, false)', ['request.jwt.claims', '']);
  }
}

async function bootstrapAs(db, userId, name, slug = null) {
  return callCommitted(db, {
    userId,
    sql: 'SELECT public.org_bootstrap($1, $2) AS r',
    params: [name, slug],
  });
}

async function enrolAs(db, userId, orgId, installId, label) {
  return callCommitted(db, {
    userId,
    sql: 'SELECT public.device_enroll($1, $2, $3) AS r',
    params: [orgId, installId, label],
  });
}

// ---------------------------------------------------------------------------
// Preconditions and idempotence
// ---------------------------------------------------------------------------

test('0006 applies onto the 0001-0005 stream, and applies again as a strict no-op', async () => {
  const db = await boot();
  // A second application must not error and must not duplicate the seed.
  await db.exec(readPlatformMigration(MIGRATION_0006));
  // …and the SEED itself must be re-appliable, which is a separate claim now
  // that the INSERT lives in supabase/provisioning/staging-owner-allowlist-seed.sql
  // rather than inside 0006. Re-applying 0006 alone no longer executes any
  // INSERT at all, so without this second `exec` the count below is trivially 1
  // and the seed's own `WHERE NOT EXISTS` guard is never exercised — deleting
  // that guard left this file fully green. `boot()` applied the seed once; this
  // is the second application, and it is the one the assertion is about.
  await db.exec(readProvisioningSeed());
  const seed = await db.query('SELECT count(*)::int AS c FROM sync_authz.bootstrap_allowlist');
  assert.equal(seed.rows[0].c, 1, 'the allowlist seed is INSERT ... WHERE NOT EXISTS, not an append');
  await db.close();
});

test('0006 REFUSES to apply without 0003 — the helpers it authorizes against would be absent', async () => {
  const bare = await bootSupabaseLikeDatabase([MIGRATION_0001, MIGRATION_0002], {
    grantsAfter: MIGRATION_0001,
  });
  await bare.query('INSERT INTO auth.users (id) VALUES ($1)', [OWNER]);
  await assert.rejects(
    () => bare.exec(readPlatformMigration(MIGRATION_0006)),
    /migration 0006 precondition failed/,
  );
  await bare.close();
});

// GREEN-ASSERTION EDIT (FU-SY-7, 2026-08-09): this test previously asserted
// 0006 itself ABORTS when the seeded owner is absent. The seed was extracted
// to the provisioning file (SD-21/SD-49), so the honest post-extraction pair
// is: (a) 0006 applies cleanly with an EMPTY allowlist and org_bootstrap
// refuses every caller — fail-closed, callable, useless-by-design until
// provisioned; (b) the PROVISIONING step is the one that refuses loudly when
// the owner auth user is absent.
test('0006 without provisioning applies cleanly, leaves the allowlist EMPTY, and org_bootstrap refuses every caller', async () => {
  const db = await bootSupabaseLikeDatabase(STREAM_0005, { grantsAfter: MIGRATION_0002 });
  await db.query('INSERT INTO auth.users (id) VALUES ($1)', [STRANGER]);
  await db.exec(readPlatformMigration(MIGRATION_0006));
  const seed = await db.query('SELECT count(*)::int AS c FROM sync_authz.bootstrap_allowlist');
  assert.equal(seed.rows[0].c, 0);
  await assert.rejects(
    () => callCommitted(db, {
      userId: STRANGER,
      sql: "SELECT public.org_bootstrap('Refused Org')",
    }),
    /E_ORG_BOOTSTRAP_FORBIDDEN/,
  );
  await db.close();
});

test('the PROVISIONING seed REFUSES when the owner auth user is absent — a silently empty allowlist would refuse every caller', async () => {
  const db = await bootSupabaseLikeDatabase(STREAM_0005, { grantsAfter: MIGRATION_0002 });
  await db.query('INSERT INTO auth.users (id) VALUES ($1)', [STRANGER]);
  await db.exec(readPlatformMigration(MIGRATION_0006));
  await assert.rejects(
    () => db.exec(readProvisioningSeed()),
    /provisioning seed failed/,
  );
  await db.close();
});

// ---------------------------------------------------------------------------
// MUTANTS ON THE MIGRATION ITSELF
//
// The two properties a reviewer is most likely to take on trust, mutated to
// prove the file catches them rather than merely claiming them.
// ---------------------------------------------------------------------------

test('MUTANT: removing the explicit GRANT EXECUTE ABORTS the apply — the uncallable-RPC trap is caught in the file', async () => {
  const db = await bootSupabaseLikeDatabase(STREAM_0005, { grantsAfter: MIGRATION_0002 });
  await db.query('INSERT INTO auth.users (id) VALUES ($1)', [OWNER]);

  const original = readPlatformMigration(MIGRATION_0006);
  const needle = 'GRANT EXECUTE ON FUNCTION public.org_bootstrap(text, text) TO authenticated;';
  assert.ok(original.includes(needle), 'the grant this mutant removes must still exist to remove');

  await assert.rejects(
    () => db.exec(original.replace(needle, '')),
    /authenticated holds no EXECUTE on public\.org_bootstrap/,
    'without its own grant the RPC would exist, be correct, and be completely uncallable — the file must refuse to leave it that way',
  );
  await db.close();
});

test('MUTANT: removing the allowlist gate lets a STRANGER bootstrap — proving the (d) probe is not vacuous', async () => {
  const db = await bootSupabaseLikeDatabase(STREAM_0005, { grantsAfter: MIGRATION_0002 });
  await db.query('INSERT INTO auth.users (id) VALUES ($1), ($2)', [OWNER, STRANGER]);

  const original = readPlatformMigration(MIGRATION_0006);
  const gate = 'IF NOT sync_authz.may_bootstrap_org() THEN';
  assert.ok(original.includes(gate));
  await db.exec(original.replace(gate, 'IF false THEN'));

  const opened = await probeAs(db, { role: 'authenticated', userId: STRANGER },
    "SELECT public.org_bootstrap('Squatter Org')");
  assert.equal(opened.ok, true,
    'with the gate removed a self-signed-up stranger CAN mint an org — which is exactly what the gate prevents, and why the (d) test means something');
  await db.close();
});

// ---------------------------------------------------------------------------
// R15 mutant (d) — bootstrap by a non-allowlisted uid
// ---------------------------------------------------------------------------

test('MUTANT (d): bootstrap by a NON-ALLOWLISTED uid is insufficient_privilege, and writes nothing', async () => {
  const db = await boot();
  const before = await db.query('SELECT count(*)::int AS c FROM public.orgs');

  const refused = await probeAs(db, { role: 'authenticated', userId: STRANGER },
    "SELECT public.org_bootstrap('Squatter Org')");
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, '42501', 'insufficient_privilege');
  assert.match(refused.error.message, /E_ORG_BOOTSTRAP_FORBIDDEN/);

  const after = await db.query('SELECT count(*)::int AS c FROM public.orgs');
  assert.equal(after.rows[0].c, before.rows[0].c, 'a refused bootstrap is not a partial ceremony');
  await db.close();
});

test('an UNAUTHENTICATED caller cannot reach either RPC at all', async () => {
  const db = await boot();
  for (const sql of [
    "SELECT public.org_bootstrap('Anon Org')",
    `SELECT public.device_enroll('${'0'.repeat(8)}-0000-4000-8000-000000000000'::uuid, '${INSTALL_A}'::uuid, 'x')`,
  ]) {
    const refused = await probeAs(db, { role: 'anon' }, sql);
    assert.equal(refused.ok, false, sql);
    // Denied at the GRANT layer: anon holds no EXECUTE at all.
    assert.equal(refused.error.code, '42501');
  }
  await db.close();
});

test('revoking the allowlist row revokes the capability — a data change, not a migration', async () => {
  const db = await boot();
  await db.exec("UPDATE sync_authz.bootstrap_allowlist SET revoked_at = now() WHERE user_id = '" + OWNER + "'");
  const refused = await probeAs(db, { role: 'authenticated', userId: OWNER },
    "SELECT public.org_bootstrap('Green Door Artists')");
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /E_ORG_BOOTSTRAP_FORBIDDEN/);
  await db.close();
});

// ---------------------------------------------------------------------------
// R2 — the atomic ceremony
// ---------------------------------------------------------------------------

test('org_bootstrap creates orgs → licenses → org_members(owner/active) → license_seats → activity_log, atomically', async () => {
  const db = await boot();
  const result = await bootstrapAs(db, OWNER, 'Green Door Artists', 'green-door-artists');

  assert.ok(result.org_id);
  assert.equal(result.role, 'owner');
  assert.equal(result.created, true);
  assert.equal(result.user_id, OWNER);

  const row = await db.query(`
    SELECT
      (SELECT count(*)::int FROM public.orgs o WHERE o.id = $1 AND o.owner_user_id = $2) AS orgs,
      (SELECT count(*)::int FROM public.licenses l WHERE l.org_id = $1) AS licenses,
      (SELECT count(*)::int FROM public.org_members m
         WHERE m.org_id = $1 AND m.user_id = $2 AND m.role = 'owner'
           AND m.status = 'active' AND m.joined_at IS NOT NULL AND m.revoked_at IS NULL) AS members,
      (SELECT count(*)::int FROM public.license_seats s
         WHERE s.org_id = $1 AND s.user_id = $2 AND s.released_at IS NULL) AS seats,
      (SELECT count(*)::int FROM public.activity_log a
         WHERE a.org_id = $1 AND a.action = 'org.bootstrap' AND a.actor_user_id = $2) AS audit
  `, [result.org_id, OWNER]);

  assert.deepEqual(
    { ...row.rows[0] },
    { orgs: 1, licenses: 1, members: 1, seats: 1, audit: 1 },
  );
  await db.close();
});

test('THE SEAT IS NOT OPTIONAL — is_entitled needs it, and without it the owner would read zero rows in their own org', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');

  const entitled = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT sync_authz.is_entitled($1) AS ok', [orgId]);
  assert.equal(entitled.ok, true);
  assert.equal(entitled.rows[0].ok, true);

  // The counterfactual, proven rather than asserted: release the seat and the
  // owner goes blind in their own org with no error anywhere.
  await db.exec(`UPDATE public.license_seats SET released_at = now() WHERE org_id = '${orgId}'`);
  const blind = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT id FROM public.orgs WHERE id = $1', [orgId]);
  assert.equal(blind.ok, true, 'no error — that is exactly the hazard');
  assert.equal(blind.rowCount, 0, 'membership without a seat sees nothing');
  await db.close();
});

test('the owner is derived from auth.uid() and can never be supplied by the caller', async () => {
  const db = await boot();
  // There is no p_user_id / p_owner argument to pass: the only overload is
  // (text, text). A caller that tries to name someone else fails to resolve a
  // function at all, which is the strongest possible form of "not an argument".
  const attempt = await probeAs(db, { role: 'authenticated', userId: OWNER },
    `SELECT public.org_bootstrap('Green Door Artists', NULL, '${STRANGER}'::uuid)`);
  assert.equal(attempt.ok, false);
  assert.match(attempt.error.message, /function public\.org_bootstrap|does not exist/i);
  await db.close();
});

test('org_bootstrap refuses a blank name and stores a blank slug as NULL', async () => {
  const db = await boot();
  const blank = await probeAs(db, { role: 'authenticated', userId: OWNER },
    "SELECT public.org_bootstrap('   ')");
  assert.equal(blank.ok, false);
  assert.match(blank.error.message, /E_ORG_NAME_REQUIRED/);

  const first = await bootstrapAs(db, OWNER, 'Alpha', '   ');
  assert.equal(first.slug, null);
  // A second slugless org must not collide on `orgs.slug UNIQUE`.
  const second = await bootstrapAs(db, OWNER, 'Beta', null);
  assert.ok(second.org_id);
  await db.close();
});

test('org_bootstrap is idempotency-GUARDED: the same owner and the same name is a typed refusal naming the existing org', async () => {
  const db = await boot();
  const first = await bootstrapAs(db, OWNER, 'Green Door Artists');

  const again = await probeAs(db, { role: 'authenticated', userId: OWNER },
    "SELECT public.org_bootstrap('  green door artists  ')");
  assert.equal(again.ok, false);
  assert.match(again.error.message, /E_ORG_ALREADY_BOOTSTRAPPED/);
  assert.match(again.error.message, new RegExp(first.org_id),
    'the refusal names the org the caller already owns, so a client can adopt it instead of guessing');

  const count = await db.query('SELECT count(*)::int AS c FROM public.orgs');
  assert.equal(count.rows[0].c, 1);
  await db.close();
});

test('0006 creates NO public.profiles row (R13)', async () => {
  const db = await boot();
  await bootstrapAs(db, OWNER, 'Green Door Artists');
  const profiles = await db.query('SELECT count(*)::int AS c FROM public.profiles');
  assert.equal(profiles.rows[0].c, 0);
  await db.close();
});

// ---------------------------------------------------------------------------
// R2 / R11 — device enrolment
// ---------------------------------------------------------------------------

test('device_enroll: the FIRST non-revoked device takes the writer flag, later ones do not', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');

  const a = await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  assert.equal(a.created, true);
  assert.equal(a.evidence_writer, true, 'the first/owner device is the writer (handoff §D)');

  const b = await enrolAs(db, OWNER, orgId, INSTALL_B, 'Mac B');
  assert.equal(b.created, true);
  assert.equal(b.evidence_writer, false, 'a second device enrols pull-only');

  const writers = await db.query(
    'SELECT count(*)::int AS c FROM public.devices WHERE org_id = $1 AND evidence_writer_at IS NOT NULL',
    [orgId]);
  assert.equal(writers.rows[0].c, 1);
  await db.close();
});

test('device_enroll: a REVOKED writer does not block the next device from taking the role', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  await db.exec(`UPDATE public.devices SET revoked_at = now() WHERE install_id = '${INSTALL_A}'`);

  const b = await enrolAs(db, OWNER, orgId, INSTALL_B, 'Mac B');
  assert.equal(b.evidence_writer, true,
    'is_evidence_writer requires revoked_at IS NULL, so a flag on a revoked row authorizes nothing and must not block');
  await db.close();
});

test('device_enroll is IDEMPOTENT for the same (org, user, install): metadata refreshes, the designation is untouched', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  const first = await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');

  const again = await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A (renamed)');
  assert.equal(again.created, false);
  assert.equal(again.device_id, first.device_id, 'the same row, not a second one');
  assert.equal(again.device_label, 'Mac A (renamed)');
  assert.equal(again.evidence_writer_at, first.evidence_writer_at, 'the designation is not re-decided by re-enrolling');

  const rows = await db.query('SELECT count(*)::int AS c FROM public.devices WHERE org_id = $1', [orgId]);
  assert.equal(rows.rows[0].c, 1);
  await db.close();
});

test('re-enrolling UN-REVOKES the row rather than leaving a device that cannot publish', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  await db.exec(`UPDATE public.devices SET revoked_at = now() WHERE install_id = '${INSTALL_A}'`);

  const back = await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  assert.equal(back.created, false);
  const row = await db.query('SELECT revoked_at FROM public.devices WHERE install_id = $1', [INSTALL_A]);
  assert.equal(row.rows[0].revoked_at, null);
  await db.close();
});

// ---------------------------------------------------------------------------
// R15 mutant (c) — a taken install_id
// ---------------------------------------------------------------------------

test('MUTANT (c): enrolling an install_id owned by ANOTHER ORG is E_DEVICE_INSTALL_TAKEN, never a raw 23505', async () => {
  const db = await boot();
  const proof = await bootstrapAs(db, OWNER, 'Two-Instance Proof Org');
  const real = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, proof.org_id, INSTALL_A, 'Mac A');

  const refused = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT public.device_enroll($1, $2, $3)', [real.org_id, INSTALL_A, 'Mac A']);

  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, '42501', 'a TYPED refusal, not the 23505 unique violation');
  assert.notEqual(refused.error.code, '23505');
  assert.match(refused.error.message, /E_DEVICE_INSTALL_TAKEN/);

  // AND THE ROW WAS NOT RE-HOMED. Enrolment never moves a device between orgs.
  const still = await db.query('SELECT org_id FROM public.devices WHERE install_id = $1', [INSTALL_A]);
  assert.equal(still.rows[0].org_id, proof.org_id);
  await db.close();
});

test('MUTANT (c): an install_id owned by ANOTHER USER in the SAME org is also E_DEVICE_INSTALL_TAKEN', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');

  // Give the stranger a real, entitled membership in the same org so the refusal
  // can only come from the install-id guard and not from entitlement.
  await db.exec(`
    INSERT INTO public.org_members (org_id, user_id, role, status, joined_at)
    VALUES ('${orgId}', '${STRANGER}', 'admin', 'active', now());
    INSERT INTO public.license_seats (org_id, user_id) VALUES ('${orgId}', '${STRANGER}');
  `);

  const refused = await probeAs(db, { role: 'authenticated', userId: STRANGER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_A, 'Squatting Mac']);
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /E_DEVICE_INSTALL_TAKEN/);

  const owner = await db.query('SELECT user_id FROM public.devices WHERE install_id = $1', [INSTALL_A]);
  assert.equal(owner.rows[0].user_id, OWNER, 'the row keeps its owner — squatting is impossible');
  await db.close();
});

// ---------------------------------------------------------------------------
// terra r1 — the two CONCURRENCY defects
//
// ── WHAT THIS ENGINE CAN AND CANNOT REPLAY, STATED PLAINLY ──────────────────
//
// PGlite is a SINGLE-BACKEND Postgres compiled to WASM. There is one connection
// and one process, so two genuinely simultaneous transactions cannot exist here.
// Nothing below is a replay of a race, and none of it should be read as one.
//
// CAN be executed for real, and is:
//   • that the INSERT's `EXCEPTION WHEN unique_violation` handler CONVERTS a
//     real unique violation into the typed 42501 refusal — the violation is
//     raised by the real index, inside the real function, and caught by the real
//     handler. Only the CAUSE is simulated (a BEFORE INSERT trigger substitutes
//     a taken install_id, which is exactly the effect a committed concurrent
//     inserter has on the loser: the pre-check saw nothing, the INSERT collides).
//   • that `org_bootstrap` actually TAKES its per-caller advisory lock, observed
//     in `pg_locks` from inside the transaction, on the exact computed key.
//   • that the lock is TRANSACTION-scoped: gone after commit, not leaked.
//
// CANNOT be executed here, and is asserted structurally on the SQL text instead:
//   • that the lock is taken BEFORE the ownership re-check. Both orders would
//     satisfy the pg_locks probe, because both take the lock somewhere in the
//     call; only the source order distinguishes them.
//   • that a second caller actually BLOCKS on the lock, and that the race loser
//     is a different session. Both need two backends.
//
// The honest summary: these prove the mechanisms are present, wired, and
// correct in isolation. They do not prove mutual exclusion under real
// concurrency, which only a multi-connection Postgres can show.
// ---------------------------------------------------------------------------

test('terra r1 F2: a unique violation raised INSIDE the insert is converted to the typed refusal, never surfaced as 23505', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');

  // The race loser's shape: GATE 4's pre-check on INSTALL_C finds nothing —
  // truthfully, nobody holds it — and the INSERT lands on an id that is taken by
  // the time it executes. The trigger is how a single-backend engine expresses
  // "another transaction committed between the SELECT and the INSERT".
  await db.exec(`
    CREATE FUNCTION public._terra_race_sim() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN NEW.install_id := '${INSTALL_A}'::uuid; RETURN NEW; END $f$;
    CREATE TRIGGER _terra_race_sim BEFORE INSERT ON public.devices
      FOR EACH ROW EXECUTE FUNCTION public._terra_race_sim();
  `);

  const refused = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_C, 'Mac B']);

  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, '42501', 'the race loser gets the SAME typed refusal as the sequential caller');
  assert.notEqual(refused.error.code, '23505', 'and never the raw unique violation');
  assert.match(refused.error.message, /E_DEVICE_INSTALL_TAKEN/);

  // The handler CONVERTS; it does not retry and it does not re-home. Exactly one
  // device row still exists, and it is the original.
  await db.exec('DROP TRIGGER _terra_race_sim ON public.devices; DROP FUNCTION public._terra_race_sim();');
  const rows = await db.query('SELECT install_id, device_label FROM public.devices');
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].install_id, INSTALL_A);
  assert.equal(rows.rows[0].device_label, 'Mac A', 'the loser overwrote nothing');
  await db.close();
});

test('terra r1 F2 (structure): the handler that makes that possible is IN THE MIGRATION, on the INSERT, mapped to the typed errcode', async () => {
  // The executed test above proves the behaviour; this proves the behaviour is
  // implemented where a reviewer of the SQL would look for it, rather than
  // somewhere a future edit could quietly relocate.
  const sql = readPlatformMigration(MIGRATION_0006);
  const enroll = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.device_enroll'));
  assert.match(enroll, /EXCEPTION WHEN unique_violation THEN/,
    'the INSERT must carry a unique_violation handler');
  const handlerAt = enroll.indexOf('EXCEPTION WHEN unique_violation THEN');
  const insertAt = enroll.indexOf('INSERT INTO public.devices');
  assert.ok(insertAt > -1 && handlerAt > insertAt,
    'the handler must wrap the devices INSERT, not sit before it');
  const tail = enroll.slice(handlerAt, handlerAt + 600);
  assert.match(tail, /E_DEVICE_INSTALL_TAKEN/, 'it must re-raise the TYPED token');
  assert.match(tail, /ERRCODE = 'insufficient_privilege'/, "which is 42501, the sequential case's code");
});

test('terra r1 F3: org_bootstrap TAKES a per-caller transaction-scoped advisory lock, on the exact computed key', async () => {
  const db = await boot();
  const keyRow = await db.query(
    "SELECT pg_catalog.hashtext('org_bootstrap:' || $1)::bigint AS k", [OWNER],
  );
  const key = keyRow.rows[0].k;

  await db.query('SELECT set_config($1, $2, false)', ['request.jwt.claims', JSON.stringify({ sub: OWNER })]);
  await db.exec('BEGIN');
  await db.exec('SET ROLE authenticated');
  await db.query('SELECT public.org_bootstrap($1) AS r', ['Green Door Artists']);

  const held = await db.query(
    `SELECT count(*)::int AS n FROM pg_locks
      WHERE locktype = 'advisory' AND objsubid = 1
        AND classid::bigint = (($1::bigint >> 32) & 4294967295)
        AND objid::bigint   = ($1::bigint & 4294967295)`, [key],
  );
  assert.equal(held.rows[0].n, 1, 'the lock is held on hashtext(\'org_bootstrap:\' || uid) for the duration of the call');

  // A DIFFERENT caller's key is NOT locked — two owners bootstrapping at once
  // must not wait on each other.
  const otherKey = await db.query("SELECT pg_catalog.hashtext('org_bootstrap:' || $1)::bigint AS k", [STRANGER]);
  const otherHeld = await db.query(
    `SELECT count(*)::int AS n FROM pg_locks
      WHERE locktype = 'advisory' AND objsubid = 1
        AND classid::bigint = (($1::bigint >> 32) & 4294967295)
        AND objid::bigint   = ($1::bigint & 4294967295)`, [otherKey.rows[0].k],
  );
  assert.equal(otherHeld.rows[0].n, 0, 'the lock is keyed on the CALLER, so different owners never contend');

  await db.exec('RESET ROLE');
  await db.exec('COMMIT');
  await db.query('SELECT set_config($1, $2, false)', ['request.jwt.claims', '']);

  // TRANSACTION-scoped, not session-scoped: released at commit with no explicit
  // unlock, so a refused bootstrap that RAISEs cannot strand the lock either.
  const after = await db.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'");
  assert.equal(after.rows[0].n, 0, 'the lock is gone after commit — nothing to leak');
  await db.close();
});

test('terra r1 F3 (structure): the lock is taken BEFORE the ownership re-check, which pg_locks cannot show', async () => {
  // ORDER IS THE WHOLE PROPERTY and it is not observable from outside the call:
  // a lock taken AFTER the SELECT serializes nothing, because by then the second
  // caller is already holding the stale "no org yet" answer. Both orders would
  // pass the pg_locks probe above, so the order is asserted on the source.
  const sql = readPlatformMigration(MIGRATION_0006);
  const fn = sql.slice(
    sql.indexOf('CREATE OR REPLACE FUNCTION public.org_bootstrap'),
    sql.indexOf('COMMENT ON FUNCTION public.org_bootstrap'),
  );
  const uidAt = fn.indexOf("v_uid := (SELECT auth.uid())");
  const lockAt = fn.indexOf('pg_advisory_xact_lock');
  const recheckAt = fn.indexOf('FROM public.orgs o');
  const insertAt = fn.indexOf('INSERT INTO public.orgs');

  assert.ok(lockAt > -1, 'org_bootstrap must take an advisory lock');
  assert.match(fn.slice(lockAt, lockAt + 200), /hashtext\('org_bootstrap:' \|\| v_uid::text\)/,
    'keyed on the caller, so different owners never serialize against each other');
  assert.ok(uidAt > -1 && lockAt > uidAt, 'the session guard still runs first — an unauthenticated caller never reaches a lock');
  assert.ok(recheckAt > -1 && lockAt < recheckAt, 'the lock is taken BEFORE the already-bootstrapped check re-reads');
  assert.ok(insertAt > -1 && lockAt < insertAt, 'and before the ceremony writes');
  // It must be transaction-scoped: a session-scoped `pg_advisory_lock` would
  // survive the call and deadlock the connection pool on the second bootstrap.
  assert.doesNotMatch(fn, /pg_advisory_lock\(/, 'session-scoped locks are not usable through a pooled Data API');
});

// ---------------------------------------------------------------------------
// Entitlement and ceilings
// ---------------------------------------------------------------------------

test('device_enroll refuses a caller who is not an ENTITLED member of the org', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  const refused = await probeAs(db, { role: 'authenticated', userId: STRANGER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_B, 'Stranger Mac']);
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /E_DEVICE_NOT_ENTITLED/);
  await db.close();
});

test('device_enroll refuses the 3rd device — the per-user ceiling from licenses.devices_per_user', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  await enrolAs(db, OWNER, orgId, INSTALL_B, 'Mac B');

  const refused = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_C, 'Mac C']);
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /E_DEVICE_SLOT_UNAVAILABLE/);
  await db.close();
});

test('a NULL ceiling fails CLOSED — an org with no license row enrols nobody', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  // device_slot_available returns NULL when the org has no license row; the RPC
  // must treat that as unavailable rather than as "no ceiling to hit".
  await db.exec(`DELETE FROM public.licenses WHERE org_id = '${orgId}'`);
  const nulled = await db.query('SELECT sync_authz.device_slot_available($1, $2) AS v', [orgId, OWNER]);
  assert.equal(nulled.rows[0].v, null, 'the precondition of this test: the helper really does answer NULL');

  const refused = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_A, 'Mac A']);
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /E_DEVICE_SLOT_UNAVAILABLE/);
  await db.close();
});

test('device_enroll refuses a blank label — devices.device_label is NOT NULL with no default', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  const refused = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_A, '  ']);
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /E_DEVICE_LABEL_REQUIRED/);
  await db.close();
});

// ---------------------------------------------------------------------------
// R14 — the audit trail
// ---------------------------------------------------------------------------

test('R14: both RPCs write their activity_log row in the SAME transaction, with secret-free detail', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');

  const rows = await db.query(
    'SELECT action, target_type, detail FROM public.activity_log WHERE org_id = $1 ORDER BY id', [orgId]);
  assert.deepEqual(rows.rows.map((r) => [r.action, r.target_type]), [
    ['org.bootstrap', 'org'],
    ['device.enroll', 'device'],
  ]);
  const serialized = JSON.stringify(rows.rows.map((r) => r.detail));
  assert.ok(!/token|secret|password|public_key/i.test(serialized), 'audit detail carries nothing secret');

  // A REFUSED call leaves NO audit row: the refusal happens before any write and
  // the whole function body is one transaction.
  await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT public.device_enroll($1, $2, $3)', [orgId, INSTALL_A, '']);
  const after = await db.query('SELECT count(*)::int AS c FROM public.activity_log WHERE org_id = $1', [orgId]);
  assert.equal(after.rows[0].c, 2);
  await db.close();
});

test('activity_log stays READ-ONLY to members — the audit trail is not client-writable', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  const forged = await probeAs(db, { role: 'authenticated', userId: OWNER },
    "INSERT INTO public.activity_log (org_id, action) VALUES ($1, 'forged')", [orgId]);
  assert.equal(forged.ok, false);
  assert.equal(forged.error.code, '42501');
  await db.close();
});

// ---------------------------------------------------------------------------
// TEST/4 — the authorization probe set, locally
// ---------------------------------------------------------------------------

test('TEST/4 probes: prosecdef, the pinned search_path, and the EXECUTE grants', async () => {
  const db = await boot();
  const fns = await db.query(`
    SELECT n.nspname || '.' || p.proname AS name,
           p.prosecdef AS secdef,
           replace(coalesce(array_to_string(p.proconfig, ','), ''), '"', '') AS cfg,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
           has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
           has_function_privilege('authenticated', p.oid, 'EXECUTE WITH GRANT OPTION') AS delegable
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname = 'public' AND p.proname IN ('org_bootstrap', 'device_enroll', 'push_ingest_batch', 'publish_observation'))
       OR (n.nspname = 'sync_authz' AND p.proname = 'may_bootstrap_org')
    ORDER BY name
  `);
  const by = Object.fromEntries(fns.rows.map((r) => [r.name, r]));

  for (const name of ['public.org_bootstrap', 'public.device_enroll']) {
    assert.equal(by[name].secdef, true, `${name} must be SECURITY DEFINER`);
    assert.equal(by[name].cfg, 'search_path=', `${name} must pin an empty search_path`);
    assert.equal(by[name].auth_exec, true, `${name} must be CALLABLE — the uncallable-RPC trap`);
    assert.equal(by[name].anon_exec, false, `${name} must be unreachable by anon`);
    assert.equal(by[name].delegable, false, `${name}'s grant must be non-delegable (the R4 closure)`);
  }

  // The contrast cases the brief names explicitly.
  assert.equal(by['public.publish_observation'].secdef, true);
  assert.equal(by['public.push_ingest_batch'].secdef, false, 'push_ingest_batch is INVOKER — 0006 does not change that');

  // The allowlist helper stays out of reach of every client role.
  assert.equal(by['sync_authz.may_bootstrap_org'].auth_exec, false);
  assert.equal(by['sync_authz.may_bootstrap_org'].anon_exec, false);
  await db.close();
});

test('TEST/4 probes: sync_authz.bootstrap_allowlist is DENY-ALL to client roles at both layers', async () => {
  const db = await boot();
  const shape = await db.query(`
    SELECT c.relrowsecurity AS rls,
           (SELECT count(*)::int FROM pg_policy WHERE polrelid = c.oid) AS policies,
           has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select,
           has_table_privilege('authenticated', c.oid, 'INSERT') AS auth_insert,
           has_table_privilege('anon', c.oid, 'SELECT') AS anon_select
    FROM pg_class c WHERE c.oid = 'sync_authz.bootstrap_allowlist'::regclass
  `);
  assert.deepEqual({ ...shape.rows[0] }, {
    rls: true, policies: 0, auth_select: false, auth_insert: false, anon_select: false,
  });

  // And it is not reachable by name either: `sync_authz` grants USAGE to
  // authenticated (policies need it) but no privilege on this table.
  const blocked = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT * FROM sync_authz.bootstrap_allowlist');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, '42501');

  const selfGrant = await probeAs(db, { role: 'authenticated', userId: STRANGER },
    "INSERT INTO sync_authz.bootstrap_allowlist (user_id) VALUES ($1)", [STRANGER]);
  assert.equal(selfGrant.ok, false, 'a stranger must not be able to allowlist themselves');
  await db.close();
});

test('TEST/4 probes: 0006 leaves the pre-existing posture EXACTLY as 0003 left it', async () => {
  const db = await boot();
  const grants = await db.query(`
    SELECT t AS name,
           has_table_privilege('authenticated', t, 'SELECT') AS sel,
           has_table_privilege('authenticated', t, 'INSERT') AS ins,
           has_table_privilege('authenticated', t, 'UPDATE') AS upd,
           has_table_privilege('authenticated', t, 'DELETE') AS del
    FROM unnest(ARRAY['public.orgs','public.licenses','public.license_seats','public.org_members','public.devices']) AS t
  `);
  for (const row of grants.rows) {
    assert.equal(row.sel, true, `${row.name} keeps SELECT`);
    assert.equal(row.ins, false, `${row.name} must hold no INSERT grant`);
    assert.equal(row.upd, false, `${row.name} must hold no table-level UPDATE grant`);
    assert.equal(row.del, false, `${row.name} must hold no DELETE grant`);
  }

  const col = await db.query(
    "SELECT has_column_privilege('authenticated', 'public.devices', 'evidence_writer_at', 'UPDATE') AS ok");
  assert.equal(col.rows[0].ok, true, 'the column-level writer-designation grant survives');

  // And the column 0003 LAYER D asserts is unchanged in shape.
  const shape = await db.query(`
    SELECT pg_catalog.format_type(a.atttypid, a.atttypmod) AS t, a.attnotnull AS nn,
           pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS def
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'public.devices'::regclass AND a.attname = 'evidence_writer_at'
  `);
  assert.deepEqual({ ...shape.rows[0] }, { t: 'timestamp with time zone', nn: false, def: null });
  await db.close();
});

test('TEST/4 probes: enrolment and revocation remain denied at BOTH layers for a client', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');

  const direct = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'INSERT INTO public.devices (org_id, user_id, install_id, device_label) VALUES ($1, $2, $3, $4)',
    [orgId, OWNER, INSTALL_A, 'Sneaky Mac']);
  assert.equal(direct.ok, false, 'the RPC stays the ONLY enrolment path');
  assert.equal(direct.error.code, '42501');

  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  const del = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'DELETE FROM public.devices WHERE install_id = $1', [INSTALL_A]);
  assert.equal(del.ok, false);
  await db.close();
});

test('the writer designation is settable through the ONE column an owner may write (R10 path)', async () => {
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  const a = await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  const b = await enrolAs(db, OWNER, orgId, INSTALL_B, 'Mac B');

  const moved = await probeAs(db, { role: 'authenticated', userId: OWNER }, `
    UPDATE public.devices SET evidence_writer_at = NULL WHERE id = '${a.device_id}';
  `);
  assert.equal(moved.ok, true);

  const promoted = await probeAs(db, { role: 'authenticated', userId: OWNER },
    "UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id", [b.device_id]);
  assert.equal(promoted.ok, true);
  assert.equal(promoted.rowCount, 1, 'the owner/admin UPDATE policy admits the row');

  // And a non-admin member cannot: the ONE role literal in 0003's policy set.
  await db.exec(`
    INSERT INTO public.org_members (org_id, user_id, role, status, joined_at)
    VALUES ('${orgId}', '${STRANGER}', 'viewer', 'active', now());
    INSERT INTO public.license_seats (org_id, user_id) VALUES ('${orgId}', '${STRANGER}');
  `);
  const denied = await probeAs(db, { role: 'authenticated', userId: STRANGER },
    "UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1 RETURNING id", [a.device_id]);
  assert.equal(denied.rowCount, 0, 'a viewer changes nothing');
  await db.close();
});

test('a device enrolled by the RPC actually satisfies is_evidence_writer under the app.install_id GUC', async () => {
  // The end-to-end point of the whole unit, at the database layer: the row the
  // enrolment RPC writes is the row the push path's predicate accepts.
  const db = await boot();
  const { org_id: orgId } = await bootstrapAs(db, OWNER, 'Green Door Artists');
  await enrolAs(db, OWNER, orgId, INSTALL_A, 'Mac A');
  await enrolAs(db, OWNER, orgId, INSTALL_B, 'Mac B');

  const writer = await probeAs(db, { role: 'authenticated', userId: OWNER, installId: INSTALL_A },
    'SELECT sync_authz.is_evidence_writer($1) AS ok', [orgId]);
  assert.equal(writer.rows[0].ok, true);

  const puller = await probeAs(db, { role: 'authenticated', userId: OWNER, installId: INSTALL_B },
    'SELECT sync_authz.is_evidence_writer($1) AS ok', [orgId]);
  assert.equal(puller.rows[0].ok, false, 'the pull-only device is pull-only in the cloud too');

  const unset = await probeAs(db, { role: 'authenticated', userId: OWNER },
    'SELECT sync_authz.is_evidence_writer($1) AS ok', [orgId]);
  assert.equal(unset.rows[0].ok, false, 'no GUC, no writer — denied by construction');
  await db.close();
});
