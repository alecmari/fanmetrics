-- Migration 050: goals archive+recreate UNIQUE-key fix (MUS-3).
--
-- MUS-3: the 029 UNIQUE(account_id, type, platform, metric_key, window_unit,
-- window_anchor) constraint carries no status carve-out, so an ARCHIVED goal
-- still occupies its key slot. `write-models/goals.js`'s own documented
-- workflow -- "v1 has no update channel -- to change a target you archive +
-- recreate, which keeps the baseline contract honest" -- is therefore
-- impossible for the common case (recommitting to the SAME shape goal, e.g.
-- re-setting "post 3x/week on TikTok" after archiving last quarter's): the
-- INSERT hits the UNIQUE constraint against the archived row and createGoal()
-- returns the generic "A goal with the same type, platform, metric, and
-- window already exists." error (write-models/goals.js:67-69). The read
-- model compounds this: loadGoals only selects status IN ('active','achieved')
-- (goals-read-model.js:390) -- the archived row silently blocking creation is
-- never returned to the caller, so there is no way to discover why the create
-- failed, let alone which row to look at or re-archive.
--
-- FIX: uniqueness should only apply among LIVE goals (active/achieved) -- an
-- archived goal is a dismissed draft, not a standing claim on that key. SQLite
-- table-level UNIQUE constraints cannot be made partial or altered in place
-- (same limitation 037/049 hit for comments' dedup key), so this is a table
-- rebuild: drop the blanket UNIQUE constraint from the table definition and
-- replace it with a PARTIAL UNIQUE INDEX scoped to non-archived rows. No row's
-- data changes -- there cannot be a live-vs-live collision under the new
-- (looser) index, because the OLD, stricter constraint already guaranteed
-- uniqueness across every status including archived, so a plain INSERT...
-- SELECT carries every row across unchanged.
--
-- CRASH-SAFE: runs inside migrate.js's own BEGIN/COMMIT (do NOT add
-- transaction control here) -- a failure at any step rolls back the RENAME
-- too, restoring the original table; it re-runs next launch. SAME REBUILD
-- SHAPE AS 037/049 (goals has no incoming FK references from any other table,
-- confirmed by grep across electron/v2/db/schema/ -- safe to rename/drop).
--
-- COLUMN AUDIT (the 049 lesson: a rebuild must carry every column the LIVE
-- table actually has today, not just what 029 originally declared, or a later
-- ALTER TABLE ADD COLUMN silently reverts on rebuild). Grepped every schema
-- file 030-049 for `goals`: 031_mesh_provenance.sql ALTERs goals three times
-- -- origin_peer_id, sync_updated_at, sync_synced_at (mesh row-attribution +
-- arbitration + delta-watermark columns, added to goals alongside
-- pitch_submissions/personas/releases/release_tracks). No other migration
-- touches goals (040's comment only cites it as an example of an already-
-- mesh-synced table, no ALTER). No triggers exist on goals anywhere in
-- electron/v2/db/schema/ (grepped for TRIGGER + goals -- zero matches), and
-- the only indexes are the two read indexes + the UNIQUE constraint this
-- migration itself is replacing -- so those three columns are the entire
-- blind spot. All three carried below, in both the CREATE and the
-- INSERT...SELECT copy list.
PRAGMA foreign_keys = ON;

-- 1. Move the existing table aside (its indexes + inline UNIQUE follow it,
--    dropped in step 4).
ALTER TABLE goals RENAME TO goals_old;

-- 2. Recreate with the FINAL name (the only declared CREATE TABLE, so
--    migrate.js's post-apply table-materialization assertion is satisfied).
--    029's column set PLUS 031's three mesh columns (see the column audit
--    above) -- ONLY the UNIQUE constraint is removed here (replaced by the
--    partial index in step 5).
CREATE TABLE goals (
  id             INTEGER PRIMARY KEY,
  account_id     TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type           TEXT    NOT NULL,            -- 'content_cadence'|'placement_target'|'metric_target'
  title          TEXT    NOT NULL,            -- user-authored card headline
  target         INTEGER NOT NULL,            -- cadence N / placement count / metric threshold
  window_unit    TEXT    NOT NULL,            -- 'week'|'month'|'deadline'
  window_anchor  TEXT    NOT NULL,            -- 'YYYY-MM-DD' first-window start OR deadline
  marker         TEXT    NOT NULL DEFAULT '', -- configured #tag (cadence sub-variant); '' = none
  platform       TEXT    NOT NULL DEFAULT '', -- platform_key scope; '' = cross-platform
  metric_key     TEXT    NOT NULL DEFAULT '', -- 'followers'|'monthly_listeners'; '' = n/a
  baseline_value INTEGER,                     -- metric level at creation (metric_target); NULL else
  baseline_at    TEXT,                        -- ISO-8601 baseline capture time; NULL else
  status         TEXT    NOT NULL DEFAULT 'active', -- 'active'|'achieved'|'archived'
  created_at     TEXT    NOT NULL,            -- ISO-8601
  archived_at    TEXT,                        -- ISO-8601 when achieved/archived; NULL while live
  payload_json   TEXT    NOT NULL DEFAULT '{}',
  origin_peer_id  TEXT,                       -- 031: mesh row attribution; NULL = legacy local-origin row
  sync_updated_at TEXT,                       -- 031: mutable-row arbitration clock; NULL = legacy local-origin row
  sync_synced_at  TEXT                        -- 031: delta-selection watermark (synced relay time, not raw OS time)
);

-- 3. Copy every row straight across -- no destructive collapsing needed: the
--    OLD blanket constraint already guaranteed uniqueness across every
--    status, so there cannot be a duplicate under the new (looser) partial
--    index below.
INSERT INTO goals
  (id, account_id, type, title, target, window_unit, window_anchor, marker,
   platform, metric_key, baseline_value, baseline_at, status, created_at,
   archived_at, payload_json, origin_peer_id, sync_updated_at, sync_synced_at)
SELECT id, account_id, type, title, target, window_unit, window_anchor, marker,
       platform, metric_key, baseline_value, baseline_at, status, created_at,
       archived_at, payload_json, origin_peer_id, sync_updated_at, sync_synced_at
FROM goals_old;

-- 4. Drop the old table (and its now-detached UNIQUE + indexes), freeing the
--    index names reused below.
DROP TABLE goals_old;

-- 5. The uniqueness invariant, scoped to LIVE goals only -- an archived goal
--    never blocks a new (or recreated) goal on the same key.
--    `status != 'archived'` reads as "active or achieved", the exact set
--    loadGoals selects (goals-read-model.js:390) -- uniqueness now matches
--    what the user can actually see when judging whether a goal "already
--    exists".
CREATE UNIQUE INDEX IF NOT EXISTS idx_goals_unique_live
  ON goals (account_id, type, platform, metric_key, window_unit, window_anchor)
  WHERE status != 'archived';

-- 6. Recreate the read indexes (same set 029 created).
CREATE INDEX IF NOT EXISTS idx_goals_account_status
  ON goals (account_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_goals_account_type
  ON goals (account_id, type, platform);
