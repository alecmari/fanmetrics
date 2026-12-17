'use strict';

// Spotify CSV parsers: audience-timeline and songs (all-time + 28-day).
//
// audience-timeline rows → daily_snapshots (platform='spotify')
//   columns: date, listeners, monthly listeners, monthly active listeners,
//            super listeners, streams, playlist adds, saves, followers
//
// songs rows → releases + release_metric_points (platform='spotify')
//   columns: song, listeners, streams, saves, release_date
//   format differentiated externally (songs-alltime vs songs-28day)

const { refineSpotifySongsFormat } = require('../detect');

const PLATFORM_KEY = 'spotify';

/**
 * Parse a Spotify audience-timeline CSV into daily snapshot records.
 * @param {Record<string, string>[]} rows  Parsed CSV rows (objects keyed by header).
 * @param {string} capturedAt  ISO string for when this import ran (used as scraped_at).
 * @returns {{ snapshots: object[], errors: string[] }}
 */
function parseAudienceTimeline(rows, capturedAt) {
  const snapshots = [];
  const errors = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const date = (row['date'] || '').trim();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      if (date) errors.push(`Row ${i + 2}: invalid date "${date}"`);
      continue;
    }

    // HARD-029: audience-timeline exports contain pre-data rows (dates before
    // the artist had any audience) where 'monthly listeners' is 0. For a
    // streaming base a monthly_listeners of <=0 is not a real reading — writing
    // it as a real snapshot yields the V-shaped dive in trends and a bogus 0
    // reach. Store null (absent) instead of a fabricated 0/negative.
    const monthlyListenersRaw = parseIntField(row['monthly listeners']);
    const monthlyListeners = (monthlyListenersRaw != null && monthlyListenersRaw > 0)
      ? monthlyListenersRaw
      : null;
    const listeners = parseIntField(row['listeners']);
    const followers = parseIntField(row['followers']);
    const streams = parseIntField(row['streams']);
    const saves = parseIntField(row['saves']);
    const playlistAdds = parseIntField(row['playlist adds']);
    const monthlyActiveListeners = parseIntField(row['monthly active listeners']);
    const superListeners = parseIntField(row['super listeners']);

    snapshots.push({
      platformKey: PLATFORM_KEY,
      basePlatform: PLATFORM_KEY,
      snapshotDate: date,
      scrapedAt: capturedAt,
      snapshot: {
        followers,
        monthly_listeners: monthlyListeners,
        listeners,
        // Extra spotify-specific fields stored in payload
        streams,
        saves,
        playlist_adds: playlistAdds,
        monthly_active_listeners: monthlyActiveListeners,
        super_listeners: superListeners,
        source: 'imported',
      },
    });
  }

  return { snapshots, errors };
}

/**
 * Parse a Spotify songs CSV into release + release_metric_point records.
 * Handles both all-time and 28-day variants (format differentiated by caller or auto).
 * @param {Record<string, string>[]} rows
 * @param {string} capturedAt  ISO date string used as captured_at for metric points.
 * @param {string} [formatHint]  'songs-alltime' | 'songs-28day' | undefined (auto-detect)
 * @returns {{ releases: object[], metricPoints: object[], errors: string[], format: string }}
 */
function parseSongs(rows, capturedAt, formatHint) {
  const releases = [];
  const metricPoints = [];
  const errors = [];

  const format = formatHint || refineSpotifySongsFormat(rows);

  // captured_at for all songs in this batch = the import date.
  // Multiple imports on different days create distinct snapshot points for weekly deltas.
  const capturedDate = capturedAt.slice(0, 10); // YYYY-MM-DD

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const title = (row['song'] || '').trim();
    if (!title) {
      errors.push(`Row ${i + 2}: missing song title`);
      continue;
    }

    const releaseDate = (row['release_date'] || '').trim() || null;
    const isAlltime = format === 'songs-alltime';
    const streamsRaw = parseIntField(row['streams']);
    // MUS-13: the 28-day export's Streams column is a WINDOW total, not the
    // lifetime cumulative — it was being written straight into the cumulative
    // `streams` column regardless of format, so a 28-day re-import could make
    // the lifetime total appear to DROP (the exact corruption class this file
    // exists to prevent). Per the windowed-vs-cumulative design decision that
    // upsertReleaseMetricPoint's own doc comment already states (a windowed
    // capture carries no lifetime total, so it must never overwrite one), a
    // windowed reading is stored as NULL in the cumulative column. The raw
    // windowed figure is not discarded — it rides in payload.signals so it
    // stays available for windowed-specific surfacing — it is just never
    // conflated with the lifetime total.
    const streams = isAlltime ? streamsRaw : null;
    // For all-time format, listeners=0 and saves=0 are sentinel zeros (meaningless).
    // Store as null so the read model treats them as "not measured" rather than "zero".
    const savesRaw = parseIntField(row['saves']);
    const listenersRaw = parseIntField(row['listeners']);
    const saves = isAlltime && savesRaw === 0 ? null : savesRaw;
    const listeners = isAlltime && listenersRaw === 0 ? null : listenersRaw;

    releases.push({
      title,
      releaseDate,
      releaseType: 'single',
    });

    // Minimal footprint: only attach a payload at all when there is a
    // windowed figure to preserve — an all-time row keeps its exact prior
    // shape (no `payload` key), so existing golden/characterization fixtures
    // for the all-time path are untouched by this fix.
    const payload = (!isAlltime && streamsRaw != null)
      ? { source: 'imported', signals: { windowedStreams: streamsRaw } }
      : undefined;

    metricPoints.push({
      releaseTitle: title, // used to join to releases after upsert
      platformKey: PLATFORM_KEY,
      capturedAt: capturedDate,
      streams: streams ?? null,
      saves,
      listeners,
      source: 'imported',
      ...(payload ? { payload } : {}),
    });
  }

  return { releases, metricPoints, errors, format };
}

// Hardened shared integer parser — expands 13K/1.2M, EU dot/NBSP grouping, etc.
// instead of silently truncating to a wrong small number (hardening fix #5).
const { parseIntField } = require('../parse-number');

module.exports = { parseAudienceTimeline, parseSongs, PLATFORM_KEY };
