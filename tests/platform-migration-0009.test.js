'use strict';

// ---------------------------------------------------------------------------
// Migration 0009 — `member_revoke` counts the devices it ACTUALLY transitioned.
//
// THE DEFECT, restated so this file stands on its own. 0008 §9's `member_revoke`
// revokes a member's devices with
//
//     UPDATE public.devices SET revoked_at = coalesce(revoked_at, now()), ...
//      WHERE org_id = p_org_id AND user_id = p_user_id;
//     GET DIAGNOSTICS v_devices = ROW_COUNT;
//
// and no `AND revoked_at IS NULL` — while the `license_seats` UPDATE three
// statements below it has exactly that filter. `ROW_COUNT` therefore counts
// every device row the member has EVER held, including rows a previous
// revocation already retired. Found live on 2026-08-10 during the two-user proof
// (`docs/alpha/verification/sync-rebuild/TWO-USER-REFUSAL-PATHS-2026-08-10.md`
// §9.1): a second revocation answered `devices_revoked: 2` when exactly one
// device transitioned. The number is DURABLE — it is written into the
// `activity_log` row and returned verbatim by every later idempotent replay.
//
// WHY THIS FILE REPLAYS *BOTH* STREAMS. Asserting `devices_revoked === 1`
// against 0009 alone proves nothing: 1 is also what a body that counts nothing
// would report, and it is what the FIRST revocation reports under the defect
// too. So the same fixture is built twice, on two independent databases —
// 0001→0008 and 0001→0009 — and the test pins the BEFORE number at 2 and the
// AFTER number at 1. The delta is the claim; a single number is not.
//
// Everything here is EXECUTED, not read. The migrations are applied byte for
// byte through the shared PGlite harness and the RPCs are CALLED as simulated
// API requests, because for a SECURITY DEFINER body that writes tables no client
// role may touch, "it looks right" and "it is right" come apart.
//
// WHAT IS COVERED
//   T1  the source diff: 0009's body is 0008's body plus EXACTLY one predicate
//   T2  the plain live repro — first revocation 1, second revocation 2 (0008)
//       and 1 (0009), with the already-revoked row's timestamp never re-stamped
//   T3  the durable record: the audit row carries the same number the RPC
//       returned, as a JSON number, and the replay returns it verbatim
//   T4  deviation D-c, executed: a stale designation on an ALREADY-REVOKED row
//       is swept by 0008 and is NOT swept by 0009 — and `device_revoke`, the
//       sanctioned remedy, still clears it either way
//   T5  the under-report failure mode: two LIVE devices still report 2
//   T6  0009 is idempotent — re-applying it is a no-op that still passes every
//       assertion, and the function definition does not change
//   T7  0009's precondition is not decorative: it REFUSES to overwrite a body
//       that is not the one it corrects
//
// HARNESS CAVEATS, restated from tests/helpers/pglite-replay.js because they
// bound what this file can claim: `auth.users`, the Supabase API roles and
// `auth.uid()` are FIXTURE STUBS, and a GUC is not a JWT. These tests prove that
// the RPCs resolve authority and counts from DATABASE STATE. They cannot prove
// anything about token issuance, signature validation or expiry.
//
// NO SECRET IS PRINTED. The invitation token is passed from `invitation_issue`
// straight into `invitation_accept` inside this process and is never logged,
// never asserted on, and never written to disk.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const {
  REPO_ROOT,
  SUPABASE_ROLE_STUB,
  SUPABASE_DEFAULT_GRANTS,
  readPlatformMigration,
} = require('./helpers/pglite-replay.js');

const MIGRATION_0008 = '0008_team_invitation_lifecycle.sql';
const MIGRATION_0009 = '0009_member_revoke_row_count_fix.sql';

const STREAM_0008 = Object.freeze([
  '0001_team_platform_foundation.sql',
  '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql',
  '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql',
  '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql',
  MIGRATION_0008,
]);

const PROVISIONING_SEED = path.join(
  REPO_ROOT, 'supabase', 'provisioning', 'staging-owner-allowlist-seed.sql',
);

// The seeded owner. The same uuid the provisioning file carries and every other
// replay in this suite uses; it is an ALLOWLIST KEY here, not a credential.
const OWNER = '00000000-0000-4000-8000-00000000a11c';
const OWNER_EMAIL = 'owner@example.invalid';

// Two teammates, because this file runs two independent fixtures against one
// bootstrapped org rather than booting a fresh database for each.
const ZOE = '11111111-1111-4111-8111-111111111111';
const ZOE_EMAIL = 'zoe@example.invalid';
const MAX = '22222222-2222-4222-8222-222222222222';
const MAX_EMAIL = 'max@example.invalid';

const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_Z1 = 'aaaa0001-2ad3-45f9-b50b-a15eaa100001';
const INSTALL_Z2 = 'aaaa0002-2ad3-45f9-b50b-a15eaa100002';
const INSTALL_M1 = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const INSTALL_M2 = 'bbbb0002-2ad3-45f9-b50b-a15ebb100002';

// 0008's precondition REQUIRES `email` and `email_confirmed_at` on auth.users
// (deviation D-i makes a confirmed address an authorization input, so an absent
// column must abort the migration rather than skip the check silently). The
// shared helper's narrower stub is therefore not enough here.
const AUTH_USERS_STUB = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id                 uuid PRIMARY KEY,
  email              text,
  email_confirmed_at timestamptz
);
`;

// 0008 mints and hashes invitation tokens with pgcrypto, in the `extensions`
// schema Supabase installs it into. PGlite ships pgcrypto as a contrib bundle;
// the schema and the extension are FIXTURE STUBS, exactly like the API roles,
// and no migration creates either.
const PGCRYPTO_STUB = `
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
`;

/** Boot 0001→0008, and 0009 on top when asked. */
async function boot({ withFix }) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(AUTH_USERS_STUB);
  await db.exec(SUPABASE_ROLE_STUB);
  await db.exec(PGCRYPTO_STUB);

  for (const [id, email] of [[OWNER, OWNER_EMAIL], [ZOE, ZOE_EMAIL], [MAX, MAX_EMAIL]]) {
    await db.query(
      'INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())',
      [id, email],
    );
  }

  for (const file of STREAM_0008) {
    await db.exec(readPlatformMigration(file));
    // The measured permissive baseline goes in before 0003 removes it, so the
    // REVOKE layer is proven against a database that actually had the grants.
    if (file === '0002_tenant_integrity_invitations.sql') {
      await db.exec(SUPABASE_DEFAULT_GRANTS);
    }
    // The real apply order is 0006 THEN the one-time provisioning seed.
    if (file === '0006_inapp_identity.sql') {
      await db.exec(fs.readFileSync(PROVISIONING_SEED, 'utf8'));
    }
  }

  if (withFix) {
    await db.exec(readPlatformMigration(MIGRATION_0009));
  }
  return db;
}

/** Call an RPC as a real API request and COMMIT, so later calls see the state. */
async function callCommitted(db, { userId, sql, params = [] }) {
  await db.query('SELECT set_config($1, $2, false)', [
    'request.jwt.claims', JSON.stringify({ sub: userId }),
  ]);
  await db.exec('SET ROLE authenticated');
  try {
    const res = await db.query(sql, params);
    return res.rows[0] ? res.rows[0].r : null;
  } finally {
    await db.exec('RESET ROLE');
    await db.query('SELECT set_config($1, $2, false)', ['request.jwt.claims', '']);
  }
}

/**
 * Run a statement as the migration/service role but WITH an `auth.uid()` in
 * scope. Used only to fabricate the one state the RPCs deliberately cannot
 * produce any more: a pre-0008 row that is revoked AND still carries a writer
 * designation (0008 deviation D-l / forward-carry item 3). 0007's guard makes
 * that write owner-only on every path, so the owner's claim is set rather than
 * the guard being disabled — disabling it would prove the fixture, not the rule.
 */
async function asServiceWithUid(db, userId, sql, params = []) {
  await db.query('SELECT set_config($1, $2, false)', [
    'request.jwt.claims', JSON.stringify({ sub: userId }),
  ]);
  try {
    return await db.query(sql, params);
  } finally {
    await db.query('SELECT set_config($1, $2, false)', ['request.jwt.claims', '']);
  }
}

/** org_bootstrap + the owner's device, which takes the writer designation. */
async function provisionOrg(db, name) {
  const org = await callCommitted(db, {
    userId: OWNER,
    sql: 'SELECT public.org_bootstrap($1, $2) AS r',
    params: [name, null],
  });
  assert.equal(org.created, true, 'the fixture org must actually be created');

  const device = await callCommitted(db, {
    userId: OWNER,
    sql: 'SELECT public.device_enroll($1, $2, $3) AS r',
    params: [org.org_id, INSTALL_OWNER, 'Owner Mac'],
  });
  assert.equal(device.evidence_writer, true, 'the owner device must hold the designation');
  return org.org_id;
}

/**
 * Admit a teammate and enrol one device for them.
 *
 * The token crosses from `invitation_issue` to `invitation_accept` inside this
 * function and is never returned, logged or asserted on.
 */
async function admitWithDevice(db, { orgId, userId, email, installId, label }) {
  const invite = await callCommitted(db, {
    userId: OWNER,
    sql: 'SELECT public.invitation_issue($1, $2, $3::public.org_role, $4::interval) AS r',
    params: [orgId, email, 'manager', '7 days'],
  });
  assert.ok(invite.invitation_id, 'the invitation must exist');

  const accepted = await callCommitted(db, {
    userId,
    sql: 'SELECT public.invitation_accept($1) AS r',
    params: [invite.token],
  });
  assert.equal(accepted.ok, true, 'the teammate must be admitted');
  assert.equal(accepted.admit_verified, true, 'SYNC-21: admission is verified, not assumed');

  const device = await callCommitted(db, {
    userId,
    sql: 'SELECT public.device_enroll($1, $2, $3) AS r',
    params: [orgId, installId, label],
  });
  assert.equal(device.created, true, 'the teammate device must be a new row');
  assert.equal(
    device.evidence_writer, false,
    'a teammate enrols WRITER-LESS (0008 deviation D-g) — a designated fixture would change what member_revoke does',
  );
  return device.device_id;
}

const revokeMember = (db, orgId, userId) => callCommitted(db, {
  userId: OWNER,
  sql: 'SELECT public.member_revoke($1, $2) AS r',
  params: [orgId, userId],
});

/** Every device row the member holds, oldest enrolment first. */
async function devicesOf(db, orgId, userId) {
  const res = await db.query(
    `SELECT id, enrolled_at, revoked_at, evidence_writer_at
       FROM public.devices
      WHERE org_id = $1 AND user_id = $2
      ORDER BY enrolled_at, id`,
    [orgId, userId],
  );
  return res.rows;
}

/** Every member.revoke audit row for one member, oldest first. */
async function revokeAudit(db, orgId, userId) {
  const res = await db.query(
    `SELECT id, detail
       FROM public.activity_log
      WHERE org_id = $1 AND action = 'member.revoke' AND target_id = $2::text
      ORDER BY id`,
    [orgId, userId],
  );
  return res.rows;
}

const functionDef = async (db) => (await db.query(
  "SELECT pg_catalog.pg_get_functiondef(to_regprocedure('public.member_revoke(uuid, uuid)')) AS d",
)).rows[0].d;

// ---------------------------------------------------------------------------
// THE TWO DATABASES. Built once and walked through the whole file: the fixtures
// are sequential by nature (revoke → re-admit → revoke again), and a per-test
// fresh boot would prove each step against a state the previous step never
// produced.
// ---------------------------------------------------------------------------
const DB = { before: null, after: null };
const STATE = { before: {}, after: {} };

test('T0 — 0001→0008 and 0001→0009 both replay cleanly, and only one of them carries the fix', async () => {
  DB.before = await boot({ withFix: false });
  DB.after = await boot({ withFix: true });

  const FILTERED = /UPDATE public\.devices[^;]*AND revoked_at IS NULL;\s*GET DIAGNOSTICS v_devices = ROW_COUNT;/;

  assert.equal(
    FILTERED.test(await functionDef(DB.before)), false,
    'the 0008-only database must still carry the UNFILTERED body — otherwise the "before" half of this file proves nothing',
  );
  assert.equal(
    FILTERED.test(await functionDef(DB.after)), true,
    'the 0009 database must carry the filtered body',
  );

  STATE.before.orgId = await provisionOrg(DB.before, 'Row-Count Fixture Org (0008)');
  STATE.after.orgId = await provisionOrg(DB.after, 'Row-Count Fixture Org (0009)');
});

// ---------------------------------------------------------------------------
// T1 — THE SOURCE DIFF. Executed as a string comparison rather than trusted to
// review: the whole review contract for 0009 is "one predicate and nothing
// else", and that is a checkable claim.
// ---------------------------------------------------------------------------
test('T1 — 0009 carries 0008\'s member_revoke body plus EXACTLY one predicate', () => {
  const extract = (sql, file) => {
    const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.member_revoke(p_org_id uuid, p_user_id uuid)');
    assert.ok(start >= 0, `${file} does not define public.member_revoke(uuid, uuid)`);
    const end = sql.indexOf('\n$$;', start);
    assert.ok(end > start, `${file}'s member_revoke body is not terminated`);
    return sql.slice(start, end + 4);
  };
  const norm = (s) => s.replace(/\s+/g, ' ').trim();

  const body8 = norm(extract(readPlatformMigration(MIGRATION_0008), '0008'));
  const body9 = norm(extract(readPlatformMigration(MIGRATION_0009), '0009'));

  const WITH_FIX = 'WHERE org_id = p_org_id AND user_id = p_user_id AND revoked_at IS NULL;';
  const WITHOUT_FIX = 'WHERE org_id = p_org_id AND user_id = p_user_id;';

  const occurrences = (haystack, needle) => haystack.split(needle).length - 1;

  assert.equal(occurrences(body9, WITH_FIX), 1, '0009 must add the predicate exactly once');
  assert.equal(occurrences(body8, WITH_FIX), 0, '0008 must not already carry it');

  // Undo the one edit and the two bodies must be byte-identical once whitespace
  // is normalized. Anything else — a reordered gate, a reworded token, a changed
  // audit key, a "while I was in here" tidy-up — fails here.
  assert.equal(
    body9.replace(WITH_FIX, WITHOUT_FIX), body8,
    'the 0009 body differs from the 0008 body by something other than the single added predicate',
  );

  // And the fix is adjacent to the counter it corrects, not merely present.
  assert.match(
    body9,
    /WHERE org_id = p_org_id AND user_id = p_user_id AND revoked_at IS NULL; GET DIAGNOSTICS v_devices = ROW_COUNT;/,
    'the predicate must be on the statement whose ROW_COUNT is read into v_devices',
  );

  // The statement the fix was matched to is untouched in both files.
  for (const [name, body] of [['0008', body8], ['0009', body9]]) {
    assert.match(
      body,
      /UPDATE public\.license_seats.*AND released_at IS NULL; GET DIAGNOSTICS v_seats = ROW_COUNT;/,
      `${name}'s license_seats UPDATE must stay filtered — it is the symmetry the fix was reasoned from`,
    );
  }
});

// ---------------------------------------------------------------------------
// T2 — THE LIVE REPRO. The exact sequence from the two-user proof: revoke,
// re-invite, re-accept, enrol a SECOND device, revoke again.
//
// The second enrolment uses a NEW install id and that is load-bearing:
// re-enrolling the first install id UN-REVOKES that row (0008's idempotent
// re-enrol path), and the fixture would then hold one live device instead of one
// live and one already-revoked — which is the entire condition under test.
// ---------------------------------------------------------------------------
test('T2 — the re-revocation reports 2 under 0008 (the defect) and 1 under 0009 (the fix)', async () => {
  for (const key of ['before', 'after']) {
    const db = DB[key];
    const orgId = STATE[key].orgId;

    // --- cycle 1
    STATE[key].z1 = await admitWithDevice(db, {
      orgId, userId: ZOE, email: ZOE_EMAIL, installId: INSTALL_Z1, label: 'Zoe Mac 1',
    });
    const first = await revokeMember(db, orgId, ZOE);
    STATE[key].first = first;

    assert.equal(first.replayed, false, `${key}: the first revocation is not a replay`);
    assert.equal(
      first.devices_revoked, 1,
      `${key}: the FIRST revocation transitions exactly one device — if this is wrong the second number means nothing`,
    );
    assert.equal(first.seats_released, 1, `${key}: one seat released`);

    const afterFirst = await devicesOf(db, orgId, ZOE);
    assert.equal(afterFirst.length, 1, `${key}: one device row so far`);
    STATE[key].z1RevokedAt = afterFirst[0].revoked_at;
    assert.ok(STATE[key].z1RevokedAt, `${key}: the first device must be revoked`);

    // --- cycle 2: re-admit with a FRESH joined_at, and a SECOND device row
    STATE[key].z2 = await admitWithDevice(db, {
      orgId, userId: ZOE, email: ZOE_EMAIL, installId: INSTALL_Z2, label: 'Zoe Mac 2',
    });

    const beforeSecond = await devicesOf(db, orgId, ZOE);
    assert.equal(beforeSecond.length, 2, `${key}: the fixture needs two device rows`);
    assert.equal(
      beforeSecond.filter((r) => r.revoked_at === null).length, 1,
      `${key}: exactly ONE of them is live — that is the whole point of the fixture`,
    );

    const second = await revokeMember(db, orgId, ZOE);
    STATE[key].second = second;
    assert.equal(
      second.replayed, false,
      `${key}: 0008's admission-scoped key makes this a real revocation, not a replay`,
    );
    assert.equal(second.seats_released, 1, `${key}: the re-admission seat is released, and only it`);
  }

  // THE CLAIM, in two numbers.
  assert.equal(
    STATE.before.second.devices_revoked, 2,
    'the defect must reproduce on 0001→0008: the unfiltered UPDATE re-touches the already-revoked row and counts it',
  );
  assert.equal(
    STATE.after.second.devices_revoked, 1,
    'on 0001→0009 the counter must report the ONE device this call actually transitioned',
  );
  assert.equal(
    typeof STATE.after.second.devices_revoked, 'number',
    'devices_revoked must be a JSON number, not a string',
  );

  // And the database itself is identical under both streams: the defect was only
  // ever in the COUNT. `coalesce(revoked_at, now())` already protected history.
  for (const key of ['before', 'after']) {
    const rows = await devicesOf(DB[key], STATE[key].orgId, ZOE);
    assert.equal(rows.length, 2, `${key}: still two device rows`);
    assert.equal(
      rows[0].revoked_at.getTime(), STATE[key].z1RevokedAt.getTime(),
      `${key}: the already-revoked device must keep its ORIGINAL timestamp — 0009 changes the count, never the history`,
    );
    assert.ok(rows[1].revoked_at, `${key}: the live device must now be revoked`);
    assert.equal(
      rows.filter((r) => r.revoked_at === null).length, 0,
      `${key}: the member must be left with no live device under either stream`,
    );
  }
});

// ---------------------------------------------------------------------------
// T3 — THE DURABLE RECORD. The response is transient; the audit row is what
// every later replay returns and what an operator reads months from now. The
// wrong number being durable is why this defect is not cosmetic.
// ---------------------------------------------------------------------------
test('T3 — the audit row carries the same number, as a JSON number, and the replay returns it verbatim', async () => {
  for (const [key, expected] of [['before', 2], ['after', 1]]) {
    const rows = await revokeAudit(DB[key], STATE[key].orgId, ZOE);
    assert.equal(rows.length, 2, `${key}: exactly two member.revoke rows, one per admission`);

    assert.equal(
      rows[0].detail.devices_revoked, 1,
      `${key}: the first revocation's durable record is 1 under both streams`,
    );
    assert.equal(
      rows[1].detail.devices_revoked, expected,
      `${key}: the second revocation's durable record must match what the RPC returned`,
    );
    assert.equal(
      typeof rows[1].detail.devices_revoked, 'number',
      `${key}: the audit row stores a JSON number`,
    );
    assert.notEqual(
      rows[0].detail.idempotency_key, rows[1].detail.idempotency_key,
      `${key}: 0008's admission-scoped keys must differ, or the second call was a replay`,
    );
  }

  // THE REPLAY IS UNCHANGED BY 0009 — including the deliberate consequence that
  // a replay of a PRE-0009 admission keeps returning its recorded number. The
  // replay branch's contract is the FIRST call's RECORDED outcome, verbatim;
  // re-deriving a fresh count here would break the one promise it makes.
  for (const [key, expected] of [['before', 2], ['after', 1]]) {
    const replay = await revokeMember(DB[key], STATE[key].orgId, ZOE);
    assert.equal(replay.replayed, true, `${key}: the immediate re-call must be a replay`);
    assert.equal(
      replay.devices_revoked, expected,
      `${key}: a replay returns the RECORDED number verbatim`,
    );
    assert.equal(
      typeof replay.devices_revoked, 'number',
      `${key}: the replay branch re-reads with -> (number), never ->> (string)`,
    );
    assert.equal(
      (await revokeAudit(DB[key], STATE[key].orgId, ZOE)).length, 2,
      `${key}: a replay writes NOTHING — a third audit row means the replay path did not fire`,
    );
  }
});

// ---------------------------------------------------------------------------
// T4 — DEVIATION D-c, EXECUTED.
//
// 0009 registers one behavioural consequence: the narrowed UPDATE no longer
// incidentally clears a stale `evidence_writer_at` on an ALREADY-REVOKED row
// (0008 deviation D-l / forward-carry item 3). A registered deviation that
// nobody has executed is a claim, so both halves are run here — the divergence,
// and the fact that `device_revoke`, the sanctioned remedy, still works.
// ---------------------------------------------------------------------------
test('T4 — a stale designation on an already-revoked row: swept by 0008, left by 0009, and cleared by device_revoke either way', async () => {
  for (const key of ['before', 'after']) {
    const db = DB[key];
    const orgId = STATE[key].orgId;

    const m1 = await admitWithDevice(db, {
      orgId, userId: MAX, email: MAX_EMAIL, installId: INSTALL_M1, label: 'Elias Mac 1',
    });
    const firstMax = await revokeMember(db, orgId, MAX);
    assert.equal(firstMax.devices_revoked, 1, `${key}: Elias's first revocation transitions one device`);

    // Fabricate the pre-0008 row: revoked AND still designated. 0007's guard
    // makes this owner-only on every path, so the owner's uid is supplied rather
    // than the trigger being disabled — the fixture must obey the rule it is
    // fabricating around, or it is testing a database nobody will ever run.
    await asServiceWithUid(
      db, OWNER,
      'UPDATE public.devices SET evidence_writer_at = now() WHERE id = $1',
      [m1],
    );
    const stale = (await devicesOf(db, orgId, MAX)).find((r) => r.id === m1);
    assert.ok(stale.revoked_at, `${key}: the fixture row is revoked`);
    assert.ok(stale.evidence_writer_at, `${key}: …and carries a stale designation`);

    // Re-admit with a second device, then revoke again as the OWNER (the D-f
    // gate refuses a non-owner while ANY of the member's rows is flagged).
    await admitWithDevice(db, {
      orgId, userId: MAX, email: MAX_EMAIL, installId: INSTALL_M2, label: 'Elias Mac 2',
    });
    STATE[key].maxSecond = await revokeMember(db, orgId, MAX);
    STATE[key].maxRows = await devicesOf(db, orgId, MAX);
  }

  // 0008: the unfiltered UPDATE swept the stale flag — and counted the row.
  assert.equal(
    STATE.before.maxSecond.devices_revoked, 2,
    '0008 counts the already-revoked row it re-touched',
  );
  assert.equal(
    STATE.before.maxRows.filter((r) => r.evidence_writer_at !== null).length, 0,
    '0008 incidentally cleared the stale designation',
  );

  // 0009: the row is untouched, so the flag survives — the registered deviation.
  assert.equal(
    STATE.after.maxSecond.devices_revoked, 1,
    '0009 counts only the device this call transitioned',
  );
  assert.equal(
    STATE.after.maxRows.filter((r) => r.evidence_writer_at !== null).length, 1,
    'deviation D-c: 0009 leaves a stale designation on an already-revoked row — registered, not accidental',
  );

  // THE REMEDY IS UNAFFECTED. `device_revoke` targets one row by id with no
  // revoked_at filter and still clears the flag; 0008 forward-carry item 3's
  // remedy stands exactly as written.
  const stale = STATE.after.maxRows.find((r) => r.evidence_writer_at !== null);
  const before = stale.revoked_at.getTime();
  await callCommitted(DB.after, {
    userId: OWNER,
    sql: 'SELECT public.device_revoke($1, $2) AS r',
    params: [STATE.after.orgId, stale.id],
  });
  const cleared = (await devicesOf(DB.after, STATE.after.orgId, MAX)).find((r) => r.id === stale.id);
  assert.equal(cleared.evidence_writer_at, null, 'device_revoke still clears a stale designation under 0009');
  assert.equal(
    cleared.revoked_at.getTime(), before,
    'and it does not re-stamp revoked_at — coalesce keeps the first revocation\'s timestamp',
  );
});

// ---------------------------------------------------------------------------
// T5 — THE FAILURE MODE THAT LOOKS TIDY. The plausible way to get this wrong is
// a predicate that matches nothing, turning a loud over-report into a silent
// under-report. Nobody files a bug about a number that went down.
// ---------------------------------------------------------------------------
test('T5 — with TWO live devices, 0009 still reports 2: the predicate narrows to live rows, it does not match nothing', async () => {
  const db = DB.after;
  const orgId = STATE.after.orgId;

  // A third teammate identity is not needed: Zoe is suspended with two revoked
  // rows, so re-admitting her and re-enrolling BOTH install ids un-revokes both
  // (the idempotent re-enrol path) and gives one member two LIVE devices — which
  // is exactly the per-user ceiling of 2 that 0006's licenses default sets.
  const invite = await callCommitted(db, {
    userId: OWNER,
    sql: 'SELECT public.invitation_issue($1, $2, $3::public.org_role, $4::interval) AS r',
    params: [orgId, ZOE_EMAIL, 'manager', '7 days'],
  });
  await callCommitted(db, {
    userId: ZOE,
    sql: 'SELECT public.invitation_accept($1) AS r',
    params: [invite.token],
  });
  for (const [installId, label] of [[INSTALL_Z1, 'Zoe Mac 1'], [INSTALL_Z2, 'Zoe Mac 2']]) {
    const d = await callCommitted(db, {
      userId: ZOE,
      sql: 'SELECT public.device_enroll($1, $2, $3) AS r',
      params: [orgId, installId, label],
    });
    assert.equal(d.created, false, 're-enrolling a known install id reuses the row rather than adding one');
  }

  const live = (await devicesOf(db, orgId, ZOE)).filter((r) => r.revoked_at === null);
  assert.equal(live.length, 2, 'the fixture needs TWO live devices');

  const result = await revokeMember(db, orgId, ZOE);
  assert.equal(result.replayed, false, 'a fresh admission is a fresh revocation');
  assert.equal(
    result.devices_revoked, 2,
    'both devices were LIVE and both transitioned — a 0 or 1 here would mean the predicate is wrong, not conservative',
  );
  assert.equal(
    (await devicesOf(db, orgId, ZOE)).filter((r) => r.revoked_at === null).length, 0,
    'and the database agrees: no live device is left',
  );
});

// ---------------------------------------------------------------------------
// T6 / T7 — the migration's own guarantees, executed against the databases the
// earlier tests already walked. Ordered last because T7 deliberately destroys
// `member_revoke` on the 0008 database.
// ---------------------------------------------------------------------------
test('T6 — 0009 is idempotent: re-applying it is a no-op that still passes every assertion', async () => {
  const before = await functionDef(DB.after);
  await DB.after.exec(readPlatformMigration(MIGRATION_0009));
  const after = await functionDef(DB.after);

  assert.equal(after, before, 're-applying 0009 must not change the deployed definition');

  // The re-GRANT half of Law 3: the ACL is re-closed on every apply and must
  // land in the same place — plain EXECUTE for authenticated, nothing for anon,
  // and no grant option for anybody.
  const acl = (await DB.after.query(`
    SELECT has_function_privilege('authenticated', 'public.member_revoke(uuid, uuid)', 'EXECUTE') AS authd,
           has_function_privilege('authenticated', 'public.member_revoke(uuid, uuid)', 'EXECUTE WITH GRANT OPTION') AS delegable,
           has_function_privilege('anon', 'public.member_revoke(uuid, uuid)', 'EXECUTE') AS anon
  `)).rows[0];
  assert.equal(acl.authd, true, 'authenticated must still hold plain EXECUTE');
  assert.equal(acl.delegable, false, 'the CASCADE revoke must have reset any grant option');
  assert.equal(acl.anon, false, 'anon must reach nothing');

  // Deviation D-b landed: the catalog comment names the correction.
  const comment = (await DB.after.query(
    "SELECT obj_description(to_regprocedure('public.member_revoke(uuid, uuid)')::oid, 'pg_proc') AS c",
  )).rows[0].c;
  assert.match(comment, /0009:/, 'the function comment must carry the 0009 correction');
});

test('T6b — 0009 applies onto a database that ALREADY carries an inflated audit row, and rewrites nothing', async () => {
  // This is the real staging shape: `activity_log` id 12 on sa-staging records
  // devices_revoked = 2 for a call that transitioned one device. The migration
  // must land on top of that, warn about it, and leave it exactly as it is —
  // audit history is immutable and the fix is forward-only.
  const db = DB.before;
  const orgId = STATE.before.orgId;

  const auditBefore = (await db.query(
    'SELECT id, action, target_id, detail FROM public.activity_log ORDER BY id',
  )).rows;
  const inflated = auditBefore.filter(
    (r) => r.action === 'member.revoke' && r.detail.devices_revoked === 2,
  );
  assert.ok(
    inflated.length >= 1,
    'the 0008 database must be carrying at least one inflated row, or this test proves nothing',
  );

  await db.exec(readPlatformMigration(MIGRATION_0009));

  const auditAfter = (await db.query(
    'SELECT id, action, target_id, detail FROM public.activity_log ORDER BY id',
  )).rows;
  assert.deepEqual(
    auditAfter, auditBefore,
    '0009 rewrote an activity_log row. It must never: the honest record is what the call reported, and it is the evidence for this fix.',
  );

  // …and from here on, the same database tells the truth. Re-admit Zoe, re-enrol
  // ONE of her install ids (which un-revokes that row and leaves the other
  // revoked), and revoke again: the very call that answered 2 before now
  // answers 1, on a database whose history still says 2.
  const invite = await callCommitted(db, {
    userId: OWNER,
    sql: 'SELECT public.invitation_issue($1, $2, $3::public.org_role, $4::interval) AS r',
    params: [orgId, ZOE_EMAIL, 'manager', '7 days'],
  });
  await callCommitted(db, {
    userId: ZOE,
    sql: 'SELECT public.invitation_accept($1) AS r',
    params: [invite.token],
  });
  await callCommitted(db, {
    userId: ZOE,
    sql: 'SELECT public.device_enroll($1, $2, $3) AS r',
    params: [orgId, INSTALL_Z1, 'Zoe Mac 1'],
  });

  const rows = await devicesOf(db, orgId, ZOE);
  assert.equal(rows.filter((r) => r.revoked_at === null).length, 1, 'exactly one live device');
  assert.equal(rows.filter((r) => r.revoked_at !== null).length, 1, 'and one still revoked');

  const corrected = await revokeMember(db, orgId, ZOE);
  assert.equal(corrected.replayed, false, 'a fresh admission is a fresh revocation');
  assert.equal(
    corrected.devices_revoked, 1,
    'after the apply, the same database reports the TRUE count — the fix is forward-only, not retroactive',
  );
  assert.equal(
    (await db.query(
      "SELECT count(*)::int AS n FROM public.activity_log WHERE action='member.revoke' AND (detail->>'devices_revoked')::int = 2",
    )).rows[0].n,
    inflated.length,
    'the historical inflated rows are still there, unchanged and uncounted-against',
  );
});

test('T7 — 0009 REFUSES to overwrite a member_revoke that is not the body it corrects', async () => {
  // CREATE OR REPLACE is silent about what it replaced. 0009 §0's last
  // precondition exists so this file can never quietly destroy somebody else's
  // work — and a guard nobody has seen fire is worth exactly as much as no guard.
  await DB.before.exec(`
    CREATE OR REPLACE FUNCTION public.member_revoke(p_org_id uuid, p_user_id uuid)
    RETURNS jsonb
    LANGUAGE plpgsql
    VOLATILE
    SECURITY DEFINER
    SET search_path = ''
    AS $stub$
    BEGIN
      RETURN pg_catalog.jsonb_build_object('org_id', p_org_id, 'user_id', p_user_id, 'stub', true);
    END
    $stub$;
  `);

  await assert.rejects(
    () => DB.before.exec(readPlatformMigration(MIGRATION_0009)),
    (error) => {
      assert.match(
        String(error.message ?? error),
        /0009 precondition failed: the deployed public\.member_revoke\(uuid, uuid\) is not the 0008 body this file corrects/,
        `expected the precondition to abort the apply, got: ${error.message ?? error}`,
      );
      return true;
    },
    '0009 applied on top of an unrelated body — the precondition is decorative',
  );

  // `pg_get_functiondef` re-prints the dollar-quote tag as `$function$`, so the
  // stub is identified by its body rather than by the tag it was written with.
  const stillStub = await functionDef(DB.before);
  assert.match(stillStub, /'stub', true/, 'the refused apply must leave the deployed body untouched');
  assert.doesNotMatch(
    stillStub, /GET DIAGNOSTICS v_devices = ROW_COUNT;/,
    'the refused apply must not have installed 0009\'s body over the unrelated one',
  );

  await DB.before.close();
  await DB.after.close();
  DB.before = null;
  DB.after = null;
});
