-- Migration 092: the uniqueness of the global pitch identity added by 091.
--
-- UNIQUE per (account_id, pitch_uid), not globally: an owner move of a pitch
-- between artists publishes two partitions, and a reader may briefly hold the
-- same pitch under both artists between the two applies. Partial: a row the
-- boot backfill (repairs/pitch-uid.js) has not reached yet holds NULL.
--
-- A separate file from 091 because it is idempotent (IF NOT EXISTS) and 091's
-- ALTER TABLE ADD COLUMN is not; additive (an index only).

CREATE UNIQUE INDEX IF NOT EXISTS idx_pitch_submissions_uid
  ON pitch_submissions (account_id, pitch_uid)
  WHERE pitch_uid IS NOT NULL;
