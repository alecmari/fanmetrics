-- Migration 054: HARD-019 — recode the fabricated metric zeros migration 039
-- did not reach.
--
-- BACKUP MECHANISM (same as 039, re-confirmed by reading electron/v2/db/migrate.js
-- before writing this file): migrate.js calls backupDatabase('pre-migration')
-- (VACUUM INTO — electron/v2/db/backup.js) ONCE, before the apply loop, whenever
-- there is at least one unapplied migration file. This file is a data-fix DML
-- migration, so that timestamped snapshot in <dbDir>/backups/ is the required
-- backup-before-repair.
--
-- This file runs EXACTLY ONCE per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (migrate.js). Every statement
-- below is IDEMPOTENT BY CONSTRUCTION: the predicate each one clears (`= 0`) is
-- the very condition it removes, so a forced re-run updates 0 rows.
--
-- It declares no tables, so migrate.js's post-apply materialization assertion is
-- a no-op for it (same as 039/026/030/010).
--
-- ===========================================================================
-- WHY THIS IS FORWARD-ONLY AND SAFE ON A PAIRED WORKSPACE
-- ===========================================================================
-- The owner runs two Macs. A data-repair migration is only safe here if it
-- cannot fight the sync lane. It cannot, for three checked reasons:
--
--   1. `post_metric_points` is NOT in the live publish path. The current outbox
--      (electron/v2/sync/outbox.js) enqueues OBSERVATIONS only — its own header
--      states "observations.js is the only caller". The legacy oplog triggers
--      that once mirrored this table (electron/v2/sync/oplog-shape.js) are not
--      installed on the workspace (`sqlite_master` carries no trg_sync_oplog_*
--      trigger, and `sync_oplog` holds 0 rows). This UPDATE therefore enqueues
--      nothing and cannot produce an outbox burst.
--   2. The recode is DETERMINISTIC and CONDITION-BASED, not id-based. The second
--      Mac applies this same file to its own rows and converges on the same
--      result independently. No cross-device coordination is needed and no
--      row-identity assumption is made.
--   3. It CANNOT be undone by a later capture. `post_metric_points` is
--      insert-only on UNIQUE(post_id, captured_at) with ON CONFLICT DO NOTHING
--      (electron/v2/write-models/posts.js), so a re-scrape of an already-captured
--      instant is a no-op — a repaired row stays repaired.
--
-- The projection that turns metric points into publishable observations
-- (electron/v2/ingest/post-metric-observations.js) reads ONLY the row the
-- current run just wrote (`WHERE m.captured_at = ?`), and it mints 0 as evidence
-- ("ZERO IS EVIDENCE; NULL IS NOT"). So this file repairs the record at rest,
-- and the capability gate in _metric-capability.js + the write-model guard in
-- upsertMetricPoint are what stop a NEW fabricated 0 from being published as a
-- measurement. Neither alone is sufficient; both ship together.
--
-- RESIDUAL, STATED PLAINLY: observations already minted from a fabricated 0
-- before this migration are not retracted here. On the live workspace that set
-- is empty (0 rows in `observations` match post:%:shares or post:%:views with
-- value 0), so there is nothing to retract today; a device where it is non-empty
-- keeps those rows and they are covered by the observation lane's own
-- supersession rules, not by a DELETE from here.
--
-- ===========================================================================
-- (1) `shares` — the half of migration 039 that was never written.
-- ===========================================================================
--   039 recoded fabricated `saves` zeros for seven platforms and left the
--   IDENTICAL `shares` fabrication in place. Live distribution (read-only query
--   over 19,571 post_metric_points rows, 2026-08-28), non-null / >0 / MAX:
--
--     instagram     3,124 /     0 /       0
--     youtube       1,890 /     0 /       0
--     youtubemusic    535 /     0 /       0
--     twitch          540 /     0 /       0
--     spotify         455 /     0 /       0
--     soundcloud      275 /     0 /       0
--     facebook      4,867 / 2,592 /     654   <- REAL, not touched
--     tiktok        3,213 / 3,130 / 187,900   <- REAL, not touched
--
--   Same derivation 039 used for saves: whenever the column IS NOT NULL on these
--   six platforms its value is ALWAYS exactly 0 — no other value has ever been
--   observed — so the 0 is a placeholder the emit sites wrote, not a count.
--   Facebook and TikTok are deliberately excluded: both carry real, positive
--   share counts that must survive untouched. Recodes by base_platform (not
--   platform_key) so the `_2`/`_3` compound-account lanes are covered, exactly
--   as 039 did.
--
--   USER-VISIBLE DEFECT THIS CLOSES: post-history emitted `shares` RAW while
--   post-detail nulled it, so the same Instagram post read "0 shares" in the
--   list and "—" on its detail screen. 313 IG posts and 30 YT posts showed a
--   confident "0 shares" at their latest capture.
--
--   IDEMPOTENT BY CONSTRUCTION: `shares = 0` is the condition being cleared.
-- ===========================================================================
UPDATE post_metric_points
   SET shares = NULL
 WHERE shares = 0
   AND post_id IN (
     SELECT id FROM posts
      WHERE base_platform IN (
        'instagram', 'youtube', 'youtubemusic',
        'twitch', 'spotify', 'soundcloud'
      )
   );

-- ===========================================================================
-- (2) `views` on post SHAPES that cannot report one.
-- ===========================================================================
--   Views capability is a property of (base_platform, post_type), not of the
--   platform. Two shapes have never once produced a positive value:
--
--     instagram / post_type='image'   1,257 rows, 710 zeros, MAX(views) = 0
--     facebook  / post_type='post'    1,230 rows, all zeros, MAX(views) = 0
--     facebook  / post_type=''        1,193 rows, all zeros, MAX(views) = 0
--
--   Instagram static media has no impression readout in the capture path, and a
--   Facebook photo/text/link post has no play count to read — the DOM path's
--   type inference (src/scrapers/facebook.js, HARD-027: /reel/ → reel,
--   /videos/ → video, else post) names exactly the shapes that do and do not.
--   Facebook video/reel and Instagram reel/video are NOT touched here: they hold
--   554 and 3,406 real positive view counts respectively.
--
--   USER-VISIBLE DEFECT THIS CLOSES: 92 Instagram image posts printed a
--   confident "0 views" in Posts/Library at their latest capture.
--
--   IDEMPOTENT BY CONSTRUCTION: `views = 0` is the condition being cleared.
-- ===========================================================================
UPDATE post_metric_points
   SET views = NULL
 WHERE views = 0
   AND post_id IN (
     SELECT id FROM posts
      WHERE (base_platform = 'instagram' AND LOWER(COALESCE(post_type, '')) = 'image')
         OR (base_platform = 'facebook'
             AND LOWER(COALESCE(post_type, '')) NOT IN ('video', 'reel'))
   );

-- ===========================================================================
-- (3) Facebook video/reel `views` captured BEFORE the harvester existed.
-- ===========================================================================
--   The code that can produce a positive Facebook view count shipped on
--   2026-07-05 (commit f8bca65c, "feat(facebook): exact video/reel view counts
--   via public desktop Videos-tab play_count overlay"). The live data agrees to
--   the day: MIN(captured_at) over every Facebook row with views > 0 is
--   2026-07-06T02:01:45.546Z, and the three preceding months are unanimous —
--   2026-04: 644 rows / 0 positive, 2026-05: 650 / 0, 2026-06: 1,740 / 0.
--
--   So every Facebook view value written before that date was produced by a code
--   path that could only ever write 0. This is a code-anchored fact, identical
--   on both Macs (same repo history), not a statistical inference from one
--   device's rows — which is what makes the date cutoff safe to hard-code.
--
--   The cutoff is the first observed measurement, not the commit date, so a row
--   captured between the commit landing and the first successful read is treated
--   as pre-harvester (the conservative direction: it recodes a zero that could
--   not have been a reading anyway).
--
--   IDEMPOTENT BY CONSTRUCTION: `views = 0` is the condition being cleared.
-- ===========================================================================
UPDATE post_metric_points
   SET views = NULL
 WHERE views = 0
   AND captured_at < '2026-07-06'
   AND post_id IN (
     SELECT id FROM posts
      WHERE base_platform = 'facebook'
        AND LOWER(COALESCE(post_type, '')) IN ('video', 'reel')
   );

-- ===========================================================================
-- (4) A lifetime counter that REGRESSED to 0. The most damaging shape.
-- ===========================================================================
--   `views` on every platform here is a monotonic LIFETIME counter: it can stall,
--   it cannot decrease. A 0 recorded after the same post already measured a
--   positive value is therefore provably not a measurement — it is a failed read
--   stored as a number.
--
--   On the live workspace this rule matches 76 rows across 9 posts (75 Facebook,
--   1 Instagram), and it is the defect the owner would actually see:
--
--     post 82  (live, facebook video, "southern nights #piano…")
--       2026-07-28T19:26 views=9,274 → 2026-07-30T15:53 views=0 → still 0 at
--       2026-08-25T18:15, while the SAME rows carry likes=435 and shares=9.
--     post 790 (live, facebook video, "B3 fun times")
--       2026-08-03T17:07 views=1,304 → 2026-08-05T14:42 views=0 → still 0.
--
--   Both have deleted_at IS NULL, so Posts/Library, Dashboard and Calendar were
--   printing "0 views" for a post this application itself measured at 9,274 a
--   month earlier. The peak lost this way is post 1432 at 10,138 views.
--
--   Scoped to the platforms whose `views` is a lifetime counter. TikTok/Instagram
--   /YouTube/Twitch counters behave the same way, so they are included; the
--   streaming-catalog bases (spotify, youtubemusic) are excluded because their
--   "views" column carries imported stream totals under different write rules.
--
--   The write-model guard added alongside this migration
--   (electron/v2/write-models/posts.js, upsertMetricPoint) refuses to MINT a new
--   0 over a post that has already measured a positive value, so this class
--   cannot re-accumulate after the repair.
--
--   IDEMPOTENT BY CONSTRUCTION: `views = 0` is the condition being cleared. The
--   EXISTS subquery reads `views > 0`, which this statement never creates, so a
--   re-run finds nothing.
-- ===========================================================================
UPDATE post_metric_points
   SET views = NULL
 WHERE views = 0
   AND post_id IN (
     SELECT id FROM posts
      WHERE base_platform NOT IN ('spotify', 'youtubemusic')
   )
   AND EXISTS (
     SELECT 1 FROM post_metric_points earlier
      WHERE earlier.post_id = post_metric_points.post_id
        AND earlier.captured_at < post_metric_points.captured_at
        AND earlier.views > 0
   );
