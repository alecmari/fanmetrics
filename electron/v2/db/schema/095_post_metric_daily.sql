-- Migration 095 (1.9 Plan E, N7): one rule for the day's post reading.
--
-- post_metric_points keeps every reading at its exact instant (the writer's
-- ON CONFLICT(post_id, captured_at) DO NOTHING); nothing here removes or
-- rewrites a row. The view gives one row per (post_id, account_id, UTC day):
-- the reading with the greatest captured_at that day. captured_at is an ISO
-- instant and UNIQUE per post, so the pick is deterministic. The view selects
-- pm.* plus `day`; a column later added with ALTER TABLE ... ADD COLUMN appears
-- in the view. `day` is reserved: no column of post_metric_points may be named
-- `day` (it would show as `day:1` in the view).
--
-- A LATER REBUILD of post_metric_points (CREATE new; DROP; RENAME) must
-- DROP VIEW post_metric_daily first and recreate it after, in the same file.
-- Otherwise DROP TABLE fails ("error in view post_metric_daily: no such table")
-- and the file rolls back; and renaming the old table aside first silently
-- repoints the view at the renamed table.
--
-- The pick is among rows of the same account_id, the scope every reader uses
-- (PERF/036): a row stamped with another account never wins a day. The writer
-- stamps the post's own account and refuses NULL, so for every row it writes
-- this is exactly one row per (post_id, day). The unary + on x.account_id keeps
-- the planner on idx_post_metric_points_post_day for the day's MAX.
--
-- Additive and local: an index and a view travel in no edition and are in no
-- content or hold hash (the sync hashes travelling TABLES only).

CREATE INDEX IF NOT EXISTS idx_post_metric_points_post_day
  ON post_metric_points (post_id, substr(captured_at, 1, 10), captured_at);

CREATE VIEW IF NOT EXISTS post_metric_daily AS
  SELECT pm.*, substr(pm.captured_at, 1, 10) AS day
    FROM post_metric_points pm
   WHERE pm.captured_at = (
           SELECT MAX(x.captured_at)
             FROM post_metric_points x
            WHERE x.post_id = pm.post_id
              AND +x.account_id IS pm.account_id
              AND substr(x.captured_at, 1, 10) = substr(pm.captured_at, 1, 10)
         );
