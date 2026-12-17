-- Migration 053: findings_publications — the DURABLE record that a pass RAN.
--
-- =====================================================================
-- THE DEFECT THIS CLOSES
-- =====================================================================
-- An EMPTY findings publication was not durable. `publishRoster` succeeded at
-- generation 0 for an account whose evaluation legitimately found nothing (the
-- engine's `refused`/`no_active_rows` path, which DOES publish — its empty
-- roster and its real root are the honest record that this device evaluated),
-- but it inserted no row, so there was nothing on disk carrying that
-- generation. `readCurrentGeneration` reads `rows[0].generation` and therefore
-- answered `generation: null` — the same answer it gives an account that has
-- NEVER been evaluated.
--
-- Two surfaces then said opposite things about the same account, in the same
-- paint:
--   renderer/social/screens/today/view.js  gradingPillHTML → "no findings pass"
--       ("No findings pass has run over this dataset yet."), because
--       today-adapter.js derives `passRan` from `generation !== null`.
--   renderer/social/screens/today/widgets/digest.js  note() → "The detector
--       pass over <artist>'s captures ran and published no finding … A pass
--       that finds nothing is a real result and this is what it looks like.",
--       because it reads the roster's FAMILIES, and an empty family list from a
--       read:true payload is exactly that sentence.
-- Both are honest renderings of what they were handed. What they were handed
-- was ambiguous, and the ambiguity is here, in storage: "no live rows" was
-- being used to mean both "nothing found" and "never looked".
--
-- =====================================================================
-- WHAT THIS TABLE IS
-- =====================================================================
-- ONE ROW PER ACCOUNT, the account's LATEST publication. It is BOOKKEEPING, not
-- convergence state: it records that a publication happened, at which
-- generation, over which root, when, and how many findings it carried. Nothing
-- reads it to decide what a finding SAYS, and nothing here is hashed.
--
-- It is deliberately a LATEST-WINS single row rather than an append-only log.
-- The question it exists to answer is "has a pass ever published for this
-- account, and which generation is current?" — one row answers it in one read,
-- and the full history is already recoverable from `findings` itself, where
-- `first_seen_generation` / `superseded_at_generation` keep every generation an
-- identity lived through and nothing is ever deleted.
--
-- `finding_count` is the SIZE OF THE PUBLISHED ROSTER, including 0. A 0 here is
-- the whole point of the table: it is a MEASURED zero — this device evaluated
-- and published nothing — and it is the fact that separates that from an
-- account with no publication row at all.
--
-- =====================================================================
-- WHY NOT A COLUMN ON `findings`
-- =====================================================================
-- Because the case that needs recording is precisely the case with no
-- `findings` row to hang a column on. That is also why this cannot be solved by
-- reading `superseded_at_generation` alone: an account whose FIRST publication
-- is empty stamps nothing, supersedes nothing, and leaves the table untouched.
--
-- =====================================================================
-- THIS TABLE IS STRUCTURALLY UNPUBLISHABLE — AND NOT BY ITS OWN SAY-SO
-- =====================================================================
-- `electron/v2/sync/never-publish.js` is a FAIL-CLOSED PERMIT LIST whose
-- `PUBLISHABLE_TABLES` is exactly ['observations'], and
-- `electron/v2/sync/outbox.js` (assertPublishable) refuses every table that is
-- not on it. `findings_publications` is therefore unpublishable WITHOUT any
-- edit to the sync layer: default-deny already covers it. Nothing in this
-- migration or in `electron/v2/write-models/findings.js` touches
-- `never-publish.js`, and nothing needs to — adding a name to a denylist would
-- be redundant with the permit list and would disturb the exact-membership pin
-- in `tests/fu-sy-6-migration-freeze.test.js`.
--
-- =====================================================================
-- CONVENTIONS (identical to 045/046)
-- =====================================================================
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-052.
--
-- NO BACKFILL, DELIBERATELY. A pre-053 database holds `findings` rows that were
-- published before this table existed, and their publication instant was never
-- recorded anywhere. Writing a row for them would have to invent a
-- `published_at`, and an invented instant is exactly the fabrication the
-- honest-empty rule exists to prevent. Those accounts simply have no
-- publication row until their next pass — which is the truthful state: this
-- device does not know when they were published. The read path is written for
-- that: it prefers a LIVE ROW's own generation and consults this table only
-- when there is no live row, so an account with live findings and no
-- publication row keeps reporting its real generation exactly as before.
--
-- STATEMENTS ARE COMMENT-ADJACENT ON PURPOSE. migrate.js
-- `_extractDeclaredTables` anchors on start-of-string or `;`, so a comment
-- sitting between one statement's `;` and the next `CREATE TABLE` hides that
-- table from the runner's post-apply materialization check. All prose therefore
-- lives in this header and the statements below run back to back.
--
-- NO FOREIGN KEYS, DELIBERATELY — the same rule 046 states. This file must
-- apply cleanly on a database that has NOT applied 042/043/044 (the FRESH-041
-- fixture in `tests/fu-sy-6-migration-freeze.test.js` builds exactly that), so
-- it references no table outside itself. That includes `accounts`: an FK there
-- would make this a DELETE-cascade target, and the record that a pass ran must
-- outlive roster churn for the same reason presentation history does.
--
-- =====================================================================
-- COLUMN NOTES
-- =====================================================================
--   account_id      the account the roster was evaluated FOR. PRIMARY KEY:
--                   generations are PER ACCOUNT (051) and there is no
--                   device-wide roster, so there is exactly one latest
--                   publication per account and never a global one.
--   generation      the generation this publication took. Strictly increasing
--                   per account — the write model refuses a generation that
--                   does not advance — so a row here is also this account's
--                   high-water mark.
--   findings_root   the R14 merkle root the publication carried. A REFUSED
--                   evaluation has a real root over an empty roster, so this is
--                   never null and never a placeholder.
--   finding_count   how many findings were published. 0 is a MEASURED zero.
--   published_at    the CALLER'S instant, threaded through unchanged. Neither
--                   the engine nor the write model reads a clock, and this
--                   column does not make either of them start.
CREATE TABLE IF NOT EXISTS findings_publications (
  account_id     TEXT    PRIMARY KEY,   -- one latest publication per account (051)
  generation     INTEGER NOT NULL,      -- the generation this publication took
  findings_root  TEXT    NOT NULL,      -- R14 root; real even for an empty roster
  finding_count  INTEGER NOT NULL,      -- roster size; 0 is a MEASURED zero
  published_at   TEXT    NOT NULL,      -- caller-supplied instant; no clock is read here

  CHECK (length(account_id) > 0),
  CHECK (generation >= 0),
  CHECK (length(findings_root) > 0),
  CHECK (finding_count >= 0),
  CHECK (published_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*')
) STRICT;
CREATE INDEX IF NOT EXISTS idx_findings_publications_generation
  ON findings_publications (generation);
