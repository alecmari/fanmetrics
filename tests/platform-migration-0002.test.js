'use strict';

// S2-P2 — local proof for platform migration 0002 (tenant integrity + invitations).
//
// 0002 is a LOCAL CANDIDATE: it has never been applied to any live project. These
// tests replay it against an in-memory PGlite database exactly the way S2-P1
// replays 0001 (see tests/helpers/pglite-replay.js for the harness contract and
// the deliberate `auth.users` fixture stub), then interrogate the catalog and
// exercise the new constraints with real rows.
//
// What is proven here:
//   1. 0002 applies forward on top of 0001, and a from-empty 0001->0002 replay
//      lands the full table set. Re-applying 0002 is a no-op (Law 3).
//   2. Every composite FK added by §N.2 actually REJECTS a cross-org row, each
//      probe paired with a same-org positive control so a rejection cannot be an
//      accident of unrelated schema.
//   3. The invitations partial-unique semantics, including the expiry limitation
//      recorded as FINDING S2-P2-F1.
//   4. `invitations` has RLS enabled and ZERO policies (default-deny, Law 4).
//   5. Column-level schema pinning. Constraint identity is asserted through
//      conkey/confkey resolved back to COLUMN NAMES (plus the ON DELETE action
//      and, where applicable, the SET NULL column list) — asserting only the
//      referenced TABLE would accept a foreign key into the wrong columns.
//      Pinning covers the 0001 constraints on the touched tables too, which is
//      how "0002 is purely additive" is proven rather than assumed.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  bootPlatformDatabase,
  readPlatformMigration,
  inRollback,
} = require('./helpers/pglite-replay.js');

const MIGRATION_0001 = '0001_team_platform_foundation.sql';
const MIGRATION_0002 = '0002_tenant_integrity_invitations.sql';

const PLATFORM_TABLES_AFTER_0002 = [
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

// Two fully separated tenants. Every cross-org probe below pairs an object from
// org B with a row claiming org A.
const ORG_A = '00000000-0000-4000-8000-00000000a001';
const ORG_B = '00000000-0000-4000-8000-00000000b001';
const USER_A = '00000000-0000-4000-8000-00000000a002';
const USER_B = '00000000-0000-4000-8000-00000000b002';
const ARTIST_A = '00000000-0000-4000-8000-00000000a003';
const ARTIST_B = '00000000-0000-4000-8000-00000000b003';
const DEVICE_A = '00000000-0000-4000-8000-00000000a004';
const DEVICE_B = '00000000-0000-4000-8000-00000000b004';
const NOTE_A = '00000000-0000-4000-8000-00000000a005';
const NOTE_B = '00000000-0000-4000-8000-00000000b005';
const INSTALL_A = '00000000-0000-4000-8000-00000000a006';
const INSTALL_B = '00000000-0000-4000-8000-00000000b006';

const SEED_SQL = `
INSERT INTO auth.users (id) VALUES ('${USER_A}'), ('${USER_B}');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('${ORG_A}', 'Org A', '${USER_A}'),
  ('${ORG_B}', 'Org B', '${USER_B}');

INSERT INTO public.org_members (org_id, user_id, role, status) VALUES
  ('${ORG_A}', '${USER_A}', 'owner', 'active'),
  ('${ORG_B}', '${USER_B}', 'owner', 'active');

INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('${ARTIST_A}', '${ORG_A}', 'Artist A'),
  ('${ARTIST_B}', '${ORG_B}', 'Artist B');

INSERT INTO public.devices (id, org_id, user_id, install_id, device_label) VALUES
  ('${DEVICE_A}', '${ORG_A}', '${USER_A}', '${INSTALL_A}', 'Device A'),
  ('${DEVICE_B}', '${ORG_B}', '${USER_B}', '${INSTALL_B}', 'Device B');

INSERT INTO public.journal_notes (id, org_id, author_user_id, body) VALUES
  ('${NOTE_A}', '${ORG_A}', '${USER_A}', 'note in org A'),
  ('${NOTE_B}', '${ORG_B}', '${USER_B}', 'note in org B');
`;

// Foreign keys with both endpoints resolved to column names, in key order.
const FK_CATALOG_QUERY = `
SELECT
  c.conname,
  (
    SELECT array_agg(a.attname::text ORDER BY k.ord)
    FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
  ) AS source_columns,
  c.confrelid::regclass::text AS referenced,
  (
    SELECT array_agg(a.attname::text ORDER BY k.ord)
    FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
  ) AS target_columns,
  c.confdeltype::text AS on_delete,
  (
    SELECT array_agg(a.attname::text ORDER BY k.ord)
    FROM unnest(c.confdelsetcols) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
  ) AS set_null_columns
FROM pg_constraint c
WHERE c.contype = 'f' AND c.conrelid = $1::regclass
ORDER BY c.conname
`;

async function foreignKeys(db, table) {
  const res = await db.query(FK_CATALOG_QUERY, [table]);
  return res.rows.map((r) => ({
    conname: r.conname,
    source_columns: r.source_columns,
    referenced: r.referenced,
    target_columns: r.target_columns,
    on_delete: r.on_delete,
    set_null_columns: r.set_null_columns,
  }));
}

let db = null;

test.before(async () => {
  db = await bootPlatformDatabase([MIGRATION_0001, MIGRATION_0002]);
  await db.exec(SEED_SQL);
});

test.after(async () => {
  if (db) await db.close();
});

// ---------------------------------------------------------------------------
// (a) forward apply 0001 -> 0002
// ---------------------------------------------------------------------------
test('0002: applies forward on a database that already holds 0001', async () => {
  const forward = await bootPlatformDatabase([MIGRATION_0001]);
  try {
    const before = await forward.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'invitations'"
    );
    assert.deepEqual(before.rows, [], '0001 alone must not create invitations');

    const beforeFks = await foreignKeys(forward, 'public.artist_access');
    assert.equal(
      beforeFks.some((fk) => fk.conname === 'artist_access_artist_org_fkey'),
      false,
      'the composite artist FK is 0002 scope, not 0001'
    );

    const beforeShares = await forward.query(`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'journal_note_shares' AND column_name = 'org_id'
    `);
    assert.deepEqual(beforeShares.rows, [], 'journal_note_shares.org_id is added by 0002');

    await forward.exec(readPlatformMigration(MIGRATION_0002));

    const after = await forward.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'invitations'"
    );
    assert.deepEqual(after.rows.map((r) => r.tablename), ['invitations']);

    const afterFks = await foreignKeys(forward, 'public.artist_access');
    assert.equal(
      afterFks.some((fk) => fk.conname === 'artist_access_artist_org_fkey'),
      true
    );
  } finally {
    await forward.close();
  }
});

// ---------------------------------------------------------------------------
// (b) full replay from empty + idempotent re-apply
// ---------------------------------------------------------------------------
test('0002: full 0001 -> 0002 replay from empty lands all 15 platform tables', async () => {
  const tables = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
  );
  assert.deepEqual(tables.rows.map((r) => r.tablename), PLATFORM_TABLES_AFTER_0002);
});

test('0002: re-applying the file is a no-op (additive + idempotent, Law 3)', async () => {
  const replay = await bootPlatformDatabase([MIGRATION_0001, MIGRATION_0002]);
  try {
    const snapshot = async () => {
      const res = await replay.query(`
        SELECT conname, conrelid::regclass::text AS rel, contype::text AS kind
        FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace
        ORDER BY rel, conname
      `);
      return res.rows;
    };
    const before = await snapshot();
    await replay.exec(readPlatformMigration(MIGRATION_0002));
    await replay.exec(readPlatformMigration(MIGRATION_0002));
    assert.deepEqual(await snapshot(), before, 're-running 0002 must not add or drop constraints');
  } finally {
    await replay.close();
  }
});

// ---------------------------------------------------------------------------
// (e) cross-org probes — one per composite FK added by 0002.
//
// Each case inserts a row that is valid against every OTHER constraint and
// violates exactly the named composite FK, and is paired with a same-org
// positive control proving the identical statement shape succeeds in-org.
// ---------------------------------------------------------------------------
const CROSS_ORG_PROBES = [
  {
    label: 'artist_access cannot grant an artist that belongs to another org',
    constraint: 'artist_access_artist_org_fkey',
    sql: `INSERT INTO public.artist_access (org_id, subject_user_id, artist_id) VALUES ($1, $2, $3)`,
    bad: [ORG_A, USER_A, ARTIST_B],
    good: [ORG_A, USER_A, ARTIST_A],
  },
  {
    label: 'journal_notes cannot anchor to an artist from another org',
    constraint: 'journal_notes_artist_org_fkey',
    sql: `INSERT INTO public.journal_notes (org_id, author_user_id, artist_id, body) VALUES ($1, $2, $3, 'probe')`,
    bad: [ORG_A, USER_A, ARTIST_B],
    good: [ORG_A, USER_A, ARTIST_A],
  },
  {
    label: 'journal_notes cannot be authored by a non-member of its own org',
    constraint: 'journal_notes_org_author_fkey',
    sql: `INSERT INTO public.journal_notes (org_id, author_user_id, body) VALUES ($1, $2, 'probe')`,
    bad: [ORG_A, USER_B],
    good: [ORG_A, USER_A],
  },
  {
    label: 'journal_note_shares cannot claim an org other than its note’s org',
    constraint: 'journal_note_shares_note_org_fkey',
    sql: `INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id) VALUES ($1, $2, $3)`,
    bad: [NOTE_B, ORG_A, USER_A],
    good: [NOTE_A, ORG_A, USER_A],
  },
  {
    label: 'journal_note_shares cannot target a recipient outside the note’s org',
    constraint: 'journal_note_shares_org_recipient_fkey',
    sql: `INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id) VALUES ($1, $2, $3)`,
    bad: [NOTE_A, ORG_A, USER_B],
    good: [NOTE_A, ORG_A, USER_A],
  },
  {
    label: 'journal_note_mentions cannot claim an org other than its note’s org',
    constraint: 'journal_note_mentions_note_org_fkey',
    sql: `INSERT INTO public.journal_note_mentions (note_id, org_id, mentioned_user_id) VALUES ($1, $2, $3)`,
    bad: [NOTE_B, ORG_A, USER_A],
    good: [NOTE_A, ORG_A, USER_A],
  },
  {
    label: 'journal_note_mentions cannot mention a user outside the note’s org',
    constraint: 'journal_note_mentions_org_mentioned_fkey',
    sql: `INSERT INTO public.journal_note_mentions (note_id, org_id, mentioned_user_id) VALUES ($1, $2, $3)`,
    bad: [NOTE_A, ORG_A, USER_B],
    good: [NOTE_A, ORG_A, USER_A],
  },
  {
    label: 'error_reports cannot attribute a device belonging to another org',
    constraint: 'error_reports_device_org_fkey',
    sql: `INSERT INTO public.error_reports (org_id, device_id) VALUES ($1, $2)`,
    bad: [ORG_A, DEVICE_B],
    good: [ORG_A, DEVICE_A],
  },
];

for (const probe of CROSS_ORG_PROBES) {
  test(`0002 cross-org: ${probe.label}`, async () => {
    await inRollback(db, async () => {
      await assert.rejects(
        () => db.query(probe.sql, probe.bad),
        (err) => {
          assert.equal(err.code, '23503', 'must fail as a foreign-key violation');
          assert.equal(err.constraint, probe.constraint);
          return true;
        }
      );
    });

    // Positive control: same statement, same-org operands, must succeed.
    await inRollback(db, async () => {
      const res = await db.query(probe.sql, probe.good);
      assert.equal(res.affectedRows, 1, 'the same-org insert must be accepted');
    });
  });
}

test('0002: a NULL artist_id still satisfies the composite artist FK (nullable artist tolerated)', async () => {
  await inRollback(db, async () => {
    const res = await db.query(
      `INSERT INTO public.journal_notes (org_id, author_user_id, artist_id, body) VALUES ($1, $2, NULL, 'no artist')`,
      [ORG_A, USER_A]
    );
    assert.equal(res.affectedRows, 1);
  });
});

test('0002: deleting an artist nulls journal_notes.artist_id without touching org_id', async () => {
  await inRollback(db, async () => {
    await db.query(
      `INSERT INTO public.journal_notes (id, org_id, author_user_id, artist_id, body)
       VALUES ($1, $2, $3, $4, 'anchored')`,
      ['00000000-0000-4000-8000-00000000a007', ORG_A, USER_A, ARTIST_A]
    );
    await db.query('DELETE FROM public.artists WHERE id = $1', [ARTIST_A]);
    const res = await db.query(
      'SELECT org_id, artist_id FROM public.journal_notes WHERE id = $1',
      ['00000000-0000-4000-8000-00000000a007']
    );
    assert.equal(res.rows.length, 1, 'the note must survive its artist being deleted');
    assert.equal(res.rows[0].artist_id, null);
    assert.equal(res.rows[0].org_id, ORG_A, 'org_id must NOT be nulled by the composite FK');
  });
});

test('0002: deleting a device nulls error_reports.device_id without touching org_id', async () => {
  await inRollback(db, async () => {
    await db.query(
      `INSERT INTO public.error_reports (id, org_id, device_id, message) VALUES ($1, $2, $3, 'boom')`,
      ['00000000-0000-4000-8000-00000000a008', ORG_A, DEVICE_A]
    );
    await db.query('DELETE FROM public.devices WHERE id = $1', [DEVICE_A]);
    const res = await db.query(
      'SELECT org_id, device_id FROM public.error_reports WHERE id = $1',
      ['00000000-0000-4000-8000-00000000a008']
    );
    assert.equal(res.rows.length, 1, 'the report must survive its device being deleted');
    assert.equal(res.rows[0].device_id, null);
    assert.equal(res.rows[0].org_id, ORG_A, 'org_id must NOT be nulled by the composite FK');
  });
});

// ---------------------------------------------------------------------------
// Deletion behaviour of the new FKs into org_members.
//
// The composite FKs added by 0002 make org_members a parent of content and
// attachment rows, which means 0002 owns three deletion paths that did not
// exist before it. All three are exercised against real rows, because an
// ON DELETE action asserted only from the catalog proves nothing about what
// actually happens to the data.
//
// The line 0002 draws: CONTENT (journal_notes) refuses a hard membership
// delete; ATTACHMENT rows (shares, mentions) cascade with the membership, the
// way 0001 already cascades artist_access and devices. Tenant teardown and
// user deletion both keep working.
// ---------------------------------------------------------------------------

// Everything in org A that a teardown has to reach, added inside the caller's
// transaction. Returns nothing; the caller counts what survives.
async function populateOrgA(target) {
  await target.query(`INSERT INTO public.licenses (org_id) VALUES ($1)`, [ORG_A]);
  await target.query(`INSERT INTO public.license_seats (org_id, user_id) VALUES ($1, $2)`, [ORG_A, USER_A]);
  await target.query(
    `INSERT INTO public.artist_access (org_id, subject_user_id, artist_id) VALUES ($1, $2, $3)`,
    [ORG_A, USER_A, ARTIST_A]
  );
  await target.query(
    `INSERT INTO public.error_reports (org_id, device_id, message) VALUES ($1, $2, 'boom')`,
    [ORG_A, DEVICE_A]
  );
  await target.query(
    `INSERT INTO public.activity_log (org_id, action) VALUES ($1, 'probe')`,
    [ORG_A]
  );
  await target.query(
    `INSERT INTO public.journal_note_replies (note_id, author_user_id, body) VALUES ($1, $2, 'reply')`,
    [NOTE_A, USER_A]
  );
  await target.query(
    `INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id) VALUES ($1, $2, $3)`,
    [NOTE_A, ORG_A, USER_A]
  );
  await target.query(
    `INSERT INTO public.journal_note_mentions (note_id, org_id, mentioned_user_id) VALUES ($1, $2, $3)`,
    [NOTE_A, ORG_A, USER_A]
  );
  await insertInvite(target, { token: 'teardown-invite' });
}

async function orgACounts(target) {
  const res = await target.query(
    `SELECT
       (SELECT count(*) FROM public.licenses WHERE org_id = $1) AS licenses,
       (SELECT count(*) FROM public.license_seats WHERE org_id = $1) AS license_seats,
       (SELECT count(*) FROM public.artists WHERE org_id = $1) AS artists,
       (SELECT count(*) FROM public.artist_access WHERE org_id = $1) AS artist_access,
       (SELECT count(*) FROM public.devices WHERE org_id = $1) AS devices,
       (SELECT count(*) FROM public.error_reports WHERE org_id = $1) AS error_reports,
       (SELECT count(*) FROM public.activity_log WHERE org_id = $1) AS activity_log,
       (SELECT count(*) FROM public.journal_notes WHERE org_id = $1) AS journal_notes,
       (SELECT count(*) FROM public.journal_note_replies r
          JOIN public.journal_notes n ON n.id = r.note_id WHERE n.org_id = $1) AS journal_note_replies,
       (SELECT count(*) FROM public.journal_note_shares WHERE org_id = $1) AS journal_note_shares,
       (SELECT count(*) FROM public.journal_note_mentions WHERE org_id = $1) AS journal_note_mentions,
       (SELECT count(*) FROM public.invitations WHERE org_id = $1) AS invitations,
       (SELECT count(*) FROM public.org_members WHERE org_id = $1) AS org_members`,
    [ORG_A]
  );
  return Object.fromEntries(Object.entries(res.rows[0]).map(([k, v]) => [k, Number(v)]));
}

test('0002: tenant teardown still works — DELETE FROM orgs removes every org-scoped row', async () => {
  await inRollback(db, async () => {
    await populateOrgA(db);
    const before = await orgACounts(db);
    assert.equal(
      Object.values(before).every((n) => n > 0),
      true,
      `every org-A table must be populated before the teardown probe: ${JSON.stringify(before)}`
    );

    await db.query('DELETE FROM public.orgs WHERE id = $1', [ORG_A]);

    const after = await orgACounts(db);
    assert.deepEqual(
      Object.entries(after).filter(([, n]) => n !== 0),
      [],
      'deleting the org must leave nothing behind'
    );

    // Org B is untouched.
    const other = await db.query('SELECT count(*) AS n FROM public.journal_notes WHERE org_id = $1', [ORG_B]);
    assert.equal(Number(other.rows[0].n), 1, 'the other tenant must survive');
  });
});

test('0002: deleting a member auth.users row removes their content, org intact (no NO ACTION deadlock)', async () => {
  const MEMBER = '00000000-0000-4000-8000-00000000a00a';
  const MEMBER_NOTE = '00000000-0000-4000-8000-00000000a00b';
  await inRollback(db, async () => {
    await populateOrgA(db);
    await db.query('INSERT INTO auth.users (id) VALUES ($1)', [MEMBER]);
    await db.query(
      `INSERT INTO public.org_members (org_id, user_id, role, status) VALUES ($1, $2, 'manager', 'active')`,
      [ORG_A, MEMBER]
    );
    await db.query(
      `INSERT INTO public.journal_notes (id, org_id, author_user_id, body) VALUES ($1, $2, $3, 'member note')`,
      [MEMBER_NOTE, ORG_A, MEMBER]
    );
    await db.query(
      `INSERT INTO public.journal_note_shares (note_id, org_id, recipient_user_id) VALUES ($1, $2, $3)`,
      [MEMBER_NOTE, ORG_A, MEMBER]
    );
    await db.query(
      `INSERT INTO public.journal_note_mentions (note_id, org_id, mentioned_user_id) VALUES ($1, $2, $3)`,
      [MEMBER_NOTE, ORG_A, MEMBER]
    );

    // The user's membership row and their notes are BOTH cascade targets of
    // auth.users. If the NO ACTION author FK were checked against a half-torn
    // state this statement would raise 23503; it must not.
    await db.query('DELETE FROM auth.users WHERE id = $1', [MEMBER]);

    const res = await db.query(
      `SELECT
         (SELECT count(*) FROM public.journal_notes WHERE author_user_id = $1) AS notes,
         (SELECT count(*) FROM public.journal_note_shares WHERE recipient_user_id = $1) AS shares,
         (SELECT count(*) FROM public.journal_note_mentions WHERE mentioned_user_id = $1) AS mentions,
         (SELECT count(*) FROM public.org_members WHERE user_id = $1) AS memberships,
         (SELECT count(*) FROM public.orgs WHERE id = $2) AS orgs,
         (SELECT count(*) FROM public.journal_notes WHERE org_id = $2) AS org_notes`,
      [MEMBER, ORG_A]
    );
    assert.deepEqual(
      Object.fromEntries(Object.entries(res.rows[0]).map(([k, v]) => [k, Number(v)])),
      { notes: 0, shares: 0, mentions: 0, memberships: 0, orgs: 1, org_notes: 1 },
      'the deleted user leaves, the org and other members’ notes stay'
    );
  });
});

test('0002: a hard org_members delete is REFUSED while the member still has notes', async () => {
  await inRollback(db, async () => {
    await populateOrgA(db);

    await db.exec('SAVEPOINT member_delete_probe');
    await assert.rejects(
      () => db.query('DELETE FROM public.org_members WHERE org_id = $1 AND user_id = $2', [ORG_A, USER_A]),
      (err) => {
        assert.equal(err.code, '23503');
        assert.equal(
          err.constraint,
          'journal_notes_org_author_fkey',
          'content must not be destroyed by a membership row delete'
        );
        return true;
      }
    );
    await db.exec('ROLLBACK TO SAVEPOINT member_delete_probe');

    // Once the content is gone the membership row can be removed, and its
    // ATTACHMENT rows (shares/mentions) cascade with it exactly as 0001's
    // artist_access and devices already do.
    await db.query('DELETE FROM public.journal_notes WHERE org_id = $1', [ORG_A]);
    const res = await db.query(
      'DELETE FROM public.org_members WHERE org_id = $1 AND user_id = $2',
      [ORG_A, USER_A]
    );
    assert.equal(res.affectedRows, 1);
    const after = await orgACounts(db);
    assert.equal(after.journal_note_shares, 0);
    assert.equal(after.journal_note_mentions, 0);
    assert.equal(after.artist_access, 0, '0001 already cascades artist_access from org_members');
    assert.equal(after.devices, 0, '0001 already cascades devices from org_members');
  });
});

// ---------------------------------------------------------------------------
// (c) + (d) invitations partial-unique semantics
// ---------------------------------------------------------------------------
// `expiresAt` is a SQL expression written by the test itself (never user input)
// because `now() + interval` has to be evaluated server-side.
async function insertInvite(target, opts = {}) {
  const {
    org = ORG_A,
    email = 'invitee@example.com',
    token,
    expiresAt = "now() + interval '7 days'",
    accepted = null,
    revoked = null,
  } = opts;
  const sql = `
    INSERT INTO public.invitations
      (org_id, email, role, token_hash, invited_by, expires_at, accepted_at, revoked_at)
    VALUES ($1, $2, 'manager', $3, $4, ${expiresAt}, $5, $6)
  `;
  return target.query(sql, [org, email, token, USER_A, accepted, revoked]);
}

test('0002 invitations: a second ACTIVE invitation for the same (org_id, email) is rejected', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'hash-active-1' });
    await assert.rejects(
      () => insertInvite(db, { token: 'hash-active-2' }),
      (err) => {
        assert.equal(err.code, '23505', 'must fail as a unique violation');
        assert.equal(err.constraint, 'invitations_active_uniq');
        return true;
      }
    );
  });
});

test('0002 invitations: the same email in a DIFFERENT org is unaffected', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'hash-org-a' });
    const res = await insertInvite(db, { org: ORG_B, token: 'hash-org-b' });
    assert.equal(res.affectedRows, 1);
  });
});

test('0002 invitations: an ACCEPTED invitation does not block a new active one', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'hash-accepted', accepted: new Date('2026-01-01T00:00:00Z') });
    const res = await insertInvite(db, { token: 'hash-after-accepted' });
    assert.equal(res.affectedRows, 1);
  });
});

test('0002 invitations: a REVOKED invitation does not block a new active one', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'hash-revoked', revoked: new Date('2026-01-01T00:00:00Z') });
    const res = await insertInvite(db, { token: 'hash-after-revoked' });
    assert.equal(res.affectedRows, 1);
  });
});

test('0002 invitations: accepted AND revoked rows can pile up for one (org_id, email)', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'pile-1', accepted: new Date('2026-01-01T00:00:00Z') });
    await insertInvite(db, { token: 'pile-2', revoked: new Date('2026-02-01T00:00:00Z') });
    await insertInvite(db, { token: 'pile-3', accepted: new Date('2026-03-01T00:00:00Z') });
    const res = await insertInvite(db, { token: 'pile-4' });
    assert.equal(res.affectedRows, 1, 'exactly one ACTIVE row is the invariant, not one row total');
  });
});

// ---------------------------------------------------------------------------
// FINDING S2-P2-F1 (characterization, NOT a request to change the SQL).
//
// A partial index predicate must be IMMUTABLE; now() is STABLE, so expiry
// cannot participate in `invitations_active_uniq`. An invitation that is past
// expires_at but was never revoked therefore STILL blocks a new invitation to
// the same (org_id, email). This test pins that behaviour deliberately: if a
// later migration teaches the schema to treat expiry as inactive (e.g. an
// expiry sweep stamping revoked_at, or a state column), THIS TEST IS EXPECTED
// TO GO RED and must be updated on purpose.
// ---------------------------------------------------------------------------
test('0002 invitations: FINDING S2-P2-F1 — a merely EXPIRED invitation still blocks a new one', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'hash-expired', expiresAt: "now() - interval '30 days'" });

    // The rejection aborts the surrounding transaction, so it is taken inside a
    // savepoint — the assertions after it need a live transaction.
    await db.exec('SAVEPOINT expired_probe');
    await assert.rejects(
      () => insertInvite(db, { token: 'hash-after-expired' }),
      (err) => {
        assert.equal(err.code, '23505');
        assert.equal(err.constraint, 'invitations_active_uniq');
        return true;
      }
    );
    await db.exec('ROLLBACK TO SAVEPOINT expired_probe');

    // ... and the documented 0003 workaround (revoke, then re-invite) works today.
    await db.query(
      `UPDATE public.invitations SET revoked_at = now() WHERE token_hash = 'hash-expired'`
    );
    const res = await insertInvite(db, { token: 'hash-after-expired-revoked' });
    assert.equal(res.affectedRows, 1);
  });
});

test('0002 invitations: the active-unique predicate is expiry-free and contains no volatile call', async () => {
  const res = await db.query(`
    SELECT indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'invitations' AND indexname = 'invitations_active_uniq'
  `);
  assert.equal(res.rows.length, 1, 'invitations_active_uniq must exist');
  const def = res.rows[0].indexdef;
  assert.match(def, /CREATE UNIQUE INDEX/);
  assert.match(def, /USING btree \(org_id, email\)/);
  assert.match(def, /WHERE \(\(accepted_at IS NULL\) AND \(revoked_at IS NULL\)\)/);
  assert.equal(/now\(\)/.test(def), false, 'index predicates must be IMMUTABLE — see FINDING S2-P2-F1');
});

test('0002 invitations: email must be stored normalized (lower + trimmed)', async () => {
  for (const bad of ['Invitee@Example.com', ' invitee@example.com', 'invitee@example.com ', '']) {
    await inRollback(db, async () => {
      await assert.rejects(
        () => insertInvite(db, { email: bad, token: `hash-${Buffer.from(bad).toString('hex')}` }),
        (err) => {
          assert.equal(err.code, '23514', `"${bad}" must fail the normalization CHECK`);
          return true;
        }
      );
    });
  }
});

test('0002 invitations: token_hash is unique across orgs', async () => {
  await inRollback(db, async () => {
    await insertInvite(db, { token: 'shared-token' });
    await assert.rejects(
      () => insertInvite(db, { org: ORG_B, email: 'other@example.com', token: 'shared-token' }),
      (err) => {
        assert.equal(err.code, '23505');
        assert.equal(err.constraint, 'invitations_token_hash_key');
        return true;
      }
    );
  });
});

test('0002 invitations: membership is NOT an FK — an invited email need not be a user yet', async () => {
  await inRollback(db, async () => {
    const res = await insertInvite(db, { email: 'nobody-yet@example.com', token: 'hash-stranger' });
    assert.equal(res.affectedRows, 1);
    const fks = await foreignKeys(db, 'public.invitations');
    assert.deepEqual(
      fks.map((fk) => fk.conname).sort(),
      ['invitations_invited_by_fkey', 'invitations_org_id_fkey'],
      'invitations carries no FK asserting an ACTIVE member — status is mutable, that is 0003 policy scope'
    );
  });
});

// ---------------------------------------------------------------------------
// (f) RLS
// ---------------------------------------------------------------------------
test('0002: invitations has RLS ENABLED and the database still holds ZERO policies', async () => {
  const rls = await db.query(`
    SELECT tablename, rowsecurity FROM pg_tables
    WHERE schemaname = 'public' ORDER BY tablename
  `);
  assert.deepEqual(rls.rows.map((r) => r.tablename), PLATFORM_TABLES_AFTER_0002);
  const notEnabled = rls.rows.filter((r) => r.rowsecurity !== true).map((r) => r.tablename);
  assert.deepEqual(notEnabled, [], 'every platform table must have RLS ENABLED after 0002');

  const invitationPolicies = await db.query(`
    SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'invitations'
  `);
  assert.deepEqual(invitationPolicies.rows, [], 'invitations is default-deny until 0003');

  const allPolicies = await db.query(
    "SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public'"
  );
  assert.deepEqual(allPolicies.rows, [], '0002 adds no policy anywhere (Law 4)');
});

// ---------------------------------------------------------------------------
// (g) schema facts, pinned at column level
// ---------------------------------------------------------------------------
test('0002: the three composite-FK targets are UNIQUE (id, org_id), column-pinned', async () => {
  const res = await db.query(`
    SELECT
      c.conrelid::regclass::text AS rel,
      c.conname,
      (
        SELECT array_agg(a.attname::text ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) AS columns
    FROM pg_constraint c
    WHERE c.contype = 'u' AND c.connamespace = 'public'::regnamespace
    ORDER BY rel, c.conname
  `);
  assert.deepEqual(
    res.rows.map((r) => ({ rel: r.rel, conname: r.conname, columns: r.columns })),
    [
      { rel: 'artists', conname: 'artists_id_org_uniq', columns: ['id', 'org_id'] },
      { rel: 'devices', conname: 'devices_id_org_uniq', columns: ['id', 'org_id'] },
      { rel: 'devices', conname: 'devices_install_id_key', columns: ['install_id'] },
      { rel: 'invitations', conname: 'invitations_token_hash_key', columns: ['token_hash'] },
      {
        rel: 'journal_note_replies',
        conname: 'journal_note_replies_id_note_id_key',
        columns: ['id', 'note_id'],
      },
      { rel: 'journal_notes', conname: 'journal_notes_id_org_uniq', columns: ['id', 'org_id'] },
      { rel: 'orgs', conname: 'orgs_slug_key', columns: ['slug'] },
    ],
    'the full UNIQUE-constraint set after 0002, including the 0001 constraints it must not disturb'
  );
});

const EXPECTED_FKS = {
  'public.artist_access': [
    {
      conname: 'artist_access_artist_id_fkey',
      source_columns: ['artist_id'],
      referenced: 'artists',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'artist_access_artist_org_fkey',
      source_columns: ['artist_id', 'org_id'],
      referenced: 'artists',
      target_columns: ['id', 'org_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'artist_access_created_by_fkey',
      source_columns: ['created_by'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'a',
      set_null_columns: null,
    },
    {
      conname: 'artist_access_org_id_subject_user_id_fkey',
      source_columns: ['org_id', 'subject_user_id'],
      referenced: 'org_members',
      target_columns: ['org_id', 'user_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
  ],
  'public.journal_notes': [
    {
      conname: 'journal_notes_artist_id_fkey',
      source_columns: ['artist_id'],
      referenced: 'artists',
      target_columns: ['id'],
      on_delete: 'n',
      set_null_columns: null,
    },
    {
      conname: 'journal_notes_artist_org_fkey',
      source_columns: ['artist_id', 'org_id'],
      referenced: 'artists',
      target_columns: ['id', 'org_id'],
      on_delete: 'n',
      set_null_columns: ['artist_id'],
    },
    {
      conname: 'journal_notes_author_user_id_fkey',
      source_columns: ['author_user_id'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_notes_org_author_fkey',
      source_columns: ['org_id', 'author_user_id'],
      referenced: 'org_members',
      target_columns: ['org_id', 'user_id'],
      // 'a' = NO ACTION: content is not destroyed by a membership row delete.
      on_delete: 'a',
      set_null_columns: null,
    },
    {
      conname: 'journal_notes_org_id_fkey',
      source_columns: ['org_id'],
      referenced: 'orgs',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
  ],
  'public.journal_note_shares': [
    {
      conname: 'journal_note_shares_note_id_fkey',
      source_columns: ['note_id'],
      referenced: 'journal_notes',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_shares_note_org_fkey',
      source_columns: ['note_id', 'org_id'],
      referenced: 'journal_notes',
      target_columns: ['id', 'org_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_shares_org_recipient_fkey',
      source_columns: ['org_id', 'recipient_user_id'],
      referenced: 'org_members',
      target_columns: ['org_id', 'user_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_shares_recipient_user_id_fkey',
      source_columns: ['recipient_user_id'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_shares_shared_by_fkey',
      source_columns: ['shared_by'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'a',
      set_null_columns: null,
    },
  ],
  'public.journal_note_mentions': [
    {
      conname: 'journal_note_mentions_mentioned_user_id_fkey',
      source_columns: ['mentioned_user_id'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_mentions_note_id_fkey',
      source_columns: ['note_id'],
      referenced: 'journal_notes',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_mentions_note_org_fkey',
      source_columns: ['note_id', 'org_id'],
      referenced: 'journal_notes',
      target_columns: ['id', 'org_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_mentions_org_mentioned_fkey',
      source_columns: ['org_id', 'mentioned_user_id'],
      referenced: 'org_members',
      target_columns: ['org_id', 'user_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'journal_note_mentions_reply_id_note_id_fkey',
      source_columns: ['reply_id', 'note_id'],
      referenced: 'journal_note_replies',
      target_columns: ['id', 'note_id'],
      on_delete: 'c',
      set_null_columns: null,
    },
  ],
  'public.error_reports': [
    {
      conname: 'error_reports_device_id_fkey',
      source_columns: ['device_id'],
      referenced: 'devices',
      target_columns: ['id'],
      on_delete: 'n',
      set_null_columns: null,
    },
    {
      conname: 'error_reports_device_org_fkey',
      source_columns: ['device_id', 'org_id'],
      referenced: 'devices',
      target_columns: ['id', 'org_id'],
      on_delete: 'n',
      set_null_columns: ['device_id'],
    },
    {
      conname: 'error_reports_org_id_fkey',
      source_columns: ['org_id'],
      referenced: 'orgs',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
    {
      conname: 'error_reports_user_id_fkey',
      source_columns: ['user_id'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'n',
      set_null_columns: null,
    },
  ],
  'public.invitations': [
    {
      conname: 'invitations_invited_by_fkey',
      source_columns: ['invited_by'],
      referenced: 'auth.users',
      target_columns: ['id'],
      on_delete: 'a',
      set_null_columns: null,
    },
    {
      conname: 'invitations_org_id_fkey',
      source_columns: ['org_id'],
      referenced: 'orgs',
      target_columns: ['id'],
      on_delete: 'c',
      set_null_columns: null,
    },
  ],
};

for (const [table, expected] of Object.entries(EXPECTED_FKS)) {
  test(`0002 schema pin: ${table} foreign keys, endpoints resolved to column names`, async () => {
    assert.deepEqual(await foreignKeys(db, table), expected);
  });
}

test('0002 schema pin: invitations column shape', async () => {
  const res = await db.query(`
    SELECT column_name, udt_schema, udt_name, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invitations'
    ORDER BY ordinal_position
  `);
  assert.deepEqual(
    res.rows.map((r) => ({
      column_name: r.column_name,
      type: `${r.udt_schema}.${r.udt_name}`,
      is_nullable: r.is_nullable,
      column_default: r.column_default,
    })),
    [
      { column_name: 'id', type: 'pg_catalog.uuid', is_nullable: 'NO', column_default: 'gen_random_uuid()' },
      { column_name: 'org_id', type: 'pg_catalog.uuid', is_nullable: 'NO', column_default: null },
      { column_name: 'email', type: 'pg_catalog.text', is_nullable: 'NO', column_default: null },
      { column_name: 'role', type: 'public.org_role', is_nullable: 'NO', column_default: "'viewer'::org_role" },
      { column_name: 'token_hash', type: 'pg_catalog.text', is_nullable: 'NO', column_default: null },
      { column_name: 'invited_by', type: 'pg_catalog.uuid', is_nullable: 'YES', column_default: null },
      { column_name: 'expires_at', type: 'pg_catalog.timestamptz', is_nullable: 'NO', column_default: null },
      { column_name: 'accepted_at', type: 'pg_catalog.timestamptz', is_nullable: 'YES', column_default: null },
      { column_name: 'revoked_at', type: 'pg_catalog.timestamptz', is_nullable: 'YES', column_default: null },
      { column_name: 'created_at', type: 'pg_catalog.timestamptz', is_nullable: 'NO', column_default: 'now()' },
    ]
  );
});

test('0002 schema pin: journal_note_shares and journal_note_mentions carry NOT NULL org_id', async () => {
  const res = await db.query(`
    SELECT table_name, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'org_id'
      AND table_name IN ('journal_note_shares', 'journal_note_mentions')
    ORDER BY table_name
  `);
  assert.deepEqual(
    res.rows.map((r) => ({ table_name: r.table_name, is_nullable: r.is_nullable })),
    [
      { table_name: 'journal_note_mentions', is_nullable: 'NO' },
      { table_name: 'journal_note_shares', is_nullable: 'NO' },
    ]
  );
});

test('0002: the org_id backfill copies the parent note org (proven on a populated table)', async () => {
  // The staging tables are empty, so the UPDATE in 0002 is a no-op there. This
  // proves the backfill statement itself is correct by running 0002 against a
  // database that already holds pre-0002 shares/mentions rows.
  const populated = await bootPlatformDatabase([MIGRATION_0001]);
  try {
    await populated.exec(SEED_SQL);
    await populated.query(
      `INSERT INTO public.journal_note_shares (note_id, recipient_user_id) VALUES ($1, $2), ($3, $4)`,
      [NOTE_A, USER_A, NOTE_B, USER_B]
    );
    await populated.query(
      `INSERT INTO public.journal_note_mentions (note_id, mentioned_user_id) VALUES ($1, $2), ($3, $4)`,
      [NOTE_A, USER_A, NOTE_B, USER_B]
    );

    await populated.exec(readPlatformMigration(MIGRATION_0002));

    const shares = await populated.query(
      'SELECT note_id, org_id FROM public.journal_note_shares ORDER BY note_id'
    );
    const mentions = await populated.query(
      'SELECT note_id, org_id FROM public.journal_note_mentions ORDER BY note_id'
    );
    const expected = [
      { note_id: NOTE_A, org_id: ORG_A },
      { note_id: NOTE_B, org_id: ORG_B },
    ].sort((x, y) => (x.note_id < y.note_id ? -1 : 1));
    assert.deepEqual(shares.rows.map((r) => ({ note_id: r.note_id, org_id: r.org_id })), expected);
    assert.deepEqual(mentions.rows.map((r) => ({ note_id: r.note_id, org_id: r.org_id })), expected);
  } finally {
    await populated.close();
  }
});

test('0002: no mesh relay object from the frozen legacy stream leaks into the replayed database', async () => {
  const meshOnly = ['org_peers', 'org_invites', 'org_join_requests', 'org_key_envelopes',
    'conn_freshness', 'sync_deltas', 'sync_acks', 'scrape_locks',
    'relay_system_heartbeat', 'org_heartbeat'];
  const res = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY ($1)",
    [meshOnly]
  );
  assert.deepEqual(res.rows, [], 'the legacy mesh stream must never be co-applied with the platform stream');
});
