-- Migration 013: Health observability — structured error codes + health_events.
--
-- ADDITIVE ONLY. This file runs exactly once per database (tracked by filename
-- in schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). Uses
-- ALTER TABLE which is safe on SQLite when adding nullable columns, and
-- CREATE TABLE IF NOT EXISTS for the new table.
--
-- Foundation for the Health screen (docs/release-3.6/ERROR-TAXONOMY.md is the
-- content map). Two changes:
--
-- 1) scrape_runs gains STRUCTURED error columns. Today failures carry only the
--    free-text error_message, so the renderer pattern-matches strings
--    (lib.js humanizeRunError). The Health screen needs stable codes:
--
--      error_code   TEXT — one canonical code from ERROR-TAXONOMY.md
--                   (e.g. 'TIKTOK_THROTTLED_OR_CHALLENGED', 'E_SESSION_MISSING').
--                   NULL = legacy row or non-failure; the read model falls back
--                   to classifying error_message at read time.
--      error_detail TEXT — JSON blob of technical context for the expandable
--                   "details" block (raw error, artifact paths, http status…).
--                   NULL = none captured.
--
--    Population happens in the write model (finishRun classifies via
--    electron/shared/error-codes.js when the caller does not pass a code).
--    Pre-existing rows retain NULL — read-time fallback keeps history honest.
--
-- 2) health_events — destination for failures that today are CONSOLE-ONLY or
--    silently swallowed (ERROR-TAXONOMY.md "Gaps" section): SQLite mirror
--    failures, session-storage write failures / corrupt-JSON clears, background
--    OAuth token revocation, scrape-gate drain timeouts. These have no
--    scrape_runs row to hang off, so the Health screen cannot see them without
--    this table.
--
--      source        — emitting subsystem ('store', 'sessions', 'connectors',
--                      'scrape-gate', 'sheets', 'capture', …)
--      error_code    — canonical code (always set; events are born classified)
--      account_id    — nullable; not every event is account-scoped
--      platform_key  — nullable; not every event is platform-scoped
--      message       — one plain-language sentence (resolved at write time)
--      detail_json   — JSON technical context for the expandable block
--      acknowledged_at — same dismissal semantics as scrape_runs (migration
--                      012): NULL = live; first acknowledgement timestamp wins;
--                      rows are never deleted by dismissal (history stays
--                      honest). Retention pruning is a separate maintenance
--                      path honoring analyticsRetentionDays.

ALTER TABLE scrape_runs ADD COLUMN error_code TEXT;
ALTER TABLE scrape_runs ADD COLUMN error_detail TEXT;

CREATE TABLE IF NOT EXISTS health_events (
  id              TEXT PRIMARY KEY,
  occurred_at     TEXT NOT NULL,
  source          TEXT NOT NULL,
  error_code      TEXT NOT NULL,
  account_id      TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  platform_key    TEXT,
  message         TEXT,
  detail_json     TEXT NOT NULL DEFAULT '{}',
  acknowledged_at TEXT
);

-- The Health timeline reads newest-first and the pill counts unacknowledged
-- recent events — both want this index.
CREATE INDEX IF NOT EXISTS idx_health_events_occurred
  ON health_events (occurred_at DESC);
