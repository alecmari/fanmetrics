-- Migration 042: observations + import_runs + subject_tombstones.
--
-- =====================================================================
-- CANDIDATE — NOT AN ACCEPTED SCHEMA. READ THIS BEFORE ANYTHING ELSE.
-- =====================================================================
-- ALIGN-1 (the observation-identity alignment between breakdown v1.3 §2.6
-- step 5 and COLLECTOR-CONTRACT-v1.md §8.1) is UNSETTLED and is the Stage D
-- entry blocker. This file is written against the lane's PROVISIONAL working
-- assumption PR-1 (`docs/alpha/verification/stage2/S2-P0-PROVISIONAL-RULINGS.md`
-- — "ALIGN-1 Option A plus four riders", recorded as a WORKING ASSUMPTION, not
-- an owner ruling). No part of this file may be described as owner-ratified.
-- The exact revert path is PR-1's own "Exact revert path" cell.
--
-- What IS owner-ratified, and the only thing that is (owner ruling 3, quoted in
-- `docs/alpha/ALIGN-1-DECISION-DOSSIER.md` §0, item 3):
--   "U4 OQ-1 — D4 RATIFIED. `captured_at` is an attribute, not part of
--    observation identity. Partial live-row rule: `UNIQUE(dedup_key) WHERE
--    superseded_by IS NULL` locally; `UNIQUE(org_id, dedup_key) WHERE
--    superseded_by IS NULL` in cloud. Tombstone transition as stated in
--    contract v1.3: strictly newer capture supersedes the tombstoned incumbent
--    via the ordinary transaction carrying `supersedes_tombstone`; older/equal
--    captures are suppressed. This ruling answers OQ-1 only; §16 OQ-2..OQ-11
--    remain open owner gates. Migration 042 / collector implementation stay
--    blocked on their stage entry criteria — this ruling removes the OQ-1
--    block only."
-- Ruling 3 ratifies the INDEX SHAPE and the tombstone transition. It never
-- enumerates the fields that compose `dedup_key`. That enumeration is ALIGN-1,
-- and it is still open — which is why this file stores `dedup_key` and derives
-- nothing (see DEDUP_KEY below).
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-041.
--
-- STATEMENTS ARE COMMENT-ADJACENT ON PURPOSE. migrate.js `_extractDeclaredTables`
-- anchors on start-of-string or `;`, so a comment sitting between one statement's
-- `;` and the next `CREATE TABLE` hides that table from the runner's post-apply
-- materialization check. All per-table prose therefore lives in this header and
-- the statements below run back to back. (The FIRST `CREATE TABLE` in any file is
-- unreachable by that parser regardless — 041 has the same property — so
-- `import_runs` is ordered first deliberately: the `CREATE INDEX ... ON
-- import_runs` immediately after it fails loudly if the table did not
-- materialize. What does NOT catch it is the FK declaration on `observations`:
-- SQLite does not validate that a referenced parent table EXISTS at CREATE TABLE
-- time — `CREATE TABLE child(x REFERENCES missing_parent(id))` succeeds with no
-- such parent — so the FK is not a mitigation and is not claimed as one
-- (S2-P6-R1-F5).)
--
-- ---------------------------------------------------------------------
-- APPEND-ONLY DOCTRINE (v1.3 §2.6 steps 1-2) — the rule this table exists for
-- ---------------------------------------------------------------------
-- A row's VALUE and PROVENANCE are IMMUTABLE once written. `value`,
-- `value_kind`, `absent_reason`, `captured_at`, `received_at`, `collector_kind`,
-- `collector_id`, `quality_kind`, `quality_claimed`, `quality_detail`,
-- `confidence`, `source_row_ref`, `import_run_id`, `dedup_key`, `capture_seq`
-- and every subject/period column are WRITE-ONCE.
--
-- The ONLY mutations this schema permits in place are:
--   1. SUPERSESSION  — writing `superseded_by` (both directions of the
--                      three-statement order of §8.5 / §2.6 step 5).
--   2. TOMBSTONING   — inserting `subject_tombstones` rows and linking a later
--                      capture through `supersedes_tombstone`.
--   3. SYNC ENVELOPE — `sync_eligibility` / `synced_at`.
-- A colliding write on the natural key MUST NOT overwrite a stored value or
-- provenance: it INSERTS and links. The last-capture-wins guard
-- (`WHERE excluded.captured_at > current.captured_at`) belongs ONLY to the
-- mutable compatibility tables `post_metric_points` / `daily_snapshots` (v1.3
-- §2.12 / §B.1). Applying it here would mutate immutable evidence and destroy
-- the earlier capture — exactly the violation this table prevents.
--
-- ROW DELETION IS UNSANCTIONED, AND `ON DELETE RESTRICT` IS THE ENFORCEMENT.
-- Deletion is not one of the three permitted mutations above, and no sanctioned
-- path deletes an `import_runs` ledger row, a superseded observation, or a
-- referenced tombstone. The referential actions on `import_run_id`,
-- `superseded_by` and `supersedes_tombstone` are therefore RESTRICT: a delete of
-- a referenced parent is REFUSED. `ON DELETE SET NULL` — the shape this file
-- carried through round 1 — did the opposite: it silently rewrote three columns
-- this same header declares WRITE-ONCE, erasing which run produced an
-- observation, which row superseded it, and which deletion it followed. Erasing
-- provenance is a worse outcome than refusing the delete, and under an
-- append-only doctrine the refusal is the correct one.
--
-- ENFORCEMENT, STATED HONESTLY: §2.6 step 1 specifies the mechanism as SCHEMA
-- COMMENTS, and step 8 puts ownership of insertion/supersession/tombstoning in
-- ONE write model (`electron/v2/write-models/observations.js`). §2.6 mandates
-- NO trigger, and none is added here — a raw SQL connection can still UPDATE a
-- value in place. RESTRICT closes the DELETE half of that residual (with
-- `PRAGMA foreign_keys = ON`, which `electron/v2/db/pragmas.js` sets per
-- connection); the UPDATE half is carried forward, not papered over.
--
-- ---------------------------------------------------------------------
-- §D — LOCAL SQLITE STAYS FULLY WRITABLE ON ALL THREE MACHINES
-- ---------------------------------------------------------------------
-- v1.3 §2.6 step 10, and it is the most misread rule in this area: the
-- admin-only evidence-WRITER predicate applies to the POSTGRES MIRROR ONLY.
-- These local SQLite tables are fully writable on ALL THREE machines. Devices B
-- and C keep collecting locally; they simply never PUBLISH. A reader who assumes
-- the admin-writer rule applies to the local schema will break B's and C's local
-- collection while believing they are enforcing a security rule. No cloud
-- mirror, no outbox table, and no sync coupling is created here.
--
-- ---------------------------------------------------------------------
-- import_runs — v1.3 §2.6's column list, verbatim: "client UUID `id`; `org_id`;
-- start/finish/status; source kind/reference/hash; agent and device; structured
-- stats/facets."
-- ---------------------------------------------------------------------
-- `status` carries NO CHECK: §2.6 names the column but pins no vocabulary, and
-- inventing one here would be an unauthorized enum. This matches the house shape
-- of `scrape_runs.status` (001_init.sql:49), which is also unconstrained.
-- import_runs is a LEDGER, not evidence: its status/stats are mutable by design
-- and the append-only doctrine above does not extend to it.
--
-- ---------------------------------------------------------------------
-- subject_tombstones — COLLECTOR-CONTRACT-v1.md §8.4's quoted executable DDL
-- ---------------------------------------------------------------------
-- §8.4 records the verified gap D10 depends on: today's tombstone store is
-- account-level with ONE global timestamp (`tombstones.json` holds `accountIds[]`
-- plus a single `updatedAt` that every later deletion overwrites,
-- `electron/store/accounts-store.js:107-115`), so no per-subject `tombstone_at`
-- exists to compare against. "Migration 042 therefore includes:" — the table
-- below is that block, with only the `created_at` house convention added.
--
-- Keyed on `subject_ref` (§7.2 derivation), NOT on the device-local
-- subject_type/subject_id pair: a tombstone written on one device must suppress
-- a matching capture arriving from another. `id` is a surrogate INTEGER purely so
-- `observations.supersedes_tombstone` can be a single-column FK target (contract
-- round-2 fix — a composite key cannot be referenced by one column).
--
-- ---------------------------------------------------------------------
-- observations — v1.3 §2.6's column list, verbatim: "client UUID `id`; local
-- subject identity plus mapped org; platform and metric key; value and
-- `captured_at`; `collector_kind`: `api | dom_scrape | csv_export | manual`;
-- `quality_kind`: `exact | manual | proxy | rounded | unknown`; source
-- detail/confidence; run ID and stable source-row reference; `superseded_by`;
-- tombstone/sync metadata."
-- ---------------------------------------------------------------------
--
-- DEDUP_KEY — THE ONE THING THIS FILE MUST NOT DO.
-- `dedup_key` is a STORED, OPAQUE TEXT column. This schema does NOT compute it,
-- does NOT pin the F-SEP field separator, and bakes NO digest recipe. The write
-- path RECEIVES it as an input, computed upstream by a future seam-isolated
-- derivation that DOES NOT EXIST YET. That derivation is precisely what ALIGN-1
-- has to rule (which fields enter the identity whose uniqueness ruling 3 already
-- ratified), so encoding any recipe here would launder an unresolved owner
-- decision into schema bytes. The `obs1:`/`obs2:` prefix versioning of contract
-- §8.1 is likewise NOT asserted or enforced here.
--
-- Every identity component the two candidate rules disagree about is carried as
-- an ORDINARY ATTRIBUTE COLUMN — `org_id`, `subject_type`, `subject_id`,
-- `subject_ref`, `platform_key`, `metric_key`, `period_kind`, `period_bucket`,
-- `collector_kind`, `collector_id`, `source_row_ref`. Nothing in v1.3's field
-- list is lost; the columns are simply demoted out of the KEY, so whichever way
-- ALIGN-1 is ruled the data is already present and only the derivation moves.
--
-- subject_type: DELIBERATELY NOT CHECK-CONSTRAINED. Adopting the contract's
-- `SubjectKind` domain is PR-1 Rider 2 — a proposed RULING, not a fact. The
-- dossier §3.1 records that v1.3 leaves this domain undefined. A CHECK here
-- would decide it.
--
-- period_bucket: the column exists and NOTHING derives it. Whether the bucket is
-- the period the value DESCRIBES (v1.3 §2.6 step 5) or the CAPTURE DAY computed
-- by the sink from `captured_at` (contract §7.1, PR-1 Rider 4) is unresolved
-- (register M6). It is NULLABLE for exactly that reason: NOT NULL would force a
-- derivation to exist at write time and thereby pick a side. No described-period
-- vs capture-day semantics is encoded anywhere in this file.
--
-- source_row_ref: §2.6 steps 3-4 ("Default non-import `source_row_ref`
-- deterministically"; for CSV, "file hash plus stable row locator"). The
-- derivation itself is dossier register M2 and is NOT pinned here.
--
-- observations_live_cell: owner ruling 3's ratified local half,
-- `UNIQUE(dedup_key) WHERE superseded_by IS NULL`. The index enforces EXACTLY
-- ONE LIVE ROW PER EVIDENCE CELL while superseded and subordinate rows
-- accumulate freely as append-only history. A FULL unique constraint over
-- `dedup_key` is EXPLICITLY PROHIBITED (v1.3 §2.6 step 5): it rejects the second
-- row outright, which makes supersession — the only conflict mechanism this
-- table permits — physically impossible to record, and it is what a naive
-- reading of "the uniqueness constraint is (…)" produces. The index is org-free
-- because ruling 3's LOCAL rule is org-free (the local store is single-tenant);
-- the cloud mirror's `UNIQUE(org_id, dedup_key) WHERE superseded_by IS NULL` is
-- NOT created here and is not this unit's scope.
--
-- CHECKS (§2.6 step 7 — "checks for enum values, timestamps, non-self
-- supersession, and valid tombstones"). Both enum vocabularies constrained below
-- are named VERBATIM by §2.6's column list, so constraining them is
-- transcription, not a decision; `subject_type`, `import_runs.status` and
-- `sync_eligibility` are left unconstrained precisely because §2.6 does not name
-- their vocabularies. Timestamp checks are SHAPE checks only — the authoritative
-- validator is `isTimezoneAnchoredInstant` in src/shared/observation-quality.js,
-- which the write path calls before any comparison and which SQLite cannot
-- express. A GLOB looser than the real rule is honest; one tighter than it would
-- reject rows the kernel accepts.
CREATE TABLE IF NOT EXISTS import_runs (
  id            TEXT    PRIMARY KEY,            -- client UUID (device-minted)
  org_id        TEXT,                           -- mapped org; NULL before enrollment
  started_at    TEXT    NOT NULL,
  finished_at   TEXT,                           -- NULL while running
  status        TEXT    NOT NULL,               -- vocabulary unpinned by §2.6
  source_kind   TEXT    NOT NULL,               -- e.g. 'csv' | 'api' | 'manual'
  source_ref    TEXT,                           -- file path / endpoint / stable reference
  source_hash   TEXT,                           -- §2.6 step 4: CSV file hash
  agent         TEXT,                           -- collecting agent
  device_id     TEXT,                           -- originating device
  stats_json    TEXT    NOT NULL DEFAULT '{}',  -- structured stats
  facets_json   TEXT    NOT NULL DEFAULT '{}',  -- structured facets
  created_at    TEXT    NOT NULL,
  CHECK (started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (finished_at IS NULL OR finished_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*')
);
CREATE INDEX IF NOT EXISTS idx_import_runs_started
  ON import_runs (started_at DESC);
CREATE TABLE IF NOT EXISTS subject_tombstones (
  id            INTEGER PRIMARY KEY,            -- surrogate: single-column FK target
  subject_ref   TEXT    NOT NULL,               -- §7.2 derivation
  tombstone_at  TEXT    NOT NULL,               -- receiver clock at tombstone time
  account_id    TEXT    NOT NULL,               -- local lineage
  reason        TEXT,
  created_at    TEXT    NOT NULL,
  UNIQUE (subject_ref, tombstone_at),
  -- "valid tombstones": a tombstone_at that is not an instant cannot be compared
  -- to captured_at, and D10 is decided SOLELY by that comparison.
  CHECK (tombstone_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*')
);
CREATE INDEX IF NOT EXISTS idx_subject_tombstones_ref
  ON subject_tombstones (subject_ref, tombstone_at DESC);
CREATE TABLE IF NOT EXISTS observations (
  id                    TEXT    PRIMARY KEY,    -- client UUID (device-minted)

  -- identity (stored, never derived here — see DEDUP_KEY in the header)
  dedup_key             TEXT    NOT NULL,       -- OPAQUE; computed upstream
  capture_seq           INTEGER NOT NULL,       -- monotonic per dedup_key (contract §8.5)

  -- local subject identity plus mapped org
  org_id                TEXT,                   -- NULL before enrollment. NOT a key column,
                                                -- so SQLite NULL-distinctness never reaches
                                                -- the live-cell index (dossier §2.3).
  subject_type          TEXT    NOT NULL,       -- device-local; domain deliberately unconstrained
  subject_id            TEXT    NOT NULL,       -- device-local
  subject_ref           TEXT    NOT NULL,       -- normalized subject identity (§7.2); tombstone join key

  -- platform and metric key
  platform_key          TEXT    NOT NULL,       -- device-local config-slot label ('instagram_2')
  metric_key            TEXT    NOT NULL,

  -- period attributes (NO derivation implemented here)
  period_kind           TEXT,
  period_bucket         TEXT,

  -- value and captured_at
  value                 INTEGER,                -- integer|null in v1; NULL = evidence of absence
  value_kind            TEXT,
  absent_reason         TEXT,                   -- only meaningful when value IS NULL
  captured_at           TEXT    NOT NULL,       -- evidence time, COLLECTOR clock
  received_at           TEXT    NOT NULL,       -- RECEIVER clock only (the D4 fix). The write path
                                                -- takes this from a caller-supplied receiver clock
                                                -- and NEVER from the payload's own clock.

  -- provenance
  collector_kind        TEXT    NOT NULL,
  collector_id          TEXT,
  quality_kind          TEXT    NOT NULL,
  quality_claimed       TEXT,                   -- pre-clamp claim, persisted (contract §7.1)
  quality_detail        TEXT,                   -- "source detail"
  confidence            REAL,                   -- "confidence"

  -- run ID and stable source-row reference
  import_run_id         TEXT    REFERENCES import_runs(id) ON DELETE RESTRICT,
  source_row_ref        TEXT    NOT NULL,

  -- supersession
  superseded_by         TEXT    REFERENCES observations(id) ON DELETE RESTRICT,

  -- tombstone / sync metadata
  supersedes_tombstone  INTEGER REFERENCES subject_tombstones(id) ON DELETE RESTRICT,
  sync_eligibility      TEXT,                   -- vocabulary unpinned by §2.6
  synced_at             TEXT,                   -- NULL = unsynced (see the unsynced index)

  created_at            TEXT    NOT NULL,

  CHECK (collector_kind IN ('api', 'dom_scrape', 'csv_export', 'manual')),
  CHECK (quality_kind   IN ('exact', 'manual', 'proxy', 'rounded', 'unknown')),
  CHECK (quality_claimed IS NULL
         OR quality_claimed IN ('exact', 'manual', 'proxy', 'rounded', 'unknown')),

  CHECK (captured_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (received_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),

  -- Non-self supersession.
  CHECK (superseded_by IS NULL OR superseded_by <> id),

  -- An absence reason is only meaningful on a value-absent row. Stated in ONE
  -- direction on purpose: the kernel's `evaluateRecord` distinguishes 'partial'
  -- (absent WITH a reason) from 'absent' (absent WITHOUT one), so a
  -- biconditional CHECK would make a disposition the kernel defines
  -- unrepresentable.
  CHECK (absent_reason IS NULL OR value IS NULL),

  CHECK (capture_seq >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS observations_live_cell
  ON observations (dedup_key)
  WHERE superseded_by IS NULL;
CREATE INDEX IF NOT EXISTS idx_observations_subject_metric_time
  ON observations (subject_type, subject_id, metric_key, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_observations_subject_ref_metric_time
  ON observations (subject_ref, metric_key, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_observations_run
  ON observations (import_run_id);
CREATE INDEX IF NOT EXISTS idx_observations_superseded_by
  ON observations (superseded_by);
CREATE INDEX IF NOT EXISTS idx_observations_dedup_seq
  ON observations (dedup_key, capture_seq DESC);
CREATE INDEX IF NOT EXISTS idx_observations_unsynced
  ON observations (received_at)
  WHERE synced_at IS NULL;
