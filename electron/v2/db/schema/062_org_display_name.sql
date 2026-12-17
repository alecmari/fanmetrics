-- Migration 062: the first tenant's display name (G-ORG). Owner-approved
-- 2026-09-27 (optimize-16 held-writes): "set the org name to Green Door Artists".
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside the migration runner's own BEGIN/COMMIT (see
-- migrate.js; no transaction control here). Depends on organizations (001/040)
-- only. 060 and 061 are the other held writes of the same change.
--
-- The organization is a TENANT inside Fanmetrics, never the product
-- brand. Its stored name was the run-together "GreenDoorArtists", which the
-- shell's org line renders verbatim. Only the display name changes: the id and
-- the slug ('greendoorartists') stay as they are, so nothing keyed on them moves.
--
-- GUARDED: only a row whose name is EXACTLY the old spelling changes. A name
-- the owner already edited in Settings is never overwritten, and a database
-- without that org (a teammate's, a test) is a no-op.
--
-- REVERSIBLE: data_change_log keeps the old value of every changed row
-- (written BEFORE the update, same transaction). Undo:
--   UPDATE organizations SET name = (
--       SELECT old_value FROM data_change_log l
--        WHERE l.change = '062_org_display_name' AND l.row_id = organizations.id)
--    WHERE id IN (SELECT row_id FROM data_change_log WHERE change = '062_org_display_name');
--
-- NOT CHANGED: mesh_org's stored payload still says "GreenDoorArtists" (team sync
-- is off; nothing reads it today), and the team controller's fallback literal.

CREATE TABLE IF NOT EXISTS data_change_log (
  id          INTEGER PRIMARY KEY,
  change      TEXT    NOT NULL,              -- the migration / repair name
  table_name  TEXT    NOT NULL,
  row_id      TEXT    NOT NULL,
  column_name TEXT    NOT NULL,
  old_value   TEXT,
  new_value   TEXT,
  changed_at  TEXT    NOT NULL,
  UNIQUE (change, table_name, row_id, column_name)
);

INSERT OR IGNORE INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at)
SELECT '062_org_display_name', 'organizations', id, 'name', name, 'Green Door Artists',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM organizations
 WHERE name = 'GreenDoorArtists';

UPDATE organizations
   SET name = 'Green Door Artists',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE name = 'GreenDoorArtists';
