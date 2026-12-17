-- Migration 057: capture_extras — homes for data the owner's manual passive
-- captures ALREADY RECEIVE but the app used to discard (optimize-16 U22, owner
-- decision 2026-09-24: "Include the stuff that doesn't currently have a home").
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-056.
--
-- NUMBERING NOTE. 056_journal_notes.sql is the highest migration on this
-- branch, so this one is 057. It depends on accounts (001) and releases (005).
--
-- NOTHING NEW IS COLLECTED. Every row below comes from a response body the
-- capture window's shapers already parsed into payload.signals.tagged (U13a
-- coverage matrix, 2026-09-24: "tagged-only — never persisted"). No request,
-- endpoint, poll or navigation was added to fill these tables.
--
-- SHARED CONVENTIONS (all five tables)
--   * account_id FK CASCADE — artist-scoped; streaming is ARTIST-level (never
--     persona-scoped).
--   * platform_key — the release-table spelling ('applemusic', 'spotify').
--   * captured_at — the capture's data-through date (YYYY-MM-DD), exactly what
--     release_metric_points / release_geo use. One row per capture, so a later
--     capture adds a point instead of overwriting history.
--   * period — the window the RESPONSE was requested under (Apple 'l28' | 'ltd'
--     …, Spotify 'last_28_days' | 'last_12_months' …, or 'lifetime' for a figure
--     that carries no window). NOT NULL so the UNIQUE key has no NULL-distinct
--     hole (the 018 release_insights lesson).
--   * source_origin — 'passive' for Capture Window payloads (the 009 provenance
--     enum); defaults to 'passive' because this ingest path has no other caller.
--   * payload_json NOT NULL DEFAULT '{}' — the verbatim fields not promoted to
--     columns (so a later reader can recover them without a re-capture).
--   * UNIQUE keys make every write idempotent: a re-import of the same capture
--     updates in place, never duplicates.
--   * No sync columns: these are local capture-derived tables; a sync unit that
--     wants them crossing adds the columns with its own migration.
PRAGMA foreign_keys = ON;

-- 1 · Per-song windowed stats + per-song lifetime totals.
--   Spotify song page ("song-stats": streams, listeners, saves, playlist adds,
--   streams per listener — each with the previous period and Spotify's own
--   change %, plus the daily series) and Spotify song info (a TRUE lifetime
--   stream count, period 'lifetime'). value_num is REAL because
--   streams_per_listener is a rate and is never rounded.
CREATE TABLE IF NOT EXISTS release_window_stats (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id    TEXT    NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  captured_at   TEXT    NOT NULL,
  period        TEXT    NOT NULL,
  from_date     TEXT,
  to_date       TEXT,
  metric        TEXT    NOT NULL,            -- streams | listeners | saves | playlist_adds | streams_per_listener
  value_num     REAL,                        -- honest NULL when the platform sent none
  previous_num  REAL,
  change_pct    REAL,                        -- as the platform reported it, never re-derived
  series_json   TEXT    NOT NULL DEFAULT '[]',  -- [{date, value}] from the response; no invented points
  source_origin TEXT    NOT NULL DEFAULT 'passive',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, release_id, platform_key, period, metric, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_release_window_stats_release
  ON release_window_stats (account_id, release_id, captured_at DESC);

-- 2 · Platform-issued milestone cards (Apple Music for Artists "insights"
--   feed: "Paper Lanterns hit 5,000 all-time plays in the U.S."). The copy is
--   APPLE'S and is stored verbatim — no number is ever parsed out of it.
--   milestone_date is Apple's own date line ("June 19, 2026") as YYYY-MM-DD, or
--   NULL when the line does not parse (date_text keeps the original). One row
--   per insight id (latest observation wins); first_captured_at keeps when the
--   app first saw it.
CREATE TABLE IF NOT EXISTS platform_milestones (
  id                INTEGER PRIMARY KEY,
  account_id        TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key      TEXT    NOT NULL,
  insight_id        TEXT    NOT NULL,
  insight_type      TEXT,
  data_set          TEXT,                    -- 'ARTIST' | 'SONG' | …
  milestone_date    TEXT,
  date_text         TEXT,
  label             TEXT    NOT NULL,        -- the card line (insightTextForCard), else the plain sentence
  text_plain        TEXT,                    -- insightText with Apple's <strong> markup removed
  song_name         TEXT,
  song_adam_id      TEXT,                    -- from the card's own link (rows=<id>), when present
  place_name        TEXT,
  period            TEXT    NOT NULL DEFAULT '',  -- the request's window; the card itself claims none
  first_captured_at TEXT    NOT NULL,
  captured_at       TEXT    NOT NULL,
  source_origin     TEXT    NOT NULL DEFAULT 'passive',
  payload_json      TEXT    NOT NULL DEFAULT '{}',
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, insight_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_milestones_account_date
  ON platform_milestones (account_id, milestone_date DESC);

-- 3 · Radio stations + playlists that carried the artist or one song (Apple's
--   Trends "Radio" / "Playlists" breakouts). NOT pitches — no submission, no
--   curator response. subject_key 'artist' | 'song:<adamId>' (NOT NULL, so the
--   UNIQUE key has no NULL hole). kind: 'radio' for a station row, 'playlist'
--   for a playlist row; 'editorial' / 'algorithmic' only when the platform's
--   own row says so (never inferred from a name). value_num = Apple's kpiTotal
--   for that window (spins for stations, plays for playlists — `metric` says
--   which). There is NO add date in these responses: the earliest captured_at
--   for a (subject, kind, id) is the first time the app SAW it, and the read
--   model labels it that way.
CREATE TABLE IF NOT EXISTS platform_placements (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  subject_key   TEXT    NOT NULL,
  song_adam_id  TEXT,
  kind          TEXT    NOT NULL,
  external_id   TEXT    NOT NULL DEFAULT '',
  name          TEXT    NOT NULL,
  metric        TEXT,
  value_num     INTEGER,
  city          TEXT,
  region        TEXT,
  country_code  TEXT,
  period        TEXT    NOT NULL,
  window_start  TEXT,
  window_end    TEXT,
  captured_at   TEXT    NOT NULL,
  source_origin TEXT    NOT NULL DEFAULT 'passive',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, subject_key, kind, external_id, name, period, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_platform_placements_account
  ON platform_placements (account_id, platform_key, captured_at DESC);

-- 4 · Shazam counts. subject_key 'artist' | 'song:<adamId>'. period is the
--   request's window ('l28' … for the Trends "Shazams" tile) or 'chart_total'
--   for Apple's Shazam chart total, whose window the response does not state.
--   A recorded "0" is Apple's figure and is stored as 0; a missing body stores
--   nothing (never a coerced zero).
CREATE TABLE IF NOT EXISTS shazam_counts (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  subject_key   TEXT    NOT NULL,
  song_adam_id  TEXT,
  period        TEXT    NOT NULL,
  captured_at   TEXT    NOT NULL,
  value_num     INTEGER,
  source_origin TEXT    NOT NULL DEFAULT 'passive',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, subject_key, period, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_shazam_counts_account
  ON shazam_counts (account_id, subject_key, captured_at DESC);

-- 5 · Album-level figures from Apple's album grid (Your Music › Albums). An
--   album is a DIFFERENT entity from the song releases (the grid must never
--   merge into the song set), so it gets its own table keyed by Apple's album
--   id. metric 'album_sales' = Apple's album purchases for the window.
CREATE TABLE IF NOT EXISTS catalog_album_stats (
  id            INTEGER PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key  TEXT    NOT NULL,
  album_id      TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  release_date  TEXT,
  period        TEXT    NOT NULL,
  metric        TEXT    NOT NULL,
  value_num     INTEGER,
  captured_at   TEXT    NOT NULL,
  source_origin TEXT    NOT NULL DEFAULT 'passive',
  payload_json  TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  UNIQUE (account_id, platform_key, album_id, period, metric, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_catalog_album_stats_account
  ON catalog_album_stats (account_id, platform_key, captured_at DESC);
