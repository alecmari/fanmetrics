-- Team Platform cloud foundation — migration 0006 (in-app cloud identity).
--
-- Scope: unit U1 "in-app cloud identity" (docs/alpha/verification/inapp-sync/
-- U1-BRIEF.md, director rulings R2 / R11 / R13 / R14). It discharges 0003's
-- FORWARD-CARRY REGISTER item 2b (DEVICE ENROLMENT RPC) and the org-bootstrap
-- half of item 3 (SEAT AND DEVICE CEILINGS), which are the two writes that make
-- an app instance able to mint a valid sync identity with zero hand-edited rows.
--
-- LOCAL CANDIDATE. This file authorizes no apply and the builder never mutates
-- staging: application is DIRECTOR-performed (R1) after the Codex review and the
-- fresh-context verification gate, followed immediately by the read-only probe
-- set in docs/alpha/verification/inapp-sync/0006-VERIFICATION-PROBES.sql.
-- Forward-only: 0001, 0002, 0003, 0004 and 0005 are untouched (not one byte),
-- per the never-rewrite-an-applied-file rule in this directory's README. Same
-- disjoint-stream rule as 0001-0005: never co-applied with
-- supabase/legacy-mesh-migrations/**, never referenced by FK.
--
-- Additive + idempotent (Law 3), in the exact shape 0003/0004/0005 established:
-- CREATE TABLE / INDEX use IF NOT EXISTS, functions use CREATE OR REPLACE,
-- GRANT/REVOKE are naturally idempotent, the seed row is an
-- INSERT ... WHERE NOT EXISTS, and every safety-critical property is READ BACK
-- OUT OF THE CATALOG at the bottom so a pre-existing incompatible object ABORTS
-- the migration instead of being silently accepted.
--
-- =============================================================================
-- WHAT THIS FILE ADDS, AND WHY EACH PIECE HAS TO EXIST
-- =============================================================================
--
-- 1. `sync_authz.bootstrap_allowlist` — THE GUARD ON AN OPEN-SIGNUP PROJECT.
--    Public signup is ENABLED on sa-staging. A SECURITY DEFINER function that
--    writes `orgs` / `org_members` / `license_seats` — tables no client role may
--    touch — is, absent its own guard, a self-service org-creation endpoint
--    reachable by anyone who self-signs-up. The allowlist lives in `sync_authz`,
--    which is NOT in the PostgREST exposed-schema list, holds no grant for any
--    client role, and carries RLS with zero policies: denied at BOTH layers and
--    unreachable over the Data API even if a grant were ever handed out by
--    accident.
--
-- 2. `public.org_bootstrap` — the atomic first-run owner ceremony. The FK graph
--    forces the order orgs -> licenses -> org_members -> license_seats, and the
--    seat is NOT optional: `sync_authz.is_entitled` is active membership AND a
--    held seat, so a bootstrap that stops at `org_members` produces a signed-in
--    owner who reads literally zero rows in their own org with no error at all.
--    `orgs.owner_user_id` confers no visibility whatsoever.
--
-- 3. `public.device_enroll` — 0003 register item 2b, written to its own
--    prescription: a SECURITY DEFINER RPC that writes its `activity_log` row in
--    the SAME transaction, calls `sync_authz.device_slot_available`, and is
--    authorized from DB state rather than from a token claim.
--
-- THE OWNER IS NEVER AN ARGUMENT. Both functions derive the acting user from
-- `(SELECT auth.uid())` and nothing else. A `p_user_id` parameter on either one
-- would let any caller mint a membership, a seat or a device for somebody else —
-- the entire point of running them SECURITY DEFINER is that the body, not the
-- caller, decides whose rows are written.
--
-- NO `public.profiles` ROW IS CREATED (R13). Verified against the live project:
-- `auth.users` carries no trigger that creates one, the owner of the existing
-- proof org has no profiles row, and nothing in the desktop sync path reads the
-- table. `profiles` holds SELECT + UPDATE grants and no INSERT grant, so adding
-- profile creation here would be inventing a write path no ruling asks for.
-- Recorded as forward-carry, not silently added.
--
-- THE UNCALLABLE-RPC TRAP. 0003 LAYER C part 2 revokes EXECUTE on ALL functions
-- in `public` AND `sync_authz` from PUBLIC / anon / authenticated and then
-- re-grants exactly ten helpers. A function added here without its own
-- REVOKE-then-GRANT block would exist, be correct, and be completely uncallable.
-- The closure at the bottom therefore copies 0004's R4 CLOSURE idiom verbatim in
-- shape: `authenticated` is revoked FIRST with CASCADE on every application, so
-- a hand-made `WITH GRANT OPTION` cannot survive a re-apply, and only then is
-- plain EXECUTE re-granted.
--
-- TYPED REFUSALS. Every refusal RAISEs with `ERRCODE = 'insufficient_privilege'`
-- and carries a STABLE TOKEN in its message, spelled the way 0005 spells
-- `not_evidence_writer` — a client and a test match the token without parsing
-- prose. The tokens this file defines:
--   E_ORG_BOOTSTRAP_FORBIDDEN     caller is not on the bootstrap allowlist
--   E_ORG_ALREADY_BOOTSTRAPPED    caller already owns an org with this name
--   E_ORG_NAME_REQUIRED           blank org name
--   E_DEVICE_NOT_ENTITLED         caller is not an entitled member of the org
--   E_DEVICE_INSTALL_TAKEN        install_id belongs to another org or user
--   E_DEVICE_SLOT_UNAVAILABLE     per-user device ceiling reached, or NULL from
--                                 device_slot_available (no license row) — the
--                                 NULL case is fail-closed by construction
--   E_DEVICE_LABEL_REQUIRED       blank device label (0001: NOT NULL, no default)
--   E_IDENTITY_NO_SESSION         auth.uid() is NULL (anon or unauthenticated)
--
-- install_id IS GLOBALLY UNIQUE (0001:154), not per-org. `device_enroll` NEVER
-- moves or re-homes a row: the same (org_id, user_id, install_id) refreshes its
-- metadata, and any other collision is E_DEVICE_INSTALL_TAKEN rather than a raw
-- 23505 unique violation surfacing as an opaque 500.
--
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Preconditions (fail-closed). 0006 is meaningless without 0001's tables and
-- 0003's authorization helpers: without them the RPCs below would write into
-- relations that do not exist and authorize themselves against predicates that
-- do not exist.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      'migration 0006 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'public.orgs',
      'public.licenses',
      'public.license_seats',
      'public.org_members',
      'public.devices',
      'public.activity_log'
    ]) AS needed
    WHERE to_regclass(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0006 precondition failed: % is absent (apply 0001 first)', missing;
  END LOOP;

  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'sync_authz.is_entitled(uuid)',
      'sync_authz.device_slot_available(uuid, uuid)',
      'sync_authz.seat_available(uuid)',
      'sync_authz.member_role(uuid)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0006 precondition failed: % is absent (apply 0003 first)', missing;
  END LOOP;

  -- `devices.evidence_writer_at` is 0003 LAYER D's single column and this file
  -- WRITES it (the default-writer rule). 0006 must not change its shape, so it
  -- states the shape it relies on rather than inheriting it silently.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'public.devices'::regclass
      AND a.attname = 'evidence_writer_at'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
      AND NOT a.attnotnull
      AND d.adbin IS NULL
      AND a.attgenerated = ''
      AND a.attidentity = ''
  ) THEN
    RAISE EXCEPTION
      'migration 0006 precondition failed: public.devices.evidence_writer_at must be the nullable timestamptz with no default that 0003 LAYER D asserts';
  END IF;
END
$$;

-- ===========================================================================
-- 1. THE BOOTSTRAP ALLOWLIST (R2)
--
-- Deliberately in `sync_authz` and NOT in `public`: only `public` and
-- `graphql_public` are Data-API-exposed, so a table here cannot be read, written
-- or even named over PostgREST. RLS with zero policies plus zero grants is the
-- two-layer denial 0003 §M.3 requires; either layer alone would already deny,
-- and the pair is what survives an accidental grant.
--
-- `revoked_at` exists so removing bootstrap capability is a data change rather
-- than a migration — the same principle §D applies to the evidence-writer flag.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS sync_authz.bootstrap_allowlist (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  note text,
  added_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

ALTER TABLE sync_authz.bootstrap_allowlist ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON sync_authz.bootstrap_allowlist FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE sync_authz.bootstrap_allowlist IS
  'Who may call public.org_bootstrap. Unexposed schema, zero grants, RLS enabled with ZERO policies — denied at both layers. Public signup is enabled on this project, so without this table the bootstrap RPC would be a self-service org-creation endpoint for anyone who self-signs-up. A row with revoked_at IS NOT NULL no longer authorizes.';

-- SEED EXTRACTED (SD-21 / SD-49 pre-apply blocker, executed 2026-08-09 by the
-- FU-SY-7 director session). This file previously seeded the owner's account id
-- into sync_authz.bootstrap_allowlist here, hard-coding an account UUID into a
-- portable migration. Per SD-49's own remedy ("a separate one-time provisioning
-- migration"), the seed now lives at:
--   supabase/provisioning/staging-owner-allowlist-seed.sql
-- and is applied by the director as a distinct, per-project provisioning step
-- AFTER this migration. Until that step runs, this migration leaves the
-- allowlist EMPTY: public.org_bootstrap is correct, callable, and refuses every
-- caller — fail-closed by design on any project where provisioning has not
-- happened. Probe D4 in 0006-VERIFICATION-PROBES.sql asserts the seeded state
-- and therefore runs AFTER provisioning, not immediately after this file.

-- The allowlist predicate, defined once in the reviewed place. STABLE +
-- SECURITY DEFINER + pinned empty search_path, exactly like every other
-- sync_authz helper. It is NOT granted to any client role: only the DEFINER
-- bodies below call it, and 0003's blanket revoke plus the closure at the bottom
-- keep it that way.
CREATE OR REPLACE FUNCTION sync_authz.may_bootstrap_org()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM sync_authz.bootstrap_allowlist a
    WHERE a.user_id = (SELECT auth.uid())
      AND a.revoked_at IS NULL
  );
$$;

COMMENT ON FUNCTION sync_authz.may_bootstrap_org() IS
  'Bootstrap capability resolved from DB state at call time, never from a token claim. Reads auth.uid() itself — there is no user-id argument, so it cannot answer about anybody but the caller. Deliberately NOT granted to authenticated: only public.org_bootstrap calls it.';

-- ===========================================================================
-- 2. public.org_bootstrap — the atomic first-run owner ceremony
--
-- Lives in `public` because only `public` and `graphql_public` are exposed over
-- the Data API; a `sync_authz` function would be uncallable from the app no
-- matter what it was granted.
--
-- GUARD ORDER IS THE `publish_observation` GUARD ORDER: identity first, then
-- capability, then argument shape, then the idempotency refusal. Every gate is a
-- RAISE, so a refused call writes nothing at all — there is no partial ceremony.
--
-- ONE TRANSACTION. A PL/pgSQL function body is a single transaction from the
-- caller's perspective: the four inserts and the activity_log row either all
-- commit or none do. That is what forward-carry item 2b means by "atomic with
-- its activity_log row".
--
-- CONCURRENCY. Atomic is not the same as serialized. The idempotency gate READS
-- and the ceremony WRITES, and nothing in the schema stops two same-owner calls
-- from interleaving between the two: `orgs.name` carries no unique constraint,
-- and the seat's partial UNIQUE is per (org_id, user_id), so a duplicate org
-- satisfies it a second time rather than colliding. A transaction-scoped
-- advisory lock keyed on the caller — taken before the read, not after — is what
-- makes the pair indivisible. It is keyed on the caller alone so that two
-- different owners never wait on each other.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.org_bootstrap(
  p_org_name text,
  p_org_slug text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_name text;
  v_slug text;
  v_org_id uuid;
  v_seat_id uuid;
BEGIN
  -- ---- GATE 1: identity. Derived, never accepted as an argument.
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'org_bootstrap refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- SERIALIZE THIS CALLER (terra r1, F3). The idempotency check at GATE 4
  -- and the ceremony below it are a read-then-write pair with nothing holding
  -- them together: two bootstraps by the same owner, issued at the same instant,
  -- can BOTH read "no org of that name yet" and both proceed, producing two
  -- orgs, two licences, two memberships, two seats and two audit rows. No unique
  -- constraint catches it — `orgs.name` is not unique, and the seat's partial
  -- UNIQUE is per (org_id, user_id), which two DIFFERENT org ids satisfy
  -- separately.
  --
  -- The lock is transaction-scoped (released at commit or rollback, never
  -- leaked), keyed on the CALLER and nothing else, so two different owners
  -- bootstrapping simultaneously never contend. It is taken HERE — before the
  -- ownership check reads anything — because a lock acquired after the read
  -- serializes nothing: the second caller would already be holding the stale
  -- answer.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('org_bootstrap:' || v_uid::text)::bigint
  );

  -- ---- GATE 2: capability. Public signup is enabled on this project, so this
  -- is the gate that stops the RPC being a self-service org factory.
  IF NOT sync_authz.may_bootstrap_org() THEN
    RAISE EXCEPTION
      'org_bootstrap refused: E_ORG_BOOTSTRAP_FORBIDDEN — this account is not on the bootstrap allowlist'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 3: argument shape. `orgs.name` is NOT NULL with no default.
  v_name := pg_catalog.btrim(coalesce(p_org_name, ''));
  IF v_name = '' THEN
    RAISE EXCEPTION
      'org_bootstrap refused: E_ORG_NAME_REQUIRED — p_org_name must be a non-blank name'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- `orgs.slug` is UNIQUE and NULLABLE. A blank slug is stored as NULL rather
  -- than as '' so a second org with no slug does not collide with the first.
  v_slug := nullif(pg_catalog.btrim(coalesce(p_org_slug, '')), '');

  -- ---- GATE 4: idempotency (R2), re-read UNDER the lock taken above. Re-running
  -- the ceremony must not mint a
  -- second identical org and a second seat. This is a REFUSAL rather than a
  -- silent return of the existing org: the caller asked to create something
  -- that already exists, and the honest answer names the org it already owns so
  -- the client can adopt it instead of guessing.
  SELECT o.id INTO v_org_id
  FROM public.orgs o
  WHERE o.owner_user_id = v_uid
    AND pg_catalog.lower(pg_catalog.btrim(o.name)) = pg_catalog.lower(v_name)
  ORDER BY o.created_at
  LIMIT 1;

  IF v_org_id IS NOT NULL THEN
    RAISE EXCEPTION
      'org_bootstrap refused: E_ORG_ALREADY_BOOTSTRAPPED — this account already owns an org named % (org_id %)',
      v_name, v_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- THE CEREMONY. The order is forced by the FK graph and is the same
  -- order the canonical OS-5B-PREP seeding SQL uses.
  INSERT INTO public.orgs (name, slug, owner_user_id)
  VALUES (v_name, v_slug, v_uid)
  RETURNING id INTO v_org_id;

  -- Defaults only (plan 'free', 6 seats, 2 devices per user, status 'active').
  -- Naming them here would duplicate 0001's authority over the plan shape.
  INSERT INTO public.licenses (org_id)
  VALUES (v_org_id);

  INSERT INTO public.org_members (org_id, user_id, role, status, joined_at, invited_by)
  VALUES (v_org_id, v_uid, 'owner', 'active', pg_catalog.now(), v_uid);

  -- NEVER OMITTED. sync_authz.is_entitled = active membership AND a held seat,
  -- so without this row the owner reads zero rows in their own org and gets no
  -- error to explain it.
  INSERT INTO public.license_seats (org_id, user_id, assigned_by)
  VALUES (v_org_id, v_uid, v_uid)
  RETURNING id INTO v_seat_id;

  -- R14: same transaction, minimal secret-free detail.
  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    v_org_id, v_uid, 'org.bootstrap', 'org', v_org_id::text,
    pg_catalog.jsonb_build_object('role', 'owner', 'seat_id', v_seat_id, 'source', 'in_app_identity')
  );

  RETURN pg_catalog.jsonb_build_object(
    'org_id', v_org_id,
    'name', v_name,
    'slug', v_slug,
    'user_id', v_uid,
    'role', 'owner',
    'seat_id', v_seat_id,
    'created', true
  );
END
$$;

COMMENT ON FUNCTION public.org_bootstrap(text, text) IS
  'The atomic first-run owner ceremony: orgs -> licenses -> org_members(owner/active) -> license_seats -> activity_log, one transaction, serialized per caller by a transaction-scoped advisory lock taken before the ownership check so two simultaneous bootstraps by the same owner cannot both pass it. Owner is (SELECT auth.uid()) and is NEVER an argument. Gated on sync_authz.bootstrap_allowlist because public signup is enabled on this project. Creates no public.profiles row (R13). Refuses with E_ORG_ALREADY_BOOTSTRAPPED when the caller already owns an org of the same name.';

-- ===========================================================================
-- 3. public.device_enroll — 0003 FORWARD-CARRY REGISTER item 2b
--
-- `devices` INSERT is denied at BOTH layers (no grant, no policy), which is why
-- this has to be a DEFINER RPC. The composite FK (org_id, user_id) ->
-- org_members(org_id, user_id) means the membership row from the bootstrap (or
-- from an invitation, out of U1's scope) must already exist — a device row is
-- structurally impossible before its membership.
--
-- THE DEFAULT-WRITER RULE (handoff §D). The FIRST non-revoked device in an org
-- becomes the evidence writer; every later one enrols pull-only. "First" is
-- decided by the ABSENCE of any other non-revoked writer, not by a count of
-- devices, so revoking the writer and enrolling a replacement promotes the
-- replacement rather than leaving the org with no writer at all. Non-revoked is
-- the right qualifier because `sync_authz.is_evidence_writer` itself requires
-- `revoked_at IS NULL`: a flag on a revoked row authorizes nothing, so it must
-- not block a new device from taking the role either.
--
-- CONCURRENCY. Two devices enrolling at the same instant could each observe
-- "no writer yet" and both take the flag. The org's `licenses` row is therefore
-- locked FOR UPDATE first: it is one row per org (PK org_id), it always exists
-- for a bootstrapped org, and locking it serializes enrolment within an org
-- while orgs never contend with each other. This is the same per-org row-lock
-- shape 0005 uses for revision allocation.
--
-- That lock is per-ORG, and `install_id` is unique GLOBALLY, so it does not
-- cover the cross-org case: two orgs enrolling the same previously-unused
-- install_id contend on the unique index and nowhere else. GATE 4's lookup is a
-- fast path that reports the collision legibly when the row already exists; the
-- INSERT itself carries an `EXCEPTION WHEN unique_violation` handler so the
-- caller that loses the index race is told the SAME typed refusal rather than a
-- raw 23505.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.device_enroll(
  p_org_id uuid,
  p_install_id uuid,
  p_device_label text,
  p_platform text DEFAULT NULL,
  p_app_version text DEFAULT NULL,
  p_public_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_label text;
  v_existing public.devices%ROWTYPE;
  v_device_id uuid;
  v_writer_at timestamptz;
  v_slot boolean;
  v_created boolean := false;
  v_lock uuid;
BEGIN
  -- ---- GATE 1: identity.
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'device_enroll refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 2: argument shape.
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION
      'device_enroll refused: E_DEVICE_NOT_ENTITLED — p_org_id is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_install_id IS NULL THEN
    RAISE EXCEPTION
      'device_enroll refused: E_DEVICE_INSTALL_TAKEN — p_install_id is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_label := pg_catalog.btrim(coalesce(p_device_label, ''));
  IF v_label = '' THEN
    RAISE EXCEPTION
      'device_enroll refused: E_DEVICE_LABEL_REQUIRED — p_device_label must be a non-blank label (devices.device_label is NOT NULL with no default)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_label := pg_catalog.left(v_label, 64);

  -- ---- GATE 3: entitlement. Active membership AND a held seat, resolved from
  -- DB state. An entitled caller is by construction a member of this org, which
  -- is what makes the composite FK below satisfiable.
  IF NOT sync_authz.is_entitled(p_org_id) THEN
    RAISE EXCEPTION
      'device_enroll refused: E_DEVICE_NOT_ENTITLED — caller is not an entitled member of this org (active membership AND a held seat are both required)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- Serialize enrolment within this org (see the header note).
  SELECT l.org_id INTO v_lock
  FROM public.licenses l
  WHERE l.org_id = p_org_id
  FOR UPDATE;

  IF v_lock IS NULL THEN
    -- device_slot_available returns NULL in exactly this case, and a NULL
    -- ceiling is fail-closed by ruling. Refusing here makes the reason legible
    -- instead of surfacing as "slot unavailable" on an org that simply has no
    -- license row.
    RAISE EXCEPTION
      'device_enroll refused: E_DEVICE_SLOT_UNAVAILABLE — org % has no license row, so no device ceiling can be evaluated (fail-closed)',
      p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 4: install-id ownership. install_id is GLOBALLY unique (0001:154),
  -- so this lookup is deliberately NOT scoped to the org: the whole point is to
  -- discover a row that belongs to a different org or a different user before
  -- the INSERT turns it into an opaque 23505.
  SELECT * INTO v_existing
  FROM public.devices d
  WHERE d.install_id = p_install_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.org_id IS DISTINCT FROM p_org_id
       OR v_existing.user_id IS DISTINCT FROM v_uid THEN
      -- ENROLMENT NEVER MOVES OR RE-HOMES A ROW. Letting a caller claim an
      -- install_id that already belongs elsewhere is permanent squatting on
      -- another install's identity, and is_evidence_writer treats install_id as
      -- asserted-not-proven (0003:422) — so the refusal is the only safe answer.
      RAISE EXCEPTION
        'device_enroll refused: E_DEVICE_INSTALL_TAKEN — install id % is already enrolled for a different org or user; enrolment never re-homes a device row',
        p_install_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Idempotent re-enrol of the SAME (org_id, user_id, install_id): refresh
    -- metadata, un-revoke, and LEAVE `evidence_writer_at` exactly as it is. The
    -- designation is owned by the devices UPDATE policy (owner/admin), not by
    -- re-running enrolment.
    UPDATE public.devices d
       SET device_label = v_label,
           platform     = coalesce(p_platform, d.platform),
           app_version  = coalesce(p_app_version, d.app_version),
           public_key   = coalesce(p_public_key, d.public_key),
           revoked_at   = NULL,
           last_seen_at = pg_catalog.now()
     WHERE d.id = v_existing.id
    RETURNING d.id, d.evidence_writer_at INTO v_device_id, v_writer_at;
  ELSE
    -- ---- GATE 5: the per-user device ceiling (ruling ④'s "3rd device"
    -- message). NULL-SAFE AND FAIL-CLOSED: `coalesce(..., false)` is the whole
    -- rule — device_slot_available returns NULL when the org has no license row,
    -- and a NULL ceiling must never read as "room available".
    v_slot := coalesce(sync_authz.device_slot_available(p_org_id, v_uid), false);
    IF NOT v_slot THEN
      RAISE EXCEPTION
        'device_enroll refused: E_DEVICE_SLOT_UNAVAILABLE — this account has no free device slot in org % (licenses.devices_per_user)',
        p_org_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- THE DEFAULT-WRITER RULE. Zero non-revoked writers in the org => this
    -- device becomes the writer.
    IF EXISTS (
      SELECT 1 FROM public.devices d
      WHERE d.org_id = p_org_id
        AND d.revoked_at IS NULL
        AND d.evidence_writer_at IS NOT NULL
    ) THEN
      v_writer_at := NULL;
    ELSE
      v_writer_at := pg_catalog.now();
    END IF;

    -- THE RACE LOSER GETS THE SAME ANSWER AS THE SEQUENTIAL CALLER (terra r1,
    -- F2). GATE 4's pre-check is a fast path, not a guarantee: `install_id` is
    -- UNIQUE GLOBALLY, and the row lock it takes locks nothing when no row
    -- exists yet. Two orgs enrolling the same previously-unused install_id at
    -- the same instant therefore both pass GATE 4, both reach this INSERT, and
    -- one of them loses on the unique index. Without this handler that loser
    -- surfaces as a raw 23505 — an opaque database error where the sequential
    -- case gets a typed refusal, which is precisely the "never a raw 23505"
    -- promise this function's own COMMENT makes.
    --
    -- The handler converts, it does not retry: re-homing the row is exactly what
    -- GATE 4 refuses to do, so a collision discovered late means the same thing
    -- it means when discovered early. The client's ONE sanctioned response is to
    -- mint a fresh install id and enrol that (R11) — and it can only do that if
    -- it is told E_DEVICE_INSTALL_TAKEN rather than 23505.
    BEGIN
      INSERT INTO public.devices (org_id, user_id, install_id, public_key, device_label, platform, app_version, last_seen_at, evidence_writer_at)
      VALUES (p_org_id, v_uid, p_install_id, p_public_key, v_label, p_platform, p_app_version, pg_catalog.now(), v_writer_at)
      RETURNING id INTO v_device_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION
        'device_enroll refused: E_DEVICE_INSTALL_TAKEN — install id % was claimed by a concurrent enrolment before this one committed; enrolment never re-homes a device row',
        p_install_id
        USING ERRCODE = 'insufficient_privilege';
    END;

    v_created := true;
  END IF;

  -- R14: same transaction, minimal secret-free detail. `public_key` is never
  -- echoed and neither is any token; install_id is the row key and is already
  -- the caller's own argument.
  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_org_id, v_uid, 'device.enroll', 'device', v_device_id::text,
    pg_catalog.jsonb_build_object(
      'install_id', p_install_id,
      'created', v_created,
      'evidence_writer', (v_writer_at IS NOT NULL),
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'device_id', v_device_id,
    'org_id', p_org_id,
    'user_id', v_uid,
    'install_id', p_install_id,
    'device_label', v_label,
    'evidence_writer', (v_writer_at IS NOT NULL),
    'evidence_writer_at', v_writer_at,
    'created', v_created
  );
END
$$;

COMMENT ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text) IS
  'Device self-enrolment (0003 forward-carry item 2b): entitlement-gated, ceiling-checked through sync_authz.device_slot_available with NULL treated as unavailable, atomic with its activity_log row. The first non-revoked device in an org takes evidence_writer_at (handoff §D default-writer rule); later ones enrol pull-only. Re-enrolling the SAME (org_id, user_id, install_id) refreshes metadata and leaves the designation untouched; any other install_id collision is E_DEVICE_INSTALL_TAKEN, never a raw 23505.';

-- ===========================================================================
-- 4. GRANTS — the R4 CLOSURE idiom (0004:1054-1087), copied in shape
--
-- `authenticated` is revoked FIRST, with CASCADE, on EVERY application: a
-- re-GRANT does not remove a grant option, so a hand-made
-- `GRANT EXECUTE ... WITH GRANT OPTION` would otherwise survive every re-apply.
-- CASCADE is the fail-closed choice rather than a convenience — a privilege the
-- stray option was already used to delegate is a DEPENDENT grant made BY
-- `authenticated`, which a plain REVOKE issued by the migration role cannot see;
-- under the default RESTRICT the revoke would ERROR and abort the migration with
-- the delegated privilege still in place.
--
-- `sync_authz.may_bootstrap_org()` gets NO client grant at all. It is called
-- only from a DEFINER body, which runs as the function owner and therefore needs
-- no grant of its own.
-- ===========================================================================
REVOKE EXECUTE ON FUNCTION public.org_bootstrap(text, text)
  FROM authenticated, anon, PUBLIC CASCADE;
REVOKE ALL ON FUNCTION public.org_bootstrap(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.org_bootstrap(text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text)
  FROM authenticated, anon, PUBLIC CASCADE;
REVOKE ALL ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION sync_authz.may_bootstrap_org() FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 5. FAIL-CLOSED SHAPE ASSERTIONS
--
-- Everything above is idempotent, which means every object may already have
-- existed in an incompatible shape. These read the catalog back and abort on any
-- mismatch. They add no table and no column: this is assertion logic.
-- ===========================================================================
DO $$
DECLARE
  fn record;
  needed text;
BEGIN
  -- A1 — both RPCs are SECURITY DEFINER with a pinned EMPTY search_path.
  -- DEFINER without the pin is the classic search_path hijack; the pin without
  -- DEFINER makes the function unable to write the tables it exists to write.
  FOR needed IN
    SELECT unnest(ARRAY[
      'public.org_bootstrap(text, text)',
      'public.device_enroll(uuid, uuid, text, text, text, text)',
      'sync_authz.may_bootstrap_org()'
    ])
  LOOP
    IF to_regprocedure(needed) IS NULL THEN
      RAISE EXCEPTION 'migration 0006 shape assertion failed: % does not exist after this migration', needed;
    END IF;

    -- The stored form is normalized before comparison: PostgreSQL re-prints the
    -- pinned setting as `search_path=""` on some versions and `search_path=` on
    -- others, and comparing the raw text would be a version-fragile assertion
    -- that fails OPEN the first time the printer changes.
    SELECT p.prosecdef AS secdef,
           coalesce(array_to_string(p.proconfig, ','), '') AS cfg,
           replace(coalesce(array_to_string(p.proconfig, ','), ''), '"', '') AS cfg_norm
      INTO fn
    FROM pg_catalog.pg_proc p
    WHERE p.oid = to_regprocedure(needed);

    IF NOT fn.secdef THEN
      RAISE EXCEPTION
        'migration 0006 shape assertion failed: % must be SECURITY DEFINER (it writes tables no client role may touch)', needed;
    END IF;

    IF fn.cfg_norm <> 'search_path=' THEN
      RAISE EXCEPTION
        'migration 0006 shape assertion failed: % must pin SET search_path='''' (found proconfig=%)', needed, coalesce(nullif(fn.cfg, ''), '<none>');
    END IF;
  END LOOP;

  -- A2 — THE UNCALLABLE-RPC TRAP. 0003 revoked EXECUTE on ALL functions in
  -- `public` from `authenticated`; an RPC without its own grant exists, is
  -- correct, and is completely unreachable.
  IF NOT has_function_privilege('authenticated', to_regprocedure('public.org_bootstrap(text, text)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: authenticated holds no EXECUTE on public.org_bootstrap — the RPC would be uncallable from the app';
  END IF;
  IF NOT has_function_privilege('authenticated', to_regprocedure('public.device_enroll(uuid, uuid, text, text, text, text)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: authenticated holds no EXECUTE on public.device_enroll — the RPC would be uncallable from the app';
  END IF;

  -- A3 — and the grant is NON-DELEGABLE. This is what the CASCADE revoke above
  -- claims; asserting it is what makes the claim checkable.
  IF has_function_privilege('authenticated', to_regprocedure('public.org_bootstrap(text, text)'), 'EXECUTE WITH GRANT OPTION') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: authenticated holds EXECUTE WITH GRANT OPTION on public.org_bootstrap — the R4 closure did not reset it';
  END IF;
  IF has_function_privilege('authenticated', to_regprocedure('public.device_enroll(uuid, uuid, text, text, text, text)'), 'EXECUTE WITH GRANT OPTION') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: authenticated holds EXECUTE WITH GRANT OPTION on public.device_enroll — the R4 closure did not reset it';
  END IF;

  -- A4 — anon reaches neither RPC. Public signup is enabled; an anon-callable
  -- bootstrap is an org factory for the entire internet.
  IF has_function_privilege('anon', to_regprocedure('public.org_bootstrap(text, text)'), 'EXECUTE')
     OR has_function_privilege('anon', to_regprocedure('public.device_enroll(uuid, uuid, text, text, text, text)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: anon holds EXECUTE on a 0006 RPC';
  END IF;

  -- A5 — the allowlist helper stays unreachable from client roles.
  IF has_function_privilege('authenticated', to_regprocedure('sync_authz.may_bootstrap_org()'), 'EXECUTE')
     OR has_function_privilege('anon', to_regprocedure('sync_authz.may_bootstrap_org()'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: a client role holds EXECUTE on sync_authz.may_bootstrap_org()';
  END IF;

  -- A6 — the allowlist table is DENY-ALL to client roles, at both layers.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'sync_authz.bootstrap_allowlist'::regclass) THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: RLS is not enabled on sync_authz.bootstrap_allowlist';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'sync_authz.bootstrap_allowlist'::regclass) THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: sync_authz.bootstrap_allowlist carries a policy; it must be deny-all with ZERO policies';
  END IF;

  FOR needed IN SELECT unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
  LOOP
    IF has_table_privilege('authenticated', 'sync_authz.bootstrap_allowlist', needed)
       OR has_table_privilege('anon', 'sync_authz.bootstrap_allowlist', needed) THEN
      RAISE EXCEPTION
        'migration 0006 shape assertion failed: a client role holds % on sync_authz.bootstrap_allowlist', needed;
    END IF;
  END LOOP;

  -- A7 — 0006 changed NOTHING about the pre-existing posture it reconciles with.
  -- The four bootstrap tables stay SELECT-only for clients, and `devices` keeps
  -- its column-level UPDATE grant. A migration that quietly widened any of these
  -- would pass every test above and still be the defect.
  FOR needed IN SELECT unnest(ARRAY['public.orgs', 'public.licenses', 'public.license_seats', 'public.org_members'])
  LOOP
    IF NOT has_table_privilege('authenticated', needed, 'SELECT') THEN
      RAISE EXCEPTION 'migration 0006 shape assertion failed: authenticated lost SELECT on %', needed;
    END IF;
    IF has_table_privilege('authenticated', needed, 'INSERT')
       OR has_table_privilege('authenticated', needed, 'UPDATE')
       OR has_table_privilege('authenticated', needed, 'DELETE') THEN
      RAISE EXCEPTION
        'migration 0006 shape assertion failed: authenticated holds a write privilege on % — 0003 keeps these four SELECT-only and 0006 is additive', needed;
    END IF;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.devices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.devices', 'DELETE')
     OR has_table_privilege('authenticated', 'public.devices', 'UPDATE') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: authenticated holds table-level INSERT/UPDATE/DELETE on public.devices — enrolment and revocation stay denied at the grant layer';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.devices', 'evidence_writer_at', 'UPDATE') THEN
    RAISE EXCEPTION
      'migration 0006 shape assertion failed: the column-level GRANT UPDATE (evidence_writer_at) on public.devices is gone — the writer-designation path is broken';
  END IF;
END
$$;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0006 cannot discharge)
--
-- 1. INVITATIONS (0003 item 4, still open). Different-user joining is
--    EXPLICITLY out of U1 (R12): `invitations` stays deny-all and the
--    issue/accept/revoke RPCs remain unwritten. `device_enroll` is same-user
--    multi-device only, and it depends on a membership row it does not create.
-- 2. DEVICE REVOCATION AND KEY ROTATION (0003 item 2b, the other two thirds).
--    0006 writes the enrolment third. Revocation (`revoked_at`) and
--    `public_key` rotation still have no RPC and no client write path.
-- 3. public.profiles (R13). Nothing creates a profiles row: no auth.users
--    trigger exists, `profiles` has no INSERT grant and no INSERT policy, and
--    the desktop sync path never reads it. A portal surface that needs display
--    names must arrive with its own audited write path.
-- 4. WRITER HANDOFF SEMANTICS. The devices UPDATE policy lets an owner/admin set
--    `evidence_writer_at` on any device in the org, including a second one: the
--    single-writer invariant is a CONVENTION at the policy layer, not a
--    constraint. A partial unique index over
--    (org_id) WHERE evidence_writer_at IS NOT NULL AND revoked_at IS NULL would
--    make it structural, and is deliberately NOT added here — it would change
--    the shape 0003 §D asserts and belongs to whichever unit owns designation
--    handoff end to end.
-- 5. ACTIVITY-LOG VOCABULARY. `org.bootstrap` and `device.enroll` are the first
--    two actions ever written to `public.activity_log` (the table is empty on
--    staging). They set the dotted `<target_type>.<verb>` convention; a later
--    unit that needs a controlled vocabulary should add the CHECK, not rename
--    these.
-- ===========================================================================
