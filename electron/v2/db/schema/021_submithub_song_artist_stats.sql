-- Migration 021: SubmitHub per-song + per-artist stat stores.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, the same pattern as the sibling
-- migrations (018-020, 022-023 are reserved by parallel platform branches).
--
-- WHAT THIS STORES (the SubmitHub capture-hardening surface, 2026-06-15)
--   The pitch ledger (pitch_submissions, migration 007) is per-(curator,track):
--   one row per curator response. But the SubmitHub dashboard also exposes
--   per-SONG aggregates (Spotify Popularity Score on the Results tab; total
--   credits / refunds / approval-rate / genres on the Campaigns tab; the
--   recipients/responses/approved/shared counts on the song list) and per-ARTIST
--   roll-ups (the My Artists tab: songs, approved + rate, lifetime premium/
--   standard spend). None of those fit a per-(curator,track) row. These two
--   tables are their canonical home — the per-song / per-artist analog of the
--   pitch ledger. Written by sync-import (SubmitHub path) via the
--   upsertPitchSongStats / upsertPitchArtistStats write-models in pitches.js.
--
-- KEY DECISIONS
--   * ARTIST-LEVEL (account-scoped) per CLAUDE.md / CONTRACT 2 — keyed on
--     account_id, never persona-scoped. account_id FK CASCADE so purging an
--     account drops its stats (consistent with mirrorPurgeAccountData).
--   * Idempotent upsert keyed by the natural identity:
--       pitch_song_stats   → UNIQUE(account_id, platform_key, slug)
--       pitch_artist_stats → UNIQUE(account_id, platform_key, artist_name)
--     A re-capture UPDATEs in place (latest-wins, COALESCE non-null in the
--     write-model) — never a duplicate row.
--   * platform_key is carried (always 'submithub' today) so the tables are
--     reusable by any future pitching platform that exposes the same shape.
--   * Numeric facts are nullable: a song the user only viewed on one tab fills
--     just that tab's columns; the others stay NULL (honest — no zero-filling).
--   * genres_json / payload_json hold the free-form lists + forensic overflow.
CREATE TABLE IF NOT EXISTS pitch_song_stats (
  id                   INTEGER PRIMARY KEY,
  account_id           TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key         TEXT    NOT NULL,            -- 'submithub'
  slug                 TEXT    NOT NULL,            -- SubmitHub song slug (stable id)
  track_title          TEXT,
  artist_name          TEXT,                        -- per-song artist (multi-artist attribution)
  popularity_score     INTEGER,                     -- Spotify Popularity Score (Results tab, 0-100)
  popularity_threshold INTEGER,                     -- score that triggers the algorithm (e.g. 20)
  total_credits        INTEGER,                     -- credits used (Campaigns tab)
  refunded_credits     INTEGER,                     -- "(N refunded)" annotation
  approved_count       INTEGER,                     -- approvals (Campaigns tab)
  approval_pct         REAL,                        -- approval rate %
  recipients           INTEGER,                     -- recipients count (song list)
  responses            INTEGER,                     -- responses count (song list)
  shared               INTEGER,                     -- shared count (song list)
  genres_json          TEXT    NOT NULL DEFAULT '[]',
  captured_at          TEXT,
  source               TEXT    NOT NULL DEFAULT 'passive',
  payload_json         TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, slug)
);

CREATE INDEX IF NOT EXISTS idx_pitch_song_stats_account
  ON pitch_song_stats (account_id, platform_key);

CREATE TABLE IF NOT EXISTS pitch_artist_stats (
  id             INTEGER PRIMARY KEY,
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key   TEXT    NOT NULL,                  -- 'submithub'
  artist_name    TEXT    NOT NULL,                  -- the My Artists card name
  songs_count    INTEGER,                           -- songs submitted
  approved_count INTEGER,                           -- approved placements
  approval_pct   REAL,                              -- approval rate %
  spent_premium  INTEGER,                           -- lifetime premium credits spent
  spent_standard INTEGER,                           -- lifetime standard credits spent
  captured_at    TEXT,
  source         TEXT    NOT NULL DEFAULT 'passive',
  payload_json   TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, artist_name)
);

CREATE INDEX IF NOT EXISTS idx_pitch_artist_stats_account
  ON pitch_artist_stats (account_id, platform_key);
