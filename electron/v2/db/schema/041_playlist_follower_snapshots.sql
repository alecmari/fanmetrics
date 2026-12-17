-- Migration 041: playlist_follower_snapshots — weekly follower-count history for
-- the Spotify playlists that an artist's pitches were ACCEPTED onto.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-040.
--
-- THE FEATURE THIS ENABLES
--   pitch_submissions (007) stores playlist_saves as a SINGLE mutable scalar that
--   is overwritten in place on every upsert (see write-models/pitches.js) — it is
--   the "current" follower count, never a history. This table is the new HISTORY
--   layer: a dated snapshot of the followers.total of each accepted-pitch playlist,
--   fetched from the Spotify Web API. One row per (account, playlist, day) so a
--   weekly refresh appends a fresh dated point without touching pitch_submissions.
--
-- KEY DECISIONS
--   * ACCOUNT-scoped: account_id FK (CASCADE) — pitches are artist-level per
--     CLAUDE.md + CONTRACT 2, so their playlist follower history is too. No
--     persona scoping.
--   * DAY-GRAIN uniqueness: captured_at holds a DATE ('YYYY-MM-DD'), and the
--     UNIQUE key is (account_id, playlist_url, captured_at). A second refresh on
--     the same day updates the existing row's followers to the fresher value
--     rather than inserting a duplicate; a refresh on a new day appends a new
--     dated point. This mirrors the "one row per captured_at slice" pattern of
--     audience_demographics / audience_geo (007) and release_insights (018),
--     expressed at day granularity for a weekly series.
--   * playlist_url is the canonical key component (stable across re-fetches and
--     already stored on pitch_submissions). playlist_id is the parsed Spotify id
--     (nullable — a non-Spotify or unparseable URL still snapshots by url).
--   * followers is NOT NULL: a snapshot only exists when we actually fetched a
--     count. A failed fetch writes NO row (honest absence, never a fabricated 0).
--   * source defaults to 'api' (Spotify Web API). The column is generic so a
--     future manual/import source can reuse the table.
--   * platform_key defaults to 'spotify'. Generic so a future platform can reuse
--     the table; NOT in the UNIQUE key (a playlist_url is already platform-unique).
CREATE TABLE IF NOT EXISTS playlist_follower_snapshots (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL DEFAULT 'spotify',
  playlist_url  TEXT    NOT NULL,
  playlist_id   TEXT,                                -- parsed Spotify id (honest NULL when unparseable)
  playlist_name TEXT,
  followers     INTEGER NOT NULL,                    -- followers.total at captured_at (no row on a failed fetch)
  source        TEXT    NOT NULL DEFAULT 'api',
  captured_at   TEXT    NOT NULL,                    -- day-grain date 'YYYY-MM-DD'
  UNIQUE (account_id, playlist_url, captured_at)
);

CREATE INDEX IF NOT EXISTS idx_playlist_follower_snapshots_account
  ON playlist_follower_snapshots (account_id, playlist_url, captured_at);
