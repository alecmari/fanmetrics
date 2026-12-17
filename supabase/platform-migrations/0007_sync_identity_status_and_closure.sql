-- Team Platform cloud foundation — migration 0007
-- (honest identity status, single-writer closure, owner-only writer governance).
--
-- Date authored: 2026-08-09.
--
-- Scope: the 1.0.2 sync-rebuild fix catalog, plus one finding discovered while
-- reconciling staging on the same day. This file closes five findings and
-- nothing else:
--
--   SD-35  `sync_authz.is_declared_evidence(text,text,text)` carries
--          proconfig NULL on staging — verified 2026-08-09. It is NOT an
--          exploit (the function is IMMUTABLE, references no object, and is
--          reachable only through predicates whose own bodies are pinned); it is
--          the last unpinned search_path in the authz schema. Closed by ALTER.
--   SD-44  the single-live-evidence-writer invariant (writer election) is a
--          CONVENTION at the policy layer, not a constraint (0006 forward-carry
--          item 4). Closed by a preflight + a partial unique index.
--   SD-50  the client cannot tell WHY sync is refused, so it infers
--          `E_TEAM_REVOKED` from any failure. Closed by
--          `public.sync_identity_status`, which names the state.
--   SD-60  writer reassignment is currently reachable by owner OR admin (0003's
--          `devices_update_admin` policy). Owner ruling, ratified 2026-08-09:
--          ONLY the owner account may change evidence-writer designation.
--          Closed by an owner-class predicate, a RESTRICTIVE policy, and a
--          row-level guard trigger that no write path can go around.
--   SD-37-recon  NEW FINDING, not part of the §6.4 base. Cite: "SD-37
--          reconciliation 2026-08-09, 0003 A.2 supabase_admin branch never
--          fired." Live staging `pg_default_acl` still carries, for grantor
--          `supabase_admin` in schema `public`: anon=arwdDxtm and
--          authenticated=arwdDxtm on TABLES, X on FUNCTIONS, rwU on SEQUENCES.
--          0003 A.2 was written to strip exactly these; its loop is guarded by
--          `pg_has_role(current_user, grantor, 'MEMBER')`, the migration role is
--          not a member of `supabase_admin`, and the branch SKIPPED — silently,
--          which is the whole defect. Latent fail-open: any future object
--          created in `public` by `supabase_admin` arrives world-readable to
--          `anon`. ATTEMPTED by §5 below — and, per ruling D1, only attempted:
--          if the applying role cannot reach that grantor, §5 WARNS and the
--          finding stays OPEN (forward-carry item 7). It is the one finding here
--          a green apply does not close; probe H1 closes it.
--
-- LOCAL CANDIDATE. This file authorizes no apply and the builder never mutates
-- staging or production: application is DIRECTOR-performed (R1), after the
-- review and fresh-context verification gate, followed immediately by the
-- read-only probe set in the companion file
-- `0007-VERIFICATION-PROBES.sql`.
--
-- Forward-only: 0001, 0002, 0003, 0004, 0005 and 0006 are untouched (not one
-- byte), per the never-rewrite-an-applied-file rule in this directory's README.
-- Same disjoint-stream rule as 0001-0006: never co-applied with
-- supabase/legacy-mesh-migrations/**, never referenced by FK.
--
-- Additive + idempotent (Law 3), in the exact shape 0002-0006 established:
-- INDEX uses IF NOT EXISTS, functions use CREATE OR REPLACE, the policy and the
-- trigger use DROP ... IF EXISTS then CREATE, GRANT/REVOKE are naturally
-- idempotent, and every safety-critical property is READ BACK OUT OF THE CATALOG
-- at the bottom so a pre-existing incompatible object ABORTS the migration
-- instead of being silently accepted.
--
-- NO DATA SEEDS. NO ACCOUNT ID ANYWHERE. The owner-only rule resolves the owner
-- through `org_members.role = 'owner'` at call time. There is no literal UUID and
-- no literal email address in this file, and there must never be one: an owner
-- baked into DDL is an owner that cannot be changed without a migration, and it
-- makes the file non-portable between staging and prod.
--
-- =============================================================================
-- EVERY DEVIATION FROM THE §6.4 BASE, IN ONE PLACE
--
-- The base is the SQL in docs/alpha/1.0.2-SYNC-DIAGNOSIS.md §6.4 (doc lines
-- 352-454). "Do not retype or weaken it" is binding, so the list below is
-- exhaustive by construction: if a change to that SQL is not named here, it is
-- a defect, not a decision. Nothing in it weakens the base; four items are
-- additive and one is forced by the applier.
--
-- D-a. NO EXPLICIT `BEGIN;` / `COMMIT;` (forced). 0001-0006 carry none: per
--      README rule 2 this stream is applied EXCLUSIVELY through the Supabase MCP
--      `apply_migration` tool, which already runs the file inside one
--      transaction. An explicit `BEGIN` there warns, and an explicit `COMMIT`
--      would end the wrapper's transaction early — leaving every assertion below
--      outside the unit of work it exists to abort. The base wraps its snippet;
--      this file does not.
--
-- D-b. PREFLIGHT DIAGNOSTIC ENRICHED (additive). The base's duplicate-writer
--      check RAISEs a bare message. Same subquery, byte for byte, and the same
--      message string — but computed into a variable first so the RAISE can
--      carry DETAIL naming the offending org_ids plus the stable token
--      E_WRITER_PREFLIGHT_DUPLICATE. The abort condition is unchanged;
--      `v_offenders IS NOT NULL` is exactly the base's `EXISTS (...)`.
--
-- D-c. `prosecdef=true` ON `is_declared_evidence` REFUSED (ruling). The fix
--      catalog asks for prosecdef=true on BOTH sync_identity_status and
--      is_declared_evidence. Honouring it for the second would mean making
--      0004's function SECURITY DEFINER — a change SD-35 does not ask for, on a
--      function that needs no privileges at all, where DEFINER is attack surface
--      acquired for free. This file asserts the OPPOSITE (prosecdef=false, still
--      IMMUTABLE, still EXECUTE to `authenticated`) at assertion A2. Recorded as
--      a deviation and ruled on rather than silently followed or silently
--      dropped.
--
-- D-d. `REVOKE ALL ... FROM PUBLIC, anon` ADDED beside the base's REVOKE
--      EXECUTE (additive). 0006 §4's closure idiom carries both lines; the base
--      carries only the first. For a function EXECUTE is the only privilege, so
--      the second line is belt-and-braces — kept because the idiom is the
--      reviewed one and a reader comparing 0006 to 0007 should not have to work
--      out why one line went missing.
--
-- D-e. BOTH PARAMETERS GET `DEFAULT NULL` (forced by the client). Director
--      ruling, 2026-08-09: electron/team/controller.js:1694 calls
--      `supabase.rpc('sync_identity_status')` with ZERO arguments. Against the
--      base's mandatory (uuid, uuid) that is PGRST202 — PostgREST finds no
--      matching signature — and every revoked/inactive state the RPC exists to
--      report is unreachable from the client forever. Defaults make the zero-arg
--      call land in the base's OWN `p_org_id IS NULL OR p_install_id IS NULL`
--      branch and return `identity_unresolved`, which is the honest answer to
--      "the client did not say which identity". No branch is added and no state
--      is invented; the signature stays (uuid, uuid), so nothing that already
--      passes two arguments changes behaviour.
--
-- =============================================================================
-- WHAT THIS FILE ADDS, AND WHY EACH PIECE HAS TO EXIST
-- =============================================================================
--
-- 1. THE PIN ON `is_declared_evidence` (SD-35). Every other helper in
--    `sync_authz` pins `SET search_path = ''`. This one was created in 0004
--    without it. The function is IMMUTABLE and its body names no object, so the
--    exposure is theoretical rather than live — but it is evaluated inside RLS
--    policy expressions on `public.observations` under the CALLER's search_path,
--    and "theoretical today" is exactly the property that stops being true when
--    somebody later adds a schema-qualified reference to the body. Pinning it
--    now costs one ALTER; pinning it after the body grows a reference costs a
--    security review. Side effect, recorded because a reviewer will see it in a
--    plan: a SQL function with a SET clause can no longer be INLINED, so the
--    observations policies evaluate it as a real function call per row instead
--    of folding it into the predicate. It stays IMMUTABLE, it stays granted to
--    `authenticated` (0004:1052), and it is NOT made SECURITY DEFINER — it needs
--    no privileges at all, and DEFINER on a function that needs nothing is
--    surface for free.
--
-- 2. THE PREFLIGHT, THEN THE INDEX (SD-44). `CREATE UNIQUE INDEX` on live data
--    that already violates the predicate aborts with a raw 23505-class build
--    failure naming an index, not a problem. The preflight runs FIRST and names
--    the offending org ids, so a director who hits it knows which row to fix
--    rather than which index to retry.
--
-- 3. THE OWNER-ONLY WRITER RULE (SD-60), IN TWO LAYERS.
--    Layer 1, privilege/RLS: a RESTRICTIVE policy. It must be RESTRICTIVE, not a
--    second permissive policy, because permissive policies combine with OR — a
--    narrower permissive policy alongside 0003's `devices_update_admin` would
--    change nothing at all. RESTRICTIVE combines with AND. 0003's policy is left
--    byte-untouched and simply stops being sufficient on its own.
--    Layer 2, row level: a BEFORE INSERT OR UPDATE trigger. RLS has no column
--    dimension and does not run for a SECURITY DEFINER body at all, so the
--    policy alone cannot govern the 0008 `device_set_writer` RPC that is coming.
--    The trigger runs for EVERY write path, including DEFINER ones, and resolves
--    the caller from `auth.uid()` — which a DEFINER call preserves, since it
--    reads the request JWT rather than the executing role. That is the precise
--    reason the guard does not block DEFINER paths structurally while still
--    admitting no non-owner through any of them.
--
-- 4. `public.sync_identity_status` (SD-50). The client's whole refusal
--    vocabulary today is an inference. This RPC returns the state as a fact.
--    It deliberately answers `not_member` and NEVER `org_not_found`: the two
--    cases are indistinguishable in the response on purpose, so the RPC is not
--    an org-id enumeration oracle for anyone holding a valid session.
--
-- 5. THE DEFAULT-ACL CLOSURE (SD-37-recon, §5 below). An addendum to this file,
--    not part of the §6.4 base, and deliberately self-contained: it touches
--    nothing the other four findings touch. It re-runs 0003 A.2's three ALTERs
--    for the `supabase_admin` grantor that 0003 skipped, and — the part that
--    matters more than the ALTERs — adds the `pg_default_acl` assertion 0003
--    never had, so a skipped branch can never again pass a full apply in
--    silence. Per ruling D1 it WARNS rather than aborts when the applying role
--    lacks the privilege, because four live findings must not be held hostage to
--    one future-only one; the warning, the assertion's deliberately narrow
--    scope, and forward-carry item 7 are what keep "warned" from decaying back
--    into "skipped".
--
-- TYPED REFUSALS. Every refusal RAISEs with a STABLE TOKEN in its message, the
-- way 0005 spells `not_evidence_writer` and 0006 spells `E_DEVICE_INSTALL_TAKEN`.
-- The tokens this file defines:
--   E_IDENTITY_NO_SESSION          sync_identity_status called with no auth.uid()
--   E_WRITER_NOT_OWNER             a non-owner tried to change writer designation
--   E_WRITER_ALREADY_DESIGNATED    the org already holds a live evidence writer
--   E_WRITER_PREFLIGHT_DUPLICATE   (apply-time only) pre-existing duplicate writers
--   E_DEFAULT_ACL_UNREACHABLE      (apply-time WARNING, not an abort — ruling
--                                  D1) this role cannot alter a grantor's
--                                  default privileges; the statements are
--                                  printed and the closure stays OPEN
--   E_DEFAULT_ACL_FAIL_OPEN        (apply-time abort) a client role still holds
--                                  default privileges in schema public for a
--                                  grantor this role COULD have fixed
--
-- Only E_WRITER_NOT_OWNER (42501 insufficient_privilege) and
-- E_IDENTITY_NO_SESSION (42501) carry a non-default SQLSTATE.
-- E_WRITER_ALREADY_DESIGNATED is P0001 ON PURPOSE — see the note below on 0006's
-- unique_violation handler. Never "fix" it to 23505.
--
-- KNOWN BEHAVIOURAL CONSEQUENCES OF THE OWNER-ONLY RULE. Stated here rather than
-- discovered live; each is repeated in the FORWARD-CARRY REGISTER at the bottom.
--   (a) 0006's `device_enroll` default-writer rule assigns `evidence_writer_at`
--       to the first live device in an org. If the first live device in an org is
--       enrolled by a NON-owner, that enrolment now refuses with
--       E_WRITER_NOT_OWNER. In a healthy tenant the owner bootstraps and enrols
--       first, so this cannot arise; in a tenant whose every device has been
--       revoked it can, and the answer is for the owner to enrol or to call the
--       0008 RPC — not to relax this guard.
--   (b) 0006's idempotent re-enrol UN-REVOKES the row (`revoked_at = NULL`). A
--       revoked device that still carries `evidence_writer_at` therefore becomes
--       a LIVE writer again on re-enrol. That transition is a designation change
--       by another door, so the guard refuses it for a non-owner — and, for an
--       owner, answers with the typed E_WRITER_ALREADY_DESIGNATED before the
--       unique index has to.
--   (c) The RESTRICTIVE policy narrows ALL client UPDATEs on `public.devices` to
--       the owner, not merely the writer column. Today that is exactly equivalent
--       — `evidence_writer_at` is the only column `authenticated` may update at
--       the GRANT layer (0003:700-702) — but a future migration that grants a
--       second updatable column inherits owner-only on it. That direction is
--       fail-closed and deliberate.
--
-- DIRECTOR RULING ON (a) AND (b), 2026-08-09, RECORDED VERBATIM:
--
--   "The guard's blocking of non-owner transition-into-live-writer (including
--   0006's first-device auto-writer and revoked-ex-writer re-enroll) is RULED
--   the correct fail-closed reading of SD-60 — a writer designation must never
--   be created by a non-owner action. The blocked edges cannot arise in the
--   sanctioned rollout order (owner bootstraps and enrolls the writer first) and
--   0008 removes them structurally (enroll writer-less; clear designation at
--   revocation). To be surfaced in the owner-facing report at the next live gate
--   as an FYI."
--
-- Consequences (a) and (b) are therefore SETTLED, not open questions. They stay
-- documented because a future reader meeting E_WRITER_NOT_OWNER on an enrolment
-- path deserves to find the reasoning next to the code rather than in a log.
--
-- WHY THE SQLSTATE OF E_WRITER_ALREADY_DESIGNATED IS NOT 23505. It would be the
-- natural choice — the guard is anticipating a unique-index violation — and it
-- is the wrong one. 0006's `device_enroll` wraps its INSERT in
-- `EXCEPTION WHEN unique_violation` and converts anything it catches into
-- E_DEVICE_INSTALL_TAKEN, whose SANCTIONED client response (R11) is to mint a
-- fresh install id and enrol again. A writer collision reported as an install-id
-- collision would therefore send the client to do the one thing that cannot help
-- and that silently multiplies device rows. The guard raises the plpgsql default
-- P0001 instead, which that handler does not catch, so the token reaches the
-- caller intact. (The index's OWN 23505 can still be caught and mislabelled on
-- the enrolment path — see FORWARD-CARRY item 3 and probe X3c.)
--
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. PRECONDITIONS (fail-closed)
--
-- 0007 is meaningless without 0001's tables, 0003's authorization helpers and
-- grants, 0004's `is_declared_evidence`, and 0006's identity RPCs: without them
-- this file would ALTER a function that does not exist, index a column that does
-- not exist, and guard a designation nothing can set.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      'migration 0007 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'public.orgs',
      'public.license_seats',
      'public.org_members',
      'public.devices'
    ]) AS needed
    WHERE to_regclass(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0007 precondition failed: % is absent (apply 0001 first)', missing;
  END LOOP;

  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'sync_authz.is_entitled(uuid)',
      'sync_authz.member_role(uuid)',
      'sync_authz.is_org_admin(uuid)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0007 precondition failed: % is absent (apply 0003 first)', missing;
  END LOOP;

  -- SD-35's subject. ALTER FUNCTION on an absent function is a bare error; this
  -- says which migration is missing instead.
  IF to_regprocedure('sync_authz.is_declared_evidence(text, text, text)') IS NULL THEN
    RAISE EXCEPTION
      'migration 0007 precondition failed: sync_authz.is_declared_evidence(text, text, text) is absent (apply 0004 first)';
  END IF;

  -- 0006's two RPCs. They are the reason a device row and a membership row can
  -- exist at all, and `device_enroll` is the write path this file's guard now
  -- constrains (consequence (a) in the header). Requiring them here is what makes
  -- 0007 refuse to land on a project that skipped 0006.
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'public.org_bootstrap(text, text)',
      'public.device_enroll(uuid, uuid, text, text, text, text)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0007 precondition failed: % is absent (apply 0006 first)', missing;
  END LOOP;

  -- The column this whole file governs. 0006 states the same shape for the same
  -- reason: 0007 must not silently inherit a changed column.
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
      'migration 0007 precondition failed: public.devices.evidence_writer_at must be the nullable timestamptz with no default that 0003 LAYER D asserts';
  END IF;

  -- The role vocabulary the owner-only rule is written against. If `owner` ever
  -- stops being a member of public.org_role, every predicate below silently
  -- matches nobody and the writer designation becomes unsettable by anyone.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_enum e
    JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'org_role'
      AND e.enumlabel = 'owner'
  ) THEN
    RAISE EXCEPTION
      'migration 0007 precondition failed: public.org_role has no ''owner'' label, so the SD-60 owner-only rule would match nobody';
  END IF;
END
$$;

-- ===========================================================================
-- 1. SD-35 — PIN THE LAST UNPINNED search_path IN `sync_authz`
--
-- Verified proconfig NULL on staging 2026-08-09. ALTER, not CREATE OR REPLACE:
-- replacing the body would retype SQL that 0004 already reviewed and shipped,
-- and this change is about the function's SETTINGS, not its logic. Grants are
-- untouched by ALTER ... SET (0004:1051-1052 keeps `authenticated` executing it,
-- which the observations policies require).
-- ===========================================================================
ALTER FUNCTION sync_authz.is_declared_evidence(text, text, text)
  SET search_path = '';

-- ===========================================================================
-- 2. SD-44 — ONE LIVE EVIDENCE WRITER PER ORG, STRUCTURALLY
--
-- PREFLIGHT FIRST. The index build is the wrong place to discover the data
-- problem: it aborts naming an index, not an org, and gives a director nothing
-- to act on. This block asks the same question the index predicate asks, and
-- fails with the org ids attached.
--
-- The condition is exactly 0006 forward-carry item 4's predicate, and exactly
-- the predicate the index below carries — one definition of "live writer",
-- checked before and enforced after.
-- ===========================================================================
DO $$
DECLARE
  v_offenders text;
BEGIN
  SELECT pg_catalog.string_agg(x.org_id::text, ', ' ORDER BY x.org_id::text)
    INTO v_offenders
  FROM (
    SELECT d.org_id FROM public.devices d
    WHERE d.revoked_at IS NULL AND d.evidence_writer_at IS NOT NULL
    GROUP BY d.org_id HAVING count(*) > 1
  ) x;

  IF v_offenders IS NOT NULL THEN
    RAISE EXCEPTION '0007 preflight failed: more than one live writer in an org'
      USING
        DETAIL = 'E_WRITER_PREFLIGHT_DUPLICATE — org_id(s) holding more than one device with revoked_at IS NULL AND evidence_writer_at IS NOT NULL: ' || v_offenders,
        HINT   = 'Resolve the duplicate designation as the OWNER of each named org (clear evidence_writer_at on every device but the intended writer, or revoke the stale device), then re-apply 0007. Do not drop the index predicate to make this pass.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS devices_one_live_writer_per_org
  ON public.devices (org_id)
  WHERE revoked_at IS NULL AND evidence_writer_at IS NOT NULL;

COMMENT ON INDEX public.devices_one_live_writer_per_org IS
  'SD-44: the single-live-evidence-writer invariant (writer election), structural at last. 0006 forward-carry item 4 left it a convention enforced only by the devices UPDATE policy; this index is the AUTHORITY. The row guard below answers first on the common path with the typed E_WRITER_ALREADY_DESIGNATED (P0001, deliberately not 23505 — 0006''s device_enroll catches unique_violation and would mislabel it E_DEVICE_INSTALL_TAKEN), leaving this index to catch only the concurrent race the guard cannot close.';

-- ===========================================================================
-- 3. SD-60 — WRITER REASSIGNMENT IS AN OWNER-ONLY OPERATION
--
-- Owner ruling, ratified 2026-08-09: exactly one evidence writer per org, and
-- ONLY the org owner may change which enrolled device holds the designation. No
-- manager, no admin, no artist, no viewer. The eligible target devices are the
-- org's own enrolled device rows — this file names no device and no machine,
-- because "the Mac mini" and "the laptop" are data, not schema.
--
-- 0003 put the ONE role literal of its whole policy layer on this operation and
-- set it to `IN ('owner', 'admin')` (0003:678-687, and its COMMENT). SD-60
-- narrows the class to `owner`. 0003's policy is not edited and not dropped: a
-- RESTRICTIVE policy ANDs on top of it.
-- ===========================================================================

-- --- 3a. The owner-class predicate, defined ONCE --------------------------
--
-- Mirrors `sync_authz.is_org_admin` exactly in shape (0003:318-336) so that
-- narrowing or widening the OWNER class is a single edit in a reviewed place,
-- which is the same reason 0003 gives for defining the admin class once.
--
-- It takes no user argument, deliberately: like every other helper here it reads
-- `auth.uid()` itself, so it cannot be asked about anybody but the caller.
-- Entitlement (the seat component) is NOT folded in — 0003's permissive policy
-- already carries `is_entitled`, and the row guard's job is the role rule alone.
CREATE OR REPLACE FUNCTION sync_authz.is_org_owner(p_org_id uuid)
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
      AND m.role = 'owner'
  );
$$;

COMMENT ON FUNCTION sync_authz.is_org_owner(uuid) IS
  'SD-60 owner class: active, non-revoked membership whose CURRENT role is owner, resolved from org_members at call time and never from a token claim. The single definition of "the owner account" in this schema — no account id and no email address is ever written into DDL. Granted to authenticated because the RESTRICTIVE devices policy evaluates it as the querying role.';

-- --- 3b. The row-level guard ----------------------------------------------
--
-- Refusal-only, exactly like 0004's `observations_insert_guard` and 0005's
-- `ingest_receipts_guard`: it assigns to no column, so it can neither invent a
-- designation nor stamp a clock. It exists so the SD-60 rule holds for EVERY
-- write path — the column-level client UPDATE that 0003 grants, the DEFINER body
-- of 0006's `device_enroll`, and the `device_set_writer` RPC that 0008 will add.
--
-- WHY A TRIGGER AND NOT ONLY A POLICY. RLS is not consulted for a SECURITY
-- DEFINER function's own writes, and it has no column dimension. A policy alone
-- would therefore leave the 0008 RPC — the app's intended entry point — entirely
-- ungoverned by the ruling it exists to implement.
--
-- WHY THIS DOES NOT BLOCK DEFINER PATHS STRUCTURALLY. The guard authorizes on
-- `auth.uid()`, which is derived from the request JWT and survives into a DEFINER
-- body unchanged. An owner calling the 0008 RPC passes; a manager calling the
-- same RPC does not. What is refused is the non-owner, not the mechanism.
--
-- "LIVE WRITER" is one definition, used three times in this file: the index
-- predicate, the preflight, and here. A row is a live writer when
-- `revoked_at IS NULL AND evidence_writer_at IS NOT NULL`. Becoming one by ANY
-- route is a designation change — including un-revoking a device that still
-- carries the flag, which is precisely how a non-owner would otherwise reclaim
-- the designation through 0006's idempotent re-enrol.
CREATE OR REPLACE FUNCTION sync_authz.devices_writer_designation_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_designation_changed boolean;
  v_becomes_live_writer boolean;
  v_was_live_writer     boolean;
  v_other_writer        uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_was_live_writer     := false;
    v_designation_changed := NEW.evidence_writer_at IS NOT NULL;
  ELSE
    v_was_live_writer     := OLD.revoked_at IS NULL AND OLD.evidence_writer_at IS NOT NULL;
    v_designation_changed := NEW.evidence_writer_at IS DISTINCT FROM OLD.evidence_writer_at;
  END IF;

  v_becomes_live_writer := NEW.revoked_at IS NULL AND NEW.evidence_writer_at IS NOT NULL;

  -- Nothing about the designation moved. Metadata refreshes, heartbeats and
  -- revocations pass straight through: this guard governs one column's meaning,
  -- not the table.
  IF NOT v_designation_changed AND NOT (v_becomes_live_writer AND NOT v_was_live_writer) THEN
    RETURN NEW;
  END IF;

  -- THE SD-60 RULE. Note the ordering: identity/authority FIRST, then the
  -- uniqueness courtesy check. A non-owner must learn that they are not the
  -- owner, never that the slot happens to be taken — the second answer is a
  -- fact about the org that the first caller was not authorized to ask for.
  IF NOT sync_authz.is_org_owner(NEW.org_id) THEN
    RAISE EXCEPTION
      'devices write refused: E_WRITER_NOT_OWNER — only the OWNER of this org may change evidence-writer designation (SD-60, ratified 2026-08-09)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The typed form of the unique-index violation, in 0006's
  -- "never a raw 23505" spirit. The INDEX remains the authority — this check is
  -- advisory and racy by construction, and a loser that slips past it still hits
  -- the index and still fails. What it buys is that the SEQUENTIAL case, which
  -- is every real case, gets a token instead of an opaque constraint name.
  -- An atomic handoff that clears the old writer and sets the new one in ONE
  -- transaction passes: the statement sees its own earlier write.
  --
  -- DELIBERATELY *NOT* ERRCODE 'unique_violation'. 0006's `device_enroll` wraps
  -- its INSERT in `EXCEPTION WHEN unique_violation` and reports
  -- E_DEVICE_INSTALL_TAKEN, whose sanctioned client response is to mint a fresh
  -- install id — the exact wrong move for a writer collision, and one that
  -- silently multiplies device rows. Raising the plpgsql default P0001 keeps
  -- this refusal outside that handler's reach, so the token survives to the
  -- caller. Changing this to 23505 to "match the index" would re-open the bug.
  IF v_becomes_live_writer AND NOT v_was_live_writer THEN
    SELECT d.id INTO v_other_writer
    FROM public.devices d
    WHERE d.org_id = NEW.org_id
      AND d.revoked_at IS NULL
      AND d.evidence_writer_at IS NOT NULL
      AND (TG_OP = 'INSERT' OR d.id <> NEW.id)
    LIMIT 1;

    IF v_other_writer IS NOT NULL THEN
      RAISE EXCEPTION
        'devices write refused: E_WRITER_ALREADY_DESIGNATED — org % already has a live evidence writer (device %); clear it in the same transaction to hand the designation over',
        NEW.org_id, v_other_writer;
    END IF;
  END IF;

  RETURN NEW;
END
$$;

COMMENT ON FUNCTION sync_authz.devices_writer_designation_guard() IS
  'SD-60 row-level binding: any INSERT that lands a live evidence writer, any change to evidence_writer_at, and any transition INTO live-writer state (including un-revoking a device that still carries the flag) requires sync_authz.is_org_owner on the row''s org. Refusal-only — it assigns to nothing. Runs for EVERY write path including SECURITY DEFINER bodies, which RLS does not reach; authority comes from auth.uid(), which a DEFINER call preserves.';

DROP TRIGGER IF EXISTS devices_writer_designation_guard ON public.devices;
CREATE TRIGGER devices_writer_designation_guard
  BEFORE INSERT OR UPDATE ON public.devices
  FOR EACH ROW EXECUTE FUNCTION sync_authz.devices_writer_designation_guard();

-- --- 3c. The privilege-layer half: a RESTRICTIVE policy --------------------
--
-- MUST be RESTRICTIVE. Permissive policies (everything 0001-0006 creates) are
-- combined with OR, so a narrower permissive policy next to 0003's
-- `devices_update_admin` would widen nothing and narrow nothing — it would be
-- decoration. RESTRICTIVE policies are combined with AND, which is how a later
-- migration tightens an earlier one WITHOUT rewriting it.
--
-- 0003's `devices_update_admin` is left exactly as it is. After this policy the
-- effective client rule is: entitled AND role IN ('owner','admin') AND
-- role = 'owner' — i.e. owner.
--
-- WHAT AN ADMIN NOW SEES. An RLS USING failure on UPDATE is not an error: the row
-- simply does not match and the statement reports 0 rows. So the honest client
-- story is "0 rows updated", and the TYPED refusal only appears on paths that
-- reach the row (the DEFINER RPC). Both halves are probed separately in the
-- companion probe file for exactly this reason.
DROP POLICY IF EXISTS devices_update_owner_only ON public.devices;
CREATE POLICY devices_update_owner_only ON public.devices
  AS RESTRICTIVE
  FOR UPDATE TO authenticated
  USING (sync_authz.is_org_owner(org_id))
  WITH CHECK (sync_authz.is_org_owner(org_id));

COMMENT ON POLICY devices_update_owner_only ON public.devices IS
  'SD-60: RESTRICTIVE, so it ANDs with 0003''s permissive devices_update_admin instead of ORing uselessly beside it. Narrows the ONE role literal in the 0003 policy layer from (owner, admin) to owner. It covers every client UPDATE on devices, which today is exactly the evidence_writer_at column grant (0003:700-702); a future migration that grants a second updatable column inherits owner-only on it, which is the fail-closed direction.';

-- ===========================================================================
-- 4. SD-50 — `public.sync_identity_status`
--
-- The body below is the reviewed SQL from docs/alpha/1.0.2-SYNC-DIAGNOSIS.md
-- §6.4, carried across unchanged. Eight states, no more and no fewer:
--   identity_unresolved, not_member, membership_revoked, membership_inactive,
--   seat_missing, device_not_enrolled, device_revoked, active
-- `active` additionally returns `device_id` and `evidence_writer`.
--
-- NO SESSION IS A REFUSAL, NOT A STATE. `E_IDENTITY_NO_SESSION` raises rather
-- than returning a ninth state, because a caller with no session has not asked a
-- question about an identity — it has failed to present one, and the client must
-- route that to re-auth rather than to a status banner.
--
-- NOT AN ENUMERATION ORACLE. A caller who is not a member of `p_org_id` gets
-- `not_member` whether the org exists or not. `org_not_found` would let anyone
-- with a valid session probe the tenant space one uuid at a time.
--
-- STABLE + SECURITY DEFINER + pinned empty search_path: it reads org_members,
-- license_seats and devices, three tables whose RLS a plain caller cannot satisfy
-- in the very states this function exists to report.
--
-- BOTH PARAMETERS DEFAULT NULL (deviation D-e, director ruling 2026-08-09). The
-- shipped client at electron/team/controller.js:1694 calls
-- `supabase.rpc('sync_identity_status')` with NO arguments at all. PostgREST
-- resolves an RPC by the argument NAMES in the request body, so against a
-- mandatory (uuid, uuid) that call is PGRST202 "no function matches" — and every
-- revoked, inactive, seatless and unenrolled state this RPC was written to
-- report would be permanently unreachable from the app that needs them. The
-- defaults route the zero-arg call into the base's own null-argument branch,
-- which answers `identity_unresolved`: the truthful description of a client that
-- has not yet said WHICH identity it is asking about. No new branch, no ninth
-- state, and the signature is still (uuid, uuid), so every caller that already
-- passes two arguments is byte-for-byte unaffected.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.sync_identity_status(
  p_org_id uuid DEFAULT NULL,
  p_install_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_member public.org_members%ROWTYPE;
  v_device public.devices%ROWTYPE;
  v_has_seat boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sync_identity_status refused: E_IDENTITY_NO_SESSION'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('state', 'identity_unresolved');
  END IF;

  SELECT * INTO v_member FROM public.org_members m
   WHERE m.org_id = p_org_id AND m.user_id = v_uid;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('state', 'not_member');
  END IF;
  IF v_member.revoked_at IS NOT NULL OR v_member.status = 'suspended' THEN
    RETURN pg_catalog.jsonb_build_object('state', 'membership_revoked');
  END IF;
  IF v_member.status <> 'active' THEN
    RETURN pg_catalog.jsonb_build_object('state', 'membership_inactive');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.license_seats s
     WHERE s.org_id = p_org_id AND s.user_id = v_uid
       AND s.released_at IS NULL
  ) INTO v_has_seat;
  IF NOT v_has_seat THEN
    RETURN pg_catalog.jsonb_build_object('state', 'seat_missing');
  END IF;

  SELECT * INTO v_device FROM public.devices d
   WHERE d.org_id = p_org_id AND d.user_id = v_uid
     AND d.install_id = p_install_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('state', 'device_not_enrolled');
  END IF;
  IF v_device.revoked_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('state', 'device_revoked');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'active',
    'device_id', v_device.id,
    'evidence_writer', v_device.evidence_writer_at IS NOT NULL
  );
END
$$;

COMMENT ON FUNCTION public.sync_identity_status(uuid, uuid) IS
  'SD-50: the honest answer to "why is sync refused?", replacing the client-side inference that turned every failure into E_TEAM_REVOKED. Returns exactly one of identity_unresolved, not_member, membership_revoked, membership_inactive, seat_missing, device_not_enrolled, device_revoked, active; active also carries device_id and evidence_writer. Raises E_IDENTITY_NO_SESSION when there is no auth.uid(). Deliberately reports not_member and NEVER org_not_found, so it cannot be used to enumerate org ids.';

-- ===========================================================================
-- 5. SD-37-RECON — CLOSE THE `supabase_admin` DEFAULT-ACL BRANCH 0003 SKIPPED
--
-- NEW FINDING, ADDED AFTER THE §6.4 BASE WAS WRITTEN. Source: SD-37
-- reconciliation against staging, read-only, 2026-08-09. Nothing in §1-§4 above
-- is touched by this section; it stands alone and can be read alone.
--
-- WHAT WAS MEASURED. `pg_default_acl` on staging still carries, for grantor
-- `supabase_admin` in schema `public`:
--     TABLES     anon=arwdDxtm/supabase_admin  authenticated=arwdDxtm/supabase_admin
--     FUNCTIONS  anon=X/supabase_admin         authenticated=X/supabase_admin
--     SEQUENCES  anon=rwU/supabase_admin       authenticated=rwU/supabase_admin
--
-- WHY IT SURVIVED 0003. A.2 (0003:119-139) loops over ARRAY['postgres',
-- 'supabase_admin'] and executes its three ALTERs only
-- `IF ... pg_has_role(current_user, grantor, 'MEMBER')`. The migration role is a
-- member of `postgres` and NOT of `supabase_admin`, so the postgres branch fired
-- and the supabase_admin branch was skipped — with no output, no warning, and no
-- assertion downstream that would have noticed. 0003's own comment anticipated
-- the case ("if it is not, the platform owns that role's defaults and the
-- staging apply must re-verify with the database advisors"), and the re-verify
-- is what did not happen.
--
-- WHY IT MATTERS EVEN THOUGH NOTHING IS BROKEN TODAY. Default ACLs apply at
-- CREATE time, so no existing object carries these grants — 0003 A.1 revoked
-- what existed, and every table created since arrived through this migration
-- stream under the `postgres` grantor. The exposure is entirely FUTURE: the
-- first object `supabase_admin` ever creates in `public` — a platform feature, a
-- restore, an extension's helper table — arrives with `arwdDxtm` for `anon`.
-- That is a fail-open waiting on an event nobody in this repo controls.
--
-- THE IDIOM IS 0003 A.2's, VERBATIM IN SHAPE. Same three statements, same
-- `format(%I)` quoting, same grantor loop. ONE deliberate difference, and it is
-- the entire point of this section: the silent skip is replaced by a LOUD
-- WARNING (E_DEFAULT_ACL_UNREACHABLE) that names the refused statements in
-- DETAIL and leaves the finding OPEN for the FU-SY-9 gate — a warning, not an
-- exception, so an unreachable grantor cannot roll back the four live closures
-- in sections 1-4. "Skipped quietly" is what produced this finding.
-- ===========================================================================
DO $$
DECLARE
  grantor  text;
  stmt     text;
  blocked  text := '';
BEGIN
  FOREACH grantor IN ARRAY ARRAY['postgres', 'supabase_admin'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = grantor);

    FOREACH stmt IN ARRAY ARRAY[
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC',
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC',
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, PUBLIC'
    ] LOOP
      BEGIN
        EXECUTE format(stmt, grantor);
      EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
        -- Collected, not swallowed. The assertion below is what finally decides
        -- whether the outcome is acceptable; this only makes the reason legible.
        blocked := blocked || E'\n  ' || format(stmt, grantor) || ';';
      END;
    END LOOP;
  END LOOP;

  -- WARNING, NOT EXCEPTION — DIRECTOR RULING D1, 2026-08-09.
  --
  -- The first draft re-raised here. On hosted Supabase the applying role is very
  -- likely NOT a member of `supabase_admin`, so that raise would abort the whole
  -- migration and take §1-§4 down with it: SD-35, SD-44, SD-50 and SD-60 are all
  -- LIVE findings with reachable consequences today, and SD-37-recon is a
  -- FUTURE-ONLY gap that has never once been exercised. Trading four live fixes
  -- for one latent one is the wrong trade, and it is the trade an abort makes.
  --
  -- So the branch warns, loudly and with the statements attached. The token is
  -- unchanged, the statements are printed ready to paste, and the closing
  -- assertion below is narrowed to match — see its scope note. This is NOT a
  -- return to 0003 A.2's silent skip: a WARNING appears in the apply output and
  -- the forward-carry register records that the closure stays OPEN until the
  -- warning stops firing.
  IF blocked <> '' THEN
    RAISE WARNING
      'migration 0007 SD-37-recon INCOMPLETE: this role cannot alter default privileges for every grantor that can create objects in public'
      USING
        DETAIL = 'E_DEFAULT_ACL_UNREACHABLE — the following statements were REFUSED and remain OUTSTANDING:' || blocked,
        HINT   = 'Run the listed statements as a superuser (or as the grantor role itself). Until they succeed, the supabase_admin default-ACL closure is OPEN and must be surfaced at the FU-SY-9 owner gate (0007 forward-carry item 7). Do NOT delete this section to silence the warning: skipping quietly is the exact defect SD-37-recon records against 0003 A.2.';
  END IF;
END
$$;

-- ===========================================================================
-- 6. GRANTS — the R4 CLOSURE idiom (0004:1054-1087, 0006 §4), copied in shape
--
-- `authenticated` is revoked FIRST, with CASCADE, on EVERY application: a
-- re-GRANT does not remove a grant option, so a hand-made
-- `GRANT EXECUTE ... WITH GRANT OPTION` would otherwise survive every re-apply,
-- and under the default RESTRICT a delegated dependent grant would make the
-- revoke ERROR and abort with the privilege still in place.
--
-- 0003 revoked EXECUTE on ALL FUNCTIONS IN SCHEMA public AND sync_authz from
-- PUBLIC/anon/authenticated at ITS apply time only — a statement about the
-- functions that existed then, not about these. What governs a function created
-- HERE is the DEFAULT ACL of the grantor role at creation time, which is exactly
-- the thing §5 has just been reconciling and which no file should assume it
-- knows. So both traps are closed explicitly rather than inferred: the REVOKE
-- makes "anon can call it" impossible regardless of what the default was, and
-- the GRANT makes "nobody can call it" impossible regardless of 0003's blanket
-- revoke. Neither line is redundant unless you already trust the answer to the
-- question SD-37-recon just proved nobody had checked.
-- ===========================================================================
REVOKE EXECUTE ON FUNCTION public.sync_identity_status(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.sync_identity_status(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_identity_status(uuid, uuid)
  TO authenticated;

-- `is_org_owner` IS granted: it appears in a RESTRICTIVE POLICY expression, and
-- policy expressions are evaluated as the QUERYING role. Without the grant every
-- client UPDATE on devices would fail with "permission denied for function"
-- rather than with the honest 0-row denial the policy is meant to produce.
REVOKE EXECUTE ON FUNCTION sync_authz.is_org_owner(uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.is_org_owner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION sync_authz.is_org_owner(uuid) TO authenticated;

-- The trigger function gets NO client grant at all, exactly as 0005 does for
-- `sync_ingest.ingest_receipts_guard` (0005:1117). EXECUTE on a trigger function
-- is checked at CREATE TRIGGER time, not at fire time, so revoking it from every
-- client role costs the trigger nothing and removes a directly-callable entry
-- point into a SECURITY DEFINER body.
REVOKE ALL ON FUNCTION sync_authz.devices_writer_designation_guard()
  FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 7. FAIL-CLOSED SHAPE ASSERTIONS
--
-- Everything above is idempotent, which means every object may already have
-- existed in an incompatible shape, and two of them (the ALTER and the
-- RESTRICTIVE policy) modify the effective meaning of objects created by earlier
-- migrations. These read the catalog back and abort on any mismatch. They add no
-- table and no column: this is assertion logic.
-- ===========================================================================

-- A0 — the §6.4 assertion, carried across verbatim. It is the narrowest possible
-- statement of the SD-50 requirement and it stays first.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.sync_identity_status(uuid,uuid)'::regprocedure
      AND p.prosecdef
      AND pg_catalog.replace(
        coalesce(pg_catalog.array_to_string(p.proconfig, ','), ''), '"', ''
      ) = 'search_path='
  ) THEN
    RAISE EXCEPTION '0007 assertion failed: sync_identity_status shape';
  END IF;
END
$$;

DO $$
DECLARE
  fn      record;
  needed  text;
  v_index oid;
BEGIN
  -- A1 — every function this file creates or alters carries a pinned EMPTY
  -- search_path. The stored form is normalized before comparison because
  -- PostgreSQL re-prints the pin as `search_path=""` on some versions and
  -- `search_path=` on others; comparing raw text is a version-fragile assertion
  -- that fails OPEN the first time the catalog printer changes.
  FOR needed IN
    SELECT unnest(ARRAY[
      'public.sync_identity_status(uuid, uuid)',
      'sync_authz.is_org_owner(uuid)',
      'sync_authz.devices_writer_designation_guard()',
      'sync_authz.is_declared_evidence(text, text, text)'
    ])
  LOOP
    IF to_regprocedure(needed) IS NULL THEN
      RAISE EXCEPTION 'migration 0007 shape assertion failed: % does not exist after this migration', needed;
    END IF;

    SELECT p.prosecdef AS secdef,
           coalesce(array_to_string(p.proconfig, ','), '') AS cfg,
           replace(coalesce(array_to_string(p.proconfig, ','), ''), '"', '') AS cfg_norm
      INTO fn
    FROM pg_catalog.pg_proc p
    WHERE p.oid = to_regprocedure(needed);

    IF fn.cfg_norm <> 'search_path=' THEN
      RAISE EXCEPTION
        'migration 0007 shape assertion failed: % must pin SET search_path='''' (found proconfig=%)', needed, coalesce(nullif(fn.cfg, ''), '<none>');
    END IF;
  END LOOP;

  -- A2 — SECURITY DEFINER, asserted per function rather than in the loop,
  -- because it is NOT uniform. DEFINER without the pin is the classic
  -- search_path hijack; the pin without DEFINER makes a function unable to read
  -- the tables it exists to read. But `is_declared_evidence` needs no privileges
  -- at all, and DEFINER on it would be surface for free — so it is asserted
  -- NOT to be DEFINER. (§6.4's fix-catalog line reads "prosecdef=true ... both
  -- for sync_identity_status and is_declared_evidence"; that would require
  -- CHANGING 0004's function, which SD-35 does not ask for and which this file
  -- deliberately does not do. Deviation recorded here, in the assertion that
  -- pins the opposite.)
  FOR needed IN
    SELECT unnest(ARRAY[
      'public.sync_identity_status(uuid, uuid)',
      'sync_authz.is_org_owner(uuid)',
      'sync_authz.devices_writer_designation_guard()'
    ])
  LOOP
    IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure(needed)) THEN
      RAISE EXCEPTION
        'migration 0007 shape assertion failed: % must be SECURITY DEFINER (it reads or authorizes against tables the caller cannot reach in the very states it reports)', needed;
    END IF;
  END LOOP;

  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('sync_authz.is_declared_evidence(text, text, text)')) THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: sync_authz.is_declared_evidence became SECURITY DEFINER; SD-35 pins its search_path and changes nothing else';
  END IF;

  -- A3 — SD-35 did not disturb the rest of 0004's contract: still IMMUTABLE,
  -- still executable by `authenticated` (the observations policies evaluate it
  -- as the querying role and would break outright without the grant).
  IF (SELECT p.provolatile FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('sync_authz.is_declared_evidence(text, text, text)')) <> 'i' THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: sync_authz.is_declared_evidence is no longer IMMUTABLE';
  END IF;

  IF NOT has_function_privilege('authenticated', to_regprocedure('sync_authz.is_declared_evidence(text, text, text)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: authenticated lost EXECUTE on sync_authz.is_declared_evidence — the observations RLS policies (0004) would fail with permission denied';
  END IF;

  -- A3b — DEVIATION D-e, ASSERTED. Both parameters must carry DEFAULT NULL or
  -- the shipped zero-argument client call (controller.js:1694) is PGRST202 and
  -- every refusal state this RPC exists to report stays unreachable. A default
  -- is invisible in the signature, survives no `CREATE OR REPLACE` that forgets
  -- it, and cannot be spotted in any behavioural test that passes arguments —
  -- which is exactly why it is asserted rather than trusted.
  IF (SELECT p.pronargdefaults FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.sync_identity_status(uuid, uuid)')) <> 2 THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: public.sync_identity_status must declare DEFAULT NULL on BOTH parameters (found % defaulted); the zero-argument client call would fail with PGRST202',
      coalesce((SELECT p.pronargdefaults FROM pg_catalog.pg_proc p
                WHERE p.oid = to_regprocedure('public.sync_identity_status(uuid, uuid)')), 0);
  END IF;

  -- A4 — THE UNCALLABLE-RPC TRAP, and its mirror: `is_org_owner` is unusable
  -- inside the RESTRICTIVE policy without a client grant.
  IF NOT has_function_privilege('authenticated', to_regprocedure('public.sync_identity_status(uuid, uuid)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: authenticated holds no EXECUTE on public.sync_identity_status — the RPC would be uncallable from the app';
  END IF;
  IF NOT has_function_privilege('authenticated', to_regprocedure('sync_authz.is_org_owner(uuid)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: authenticated holds no EXECUTE on sync_authz.is_org_owner — every client UPDATE on public.devices would fail with permission denied instead of the intended 0-row denial';
  END IF;

  -- A5 — and the grants are NON-DELEGABLE. This is what the CASCADE revokes
  -- above claim; asserting it is what makes the claim checkable.
  IF has_function_privilege('authenticated', to_regprocedure('public.sync_identity_status(uuid, uuid)'), 'EXECUTE WITH GRANT OPTION')
     OR has_function_privilege('authenticated', to_regprocedure('sync_authz.is_org_owner(uuid)'), 'EXECUTE WITH GRANT OPTION') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: authenticated holds EXECUTE WITH GRANT OPTION on a 0007 function — the R4 closure did not reset it';
  END IF;

  -- A6 — anon reaches nothing this file added. Public signup is enabled on this
  -- project; an anon-callable identity RPC is a membership oracle for the
  -- entire internet, and an anon-callable owner predicate is worse.
  FOR needed IN
    SELECT unnest(ARRAY[
      'public.sync_identity_status(uuid, uuid)',
      'sync_authz.is_org_owner(uuid)',
      'sync_authz.devices_writer_designation_guard()'
    ])
  LOOP
    IF has_function_privilege('anon', to_regprocedure(needed), 'EXECUTE') THEN
      RAISE EXCEPTION 'migration 0007 shape assertion failed: anon holds EXECUTE on %', needed;
    END IF;
  END LOOP;

  IF has_function_privilege('authenticated', to_regprocedure('sync_authz.devices_writer_designation_guard()'), 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: authenticated holds EXECUTE on the devices writer guard; a trigger function needs no fire-time grant and must not be a callable entry point';
  END IF;

  -- A7 — SD-44: the index exists, is UNIQUE, and carries the exact predicate.
  -- An index of the right NAME with the wrong predicate enforces the wrong
  -- invariant while passing every existence check, which is the failure mode
  -- that makes a name-only assertion worthless here.
  SELECT c.oid INTO v_index
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'devices_one_live_writer_per_org' AND c.relkind = 'i';

  IF v_index IS NULL THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: index public.devices_one_live_writer_per_org is absent; the single-writer invariant is still only a convention';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    WHERE i.indexrelid = v_index
      AND i.indisunique
      AND i.indrelid = 'public.devices'::regclass
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) IS NOT NULL
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) LIKE '%revoked_at IS NULL%'
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) LIKE '%evidence_writer_at IS NOT NULL%'
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(org_id)%'
  ) THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: devices_one_live_writer_per_org is not a UNIQUE index on public.devices (org_id) with the predicate (revoked_at IS NULL AND evidence_writer_at IS NOT NULL); observed def: %',
      coalesce((SELECT pg_catalog.pg_get_indexdef(v_index)), '<none>');
  END IF;

  -- A8 — SD-60 layer 2: the guard trigger is present, enabled, BEFORE, row-level,
  -- and fires on both INSERT and UPDATE. A disabled trigger is the silent
  -- failure this assertion exists for.
  -- tgfoid IS PINNED, not just tgname. A trigger of the right name wired to a
  -- DIFFERENT function passes every name-and-flags check while enforcing
  -- something else entirely — and on this table "something else" means the
  -- SD-60 owner rule is silently not running.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.devices'::regclass
      AND t.tgname = 'devices_writer_designation_guard'
      AND t.tgfoid = to_regprocedure('sync_authz.devices_writer_designation_guard()')
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
      AND (t.tgtype & 1) = 1          -- FOR EACH ROW
      AND (t.tgtype & 2) = 2          -- BEFORE
      AND (t.tgtype & 4) = 4          -- ON INSERT
      AND (t.tgtype & 16) = 16        -- ON UPDATE
  ) THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: public.devices has no ENABLED BEFORE INSERT OR UPDATE row trigger named devices_writer_designation_guard bound to sync_authz.devices_writer_designation_guard(); observed: %',
      coalesce((SELECT string_agg(t.tgname || ' -> ' || t.tgfoid::regprocedure::text
                                  || ' (tgenabled=' || t.tgenabled || ', tgtype=' || t.tgtype::text || ')', '; ')
                FROM pg_catalog.pg_trigger t
                WHERE t.tgrelid = 'public.devices'::regclass AND NOT t.tgisinternal), '<no user triggers on public.devices>');
  END IF;

  -- A9 — SD-60 layer 1, asserted to its CONTENT and not just its label.
  --
  -- Name + permissive-flag + command is the shallow version of this check, and
  -- it would pass for a RESTRICTIVE UPDATE policy whose predicate is `true`,
  -- or one scoped to a role nobody uses. Both of those enforce exactly nothing
  -- while reading correctly in `\d public.devices` and in every policy listing.
  -- So: the owner predicate must appear in BOTH polqual (which rows may be
  -- targeted) and polwithcheck (what the row may become) — USING alone would let
  -- a non-owner's UPDATE through on a row it could already see — and polroles
  -- must be exactly {authenticated}, since polroles = {0} means PUBLIC and a
  -- policy aimed at some other role leaves the client path ungated.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy p
    WHERE p.polrelid = 'public.devices'::regclass
      AND p.polname = 'devices_update_owner_only'
      AND NOT p.polpermissive
      AND p.polcmd = 'w'              -- UPDATE
      AND pg_catalog.pg_get_expr(p.polqual, p.polrelid) LIKE '%is_org_owner(org_id)%'
      AND pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%is_org_owner(org_id)%'
      AND p.polroles = ARRAY['authenticated'::regrole::oid]
  ) THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: policy devices_update_owner_only on public.devices must be RESTRICTIVE, FOR UPDATE, TO authenticated, with sync_authz.is_org_owner(org_id) in BOTH USING and WITH CHECK; observed: %',
      coalesce((SELECT 'permissive=' || p.polpermissive::text
                     || ' cmd=' || p.polcmd::text
                     || ' roles=' || coalesce((SELECT string_agg(r.rolname, '+' ORDER BY r.rolname)
                                               FROM pg_catalog.pg_roles r WHERE r.oid = ANY(p.polroles)), 'PUBLIC')
                     || ' using=' || coalesce(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '<none>')
                     || ' check=' || coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '<none>')
                FROM pg_catalog.pg_policy p
                WHERE p.polrelid = 'public.devices'::regclass
                  AND p.polname = 'devices_update_owner_only'), '<policy absent>');
  END IF;

  -- A10 — 0003's policy is still there. This file TIGHTENS it and must never
  -- have replaced it: if devices_update_admin is gone, the entitlement component
  -- (is_entitled) went with it and a seatless owner would regain the column.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy p
    WHERE p.polrelid = 'public.devices'::regclass
      AND p.polname = 'devices_update_admin'
      AND p.polpermissive
  ) THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: 0003''s permissive policy devices_update_admin is missing from public.devices; 0007 ANDs onto it and never replaces it';
  END IF;

  -- A11 — 0007 changed NOTHING about the grant posture it inherits. A migration
  -- that quietly widened any of these would pass every test above and still be
  -- the defect.
  IF has_table_privilege('authenticated', 'public.devices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.devices', 'DELETE')
     OR has_table_privilege('authenticated', 'public.devices', 'UPDATE') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: authenticated holds table-level INSERT/UPDATE/DELETE on public.devices — enrolment and revocation stay denied at the grant layer';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.devices', 'evidence_writer_at', 'UPDATE') THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: the column-level GRANT UPDATE (evidence_writer_at) on public.devices is gone — the owner''s writer-designation path is broken, and SD-60 narrows that path rather than removing it';
  END IF;

  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.devices'::regclass) THEN
    RAISE EXCEPTION
      'migration 0007 shape assertion failed: RLS is not enabled on public.devices, so neither the 0003 policy nor the 0007 restrictive policy is being consulted at all';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- SD-37-RECON ASSERTION (kept separate from the block above, because it belongs
-- to the addendum finding and not to the §6.4 base).
--
-- This is the assertion 0003 A.2 never had, and its absence is why a skipped
-- branch survived a full apply, a review and a verification pass. It reads
-- `pg_default_acl` back and refuses to let 0007 commit while ANY grantor's
-- default privileges in schema `public` still hand something to `anon` or
-- `authenticated`.
--
-- SCOPE — RULING D1(b), AND THE REASON IT IS NOT WIDER. This asserts only over
-- grantors whose defaults THIS ROLE COULD ACTUALLY HAVE ALTERED, via
-- `pg_has_role(current_user, d.defaclrole, 'USAGE')`. An assertion that can
-- abort on something no statement in this file is able to fix is not a safety
-- net, it is a tripwire on the applier's own privileges — and it would abort
-- §1-§4 for a future-only gap, which is precisely what D1 rules against. Same
-- reasoning, same idiom, as the `defaclnamespace = 0` exclusion below.
--
-- Within that scope it is still WIDER than the fix: §5 alters two NAMED
-- grantors, this checks every reachable grantor in the schema. A third grantor
-- appearing is an abort that names it, not a success that fixed two roles.
--
-- WHAT THIS DELIBERATELY DOES NOT CATCH: an unreachable grantor's dirty
-- defaults. That case is the RAISE WARNING in §5, the E_DEFAULT_ACL_UNREACHABLE
-- token, forward-carry item 7, and probe H1 — which is scoped WIDER than this
-- assertion on purpose, because a probe reports without aborting anything.
--
-- SCOPE NOTE: `defaclnamespace = 0` rows are GLOBAL defaults (all schemas) and
-- are NOT asserted here, because §5 does not alter them and an assertion that
-- can abort on something the file does not fix is a trap. The probe file lists
-- them as an INFO roster instead.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_dirty text;
BEGIN
  SELECT pg_catalog.string_agg(
           format('%s grants %s on %s to %s',
                  coalesce(g.rolname, '<dropped role>'),
                  a.privilege_type,
                  CASE d.defaclobjtype
                    WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES'
                    WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES'
                    ELSE d.defaclobjtype::text END,
                  grantee.rolname),
           E'\n  ' ORDER BY g.rolname, d.defaclobjtype, grantee.rolname, a.privilege_type)
    INTO v_dirty
  FROM pg_catalog.pg_default_acl d
  JOIN pg_catalog.pg_namespace n ON n.oid = d.defaclnamespace
  LEFT JOIN pg_catalog.pg_roles g ON g.oid = d.defaclrole
  CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
  JOIN pg_catalog.pg_roles grantee ON grantee.oid = a.grantee
  WHERE n.nspname = 'public'
    AND grantee.rolname IN ('anon', 'authenticated')
    AND pg_has_role(current_user, d.defaclrole, 'USAGE');

  IF v_dirty IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0007 SD-37-recon assertion failed: default privileges in schema public still grant to a client role, for a grantor THIS ROLE CAN alter'
      USING
        DETAIL = 'E_DEFAULT_ACL_FAIL_OPEN — remaining grants:' || E'\n  ' || v_dirty,
        HINT   = 'Every grantor that can create objects in public must have its anon/authenticated defaults revoked. This role CAN alter the grantor(s) listed above, so §5 attempting it and this assertion still failing means something re-granted them — investigate before re-applying. Grantors this role CANNOT alter are out of scope here by ruling D1(b); they surface as the E_DEFAULT_ACL_UNREACHABLE warning from §5 and as probe H1.';
  END IF;
END
$$;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0007 cannot discharge)
--
-- 1. `public.device_set_writer` RPC (0008). SD-60 names the RULE; the app still
--    has no ENTRY POINT for it beyond the raw column UPDATE 0003 grants. 0008
--    must add a SECURITY DEFINER RPC with a pinned empty search_path that (a)
--    clears the outgoing writer and sets the incoming one in ONE transaction so
--    the unique index and this file's guard both see a consistent handoff, (b)
--    writes its `device.set_writer` row to `public.activity_log` in that same
--    transaction (§N.3), and (c) adds NO owner check of its own beyond what the
--    guard already enforces — a second, divergent copy of the owner rule is how
--    the two drift apart. This file's guard is what makes that RPC safe to write.
--
-- 2. NON-OWNER FIRST-DEVICE ENROLMENT (header consequence (a)). 0006's
--    default-writer rule assigns the designation inside `device_enroll`. In an
--    org whose devices are ALL revoked, a non-owner's enrolment now refuses with
--    E_WRITER_NOT_OWNER instead of silently becoming the writer. Whoever owns
--    teammate onboarding must decide between: the owner enrols first (status quo,
--    no change needed), or 0008 amends `device_enroll` to leave
--    `evidence_writer_at` NULL for non-owners and let the owner designate
--    afterwards. Relaxing this guard is not on the list.
--
-- 3. REVOCATION DOES NOT CLEAR THE DESIGNATION (header consequence (b)).
--    `devices.evidence_writer_at` survives revocation, so a revoked ex-writer
--    re-enrolling un-revokes itself back INTO live-writer state. The guard now
--    catches that, but the cleaner fix belongs to the revocation RPC that 0003
--    forward-carry item 2b still owes: clear `evidence_writer_at` when a device
--    is revoked, and the ambiguity disappears at the source.
--
--    RESIDUAL, NARROW BUT REAL — THE 0006 HANDLER INTERACTION. The guard raises
--    P0001 precisely so 0006's `EXCEPTION WHEN unique_violation` cannot swallow
--    it. The INDEX cannot do the same: if two enrolments race and the loser is
--    caught by the index rather than by the guard, the 23505 surfaces INSIDE
--    `device_enroll`'s handler and is reported as E_DEVICE_INSTALL_TAKEN — whose
--    sanctioned client response, minting a fresh install id, does not help and
--    adds a device row. The window is a concurrent first-device enrolment into
--    an org that already has a live writer, which the sanctioned rollout order
--    does not produce. 0008 closes it properly by enrolling writer-less; until
--    then, probe X3c is what documents the mislabel so a debugger meeting
--    E_DEVICE_INSTALL_TAKEN knows to check the writer state too.
--
-- 4. ACTIVITY LOG FOR DESIGNATION CHANGES. Nothing here writes one. The guard is
--    refusal-only by design (0004/0005 house rule: a guard assigns to nothing),
--    so the audit row is 0008's obligation, not this file's. Until 0008 lands,
--    a designation change made through the raw column UPDATE leaves no trace
--    beyond the column's own timestamp.
--
-- 5. `sync_identity_status` IS NOT A GATE. It reports; it authorizes nothing.
--    The client must not treat `active` as permission to write — the evidence
--    writer predicate (§D), the RLS policies, and the ingest gateway remain the
--    authorities. A client that starts pushing because this RPC said `active`
--    has reintroduced the inference SD-50 exists to delete, in the opposite
--    direction.
--
-- 6. SERVICE-ROLE AND SQL-EDITOR PATHS. `auth.uid()` is NULL in the Supabase SQL
--    editor and for a bare service-role connection, so the guard refuses writer
--    designation there too, for everyone. That is the fail-closed reading of
--    SD-60 and it is intended — the owner designates from an authenticated
--    session. It also means a director CANNOT hand-repair a designation from the
--    SQL editor after this lands. If the owner wants a break-glass, it must
--    arrive as a reviewed, logged, explicitly-named path, not as a hole in this
--    guard.
--
-- 7. THE `supabase_admin` DEFAULT-ACL CLOSURE MAY STILL BE OPEN AFTER THIS
--    FILE APPLIES (SD-37-recon; ruling D1(d)). §5 now WARNS instead of aborting
--    when the applying role cannot alter a grantor's defaults, and the closing
--    assertion is scoped to grantors this role can actually reach. So a clean
--    apply is NOT by itself evidence that the finding is closed.
--
--    THE DECIDING FACT is pre-apply probe P0-c:
--      SELECT current_user, pg_has_role(current_user,'supabase_admin','USAGE');
--    If that is FALSE, expect the E_DEFAULT_ACL_UNREACHABLE warning in the apply
--    output, and THE CLOSURE REMAINS OPEN: the statements printed in the
--    warning's DETAIL must be run by a superuser, and until probe H1 returns
--    `<none — clean>` this finding MUST BE SURFACED AT THE FU-SY-9 OWNER GATE as
--    outstanding. Do not mark SD-37-recon closed on the strength of a green
--    migration; mark it closed on the strength of H1.
--
-- 8. DEFAULT ACLs OUTSIDE `public` (SD-37-recon, the part §5 never attempts).
--    §5 and its assertion cover schema `public` only, which is the only
--    Data-API-exposed schema this stream owns. GLOBAL default privileges
--    (`pg_default_acl.defaclnamespace = 0`) and defaults on `sync_authz` /
--    `sync_ingest` are neither altered nor asserted here; the probe file lists
--    them as a roster so the baseline exists. If a roster row ever shows a
--    client role, it needs its own reviewed migration — not a widening of §5's
--    assertion, which would then abort on something no file fixes.
--
-- 9. THE CLIENT SIX-STATE MATRIX RE-POINT (FU-SY-7 client step). Deviation D-e
--    makes the shipped ZERO-ARGUMENT call at electron/team/controller.js:1694
--    safe — it returns `identity_unresolved` instead of PGRST202 — and that is
--    all it makes it. `identity_unresolved` is not a diagnosis; the seven other
--    states stay unreachable until the client PASSES REAL ARGUMENTS. The client
--    work must therefore send `p_org_id` and `p_install_id` whenever it has
--    them, and the zero-arg shape must REMAIN safe for the boot path that runs
--    before an identity is known. Both halves are the acceptance criterion, and
--    a client that only ever calls it zero-arg has re-implemented the SD-50
--    blindness with a friendlier error string.
--
-- 10. HOW MANY OWNERS CAN AN ORG HAVE? `sync_authz.is_org_owner` is
--    PLURAL-CAPABLE by construction: it EXISTS-tests `org_members.role='owner'`,
--    and nothing in 0001-0007 constrains that to one row per org. Meanwhile
--    `orgs.owner_user_id` is singular. The two can disagree, and if they ever do,
--    SD-60's "only the owner account" silently becomes "any owner-role member".
--    0007 does NOT add the constraint: making it structural is a data-shape
--    ruling about co-ownership that belongs to whoever owns the membership
--    model, and a unique index added here could abort an apply over a tenant
--    condition no finding has examined. Probe I1 rosters owner-role counts per
--    org and asserts the real tenant has exactly one; if the owner wants
--    single-ownership enforced rather than observed, that is a 0008 partial
--    unique index on (org_id) WHERE role='owner' AND status='active' AND
--    revoked_at IS NULL, plus a reconciliation with orgs.owner_user_id.
--
-- 11. ADVISORS. Supabase's database and security advisors are runnable only
--    against a live project; this file has never been applied to one. The
--    SD-37-recon finding is exactly the class the security advisor reports, and
--    it went unreported for a full apply cycle — run them after this lands.
-- ===========================================================================
