-- 027_repoint_husk_child_rows.sql
--
-- DISC-1 data-fix: Pandora per-track child rows (release_sources / release_insights
-- / release_geo) were captured keyed to the now-HIDDEN pandora-track HUSK
-- release_id. A husk is a Pandora-track release (canonical_key LIKE 'pandora-track:%')
-- with ZERO release_metric_points — it is hidden from the discography, but the
-- canonical (title-keyed) sibling release that DOES carry metric points is the one
-- the user actually opens. Because the child rows point at the husk id, the
-- canonical release's Source Breakdown / insights / geo render EMPTY while the real
-- captured data sits unreachable on a hidden release.
--
-- FIX: re-point each husk-keyed child row's release_id to its title-keyed sibling
-- (same account, same lower(trim(title)) folding, NOT a husk, carries metric
-- points) — but ONLY when EXACTLY ONE such populated sibling exists. When the
-- title is ambiguous (more than one populated sibling, or none), we leave the row
-- untouched: an honest no-op beats a wrong re-point.
--
-- normalizeReleaseTitle() is JS and cannot run in pure SQL, so we fold on
-- lower(trim(title)). This is conservative on purpose: it only matches husk rows
-- whose plain title (case/whitespace aside) is identical to exactly one populated
-- sibling. It will NOT fold "(feat. …)" / "(… Cover)" variants — that is fine
-- here; the Pandora husks share the exact bare title with their canonical sibling.
--
-- COLLISION SAFETY: every target table carries a UNIQUE key that INCLUDES
-- release_id. Re-pointing a husk row onto a sibling that already has a row with
-- the same (account, platform, captured_at, period, …) tuple would violate that
-- UNIQUE constraint and abort the whole migration. We therefore re-point only
-- rows for which NO conflicting row already exists on the sibling. In practice a
-- populated sibling has no Pandora child rows of its own (the capture wrote them
-- all to the husk), so every husk row moves; this guard simply makes the
-- migration crash-safe if that ever changes.
--
-- IDEMPOTENT: only husk-keyed rows are candidates. After a row moves, its
-- release_id no longer LIKE 'pandora-track:%' → re-running matches nothing.
-- ADDITIVE / NON-DESTRUCTIVE: UPDATE of a FK only; no INSERT, no DELETE, no
-- schema change. Runs once per DB inside the runner's own BEGIN/COMMIT
-- (see migrate.js — do NOT add transaction control here).

-- ── release_sources ───────────────────────────────────────────────────────────
UPDATE release_sources
   SET release_id = (
     SELECT sib.id
       FROM releases sib
       JOIN releases husk ON husk.id = release_sources.release_id
      WHERE sib.account_id = release_sources.account_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND NOT EXISTS (SELECT 1 FROM release_metric_points hp WHERE hp.release_id = husk.id)
        AND sib.id <> husk.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases husk
      WHERE husk.id = release_sources.release_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND NOT EXISTS (SELECT 1 FROM release_metric_points hp WHERE hp.release_id = husk.id)
   )
   -- EXACTLY ONE populated, non-husk, same-title sibling exists.
   AND (
     SELECT COUNT(*) FROM releases sib
      JOIN releases husk ON husk.id = release_sources.release_id
     WHERE sib.account_id = release_sources.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   ) = 1
   -- No conflicting row already on the sibling (UNIQUE-key collision guard).
   AND NOT EXISTS (
     SELECT 1 FROM release_sources other
      JOIN releases husk ON husk.id = release_sources.release_id
      JOIN releases sib
        ON sib.account_id = release_sources.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
     WHERE other.account_id   = release_sources.account_id
       AND other.release_id   = sib.id
       AND other.platform_key = release_sources.platform_key
       AND other.captured_at  = release_sources.captured_at
       AND other.period       = release_sources.period
       AND other.kind         = release_sources.kind
       AND other.ref          = release_sources.ref
   );

-- ── release_insights ──────────────────────────────────────────────────────────
UPDATE release_insights
   SET release_id = (
     SELECT sib.id
       FROM releases sib
       JOIN releases husk ON husk.id = release_insights.release_id
      WHERE sib.account_id = release_insights.account_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND NOT EXISTS (SELECT 1 FROM release_metric_points hp WHERE hp.release_id = husk.id)
        AND sib.id <> husk.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases husk
      WHERE husk.id = release_insights.release_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND NOT EXISTS (SELECT 1 FROM release_metric_points hp WHERE hp.release_id = husk.id)
   )
   AND (
     SELECT COUNT(*) FROM releases sib
      JOIN releases husk ON husk.id = release_insights.release_id
     WHERE sib.account_id = release_insights.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   ) = 1
   AND NOT EXISTS (
     SELECT 1 FROM release_insights other
      JOIN releases husk ON husk.id = release_insights.release_id
      JOIN releases sib
        ON sib.account_id = release_insights.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
     WHERE other.account_id   = release_insights.account_id
       AND other.release_id   = sib.id
       AND other.platform_key = release_insights.platform_key
       AND other.captured_at  = release_insights.captured_at
       AND other.period       = release_insights.period
       AND other.kind         = release_insights.kind
       AND other.label        = release_insights.label
   );

-- ── release_geo ───────────────────────────────────────────────────────────────
UPDATE release_geo
   SET release_id = (
     SELECT sib.id
       FROM releases sib
       JOIN releases husk ON husk.id = release_geo.release_id
      WHERE sib.account_id = release_geo.account_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND NOT EXISTS (SELECT 1 FROM release_metric_points hp WHERE hp.release_id = husk.id)
        AND sib.id <> husk.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases husk
      WHERE husk.id = release_geo.release_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND NOT EXISTS (SELECT 1 FROM release_metric_points hp WHERE hp.release_id = husk.id)
   )
   AND (
     SELECT COUNT(*) FROM releases sib
      JOIN releases husk ON husk.id = release_geo.release_id
     WHERE sib.account_id = release_geo.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   ) = 1
   AND NOT EXISTS (
     SELECT 1 FROM release_geo other
      JOIN releases husk ON husk.id = release_geo.release_id
      JOIN releases sib
        ON sib.account_id = release_geo.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
     WHERE other.account_id   = release_geo.account_id
       AND other.release_id   = sib.id
       AND other.platform_key = release_geo.platform_key
       AND other.captured_at  = release_geo.captured_at
       AND other.period       = release_geo.period
       AND other.scope        = release_geo.scope
       AND other.code         = release_geo.code
       AND other.name         = release_geo.name
   );
