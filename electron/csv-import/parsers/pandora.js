'use strict';

// Pandora (Pandora AMP / "for Artists") CSV parsers. Pandora has TWO distinct
// exports with two destinations:
//
//   (a) artist-metrics.csv  — ARTIST-LEVEL DAILY timeline.
//       Header: `Date,Streams,Thumbs,Listeners,Station Adds`
//       → daily_snapshots (platform_key='pandora'), modeled on the Spotify
//         audience-timeline path (which also writes daily_snapshots).
//
//   (b) "… Pandora Year ….csv" — PER-TRACK / PER-RELEASE cumulative lifetime.
//       Header: `Track Title,Release Title,Run Time,Lifetime,This year,Last year,Release Date`
//       → release_metric_points (platform_key='pandora'), Lifetime→streams,
//         cumulative (deltas derived by differencing successive imports), exactly
//         like the Spotify/Apple/Amazon songs CSVs.
//
// PLATFORM KEY: 'pandora' is NOT in src/shared/platforms.js PLATFORM_SET, but the
// daily_snapshots + release_metric_points write models do NOT call
// validatePlatformKey (only scraper routing + payload validation do) — the same
// reason the Apple parser can store 'applemusic'. No allow-list change required.

const PLATFORM_KEY = 'pandora';
const { normalizeReleaseTitle } = require('../../v2/db/helpers/release-title');

// ---------------------------------------------------------------------------
// (a) artist-metrics → daily_snapshots
// ---------------------------------------------------------------------------

// Pandora's artist-metrics `Date` column is a raw JS `Date.toString()` token,
// e.g. "Wed Dec 31 2025 18:00:00 GMT-0600 (Central Standard Time)". That token
// is the LOCAL rendering of an instant that is UTC MIDNIGHT for the day the row
// represents — so in every US timezone (always a negative GMT offset), the
// local clock in the token reads late evening of the PREVIOUS calendar day.
// (MUS-24: reading the literal "Dec 31 2025" out of that token — as this
// function used to — silently lands the row one day early: local 18:00
// GMT-0600 is 2026-01-01T00:00:00Z, so "Dec 31" is wrong; the row belongs on
// Jan 1.) We still never feed the raw string to `new Date()` (host-timezone
// reinterpretation is exactly the failure mode the old comment here warned
// about, and it isn't even the right fix — the token's OWN explicit GMT offset
// has to be honored, not the host's). Instead we parse the local
// date/time/offset components deterministically with a regex, reconstruct the
// local instant with `Date.UTC` (a pure arithmetic constructor — not a string
// parser), add the token's own offset to land on the true UTC instant, and
// read the calendar date back off THAT with the UTC accessors. This is exact
// across the DST boundary because the offset is read from the token itself
// (GMT-0600 in CST rows, GMT-0500 in CDT rows), not assumed.
const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * Parse a Pandora `Date` token into the YYYY-MM-DD calendar date the row
 * actually represents (the UTC date of the token's underlying UTC-midnight
 * instant — see the file-level comment for why the token's own LOCAL literal
 * date is one day early). Returns null if it can't be read.
 * @param {string} val
 * @returns {string|null}
 */
function parsePandoraDate(val) {
  if (val == null) return null;
  const s = String(val).trim();
  if (!s) return null;
  // "Wed Dec 31 2025 18:00:00 GMT-0600 (Central Standard Time)"
  //       ^^^ ^^ ^^^^  ^^:^^:^^  ^ ^^^^ -> month, day, year, time, offset sign+HHMM
  const m = s.match(
    /\b([A-Za-z]{3})[a-z]*\s+(\d{1,2})\s+(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+GMT([+-])(\d{2})(\d{2})/
  );
  if (!m) {
    // Already a plain YYYY-MM-DD? Accept it too (robustness).
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  }
  const [, monTok, dayTok, yearTok, hh, mi, ss, offSign, offH, offM] = m;
  const mon = MONTHS[monTok.toLowerCase()];
  if (!mon) return null;

  // Reconstruct the LOCAL instant purely arithmetically (Date.UTC never
  // touches the host clock or reinterprets a string), then shift by the
  // token's own offset to recover the true UTC instant: local = UTC + offset,
  // so UTC = local - offset.
  const localMs = Date.UTC(
    Number(yearTok), Number(mon) - 1, Number(dayTok),
    Number(hh), Number(mi), Number(ss)
  );
  const offsetMinutes = (Number(offH) * 60 + Number(offM)) * (offSign === '-' ? -1 : 1);
  const utcMs = localMs - offsetMinutes * 60000;
  const utc = new Date(utcMs);

  const y = utc.getUTCFullYear();
  const mo = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/**
 * Parse the Pandora artist-metrics daily timeline into daily_snapshot records.
 *
 * Mapping (platform_key='pandora'):
 *   Listeners     -> snapshot.listeners        (daily listener count)
 *   Streams       -> snapshot.streams          (daily streams; payload)
 *   Thumbs        -> snapshot.thumbs            (payload)
 *   Station Adds  -> snapshot.station_adds      (payload)
 *
 * TRAILING ALL-ZERO TRIM: Pandora pads the export out to the end of the calendar
 * year with FABRICATED all-zero future rows (every metric 0). Those are not real
 * measurements and must never be imported as 0-days. We trim only the CONTIGUOUS
 * trailing block where Streams+Thumbs+Listeners+Station Adds are all 0; interior
 * real zero-days (e.g. a quiet day that still logged a Station Add, or a genuine
 * 0-stream day surrounded by activity) are KEPT. Trimming is anchored to the LAST
 * row with any non-zero metric, after sorting by parsed calendar date so an
 * unsorted export still trims correctly.
 *
 * @param {Record<string, string>[]} rows  Parsed CSV rows (keyed by normalised header).
 * @param {string} capturedAt  ISO string for when this import ran (used as scraped_at).
 * @returns {{ snapshots: object[], errors: string[] }}
 */
function parseArtistMetrics(rows, capturedAt) {
  const errors = [];
  const parsed = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const date = parsePandoraDate(row['date']);
    if (!date) {
      if ((row['date'] || '').trim()) errors.push(`Row ${i + 2}: unparseable date "${row['date']}"`);
      continue;
    }
    const streams = parseIntField(row['streams']);
    const thumbs = parseIntField(row['thumbs']);
    const listeners = parseIntField(row['listeners']);
    const stationAdds = parseIntField(row['station adds']);
    parsed.push({ date, streams, thumbs, listeners, stationAdds });
  }

  // Sort by calendar date so trailing-zero trim is correct regardless of row order.
  parsed.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // Find the last row carrying any non-zero metric; everything after it is the
  // fabricated trailing zero block.
  const isZero = (r) =>
    (r.streams || 0) === 0 && (r.thumbs || 0) === 0 &&
    (r.listeners || 0) === 0 && (r.stationAdds || 0) === 0;
  let lastReal = -1;
  for (let i = parsed.length - 1; i >= 0; i--) {
    if (!isZero(parsed[i])) { lastReal = i; break; }
  }
  const kept = lastReal >= 0 ? parsed.slice(0, lastReal + 1) : [];

  const snapshots = kept.map((r) => ({
    platformKey: PLATFORM_KEY,
    basePlatform: PLATFORM_KEY,
    snapshotDate: r.date,
    scrapedAt: capturedAt,
    snapshot: {
      listeners: r.listeners,
      streams: r.streams,
      thumbs: r.thumbs,
      station_adds: r.stationAdds,
      source: 'imported',
    },
  }));

  return { snapshots, errors };
}

// ---------------------------------------------------------------------------
// (b) Pandora Year → release_metric_points
// ---------------------------------------------------------------------------

/**
 * Parse a "Pandora Year" per-track export into release + metric-point records.
 *
 * Mapping (platform_key='pandora'):
 *   Lifetime -> streams (cumulative lifetime; deltas derived by differencing).
 *
 * TRACK→RELEASE MATCHING: our releases are per-track singles, so each row is
 * matched to an existing release by its `Track Title` (NOT `Release Title`) via
 * normalizeReleaseTitle — the same key the Apple/Spotify/Amazon songs parsers and
 * buildReleaseKey use. The `Release Title` column is Pandora's album/grouping and
 * is NOT used for identity (it's preserved in payload for traceability). A single
 * Track Title can appear under multiple Release Title groupings (e.g. "Marlow"
 * listed under both album "The Daydreamer" Lifetime 26 AND single "Marlow"
 * Lifetime 11) — those rows map to ONE DB release, so their Lifetime values are
 * SUMMED (37). "September (feat. Ava Lindqvist)" normalizes to "September" via the
 * shared feat-stripping normalizer, matching the existing merged release.
 *
 * captured_at = the export date (parsed from the filename by index.js, fallback
 * today). Cumulative, like the other songs CSVs.
 *
 * @param {Record<string, string>[]} rows  Parsed CSV rows (keyed by normalised header).
 * @param {string} capturedAt  ISO date/datetime string; sliced to YYYY-MM-DD for captured_at.
 * @returns {{ releases: object[], metricPoints: object[], errors: string[], format: string }}
 */
function parseYear(rows, capturedAt) {
  const errors = [];
  const capturedDate = String(capturedAt || '').slice(0, 10); // YYYY-MM-DD

  const byKey = new Map();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const trackTitle = (row['track title'] || '').trim();
    if (!trackTitle) {
      errors.push(`Row ${i + 2}: missing track title`);
      continue;
    }
    const key = normalizeReleaseTitle(trackTitle);
    const lifetime = parseIntField(row['lifetime']);
    const releaseTitleCol = (row['release title'] || '').trim();
    const releaseDate = parseYearReleaseDate(row['release date']);

    let agg = byKey.get(key);
    if (!agg) {
      agg = { title: trackTitle, streams: null, releaseDate: null, groupings: [] };
      byKey.set(key, agg);
    }
    // Lifetime SUMS across rows that map to the same DB release (same track under
    // multiple Release Title groupings).
    if (lifetime != null) agg.streams = (agg.streams ?? 0) + lifetime;
    // Keep the first non-null release date seen.
    if (agg.releaseDate == null && releaseDate != null) agg.releaseDate = releaseDate;
    if (releaseTitleCol && !agg.groupings.includes(releaseTitleCol)) {
      agg.groupings.push(releaseTitleCol);
    }
  }

  const releases = [];
  const metricPoints = [];
  for (const agg of byKey.values()) {
    const payload = { source: 'imported' };
    // Traceability: which Pandora "Release Title" grouping(s) this track came from.
    if (agg.groupings.length) {
      payload.pandora_release_title = agg.groupings.length === 1
        ? agg.groupings[0] : agg.groupings.slice();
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

  return { releases, metricPoints, errors, format: 'year' };
}

// Pandora Year `Release Date` is e.g. "Jan 16, 2026" / "Dec 5, 2025". Parse to
// YYYY-MM-DD deterministically; null if unreadable.
function parseYearReleaseDate(val) {
  if (val == null) return null;
  const s = String(val).trim();
  if (!s) return null;
  const m = s.match(/\b([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (!m) return null;
  const mon = MONTHS[m[1].toLowerCase()];
  if (!mon) return null;
  const day = String(m[2]).padStart(2, '0');
  return `${m[3]}-${mon}-${day}`;
}

// Hardened shared integer parser — expands 13K/1.2M, EU dot/NBSP grouping, etc.
// instead of silently truncating to a wrong small number (hardening fix #5).
const { parseIntField } = require('../parse-number');

module.exports = { parseArtistMetrics, parseYear, parsePandoraDate, PLATFORM_KEY };
