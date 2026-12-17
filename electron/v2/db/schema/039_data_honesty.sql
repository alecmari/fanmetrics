-- Migration 039: data honesty — fake-zero saves recode + passive provenance
-- recode (DB-AUDIT.md §2 D1/D3, §3 C5/C6/C7; DATA-INVENTORY.md H1/H2).
--
-- BACKUP MECHANISM (confirmed by reading electron/v2/db/migrate.js before writing
-- this file): migrate.js calls backupDatabase('pre-migration') (VACUUM INTO —
-- electron/v2/db/backup.js) ONCE, before the loop, whenever there is at least one
-- unapplied migration file. This file is the first pending migration after 038 in
-- any DB that hasn't seen it, so a timestamped pre-migration snapshot is written
-- to <dbDir>/backups/ before this file's BEGIN/COMMIT runs. Satisfies the kickoff's
-- backup-before-repair law — this is a data-fix DML migration, not schema-only.
--
-- This file runs EXACTLY ONCE per database (tracked by filename in
-- schema_migrations) inside its own BEGIN/COMMIT (migrate.js). Every statement
-- below is idempotent BY CONSTRUCTION (guarded by the very condition the fix
-- removes), so even if something forced a second execution against the same DB
-- it would be a no-op — see the reasoning under each section.
--
-- ===========================================================================
-- C6 / D1 (H1): fake-zero `saves` recode.
--
--   Seven platforms' scrapers never collect a real `saves`/bookmark count —
--   the platform either has no such concept (Facebook, YouTube, YouTube Music,
--   Twitch, Spotify, SoundCloud) or the collection path used never captures it
--   (Instagram). Rather than leaving the column NULL ("not collected"), the
--   scraper emit sites wrote a literal 0, which reads as "collected zero saves"
--   — a fabricated placeholder, not an honest absence. Live distribution
--   (DATA-INVENTORY.md "saves reality per platform"): for every one of these
--   platforms, whenever saves IS NOT NULL its value is ALWAYS exactly 0 — no
--   other value has ever been observed. TikTok is excluded: its legacy
--   Playwright path collects real, positive saves (2,443/2,445 rows > 0) and
--   must not be touched.
--
--   DB-AUDIT §3 C6 live target: 9,633 rows across
--   fb/ig/yt/ytm/twitch/spotify/soundcloud (+ their `_2`/`_3`… compound-account
--   lanes, which is why this recodes by base_platform, not platform_key —
--   base_platform is already stored per-row on posts, denormalized by the
--   ingest path, so no getBasePlatform() JS call is needed here).
--
--   Derivation: mechanically provable from the scraper code paths (Step 3 of
--   this migration's companion code change nulls the emit sites going
--   forward), not a guess — this is a recode of a known fabrication, not a
--   deletion or an invented value.
--
--   IDEMPOTENT BY CONSTRUCTION: `saves = 0` is exactly the condition being
--   cleared. Re-running finds no more 0-valued rows on these platforms (they
--   are already NULL) and updates 0 rows.
-- ===========================================================================
UPDATE post_metric_points
   SET saves = NULL
 WHERE saves = 0
   AND post_id IN (
     SELECT id FROM posts
      WHERE base_platform IN (
        'facebook', 'instagram', 'youtube', 'youtubemusic',
        'twitch', 'spotify', 'soundcloud'
      )
   );

-- ===========================================================================
-- C5 / D3 (H4): release_metric_points.source='extension' recode → 'passive'.
--
--   release_metric_points.source enum law (009_provenance_origins.sql:17-18):
--   'imported' | 'api' | 'manual' | 'passive'. 'extension' is NOT a legal
--   member for THIS table — unlike release_geo / audience_sources, whose own
--   enum laws legitimately include 'extension' as their legacy sentinel
--   (024_release_geo.sql:47 defaults source to 'extension'; 009's audience
--   tables document NULL-reads-as-'extension'). release_metric_points has no
--   such carve-out.
--
--   WRITER CONFIRMED (Step 1 of this brief): electron/sync-import/index.js
--   (the passive-capture / Capture-Window ingest orchestrator — see its own
--   header comment "Ingests the normalized bring-your-own-session payload
--   produced by the Chrome-extension collectors (or the spotify-capture
--   bookmarklet)") calls upsertReleaseMetricPoint at line 743 with:
--     source: (typeof data.source_origin === 'string' && data.source_origin)
--       ? data.source_origin : 'extension'
--   i.e. the fallback used to be the string literal 'extension' whenever the
--   incoming payload did not carry an explicit source_origin. Cross-referenced
--   against git history: electron/capture/capture-session.js (the shaper that
--   tags Capture-Window payloads source_origin='passive') and the passive
--   shapers themselves (spotify/apple/amazon/pandora) were introduced/hardened
--   entirely within June 2026 (commits 14d8d44 2026-06-11 through 614c72c
--   2026-06-15), the SAME window as the 404 offending rows (DB-AUDIT: all
--   June-2026, split spotify 222 / applemusic 125 / pandora 30 / amazon 27 —
--   exactly the passive-capture platform set). The fallback default at
--   sync-import/index.js:750 already read 'extension' as of commit bbfa946
--   (2026-06-15), inside that same window, so every one of these rows is a
--   passive-capture call into this ingest path that did not carry
--   source_origin. The constant is fixed at the source in this same commit
--   (electron/sync-import/index.js:750, default changed from 'extension' to
--   'passive'); this recode cleans up the rows the pre-fix writer already
--   wrote.
--
--   IDEMPOTENT BY CONSTRUCTION: `source = 'extension'` is exactly the
--   condition being cleared; after this runs, no release_metric_points row
--   can match on a re-run (and the writer fix means no NEW row will either).
-- ===========================================================================
UPDATE release_metric_points
   SET source = 'passive'
 WHERE source = 'extension';
