-- Team Platform cloud foundation — migration 0009
-- (one predicate: `member_revoke` counts the devices it actually transitioned).
--
-- Date authored: 2026-08-10.
--
-- Scope: ONE defect, proven live, and nothing else. This file replaces exactly
-- one function body and adds exactly one predicate to it.
--
--   THE FINDING (unnumbered at authoring time — the director may assign an SD
--   id). `public.member_revoke`'s `devices` UPDATE carries no
--   `AND revoked_at IS NULL` filter, while the `license_seats` UPDATE three
--   statements below it does. `GET DIAGNOSTICS v_devices = ROW_COUNT` therefore
--   counts EVERY device row the member has ever held — including rows a PREVIOUS
--   revocation already retired — rather than the rows this call transitioned.
--
--   HOW IT WAS FOUND. Live, during the two-user proof of 2026-08-10 against
--   sa-staging: `docs/alpha/verification/sync-rebuild/TWO-USER-REFUSAL-PATHS-
--   2026-08-10.md` §9.1 ("`devices_revoked` over-reports — a live defect the fix
--   exposed"). Item F revoked a re-admitted member and the RPC answered
--   `devices_revoked: 2`. Exactly ONE device transitioned: the member held
--   `e390e149…`, already revoked at `04:53:28.896861+00` by the first cycle and
--   left with that stamp untouched, and `d70dbc34…`, live and revoked at
--   `05:11:16.394848+00` by this call. The database was correct; the counter was
--   not. `seats_released` — the filtered statement — stayed correctly at 1.
--
--   WHY IT ONLY SURFACED NOW. It was unreachable while `member_revoke` keyed
--   idempotency on `(org_id, user_id)` alone, because a permanent key made a
--   second revocation impossible: every member was revoked at most once, so the
--   count and the truth coincided. 0008's admission-scoped key is what makes a
--   second revocation real, and therefore what makes this reachable. It now
--   drifts upward on every subsequent revocation of the same person.
--
--   WHY IT IS NOT COSMETIC. The wrong number is DURABLE. It is written into the
--   `activity_log` row's `detail`, returned verbatim by every future idempotent
--   replay of that admission (the replay branch re-reads the recorded values, by
--   design), and surfaced to the operator through the client's `devicesRevoked`
--   (`electron/v2/team/cloud-rpc.js`). In a product whose standing rule is the
--   honest presentation of numbers the owner already collected, a
--   "devices revoked: 2" that actually means "device rows touched: 2" is a
--   reporting defect.
--
-- THE ENTIRE CHANGE TO THE BODY, in full:
--
--       UPDATE public.devices
--          SET revoked_at         = coalesce(revoked_at, pg_catalog.now()),
--              evidence_writer_at = NULL
--   -     WHERE org_id = p_org_id AND user_id = p_user_id;
--   +     WHERE org_id = p_org_id AND user_id = p_user_id
--   +       AND revoked_at IS NULL;
--       GET DIAGNOSTICS v_devices = ROW_COUNT;
--
-- Everything else in the body is 0008's, carried across VERBATIM: the same
-- gates in the same order, the same E_* tokens, the same licenses-row lock and
-- deadlock order, the same admission-scoped idempotency key, the same replay
-- branch (still `->`, not `->>`), the same election rule, the same
-- `activity_log` row and the same return shape. A reviewer diffing 0008's body
-- against this one must see exactly one predicate added and nothing else. If
-- they see anything else, that is a defect in this file, not a decision.
--
-- ===========================================================================
-- THE FIX IS FORWARD-ONLY. PRE-EXISTING AUDIT ROWS ARE NOT REWRITTEN.
--
-- Stated here because it is the first question a reader will have, and because
-- the answer must never quietly change:
--
--   1. `activity_log` rows already written with an inflated `devices_revoked`
--      KEEP the inflated number. This file rewrites no audit row, and no later
--      file may either. An audit trail that is edited after the fact to say what
--      we now wish it had said is not an audit trail — the honest record is that
--      the call reported 2, and that record is itself the evidence for this fix.
--      On sa-staging, as of authoring, exactly one such row exists
--      (`activity_log.id = 12`, `devices_revoked: 2`, one device transitioned).
--
--   2. Consequently, an idempotent REPLAY of an already-recorded revocation
--      still returns the inflated number for that admission — correctly. The
--      replay branch's contract is to return the FIRST call's RECORDED outcome
--      verbatim; making a replay return a freshly-computed number would break
--      the one promise that branch exists to make, and would also be a lie about
--      what that call did.
--
--   3. Only revocations performed AFTER this migration is applied report the
--      true count. Any reconciliation of historical rows — if the owner ever
--      wants one — is a read-side annotation, never an UPDATE.
--
-- =============================================================================
-- LOCAL CANDIDATE. This file authorizes no apply and the builder never mutates
-- staging or production: application is DIRECTOR-performed (R1), after the
-- review and fresh-context verification gate, followed immediately by the
-- read-only probe set in the companion file
-- `docs/alpha/verification/inapp-sync/0009-VERIFICATION-PROBES.sql`.
--
-- Forward-only: 0001 through 0008 are untouched (not one byte), per the
-- never-rewrite-an-applied-file rule in this directory's README. Same
-- disjoint-stream rule as 0001-0008: never co-applied with
-- supabase/legacy-mesh-migrations/**, never referenced by FK. The distinction
-- 0008's deviation D-g already established applies again here: REPLACING A
-- FUNCTION BODY IN A LATER MIGRATION IS NOT EDITING AN EARLIER FILE.
--
-- Additive + idempotent (Law 3), in the exact shape 0002-0008 established: the
-- function uses CREATE OR REPLACE, GRANT/REVOKE are naturally idempotent, and
-- every safety-critical property is READ BACK OUT OF THE CATALOG at the bottom
-- so a pre-existing incompatible object ABORTS the migration instead of being
-- silently accepted. Re-applying this file is a no-op that still passes every
-- assertion.
--
-- NO DATA SEEDS. NO ACCOUNT ID ANYWHERE. NO EMAIL ADDRESS ANYWHERE. Every
-- identity resolves through `auth.uid()` or through `org_members.role` at call
-- time. There is no literal UUID and no literal email address in this file and
-- there must never be one. (The device and audit-row identifiers quoted in the
-- header above are ABBREVIATED OBSERVATIONS from the staging evidence document,
-- not values this file reads, writes, or depends on.)
-- =============================================================================

-- ===========================================================================
-- 0. PRECONDITIONS (fail-closed)
--
-- 0009 is meaningless without 0008 — it replaces one of 0008's functions — and
-- the body it carries across still delegates its owner rule to 0007's guard and
-- its replay lookup to 0008's index. Every message here begins with the exact
-- string '0009 precondition failed'.
-- ===========================================================================
DO $$
DECLARE
  missing text;
  v_def   text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      '0009 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  -- --- the relations the carried body reads and writes -----------------------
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
      '0009 precondition failed: % is absent (apply 0001 and 0002 first)', missing;
  END LOOP;

  -- --- the authz helpers the carried body calls ------------------------------
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'sync_authz.member_role(uuid)',
      'sync_authz.is_org_owner(uuid)',
      'sync_authz.devices_writer_designation_guard()'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      '0009 precondition failed: % is absent (apply 0003 and 0007 first)', missing;
  END LOOP;

  -- --- ALL EIGHT 0008 RPCs. This file replaces ONE of them, and it must never
  -- be the file that introduces `member_revoke` to a project that never had the
  -- rest of the lifecycle: a lone corrected revoke RPC beside an absent
  -- `invitation_accept` is a half-applied stream, not a fix.
  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'public.invitation_issue(uuid, text, public.org_role, interval)',
      'public.invitation_accept(text)',
      'public.invitation_revoke(uuid)',
      'public.device_set_writer(uuid, uuid)',
      'public.device_revoke(uuid, uuid)',
      'public.member_revoke(uuid, uuid)',
      'public.device_touch(uuid, uuid)',
      'public.device_enroll(uuid, uuid, text, text, text, text)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      '0009 precondition failed: % is absent (apply 0008 first)', missing;
  END LOOP;

  -- --- 0007's guard, trigger and index. The carried body's ENTIRE
  -- authorization story for the designation clear is "0007's guard already
  -- enforces it", and that story is false if the trigger is missing or DISABLED.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.devices'::regclass
      AND t.tgname = 'devices_writer_designation_guard'
      AND t.tgfoid = to_regprocedure('sync_authz.devices_writer_designation_guard()')
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION
      '0009 precondition failed: the 0007 SD-60 guard trigger on public.devices is absent or DISABLED; the carried member_revoke body delegates its owner rule to it and would silently enforce nothing';
  END IF;

  IF to_regclass('public.devices_one_live_writer_per_org') IS NULL THEN
    RAISE EXCEPTION
      '0009 precondition failed: the 0007 SD-44 index public.devices_one_live_writer_per_org is absent; the election branch assumes it is the authority on single-writer';
  END IF;

  -- --- 0008's idempotency index. Without it the replay lookup still works and
  -- simply gets slower; the precondition exists so "still works" does not
  -- quietly become the plan.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'public.activity_log'::regclass
      AND c.relname = 'activity_log_idempotency_key_idx'
  ) THEN
    RAISE EXCEPTION
      '0009 precondition failed: index public.activity_log_idempotency_key_idx (0008 §3) is absent';
  END IF;

  -- --- THE COLUMN THE NEW PREDICATE READS. Named explicitly rather than
  -- assumed: `AND revoked_at IS NULL` is only a truthful filter if `revoked_at`
  -- is the nullable timestamptz with no default that 0001 declares. A column
  -- with a NOT NULL or a default would make the predicate match nothing and the
  -- counter read zero forever — a silent under-report replacing a loud
  -- over-report.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'public.devices'::regclass
      AND a.attname = 'revoked_at'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
      AND NOT a.attnotnull
      AND d.adbin IS NULL
      AND a.attgenerated = ''
      AND a.attidentity = ''
  ) THEN
    RAISE EXCEPTION
      '0009 precondition failed: public.devices.revoked_at must be a nullable timestamptz with no default — the predicate this migration adds is only truthful against that shape';
  END IF;

  -- --- AND THE FUNCTION ABOUT TO BE OVERWRITTEN IS THE ONE THIS FILE CORRECTS.
  -- CREATE OR REPLACE is silent about what it replaced. If some other body is
  -- deployed under this name — a hand edit, a later draft, a different
  -- migration's work — replacing it from here would DESTROY that work without a
  -- word. Two structural markers, both from 0008 §9 and neither of them the line
  -- this file changes: the diagnostics read that the defect lives in, and the
  -- admission-scoped idempotency key that 0008 exists to have introduced.
  v_def := pg_catalog.pg_get_functiondef(to_regprocedure('public.member_revoke(uuid, uuid)'));

  IF v_def !~ 'GET DIAGNOSTICS v_devices = ROW_COUNT;'
     OR v_def !~ 'coalesce\(v_target\.joined_at::text' THEN
    RAISE EXCEPTION
      '0009 precondition failed: the deployed public.member_revoke(uuid, uuid) is not the 0008 body this file corrects (it lacks the v_devices diagnostics read and/or the admission-scoped idempotency key). Replacing it from here would overwrite an unreviewed body; resolve by hand before applying 0009.';
  END IF;
END
$$;

-- ===========================================================================
-- 1. APPLY-TIME OBSERVATIONS (warnings only — they abort nothing)
--
-- Two facts worth having in the apply transcript. Neither is a failure and
-- neither blocks: they exist so the record of this apply says what the database
-- looked like when it happened, rather than leaving it to be reconstructed.
-- ===========================================================================
DO $$
DECLARE
  v_already boolean;
  v_rows    text;
  v_count   integer;
BEGIN
  -- (i) IS THIS A RE-APPLY? Idempotence is a promise this stream keeps, so a
  -- second application is legitimate and is a no-op. Saying so out loud stops a
  -- reader of the transcript from concluding that the fix landed twice.
  v_already := pg_catalog.pg_get_functiondef(to_regprocedure('public.member_revoke(uuid, uuid)'))
               ~ 'UPDATE public\.devices[^;]*AND revoked_at IS NULL;\s*GET DIAGNOSTICS v_devices = ROW_COUNT;';

  IF v_already THEN
    RAISE WARNING '0009 observation: public.member_revoke ALREADY carries the corrected predicate — this apply is a no-op re-application, not a second fix.';
  END IF;

  -- (ii) THE INFLATED HISTORY, NAMED AND LEFT ALONE. A `member.revoke` audit row
  -- whose recorded `devices_revoked` EXCEEDS the number of that member's device
  -- rows stamped by that same transaction is a row written by the pre-0009 body.
  -- These are NOT rewritten (see the header): audit history is immutable, and
  -- the honest record is what the call actually reported. They are listed so the
  -- owner gate has the list rather than an assurance that a list could be made.
  --
  -- The comparison joins on the transaction timestamp — `activity_log.created_at`
  -- and the `devices.revoked_at` the same statement wrote are the same `now()` —
  -- so it is an OBSERVATION, not an assertion, and it warns either way.
  -- The `recorded` value is extracted through a CASE, not through a WHERE
  -- filter: only CASE is guaranteed not to evaluate its untaken branch, and a
  -- `detail` carrying a non-numeric `devices_revoked` would otherwise be able to
  -- abort this warning-only block with a cast error.
  SELECT count(*)::integer,
         string_agg(
           'activity_log.id=' || x.id::text
           || ' org=' || x.org_id::text
           || ' recorded=' || x.recorded::text
           || ' transitioned=' || x.transitioned::text,
           '; ' ORDER BY x.id)
    INTO v_count, v_rows
  FROM (
    SELECT a.id,
           a.org_id,
           CASE WHEN jsonb_typeof(a.detail -> 'devices_revoked') = 'number'
                THEN (a.detail ->> 'devices_revoked')::integer END AS recorded,
           (SELECT count(*)
              FROM public.devices d
             WHERE d.org_id = a.org_id
               AND d.user_id::text = a.target_id
               AND d.revoked_at = a.created_at) AS transitioned
      FROM public.activity_log a
     WHERE a.action = 'member.revoke'
  ) x
  WHERE x.recorded > x.transitioned;

  IF v_count > 0 THEN
    RAISE WARNING '0009 observation: % pre-existing member.revoke audit row(s) carry an INFLATED devices_revoked and are deliberately NOT rewritten: %',
      v_count, v_rows
      USING HINT = 'Audit history is immutable and the fix is forward-only. An idempotent replay of one of these admissions will keep returning the recorded number, which is correct: the replay branch returns the FIRST call''s recorded outcome verbatim. Only revocations performed after this apply report the true count. Probe H2 re-reads this list after the apply.';
  END IF;
END
$$;

-- ===========================================================================
-- 2. DEVIATION REGISTER — everything about this file that is not "one predicate"
--
-- Three items. If a difference between 0008 §9 and this file is not named here,
-- it is a defect, not a decision.
--
-- D-a. NO EXPLICIT `BEGIN;` / `COMMIT;` (forced, and identical to 0007 D-a and
--      0008 D-a). Per README rule 2 this stream is applied EXCLUSIVELY through
--      the Supabase MCP `apply_migration` tool, which already runs the file
--      inside one transaction. An explicit `BEGIN` warns; an explicit `COMMIT`
--      would end that transaction early and leave every assertion below outside
--      the unit of work it exists to abort.
--
-- D-b. THE FUNCTION COMMENT IS RESTATED WITH TWO TEXT CHANGES (chosen, and
--      OUTSIDE the body). `COMMENT ON FUNCTION` is a separate statement from the
--      `AS $$ … $$` body, so the "exactly one predicate" claim about the body
--      remains literally true. It is restated rather than left alone because the
--      catalog comment is where a future reader learns what the counter MEANS,
--      and after this file it means something narrower and more useful:
--      "devices this call transitioned", not "device rows touched".
--
--      BOTH changes against 0008:1943-1944, because "word for word plus an
--      append" was the earlier claim here and it was not true:
--
--        1. ONE SENTENCE APPENDED. The new final sentence begins '0009:' and
--           states the narrowed predicate, what devices_revoked now counts, what
--           the pre-0009 body over-reported, and that audit rows already written
--           keep their recorded number. C11 below asserts the '0009:' marker
--           landed in the catalog.
--
--        2. ONE PRE-EXISTING SENTENCE EDITED — the fifth (SD-60 / D-k) sentence.
--           Its closing clause read "…the org is left writer-less and the return
--           body names which."; it now reads "…the org is left writer-less and
--           the return body says so." Sentences 1-4 are carried across
--           character for character; nothing else in the comment differs.
--
--           This is a wording change only, and it LOSES precision rather than
--           gaining any: `writer_election_skipped` still returns the reason
--           token ('caller_not_owner' | 'no_eligible_owner_device'), so 0008's
--           "names which" remains the accurate description of the return body
--           and "says so" is merely the weaker one. No behaviour depends on the
--           difference — the clients read the token, not the comment. It is
--           recorded here because this register's rule is that a difference
--           which is not named is a defect, and an accidental paraphrase inside
--           a "restated word for word" block is exactly the kind of change that
--           rule exists to surface.
--
-- D-c. THE NARROWED UPDATE NO LONGER INCIDENTALLY CLEARS A STALE DESIGNATION ON
--      AN ALREADY-REVOKED ROW. This is the one BEHAVIOURAL consequence of the
--      predicate and it must not be discovered later.
--
--      Under 0008 the unfiltered UPDATE rewrote every device row the member
--      held, so `evidence_writer_at = NULL` also landed on rows that were
--      ALREADY revoked — including a row carrying the stale designation that
--      0008 deviation D-l and 0008 forward-carry item 3 describe (a pre-0008 row
--      that is revoked AND still flagged). With `AND revoked_at IS NULL`, such a
--      row is no longer touched by `member_revoke` and keeps its stale flag.
--
--      WHY THAT IS ACCEPTABLE, in four parts:
--        (1) It was never this function's job. `member_revoke` revokes a
--            membership; incidentally scrubbing already-retired rows was a side
--            effect of a missing predicate, not a designed remedy — and a side
--            effect that also produced the wrong number is not a feature worth
--            preserving at the cost of the number.
--        (2) THE SANCTIONED REMEDY IS UNCHANGED AND UNAFFECTED.
--            `public.device_revoke` targets one row by id with NO `revoked_at`
--            filter and still clears the flag; its own COMMENT already names it
--            "the sanctioned way for an owner to clear a stale designation on an
--            already-revoked row". 0008 forward-carry item 3's remedy — the
--            owner calls `device_revoke` on each named row — stands exactly as
--            written.
--        (3) IT IS INERT WHERE IT MATTERS. 0007's SD-44 index
--            `devices_one_live_writer_per_org` is PARTIAL on
--            `revoked_at IS NULL AND evidence_writer_at IS NOT NULL`, and the
--            election branch below tests for a LIVE writer by the same pair, so
--            a flag on a revoked row is neither a uniqueness conflict nor a live
--            writer. The one path where it still bites — an idempotent re-enrol
--            of that exact install id un-revoking the row back into live-writer
--            state — is 0007 forward-carry item 3 verbatim, is pre-existing, and
--            is not created, widened or narrowed by this file.
--        (4) THE D-f GATE ABOVE IS UNCHANGED AND IS NOW STRICTLY CONSERVATIVE.
--            `v_held_flag` still tests EVERY device row of that member, live or
--            revoked, and still refuses a non-owner with
--            E_REVOKE_WRITER_REQUIRES_OWNER. After this file, a member whose only
--            flagged row is already revoked will refuse a non-owner for a clear
--            this call will no longer perform. That is fail-CLOSED — it denies
--            more than strictly necessary, never less — and the gate's comment is
--            carried across verbatim precisely because loosening it would be a
--            second change hiding behind a one-predicate fix. If the owner ever
--            wants that gate narrowed to live rows, it is a separate, reviewed
--            decision with its own file.
--
--      Both halves of D-c are EXECUTED, not asserted: see
--      `tests/platform-migration-0009.test.js`, which replays 0001→0008 and
--      0001→0009 side by side and pins the differing behaviour on both.
-- ===========================================================================

-- ===========================================================================
-- 3. public.member_revoke — 0008 §9's BODY, ONE PREDICATE ADDED
--
-- The section header 0008 §9 carries is not reproduced here; it is still
-- correct, it is still in 0008, and copying prose across files is how two
-- descriptions of one function start disagreeing. What IS reproduced is the
-- body, byte for byte, with the single marked edit.
--
-- WHY THE PREDICATE AND NOT A DIFFERENT SHAPE. Three alternatives were
-- available and each is worse:
--
--   * Count with a separate `SELECT count(*) … WHERE revoked_at IS NULL` before
--     the UPDATE. That is a second statement that can disagree with the first,
--     and it reintroduces a read-then-write window the licenses lock would have
--     to be trusted to close. `ROW_COUNT` on the statement that did the work
--     cannot disagree with the work.
--   * `RETURNING` into a counter. Same result, more moving parts, and it
--     changes the statement's shape far more than a WHERE clause does.
--   * Leave it and fix the label ("device rows touched"). That is renaming a
--     wrong number rather than reporting a right one, and the number reaches an
--     operator deciding whether a revocation did what they asked.
--
-- The predicate also makes the two adjacent statements SYMMETRICAL, which is the
-- form the defect was found by: `license_seats` was already filtered, `devices`
-- was not, and the asymmetry was visible in three lines of the same function.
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
   WHERE org_id = p_org_id AND user_id = p_user_id
     AND revoked_at IS NULL;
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

-- Deviation D-b: 0008's text with TWO changes — one sentence appended (the
-- '0009:' one) and the fifth sentence's closing clause reworded from "the
-- return body names which" to "the return body says so". Sentences 1-4 are
-- carried across character for character. See the deviation register above.
COMMENT ON FUNCTION public.member_revoke(uuid, uuid) IS
  'SYNC-18: ONE transaction that suspends the membership, revokes every device that member holds (clearing evidence_writer_at on each), releases the seat, elects a replacement writer when one is needed AND permissible, and audits — carrying the idempotency key member.revoke:<org_id>:<user_id>:<joined_at> in that audit row so a replay returns the first call''s recorded outcome and writes nothing. The joined_at component scopes the key to ONE ADMISSION: without it a revoked-then-re-admitted member would match the first revocation forever and could never be revoked again. The licenses row lock is the serializer; no second locking mechanism is used. Owner/admin, with an admin barred from owner and admin memberships. A replacement writer must be an ACTIVE OWNER''s device (SD-60, deviation D-k); if none is eligible, or the caller is not the owner, the org is left writer-less and the return body says so. 0009: the devices UPDATE is filtered on revoked_at IS NULL, so devices_revoked counts the devices THIS CALL transitioned rather than every device row the member has ever held — the pre-0009 body re-touched already-revoked rows and counted them, which over-reported on every revocation after the first; audit rows already written keep their recorded number and are never rewritten.';

-- ===========================================================================
-- 4. GRANTS — the R4 CLOSURE idiom (0004:1054-1087, 0006 §4, 0007 §6, 0008 §12)
--
-- `authenticated` is revoked FIRST, with CASCADE: a re-GRANT does not remove a
-- grant option, so a hand-made `GRANT EXECUTE ... WITH GRANT OPTION` would
-- otherwise survive every re-apply, and under the default RESTRICT a delegated
-- dependent grant would make the revoke ERROR and abort with the privilege still
-- in place.
--
-- BOTH LINES OF THE IDIOM ARE KEPT (0007's D-d, 0008 §12). For a function
-- EXECUTE is the only privilege, so `REVOKE ALL ... FROM PUBLIC, anon` is
-- belt-and-braces — kept because it is the reviewed shape and a reader comparing
-- 0006/0007/0008/0009 should not have to work out why a line went missing.
--
-- Re-closed here for the same reason 0008 re-closed `device_enroll`: this file
-- REPLACED the body, and re-stating the ACL is cheaper than assuming nothing has
-- touched it since 0008. CREATE OR REPLACE preserves an existing ACL, which is
-- exactly why the ACL must be re-stated rather than trusted.
-- ===========================================================================
REVOKE EXECUTE ON FUNCTION public.member_revoke(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.member_revoke(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_revoke(uuid, uuid) TO authenticated;

-- NO GRANT AND NO POLICY IS ADDED TO ANY TABLE. 0009 adds no table, no column,
-- no index, no policy and no grant beyond re-closing the one function it
-- replaced. `public.devices` and `public.activity_log` stay closed to client
-- write privileges, which is the entire reason this function is SECURITY
-- DEFINER; assertion C9 refuses the migration if that ever stops being true.

-- ===========================================================================
-- 5. FAIL-CLOSED CLOSURE ASSERTIONS
--
-- Everything above is idempotent, which means the object may already have
-- existed in an incompatible shape, and this file REPLACES an object an earlier
-- migration created. These read the catalog back and abort on any mismatch.
-- They add no table and no column: this is assertion logic.
--
-- Every message begins with the exact string '0009 assertion failed'.
-- ===========================================================================
DO $$
DECLARE
  fn       record;
  needed   text;
  nm       text;
  n_over   integer;
  v_def    text;
  v_comment text;
BEGIN
  -- --- C1/C2/C3. The closure loop, carried across from 0008 A1/A2 and run over
  -- ALL EIGHT lifecycle RPCs rather than only the replaced one. 0009 touches one
  -- function, but it is applied to a live project, and a file that verifies only
  -- its own edit will happily land on top of a surface somebody else widened.
  --
  -- The search_path comparison is NORMALIZED and that is not cosmetic:
  -- PostgreSQL re-prints the pin as `search_path=""` on some versions and
  -- `search_path=` on others, so comparing raw text is a version-fragile
  -- assertion that fails OPEN the first time the catalog printer changes.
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
      RAISE EXCEPTION '0009 assertion failed: % does not exist after this migration', needed;
    END IF;

    SELECT p.prosecdef AS secdef,
           p.provolatile::text AS vol,
           coalesce(pg_catalog.array_to_string(p.proconfig, ','), '') AS cfg,
           pg_catalog.replace(
             coalesce(pg_catalog.array_to_string(p.proconfig, ','), ''), '"', ''
           ) AS cfg_norm
      INTO fn
      FROM pg_catalog.pg_proc p
     WHERE p.oid = to_regprocedure(needed);

    IF NOT fn.secdef OR fn.cfg_norm <> 'search_path=' THEN
      RAISE EXCEPTION
        '0009 assertion failed: unsafe function shape for % (prosecdef=%, proconfig=%)',
        needed, fn.secdef, coalesce(nullif(fn.cfg, ''), '<none>');
    END IF;

    -- A STABLE lifecycle RPC could be executed against a stale snapshot; the
    -- replacement above restates VOLATILE and this reads it back.
    IF fn.vol <> 'v' THEN
      RAISE EXCEPTION
        '0009 assertion failed: % is not VOLATILE (provolatile=%)', needed, fn.vol;
    END IF;

    IF NOT has_function_privilege('authenticated', to_regprocedure(needed), 'EXECUTE')
       OR has_function_privilege('authenticated', to_regprocedure(needed), 'EXECUTE WITH GRANT OPTION')
       OR has_function_privilege('anon', to_regprocedure(needed), 'EXECUTE') THEN
      RAISE EXCEPTION
        '0009 assertion failed: unsafe EXECUTE ACL for % (authenticated must hold plain EXECUTE and no grant option; anon must hold none)', needed;
    END IF;
  END LOOP;

  -- --- C4. EXACTLY ONE OVERLOAD PER NAME. PostgREST resolves an RPC by the
  -- argument NAMES in the request body, so a second overload of `member_revoke`
  -- — most plausibly the 0008 body left behind by a partial edit — is a second
  -- implementation the client can reach without anyone choosing it, and it is
  -- the one that still over-reports. A signature check alone would pass while
  -- that overload sat there.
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
        '0009 assertion failed: public.% has % overloads; exactly one is required or PostgREST may resolve a call to an implementation nobody chose', nm, n_over;
    END IF;
  END LOOP;

  -- --- C5. THE FIX IS ACTUALLY IN THE DEPLOYED BODY. This is the assertion the
  -- whole file exists for, and it is made against the CATALOG rather than
  -- against the text above: the two can differ if the statement was edited, if
  -- an error was swallowed, or if a later object replaced it inside the same
  -- transaction. `[^;]*` cannot cross a statement boundary, so this matches the
  -- devices UPDATE and only the devices UPDATE, and it requires the diagnostics
  -- read to be the very next statement — the pairing that makes ROW_COUNT mean
  -- what the audit row says it means.
  v_def := pg_catalog.pg_get_functiondef(to_regprocedure('public.member_revoke(uuid, uuid)'));

  IF v_def !~ 'UPDATE public\.devices[^;]*AND revoked_at IS NULL;\s*GET DIAGNOSTICS v_devices = ROW_COUNT;' THEN
    RAISE EXCEPTION
      '0009 assertion failed: the deployed public.member_revoke body does not filter its devices UPDATE on revoked_at IS NULL immediately before GET DIAGNOSTICS v_devices — the one change this migration exists to make is not in the catalog';
  END IF;

  -- --- C6. THE STATEMENT THE FIX WAS MATCHED TO IS UNCHANGED. `license_seats`
  -- was already filtered and stayed correctly at 1 in the live evidence; if that
  -- filter ever disappears the symmetry argument in §3 becomes false and
  -- `seats_released` acquires the same defect this file just removed.
  IF v_def !~ 'UPDATE public\.license_seats[^;]*AND released_at IS NULL;\s*GET DIAGNOSTICS v_seats = ROW_COUNT;' THEN
    RAISE EXCEPTION
      '0009 assertion failed: the license_seats UPDATE no longer filters on released_at IS NULL — 0009 must not have changed it, and nothing else may either';
  END IF;

  -- --- C7. 0008's TWO LOAD-BEARING PROPERTIES SURVIVED THE REPLACE. A body
  -- carried across from a PRE-0008 draft would pass C5 and still undo the fix
  -- 0008 shipped, so both are read back explicitly:
  --   (i)  the idempotency key is admission-scoped (`joined_at`), without which a
  --        re-admitted member is permanently unrevocable;
  --   (ii) the replay branch re-reads the two counters with `->`, not `->>`, so a
  --        replay returns JSON NUMBERS exactly as the first call did.
  IF v_def !~ 'coalesce\(v_target\.joined_at::text' THEN
    RAISE EXCEPTION
      '0009 assertion failed: the deployed member_revoke idempotency key is no longer scoped to joined_at; 0008''s admission-scoping was lost by this replace';
  END IF;

  IF v_def !~ '\(v_prior -> ''devices_revoked''\)'
     OR v_def !~ '\(v_prior -> ''seats_released''\)' THEN
    RAISE EXCEPTION
      '0009 assertion failed: the replay branch no longer re-reads devices_revoked/seats_released with -> (JSON numbers); a replay would return strings where the first call returned numbers';
  END IF;

  -- --- C8. 0007 IS INTACT. The carried body delegates its entire owner rule for
  -- the designation clear to 0007's guard. If the trigger were dropped or
  -- disabled, every D-f refusal in the body would still read correctly and
  -- enforce nothing.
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
      '0009 assertion failed: 0007''s SD-60 guard trigger on public.devices is missing, disabled, or rebound; member_revoke delegates its owner rule to it';
  END IF;

  IF to_regclass('public.devices_one_live_writer_per_org') IS NULL THEN
    RAISE EXCEPTION
      '0009 assertion failed: 0007''s SD-44 partial unique index is gone; deviation D-c''s "a flag on a revoked row is not a uniqueness conflict" argument rests on it being partial on revoked_at IS NULL';
  END IF;

  IF NOT has_function_privilege('authenticated', to_regprocedure('sync_authz.is_org_owner(uuid)'), 'EXECUTE') THEN
    RAISE EXCEPTION
      '0009 assertion failed: authenticated lost EXECUTE on sync_authz.is_org_owner — 0007''s RESTRICTIVE policy evaluates it as the querying role and every client UPDATE on devices would fail with permission denied instead of the intended 0-row denial';
  END IF;

  -- --- C9. 0009 CHANGED NOTHING ABOUT THE GRANT POSTURE IT INHERITS. A
  -- migration that quietly widened either of these would pass every assertion
  -- above and still be the defect: `devices` write access is denied at the grant
  -- layer precisely so revocation can only happen through this RPC, and a
  -- client-writable audit trail is not an audit trail.
  IF has_table_privilege('authenticated', 'public.devices', 'INSERT')
     OR has_table_privilege('authenticated', 'public.devices', 'DELETE')
     OR has_table_privilege('authenticated', 'public.devices', 'UPDATE') THEN
    RAISE EXCEPTION
      '0009 assertion failed: authenticated holds table-level INSERT/UPDATE/DELETE on public.devices';
  END IF;

  IF has_table_privilege('authenticated', 'public.activity_log', 'INSERT')
     OR has_table_privilege('authenticated', 'public.activity_log', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.activity_log', 'DELETE') THEN
    RAISE EXCEPTION
      '0009 assertion failed: authenticated holds a write privilege on public.activity_log — every audit row in this stream is written by a DEFINER body';
  END IF;

  -- --- C10. THE SYNC-18 IDEMPOTENCY INDEX STILL EXISTS. Same reason 0008
  -- asserted it: without it the replay check still works and simply gets slower,
  -- and "still works" must not quietly become the plan.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'public.activity_log'::regclass
      AND c.relname = 'activity_log_idempotency_key_idx'
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%idempotency_key%'
  ) THEN
    RAISE EXCEPTION
      '0009 assertion failed: index public.activity_log_idempotency_key_idx is absent or does not reference idempotency_key';
  END IF;

  -- --- C11. DEVIATION D-b LANDED. The catalog comment is where a future reader
  -- learns what the counter means; a COMMENT statement that silently failed to
  -- apply would leave the old meaning documented against the new behaviour.
  v_comment := obj_description(to_regprocedure('public.member_revoke(uuid, uuid)')::oid, 'pg_proc');
  IF v_comment IS NULL OR v_comment NOT LIKE '%0009:%' THEN
    RAISE EXCEPTION
      '0009 assertion failed: the member_revoke function comment does not carry the 0009 correction (deviation D-b did not apply)';
  END IF;
END
$$;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0009 cannot discharge)
--
-- 1. THE INFLATED AUDIT ROWS ARE PERMANENT. Restated here because it is the
--    single most likely thing for a later reader to try to "finish": any
--    `member.revoke` row written before this apply keeps its recorded
--    `devices_revoked`, and an idempotent replay of that admission keeps
--    returning it. That is correct on both counts — audit history is immutable,
--    and the replay branch's contract is the FIRST call's recorded outcome
--    verbatim. If the owner ever wants those rows contextualised, the sanctioned
--    shape is a READ-SIDE annotation (a view, a report footnote, a probe like
--    H2 in the companion file), never an UPDATE on `activity_log`.
--
-- 2. THE CLIENT STILL DISPLAYS WHATEVER THE SERVER SENDS. `electron/v2/team/
--    cloud-rpc.js` maps `devices_revoked` to `devicesRevoked` and passes it up.
--    After this apply the number it shows for a NEW revocation is true; for a
--    replay of an OLD one it is the recorded number. Nothing in this file
--    changes the client, and nothing in this file should: if the surface ever
--    needs to distinguish "this call revoked N" from "this admission was
--    recorded as N", that is a renderer/IPC decision with its own unit.
--
-- 3. STALE DESIGNATIONS ON ALREADY-REVOKED DEVICES REMAIN 0008 FORWARD-CARRY
--    ITEM 3, AND ARE NOW SLIGHTLY LESS LIKELY TO BE SWEPT BY ACCIDENT
--    (deviation D-c). 0008 §2 warns about such rows, its probe R1 re-checks
--    them, and the remedy is unchanged and unaffected: the OWNER calls
--    `public.device_revoke(org_id, device_id)` on each named row from an
--    authenticated session. This file neither creates nor widens that condition;
--    it removes an accidental side effect that used to clear some of those rows
--    while reporting the wrong number for doing it. The condition stays OPEN
--    until 0008's probe R1 is clean.
--
-- 4. THE DEFECT CLASS WAS SURVEYED IN THE SOURCE, AND DOES NOT RECUR — BUT THE
--    SURVEY WAS OF FILES, NOT OF THE DEPLOYED CATALOG. The class is
--    "GET DIAGNOSTICS after an UPDATE whose predicate is wider than the
--    transition being counted". The applied stream 0001-0008 contains exactly
--    FOUR `GET DIAGNOSTICS` sites, and the other three already filter to real
--    transitions:
--
--      0005 `push_ingest_batch` → v_touched   … AND o.superseded_by IS DISTINCT
--                                                  FROM v_successor   — filtered
--      0008 `device_set_writer` → v_cleared   … AND evidence_writer_at IS NOT
--                                                  NULL               — filtered
--      0008 `member_revoke`     → v_seats     … AND released_at IS NULL — filtered
--      0008 `member_revoke`     → v_devices   … UNFILTERED — THIS FILE
--
--    So 0009 fixes the only instance, and no sweep is owed. What IS owed is the
--    same check against the LIVE catalog rather than against these files: the
--    survey above was read from source, and only `member_revoke`'s deployed body
--    was interrogated with `pg_get_functiondef` and confirmed byte-identical to
--    its migration. Probe D1 in the companion file prints the deployed roster so
--    the director can close that gap in one read at the gate. Nothing else in
--    this stream is touched by 0009 either way — an unproven sweep inside a
--    migration is a set of unreviewed changes wearing a fix's clothing.
--
-- 5. ADVISORS. Supabase's database and security advisors run only against a live
--    project. Run them after this lands, as 0008 forward-carry item 11 asks.
-- ===========================================================================
