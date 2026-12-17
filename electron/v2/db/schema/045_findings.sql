-- Migration 045: findings — the published finding roster (R14 records).
--
-- =====================================================================
-- WHAT THIS TABLE IS
-- =====================================================================
-- One row per PUBLISHED FINDING IDENTITY. A publishing run hands the whole
-- roster over at once and the write model
-- (`electron/v2/write-models/findings.js`) replaces the generation in a single
-- transaction. The row is the R14 record: identity, tier, status, the
-- quantized evidence vector WITH its unit, the rank inputs, the total, the
-- ordering key and the schema version — the same field set the engine's
-- `findings.js` emits, stored rather than recomputed.
--
-- NOT A HISTORY LOG, AND NOT A DELETE TARGET. A finding that leaves the roster
-- is STAMPED (`superseded_at_generation`), never deleted: history is never
-- silently destroyed. What the table does NOT keep is a separate payload
-- snapshot per generation — one row per identity carries its LATEST payload
-- plus the supersession bookkeeping. Read helpers say so in their own words.
--
-- =====================================================================
-- THIS TABLE IS STRUCTURALLY UNPUBLISHABLE — AND NOT BY ITS OWN SAY-SO
-- =====================================================================
-- `electron/v2/sync/never-publish.js` is a FAIL-CLOSED PERMIT LIST whose
-- `PUBLISHABLE_TABLES` is exactly ['observations'], and
-- `electron/v2/sync/outbox.js` (assertPublishable, :286) refuses every table
-- that is not on it. A findings table is therefore unpublishable WITHOUT any
-- edit to the sync layer: default-deny already covers it. Nothing in this
-- migration or in the matching write model touches
-- `electron/v2/sync/never-publish.js`, and nothing needs to — adding a name to
-- the denylist would be redundant with the permit list and would disturb the
-- exact-membership pin in `tests/fu-sy-6-migration-freeze.test.js`.
--
-- =====================================================================
-- MICROS ARE DECIMAL TEXT. NEVER REAL, NEVER INTEGER.
-- =====================================================================
-- §9: BigInt everywhere; SQL aggregates over consensus values are BANNED.
-- `rank_score_micros` is a decimal-digit STRING and the CHECK below enforces
-- that grammar. This matters more than it looks: SQLite's STRICT mode still
-- applies TEXT affinity, so binding the REAL 1.5 to a TEXT column converts it
-- losslessly to '1.5' and STRICT alone would ACCEPT it. The digits-only GLOB
-- pair is what actually refuses a REAL (or a float-formatted magnitude such as
-- '1.0e+21'), and it is the reason no consumer may SUM/MAX/CAST this column:
-- the value routinely exceeds what an IEEE double can hold exactly.
--
-- =====================================================================
-- ORDERING (§9)
-- =====================================================================
-- `order_key` is the engine's `buildOrderKey` output: a fixed 20-digit
-- COMPLEMENTED score, then ':', then the identity fingerprint, so ASCENDING
-- bytewise order reproduces roster order (score DESCENDING, identityFp
-- ascending) exactly. A CONSUMER MUST NEVER PARSE A SCORE OUT OF IT. It is an
-- opaque sort token; the score lives in `rank_score_micros` and the terms live
-- in `rank_inputs_json`.
-- The unique index spells `COLLATE BINARY` on both columns. TEXT already
-- defaults to BINARY collation in SQLite, so this is not a behaviour change —
-- §9 wants the byte ordering stated rather than inherited, because the whole
-- ordering guarantee rests on it.
--
-- =====================================================================
-- LOCAL-ONLY COLUMNS (R-P1 / R32)
-- =====================================================================
-- `seen_at` and `suppressed_until` are DEVICE-LOCAL user state. They are never
-- synced, never part of `findings_root`, and `publishRoster` never writes or
-- clears them — a republish preserves whatever the local user did.
--
-- =====================================================================
-- CONVENTIONS
-- =====================================================================
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-044.
--
-- STATEMENTS ARE COMMENT-ADJACENT ON PURPOSE. migrate.js
-- `_extractDeclaredTables` anchors on start-of-string or `;`, so a comment
-- sitting between one statement's `;` and the next `CREATE TABLE` hides that
-- table from the runner's post-apply materialization check. All per-table
-- prose therefore lives in this header and the statements below run back to
-- back. The FIRST `CREATE TABLE` in a file is unreachable by that parser
-- regardless (042 and 041 have the same property), so the `CREATE UNIQUE INDEX
-- ... ON findings` immediately after this table is what fails loudly if the
-- table did not materialize.
--
-- NO FOREIGN KEYS, DELIBERATELY. This file must apply cleanly on a database
-- that has NOT yet applied 042/043/044 — the FRESH-041 fixture in
-- `tests/fu-sy-6-migration-freeze.test.js` builds exactly that database — so it
-- references no table outside itself.
--
-- =====================================================================
-- COLUMN NOTES
-- =====================================================================
--   identity_fp                the R14 identity digest; the RUL-12 stable id.
--   schema_version             'findings-v1' today. Deliberately NOT pinned by
--                              a CHECK to a single literal: a future
--                              'findings-v2' must be storable without a schema
--                              migration, and the write model is what refuses
--                              a version it does not understand.
--   evidence_unit              pinned to 'micros'. There is no second unit.
--   evidence_json              JSON ARRAY of {k, vMicros}; vMicros are decimal
--                              STRINGS. Per-element grammar is the write
--                              model's job — SQLite CHECKs cannot walk an
--                              array — so this enforces only "a JSON array".
--   rank_inputs_json           JSON OBJECT {tierMicros, recencyMicros,
--                              magnitudeMicros, preScoreMicros, diversityK
--                              (plain int), diversityNum, diversityDen,
--                              diversifiedMicros}; every *Micros is a decimal
--                              string. Published alongside the total so a
--                              divergence between two devices localises to a
--                              term instead of stopping at "the scores differ".
--   window_start/window_end    day keys, NULLABLE AS A PAIR. The R14 record the
--                              engine emits carries no window (see the record
--                              literal in the engine's findings.js), so a
--                              caller that has the window supplies it and a
--                              caller that does not stores NULL rather than a
--                              fabricated date. Both or neither.
--   first_seen_generation      R21. Set once, on first insert, and NEVER
--                              overwritten by a republish.
--   evaluated_over_json        R29(c) — the U the roots were computed over.
--   findings_root              R14 merkle root of the published roster.
--   generation                 the publishing generation of the payload in
--                              THIS row.
--   superseded_at_generation   NULL while the identity is on the current
--                              roster; otherwise the generation at which it
--                              left. Strictly greater than `generation`, which
--                              is why publication generations must advance.
CREATE TABLE IF NOT EXISTS findings (
  identity_fp               TEXT    PRIMARY KEY,    -- R14 identity digest / RUL-12 stable id

  -- classification
  tier                      TEXT    NOT NULL,       -- engine TIERS, exactly
  status                    TEXT    NOT NULL,       -- engine status domain, exactly
  schema_version            TEXT    NOT NULL,       -- 'findings-v1'

  -- evidence and scoring (ALL micros are decimal TEXT — never REAL, never INTEGER)
  evidence_unit             TEXT    NOT NULL,       -- 'micros'
  evidence_json             TEXT    NOT NULL,       -- JSON array of {k, vMicros}
  rank_inputs_json          TEXT    NOT NULL,       -- JSON object of per-term micros
  rank_score_micros         TEXT    NOT NULL,       -- decimal digits; may exceed 2^53
  order_key                 TEXT    NOT NULL,       -- opaque sort token; NEVER parse a score out

  -- the window the finding describes (both or neither)
  window_start              TEXT,
  window_end                TEXT,

  -- publication bookkeeping
  first_seen_generation     INTEGER NOT NULL,       -- R21; set once, never overwritten
  evaluated_over_json       TEXT    NOT NULL,       -- R29(c)
  findings_root             TEXT    NOT NULL,       -- R14
  generation                INTEGER NOT NULL,
  superseded_at_generation  INTEGER,                -- NULL = on the current roster

  -- clocks (caller-supplied; the engine reads no clock)
  created_at                TEXT    NOT NULL,
  updated_at                TEXT    NOT NULL,

  -- LOCAL-ONLY, NEVER SYNCED (R-P1 / R32). publishRoster never touches these.
  seen_at                   TEXT,
  suppressed_until          TEXT,

  CHECK (tier IN ('notify', 'badge', 'log')),
  CHECK (status IN ('active', 'suppressed')),
  CHECK (length(schema_version) > 0),
  CHECK (evidence_unit = 'micros'),
  CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array'),
  CHECK (json_valid(rank_inputs_json) AND json_type(rank_inputs_json) = 'object'),
  CHECK (json_valid(evaluated_over_json)),
  -- decimal-digit grammar: this, not STRICT, is what refuses a REAL
  CHECK (rank_score_micros GLOB '[0-9]*' AND NOT rank_score_micros GLOB '*[^0-9]*'),
  -- 20 complemented digits, ':', then the identity fingerprint
  CHECK (order_key GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]:*'),
  CHECK (length(findings_root) > 0),
  CHECK ((window_start IS NULL) = (window_end IS NULL)),
  CHECK (window_start IS NULL OR window_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CHECK (window_end IS NULL OR window_end GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CHECK (window_start IS NULL OR window_start <= window_end),
  CHECK (generation >= 0),
  CHECK (first_seen_generation >= 0 AND first_seen_generation <= generation),
  CHECK (superseded_at_generation IS NULL OR superseded_at_generation > generation),
  CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (seen_at IS NULL OR seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (suppressed_until IS NULL OR suppressed_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*')
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS findings_roster_order
  ON findings (order_key COLLATE BINARY, identity_fp COLLATE BINARY);
CREATE INDEX IF NOT EXISTS idx_findings_generation
  ON findings (generation);
CREATE INDEX IF NOT EXISTS idx_findings_live_order
  ON findings (order_key COLLATE BINARY) WHERE superseded_at_generation IS NULL;
