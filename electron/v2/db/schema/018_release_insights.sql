-- Migration 018: release_insights — PER-RELEASE structured insight rows.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-024.
--
-- THE FEATURE THIS ENABLES
--   Spotify for Artists exposes three per-release/per-song surfaces the artist
--   reaches by opening a song or a release: its PLAYLIST placements (Song →
--   Playlists tab — "Top N of M playlists", each with streams + date added),
--   its SOURCE-OF-STREAMS split (Song → Overview "Source of streams" chart —
--   editorial / algorithmic / listener-owned), and its RELEASE ENGAGEMENT
--   (Audience → Release engagement — "of N monthly active listeners, M (P%)
--   intentionally streamed this release in the first 28 days"). None of these
--   had any backing store. release_metric_points holds the cumulative stream
--   series; audience_* tables are ACCOUNT-scoped; neither can hold a per-release
--   LIST or a per-release engagement scalar. This table is the release-scoped
--   home for all three — the per-release analog of audience_sources, keyed by
--   (release, kind, label) so one capture lands many typed rows per release.
--
-- KEY DECISIONS
--   * RELEASE-scoped: release_id FK (CASCADE) — like release_metric_points /
--     release_geo, NOT audience_*. account_id also stored (CASCADE + cheap
--     account-wide reads / orphan-free deletes).
--   * GENERIC by `kind` + `label` rather than three narrow tables: a single
--     additive table + one write-model + one read-model serves playlists,
--     sources, and engagement. `kind` ∈ {'playlist','source','engagement'};
--     `label` is the playlist name / source name / engagement metric name.
--   * captured_at + period are BOTH in the UNIQUE key: a song's playlists differ
--     per window (7-day "Top 3 of 14" vs 12-month "Top 6 of 33"), and engagement
--     is a fixed 28-day-window stat — keeping period distinct stops a 7-day
--     browse from overwriting a 12-month row at the same captured_at.
--   * BOTH label AND period are part of the UNIQUE key. A NULL in either is stored
--     as '' by the write-model so the unique key engages (SQLite treats NULLs as
--     DISTINCT — mirrors audience.js upsertAudienceGeo's code='' trick); period is
--     also NOT NULL DEFAULT '' at the schema level so the NULL-distinct dup hole is
--     closed even if a future caller forgets. In practice every row carries a
--     non-empty period (the window label) and label.
--   * value_num holds the integer magnitude (playlist streams · engagement MAL /
--     intentional count); value_pct holds the fraction (source % · engagement
--     intentional %). Either may be NULL — an honest "not reported", never 0.
--   * rank preserves the dashboard's own ordering (playlist position 1..N).
--   * payload_json carries the free-form extras that don't deserve a column:
--     a playlist's {curator, dateAdded, total} ("of M"), an engagement metric's
--     {window}, etc.
--   * platform_key follows the release lineage. Spotify releases use 'spotify'
--     for release_metric_points (sync-import does NOT remap spotify — only
--     apple→applemusic), so release_insights also stores 'spotify'. The column
--     is generic so a future platform can reuse the table.
CREATE TABLE IF NOT EXISTS release_insights (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id)  ON DELETE CASCADE,
  release_id    TEXT    NOT NULL REFERENCES releases(id)  ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,            -- 'spotify' (release-table spelling)
  captured_at   TEXT    NOT NULL,
  period        TEXT    NOT NULL DEFAULT '',  -- 'last_7_days' | 'last_12_months' | 'last_28_days' | … ('' never used in practice; closes the NULL-distinct dup hole)
  kind          TEXT    NOT NULL,            -- 'playlist' | 'source' | 'engagement'
  label         TEXT    NOT NULL,            -- playlist name / source name / engagement metric
  value_num     INTEGER,                     -- streams / MAL / intentional count (honest NULL when absent)
  value_pct     REAL,                        -- source % / intentional % (honest NULL when absent)
  rank          INTEGER,                     -- dashboard ordering within (kind, window)
  source        TEXT    NOT NULL DEFAULT 'extension',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, release_id, platform_key, captured_at, period, kind, label)
);

CREATE INDEX IF NOT EXISTS idx_release_insights_release
  ON release_insights (release_id, platform_key, captured_at);

CREATE INDEX IF NOT EXISTS idx_release_insights_account
  ON release_insights (account_id, platform_key, captured_at);
