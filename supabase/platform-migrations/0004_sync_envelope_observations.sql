-- Team Platform cloud foundation — migration 0004 (observation sync envelope).
--
-- Scope: breakdown v1.3 §2.10 ("Add sync envelope without replacing local
-- primary keys"), the cloud half. It discharges FORWARD-CARRY REGISTER item 1
-- of 0003 for `observations` only: "Each must arrive with the writer predicate
-- as WITH CHECK on INSERT/UPDATE (USING on DELETE) in the SAME migration that
-- creates it, and with SELECT left to ordinary membership."
--
-- LOCAL CANDIDATE. Never applied to any live project by this unit, and this
-- file authorizes no apply. Forward-only: 0001, 0002 and 0003 are untouched
-- (not one byte), per the never-rewrite-an-applied-file rule in this
-- directory's README. Same disjoint-stream rule as 0001-0003: never co-applied
-- with supabase/legacy-mesh-migrations/**, never referenced by FK.
--
-- Additive + idempotent (Law 3): CREATE TABLE / INDEX use IF NOT EXISTS,
-- functions use CREATE OR REPLACE, policies and triggers are DROP IF EXISTS +
-- CREATE, and GRANT/REVOKE are naturally idempotent. `IF NOT EXISTS` is
-- idempotent but NOT a guarantee — it silently accepts an incompatible
-- pre-existing object — so every safety-critical property below is READ BACK
-- OUT OF THE CATALOG and a mismatch aborts the migration (the fail-closed
-- shape-assertion pattern 0003 introduced for `devices.evidence_writer_at`).
--
-- ROUND-2 REVISION (protected-zone audit closure). Seven findings against the
-- round-1 candidate are closed STRUCTURALLY here; each has a committed
-- regression in tests/platform-migration-0004.test.js:
--   F1 payload-controlled provenance -> sink-stamped ingest function, direct
--      INSERT privilege removed, origin binding enforced on the row itself;
--   F2 supersession was not monotonic -> BEFORE UPDATE guard;
--   F3 identity inputs were nullable -> all six Option A inputs NOT NULL;
--   F4 live-cell assertion accepted variants -> exact columns + normalized
--      partial predicate compared from the catalog;
--   F5 Rider 4 assertion accepted any generation expression -> the expression
--      itself is compared, normalized;
--   F6 M2 assertion missed CHECK constraints -> any constraint, default,
--      generation, index or uniqueness touching the locator aborts;
--   F7 reapplication could inherit a stray privilege -> DELETE and the other
--      unexpected privileges are revoked on EVERY application and the absence
--      is asserted from has_table_privilege.
--
-- ROUND-3 REVISION (protected-zone audit closure, final round). Four findings
-- against the round-2 candidate are closed here, each with its own regression:
--   R1 the F2 guard OVER-CLOSED and broke contract §8.5's own canonical
--      promotion -> the legal transition sequence is now encoded exactly (see
--      "R1" below);
--   R2 `deleted_at` was not monotonic -> the tombstone instant is immutable
--      once stamped;
--   R3 the M2 assertion was evadable by a whole-row function wrapper -> any
--      whole-row constraint is refused, and the bodies of functions a
--      constraint or index references are scanned for the locator;
--   R4 reapplication left a stray grant option on the gateway -> EXECUTE is
--      REVOKED from authenticated/anon/PUBLIC before being re-granted plain,
--      and the non-delegability is asserted.
--
-- 2.10-F1 REVISION (bounded follow-up, two review findings against the frozen
-- round-3 candidate). Neither is a new closure; each tightens one already
-- named above:
--   the R2 tombstone-monotonicity check moved to the TOP of
--     observations_supersession_guard so it dominates EVERY return path,
--     including the R1 legal-promotion branch's own early return (see "R2
--     CLOSURE" and its 2.10-F1 addendum below) — a single UPDATE combining a
--     legal promotion-clearing write with an illegal tombstone clear in one
--     statement no longer reaches the R1 branch's `RETURN NEW` before the
--     immutability check runs;
--   the R3 one-level-deep function-body scan (register M2) now compares
--     case-insensitively, because unquoted PostgreSQL identifiers are
--     case-insensitive but `pg_proc.prosrc` is stored as literal source text
--     and is NOT case-folded — a function body spelling the locator
--     `SOURCE_ROW_REF` evaded the case-sensitive `LIKE` scan while remaining
--     functionally identical to `source_row_ref` once parsed. See "R3
--     CLOSURE" below; the one-level-deep bound is unchanged.
--
-- =============================================================================
-- CONTROLLING RULINGS
-- =============================================================================
--
-- ALIGN-1 — RULED-CONFIRMED: Option A with Riders 1-4
-- (docs/alpha/verification/INTERNAL-ALPHA-COMPLETION-LEDGER.md, section
-- "ALIGN-1 materialization (2026-08-03)"). Option A, quoted verbatim there:
--
--   dedup_key = 'obs1:' + sha256([subject_kind, subject_ref, metric,
--                                 period_kind, period_bucket,
--                                 collector_id].join(F-SEP))
--   org-free locally, (org_id, dedup_key) in cloud.
--
-- This file DOES NOT COMPUTE `dedup_key` and must never learn how. The key is
-- derived once, on the device, by src/shared/dedup-key.js — the seam 042's
-- header reserved — and arrives here as an opaque, already-versioned string.
-- The only thing 0004 asserts about it is SHAPE (`obs<n>:` + a sha256 hex
-- digest), which is transcription of contract §8.1's own prefix-versioning
-- sentence ("The `obs1:` prefix versions the recipe; historical keys are never
-- re-derived (an `obs2:` coexists)") and not a recipe.
--
-- F3 CLOSURE — ALL SIX OPTION A INPUTS ARE REQUIRED. `subject_kind`,
-- `subject_ref`, `metric_key`, `period_kind`, `period_bucket` and
-- `collector_id` are every component that enters the digest, so a row that
-- omits one carries a key whose inputs cannot be re-stated from the row. Under
-- round 1, three of them were nullable, which meant two different input tuples
-- (a NULL bucket and an absent bucket) could sit behind one key with nothing in
-- the row to tell them apart. All six are NOT NULL here. That is not an
-- identity DECISION — Option A already names the six — it is transcription of
-- the ruling into the column definitions.
--
-- RIDER 3 (F-SEP) is discharged in that module, not here: it must be pinned
-- BEFORE any row is minted under it, because §8.1 forbids re-deriving
-- historical keys. The pin is U+0000, written there as an escape.
--
-- RIDER 4 (`period_bucket` derives from `captured_at`, NOT the described
-- period) IS enforced here, in the two places a cloud row can encode a bucket:
--   * `captured_day_utc` is a GENERATED ALWAYS column over `captured_at`. A
--     publisher cannot write it at all, so the described-period reading is
--     unreachable for the derived field. F5 CLOSURE: the assertion at the
--     bottom no longer accepts "some generation expression" — it compares the
--     NORMALIZED expression text to the canonical UTC capture-day expression,
--     so a plus-one-day variant aborts the migration.
--   * `period_bucket` (the sink-supplied component that entered the digest) is
--     stored verbatim, but a CHECK refuses any DAY-SHAPED bucket that is not
--     the UTC capture day. Rider 4's own worked example — "a backfill or late
--     import of yesterday's figure lands in today's cell" — is therefore
--     enforced rather than merely documented: a row captured 00:10Z on 07-31
--     carrying bucket '2026-07-30' is REFUSED.
--     The check is deliberately shape-gated, not `period_kind`-gated: §2.6
--     pins no `period_kind` vocabulary, so branching on a literal like 'day'
--     would invent one. A non-day-shaped bucket (a week or month label) is left
--     unconstrained rather than given an invented derivation.
--
-- RIDER 1 + REGISTER M2 — `source_row_ref` IS AN ATTRIBUTE AND NOTHING ELSE.
-- Rider 1 demotes the locator out of identity; register M2 (how a non-import
-- `source_row_ref` is derived) is named by the same ledger entry as EXPLICITLY
-- NOT RESOLVED. So the column here is nullable, carries no default, no
-- generation expression, no constraint of any kind, and appears in no index and
-- no unique key. Every one of those would silently settle a branch of M2:
--   * NOT NULL or a default would assert that a derivation always exists;
--   * a CHECK — including the innocuous-looking `source_row_ref IS NULL` — would
--     settle whether a non-import row may carry a locator at all;
--   * a unique constraint or index would assert whether two captures of one
--     cell do or do not share a locator — which is exactly the S2c/S2cb and
--     S7f/S7fb split the ruling leaves open.
-- F6 CLOSURE: the shape assertion at the bottom of this file FAILS the
-- migration if a later edit adds ANY of them, constraints included.
-- R3 CLOSURE: and it no longer relies on the locator being NAMED. A CHECK that
-- calls a function over the whole composite row settles M2 while the catalog
-- shows only `conkey = {0}` and `CHECK (f(observations.*))`, so any whole-row
-- constraint is refused outright and the bodies of functions a constraint or
-- index references are scanned for the identifier. That scan is ONE LEVEL
-- DEEP — nested function indirection is enumerated as out of scope at the
-- assertion itself. Static guards here are scoped, not absolute.
-- 2.10-F1 CLOSURE: the function-body scan compares CASE-INSENSITIVELY.
-- Unquoted PostgreSQL identifiers are case-insensitive, but a function's
-- `pg_proc.prosrc` is its literal source text and is not case-folded, so a
-- body spelling the locator `SOURCE_ROW_REF` (or any other-case variant) is
-- functionally identical to `source_row_ref` once parsed yet textually
-- distinct in the catalog. The scan is `ILIKE`, not `LIKE`, for exactly that
-- reason. The bound is otherwise unchanged: still one level deep, still only
-- the bodies of functions DIRECTLY referenced by a constraint or index on
-- this table.
--
-- The §8.2 EQUAL-QUALITY TIE-BREAK is likewise open (same ledger entry). This
-- file encodes no conflict resolution at all: it provides the live-cell index
-- the accept transaction operates against, enforces that supersession moves in
-- one direction only, and stops there.
--
-- =============================================================================
-- F1 CLOSURE — PROVENANCE IS SINK-STAMPED, NOT PAYLOAD-DECLARED
-- =============================================================================
--
-- CSV/MANUAL PUBLISH SCOPE, OPTION A — owner rulings intake (2026-08-03,
-- Prompt B), section 4, quoted: "Only the designated admin-writer device may
-- publish CSV or manual observations. Every other device remains local-only for
-- that data. Pull-only devices may consume permitted shared results but must
-- never enqueue or publish. The existing sync denylist is preserved without
-- exceptions."
--
-- Round 1 encoded that ruling as a WITH CHECK over the SUBMITTED
-- `collector_kind` and stored the SUBMITTED `origin_install_id` verbatim. Both
-- are payload. A row's provenance was therefore whatever its writer typed:
-- a non-admin evidence writer could label declared (CSV or manual) evidence as
-- `api` and publish it, and any writer could attribute a row to another
-- device's install identifier. A predicate that reads its own input cannot
-- bind provenance, so the round-1 shape is replaced, not patched.
--
-- The schema CAN bind the install identifier from session state — 0003's §D
-- predicate already resolves `app.install_id` to a non-revoked, evidence-
-- flagged device of the calling member — but it CANNOT observe whether a
-- payload's `collector_kind` is truthful. So this file takes the fail-closed
-- form the audit names:
--
--   1. DIRECT INSERT IS NOT GRANTED TO ANYONE. `authenticated` holds SELECT and
--      a four-column UPDATE and nothing else; `anon` holds nothing. The INSERT
--      policy below is retained as the floor (0003's forward-carry register
--      requires it), but no client can reach it.
--   2. THE ONLY WRITE DOOR IS `public.publish_observation` — SECURITY DEFINER,
--      `SET search_path = ''`, EXECUTE granted to `authenticated` alone and
--      revoked from PUBLIC and `anon`. It takes NO `origin_install_id`
--      argument: it STAMPS that column from the caller's authorized device
--      session, after 0003's §D predicate has resolved it. A payload cannot
--      name a device, because there is no field in which to name one.
--   3. THE ROW ITSELF CARRIES THE BINDING. A BEFORE INSERT trigger refuses any
--      row whose `origin_install_id` differs from the current session's
--      authorized device context, and re-checks the §D predicate and the
--      declared-evidence gate. That is what makes the binding structural rather
--      than a property of one function: a future writer path that forgets to
--      stamp is refused by the table, not by convention.
--   4. DECLARED EVIDENCE IS GATED IN BOTH DIRECTIONS. A row is declared
--      evidence when its `collector_kind` is `csv_export`/`manual` OR when its
--      quality vocabulary says so (`quality_kind`/`quality_claimed` = 'manual'
--      — the one cross-field tell the §2.6 vocabulary actually gives this
--      schema). Either tell requires the admin-writer predicate, and a CHECK
--      refuses a manual-quality row that claims an automated collector kind.
--      So relabelling a CSV import as `api` no longer buys the ruling's
--      forbidden capability: the quality vocabulary still routes the row into
--      the admin gate, and the mismatch is refused outright.
--
-- HONEST RESIDUAL, stated rather than papered over: no database can verify that
-- a row labelled `api` was in fact produced by an API call. What is closed here
-- is (a) device attribution, which is now session-derived; (b) the declared-
-- evidence authority, which is now unreachable for a non-admin writer through
-- any label; and (c) the direct-INSERT door. Ground-truth collector attestation
-- needs payload signing against `devices.public_key` — 0003 names that as the
-- §D upgrade path and it is carried forward below, not invented here.
--
-- THE ROLE LITERAL IS DECLARED, NOT SMUGGLED. 0003 states that zero
-- evidence-class WRITE policies carry a role literal, and that
-- `sync_authz.is_org_admin` "gates no write path". This migration changes that
-- for exactly one branch, and only because the later CSV/manual ruling names a
-- device class ("the designated admin-writer device") that has no other
-- expression in this schema. The base writer predicate is untouched and stays
-- role-free; the role-shaped term applies ONLY to the declared-evidence branch,
-- and it is expressed through 0003's helper, never re-typed here.
--
-- =============================================================================
-- F2 + R1 CLOSURE — SUPERSESSION MOVES ONLY ALONG §8.5's LEGAL SEQUENCE
-- =============================================================================
--
-- Round 1 granted UPDATE on `superseded_by` and stopped. That let a writer walk
-- the column backwards: point a row at its successor, then set it back to NULL,
-- resurrecting a superseded row into the live cell (and, with two rows, into a
-- live-cell collision that the partial unique index cannot express as an
-- ordering). Round 2 closed that by refusing EVERY NOT NULL -> NULL transition
-- — which was too wide, because contract §8.5 step 3 REQUIRES exactly one such
-- transition. R1 is that over-closure.
--
-- THE CONTRACT'S OWN SEQUENCE, transcribed from §8.5 step 3 ("statement order
-- is load-bearing"), which is what this guard now encodes. Live incumbent X,
-- incoming row Y in the same cell:
--   (a) INSERT Y with `superseded_by = X.id` — Y arrives SUBORDINATE, so the
--       partial unique index still sees exactly one live row;
--   (b) UPDATE X SET superseded_by = Y.id — legal, Y exists; the cell now has
--       a transient 2-cycle (X -> Y, Y -> X) and NO live row;
--   (c) UPDATE Y SET superseded_by = NULL — X is already pointed away, so
--       exactly one NULL exists at every uniqueness check. Y is the live head.
-- Step (b) is the ORDINARY forward move. Step (c) is the transition round 2
-- refused outright, and it is re-opened here for PRECISELY the state (b)
-- leaves behind:
--
--   Clearing a row's `superseded_by` is legal if and only if
--     (i)  the row it currently points at points BACK at it (the reciprocal
--          link of step (b)), in the same evidence cell; AND
--     (ii) no OTHER row was superseded by the row being cleared.
--
-- Condition (ii) is what keeps the round-1 resurrection sequence illegal.
-- A promotion candidate is by construction a row inserted moments earlier at
-- step (a), so the incumbent is the only row that can have been superseded by
-- it; a settled incumbent that has accumulated other superseded predecessors
-- is not a promotion candidate, and clearing it is the resurrection the
-- auditor demonstrated. Everything else stays refused:
--   * NOT NULL -> NULL outside the reciprocal state is refused (resurrection);
--   * NOT NULL -> a different target is refused (re-pointing a settled link);
--   * a link to a row in a DIFFERENT cell (different org_id or dedup_key) is
--     refused, on INSERT as well as UPDATE — supersession is a statement about
--     one evidence cell, and a cross-cell link would silently merge two.
-- No tie-break is encoded: which row wins is still §8.2's open ruling, and
-- this guard never chooses — it only refuses illegal shapes.
--
-- HONEST BOUND, stated rather than papered over. In a cell holding EXACTLY two
-- rows in the 2-cycle state, conditions (i) and (ii) hold for BOTH of them, so
-- a writer may clear either one. The two outcomes are not distinguishable from
-- catalog state alone — the cycle is symmetric, and the only asymmetry (which
-- row was inserted at step (a)) is temporal, which a row trigger cannot see.
-- Distinguishing them would require either a new envelope column or a
-- capture_seq/quality comparison, and the latter would encode the §8.2
-- tie-break this file is forbidden to settle. The exposure is bounded and
-- benign: clearing the OTHER row returns the cell to the exact state it held
-- before step (b), so the round trip is a no-op, not a resurrection. It is
-- named here so a later reader does not mistake it for an oversight.
--
-- =============================================================================
-- R2 CLOSURE — THE TOMBSTONE INSTANT IS MONOTONIC
-- =============================================================================
--
-- `deleted_at` is one of the four columns carrying an UPDATE grant, because a
-- soft delete is a sanctioned envelope mutation. Round 2 constrained the
-- supersession column and left this one open, so an authorized writer could
-- stamp a tombstone and then clear it — resurrecting an append-only row
-- through the envelope rather than through supersession, which is the same
-- defect by a different door. Once `deleted_at` is non-NULL it is IMMUTABLE:
-- clearing it and re-stamping it at a different instant are both refused, and
-- stamping it for the first time is untouched. No retention or purge policy is
-- encoded — what happens to a tombstoned row is not settled by this file.
--
-- 2.10-F1 CLOSURE (this revision) — THE CHECK RUNS UNCONDITIONALLY, FIRST.
-- The round-3 candidate placed this check at the END of
-- observations_supersession_guard, after the R1 legal-promotion branch's own
-- early `RETURN NEW`. That let one UPDATE statement combine a legal
-- promotion-clearing write with an illegal tombstone clear in the SAME
-- statement — the R1 branch validated its own condition and returned before
-- immutability was ever checked. Reproduction: same-cell rows X (live) and Y
-- (superseded_by = X, deleted_at stamped),
--   UPDATE ... SET superseded_by = NULL, deleted_at = NULL WHERE id = Y;
-- succeeded, clearing both. The check now runs FIRST in the function body,
-- before the R1 branch or any other branch is reached, so it dominates every
-- return path rather than being reachable only from the ones that fall
-- through to the bottom. A promotion-clearing statement that does not touch
-- `deleted_at` is unaffected — the check is a no-op when OLD.deleted_at IS NOT
-- DISTINCT FROM NEW.deleted_at — so the legitimate three-statement §8.5
-- promotion stays legal.
--
-- =============================================================================
--
-- SYNC DENYLIST — PRESERVED WITHOUT EXCEPTION. This migration creates exactly
-- one table, `public.observations`, which is not on the denylist. It creates no
-- mirror, column, view, policy or grant for any denylisted relation. That list
-- is NOT re-typed as an enforcement artifact anywhere in this stream — the live
-- constant `NEVER_SYNC_TABLES` (electron/mesh/allowlist.js) is the single
-- source, and tests/platform-migration-0004.test.js reads THAT CONSTANT and
-- asserts no object of any of those names exists in the replayed cloud schema.
-- A copied denylist drifts silently (v1.3 §2.11 step 5), so the copy lives
-- nowhere.
--
-- D3 (breakdown v1.3 §2.10 step 9) — `local_rev` and `server_rev` are two
-- distinct columns and there is NO shared `rev`. Asserted from the catalog
-- below: a column literally named `rev` aborts this migration.
--
-- D1 (§2.10 step 10) — revision allocation is server-side and commit-ordered,
-- INSIDE the ingest transaction (2.12), consumed below a commit-order watermark
-- (2.13). Neither exists yet, so `server_rev` is nullable here and this file
-- creates NO sequence, NO default and NO trigger that could allocate one. The
-- two triggers this file DOES create are refusal-only: they raise or they let
-- the row through unchanged, and they assign to no column. A local counter or a
-- wall-clock value as a pull cursor is the D1 defect itself; leaving the column
-- unfilled is the honest state, not an oversight.
--
-- WHAT THIS FILE DELIBERATELY DOES NOT CREATE
--   * the FULL ingest RPC (2.12). `public.publish_observation` is the write
--     GATEWAY the F1 closure requires and nothing more: it stamps provenance
--     and inserts one row. It allocates no `server_rev`, writes no receipt, has
--     no outbox or dead-letter path, and implements no insert-or-return retry
--     semantics. 2.12 remains open on the forward-carry register below;
--   * the receipts/outbox/dead-letter tables (2.11), the pull cursor (2.13),
--     and `account_links` / `platform_accounts` / `collection_status` /
--     `import_runs` / `ingest_receipts` — all still on 0003's register;
--   * any tombstone mirror. Contract §8.4's `subject_tombstones` is local
--     (migration 042). Its cloud transition is bucket-scoped and its backfill
--     branch is conditional on register M2, so mirroring it now would encode an
--     unruled branch;
--   * any artist-level read narrowing on observations. `subject_ref` maps to
--     (artist_id, platform_account_id) through `account_links` (contract §7.2),
--     which does not exist yet; SELECT is therefore left at ordinary
--     entitlement, exactly as 0003's forward-carry register requires, and
--     narrowing it is carried forward below.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Preconditions (fail-closed). 0004 is meaningless without 0003's grant and
-- policy layer: without the roles, the GRANTs below are no-ops; without the
-- §D column and the authz helpers, the writer predicate cannot be expressed
-- and the policies would silently reduce to `is_entitled`, which is fail-OPEN.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      'migration 0004 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  IF to_regclass('public.orgs') IS NULL THEN
    RAISE EXCEPTION 'migration 0004 precondition failed: public.orgs is absent (apply 0001 first)';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.devices'::regclass
      AND a.attname = 'evidence_writer_at'
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION
      'migration 0004 precondition failed: public.devices.evidence_writer_at is absent (apply 0003 first)';
  END IF;

  FOR missing IN
    SELECT needed
    FROM unnest(ARRAY[
      'sync_authz.is_entitled(uuid)',
      'sync_authz.is_evidence_writer(uuid)',
      'sync_authz.is_org_admin(uuid)'
    ]) AS needed
    WHERE to_regprocedure(needed) IS NULL
  LOOP
    RAISE EXCEPTION
      'migration 0004 precondition failed: authorization helper % is absent (apply 0003 first)', missing;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 1. Predicates
--
-- Composed from 0003's existing helpers rather than re-implementing either.
-- A second copy of the membership/device join is the drift defect this project
-- removes everywhere else; if the writer rule or the admin class is ever
-- widened, it is still ONE edit in 0003.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_authz.is_admin_writer(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT sync_authz.is_org_admin(p_org_id) AND sync_authz.is_evidence_writer(p_org_id);
$$;

COMMENT ON FUNCTION sync_authz.is_admin_writer(uuid) IS
  'The designated admin-writer device (owner ruling 2026-08-03, CSV/manual publish scope Option A): an evidence-writer device whose member is currently owner or admin. Gates ONLY the declared-evidence publish branch on observations; the base evidence-writer predicate is untouched and stays role-free.';

-- The authorized device context of the current session: 0003's §D GUC, read
-- once and normalized the same way §D normalizes it. NULL means "no device
-- session", which every write path below treats as a refusal.
CREATE OR REPLACE FUNCTION sync_authz.session_install_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NULLIF(pg_catalog.current_setting('app.install_id', true), '')::uuid;
$$;

COMMENT ON FUNCTION sync_authz.session_install_id() IS
  'The §D transaction-local device context (app.install_id), normalized exactly as sync_authz.is_evidence_writer normalizes it. Never a payload field: this is the value observations.origin_install_id is bound to.';

-- Declared evidence, as this schema can actually see it: the collector kinds the
-- CSV/manual ruling names, plus the quality vocabulary's own manual tell. Both
-- tells route a row into the admin-writer gate, so a relabelled import gains
-- nothing.
CREATE OR REPLACE FUNCTION sync_authz.is_declared_evidence(
  p_collector_kind text,
  p_quality_kind text,
  p_quality_claimed text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_collector_kind IN ('csv_export', 'manual')
      OR p_quality_kind = 'manual'
      OR p_quality_claimed = 'manual';
$$;

COMMENT ON FUNCTION sync_authz.is_declared_evidence(text, text, text) IS
  'True when a row is declared (CSV or manual) evidence by either tell available to this schema: the collector kind, or the manual quality vocabulary. Used by the ingest gateway and by the row-level write guard so a mislabelled import cannot reach the non-admin path.';

-- ---------------------------------------------------------------------------
-- 2. public.observations — the cloud landing shape of the sync envelope
--
-- IDENTITY (ALIGN-1 Option A). `dedup_key` is opaque and stored; the ratified
-- cloud rule `UNIQUE(org_id, dedup_key) WHERE superseded_by IS NULL` is created
-- below. A FULL unique constraint over the key is PROHIBITED (v1.3 §2.6 step 5):
-- it would make supersession — the only conflict mechanism this table permits —
-- physically impossible to record.
--
-- ENVELOPE (§2.10). `sync_id`, `org_id`, `sync_updated_at`, `deleted_at`,
-- `local_rev`, `server_rev`, `sync_origin` are the envelope columns §2.10
-- enumerates. §2.10 step 11 is why they are all NOT NULL where the device owns
-- them: non-writer devices populate the FULL envelope locally and simply never
-- enqueue, so a later capability grant drains their history with no data
-- migration. A row that reaches this table has already passed that gate.
--
-- APPEND-ONLY. Value and provenance are immutable once written (042's
-- doctrine). Enforcement here is the privilege layer plus a refusal trigger:
-- UPDATE is revoked wholesale and re-granted on four envelope/supersession
-- columns only, DELETE is granted to nobody and re-revoked on every
-- application, the supersession column may only move along §8.5's legal
-- sequence, and `deleted_at` is monotonic once stamped.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,

  -- envelope identity: the device-minted client UUID (§2.10 steps 2-4). Kept
  -- distinct from `id` so the local integer/UUID relationships survive intact
  -- (§2.10 step 3) and a retry re-sending the same row is recognizable.
  sync_id uuid NOT NULL,

  -- ALIGN-1 identity. Opaque: derived on the device, never here.
  dedup_key text NOT NULL,
  capture_seq integer NOT NULL,

  -- identity COMPONENTS, carried as ordinary attributes (Option A demotes
  -- nothing out of the row, only out of the key). F3: every component that
  -- enters the digest is required, so the key's inputs are always re-statable
  -- from the row.
  subject_kind text NOT NULL,
  subject_ref text NOT NULL,
  metric_key text NOT NULL,
  period_kind text NOT NULL,
  period_bucket text NOT NULL,

  -- value + evidence time
  value bigint,
  value_kind text,
  absent_reason text,
  captured_at timestamptz NOT NULL,

  -- RIDER 4, structurally: derived by the database from `captured_at`, so no
  -- publisher can encode the described-period reading into it.
  captured_day_utc date GENERATED ALWAYS AS ((captured_at AT TIME ZONE 'UTC')::date) STORED,

  -- RECEIVER clocks. `received_at` is the device receiver clock carried in the
  -- envelope; `ingested_at` is this database's own clock. Neither is ever taken
  -- from a payload's own clock (the D4 fix).
  received_at timestamptz NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),

  -- provenance. `collector_id` is the sixth Option A input and is therefore
  -- required (F3); `collector_kind` is gated by the declared-evidence branch and
  -- `origin_install_id` is STAMPED from the session, never accepted as payload
  -- (F1).
  collector_kind text NOT NULL,
  collector_id text NOT NULL,
  quality_kind text NOT NULL,
  quality_claimed text,
  quality_detail text,
  confidence double precision,

  -- REGISTER M2 — UNPINNED. Attribute only: nullable, no default, no constraint
  -- of any kind, no index, no uniqueness. See the header.
  source_row_ref text,

  -- supersession (contract §8.5's three-statement order operates on this).
  -- Movement is restricted to that sequence by the BEFORE UPDATE guard below.
  superseded_by uuid REFERENCES public.observations(id) ON DELETE RESTRICT,

  -- §2.10 sync envelope
  sync_origin text NOT NULL,
  sync_updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  local_rev bigint NOT NULL,
  server_rev bigint,
  sync_eligibility text NOT NULL,
  origin_install_id uuid NOT NULL,

  created_at timestamptz NOT NULL DEFAULT now(),

  -- §8.1 prefix-versioning shape. Not a recipe: any `obs<n>:` generation is
  -- accepted, because §8.1 states an `obs2:` coexists with `obs1:`.
  CONSTRAINT observations_dedup_key_shape
    CHECK (dedup_key ~ '^obs[1-9][0-9]*:[0-9a-f]{64}$'),

  CONSTRAINT observations_capture_seq_positive CHECK (capture_seq >= 1),

  -- Vocabularies named VERBATIM by v1.3 §2.6's column list — transcription,
  -- not a decision. `subject_kind`, `period_kind` and `sync_origin` are left
  -- unconstrained precisely because no source names their vocabularies.
  CONSTRAINT observations_collector_kind_enum
    CHECK (collector_kind IN ('api', 'dom_scrape', 'csv_export', 'manual')),
  CONSTRAINT observations_quality_kind_enum
    CHECK (quality_kind IN ('exact', 'manual', 'proxy', 'rounded', 'unknown')),
  CONSTRAINT observations_quality_claimed_enum
    CHECK (quality_claimed IS NULL
           OR quality_claimed IN ('exact', 'manual', 'proxy', 'rounded', 'unknown')),

  -- F1: the quality vocabulary's manual tell and the collector vocabulary must
  -- agree. A row whose measured quality is 'manual' IS declared evidence, so it
  -- may not claim an automated collector kind — this is the constraint that
  -- makes "label the CSV import 'api'" a refusal rather than a relabelling.
  CONSTRAINT observations_manual_quality_is_declared
    CHECK (quality_kind <> 'manual' OR collector_kind IN ('csv_export', 'manual')),

  -- Contract §5.1: `sync_eligibility ∈ {eligible, local_only}` is sync
  -- metadata. A `local_only` row is one that must never leave the device, so
  -- its presence in the CLOUD mirror is a contradiction — refused here rather
  -- than tolerated. The richer LOCAL vocabulary §2.10 step 12 requires (three
  -- distinguishable reasons) is a local-side concern and is not constrained by
  -- this file.
  CONSTRAINT observations_sync_eligibility_published
    CHECK (sync_eligibility = 'eligible'),

  -- Non-self supersession (§2.6 step 7).
  CONSTRAINT observations_no_self_supersede
    CHECK (superseded_by IS NULL OR superseded_by <> id),

  -- An absence reason is only meaningful on a value-absent row. Stated in ONE
  -- direction, matching 042: the kernel distinguishes 'partial' (absent WITH a
  -- reason) from 'absent' (absent WITHOUT one), so a biconditional would make a
  -- disposition the kernel defines unrepresentable.
  CONSTRAINT observations_absent_reason_scope
    CHECK (absent_reason IS NULL OR value IS NULL),

  -- RIDER 4, enforced. A day-shaped `period_bucket` MUST be the UTC capture
  -- day. Non-day-shaped buckets are left alone (no invented derivation).
  CONSTRAINT observations_period_bucket_is_capture_day
    CHECK (
      period_bucket !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR to_date(period_bucket, 'YYYY-MM-DD') = (captured_at AT TIME ZONE 'UTC')::date
    )
);

-- The ratified CLOUD live-row rule (owner ruling 3; contract §8.1/§8.5).
-- Partial on `superseded_by IS NULL` and nothing else: adding `deleted_at` to
-- the predicate would change a ratified index shape. Its exact columns and its
-- normalized predicate are asserted from the catalog at the bottom (F4).
CREATE UNIQUE INDEX IF NOT EXISTS observations_live_cell
  ON public.observations (org_id, dedup_key)
  WHERE superseded_by IS NULL;

-- Envelope replay guard: one cloud row per device-minted client UUID per org.
-- The ingest gateway's lookup needs this to be an equality probe, not a scan.
CREATE UNIQUE INDEX IF NOT EXISTS observations_sync_id_uniq
  ON public.observations (org_id, sync_id);

CREATE INDEX IF NOT EXISTS observations_subject_metric_time_idx
  ON public.observations (org_id, subject_ref, metric_key, captured_at DESC);

CREATE INDEX IF NOT EXISTS observations_dedup_seq_idx
  ON public.observations (org_id, dedup_key, capture_seq DESC);

CREATE INDEX IF NOT EXISTS observations_superseded_by_idx
  ON public.observations (superseded_by);

COMMENT ON TABLE public.observations IS
  'Cloud mirror of the local append-only observations evidence table (migration 042). Identity is ALIGN-1 Option A dedup_key, derived on-device by src/shared/dedup-key.js and opaque here. Provenance is sink-stamped by public.publish_observation, not payload-declared. Value and provenance are immutable: UPDATE is granted on envelope/supersession columns only, supersession moves only along contract §8.5''s legal statement sequence, deleted_at is monotonic once stamped, and DELETE is granted to nobody.';
COMMENT ON COLUMN public.observations.dedup_key IS
  'ALIGN-1 Option A: obs1: + sha256([subject_kind, subject_ref, metric, period_kind, period_bucket, collector_id].join(F-SEP)), F-SEP pinned to U+0000 (Rider 3) in src/shared/dedup-key.js. Opaque here — this schema computes nothing and asserts shape only.';
COMMENT ON COLUMN public.observations.captured_day_utc IS
  'Rider 4: the UTC calendar day of captured_at, derived by the database. Never the period the value describes; a backfill of yesterday buckets to today. The generation expression itself is asserted from the catalog.';
COMMENT ON COLUMN public.observations.period_bucket IS
  'The bucket component that entered dedup_key; required, because it is one of the six Option A inputs. A day-shaped value must equal the UTC capture day (Rider 4, enforced by observations_period_bucket_is_capture_day); other shapes are unconstrained because no period_kind vocabulary is pinned.';
COMMENT ON COLUMN public.observations.source_row_ref IS
  'Attribute only. Register M2 (non-import source_row_ref derivation) is UNRULED, so this column carries no default, no constraint of any kind, no index and no uniqueness — each would settle a branch of M2.';
COMMENT ON COLUMN public.observations.origin_install_id IS
  'The publishing device, STAMPED from the §D session context by public.publish_observation and re-checked by the row-level write guard. Never accepted from a payload: the gateway exposes no argument for it.';
COMMENT ON COLUMN public.observations.collector_kind IS
  'Provenance class. The declared-evidence branch (csv_export/manual, or a manual quality tell) requires the admin-writer predicate on every write path, so it cannot be reached by relabelling.';
COMMENT ON COLUMN public.observations.local_rev IS
  'Device-owned per-row revision. D3: never shared with server_rev, and no column named rev exists on this table.';
COMMENT ON COLUMN public.observations.server_rev IS
  'D1: allocated server-side inside the ingest transaction (2.12) and consumed below a commit-order watermark (2.13). Neither exists yet, so this file creates no sequence, default or trigger to fill it.';
COMMENT ON COLUMN public.observations.deleted_at IS
  'Soft-delete instant. MONOTONIC (R2): stamping it once is a sanctioned envelope mutation, but once non-NULL it is immutable — clearing it would resurrect the row through the envelope and re-stamping it would rewrite append-only history. No retention or purge policy is encoded here.';
COMMENT ON COLUMN public.observations.superseded_by IS
  'Contract §8.5 supersession link. Movement is restricted to §8.5 step 3''s legal sequence: NULL -> a same-cell row, and back to NULL only in the transient reciprocal state step 3(b) leaves behind (the pointed-at row points back, and no other row was superseded by this one). No tie-break is encoded — §8.2 is still owner-open.';
COMMENT ON COLUMN public.observations.sync_eligibility IS
  'Contract §5.1 sync metadata. Only eligible rows may exist in the cloud mirror; a local_only row is by definition one that never leaves the device.';

-- ---------------------------------------------------------------------------
-- 3. Row-level write guards (F1 + F2)
--
-- Refusal-only. Neither function assigns to any column, so D1 is untouched:
-- nothing here can allocate a revision or invent a clock. They exist so the
-- bindings hold for EVERY write path — including a future one that forgets.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_authz.observations_insert_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session uuid;
  v_target record;
BEGIN
  v_session := sync_authz.session_install_id();

  IF v_session IS NULL THEN
    RAISE EXCEPTION
      'observations write refused: no authorized device session (app.install_id is unset), so origin_install_id cannot be bound'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.origin_install_id IS DISTINCT FROM v_session THEN
    RAISE EXCEPTION
      'observations write refused: origin_install_id (%) is not the authorized device context of this session (%) — provenance is stamped, never submitted',
      NEW.origin_install_id, v_session
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT sync_authz.is_evidence_writer(NEW.org_id) THEN
    RAISE EXCEPTION
      'observations write refused: the session device is not an evidence writer for this org (§D)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF sync_authz.is_declared_evidence(NEW.collector_kind, NEW.quality_kind, NEW.quality_claimed)
     AND NOT sync_authz.is_admin_writer(NEW.org_id) THEN
    RAISE EXCEPTION
      'observations write refused: only the designated admin-writer device may publish declared evidence'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.superseded_by IS NOT NULL THEN
    SELECT o.org_id, o.dedup_key INTO v_target
    FROM public.observations o
    WHERE o.id = NEW.superseded_by;

    IF NOT FOUND
       OR v_target.org_id IS DISTINCT FROM NEW.org_id
       OR v_target.dedup_key IS DISTINCT FROM NEW.dedup_key THEN
      RAISE EXCEPTION
        'observations write refused: supersession must link rows of the SAME evidence cell (org_id, dedup_key)';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

COMMENT ON FUNCTION sync_authz.observations_insert_guard() IS
  'F1/F2 row-level binding: origin_install_id must equal the session device context, the §D writer predicate must hold, declared evidence requires the admin-writer predicate, and any supersession link must stay inside one evidence cell. Refusal-only — it assigns to nothing.';

CREATE OR REPLACE FUNCTION sync_authz.observations_supersession_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_target record;
  v_partner record;
  v_other_predecessors bigint;
BEGIN
  -- R2 CLOSURE, moved to the TOP of the function (2.10-F1 closure) — the
  -- tombstone instant is MONOTONIC, and this check must dominate EVERY return
  -- path, including the R1 legal-promotion branch immediately below.
  --
  -- Round 3 placed this check at the end of the function, after the R1 branch's
  -- own `RETURN NEW`. That let a single UPDATE statement combine a legal
  -- promotion-clearing write (`superseded_by = NULL`, satisfying the R1
  -- reciprocal-link condition) with an ILLEGAL tombstone clear
  -- (`deleted_at = NULL`) in the SAME statement: the R1 branch validated its
  -- own condition, returned NEW, and the tombstone check below it never ran.
  -- The auditor's reproduction, with same-cell rows X (capture_seq=1, live) and
  -- Y (capture_seq=2, superseded_by=X, deleted_at stamped):
  --   UPDATE ... SET superseded_by = NULL, deleted_at = NULL WHERE id = Y;
  -- passed under round 3, clearing BOTH the supersession pointer and the
  -- stamped tombstone in one statement. Immutability is therefore checked
  -- FIRST, unconditionally, before any branch below can decide anything —
  -- so no return path, present or future, can bypass it. `deleted_at` carries
  -- an UPDATE grant because a soft delete is a sanctioned envelope mutation,
  -- but once stamped it is immutable in BOTH directions — clearing it and
  -- re-stamping it at a different instant are the same defect. Stamping it for
  -- the FIRST time (NULL -> an instant) is untouched, and so is a promotion
  -- step that does not touch `deleted_at` at all (OLD.deleted_at IS NOT
  -- DISTINCT FROM NEW.deleted_at is the common case and this branch is a
  -- no-op for it). This encodes no retention or purge policy: what happens to
  -- a tombstoned row is not settled here.
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RAISE EXCEPTION
      'observations deleted_at is monotonic: a tombstone instant is immutable once stamped (% may not become %) — clearing it would resurrect a soft-deleted row and re-stamping it would rewrite append-only history',
      OLD.deleted_at, coalesce(NEW.deleted_at::text, 'NULL');
  END IF;

  -- R1 CLOSURE — contract §8.5 step 3(c), the promotion's final statement.
  --
  -- Round 2 refused every NOT NULL -> NULL transition, which also refused the
  -- contract's own canonical promotion and left the cell with NO live row. The
  -- transition is re-opened for EXACTLY the reciprocal-link state and nothing
  -- wider:
  --   * the row this one points at must point BACK at it (the transient
  --     2-cycle statements (a) and (b) create), in the SAME evidence cell; and
  --   * no OTHER row may point at the row being cleared.
  -- The second conjunct is what keeps the round-1 resurrection sequence
  -- illegal: a promoted subordinate is freshly inserted, so at step (c) the
  -- incumbent is the ONLY row that has been superseded by it, whereas a
  -- settled incumbent that has accumulated other superseded predecessors is
  -- not a promotion candidate. See the header for the one state this pair of
  -- conditions cannot distinguish, stated rather than papered over.
  IF OLD.superseded_by IS NOT NULL AND NEW.superseded_by IS NULL THEN
    SELECT o.org_id, o.dedup_key, o.superseded_by
      INTO v_partner
    FROM public.observations o
    WHERE o.id = OLD.superseded_by;

    IF NOT FOUND
       OR v_partner.superseded_by IS DISTINCT FROM OLD.id
       OR v_partner.org_id IS DISTINCT FROM OLD.org_id
       OR v_partner.dedup_key IS DISTINCT FROM OLD.dedup_key THEN
      RAISE EXCEPTION
        'observations supersession is forward-only: clearing superseded_by would resurrect a superseded row into the live cell — it is legal ONLY as contract §8.5 step 3(c), where the row pointed at (%) points back at this one; it points at % instead',
        OLD.superseded_by, coalesce(v_partner.superseded_by::text, '<nothing / no such row>');
    END IF;

    SELECT count(*) INTO v_other_predecessors
    FROM public.observations o
    WHERE o.superseded_by = OLD.id
      AND o.id IS DISTINCT FROM OLD.superseded_by;

    IF v_other_predecessors > 0 THEN
      RAISE EXCEPTION
        'observations supersession is forward-only: clearing superseded_by would resurrect a superseded row into the live cell — % other row(s) were already superseded by it, so it is a settled incumbent and not the freshly published subordinate of contract §8.5 step 3(c)',
        v_other_predecessors;
    END IF;

    RETURN NEW;
  END IF;

  IF OLD.superseded_by IS NOT NULL AND NEW.superseded_by IS DISTINCT FROM OLD.superseded_by THEN
    RAISE EXCEPTION
      'observations supersession is forward-only: superseded_by is already settled (%) and may not be re-pointed at %',
      OLD.superseded_by, NEW.superseded_by;
  END IF;

  IF NEW.superseded_by IS NOT NULL AND NEW.superseded_by IS DISTINCT FROM OLD.superseded_by THEN
    SELECT o.org_id, o.dedup_key INTO v_target
    FROM public.observations o
    WHERE o.id = NEW.superseded_by;

    IF NOT FOUND
       OR v_target.org_id IS DISTINCT FROM NEW.org_id
       OR v_target.dedup_key IS DISTINCT FROM NEW.dedup_key THEN
      RAISE EXCEPTION
        'observations supersession must link rows of the SAME evidence cell (org_id, dedup_key)';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

COMMENT ON FUNCTION sync_authz.observations_supersession_guard() IS
  'F2/R1/R2, and 2.10-F1: superseded_by moves NULL -> a same-cell row, and back to NULL ONLY in contract §8.5 step 3(c)''s reciprocal-link state (the pointed-at row points back, and no other row was superseded by this one). Re-pointing a settled link and cross-cell links are refused. deleted_at is monotonic (immutable once stamped) and that check runs FIRST, unconditionally, before any branch below — including the R1 legal-promotion branch — can return. Encodes no tie-break — §8.2 is still open.';

DROP TRIGGER IF EXISTS observations_insert_guard ON public.observations;
CREATE TRIGGER observations_insert_guard
  BEFORE INSERT ON public.observations
  FOR EACH ROW EXECUTE FUNCTION sync_authz.observations_insert_guard();

DROP TRIGGER IF EXISTS observations_supersession_guard ON public.observations;
CREATE TRIGGER observations_supersession_guard
  BEFORE UPDATE ON public.observations
  FOR EACH ROW EXECUTE FUNCTION sync_authz.observations_supersession_guard();

-- ---------------------------------------------------------------------------
-- 4. RLS + policies (0003's two-layer denial, §M.3)
--
-- SELECT is ordinary entitlement, per 0003's forward-carry register. Artist-
-- level narrowing waits on account_links (see the forward-carry block).
--
-- Every WRITE path carries the §D writer predicate, the declared-evidence gate,
-- and — new in round 2 — the origin binding, so the policy layer states the
-- same rule the trigger enforces rather than trusting the submitted column.
--
-- The INSERT policy is the FLOOR, not the gate: the INSERT privilege is not
-- granted to any client role (§6), so the only reachable write door is
-- public.publish_observation.
-- ---------------------------------------------------------------------------
ALTER TABLE public.observations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS observations_select_entitled ON public.observations;
CREATE POLICY observations_select_entitled ON public.observations
  FOR SELECT TO authenticated
  USING (sync_authz.is_entitled(org_id));

DROP POLICY IF EXISTS observations_insert_evidence_writer ON public.observations;
CREATE POLICY observations_insert_evidence_writer ON public.observations
  FOR INSERT TO authenticated
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_evidence_writer(org_id)
    AND origin_install_id = sync_authz.session_install_id()
    AND (
      NOT sync_authz.is_declared_evidence(collector_kind, quality_kind, quality_claimed)
      OR sync_authz.is_admin_writer(org_id)
    )
  );

-- UPDATE carries the same predicate in BOTH clauses. USING gates which rows a
-- device may target at all: without it, a non-admin writer could supersede or
-- soft-delete a declared-evidence row it may not publish, which is the same
-- authority by a different door.
DROP POLICY IF EXISTS observations_update_evidence_writer ON public.observations;
CREATE POLICY observations_update_evidence_writer ON public.observations
  FOR UPDATE TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_evidence_writer(org_id)
    AND (
      NOT sync_authz.is_declared_evidence(collector_kind, quality_kind, quality_claimed)
      OR sync_authz.is_admin_writer(org_id)
    )
  )
  WITH CHECK (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_evidence_writer(org_id)
    AND origin_install_id = sync_authz.session_install_id()
    AND (
      NOT sync_authz.is_declared_evidence(collector_kind, quality_kind, quality_claimed)
      OR sync_authz.is_admin_writer(org_id)
    )
  );

-- DELETE: the policy exists because 0003's forward-carry register requires the
-- writer predicate as USING on DELETE for every evidence-class table. The GRANT
-- is deliberately withheld AND re-revoked on every application (F7), so
-- deletion is denied at the PRIVILEGE layer for everyone — 042's append-only
-- doctrine ("row deletion is unsanctioned") is the stricter of the two rules
-- and it wins. The policy is the floor, not the gate.
DROP POLICY IF EXISTS observations_delete_evidence_writer ON public.observations;
CREATE POLICY observations_delete_evidence_writer ON public.observations
  FOR DELETE TO authenticated
  USING (
    sync_authz.is_entitled(org_id)
    AND sync_authz.is_evidence_writer(org_id)
    AND (
      NOT sync_authz.is_declared_evidence(collector_kind, quality_kind, quality_claimed)
      OR sync_authz.is_admin_writer(org_id)
    )
  );

-- ---------------------------------------------------------------------------
-- 5. The write gateway (F1)
--
-- The ONLY door through which a row enters this table. SECURITY DEFINER with a
-- pinned empty search_path, EXECUTE granted per role below. It exposes no
-- `origin_install_id` argument at all: the device is resolved from the §D
-- session context after the writer predicate has authorized it.
--
-- Not the 2.12 ingest RPC: no receipts, no outbox, no server_rev allocation, no
-- insert-or-return retry semantics. Those stay on the forward-carry register.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.publish_observation(
  p_org_id uuid,
  p_sync_id uuid,
  p_dedup_key text,
  p_capture_seq integer,
  p_subject_kind text,
  p_subject_ref text,
  p_metric_key text,
  p_period_kind text,
  p_period_bucket text,
  p_captured_at timestamptz,
  p_received_at timestamptz,
  p_collector_kind text,
  p_collector_id text,
  p_quality_kind text,
  p_sync_origin text,
  p_local_rev bigint,
  p_value bigint DEFAULT NULL,
  p_value_kind text DEFAULT NULL,
  p_absent_reason text DEFAULT NULL,
  p_quality_claimed text DEFAULT NULL,
  p_quality_detail text DEFAULT NULL,
  p_confidence double precision DEFAULT NULL,
  p_source_row_ref text DEFAULT NULL,
  p_superseded_by uuid DEFAULT NULL,
  p_sync_eligibility text DEFAULT 'eligible'
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_install uuid;
  v_id uuid;
BEGIN
  v_install := sync_authz.session_install_id();

  IF v_install IS NULL THEN
    RAISE EXCEPTION
      'publish_observation refused: no authorized device session (app.install_id is unset)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT sync_authz.is_entitled(p_org_id) THEN
    RAISE EXCEPTION
      'publish_observation refused: caller is not an entitled member of this org'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT sync_authz.is_evidence_writer(p_org_id) THEN
    RAISE EXCEPTION
      'publish_observation refused: the session device is not an evidence writer for this org (§D)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF sync_authz.is_declared_evidence(p_collector_kind, p_quality_kind, p_quality_claimed)
     AND NOT sync_authz.is_admin_writer(p_org_id) THEN
    RAISE EXCEPTION
      'publish_observation refused: only the designated admin-writer device may publish declared evidence'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.observations (
    org_id, sync_id, dedup_key, capture_seq,
    subject_kind, subject_ref, metric_key, period_kind, period_bucket,
    value, value_kind, absent_reason, captured_at, received_at,
    collector_kind, collector_id,
    quality_kind, quality_claimed, quality_detail, confidence,
    source_row_ref, superseded_by,
    sync_origin, local_rev, sync_eligibility, origin_install_id
  ) VALUES (
    p_org_id, p_sync_id, p_dedup_key, p_capture_seq,
    p_subject_kind, p_subject_ref, p_metric_key, p_period_kind, p_period_bucket,
    p_value, p_value_kind, p_absent_reason, p_captured_at, p_received_at,
    p_collector_kind, p_collector_id,
    p_quality_kind, p_quality_claimed, p_quality_detail, p_confidence,
    p_source_row_ref, p_superseded_by,
    p_sync_origin, p_local_rev, p_sync_eligibility, v_install
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END
$$;

COMMENT ON FUNCTION public.publish_observation(
  uuid, uuid, text, integer, text, text, text, text, text, timestamptz,
  timestamptz, text, text, text, text, bigint, bigint, text, text, text, text,
  double precision, text, uuid, text
) IS
  'The only write door into public.observations (F1). Stamps origin_install_id from the §D device session — there is no argument for it — and refuses declared evidence from anything but the designated admin-writer device. NOT the 2.12 ingest RPC: no receipt, no outbox, no server_rev allocation, no insert-or-return.';

-- ---------------------------------------------------------------------------
-- 6. Grants (layer A).
--
-- F1: no client role holds INSERT. F7: DELETE and every other unexpected
-- privilege are REVOKED on EVERY application, so a hand-grant made between
-- applications does not survive the next one. The column list on UPDATE is the
-- append-only enforcement: value and provenance carry no update privilege at
-- all, so an attempt to rewrite them is refused before any policy is consulted.
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.observations FROM anon, PUBLIC;
REVOKE ALL ON public.observations FROM authenticated;
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.observations
  FROM authenticated, anon, PUBLIC;
GRANT SELECT ON public.observations TO authenticated;
GRANT UPDATE (superseded_by, sync_updated_at, deleted_at, sync_eligibility)
  ON public.observations TO authenticated;

REVOKE ALL ON FUNCTION sync_authz.is_admin_writer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION sync_authz.is_admin_writer(uuid) TO authenticated;

REVOKE ALL ON FUNCTION sync_authz.session_install_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION sync_authz.session_install_id() TO authenticated;

REVOKE ALL ON FUNCTION sync_authz.is_declared_evidence(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION sync_authz.is_declared_evidence(text, text, text) TO authenticated;

-- R4 CLOSURE — the gateway's EXECUTE privilege is RESET, not merely topped up.
-- Round 2 revoked from PUBLIC and anon only, so a hand-made
-- `GRANT EXECUTE ... TO authenticated WITH GRANT OPTION` survived the next
-- application: the re-GRANT below does not remove a grant option, it is a
-- no-op against one. `authenticated` is therefore revoked FIRST, on every
-- application, and only then re-granted PLAIN EXECUTE. Revoking the privilege
-- revokes its grant option with it, so the post-state is provably
-- non-delegable — asserted from has_function_privilege(..., 'EXECUTE WITH
-- GRANT OPTION') at the bottom of this file.
--
-- CASCADE is load-bearing and is the fail-closed choice, not a convenience. A
-- privilege the stray grant option was already used to hand onward is a
-- DEPENDENT grant: it was made BY `authenticated`, so a plain REVOKE issued by
-- the migration's role cannot see it, and under the default RESTRICT the
-- revoke would ERROR and the migration would abort with the delegated
-- privilege still in place. CASCADE removes the derived grants with the one
-- they derive from, which is exactly the reset this closure claims. Grantee
-- order matters for the same reason: `authenticated` is revoked first, so its
-- dependents are gone before the direct revokes run.
REVOKE EXECUTE ON FUNCTION public.publish_observation(
  uuid, uuid, text, integer, text, text, text, text, text, timestamptz,
  timestamptz, text, text, text, text, bigint, bigint, text, text, text, text,
  double precision, text, uuid, text
) FROM authenticated, anon, PUBLIC CASCADE;
REVOKE ALL ON FUNCTION public.publish_observation(
  uuid, uuid, text, integer, text, text, text, text, text, timestamptz,
  timestamptz, text, text, text, text, bigint, bigint, text, text, text, text,
  double precision, text, uuid, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_observation(
  uuid, uuid, text, integer, text, text, text, text, text, timestamptz,
  timestamptz, text, text, text, text, bigint, bigint, text, text, text, text,
  double precision, text, uuid, text
) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. FAIL-CLOSED SHAPE ASSERTIONS
--
-- Everything above is idempotent, which means every object may already have
-- existed in an incompatible shape. These read the catalog back and abort on
-- any mismatch. They add no table and no column: this is assertion logic.
--
-- Normalization, used by F4 and F5: lowercase, then strip whitespace, all
-- parentheses and redundant `::text` casts. Postgres re-prints stored
-- expressions with its own parenthesization, so comparing raw text would be a
-- version-fragile assertion that fails open the first time the printer changes.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  col record;
  idx record;
  offender text;
  normalized text;
  index_columns text[];
BEGIN
  -- D3: no shared `rev` column, ever.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.observations'::regclass
      AND attname = 'rev' AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: a column named rev exists on public.observations; D3 requires local_rev and server_rev as two distinct columns and forbids the shared one';
  END IF;

  -- D3: both halves must actually be present.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.observations'::regclass
      AND attname = 'local_rev' AND attnum > 0 AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.observations'::regclass
      AND attname = 'server_rev' AND attnum > 0 AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: public.observations must carry BOTH local_rev and server_rev (D3)';
  END IF;

  -- F3: every Option A identity input must be required.
  SELECT string_agg(needed, ', ' ORDER BY needed) INTO offender
  FROM unnest(ARRAY[
    'subject_kind', 'subject_ref', 'metric_key',
    'period_kind', 'period_bucket', 'collector_id'
  ]) AS needed
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.observations'::regclass
      AND a.attname = needed
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attnotnull
  );

  IF offender IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: every ALIGN-1 Option A identity input must be NOT NULL; these are not: %', offender;
  END IF;

  -- Register M2: source_row_ref must be a bare nullable attribute.
  SELECT a.attnotnull AS not_null,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS col_type,
         pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS col_default,
         a.attgenerated AS generated
    INTO col
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef d
    ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.observations'::regclass
    AND a.attname = 'source_row_ref'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: public.observations.source_row_ref is absent (Rider 1 keeps the locator as an attribute)';
  END IF;

  IF col.col_type <> 'text'
     OR col.not_null
     OR col.col_default IS NOT NULL
     OR col.generated <> '' THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: source_row_ref must be a nullable text attribute with no default and no generation expression — register M2 is UNRULED; found type=%, not_null=%, default=%, generated=%',
      col.col_type, col.not_null, coalesce(col.col_default, '<none>'),
      coalesce(nullif(col.generated, ''), '<none>');
  END IF;

  -- F6 — Register M2: and it must not be touched by ANY constraint. Round 1
  -- checked only indexes and uniqueness, so a `CHECK (source_row_ref IS NULL)`
  -- slipped through and settled a branch of M2 by asserting a non-import row
  -- may never carry a locator. Every constraint class is checked here: the
  -- column may appear in no key and in no constraint expression.
  SELECT c.conname || ' (' || pg_catalog.pg_get_constraintdef(c.oid) || ')' INTO offender
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'public.observations'::regclass
    AND (
      (SELECT a.attnum
       FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = c.conrelid AND a.attname = 'source_row_ref') = ANY (coalesce(c.conkey, ARRAY[]::smallint[]))
      OR pg_catalog.pg_get_constraintdef(c.oid) LIKE '%source_row_ref%'
    )
  LIMIT 1;

  IF offender IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: constraint % involves source_row_ref; register M2 is UNRULED and must not be settled by a constraint of any class', offender;
  END IF;

  -- R3 CLOSURE — Register M2: the WHOLE-ROW wrapper.
  --
  -- The two checks above both look for the identifier: once in `conkey`, once
  -- in the rendered constraint text. A CHECK that calls a function over the
  -- COMPOSITE ROW defeats both — the catalog records `conkey = {0}` (the
  -- whole-row reference) and renders `CHECK (m2_probe(observations.*))`, which
  -- never names the locator, while the function body settles M2 by requiring
  -- every locator to be NULL. Two structural refusals close it:
  --
  --   (a) NO constraint on this table may reference the whole row at all.
  --       Nothing this file creates does, and nothing legitimate needs to: the
  --       table's own CHECKs all name their columns. A whole-row reference is
  --       therefore refused wholesale rather than inspected, which is the
  --       fail-closed reading.
  --   (b) The BODY of every function DIRECTLY referenced by a constraint or an
  --       index on this table is scanned for the locator identifier, so the
  --       wrapper is caught even where a whole-row reference is not what
  --       carries it (a single-column `CHECK (f(source_row_ref))` is already
  --       caught by conkey; `CHECK (f(id, source_row_ref))` by the text; this
  --       catches the rest).
  --
  -- HONEST BOUND, per the house convention for static guards: the body scan is
  -- ONE LEVEL DEEP. It reads `pg_proc.prosrc` of the functions a constraint or
  -- index depends on directly; a function that calls a SECOND function which
  -- names the locator is NOT detected, and neither is a body that reaches the
  -- column through dynamic SQL or a view. Nested indirection is out of scope
  -- and is enumerated here as such. This guard is scoped, not absolute — its
  -- job is to make the cheap evasions structurally impossible, not to prove a
  -- negative about arbitrary PL/pgSQL.
  SELECT c.conname || ' (' || pg_catalog.pg_get_constraintdef(c.oid) || ')' INTO offender
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'public.observations'::regclass
    AND 0 = ANY (coalesce(c.conkey, ARRAY[]::smallint[]))
  LIMIT 1;

  IF offender IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: constraint % references the WHOLE ROW (conkey contains attnum 0); a whole-row constraint can settle register M2 without ever naming source_row_ref, so it is refused outright', offender;
  END IF;

  SELECT p.oid::regprocedure::text INTO offender
  FROM pg_catalog.pg_depend d
  JOIN pg_catalog.pg_proc p ON p.oid = d.refobjid
  WHERE d.refclassid = 'pg_catalog.pg_proc'::regclass
    AND (
      (d.classid = 'pg_catalog.pg_constraint'::regclass
       AND d.objid IN (
         SELECT c.oid FROM pg_catalog.pg_constraint c
         WHERE c.conrelid = 'public.observations'::regclass
       ))
      OR (d.classid = 'pg_catalog.pg_class'::regclass
          AND d.objid IN (
            SELECT i.indexrelid FROM pg_catalog.pg_index i
            WHERE i.indrelid = 'public.observations'::regclass
          ))
    )
    -- 2.10-F1 CLOSURE — CASE-INSENSITIVE, because unquoted PostgreSQL
    -- identifiers are case-insensitive but `pg_proc.prosrc` is the function's
    -- literal source text and is NOT case-folded the way a catalog-rendered
    -- expression (pg_get_constraintdef, pg_get_expr) is. Round 3's `LIKE` was
    -- case-sensitive, so a body spelling the locator `SOURCE_ROW_REF` (or any
    -- other-case variant) evaded this scan while remaining functionally
    -- identical to `source_row_ref` once Postgres parses and case-folds the
    -- unquoted field reference at execution time — the auditor's reproduction
    -- was `($1).SOURCE_ROW_REF` in an expression-index function. `ILIKE` is
    -- case-insensitive on BOTH the source text and the pattern, so no spelling
    -- of the identifier's case can evade detection. The bound is otherwise
    -- unchanged: still exactly the bodies of functions DIRECTLY referenced by
    -- a constraint or index on this table, one level deep (see the header).
    AND coalesce(p.prosrc, '') ILIKE '%source_row_ref%'
  LIMIT 1;

  IF offender IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: function % is referenced by a constraint or index on public.observations and its body names source_row_ref (case-insensitive); register M2 is UNRULED and must not be settled behind a function wrapper (this scan is one level deep — see the header)', offender;
  END IF;

  -- Register M2: and no index or unique key may cover it either.
  SELECT i.indexrelid::regclass::text INTO offender
  FROM pg_catalog.pg_index i
  WHERE i.indrelid = 'public.observations'::regclass
    AND (
      (SELECT a.attnum
       FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = i.indrelid AND a.attname = 'source_row_ref') = ANY (i.indkey::int[])
      OR coalesce(pg_catalog.pg_get_expr(i.indexprs, i.indrelid), '') LIKE '%source_row_ref%'
      OR coalesce(pg_catalog.pg_get_expr(i.indpred, i.indrelid), '') LIKE '%source_row_ref%'
    )
  LIMIT 1;

  IF offender IS NOT NULL THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: index % covers source_row_ref; register M2 is UNRULED and must not be settled by an index', offender;
  END IF;

  -- F5 — Rider 4: the derived day must be generated AND its expression must be
  -- the canonical UTC capture day. Round 1 asserted only that SOME generation
  -- expression existed, so a plus-one-day variant would have been accepted.
  SELECT a.attgenerated AS generated,
         pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS expr
    INTO col
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef d
    ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.observations'::regclass
    AND a.attname = 'captured_day_utc'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND OR col.generated = '' THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: captured_day_utc must be a GENERATED column over captured_at (Rider 4)';
  END IF;

  normalized := regexp_replace(lower(coalesce(col.expr, '')), '\s|\(|\)|::text', '', 'g');
  IF normalized <> 'captured_atattimezone''utc''::date' THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: captured_day_utc must be generated as (captured_at AT TIME ZONE ''UTC'')::date exactly (Rider 4); found %',
      col.expr;
  END IF;

  -- F4 — the ratified cloud live-row rule. Round 1 asserted only "unique AND
  -- partial", which accepts a completely different index under the same name.
  -- The exact key columns, their ORDER, and the normalized partial predicate are
  -- all compared here.
  SELECT i.indisunique AS is_unique,
         i.indnkeyatts AS key_count,
         pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS pred
    INTO idx
  FROM pg_catalog.pg_index i
  WHERE i.indrelid = 'public.observations'::regclass
    AND i.indexrelid = 'public.observations_live_cell'::regclass;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: observations_live_cell is absent';
  END IF;

  SELECT array_agg(a.attname ORDER BY k.ord) INTO index_columns
  FROM pg_catalog.pg_index i
  CROSS JOIN LATERAL unnest(i.indkey::int[]) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid = i.indrelid AND a.attnum = k.attnum
  WHERE i.indexrelid = 'public.observations_live_cell'::regclass
    AND k.ord <= i.indnkeyatts;

  IF NOT idx.is_unique
     OR idx.key_count <> 2
     OR index_columns IS DISTINCT FROM ARRAY['org_id', 'dedup_key'] THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: observations_live_cell must be UNIQUE on exactly (org_id, dedup_key) in that order; found unique=%, columns=%',
      idx.is_unique, coalesce(index_columns::text, '<none>');
  END IF;

  normalized := regexp_replace(lower(coalesce(idx.pred, '')), '\s|\(|\)|::text', '', 'g');
  IF normalized <> 'superseded_byisnull' THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: observations_live_cell must be partial on exactly (superseded_by IS NULL) — a FULL unique key makes supersession unrecordable and a wider predicate changes a ratified index shape; found %',
      coalesce(idx.pred, '<none: the index is not partial>');
  END IF;

  -- F1: the row-level bindings must actually be installed.
  FOR offender IN
    SELECT needed
    FROM unnest(ARRAY['observations_insert_guard', 'observations_supersession_guard']) AS needed
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = 'public.observations'::regclass
        AND NOT t.tgisinternal
        AND t.tgname = needed
    )
  LOOP
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: row-level write guard % is absent; provenance binding and supersession monotonicity would be unenforced', offender;
  END LOOP;

  -- F1: no client role may hold a direct INSERT privilege — the gateway is the
  -- only door.
  FOR offender IN
    SELECT rolname
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    WHERE has_table_privilege(rolname, 'public.observations', 'INSERT')
  LOOP
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: role % still holds INSERT on public.observations; provenance can only be stamped if public.publish_observation is the sole write door', offender;
  END LOOP;

  -- F7: DELETE and TRUNCATE must be absent for every client role on EVERY
  -- application, so a privilege hand-granted between applications is removed
  -- and the removal is proven, not assumed.
  FOR offender IN
    SELECT rolname || '/' || priv
    FROM unnest(ARRAY['authenticated', 'anon']) AS rolname
    CROSS JOIN unnest(ARRAY['DELETE', 'TRUNCATE']) AS priv
    WHERE has_table_privilege(rolname, 'public.observations', priv)
  LOOP
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: % survives on public.observations; row deletion is unsanctioned (042 append-only doctrine) and must not exist after any application', offender;
  END LOOP;

  -- And anon must hold nothing at all.
  FOR offender IN
    SELECT priv
    FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS priv
    WHERE has_table_privilege('anon', 'public.observations', priv)
  LOOP
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: anon holds % on public.observations', offender;
  END LOOP;

  -- R4 — the gateway's post-application privilege state, proven rather than
  -- assumed: `authenticated` holds PLAIN EXECUTE, the grant option is absent
  -- (so the privilege cannot be delegated onward), and neither `anon` nor
  -- PUBLIC holds anything. PUBLIC is not a role name has_function_privilege
  -- accepts, so its grants are read out of the ACL directly (grantee 0).
  IF NOT has_function_privilege(
       'authenticated',
       'public.publish_observation(uuid, uuid, text, integer, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text, bigint, bigint, text, text, text, text, double precision, text, uuid, text)',
       'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: authenticated does not hold EXECUTE on public.publish_observation; the only write door would be unreachable';
  END IF;

  IF has_function_privilege(
       'authenticated',
       'public.publish_observation(uuid, uuid, text, integer, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text, bigint, bigint, text, text, text, text, double precision, text, uuid, text)',
       'EXECUTE WITH GRANT OPTION') THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: authenticated holds EXECUTE WITH GRANT OPTION on public.publish_observation; a stray grant option lets the gateway be delegated to anon, so it must not survive an application';
  END IF;

  IF has_function_privilege(
       'anon',
       'public.publish_observation(uuid, uuid, text, integer, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text, bigint, bigint, text, text, text, text, double precision, text, uuid, text)',
       'EXECUTE') THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: anon holds EXECUTE on public.publish_observation; the gateway is for authenticated device sessions only';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p,
         aclexplode(p.proacl) a
    WHERE p.oid = 'public.publish_observation(uuid, uuid, text, integer, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text, bigint, bigint, text, text, text, text, double precision, text, uuid, text)'::regprocedure
      AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION
      'migration 0004 shape assertion failed: PUBLIC holds a privilege on public.publish_observation; the gateway must carry no PUBLIC grant after any application';
  END IF;

  -- Row-level security must actually be on: policies without RLS are decoration.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = 'public.observations'::regclass AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'migration 0004 shape assertion failed: RLS is not enabled on public.observations';
  END IF;
END
$$;

-- ===========================================================================
-- FORWARD-CARRY REGISTER (obligations 0004 cannot discharge)
--
-- 1. 0003's register items other than `observations` are UNCHANGED and still
--    open: import_runs, collection_status, platform_accounts, account_links,
--    ingest_receipts. Each still arrives with its own writer predicate.
-- 2. INGEST RPC (2.12). `public.publish_observation` is the write gateway the
--    F1 closure required and nothing more. The full 2.12 transaction — receipt
--    emission, outbox/dead-letter handling, insert-or-return retry semantics —
--    is still open. Until it exists, the write path remains reachable only with
--    a device session that sets `app.install_id`, which is the intended
--    fail-closed default.
-- 3. REVISION ALLOCATION (D1). `server_rev` stays NULL until the ingest
--    transaction allocates it and 2.13 pages below a commit-order watermark.
-- 4. ARTIST-LEVEL READ SCOPE. `subject_ref` -> (artist_id,
--    platform_account_id) needs `account_links` (contract §7.2). When it lands,
--    the SELECT policy above should be narrowed with `can_see_artist`, and the
--    narrowing is a policy edit, not a schema change.
-- 5. REGISTER M2 and the §8.2 EQUAL-QUALITY TIE-BREAK remain owner-open. No
--    file in this stream may resolve either silently.
-- 6. TOMBSTONE MIRROR (contract §8.4). Bucket-scoped, with a backfill branch
--    conditional on M2; deliberately not mirrored here.
-- 7. COLLECTOR ATTESTATION. Device attribution is now session-derived and the
--    declared-evidence authority is unreachable by relabelling, but no database
--    can verify that a row labelled `api` came from an API call. 0003 names the
--    §D upgrade path — payload signing against `devices.public_key`, or
--    install_id in the JWT app_metadata — and it is still open.
-- 8. DATABASE AND SECURITY ADVISORS (§2.3 item 27). Runnable only against a
--    live project; this file has never been applied to one.
-- ===========================================================================
