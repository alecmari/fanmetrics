-- Migration 046: finding_notifications — the READ-SIDE presentation ledger.
--
-- =====================================================================
-- WHAT THIS TABLE IS
-- =====================================================================
-- One row per finding identity that the notification lane has DECIDED about.
-- It records what the device chose to SHOW the user (`presented_tier`), what
-- the engine actually emitted (`engine_tier`), why they differ
-- (`demotion_reason`), and the generation at which the identity was first
-- allowed to interrupt (`first_notified_generation`, write-once).
--
-- =====================================================================
-- PLACEMENT: READ-SIDE, AFTER publishRoster. NEVER BETWEEN ENGINE AND WRITE MODEL.
-- =====================================================================
-- `tier` is a MEMBER OF THE HASHED R14 RECORD — the record literal in
-- `electron/v2/engine/findings.js` is what the leaf digest is taken over, and
-- `findings_root` is the merkle root of those leaves. Rewriting a tier BEFORE
-- publication would therefore store rows that disagree with the stored
-- `findings_root`: a manufactured R16 false-integrity signal, where two devices
-- holding identical evidence report identical roots while their stored rosters
-- differ. This table exists so budgeting can never do that. `findings.tier`
-- stays EXACTLY as the engine emitted it, forever; the lane writes only here.
--
-- R-P1 (`docs/alpha/CONVERGENCE-ARCHITECTURE.md:311-312): local timers and seen
-- state affect NOTIFICATION, BADGING and DECORATION ONLY. Presentation state is
-- exactly that class of state, which is also why it is a SIDE TABLE rather than
-- columns on `findings`: 045 is shipped, `publishRoster`'s ON CONFLICT SET list
-- is closed by design (first_seen_generation / seen_at / suppressed_until are
-- deliberately absent from it), and presentation must be VISIBLY SEPARABLE from
-- the convergence object rather than interleaved with it.
--
-- =====================================================================
-- THIS TABLE IS STRUCTURALLY UNPUBLISHABLE — AND NOT BY ITS OWN SAY-SO
-- =====================================================================
-- `electron/v2/sync/never-publish.js` is a FAIL-CLOSED PERMIT LIST whose
-- `PUBLISHABLE_TABLES` is exactly ['observations'], and
-- `electron/v2/sync/outbox.js` (assertPublishable) refuses every table that is
-- not on it. `finding_notifications` is therefore unpublishable WITHOUT any
-- edit to the sync layer: default-deny already covers it. Nothing in this
-- migration or in `electron/v2/findings/notify-lane.js` touches
-- `electron/v2/sync/never-publish.js`, and nothing needs to — adding a name to
-- a denylist would be redundant with the permit list and would disturb the
-- exact-membership pin in `tests/fu-sy-6-migration-freeze.test.js`.
--
-- =====================================================================
-- CONVENTIONS (identical to 045)
-- =====================================================================
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-045.
--
-- STATEMENTS ARE COMMENT-ADJACENT ON PURPOSE. migrate.js
-- `_extractDeclaredTables` anchors on start-of-string or `;`, so a comment
-- sitting between one statement's `;` and the next `CREATE TABLE` hides that
-- table from the runner's post-apply materialization check. All prose therefore
-- lives in this header and the statements below run back to back. The FIRST
-- `CREATE TABLE` in a file is unreachable by that parser regardless, so the
-- `CREATE INDEX ... ON finding_notifications` immediately after the table is
-- what fails loudly if the table did not materialize.
--
-- NO FOREIGN KEYS, DELIBERATELY. This file must apply cleanly on a database
-- that has NOT applied 042/043/044 — the FRESH-041 fixture in
-- `tests/fu-sy-6-migration-freeze.test.js` builds exactly that database — so it
-- references no table outside itself. That includes `findings`: an FK to it
-- would also make this table a DELETE-cascade target, and presentation history
-- must outlive roster churn.
--
-- =====================================================================
-- COLUMN NOTES
-- =====================================================================
--   identity_fp                the R14 identity digest; the same stable id 045
--                              keys on. One decision row per identity.
--   entity                     the entity the finding is ABOUT, carried from the
--                              engine's `identityTuples` (identityFp is a digest
--                              and cannot be read backwards). NULLABLE — and
--                              deliberately so: the lane may decide a roster
--                              before any tuple for that identity has ever been
--                              seen, and fabricating an entity to satisfy NOT
--                              NULL would be inventing convergence-adjacent
--                              data. What is NOT optional is entity resolution
--                              for a row that actually TAKES a notify seat:
--                              per-entity seating is meaningless without it, so
--                              the CHECK below refuses presented_tier='notify'
--                              with a NULL entity outright. An unresolved
--                              notify-tier finding is recorded as
--                              badge/'entity-unresolved' instead.
--   detector_id                the detector that produced the finding, same
--                              source and same NULL rule as `entity`.
--   presented_tier             what the USER was shown. Same domain as the
--                              engine tier; never written back to `findings`.
--   engine_tier                what the engine emitted, copied verbatim so the
--                              two are comparable in one row without a join.
--   demotion_reason            why presented_tier < engine_tier. NULL whenever
--                              presentation matched the engine. Only a
--                              notify→badge step has a reason, which the CHECK
--                              enforces:
--                                'already-notified'  this identity already
--                                                    interrupted, at an EARLIER
--                                                    generation. Consumes no
--                                                    budget and no entity seat.
--                                'entity-seat'       another finding for the
--                                                    same entity already took
--                                                    this decide's single seat.
--                                'budget'            the 3-presentation budget
--                                                    was already spent.
--                                'entity-unresolved' no tuple and no stored
--                                                    entity: cannot be seated
--                                                    honestly, so it is not.
--   first_notified_generation  WRITE-ONCE, same discipline as 045's
--                              `first_seen_generation`. NULL until the identity
--                              is first presented as notify; never overwritten.
--   decided_at_generation      the roster generation this decision was made
--                              against; rewritten on every re-decide.
--   decided_at                 CALLER-SUPPLIED instant. This lane reads no
--                              clock, exactly like the engine and 045's write
--                              model.
CREATE TABLE IF NOT EXISTS finding_notifications (
  identity_fp                TEXT    PRIMARY KEY,   -- R14 identity digest; matches findings.identity_fp

  -- address fields carried from the engine's identityTuples (never re-derived)
  entity                     TEXT,                  -- NULL only while unresolved; never NULL on a notify row
  detector_id                TEXT,                  -- NULL only while unresolved

  -- presentation vs. engine truth
  presented_tier             TEXT    NOT NULL,      -- what the user was shown
  engine_tier                TEXT    NOT NULL,      -- what the engine emitted, verbatim
  demotion_reason            TEXT,                  -- NULL when presentation matched the engine

  -- interruption bookkeeping
  first_notified_generation  INTEGER,               -- write-once; NULL until first notify
  decided_at_generation      INTEGER NOT NULL,      -- roster generation of THIS decision
  decided_at                 TEXT    NOT NULL,      -- caller-supplied instant; no clock is read here

  CHECK (length(identity_fp) > 0),
  CHECK (entity IS NULL OR length(entity) > 0),
  CHECK (detector_id IS NULL OR length(detector_id) > 0),
  CHECK (presented_tier IN ('notify', 'badge', 'log')),
  CHECK (engine_tier IN ('notify', 'badge', 'log')),
  CHECK (demotion_reason IS NULL OR demotion_reason IN ('budget', 'entity-seat', 'already-notified', 'entity-unresolved')),
  -- a reason exists only for the one step the lane is allowed to take
  CHECK (demotion_reason IS NULL OR (engine_tier = 'notify' AND presented_tier = 'badge')),
  -- the lane only ever DEMOTES: it can never present louder than the engine emitted
  CHECK (NOT (presented_tier = 'notify' AND engine_tier <> 'notify')),
  -- a seated notify row must be addressable and must be stamped
  CHECK (presented_tier <> 'notify' OR (entity IS NOT NULL AND first_notified_generation IS NOT NULL)),
  CHECK (decided_at_generation >= 0),
  CHECK (first_notified_generation IS NULL OR (first_notified_generation >= 0 AND first_notified_generation <= decided_at_generation)),
  CHECK (decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*')
) STRICT;
CREATE INDEX IF NOT EXISTS idx_finding_notifications_generation
  ON finding_notifications (decided_at_generation);
CREATE INDEX IF NOT EXISTS idx_finding_notifications_entity
  ON finding_notifications (entity COLLATE BINARY, first_notified_generation);
