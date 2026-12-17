-- Migration 090: three more file types, Flyer, Logo and Bio (owner decision
-- 2026-10-01 on the 1.7 mocks, question 4: "Should Flyer, Logo and Bio become
-- types?" — yes).
--
-- WHY A REBUILD. 067 (shipped, never edited again) pins file_items.type with a
-- column CHECK listing the ten types. SQLite cannot change a CHECK in place, so
-- this file rebuilds file_items with the widened list and nothing else
-- changed: the same 14 columns in the same order, the same FKs, the same
-- table-level CHECKs, the same six indexes and the same trigger
-- (trg_file_items_artist_ends_org, byte-identical to 073's, so
-- tests/outbox-preflight.test.js MIGRATION_GUARD_TRIGGERS still matches).
-- Every row keeps its id, so tags, collections, details and versions stay.
--
-- WHY NOT RENAME-ASIDE (the 058 idiom). file_items is a PARENT: collection_items,
-- item_tags and file_item_details point at it ON DELETE CASCADE, and file_items
-- points at itself (version_of, CASCADE). The runner keeps foreign_keys ON and a
-- PRAGMA cannot turn it off inside the runner's transaction, so
--   * ALTER TABLE ... RENAME would rewrite those children's REFERENCES to the
--     renamed table, and dropping it would then cascade-delete every child row;
--   * DROP TABLE file_items with children present runs an implicit DELETE
--     whose CASCADE empties the children.
-- So: copy file_items and its three children into TEMP tables, empty the
-- children (no DELETE trigger exists on them; the guard below proves it),
-- drop and recreate file_items under its own name (children's REFERENCES name
-- it, so they bind to the new table), then put every row back, parents
-- first. Nothing is cascaded because nothing points at the old table when it
-- is dropped.
--
-- GUARD (fail loudly, never lose data). Other teams add migrations 074+ while
-- this lands. If any of them gave file_items a new column, index or trigger,
-- pointed a new table at it or at one of its children (a grandchild), or put
-- a trigger on one of its children, this
-- rebuild would silently drop that object or cascade into that table. The
-- guard row below refuses the whole file instead (CHECK names say which), so
-- the change is reviewed here first. The runner rolls the file back and the
-- test suite (every test builds a fresh database) shows it at once.
--
-- RUNS INSIDE THE RUNNER'S TRANSACTION (migrate.js BEGIN/COMMIT; no
-- transaction control here). SQLite DDL is transactional: a failure anywhere
-- rolls back the drop, the new table and every copy together.
--
-- SAFE TO RE-RUN (tests/mig-2-ghost-audit re-applies the newest file after
-- forgetting its ledger row): the same steps on the widened table are a no-op
-- in effect (same rows back, same objects).
--
-- LOCAL_ONLY (D-17-1): files never travel, so no edition reads this table.
PRAGMA foreign_keys = ON;

DROP TABLE IF EXISTS temp.m090_guard;
CREATE TEMP TABLE m090_guard (
  unknown_children INTEGER NOT NULL
    CONSTRAINT m090_a_table_not_reviewed_here_references_file_items CHECK (unknown_children = 0),
  unknown_objects  INTEGER NOT NULL
    CONSTRAINT m090_an_index_or_trigger_not_reviewed_here_sits_on_file_items_or_a_child CHECK (unknown_objects = 0),
  unknown_columns  INTEGER NOT NULL
    CONSTRAINT m090_file_items_has_a_column_not_reviewed_here CHECK (unknown_columns = 0),
  column_count     INTEGER NOT NULL
    CONSTRAINT m090_file_items_does_not_have_its_14_columns CHECK (column_count = 14),
  grandchildren    INTEGER NOT NULL
    CONSTRAINT m090_a_table_references_a_child_of_file_items CHECK (grandchildren = 0)
);
INSERT INTO m090_guard (unknown_children, unknown_objects, unknown_columns, column_count, grandchildren)
SELECT
  (SELECT COUNT(*) FROM sqlite_master m, pragma_foreign_key_list(m.name) fk
    WHERE m.type = 'table' AND lower(fk."table") = 'file_items'
      AND m.name NOT IN ('file_items', 'collection_items', 'item_tags', 'file_item_details')),
  (SELECT COUNT(*) FROM sqlite_master
    WHERE type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_autoindex_%'
      AND ((tbl_name = 'file_items'
            AND name NOT IN ('idx_file_items_sha', 'idx_file_items_account', 'idx_file_items_release',
                             'idx_file_items_event', 'idx_file_items_deleted', 'idx_file_items_version',
                             'trg_file_items_artist_ends_org'))
        OR (type = 'trigger' AND tbl_name IN ('collection_items', 'item_tags', 'file_item_details')
            AND name NOT IN ('trg_file_item_details_org_ins', 'trg_file_item_details_org_upd')))),
  (SELECT COUNT(*) FROM pragma_table_info('file_items')
    WHERE name NOT IN ('id', 'file_sha', 'display_name', 'type', 'account_id', 'release_id', 'event_id',
                       'added_by', 'version_of', 'guess_confidence', 'created_at', 'updated_at',
                       'deleted_at', 'replaced_at')),
  (SELECT COUNT(*) FROM pragma_table_info('file_items')),
  -- Step 2 empties the three children; a table pointing at one of them would
  -- be cascaded into (or block it), so any such FK refuses the file too.
  (SELECT COUNT(*) FROM sqlite_master m, pragma_foreign_key_list(m.name) fk
    WHERE m.type = 'table'
      AND lower(fk."table") IN ('collection_items', 'item_tags', 'file_item_details'));
DROP TABLE temp.m090_guard;

-- 1 · Copy every row aside (TEMP: this connection only, gone at the end).
DROP TABLE IF EXISTS temp.m090_file_items;
DROP TABLE IF EXISTS temp.m090_collection_items;
DROP TABLE IF EXISTS temp.m090_item_tags;
DROP TABLE IF EXISTS temp.m090_file_item_details;
CREATE TEMP TABLE m090_file_items AS SELECT * FROM file_items;
CREATE TEMP TABLE m090_collection_items AS SELECT * FROM collection_items;
CREATE TEMP TABLE m090_item_tags AS SELECT * FROM item_tags;
CREATE TEMP TABLE m090_file_item_details AS SELECT * FROM file_item_details;

-- 2 · Empty the children, so dropping file_items cascades into nothing.
DELETE FROM collection_items;
DELETE FROM item_tags;
DELETE FROM file_item_details;

-- 3 · Rebuild file_items: 067's definition, type list widened.
DROP TABLE file_items;

CREATE TABLE file_items (
  id             TEXT NOT NULL PRIMARY KEY,
  file_sha       TEXT NOT NULL REFERENCES files(sha256) ON DELETE RESTRICT,
  display_name   TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 300),
  type           TEXT
                   CHECK (type IS NULL OR type IN ('cover', 'photo', 'one_sheet', 'press', 'rider', 'doc',
                                                   'email', 'ics', 'spreadsheet', 'other',
                                                   'flyer', 'logo', 'bio')),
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

-- One statement, so version_of (a row pointing at another row of the same
-- table) is checked once every row is in.
INSERT INTO file_items
  (id, file_sha, display_name, type, account_id, release_id, event_id, added_by,
   version_of, guess_confidence, created_at, updated_at, deleted_at, replaced_at)
SELECT id, file_sha, display_name, type, account_id, release_id, event_id, added_by,
       version_of, guess_confidence, created_at, updated_at, deleted_at, replaced_at
  FROM temp.m090_file_items;

-- 067's six indexes, unchanged.
CREATE INDEX IF NOT EXISTS idx_file_items_sha ON file_items (file_sha);
CREATE INDEX IF NOT EXISTS idx_file_items_account ON file_items (account_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_file_items_release ON file_items (release_id);
CREATE INDEX IF NOT EXISTS idx_file_items_event ON file_items (event_id);
CREATE INDEX IF NOT EXISTS idx_file_items_deleted ON file_items (deleted_at);
CREATE INDEX IF NOT EXISTS idx_file_items_version ON file_items (version_of);

-- 073's trigger, byte-identical (dropped with the old table).
CREATE TRIGGER IF NOT EXISTS trg_file_items_artist_ends_org
AFTER UPDATE OF account_id ON file_items
WHEN NEW.account_id IS NOT NULL
BEGIN
  UPDATE file_item_details SET owner_scope = 'artist', updated_at = NEW.updated_at
   WHERE item_id = NEW.id AND owner_scope = 'org';
END;

-- 4 · Put the children back (their own columns, whatever they are).
INSERT INTO collection_items SELECT * FROM temp.m090_collection_items;
INSERT INTO item_tags SELECT * FROM temp.m090_item_tags;
INSERT INTO file_item_details SELECT * FROM temp.m090_file_item_details;

DROP TABLE temp.m090_file_items;
DROP TABLE temp.m090_collection_items;
DROP TABLE temp.m090_item_tags;
DROP TABLE temp.m090_file_item_details;
