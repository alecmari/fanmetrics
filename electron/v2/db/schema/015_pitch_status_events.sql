-- Migration 015: pitch status events — track accepted/rejected transitions for
-- pitch submissions so the user is notified when a curator responds.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). CREATE TABLE
-- IF NOT EXISTS as belt-and-suspenders, matching 001–014.
--
-- THE PROBLEM THIS SOLVES
--   pitch_submissions are upserted on every sync, with status updating in-place
--   (accepted/rejected/pending). The user has no way to know when a curator
--   responded without manually comparing lists across syncs.
--
-- DETECTION RULES (enforced in sync-import/index.js, pitching path):
--   (a) TRANSITION EVENT: an existing row whose status changes to 'accepted' or
--       'rejected' from a DIFFERENT prior status. This catches the common case of
--       a curator reviewing a previously-pending pitch.
--   (b) NEW + RESOLVED: a NEW row that arrives already accepted/rejected, BUT ONLY
--       when the account already had prior pitch_submissions rows for that platform.
--       This suppresses first-ever-sync "notification spam" from importing the full
--       history. If the account has zero prior pitches on that platform, the new
--       resolved rows are silently treated as historical (no event recorded).
--
-- THE TABLE
--   Lightweight event log keyed by a UUID. One row per curator decision we
--   surface to the user. `seen` is 0 until the user opens the notification panel.
--   payload_json holds supplemental fields (e.g. feedback text, playlist URL) for
--   display; the normalized columns are the canonical identifiers.
--
--   account_id FK → accounts ON DELETE CASCADE: purging an account removes its
--   notification events, consistent with mirrorPurgeAccountData.
CREATE TABLE IF NOT EXISTS pitch_status_events (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key TEXT NOT NULL,
  track_title  TEXT,
  playlist_name TEXT,
  curator_name TEXT,
  old_status   TEXT,                         -- NULL for brand-new-already-resolved rows
  new_status   TEXT NOT NULL,                -- 'accepted' or 'rejected'
  occurred_at  TEXT NOT NULL,               -- ISO timestamp, wall-clock at sync time
  seen         INTEGER NOT NULL DEFAULT 0,   -- 0 = unseen, 1 = seen
  payload_json TEXT NOT NULL DEFAULT '{}'
);

-- The notification panel query: ORDER BY seen ASC, occurred_at DESC, keyed by
-- account. index on (account_id, seen) covers both the unseen-count badge and
-- the full list fetch.
CREATE INDEX IF NOT EXISTS idx_pitch_status_events_account_seen
  ON pitch_status_events (account_id, seen);
