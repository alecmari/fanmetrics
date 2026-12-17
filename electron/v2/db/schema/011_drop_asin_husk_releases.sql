-- 011_drop_asin_husk_releases.sql
--
-- U-17 data-fix: the Amazon extension collector created "releases" whose title
-- is a bare unresolved ASIN (e.g. B0EARRT2C6) with zero-stream metric points.
-- They render as garbage rows in the discography. Forward imports now skip
-- unresolved-ASIN titles (sync-import guard); this migration removes the husks
-- already on disk.
--
-- CONSERVATIVE match — a row is a husk only when ALL hold:
--   * title is exactly B0 + 8 uppercase alphanumerics (the ASIN shape)
--   * payload says it came from the extension
--   * it has NO metric point with a positive stream count
--   * it has no release_tracks children
-- ADDITIVE-SAFE / IDEMPOTENT: deleting an already-deleted row is a no-op.
DELETE FROM release_metric_points
WHERE release_id IN (
  SELECT r.id FROM releases r
  WHERE r.title GLOB 'B0[0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z]'
    AND json_extract(r.payload_json, '$.source') = 'extension'
    AND NOT EXISTS (SELECT 1 FROM release_metric_points p WHERE p.release_id = r.id AND IFNULL(p.streams, 0) > 0)
    AND NOT EXISTS (SELECT 1 FROM release_tracks t WHERE t.release_id = r.id)
);

DELETE FROM releases
WHERE title GLOB 'B0[0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z]'
  AND json_extract(payload_json, '$.source') = 'extension'
  AND NOT EXISTS (SELECT 1 FROM release_metric_points p WHERE p.release_id = releases.id)
  AND NOT EXISTS (SELECT 1 FROM release_tracks t WHERE t.release_id = releases.id);
