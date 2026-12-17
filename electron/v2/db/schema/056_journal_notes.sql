-- Migration 056: journal_notes — the notes the docked Journal panel keeps
-- (optimize-16 U10, owner decision 2026-09-24: "build the Journal for real").
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js — do NOT add transaction control here). CREATE TABLE / INDEX use
-- IF NOT EXISTS as belt-and-suspenders, matching 001-055.
--
-- NUMBERING NOTE. 055_post_group_overrides.sql is the highest migration on this
-- branch, so this one is 056. It depends on accounts (001) only.
--
-- WHAT A JOURNAL NOTE IS
--   Plain text the owner wrote about one artist, optionally pinned to a thing
--   inside that artist: a release, a post, or a calendar date. It is never a
--   figure. Nothing here is measured, derived or captured — the Journal is the
--   one surface whose content the app did not collect, and a note must never be
--   mistaken for data (so no value/count/total column ever lands here).
--
-- KEY DECISIONS (one per column, house convention — mirrors 047/048)
--   * id TEXT PK — an opaque uuid minted by the write model. Stable because a
--     future chart annotation or deep link persists it; a recycled integer rowid
--     would let a reference address a different note after a delete.
--   * account_id FK (CASCADE) — artist-scoped, never global and never mixed.
--     Removing an artist removes their notes with them, so a reused UUID can
--     never inherit the previous artist's notes.
--   * scope_type TEXT NOT NULL — 'artist' | 'release' | 'post' | 'date'. A CHECK
--     here, unlike 047's family column: the vocabulary is fixed by the owner's
--     v1 ruling and the read model's label join depends on it, so an unknown
--     scope would be an unlabellable note.
--   * scope_ref TEXT — what the scope points at: a release id, a post id
--     (posts.id, stored as its decimal text), or an ISO date (YYYY-MM-DD).
--     NULL exactly when scope_type = 'artist' (the CHECK below pins both
--     directions). Deliberately NO FK: the column is polymorphic, and a note
--     must outlive the release/post it was written about — the owner's words
--     are not the app's to delete. The read model reports `scopeMissing` when
--     the reference no longer resolves FOR THIS ACCOUNT, rather than silently
--     re-scoping the note to the whole artist.
--   * body TEXT NOT NULL — plain text, 1..4000 characters (validated at the IPC
--     boundary; the CHECK is the store's own last line).
--   * pinned INTEGER NOT NULL DEFAULT 0 — 0/1; pinned notes list first.
--   * created_at / updated_at TEXT NOT NULL — ISO-8601 via nowIso().
--   * deleted_at TEXT — SOFT delete. A deleted note stays in the store (so a
--     future undo / sync tombstone has something to point at) and every read
--     filters it out. NULL = live.
--   * payload_json TEXT NOT NULL DEFAULT '{}' — forward-compat extras.
--
-- NO SYNC COLUMNS. The user-authored precedents (047 saved_investigations, 048
-- report_compositions) carry none; the Journal's copy says notes are "saved on
-- this Mac", and that stays literally true until a sync unit adds them.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS journal_notes (
  id           TEXT NOT NULL PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  scope_type   TEXT NOT NULL DEFAULT 'artist'
                 CHECK (scope_type IN ('artist', 'release', 'post', 'date')),
  scope_ref    TEXT,
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  pinned       INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  CHECK (
    (scope_type = 'artist' AND scope_ref IS NULL)
    OR (scope_type <> 'artist' AND scope_ref IS NOT NULL AND length(scope_ref) > 0)
  )
);

-- The panel's list: live notes for one artist, pinned first, newest first.
CREATE INDEX IF NOT EXISTS idx_journal_notes_account
  ON journal_notes (account_id, pinned DESC, created_at DESC);

-- Scope lookups: "notes about this release" and the date-range read a chart
-- annotation layer will make (scope_type = 'date' AND scope_ref BETWEEN ...).
CREATE INDEX IF NOT EXISTS idx_journal_notes_scope
  ON journal_notes (account_id, scope_type, scope_ref);
