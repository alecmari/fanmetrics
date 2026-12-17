-- Migration 036: add account_id to post_metric_points.
--   Closes DEEP-010 / query-efficiency-1 / P5-1 (the schema half).
--
-- ADDITIVE ONLY. This file runs exactly once per database (tracked by filename
-- in schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). node:sqlite
-- DDL is transactional, so a crash between the ALTER and the COMMIT rolls the
-- column back and the file re-runs cleanly next launch — never half-applied.
--
-- WHY: post_metric_points has no account_id, so every "latest metric per post"
-- subquery (MAX(captured_at) GROUP BY post_id) in the social read models has to
-- cross-scan EVERY tenant's metric rows before the account predicate can be
-- applied. Adding account_id + a composite covering index lets those subqueries
-- filter to one account up front. Verified on the live DB: 11,860 rows / 1,031
-- posts, ~8ms today, projected ~150ms at 10x growth.
--
-- DATA SAFETY: nothing is dropped or rewritten. We add ONE nullable column and
-- backfill it from each row's parent post via a correlated subquery — a pure
-- column-population UPDATE. Row counts are unchanged. Pre-existing rows whose
-- parent post is somehow absent (orphan) keep account_id = NULL, which is the
-- honest "unknown" value and still matches today's behavior. New writes populate
-- the column at insert time (see write-models/posts.js upsertMetricPoint).
--
-- COORDINATION (S3 -> S1): once this column + index land, S1 may add
-- "WHERE account_id = ?" to the 8 latest-per-post read-model subqueries. S3 ships
-- the column FIRST; S1's query edits are gated on it.

ALTER TABLE post_metric_points ADD COLUMN account_id TEXT;

-- Backfill from the parent post. Correlated subquery keeps it a single
-- set-based statement; posts.id is the INTEGER PRIMARY KEY so each lookup is a
-- rowid point-read. WHERE account_id IS NULL makes a re-run (defensive) a no-op.
UPDATE post_metric_points
   SET account_id = (
         SELECT p.account_id FROM posts p WHERE p.id = post_metric_points.post_id
       )
 WHERE account_id IS NULL;

-- Composite covering index for the latest-per-post-per-account scans. DESC on
-- captured_at matches the "newest first" read direction so the index covers the
-- ORDER BY without a temp B-tree sort.
CREATE INDEX IF NOT EXISTS idx_pmp_account_post_captured
  ON post_metric_points (account_id, post_id, captured_at DESC);
