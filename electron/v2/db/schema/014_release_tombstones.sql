-- Migration 014: release tombstones — suppress resurrection of deliberately
-- deleted releases on the next extension/collector sync.
--
-- ADDITIVE ONLY. Runs exactly once per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (see migrate.js). CREATE TABLE
-- IF NOT EXISTS as belt-and-suspenders, matching 001–013.
--
-- THE PROBLEM THIS SOLVES
--   v2:fixes:deleteReleases (electron/v2/write-models/data-fixes.js) removes a
--   release row + its cascade children, but writes no record that it was deleted.
--   The release identity in `releases` is (account_id, canonical_key) where
--   canonical_key is title-based for catalog rows that have no UPC/ISRC (the
--   exact case for the mis-attributed Apple Music / Pandora rows). So the very
--   next extension sync of that dashboard upserts the same title straight back in
--   — the deletion "doesn't stick" (resurrection).
--
--   This is the release-level analog of the ACCOUNT tombstone (tombstones.json /
--   accounts-store.isTombstoned): a small record, keyed by a stable identity,
--   that the ingest path consults before (re)writing.
--
-- THE KEY
--   (account_id, normalized_title, platform_key). normalized_title is the SAME
--   normalizeReleaseTitle() value that buildReleaseKey() folds into a title-based
--   canonical_key and that the read models match captions on — so a tombstone the
--   deletion records always equals the key a re-scraped title resolves to.
--   platform_key is the canonical metric platform key the release had data on
--   ('applemusic', 'pandora', …) so a deletion targeted at one dashboard does not
--   silently ban the same title on a different platform. platform_key = '*' is a
--   wildcard (release had no platform-specific provenance) that blocks all
--   platforms. The ingest check (electron/sync-import) honours both the exact
--   platform and the wildcard.
--
--   ON DELETE CASCADE on account_id: removing an account purges its tombstones
--   alongside the rest of its SQLite footprint (consistent with
--   mirrorPurgeAccountData). Tombstones are intentionally NOT cascaded by the
--   release delete — they must OUTLIVE the row they describe.
CREATE TABLE IF NOT EXISTS deleted_releases (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  normalized_title TEXT NOT NULL,
  platform_key     TEXT NOT NULL,        -- canonical platform key, or '*' = all platforms
  original_title   TEXT,                 -- human-readable title at delete time (audit)
  canonical_key    TEXT,                 -- the releases.canonical_key that was removed (audit)
  deleted_at       TEXT NOT NULL,
  payload_json     TEXT NOT NULL DEFAULT '{}',
  -- Re-deleting an already-tombstoned title is a no-op upsert (ON CONFLICT DO
  -- NOTHING in the write-model), never a duplicate or a constraint failure.
  UNIQUE (account_id, normalized_title, platform_key)
);

-- The ingest skip-check reads by (account_id, normalized_title); index it.
CREATE INDEX IF NOT EXISTS idx_deleted_releases_lookup
  ON deleted_releases (account_id, normalized_title);
