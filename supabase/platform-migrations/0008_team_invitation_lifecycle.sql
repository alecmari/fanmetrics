-- Team Platform cloud foundation — migration 0008
-- (teammate invitation lifecycle: issue / accept / revoke, device writer
-- designation, device revocation, member revocation, device heartbeat).
--
-- Date authored: 2026-08-09.
--
-- Scope: the 1.0.2 sync-rebuild fix catalog section 6.5, plus the four
-- acceptance criteria carried forward from the excised legacy revoke path.
-- This file closes six findings and carries four criteria, and nothing else:
--
--   SD-4   teammate onboarding is substantially unbuilt: no issue/accept/revoke
--          RPC is deployed and the UI calls a retired contract. 0008 supplies
--          the SERVER half; the client half is SD-52 and is not this file.
--   SD-22  the live `invitations` table is deny-all with zero policies and zero
--          grants (correct, and preserved) but no privileged RPC reaches it, so
--          the issue/accept/revoke path is unreachable. Closed by seven
--          SECURITY DEFINER RPCs — NOT by policies on `invitations`, which this
--          file asserts stays zero-policy/zero-grant at the bottom.
--   SD-40  lifecycle step 5 (invitation issue) blocked: no RPC issues an
--          expiring one-use token storing only its hash. Closed by
--          `public.invitation_issue`.
--   SD-41  lifecycle step 6 (teammate acceptance) entirely absent: no single
--          server transaction verifies email/token/expiry, creates or activates
--          membership, assigns a seat, consumes the invite and audits. Closed
--          by `public.invitation_accept`.
--   SD-42  lifecycle step 7 (teammate device enrolment, pull-only by default)
--          blocked. 0006's `device_enroll` is the server candidate; 0007's
--          SD-60 guard made a NON-OWNER first enrolment FAIL OUTRIGHT (traced
--          below, deviation D-g). Closed here by replacing the ONE branch of
--          `device_enroll` that produces the designation, so a teammate enrols
--          WRITER-LESS and succeeds.
--   SD-51  the 0008 contract itself (doc lines 461-754): seven SECURITY DEFINER
--          RPCs rather than direct policies, all `SET search_path=''`, fully
--          qualified objects, caller from `auth.uid()`, explicit REVOKE/GRANT,
--          and an `activity_log` row in the same transaction.
--
-- CARRIED ACCEPTANCE CRITERIA (from the excised legacy revoke path — they are
-- requirements ON this file, not findings this file discovers):
--
--   SYNC-17  an already-enrolled device's re-fetch semantics. DISCHARGED BY
--            RESTATEMENT, NOT BY CODE THAT RESEALS ANYTHING — see the section
--            titled "SYNC-17" below. In the plaintext-plus-RLS model there are
--            no key envelopes, so there is no envelope to re-fetch; the honest
--            equivalent is that an already-enrolled device re-reads its own
--            status and roster standing on every heartbeat. `device_touch` is
--            therefore made to RETURN that state rather than to return only an
--            acknowledgement, and `public.sync_identity_status` (0007) is the
--            fuller read. Nothing is silently dropped.
--   SYNC-18  `member_revoke` is ONE transaction: suspends membership, releases
--            the seat, revokes that member's devices, elects a replacement
--            writer if one is needed AND permissible, and writes the audit row
--            — with an IDEMPOTENCY KEY so replay is safe.
--   SYNC-19  `device_revoke` is genuinely device-scoped: it targets one
--            `devices` row by id within one org, and a NULL device id is a
--            typed refusal rather than a user-wide null-narrowed no-op.
--   SYNC-21  the roster<->identity mapping is written AND VERIFIED at admit
--            time. `invitation_accept` re-reads membership, seat and
--            `sync_authz.is_entitled` after writing them and ABORTS the whole
--            acceptance on any mismatch, rather than writing best-effort.
--
-- LOCAL CANDIDATE. This file authorizes no apply and the builder never mutates
-- staging or production: application is DIRECTOR-performed (R1), after the
-- review and fresh-context verification gate, followed immediately by the
-- read-only probe set in the companion file
-- `0008-VERIFICATION-PROBES.sql`.
--
-- Forward-only: 0001, 0002, 0003, 0004, 0005, 0006 and 0007 are untouched (not
-- one byte), per the never-rewrite-an-applied-file rule in this directory's
-- README. Same disjoint-stream rule as 0001-0007: never co-applied with
-- supabase/legacy-mesh-migrations/**, never referenced by FK. Note the
-- distinction that deviation D-g depends on: REPLACING A FUNCTION BODY IN A
-- LATER MIGRATION IS NOT EDITING AN EARLIER FILE. 0007's own forward-carry item
-- 2 names that exact remedy for `device_enroll` and this file takes it.
--
-- Additive + idempotent (Law 3), in the exact shape 0002-0007 established:
-- functions use CREATE OR REPLACE, the index uses IF NOT EXISTS, GRANT/REVOKE
-- are naturally idempotent, and every safety-critical property is READ BACK OUT
-- OF THE CATALOG at the bottom so a pre-existing incompatible object ABORTS the
-- migration instead of being silently accepted.
--
-- NO DATA SEEDS. NO ACCOUNT ID ANYWHERE. NO EMAIL ADDRESS ANYWHERE. Every
-- identity in this file resolves through `auth.uid()` or through
-- `org_members.role` at call time. There is no literal UUID and no literal
-- email address in this file and there must never be one.
--
-- =============================================================================
-- TOKEN LAW (read this before changing one line of `invitation_issue`)
--
-- The invitation token is generated inside the database, RETURNED EXACTLY ONCE
-- in the RPC result, and NEVER STORED. Only `sha256(token)` reaches
-- `invitations.token_hash`, which is what 0002's own column COMMENT already
-- promises. Three consequences, all of them binding:
--
--   1. The `activity_log` row for `invitation.issue` carries the invitation id,
--      the role and the expiry. It does NOT carry the token, and it must never
--      be widened to carry it: `activity_log` is readable by org admins under
--      0003's policies, and a token in `detail` is a token that anyone who can
--      read the audit trail can redeem.
--   2. Neither `invitation_issue` nor `invitation_accept` contains ANY server
--      log statement. Assertion A6 at the bottom reads the function definitions
--      back out of the catalog and refuses the migration if a NOTICE/LOG/INFO/
--      DEBUG level statement was ever added to either body, because that is the
--      one edit that would put a live token into `postgres.log` while passing
--      every behavioural test.
--   3. The CLIENT must not log the return body either. That obligation cannot
--      be enforced from here; it is forward-carry item 1.
--
-- =============================================================================
-- THE E_INVITE_ACTIVE_EXISTS DETAIL CONTRACT (client coordination)
--
-- A refusal that tells the caller to do something it cannot discover how to do
-- is a dead end, and this one was: "revoke the live invitation first" is
-- unactionable when `invitations` is deny-all, so the client cannot look the id
-- up, and `invitation_revoke` takes an id. `invitation_issue` therefore attaches
-- the blocking invitation's id to the exception's DETAIL, in a FIXED,
-- MACHINE-PARSEABLE form that the IPC layer may depend on:
--
--     DETAIL: invitation_id=<uuid>; expires_at=<timestamptz>
--
-- Both RAISE sites use it — the sequential GATE 7 pre-check and the
-- `unique_violation` handler that catches the concurrent case — so the client
-- never has to branch on which one it hit. A conforming main process extracts
-- the id with a fixed pattern and surfaces it as a typed envelope field
-- (`blockingInvitationId`) beside the E_INVITE_ACTIVE_EXISTS code, turning a
-- dead end into a one-click "revoke and re-invite".
--
-- THE ID IS NOT A SECRET AND ITS EXPOSURE IS BOUNDED. An invitation id redeems
-- nothing — only the token does, and the token is not in the database at all.
-- Reaching this DETAIL at all requires already being an owner or admin of the
-- org. NEVER widen this DETAIL to carry the token, the email or the hash: the
-- first would be a redeemable secret in an error string, and error strings are
-- the most-logged text in any system.
--
-- =============================================================================
-- DEADLOCK ORDER (verbatim from the contract, doc lines 533-534)
--
--   "All lifecycle operations lock licenses first, then invitations/members/
--    devices. This common order prevents issue-vs-accept deadlocks."
--
-- Written out in full for this file, and OBEYED BY EVERY RPC BELOW:
--
--       public.licenses  ->  public.invitations  ->  public.org_members
--                        ->  public.devices      ->  public.license_seats
--
-- `public.licenses` is one row per org (PK org_id) and always exists for a
-- bootstrapped org, so it is a natural per-org mutex that no two orgs contend
-- on — the same shape 0005 uses for revision allocation and 0006 uses for
-- enrolment.
--
-- ONE DELIBERATE EXEMPTION: `device_touch` takes NO licenses lock. It updates
-- exactly one `devices` row and never touches a second relation, so it cannot
-- be one end of a lock cycle, and making the app's most frequent call take a
-- per-org exclusive lock would serialize every heartbeat in the org behind
-- every invitation. Stated here rather than discovered in a lock trace.
--
-- =============================================================================
-- TYPED REFUSALS. Every refusal RAISEs with a STABLE TOKEN in its message, the
-- way 0005 spells `not_evidence_writer`, 0006 spells `E_DEVICE_INSTALL_TAKEN`
-- and 0007 spells `E_WRITER_NOT_OWNER`. Authorization refusals carry
-- ERRCODE `insufficient_privilege` (42501); argument-shape and state refusals
-- carry the plpgsql default P0001.
--
-- NOT ONE TOKEN USES ERRCODE `unique_violation` (23505). This is a house rule
-- with a specific reason recorded in 0007: 0006's `device_enroll` wraps its
-- INSERT in `EXCEPTION WHEN unique_violation` and converts anything it catches
-- into E_DEVICE_INSTALL_TAKEN, whose sanctioned client response is to mint a
-- fresh install id. Any refusal spelled 23505 anywhere in this stream risks
-- being swallowed and relabelled by that handler. Where this file must convert
-- a real index violation (invitation_issue's INSERT racing
-- `invitations_active_uniq`) it CATCHES the 23505 and re-raises a P0001 token —
-- it never emits one.
--
--   E_IDENTITY_NO_SESSION           42501  auth.uid() is NULL
--   E_IDENTITY_EMAIL_UNCONFIRMED    42501  the session's Auth email is not
--                                          confirmed, so it is not an identity
--                                          an invitation may bind to (D-i)
--   E_INVITE_FORBIDDEN              42501  caller is not owner/admin of the org
--   E_INVITE_ROLE_FORBIDDEN         42501  owner may not be invited; only an
--                                          owner may invite an admin
--   E_INVITE_EXISTING_MEMBER_REQUIRES_OWNER
--                                   42501  the invited address already belongs
--                                          to a member of this org, so
--                                          redeeming would CHANGE THEIR ROLE;
--                                          owner-only (D-o, director ruling)
--   E_INVITE_INVALID                P0001  blank email, NULL role, TTL out of
--                                          bounds  (shape)
--   E_INVITE_INVALID                42501  token matches nothing, or matches an
--                                          invitation issued to another email
--                                          (deliberately the SAME token for both
--                                          — see the oracle note on accept)
--   E_INVITE_ACTIVE_EXISTS          P0001  a live, unexpired, unrevoked
--                                          invitation already exists for this
--                                          (org, email)  (D-d)
--   E_INVITE_CONFLICT               P0001  an invitations unique index was
--                                          violated for a reason that is NOT an
--                                          active duplicate  (D-d)
--   E_INVITE_REVOKED                42501  invitation was revoked
--   E_INVITE_USED                   42501  invitation was already accepted
--   E_INVITE_EXPIRED                 —     RETURNED, not raised: the return
--                                          preserves the revoked_at stamp that a
--                                          RAISE would roll back (contract
--                                          behaviour, doc lines 541-544)
--   E_INVITE_OWNER_IMMUTABLE        42501  acceptance would rewrite an existing
--                                          OWNER membership row  (D-h)
--   E_SEAT_UNAVAILABLE              42501  no free seat against seats_total
--   E_ORG_UNPROVISIONED             P0001  the org has no `licenses` row
--   E_ADMIT_VERIFY_FAILED           P0001  SYNC-21: the roster<->identity
--                                          mapping did not read back correctly
--                                          after being written
--   E_WRITER_FORBIDDEN              42501  a NON-OWNER called device_set_writer
--   E_DEVICE_NOT_ACTIVE             42501  target device absent or revoked
--   E_DEVICE_NOT_FOUND              42501  target device absent, or a NULL
--                                          device id was passed (SYNC-19)
--   E_DEVICE_REVOKE_FORBIDDEN       42501  caller may not revoke this device
--   E_MEMBER_REVOKE_FORBIDDEN       42501  caller may not revoke this member
--   E_REVOKE_WRITER_REQUIRES_OWNER  42501  the revocation would CLEAR an
--                                          evidence-writer designation, which
--                                          0007's guard makes owner-only  (D-f)
--   E_DEVICE_NOT_ENTITLED           42501  device_touch by a non-entitled caller
--   E_OWNER_PLURALITY_OBSERVED       —     APPLY-TIME WARNING only (D-m)
--   E_STALE_WRITER_DESIGNATION       —     APPLY-TIME WARNING only (D-l)
--
-- (0006's own tokens — E_DEVICE_INSTALL_TAKEN, E_DEVICE_SLOT_UNAVAILABLE,
-- E_DEVICE_LABEL_REQUIRED — are preserved unchanged by the `device_enroll`
-- replacement in section 11.)
--
-- =============================================================================

-- ===========================================================================
-- 0. PRECONDITIONS (fail-closed)
--
-- 0008 is meaningless without 0001's tables, 0002's `invitations`, 0003's authz
-- helpers, 0006's RPCs and — critically — 0007's writer guard, which every
-- write in this file has to be compatible with rather than merely aware of.
-- Every message here begins with the exact string '0008 precondition failed'.
-- ===========================================================================
DO $$
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      '0008 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  -- --- 0001 + 0002 relations -------------------------------------------------
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'public.orgs',
      'public.licenses',
      'public.license_seats',
      'public.org_members',
      'public.devices',
      'public.activity_log',
      'public.invitations'
    ]) AS needed
    WHERE to_regclass(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      '0008 precondition failed: % is absent (apply 0001 and 0002 first)', missing;
  END LOOP;

  -- --- 0003 authorization helpers -------------------------------------------
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'sync_authz.is_entitled(uuid)',
      'sync_authz.member_role(uuid)',
      'sync_authz.seat_available(uuid)',
      'sync_authz.device_slot_available(uuid, uuid)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      '0008 precondition failed: % is absent (apply 0003 first)', missing;
  END LOOP;

  -- --- 0006's RPCs. `device_enroll` is REPLACED by section 11, so its exact
  -- six-argument signature must be the one that is present: replacing a
  -- different signature would leave TWO overloads live, one of them the old
  -- guard-tripping body, and PostgREST would resolve between them by argument
  -- names in a way no reviewer can predict.
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'public.org_bootstrap(text, text)',
      'public.device_enroll(uuid, uuid, text, text, text, text)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      '0008 precondition failed: % is absent (apply 0006 first)', missing;
  END LOOP;

  -- --- 0007. All three objects, not just the function: this file's entire
  -- authorization story for the writer designation is "0007's guard already
  -- enforces it", and that story is false if the trigger is missing or disabled.
  IF to_regprocedure('public.sync_identity_status(uuid, uuid)') IS NULL
     OR to_regprocedure('sync_authz.is_org_owner(uuid)') IS NULL
     OR to_regprocedure('sync_authz.devices_writer_designation_guard()') IS NULL THEN
    RAISE EXCEPTION
      '0008 precondition failed: a 0007 function is absent (apply 0007 first) — sync_identity_status, sync_authz.is_org_owner and sync_authz.devices_writer_designation_guard are all required';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.devices'::regclass
      AND t.tgname = 'devices_writer_designation_guard'
      AND t.tgfoid = to_regprocedure('sync_authz.devices_writer_designation_guard()')
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION
      '0008 precondition failed: the 0007 SD-60 guard trigger on public.devices is absent or DISABLED; every writer-designation rule in this file delegates to it and would silently enforce nothing';
  END IF;

  IF to_regclass('public.devices_one_live_writer_per_org') IS NULL THEN
    RAISE EXCEPTION
      '0008 precondition failed: the 0007 SD-44 index public.devices_one_live_writer_per_org is absent; device_set_writer''s clear-then-set handoff assumes it is the authority on single-writer';
  END IF;

  -- --- pgcrypto, in the schema Supabase installs it into. This is the
  -- contract's own precondition (doc lines 474-481), carried across.
  IF to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL
     OR to_regprocedure('extensions.digest(bytea, text)') IS NULL THEN
    RAISE EXCEPTION
      '0008 precondition failed: pgcrypto functions are absent (extensions.gen_random_bytes(integer) and extensions.digest(bytea,text) are both required to mint and hash an invitation token)';
  END IF;

  -- --- the Auth columns acceptance binds to. `email_confirmed_at` is named
  -- explicitly rather than assumed because deviation D-i turns it into an
  -- authorization input: if the column is absent the refusal must be a
  -- migration abort, never a silently-skipped check.
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY['email', 'email_confirmed_at']) AS needed
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = 'auth.users'::regclass
        AND a.attname = needed
        AND a.attnum > 0
        AND NOT a.attisdropped
    )
  LOOP
    RAISE EXCEPTION
      '0008 precondition failed: auth.users has no % column, so acceptance cannot bind to a CONFIRMED Auth email', missing;
  END LOOP;

  -- --- the `invitations` shape this file writes. 0002 owns it; 0008 states it.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.invitations'::regclass
      AND a.attname = 'token_hash' AND a.attnum > 0 AND NOT a.attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'public.invitations'::regclass
      AND i.indisunique
      AND c.relname = 'invitations_active_uniq'
  ) THEN
    RAISE EXCEPTION
      '0008 precondition failed: public.invitations must carry token_hash and the partial unique index invitations_active_uniq that 0002 creates';
  END IF;

  -- --- the column the whole SD-60 story governs (same statement 0006 and 0007
  -- make, for the same reason: 0008 must not silently inherit a changed column).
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
      '0008 precondition failed: public.devices.evidence_writer_at must be the nullable timestamptz with no default that 0003 LAYER D asserts';
  END IF;

  -- --- the role vocabulary every guard in this file is written against.
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY['owner', 'admin']) AS needed
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_enum e
      JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typname = 'org_role' AND e.enumlabel = needed
    )
  LOOP
    RAISE EXCEPTION
      '0008 precondition failed: public.org_role has no ''%'' label, so this file''s role guards would match nobody', missing;
  END LOOP;
END
$$;

-- ===========================================================================
-- 1. EVERY DEVIATION FROM THE §6.5 BASE, IN ONE PLACE
--
-- The base is the SQL in docs/alpha/1.0.2-SYNC-DIAGNOSIS.md §6.5 (doc lines
-- 468-745). "Do not retype or weaken it" is binding, so the list below is
-- exhaustive by construction: if a change to that SQL is not named here, it is
-- a defect, not a decision. Nothing in it weakens the base. Most items are
-- forced by 0007's SD-60 guard, which did not exist when §6.5 was written.
--
-- D-a. NO EXPLICIT `BEGIN;` / `COMMIT;` (forced). Identical to 0007's D-a:
--      0001-0007 carry none, because per README rule 2 this stream is applied
--      EXCLUSIVELY through the Supabase MCP `apply_migration` tool, which
--      already runs the file inside one transaction. An explicit `BEGIN` warns,
--      and an explicit `COMMIT` would end the wrapper's transaction early,
--      leaving every assertion below outside the unit of work it exists to
--      abort. The base wraps its snippet; this file does not.
--
-- D-b. `device_set_writer` IS OWNER-ONLY, NOT owner-or-admin (SD-60, ratified
--      2026-08-09). The base checks `member_role IN ('owner','admin')`. Against
--      0007 that check is not merely too wide, it is INCOHERENT: the RPC's very
--      first write is `evidence_writer_at = NULL` on the outgoing writer, which
--      is a designation change, which 0007's row guard refuses for anyone who
--      is not the owner. An admin would therefore pass this function's own gate
--      and then be refused mid-body by a DIFFERENT function with a DIFFERENT
--      token (E_WRITER_NOT_OWNER, 42501) after the licenses row was already
--      locked. The gate is narrowed to `sync_authz.is_org_owner` — which is the
--      SAME single predicate the guard calls, not a second copy of the owner
--      rule. That distinction is what 0007 forward-carry item 1 asks for when
--      it says the RPC must add "NO owner check of its own": what it forbids is
--      a DIVERGENT restatement, and calling the one reviewed predicate cannot
--      diverge from itself. The gain is a legible refusal at the door.
--
-- D-c. `invitation_revoke` LOCKS `licenses` FIRST (forced by the file's own
--      stated deadlock order). The base locks `invitations` directly and never
--      touches `licenses` — which contradicts the base's OWN verbatim comment
--      ("All lifecycle operations lock licenses first"). Left as written, an
--      issue and a revoke racing on the same org can take the two rows in
--      opposite orders. Fixed by resolving org_id with an unlocked read, then
--      taking the licenses lock, then re-reading the invitation FOR UPDATE.
--
-- D-d. `invitation_issue` REFUSES A LIVE DUPLICATE WITH A TYPED TOKEN instead
--      of emitting a raw 23505. The base revokes only invitations that have
--      ALREADY EXPIRED, then inserts. 0002's `invitations_active_uniq` is
--      partial on (org_id, email) WHERE accepted_at IS NULL AND revoked_at IS
--      NULL and — as 0002's own comment records under FINDING S2-P2-F1 —
--      expiry is NOT in that predicate. So a second invitation to the same
--      address while the first is still live hits the index and surfaces as an
--      opaque unique violation, which is precisely what this stream promises
--      never to do. Added: a locking pre-check raising E_INVITE_ACTIVE_EXISTS
--      that names the existing invitation id and its expiry, plus an
--      `EXCEPTION WHEN unique_violation` handler for the concurrent case that
--      re-examines the table and answers E_INVITE_ACTIVE_EXISTS or
--      E_INVITE_CONFLICT. NOTE the deliberate asymmetry with the base's expiry
--      sweep, which is KEPT verbatim: an expired-but-unrevoked row is still
--      stamped revoked, because that is the resolution 0002 explicitly assigns
--      to the invite RPC. The refusal is a refusal to SILENTLY REPLACE a live
--      token the invitee may already hold; the caller's remedy is
--      `invitation_revoke` then re-issue, which leaves an audit trail of both.
--
-- D-e. `invitation_accept` SKIPS THE SEAT CEILING WHEN THE CALLER ALREADY HOLDS
--      A LIVE SEAT. The base checks `seat_available` unconditionally. Accepting
--      an invitation as a member who is already seated consumes NO seat (the
--      INSERT is guarded by `WHERE NOT EXISTS`), so at a full org the base
--      refuses a re-invitation that would have cost nothing. The ceiling is not
--      relaxed: it is evaluated only on the path that actually takes a seat.
--
-- D-f. `device_revoke` AND `member_revoke` REFUSE A NON-OWNER WHEN THE
--      REVOCATION WOULD CLEAR A WRITER DESIGNATION (forced by 0007, director
--      ruling (b)). The ruling requires these RPCs to clear `evidence_writer_at`
--      on revoked devices — and clearing it IS a designation change, which
--      0007's guard makes owner-only for every write path including a DEFINER
--      body. Consequence, stated rather than discovered: an ADMIN may revoke a
--      device or a member that holds NO designation (the common case: teammates
--      enrol writer-less), and is refused with the typed
--      E_REVOKE_WRITER_REQUIRES_OWNER when the target carries one. The check is
--      made BEFORE any write so the caller learns the actual rule instead of
--      meeting E_WRITER_NOT_OWNER from another function three statements later.
--      The same forcing applies to writer ELECTION: a non-owner caller cannot
--      elect a replacement either, so on that path the RPCs leave the org
--      writer-less and SAY SO in the return body and the audit row
--      (`writer_election_skipped`), rather than aborting a revocation that is
--      otherwise entirely legitimate.
--
-- D-g. `public.device_enroll` IS REPLACED so a NON-OWNER enrols WRITER-LESS
--      (director ruling (a); 0007 forward-carry item 2, second option). THE
--      TRACE, because the ruling asks for the behaviour to be stated honestly:
--        * Teammate enrols into an org that ALREADY has a live writer (the
--          healthy case): 0006's default-writer rule sees the existing writer,
--          sets `v_writer_at := NULL`, and INSERTs with no designation. 0007's
--          guard computes `v_designation_changed = false` and
--          `v_becomes_live_writer = false`, takes its pass-through branch, and
--          the enrolment SUCCEEDS, writer-less. No change needed.
--        * Teammate enrols into an org with NO live writer (every device
--          revoked, or the owner never enrolled one): 0006 sets
--          `v_writer_at := now()`. The guard computes
--          `v_becomes_live_writer = true`, `v_was_live_writer = false`, calls
--          `sync_authz.is_org_owner` and REFUSES with E_WRITER_NOT_OWNER
--          (42501). 42501 is not `unique_violation`, so 0006's own handler does
--          not catch it and the enrolment FAILS ENTIRELY — the teammate cannot
--          get a device row at all, not even a pull-only one.
--      The ruling's intent is that this second case must SUCCEED WRITER-LESS,
--      so section 11 replaces `device_enroll` with 0006's body carried across
--      VERBATIM except for the three-line default-writer branch, which becomes:
--      take the designation only when the org has no live writer AND the caller
--      is the org owner. Both traces now pass the guard. Nothing else in the
--      function changes — same signature, same gates, same tokens, same
--      activity_log row, same 23505 handler — and assertion A7 pins the
--      signature and shape so a future edit cannot quietly widen it.
--
-- D-h. `invitation_accept` REFUSES TO REWRITE AN OWNER MEMBERSHIP. The base's
--      upsert is `ON CONFLICT (org_id,user_id) DO UPDATE SET role = EXCLUDED.role`.
--      Owner is a role the base already forbids at ISSUE time, but nothing
--      forbids inviting the address that HAPPENS to belong to the current owner
--      at, say, role `viewer` — and on acceptance that upsert would DEMOTE the
--      owner of the org. An admin can issue such an invitation. Added: if the
--      existing membership row carries role `owner`, acceptance raises
--      E_INVITE_OWNER_IMMUTABLE (42501) and writes nothing. Ownership changes
--      belong to a reviewed transfer path, not to a side effect of redeeming a
--      token.
--
-- D-i. ACCEPTANCE REQUIRES A **CONFIRMED** AUTH EMAIL. The contract's own
--      closing paragraph says acceptance "binds to the confirmed Auth email";
--      the base's SQL reads `auth.users.email` and never checks
--      `email_confirmed_at`. Public signup is enabled on this project, so
--      without the check anyone may sign up claiming an invited address and
--      redeem an invitation intended for its real holder — the entire security
--      value of binding to the email is in the word "confirmed". Added, as
--      E_IDENTITY_EMAIL_UNCONFIRMED (42501). The precondition block above
--      refuses the migration if the column is absent, so the check can never
--      degrade into a silent no-op.
--
-- D-j. `member_revoke` CARRIES AN IDEMPOTENCY KEY (SYNC-18, explicit
--      requirement). The base is replay-tolerant by accident — `coalesce` on
--      the stamps, `EXISTS` before the election — but replaying it writes a
--      SECOND audit row for one revocation and can re-run the election against
--      a state the first call created. Added: a deterministic key
--      `member.revoke:<org_id>:<user_id>:<joined_at>` recorded in the audit
--      row's `detail`, and a replay short-circuit that returns the FIRST call's
--      recorded outcome VERBATIM (the two counters are re-read with `->`, not
--      `->>`, so numbers stay numbers) and writes nothing. A supporting partial
--      index on the key makes the lookup a probe rather than a scan.
--
--      THE MECHANISM, STATED EXACTLY, BECAUSE AN EARLIER DRAFT OF THIS ENTRY
--      DESCRIBED ONE THAT DOES NOT EXIST. There is NO advisory lock anywhere in
--      this file. Concurrency for the replay check is provided by the `licenses`
--      row lock the function already takes as the file-wide deadlock-order
--      anchor: it serializes every lifecycle operation within the org, so two
--      simultaneous revocations of the same member cannot both read "no prior
--      record". §9 argues the point at length — a second locking mechanism
--      guarding the same window is a second thing to keep correct.
--
--      THE KEY IS SCOPED TO ONE ADMISSION, NOT TO ONE PERSON. `joined_at` is
--      part of the key because an (org, user) key never expires, and a
--      never-expiring key is a never-expiring refusal: revoke a member,
--      re-invite them, let them re-accept, and a second revocation would match
--      the first revocation's audit row and answer `replayed:true` while the
--      member kept an active membership, a live seat and live devices. The
--      lookup therefore runs AFTER the target row is read and locked, which is
--      forced — the key cannot be computed before `joined_at` is known.
--
-- D-k. WRITER ELECTION PREFERS AN **OWNER** DEVICE AND NEVER A TEAMMATE'S
--      (SD-60, and the director's election ruling). The base elects the oldest
--      non-revoked device in the org, which in a teammate-bearing org is very
--      likely a teammate's laptop — silently making a teammate device the
--      org's evidence writer, which is the exact designation SD-60 reserves to
--      the owner. Election is therefore restricted to devices whose user is an
--      ACTIVE, non-revoked, OWNER-role member. If no such device exists the org
--      is left WRITER-LESS and the return body says so; inventing a writer the
--      ruling forbids would be the dishonest alternative.
--
-- D-l. STALE DESIGNATIONS ON ALREADY-REVOKED ROWS ARE **WARNED ABOUT**, NOT
--      BACKFILLED (§2 below). 0007 forward-carry item 3 records that a revoked
--      device keeps `evidence_writer_at`, so re-enrolling it un-revokes it back
--      into live-writer state. This file closes the SOURCE (D-f clears the flag
--      at revocation) but does NOT rewrite pre-existing rows, because such an
--      UPDATE is itself a designation change and `auth.uid()` is NULL during a
--      migration — the only way to run it would be to DISABLE 0007's security
--      trigger mid-migration, which is not a trade this file will make for a
--      condition that has an in-band remedy. THE REMEDY, stated so it is not
--      re-derived later: the OWNER calls `device_revoke` on the affected
--      device. Revoking an already-revoked device is a no-op on `revoked_at`
--      and still clears `evidence_writer_at`, and the owner passes the guard.
--      §2 names the offending rows at apply time and forward-carry item 3
--      keeps it open.
--
-- D-m. OWNER PLURALITY IS OBSERVED, NOT CONSTRAINED (0007 forward-carry item
--      10). The §6.5 contract does not include the partial unique index on
--      (org_id) WHERE role='owner', so per the standing instruction this file
--      adds an ASSERTION-LEVEL CHECK ONLY — and makes it a WARNING rather than
--      an abort, for 0007's own reason: a constraint or an abort added here
--      could fail an apply over a tenant data condition no finding has
--      examined. Multi-owner is not a defect for this file's logic (an election
--      that picks "an owner device" is still correct with two owners); it is a
--      data-shape ruling the owner has not made.
--
-- D-n. `device_touch` WRITES NO `activity_log` ROW, and SPLITS the base's
--      merged refusal. The cross-cutting rule says every mutation logs in the
--      same transaction; `device_touch` mutates only `last_seen_at`, which IS
--      the record of the event. A row per heartbeat would make `activity_log`
--      unbounded and bury the invitation and revocation entries that the audit
--      trail exists for. Recorded as a deliberate exemption rather than an
--      oversight. Separately, the base merges "no session" and "not entitled"
--      into one E_DEVICE_NOT_ENTITLED; they are split so a client can tell
--      re-authenticate from you-were-removed, which is the whole point of
--      SD-50. And per SYNC-17 the return body is widened from an
--      acknowledgement to the device's current standing.
--
-- D-o. RE-INVITING AN EXISTING MEMBER IS OWNER-ONLY (DIRECTOR RULING
--      2026-08-09). The base treats every invitation the same and gates them
--      all on owner-or-admin. But `invitation_accept`'s upsert carries
--      `ON CONFLICT ... DO UPDATE SET role = EXCLUDED.role`, so an invitation
--      redeemed by an EXISTING member rewrites that member's role — which makes
--      re-invitation a real role-change mechanism, and under the base's guard a
--      role-change mechanism one admin can aim at another (issue a `viewer`
--      invitation to a fellow admin's address; they are demoted the moment they
--      redeem it). D-h already froze the OWNER row; this closes the same door
--      for every other existing member. NEW-member invitations are unchanged
--      and stay owner-or-admin — admitting somebody who is not in the org
--      changes nobody's standing. Consequence, recorded rather than left to be
--      discovered: role change now has exactly ONE sanctioned path
--      (re-invite + redeem) and exactly ONE authorized actor (the owner). The
--      seat ceiling is skipped for an invitee who already holds a live seat,
--      for the same reason D-e skips it at acceptance.
--
-- D-p. `device_set_writer`'s CLEAR IS WIDER, AND ITS SET IS CONDITIONAL. The
--      base clears `evidence_writer_at` on every row matching
--      (org_id, revoked_at IS NULL, evidence_writer_at IS NOT NULL) — which
--      includes the target itself — and then unconditionally stamps the target.
--      This file clears (org_id, id <> target, evidence_writer_at IS NOT NULL),
--      i.e. it EXCLUDES the target and INCLUDES revoked rows, and stamps the
--      target only when it does not already hold the designation. Two effects,
--      both intended: an owner designating a writer also sweeps the stale flags
--      on revoked rows that 0007 forward-carry item 3 describes (see D-l), and
--      a repeat call neither churns the timestamp nor performs a
--      clear-then-re-set on the row it is keeping. The prose at §7 explains it;
--      this register entry is what makes it a decision rather than a drift.
--
-- D-q. `invitation_revoke` RETURNS jsonb, NOT void. The base returns void, so a
--      caller cannot tell "revoked it" from "it was already accepted and was
--      therefore left alone" — two outcomes this file deliberately keeps
--      distinct (an accepted invitation is never back-stamped). The return
--      carries `revoked` and `was_accepted` so the client can say which
--      happened instead of guessing.
--
-- D-r. RETURN BODIES AND AUDIT `detail` ARE WIDER THAN THE BASE'S, and
--      `E_ORG_UNPROVISIONED` is raised in more places. Named here in one place
--      because each is individually small and collectively they are the file's
--      whole observable surface:
--        * `invitation_issue` adds `org_id` and `reinvite` to the return, and
--          `reinvite` / `existing_role` to the audit detail (D-o's evidence).
--        * `invitation_accept` adds `ok`, `user_id`, `seat_id` and
--          `admit_verified` to the return, and `seat_id` / `seat_reused` /
--          `admit_verified` to the detail. `admit_verified` is SYNC-21's
--          externally checkable claim and is emitted only after the read-back.
--        * `device_set_writer` adds `install_id`, `evidence_writer` and
--          `cleared_designations`; `device_revoke` adds `was_evidence_writer`,
--          `designation_cleared` and `writer_election_skipped`; `member_revoke`
--          adds `replayed`, `idempotency_key`, `devices_revoked`,
--          `seats_released`, `prior_role` and `writer_election_skipped`;
--          `device_touch` adds the SYNC-17 standing fields.
--        * every RPC that locks `licenses` raises `E_ORG_UNPROVISIONED` when
--          the row is absent. The base raises it only inside
--          `invitation_accept`, `device_set_writer`, `device_revoke` and
--          `member_revoke`; `invitation_issue` and `invitation_revoke` simply
--          proceeded. Split out so an unprovisioned org is never mistaken for
--          an authorization failure.
--
-- D-s. THE TWO SILENT MUTATIONS ARE AUDITED (DIRECTOR RULING: the
--      same-transaction `activity_log` rule admits no exemption beyond the one
--      registered in D-n). The base mutates `invitations` in two places without
--      writing a row: `invitation_issue`'s expiry sweep, and
--      `invitation_accept`'s expired branch, which stamps `revoked_at` and then
--      RETURNS. Both now write an `invitation.expire` row in the same
--      transaction, carrying a reason, the sweeping/detecting function, and —
--      in the accept case — the role and the expiry. Neither carries a token or
--      an address. Without them an invitation changes from pending to revoked
--      with nothing in the trail to say who caused it or why, and "revoked by
--      an admin" and "expired" become indistinguishable to the one person
--      entitled to tell them apart.
--
-- ===========================================================================

-- ===========================================================================
-- 2. APPLY-TIME OBSERVATIONS (warnings only — they abort nothing)
--
-- Two conditions this file must not silently pass over and must not abort on.
-- Both are read-only. Both have a probe in the companion file that is scoped
-- the same way, so "warned" cannot decay into "skipped" — the mistake 0007's
-- SD-37-recon finding records against 0003 A.2.
-- ===========================================================================
DO $$
DECLARE
  v_stale  text;
  v_plural text;
BEGIN
  -- D-l. Revoked devices that still carry a designation. These are the rows
  -- 0007 forward-carry item 3 describes, and this file cannot rewrite them.
  SELECT pg_catalog.string_agg(
           d.org_id::text || '/' || d.id::text, ', ' ORDER BY d.org_id::text, d.id::text)
    INTO v_stale
  FROM public.devices d
  WHERE d.revoked_at IS NOT NULL
    AND d.evidence_writer_at IS NOT NULL;

  IF v_stale IS NOT NULL THEN
    RAISE WARNING
      '0008 observation: revoked devices still carry an evidence-writer designation'
      USING
        DETAIL = 'E_STALE_WRITER_DESIGNATION — org_id/device_id: ' || v_stale,
        HINT   = 'These rows predate 0008. Re-enrolling one of them un-revokes it back into live-writer state (0007 forward-carry item 3). 0008 closes the source (device_revoke and member_revoke now clear the flag) but cannot rewrite existing rows: an UPDATE here is itself a designation change and auth.uid() is NULL during a migration, so 0007''s guard refuses it. REMEDY: the OWNER calls public.device_revoke(org_id, device_id) on each row above from an authenticated session — it is a no-op on revoked_at and still clears evidence_writer_at. Probe R1 re-checks this after the apply.';
  END IF;

  -- D-m. Owner plurality (0007 forward-carry item 10). Observed, never enforced.
  SELECT pg_catalog.string_agg(x.org_id::text || ' (' || x.owners::text || ')', ', ' ORDER BY x.org_id::text)
    INTO v_plural
  FROM (
    SELECT m.org_id, count(*) AS owners
    FROM public.org_members m
    WHERE m.role = 'owner' AND m.status = 'active' AND m.revoked_at IS NULL
    GROUP BY m.org_id
    HAVING count(*) > 1
  ) x;

  IF v_plural IS NOT NULL THEN
    RAISE WARNING
      '0008 observation: an org has more than one ACTIVE owner-role member'
      USING
        DETAIL = 'E_OWNER_PLURALITY_OBSERVED — org_id (active owner count): ' || v_plural,
        HINT   = 'sync_authz.is_org_owner is plural-capable by construction, so SD-60''s "only the owner account" reads as "any owner-role member" in these orgs. 0008 deliberately adds NO constraint (deviation D-m): making single-ownership structural is a co-ownership ruling the owner has not made, and an index added here could abort the apply over a tenant condition no finding has examined. Surface at the owner gate with probe I1.';
  END IF;
END
$$;

-- ===========================================================================
-- 3. THE IDEMPOTENCY-KEY INDEX (SYNC-18, deviation D-j)
--
-- `member_revoke` short-circuits a replay by looking for its own prior audit
-- row. Without an index that lookup is a filtered scan of the org's whole
-- activity history on every revocation — cheap today, quadratic later. The
-- index is partial so it costs nothing for the rows that carry no key (which is
-- every row 0006 and 0007 ever wrote).
--
-- `(detail ->> 'idempotency_key')` is used rather than the jsonb existence
-- operator in the predicate deliberately: the `->>` form is IMMUTABLE, reads
-- identically in `\d`, and avoids putting a bare `?` into a migration file that
-- is transported through client tooling which may treat it as a placeholder.
-- ===========================================================================
CREATE INDEX IF NOT EXISTS activity_log_idempotency_key_idx
  ON public.activity_log ((detail ->> 'idempotency_key'))
  WHERE (detail ->> 'idempotency_key') IS NOT NULL;

COMMENT ON INDEX public.activity_log_idempotency_key_idx IS
  'SYNC-18: supports the replay short-circuit in public.member_revoke, which treats its own prior activity_log row as the durable record that the revocation already happened. Partial, so it indexes only rows written by an RPC that sets a key.';

-- ===========================================================================
-- 4. public.invitation_issue — SD-40
--
-- Mints an expiring, single-use invitation. THE TOKEN IS RETURNED ONCE AND
-- NEVER STORED (see TOKEN LAW in the header): only its sha256 hash reaches
-- `invitations.token_hash`.
--
-- GUARD ORDER is 0006's `org_bootstrap` guard order: identity, then capability,
-- then argument shape, then the role rule, then the lock, then the state
-- refusals. Every gate is a RAISE, so a refused call writes nothing at all.
--
-- THE ROLE RULE, from the contract: `owner` may NEVER be invited (ownership is
-- not something a token confers), and only an OWNER may invite an `admin`. An
-- admin may invite manager / artist / viewer. The rule is evaluated against
-- `sync_authz.member_role`, i.e. against the CURRENT role in `org_members`,
-- never against a token claim.
--
-- THE TTL RULE, from the contract: strictly greater than zero and at most 7
-- days, defaulting to 24 hours. A NULL TTL is a refusal rather than a silent
-- default, because a client that sends `null` meant something and guessing is
-- how an invitation ends up immortal.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.invitation_issue(
  p_org_id uuid,
  p_email  text,
  p_role   public.org_role DEFAULT 'viewer',
  p_ttl    interval        DEFAULT interval '24 hours'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid         uuid := (SELECT auth.uid());
  v_email       text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  v_actor_role  public.org_role;
  v_member_user uuid;
  v_member_role public.org_role;
  v_token      text;
  v_hash       text;
  v_id         uuid;
  v_expires    timestamptz;
  v_swept      uuid;
  v_live       public.invitations%ROWTYPE;
BEGIN
  -- ---- GATE 1: identity. Derived, never accepted as an argument.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 2: capability, from DB state.
  v_actor_role := sync_authz.member_role(p_org_id);
  IF NOT coalesce(v_actor_role IN ('owner', 'admin'), false) THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_FORBIDDEN — only an owner or an admin of this org may issue invitations'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 3: argument shape. `invitations.email` carries a CHECK that the
  -- stored value is already lower+trimmed, so normalizing here is not a
  -- convenience: an un-normalized address is a constraint violation, and a
  -- differently-cased duplicate would defeat `invitations_active_uniq`.
  IF v_email = ''
     OR p_role IS NULL
     OR p_ttl IS NULL
     OR p_ttl <= interval '0'
     OR p_ttl > interval '7 days' THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_INVALID — p_email must be non-blank, p_role must be non-null, and p_ttl must be greater than 0 and at most 7 days';
  END IF;

  -- ---- GATE 4: the role rule.
  IF p_role = 'owner' THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_ROLE_FORBIDDEN — the owner role may not be conferred by an invitation'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_role = 'admin' AND v_actor_role <> 'owner' THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_ROLE_FORBIDDEN — only the owner of this org may invite an admin'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- DEADLOCK ORDER: licenses first, then invitations. Also the org's
  -- existence proof: no licenses row means the org was never provisioned.
  PERFORM 1 FROM public.licenses l WHERE l.org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_ORG_UNPROVISIONED — org % has no licenses row', p_org_id;
  END IF;

  -- Re-read the capability UNDER the lock (the base does this and it is right):
  -- the caller's own membership can be revoked between GATE 2 and here.
  IF NOT coalesce(sync_authz.member_role(p_org_id) IN ('owner', 'admin'), false) THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_FORBIDDEN — the caller''s owner/admin membership was withdrawn during this call'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 5 (DIRECTOR RULING 2026-08-09, deviation D-o): RE-INVITING AN
  -- EXISTING MEMBER IS OWNER-ONLY.
  --
  -- `invitation_accept`'s upsert carries `ON CONFLICT ... DO UPDATE SET role =
  -- EXCLUDED.role`, which means an invitation redeemed by somebody who is
  -- ALREADY a member REWRITES THEIR ROLE. That makes re-invitation a genuine
  -- role-change mechanism — and, left owner-or-admin, a role-CHANGE mechanism
  -- that one admin can point at another: issue a `viewer` invitation to a
  -- fellow admin's address and demote them the moment they redeem it. D-h
  -- already makes the OWNER row immutable; this gate closes the same door for
  -- every other existing member.
  --
  -- The ruling: NEW-member invitations keep the owner-or-admin guard, because
  -- admitting somebody who is not in the org changes nobody's standing.
  -- RE-invitations — the address already belongs to a member of THIS org, in
  -- any status — require `sync_authz.is_org_owner`. The result is that role
  -- change has exactly one sanctioned path and exactly one authorized actor.
  --
  -- NOT AN ORACLE. The lookup answers only about THIS org, and only for a
  -- caller who is already an owner or admin of it — an actor who can read
  -- `public.org_members` for the org directly under 0003's policies. It reveals
  -- nothing about the wider Auth user table: an address belonging to a
  -- registered user who is NOT a member of this org is indistinguishable from
  -- an address belonging to nobody at all.
  SELECT m.user_id, m.role
    INTO v_member_user, v_member_role
  FROM auth.users u
  JOIN public.org_members m ON m.org_id = p_org_id AND m.user_id = u.id
  WHERE pg_catalog.lower(pg_catalog.btrim(coalesce(u.email, ''))) = v_email
  LIMIT 1;

  IF v_member_user IS NOT NULL
     AND NOT coalesce(sync_authz.is_org_owner(p_org_id), false) THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_EXISTING_MEMBER_REQUIRES_OWNER — this address already belongs to a member of org %, so redeeming a new invitation would CHANGE THEIR ROLE; only the OWNER may re-invite an existing member', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 6: the seat ceiling. Checked at ISSUE as well as at ACCEPT,
  -- because an invitation that can never be redeemed is a worse answer than a
  -- refusal the admin can act on.
  --
  -- Skipped for an invitee who ALREADY holds a live seat in this org, for the
  -- same reason deviation D-e skips it at acceptance: their redemption consumes
  -- no seat, so requiring a free one refuses an operation that costs nothing.
  IF NOT EXISTS (
       SELECT 1 FROM public.license_seats s
       WHERE s.org_id = p_org_id AND s.user_id = v_member_user AND s.released_at IS NULL
     )
     AND NOT coalesce(sync_authz.seat_available(p_org_id), false) THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_SEAT_UNAVAILABLE — no free seat in org % (active license_seats vs licenses.seats_total)', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- THE EXPIRY SWEEP, carried across from the base verbatim in effect.
  -- 0002 assigns this resolution to the invite RPC by name (FINDING S2-P2-F1):
  -- expiry cannot live in the partial-unique predicate because index predicates
  -- must be IMMUTABLE and now() is STABLE, so the stale row is cleared HERE, in
  -- the same transaction that issues the replacement.
  --
  -- AT MOST ONE ROW CAN MATCH. `invitations_active_uniq` is UNIQUE on
  -- (org_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL, and this
  -- predicate is that one plus an expiry test — so the RETURNING can be read
  -- into a scalar rather than an array.
  WITH swept AS (
    UPDATE public.invitations
       SET revoked_at = pg_catalog.now()
     WHERE org_id = p_org_id
       AND email = v_email
       AND accepted_at IS NULL
       AND revoked_at IS NULL
       AND expires_at <= pg_catalog.now()
    RETURNING id
  )
  SELECT s.id INTO v_swept FROM swept s;

  -- THE SWEEP IS A MUTATION, SO IT IS AUDITED (director ruling: the
  -- same-transaction activity_log rule admits no exemption beyond the one
  -- registered in D-n). Without this row an invitation would silently change
  -- from pending to revoked with nothing in the trail to say who caused it or
  -- why — and "revoked" and "expired" are different facts that an admin reading
  -- the history is entitled to tell apart. Secret-free: an id, a role and a
  -- timestamp. NO TOKEN, and no address beyond what the target row already is.
  IF v_swept IS NOT NULL THEN
    INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
    VALUES (
      p_org_id, v_uid, 'invitation.expire', 'invitation', v_swept::text,
      pg_catalog.jsonb_build_object(
        'reason', 'expired',
        'swept_by', 'invitation_issue',
        'source', 'in_app_identity'
      )
    );
  END IF;

  -- ---- GATE 7 (deviation D-d): a LIVE invitation still blocks. The sweep
  -- above only clears EXPIRED rows; an unexpired one is a token somebody may
  -- already be holding, and silently replacing it is not this function's call
  -- to make. FOR UPDATE because the answer must not change under us.
  --
  -- THE DETAIL FIELD IS A CONTRACT, NOT A COURTESY (client-coordination item,
  -- header section "THE E_INVITE_ACTIVE_EXISTS DETAIL CONTRACT"). "Revoke it
  -- first" is a dead-end instruction if the caller has no way to learn WHICH
  -- invitation to revoke — `invitations` is deny-all, so the client cannot look
  -- it up, and `invitation_revoke` takes an id. The blocking id therefore
  -- travels in the exception's DETAIL in a fixed, machine-parseable form. It is
  -- not a secret: an invitation id redeems nothing, and the caller is already
  -- an owner or admin of the org.
  SELECT * INTO v_live
  FROM public.invitations i
  WHERE i.org_id = p_org_id
    AND i.email = v_email
    AND i.accepted_at IS NULL
    AND i.revoked_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION
      'invitation_issue refused: E_INVITE_ACTIVE_EXISTS — a live invitation for this address already exists in this org; revoke it with public.invitation_revoke before issuing another'
      USING DETAIL = 'invitation_id=' || v_live.id::text
                     || '; expires_at=' || v_live.expires_at::text,
            HINT   = 'Call public.invitation_revoke(invitation_id) with the id in DETAIL, then re-issue.';
  END IF;

  -- ---- MINT. 32 bytes from pgcrypto, base64 for transport. The hash is what
  -- is stored; `v_token` leaves this function exactly once, in the RETURN.
  v_expires := pg_catalog.now() + p_ttl;
  v_token   := pg_catalog.encode(extensions.gen_random_bytes(32), 'base64');
  v_hash    := pg_catalog.encode(
                 extensions.digest(pg_catalog.convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  -- The handler exists for the race GATE 7's row lock cannot cover: two admins
  -- issuing to the same address at the same instant both find no live row (the
  -- lock locks nothing when there is no row) and both reach this INSERT. The
  -- loser must get the SAME typed answer as the sequential caller — never a raw
  -- 23505, and never a 23505 re-raised, because 0006's device_enroll handler
  -- catches that class and relabels it E_DEVICE_INSTALL_TAKEN.
  --
  -- Two different unique indexes can fire here (`invitations_active_uniq` and
  -- the `token_hash` UNIQUE), so the handler RE-EXAMINES the table rather than
  -- assuming which one it was. A token_hash collision on 256 bits of pgcrypto
  -- randomness is not a real event; answering it honestly costs one query.
  BEGIN
    INSERT INTO public.invitations (org_id, email, role, token_hash, invited_by, expires_at)
    VALUES (p_org_id, v_email, p_role, v_hash, v_uid, v_expires)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    -- Same DETAIL contract as GATE 7: the race loser must be able to act on the
    -- answer, and "somebody beat you to it" is useless without the id.
    SELECT * INTO v_live
    FROM public.invitations i
    WHERE i.org_id = p_org_id AND i.email = v_email
      AND i.accepted_at IS NULL AND i.revoked_at IS NULL;

    IF FOUND THEN
      RAISE EXCEPTION
        'invitation_issue refused: E_INVITE_ACTIVE_EXISTS — a concurrent call issued a live invitation for this address before this one committed'
        USING DETAIL = 'invitation_id=' || v_live.id::text
                       || '; expires_at=' || v_live.expires_at::text,
              HINT   = 'Call public.invitation_revoke(invitation_id) with the id in DETAIL, then re-issue.';
    ELSE
      RAISE EXCEPTION
        'invitation_issue refused: E_INVITE_CONFLICT — an invitations unique constraint was violated for a reason other than an active duplicate; do not retry blindly';
    END IF;
  END;

  -- SAME TRANSACTION, and NO TOKEN. See TOKEN LAW item 1.
  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_org_id, v_uid, 'invitation.issue', 'invitation', v_id::text,
    pg_catalog.jsonb_build_object(
      'role', p_role,
      'expires_at', v_expires,
      'reinvite', (v_member_user IS NOT NULL),
      'existing_role', v_member_role,
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_id,
    'org_id', p_org_id,
    'role', p_role,
    'token', v_token,
    'expires_at', v_expires,
    'reinvite', (v_member_user IS NOT NULL)
  );
END
$$;

COMMENT ON FUNCTION public.invitation_issue(uuid, text, public.org_role, interval) IS
  'SD-40: issues an expiring single-use invitation. The token is generated here, RETURNED EXACTLY ONCE and never stored — only sha256(token) reaches invitations.token_hash, and neither the activity_log row nor any server log statement carries it (assertion A6 enforces the second half). Owner/admin only, resolved from org_members at call time; the owner role may never be invited and only an owner may invite an admin. RE-INVITING AN ADDRESS THAT ALREADY BELONGS TO A MEMBER OF THIS ORG IS OWNER-ONLY (director ruling 2026-08-09, deviation D-o): acceptance rewrites the member''s role, so re-invitation IS the sanctioned role-change path and must not be an admin-versus-admin weapon. TTL greater than 0 and at most 7 days, default 24 hours. Locks licenses before invitations, per the file-wide deadlock order. An expired unrevoked invitation for the same address is swept in the same transaction and audited as invitation.expire (0002 FINDING S2-P2-F1); a LIVE one is refused with E_INVITE_ACTIVE_EXISTS, whose DETAIL carries invitation_id=<uuid> so the caller can revoke it.';

-- ===========================================================================
-- 5. public.invitation_accept — SD-41, and the SYNC-21 admit-time verification
--
-- ONE TRANSACTION that verifies token, email, revocation, use and expiry;
-- creates or reactivates the membership; assigns a seat; consumes the invite;
-- VERIFIES the roster<->identity mapping it just wrote; and audits.
--
-- THE IDENTITY IS NEVER AN ARGUMENT. The user id comes from `auth.uid()` and
-- the email comes from `auth.users` — the invitation is redeemed by whoever
-- holds the session, and it only redeems if that session's CONFIRMED address
-- equals the invited address (deviation D-i).
--
-- NOT A TOKEN ORACLE. "No such token", "token belongs to another address" and
-- "token exists but you are not who it was for" all answer with the SAME
-- E_INVITE_INVALID and the same SQLSTATE. Distinguishing them would let anyone
-- with a session probe the token space, and would confirm which addresses have
-- been invited to which orgs.
--
-- THE EXPIRED BRANCH RETURNS RATHER THAN RAISES, and that is deliberate and
-- carried from the base: it stamps `revoked_at` on the dead invitation, and a
-- RAISE would roll that stamp back. The caller gets `ok:false` with the code.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.invitation_accept(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       uuid := (SELECT auth.uid());
  v_email     text;
  v_confirmed timestamptz;
  v_hash      text;
  v_org_id    uuid;
  v_inv       public.invitations%ROWTYPE;
  v_existing  public.org_members%ROWTYPE;
  v_seat_id   uuid;
  v_has_seat  boolean;
BEGIN
  -- ---- GATE 1: identity.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 2: a CONFIRMED Auth address (deviation D-i). Public signup is
  -- enabled on this project, so an unconfirmed address is an unproven claim to
  -- somebody else's mailbox, and binding an invitation to it would make the
  -- email binding decorative.
  SELECT pg_catalog.lower(pg_catalog.btrim(coalesce(u.email, ''))), u.email_confirmed_at
    INTO v_email, v_confirmed
  FROM auth.users u
  WHERE u.id = v_uid;

  IF coalesce(v_email, '') = '' OR v_confirmed IS NULL THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_IDENTITY_EMAIL_UNCONFIRMED — this session''s Auth email is absent or not confirmed, and an invitation binds only to a confirmed address'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 3: resolve the token to an org WITHOUT locking anything, so the
  -- licenses lock can still be taken FIRST. Hashing an absent/blank token
  -- yields a hash that matches nothing, which is the same answer as a wrong
  -- token — deliberately.
  v_hash := pg_catalog.encode(
              extensions.digest(pg_catalog.convert_to(coalesce(p_token, ''), 'UTF8'), 'sha256'), 'hex');

  SELECT i.org_id INTO v_org_id FROM public.invitations i WHERE i.token_hash = v_hash;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_INVITE_INVALID — no usable invitation for this token'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- DEADLOCK ORDER: licenses, then invitations, then org_members, then
  -- license_seats. This is the common order that prevents issue-vs-accept
  -- deadlocks, and it is also what serializes two accepts against the same
  -- org's last free seat.
  PERFORM 1 FROM public.licenses l WHERE l.org_id = v_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_ORG_UNPROVISIONED — org % has no licenses row', v_org_id;
  END IF;

  SELECT * INTO v_inv FROM public.invitations i WHERE i.token_hash = v_hash FOR UPDATE;
  IF NOT FOUND OR v_inv.email IS DISTINCT FROM v_email THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_INVITE_INVALID — no usable invitation for this token'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_INVITE_REVOKED — this invitation was revoked'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_INVITE_USED — this invitation has already been accepted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_inv.expires_at <= pg_catalog.now() THEN
    -- RETURN, not RAISE: the stamp below is the point, and a RAISE discards it.
    UPDATE public.invitations SET revoked_at = pg_catalog.now() WHERE id = v_inv.id;

    -- AND THE STAMP IS A MUTATION, SO IT IS AUDITED (director ruling: no
    -- exemption from the same-transaction activity_log rule beyond D-n). This
    -- branch is the one place in the file that mutates and then RETURNS rather
    -- than raising, which makes it exactly the place an audit row is easiest to
    -- forget and most useful to have: it records that a real person tried to
    -- redeem this invitation and was too late. Secret-free — no token, and no
    -- address beyond the row this already names.
    INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
    VALUES (
      v_inv.org_id, v_uid, 'invitation.expire', 'invitation', v_inv.id::text,
      pg_catalog.jsonb_build_object(
        'reason', 'expired',
        'role', v_inv.role,
        'expired_at', v_inv.expires_at,
        'detected_by', 'invitation_accept',
        'source', 'in_app_identity'
      )
    );

    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'E_INVITE_EXPIRED');
  END IF;

  -- ---- GATE 4 (deviation D-h): acceptance never rewrites an OWNER row.
  SELECT * INTO v_existing
  FROM public.org_members m
  WHERE m.org_id = v_inv.org_id AND m.user_id = v_uid
  FOR UPDATE;

  IF FOUND AND v_existing.role = 'owner' THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_INVITE_OWNER_IMMUTABLE — this account is the OWNER of org %; redeeming an invitation must never change an ownership row', v_inv.org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- GATE 5 (deviation D-e): the seat ceiling, evaluated only on the path
  -- that actually consumes a seat.
  SELECT EXISTS (
    SELECT 1 FROM public.license_seats s
    WHERE s.org_id = v_inv.org_id AND s.user_id = v_uid AND s.released_at IS NULL
  ) INTO v_has_seat;

  IF NOT v_has_seat AND NOT coalesce(sync_authz.seat_available(v_inv.org_id), false) THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_SEAT_UNAVAILABLE — org % has no free seat (active license_seats vs licenses.seats_total)', v_inv.org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- THE ADMISSION. Three writes plus the consume, in FK order.
  INSERT INTO public.org_members (org_id, user_id, role, status, joined_at, revoked_at, invited_by)
  VALUES (v_inv.org_id, v_uid, v_inv.role, 'active', pg_catalog.now(), NULL, v_inv.invited_by)
  ON CONFLICT (org_id, user_id) DO UPDATE
    SET role       = EXCLUDED.role,
        status     = 'active',
        joined_at  = pg_catalog.now(),
        revoked_at = NULL,
        invited_by = EXCLUDED.invited_by;

  -- NEVER OMITTED, and never doubled. `sync_authz.is_entitled` is active
  -- membership AND a held seat, so a membership without a seat is a member who
  -- reads zero rows in their own org with no error to explain it (0006 §2). The
  -- WHERE NOT EXISTS makes re-acceptance take no second seat, and the licenses
  -- lock above is what makes the read-then-write pair indivisible.
  INSERT INTO public.license_seats (org_id, user_id, assigned_by)
  SELECT v_inv.org_id, v_uid, v_inv.invited_by
  WHERE NOT EXISTS (
    SELECT 1 FROM public.license_seats s
    WHERE s.org_id = v_inv.org_id AND s.user_id = v_uid AND s.released_at IS NULL
  )
  RETURNING id INTO v_seat_id;

  UPDATE public.invitations SET accepted_at = pg_catalog.now() WHERE id = v_inv.id;

  -- ---- SYNC-21: THE MAPPING IS VERIFIED, NOT WRITTEN BEST-EFFORT.
  --
  -- This is the carried acceptance criterion, and it is deliberately not a
  -- re-statement of the INSERTs above in different words. The legacy defect was
  -- that the roster<->identity mapping was written through a swallowing helper
  -- and never read back, so a silent failure at admit time surfaced months
  -- later as somebody else's problem. Here the transaction READS THE MAPPING
  -- BACK and aborts the whole acceptance if it is not exactly right.
  --
  -- The third check is the load-bearing one: `sync_authz.is_entitled` is the
  -- SAME predicate every RLS policy in 0003 authorizes with. Verifying through
  -- it means the admit-time proof and the run-time authority cannot disagree —
  -- a hand-written re-check of the two tables could pass while entitlement
  -- still failed for a reason neither query looked at.
  PERFORM 1 FROM public.org_members m
   WHERE m.org_id = v_inv.org_id
     AND m.user_id = v_uid
     AND m.role = v_inv.role
     AND m.status = 'active'
     AND m.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_ADMIT_VERIFY_FAILED — the org_members row for (%, %) did not read back as an active, non-revoked % membership after being written',
      v_inv.org_id, v_uid, v_inv.role;
  END IF;

  PERFORM 1 FROM public.license_seats s
   WHERE s.org_id = v_inv.org_id AND s.user_id = v_uid AND s.released_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_ADMIT_VERIFY_FAILED — no live license_seats row for (%, %) after admission', v_inv.org_id, v_uid;
  END IF;

  IF NOT coalesce(sync_authz.is_entitled(v_inv.org_id), false) THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_ADMIT_VERIFY_FAILED — sync_authz.is_entitled is false for the admitted identity in org %, so the membership and seat just written do not actually confer access', v_inv.org_id;
  END IF;

  PERFORM 1 FROM public.invitations i WHERE i.id = v_inv.id AND i.accepted_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'invitation_accept refused: E_ADMIT_VERIFY_FAILED — invitation % was not consumed by this acceptance', v_inv.id;
  END IF;

  -- SAME TRANSACTION. No token, no email: `activity_log` is readable by org
  -- admins, and the membership row already names the user id.
  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    v_inv.org_id, v_uid, 'invitation.accept', 'membership', v_uid::text,
    pg_catalog.jsonb_build_object(
      'invitation_id', v_inv.id,
      'role', v_inv.role,
      'seat_id', v_seat_id,
      'seat_reused', (v_seat_id IS NULL),
      'admit_verified', true,
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'org_id', v_inv.org_id,
    'user_id', v_uid,
    'role', v_inv.role,
    'status', 'active',
    'seat_id', v_seat_id,
    'admit_verified', true
  );
END
$$;

COMMENT ON FUNCTION public.invitation_accept(text) IS
  'SD-41: the whole of teammate acceptance in ONE transaction — verify token/email/revocation/use/expiry, create or reactivate the membership, assign a seat, consume the invitation, VERIFY the roster<->identity mapping through sync_authz.is_entitled (SYNC-21) and audit. The user id comes from auth.uid() and the address from auth.users; both a missing and a mismatched token answer E_INVITE_INVALID so the RPC is not a token or invitee oracle. Requires a CONFIRMED Auth email. Never rewrites an owner membership row. The expired branch RETURNS ok:false rather than raising, so the revoked_at stamp it writes survives.';

-- ===========================================================================
-- 6. public.invitation_revoke — SD-40's other half
--
-- Deviation D-c: the base locks `invitations` directly, which contradicts the
-- contract's own deadlock order and lets an issue and a revoke on the same org
-- take the two rows in opposite orders. Here the org is resolved with an
-- unlocked read, `licenses` is locked first, and only then is the invitation
-- re-read FOR UPDATE.
--
-- IDEMPOTENT BY CONSTRUCTION: `revoked_at = coalesce(revoked_at, now())` keeps
-- the FIRST revocation's timestamp, and an already-accepted invitation is left
-- alone rather than retroactively revoked — consuming it was the terminal
-- event, and rewriting history to say otherwise would make the audit trail lie.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.invitation_revoke(p_invitation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := (SELECT auth.uid());
  v_org_id  uuid;
  v_inv     public.invitations%ROWTYPE;
  v_revoked boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'invitation_revoke refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_invitation_id IS NULL THEN
    RAISE EXCEPTION
      'invitation_revoke refused: E_INVITE_INVALID — p_invitation_id is required';
  END IF;

  -- Unlocked resolution FIRST, so the licenses lock is still taken before any
  -- invitations lock (deadlock order, deviation D-c).
  SELECT i.org_id INTO v_org_id FROM public.invitations i WHERE i.id = p_invitation_id;

  -- Authorization is checked on the resolved org BEFORE the row is confirmed to
  -- the caller, and both the absent-invitation case and the not-my-org case
  -- answer E_INVITE_FORBIDDEN: a distinguishable "no such invitation" would let
  -- any member enumerate invitation ids across tenants.
  IF v_org_id IS NULL
     OR NOT coalesce(sync_authz.member_role(v_org_id) IN ('owner', 'admin'), false) THEN
    RAISE EXCEPTION
      'invitation_revoke refused: E_INVITE_FORBIDDEN — no invitation this caller may revoke'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1 FROM public.licenses l WHERE l.org_id = v_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'invitation_revoke refused: E_ORG_UNPROVISIONED — org % has no licenses row', v_org_id;
  END IF;

  SELECT * INTO v_inv FROM public.invitations i WHERE i.id = p_invitation_id FOR UPDATE;
  IF NOT FOUND OR v_inv.org_id IS DISTINCT FROM v_org_id THEN
    RAISE EXCEPTION
      'invitation_revoke refused: E_INVITE_FORBIDDEN — no invitation this caller may revoke'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_inv.accepted_at IS NULL THEN
    UPDATE public.invitations
       SET revoked_at = coalesce(revoked_at, pg_catalog.now())
     WHERE id = v_inv.id;
    v_revoked := true;
  END IF;

  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    v_org_id, v_uid, 'invitation.revoke', 'invitation', v_inv.id::text,
    pg_catalog.jsonb_build_object(
      'was_accepted', (v_inv.accepted_at IS NOT NULL),
      'revoked', v_revoked,
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_inv.id,
    'org_id', v_org_id,
    'revoked', v_revoked,
    'was_accepted', (v_inv.accepted_at IS NOT NULL)
  );
END
$$;

COMMENT ON FUNCTION public.invitation_revoke(uuid) IS
  'SD-40: owner/admin revocation of a pending invitation, idempotent (coalesce keeps the first revocation''s timestamp) and audited in the same transaction. Locks licenses before invitations, per the file-wide deadlock order. An already-ACCEPTED invitation is left untouched — consumption was the terminal event and back-stamping it would make the audit trail lie; the caller''s remedy for an admitted member is public.member_revoke. An absent invitation and another tenant''s invitation answer identically, so invitation ids cannot be enumerated.';

-- ===========================================================================
-- 7. public.device_set_writer — SD-60, and 0007 forward-carry item 1
--
-- The app's sanctioned entry point for changing the evidence-writer
-- designation. 0007 named the RULE and left the app with nothing but the raw
-- column UPDATE that 0003 grants; this is the entry point it asked for.
--
-- HOW IT WORKS *THROUGH* 0007's GUARD, WHICH IS THE WHOLE DESIGN.
-- The guard is a BEFORE INSERT OR UPDATE row trigger, so it fires for this
-- SECURITY DEFINER body exactly as it fires for a client UPDATE — RLS is not
-- consulted for a DEFINER body, but a trigger is. It resolves authority from
-- `auth.uid()`, which is read from the request JWT and SURVIVES INTO A DEFINER
-- BODY UNCHANGED. So the caller's own identity is what the guard judges, not
-- the function owner's. An owner calling this RPC passes; anyone else does not.
--
-- THE TWO STATEMENTS ARE ONE HANDOFF. The clear runs first and the set runs
-- second, in one transaction, which is the shape 0007 explicitly sanctions:
-- when the guard evaluates the second statement it sees the first statement's
-- own write, finds no other live writer, and does not raise
-- E_WRITER_ALREADY_DESIGNATED; the SD-44 unique index sees the same consistent
-- state and does not fire either. Reversing the order would break both.
--
-- Deviation D-b: the gate is `sync_authz.is_org_owner`, the SAME predicate the
-- guard calls — not the base's `IN ('owner','admin')`, which would admit an
-- admin through this door only to have the guard refuse them mid-body with a
-- different token after the licenses row was already locked.
--
-- THE CLEAR IS DELIBERATELY WIDER THAN "LIVE WRITERS". It clears the
-- designation from every OTHER device in the org, revoked ones included, so an
-- owner who designates a writer also sweeps the stale flags that 0007
-- forward-carry item 3 describes (deviation D-l). Clearing a revoked row's flag
-- is a designation change too, and the owner is exactly who is allowed to make
-- it.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.device_set_writer(p_org_id uuid, p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := (SELECT auth.uid());
  v_target  public.devices%ROWTYPE;
  v_cleared integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'device_set_writer refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_org_id IS NULL OR p_device_id IS NULL THEN
    RAISE EXCEPTION
      'device_set_writer refused: E_DEVICE_NOT_ACTIVE — p_org_id and p_device_id are both required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- SD-60, ratified 2026-08-09: OWNER ONLY. Same predicate as 0007's guard.
  IF NOT coalesce(sync_authz.is_org_owner(p_org_id), false) THEN
    RAISE EXCEPTION
      'device_set_writer refused: E_WRITER_FORBIDDEN — only the OWNER of this org may change evidence-writer designation (SD-60)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- DEADLOCK ORDER: licenses first, then devices. Same anchor as every other
  -- lifecycle RPC in this file, so an issue, an accept and a handoff racing on
  -- one org can never take the two rows in opposite orders.
  PERFORM 1 FROM public.licenses l WHERE l.org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'device_set_writer refused: E_ORG_UNPROVISIONED — org % has no licenses row', p_org_id;
  END IF;

  SELECT * INTO v_target
  FROM public.devices d
  WHERE d.id = p_device_id AND d.org_id = p_org_id AND d.revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'device_set_writer refused: E_DEVICE_NOT_ACTIVE — device % is not an active device of org %', p_device_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- STATEMENT 1 — clear every OTHER designation in the org.
  UPDATE public.devices
     SET evidence_writer_at = NULL
   WHERE org_id = p_org_id
     AND id <> v_target.id
     AND evidence_writer_at IS NOT NULL;
  GET DIAGNOSTICS v_cleared = ROW_COUNT;

  -- STATEMENT 2 — set the incoming one. Skipped when the target already holds
  -- it, so a repeat call does not churn the timestamp; the operation stays
  -- idempotent from the caller's point of view either way.
  IF v_target.evidence_writer_at IS NULL THEN
    UPDATE public.devices SET evidence_writer_at = pg_catalog.now() WHERE id = v_target.id;
  END IF;

  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_org_id, v_uid, 'device.set_writer', 'device', v_target.id::text,
    pg_catalog.jsonb_build_object(
      'install_id', v_target.install_id,
      'cleared_designations', v_cleared,
      'already_writer', (v_target.evidence_writer_at IS NOT NULL),
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id,
    'device_id', v_target.id,
    'install_id', v_target.install_id,
    'evidence_writer', true,
    'cleared_designations', v_cleared
  );
END
$$;

COMMENT ON FUNCTION public.device_set_writer(uuid, uuid) IS
  'SD-60 / 0007 forward-carry item 1: the owner''s sanctioned entry point for evidence-writer designation. OWNER ONLY, gated on the same sync_authz.is_org_owner predicate that 0007''s row guard uses rather than on a second copy of the rule. Clears every other designation in the org (revoked rows included, which also sweeps 0007 forward-carry item 3''s stale flags) and sets the target, in ONE transaction — the shape 0007 sanctions, where the second statement sees the first''s write so neither the guard nor the SD-44 unique index sees two live writers. Writes its device.set_writer audit row in the same transaction.';

-- ===========================================================================
-- 8. public.device_revoke — 0003 forward-carry item 2b, and SYNC-19
--
-- SYNC-19 IS THE POINT OF THIS FUNCTION'S SHAPE. The legacy path revoked by
-- Supabase user id and carried a device-scoped narrowing that was structurally
-- dead — the device id was always null, so "remove one device" removed the
-- whole membership. Here the target is ONE `devices` row, identified by id
-- within one org, and a NULL device id is a TYPED REFUSAL rather than a
-- predicate that quietly matches everything or nothing.
--
-- Deviation D-f, restated where it bites: the UPDATE clears
-- `evidence_writer_at` (director ruling (b), so a revoked ex-writer can
-- re-enrol writer-less without tripping 0007's guard) — and clearing IS a
-- designation change, which the guard makes owner-only on every path. An admin
-- may therefore revoke any device that carries NO designation, which is every
-- teammate device in a healthy org, and is refused with a typed token when the
-- target carries one. The check runs BEFORE the write so the message names the
-- real rule.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.device_revoke(p_org_id uuid, p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid           uuid := (SELECT auth.uid());
  v_actor_role    public.org_role;
  v_is_owner      boolean;
  v_target_role   public.org_role;
  v_target        public.devices%ROWTYPE;
  v_replacement   uuid;
  v_was_writer    boolean;
  v_held_flag     boolean;
  v_skip_election text := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'device_revoke refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- SYNC-19: a NULL device id is a refusal, never a null-narrowed no-op.
  IF p_org_id IS NULL OR p_device_id IS NULL THEN
    RAISE EXCEPTION
      'device_revoke refused: E_DEVICE_NOT_FOUND — p_org_id and p_device_id are both required; this RPC revokes ONE device row and never narrows to a user-wide match'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_actor_role := sync_authz.member_role(p_org_id);
  IF NOT coalesce(v_actor_role IN ('owner', 'admin'), false) THEN
    RAISE EXCEPTION
      'device_revoke refused: E_DEVICE_REVOKE_FORBIDDEN — only an owner or an admin of this org may revoke a device'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_is_owner := coalesce(sync_authz.is_org_owner(p_org_id), false);

  -- DEADLOCK ORDER: licenses first, then devices.
  PERFORM 1 FROM public.licenses l WHERE l.org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'device_revoke refused: E_ORG_UNPROVISIONED — org % has no licenses row', p_org_id;
  END IF;

  SELECT d.* INTO v_target
  FROM public.devices d
  WHERE d.id = p_device_id AND d.org_id = p_org_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'device_revoke refused: E_DEVICE_NOT_FOUND — no device % in org %', p_device_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- An admin may not act on an owner's or another admin's device. `coalesce
  -- (..., true)` is fail-closed on a NULL target role: the composite FK makes a
  -- device without a membership row impossible today, and if that ever changes
  -- the refusal is the right default.
  SELECT m.role INTO v_target_role
  FROM public.org_members m
  WHERE m.org_id = p_org_id AND m.user_id = v_target.user_id;

  IF v_actor_role = 'admin' AND coalesce(v_target_role IN ('owner', 'admin'), true) THEN
    RAISE EXCEPTION
      'device_revoke refused: E_DEVICE_REVOKE_FORBIDDEN — an admin may not revoke an owner''s or an admin''s device'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_held_flag  := v_target.evidence_writer_at IS NOT NULL;
  v_was_writer := v_held_flag AND v_target.revoked_at IS NULL;

  -- Deviation D-f. Raised BEFORE any write, so the caller learns the rule
  -- rather than meeting 0007's E_WRITER_NOT_OWNER from another function.
  IF v_held_flag AND NOT v_is_owner THEN
    RAISE EXCEPTION
      'device_revoke refused: E_REVOKE_WRITER_REQUIRES_OWNER — device % carries the evidence-writer designation, and clearing a designation is an OWNER-only operation (SD-60, enforced by the 0007 row guard on every write path)', v_target.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- THE REVOCATION. `coalesce` keeps the first revocation's timestamp, so a
  -- replay is a no-op on the stamp; the designation clear is idempotent by
  -- construction (NULL -> NULL is not a change, so the guard's pass-through
  -- branch handles a replay by a non-owner too).
  UPDATE public.devices
     SET revoked_at         = coalesce(revoked_at, pg_catalog.now()),
         evidence_writer_at = NULL
   WHERE id = v_target.id;

  -- ELECTION (deviation D-k): only an OWNER device may inherit the designation.
  -- A teammate's laptop must never silently become the org's evidence writer —
  -- that is the exact designation SD-60 reserves. If no owner device is
  -- eligible the org is left WRITER-LESS and the return body says so.
  IF v_was_writer THEN
    IF NOT v_is_owner THEN
      v_skip_election := 'caller_not_owner';
    ELSE
      SELECT d.id INTO v_replacement
      FROM public.devices d
      JOIN public.org_members m
        ON m.org_id = d.org_id AND m.user_id = d.user_id
      WHERE d.org_id = p_org_id
        AND d.revoked_at IS NULL
        AND d.id <> v_target.id
        AND m.role = 'owner'
        AND m.status = 'active'
        AND m.revoked_at IS NULL
      ORDER BY d.enrolled_at, d.id
      LIMIT 1
      FOR UPDATE OF d;

      IF v_replacement IS NOT NULL THEN
        UPDATE public.devices SET evidence_writer_at = pg_catalog.now() WHERE id = v_replacement;
      ELSE
        v_skip_election := 'no_eligible_owner_device';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_org_id, v_uid, 'device.revoke', 'device', v_target.id::text,
    pg_catalog.jsonb_build_object(
      'install_id', v_target.install_id,
      'was_evidence_writer', v_was_writer,
      'designation_cleared', v_held_flag,
      'replacement_writer_device_id', v_replacement,
      'writer_election_skipped', v_skip_election,
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id,
    'device_id', v_target.id,
    'was_evidence_writer', v_was_writer,
    'replacement_writer_device_id', v_replacement,
    'writer_election_skipped', v_skip_election
  );
END
$$;

COMMENT ON FUNCTION public.device_revoke(uuid, uuid) IS
  'SYNC-19: revocation of ONE device row, identified by id within one org — a NULL device id is a typed refusal, never a user-wide narrowing. Owner/admin, with an admin barred from owner and admin devices. Clears evidence_writer_at on the revoked row (0007 director ruling (b)) so a re-enrol cannot un-revoke back into live-writer state; because clearing a designation is owner-only under 0007''s guard, a non-owner revoking a designated device is refused up front with E_REVOKE_WRITER_REQUIRES_OWNER. Any replacement writer must be an ACTIVE OWNER''s device (SD-60); if none is eligible the org is left writer-less and the return body says so. Audited in the same transaction. Also the sanctioned way for an owner to clear a stale designation on an already-revoked row.';

-- ===========================================================================
-- 9. public.member_revoke — SYNC-18
--
-- THE CARRIED CRITERION, IN FULL: one transaction that suspends the membership,
-- releases the seat, revokes that member's devices, elects a replacement writer
-- if one is needed and permissible, and writes the audit row — with an
-- IDEMPOTENCY KEY so replay is safe.
--
-- Atomicity is free here in a way it never was in the legacy path: a PL/pgSQL
-- body is one transaction from the caller's point of view, so the four writes
-- and the audit row either all commit or none do. There is no partial
-- revocation to wedge and no orphan state to reconcile.
--
-- THE IDEMPOTENCY KEY (deviation D-j) is
-- `member.revoke:<org_id>:<user_id>:<joined_at>`, recorded in the audit row's
-- `detail`. Replay is therefore decided by a DURABLE RECORD rather than by
-- inference from current state — the difference matters, because "membership
-- already suspended" is also true when a previous operator suspended it for
-- another reason, and answering a replay from state would then report an
-- election that this call never made. A replay returns the FIRST call's
-- recorded outcome verbatim and writes NOTHING, so the audit trail carries
-- exactly one row per revocation.
--
-- THE `joined_at` COMPONENT IS LOAD-BEARING, NOT DECORATION. A key of
-- (org, user) alone never expires, and a never-expiring key is a never-expiring
-- REFUSAL: revoke a member, re-invite them, let them re-accept, and a second
-- revocation would match the first revocation's audit row and answer
-- `replayed:true` while the member kept an active membership, a live seat and
-- live devices. The member would be permanently unremovable. Because
-- `invitation_accept` stamps a fresh `joined_at` on EVERY admission — the
-- ON CONFLICT branch sets it too — the key names one ADMISSION rather than one
-- person, and a genuine replay (which touches nothing) still matches.
--
-- THE LOOKUP THEREFORE RUNS *AFTER* THE TARGET ROW IS READ AND LOCKED, not
-- before it. That ordering is a correctness requirement, not a preference: the
-- key cannot be computed without `joined_at`.
--
-- NO SEPARATE LOCK IS TAKEN FOR THE REPLAY CHECK, deliberately. The `licenses`
-- row lock at the top already serializes every lifecycle operation within the
-- org — it is the file-wide deadlock-order anchor — so two simultaneous
-- revocations of the same member cannot both read "no prior record". Adding an
-- advisory lock on top would be a second mechanism guarding the same window,
-- and a second mechanism is a second thing to keep correct.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.member_revoke(p_org_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid           uuid := (SELECT auth.uid());
  v_actor_role    public.org_role;
  v_is_owner      boolean;
  v_target        public.org_members%ROWTYPE;
  v_replacement   uuid;
  v_idem          text;
  v_prior         jsonb;
  v_held_flag     boolean;
  v_devices       integer := 0;
  v_seats         integer := 0;
  v_skip_election text := NULL;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'member_revoke refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_org_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION
      'member_revoke refused: E_MEMBER_REVOKE_FORBIDDEN — p_org_id and p_user_id are both required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_actor_role := sync_authz.member_role(p_org_id);
  IF NOT coalesce(v_actor_role IN ('owner', 'admin'), false) THEN
    RAISE EXCEPTION
      'member_revoke refused: E_MEMBER_REVOKE_FORBIDDEN — only an owner or an admin of this org may revoke a membership'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_is_owner := coalesce(sync_authz.is_org_owner(p_org_id), false);

  -- DEADLOCK ORDER, and the serializer the replay check relies on.
  PERFORM 1 FROM public.licenses l WHERE l.org_id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'member_revoke refused: E_ORG_UNPROVISIONED — org % has no licenses row', p_org_id;
  END IF;

  -- ---- THE TARGET, LOCKED. This read happens BEFORE the replay lookup, and
  -- the ordering is not incidental: the idempotency key is scoped to the
  -- CURRENT ADMISSION, so it cannot be computed until the membership row has
  -- been read. See the note on `joined_at` below.
  SELECT * INTO v_target
  FROM public.org_members m
  WHERE m.org_id = p_org_id AND m.user_id = p_user_id
  FOR UPDATE;

  -- Absent member, the owner, and (for an admin caller) another admin all
  -- answer identically: a distinguishable "no such member" would confirm
  -- membership across tenants to anyone holding an admin role in any org.
  IF NOT FOUND
     OR v_target.role = 'owner'
     OR (v_actor_role = 'admin' AND v_target.role = 'admin') THEN
    RAISE EXCEPTION
      'member_revoke refused: E_MEMBER_REVOKE_FORBIDDEN — no membership this caller may revoke in org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- SYNC-18: THE IDEMPOTENCY KEY, SCOPED TO THIS ADMISSION.
  --
  -- The key carries `joined_at` — the admission timestamp — and NOT just the
  -- (org, user) pair. A pair-only key is PERMANENT, and a permanent key is a
  -- permanent refusal: a member who is revoked, later re-invited, and
  -- re-admitted would match the FIRST revocation's audit row forever, so
  -- `member_revoke` would answer `replayed:true` while the member kept an
  -- active membership, a live seat and live devices. The revocation would be
  -- unrepeatable for the life of the org. Scoping to `joined_at` makes the key
  -- identify ONE ADMISSION rather than one person: `invitation_accept` stamps a
  -- fresh `joined_at` on every re-admission (including the ON CONFLICT branch),
  -- so a re-admitted member gets a new key and is revocable again, while a true
  -- replay — which changes nothing about `joined_at` — still matches.
  --
  -- `joined_at` is nullable in 0001 (a member in status `invited` has never
  -- joined), so the NULL case gets its own stable literal rather than
  -- collapsing the whole key to NULL.
  --
  -- Read UNDER the org lock, which is what makes the read-then-write pair
  -- indivisible.
  v_idem := 'member.revoke:' || p_org_id::text || ':' || p_user_id::text
            || ':' || coalesce(v_target.joined_at::text, 'never-joined');

  SELECT a.detail INTO v_prior
  FROM public.activity_log a
  WHERE a.org_id = p_org_id
    AND a.action = 'member.revoke'
    AND (a.detail ->> 'idempotency_key') = v_idem
  ORDER BY a.id
  LIMIT 1;

  IF FOUND THEN
    -- VERBATIM means verbatim. The two counters are re-read with `->` and not
    -- `->>`, so a replay returns JSON NUMBERS exactly as the first call did;
    -- `->>` would hand the client "2" where the original said 2, and a client
    -- that compares the two responses would see a difference this branch
    -- exists to promise does not exist.
    RETURN pg_catalog.jsonb_build_object(
      'org_id', p_org_id,
      'user_id', p_user_id,
      'replayed', true,
      'idempotency_key', v_idem,
      'replacement_writer_device_id', (v_prior ->> 'replacement_writer_device_id'),
      'writer_election_skipped', (v_prior ->> 'writer_election_skipped'),
      'devices_revoked', (v_prior -> 'devices_revoked'),
      'seats_released', (v_prior -> 'seats_released')
    );
  END IF;

  -- Deviation D-f, the member-scoped form. If ANY of this member's device rows
  -- carries a designation — live or already revoked — the revocation will clear
  -- it, and clearing is owner-only under 0007's guard.
  SELECT EXISTS (
    SELECT 1 FROM public.devices d
    WHERE d.org_id = p_org_id AND d.user_id = p_user_id
      AND d.evidence_writer_at IS NOT NULL
  ) INTO v_held_flag;

  IF v_held_flag AND NOT v_is_owner THEN
    RAISE EXCEPTION
      'member_revoke refused: E_REVOKE_WRITER_REQUIRES_OWNER — a device belonging to this member carries the evidence-writer designation, and clearing a designation is an OWNER-only operation (SD-60, enforced by the 0007 row guard on every write path)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- THE REVOCATION, in the file-wide order: members, devices, seats.
  UPDATE public.org_members
     SET status     = 'suspended',
         revoked_at = coalesce(revoked_at, pg_catalog.now())
   WHERE org_id = p_org_id AND user_id = p_user_id;

  UPDATE public.devices
     SET revoked_at         = coalesce(revoked_at, pg_catalog.now()),
         evidence_writer_at = NULL
   WHERE org_id = p_org_id AND user_id = p_user_id;
  GET DIAGNOSTICS v_devices = ROW_COUNT;

  UPDATE public.license_seats
     SET released_at = coalesce(released_at, pg_catalog.now())
   WHERE org_id = p_org_id AND user_id = p_user_id AND released_at IS NULL;
  GET DIAGNOSTICS v_seats = ROW_COUNT;

  -- ---- ELECTION (deviation D-k). Only if the org now has NO live writer, only
  -- an ACTIVE OWNER's device, and only if the caller may create a designation
  -- at all. Otherwise the org stays writer-less and says so, which is the
  -- honest outcome — a revocation must not fail because nobody may inherit, and
  -- a teammate device must never be conscripted into the role.
  IF NOT EXISTS (
    SELECT 1 FROM public.devices d
    WHERE d.org_id = p_org_id AND d.revoked_at IS NULL AND d.evidence_writer_at IS NOT NULL
  ) THEN
    IF NOT v_is_owner THEN
      v_skip_election := 'caller_not_owner';
    ELSE
      SELECT d.id INTO v_replacement
      FROM public.devices d
      JOIN public.org_members m
        ON m.org_id = d.org_id AND m.user_id = d.user_id
      WHERE d.org_id = p_org_id
        AND d.revoked_at IS NULL
        AND m.role = 'owner'
        AND m.status = 'active'
        AND m.revoked_at IS NULL
      ORDER BY d.enrolled_at, d.id
      LIMIT 1
      FOR UPDATE OF d;

      IF v_replacement IS NOT NULL THEN
        UPDATE public.devices SET evidence_writer_at = pg_catalog.now() WHERE id = v_replacement;
      ELSE
        v_skip_election := 'no_eligible_owner_device';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_org_id, v_uid, 'member.revoke', 'membership', p_user_id::text,
    pg_catalog.jsonb_build_object(
      'idempotency_key', v_idem,
      'prior_role', v_target.role,
      'devices_revoked', v_devices,
      'seats_released', v_seats,
      'replacement_writer_device_id', v_replacement,
      'writer_election_skipped', v_skip_election,
      'source', 'in_app_identity'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id,
    'user_id', p_user_id,
    'replayed', false,
    'idempotency_key', v_idem,
    'devices_revoked', v_devices,
    'seats_released', v_seats,
    'replacement_writer_device_id', v_replacement,
    'writer_election_skipped', v_skip_election
  );
END
$$;

COMMENT ON FUNCTION public.member_revoke(uuid, uuid) IS
  'SYNC-18: ONE transaction that suspends the membership, revokes every device that member holds (clearing evidence_writer_at on each), releases the seat, elects a replacement writer when one is needed AND permissible, and audits — carrying the idempotency key member.revoke:<org_id>:<user_id>:<joined_at> in that audit row so a replay returns the first call''s recorded outcome and writes nothing. The joined_at component scopes the key to ONE ADMISSION: without it a revoked-then-re-admitted member would match the first revocation forever and could never be revoked again. The licenses row lock is the serializer; no second locking mechanism is used. Owner/admin, with an admin barred from owner and admin memberships. A replacement writer must be an ACTIVE OWNER''s device (SD-60, deviation D-k); if none is eligible, or the caller is not the owner, the org is left writer-less and the return body names which.';

-- ===========================================================================
-- 10. public.device_touch — the heartbeat, and SYNC-17
--
-- SYNC-17 asked that an already-enrolled device RE-FETCH what it needs after
-- the roster changes. In the legacy design that meant re-fetching a resealed
-- key envelope. IN THIS MODEL THERE ARE NO KEY ENVELOPES: evidence is stored in
-- plaintext and access is decided by RLS against live membership, seat and
-- device state. There is nothing to reseal and therefore nothing to re-fetch —
-- so the requirement is discharged by making the thing the device DOES call
-- constantly return its current standing, rather than by pretending a reseal
-- exists. `device_touch` is that call, and `public.sync_identity_status`
-- (0007) is the fuller read for the states a heartbeat cannot reach (revoked
-- membership, missing seat, unenrolled device). Recorded here so a later reader
-- finds the reasoning next to the code instead of concluding the criterion was
-- silently dropped.
--
-- Deviation D-n: NO `activity_log` ROW. Heartbeats are the highest-frequency
-- call in the system and `last_seen_at` is itself the record; a row per beat
-- would make the audit trail unusable for the events it exists to hold. And the
-- base's merged refusal is split, so "re-authenticate" and "you were removed"
-- stay distinguishable — which is the whole of SD-50.
--
-- The guard is not in play here: this UPDATE touches `last_seen_at` only, so
-- `evidence_writer_at IS NOT DISTINCT FROM OLD` and 0007's trigger takes its
-- pass-through branch. Metadata refreshes and heartbeats were always meant to
-- pass straight through it.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.device_touch(p_org_id uuid, p_install_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       uuid := (SELECT auth.uid());
  v_device_id uuid;
  v_writer_at timestamptz;
  v_seen      timestamptz := pg_catalog.now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION
      'device_touch refused: E_IDENTITY_NO_SESSION — no authenticated user (auth.uid() is NULL)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_org_id IS NULL OR p_install_id IS NULL THEN
    RAISE EXCEPTION
      'device_touch refused: E_DEVICE_NOT_ACTIVE — p_org_id and p_install_id are both required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION
      'device_touch refused: E_DEVICE_NOT_ENTITLED — caller is not an entitled member of org % (active membership AND a held seat are both required)', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.devices d
     SET last_seen_at = v_seen
   WHERE d.org_id = p_org_id
     AND d.user_id = v_uid
     AND d.install_id = p_install_id
     AND d.revoked_at IS NULL
  RETURNING d.id, d.evidence_writer_at INTO v_device_id, v_writer_at;

  IF v_device_id IS NULL THEN
    RAISE EXCEPTION
      'device_touch refused: E_DEVICE_NOT_ACTIVE — install % is not an active device of org % for this account', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- SYNC-17: the standing, not merely an acknowledgement. A device that lost
  -- the designation while it was offline learns it here, on the call it was
  -- already making.
  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id,
    'device_id', v_device_id,
    'install_id', p_install_id,
    'last_seen_at', v_seen,
    'evidence_writer', (v_writer_at IS NOT NULL),
    'evidence_writer_at', v_writer_at
  );
END
$$;

COMMENT ON FUNCTION public.device_touch(uuid, uuid) IS
  'Device heartbeat: stamps last_seen_at on the caller''s own non-revoked device row and returns the device''s CURRENT standing including evidence_writer (SYNC-17 — in the plaintext-plus-RLS model there is no envelope to reseal, so an already-enrolled device''s re-fetch is a status re-read; public.sync_identity_status is the fuller one). Entitlement-gated, and the no-session refusal is kept distinct from the not-entitled refusal so a client can tell re-authenticate from you-were-removed. Writes NO activity_log row by deliberate exemption (deviation D-n): last_seen_at is the record, and a row per beat would bury the audit trail.';

-- ===========================================================================
-- 11. public.device_enroll — REPLACED so a NON-OWNER enrols WRITER-LESS
--     (SD-42; deviation D-g; director ruling (a); 0007 forward-carry item 2)
--
-- THIS IS 0006's BODY, CARRIED ACROSS UNCHANGED EXCEPT FOR ONE BRANCH. Same
-- signature, same gates in the same order, same tokens, same per-org licenses
-- lock, same install-id ownership rule, same `EXCEPTION WHEN unique_violation`
-- handler, same activity_log row, same return shape. The ONLY edit is the
-- three-line default-writer rule, and it is marked in place.
--
-- WHY IT HAD TO CHANGE — the trace, restated at the point of the fix. 0006
-- assigns `evidence_writer_at` to the first non-revoked device in an org
-- regardless of who enrols it. 0007's guard refuses any transition INTO
-- live-writer state by a non-owner. In an org that already has a live writer
-- the two never meet: 0006 sets NULL, the guard's pass-through branch runs, the
-- teammate enrols pull-only. In an org with NO live writer they collide head-on:
-- 0006 sets `now()`, the guard raises E_WRITER_NOT_OWNER (42501), and because
-- 42501 is not `unique_violation` the handler below does not catch it — the
-- teammate's enrolment FAILS OUTRIGHT rather than succeeding without the
-- designation. The ruling's intent is that it must succeed writer-less, so the
-- branch now asks WHO is enrolling before it hands out a designation.
--
-- RELAXING 0007's GUARD WAS NEVER AN OPTION and is not what this does. The
-- guard still refuses every non-owner transition into live-writer state; this
-- function simply stops attempting one.
--
-- WHAT THIS DOES NOT FIX (0007 forward-carry item 3, deviation D-l): the
-- idempotent re-enrol path still leaves `evidence_writer_at` exactly as it
-- finds it, so a REVOKED device that still carries the flag becomes a live
-- writer again on re-enrol and the guard refuses a non-owner there. 0008
-- removes the source of such rows (device_revoke and member_revoke now clear
-- the flag) and §2 warns about any that already exist; clearing them from here
-- would be a designation change made by a non-owner, which is the one thing the
-- guard exists to refuse.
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

  -- ---- Serialize enrolment within this org (0006 header note): one row per
  -- org, always present for a bootstrapped org, and the same per-org row-lock
  -- shape every other lifecycle RPC in 0008 takes first.
  SELECT l.org_id INTO v_lock
  FROM public.licenses l
  WHERE l.org_id = p_org_id
  FOR UPDATE;

  IF v_lock IS NULL THEN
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
      RAISE EXCEPTION
        'device_enroll refused: E_DEVICE_INSTALL_TAKEN — install id % is already enrolled for a different org or user; enrolment never re-homes a device row',
        p_install_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Idempotent re-enrol of the SAME (org_id, user_id, install_id): refresh
    -- metadata, un-revoke, and LEAVE `evidence_writer_at` exactly as it is.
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
    -- ---- GATE 5: the per-user device ceiling. NULL-SAFE AND FAIL-CLOSED.
    v_slot := coalesce(sync_authz.device_slot_available(p_org_id, v_uid), false);
    IF NOT v_slot THEN
      RAISE EXCEPTION
        'device_enroll refused: E_DEVICE_SLOT_UNAVAILABLE — this account has no free device slot in org % (licenses.devices_per_user)',
        p_org_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- ================== THE ONE EDIT, 0008 / DEVIATION D-g ==================
    -- 0006 read: "zero non-revoked writers in the org => this device becomes
    -- the writer", with no reference to who is enrolling. Under 0007's SD-60
    -- guard that made a non-owner's enrolment into a writer-less org FAIL
    -- ENTIRELY (E_WRITER_NOT_OWNER, 42501, uncatchable by the handler below).
    -- The designation is now conditioned on the enroller being the OWNER, so a
    -- teammate enrols WRITER-LESS and SUCCEEDS, which is the director ruling's
    -- intent and 0007 forward-carry item 2's second option. Everything else
    -- about this function is 0006's.
    IF EXISTS (
      SELECT 1 FROM public.devices d
      WHERE d.org_id = p_org_id
        AND d.revoked_at IS NULL
        AND d.evidence_writer_at IS NOT NULL
    ) THEN
      v_writer_at := NULL;                       -- org already has a writer
    ELSIF coalesce(sync_authz.is_org_owner(p_org_id), false) THEN
      v_writer_at := pg_catalog.now();           -- the OWNER bootstraps it
    ELSE
      v_writer_at := NULL;                       -- 0008: teammates enrol writer-less
    END IF;
    -- ========================= END OF THE ONE EDIT ==========================

    -- THE RACE LOSER GETS THE SAME ANSWER AS THE SEQUENTIAL CALLER. GATE 4's
    -- pre-check is a fast path, not a guarantee: the row lock locks nothing when
    -- no row exists yet, so two orgs enrolling the same previously-unused
    -- install_id both reach this INSERT and one loses on the unique index.
    -- The handler converts, it does not retry.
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

  -- Same transaction, minimal secret-free detail. `public_key` is never echoed.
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
  'Device self-enrolment, 0006''s function with ONE branch replaced by 0008 (deviation D-g, SD-42, 0007 forward-carry item 2): a new device takes evidence_writer_at only when the org has no live writer AND the enroller is the OWNER, so a teammate always enrols WRITER-LESS and SUCCEEDS instead of being refused outright by 0007''s SD-60 guard. Everything else is unchanged — entitlement gate, per-org licenses lock, install-id ownership rule (never re-homes a row), NULL-safe device ceiling, typed refusals, same-transaction activity_log row, and the unique_violation handler that keeps a race loser from seeing a raw 23505. The idempotent re-enrol path still leaves an existing designation untouched.';

-- ===========================================================================
-- 12. GRANTS — the R4 CLOSURE idiom (0004:1054-1087, 0006 §4, 0007 §6)
--
-- `authenticated` is revoked FIRST, with CASCADE, on EVERY application: a
-- re-GRANT does not remove a grant option, so a hand-made
-- `GRANT EXECUTE ... WITH GRANT OPTION` would otherwise survive every re-apply,
-- and under the default RESTRICT a delegated dependent grant would make the
-- revoke ERROR and abort with the privilege still in place.
--
-- BOTH LINES OF THE IDIOM ARE KEPT (0007's D-d). For a function EXECUTE is the
-- only privilege, so `REVOKE ALL ... FROM PUBLIC, anon` is belt-and-braces —
-- kept because it is the reviewed shape and a reader comparing 0006/0007/0008
-- should not have to work out why a line went missing.
--
-- `device_enroll` is re-closed here even though CREATE OR REPLACE preserves an
-- existing ACL: this file replaced the body, and re-stating the ACL is cheaper
-- than assuming nothing has touched it since 0006.
-- ===========================================================================
REVOKE EXECUTE ON FUNCTION public.invitation_issue(uuid, text, public.org_role, interval)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.invitation_issue(uuid, text, public.org_role, interval) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invitation_issue(uuid, text, public.org_role, interval) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.invitation_accept(text)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.invitation_accept(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invitation_accept(text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.invitation_revoke(uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.invitation_revoke(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invitation_revoke(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.device_set_writer(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.device_set_writer(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.device_set_writer(uuid, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.device_revoke(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.device_revoke(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.device_revoke(uuid, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.member_revoke(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.member_revoke(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_revoke(uuid, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.device_touch(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.device_touch(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.device_touch(uuid, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.device_enroll(uuid, uuid, text, text, text, text) TO authenticated;

-- NO GRANT, AND NO POLICY, IS ADDED TO `public.invitations`. The table stays
-- exactly as 0002 left it: RLS enabled, ZERO policies, ZERO client grants.
-- Every path to it in this file runs inside a SECURITY DEFINER body, which is
-- the entire reason those bodies exist. Assertion A5 refuses the migration if
-- that ever stops being true.

-- ===========================================================================
-- 13. FAIL-CLOSED SHAPE ASSERTIONS
--
-- Everything above is idempotent, which means every object may already have
-- existed in an incompatible shape, and one of them (`device_enroll`) REPLACES
-- an object an earlier migration created. These read the catalog back and abort
-- on any mismatch. They add no table and no column: this is assertion logic.
-- ===========================================================================
DO $$
DECLARE
  fn      record;
  needed  text;
  nm      text;
  n_over  integer;
  v_def   text;
BEGIN
  -- A1/A2 — the contract's own closure loop (doc lines 699-728), carried across
  -- and extended to the replaced `device_enroll`. Every RPC is SECURITY DEFINER
  -- with a normalized EMPTY search_path, is callable by `authenticated`, is
  -- callable by NOBODY through a delegated grant, and is not callable by `anon`.
  --
  -- The normalization matters and is not cosmetic: PostgreSQL re-prints the pin
  -- as `search_path=""` on some versions and `search_path=` on others, so
  -- comparing raw text is a version-fragile assertion that fails OPEN the first
  -- time the catalog printer changes.
  FOREACH needed IN ARRAY ARRAY[
    'public.invitation_issue(uuid, text, public.org_role, interval)',
    'public.invitation_accept(text)',
    'public.invitation_revoke(uuid)',
    'public.device_set_writer(uuid, uuid)',
    'public.device_revoke(uuid, uuid)',
    'public.member_revoke(uuid, uuid)',
    'public.device_touch(uuid, uuid)',
    'public.device_enroll(uuid, uuid, text, text, text, text)'
  ] LOOP
    IF to_regprocedure(needed) IS NULL THEN
      RAISE EXCEPTION '0008 assertion failed: % does not exist after this migration', needed;
    END IF;

    SELECT p.prosecdef AS secdef,
           coalesce(pg_catalog.array_to_string(p.proconfig, ','), '') AS cfg,
           pg_catalog.replace(
             coalesce(pg_catalog.array_to_string(p.proconfig, ','), ''), '"', ''
           ) AS cfg_norm
      INTO fn
      FROM pg_catalog.pg_proc p
     WHERE p.oid = to_regprocedure(needed);

    IF NOT fn.secdef OR fn.cfg_norm <> 'search_path=' THEN
      RAISE EXCEPTION
        '0008 assertion failed: unsafe function shape for % (prosecdef=%, proconfig=%)',
        needed, fn.secdef, coalesce(nullif(fn.cfg, ''), '<none>');
    END IF;

    IF NOT has_function_privilege('authenticated', to_regprocedure(needed), 'EXECUTE')
       OR has_function_privilege('authenticated', to_regprocedure(needed), 'EXECUTE WITH GRANT OPTION')
       OR has_function_privilege('anon', to_regprocedure(needed), 'EXECUTE') THEN
      RAISE EXCEPTION
        '0008 assertion failed: unsafe EXECUTE ACL for % (authenticated must hold plain EXECUTE and no grant option; anon must hold none)', needed;
    END IF;
  END LOOP;

  -- A3 — EXACTLY ONE OVERLOAD PER NAME. PostgREST resolves an RPC by the
  -- argument NAMES in the request body, so a second overload of any of these —
  -- most plausibly a stale `device_enroll` left behind by a partial edit — is a
  -- second implementation the client can reach without anyone choosing it. A
  -- name-and-signature check alone would pass while that overload sat there.
  FOREACH nm IN ARRAY ARRAY[
    'invitation_issue', 'invitation_accept', 'invitation_revoke',
    'device_set_writer', 'device_revoke', 'member_revoke',
    'device_touch', 'device_enroll'
  ] LOOP
    SELECT count(*) INTO n_over
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = nm;

    IF n_over <> 1 THEN
      RAISE EXCEPTION
        '0008 assertion failed: public.% has % overloads; exactly one is required or PostgREST may resolve a call to an implementation nobody chose', nm, n_over;
    END IF;
  END LOOP;

  -- A4 — 0007 IS INTACT. This whole file's authorization story for the writer
  -- designation is "0007's guard already enforces it". If the trigger were
  -- dropped or disabled, every deviation-D-b/D-f refusal above would still read
  -- correctly and enforce nothing.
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
      '0008 assertion failed: 0007''s SD-60 guard trigger on public.devices is missing, disabled, or rebound; device_set_writer, device_revoke and member_revoke all delegate their owner rule to it';
  END IF;

  IF to_regclass('public.devices_one_live_writer_per_org') IS NULL THEN
    RAISE EXCEPTION
      '0008 assertion failed: 0007''s SD-44 unique index is gone; device_set_writer''s clear-then-set handoff relies on it being the authority on single-writer';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy p
    WHERE p.polrelid = 'public.devices'::regclass
      AND p.polname = 'devices_update_owner_only'
      AND NOT p.polpermissive
  ) THEN
    RAISE EXCEPTION
      '0008 assertion failed: 0007''s RESTRICTIVE policy devices_update_owner_only is gone from public.devices';
  END IF;

  IF NOT has_function_privilege('authenticated', to_regprocedure('sync_authz.is_org_owner(uuid)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      '0008 assertion failed: authenticated lost EXECUTE on sync_authz.is_org_owner — 0007''s RESTRICTIVE policy evaluates it as the querying role and every client UPDATE on devices would fail with permission denied instead of the intended 0-row denial';
  END IF;

  -- A5 — `invitations` IS STILL DENY-ALL (SD-22). The contract's assertion,
  -- carried across, plus the RLS flag the contract does not check: zero policies
  -- on a table with RLS DISABLED is not deny-all, it is wide open.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.invitations'::regclass) THEN
    RAISE EXCEPTION
      '0008 assertion failed: RLS is not enabled on public.invitations, so its zero-policy posture denies nothing';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = 'public.invitations'::regclass)
     OR has_table_privilege('authenticated', 'public.invitations', 'SELECT')
     OR has_table_privilege('authenticated', 'public.invitations', 'INSERT')
     OR has_table_privilege('authenticated', 'public.invitations', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.invitations', 'DELETE')
     OR has_table_privilege('anon', 'public.invitations', 'SELECT')
     OR has_table_privilege('anon', 'public.invitations', 'INSERT')
     OR has_table_privilege('anon', 'public.invitations', 'UPDATE')
     OR has_table_privilege('anon', 'public.invitations', 'DELETE') THEN
    RAISE EXCEPTION
      '0008 assertion failed: invitations is not deny-all';
  END IF;

  -- A6 — TOKEN LAW, mechanically. Two halves:
  --
  -- (i) The table holds no clear-token column. `token_hash` is the only column
  -- whose name may contain "token"; a `token` column added later would store the
  -- redeemable value next to the hash and every behavioural test would still
  -- pass.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.invitations'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname LIKE '%token%'
      AND a.attname <> 'token_hash'
  ) THEN
    RAISE EXCEPTION
      '0008 assertion failed: public.invitations carries a column other than token_hash whose name contains "token" (%); the raw invitation token is never stored',
      (SELECT pg_catalog.string_agg(a.attname, ', ' ORDER BY a.attname)
         FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = 'public.invitations'::regclass
          AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attname LIKE '%token%' AND a.attname <> 'token_hash');
  END IF;

  -- (ii) Neither token-bearing function contains a server-log statement. This
  -- is the edit that would put a live token into postgres.log while passing
  -- every behavioural test there is, so it is checked against the catalog
  -- definition rather than trusted to review.
  FOREACH needed IN ARRAY ARRAY[
    'public.invitation_issue(uuid, text, public.org_role, interval)',
    'public.invitation_accept(text)'
  ] LOOP
    v_def := pg_catalog.pg_get_functiondef(to_regprocedure(needed));
    IF v_def ~* '\mRAISE\s+(NOTICE|LOG|INFO|DEBUG|WARNING)\M' THEN
      RAISE EXCEPTION
        '0008 assertion failed: % contains a server-log statement; the invitation token passes through this body and must never reach the server log (TOKEN LAW item 2)', needed;
    END IF;
  END LOOP;

  -- A7 — 0008 CHANGED NOTHING ABOUT THE GRANT POSTURE IT INHERITS. A migration
  -- that quietly widened any of these would pass every test above and still be
  -- the defect. `devices` in particular: enrolment and revocation stay denied at
  -- the grant layer precisely so they can only happen through these RPCs.
  IF has_table_privilege('authenticated', 'public.devices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.devices', 'DELETE')
     OR has_table_privilege('authenticated', 'public.devices', 'UPDATE') THEN
    RAISE EXCEPTION
      '0008 assertion failed: authenticated holds table-level INSERT/UPDATE/DELETE on public.devices';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.devices', 'evidence_writer_at', 'UPDATE') THEN
    RAISE EXCEPTION
      '0008 assertion failed: the column-level GRANT UPDATE (evidence_writer_at) on public.devices is gone — 0007 narrows that path to the owner rather than removing it';
  END IF;

  FOREACH needed IN ARRAY ARRAY[
    'public.orgs', 'public.licenses', 'public.license_seats', 'public.org_members'
  ] LOOP
    IF NOT has_table_privilege('authenticated', needed, 'SELECT') THEN
      RAISE EXCEPTION '0008 assertion failed: authenticated lost SELECT on %', needed;
    END IF;
    IF has_table_privilege('authenticated', needed, 'INSERT')
       OR has_table_privilege('authenticated', needed, 'UPDATE')
       OR has_table_privilege('authenticated', needed, 'DELETE') THEN
      RAISE EXCEPTION
        '0008 assertion failed: authenticated holds a write privilege on % — these stay SELECT-only and 0008 is additive', needed;
    END IF;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.activity_log', 'INSERT')
     OR has_table_privilege('authenticated', 'public.activity_log', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.activity_log', 'DELETE') THEN
    RAISE EXCEPTION
      '0008 assertion failed: authenticated holds a write privilege on public.activity_log — every audit row in this stream is written by a DEFINER body, and a client-writable audit trail is not an audit trail';
  END IF;

  -- A8 — the SYNC-18 idempotency index exists and is the right shape. Without
  -- it member_revoke's replay check still works and simply gets slower; the
  -- assertion exists so "still works" does not quietly become the plan.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'public.activity_log'::regclass
      AND c.relname = 'activity_log_idempotency_key_idx'
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%idempotency_key%'
  ) THEN
    RAISE EXCEPTION
      '0008 assertion failed: index public.activity_log_idempotency_key_idx is absent or does not reference idempotency_key';
  END IF;
END
$$;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0008 cannot discharge)
--
-- 1. THE CLIENT MUST NOT LOG THE INVITATION TOKEN (TOKEN LAW item 3). The
--    database guarantees the token is stored only as a hash and never written
--    to `activity_log` or to the server log (assertion A6). It cannot
--    guarantee anything about the process that receives the RETURN body. The
--    SD-52 IPC work must treat the `token` field as a secret: no debug log, no
--    error-report attachment, no persistence beyond handing it to the person
--    sending the invitation.
--
-- 2. INVITATION DELIVERY IS STILL AN OWNER DECISION (SD-33/SD-59). This file
--    mints a token and returns it; nothing here emails it. Auth URL
--    configuration on the project still carries a localhost Site URL and no
--    redirect URLs, so an email-link flow does not work as shipped. Until the
--    owner rules on delivery, the sanctioned path is out-of-band: the admin
--    copies the token to the invitee.
--
-- 3. STALE DESIGNATIONS ON ALREADY-REVOKED DEVICES (deviation D-l; 0007
--    forward-carry item 3). 0008 closes the source but does not rewrite
--    existing rows, because the rewrite is itself an owner-only designation
--    change and `auth.uid()` is NULL during a migration. §2 warns with
--    E_STALE_WRITER_DESIGNATION and names the rows; probe R1 re-checks after
--    the apply. REMEDY: the owner calls `public.device_revoke` on each named
--    device from an authenticated session. This stays OPEN until R1 is clean.
--
-- 4. AN ADMIN CANNOT REVOKE A DESIGNATED DEVICE OR ITS HOLDER (deviation D-f).
--    Forced by SD-60, not chosen: clearing a designation is owner-only on every
--    write path. The common case is unaffected — teammates now enrol
--    writer-less (D-g), so their devices carry no designation and an admin can
--    revoke them. If the owner later wants admins to be able to revoke a writer
--    device, that is a change to the SD-60 ruling, not a change to this file.
--
-- 5. AN ADMIN CANNOT REVOKE THEIR OWN DEVICE. Carried from the contract's role
--    rule unchanged (an admin may not act on an admin's device, and their own
--    device is an admin's device). It is a real edge, it has an owner-side
--    remedy, and widening it here would have widened the rule for every admin
--    against every other admin. Flagged rather than fixed.
--
-- 6. ROLE CHANGE HAS NO *DEDICATED* RPC — BUT IT IS NOT ABSENT, AND AN EARLIER
--    DRAFT OF THIS ITEM SAID IT WAS. Correction, recorded rather than quietly
--    edited: `invitation_accept`'s upsert carries
--    `ON CONFLICT ... DO UPDATE SET role = EXCLUDED.role`, so re-inviting an
--    existing member and having them redeem the invitation DOES change their
--    role. That path is real, it is exercised by the probes, and calling it
--    non-existent would have left a live privilege operation undocumented.
--
--    AS SANCTIONED BY THE DIRECTOR RULING OF 2026-08-09 (deviation D-o), it is
--    now the ONE role-change mechanism and it is OWNER-ONLY: re-invitation of
--    an address that already belongs to a member of the org requires
--    `sync_authz.is_org_owner`, and D-h freezes the owner's own row on top of
--    that. So the shape today is: owner re-invites, member redeems, role
--    changes, and both halves land in `activity_log` (`invitation.issue` with
--    `reinvite:true` and the prior role, then `invitation.accept` with the new
--    one).
--
--    WHAT IS STILL OWED. (a) It is a TWO-PARTY operation — the member must
--    redeem — so it cannot express "demote this person now", which is the
--    operation an owner reaching for a roster UI actually wants. (b) OWNERSHIP
--    TRANSFER remains impossible by any path: D-h refuses it by invitation and
--    nothing else writes `org_members`. (c) `org_members` is SELECT-only for
--    clients, so there is no fallback. A dedicated, owner-only `member_set_role`
--    RPC — plus a reviewed ownership-transfer ceremony that reconciles
--    `org_members.role` with `orgs.owner_user_id` — is owed by whoever owns the
--    membership model.
--
-- 7. NO SWEEP FOR EXPIRED INVITATIONS. `invitation_issue` clears the stale row
--    for the address it is re-inviting, and `invitation_accept` stamps the one
--    it refuses. Nothing clears an expired invitation to an address that is
--    never re-invited: the rows accumulate, still deny-all, still unusable, and
--    still occupying `invitations_active_uniq`'s partial index until somebody
--    tries the same address again. A scheduled sweep is a later unit.
--
-- 8. OWNER PLURALITY IS OBSERVED, NOT ENFORCED (deviation D-m; 0007
--    forward-carry item 10). If the owner wants single-ownership structural, it
--    is a partial unique index on (org_id) WHERE role='owner' AND
--    status='active' AND revoked_at IS NULL, plus a reconciliation with
--    `orgs.owner_user_id`, plus a ruling on co-ownership — not a widening of §2's
--    warning.
--
-- 9. `member_revoke` SUSPENDS; IT DOES NOT DELETE. The membership row survives
--    with status `suspended` and a `revoked_at` stamp, which is what makes
--    `sync_identity_status` able to answer `membership_revoked` instead of
--    `not_member` — an honest distinction the client needs. Nothing in this
--    stream ever hard-deletes a membership, and any future erasure requirement
--    has to reckon with the composite FK from `devices`.
--
-- 10. THE SEVEN `TEAM_*` IPC CHANNELS (SD-52). Contract first, then preload,
--    then handlers, in lockstep. Nothing in this file is reachable from the app
--    until that lands, and the old pairing/SAS/encrypted-DEK ceremony must be
--    replaced rather than adapted.
--
-- 11. ADVISORS. Supabase's database and security advisors run only against a
--    live project. Run them after this lands — SD-37-recon was exactly the class
--    the security advisor reports and it went unreported for a full apply cycle.
-- ===========================================================================

