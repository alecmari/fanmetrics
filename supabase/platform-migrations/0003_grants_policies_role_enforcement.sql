-- Team Platform cloud foundation — migration 0003 (grants, policies, role enforcement).
--
-- Scope: U1.2 / breakdown v1.3 §2.3 (four layers A-D), OWNER-RULINGS ⑤ (roles and
-- artist scoping), BUILD-PLAN-AMENDMENTS §M.3 (grants AND policies, never policies
-- alone) and §N.3 (live authorization doctrine), and the BINDING admin-writer
-- amendment in docs/alpha/BREAKDOWN-VALIDATION-AND-AMENDMENTS.md §D.
--
-- LOCAL CANDIDATE. Never applied to any live project by this unit. Forward-only:
-- 0001_team_platform_foundation.sql and 0002_tenant_integrity_invitations.sql are
-- untouched (not one byte), per the never-rewrite-an-applied-file rule in this
-- directory's README.
--
-- Same disjoint-stream rule as 0001/0002: never co-applied with
-- supabase/legacy-mesh-migrations/**, never referenced by FK.
--
-- Additive + idempotent (Law 3). `CREATE POLICY` has no IF NOT EXISTS, so every
-- policy is written as `DROP POLICY IF EXISTS` + `CREATE POLICY`; functions use
-- CREATE OR REPLACE; the one DDL column is added if absent; GRANT and REVOKE are
-- naturally idempotent. `IF NOT EXISTS` on a column addition is idempotent but
-- NOT safe on its own: it accepts an incompatible pre-existing definition. The
-- shape §D requires is therefore ASSERTED against the catalog immediately after
-- the addition, and a mismatch aborts the migration (FINDING S2-P3-R1-F1).
--
-- =============================================================================
-- DESIGN SUMMARY
-- =============================================================================
--
-- AUTHORITY IS DATABASE STATE, NOT TOKEN CLAIMS (§N.3). Not one policy or helper
-- below reads `request.jwt.claims`. Membership, role, artist scope, seat, and
-- revocation are resolved from org_members / license_seats / artist_access /
-- devices at query time. `auth.uid()` is used only to learn WHICH user is asking —
-- the subject identity Supabase proves cryptographically. A stale JWT that still
-- claims `role: owner` therefore buys nothing: the claim is never consulted.
--
-- THE ONE GUC. `app.install_id` (§D) is the single transaction-local setting any
-- predicate reads, and only the evidence-writer predicate reads it. It is set by
-- the ingest RPC (2.12) as its first act; a direct PostgREST write never sets it,
-- so a direct PostgREST write can never satisfy the writer predicate. That is what
-- makes the RPC the sole evidence write path BY CONSTRUCTION rather than by
-- convention.
--
-- ROLE LITERALS. Exactly one POLICY in this file contains a role literal: the
-- `devices` UPDATE policy, `role IN ('owner', 'admin')` — who may SET the writer
-- flag. Zero evidence-class WRITE policies contain one, which is what makes every
-- future capability flip data-only rather than a migration (§D). Role literals do
-- appear in TWO helper functions, and both are ruling-driven rather than
-- convenience:
--   * `sync_authz.can_see_artist` — OWNER-RULINGS ⑤ defines artist READ scope in
--     terms of role (owner/admin: full scope; manager: all artists by default,
--     narrowed by mode='restrict' rows; artist/viewer: explicit mode='grant'
--     rows). ⑤'s own words are "restrictions for managers", so a restrict row
--     never narrows an owner or an admin (FINDING S2-P3-R1-F4).
--   * `sync_authz.is_org_admin` — the admin-class predicate the `devices` SELECT
--     policy needs. A member reads only their OWN device rows; owner/admin read
--     every device in the org because AMENDMENTS §D's honest-UI copy ("Shared
--     evidence is published from [admin device]") requires an administrator to
--     see which device carries the flag (FINDING S2-P3-R1-F2).
-- §D's DDL budget of one column — already spent — forbids re-expressing either as
-- data. The two rules are reconciled explicitly: §D governs the WRITE predicate
-- (no role literals, ever); ⑤ and §D's admin surface govern READ scope (role-
-- shaped by owner ruling). All of it is pinned by static assertions in
-- tests/platform-migration-0003.test.js.
--
-- TWO-LAYER DENIAL (§M.3). Deny must hold at the privilege layer AND the policy
-- layer. Layer A first REVOKEs the default grants this project was measured to
-- carry (the 2026-07-09 sa-staging probe found default SELECT for anon and
-- authenticated), then re-grants only the exact operations each table's policy
-- surface needs. A table with no write grant is denied with `permission denied for
-- table ...`; a table with a write grant but no satisfied policy is denied with
-- `new row violates row-level security policy for table ...`. Both are SQLSTATE
-- 42501 — the message, not the code, is what distinguishes the layers.
--
-- DELETE AND `WITH CHECK` — a recorded expressibility limit. §D asks for the
-- writer predicate as `WITH CHECK` on INSERT, UPDATE and DELETE. PostgreSQL
-- rejects it on a DELETE policy outright, with the measured error
-- "WITH CHECK cannot be applied to SELECT or DELETE":
-- a DELETE policy has only `USING`. The predicate is
-- therefore carried in `USING` for DELETE, which is the only expressible form and
-- is the semantically equivalent gate (the row is invisible to the delete unless
-- this device may write it). Nothing about the rule is weakened; the clause name
-- differs because Postgres has no other clause to offer.
--
-- EVIDENCE CLASS AT 0003. §D names seven evidence tables: observations,
-- import_runs, collection_status, platform_accounts, account_links, artists,
-- ingest_receipts. Verified against the actual 0001+0002 schema: ONLY `artists`
-- exists today. The writer predicate is applied to `artists` here; the other six
-- are recorded as a FORWARD-CARRY REGISTER (bottom of this file) and each must
-- arrive with its own WITH CHECK in the migration that creates it.
--
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Precondition (fail-closed). The Supabase API roles must exist before any
-- REVOKE can mean anything. If they are absent, this is not a Supabase project
-- and the grant layer below would silently no-op — abort instead.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      'migration 0003 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;
END
$$;

-- ===========================================================================
-- LAYER A — PRIVILEGES (§2.3 A.1-A.3, §M.3.3)
-- ===========================================================================

-- A.1 — Revoke the existing default grants. On this project the public schema
-- was MEASURED to carry default SELECT for anon/authenticated (§M.3 probe,
-- 2026-07-09), so today's deny is RLS-only. After this block it is both.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON SCHEMA public FROM anon, PUBLIC;

-- A.2 — Future objects stay closed. Default privileges are per grantor role, so
-- every role that can create objects in `public` must be covered. `postgres` is
-- the migration owner; `supabase_admin` is covered when the current role is a
-- member of it (if it is not, the platform owns that role's defaults and the
-- staging apply must re-verify with the database advisors).
DO $$
DECLARE
  grantor text;
BEGIN
  FOREACH grantor IN ARRAY ARRAY['postgres', 'supabase_admin'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = grantor)
       AND pg_has_role(current_user, grantor, 'MEMBER') THEN
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC', grantor);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC', grantor);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, PUBLIC', grantor);
    END IF;
  END LOOP;
END
$$;

-- A.3 — Schema usage. `anon` gets nothing: enrollment is invite-only through a
-- server-side ceremony (ruling ④ / §N.3), so no anonymous surface is required.
GRANT USAGE ON SCHEMA public TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO service_role';
  END IF;
END
$$;

-- ===========================================================================
-- LAYER D (DDL) — the single column this rule is allowed to add (§D)
--
-- Ordered before the helpers deliberately: a LANGUAGE sql body is parsed and
-- validated when the function is created, so `sync_authz.is_evidence_writer`
-- cannot be defined until the column it reads exists.
-- ===========================================================================
ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS evidence_writer_at timestamptz;

-- FAIL-CLOSED SHAPE ASSERTION (FINDING S2-P3-R1-F1). The statement above is
-- idempotent but it is NOT a guarantee: `IF NOT EXISTS` silently ACCEPTS an
-- incompatible column that already carries that name. A pre-existing
-- `evidence_writer_at timestamptz NOT NULL DEFAULT now()` would leave every
-- device auto-flagged as an evidence writer and collapse the single-writer
-- default — a safety-critical fail-OPEN. The shape §D requires is therefore read
-- back out of the catalog and any mismatch aborts. This is assertion logic, not
-- DDL: it adds no column and no table, so §D's budget of one is untouched.
DO $$
DECLARE
  col record;
BEGIN
  SELECT a.attnotnull AS not_null,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS col_type,
         pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS col_default,
         a.attgenerated AS generated,
         a.attidentity AS identity
    INTO col
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef d
    ON d.adrelid = a.attrelid
   AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.devices'::regclass
    AND a.attname = 'evidence_writer_at'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'migration 0003 precondition failed: public.devices.evidence_writer_at is absent even after the additive statement above';
  END IF;

  IF col.col_type <> 'timestamp with time zone'
     OR col.not_null
     OR col.col_default IS NOT NULL
     OR col.generated <> ''
     OR col.identity <> '' THEN
    RAISE EXCEPTION
      'migration 0003 precondition failed: public.devices.evidence_writer_at must be a nullable timestamptz with no default (§D); found type=%, not_null=%, default=%, generated=%, identity=%',
      col.col_type,
      col.not_null,
      coalesce(col.col_default, '<none>'),
      coalesce(nullif(col.generated, ''), '<none>'),
      coalesce(nullif(col.identity, ''), '<none>');
  END IF;
END
$$;

COMMENT ON COLUMN public.devices.evidence_writer_at IS
  'Nullable, no default (§D). Non-NULL marks this install as an evidence-publishing device. Setting it is the ONLY role-gated operation in this design (devices UPDATE policy, owner/admin); every future capability flip is then data-only.';

-- ===========================================================================
-- LAYER C (part 1) — the unexposed authorization schema
--
-- `sync_authz` is NOT in the PostgREST exposed-schema list, so nothing in it is
-- reachable over the Data API. Granting USAGE to `authenticated` is required
-- because policy expressions are evaluated with the invoking user's privileges —
-- it does not expose the schema.
--
-- Every helper is SECURITY DEFINER with `SET search_path = ''` and fully
-- qualified names. DEFINER is not a convenience here: a policy on `org_members`
-- whose predicate reads `org_members` recurses ("infinite recursion detected in
-- policy for relation ..."). The helpers are the standard break in that cycle,
-- and they are the reason no policy in this file reads a second RLS-protected
-- table directly. Each one takes the org (or note) it is being asked about and
-- checks `auth.uid()` explicitly, so a definer body can never widen a caller's
-- reach beyond their own membership.
-- ===========================================================================
CREATE SCHEMA IF NOT EXISTS sync_authz;

REVOKE ALL ON SCHEMA sync_authz FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA sync_authz TO authenticated;

COMMENT ON SCHEMA sync_authz IS
  'Unexposed authorization helpers (never in the PostgREST exposed-schema list). SECURITY DEFINER bodies with pinned empty search_path; they exist to break RLS policy recursion and to keep authority resolution in one reviewed place.';

-- --- membership / entitlement -------------------------------------------------

CREATE OR REPLACE FUNCTION sync_authz.is_active_member(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members m
    WHERE m.org_id = p_org_id
      AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active'
      AND m.revoked_at IS NULL
  );
$$;

COMMENT ON FUNCTION sync_authz.is_active_member(uuid) IS
  'Active, non-revoked membership resolved from DB state at query time (§N.3). Never reads JWT claims.';

CREATE OR REPLACE FUNCTION sync_authz.has_active_seat(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.license_seats s
    WHERE s.org_id = p_org_id
      AND s.user_id = (SELECT auth.uid())
      AND s.released_at IS NULL
  );
$$;

COMMENT ON FUNCTION sync_authz.has_active_seat(uuid) IS
  'A seat is held while released_at IS NULL (§M.4). Releasing a seat removes access on the next query, with no token change.';

CREATE OR REPLACE FUNCTION sync_authz.is_entitled(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT sync_authz.is_active_member(p_org_id) AND sync_authz.has_active_seat(p_org_id);
$$;

COMMENT ON FUNCTION sync_authz.is_entitled(uuid) IS
  'The base predicate of every policy in 0003: active membership AND a held seat. §N.3 requires membership, role, artist scope, seat and revocation to all resolve from DB state.';

CREATE OR REPLACE FUNCTION sync_authz.member_role(p_org_id uuid)
RETURNS public.org_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.role
  FROM public.org_members m
  WHERE m.org_id = p_org_id
    AND m.user_id = (SELECT auth.uid())
    AND m.status = 'active'
    AND m.revoked_at IS NULL;
$$;

COMMENT ON FUNCTION sync_authz.member_role(uuid) IS
  'The CURRENT role from org_members, never the role claim in a token. Returns NULL for a non-member or a revoked member.';

-- The admin-class predicate. One of the two helpers allowed to carry a role
-- literal, and the reason is §D's administrative surface: the honest-UI copy
-- "Shared evidence is published from [admin device]" only works if an owner or
-- admin can SEE which device is flagged, while an ordinary member must not read
-- other members' install identifiers or public keys (FINDING S2-P3-R1-F2).
-- Defined once so that widening or narrowing the admin class is a single edit.

CREATE OR REPLACE FUNCTION sync_authz.is_org_admin(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members m
    WHERE m.org_id = p_org_id
      AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active'
      AND m.revoked_at IS NULL
      AND m.role IN ('owner', 'admin')
  );
$$;

COMMENT ON FUNCTION sync_authz.is_org_admin(uuid) IS
  'Active, non-revoked membership whose CURRENT role is owner or admin. Read-scope helper only: it gates no write path, and the writer predicate (§D) still carries no role literal.';

-- --- artist scope (OWNER-RULINGS ⑤) ------------------------------------------
--
-- Role literals here are a ruling, not a shortcut: ⑤ defines manager as "ALL
-- ARTISTS by default (opt-out)" while artist and viewer work by explicit grant.
-- artist_access carries both directions — mode='grant' rows enumerate access for
-- artist/viewer, mode='restrict' rows narrow a MANAGER. Expressing this without a
-- role literal would need a new column, and §D's DDL budget for 0003 is exactly
-- one column, already spent.
--
-- The three branches are exhaustive over the five presets and are deliberately
-- asymmetric (FINDING S2-P3-R1-F4): ⑤ says artist_access holds "restrictions for
-- managers", so a restrict row narrows a manager and NEVER an owner or an admin.
-- Owner/admin keep full org scope; the earlier form let any restrict row blind an
-- owner to their own org's artist, which no ruling asks for.

CREATE OR REPLACE FUNCTION sync_authz.can_see_artist(p_org_id uuid, p_artist_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members m
    JOIN public.artists a
      ON a.id = p_artist_id
     AND a.org_id = m.org_id
    WHERE m.org_id = p_org_id
      AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active'
      AND m.revoked_at IS NULL
      AND CASE
            WHEN m.role IN ('artist', 'viewer') THEN EXISTS (
              SELECT 1
              FROM public.artist_access g
              WHERE g.org_id = p_org_id
                AND g.subject_user_id = m.user_id
                AND g.artist_id = p_artist_id
                AND g.mode = 'grant'
            )
            WHEN m.role IN ('owner', 'admin') THEN true
            ELSE NOT EXISTS (
              SELECT 1
              FROM public.artist_access r
              WHERE r.org_id = p_org_id
                AND r.subject_user_id = m.user_id
                AND r.artist_id = p_artist_id
                AND r.mode = 'restrict'
            )
          END
  );
$$;

COMMENT ON FUNCTION sync_authz.can_see_artist(uuid, uuid) IS
  'OWNER-RULINGS ⑤: owner/admin see every org artist (a mode=restrict row does NOT narrow them — ⑤ scopes restrictions to managers); manager sees all org artists MINUS their mode=restrict rows; artist/viewer see only their mode=grant rows. All three directions are forbidden-tested.';

-- --- evidence writer (§D, BINDING) -------------------------------------------

CREATE OR REPLACE FUNCTION sync_authz.is_evidence_writer(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members m
    JOIN public.devices d
      ON d.org_id = m.org_id
     AND d.user_id = m.user_id
    WHERE m.org_id = p_org_id
      AND m.user_id = (SELECT auth.uid())
      AND m.status = 'active'
      AND m.revoked_at IS NULL
      AND d.revoked_at IS NULL
      AND d.evidence_writer_at IS NOT NULL
      AND d.install_id = NULLIF(current_setting('app.install_id', true), '')::uuid
  );
$$;

COMMENT ON FUNCTION sync_authz.is_evidence_writer(uuid) IS
  'Active membership x non-revoked device x install_id = app.install_id GUC x evidence_writer_at IS NOT NULL (§D). Carries NO role literal. With the GUC unset the install_id comparison is NULL, so a direct PostgREST write is denied by construction. LIMITATION: install_id is ASSERTED, not proven, at device granularity (user granularity is proven by the JWT); the two DDL-free upgrade paths are payload signing against devices.public_key, or install_id in the JWT app_metadata.';

-- --- journal reachability -----------------------------------------------------

CREATE OR REPLACE FUNCTION sync_authz.is_note_author(p_note_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.journal_notes n
    WHERE n.id = p_note_id
      AND n.author_user_id = (SELECT auth.uid())
      AND sync_authz.is_entitled(n.org_id)
  );
$$;

CREATE OR REPLACE FUNCTION sync_authz.can_read_note(p_note_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.journal_notes n
    WHERE n.id = p_note_id
      AND sync_authz.is_entitled(n.org_id)
      AND (
        n.author_user_id = (SELECT auth.uid())
        OR n.visibility = 'org'
        OR EXISTS (
          SELECT 1
          FROM public.journal_note_shares s
          WHERE s.note_id = n.id
            AND s.recipient_user_id = (SELECT auth.uid())
        )
      )
      AND (n.artist_id IS NULL OR sync_authz.can_see_artist(n.org_id, n.artist_id))
  );
$$;

COMMENT ON FUNCTION sync_authz.can_read_note(uuid) IS
  'Single definition of note reachability. Replies and mentions delegate to it, which is how ruling ⑥ "replies inherit the parent note visibility" holds by construction rather than by duplicated predicates.';

-- The reader-side predicate carries `is_entitled`, not bare membership (FINDING
-- S2-P3-R1-F5). §N.3 resolves seat state at the protected-data boundary, and
-- every other protected table in this file gates reads on `is_entitled(org_id)`;
-- a co-member's profile is protected data, so an active member holding NO SEAT
-- must read nothing here either. `profiles` keeps a separate self-row branch:
-- your own profile is yours whether or not a seat is currently assigned.
CREATE OR REPLACE FUNCTION sync_authz.shares_org_with(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members mine
    JOIN public.org_members theirs
      ON theirs.org_id = mine.org_id
    WHERE mine.user_id = (SELECT auth.uid())
      AND mine.status = 'active'
      AND mine.revoked_at IS NULL
      AND sync_authz.is_entitled(mine.org_id)
      AND theirs.user_id = p_user_id
      AND theirs.status = 'active'
      AND theirs.revoked_at IS NULL
  );
$$;

COMMENT ON FUNCTION sync_authz.shares_org_with(uuid) IS
  'True when the caller is ENTITLED (active membership AND a held seat) in an org where p_user_id is also an active member. The seat component is deliberate: an unseated member reads no protected data anywhere, profiles included (§N.3).';

-- --- seat / device ceilings (authority for U1.3, not an enforcement point here)
--
-- §M.4 puts the seat ceiling on licenses.seats_total and 0001:146-148 records
-- that the per-user device limit is enforced at ENROLLMENT time reading
-- licenses.devices_per_user, "deliberately NOT a table CHECK". Seat assignment
-- and device enrolment are privileged mutations that run through SECURITY DEFINER
-- RPCs (§N.3), and 0003 grants `authenticated` no INSERT on license_seats or
-- devices at all — so there is no RLS write path for a policy to gate. What 0003
-- owns is the PREDICATE, defined once, in the reviewed place, returning two
-- DISTINGUISHABLE answers; U1.3's RPCs call them and map each to its own typed
-- error. The structural half of the seat rule is already enforced by 0001's
-- partial unique index `license_seats_active_uniq`.

CREATE OR REPLACE FUNCTION sync_authz.seat_available(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    SELECT count(*)
    FROM public.license_seats s
    WHERE s.org_id = p_org_id
      AND s.released_at IS NULL
  ) < (
    SELECT l.seats_total
    FROM public.licenses l
    WHERE l.org_id = p_org_id
  );
$$;

COMMENT ON FUNCTION sync_authz.seat_available(uuid) IS
  'Seat ceiling authority for U1.3 (active license_seats rows vs licenses.seats_total). Returns NULL when the org has no license row — callers must treat NULL as unavailable (fail-closed).';

CREATE OR REPLACE FUNCTION sync_authz.device_slot_available(p_org_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    SELECT count(*)
    FROM public.devices d
    WHERE d.org_id = p_org_id
      AND d.user_id = p_user_id
      AND d.revoked_at IS NULL
  ) < (
    SELECT l.devices_per_user
    FROM public.licenses l
    WHERE l.org_id = p_org_id
  );
$$;

COMMENT ON FUNCTION sync_authz.device_slot_available(uuid, uuid) IS
  'Per-user device ceiling authority for U1.3 (non-revoked devices vs licenses.devices_per_user). A separate function from seat_available so the two denials stay distinguishable at the RPC boundary (ruling ④ honest-failure messages: 7th seat vs 3rd device).';

-- ===========================================================================
-- LAYER B — ROW LEVEL SECURITY
--
-- RLS is re-asserted on all 15 tables even though 0001/0002 already enabled it:
-- 0003 is the file that makes them reachable, so it states the posture it relies
-- on rather than inheriting it silently.
-- ===========================================================================
ALTER TABLE public.orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_seats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.artists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.artist_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.error_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_note_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_note_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_note_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

-- --- orgs ---------------------------------------------------------------------
DROP POLICY IF EXISTS orgs_select_member ON public.orgs;
CREATE POLICY orgs_select_member ON public.orgs
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(id));

GRANT SELECT ON public.orgs TO authenticated;

-- --- licenses -----------------------------------------------------------------
DROP POLICY IF EXISTS licenses_select_member ON public.licenses;
CREATE POLICY licenses_select_member ON public.licenses
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

GRANT SELECT ON public.licenses TO authenticated;

-- --- license_seats ------------------------------------------------------------
DROP POLICY IF EXISTS license_seats_select_member ON public.license_seats;
CREATE POLICY license_seats_select_member ON public.license_seats
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

GRANT SELECT ON public.license_seats TO authenticated;

-- --- org_members --------------------------------------------------------------
DROP POLICY IF EXISTS org_members_select_member ON public.org_members;
CREATE POLICY org_members_select_member ON public.org_members
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

GRANT SELECT ON public.org_members TO authenticated;

-- --- artist_access ------------------------------------------------------------
DROP POLICY IF EXISTS artist_access_select_own ON public.artist_access;
CREATE POLICY artist_access_select_own ON public.artist_access
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id) AND subject_user_id = (SELECT auth.uid()));

GRANT SELECT ON public.artist_access TO authenticated;

-- --- artists — THE EVIDENCE CLASS TABLE THAT EXISTS AT 0003 (§D) --------------
--
-- SELECT is unchanged by §D: every member still reads everything their membership
-- and artist scope already allow. The writer predicate rides only on the write
-- paths, and carries no role literal.
DROP POLICY IF EXISTS artists_select_scoped ON public.artists;
CREATE POLICY artists_select_scoped ON public.artists
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id) AND sync_authz.can_see_artist(org_id, id));

DROP POLICY IF EXISTS artists_insert_evidence_writer ON public.artists;
CREATE POLICY artists_insert_evidence_writer ON public.artists
  FOR INSERT TO authenticated
  WITH CHECK (sync_authz.is_entitled(org_id) AND sync_authz.is_evidence_writer(org_id));

DROP POLICY IF EXISTS artists_update_evidence_writer ON public.artists;
CREATE POLICY artists_update_evidence_writer ON public.artists
  FOR UPDATE TO authenticated
  USING (sync_authz.is_entitled(org_id) AND sync_authz.can_see_artist(org_id, id))
  WITH CHECK (sync_authz.is_entitled(org_id) AND sync_authz.is_evidence_writer(org_id));

-- DELETE carries the predicate in USING because PostgreSQL forbids WITH CHECK on
-- a DELETE policy (see the header note).
DROP POLICY IF EXISTS artists_delete_evidence_writer ON public.artists;
CREATE POLICY artists_delete_evidence_writer ON public.artists
  FOR DELETE TO authenticated
  USING (sync_authz.is_entitled(org_id) AND sync_authz.is_evidence_writer(org_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.artists TO authenticated;

-- --- devices ------------------------------------------------------------------
--
-- The single role literal in this file. Enrolment (INSERT) and revocation
-- (DELETE) are privileged server operations (§N.3) and are deliberately left with
-- no grant and no policy — denied at BOTH layers.
--
-- READ SCOPE (FINDING S2-P3-R1-F2). A device row carries `install_id` and
-- `public_key`: the U1.2 forbidden boundary says one member must not read another
-- member's device identity. So a member sees only their OWN devices, and
-- owner/admin see every device in the org — the narrowest scope that still
-- supports §D's honest-UI copy, "Shared evidence is published from
-- [admin device]", which an administrator cannot answer without seeing which
-- device holds the flag.
DROP POLICY IF EXISTS devices_select_member ON public.devices;
CREATE POLICY devices_select_member ON public.devices
  FOR SELECT TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND (
      user_id = (SELECT auth.uid())
      OR sync_authz.is_org_admin(org_id)
    )
  );

DROP POLICY IF EXISTS devices_update_admin ON public.devices;
CREATE POLICY devices_update_admin ON public.devices
  FOR UPDATE TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND sync_authz.member_role(org_id) IN ('owner', 'admin')
  )
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND sync_authz.member_role(org_id) IN ('owner', 'admin')
  );

-- WRITE SCOPE (FINDING S2-P3-R1-F3). The policy above says WHO may write a device
-- row; it cannot say WHICH COLUMN, because RLS has no column dimension — a
-- `WITH CHECK` expression sees the proposed row, not the set of assigned columns,
-- so "only evidence_writer_at changed" is inexpressible in RLS without a trigger.
-- The privilege layer CAN say it: table-level UPDATE is revoked and re-granted at
-- COLUMN granularity, so the only direct client write on `devices` is setting the
-- writer flag. Enrolment, revocation, install_id and public_key rotation stay
-- privileged server operations, each atomic with its activity_log row (§N.3), and
-- an attempt to reach them directly now fails at the GRANT layer — for an owner
-- too. The REVOKE must precede the GRANT: revoking UPDATE on the table also
-- drops any column-level UPDATE previously granted on it.
REVOKE UPDATE ON public.devices FROM authenticated;
GRANT SELECT ON public.devices TO authenticated;
GRANT UPDATE (evidence_writer_at) ON public.devices TO authenticated;

COMMENT ON POLICY devices_update_admin ON public.devices IS
  'The ONE role literal in a 0003 policy (§D): role governs only who may SET evidence_writer_at, and the column-level UPDATE grant makes that flag the only column a client can write. Every capability flip downstream of it is a data change, not a migration.';

-- --- error_reports ------------------------------------------------------------
DROP POLICY IF EXISTS error_reports_select_member ON public.error_reports;
CREATE POLICY error_reports_select_member ON public.error_reports
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

DROP POLICY IF EXISTS error_reports_insert_self ON public.error_reports;
CREATE POLICY error_reports_insert_self ON public.error_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND (user_id IS NULL OR user_id = (SELECT auth.uid()))
  );

GRANT SELECT, INSERT ON public.error_reports TO authenticated;

-- --- activity_log -------------------------------------------------------------
-- Read-only to members. Audit rows are written inside the same transaction as the
-- privileged operation they describe (§N.3), never by a client.
DROP POLICY IF EXISTS activity_log_select_member ON public.activity_log;
CREATE POLICY activity_log_select_member ON public.activity_log
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

GRANT SELECT ON public.activity_log TO authenticated;

-- --- journal_notes ------------------------------------------------------------
-- Collaborative, NOT evidence class (§D scope boundaries): every entitled member
-- writes their own notes. Share permissions (viewer/commenter/editor) narrow
-- WRITE access for non-authors and land with the journal unit — at 0003 a note is
-- editable by its author only.
DROP POLICY IF EXISTS journal_notes_select_readable ON public.journal_notes;
CREATE POLICY journal_notes_select_readable ON public.journal_notes
  FOR SELECT TO authenticated
  USING (sync_authz.can_read_note(id));

DROP POLICY IF EXISTS journal_notes_insert_author ON public.journal_notes;
CREATE POLICY journal_notes_insert_author ON public.journal_notes
  FOR INSERT TO authenticated
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND author_user_id = (SELECT auth.uid())
    AND (artist_id IS NULL OR sync_authz.can_see_artist(org_id, artist_id))
  );

DROP POLICY IF EXISTS journal_notes_update_author ON public.journal_notes;
CREATE POLICY journal_notes_update_author ON public.journal_notes
  FOR UPDATE TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND author_user_id = (SELECT auth.uid())
  )
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND author_user_id = (SELECT auth.uid())
    AND (artist_id IS NULL OR sync_authz.can_see_artist(org_id, artist_id))
  );

DROP POLICY IF EXISTS journal_notes_delete_author ON public.journal_notes;
CREATE POLICY journal_notes_delete_author ON public.journal_notes
  FOR DELETE TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND author_user_id = (SELECT auth.uid())
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.journal_notes TO authenticated;

-- --- journal_note_replies -----------------------------------------------------
DROP POLICY IF EXISTS journal_note_replies_select_inherited ON public.journal_note_replies;
CREATE POLICY journal_note_replies_select_inherited ON public.journal_note_replies
  FOR SELECT TO authenticated
  USING (sync_authz.can_read_note(note_id));

DROP POLICY IF EXISTS journal_note_replies_insert_author ON public.journal_note_replies;
CREATE POLICY journal_note_replies_insert_author ON public.journal_note_replies
  FOR INSERT TO authenticated
  WITH CHECK (
    author_user_id = (SELECT auth.uid())
    AND sync_authz.can_read_note(note_id)
  );

DROP POLICY IF EXISTS journal_note_replies_update_author ON public.journal_note_replies;
CREATE POLICY journal_note_replies_update_author ON public.journal_note_replies
  FOR UPDATE TO authenticated
  USING (
    author_user_id = (SELECT auth.uid())
    AND sync_authz.can_read_note(note_id)
  )
  WITH CHECK (
    author_user_id = (SELECT auth.uid())
    AND sync_authz.can_read_note(note_id)
  );

DROP POLICY IF EXISTS journal_note_replies_delete_author ON public.journal_note_replies;
CREATE POLICY journal_note_replies_delete_author ON public.journal_note_replies
  FOR DELETE TO authenticated
  USING (
    author_user_id = (SELECT auth.uid())
    AND sync_authz.can_read_note(note_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.journal_note_replies TO authenticated;

-- --- journal_note_shares ------------------------------------------------------
DROP POLICY IF EXISTS journal_note_shares_select_party ON public.journal_note_shares;
CREATE POLICY journal_note_shares_select_party ON public.journal_note_shares
  FOR SELECT TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND (
      recipient_user_id = (SELECT auth.uid())
      OR sync_authz.is_note_author(note_id)
    )
  );

DROP POLICY IF EXISTS journal_note_shares_insert_note_author ON public.journal_note_shares;
CREATE POLICY journal_note_shares_insert_note_author ON public.journal_note_shares
  FOR INSERT TO authenticated
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_note_author(note_id)
  );

DROP POLICY IF EXISTS journal_note_shares_delete_note_author ON public.journal_note_shares;
CREATE POLICY journal_note_shares_delete_note_author ON public.journal_note_shares
  FOR DELETE TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_note_author(note_id)
  );

GRANT SELECT, INSERT, DELETE ON public.journal_note_shares TO authenticated;

-- --- journal_note_mentions ----------------------------------------------------
DROP POLICY IF EXISTS journal_note_mentions_select_party ON public.journal_note_mentions;
CREATE POLICY journal_note_mentions_select_party ON public.journal_note_mentions
  FOR SELECT TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND sync_authz.can_read_note(note_id)
    AND (
      mentioned_user_id = (SELECT auth.uid())
      OR sync_authz.is_note_author(note_id)
    )
  );

DROP POLICY IF EXISTS journal_note_mentions_insert_reader ON public.journal_note_mentions;
CREATE POLICY journal_note_mentions_insert_reader ON public.journal_note_mentions
  FOR INSERT TO authenticated
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND sync_authz.can_read_note(note_id)
  );

GRANT SELECT, INSERT ON public.journal_note_mentions TO authenticated;

-- --- profiles -----------------------------------------------------------------
-- The co-member branch runs through `shares_org_with`, which carries the seat
-- component (§N.3, FINDING S2-P3-R1-F5); the self branch does not, because your
-- own profile row is not another member's protected data.
DROP POLICY IF EXISTS profiles_select_co_member ON public.profiles;
CREATE POLICY profiles_select_co_member ON public.profiles
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR sync_authz.shares_org_with(user_id)
  );

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

GRANT SELECT, UPDATE ON public.profiles TO authenticated;

-- --- invitations — DENY-ALL BY DESIGN -----------------------------------------
-- 0002 created it RLS-enabled with zero policies and 0003 deliberately keeps it
-- that way: issuing, accepting and revoking an invitation are privileged
-- mutations that run through controlled server operations, each one atomic with
-- its activity_log row (§N.3). No grant and no policy — denied at BOTH layers.
-- This is the one table the coverage assertion accepts without a policy, and it
-- is named there explicitly so a policy-less table can never pass silently.
COMMENT ON TABLE public.invitations IS
  'Pending org invitations. At most one ACTIVE (not accepted, not revoked) invitation per (org_id, email); expiry is not part of the partial-unique predicate because index predicates must be IMMUTABLE — see FINDING S2-P2-F1. 0003 posture: DENY-ALL BY DESIGN — RLS enabled, zero policies, zero grants to anon/authenticated; every invitation operation runs through a privileged server RPC (§N.3).';

-- ===========================================================================
-- LAYER C (part 2) — function exposure
--
-- Ordering matters: the blanket revoke below must run AFTER the helpers are
-- created, or their default PUBLIC EXECUTE would survive. Only the helpers a
-- policy expression actually evaluates are granted to `authenticated`;
-- seat_available and device_slot_available are U1.3 RPC authority and are
-- deliberately NOT reachable by a client role.
-- ===========================================================================
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sync_authz FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION sync_authz.is_active_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.has_active_seat(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.is_entitled(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.member_role(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.is_org_admin(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.can_see_artist(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.is_evidence_writer(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.is_note_author(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.can_read_note(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.shares_org_with(uuid) TO authenticated;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0003 cannot discharge)
--
-- 1. EVIDENCE-CLASS TABLES NOT YET CREATED (§D). Each must arrive with the
--    writer predicate as WITH CHECK on INSERT/UPDATE (USING on DELETE) in the
--    SAME migration that creates it, and with SELECT left to ordinary membership:
--      observations, import_runs, collection_status, platform_accounts,
--      account_links, ingest_receipts.
--    `artists` is the only one of §D's seven that exists at 0003, and it is
--    covered above.
-- 2. INGEST RPC (2.12). `p_install_id` argument; `set_config('app.install_id',
--    p_install_id, true)` as its first act; the typed `not_evidence_writer`
--    error. Without it the predicate above is unsatisfiable from any client,
--    which is the intended fail-closed default.
-- 2b. DEVICE ENROLMENT AND REVOCATION RPCs (U1.3, FINDING S2-P3-R1-F3). No client
--    role can insert, delete, or column-update a device beyond evidence_writer_at
--    — enrolment (install_id + public_key), revocation (revoked_at), and key
--    rotation must each arrive as a SECURITY DEFINER RPC that writes its
--    activity_log row in the SAME transaction (§N.3), calls
--    sync_authz.device_slot_available for ruling ④'s 3rd-device message, and is
--    itself authorized from DB state rather than a token claim.
-- 3. SEAT AND DEVICE CEILINGS (U1.3). sync_authz.seat_available /
--    device_slot_available are defined here as the authority; the enrolment and
--    seat-assignment RPCs must call them and map each to its own honest-failure
--    message (ruling ④: 7th seat, 3rd device).
-- 4. INVITATION RPCs (U1.3). invitations stays deny-all until issue/accept/revoke
--    exist as atomic server operations; the accept path must also clear the stale
--    active row that FINDING S2-P2-F1 records.
-- 5. JOURNAL SHARE PERMISSIONS (U4.1). journal_note_shares.permission
--    (viewer/commenter/editor) does not yet widen write access; at 0003 only a
--    note's author may edit it.
-- 6. ACCESS-TOKEN HOOK. Convenience claims only (§N.3). Nothing in this file may
--    ever be rewritten to trust one.
-- 7. DATABASE AND SECURITY ADVISORS (§2.3 item 27). Runnable only against a live
--    project; this file has never been applied to one.
-- ===========================================================================
