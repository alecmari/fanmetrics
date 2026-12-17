-- Stage 3.5 (audience + pitches): audience demographics, audience geo, and
-- pitch submissions.
--
-- ADDITIVE ONLY. This file runs exactly once per database (tracked by filename
-- in schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). New
-- tables and indexes use IF NOT EXISTS as belt-and-suspenders, matching 001–006.
--
-- Artist-level: all three tables key on account_id (the artist / tenant), NOT
-- on persona_id. Streaming analytics and pitch submissions are account-scoped,
-- not persona-scoped. releases FK on pitch_submissions uses SET NULL so that
-- deleting a release does not destroy pitch history.

-- ===========================================================================
-- 1) audience_demographics — per-platform demographic breakdowns (age, gender,
--    listener-type, etc.). One row per dimension/bucket per captured_at slice.
--    DO UPDATE: re-importing the same snapshot replaces stale pct/listeners.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS audience_demographics (
  id           INTEGER PRIMARY KEY,
  account_id   TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key TEXT    NOT NULL,
  captured_at  TEXT    NOT NULL,
  period       TEXT,
  dimension    TEXT    NOT NULL,
  bucket       TEXT    NOT NULL,
  pct          REAL,
  listeners    INTEGER,
  source       TEXT    NOT NULL DEFAULT 'extension',
  payload_json TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, captured_at, dimension, bucket)
);

CREATE INDEX IF NOT EXISTS idx_audience_demographics_account
  ON audience_demographics (account_id, platform_key, captured_at);

-- ===========================================================================
-- 2) audience_geo — per-platform geographic breakdowns (country, city, region).
--    One row per scope/code/name per captured_at slice. DO UPDATE: re-import
--    replaces stale listener counts and active-listener pct.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS audience_geo (
  id               INTEGER PRIMARY KEY,
  account_id       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key     TEXT    NOT NULL,
  captured_at      TEXT    NOT NULL,
  period           TEXT,
  scope            TEXT    NOT NULL,
  code             TEXT,
  name             TEXT    NOT NULL,
  region           TEXT,
  listeners        INTEGER,
  active_listeners INTEGER,
  active_pct       REAL,
  source           TEXT    NOT NULL DEFAULT 'extension',
  payload_json     TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, captured_at, scope, code, name)
);

CREATE INDEX IF NOT EXISTS idx_audience_geo_account
  ON audience_geo (account_id, platform_key, captured_at);

-- ===========================================================================
-- 3) pitch_submissions — playlist/curator pitch records (SubmitHub, etc.).
--    One row per (account, platform, curator, playlist, track, date_pitched).
--    DO UPDATE: status/feedback/date_resolved must be updatable so a pending
--    pitch can resolve to accepted or rejected without losing history.
--    release_id SET NULL: deleting a release preserves pitch history.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS pitch_submissions (
  id             INTEGER PRIMARY KEY,
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id     TEXT    REFERENCES releases(id) ON DELETE SET NULL,
  platform_key   TEXT    NOT NULL,
  pitch_type     TEXT,
  credits        INTEGER DEFAULT 0,
  curator_name   TEXT,
  curator_email  TEXT,
  playlist_name  TEXT,
  playlist_url   TEXT,
  playlist_saves INTEGER,
  track_title    TEXT,
  date_pitched   TEXT,
  date_resolved  TEXT,
  status         TEXT    NOT NULL,
  feedback       TEXT,
  comment_link   TEXT,
  source         TEXT    NOT NULL DEFAULT 'extension',
  payload_json   TEXT    NOT NULL DEFAULT '{}',
  UNIQUE (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched)
);

CREATE INDEX IF NOT EXISTS idx_pitch_submissions_account
  ON pitch_submissions (account_id, platform_key, date_pitched);
