-- Migration 067: Files — content-addressed storage, logical items, collections,
-- tags, the intake queue and correction learning (PLAN-1.7 §4.2 / §11,
-- decision D-17-3, 1.7 data foundation 2026-10-01).
--
-- ADDITIVE ONLY, re-runnable (CREATE ... IF NOT EXISTS / triggers IF NOT
-- EXISTS). No transaction control: the runner wraps the file.
--
-- LOCAL_ONLY (D-17-1): files stay on the Mac where they were added (§11.4).
--
-- KEY DECISIONS
--   * files: one row per distinct content, keyed by sha256 (lower-case hex).
--     The same bytes dropped twice are one files row and two file_items (§11.1
--     "same content, different name"). stored_path is RELATIVE to
--     userData/files/. Every '/' segment is a real name (not empty, not
--     starting with '.', '~' or a space, not ending with '.' or a space) and
--     there is no backslash or control character: the write model's
--     _relPath rule exactly (it alone also refuses NUL), so a purge can never
--     hand the engine the files folder, '..' or a path ending in '/'. (A bare
--     single segment such as 'aa' is a valid name here; the intake engine
--     owns the path shape and never stores one.)
--     size_bytes is capped at 50 MB, the per-file limit. purge_pending_at
--     marks a blob no item points to, waiting for the engine's unlink.
--   * file_items: what the owner sees. Soft delete (deleted_at) is Recently
--     Deleted; the write model purges only items deleted more than 30 days ago,
--     only at idle. file_sha is ON DELETE RESTRICT: a blob can never be removed
--     while any item (live or in Recently Deleted) still points to it.
--   * account_id is nullable (Needs attention / all artists) and ON DELETE
--     RESTRICT: files are never deleted silently with an artist (§11.5).
--     ACCOUNT_PURGE_PLAN does not list any table here, and purgeAccountData
--     refuses while the artist still has files (write-models/accounts.js).
--   * type is NULL until someone (or a confident guess) sets it: a missing type
--     is "Needs attention". 'doc' is the contract-free document class;
--     contracts are refused by policy at intake. guess_confidence (0..1) is
--     set when the type/owner came from the intake guess and cleared when a
--     person sets them; below 0.6 the item is "Needs attention".
--   * version_of: a row with version_of = X is a PREVIOUS version of item X
--     (hidden from every view). Replacing a file keeps X's id, so its tags,
--     collections and links stay; the old bytes become a version row, with
--     replaced_at = when (history dates never follow a later move).
--   * collections nest once: a trigger refuses a parent that has a parent and
--     a collection with live children going under another (the write model
--     checks first and says why; deleted children move to the top level).
--   * tags.norm is the lower-cased name with spaces, dashes, underscores and
--     dots (except between digits) removed, UNIQUE, so "Press kit" and
--     "press-kit" are one tag but "v1.0" and "v10" are two.
--   * intake_queue rows ('pending' / 'not_added') survive a quit for 7 days
--     (expires_at); the staged bytes live in a temporary area the intake
--     engine owns.

CREATE TABLE IF NOT EXISTS files (
  sha256         TEXT NOT NULL PRIMARY KEY
                   CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  size_bytes     INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 52428800),
  mime           TEXT NOT NULL,
  original_name  TEXT NOT NULL,
  stored_path    TEXT NOT NULL UNIQUE
                   CHECK (length(stored_path) BETWEEN 1 AND 1024
                          AND substr(stored_path, 1, 1) NOT IN ('/', '~', '.', ' ') AND substr(stored_path, -1) NOT IN ('/', '.', ' ')
                          AND instr(stored_path, '//') = 0 AND instr(stored_path, '/.') = 0 AND instr(stored_path, '/~') = 0
                          AND instr(stored_path, '/ ') = 0 AND instr(stored_path, './') = 0 AND instr(stored_path, ' /') = 0
                          AND stored_path NOT GLOB ('*[' || char(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
                                                        21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 92, 127) || ']*')),
  created_at     TEXT NOT NULL,
  -- Two-phase purge: set when no row points here any more and the engine may
  -- unlink; confirmUnlinked() deletes the row just before the unlink, and an
  -- addItem of the same bytes in between reclaims it (clears this).
  purge_pending_at TEXT
);

CREATE TABLE IF NOT EXISTS file_items (
  id             TEXT NOT NULL PRIMARY KEY,
  file_sha       TEXT NOT NULL REFERENCES files(sha256) ON DELETE RESTRICT,
  display_name   TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 300),
  type           TEXT
                   CHECK (type IS NULL OR type IN ('cover', 'photo', 'one_sheet', 'press', 'rider', 'doc',
                                                   'email', 'ics', 'spreadsheet', 'other')),
  account_id     TEXT REFERENCES accounts(id) ON DELETE RESTRICT,
  release_id     TEXT REFERENCES releases(id) ON DELETE SET NULL,
  event_id       TEXT REFERENCES events(id) ON DELETE SET NULL,
  added_by       TEXT,
  version_of     TEXT REFERENCES file_items(id) ON DELETE CASCADE,
  guess_confidence REAL CHECK (guess_confidence IS NULL OR (guess_confidence >= 0 AND guess_confidence <= 1)),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  -- When this previous version was replaced (set only by addVersion). Never
  -- updated_at, which any later move or Undo rewrites.
  replaced_at    TEXT,
  CHECK (version_of IS NULL OR version_of <> id),
  CHECK ((version_of IS NULL) = (replaced_at IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_file_items_sha ON file_items (file_sha);
CREATE INDEX IF NOT EXISTS idx_files_purge_pending ON files (purge_pending_at);
CREATE INDEX IF NOT EXISTS idx_file_items_account ON file_items (account_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_file_items_release ON file_items (release_id);
CREATE INDEX IF NOT EXISTS idx_file_items_event ON file_items (event_id);
CREATE INDEX IF NOT EXISTS idx_file_items_deleted ON file_items (deleted_at);
CREATE INDEX IF NOT EXISTS idx_file_items_version ON file_items (version_of);

CREATE TABLE IF NOT EXISTS collections (
  id             TEXT NOT NULL PRIMARY KEY,
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  parent_id      TEXT REFERENCES collections(id) ON DELETE RESTRICT,
  created_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_collections_parent ON collections (parent_id);

CREATE TRIGGER IF NOT EXISTS trg_collections_nest_once_ins
BEFORE INSERT ON collections
WHEN NEW.parent_id IS NOT NULL
 AND (SELECT parent_id FROM collections WHERE id = NEW.parent_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'collections nest only once');
END;

CREATE TRIGGER IF NOT EXISTS trg_collections_nest_once_upd
BEFORE UPDATE OF parent_id ON collections
WHEN NEW.parent_id IS NOT NULL
 AND ((SELECT parent_id FROM collections WHERE id = NEW.parent_id) IS NOT NULL
      OR EXISTS (SELECT 1 FROM collections WHERE parent_id = NEW.id AND deleted_at IS NULL))
BEGIN
  SELECT RAISE(ABORT, 'collections nest only once');
END;

CREATE TABLE IF NOT EXISTS collection_items (
  collection_id  TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  item_id        TEXT NOT NULL REFERENCES file_items(id) ON DELETE CASCADE,
  added_at       TEXT NOT NULL,
  PRIMARY KEY (collection_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_items_item ON collection_items (item_id);

CREATE TABLE IF NOT EXISTS tags (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  norm           TEXT NOT NULL UNIQUE CHECK (length(norm) >= 1),
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_tags (
  item_id        TEXT NOT NULL REFERENCES file_items(id) ON DELETE CASCADE,
  tag_id         INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  added_at       TEXT NOT NULL,
  PRIMARY KEY (item_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags (tag_id);

CREATE TABLE IF NOT EXISTS intake_queue (
  id                  TEXT NOT NULL PRIMARY KEY,
  staged_path         TEXT NOT NULL
                        CHECK (length(staged_path) BETWEEN 1 AND 1024
                               AND substr(staged_path, 1, 1) NOT IN ('/', '~', '.', ' ') AND substr(staged_path, -1) NOT IN ('/', '.', ' ')
                               AND instr(staged_path, '//') = 0 AND instr(staged_path, '/.') = 0 AND instr(staged_path, '/~') = 0
                               AND instr(staged_path, '/ ') = 0 AND instr(staged_path, './') = 0 AND instr(staged_path, ' /') = 0
                               AND staged_path NOT GLOB ('*[' || char(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
                                                             21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 92, 127) || ']*')),
  original_name       TEXT NOT NULL,
  size_bytes          INTEGER,
  sha256              TEXT,
  mime                TEXT,
  guessed_type        TEXT,
  guessed_account_id  TEXT,
  guessed_release_id  TEXT,
  guessed_event_id    TEXT,
  guess_confidence    REAL CHECK (guess_confidence IS NULL OR (guess_confidence >= 0 AND guess_confidence <= 1)),
  drop_target_json    TEXT NOT NULL DEFAULT '{}',
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'not_added', 'added', 'discarded')),
  item_id             TEXT,
  created_at          TEXT NOT NULL,
  expires_at          TEXT NOT NULL,
  resolved_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_intake_queue_status ON intake_queue (status, expires_at);

-- "Fix a guess once, and similar files go the same way next time."
-- signature is the intake engine's similarity key (e.g. a normalized name
-- pattern + real type + drop target kind).
CREATE TABLE IF NOT EXISTS guess_corrections (
  id               INTEGER PRIMARY KEY,
  signature        TEXT NOT NULL CHECK (length(signature) BETWEEN 1 AND 200),
  field            TEXT NOT NULL CHECK (field IN ('type', 'account', 'release', 'event')),
  guessed_value    TEXT,
  corrected_value  TEXT,
  created_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guess_corrections_sig ON guess_corrections (signature, field, id);
