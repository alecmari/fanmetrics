-- Migration 038: v5 foundation — indexes/columns from docs/v5-redesign/DB-AUDIT.md §1.
--   Bundles F2, F3, F5a, F5b, F9, F10 into ONE reviewed, additive migration
--   (per DB-AUDIT.md §4 "Migration plan"). All backfills below were verified
--   clean against the live DB by the audit (see the cited row counts in each
--   section). ADDITIVE ONLY: no table is dropped or rebuilt; every ALTER is a
--   nullable column add; every INDEX/backfill is idempotent so a defensive
--   re-run (or a crash-and-retry — this file runs once inside migrate.js's own
--   BEGIN/COMMIT, see migrate.js) is always safe.
--
-- ===========================================================================
-- F2 (DB-AUDIT §1): stream_imports idempotent re-import guard.
--   stream_imports.file_hash had no UNIQUE constraint, so the importer's
--   findStreamImportByHash-then-insertStreamImport flow (releases.js) was a
--   check-then-act race: two concurrent imports of the same file could both
--   pass the pre-check and both insert a ledger row. Live DB: 99 rows, 0 NULL
--   file_hash, 0 dupes today — backfill-free, safe to add now. Partial index
--   (WHERE file_hash IS NOT NULL) because file_hash is nullable (some batch
--   ledger rows — e.g. the YouTube Reporting-API auto-sync batch in
--   analytics-client.js — never carry one) and NULLs must stay non-unique.
--   Write-model switches to ON CONFLICT(account_id, file_hash) DO NOTHING
--   (see write-models/releases.js insertStreamImport) — closes ledger B5.
-- ===========================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_stream_imports_account_hash
  ON stream_imports(account_id, file_hash) WHERE file_hash IS NOT NULL;

-- ===========================================================================
-- F3 (DB-AUDIT §1): organizations.slug uniqueness, added while it's free.
--   Live DB: 1 organization row, slug clean. Multi-org (Phase 4b) needs slugs
--   to be unique identifiers; adding the partial UNIQUE index now (before more
--   orgs exist) costs nothing and closes the door on a future collision.
--   Partial (WHERE slug IS NOT NULL) because slug is nullable today.
-- ===========================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_slug
  ON organizations(slug) WHERE slug IS NOT NULL;

-- ===========================================================================
-- F5a (DB-AUDIT §1): missing covering index for the playlisting
--   accepted-pitches query. EXPLAIN QUERY PLAN (audit) showed this query
--   falling back to a weak index plus a TEMP B-TREE sort. account_id + status
--   narrows to the tenant+outcome up front; date_resolved DESC covers the
--   "most recently resolved first" read order without a temp sort.
-- ===========================================================================
CREATE INDEX IF NOT EXISTS idx_pitch_submissions_account_status_resolved
  ON pitch_submissions(account_id, status, date_resolved DESC);

-- ===========================================================================
-- F5b (DB-AUDIT §1): release_metric_points.account_id — mirrors 036's proven
--   pattern (036_post_metric_points_account_id.sql added the same column to
--   post_metric_points for the identical reason). Without it, "latest metric
--   per release for this account" subqueries on the discography read model
--   must cross-scan every tenant's release_metric_points before the account
--   predicate applies (TEMP B-TREE on the hot path — DB-AUDIT verified this on
--   the live 4,634-row table). Nullable, denormalized from the parent release,
--   backfilled via a correlated subquery exactly like 036 backfilled
--   post_metric_points.account_id from posts. New writes populate the column
--   at insert time (see write-models/release-metric-points equivalent in
--   write-models/releases.js — coordinate with that write path).
-- ===========================================================================
ALTER TABLE release_metric_points ADD COLUMN account_id TEXT;

-- Backfill from the parent release. Correlated subquery keeps it a single
-- set-based statement; releases.id is a TEXT PRIMARY KEY so each lookup is a
-- rowid-equivalent point-read via the primary key index. WHERE account_id IS
-- NULL makes a re-run (defensive) a no-op — pre-existing rows whose parent
-- release is somehow absent (orphan) keep account_id = NULL, the honest
-- "unknown" value, matching today's behavior exactly.
UPDATE release_metric_points
   SET account_id = (
         SELECT r.account_id FROM releases r WHERE r.id = release_metric_points.release_id
       )
 WHERE account_id IS NULL;

-- Composite covering index for the latest-per-release-per-account scans.
-- DESC on captured_at matches the "newest first" read direction so the index
-- covers the ORDER BY without a temp B-tree sort (same shape as 036's
-- idx_pmp_account_post_captured).
CREATE INDEX IF NOT EXISTS idx_rmp_account_platform_captured
  ON release_metric_points (account_id, platform_key, captured_at DESC);

-- ===========================================================================
-- F9 (DB-AUDIT §1 / U2): comment likes/replies buried in payload_json.
--   100% of the live 12,899 comment rows carry both keys inside payload_json
--   under one of several scraper-specific names (likes / like_count /
--   likeCount / diggCount for TikTok). Promoting to typed columns unblocks the
--   comment-intelligence read model without a JSON-parse per row. Nullable —
--   legacy rows and any future scraper payload shape without these keys simply
--   read NULL (honest "unknown"), same as today's absence of the column.
--   WHERE <col> IS NULL guards make a defensive re-run a no-op.
-- ===========================================================================
ALTER TABLE comments ADD COLUMN likes INTEGER;
ALTER TABLE comments ADD COLUMN replies INTEGER;

UPDATE comments
   SET likes = COALESCE(
         json_extract(payload_json, '$.likes'),
         json_extract(payload_json, '$.like_count'),
         json_extract(payload_json, '$.likeCount'),
         json_extract(payload_json, '$.diggCount')
       )
 WHERE likes IS NULL;

UPDATE comments
   SET replies = json_extract(payload_json, '$.replies')
 WHERE replies IS NULL;

-- ===========================================================================
-- F10 (DB-AUDIT §1 / H3): daily_snapshots.followers_source typed column is
--   100% NULL on the live DB (migration 005 added it nullable, but nothing
--   ever stamped it) while the real provenance value lives inside
--   payload_json on every row (exact 155 / og_likes 71 / rounded 11 /
--   unset 2,054 — all valid members of the 009-enum). Backfilling from the
--   payload lets the dashboard read model switch from a per-row JSON-parse to
--   a plain column read.
--
--   RANK ORDERING IS NOT TOUCHED HERE. choosePreferredEntry() in
--   electron/store/shared/analytics-entry.js owns SOURCE_RANK
--   (graph/exact=3 > manual=2 > rounded=1 > unknown=0) and this migration only
--   PERSISTS the value that ranking already chose — it never re-ranks or
--   compares rows against each other. 'unknown' is the safe fallback for any
--   row whose payload never carried a followers_source at all (legacy rows
--   pre-dating the provenance work), matching choosePreferredEntry's own
--   treatment of a missing source as the lowest tier.
--   WHERE followers_source IS NULL makes a re-run a no-op.
-- ===========================================================================
UPDATE daily_snapshots
   SET followers_source = COALESCE(json_extract(payload_json, '$.followers_source'), 'unknown')
 WHERE followers_source IS NULL;
