-- Migration 030: release_geo (account_id, release_id) covering index.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE INDEX uses
-- IF NOT EXISTS as belt-and-suspenders, matching 001-029. No data change.
--
-- THE FEATURE THIS ENABLES
--   The §1 perf fix collapsed loadReleaseGeoAll's per-release N+1 loop into ONE
--   account-wide scan (audience-read-model.js):
--     SELECT release_id, platform_key, code, listeners, captured_at
--       FROM release_geo WHERE account_id = ? ORDER BY release_id, captured_at DESC
--   The existing 024 indexes lead with release_id (idx_release_geo_release) or
--   (account_id, platform_key, captured_at) (idx_release_geo_account) — neither
--   serves an account_id-then-release_id grouped scan without a sort step. This
--   composite index matches that access pattern directly (account_id equality +
--   release_id grouping), so the grouped read is index-driven, not a temp B-TREE.
--   release_geo is 0 rows live today, so the index is cheap and future-proofing.
CREATE INDEX IF NOT EXISTS idx_release_geo_account_release
  ON release_geo (account_id, release_id);
