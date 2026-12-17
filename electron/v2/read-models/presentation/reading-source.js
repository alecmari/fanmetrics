'use strict';

// presentation/reading-source.js — how one release_metric_points reading was
// read (1.9 Plan E, task 5, N6).
//
// readingSource(row) -> 'imported' | 'api' | 'scrape' | 'passive' | 'manual' | null
//   row: { source, payload_json } or { source, payload } (payload already parsed)
//
// The YouTube Music and SoundCloud ingests stamped source 'api' beside
// payload.source 'scraped' up to 1.8.3; from 1.9 they write 'scrape'. Stored
// rows are never re-stamped (the source column is inside the sync hold hash,
// so a rewrite on a reader Mac would raise a hold), and a 1.8.3 Mac keeps
// sending the old pair, so that pair is read as 'scrape' here.
// A source that was not recorded (or is not one of the known words) is null,
// never a guess.

const KNOWN = new Set(['imported', 'api', 'scrape', 'passive', 'manual']);

function _payloadOf(row) {
  if (row.payload && typeof row.payload === 'object') return row.payload;
  if (typeof row.payload_json !== 'string' || !row.payload_json) return null;
  try {
    const v = JSON.parse(row.payload_json);
    return v && typeof v === 'object' ? v : null;
  } catch (_) {
    return null;
  }
}

function readingSource(row) {
  if (!row || typeof row !== 'object') return null;
  const source = typeof row.source === 'string' ? row.source : null;
  if (!source || !KNOWN.has(source)) return null;
  if (source === 'api') {
    const payload = _payloadOf(row);
    if (payload && payload.source === 'scraped') return 'scrape';
  }
  return source;
}

// legacySourceWord(row) -> the source word a read model hands the renderer.
// 'api' when the reading was a scrape (stamped 'scrape', or the 1.8.3 pair
// 'api' + payload 'scraped'); otherwise row.source exactly as stored (null
// included). The renderer's badge and rank code (sourceToBadgeLabel,
// sourceIsCapture, normalizeProvenance) knows 'api' for YouTube Music and
// SoundCloud and not 'scrape'. Plan D switches them to sourceFacts.source and
// this function is then deleted.
function legacySourceWord(row) {
  if (readingSource(row) === 'scrape') return 'api';
  return row && typeof row === 'object' ? row.source : null;
}

module.exports = { readingSource, legacySourceWord };
