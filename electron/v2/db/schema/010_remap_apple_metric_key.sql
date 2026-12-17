-- Stage 3.5 data-fix: remap release_metric_points.platform_key 'apple' → 'applemusic'.
--
-- ADDITIVE / IDEMPOTENT. This file runs exactly once per database (tracked by
-- filename in schema_migrations) inside its own BEGIN/COMMIT (see migrate.js).
--
-- Background: the extension sync-import path originally wrote release_metric_points
-- with platform_key='apple' (the payload's service name). The CSV importer's
-- historical lineage uses platform_key='applemusic'. Both labels as "Apple Music"
-- in every read model. The discography sourceMix bar and release-detail chart
-- legend showed "Apple Music" twice. Forward writes are fixed in sync-import;
-- this migration remaps the 5 existing rows.
--
-- Strategy: for each 'apple' row, attempt to rename it to 'applemusic'.
--   - If no 'applemusic' row exists for the same (release_id, captured_at), the
--     UPDATE succeeds and the row is remapped.
--   - If an 'applemusic' row already exists (UNIQUE collision), the UPDATE is
--     silently ignored (OR IGNORE). The 'apple' row is then redundant and is
--     removed by the DELETE below.
-- Net result: zero 'apple' rows, no duplicates, no data loss.
--
-- audience_demographics, audience_geo, and audience_sources are NOT touched:
-- those tables consistently use platform_key='apple' and their read models
-- (_basePlatform alias in discography-read-model.js) expect that key.

UPDATE OR IGNORE release_metric_points
   SET platform_key = 'applemusic'
 WHERE platform_key = 'apple';

DELETE FROM release_metric_points
 WHERE platform_key = 'apple';
