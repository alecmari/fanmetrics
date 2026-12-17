'use strict';

// PLAN-SYNC-1.7 U2: every local schema file, labelled for edition-gap decisions (§11).
//   additive  new tables/columns/indexes/views, or backfills that only fill gaps
//   breaking  rewrites the meaning of existing rows, drops/renames, or rebuilds a travelling
//             table with changed semantics. A reader whose head differs from the writer's
//             across a breaking file must not apply the edition by column intersection.
// `note` is mandatory for every breaking entry and for borderline additive ones.
// tests/migration-compat.test.js fails when a schema file is missing from this list.

const MIGRATIONS = Object.freeze({
  '001_init.sql': { kind: 'additive' },
  '002_creative_analysis.sql': { kind: 'additive' },
  '003_creative_analysis_quality.sql': { kind: 'additive' },
  '004_post_visual_assets.sql': { kind: 'additive' },
  '005_personas_releases_imports.sql': { kind: 'additive' },
  '006_milestones_export_history.sql': { kind: 'additive' },
  '007_audience_pitches.sql': { kind: 'additive' },
  '008_audience_sources.sql': { kind: 'additive' },
  '009_provenance_origins.sql': { kind: 'additive' },
  '010_remap_apple_metric_key.sql': { kind: 'breaking', note: "remaps release_metric_points.platform_key 'apple' to 'applemusic' (row meaning rewritten, dupes deleted)" },
  '011_drop_asin_husk_releases.sql': { kind: 'breaking', note: 'deletes ASIN-husk releases and their cascade children' },
  '012_scrape_runs_acknowledged.sql': { kind: 'additive' },
  '013_health_observability.sql': { kind: 'additive' },
  '014_release_tombstones.sql': { kind: 'additive' },
  '015_pitch_status_events.sql': { kind: 'additive' },
  '016_normalize_release_dates.sql': { kind: 'additive', note: 'borderline: strips the time part of releases.release_date; format only, readers parse both' },
  '017_pitch_events_acknowledged.sql': { kind: 'additive' },
  '018_release_insights.sql': { kind: 'additive' },
  '019_groover_band_stats.sql': { kind: 'additive' },
  '020_amazon_album_pitches.sql': { kind: 'additive' },
  '021_submithub_song_artist_stats.sql': { kind: 'additive' },
  '022_release_sources.sql': { kind: 'additive' },
  '023_reserved.sql': { kind: 'additive' },
  '024_release_geo.sql': { kind: 'additive' },
  '025_backfill_pitch_release_id.sql': { kind: 'additive', note: 'borderline: backfills NULL pitch_submissions.release_id, never overwrites a value' },
  '026_comments_post_ext_index.sql': { kind: 'additive' },
  '027_repoint_husk_child_rows.sql': { kind: 'breaking', note: 're-points Pandora husk child rows to a different release_id (row identity moves)' },
  '028_post_release_links.sql': { kind: 'additive' },
  '029_goals.sql': { kind: 'additive' },
  '030_release_geo_account_release_index.sql': { kind: 'additive' },
  '031_mesh_provenance.sql': { kind: 'additive' },
  '032_mesh_meta.sql': { kind: 'additive' },
  '033_mesh_tombstones.sql': { kind: 'additive' },
  '034_mesh_freshness.sql': { kind: 'additive' },
  '035_merge_pandora_husk_metric_points.sql': { kind: 'breaking', note: 'merges Pandora husk points into siblings (summed) and deletes the husk releases' },
  '036_post_metric_points_account_id.sql': { kind: 'additive', note: 'borderline: adds post_metric_points.account_id and backfills it' },
  '037_comments_dedup_post_scoped.sql': { kind: 'additive', note: 'borderline: rebuilds comments with a new UNIQUE key and dedups; comments are LOCAL_ONLY' },
  '038_v5_foundation.sql': { kind: 'additive', note: 'borderline: backfills NULL account_id/likes/followers_source; fills gaps only' },
  '039_data_honesty.sql': { kind: 'breaking', note: 'recodes fabricated zero saves and provenance on metric points (value meaning changes)' },
  '040_org_identity_roles.sql': { kind: 'additive' },
  '041_playlist_follower_snapshots.sql': { kind: 'additive' },
  '042_observations_import_runs.sql': { kind: 'additive' },
  '043_sync_outbox.sql': { kind: 'additive' },
  '044_sync_pull.sql': { kind: 'additive' },
  '045_findings.sql': { kind: 'additive' },
  '046_finding_notifications.sql': { kind: 'additive' },
  '047_saved_investigations.sql': { kind: 'additive' },
  '048_report_compositions.sql': { kind: 'additive' },
  '049_comments_dedup_account_scoped.sql': { kind: 'additive', note: 'borderline: rebuilds comments with an account-scoped key; comments are LOCAL_ONLY' },
  '050_goals_unique_live_only.sql': { kind: 'additive', note: 'borderline: rebuilds goals with a live-only UNIQUE key; goals are LOCAL_ONLY' },
  '051_findings_account_scope.sql': { kind: 'additive', note: 'borderline: rebuilds findings and finding_notifications with account scope; both LOCAL_ONLY' },
  '052_audience_period_scoped.sql': { kind: 'breaking', note: 'rebuilds audience_geo and audience_demographics with period in the UNIQUE key (key semantics change)' },
  '053_findings_publications.sql': { kind: 'additive' },
  '054_metric_capability_zeros.sql': { kind: 'breaking', note: 'recodes fabricated metric zeros to NULL on post_metric_points (value meaning changes)' },
  // Relabelled breaking 2026-09-30 (U3/U7 review): new table, but its rows are the owner's
  // overrides of how EXISTING posts group; a reader without it silently shows other groupings/counts.
  '055_post_group_overrides.sql': { kind: 'breaking', note: 'owner overrides of post grouping; a reader without the table silently regroups posts (post counts change)' },
  '056_journal_notes.sql': { kind: 'additive' },
  '057_capture_extras.sql': { kind: 'additive' },
  '058_journal_tasks.sql': { kind: 'additive', note: 'borderline: rebuilds journal_notes to add task columns; journal is LOCAL_ONLY' },
  // Relabelled breaking 2026-09-30 (sync verifier): 059 also creates chart_hidden_spans, the
  // owner's hidden chart spans; a reader without the table would draw the hidden numbers.
  '059_release_windows.sql': { kind: 'breaking', note: 'chart_hidden_spans hides spans of EXISTING readings from charts; a reader without it silently shows the hidden numbers' },
  '060_pitch_twin_merge.sql': { kind: 'breaking', note: 'recodes Daily Playlists pitch credits 0 to NULL and merges pitch twins (row meaning changes)' },
  '061_held_capture_figures.sql': { kind: 'additive', note: 'borderline: new capture tables plus inserts derived from data already stored' },
  '062_org_display_name.sql': { kind: 'additive', note: 'borderline: changes organizations.name display text only (id and slug unchanged)' },
  // Relabelled breaking 2026-09-30 (U3/U7 review): value corrections are override rows the read
  // models apply to EXISTING readings; a reader without the table would show the uncorrected numbers.
  '063_corrections_ledger.sql': { kind: 'breaking', note: 'corrections ledger overrides shown numbers of existing readings; a reader without it silently shows uncorrected values (also disables leftover account_platforms rows)' },
  // 031 and 038 add UNIQUE indexes on travelling tables (pitch_status_events, stream_imports,
  // organizations). Kept additive: a violating edition fails the insert and rolls back (loud, safe),
  // it can never show a wrong number.

  '064_edition_state.sql': { kind: 'additive' },
  '065_edition_collection_facts.sql': { kind: 'additive' },
  // 1.7 data foundation: new LOCAL_ONLY tables only (D-17-1, D-17-3).
  '066_events.sql': { kind: 'additive' },
  '067_files.sql': { kind: 'additive' },
  '068_calendar_sync.sql': { kind: 'additive' },
  '069_task_recurrence_roles.sql': { kind: 'additive', note: 'borderline: journal task side table + seeded built-in templates; journal is LOCAL_ONLY' },
  '070_import_mappings.sql': { kind: 'additive' },
  '071_import_history.sql': { kind: 'additive' },
  '072_event_details.sql': { kind: 'additive' },
  '073_files_alignment.sql': { kind: 'additive' },
  '090_file_types_flyer_logo_bio.sql': { kind: 'additive', note: 'borderline: rebuilds file_items to widen the type CHECK (flyer, logo, bio), every row kept; files are LOCAL_ONLY' },
  // Team-sync review (after N3): pitch identity moves from the travelling integer id to pitch_uid.
  '091_pitch_uid.sql': { kind: 'breaking', note: 'adds pitch_submissions.pitch_uid (the global pitch identity, in the pitches partition hash) and uid columns on pitch_twin_merge_log; a reader across the gap would assign its own uids and hash differently' },
  '092_pitch_uid_index.sql': { kind: 'additive', note: 'borderline: UNIQUE (account_id, pitch_uid) on pitch_submissions; a violating edition fails the insert and rolls back' },
  '095_post_metric_daily.sql': { kind: 'additive' },
});

const FILES = Object.freeze(Object.keys(MIGRATIONS).sort());

function ordinal(file) {
  const m = /^(\d+)/.exec(String(file));
  return m ? parseInt(m[1], 10) : NaN;
}

// Heads are migration ordinals (063) or file names ('063_corrections_ledger.sql').
function headOrdinal(head) {
  const n = typeof head === 'number' ? head : ordinal(head);
  return Number.isFinite(n) ? n : null;
}

const NEWEST_KNOWN = Math.max(...Object.keys(MIGRATIONS).map((f) => parseInt(f, 10)));

function firstBreakingAfter(low, high) {
  for (const f of FILES) {
    const n = ordinal(f);
    if (n > low && n <= high && MIGRATIONS[f].kind === 'breaking') return f;
  }
  return null;
}

// Verdict for an edition whose writer is at writerHead, read by an app at readerHead.
// Equal heads, or no breaking file in the gap (either direction) -> ok.
//
// A writer AHEAD of every file this app knows (fix16 edition-read-r1-2): the
// reader cannot label the writer's newer files itself, so it trusts only the
// writer's own signed list (opts.writerBreaking = manifest.breaking_migrations,
// file names). Any listed breaking file in the gap refuses; no list at all means
// the newer files are UNKNOWN, and unknown is treated as breaking.
function gapVerdict(readerHead, writerHead, opts = {}) {
  const r = headOrdinal(readerHead);
  const w = headOrdinal(writerHead);
  if (r === null || w === null) throw new TypeError('gapVerdict: unreadable schema head');
  if (r === w) return { ok: true };
  const firstBreaking = r > w ? firstBreakingAfter(w, r) : firstBreakingAfter(r, w);
  if (firstBreaking) return { ok: false, reason: r > w ? 'writer_behind_breaking' : 'reader_behind_breaking', firstBreaking };
  if (w > r && w > NEWEST_KNOWN) {
    const listed = opts && Array.isArray(opts.writerBreaking) ? opts.writerBreaking : null;
    if (!listed) return { ok: false, reason: 'reader_behind_breaking', firstBreaking: null, unknown: true };
    const hit = listed.map(String).filter((f) => { const n = ordinal(f); return n > r && n <= w; }).sort()[0];
    if (hit) return { ok: false, reason: 'reader_behind_breaking', firstBreaking: hit };
  }
  return { ok: true };
}

module.exports = { MIGRATIONS, FILES, NEWEST_KNOWN, gapVerdict };
