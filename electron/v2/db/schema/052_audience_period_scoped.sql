-- Migration 052: audience_geo + audience_demographics — period-scoped UNIQUE
-- keys (ST-21 HIGH / ST-22 MED).
--
-- ST-21/ST-22: both tables' 007 UNIQUE constraints omit `period`, even though
-- both tables carry a `period` column that the write model (upsertAudienceGeo /
-- upsertAudienceDemographic) has always populated from the caller. Two
-- different analytics windows captured on the same day for the same
-- (account, platform, scope/dimension, code/bucket, name) key — e.g. Amazon
-- geo under `last_7_days` and then `last_28_days`, or Spotify demographics
-- under `28day` and then `12month` — collide on the OLD key and silently
-- overwrite each other via ON CONFLICT DO UPDATE, so only the LAST window
-- captured that day survives. Fix: add `period` to both UNIQUE constraints so
-- distinct windows coexist as distinct rows, exactly like release_geo (024)
-- already does for the release-scoped analog of audience_geo.
--
-- MUST SHIP WITH `write-models/audience.js` IN THE SAME COMMIT: shipping only
-- this schema half means the write model's ON CONFLICT target
-- (account_id, platform_key, captured_at, scope, code, name) no longer
-- matches ANY constraint on the rebuilt table (period is now part of the
-- constraint tuple) — SQLite raises "ON CONFLICT clause does not match any
-- PRIMARY KEY or UNIQUE constraint" and EVERY audience_geo / audience_demographics
-- write throws. Shipping only the write-model half means every INSERT throws
-- immediately (its ON CONFLICT target does not exist on the still-old table).
-- The two halves are one unit by construction.
--
-- NULL-PERIOD CALLERS: `period` is nullable (many real callers never pass one —
-- youtube/analytics-client.js's Graph ingest omits it entirely; the generic
-- instagram-demographics.js API-envelope ingest passes `period: null`
-- explicitly). SQLite treats NULL as DISTINCT in a UNIQUE index, so adding a
-- nullable `period` to the key WITHOUT normalizing it would silently regress
-- those callers from latest-wins updates into unbounded duplicate-row
-- accumulation on every re-capture (ON CONFLICT would never engage for two
-- NULL-period rows). `write-models/audience.js` closes this the same way it
-- already closes it for the `code` column on this exact table (NULL -> '',
-- documented there and on release_geo/024): both upsert functions now
-- normalize a missing period to '' before it reaches the key, so "no period
-- supplied" is one stable, self-colliding identity, while two rows with
-- genuinely different non-empty period strings coexist as intended. THIS HALF
-- DOES need a data-level fix, not just a write-model one: every row written
-- BEFORE this migration under the old, period-blind UNIQUE constraint still
-- holds raw `period = NULL` on disk. After this migration ships, the write
-- model always upserts with period=''. NULL <> '' in SQLite, so ON CONFLICT
-- would never match a legacy NULL-period row against a post-052 ''-period
-- upsert — every re-capture of that same place/dimension would silently mint
-- a brand-new row instead of updating the legacy one, forever. The rebuild's
-- INSERT...SELECT (step 3 below) is the one moment those legacy rows can be
-- normalized in place, so it applies COALESCE(period, '') rather than copying
-- `period` verbatim. `period TEXT` (nullable) still stays as declared —
-- '' is a normal, storable value, not a schema constraint — only the copied
-- VALUES change, on top of the write model's parameter binding.
--
-- COLUMN AUDIT (030-051, the 049/050 lesson: a rebuild must carry every
-- column the LIVE table actually has today, not just what 007 originally
-- declared). Grepped every schema file 030-051 for `audience_geo` and
-- `audience_demographics`:
--   * 031_mesh_provenance.sql: `ALTER TABLE audience_demographics ADD COLUMN
--     sync_synced_at TEXT;` and `ALTER TABLE audience_geo ADD COLUMN
--     sync_synced_at TEXT;` (delta-selection watermark, mesh sync). Carried
--     below on BOTH tables, in both the CREATE and the INSERT...SELECT list.
--   * No other migration in 030-051 touches either table (024_release_geo.sql
--     and 041_playlist_follower_snapshots.sql only reference them in prose —
--     grepped, no ALTER/CREATE against these two names).
--   * No FK anywhere in electron/v2/db/schema/ references audience_geo or
--     audience_demographics (grepped `REFERENCES audience_geo` /
--     `REFERENCES audience_demographics` — zero hits): safe to rename/drop.
--   * No TRIGGER anywhere targets either table (grepped `TRIGGER` across
--     electron/v2/db/schema/ and checked each hit — none touch these tables).
--   * Only indexes on either table are the two read indexes this migration
--     itself recreates (idx_audience_demographics_account,
--     idx_audience_geo_account) plus the inline UNIQUE constraints being
--     replaced — confirmed via `PRAGMA index_list` reasoning against 007's
--     sole CREATE INDEX statements for these tables.
--
-- SAME REBUILD SHAPE AS 037/049/050 (SQLite cannot add a column to, or drop,
-- a table-level UNIQUE constraint in place): rename each table aside, CREATE
-- TABLE with the FINAL name (the only declared CREATE TABLE per table, so
-- migrate.js's post-apply table-materialization assertion is satisfied), copy
-- every row straight across with `period` normalized via COALESCE(period, '')
-- (no destructive collapsing needed — the OLD, stricter constraint already
-- guaranteed uniqueness across every captured_at slice regardless of period,
-- so there cannot be a period-vs-period collision under the new, more
-- granular key, nor a NULL-vs-'' collision from the normalization itself),
-- drop the old table, recreate indexes.
-- CRASH-SAFE: runs inside migrate.js's own BEGIN/COMMIT (do NOT add
-- transaction control here) -- a failure at any step rolls back the RENAME
-- too, restoring the original table; it re-runs next launch.
PRAGMA foreign_keys = ON;

-- ===========================================================================
-- audience_demographics rebuild
-- ===========================================================================

-- 1. Move the existing table aside (its indexes + inline UNIQUE follow it,
--    dropped in step 4).
ALTER TABLE audience_demographics RENAME TO audience_demographics_old;

-- 2. Recreate with the FINAL name. 007's column set PLUS 031's sync_synced_at
--    (see column audit above). Only the UNIQUE constraint changes: `period`
--    added to the key tuple.
CREATE TABLE audience_demographics (
  id              INTEGER PRIMARY KEY,
  account_id      TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform_key    TEXT    NOT NULL,
  captured_at     TEXT    NOT NULL,
  period          TEXT,
  dimension       TEXT    NOT NULL,
  bucket          TEXT    NOT NULL,
  pct             REAL,
  listeners       INTEGER,
  source          TEXT    NOT NULL DEFAULT 'extension',
  payload_json    TEXT    NOT NULL DEFAULT '{}',
  sync_synced_at  TEXT,                        -- 031: delta-selection watermark (synced relay time, not raw OS time)
  UNIQUE (account_id, platform_key, captured_at, period, dimension, bucket)
);

-- 3. Copy every row straight across -- no destructive collapsing needed: the
--    OLD, period-blind constraint already guaranteed uniqueness across every
--    (account_id, platform_key, captured_at, dimension, bucket) tuple, so
--    there cannot be a period-vs-period collision under the new (more
--    granular) key. BUT `period` itself is normalized during the copy:
--    COALESCE(period, '') turns legacy raw-NULL periods into the '' sentinel
--    that write-models/audience.js now always upserts with, so those rows
--    stay reachable by ON CONFLICT after this migration ships instead of
--    silently duplicating on every re-capture (see the NULL-PERIOD CALLERS
--    header block above). This COALESCE cannot itself create a NEW collision:
--    it could only collide two legacy rows that agree on every other key
--    column and differ solely in period NULL vs period '' -- but the OLD
--    constraint (account_id, platform_key, captured_at, dimension, bucket)
--    never included period at all, so it already forbade two rows sharing
--    that tuple regardless of what period held. At most one row can exist per
--    tuple pre-migration, so there is no NULL/'' pair left to collapse.
INSERT INTO audience_demographics
  (id, account_id, platform_key, captured_at, period, dimension, bucket, pct,
   listeners, source, payload_json, sync_synced_at)
SELECT id, account_id, platform_key, captured_at, COALESCE(period, '') AS period,
       dimension, bucket, pct, listeners, source, payload_json, sync_synced_at
FROM audience_demographics_old;

-- 4. Drop the old table (and its now-detached UNIQUE + index), freeing the
--    index name reused below.
DROP TABLE audience_demographics_old;

-- 5. Recreate the read index (same one 007 created).
CREATE INDEX IF NOT EXISTS idx_audience_demographics_account
  ON audience_demographics (account_id, platform_key, captured_at);

-- ===========================================================================
-- audience_geo rebuild
-- ===========================================================================

-- 1. Move the existing table aside.
ALTER TABLE audience_geo RENAME TO audience_geo_old;

-- 2. Recreate with the FINAL name. 007's column set PLUS 031's sync_synced_at.
--    Only the UNIQUE constraint changes: `period` added to the key tuple.
CREATE TABLE audience_geo (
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
  sync_synced_at   TEXT,                        -- 031: delta-selection watermark (synced relay time, not raw OS time)
  UNIQUE (account_id, platform_key, captured_at, period, scope, code, name)
);

-- 3. Copy every row straight across -- same non-destructive reasoning as
--    audience_demographics above, INCLUDING the same COALESCE(period, '')
--    normalization: the OLD constraint (account_id, platform_key,
--    captured_at, scope, code, name) never included period, so it already
--    guaranteed at most one row per that tuple regardless of period's value
--    -- no legacy NULL/'' pair can exist to collide when period is folded to
--    '' here. Without this, legacy NULL-period rows would be permanently
--    unreachable by post-052 ON CONFLICT upserts (which always bind '').
INSERT INTO audience_geo
  (id, account_id, platform_key, captured_at, period, scope, code, name, region,
   listeners, active_listeners, active_pct, source, payload_json, sync_synced_at)
SELECT id, account_id, platform_key, captured_at, COALESCE(period, '') AS period,
       scope, code, name, region, listeners, active_listeners, active_pct, source,
       payload_json, sync_synced_at
FROM audience_geo_old;

-- 4. Drop the old table (and its now-detached UNIQUE + index), freeing the
--    index name reused below.
DROP TABLE audience_geo_old;

-- 5. Recreate the read index (same one 007 created).
CREATE INDEX IF NOT EXISTS idx_audience_geo_account
  ON audience_geo (account_id, platform_key, captured_at);
