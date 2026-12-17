-- Migration 016: normalize release_date to bare YYYY-MM-DD.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations). No new columns or tables — this is a data-fixup migration
-- that strips the 'T…Z' suffix from ISO timestamp dates so the read model and
-- display layer see a consistent 'YYYY-MM-DD' format everywhere.
--
-- THE PROBLEM THIS SOLVES
--   Four releases were written with full ISO timestamps
--   (e.g. '2025-12-05T00:00:00Z') by the sync-import / capture path, which
--   passes r.releaseDate verbatim from the platform payload. All other sources
--   (Spotify CSV, Pandora CSV) write bare 'YYYY-MM-DD' strings. The display
--   adapter's formatReleaseDate already handles both via new Date(), but the
--   ORDER BY release_date DESC sort in loadDiscography compares strings
--   lexicographically — a timestamp string sorts correctly (it starts with the
--   same date prefix), but downstream text comparisons (e.g. sort='newest') and
--   any future date arithmetic will be cleaner with a single canonical format.
--   Normalizing at rest eliminates the inconsistency rather than papering over
--   it in every read path.
--
-- IDEMPOTENCY: the UPDATE WHERE clause only touches rows that actually contain
-- a 'T'. Re-running the migration is a silent no-op (matched rows already
-- look like 'YYYY-MM-DD' after the first run, and the WHERE condition won't
-- match them again).

UPDATE releases
   SET release_date = substr(release_date, 1, 10)
 WHERE release_date LIKE '%T%';
