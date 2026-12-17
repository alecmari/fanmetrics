-- Stage 3.6 (Groover hardening): persist the Groover band-dashboard headline
-- KPIs that were previously captured into payload._bandStats and then silently
-- dropped on import (GAP-1). These four counters (Responses received / Shares /
-- Promises to share / Asks to know more) are account-level lifetime totals shown
-- at the top-left of groover.co/en/band/dashboard.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). The runner
-- globs + sorts *.sql by filename and applies any not-yet-recorded file, so the
-- 017 -> 019 gap (018 is reserved for a sibling parallel platform run) is
-- harmless: this CREATE TABLE IF NOT EXISTS is self-contained and order-free.
--
-- Artist-level snapshot, keyed (account_id, platform_key, captured_at) so each
-- distinct captured_at keeps one honest row and a re-capture at the same
-- captured_at is latest-wins (mirrors the audience_demographics / audience_geo
-- snapshot convention in 007). The capture path sets captured_at to the
-- date-only data-through date (createPitchingPayload's _today()), so in practice
-- this is one row per import day; a caller that passes a finer timestamp would
-- get one row per timestamp.
-- platform_key is carried (not hard-coded 'groover') so the table can host other
-- pitching platforms' headline KPIs later without another migration.
--
-- grooviz_balance is reserved (nullable): the Groover credit balance is NOT
-- reliably visible in the discovery screenshots, so the shaper leaves it NULL
-- rather than fabricate a value (see GAP-6). The column exists so a future,
-- verified nav read can fill it without a schema change.

-- ===========================================================================
-- pitch_band_stats — per-platform headline KPI snapshot for pitching dashboards.
--   One row per (account, platform, captured_at). DO UPDATE: re-importing the
--   same day's capture replaces the counters (latest-wins), never duplicates.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS pitch_band_stats (
  id              INTEGER PRIMARY KEY,
  account_id      TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key    TEXT    NOT NULL,
  captured_at     TEXT    NOT NULL,
  feedbacks       INTEGER,
  shared          INTEGER,
  share_promise   INTEGER,
  contacted       INTEGER,
  grooviz_balance INTEGER,
  source          TEXT    NOT NULL DEFAULT 'extension',
  payload_json    TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_pitch_band_stats_account
  ON pitch_band_stats (account_id, platform_key, captured_at);
