-- Migration 060: pitch twin merge (D5) ledger + side table, and Daily
-- Playlists credits honesty (D6 item "DP credits"). Owner-approved 2026-09-27
-- (optimize-16 held-writes), after a manual backup.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js; no transaction control here). Table and index statements use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-059. Depends on accounts
-- (001) and pitch_submissions (007) only.
--
-- NUMBERING NOTE. 059_release_windows.sql is the highest shipped migration, so
-- this one is 060.
--
-- WHAT THIS FILE DOES
--   1. data_repairs — a ledger for guarded JS data repairs that cannot be
--      expressed in SQL (the pitch identity uses Unicode folding and a date
--      parser). electron/v2/db/repairs/index.js runs each named repair at most
--      once per database, right after the migrations, in its own transaction,
--      and writes its row here in that same transaction. Same contract as
--      schema_migrations, one table over.
--   2. pitch_twin_merge_log — the undo side table for the D5 merge
--      (electron/v2/db/repairs/pitch-twin-merge.js). For every merged group it
--      holds the VERBATIM original row (row_json, every column including id) of
--      the kept "base" row (role 'base') and of each removed twin (role
--      'twin'). reversePitchTwinMerge() re-inserts every twin with its
--      original id and restores each base row's columns, so the merge can be
--      undone exactly without restoring the whole database. Account-owned, so
--      it cascades with the account like every other pitch row.
--   3. Daily Playlists credits: every DP pitch row carries a made-up 0 (DP is a
--      free platform; the capture never reports a credit cost). The honest
--      value is NULL ("no credit cost recorded"). Guarded by the exact
--      condition it fixes, so a second execution is a no-op by construction.
--      Reversible exactly: every DP credits value was 0 before this file (565
--      rows on the owner's clone: Elias 392, Delia 173), so the inverse is
--        UPDATE pitch_submissions SET credits = 0
--         WHERE platform_key = 'dailyplaylists' AND credits IS NULL;
--      The capture import stops writing the 0 in the same change
--      (sync-import/index.js, pitching commit).
--
-- NOT HERE: the merge itself. It is JS (see 1) and runs after this file.

CREATE TABLE IF NOT EXISTS data_repairs (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE,
  applied_at  TEXT    NOT NULL,
  result_json TEXT    NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS pitch_twin_merge_log (
  id             INTEGER PRIMARY KEY,
  repair         TEXT    NOT NULL,           -- data_repairs.name that wrote it
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key   TEXT    NOT NULL,
  group_base_id  INTEGER NOT NULL,           -- pitch_submissions.id kept for the group
  role           TEXT    NOT NULL CHECK (role IN ('base', 'twin')),
  original_id    INTEGER NOT NULL,           -- pitch_submissions.id of this row
  rule           TEXT    NOT NULL,           -- 'identity' | 'song_level' | 'submithub_no_song'
  row_json       TEXT    NOT NULL,           -- the verbatim original row, every column
  logged_at      TEXT    NOT NULL,
  UNIQUE (repair, original_id)
);
CREATE INDEX IF NOT EXISTS idx_pitch_twin_merge_log_base
  ON pitch_twin_merge_log (repair, group_base_id);

UPDATE pitch_submissions
   SET credits = NULL
 WHERE platform_key = 'dailyplaylists'
   AND credits = 0;
