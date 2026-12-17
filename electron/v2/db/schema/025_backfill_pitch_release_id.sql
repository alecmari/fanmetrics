-- 025_backfill_pitch_release_id.sql
--
-- Through-line B: link pitches to releases. pitch_submissions.release_id was
-- NULL on every row, which starved the Trends cross-reference engine
-- (placement-impact, release-lift) and fragmented the playlisting by-song view.
-- This backfills release_id by matching the pitch's track_title to a release
-- title on the SAME account.
--
-- MATCHING (title normalization, cover/feat-aware):
--   normalize(t) = lower(t), then strip everything from the first " (" onward.
--   This folds "Paper Lanterns (Old Band Cover)" → "paper lanterns",
--   "Middle of Nowhere (Old Band  Cover)" → "middle of nowhere", and matches a bare
--   "September" pitch to the "September (feat. Ava Lindqvist)" release.
--   When several releases share a normalized title (e.g. a real title-keyed song
--   plus a 0-stream Pandora-track husk of the same name), PREFER the release
--   carrying metric points, so a pitch links to the real song, never a husk.
--
-- IDEMPOTENT: only fills rows where release_id IS NULL.
-- ADDITIVE / NON-DESTRUCTIVE: sets a FK from NULL to a valid release; no schema
-- change, no row removal. Re-running is a no-op. Untitled pitches (NULL/blank
-- track_title — e.g. the 34 untitled SubmitHub rows) are left NULL (honest: they
-- carry no title to match).

UPDATE pitch_submissions
   SET release_id = (
     SELECT r.id
       FROM releases r
      WHERE r.account_id = pitch_submissions.account_id
        AND TRIM(CASE WHEN instr(LOWER(r.title), ' (') > 0
                      THEN substr(LOWER(r.title), 1, instr(LOWER(r.title), ' (') - 1)
                      ELSE LOWER(r.title) END)
          = TRIM(CASE WHEN instr(LOWER(pitch_submissions.track_title), ' (') > 0
                      THEN substr(LOWER(pitch_submissions.track_title), 1, instr(LOWER(pitch_submissions.track_title), ' (') - 1)
                      ELSE LOWER(pitch_submissions.track_title) END)
      ORDER BY (SELECT COUNT(*) FROM release_metric_points p WHERE p.release_id = r.id) DESC,
               r.created_at ASC, r.id ASC
      LIMIT 1
   )
 WHERE release_id IS NULL
   AND track_title IS NOT NULL
   AND TRIM(track_title) <> '';
