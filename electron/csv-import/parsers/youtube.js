'use strict';

// YouTube Music ("YouTube Studio") per-video table CSV parser.
//
// VERIFIED source/format:
//   YouTube Studio → Analytics → Advanced Mode → "Export current view" → CSV
//   produces a ZIP of THREE files: `Chart data.csv`, `Table data.csv`,
//   `Totals.csv`. The user unzips and drops in `Table data.csv` ONLY (the
//   per-video table). We parse that single CSV — there is no ZIP handling here.
//
// `Table data.csv` shape (csv-parse lowercases/trims headers before we see them):
//   Stable ANCHOR columns:
//     content              -> the 11-char YouTube VIDEO ID
//     video title          -> display string (carries decorations; see below)
//     video publish time   -> a date (format not 100% pinned; we sniff/validate,
//                             accept YYYY-MM-DD, and store null if unparseable)
//   VARIABLE metric columns (order/set differs by the user's selected view):
//     commonly `views`, `watch time` OR `watch time (hours)`, `subscribers`,
//     and possibly likes/comments/impressions. We map metrics by NORMALIZED
//     HEADER NAME (header-keyed lookup), NEVER by column position. Unknown
//     columns are simply ignored.
//   The FIRST DATA ROW is an aggregate where `content === 'Total'` (title
//     blank). We SKIP it.
//
// Mapping onto release_metric_points (platform_key = 'youtube'):
//   views      -> streams   (cumulative lifetime per video when exported at the
//                            widest range; the primary metric that drives charts +
//                            weekly deltas, same role as Apple `plays`).
//   watch time / watch time (hours)
//              -> payload_json.watch_time (NOT differenced; either header form is
//                 normalised to one `watch_time` key — a trailing `(hours)` suffix
//                 is stripped when keying).
//   subscribers
//              -> channel-level value that repeats on every row; NOT per-video and
//                 NOT differenced. We do NOT sum it across videos; we keep the
//                 max seen and stash it once on the metric point payload only when
//                 present (documented below).
//   video publish time -> release releaseDate (null if unparseable).
//   source: 'imported'. releaseType: 'single'. Always include source:'imported'
//   in payload_json (matches the Apple/Spotify convention).
//
// NORMALIZE-&-MERGE (DECISION 1): the release is keyed by TITLE via
// buildReleaseKey() (which lowercases + strips punctuation), so YouTube video
// titles must have their decorations stripped BEFORE we set the release title,
// so `Ambersignal (Official Audio)` merges into the existing `Ambersignal`
// release. Because multiple videos can normalise to the SAME release title in
// ONE file, we AGGREGATE inside the parser: views (and watch_time) are SUMMED
// per normalised title into a single release + single metric point. That keeps
// (release_id, platform_key='youtube', captured_at) unique and idempotent and
// matches the user's manual-spreadsheet habit of summing all videos of one song.

const PLATFORM_KEY = 'youtube';

// Conservative, documented list of trailing decorations stripped (case-insensitive)
// to derive the release title from a YouTube video title. Handles () and []
// brackets, and a trailing "- Topic". We do NOT strip a leading "Artist - "
// prefix (we will not guess the artist).
const DECORATIONS = [
  'official music video',
  'official lyric video',
  'official video',
  'official audio',
  'lyric video',
  'lyrics',
  'visualizer',
  'visualiser',
  'music video',
  'audio',
  'live session',
  'acoustic',
  'live',
  'mv',
];

/**
 * Derive the release title from a raw YouTube video title by stripping a
 * conservative list of trailing decorations (bracketed or bare), collapsing
 * whitespace, and trimming. Falls back to the original title if stripping
 * empties it.
 * @param {string} rawTitle
 * @returns {string}
 */
function normalizeReleaseTitle(rawTitle) {
  let title = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!title) return title;

  // Iteratively strip trailing decorations (a title may carry more than one,
  // e.g. "Song (Official Audio) [Lyrics]").
  let changed = true;
  while (changed) {
    changed = false;

    // Trailing "- Topic" (YouTube auto-generated Art Track channels).
    const topic = title.replace(/\s*[-–—]\s*topic\s*$/i, '').trim();
    if (topic !== title && topic) { title = topic; changed = true; continue; }

    for (const dec of DECORATIONS) {
      // Bracketed forms: "(official audio)" or "[official audio]" at the end.
      const bracketed = new RegExp(
        '\\s*[\\(\\[]\\s*' + escapeRegExp(dec) + '\\s*[\\)\\]]\\s*$', 'i'
      );
      const afterBracket = title.replace(bracketed, '').trim();
      if (afterBracket !== title && afterBracket) {
        title = afterBracket; changed = true; break;
      }

      // Bare trailing form preceded by a separator: "Song - Official Audio".
      const bare = new RegExp('\\s*[-–—]\\s*' + escapeRegExp(dec) + '\\s*$', 'i');
      const afterBare = title.replace(bare, '').trim();
      if (afterBare !== title && afterBare) {
        title = afterBare; changed = true; break;
      }
    }
  }

  const out = title.trim();
  return out || String(rawTitle || '').replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse a YouTube Studio `Table data.csv` into release + metric-point records.
 * Aggregates multiple videos that normalise to the same release title into one
 * release + one metric point (views/watch_time summed; subscribers kept as max).
 * @param {Record<string, string>[]} rows  Parsed CSV rows (keyed by normalised header).
 * @param {string} capturedAt  ISO date/datetime string; sliced to YYYY-MM-DD for captured_at.
 * @returns {{ releases: object[], metricPoints: object[], errors: string[], format: string }}
 */
function parseSongs(rows, capturedAt) {
  const errors = [];

  // captured_at for all videos in this batch = the import date. Multiple imports
  // on different days create distinct snapshot points for weekly deltas.
  const capturedDate = String(capturedAt || '').slice(0, 10); // YYYY-MM-DD

  // Aggregate by normalised release title: { title, releaseDate, streams,
  // watchTime, subscribers, videoIds[], videoTitles[] }.
  const byTitle = new Map();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];

    const content = (row['content'] || '').trim();
    // Skip the aggregate "Total" row (always the first data row, title blank).
    if (content.toLowerCase() === 'total') continue;

    const rawTitle = (row['video title'] || '').trim();
    if (!rawTitle) {
      errors.push(`Row ${i + 2}: missing video title`);
      continue;
    }

    const releaseTitle = normalizeReleaseTitle(rawTitle);

    const views = parseIntField(row['views']);
    // Watch time may arrive as `watch time` or `watch time (hours)`; either way
    // we normalise to a single `watch_time` payload key.
    const watchTime = parseIntField(row['watch time']) ?? parseIntField(row['watch time (hours)']);
    const subscribers = parseIntField(row['subscribers']);
    const releaseDate = parseDateField(row['video publish time']);

    let agg = byTitle.get(releaseTitle);
    if (!agg) {
      agg = {
        title: releaseTitle,
        releaseDate, // first non-null publish time wins
        streams: null,
        watchTime: null,
        subscribers: null,
        videoIds: [],
        videoTitles: [],
      };
      byTitle.set(releaseTitle, agg);
    }

    // releaseDate: keep the first non-null publish time seen for the release.
    if (agg.releaseDate == null && releaseDate != null) agg.releaseDate = releaseDate;

    // views -> streams: SUM across videos of the same release.
    if (views != null) agg.streams = (agg.streams ?? 0) + views;
    // watch_time: SUM across videos of the same release.
    if (watchTime != null) agg.watchTime = (agg.watchTime ?? 0) + watchTime;
    // subscribers: channel-level, repeats per row → keep the MAX, never sum.
    if (subscribers != null) {
      agg.subscribers = agg.subscribers == null ? subscribers : Math.max(agg.subscribers, subscribers);
    }

    if (content) agg.videoIds.push(content);
    agg.videoTitles.push(rawTitle);
  }

  const releases = [];
  const metricPoints = [];

  for (const agg of byTitle.values()) {
    const payload = { source: 'imported' };
    if (agg.watchTime != null) payload.watch_time = agg.watchTime;
    if (agg.subscribers != null) payload.subscribers = agg.subscribers;
    // Traceability: original video id(s) + title(s) that merged into this release.
    if (agg.videoIds.length) {
      payload.video_id = agg.videoIds.length === 1 ? agg.videoIds[0] : agg.videoIds.slice();
    }
    if (agg.videoTitles.length) {
      payload.video_title = agg.videoTitles.length === 1 ? agg.videoTitles[0] : agg.videoTitles.slice();
    }

    releases.push({
      title: agg.title,
      releaseDate: agg.releaseDate || null,
      releaseType: 'single',
    });

    metricPoints.push({
      releaseTitle: agg.title, // used to join to releases after upsert
      platformKey: PLATFORM_KEY,
      capturedAt: capturedDate,
      streams: agg.streams ?? null,
      source: 'imported',
      payload,
    });
  }

  return { releases, metricPoints, errors, format: 'songs' };
}

// Hardened shared integer parser — expands 13K/1.2M, EU dot/NBSP grouping, etc.
// instead of silently truncating to a wrong small number (hardening fix #5).
const { parseIntField } = require('../parse-number');

// Accept YYYY-MM-DD (the verified-but-not-fully-pinned publish-time format);
// return the date string when it parses to a real calendar date, else null.
function parseDateField(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (isNaN(d.getTime())) return null;
  // Guard against rollovers like 2024-13-40 that Date() would normalise.
  if (d.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

module.exports = { parseSongs, normalizeReleaseTitle, PLATFORM_KEY };
