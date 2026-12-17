'use strict';

// Apple Music for Artists "songs" catalog CSV parser.
//
// Source: Apple Music for Artists → Music → "See All" → set date range →
// Download. One row per song, each value a total across the chosen date range
// (export the widest range so Plays behave as a cumulative all-time total —
// the read model derives weekly deltas by differencing successive imports).
//
// Real export headers (csv-parse lowercases/trims them before we see them):
//   song, plays, avg. daily listeners, shazam count, radio spins, purchases
//
// Mapping onto release_metric_points (platform_key = 'applemusic'):
//   plays         -> streams    (primary cumulative metric; drives charts + weekly deltas)
//   shazam count  -> shazams     (surfaced in the release-detail table)
//   purchases     -> purchases   (surfaced in the release-detail table)
//   avg. daily listeners, radio spins -> payload_json.signals (preserved for
//     surfacing, NOT differenced: "avg daily listeners" is an average not a
//     cumulative count, and radio_spins has no first-class column yet — stashing
//     them under payload.signals (camelCase keys) lets the discography read
//     model's _buildSignals/SIGNAL_META path surface them; top-level payload
//     keys are never read — see HARD-011).
//
// Apple's catalog export carries no release date, so releases are created with
// release_date = null (the read model treats that as "unknown", not an error).
//
// DE-DUP/MERGE: two rows whose titles collapse to the same release key (e.g.
// "Café" / "Cafe", or a song listed twice across storefronts) are AGGREGATED
// into one release + one metric point — exactly as the YouTube parser merges
// same-title videos. Without this, the second row would map to the same
// (release_id, 'applemusic', captured_at) and be silently dropped by the
// metric-point UNIQUE, under-counting that song's plays. The merge key uses the
// SAME normalizer buildReleaseKey() keys on, so the parser's grouping matches
// what the commit upsert will collapse to.

const PLATFORM_KEY = 'applemusic';
const { normalizeReleaseTitle } = require('../../v2/db/helpers/release-title');

/**
 * Parse an Apple Music for Artists songs CSV into release + metric-point records.
 * Rows whose titles normalize to the same release key are merged: cumulative
 * counts (plays, shazams, purchases, radio spins) are SUMMED; avg. daily
 * listeners (an average, not a total) keeps the MAX seen. The first-seen raw
 * title is used as the display title.
 * @param {Record<string, string>[]} rows  Parsed CSV rows (keyed by normalised header).
 * @param {string} capturedAt  ISO date/datetime string; sliced to YYYY-MM-DD for captured_at.
 * @returns {{ releases: object[], metricPoints: object[], errors: string[], format: string }}
 */
function parseSongs(rows, capturedAt) {
  const errors = [];

  // captured_at for all songs in this batch = the import date. Multiple imports
  // on different days create distinct snapshot points for weekly deltas.
  const capturedDate = String(capturedAt || '').slice(0, 10); // YYYY-MM-DD

  // Aggregate by normalized release key.
  const byKey = new Map();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const title = (row['song'] || '').trim();
    if (!title) {
      errors.push(`Row ${i + 2}: missing song title`);
      continue;
    }

    const key = normalizeReleaseTitle(title);
    const streams = parseIntField(row['plays']);
    const shazams = parseIntField(row['shazam count']);
    const purchases = parseIntField(row['purchases']);
    const avgDailyListeners = parseIntField(row['avg. daily listeners']);
    const radioSpins = parseIntField(row['radio spins']);

    let agg = byKey.get(key);
    if (!agg) {
      agg = { title, streams: null, shazams: null, purchases: null,
        avgDailyListeners: null, radioSpins: null };
      byKey.set(key, agg);
    }
    // Cumulative counts SUM across merged rows; a present value initializes the
    // running total so two rows always combine rather than the second dropping.
    if (streams != null) agg.streams = (agg.streams ?? 0) + streams;
    if (shazams != null) agg.shazams = (agg.shazams ?? 0) + shazams;
    if (purchases != null) agg.purchases = (agg.purchases ?? 0) + purchases;
    if (radioSpins != null) agg.radioSpins = (agg.radioSpins ?? 0) + radioSpins;
    // avg. daily listeners is an average, not a total → keep the MAX (summing
    // averages is meaningless), never zero out.
    if (avgDailyListeners != null) {
      agg.avgDailyListeners = agg.avgDailyListeners == null
        ? avgDailyListeners : Math.max(agg.avgDailyListeners, avgDailyListeners);
    }
  }

  const releases = [];
  const metricPoints = [];
  for (const agg of byKey.values()) {
    // HARD-011: the discography read model surfaces extra signals ONLY by walking
    // payload.signals.<camelCaseKey> (SIGNAL_META is keyed in camelCase, and
    // _buildSignals never reads top-level payload keys). Writing these as
    // top-level snake_case keys (the old payload.avg_daily_listeners /
    // payload.radio_spins) meant the read path never saw them — 7 radio-spin and
    // 20 avg-daily-listener values were silently dropped. Write them under
    // payload.signals with the exact keys SIGNAL_META iterates so they surface.
    const payload = { source: 'imported' };
    const signals = {};
    if (agg.avgDailyListeners != null) signals.avgDailyListeners = agg.avgDailyListeners;
    if (agg.radioSpins != null) signals.radioSpins = agg.radioSpins;
    if (Object.keys(signals).length > 0) payload.signals = signals;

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
      shazams: agg.shazams ?? null,
      purchases: agg.purchases ?? null,
      source: 'imported',
      payload,
    });
  }

  return { releases, metricPoints, errors, format: 'songs' };
}

// Hardened shared integer parser — expands 13K/1.2M, EU dot/NBSP grouping, etc.
// instead of silently truncating to a wrong small number (hardening fix #5).
const { parseIntField } = require('../parse-number');

module.exports = { parseSongs, PLATFORM_KEY };
