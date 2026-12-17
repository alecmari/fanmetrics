-- 035_merge_pandora_husk_metric_points.sql
--
-- DISC-2 data-fix: collapse Pandora "pandora-track:" duplicate releases that
-- carry stream points into their title-keyed canonical sibling, then delete them.
--
-- BACKGROUND
--   The Pandora shaper used to mint a SEPARATE release per Pandora catalog entry
--   when two shared a title (a single AND its album version, e.g. "Pantomime",
--   "Marlow"), keyed `pandora-track:<TR id>`. Those husks never merged with the
--   song's cross-platform title-keyed release, so one song showed as MULTIPLE
--   discography rows and inflated the Releases count.
--
--   Migration 027 already re-pointed husk CHILD rows to the canonical sibling, but
--   ONLY for ZERO-metric-point husks (it guards on NOT EXISTS release_metric_points).
--   Husks that captured a few stray Pandora stream points slipped through 027 and
--   the read-model husk filter (which also only hides zero-point husks), so they
--   still render as bogus low-stream duplicate releases.
--
--   The shaper is fixed going forward (it now aggregates same-title catalog entries
--   into one title-keyed release). This migration cleans the husks the OLD shaper
--   already wrote.
--
-- WHAT THIS DOES (for every pandora-track husk that has EXACTLY ONE populated,
-- non-husk, same-title sibling in the same account):
--   1. Folds the husk's release_metric_points into the sibling, SUMMING per
--      (platform_key, captured_at) so no catalog entry's plays are lost.
--   2. Re-points the husk's release_sources / release_insights / release_geo child
--      rows to the sibling (collision-guarded, like 027) so source-breakdown / geo
--      detail is preserved.
--   3. Deletes the husk release. ON DELETE CASCADE then removes the husk's now-
--      redundant original metric points and any child rows that could not move.
--
-- SAFETY
--   - Conservative match: lower(trim(title)) equality only (normalizeReleaseTitle()
--     is JS and cannot run in SQL); "(feat. …)" variants are intentionally NOT
--     folded — Pandora husks share the exact bare title with their sibling.
--   - EXACTLY ONE populated same-title sibling required; ambiguity (0 or >1) is an
--     honest no-op, never a guess.
--   - IDEMPOTENT: only pandora-track husks with a single populated sibling are
--     candidates; after the delete there is nothing left to match on re-run.
--   - Runs ONCE per DB inside the migration runner's own BEGIN/COMMIT, after an
--     automatic pre-migration backup (see migrate.js — do NOT add transaction
--     control here).

-- ── 1) Fold husk metric points into the populated same-title sibling ─────────────
INSERT INTO release_metric_points
  (release_id, platform_key, captured_at, streams, saves, playlist_adds, listeners, shazams, purchases, source, payload_json)
SELECT sib.id, hp.platform_key, hp.captured_at,
       SUM(hp.streams), SUM(hp.saves), SUM(hp.playlist_adds), SUM(hp.listeners),
       SUM(hp.shazams), SUM(hp.purchases), MIN(hp.source), '{}'
  FROM release_metric_points hp
  JOIN releases husk ON husk.id = hp.release_id
                    AND husk.canonical_key LIKE 'pandora-track:%'
  JOIN releases sib  ON sib.account_id = husk.account_id
                    AND sib.id <> husk.id
                    AND sib.canonical_key NOT LIKE 'pandora-track:%'
                    AND lower(trim(sib.title)) = lower(trim(husk.title))
                    AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
 WHERE (
     SELECT COUNT(*) FROM releases s2
      WHERE s2.account_id = husk.account_id
        AND s2.id <> husk.id
        AND s2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(s2.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp2 WHERE sp2.release_id = s2.id)
   ) = 1
 GROUP BY sib.id, hp.platform_key, hp.captured_at
ON CONFLICT(release_id, platform_key, captured_at) DO UPDATE SET
  streams       = COALESCE(streams,0)       + COALESCE(excluded.streams,0),
  saves         = COALESCE(saves,0)         + COALESCE(excluded.saves,0),
  playlist_adds = COALESCE(playlist_adds,0) + COALESCE(excluded.playlist_adds,0),
  listeners     = COALESCE(listeners,0)     + COALESCE(excluded.listeners,0),
  shazams       = COALESCE(shazams,0)       + COALESCE(excluded.shazams,0),
  purchases     = COALESCE(purchases,0)     + COALESCE(excluded.purchases,0);

-- ── 2) Re-point release_sources to the sibling (collision-guarded) ───────────────
UPDATE OR IGNORE release_sources
   SET release_id = (
     SELECT sib.id
       FROM releases sib
       JOIN releases husk ON husk.id = release_sources.release_id
      WHERE sib.account_id = release_sources.account_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND sib.id <> husk.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases husk
      WHERE husk.id = release_sources.release_id
        AND husk.canonical_key LIKE 'pandora-track:%'
   )
   AND (
     SELECT COUNT(*) FROM releases sib
      JOIN releases husk ON husk.id = release_sources.release_id
     WHERE sib.account_id = release_sources.account_id
       AND sib.id <> husk.id
       AND sib.canonical_key NOT LIKE 'pandora-track:%'
       AND lower(trim(sib.title)) = lower(trim(husk.title))
       AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   ) = 1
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

-- ── 3) Re-point release_insights to the sibling (collision-guarded) ──────────────
UPDATE OR IGNORE release_insights
   SET release_id = (
     SELECT sib.id
       FROM releases sib
       JOIN releases husk ON husk.id = release_insights.release_id
      WHERE sib.account_id = release_insights.account_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND sib.id <> husk.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases husk
      WHERE husk.id = release_insights.release_id
        AND husk.canonical_key LIKE 'pandora-track:%'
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

-- ── 4) Re-point release_geo to the sibling (collision-guarded) ───────────────────
UPDATE OR IGNORE release_geo
   SET release_id = (
     SELECT sib.id
       FROM releases sib
       JOIN releases husk ON husk.id = release_geo.release_id
      WHERE sib.account_id = release_geo.account_id
        AND husk.canonical_key LIKE 'pandora-track:%'
        AND sib.id <> husk.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases husk
      WHERE husk.id = release_geo.release_id
        AND husk.canonical_key LIKE 'pandora-track:%'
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

-- ── 4a) Numeric-merge COLLIDING detail rows into the sibling (mirrors Step 1) ────
-- Steps 2-4 only RE-POINT detail rows whose unique tuple does not already exist on
-- the sibling (UPDATE OR IGNORE + NOT EXISTS guard). The husk's COLLIDING detail
-- rows (same unique tuple as a sibling row) were left on the husk and would be
-- DESTROYED by Step 5's CASCADE delete, silently dropping their numbers. Fold the
-- ADDITIVE columns of those colliding rows onto the sibling, summing on conflict —
-- exactly as Step 1 does for metric points. Non-additive columns (pct / value_pct /
-- rank / active_listeners / active_pct) are NOT summed: the sibling keeps its own.
-- Same single-populated-non-husk-sibling gate as Step 1 (idempotent: after the husk
-- is deleted in Step 5 there is nothing left to re-merge).

--   release_sources: SUM streams/thumbs/listeners; KEEP sibling pct.
INSERT INTO release_sources
  (account_id, release_id, platform_key, captured_at, period, kind, ref,
   name, category, source_type, pct, streams, thumbs, listeners, pandora_id, source, payload_json)
SELECT hs.account_id, sib.id, hs.platform_key, hs.captured_at, hs.period, hs.kind, hs.ref,
       MIN(hs.name), MIN(hs.category), MIN(hs.source_type), NULL,
       SUM(hs.streams), SUM(hs.thumbs), SUM(hs.listeners), MIN(hs.pandora_id), MIN(hs.source), '{}'
  FROM release_sources hs
  JOIN releases husk ON husk.id = hs.release_id
                    AND husk.canonical_key LIKE 'pandora-track:%'
  JOIN releases sib  ON sib.account_id = husk.account_id
                    AND sib.id <> husk.id
                    AND sib.canonical_key NOT LIKE 'pandora-track:%'
                    AND lower(trim(sib.title)) = lower(trim(husk.title))
                    AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
 WHERE (
     SELECT COUNT(*) FROM releases s2
      WHERE s2.account_id = husk.account_id
        AND s2.id <> husk.id
        AND s2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(s2.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp2 WHERE sp2.release_id = s2.id)
   ) = 1
   AND EXISTS (
     SELECT 1 FROM release_sources other
      WHERE other.account_id   = sib.account_id
        AND other.release_id   = sib.id
        AND other.platform_key = hs.platform_key
        AND other.captured_at  = hs.captured_at
        AND other.period       = hs.period
        AND other.kind         = hs.kind
        AND other.ref          = hs.ref
   )
 GROUP BY sib.id, hs.platform_key, hs.captured_at, hs.period, hs.kind, hs.ref
ON CONFLICT(account_id, release_id, platform_key, captured_at, period, kind, ref) DO UPDATE SET
  streams   = COALESCE(streams,0)   + COALESCE(excluded.streams,0),
  thumbs    = COALESCE(thumbs,0)    + COALESCE(excluded.thumbs,0),
  listeners = COALESCE(listeners,0) + COALESCE(excluded.listeners,0);

--   release_insights: SUM value_num; KEEP sibling value_pct + rank.
INSERT INTO release_insights
  (account_id, release_id, platform_key, captured_at, period, kind, label,
   value_num, value_pct, rank, source, payload_json)
SELECT hi.account_id, sib.id, hi.platform_key, hi.captured_at, hi.period, hi.kind, hi.label,
       SUM(hi.value_num), NULL, NULL, MIN(hi.source), '{}'
  FROM release_insights hi
  JOIN releases husk ON husk.id = hi.release_id
                    AND husk.canonical_key LIKE 'pandora-track:%'
  JOIN releases sib  ON sib.account_id = husk.account_id
                    AND sib.id <> husk.id
                    AND sib.canonical_key NOT LIKE 'pandora-track:%'
                    AND lower(trim(sib.title)) = lower(trim(husk.title))
                    AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
 WHERE (
     SELECT COUNT(*) FROM releases s2
      WHERE s2.account_id = husk.account_id
        AND s2.id <> husk.id
        AND s2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(s2.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp2 WHERE sp2.release_id = s2.id)
   ) = 1
   AND EXISTS (
     SELECT 1 FROM release_insights other
      WHERE other.account_id   = sib.account_id
        AND other.release_id   = sib.id
        AND other.platform_key = hi.platform_key
        AND other.captured_at  = hi.captured_at
        AND other.period       = hi.period
        AND other.kind         = hi.kind
        AND other.label        = hi.label
   )
 GROUP BY sib.id, hi.platform_key, hi.captured_at, hi.period, hi.kind, hi.label
ON CONFLICT(account_id, release_id, platform_key, captured_at, period, kind, label) DO UPDATE SET
  value_num = COALESCE(value_num,0) + COALESCE(excluded.value_num,0);

--   release_geo: SUM listeners; KEEP sibling active_listeners + active_pct.
--   period/code are NULL-stored-as-'' UNIQUE columns (see 018/024): COALESCE to ''
--   so the merge engages the SAME key the write-model used.
INSERT INTO release_geo
  (account_id, release_id, platform_key, captured_at, period, scope, code, name,
   region, listeners, active_listeners, active_pct, source, payload_json)
SELECT hg.account_id, sib.id, hg.platform_key, hg.captured_at, COALESCE(hg.period,''), hg.scope, COALESCE(hg.code,''), hg.name,
       MIN(hg.region), SUM(hg.listeners), NULL, NULL, MIN(hg.source), '{}'
  FROM release_geo hg
  JOIN releases husk ON husk.id = hg.release_id
                    AND husk.canonical_key LIKE 'pandora-track:%'
  JOIN releases sib  ON sib.account_id = husk.account_id
                    AND sib.id <> husk.id
                    AND sib.canonical_key NOT LIKE 'pandora-track:%'
                    AND lower(trim(sib.title)) = lower(trim(husk.title))
                    AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
 WHERE (
     SELECT COUNT(*) FROM releases s2
      WHERE s2.account_id = husk.account_id
        AND s2.id <> husk.id
        AND s2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(s2.title)) = lower(trim(husk.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp2 WHERE sp2.release_id = s2.id)
   ) = 1
   AND EXISTS (
     SELECT 1 FROM release_geo other
      WHERE other.account_id   = sib.account_id
        AND other.release_id   = sib.id
        AND other.platform_key = hg.platform_key
        AND other.captured_at  = hg.captured_at
        AND COALESCE(other.period,'') = COALESCE(hg.period,'')
        AND other.scope        = hg.scope
        AND COALESCE(other.code,'')   = COALESCE(hg.code,'')
        AND other.name         = hg.name
   )
 GROUP BY sib.id, hg.platform_key, hg.captured_at, COALESCE(hg.period,''), hg.scope, COALESCE(hg.code,''), hg.name
ON CONFLICT(account_id, release_id, platform_key, captured_at, period, scope, code, name) DO UPDATE SET
  listeners = COALESCE(listeners,0) + COALESCE(excluded.listeners,0);

-- ── 5) Delete the now-redundant pandora-track husks ─────────────────────────────
-- ON DELETE CASCADE removes the husk's original release_metric_points (already
-- folded above) and any child rows (incl. the colliding detail rows merged in 4a).
DELETE FROM releases
 WHERE canonical_key LIKE 'pandora-track:%'
   AND (
     SELECT COUNT(*) FROM releases sib
      WHERE sib.account_id = releases.account_id
        AND sib.id <> releases.id
        AND sib.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(sib.title)) = lower(trim(releases.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp WHERE sp.release_id = sib.id)
   ) = 1;

-- ── 6) Collapse a PANDORA-ONLY husk cluster into ONE survivor ────────────────────
-- The single-sibling fold above requires a populated NON-husk sibling. When 2+
-- POPULATED pandora-track husks share a title and there is NO populated non-husk
-- sibling (a Pandora-ONLY same-title collision — the same Pandora recording the old
-- shaper minted under several TR ids), the steps above are a no-op and the fixed
-- shaper later mints a separate title: row, leaving duplicate releases / an inflated
-- Releases count. Collapse the cluster: keep the MIN(id) survivor, fold the others'
-- metric points + their release_sources (the Pandora-EXCLUSIVE detail surface — a
-- Pandora-only husk never carries Apple geo / Spotify insights) onto it using the
-- Step-1 sum / Step-4a merge patterns, then delete the non-survivors.
--
-- A "cluster member" is a populated pandora-track husk whose (account, lower(trim
-- title)) group has 2+ populated pandora-track husks AND zero populated non-husk
-- siblings. The survivor is the MIN(id) member; a "loser" is any non-survivor
-- member. A LONE husk with a unique title (group size 1) is NOT a member and is
-- left untouched. IDEMPOTENT: after the losers are deleted only the survivor
-- remains, so the group drops to size 1 and matches nothing on re-run.

--   6.1) Fold loser metric points onto the survivor (SUM per platform/captured_at).
INSERT INTO release_metric_points
  (release_id, platform_key, captured_at, streams, saves, playlist_adds, listeners, shazams, purchases, source, payload_json)
SELECT surv.id, lp.platform_key, lp.captured_at,
       SUM(lp.streams), SUM(lp.saves), SUM(lp.playlist_adds), SUM(lp.listeners),
       SUM(lp.shazams), SUM(lp.purchases), MIN(lp.source), '{}'
  FROM release_metric_points lp
  JOIN releases loser ON loser.id = lp.release_id
                     AND loser.canonical_key LIKE 'pandora-track:%'
  JOIN releases surv  ON surv.account_id = loser.account_id
                     AND surv.canonical_key LIKE 'pandora-track:%'
                     AND surv.id <> loser.id
                     AND lower(trim(surv.title)) = lower(trim(loser.title))
                     AND surv.id = (
                       SELECT MIN(s3.id) FROM releases s3
                        WHERE s3.account_id = loser.account_id
                          AND s3.canonical_key LIKE 'pandora-track:%'
                          AND lower(trim(s3.title)) = lower(trim(loser.title))
                          AND EXISTS (SELECT 1 FROM release_metric_points sp3 WHERE sp3.release_id = s3.id)
                     )
 WHERE (
     SELECT COUNT(*) FROM releases h2
      WHERE h2.account_id = loser.account_id
        AND h2.canonical_key LIKE 'pandora-track:%'
        AND lower(trim(h2.title)) = lower(trim(loser.title))
        AND EXISTS (SELECT 1 FROM release_metric_points hp2 WHERE hp2.release_id = h2.id)
   ) >= 2
   AND (
     SELECT COUNT(*) FROM releases n2
      WHERE n2.account_id = loser.account_id
        AND n2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(n2.title)) = lower(trim(loser.title))
        AND EXISTS (SELECT 1 FROM release_metric_points np2 WHERE np2.release_id = n2.id)
   ) = 0
   AND EXISTS (SELECT 1 FROM release_metric_points lp2 WHERE lp2.release_id = loser.id)
 GROUP BY surv.id, lp.platform_key, lp.captured_at
ON CONFLICT(release_id, platform_key, captured_at) DO UPDATE SET
  streams       = COALESCE(streams,0)       + COALESCE(excluded.streams,0),
  saves         = COALESCE(saves,0)         + COALESCE(excluded.saves,0),
  playlist_adds = COALESCE(playlist_adds,0) + COALESCE(excluded.playlist_adds,0),
  listeners     = COALESCE(listeners,0)     + COALESCE(excluded.listeners,0),
  shazams       = COALESCE(shazams,0)       + COALESCE(excluded.shazams,0),
  purchases     = COALESCE(purchases,0)     + COALESCE(excluded.purchases,0);

--   6.2) Fold loser detail rows onto the survivor. For each table: numeric-merge
--   the COLLIDING tuples (additive sum, Step-4a pattern), then re-point the rest
--   (UPDATE OR IGNORE + NOT EXISTS guard, Step-2 pattern). A "loser" is a populated
--   pandora-track husk in a 2+-husk / 0-non-husk-sibling cluster that is NOT the
--   MIN(id) survivor. CASCADE in 6.4 then drops whatever colliding rows remained.

--     release_sources: SUM streams/thumbs/listeners; KEEP survivor pct.
INSERT INTO release_sources
  (account_id, release_id, platform_key, captured_at, period, kind, ref,
   name, category, source_type, pct, streams, thumbs, listeners, pandora_id, source, payload_json)
SELECT ls.account_id, surv.id, ls.platform_key, ls.captured_at, ls.period, ls.kind, ls.ref,
       MIN(ls.name), MIN(ls.category), MIN(ls.source_type), NULL,
       SUM(ls.streams), SUM(ls.thumbs), SUM(ls.listeners), MIN(ls.pandora_id), MIN(ls.source), '{}'
  FROM release_sources ls
  JOIN releases loser ON loser.id = ls.release_id
                     AND loser.canonical_key LIKE 'pandora-track:%'
  JOIN releases surv  ON surv.account_id = loser.account_id
                     AND surv.canonical_key LIKE 'pandora-track:%'
                     AND surv.id <> loser.id
                     AND surv.id = (
                       SELECT MIN(s3.id) FROM releases s3
                        WHERE s3.account_id = loser.account_id
                          AND s3.canonical_key LIKE 'pandora-track:%'
                          AND lower(trim(s3.title)) = lower(trim(loser.title))
                          AND EXISTS (SELECT 1 FROM release_metric_points sp3 WHERE sp3.release_id = s3.id)
                     )
 WHERE (
     SELECT COUNT(*) FROM releases h2
      WHERE h2.account_id = loser.account_id
        AND h2.canonical_key LIKE 'pandora-track:%'
        AND lower(trim(h2.title)) = lower(trim(loser.title))
        AND EXISTS (SELECT 1 FROM release_metric_points hp2 WHERE hp2.release_id = h2.id)
   ) >= 2
   AND (
     SELECT COUNT(*) FROM releases n2
      WHERE n2.account_id = loser.account_id
        AND n2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(n2.title)) = lower(trim(loser.title))
        AND EXISTS (SELECT 1 FROM release_metric_points np2 WHERE np2.release_id = n2.id)
   ) = 0
   AND EXISTS (
     SELECT 1 FROM release_sources other
      WHERE other.account_id   = ls.account_id
        AND other.release_id   = surv.id
        AND other.platform_key = ls.platform_key
        AND other.captured_at  = ls.captured_at
        AND other.period       = ls.period
        AND other.kind         = ls.kind
        AND other.ref          = ls.ref
   )
 GROUP BY surv.id, ls.platform_key, ls.captured_at, ls.period, ls.kind, ls.ref
ON CONFLICT(account_id, release_id, platform_key, captured_at, period, kind, ref) DO UPDATE SET
  streams   = COALESCE(streams,0)   + COALESCE(excluded.streams,0),
  thumbs    = COALESCE(thumbs,0)    + COALESCE(excluded.thumbs,0),
  listeners = COALESCE(listeners,0) + COALESCE(excluded.listeners,0);

UPDATE OR IGNORE release_sources
   SET release_id = (
     SELECT MIN(s3.id) FROM releases loser, releases s3
      WHERE loser.id = release_sources.release_id
        AND s3.account_id = loser.account_id
        AND s3.canonical_key LIKE 'pandora-track:%'
        AND lower(trim(s3.title)) = lower(trim(loser.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp3 WHERE sp3.release_id = s3.id)
   )
 WHERE EXISTS (
     SELECT 1 FROM releases loser
      WHERE loser.id = release_sources.release_id
        AND loser.canonical_key LIKE 'pandora-track:%'
        AND loser.id <> (
          SELECT MIN(s4.id) FROM releases s4
           WHERE s4.account_id = loser.account_id
             AND s4.canonical_key LIKE 'pandora-track:%'
             AND lower(trim(s4.title)) = lower(trim(loser.title))
             AND EXISTS (SELECT 1 FROM release_metric_points sp4 WHERE sp4.release_id = s4.id)
        )
        AND (SELECT COUNT(*) FROM releases h2
              WHERE h2.account_id = loser.account_id AND h2.canonical_key LIKE 'pandora-track:%'
                AND lower(trim(h2.title)) = lower(trim(loser.title))
                AND EXISTS (SELECT 1 FROM release_metric_points hp2 WHERE hp2.release_id = h2.id)) >= 2
        AND (SELECT COUNT(*) FROM releases n2
              WHERE n2.account_id = loser.account_id AND n2.canonical_key NOT LIKE 'pandora-track:%'
                AND lower(trim(n2.title)) = lower(trim(loser.title))
                AND EXISTS (SELECT 1 FROM release_metric_points np2 WHERE np2.release_id = n2.id)) = 0
   );

--   6.3) Delete the loser husks (non-survivor members of a Pandora-only cluster).
DELETE FROM releases
 WHERE canonical_key LIKE 'pandora-track:%'
   AND EXISTS (SELECT 1 FROM release_metric_points rp WHERE rp.release_id = releases.id)
   AND releases.id <> (
     SELECT MIN(s3.id) FROM releases s3
      WHERE s3.account_id = releases.account_id
        AND s3.canonical_key LIKE 'pandora-track:%'
        AND lower(trim(s3.title)) = lower(trim(releases.title))
        AND EXISTS (SELECT 1 FROM release_metric_points sp3 WHERE sp3.release_id = s3.id)
   )
   AND (
     SELECT COUNT(*) FROM releases h2
      WHERE h2.account_id = releases.account_id
        AND h2.canonical_key LIKE 'pandora-track:%'
        AND lower(trim(h2.title)) = lower(trim(releases.title))
        AND EXISTS (SELECT 1 FROM release_metric_points hp2 WHERE hp2.release_id = h2.id)
   ) >= 2
   AND (
     SELECT COUNT(*) FROM releases n2
      WHERE n2.account_id = releases.account_id
        AND n2.canonical_key NOT LIKE 'pandora-track:%'
        AND lower(trim(n2.title)) = lower(trim(releases.title))
        AND EXISTS (SELECT 1 FROM release_metric_points np2 WHERE np2.release_id = n2.id)
   ) = 0;
