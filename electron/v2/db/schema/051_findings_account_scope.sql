-- Migration 051: account-scope the findings roster, and keep the address it is about.
--
-- =====================================================================
-- WHY THIS FILE EXISTS — THE DEFECT IT CLOSES
-- =====================================================================
-- 045/046 stored a roster with NO ACCOUNT DIMENSION while the runner
-- (`electron/v2/findings/runner.js`) has always evaluated ONE ACCOUNT AT A TIME.
-- The two facts together produce a silent cross-account wipe:
-- `publishRoster` stamped `superseded_at_generation` over EVERY live row before
-- upserting the incoming roster, so publishing account B's roster — including
-- the legitimately EMPTY roster an account with no history produces — retired
-- account A's live findings, and `readCurrentGeneration` then reported nothing
-- live at all. `generation` was likewise one global counter, so two accounts
-- competed for the same monotonic sequence.
--
-- The identity digest cannot rescue this on its own. `identity_fp` is the
-- engine's R18 fingerprint over (detector, entity, platform, metric, window,
-- direction, qualifier) and NONE of those name an account: the findings adapter
-- addresses account-level series as `entity = 'account:<platform>'`
-- (`electron/v2/findings/adapter.js:429`), so two accounts on ONE platform
-- produce BYTE-IDENTICAL fingerprints for the same window. With
-- `identity_fp` as the whole primary key, account B's row would UPSERT ON TOP OF
-- account A's. Scoping therefore has to reach the KEY, not just add a column.
--
-- =====================================================================
-- WHERE THE SCOPE LIVES: PERSISTENCE, NOT THE ENGINE
-- =====================================================================
-- The account is NOT folded into the hashed R14 record, and `identityFp` keeps
-- exactly the bytes it always had. Three reasons, in order of weight:
--
--   1. `findings_root` is an R16 CONVERGENCE VALUE. It must be a function of the
--      evidence and of nothing else, so that two devices holding the same U for
--      the same account reproduce it. Hashing a local account id into the record
--      would make the root a function of a local string.
--   2. `electron/v2/engine/**` is a mechanical transliteration of
--      `ops/explore-engine-lab/src/**`, pinned byte-for-byte by
--      `tests/engine-lab-equivalence.test.js` and by the backtest oracle. The lab
--      has no account concept at all; an engine-side account field would fork the
--      two trees and invalidate the recorded fixtures for no gain.
--   3. The engine is ALREADY per-account-pure: the runner replays exactly one
--      account's observations into a fresh in-memory store per call. The account
--      is a property of the CALL, not of the computation — so it belongs where
--      calls are recorded, which is here.
--
-- The composite key `(account_id, identity_fp)` is what makes the scope real:
-- one account's roster can never address, supersede, or overwrite another's, and
-- `generation` becomes a PER-ACCOUNT counter.
--
-- =====================================================================
-- THE ADDRESS TUPLE IS NOW STORED — IT WAS BEING DISCARDED
-- =====================================================================
-- The engine publishes `identityTuples` index-aligned with `records`
-- (`electron/v2/engine/findings.js:846-856`) precisely because "identityFp is a
-- digest and cannot be read backwards". 045 stored the digest and threw the
-- tuple away, and stored `window_start`/`window_end` as NULL on every row
-- because the R14 record itself carries no window. The consequence is that a
-- read model could name WHICH findings the device holds only by re-running the
-- engine.
--
-- The six address fields plus the window are therefore columns now. They are
-- NOT hashed, they are not part of `findings_root`, and they change no
-- convergence value: they are the CARRIED-FORWARD spelling of the address the
-- digest was taken over, exactly as the engine hands it out. Together with the
-- evidence vector 045 already stored (which carries the baselines, thresholds,
-- denominators and current values each detector measured) they are the whole
-- input a presentation read model needs — no guessing, and no second engine run.
--
-- ALL SEVEN ARE NULLABLE, AS ONE GROUP. A caller that has the tuple stores it; a
-- caller that does not stores NULL rather than a fabricated address, the same
-- rule 045 already applied to the window. The CHECK below makes the group
-- all-or-nothing so a half-known address cannot exist.
--
-- `qualifier` is stored as '' when the detector has none. That is the engine's
-- own single spelling of "no qualifier" (`makeCandidate`, detectors/shared.js),
-- and keeping it here means the stored address renders the same string the
-- fingerprint was taken over.
--
-- =====================================================================
-- BACKFILL: PRE-051 ROWS ARE PARKED, NOT GUESSED
-- =====================================================================
-- Existing rows carry no recoverable account. Nothing in the row names one:
-- `evaluated_over_json` is `store.upstreamRoots()` (merkle roots), the identity
-- digest is one-way, and the address fields did not exist. The account is
-- genuinely unrecoverable — not merely inconvenient to recover.
--
-- So they are attributed to the sentinel `'unattributed:pre-051'`, which is not
-- a valid account id and is documented here as meaning exactly "published before
-- this migration existed; the publishing account was never recorded". Nothing is
-- deleted and no history is destroyed: every row keeps its payload, its
-- `first_seen_generation`, its supersession stamp and its local-only
-- `seen_at`/`suppressed_until`. What changes is that those rows are invisible to
-- every REAL account's reads, which is the honest outcome — a roster we cannot
-- attribute must not be presented as any particular account's.
--
-- The alternative — attributing them to the workspace's single account because
-- development happened to use one — was rejected: it manufactures an R21
-- `first_seen_generation` history for an account that may not have produced it,
-- and it is wrong by construction on precisely the multi-account database this
-- migration exists to make safe. The cost of the sentinel is one generation of
-- re-derivation: findings are LOCAL RECOMPUTATION over evidence, so the next
-- scrape of each account republishes that account's roster in full.
--
-- =====================================================================
-- WHY A TABLE REBUILD, AND WHY IT IS SAFE HERE
-- =====================================================================
-- SQLite cannot widen a PRIMARY KEY with ALTER TABLE, and the whole defect is
-- that the primary key is too narrow. The rebuild is the standard rename-copy-
-- drop, and this pair of tables is unusually safe to rebuild:
--   * NEITHER TABLE IS A FOREIGN-KEY TARGET. 045 and 046 both declare no foreign
--     keys and nothing in the tree references them (grep: the only readers are
--     `electron/v2/write-models/findings.js` and
--     `electron/v2/findings/notify-lane.js`), so no cascade can fire.
--   * neither table is publishable — `electron/v2/sync/never-publish.js` is a
--     fail-closed permit list whose `PUBLISHABLE_TABLES` is exactly
--     ['observations'] — so no rebuilt row can enter a sync envelope, and this
--     file touches no sync module.
--   * the runner takes a pre-migration backup before the first pending file.
--
-- THE OLD INDEXES ARE DROPPED BEFORE THE RENAME, DELIBERATELY. `ALTER TABLE …
-- RENAME TO` carries a table's indexes across under their ORIGINAL NAMES. Left
-- in place, the `CREATE INDEX IF NOT EXISTS` statements below would find those
-- names already taken and silently do nothing, and the subsequent `DROP TABLE`
-- of the old table would then take the only copies with it — leaving the new
-- table with no indexes at all and the roster-order UNIQUE guarantee gone.
--
-- 045 AND 046 ARE NOT EDITED. They are already applied on stage0-side databases;
-- an in-place edit would leave the file and the live schema permanently
-- divergent with no way to self-heal, which is exactly what the MIG-2 deep ghost
-- audit exists to catch. The audit replays the WHOLE applied set, so it sees
-- 045 → 046 → 051 and expects precisely the shape this file leaves behind.
--
-- =====================================================================
-- CONVENTIONS (as 045/046)
-- =====================================================================
-- Runs exactly once per database, inside the migration runner's own
-- BEGIN/COMMIT (see migrate.js — do NOT add transaction control here).
-- STATEMENTS ARE COMMENT-ADJACENT ON PURPOSE: migrate.js `_extractDeclaredTables`
-- anchors on start-of-string or `;`, so all prose lives in this header and the
-- statements run back to back. The tables this file declares are `findings` and
-- `finding_notifications` — the same names they had — so the runner's post-apply
-- materialization check asserts exactly the right thing.
--
-- NO FOREIGN KEYS, DELIBERATELY — including to `accounts`. This file must apply
-- on the FRESH-041 fixture (`tests/fu-sy-6-migration-freeze.test.js`) and on the
-- hand-applied schema sweep in `tests/findings-notify-lane.test.js`, neither of
-- which guarantees the ordering or presence this file would depend on. The
-- account id is validated by the write model, which is where a named error can
-- be raised instead of a constraint number.
DROP INDEX IF EXISTS findings_roster_order;
DROP INDEX IF EXISTS idx_findings_generation;
DROP INDEX IF EXISTS idx_findings_live_order;
ALTER TABLE findings RENAME TO findings_pre051;
CREATE TABLE IF NOT EXISTS findings (
  account_id                TEXT    NOT NULL,       -- the account this roster was evaluated FOR
  identity_fp               TEXT    NOT NULL,       -- R14 identity digest / RUL-12 stable id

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

  -- the ADDRESS the identity digest was taken over, carried forward not re-derived.
  -- All six move as one group with the window (see the CHECK below).
  detector_id               TEXT,
  entity                    TEXT,
  platform                  TEXT,
  metric                    TEXT,
  direction                 TEXT,
  qualifier                 TEXT,                   -- '' is the engine's one spelling of "none"

  -- publication bookkeeping (generation is PER ACCOUNT)
  first_seen_generation     INTEGER NOT NULL,       -- R21; set once, never overwritten
  evaluated_over_json       TEXT    NOT NULL,       -- R29(c)
  findings_root             TEXT    NOT NULL,       -- R14
  generation                INTEGER NOT NULL,
  superseded_at_generation  INTEGER,                -- NULL = on this account's current roster

  -- clocks (caller-supplied; the engine reads no clock)
  created_at                TEXT    NOT NULL,
  updated_at                TEXT    NOT NULL,

  -- LOCAL-ONLY, NEVER SYNCED (R-P1 / R32). publishRoster never touches these.
  seen_at                   TEXT,
  suppressed_until          TEXT,

  PRIMARY KEY (account_id, identity_fp),

  CHECK (length(account_id) > 0),
  CHECK (length(identity_fp) > 0),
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
  -- the address is all-or-nothing: a half-known address is not an address
  CHECK ((detector_id IS NULL) = (entity IS NULL)),
  CHECK ((detector_id IS NULL) = (platform IS NULL)),
  CHECK ((detector_id IS NULL) = (metric IS NULL)),
  CHECK ((detector_id IS NULL) = (direction IS NULL)),
  CHECK ((detector_id IS NULL) = (qualifier IS NULL)),
  -- and an address always carries the window it was fingerprinted with
  CHECK (detector_id IS NULL OR window_start IS NOT NULL),
  CHECK (detector_id IS NULL OR length(detector_id) > 0),
  CHECK (entity IS NULL OR length(entity) > 0),
  CHECK (platform IS NULL OR length(platform) > 0),
  CHECK (metric IS NULL OR length(metric) > 0),
  CHECK (direction IS NULL OR direction IN ('up', 'down', 'n/a')),
  CHECK (generation >= 0),
  CHECK (first_seen_generation >= 0 AND first_seen_generation <= generation),
  CHECK (superseded_at_generation IS NULL OR superseded_at_generation > generation),
  CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (seen_at IS NULL OR seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'),
  CHECK (suppressed_until IS NULL OR suppressed_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*')
) STRICT;
INSERT INTO findings (
  account_id, identity_fp, tier, status, schema_version,
  evidence_unit, evidence_json, rank_inputs_json, rank_score_micros, order_key,
  window_start, window_end,
  detector_id, entity, platform, metric, direction, qualifier,
  first_seen_generation, evaluated_over_json, findings_root,
  generation, superseded_at_generation, created_at, updated_at,
  seen_at, suppressed_until
)
SELECT
  'unattributed:pre-051', identity_fp, tier, status, schema_version,
  evidence_unit, evidence_json, rank_inputs_json, rank_score_micros, order_key,
  window_start, window_end,
  NULL, NULL, NULL, NULL, NULL, NULL,
  first_seen_generation, evaluated_over_json, findings_root,
  generation, superseded_at_generation, created_at, updated_at,
  seen_at, suppressed_until
FROM findings_pre051;
DROP TABLE findings_pre051;
CREATE UNIQUE INDEX IF NOT EXISTS findings_roster_order
  ON findings (account_id COLLATE BINARY, order_key COLLATE BINARY, identity_fp COLLATE BINARY);
CREATE INDEX IF NOT EXISTS idx_findings_generation
  ON findings (account_id COLLATE BINARY, generation);
CREATE INDEX IF NOT EXISTS idx_findings_live_order
  ON findings (account_id COLLATE BINARY, order_key COLLATE BINARY) WHERE superseded_at_generation IS NULL;
CREATE INDEX IF NOT EXISTS idx_findings_address
  ON findings (account_id COLLATE BINARY, detector_id COLLATE BINARY, entity COLLATE BINARY);
DROP INDEX IF EXISTS idx_finding_notifications_generation;
DROP INDEX IF EXISTS idx_finding_notifications_entity;
ALTER TABLE finding_notifications RENAME TO finding_notifications_pre051;
CREATE TABLE IF NOT EXISTS finding_notifications (
  account_id                 TEXT    NOT NULL,      -- the account whose roster was decided
  identity_fp                TEXT    NOT NULL,      -- R14 identity digest; matches findings.identity_fp

  -- address fields carried from the engine's identityTuples (never re-derived).
  -- Only the two SEATING needs are duplicated here: entity (per-entity seats) and
  -- detector_id (which rule interrupted). The rest of the address lives on the
  -- `findings` row and is reached by the (account_id, identity_fp) join — a
  -- presentation decision may outlive its roster row, but it never needs the full
  -- address to be a decision.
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

  PRIMARY KEY (account_id, identity_fp),

  CHECK (length(account_id) > 0),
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
INSERT INTO finding_notifications (
  account_id, identity_fp, entity, detector_id,
  presented_tier, engine_tier, demotion_reason,
  first_notified_generation, decided_at_generation, decided_at
)
SELECT
  'unattributed:pre-051', identity_fp, entity, detector_id,
  presented_tier, engine_tier, demotion_reason,
  first_notified_generation, decided_at_generation, decided_at
FROM finding_notifications_pre051;
DROP TABLE finding_notifications_pre051;
CREATE INDEX IF NOT EXISTS idx_finding_notifications_generation
  ON finding_notifications (account_id COLLATE BINARY, decided_at_generation);
CREATE INDEX IF NOT EXISTS idx_finding_notifications_entity
  ON finding_notifications (account_id COLLATE BINARY, entity COLLATE BINARY, first_notified_generation);
