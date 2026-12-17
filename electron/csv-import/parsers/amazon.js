'use strict';

// Amazon Music for Artists "Top Songs" CSV parser.
//
// VERIFIED source/format (real exports, user-supplied 2026-06-01):
//   Amazon Music for Artists → Songs → "Top Songs" → choose a date window →
//   Download. The export header is exactly `Song Name,Streams` (csv-parse
//   lowercases/trims/strips-BOM before we see it, so we key on `song name`).
//   ONE row per song, value = total Streams across the chosen window.
//
//   Two window shapes are produced by the SAME export, distinguished only by the
//   filename window in `Top_Songs_<startMMDDYYYY>_<endMMDDYYYY>.csv`:
//     - ALL-TIME (wide window, e.g. 06022023_06012026): Streams is the cumulative
//       lifetime total as of the window-end date.
//     - SHORT WINDOW (e.g. 05252026_06012026, ~7 days): Streams is the DELTA
//       earned inside that window, NOT a cumulative total.
//   The header is identical for both, so the parser cannot tell them apart from
//   row data alone — the orchestrator (index.js) classifies by the filename window
//   span and reconciles a short-window delta onto the latest cumulative Amazon
//   point before writing. This module only PARSES + sums; it does no DB access and
//   no reconciliation (it has no DB handle), matching the Apple/YouTube parsers.
//
// Mapping onto release_metric_points (platform_key = 'amazon'):
//   streams -> streams (the cumulative-or-delta value; reconciliation in index.js
//                       turns a delta into a cumulative point at the window-end).
//   No release_date column → releases created with release_date = null. Song Name
//   is matched to an existing release by normalizeReleaseTitle (the shared
//   helper), exactly like the Apple/Spotify songs parsers; two rows whose titles
//   normalize to the same release key are MERGED (streams summed) so the second
//   never collides + drops on (release_id, 'amazon', captured_at).
//
// PLATFORM KEY: 'amazon' is NOT in src/shared/platforms.js PLATFORM_SET, but the
// release_metric_points / daily_snapshots write models do NOT call
// validatePlatformKey (only scraper routing + payload validation do), exactly as
// the already-shipping Apple parser stores platform_key 'applemusic'. So no
// allow-list change is required for the metric-point write path.

const PLATFORM_KEY = 'amazon';
const { normalizeReleaseTitle } = require('../../v2/db/helpers/release-title');

/**
 * Parse an Amazon Music "Top Songs" CSV into release + metric-point records.
 * Rows whose titles normalize to the same release key are merged (streams summed;
 * first-seen raw title is the display title). The `streams` value is the window
 * total — whether that is cumulative (all-time) or a delta (short window) is the
 * orchestrator's concern, decided from the filename window.
 * @param {Record<string, string>[]} rows  Parsed CSV rows (keyed by normalised header).
 * @param {string} capturedAt  ISO date/datetime string; sliced to YYYY-MM-DD for captured_at.
 * @returns {{ releases: object[], metricPoints: object[], errors: string[], format: string }}
 */
function parseSongs(rows, capturedAt) {
  const errors = [];
  const capturedDate = String(capturedAt || '').slice(0, 10); // YYYY-MM-DD

  // Aggregate by normalized release key (in-file de-dup, mirrors Apple).
  const byKey = new Map();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const title = (row['song name'] || '').trim();
    if (!title) {
      errors.push(`Row ${i + 2}: missing song name`);
      continue;
    }

    const key = normalizeReleaseTitle(title);
    const streams = parseIntField(row['streams']);

    let agg = byKey.get(key);
    if (!agg) {
      agg = { title, streams: null };
      byKey.set(key, agg);
    }
    // A present value initializes the running total so two rows always combine
    // rather than the second dropping on the metric-point UNIQUE.
    if (streams != null) agg.streams = (agg.streams ?? 0) + streams;
  }

  const releases = [];
  const metricPoints = [];
  for (const agg of byKey.values()) {
    releases.push({
      title: agg.title,
      releaseDate: null,
      releaseType: 'single',
    });

    metricPoints.push({
      releaseTitle: agg.title, // used to join to releases after upsert
      platformKey: PLATFORM_KEY,
      capturedAt: capturedDate,
      streams: agg.streams ?? null,
      source: 'imported',
      payload: { source: 'imported' },
    });
  }

  return { releases, metricPoints, errors, format: 'songs' };
}

// Hardened shared integer parser — expands 13K/1.2M, EU dot/NBSP grouping, etc.
// instead of silently truncating to a wrong small number (hardening fix #5).
const { parseIntField } = require('../parse-number');

module.exports = { parseSongs, PLATFORM_KEY };
