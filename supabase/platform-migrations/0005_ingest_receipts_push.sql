-- Team Platform cloud foundation — migration 0005 (ingest receipts + push RPC).
--
-- Scope: INTERNAL-OPERATIONAL-PLAN §2.5 items 4-5 (BINDING), the cloud half of
-- Stage 2.12. It discharges 0004's FORWARD-CARRY REGISTER items 2 (INGEST RPC)
-- and 3 (REVISION ALLOCATION, D1), and 0003's register entry for
-- `ingest_receipts`.
--
-- LOCAL CANDIDATE. Never applied to any live project by this unit, and this
-- file authorizes no apply. Forward-only: 0001, 0002, 0003 and 0004 are
-- untouched (not one byte), per the never-rewrite-an-applied-file rule in this
-- directory's README. Same disjoint-stream rule as 0001-0004: never co-applied
-- with supabase/legacy-mesh-migrations/**, never referenced by FK.
--
-- Additive + idempotent (Law 3), in the exact shape 0004 established: CREATE
-- TABLE / INDEX use IF NOT EXISTS, functions use CREATE OR REPLACE, policies and
-- triggers are DROP IF EXISTS + CREATE, GRANT/REVOKE are naturally idempotent,
-- and every safety-critical property is READ BACK OUT OF THE CATALOG at the
-- bottom so a pre-existing incompatible object ABORTS the migration instead of
-- being silently accepted.
--
-- =============================================================================
-- BATCH SHAPE — WHY AN ARRAY ARGUMENT WITH PER-OP SAVEPOINT ISOLATION
-- =============================================================================
--
-- §2.5 item 4 fixes the per-op semantics (check-or-insert receipt -> replay ->
-- apply -> allocate rev -> persist -> return) but leaves the call shape open.
-- This file takes ONE jsonb array of operations per call, and gives each
-- operation its own PL/pgSQL exception block (an implicit SAVEPOINT), because:
--
--   * PER-OP ATOMICITY IS MANDATORY and a subtransaction is exactly it. Apply,
--     revision allocation and receipt insertion for one op live in ONE scope;
--     if any of them raises, the whole op is undone — no half-applied row, no
--     receipt for work that did not commit, no revision burned on a row that
--     does not exist.
--   * ONE BAD OP MUST NOT DISCARD A GOOD BATCH. A device drains a mixed batch;
--     a single refused operation (a payload the cloud schema rejects) would
--     otherwise roll back every operation that already succeeded, and the
--     transport would re-send them forever. Per-op isolation makes the refusal
--     local and the successes durable.
--   * RESULTS ARE UNAMBIGUOUS BY CONSTRUCTION. Every element of the returned
--     `results` array echoes its own `op_id`, so the client maps outcomes by
--     identity and never by position. A missing op_id is an ENVELOPE refusal
--     (the whole call raises), never a silently-dropped result.
--   * ONE ROUND TRIP. The alternative — one RPC call per operation — is
--     equally correct and strictly slower over a WAN; nothing in §2.5 asks for
--     it, and the receipt is what makes both shapes replay-safe.
--
-- FAILURES ARE NOT RECEIPTED. A receipt records a COMMITTED APPLICATION and
-- nothing else. A refused op leaves no receipt, so a corrected retry can still
-- succeed; receipting failures would make every transient refusal permanent.
--
-- TWO REFUSAL LEVELS, deliberately distinct:
--   ENVELOPE (RAISE, the whole call fails)  — no device session, missing/absent
--     org, caller not entitled, caller not an evidence writer, unsupported
--     payload schema version, `p_ops` not an array, batch over the cap, an op
--     with no `op_id`. Every one of these means the CALL is malformed or
--     unauthorized, so there is no per-op result that could honestly be
--     returned.
--   PER-OP (`ok: false` + a typed `error_code`) — allowlist violations, payload
--     defects, a `local_only` row, an unresolvable local reference, a row RLS
--     does not admit, and any adapter failure. These are properties of ONE
--     operation, and the client's retry/dead-letter accounting is per-operation.
--
-- =============================================================================
-- SECURITY POSTURE (§2.5 item 5, transcribed)
-- =============================================================================
--
-- 1. `public.push_ingest_batch` is SECURITY INVOKER. It runs as the calling
--    role, so ROW LEVEL SECURITY filters every statement it issues directly:
--    the receipt probe and insert on `public.ingest_receipts`, the
--    (org_id, sync_id) reference resolution on `public.observations`, and the
--    supersession UPDATE. A cross-org op therefore returns zero rows at the
--    POLICY layer even before the function's own entitlement check is reached.
--    The catalog assertion at the bottom FAILS the migration if a later edit
--    flips it to SECURITY DEFINER.
-- 2. RLS IS NOT SUFFICIENT ALONE, so the function also carries a HARD-CODED
--    table/operation allowlist: table `observations`, operations `insert` and
--    `update_superseded_by`, written as literals in the function body and
--    consuming NOTHING from the client. A client-supplied table or op name is
--    only ever COMPARED against those literals; it never reaches a statement.
--
--    WHY AN ALLOWLIST AND NOT A COPY OF THE DENYLIST. This mirrors
--    electron/v2/sync/never-publish.js, whose publishable set is exactly
--    ['observations'] and whose op vocabulary is exactly the two kinds
--    electron/v2/write-models/observations.js enqueues. 0004 states the binding
--    rule that the sync denylist "is NOT re-typed as an enforcement artifact
--    anywhere in this stream" because "a copied denylist drifts silently", and
--    that rule is honoured here: NO denylist is transcribed. A positive
--    allowlist of one table is strictly stronger than any denylist — every
--    denylisted relation is refused by the same comparison that refuses a
--    relation nobody has invented yet — and it cannot drift, because widening
--    it requires editing this line.
-- 3. PAYLOAD SCHEMA VERSION is validated as an envelope argument. One device
--    runs one build, so a batch carries one payload schema version; validating
--    it once per call is the same guarantee as validating it per op, stated
--    where a mismatch can still refuse the whole call cleanly.
-- 4. PER-TABLE/OP ADAPTERS, NO UNCONSTRAINED DYNAMIC SQL. Each (table, op) pair
--    has its own hand-written statement block. The function body contains no
--    EXECUTE at all, and the assertion block below refuses the migration if a
--    later edit introduces one.
-- 5. EXPLICIT EXECUTE, granted only to `authenticated`, revoked from PUBLIC and
--    `anon`, using 0004's R4 reset shape (revoke from `authenticated` FIRST,
--    with CASCADE, so a hand-made grant option cannot survive an application)
--    and asserted from has_function_privilege afterwards.
-- 6. REPLAY RETURNS THE STORED RESULT. The receipt's `result_json` is returned
--    VERBATIM; the envelope adds `replayed: true` around it so the client can
--    see that nothing was applied this time, without the stored bytes changing.
--
-- =============================================================================
-- RECONCILIATION WITH 0004 (a frozen accepted file — not one byte is edited)
-- =============================================================================
--
-- 0004 removes INSERT on `public.observations` from every client role and grants
-- UPDATE on exactly four columns (superseded_by, sync_updated_at, deleted_at,
-- sync_eligibility). A SECURITY INVOKER RPC running as `authenticated`
-- therefore cannot INSERT an observation and cannot write `server_rev`.
-- Rather than add either privilege — both would WEAKEN 0004's F1 closure and
-- the second would hand a client the pull cursor's ordering — this file adds
-- NO grant and NO policy on `public.observations` at all:
--
--   * INSERT goes through `public.publish_observation`, 0004's own SECURITY
--     DEFINER write gateway, which already holds EXECUTE for `authenticated`
--     and already stamps provenance from the device session. The insert adapter
--     is a call to it, so every F1/F2/F3 guarantee applies unchanged and no
--     second write door is created.
--   * `server_rev` is assigned by a BEFORE INSERT OR UPDATE trigger on
--     `public.observations` (below). A trigger assigns to NEW without the
--     column appearing in the statement, so no column-level privilege is needed
--     and none is granted: `authenticated` still cannot write `server_rev`
--     through any statement it can issue. The assertion block PROVES that
--     (has_column_privilege on server_rev must stay false) and re-proves 0004's
--     "no client role holds INSERT" after this migration.
--   * The supersession UPDATE uses only `superseded_by` and `sync_updated_at`,
--     which 0004 already grants, under 0004's existing UPDATE policy.
--
-- So the additive-objects budget is spent entirely on objects 0005 OWNS:
-- `public.ingest_receipts` (its own RLS + policies + grants), the private
-- `sync_ingest` schema (no grants to any client role), and the RPC's own
-- EXECUTE grant. Nothing 0004 created is re-granted, re-policied or relaxed.
--
-- =============================================================================
-- CONSTRAINTS INHERITED FROM 0004 (violating any is a defect)
-- =============================================================================
--
--   * `dedup_key` IS OPAQUE. This file NEVER re-derives it. The insert adapter
--     forwards the client's key byte-for-byte into 0004's gateway, and 0004's
--     shape CHECK is the only thing that inspects it. No component of the
--     Option A recipe is recomputed, compared or repaired here.
--   * `sync_eligibility = 'eligible'` IS A CHECK. A `local_only` row in the
--     cloud is a contradiction, so it is REFUSED with a typed per-op error
--     (E_INGEST_LOCAL_ONLY_REFUSED) BEFORE any statement runs — never inserted
--     and never quietly rewritten to 'eligible'. An absent value defaults to
--     'eligible' (that is what a publishable row means); any OTHER vocabulary
--     term is refused as an unknown, because silently mapping it would settle a
--     vocabulary §2.10 step 12 leaves to the local side.
--   * `source_row_ref` PASSES THROUGH OPAQUELY (register M2 is UNRULED —
--     director ruling, overnight lane 2026-08-04: M2 stays OPEN). The adapter
--     forwards `payload->>'source_row_ref'` with no normalization: a JSON null
--     and an absent field both become SQL NULL, and a present string is
--     forwarded verbatim, empty string included. No default is invented, no
--     derivation is applied, and this file adds no constraint, index or
--     uniqueness touching the locator — 0004's own M2 assertions still pass
--     after 0005, which the test file proves by re-applying 0004.
--   * SUPERSESSION RESPECTS THE LIVE-CELL INDEX. See "THE §8.5 STATEMENT ORDER,
--     IN THE CLOUD" below.
--   * `(org_id, sync_id)` IS THE ENVELOPE REPLAY GUARD and this file uses it as
--     0004 intended: as the EQUALITY PROBE that maps a device-minted local id
--     to its cloud row. It is not weakened, widened or duplicated.
--   * D3 — no column literally named `rev` is created by this file, on any
--     table, and the assertion block aborts if one exists on either new table.
--
-- =============================================================================
-- THE §8.5 STATEMENT ORDER, IN THE CLOUD
-- =============================================================================
--
-- The device's write model performs contract §8.5 step 3 locally and enqueues
-- the two operations that describe it: an `insert` of the new row IN ITS FINAL
-- STATE, then an `update_superseded_by` naming the incumbent (child gated on
-- the parent's ack, so the insert always lands first).
--
-- Replaying that pair naively breaks the ratified live-cell index: the payload's
-- `superseded_by` is NULL (the new row ended up live locally) and the cloud
-- incumbent is also live, so a plain INSERT would put TWO live rows in one
-- (org_id, dedup_key) cell and trip `observations_live_cell`. §8.5 step 3 exists
-- for exactly this and is transcribed here — it is a STATEMENT ORDER, not a
-- conflict decision:
--
--   (a) the INSERT adapter, when the payload names no predecessor but the cell
--       already holds a live row, inserts the new row SUBORDINATE to that
--       incumbent. Exactly one live row exists at every uniqueness check.
--   (b) the UPDATE adapter points the incumbent at the new row (the ordinary
--       forward move; the cell is transiently 2-cycled with no live row).
--   (c) the UPDATE adapter then clears the new row's pointer, but ONLY when the
--       new row currently points back at the incumbent — precisely 0004's R1
--       legal-promotion state. The new row becomes the live head.
--
-- Steps (b) and (c) share one operation scope, so a cell is never left in the
-- transient no-live-row state by a committed operation.
--
-- NO TIE-BREAK IS ENCODED, and none may be. When a payload names no predecessor
-- and a live row is already present, arriving SUBORDINATE is v1.3 §2.6 step 5's
-- own fail-safe default ("do not implement an automatic tie-break") — the
-- incumbent stays live, the competitor is stored durably, and the ordering is
-- reversible the moment §8.2 is ruled. This file consults no clock and compares
-- no quality rank, exactly as 0004 does not.
--
-- SINGLE-WRITER SCOPE, stated rather than papered over. The owner ruling makes
-- evidence publication admin-writer-only, so one device publishes a given cell
-- and the pair above replays deterministically. Two devices racing the same cell
-- can leave a competitor stored subordinate under a foreign incumbent; that is
-- the fail-safe outcome, not a merge, and resolving it needs the §8.2 tie-break
-- that is still owner-open. Nothing here silently resolves it.
--
-- =============================================================================
-- WHAT THIS FILE DELIBERATELY DOES NOT CREATE
--   * the PULL CURSOR (2.13). `server_rev` is allocated and stamped here;
--     paging below a commit-order watermark is the next unit's, and this file
--     adds no cursor table, no pull function and no echo-suppression read.
--   * any local-side artifact. The device's outbox, dead-letter surface and
--     transport live in electron/v2/sync/**; this file knows nothing about them
--     beyond the shape of the operation they hand it.
--   * a second write door into `public.observations`. The insert adapter calls
--     0004's gateway; it does not re-implement it.
--   * any resolution of register M2 or the §8.2 equal-quality tie-break.
--   * artist-level read narrowing (still 0004's register item 4, still blocked
--     on `account_links`).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Preconditions (fail-closed). 0005 is meaningless without 0004's table,
-- gateway and authorization helpers: without them the adapters would have
-- nothing to call and the receipt table would reference a relation that does
-- not exist.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      'migration 0005 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  IF to_regclass('public.observations') IS NULL THEN
    RAISE EXCEPTION
      'migration 0005 precondition failed: public.observations is absent (apply 0004 first)';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.observations'::regclass
      AND a.attname = 'server_rev'
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION
      'migration 0005 precondition failed: public.observations.server_rev is absent (apply 0004 first)';
  END IF;

  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'sync_authz.is_entitled(uuid)',
      'sync_authz.is_evidence_writer(uuid)',
      'sync_authz.session_install_id()',
      'public.publish_observation(uuid, uuid, text, integer, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text, bigint, bigint, text, text, text, text, double precision, text, uuid, text)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0005 precondition failed: % is absent (apply 0003 and 0004 first)', missing;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 1. The private ingest machinery schema.
--
-- `sync_ingest` holds state that belongs to the SINK and to no tenant: the
-- per-org revision counter and the functions that touch it. No client role is
-- granted USAGE on it, so nothing inside can be named — let alone called or
-- read — from a PostgREST request. Compare `sync_authz` (0003), which holds
-- predicates clients legitimately evaluate; this schema holds machinery they
-- must never reach.
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS sync_ingest;

COMMENT ON SCHEMA sync_ingest IS
  'Private ingest machinery for Stage 2.12: the per-org commit-ordered revision counter and the SECURITY DEFINER functions that maintain it. No client role holds USAGE; every object here is reachable only from a trigger or from a function owned by the migration role.';

-- D1 (0004 §"D1"), discharged. The counter is a ROW PER ORG, and allocation
-- takes a row lock on it, so writers to one org serialize: the order in which
-- revisions are handed out is the order in which those transactions commit for
-- that org. Orgs never contend with each other — a lock on org A's row blocks
-- nobody writing org B.
--
-- NOT A SEQUENCE, deliberately. A PostgreSQL sequence is non-transactional: it
-- does not roll back, it hands out values out of commit order under concurrency,
-- and it is global rather than per-org. Every one of those is the D1 defect the
-- plan names ("a local counter or a wall-clock value as a pull cursor is the D1
-- defect itself"). A locked counter row is transactional in all three respects:
-- a rolled-back operation returns its number, and a committed one is strictly
-- greater than every number already committed for that org.
CREATE TABLE IF NOT EXISTS sync_ingest.org_server_rev (
  org_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  last_server_rev bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_server_rev_nonnegative CHECK (last_server_rev >= 0)
);

COMMENT ON TABLE sync_ingest.org_server_rev IS
  'D1: the per-org, commit-ordered revision counter. One row per org, locked FOR UPDATE inside the ingest transaction, so revision assignment order equals commit order for that org. Never a sequence (non-transactional), never a clock.';
COMMENT ON COLUMN sync_ingest.org_server_rev.last_server_rev IS
  'The highest server revision handed out for this org. D3: this column is not named rev, and neither is any column on public.observations — local_rev and server_rev stay distinct.';

CREATE OR REPLACE FUNCTION sync_ingest.allocate_server_rev(p_org_id uuid)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_seen bigint;
  v_rev bigint;
BEGIN
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'server_rev allocation refused: org_id is required';
  END IF;

  -- Take the org's counter row under a row lock, creating it on first use. The
  -- loop closes the create/lock race: two sessions allocating the FIRST
  -- revision for a new org both fall through to the INSERT, one wins, the
  -- loser catches unique_violation and comes back around to lock the winner's
  -- row. The lock is held until commit either way.
  LOOP
    SELECT c.last_server_rev INTO v_seen
    FROM sync_ingest.org_server_rev c
    WHERE c.org_id = p_org_id
    FOR UPDATE;

    EXIT WHEN FOUND;

    BEGIN
      INSERT INTO sync_ingest.org_server_rev (org_id, last_server_rev)
      VALUES (p_org_id, 0);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Another session created the counter first; loop and take its lock.
      NULL;
    END;
  END LOOP;

  UPDATE sync_ingest.org_server_rev c
     SET last_server_rev = c.last_server_rev + 1,
         updated_at = pg_catalog.now()
   WHERE c.org_id = p_org_id
  RETURNING c.last_server_rev INTO v_rev;

  RETURN v_rev;
END
$$;

COMMENT ON FUNCTION sync_ingest.allocate_server_rev(uuid) IS
  'D1: allocate the next per-org server revision inside the CALLER''s transaction, holding the org counter row locked until that transaction commits. Assignment order therefore equals commit order per org. Rolled back with its transaction — a refused operation burns no revision.';

-- ---------------------------------------------------------------------------
-- 2. server_rev is STAMPED BY THE TABLE, not by a statement.
--
-- 0004 left `server_rev` nullable and created no sequence, default or trigger
-- for it, because 2.12 did not exist. This is 2.12, so the allocation lands
-- here — as a row-level binding, in the same doctrine as 0004's own refusal
-- guards: a future write path that forgets to allocate is corrected by the
-- table rather than by convention.
--
-- WHY A TRIGGER RATHER THAN AN ASSIGNMENT IN THE RPC. A trigger assigns to NEW
-- without the column ever appearing in a statement's column list, so no client
-- role needs — or is given — INSERT or UPDATE privilege on `server_rev`. The
-- assertion block below proves that privilege is still absent after this
-- migration. Assigning it from the RPC instead would have required granting
-- UPDATE (server_rev) to `authenticated`, which hands a client the ability to
-- rewrite the pull cursor's ordering directly.
--
-- The assignment is UNCONDITIONAL and overwrites whatever arrived: the revision
-- is server-assigned by definition, so a payload that names one is ignored, not
-- honoured. Every UPDATE allocates a fresh revision too — an envelope mutation
-- (a supersession link, a tombstone instant) is a change a puller must see, and
-- a cursor that only advanced on INSERT would silently hide it.
--
-- Trigger NAME is load-bearing: BEFORE triggers fire in alphabetical order, and
-- `observations_zz_server_rev_stamp` sorts after both of 0004's guards
-- (`observations_insert_guard`, `observations_supersession_guard`), so a refused
-- write never reaches the allocator. (Correctness does not depend on it — the
-- allocation is transactional and a refusal rolls it back — but burning a
-- revision on a write that was always going to fail is avoidable noise.)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_ingest.observations_stamp_server_rev()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.server_rev := sync_ingest.allocate_server_rev(NEW.org_id);
  RETURN NEW;
END
$$;

COMMENT ON FUNCTION sync_ingest.observations_stamp_server_rev() IS
  'D1 row-level binding: stamps public.observations.server_rev from the per-org commit-ordered counter on every INSERT and every UPDATE. Server-assigned by definition — a payload-supplied value is overwritten, and no client role holds the privilege to write the column through a statement.';

DROP TRIGGER IF EXISTS observations_zz_server_rev_stamp ON public.observations;
CREATE TRIGGER observations_zz_server_rev_stamp
  BEFORE INSERT OR UPDATE ON public.observations
  FOR EACH ROW EXECUTE FUNCTION sync_ingest.observations_stamp_server_rev();

-- ---------------------------------------------------------------------------
-- 3. public.ingest_receipts — the server-side idempotency record (§2.5 item 4).
--
-- APPEND-ONLY, and enforced as such: UPDATE and DELETE are granted to nobody
-- and carry no policy, so a receipt's stored result is the authoritative answer
-- for its operation forever. That is the whole point — a committed-but-
-- response-lost push retried later must return the ORIGINAL result, not a
-- recomputed one.
--
-- UNIQUE (org_id, op_id) is the idempotency key AND the concurrency control: two
-- sessions racing the same operation both apply, one commits its receipt, the
-- other's insert raises unique_violation, its subtransaction rolls its apply
-- back, and it returns the winner's stored result. Nothing is applied twice.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ingest_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,

  -- The device's own operation identity (electron/v2/sync/outbox.js's
  -- `outop1:` + sha256 digest). OPAQUE here: this schema never derives it,
  -- parses it or asserts a prefix — the same discipline 0004 applies to
  -- `dedup_key`. It is compared for equality and nothing else.
  op_id text NOT NULL,

  table_name text NOT NULL,
  op_kind text NOT NULL,
  schema_version integer NOT NULL,

  -- The device-minted client UUID the operation named, kept so a receipt can be
  -- read back against the envelope without re-parsing `result_json`.
  sync_id uuid,

  -- The cloud row the operation touched.
  -- NO ACTION (the default) rather than RESTRICT: an org deletion cascades to
  -- BOTH observations and receipts in one statement, and RESTRICT is checked
  -- immediately (so it would refuse a delete whose referencing row is being
  -- removed by the same statement) while NO ACTION is checked at end of
  -- statement, by which time both rows are gone.
  observation_id uuid REFERENCES public.observations(id),
  server_rev bigint,

  -- THE AUTHORITATIVE PER-OP RESULT. Returned verbatim on every replay.
  result_json jsonb NOT NULL,

  -- Stamped from the device session by the row guard below, never submitted.
  origin_install_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT ingest_receipts_op_id_nonempty CHECK (op_id <> ''),

  -- The allowlist, stated a second time as DATA-AT-REST. The RPC refuses a
  -- non-allowlisted operation before it reaches a statement; this CHECK means
  -- a receipt asserting one cannot exist even if some future path forgets.
  CONSTRAINT ingest_receipts_table_allowlist CHECK (table_name = 'observations'),
  CONSTRAINT ingest_receipts_op_allowlist
    CHECK (op_kind IN ('insert', 'update_superseded_by')),

  CONSTRAINT ingest_receipts_result_is_object
    CHECK (jsonb_typeof(result_json) = 'object'),
  CONSTRAINT ingest_receipts_schema_version_positive CHECK (schema_version >= 1)
);

-- §2.5 item 4's UNIQUE (org_id, op_id), verbatim. Its exact columns, order,
-- uniqueness and non-partiality are asserted from the catalog below.
CREATE UNIQUE INDEX IF NOT EXISTS ingest_receipts_org_op_uniq
  ON public.ingest_receipts (org_id, op_id);

CREATE INDEX IF NOT EXISTS ingest_receipts_org_rev_idx
  ON public.ingest_receipts (org_id, server_rev);

COMMENT ON TABLE public.ingest_receipts IS
  'Server-side idempotency for the Stage 2.12 push (INTERNAL-OPERATIONAL-PLAN §2.5 item 4). One row per committed operation, UNIQUE (org_id, op_id), append-only: no client role holds UPDATE or DELETE and no policy grants either. A retried push finds its receipt and receives the ORIGINAL stored result; nothing is applied twice.';
COMMENT ON COLUMN public.ingest_receipts.op_id IS
  'The device-minted outbox operation identity. Opaque: compared for equality, never derived or parsed here.';
COMMENT ON COLUMN public.ingest_receipts.result_json IS
  'The authoritative per-operation result, returned VERBATIM on every replay. Immutable in practice because the table carries no UPDATE privilege and no UPDATE policy.';
COMMENT ON COLUMN public.ingest_receipts.origin_install_id IS
  'The publishing device, bound to the §D session context by the row guard. Never accepted from a payload: the RPC exposes no argument for it.';

-- Row-level binding for receipts, in 0004's shape: refusal-only, so the
-- provenance rule holds for EVERY write path rather than for one function.
-- The observation cross-check is what stops a forged receipt from being cheap:
-- a receipt may only name a row that exists IN ITS OWN ORG, so fabricating one
-- requires first publishing a real row through the gateway.
CREATE OR REPLACE FUNCTION sync_ingest.ingest_receipts_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session uuid;
  v_found boolean;
BEGIN
  v_session := sync_authz.session_install_id();

  IF v_session IS NULL THEN
    RAISE EXCEPTION
      'ingest receipt refused: no authorized device session (app.install_id is unset)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.origin_install_id IS DISTINCT FROM v_session THEN
    RAISE EXCEPTION
      'ingest receipt refused: origin_install_id (%) is not the authorized device context of this session (%)',
      NEW.origin_install_id, v_session
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT sync_authz.is_evidence_writer(NEW.org_id) THEN
    RAISE EXCEPTION
      'ingest receipt refused: the session device is not an evidence writer for this org (§D)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.observation_id IS NOT NULL THEN
    SELECT true INTO v_found
    FROM public.observations o
    WHERE o.id = NEW.observation_id AND o.org_id = NEW.org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION
        'ingest receipt refused: observation_id % is not a row of org %',
        NEW.observation_id, NEW.org_id;
    END IF;
  END IF;

  RETURN NEW;
END
$$;

COMMENT ON FUNCTION sync_ingest.ingest_receipts_guard() IS
  'Row-level binding for public.ingest_receipts, mirroring 0004''s observations_insert_guard: a device session must exist, origin_install_id must equal it, the device must be an evidence writer, and any named observation must belong to the receipt''s own org. Refusal-only — it assigns to nothing.';

DROP TRIGGER IF EXISTS ingest_receipts_guard ON public.ingest_receipts;
CREATE TRIGGER ingest_receipts_guard
  BEFORE INSERT ON public.ingest_receipts
  FOR EACH ROW EXECUTE FUNCTION sync_ingest.ingest_receipts_guard();

-- ---------------------------------------------------------------------------
-- 4. RLS + policies on the receipt table (0003's two-layer denial).
--
-- SELECT is ordinary entitlement. INSERT carries the writer predicate and the
-- origin binding, matching 0004's observations INSERT policy term for term.
-- There is deliberately NO update policy and NO delete policy: a receipt is
-- append-only, and the absence of the policy is the second layer behind the
-- absence of the privilege.
-- ---------------------------------------------------------------------------
ALTER TABLE public.ingest_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ingest_receipts_select_entitled ON public.ingest_receipts;
CREATE POLICY ingest_receipts_select_entitled ON public.ingest_receipts
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

DROP POLICY IF EXISTS ingest_receipts_insert_writer ON public.ingest_receipts;
CREATE POLICY ingest_receipts_insert_writer ON public.ingest_receipts
  FOR INSERT TO authenticated
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_evidence_writer(org_id)
    AND origin_install_id = sync_authz.session_install_id()
  );

-- ---------------------------------------------------------------------------
-- 5. public.push_ingest_batch — the 2.12 ingest RPC.
--
-- One jsonb array in, one jsonb envelope out. SECURITY INVOKER, empty
-- search_path, hard-coded allowlist, per-table/op adapters, no dynamic SQL.
--
-- ARGUMENTS
--   p_org_id         the org every operation in the batch belongs to.
--   p_install_id     the §D device context. Set as the function's FIRST ACT
--                    with set_config(..., true) — 0003 forward-carry register
--                    item 2, and the other end of the convention 0004's
--                    gateway reads.
--   p_schema_version the payload schema version (exactly 1 today).
--   p_ops            the operations, described below.
--
-- OPERATION SHAPE (every field named here is read, nothing else is):
--   {
--     "op_id":      "<device outbox operation id>",   -- required, opaque
--     "table":      "observations",                   -- allowlist literal
--     "op":         "insert" | "update_superseded_by",
--     "sync_id":    "<device-minted uuid>",           -- insert only
--     "local_rev":  <bigint>,                         -- insert only
--     "sync_origin":"<text>",                         -- insert only
--     "payload":    { ...the device row... }
--   }
--
-- COLUMN MAPPING, stated once. The local row carries columns the cloud shape
-- does not have (`subject_id`, `platform_key`, `import_run_id`,
-- `supersedes_tombstone`, `synced_at`, `created_at`, and the local `id`), and
-- they are DROPPED, not smuggled into an unrelated column. `subject_type` maps
-- to `subject_kind` — the same concept under 0004's name. The local `id` is
-- carried as `sync_id`, which is exactly what 0004 reserves it for.
--
-- RESULT ENVELOPE:
--   { "schema_version": 1,
--     "org_id": "<uuid>",
--     "results": [ { "op_id": ..., "ok": true,  "replayed": <bool>,
--                    "result": { ...stored... } },
--                  { "op_id": ..., "ok": false, "replayed": false,
--                    "error_code": "E_INGEST_...", "error_message": "...",
--                    "sqlstate": "..." } ] }
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_ingest_batch(
  p_org_id uuid,
  p_install_id uuid,
  p_schema_version integer,
  p_ops jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_install uuid;
  v_op jsonb;
  v_payload jsonb;
  v_op_id text;
  v_table text;
  v_kind text;
  v_code text;
  v_results jsonb := '[]'::jsonb;
  v_stored jsonb;
  v_result jsonb;
  v_message text;
  v_sqlstate text;
  v_sync_id uuid;
  v_local_rev bigint;
  v_sync_origin text;
  v_eligibility text;
  v_local_ref uuid;
  v_predecessor uuid;
  v_row_id uuid;
  v_server_rev bigint;
  v_target uuid;
  v_successor uuid;
  v_probe uuid;
  v_touched integer;
BEGIN
  -- ---- THE FIRST ACT: establish the §D device session.
  --
  -- This is 0003's own prescription for THIS function, transcribed from its
  -- forward-carry register item 2 ("INGEST RPC (2.12). `p_install_id`
  -- argument; `set_config('app.install_id', p_install_id, true)` as its first
  -- act; the typed `not_evidence_writer` error"). It is the same convention
  -- 0004 reads, from the other end: 0004's gateway CONSUMES the transaction-
  -- local GUC and refuses when it is unset, and this RPC is the caller that
  -- sets it. No third mechanism is invented — there is exactly one device
  -- context, `app.install_id`, and exactly one normalizer for it,
  -- sync_authz.session_install_id().
  --
  -- `true` is load-bearing: the setting is TRANSACTION-LOCAL, so it cannot
  -- leak into the next request on a pooled connection.
  --
  -- Naming a device buys no authority. The predicate below resolves the id
  -- against `public.devices` — non-revoked, evidence-flagged, belonging to the
  -- calling member — so a caller can only successfully name a device that is
  -- already its own.
  IF p_install_id IS NULL THEN
    RAISE EXCEPTION
      'push_ingest_batch refused: p_install_id is required (§D device context)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);

  -- Read it back through the SAME normalizer 0004's gateway and 0003's writer
  -- predicate use, so this function and the table guards can never disagree
  -- about which device is publishing.
  v_install := sync_authz.session_install_id();
  IF v_install IS NULL OR v_install IS DISTINCT FROM p_install_id THEN
    RAISE EXCEPTION
      'push_ingest_batch refused: no authorized device session (app.install_id did not resolve to %)',
      p_install_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'push_ingest_batch refused: p_org_id is required';
  END IF;

  -- ---- ENVELOPE GATE 2: payload schema version.
  IF p_schema_version IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION
      'push_ingest_batch refused: unsupported payload schema version % (this RPC accepts exactly 1)',
      coalesce(p_schema_version::text, 'NULL')
      USING ERRCODE = 'feature_not_supported';
  END IF;

  -- ---- ENVELOPE GATE 3: entitlement + writer predicate. RLS would already
  -- filter every row of a foreign org to zero; this states the same rule where
  -- it can refuse loudly instead of returning an empty result set.
  IF NOT sync_authz.is_entitled(p_org_id) THEN
    RAISE EXCEPTION
      'push_ingest_batch refused: caller is not an entitled member of this org'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- 0003 register item 2's TYPED refusal, spelled with a stable token a client
  -- and a test can match on without parsing prose.
  IF NOT sync_authz.is_evidence_writer(p_org_id) THEN
    RAISE EXCEPTION
      'push_ingest_batch refused: not_evidence_writer — device % is not an evidence writer for this org (§D)',
      v_install
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- ---- ENVELOPE GATE 4: the batch itself.
  IF p_ops IS NULL OR pg_catalog.jsonb_typeof(p_ops) <> 'array' THEN
    RAISE EXCEPTION 'push_ingest_batch refused: p_ops must be a jsonb array';
  END IF;

  IF pg_catalog.jsonb_array_length(p_ops) > 500 THEN
    RAISE EXCEPTION
      'push_ingest_batch refused: batch of % operations exceeds the 500-operation cap',
      pg_catalog.jsonb_array_length(p_ops);
  END IF;

  FOR v_op IN SELECT e.value FROM pg_catalog.jsonb_array_elements(p_ops) AS e(value)
  LOOP
    v_op_id := v_op ->> 'op_id';
    IF v_op_id IS NULL OR v_op_id = '' THEN
      RAISE EXCEPTION
        'push_ingest_batch refused: every operation must carry a non-empty op_id (results are matched by identity, never by position)';
    END IF;

    v_table := v_op ->> 'table';
    v_kind := v_op ->> 'op';

    -- Reset every per-op variable, so nothing leaks from the previous
    -- iteration into a branch that does not assign it.
    v_code := NULL;
    v_stored := NULL;
    v_result := NULL;
    v_payload := NULL;
    v_sync_id := NULL;
    v_local_rev := NULL;
    v_sync_origin := NULL;
    v_eligibility := NULL;
    v_local_ref := NULL;
    v_predecessor := NULL;
    v_row_id := NULL;
    v_server_rev := NULL;
    v_target := NULL;
    v_successor := NULL;
    v_probe := NULL;

    -- ---- STEP 1: check the receipt. A committed operation answers from its
    -- receipt and applies NOTHING. The stored result is returned verbatim; the
    -- envelope's `replayed` flag is computed here and is not stored, so the
    -- authoritative bytes never change between the first answer and the tenth.
    SELECT r.result_json INTO v_stored
    FROM public.ingest_receipts r
    WHERE r.org_id = p_org_id AND r.op_id = v_op_id;

    IF FOUND THEN
      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'op_id', v_op_id, 'ok', true, 'replayed', true, 'result', v_stored
        )
      );
      CONTINUE;
    END IF;

    -- ---- STEP 2: apply + allocate + receipt, in ONE subtransaction.
    BEGIN
      -- ---- HARD-CODED ALLOWLIST. Literals, compared against the client's
      -- strings. Nothing the client sends is ever interpolated anywhere.
      IF v_table IS DISTINCT FROM 'observations' THEN
        v_code := 'E_INGEST_TABLE_NOT_ALLOWED';
        RAISE EXCEPTION
          'table % is not on the ingest allowlist (the only publishable table is observations)',
          coalesce(v_table, '<null>');
      END IF;

      IF v_kind IS DISTINCT FROM 'insert' AND v_kind IS DISTINCT FROM 'update_superseded_by' THEN
        v_code := 'E_INGEST_OP_NOT_ALLOWED';
        RAISE EXCEPTION
          'operation % is not on the ingest allowlist (allowed: insert, update_superseded_by)',
          coalesce(v_kind, '<null>');
      END IF;

      v_code := 'E_INGEST_PAYLOAD_INVALID';
      v_payload := v_op -> 'payload';
      IF v_payload IS NULL OR pg_catalog.jsonb_typeof(v_payload) <> 'object' THEN
        RAISE EXCEPTION 'operation payload must be a json object';
      END IF;

      -- =====================================================================
      -- ADAPTER: observations / insert
      -- =====================================================================
      IF v_kind = 'insert' THEN
        v_sync_id := (v_op ->> 'sync_id')::uuid;
        v_local_rev := (v_op ->> 'local_rev')::bigint;
        v_sync_origin := v_op ->> 'sync_origin';

        IF v_sync_id IS NULL OR v_local_rev IS NULL
           OR v_sync_origin IS NULL OR v_sync_origin = '' THEN
          RAISE EXCEPTION
            'an insert operation must carry sync_id, local_rev and sync_origin on the envelope';
        END IF;

        -- The six Option A identity inputs plus the clocks and the provenance
        -- vocabulary are NOT NULL in the cloud shape and nullable in the local
        -- one, so a missing value is refused with a typed error rather than
        -- surfacing as a raw NOT NULL violation.
        IF v_payload ->> 'dedup_key' IS NULL
           OR v_payload ->> 'capture_seq' IS NULL
           OR v_payload ->> 'subject_type' IS NULL
           OR v_payload ->> 'subject_ref' IS NULL
           OR v_payload ->> 'metric_key' IS NULL
           OR v_payload ->> 'period_kind' IS NULL
           OR v_payload ->> 'period_bucket' IS NULL
           OR v_payload ->> 'collector_id' IS NULL
           OR v_payload ->> 'collector_kind' IS NULL
           OR v_payload ->> 'quality_kind' IS NULL
           OR v_payload ->> 'captured_at' IS NULL
           OR v_payload ->> 'received_at' IS NULL THEN
          RAISE EXCEPTION
            'the insert payload is missing a required column (the six Option A identity inputs, both clocks, collector_kind and quality_kind are all required by the cloud shape)';
        END IF;

        -- Contract §5.1. A local_only row is one that must never leave the
        -- device; the cloud CHECK would refuse it, but a typed refusal here
        -- names the reason instead of surfacing a constraint violation.
        v_eligibility := coalesce(v_payload ->> 'sync_eligibility', 'eligible');
        IF v_eligibility = 'local_only' THEN
          v_code := 'E_INGEST_LOCAL_ONLY_REFUSED';
          RAISE EXCEPTION
            'a local_only observation may never be published (contract §5.1) — this row must not have been enqueued';
        END IF;
        IF v_eligibility <> 'eligible' THEN
          v_code := 'E_INGEST_PAYLOAD_INVALID';
          RAISE EXCEPTION
            'unknown sync_eligibility %; the cloud mirror admits only eligible rows and this file invents no mapping for other terms',
            v_eligibility;
        END IF;

        -- Resolve the payload's predecessor, if it names one. A device id is
        -- meaningless in the cloud: (org_id, sync_id) — 0004's envelope replay
        -- guard — is the equality probe that maps it to the cloud row.
        v_local_ref := (v_payload ->> 'superseded_by')::uuid;
        IF v_local_ref IS NOT NULL THEN
          SELECT o.id INTO v_predecessor
          FROM public.observations o
          WHERE o.org_id = p_org_id AND o.sync_id = v_local_ref;

          IF NOT FOUND THEN
            v_code := 'E_INGEST_UNRESOLVED_SYNC_REF';
            RAISE EXCEPTION
              'the payload supersedes local row %, which has no cloud row in this org yet (parent ordering was violated, or the predecessor was never published)',
              v_local_ref;
          END IF;
        ELSE
          -- Contract §8.5 step 3(a): a row that ended up live locally must
          -- still ARRIVE SUBORDINATE if this cell already holds a live row, so
          -- exactly one live row exists at every uniqueness check. The paired
          -- update_superseded_by operation completes the promotion.
          SELECT o.id INTO v_predecessor
          FROM public.observations o
          WHERE o.org_id = p_org_id
            AND o.dedup_key = v_payload ->> 'dedup_key'
            AND o.superseded_by IS NULL;
        END IF;

        v_code := 'E_INGEST_ADAPTER_FAILED';

        -- 0004's gateway is the ONLY write door and it stays that way: this is
        -- a call to it, not a second INSERT path. Provenance is stamped there
        -- from the device session; `server_rev` is stamped by the table.
        -- Positional arguments, in 0004's declared order.
        SELECT public.publish_observation(
          p_org_id,                                              --  1 p_org_id
          v_sync_id,                                             --  2 p_sync_id
          v_payload ->> 'dedup_key',                             --  3 p_dedup_key (OPAQUE)
          (v_payload ->> 'capture_seq')::integer,                --  4 p_capture_seq
          v_payload ->> 'subject_type',                          --  5 p_subject_kind
          v_payload ->> 'subject_ref',                           --  6 p_subject_ref
          v_payload ->> 'metric_key',                            --  7 p_metric_key
          v_payload ->> 'period_kind',                           --  8 p_period_kind
          v_payload ->> 'period_bucket',                         --  9 p_period_bucket
          (v_payload ->> 'captured_at')::timestamptz,            -- 10 p_captured_at
          (v_payload ->> 'received_at')::timestamptz,            -- 11 p_received_at
          v_payload ->> 'collector_kind',                        -- 12 p_collector_kind
          v_payload ->> 'collector_id',                          -- 13 p_collector_id
          v_payload ->> 'quality_kind',                          -- 14 p_quality_kind
          v_sync_origin,                                         -- 15 p_sync_origin
          v_local_rev,                                           -- 16 p_local_rev
          (v_payload ->> 'value')::bigint,                       -- 17 p_value
          v_payload ->> 'value_kind',                            -- 18 p_value_kind
          v_payload ->> 'absent_reason',                         -- 19 p_absent_reason
          v_payload ->> 'quality_claimed',                       -- 20 p_quality_claimed
          v_payload ->> 'quality_detail',                        -- 21 p_quality_detail
          (v_payload ->> 'confidence')::double precision,        -- 22 p_confidence
          v_payload ->> 'source_row_ref',                        -- 23 p_source_row_ref (M2: verbatim)
          v_predecessor,                                         -- 24 p_superseded_by
          v_eligibility                                          -- 25 p_sync_eligibility
        ) INTO v_row_id;

        SELECT o.server_rev INTO v_server_rev
        FROM public.observations o
        WHERE o.id = v_row_id;

        v_result := pg_catalog.jsonb_build_object(
          'ok', true,
          'table', 'observations',
          'op', 'insert',
          'row_id', v_row_id,
          'sync_id', v_sync_id,
          'server_rev', v_server_rev
        );

      -- =====================================================================
      -- ADAPTER: observations / update_superseded_by
      --
      -- Contract §8.5 step 3(b) and 3(c), in one operation scope. The payload
      -- is the device's own `{ id, superseded_by }` pair, both LOCAL ids.
      -- =====================================================================
      ELSE
        v_local_ref := (v_payload ->> 'id')::uuid;
        v_sync_id := v_local_ref;
        v_successor := NULL;

        IF v_local_ref IS NULL OR v_payload ->> 'superseded_by' IS NULL THEN
          RAISE EXCEPTION
            'an update_superseded_by payload must carry both id and superseded_by (the device ids of the incumbent and its successor)';
        END IF;

        SELECT o.id INTO v_target
        FROM public.observations o
        WHERE o.org_id = p_org_id AND o.sync_id = v_local_ref;

        IF NOT FOUND THEN
          v_code := 'E_INGEST_UNRESOLVED_SYNC_REF';
          RAISE EXCEPTION
            'the incumbent local row % has no cloud row in this org', v_local_ref;
        END IF;

        SELECT o.id INTO v_successor
        FROM public.observations o
        WHERE o.org_id = p_org_id AND o.sync_id = (v_payload ->> 'superseded_by')::uuid;

        IF NOT FOUND THEN
          v_code := 'E_INGEST_UNRESOLVED_SYNC_REF';
          RAISE EXCEPTION
            'the successor local row % has no cloud row in this org yet (its insert operation is this operation''s parent and must ack first)',
            v_payload ->> 'superseded_by';
        END IF;

        v_code := 'E_INGEST_ADAPTER_FAILED';

        -- (b) point the incumbent at its successor. RLS decides whether this
        -- session may touch the row at all; column privileges limit the write
        -- to the two envelope columns 0004 grants.
        UPDATE public.observations o
           SET superseded_by = v_successor,
               sync_updated_at = pg_catalog.now()
         WHERE o.id = v_target
           AND o.org_id = p_org_id
           AND o.superseded_by IS DISTINCT FROM v_successor;

        GET DIAGNOSTICS v_touched = ROW_COUNT;

        IF v_touched = 0 THEN
          -- Either the link is already in place (a legitimate partial replay of
          -- an operation whose receipt never committed) or RLS admitted no row.
          -- The two are distinguished by asking whether the settled link is the
          -- one this operation wanted.
          SELECT o.id INTO v_probe
          FROM public.observations o
          WHERE o.id = v_target
            AND o.org_id = p_org_id
            AND o.superseded_by = v_successor;

          IF NOT FOUND THEN
            v_code := 'E_INGEST_ROW_NOT_VISIBLE';
            RAISE EXCEPTION
              'the incumbent cloud row for local id % was not admitted for update (row-level security, or the link is already settled at a different successor)',
              v_local_ref;
          END IF;
        END IF;

        -- (c) contract §8.5 step 3(c): clear the successor's own pointer, but
        -- ONLY from the reciprocal state step (b) just created. The predicate
        -- IS the R1 legality condition — if the successor points anywhere else,
        -- no row matches and nothing is cleared, so this statement can never
        -- resurrect a settled row.
        UPDATE public.observations o
           SET superseded_by = NULL,
               sync_updated_at = pg_catalog.now()
         WHERE o.id = v_successor
           AND o.org_id = p_org_id
           AND o.superseded_by = v_target;

        SELECT o.server_rev INTO v_server_rev
        FROM public.observations o
        WHERE o.id = v_target;

        v_row_id := v_target;
        v_result := pg_catalog.jsonb_build_object(
          'ok', true,
          'table', 'observations',
          'op', 'update_superseded_by',
          'row_id', v_target,
          'successor_row_id', v_successor,
          'sync_id', v_local_ref,
          'server_rev', v_server_rev
        );
      END IF;

      -- ---- STEP 3: persist the authoritative result. This INSERT is the
      -- serialization point: if a concurrent session already committed this
      -- operation, it raises unique_violation and the handler below rolls THIS
      -- op's apply back and returns the winner's stored result.
      v_code := 'E_INGEST_RECEIPT_FAILED';
      INSERT INTO public.ingest_receipts (
        org_id, op_id, table_name, op_kind, schema_version,
        sync_id, observation_id, server_rev, result_json, origin_install_id
      ) VALUES (
        p_org_id, v_op_id, v_table, v_kind, p_schema_version,
        v_sync_id, v_row_id, v_server_rev, v_result, v_install
      );

      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'op_id', v_op_id, 'ok', true, 'replayed', false, 'result', v_result
        )
      );

    EXCEPTION
      WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
        -- The subtransaction has rolled back, so anything this op applied is
        -- gone. Ask the receipt table whether the collision was the idempotency
        -- key: if a receipt exists now, a concurrent session committed this
        -- exact operation and its stored result is the authoritative answer.
        SELECT r.result_json INTO v_stored
        FROM public.ingest_receipts r
        WHERE r.org_id = p_org_id AND r.op_id = v_op_id;

        IF FOUND THEN
          v_results := v_results || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'op_id', v_op_id, 'ok', true, 'replayed', true, 'result', v_stored
            )
          );
        ELSE
          v_results := v_results || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'op_id', v_op_id, 'ok', false, 'replayed', false,
              'error_code', coalesce(v_code, 'E_INGEST_ADAPTER_FAILED'),
              'error_message', v_message,
              'sqlstate', v_sqlstate
            )
          );
        END IF;

      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'op_id', v_op_id, 'ok', false, 'replayed', false,
            'error_code', coalesce(v_code, 'E_INGEST_ADAPTER_FAILED'),
            'error_message', v_message,
            'sqlstate', v_sqlstate
          )
        );
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'schema_version', 1,
    'org_id', p_org_id,
    'results', v_results
  );
END
$$;

COMMENT ON FUNCTION public.push_ingest_batch(uuid, uuid, integer, jsonb) IS
  'Stage 2.12 ingest RPC (INTERNAL-OPERATIONAL-PLAN §2.5 items 4-5). SECURITY INVOKER so RLS filters every row it touches; additionally enforces a hard-coded table/operation allowlist (observations; insert, update_superseded_by), validates the payload schema version, and uses per-table/op adapters with no dynamic SQL. Per operation, atomically: check the receipt and return the stored result on replay, else apply through 0004''s gateway, allocate the per-org commit-ordered server_rev, persist the authoritative result, and return it. EXECUTE is granted only to authenticated.';

-- ---------------------------------------------------------------------------
-- 6. Grants.
--
-- F7/R4 discipline inherited from 0004: unexpected privileges are REVOKED on
-- EVERY application (so a hand-grant made between applications does not
-- survive the next one), and the gateway's EXECUTE is RESET — revoked from
-- `authenticated` first, WITH CASCADE so a stray grant option cannot outlive
-- it, and only then re-granted plain.
-- ---------------------------------------------------------------------------
REVOKE ALL ON SCHEMA sync_ingest FROM PUBLIC, anon, authenticated;
REVOKE ALL ON sync_ingest.org_server_rev FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION sync_ingest.allocate_server_rev(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION sync_ingest.observations_stamp_server_rev() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION sync_ingest.ingest_receipts_guard() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.ingest_receipts FROM anon, PUBLIC;
REVOKE ALL ON public.ingest_receipts FROM authenticated;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.ingest_receipts
  FROM authenticated, anon, PUBLIC;
GRANT SELECT, INSERT ON public.ingest_receipts TO authenticated;

REVOKE EXECUTE ON FUNCTION public.push_ingest_batch(uuid, uuid, integer, jsonb)
  FROM authenticated, anon, PUBLIC CASCADE;
REVOKE ALL ON FUNCTION public.push_ingest_batch(uuid, uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.push_ingest_batch(uuid, uuid, integer, jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. FAIL-CLOSED SHAPE ASSERTIONS
--
-- Everything above is idempotent, which means every object may already have
-- existed in an incompatible shape. These read the catalog back and abort on
-- any mismatch. They add no table and no column: this is assertion logic.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  offender text;
  idx record;
  index_columns text[];
  fn_body text;
BEGIN
  -- D3, inherited: no column literally named `rev` on anything this file
  -- creates, and none may have appeared on observations either.
  FOR offender IN
    SELECT rel
    FROM unnest(ARRAY[
      'public.ingest_receipts',
      'sync_ingest.org_server_rev',
      'public.observations'
    ]) AS rel
    WHERE EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = rel::regclass
        AND a.attname = 'rev' AND a.attnum > 0 AND NOT a.attisdropped
    )
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: a column named rev exists on %; D3 forbids the shared column and requires local_rev and server_rev to stay distinct', offender;
  END LOOP;

  -- §2.5 item 4's idempotency key, compared exactly: unique, non-partial, and
  -- exactly (org_id, op_id) in that order. A different index under the same
  -- name would leave the RPC replaying nothing.
  SELECT i.indisunique AS is_unique,
         i.indnkeyatts AS key_count,
         pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS pred
    INTO idx
  FROM pg_catalog.pg_index i
  WHERE i.indrelid = 'public.ingest_receipts'::regclass
    AND i.indexrelid = 'public.ingest_receipts_org_op_uniq'::regclass;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: ingest_receipts_org_op_uniq is absent; without it a replayed push would apply twice';
  END IF;

  SELECT array_agg(a.attname ORDER BY k.ord) INTO index_columns
  FROM pg_catalog.pg_index i
  CROSS JOIN LATERAL unnest(i.indkey::int[]) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid = i.indrelid AND a.attnum = k.attnum
  WHERE i.indexrelid = 'public.ingest_receipts_org_op_uniq'::regclass
    AND k.ord <= i.indnkeyatts;

  IF NOT idx.is_unique
     OR idx.key_count <> 2
     OR index_columns IS DISTINCT FROM ARRAY['org_id', 'op_id']
     OR idx.pred IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: ingest_receipts_org_op_uniq must be UNIQUE and NON-PARTIAL on exactly (org_id, op_id); found unique=%, columns=%, predicate=%',
      idx.is_unique, coalesce(index_columns::text, '<none>'),
      coalesce(idx.pred, '<none>');
  END IF;

  -- RLS must actually be on: policies without RLS are decoration.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = 'public.ingest_receipts'::regclass AND relrowsecurity
  ) THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: RLS is not enabled on public.ingest_receipts';
  END IF;

  -- Receipts are APPEND-ONLY: no client role may hold UPDATE, DELETE or
  -- TRUNCATE, on every application.
  FOR offender IN
    SELECT rolname || '/' || priv
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    CROSS JOIN unnest(ARRAY['UPDATE', 'DELETE', 'TRUNCATE']) AS priv
    WHERE has_table_privilege(rolname, 'public.ingest_receipts', priv)
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: % survives on public.ingest_receipts; a receipt is the authoritative result of a committed operation and must never be rewritten or removed', offender;
  END LOOP;

  -- And anon must hold nothing at all on the receipt table.
  FOR offender IN
    SELECT priv
    FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS priv
    WHERE has_table_privilege('anon', 'public.ingest_receipts', priv)
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: anon holds % on public.ingest_receipts', offender;
  END LOOP;

  -- The revision counter is machinery, not a tenant table: no client role may
  -- read or write it, and no client role may even name the schema.
  FOR offender IN
    SELECT rolname || '/' || priv
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS priv
    WHERE has_table_privilege(rolname, 'sync_ingest.org_server_rev', priv)
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: % survives on sync_ingest.org_server_rev; the commit-order counter must be unreachable from a client session', offender;
  END LOOP;

  FOR offender IN
    SELECT rolname
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    WHERE has_schema_privilege(rolname, 'sync_ingest', 'USAGE')
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: role % holds USAGE on schema sync_ingest; the ingest machinery must not be nameable from a client session', offender;
  END LOOP;

  -- 0004's F1 closure must still hold AFTER this migration: the reconciliation
  -- above adds no INSERT privilege and no server_rev write privilege, and this
  -- proves it rather than asserting it in prose.
  FOR offender IN
    SELECT rolname
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    WHERE has_table_privilege(rolname, 'public.observations', 'INSERT')
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: role % holds INSERT on public.observations; 0005 must not weaken 0004''s F1 closure — the gateway is still the only write door', offender;
  END LOOP;

  FOR offender IN
    SELECT rolname
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    WHERE has_column_privilege(rolname, 'public.observations', 'server_rev', 'UPDATE')
       OR has_column_privilege(rolname, 'public.observations', 'server_rev', 'INSERT')
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: role % may write public.observations.server_rev; the revision is server-assigned and a client that could write it would own the pull cursor''s ordering', offender;
  END LOOP;

  -- The revision binding must actually be installed, for INSERT and for UPDATE.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.observations'::regclass
      AND NOT t.tgisinternal
      AND t.tgname = 'observations_zz_server_rev_stamp'
      -- pg_trigger.tgtype bits (src/include/catalog/pg_trigger.h):
      --   1 = FOR EACH ROW, 2 = BEFORE, 4 = INSERT, 16 = UPDATE.
      -- All four are demanded: a statement-level, AFTER, or INSERT-only
      -- variant would leave some write path unstamped.
      AND (t.tgtype & 1) = 1
      AND (t.tgtype & 2) = 2
      AND (t.tgtype & 4) = 4
      AND (t.tgtype & 16) = 16
  ) THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: the BEFORE INSERT OR UPDATE row trigger observations_zz_server_rev_stamp is absent from public.observations; server_rev would never be allocated (D1)';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.ingest_receipts'::regclass
      AND NOT t.tgisinternal
      AND t.tgname = 'ingest_receipts_guard'
  ) THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: the row guard ingest_receipts_guard is absent; receipt provenance would be unbound';
  END IF;

  -- §2.5 item 5: the RPC must be SECURITY INVOKER. A later edit flipping it to
  -- SECURITY DEFINER would silently remove the RLS layer this design leans on.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.push_ingest_batch(uuid, uuid, integer, jsonb)'::regprocedure
      AND p.prosecdef
  ) THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: public.push_ingest_batch is SECURITY DEFINER; §2.5 item 5 requires SECURITY INVOKER so row-level security filters the rows it touches';
  END IF;

  -- §2.5 item 5: no unconstrained dynamic SQL. The adapters are hand-written
  -- statements, so the body contains no EXECUTE at all. HONEST BOUND: this is a
  -- textual scan of THIS function's own body, one level deep — it does not
  -- prove anything about a helper the body might call. It exists to make the
  -- cheap regression (someone "generalizes" the adapters into a string) fail
  -- the migration rather than ship.
  SELECT p.prosrc INTO fn_body
  FROM pg_catalog.pg_proc p
  WHERE p.oid = 'public.push_ingest_batch(uuid, uuid, integer, jsonb)'::regprocedure;

  IF fn_body ~* '(^|[^[:alnum:]_])execute[[:space:]]' THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: public.push_ingest_batch contains a dynamic EXECUTE; §2.5 item 5 requires per-table/op adapters with no unconstrained dynamic SQL';
  END IF;

  -- The allowlist must be present as literals in that body. A body that no
  -- longer names the one publishable table and the two permitted operations is
  -- not the allowlist this migration claims to install.
  IF fn_body NOT LIKE '%''observations''%'
     OR fn_body NOT LIKE '%''insert''%'
     OR fn_body NOT LIKE '%''update_superseded_by''%' THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: public.push_ingest_batch does not carry the hard-coded allowlist literals (observations; insert, update_superseded_by)';
  END IF;

  -- The RPC's post-application privilege state, proven rather than assumed:
  -- `authenticated` holds PLAIN EXECUTE, the grant option is absent, and
  -- neither `anon` nor PUBLIC holds anything.
  IF NOT has_function_privilege(
       'authenticated', 'public.push_ingest_batch(uuid, uuid, integer, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: authenticated does not hold EXECUTE on public.push_ingest_batch; the push door would be unreachable';
  END IF;

  IF has_function_privilege(
       'authenticated', 'public.push_ingest_batch(uuid, uuid, integer, jsonb)',
       'EXECUTE WITH GRANT OPTION') THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: authenticated holds EXECUTE WITH GRANT OPTION on public.push_ingest_batch; a stray grant option lets the push door be delegated to anon';
  END IF;

  IF has_function_privilege(
       'anon', 'public.push_ingest_batch(uuid, uuid, integer, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: anon holds EXECUTE on public.push_ingest_batch; the push door is for authenticated device sessions only';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p,
         aclexplode(p.proacl) a
    WHERE p.oid = 'public.push_ingest_batch(uuid, uuid, integer, jsonb)'::regprocedure
      AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: PUBLIC holds a privilege on public.push_ingest_batch; the push door must carry no PUBLIC grant after any application';
  END IF;

  -- The private machinery must not be callable by a client role either.
  FOR offender IN
    SELECT rolname || ' -> ' || fn
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    CROSS JOIN unnest(ARRAY[
      'sync_ingest.allocate_server_rev(uuid)',
      'sync_ingest.observations_stamp_server_rev()',
      'sync_ingest.ingest_receipts_guard()'
    ]) AS fn
    WHERE has_function_privilege(rolname, fn, 'EXECUTE')
  LOOP
    RAISE EXCEPTION
      'migration 0005 shape assertion failed: % holds EXECUTE on private ingest machinery', offender;
  END LOOP;
END
$$;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0005 cannot discharge)
--
-- 1. 0003's register items other than `observations` and `ingest_receipts` are
--    UNCHANGED and still open: import_runs, collection_status,
--    platform_accounts, account_links. Each still arrives with its own writer
--    predicate.
-- 2. PULL CURSOR (2.13). `server_rev` is now allocated and stamped in commit
--    order per org, but nothing consumes it yet: there is no pull function, no
--    per-device cursor, and no receipt-based echo suppression (§2.5 item 7).
-- 3. REGISTER M2 and the §8.2 EQUAL-QUALITY TIE-BREAK remain owner-open. This
--    file passes `source_row_ref` through verbatim and encodes no tie-break;
--    the subordinate arrival in the insert adapter is v1.3's stated fail-safe,
--    not a resolution.
-- 4. ARTIST-LEVEL READ SCOPE (0004 register item 4) still waits on
--    `account_links`.
-- 5. TOMBSTONE MIRROR (contract §8.4) is still unmirrored; a soft delete has no
--    push operation here, and `deleted_at` is written by no adapter.
-- 6. COLLECTOR ATTESTATION (0004 register item 7). Unchanged: no database can
--    verify that a row labelled `api` came from an API call.
-- 7. MULTI-WRITER CELL CONTENTION. See "SINGLE-WRITER SCOPE" in the header —
--    two devices racing one cell leave a competitor stored subordinate, which
--    is the fail-safe and not a merge.
-- 8. DATABASE AND SECURITY ADVISORS (§2.3 item 27). Runnable only against a
--    live project; this file has never been applied to one.
-- ===========================================================================
