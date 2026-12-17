-- Migration 073: Files side facts the 1.7 files + drop mocks need (PLAN-1.7
-- §4.2 / §11; alignment gaps BG1 / BG4 / BG5 / BG9 / BG14 / BG15,
-- 2026-10-01).
--
-- ADDITIVE ONLY, re-runnable (CREATE ... IF NOT EXISTS only; no ALTER, so the
-- newest file can be applied twice, the 072 convention). No transaction
-- control (the runner wraps it). Depends on 067 (files, file_items).
--
-- LOCAL_ONLY (D-17-1), like every 1.7 files table.
--
-- KEY DECISIONS
--   * file_item_details: side facts of one file_items row, 1:1 by item id
--     (067 is shipped and not edited again, F-FI N12).
--       owner_scope   'artist' (the default; no row = 'artist') or 'org': a
--                     file the organisation owns ("Green Door and shared").
--                     'org' only while the item has no artist: a trigger
--                     refuses it otherwise, and another puts the item back to
--                     'artist' the moment it gets one. 'no-artist' (Needs
--                     attention) fires only for artist-scope items.
--       deleted_by    who moved it to Recently Deleted (set by softDelete,
--                     cleared by restore).
--       was_on_label / was_on_day
--                     the show (or release) it was on, snapshotted at
--                     softDelete: the release / event links are ON DELETE SET
--                     NULL, so "Was on Liberty Hall · Oct 17" must not need
--                     the show to still exist.
--       journal_day   a drop on a Journal day (YYYY-MM-DD), PLAN §4.2.
--   * file_facts: per blob (one row per sha256), what intake measured:
--     pixel width / height for images, page count for PDFs. NULL = unknown.
--   * file_text: the first text intake read (PDF first pages, .docx, plain
--     text, an email body), capped by the engine at 64 KB, per blob, so the
--     same bytes in two items share one row. A scanned PDF has no row (no
--     claim of "no text"). folded = the same text case- and accent-folded
--     once at write time (the read model's fold()), so a live search is a
--     LIKE over it instead of folding up to 64 KB per file per keystroke.
--     NULL on a row written before it: search folds that row on the fly.
--   * files_missing: blobs the disk check found missing. Written by the
--     engine's diskIntegrity on the queue; a blob back on disk clears its
--     row at the next check. No FK: a missing blob's row may be purged.

CREATE TABLE IF NOT EXISTS file_item_details (
  item_id        TEXT NOT NULL PRIMARY KEY REFERENCES file_items(id) ON DELETE CASCADE,
  owner_scope    TEXT NOT NULL DEFAULT 'artist' CHECK (owner_scope IN ('artist', 'org')),
  deleted_by     TEXT CHECK (deleted_by IS NULL OR length(deleted_by) BETWEEN 1 AND 120),
  was_on_label   TEXT CHECK (was_on_label IS NULL OR length(was_on_label) BETWEEN 1 AND 300),
  was_on_day     TEXT CHECK (was_on_day IS NULL OR was_on_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  journal_day    TEXT CHECK (journal_day IS NULL OR journal_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  updated_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_file_item_details_scope ON file_item_details (owner_scope);
CREATE INDEX IF NOT EXISTS idx_file_item_details_journal ON file_item_details (journal_day);

-- owner_scope 'org' AND account_id IS NULL, or owner_scope 'artist'.
CREATE TRIGGER IF NOT EXISTS trg_file_item_details_org_ins
BEFORE INSERT ON file_item_details
WHEN NEW.owner_scope = 'org'
 AND (SELECT account_id FROM file_items WHERE id = NEW.item_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an organisation file has no artist');
END;

CREATE TRIGGER IF NOT EXISTS trg_file_item_details_org_upd
BEFORE UPDATE OF owner_scope ON file_item_details
WHEN NEW.owner_scope = 'org'
 AND (SELECT account_id FROM file_items WHERE id = NEW.item_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an organisation file has no artist');
END;

CREATE TRIGGER IF NOT EXISTS trg_file_items_artist_ends_org
AFTER UPDATE OF account_id ON file_items
WHEN NEW.account_id IS NOT NULL
BEGIN
  UPDATE file_item_details SET owner_scope = 'artist', updated_at = NEW.updated_at
   WHERE item_id = NEW.id AND owner_scope = 'org';
END;

CREATE TABLE IF NOT EXISTS file_facts (
  file_sha       TEXT NOT NULL PRIMARY KEY REFERENCES files(sha256) ON DELETE CASCADE,
  width          INTEGER CHECK (width IS NULL OR (width > 0 AND width <= 100000)),
  height         INTEGER CHECK (height IS NULL OR (height > 0 AND height <= 100000)),
  pages          INTEGER CHECK (pages IS NULL OR (pages > 0 AND pages <= 100000)),
  measured_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS file_text (
  file_sha       TEXT NOT NULL PRIMARY KEY REFERENCES files(sha256) ON DELETE CASCADE,
  text           TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 65536),
  pages          INTEGER CHECK (pages IS NULL OR pages > 0),
  folded         TEXT,
  extracted_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files_missing (
  sha256         TEXT NOT NULL PRIMARY KEY
                   CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  seen_at        TEXT NOT NULL
);
