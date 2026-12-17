-- Stage 3.5 (audience sources): stream-source mix per platform.
--
-- ADDITIVE ONLY. This file runs exactly once per database (tracked by filename
-- in schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). New
-- tables and indexes use IF NOT EXISTS as belt-and-suspenders, matching 001–007.
--
-- Artist-level: keys on account_id (the artist / tenant), NOT on persona_id.
-- Streaming source mix is account-scoped, not persona-scoped.

-- ===========================================================================
-- 1) audience_sources — per-platform stream-source breakdowns (Library, Browse,
--    Playlist, Station, Editorial, Organic, etc.). One row per source per
--    captured_at slice. DO UPDATE: re-importing the same snapshot replaces the
--    stale percentage in place.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS audience_sources (
  id           INTEGER PRIMARY KEY,
  account_id   TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key TEXT    NOT NULL,
  captured_at  TEXT    NOT NULL,
  source       TEXT    NOT NULL,
  percentage   REAL,
  payload_json TEXT    NOT NULL DEFAULT '{}',
  created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, platform_key, captured_at, source)
);

CREATE INDEX IF NOT EXISTS idx_audience_sources_account
  ON audience_sources (account_id, platform_key, captured_at);
