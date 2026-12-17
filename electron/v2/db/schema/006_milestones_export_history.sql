-- Stage 2 (3.5 rewrite): milestones and export_history tables.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). New tables
-- and indexes use IF NOT EXISTS — belt-and-suspenders matching 001–005. No
-- ALTER TABLE ... ADD COLUMN here (no existing tables are modified), so no
-- bare-ALTER gotcha applies. The sort key 006_ places this after 005_.
--
-- Source-of-truth: both tables are SQLite-NATIVE (no JSON store for either).
-- Writes go through the v2 write-models under withTransaction() and are
-- lock-guarded via LOCK_MILESTONES / LOCK_EXPORT_HISTORY in electron/shared/locks.js.

-- ===========================================================================
-- 1) milestones — artist-level dated event markers.
--    Scope: account (artist), NEVER persona-scoped. Milestones appear on the
--    Trends chart and in the Export report. Each call to createMilestone mints
--    a new row (user-created events are intentionally not deduplicated); the
--    caller is responsible for not creating duplicates if that matters in the
--    UI. CASCADE: milestones are fully owned by the account.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS milestones (
  id             TEXT    PRIMARY KEY,
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  milestone_date TEXT    NOT NULL,  -- 'YYYY-MM-DD' local date
  label          TEXT    NOT NULL,
  created_at     TEXT    NOT NULL
);

-- Primary lookup: all milestones for an account, chronological.
CREATE INDEX IF NOT EXISTS idx_milestones_account_date
  ON milestones (account_id, milestone_date);

-- ===========================================================================
-- 2) export_history — one row per completed report/spreadsheet export.
--    account_id is NULLABLE because some exports are workspace-wide (no single
--    artist). Indexed so per-account recent-exports queries stay fast.
--    Append-only ledger: created_at only (no updated_at). Pruning is done at
--    read time via LIMIT, not by deleting rows, so the full audit trail survives.
--    kind    : 'report' | 'spreadsheet'
--    format  : 'pdf' | 'excel' | 'csv' | 'web' | 'google-sheets'
--    file_path: the saved file path, a share URL, or a Google Sheets URL;
--               NULL for web/preview exports that produce no persistent artifact.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS export_history (
  id           TEXT    PRIMARY KEY,
  account_id   TEXT    REFERENCES accounts(id) ON DELETE SET NULL,
  kind         TEXT    NOT NULL,  -- 'report' | 'spreadsheet'
  format       TEXT    NOT NULL,  -- 'pdf' | 'excel' | 'csv' | 'web' | 'google-sheets'
  range_label  TEXT,              -- human-readable date range, e.g. 'Jan–Mar 2026'
  file_path    TEXT,              -- saved file path / share value; NULL = no artifact
  created_at   TEXT    NOT NULL
);

-- Per-account recent-exports query (most common access pattern).
CREATE INDEX IF NOT EXISTS idx_export_history_account_created
  ON export_history (account_id, created_at DESC);

-- Workspace-wide (account_id IS NULL) recent-exports query.
CREATE INDEX IF NOT EXISTS idx_export_history_created
  ON export_history (created_at DESC);
